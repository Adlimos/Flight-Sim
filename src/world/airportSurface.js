// Real airport surfaces (scripts/build-airports.mjs): pavement outlines with their curves and
// holes, the painted lines with their lights, and the taxiway signs, from the X-Plane scenery
// gateway data in FlightGear's apt.dat (GPL v2). Decoded here into plain local geometry
// (metres east/north of the airport reference point, the same frame as the layouts).
const base = './data/ap/';
let indexP = null;
const cache = new Map();

export function surfaceIndex() {
  indexP ??= fetch(base + 'index.json').then(r => r.ok ? r.json() : []).then(a => new Set(a)).catch(() => new Set());
  return indexP;
}
export async function loadSurface(ident) {
  const idx = await surfaceIndex();
  if (!idx.has(ident)) return null;
  if (!cache.has(ident)) cache.set(ident, fetch(base + ident + '.json').then(r => r.ok ? r.json() : null).then(d => d && decode(d)).catch(() => null));
  return cache.get(ident);
}

// delta-encoded nodes (decimetres) -> [{ p: [x, y], c: [x, y] | null }] in metres
function nodes(enc) {
  const out = []; let x = 0, y = 0;
  for (const e of enc) { x += e[0]; y += e[1]; out.push({ p: [x / 10, y / 10], c: e.length > 2 ? [(x + e[2]) / 10, (y + e[3]) / 10] : null }); }
  return out;
}
// apt.dat curves: a node's control point leads out of it; the curve arriving at a node uses the
// control point mirrored through it
function tessellate(ns, closed) {
  const pts = [], n = ns.length, segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const A = ns[i], B = ns[(i + 1) % n];
    const p0 = A.p, p3 = B.p;
    const c1 = A.c, c2 = B.c ? [2 * B.p[0] - B.c[0], 2 * B.p[1] - B.c[1]] : null;
    if (!i) pts.push(p0);
    if (!c1 && !c2) { pts.push(p3); continue; }
    const q1 = c1 || c2, q2 = c2 || c1;
    const len = Math.hypot(q1[0] - p0[0], q1[1] - p0[1]) + Math.hypot(q2[0] - q1[0], q2[1] - q1[1]) + Math.hypot(p3[0] - q2[0], p3[1] - q2[1]);
    const k = Math.max(2, Math.min(24, Math.round(len / 3)));
    for (let j = 1; j <= k; j++) {
      const t = j / k, u = 1 - t;
      let x, y;
      if (c1 && c2) { x = u * u * u * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p3[0]; y = u * u * u * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p3[1]; }
      else { x = u * u * p0[0] + 2 * u * t * q1[0] + t * t * p3[0]; y = u * u * p0[1] + 2 * u * t * q1[1] + t * t * p3[1]; }
      pts.push([x, y]);
    }
  }
  // drop points closer than 15 cm (zero-length segments break the ground geometry)
  return pts.filter((q, k) => !k || Math.hypot(q[0] - pts[k - 1][0], q[1] - pts[k - 1][1]) > 0.15);
}
function decode(d) {
  return {
    pavements: d.p.map(([surface, ...rings]) => ({ surface, rings: rings.map(r => tessellate(nodes(r), true)).filter(r => r.length > 2) })).filter(p => p.rings.length),
    lines: d.l.map(([line, light, , enc]) => ({ line, light, pts: tessellate(nodes(enc), false) })).filter(l => l.pts.length > 1),
    signs: d.s.map(([x, y, hdg, text]) => ({ p: [x / 10, y / 10], hdg, text })),
  };
}

// ---------------------------------------------------------------- painting helpers
// a polyline offset sideways by d metres (left of the direction of travel is positive)
export function offsetLine(pts, d) {
  if (!d) return pts;
  return pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    return [p[0] - dy / L * d, p[1] + dx / L * d];
  });
}
// cut a polyline into dashes: on metres painted, off metres gap
export function dashes(pts, on, off) {
  const out = []; let pen = true, left = on, cur = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    let a = pts[i - 1]; const b = pts[i];
    let seg = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (seg >= left) {
      const t = left / seg, m = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      if (pen) { cur.push(m); out.push(cur); cur = null; } else cur = [m];
      pen = !pen; seg -= left; a = m; left = pen ? on : off;
    }
    left -= seg;
    if (pen) cur.push(b);
  }
  if (pen && cur && cur.length > 1) out.push(cur);
  return out.filter(d => d.length > 1 && Math.hypot(d[d.length - 1][0] - d[0][0], d[d.length - 1][1] - d[0][1]) > 0.2);
}
// points every `step` metres along a polyline
export function along(pts, step, start = step / 2) {
  const out = []; let need = start;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], seg = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let s = 0;
    while (s + need <= seg) { s += need; const t = s / seg; out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); need = step; }
    need -= seg - s;
  }
  return out;
}
// apt.dat line types -> strokes: [offset m, width m, dash on, dash off]; the 5x types are the same
// paint with a black border
const STROKES = {
  1: [[0, 0.3]], 2: [[0, 0.3, 3, 3]], 3: [[-0.25, 0.2], [0.25, 0.2]],
  4: [[0.45, 0.25], [0.15, 0.25], [-0.15, 0.25, 1, 1], [-0.45, 0.25, 1, 1]],
  5: [[0.15, 0.25, 1, 1], [-0.15, 0.25, 1, 1]], 6: [[0.6, 0.2], [-0.6, 0.2]], 7: [[0, 0.3, 1.5, 1.5]], 8: [[0.3, 0.25, 3, 3], [-0.3, 0.25, 3, 3]],
  9: [[0, 0.3, 1.5, 1.5]],
};
export function strokesFor(line) {
  if (line === 20) return { color: 'white', s: [[0, 0.2]] };
  if (line === 22) return { color: 'white', s: [[0, 0.2, 3, 3]] };
  const t = line > 50 && line < 60 ? line - 50 : line;
  const s = STROKES[t];
  return s ? { color: 'yellow', s, border: line > 50 } : null;
}
// apt.dat light types -> [css colour, spacing m]
export const LIGHTS = { 101: ['#3dff7a', 15], 102: ['#3a7bff', 30], 103: ['#ffb02e', 3], 104: ['#ffb02e', 3], 105: ['#ffb02e', 15, '#3dff7a'], 106: ['#ff3b30', 30], 107: ['#3dff7a', 15], 108: ['#ffb02e', 15, '#3dff7a'] };
export const PAVEMENT = { 1: '#4d5054', 2: '#9b9a94', 5: '#8f8a7f', 4: '#8a7552' };

// a taxiway sign as a canvas: {@Y} direction (black on yellow), {@L} location (yellow on black),
// {@R} mandatory (white on red), {@B} distance remaining (white on black); {^l} etc. are arrows
const ARROWS = { u: '↑', d: '↓', l: '←', r: '→', lu: '↖', ru: '↗', ld: '↙', rd: '↘' };
const signCache = new Map();
export function signCanvas(text) {
  if (signCache.has(text)) return signCache.get(text);
  const parts = []; let mode = 'Y', buf = '';
  const push = () => { if (buf) parts.push({ mode, t: buf }); buf = ''; };
  for (const m of text.matchAll(/\{([^}]*)\}|([^{]+)/g)) {
    if (m[2]) { buf += m[2]; continue; }
    for (const tok of m[1].split(',')) {
      const t = tok.trim();
      if (t[0] === '@') { push(); mode = t[1] || mode; }
      else if (t[0] === '^') buf += ARROWS[t.slice(1)] || '';
      else if (t === 'r1' || t === 'no-entry') buf += '⊗';
    }
  }
  push();
  const H = 64, c = document.createElement('canvas'), g = c.getContext('2d');
  g.font = '700 44px "Barlow Condensed", Arial Narrow, sans-serif';
  const cells = parts.flatMap(p => p.t.split('|').map((t, i) => ({ mode: p.mode, t: t.trim(), sep: i > 0 }))).filter(x => x.t);
  const W = Math.max(40, cells.reduce((a, x) => a + g.measureText(x.t).width + 26, 0));
  c.width = Math.ceil(W); c.height = H;
  g.font = '700 44px "Barlow Condensed", Arial Narrow, sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'center';
  let x = 0;
  for (const cell of cells) {
    const w = g.measureText(cell.t).width + 26;
    const [bg, fg] = { Y: ['#f2c21b', '#111'], L: ['#111', '#f2c21b'], R: ['#c8102e', '#fff'], B: ['#111', '#fff'] }[cell.mode] || ['#f2c21b', '#111'];
    g.fillStyle = bg; g.fillRect(x, 0, w, H);
    if (cell.mode === 'L') { g.strokeStyle = '#f2c21b'; g.lineWidth = 4; g.strokeRect(x + 4, 4, w - 8, H - 8); }
    if (cell.sep) { g.fillStyle = '#111'; g.fillRect(x, 0, 3, H); }
    g.fillStyle = fg; g.fillText(cell.t, x + w / 2, H / 2 + 2);
    x += w;
  }
  signCache.set(text, c);
  return c;
}
