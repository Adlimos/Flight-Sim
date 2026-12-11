// Procedural aircraft model generator. Builds a glTF (GLB) from the aircraft spec in sim/aircraft.js,
// with a painted livery texture and separate nodes for every moving part:
// ailerons, flaps, elevator, rudder, gear legs, propellers, lights.
// Geometry is authored in body axes (x fwd, y right, z down) and written as x fwd, y left, z up.
import { Mesh, buildGLB } from './glb.js';
import { DEG, clamp, smoothstep, rng } from '../sim/math.js';

const M = (x, y, z) => [x, -y, -z];
const hex = (h, a = 1) => { const n = parseInt(h.slice(1), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, a].map((v, i) => i < 3 ? Math.pow(v, 2.2) : v); };

// ---------------------------------------------------------------- textures
async function canvasPNG(w, h, paint) {
  const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const g = c.getContext('2d');
  paint(g, w, h);
  const blob = c.convertToBlob ? await c.convertToBlob({ type: 'image/png' }) : await new Promise(r => c.toBlob(r, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

function paintFuselage(g, W, H, spec) {
  const f = spec.model.fus, lv = spec.model.livery;
  const L = f.nose - f.tail;
  const U = x => (f.nose - x) / L * W;                 // body x -> texture x
  const perim = Math.PI * (f.dia + f.h) / 2;
  const V = th => ((th / (2 * Math.PI)) % 1) * H;    // ring angle (0 = top, +pi/2 = right) -> texture y
  const ga = spec.category === 'General aviation' || spec.category === 'Aerobatic';
  const mil = spec.category === 'Military';
  g.fillStyle = lv.body; g.fillRect(0, 0, W, H);
  // belly
  if (lv.belly) { g.fillStyle = lv.belly; g.fillRect(0, V(Math.PI * 0.62), W, V(Math.PI * 0.76)); }
  if (mil) {
    // subtle two-tone camouflage
    const r = rng(spec.id);
    g.fillStyle = lv.stripe;
    for (let i = 0; i < 26; i++) { g.beginPath(); g.ellipse(r() * W, r() * H * 0.5 + (r() < 0.5 ? 0 : H * 0.5), 40 + r() * 120, 20 + r() * 50, r() * 3, 0, 7); g.fill(); }
    return;
  }
  // cheatline
  const winTh = ga ? 1.25 : 1.2;                  // window centre angle from top (rad)
  const sideBand = (th0, th1, col) => { g.fillStyle = col; for (const s of [1, -1]) { const a = s > 0 ? th0 : 2 * Math.PI - th1, b = s > 0 ? th1 : 2 * Math.PI - th0; g.fillRect(0, V(a), W, V(b) - V(a)); } };
  sideBand(winTh + 0.22, winTh + 0.34, lv.stripe);
  if (lv.accent) sideBand(winTh + 0.36, winTh + 0.40, lv.accent);
  // tail section colour sweep
  g.fillStyle = lv.tail; g.beginPath(); g.moveTo(U(f.tail + f.tailLen * 0.55), 0); g.lineTo(W, 0); g.lineTo(W, H); g.lineTo(U(f.tail + f.tailLen * 0.55), H);
  g.bezierCurveTo(U(f.tail + f.tailLen * 0.2), H * 0.6, U(f.tail + f.tailLen * 0.2), H * 0.4, U(f.tail + f.tailLen * 0.55), 0); g.fill();
  // windows
  const winH = 0.34 / perim * H, winW = (ga ? 0.9 : 0.24) / L * W;
  g.fillStyle = '#1b2430';
  const x0 = f.nose - f.noseLen * (ga ? 0.9 : 1.15), x1 = f.tail + f.tailLen * (ga ? 0.95 : 0.55);
  const pitch = ga ? 1.05 : 0.53;
  for (const s of [1, -1]) {
    const th = s > 0 ? winTh : 2 * Math.PI - winTh;
    for (let x = x0; x > x1; x -= pitch) {
      if (!ga && Math.abs(x - (f.nose + f.tail) / 2 + 1) < 0.9) continue; // overwing exit gap
      const u = U(x), v = V(th);
      g.beginPath(); g.roundRect ? g.roundRect(u - winW / 2, v - (ga ? winH * 1.6 : winH) / 2, winW, ga ? winH * 1.6 : winH, 3) : g.rect(u - winW / 2, v - winH / 2, winW, winH); g.fill();
    }
    if (f.doubleDeck || f.hump) {
      const th2 = s > 0 ? 0.62 : 2 * Math.PI - 0.62;
      const xe = f.hump ? f.hump.end : x1;
      for (let x = x0 - 1; x > xe; x -= pitch) { g.fillRect(U(x) - winW / 2, V(th2) - winH / 2, winW, winH); }
    }
    // doors
    if (!ga) {
      g.strokeStyle = 'rgba(40,50,60,0.55)'; g.lineWidth = 2;
      for (const xd of [x0 + 0.5, x1 - 0.8, (x0 + x1) / 2 + 0.4]) {
        g.strokeRect(U(xd) - 0.45 / L * W, V(th) - winH * 1.5, 0.9 / L * W, (1.9 / perim) * H);
      }
    }
  }
  // cockpit windows
  g.fillStyle = '#121a24';
  const xc = f.nose - f.noseLen * (ga ? 0.95 : 0.55);
  if (!ga) {
    const cw = 1.2 / L * W;
    g.beginPath();
    for (const [a, b] of [[0.62, 1.05], [2 * Math.PI - 1.05, 2 * Math.PI - 0.62]]) {
      g.moveTo(U(xc) - cw * 0.6, V(a)); g.lineTo(U(xc) + cw * 0.5, V(a)); g.lineTo(U(xc) + cw * 0.35, V(b)); g.lineTo(U(xc) - cw * 0.8, V(b)); g.closePath();
    }
    g.fill();
    // windshield (front-top, wraps around v=0)
    g.fillRect(U(xc) + cw * 0.55, 0, cw * 0.55, V(0.55)); g.fillRect(U(xc) + cw * 0.55, V(2 * Math.PI - 0.55), cw * 0.55, H);
  } else {
    // GA windscreen + side windows
    g.fillRect(U(xc) - 0.2 / L * W, 0, 0.9 / L * W, V(1.0)); g.fillRect(U(xc) - 0.2 / L * W, V(2 * Math.PI - 1.0), 0.9 / L * W, H);
  }
  // panel lines
  g.strokeStyle = 'rgba(0,0,0,0.07)'; g.lineWidth = 1;
  for (let x = f.nose - 1; x > f.tail; x -= 1.6) { g.beginPath(); g.moveTo(U(x), 0); g.lineTo(U(x), H); g.stroke(); }
}

function paintTail(g, W, H, spec) {
  const lv = spec.model.livery;
  g.fillStyle = lv.tail; g.fillRect(0, 0, W, H);
  if (spec.category === 'Military') return;
  // abstract logo: a sweeping arc + dot
  g.globalAlpha = 0.95;
  g.strokeStyle = lv.accent || lv.body; g.lineWidth = W * 0.07; g.lineCap = 'round';
  g.beginPath(); g.arc(W * 0.55, H * 0.62, W * 0.26, Math.PI * 1.05, Math.PI * 1.85); g.stroke();
  g.fillStyle = lv.body; g.beginPath(); g.arc(W * 0.62, H * 0.42, W * 0.08, 0, 7); g.fill();
  g.globalAlpha = 1;
}

// ---------------------------------------------------------------- primitives
function lathe(mesh, cx, cy, cz, profile, seg = 24, uvU = [0, 1], opts = {}) {
  // profile: [[dx, r], ...] along -x from (cx,cy,cz); ring around x axis
  const rings = [];
  profile.forEach(([dx, r, rz], i) => {
    const ring = [];
    for (let k = 0; k <= seg; k++) {
      const th = k / seg * Math.PI * 2;
      let y = Math.sin(th) * r, z = -Math.cos(th) * (rz ?? r);
      if (opts.flatBottom && z > 0) z *= 0.78;
      ring.push(mesh.vert(M(cx - dx, cy + y, cz + z), [uvU[0] + (uvU[1] - uvU[0]) * i / (profile.length - 1), k / seg]));
    }
    rings.push(ring);
  });
  for (let i = 0; i < rings.length - 1; i++) for (let k = 0; k < seg; k++) mesh.quad(rings[i][k], rings[i][k + 1], rings[i + 1][k + 1], rings[i + 1][k]);
  return rings;
}
function disc(mesh, cx, cy, cz, r, seg = 20, axis = 'x', rz) {
  const c = mesh.vert(M(cx, cy, cz), [0.5, 0.5]);
  const v = [];
  for (let k = 0; k <= seg; k++) {
    const th = k / seg * Math.PI * 2;
    const p = axis === 'x' ? [cx, cy + Math.sin(th) * r, cz - Math.cos(th) * (rz ?? r)] : [cx + Math.sin(th) * r, cy, cz - Math.cos(th) * r];
    v.push(mesh.vert(M(...p), [0.5 + Math.sin(th) / 2, 0.5 + Math.cos(th) / 2]));
  }
  for (let k = 0; k < seg; k++) mesh.tri(c, v[k], v[k + 1]);
}
function box(mesh, x0, x1, y0, y1, z0, z1) {
  const c = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const faces = [[0, 1, 2, 3], [4, 7, 6, 5], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]];
  for (const f of faces) {
    const v = f.map((i, k) => mesh.vert(M(...c[i]), [k & 1, k >> 1]));
    mesh.quad(v[0], v[1], v[2], v[3]);
  }
}
function cylinderY(mesh, cx, cy, cz, r, w, seg = 14) { // axis along y (wheels)
  const rings = [];
  for (const dy of [-w / 2, w / 2]) {
    const ring = [];
    for (let k = 0; k <= seg; k++) { const th = k / seg * Math.PI * 2; ring.push(mesh.vert(M(cx + Math.cos(th) * r, cy + dy, cz + Math.sin(th) * r), [k / seg, dy > 0 ? 1 : 0])); }
    rings.push(ring);
  }
  for (let k = 0; k < seg; k++) mesh.quad(rings[0][k], rings[0][k + 1], rings[1][k + 1], rings[1][k]);
  for (const [ring, dy] of [[rings[0], -w / 2], [rings[1], w / 2]]) { const c = mesh.vert(M(cx, cy + dy, cz)); for (let k = 0; k < seg; k++) mesh.tri(c, ring[k], ring[k + 1]); }
}
function strut(mesh, a, b, r) { // thin box-ish column between two body points
  const seg = 6, rings = [];
  for (const p of [a, b]) { const ring = []; for (let k = 0; k <= seg; k++) { const th = k / seg * Math.PI * 2; ring.push(mesh.vert(M(p[0] + Math.cos(th) * r, p[1] + Math.sin(th) * r, p[2]))); } rings.push(ring); }
  for (let k = 0; k < seg; k++) mesh.quad(rings[0][k], rings[0][k + 1], rings[1][k + 1], rings[1][k]);
}
function sphere(mesh, c, r, seg = 8) {
  const rows = [];
  for (let i = 0; i <= seg; i++) { const ph = i / seg * Math.PI; const row = []; for (let k = 0; k <= seg; k++) { const th = k / seg * 2 * Math.PI; row.push(mesh.vert(M(c[0] + r * Math.sin(ph) * Math.cos(th), c[1] + r * Math.sin(ph) * Math.sin(th), c[2] - r * Math.cos(ph)))); } rows.push(row); }
  for (let i = 0; i < seg; i++) for (let k = 0; k < seg; k++) mesh.quad(rows[i][k], rows[i][k + 1], rows[i + 1][k + 1], rows[i + 1][k]);
}

// airfoil (symmetric NACA 00xx) sampled between chord fractions a..b; returns [[xc, yt]] upper surface
function airfoil(t, a, b, n = 9) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const s = i / n;
    const xc = a + (b - a) * (1 - Math.cos(s * Math.PI)) / 2 * (a === 0 ? 1 : 0) + (a === 0 ? 0 : (b - a) * s);
    const x = clamp(xc, 0, 1);
    const yt = 5 * t * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);
    out.push([x, Math.max(yt, 0.0015)]);
  }
  return out;
}
// loft a surface between spanwise sections. sec: { le:[x,y,z], chord, t } ; vertical -> thickness along y
function surface(mesh, secs, a, b, vertical = false, uvMap = null) {
  const pts = airfoil(secs[0].t ?? 0.11, a, b);
  const ring = [...pts.map(p => [p[0], p[1]]), ...pts.slice().reverse().map(p => [p[0], -p[1]])];
  const rows = secs.map(s => ring.map(([xc, yt]) => {
    const x = s.le[0] - xc * s.chord;
    const th = yt * s.chord;
    const p = vertical ? [x, s.le[1] + th, s.le[2]] : [x, s.le[1], s.le[2] - th];
    const uv = uvMap ? uvMap(p) : [xc, 0];
    return mesh.vert(M(...p), uv);
  }));
  for (let i = 0; i < rows.length - 1; i++) for (let k = 0; k < ring.length - 1; k++) mesh.quad(rows[i][k], rows[i][k + 1], rows[i + 1][k + 1], rows[i + 1][k]);
  // caps
  for (const row of [rows[0], rows[rows.length - 1]]) { const c = mesh.vert(mesh.pos.slice(row[0] * 3, row[0] * 3 + 3)); for (let k = 0; k < row.length - 1; k++) mesh.tri(c, row[k], row[k + 1]); }
}

// ---------------------------------------------------------------- the model
export async function buildAircraftModel(spec, opts = {}) {
  const md = spec.model, f = md.fus, lv = md.livery;
  const meshes = {};
  const mesh = k => (meshes[k] ??= new Mesh());
  const nodes = [];
  const addNode = (name, parts, extra = {}) => { nodes.push({ name, meshes: parts.filter(p => p.mesh.idx.length), ...extra }); return nodes.length - 1; };
  const MAT = { fus: 0, wing: 1, tail: 2, nacelle: 3, dark: 4, tire: 5, metal: 6, glass: 7, red: 8, green: 9, white: 10, blade: 11, disc: 12, accent: 13 };
  const ga = spec.category === 'General aviation' || spec.category === 'Aerobatic';

  // --- fuselage loft
  const fm = new Mesh();
  const L = f.nose - f.tail, N = 56, SEG = 28;
  const rings = [];
  const profileAt = (x) => {
    let fr = 1, zc = 0;
    const sN = (f.nose - x) / f.noseLen, sT = (x - f.tail) / f.tailLen;
    if (sN < 1) {
      if (f.slender || f.fighter) fr = Math.pow(Math.max(sN, 0), 0.8);
      else fr = Math.pow(1 - Math.pow(1 - Math.max(sN, 0), 2.2), 0.5);
      zc = (ga ? 0 : f.h * 0.14) * Math.pow(1 - Math.max(sN, 0), 2);
      if (f.droop && opts.droop) zc += 1.2 * Math.pow(1 - sN, 2);
    }
    if (sT < 1) {
      fr = Math.min(fr, (f.fighter ? 0.75 : 0.12) + (f.fighter ? 0.25 : 0.88) * Math.pow(1 - Math.pow(1 - Math.max(sT, 0), 2), 0.65));
      zc -= (f.upsweep || 0) * Math.pow(1 - Math.max(sT, 0), 1.6);
    }
    return { w: f.dia / 2 * fr, h: f.h / 2 * fr, zc };
  };
  for (let i = 0; i <= N; i++) {
    const s = i / N;
    const x = f.nose - L * (s < 0.15 ? Math.pow(s / 0.15, 1.6) * 0.15 : s); // dense at the nose
    const { w, h, zc } = profileAt(x);
    let hump = 0;
    if (f.hump) hump = f.hump.h * smoothstep(f.hump.start + 1, f.hump.start - 7, x) * smoothstep(f.hump.end - 6, f.hump.end + 4, x);
    const ring = [];
    for (let k = 0; k <= SEG; k++) {
      const th = k / SEG * Math.PI * 2;
      const c = Math.cos(th), sn = Math.sin(th);
      let z = zc - h * c;
      if (c > 0) z -= hump * Math.pow(c, 1.2);
      ring.push(fm.vert(M(x, w * sn, z), [(f.nose - x) / L, k / SEG]));
    }
    rings.push(ring);
  }
  for (let i = 0; i < N; i++) for (let k = 0; k < SEG; k++) fm.quad(rings[i][k], rings[i + 1][k], rings[i + 1][k + 1], rings[i][k + 1]);
  // tail cap
  { const last = rings[N]; const p = fm.pos.slice(last[0] * 3, last[0] * 3 + 3); const c = fm.vert([f.tail - 0.2, 0, p[2]]); for (let k = 0; k < SEG; k++) fm.tri(c, last[k + 1], last[k]); }

  // canopy
  const glass = new Mesh();
  if (f.canopy || md.fus.fighter) {
    const cx = f.fighter ? f.nose - 4.4 : f.nose - 2.5, cl = f.fighter ? 3.2 : 1.6;
    lathe(glass, cx, 0, -f.h / 2 + (f.fighter ? 0.15 : 0.1), [[0, 0.05, 0.05], [cl * 0.25, f.dia * 0.3, 0.55], [cl * 0.6, f.dia * 0.32, 0.6], [cl, 0.1, 0.25]], 16);
  }
  if (spec.category === 'General aviation') {
    // high-wing cabin glazing handled in texture; add a slightly bulged windscreen
  }

  // --- wings
  const W = md.wing, semi = W.span / 2;
  const wingMain = new Mesh(), flapsL = new Mesh(), flapsR = new Mesh(), ailL = new Mesh(), ailR = new Mesh();
  const wingSec = (y) => {
    const s = y / semi;
    let le, chord;
    if (W.ogee) {
      const g = s < 0.2 ? s / 0.2 * 0.38 : s < 0.5 ? 0.38 + (s - 0.2) / 0.3 * 0.26 : s < 0.8 ? 0.64 + (s - 0.5) / 0.3 * 0.22 : 0.86 + (s - 0.8) / 0.2 * 0.14;
      le = W.x - (W.root - W.tip) * g; chord = (W.x - W.root) * -1 + le;
      chord = le - (W.x - W.root);
    } else {
      le = W.x - Math.tan(W.sweep * DEG) * y; chord = W.root + (W.tip - W.root) * s;
      if (W.lerx && s < 0.25) { /* leading-edge extension */ }
    }
    let z = W.z - Math.tan(W.dihedral * DEG) * y - (W.flex || 0) * s * s;
    return { le: [le, y, z], chord, t: W.ogee ? 0.035 : (f.fighter ? 0.045 : 0.13 - 0.04 * s) };
  };
  const ys = W.ogee ? [0, 0.1, 0.2, 0.35, 0.5, 0.65, 0.8, 0.9, 1].map(s => s * semi) : [0, 0.15, 0.3, 0.45, 0.6, 0.75, 0.9, 1].map(s => s * semi);
  const hasFlaps = spec.flaps.length > 1;
  const hinge = W.ogee ? 0.88 : 0.74;
  const flapEnd = 0.62, ailStart = 0.66, ailEnd = 0.94;
  for (const side of [1, -1]) {
    const secs = ys.map(y => { const s = wingSec(y); s.le[1] *= side; return s; });
    if (side < 0) secs.reverse();
    surface(wingMain, secs, 0, hasFlaps || !W.ogee ? hinge : 1, false);
    // trailing-edge pieces
    const seg = (a, b) => { const s = [wingSec(a * semi), wingSec(b * semi)]; s.forEach(q => q.le[1] *= side); if (side < 0) s.reverse(); return s; };
    const fl = side > 0 ? flapsR : flapsL, al = side > 0 ? ailR : ailL;
    if (W.ogee) { surface(al, seg(0.12, 0.95), hinge, 1); }
    else {
      surface(fl, seg(0.06, flapEnd), hinge, 1);
      surface(wingMain, seg(flapEnd, ailStart), hinge, 1);
      surface(al, seg(ailStart, ailEnd), hinge, 1);
      surface(wingMain, seg(ailEnd, 1.0), hinge, 1);
    }
    // winglets
    const tip = wingSec(semi);
    const tl = { le: [tip.le[0], tip.le[1] * side, tip.le[2]], chord: tip.chord, t: 0.08 };
    if (W.winglet === 'sharklet' || W.winglet === 'blended' || W.winglet === 'canted' || W.winglet === 'small') {
      const hgt = W.winglet === 'small' ? 0.6 : W.winglet === 'canted' ? 1.9 : spec.b * 0.07;
      const cant = W.winglet === 'canted' ? 0.5 : 0.18;
      const top = { le: [tl.le[0] - hgt * 0.8, tl.le[1] + side * hgt * cant, tl.le[2] - hgt], chord: tl.chord * 0.45, t: 0.06 };
      const mid = { le: [tl.le[0] - hgt * 0.15, tl.le[1] + side * hgt * 0.05, tl.le[2] - hgt * 0.15], chord: tl.chord * 0.85, t: 0.07 };
      surface(wingMain, [tl, mid, top], 0, 1, true);
    } else if (W.winglet === 'fence') {
      surface(wingMain, [{ le: [tl.le[0] + 0.6, tl.le[1], tl.le[2] + 1.0], chord: tl.chord * 1.1, t: 0.05 }, { le: [tl.le[0] - 0.4, tl.le[1], tl.le[2] - 1.2], chord: tl.chord * 0.9, t: 0.05 }], 0, 1, true);
    }
    // wing strut (C172)
    if (W.strut) strut(wingMain, [W.x - W.root * 0.3, side * semi * 0.45, W.z + 0.05], [W.x - W.root * 0.5 + 0.3, side * f.dia * 0.45, f.h * 0.38], 0.06);
    // missiles (F-16 wingtip rails)
    if (W.missiles) lathe(mesh('metal'), tip.le[0] + 1.2, side * (semi + 0.1), tip.le[2], [[0, 0.02], [0.4, 0.07], [2.9, 0.07], [3.0, 0.02]], 10);
  }
  if (W.lerx) {
    for (const side of [1, -1]) surface(wingMain, side > 0 ? [{ le: [W.x + 3.6, 0, W.z], chord: 4.0, t: 0.03 }, { le: [W.x, side * 1.3, W.z], chord: 1.0, t: 0.03 }] : [{ le: [W.x, side * 1.3, W.z], chord: 1.0, t: 0.03 }, { le: [W.x + 3.6, 0, W.z], chord: 4.0, t: 0.03 }], 0, 1);
  }

  // --- tail surfaces
  const tailM = new Mesh(), rudder = new Mesh(), elev = new Mesh(), htailMain = new Mesh();
  const V = md.vtail;
  const vSec = (s) => ({ le: [V.x - Math.tan(V.sweep * DEG) * V.height * s, 0, V.z - V.height * s], chord: V.root + (V.tip - V.root) * s, t: 0.1 });
  const vMap = p => [clamp((V.x + 1 - p[0]) / (V.root + V.height * Math.tan(V.sweep * DEG) + 1), 0, 1), clamp((V.z - p[2]) / V.height, 0, 1)];
  surface(tailM, [vSec(-0.15), vSec(0), vSec(0.5), vSec(1)], 0, 0.7, true, vMap);
  surface(rudder, [vSec(0.08), vSec(0.95)], 0.7, 1, true, vMap);
  if (V.fillet) surface(tailM, [{ le: [V.x + 4, 0, V.z + 0.2], chord: 4.5, t: 0.08 }, { le: [V.x + 0.2, 0, V.z - 0.9], chord: 1.5, t: 0.08 }], 0, 1, true, vMap);
  const Ht = md.htail;
  if (Ht) {
    const hsemi = Ht.span / 2;
    const baseZ = Ht.ttail ? V.z - V.height : Ht.z;
    const baseX = Ht.ttail ? V.x - Math.tan(V.sweep * DEG) * V.height + 0.3 : Ht.x;
    const hSec = (y) => ({ le: [baseX - Math.tan(Ht.sweep * DEG) * Math.abs(y), y, baseZ - Math.tan((Ht.dihedral || 0) * DEG) * Math.abs(y)], chord: Ht.root + (Ht.tip - Ht.root) * Math.abs(y) / hsemi, t: 0.1 });
    const hy = [-1, -0.6, -0.25, 0, 0.25, 0.6, 1].map(s => s * hsemi);
    surface(htailMain, hy.map(hSec), 0, Ht.allMoving ? 1 : 0.68);
    if (!Ht.allMoving) surface(elev, [-0.95, -0.1, 0.1, 0.95].map(s => hSec(s * hsemi)), 0.68, 1);
  }

  // --- engines
  const nac = new Mesh(), dark = new Mesh(), metal = mesh('metal'), accent = new Mesh();
  const props = [];
  md.engines.forEach((e0, i) => {
    const e = { ...e0 };
    const r = e.dia / 2;
    // hang wing-mounted engines from the actual wing leading edge
    if ((e.kind === 'fan' && Math.abs(e.y) > 1) || (e.kind === 'prop' && Math.abs(e.y) > 1)) {
      const ws = wingSec(Math.abs(e.y));
      if (e.kind === 'fan') { e.x = ws.le[0] + e.len * (spec.mass.mtow > 150000 ? 0.62 : 0.58); e.z = ws.le[2] + r * 1.05 + 0.15; }
      else { e.x = ws.le[0] + (e.under ? 1.6 : 1.4); e.z = W.high ? ws.le[2] + r * 0.35 : ws.le[2] + r * 0.2; }
    }
    if (e.kind === 'fan') {
      lathe(nac, e.x, e.y, e.z, [[0, r * 0.9], [0.05 * e.len, r * 0.98], [0.2 * e.len, r], [0.6 * e.len, r * 0.97], [0.85 * e.len, r * 0.85]], 26, [0, 1], { flatBottom: e.flatBottom });
      lathe(accent, e.x, e.y, e.z, [[0, r * 0.9], [0.02, r * 0.8], [0.1 * e.len, r * 0.8]], 26);
      disc(dark, e.x - 0.12 * e.len, e.y, e.z, r * 0.8, 24);
      lathe(metal, e.x - 0.12 * e.len + 0.01, e.y, e.z, [[-0.35 * r, 0.02], [-0.1 * r, r * 0.18], [0.05, r * 0.24]], 12); // spinner
      lathe(metal, e.x - 0.85 * e.len, e.y, e.z, [[0, r * 0.62], [0.18 * e.len, r * 0.5], [0.3 * e.len, r * 0.22], [0.36 * e.len, 0.05]], 18); // core + plug
      // pylon up to the wing
      const wz = W.z - Math.tan(W.dihedral * DEG) * Math.abs(e.y);
      if (Math.abs(e.y) > 0.5) box(mesh('wingpy'), e.x - 0.9 * e.len, e.x - 0.15 * e.len, e.y - 0.12, e.y + 0.12, wz + 0.1, e.z - r * 0.8);
    } else if (e.kind === 'prop') {
      if (Math.abs(e.y) > 0.3 || e.len > 1) {
        const ww = e.under ? -1 : 1;
        lathe(nac, e.x, e.y, e.z, [[0.1, r * 0.55], [0.5, r * 0.95], [1.5, r], [e.len * 0.75, r * 0.85], [e.len, r * 0.3]], 18);
        if (e.under) box(mesh('wingpy'), e.x - e.len * 0.7, e.x - 0.8, e.y - 0.15, e.y + 0.15, e.z - r * 0.6, W.z + 0.1);
      }
      lathe(metal, e.x + 0.45, e.y, e.z, [[0, 0.02], [0.18, r * 0.4], [0.45, r * 0.62], [0.55, r * 0.6]], 14); // spinner
      // blades in their own node
      const bl = new Mesh(), dsc = new Mesh();
      const R = e.propDia / 2;
      for (let k = 0; k < e.blades; k++) {
        const a = k / e.blades * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        const segs = 5;
        const row = [];
        for (let j = 0; j <= segs; j++) {
          const rr = 0.1 + (R - 0.1) * j / segs, w = (0.11 - 0.06 * j / segs) * R, tw = (35 - 22 * j / segs) * DEG;
          const off = [Math.cos(tw) * w * 0.15, Math.sin(tw) * w];
          const p1 = [e.x + 0.2 + off[0], e.y + ca * rr - sa * off[1], e.z - sa * rr - ca * off[1]];
          const p2 = [e.x + 0.2 - off[0], e.y + ca * rr + sa * off[1], e.z - sa * rr + ca * off[1]];
          row.push([bl.vert(M(...p1)), bl.vert(M(...p2))]);
        }
        for (let j = 0; j < segs; j++) bl.quad(row[j][0], row[j + 1][0], row[j + 1][1], row[j][1]);
      }
      disc(dsc, e.x + 0.2, e.y, e.z, R, 32);
      props.push({ i, bl, dsc, pivot: [e.x + 0.2, e.y, e.z] });
    } else if (e.kind === 'nozzle') {
      lathe(dark, e.x + e.len, e.y, e.z, [[0, e.dia * 0.5], [e.len, e.dia * 0.42]], 20);
      lathe(dark, e.x + 0.02, e.y, e.z, [[0, e.dia * 0.42], [0.05, 0.05]], 20);
      // ventral intake
      const ix = e.intake.x;
      lathe(nac, ix, 0, e.intake.z, [[0, 0.55, 0.42], [3.5, 0.62, 0.5], [7.0, 0.6, 0.45]], 16);
      disc(dark, ix - 0.05, 0, e.intake.z, 0.5, 16, 'x', 0.38);
    } else if (e.kind === 'concorde') {
      box(nac, e.x - e.len, e.x, e.y - e.w / 2, e.y + e.w / 2, e.z - e.dia / 2, e.z + e.dia / 2);
      box(dark, e.x + 0.01, e.x + 0.02, e.y - e.w / 2 + 0.15, e.y + e.w / 2 - 0.15, e.z - e.dia / 2 + 0.15, e.z + e.dia / 2 - 0.15);
      for (const dy of [-e.w / 4, e.w / 4]) lathe(dark, e.x - e.len, e.y + dy, e.z, [[0, e.dia * 0.45], [0.9, e.dia * 0.4]], 16);
    }
  });

  // --- landing gear. Per leg: an upper strut node that swings up on retraction, a child node with
  // the oleo, axle and wheels that slides up the strut as it compresses (and steers on the nose leg),
  // and gear doors that open while the gear is moving.
  const gearNodes = [];
  spec.gear.legs.forEach((l, i) => {
    const um = new Mesh(), lm = new Mesh(), tm = new Mesh(), hm = new Mesh();
    const r = l.r;
    const zc = l.z - r;
    const fusBot = f.h / 2 * 0.75;
    let top;
    if (l.steer || l.aux) top = [l.x, l.y, Math.min(fusBot, zc - 0.4)];
    else if (W.high || md.fus.sponsons) top = [l.x, l.y * 0.6, fusBot];
    else top = [l.x + 0.3, l.y, Math.min(zc - 0.4, W.z - Math.tan(W.dihedral * DEG) * Math.abs(l.y) + 0.1)];
    if (ga && !l.steer && !l.aux) top = [l.x, l.y * 0.35, fusBot];
    const bot = [l.x, l.y, zc];
    const sr = Math.max(0.05, r * 0.18);
    const stroke = l.stroke || 0.3;
    // upper cylinder ends a little below the middle; the polished oleo overlaps it so it can slide
    const split = 0.55;
    const mid = top.map((v, k) => v + (bot[k] - v) * split);
    strut(um, top, mid, sr * 1.35);
    const oTop = top.map((v, k) => v + (bot[k] - v) * Math.max(0.05, split - (stroke * 1.2) / Math.max(0.3, Math.hypot(bot[0] - top[0], bot[1] - top[1], bot[2] - top[2]))));
    strut(lm, oTop, bot, sr);
    const big = spec.mass.mtow > 150000, med = spec.mass.mtow > 30000;
    const wheels = [];
    if (big && !l.steer) { for (const dx of [-0.75, 0.75]) for (const dy of [-0.55, 0.55]) wheels.push([l.x + dx, l.y + dy]); box(lm, l.x - 0.9, l.x + 0.9, l.y - 0.08, l.y + 0.08, zc - 0.08, zc + 0.08); }
    else if (med || (big && l.steer)) { for (const dy of [-0.36 * r * 1.6, 0.36 * r * 1.6]) wheels.push([l.x, l.y + dy]); }
    else wheels.push([l.x, l.y]);
    const tw = Math.max(0.1, r * 0.55);
    if (wheels.length > 1 && !(big && !l.steer)) box(lm, l.x - 0.05, l.x + 0.05, l.y - 0.36 * r * 1.6, l.y + 0.36 * r * 1.6, zc - 0.05, zc + 0.05);
    for (const [wx, wy] of wheels) { cylinderY(tm, wx, wy, zc, r, tw); cylinderY(hm, wx, wy, zc, r * 0.5, tw + 0.03); }
    // torque link so the compression reads clearly
    box(lm, bot[0] - sr * 3, bot[0] - sr, bot[1] - sr * 0.4, bot[1] + sr * 0.4, (oTop[2] + bot[2]) / 2, bot[2]);
    const lowIdx = addNode('gearlow_' + l.name, [{ mesh: lm, material: MAT.accent }, { mesh: tm, material: MAT.tire }, { mesh: hm, material: MAT.metal }], { nested: true });
    const upIdx = addNode('gear_' + l.name, [{ mesh: um, material: MAT.metal }], { children: [lowIdx] });
    // doors
    const doors = [];
    if (spec.gear.retract && !l.aux) {
      const len = Math.hypot(bot[0] - top[0], bot[1] - top[1], bot[2] - top[2]) + r;
      const dm = [new Mesh(), new Mesh()];
      const zt = top[2] + 0.03, th = 0.04;
      if (l.steer || W.high || md.fus.sponsons || ga) {
        // pair of doors along the belly either side of the well, hinged on their outer edges
        const w = Math.max(r * 1.15, 0.25), x0 = top[0] - len, x1 = top[0] + 0.2;
        const yc = top[1];
        box(dm[0], x0, x1, yc - w, yc, zt, zt + th);
        box(dm[1], x0, x1, yc, yc + w, zt, zt + th);
        doors.push({ node: addNode(`door_${l.name}_0`, [{ mesh: dm[0], material: MAT.fus }]), axis: { p: [x0, yc - w, zt], q: [x1, yc - w, zt] }, open: 85 * DEG });
        doors.push({ node: addNode(`door_${l.name}_1`, [{ mesh: dm[1], material: MAT.fus }]), axis: { p: [x0, yc + w, zt], q: [x1, yc + w, zt] }, open: -85 * DEG });
      } else {
        // wing-root door over the bay the leg swings into, hinged on its inner edge
        const sgn = Math.sign(l.y) || 1, w = Math.max(r * 1.2, 0.3);
        const yIn = top[1] - sgn * len * 0.95, yOut = top[1] + sgn * 0.1;
        box(dm[0], top[0] - w, top[0] + w, Math.min(yIn, yOut), Math.max(yIn, yOut), zt, zt + th);
        doors.push({ node: addNode(`door_${l.name}_0`, [{ mesh: dm[0], material: MAT.wing }]), axis: { p: [top[0] - w, yIn, zt], q: [top[0] + w, yIn, zt] }, open: sgn * 80 * DEG });
      }
    }
    gearNodes.push({ leg: l, i, node: upIdx, pivot: top, bottom: bot, stroke, doors: doors.map(d => ({ name: nodes[d.node].name, axis: d.axis, open: d.open })) });
  });

  // --- lights
  const red = new Mesh(), green = new Mesh(), white = new Mesh(), beacon = new Mesh(), strobe = new Mesh(), land = new Mesh();
  const tipL = wingSec(semi), lr = Math.max(0.08, spec.b * 0.004);
  sphere(red, [tipL.le[0] - tipL.chord * 0.2, -semi - 0.05, tipL.le[2]], lr);
  sphere(green, [tipL.le[0] - tipL.chord * 0.2, semi + 0.05, tipL.le[2]], lr);
  sphere(strobe, [tipL.le[0] - tipL.chord * 0.5, -semi - 0.05, tipL.le[2]], lr * 0.9);
  sphere(strobe, [tipL.le[0] - tipL.chord * 0.5, semi + 0.05, tipL.le[2]], lr * 0.9);
  sphere(white, [f.tail + 0.1, 0, profileAt(f.tail + 0.2).zc], lr);
  sphere(beacon, [(f.nose + f.tail) / 2, 0, -f.h / 2 - 0.05], lr * 1.2);
  sphere(beacon, [(f.nose + f.tail) / 2 + 2, 0, f.h / 2 + 0.05], lr * 1.2);
  const ldx = W.x - 0.3;
  sphere(land, [ldx, -f.dia * 0.6 - 0.3, W.z + 0.1], lr * 1.3); sphere(land, [ldx, f.dia * 0.6 + 0.3, W.z + 0.1], lr * 1.3);

  // --- assemble nodes
  const wingParts = [{ mesh: wingMain, material: MAT.wing }];
  if (meshes.wingpy) wingParts.push({ mesh: meshes.wingpy, material: MAT.wing });
  const body = addNode('body', [
    { mesh: fm, material: MAT.fus }, { mesh: glass, material: MAT.glass },
    { mesh: nac, material: MAT.nacelle }, { mesh: dark, material: MAT.dark }, { mesh: metal, material: MAT.metal }, { mesh: accent, material: MAT.accent },
    ...wingParts, { mesh: tailM, material: MAT.tail }, { mesh: htailMain, material: Ht?.allMoving ? MAT.wing : MAT.wing },
    { mesh: red, material: MAT.red }, { mesh: green, material: MAT.green }, { mesh: white, material: MAT.white },
  ]);
  const hingeAxis = (yA, yB, frac = hinge) => { const a = wingSec(yA), b = wingSec(yB); return { p: [a.le[0] - a.chord * frac, a.le[1], a.le[2]], q: [b.le[0] - b.chord * frac, b.le[1], b.le[2]] }; };
  const movers = {};
  const mover = (name, m, mat, axis) => { if (!m.idx.length) return; movers[name] = { node: addNode(name, [{ mesh: m, material: mat }]), axis }; };
  if (W.ogee) { mover('aileronL', ailL, MAT.wing, hingeAxis(-0.12 * semi, -0.95 * semi)); mover('aileronR', ailR, MAT.wing, hingeAxis(0.12 * semi, 0.95 * semi)); }
  else {
    mover('flapL', flapsL, MAT.wing, hingeAxis(-0.06 * semi, -flapEnd * semi)); mover('flapR', flapsR, MAT.wing, hingeAxis(0.06 * semi, flapEnd * semi));
    mover('aileronL', ailL, MAT.wing, hingeAxis(-ailStart * semi, -ailEnd * semi)); mover('aileronR', ailR, MAT.wing, hingeAxis(ailStart * semi, ailEnd * semi));
  }
  mover('rudder', rudder, MAT.tail, { p: [vSec(0.08).le[0] - vSec(0.08).chord * 0.7, 0, vSec(0.08).le[2]], q: [vSec(0.95).le[0] - vSec(0.95).chord * 0.7, 0, vSec(0.95).le[2]] });
  if (Ht) {
    const baseZ = Ht.ttail ? V.z - V.height : Ht.z, baseX = Ht.ttail ? V.x - Math.tan(V.sweep * DEG) * V.height + 0.3 : Ht.x;
    if (Ht.allMoving) movers.stab = { node: null };
    else mover('elevator', elev, MAT.wing, { p: [baseX - Ht.root * 0.68, -1, baseZ], q: [baseX - Ht.root * 0.68, 1, baseZ] });
  }
  const propNodes = props.map(p => ({ ...p, node: addNode('prop' + p.i, [{ mesh: p.bl, material: MAT.blade }]), discNode: addNode('propdisc' + p.i, [{ mesh: p.dsc, material: MAT.disc }]) }));
  const lightNodes = { beacon: addNode('beacon', [{ mesh: beacon, material: MAT.red }]), strobe: addNode('strobe', [{ mesh: strobe, material: MAT.white }]), landing: addNode('landing', [{ mesh: land, material: MAT.white }]) };
  const all = nodes.map((_, i) => i).filter(i => i !== body && !nodes[i].nested);
  nodes[body].children = all;
  const rootChildren = [body];

  const images = [
    await canvasPNG(2048, 512, (g, w, h) => paintFuselage(g, w, h, spec)),
    await canvasPNG(256, 256, (g, w, h) => paintTail(g, w, h, spec)),
  ];
  const materials = [
    { name: 'fuselage', color: [1, 1, 1, 1], texture: 0, roughness: 0.35, metallic: 0.05 },
    { name: 'wing', color: hex(lv.wing), roughness: 0.45, metallic: 0.25 },
    { name: 'tail', color: [1, 1, 1, 1], texture: 1, roughness: 0.4 },
    { name: 'nacelle', color: hex(lv.nacelle || lv.body), roughness: 0.3, metallic: 0.3 },
    { name: 'dark', color: [0.03, 0.03, 0.035, 1], roughness: 0.6, metallic: 0.5 },
    { name: 'tire', color: [0.02, 0.02, 0.02, 1], roughness: 0.9 },
    { name: 'metal', color: [0.55, 0.56, 0.58, 1], roughness: 0.3, metallic: 0.85 },
    { name: 'glass', color: [0.05, 0.08, 0.12, 1], roughness: 0.05, metallic: 0.6 },
    { name: 'navred', color: [1, 0.05, 0.05, 1], emissive: [1, 0.05, 0.05] },
    { name: 'navgreen', color: [0.05, 1, 0.2, 1], emissive: [0.05, 1, 0.2] },
    { name: 'light', color: [1, 1, 1, 1], emissive: [1, 1, 0.95] },
    { name: 'blade', color: [0.06, 0.06, 0.06, 1], roughness: 0.6 },
    { name: 'disc', color: [0.15, 0.15, 0.15, 0.22], alpha: true, roughness: 0.8 },
    { name: 'accent', color: hex(lv.accent || '#b8bcc2'), roughness: 0.2, metallic: 0.8 },
  ];
  const glb = buildGLB({ nodes, materials, images, rootChildren });
  return { glb, movers, gearNodes, propNodes, lightNodes, nodeNames: nodes.map(n => n.name) };
}
