// Livery and surface-detail textures for the procedural aircraft. Painted in the same analytic
// coordinates the geometry is built from (see shape.js), so windows, doors and markings sit
// exactly on the surface. Each painter runs twice: once for colour and once for a
// metallic-roughness map (glossy glass, satin paint).

export async function canvasPNG(w, h, paint) {
  const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const g = c.getContext('2d');
  paint(g, w, h);
  const blob = c.convertToBlob ? await c.convertToBlob({ type: 'image/png' }) : await new Promise(r => c.toBlob(r, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

const TAU = Math.PI * 2;
// metallic-roughness texel: G = roughness, B = metallic
const mr = (rough, metal = 0) => `rgb(0,${Math.round(rough * 255)},${Math.round(metal * 255)})`;
const FONT = '"Barlow", "Helvetica Neue", Helvetica, Arial, sans-serif';
const lum = hex => { const n = parseInt(hex.slice(1), 16); return (0.3 * (n >> 16 & 255) + 0.59 * (n >> 8 & 255) + 0.11 * (n & 255)) / 255; };
function shade(hex, k) {
  const n = parseInt(hex.slice(1), 16);
  const f = v => Math.round(Math.max(0, Math.min(255, k < 0 ? v * (1 + k) : v + (255 - v) * k)));
  return `rgb(${f(n >> 16 & 255)},${f(n >> 8 & 255)},${f(n & 255)})`;
}

// Window / door layout along the cabin, derived from the shape. Returns side-view items.
export function cabinLayout(spec, K, FS, WP) {
  const f = spec.model.fus;
  const H2 = FS.H * 2;
  const L = { windows: [], doors: [], exits: [], cargo: [], upper: [], upperDoors: [] };
  if (!K.airliner) return L;
  const zWin = K.turboprop ? -0.04 * H2 : -0.07 * H2;
  const zFloor = zWin + (K.turboprop ? 0.62 : K.wide ? 1.0 : 0.88);
  L.zWin = zWin; L.zFloor = zFloor;
  const wide = K.wide;
  const ww = spec.id === 'b789' ? 0.28 : wide ? 0.25 : K.turboprop ? (spec.id === 'kingair' ? 0.46 : 0.3) : spec.id === 'e175' ? 0.27 : 0.23;
  const wh = spec.id === 'b789' ? 0.46 : wide ? 0.36 : K.turboprop ? (spec.id === 'kingair' ? 0.44 : 0.36) : spec.id === 'e175' ? 0.38 : 0.33;
  const pitch = K.turboprop ? (spec.id === 'kingair' ? 0.95 : 0.78) : spec.id === 'b744' ? 0.508 : 0.533;
  L.ww = ww; L.wh = wh;
  const dw = wide ? 1.07 : K.turboprop ? 0.75 : 0.81, dh = wide ? 1.93 : K.turboprop ? 1.6 : 1.85;
  L.dw = dw; L.dh = dh;
  const x0 = FS.nose - FS.nl * (K.turboprop ? 1.18 : 1.2); // centre of door 1
  const x1 = FS.tail + FS.tl * (K.wide ? 0.6 : 0.56);      // centre of the last door
  const span = x0 - x1;
  let doorFr = [0, 1];
  if (spec.id === 'b789') doorFr = [0, 0.3, 0.62, 1];
  else if (K.b747) doorFr = [0, 0.19, 0.44, 0.7, 1];
  else if (K.a380) doorFr = [0, 0.235, 0.5, 0.76, 1];
  else if (spec.id === 'kingair') doorFr = [];
  else if (spec.id === 'atr72') doorFr = [0.02, 1];
  for (const fr of doorFr) L.doors.push({ x: x0 - span * fr, w: dw, h: dh });
  if (spec.id === 'kingair') L.doors.push({ x: FS.tail + FS.tl * 1.25, w: 0.68, h: 1.32, left: true });
  // over-wing exits on narrow bodies
  if (!wide && K.swept) {
    const xc = WP.le(FS.R) - WP.c(FS.R) * 0.42;
    const n = spec.id === 'e175' ? 1 : 2;
    for (let i = 0; i < n; i++) L.exits.push({ x: xc + (n === 2 ? (i - 0.5) * 0.98 : 0), w: 0.51, h: 0.97 });
  }
  const blocked = x => L.doors.some(d => Math.abs(x - d.x) < d.w / 2 + 0.32) || L.exits.some(e => Math.abs(x - e.x) < 0.3);
  const xStart = (spec.id === 'kingair' ? FS.nose - FS.nl * 1.45 : x0 - dw / 2 - 0.6);
  const xEnd = spec.id === 'kingair' ? FS.tail + FS.tl * 1.45 : x1 + dw / 2 + 0.55;
  for (let x = xStart; x > xEnd; x -= pitch) if (!blocked(x)) L.windows.push(x);
  for (const e of L.exits) L.windows.push(e.x);
  // upper decks
  if (K.a380) {
    const zU = -0.34 * H2;
    L.zUpper = zU;
    const u0 = FS.nose - FS.nl * 1.75, u1 = FS.tail + FS.tl * 0.9;
    for (const fr of [0.03, 0.5, 0.97]) L.upperDoors.push({ x: u0 - (u0 - u1) * fr, w: 1.07, h: 1.93 });
    for (let x = u0 - 0.9; x > u1 + 0.6; x -= 0.533) if (!L.upperDoors.some(d => Math.abs(x - d.x) < 0.85)) L.upper.push(x);
  }
  if (K.b747) {
    const zU = -(FS.H + FS.humpH * 0.42);
    L.zUpper = zU;
    const u0 = FS.nose - FS.nl * 1.25, u1 = f.hump.end + 3.2;
    L.upperDoors.push({ x: u1 + 0.4, w: 0.8, h: 1.6 });
    for (let x = u0 - 0.6; x > u1 + 1.2; x -= 0.508) L.upper.push(x);
  }
  // cargo doors (right side, below the floor)
  if (K.swept) {
    const cw = wide ? 2.7 : 1.8, ch = wide ? 1.7 : 1.25;
    L.cargo.push({ x: (x0 + WP.le(FS.R)) / 2 + 0.6, w: cw, h: ch });
    L.cargo.push({ x: (x1 + WP.te(0)) / 2 + 0.4, w: cw, h: ch });
  }
  return L;
}

export function paintFuselage(g, W, H, ctx, pass) {
  const { spec, K, FS, WP, lay } = ctx;
  const lv = spec.model.livery;
  const color = pass === 'color';
  const S = (c, rough = 0.36, metal = 0.08) => color ? c : mr(rough, metal);
  const U = x => (FS.nose - x) / FS.L * W;
  const TH = th => th / TAU * H;
  const thS = (x, z, side) => side > 0 ? FS.thetaAt(x, z) : TAU - FS.thetaAt(x, z);
  const T = (x, z, side) => [U(x), TH(thS(x, z, side))];
  const sidePoly = (pts, side, step = 0.2) => {
    g.beginPath();
    let first = true;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
      for (let k = 0; k < n; k++) { const p = T(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n, side); if (first) g.moveTo(p[0], p[1]); else g.lineTo(p[0], p[1]); first = false; }
    }
    g.closePath();
  };
  const thPoly = (pts, side) => { g.beginPath(); pts.forEach(([x, th], i) => { const p = [U(x), TH(side > 0 ? th : TAU - th)]; if (i) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]); }); g.closePath(); };
  const both = fn => { fn(1); fn(-1); };
  // rounded rectangle centred on a side-view point
  const rrect = (x, z, w, h, side, r = 0.4) => {
    const a = T(x - w / 2, z - h / 2, side), b = T(x + w / 2, z + h / 2, side);
    const u0 = Math.min(a[0], b[0]), u1 = Math.max(a[0], b[0]), v0 = Math.min(a[1], b[1]), v1 = Math.max(a[1], b[1]);
    g.beginPath();
    const rr = Math.min(u1 - u0, v1 - v0) * r;
    if (g.roundRect) g.roundRect(u0, v0, u1 - u0, v1 - v0, rr); else g.rect(u0, v0, u1 - u0, v1 - v0);
  };

  g.fillStyle = S(lv.body); g.fillRect(0, 0, W, H);
  if (K.fighter) return paintMilitary(g, W, H, ctx, pass, { U, TH, T, sidePoly, thPoly, both, S });

  const L = FS.L;
  const secAt = x => FS.sec(x);
  // ---- belly colour
  if (lv.belly && lv.belly !== lv.body) {
    g.fillStyle = S(lv.belly);
    both(side => {
      const pts = [];
      const xf = FS.nose - FS.nl * 0.3, xb = FS.tail;
      for (let x = xf; x >= xb; x -= 0.25) {
        const s = secAt(x);
        const zb = s.zw + (s.bot - s.zw) * 0.4;
        pts.push([x, lerpN(s.bot, zb, smooth(xf, xf - 3.5, x))]);
      }
      pts.push([xb, 99], [xf, 99]);
      sidePoly(pts, side);
      g.fill();
    });
  }
  // ---- tail sweep with accent bands (airliners, Concorde)
  if (K.airliner || K.sst) {
    const xa = K.sst ? FS.tail + FS.tl * 1.3 : WP.te(0) - (K.turboprop ? 0 : 1.5);
    const xb = FS.tail + FS.tl * (K.sst ? 0.65 : 0.95);
    const zBot = FS.H + 1, zTop = -FS.H - 1 - (K.b747 ? 2 : 0);
    const curve = (t, dx) => {
      // cubic bezier in side view, from under the wing to the crown ahead of the fin
      const P = [[xa, zBot], [xa - (xa - xb) * 0.55, zBot * 0.6], [xb + (xa - xb) * 0.25, zTop * 0.7], [xb, zTop]];
      const u = 1 - t;
      return [u ** 3 * P[0][0] + 3 * u * u * t * P[1][0] + 3 * u * t * t * P[2][0] + t ** 3 * P[3][0] + dx, u ** 3 * P[0][1] + 3 * u * u * t * P[1][1] + 3 * u * t * t * P[2][1] + t ** 3 * P[3][1]];
    };
    const band = (d0, d1, col) => {
      g.fillStyle = S(col);
      both(side => {
        const pts = [];
        for (let i = 0; i <= 40; i++) pts.push(curve(i / 40, d1));
        for (let i = 40; i >= 0; i--) pts.push(curve(i / 40, d0));
        sidePoly(pts, side);
        g.fill();
      });
    };
    const stripeCol = lv.stripe !== lv.tail ? lv.stripe : (lv.accent || shade(lv.tail, 0.35));
    if (!K.sst) band(0.0, K.wide ? 2.2 : 1.5, stripeCol);
    if (lv.accent) band(K.wide ? 2.2 : 1.5, K.wide ? 2.7 : 1.85, lv.accent);
    g.fillStyle = S(lv.tail);
    both(side => {
      const pts = [];
      for (let i = 0; i <= 40; i++) pts.push(curve(i / 40, 0));
      pts.push([FS.tail - 1, zTop], [FS.tail - 1, zBot]);
      sidePoly(pts, side);
      g.fill();
    });
  }
  // ---- GA cheat lines
  if (K.ga && !K.extra) {
    const z0 = 0.05, z1 = 0.16;
    for (const [a, b, col] of [[z0, z1, lv.stripe], [z1 + 0.04, z1 + 0.08, lv.accent || lv.stripe]]) {
      g.fillStyle = S(col);
      both(side => {
        const pts = [[FS.nose - 0.25, a], [FS.tail + 0.6, a - 0.55], [FS.tail - 0.2, a - 0.62], [FS.tail - 0.2, b - 0.62], [FS.tail + 0.6, b - 0.55], [FS.nose - 0.25, b]];
        sidePoly(pts, side, 0.05); g.fill();
      });
    }
  }
  if (K.extra) {
    // sunburst rays from the cowling
    g.fillStyle = S(lv.stripe);
    both(side => {
      for (let i = 0; i < 5; i++) {
        const a = -0.55 + i * 0.27;
        sidePoly([[FS.nose - 0.2, 0.05], [FS.tail + 0.3, -0.15 + a * 1.6], [FS.tail + 0.3, -0.15 + a * 1.6 + 0.16]], side, 0.05); g.fill();
      }
    });
  }

  // ---- doors
  const doorStroke = (col = 'rgba(30,38,48,0.55)') => { g.strokeStyle = color ? col : mr(0.5, 0); g.lineWidth = Math.max(1.5, W / 2200); g.stroke(); };
  if (lay.doors) {
    both(side => {
      for (const d of lay.doors) {
        if (d.left && side > 0) continue;
        const zc = lay.zFloor - d.h / 2 - 0.02;
        rrect(d.x, zc, d.w, d.h, side, 0.18); doorStroke();
        // door window and handle
        g.fillStyle = S('#1b232d', 0.08, 0.35); rrect(d.x, lay.zWin, lay.ww * 0.9, lay.wh * 0.85, side, 0.45); g.fill();
        g.fillStyle = S('rgba(40,48,58,0.6)'); rrect(d.x + (side > 0 ? -1 : -1) * d.w * 0.22, lay.zWin + 0.55, d.w * 0.22, 0.07, side, 0.3); g.fill();
      }
      for (const d of lay.upperDoors) { rrect(d.x, lay.zUpper + d.h * 0.32, d.w, d.h, side, 0.18); doorStroke(); }
      for (const e of lay.exits) { rrect(e.x, lay.zWin + 0.1, e.w, e.h, side, 0.2); doorStroke(); }
      if (side > 0) for (const c of lay.cargo) { rrect(c.x, lay.zFloor + 0.35 + c.h / 2, c.w, c.h, side, 0.08); doorStroke('rgba(30,38,48,0.4)'); }
    });
  }
  // ---- cabin windows
  if (lay.windows) {
    both(side => {
      for (const x of lay.windows) {
        g.fillStyle = S('rgba(120,130,140,0.35)'); rrect(x, lay.zWin, lay.ww * 1.45, lay.wh * 1.25, side, 0.5); g.fill();
        g.fillStyle = S('#18212b', 0.06, 0.4); rrect(x, lay.zWin, lay.ww, lay.wh, side, 0.5); g.fill();
      }
      for (const x of lay.upper) { g.fillStyle = S('#18212b', 0.06, 0.4); rrect(x, lay.zUpper, lay.ww, lay.wh, side, 0.5); g.fill(); }
    });
  }
  // ---- titles
  const title = K.airliner || K.sst ? (lv.title ?? 'WAYPOINT') : null;
  if (title && lay.zWin !== undefined) {
    const txt = title.toUpperCase();
    const hgt = K.b747 ? 0.9 : K.wide ? 1.05 : spec.id === 'kingair' ? 0.3 : K.turboprop ? 0.55 : 0.74;
    const zc = (K.b747 || K.a380 ? lay.zUpper : lay.zWin) - (K.b747 || K.a380 ? 0.3 : 0.42) - hgt / 2;
    const xFront = (K.b747 ? FS.nose - FS.nl * 1.6 : K.a380 ? FS.nose - FS.nl * 1.9 : FS.nose - FS.nl * 1.5);
    textOnSide(g, txt, xFront, zc, hgt, color ? (lum(lv.stripe) < 0.75 ? lv.stripe : lv.tail) : mr(0.3, 0.1), { U, TH, FS, W, H, thS, both });
  }
  if (K.sst && !lv.title) { /* title handled above */ }
  // ---- cockpit windows
  cockpit(g, ctx, { U, TH, T, thPoly, sidePoly, both, S, rrect });
  // ---- belly: wheel wells of narrow bodies are open to the air
  if (K.swept && !K.wide) {
    g.fillStyle = S('#20252b', 0.8, 0.1);
    for (const l of spec.gear.legs) if (!l.steer && !l.aux) {
      const yw = Math.abs(l.y) - (l.z - l.r - WP.z(l.y)) * 0.92;
      const side = Math.sign(l.y);
      const th = FS.thetaAtY(l.x, Math.max(0.2, yw));
      const p = [U(l.x - 0.05), TH(side > 0 ? th : TAU - th)];
      g.beginPath(); g.ellipse(p[0], p[1], l.r * 0.95 / FS.L * W, l.r * 0.75 / (Math.PI * FS.R * 2) * H * 2, 0, 0, TAU); g.fill();
    }
  }
  // ---- panel lines and APU exhaust soot
  g.strokeStyle = color ? 'rgba(0,0,0,0.06)' : mr(0.45, 0); g.lineWidth = 1;
  for (let x = FS.nose - FS.nl * 1.6; x > FS.tail + FS.tl * 0.4; x -= 2.6) { g.beginPath(); g.moveTo(U(x), 0); g.lineTo(U(x), H); g.stroke(); }
  if (K.airliner && K.jet) {
    const grd = g.createLinearGradient(U(FS.tail + 2.5), 0, U(FS.tail), 0);
    grd.addColorStop(0, 'rgba(40,40,40,0)'); grd.addColorStop(1, color ? 'rgba(40,40,40,0.35)' : 'rgba(0,150,0,0.3)');
    g.fillStyle = grd; g.fillRect(U(FS.tail + 2.5), 0, U(FS.tail) - U(FS.tail + 2.5), H);
  }
  // registration
  if (K.ga) {
    const reg = spec.id === 'c172' ? 'N172WP' : 'N330WP';
    textOnSide(g, reg, FS.tail + FS.tl * 0.78, -0.05, 0.3, color ? '#1a1a1a' : mr(0.3, 0), { U, TH, FS, W, H, thS, both });
  }
}

const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lerpN = (a, b, t) => a + (b - a) * t;

// Text that reads left-to-right from either side. xFront: forward end of the text block.
function textOnSide(g, txt, xFront, zc, hgt, style, h) {
  const { U, TH, FS, W, thS, both } = h;
  const k = 100; // local units: 1/100 m
  g.save();
  g.font = `700 ${hgt * k * 1.32}px ${FONT}`;
  const tw = g.measureText(txt).width / k * 1.02;
  g.restore();
  both(side => {
    const xa = xFront - tw, xf = xFront;
    const xMid = xFront - tw / 2;
    const v0 = TH(thS(xMid, zc - hgt / 2, side)), v1 = TH(thS(xMid, zc + hgt / 2, side));
    const dvdy = (v1 - v0) / (hgt * k);
    const dudx = W / FS.L / k;
    g.save();
    // right side reads aft->forward, left side forward->aft
    if (side > 0) g.setTransform(-dudx, 0, 0, dvdy, U(xa), v0);
    else g.setTransform(dudx, 0, 0, dvdy, U(xf), v0);
    g.font = `700 ${hgt * k * 1.32}px ${FONT}`;
    g.textBaseline = 'middle'; g.textAlign = 'left';
    g.fillStyle = style;
    try { g.letterSpacing = `${hgt * k * 0.06}px`; } catch { /* older canvases */ }
    g.fillText(txt, 0, hgt * k / 2);
    g.restore();
  });
}

function cockpit(g, ctx, h) {
  const { spec, K, FS } = ctx;
  const { U, TH, thPoly, sidePoly, both, S } = h;
  const glass = S('#121a23', 0.05, 0.45);
  const frame = S('#2b3138', 0.4, 0.2);
  const N = FS.nose, nl = FS.nl;
  g.fillStyle = glass;
  if (K.airliner) {
    // Windshield panes are laid out in front view (body y, z), side windows in side view (x, z);
    // both are projected onto the nose surface. Heights are taken from the local crown.
    const xRef = N - nl * 0.75;
    const crown = FS.pt(xRef, 0)[2];
    const h2 = FS.H * 2, R = FS.R;
    const tp = K.turboprop;
    const zT = crown + h2 * (tp ? 0.1 : 0.105), zB = crown + h2 * (tp ? 0.33 : 0.32);
    // surface point seen from the front at lateral offset y and height z (upper nose)
    const fv = (y, z) => {
      let a = N - nl * 1.3, b = N;
      for (let i = 0; i < 30; i++) {
        const m = (a + b) / 2;
        const th = FS.thetaAtY(m, y, false), p = FS.pt(m, th);
        if (p[2] < z) a = m; else b = m; // further aft the surface is higher (smaller z)
      }
      const x = (a + b) / 2;
      return [x, FS.thetaAtY(x, y, false)];
    };
    const sv = (x, z) => [x, FS.thetaAt(x, z)];
    const poly = (corners, map, side) => {
      const sub = [];
      for (let i = 0; i < corners.length; i++) {
        const A = corners[i], B = corners[(i + 1) % corners.length];
        for (let k = 0; k < 8; k++) sub.push(map(A[0] + (B[0] - A[0]) * k / 8, A[1] + (B[1] - A[1]) * k / 8));
      }
      thPoly(sub, side);
    };
    const yo = R * (tp ? 0.5 : 0.44);
    const front = [[R * 0.035, zT], [yo * 0.98, zT + h2 * 0.02], [yo, zB + h2 * 0.01], [R * 0.035, zB - h2 * 0.03]];
    // the side windows start just behind the outer edge of the windshield
    const xo = fv(yo, (zT + zB) / 2)[0];
    const sw = tp ? nl * 0.17 : nl * 0.13, gap = nl * 0.025;
    const s1 = [[xo - gap, zT + h2 * 0.025], [xo - gap - sw, zT + h2 * 0.04], [xo - gap - sw, zB - h2 * 0.005], [xo - gap * 1.4, zB + h2 * 0.01]];
    const x2 = xo - gap * 2 - sw;
    const s2 = [[x2, zT + h2 * 0.045], [x2 - sw * 0.9, zT + h2 * 0.06], [x2 - sw * 0.82, zB - h2 * 0.03], [x2, zB - h2 * 0.01]];
    both(side => {
      for (const [pts, map] of [[front, fv], [s1, sv], [s2, sv]]) {
        g.fillStyle = glass; poly(pts, map, side); g.fill();
        g.strokeStyle = frame; g.lineWidth = Math.max(2, g.canvas.width / 1400); g.stroke();
      }
    });
  } else if (K.sst) {
    // visor glazing and small side windows
    both(side => {
      thPoly([[N - 0.61 * nl, 0.04], [N - 0.68 * nl, 0.04], [N - 0.69 * nl, 0.55], [N - 0.6 * nl, 0.5]].map(p => p), side); g.fill();
      thPoly([[N - 0.70 * nl, 0.6], [N - 0.76 * nl, 0.62], [N - 0.76 * nl, 0.95], [N - 0.7 * nl, 0.92]], side); g.fill();
    });
    g.fillStyle = S('#18212b', 0.06, 0.4);
    both(side => { for (let x = N - nl * 1.25; x > FS.tail + FS.tl * 1.6; x -= 0.6) { const p = h.T(x, -0.15, side); g.beginPath(); g.ellipse(p[0], p[1], 0.07 / FS.L * g.canvas.width, 0.13 / (Math.PI * FS.R * 2) * g.canvas.height, 0, 0, TAU); g.fill(); } });
  } else if (K.ga && !K.extra) {
    // windscreen over the top of the nose, door and rear side windows, rear "omni-vision" window
    const x0 = N - nl * 0.56, x1 = N - nl * 1.02;
    both(side => {
      thPoly([[x0, 0], [x1, 0], [x1, 1.02], [x0 + 0.05, 0.92]], side); g.fill();
      sidePoly([[x1 - 0.06, -FS.H * 0.9], [x1 - 1.0, -FS.H * 0.9], [x1 - 1.0, -0.02], [x1 - 0.1, -0.02]], side, 0.05); g.fill();
      sidePoly([[x1 - 1.1, -FS.H * 0.88], [x1 - 1.95, -FS.H * 0.85], [x1 - 1.9, -0.28], [x1 - 1.1, -0.05]], side, 0.05); g.fill();
      thPoly([[x1 - 1.6, 0], [x1 - 2.3, 0], [x1 - 2.25, 0.55], [x1 - 1.65, 0.6]], side); g.fill();
      g.strokeStyle = frame; g.lineWidth = 2; g.stroke();
    });
  }
}

function paintMilitary(g, W, H, ctx, pass, h) {
  const { spec, FS } = ctx;
  const lv = spec.model.livery;
  const color = pass === 'color';
  // two-tone grey counter-shading with soft camouflage blotches
  let seed = 7;
  const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  g.fillStyle = color ? lv.stripe : mr(0.55, 0.15);
  for (let i = 0; i < 24; i++) { g.beginPath(); g.ellipse(r() * W, r() * H, 60 + r() * 140, 25 + r() * 60, r() * 3, 0, TAU); g.fill(); }
  if (lv.belly) { g.fillStyle = color ? lv.belly : mr(0.55, 0.15); g.fillRect(0, H * 0.38, W, H * 0.24); }
  g.strokeStyle = color ? 'rgba(0,0,0,0.12)' : mr(0.6, 0); g.lineWidth = 1.2;
  for (let x = FS.nose - 1; x > FS.tail; x -= 0.9) { g.beginPath(); g.moveTo(h.U(x), 0); g.lineTo(h.U(x), H); g.stroke(); }
  // radome
  g.fillStyle = color ? shade(lv.body, -0.12) : mr(0.5, 0);
  g.fillRect(0, 0, h.U(FS.nose - 1.6), H);
}

// ---------------------------------------------------------------- vertical tail
// uv: left side u in [0, .5], right side u in [.5, 1]; v from the top of the fin (0) to the root (1)
export function paintTail(g, W, H, ctx, pass) {
  const { spec, K, fin } = ctx;
  const lv = spec.model.livery;
  const color = pass === 'color';
  g.fillStyle = color ? lv.tail : mr(0.36, 0.08); g.fillRect(0, 0, W, H);
  if (K.fighter) return;
  if (K.ga) {
    for (const side of [1, -1]) withFin(g, W, H, fin, side, () => {
      g.fillStyle = color ? (lv.accent || lv.body) : mr(0.36, 0.08);
      g.beginPath(); g.moveTo(fin.x0 + 2, fin.height * 0.55); g.lineTo(fin.x0 - 4, fin.height * 0.55); g.lineTo(fin.x0 - 4, fin.height * 0.42); g.lineTo(fin.x0 + 2, fin.height * 0.42); g.fill();
    });
    return;
  }
  // emblem: three swept bars rising toward the leading edge, and a waypoint diamond
  const acc = lv.accent || lv.body;
  for (const side of [1, -1]) withFin(g, W, H, fin, side, () => {
    const hgt = fin.height, xr = fin.x0, tsw = fin.tsw;
    const chordAt = z => fin.root + (fin.tip - fin.root) * z / hgt;
    const leAt = z => xr - tsw * z;
    const bars = [[0.18, 0.11, acc], [0.36, 0.08, lv.body], [0.52, 0.055, acc]];
    for (const [z0, th, col] of bars) {
      g.fillStyle = color ? col : mr(0.36, 0.08);
      g.beginPath();
      const za = hgt * z0, zb = hgt * (z0 + th);
      // bar runs from the trailing edge region up-forward with the sweep
      const p = [[leAt(za) - chordAt(za) * 1.05, za - hgt * 0.12], [leAt(za + hgt * 0.35) + 0.2, za + hgt * 0.35], [leAt(zb + hgt * 0.35) + 0.2, zb + hgt * 0.35], [leAt(zb) - chordAt(zb) * 1.05, zb - hgt * 0.12]];
      g.moveTo(...p[0]); for (const q of p.slice(1)) g.lineTo(...q); g.closePath(); g.fill();
    }
    // diamond
    const zc = hgt * 0.78, xc = leAt(zc) - chordAt(zc) * 0.42, s = hgt * 0.07;
    g.fillStyle = color ? lv.body : mr(0.36, 0.08);
    g.beginPath(); g.moveTo(xc, zc + s); g.lineTo(xc + s * 0.7, zc); g.lineTo(xc, zc - s); g.lineTo(xc - s * 0.7, zc); g.closePath(); g.fill();
  });
}
// draw in fin coordinates (x body, height above the fin root), mapped into that side's half
function withFin(g, W, H, fin, side, fn) {
  const sx = (W / 2) / (fin.xmax - fin.xmin), sy = H / (fin.vmax - fin.vmin);
  g.save();
  g.beginPath(); g.rect(side > 0 ? W / 2 : 0, 0, W / 2, H); g.clip();
  if (side > 0) g.setTransform(sx, 0, 0, -sy, W / 2 - fin.xmin * sx, H + fin.vmin * sy);
  else g.setTransform(-sx, 0, 0, -sy, fin.xmax * sx, H + fin.vmin * sy);
  fn();
  g.restore();
}

// ---------------------------------------------------------------- wing
// uv: u = chord fraction (upper surface 0..0.5, lower 0.5..1), v = span fraction
export function paintWing(g, W, H, ctx, pass) {
  const { spec, K } = ctx;
  const lv = spec.model.livery;
  const color = pass === 'color';
  const base = lv.wing;
  g.fillStyle = color ? base : mr(K.airliner ? 0.42 : 0.38, K.airliner ? 0.3 : 0.08); g.fillRect(0, 0, W, H);
  const line = (u0, v0, u1, v1, a = 0.16, w = 1.4) => { g.strokeStyle = color ? `rgba(0,0,0,${a})` : mr(0.5, 0.1); g.lineWidth = w; g.beginPath(); g.moveTo(u0 * W, v0 * H); g.lineTo(u1 * W, v1 * H); g.stroke(); };
  if (K.airliner || K.sst) {
    // bare-metal leading edge
    g.fillStyle = color ? shade(base, 0.25) : mr(0.25, 0.75);
    g.fillRect(0, 0, 0.022 * W, H); g.fillRect(0.5 * W, 0, 0.018 * W, H);
    if (K.swept) {
      line(0.075, 0.08, 0.075, 0.99); line(0.56, 0.08, 0.56, 0.99, 0.12); // slats
      // spoiler panels
      for (let v = 0.18; v < 0.7; v += 0.105) { g.strokeStyle = color ? 'rgba(0,0,0,0.2)' : mr(0.5, 0.1); g.lineWidth = 1.4; g.strokeRect(0.29 * W, v * H, 0.055 * W, 0.095 * H); }
      // walkway near the root
      g.strokeStyle = color ? 'rgba(20,20,20,0.5)' : mr(0.6, 0); g.setLineDash([6, 4]); g.lineWidth = 2;
      g.strokeRect(0.13 * W, 0.04 * H, 0.15 * W, 0.2 * H); g.setLineDash([]);
    }
    for (const u of [0.15, 0.22]) line(u, 0, u, 1, 0.07, 1);
    for (let v = 0.1; v < 1; v += 0.1) line(0, v, 0.5, v, 0.05, 1);
  } else {
    for (const u of [0.12, 0.3]) line(u, 0, u, 1, 0.08, 1);
    for (let v = 0.12; v < 1; v += 0.12) line(0, v, 0.5, v, 0.06, 1);
  }
}
