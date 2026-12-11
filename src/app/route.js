// Automatic route builder: departure runway, en-route navaids along the great circle,
// an arrival segment onto the extended centreline and the landing runway.
import { FlightPlan } from '../sim/flightplan.js';
import { DEG, FT, NM, bearing, distance, destination, crossTrack, wrapPi, clamp } from '../sim/math.js';

export function suggestCruise(spec, distNm) {
  const max = spec.speeds.cruiseAlt || 10000;
  const byDist = distNm < 40 ? 4000 : distNm < 100 ? 8000 + distNm * 60 : distNm * 100;
  return Math.round(Math.min(max, byDist) / 1000) * 1000;
}

export function buildRoute(db, spec, { origin, depRwy, dest, arrRwy, cruiseAlt }) {
  const fp = new FlightPlan();
  fp.origin = origin; fp.dest = dest; fp.depRwy = depRwy; fp.arrRwy = arrRwy;
  const wps = [];
  const total = distance(origin.lat, origin.lon, dest.lat, dest.lon) / NM;
  fp.cruiseAlt = cruiseAlt || suggestCruise(spec, total);
  if (depRwy) {
    wps.push({ ident: depRwy.ident, lat: depRwy.tlat, lon: depRwy.tlon, kind: 'rwy-dep', alt: depRwy.elevFt });
    const [la, lo] = destination(depRwy.endLat, depRwy.endLon, depRwy.hdg, 4 * NM);
    wps.push({ ident: `${origin.ident.slice(-3)}D4`, lat: la, lon: lo, kind: 'fix', alt: null });
  } else wps.push({ ident: origin.ident, lat: origin.lat, lon: origin.lon, kind: 'apt' });
  // arrival entry point: on the extended centreline, or offset towards the inbound direction
  let finalPts = [];
  if (arrRwy) {
    const back = arrRwy.hdg + Math.PI;
    const [fla, flo] = destination(arrRwy.tlat, arrRwy.tlon, back, 6 * NM);
    const [ila, ilo] = destination(arrRwy.tlat, arrRwy.tlon, back, 12 * NM);
    const inbound = bearing(wps[wps.length - 1].lat, wps[wps.length - 1].lon, arrRwy.tlat, arrRwy.tlon);
    const turn = wrapPi(arrRwy.hdg - inbound);
    if (Math.abs(turn) > 70 * DEG) {
      // join via a point abeam the final approach on the side we arrive from
      const side = Math.sign(wrapPi(inbound + Math.PI - back)) || 1;
      const [ela, elo] = destination(ila, ilo, back + side * 50 * DEG, 8 * NM);
      finalPts.push({ ident: `${dest.ident.slice(-3)}IA`, lat: ela, lon: elo, kind: 'fix', alt: arrRwy.elevFt + 4000 });
    }
    finalPts.push({ ident: `${dest.ident.slice(-3)}IF`, lat: ila, lon: ilo, kind: 'fix', alt: arrRwy.elevFt + 3500 });
    finalPts.push({ ident: `${dest.ident.slice(-3)}FF`, lat: fla, lon: flo, kind: 'fix', alt: arrRwy.elevFt + 1900 });
    finalPts.push({ ident: arrRwy.ident, lat: arrRwy.tlat, lon: arrRwy.tlon, kind: 'rwy', alt: arrRwy.elevFt });
  } else finalPts.push({ ident: dest.ident, lat: dest.lat, lon: dest.lon, kind: 'apt' });
  // en-route: VORs near the great circle, about every 80-150 nm
  const a = wps[wps.length - 1], b = finalPts[0];
  const leg = distance(a.lat, a.lon, b.lat, b.lon);
  if (leg > 60 * NM && db.navaids) {
    const step = clamp(leg / 6, 70 * NM, 150 * NM);
    const n = Math.floor(leg / step);
    const brg = bearing(a.lat, a.lon, b.lat, b.lon);
    let prevAlong = 0;
    for (let i = 1; i <= n; i++) {
      const [pla, plo] = destination(a.lat, a.lon, brg, leg * i / (n + 1));
      // nearest VOR within 35 nm of that point that keeps the route going forward
      let best = null, bd = 35 * NM;
      for (const { item, d } of db.near(pla, plo, 35 * NM, 'n')) {
        if (!/VOR|TACAN/.test(item.type)) continue;
        const ct = crossTrack(a.lat, a.lon, b.lat, b.lon, item.lat, item.lon);
        if (ct.along <= prevAlong + 20 * NM || ct.along > ct.len - 30 * NM) continue;
        if (d < bd) { bd = d; best = { item, along: ct.along }; }
      }
      if (best) { prevAlong = best.along; wps.push({ ident: best.item.ident, lat: best.item.lat, lon: best.item.lon, kind: 'vor', name: best.item.name, freq: best.item.freq }); }
    }
  }
  fp.waypoints = [...wps, ...finalPts];
  fp.active = 1;
  fp.name = `${origin.ident} → ${dest.ident}`;
  return fp;
}
