// FlightGear property names -> values from the sim's render state, plus the condition and expression
// evaluators used by FlightGear model animations. Shared by the model converter (scripts/fg) and the
// app (src/world/aircraftVisual.js).
//
// st: { gearPos, gearCompress[], legs[] (spec gear legs), steer, surf:{up,ur,uy}, flapFrac, spoiler,
//       engines:[{n1, n2, rpm, running, reverse}], onGround, gs (m/s), t (s), trim }

export const normProp = p => String(p || '').trim().replace(/^\/+/, '').replace(/\[0\]/g, '');

const D = Math.PI / 180;
// map an FlightGear gear index to one of our legs: 0 = nose, then mains (left, right), then the rest
function leg(st, i) {
  const legs = st.legs || [];
  const order = st.fgGearOrder || legs.map((_, k) => k);
  return order[i] ?? order[order.length - 1] ?? 0;
}
const comp = (st, i) => (st.gearCompress?.[leg(st, i)] ?? 0.45) * (st.fgCompScale?.[i] ?? 1);
const stroke = (st, i) => st.legs?.[leg(st, i)]?.stroke ?? 0.3;
const eng = (st, i) => st.engines?.[i] || st.engines?.[0] || {};
const ail = st => st.surf?.ur || 0, elev = st => -(st.surf?.up || 0), rud = st => st.surf?.uy || 0;

// ordered matchers: [regex, (st, match) => value]. Units follow the property name.
const R = [
  [/^gear\/gear(?:\[(\d+)\])?\/position-norm$/, st => st.gearPos ?? 1],
  [/^gear\/gear(?:\[(\d+)\])?\/compression-norm$/, (st, m) => comp(st, +(m[1] || 0))],
  [/^gear\/gear(?:\[(\d+)\])?\/compression-m$/, (st, m) => comp(st, +(m[1] || 0)) * stroke(st, +(m[1] || 0))],
  [/^gear\/gear(?:\[(\d+)\])?\/compression-ft$/, (st, m) => comp(st, +(m[1] || 0)) * stroke(st, +(m[1] || 0)) / 0.3048],
  [/^gear\/gear(?:\[(\d+)\])?\/rollspeed-ms$/, st => st.onGround ? st.gs || 0 : 0],
  [/^gear\/gear(?:\[(\d+)\])?\/wow$/, st => st.onGround ? 1 : 0],
  [/^gear\/gear(?:\[(\d+)\])?\/steering-norm$/, st => st.steer || 0],
  [/^gear\/gear(?:\[(\d+)\])?\/caster-angle-deg$/, st => (st.steer || 0) * 60],
  [/^controls\/gear\/gear-down$/, st => (st.gearDown ?? (st.gearPos ?? 1) > 0.5) ? 1 : 0],
  [/^gear\/gear(?:\[(\d+)\])?\/steering-multiplay$/, (st, m) => (st.steer || 0) * (st.legs?.[leg(st, +(m[1] || 0))]?.steerMax || 60) * 420.1],
  [/^controls\/flight\/aileron$/, ail],
  [/^controls\/flight\/aileron-left$/, ail],
  [/^controls\/flight\/aileron-right$/, st => -ail(st)],
  [/^controls\/flight\/elevator-(left|right)$/, elev],
  [/^controls\/flight\/rudder-sum$/, st => -rud(st)], // 737: the hydraulic sum is negated
  [/^controls\/flight\/spoiler-\d+$/, st => st.spoiler || 0],
  [/^surface-positions\/(speedbrake|spoilers?)-norm$/, st => st.spoiler || 0],
  [/^surface-positions\/reverser-norm$/, st => eng(st, 0).reverse || 0],
  [/^controls\/flight\/elevator$/, elev],
  [/^controls\/flight\/rudder$/, rud],
  [/^controls\/flight\/elevator-trim$/, st => st.trim || 0],
  [/^controls\/flight\/flaps$/, st => st.flapFrac || 0],
  [/^controls\/flight\/(speedbrake|spoilers)$/, st => st.spoiler || 0],
  [/^surface-positions\/left-aileron-pos-norm$/, ail],
  [/^surface-positions\/right-aileron-pos-norm$/, st => -ail(st)],
  [/^surface-positions\/aileron-pos-norm$/, ail],
  [/^surface-positions\/elevator-pos-norm$/, elev],
  [/^surface-positions\/(left-|right-)?elevator-pos-norm$/, elev],
  [/^surface-positions\/rudder-pos-norm$/, rud],
  [/^surface-positions\/(left-|right-)?flap-pos-norm$/, st => st.flapFrac || 0],
  [/^surface-positions\/(left-|right-)?slats?-pos-norm$/, st => Math.min(1, (st.flapFrac || 0) * 3)],
  [/^surface-positions\/(left-|right-)?(speedbrake|spoiler|ground-spoiler)s?-pos-norm$/, st => st.spoiler || 0],
  [/^surface-positions\/stabilizer-pos-norm$/, st => st.trim || 0],
  [/^engines\/engine(?:\[(\d+)\])?\/n1$/, (st, m) => eng(st, +(m[1] || 0)).n1 || 0],
  [/^engines\/engine(?:\[(\d+)\])?\/n2$/, (st, m) => eng(st, +(m[1] || 0)).n2 || 0],
  [/^engines\/engine(?:\[(\d+)\])?\/(rpm|thruster\/rpm|prop-rpm)$/, (st, m) => eng(st, +(m[1] || 0)).rpm || 0],
  [/^engines\/engine(?:\[(\d+)\])?\/running$/, (st, m) => eng(st, +(m[1] || 0)).running ? 1 : 0],
  [/^engines\/engine(?:\[(\d+)\])?\/reverser-pos(ition|-norm)$/, (st, m) => eng(st, +(m[1] || 0)).reverse || 0],
  [/^controls\/engines\/engine(?:\[(\d+)\])?\/reverser$/, (st, m) => (eng(st, +(m[1] || 0)).reverse || 0) > 0.5 ? 1 : 0],
  // JSBSim fcs outputs named by the individual aircraft
  [/^systems\/fcs\/spoiler-[lr]\d+\/final-deg$/, st => (st.spoiler || 0) * 40],
  [/^systems\/fcs\/elevator-[lr]\/final-deg$/, st => elev(st) * 30],
  [/^systems\/fcs\/rudder\/final-deg$/, st => rud(st) * 25],
  [/^systems\/fcs\/stabilizer\/final-deg$/, st => (st.trim || 0) * 4],
  [/^fdm\/jsbsim\/fcs\/slat-pos-norm$/, st => Math.min(1, (st.flapFrac || 0) * 3)],
  [/^fdm\/jsbsim\/fcs\/flap-pos-deg$/, st => (st.flapFrac || 0) * 35],
  [/^fdm\/jsbsim\/fcs\/leading-edge-(slat|flap)-pos-deg$/, st => Math.min(1, (st.flapFrac || 0) * 3) * 25],
  [/^fdm\/jsbsim\/fcs\/elevator\/pos-rad$/, st => elev(st) * 25 * D],
  [/^fdm\/jsbsim\/fcs\/stabilizer\/pos-rad$/, st => (st.trim || 0) * 4 * D],
  [/^fdm\/jsbsim\/fcs\/aileron(?:\[(\d+)\])?\/pos-rad$/, (st, m) => ail(st) * 20 * D * (+(m[1] || 0) < 2 ? -1 : 1)],
  [/^fdm\/jsbsim\/fcs\/spoiler(?:\[(\d+)\])?\/pos-deg$/, st => (st.spoiler || 0) * 45],
  [/^fdm\/jsbsim\/fcs\/aileron-fbw-output$/, ail],
  [/^fdm\/jsbsim\/fcs\/elevator-fbw-output$/, elev],
  [/^fdm\/jsbsim\/fcs\/rudder-fbw-output$/, st => -rud(st)],
  [/^engines\/active-engine\/(rpm|engine-rpm)$/, st => eng(st, 0).rpm || 0],
  [/^engines\/active-engine\/running$/, st => eng(st, 0).running ? 1 : 0],
  [/^velocities\/groundspeed-kt$/, st => (st.gs || 0) / 0.514444],
  [/^sim\/time\/elapsed-sec$/, st => st.t || 0],
  // JSBSim-style surface outputs used by some models (fcs/...): match by name
  [/aileron.*(?:left|-l\b|-l\/|_l\b).*-norm$|(?:left|\bl)-aileron.*-norm$/i, ail],
  [/aileron.*(?:right|-r\b|-r\/|_r\b).*-norm$|(?:right|\br)-aileron.*-norm$/i, st => -ail(st)],
  [/aileron.*(?:left|-l\b|-l\/|_l\b).*-deg$|(?:left|\bl)-aileron.*-deg$/i, st => ail(st) * 25],
  [/aileron.*(?:right|-r\b|-r\/|_r\b).*-deg$|(?:right|\br)-aileron.*-deg$/i, st => -ail(st) * 25],
  [/aileron.*(?:left|-l\b|_l\b).*-rad$|(?:left|\bl)-aileron.*-rad$/i, st => ail(st) * 25 * D],
  [/aileron.*(?:right|-r\b|_r\b).*-rad$|(?:right|\br)-aileron.*-rad$/i, st => -ail(st) * 25 * D],
  [/^fdm\/jsbsim\/fcs\/elevator-pos-norm$/, elev],
  [/^fdm\/jsbsim\/fcs\/elevator-pos-rad$/, st => elev(st) * 25 * D],
  [/^fdm\/jsbsim\/fcs\/elevator-pos-deg$/, st => elev(st) * 25],
  [/^fdm\/jsbsim\/fcs\/rudder-pos-norm$/, rud],
  [/^fdm\/jsbsim\/fcs\/rudder-pos-rad$/, st => rud(st) * 30 * D],
  [/^fdm\/jsbsim\/fcs\/rudder-pos-deg$/, st => rud(st) * 30],
  [/^fdm\/jsbsim\/fcs\/flap-pos-norm$/, st => st.flapFrac || 0],
  [/^fdm\/jsbsim\/fcs\/(speedbrake|spoiler)-pos-norm$/, st => st.spoiler || 0],
  [/^fdm\/jsbsim\/gear\/unit(?:\[(\d+)\])?\/pos-norm$/, st => st.gearPos ?? 1],
  [/^fdm\/jsbsim\/gear\/unit(?:\[(\d+)\])?\/compression-ft$/, (st, m) => comp(st, +(m[1] || 0)) * stroke(st, +(m[1] || 0)) / 0.3048],
];

// per-aircraft overrides: { 'prop/name': value | (st) => value }
export function propValue(name, st, overrides) {
  const p = normProp(name);
  if (overrides && p in overrides) {
    const o = overrides[p];
    if (typeof o === 'function') return o(st);
    // { from: 'other/prop', k, b }: a scaled copy of another property (JSON-safe, used in model files)
    if (o && typeof o === 'object') return (+propValue(o.from, st) || 0) * (o.k ?? 1) + (o.b ?? 0);
    return o;
  }
  for (const [re, fn] of R) { const m = re.exec(p); if (m) return fn(st, m); }
  return undefined;
}
export const isDynamic = (name, overrides) => {
  const p = normProp(name);
  if (overrides && p in overrides) return typeof overrides[p] === 'function' || overrides[p] === DYN || (typeof overrides[p] === 'object' && overrides[p] !== null);
  return R.some(([re]) => re.test(p));
};
export const DYN = '__dynamic__';

// --- expressions (JSON from FlightGear <expression>) and values
// value spec: { prop, expr, factor, offset, min, max, table:[[ind, dep]] }
export function evalValue(v, get) {
  let x;
  if (v.expr) x = evalExpr(v.expr, get);
  else if (v.prop) x = +get(v.prop) || 0;
  else x = 0;
  if (v.table) return interp(v.table, x);
  if (v.prop || v.expr) x = x * (v.factor ?? 1) + (v.offset ?? 0); else x = v.offset ?? 0;
  if (v.min !== undefined) x = Math.max(v.min, x);
  if (v.max !== undefined) x = Math.min(v.max, x);
  return x;
}
export function interp(t, x) {
  if (!t.length) return 0;
  if (x <= t[0][0]) return t[0][1];
  for (let i = 1; i < t.length; i++) if (x <= t[i][0]) { const [a, b] = t[i - 1], [c, d] = t[i]; return c === a ? d : b + (d - b) * (x - a) / (c - a); }
  return t[t.length - 1][1];
}
export function evalExpr(e, get) {
  if (e == null) return 0;
  if (typeof e === 'number') return e;
  const a = e.a || [], f = i => evalExpr(a[i], get);
  switch (e.op) {
    case 'value': return e.v;
    case 'property': return +get(e.p) || 0;
    case 'sum': return a.reduce((s, x) => s + evalExpr(x, get), 0);
    case 'difference': return a.length ? a.slice(1).reduce((s, x) => s - evalExpr(x, get), f(0)) : 0;
    case 'product': return a.reduce((s, x) => s * evalExpr(x, get), 1);
    case 'quotient': return f(1) ? f(0) / f(1) : 0;
    case 'abs': return Math.abs(f(0));
    case 'neg': return -f(0);
    case 'sin': return Math.sin(f(0)); case 'cos': return Math.cos(f(0)); case 'tan': return Math.tan(f(0));
    case 'asin': return Math.asin(Math.max(-1, Math.min(1, f(0)))); case 'acos': return Math.acos(Math.max(-1, Math.min(1, f(0))));
    case 'atan': return Math.atan(f(0)); case 'atan2': return Math.atan2(f(0), f(1));
    case 'sqr': return f(0) * f(0); case 'sqrt': return Math.sqrt(Math.max(0, f(0)));
    case 'pow': return Math.pow(f(0), f(1));
    case 'deg2rad': return f(0) * D; case 'rad2deg': return f(0) / D;
    case 'min': return Math.min(...a.map((x) => evalExpr(x, get)));
    case 'max': return Math.max(...a.map((x) => evalExpr(x, get)));
    case 'clip': return Math.max(e.lo ?? -Infinity, Math.min(e.hi ?? Infinity, f(0)));
    case 'floor': return Math.floor(f(0)); case 'ceil': return Math.ceil(f(0));
    case 'mod': return f(1) ? f(0) % f(1) : 0;
    case 'table': return interp(e.t, f(0));
    case 'cond': return evalCond(e.c, get) ? 1 : 0;
    default: return 0;
  }
}
export function evalCond(c, get) {
  if (!c) return true;
  const val = x => x.p !== undefined ? get(x.p) : x.e !== undefined ? evalExpr(x.e, get) : x.v;
  const cmp = (x, y) => (typeof x === 'string' || typeof y === 'string') ? String(x ?? '').localeCompare(String(y ?? '')) : (+x || 0) - (+y || 0);
  switch (c.op) {
    case 'and': return c.a.every(x => evalCond(x, get));
    case 'or': return c.a.some(x => evalCond(x, get));
    case 'not': return !evalCond(c.a[0], get);
    case 'prop': { const v = get(c.p); return typeof v === 'string' ? v !== '' && v !== 'false' : !!(+v); }
    case 'eq': return cmp(val(c.l), val(c.r)) === 0 || (typeof val(c.l) !== 'string' && Math.abs(cmp(val(c.l), val(c.r))) < 1e-6);
    case 'ne': return cmp(val(c.l), val(c.r)) !== 0;
    case 'lt': return cmp(val(c.l), val(c.r)) < 0;
    case 'le': return cmp(val(c.l), val(c.r)) <= 0;
    case 'gt': return cmp(val(c.l), val(c.r)) > 0;
    case 'ge': return cmp(val(c.l), val(c.r)) >= 0;
    case 'true': return true; case 'false': return false;
    default: return true;
  }
}
// all property names an expression/condition/value refers to
export function propsOf(x, out = new Set()) {
  if (!x || typeof x !== 'object') return out;
  if (Array.isArray(x)) { x.forEach(y => propsOf(y, out)); return out; }
  if (typeof x.p === 'string') out.add(x.p);
  if (typeof x.prop === 'string') out.add(x.prop);
  for (const k of ['a', 'c', 'l', 'r', 'e', 'expr', 'cond']) if (x[k]) propsOf(x[k], out);
  return out;
}
