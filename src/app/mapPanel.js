// Moving map and flight-plan editor (M). Web-Mercator canvas map with a dark base map, the
// route as the magenta line, airports, navaids, traffic and the aircraft; the flight plan on the right.
import { DEG, FT, KT, NM, distance, wrap360 } from '../sim/math.js';
import { BINDINGS } from './input.js';
import { suggestCruise } from './route.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const TILE = 'https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/';
const tiles = new Map();
function tileImg(z, x, y) {
  const k = `${z}/${y}/${x}`;
  if (!tiles.has(k)) {
    const im = new Image(); im.crossOrigin = 'anonymous'; im.onerror = () => { im.failed = true; }; im.src = TILE + k;
    tiles.set(k, im);
    if (tiles.size > 300) tiles.delete(tiles.keys().next().value);
  }
  return tiles.get(k);
}
const mx = lon => (lon / Math.PI + 1) / 2 * 256, my = lat => (1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2 * 256;
const unx = x => (x / 256 * 2 - 1) * Math.PI, uny = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 256)));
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
    this.el.querySelector('.fp-side').innerHTML = `<h2>Keys</h2><div class="keys small">${BINDINGS.map(g => `<div><h4>${g.group}</h4><dl>${g.items.map(([, label, keys]) => `<dt>${label}</dt><dd>${keys.slice(0, 2).map(k => `<kbd>${keyLabel(k)}</kbd>`).join(' ')}</dd>`).join('')}</dl></div>`).join('')}</div><button class="link back">Back to the flight plan</button>`;
    this.el.querySelector('.back').onclick = () => this.renderSide();
  }
  render() {
    this.el.innerHTML = `<div class="map-wrap"><canvas></canvas><div class="map-tools"><button data-z="1" aria-label="Zoom in">+</button><button data-z="-1" aria-label="Zoom out">−</button><button class="follow on">Follow</button></div><div class="map-credit">Base map © Esri</div></div><aside class="fp-side"></aside><button class="close" aria-label="Close map">×</button>`;
    this.canvas = this.el.querySelector('canvas');
    this.el.querySelector('.close').onclick = () => this.toggle(false);
    this.el.querySelectorAll('[data-z]').forEach(b => b.onclick = () => { this.zoom = Math.max(3, Math.min(15, this.zoom + +b.dataset.z)); });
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
    this.canvas.addEventListener('wheel', e => { e.preventDefault(); this.zoom = Math.max(3, Math.min(15, this.zoom - Math.sign(e.deltaY) * 0.5)); }, { passive: false });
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
      <div class="fp-actions"><button class="primary lnav">${ap.lat === 'LNAV' ? 'Following the route' : 'Follow route (LNAV)'}</button><button class="vnav">${ap.vert === 'VNAV' ? 'Managed altitude on' : 'Managed altitude (VNAV)'}</button></div>
      <ol class="wps">${rows}</ol>
      <form class="addwp"><label>Add waypoint <input class="wp" placeholder="VOR, NDB or airport" maxlength="6"></label><button>Insert before next</button></form>
      <p class="err" role="alert"></p>
      <button class="link clear">Remove the flight plan</button>`;
    side.querySelector('.cruise').onchange = e => { fp.cruiseAlt = +e.target.value; };
    side.querySelector('.lnav').onclick = () => { sim.command('lnav'); this.renderSide(); };
    side.querySelector('.vnav').onclick = () => { sim.command('vnav'); this.renderSide(); };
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
    this.onMsg(`Route to ${dest.ident} loaded. Shift+N follows it.`);
    this.renderSide();
  }

  update(dt) {
    if (!this.open) return;
    const fp = this.sim.ap.fp;
    if (fp && fp.active !== this.lastActive) this.renderSide();
    this.t = (this.t || 0) + dt;
    if (this.t < 0.1) return; this.t = 0;
    const c = this.canvas, r = c.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    if (c.width !== Math.round(r.width * dpr) || c.height !== Math.round(r.height * dpr)) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); }
    const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = r.width, H = r.height;
    const s = Math.pow(2, this.zoom), [cx, cy] = this.centerPx();
    const P = (lat, lon) => [(mx(lon) - cx) * s + W / 2, (my(lat) - cy) * s + H / 2];
    g.fillStyle = '#1b2228'; g.fillRect(0, 0, W, H);
    const tz = Math.max(0, Math.min(16, Math.round(this.zoom))), k = Math.pow(2, tz), ts = 256 * s / k, n = 1 << tz;
    const x0 = Math.floor(cx * k / 256 - W / 2 / ts), y0 = Math.floor(cy * k / 256 - H / 2 / ts);
    for (let i = x0; i <= x0 + Math.ceil(W / ts) + 1; i++) for (let j = y0; j <= y0 + Math.ceil(H / ts) + 1; j++) {
      if (j < 0 || j >= n) continue;
      const im = tileImg(tz, ((i % n) + n) % n, j);
      if (im.complete && !im.failed && im.naturalWidth) g.drawImage(im, (i * 256 / k - cx) * s + W / 2, (j * 256 / k - cy) * s + H / 2, ts + 0.5, ts + 0.5);
    }
    const fm = this.sim.fm;
    const cLat = uny(cy), cLon = unx(cx);
    const radius = Math.hypot(W, H) / 2 / (s * 256) * 40075000 * Math.cos(cLat);
    g.font = '500 12px "Barlow Condensed", sans-serif'; g.textBaseline = 'middle';
    if (this.zoom >= 7) for (const { item } of this.db.near(cLat, cLon, Math.min(radius, 400000), 'n').slice(0, 300)) {
      const [x, y] = P(item.lat, item.lon);
      const vor = !item.type.startsWith('NDB');
      g.strokeStyle = vor ? '#36c5e0' : '#a07ad8'; g.lineWidth = 1.5;
      g.beginPath();
      if (vor) { for (let q = 0; q < 6; q++) { const a = q / 6 * Math.PI * 2; g.lineTo(x + Math.cos(a) * 6, y + Math.sin(a) * 6); } g.closePath(); } else g.arc(x, y, 4, 0, 7);
      g.stroke();
      if (this.zoom >= 8) { g.fillStyle = g.strokeStyle; g.fillText(item.ident, x + 9, y); }
    }
    for (const { item } of this.db.near(cLat, cLon, Math.min(radius, 500000)).slice(0, 400)) {
      if (item.type === 2 && this.zoom < 9) continue;
      const [x, y] = P(item.lat, item.lon);
      g.fillStyle = g.strokeStyle = item.type === 0 ? '#eef2f5' : '#b4c1cc';
      if (this.zoom >= 11) {
        g.lineWidth = Math.max(2, s * 256 / 40075000 * 45 / Math.cos(cLat));
        for (const rw of item.runways) { g.beginPath(); g.moveTo(...P(rw[1] * DEG, rw[2] * DEG)); g.lineTo(...P(rw[4] * DEG, rw[5] * DEG)); g.stroke(); }
      } else { g.beginPath(); g.arc(x, y, item.type === 0 ? 5 : 3.5, 0, 7); g.fill(); }
      if (item.type < 2 || this.zoom >= 10) g.fillText(item.ident, x + 8, y - 8);
    }
    if (fp) {
      g.strokeStyle = '#e05ae0'; g.lineWidth = 3; g.beginPath();
      fp.waypoints.forEach((w, i) => { const p = P(w.lat, w.lon); if (i) g.lineTo(...p); else g.moveTo(...p); });
      g.stroke();
      if (fp.legTo) { g.setLineDash([6, 6]); g.lineWidth = 2; g.beginPath(); g.moveTo(...P(fm.lat, fm.lon)); g.lineTo(...P(fp.legTo.lat, fp.legTo.lon)); g.stroke(); g.setLineDash([]); }
      g.font = '600 13px "Barlow Condensed", sans-serif';
      fp.waypoints.forEach((w, i) => {
        const [x, y] = P(w.lat, w.lon);
        g.fillStyle = i === fp.active ? '#e05ae0' : '#eef2f5';
        g.beginPath(); g.moveTo(x, y - 6); g.lineTo(x + 6, y); g.lineTo(x, y + 6); g.lineTo(x - 6, y); g.closePath(); g.fill();
        g.fillText(w.ident, x + 9, y + 10);
      });
    }
    const ils = this.sim.ap.ils;
    if (ils) {
      const far = P(ils.tlat - Math.cos(ils.hdg) * 15 * NM / 6371000, ils.tlon - Math.sin(ils.hdg) * 15 * NM / (6371000 * Math.cos(ils.tlat)));
      g.strokeStyle = 'rgba(54,197,224,.8)'; g.lineWidth = 1.5; g.setLineDash([10, 5]); g.beginPath(); g.moveTo(...P(ils.tlat, ils.tlon)); g.lineTo(...far); g.stroke(); g.setLineDash([]);
    }
    g.font = '500 11px "Barlow Condensed", sans-serif';
    for (const t of this.sim.trafficList?.() || []) {
      const [x, y] = P(t.lat, t.lon);
      g.save(); g.translate(x, y); g.rotate(t.hdg); g.fillStyle = '#f2a33a'; g.beginPath(); g.moveTo(0, -6); g.lineTo(4, 5); g.lineTo(-4, 5); g.closePath(); g.fill(); g.restore();
      if (this.zoom >= 9) { g.fillStyle = '#f2a33a'; g.fillText(t.callsign + (t.alt > 100 ? ' ' + Math.round(t.alt / 100) : ''), x + 7, y + 8); }
    }
    const [ax, ay] = P(fm.lat, fm.lon);
    g.save(); g.translate(ax, ay); g.rotate(fm.heading);
    g.fillStyle = '#ffe14a'; g.strokeStyle = '#1b2228'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(0, -11); g.lineTo(2, -3); g.lineTo(10, 2); g.lineTo(10, 4); g.lineTo(2, 2); g.lineTo(1.5, 8); g.lineTo(4, 10); g.lineTo(-4, 10); g.lineTo(-1.5, 8); g.lineTo(-2, 2); g.lineTo(-10, 4); g.lineTo(-10, 2); g.lineTo(-2, -3); g.closePath(); g.fill(); g.stroke();
    g.restore();
    g.fillStyle = 'rgba(30,41,51,.85)'; g.fillRect(10, H - 34, 250, 24);
    g.fillStyle = '#eef2f5'; g.font = '500 14px "Barlow Condensed", sans-serif';
    g.fillText(`Heading ${String(Math.round(wrap360(fm.heading / DEG))).padStart(3, '0')}°   ${Math.round(fm.gs / KT)} kt   ${Math.round(fm.alt / FT).toLocaleString()} ft`, 18, H - 22);
  }
}
function fmtTime(sec) { const m = Math.round(sec / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; }
