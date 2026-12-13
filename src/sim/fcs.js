// Flight control system: converts pilot inputs (or autopilot targets) into control-surface commands.
// Laws: 'direct' (conventional, optional auto-trim assist / yaw damper), 'airbus' (normal law with
// protections), 'fighter' (g-command / roll-rate command). Rate loops are gain-scheduled on dynamic
// pressure so the same gains work from a Cessna to an A380.
import { DEG, G0, KT, FT, clamp, wrapPi } from './math.js';

export class FCS {
  constructor(fm) {
    this.fm = fm; this.def = fm.def;
    this.law = fm.def.law;
    this.Ip = 0; this.Ir = 0;
    this.bankHold = 0; this.rollHeld = false;
    this.lawBlend = 0;   // 0 = ground/direct, 1 = flight law
    this.assist = false; // simple-mode auto-trim for conventional aircraft
    this.flareTheta = null;
    this.status = '';
  }

  // normalisers: angular acceleration per unit command
  pitchPower() { const f = this.fm, d = this.def; return Math.max(1e-3, f.qbar * d.S * d.c * d.aero.Cmp / d.inertia[1]); }
  rollPower() { const f = this.fm, d = this.def; return Math.max(1e-3, f.qbar * d.S * d.b * d.aero.Clc / d.inertia[0]); }

  // control feel of a conventional aircraft: stick force grows with dynamic pressure (aerodynamic
  // hinge moments or a q-feel unit), so the same push moves the surface less at high speed. Full
  // deflection is available up to about 1.3 VREF; above it the travel per unit input shrinks
  // with airspeed. Aerobatic types keep their light, direct controls.
  feel() {
    const d = this.def;
    if (d.category === 'Aerobatic' || d.law !== 'direct') return 1;
    const vFull = (d.speeds.vref || d.speeds.vs * 1.3) * 1.15 * KT;
    return Math.min(1, vFull / Math.max(this.fm.ias, 1));
  }

  // pitch-rate loop. returns elevator command
  pitchRate(qcmd, dt, trimMode) {
    const f = this.fm, P = this.pitchPower();
    const err = qcmd - f.w[1];
    const kp = 2.4, ki = 1.6;
    if (!isFinite(this.Ip)) this.Ip = 0;
    if (f.qbar > 100) this.Ip = clamp(this.Ip + ki * err * dt / P * Math.min(1, f.qbar / 2000 + 0.3), -1.2, 1.2);
    const ae = this.def.aero, Vq = Math.max(f.tas, 20);
    let u = this.Ip + kp * err / P - ae.Cmq * qcmd * this.def.c / (2 * Vq) / ae.Cmp;
    if (trimMode) {
      // bleed the integrator into the trim so disconnecting is seamless
      const d = this.def.aero, k = Math.min(1, dt * 0.5);
      const move = this.Ip * k;
      const nt = clamp(this.fm.trim + move * d.Cmp / d.Cmtrim, -1, 1);
      this.Ip -= (nt - this.fm.trim) * d.Cmtrim / d.Cmp;
      this.fm.trim = nt;
    }
    return clamp(u, -1, 1);
  }
  rollRate(pcmd, dt) {
    const f = this.fm, P = this.rollPower();
    const err = pcmd - f.w[0];
    if (!isFinite(this.Ir)) this.Ir = 0;
    if (f.qbar > 100) this.Ir = clamp(this.Ir + 0.5 * err * dt / P, -0.15, 0.15);
    const V = Math.max(f.tas, 20), ae = this.def.aero;
    const ff = -ae.Clp * pcmd * this.def.b / (2 * V) / ae.Clc;
    return clamp(this.Ir + ff + 2.2 * err / P, -1, 1);
  }
  yawDamper(pedal) {
    const f = this.fm, V = Math.max(f.tas, 30);
    const rTurn = G0 * Math.tan(clamp(f.roll, -1.2, 1.2)) / V * Math.cos(f.pitch);
    const k = this.def.L > 40 ? 1.2 : 0.9;
    return clamp(pedal + k * (f.beta * 4) - 1.5 * (f.w[2] - rTurn) * (this.def.b / V) * 4, -1, 1);
  }

  // flight-path-stabilised load-factor law (Airbus normal law / fighter)
  nzLaw(stick, dt, opts) {
    const f = this.fm, V = Math.max(f.tas, 40);
    const prot = this.def.fbwProt || {};
    const phi = f.roll, th = f.pitch;
    let nCmd;
    if (opts.fighter) nCmd = 1 + (stick > 0 ? stick * (prot.nzMax - 1) : stick * (1 - prot.nzMin));
    else {
      const comp = Math.cos(th) / Math.cos(clamp(phi, -33 * DEG, 33 * DEG));
      nCmd = comp + (stick > 0 ? stick * (prot.nzMax - 1) : stick * (1 - prot.nzMin));
    }
    let qcmd = (G0 / V) * (nCmd - Math.cos(th) * Math.cos(phi)) + 0.4 * (G0 / V) * (nCmd - f.nz);
    if (Math.cos(phi) < 0) qcmd = (G0 / V) * (nCmd) ; // inverted (fighter)
    // protections
    const aMax = (prot.alpha ? prot.alpha * DEG : (this.def.aero.alphaStall - 2) * DEG);
    const aProt = aMax - 3 * DEG;
    if (f.alpha > aProt) qcmd = Math.min(qcmd, -(f.alpha - aProt) * 1.5 + Math.max(0, stick) * (aMax - aProt) * 1.5);
    if (!opts.fighter) {
      if (th > (prot.pitchUp - 5) * DEG) qcmd = Math.min(qcmd, (prot.pitchUp * DEG - th) * 0.6);
      if (th < -(prot.pitchDn - 3) * DEG) qcmd = Math.max(qcmd, (-prot.pitchDn * DEG - th) * 0.6);
      const vmax = (this.def.speeds.vmo + 6) * KT;
      if (f.ias > vmax) qcmd = Math.max(qcmd, (f.ias - vmax) * 0.004);
    }
    return qcmd;
  }

  update(dt, inp, ap) {
    const f = this.fm, d = this.def;
    let up, ur, uy;
    const air = !f.onGround || f.groundTime < 0.3;
    // smooth transition between ground (direct) and flight law
    this.lawBlend = clamp(this.lawBlend + (air && f.ias > 50 * KT ? 1 : -1) * dt / (air ? 4 : 1.5), 0, 1);
    const apActive = ap && ap.engaged && ap.out;
    // the rudder travel limiter of larger aircraft works like the feel: less rudder at high speed
    const pedal = inp.yaw * (this.law === 'direct' ? this.feel() : 1);
    const V = Math.max(f.tas, 1);

    // ------------------------------------------------- pitch
    if (apActive && ap.out.qcmd !== undefined) {
      up = this.pitchRate(ap.out.qcmd, dt, this.law === 'direct');
      if (ap.out.direct !== undefined) up = ap.out.direct;
    } else if (this.law === 'airbus' || this.law === 'fighter') {
      let qcmd = this.nzLaw(inp.pitch, dt, { fighter: this.law === 'fighter' });
      // flare mode: attitude memorised at 50 ft, slowly lowered: the pilot must flare
      const ra = f.agl / FT;
      if (this.law === 'airbus' && ra < 50 && f.vs < 1 && f.gearPos > 0.9 && air) {
        if (this.flareTheta === null) this.flareTheta = f.pitch;
        this.flareTheta -= 2 * DEG / 8 * dt;
        qcmd = 1.2 * (this.flareTheta - f.pitch) + inp.pitch * 7 * DEG;
        this.status = 'FLARE';
      } else { if (ra > 60) this.flareTheta = null; this.status = 'NORMAL'; }
      const flight = this.pitchRate(qcmd, dt, false);
      const direct = clamp(inp.pitch * 0.85 + d.aero.Cmtrim * f.trim / d.aero.Cmp, -1, 1);
      if (this.lawBlend < 1) { this.Ip = this.Ip * this.lawBlend + (1 - this.lawBlend) * clamp(direct, -1, 1) * 0.0; }
      up = this.lawBlend * flight + (1 - this.lawBlend) * inp.pitch;
      if (!air) { this.Ip = 0; }
    } else {
      up = inp.pitch * this.feel();
      if (this.assist && air && Math.abs(inp.pitch) < 0.05 && f.ias > d.speeds.vs * KT * 0.9) {
        // auto-trim: drive the load factor towards the value that holds the flight path
        const want = Math.cos(f.pitch) / Math.cos(clamp(f.roll, -0.6, 0.6)) - f.nz;
        const ae = d.aero;
        const gain = f.qbar * d.S * ae.CLa * (ae.Cmtrim / Math.abs(ae.Cma)) / (f.mass * G0);
        f.trim = clamp(f.trim + (0.6 * want - 0.8 * f.w[1] * V / G0 * 0.2) / Math.max(gain, 0.05) * dt, -1, 1);
      }
    }

    // ------------------------------------------------- roll
    if (apActive && ap.out.phiCmd !== undefined) {
      const maxP = (d.L > 30 ? 4 : 7) * DEG;
      const pcmd = clamp(1.0 * (ap.out.phiCmd - f.roll), -maxP, maxP);
      ur = this.rollRate(pcmd, dt);
    } else if ((this.law === 'airbus' || this.law === 'fighter') && this.lawBlend > 0.5) {
      const prot = d.fbwProt;
      const maxRate = (this.law === 'fighter' ? 300 : 15) * DEG;
      let pcmd;
      if (this.law === 'fighter') pcmd = inp.roll * maxRate;
      else if (Math.abs(inp.roll) > 0.04) { pcmd = inp.roll * maxRate; this.rollHeld = false; }
      else {
        if (!this.rollHeld) { this.bankHold = f.roll; this.rollHeld = true; }
        if (Math.abs(this.bankHold) > 33 * DEG) this.bankHold = Math.sign(this.bankHold) * 33 * DEG;
        if (Math.abs(this.bankHold) < 0.5 * DEG) this.bankHold = 0;
        pcmd = 1.2 * wrapPi(this.bankHold - f.roll);
      }
      if (this.law !== 'fighter') {
        const lim = prot.bank * DEG;
        if (f.roll > lim - 5 * DEG) pcmd = Math.min(pcmd, (lim - f.roll) * 1.5);
        if (f.roll < -lim + 5 * DEG) pcmd = Math.max(pcmd, (-lim - f.roll) * 1.5);
      }
      ur = this.rollRate(pcmd, dt);
    } else {
      ur = inp.roll * (this.law === 'direct' ? this.feel() : 1); this.Ir = 0; this.rollHeld = false;
    }

    // ------------------------------------------------- yaw
    const fbw = this.law !== 'direct';
    if (air && f.ias > 60 * KT && (fbw || d.yawDamper || apActive)) uy = this.yawDamper(pedal);
    else uy = pedal;
    if (apActive && ap.out.rudder !== undefined) uy = ap.out.rudder;

    f.cmd.up = up; f.cmd.ur = ur; f.cmd.uy = uy;
  }
}
