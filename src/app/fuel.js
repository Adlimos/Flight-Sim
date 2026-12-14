// Fuel planning: what the planned route needs (taxi, trip, 5 % contingency, a 30-minute final
// reserve and, for airliners, an alternate), from an estimate of the cruise fuel flow.
import { distance, NM } from '../sim/math.js';

const g = 9.81;
// cruise fuel flow in kg/h at a typical cruise weight
export function cruiseFlow(spec) {
  const e = spec.engines, m = spec.mass;
  const W = (m.empty + m.payload + m.fuel * 0.8) * g;
  if (e.type === 'jet') {
    const LD = spec.L > 20 ? 17 : 9;                       // cruise lift / drag
    return e.tsfc * (W / LD) * 3600 * 1.15 * (e.bypass === 'turbojet' ? 1.6 : 1);
  }
  // propellers: the engine model burns about 0.85e-7 kg/s per watt (piston), 0.95e-7 (turboprop);
  // cruise at about 65 % power
  return (e.type === 'turboprop' ? 0.95e-7 : 0.85e-7) * e.power * e.count * 0.65 * 3600;
}
// fuel (kg) for a route of `nm` nautical miles
export function fuelFor(spec, nm) {
  const ff = cruiseFlow(spec), kt = spec.speeds.cruise || 120;
  const big = spec.L > 20;
  const trip = (nm / kt + 0.25) * ff;                      // plus climb and approach
  const taxi = ff * (big ? 0.12 : 0.08);                   // ~10 minutes at idle-ish burn
  const reserve = ff * 0.5 + (big ? ff * (200 / kt + 0.2) : 0) + trip * 0.05;
  return { trip, need: taxi + trip + reserve, ff };
}
export function routeNm(fp) {
  const w = fp?.waypoints || []; let d = 0;
  for (let i = 1; i < w.length; i++) d += distance(w[i - 1].lat, w[i - 1].lon, w[i].lat, w[i].lon);
  return d / NM;
}
// top up for the route if the tanks hold less; returns a message, or null when nothing changed
export function autoFuel(fm, spec, fp) {
  const nm = routeNm(fp); if (!nm) return null;
  const { need } = fuelFor(spec, nm), m = spec.mass;
  const cap = Math.min(m.fuelMax ?? Infinity, (m.mtow ?? Infinity) - m.empty - fm.payload);
  if (fm.fuel >= need) return null;
  const was = fm.fuel;
  fm.fuel = Math.min(cap, Math.ceil(need / 100) * 100);
  const kg = v => v >= 10000 ? `${(v / 1000).toFixed(1)} t` : `${Math.round(v).toLocaleString()} kg`;
  if (fm.fuel < need) return `Refuelled to ${kg(fm.fuel)} (full): the ${Math.round(nm)} nm trip needs about ${kg(need)} with reserves, so plan a fuel stop.`;
  return `Refuelled from ${kg(was)} to ${kg(fm.fuel)} for the ${Math.round(nm)} nm trip, with reserves.`;
}
