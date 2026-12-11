// Flight plan: a list of waypoints with optional altitude constraints, plus
// departure / arrival runway geometry used for LNAV, VNAV, LOC and G/S.
import { DEG, FT, NM, KT, bearing, distance, destination, crossTrack, wrapPi, clamp } from './math.js';

export class FlightPlan {
  constructor() {
    this.waypoints = []; this.active = 1;
    this.origin = null; this.dest = null; this.depRwy = null; this.arrRwy = null;
    this.cruiseAlt = 35000; this.name = '';
  }
  get legFrom() { return this.waypoints[this.active - 1]; }
  get legTo() { return this.waypoints[this.active]; }
  get done() { return this.active >= this.waypoints.length; }
  // remaining distance (m) from a position along the route
  distToGo(lat, lon) {
    if (this.done) return 0;
    let d = distance(lat, lon, this.legTo.lat, this.legTo.lon);
    for (let i = this.active; i < this.waypoints.length - 1; i++) d += distance(this.waypoints[i].lat, this.waypoints[i].lon, this.waypoints[i + 1].lat, this.waypoints[i + 1].lon);
    return d;
  }
  // sequence waypoints. turn anticipation uses the next leg course.
  update(lat, lon, gs) {
    while (!this.done) {
      const a = this.legFrom, b = this.legTo;
      const ct = crossTrack(a.lat, a.lon, b.lat, b.lon, lat, lon);
      const c = this.waypoints[this.active + 1];
      let lead = 300;
      if (c) {
        const c1 = bearing(a.lat, a.lon, b.lat, b.lon), c2 = bearing(b.lat, b.lon, c.lat, c.lon);
        const turn = Math.abs(wrapPi(c2 - c1));
        const R = Math.max(gs, 60) ** 2 / (9.81 * Math.tan(25 * DEG));
        lead = Math.min(R * Math.tan(Math.min(turn, 2.6) / 2), 12000) + 100;
      }
      if (b.kind === 'rwy') lead = -1e9; // never sequence the runway threshold in flight
      if (ct.along >= ct.len - lead) this.active++; else break;
    }
  }
  // desired track (rad) and cross-track error for LNAV
  guidance(lat, lon, gs) {
    if (this.done) return null;
    const a = this.legFrom, b = this.legTo;
    const ct = crossTrack(a.lat, a.lon, b.lat, b.lon, lat, lon);
    const course = bearing(a.lat, a.lon, b.lat, b.lon);
    // look-ahead intercept: aim at a point ahead on the leg
    const look = Math.max(gs, 50) * 22;
    const corr = -Math.atan2(ct.xte, look);
    return { track: wrapPi(course + clamp(corr, -45 * DEG, 45 * DEG)), xte: ct.xte, course, along: ct.along, len: ct.len, to: b };
  }
  // fly direct from the present position to waypoint `index`
  directTo(index, lat, lon) {
    index = Math.max(1, Math.min(index, this.waypoints.length - 1));
    this.waypoints.splice(index, 0, { ident: 'PPOS', lat, lon, kind: 'ppos' });
    this.active = index + 1;
  }
  toJSON() { return { wps: this.waypoints.map(w => ({ ...w })), active: this.active, cruiseAlt: this.cruiseAlt }; }
}

// Runway helper: threshold point + true heading + elevation.
export function runwayEnd(apt, rw, end) {
  // rw: compact runway array from the dataset, end: 0 = le, 1 = he
  const le = { ident: rw[0], lat: rw[1] * DEG, lon: rw[2] * DEG, disp: rw[10] * FT, elev: rw[12] };
  const he = { ident: rw[3], lat: rw[4] * DEG, lon: rw[5] * DEG, disp: rw[11] * FT, elev: rw[13] };
  const [a, b] = end === 0 ? [le, he] : [he, le];
  const hdg = bearing(a.lat, a.lon, b.lat, b.lon);
  const len = distance(a.lat, a.lon, b.lat, b.lon);
  // displaced threshold moves the landing threshold down the runway
  const [tlat, tlon] = a.disp > 0 ? destination(a.lat, a.lon, hdg, a.disp) : [a.lat, a.lon];
  return {
    ident: a.ident, apt: apt.ident, lat: a.lat, lon: a.lon, tlat, tlon, hdg, len, width: Math.max(18, (rw[7] || 100) * FT),
    endLat: b.lat, endLon: b.lon, elevFt: a.elev ?? apt.elev, otherIdent: b.ident, surface: rw[8], lighted: rw[9],
  };
}
