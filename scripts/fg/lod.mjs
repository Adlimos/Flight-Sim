// Far-view (level of detail) copies of the shipped FlightGear aircraft, for parked and distant AI traffic.
//
//   node scripts/fg/lod.mjs [id ...]      (default: every public/models/*.glb with FlightGear animations)
//
// Each converted model is drawn as 50-150 separately animated parts, one draw call each, and its animation
// stack is evaluated every frame. A busy airport parks 50-90 of them, which was most of the frame time on
// the ground. The copy here is the same model frozen in its parked pose (gear down and compressed, surfaces
// neutral, engines off: the animation stack is evaluated once, here), hidden parts dropped, all parts
// merged into one mesh per material and simplified. Materials and images keep their order, so the
// livery image swaps (src/models/liveries.js, by image index) apply unchanged.
// Output: public/models/lod/<id>.glb
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { NodeIO, PropertyType } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize, flatten, join, weld, simplify, prune, quantize, meshopt, dedup } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptDecoder, MeshoptSimplifier } from 'meshoptimizer';
import { AIRCRAFT } from '../../src/sim/aircraft.js';
import { propValue, evalValue, evalCond } from '../../src/models/fgProps.js';

const DIR = 'public/models', OUT = DIR + '/lod';
const RATIO = { a320: 0.22, c172: 0.3, concorde: 0.3, kingair: 0.35 };

const mul4 = (a, b, o = new Array(16)) => {
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + i] * b[j * 4 + k]; o[j * 4 + i] = s; }
  return o;
};
const I4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function rotAbout(c, d, deg) {
  const a = deg * Math.PI / 180, s = Math.sin(a), co = Math.cos(a), t = 1 - co, [x, y, z] = d;
  const R = [t * x * x + co, t * x * y + s * z, t * x * z - s * y, 0, t * x * y - s * z, t * y * y + co, t * y * z + s * x, 0, t * x * z + s * y, t * y * z - s * x, t * z * z + co, 0, 0, 0, 0, 1];
  R[12] = c[0] - (R[0] * c[0] + R[4] * c[1] + R[8] * c[2]);
  R[13] = c[1] - (R[1] * c[0] + R[5] * c[1] + R[9] * c[2]);
  R[14] = c[2] - (R[2] * c[0] + R[6] * c[1] + R[10] * c[2]);
  return R;
}

await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
mkdirSync(OUT, { recursive: true });
const ids = process.argv.slice(2).length ? process.argv.slice(2) : readdirSync(DIR).filter(f => f.endsWith('.glb')).map(f => f.slice(0, -4));

for (const id of ids) {
  const spec = AIRCRAFT.find(a => a.id === id);
  const doc = await io.read(`${DIR}/${id}.glb`);
  const root = doc.getRoot();
  const fg = root.getExtras()?.fg || root.getAsset().extras?.fg;
  if (!fg || !spec) { console.log(id, 'skipped (no FlightGear animations or no spec)'); continue; }
  const triCount = () => root.listMeshes().reduce((s, m) => s + m.listPrimitives().reduce((t, p) => t + (p.getIndices()?.getCount() ?? 0) / 3, 0), 0);
  const before = { prims: root.listMeshes().reduce((s, m) => s + m.listPrimitives().length, 0), tris: triCount() };

  // the parked pose, as src/app/traffic.js draws a parked aircraft
  const legs = spec.gear.legs;
  const st = {
    gearPos: 1, flapFrac: 0, gearCompress: legs.map(() => 0.45), steer: 0, spoiler: 0, surf: { up: 0, ur: 0, uy: 0 },
    props: spec.engines.pos.map(() => ({ angle: 0, rpm: 0 })), onGround: true, gs: 0,
    engines: Array.from({ length: spec.engines.count }, () => ({ n1: 0, n2: 0, rpm: 0, running: false, reverse: 0 })),
    lights: { beacon: false, strobe: false, nav: true, landing: false },
    legs, fgGearOrder: fg.gearOrder, fgCompScale: fg.compScale, t: 0,
  };
  const cache = new Map();
  const get = p => { if (!cache.has(p)) cache.set(p, propValue(p, st, fg.overrides) ?? 0); return cache.get(p); };
  const mats = [], vis = [];
  fg.anims.forEach((a, i) => {
    switch (a.type) {
      case 'const': mats[i] = a.m; break;
      case 'rotate': mats[i] = rotAbout(a.center, a.axis, evalValue(a.v, get)); break;
      case 'translate': { const o = evalValue(a.v, get); mats[i] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, a.axis[0] * o, a.axis[1] * o, a.axis[2] * o, 1]; break; }
      case 'spin': mats[i] = rotAbout(a.center, a.axis, 0); break;
      case 'select': vis[i] = evalCond(a.cond, get); break;
    }
  });
  const byName = new Map(root.listNodes().map(n => [n.getName(), n]));
  let hidden = 0;
  for (const nd of fg.nodes) {
    const node = byName.get(nd.name);
    if (!node) continue;
    let M = I4, show = true;
    for (const i of nd.stack) { if (vis[i] === false) show = false; if (mats[i]) M = mul4(M, mats[i]); }
    if (!show) { node.dispose(); hidden++; continue; }
    node.setMatrix(mul4(M, node.getMatrix()));
  }
  root.setExtras({}); root.getAsset().extras = undefined;

  await doc.transform(
    dequantize(),
    flatten(),
    join({ keepMeshes: false, keepNamed: false }),
    weld(),
    simplify({ simplifier: MeshoptSimplifier, ratio: RATIO[id] ?? 0.4, error: 0.0012, lockBorder: false }),
    // keep every material, texture and image: the livery swaps address images by index
    prune({ propertyTypes: [PropertyType.NODE, PropertyType.MESH, PropertyType.PRIMITIVE, PropertyType.ACCESSOR, PropertyType.SKIN] }),
    dedup({ propertyTypes: [PropertyType.ACCESSOR, PropertyType.MESH] }),
    quantize({ pattern: /^(NORMAL|TEXCOORD_0)$/, quantizeNormal: 10, quantizeTexcoord: 12 }),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );
  const after = { prims: root.listMeshes().reduce((s, m) => s + m.listPrimitives().length, 0), tris: triCount() };
  const bytes = await io.writeBinary(doc);
  writeFileSync(`${OUT}/${id}.glb`, bytes);
  const imgs = root.listTextures().length;
  console.log(id.padEnd(9), `parts ${before.prims} -> ${after.prims}`, `triangles ${Math.round(before.tris)} -> ${Math.round(after.tris)}`, `hidden ${hidden}`, `images ${imgs}`, `${(bytes.length / 1024).toFixed(0)} KB (was ${(readFileSync(`${DIR}/${id}.glb`).length / 1024).toFixed(0)} KB)`);
}
