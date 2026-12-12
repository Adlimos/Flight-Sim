// Renders an aircraft (player or AI) from a procedural GLB and drives its moving parts.
import * as Cesium from 'cesium';
import { buildAircraftModel } from '../models/aircraftModel.js';
import { loadCustomModel, customTransform, customModelInfo } from '../models/customModels.js';
import { qrot } from '../sim/math.js';
import { buildTugGLB } from './airportModels.js';
import { glbBasePath } from '../models/glb.js';

const modelCache = new Map();
export function getModelData(spec, opts = {}) {
  const ci = !opts.noCustom && customModelInfo(spec.id);
  const key = spec.id + (opts.livery ? JSON.stringify(opts.livery) : '') + (opts.texW ? ':' + opts.texW : '') + (ci ? ':custom:' + ci.name + ci.rot : '');
  if (ci && !modelCache.has(key)) modelCache.set(key, loadCustomModel(spec.id).then(r => r ? {
    glb: r.bytes, custom: Cesium.Matrix4.fromArray(customTransform(r.info, spec)), nodeNames: [], movers: {}, gearNodes: [], propNodes: [],
  } : getModelData(spec, { ...opts, noCustom: true })));
  if (!modelCache.has(key)) {
    const s = opts.livery ? { ...spec, model: { ...spec.model, livery: opts.livery } } : spec;
    modelCache.set(key, buildAircraftModel(s, { texW: opts.texW }));
  }
  return modelCache.get(key);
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
    this.load();
  }
  async load() {
    const data = await getModelData(this.spec, this.opts);
    this.data = data;
    this.model = await Cesium.Model.fromGltfAsync({
      gltf: data.glb, basePath: glbBasePath(data.glb), upAxis: data.custom ? Cesium.Axis.Y : Cesium.Axis.Z, forwardAxis: Cesium.Axis.X,
      minimumPixelSize: this.opts.minimumPixelSize ?? 0, maximumScale: 20000,
      shadows: this.opts.shadows ? Cesium.ShadowMode.ENABLED : Cesium.ShadowMode.DISABLED,
      allowPicking: false, releaseGltfJson: false,
    });
    if (this.destroyed) { this.model.destroy(); return; }
    this.scene.primitives.add(this.model);
    this.model.readyEvent.addEventListener(() => { this.ready = true; this.nodes = {}; for (const n of data.nodeNames) this.nodes[n] = this.model.getNode(n); });
  }
  setShow(v) { if (this.model) this.model.show = v; }
  // pushback tug, built on first use and carried in the aircraft's frame
  async setTug(on) {
    this.tugOn = on;
    if (!on || this.tug || this.tugLoading) { if (this.tug) this.tug.show = on; return; }
    this.tugLoading = true;
    const s = this.spec, legs = s.gear.legs, steer = legs.find(l => l.steer && l.x > 0) || legs.reduce((a, l) => l.x > a.x ? l : a, legs[0]);
    const zc = Math.max(...legs.map(l => l.z + (l.r ?? s.gear.wheelR ?? 0.5))) - 0.45 * (s.gear.stroke || 0);
    const glb = await buildTugGLB(steer.x, -zc, s.L < 16);
    const m = await Cesium.Model.fromGltfAsync({ gltf: glb, basePath: glbBasePath(glb), upAxis: Cesium.Axis.Z, forwardAxis: Cesium.Axis.X, allowPicking: false });
    if (this.destroyed) { m.destroy(); return; }
    this.scene.primitives.add(m); this.tug = m; m.show = this.tugOn;
    if (this.lastMM) m.modelMatrix = this.lastMM;
  }
  // state: { lat, lon, alt, q, surf:{up,ur,uy}, flapFrac, gearPos, spoiler, props:[{angle,rpm}], droop }
  update(st, dt) {
    if (!this.model) return;
    this.t += dt;
    const mm = modelMatrix(st.lat, st.lon, st.alt, st.q, scratchM);
    if (this.tug) { this.tug.modelMatrix = Cesium.Matrix4.clone(mm, this.tug.modelMatrix); }
    this.lastMM = Cesium.Matrix4.clone(mm, this.lastMM);
    this.model.modelMatrix = this.data?.custom ? Cesium.Matrix4.multiply(mm, this.data.custom, new Cesium.Matrix4()) : Cesium.Matrix4.clone(mm, this.model.modelMatrix);
    if (!this.ready) return;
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
  destroy() { this.destroyed = true; if (this.model) { this.scene.primitives.remove(this.model); this.model = null; } if (this.tug) { this.scene.primitives.remove(this.tug); this.tug = null; } }
}
