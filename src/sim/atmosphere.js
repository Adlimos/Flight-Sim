// International Standard Atmosphere with temperature offset and sea-level pressure (QNH).
import { clamp } from './math.js';
const R = 287.053, g = 9.80665, L = 0.0065, T0 = 288.15, P0 = 101325;

export function atmosphere(h, isaDev = 0, qnhPa = P0) {
  const hc = clamp(h, -500, 30000);
  let T, p;
  // pressure from the standard lapse, shifted so that p(0) = QNH
  if (hc < 11000) {
    T = T0 - L * hc;
    p = qnhPa * Math.pow(T / T0, g / (L * R));
  } else {
    const T11 = T0 - L * 11000;
    const p11 = qnhPa * Math.pow(T11 / T0, g / (L * R));
    T = T11;
    p = p11 * Math.exp(-g * (hc - 11000) / (R * T11));
  }
  T += isaDev;
  const rho = p / (R * T);
  const a = Math.sqrt(1.4 * R * T);
  return { T, p, rho, a, sigma: rho / 1.225 };
}
// Altitude an altimeter set to `setting` (Pa) shows for a static pressure p
export function indicatedAltitude(p, setting = P0) {
  return (T0 / L) * (1 - Math.pow(p / setting, (L * R) / g));
}
// Calibrated airspeed from true airspeed (compressible, subsonic)
export function casFromTas(tas, atm) {
  const qc = atm.p * (Math.pow(1 + 0.2 * (tas / atm.a) ** 2, 3.5) - 1);
  return 340.294 * Math.sqrt(5 * (Math.pow(qc / P0 + 1, 2 / 7) - 1));
}
export function tasFromCas(cas, atm) {
  const qc = P0 * (Math.pow(1 + 0.2 * (cas / 340.294) ** 2, 3.5) - 1);
  return atm.a * Math.sqrt(5 * (Math.pow(qc / atm.p + 1, 2 / 7) - 1));
}
export { P0 };
