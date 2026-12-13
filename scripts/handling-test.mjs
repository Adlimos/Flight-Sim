// Handling checks for every aircraft: node scripts/handling-test.mjs [aircraftId]
//  1. at rest, stick / rudder inputs must not move the aircraft (brakes on and off, calm and windy)
//  2. takeoff: with normal technique the nose comes up at VR and the aircraft is at about V2 by 35 ft;
//     full back stick held from brake release must not lift the nose much before VR
//  3. 1 g stall speeds clean and in the landing configuration, against VREF / 1.23
//  4. airspeed: IAS against an independent calculation; overspeed warning and structural limit
import { AIRCRAFT } from '../src/sim/aircraft.js';
import { Sim } from '../src/app/sim.js';
import { FlightModel } from '../src/sim/fdm.js';
import { FCS } from '../src/sim/fcs.js';
import { DEG, FT, KT, clamp } from '../src/sim/math.js';
import { atmosphere } from '../src/sim/atmosphere.js';

const only = process.argv[2];
const DT = 1 / 60;
const f0 = x => Math.round(x), f1 = x => x.toFixed(1);
const ground = () => ({ h: 0, gN: 0, gE: 0, mu: 1, grass: false });
const weatherOf = (wind = [0, 0, 0]) => ({ wind: () => wind, isaDev: 0, qnhPa: 101325, cfg: { qnh: 1013.25 }, mu: 1 });
const ctl = (o = {}) => ({ pitch: 0, roll: 0, yaw: 0, thrRate: 0, trimRate: 0, brake: 0, reverse: false, ...o });
let fails = 0;
const check = (ok, msg) => { if (!ok) { fails++; console.log('  FAIL ' + msg); } return ok; };

function parked(spec, { wind, brake = true, off = false } = {}) {
  const sim = new Sim(spec, { weather: weatherOf(wind) });
  sim.place({ lat: 0.7, lon: 0.1, heading: 0, groundH: 0, parked: brake });
  sim.on?.(() => {});
  if (off) sim.fm.engines.forEach(e => e.setRunning(false));
  for (let i = 0; i < 120; i++) sim.step(DT, ctl(), ground); // settle on the gear
  return sim;
}
const snap = s => ({ lat: s.fm.lat, lon: s.fm.lon, hdg: s.fm.heading, pitch: s.fm.pitch, roll: s.fm.roll });
const moved = (a, b) => ({ d: Math.hypot((b.lat - a.lat) * 6371000, (b.lon - a.lon) * 6371000 * Math.cos(a.lat)), hdg: Math.abs(b.hdg - a.hdg) / DEG, pitch: Math.abs(b.pitch - a.pitch) / DEG, roll: Math.abs(b.roll - a.roll) / DEG });

// 1. controls at rest
const STIR = (t, yaw = true) => { const k = Math.floor(t); return { pitch: [1, -1, 1, -1][k % 4], roll: [1, -1, -1, 1][k % 4], yaw: yaw ? [1, 1, -1, -1][k % 4] : 0 }; };
function atRest(spec) {
  const out = [];
  const cases = [
    ['brakes on, idle, calm', {}, true],
    ['brakes on, idle, 25 kt crosswind', { wind: [0, -25 * KT, 0] }, true],
    ['engines off, brakes off, calm', { brake: false, off: true }, true],
    ['engines off, parked, 20 kt headwind', { off: true, wind: [-20 * KT, 0, 0] }, true],
  ];
  for (const [label, opt, yaw] of cases) {
    // the same run twice: hands off, then with the stick and rudder stirred; the difference is the input's effect
    const runs = [false, true].map(stir => {
      const sim = parked(spec, opt);
      if (opt.brake === false) sim.fm.parkingBrake = false;
      if (opt.off) sim.fm.engines.forEach(e => e.setRunning(false));
      for (let i = 0; i < 60; i++) sim.step(DT, ctl(), ground);
      const a = snap(sim);
      for (let i = 0; i < 600; i++) sim.step(DT, ctl(stir ? STIR(i * DT, yaw) : {}), ground);
      return { m: moved(a, snap(sim)), end: snap(sim) };
    });
    const dx = moved(runs[0].end, runs[1].end);
    out.push(`${label}: ${dx.d.toFixed(2)} m, hdg ${f1(dx.hdg)}°, pitch ${f1(dx.pitch)}°, roll ${f1(dx.roll)}°`);
    // Light aircraft are the exception, as in reality: a 20 kt wind over the tail, or the propeller
    // slipstream of a single at idle, does move their elevator and ailerons enough to rock them
    // on the gear a little (why pilots hold the controls into wind and fit gust locks)
    const light = spec.mass.mtow < 10000 && (opt.wind || (!opt.off && spec.engines.count === 1 && spec.engines.type !== 'jet'));
    const tol = light ? { d: 0.1, ang: 4, hdg: 0.5 } : { d: 0.03, ang: 0.2, hdg: 0.2 };
    check(dx.d < tol.d && dx.hdg < tol.hdg && dx.pitch < tol.ang && dx.roll < tol.ang, `${spec.id} ${label}: stick / rudder at rest moved the aircraft (${dx.d.toFixed(2)} m, hdg ${f1(dx.hdg)}°, pitch ${f1(dx.pitch)}°, roll ${f1(dx.roll)}°)`);
    if (opt.brake !== false || (opt.off && !opt.wind)) check(runs[0].m.d < 0.03, `${spec.id} ${label}: the aircraft crept ${runs[0].m.d.toFixed(2)} m on its own`);
  }
  return out.join(' | ');
}

// 2. takeoff
function takeoffFlaps(spec) { return spec.speeds.toFlaps ?? 0; }
function takeoff(spec, technique) {
  const sim = new Sim(spec, { weather: weatherOf() });
  sim.place({ lat: 0.7, lon: 0.1, heading: 0, groundH: 0 });
  for (let i = 0; i < 120; i++) sim.step(DT, ctl({ brake: 1 }), ground);
  sim.fm.flapsLever = takeoffFlaps(spec); sim.fm.flapPos = sim.fm.flapsLever;
  sim.throttle = technique === 'full' ? 1 : (spec.speeds.toThr ?? 1);
  const fm = sim.fm, vr = spec.speeds.vr, theta0 = fm.pitch;
  let t = 0, noseUp = null, liftoff = null, at35 = null, rotT = null, maxPitch = 0, stick = 0.2;
  while (t < 120 && !fm.crashed) {
    let pitch = 0;
    if (technique === 'full') pitch = 1;
    else if (fm.ias / KT >= vr || rotT !== null) {
      rotT ??= t;
      // a pilot pulls to rotate at ~3 deg/s (a fighter pilot more briskly) and then holds the takeoff attitude
      const rr = spec.law === 'fighter' ? 5 : 3;
      const tp = spec.speeds.toPitch ?? (spec.L > 50 ? 12.5 : spec.L > 20 ? 15 : 10);
      const th = (fm.pitch - theta0) / DEG, q = fm.w[1] / DEG;
      const qt = clamp((tp - th) * 0.8, -rr, rr);
      stick = clamp(stick + DT * 0.25 * (qt - q), -1, 1);
      pitch = clamp(stick + 0.08 * (qt - q), -1, 1);
    }
    if (spec.tailwheel && technique !== 'full' && rotT === null) pitch = fm.ias > vr * 0.5 * KT ? -0.1 : 0;
    const yaw = clamp(-fm.heading * 8 - fm.w[2] * 3, -1, 1);
    if (process.env.TRACE && rotT !== null && !liftoff && Math.abs(t % 0.25) < DT) console.log(`    ias ${f1(fm.ias / KT)} th ${f1((fm.pitch - theta0) / DEG)} stick ${pitch.toFixed(2)} up ${fm.surf.up.toFixed(2)} cmd ${fm.cmd.up.toFixed(2)} wow ${fm.wow}`);
    sim.step(DT, ctl({ pitch, yaw }), ground); t += DT;
    const nose = spec.gear.legs.findIndex(l => l.steer && l.x > 0);
    if (noseUp === null && nose >= 0 && !fm.wow[nose] && fm.ias > 10 * KT) noseUp = fm.ias / KT;
    if (!liftoff && !fm.onGround && fm.agl > 0.3) liftoff = fm.ias / KT;
    if (!at35 && fm.agl > 35 * FT) { at35 = fm.ias / KT; break; }
    maxPitch = Math.max(maxPitch, fm.pitch / DEG);
  }
  return { noseUp, liftoff, at35, crashed: fm.crashed, tail: fm.tailStrike, maxPitch };
}

// 3. 1 g stall: level flight at idle, elevator holding altitude, until the wing stalls
function stall(spec, flapsIdx) {
  const sim = new Sim(spec, { weather: weatherOf() });
  const v0 = Math.max(spec.speeds.vref * 1.45, spec.speeds.vs * 1.6);
  sim.place({ lat: 0.7, lon: 0.1, heading: 0, groundH: 0, air: { altFt: 5000, kias: v0, gear: flapsIdx > 0, flaps: flapsIdx } });
  const fm = sim.fm, fcs = new FCS(fm), alt0 = fm.alt, h = 1 / 240;
  fm.engines.forEach(e => { e.throttle = 0; });
  let t = 0, warn = null, stalled = null, minIas = 999, maxAlpha = 0;
  while (t < 240 && !fm.crashed) {
    const gamma = Math.asin(clamp(fm.vs / Math.max(fm.tas, 1), -1, 1));
    const gcmd = clamp((alt0 - fm.alt) * 0.003, -0.04, 0.04);
    fm.cmd.up = fcs.pitchRate(clamp(0.8 * (gcmd - gamma), -0.05, 0.05), h, false);
    fm.cmd.ur = clamp(-fm.roll * 2 - fm.w[0] * 0.8, -1, 1); fm.cmd.uy = 0;
    fm.engines.forEach(e => { e.throttle = 0; });
    fm.step(h, { wind: [0, 0, 0], ground: { h: -5000, gN: 0, gE: 0, mu: 1 }, qnh: 101325 }); t += h;
    if (process.env.TRACE && Math.abs(t % 1) < h) console.log(`    t ${f0(t)} ias ${f1(fm.ias / KT)} a ${f1(fm.alpha / DEG)} vs ${f0(fm.vs / FT * 60)} up ${fm.cmd.up.toFixed(2)} warn ${fm.stallWarn} sig ${fm.stallSig.toFixed(2)}`);
    minIas = Math.min(minIas, fm.ias / KT); maxAlpha = Math.max(maxAlpha, fm.alpha / DEG);
    if (warn === null && fm.stallWarn) warn = fm.ias / KT;
    if (stalled === null && fm.stallSig > 0.5) { stalled = fm.ias / KT; break; }
  }
  // the 1 g stall speed is the lowest speed the wing could hold the aircraft up at
  return { warn, stalled: stalled && minIas, minIas, maxAlpha, prot: false };
}

// 4. airspeed and overspeed
function airspeed(spec) {
  const sim = new Sim(spec, { weather: weatherOf() });
  const vmo = spec.speeds.vmo ?? spec.speeds.vne;
  const altFt = Math.min(spec.speeds.cruiseAlt, 10000);
  sim.place({ lat: 0.7, lon: 0.1, heading: 0, groundH: 0, air: { altFt, kias: Math.min(vmo * 0.9, 250) } });
  sim.step(DT, ctl(), ground);
  const fm = sim.fm, atm = atmosphere(fm.alt, 0, 101325);
  // independent CAS from TAS (subsonic compressible flow)
  const p0 = 101325, rho0 = 1.225, a0 = 340.294;
  const qc = atm.p * (Math.pow(1 + 0.2 * (fm.tas / atm.a) ** 2, 3.5) - 1);
  const cas = a0 * Math.sqrt(5 * (Math.pow(qc / p0 + 1, 2 / 7) - 1));
  check(Math.abs(cas - fm.ias) / KT < 1.5, `${spec.id}: IAS ${f1(fm.ias / KT)} kt but CAS from TAS is ${f1(cas / KT)} kt`);
  const iasTxt = `IAS ${f1(fm.ias / KT)} / CAS ${f1(cas / KT)} kt`;
  // dive past VMO: the warning must come on just above it
  sim.place({ lat: 0.7, lon: 0.1, heading: 0, groundH: 0, air: { altFt, kias: vmo + 8 } });
  sim.step(DT, ctl(), ground);
  const warnOn = sim.overspeed;
  sim.place({ lat: 0.7, lon: 0.1, heading: 0, groundH: 0, air: { altFt, kias: vmo - 8 } });
  sim.step(DT, ctl(), ground);
  const warnOff = !sim.overspeed;
  check(warnOn && warnOff, `${spec.id}: overspeed warning ${warnOn ? '' : 'missing at VMO+8'}${warnOff ? '' : ' on below VMO'}`);
  // well past the dive speed the structure fails
  sim.place({ lat: 0.7, lon: 0.1, heading: 0, groundH: 0, air: { altFt, kias: vmo * 1.3 } });
  sim.step(DT, ctl(), ground);
  check(!!sim.fm.crashed, `${spec.id}: no structural failure at 1.3 VMO`);
  return `${iasTxt}, overspeed ${warnOn && warnOff ? 'ok' : 'wrong'}`;
}

for (const spec of AIRCRAFT) {
  if (only && spec.id !== only) continue;
  console.log(`${spec.id}`);
  console.log('  at rest: ' + atRest(spec));
  if (process.env.TO) { console.log(takeoff(spec, 'normal'), takeoff(spec, 'full')); continue; }
  if (process.env.STALL) { console.log(stall(spec, +process.env.STALL - 1)); continue; }
  const n = takeoff(spec, 'normal'), f = takeoff(spec, 'full');
  const { vr, v2 } = spec.speeds;
  console.log(`  takeoff (VR ${vr}${v2 ? ', V2 ' + v2 : ''}): nose up ${n.noseUp ? f0(n.noseUp) : '-'} kt, liftoff ${n.liftoff ? f0(n.liftoff) : '-'} kt, 35 ft at ${n.at35 ? f0(n.at35) : '-'} kt, max pitch ${f1(n.maxPitch)}°${n.tail ? ' TAIL STRIKE' : ''}${n.crashed ? ' CRASH ' + n.crashed : ''} | full back stick from brake release: nose up at ${f.noseUp ? f0(f.noseUp) : '-'} kt, liftoff ${f.liftoff ? f0(f.liftoff) : '-'} kt`);
  check(!n.crashed && n.at35, `${spec.id}: takeoff failed ${n.crashed || ''}`);
  if (!spec.tailwheel) {
    check(n.noseUp && n.noseUp >= vr - 3 && n.noseUp <= vr + 8, `${spec.id}: nose came up at ${n.noseUp && f0(n.noseUp)} kt with rotation at VR ${vr}`);
    // elevator authority on the roll: airliners do their elevator check at ~80 kt, so full back
    // stick can lift the nose a little under VR / 2, but not much earlier
    // (not for a delta like Concorde: its nose wheel carries only ~6% of the weight)
    // and a single-engine prop's slipstream lifts it at ~20-30 kt (the soft-field technique)
    const single = spec.engines.count === 1 && spec.engines.type !== 'jet';
    if (!spec.tailless) check(f.noseUp && f.noseUp >= vr * (single ? 0.3 : 0.45), `${spec.id}: full back stick lifts the nose at ${f.noseUp && f0(f.noseUp)} kt, well before VR ${vr}`);
  }
  check(n.liftoff && n.liftoff >= vr && n.liftoff <= (v2 ?? vr * 1.15) + 10, `${spec.id}: liftoff at ${n.liftoff && f0(n.liftoff)} kt (VR ${vr}${v2 ? ', V2 ' + v2 : ''})`);
  if (v2) check(n.at35 >= v2 - 4 && n.at35 <= v2 + 25, `${spec.id}: ${f0(n.at35)} kt at 35 ft, V2 is ${v2}`);
  check(!n.tail, `${spec.id}: tail strike with normal rotation`);
  const nf = spec.flaps.length - 1;
  const sc = stall(spec, 0), sl = stall(spec, nf);
  // airliners fly VREF = 1.23 VS (1 g); light aircraft approach at 1.3 VS0
  const vsLand = spec.speeds.vref / (spec.mass.mtow < 6000 ? 1.3 : 1.23);
  const fmt = s => s.prot ? `protected (min ${f0(s.minIas)} kt, alpha ${f1(s.maxAlpha)}°)` : s.stalled ? `${f0(s.stalled)} kt (warning at ${s.warn ? f0(s.warn) : '-'})` : `none, min ${f0(s.minIas)} kt`;
  console.log(`  stall clean ${fmt(sc)} | landing flaps ${fmt(sl)}, expected about ${f0(vsLand)} kt (VREF / ${spec.mass.mtow < 6000 ? '1.3' : '1.23'})`);
  for (const [s, cfg] of [[sc, 'clean'], [sl, 'landing']]) {
    if (s.prot) continue;
    check(s.stalled, `${spec.id}: no stall in the ${cfg} configuration (min ${f0(s.minIas)} kt)`);
    check(s.warn && s.warn - s.stalled >= 3, `${spec.id}: stall warning ${s.warn ? f0(s.warn - s.stalled) + ' kt' : 'missing'} before the ${cfg} stall`);
  }
  const vsRef = sl.prot ? sl.minIas : sl.stalled;
  if (vsRef && spec.flaps.length > 1) check(Math.abs(vsRef - vsLand) / vsLand < 0.12, `${spec.id}: landing-flap stall ${f0(vsRef)} kt, VREF ${spec.speeds.vref} implies ${f0(vsLand)}`);
  console.log('  airspeed: ' + airspeed(spec));
}
console.log(fails ? `${fails} problems` : 'all handling checks passed');
process.exitCode = fails ? 1 : 0;
