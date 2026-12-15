// Runways are flat. The free elevation data is ~20 m a sample and picks up sea walls, buildings,
// embankments and plain noise, so a runway laid on it has humps, dips and a sideways tilt, and the
// aircraft bounces down it. Each runway gets one straight profile instead: level from side to side,
// along its length the best straight line through the elevation (a real runway's gentle slope, up
// to 1.5 %). The terrain is pinned to that profile across the runway and its shoulders and blends
// back into the real ground beyond, and the physics reads the very same heights, so the wheels sit
// on what is drawn.
import { DEG, FT, clamp } from '../sim/math.js';

const R = 6371000;
const SHOULDER = 15;   // m of flat ground either side of the runway edge
const BLEND = 70;      // m over which it eases back into the real terrain (sides and ends)
const MAX_SLOPE = 0.015;

let DB = null, rawAsync = null, resolveReady;
const ready = new Promise(r => { resolveReady = r; });
// db: the airport database; heightAsync(lat, lon): raw elevation (m), awaiting the data
export function initRunwayFlat(db, heightAsync) { DB = db; rawAsync = heightAsync; resolveReady(); }

const byApt = new Map(); // ident -> strips[] once fitted, or a promise while fitting
function stripsOf(apt) {
  const e = byApt.get(apt.ident);
  if (Array.isArray(e)) return e;
  if (!e) {
    const p = fitAirport(apt).then(s => { byApt.set(apt.ident, s); return s; }, () => { byApt.set(apt.ident, []); return []; });
    byApt.set(apt.ident, p);
  }
  return null;
}
async function stripsOfAsync(apt) {
  const e = byApt.get(apt.ident);
  if (Array.isArray(e)) return e;
  stripsOf(apt);
  return byApt.get(apt.ident);
}

async function fitAirport(apt) {
  const out = [];
  for (const rw of apt.runways || []) {
    if (rw[8] > 2) continue; // water, gravel and the like: left as they are
    const la0 = rw[1] * DEG, lo0 = rw[2] * DEG, la1 = rw[4] * DEG, lo1 = rw[5] * DEG;
    if (!isFinite(la0 + lo0 + la1 + lo1)) continue;
    // a local frame at the runway's start: x east, y north (m)
    const k = Math.cos(la0) * R;
    const bx = (lo1 - lo0) * k, by = (la1 - la0) * R, L = Math.hypot(bx, by);
    if (L < 100 || L > 6000) continue;
    const ux = bx / L, uy = by / L, hw = Math.max(9, (rw[7] || 100) * FT / 2);
    // elevation along the centreline and a third of the way out to each edge (median of the three)
    const n = Math.max(8, Math.min(60, Math.round(L / 40)));
    const S = await Promise.all(Array.from({ length: n + 1 }, async (_, i) => {
      const s = L * i / n;
      const hs = await Promise.all([-hw / 1.5, 0, hw / 1.5].map(o => {
        const x = ux * s - uy * o, y = uy * s + ux * o;
        return rawAsync(la0 + y / R, lo0 + x / k);
      }));
      const v = hs.filter(h => h !== undefined).sort((a, b) => a - b);
      return v.length ? [s, v[v.length >> 1]] : null;
    }));
    let pts = S.filter(Boolean);
    if (pts.length < 4) continue;
    // the straight line through them, twice dropping points far off it (a sea wall, a bridge)
    let a = 0, b = 0;
    for (let it = 0; it < 3; it++) {
      const m = pts.length, sx = pts.reduce((t, p) => t + p[0], 0) / m, sy = pts.reduce((t, p) => t + p[1], 0) / m;
      let sxx = 0, sxy = 0; for (const [x, y] of pts) { sxx += (x - sx) ** 2; sxy += (x - sx) * (y - sy); }
      b = clamp(sxx > 0 ? sxy / sxx : 0, -MAX_SLOPE, MAX_SLOPE); a = sy - b * sx;
      if (it === 2) break;
      const res = pts.map(([x, y]) => Math.abs(y - (a + b * x))), rms = Math.sqrt(res.reduce((t, r) => t + r * r, 0) / m);
      const keep = pts.filter((_, i) => res[i] <= Math.max(1.5, 2 * rms));
      if (keep.length >= 4) pts = keep;
    }
    // where the fit leans on dropped points, the median offset keeps it on the ground
    const off = pts.map(([x, y]) => y - (a + b * x)).sort((p, q) => p - q)[pts.length >> 1];
    a += off;
    out.push({ la0, lo0, k, ux, uy, L, hw: hw + SHOULDER, a, b, cLat: (la0 + la1) / 2, cLon: (lo0 + lo1) / 2 });
  }
  return out;
}

// weight (1 on the runway and shoulders, easing to 0 over BLEND) and the runway's height there
function weigh(st, lat, lon) {
  const x = (lon - st.lo0) * st.k, y = (lat - st.la0) * R;
  const s = x * st.ux + y * st.uy, o = Math.abs(-x * st.uy + y * st.ux);
  const dl = Math.max(0, o - st.hw), de = Math.max(0, -s, s - st.L);
  if (dl >= BLEND || de >= BLEND) return null;
  const t = Math.max(dl, de) / BLEND, w = 1 - t * t * (3 - 2 * t);
  return [w, st.a + st.b * clamp(s, 0, st.L)];
}
function blendWith(strips, lat, lon, raw) {
  let wMax = 0, sw = 0, sh = 0;
  for (const st of strips) {
    const r = weigh(st, lat, lon);
    if (!r) continue;
    wMax = Math.max(wMax, r[0]); sw += r[0]; sh += r[0] * r[1];
  }
  return wMax > 0 ? raw + (sh / sw - raw) * wMax : raw;
}

// runways within reach of a point (airports near it), cached by a ~1 km cell for the physics
const cellCache = new Map();
function stripsNear(lat, lon) {
  if (!DB) return [];
  const key = Math.round(lat / DEG * 100) + ',' + Math.round(lon / DEG * 100);
  let c = cellCache.get(key);
  if (c && !c.pending) return c.strips;
  const apts = c?.apts || DB.near(lat, lon, 8000).map(x => x.item).filter(a => a.runways?.length);
  const strips = []; let pending = false;
  for (const a of apts) { const s = stripsOf(a); if (s) strips.push(...s); else pending = true; }
  cellCache.set(key, { apts, strips, pending });
  if (cellCache.size > 4000) cellCache.delete(cellCache.keys().next().value);
  return strips;
}

// the physics: raw elevation with the runways flattened (raw while a runway's profile is being fitted)
export function flatHeight(lat, lon, raw) {
  if (raw === undefined || !DB) return raw;
  const strips = stripsNear(lat, lon);
  return strips.length ? blendWith(strips, lat, lon, raw) : raw;
}

// the same, waiting for the nearby runways' profiles (placing the aircraft at the start)
export async function flatHeightAsync(lat, lon, raw) {
  if (raw === undefined) return raw;
  await ready;
  const apts = DB.near(lat, lon, 8000).map(x => x.item).filter(a => a.runways?.length);
  const strips = (await Promise.all(apts.map(stripsOfAsync))).flat();
  return strips.length ? blendWith(strips, lat, lon, raw) : raw;
}

// does a runway's flattened area reach into a tile (centre and half-diagonal)?
function reaches(st, b) {
  const r = st.L / 2 + st.hw + BLEND + 10;
  const dx = (b.cLon - st.cLon) * R * Math.cos(b.cLat), dy = (b.cLat - st.cLat) * R;
  return Math.hypot(dx, dy) < b.half + r;
}
// terrain tiles drawn before a runway near them had its profile: 'level/x/y' -> { apts, box }
const stale = new Map();
// the tiles to draw again now that their runways are fitted (only those a runway reaches into)
export function takeRefreshable() {
  const out = [];
  for (const [key, e] of stale) {
    if (!e.apts.every(a => Array.isArray(byApt.get(a.ident)))) continue;
    stale.delete(key);
    if (e.apts.some(a => byApt.get(a.ident).some(st => reaches(st, e.box)))) out.push(key);
  }
  return out;
}
// fit the runways around the aircraft ahead of time (a few airports at a time, nearest first), so
// the destination's are ready before its close-up terrain is drawn
let prefT = 0;
export function prefetchRunways(lat, lon) {
  if (!DB || performance.now() - prefT < 4000) return;
  prefT = performance.now();
  let started = 0;
  for (const { item: a } of DB.near(lat, lon, 30000).sort((p, q) => p.d - q.d)) {
    if (!a.runways?.length || byApt.has(a.ident)) continue;
    stripsOf(a);
    if (++started >= 3) break;
  }
}

// the drawn terrain: flatten one heightmap tile in place. Web Mercator tile (x, y, level), W x W samples.
export async function flattenTile(h, W, x, y, level) {
  if (level < 12) return h; // tiles over ~8 km across: a runway is a sample or two, not worth it
  await ready;
  const n = 2 ** level;
  const lonOf = X => X / n * 2 * Math.PI - Math.PI, latOf = Y => Math.atan(Math.sinh(Math.PI * (1 - 2 * Y / n)));
  const north = latOf(y), south = latOf(y + 1), west = lonOf(x), east = lonOf(x + 1);
  const cLat = (north + south) / 2, cLon = (west + east) / 2;
  const half = Math.hypot((north - south) * R, (east - west) * R * Math.cos(cLat)) / 2;
  const apts = DB.near(cLat, cLon, half + 4000).map(e => e.item).filter(a => a.runways?.length);
  if (!apts.length) return h;
  // the terrain never waits long for a runway profile still being fitted: the tile is drawn from the
  // real ground and drawn again once the profile is in (takeRefreshable)
  const fitted = Promise.all(apts.map(stripsOfAsync));
  const done = await Promise.race([fitted, new Promise(r => setTimeout(r, 250))]);
  const all = (done || apts.map(stripsOf).filter(Boolean)).flat();
  const missing = apts.filter(a => !Array.isArray(byApt.get(a.ident)));
  const box = { cLat, cLon, half };
  if (missing.length) { stale.set(`${level}/${x}/${y}`, { apts: missing, box }); if (stale.size > 3000) stale.delete(stale.keys().next().value); }
  const strips = all.filter(st => reaches(st, box));
  if (!strips.length) return h;
  for (let j = 0; j < W; j++) {
    const lat = latOf(y + j / (W - 1));
    for (let i = 0; i < W; i++) {
      const lon = lonOf(x + i / (W - 1));
      h[j * W + i] = blendWith(strips, lat, lon, h[j * W + i]);
    }
  }
  return h;
}
