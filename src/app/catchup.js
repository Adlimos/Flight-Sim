// Catching up after the page was asleep. Browsers stop drawing a page that is hidden or on a
// computer whose lid is closed, so the sim stops with it. When it wakes, this works out where the
// autopilot would have taken the aircraft in the time it was away and moves it there:
// along the flight plan (LNAV) or on the held heading, at the ground speed it had, climbing or
// descending to the selected altitude, burning the fuel the engines were burning.
// It stops short of the descent, so the approach is always left to fly, and keeps a reserve.
import { DEG, FT, KT, NM, bearing, distance, destination, qFromEuler, wrapPi, clamp } from '../sim/math.js';
import { atmosphere, tasFromCas } from '../sim/atmosphere.js';

const RESERVE_S = 30 * 60; // fuel kept back: 30 minutes at the current burn
export const fmtGap = s => s < 90 ? `${Math.round(s)} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round(s % 3600 / 60)} min`;

// gap: seconds of sim time that went by. Returns a message for the player, or null.
export function catchUp(sim, gap) {
  const fm = sim.fm, ap = sim.ap, away = fmtGap(gap);
  if (fm.crashed || fm.onGround) return null;
  if (!ap.engaged) return `The page was asleep for ${away}. The autopilot was off, so the flight waited where it was.`;
  if (fm.agl / FT < 1500) return `The page was asleep for ${away}. Below 1,500 ft the flight waits rather than fly on.`;
  const fp = ap.fp, lnav = ap.lat === 'LNAV' && fp && !fp.done;
  if (ap.lat !== 'HDG' && !lnav) return `The page was asleep for ${away}. The flight waited: the autopilot was flying an approach.`;

  // where the altitude ends up: the selected altitude (VNAV: no higher than the cruise altitude)
  const altFt = fm.alt / FT;
  const tgtFt = ap.vert === 'VNAV' && fp ? Math.min(fp.cruiseAlt, ap.alt) : ap.vert === 'ALT' ? altFt : ap.alt;
  const rate = Math.min(2500, Math.max(800, Math.abs(fm.vs / FT * 60))) / 60; // ft per second
  const tClimb = Math.abs(tgtFt - altFt) / rate, climbing = tgtFt > altFt + 100;
  // once level: the target airspeed at that altitude (the wind as it is now), and a cruise burn
  const atm = atmosphere(tgtFt * FT, sim.weather?.isaDev || 0, sim.weather?.qnhPa || 101325);
  const ias = ap.athr && ap.tgtIas ? ap.tgtIas * KT : fm.ias;
  // no faster than the aircraft cruises, and clear of its Mach limit
  const sp = sim.spec.speeds;
  const tasLevel = Math.min(tasFromCas(ias, atm), sp.cruise * KT, sp.mmo ? (sp.mmo - 0.04) * atm.a : Infinity);
  const wind = clamp(fm.gs - fm.tas, -80 * KT, 80 * KT);
  const gs = Math.max(fm.gs, 50), gsLevel = Math.max(50, tasLevel + wind), gsClimb = (gs + gsLevel) / 2;
  const ff = Math.max(fm.fuelFlow || 0, 1e-4), ffLevel = climbing ? ff * 0.62 : ff;
  // distance flown and fuel burnt after t seconds, and their inverses
  const distAt = t => t <= tClimb ? gsClimb * t : gsClimb * tClimb + gsLevel * (t - tClimb);
  const timeFor = d => d <= gsClimb * tClimb ? d / gsClimb : tClimb + (d - gsClimb * tClimb) / gsLevel;
  const burnAt = t => t <= tClimb ? ff * t : ff * tClimb + ffLevel * (t - tClimb);
  const avail = fm.fuel - ffLevel * RESERVE_S;
  const endurance = avail <= 0 ? 0 : avail <= ff * tClimb ? avail / ff : tClimb + (avail - ff * tClimb) / ffLevel;
  let t = Math.min(gap, endurance), why = t < gap ? 'fuel' : '';
  if (t < 1) return `The page was asleep for ${away}. The flight waited: fuel is down to the reserve.`;

  let lat = fm.lat, lon = fm.lon, hdg;
  if (lnav) {
    // stop at top of descent (the autopilot's own rule) with a margin, before any arrival fix
    const arrElev = fp.arrRwy?.elevFt ?? 0;
    const tod = (Math.max(tgtFt, altFt) - arrElev) / 1000 * 3 * NM + 15 * NM;
    const left = fp.distToGo(lat, lon) - tod;
    if (left <= 0) return `The page was asleep for ${away}. The flight waited: it was already near the top of descent.`;
    if (distAt(t) > left) { t = timeFor(left); why = 'tod'; }
    // walk along the route
    let d = distAt(t);
    while (d > 0 && !fp.done) {
      const to = fp.legTo, seg = distance(lat, lon, to.lat, to.lon);
      if (seg > d || fp.active >= fp.waypoints.length - 1) {
        [lat, lon] = destination(lat, lon, bearing(lat, lon, to.lat, to.lon), Math.min(d, seg));
        d = 0;
      } else { lat = to.lat; lon = to.lon; d -= seg; fp.active++; }
    }
    hdg = fp.done ? fm.heading : bearing(lat, lon, fp.legTo.lat, fp.legTo.lon);
  } else {
    // heading hold: the same heading, minute by minute (a rhumb line, as the autopilot flies it)
    const track = Math.atan2(fm.vel[1], fm.vel[0]), drift = wrapPi(track - fm.heading);
    hdg = fm.heading;
    const step = gsLevel * 60;
    for (let left = distAt(t); left > 0; left -= step) [lat, lon] = destination(lat, lon, hdg + drift, Math.min(step, left));
  }

  // altitude after t seconds
  const dAlt = tgtFt - altFt, reached = Math.abs(dAlt) <= rate * t;
  const newFt = reached ? tgtFt : altFt + Math.sign(dAlt) * rate * t;

  // move the aircraft: wings level, the velocity turned onto the new heading; once level, at the
  // cruise speed and trimmed for it
  const [vn, ve, vd] = fm.vel, trk = Math.atan2(ve, vn) + wrapPi(hdg - fm.heading);
  const vh = reached ? gsLevel : Math.hypot(vn, ve);
  fm.vel = [Math.cos(trk) * vh, Math.sin(trk) * vh, reached ? 0 : vd];
  let pitch = fm.pitch;
  if (reached) {
    const d = sim.spec, ae = d.aero, flap = d.flaps[fm.flapsLever]?.dCL || 0;
    const CLreq = fm.mass * 9.81 / (0.5 * atm.rho * tasLevel * tasLevel * d.S);
    pitch = clamp((CLreq - ae.CL0 - flap) / ae.CLa, -0.05, 0.2);
  }
  fm.lat = lat; fm.lon = lon; fm.alt = newFt * FT;
  fm.q = qFromEuler(hdg, pitch, 0);
  fm.w = [0, 0, 0];
  fm.heading = hdg; fm.pitch = pitch; fm.roll = 0;
  fm.fuel = Math.max(0, fm.fuel - burnAt(t));
  sim.time += t;
  if (ap.lat === 'HDG') ap.hdg = Math.round((hdg / DEG + 360) % 360);

  const flew = `The page was asleep for ${away}. The autopilot flew on: ${Math.round(distAt(t) / NM).toLocaleString()} nm in ${fmtGap(t)}.`;
  if (why === 'tod') return `${flew} It stopped at the top of descent, so the approach is yours.`;
  if (why === 'fuel') return `${flew} It stopped with 30 minutes of fuel left.`;
  return flew;
}
