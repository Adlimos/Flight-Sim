// Builds compact airport / runway / navaid datasets from OurAirports (public domain).
// Usage: node scripts/build-data.mjs <dir-with-csvs>
// CSVs: https://github.com/davidmegginson/ourairports-data
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2] || '.';
const out = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../public/data');

function parseCSV(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const head = rows.shift();
  return rows.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}
const read = f => parseCSV(fs.readFileSync(path.join(dir, f), 'utf8'));
const r5 = x => Math.round(x * 1e6) / 1e6;

const airports = read('airports.csv');
const runways = read('runways.csv');
const navaids = read('navaids.csv');
const freqs = read('frequencies.csv');

const HARD = /ASP|CON|PEM|BIT|TAR|ASF|PAV|ASPH|CONC|BRI|PSP/i;
const rwByApt = new Map();
for (const r of runways) {
  if (r.closed === '1') continue;
  const lat1 = +r.le_latitude_deg, lon1 = +r.le_longitude_deg, lat2 = +r.he_latitude_deg, lon2 = +r.he_longitude_deg;
  if (!r.le_latitude_deg || !r.he_latitude_deg || !isFinite(lat1) || !isFinite(lat2)) continue;
  if (/^H/.test(r.le_ident)) continue;
  const hard = HARD.test(r.surface);
  const surf = hard ? (/CON|PEM/i.test(r.surface) ? 1 : 0) : (/GRS|GRASS|TURF/i.test(r.surface) ? 2 : 3);
  const list = rwByApt.get(r.airport_ident) || [];
  list.push([r.le_ident, r5(lat1), r5(lon1), r.he_ident, r5(lat2), r5(lon2),
    +r.length_ft || 0, +r.width_ft || 0, surf, r.lighted === '1' ? 1 : 0,
    +r.le_displaced_threshold_ft || 0, +r.he_displaced_threshold_ft || 0,
    r.le_elevation_ft === '' ? null : +r.le_elevation_ft, r.he_elevation_ft === '' ? null : +r.he_elevation_ft]);
  rwByApt.set(r.airport_ident, list);
}
const fqByApt = new Map();
for (const f of freqs) {
  const t = f.type.toUpperCase();
  const key = /TWR|TOWER/.test(t) ? 'TWR' : /GND|GROUND/.test(t) ? 'GND' : /ATIS/.test(t) ? 'ATIS'
    : /APP|ARR/.test(t) ? 'APP' : /DEP/.test(t) ? 'DEP' : /CTR|CNTR|CENTER/.test(t) ? 'CTR' : /CTAF|UNIC/.test(t) ? 'CTAF' : /DEL|CLD|CLNC/.test(t) ? 'DEL' : null;
  if (!key) continue;
  const m = fqByApt.get(f.airport_ident) || {};
  if (!m[key]) m[key] = +f.frequency_mhz;
  fqByApt.set(f.airport_ident, m);
}

const outAirports = [];
const tcode = { large_airport: 0, medium_airport: 1, small_airport: 2 };
for (const a of airports) {
  const t = tcode[a.type];
  if (t === undefined) continue;
  const rws = rwByApt.get(a.ident);
  if (!rws || !rws.length) continue;
  // small airports: only paved runways >= 2500ft
  if (t === 2) {
    if (!rws.some(r => r[8] <= 1 && r[6] >= 2500)) continue;
  }
  if (t === 1 && !rws.some(r => r[6] >= 1500)) continue;
  outAirports.push([a.ident, a.name, a.municipality, a.iso_country, r5(+a.latitude_deg), r5(+a.longitude_deg),
    +a.elevation_ft || 0, t, a.iata_code || '', rws, fqByApt.get(a.ident) || {}]);
}
outAirports.sort((x, y) => x[7] - y[7] || x[0].localeCompare(y[0]));

const outNav = [];
for (const n of navaids) {
  if (!/VOR|NDB|TACAN/.test(n.type)) continue;
  outNav.push([n.ident, n.name, n.type, +n.frequency_khz || 0, r5(+n.latitude_deg), r5(+n.longitude_deg), n.iso_country]);
}
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'airports.json'), JSON.stringify(outAirports));
fs.writeFileSync(path.join(out, 'navaids.json'), JSON.stringify(outNav));
console.log('airports', outAirports.length, 'by type', [0, 1, 2].map(t => outAirports.filter(a => a[7] === t).length), 'navaids', outNav.length);
