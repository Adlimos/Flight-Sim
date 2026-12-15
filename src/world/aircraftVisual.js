// Renders an aircraft (player or AI) from a procedural GLB and drives its moving parts.
import * as Cesium from 'cesium';
import { buildAircraftModel } from '../models/aircraftModel.js';
import { loadCustomModel, loadLodModel, customTransform, customModelInfo } from '../models/customModels.js';
import { applyLivery, liveryById } from '../models/liveries.js';
import { qrot } from '../sim/math.js';
import { buildTugGLB } from './airportModels.js';
import { glbBasePath } from '../models/glb.js';
import { propValue, evalValue, evalCond } from '../models/fgProps.js';

const modelCache = new Map();
export function getModelData(spec, opts = {}) {
  const ci = !opts.noCustom && customModelInfo(spec.id);
  // a livery of a shipped model (by id) swaps its textures; other custom models keep their own
  const fl = ci?.shipped && opts.fgLivery ? liveryById(spec.id, opts.fgLivery) : null;
  const key = spec.id + (opts.livery ? JSON.stringify(opts.livery) : '') + (opts.texW ? ':' + opts.texW : '') + (ci ? ':custom:' + ci.name + ci.rot : '') + (fl?.images ? ':livery:' + fl.id : '');
  if (ci && !modelCache.has(key)) modelCache.set(key, loadCustomModel(spec.id).then(async r => {
    if (!r) return getModelData(spec, { ...opts, noCustom: true });
    if (fl?.images) {
      try { r = { ...r, bytes: await applyLivery(r.bytes, fl) }; }
      catch (e) { console.warn('livery', fl.id, e); }
    }
    // converted FlightGear models carry their animations and are already in the aircraft frame
    const fg = r.info.fg ? glbExtras(r.bytes)?.fg : null;
    if (fg) return { glb: r.bytes, custom: null, fg, nodeNames: fg.nodes.map(n => n.name), movers: {}, gearNodes: [], propNodes: [] };
    return { glb: r.bytes, custom: Cesium.Matrix4.fromArray(customTransform(r.info, spec)), nodeNames: [], movers: {}, gearNodes: [], propNodes: [] };
  }));
  if (!modelCache.has(key)) {
    const s = opts.livery ? { ...spec, model: { ...spec.model, livery: opts.livery } } : spec;
    modelCache.set(key, buildAircraftModel(s, { texW: opts.texW }));
  }
  return modelCache.get(key);
}

// the far-view model of a shipped FlightGear aircraft, with the same livery; null where there is none
export function getLodData(spec, opts = {}) {
  const ci = customModelInfo(spec.id);
  if (!ci?.shipped || !ci.fg) return Promise.resolve(null);
  const fl = opts.fgLivery ? liveryById(spec.id, opts.fgLivery) : null;
  const key = 'lod:' + spec.id + (fl?.images ? ':livery:' + fl.id : '');
  if (!modelCache.has(key)) modelCache.set(key, loadLodModel(spec.id).then(async bytes => {
    if (!bytes) return null;
    if (fl?.images) { try { bytes = await applyLivery(bytes, fl); } catch (e) { console.warn('livery', fl.id, e); } }
    return { glb: bytes, custom: null, fg: null, nodeNames: [], movers: {}, gearNodes: [], propNodes: [], lod: true };
  }).catch(() => null));
  return modelCache.get(key);
}

function glbExtras(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const len = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(buf.subarray(20, 20 + len)));
  return json.extras || json.asset?.extras || null;
}
// column-major 4x4 helpers for the FlightGear animation stacks
const mul4 = (a, b, o = new Array(16)) => {
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + i] * b[j * 4 + k]; o[j * 4 + i] = s; }
  return o;
};
const I4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function rotAbout(c, d, deg) {
  const a = deg * Math.PI / 180, s = Math.sin(a), co = Math.cos(a), t = 1 - co, [x, y, z] = d;
  const R = [t * x * x + co, t * x * y + s * z, t * x * z - s * y, 0, t * x * y - s * z, t * y * y + co, t * y * z + s * x, 0, t * x * z + s * y, t * y * z - s * x, t * z * z + co, 0, 0, 0, 0, 1];
  // T(c) R T(-c)
  R[12] = c[0] - (R[0] * c[0] + R[4] * c[1] + R[8] * c[2]);
  R[13] = c[1] - (R[1] * c[0] + R[5] * c[1] + R[9] * c[2]);
  R[14] = c[2] - (R[2] * c[0] + R[6] * c[1] + R[10] * c[2]);
  return R;
}

const scratchM = new Cesium.Matrix4(), scratchR = new Cesium.Matrix3();
const enu = new Cesium.Matrix4();

// body->ECEF model matrix. q: body->NED quaternion
export function modelMatrix(lat, lon, alt, q, result = new Cesium.Matrix4()) {
  const pos = Cesium.Cartesian3.fromRadians(lon, lat, alt);
  Cesium.Transforms.eastNorthUpToFixedFrame(pos, undefined, enu);
  const E = [enu[0], enu[1], enu[2]], N = [enu[4], enu[5], enu[6]], U = [enu[8], enu[9], enu[10]];
  const toEcef = v => [N[0] * v[0] + E[0] * v[1] - U[0] * v[2], N[1] * v[0] + E[1] * v[1] - U[1] * v[2], N[2] * v[0] + E[2] * v[1] - U[2] * v[2]];
  const f = toEcef(qrot(q, [1, 0, 0])), l = toEcef(qrot(q, [0, -1, 0])), u = toEcef(qrot(q, [0, 0, -1]));
  return Cesium.Matrix4.fromArray([f[0], f[1], f[2], 0, l[0], l[1], l[2], 0, u[0], u[1], u[2], 0, pos.x, pos.y, pos.z, 1], 0, result);
}

// rotation about an axis through two body-frame points, expressed as a glTF (x fwd, y left, z up) node matrix
function hingeMatrix(axis, angle, result) {
  const P = [axis.p[0], -axis.p[1], -axis.p[2]], Q = [axis.q[0], -axis.q[1], -axis.q[2]];
  const d = Cesium.Cartesian3.normalize(new Cesium.Cartesian3(Q[0] - P[0], Q[1] - P[1], Q[2] - P[2]), new Cesium.Cartesian3());
  const rot = Cesium.Matrix3.fromQuaternion(Cesium.Quaternion.fromAxisAngle(d, angle), scratchR);
  const p = new Cesium.Cartesian3(P[0], P[1], P[2]);
  const rp = Cesium.Matrix3.multiplyByVector(rot, p, new Cesium.Cartesian3());
  const t = Cesium.Cartesian3.subtract(p, rp, new Cesium.Cartesian3());
  return Cesium.Matrix4.fromRotationTranslation(rot, t, result);
}

export class AircraftVisual {
  constructor(scene, spec, opts = {}) {
    this.scene = scene; this.spec = spec; this.opts = opts;
    this.ready = false; this.model = null; this.t = 0;
    this.lights = { beacon: true, strobe: true, landing: false, nav: true };
    // settles once the model is drawn (or failed / was destroyed), for loading indicators
    this.loaded = new Promise(res => { this._loaded = res; });
    // Level of detail (AI traffic): the far-view model first, the full animated one only once
    // setDetail(true) asks for it, i.e. when the camera comes close
    this.shown = true; this.detail = !opts.lod;
    (opts.lod ? this.loadLow() : this.load()).catch(e => { console.warn('aircraft model', e); this._loaded(false); });
  }
  makeModel(data) {
    return Cesium.Model.fromGltfAsync({
      gltf: data.glb, basePath: glbBasePath(data.glb), upAxis: data.custom ? Cesium.Axis.Y : Cesium.Axis.Z, forwardAxis: Cesium.Axis.X,
      minimumPixelSize: this.opts.minimumPixelSize ?? 0, maximumScale: 20000,
      shadows: this.opts.shadows ? Cesium.ShadowMode.ENABLED : Cesium.ShadowMode.DISABLED,
      allowPicking: false, releaseGltfJson: false,
    });
  }
  async loadLow() {
    const data = await getLodData(this.spec, this.opts);
    if (this.destroyed) { this._loaded(false); return; }
    if (!data) { this.detail = true; return this.load(); } // no far-view model: always the full one
    const m = await this.makeModel(data);
    if (this.destroyed) { m.destroy(); this._loaded(false); return; }
    this.low = this.scene.primitives.add(m);
    m.show = false;
    m.readyEvent.addEventListener(() => { this.lowReady = true; this._loaded(true); });
    if (this.detail) this.load();
  }
  async load() {
    if (this.loading) return;
    this.loading = true;
    const data = await getModelData(this.spec, this.opts);
    if (this.destroyed) { this._loaded(false); return; }
    this.data = data;
    const model = await this.makeModel(data);
    if (this.destroyed) { model.destroy(); this._loaded(false); return; }
    this.model = model;
    model.show = false;
    this.scene.primitives.add(this.model);
    this.model.readyEvent.addEventListener(() => { this.ready = true; this.nodes = {}; for (const n of data.nodeNames) this.nodes[n] = this.model.getNode(n); this._loaded(true); });
    this.model.errorEvent?.addEventListener(e => { console.warn('aircraft model', e); this._loaded(false); });
  }
  setShow(v) { this.shown = v; this.applyShow(); }
  // near: draw the full animated model (loaded on first use); far: the far-view one
  setDetail(near) {
    if (near === this.detail) return;
    this.detail = near;
    if (near && !this.loading) this.load().catch(e => console.warn('aircraft model', e));
    this.applyShow();
  }
  // the full model while it is wanted and ready (or there is no far-view one), else the far-view one
  applyShow() {
    const full = !this.low || (this.detail && this.ready);
    if (this.model) this.model.show = this.shown && full;
    if (this.low) this.low.show = this.shown && !full && !!this.lowReady;
  }
  // pushback tug, built on first use and carried in the aircraft's frame
  async setTug(on) {
    if (on === this.tugOn) return;
    this.tugOn = on;
    // drive in from ahead and to the side; drive away when unhooked
    this.tugAnim = on ? { mode: 'in', t: 0 } : (this.tug ? { mode: 'out', t: 0, base: Cesium.Matrix4.clone(this.lastMM || this.tug.modelMatrix) } : null);
    if (!on || this.tug || this.tugLoading) { if (this.tug && on) this.tug.show = true; return; }
    this.tugLoading = true;
    const s = this.spec, legs = s.gear.legs, steer = legs.find(l => l.steer && l.x > 0) || legs.reduce((a, l) => l.x > a.x ? l : a, legs[0]);
    const zc = Math.max(...legs.map(l => l.z + (l.r ?? s.gear.wheelR ?? 0.5))) - 0.45 * (s.gear.stroke || 0);
    this.tugX = steer.x;
    const glb = await buildTugGLB(steer.x, -zc, s.L < 16);
    const m = await Cesium.Model.fromGltfAsync({ gltf: glb, basePath: glbBasePath(glb), upAxis: Cesium.Axis.Z, forwardAxis: Cesium.Axis.X, allowPicking: false });
    if (this.destroyed) { m.destroy(); return; }
    this.scene.primitives.add(m); this.tug = m; m.show = this.tugOn;
    if (this.tugAnim) this.tugAnim.t = 0;
    if (this.lastMM) m.modelMatrix = this.lastMM;
  }
  // the tug's own motion relative to the nose gear: [forward m, left m, yaw rad]
  // steerYaw: the tug swung about the nose gear with the nose wheel (radians, to the left positive)
  placeTug(mm, dt, steerYaw = 0) {
    const A = this.tugAnim, sx = this.tugX ?? 0;
    let off = [0, 0, 0], base = mm;
    if (A) {
      A.t += dt;
      const ease = x => x < 0 ? 0 : x > 1 ? 1 : x * x * (3 - 2 * x);
      if (A.mode === 'in') {
        // a curve in from 30 m ahead and 12 m to the side, swinging round to face the aircraft
        const k = 1 - ease(A.t / 4.6);
        off = [30 * k, 12 * k * k, 0.9 * k];
        if (A.t > 4.6) this.tugAnim = null;
      } else {
        base = A.base;
        const t = Math.max(0, A.t - 1.5), d = Math.min(0.5 * 1.2 * t * t, 3.5 * t);
        const yaw = Math.min(0.9, d / 18);
        off = [d * Math.cos(yaw * 0.5), d * Math.sin(yaw * 0.5) * 1.2, yaw];
        if (A.t > 14) { this.tug.show = false; this.tugAnim = null; return; }
      }
    } else if (!this.tugOn) { this.tug.show = false; return; }
    else off = [0, 0, steerYaw];
    this.tug.show = true;
    const c = Math.cos(off[2]), s = Math.sin(off[2]);
    // base * T(sx + off) * Rz(yaw) * T(-sx)
    const M = Cesium.Matrix4.fromArray([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, sx + off[0] - c * sx, off[1] - s * sx, 0, 1]);
    this.tug.modelMatrix = Cesium.Matrix4.multiply(base, M, this.tug.modelMatrix);
  }
  // state: { lat, lon, alt, q, surf:{up,ur,uy}, flapFrac, gearPos, spoiler, props:[{angle,rpm}], droop }
  update(st, dt) {
    this.t += dt;
    if (!this.model && !this.low) return;
    const mm = modelMatrix(st.lat, st.lon, st.alt, st.q, scratchM);
    if (this.tug) this.placeTug(mm, dt, st.tugYaw || 0);
    this.lastMM = Cesium.Matrix4.clone(mm, this.lastMM);
    this.applyShow();
    if (this.low) this.low.modelMatrix = Cesium.Matrix4.clone(mm, this.low.modelMatrix);
    if (!this.model) return;
    this.model.modelMatrix = this.data?.custom ? Cesium.Matrix4.multiply(mm, this.data.custom, new Cesium.Matrix4()) : Cesium.Matrix4.clone(mm, this.model.modelMatrix);
    // the animations only matter while the full model is the one drawn
    if (!this.ready || (this.low && !this.detail)) return;
    if (this.data.fg) { this.updateFG(st, dt); return; }
    const n = this.nodes, mv = this.data.movers;
    const setHinge = (name, ang) => { const m = mv[name]; if (m && n[name]) n[name].matrix = hingeMatrix(m.axis, ang, new Cesium.Matrix4()); };
    const up = st.surf?.up || 0, ur = st.surf?.ur || 0, uy = st.surf?.uy || 0;
    const ail = ur * 0.35, flap = (st.flapFrac || 0) * 0.6, spl = (st.spoiler || 0) * 0.85;
    // hinge axes all point to +y (or up for the rudder): positive angles move the trailing edge down
    for (const name in mv) {
      const m = mv[name];
      if (!m.axis) continue;
      if (!m.kind) { // models built before the kinds existed
        if (name.startsWith('aileron')) setHinge(name, -ail);
        else if (name === 'flapL') setHinge(name, -flap); else if (name === 'flapR') setHinge(name, flap);
        else if (name === 'elevator') setHinge(name, -up * 0.4); else if (name === 'rudder') setHinge(name, uy * 0.4);
        continue;
      }
      let a = 0;
      switch (m.kind) {
        case 'flap': a = flap; break;
        case 'aileron': a = m.side > 0 ? -ail : ail; break;
        case 'elevon': a = (m.side > 0 ? -ail : ail) * 0.8 - up * 0.3; break;
        case 'spoiler': a = -spl; break;
        case 'elevator': a = -up * 0.4; break;
        case 'stab': a = -up * 0.3 + (m.side > 0 ? -ail : ail) * 0.35; break;
        case 'rudder': a = uy * 0.4; break;
        case 'droop': a = (st.droop ?? (st.gearPos ?? 1) * 12.5) * Math.PI / 180; break;
      }
      setHinge(name, a);
    }
    // landing gear: doors open, legs swing, doors close; struts compress and the nose wheel steers
    const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    for (const g of this.data.gearNodes) {
      const L = g.leg, up = n['gear_' + L.name], low = n['gearlow_' + L.name];
      if (!up) continue;
      const retract = this.spec.gear.retract && !L.aux;
      const p = retract ? 1 - (st.gearPos ?? 1) : 0;
      const swing = ss(0.18, 0.85, p);
      up.show = p < 0.985;
      if (swing > 0) {
        const pv = g.pivot;
        if (g.swing) {
          const d = g.swing.axis;
          up.matrix = hingeMatrix({ p: pv, q: [pv[0] + d[0], pv[1] + d[1], pv[2] + d[2]] }, swing * Math.PI / 2 * g.swing.sign, new Cesium.Matrix4());
        } else {
          const axis = L.steer || L.aux ? { p: pv, q: [pv[0], pv[1] + 1, pv[2]] } : { p: pv, q: [pv[0] + (L.y > 0 ? 1 : -1), pv[1], pv[2]] };
          up.matrix = hingeMatrix(axis, swing * Math.PI / 2 * (L.steer ? -1 : 1), new Cesium.Matrix4());
        }
      } else up.matrix = Cesium.Matrix4.IDENTITY;
      if (low) {
        // slide along the strut: static compression is 45 % of the stroke
        const c = (st.gearCompress?.[g.i] ?? 0.45) - 0.45;
        const a = g.pivot, b = g.bottom;
        const d = [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dl = Math.hypot(...d) || 1;
        const off = c * g.stroke / dl;
        const T = Cesium.Matrix4.fromTranslation(new Cesium.Cartesian3(d[0] * off, -d[1] * off, -d[2] * off), new Cesium.Matrix4());
        if (L.steer && st.steer) {
          const ang = st.steer * (L.steerMax || 60) * Math.PI / 180 * (L.x < 0 ? -1 : 1);
          Cesium.Matrix4.multiply(T, hingeMatrix({ p: a, q: b }, ang, new Cesium.Matrix4()), T);
        }
        low.matrix = T;
      }
      const door = p <= 0 ? 0 : ss(0, 0.16, p) * (1 - ss(0.88, 1, p));
      for (const dr of g.doors || []) {
        const dn = n[dr.name]; if (!dn) continue;
        dn.matrix = door > 0 ? hingeMatrix(dr.axis, dr.open * door, new Cesium.Matrix4()) : Cesium.Matrix4.IDENTITY;
      }
    }
    // propellers
    for (const p of this.data.propNodes) {
      const ps = st.props?.[p.i] || { angle: 0, rpm: 0 };
      const blades = n['prop' + p.i], disc = n['propdisc' + p.i];
      const fast = ps.rpm > 900;
      if (blades) { blades.show = !fast; blades.matrix = hingeMatrix({ p: p.pivot, q: [p.pivot[0] + 1, p.pivot[1], p.pivot[2]] }, ps.angle, new Cesium.Matrix4()); }
      if (disc) disc.show = ps.rpm > 300;
    }
    // lights
    const L = st.lights || this.lights;
    if (n.beacon) n.beacon.show = L.beacon && (this.t % 1.2) < 0.12;
    if (n.strobe) { const s = this.t % 1.4; n.strobe.show = L.strobe && (s < 0.05 || (s > 0.15 && s < 0.2)); }
    if (n.landing) n.landing.show = !!L.landing;
  }
  // FlightGear model: evaluate every animation once, then compose each node's stack (outer first)
  updateFG(st, dt) {
    const fg = this.data.fg, spec = this.spec;
    const ctx = { ...st, legs: spec.gear.legs, fgGearOrder: fg.gearOrder, fgCompScale: fg.compScale, t: this.t };
    const cache = new Map();
    const get = p => { if (!cache.has(p)) cache.set(p, propValue(p, ctx, fg.overrides) ?? 0); return cache.get(p); };
    this.fgSpin ??= new Float64Array(fg.anims.length);
    const mats = new Array(fg.anims.length), vis = new Array(fg.anims.length);
    fg.anims.forEach((a, i) => {
      switch (a.type) {
        case 'const': mats[i] = a.m; break;
        case 'rotate': mats[i] = rotAbout(a.center, a.axis, evalValue(a.v, get)); break;
        case 'translate': { const o = evalValue(a.v, get); mats[i] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, a.axis[0] * o, a.axis[1] * o, a.axis[2] * o, 1]; break; }
        case 'spin': this.fgSpin[i] = (this.fgSpin[i] + evalValue(a.v, get) * 6 * dt) % 360; mats[i] = rotAbout(a.center, a.axis, this.fgSpin[i]); break;
        case 'select': vis[i] = evalCond(a.cond, get); break;
      }
    });
    for (const nd of fg.nodes) {
      const node = this.nodes[nd.name];
      if (!node) continue;
      let M = I4, show = true;
      for (const i of nd.stack) {
        if (vis[i] === false) show = false;
        if (mats[i]) M = mul4(M, mats[i]);
      }
      node.show = show;
      // the node's own matrix (mesh quantization offset/scale) stays innermost
      if (show) node.matrix = Cesium.Matrix4.multiply(Cesium.Matrix4.fromColumnMajorArray(M), node.originalMatrix, new Cesium.Matrix4());
    }
  }
  destroy() { this.destroyed = true; this._loaded(false); if (this.low) { this.scene.primitives.remove(this.low); this.low = null; } if (this.model) { this.scene.primitives.remove(this.model); this.model = null; } if (this.tug) { this.scene.primitives.remove(this.tug); this.tug = null; } }
}
