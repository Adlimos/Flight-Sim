// World map for the menu: browse every airport on a Web-Mercator chart and click one to make it the
// departure or the destination. Shows the planned great-circle route between the two.
import { BASES, drawTiles, tileEpoch, mx, my } from './mapPanel.js';
import { drawWorldBase } from './worldBase.js';
import { NM, distance } from '../sim/math.js';
import { buildRoute } from './route.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const CYAN = '#36c5e0', MAGENTA = '#e05ae0';

// points along the great circle between two airports (radians)
function greatCircle(a, b, n = 96) {
  const d = distance(a.lat, a.lon, b.lat, b.lon) / 6371000;
  if (d < 1e-6) return [[a.lat, a.lon]];
  const out = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n, A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(a.lat) * Math.cos(a.lon) + B * Math.cos(b.lat) * Math.cos(b.lon);
    const y = A * Math.cos(a.lat) * Math.sin(a.lon) + B * Math.cos(b.lat) * Math.sin(b.lon);
    const z = A * Math.sin(a.lat) + B * Math.sin(b.lat);
    out.push([Math.atan2(z, Math.hypot(x, y)), Math.atan2(y, x)]);
  }
  return out;
}

export class WorldMap {
  // field: 'airport' (departure) or 'dest'; onPick(ident) when an airport is clicked
  constructor(root, { db, S, field, onPick, onClose }) {
    Object.assign(this, { db, S, field, onPick, onClose });
    this.el = document.createElement('div');
    this.el.className = 'worldmap';
    this.el.innerHTML = `<canvas aria-label="World map of airports"></canvas>
      <div class="wm-head"><b></b><span>Drag to pan, scroll to zoom. Zoom in for smaller airports.</span></div>
      <div class="wm-tools"><button data-z="1" aria-label="Zoom in">+</button><button data-z="-1" aria-label="Zoom out">−</button><button class="wm-world">Whole world</button></div>
      <div class="wm-tip" hidden></div>
      <div class="map-credit">Natural Earth · base map © Esri</div>
      <button class="close" aria-label="Close world map">×</button>`;
    root.appendChild(this.el);
    this.canvas = this.el.querySelector('canvas');
    this.tip = this.el.querySelector('.wm-tip');
    this.el.querySelector('.close').onclick = () => this.close();
    this.el.querySelectorAll('[data-z]').forEach(b => b.onclick = () => this.zoomBy(+b.dataset.z));
    this.el.querySelector('.wm-world').onclick = () => { this.zoom = 1.6; this.cx = 128; this.cy = 140; };
    this.setField(field);
    this.fit();
    this.bind();
    this.large = db.airports.filter(a => a.type === 0);
    this.medium = db.airports.filter(a => a.type === 1);
    this.small = db.airports.filter(a => a.type === 2);
    this.frame = this.frame.bind(this);
    this.raf = requestAnimationFrame(this.frame);
  }
  setField(field) {
    this.field = field;
    this.el.querySelector('.wm-head b').textContent = field === 'dest' ? 'Click an airport to fly to it' : 'Click an airport to start there';
  }
  // frame the departure and destination, or the departure on its own
  fit() {
    const f = this.S.flight, a = this.db.get(f.airport), b = f.dest && this.db.get(f.dest);
    if (a && b) {
      const x0 = mx(a.lon), x1 = mx(b.lon), y0 = my(a.lat), y1 = my(b.lat);
      this.cx = (x0 + x1) / 2; this.cy = (y0 + y1) / 2;
      const r = this.el.getBoundingClientRect(), span = Math.max(Math.abs(x1 - x0) / Math.max(200, r.width - 300), Math.abs(y1 - y0) / Math.max(200, r.height - 220), 1e-6);
      this.zoom = Math.max(1.6, Math.min(9, Math.log2(1 / span)));
    } else if (a) { this.cx = mx(a.lon); this.cy = my(a.lat); this.zoom = 4; }
    else { this.cx = 128; this.cy = 140; this.zoom = 1.6; }
  }
  zoomBy(dz, px, py) {
    const z = Math.max(1.3, Math.min(13, this.zoom + dz));
    if (px !== undefined) {
      // keep the point under the cursor fixed
      const r = this.canvas.getBoundingClientRect(), s0 = 2 ** this.zoom, s1 = 2 ** z;
      const wx = this.cx + (px - r.width / 2) / s0, wy = this.cy + (py - r.height / 2) / s0;
      this.cx = wx - (px - r.width / 2) / s1; this.cy = wy - (py - r.height / 2) / s1;
    }
    this.zoom = z;
  }
  bind() {
    const c = this.canvas;
    let drag = null;
    const local = e => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    c.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, cx: this.cx, cy: this.cy, moved: false }; c.setPointerCapture(e.pointerId); });
    c.addEventListener('pointermove', e => {
      const [px, py] = local(e);
      if (drag) {
        if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) drag.moved = true;
        const s = 2 ** this.zoom;
        this.cx = drag.cx - (e.clientX - drag.x) / s; this.cy = Math.max(0, Math.min(256, drag.cy - (e.clientY - drag.y) / s));
      }
      this.hover = drag?.moved ? null : this.hit(px, py);
      this.showTip(px, py);
    });
    c.addEventListener('pointerup', e => {
      const [px, py] = local(e);
      if (drag && !drag.moved) { const a = this.hit(px, py); if (a) this.onPick(a.ident); }
      drag = null;
    });
    c.addEventListener('pointerleave', () => { this.hover = null; this.showTip(); });
    c.addEventListener('wheel', e => { e.preventDefault(); const [px, py] = local(e); this.zoomBy(-Math.sign(e.deltaY) * 0.5, px, py); }, { passive: false });
  }
  showTip(px, py) {
    const a = this.hover;
    this.canvas.style.cursor = a ? 'pointer' : 'grab';
    if (!a) { this.tip.hidden = true; return; }
    this.tip.hidden = false;
    this.tip.innerHTML = `<b>${esc(a.ident)}</b>${a.iata ? ` <i>${esc(a.iata)}</i>` : ''}<span>${esc(a.name)}</span><small>${esc(a.city)}${a.city ? ', ' : ''}${esc(a.country)} · ${a.elev.toLocaleString()} ft</small>`;
    const r = this.canvas.getBoundingClientRect();
    this.tip.style.left = Math.min(px + 14, r.width - 250) + 'px';
    this.tip.style.top = Math.max(py - 54, 8) + 'px';
  }
  // which airports are drawn at this zoom
  visible() {
    const out = [...this.large];
    if (this.zoom >= 4.5) out.push(...this.medium);
    if (this.zoom >= 7.5) out.push(...this.small);
    return out;
  }
  // screen position of a lat/lon, wrapped to the copy of the world nearest the view centre
  P(lat, lon, W, H) {
    const s = 2 ** this.zoom;
    let x = mx(lon) - this.cx;
    x -= Math.round(x / 256) * 256;
    return [x * s + W / 2, (my(lat) - this.cy) * s + H / 2];
  }
  hit(px, py) {
    const r = this.canvas.getBoundingClientRect();
    let best = null, bd = 11;
    for (const a of this.visible()) {
      const [x, y] = this.P(a.lat, a.lon, r.width, r.height);
      const d = Math.hypot(x - px, y - py) - (a.type === 0 ? 2 : 0);
      if (d < bd) { bd = d; best = a; }
    }
    return best;
  }
  frame() {
    if (this.closed) return;
    this.raf = requestAnimationFrame(this.frame);
    const c = this.canvas, r = c.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    if (!r.width || !r.height) return;
    if (c.width !== Math.round(r.width * dpr) || c.height !== Math.round(r.height * dpr)) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); }
    const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = r.width, H = r.height, base = BASES.dark;
    this.cx = ((this.cx % 256) + 256) % 256;
    // redraw only when something changed: the view, the hover, the selection, a tile arriving or fading in
    const f0 = this.S.flight;
    const key = [this.cx, this.cy, this.zoom, W, H, this.hover?.ident, f0.airport, f0.dest, tileEpoch.n].join();
    const now = performance.now();
    if (key === this.lastKey && now > (this.fadeUntil || 0)) return;
    if (tileEpoch.n !== this.lastEpoch) { this.lastEpoch = tileEpoch.n; this.fadeUntil = now + 300; }
    this.lastKey = key;
    const based = drawWorldBase(g, this.zoom, this.cx, this.cy, W, H, dpr);
    if (!based) this.lastKey = null; // keep trying until the base map has loaded
    // street-level detail from the online tiles once zoomed in; the vector base shows until they arrive
    // (blended in between zoom 5 and 7 so the two styles cross-fade rather than pop)
    if (this.zoom >= 5) drawTiles(g, base.base, base.max, this.zoom, this.cx, this.cy, W, H, this.zoom >= 7, Math.min(1, (this.zoom - 5) / 2 + 0.25));
    const f = this.S.flight, dep = this.db.get(f.airport), dest = f.dest && this.db.get(f.dest);
    // airports: dots, larger for the big ones; names where they fit
    // keep names clear of the heading, the close button and the zoom buttons
    const boxes = [[0, 0, W, 84], [0, H - 76, 200, 76]];
    const label = (text, x, y, color, font) => {
      g.font = font; const w = g.measureText(text).width, h = 13, bx = x + 8, by = y - 14;
      if (bx < 0 || by < 0 || bx + w > W || by + h > H) return;
      if (boxes.some(b => bx < b[0] + b[2] && bx + w > b[0] && by < b[1] + b[3] && by + h > b[1])) return;
      boxes.push([bx - 2, by - 1, w + 4, h + 2]);
      g.lineWidth = 3; g.strokeStyle = 'rgba(14,21,28,.85)'; g.strokeText(text, bx, by + h / 2); g.fillStyle = color; g.fillText(text, bx, by + h / 2);
    };
    g.textBaseline = 'middle'; g.lineJoin = 'round';
    // route first, so the airports sit on top of it
    const route = dep && dest ? this.route(dep, dest) : [];
    if (route.length > 1) {
      g.strokeStyle = MAGENTA; g.lineWidth = 2.5; g.beginPath();
      let prev = null;
      for (let i = 1; i < route.length; i++) for (const [la, lo] of greatCircle(route[i - 1], route[i], 24)) {
        const p = this.P(la, lo, W, H);
        if (!prev || Math.abs(p[0] - prev[0]) > W / 2) g.moveTo(...p); else g.lineTo(...p);
        prev = p;
      }
      g.stroke();
    }
    const all = this.visible();
    const showNames = this.zoom >= 3.2;
    for (const a of all) {
      const [x, y] = this.P(a.lat, a.lon, W, H);
      if (x < -20 || y < -20 || x > W + 20 || y > H + 20) continue;
      const R = a.type === 0 ? 3.2 : a.type === 1 ? 2.4 : 1.8;
      g.fillStyle = a.type === 0 ? '#9cc3f0' : a.type === 1 ? '#7f9fbf' : '#8a96a0';
      g.beginPath(); g.arc(x, y, R, 0, 7); g.fill();
    }
    // names after all the dots, big airports winning the space
    if (showNames) for (const a of all) {
      if (a.type === 2 && this.zoom < 9) continue;
      const [x, y] = this.P(a.lat, a.lon, W, H);
      if (x < 0 || y < 0 || x > W || y > H) continue;
      label(this.zoom >= 7 ? `${a.ident} ${a.city || ''}`.trim() : a.ident, x, y, a.type === 0 ? '#dce8f5' : '#b4c1cc', `${a.type === 0 ? 600 : 500} 12px "Barlow Condensed", sans-serif`);
    }
    // the VORs the route flies over
    for (const w of route) {
      if (w.kind !== 'vor') continue;
      const [x, y] = this.P(w.lat, w.lon, W, H);
      if (x < -10 || y < -10 || x > W + 10 || y > H + 10) continue;
      g.fillStyle = 'rgba(14,21,28,.9)'; g.strokeStyle = MAGENTA; g.lineWidth = 2;
      g.beginPath(); for (let k = 0; k < 6; k++) { const t = k * Math.PI / 3; g[k ? 'lineTo' : 'moveTo'](x + 5 * Math.cos(t), y + 5 * Math.sin(t)); } g.closePath(); g.fill(); g.stroke();
      if (this.zoom >= 3.5) label(w.ident, x, y, '#f0b4f0', '600 12px "Barlow Condensed", sans-serif');
    }
    // departure, destination and the hovered airport
    const mark = (a, col, text) => {
      const [x, y] = this.P(a.lat, a.lon, W, H);
      g.strokeStyle = col; g.lineWidth = 3; g.beginPath(); g.arc(x, y, 8, 0, 7); g.stroke();
      g.fillStyle = col; g.beginPath(); g.arc(x, y, 3.5, 0, 7); g.fill();
      g.font = '700 14px "Barlow Condensed", sans-serif';
      const w = g.measureText(text).width;
      g.fillStyle = 'rgba(14,21,28,.88)'; g.fillRect(x + 12, y - 11, w + 10, 22);
      g.fillStyle = col; g.fillText(text, x + 17, y);
    };
    if (this.hover && this.hover !== dep && this.hover !== dest) {
      const [x, y] = this.P(this.hover.lat, this.hover.lon, W, H);
      g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.arc(x, y, 7, 0, 7); g.stroke();
    }
    if (dest) mark(dest, MAGENTA, dep ? `${dest.ident}  ${Math.round(distance(dep.lat, dep.lon, dest.lat, dest.lon) / NM).toLocaleString()} nm` : dest.ident);
    if (dep) mark(dep, CYAN, dep.ident);
  }
  // the planned route between the two airports: the same VORs the flight plan will use
  route(dep, dest) {
    const k = dep.ident + '>' + dest.ident;
    if (this.routeKey !== k) {
      this.routeKey = k;
      try { this.routeWps = buildRoute(this.db, { speeds: {} }, { origin: dep, dest, cruiseAlt: 10000 }).waypoints; }
      catch { this.routeWps = [dep, dest]; }
    }
    return this.routeWps;
  }
  close() {
    if (this.closed) return;
    this.closed = true; cancelAnimationFrame(this.raf); this.el.remove(); this.onClose?.();
  }
}
