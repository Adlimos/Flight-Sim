// Airport buildings as one generated glTF model per airport: terminals with glass curtain walls
// and a curved overhanging roof, jet bridges (rotunda, telescopic tunnel, drive unit, cab with
// bellows), a control tower, arched hangars with doors, fuel tanks and a parking garage.
// Geometry is written straight in the airport's local frame (x east, y north, z up), so the
// model sits on an east-north-up frame at the airport reference point; every building is its own
// node lifted to the ground height under it.
import { Mesh, buildGLB } from '../models/glb.js';
import { canvasPNG } from '../models/livery.js';

const TAU = Math.PI * 2;
const sub2 = (a, b) => [a[0] - b[0], a[1] - b[1]];
const len2 = a => Math.hypot(a[0], a[1]);

// ---------------------------------------------------------------- textures (512 px tiles)
function rnd(seed) { let s = seed >>> 0; return () => ((s = Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9 >>> 0) / 4294967296); }
function noise(g, w, h, amt, seed = 1) {
  const r = rnd(seed), d = g.getImageData(0, 0, w, h), a = d.data;
  for (let i = 0; i < a.length; i += 4) { const n = (r() - 0.5) * amt; a[i] += n; a[i + 1] += n; a[i + 2] += n; }
  g.putImageData(d, 0, 0);
}
// glass curtain wall: one storey (4.5 m) by five 1.5 m panes; floor slab at the bottom
function paintCurtain(g, W, H, lit) {
  const r = rnd(lit ? 7 : 3), pw = W / 5, slab = H * 0.16;
  if (lit) { g.fillStyle = '#000'; g.fillRect(0, 0, W, H); }
  for (let i = 0; i < 5; i++) {
    if (lit) {
      if (r() < 0.55) { const gr = g.createLinearGradient(0, 0, 0, H - slab); const k = 0.55 + r() * 0.45; gr.addColorStop(0, `rgba(255,214,150,${0.55 * k})`); gr.addColorStop(1, `rgba(255,190,120,${0.9 * k})`); g.fillStyle = gr; g.fillRect(i * pw, 0, pw, H - slab); }
      continue;
    }
    const t = r() * 0.12;
    const gr = g.createLinearGradient(0, 0, 0, H - slab);
    gr.addColorStop(0, `rgb(${120 + t * 200},${150 + t * 180},${172 + t * 150})`);
    gr.addColorStop(0.55, `rgb(${54 + t * 90},${78 + t * 90},${98 + t * 90})`);
    gr.addColorStop(1, `rgb(${34 + t * 60},${48 + t * 60},${62 + t * 60})`);
    g.fillStyle = gr; g.fillRect(i * pw, 0, pw, H - slab);
  }
  if (lit) return;
  g.fillStyle = '#a4acb3'; g.fillRect(0, H - slab, W, slab);                 // spandrel at the floor slab
  g.fillStyle = '#7d868e'; g.fillRect(0, H - slab, W, 4);
  g.fillStyle = '#d7dbdf';
  for (let i = 0; i <= 5; i++) g.fillRect(i * pw - 4, 0, 8, H);                // mullions
  g.fillRect(0, (H - slab) * 0.62, W, 5);                                      // transom
}
function paintConcrete(g, W, H) {
  g.fillStyle = '#cfcac0'; g.fillRect(0, 0, W, H); noise(g, W, H, 14, 5);
  g.fillStyle = 'rgba(80,76,70,.35)';
  for (let x = 0; x < W; x += W / 4) g.fillRect(x, 0, 2, H);
  for (let y = 0; y < H; y += H / 3) g.fillRect(0, y, W, 2);
}
// ground-floor service wall: concrete with a roller door (12 m x 4.5 m tile)
function paintService(g, W, H) {
  paintConcrete(g, W, H);
  const x0 = W * 0.3, w = W * 0.4, y0 = H * 0.22;
  g.fillStyle = '#6f767c'; g.fillRect(x0, y0, w, H - y0);
  g.fillStyle = 'rgba(0,0,0,.25)'; for (let y = y0; y < H; y += 9) g.fillRect(x0, y, w, 2);
  g.fillStyle = '#3d4247'; g.fillRect(x0 - 6, y0 - 6, w + 12, 6);
  g.fillStyle = '#e8b923'; g.fillRect(x0 - 16, H - 70, 8, 70); g.fillRect(x0 + w + 8, H - 70, 8, 70);
}
function paintRoof(g, W, H) {
  g.fillStyle = '#c3c8cb'; g.fillRect(0, 0, W, H); noise(g, W, H, 8, 9);
  g.fillStyle = 'rgba(255,255,255,.35)'; for (let x = 0; x < W; x += W / 16) g.fillRect(x, 0, 3, H);
  g.fillStyle = 'rgba(0,0,0,.12)'; for (let x = 4; x < W; x += W / 16) g.fillRect(x, 0, 2, H);
}
function paintMetal(g, W, H) {
  for (let x = 0; x < W; x += 16) {
    const gr = g.createLinearGradient(x, 0, x + 16, 0);
    gr.addColorStop(0, '#9aa3a9'); gr.addColorStop(0.5, '#c4cbd0'); gr.addColorStop(1, '#8d969c');
    g.fillStyle = gr; g.fillRect(x, 0, 16, H);
  }
  noise(g, W, H, 6, 11);
}
function paintDoor(g, W, H) {
  g.fillStyle = '#7f8c96'; g.fillRect(0, 0, W, H);
  g.fillStyle = 'rgba(0,0,0,.22)'; for (let x = 0; x < W; x += W / 8) g.fillRect(x, 0, 3, H);
  g.fillStyle = 'rgba(255,255,255,.12)'; for (let y = H * 0.25; y < H; y += H / 10) g.fillRect(0, y, W, 2);
  g.fillStyle = '#2c3a45'; for (let x = 0; x < W; x += W / 8) g.fillRect(x + 10, H * 0.06, W / 8 - 20, H * 0.1);
}
// jet bridge tunnel side: ribbed metal, glazed band, white top
function paintTunnel(g, W, H) {
  g.fillStyle = '#e1e4e6'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#2b3d4d'; g.fillRect(0, H * 0.18, W, H * 0.3);
  g.fillStyle = '#d0d4d7'; for (let x = 0; x < W; x += W / 6) g.fillRect(x, H * 0.18, 6, H * 0.3);
  g.fillStyle = 'rgba(0,0,0,.12)'; for (let y = H * 0.5; y < H; y += 14) g.fillRect(0, y, W, 3);
  g.fillStyle = '#9aa1a7'; g.fillRect(0, H - 10, W, 10);
}
function paintGarage(g, W, H) {
  paintConcrete(g, W, H);
  g.fillStyle = '#25292d'; g.fillRect(0, H * 0.18, W, H * 0.52);
  g.fillStyle = '#bdb8ae'; for (let x = 0; x < W; x += W / 2) g.fillRect(x, H * 0.18, 18, H * 0.52);
  g.fillStyle = '#e8e6e0'; g.fillRect(0, H * 0.7, W, 10);
}

// ---------------------------------------------------------------- geometry
// frame: origin o, unit u (local x), n = u turned left (local y)
const frame = (o, u) => ({ o, u, n: [-u[1], u[0]] });
const fp = (F, x, y) => [F.o[0] + F.u[0] * x + F.n[0] * y, F.o[1] + F.u[1] * x + F.n[1] * y];
const fd = (F, x, y) => [F.u[0] * x + F.n[0] * y, F.u[1] * x + F.n[1] * y];

class Geo {
  constructor() { this.m = {}; }
  mesh(k) { return this.m[k] ??= new Mesh(); }
  // quad from four world points (CCW seen from the front) with a normal and uvs
  quad(k, P, n, uv) {
    const m = this.mesh(k), i = P.map((p, j) => m.vert(p, uv[j], n));
    m.quad(i[0], i[1], i[2], i[3]);
  }
  // vertical wall along a -> b (2D world points), outward normal on the right of a -> b
  wall(k, a, b, z0, z1, tu, tv, u0 = 0, vTop = false) {
    const d = sub2(b, a), L = len2(d); if (L < 1e-6) return;
    const n = [d[1] / L, -d[0] / L, 0];
    const v = z => vTop ? (z1 - z) / tv : -z / tv;
    this.quad(k, [[a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1], [a[0], a[1], z1]], n, [[u0 / tu, v(z0)], [(u0 + L) / tu, v(z0)], [(u0 + L) / tu, v(z1)], [u0 / tu, v(z1)]]);
  }
  // convex polygon (world 2D, CCW from above) at height z facing up (or down)
  cap(k, poly, z, tile, down = false) {
    const m = this.mesh(k), n = [0, 0, down ? -1 : 1];
    const c = poly.reduce((s, p) => [s[0] + p[0] / poly.length, s[1] + p[1] / poly.length], [0, 0]);
    const ci = m.vert([c[0], c[1], z], [c[0] / tile, c[1] / tile], n);
    const idx = poly.map(p => m.vert([p[0], p[1], z], [p[0] / tile, p[1] / tile], n));
    for (let i = 0; i < idx.length; i++) { const a = idx[i], b = idx[(i + 1) % idx.length]; down ? m.tri(ci, b, a) : m.tri(ci, a, b); }
  }
  // box in a frame: local x0..x1, y0..y1, z0..z1; per-side materials { s: 'wall'|..., top }
  box(F, x0, x1, y0, y1, z0, z1, k, { tu = 6, tv = 6, top = k, topTile = 10, sides = {} } = {}) {
    const c = [fp(F, x0, y0), fp(F, x1, y0), fp(F, x1, y1), fp(F, x0, y1)];
    const names = ['s', 'e', 'n', 'w'];
    for (let i = 0; i < 4; i++) { const sk = sides[names[i]] ?? k; if (sk) this.wall(sk.k ?? sk, c[i], c[(i + 1) % 4], z0, z1, sk.tu ?? tu, sk.tv ?? tv, 0, sk.vTop); }
    if (top) this.cap(top, c, z1, topTile);
  }
  // vertical cylinder / cone frustum
  cyl(k, c, z0, z1, r0, r1, seg = 16, { tu = 4, tv = 4, top = k, smooth = true } = {}) {
    const m = this.mesh(k), slope = (r0 - r1) / (z1 - z0);
    for (let i = 0; i < seg; i++) {
      const a0 = i / seg * TAU, a1 = (i + 1) / seg * TAU;
      const P = (a, r, z) => [c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r, z];
      const N = a => { const l = Math.hypot(1, slope); return [Math.cos(a) / l, Math.sin(a) / l, slope / l]; };
      const am = (a0 + a1) / 2;
      const n0 = smooth ? N(a0) : N(am), n1 = smooth ? N(a1) : N(am);
      const s0 = a0 * r0 / tu, s1 = a1 * r0 / tu;
      const i0 = m.vert(P(a0, r0, z0), [s0, -z0 / tv], n0), i1 = m.vert(P(a1, r0, z0), [s1, -z0 / tv], n1);
      const i2 = m.vert(P(a1, r1, z1), [s1, -z1 / tv], n1), i3 = m.vert(P(a0, r1, z1), [s0, -z1 / tv], n0);
      m.quad(i0, i1, i2, i3);
    }
    if (top) this.cap(top, Array.from({ length: seg }, (_, i) => [c[0] + Math.cos(i / seg * TAU) * r1, c[1] + Math.sin(i / seg * TAU) * r1]), z1, 8);
  }
  // rectangular tube between two 3D points (bottom-centre line), width w, height h
  beam(k, A, B, w, h, { tu = 4, tv = h, ends = 'white' } = {}) {
    const d = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], L = Math.hypot(...d);
    const hd = Math.hypot(d[0], d[1]) || 1;
    const s = [d[1] / hd, -d[0] / hd, 0]; // horizontal, right of the travel direction
    const P = (p, a, b) => [p[0] + s[0] * a, p[1] + s[1] * a, p[2] + b];
    const corners = p => [P(p, w / 2, 0), P(p, -w / 2, 0), P(p, -w / 2, h), P(p, w / 2, h)];
    const ca = corners(A), cb = corners(B);
    const up = [-d[0] * d[2] / (L * hd), -d[1] * d[2] / (L * hd), hd / L];
    // right side, left side, top, bottom
    this.quad(k, [ca[0], cb[0], cb[3], ca[3]], s, [[0, 1], [L / tu, 1], [L / tu, 0], [0, 0]]);
    this.quad(k, [cb[1], ca[1], ca[2], cb[2]], [-s[0], -s[1], 0], [[0, 1], [L / tu, 1], [L / tu, 0], [0, 0]]);
    this.quad(ends, [ca[3], cb[3], cb[2], ca[2]], up, [[0, 0], [1, 0], [1, 1], [0, 1]]);
    this.quad('dark', [ca[1], cb[1], cb[0], ca[0]], [-up[0], -up[1], -up[2]], [[0, 0], [1, 0], [1, 1], [0, 1]]);
    const e = [d[0] / L, d[1] / L, d[2] / L];
    this.quad(ends, [cb[0], cb[1], cb[2], cb[3]], e, [[0, 0], [1, 0], [1, 1], [0, 1]]);
    this.quad(ends, [ca[1], ca[0], ca[3], ca[2]], [-e[0], -e[1], -e[2]], [[0, 0], [1, 0], [1, 1], [0, 1]]);
  }
  // slab curved across local y, running along local x: top at z(y), thickness t
  arch(F, k, x0, x1, ys, zf, t, tile, under = 'white', edge = 'white') {
    const m = this.mesh(k), mu = this.mesh(under);
    for (let i = 0; i < ys.length - 1; i++) {
      const y0 = ys[i], y1 = ys[i + 1], z0 = zf(y0), z1 = zf(y1);
      const dy = y1 - y0, dz = z1 - z0, l = Math.hypot(dy, dz);
      const nl = fd(F, 0, -dz / l), nUp = [nl[0], nl[1], dy / l];
      const p = (x, y, z) => { const q = fp(F, x, y); return [q[0], q[1], z]; };
      const tq = [p(x0, y0, z0), p(x1, y0, z0), p(x1, y1, z1), p(x0, y1, z1)];
      const uvT = [[x0 / tile, y0 / tile], [x1 / tile, y0 / tile], [x1 / tile, y1 / tile], [x0 / tile, y1 / tile]];
      let a = tq.map((q, j) => m.vert(q, uvT[j], nUp)); m.quad(a[0], a[1], a[2], a[3]);
      const bq = tq.map(q => [q[0], q[1], q[2] - t]);
      a = bq.map((q, j) => mu.vert(q, uvT[j], [-nUp[0], -nUp[1], -nUp[2]])); mu.quad(a[0], a[3], a[2], a[1]);
      // end faces of this strip
      for (const [x, sgn] of [[x0, -1], [x1, 1]]) {
        const n = [...fd(F, sgn, 0), 0];
        const q = [p(x, y0, z0 - t), p(x, y1, z1 - t), p(x, y1, z1), p(x, y0, z0)];
        this.quad(edge, sgn > 0 ? q : [q[1], q[0], q[3], q[2]], n, [[0, 0], [1, 0], [1, 1], [0, 1]]);
      }
    }
    // long edges (fascia)
    for (const [y, sgn] of [[ys[0], -1], [ys[ys.length - 1], 1]]) {
      const z = zf(y), n = [...fd(F, 0, sgn), 0];
      const a = fp(F, x0, y), b = fp(F, x1, y);
      const q = [[a[0], a[1], z - t], [b[0], b[1], z - t], [b[0], b[1], z], [a[0], a[1], z]];
      this.quad(edge, sgn < 0 ? q : [q[1], q[0], q[3], q[2]], n, [[0, 0], [1, 0], [1, 1], [0, 1]]);
    }
  }
}

// ---------------------------------------------------------------- buildings
function terminal(G, b, apronY) {
  const F = frame(b.c, b.u), L = b.l, W = b.w, H = b.h;
  const big = H >= 12;
  const x0 = -L / 2, x1 = L / 2, y0 = -W / 2, y1 = W / 2;
  const plinth = big ? 4.5 : 0;
  const glass = { k: 'glass', tu: 7.5, tv: 4.5 };
  const air = apronY < 0 ? 's' : 'n', land = apronY < 0 ? 'n' : 's';
  const skirt = -4;
  // ground floor: service doors airside, concrete elsewhere; glass storeys above
  if (big) {
    G.box(F, x0, x1, y0, y1, skirt, plinth, 'concrete', { top: null, sides: { [air]: { k: 'service', tu: 12, tv: 4.5, vTop: true }, [land]: glass, e: 'concrete', w: 'concrete' } });
  }
  G.box(F, x0, x1, y0, y1, big ? plinth : skirt, H - 1.2, 'glass', { top: null, tu: 7.5, tv: 4.5, sides: { e: big ? 'concrete' : glass, w: big ? 'concrete' : glass } });
  G.box(F, x0, x1, y0, y1, H - 1.2, H, 'white', { top: 'roof', topTile: 12 });
  // curved roof overhanging the airside and landside
  const ovA = big ? 6 : 2.5, ovL = big ? 4 : 2, ovE = big ? 4 : 1.5;
  const ya = apronY < 0 ? y0 - ovA : y0 - ovL, yb = apronY < 0 ? y1 + ovL : y1 + ovA;
  const span = yb - ya, rise = big ? Math.min(7, span * 0.1) : 0.8, mid = (ya + yb) / 2;
  const zf = y => H + 0.6 + rise * (1 - ((y - mid) / (span / 2)) ** 2);
  const ys = Array.from({ length: 13 }, (_, i) => ya + span * i / 12);
  G.arch(F, 'roof', x0 - ovE, x1 + ovE, ys, zf, big ? 1.1 : 0.5, 14);
  // glazed gables under the roof at both ends
  for (const [x, sgn] of [[x0, -1], [x1, 1]]) {
    const pts = ys.filter(y => y >= y0 && y <= y1).map(y => [y, zf(y) - (big ? 1.1 : 0.5)]);
    const m = G.mesh('glass'), n = [...fd(F, sgn, 0), 0];
    for (let i = 0; i < pts.length - 1; i++) {
      const [ya_, za] = pts[i], [yb_, zb] = pts[i + 1];
      const A = fp(F, x, ya_), B = fp(F, x, yb_);
      const q = [[A[0], A[1], H], [B[0], B[1], H], [B[0], B[1], zb], [A[0], A[1], za]];
      const uv = [[ya_ / 7.5, -H / 4.5], [yb_ / 7.5, -H / 4.5], [yb_ / 7.5, -zb / 4.5], [ya_ / 7.5, -za / 4.5]];
      const id = q.map((p, j) => m.vert(p, uv[j], n));
      sgn > 0 ? m.quad(id[0], id[1], id[2], id[3]) : m.quad(id[1], id[0], id[3], id[2]);
    }
  }
  // columns under the airside overhang
  if (big) for (let x = x0 + 9; x < x1 - 5; x += 18) { const c = fp(F, x, apronY < 0 ? y0 - ovA + 1 : y1 + ovA - 1); G.cyl('white', c, 0, zf(apronY < 0 ? y0 - ovA + 1 : y1 + ovA - 1) - 1, 0.4, 0.4, 8, { top: null }); }
  // landside departures canopy with columns
  if (big) {
    const yl = apronY < 0 ? y1 : y0, dir = apronY < 0 ? 1 : -1, cl = L * 0.6;
    G.box(F, -cl / 2, cl / 2, Math.min(yl, yl + dir * 10), Math.max(yl, yl + dir * 10), 7.6, 8.2, 'white', { top: 'roof' });
    for (let x = -cl / 2 + 4; x < cl / 2; x += 16) G.cyl('white', fp(F, x, yl + dir * 9), 0, 7.6, 0.35, 0.35, 8, { top: null });
  } else {
    // rooftop plant on small buildings
    G.box(F, -L * 0.15, L * 0.05, -W * 0.2, W * 0.2, H, H + 1.6, 'metal', { tu: 4, tv: 4 });
  }
}

function bridge(G, br) {
  const f = br.f;
  const P3 = (p, z) => [p[0], p[1], z];
  // fixed tunnel from the terminal face to the rotunda
  G.beam('tunnel', P3(br.face, br.floor), P3(br.rot, br.floor), 3.0, 3.0, { tu: 4 });
  G.cyl('white', br.rot, br.floor - 0.3, br.floor + 3.3, 2.3, 2.3, 12, { top: 'white' });
  G.cyl('white', br.rot, br.floor - 0.6, br.floor - 0.3, 2.0, 2.3, 12, { top: null });
  G.cyl('concrete', br.rot, -2, br.floor - 0.6, 0.6, 0.6, 10, { top: null });
  // telescopic sections: wider outer tube from the rotunda, narrower inner tube to the cab
  const d = sub2(br.cab, br.rot), L = len2(d), u = [d[0] / L, d[1] / L];
  const hAt = t => br.floor + (br.sill - br.floor) * t;
  const at = t => [br.rot[0] + u[0] * L * t, br.rot[1] + u[1] * L * t];
  const t0 = 2.2 / L, tm = 0.55, t1 = 1 - 2.0 / L;
  G.beam('tunnel', P3(at(t0), hAt(t0) - 0.1), P3(at(tm + 0.05), hAt(tm + 0.05) - 0.1), 3.3, 3.2, { tu: 4 });
  G.beam('tunnel', P3(at(tm - 0.05), hAt(tm - 0.05)), P3(at(t1), hAt(t1)), 2.9, 2.9, { tu: 4 });
  // drive unit: two legs, a cross beam and a wheel bogie
  const tl = 0.3, legP = at(tl), zl = hAt(tl) - 0.2, s = [u[1], -u[0]];
  for (const k of [-1, 1]) {
    const q = [legP[0] + s[0] * k * 1.35, legP[1] + s[1] * k * 1.35];
    G.box(frame(q, u), -0.2, 0.2, -0.2, 0.2, 0.6, zl, 'metal', { tu: 2, tv: 2 });
  }
  G.box(frame(legP, u), -0.4, 0.4, -1.7, 1.7, zl - 0.5, zl, 'metal', { tu: 2, tv: 2 });
  G.box(frame(legP, u), -0.9, 0.9, -1.4, 1.4, 0.15, 0.75, 'yellow', { tu: 2, tv: 2 });
  for (const k of [-1, 1]) G.box(frame([legP[0] + s[0] * k * 1.25, legP[1] + s[1] * k * 1.25], u), -0.55, 0.55, -0.25, 0.25, 0, 1.0, 'dark', { tu: 2, tv: 2 });
  // cab beside the door, its bellows facing the fuselage
  const cf = frame(br.cab, f);
  G.box(cf, -1.9, 1.9, -1.6, 1.6, br.sill - 0.5, br.sill + 2.6, 'white', { tu: 4, tv: 3, sides: { e: { k: 'glassDark', tu: 4, tv: 3 } } });
  G.box(cf, -1.6, 1.6, -2.15, -1.6, br.sill - 0.2, br.sill + 2.4, 'dark', { tu: 2, tv: 2 });
  G.box(cf, -2.1, 2.1, -1.8, 1.8, br.sill + 2.6, br.sill + 2.85, 'white', { tu: 4, tv: 3 });
}

function tower(G, b) {
  const c = b.c, H = b.h, F = frame(c, b.u);
  // base building
  G.box(frame(fp(F, -6, 0), b.u), -11, 11, -8, 8, -3, 8, 'concrete', { top: 'roof', tu: 6, tv: 4 });
  const shaftTop = H * 0.8;
  G.cyl('concrete', c, -3, shaftTop, 3.6, 2.7, 10, { top: null, tu: 5, tv: 5, smooth: false });
  G.cyl('white', c, shaftTop, shaftTop + 3, 3.4, 5.2, 10, { top: 'white', smooth: false });
  // cab: outward-leaning glass, roof and equipment
  const zc = shaftTop + 3, hc = Math.max(4, H * 0.07);
  G.cyl('glassDark', c, zc, zc + hc, 5.0, 6.0, 10, { top: null, tu: 3.5, tv: hc, smooth: false });
  G.cyl('white', c, zc + hc, zc + hc + 0.8, 6.5, 6.5, 10, { top: 'roof', smooth: false });
  G.cyl('white', c, zc + hc + 0.8, zc + hc + 2.6, 3.2, 2.6, 10, { top: 'white', smooth: false });
  G.cyl('metal', c, zc + hc + 2.6, zc + hc + 9, 0.2, 0.12, 6, { top: null });
  G.cyl('red', c, zc + hc + 9, zc + hc + 9.6, 0.25, 0.25, 6, { top: 'red' });
  // radar on its mast
  const rp = fp(F, 3.5, 3.5);
  G.cyl('metal', rp, zc + hc + 2.6, zc + hc + 4, 0.15, 0.15, 6, { top: null });
  G.box(frame(rp, b.u), -1.6, 1.6, -0.15, 0.15, zc + hc + 4, zc + hc + 4.7, 'white', { tu: 2, tv: 2 });
}

function hangar(G, b, apronY) {
  const F = frame(b.c, b.u), L = b.l, W = b.w, H = b.h;
  const x0 = -L / 2, x1 = L / 2, y0 = -W / 2, y1 = W / 2, wallH = H * 0.72;
  const front = apronY < 0 ? 's' : 'n';
  G.box(F, x0, x1, y0, y1, -3, wallH, 'metal', { top: null, tu: 4, tv: 4, sides: { [front]: { k: 'door', tu: L / 2, tv: wallH + 3, vTop: true } } });
  // barrel roof spanning the door, ridge running front to back
  const rise = H - wallH, xs = Array.from({ length: 17 }, (_, i) => x0 - 1 + (L + 2) * i / 16);
  const zf = x => wallH + rise * (1 - (x / ((L + 2) / 2)) ** 2);
  const R = frame(b.c, [b.u[1] * -1, b.u[0]]); // arch frame: local x along the depth
  // in R, local y = -x of F, so pass the span positions mirrored
  G.arch(R, 'roofMetal', y0 - 1, y1 + 1, xs.map(x => -x).reverse(), y => zf(-y), 0.4, 6, 'white', 'white');
  // gable walls up to the arch
  for (const [y, sgn] of [[y0, -1], [y1, 1]]) {
    const m = G.mesh('metal'), n = [...fd(F, 0, sgn), 0];
    for (let i = 0; i < xs.length - 1; i++) {
      const xa = Math.max(x0, xs[i]), xb = Math.min(x1, xs[i + 1]); if (xb <= xa) continue;
      const A = fp(F, xa, y), B = fp(F, xb, y);
      const q = [[A[0], A[1], wallH], [B[0], B[1], wallH], [B[0], B[1], zf(xb) - 0.4], [A[0], A[1], zf(xa) - 0.4]];
      const uv = [[xa / 4, -wallH / 4], [xb / 4, -wallH / 4], [xb / 4, -(zf(xb) - 0.4) / 4], [xa / 4, -(zf(xa) - 0.4) / 4]];
      const id = q.map((p, j) => m.vert(p, uv[j], n));
      sgn > 0 ? m.quad(id[1], id[0], id[3], id[2]) : m.quad(id[0], id[1], id[2], id[3]);
    }
  }
  // side annexe (offices)
  G.box(F, x1, x1 + Math.min(14, L * 0.2), y0 + W * 0.1, y1 - W * 0.1, -3, Math.min(9, wallH * 0.6), 'concrete', { top: 'roof', tu: 6, tv: 4 });
}

function tank(G, b) {
  const r = b.l / 2;
  G.cyl('tank', b.c, -1, b.h, r, r, 24, { top: null, tu: 6, tv: b.h + 1 });
  G.cyl('tank', b.c, b.h, b.h + r * 0.12, r, r * 0.15, 24, { top: 'tank' });
  G.cyl('concrete', b.c, -1, 0.6, r + 3, r + 3, 24, { top: null });
}

function garage(G, b) {
  const F = frame(b.c, b.u);
  G.box(F, -b.l / 2, b.l / 2, -b.w / 2, b.w / 2, -3, b.h, 'garage', { top: 'concrete', topTile: 8, tu: 8, tv: 3 });
  G.box(F, -b.l / 2, b.l / 2, -b.w / 2, b.w / 2, b.h, b.h + 1.1, 'concrete', { top: null, tu: 6, tv: 1.1 });
  // stair cores
  for (const x of [-b.l / 2 + 4, b.l / 2 - 4]) G.box(F, x - 3, x + 3, -3, 3, b.h, b.h + 3.5, 'concrete', { top: 'roof', tu: 6, tv: 4 });
}

// ---------------------------------------------------------------- assembly
const MATS = [
  ['glass', { texture: 0, emTexture: 1, emissive: [0.55, 0.55, 0.55], metallic: 0.35, roughness: 0.12 }],
  ['glassDark', { color: [0.55, 0.62, 0.68, 1], texture: 0, metallic: 0.5, roughness: 0.08 }],
  ['concrete', { texture: 2, metallic: 0, roughness: 0.92 }],
  ['service', { texture: 3, metallic: 0, roughness: 0.9 }],
  ['roof', { texture: 4, metallic: 0.2, roughness: 0.55 }],
  ['roofMetal', { texture: 4, color: [0.92, 0.94, 0.95, 1], metallic: 0.45, roughness: 0.45 }],
  ['metal', { texture: 5, metallic: 0.4, roughness: 0.5 }],
  ['door', { texture: 6, metallic: 0.3, roughness: 0.6 }],
  ['tunnel', { texture: 7, metallic: 0.2, roughness: 0.45 }],
  ['garage', { texture: 8, metallic: 0, roughness: 0.9 }],
  ['white', { color: [0.9, 0.91, 0.92, 1], metallic: 0.05, roughness: 0.6 }],
  ['dark', { color: [0.09, 0.1, 0.11, 1], metallic: 0, roughness: 0.85 }],
  ['tank', { color: [0.93, 0.93, 0.9, 1], metallic: 0.1, roughness: 0.5 }],
  ['yellow', { color: [0.95, 0.72, 0.1, 1], metallic: 0, roughness: 0.6 }],
  ['red', { color: [0.85, 0.1, 0.08, 1], emissive: [0.6, 0.05, 0.03], metallic: 0, roughness: 0.5 }],
];
let imagesP = null;
const images = () => imagesP ??= Promise.all([
  canvasPNG(512, 512, (g, w, h) => paintCurtain(g, w, h, false)),
  canvasPNG(256, 256, (g, w, h) => paintCurtain(g, w, h, true)),
  canvasPNG(512, 512, paintConcrete),
  canvasPNG(512, 256, paintService),
  canvasPNG(512, 512, paintRoof),
  canvasPNG(256, 256, paintMetal),
  canvasPNG(512, 512, paintDoor),
  canvasPNG(256, 256, paintTunnel),
  canvasPNG(512, 256, paintGarage),
]);

// L: airport layout; groundAt(x, y) -> height of the ground under a local point relative to the
// model origin (or 0). Returns the GLB bytes.
export async function buildAirportGLB(L, groundAt = () => 0) {
  const nodes = [], apronY = -(L.side || 1);
  const MI = Object.fromEntries(MATS.map(([k], i) => [k, i]));
  const add = (name, c, fill) => {
    const G = new Geo(); fill(G);
    // lift to the lowest ground under the footprint so nothing floats (walls reach below)
    const dz = groundAt(c[0], c[1]);
    nodes.push({ name: name + '-' + nodes.length, translation: [0, 0, dz], meshes: Object.entries(G.m).map(([k, mesh]) => ({ mesh, material: MI[k] })) });
  };
  for (const b of L.buildings) {
    if (b.kind === 'terminal') add('terminal', b.c, G => terminal(G, b, b.u === L.prim?.u ? apronY : 1));
    else if (b.kind === 'tower') add('tower', b.c, G => tower(G, b));
    else if (b.kind === 'hangar') add('hangar', b.c, G => hangar(G, b, apronY));
    else if (b.kind === 'tank') add('tank', b.c, G => tank(G, b));
    else if (b.kind === 'garage') add('garage', b.c, G => garage(G, b));
  }
  for (const br of L.bridges || []) add('bridge-' + br.stand.name, br.rot, G => bridge(G, br));
  const imgs = await images();
  return buildGLB({ nodes, materials: MATS.map(([name, m]) => ({ name, color: [1, 1, 1, 1], ...m })), images: imgs, rootChildren: nodes.map((_, i) => i), repeat: true });
}

// ---------------------------------------------------------------- pushback tug
// A towbarless-style tug in the aircraft's glTF frame (x forward, y left, z up). nose: [x, z] of the
// steerable gear's ground contact (z = ground). The tug sits ahead of it, with a towbar back to the leg.
export async function buildTugGLB(gearX, groundZ, small = false) {
  const G = new Geo(), k = small ? 0.6 : 1;
  const cx = gearX + (small ? 3.2 : 5.2), z0 = groundZ;
  const F = frame([cx, 0], [1, 0]);
  const L = 2.4 * k, W = 1.3 * k;
  // wheels, chassis, hood, cab with glass, roof and beacon
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) G.box(frame([cx + sx * L * 0.62, sy * W * 0.92], [1, 0]), -0.42 * k, 0.42 * k, -0.22 * k, 0.22 * k, z0, z0 + 0.84 * k, 'dark', { tu: 2, tv: 2 });
  G.box(F, -L, L, -W, W, z0 + 0.32 * k, z0 + 1.05 * k, 'yellow', { tu: 2, tv: 2 });
  G.box(F, -L - 0.05, L + 0.05, -W - 0.05, W + 0.05, z0 + 0.28 * k, z0 + 0.42 * k, 'dark', { tu: 2, tv: 2 });
  G.box(F, 0.2 * L, L, -W * 0.85, W * 0.85, z0 + 1.05 * k, z0 + 1.35 * k, 'yellow', { tu: 2, tv: 2 });
  G.box(F, -L * 0.95, -L * 0.35, -W * 0.9, W * 0.1, z0 + 1.05 * k, z0 + 2.05 * k, 'glassDark', { tu: 2, tv: 2, top: 'yellow' });
  G.box(F, -L * 0.97, -L * 0.33, -W * 0.92, W * 0.12, z0 + 2.05 * k, z0 + 2.15 * k, 'yellow', { tu: 2, tv: 2 });
  G.box(frame([cx - L * 0.65, -W * 0.4], [1, 0]), -0.1, 0.1, -0.1, 0.1, z0 + 2.15 * k, z0 + 2.35 * k, 'red', { tu: 1, tv: 1 });
  // towbar to the nose leg
  G.beam('dark', [cx - L, 0, z0 + 0.5 * k], [gearX + 0.3, 0, z0 + 0.45 * k], 0.16, 0.16, { ends: 'dark' });
  const MI = Object.fromEntries(MATS.map(([n], i) => [n, i]));
  const nodes = [{ name: 'tug', meshes: Object.entries(G.m).map(([n, mesh]) => ({ mesh, material: MI[n] })) }];
  const imgs = await images();
  return buildGLB({ nodes, materials: MATS.map(([name, m]) => ({ name, color: [1, 1, 1, 1], ...m })), images: imgs, rootChildren: [0], repeat: true });
}
