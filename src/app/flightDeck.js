// The flight deck around the pilot in the cockpit view: windshield frames and posts, glareshield
// with the autopilot panel, the main instrument panel with live displays, overhead panel, side
// walls and windows, pedestal and thrust levers, and the yoke or sidestick moving with the controls.
//
// It is drawn on a 2D canvas over the 3D view. The deck is fixed to the aircraft and the eye fixed
// in the deck, so where everything lands on screen depends only on where the pilot looks (head yaw
// and pitch) and the field of view: each surface is a polygon in the eye's frame, rotated into the
// camera's, clipped at the near plane and projected the way Cesium projects the scene. Drawn back
// to front, nothing in the deck hides the outside except the deck itself, and the outside shows
// through the windows. It costs the GPU nothing, which matters most on laptops.
import { drawPFD } from './pfd.js';
import { drawND, drawEWD } from '../a320/displays.js';
import { drawEngines } from './glass.js';
import { clamp } from '../sim/math.js';

// colours (0..1) per family: Airbus blue-grey, Boeing and most others brown-grey
const STYLES = {
  airbus: { panel: [0.5, 0.57, 0.63], frame: [0.42, 0.47, 0.52], wall: [0.6, 0.65, 0.69], ceil: [0.66, 0.7, 0.73], glare: [0.13, 0.14, 0.16], dark: [0.07, 0.08, 0.09], floor: [0.15, 0.16, 0.18] },
  boeing: { panel: [0.42, 0.41, 0.39], frame: [0.38, 0.37, 0.35], wall: [0.55, 0.53, 0.5], ceil: [0.6, 0.58, 0.55], glare: [0.11, 0.11, 0.11], dark: [0.06, 0.06, 0.06], floor: [0.14, 0.14, 0.14] },
};
const LIGHT = norm([0.45, 0, 1]); // daylight comes in through the windows, from above and ahead

function norm(v) { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// which deck an aircraft gets (null: none, the old open view)
export function deckKind(spec) {
  if (/Military|General aviation|Aerobatic/.test(spec.category || '')) return null;
  return /^a3/.test(spec.id) ? 'airbus' : 'boeing';
}

// The deck in the eye's frame: x ahead, y right, z up (m).
function buildDeck(spec, kind) {
  const S = STYLES[kind];
  const wide = /Widebody/.test(spec.category) ? 1.1 : spec.L < 22 ? 0.9 : 1;
  const yc = Math.abs(spec.eye[1]) || 0.55 * wide;     // the centreline, to the right of the captain
  const F = 0.95 * wide, zb = -0.2, zt = 0.3, zc = 0.45, zf = -1.15, xb = -1.5, sill = -0.12;
  const yl = -0.5 * wide, yr = 2 * yc - yl, ysL = yl - 0.14, ysR = yr + 0.14;
  const shell = [], detail = [], screens = [], moving = [];
  const P = (arr, pts, col, o = {}) => arr.push({ pts, col, ...o });
  // the windshield: centre post and A-pillars, sloping back towards the top
  const slope = 0.28;
  P(shell, [[F, yc - 0.045, zb], [F, yc + 0.045, zb], [F - slope, yc + 0.045, zt], [F - slope, yc - 0.045, zt]], S.frame);
  P(shell, [[F, ysL, zb], [F, yl, zb], [F - slope, yl, zt], [F - slope, ysL, zt]], S.frame);
  P(shell, [[F, yr, zb], [F, ysR, zb], [F - slope, ysR, zt], [F - slope, yr, zt]], S.frame);
  // above the windshield, the ceiling, floor and back wall
  P(shell, [[F - slope, ysL, zt], [F - slope, ysR, zt], [F - 0.5, ysR, zc], [F - 0.5, ysL, zc]], S.ceil.map(c => c * 0.8));
  P(shell, [[F - 0.5, ysL, zc], [F - 0.5, ysR, zc], [xb, ysR, zc], [xb, ysL, zc]], S.ceil);
  P(shell, [[F, ysL, zf], [F, ysR, zf], [xb, ysR, zf], [xb, ysL, zf]], S.floor);
  P(shell, [[xb, ysL, zf], [xb, ysR, zf], [xb, ysR, zc], [xb, ysL, zc]], S.wall.map(c => c * 0.7));
  // the side walls, each with a fixed side window ahead of a post and the sliding window behind it
  for (const [y, s] of [[ysL, -1], [ysR, 1]]) {
    const wx0 = F - 0.4, px0 = 0.07, px1 = -0.05, rx = -0.78, wtop = 0.27;
    const q = (x0, x1, z0, z1, col) => P(shell, [[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]], col);
    q(F, xb, zf, sill, S.wall);                 // below the sill
    q(F, wx0, sill, zc, S.frame);               // the corner pillar behind the windshield
    q(wx0, xb, wtop, zc, S.wall);               // above the windows
    q(px0, px1, sill, wtop, S.frame);           // the post between the windows
    q(rx, xb, sill, wtop, S.wall);              // behind the sliding window
    // window frames: a thin darker lip round each opening
    for (const [a, b] of [[wx0, px0], [px1, rx]]) {
      q(a, b, sill, sill + 0.025, S.dark); q(a, b, wtop - 0.02, wtop, S.dark);
    }
    // side console under the window, with the sidestick (Airbus) or a tiller wheel
    const yi = y - s * 0.24;
    P(detail, [[0.55, y, -0.47], [0.55, yi, -0.47], [-0.7, yi, -0.47], [-0.7, y, -0.47]], S.panel.map(c => c * 0.9));
    P(detail, [[0.55, yi, -0.47], [-0.7, yi, -0.47], [-0.7, yi, zf], [0.55, yi, zf]], S.wall.map(c => c * 0.75));
    if (kind === 'airbus') moving.push({ type: 'stick', at: [0.18, y - s * 0.12, -0.47], side: s });
  }
  // main instrument panel, sloping a little back at the top; the knee panel under it
  const pt = zb - 0.11, pb = -0.84;
  const pan = (y, t) => [F - 0.25 - 0.1 * t, y, pt + (pb - pt) * t];
  P(detail, [pan(ysL, 0), pan(ysR, 0), pan(ysR, 1), pan(ysL, 1)], S.panel);
  P(detail, [pan(ysL, 1), pan(ysR, 1), [F - 0.25, ysR, zf], [F - 0.25, ysL, zf]], S.dark);
  // displays: captain's PFD outboard and ND inboard, the upper engine display in the middle, the
  // first officer's mirrored; bezels behind them
  const sw = 0.22 * wide, t0 = 0.05, t1 = 0.47;
  const scr = (name, y0) => {
    const g = 0.015;
    P(detail, [pan(y0 - g, t0 - 0.03), pan(y0 + sw + g, t0 - 0.03), pan(y0 + sw + g, t1 + 0.03), pan(y0 - g, t1 + 0.03)], S.dark);
    screens.push({ name, q: [pan(y0, t0), pan(y0 + sw, t0), pan(y0, t1), pan(y0 + sw, t1)] });
  };
  scr('pfd', -0.42 * wide); scr('nd', -0.42 * wide + sw + 0.03);
  scr('eng', yc - sw / 2);
  scr('nd', 2 * yc - (-0.42 * wide + sw + 0.03) - sw); scr('pfd', 2 * yc + 0.42 * wide - sw);
  // standby instruments and clock: small dark squares beside the engine display
  for (const y of [yc - sw / 2 - 0.1, yc + sw / 2 + 0.03]) P(detail, [pan(y, 0.12), pan(y + 0.07, 0.12), pan(y, 0.27), pan(y + 0.07, 0.27)], S.dark, { glow: [0.1, 0.25, 0.4] });
  // the gear lever beside the FO's ND (a light handle)
  P(detail, [pan(yc + sw / 2 + 0.05, 0.36), pan(yc + sw / 2 + 0.09, 0.36), pan(yc + sw / 2 + 0.09, 0.5), pan(yc + sw / 2 + 0.05, 0.5)], [0.85, 0.85, 0.85]);
  // glareshield: a dark top, its lip, the autopilot panel on the lip and the EFIS panels either side
  const gd = 0.24; // depth
  P(detail, [[F, ysL, zb], [F, ysR, zb], [F - gd, ysR, zb - 0.025], [F - gd, ysL, zb - 0.025]], S.glare);
  P(detail, [[F - gd, ysL, zb - 0.025], [F - gd, ysR, zb - 0.025], [F - gd, ysR, zb - 0.115], [F - gd, ysL, zb - 0.115]], S.glare.map(c => c * 0.8));
  const lip = (y0, y1, col, o) => P(detail, [[F - gd - 0.005, y0, zb - 0.035], [F - gd - 0.005, y1, zb - 0.035], [F - gd - 0.005, y1, zb - 0.105], [F - gd - 0.005, y0, zb - 0.105]], col, o);
  lip(yc - 0.4 * wide, yc + 0.4 * wide, S.panel.map(c => c * 0.85));
  lip(-0.36 * wide, -0.02 * wide, S.panel.map(c => c * 0.85)); lip(2 * yc + 0.02 * wide, 2 * yc + 0.36 * wide, S.panel.map(c => c * 0.85));
  // the autopilot panel's windows (speed, heading, altitude, vertical speed)
  for (const k of [-0.3, -0.12, 0.1, 0.27]) {
    const y = yc + k * wide;
    P(detail, [[F - gd - 0.01, y - 0.035, zb - 0.05], [F - gd - 0.01, y + 0.035, zb - 0.05], [F - gd - 0.01, y + 0.035, zb - 0.075], [F - gd - 0.01, y - 0.035, zb - 0.075]], [0.03, 0.03, 0.03], { glow: kind === 'airbus' ? [0.95, 0.6, 0.15] : [0.85, 0.85, 0.8], lcd: true });
  }
  // overhead panel hanging from the ceiling, with rows of switches and a few lit buttons
  const ov = (u, v) => { const x = F - 0.55 + (-0.95 - (F - 0.55)) * v; return [x, yc + (u - 0.5) * 1.0 * wide, zc - 0.09 + 0.08 * v]; };
  P(detail, [ov(0, 0), ov(1, 0), ov(1, 1), ov(0, 1)], S.panel.map(c => c * 0.95));
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let r = 0; r < 7; r++) for (let c = 0; c < 11; c++) {
    if (rnd() < 0.22) continue;
    const u = 0.06 + c * 0.081, v = 0.06 + r * 0.13, du = 0.03, dv = 0.045;
    const lit = rnd() < 0.12;
    P(detail, [ov(u, v), ov(u + du, v), ov(u + du, v + dv), ov(u, v + dv)], lit ? [0.06, 0.06, 0.06] : S.dark, lit ? { glow: rnd() < 0.5 ? [0.95, 0.95, 0.9] : [0.3, 0.75, 1] } : {});
  }
  // the pedestal between the seats: front face, top, and the thrust levers on it
  const yp0 = yc - 0.2, yp1 = yc + 0.2, pf = F - 0.42;
  P(detail, [[pf, yp0, -0.8], [pf, yp1, -0.8], [-0.6, yp1, -0.66], [-0.6, yp0, -0.66]], S.panel.map(c => c * 0.9));
  P(detail, [[pf, yp0, -0.8], [-0.6, yp0, -0.66], [-0.6, yp0, zf], [pf, yp0, zf]], S.wall.map(c => c * 0.6));
  P(detail, [[pf, yp1, -0.8], [-0.6, yp1, -0.66], [-0.6, yp1, zf], [pf, yp1, zf]], S.wall.map(c => c * 0.6));
  // the lower displays on the pedestal (radios / MCDUs): dark, faintly lit
  for (const y of [yp0 + 0.02, yc + 0.02]) P(detail, [[pf - 0.05, y, -0.792], [pf - 0.05, y + 0.16, -0.792], [pf - 0.3, y + 0.16, -0.75], [pf - 0.3, y, -0.75]], S.dark, { glow: [0.15, 0.35, 0.2] });
  const nEng = Math.min(4, spec.engines?.length || 2);
  for (let i = 0; i < nEng; i++) moving.push({ type: 'lever', y: yc + (i - (nEng - 1) / 2) * 0.07, i });
  // a yoke for each pilot (everything but the Airbus)
  if (kind !== 'airbus') { moving.push({ type: 'yoke', y: 0 }); moving.push({ type: 'yoke', y: 2 * yc }); }
  return { S, shell, detail, screens, moving, yc };
}

export class FlightDeck {
  constructor(root, sim, { db, glass }) {
    this.sim = sim; this.db = db; this.glass = glass;
    this.kind = deckKind(sim.spec);
    this.deck = this.kind ? buildDeck(sim.spec, this.kind) : null;
    this.cv = document.createElement('canvas');
    this.cv.className = 'flightdeck'; this.cv.hidden = true;
    this.cv.style.pointerEvents = 'none';
    root.prepend(this.cv);
    this.g = this.cv.getContext('2d');
    // the displays, drawn into their own canvases a few times a second
    this.du = {};
    for (const k of ['pfd', 'nd', 'eng']) { const c = document.createElement('canvas'); c.width = c.height = 360; this.du[k] = { c, g: c.getContext('2d') }; }
    this.duT = 0; this.visible = false;
  }
  get available() { return !!this.deck; }
  setVisible(v) { v = v && !!this.deck; if (this.visible === v) return; this.visible = v; this.cv.hidden = !v; document.body.classList.toggle('deck-on', v); }
  destroy() { this.cv.remove(); document.body.classList.remove('deck-on'); }

  drawDisplays() {
    const sim = this.sim, sys = sim.sys, adv = !!sys;
    for (const k in this.du) {
      const { c, g } = this.du[k], W = c.width, H = c.height;
      g.setTransform(1, 0, 0, 1, 0, 0);
      if (adv && !sys.displays) { g.fillStyle = '#05080b'; g.fillRect(0, 0, W, H); continue; }
      if (k === 'pfd') drawPFD(g, W, H, sim, adv ? { ls: sys.sw.ls, fpv: sys.sw.trkFpa } : {});
      else if (k === 'nd') drawND(g, W, H, sim, adv ? sys : { aligned: true, sw: this.glass?.sw || { ndMode: 'ARC', ndRange: 20, arpt: true, wpt: true } }, this.db);
      else adv ? drawEWD(g, W, H, sim, sys) : drawEngines(g, W, H, sim);
    }
  }

  // head: { yaw, pitch } (rad); fovy: vertical field of view (rad); light: daylight 0..1
  update(dt, head, fovy, light = 1) {
    if (!this.visible) return;
    this.duT -= dt;
    if (this.duT <= 0) { this.duT = 1 / 12; this.drawDisplays(); }
    const cv = this.cv, dpr = Math.min(1.5, devicePixelRatio || 1);
    const Wc = innerWidth, Hc = innerHeight, W = Math.round(Wc * dpr), H = Math.round(Hc * dpr);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const g = this.g; g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H);
    // the camera's axes in the deck frame
    const cy = Math.cos(head.yaw), sy = Math.sin(head.yaw), cp = Math.cos(head.pitch), sp = Math.sin(head.pitch);
    const f = [cp * cy, cp * sy, sp], r = [-sy, cy, 0], u = [-sp * cy, -sp * sy, cp];
    const fpx = (H / 2) / Math.tan(fovy / 2);
    const toCam = p => [dot(p, r), dot(p, u), dot(p, f)];
    const proj = c => [W / 2 + c[0] / c[2] * fpx, H / 2 - c[1] / c[2] * fpx];
    const NEAR = 0.03;
    const clip = pts => {
      const out = [];
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length], ia = a[2] >= NEAR, ib = b[2] >= NEAR;
        if (ia) out.push(a);
        if (ia !== ib) { const t = (NEAR - a[2]) / (b[2] - a[2]); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, NEAR]); }
      }
      return out;
    };
    // lighting: daylight on the surfaces facing the windows, a little flood light at night, and
    // lit things (buttons, displays) glowing more as it gets dark
    const amb = 0.16 + 0.84 * Math.pow(clamp(light, 0, 1), 0.7);
    const night = 1 - clamp(light * 1.6, 0, 1);
    const fill = (pts, col, o = {}) => {
      const cam = clip(pts.map(toCam)); if (cam.length < 3) return null;
      let k = 1;
      if (!o.flat) {
        let n = norm(cross(sub(pts[1], pts[0]), sub(pts[2], pts[0])));
        const cen = pts.reduce((a, p) => [a[0] + p[0], a[1] + p[1], a[2] + p[2]], [0, 0, 0]);
        if (dot(n, cen) > 0) n = n.map(v => -v); // face the eye
        k = 0.62 + 0.5 * Math.max(0, dot(n, LIGHT));
      }
      let c = col.map(v => v * k * amb + 0.035 * night);
      if (o.glow) c = c.map((v, i) => Math.max(v, o.glow[i] * (o.lcd ? 0.75 : 0.25 + 0.55 * night)));
      g.fillStyle = `rgb(${c.map(v => Math.round(clamp(v, 0, 1) * 255)).join(',')})`;
      g.beginPath();
      cam.forEach((q, i) => { const s = proj(q); i ? g.lineTo(s[0], s[1]) : g.moveTo(s[0], s[1]); });
      g.closePath(); g.fill();
      if (!o.noEdge) { g.strokeStyle = 'rgba(0,0,0,0.28)'; g.lineWidth = 1; g.stroke(); }
      return cam;
    };
    const D = this.deck;
    for (const p of D.shell) fill(p.pts, p.col, p);
    for (const p of D.detail) fill(p.pts, p.col, p);
    // the displays: each image laid on its quad as two affine triangles
    for (const s of D.screens) this.drawScreen(g, this.du[s.name].c, s.q.map(toCam), proj, NEAR);
    // the controls that move
    const sim = this.sim, ctl = sim.ctl || {}, S = D.S;
    for (const m of D.moving) {
      if (m.type === 'lever') {
        const e = sim.fm.engines[m.i] || sim.fm.engines[0], t = clamp(e?.throttle ?? sim.throttle ?? 0, 0, 1);
        const base = [0.1, m.y, -0.74], tip = [0.1 + 0.05 + 0.13 * t, m.y, -0.6 + 0.02 * t];
        fill([[base[0], m.y - 0.012, base[2]], [base[0], m.y + 0.012, base[2]], [tip[0], m.y + 0.012, tip[2]], [tip[0], m.y - 0.012, tip[2]]], S.dark);
        fill([[tip[0] - 0.01, m.y - 0.028, tip[2] - 0.012], [tip[0] - 0.01, m.y + 0.028, tip[2] - 0.012], [tip[0] + 0.012, m.y + 0.028, tip[2] + 0.02], [tip[0] + 0.012, m.y - 0.028, tip[2] + 0.02]], [0.55, 0.55, 0.53]);
      } else if (m.type === 'yoke') {
        // column from the floor, the wheel turning with roll and moving with pitch
        const px = 0.43 - 0.05 * clamp(ctl.pitch || 0, -1, 1), roll = clamp(ctl.roll || 0, -1, 1) * 0.7, zc0 = -0.47;
        fill([[0.55, m.y - 0.035, -1.15], [0.55, m.y + 0.035, -1.15], [px, m.y + 0.03, zc0 - 0.04], [px, m.y - 0.03, zc0 - 0.04]], S.dark);
        const rot = ([y, z]) => [m.y + y * Math.cos(roll) - z * Math.sin(roll), zc0 + y * Math.sin(roll) + z * Math.cos(roll)];
        const bar = (y0, z0, y1, z1, w) => { const a = rot([y0, z0]), b = rot([y1, z1]); const d = norm([0, b[0] - a[0], b[1] - a[1]]), n = [-d[2] * w, d[1] * w];
          fill([[px, a[0] + n[0], a[1] + n[1]], [px, b[0] + n[0], b[1] + n[1]], [px, b[0] - n[0], b[1] - n[1]], [px, a[0] - n[0], a[1] - n[1]]], [0.16, 0.16, 0.16]); };
        bar(-0.15, 0, 0.15, 0, 0.022); bar(-0.15, -0.02, -0.15, 0.11, 0.024); bar(0.15, -0.02, 0.15, 0.11, 0.024);
      } else if (m.type === 'stick') {
        const [x, y, z] = m.at, dx = -0.04 * clamp(ctl.pitch || 0, -1, 1), dy = 0.035 * clamp(ctl.roll || 0, -1, 1);
        fill([[x - 0.025, y - 0.03, z], [x + 0.025, y + 0.03, z], [x + 0.02, y + 0.03, z + 0.01], [x - 0.02, y - 0.03, z + 0.01]], S.dark);
        fill([[x, y - 0.018, z], [x, y + 0.018, z], [x + dx, y + dy + 0.018, z + 0.16], [x + dx, y + dy - 0.018, z + 0.16]], [0.14, 0.14, 0.14]);
      }
    }
  }
  // map image img onto the quad q (camera-space corners: top-left, top-right, bottom-left, bottom-right)
  drawScreen(g, img, q, proj, NEAR) {
    if (q.some(p => p[2] < NEAR)) return; // partly behind the eye: off to the side anyway
    const s = q.map(proj), w = img.width, h = img.height;
    // triangles (0,1,2) and (1,3,2) of the quad, each with the matching half of the image
    const tri = (a, b, c, ua, ub, uc) => {
      g.save();
      g.beginPath(); g.moveTo(...s[a]); g.lineTo(...s[b]); g.lineTo(...s[c]); g.closePath(); g.clip();
      // the affine map taking image points ua, ub, uc to screen points s[a], s[b], s[c]
      const [x0, y0] = ua, [x1, y1] = ub, [x2, y2] = uc;
      const det = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      const A = s[a], B = s[b], C = s[c];
      const m11 = ((B[0] - A[0]) * (y2 - y0) - (C[0] - A[0]) * (y1 - y0)) / det;
      const m12 = ((B[1] - A[1]) * (y2 - y0) - (C[1] - A[1]) * (y1 - y0)) / det;
      const m21 = ((C[0] - A[0]) * (x1 - x0) - (B[0] - A[0]) * (x2 - x0)) / det;
      const m22 = ((C[1] - A[1]) * (x1 - x0) - (B[1] - A[1]) * (x2 - x0)) / det;
      g.setTransform(m11, m12, m21, m22, A[0] - m11 * x0 - m21 * y0, A[1] - m12 * x0 - m22 * y0);
      g.drawImage(img, 0, 0);
      g.restore();
    };
    tri(0, 1, 2, [0, 0], [w, 0], [0, h]);
    tri(1, 3, 2, [w, 0], [w, h], [0, h]);
  }
}
