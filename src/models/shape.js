// Analytic shape of an aircraft: classification, wing planform and fuselage cross-sections.
// Shared by the mesh builder and the livery painter so that painted details land exactly
// where the geometry is.
import { clamp, lerp, sstep, ell } from './geom.js';

const DEG = Math.PI / 180;

export function classify(spec) {
  const md = spec.model, f = md.fus, W = md.wing;
  const ga = spec.category === 'General aviation' || spec.category === 'Aerobatic';
  const fighter = !!f.fighter, sst = !!W.ogee;
  const jet = md.engines.some(e => e.kind === 'fan');
  const turboprop = !ga && md.engines.some(e => e.kind === 'prop');
  const airliner = (jet || turboprop) && !fighter && !sst;
  const swept = jet && airliner;
  return {
    ga, fighter, sst, jet, turboprop, airliner, swept,
    wide: f.dia > 5, heavy: spec.mass.mtow > 150000, highWing: !!W.high,
    kind: fighter ? 'fighter' : sst ? 'sst' : ga ? 'ga' : 'airliner',
    a380: !!f.doubleDeck, b747: !!f.hump, extra: spec.id === 'extra330', c172: spec.id === 'c172',
  };
}

// ---------------------------------------------------------------- wing planform
export function planform(spec, K) {
  const W = spec.model.wing, f = spec.model.fus;
  const semi = W.span / 2, tsw = Math.tan(W.sweep * DEG);
  const fanY = spec.model.engines.filter(e => e.kind === 'fan' && Math.abs(e.y) > 1).map(e => Math.abs(e.y));
  const yk = K.swept && fanY.length ? Math.min(...fanY) * 1.04 : 0; // Yehudi (trailing-edge kink)
  const rake = W.winglet === 'raked' ? 0.86 : 2;
  const chordLin = y => W.root + (W.tip - W.root) * y / semi;
  const leLin = y => W.x - tsw * y;
  const teLin = y => leLin(y) - chordLin(y);
  const ogeeD = s => (W.root - W.tip) * (0.6 * (1 - (1 - s) ** 2) + 0.4 * s);
  const le = y => {
    const s = clamp(Math.abs(y) / semi, 0, 1.2); y = Math.abs(y);
    if (K.sst) return W.x - ogeeD(Math.min(s, 1));
    if (K.ga && K.highWing) return W.x - W.root + (s < 0.45 ? W.root : lerp(W.root, W.tip, (s - 0.45) / 0.55));
    let x = leLin(y);
    if (s > rake) x -= 0.62 * W.tip * Math.pow((s - rake) / (1 - rake), 1.35);
    return x;
  };
  const te = y => {
    y = Math.abs(y);
    if (K.sst || (K.ga && K.highWing)) return W.x - W.root;
    if (yk && y < yk) return teLin(yk);
    return teLin(y);
  };
  const c = y => le(y) - te(y);
  const z = y => { y = Math.abs(y); const s = y / semi; return W.z - Math.tan(W.dihedral * DEG) * y - (W.flex || 0) * s * s; };
  const t = y => {
    const s = clamp(Math.abs(y) / semi, 0, 1);
    if (K.sst) return lerp(0.034, 0.026, s);
    if (K.fighter) return 0.045;
    if (K.extra) return 0.16;
    if (K.ga) return 0.13;
    if (K.turboprop) return lerp(0.17, 0.13, s);
    if (yk) return Math.abs(y) < yk ? lerp(0.152, 0.118, Math.abs(y) / yk) : lerp(0.118, 0.096, (Math.abs(y) - yk) / (semi - yk));
    return lerp(0.14, 0.1, s);
  };
  const m = K.sst ? 0.006 : K.fighter || K.extra ? 0 : K.turboprop ? 0.025 : 0.022;
  const inc = y => {
    const s = clamp(Math.abs(y) / semi, 0, 1);
    if (K.sst || K.fighter || K.extra) return 0;
    return lerp(K.ga ? 1.5 : 2.2, K.ga ? -1.2 : -1.6, s) * DEG;
  };
  return { semi, yk, le, te, c, z, t, m, inc, rake, W };
}

// ---------------------------------------------------------------- fuselage
const ps = (v, n) => Math.sign(v) * Math.pow(Math.abs(v), 2 / n);

export function fuselageShape(spec, K, WP) {
  const f = spec.model.fus;
  const R = f.dia / 2;
  // the 747's quoted height includes the upper-deck hump
  const H = K.b747 ? f.h * 0.44 : f.h / 2;
  const humpH = K.b747 ? f.h * 0.2 : 0;
  const nl = f.noseLen, tl = f.tailLen;
  const fighterNozzle = K.fighter ? 1.7 : 0;
  const nose = f.nose, tail = f.tail + fighterNozzle, L = f.nose - f.tail;
  const zt = K.kind === 'airliner' ? (f.smoothNose ? 0.07 : K.turboprop ? 0.07 : K.b747 ? 0.1 : 0.12) * f.h : 0;
  const endH = (K.kind === 'ga' ? 0.1 : K.sst ? 0.07 : 0.15) * f.h;
  const topEnd = K.sst ? -0.32 * H : -H + Math.min(0.42 * f.h, 0.85 * (f.upsweep || 0));
  const botEnd = topEnd + endH;
  const bf = K.swept && !K.highWing ? { x0: WP.le(0) + 0.6 + f.dia * 0.2, x1: WP.te(0) - 0.4 - f.dia * 0.25 } : null;

  function sec(x) {
    let w = R, top = -H, bot = H, nU = 2, nL = 2, wl = 1, hump = 0;
    const sN = (nose - x) / nl, sT = (x - tail) / tl;
    if (K.kind === 'ga') { nU = 2.6; nL = 2.4; }
    if (K.fighter) { nL = 2.5; }
    if (K.a380) { nU = 2.2; }
    if (K.turboprop) { nL = 2.15; }
    if (sN < 1.3) {
      if (K.kind === 'airliner') {
        top = zt + (-H - zt) * ell(sN / 1.15, 2, f.smoothNose ? 0.56 : 0.5);
        bot = zt + (H - zt) * ell(sN / 0.78, 2, 0.5);
        w = R * ell(sN / 0.95, 2, 0.5);
      } else if (K.kind === 'ga') {
        if (f.canopy) { top = -H * (0.42 + 0.58 * ell(sN, 2, 0.6)); bot = H * (0.5 + 0.5 * ell(sN, 2, 0.5)); w = R * (0.5 + 0.5 * ell(sN, 2, 0.5)); }
        else {
          top = -H * (0.40 + 0.18 * ell(Math.min(sN / 0.55, 1), 2, 0.5) + 0.42 * sstep(0.5, 1.02, sN));
          bot = H * (0.6 + 0.4 * ell(sN, 2, 0.5));
          w = R * (0.64 + 0.36 * ell(sN, 2, 0.5));
        }
      } else {
        const e = ell(sN, 1.7, K.fighter ? 0.62 : 0.8);
        top = -H * e; bot = H * e; w = R * e;
      }
    }
    if (sT < 1) {
      const s = clamp(sT, 0, 1);
      const a = 1 - (1 - s) ** 1.6, b = 1 - (1 - s) ** 1.5, c = 1 - (1 - s) ** 1.8;
      if (K.fighter) { top = Math.max(top, -H * lerp(0.62, 1, a)); bot = Math.min(bot, H * lerp(0.6, 1, b)); w = Math.min(w, R * lerp(0.72, 1, c)); }
      else { top = Math.max(top, lerp(topEnd, -H, a)); bot = Math.min(bot, lerp(botEnd, H, b)); w = Math.min(w, R * lerp(K.sst ? 0.1 : 0.13, 1, c)); }
    }
    if (bf) {
      const b = sstep(bf.x0, bf.x0 - 3.0, x) * sstep(bf.x1, bf.x1 + 3.5, x);
      bot += 0.06 * f.h * b; nL = 2 + 1.5 * b; wl = 1 + 0.07 * b;
    }
    if (K.b747) hump = humpH * ell(sN / 1.1, 2, 0.5) * sstep(f.hump.end - 9, f.hump.end + 2, x);
    return { w, top, bot, nU, nL, wl, hump, zw: (top + bot) / 2 };
  }
  // ring parameter th: 0 = top, pi/2 = right side, pi = bottom
  function pt(x, th, S = sec(x)) {
    const c = Math.cos(th), s = Math.sin(th);
    let y, z;
    if (c >= 0) { y = S.w * ps(s, S.nU); z = S.zw - (S.zw - S.top) * ps(c, S.nU) - S.hump * Math.pow(c, 1.7); }
    else { y = S.w * ps(s, S.nL) * (1 + (S.wl - 1) * Math.sqrt(-c)); z = S.zw + (S.bot - S.zw) * ps(-c, S.nL); }
    return [x, y, z];
  }
  // invert the ring on the right side: the parameter whose point has side-view height z (or half-width y below the waterline)
  function thetaAt(x, z) {
    const S = sec(x);
    let a = 0, b = Math.PI;
    if (z <= pt(x, 0, S)[2]) return 0;
    if (z >= pt(x, Math.PI, S)[2]) return Math.PI;
    for (let i = 0; i < 26; i++) { const m = (a + b) / 2; if (pt(x, m, S)[2] < z) a = m; else b = m; }
    return (a + b) / 2;
  }
  function thetaAtY(x, y, lower = true) {
    const S = sec(x);
    let a = lower ? Math.PI : 0, b = Math.PI / 2;
    for (let i = 0; i < 26; i++) { const m = (a + b) / 2; if (pt(x, m, S)[1] < y) a = m; else b = m; }
    return (a + b) / 2;
  }
  function stations() {
    const xs = [], base = L / 130;
    let x = nose;
    while (x > tail + base * 0.3) {
      xs.push(x);
      const sN = (nose - x) / nl;
      x -= base * (sN < 1 ? lerp(0.1, 1, Math.pow(clamp(sN, 0, 1), 0.75)) : 1);
    }
    xs.push(tail);
    return xs;
  }
  return { humpH, R, H, L, nose, tail, nl, tl, zt, topEnd, botEnd, endH, sec, pt, thetaAt, thetaAtY, stations, bf };
}
