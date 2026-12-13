// Gate map for the menu: the departure airport's parking stands over satellite imagery (real
// layouts) or the chart (generated ones). Click a stand to park there; the stand list in the
// menu highlights its entry here on hover.
import { BASES, drawTiles, tileEpoch, mx, my } from './mapPanel.js';
import { DEG } from '../sim/math.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const MAGENTA = '#e05ae0', CYAN = '#36c5e0';

export class StandMap {
  // L: airport layout; spec: aircraft; selected(): index of the chosen stand; onPick(index)
  constructor(root, { L, spec, selected, onPick, onClose }) {
    Object.assign(this, { L, spec, selected, onPick, onClose });
    this.el = document.createElement('div');
    this.el.className = 'worldmap standmap';
    this.el.innerHTML = `<canvas aria-label="Map of the parking stands"></canvas>
      <div class="wm-head"><b>Click a stand to park there</b><span>${esc(L.apt.name)} · ${L.stands.length} stands${L.gn ? '' : ' (generated layout: this airport has no published stand data)'}</span></div>
      <div class="wm-tools"><button data-z="1" aria-label="Zoom in">+</button><button data-z="-1" aria-label="Zoom out">−</button><button class="wm-fit">Whole airport</button></div>
      <div class="sm-legend"><span><i class="ok"></i>Fits the ${esc(spec.short)}</span><span><i class="no"></i>Too small</span><span><i class="sel"></i>Your stand</span></div>
      <div class="wm-tip" hidden></div>
      <div class="map-credit">${L.gn ? 'Stands: X-Plane scenery gateway (GPL) · imagery © Esri' : 'base map © Esri'}</div>
      <button class="close" aria-label="Close the stand map">×</button>`;
    root.appendChild(this.el);
    this.canvas = this.el.querySelector('canvas');
    this.tip = this.el.querySelector('.wm-tip');
    this.el.querySelector('.close').onclick = () => this.close();
    this.el.querySelectorAll('[data-z]').forEach(b => b.onclick = () => this.zoomBy(+b.dataset.z));
    this.el.querySelector('.wm-fit').onclick = () => this.fit();
    // stand positions in map units, once
    this.geo = L.stands.map(s => { const [la, lo] = L.P.toGeo(...(s.stop || s.p)); return [mx(lo), my(la)]; });
    this.fit();
    this.bind();
    this.frame = this.frame.bind(this);
    this.raf = requestAnimationFrame(this.frame);
  }
  setSpec(spec) { this.spec = spec; this.el.querySelector('.sm-legend .ok').parentElement.lastChild.textContent = 'Fits the ' + spec.short; this.lastKey = null; }
  fits(s) { return this.spec.b <= (s.maxSpan ?? 36) + 0.01; }
  fit() {
    const g = this.geo;
    if (!g.length) { this.cx = mx(this.L.apt.lon); this.cy = my(this.L.apt.lat); this.zoom = 14; return; }
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [x, y] of g) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    this.cx = (x0 + x1) / 2; this.cy = (y0 + y1) / 2;
    const r = this.el.getBoundingClientRect();
    const span = Math.max((x1 - x0) / Math.max(200, r.width - 120), (y1 - y0) / Math.max(200, r.height - 200), 1e-7);
    this.zoom = Math.max(12, Math.min(17.5, Math.log2(1 / span)));
  }
  zoomBy(dz, px, py) {
    const z = Math.max(11, Math.min(19, this.zoom + dz));
    if (px !== undefined) {
      const r = this.canvas.getBoundingClientRect(), s0 = 2 ** this.zoom, s1 = 2 ** z;
      const wx = this.cx + (px - r.width / 2) / s0, wy = this.cy + (py - r.height / 2) / s0;
      this.cx = wx - (px - r.width / 2) / s1; this.cy = wy - (py - r.height / 2) / s1;
    }
    this.zoom = z;
  }
  // the menu list hovers a stand: ring it, and bring it into view if it is off the map
  highlight(i) {
    this.hl = i;
    if (i == null || !this.geo[i]) return;
    const r = this.canvas.getBoundingClientRect(), s = 2 ** this.zoom;
    const [x, y] = this.geo[i], sx = (x - this.cx) * s + r.width / 2, sy = (y - this.cy) * s + r.height / 2;
    if (sx < 40 || sy < 90 || sx > r.width - 40 || sy > r.height - 70) { this.cx = x; this.cy = y; }
  }
  P(i, W, H) { const s = 2 ** this.zoom, [x, y] = this.geo[i]; return [(x - this.cx) * s + W / 2, (y - this.cy) * s + H / 2]; }
  hit(px, py) {
    const r = this.canvas.getBoundingClientRect();
    let best = null, bd = 12;
    for (let i = 0; i < this.geo.length; i++) { const [x, y] = this.P(i, r.width, r.height); const d = Math.hypot(x - px, y - py); if (d < bd) { bd = d; best = i; } }
    return best;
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
        this.cx = drag.cx - (e.clientX - drag.x) / s; this.cy = drag.cy - (e.clientY - drag.y) / s;
      }
      this.hover = drag?.moved ? null : this.hit(px, py);
      this.showTip(px, py);
    });
    c.addEventListener('pointerup', e => {
      const [px, py] = local(e);
      if (drag && !drag.moved) { const i = this.hit(px, py); if (i != null) this.onPick(i); }
      drag = null;
    });
    c.addEventListener('pointerleave', () => { this.hover = null; this.showTip(); });
    c.addEventListener('wheel', e => { e.preventDefault(); const [px, py] = local(e); this.zoomBy(-Math.sign(e.deltaY) * 0.5, px, py); }, { passive: false });
  }
  showTip(px, py) {
    const i = this.hover;
    this.canvas.style.cursor = i != null ? 'pointer' : 'grab';
    if (i == null) { this.tip.hidden = true; return; }
    const s = this.L.stands[i];
    this.tip.hidden = false;
    this.tip.innerHTML = `<b>Stand ${esc(s.name)}</b><span>${esc(s.kind || 'stand')} · up to ${Math.round(s.maxSpan)} m wingspan</span>${s.airlines?.length ? `<small>${esc(s.airlines.slice(0, 6).join(' · '))}</small>` : ''}${this.fits(s) ? '' : `<small class="warn">Too small for the ${esc(this.spec.short)}</small>`}`;
    const r = this.canvas.getBoundingClientRect();
    this.tip.style.left = Math.min(px + 14, r.width - 250) + 'px';
    this.tip.style.top = Math.max(py - 60, 8) + 'px';
  }
  frame() {
    if (this.closed) return;
    this.raf = requestAnimationFrame(this.frame);
    const c = this.canvas, r = c.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    if (!r.width || !r.height) return;
    if (c.width !== Math.round(r.width * dpr) || c.height !== Math.round(r.height * dpr)) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); }
    const W = r.width, H = r.height, sel = this.selected();
    const key = [this.cx, this.cy, this.zoom, W, H, this.hover, this.hl, sel, this.spec.id, tileEpoch.n].join();
    const now = performance.now();
    if (key === this.lastKey && now > (this.fadeUntil || 0)) return;
    if (tileEpoch.n !== this.lastEpoch) { this.lastEpoch = tileEpoch.n; this.fadeUntil = now + 300; }
    this.lastKey = key;
    const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const base = this.L.gn ? BASES.sat : BASES.dark;
    g.fillStyle = base.bg; g.fillRect(0, 0, W, H);
    drawTiles(g, base.base, base.max, this.zoom, this.cx, this.cy, W, H, true, 1);
    if (this.L.gn) { g.fillStyle = 'rgba(8,14,20,.25)'; g.fillRect(0, 0, W, H); }
    else this.drawGenerated(g, W, H);
    const s = 2 ** this.zoom, mPerUnit = 2 * Math.PI * 6371000 * Math.cos(this.L.apt.lat) / 256, pxPerM = s / mPerUnit;
    const L = this.L;
    // stands: a lead-in tick along the heading and a dot on the stop line
    for (let i = 0; i < L.stands.length; i++) {
      const st = L.stands[i], [x, y] = this.P(i, W, H);
      if (x < -30 || y < -30 || x > W + 30 || y > H + 30) continue;
      const ok = this.fits(st), f = [Math.sin(st.hdg), -Math.cos(st.hdg)];
      const tick = Math.max(6, Math.min(26, st.maxSpan * 0.4 * pxPerM));
      g.strokeStyle = ok ? 'rgba(255,214,90,.9)' : 'rgba(170,176,182,.7)'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x - f[0] * tick, y - f[1] * tick); g.stroke();
      g.fillStyle = ok ? '#ffd65a' : '#8c949b';
      g.beginPath(); g.arc(x, y, ok ? 4 : 3, 0, 7); g.fill();
      g.strokeStyle = 'rgba(10,16,22,.85)'; g.lineWidth = 1; g.stroke();
    }
    // names where they fit
    const boxes = [[0, 0, W, 70], [0, H - 80, 330, 80], [W - 330, H - 40, 330, 40]];
    g.textBaseline = 'middle'; g.lineJoin = 'round'; g.font = '600 12px "Barlow Condensed", sans-serif';
    if (this.zoom >= 14.5) for (let i = 0; i < L.stands.length; i++) {
      const [x, y] = this.P(i, W, H), t = L.stands[i].name, w = g.measureText(t).width, bx = x + 6, by = y - 13;
      if (bx < 0 || by < 0 || bx + w > W || by + 12 > H) continue;
      if (boxes.some(b => bx < b[0] + b[2] && bx + w > b[0] && by < b[1] + b[3] && by + 12 > b[1])) continue;
      boxes.push([bx - 2, by - 1, w + 4, 14]);
      g.lineWidth = 3; g.strokeStyle = 'rgba(10,16,22,.9)'; g.strokeText(t, bx, by + 6); g.fillStyle = '#e9eef3'; g.fillText(t, bx, by + 6);
    }
    const ring = (i, col, label) => {
      if (i == null || !this.geo[i]) return;
      const [x, y] = this.P(i, W, H);
      g.strokeStyle = col; g.lineWidth = 3; g.beginPath(); g.arc(x, y, 10, 0, 7); g.stroke();
      if (!label) return;
      g.font = '700 15px "Barlow Condensed", sans-serif';
      const w = g.measureText(label).width;
      g.fillStyle = 'rgba(14,21,28,.9)'; g.fillRect(x + 14, y - 12, w + 12, 24);
      g.fillStyle = col; g.fillText(label, x + 20, y);
    };
    ring(this.hl ?? this.hover, '#ffffff', this.hl != null ? L.stands[this.hl]?.name : null);
    ring(sel, MAGENTA, L.stands[sel] ? 'Stand ' + L.stands[sel].name : null);
  }
  // generated airports: draw their runways, taxiways and aprons on the chart
  drawGenerated(g, W, H) {
    const L = this.L, s = 2 ** this.zoom;
    const toS = p => { const [la, lo] = L.P.toGeo(...p); return [(mx(lo) - this.cx) * s + W / 2, (my(la) - this.cy) * s + H / 2]; };
    const mPerUnit = 2 * Math.PI * 6371000 * Math.cos(L.apt.lat) / 256, pxPerM = s / mPerUnit;
    g.lineCap = 'round';
    for (const a of L.aprons) { const r = a.rect; const cs = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([u, v]) => toS([r.c[0] + r.u[0] * u * r.hl + r.n[0] * v * r.hw, r.c[1] + r.u[1] * u * r.hl + r.n[1] * v * r.hw])); g.fillStyle = '#4a5157'; g.beginPath(); cs.forEach((p, k) => k ? g.lineTo(...p) : g.moveTo(...p)); g.fill(); }
    for (const t of L.taxiways) { g.strokeStyle = '#596067'; g.lineWidth = Math.max(2, t.w * pxPerM); g.beginPath(); t.pts.map(toS).forEach((p, k) => k ? g.lineTo(...p) : g.moveTo(...p)); g.stroke(); }
    for (const rw of L.runways) { g.strokeStyle = '#2c3034'; g.lineWidth = Math.max(3, rw.w * pxPerM); g.beginPath(); g.moveTo(...toS(rw.a)); g.lineTo(...toS(rw.b)); g.stroke(); }
  }
  close() {
    if (this.closed) return;
    this.closed = true; cancelAnimationFrame(this.raf); this.el.remove(); this.onClose?.();
  }
}
