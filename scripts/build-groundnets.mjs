// Real parking positions and taxi networks for the airport database, from the FlightGear AI ground
// networks (generated from the X-Plane scenery gateway apt.dat, GPL v2):
//   git clone --depth 1 https://github.com/mherweg/airports /path/to/airports
//   node scripts/build-groundnets.mjs /path/to/airports
// Writes public/data/gn/<ICAO>.json for every airport in public/data/airports.json that has one,
// and public/data/gn/index.json (the list of idents), in a compact form:
//   { p: [[name, x, y, hdg×10, radius×10, type, airlines, pushNode]], n: [[x, y, onRunway]],
//     a: [[from, to, nameIndex (-1 none), pushback]], s: [names] }
// x / y are decimetres east / north of the airport reference point; node indices are into n, with
// the parkings first (node i is parking i).
import fs from 'node:fs';
import path from 'node:path';

const src = process.argv[2];
if (!src) { console.error('usage: node scripts/build-groundnets.mjs <airports repo>'); process.exit(1); }
const out = path.resolve('public/data/gn');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const DEG = Math.PI / 180, R = 6371000;
const db = JSON.parse(fs.readFileSync('public/data/airports.json', 'utf8'));
const byIdent = new Map(db.map(r => [r[0], r]));

// "N37 37.098" / "W122 22.851" -> decimal degrees
const coord = s => { const m = /^([NSEW])(\d+)\s+([\d.]+)$/.exec(s.trim()); if (!m) return NaN; const v = +m[2] + +m[3] / 60; return m[1] === 'S' || m[1] === 'W' ? -v : v; };
const attrs = tag => { const o = {}; for (const m of tag.matchAll(/(\w+)="([^"]*)"/g)) o[m[1]] = m[2]; return o; };
const TYPE = { gate: 'g', ga: 'a', cargo: 'c', 'mil-fighter': 'm', 'mil-cargo': 'm' };
const NOISE = /^(route|startup location.*|)$/i;

function* walk(dir) { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (e.name.startsWith('.')) continue; const p = path.join(dir, e.name); if (e.isDirectory()) yield* walk(p); else if (e.name.endsWith('.groundnet.xml')) yield p; } }

let n = 0, bytes = 0, withNet = 0;
const index = [];
for (const file of walk(src)) {
  const ident = path.basename(file).replace('.groundnet.xml', '');
  const apt = byIdent.get(ident);
  if (!apt) continue;
  const xml = fs.readFileSync(file, 'utf8');
  const lat0 = apt[4] * DEG, lon0 = apt[5] * DEG, c = Math.cos(lat0);
  const local = (la, lo) => [Math.round((lo * DEG - lon0) * R * c * 10), Math.round((la * DEG - lat0) * R * 10)];
  const map = new Map(); // xml index -> compact index
  const nodes = [], parks = [];
  for (const m of xml.matchAll(/<Parking\b[^>]*>/g)) {
    const a = attrs(m[0]); const la = coord(a.lat), lo = coord(a.lon);
    if (!isFinite(la) || !isFinite(lo)) continue;
    const [x, y] = local(la, lo);
    if (Math.abs(x) > 80000 || Math.abs(y) > 80000) continue; // not this airport
    let name = (a.name || '').trim(), num = (a.number || '').trim();
    if (/^startup location/i.test(name) || !name) name = num || 'P' + (parks.length + 1);
    else if (!/\d$/.test(name) && num) name = name + num;
    map.set(+a.index, nodes.length);
    nodes.push([x, y, 0]);
    parks.push({ name: name.slice(0, 12), x, y, hdg: Math.round((((+a.heading || 0) % 360) + 360) % 360 * 10), r: Math.round((+a.radius || 18) * 10), type: TYPE[a.type] || 'g', airlines: (a.airlineCodes || '').replace(/\s/g, '').slice(0, 60), push: a.pushBackRoute });
  }
  if (!parks.length) continue;
  for (const m of xml.matchAll(/<node\b[^>]*>/g)) {
    const a = attrs(m[0]); const la = coord(a.lat), lo = coord(a.lon);
    if (!isFinite(la) || !isFinite(lo)) continue;
    const [x, y] = local(la, lo);
    map.set(+a.index, nodes.length);
    nodes.push([x, y, a.isOnRunway === '1' ? 1 : 0]);
  }
  const names = [], nameIdx = new Map(), seen = new Set(), arcs = [];
  for (const m of xml.matchAll(/<arc\b[^>]*>/g)) {
    const a = attrs(m[0]);
    const u = map.get(+a.begin), v = map.get(+a.end);
    if (u === undefined || v === undefined || u === v) continue;
    const key = u < v ? u + ',' + v : v + ',' + u;
    if (seen.has(key)) continue; seen.add(key);
    const nm = (a.name || '').trim();
    let ni = -1;
    if (!NOISE.test(nm) && nm.length <= 6) { if (!nameIdx.has(nm)) { nameIdx.set(nm, names.length); names.push(nm); } ni = nameIdx.get(nm); }
    arcs.push([u, v, ni, a.isPushBackRoute === '1' ? 1 : 0]);
  }
  const p = parks.map(q => [q.name, q.x, q.y, q.hdg, q.r, q.type, q.airlines, q.push !== undefined && map.has(+q.push) ? map.get(+q.push) : -1]);
  const json = JSON.stringify({ p, n: nodes, a: arcs, s: names });
  fs.writeFileSync(path.join(out, ident + '.json'), json);
  index.push(ident);
  n++; bytes += json.length; if (arcs.length > 10) withNet++;
}
index.sort();
fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(index));
console.log(`${n} airports (${withNet} with taxi networks), ${(bytes / 1e6).toFixed(1)} MB`);
