// Taxi chart: once ATC gives a taxi clearance, a small heading-up map in the corner shows the
// cleared route over the airport (satellite imagery where the airport has a real layout), the
// aircraft, the taxiway names, where to hold short, and the next turn.
import { BASES, drawTiles, mx, my } from './mapPanel.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const MAGENTA = '#e05ae0';
const fmtDist = m => m >= 1000 ? (m / 1000).toFixed(1) + ' km' : Math.round(m / 10) * 10 + ' m';

export class TaxiMap {
  // L: airport layout. route: { pts: [[x, y]...] local metres, segNames: name of each leg,
  // title, via, end: 'hold' | 'stand', endLabel, rwyIdent }. pose(): { lat, lon, heading }.
  constructor(root, L, route, pose) {
    Object.assign(this, { L, route, pose });
    this.zoomAdj = 0;
    this.el = document.createElement('div');
    this.el.className = 'taxichart';
    this.el.innerHTML = `<div class="tc-head"><b>${esc(route.title)}</b><span class="tc-via">${esc(route.via)}</span></div>
      <canvas aria-label="Taxi route map"></canvas>
      <div class="tc-next" aria-live="polite"></div>
      <div class="tc-tools"><button data-z="1" aria-label="Zoom in">+</button><button data-z="-1" aria-label="Zoom out">−</button></div>
      <button class="close" aria-label="Hide the taxi map">×</button>`;
    root.appendChild(this.el);
    this.canvas = this.el.querySelector('canvas');
    this.next = this.el.querySelector('.tc-next');
    this.el.querySelector('.close').onclick = () => this.destroy();
    this.el.querySelectorAll('[data-z]').forEach(b => b.onclick = () => { this.zoomAdj = Math.max(-3, Math.min(2.5, this.zoomAdj + 0.5 * +b.dataset.z)); });
    // route geometry in map units, and cumulative distance along it
    const toM = p => { const [la, lo] = L.P.toGeo(...p); return [mx(lo), my(la)]; };
    this.m = route.pts.map(toM);
    this.cum = [0];
    for (let i = 1; i < route.pts.length; i++) this.cum.push(this.cum[i - 1] + Math.hypot(route.pts[i][0] - route.pts[i - 1][0], route.pts[i][1] - route.pts[i - 1][1]));
    this.twy = L.gn ? [] : L.taxiways.map(t => t.pts.map(toM));
    this.rwy = L.runways.map(r => ({ a: toM(r.a), b: toM(r.b), w: r.w, idents: r.idents }));
    this.mPerUnit = 2 * Math.PI * 6371000 * Math.cos(L.apt.lat) / 256;
    this.frame = this.frame.bind(this);
    this.raf = requestAnimationFrame(this.frame);
  }
  destroy() { if (this.dead) return; this.dead = true; cancelAnimationFrame(this.raf); this.el.remove(); }

  // where along the route the aircraft is: nearest point on any leg at or after the last one
  progress(here) {
    const P = this.route.pts;
    let best = { d: Infinity, i: this.leg ?? 0, t: 0 };
    for (let i = Math.max(0, (this.leg ?? 0) - 1); i < P.length - 1; i++) {
      const a = P[i], b = P[i + 1], ab = [b[0] - a[0], b[1] - a[1]], L2 = ab[0] ** 2 + ab[1] ** 2 || 1;
      const t = Math.max(0, Math.min(1, ((here[0] - a[0]) * ab[0] + (here[1] - a[1]) * ab[1]) / L2));
      const d = Math.hypot(a[0] + ab[0] * t - here[0], a[1] + ab[1] * t - here[1]);
      if (d < best.d - 0.5) best = { d, i, t };
    }
    this.leg = best.i;
    const along = this.cum[best.i] + best.t * (this.cum[best.i + 1] - this.cum[best.i]);
    return { ...best, along, left: this.cum[this.cum.length - 1] - along };
  }
  // the next point where the route changes taxiway, or turns more than 35 degrees
  nextTurn(pr) {
    const P = this.route.pts, N = this.route.segNames;
    for (let i = pr.i + 1; i < P.length - 1; i++) {
      const a = P[i - 1], b = P[i], c = P[i + 1];
      const h1 = Math.atan2(b[0] - a[0], b[1] - a[1]), h2 = Math.atan2(c[0] - b[0], c[1] - b[1]);
      let turn = (h2 - h1) * 180 / Math.PI; turn = ((turn + 540) % 360) - 180;
      const named = N[i] && N[i] !== N[i - 1] && !/^(APRON|STAND|RWY)$/.test(N[i]);
      if (named || Math.abs(turn) > 35) {
        const dist = this.cum[i] - pr.along;
        if (dist < 4) continue;
        const dir = Math.abs(turn) < 20 ? 'Continue' : turn < 0 ? 'Turn left' : 'Turn right';
        return `${dir}${named ? ' onto ' + N[i] : ''} in ${fmtDist(dist)}`;
      }
    }
    return null;
  }
  frame(now) {
    if (this.dead) return;
    this.raf = requestAnimationFrame(this.frame);
    if (now - (this.last || 0) < 50) return; // 20 frames a second is plenty for taxiing
    this.last = now;
    const c = this.canvas, r = c.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    if (!r.width || !r.height) return;
    if (c.width !== Math.round(r.width * dpr) || c.height !== Math.round(r.height * dpr)) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); }
    const W = r.width, H = r.height, ps = this.pose(), L = this.L;
    const here = L.P.toLocal(ps.lat, ps.lon), pr = this.progress(here);
    // zoom: about 450 m ahead fills the map, opening out a little when the next turn is far away
    const ahead = Math.max(250, Math.min(900, pr.left + 80));
    const pxPerM = Math.min(H * 0.62 / ahead, 1.6) * 2 ** this.zoomAdj;
    const zoom = Math.log2(pxPerM * this.mPerUnit), s = 2 ** zoom;
    const cx = mx(ps.lon), cy = my(ps.lat), ox = W / 2, oy = H * 0.66;
    const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const base = L.gn ? BASES.sat : BASES.dark;
    g.fillStyle = base.bg; g.fillRect(0, 0, W, H);
    // everything below is drawn heading-up: rotate the world about the aircraft
    g.save(); g.translate(ox, oy); g.rotate(-ps.heading);
    const D = Math.ceil(Math.hypot(W, H) * 1.6);
    g.translate(-D / 2, -D / 2);
    drawTiles(g, base.base, base.max, zoom, cx, cy, D, D, true, 1);
    g.translate(D / 2, D / 2);
    if (L.gn) { g.fillStyle = 'rgba(8,14,20,.3)'; g.fillRect(-D / 2, -D / 2, D, D); }
    const S = p => [(p[0] - cx) * s, (p[1] - cy) * s];
    const path = (pts, close) => { g.beginPath(); pts.forEach((p, k) => { const q = S(p); k ? g.lineTo(...q) : g.moveTo(...q); }); if (close) g.closePath(); };
    g.lineCap = g.lineJoin = 'round';
    for (const t of this.twy) { g.strokeStyle = '#59616a'; g.lineWidth = Math.max(2, 16 * pxPerM); path(t); g.stroke(); }
    for (const rw of this.rwy) {
      g.strokeStyle = L.gn ? 'rgba(255,255,255,.28)' : '#2c3034'; g.lineWidth = Math.max(3, rw.w * pxPerM); path([rw.a, rw.b]); g.stroke();
    }
    // the route: travelled part faint, the rest magenta over a dark casing
    const m = this.m, cut = pr.i + 1;
    const curM = [m[pr.i][0] + (m[pr.i + 1][0] - m[pr.i][0]) * pr.t, m[pr.i][1] + (m[pr.i + 1][1] - m[pr.i][1]) * pr.t];
    const rest = [curM, ...m.slice(cut)], done = [...m.slice(0, cut), curM];
    g.strokeStyle = 'rgba(224,90,224,.35)'; g.lineWidth = 4; path(done); g.stroke();
    g.strokeStyle = 'rgba(12,16,22,.85)'; g.lineWidth = 9; path(rest); g.stroke();
    g.strokeStyle = MAGENTA; g.lineWidth = 5; path(rest); g.stroke();
    // the end: a red hold-short bar across the route, or a ring on the stand
    const end = S(m[m.length - 1]), pre = S(m[Math.max(0, m.length - 2)]);
    const ang = Math.atan2(end[1] - pre[1], end[0] - pre[0]);
    if (this.route.end === 'hold') {
      g.save(); g.translate(...end); g.rotate(ang);
      g.fillStyle = '#ff4b3e'; g.fillRect(-3, -14, 6, 28); g.fillStyle = '#ffd34a'; g.fillRect(4, -14, 3, 28);
      g.restore();
    } else { g.strokeStyle = MAGENTA; g.lineWidth = 3; g.beginPath(); g.arc(...end, 9, 0, 7); g.stroke(); }
    g.restore();

    // labels, drawn upright: taxiway names where the route joins them, runway idents, the end
    const rot = p => { const [x, y] = S(p), ch = Math.cos(-ps.heading), sh = Math.sin(-ps.heading); return [ox + x * ch - y * sh, oy + x * sh + y * ch]; };
    g.textBaseline = 'middle'; g.textAlign = 'center';
    const tag = (p, text, fg, bgc, font = '700 13px "Barlow Condensed", sans-serif') => {
      const [x, y] = rot(p); if (x < -40 || y < -20 || x > W + 40 || y > H + 20) return;
      g.font = font; const w = g.measureText(text).width + 10;
      g.fillStyle = bgc; g.fillRect(x - w / 2, y - 9, w, 18); g.fillStyle = fg; g.fillText(text, x, y + 0.5);
    };
    for (const rw of this.rwy) { tag(rw.a, rw.idents[0], '#fff', 'rgba(20,24,28,.85)'); tag(rw.b, rw.idents[1], '#fff', 'rgba(20,24,28,.85)'); }
    const N = this.route.segNames;
    for (let i = 0; i < N.length; i++) {
      if (!N[i] || N[i] === N[i - 1] || /^(APRON|STAND|RWY)$/.test(N[i])) continue;
      const a = m[i], b = m[i + 1];
      tag([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], N[i], '#1a1300', '#ffd34a');
    }
    tag(m[m.length - 1], this.route.endLabel, '#fff', this.route.end === 'hold' ? 'rgba(190,40,32,.95)' : 'rgba(150,50,150,.95)');
    // the aircraft
    g.save(); g.translate(ox, oy);
    g.fillStyle = '#fff'; g.strokeStyle = 'rgba(10,14,20,.9)'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(0, -11); g.lineTo(7, 8); g.lineTo(0, 4); g.lineTo(-7, 8); g.closePath(); g.stroke(); g.fill();
    g.restore();

    const off = pr.d > 60;
    const nt = off ? 'Off the cleared route: rejoin the magenta line' : this.nextTurn(pr);
    const text = nt || (this.route.end === 'hold' ? `Hold short of runway ${this.route.rwyIdent} in ${fmtDist(pr.left)}` : `${this.route.endLabel} in ${fmtDist(pr.left)}`);
    if (text !== this.nextText) { this.nextText = text; this.next.textContent = text; this.next.classList.toggle('warn', off); }
  }
}
