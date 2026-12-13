// Headless flight-model checks: node scripts/fdm-test.mjs [aircraftId]
import { AIRCRAFT } from '../src/sim/aircraft.js';
import { FlightModel } from '../src/sim/fdm.js';
import { FCS } from '../src/sim/fcs.js';
import { Autopilot } from '../src/sim/autopilot.js';
import { DEG, FT, KT, NM, clamp, destination } from '../src/sim/math.js';

const only = process.argv[2];
const env = { wind: [0, 0, 0], ground: { h: 0, gN: 0, gE: 0, mu: 1 } };
const SUB = 4, DT = 1 / 60 / SUB;
const f1 = x => x.toFixed(1), f0 = x => Math.round(x);

function run(def) {
  const fm = new FlightModel(def), fcs = new FCS(fm), ap = new Autopilot(fm);
  fm.place({ lat: 0.7, lon: 0.1, heading: 0, groundH: 0 });
  fm.engines.forEach(e => e.setRunning(true));
  const nf = def.flaps.length - 1;
  fm.flapsLever = nf >= 4 ? 2 : nf >= 2 ? 1 : 0; fm.flapPos = fm.flapsLever;
  const inp = { pitch: 0, roll: 0, yaw: 0 };
  let t = 0, liftoff = null, rot = false, log = [], rotT;
  const TRACE = process.env.TRACE;
  let lastTr = -1;
  const frame = (fn) => { if (TRACE && Math.floor(t) !== lastTr) { lastTr = Math.floor(t); console.log(`t${lastTr} alt ${f0(fm.alt / FT)} agl ${f0(fm.agl / FT)} ias ${f0(fm.ias / KT)} pit ${f1(fm.pitch / DEG)} rol ${f1(fm.roll / DEG)} aoa ${f1(fm.alpha / DEG)} vs ${f0(fm.vs / FT * 60)} up ${fm.surf.up.toFixed(2)} ur ${fm.surf.ur.toFixed(2)} trim ${fm.trim.toFixed(2)} thr ${fm.engines[0].throttle.toFixed(2)} ${ap.engaged ? ap.lat + '/' + ap.vert : ''} q ${f1(fm.w[1] / DEG)} p ${f1(fm.w[0] / DEG)} gnd ${fm.onGround} ${fm.wow.map(Number).join('')}`); } for (let i = 0; i < SUB; i++) { fn && fn(); ap.update(DT, env); fcs.update(DT, inp, ap); if (ap.out.throttle !== undefined) fm.engines.forEach(e => e.throttle = ap.out.throttle); fm.step(DT, env); t += DT; } };
  // settle
  for (let i = 0; i < 120; i++) frame();
  const settleAlt = fm.alt, settlePitch = fm.pitch / DEG;
  const x0 = [fm.lat, fm.lon];
  fm.engines.forEach(e => e.throttle = def.engines.afterburner ? 1 : 1);
  for (let i = 0; i < 60 * 120 && !fm.crashed; i++) {
    frame(() => {
      if (fm.ias > def.speeds.vr * KT) rot = true;
      // rotate at ~3 deg/s towards 12.5 deg (8 deg on the ground to avoid a tail strike)
      const tgt = fm.onGround ? Math.min(8, (t - (rotT ??= t)) * 3) : Math.min(12.5, 8 + (t - rotT) * 1.5);
      inp.pitch = rot ? clamp((tgt - fm.pitch / DEG) * 0.25 - fm.w[1] / DEG * 0.12, -1, 1) : 0;
      if (def.tailwheel && !rot) inp.pitch = fm.ias > 30 * KT ? clamp((2 - fm.pitch / DEG) * 0.1 - fm.w[1] / DEG * 0.05, -0.6, 0.3) : -0.1;
      inp.yaw = clamp(-fm.heading * 8 - fm.w[2] * 3, -1, 1); fm.tiller = fm.onGround ? inp.yaw * 0.3 : 0;
      if (!fm.onGround && fm.agl > 3 && !liftoff) liftoff = { t, d: Math.hypot(fm.lat - x0[0], fm.lon - x0[1]) * 6371000, ias: fm.ias / KT, pitch: fm.pitch / DEG };
    });
    if (fm.agl > 400 * FT) break;
  }
  if (fm.tailStrike) console.log('  (tail strike)');
  if (fm.crashed) return console.log(def.id, 'CRASH on takeoff:', fm.crashed);
  fm.gearLever = 0;
  inp.pitch = 0; inp.yaw = 0;
  // autopilot climb
  ap.engage(true); ap.engageATHR(true); ap.lat = 'HDG'; ap.hdg = 90;
  ap.alt = Math.min(10000, def.speeds.ceiling * 0.6); ap.spd = Math.min(250, def.speeds.cruise * 0.7);
  if (!def.autopilot) { ap.engaged = true; ap.athr = true; }
  ap.vert = 'FLCH';
  let clbStart = { t, alt: fm.alt };
  let maxVs = 0, flapsUp = false;
  for (let i = 0; i < 60 * 600 && !fm.crashed; i++) {
    frame();
    if (fm.ias > (def.speeds.vref + 30) * KT && !flapsUp) { fm.flapsLever = 0; flapsUp = true; }
    maxVs = Math.max(maxVs, fm.vs);
    if (ap.vert === 'ALT' && Math.abs(fm.alt / FT - ap.alt) < 50 && Math.abs(fm.vs) < 1 && Math.abs(fm.ias / KT - ap.spd) < 5) break;
  }
  const clbTime = t - clbStart.t;
  const lvl = { alt: fm.alt / FT, ias: fm.ias / KT, hdg: fm.heading / DEG, thr: fm.engines[0].throttle, pitch: fm.pitch / DEG, trim: fm.trim, aoa: fm.alpha / DEG, up: fm.surf.up };
  // hold 30 s and check stability
  let dev = 0; for (let i = 0; i < 60 * 30; i++) { frame(); dev = Math.max(dev, Math.abs(fm.alt / FT - ap.alt)); }
  // roll rate test: disengage AP, full aileron 1.5 s
  ap.engage(false);
  let pmax = 0; inp.roll = 1;
  for (let i = 0; i < 90; i++) { frame(); pmax = Math.max(pmax, fm.w[0] / DEG); }
  inp.roll = -1; for (let i = 0; i < 60; i++) frame();
  inp.roll = 0; for (let i = 0; i < 240; i++) { frame(); inp.roll = clamp(-fm.roll / DEG * 0.05 - fm.w[0] * 0.5, -1, 1); }
  // stall test: wings level, idle, autopilot holds altitude until the wing stalls (or protections stop it)
  ap.engage(true); ap.athr = false; ap.lat = 'HDG'; ap.hdg = Math.round(fm.heading / DEG + 360) % 360; ap.vert = 'ALT'; ap.alt = Math.round(fm.alt / FT);
  // let the autopilot recover from the roll test (it can leave the aircraft diving) before idling
  for (let i = 0; i < 1800; i++) frame();
  fm.engines.forEach(e => e.throttle = 0);
  let vstall = null, minIas = 999;
  for (let i = 0; i < 60 * 150 && !fm.crashed; i++) {
    frame(() => fm.engines.forEach(e => e.throttle = 0));
    minIas = Math.min(minIas, fm.ias / KT);
    if (fm.stallSig > 0.5 && !vstall) { vstall = fm.ias / KT; break; }
    if (fm.vs < -15) break;
  }
  vstall ??= 'min ' + f0(minIas);
  console.log(`${def.id.padEnd(9)} settle pitch ${f1(settlePitch)}° | liftoff ${liftoff ? `${f0(liftoff.d)} m @ ${f0(liftoff.ias)} kt` : '-'} | clb max ${f0(maxVs / FT * 60)} fpm, to ${f0(ap.alt)} ft in ${f0(clbTime)} s | level: ias ${f0(lvl.ias)} thr ${lvl.thr.toFixed(2)} pitch ${f1(lvl.pitch)} aoa ${f1(lvl.aoa)} trim ${lvl.trim.toFixed(2)} up ${lvl.up.toFixed(2)} dev ${f0(dev)} ft | roll ${f0(pmax)}°/s | stall ${vstall === null ? '-' : typeof vstall === 'number' ? f0(vstall) : vstall} ${fm.crashed || ''}`);
  return { fm, fcs, ap };
}

// cruise performance at altitude
function cruise(def) {
  const fm = new FlightModel(def), fcs = new FCS(fm), ap = new Autopilot(fm);
  const alt = def.speeds.cruiseAlt * FT;
  fm.place({ lat: 0.7, lon: 0.1, alt, heading: 0, speed: def.speeds.cruise * KT * 0.98 });
  fm.engines.forEach(e => e.setRunning(true)); fm.gearLever = 0; fm.gearPos = 0;
  fm.engines.forEach(e => e.throttle = 0.8);
  ap.engaged = true; ap.athr = true; ap.vert = 'ALT'; ap.alt = def.speeds.cruiseAlt; ap.lat = 'HDG'; ap.hdg = 0;
  ap.spdManaged = false;
  // target: cruise TAS -> convert to IAS at this altitude
  fm.step(1e-4, env);
  ap.spd = fm.ias / KT;
  const inp = { pitch: 0, roll: 0, yaw: 0 };
  for (let i = 0; i < 60 * 120 * 4; i++) { ap.update(DT, env); fcs.update(DT, inp, ap); fm.engines.forEach(e => e.throttle = ap.out.throttle); fm.step(DT, env); if (fm.crashed) break; }
  console.log(`   cruise FL${f0(def.speeds.cruiseAlt / 100)}: TAS ${f0(fm.tas / KT)} kt M${fm.mach.toFixed(2)} thr ${fm.engines[0].throttle.toFixed(2)} N1 ${f0(fm.engines[0].n1)} aoa ${f1(fm.alpha / DEG)} ff ${f0(fm.fuelFlow * 3600)} kg/h alt ${f0(fm.alt / FT)} ${fm.crashed || ''}`);
}

// ILS autoland from 12 nm
function autoland(def) {
  if (!def.autopilot) return;
  const fm = new FlightModel(def), fcs = new FCS(fm), ap = new Autopilot(fm);
  const thr = { tlat: 0.7, tlon: 0.1, hdg: 0, elevFt: 0 };
  const [lat, lon] = destination(0.7, 0.1, Math.PI, 12 * NM);
  const nf = def.flaps.length - 1;
  fm.place({ lat, lon: lon + 0.00005, alt: 3000 * FT, heading: 10 * DEG, speed: (def.speeds.vref + 10) * KT });
  fm.engines.forEach(e => { e.setRunning(true); e.throttle = 0.5; });
  fm.flapsLever = def.autoland ? nf : Math.max(0, nf - 1); fm.flapPos = fm.flapsLever; fm.gearLever = 1; fm.spoilerArmed = true; fm.autobrake = 2;
  ap.ils = thr; ap.engaged = true; ap.athr = true; ap.spdManaged = true; ap.lat = 'HDG'; ap.hdg = 350; ap.vert = 'ALT'; ap.alt = 3000; ap.armApproach();
  const inp = { pitch: 0, roll: 0, yaw: 0 };
  let td = null;
  for (let i = 0; i < 60 * 600 * 4; i++) {
    ap.update(DT, env); fcs.update(DT, inp, ap);
    if (ap.out.throttle !== undefined) fm.engines.forEach(e => e.throttle = ap.out.throttle);
    if (ap.out.tiller !== undefined) fm.tiller = ap.out.tiller;
    fm.step(DT, env);
    if (process.env.TRACE && i % 240 === 0) console.log(`L${i / 240} alt ${f0(fm.alt / FT)} ias ${f0(fm.ias / KT)} tgt ${f0(ap.tgtIas || 0)} pit ${f1(fm.pitch / DEG)} rol ${f1(fm.roll / DEG)} aoa ${f1(fm.alpha / DEG)} vs ${f0(fm.vs / FT * 60)} up ${fm.surf.up.toFixed(2)} thr ${fm.engines[0].throttle.toFixed(2)} ${ap.lat}/${ap.vert} q ${f1(fm.w[1] / DEG)} loc ${ap.locDev?.toFixed(2)} gs ${f0(ap.gsDev ?? 0)} trim ${fm.trim.toFixed(2)}`);
    for (const e of fm.events.splice(0)) if (e.type === 'touchdown') td = e;
    if (fm.crashed || (fm.onGround && fm.gs < 3) || (!def.autoland && !ap.engaged)) break;
  }
  const along = (fm.lat - 0.7) * 6371000;
  console.log(`   autoland: ${td ? `TD ${f0(td.fpm)} fpm pitch ${f1(td.pitch)} ias ${f0(td.ias)}` : 'no TD'} stop ${f0(along)} m past thr, xte ${f1((fm.lon - 0.1) * 6371000 * Math.cos(0.7))} m ${fm.crashed || ''} modes ${ap.lat}/${ap.vert}`);
}

for (const def of AIRCRAFT) {
  if (only && def.id !== only) continue;
  try { if (!process.env.LAND) { run(def); cruise(def); } autoland(def); } catch (e) { console.log(def.id, 'ERROR', e.stack); }
}
