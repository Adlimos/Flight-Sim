// Engine models: turbofan/turbojet (with afterburner) and piston/turboprop propellers.
import { clamp, approach } from './math.js';

export class Engine {
  constructor(def, index) {
    const e = def.engines;
    this.def = def; this.i = index; this.type = e.type;
    this.pos = e.pos[index];
    this.isJet = e.type === 'jet';
    this.maxThrust = e.thrust || 0; this.ab = e.afterburner || 0;
    this.power = e.power || 0; this.propDia = e.propDia || 0;
    this.idleN1 = e.idleN1 || 20; this.tsfc = e.tsfc || 1.6e-5; this.tsfcAB = e.tsfcAB || this.tsfc * 2.5;
    this.bypass = e.bypass || 'high';
    this.throttle = 0; this.reverse = false; this.revPos = 0;
    // state
    this.running = false; this.n2 = 0; this.n1 = 0; this.egt = 15; this.ff = 0; this.thrust = 0;
    this.pfrac = 0; this.rpm = 0; this.torque = 0; this.propAngle = 0; this.abOn = false;
    // start / systems interface (advanced A320 drives these, simple mode uses autoStart)
    this.master = false;      // fuel lever / mixture / condition lever
    this.starter = false;     // starter engaged (needs bleed for jets)
    this.ignition = false;
    this.phase = 'off';       // off | crank | lightoff | spoolup | running | spooldown
    this.failed = false;
  }
  setRunning(on) {
    this.running = on; this.master = on; this.ignition = false; this.starter = false;
    this.phase = on ? 'running' : 'off';
    if (this.isJet || this.type === 'turboprop') { this.n2 = on ? 58 + 0.1 : 0; this.n1 = on ? this.idleN1 : 0; }
    this.pfrac = on ? (this.def.engines.idle ?? (this.isJet ? 0.07 : 0.035)) : 0;
    this.egt = on ? 420 : 15;
  }
  autoStart() { this.master = true; this.ignition = true; this.starter = true; }

  step(dt, atm, mach, V, opts) {
    const { fuelOk = true, bleedOk = true } = opts;
    if (!fuelOk || this.failed) this.master = false;
    return this.isJet ? this.stepJet(dt, atm, mach, V, bleedOk) : this.stepProp(dt, atm, mach, V, bleedOk);
  }

  n1FromN2(n2) { const idle = this.idleN1; return n2 < 58 ? n2 * idle / 58 : idle + (n2 - 58) / 42 * (100 - idle); }

  stepJet(dt, atm, mach, V, bleedOk) {
    const thr = clamp(this.throttle, 0, 1);
    const windmill = Math.min(18, V * 0.07);
    // --- start / run logic
    if (this.phase === 'running') {
      if (!this.master) this.phase = 'spooldown';
    } else if (this.master || this.starter) {
      if (this.phase === 'off' || this.phase === 'spooldown') this.phase = this.starter ? 'crank' : this.phase;
    }
    let n2t;
    switch (this.phase) {
      case 'crank': {
        n2t = bleedOk && this.starter ? 26 : windmill;
        if (this.master && this.ignition && this.n2 >= 16) { this.phase = 'lightoff'; this.lightT = 0; }
        if (!this.starter && !this.master) this.phase = 'spooldown';
        this.n2 = approach(this.n2, n2t, 1.9, dt);
        this.egt = approach(this.egt, atm.T - 273.15 + 5, 20, dt);
        break;
      }
      case 'lightoff': {
        this.lightT += dt;
        this.n2 = approach(this.n2, 40, 0.9, dt);
        this.egt = approach(this.egt, 640, 55, dt);
        if (!this.master) this.phase = 'spooldown';
        if (this.n2 >= 38) this.phase = 'spoolup';
        break;
      }
      case 'spoolup': {
        this.n2 = approach(this.n2, 58.5, 1.4, dt);
        this.egt = approach(this.egt, 470, 25, dt);
        if (this.n2 >= 50) this.starter = false;
        if (this.n2 >= 58) { this.phase = 'running'; this.running = true; }
        if (!this.master) this.phase = 'spooldown';
        break;
      }
      case 'running': {
        // throttle commands N1; convert to N2 target. Afterburner above 0.92 throttle.
        const dryThr = this.ab ? Math.min(1, thr / 0.92) : thr;
        const n1t = this.idleN1 + (100 - this.idleN1) * (this.reverse ? Math.min(dryThr, 0.75) : dryThr);
        n2t = 58 + (n1t - this.idleN1) / (100 - this.idleN1) * 42;
        const tau = 1.0 + 3.0 * clamp((100 - this.n2) / 42, 0, 1) * (this.bypass === 'high' ? 1 : 0.5);
        this.n2 += (n2t - this.n2) * Math.min(1, dt / tau);
        this.abOn = this.ab > 0 && thr > 0.92 && this.n2 > 95;
        break;
      }
      default: { // off / spooldown
        this.running = false; this.abOn = false;
        this.n2 = approach(this.n2, windmill, Math.max(0.6, this.n2 * 0.09), dt);
        this.egt = approach(this.egt, atm.T - 273.15, 6, dt);
        if (this.n2 <= windmill + 0.1) this.phase = 'off';
      }
    }
    this.n1 = this.n1FromN2(this.n2);
    // --- thrust
    const burning = this.phase === 'running' || this.phase === 'spoolup';
    const f = burning ? Math.pow(this.n1 / 100, 2.3) : 0;
    let lapse;
    if (this.bypass === 'high') lapse = Math.pow(atm.sigma, 0.8) * (1 - 0.42 * mach + 0.14 * mach * mach);
    else if (this.bypass === 'low') lapse = Math.pow(atm.sigma, 0.75) * (1 + 0.22 * mach * mach);
    else lapse = Math.pow(atm.sigma, 0.7) * (1 + 0.18 * mach * mach);
    let T = this.maxThrust * f * lapse;
    let tsfc = this.tsfc * (1 + 0.25 * mach);
    if (this.abOn) {
      const k = clamp((thr - 0.92) / 0.08, 0, 1);
      T += (this.ab - this.maxThrust) * lapse * (0.35 + 0.65 * k);
      tsfc = this.tsfcAB;
    }
    this.revPos = approach(this.revPos, this.reverse ? 1 : 0, 0.6, dt);
    if (this.revPos > 0) T = T * (1 - this.revPos) - T * this.revPos * (this.bypass === 'high' ? 0.38 : 0.45);
    this.thrust = T;
    if (this.phase === 'running') {
      const egtT = 380 + 470 * Math.pow(this.n1 / 100, 2.2) + (atm.T - 288) * 0.8 + (this.abOn ? 80 : 0);
      this.egt = approach(this.egt, egtT, 40, dt);
    }
    this.ff = burning ? (Math.abs(T) * tsfc + this.maxThrust * 8e-7) : 0; // kg/s
    return T;
  }

  stepProp(dt, atm, mach, V, bleedOk) {
    const tp = this.type === 'turboprop';
    // idle power fraction (ground idle: fixed-pitch props barely pull, turboprops sit near flat pitch)
    const idle = this.def.engines.idle ?? 0.035;
    const thr = clamp(this.throttle, 0, 1);
    if (this.phase === 'running' && !this.master) this.phase = 'spooldown';
    if ((this.phase === 'off' || this.phase === 'spooldown') && this.starter) { this.phase = 'crank'; this.crankT = 0; }
    if (this.phase === 'crank') {
      this.crankT += dt;
      if (tp) this.n2 = approach(this.n2, 25, 3, dt); else this.rpm = approach(this.rpm, 250, 400, dt);
      if (this.master && this.crankT > (tp ? 6 : 1.4) && (tp ? this.ignition || true : true)) { this.phase = 'spoolup'; }
      if (!this.starter && !this.master) this.phase = 'spooldown';
    }
    if (this.phase === 'spoolup') {
      if (tp) { this.n2 = approach(this.n2, 62, 3.5, dt); if (this.n2 >= 61.5) { this.phase = 'running'; this.starter = false; } }
      else { this.phase = 'running'; this.starter = false; }
      this.egt = approach(this.egt, tp ? 700 : 600, tp ? 60 : 200, dt);
    }
    let pTarget = 0;
    if (this.phase === 'running') {
      this.running = true;
      pTarget = idle + (1 - idle) * (this.reverse ? Math.min(thr, 0.6) : thr);
      if (tp) this.n2 = approach(this.n2, 62 + 39 * thr, 12, dt);
    } else if (this.phase !== 'crank') {
      this.running = false;
      if (tp) this.n2 = approach(this.n2, 0, 2.5, dt);
      if (this.phase === 'spooldown' && this.pfrac < 0.01) this.phase = 'off';
    }
    const tau = tp ? 1.3 : 0.35;
    this.pfrac += (pTarget - this.pfrac) * Math.min(1, dt / tau);
    const avail = tp ? Math.min(1, 1.3 * Math.pow(atm.sigma, 0.85)) : Math.pow(atm.sigma, 1.1);
    const P = this.power * this.pfrac * avail;
    const A = Math.PI * (this.propDia / 2) ** 2;
    // static thrust from momentum theory with a figure of merit (~0.65 for a fixed-pitch climb
    // prop, ~0.8 for a constant-speed one), blending into propulsive efficiency x power / speed
    const Ts = (tp ? 0.79 : 0.67) * Math.pow(P, 2 / 3) * Math.pow(2 * atm.rho * A, 1 / 3);
    let T = P > 1 ? Math.pow(Math.pow(Math.max(Ts, 1), -1.5) + Math.pow(V / (0.82 * P), 1.5), -1 / 1.5) : 0;
    // compressibility of the prop tips past ~M0.6
    if (mach > 0.55) T *= Math.max(0.2, 1 - (mach - 0.55) * 2.2);
    // windmilling drag when unpowered
    if (this.phase !== 'running') T -= 0.5 * atm.rho * V * V * A * 0.03;
    this.revPos = approach(this.revPos, this.reverse && tp ? 1 : 0, 1.2, dt);
    if (this.revPos > 0) T = T * (1 - this.revPos) - Ts * 0.45 * this.revPos;
    this.thrust = T;
    // indications
    const rpmT = this.phase === 'running' ? (tp ? 1700 * (0.8 + 0.2 * thr) : 650 + 2050 * Math.sqrt(this.pfrac) + V * 3) : (this.phase === 'crank' ? 250 : V * 6);
    this.rpm = approach(this.rpm, Math.min(rpmT, tp ? 1700 : 2750), tp ? 300 : 1200, dt);
    this.torque = this.pfrac * avail * 100;
    if (this.phase === 'running') this.egt = approach(this.egt, (tp ? 420 : 640) + (tp ? 320 : 120) * this.pfrac, 40, dt);
    else if (this.phase !== 'spoolup') this.egt = approach(this.egt, atm.T - 273.15, 5, dt);
    this.n1 = tp ? this.n2 : this.rpm / 27.5;
    this.ff = this.phase === 'running' ? (P * (tp ? 1.0e-7 * 0.95 : 0.85e-7) + this.power * 2e-9) : 0;
    this.propAngle = (this.propAngle + this.rpm / 60 * 2 * Math.PI * dt * (tp ? 0.6 : 1)) % (Math.PI * 2);
    return T;
  }
}
