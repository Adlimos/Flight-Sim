// Six-degree-of-freedom rigid-body flight model.
// Position is geodetic (lat/lon radians, alt metres above ellipsoid), velocity is local NED,
// attitude is a body->NED quaternion, angular rates are body axes.
import { DEG, G0, KT, FT, R_EARTH, clamp, lerp, approach, add, sub, scale, cross, dot, len, norm, qrot, qrotInv, qIntegrate, qFromEuler, qToEuler, smoothstep } from './math.js';
import { atmosphere, casFromTas } from './atmosphere.js';
import { Engine } from './engines.js';

// rolling and yawing moment per unit dynamic pressure of the rigging that trims out propeller torque
// and p-factor of a single at cruise (75 % power at the cruise altitude and speed)
function propRigging(d) {
  const sp = d.speeds, atm = atmosphere((sp.cruiseAlt || 5000) * FT, 0, 101325);
  const V = (sp.cruise || 100) * KT, q = 0.5 * atm.rho * V * V, pf = 0.75;
  const P = d.engines.power * pf * Math.pow(atm.sigma, 1.1);
  const rpm = 650 + 2050 * Math.sqrt(pf) + V * 3;
  const torque = d.engines.power * pf / (Math.min(rpm, 2750) * 0.1047) * 0.5;
  const T = 0.82 * P / V;
  return [torque / q, 0.04 * T * d.b * 0.5 / q];
}

export class FlightModel {
  constructor(def) {
    this.def = def;
    this.engines = def.engines.pos.map((_, i) => new Engine(def, i));
    this.lat = 0; this.lon = 0; this.alt = 0;
    this.vel = [0, 0, 0]; this.q = [1, 0, 0, 0]; this.w = [0, 0, 0];
    this.fuel = def.mass.fuel; this.payload = def.mass.payload;
    // pilot / system commands
    this.cmd = { up: 0, ur: 0, uy: 0 };          // control-surface commands from the FCS, -1..1
    this.trim = 0;                                // pitch trim -1..1
    this.flapsLever = 0; this.flapPos = 0;
    this.gearLever = 1; this.gearPos = 1;
    this.spoilerLever = 0; this.spoilerArmed = false; this.spoilerPos = 0;
    this.brakeL = 0; this.brakeR = 0; this.parkingBrake = false;
    this.autobrake = 0; // 0 off, 1 LO, 2 MED, 3 MAX
    this.tiller = 0;
    this.surf = { up: 0, ur: 0, uy: 0 };
    this.crashed = null; this.events = [];
    this.onGround = false; this.wow = []; this.airTime = 0; this.groundTime = 0;
    this.nz = 1; this.qbar = 0; this.vs = 0; this.alpha = 0; this.beta = 0; this.tas = 0; this.ias = 0; this.mach = 0; this.gs = 0;
    this.agl = 0; this.groundH = 0; this.groundSlope = [0, 0];
    this.tailStrike = false; this.stallWarn = false;
    this.gearCompress = def.gear.legs.map(() => 0);
    this.forces = {};
  }
  get mass() { return this.def.mass.empty + this.payload + this.fuel; }

  // place the aircraft. heading/pitch/roll in radians. onGround -> settle gear.
  place({ lat, lon, alt, heading, pitch = 0, roll = 0, speed = 0, groundH = 0 }) {
    this.lat = lat; this.lon = lon; this.q = qFromEuler(heading, pitch, roll);
    this.w = [0, 0, 0]; this.crashed = null; this.events = [];
    const fwd = qrot(this.q, [1, 0, 0]);
    this.vel = scale(fwd, speed);
    if (alt === undefined) {
      // on ground: find the altitude where gear is at static compression
      const att = this.groundAttitude();
      this.q = qFromEuler(heading, att.pitch, 0);
      this.alt = groundH + att.d;
      this.gearPos = 1; this.gearLever = 1;
    } else this.alt = alt;
    this.groundH = groundH;
    const e = qToEuler(this.q); this.heading = e.psi; this.pitch = e.theta; this.roll = e.phi;
    this.vs = -this.vel[2]; this.gs = Math.hypot(this.vel[0], this.vel[1]); this.tas = speed;
    this.agl = this.alt - groundH - this.aglRef(); this.onGround = alt === undefined; this.wow = this.def.gear.legs.map(() => this.onGround);
  }

  step(dt, env) {
    const d = this.def, ae = d.aero;
    if (this.crashed) return;
    const atm = atmosphere(this.alt, env.isaDev || 0, env.qnh || 101325);
    this.atm = atm;
    const m = this.mass, I = d.inertia;
    const q = this.q, w = this.w;
    const wind = env.wind || [0, 0, 0];
    const vAir = sub(this.vel, wind);
    const vb = qrotInv(q, vAir);
    const V = len(vb);
    const u = vb[0], v = vb[1], ww = vb[2];
    const alpha = Math.atan2(ww, Math.max(Math.abs(u), 0.01) * Math.sign(u || 1));
    const beta = V > 0.5 ? Math.asin(clamp(v / V, -1, 1)) : 0;
    const qbar = 0.5 * atm.rho * V * V;
    // dynamic pressure the tail and control surfaces see: only flow along the body counts, so a
    // crosswind on a parked aircraft does not make the elevator or ailerons work
    const qAx = 0.5 * atm.rho * Math.max(0, u) * Math.abs(u);
    // pitch-plane dynamic pressure for the angle-of-attack moments
    const qXZ = 0.5 * atm.rho * (u * u + ww * ww);
    const betaE = Math.sin(beta) * Math.cos(beta); // sideslip terms: linear when small, zero side-on
    const mach = V / atm.a;
    this.alpha = alpha; this.beta = beta; this.tas = V; this.mach = mach; this.qbar = qbar;
    // a pitot reads the full airspeed up to large angles off the nose, fading out as the flow turns
    // side-on (a parked aircraft in a crosswind reads ~0, without jumping as u changes sign)
    this.ias = casFromTas(u > 0 ? V * Math.min(1, 2 * u / Math.max(V, 0.01)) : 0, atm);

    // --- actuators
    const tauS = 0.07;
    for (const k of ['up', 'ur', 'uy']) this.surf[k] += (clamp(this.cmd[k], -1, 1) - this.surf[k]) * Math.min(1, dt / tauS);
    const nFlaps = d.flaps.length - 1;
    this.flapsLever = clamp(Math.round(this.flapsLever), 0, nFlaps);
    this.flapPos = approach(this.flapPos, this.flapsLever, d.L > 20 ? 0.18 : 0.33, dt);
    if (d.gear.retract) {
      const target = this.gearLever ? 1 : 0;
      if (this.onGround && !target) { /* squat switch: no retraction on ground */ } else this.gearPos = approach(this.gearPos, target, 1 / 7, dt);
    }
    // ground spoilers: armed + on ground + thrust idle -> full; or manual lever
    const allIdle = this.engines.every(e => e.throttle < 0.08 || e.reverse);
    const groundSpl = this.spoilerArmed && this.groundTime > 0.3 && allIdle && this.ias > 40 * KT;
    const splTarget = groundSpl ? 1 : this.spoilerLever;
    this.spoilerPos = approach(this.spoilerPos, splTarget, 1.5, dt);

    // flap interpolation
    const fi = Math.floor(this.flapPos), fFrac = this.flapPos - fi;
    const fa = d.flaps[fi], fb = d.flaps[Math.min(nFlaps, fi + 1)];
    const dCLf = lerp(fa.dCL, fb.dCL, fFrac), dCDf = lerp(fa.dCD, fb.dCD, fFrac), dCmf = lerp(fa.dCm, fb.dCm, fFrac);
    const flapFrac = nFlaps ? this.flapPos / nFlaps : 0;

    // --- aerodynamic coefficients
    const aStall = (ae.alphaStall - 1.2 * flapFrac) * DEG;
    const aNeg = -(ae.alphaStall * 0.75) * DEG;
    let CLa = ae.CLa;
    if (mach > 1.15) CLa = Math.min(CLa, 4 / Math.sqrt(mach * mach - 1));
    else if (mach > 0.3 && mach < 0.95) CLa = CLa / Math.pow(1 - Math.min(0.9, mach * mach), 0.25) * Math.pow(1 - 0.09, 0.25);
    const CLlin = ae.CL0 + CLa * alpha + dCLf;
    // stall blend to flat plate
    const sigUp = 1 / (1 + Math.exp(-(alpha - aStall - 0.012) / 0.014));
    const sigDn = 1 / (1 + Math.exp((alpha - aNeg + 0.012) / 0.014));
    const sig = Math.max(sigUp, sigDn);
    const CLfp = 2 * Math.sin(alpha) * Math.cos(alpha) * 0.95;
    let CL = (1 - sig) * CLlin + sig * CLfp;
    CL += ae.CLspl * this.spoilerPos * (1 - sig);
    // ground effect
    const hAGL = Math.max(0.1, this.agl);
    const r16 = 16 * hAGL / d.b;
    const ge = (r16 * r16) / (1 + r16 * r16);
    CL *= 1 + 0.08 * (1 - ge);
    const CLind = (1 - sig) * CLlin;
    let CD = ae.CD0 + dCDf + ae.CDgear * this.gearPos + ae.CDspl * this.spoilerPos + ae.K * CLind * CLind * ge + 0.25 * beta * beta;
    // compressibility / wave drag
    if (mach > ae.mcrit) {
      if (ae.wavePeak > 0) {
        const t = smoothstep(ae.mcrit, 1.1, mach);
        CD += mach < 1.1 ? ae.wavePeak * t : ae.wavePeak * Math.max(0.5, 1.1 / mach);
      } else CD += 20 * Math.pow(mach - ae.mcrit, 4) + (mach > 1 ? 0.06 : 0);
    }
    CD = (1 - sig) * CD + sig * (ae.CD0 + 1.4 * Math.sin(alpha) ** 2 + ae.K * CLind * CLind);
    const CY = ae.CYb * betaE;

    // rates nondimensional
    const Vn = Math.max(V, 5);
    const ph = w[0] * d.b / (2 * Vn), qh = w[1] * d.c / (2 * Vn), rh = w[2] * d.b / (2 * Vn);
    // propwash over the tail for prop aircraft at low speed
    let thrustTot = 0;
    for (const e of this.engines) thrustTot += Math.max(0, e.thrust);
    // control surfaces: axial dynamic pressure, plus the propeller slipstream over the tail of
    // single-engine propeller aircraft (rudder authority while taxiing)
    let qTail = qAx, qFin = qAx;
    if (!this.engines[0].isJet && this.engines.length === 1) {
      const A = Math.PI * (d.engines.propDia / 2) ** 2;
      // the fully developed slipstream adds T/A of dynamic pressure. It swirls and covers only the
      // inboard part of the tailplane (not enough to lift the nose of a stationary aircraft at full
      // power), but the fin sits right behind the hub: rudder authority while taxiing
      qTail = qAx + 0.15 * thrustTot / A;
      qFin = qAx + 0.4 * thrustTot / A;
    }
    const stallCtl = 1 - 0.4 * sig;
    // ground effect: less downwash at the tail gives a nose-down moment close to the ground
    const geCm = d.tailless ? 0 : -0.05 * (1 - ge) * clamp(CL, 0, 2);
    const Cm = ae.Cm0 + ae.Cma * clamp(alpha, -0.5, 0.5) + ae.Cmq * qh + dCmf + ae.Cmtrim * this.trim
      - 0.25 * sig * Math.sign(alpha) + geCm;
    // wing drop at stall: sign follows sideslip / roll rate
    const wingDrop = sig * 0.05 * clamp(beta * 20 + w[0] * 2, -1, 1);
    const Cl = ae.Clb * betaE + ae.Clp * ph + ae.Clr * rh + wingDrop;
    const Cn = ae.Cnb * betaE + ae.Cnr * rh + ae.Cnp * ph;

    let F = [0, 0, 0], M = [0, 0, 0];
    if (V > 0.3) {
      const vhat = scale(vb, 1 / V);
      const lc = cross([0, 1, 0], vb), ldir = len(lc) > 1e-6 ? norm(lc) : [0, 0, -1];
      // lift and the angle-of-attack part of the drag come from the flow in the pitch plane: a
      // crossflow over a parked aircraft makes neither (alpha is meaningless side-on)
      const CDbase = ae.CD0 + dCDf + ae.CDgear * this.gearPos + ae.CDspl * this.spoilerPos;
      const drag = (CDbase * qbar + (CD - CDbase) * qXZ) * d.S;
      const Fa = add(add(scale(ldir, CL * qXZ * d.S), scale(vhat, -drag)), [0, CY * qbar * d.S, 0]);
      F = add(F, Fa);
      M = add(M, [qbar * d.S * d.b * Cl, qXZ * d.S * d.c * Cm, qbar * d.S * d.b * Cn]);
    }
    // control surfaces
    F = add(F, [0, ae.CYc * this.surf.uy * qFin * d.S, 0]);
    M = add(M, [qAx * d.S * d.b * (ae.Clc * this.surf.ur * stallCtl), qTail * d.S * d.c * ae.Cmp * this.surf.up, d.S * d.b * (qFin * ae.Cnc * this.surf.uy + qAx * ae.Cnda * this.surf.ur)]);
    this.CL = CL; this.CD = CD; this.stallSig = sig;
    const CLstall = ae.CL0 + CLa * aStall + dCLf;
    this.stallWarn = alpha > aStall - ae.stallWarn * CLstall / CLa - 0.018 && !this.onGround && this.agl > 3;

    // --- engines
    const fuelOk = this.fuel > 0.1;
    let ff = 0;
    this.engines.forEach((e, ei) => {
      const T = e.step(dt, atm, mach, Math.max(0, u), { fuelOk: fuelOk && !(env.fuelCut && env.fuelCut[ei]), bleedOk: env.bleedFor ? env.bleedFor(ei) : env.bleedOk !== false });
      const fT = [T, 0, 0];
      F = add(F, fT);
      M = add(M, cross(e.pos, fT));
      ff += e.ff;
      if (e.type !== 'jet' && this.engines.length === 1 && e.running) {
        // torque + p-factor: left-turning tendencies, less the fixed trim rigging (fin offset, aileron
        // tab) that cancels them at cruise power, so they show at full power and low speed only
        const rig = this.propRig || (this.propRig = propRigging(d));
        M = add(M, [-e.power * e.pfrac / Math.max(e.rpm * 0.1047, 50) * 0.5 + rig[0] * qAx, 0,
          -0.04 * T * d.b * 0.5 * (1 + clamp(alpha * 5, 0, 1)) + rig[1] * qAx]);
      }
    });
    this.fuel = Math.max(0, this.fuel - ff * dt * (env.fuelFactor ?? 1));
    this.fuelFlow = ff;

    // --- gravity (world)
    let Fw = [0, 0, m * G0];
    // body forces -> world
    Fw = add(Fw, qrot(q, F));
    let Mb = M;

    // --- landing gear & ground contact
    const g = env.ground || { h: 0, gN: 0, gE: 0, mu: 1, rough: 0 };
    this.groundH = g.h;
    const gh = (n, e) => g.h + g.gN * n + g.gE * e;
    let contact = 0;
    const touched = [];
    const fwdW = qrot(q, [1, 0, 0]);
    const mu = g.mu ?? 1;
    const legs = d.gear.legs;
    this.wow = [];
    let maxPen = 0, vdTouch = 0;
    for (let i = 0; i < legs.length; i++) {
      const L = legs[i];
      const ext = d.gear.retract && !L.aux ? this.gearPos : 1;
      if (ext < 0.98) { this.gearCompress[i] = 0; this.wow[i] = false; continue; }
      const rb = [L.x, L.y, L.z0];
      const rw = qrot(q, rb);
      const hw = this.alt - rw[2] - gh(rw[0], rw[1]);
      if (hw >= 0) { this.gearCompress[i] = 0; this.wow[i] = false; if (this.anchors) this.anchors[i] = null; continue; }
      const pen = -hw;
      const vw = add(this.vel, qrot(q, cross(w, rb)));
      let N = L.k * Math.min(pen, L.stroke) + L.c * vw[2];
      if (pen > L.stroke) N += L.k * 25 * (pen - L.stroke) + L.c * 3 * vw[2];
      N = Math.max(0, N);
      this.gearCompress[i] = Math.min(1, pen / L.stroke);
      this.wow[i] = true; contact++;
      if (pen > maxPen) maxPen = pen;
      vdTouch = Math.max(vdTouch, vw[2]);
      if (pen > L.stroke * 1.15 && vw[2] > 2.5) { this.crash('Landing gear collapsed (hard landing)'); return; }
      // wheel heading
      let steer = 0;
      if (L.steer) steer = clamp(this.tiller, -1, 1) * (L.steerMax || 60) * DEG * (L.x < 0 ? -1 : 1);
      const fb = [Math.cos(steer), Math.sin(steer), 0];
      let fwh = qrot(q, fb); fwh = norm([fwh[0], fwh[1], 0]);
      const rt = [-fwh[1], fwh[0], 0];
      const vLong = vw[0] * fwh[0] + vw[1] * fwh[1];
      const vLat = vw[0] * rt[0] + vw[1] * rt[1];
      let brake = 0;
      if (L.brake) brake = this.parkingBrake ? 1 : (L.brake === 'L' ? this.brakeL : this.brakeR);
      const muRoll = g.grass ? 0.05 : 0.015;
      const muBrake = 0.55 * mu;
      let Flong, Flat;
      // A stopped tyre holds its place (static friction): sideways always, fore-aft only when
      // braked. It is pinned to an anchor by a stiff, damped spring until the force needed
      // exceeds what the tyre (or brake) can hold, then it slides. Unbraked, the anchor rides
      // along with the wheel so it can still roll.
      this.anchors ??= [];
      const cl = Math.cos(this.lat), pN = rw[0], pE = rw[1];
      const braked = brake > 0.3;
      const hold = brake * muBrake * N, latHold = 0.85 * mu * N * (L.aux ? 0.2 : 1);
      let A = this.anchors[i];
      if (!A && Math.abs(vLong) < 0.05 && Math.abs(vLat) < 0.05) A = this.anchors[i] = [this.lat, this.lon, pN, pE];
      if (A && !braked && Math.abs(vLong) > 0.3) A = this.anchors[i] = null;
      if (A) {
        const dN = (this.lat - A[0]) * R_EARTH + pN - A[2], dE = (this.lon - A[1]) * R_EARTH * cl + pE - A[3];
        let dLong = dN * fwh[0] + dE * fwh[1];
        const dLat = dN * rt[0] + dE * rt[1];
        const mw = m / Math.max(1, legs.length - 1), wn = 12; // ~2 Hz, well damped
        const kS = mw * wn * wn, cS = 2 * 0.8 * mw * wn;
        if (!braked) { A[2] += dLong * fwh[0]; A[3] += dLong * fwh[1]; dLong = 0; }
        Flong = braked ? -(kS * dLong + cS * vLong) : -muRoll * N * clamp(vLong / 0.1, -1, 1) - hold * clamp(vLong / 0.15, -1, 1);
        Flat = -(kS * dLat + cS * vLat) * (L.aux ? 0.2 : 1);
        if ((braked && Math.abs(Flong) > hold) || Math.abs(Flat) > latHold) {
          this.anchors[i] = null;
          if (braked && Math.abs(Flong) > hold) Flong = -hold * Math.sign(vLong || dLong);
          if (Math.abs(Flat) > latHold) Flat = -latHold * Math.sign(vLat || dLat);
        }
      } else {
        Flong = -muRoll * N * clamp(vLong / 0.1, -1, 1) - hold * clamp(vLong / 0.15, -1, 1);
        Flat = -0.85 * mu * N * clamp(vLat / Math.min(0.5, 0.05 + 0.1 * Math.abs(vLong)), -1, 1);
        if (L.aux) Flat *= 0.2;
      }
      const Fmax = 0.9 * mu * N;
      const Fh = Math.hypot(Flong, Flat);
      if (Fh > Fmax) { Flong *= Fmax / Fh; Flat *= Fmax / Fh; }
      const Fg = [fwh[0] * Flong + rt[0] * Flat, fwh[1] * Flong + rt[1] * Flat, -N];
      Fw = add(Fw, Fg);
      Mb = add(Mb, qrotInv(q, cross(rw, Fg)));
      touched.push(i);
    }
    // non-gear body points (tail, wingtips, engines, belly)
    for (const pt of this.contactPoints()) {
      const rw = qrot(q, [pt[0], pt[1], pt[2]]);
      const hw = this.alt - rw[2] - gh(rw[0], rw[1]);
      if (hw >= 0) continue;
      const vw = add(this.vel, qrot(q, cross(w, [pt[0], pt[1], pt[2]])));
      const speedH = Math.hypot(vw[0], vw[1]);
      const kind = pt[3];
      if (kind === 'tail' && vw[2] < 3.5 && -hw < 1.0) {
        if (!this.tailStrike) this.event('tailstrike');
        this.tailStrike = true;
      } else if (kind === 'belly' && vw[2] < 3 && speedH < 90) {
        if (!this.bellyWarned) { this.bellyWarned = true; this.crash('Gear-up landing'); return; }
      } else if (kind === 'prop' && speedH < 2) {
        // nose-over at rest is fine-ish
      } else if ((kind === 'engine' || kind === 'wing') && speedH < 3 && vw[2] < 1 && -hw < 0.6) {
        // a scrape while (nearly) stopped, e.g. settling on uneven ground: hold it up, no crash
      } else {
        this.crash(kind === 'wing' ? 'Wingtip struck the ground' : kind === 'engine' ? 'Engine pod struck the ground' : kind === 'prop' ? 'Propeller strike' : kind === 'tail' ? 'Severe tail strike' : 'Impact with terrain');
        return;
      }
      const N = Math.max(0, 8 * m * G0 * -hw + 2 * Math.sqrt(m * m * G0) * vw[2]);
      const Fg = [-0.5 * N * clamp(vw[0] / 0.5, -1, 1), -0.5 * N * clamp(vw[1] / 0.5, -1, 1), -N];
      Fw = add(Fw, Fg);
      Mb = add(Mb, qrotInv(q, cross(rw, Fg)));
      contact++;
    }
    const wasGround = this.onGround;
    this.onGround = contact > 0;
    if (this.onGround) { this.groundTime += dt; if (!wasGround) { this.touchdown(vdTouch); } }
    else { this.groundTime = 0; this.airTime += dt; this.tailStrike = false; }
    if (!this.onGround && this.airTime > 0.5) this.wasAirborne = true;

    // autobrake: target deceleration
    if (this.autobrake && this.onGround && this.groundTime > 1 && this.spoilerPos > 0.5 && this.gs > 15) {
      const target = [0, 1.7, 3.0, 6.0][this.autobrake];
      const decel = -dot(this.lastAccel || [0, 0, 0], norm([this.vel[0], this.vel[1], 0]));
      this.abI = clamp((this.abI || 0) + (target - decel) * 0.4 * dt, 0, 1);
      this.brakeL = this.brakeR = clamp(this.abI + 0.15 * (target - decel), 0, 1);
    }

    // --- integrate translation
    const acc = scale(Fw, 1 / m);
    this.lastAccel = acc;
    this.vel = add(this.vel, scale(acc, dt));
    const Rn = R_EARTH + this.alt;
    this.lat += this.vel[0] / Rn * dt;
    this.lon += this.vel[1] / (Rn * Math.cos(this.lat)) * dt;
    this.alt -= this.vel[2] * dt;
    // specific force along body z -> load factor
    const sf = qrotInv(q, add(acc, [0, 0, -G0]));
    this.nz = -sf[2] / G0; this.ny = sf[1] / G0;
    // --- rotation (Euler's equations, principal axes)
    const Iw = [I[0] * w[0], I[1] * w[1], I[2] * w[2]];
    const wxIw = cross(w, Iw);
    const dw = [(Mb[0] - wxIw[0]) / I[0], (Mb[1] - wxIw[1]) / I[1], (Mb[2] - wxIw[2]) / I[2]];
    this.w = [w[0] + dw[0] * dt, w[1] + dw[1] * dt, w[2] + dw[2] * dt];
    // a parked aircraft should not jitter: kill tiny rates when braked at rest
    this.q = qIntegrate(this.q, this.w, dt);
    const e = qToEuler(this.q);
    this.heading = e.psi; this.pitch = e.theta; this.roll = e.phi;
    this.gs = Math.hypot(this.vel[0], this.vel[1]);
    this.vs = -this.vel[2];
    this.agl = this.alt - this.aglRef() - g.h;
    // structural limits
    if (!this.onGround && (this.nz > (d.fbwProt?.nzMax ?? 3.8) * 1.6 || this.nz < -2.5 * 1.6)) this.crash('Structural failure (over-g)');
    const vmo = (d.speeds.vmo ?? d.speeds.vne ?? 999) * KT, mmo = d.speeds.mmo ?? 9;
    if (!this.onGround && (this.ias > Math.max(vmo * 1.2, vmo + 35 * KT) || this.mach > mmo + 0.12)) this.crash('Structural failure (overspeed)');
    if (this.gearPos > 0.1 && d.gear.retract && this.ias > (d.speeds.vmo || 250) * KT * 0.95 && !this.gearDmg) { this.gearDmg = true; this.event('gear-overspeed'); }
  }

  aglRef() { return this._aglRef ??= this.groundAttitude().d; }
  // pitch attitude and CG height when resting on the gear
  groundAttitude() {
    const legs = this.def.gear.legs.filter(l => !l.aux);
    const s = legs.find(l => l.steer), mains = legs.filter(l => !l.steer);
    const xm = mains.reduce((a, l) => a + l.x, 0) / mains.length, zm = mains.reduce((a, l) => a + l.z, 0) / mains.length;
    const th = s ? Math.atan((zm - s.z) / (xm - s.x)) : 0;
    return { pitch: th, d: -xm * Math.sin(th) + zm * Math.cos(th) };
  }

  contactPoints() {
    if (this._cp) return this._cp;
    const d = this.def, legs = d.gear.legs.filter(l => !l.aux);
    const gz = Math.max(...legs.map(l => l.z));
    const belly = [0, 0, gz * 0.55 + (d.model?.fus?.h || 2) * 0.25, 'belly'];
    this._cp = [...(d.body || []), belly];
    return this._cp;
  }

  touchdown(vd) {
    if (!this.wasAirborne) return;
    this.wasAirborne = false; this.airTime = 0;
    this.event('touchdown', { fpm: vd / FT * 60, g: this.nz, pitch: this.pitch / DEG, roll: this.roll / DEG, ias: this.ias / KT, lat: this.lat, lon: this.lon, heading: this.heading });
    if (vd > 5.2) this.crash(`Hard landing: ${Math.round(vd / FT * 60)} fpm`);
  }
  crash(reason) { if (!this.crashed) { this.crashed = reason; this.event('crash', { reason }); } }
  event(type, data = {}) { this.events.push({ type, ...data }); }
}
