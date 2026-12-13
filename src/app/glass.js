// Instrument panel for the cockpit view: PFD, navigation display and an engine / configuration
// display along the bottom of the screen, so the essentials stay readable while looking outside.
// The A320 in Advanced mode uses its own systems (EFIS switches, display power, E/WD); every
// other aircraft gets a generic set driven straight from the flight model.
import { drawPFD } from './pfd.js';
import { drawND, drawEWD, kit, C } from '../a320/displays.js';
import { clamp } from '../sim/math.js';

const RANGES = [5, 10, 20, 40, 80, 160, 320];
const MODES = ['ARC', 'NAV', 'PLAN'];

export class GlassPanel {
  constructor(root, sim, { db } = {}) {
    this.sim = sim; this.db = db;
    // switches for aircraft without A320 systems
    this.sw = { ndMode: 'ARC', ndRange: sim.spec.L > 25 ? 20 : 10, arpt: true, vord: true, ndb: false, cstr: true, wpt: true };
    this.el = document.createElement('div');
    this.el.className = 'glass'; this.el.hidden = true;
    this.el.innerHTML = `
      <div class="glass-du" data-du="pfd"><canvas></canvas></div>
      <div class="glass-du" data-du="nd"><canvas></canvas>
        <div class="glass-nd-ctl">
          <button data-nd="mode" title="Navigation display mode">ARC</button>
          <button data-nd="-" aria-label="Zoom the navigation display in">−</button><output></output><button data-nd="+" aria-label="Zoom the navigation display out">+</button>
        </div>
      </div>
      <div class="glass-du" data-du="eng"><canvas></canvas></div>`;
    root.appendChild(this.el);
    this.cv = {};
    for (const d of this.el.querySelectorAll('[data-du]')) { const c = d.querySelector('canvas'); this.cv[d.dataset.du] = { c, g: c.getContext('2d') }; }
    this.el.addEventListener('click', e => {
      const b = e.target.closest('[data-nd]'); if (!b) return;
      const sw = this.efis;
      if (b.dataset.nd === 'mode') sw.ndMode = MODES[(MODES.indexOf(sw.ndMode) + 1) % MODES.length] || 'ARC';
      else { const i = RANGES.indexOf(sw.ndRange); sw.ndRange = RANGES[clamp((i < 0 ? 2 : i) + (b.dataset.nd === '+' ? 1 : -1), 0, RANGES.length - 1)]; }
      this.drawT = 0; this.labels();
    });
    this.drawT = 0;
    this.labels();
  }
  get adv() { return !!this.sim.sys; }
  get efis() { return this.adv ? this.sim.sys.sw : this.sw; }
  labels() {
    const sw = this.efis;
    this.el.querySelector('[data-nd="mode"]').textContent = sw.ndMode === 'ARC' ? 'ARC' : sw.ndMode === 'PLAN' ? 'PLAN' : 'ROSE ' + sw.ndMode;
    this.el.querySelector('.glass-nd-ctl output').textContent = sw.ndRange + ' nm';
  }
  setVisible(v) { if (this.el.hidden === !v) return; this.el.hidden = !v; this.drawT = 0; document.body.classList.toggle('glass-on', v); }
  destroy() { this.el.remove(); document.body.classList.remove('glass-on'); }
  update(dt) {
    if (this.el.hidden) return;
    this.drawT -= dt;
    if (this.drawT > 0) return;
    this.drawT = 1 / 30;
    const sim = this.sim, sys = sim.sys, dpr = Math.min(2, devicePixelRatio || 1);
    if (this.adv && this.lastLbl !== sys.sw.ndMode + sys.sw.ndRange) { this.lastLbl = sys.sw.ndMode + sys.sw.ndRange; this.labels(); }
    for (const k in this.cv) {
      const { c, g } = this.cv[k];
      const r = c.getBoundingClientRect(), W = Math.round(r.width * dpr), H = Math.round(r.height * dpr);
      if (!W || !H) continue;
      if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
      g.setTransform(1, 0, 0, 1, 0, 0);
      if (this.adv && !sys.displays) { g.fillStyle = '#05080b'; g.fillRect(0, 0, W, H); continue; }
      if (k === 'pfd') {
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawPFD(g, r.width, r.height, sim, this.adv ? { ls: sys.sw.ls, fpv: sys.sw.trkFpa } : {});
      } else if (k === 'nd') drawND(g, W, H, sim, this.adv ? sys : { aligned: true, sw: this.sw }, this.db);
      else if (k === 'eng') this.adv ? drawEWD(g, W, H, sim, sys) : drawEngines(g, W, H, sim);
    }
  }
}

// Generic engine and configuration display (1000 x 1000 box): one gauge per engine (N1 for jets,
// torque for turboprops, RPM for pistons), EGT and fuel flow, then fuel, flaps, gear and brakes.
export function drawEngines(g, W, H, sim) {
  const k = kit(g, W, H), fm = sim.fm, s = sim.spec, E = fm.engines;
  const n = E.length, cols = Math.min(n, 4), r = Math.min(150, 380 / cols);
  const xs = E.map((_, i) => 1000 * (i + 0.5) / cols);
  const kind = E[0]?.isJet ? 'N1' : E[0]?.type === 'turboprop' ? 'TRQ' : 'RPM';
  E.forEach((e, i) => {
    const x = xs[i], y = 70 + r * 1.05;
    let val, max, txt;
    if (e.isJet) { val = e.n1; max = 110; txt = e.n1.toFixed(1); }
    else if (e.type === 'turboprop') { val = e.pfrac * 100; max = 110; txt = String(Math.round(val)); }
    else { val = e.rpm; max = 2900; txt = String(Math.round(e.rpm / 10) * 10); }
    const col = e.failed ? C.a : e.running ? C.g : C.grey;
    k.arcGauge(x, y, r, e.running || val > 1 ? val : null, max, { amber: kind === 'RPM' ? 2700 / 2900 : 0.93, red: kind === 'RPM' ? 0.97 : 0.97, txt: e.running || val > 1 ? txt : 'XX', col });
    // thrust lever position
    const a = Math.PI * 0.75 + Math.PI * 1.25 * clamp(e.throttle, 0, 1) * (kind === 'RPM' ? 2700 / 2900 : 100 / 110);
    g.fillStyle = C.c; g.beginPath(); g.arc(x + Math.cos(a) * (r + 12), y + Math.sin(a) * (r + 12), 9, 0, 7); g.fill();
    if (e.abOn) k.t('A/B', x, y - r * 0.4, C.m, 40, 'center', 700);
    if (e.revPos > 0.1) k.t('REV', x, y - r * 0.4, C.g, 40, 'center', 700);
    if (!e.running && e.phase && e.phase !== 'off') k.t(String(e.phase).toUpperCase(), x, y - r * 0.4, C.w, 28, 'center', 600);
    const y2 = y + r * 0.85 + 50;
    if (e.isJet || e.type === 'turboprop') { k.t(String(Math.round(e.egt)), x + 20, y2, e.egt > 900 ? C.a : C.g, 50, 'right', 600); k.t('°C', x + 26, y2, C.c, 34); }
    k.t(String(Math.round(e.ff * 3600)), x + 20, y2 + 56, C.g, 50, 'right', 600); k.t('KG/H', x + 26, y2 + 56, C.c, 32);
  });
  k.t(kind, 500, 40, C.w, 40, 'center', 600);
  const yRow = 70 + r * 2.05 + 120;
  k.l([[30, yRow + 6], [970, yRow + 6]], C.grey, 2);
  // left column: fuel, thrust lever, trim
  const y0 = yRow + 60;
  k.t('FOB', 40, y0, C.w, 40); k.t(String(Math.round(fm.fuel / 10) * 10), 300, y0, fm.fuel < s.mass.fuelMax * 0.08 ? C.a : C.g, 54, 'right', 600); k.t('KG', 310, y0, C.c, 34);
  k.t('THR', 40, y0 + 62, C.w, 40); k.t(String(Math.round(sim.throttle * 100)), 300, y0 + 62, C.g, 54, 'right', 600); k.t('%', 310, y0 + 62, C.c, 34);
  k.t('TRIM', 40, y0 + 124, C.w, 40); k.t((fm.trim * 100 >= 0 ? 'UP ' : 'DN ') + Math.abs(fm.trim * 100).toFixed(0), 300, y0 + 124, C.g, 50, 'right', 600);
  // flaps: lever detents on a track, actual position as a green bar
  const fx = 400, fw = 340, fl = s.flaps, nF = fl.length;
  if (nF > 1) {
    k.t('FLAPS', fx, y0 - 4, C.w, 40);
    const ty = y0 + 50;
    k.l([[fx, ty], [fx + fw, ty]], C.w, 3);
    fl.forEach((f, i) => { const x = fx + fw * i / (nF - 1); k.l([[x, ty - 12], [x, ty + 12]], C.w, 3); });
    const p = fx + fw * clamp(fm.flapPos / (nF - 1), 0, 1);
    g.fillStyle = C.g; g.fillRect(fx, ty - 7, p - fx, 14);
    k.t(fl[fm.flapsLever]?.l || '', fx + fw / 2, ty + 48, Math.abs(fm.flapPos - fm.flapsLever) > 0.02 ? C.c : C.g, 52, 'center', 700);
  }
  // gear: one box per leg group, green when down and locked, red in transit
  const gx = 800, gy = y0 + 4;
  k.t('GEAR', gx + 70, y0 - 4, C.w, 40, 'center');
  if (!s.gear.retract) k.t('FIXED', gx + 70, gy + 60, C.g, 44, 'center', 600);
  else {
    const down = fm.gearPos > 0.99, up = fm.gearPos < 0.01;
    for (const [dx, dy] of [[0, 70], [70, 40], [140, 70]]) {
      if (up) continue;
      const x = gx + dx - 26, y = gy + dy - 10;
      k.box(x, y, 52, 44, down ? C.g : C.r, 4);
      g.fillStyle = down ? C.g : C.r; g.beginPath(); g.moveTo(x + 12, y + 12); g.lineTo(x + 40, y + 12); g.lineTo(x + 26, y + 34); g.closePath(); g.fill();
    }
    if (up) k.t('UP', gx + 70, gy + 60, C.w, 44, 'center', 600);
  }
  // memo line: brakes, spoilers, autobrake
  const memo = [];
  if (fm.parkingBrake) memo.push(['PARK BRK', C.a]);
  else if (fm.brakeL > 0.05) memo.push(['BRAKES', C.g]);
  if (fm.spoilerPos > 0.05) memo.push([`SPD BRK ${Math.round(fm.spoilerPos * 100)}%`, fm.onGround ? C.g : C.a]);
  else if (fm.spoilerArmed) memo.push(['GND SPLRS ARMED', C.g]);
  if (fm.autobrake) memo.push(['AUTO BRK ' + ['', 'LO', 'MED', 'MAX'][fm.autobrake], C.g]);
  if (sim.tug) memo.push(['PUSHBACK', C.c]);
  // warnings first so the four memo slots never hide them
  if (sim.overspeed) memo.unshift(['OVERSPEED', C.r]);
  if (fm.stallWarn) memo.unshift(['STALL', C.r]);
  memo.slice(0, 4).forEach(([t, c], i) => k.t(t, 40 + (i % 2) * 480, 890 + Math.floor(i / 2) * 56, c, 46, 'left', 600));
}
