// Simulation session: one player aircraft with its flight model, flight controls, autopilot,
// flight plan and (for the A320 in advanced mode) aircraft systems.
import { FlightModel } from '../sim/fdm.js';
import { atmosphere, tasFromCas } from '../sim/atmosphere.js';
import { FCS } from '../sim/fcs.js';
import { Autopilot } from '../sim/autopilot.js';
import { DEG, FT, KT, NM, clamp, approach, qrot, destination, distance, bearing, wrapPi, crossTrack } from '../sim/math.js';

export class Sim {
  constructor(spec, { mode = 'simple', weather, coldDark = false } = {}) {
    this.spec = spec; this.mode = mode; this.weather = weather;
    this.advanced = mode === 'advanced' && spec.advanced;
    this.fm = new FlightModel(spec);
    this.fcs = new FCS(this.fm);
    this.ap = new Autopilot(this.fm);
    this.fcs.assist = mode === 'simple' && spec.law === 'direct';
    this.throttle = 0; this.rate = 1; this.paused = false;
    this.lights = { beacon: true, strobe: true, nav: true, landing: false, taxi: false, logo: true };
    this.geoid = 0; this.time = 0;
    this.listeners = [];
    this.coldDark = this.advanced && coldDark;
    this.sys = null;
    this.inp = { pitch: 0, roll: 0, yaw: 0 };
    this.trimAuto = mode === 'simple';
    this.lastTouchdown = null;
  }
  on(fn) { this.listeners.push(fn); }
  emit(type, data) { for (const l of this.listeners) l(type, data); }

  // ---------------------------------------------------------------- placement
  // where: { lat, lon, heading, groundH (MSL m), air?: { altFt, ktas } }
  place(where) {
    const fm = this.fm, s = this.spec;
    const nf = s.flaps.length - 1;
    if (where.air) {
      const v = tasFromCas(where.air.kias * KT, atmosphere(where.air.altFt * FT, this.weather?.isaDev || 0, this.weather?.qnhPa || 101325));
      fm.place({ lat: where.lat, lon: where.lon, alt: where.air.altFt * FT, heading: where.heading, speed: v, groundH: where.groundH });
      fm.gearLever = where.air.gear ? 1 : 0; fm.gearPos = fm.gearLever;
      fm.flapsLever = where.air.flaps ?? 0; fm.flapPos = fm.flapsLever;
      fm.engines.forEach(e => e.setRunning(true));
      // trim for level flight: start with throttle that roughly balances drag
      this.throttle = 0.55; fm.engines.forEach(e => { e.throttle = this.throttle; });
      // aim the aircraft so lift balances weight
      const atmRho = 1.225 * Math.exp(-where.air.altFt * FT / 9000);
      const V = fm.vel ? Math.hypot(...fm.vel) : v;
      const CLreq = fm.mass * 9.81 / (0.5 * atmRho * V * V * s.S);
      const ae = s.aero, flap = s.flaps[fm.flapsLever].dCL;
      const alpha = clamp((CLreq - ae.CL0 - flap) / ae.CLa, -0.05, 0.2);
      fm.place({ lat: where.lat, lon: where.lon, alt: where.air.altFt * FT, heading: where.heading, pitch: alpha, speed: V, groundH: where.groundH });
      // velocity along the horizon, not the nose
      fm.vel = [Math.cos(where.heading) * V, Math.sin(where.heading) * V, (where.air.vsFpm || 0) * FT / 60 * -1];
      fm.trim = clamp(-(ae.Cm0 + ae.Cma * alpha + s.flaps[fm.flapsLever].dCm) / ae.Cmtrim, -1, 1);
      fm.wasAirborne = true; fm.airTime = 5;
      this.ap.hdg = Math.round((where.heading / DEG + 360) % 360);
      this.ap.alt = Math.round(where.air.altFt / 100) * 100;
      this.ap.spd = Math.round(where.air.kias);
      this.fcs.lawBlend = 1;
    } else {
      fm.place({ lat: where.lat, lon: where.lon, heading: where.heading, groundH: where.groundH });
      fm.flapsLever = 0; fm.flapPos = 0;
      if (this.coldDark) fm.engines.forEach(e => e.setRunning(false));
      else fm.engines.forEach(e => e.setRunning(true));
      fm.parkingBrake = !!where.parked;
      this.throttle = 0;
      this.ap.alt = Math.round((where.groundH / FT + 5000) / 1000) * 1000;
      this.ap.hdg = Math.round((where.heading / DEG + 360) % 360);
      this.ap.spd = s.speeds.v2 ? s.speeds.v2 + 20 : Math.round(s.speeds.vy ?? s.speeds.vr + 15);
      this.lights.landing = !where.parked && !!where.runway;
      this.lights.beacon = !this.coldDark;
      this.lights.strobe = !!where.runway;
      this.lights.taxi = !where.parked && !where.runway;
    }
    this.fcs.Ip = 0; this.fcs.Ir = 0;
    this.lastTouchdown = null;
    this.emit('placed');
  }

  // ---------------------------------------------------------------- commands
  command(act) {
    const fm = this.fm, ap = this.ap, s = this.spec;
    const nf = s.flaps.length - 1;
    switch (act) {
      case 'flapsDown': if (this.sysBlocks('flaps')) return; fm.flapsLever = Math.min(nf, fm.flapsLever + 1); this.emit('msg', `Flaps ${s.flaps[fm.flapsLever].l}`); this.emit('sound', 'click'); break;
      case 'flapsUp': if (this.sysBlocks('flaps')) return; fm.flapsLever = Math.max(0, fm.flapsLever - 1); this.emit('msg', `Flaps ${s.flaps[fm.flapsLever].l}`); this.emit('sound', 'click'); break;
      case 'gear': if (!s.gear.retract) return this.emit('msg', 'Fixed landing gear');
        if (this.sysBlocks('gear')) return;
        if (fm.onGround && fm.gearLever) return this.emit('msg', 'Gear lever locked on the ground');
        fm.gearLever = fm.gearLever ? 0 : 1; this.emit('msg', fm.gearLever ? 'Gear down' : 'Gear up'); this.emit('sound', 'gear'); break;
      case 'spoilers': fm.spoilerLever = fm.spoilerLever > 0 ? 0 : (fm.onGround ? 1 : 0.6); fm.spoilerArmed = false; this.emit('msg', fm.spoilerLever ? 'Speed brakes extended' : 'Speed brakes retracted'); break;
      case 'armSpoilers': fm.spoilerArmed = !fm.spoilerArmed; fm.spoilerLever = 0; this.emit('msg', fm.spoilerArmed ? 'Ground spoilers armed' : 'Ground spoilers disarmed'); break;
      case 'pushback': if (this.tug) this.stopPushback(); else this.pushback({ tail: 'manual' }); break;
      case 'parking': fm.parkingBrake = !fm.parkingBrake; this.emit('msg', fm.parkingBrake ? 'Parking brake set' : 'Parking brake released'); break;
      case 'autobrake': fm.autobrake = (fm.autobrake + 1) % 4; this.emit('msg', 'Autobrake ' + ['off', 'LO', 'MED', 'MAX'][fm.autobrake]); break;
      case 'lights': {
        if (this.sys) { const on = this.sys.toggleLanding(); this.emit('msg', on ? 'Landing lights on' : 'Landing lights off'); break; }
        const L = this.lights;
        const on = !L.landing;
        L.landing = on; L.strobe = on || !fm.onGround; L.taxi = !on && fm.onGround; L.nav = true; L.beacon = true;
        this.emit('msg', on ? 'Landing lights on' : 'Landing lights off'); break;
      }
      case 'thrIdle': this.throttle = 0; break;
      case 'thrFull': this.throttle = 1; break;
      case 'ap':
        if (!ap.hasAP) return this.emit('msg', `The ${s.short} has no autopilot`);
        if (this.sysBlocks('ap')) return;
        ap.engage(); if (ap.engaged) { this.emit('msg', 'Autopilot engaged'); } else { this.emit('msg', 'Autopilot disconnected'); this.emit('sound', 'apoff'); }
        break;
      case 'athr':
        if (!ap.hasAP) return;
        ap.engageATHR(); this.emit('msg', ap.athr ? 'Autothrottle engaged' : 'Autothrottle off'); if (!ap.athr) this.throttle = fm.engines[0].throttle; break;
      case 'appr': ap.armApproach(); if (ap.ils) this.emit('msg', `Approach armed: ${ap.ils.ident}`); break;
      case 'lnav': if (!ap.fp) return this.emit('msg', 'No flight plan. Press M to plan one.'); ap.setLat('LNAV'); this.emit('msg', 'LNAV: following the flight plan'); break;
      case 'vnav': if (!ap.fp) return this.emit('msg', 'No flight plan'); ap.setVert('VNAV'); ap.spdManaged = true; this.emit('msg', 'VNAV: managed climb and descent'); break;
      case 'hdgSync': ap.hdg = Math.round((fm.heading / DEG + 360) % 360); ap.lat = 'HDG'; break;
      case 'autostart': this.autoStart(); break;
      case 'rate': this.rate = this.rate >= 4 ? 1 : this.rate * 2; this.emit('msg', `Simulation rate ×${this.rate}`); break;
      case 'trimDownTap': fm.trim = clamp(fm.trim - 0.03, -1, 1); break;
      case 'trimUpTap': fm.trim = clamp(fm.trim + 0.03, -1, 1); break;
    }
  }
  sysBlocks(what) {
    if (!this.sys) return false;
    const r = this.sys.blocks?.(what);
    if (r) this.emit('msg', r);
    return !!r;
  }
  autoStart() {
    if (this.sys) { this.sys.quickStart(); this.emit('msg', 'Quick start: aircraft systems and engines brought online'); return; }
    this.fm.engines.forEach(e => { if (!e.running) { e.master = true; e.starter = true; e.ignition = true; } });
    this.emit('msg', 'Starting engines');
  }

  // ---------------------------------------------------------------- step
  // controls: from Input.poll. ground(lat, lon) -> { h (MSL), gN, gE, mu, grass }
  step(dt, controls, groundFn) {
    if (this.paused) return;
    const fm = this.fm, ap = this.ap, s = this.spec;
    this.ctl = controls;
    dt = Math.min(dt, 0.1) * this.rate;
    this.time += dt;
    // pilot inputs
    const inp = this.inp;
    inp.pitch = controls.pitch; inp.roll = controls.roll; inp.yaw = this.tug ? 0 : controls.yaw;
    // big control input overrides the autopilot
    if (ap.engaged && (Math.abs(controls.pitch) > 0.5 || Math.abs(controls.roll) > 0.5)) { ap.engage(false); this.emit('msg', 'Autopilot disconnected by control input'); this.emit('sound', 'apoff'); }
    // throttle lever
    if (controls.thrRate) { this.throttle = clamp(this.throttle + controls.thrRate * dt / this.rate * 0.45, 0, 1); if (ap.athr && Math.abs(controls.thrRate) > 0.2 && !this.advanced) { ap.athr = false; this.emit('msg', 'Autothrottle off'); } }
    // trim
    if (controls.trimRate) fm.trim = clamp(fm.trim + controls.trimRate * 0.12 * dt / this.rate, -1, 1);
    // reverse thrust on the ground
    const rev = controls.reverse && fm.onGround;
    if (rev && !this.revHeld) { this.revHeld = true; this.throttle = 0.75; }
    if (!rev && this.revHeld) { this.revHeld = false; this.throttle = 0; }
    // brakes and steering
    const brake = Math.max(controls.brake, this.extBrake || 0);
    if (!(fm.autobrake && fm.onGround && fm.groundTime > 1 && brake < 0.1)) { fm.brakeL = brake; fm.brakeR = brake; }
    if (brake > 0.3 && fm.autobrake && fm.onGround) fm.autobrake = 0;
    const gsKt = fm.gs / KT;
    // with the tug connected the nose gear follows the tug (Q / E steer the tug instead)
    fm.tiller = fm.onGround && !this.tug ? clamp(controls.yaw * (gsKt < 20 ? 1 : Math.max(0.1, 1 - (gsKt - 20) / 60)), -1, 1) : 0;
    if (ap.out.tiller !== undefined && ap.engaged) fm.tiller = ap.out.tiller;

    // environment
    const g = groundFn(fm.lat, fm.lon);
    const altFt = fm.alt / FT, aglFt = Math.max(0, fm.agl / FT);
    const env = {
      wind: this.weather.wind(dt, altFt, aglFt, fm.tas),
      ground: g, isaDev: this.weather.isaDev, qnh: this.weather.qnhPa, bleedOk: this.sys ? this.sys.bleedOk : true, fuelFactor: 1,
      bleedFor: this.sys ? i => this.sys.bleedFor(i) : null, fuelCut: this.sys ? this.sys.fuelCut : null,
    };
    this.env = env;
    if (this.sys) this.sys.update(dt, env);
    // sub-stepping at 240 Hz
    const n = Math.max(1, Math.ceil(dt / (1 / 240)));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      ap.update(h, env);
      this.fcs.update(h, inp, ap);
      if (this.sys) this.sys.applyControls(h);
      let lever;
      if (this.advanced) {
        // Airbus thrust levers: at or below the CL detent A/THR is active and limited by the
        // lever; beyond CL (FLX/MCT, TOGA) thrust is manual. Idle disconnects A/THR action.
        const L = this.throttle;
        this.athrActive = ap.athr && L > 0.03 && L <= 0.8 && !this.revHeld;
        lever = this.athrActive && ap.out.throttle !== undefined ? Math.min(ap.out.throttle, 0.9 * Math.min(1, L / 0.78)) : L > 0.8 ? 0.9 + (L - 0.8) / 0.2 * 0.1 : L / 0.78 * 0.9;
      } else lever = ap.athr && ap.out.throttle !== undefined ? ap.out.throttle : this.throttle;
      for (const e of fm.engines) { e.throttle = lever; e.reverse = this.revHeld && fm.onGround; }
      if (ap.retard && ap.athr && !this.advanced) this.throttle = 0;
      if (this.tug) this.tugStep(h);
      fm.step(h, env);
      if (fm.crashed) break;
    }
    this.afterStep();
  }

  // Pushback. tail: 'left' | 'right' (straight back to the taxilane, then a smooth turn so the
  // aircraft ends on its centreline facing along it), 'straight', 'auto' (the stand's published
  // pushback route where there is one) or 'manual' (straight back while Q / E swing the tail; press
  // the pushback key again to stop). The tug drives up and hooks on first, and the push follows the
  // path with a pure-pursuit controller and gentle acceleration.
  pushback(opt = {}) {
    const fm = this.fm, s = this.spec;
    if (this.tug) return this.stopPushback();
    if (!fm.onGround || fm.gs > 1) { this.emit('msg', 'Pushback needs the aircraft stopped on the ground'); return false; }
    let tail = opt.tail || 'manual';
    const P = this.pushFrame();
    const here = P.toLocal(fm.lat, fm.lon), h = fm.heading;
    const f = [Math.sin(h), Math.cos(h)], b = [-f[0], -f[1]], r = [Math.cos(h), -Math.sin(h)];
    // how far back the taxilane is, when we are on a stand
    let D = Math.max(30, s.L * 0.9);
    const st = this.stand, L = this.layout;
    if (st && L) {
      const lead = P.fromLayout(st.lead);
      const d = [here[0] - lead[0], here[1] - lead[1]];
      const back = d[0] * f[0] + d[1] * f[1], side = Math.abs(d[0] * f[1] - d[1] * f[0]);
      if (back > 15 && back < 400 && side < 40 && Math.abs(wrapPi(fm.heading - st.hdg)) < 25 * DEG) D = back;
    }
    let pts = null;
    if (tail !== 'manual') {
      const real = this.pushRoute(P, here);
      if (real && (tail === 'auto' || real.tail === tail)) { pts = real.pts; tail = real.tail; }
      else {
        if (tail === 'auto') tail = 'straight';
        const R = clamp(Math.max(D * 0.55, s.L * 0.45), 14, Math.max(14, D));
        pts = [];
        const straight = tail === 'straight' ? D : Math.max(0, D - R);
        for (let d = 0; d <= straight; d += 1) pts.push([here[0] + b[0] * d, here[1] + b[1] * d]);
        if (tail !== 'straight') {
          const side = tail === 'left' ? -1 : 1, p1 = [here[0] + b[0] * straight, here[1] + b[1] * straight];
          // a little further than a quarter turn of track, then a straight run-out to settle the nose
          for (let k = 1; k <= 30; k++) {
            const th = k / 30 * Math.PI / 2;
            pts.push([p1[0] + b[0] * R * Math.sin(th) + r[0] * side * R * (1 - Math.cos(th)), p1[1] + b[1] * R * Math.sin(th) + r[1] * side * R * (1 - Math.cos(th))]);
          }
          const e = pts[pts.length - 1], dir = [r[0] * side, r[1] * side];
          for (let d = 1; d <= Math.min(12, s.L * 0.3); d += 1) pts.push([e[0] + dir[0] * d, e[1] + dir[1] * d]);
        }
      }
    }
    const cum = [0];
    if (pts) for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    this.tug = { P, pts, cum, k: 0, s: 0, total: pts ? cum[cum.length - 1] : Infinity, v: 0, vmax: s.L > 50 ? 1.2 : 1.5, rmin: Math.max(12, s.L * 0.4), tail, waiting: false, stopping: false, connect: 5, manual: !pts };
    this.emit('msg', tail === 'manual' ? 'Tug connecting. It pushes straight back: Q / E swing the tail, U stops.' : `Tug connecting: push back, tail ${tail === 'straight' ? 'straight' : tail}.`);
    this.emit('tug', this.tug);
    return true;
  }
  // local metres for the push: the airport layout's frame where there is one
  pushFrame() {
    const L = this.layout, fm = this.fm;
    if (L) return { toLocal: (la, lo) => L.P.toLocal(la, lo), fromLayout: p => p };
    const lat0 = fm.lat, lon0 = fm.lon, k = 6371000, c = Math.cos(lat0);
    return { toLocal: (la, lo) => [(lo - lon0) * k * c, (la - lat0) * k], fromLayout: p => p };
  }
  // the stand's published pushback route (FlightGear ground networks), smoothed
  pushRoute(P, here) {
    const st = this.stand, L = this.layout;
    if (!st || !L?.gn || st.pushNode == null) return null;
    const G = L.graph, prev = new Map([[st.node, -1]]), q = [st.node];
    while (q.length) {
      const u = q.shift(); if (u === st.pushNode) break;
      for (const e of G.edges) {
        if (!(e.push || e.a === st.node || e.b === st.node) || (e.a !== u && e.b !== u)) continue;
        const v = e.a === u ? e.b : e.a;
        if (!prev.has(v)) { prev.set(v, u); q.push(v); }
      }
    }
    if (!prev.has(st.pushNode)) return null;
    const ids = []; for (let v = st.pushNode; v !== -1; v = prev.get(v)) ids.unshift(v);
    let pts = [here, ...ids.slice(1).map(id => G.nodes[id].p)];
    // Chaikin corner cutting: a smooth path the tug can follow
    for (let it = 0; it < 3; it++) {
      const o = [pts[0]];
      for (let i = 0; i < pts.length - 1; i++) { const a = pts[i], c = pts[i + 1]; o.push([a[0] * 0.75 + c[0] * 0.25, a[1] * 0.75 + c[1] * 0.25], [a[0] * 0.25 + c[0] * 0.75, a[1] * 0.25 + c[1] * 0.75]); }
      o.push(pts[pts.length - 1]); pts = o;
    }
    let len = 0; for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (len < 15 || len > 400) return null;
    // which way the tail swings: the end of the route against the starting heading
    const h = this.fm.heading, e = pts[pts.length - 1], a = pts[Math.max(0, pts.length - 4)];
    const back = Math.atan2(e[0] - a[0], e[1] - a[1]);           // direction of travel at the end
    const turn = wrapPi(back - (h + Math.PI));
    const tail = Math.abs(turn) < 25 * DEG ? 'straight' : turn > 0 ? 'right' : 'left';
    return { pts, tail };
  }
  stopPushback() { if (this.tug && !this.tug.stopping) { this.tug.stopping = true; this.emit('msg', 'Tug stopping'); } }
  tugStep(h) {
    const fm = this.fm, T = this.tug;
    if (!fm.onGround) { this.tug = null; this.emit('tug', null); return; }
    const halt = () => { fm.vel[0] = fm.vel[1] = 0; fm.w[2] = 0; };
    // the tug drives up and hooks on
    if (T.connect > 0) {
      halt(); T.connect -= h;
      if (T.stopping) { this.tug = null; this.emit('tug', null); this.emit('msg', 'Pushback cancelled'); return; }
      if (T.connect <= 0) this.emit('msg', T.manual ? 'Pushing back: Q / E swing the tail, U stops.' : 'Pushing back.');
      return;
    }
    if (fm.parkingBrake || fm.brakeL > 0.3) {
      T.v = 0; halt();
      if (T.stopping) { this.tug = null; this.emit('tug', null); this.emit('msg', 'Tug disconnected'); return; }
      if (!T.waiting) { T.waiting = true; this.emit('msg', 'Tug waiting: release the parking brake (P)'); }
      return;
    }
    T.waiting = false;
    const hd = fm.heading;
    let left = Infinity, w = 0;
    if (!T.manual) {
      // progress: the nearest point on the path, searching ahead of the last one
      const p = T.P.toLocal(fm.lat, fm.lon), pts = T.pts;
      let best = T.k, bd = Infinity;
      for (let i = T.k; i < Math.min(pts.length, T.k + 40); i++) { const d = Math.hypot(pts[i][0] - p[0], pts[i][1] - p[1]); if (d < bd) { bd = d; best = i; } }
      T.k = best; T.s = T.cum[best];
      left = T.total - T.s;
      // pure pursuit, backwards: aim the tail at a point further along the path
      const Ld = clamp(this.spec.L * 0.35, 7, 18);
      let j = best; while (j < pts.length - 1 && T.cum[j] - T.cum[best] < Ld) j++;
      const tgt = pts[j], brg = Math.atan2(tgt[0] - p[0], tgt[1] - p[1]);
      const alpha = wrapPi(brg - (hd + Math.PI));
      w = 2 * Math.sin(alpha) / Math.max(Ld, Math.hypot(tgt[0] - p[0], tgt[1] - p[1]));
    }
    // speed: smooth start, slower in the turn, easing to a stop at the end
    const curve = Math.abs(w) * Math.max(T.v, 0.3) > 0.02;
    const target = T.stopping ? 0 : Math.min(curve ? T.vmax * 0.75 : T.vmax, Math.sqrt(2 * 0.12 * Math.max(0, left - 0.4)));
    T.v += clamp(target - T.v, -0.3 * h, 0.18 * h);
    const v = Math.max(0, T.v);
    fm.vel[0] = -Math.cos(hd) * v; fm.vel[1] = -Math.sin(hd) * v;
    // yaw rate (positive = nose right = tail left)
    fm.w[2] = T.manual ? clamp(-(this.ctl?.yaw || 0), -1, 1) * v / T.rmin : clamp(w * v, -v / T.rmin, v / T.rmin);
    if (T.manual) T.s += v * h;
    // the nose wheel, held by the tug, points along the path it rolls: reversing at v while yawing at
    // r, the nose gear (wheelbase Lw ahead of the mains) slides sideways at r Lw. Drawn on the wheel and
    // the tug, which pivots with it (right positive)
    const legs = this.spec.gear.legs, nl = legs.find(l => l.steer) || legs[0], mains = legs.filter(l => l !== nl);
    const Lw = Math.max(2, nl.x - mains.reduce((a, l) => a + l.x, 0) / Math.max(1, mains.length));
    const want = v > 0.04 ? clamp(-Math.atan(fm.w[2] * Lw / v), -1.25, 1.25) : (T.steerAng || 0);
    T.steerAng = (T.steerAng || 0) + (want - (T.steerAng || 0)) * Math.min(1, h * 2.5);
    if ((!T.manual && left < 0.4 && T.v < 0.05) || (T.stopping && T.v <= 0.01)) {
      halt(); this.tug = null;
      this.emit('tug', null);
      this.emit('msg', 'Pushback complete, tug disconnected. Set the parking brake (P), then start the engines and taxi.');
    }
  }

  afterStep() {
    const fm = this.fm, ap = this.ap, sp = this.spec.speeds;
    // overspeed: above VMO (VNE for light aircraft) or MMO, with a little hysteresis
    const vmo = (sp.vmo ?? sp.vne ?? 999) * KT, mmo = sp.mmo ?? 9, h = this.overspeed ? 0.995 : 1;
    const os = !fm.onGround && (fm.ias > vmo * h || fm.mach > mmo * h);
    if (os && !this.overspeed) this.emit('msg', fm.mach > mmo * h ? `Overspeed: above MMO ${mmo.toFixed(2)}` : `Overspeed: above ${sp.vmo ? 'VMO' : 'VNE'} ${Math.round(vmo / KT)} kt`);
    this.overspeed = os;
    for (const m of ap.messages.splice(0)) this.emit('msg', m);
    if (ap.disconnectWarn) { ap.disconnectWarn = false; this.emit('sound', 'apoff'); }
    for (const ev of fm.events.splice(0)) {
      if (ev.type === 'touchdown') { this.lastTouchdown = this.rateLanding(ev); this.emit('touchdown', this.lastTouchdown); }
      else if (ev.type === 'crash') this.emit('crash', ev);
      else if (ev.type === 'tailstrike') this.emit('msg', 'Tail strike!');
      else if (ev.type === 'gear-overspeed') this.emit('msg', 'Gear overspeed');
    }
  }

  indicatedAlt() {
    const a = this.fm.alt / FT;
    return this.baroStd ? a + (1013.25 - this.weather.cfg.qnh) * 27.3 : a;
  }
  distTo(wp) { return distance(this.fm.lat, this.fm.lon, wp.lat, wp.lon); }
  groundAltFt() { return (this.fm.groundH || 0) / FT; }
  // flight mode annunciator columns: [[top, bottom], ...]
  fma() {
    const ap = this.ap, G = '#4fdc6b', C = '#36c5e0', W = '#f2f5f7', M = '#e05ae0', A = '#f2a33a';
    if (!ap.hasAP) return [[], [], [], [], []];
    const L = this.throttle, adv = this.advanced;
    const man = adv && L > 0.8 ? { t: L > 0.95 ? 'MAN TOGA' : 'MAN FLX', c: W, box: true } : null;
    const lvr = adv && ap.athr && L > 0.8 && !this.fm.onGround && this.fm.agl / FT > 1000 ? { t: 'LVR CLB', c: W, flash: true } : null;
    if (adv && (man || lvr || (ap.athr && !this.athrActive))) {
      const st0 = [ap.engaged ? { t: 'AP1', c: W } : null, { t: (ap.fd ? '1 FD 2' : ''), c: W }, ap.athr ? { t: 'A/THR', c: this.athrActive ? W : C } : null];
      const vert0 = ap.engaged || ap.fd ? { ALT: 'ALT', VS: `V/S ${ap.vs > 0 ? '+' : ''}${ap.vs}`, FLCH: ap.alt > this.fm.alt / FT ? 'OP CLB' : 'OP DES', VNAV: ap.phase === 'DES' || ap.phase === 'APP' ? 'DES' : 'CLB', GS: 'G/S', FLARE: 'FLARE', ROLLOUT: 'ROLL OUT' }[ap.vert] : '';
      const lat0 = { HDG: 'HDG', LNAV: 'NAV', LOC: 'LOC', ROLLOUT: 'ROLL OUT' }[ap.lat];
      return [[man || lvr || (ap.athr && L <= 0.03 ? { t: 'THR IDLE', c: A } : null)], [vert0 ? { t: vert0, c: G } : null, ap.armed.gs ? { t: 'G/S', c: C } : null], [lat0 ? { t: lat0, c: G } : null, ap.armed.loc ? { t: 'LOC', c: C } : null], [], st0];
    }
    const thr = ap.athr ? [{ t: { SPEED: ap.spdManaged ? 'SPEED' : 'SPEED', CLB: 'THR CLB', IDLE: 'THR IDLE' }[ap.thrMode] || ap.thrMode, c: G, box: true }] : [this.fm.engines[0].throttle > 0.95 && this.fm.onGround ? { t: 'MAN TOGA', c: W } : null];
    const vert = ap.engaged || ap.fd ? { ALT: 'ALT', VS: `V/S ${ap.vs > 0 ? '+' : ''}${ap.vs}`, FLCH: ap.alt > this.fm.alt / FT ? 'OP CLB' : 'OP DES', VNAV: ap.phase === 'DES' || ap.phase === 'APP' ? 'DES' : 'CLB', GS: 'G/S', FLARE: 'FLARE', ROLLOUT: 'ROLL OUT' }[ap.vert] : '';
    const lat = { HDG: 'HDG', LNAV: 'NAV', LOC: 'LOC', ROLLOUT: 'ROLL OUT' }[ap.lat];
    const armedV = ap.armed.gs ? { t: 'G/S', c: C } : ap.vert === 'FLCH' || ap.vert === 'VS' ? { t: 'ALT', c: C } : null;
    const armedL = ap.armed.loc ? { t: 'LOC', c: C } : null;
    const cat = ap.ils && (ap.vert === 'GS' || ap.armed.gs) ? [{ t: this.spec.autoland ? 'CAT 3' : 'CAT 1', c: W }, { t: this.spec.autoland ? 'DUAL' : 'DH 200', c: this.spec.autoland ? W : C }] : [];
    const st = [ap.engaged ? { t: 'AP1', c: W } : null, { t: (ap.fd ? '1 FD 2' : '') + (ap.athr ? '  A/THR' : ''), c: W }];
    return [thr, [vert ? { t: vert, c: G } : null, armedV], [lat ? { t: lat, c: G } : null, armedL], cat, st];
  }

  rateLanding(ev) {
    const fpm = ev.fpm;
    let grade, tone;
    if (fpm < 60) { grade = 'Butter'; tone = 'great'; }
    else if (fpm < 180) { grade = 'Smooth'; tone = 'good'; }
    else if (fpm < 300) { grade = 'Firm'; tone = 'ok'; }
    else if (fpm < 600) { grade = 'Hard'; tone = 'bad'; }
    else { grade = 'Very hard'; tone = 'bad'; }
    const r = { ...ev, grade, tone };
    // centreline / touchdown zone relative to the runway we landed on
    const rw = this.runwayAt?.(ev.lat, ev.lon);
    if (rw) {
      const ct = crossTrack(rw.tlat, rw.tlon, rw.endLat, rw.endLon, ev.lat, ev.lon);
      r.runway = rw.ident; r.offCl = ct.xte; r.fromThr = ct.along;
      r.inTdz = ct.along > 150 && ct.along < 900;
    }
    return r;
  }
}
