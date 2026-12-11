// Geometry helpers for the procedural aircraft. Everything is authored in body axes
// (x forward, y right, z down) and written to glTF as x forward, y left, z up.
import { Mesh } from './glb.js';

export const M = (x, y, z) => [x, -y, -z];
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
// rounded "elliptic" ramp 0..1: steep at 0, flat at 1
export const ell = (s, a = 2, b = 0.5) => Math.pow(1 - Math.pow(1 - clamp(s, 0, 1), a), b);
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const len = a => Math.hypot(a[0], a[1], a[2]);
export const norm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

// A mesh that remembers which vertex ranges should get position-welded (seamless) normals.
export class Part extends Mesh {
  constructor() { super(); this.welds = []; }
  v(p, uv = [0, 0]) { return this.vert(M(p[0], p[1], p[2]), uv); }
  finish() {
    if (!this.idx.length) return this;
    this.computeNormals(true);
    for (const [a, b] of this.welds) {
      const groups = new Map();
      for (let i = a; i < b; i++) {
        const k = `${Math.round(this.pos[i * 3] * 2000)},${Math.round(this.pos[i * 3 + 1] * 2000)},${Math.round(this.pos[i * 3 + 2] * 2000)}`;
        let g = groups.get(k); if (!g) groups.set(k, g = []); g.push(i);
      }
      const N = this.nrm, out = new Map();
      for (const g of groups.values()) {
        if (g.length < 2) continue;
        // average only normals within the crease angle, so hard edges (trailing edges, cut faces) stay sharp
        for (const i of g) {
          let x = 0, y = 0, z = 0;
          for (const j of g) {
            const d = N[i * 3] * N[j * 3] + N[i * 3 + 1] * N[j * 3 + 1] + N[i * 3 + 2] * N[j * 3 + 2];
            if (d > 0.45) { x += N[j * 3]; y += N[j * 3 + 1]; z += N[j * 3 + 2]; }
          }
          const l = Math.hypot(x, y, z); if (l > 1e-9) out.set(i, [x / l, y / l, z / l]);
        }
      }
      for (const [i, n] of out) { N[i * 3] = n[0]; N[i * 3 + 1] = n[1]; N[i * 3 + 2] = n[2]; }
    }
    return this;
  }
}

// rows[i][k] = [x,y,z]; uvs optional same shape. Quads between consecutive rows.
export function grid(m, rows, uvs = null, { weld = true, flip = false } = {}) {
  const start = m.count;
  const idx = rows.map((r, i) => r.map((p, k) => m.v(p, uvs ? uvs[i][k] : [i / Math.max(1, rows.length - 1), k / Math.max(1, r.length - 1)])));
  for (let i = 0; i < idx.length - 1; i++) for (let k = 0; k < idx[i].length - 1; k++) {
    const a = idx[i][k], b = idx[i][k + 1], c = idx[i + 1][k + 1], d = idx[i + 1][k];
    if (flip) m.quad(a, d, c, b); else m.quad(a, b, c, d);
  }
  if (weld) m.welds.push([start, m.count]);
  return idx;
}
// fan-close a ring (array of points) to a centre point
export function cap(m, ring, centre, uv = [0.5, 0.5], flip = false) {
  const c = m.v(centre, uv);
  const r = ring.map(p => m.v(p, uv));
  for (let k = 0; k < r.length - 1; k++) flip ? m.tri(c, r[k + 1], r[k]) : m.tri(c, r[k], r[k + 1]);
}

// Surface of revolution around an arbitrary axis. profile: [[t, r], ...] (t along the axis from `o`).
// opts.ry/rz scale the ring (ellipse), opts.shape(th) -> [cy, cz] ring shape override,
// opts.dt(th, i) extra axial offset per ring vertex (chevrons, raked intakes).
export function lathe(m, o, axis, profile, seg = 24, opts = {}) {
  const a = norm(axis);
  const up0 = Math.abs(a[2]) < 0.9 ? [0, 0, -1] : [1, 0, 0];
  const e1 = norm(cross(cross(a, up0), a)); // "up" perpendicular to the axis
  const e2 = norm(cross(a, e1));
  const sx = opts.ry ?? 1, sz = opts.rz ?? 1;
  const rows = profile.map(([t, r, r2], i) => {
    const row = [];
    for (let k = 0; k <= seg; k++) {
      const th = (k / seg) * Math.PI * 2 + (opts.phase || 0);
      let cy = Math.sin(th), cz = Math.cos(th);
      if (opts.shape) [cy, cz] = opts.shape(th);
      const rr = r2 ?? r;
      let u = cz * rr * sz, w = cy * r * sx;
      if (opts.flatBottom && cz < 0) { u *= opts.flatBottom; w *= 1 + (1 - opts.flatBottom) * 0.35 * (-cz); }
      const tt = t + (opts.dt ? opts.dt(th, i) : 0);
      row.push(add(add(o, mul(a, tt)), add(mul(e1, u), mul(e2, w))));
    }
    return row;
  });
  const uvs = rows.map((r, i) => r.map((_, k) => [opts.uv ? opts.uv[0] + (opts.uv[1] - opts.uv[0]) * i / (rows.length - 1) : i / (rows.length - 1), k / seg]));
  return grid(m, rows, uvs, { weld: opts.weld ?? true });
}

// tube between two points (round), used for struts, braces, axles
export function tube(m, a, b, r, seg = 10, r2 = null) {
  return lathe(m, a, sub(b, a), [[0, r], [len(sub(b, a)), r2 ?? r]], seg, { weld: false });
}
// closed capsule-ish rod (tube with end caps)
export function rod(m, a, b, r, seg = 10, r2 = null) {
  const d = sub(b, a), L = len(d);
  const rb = r2 ?? r;
  lathe(m, a, d, [[-r * 0.15, 0.001], [-r * 0.05, r * 0.85], [0, r], [L, rb], [L + rb * 0.05, rb * 0.85], [L + rb * 0.15, 0.001]], seg, { weld: true });
}
// axis-aligned rounded box built as a superellipse lathe along x
export function boxX(m, x0, x1, cy, cz, hw, hh, n = 6, seg = 24) {
  const shape = th => { const s = Math.sin(th), c = Math.cos(th); return [Math.sign(s) * Math.pow(Math.abs(s), 2 / n), Math.sign(c) * Math.pow(Math.abs(c), 2 / n)]; };
  const L = x0 - x1;
  lathe(m, [x0, cy, cz], [-1, 0, 0], [[0, 0.001, 0.001], [0, hw, hh], [L, hw, hh], [L, 0.001, 0.001]], seg, { shape, weld: false });
}
// plain box (flat shaded)
export function box(m, x0, x1, y0, y1, z0, z1) {
  const c = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  for (const f of [[0, 1, 2, 3], [4, 7, 6, 5], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]]) {
    const v = f.map((i, k) => m.v(c[i], [k & 1, k >> 1]));
    m.quad(v[0], v[1], v[2], v[3]);
  }
}
// oriented flat plate given a centre, two half-extent vectors and a thickness direction
export function plate(m, c, ea, eb, thick = 0.02) {
  const n = mul(norm(cross(ea, eb)), thick / 2);
  const P = (sa, sb, sn) => add(add(add(c, mul(ea, sa)), mul(eb, sb)), mul(n, sn));
  const v = [P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1), P(-1, -1, -1), P(1, -1, -1), P(1, 1, -1), P(-1, 1, -1)];
  for (const f of [[0, 1, 2, 3], [4, 7, 6, 5], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]]) {
    const q = f.map((i, k) => m.v(v[i], [k & 1, k >> 1]));
    m.quad(q[0], q[1], q[2], q[3]);
  }
}
export function ellipsoid(m, c, rx, ry, rz, seg = 12) {
  const rows = [];
  for (let i = 0; i <= seg; i++) {
    const ph = (i / seg) * Math.PI, row = [];
    for (let k = 0; k <= seg * 2; k++) {
      const th = (k / (seg * 2)) * Math.PI * 2;
      row.push([c[0] + rx * Math.cos(ph), c[1] + ry * Math.sin(ph) * Math.sin(th), c[2] - rz * Math.sin(ph) * Math.cos(th)]);
    }
    rows.push(row);
  }
  grid(m, rows);
}

// Wheel with a rounded tyre and a dished hub, axle along body y.
export function wheel(tyre, hub, c, R, W, seg = 28) {
  const hw = W / 2, rr = R * 0.62; // rim radius
  // tyre cross-section (radial distance from axle, lateral offset), outer side first
  const sec = [[rr, hw * 0.78], [R * 0.80, hw * 0.98], [R * 0.93, hw * 0.92], [R * 0.985, hw * 0.72], [R, hw * 0.4], [R, 0], [R, -hw * 0.4], [R * 0.985, -hw * 0.72], [R * 0.93, -hw * 0.92], [R * 0.80, -hw * 0.98], [rr, -hw * 0.78]];
  const rows = sec.map(([r, dy]) => { const row = []; for (let k = 0; k <= seg; k++) { const th = (k / seg) * Math.PI * 2; row.push([c[0] + Math.cos(th) * r, c[1] + dy, c[2] + Math.sin(th) * r]); } return row; });
  grid(tyre, rows);
  // hub faces on both sides: rim lip, dish, centre cap
  for (const s of [1, -1]) {
    const hs = [[rr * 1.0, hw * 0.78], [rr * 0.96, hw * 0.84], [rr * 0.82, hw * 0.6], [rr * 0.42, hw * 0.55], [rr * 0.3, hw * 0.82], [rr * 0.12, hw * 0.86], [0.001, hw * 0.86]];
    const hr = hs.map(([r, dy]) => { const row = []; for (let k = 0; k <= seg; k++) { const th = (k / seg) * Math.PI * 2; row.push([c[0] + Math.cos(th) * r, c[1] + s * dy, c[2] + Math.sin(th) * r]); } return row; });
    grid(hub, hr);
  }
}

// ---------------------------------------------------------------- aerofoil surfaces
// NACA 4-digit style section: camber m at p, thickness t. Returns {yc, yt} at chord fraction x.
export function naca(x, t, m = 0, p = 0.4) {
  x = clamp(x, 0, 1);
  const yt = 5 * t * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1015 * x ** 4);
  const yc = m === 0 ? 0 : x < p ? (m / (p * p)) * (2 * p * x - x * x) : (m / ((1 - p) ** 2)) * (1 - 2 * p + 2 * p * x - x * x);
  return { yc, yt };
}
export const cosSpace = (a, b, n) => Array.from({ length: n + 1 }, (_, i) => a + (b - a) * (1 - Math.cos((i / n) * Math.PI)) / 2);
export const halfCos = (a, b, n) => Array.from({ length: n + 1 }, (_, i) => a + (b - a) * (1 - Math.cos((i / n) * Math.PI / 2)));
export const linSpace = (a, b, n) => Array.from({ length: n + 1 }, (_, i) => a + (b - a) * i / n);

// A spanwise station of a lifting surface.
// le: leading-edge point, c: chord, t: thickness, m: camber, inc: incidence (rad, nose up),
// up: unit "upper side" normal of the section plane, aft: unit chord direction (usually [-1,0,0])
export function station(le, c, t, { m = 0, inc = 0, up = [0, 0, -1], aft = [-1, 0, 0], tScale = 1 } = {}) {
  return { le, c, t, m, inc, up, aft, tScale };
}
// point on a station: chord fraction x, side +1 upper / -1 lower / 0 camber line, extra normal offset (in chord units)
export function sPoint(s, x, side, extra = 0) {
  const { yc, yt } = naca(x, s.t, s.m);
  let X = x * s.c, Z = (yc + side * yt * s.tScale + extra) * s.c;
  // incidence: rotate about the quarter chord
  if (s.inc) { const dx = X - 0.25 * s.c, ci = Math.cos(s.inc), si = Math.sin(s.inc); X = 0.25 * s.c + dx * ci - Z * si; Z = Z * ci + dx * si; }
  return add(s.le, add(mul(s.aft, X), mul(s.up, Z)));
}
// Section ring for chord range [a, b]. kind: 'full' (closed TE), 'fwd' (flat rear face at b),
// 'move' (rounded nose at a, sharp TE). Points go round: upper b->a, lower a->b, closing face.
export function ring(s, a, b, kind, n = 14) {
  const pts = [], tags = [], xs = [];
  const P = (x, side, ex = 0) => { pts.push(sPoint(s, x, side, ex)); tags.push(side); xs.push(x); };
  if (kind === 'move') {
    const r = naca(a, s.t, s.m).yt * s.tScale;
    const x0 = a + r * 0.9; // centre of the rounded nose (chord units)
    for (const x of cosSpace(x0, b, n).reverse()) P(x, 1);
    for (let k = 1; k < 8; k++) { const ph = (k / 8) * Math.PI; pts.push(sPoint({ ...s, t: 0 }, x0 - Math.sin(ph) * r, 0, Math.cos(ph) * r)); tags.push(0); xs.push(x0 - Math.sin(ph) * r); }
    for (const x of cosSpace(x0, b, n)) P(x, -1);
  } else {
    const xr = (a === 0 ? halfCos(0, b, n) : cosSpace(a, b, n)).reverse();
    for (const x of xr) P(x, 1);
    for (const x of xr.slice().reverse()) P(x, -1);
  }
  pts.push(pts[0]); tags.push(tags[0]); xs.push(xs[0]);
  return { pts, tags, xs };
}
