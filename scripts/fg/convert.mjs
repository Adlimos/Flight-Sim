// Convert a FlightGear aircraft model (XML + AC3D/3DS + textures) into an animated glTF (.glb) for the app.
//
//   node scripts/fg/convert.mjs <id> [--src <dir>] [--out public/models] [--report]
//
// The model XML's animations (gear, doors, control surfaces, fans, propellers ...) are kept: every part is
// grouped by the stack of animations that moves it, each group becomes a named node, and the stack is
// written into the file (asset.extras.fg) for src/world/aircraftVisual.js to evaluate every frame. Animations
// driven by properties the sim does not have are evaluated once and baked in. Interiors, lights and
// ground equipment are left out. Output frame: x forward, y left, z up, origin at the flight model's
// reference point, gear aligned with the flight model's gear legs.
import { existsSync, readdirSync, statSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, basename, extname } from 'node:path';
import { execFileSync } from 'node:child_process';
import earcut from 'earcut';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { weld, dedup, prune, meshopt, quantize, join as joinPrims } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import { loadPropertyList, kids, kid, txt, num } from './xml.mjs';
import { readAC, mul4, xform, xdir, I4 } from './ac3d.mjs';
import { read3DS } from './tds.mjs';
import { CONFIG } from './aircraft.mjs';
import { AIRCRAFT } from '../../src/sim/aircraft.js';
import { normProp, isDynamic, evalValue, evalCond, propsOf, interp, propValue } from '../../src/models/fgProps.js';

const args = process.argv.slice(2);
const id = args[0];
const opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const SRC = opt('--src') || process.env.FG_SRC || '/tmp/fg-src';
const OUT = resolve(opt('--out') || 'public/models');
const cfg = CONFIG[id];
if (!cfg) { console.error('unknown aircraft id', id, 'known:', Object.keys(CONFIG).join(' ')); process.exit(1); }
const spec = AIRCRAFT.find(a => a.id === id);

// ------------------------------------------------------------------ files
const findRoot = name => {
  for (const c of [join(SRC, name), join(SRC, name, name)]) {
    if (!existsSync(c)) continue;
    const sub = readdirSync(c).filter(f => f.startsWith('flightgear-fgaddon'));
    return sub.length ? join(c, sub[0]) : c;
  }
  return cfg.root && existsSync(cfg.root) ? cfg.root : null;
};
const ROOT = cfg.root || findRoot(cfg.dir);
if (!ROOT) { console.error('aircraft source not found under', SRC, cfg.dir); process.exit(1); }
const byBase = new Map();
(function index(d) { for (const f of readdirSync(d)) { const p = join(d, f); const s = statSync(p); if (s.isDirectory()) index(p); else { const k = f.toLowerCase(); if (!byBase.has(k)) byBase.set(k, []); byBase.get(k).push(p); } } })(ROOT);
const warn = new Set();
function resolveFG(p, dir) {
  if (!p) return null;
  p = p.trim().replace(/\\/g, '/');
  const m = /^\/?Aircraft\/([^/]+)\/(.*)$/.exec(p);
  if (m) {
    if (m[1] === cfg.dir || m[1] === cfg.fgName || (cfg.aliases || []).includes(m[1])) { const f = join(ROOT, m[2]); if (existsSync(f)) return f; }
    const f = join(ROOT, m[2]); if (existsSync(f)) return f;
    warn.add('outside the aircraft: ' + p); return null;
  }
  const f = resolve(dir, p);
  if (existsSync(f)) return f;
  const g = join(ROOT, p); if (existsSync(g)) return g;
  warn.add('missing: ' + p); return null;
}
// cfg.textureSwap: { 'fuse-main.png': 'Models/Liveries/.../X.png' } replaces textures by file name (liveries
// that FlightGear applies from Nasal)
const swaps = new Map(Object.entries(cfg.textureSwap || {}).map(([k, v]) => [k.toLowerCase(), join(ROOT, v)]));
const texFile = (t, dir) => {
  if (!t) return null;
  const sw = swaps.get(basename(t.replace(/\\/g, '/')).toLowerCase());
  if (sw && existsSync(sw)) return sw;
  const f = resolve(dir, t.replace(/\\/g, '/'));
  if (existsSync(f)) return f;
  const c = byBase.get(basename(t).toLowerCase());
  if (c) return c[0];
  // FlightGear falls back to .png/.rgb variants
  for (const ext of ['.png', '.rgb', '.dds', '.jpg']) { const d = byBase.get(basename(t, extname(t)).toLowerCase() + ext); if (d) return d[0]; }
  warn.add('texture missing: ' + t); return null;
};

// ------------------------------------------------------------------ scene graph
let nodeId = 0;
class SNode {
  constructor(name, parent) { this.id = nodeId++; this.name = name || ''; this.kids = []; this.anims = []; this.mesh = null; this.parent = parent || null; }
  *walk() { yield this; for (const k of this.kids) yield* k.walk(); }
}
const excluded = p => (cfg.excludePaths || DEFAULT_EXCLUDE).some(re => re.test(p));
const DEFAULT_EXCLUDE = [/flight-?deck|cockpit|cabin|interior|instrument|panel|pedestal|overhead|seat|pilot|crew|mcdu|\bcdu|fmc|push-?back|goldhofer|tug|light-?cone|\blights?\b\/|effects\/|walker|chock|\bcone|stair|towbar|yoke|throttle|glare-?shield|ecam|efis|eicas|\bpfd|human|people|passenger|jetway|\bgpu\b|tiller|wipers?|ext-?pwr|services|tyre-?smoke|tire-?smoke|contrail|vapou?r|fuel-?truck|catering|baggage|reflection|procedural|shadow|logo-?light|landing-?light|beacon|strobe|nav-?light|\bhalo|flash/i];
const objExcluded = n => (cfg.excludeObjects || []).some(re => re.test(n)) || /shadow|light-?cone|landing-?light-?beam|\bhalo\b|procedural/i.test(n);

const offsetsM = el => {
  if (!el) return I4;
  const x = num(el, 'x-m', 0), y = num(el, 'y-m', 0), z = num(el, 'z-m', 0);
  const h = num(el, 'heading-deg', 0) * Math.PI / 180, pt = num(el, 'pitch-deg', 0) * Math.PI / 180, r = num(el, 'roll-deg', 0) * Math.PI / 180;
  const Rz = a => [Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const Ry = a => [Math.cos(a), 0, -Math.sin(a), 0, 0, 1, 0, 0, Math.sin(a), 0, Math.cos(a), 0, 0, 0, 0, 1];
  const Rx = a => [1, 0, 0, 0, 0, Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1];
  const T = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
  // simgear: rotate(pitch about y, roll about x, heading about z), then translate
  return mul4(T, mul4(Rz(h), mul4(Rx(r), Ry(pt))));
};

function geometryNodes(file, M, parent) {
  const ext = extname(file).toLowerCase();
  let ac;
  try { ac = ext === '.3ds' ? read3DS(file) : readAC(file); } catch (e) { warn.add(`${basename(file)}: ${e.message}`); return null; }
  const dir = dirname(file);
  // FlightGear turns AC3D's y-up into z-up: (x, y, z) -> (x, -z, y)
  const AC = ext === '.3ds' ? I4 : [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];
  const conv = (o, par) => {
    const n = new SNode(o.name, par);
    const Mo = mul4(M, mul4(AC, o.M));
    if (o.verts.length && o.surfs.length) {
      n.mesh = { verts: o.verts.map(v => xform(Mo, v)), surfs: o.surfs, texture: texFile(o.texture, dir), texrep: o.texrep, texoff: o.texoff, crease: o.crease, materials: ac.materials, src: basename(file) };
    }
    n.lineVerts = o.verts.length && !o.surfs.some(s => (s.flags & 0xf) === 0) ? o.verts.map(v => xform(Mo, v)) : null;
    if (o.verts.length) n.allVerts = n.mesh ? n.mesh.verts : o.verts.map(v => xform(Mo, v));
    for (const k of o.kids) n.kids.push(conv(k, n));
    return n;
  };
  const root = conv(ac.root, parent);
  root.name = root.name || basename(file);
  return root;
}

const animsAll = []; // { el, type, scope:SNode, frame:M, params, order }
function loadModel(file, M, name, parent, overlay, depth = 0) {
  const ext = extname(file).toLowerCase();
  if (ext !== '.xml') { const g = geometryNodes(file, M, parent); if (g && name) g.name = name; return g; }
  const el = loadPropertyList(file, resolveFG);
  const dir = dirname(file);
  const Mx = mul4(M, offsetsM(kid(el, 'offsets')));
  const group = new SNode(name || basename(file, '.xml'), parent);
  group.xml = file;
  const params = { ...paramsOf(kid(el, 'params')), ...(overlay || {}) };
  const path = txt(el, 'path');
  if (path) {
    const f = resolveFG(path, dir);
    if (f) { const g = loadModel(f, Mx, null, group, null, depth + 1); if (g) group.kids.push(g); }
  }
  for (const m of kids(el, 'model')) {
    const p = txt(m, 'path');
    if (!p || excluded(p) || excluded(txt(m, 'name', ''))) continue;
    const f = resolveFG(p, dir);
    if (!f || depth > 10) continue;
    const ov = paramsOf(kid(kid(m, 'overlay'), 'params'));
    const sub = loadModel(f, mul4(Mx, offsetsM(kid(m, 'offsets'))), txt(m, 'name', null), group, ov, depth + 1);
    if (sub) group.kids.push(sub);
  }
  for (const a of kids(el, 'animation')) animsAll.push({ el: a, scope: group, frame: Mx, params, file });
  return group;
}
function paramsOf(el) {
  const out = {};
  if (!el) return out;
  const rec = (e, pre) => { for (const c of e.children) { const k = pre + c.tag + (c.attrs.n ? `[${c.attrs.n}]` : ''); if (c.children.length) rec(c, k + '/'); else out[k] = c.text.trim(); } };
  rec(el, '');
  return out;
}

// ------------------------------------------------------------------ animations -> JSON
const defaults = { ...(cfg.defaults || {}) };
const overrides = { ...(cfg.runtime || {}), ...(cfg.overrides || {}) };
// property aliases declared in the aircraft's -set.xml files (multiplayer generic properties mostly):
// sim/multiplay/generic/float[7] -> controls/flight/aileron-left
const aliasMap = new Map(), setValues = new Map();
for (const f of readdirSync(ROOT).filter(f => /-set\.xml$/.test(f)).sort((a, b) => (b.startsWith(cfg.setFile || '~') ? 1 : 0) - (a.startsWith(cfg.setFile || '~') ? 1 : 0))) {
  let tree; try { tree = loadPropertyList(join(ROOT, f), resolveFG); } catch { continue; }
  (function rec(el, path) {
    const cnt = {};
    for (const c of el.children) {
      if (!c.tag) continue;
      const i = c.attrs.n !== undefined ? +c.attrs.n : (cnt[c.tag] = (cnt[c.tag] ?? -1) + 1);
      const p = path + (path ? '/' : '') + c.tag + (i ? `[${i}]` : '');
      if (c.attrs.alias && !aliasMap.has(p)) aliasMap.set(p, normProp(c.attrs.alias));
      else if (!c.children.some(k => k.tag) && c.text.trim() && !setValues.has(p)) setValues.set(p, c.text.trim());
      rec(c, p);
    }
  })(tree, '');
}
// livery: a FlightGear livery XML (sets sim/model/livery/texture...) used by material animations
const liveryProps = new Map();
const liveryFile = cfg.livery ? join(ROOT, cfg.livery) : null;
const liveryDir = liveryFile ? dirname(liveryFile) : null;
if (liveryFile) {
  const tree = loadPropertyList(liveryFile, resolveFG);
  (function rec(el, path) {
    const cnt = {};
    for (const c of el.children) {
      if (!c.tag) continue;
      const i = c.attrs.n !== undefined ? +c.attrs.n : (cnt[c.tag] = (cnt[c.tag] ?? -1) + 1);
      const p = path + (path ? '/' : '') + c.tag + (i ? `[${i}]` : '');
      if (!c.children.some(k => k.tag)) liveryProps.set(p, c.text.trim()); else rec(c, p);
    }
  })(tree, '');
}
// (start-up values of properties the sim drives, such as engine N1, are not frozen in)
for (const [k, v] of [...liveryProps, ...setValues]) if (!(k in defaults) && !isDynamic(k, overrides)) defaults[k] = v !== '' && !isNaN(+v) ? +v : v;
const unalias = p => { for (let i = 0; i < 4 && aliasMap.has(normProp(p)); i++) p = aliasMap.get(normProp(p)); return p; };
function propRef(el, params) {
  // <property>name</property> or <property alias="../../params/x"/>
  if (!el) return null;
  if (el.attrs.alias) { const k = el.attrs.alias.replace(/^(?:\/|(?:\.\.\/)+)?params\//, ''); return params[k] != null ? unalias(params[k]) : null; }
  return el.text.trim() ? unalias(el.text.trim()) : null;
}
function exprJSON(el, params) {
  if (!el) return null;
  const a = () => el.children.filter(c => c.tag).map(c => exprJSON(c, params));
  switch (el.tag) {
    case 'expression': return el.children.length ? exprJSON(el.children[0], params) : null;
    case 'property': return { op: 'property', p: propRef(el, params) };
    case 'value': return { op: 'value', v: parseFloat(el.text) || 0 };
    case 'sum': case 'difference': case 'product': case 'quotient': case 'abs': case 'sin': case 'cos': case 'tan': case 'asin': case 'acos': case 'atan': case 'atan2': case 'sqr': case 'sqrt': case 'pow': case 'deg2rad': case 'rad2deg': case 'min': case 'max': case 'floor': case 'ceil': case 'mod':
      return { op: el.tag, a: a() };
    case 'neg': return { op: 'neg', a: a() };
    case 'clip': return { op: 'clip', lo: num(el, 'clipMin', -Infinity), hi: num(el, 'clipMax', Infinity), a: el.children.filter(c => !['clipMin', 'clipMax'].includes(c.tag)).map(c => exprJSON(c, params)) };
    case 'table': {
      const input = el.children.find(c => c.tag !== 'entry');
      return { op: 'table', a: [exprJSON(input, params)], t: kids(el, 'entry').map(e => [num(e, 'ind', 0), num(e, 'dep', 0)]) };
    }
    default: if (el.children.length === 1) return exprJSON(el.children[0], params); return { op: 'value', v: parseFloat(el.text) || 0 };
  }
}
function condJSON(el, params) {
  if (!el) return null;
  const sub = () => el.children.map(c => condJSON(c, params)).filter(Boolean);
  const side = c => c.tag === 'property' ? { p: propRef(c, params) } : c.tag === 'value' ? { v: isNaN(+c.text) || c.text.trim() === '' ? c.text.trim() : +c.text } : c.tag === 'expression' ? { e: exprJSON(c, params) } : { v: 0 };
  const two = op => { const s = el.children.filter(c => ['property', 'value', 'expression'].includes(c.tag)); return { op, l: side(s[0] || { tag: 'value', text: '0' }), r: side(s[1] || { tag: 'value', text: '0' }) }; };
  switch (el.tag) {
    case 'condition': case 'and': { const s = sub(); return s.length === 1 && el.tag === 'condition' ? s[0] : { op: 'and', a: s }; }
    case 'or': return { op: 'or', a: sub() };
    case 'not': return { op: 'not', a: sub() };
    case 'property': return { op: 'prop', p: propRef(el, params) };
    case 'equals': return two('eq'); case 'not-equals': return two('ne');
    case 'less-than': return two('lt'); case 'less-than-equals': return two('le');
    case 'greater-than': return two('gt'); case 'greater-than-equals': return two('ge');
    default: return null;
  }
}
function valueJSON(el, params, unit) {
  const v = {};
  const p = kid(el, 'property');
  const ex = kid(el, 'expression');
  if (ex) v.expr = exprJSON(ex, params);
  else if (p) v.prop = propRef(p, params);
  const t = kid(el, 'interpolation');
  if (t) v.table = kids(t, 'entry').map(e => [num(e, 'ind', 0), num(e, 'dep', 0)]);
  const f = num(el, 'factor', undefined); if (f !== undefined) v.factor = f;
  const o = num(el, 'offset' + unit, undefined) ?? num(el, 'offset', undefined); if (o !== undefined) v.offset = o;
  const mn = num(el, 'min' + unit, undefined); if (mn !== undefined) v.min = mn;
  const mx = num(el, 'max' + unit, undefined); if (mx !== undefined) v.max = mx;
  if (v.prop === null) delete v.prop;
  return v;
}
// lookups by object name inside an animation's scope (the XML's subtree)
const aliases = new Map(); // animation <name> -> [{ scope, members }]
function findNodes(scope, name) {
  const out = [];
  for (const n of scope.walk()) if (n.name === name) out.push(n);
  // a named animation group defined in this subtree (see installAnimations)
  for (const g of aliases.get(name) || []) {
    let inside = false;
    for (let p = g.scope; p; p = p.parent) if (p === scope) { inside = true; break; }
    if (inside) for (const m of g.members) { out.push(m); viaGroup.set(m, Math.max(viaGroup.get(m) ?? -1, g.index)); }
  }
  return out;
}
// per findNodes() call: members reached through a group -> that group's index (later groups wrap earlier ones)
let viaGroup = new Map();
const getStatic = p => { const k = normProp(p); if (k in defaults) return defaults[k]; return 0; };
const dynamicProps = new Map(), staticProps = new Map();
function classify(props) {
  let dyn = false;
  for (const p of props) {
    if (!p) continue;
    const k = normProp(p);
    if (isDynamic(k, overrides) && !(k in defaults)) { dyn = true; dynamicProps.set(k, (dynamicProps.get(k) || 0) + 1); }
    else staticProps.set(k, (staticProps.get(k) || 0) + 1);
  }
  return dyn;
}

let groupsMade = 0;
function installAnimations() {
  const types = new Map();
  animsAll.forEach((A, order) => {
    const el = A.el, type = txt(el, 'type', '');
    types.set(type, (types.get(type) || 0) + 1);
    const names = kids(el, 'object-name').map(o => o.text.trim()).filter(Boolean);
    viaGroup = new Map();
    let targets = names.length ? [...new Set(names.flatMap(n => findNodes(A.scope, n)))] : [A.scope];
    const grpOf = new Map(viaGroup);
    // <name> on an animation names the set of objects it moves; later animations can target that name
    // (gear legs, propeller assemblies, ...) and then apply to every member. An object can be in several
    // such sets (an ATR blade is in "6-blade prop", "Slow fan" and "Fan"), so nothing is re-parented: the
    // animation is attached to each member, where document order keeps earlier animations outermost.
    const gname = txt(el, 'name', '').trim();
    if (gname && names.length && targets.length) {
      const isAnc = (a, b) => { for (let p = b.parent; p; p = p.parent) if (p === a) return true; return false; };
      const members = targets.filter(m => !targets.some(o => o !== m && isAnc(o, m)));
      (aliases.get(gname) || aliases.set(gname, []).get(gname)).push({ scope: A.scope, members, index: groupsMade++ });
    }
    if (!type) return;
    if (!targets.length) return;
    const F = A.frame;
    const center = () => { const c = kid(el, 'center'); return xform(F, [num(c, 'x-m', 0), num(c, 'y-m', 0), num(c, 'z-m', 0)]); };
    const axisOf = (deflt) => {
      const ax = kid(el, 'axis');
      if (ax && kid(ax, 'object-name')) {
        const ln = findNodes(A.scope, txt(ax, 'object-name'))[0];
        const v = ln?.allVerts;
        if (v && v.length >= 2) { for (const n of findNodes(A.scope, txt(ax, 'object-name'))) n.hide = true; return { c: v[0].map((x, i) => (x + v[1][i]) / 2), d: norm3(v[1].map((x, i) => x - v[0][i])) }; }
      }
      if (ax && kid(ax, 'x1-m') !== undefined) {
        const p1 = xform(F, [num(ax, 'x1-m', 0), num(ax, 'y1-m', 0), num(ax, 'z1-m', 0)]), p2 = xform(F, [num(ax, 'x2-m', 0), num(ax, 'y2-m', 0), num(ax, 'z2-m', 0)]);
        return { c: p1.map((x, i) => (x + p2[i]) / 2), d: norm3(p2.map((x, i) => x - p1[i])) };
      }
      const d = ax ? [num(ax, 'x', 0), num(ax, 'y', 0), num(ax, 'z', 0)] : deflt;
      return { c: center(), d: norm3(xdir(F, d)) };
    };
    let rec = null;
    switch (type) {
      case 'rotate': case 'spin': {
        const v = valueJSON(el, A.params, '-deg');
        if (type === 'spin') { const rp = kid(el, 'rpm-property'); if (rp && !v.prop) v.prop = propRef(rp, A.params); }
        const { c, d } = axisOf([0, 0, 1]);
        rec = { type, v, center: c, axis: d };
        break;
      }
      case 'translate': {
        const v = valueJSON(el, A.params, '-m');
        const { d } = axisOf([1, 0, 0]);
        rec = { type, v, axis: d };
        break;
      }
      case 'select': rec = { type, cond: condJSON(kid(el, 'condition'), A.params) }; break;
      case 'range': {
        const mn = num(el, 'min-m', 0), mnp = kid(el, 'min-property');
        if (mn > 0.5 || mnp) for (const t of targets) t.drop = true;
        return;
      }
      case 'billboard': for (const t of targets) t.drop = true; return;
      case 'scale': {
        // rarely used on exteriors; evaluated statically
        const s = [num(el, 'x-offset', 1), num(el, 'y-offset', 1), num(el, 'z-offset', 1)];
        if (s.some(x => x !== 1)) { const c = center(); rec = { type: 'const', m: scaleAbout(c, s) }; }
        else return;
        break;
      }
      case 'locked-track': {
        // gear linkages that track another part (two-bone IK in FlightGear): kept in their gear-down pose
        // and shown only while that gear is fully down. Gear: nose near the centreline, else by side.
        const c = kid(el, 'center'), y = num(c, 'y-m', 0);
        const gi = Math.abs(y) < 1 ? 0 : y < 0 ? 1 : 2;
        const slaves = kids(el, 'slave-name').flatMap(o => findNodes(A.scope, o.text.trim()));
        targets.push(...slaves);
        rec = { type: 'select', cond: { op: 'gt', l: { p: `gear/gear[${gi}]/position-norm` }, r: { v: 0.97 } } };
        break;
      }
      case 'material': {
        // livery texture swap: <property-base>sim/model/livery</property-base><texture-prop>texture</texture-prop>
        const tp = txt(el, 'texture-prop', ''), lit = txt(el, 'texture', '');
        let t = null;
        if (tp) { const base = txt(el, 'property-base', ''); t = liveryProps.get(normProp((base ? base + '/' : '') + tp)); }
        else if (lit) t = lit;
        if (!t) return;
        const f = texFile(t, dirname(A.file)) || (liveryDir && texFile(t, liveryDir));
        if (!f) return;
        for (const tg of targets) for (const n of tg.walk()) if (n.mesh?.texture) n.mesh.texture = f;
        return;
      }
      default: return; // textranslate, pick, noshadow, light, flash ... not needed
    }
    const refs = propsOf(rec.v || {}); propsOf(rec.cond, refs);
    if (rec.type === 'spin' && rec.v.prop) refs.add(rec.v.prop);
    rec.dynamic = classify(refs);
    if (!rec.dynamic) {
      // bake: evaluate once with the static defaults
      if (rec.type === 'select') { if (!evalCond(rec.cond, getStatic)) for (const t of targets) t.drop = true; return; }
      if (rec.type === 'spin') return;
      const m = animMatrix(rec, getStatic);
      if (isIdentity(m)) return;
      rec = { type: 'const', m };
    }
    rec.order = order; rec.label = names.slice(0, 3).join(',');
    for (const t of targets) { t.anims.push(rec); if (grpOf.has(t)) (t.animGrp ||= new Map()).set(rec, grpOf.get(t)); }
  });
  return types;
}
const norm3 = v => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
const isIdentity = m => m.every((x, i) => Math.abs(x - I4[i]) < 1e-6);
function scaleAbout(c, s) { return mul4([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, c[0], c[1], c[2], 1], mul4([s[0], 0, 0, 0, 0, s[1], 0, 0, 0, 0, s[2], 0, 0, 0, 0, 1], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -c[0], -c[1], -c[2], 1])); }
export function rotAbout(c, d, deg) {
  const a = deg * Math.PI / 180, s = Math.sin(a), co = Math.cos(a), t = 1 - co, [x, y, z] = d;
  const R = [t * x * x + co, t * x * y + s * z, t * x * z - s * y, 0, t * x * y - s * z, t * y * y + co, t * y * z + s * x, 0, t * x * z + s * y, t * y * z - s * x, t * z * z + co, 0, 0, 0, 0, 1];
  return mul4([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, c[0], c[1], c[2], 1], mul4(R, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -c[0], -c[1], -c[2], 1]));
}
function animMatrix(rec, get) {
  if (rec.type === 'const') return rec.m;
  if (rec.type === 'rotate') return rotAbout(rec.center, rec.axis, evalValue(rec.v, get));
  if (rec.type === 'translate') { const o = evalValue(rec.v, get); return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, rec.axis[0] * o, rec.axis[1] * o, rec.axis[2] * o, 1]; }
  return I4;
}

// ------------------------------------------------------------------ geometry
function triangulate(pts) {
  if (pts.length === 3) return [0, 1, 2];
  if (pts.length === 4) return [0, 1, 2, 0, 2, 3];
  // project onto the dominant plane of the polygon (Newell normal)
  const n = newell(pts);
  const ax = Math.abs(n[0]) > Math.abs(n[1]) ? (Math.abs(n[0]) > Math.abs(n[2]) ? 0 : 2) : (Math.abs(n[1]) > Math.abs(n[2]) ? 1 : 2);
  const u = (ax + 1) % 3, v = (ax + 2) % 3;
  const flat = []; for (const p of pts) flat.push(p[u], p[v]);
  const tri = earcut(flat);
  if (!tri.length) { const t = []; for (let i = 1; i < pts.length - 1; i++) t.push(0, i, i + 1); return t; }
  // keep the polygon's winding
  const a = tri.slice(0, 3).map(i => pts[i]);
  const tn = cross(sub3(a[1], a[0]), sub3(a[2], a[0]));
  if (tn[0] * n[0] + tn[1] * n[1] + tn[2] * n[2] < 0) for (let i = 0; i < tri.length; i += 3) [tri[i + 1], tri[i + 2]] = [tri[i + 2], tri[i + 1]];
  return tri;
}
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function newell(p) {
  const n = [0, 0, 0];
  for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; n[0] += (a[1] - b[1]) * (a[2] + b[2]); n[1] += (a[2] - b[2]) * (a[0] + b[0]); n[2] += (a[0] - b[0]) * (a[1] + b[1]); }
  return norm3(n);
}

// ------------------------------------------------------------------ main
const mainXML = resolveFG(cfg.model, ROOT);
console.log(`${id}: ${cfg.dir} ${cfg.model}`);
const scene = loadModel(mainXML, I4, 'root', null, null);
const types = installAnimations();

// leaves with their animation stacks: ancestors' animations wrap descendants'; at one node, earlier = outer
const leaves = [];
const dropped = new Map();
(function visit(n, stack, drop) {
  if (!drop && (n.drop || n.hide || objExcluded(n.name))) { drop = true; let t = 0; for (const k of n.walk()) t += k.mesh ? k.mesh.surfs.length : 0; if (t) dropped.set(n.name + (n.drop ? '' : n.hide ? ' (axis)' : ' (name)'), t); }
  // a node's own animations: those reaching it through a named group wrap its direct ones (the group is a
  // parent node in FlightGear), later groups wrapping earlier ones; otherwise earlier = outer
  const g = n.animGrp;
  const own = g ? n.anims.map((r, i) => [r, i]).sort((a, b) => (g.get(b[0]) ?? -1) - (g.get(a[0]) ?? -1) || a[1] - b[1]).map(x => x[0]) : n.anims;
  const st = stack.concat(own);
  if (n.mesh && !drop) leaves.push({ n, stack: st });
  for (const k of n.kids) visit(k, st, drop);
})(scene, [], false);

// output frame: FlightGear (x aft, y right, z up) -> app (x fwd, y left, z up), then aligned to the gear
const toOut0 = p => [-p[0], -p[1], p[2]];
// stretch (fuselage plugs) in the FlightGear frame
let plugs = []; // set once the main gear is known: [{ at: FlightGear x, len }]
const stretchX = x => x + plugs.reduce((s, pl) => s + (x > pl.at ? pl.len : 0), 0);
const S = p => plugs.length ? [stretchX(p[0]), p[1], p[2]] : p;

// gear contact points (gear down): the lowest vertices of parts animated by each gear's position
const gearAnim = /gear\/gear(?:\[(\d+)\])?\/(?:position-norm|compression|rollspeed|steering)|gear\/unit(?:\[(\d+)\])?\/(?:pos-norm|compression)/;
const contact = new Map(), restLow = new Map();
// the sim's state at rest on the ground: gear down, struts at their static compression
const restSt = { gearPos: 1, onGround: true, gs: 0, steer: 0, surf: {}, engines: [], flapFrac: 0, spoiler: 0, legs: spec.gear.legs, fgGearOrder: cfg.gearOrder, gearCompress: spec.gear.legs.map(() => 0.45) };
const restGet = p => { const k = normProp(p); if (k in defaults) return defaults[k]; return propValue(k, restSt, overrides) ?? 0; };
for (const L of leaves) {
  const g = L.stack.map(r => propsOf(r.v || {}, propsOf(r.cond))).flatMap(s => [...s]).map(p => gearAnim.exec(normProp(p))).find(Boolean);
  if (!g) continue;
  const gi = +(g[1] || g[2] || 0);
  let M = I4;
  for (const r of L.stack) if (r.type !== 'select' && r.type !== 'spin') M = mul4(M, animMatrix(r, restGet));
  for (const v of L.n.mesh.verts) { const z = xform(M, v)[2]; if (z < (restLow.get(gi) ?? Infinity)) restLow.set(gi, z); }
  for (const v of L.n.mesh.verts) {
    const c = contact.get(gi) || { z: Infinity, pts: [] };
    if (v[2] < c.z - 1e-3) { c.z = v[2]; c.pts = [v]; } else if (v[2] < c.z + 0.02) c.pts.push(v);
    contact.set(gi, c);
  }
}
const gearPts = [...contact.entries()].sort((a, b) => a[0] - b[0]).map(([gi, c]) => {
  const x = c.pts.reduce((s, p) => s + p[0], 0) / c.pts.length, y = c.pts.reduce((s, p) => s + p[1], 0) / c.pts.length;
  return { gi, x, y, z: c.z };
});
// align: mains' mean x to the spec's main legs, extended tyre bottoms to the legs' uncompressed contact
const legs = spec.gear.legs.filter(l => !l.aux);
const mainsSpec = legs.filter(l => !l.steer || l.x < 0);
const specMainX = mainsSpec.reduce((s, l) => s + l.x, 0) / mainsSpec.length;
const z0 = Math.max(...legs.map(l => l.z + (l.stroke ?? spec.gear.stroke ?? 0.35) * 0.45));
// nose: the most forward contact (FlightGear x points aft); mains: the rest, except tail bumpers well above
// the lowest contact
const fgLow = gearPts.length ? Math.min(...gearPts.map(g => g.z)) : 0;
const fgNose = gearPts.length ? gearPts.reduce((a, g) => (g.x < a.x ? g : a), gearPts[0]) : null;
const mainsFG = gearPts.filter(g => g !== fgNose && g.z < fgLow + 0.8);
const fgMainX = mainsFG.length ? mainsFG.reduce((s, g) => s + g.x, 0) / mainsFG.length : 0;
// plugs are given by distance forward of the main gear (out frame); in FlightGear x that is fgMainX - d
plugs = (cfg.plugs || []).map(p => ({ at: p.at ?? fgMainX - p.fromMain, len: p.len }));
const fgLowZ = gearPts.length ? Math.min(...gearPts.map(g => g.z)) : 0;
// vertical: the mains' tyres, posed at rest, sit on the ground under the spec's main legs at their static
// compression (leg z is the static contact, z down)
const specMainZ = mainsSpec.reduce((s, l) => s + l.z, 0) / mainsSpec.length;
const restMainZ = mainsFG.length ? Math.min(...mainsFG.map(g => restLow.get(g.gi) ?? g.z)) : fgLowZ;
const off = cfg.align || [specMainX + stretchX(fgMainX), 0, -specMainZ - restMainZ];
// the other gears (nose, tail): FlightGear's compression scale differs from ours, so find the factor on
// the strut compression that puts each tyre on the ground at rest (stored as compScale for the app)
const compScale = {};
const legOf = gi => spec.gear.legs[(cfg.gearOrder || [])[gi] ?? gi];
const gearLeaves = gi => leaves.filter(L => L.stack.some(r => [...propsOf(r.v || {}, propsOf(r.cond))].some(p => { const m = gearAnim.exec(normProp(p)); return m && +(m[1] || m[2] || 0) === gi; })));
const restLowWith = (gi, scale) => {
  const st = { ...restSt, fgCompScale: { [gi]: scale } };
  const get = p => { const k = normProp(p); if (k in defaults) return defaults[k]; return propValue(k, st, overrides) ?? 0; };
  let low = Infinity;
  for (const L of gearLeaves(gi)) { let M = I4; for (const r of L.stack) if (r.type !== 'select' && r.type !== 'spin') M = mul4(M, animMatrix(r, get)); for (const v of L.n.mesh.verts) low = Math.min(low, xform(M, v)[2]); }
  return low + off[2];
};
for (const g of gearPts) {
  if (mainsFG.includes(g) || !legOf(g.gi)) continue;
  const ground = -legOf(g.gi).z;
  let lo = 0, hi = 8;
  const f = k => restLowWith(g.gi, k) - ground;
  if (Math.sign(f(lo)) === Math.sign(f(hi))) { if (args.includes("--report")) console.log(`  gear ${g.gi}: rest offset ${f(0).toFixed(3)} at no compression, ${f(1).toFixed(3)} at ours, ${f(8).toFixed(3)} at 8x`); continue; }
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (Math.sign(f(m)) === Math.sign(f(lo))) lo = m; else hi = m; }
  compScale[g.gi] = +((lo + hi) / 2).toFixed(3);
  restLow.set(g.gi, restLowWith(g.gi, compScale[g.gi]) - off[2]);
}
const restReport = gearPts.map(g => ({ gi: g.gi, restZ: +((restLow.get(g.gi) ?? g.z) + off[2]).toFixed(3), scale: compScale[g.gi] }));
const toOut = p => { const q = toOut0(S(p)); return [q[0] + off[0], q[1] + off[1], q[2] + off[2]]; };
const dirOut = d => toOut0(d);

// group leaves by stack
const groups = new Map();
for (const L of leaves) {
  const dyn = L.stack;
  const key = dyn.map(r => animsKey(r)).join('|');
  if (!groups.has(key)) groups.set(key, { stack: dyn, leaves: [] });
  groups.get(key).leaves.push(L);
}
function animsKey(r) { if (!r._k) r._k = 'a' + (animsKey.n = (animsKey.n || 0) + 1); return r._k; }

// textures: convert in one Python pass
const texList = [...new Set(leaves.map(L => L.n.mesh.texture).filter(Boolean))];
const tmp = join(OUT, '.tmp-' + id);
mkdirSync(tmp, { recursive: true });
const texInfo = new Map();
if (texList.length) {
  const jobs = texList.map((f, i) => ({ src: f, dst: join(tmp, 't' + i), max: cfg.texMax || 1024 }));
  const res = JSON.parse(execFileSync('python3', ['-I', join(dirname(new URL(import.meta.url).pathname), 'textures.py')], { input: JSON.stringify(jobs), maxBuffer: 1 << 26 }).toString());
  res.forEach((r, i) => { if (r.ok) texInfo.set(texList[i], r); else warn.add('texture failed: ' + basename(texList[i]) + ' ' + r.err); });
}

// build glTF
const doc = new Document();
const buf = doc.createBuffer();
const rootNode = doc.createNode('aircraft');
doc.createScene('scene').addChild(rootNode);
const texCache = new Map(), matCache = new Map();
function material(m, texPath, twoSided) {
  const t = texPath ? texInfo.get(texPath) : null;
  const trans = m.trans || 0;
  const key = [m.rgb.join(), (m.emis || []).join(), m.shi, trans, t?.file || '', twoSided].join(';');
  if (matCache.has(key)) return matCache.get(key);
  const mat = doc.createMaterial('m' + matCache.size);
  const shin = Math.min(1, (m.shi || 0) / 128), spec = Math.max(...(m.spec || [0, 0, 0]));
  mat.setBaseColorFactor([...m.rgb.map(c => Math.min(1, c)), 1 - trans]);
  mat.setMetallicFactor(t ? 0.02 : Math.min(0.15, 0.02 + spec * 0.12)).setRoughnessFactor(Math.max(0.3, 0.75 - shin * 0.35 - spec * 0.15));
  const em = (m.emis || [0, 0, 0]).map(c => Math.min(1, c));
  if (em.some(c => c > 0.05) && !cfg.noEmissive) mat.setEmissiveFactor(em.map(c => c * 0.6));
  if (twoSided) mat.setDoubleSided(true);
  let blend = trans > 0.02;
  if (t) {
    if (!texCache.has(t.file)) texCache.set(t.file, doc.createTexture(basename(t.file)).setImage(readFileSync(t.file)).setMimeType(t.mime));
    mat.setBaseColorTexture(texCache.get(t.file));
    if (t.alpha === 'blend') blend = true;
    else if (t.alpha === 'mask') mat.setAlphaMode('MASK').setAlphaCutoff(0.5);
  }
  if (blend) mat.setAlphaMode('BLEND');
  matCache.set(key, mat);
  return mat;
}

const manifest = { version: 1, source: cfg.credit, anims: [], nodes: [], gear: null };
const animIndex = new Map();
const outAnim = r => {
  if (animIndex.has(r)) return animIndex.get(r);
  const o = { type: r.type };
  if (r.type === 'const') o.m = conjugate(r.m);
  if (r.v) o.v = r.v;
  if (r.cond) o.cond = r.cond;
  if (r.center) o.center = toOut(r.center).map(x => +x.toFixed(4));
  if (r.axis) o.axis = dirOut(r.axis).map(x => +x.toFixed(5));
  manifest.anims.push(o);
  animIndex.set(r, manifest.anims.length - 1);
  return manifest.anims.length - 1;
};
// a constant matrix in the FlightGear frame, expressed in the output frame (P M P^-1 for the affine map)
function conjugate(m) {
  const P = [-1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, off[0], off[1], off[2], 1];
  const Pi = [-1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, off[0], off[1], -off[2], 1];
  return mul4(P, mul4(m, Pi)).map(x => +x.toFixed(6));
}

let tris = 0, gi = 0;
for (const [, G] of groups) {
  // geometry per material
  const parts = new Map();
  for (const { n } of G.leaves) {
    const me = n.mesh;
    const crease = Math.cos((me.crease ?? 61) * Math.PI / 180);
    const V = me.verts;
    // face normals and vertex -> faces for smoothing
    const faces = [];
    for (const s of me.surfs) {
      if ((s.flags & 0xf) !== 0 || s.refs.length < 3) continue;
      const pts = s.refs.map(r => V[r[0]]);
      if (pts.some(p => !p)) continue;
      faces.push({ s, pts, n: newell(pts) });
    }
    const vf = new Map();
    faces.forEach((f, i) => f.s.refs.forEach(r => { if (!vf.has(r[0])) vf.set(r[0], []); vf.get(r[0]).push(i); }));
    for (const f of faces) {
      const s = f.s, m = me.materials[s.mat] || me.materials[0] || { rgb: [0.8, 0.8, 0.8] };
      const two = !!(s.flags & 0x20), smooth = !!(s.flags & 0x10);
      const mat = material(m, me.texture, two);
      if (!parts.has(mat)) parts.set(mat, { pos: [], nrm: [], uv: [], idx: [] });
      const P = parts.get(mat);
      const base = P.pos.length / 3;
      for (const r of s.refs) {
        let nn = f.n;
        if (smooth) {
          const acc = [0, 0, 0];
          for (const fi of vf.get(r[0]) || []) { const g = faces[fi].n; if (g[0] * f.n[0] + g[1] * f.n[1] + g[2] * f.n[2] >= crease) { acc[0] += g[0]; acc[1] += g[1]; acc[2] += g[2]; } }
          nn = norm3(acc);
        }
        const p = toOut(V[r[0]]), q = dirOut(nn);
        P.pos.push(p[0], p[1], p[2]); P.nrm.push(q[0], q[1], q[2]);
        P.uv.push(r[1] * me.texrep[0] + me.texoff[0], 1 - (r[2] * me.texrep[1] + me.texoff[1]));
      }
      for (const t of triangulate(f.pts)) P.idx.push(base + t);
    }
  }
  if (!parts.size) continue;
  const name = G.stack.length ? 'fg' + gi++ : 'static' + (gi++);
  const mesh = doc.createMesh(name);
  for (const [mat, P] of parts) {
    if (!P.idx.length) continue;
    tris += P.idx.length / 3;
    const big = P.pos.length / 3 > 65535;
    const prim = doc.createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(P.pos)).setBuffer(buf))
      .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(P.nrm)).setBuffer(buf))
      .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(P.uv)).setBuffer(buf))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(big ? new Uint32Array(P.idx) : new Uint16Array(P.idx)).setBuffer(buf))
      .setMaterial(mat);
    mesh.addPrimitive(prim);
  }
  const node = doc.createNode(name).setMesh(mesh);
  rootNode.addChild(node);
  if (G.stack.length) manifest.nodes.push({ name, stack: G.stack.map(outAnim), label: G.leaves[0].n.name });
}
manifest.gear = gearPts.map(g => { const p = toOut([g.x, g.y, g.z]); return { gi: g.gi, x: +p[0].toFixed(3), y: +p[1].toFixed(3), z: +p[2].toFixed(3) }; });
manifest.gearOrder = cfg.gearOrder;
manifest.compScale = compScale;
manifest.overrides = cfg.runtime || {};
doc.getRoot().setExtras({ fg: manifest });

await MeshoptEncoder.ready;
await doc.transform(weld(), dedup(), joinPrims({ keepNamed: true }), prune());
// positions stay float: quantizing them would put dequantization transforms on the nodes the app animates
if (!args.includes('--raw')) await doc.transform(quantize({ pattern: /^(NORMAL|TEXCOORD_0)$/, quantizeNormal: 10, quantizeTexcoord: 12 }), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const outFile = join(OUT, id + '.glb');
mkdirSync(OUT, { recursive: true });
const bytes = await io.writeBinary(doc);
writeFileSync(outFile, bytes);
execFileSync('rm', ['-rf', tmp]);

// bounding box and report
let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
for (const L of leaves) for (const v of L.n.mesh.verts) { const p = toOut(v); for (let i = 0; i < 3; i++) { mn[i] = Math.min(mn[i], p[i]); mx[i] = Math.max(mx[i], p[i]); } }
console.log(`  ${(bytes.length / 1048576).toFixed(1)} MB, ${tris} triangles, ${texCache.size} textures, ${manifest.nodes.length} animated nodes, ${manifest.anims.length} animations`);
console.log(`  size: length ${(mx[0] - mn[0]).toFixed(1)} m (spec ${spec.L}), span ${(mx[1] - mn[1]).toFixed(1)} m (spec ${spec.b}), height ${(mx[2] - mn[2]).toFixed(1)} m; nose ${mx[0].toFixed(1)}, tail ${mn[0].toFixed(1)}`);
console.log('  gear (out frame):', JSON.stringify(gearPts.map(g => ({ gi: g.gi, x: +toOut([g.x, g.y, g.z])[0].toFixed(2), y: +toOut([g.x, g.y, g.z])[1].toFixed(2), z: +toOut([g.x, g.y, g.z])[2].toFixed(2) }))));
console.log('  rest tyre bottoms (out z; ground under a leg is -leg.z):', JSON.stringify(restReport), 'spec static z:', JSON.stringify(legs.map(l => -l.z)));
console.log('  spec legs:', JSON.stringify(spec.gear.legs.map(l => ({ n: l.name, x: l.x, y: -l.y, z: +(-l.z0).toFixed(2) }))));
if (args.includes('--report')) {
  console.log('  animation types:', JSON.stringify(Object.fromEntries(types)));
  console.log('  dynamic properties:', JSON.stringify(Object.fromEntries([...dynamicProps].sort((a, b) => b[1] - a[1]))));
  console.log('  static properties:', JSON.stringify(Object.fromEntries([...staticProps].sort((a, b) => b[1] - a[1]).slice(0, 80))));
  console.log('  dropped (surfaces):', JSON.stringify(Object.fromEntries([...dropped].sort((a, b) => b[1] - a[1]).slice(0, 25))));
  const tops = n => n.kids.map(k => `${k.name}${k.xml ? '[xml]' : ''}:${[...k.walk()].reduce((s, x) => s + (x.mesh ? x.mesh.surfs.length : 0), 0)}`);
  console.log('  top level:', tops(scene).join(' '), '|', scene.kids.flatMap(tops).slice(0, 40).join(' '));
  // x extent of the kept parts, by top-level submodel (finds stray parts that make the model too long)
  const kept = new Set(leaves.map(L => L.n));
  const ext = [];
  for (const k of scene.walk()) {
    if (k.parent !== scene && k.parent?.parent !== scene) continue;
    let a = Infinity, b = -Infinity;
    for (const n of k.walk()) if (kept.has(n)) for (const v of n.mesh.verts) { const x = toOut(v)[0]; a = Math.min(a, x); b = Math.max(b, x); }
    if (a < Infinity) ext.push(`${k.name || '?'}:${a.toFixed(1)}..${b.toFixed(1)}`);
  }
  console.log('  x extents:', ext.slice(0, 60).join(' '));
  console.log('  groups:', manifest.nodes.map(n => n.label + ':' + n.stack.length).join(' '));
}
for (const w of [...warn].slice(0, 30)) console.log('  warn:', w);
if (warn.size > 30) console.log(`  ... ${warn.size - 30} more warnings`);
