// Real airport surfaces for the big airports: pavement outlines (taxiways, aprons, holding bays,
// with their holes), painted lines (taxi centrelines, edge lines, hold-short markings) with their
// lights, and taxiway signs, from the X-Plane scenery gateway data in FlightGear's apt.dat
// (GPL v2, see public/data/ap/README.md).
//   node scripts/build-airports.mjs /path/to/apt.dat.gz [maxAirports]
// Writes public/data/ap/<ICAO>.json and public/data/ap/index.json. Coordinates are decimetres
// east/north of the airport reference point in public/data/airports.json (the projection the
// layouts use), delta-encoded along each ring or line to keep the files small:
//   { p: [[surface, ring, hole...]], l: [[line, light, closed, nodes]], s: [[x, y, hdg, text]] }
// A ring or line is a flat list of nodes, each [dx, dy] or, for a curve, [dx, dy, cdx, cdy] where
// the control point is relative to its node. Nodes are written as arrays so curves stay curves.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const src = process.argv[2], max = +(process.argv[3] || 1e9);
if (!src) { console.error('usage: node scripts/build-airports.mjs <apt.dat.gz> [maxAirports]'); process.exit(1); }
const out = path.resolve('public/data/ap');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const DEG = Math.PI / 180, R = 6371000;
const db = JSON.parse(fs.readFileSync('public/data/airports.json', 'utf8'));
// large and medium airports that have a real ground network (so stands and taxi routes line up
// with the pavement), large ones first
const gn = new Set(JSON.parse(fs.readFileSync('public/data/gn/index.json', 'utf8')));
const want = new Map();
for (const size of [0, 1]) for (const r of db) if (r[7] === size && gn.has(r[0]) && want.size < max) want.set(r[0], r);

const text = zlib.gunzipSync(fs.readFileSync(src)).toString('latin1');
const lines = text.split('\n');
let cur = null, apt = null, written = 0, bytes = 0;
const index = [];

function flush() {
  if (!cur || !apt) return;
  const { P } = apt;
  if (!cur.p.length && !cur.l.length) return;
  const body = JSON.stringify({ p: cur.p, l: cur.l, s: cur.s });
  fs.writeFileSync(path.join(out, apt.id + '.json'), body);
  index.push(apt.id); written++; bytes += body.length;
}
// one apt.dat node row -> { x, y, c: [cx, cy] | null, line, light, end: 'close' | 'end' | null }
function node(f) {
  const code = +f[0], bez = code === 112 || code === 114 || code === 116;
  const [x, y] = apt.P(+f[1], +f[2]);
  const c = bez ? apt.P(+f[3], +f[4]) : null;
  const rest = f.slice(bez ? 5 : 3).map(Number);
  const line = rest.find(v => v > 0 && v < 100) || 0, light = rest.find(v => v >= 100) || 0;
  return { x, y, c, line, light, end: code === 113 || code === 114 ? 'close' : code === 115 || code === 116 ? 'end' : null };
}
// delta-encoded node list
function enc(nodes) {
  const o = []; let px = 0, py = 0;
  for (const n of nodes) {
    const e = [n.x - px, n.y - py]; px = n.x; py = n.y;
    if (n.c) e.push(n.c[0] - n.x, n.c[1] - n.y);
    o.push(e);
  }
  return o;
}

let mode = null, ring = [], rings = [], surf = 0, feat = [];
const endPav = () => { if (mode === 'pav' && rings.length && surf !== 15) cur.p.push([surf, ...rings.map(enc)]); rings = []; ring = []; };
for (const raw of lines) {
  const f = raw.trim().split(/\s+/); if (!f[0]) continue;
  const code = +f[0];
  if (code === 1 || code === 16 || code === 17 || code === 99) {
    endPav(); mode = null;
    flush(); cur = null; apt = null;
    if (code === 99) break;
    const id = f[4], r = want.get(id);
    if (r && written < max) {
      const lat0 = r[4] * DEG, lon0 = r[5] * DEG, c = Math.cos(lat0);
      apt = { id, P: (la, lo) => [Math.round((lo * DEG - lon0) * R * c * 10), Math.round((la * DEG - lat0) * R * 10)] };
      cur = { p: [], l: [], s: [] };
    }
    continue;
  }
  if (!cur) continue;
  if (code === 110) { endPav(); mode = 'pav'; surf = +f[1]; continue; }
  if (code === 120) { endPav(); mode = 'lin'; feat = []; continue; }
  if (code === 130) { endPav(); mode = 'bnd'; continue; }
  if (code >= 111 && code <= 116) {
    if (mode === 'pav') {
      const n = node(f); ring.push(n);
      if (n.end) { if (ring.length > 2) rings.push(ring); ring = []; }
    } else if (mode === 'lin') {
      const n = node(f); feat.push(n);
      if (n.end) {
        // split the chain wherever the paint or the lights change; each run keeps its own end nodes
        const closed = n.end === 'close';
        let s = 0;
        for (let i = 1; i <= feat.length; i++) {
          const a = feat[s], b = feat[i];
          if (i === feat.length || b.line !== a.line || b.light !== a.light) {
            const run = feat.slice(s, Math.min(i + 1, feat.length));
            if (closed && i === feat.length && s === 0) run.push(feat[0]);
            if ((a.line || a.light) && run.length > 1) cur.l.push([a.line, a.light, 0, enc(run)]);
            s = i;
          }
        }
        feat = [];
      }
    }
    continue;
  }
  if (code === 20) { // taxiway sign: lat lon heading reserved size text
    endPav(); mode = null;
    const [x, y] = apt.P(+f[1], +f[2]);
    cur.s.push([x, y, Math.round(+f[3]), f.slice(6).join(' ')]);
    continue;
  }
  if (code < 110 || code > 130) { endPav(); mode = null; }
}
endPav(); flush();
fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(index));
console.log(written, 'airports,', (bytes / 1e6).toFixed(1), 'MB');
