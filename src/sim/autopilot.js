// Autopilot / flight director / autothrottle.
// Lateral modes: HDG, LNAV, LOC, ROLLOUT. Vertical: ALT, VS, FLCH, VNAV, GS, FLARE.
import { DEG, FT, KT, NM, G0, clamp, wrapPi, bearing, distance, crossTrack, destination } from './math.js';
import { tasFromCas } from './atmosphere.js';

export class Autopilot {
  constructor(fm) {
    this.fm = fm; this.def = fm.def;
    this.engaged = false; this.athr = false; this.fd = true;
    this.lat = 'HDG'; this.vert = 'ALT';
    this.armed = { loc: false, gs: false, lnav: false };
    this.spd = fm.def.speeds.vref + 40; this.mach = 0.78; this.spdManaged = false; this.useMach = false;
    this.hdg = 0; this.alt = 5000; this.vs = 0;
    this.fp = null; this.ils = null;
    this.thrMode = 'SPEED';
    this.out = {};
    this.thrI = 0.5; this.dV = 0; this.lastTas = 0;
    this.messages = [];
    this.retard = false;
  }
  get hasAP() { return !!this.def.autopilot; }

  engage(on = !this.engaged) {
    if (!this.hasAP) return;
    if (on && !this.engaged) {
      const f = this.fm;
      if (f.onGround) { this.msg('AP not available on ground'); return; }
      this.engaged = true;
      // synchronise to current state
      if (this.lat === 'HDG') this.hdg = Math.round(((f.heading / DEG) + 360) % 360);
      if (this.vert === 'ALT' && Math.abs(this.alt - f.alt / FT) > 300) { this.vert = 'VS'; this.vs = Math.round(f.vs / FT * 60 / 100) * 100; }
    } else if (!on && this.engaged) { this.engaged = false; this.disconnectWarn = true; }
  }
  engageATHR(on = !this.athr) { if (this.hasAP) { this.athr = on; if (on) this.thrI = this.fm.engines[0].throttle; } }
  msg(t) { this.messages.push(t); }

  setLat(mode) { if (mode === 'LNAV' && (!this.fp || this.fp.done)) return this.msg('No flight plan'); this.lat = mode; this.armed.loc = false; }
  setVert(mode) { this.vert = mode; this.armed.gs = mode === 'GS' ? this.armed.gs : this.armed.gs; if (mode === 'VS') this.vs = Math.round(this.fm.vs / FT * 60 / 100) * 100; }
  armApproach() {
    if (!this.ils) return this.msg('No approach runway');
    this.armed.loc = true; this.armed.gs = true;
  }

  // managed speed schedule (VNAV / FMS)
  managedSpeed() {
    const f = this.fm, s = this.def.speeds, altFt = f.alt / FT;
    const fp = this.fp;
    const flapIdx = f.flapsLever, nf = this.def.flaps.length - 1;
    const vfe = this.def.vfe[flapIdx] ?? 999;
    let v;
    const dtg = fp ? fp.distToGo(f.lat, f.lon) / NM : 999;
    const desc = this.phase === 'DES' || this.phase === 'APP';
    if (this.vert === 'GS' || this.lat === 'LOC' || (desc && dtg < 12)) v = flapIdx >= nf ? s.vref + 5 : s.vref + 10 + 12 * (nf - flapIdx);
    else if (altFt < 10000 && s.cruise > 250) v = Math.min(250, s.cruise);
    else v = Math.min(s.vmo ? s.vmo - 30 : s.cruise, s.cruise * 0.75);
    if (desc && dtg < 30 && v > 220 && s.cruise > 300) v = 220;
    return Math.min(v, vfe - 5);
  }

  update(dt, env) {
    const f = this.fm, d = this.def;
    const V = Math.max(f.tas, 30);
    const altFt = f.alt / FT;
    const ra = f.agl / FT;
    // filtered acceleration along the flight path
    const dv = (f.tas - this.lastTas) / Math.max(dt, 1e-3); this.lastTas = f.tas;
    this.dV += (dv - this.dV) * Math.min(1, dt * 2);
    const gamma = Math.atan2(f.vs, Math.max(f.gs, 1));
    const track = Math.atan2(f.vel[1], f.vel[0]);
    if (this.fp) this.fp.update(f.lat, f.lon, f.gs);

    // flight phase for VNAV / managed speed
    if (this.fp) {
      const dtg = this.fp.distToGo(f.lat, f.lon);
      const above = (altFt - (this.fp.arrRwy?.elevFt ?? 0));
      const todDist = above / 1000 * 3 * NM + 5 * NM;
      if (f.onGround) this.phase = 'GND';
      else if (dtg < todDist && altFt > 3000 + (this.fp.arrRwy?.elevFt ?? 0)) this.phase = 'DES';
      else if (dtg < 20 * NM) this.phase = 'APP';
      else if (altFt < this.fp.cruiseAlt - 300 && this.phase !== 'DES') this.phase = 'CLB';
      else if (this.phase !== 'DES') this.phase = 'CRZ';
    }
    const tgtIas = (this.spdManaged ? this.managedSpeed() : this.spd);
    this.tgtIas = tgtIas;

    // ---------------------------------------------------------------- lateral
    let phiCmd = 0, trackCmd = null;
    const ils = this.ils;
    let locDev = null, gsDev = null;
    if (ils) {
      const far = destination(ils.tlat, ils.tlon, ils.hdg + Math.PI, 30 * NM);
      const ct = crossTrack(far[0], far[1], ils.tlat, ils.tlon, f.lat, f.lon);
      const distThr = distance(f.lat, f.lon, ils.tlat, ils.tlon);
      this.ilsDist = distThr;
      const toThr = bearing(f.lat, f.lon, ils.tlat, ils.tlon);
      const ahead = Math.cos(wrapPi(toThr - ils.hdg)) > 0;
      locDev = Math.atan2(ct.xte, Math.max(distThr, 300)) / DEG; // degrees, + = right of centreline
      const gsAlt = (ils.elevFt * FT) + 15 + Math.tan(3 * DEG) * (distThr - 300);
      gsDev = (f.alt - gsAlt) / FT; // ft above
      this.locDev = ahead ? locDev : null; this.gsDev = ahead ? gsDev : null; this.gsAlt = gsAlt;
      if (this.armed.loc && ahead && Math.abs(locDev) < 3 && Math.abs(wrapPi(track - ils.hdg)) < 100 * DEG && distThr < 35 * NM) {
        this.lat = 'LOC'; this.armed.loc = false; this.msg('LOC captured');
      }
      if (this.armed.gs && this.lat === 'LOC' && ahead && gsDev < 120 && gsDev > -500) {
        this.vert = 'GS'; this.armed.gs = false; this.msg('G/S captured');
      }
    }
    switch (this.lat) {
      case 'HDG': trackCmd = null; phiCmd = this.bankFor(wrapPi(this.hdg * DEG - f.heading)); break;
      case 'LNAV': {
        const g = this.fp && this.fp.guidance(f.lat, f.lon, f.gs);
        if (!g) { this.lat = 'HDG'; this.hdg = Math.round(f.heading / DEG + 360) % 360; break; }
        if (g.to.kind === 'rwy' && ils && this.vert !== 'GS') { /* keep */ }
        trackCmd = g.track; phiCmd = this.bankFor(wrapPi(trackCmd - track));
        this.hdg = Math.round((trackCmd / DEG + 360) % 360);
        break;
      }
      case 'LOC': case 'ROLLOUT': {
        const far = destination(ils.tlat, ils.tlon, ils.hdg + Math.PI, 30 * NM);
        const ct = crossTrack(far[0], far[1], ils.tlat, ils.tlon, f.lat, f.lon);
        const corr = -Math.atan2(ct.xte, Math.max(V * 16, 900));
        trackCmd = wrapPi(ils.hdg + clamp(corr, -30 * DEG, 30 * DEG));
        phiCmd = this.bankFor(wrapPi(trackCmd - track)) * (ra < 100 ? Math.max(0, ra / 100) : 1);
        this.xte = ct.xte;
        break;
      }
    }
    this.out.phiCmd = clamp(phiCmd, -25 * DEG, 25 * DEG);

    // ---------------------------------------------------------------- vertical
    let gCmd = gamma, thr = 'SPEED';
    const altTgt = this.alt;
    let altErr = (altTgt - altFt) * FT;
    switch (this.vert) {
      case 'VNAV': {
        if (!this.fp) { this.vert = 'ALT'; break; }
        let tgt = this.fp.cruiseAlt;
        if (this.phase === 'DES' || this.phase === 'APP') {
          const dtg = this.fp.distToGo(f.lat, f.lon);
          const path = (this.fp.arrRwy?.elevFt ?? 0) + 1500 + Math.max(0, dtg / NM - 5) / 3 * 1000;
          tgt = Math.min(altFt, Math.max(path, this.alt));
          altErr = (tgt - altFt) * FT;
          if (altErr < -150) { gCmd = this.vsGamma(clamp(altErr * 0.06, -16, 0) - 5, V); thr = 'IDLE'; }
          else { gCmd = this.vsGamma(clamp(altErr * 0.08, -12, 6), V); thr = 'SPEED'; }
        } else {
          tgt = Math.min(this.fp.cruiseAlt, this.alt);
          altErr = (tgt - altFt) * FT;
          if (altErr > 250 * FT) { gCmd = this.flch(V, tgtIas, gamma); thr = 'CLB'; }
          else { gCmd = this.vsGamma(clamp(altErr * 0.08, -8, 8), V); }
        }
        break;
      }
      case 'FLCH': {
        if (Math.abs(altErr) < Math.max(Math.abs(f.vs) * 10, 60)) { this.vert = 'ALT'; this.msg('ALT*'); }
        gCmd = this.flch(V, tgtIas, gamma); thr = altErr > 0 ? 'CLB' : 'IDLE';
        if (altErr < 0) gCmd = Math.min(gCmd, -0.5 * DEG);
        if (altErr > 0) gCmd = Math.max(gCmd, 0.5 * DEG);
        break;
      }
      case 'VS': {
        let vs = this.vs * FT / 60;
        if (Math.sign(altErr) !== Math.sign(vs) && this.vs !== 0) vs = 0; // never fly away from the selected altitude
        if (Math.abs(altErr) * 0.08 < Math.abs(vs)) vs = altErr * 0.08;
        gCmd = this.vsGamma(vs, V);
        break;
      }
      case 'ALT': gCmd = this.vsGamma(clamp(altErr * 0.08, -12, 12), V); break;
      case 'GS': {
        const descent = -f.gs * Math.tan(3 * DEG);
        const corr = clamp((this.gsAlt - f.alt) * 0.12, -4, 4);
        gCmd = this.vsGamma(descent + corr, V);
        const flareH = d.L > 50 ? 60 : d.L > 20 ? 50 : 30;
        if (!this.def.autoland && ra < 200) { this.engage(false); this.athr = false; this.msg('MINIMUMS — autopilot disconnected, land manually'); break; }
        if (ra < flareH && ra > 1) { this.vert = 'FLARE'; this.msg('FLARE'); }
        break;
      }
      case 'FLARE': {
        const sink = -(0.55 + Math.max(0, f.agl) * 0.11);
        gCmd = this.vsGamma(sink, V);
        if (ra < (d.L > 20 ? 25 : 12)) this.retard = true;
        if (f.onGround && f.groundTime > 0.5) { this.vert = 'ROLLOUT'; this.lat = ils ? 'ROLLOUT' : this.lat; }
        break;
      }
      case 'ROLLOUT': break;
    }
    // inner: flight-path angle -> pitch-rate command (+ turn compensation)
    const phi = f.roll;
    const qTurn = (G0 / V) * (1 / Math.max(0.3, Math.cos(phi)) - Math.cos(phi));
    const nMax = this.vert === 'FLARE' ? 0.2 : 0.12;
    let qcmd = qTurn + clamp(0.55 * (gCmd - gamma), -nMax * G0 / V, nMax * G0 / V);
    // stay inside a sane pitch envelope
    if (f.pitch > 22 * DEG) qcmd = Math.min(qcmd, 0);
    if (f.pitch < -12 * DEG) qcmd = Math.max(qcmd, 0);
    if (this.vert === 'ROLLOUT') {
      qcmd = f.wow[0] ? 0 : -1.5 * DEG;
      this.out.direct = f.wow[0] ? 0 : undefined;
      // steer the centreline with the rudder / nosewheel
      const corr = -(this.xte || 0) * 0.04 - wrapPi(f.heading - ils.hdg) * 2.5;
      this.out.rudder = clamp(corr, -1, 1); this.out.tiller = clamp(corr * 0.3, -1, 1);
      if (f.gs < 30 * KT) { this.engaged = false; this.athr = false; this.vert = 'ALT'; this.lat = 'HDG'; this.out = {}; this.msg('AP OFF — rollout complete'); return; }
    } else { this.out.direct = undefined; this.out.rudder = undefined; this.out.tiller = undefined; }
    this.out.qcmd = qcmd;
    if (this.vert === 'FLARE') thr = this.retard ? 'IDLE' : 'SPEED';
    if (this.vert === 'ROLLOUT') thr = 'IDLE';
    this.thrMode = thr;

    // ---------------------------------------------------------------- autothrottle
    if (this.athr) {
      const max = d.engines.afterburner ? 0.9 : 0.92;
      let t;
      if (thr === 'CLB') t = d.engines.type === 'jet' ? 0.86 : max;
      else if (thr === 'IDLE') t = 0;
      else {
        const err = (tgtIas * KT - f.ias); // m/s
        const k = d.engines.type === 'jet' ? 1 : 0.7;
        this.thrI = clamp(this.thrI + clamp(err, -5, 5) * 0.012 * k * dt, 0, max);
        t = clamp(this.thrI + (clamp(err, -8, 8) * 0.04 - this.dV * 0.08) * k, 0, max);
      }
      this.out.throttle = t;
      if (thr !== 'SPEED') this.thrI = f.engines[0].throttle;
    } else this.out.throttle = undefined;
    if (!this.engaged) { this.out.qcmd = undefined; this.out.phiCmd = undefined; }
  }

  bankFor(err) {
    const maxBank = this.def.L > 15 ? 25 : 20;
    return clamp(err * 2.2, -maxBank * DEG, maxBank * DEG);
  }
  vsGamma(vs, V) { return Math.asin(clamp(vs / V, -0.35, 0.35)); }
  // speed-on-elevator: choose the flight-path angle that drives IAS to the target
  flch(V, tgtIas, gamma) {
    const f = this.fm;
    const aLong = this.dV + G0 * Math.sin(gamma);      // specific excess thrust
    const want = clamp((tgtIas * KT - f.ias) * 0.12, -1.0, 1.0);
    return Math.asin(clamp((aLong - want) / G0, -0.25, 0.3));
  }
}
