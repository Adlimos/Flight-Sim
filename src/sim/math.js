// Small vector / quaternion helpers. Vectors are [x,y,z]; quaternions [w,x,y,z].
// Frames: body = x forward, y right, z down. World = local NED (north, east, down).
export const DEG = Math.PI / 180;
export const RAD = 180 / Math.PI;
export const KT = 0.514444;       // m/s per knot
export const FT = 0.3048;         // m per foot
export const NM = 1852;           // m per nautical mile
export const G0 = 9.80665;
export const R_EARTH = 6371008.8;

export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const wrap180 = a => { a = ((a + 180) % 360 + 360) % 360 - 180; return a; };
export const wrap360 = a => ((a % 360) + 360) % 360;
export const wrapPi = a => Math.atan2(Math.sin(a), Math.cos(a));
export const approach = (x, target, rate, dt) => x < target ? Math.min(target, x + rate * dt) : Math.max(target, x - rate * dt);

export const v3 = (x = 0, y = 0, z = 0) => [x, y, z];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = a => Math.hypot(a[0], a[1], a[2]);
export const norm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

export function qmul(a, b) {
  return [
    a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
    a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
  ];
}
export const qconj = q => [q[0], -q[1], -q[2], -q[3]];
export function qnorm(q) { const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; }
// rotate body vector into world
export function qrot(q, v) {
  const [w, x, y, z] = q;
  const ix = w * v[0] + y * v[2] - z * v[1];
  const iy = w * v[1] + z * v[0] - x * v[2];
  const iz = w * v[2] + x * v[1] - y * v[0];
  const iw = -x * v[0] - y * v[1] - z * v[2];
  return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x];
}
export const qrotInv = (q, v) => qrot(qconj(q), v);
// yaw(psi) about z, pitch(theta) about y, roll(phi) about x  (aerospace ZYX)
export function qFromEuler(psi, theta, phi) {
  const cy = Math.cos(psi / 2), sy = Math.sin(psi / 2), cp = Math.cos(theta / 2), sp = Math.sin(theta / 2), cr = Math.cos(phi / 2), sr = Math.sin(phi / 2);
  return [cr * cp * cy + sr * sp * sy, sr * cp * cy - cr * sp * sy, cr * sp * cy + sr * cp * sy, cr * cp * sy - sr * sp * cy];
}
export function qToEuler(q) {
  const [w, x, y, z] = q;
  const phi = Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y));
  const theta = Math.asin(clamp(2 * (w * y - z * x), -1, 1));
  const psi = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
  return { psi, theta, phi };
}
export function qIntegrate(q, w, dt) {
  const [p, qq, r] = w;
  const dq = qmul(q, [0, p, qq, r]);
  return qnorm([q[0] + 0.5 * dq[0] * dt, q[1] + 0.5 * dq[1] * dt, q[2] + 0.5 * dq[2] * dt, q[3] + 0.5 * dq[3] * dt]);
}

// --- geodesy (spherical, good enough for navigation) ---
export function bearing(lat1, lon1, lat2, lon2) { // radians in/out
  const y = Math.sin(lon2 - lon1) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(lon2 - lon1);
  return Math.atan2(y, x);
}
export function distance(lat1, lon1, lat2, lon2) { // meters
  const a = Math.sin((lat2 - lat1) / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin((lon2 - lon1) / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(a)));
}
export function destination(lat, lon, brg, dist) {
  const d = dist / R_EARTH;
  const lat2 = Math.asin(Math.sin(lat) * Math.cos(d) + Math.cos(lat) * Math.sin(d) * Math.cos(brg));
  const lon2 = lon + Math.atan2(Math.sin(brg) * Math.sin(d) * Math.cos(lat), Math.cos(d) - Math.sin(lat) * Math.sin(lat2));
  return [lat2, lon2];
}
// local north/east offsets (m) of point 2 from point 1 (flat approx)
export function toLocal(lat0, lon0, lat, lon) {
  return [(lat - lat0) * R_EARTH, wrapPi(lon - lon0) * R_EARTH * Math.cos(lat0)];
}
export function fromLocal(lat0, lon0, n, e) {
  return [lat0 + n / R_EARTH, lon0 + e / (R_EARTH * Math.cos(lat0))];
}
// signed cross-track (m, + = right of course) and along-track distance from leg start
export function crossTrack(lat1, lon1, lat2, lon2, lat, lon) {
  const [n2, e2] = toLocal(lat1, lon1, lat2, lon2);
  const [n, e] = toLocal(lat1, lon1, lat, lon);
  const L = Math.hypot(n2, e2) || 1;
  const un = n2 / L, ue = e2 / L;
  return { xte: e * un - n * ue, along: n * un + e * ue, len: L };
}

// Seeded random for deterministic procedural content
export function rng(seed) {
  let s = typeof seed === 'string' ? [...seed].reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7) : seed | 0;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
