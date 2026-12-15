// Camera modes: cockpit, chase (orbitable), tower and flyby.
import * as Cesium from 'cesium';
import { modelMatrix } from '../world/aircraftVisual.js';
import { DEG, FT, clamp, qrot, wrapPi, destination } from '../sim/math.js';

const MODES = ['cockpit', 'chase', 'tower', 'flyby'];
const C3 = Cesium.Cartesian3;

export class CameraRig {
  constructor(viewer, canvas) {
    this.viewer = viewer; this.cam = viewer.camera;
    this.mode = 'chase';
    // cockpit look; with a flight deck drawn round the eye, a wider view a little further down so
    // the instrument panel's displays are in it
    this.deckView = { fov: 62, pitch: -8 * DEG };
    this.head = { yaw: 0, pitch: -8 * DEG };
    this.orbit = { yaw: 0, pitch: 10 * DEG, dist: 1 }; // chase, relative to the aircraft heading
    this.fov = 60;
    this.M = new Cesium.Matrix4();
    this.smoothHdg = null;
    this.tower = null;
    this.flybyPos = null;
    this.cam.frustum.near = 0.15;
    // look around: drag with the mouse (or a finger), or hold Shift and the arrow keys.
    // Double-click (or Shift + Home) recentres.
    this.aim = { yaw: 0, pitch: 0 };            // tower and flyby: where the camera looks, off the aircraft
    this.spin = { x: 0, y: 0 };                 // drag inertia
    this.keys = new Set();
    let drag = null;
    canvas.style.touchAction = 'none';
    canvas.addEventListener('pointerdown', e => { if (e.button === 0 || e.button === 2) { drag = { x: e.clientX, y: e.clientY, t: performance.now() }; this.spin.x = this.spin.y = 0; canvas.setPointerCapture(e.pointerId); } });
    canvas.addEventListener('pointerup', e => {
      if (drag && performance.now() - drag.t > 60) { this.spin.x = 0; this.spin.y = 0; }
      drag = null;
    });
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    canvas.addEventListener('pointermove', e => {
      if (!drag) return;
      const dx = (e.clientX - drag.x) / innerWidth, dy = (e.clientY - drag.y) / innerHeight;
      const dt = Math.max(1, performance.now() - drag.t) / 1000;
      drag = { x: e.clientX, y: e.clientY, t: performance.now() };
      this.look(dx, dy);
      // keep a little of the motion going after a quick flick
      this.spin.x = dx / dt * 0.15; this.spin.y = dy / dt * 0.15;
    });
    canvas.addEventListener('dblclick', () => this.recentre());
    const LOOK = { ArrowLeft: 1, ArrowRight: 1, ArrowUp: 1, ArrowDown: 1 };
    addEventListener('keydown', e => {
      if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (LOOK[e.code]) { this.keys.add(e.code); e.preventDefault(); e.stopImmediatePropagation(); }
      else if (e.code === 'Home') { this.recentre(); e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
    addEventListener('keyup', e => { if (LOOK[e.code] && this.keys.delete(e.code)) { e.stopImmediatePropagation(); } }, true);
    addEventListener('blur', () => this.keys.clear());
    canvas.addEventListener('wheel', e => {
      e.preventDefault();
      if (this.mode === 'cockpit' || this.mode === 'tower') this.fov = clamp(this.fov * (e.deltaY > 0 ? 1.08 : 0.92), 8, 90);
      else this.orbit.dist = clamp(this.orbit.dist * (e.deltaY > 0 ? 1.12 : 0.89), 0.35, 25);
    }, { passive: false });
  }
  // dx, dy: fractions of the screen dragged
  look(dx, dy) {
    if (this.mode === 'cockpit') { this.head.yaw = wrapPi(this.head.yaw - dx * 3); this.head.pitch = clamp(this.head.pitch + dy * 2, -70 * DEG, 70 * DEG); }
    else if (this.mode === 'chase') { this.orbit.yaw = wrapPi(this.orbit.yaw - dx * 5); this.orbit.pitch = clamp(this.orbit.pitch + dy * 3, -10 * DEG, 85 * DEG); }
    else { this.aim.yaw = clamp(this.aim.yaw - dx * 2, -1.2, 1.2); this.aim.pitch = clamp(this.aim.pitch + dy * 1.5, -0.8, 0.8); }
  }
  setDeck(on) { this.deckView = on ? { fov: 78, pitch: -17 * DEG } : { fov: 62, pitch: -8 * DEG }; this.head.pitch = this.deckView.pitch; if (this.mode === 'cockpit') this.fov = this.deckView.fov; }
  recentre() { this.head.yaw = 0; this.head.pitch = this.deckView.pitch; this.orbit.yaw = 0; this.orbit.pitch = 10 * DEG; this.aim.yaw = this.aim.pitch = 0; this.spin.x = this.spin.y = 0; }
  setMode(m) {
    this.mode = m; this.flybyPos = null;
    if (m === 'cockpit') this.fov = this.deckView.fov; else if (m === 'tower') this.fov = 30; else this.fov = 55;
    return m;
  }
  next() { return this.setMode(MODES[(MODES.indexOf(this.mode) + 1) % MODES.length]); }

  // st: { lat, lon, alt (render), q, vel[NED], heading, L, eye[body], gearLen }
  update(dt, st, groundHeightAt, towerFn) {
    const cam = this.cam;
    if (this.mode === 'free') return; // camera left where it is (debugging / screenshots)
    if (this.keys.size) {
      const k = this.keys, r = dt * 0.35;
      this.look(((k.has('ArrowRight') ? 1 : 0) - (k.has('ArrowLeft') ? 1 : 0)) * r, ((k.has('ArrowUp') ? 1 : 0) - (k.has('ArrowDown') ? 1 : 0)) * -r * 0.8);
    }
    if (Math.abs(this.spin.x) + Math.abs(this.spin.y) > 1e-3) {
      this.look(this.spin.x * dt, this.spin.y * dt);
      const f = Math.exp(-dt * 5); this.spin.x *= f; this.spin.y *= f;
    }
    cam.frustum.fov = this.fov * DEG;
    const M = modelMatrix(st.lat, st.lon, st.alt, st.q, this.M);
    const toW = (x, y, z) => Cesium.Matrix4.multiplyByPoint(M, new C3(x, -y, -z), new C3());
    const dirW = (x, y, z) => Cesium.Matrix4.multiplyByPointAsVector(M, new C3(x, -y, -z), new C3());
    const target = toW(0, 0, 0);
    const up = C3.normalize(target, new C3());
    let pos, dir, upv;
    if (this.mode === 'cockpit') {
      pos = toW(...st.eye);
      const cy = Math.cos(this.head.yaw), sy = Math.sin(this.head.yaw), cp = Math.cos(this.head.pitch), sp = Math.sin(this.head.pitch);
      dir = C3.normalize(dirW(cp * cy, cp * sy, -sp), new C3());
      upv = C3.normalize(dirW(-sp * cy, -sp * sy, -cp), new C3()); // body z is down: up is -z
      // remove roll from the eye a little (head stabilisation)
      cam.frustum.near = 0.1;
    } else if (this.mode === 'chase') {
      cam.frustum.near = 0.5;
      if (this.smoothHdg === null) this.smoothHdg = st.heading;
      // follow the track in the air, the heading on the ground
      const trk = Math.hypot(st.vel[0], st.vel[1]) > 25 ? Math.atan2(st.vel[1], st.vel[0]) : st.heading;
      this.smoothHdg += wrapPi(trk - this.smoothHdg) * Math.min(1, dt * 2.5);
      const D = st.L * 1.6 * this.orbit.dist + 6;
      const yaw = this.smoothHdg + Math.PI + this.orbit.yaw, pt = this.orbit.pitch;
      const enu = Cesium.Transforms.eastNorthUpToFixedFrame(target);
      const e = D * Math.cos(pt) * Math.sin(yaw), n = D * Math.cos(pt) * Math.cos(yaw), u = D * Math.sin(pt);
      pos = Cesium.Matrix4.multiplyByPoint(enu, new C3(e, n, u), new C3());
      dir = C3.normalize(C3.subtract(target, pos, new C3()), new C3());
      upv = up;
    } else if (this.mode === 'tower') {
      cam.frustum.near = 1;
      const t = towerFn && towerFn(st.lat, st.lon);
      if (t) pos = C3.fromRadians(t.lon, t.lat, t.alt); else pos = toW(-st.L * 8, st.L * 4, -st.L * 2);
      dir = C3.normalize(C3.subtract(target, pos, new C3()), new C3());
      upv = C3.normalize(pos, new C3());
      // zoom so the aircraft stays a similar size
      const d = C3.distance(pos, target);
      this.fov = clamp(2 * Math.atan(st.L * 3 / d) / DEG, 3, 60);
    } else { // flyby
      cam.frustum.near = 0.5;
      const v = Math.hypot(...st.vel);
      if (!this.flybyPos || C3.distance(this.flybyPos, target) > Math.max(st.L * 12, v * 8) + 50) {
        const ahead = Math.max(v * 4, st.L * 3);
        const h = Math.atan2(st.vel[1], st.vel[0] || 1e-6) || st.heading;
        const [la, lo] = destination(st.lat, st.lon, (v > 5 ? h : st.heading) + 12 * DEG, ahead);
        this.flybyPos = C3.fromRadians(lo, la, st.alt + st.L * 0.15 - (st.vel[2] || 0) * 3 + 4);
        this.flybyPos = C3.add(this.flybyPos, C3.multiplyByScalar(C3.normalize(C3.cross(up, dirW(1, 0, 0), new C3()), new C3()), st.L * 0.9, new C3()), new C3());
      }
      pos = this.flybyPos;
      dir = C3.normalize(C3.subtract(target, pos, new C3()), new C3());
      upv = C3.normalize(pos, new C3());
    }
    // keep the camera above the ground
    const carto = Cesium.Cartographic.fromCartesian(pos);
    const gh = groundHeightAt(carto.latitude, carto.longitude);
    if (gh !== undefined && carto.height < gh + 1.5 && this.mode !== 'cockpit') {
      carto.height = gh + 1.5; pos = Cesium.Cartographic.toCartesian(carto);
      if (this.mode !== 'cockpit') dir = C3.normalize(C3.subtract(target, pos, new C3()), new C3());
    }
    // orthonormalise up
    const right = C3.normalize(C3.cross(dir, upv, new C3()), new C3());
    upv = C3.normalize(C3.cross(right, dir, new C3()), new C3());
    // tower and flyby: look off the aircraft where dragged
    if (this.mode !== 'cockpit' && this.mode !== 'chase' && (this.aim.yaw || this.aim.pitch)) {
      const rot = (v, axis, ang) => Cesium.Matrix3.multiplyByVector(Cesium.Matrix3.fromQuaternion(Cesium.Quaternion.fromAxisAngle(axis, ang)), v, new C3());
      dir = rot(rot(dir, up, this.aim.yaw), right, this.aim.pitch);
      const r2 = C3.normalize(C3.cross(dir, up, new C3()), new C3());
      upv = C3.normalize(C3.cross(r2, dir, new C3()), new C3());
    }
    cam.setView({ destination: pos, orientation: { direction: dir, up: upv } });
    this.position = pos; this.carto = Cesium.Cartographic.fromCartesian(pos);
  }
}
