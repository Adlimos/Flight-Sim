// Airport ground surfaces painted into imagery tiles: pavement (with asphalt grain and concrete
// slabs), runways with their markings and rubber, taxiway lines, hold lines and stand markings.
//
// They used to be Cesium ground primitives: geometry clamped to the terrain with stencil shadow
// volumes, several full-screen passes a frame for each batch, which was most of the GPU time on the
// ground. A tile here is painted once (in a worker, src/world/airportPaint.worker.js) and from then
// on is just one more texture on the terrain it lies on: no cost per frame, no z-fighting, and
// sharp at any distance through the imagery's own mipmaps and levels of detail.
//
// Two halves: drawList() turns an airport (its layout and real surface data) into plain drawing
// items in the layout's local frame (metres east/north of the reference point, an equirectangular
// projection, so a tile is an axis-aligned rectangle in it); Painter draws the items that touch a
// tile into a 2D canvas context.
import { offsetLine, strokesFor, PAVEMENT } from './airportSurface.js';

// ------------------------------------------------------------------ the drawing list
const COL = {
  asphalt: '#3c3e41', runwayConcrete: '#8a8984', shoulder: '#57595b', taxi: '#46484b', apron: '#8f908d',
  grass: '#66793f', dirt: '#8d7b5e', yellow: '#e3b62c', white: '#efeee8', black: '#17191b', red: '#c8372d',
};
const flat = pts => { const o = new Array(pts.length * 2); pts.forEach((p, i) => { o[2 * i] = +p[0].toFixed(2); o[2 * i + 1] = +p[1].toFixed(2); }); return o; };
function bbOf(arrs, pad = 0) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const a of arrs) for (let i = 0; i < a.length; i += 2) { const x = a[i], y = a[i + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}
// a small deterministic random generator
function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }

// runway paint as rectangles in runway coordinates [lat0, lat1, d0, d1] (d from the `a` end)
const SEGS = { '0': 'abcdef', '1': 'bc', '2': 'abged', '3': 'abgcd', '4': 'fgbc', '5': 'afgcd', '6': 'afgedc', '7': 'abc', '8': 'abcdefg', '9': 'abcdfg', 'L': 'fed', 'R': 'efabgx', 'C': 'afed' };
function glyph(ch, W, H, t) {
  const out = [], s = SEGS[ch] || '';
  const seg = { a: [0, W, H - t, H], b: [W - t, W, H / 2, H], c: [W - t, W, 0, H / 2], d: [0, W, 0, t], e: [0, t, 0, H / 2], f: [0, t, H / 2, H], g: [0, W, H / 2 - t / 2, H / 2 + t / 2] };
  for (const k of s) { if (k === 'x') out.push([W * 0.45, W * 0.45 + t, 0, H / 2]); else if (!(ch === 'R' && k === 'c')) out.push(seg[k]); }
  return out;
}
function runwayMarkings(rw, size) {
  const L = rw.L, W = rw.w, out = [];
  const instrument = L > 1500 && size < 2;
  const R = (lat0, lat1, d0, d1, end) => out.push(end === 0 ? [lat0, lat1, d0, d1] : [-lat1, -lat0, L - d1, L - d0]);
  R(-W / 2 + 0.3, -W / 2 + 1.2, 0, L, 0); R(W / 2 - 1.2, W / 2 - 0.3, 0, L, 0);
  let clStart = 0, clEnd = L;
  for (const end of [0, 1]) {
    const disp = rw.disp[end] || 0;
    const nStripes = W >= 60 ? 16 : W >= 45 ? 12 : W >= 30 ? 8 : 6;
    const sw = 1.8, half = nStripes / 2, gap = Math.max(0.9, (W / 2 - 3 - half * sw) / half);
    for (let k = 0; k < half; k++) { const o = gap / 2 + k * (sw + gap) + 0.8; R(o, o + sw, disp + 6, disp + 36, end); R(-o - sw, -o, disp + 6, disp + 36, end); }
    if (disp > 30) { for (let d = 10; d < disp - 20; d += 40) R(-0.5, 0.5, d, d + 20, end); R(-W / 2 + 1, W / 2 - 1, disp, disp + 3, end); }
    const ident = rw.idents[end] || '';
    const num = ident.replace(/[LRC]$/, ''), side = (ident.match(/[LRC]$/) || [''])[0];
    const gh = Math.min(18, W * 0.4), gw = gh * 0.5, t = Math.max(0.9, gh * 0.12);
    const drawStr = (str, d0) => {
      const total = str.length * gw + (str.length - 1) * gw * 0.45;
      [...str].forEach((ch, i) => {
        const x0 = -total / 2 + i * gw * 1.45;
        // lat is positive to the left of the runway direction: mirror, so the text reads left to right
        for (const [a0, a1, b0, b1] of glyph(ch, gw, gh, t)) R(-(x0 + a1), -(x0 + a0), d0 + b0, d0 + b1, end);
      });
    };
    // the L / C / R letter nearer the threshold, the number beyond it
    if (side) { drawStr(side, disp + 46); drawStr(num, disp + 46 + gh + 6); } else drawStr(num, disp + 46);
    const afterNum = disp + 46 + gh + (side ? gh + 6 : 0) + 10;
    if (instrument) {
      const aw = Math.min(10, W * 0.2);
      R(-W / 2 + 4, -W / 2 + 4 + aw, disp + 300, disp + 345, end); R(W / 2 - 4 - aw, W / 2 - 4, disp + 300, disp + 345, end);
      for (const [d, n] of [[150, 3], [450, 2], [600, 2], [750, 1], [900, 1]]) for (let k = 0; k < n; k++) {
        const off = W / 2 - 4 - k * 3.2;
        R(-off, -off + 1.8, disp + d, disp + d + 22, end); R(off - 1.8, off, disp + d, disp + d + 22, end);
      }
    }
    if (end === 0) clStart = afterNum; else clEnd = L - afterNum;
  }
  const cw = W > 40 ? 0.9 : 0.6;
  for (let d = clStart; d < clEnd - 36; d += 60) R(-cw / 2, cw / 2, d, d + 36, 0);
  return out;
}

// items: { k: 'fill', col, a, rings: [flat xy], tex: 'conc'|'asph'|null }
//        { k: 'line', col, a, w, pts: flat xy, dash: [on, off] | null, cap }
export function drawList(L, S, seed = 1) {
  const items = [];
  const R = rng(seed);
  const fill = (rings, col, tex = null, a = 1, rule = 'evenodd') => { const r = rings.map(flat); items.push({ k: 'fill', col, a, rings: r, tex, rule, bb: bbOf(r) }); };
  // a pavement: the first ring is its outline, any others are holes. Filled by winding, outline one way
  // round and holes the other, so where a curved outline crosses itself it stays paved (even-odd
  // filling punched holes there, through to the satellite image)
  const area = r => { let a = 0; for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
  const orient = rings => rings.map((r, i) => (area(r) > 0) === (i === 0) ? r : r.slice().reverse());
  // min: the narrowest the line is drawn, in tile pixels, so paint stays a readable line on the coarser
  // levels used a little way off instead of breaking up into sub-pixel flecks
  const line = (pts, w, col, dash = null, a = 1, cap = 'butt', min = 0) => { if (pts.length < 2) return; const p = flat(pts); items.push({ k: 'line', col, a, w, min, pts: p, dash, cap, bb: bbOf([p], w / 2 + 0.1) }); };
  const shade = (hex, v) => { const n = parseInt(hex.slice(1), 16), f = c => Math.max(0, Math.min(255, Math.round(c * v))); return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`; };

  // pavement: the real outlines in the data's order (later areas lie on top), else the generated aprons
  if (S) for (const pv of S.pavements) {
    const css = PAVEMENT[pv.surface]; if (!css) continue;
    fill(orient(pv.rings), shade(css, 1 + (R() - 0.5) * 0.07), pv.surface === 2 ? 'conc' : pv.surface === 1 ? 'asph' : null, 1, 'nonzero');
  } else for (const a of L.aprons) {
    const c = a.rect, k = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([s, t]) => [c.c[0] + c.u[0] * s * c.hl + c.n[0] * t * c.hw, c.c[1] + c.u[1] * s * c.hl + c.n[1] * t * c.hw]);
    fill([k], COL.apron, 'conc');
  }
  // generated taxiways (no real network)
  if (!S && !L.gn) for (const t of L.taxiways) { line(t.pts, t.w + 8, COL.shoulder, null, 0.9, 'round'); }
  if (!S && !L.gn) for (const t of L.taxiways) { line(t.pts, t.w, COL.taxi, null, 1, 'round'); }

  // runways
  for (const rw of L.runways) {
    const P = (d, l) => [rw.a[0] + rw.u[0] * d + rw.n[0] * l, rw.a[1] + rw.u[1] * d + rw.n[1] * l];
    const quad = (d0, d1, l0, l1) => [P(d0, l0), P(d1, l0), P(d1, l1), P(d0, l1)];
    if (rw.surface > 1) { fill([quad(0, rw.L, -rw.w / 2, rw.w / 2)], rw.surface === 2 ? COL.grass : COL.dirt); continue; }
    fill([quad(-30, rw.L + 30, -rw.w / 2 - 7.5, rw.w / 2 + 7.5)], COL.shoulder, 'asph');
    fill([quad(0, rw.L, -rw.w / 2, rw.w / 2)], rw.surface === 1 ? COL.runwayConcrete : COL.asphalt, rw.surface === 1 ? 'conc' : 'asph');
    // rubber from touchdowns: dark streaks along the runway, heaviest in the middle of the zone
    for (const [d0, d1] of [[90, 750], [rw.L - 750, rw.L - 90]]) {
      if (d1 - d0 < 100) continue;
      for (let k = 0; k < 55; k++) {
        const l = (R() + R() + R() - 1.5) * rw.w * 0.3, len = 60 + R() * 260, s = d0 + R() * (d1 - d0 - len);
        line([P(s, l), P(s + len, l + (R() - 0.5) * 0.6)], 0.3 + R() * 1.2, '#141516', null, 0.03 + R() * 0.045, 'round');
      }
    }
    for (const [l0, l1, d0, d1] of runwayMarkings(rw, L.size)) fill([quad(d0, d1, l0, l1)], COL.white, null, 0.92);
  }

  // taxiway lines: the real paint (black borders under the rest), else generated centrelines
  if (S) {
    const black = [], paint = [];
    for (const ln of S.lines) {
      const st = strokesFor(ln.line); if (!st) continue;
      for (const [off, w, on, gap] of st.s) paint.push([offsetLine(ln.pts, off), w, st.color === 'white' ? COL.white : COL.yellow, on ? [on, gap] : null]);
      if (st.border) black.push([ln.pts, Math.max(...st.s.map(([o, w]) => Math.abs(o) + w / 2)) * 2 + 0.35]);
    }
    for (const [p, w] of black) line(p, w, COL.black, null, 0.8, 'butt', 2.6);
    for (const [p, w, c, d] of paint) line(p, w, c, d, 0.95, 'butt', 1.4);
  } else if (L.gn) for (const t of L.taxiways) line(t.pts, 0.5, COL.yellow, null, 0.95, 'round', 1.4);
  else for (const t of L.taxiways) line(t.pts, 0.5, COL.yellow, null, 0.95, 'butt', 1.4);

  // hold-short lines (the real paint has its own)
  if (!S) for (const h of L.holds) {
    const n = h.dir, u = [n[1], -n[0]], w = (L.size === 0 ? 23 : 18) / 2 + 2;
    for (const [off, dash] of [[0, null], [1.2, null], [3.2, [1, 1]], [4.4, [1, 1]]]) {
      const c0 = [h.p[0] + n[0] * off, h.p[1] + n[1] * off];
      line([[c0[0] - u[0] * w, c0[1] - u[1] * w], [c0[0] + u[0] * w, c0[1] + u[1] * w]], 0.35, COL.yellow, dash, 0.95, 'butt', 1.2);
    }
  }
  // stands: lead-in line to the nose stop bar, the stand box and a stand number plate
  for (const s of L.stands) {
    const stop = s.stop || s.p, f = [Math.sin(s.hdg), Math.cos(s.hdg)], l = [-f[1], f[0]];
    const Q = (fw, lat) => [stop[0] + f[0] * fw + l[0] * lat, stop[1] + f[1] * fw + l[1] * lat];
    const depth = Math.max(8, Math.min(60, Math.hypot(s.lead[0] - stop[0], s.lead[1] - stop[1])));
    if (!S) line(L.gn ? [Q(-depth, 0), stop] : [s.lead, Q(-depth * 0.55, 0), stop], 0.45, COL.yellow, null, 0.95, 'butt', 1.4);
    line([Q(0, -3), Q(0, 3)], 0.9, COL.yellow, null, 0.95, 'butt', 1.4);
    // the red safety line round the stand (where the aircraft and its wings sit)
    const half = (s.width || 36) / 2 + 1, back = Math.min(depth * 0.9, (s.len || 40) + 6);
    if (L.size < 2) line([Q(4, -half), Q(-back, -half)], 0.25, COL.red, null, 0.8, 'butt', 1);
    if (L.size < 2) line([Q(4, half), Q(-back, half)], 0.25, COL.red, null, 0.8, 'butt', 1);
  }
  const bb = bbOf(items.map(i => i.bb.slice()).flatMap(b => [[b[0], b[1], b[2], b[3]]]));
  const prim = L.prim || L.runways[0];
  return { items, bb, angle: prim ? Math.atan2(prim.u[1], prim.u[0]) : 0, seed };
}

// ------------------------------------------------------------------ painting tiles
const makeCanvas = (w, h) => {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
};
// grey noise in alpha: darker and lighter flecks
function noiseCanvas(n, seed, amp) {
  const c = makeCanvas(n, n), g = c.getContext('2d'), im = g.createImageData(n, n), R = rng(seed);
  for (let i = 0; i < n * n; i++) {
    const v = R(), light = v > 0.5;
    im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = light ? 255 : 0;
    im.data[i * 4 + 3] = Math.round(Math.abs(v - 0.5) * 2 * amp * 255);
  }
  g.putImageData(im, 0, 0);
  return c;
}
// soft mottling (stains, patching, wear): k x k noise blurred by drawing it small and scaling it up
function blotchCanvas(n, seed, k = 16, amp = 1) {
  const s = makeCanvas(k, k), sg = s.getContext('2d'), R = rng(seed);
  for (let y = 0; y < k; y++) for (let x = 0; x < k; x++) { const v = R(); sg.fillStyle = v > 0.5 ? `rgba(255,255,255,${(v - 0.5) * 0.12 * amp})` : `rgba(0,0,0,${(0.5 - v) * 0.2 * amp})`; sg.fillRect(x, y, 1, 1); }
  const c = makeCanvas(n, n), g = c.getContext('2d');
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  // tile seamlessly: the small image drawn at every wrap
  for (const dx of [-n, 0, n]) for (const dy of [-n, 0, n]) g.drawImage(s, dx, dy, n, n);
  return c;
}

export class Painter {
  constructor() {
    this.airports = new Map();
    this.grain = null;
  }
  ensureGrain(g) {
    if (this.grain) return;
    // each level: [canvas, metres per pattern pixel]
    // fine aggregate (4 cm), soft mottling (half a metre), stains and patches (a few metres)
    this.grain = [[noiseCanvas(128, 11, 0.09), 0.04], [blotchCanvas(256, 23, 48, 0.8), 0.12], [blotchCanvas(256, 37), 2.5]];
    this.patterns = this.grain.map(([c]) => g.createPattern(c, 'repeat'));
  }
  add(id, list) {
    for (const it of list.items) {
      const p = new Path2D();
      if (it.k === 'fill') for (const r of it.rings) { p.moveTo(r[0], r[1]); for (let i = 2; i < r.length; i += 2) p.lineTo(r[i], r[i + 1]); p.closePath(); }
      else { p.moveTo(it.pts[0], it.pts[1]); for (let i = 2; i < it.pts.length; i += 2) p.lineTo(it.pts[i], it.pts[i + 1]); }
      it.path = p;
    }
    this.airports.set(id, list);
  }
  remove(id) { this.airports.delete(id); }
  // does anything of this airport touch the box [x0, y0, x1, y1]?
  touches(id, b) { const A = this.airports.get(id); return !!A && !(A.bb[0] > b[2] || A.bb[2] < b[0] || A.bb[1] > b[3] || A.bb[3] < b[1]); }

  // draw the tile covering local box b = [x0, y0, x1, y1] (y north) into g (size px square)
  paint(g, id, b, size) {
    const A = this.airports.get(id);
    g.clearRect(0, 0, size, size);
    if (!A) return false;
    const sx = size / (b[2] - b[0]), sy = size / (b[3] - b[1]), px = Math.min(sx, sy); // pixels per metre
    g.setTransform(sx, 0, 0, -sy, -b[0] * sx, b[3] * sy);
    g.lineJoin = 'round';
    let drew = false;
    const hit = it => !(it.bb[0] > b[2] || it.bb[2] < b[0] || it.bb[1] > b[3] || it.bb[3] < b[1]);
    for (const it of A.items) {
      if (!hit(it)) continue;
      if (it.k === 'fill') {
        g.globalAlpha = it.a; g.fillStyle = it.col; g.fill(it.path, it.rule || 'evenodd');
        if (it.tex === 'conc' && px > 1.2) this.slabs(g, it, b, px, A);
      } else {
        const w = Math.max(it.w, (it.min || 0) / px);
        // thinner than a fifth of a pixel: invisible at this level
        if (w * px < 0.2) continue;
        g.globalAlpha = it.a; g.strokeStyle = it.col; g.lineWidth = w; g.lineCap = it.cap;
        g.setLineDash(it.dash || []);
        g.stroke(it.path);
      }
      drew = true;
    }
    g.setLineDash([]);
    if (!drew) { g.setTransform(1, 0, 0, 1, 0, 0); return false; }
    // grain over everything painted (pavement, and the paint on it), at the scales this level can show
    this.ensureGrain(g);
    g.globalCompositeOperation = 'source-atop';
    this.grain.forEach(([c, m], i) => {
      const pp = m * px; // screen pixels per pattern pixel
      if (pp < 0.7 || pp > 40) return;
      const pat = this.patterns[i];
      if (!pat.setTransform) return;
      pat.setTransform(new DOMMatrix([m, 0, 0, m, 0, 0]));
      g.globalAlpha = Math.min(1, (pp - 0.7) / 1.5);
      g.fillStyle = pat; g.fillRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
    });
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
    g.setTransform(1, 0, 0, 1, 0, 0);
    return true;
  }
  // concrete: slabs of slightly different tone, with dark joints between them, laid square to the
  // main runway
  slabs(g, it, b, px, A) {
    const S = 6, c = Math.cos(A.angle), s = Math.sin(A.angle);
    // the tile's corners in slab coordinates (u along the runway, v across)
    const cs = [[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]]].map(([x, y]) => [x * c + y * s, -x * s + y * c]);
    const u0 = Math.floor(Math.min(...cs.map(q => q[0])) / S), u1 = Math.ceil(Math.max(...cs.map(q => q[0])) / S);
    const v0 = Math.floor(Math.min(...cs.map(q => q[1])) / S), v1 = Math.ceil(Math.max(...cs.map(q => q[1])) / S);
    if ((u1 - u0) * (v1 - v0) > 1600) return;
    g.save();
    g.clip(it.path, it.rule || 'evenodd');
    g.transform(c, s, -s, c, 0, 0); // now in slab coordinates
    for (let i = u0; i < u1; i++) for (let j = v0; j < v1; j++) {
      let h = (i * 73856093) ^ (j * 19349663) ^ A.seed; h = Math.imul(h ^ (h >>> 13), 0x5bd1e995); h = ((h ^ (h >>> 15)) >>> 0) / 4294967296;
      g.globalAlpha = 0.012 + h * 0.035;
      g.fillStyle = h > 0.55 ? '#ffffff' : '#000000';
      g.fillRect(i * S, j * S, S, S);
    }
    if (px > 5) {
      g.globalAlpha = Math.min(0.45, (px - 5) / 20 + 0.15);
      g.strokeStyle = '#2a2a28'; g.lineWidth = Math.max(0.04, 0.6 / px);
      g.beginPath();
      for (let i = u0; i <= u1; i++) { g.moveTo(i * S, v0 * S); g.lineTo(i * S, v1 * S); }
      for (let j = v0; j <= v1; j++) { g.moveTo(u0 * S, j * S); g.lineTo(u1 * S, j * S); }
      g.stroke();
    }
    g.restore();
  }
}
