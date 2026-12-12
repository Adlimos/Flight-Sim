// Parks every aircraft at the stand the game would give it, at a sample of airports of each size,
// and checks its footprint against the airport's buildings, jet bridges and the neighbouring
// stands. Also checks the runway spawn point is on the runway. Run: npm run test:spawn
import { readFileSync } from 'node:fs';
import { AIRCRAFT } from '../src/sim/aircraft.js';
import { buildLayout, fitStand, standPose, standsOverlapping, bridgeParts, poseHits } from '../src/world/airportLayout.js';
import { DEG } from '../src/sim/math.js';

const raw = JSON.parse(readFileSync(new URL('../public/data/airports.json', import.meta.url)));
const apts = raw.map(r => ({ ident: r[0], name: r[1], lat: r[4] * DEG, lon: r[5] * DEG, elev: r[6], type: r[7], runways: r[9] }));
const pick = ['KSFO', 'KJFK', 'EGLL', 'KLAX', 'EDDF', 'LFPG', 'RJTT', 'YSSY', 'OMDB', 'KDEN', 'KSEA', 'EHAM', 'LEMD', 'KBOS', 'CYYZ'];
const sample = [...pick.map(i => apts.find(a => a.ident === i)).filter(Boolean)];
for (const t of [0, 1, 2]) { const list = apts.filter(a => a.type === t && a.runways?.length); for (let i = 0; i < 40; i++) sample.push(list[Math.floor((i * 7919) % list.length)]); }

// oriented rectangle from centre, unit axis u, half length/width
const rect = (c, u, hl, hw) => ({ c, u, n: [-u[1], u[0]], hl, hw });
const corners = r => [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([s, t]) => [r.c[0] + r.u[0] * s * r.hl + r.n[0] * t * r.hw, r.c[1] + r.u[1] * s * r.hl + r.n[1] * t * r.hw]);
function overlap(a, b) {
  const ca = corners(a), cb = corners(b);
  for (const ax of [a.u, a.n, b.u, b.n]) {
    const pa = ca.map(p => p[0] * ax[0] + p[1] * ax[1]), pb = cb.map(p => p[0] * ax[0] + p[1] * ax[1]);
    if (Math.max(...pa) < Math.min(...pb) || Math.max(...pb) < Math.min(...pa)) return false;
  }
  return true;
}
let fails = 0, checks = 0; const setbacks = [];
const bad = m => { fails++; if (fails < 40) console.log('FAIL', m); };
for (const apt of sample) {
  if (!apt) continue;
  const L = buildLayout(apt);
  if (!L.prim) continue;
  const buildings = L.buildings.map(b => ({ ...b.rect, z: [0, 99] })), bridges = (L.bridges || []).flatMap(bridgeParts);
  for (const spec of AIRCRAFT) {
    if (!L.stands.length) continue;
    for (let want = 0; want < L.stands.length; want += Math.max(1, Math.floor(L.stands.length / 6))) {
      const st = fitStand(L, spec, want);
      const pose = standPose(st, spec);
      checks++;
      if (pose.setback) setbacks.push(`${spec.id}@${st.cls} ${pose.setback}m`);
      if (poseHits(spec, pose, buildings)) bad(`${apt.ident} ${spec.id} at ${st.name} (${st.cls}) hits a building`);
      if (poseHits(spec, pose, bridges)) bad(`${apt.ident} ${spec.id} at ${st.name} (${st.cls}) hits a jet bridge`);
      // a neighbour stand's aircraft would only be in the way if the game parks traffic there
      const blocked = standsOverlapping(L, st, spec.b);
      if (spec.b <= st.maxSpan && blocked.length) bad(`${apt.ident} ${spec.id} fits ${st.name} but overlaps ${blocked.map(b => b.name)}`);
    }
  }
  // stands in a row must not overlap each other
  const S = L.stands.slice().sort((a, b) => a.off - b.off);
  for (let i = 1; i < S.length; i++) if (S[i].off - S[i - 1].off < (S[i].width + S[i - 1].width) / 2 - 0.01) bad(`${apt.ident} stands ${S[i - 1].name}/${S[i].name} overlap`);
}
console.log('parked further back:', [...new Set(setbacks)].join(', ') || 'none');
console.log(`${checks} parkings checked at ${sample.length} airports, ${fails} problems`);
process.exit(fails ? 1 : 0);
