// Aircraft definitions. Body frame: x forward, y right, z down; origin at the centre of gravity.
// `make()` derives inertia, gear springs and pitch trim from the headline numbers.
import { G0, DEG, KT } from './math.js';

const fan = (x, y, z, len, dia, extra = {}) => ({ kind: 'fan', x, y, z, len, dia, ...extra });
const prop = (x, y, z, len, dia, propDia, blades = 3, extra = {}) => ({ kind: 'prop', x, y, z, len, dia, propDia, blades, ...extra });

function make(s) {
  const a = s;
  a.mass.default ??= a.mass.empty + a.mass.payload + a.mass.fuel;
  const m = a.mass.default;
  const L = a.L, b = a.b;
  a.inertia ??= [m * (b * (a.rx ?? 0.27) / 2) ** 2, m * (L * (a.ry ?? 0.37) / 2) ** 2, m * (((b + L) / 2) * (a.rz ?? 0.46) / 2) ** 2];
  // gear: static load fractions from moment balance, stiffness so that the static compression = stroke*0.45
  const legs = a.gear.legs;
  const mains = legs.filter(l => !l.steer && !l.aux);
  const mainX = mains.reduce((s, l) => s + l.x, 0) / mains.length;
  const steer = legs.find(l => l.steer);
  const nMain = mains.length;
  let fracSteer = steer ? Math.abs(mainX) / Math.abs(steer.x - mainX) : 0;
  for (const l of legs) {
    const frac = l.aux ? 0.04 : l.steer ? fracSteer : (1 - fracSteer) / nMain;
    const load = Math.max(0.02, frac) * m * G0;
    l.stroke ??= a.gear.stroke ?? 0.35;
    l.k ??= load / (l.stroke * 0.45);
    l.c ??= 2 * 0.55 * Math.sqrt(l.k * load / G0);
    l.r ??= a.gear.wheelR ?? 0.5;
    l.z0 = l.z + l.stroke * 0.45; // uncompressed contact point
  }
  // aero defaults
  const ae = a.aero;
  ae.CLa ??= 5.2; ae.e ??= 0.8; ae.AR = b * b / a.S; ae.K = 1 / (Math.PI * ae.e * ae.AR);
  ae.alphaStall ??= ((ae.CLmax - ae.CL0) / ae.CLa) / DEG;
  // stall warning: fraction of CLmax short of the stall (stick shaker ~7% above VS; a light
  // aircraft's horn sounds 5-10 kt early)
  ae.stallWarn ??= a.mass.mtow < 6000 ? 0.2 : 0.13;
  ae.Cmq ??= -20; ae.Cma ??= -1.0; ae.Cmp ??= 0.6; ae.Cmtrim ??= 0.35;
  ae.Clb ??= -0.1; ae.Clp ??= -0.45; ae.Clr ??= 0.1; ae.Clc ??= 0.08;
  ae.Cnb ??= 0.12; ae.Cnr ??= -0.18; ae.Cnp ??= -0.03; ae.Cnc ??= 0.07; ae.Cnda ??= -0.006;
  ae.CYb ??= -0.6; ae.CYc ??= 0.15;
  ae.CDgear ??= 0.015; ae.CDspl ??= 0.06; ae.CLspl ??= -0.35;
  ae.mcrit ??= 0.75; ae.wavePeak ??= 0; // supersonic types set wavePeak
  // Cm0 so that the aircraft trims with neutral elevator at the reference speed (clean)
  const refRho = a.speeds.refRho ?? 0.55;
  const refV = a.speeds.refV ?? (a.speeds.cruise * KT * 0.85);
  const CLref = m * G0 / (0.5 * refRho * refV * refV * a.S);
  ae.Cm0 ??= -ae.Cma * ((CLref - ae.CL0) / ae.CLa);
  a.engines.list = a.engines.pos.map((p, i) => ({ i, pos: p }));
  a.flaps.forEach(f => { f.dCm ??= -0.08 * f.dCL; f.dAs ??= -1.5 * (f.dCL > 0 ? 1 : 0); });
  return a;
}

export const AIRCRAFT = [
  make({
    id: 'c172', name: 'Cessna 172S Skyhawk', short: 'C172', category: 'General aviation',
    desc: 'The classic four-seat trainer. Forgiving, slow and great for learning the basics.',
    law: 'direct', autopilot: true, apName: 'KAP 140', yawDamper: false,
    mass: { empty: 767, payload: 170, fuel: 110, mtow: 1157, fuelMax: 145 },
    S: 16.2, b: 11.0, c: 1.49, L: 8.28,
    aero: { CL0: 0.31, CLa: 4.8, CLmax: 1.55, CD0: 0.027, e: 0.74, Cma: -0.89, Cmq: -12.4, Cmp: 0.75, Cmtrim: 0.3,
      Clb: -0.09, Clp: -0.47, Clr: 0.096, Clc: 0.062, Cnb: 0.065, Cnr: -0.099, Cnc: 0.026, CYb: -0.39, CYc: 0.06, CDgear: 0, mcrit: 0.6 },
    flaps: [{ l: 'UP', deg: 0, dCL: 0, dCD: 0 }, { l: '10°', deg: 10, dCL: 0.25, dCD: 0.006 }, { l: '20°', deg: 20, dCL: 0.45, dCD: 0.02 }, { l: '30°', deg: 30, dCL: 0.62, dCD: 0.045 }],
    vfe: [999, 110, 85, 85],
    engines: { type: 'piston', count: 1, power: 134000, propDia: 1.93, pos: [[1.9, 0, 0.05]], tsfc: 0.08 / 1000 / 3600 * 1000, idle: 0.015 },
    gear: { retract: false, stroke: 0.18, wheelR: 0.25, legs: [{ name: 'nose', x: 1.2, y: 0, z: 1.25, steer: true, steerMax: 30 }, { name: 'L', x: -0.45, y: -1.12, z: 1.25, brake: 'L' }, { name: 'R', x: -0.45, y: 1.12, z: 1.25, brake: 'R' }] },
    body: [[-4.6, 0, -0.1, 'tail'], [0, -5.5, -0.9, 'wing'], [0, 5.5, -0.9, 'wing'], [2.3, 0, 0.95, 'prop']],
    speeds: { toFlaps: 1, vs: 48, vr: 55, vx: 62, vy: 74, vref: 65, cruise: 122, vne: 163, vno: 129, cruiseAlt: 6500, ceiling: 14000, refV: 55, refRho: 1.1 },
    eye: [0.6, -0.28, -0.55],
    sound: 'piston',
    model: {
      fus: { nose: 2.25, tail: -6.0, dia: 1.15, h: 1.35, noseLen: 1.4, tailLen: 3.6, upsweep: 0.3, prop: true },
      wing: { x: 0.7, z: -0.75, root: 1.63, tip: 1.13, span: 11.0, sweep: 0, dihedral: 1.7, high: true, strut: true },
      htail: { x: -4.4, z: -0.15, root: 1.4, tip: 0.9, span: 3.4, sweep: 5 },
      vtail: { x: -3.5, z: -0.45, root: 1.9, tip: 0.8, height: 1.5, sweep: 35 },
      engines: [prop(2.25, 0, 0.05, 0.1, 0.6, 1.93, 2, { spinner: true })],
      livery: { body: '#f4f4f1', stripe: '#b0242c', tail: '#b0242c', wing: '#f4f4f1' },
    },
  }),
  make({
    id: 'extra330', name: 'Extra 330LX', short: 'E330', category: 'Aerobatic',
    desc: 'Unlimited-class aerobatic monoplane. 400°/s roll rate, symmetric wing, inverted fuel system.',
    law: 'direct', autopilot: false, tailwheel: true,
    mass: { empty: 680, payload: 90, fuel: 60, mtow: 870, fuelMax: 90 },
    S: 10.7, b: 7.5, c: 1.43, L: 6.95, rx: 0.3,
    aero: { CL0: 0.0, CLa: 5.0, CLmax: 1.35, CD0: 0.026, e: 0.78, Cma: -0.55, Cmq: -11, Cmp: 1.0, Cmtrim: 0.25,
      Clb: -0.04, Clp: -0.5, Clr: 0.06, Clc: 0.22, Cnb: 0.08, Cnr: -0.12, Cnc: 0.06, CYb: -0.5, CYc: 0.1, CDgear: 0, mcrit: 0.6 },
    flaps: [{ l: '—', deg: 0, dCL: 0, dCD: 0 }], vfe: [999],
    engines: { type: 'piston', count: 1, power: 235000, propDia: 1.9, pos: [[1.75, 0, 0]], tsfc: 0.09 / 3600, idle: 0.015 },
    gear: { retract: false, stroke: 0.16, wheelR: 0.24, legs: [{ name: 'L', x: 0.55, y: -0.9, z: 1.12, brake: 'L' }, { name: 'R', x: 0.55, y: 0.9, z: 1.12, brake: 'R' }, { name: 'tail', x: -4.4, y: 0, z: 0.28, steer: true, steerMax: 25, r: 0.08 }] },
    body: [[1.9, 0, 0.88, 'prop'], [0, -3.75, 0.05, 'wing'], [0, 3.75, 0.05, 'wing']],
    speeds: { toFlaps: 0, vs: 55, vr: 60, vy: 90, vref: 75, cruise: 170, vne: 219, vno: 170, cruiseAlt: 4500, ceiling: 16000, refV: 70, refRho: 1.15 },
    eye: [-0.6, 0, -0.62],
    sound: 'piston',
    model: {
      fus: { nose: 1.8, tail: -5.15, dia: 0.95, h: 1.05, noseLen: 0.9, tailLen: 3.6, upsweep: 0.15, canopy: true, prop: true },
      wing: { x: 0.85, z: 0.15, root: 1.8, tip: 1.05, span: 7.5, sweep: 2, dihedral: 0 },
      htail: { x: -4.25, z: -0.05, root: 1.0, tip: 0.6, span: 3.1, sweep: 8 },
      vtail: { x: -3.9, z: -0.4, root: 1.3, tip: 0.6, height: 1.2, sweep: 20 },
      engines: [prop(1.8, 0, 0, 0.1, 0.5, 1.9, 3, { spinner: true })],
      livery: { body: '#f2f2f2', stripe: '#e2231a', tail: '#16233f', wing: '#e2231a' },
    },
  }),
  make({
    id: 'kingair', name: 'Beechcraft King Air 350i', short: 'B350', category: 'Turboprop',
    desc: 'Twin-turboprop business workhorse with a T-tail, pressurised cabin and full autopilot.',
    law: 'direct', autopilot: true, apName: 'Collins Pro Line', yawDamper: true,
    mass: { empty: 4100, payload: 700, fuel: 1300, mtow: 6800, fuelMax: 1630 },
    S: 28.8, b: 17.65, c: 1.75, L: 14.22,
    aero: { CL0: 0.3, CLa: 5.0, CLmax: 1.55, CD0: 0.022, e: 0.78, Cma: -0.95, Cmq: -18, Cmp: 0.7, Clc: 0.046, Cnc: 0.06, CDgear: 0.018, mcrit: 0.68 },
    flaps: [{ l: 'UP', deg: 0, dCL: 0, dCD: 0 }, { l: 'APPR', deg: 14, dCL: 0.35, dCD: 0.012 }, { l: 'DOWN', deg: 35, dCL: 0.75, dCD: 0.045 }],
    vfe: [999, 202, 158],
    engines: { type: 'turboprop', count: 2, power: 783000, propDia: 2.67, pos: [[2.6, -2.75, 0.25], [2.6, 2.75, 0.25]], tsfc: 0.32 / 1000 / 3600 * 1000, idle: 0.03 },
    gear: { retract: true, stroke: 0.25, wheelR: 0.33, legs: [{ name: 'nose', x: 4.47, y: 0, z: 1.75, steer: true, steerMax: 45 }, { name: 'L', x: -0.4, y: -2.77, z: 1.75, brake: 'L' }, { name: 'R', x: -0.4, y: 2.77, z: 1.75, brake: 'R' }] },
    body: [[-7.0, 0, 0.6, 'tail'], [0, -8.8, -0.1, 'wing'], [0, 8.8, -0.1, 'wing']],
    speeds: { toFlaps: 1, vs: 81, vr: 95, v2: 110, vy: 140, vref: 105, cruise: 300, vmo: 263, mmo: 0.58, cruiseAlt: 27000, ceiling: 35000 },
    eye: [5.1, -0.4, -0.35],
    sound: 'turboprop',
    model: {
      fus: { nose: 7.0, tail: -7.2, dia: 1.55, h: 1.7, noseLen: 2.4, tailLen: 5.2, upsweep: 0.35 },
      wing: { x: 1.5, z: 0.45, root: 2.6, tip: 1.0, span: 17.65, sweep: 4, dihedral: 6, winglet: 'small' },
      htail: { x: -6.6, z: -3.05, root: 1.6, tip: 0.9, span: 5.6, sweep: 18, ttail: true },
      vtail: { x: -5.2, z: -0.7, root: 2.8, tip: 1.6, height: 2.45, sweep: 40 },
      engines: [prop(3.6, -2.75, 0.2, 4.2, 0.75, 2.67, 4, { spinner: true }), prop(3.6, 2.75, 0.2, 4.2, 0.75, 2.67, 4, { spinner: true })],
      livery: { body: '#f7f7f7', stripe: '#1c2f5b', tail: '#1c2f5b', wing: '#ececec', accent: '#b89b5e' },
    },
  }),
  make({
    id: 'atr72', name: 'ATR 72-600', short: 'AT76', category: 'Regional turboprop',
    desc: 'High-wing regional turboprop. Short runways, short hops, big propellers.',
    law: 'direct', autopilot: true, yawDamper: true,
    mass: { empty: 13500, payload: 5500, fuel: 2000, mtow: 23000, fuelMax: 5000 },
    S: 61, b: 27.05, c: 2.3, L: 27.17,
    aero: { CL0: 0.32, CLa: 5.3, CLmax: 1.6, CD0: 0.026, e: 0.82, Cma: -1.0, Cmq: -20, Cmp: 0.65, Clc: 0.038, Cnc: 0.06, CDgear: 0.017, mcrit: 0.68 },
    flaps: [{ l: '0', deg: 0, dCL: 0, dCD: 0 }, { l: '15', deg: 15, dCL: 0.45, dCD: 0.015 }, { l: '30', deg: 30, dCL: 0.85, dCD: 0.045 }],
    vfe: [999, 185, 150],
    engines: { type: 'turboprop', count: 2, power: 2051000, propDia: 3.93, pos: [[3.2, -4.1, -1.3], [3.2, 4.1, -1.3]], tsfc: 0.3 / 1000 / 3600 * 1000, idle: 0.03 },
    gear: { retract: true, stroke: 0.3, wheelR: 0.45, legs: [{ name: 'nose', x: 10.35, y: 0, z: 2.14, steer: true, steerMax: 60 }, { name: 'L', x: -0.6, y: -1.92, z: 2.3, brake: 'L' }, { name: 'R', x: -0.6, y: 1.92, z: 2.3, brake: 'R' }] },
    body: [[-13.0, 0, 0.3, 'tail'], [0, -13.5, -1.9, 'wing'], [0, 13.5, -1.9, 'wing']],
    speeds: { toFlaps: 1, vs: 95, vr: 107, v2: 115, vy: 160, vref: 113, cruise: 275, vmo: 250, mmo: 0.55, cruiseAlt: 21000, ceiling: 25000 },
    eye: [11.3, -0.55, -0.6],
    sound: 'turboprop',
    model: {
      fus: { nose: 12.6, tail: -14.5, dia: 2.57, h: 2.7, noseLen: 3.4, tailLen: 7.5, upsweep: 0.8, sponsons: true },
      wing: { x: 2.3, z: -1.65, root: 2.6, tip: 1.6, span: 27.05, sweep: 3, dihedral: 2, high: true },
      htail: { x: -13.4, z: -6.6, root: 2.3, tip: 1.3, span: 7.3, sweep: 15, ttail: true },
      vtail: { x: -10.6, z: -1.2, root: 4.6, tip: 2.3, height: 5.4, sweep: 35 },
      engines: [prop(4.6, -4.1, -1.25, 5.8, 1.05, 3.93, 6, { spinner: true, under: true }), prop(4.6, 4.1, -1.25, 5.8, 1.05, 3.93, 6, { spinner: true, under: true })],
      livery: { body: '#f6f6f6', stripe: '#00a0b0', tail: '#00a0b0', wing: '#e8e8e8', accent: '#20335e' },
    },
  }),
  make({
    id: 'e175', autoland: true, name: 'Embraer E175', short: 'E175', category: 'Regional jet',
    desc: 'Popular 76-seat regional jet. Lively handling and a modern flight deck.',
    law: 'direct', autopilot: true, yawDamper: true,
    mass: { empty: 21890, payload: 7000, fuel: 5000, mtow: 38790, fuelMax: 9300 },
    S: 72.7, b: 26.0, c: 3.2, L: 31.68,
    aero: { CL0: 0.38, CLa: 5.3, CLmax: 1.55, CD0: 0.022, e: 0.78, Cma: -1.05, Cmq: -21, Cmp: 0.6, Clc: 0.04, Cnc: 0.07, mcrit: 0.77 },
    flaps: [{ l: '0', deg: 0, dCL: 0.00, dCD: 0 }, { l: '1', deg: 7, dCL: 0.30, dCD: 0.006 }, { l: '2', deg: 10, dCL: 0.45, dCD: 0.01 }, { l: '3', deg: 20, dCL: 0.60, dCD: 0.02 }, { l: '4', deg: 20, dCL: 0.70, dCD: 0.025 }, { l: '5', deg: 20, dCL: 0.85, dCD: 0.04 }, { l: 'FULL', deg: 35, dCL: 1.00, dCD: 0.06 }],
    vfe: [999, 230, 215, 200, 180, 180, 165],
    engines: { type: 'jet', count: 2, thrust: 63200, pos: [[2.5, -4.3, 1.4], [2.5, 4.3, 1.4]], tsfc: 1.75e-5, idleN1: 22, bypass: 'high' },
    gear: { retract: true, stroke: 0.32, wheelR: 0.5, legs: [{ name: 'nose', x: 10.8, y: 0, z: 3.0, steer: true, steerMax: 70 }, { name: 'L', x: -1.0, y: -2.9, z: 3.0, brake: 'L' }, { name: 'R', x: -1.0, y: 2.9, z: 3.0, brake: 'R' }] },
    body: [[-14.5, 0, 0.25, 'tail'], [0.5, -13.0, 0.4, 'wing'], [0.5, 13.0, 0.4, 'wing'], [2.8, -4.3, 2.4, 'engine'], [2.8, 4.3, 2.4, 'engine']],
    speeds: { toFlaps: 2, vs: 110, vr: 135, v2: 140, vref: 128, cruise: 450, vmo: 320, mmo: 0.82, cruiseAlt: 35000, ceiling: 41000 },
    eye: [13.0, -0.5, -0.5],
    sound: 'jet',
    model: {
      fus: { nose: 14.6, tail: -17.0, dia: 3.01, h: 3.35, noseLen: 4.0, tailLen: 8.5, upsweep: 1.0 },
      wing: { x: 4.6, z: 1.0, root: 5.6, tip: 1.3, span: 26.0, sweep: 26, dihedral: 5, winglet: 'sharklet' },
      htail: { x: -13.4, z: -0.35, root: 3.2, tip: 1.2, span: 10.0, sweep: 30, dihedral: 4 },
      vtail: { x: -11.2, z: -1.4, root: 5.0, tip: 2.0, height: 5.6, sweep: 40 },
      engines: [fan(4.6, -4.3, 1.55, 3.4, 1.55), fan(4.6, 4.3, 1.55, 3.4, 1.55)],
      livery: { body: '#f7f7f7', stripe: '#3a59a8', tail: '#3a59a8', wing: '#d5d8dc', belly: '#3a59a8' },
    },
  }),
  make({
    id: 'a320', autoland: true, name: 'Airbus A320neo', short: 'A20N', category: 'Airliner',
    desc: 'Fly-by-wire narrowbody. The only aircraft with the fully simulated cockpit and cold & dark start in Advanced mode.',
    law: 'airbus', autopilot: true, advanced: true, fbwProt: { bank: 67, pitchUp: 30, pitchDn: 15, nzMax: 2.5, nzMin: -1 },
    mass: { empty: 44300, payload: 13000, fuel: 7500, mtow: 79000, mlw: 67400, fuelMax: 18700 },
    S: 122.6, b: 35.8, c: 4.29, L: 37.57,
    aero: { CL0: 0.37, CLa: 5.4, CLmax: 1.6, CD0: 0.021, e: 0.8, Cma: -1.1, Cmq: -22, Cmp: 0.6, Clc: 0.075, Cnc: 0.07, mcrit: 0.79 },
    flaps: [{ l: '0', deg: 0, dCL: 0.00, dCD: 0 }, { l: '1', deg: 0, dCL: 0.28, dCD: 0.006 }, { l: '1+F', deg: 10, dCL: 0.45, dCD: 0.012 }, { l: '2', deg: 15, dCL: 0.62, dCD: 0.022 }, { l: '3', deg: 20, dCL: 0.78, dCD: 0.035 }, { l: 'FULL', deg: 35, dCL: 1.02, dCD: 0.058 }],
    vfe: [999, 230, 215, 200, 185, 177],
    engines: { type: 'jet', count: 2, thrust: 120600, pos: [[2.6, -5.75, 1.75], [2.6, 5.75, 1.75]], tsfc: 1.35e-5, idleN1: 19, bypass: 'high' },
    gear: { retract: true, stroke: 0.4, wheelR: 0.57, legs: [{ name: 'nose', x: 11.44, y: 0, z: 3.65, steer: true, steerMax: 75 }, { name: 'L', x: -1.1, y: -3.74, z: 3.65, brake: 'L' }, { name: 'R', x: -1.1, y: 3.74, z: 3.65, brake: 'R' }] },
    body: [[-15.0, 0, 0.85, 'tail'], [0, -17.9, 0.0, 'wing'], [0, 17.9, 0.0, 'wing'], [2.6, -5.75, 2.95, 'engine'], [2.6, 5.75, 2.95, 'engine']],
    speeds: { toFlaps: 2, vs: 120, vr: 145, v2: 150, vref: 135, cruise: 450, vmo: 350, mmo: 0.82, cruiseAlt: 36000, ceiling: 39800 },
    eye: [15.6, -0.55, -0.45],
    sound: 'jet',
    model: {
      fus: { nose: 17.3, tail: -20.3, dia: 3.95, h: 4.14, noseLen: 4.6, tailLen: 10.5, upsweep: 1.3, apu: true },
      wing: { x: 4.7, z: 1.25, root: 6.4, tip: 1.5, span: 35.8, sweep: 27, dihedral: 5.1, winglet: 'sharklet' },
      htail: { x: -14.6, z: -0.25, root: 3.7, tip: 1.4, span: 12.45, sweep: 32, dihedral: 6 },
      vtail: { x: -13.6, z: -1.7, root: 5.8, tip: 2.0, height: 6.2, sweep: 38 },
      engines: [fan(5.1, -5.75, 1.75, 4.3, 2.2), fan(5.1, 5.75, 1.75, 4.3, 2.2)],
      livery: { body: '#f8f8f8', stripe: '#0b3d91', tail: '#0b3d91', wing: '#d5d8dc', belly: '#e6e8ea', accent: '#e8a317' },
    },
  }),
  make({
    id: 'b738', autoland: true, name: 'Boeing 737-800', short: 'B738', category: 'Airliner',
    desc: 'The world\'s workhorse narrowbody. Conventional controls with a yaw damper and full autoflight.',
    law: 'direct', autopilot: true, yawDamper: true,
    mass: { empty: 41413, payload: 14000, fuel: 7500, mtow: 79010, mlw: 66360, fuelMax: 20800 },
    S: 124.6, b: 35.8, c: 3.96, L: 39.5,
    aero: { CL0: 0.38, CLa: 5.3, CLmax: 1.58, CD0: 0.0215, e: 0.79, Cma: -1.05, Cmq: -22, Cmp: 0.6, Clc: 0.041, Cnc: 0.07, mcrit: 0.78 },
    flaps: [{ l: 'UP', deg: 0, dCL: 0.00, dCD: 0 }, { l: '1', deg: 1, dCL: 0.25, dCD: 0.006 }, { l: '2', deg: 2, dCL: 0.32, dCD: 0.008 }, { l: '5', deg: 5, dCL: 0.45, dCD: 0.012 }, { l: '10', deg: 10, dCL: 0.55, dCD: 0.018 }, { l: '15', deg: 15, dCL: 0.65, dCD: 0.024 }, { l: '25', deg: 25, dCL: 0.80, dCD: 0.036 }, { l: '30', deg: 30, dCL: 0.92, dCD: 0.05 }, { l: '40', deg: 40, dCL: 1.05, dCD: 0.068 }],
    vfe: [999, 250, 250, 250, 210, 200, 190, 175, 162],
    engines: { type: 'jet', count: 2, thrust: 121400, pos: [[3.5, -4.9, 1.55], [3.5, 4.9, 1.55]], tsfc: 1.5e-5, idleN1: 21, bypass: 'high' },
    gear: { retract: true, stroke: 0.36, wheelR: 0.56, legs: [{ name: 'nose', x: 14.69, y: 0, z: 3.05, steer: true, steerMax: 78 }, { name: 'L', x: -1.1, y: -2.88, z: 3.25, brake: 'L' }, { name: 'R', x: -1.1, y: 2.88, z: 3.25, brake: 'R' }] },
    body: [[-17.0, 0, 0.2, 'tail'], [0, -17.9, 0.2, 'wing'], [0, 17.9, 0.2, 'wing'], [3.5, -4.9, 2.6, 'engine'], [3.5, 4.9, 2.6, 'engine']],
    speeds: { toFlaps: 3, vs: 120, vr: 148, v2: 155, vref: 142, cruise: 455, vmo: 340, mmo: 0.82, cruiseAlt: 35000, ceiling: 41000 },
    eye: [17.4, -0.55, -0.45],
    sound: 'jet',
    model: {
      fus: { nose: 18.8, tail: -20.7, dia: 3.76, h: 4.01, noseLen: 4.6, tailLen: 10.8, upsweep: 1.25 },
      wing: { x: 5.4, z: 1.2, root: 6.6, tip: 1.3, span: 34.3, sweep: 25, dihedral: 6, winglet: 'blended' },
      htail: { x: -15.2, z: -0.2, root: 3.8, tip: 1.3, span: 14.3, sweep: 30, dihedral: 7 },
      vtail: { x: -14.2, z: -1.6, root: 6.0, tip: 2.2, height: 6.9, sweep: 35, fillet: true },
      engines: [fan(6.0, -4.9, 1.6, 3.9, 1.85, { flatBottom: true }), fan(6.0, 4.9, 1.6, 3.9, 1.85, { flatBottom: true })],
      livery: { body: '#f6f6f6', stripe: '#1e2a52', tail: '#1e2a52', wing: '#c9ccd1', belly: '#1e2a52', accent: '#cf2e2e' },
    },
  }),
  make({
    id: 'b789', autoland: true, name: 'Boeing 787-9 Dreamliner', short: 'B789', category: 'Widebody',
    desc: 'Composite long-hauler with flexing raked wings and fly-by-wire controls.',
    law: 'airbus', autopilot: true, fbwProt: { bank: 67, pitchUp: 30, pitchDn: 15, nzMax: 2.5, nzMin: -1 },
    mass: { empty: 128850, payload: 30000, fuel: 50000, mtow: 254000, mlw: 192777, fuelMax: 101000 },
    S: 377, b: 60.1, c: 7.0, L: 62.8, rx: 0.3,
    aero: { CL0: 0.38, CLa: 5.6, CLmax: 1.55, CD0: 0.0185, e: 0.84, Cma: -1.1, Cmq: -24, Cmp: 0.55, Clc: 0.07, Cnc: 0.065, mcrit: 0.83 },
    flaps: [{ l: 'UP', deg: 0, dCL: 0.00, dCD: 0 }, { l: '1', deg: 1, dCL: 0.25, dCD: 0.006 }, { l: '5', deg: 5, dCL: 0.42, dCD: 0.012 }, { l: '15', deg: 15, dCL: 0.60, dCD: 0.022 }, { l: '20', deg: 20, dCL: 0.70, dCD: 0.03 }, { l: '25', deg: 25, dCL: 0.85, dCD: 0.042 }, { l: '30', deg: 30, dCL: 1.00, dCD: 0.058 }],
    vfe: [999, 255, 235, 215, 200, 185, 175],
    engines: { type: 'jet', count: 2, thrust: 320000, pos: [[6.0, -9.7, 2.4], [6.0, 9.7, 2.4]], tsfc: 1.35e-5, idleN1: 20, bypass: 'high' },
    gear: { retract: true, stroke: 0.5, wheelR: 0.65, legs: [{ name: 'nose', x: 24.09, y: 0, z: 4.9, steer: true, steerMax: 70 }, { name: 'L', x: -1.6, y: -4.47, z: 4.9, brake: 'L' }, { name: 'R', x: -1.6, y: 4.47, z: 4.9, brake: 'R' }] },
    body: [[-26.0, 0, 0.6, 'tail'], [0, -30, -0.8, 'wing'], [0, 30, -0.8, 'wing'], [6.0, -9.7, 4.2, 'engine'], [6.0, 9.7, 4.2, 'engine']],
    speeds: { toFlaps: 2, vs: 125, vr: 155, v2: 162, vref: 145, cruise: 488, vmo: 360, mmo: 0.9, cruiseAlt: 39000, ceiling: 43000 },
    eye: [27.7, -0.6, -0.7],
    sound: 'jet',
    model: {
      fus: { nose: 29.6, tail: -33.2, dia: 5.77, h: 5.97, noseLen: 7.0, tailLen: 17.0, upsweep: 1.9, smoothNose: true },
      wing: { x: 9.4, z: 1.8, root: 11.4, tip: 2.0, span: 60.1, sweep: 32, dihedral: 6.5, winglet: 'raked', flex: 1.2 },
      htail: { x: -25.0, z: -0.3, root: 6.2, tip: 2.2, span: 19.8, sweep: 34, dihedral: 7 },
      vtail: { x: -23.0, z: -2.6, root: 9.0, tip: 3.0, height: 9.8, sweep: 40 },
      engines: [fan(9.2, -9.7, 2.45, 7.0, 3.6, { chevrons: true }), fan(9.2, 9.7, 2.45, 7.0, 3.6, { chevrons: true })],
      livery: { body: '#fafafa', stripe: '#13315c', tail: '#13315c', wing: '#d0d4da', belly: '#dfe3e8', accent: '#4fa3d9' },
    },
  }),
  make({
    id: 'b744', autoland: true, name: 'Boeing 747-400', short: 'B744', category: 'Widebody',
    desc: 'Queen of the skies. Four engines, an upper deck and enormous momentum.',
    law: 'direct', autopilot: true, yawDamper: true,
    mass: { empty: 178756, payload: 50000, fuel: 90000, mtow: 396890, mlw: 285763, fuelMax: 173000 },
    S: 525, b: 64.4, c: 8.3, L: 70.6, rx: 0.3,
    aero: { CL0: 0.38, CLa: 5.5, CLmax: 1.6, CD0: 0.0172, e: 0.82, Cma: -1.15, Cmq: -25, Cmp: 0.55, Clc: 0.05, Cnc: 0.065, mcrit: 0.82 },
    flaps: [{ l: 'UP', deg: 0, dCL: 0.00, dCD: 0 }, { l: '1', deg: 1, dCL: 0.25, dCD: 0.006 }, { l: '5', deg: 5, dCL: 0.45, dCD: 0.012 }, { l: '10', deg: 10, dCL: 0.60, dCD: 0.02 }, { l: '20', deg: 20, dCL: 0.75, dCD: 0.03 }, { l: '25', deg: 25, dCL: 0.90, dCD: 0.045 }, { l: '30', deg: 30, dCL: 1.05, dCD: 0.062 }],
    vfe: [999, 280, 260, 240, 230, 205, 180],
    engines: { type: 'jet', count: 4, thrust: 252000, pos: [[9.0, -11.9, 2.6], [3.0, -21.0, 1.8], [3.0, 21.0, 1.8], [9.0, 11.9, 2.6]].sort((a, b) => a[1] - b[1]), tsfc: 1.55e-5, idleN1: 22, bypass: 'high' },
    gear: { retract: true, stroke: 0.5, wheelR: 0.62, legs: [{ name: 'nose', x: 23.85, y: 0, z: 5.6, steer: true, steerMax: 70 }, { name: 'WL', x: -0.31, y: -5.57, z: 5.6, brake: 'L' }, { name: 'WR', x: -0.31, y: 5.57, z: 5.6, brake: 'R' }, { name: 'BL', x: -3.69, y: -1.96, z: 5.6, brake: 'L' }, { name: 'BR', x: -3.69, y: 1.96, z: 5.6, brake: 'R' }] },
    body: [[-30, 0, 0.5, 'tail'], [-2, -32, -0.6, 'wing'], [-2, 32, -0.6, 'wing'], [9, -11.9, 4.5, 'engine'], [9, 11.9, 4.5, 'engine']],
    speeds: { toFlaps: 3, vs: 130, vr: 165, v2: 175, vref: 150, cruise: 490, vmo: 365, mmo: 0.92, cruiseAlt: 35000, ceiling: 45000 },
    eye: [31.0, -0.6, -3.2],
    sound: 'jet',
    model: {
      fus: { nose: 32.8, tail: -37.8, dia: 6.5, h: 7.85, noseLen: 8.0, tailLen: 18.5, upsweep: 2.2, hump: { start: 32.0, end: 9.0, h: 2.2 } },
      wing: { x: 12.0, z: 2.0, root: 15.0, tip: 3.0, span: 64.4, sweep: 37.5, dihedral: 7, winglet: 'canted' },
      htail: { x: -28.0, z: -0.6, root: 8.0, tip: 2.6, span: 22.2, sweep: 36, dihedral: 7 },
      vtail: { x: -25.6, z: -3.0, root: 11.0, tip: 3.8, height: 10.2, sweep: 45 },
      engines: [fan(12.4, -21.0, 1.9, 5.5, 2.75), fan(15.5, -11.9, 2.7, 5.5, 2.75), fan(15.5, 11.9, 2.7, 5.5, 2.75), fan(12.4, 21.0, 1.9, 5.5, 2.75)],
      livery: { body: '#f8f8f8', stripe: '#7b1e2b', tail: '#7b1e2b', wing: '#cfd3d8', belly: '#bfc4ca', accent: '#d4a53a' },
    },
  }),
  make({
    id: 'a388', autoland: true, name: 'Airbus A380-800', short: 'A388', category: 'Widebody',
    desc: 'The double-decker superjumbo. 575 tonnes at take-off, fly-by-wire, surprisingly docile.',
    law: 'airbus', autopilot: true, fbwProt: { bank: 67, pitchUp: 30, pitchDn: 15, nzMax: 2.5, nzMin: -1 },
    mass: { empty: 277000, payload: 60000, fuel: 110000, mtow: 575000, mlw: 394000, fuelMax: 254000 },
    S: 845, b: 79.75, c: 12.0, L: 72.72, rx: 0.32,
    aero: { CL0: 0.36, CLa: 5.4, CLmax: 1.55, CD0: 0.0158, e: 0.86, Cma: -1.1, Cmq: -26, Cmp: 0.55, Clc: 0.07, Cnc: 0.065, mcrit: 0.83 },
    flaps: [{ l: '0', deg: 0, dCL: 0.00, dCD: 0 }, { l: '1', deg: 0, dCL: 0.28, dCD: 0.006 }, { l: '1+F', deg: 8, dCL: 0.42, dCD: 0.012 }, { l: '2', deg: 17, dCL: 0.60, dCD: 0.022 }, { l: '3', deg: 26, dCL: 0.75, dCD: 0.034 }, { l: 'FULL', deg: 33, dCL: 0.98, dCD: 0.055 }],
    vfe: [999, 263, 222, 220, 196, 182],
    engines: { type: 'jet', count: 4, thrust: 310000, pos: [[10.0, -15.4, 2.7], [3.0, -25.7, 1.6], [3.0, 25.7, 1.6], [10.0, 15.4, 2.7]].sort((a, b) => a[1] - b[1]), tsfc: 1.45e-5, idleN1: 20, bypass: 'high' },
    gear: { retract: true, stroke: 0.55, wheelR: 0.7, legs: [{ name: 'nose', x: 28.35, y: 0, z: 6.4, steer: true, steerMax: 70 }, { name: 'WL', x: -0.35, y: -6.0, z: 6.4, brake: 'L' }, { name: 'WR', x: -0.35, y: 6.0, z: 6.4, brake: 'R' }, { name: 'BL', x: -3.65, y: -2.1, z: 6.4, brake: 'L' }, { name: 'BR', x: -3.65, y: 2.1, z: 6.4, brake: 'R' }] },
    body: [[-30, 0, 1.3, 'tail'], [-3, -39.8, -0.8, 'wing'], [-3, 39.8, -0.8, 'wing'], [10, -15.4, 4.8, 'engine'], [10, 15.4, 4.8, 'engine']],
    speeds: { toFlaps: 2, vs: 125, vr: 160, v2: 165, vref: 140, cruise: 488, vmo: 340, mmo: 0.89, cruiseAlt: 37000, ceiling: 43000 },
    eye: [30.0, -0.65, -1.6],
    sound: 'jet',
    model: {
      fus: { nose: 32.4, tail: -40.3, dia: 7.14, h: 8.41, noseLen: 7.4, tailLen: 19.0, upsweep: 2.5, doubleDeck: true },
      wing: { x: 15.0, z: 2.6, root: 17.5, tip: 4.0, span: 79.75, sweep: 33.5, dihedral: 5.6, winglet: 'fence' },
      htail: { x: -28.5, z: -0.8, root: 10.0, tip: 3.5, span: 30.4, sweep: 35, dihedral: 7 },
      vtail: { x: -25.4, z: -3.6, root: 13.0, tip: 4.5, height: 11.6, sweep: 40 },
      engines: [fan(14.0, -25.7, 1.7, 6.0, 3.3), fan(18.0, -15.4, 2.8, 6.0, 3.3), fan(18.0, 15.4, 2.8, 6.0, 3.3), fan(14.0, 25.7, 1.7, 6.0, 3.3)],
      livery: { body: '#fafafa', stripe: '#0e7c66', tail: '#0e7c66', wing: '#d2d6db', belly: '#e1e4e8', accent: '#c8a74a' },
    },
  }),
  make({
    id: 'f16', name: 'F-16C Fighting Falcon', short: 'F16', category: 'Military',
    desc: 'Relaxed-stability fly-by-wire fighter. 9 g, afterburner and a bubble canopy.',
    law: 'fighter', autopilot: true, apName: 'Attitude hold', fbwProt: { bank: 360, pitchUp: 90, pitchDn: 90, nzMax: 9, nzMin: -3, alpha: 25 },
    mass: { empty: 8573, payload: 1000, fuel: 3000, mtow: 19187, fuelMax: 3200 },
    S: 27.87, b: 9.96, c: 3.45, L: 15.06, rx: 0.3,
    aero: { CL0: 0.1, CLa: 4.6, CLmax: 1.7, alphaStall: 30, CD0: 0.019, e: 0.75, Cma: -0.15, Cmq: -5, Cmp: 0.5, Cmtrim: 0.1,
      Clb: -0.05, Clp: -0.35, Clr: 0.05, Clc: 0.12, Cnb: 0.15, Cnr: -0.35, Cnc: 0.05, CYb: -1.0, CYc: 0.1, mcrit: 0.88, wavePeak: 0.028, CDgear: 0.02 },
    flaps: [{ l: 'AUTO', deg: 0, dCL: 0, dCD: 0 }], vfe: [999],
    engines: { type: 'jet', count: 1, thrust: 76300, afterburner: 129000, pos: [[-4, 0, 0.1]], tsfc: 2.2e-5, tsfcAB: 5.5e-5, idleN1: 30, bypass: 'low' },
    gear: { retract: true, stroke: 0.25, wheelR: 0.36, legs: [{ name: 'nose', x: 2.76, y: 0, z: 1.95, steer: true, steerMax: 32 }, { name: 'L', x: -0.8, y: -1.21, z: 1.95, brake: 'L' }, { name: 'R', x: -0.8, y: 1.21, z: 1.95, brake: 'R' }] },
    body: [[-6.8, 0, 0.7, 'tail'], [0, -5.0, 0.2, 'wing'], [0, 5.0, 0.2, 'wing']],
    speeds: { toFlaps: 0, toPitch: 12, toThr: 0.92, vs: 130, vr: 150, vref: 145, cruise: 480, vmo: 800, mmo: 2.0, cruiseAlt: 30000, ceiling: 50000, refV: 200 },
    eye: [3.6, 0, -1.0],
    sound: 'fighter',
    model: {
      fus: { nose: 7.4, tail: -7.66, dia: 1.4, h: 1.6, noseLen: 4.2, tailLen: 2.0, upsweep: 0, canopy: 'bubble', fighter: true },
      wing: { x: 1.8, z: 0.1, root: 5.4, tip: 1.0, span: 9.96, sweep: 40, dihedral: 0, lerx: true, missiles: true },
      htail: { x: -5.0, z: 0.1, root: 2.6, tip: 0.9, span: 5.6, sweep: 40, dihedral: -10, allMoving: true },
      vtail: { x: -4.6, z: -0.7, root: 3.6, tip: 1.0, height: 3.2, sweep: 47 },
      engines: [{ kind: 'nozzle', x: -6.8, y: 0, z: 0.05, len: 1.6, dia: 1.15, intake: { x: 2.4, z: 0.95 } }],
      livery: { body: '#a7aeb6', stripe: '#8f969e', tail: '#9aa1a9', wing: '#a0a7af', belly: '#b9bfc5' },
    },
  }),
  make({
    id: 'concorde', name: 'Aérospatiale/BAC Concorde', short: 'CONC', category: 'Supersonic',
    desc: 'Mach 2.04 at 60,000 ft. Ogival delta, reheat for take-off and transonic push, droop nose.',
    law: 'direct', autopilot: true, yawDamper: true, droopNose: true, tailless: true,
    mass: { empty: 78700, payload: 11000, fuel: 40000, mtow: 185070, mlw: 111130, fuelMax: 95680 },
    S: 358.25, b: 25.6, c: 17.2, L: 61.66, rx: 0.2, ry: 0.32,
    aero: { CL0: 0.0, CLa: 3.0, CLmax: 1.2, alphaStall: 23, CD0: 0.0085, e: 0.5, Cma: -0.18, Cmq: -1.8, Cmp: 0.14, Cmtrim: 0.08,
      Clb: -0.06, Clp: -0.25, Clr: 0.03, Clc: 0.015, Cnb: 0.11, Cnr: -0.22, Cnc: 0.035, CYb: -0.55, CYc: 0.06, mcrit: 0.92, wavePeak: 0.013, CDgear: 0.008 },
    flaps: [{ l: '—', deg: 0, dCL: 0, dCD: 0 }], vfe: [999],
    engines: { type: 'jet', count: 4, thrust: 140000, afterburner: 169000, pos: [[-14, -6.2, 1.5], [-14, -3.6, 1.5], [-14, 3.6, 1.5], [-14, 6.2, 1.5]], tsfc: 2.9e-5, tsfcAB: 4.4e-5, idleN1: 30, bypass: 'turbojet' },
    gear: { retract: true, stroke: 0.4, wheelR: 0.58, legs: [{ name: 'nose', x: 16.28, y: 0, z: 6.36, steer: true, steerMax: 60 }, { name: 'L', x: -1.2, y: -3.74, z: 6.4, brake: 'L' }, { name: 'R', x: -1.2, y: 3.74, z: 6.4, brake: 'R' }, { name: 'tailwheel', x: -19.71, y: 0, z: 2.74, r: 0.2, stroke: 0.2, aux: true }] },
    body: [[-29.5, 0, 1.0, 'tail'], [-14, -12.8, 1.3, 'wing'], [-14, 12.8, 1.3, 'wing']],
    speeds: { toFlaps: 0, toPitch: 13.5, vs: 140, vr: 195, v2: 220, vref: 162, cruise: 1150, vmo: 530, mmo: 2.04, cruiseAlt: 55000, ceiling: 60000, refV: 280, refRho: 0.5 },
    eye: [23.8, -0.45, -0.6],
    sound: 'concorde',
    model: {
      fus: { nose: 27.8, tail: -33.9, dia: 2.88, h: 3.32, noseLen: 9.0, tailLen: 6.0, upsweep: 0.2, droop: true, slender: true },
      wing: { x: 10.5, z: 1.2, root: 33.0, tip: 2.0, span: 25.6, sweep: 64, dihedral: 0, ogee: true },
      htail: null,
      vtail: { x: -21.0, z: -1.4, root: 11.0, tip: 2.0, height: 8.2, sweep: 55 },
      engines: [{ kind: 'concorde', x: -5.5, y: -4.9, z: 1.85, len: 13.0, dia: 1.5, w: 4.6 }, { kind: 'concorde', x: -5.5, y: 4.9, z: 1.85, len: 13.0, dia: 1.5, w: 4.6 }],
      livery: { body: '#fbfbfb', stripe: '#1d3a7a', tail: '#1d3a7a', wing: '#f2f2f2', accent: '#c8102e' },
    },
  }),
];

export const byId = id => AIRCRAFT.find(a => a.id === id) || AIRCRAFT[0];
