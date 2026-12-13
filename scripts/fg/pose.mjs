// Poses a converted model (public/models/<id>.glb) with a sim state and lists the parts that move, with
// their centre and displacement (x forward, y left, z up). Used to check animation directions:
//   node scripts/fg/pose.mjs b738 '{"surf":{"up":1}}' 0.04   (pitch up: elevator trailing edges rise, dz > 0)
import { NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { propValue, evalValue, evalCond } from '../../src/models/fgProps.js';
import { AIRCRAFT } from '../../src/sim/aircraft.js';
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const id = process.argv[2], st0 = JSON.parse(process.argv[3] || '{}');
const doc = await io.read(`public/models/${id}.glb`);
const fg = doc.getRoot().getExtras().fg, spec = AIRCRAFT.find(a => a.id === id);
const st = { gearPos: 1, flapFrac: 0, spoiler: 0, surf: {}, engines: [{ n1: 0 }, { n1: 0 }], onGround: true, gs: 0, steer: 0, ...st0, legs: spec.gear.legs, fgGearOrder: fg.gearOrder };
const get = p => propValue(p, st, fg.overrides) ?? 0;
const mul4 = (a, b) => { const o = new Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; };
function rotAbout(c, d, deg) {
  const a = deg * Math.PI / 180, s = Math.sin(a), co = Math.cos(a), t = 1 - co, [x, y, z] = d;
  const R = [t * x * x + co, t * x * y + s * z, t * x * z - s * y, 0, t * x * y - s * z, t * y * y + co, t * y * z + s * x, 0, t * x * z + s * y, t * y * z - s * x, t * z * z + co, 0, 0, 0, 0, 1];
  R[12] = c[0] - (R[0] * c[0] + R[4] * c[1] + R[8] * c[2]); R[13] = c[1] - (R[1] * c[0] + R[5] * c[1] + R[9] * c[2]); R[14] = c[2] - (R[2] * c[0] + R[6] * c[1] + R[10] * c[2]);
  return R;
}
const I4 = [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
const mats = fg.anims.map(a => a.type === 'const' ? a.m : a.type === 'rotate' ? rotAbout(a.center, a.axis, evalValue(a.v, get)) : a.type === 'translate' ? (o => [1,0,0,0,0,1,0,0,0,0,1,0,a.axis[0]*o,a.axis[1]*o,a.axis[2]*o,1])(evalValue(a.v, get)) : null);
const nodes = Object.fromEntries(doc.getRoot().listNodes().map(n => [n.getName(), n]));
for (const nd of fg.nodes) {
  let M = I4; for (const i of nd.stack) if (mats[i]) M = mul4(M, mats[i]);
  const b = getBounds(nodes[nd.name]); const c = b.min.map((v, i) => (v + b.max[i]) / 2);
  const p = [0, 1, 2].map(r => M[r] * c[0] + M[4 + r] * c[1] + M[8 + r] * c[2] + M[12 + r]);
  const d = Math.hypot(...p.map((v, i) => v - c[i]));
  if (d > (+process.argv[4] || 0.3)) console.log(" ", nd.label.padEnd(22), "at", c.map(v=>v.toFixed(1)).join(",").padEnd(16), "d", (p[0]-c[0]).toFixed(2), (p[1]-c[1]).toFixed(2), (p[2]-c[2]).toFixed(2));
}
