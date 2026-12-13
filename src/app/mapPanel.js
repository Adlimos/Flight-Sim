// Moving map and flight-plan editor (M). Web-Mercator canvas map with a dark base map, the
// route as the magenta line, airports, navaids, traffic and the aircraft; the flight plan on the right.
import { DEG, FT, KT, NM, distance, bearing, wrap360 } from '../sim/math.js';
import { BINDINGS } from './input.js';
import { suggestCruise } from './route.js';
import { drawWorldBase } from './worldBase.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ESRI = 'https://services.arcgisonline.com/ArcGIS/rest/services/';
// base maps: tiles drawn under the chart, plus an optional label layer on top
export const BASES = {
  dark: { name: 'Chart', base: 'Canvas/World_Dark_Gray_Base', labels: 'Canvas/World_Dark_Gray_Reference', bg: '#1b2228', max: 16 },
  sat: { name: 'Satellite', base: 'World_Imagery', labels: 'Reference/World_Boundaries_and_Places', bg: '#0e1a22', max: 18 },
  topo: { name: 'Terrain', base: 'World_Topo_Map', labels: null, bg: '#dfe3da', max: 18 },
};
const tiles = new Map();
// bumped whenever a tile arrives, so idle maps know to redraw
export const tileEpoch = { n: 0 };
function tileImg(layer, z, x, y) {
  const k = `${layer}/${z}/${y}/${x}`;
  let im = tiles.get(k);
  if (!im) {
    im = new Image(); im.crossOrigin = 'anonymous'; im.onerror = () => { im.failed = true; }; im.onload = () => { im.at = performance.now(); tileEpoch.n++; }; im.src = `${ESRI}${layer}/MapServer/tile/${z}/${y}/${x}`;
    tiles.set(k, im);
    if (tiles.size > 600) tiles.delete(tiles.keys().next().value);
  } else { tiles.delete(k); tiles.set(k, im); } // keep recently used tiles
  return im;
}
const peekTile = (layer, z, x, y) => tiles.get(`${layer}/${z}/${y}/${x}`);
// raster tiles for a view centred on pixel (cx, cy) of the zoom-0 world, with lower-zoom parents filling in
export function drawTiles(g, layer, maxZ, zoom, cx, cy, W, H, parents = true, alpha = 1) {
  const s = Math.pow(2, zoom);
  const tz = Math.max(1, Math.min(maxZ, Math.round(zoom))), k = Math.pow(2, tz), ts = 256 * s / k, n = 1 << tz;
  const x0 = Math.floor(cx * k / 256 - W / 2 / ts), y0 = Math.floor(cy * k / 256 - H / 2 / ts);
  for (let i = x0; i <= x0 + Math.ceil(W / ts) + 1; i++) for (let j = y0; j <= y0 + Math.ceil(H / ts) + 1; j++) {
    if (j < 0 || j >= n) continue;
    const xi = ((i % n) + n) % n, dx = (i * 256 / k - cx) * s + W / 2, dy = (j * 256 / k - cy) * s + H / 2;
    const im = tileImg(layer, tz, xi, j);
    if (im.complete && !im.failed && im.naturalWidth) {
      const a = alpha * Math.min(1, (performance.now() - (im.at ?? 0)) / 250);
      if (a < 1) { g.globalAlpha = a; g.drawImage(im, dx, dy, ts + 0.5, ts + 0.5); g.globalAlpha = 1; } else g.drawImage(im, dx, dy, ts + 0.5, ts + 0.5);
      continue;
    }
    if (parents) for (let up = 1; up <= 4 && tz - up >= 0; up++) {
      const pz = tz - up, f = 1 << up, px = Math.floor(xi / f), py = Math.floor(j / f), pim = peekTile(layer, pz, px, py);
      if (pim && pim.complete && !pim.failed && pim.naturalWidth) { const sz = 256 / f; g.globalAlpha = alpha; g.drawImage(pim, (xi - px * f) * sz, (j - py * f) * sz, sz, sz, dx, dy, ts + 0.5, ts + 0.5); g.globalAlpha = 1; break; }
    }
  }
}
export const mx = lon => (lon / Math.PI + 1) / 2 * 256;
export const my = lat => (1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2 * 256;
export const unx = x => (x / 256 * 2 - 1) * Math.PI;
export const uny = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 256)));
export const keyLabel = k => k.replace('Key', '').replace('Digit', '').replace('Arrow', '').replace('Numpad', 'Num ').replace('Equal', '=').replace('Minus', '−').replace('Slash', '/').replace('Period', '.').replace('Bracket', '').replace('Escape', 'Esc');

export class MapPanel {
  constructor(root, { sim, db, S, buildRoute, onMsg }) {
    Object.assign(this, { sim, db, S, buildRoute, onMsg });
    this.el = document.createElement('div');
    this.el.className = 'mappanel';
    this.el.hidden = true;
    root.appendChild(this.el);
    this.zoom = 9; this.follow = true; this.center = null; this.open = false;
    this.render();
  }
  toggle(v = !this.open) { this.open = v; this.el.hidden = !v; if (v) { this.follow = true; this.el.querySelector('.follow')?.classList.add('on'); this.renderSide(); } }
  destroy() { this.el.remove(); }
  showKeys() {
    this.toggle(true);
    this.el.querySelector('.fp-side').innerHTML = `<h2>Keys</h2><div class="keys small">${BINDINGS.filter(g => g.group !== 'Autoflight' || this.sim.ap.hasAP).map(g => `<div><h4>${g.group}</h4><dl>${g.items.map(([, label, keys]) => `<dt>${label}</dt><dd>${keys.slice(0, 2).map(k => `<kbd>${keyLabel(k)}</kbd>`).join(' ')}</dd>`).join('')}</dl></div>`).join('')}</div><button class="link back">Back to the flight plan</button>`;
    this.el.querySelector('.back').onclick = () => this.renderSide();
  }
  render() {
    this.el.innerHTML = `<div class="map-wrap"><canvas></canvas><div class="map-tools"><button data-z="1" aria-label="Zoom in">+</button><button data-z="-1" aria-label="Zoom out">−</button><button class="follow on">Follow</button><span class="map-bases" role="radiogroup" aria-label="Base map">${Object.entries(BASES).map(([k, b]) => `<button role="radio" data-base="${k}" aria-checked="${(this.S.map.mapBase || 'dark') === k}">${b.name}</button>`).join('')}</span></div><div class="map-credit">Natural Earth · base map © Esri</div></div><aside class="fp-side"></aside><button class="close" aria-label="Close map">×</button>`;
    this.canvas = this.el.querySelector('canvas');
    this.el.querySelector('.close').onclick = () => this.toggle(false);
    this.el.querySelectorAll('[data-z]').forEach(b => b.onclick = () => { this.zoom = Math.max(1.5, Math.min(15, this.zoom + +b.dataset.z)); });
    this.el.querySelectorAll('[data-base]').forEach(b => b.onclick = () => { this.S.map.mapBase = b.dataset.base; this.el.querySelectorAll('[data-base]').forEach(x => x.setAttribute('aria-checked', x === b)); });
    const fb = this.el.querySelector('.follow');
    fb.onclick = () => { this.follow = true; fb.classList.add('on'); };
    let drag = null;
    this.canvas.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, c: this.centerPx() }; this.canvas.setPointerCapture(e.pointerId); });
    this.canvas.addEventListener('pointermove', e => {
      if (!drag) return;
      const s = Math.pow(2, this.zoom);
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) { this.follow = false; fb.classList.remove('on'); }
      this.center = [uny(drag.c[1] - (e.clientY - drag.y) / s), unx(drag.c[0] - (e.clientX - drag.x) / s)];
    });
    this.canvas.addEventListener('pointerup', () => { drag = null; });
    this.canvas.addEventListener('wheel', e => { e.preventDefault(); this.zoom = Math.max(1.5, Math.min(15, this.zoom - Math.sign(e.deltaY) * 0.5)); }, { passive: false });
    this.renderSide();
  }
  centerPx() { const c = this.follow || !this.center ? [this.sim.fm.lat, this.sim.fm.lon] : this.center; return [mx(c[1]), my(c[0])]; }

  renderSide() {
    const side = this.el.querySelector('.fp-side');
    const sim = this.sim, ap = sim.ap, fp = ap.fp, fm = sim.fm;
    if (!fp) {
      side.innerHTML = `<h2>Flight plan</h2><p>No route loaded. Enter a destination to build one through the VORs along the way, ending on the final approach of the runway in use.</p>
        <label>Destination <input class="dest" placeholder="ICAO, e.g. KLAX" maxlength="8"></label>
        <label>Cruise altitude <input class="cruise" type="number" step="1000" value="${Math.max(4000, Math.round(fm.alt / FT / 1000) * 1000 + 4000)}"> ft</label>
        <button class="primary build">Build route</button><p class="err" role="alert"></p>`;
      side.querySelector('.build').onclick = () => this.build(side.querySelector('.dest').value, +side.querySelector('.cruise').value, side);
      return;
    }
    const wps = fp.waypoints;
    let cum = 0, prev = [fm.lat, fm.lon];
    const gs = Math.max(fm.gs, sim.spec.speeds.cruise * KT * 0.6);
    const rows = wps.map((w, i) => {
      let dist = '';
      if (i >= fp.active) { cum += distance(prev[0], prev[1], w.lat, w.lon); prev = [w.lat, w.lon]; dist = `${(cum / NM).toFixed(0)} nm · ${fmtTime(cum / gs)}`; }
      const cls = i < fp.active ? 'past' : i === fp.active ? 'active' : '';
      const kind = { 'rwy-dep': 'Departure runway', rwy: 'Landing runway', vor: esc(w.name || 'VOR'), apt: 'Airport', fix: w.alt ? `Fix, ${Math.round(w.alt / 100) * 100} ft` : 'Fix', ppos: 'Present position' }[w.kind] || '';
      return `<li class="${cls}"><span class="wid">${esc(w.ident)}</span><span class="wkind">${kind}</span><span class="wdist">${dist}</span><span class="wbtn">${i > 0 && i >= fp.active - 1 && w.kind !== 'ppos' ? `<button class="link" data-direct="${i}">Direct</button>` : ''}${w.kind === 'vor' || w.kind === 'fix' ? `<button class="link" data-del="${i}" aria-label="Remove ${esc(w.ident)}">Remove</button>` : ''}</span></li>`;
    }).join('');
    side.innerHTML = `<h2>${esc(fp.name)}</h2>
      <p class="fp-meta"><label>Cruise <input class="cruise" type="number" step="1000" value="${fp.cruiseAlt}"> ft</label>${Math.round(fp.distToGo(fm.lat, fm.lon) / NM)} nm to go${ap.ils ? `, landing runway ${esc(ap.ils.ident)}` : ''}</p>
      ${ap.hasAP ? `<div class="fp-actions"><button class="primary lnav">${ap.lat === 'LNAV' ? 'Following the route' : 'Follow route (LNAV)'}</button><button class="vnav">${ap.vert === 'VNAV' ? 'Managed altitude on' : 'Managed altitude (VNAV)'}</button></div>` : ''}
      <ol class="wps">${rows}</ol>
      <form class="addwp"><label>Add waypoint <input class="wp" placeholder="VOR, NDB or airport" maxlength="6"></label><button>Insert before next</button></form>
      <p class="err" role="alert"></p>
      <button class="link clear">Remove the flight plan</button>`;
    side.querySelector('.cruise').onchange = e => { fp.cruiseAlt = +e.target.value; };
    const lb = side.querySelector('.lnav'); if (lb) lb.onclick = () => { sim.command('lnav'); this.renderSide(); };
    const vb = side.querySelector('.vnav'); if (vb) vb.onclick = () => { sim.command('vnav'); this.renderSide(); };
    side.querySelectorAll('[data-direct]').forEach(b => b.onclick = () => { fp.directTo(+b.dataset.direct, fm.lat, fm.lon); this.onMsg(`Direct to ${wps[fp.active].ident}`); this.renderSide(); });
    side.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { const i = +b.dataset.del; wps.splice(i, 1); if (fp.active > i) fp.active--; fp.active = Math.max(1, Math.min(fp.active, wps.length - 1)); this.renderSide(); });
    side.querySelector('.addwp').onsubmit = e => {
      e.preventDefault();
      const id = side.querySelector('.wp').value.trim();
      const fix = id && this.db.findFix(id, fm.lat, fm.lon);
      if (!fix) { side.querySelector('.err').textContent = `No waypoint called ${id || '…'} was found nearby. Check the identifier.`; return; }
      wps.splice(fp.active, 0, { ident: fix.ident, lat: fix.lat, lon: fix.lon, kind: fix.kind === 'apt' ? 'apt' : 'vor', name: fix.name });
      this.renderSide();
    };
    side.querySelector('.clear').onclick = () => { ap.fp = null; if (ap.lat === 'LNAV') ap.setLat('HDG'); if (ap.vert === 'VNAV') ap.setVert('ALT'); this.renderSide(); };
    this.lastActive = fp.active;
  }
  build(destId, cruise, side) {
    const sim = this.sim, fm = sim.fm;
    const dest = this.db.get(destId.trim());
    if (!dest) { side.querySelector('.err').textContent = `No airport called ${destId || '…'}. Use the four-letter ICAO code.`; return; }
    const w = this.S.weather;
    const arr = this.db.activeRunway(dest, w.windDir, w.windKt, sim.spec.L > 30 ? 1800 : 0);
    const here = { ident: 'PPOS', lat: fm.lat, lon: fm.lon };
    const fp = this.buildRoute({ origin: here, depRwy: null, dest, arrRwy: arr, cruiseAlt: cruise || suggestCruise(sim.spec, distance(fm.lat, fm.lon, dest.lat, dest.lon) / NM) });
    fp.waypoints[0] = { ident: 'PPOS', lat: fm.lat, lon: fm.lon, kind: 'ppos' };
    fp.name = `Direct to ${dest.ident}`;
    sim.ap.fp = fp;
    if (arr) sim.ap.ils = { tlat: arr.tlat, tlon: arr.tlon, hdg: arr.hdg, elevFt: arr.elevFt, ident: arr.ident, apt: arr.apt, len: arr.len };
    this.onMsg(`Route to ${dest.ident} loaded.${this.sim.ap.hasAP ? ' Shift+N follows it.' : ''}`);
    this.renderSide();
  }

  update(dt) {
    // record the track even while the map is closed
    const fm = this.sim.fm;
    this.trailT = (this.trailT || 0) - dt;
    if (this.trailT <= 0) { this.trailT = 2; (this.trail ||= []).push([fm.lat, fm.lon]); if (this.trail.length > 900) this.trail.shift(); }
    if (!this.open) return;
    const fp = this.sim.ap.fp;
    if (fp && fp.active !== this.lastActive) this.renderSide();
    this.t = (this.t || 0) + dt;
    if (this.t < 0.1) return; this.t = 0;
    const c = this.canvas, r = c.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    if (c.width !== Math.round(r.width * dpr) || c.height !== Math.round(r.height * dpr)) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); }
    const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = r.width, H = r.height;
    const base = BASES[this.S.map.mapBase] || BASES.dark, light = base === BASES.topo;
    const ink = light ? '#1b2630' : '#eef2f5', ink2 = light ? '#4a5862' : '#b4c1cc', halo = light ? 'rgba(255,255,255,.85)' : 'rgba(14,21,28,.85)';
    const cyan = light ? '#0a7a9a' : '#36c5e0', violet = light ? '#6b44a8' : '#a07ad8', magenta = '#e05ae0', amber = light ? '#b86a00' : '#f2a33a';
    const s = Math.pow(2, this.zoom), [cx, cy] = this.centerPx();
    const P = (lat, lon) => [(mx(lon) - cx) * s + W / 2, (my(lat) - cy) * s + H / 2];
    // shipped vector world underneath, so there is never a blank map while tiles download
    drawWorldBase(g, this.zoom, cx, cy, W, H, dpr);
    // ---- raster tiles, with lower-zoom parents filling in until the right zoom arrives
    const drawLayer = (layer, maxZ) => drawTiles(g, layer, maxZ, this.zoom, cx, cy, W, H);
    drawLayer(base.base, base.max);
    if (base === BASES.sat) { g.fillStyle = 'rgba(8,14,20,.28)'; g.fillRect(0, 0, W, H); }
    if (base.labels) drawLayer(base.labels, 16);
    const cLat = uny(cy), cLon = unx(cx);
    const mPerPx = 40075000 * Math.cos(cLat) / (s * 256);
    const radius = Math.hypot(W, H) / 2 * mPerPx;
    // ---- label placement without overlaps
    const boxes = [];
    const label = (text, x, y, color, fnt, dx = 8, dy = -8) => {
      g.font = fnt; const w = g.measureText(text).width, h = 13;
      for (const [ox, oy] of [[dx, dy], [dx, -dy], [-dx - w, dy], [-dx - w, -dy]]) {
        const bx = x + ox, by = y + oy - h / 2;
        if (bx < 0 || by < 0 || bx + w > W || by + h > H) continue;
        if (boxes.some(b => bx < b[0] + b[2] && bx + w > b[0] && by < b[1] + b[3] && by + h > b[1])) continue;
        boxes.push([bx - 2, by - 1, w + 4, h + 2]);
        g.lineWidth = 3; g.strokeStyle = halo; g.strokeText(text, bx, y + oy); g.fillStyle = color; g.fillText(text, bx, y + oy);
        return true;
      }
      return false;
    };
    g.textBaseline = 'middle'; g.lineJoin = 'round';
    // ---- range rings around the aircraft
    const [ax, ay] = P(fm.lat, fm.lon);
    const nmPx = NM / mPerPx;
    const ringNm = [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500].find(v => v * nmPx > Math.min(W, H) / 7) || 500;
    g.strokeStyle = light ? 'rgba(27,38,48,.35)' : 'rgba(238,242,245,.28)'; g.lineWidth = 1; g.setLineDash([4, 6]);
    for (let q = 1; q <= 3; q++) { g.beginPath(); g.arc(ax, ay, ringNm * q * nmPx, 0, 7); g.stroke(); }
    g.setLineDash([]);
    g.font = '500 11px "Barlow Condensed", sans-serif';
    for (let q = 1; q <= 3; q++) { const t = `${ringNm * q} nm`; g.fillStyle = ink2; g.fillText(t, ax + ringNm * q * nmPx * 0.707 + 3, ay - ringNm * q * nmPx * 0.707); }
    // ---- navaids
    if (this.zoom >= 6.5) for (const { item } of this.db.near(cLat, cLon, Math.min(radius, 400000), 'n').slice(0, 250)) {
      const [x, y] = P(item.lat, item.lon);
      if (x < -20 || y < -20 || x > W + 20 || y > H + 20) continue;
      const vor = !item.type.startsWith('NDB');
      g.strokeStyle = vor ? cyan : violet; g.lineWidth = 1.5;
      g.beginPath();
      if (vor) { for (let q = 0; q < 6; q++) { const a = q / 6 * Math.PI * 2; g.lineTo(x + Math.cos(a) * 5, y + Math.sin(a) * 5); } g.closePath(); g.stroke(); g.fillStyle = g.strokeStyle; g.fillRect(x - 1, y - 1, 2, 2); }
      else { g.arc(x, y, 3.5, 0, 7); g.stroke(); g.setLineDash([1, 2]); g.beginPath(); g.arc(x, y, 6.5, 0, 7); g.stroke(); g.setLineDash([]); }
      if (this.zoom >= 8) label(this.zoom >= 10 && item.freq ? `${item.ident} ${(+item.freq / (vor ? 1000 : 1)).toFixed(vor ? 2 : 0)}` : item.ident, x, y, g.strokeStyle, '500 11px "Barlow Condensed", sans-serif');
    }
    // ---- airports: chart-style symbols, runways to scale when zoomed in
    // zoomed out to a continent or the world: just the large airports, everywhere
    const apts = this.zoom < 6.5 ? (this.db._large ||= this.db.airports.filter(a => a.type === 0)).map(item => ({ item })) : this.db.near(cLat, cLon, Math.min(radius, 500000)).slice(0, 500);
    for (const { item } of apts) {
      if (item.type === 2 && this.zoom < 9) continue;
      if (item.type === 1 && this.zoom < 6.5) continue;
      const [x, y] = P(item.lat, item.lon);
      if (x < -60 || y < -60 || x > W + 60 || y > H + 60) continue;
      const col = item.type === 0 ? (light ? '#1f4f8a' : '#7fb2ff') : item.type === 1 ? (light ? '#2a5f96' : '#9cc3f0') : ink2;
      g.fillStyle = g.strokeStyle = col;
      if (this.zoom >= 10.5 && item.runways.length) {
        for (const rw of item.runways) {
          const a = P(rw[1] * DEG, rw[2] * DEG), b = P(rw[4] * DEG, rw[5] * DEG);
          g.lineWidth = Math.max(3, ((rw[7] || 100) * FT) / mPerPx); g.strokeStyle = light ? '#33404a' : '#c9d2da'; g.lineCap = 'butt';
          g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke();
          if (this.zoom >= 12.5) { g.font = '600 11px "Barlow Condensed", sans-serif'; g.fillStyle = ink; g.textAlign = 'center'; const ux = (b[0] - a[0]), uy = (b[1] - a[1]), L = Math.hypot(ux, uy) || 1; g.fillText(rw[0], a[0] - ux / L * 12, a[1] - uy / L * 12); g.fillText(rw[3], b[0] + ux / L * 12, b[1] + uy / L * 12); g.textAlign = 'left'; }
        }
      } else {
        // circle with the longest runway drawn through it
        const R = item.type === 0 ? 7 : item.type === 1 ? 5.5 : 4;
        g.lineWidth = 2; g.beginPath(); g.arc(x, y, R, 0, 7); g.stroke();
        const rw = item.runways[0];
        if (rw) { const a = bearing(rw[1] * DEG, rw[2] * DEG, rw[4] * DEG, rw[5] * DEG); g.lineWidth = 2.2; g.beginPath(); g.moveTo(x - Math.sin(a) * (R + 3), y + Math.cos(a) * (R + 3)); g.lineTo(x + Math.sin(a) * (R + 3), y - Math.cos(a) * (R + 3)); g.stroke(); }
      }
      if (item.type < 2 || this.zoom >= 10) {
        const name = this.zoom >= 10 && item.type < 2 ? `${item.ident}  ${item.name.replace(/ (International )?Airport$/, '')}` : item.ident;
        label(name, x, y, col, `${item.type === 0 ? 600 : 500} 12px "Barlow Condensed", sans-serif`, 10, -10);
      }
    }
    // ---- flown track
    if (this.trail?.length > 1) {
      g.strokeStyle = light ? 'rgba(27,38,48,.5)' : 'rgba(255,225,74,.55)'; g.lineWidth = 2; g.beginPath();
      this.trail.forEach(([la, lo], i) => { const p = P(la, lo); if (i) g.lineTo(...p); else g.moveTo(...p); });
      g.lineTo(ax, ay); g.stroke();
    }
    // ---- route
    if (fp) {
      g.lineCap = 'round';
      g.strokeStyle = 'rgba(14,21,28,.6)'; g.lineWidth = 6; g.beginPath();
      fp.waypoints.forEach((w, i) => { const p = P(w.lat, w.lon); if (i) g.lineTo(...p); else g.moveTo(...p); }); g.stroke();
      g.strokeStyle = magenta; g.lineWidth = 3; g.stroke();
      if (fp.legTo) { g.setLineDash([6, 6]); g.lineWidth = 2; g.beginPath(); g.moveTo(ax, ay); g.lineTo(...P(fp.legTo.lat, fp.legTo.lon)); g.stroke(); g.setLineDash([]); }
      fp.waypoints.forEach((w, i) => {
        const [x, y] = P(w.lat, w.lon);
        g.fillStyle = i === fp.active ? magenta : ink; g.strokeStyle = halo; g.lineWidth = 2;
        g.beginPath(); g.moveTo(x, y - 6); g.lineTo(x + 6, y); g.lineTo(x, y + 6); g.lineTo(x - 6, y); g.closePath(); g.stroke(); g.fill();
        label(w.alt ? `${w.ident} ${Math.round(w.alt / 100) * 100}` : w.ident, x, y, i === fp.active ? magenta : ink, '600 13px "Barlow Condensed", sans-serif', 9, 10);
      });
    }
    // ---- ILS feather
    const ils = this.sim.ap.ils;
    if (ils) {
      const t = P(ils.tlat, ils.tlon), L = 12 * NM / mPerPx, sp = 2.5 * DEG;
      g.fillStyle = 'rgba(54,197,224,.16)'; g.strokeStyle = cyan; g.lineWidth = 1.2;
      g.beginPath(); g.moveTo(...t);
      for (const d of [-sp, sp]) { const a = ils.hdg + Math.PI + d; g.lineTo(t[0] + Math.sin(a) * L, t[1] - Math.cos(a) * L); }
      g.closePath(); g.fill(); g.stroke();
      const a = ils.hdg + Math.PI; g.setLineDash([8, 5]); g.beginPath(); g.moveTo(...t); g.lineTo(t[0] + Math.sin(a) * L * 1.1, t[1] - Math.cos(a) * L * 1.1); g.stroke(); g.setLineDash([]);
    }
    // ---- traffic
    for (const tr of this.sim.trafficList?.() || []) {
      const [x, y] = P(tr.lat, tr.lon);
      if (x < -10 || y < -10 || x > W + 10 || y > H + 10) continue;
      g.save(); g.translate(x, y); g.rotate(tr.hdg); g.fillStyle = amber; g.strokeStyle = halo; g.lineWidth = 1.5; g.beginPath(); g.moveTo(0, -7); g.lineTo(5, 6); g.lineTo(0, 3); g.lineTo(-5, 6); g.closePath(); g.stroke(); g.fill(); g.restore();
      if (this.zoom >= 9) label(tr.callsign + (tr.alt > 100 ? ` ${Math.round(tr.alt / 100).toString().padStart(3, '0')}` : ''), x, y, amber, '500 11px "Barlow Condensed", sans-serif', 8, 9);
    }
    // ---- aircraft, heading line (1 minute ahead) and the selected heading bug
    const trk = fm.gs > 3 ? Math.atan2(fm.vel[1], fm.vel[0]) : fm.heading;
    const ahead = Math.max(30, fm.gs * 60 / mPerPx);
    g.strokeStyle = light ? '#1b2630' : '#ffe14a'; g.lineWidth = 1.5; g.setLineDash([3, 4]);
    g.beginPath(); g.moveTo(ax, ay); g.lineTo(ax + Math.sin(trk) * ahead, ay - Math.cos(trk) * ahead); g.stroke(); g.setLineDash([]);
    g.save(); g.translate(ax, ay); g.rotate(fm.heading);
    g.fillStyle = '#ffe14a'; g.strokeStyle = '#1b2228'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(0, -11); g.lineTo(2, -3); g.lineTo(10, 2); g.lineTo(10, 4); g.lineTo(2, 2); g.lineTo(1.5, 8); g.lineTo(4, 10); g.lineTo(-4, 10); g.lineTo(-1.5, 8); g.lineTo(-2, 2); g.lineTo(-10, 4); g.lineTo(-10, 2); g.lineTo(-2, -3); g.closePath(); g.fill(); g.stroke();
    g.restore();
    // ---- scale bar and status
    const nice = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500].find(v => v * nmPx > 70) || 500;
    const bw = nice * nmPx, bx = W - bw - 20, by = H - 22;
    g.fillStyle = halo; g.fillRect(bx - 8, by - 16, bw + 16, 28);
    g.strokeStyle = ink; g.lineWidth = 2; g.beginPath(); g.moveTo(bx, by - 4); g.lineTo(bx, by + 2); g.lineTo(bx + bw, by + 2); g.lineTo(bx + bw, by - 4); g.stroke();
    g.fillStyle = ink; g.font = '500 12px "Barlow Condensed", sans-serif'; g.textAlign = 'center'; g.fillText(`${nice} nm`, bx + bw / 2, by - 7); g.textAlign = 'left';
    g.fillStyle = 'rgba(30,41,51,.88)'; g.fillRect(10, H - 34, 300, 24);
    g.fillStyle = '#eef2f5'; g.font = '500 14px "Barlow Condensed", sans-serif';
    g.fillText(`Heading ${String(Math.round(wrap360(fm.heading / DEG))).padStart(3, '0')}°   ${Math.round(fm.gs / KT)} kt   ${Math.round(fm.alt / FT).toLocaleString()} ft`, 18, H - 22);
  }
}
function fmtTime(sec) { const m = Math.round(sec / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; }
