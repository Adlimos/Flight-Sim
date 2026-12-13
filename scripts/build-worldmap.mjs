// Builds public/data/world.json, the vector base map drawn under the world map, from Natural Earth
// (public domain, naturalearthdata.com) GeoJSON: land, lakes and land borders at 1:50m.
// usage: node scripts/build-worldmap.mjs <ne_50m_land> <ne_50m_lakes> <ne_50m_admin_0_boundary_lines_land> <out>
// Coordinates are Web-Mercator "zoom 0" pixels (0..256) times 128, rounded, simplified and delta-encoded.
import fs from 'fs';
const [land, lakes, borders, out] = process.argv.slice(2);
const Q = 128, TOL = 0.9; // tolerance in output units: under a screen pixel up to about zoom 7
const merc = ([lon, lat]) => {
  lat = Math.max(-85.05, Math.min(85.05, lat)) * Math.PI / 180;
  return [(lon / 360 + 0.5) * 256 * Q, (1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2 * 256 * Q];
};
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let md = 0, mi = -1;
    const [ax, ay] = pts[a], [bx, by] = pts[b], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy);
    for (let i = a + 1; i < b; i++) { const d = L > 1e-9 ? Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / L : Math.hypot(pts[i][0] - ax, pts[i][1] - ay); if (d > md) { md = d; mi = i; } }
    if (md > tol) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
function encode(line, closed) {
  let p = simplify(line.map(merc), TOL).map(([x, y]) => [Math.round(x), Math.round(y)]);
  if (closed && p.length < 4) return null;
  const o = [p[0][0], p[0][1]];
  for (let i = 1; i < p.length; i++) { const dx = p[i][0] - p[i - 1][0], dy = p[i][1] - p[i - 1][1]; if (dx || dy) o.push(dx, dy); }
  return o.length >= (closed ? 6 : 4) ? o : null;
}
const rings = (geo, closed) => {
  const res = [];
  for (const f of JSON.parse(fs.readFileSync(geo, 'utf8')).features) {
    const g = f.geometry; if (!g) continue;
    const lines = g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? g.coordinates.flat() : g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    for (const l of lines) { const e = encode(l, closed); if (e) res.push(e); }
  }
  return res;
};
const data = { q: Q, land: rings(land, true), lakes: rings(lakes, true), borders: rings(borders, false) };
fs.writeFileSync(out, JSON.stringify(data));
const n = k => data[k].reduce((s, r) => s + r.length / 2, 0);
console.log(`land ${data.land.length} rings ${n('land')} pts, lakes ${n('lakes')}, borders ${n('borders')}; ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
