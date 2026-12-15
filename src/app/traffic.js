// AI traffic: aircraft parked at stands, departures (pushback, taxi on the taxiway graph, hold
// short, line up, take off, climb out) and arrivals (3° final, flare, roll-out, exit, taxi to a
// free stand). Runway use is sequenced, including around the player.
import * as Cesium from 'cesium';
import { AircraftVisual } from '../world/aircraftVisual.js';
import { findPath, standPose, standFits, standsOverlapping } from '../world/airportLayout.js';
import { byId } from '../sim/aircraft.js';
import { liveriesFor, TELEPHONY } from '../models/liveries.js';
import { customModelInfo } from '../models/customModels.js';
import { DEG, FT, KT, NM, G0, clamp, wrapPi, distance, rng, qFromEuler } from '../sim/math.js';

const AIRLINES = [
  { name: 'Aurora', code: 'AUR', livery: { body: '#f4f6f8', stripe: '#1f6f8b', tail: '#1f6f8b', wing: '#cfd5db', belly: '#e6e9ec', accent: '#f2b134' } },
  { name: 'Kestrel', code: 'KST', livery: { body: '#fbfbfb', stripe: '#c0392b', tail: '#c0392b', wing: '#d0d4d8', belly: '#fbfbfb', accent: '#2c3e50' } },
  { name: 'Cobalt', code: 'CBT', livery: { body: '#e9eef5', stripe: '#1d3557', tail: '#1d3557', wing: '#c6ccd3', belly: '#1d3557', accent: '#a8dadc' } },
  { name: 'Juniper', code: 'JNP', livery: { body: '#f6f7f2', stripe: '#3a7d44', tail: '#3a7d44', wing: '#d2d6cf', belly: '#f6f7f2', accent: '#e9c46a' } },
  { name: 'Halcyon', code: 'HAL', livery: { body: '#f8f4f0', stripe: '#6d3a9c', tail: '#6d3a9c', wing: '#d4d0d8', belly: '#f8f4f0', accent: '#f4a261' } },
  { name: 'Tern', code: 'TRN', livery: { body: '#ffffff', stripe: '#0b6e99', tail: '#f28c28', wing: '#d5d8dc', belly: '#ffffff', accent: '#0b6e99' } },
];
const TYPES = { 0: ['a320', 'a320', 'b738', 'b738', 'e175', 'b789', 'b744', 'a388', 'atr72'], 1: ['e175', 'atr72', 'a320', 'b738', 'kingair'], 2: ['c172', 'c172', 'kingair'] };
const DENSITY = { light: { parked: 0.25, interval: 240 }, normal: { parked: 0.5, interval: 120 }, busy: { parked: 0.8, interval: 55 } };
const NATO = ['Alfa', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliett', 'Kilo', 'Lima', 'Mike', 'November', 'Oscar', 'Papa', 'Quebec', 'Romeo', 'Sierra', 'Tango', 'Uniform', 'Victor', 'Whiskey', 'X-ray', 'Yankee', 'Zulu'];

function restAttitude(spec) {
  const legs = spec.gear.legs.filter(l => !l.aux);
  const s = legs.find(l => l.steer), mains = legs.filter(l => !l.steer);
  const xm = mains.reduce((a, l) => a + l.x, 0) / mains.length, zm = mains.reduce((a, l) => a + l.z, 0) / mains.length;
  const pitch = s ? Math.atan((zm - s.z) / (xm - s.x)) : 0;
  return { pitch, d: -xm * Math.sin(pitch) + zm * Math.cos(pitch) };
}

export class Traffic {
  constructor(viewer, db, airports, { density = 'normal', sim, terrainH, weather }) {
    Object.assign(this, { viewer, db, airports, sim, terrainH, weather });
    this.cfg = DENSITY[density] || DENSITY.normal;
    this.list_ = []; this.home = null; this.R = rng(Date.now() % 100000);
    this.spawnT = 20; this.checkT = 0; this.atc = null;
    sim.trafficList = () => this.list();
  }
  attachATC(atc) { this.atc = atc; }
  // for the sound: every AI aircraft with where it is and what its engines are doing
  soundList() {
    return this.list_.filter(a => a.renderH != null).map(a => {
      const [lat, lon] = this.geo(a), e = a.spec.engines;
      return { key: a, lat, lon, h: a.renderH, hdg: a.hdg, state: a.state, engines: !!a.engines, v: a.v || 0, alt: a.alt, type: e?.type || 'jet', count: e?.count || 2, size: a.spec.L };
    });
  }
  list() { return this.list_.map(a => { const [lat, lon] = this.geo(a); return { lat, lon, hdg: a.hdg, callsign: a.callsign, alt: a.alt / FT, state: a.state }; }); }
  destroy() { for (const a of this.list_) a.vis.destroy(); this.list_ = []; }

  geo(a) { return a.L.P.toGeo(a.p[0], a.p[1]); }
  // stand: where the aircraft parks; its airlines (from the airport's real gate data) are preferred
  callsign(spec, stand) {
    const R = this.R;
    const real = customModelInfo(spec.id)?.shipped ? liveriesFor(spec.id).filter(l => TELEPHONY[l.id]) : [];
    if (real.length) {
      const here = real.filter(l => stand?.airlines?.includes(l.id));
      const pool = here.length ? here : real, lv = pool[Math.floor(R() * pool.length)];
      const num = 10 + Math.floor(R() * 1990);
      return { callsign: `${lv.id}${num}`, spoken: `${TELEPHONY[lv.id]} ${String(num).split('').join(' ')}`, airline: null, fgLivery: lv.id };
    }
    if (spec.category === 'General aviation' || spec.id === 'kingair') {
      const reg = 'N' + (100 + Math.floor(R() * 899)) + String.fromCharCode(65 + Math.floor(R() * 26)) + String.fromCharCode(65 + Math.floor(R() * 26));
      return { callsign: reg, spoken: `November ${reg.slice(1, 4).split('').join(' ')} ${NATO[reg.charCodeAt(4) - 65]} ${NATO[reg.charCodeAt(5) - 65]}`, airline: null };
    }
    const al = AIRLINES[Math.floor(R() * AIRLINES.length)];
    const num = 100 + Math.floor(R() * 1800);
    return { callsign: `${al.code}${num}`, spoken: `${al.name} ${String(num).split('').join(' ')}`, airline: al };
  }

  // ------------------------------------------------------------------ setup
  setHome(apt) {
    this.destroy();
    this.home = apt;
    if (!apt) return;
    const L = this.airports.layout(apt);
    this.L = L;
    const w = this.weather.cfg;
    this.rwy = this.db.activeRunway(apt, w.windDir, w.windKt, 0);
    // occupy a share of the stands with parked aircraft (leave the player's stand free)
    const player = this.sim.fm;
    const R = this.R;
    // the player's stand, and any stand their wings reach into, stay empty
    const ps = this.sim.stand && L.stands.includes(this.sim.stand) ? this.sim.stand : null;
    const keepFree = new Set(ps ? [ps, ...standsOverlapping(L, ps, this.sim.spec.b)] : []);
    for (const st of keepFree) st.taken = 'player';
    for (const st of L.stands) {
      if (keepFree.has(st) || R() > this.cfg.parked) continue;
      const [la, lo] = L.P.toGeo(...st.p);
      if (distance(la, lo, player.lat, player.lon) < 45) continue;
      const spec = this.typeFor(L, st);
      if (spec) this.add({ state: 'parked', stand: st, L, spec });
    }
    this.spawnT = 8 + R() * 20;
  }
  // a random type that fits the stand
  typeFor(L, st) {
    for (let i = 0; i < 8; i++) { const s = this.pickType(L); if (standFits(st, s)) return s; }
    const ok = (TYPES[L.size] || TYPES[1]).map(byId).filter(s => standFits(st, s));
    return ok.length ? ok[Math.floor(this.R() * ok.length)] : null;
  }
  pickType(L) {
    const list = TYPES[L.size] || TYPES[1];
    let id = list[Math.floor(this.R() * list.length)];
    // big aircraft need a long runway
    if (L.prim.L < 2200 && ['b744', 'a388', 'b789'].includes(id)) id = 'a320';
    if (L.prim.L < 1400 && !['c172', 'kingair', 'atr72'].includes(id)) id = 'kingair';
    return byId(id);
  }
  add({ state, stand, L, spec }) {
    spec ||= this.pickType(L);
    const cs = this.callsign(spec, stand);
    const vis = new AircraftVisual(this.viewer.scene, spec, { livery: cs.airline ? { ...cs.airline.livery, title: cs.airline.name.toUpperCase() } : undefined, fgLivery: cs.fgLivery, texW: 1024, minimumPixelSize: 4, lod: true });
    const a = {
      spec, vis, L, state, ...cs, rest: restAttitude(spec),
      p: stand ? [...standPose(stand, spec).p] : [0, 0], hdg: stand ? stand.hdg : 0, v: 0, alt: 0, vs: 0, pitch: 0, roll: 0,
      stand, path: null, pi: 0, timer: 0, gear: 1, flaps: 0, engines: state !== 'parked', props: spec.engines.pos.map(() => ({ angle: 0, rpm: 0 })),
      waitT: this.R() * 400,
    };
    if (stand) stand.taken = a;
    this.list_.push(a);
    return a;
  }

  // ------------------------------------------------------------------ runway use
  runwayEnds() {
    const r = this.rwy, L = this.L;
    if (!r || !L) return null;
    const rw = L.runways.find(x => x.idents.includes(r.ident));
    if (!rw) return null;
    const fromA = rw.idents[0] === r.ident;
    return { rw, fromA, start: fromA ? rw.a : rw.b, end: fromA ? rw.b : rw.a, u: fromA ? rw.u : rw.u.map(x => -x), hdg: r.hdg, f0: fromA ? 0 : 1 };
  }
  playerOnRunway() {
    const fm = this.sim.fm, e = this.runwayEnds();
    if (!e) return false;
    const p = this.L.P.toLocal(fm.lat, fm.lon);
    const d = [p[0] - e.start[0], p[1] - e.start[1]];
    const along = d[0] * e.u[0] + d[1] * e.u[1], cross = Math.abs(d[0] * e.u[1] - d[1] * e.u[0]);
    if (fm.onGround) return along > -60 && along < e.rw.L + 60 && cross < e.rw.w / 2 + 20;
    // on final or climbing out near the runway
    return along > -6 * NM && along < e.rw.L + 2 * NM && cross < 900 && fm.alt / FT - this.home.elev < 2200;
  }
  runwayFree(except) {
    if (this.playerOnRunway()) return false;
    for (const a of this.list_) {
      if (a === except) continue;
      if (['lineup', 'takeoff', 'rollout', 'landing'].includes(a.state)) return false;
      if (a.state === 'final' && a.distThr < 4.5 * NM) return false;
    }
    return !this.atc?.runwayReservedForPlayer?.();
  }

  // ------------------------------------------------------------------ update
  update(dt, now) {
    const fm = this.sim.fm;
    this.checkT -= dt;
    if (this.checkT <= 0) {
      this.checkT = 5;
      // home airport: the nearest airport with stands within 12 km of the player
      const near = this.db.near(fm.lat, fm.lon, 12000).find(x => x.item.type < 2 || x.d < 4000);
      const apt = near?.item || null;
      if (apt !== this.home && (apt || distance(fm.lat, fm.lon, this.home?.lat ?? 0, this.home?.lon ?? 0) > 20000)) this.setHome(apt);
      if (this.home) { const w = this.weather.cfg; const r = this.db.activeRunway(this.home, w.windDir, w.windKt, 0); if (r) this.rwy = r; }
    }
    if (!this.home) return;
    // new movements
    this.spawnT -= dt;
    if (this.spawnT <= 0 && this.runwayEnds()) {
      this.spawnT = this.cfg.interval * (0.6 + this.R() * 0.8);
      const moving = this.list_.filter(a => a.state !== 'parked').length;
      if (moving < 4) {
        const parked = this.list_.filter(a => a.state === 'parked' && a.waitT <= 0 && !a.done);
        if (this.R() < 0.5 && parked.length) this.depart(parked[Math.floor(this.R() * parked.length)]);
        else this.arrive();
      }
    }
    for (const a of this.list_) { a.waitT -= dt; this.step(a, dt); }
    this.list_ = this.list_.filter(a => { if (a.remove) { a.vis.destroy(); if (a.stand?.taken === a) a.stand.taken = null; } return !a.remove; });
    for (const a of this.list_) this.render(a, dt);
  }

  depart(a) {
    const e = this.runwayEnds(), G = this.L.graph;
    const hold = G.nodes.filter(n => n.hold && n.rw === e.rw.i).sort((x, y) => Math.abs(x.f - e.f0) - Math.abs(y.f - e.f0))[0];
    if (!hold || !a.stand) return;
    const path = findPath(G, a.stand.node, hold.id, true);
    if (!path) return;
    a.state = 'pushback'; a.engines = true; a.timer = 0;
    a.route = path; a.holdNode = hold;
    a.path = path.ids.slice(1).map(id => G.nodes[id].p);
    a.pushTo = [...a.stand.lead];
    this.atc?.chatter(a, 'ground', `${a.spoken}, request pushback and taxi.`, `${a.spoken}, pushback approved, taxi to holding point ${hold.name} runway ${e.rw.idents[e.fromA ? 0 : 1]} via ${path.names.join(' ') || 'the apron'}.`);
  }
  arrive() {
    const e = this.runwayEnds();
    if (!e) return;
    // keep spacing on final
    if (this.list_.some(a => a.state === 'final' && a.distThr > 6 * NM)) return;
    const fm = this.sim.fm;
    const spec = this.pickType(this.L);
    const a = this.add({ state: 'final', L: this.L, spec });
    const d = 11 * NM;
    a.p = [e.start[0] - e.u[0] * d, e.start[1] - e.u[1] * d];
    a.hdg = e.hdg; a.v = (spec.speeds.vref + 10) * KT; a.alt = Math.tan(3 * DEG) * d + 15; a.gear = 1; a.flaps = 1;
    a.distThr = d;
    // don't spawn on top of the player
    const [la, lo] = this.geo(a);
    if (distance(la, lo, fm.lat, fm.lon) < 3 * NM && Math.abs(fm.alt - this.home.elev * FT - a.alt) < 600) { a.remove = true; return; }
    this.atc?.chatter(a, 'tower', `Tower, ${a.spoken}, 10 mile final runway ${this.rwy.ident}.`, `${a.spoken}, continue approach runway ${this.rwy.ident}.`);
  }

  // follow a polyline on the ground; returns true at the end
  drive(a, dt, vmax) {
    const tgt = a.path[a.pi];
    if (!tgt) return true;
    const d = [tgt[0] - a.p[0], tgt[1] - a.p[1]], dist = Math.hypot(...d);
    const want = Math.atan2(d[0], d[1]);
    const next = a.path[a.pi + 1];
    let vt = vmax;
    if (next) { const turn = Math.abs(wrapPi(Math.atan2(next[0] - tgt[0], next[1] - tgt[1]) - want)); if (dist < 60) vt = Math.min(vt, vmax * (1 - turn / Math.PI * 0.8)); }
    else vt = Math.min(vt, Math.max(1, dist * 0.3));
    // stop for the player or other traffic ahead
    if (this.blockedAhead(a)) vt = 0;
    a.v += clamp(vt - a.v, -2 * dt, 1 * dt);
    const turnRate = clamp(wrapPi(want - a.hdg) * 1.5, -0.35, 0.35) * Math.min(1, a.v / 3 + 0.2);
    a.hdg = wrapPi(a.hdg + turnRate * dt);
    a.p[0] += Math.sin(a.hdg) * a.v * dt; a.p[1] += Math.cos(a.hdg) * a.v * dt;
    if (dist < Math.max(8, a.v * 2)) { a.pi++; if (a.pi >= a.path.length) return true; }
    return false;
  }
  blockedAhead(a) {
    const fm = this.sim.fm;
    const look = Math.max(40, a.spec.L * 1.5);
    const check = (q, r) => { const d = [q[0] - a.p[0], q[1] - a.p[1]]; const ahead = d[0] * Math.sin(a.hdg) + d[1] * Math.cos(a.hdg); const side = Math.abs(d[0] * Math.cos(a.hdg) - d[1] * Math.sin(a.hdg)); return ahead > 0 && ahead < look + r && side < r * 0.6 + 8; };
    if (fm.onGround && check(this.L.P.toLocal(fm.lat, fm.lon), this.sim.spec.L)) return true;
    for (const b of this.list_) if (b !== a && b.alt < 5 && b.state !== 'parked' && check(b.p, b.spec.L)) return true;
    return false;
  }

  step(a, dt) {
    const e = this.runwayEnds(), s = a.spec;
    a.timer += dt;
    switch (a.state) {
      case 'parked': a.v = 0; break;
      case 'pushback': {
        const d = [a.pushTo[0] - a.p[0], a.pushTo[1] - a.p[1]], dist = Math.hypot(...d);
        if (a.timer < 8) break; // doors closed, tug connected
        a.v = Math.min(1.5, dist * 0.4);
        a.p[0] += d[0] / (dist || 1) * a.v * dt; a.p[1] += d[1] / (dist || 1) * a.v * dt;
        if (dist < 1.5) {
          // swing the tail so the nose faces along the lane
          const n = a.path[0] || a.pushTo, want = Math.atan2(n[0] - a.p[0], n[1] - a.p[1]);
          a.hdg = wrapPi(a.hdg + clamp(wrapPi(want - a.hdg), -0.3 * dt, 0.3 * dt));
          if (Math.abs(wrapPi(want - a.hdg)) < 0.1) { a.state = 'taxi-out'; a.pi = 0; if (a.stand) a.stand.taken = null; a.stand = null; }
        }
        break;
      }
      case 'taxi-out':
        if (this.drive(a, dt, 9)) { a.state = 'holding'; a.v = 0; a.timer = 0; this.atc?.chatter(a, 'tower', `Tower, ${a.spoken}, holding point ${a.holdNode.name}, ready for departure.`, null); }
        break;
      case 'holding':
        a.v = 0;
        if (a.timer > 6 && this.runwayFree(a) && this.atc?.canDepart?.(a) !== false) {
          a.state = 'lineup'; a.timer = 0;
          const rwNode = this.L.graph.nodes.find(n => n.runway && n.rw === e.rw.i && Math.abs(n.f - a.holdNode.f) < 1e-6);
          const start = rwNode ? rwNode.p : e.start;
          a.path = [start, [start[0] + e.u[0] * 60, start[1] + e.u[1] * 60]]; a.pi = 0;
          this.atc?.chatter(a, 'tower', null, `${a.spoken}, wind ${this.weather.spokenWind().replace('wind ', '')}, runway ${this.rwy.ident}, cleared for takeoff.`);
        }
        break;
      case 'lineup':
        if (this.drive(a, dt, 6)) { a.state = 'takeoff'; a.timer = 0; }
        break;
      case 'takeoff': {
        const acc = s.engines.type === 'jet' ? 1.9 : 1.5;
        a.v += acc * dt;
        a.hdg = wrapPi(a.hdg + clamp(wrapPi(e.hdg - a.hdg), -0.05, 0.05) * dt * 4);
        if (a.v > s.speeds.vr * KT) a.pitch = Math.min(8 * DEG, a.pitch + 3 * DEG * dt);
        if (a.pitch > 6 * DEG) { a.vs = Math.min(a.vs + 2 * dt, a.v * Math.sin(7 * DEG)); a.alt += a.vs * dt; }
        if (a.alt > 30) { a.state = 'climb'; a.timer = 0; }
        a.p[0] += Math.sin(a.hdg) * a.v * dt; a.p[1] += Math.cos(a.hdg) * a.v * dt;
        break;
      }
      case 'climb': {
        if (a.alt > 120) a.gear = Math.max(0, a.gear - dt / 7);
        if (a.alt > 400) a.flaps = Math.max(0, a.flaps - dt / 20);
        a.v = Math.min(a.v + 0.8 * dt, (s.speeds.v2 + 60) * KT);
        a.vs = a.v * Math.sin(7 * DEG);
        a.alt += a.vs * dt;
        a.pitch = 9 * DEG;
        if (a.alt > 900 && !a.turnTo) a.turnTo = wrapPi(e.hdg + (this.R() - 0.5) * 2.4);
        if (a.turnTo !== undefined) { const err = wrapPi(a.turnTo - a.hdg); const rate = clamp(err, -0.05, 0.05); a.hdg = wrapPi(a.hdg + rate * dt); a.roll = Math.atan(a.v * rate / G0); }
        a.p[0] += Math.sin(a.hdg) * a.v * dt; a.p[1] += Math.cos(a.hdg) * a.v * dt;
        if (Math.hypot(...a.p) > 30 * NM || a.alt > 4500) a.remove = true;
        if (a.timer > 30 && !a.handed) { a.handed = true; this.atc?.chatter(a, 'tower', null, `${a.spoken}, contact departure, good day.`); }
        break;
      }
      case 'final': {
        const d = [e.start[0] - a.p[0], e.start[1] - a.p[1]];
        a.distThr = d[0] * e.u[0] + d[1] * e.u[1];
        const want = Math.atan2(e.start[0] + e.u[0] * 300 - a.p[0], e.start[1] + e.u[1] * 300 - a.p[1]);
        const corr = wrapPi(want - a.hdg);
        a.hdg = wrapPi(a.hdg + clamp(corr, -0.04, 0.04) * dt * 2); a.roll = clamp(corr * 3, -0.2, 0.2);
        const target = Math.tan(3 * DEG) * Math.max(0, a.distThr + 300) + 15;
        a.vs = clamp((target - a.alt) * 0.3 - a.v * Math.tan(3 * DEG), -8, 2);
        a.alt += a.vs * dt;
        a.v += clamp((s.speeds.vref + 5) * KT - a.v, -1, 1) * dt * 0.5;
        a.pitch = (s.L > 25 ? 2.5 : 3) * DEG; a.gear = 1; a.flaps = 1;
        a.p[0] += Math.sin(a.hdg) * a.v * dt; a.p[1] += Math.cos(a.hdg) * a.v * dt;
        // go around if the runway is blocked close in
        if (a.distThr < 1.2 * NM && a.distThr > 0.4 * NM && (this.playerOnRunway() && this.sim.fm.onGround || this.list_.some(b => b !== a && ['lineup', 'takeoff', 'rollout'].includes(b.state)))) {
          a.state = 'climb'; a.timer = 0; a.turnTo = e.hdg; this.atc?.chatter(a, 'tower', `${a.spoken}, going around.`, `${a.spoken}, roger, climb runway heading to 3000.`);
        } else if (a.alt < 15 && a.distThr < 0) a.state = 'landing';
        break;
      }
      case 'landing': {
        a.vs = -0.6 - a.alt * 0.12; a.alt = Math.max(0, a.alt + a.vs * dt);
        a.pitch = Math.min(5 * DEG, a.pitch + 1 * DEG * dt);
        a.p[0] += Math.sin(a.hdg) * a.v * dt; a.p[1] += Math.cos(a.hdg) * a.v * dt;
        if (a.alt <= 0.05) { a.alt = 0; a.state = 'rollout'; a.timer = 0; }
        break;
      }
      case 'rollout': {
        a.pitch = Math.max(a.rest.pitch, a.pitch - 2 * DEG * dt);
        const dec = a.v > 30 * KT ? 2.4 : 1.0;
        a.v = Math.max(10 * KT, a.v - dec * dt);
        a.hdg = wrapPi(a.hdg + clamp(wrapPi(e.hdg - a.hdg), -0.05, 0.05) * dt * 4);
        a.p[0] += Math.sin(a.hdg) * a.v * dt; a.p[1] += Math.cos(a.hdg) * a.v * dt;
        a.flaps = Math.max(0, a.flaps - dt / 15);
        if (a.v < 30 * KT) {
          // first runway exit ahead of us
          const G = this.L.graph;
          const ahead = G.nodes.filter(n => n.runway && n.rw === e.rw.i).map(n => ({ n, d: (n.p[0] - a.p[0]) * e.u[0] + (n.p[1] - a.p[1]) * e.u[1] })).filter(x => x.d > 20).sort((x, y) => x.d - y.d);
          const stand = this.L.stands.filter(st => !st.taken && standFits(st, a.spec) && !this.playerNear(st.p, 50)).sort(() => this.R() - 0.5)[0];
          for (const { n } of ahead) {
            const path = stand && findPath(G, n.id, stand.node, true);
            if (path && path.ids.length > 1) {
              a.state = 'taxi-in'; a.path = [n.p, ...path.ids.slice(1, -1).map(id => G.nodes[id].p), standPose(stand, a.spec).p]; a.pi = 0; a.stand = stand; stand.taken = a;
              this.atc?.chatter(a, 'ground', `Ground, ${a.spoken}, clear of the runway.`, `${a.spoken}, taxi to stand ${stand.name} via ${path.names.join(' ') || 'the apron'}.`);
              break;
            }
          }
          if (a.state === 'rollout' && !ahead.length) a.remove = true;
        }
        break;
      }
      case 'taxi-in':
        if (this.drive(a, dt, 9)) {
          a.state = 'parked'; a.v = 0; a.done = true; a.engines = false; a.waitT = 300 + this.R() * 600;
          a.p = [...standPose(a.stand, a.spec).p]; a.hdg = a.stand.hdg;
        }
        break;
    }
    if (a.alt <= 0.01 && a.state !== 'climb' && a.state !== 'final' && a.state !== 'landing' && a.state !== 'takeoff') { a.pitch = a.rest.pitch; a.roll = 0; }
    if (a.state === 'takeoff' && a.alt <= 0.01) a.pitch = Math.max(a.pitch, a.rest.pitch);
  }
  // The full animated model near the camera (and for aircraft on the move within a mile and a half);
  // the far-view one, a few draw calls instead of a hundred, for everything else
  detailFor(a) {
    if (!a.ecef) return;
    const d = Cesium.Cartesian3.distance(this.viewer.camera.positionWC, a.ecef);
    const lim = a.state !== 'parked' ? 2500 : 70 + a.spec.L * 1.5;
    a.vis.setDetail(a.vis.detail ? d < lim * 1.35 : d < lim);
  }
  playerNear(p, r) { const q = this.L.P.toLocal(this.sim.fm.lat, this.sim.fm.lon); return Math.hypot(q[0] - p[0], q[1] - p[1]) < r; }

  render(a, dt) {
    const moving = a.state !== 'parked';
    // A parked aircraft that is drawn with its far-view model does not change: place it twice a second
    // (the ground height under it can still refine) instead of every frame
    a.renderT = (a.renderT ?? 0) - dt;
    if (!moving && a.renderH != null && !a.vis.detail && a.renderT > 0) { a.vis.t += dt; this.detailFor(a); return; }
    a.renderT = 0.5;
    const [lat, lon] = this.geo(a);
    const gh = this.terrainH(lat, lon) ?? this.home.elev * FT + this.sim.geoid;
    const ground = a.alt < 0.5 && !['final', 'landing'].includes(a.state);
    const alt = gh + (ground ? a.rest.d : a.rest.d + a.alt);
    a.renderH = alt;
    a.ecef = Cesium.Cartesian3.fromRadians(lon, lat, alt, undefined, a.ecef);
    this.detailFor(a);
    for (const pr of a.props) { pr.rpm = a.engines ? (a.v > 20 ? 2000 : 1100) : 0; pr.angle = (pr.angle + pr.rpm / 60 * 2 * Math.PI * dt) % (2 * Math.PI); }
    const air = a.alt > 3;
    a.vis.update({
      lat, lon, alt, q: qFromEuler(a.hdg, a.pitch, a.roll), gearPos: a.gear, flapFrac: a.flaps * (a.state === 'final' || a.state === 'landing' ? 0.9 : 0.4),
      gearCompress: a.spec.gear.legs.map(() => air ? 0 : 0.45), steer: 0, props: a.props,
      engines: a.spec.engines ? Array.from({ length: a.spec.engines.count }, () => ({ n1: a.engines ? (a.v > 20 ? 85 : 22) : 0, n2: a.engines ? 60 : 0, rpm: a.engines ? (a.v > 20 ? 2000 : 1100) : 0, running: !!a.engines, reverse: a.state === 'rollout' ? 1 : 0 })) : [],
      onGround: !air, gs: a.v || 0,
      lights: { beacon: a.engines || moving, strobe: ['lineup', 'takeoff', 'climb', 'final', 'landing', 'rollout'].includes(a.state), nav: true, landing: air || a.state === 'takeoff' || a.state === 'rollout' },
    }, dt);
  }
}
