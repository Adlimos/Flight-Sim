// Procedural aircraft model generator. Builds a glTF (GLB) from the aircraft spec in sim/aircraft.js:
// a lofted fuselage with nose, tail cone and wing-body fairing, cambered and twisted wings with
// winglets, detailed nacelles, multi-wheel landing gear with doors, painted liveries, and separate
// nodes for every moving part (flaps, ailerons, spoilers, elevator, rudder, gear, doors,
// propellers, lights, Concorde's droop nose).
// Geometry is authored in body axes (x fwd, y right, z down) and written as x fwd, y left, z up.
import { Part, grid, cap, lathe, tube, rod, boxX, plate, ellipsoid, wheel, station, sPoint, ring, clamp, lerp, sstep, add, sub, mul, len, norm, cross, linSpace } from './geom.js';
import { buildGLB } from './glb.js';
import { classify, planform, fuselageShape } from './shape.js';
import { canvasPNG, cabinLayout, paintFuselage, paintTail, paintWing } from './livery.js';

const DEG = Math.PI / 180, TAU = Math.PI * 2;
const hex = (h, a = 1) => { const n = parseInt(h.slice(1), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map(v => Math.pow(v, 2.2)).concat(a); };
// stations from a to b with at most `step` spacing
const span = (a, b, step) => { const n = Math.max(1, Math.ceil(Math.abs(b - a) / step)); return linSpace(a, b, n); };

export async function buildAircraftModel(spec, opts = {}) {
  const md = spec.model, f = md.fus, W = md.wing, V = md.vtail, Ht = md.htail;
  const lv = { ...md.livery };
  const K = classify(spec);
  const WP = planform(spec, K);
  const FS = fuselageShape(spec, K, WP);
  const semi = WP.semi;

  const parts = {};
  const part = mat => (parts[mat] ??= new Part());
  const nodes = [];
  const addNode = (name, prims, extra = {}) => { nodes.push({ name, meshes: prims.filter(p => p.mesh.idx.length), ...extra }); return nodes.length - 1; };
  const movers = {};
  const moverParts = [];
  const mover = (name, kind, side, axis, mesh, mat) => { moverParts.push({ name, kind, side, axis, mesh, mat }); };

  // ================================================================ fuselage
  const SEG = K.ga ? 48 : 64;
  const ringAt = x => { const S = FS.sec(x); const r = []; for (let k = 0; k <= SEG; k++) r.push(FS.pt(x, (k / SEG) * TAU, S)); return r; };
  const uvAt = x => Array.from({ length: SEG + 1 }, (_, k) => [(FS.nose - x) / FS.L, k / SEG]);
  const fusGrid = (m, xs) => grid(m, xs.map(ringAt), xs.map(uvAt));
  const xsAll = FS.stations();
  let droop = null;
  if (K.sst && f.droop) {
    const xh = FS.nose - FS.nl * 0.62;
    const a = xsAll.filter(x => x > xh).concat([xh]), b = [xh].concat(xsAll.filter(x => x < xh));
    const nm = new Part();
    fusGrid(nm, a); fusGrid(part('fus'), b);
    const zb = FS.sec(xh).bot;
    droop = { mesh: nm, axis: { p: [xh, -1, zb], q: [xh, 1, zb] } };
    // pitot boom on the needle nose
    rod(nm, [FS.nose - 0.2, 0, 0], [FS.nose + 1.8, 0, 0], 0.045, 8, 0.02);
  } else fusGrid(part('fus'), xsAll);
  const Se = FS.sec(FS.tail);
  cap(part('fus'), ringAt(FS.tail), [FS.tail - 0.02, 0, Se.zw], [0.999, 0.5]);
  if (K.ga) { const S0 = FS.sec(FS.nose); cap(part('fus'), ringAt(FS.nose), [FS.nose + 0.01, 0, S0.zw], [0.001, 0.5], true); }
  if (K.airliner && K.jet) {
    // APU exhaust
    const re = Math.min(Se.w, (Se.bot - Se.top) / 2) * 0.62;
    lathe(part('exhaust'), [FS.tail + 0.06, 0, Se.zw], [-1, 0, 0], [[0, re], [0.1, re * 0.97], [0.12, re * 0.8], [0.03, re * 0.6], [0.04, 0.001]], 18);
  }

  if (K.extra) {
    // bubble canopy over the tandem cockpit
    const c0 = FS.nose - FS.nl * 1.35, cl = 2.3;
    const rows = linSpace(0, 1, 16).map(fr => {
      const x = c0 - fr * cl, k = Math.pow(Math.sin(Math.PI * Math.min(1, fr * 1.08 + 0.015)), 0.55) * (fr > 0.6 ? lerp(1, 0.75, (fr - 0.6) / 0.4) : 1);
      const S = FS.sec(x), zc = S.top + 0.06;
      return Array.from({ length: 25 }, (_, j) => { const th = (j / 24) * TAU; const c = Math.cos(th); return [x, Math.sin(th) * 0.33 * k, zc - Math.max(0, c) * 0.42 * k + (c < 0 ? -c * 0.05 : 0)]; });
    });
    grid(part('glass'), rows);
  }
  if (f.sponsons) {
    // main-gear sponsons on the lower fuselage
    const ml = spec.gear.legs.find(l => !l.steer && !l.aux);
    for (const s of [1, -1]) {
      const x0 = ml.x + 2.6, L = 5.6;
      lathe(part('body'), [x0, s * FS.R * 0.86, FS.H * 0.62], [-1, 0, 0], [[0, 0.001], [0.5, 0.32, 0.36], [1.6, 0.5, 0.56], [3.6, 0.5, 0.56], [4.9, 0.32, 0.36], [L, 0.001]], 24);
    }
  }

  // ================================================================ wings
  const wst = (y, side, o = {}) => station([WP.le(y), side * y, WP.z(y)], WP.c(y), WP.t(y), { m: WP.m, inc: WP.inc(y), ...o });
  const hasFlaps = spec.flaps.length > 1;
  const yb = K.highWing ? FS.R * 0.95 : FS.R * 0.82;
  const pieces = [];
  const P = (y0, y1, kind, h = null) => pieces.push({ y0, y1, kind, h });
  if (K.sst) { P(0, yb, 'fixed'); P(yb, semi * 0.96, 'elevon', y => 1 - 2.1 / WP.c(y)); P(semi * 0.96, semi, 'fixed'); }
  else if (K.fighter) { P(0, FS.R * 0.95, 'fixed'); P(FS.R * 0.95, semi * 0.72, 'aileron', 0.76); P(semi * 0.72, semi, 'fixed'); }
  else if (!hasFlaps) { P(0, semi * 0.12, 'fixed'); P(semi * 0.12, semi * 0.95, 'aileron', 0.72); P(semi * 0.95, semi, 'fixed'); }
  else if (K.swept) {
    const ae = W.winglet === 'raked' ? 0.84 : 0.955;
    P(0, yb, 'fixed'); P(yb, WP.yk, 'flap', 0.69); P(WP.yk, semi * 0.72, 'flap2', 0.72); P(semi * 0.72, semi * 0.745, 'fixed');
    P(semi * 0.745, semi * ae, 'aileron', 0.76); P(semi * ae, semi, 'fixed');
  } else if (K.c172) { P(0, yb, 'fixed'); P(yb, semi * 0.56, 'flap', 0.7); P(semi * 0.56, semi * 0.575, 'fixed'); P(semi * 0.575, semi * 0.94, 'aileron', 0.74); P(semi * 0.94, semi, 'fixed'); }
  else { P(0, yb, 'fixed'); P(yb, semi * 0.62, 'flap', 0.7); P(semi * 0.62, semi * 0.65, 'fixed'); P(semi * 0.65, semi * 0.94, 'aileron', 0.72); P(semi * 0.94, semi, 'fixed'); }
  const NC = K.ga ? 12 : 16; // chordwise points per surface
  const GAP = 0.004;
  const wingUV = (r, y) => r.xs.map((x, k) => [r.tags[k] >= 0 ? 0.5 * x : 0.5 + 0.5 * x, clamp(Math.abs(y) / semi, 0, 0.999)]);
  const loft = (m, sts, ys, a, b, kind, n = NC, uvFn = wingUV) => {
    const rs = sts.map(s => ring(s, a, b, kind, n));
    grid(m, rs.map(r => r.pts), rs.map((r, i) => uvFn(r, ys[i])));
    return rs;
  };
  const capRing = (m, pts) => { const c = mul(pts.reduce((s, p) => add(s, p), [0, 0, 0]), 1 / pts.length); cap(m, pts, c, [0.25, 0.5]); };
  const tipClose = W.winglet === 'sharklet' || W.winglet === 'blended' || W.winglet === 'canted' || W.winglet === 'small' ? null : true;
  const step = semi / 26;
  for (const side of [1, -1]) {
    for (const pc of pieces) {
      let ys = span(pc.y0, pc.y1, step);
      const sts = ys.map(y => wst(y, side));
      if (pc.y1 >= semi - 1e-6 && tipClose) {
        const c = WP.c(semi);
        for (const [dy, ts] of [[0.012, 0.75], [0.022, 0.4], [0.026, 0.02]]) {
          const s = wst(semi, side, { tScale: ts }); s.le = [s.le[0] - c * dy * 0.3, side * (semi + c * dy), s.le[2]]; s.c = c * (1 - dy * 1.5);
          sts.push(s); ys = ys.concat([semi]);
        }
      }
      if (pc.kind === 'fixed') { loft(part('wing'), sts, ys, 0, 1, 'full'); continue; }
      const hf = y => typeof pc.h === 'function' ? pc.h(y) : pc.h;
      // forward box and the moving surface behind the hinge line
      const fw = ys.map((y, i) => ring(sts[i], 0, hf(y) - GAP, 'fwd', NC));
      grid(part('wing'), fw.map(r => r.pts), fw.map((r, i) => wingUV(r, ys[i])));
      const mm = new Part();
      const mv = ys.map((y, i) => ring(sts[i], hf(y) + GAP, 1, 'move', Math.round(NC * 0.6)));
      grid(mm, mv.map(r => r.pts), mv.map((r, i) => wingUV(r, ys[i])));
      capRing(mm, mv[0].pts); capRing(mm, mv[mv.length - 1].pts);
      const flap = pc.kind === 'flap' || pc.kind === 'flap2';
      const hp = y => sPoint(wst(y, side), hf(y) + (flap ? 0.04 : 0.02), 0, flap && !K.ga ? -0.13 : flap ? -0.06 : 0);
      const ends = side > 0 ? [pc.y0, pc.y1] : [pc.y1, pc.y0];
      const axis = { p: hp(ends[0]), q: hp(ends[1]) };
      const sfx = side > 0 ? 'R' : 'L';
      const name = pc.kind === 'flap' ? 'flap' + sfx : pc.kind === 'flap2' ? 'flap' + sfx + '2' : 'aileron' + sfx;
      mover(name, pc.kind === 'flap2' ? 'flap' : pc.kind, side, axis, mm, 'wing');
      // spoilers ahead of the flaps
      if (flap && K.swept) {
        const ya = pc.kind === 'flap' ? pc.y0 + 0.5 : pc.y0 + 0.25, yz = pc.kind === 'flap' ? pc.y1 - 0.25 : pc.y1;
        const h = hf(pc.y0), a = h - 0.17, b = h - 0.015;
        const sp = new Part();
        const sys = span(ya, yz, step);
        const rows = sys.map(y => linSpace(a, b, 6).map(x => sPoint(wst(y, side), x, 1, 0.004)));
        grid(sp, rows, sys.map(y => linSpace(a, b, 6).map(x => [0.5 * x, Math.abs(y) / semi])));
        const fe = y => sPoint(wst(y, side), a, 1, 0.004);
        const e2 = side > 0 ? [ya, yz] : [yz, ya];
        mover('spoiler' + sfx + (pc.kind === 'flap2' ? '2' : ''), 'spoiler', side, { p: fe(e2[0]), q: fe(e2[1]) }, sp, 'wing');
      }
    }
    // flap-track fairings
    if (K.swept && hasFlaps) {
      const ff = [WP.yk * 0.55 + yb * 0.45, WP.yk + (semi * 0.72 - WP.yk) * 0.28, WP.yk + (semi * 0.72 - WP.yk) * 0.62, WP.yk + (semi * 0.72 - WP.yk) * 0.95];
      for (const y of ff) {
        const st = wst(y, side), c = st.c;
        const x0 = st.le[0] - c * 0.5, L = c * 0.66;
        const zl = sPoint(st, 0.75, -1)[2];
        lathe(part('stab'), [x0, side * y, zl + 0.02 * c], [-1, 0, 0], [[0, 0.001], [L * 0.1, 0.55], [L * 0.4, 1], [L * 0.75, 0.75], [L, 0.08], [L * 1.01, 0.001]].map(([t, r]) => [t, r * 0.04 * c, r * 0.07 * c]), 14);
      }
    }
    // winglets
    if (!tipClose) wingletFor(side);
    else if (W.winglet === 'fence') fenceFor(side);
    if (W.strut) {
      // C172 lift strut: streamlined tube from mid-span to the lower fuselage
      const a = [WP.le(semi * 0.47) - WP.c(semi * 0.47) * 0.3, side * semi * 0.47, WP.z(semi * 0.47) + 0.05];
      const b = [W.x - W.root * 0.55, side * FS.R * 0.9, FS.H * 0.45];
      lathe(part('wing'), a, sub(b, a), [[0, 0.05, 0.022], [len(sub(b, a)), 0.05, 0.022]], 10, { weld: false });
    }
    if (W.missiles) {
      const c = WP.c(semi), x0 = WP.le(semi) + 0.9, y = side * (semi + 0.12), z = WP.z(semi);
      rod(part('metal'), [x0 - 3.1, y, z + 0.02], [x0, y, z + 0.02], 0.065, 10, 0.065);
      lathe(part('metal'), [x0 + 0.35, y, z + 0.02], [-1, 0, 0], [[0, 0.001], [0.2, 0.04], [0.35, 0.065]], 10);
      for (const ang of [0, 90, 180, 270]) {
        const a = ang * DEG, d = [0, Math.cos(a), Math.sin(a)];
        for (const xf of [x0 - 0.25, x0 - 2.85]) {
          const s0 = station([xf, y + d[1] * 0.06, z + 0.02 + d[2] * 0.06], 0.35, 0.06, { up: norm(cross([1, 0, 0], d)) });
          const s1 = station([xf - 0.15, y + d[1] * 0.2, z + 0.02 + d[2] * 0.2], 0.18, 0.06, { up: norm(cross([1, 0, 0], d)) });
          loft(part('metal'), [s0, s1], [semi, semi], 0, 1, 'full', 4);
        }
      }
      void c;
    }
  }
  function wingletFor(side) {
    const tip = wst(semi, side);
    const cT = tip.c;
    const cfg = {
      sharklet: { h: spec.b * 0.068, cant: 10, rb: 0.24, sweep: 55, top: 0.3 },
      blended: { h: spec.b * 0.072, cant: 24, rb: 0.42, sweep: 50, top: 0.42 },
      canted: { h: 1.85, cant: 30, rb: 0.08, sweep: 58, top: 0.42 },
      small: { h: 0.55, cant: 12, rb: 0.12, sweep: 42, top: 0.55 },
    }[W.winglet];
    const fmax = (90 - cfg.cant) * DEG, Rb = cfg.h * cfg.rb;
    const Ls = (cfg.h - Rb * (1 - Math.cos(fmax))) / Math.sin(fmax);
    const Ltot = Rb * fmax + Ls;
    const sts = [], ys = [];
    const tsw = Math.tan(cfg.sweep * DEG);
    const mk = (sAl, phi, Y, Zup, tScale = 1) => {
      const fr = sAl / Ltot;
      const c = cT * lerp(1, cfg.top, Math.pow(fr, 0.85));
      // keep the leading edge on the sweep line and blend the trailing edge
      const le = [tip.le[0] - tsw * sAl * 0.92, side * Y, tip.le[2] - Zup];
      sts.push(station(le, c, lerp(tip.t, 0.08, fr), { m: WP.m * (1 - fr), inc: tip.inc, up: [0, -side * Math.sin(phi), -Math.cos(phi)], tScale }));
      ys.push(semi);
    };
    const nA = 8;
    for (let i = 0; i <= nA; i++) { const phi = fmax * i / nA; mk(Rb * phi, phi, semi + Rb * Math.sin(phi), Rb * (1 - Math.cos(phi))); }
    const Y0 = semi + Rb * Math.sin(fmax), Z0 = Rb * (1 - Math.cos(fmax));
    for (let i = 1; i <= 6; i++) { const d = Ls * i / 6; mk(Rb * fmax + d, fmax, Y0 + d * Math.cos(fmax), Z0 + d * Math.sin(fmax)); }
    // rounded top
    const d = Ls * 1.012;
    mk(Rb * fmax + d, fmax, Y0 + d * Math.cos(fmax), Z0 + d * Math.sin(fmax), 0.05);
    loft(part('wing'), sts, ys, 0, 1, 'full', NC, r => r.xs.map((x, k) => [r.tags[k] >= 0 ? 0.5 * x : 0.5 + 0.5 * x, 0.995]));
    // navigation and strobe lights sit on the outboard leading edge of the tip
  }
  function fenceFor(side) {
    const tip = wst(semi, side), cT = tip.c, y = side * (semi + cT * 0.026);
    for (const [dir, hgt, fwd] of [[1, cT * 0.36, 0.1], [-1, cT * 0.22, 0.25]]) {
      const sts = [];
      for (const fr of [0, 0.35, 0.7, 1]) {
        const c = cT * lerp(1.05, 0.18, fr);
        sts.push(station([tip.le[0] + cT * fwd - fr * hgt * 1.6 - cT * (1 - lerp(1.05, 0.18, fr)) * 0.3, y, tip.le[2] - dir * fr * hgt], c, 0.07, { up: [0, -side, 0], tScale: fr === 1 ? 0.2 : 1 }));
      }
      loft(part('wing'), sts, sts.map(() => semi), 0, 1, 'full', 8, r => r.xs.map(() => [0.25, 0.995]));
    }
  }
  if (W.lerx) {
    // F-16 leading-edge root extensions blending into the forward fuselage
    for (const side of [1, -1]) {
      // ~76 deg strake curving into the 40 deg wing leading edge
      const pts = [[0.42, 6.4], [0.64, 4.8], [0.84, 3.55], [1.02, 2.5], [1.2, 1.6], [1.36, 1.0], [1.5, 0.58]].map(([y, x]) => [y, W.x + x - 1.8]);
      const xT = W.x - 2.4;
      const sts = pts.map(([y, xl], i) => station([xl, side * y, W.z - 0.02], xl - xT, i ? 0.03 : 0.022, {}));
      loft(part('wing'), sts, pts.map(p => p[0]), 0, 1, 'full', 8);
    }
  }

  // ================================================================ tail
  const tsw = Math.tan(V.sweep * DEG);
  const hz0 = -Math.min(0.9, V.height * 0.22);
  const vst = (hz, tScale = 1) => station([V.x - tsw * hz, 0, V.z - hz], lerp(V.root, V.tip, clamp(hz / V.height, 0, 1)), lerp(0.115, 0.09, clamp(hz / V.height, 0, 1)), { up: [0, -1, 0], tScale });
  const fin = { xmax: V.x + (V.fillet ? 5 : 0.6) - tsw * hz0, xmin: Math.min(V.x - V.root, V.x - tsw * V.height - V.tip) - tsw * hz0 * 0 - 0.4, vmin: hz0 - 0.2, vmax: V.height + 0.4, x0: V.x, tsw, root: V.root, tip: V.tip, height: V.height };
  const finUV = r => r.pts.map((p, k) => {
    const left = r.tags[k] > 0 || (r.tags[k] === 0 && p[1] < 0);
    const u = left ? 0.5 * (fin.xmax - p[0]) / (fin.xmax - fin.xmin) : 0.5 + 0.5 * (p[0] - fin.xmin) / (fin.xmax - fin.xmin);
    const v = 1 - ((V.z - p[2]) - fin.vmin) / (fin.vmax - fin.vmin);
    return [clamp(u, 0.001, 0.999), clamp(v, 0.001, 0.999)];
  });
  {
    const r0 = V.height * 0.04, r1 = V.height * 0.96;
    const hRud = K.fighter ? 0.74 : 0.68;
    const lo = span(hz0, r0, V.height / 10).map(h => vst(h));
    loft(part('tail'), lo, lo.map(() => 0), 0, 1, 'full', 14, finUV);
    const mid = span(r0, r1, V.height / 12);
    const fw = mid.map(h => ring(vst(h), 0, hRud - GAP, 'fwd', 14));
    grid(part('tail'), fw.map(r => r.pts), fw.map(r => finUV(r)));
    const rm = new Part();
    const mv = mid.map(h => ring(vst(h), hRud + GAP, 1, 'move', 8));
    grid(rm, mv.map(r => r.pts), mv.map(r => finUV(r)));
    capRing(rm, mv[0].pts); capRing(rm, mv[mv.length - 1].pts);
    const hp = h => sPoint(vst(h), hRud + 0.02, 0);
    mover('rudder', 'rudder', 0, { p: hp(r0), q: hp(r1) }, rm, 'tail');
    const hi = span(r1, V.height, V.height / 20).map(h => vst(h));
    hi.push(vst(V.height + V.tip * 0.02, 0.5), vst(V.height + V.tip * 0.032, 0.03));
    loft(part('tail'), hi, hi.map(() => 0), 0, 1, 'full', 14, finUV);
    if (V.fillet || K.swept) {
      // dorsal fin fillet
      const fl = V.fillet ? 5 : 1.6, fh = V.fillet ? 1.3 : 0.55;
      const sts = linSpace(0, 1, 6).map(fr => {
        const hz = hz0 + (fh - hz0) * fr;
        const lex = V.x - tsw * hz + fl * Math.pow(1 - fr, 1.7) * (hz > 0 ? 1 : 1);
        const c = Math.max(0.5, lex - (V.x - V.root * 0.55));
        return station([lex, 0, V.z - hz], c, Math.min(0.3, (V.fillet ? 0.42 : 0.3) / c), { up: [0, -1, 0], tScale: fr === 1 ? 0.1 : 1 });
      });
      loft(part('tail'), sts, sts.map(() => 0), 0, 1, 'full', 10, finUV);
    }
  }
  if (Ht) {
    const hsemi = Ht.span / 2, htsw = Math.tan(Ht.sweep * DEG);
    const baseZ = Ht.ttail ? V.z - V.height + 0.05 : Ht.z;
    const baseX = Ht.ttail ? V.x - tsw * V.height + 0.1 : Ht.x;
    const hst = (y, side, tScale = 1) => station([baseX - htsw * y, side * y, baseZ - Math.tan((Ht.dihedral || 0) * DEG) * y], lerp(Ht.root, Ht.tip, clamp(y / hsemi, 0, 1)), lerp(0.11, 0.09, clamp(y / hsemi, 0, 1)), { tScale });
    const yIn = Ht.ttail ? hsemi * 0.12 : Math.min(hsemi * 0.4, FS.sec(baseX - Ht.root * 0.7).w + 0.1);
    const stabUV = (r, y) => r.xs.map((x, k) => [r.tags[k] >= 0 ? 0.5 * x : 0.5 + 0.5 * x, clamp(Math.abs(y) / hsemi, 0, 1) * 0.3]);
    for (const side of [1, -1]) {
      const tipSts = [hst(hsemi, side), hst(hsemi * 1.008, side, 0.55), hst(hsemi * 1.014, side, 0.03)];
      if (Ht.allMoving) {
        const ys = span(0, hsemi, hsemi / 10);
        const sts = ys.map(y => hst(y, side)).concat(tipSts.slice(1));
        const sm = new Part();
        loft(sm, sts, ys.concat([hsemi, hsemi]), 0, 1, 'full', 12, stabUV);
        const pv = y => sPoint(hst(y, side), 0.35, 0);
        mover(side > 0 ? 'stabR' : 'stabL', 'stab', side, { p: pv(side > 0 ? 0 : hsemi), q: pv(side > 0 ? hsemi : 0) }, sm, 'stab');
        continue;
      }
      const inn = span(0, yIn, hsemi / 10);
      loft(part('stab'), inn.map(y => hst(y, side)), inn, 0, 1, 'full', 12, stabUV);
      const mid = span(yIn, hsemi * 0.96, hsemi / 12);
      const fw = mid.map(y => ring(hst(y, side), 0, 0.7 - GAP, 'fwd', 12));
      grid(part('stab'), fw.map(r => r.pts), fw.map((r, i) => stabUV(r, mid[i])));
      const em = new Part();
      const mv = mid.map(y => ring(hst(y, side), 0.7 + GAP, 1, 'move', 8));
      grid(em, mv.map(r => r.pts), mv.map((r, i) => stabUV(r, mid[i])));
      capRing(em, mv[0].pts); capRing(em, mv[mv.length - 1].pts);
      const hp = y => sPoint(hst(y, side), 0.72, 0);
      const e2 = side > 0 ? [yIn, hsemi * 0.96] : [hsemi * 0.96, yIn];
      mover(side > 0 ? 'elevator' : 'elevatorL', 'elevator', side, { p: hp(e2[0]), q: hp(e2[1]) }, em, 'stab');
      const out = span(hsemi * 0.96, hsemi, hsemi / 20);
      loft(part('stab'), out.map(y => hst(y, side)).concat(tipSts.slice(1)), out.concat([hsemi, hsemi]), 0, 1, 'full', 12, stabUV);
    }
    if (Ht.ttail) {
      // bullet fairing at the fin/stabiliser junction
      const c = Ht.root;
      lathe(part('tail'), [baseX + c * 0.25, 0, baseZ - 0.02], [-1, 0, 0], [[0, 0.001], [c * 0.12, 0.1], [c * 0.4, 0.17], [c * 0.9, 0.16], [c * 1.25, 0.05], [c * 1.3, 0.001]].map(([t, r]) => [t, r * (K.turboprop ? 1.1 : 1), r * 1.15]), 16, { uv: [0.5, 0.5] });
    }
  }
  if (K.fighter) {
    // ventral fins
    for (const side of [1, -1]) {
      const x0 = FS.tail + 1.6, cant = 15 * DEG;
      const up = [0, -side * Math.cos(cant), Math.sin(cant) * 0];
      const d = [0, side * Math.sin(cant), Math.cos(cant)];
      const base = [x0, side * FS.R * 0.55, FS.H * 0.55];
      const s0 = station(base, 1.4, 0.06, { up }), s1 = station(add([x0 - 0.5, 0, 0], add([0, base[1], base[2]], mul(d, 0.6))), 0.7, 0.06, { up, tScale: 0.5 });
      loft(part('body'), [s0, s1], [0, 0], 0, 1, 'full', 8);
    }
  }

  // ================================================================ engines
  const props = [];
  const nacelles = [];
  md.engines.forEach((e0, i) => {
    const e = { ...e0 };
    const r = e.dia / 2;
    const wingMounted = Math.abs(e.y) > 1;
    if (e.kind === 'fan') {
      const Ln = e.len;
      if (wingMounted) {
        const y = Math.abs(e.y);
        const st = wst(y, 1);
        e.x = WP.le(y) + Ln * (K.heavy ? 0.6 : 0.56);
        e.z = sPoint(st, 0.08, -1)[2] + r * 1.0 + Ln * 0.03;
      }
      turbofan(e, Ln, r);
    } else if (e.kind === 'prop') {
      if (wingMounted) {
        const y = Math.abs(e.y);
        e.x = WP.le(y) + (K.highWing ? 2.4 : 1.7);
        e.z = K.highWing ? WP.z(y) + r * 0.62 : WP.z(y) + r * 0.12;
        turboprop(e, r, true);
      } else turboprop(e, r, false);
    } else if (e.kind === 'nozzle') fighterEngine(e);
    else if (e.kind === 'concorde') concordeNacelle(e);
    nacelles.push(e);

    function turbofan(e, Ln, r) {
      const o = [e.x, e.y, e.z], ax = [-1, 0, 0];
      const fb = e.flatBottom ? 0.86 : null;
      const seg = 40;
      const chev = e.chevrons ? (th, i, last) => (i === last ? 0.045 * Ln * (1 - Math.abs(2 * ((th * 14 / TAU) % 1) - 1)) : 0) : null;
      const cowl = [[0.012, 0.93], [0.04, 0.975], [0.1, 0.995], [0.26, 1.0], [0.42, 0.985], [0.55, 0.94], [0.63, 0.875]].map(([t, rr]) => [t * Ln, rr * r]);
      lathe(part('nacelle'), o, ax, cowl, seg, { flatBottom: fb, dt: chev ? (th, i) => chev(th, i, cowl.length - 1) : null });
      // polished intake lip
      lathe(part('lip'), o, ax, [[0.05, 0.8], [0.015, 0.805], [0.004, 0.83], [0, 0.865], [0.004, 0.9], [0.012, 0.93]].map(([t, rr]) => [t * Ln, rr * r]), seg, { flatBottom: fb });
      lathe(part('intake'), o, ax, [[0.17, 0.79], [0.05, 0.8]].map(([t, rr]) => [t * Ln, rr * r]), seg, { flatBottom: fb });
      // exit lip and visible bypass duct
      lathe(part('intake'), o, ax, [[0.63, 0.875], [0.632, 0.85], [0.5, 0.8]].map(([t, rr]) => [t * Ln, rr * r]), seg, { flatBottom: fb, dt: chev ? (th, i) => chev(th, i, 0) + (i === 1 ? chev(th, 0, 0) : 0) : null });
      // fan face, blades and spinner
      const xf = e.x - 0.17 * Ln;
      lathe(part('dark'), [xf - 0.01, e.y, e.z], ax, [[0, 0.79 * r], [0.001, 0.001]], 28);
      const nb = K.heavy ? 22 : 18;
      for (let k = 0; k < nb; k++) {
        const a = (k / nb) * TAU;
        const er = [0, Math.cos(a), Math.sin(a)], et = [0, -Math.sin(a), Math.cos(a)];
        const rows = [];
        for (const rho of [0.3, 0.5, 0.65, 0.785]) {
          const beta = lerp(58, 34, (rho - 0.3) / 0.485) * DEG, w = r * lerp(0.17, 0.26, (rho - 0.3) / 0.485);
          const c = add(o, add([-0.155 * Ln, 0, 0], mul(er, rho * r)));
          const d = add(mul(et, Math.cos(beta) * w / 2), [Math.sin(beta) * w / 2, 0, 0]);
          rows.push([add(c, d), sub(c, d)]);
        }
        grid(part('fan'), rows, null, { weld: false });
      }
      const spL = 0.13 * Ln;
      lathe(part('spinner'), [xf + 0.005, e.y, e.z], [1, 0, 0], [[0, 0.3 * r], [spL * 0.3, 0.27 * r], [spL * 0.65, 0.17 * r], [spL * 0.92, 0.05 * r], [spL, 0.001]], 24);
      // core cowl, nozzle and plug
      lathe(part('core'), o, ax, [[0.5, 0.64], [0.63, 0.615], [0.76, 0.545], [0.89, 0.45], [0.94, 0.42]].map(([t, rr]) => [t * Ln, rr * r]), 28);
      lathe(part('exhaust'), o, ax, [[0.94, 0.42], [0.945, 0.4], [0.9, 0.36]].map(([t, rr]) => [t * Ln, rr * r]), 28);
      lathe(part('exhaust'), o, ax, [[0.86, 0.34], [0.94, 0.32], [1.04, 0.22], [1.11, 0.08], [1.135, 0.001]].map(([t, rr]) => [t * Ln, rr * r]), 24);
      // pylon from the nacelle top up into the wing
      if (Math.abs(e.y) > 1) {
        const y = Math.abs(e.y), side = Math.sign(e.y);
        const ws = wst(y, side);
        const zTopN = e.z - r * (fb ? 0.86 : 0.85);
        const zW = ws.le[2] + 0.05;
        const leB = e.x - 0.24 * Ln, cB = 0.94 * Ln;
        const leT = Math.min(ws.le[0] - 0.15, e.x - 0.32 * Ln), cT = leT - (ws.le[0] - ws.c * 0.62);
        const wPy = Math.min(0.5, r * 0.36);
        const sts = [];
        for (const fr of [0, 0.35, 0.7, 1]) {
          const z = lerp(zTopN + 0.08, zW, fr), le = lerp(leB, leT, Math.pow(fr, 0.7)), c = lerp(cB, cT, fr);
          sts.push(station([le, e.y, z], c, wPy / c, { up: [0, -side, 0] }));
        }
        loft(part('body'), sts, sts.map(() => 0), 0, 1, 'full', 12);
      }
    }
    function turboprop(e, r, wing) {
      const o = [e.x, e.y, e.z], ax = [-1, 0, 0];
      const ka = spec.id === 'kingair';
      if (wing) {
        const Ln = e.len;
        const prof = ka ? [[0, 0.52, 0.6], [0.15, 0.8, 0.92], [0.5, 0.96, 1.12], [1.1, 1, 1.2], [2.3, 0.98, 1.15], [3.3, 0.8, 0.95], [Ln, 0.22, 0.3]]
          : [[0, 0.52, 0.56], [0.25, 0.86, 0.95], [0.8, 1, 1.15], [2.6, 1, 1.18], [4.1, 0.82, 0.98], [Ln, 0.22, 0.3]];
        lathe(part('nacelle'), o, ax, prof.map(([t, a, b]) => [t, a * r, b * r]), 28);
        // chin intake and exhaust stubs
        lathe(part('dark'), [e.x - 0.32, e.y, e.z + r * 0.72], ax, [[0, 0.001], [0.02, r * 0.26, r * 0.16], [0.7, r * 0.2, r * 0.12]], 14);
        lathe(part('nacelle'), [e.x - 0.3, e.y, e.z + r * 0.72], ax, [[0, r * 0.29, r * 0.19], [0.02, r * 0.3, r * 0.2], [0.9, r * 0.25, r * 0.12], [1.3, 0.001]], 14);
        if (ka) for (const s of [1, -1]) rod(part('exhaust'), [e.x - 1.05, e.y + s * r * 0.85, e.z - r * 0.05], [e.x - 1.45, e.y + s * r * 1.22, e.z - r * 0.02], r * 0.17, 10, r * 0.15);
      }
      // spinner and blades
      const sr = wing ? r * 0.52 : Math.min(r * 0.7, FS.sec(FS.nose).w * 0.6);
      const sL = wing ? r * 2.0 : sr * 2.2;
      const xs0 = wing ? e.x + 0.01 : FS.nose + 0.01;
      lathe(part(K.ga ? 'gaSpinner' : 'spinner'), [xs0, e.y, e.z], [1, 0, 0], [[0, sr], [sL * 0.25, sr * 0.97], [sL * 0.6, sr * 0.7], [sL * 0.88, sr * 0.28], [sL, 0.001]], 24);
      const xb = xs0 + sL * 0.22;
      const R = e.propDia / 2, nb = e.blades;
      const bl = new Part(), tipP = new Part(), dsc = new Part();
      const cmax = R * (K.ga ? 0.085 : nb >= 6 ? 0.155 : 0.13);
      for (let k = 0; k < nb; k++) {
        const a = (k / nb) * TAU + 0.3;
        const er = [0, Math.cos(a), Math.sin(a)], et = [0, -Math.sin(a), Math.cos(a)];
        const r0 = sr * 0.75;
        const rhos = [0, 0.12, 0.28, 0.45, 0.62, 0.78, 0.9, 0.96, 1];
        const sts = rhos.map(rho => {
          const rr = r0 + (R - r0) * rho;
          const cr = cmax * (0.5 + 0.95 * rho - 1.05 * rho * rho) * (rho > 0.96 ? lerp(1, 0.35, (rho - 0.96) / 0.04) : 1) * (rho < 0.1 ? 0.75 : 1);
          const beta = lerp(K.ga ? 38 : 48, K.ga ? 14 : 16, rho) * DEG;
          const aft = add(mul(et, -Math.cos(beta)), [-Math.sin(beta), 0, 0]);
          const up = add([Math.cos(beta), 0, 0], mul(et, -Math.sin(beta)));
          const c = add([xb, e.y, e.z], mul(er, rr));
          return station(sub(c, mul(aft, cr * 0.35)), cr, rho < 0.1 ? 0.2 : 0.09, { aft, up, m: 0.03 });
        });
        const ri = sts.map(s => ring(s, 0, 1, 'full', 5));
        grid(bl, ri.slice(0, 7).map(r => r.pts));
        grid(tipP, ri.slice(6).map(r => r.pts));
      }
      const dr = [];
      for (let k = 0; k <= 48; k++) { const a = (k / 48) * TAU; dr.push([xb, e.y + Math.cos(a) * R, e.z + Math.sin(a) * R]); }
      cap(dsc, dr, [xb, e.y, e.z]);
      props.push({ i, bl, tipP, dsc, pivot: [xb, e.y, e.z] });
    }
    function fighterEngine(e) {
      const Sn = FS.sec(FS.tail), rr = Math.min(Sn.w, (Sn.bot - Sn.top) / 2) * 0.98, zc = Sn.zw;
      const Ln = FS.tail - f.tail;
      lathe(part('exhaust'), [FS.tail + 0.05, 0, zc], [-1, 0, 0], [[0, rr], [0.3, rr * 0.97], [Ln, rr * 0.8], [Ln + 0.01, rr * 0.76], [Ln - 0.4, rr * 0.66]], 24);
      lathe(part('dark'), [FS.tail - Ln + 0.4, 0, zc], [-1, 0, 0], [[0, rr * 0.66], [0.01, 0.001]], 20);
      // ventral intake
      const ix = e.intake.x, iz = e.intake.z;
      const sq = th => { const s = Math.sin(th), c = Math.cos(th); return [Math.sign(s) * Math.pow(Math.abs(s), 2 / 3), Math.sign(c) * Math.pow(Math.abs(c), 2 / 3)]; };
      lathe(part('body'), [ix, 0, iz], [-1, 0, 0], [[0, 0.5, 0.33], [0.06, 0.53, 0.36], [1.2, 0.56, 0.4], [3.4, 0.52, 0.36], [5.2, 0.4, 0.2], [6.0, 0.2, 0.05]], 24, { shape: sq });
      lathe(part('dark'), [ix, 0, iz], [-1, 0, 0], [[0, 0.5, 0.33], [0.3, 0.44, 0.28], [0.32, 0.001]], 24, { shape: sq });
      // canopy, spine and pitot boom
      const c0 = f.nose - 2.3, cl = 3.9;
      const cz = x => FS.sec(x).top + 0.12;
      const rowsG = [];
      for (const fr of linSpace(0, 1, 14)) {
        const x = c0 - fr * cl, rr2 = Math.pow(Math.sin(Math.PI * Math.min(1, fr * 1.25 + 0.02)), 0.6);
        const row = [];
        for (let k = 0; k <= 24; k++) { const th = (k / 24) * TAU; row.push([x, Math.sin(th) * 0.4 * rr2, cz(x) - Math.max(0, Math.cos(th)) * 0.58 * rr2 + 0.1 * (1 - Math.max(0, Math.cos(th)))]); }
        rowsG.push(row);
      }
      grid(part('glass'), rowsG);
      const sp = [];
      for (const fr of linSpace(0, 1, 10)) {
        const x = c0 - cl * 0.72 - fr * (c0 - cl * 0.72 - (V.x - 0.4)), h = lerp(0.42, 0.12, fr), w = lerp(0.36, 0.3, fr);
        const row = []; for (let k = 0; k <= 20; k++) { const th = (k / 20) * TAU; row.push([x, Math.sin(th) * w, FS.sec(x).top + 0.25 - Math.max(0, Math.cos(th)) * h]); }
        sp.push(row);
      }
      grid(part('body'), sp);
      rod(part('metal'), [FS.nose - 0.1, 0, 0], [FS.nose + 0.75, 0, 0], 0.035, 8, 0.015);
    }
    function concordeNacelle(e) {
      const x0 = e.x, L = e.len, hw = e.w / 2, hh = e.dia / 2;
      const sh = th => { const s = Math.sin(th), c = Math.cos(th); return [Math.sign(s) * Math.pow(Math.abs(s), 2 / 6), Math.sign(c) * Math.pow(Math.abs(c), 2 / 6)]; };
      // raked intakes: the upper lip is further forward
      lathe(part('nacelle'), [x0, e.y, e.z], [-1, 0, 0], [[0, hw * 0.98, hh * 0.92], [0.4, hw, hh], [L * 0.6, hw, hh], [L * 0.92, hw * 0.98, hh * 0.95], [L, hw * 0.94, hh * 0.9]], 32, { shape: sh, dt: (th, i) => (i < 2 ? -Math.cos(th) * 1.6 : 0) });
      for (const s of [-1, 1]) {
        const yc = e.y + s * hw * 0.5;
        lathe(part('dark'), [x0 + 0.05, yc, e.z], [-1, 0, 0], [[0, hw * 0.44, hh * 0.82], [0.6, hw * 0.4, hh * 0.7], [0.62, 0.001, 0.001]], 16, { shape: sh, dt: (th, i) => (i < 2 ? -Math.cos(th) * 1.5 : 0) });
        lathe(part('exhaust'), [x0 - L + 0.05, yc, e.z + 0.05], [-1, 0, 0], [[0, hh * 0.78], [0.9, hh * 0.74], [0.92, hh * 0.6], [0.5, hh * 0.5], [0.52, 0.001]], 20);
      }
    }
  });

  // ================================================================ landing gear
  const gearNodes = [];
  spec.gear.legs.forEach((l, i) => {
    const r = l.r, main = !l.steer && !l.aux, sgn = Math.sign(l.y) || 1;
    const axle = [l.x, l.y, l.z - r];
    const isBody = K.wide && main && /^B/.test(l.name);
    const nose = l.steer && l.x > 0;
    let top, swing = null;
    if (K.ga) {
      if (main) top = [l.x + 0.08, sgn * FS.R * (K.extra ? 0.38 : 0.55), FS.sec(l.x).bot - 0.05];
      else if (nose) top = [l.x + 0.12, 0, FS.sec(l.x).bot - 0.08];
      else top = [l.x + 0.3, 0, FS.sec(l.x + 0.3).bot - 0.03];
    } else if (l.aux) { top = [l.x + 0.25, 0, FS.sec(l.x + 0.25).bot - 0.1]; swing = { axis: [0, 1, 0], sign: -1 }; }
    else if (nose) { top = [l.x - 0.1, 0, Math.min(FS.sec(l.x).bot - 0.45, axle[2] - r - 0.4)]; swing = { axis: [0, 1, 0], sign: 1 }; }
    else if (isBody) { top = [l.x + 0.3, l.y, FS.sec(l.x).bot - 0.7]; swing = { axis: [0, 1, 0], sign: 1 }; }
    else if (K.highWing) { top = [l.x + 0.2, l.y * 0.92, FS.H * 0.42]; swing = { axis: [1, 0, 0], sign: sgn }; }
    else if (spec.id === 'kingair') { top = [l.x + 0.25, l.y, WP.z(l.y) + 0.2]; swing = { axis: [0, 1, 0], sign: 1 }; }
    else if (K.fighter) { top = [l.x + 0.2, l.y * 0.62, FS.H * 0.5]; swing = { axis: [1, 0, 0], sign: sgn }; }
    else { top = [l.x + 0.3, l.y, WP.z(l.y) + 0.08]; swing = { axis: [1, 0, 0], sign: sgn }; }
    if (!spec.gear.retract) swing = null;
    const dir = norm(sub(axle, top)), Lg = len(sub(axle, top));
    const at = fr => add(top, mul(dir, Lg * fr));
    const stroke = l.stroke || 0.3;
    const um = { gear: new Part(), body: new Part(), chrome: new Part() };
    const lm = { gear: new Part(), chrome: new Part(), tire: new Part(), hub: new Part(), body: new Part(), dark: new Part() };
    const sr = K.ga ? 0.035 : Math.max(0.05, r * (nose ? 0.17 : 0.21));
    // wheels: count per axle and axles per leg
    const big = spec.mass.mtow;
    let perAxle = 1, axles = [0];
    if (nose) perAxle = big > 20000 ? 2 : 1;
    else if (main) perAxle = (big > 30000 || K.turboprop) && !K.ga ? 2 : 1;
    if (main && (K.wide || K.sst)) axles = K.a380 && isBody ? [-2.4 * r, 0, 2.4 * r] : [-1.2 * r, 1.2 * r];
    if (l.aux) perAxle = 2;
    const tw = r * (K.ga ? 0.62 : nose ? 0.62 : 0.72);
    const dy = perAxle === 2 ? tw / 2 + sr * 0.85 + 0.03 : 0;
    const wheelsAt = [];
    for (const ax of axles) for (const s of perAxle === 2 ? [-1, 1] : [0]) wheelsAt.push([axle[0] + ax, axle[1] + s * dy, axle[2]]);

    if (K.ga && main) {
      // spring-steel leg, then a faired wheel
      lathe(um.gear, top, sub(axle, top), [[0, 0.05, 0.022], [Lg, 0.032, 0.016]], 10, { weld: false });
    } else if (K.ga) {
      rod(um.gear, top, at(0.55), 0.045, 12);
      rod(lm.chrome, at(0.42), axle, 0.032, 12);
      // fork
      for (const s of [-1, 1]) lathe(lm.gear, add(axle, [0.02, s * (tw / 2 + 0.03), -r * 0.9]), [0, 0, 1], [[0, 0.025, 0.012], [r * 0.95, 0.02, 0.01]], 8, { weld: false });
      lathe(lm.gear, add(axle, [0.02, -(tw / 2 + 0.03), -r * 0.9]), [0, 1, 0], [[0, 0.025], [tw + 0.06, 0.025]], 8, { weld: false });
    } else {
      // shock strut: main fitting, polished oleo, torque links, braces
      rod(um.gear, top, at(0.6), sr * 1.25, 16);
      rod(um.gear, add(top, [0.35 * sr * 4, 0, 0]), add(top, [-0.35 * sr * 4, 0, 0]), sr * 0.75, 10);
      rod(lm.chrome, at(0.6 - (stroke * 1.25) / Lg), at(0.98), sr * 0.78, 16);
      const fwd = [1, 0, 0];
      const A = add(at(0.66), mul(fwd, sr * 1.0)), Kn = add(at(0.78), mul(fwd, sr * 3.2)), B = add(at(0.92), mul(fwd, sr * 0.9));
      tube(lm.gear, A, Kn, sr * 0.28, 6); tube(lm.gear, Kn, B, sr * 0.28, 6);
      if (main && !isBody) {
        // folding side brace towards the fuselage
        const anchor = [top[0] - 0.1, top[1] - sgn * Math.min(Lg * 0.6, Math.abs(top[1]) - FS.R * 0.5), top[2] - 0.05];
        const s1 = at(0.45), knee = add(mul(add(s1, anchor), 0.5), [0, 0, Lg * 0.06]);
        tube(um.gear, s1, knee, sr * 0.38, 8); tube(um.gear, knee, anchor, sr * 0.38, 8);
        // leg door on the outboard side of the strut
        if (!K.fighter && !K.highWing && spec.id !== 'kingair') {
          const c = add(at(0.4), [0, sgn * sr * 1.9, 0]);
          plate(um.body, c, mul(dir, Lg * 0.42), [r * 0.95, 0, 0], 0.035);
        }
      }
      if (nose) {
        const anchor = [top[0] + Lg * 0.65, 0, top[2] + 0.05];
        tube(um.gear, at(0.5), anchor, sr * 0.4, 8);
        // taxi light on the strut
        ellipsoid(um.chrome, add(at(0.5), [sr * 1.4, 0, 0]), 0.07, 0.07, 0.07, 6);
      }
      // axle / bogie beam
      if (axles.length > 1) {
        rod(lm.gear, [axle[0] + axles[0] - sr * 0.8, axle[1], axle[2] - sr * 0.3], [axle[0] + axles[axles.length - 1] + sr * 0.8, axle[1], axle[2] - sr * 0.3], sr * 0.62, 12);
        for (const ax of axles) tube(lm.gear, [axle[0] + ax, axle[1] - dy - tw * 0.3, axle[2]], [axle[0] + ax, axle[1] + dy + tw * 0.3, axle[2]], sr * 0.35, 8);
      } else if (perAxle === 2) tube(lm.gear, [axle[0], axle[1] - dy - tw * 0.3, axle[2]], [axle[0], axle[1] + dy + tw * 0.3, axle[2]], sr * 0.4, 8);
    }
    for (const w of wheelsAt) wheel(lm.tire, lm.hub, w, r, tw, K.ga ? 22 : 30);
    if (K.ga && (main || nose)) {
      // wheel fairing
      const wp = tw * 0.95, hp = r * 1.05;
      const o = [axle[0] + r * 1.45, axle[1], axle[2] - r * 0.32];
      lathe(lm.body, o, [-1, 0, 0], [[0, 0.01, 0.01], [r * 0.3, wp * 0.72, hp * 0.66], [r * 0.95, wp, hp], [r * 1.8, wp * 0.92, hp * 0.9], [r * 2.8, wp * 0.35, hp * 0.45], [r * 3.15, 0.01, 0.06]], 20);
    }
    const prims = (ms, map) => Object.entries(ms).map(([k, m]) => ({ mesh: m.finish(), material: map[k] }));
    const lowIdx = addNode('gearlow_' + l.name, prims(lm, { gear: 'gear', chrome: 'chrome', tire: 'tire', hub: 'hub', body: K.ga ? 'body' : 'belly', dark: 'dark' }), { nested: true });
    const upIdx = addNode('gear_' + l.name, prims(um, { gear: 'gear', body: 'belly', chrome: 'light' }), { children: [lowIdx] });

    // doors
    const doors = [];
    if (spec.gear.retract && !l.aux && !K.highWing) {
      const halfW = Math.max(...wheelsAt.map(w => Math.abs(w[1] - axle[1]))) + tw / 2 + 0.12;
      if (nose || isBody || (main && K.wide)) {
        let x0, x1, y0, y1;
        if (nose) { x0 = top[0] - 0.35; x1 = top[0] + Lg + r * 1.1; y0 = -halfW; y1 = halfW; }
        else if (isBody) { const bl = (axles[axles.length - 1] - axles[0]) / 2 + r + 0.3; x0 = l.x - bl; x1 = l.x + bl + Lg * 0.6; y0 = l.y - halfW; y1 = l.y + halfW; }
        else { const bl = (axles[axles.length - 1] - axles[0]) / 2 + r + 0.3; x0 = l.x - bl; x1 = l.x + bl; const yw = Math.abs(l.y) - Lg; y0 = sgn > 0 ? Math.max(0.1, yw - halfW) : -(Math.max(0.1, yw + halfW)); y1 = sgn > 0 ? yw + halfW : -Math.max(0.1, yw - halfW); }
        const ranges = nose || isBody ? [[y0, (y0 + y1) / 2], [(y0 + y1) / 2, y1]] : [[y0, y1]];
        ranges.forEach(([ya, yz], k) => {
          const dm = new Part();
          const outer = Math.abs(ya) > Math.abs(yz) ? ya : yz;
          const s = Math.sign(outer) || (k ? 1 : -1);
          const xs = linSpace(x0, x1, 6);
          const thFor = (x, y) => { const t = FS.thetaAtY(x, Math.abs(y) + 0.001); return y >= 0 ? t : TAU - t; };
          const rows = xs.map(x => linSpace(ya, yz, 6).map(y => { const p = FS.pt(x, thFor(x, y)); return [p[0], p[1], p[2] + 0.018]; }));
          grid(dm, rows);
          const hy = outer;
          const p0 = FS.pt(x0, thFor(x0, hy)), p1 = FS.pt(x1, thFor(x1, hy));
          const idx = addNode(`door_${l.name}_${k}`, [{ mesh: dm.finish(), material: K.fighter ? 'body' : 'belly' }]);
          doors.push({ name: nodes[idx].name, axis: { p: [p0[0], p0[1], p0[2] + 0.018], q: [p1[0], p1[1], p1[2] + 0.018] }, open: (s > 0 ? -1 : 1) * 85 * DEG });
        });
      } else if (spec.id === 'kingair') {
        const nc = nacelles.find(n => Math.sign(n.y) === sgn && n.kind === 'prop');
        if (nc) {
          const zB = nc.z + nc.dia / 2 * 1.1, x0 = top[0] - 0.3, x1 = top[0] + Lg + r;
          [-1, 1].forEach((s, k) => {
            const dm = new Part();
            const ya = nc.y + s * 0.02, yz = nc.y + s * (halfW + 0.02);
            plate(dm, [(x0 + x1) / 2, (ya + yz) / 2, zB], [(x1 - x0) / 2, 0, 0], [0, (yz - ya) / 2, 0], 0.03);
            const idx = addNode(`door_${l.name}_${k}`, [{ mesh: dm.finish(), material: 'nacelle' }]);
            doors.push({ name: nodes[idx].name, axis: { p: [x0, yz, zB], q: [x1, yz, zB] }, open: (s > 0 ? -1 : 1) * 85 * DEG });
          });
        }
      }
    }
    gearNodes.push({ leg: l, i, node: upIdx, pivot: top, bottom: axle, stroke, swing, doors });
  });

  // ================================================================ antennas
  if (K.airliner) {
    const sc = K.wide ? 1.35 : K.turboprop ? 0.7 : 1;
    const blade = (x, top) => {
      const S = FS.sec(x), z = top ? S.top + 0.02 : S.bot - 0.02, d = top ? -1 : 1;
      const s0 = station([x + 0.2 * sc, 0, z], 0.42 * sc, 0.12, { up: [0, -1, 0] });
      const s1 = station([x - 0.12 * sc, 0, z + d * 0.38 * sc], 0.16 * sc, 0.12, { up: [0, -1, 0], tScale: 0.6 });
      loft(part('body'), [s0, s1], [0, 0], 0, 1, 'full', 5);
    };
    blade(FS.nose - FS.nl * 1.9, true); blade(WP.te(0) - 1.5, true); blade(FS.nose - FS.nl * 2.4, false); blade(WP.te(0) - 3.5, false);
  }

  // ================================================================ lights
  const lr = clamp(spec.b * 0.0028, 0.045, 0.16);
  const red = new Part(), green = new Part(), white = new Part(), beacon = new Part(), strobe = new Part(), land = new Part();
  const tipX = WP.le(semi) - WP.c(semi) * 0.08, tipZ = WP.z(semi), tipY = semi + (tipClose ? WP.c(semi) * 0.02 : 0.03);
  ellipsoid(red, [tipX, -tipY, tipZ], lr * 1.4, lr, lr, 8);
  ellipsoid(green, [tipX, tipY, tipZ], lr * 1.4, lr, lr, 8);
  for (const s of [1, -1]) ellipsoid(strobe, [tipX - WP.c(semi) * 0.12, s * (tipY + 0.01), tipZ], lr, lr, lr, 8);
  ellipsoid(white, [FS.tail - 0.04, 0, Se.zw - Se.w * 0.4], lr, lr, lr, 8);
  ellipsoid(strobe, [FS.tail - 0.05, 0, Se.zw + Se.w * 0.2], lr * 0.8, lr * 0.8, lr * 0.8, 8);
  const xb = WP.le(0) - WP.c(0) * 0.25;
  ellipsoid(beacon, [xb, 0, FS.sec(xb).top - lr * 0.2], lr * 1.6, lr * 1.6, lr * 0.9, 8);
  ellipsoid(beacon, [xb - 2, 0, FS.sec(xb - 2).bot + lr * 0.2], lr * 1.6, lr * 1.6, lr * 0.9, 8);
  if (K.airliner || K.sst) { for (const s of [1, -1]) { const y = yb + (K.highWing ? 1.4 : 0.7); ellipsoid(land, [WP.le(y) + 0.02, s * y, WP.z(y) + 0.06], lr * 0.8, lr * 1.6, lr * 1.2, 8); } }
  else { const y = semi * 0.45; ellipsoid(land, [WP.le(y) + 0.02, -y, WP.z(y)], lr * 0.8, lr * 1.6, lr * 1.2, 8); }

  // ================================================================ assemble
  const MATS = materialList(lv, K);
  const mi = name => { const k = MATS.findIndex(m => m.name === name); if (k < 0) throw new Error('material ' + name); return k; };
  const P2 = (mesh, mat) => ({ mesh: mesh.finish ? mesh.finish() : mesh, material: mi(mat) });
  // resolve material names in gear/door nodes
  for (const n of nodes) for (const p of n.meshes) if (typeof p.material === 'string') p.material = mi(p.material);
  const bodyIdx = addNode('body', Object.entries(parts).map(([k, m]) => P2(m, k)).concat([P2(red, 'navred'), P2(green, 'navgreen'), P2(white, 'light')]));
  for (const mp of moverParts) movers[mp.name] = { node: addNode(mp.name, [P2(mp.mesh, mp.mat)]), axis: mp.axis, kind: mp.kind, side: mp.side };
  if (droop) movers.droopnose = { node: addNode('droopnose', [P2(droop.mesh, 'fus')]), axis: droop.axis, kind: 'droop', side: 0 };
  const propNodes = props.map(p => ({ i: p.i, pivot: p.pivot, node: addNode('prop' + p.i, [P2(p.bl, 'blade'), P2(p.tipP, 'bladeTip')]), discNode: addNode('propdisc' + p.i, [P2(p.dsc, 'disc')]) }));
  const lightNodes = { beacon: addNode('beacon', [P2(beacon, 'beacon')]), strobe: addNode('strobe', [P2(strobe, 'light')]), landing: addNode('landing', [P2(land, 'light')]) };
  nodes[bodyIdx].children = nodes.map((_, i) => i).filter(i => i !== bodyIdx && !nodes[i].nested);

  // ================================================================ textures
  const lay = cabinLayout(spec, K, FS, WP);
  const ctx = { spec, K, FS, WP, lay, fin };
  const fw = opts.texW || (FS.L > 30 ? 4096 : 2048);
  const images = [
    await canvasPNG(fw, 512, (g, w, h) => paintFuselage(g, w, h, ctx, 'color')),
    await canvasPNG(fw / 2, 256, (g, w, h) => paintFuselage(g, w, h, ctx, 'mr')),
    await canvasPNG(1024, 512, (g, w, h) => paintTail(g, w, h, ctx, 'color')),
    await canvasPNG(256, 128, (g, w, h) => paintTail(g, w, h, ctx, 'mr')),
    await canvasPNG(1024, 1024, (g, w, h) => paintWing(g, w, h, ctx, 'color')),
    await canvasPNG(256, 256, (g, w, h) => paintWing(g, w, h, ctx, 'mr')),
  ];
  const glb = buildGLB({ nodes, materials: MATS, images, rootChildren: [bodyIdx] });
  const gearOut = gearNodes.map(g => ({ ...g, node: g.node }));
  return { glb, movers, gearNodes: gearOut, propNodes, lightNodes, nodeNames: nodes.map(n => n.name) };
}

function materialList(lv, K) {
  const M = (name, o) => ({ name, ...o });
  return [
    M('fus', { color: [1, 1, 1, 1], texture: 0, mrTexture: 1, metallic: 1, roughness: 1 }),
    M('tail', { color: [1, 1, 1, 1], texture: 2, mrTexture: 3, metallic: 1, roughness: 1 }),
    M('wing', { color: [1, 1, 1, 1], texture: 4, mrTexture: 5, metallic: 1, roughness: 1 }),
    M('stab', { color: hex(lv.wing), roughness: 0.42, metallic: K.airliner ? 0.25 : 0.08 }),
    M('body', { color: hex(lv.body), roughness: 0.36, metallic: 0.08 }),
    M('belly', { color: hex(lv.belly || lv.body), roughness: 0.38, metallic: 0.08 }),
    M('nacelle', { color: hex(lv.nacelle || lv.body), roughness: 0.32, metallic: 0.12 }),
    M('lip', { color: [0.72, 0.73, 0.75, 1], roughness: 0.16, metallic: 0.95 }),
    M('intake', { color: [0.13, 0.135, 0.145, 1], roughness: 0.55, metallic: 0.35 }),
    M('fan', { color: [0.07, 0.075, 0.08, 1], roughness: 0.3, metallic: 0.85 }),
    M('spinner', { color: [0.1, 0.1, 0.11, 1], roughness: 0.28, metallic: 0.6 }),
    M('gaSpinner', { color: hex(lv.stripe), roughness: 0.3, metallic: 0.1 }),
    M('core', { color: [0.5, 0.51, 0.53, 1], roughness: 0.38, metallic: 0.75 }),
    M('exhaust', { color: [0.2, 0.18, 0.17, 1], roughness: 0.55, metallic: 0.8 }),
    M('dark', { color: [0.015, 0.015, 0.018, 1], roughness: 0.7, metallic: 0.2 }),
    M('glass', { color: [0.03, 0.045, 0.06, 1], roughness: 0.04, metallic: 0.6 }),
    M('tire', { color: [0.022, 0.022, 0.024, 1], roughness: 0.88, metallic: 0 }),
    M('hub', { color: [0.6, 0.61, 0.63, 1], roughness: 0.35, metallic: 0.8 }),
    M('gear', { color: [0.66, 0.67, 0.69, 1], roughness: 0.45, metallic: 0.25 }),
    M('chrome', { color: [0.86, 0.87, 0.89, 1], roughness: 0.07, metallic: 1 }),
    M('metal', { color: [0.55, 0.56, 0.58, 1], roughness: 0.3, metallic: 0.85 }),
    M('blade', { color: [0.035, 0.035, 0.035, 1], roughness: 0.55, metallic: 0.1 }),
    M('bladeTip', { color: hex(K.ga ? '#e3c21b' : '#e9e9e9'), roughness: 0.5, metallic: 0 }),
    M('disc', { color: [0.1, 0.1, 0.1, 0.16], alpha: true, roughness: 0.8, metallic: 0 }),
    M('navred', { color: [1, 0.05, 0.05, 1], emissive: [1, 0.05, 0.05], roughness: 0.3 }),
    M('navgreen', { color: [0.05, 1, 0.2, 1], emissive: [0.05, 1, 0.2], roughness: 0.3 }),
    M('beacon', { color: [1, 0.08, 0.04, 1], emissive: [1, 0.08, 0.04], roughness: 0.3 }),
    M('light', { color: [1, 1, 1, 1], emissive: [1, 1, 0.95], roughness: 0.3 }),
  ];
}
