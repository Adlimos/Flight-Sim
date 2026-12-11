// Airport / runway / navaid database built from OurAirports (public domain).
import { DEG, FT, distance, bearing, destination } from '../sim/math.js';
import { runwayEnd } from '../sim/flightplan.js';

export class AirportDB {
  async load(base = './data/') {
    const [a, n] = await Promise.all([fetch(base + 'airports.json').then(r => r.json()), fetch(base + 'navaids.json').then(r => r.json())]);
    this.airports = a.map(r => ({
      ident: r[0], name: r[1], city: r[2], country: r[3], lat: r[4] * DEG, lon: r[5] * DEG, elev: r[6], type: r[7], iata: r[8],
      runways: r[9], freq: r[10],
    }));
    this.byIdent = new Map(this.airports.map(x => [x.ident, x]));
    for (const x of this.airports) if (x.iata && !this.byIdent.has(x.iata)) this.byIdent.set('#' + x.iata, x);
    this.navaids = n.map(r => ({ ident: r[0], name: r[1], type: r[2], freq: r[3], lat: r[4] * DEG, lon: r[5] * DEG, country: r[6] }));
    // spatial grid (1 degree cells)
    this.grid = new Map();
    const put = (key, obj) => { let c = this.grid.get(key); if (!c) this.grid.set(key, c = { a: [], n: [] }); obj.ident.length && (obj.runways ? c.a : c.n).push(obj); };
    for (const x of this.airports) put(this.cell(x.lat, x.lon), x);
    for (const x of this.navaids) put(this.cell(x.lat, x.lon), x);
    return this;
  }
  cell(lat, lon) { return `${Math.floor(lat / DEG)},${Math.floor(lon / DEG)}`; }
  near(lat, lon, radiusM, kind = 'a') {
    const out = [];
    const span = Math.ceil(radiusM / 111000 / Math.max(0.2, Math.cos(lat))) + 1;
    const la = Math.floor(lat / DEG), lo = Math.floor(lon / DEG);
    for (let i = -Math.ceil(radiusM / 111000) - 1; i <= Math.ceil(radiusM / 111000) + 1; i++) for (let j = -span; j <= span; j++) {
      const c = this.grid.get(`${la + i},${((lo + j + 540) % 360) - 180}`);
      if (!c) continue;
      for (const x of c[kind]) { const d = distance(lat, lon, x.lat, x.lon); if (d <= radiusM) out.push({ item: x, d }); }
    }
    return out.sort((a, b) => a.d - b.d);
  }
  get(ident) { return this.byIdent.get(ident?.toUpperCase()) || this.byIdent.get('#' + ident?.toUpperCase()); }
  search(q, limit = 40) {
    q = q.trim().toUpperCase();
    if (!q) return this.airports.filter(a => a.type === 0).slice(0, limit);
    const res = [];
    for (const a of this.airports) {
      let s = 0;
      if (a.ident === q || a.iata === q) s = 100;
      else if (a.ident.startsWith(q) || (a.iata && a.iata.startsWith(q))) s = 60;
      else if (a.name.toUpperCase().includes(q)) s = 30;
      else if (a.city && a.city.toUpperCase().includes(q)) s = 25;
      if (s) res.push([s - a.type * 8, a]);
    }
    return res.sort((x, y) => y[0] - x[0]).slice(0, limit).map(x => x[1]);
  }
  findFix(ident, nearLat, nearLon) {
    ident = ident.toUpperCase();
    const apt = this.get(ident);
    let best = apt ? { ident: apt.ident, lat: apt.lat, lon: apt.lon, kind: 'apt', name: apt.name } : null;
    let bd = best ? distance(nearLat, nearLon, best.lat, best.lon) * 0.9 : Infinity;
    for (const n of this.navaids) {
      if (n.ident !== ident) continue;
      const d = distance(nearLat, nearLon, n.lat, n.lon);
      if (d < bd) { bd = d; best = { ident: n.ident, lat: n.lat, lon: n.lon, kind: n.type.includes('NDB') ? 'ndb' : 'vor', name: n.name, freq: n.freq }; }
    }
    return best;
  }
  // all usable runway ends of an airport, longest first
  runwayEnds(apt) {
    const out = [];
    for (const rw of apt.runways) for (const e of [0, 1]) { const r = runwayEnd(apt, rw, e); if (r.ident) out.push(r); }
    return out.sort((a, b) => b.len - a.len);
  }
  // best runway for the wind (deg from / kt)
  activeRunway(apt, windFrom = 0, windKt = 0, minLen = 0) {
    const ends = this.runwayEnds(apt).filter(r => r.surface <= 1 || apt.runways.every(x => x[8] > 1));
    const ok = ends.filter(r => r.len >= minLen);
    const list = ok.length ? ok : ends;
    let best = list[0], bs = -Infinity;
    for (const r of list) {
      const head = Math.cos(r.hdg - windFrom * DEG) * windKt;
      const s = head * 3 + r.len / 400;
      if (s > bs) { bs = s; best = r; }
    }
    return best;
  }
}
