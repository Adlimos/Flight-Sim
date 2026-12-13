// Development tool: renders the procedural aircraft models on their own (no globe) so they can be
// checked quickly. Open /dev/model-preview.html?id=a320&view=34 on the dev server.
import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { AIRCRAFT, byId } from '../src/sim/aircraft.js';
import { AircraftVisual } from '../src/world/aircraftVisual.js';
import { initCustomModels, setModelsBase } from '../src/models/customModels.js';
setModelsBase('/models/');
await initCustomModels();

const viewer = new Cesium.Viewer('v', { globe: false, skyBox: false, skyAtmosphere: false, baseLayerPicker: false, geocoder: false, homeButton: false, sceneModePicker: false, navigationHelpButton: false, animation: false, timeline: false, fullscreenButton: false, infoBox: false, selectionIndicator: false, contextOptions: { webgl: { preserveDrawingBuffer: true } } });
const scene = viewer.scene;
scene.backgroundColor = Cesium.Color.fromCssColorString('#9dbbd6');
scene.light = new Cesium.DirectionalLight({ direction: new Cesium.Cartesian3(0.35, -0.5, -0.8), intensity: 2.2 });
viewer.clock.currentTime = Cesium.JulianDate.fromIso8601('2026-06-21T12:00:00Z');
const lat = 37.6 * Math.PI / 180, lon = -122.4 * Math.PI / 180;
let vis = null;
const q0 = [1, 0, 0, 0];
const views = { '34': [-0.6, 0.8, 0.28], f34: [0.72, 0.62, 0.22], side: [0, 1, 0.02], front: [1, 0.08, 0.06], top: [0.001, 0, 1], rear: [-1, 0.25, 0.2], below: [0.3, 0.6, -0.5], nose: [0.75, 0.55, 0.1], gear: [0.25, 0.9, -0.12], rr: [-1, 0.03, 0.05] };
window.show = async (id, view = '34', opts = {}) => {
  if (vis) vis.destroy();
  const spec = byId(id);
  vis = new AircraftVisual(scene, spec, { noCustom: !opts.fg });
  document.getElementById('l').textContent = `${spec.name} · ${view}`;
  for (let i = 0; i < 400 && !vis.ready; i++) await new Promise(r => setTimeout(r, 50));
  const st = { lat, lon, alt: 100, q: q0, gearPos: opts.gear ?? 1, flapFrac: opts.flaps ?? 0, spoiler: opts.spoiler ?? 0, surf: opts.surf || {}, props: [], lights: { nav: true, beacon: true, strobe: false, landing: !!opts.landing }, steer: opts.steer ?? 0, engines: (spec.engines ? Array.from({ length: spec.engines.count }, () => ({ n1: opts.n1 ?? 0, rpm: opts.rpm ?? 0, running: !!opts.n1, reverse: opts.rev ?? 0 })) : []), onGround: true, gs: 0, gearCompress: opts.compress };
  for (let i = 0; i < (opts.frames ?? 3); i++) vis.update(st, 0.016);
  const pos = Cesium.Cartesian3.fromRadians(lon, lat, 100);
  const d = views[view] || view, R = (opts.dist ?? 1.9) * Math.max(spec.L, spec.b);
  // view vector in body axes (x fwd, y right, z up here) -> ENU (north = fwd, east = right)
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(pos);
  const off = new Cesium.Cartesian3(d[1] * R, d[0] * R, d[2] * R);
  const target = Cesium.Matrix4.multiplyByPoint(enu, new Cesium.Cartesian3(opts.ty ?? 0, opts.tx ?? 0, opts.tz ?? 0), new Cesium.Cartesian3());
  const eye = Cesium.Matrix4.multiplyByPoint(enu, Cesium.Cartesian3.add(off, new Cesium.Cartesian3(opts.ty ?? 0, opts.tx ?? 0, opts.tz ?? 0), new Cesium.Cartesian3()), new Cesium.Cartesian3());
  scene.camera.setView({ destination: eye, orientation: { direction: Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(target, eye, new Cesium.Cartesian3()), new Cesium.Cartesian3()), up: Cesium.Cartesian3.normalize(pos, new Cesium.Cartesian3()) } });
  scene.camera.frustum.fov = (opts.fov ?? 40) * Math.PI / 180;
  for (let i = 0; i < 6; i++) { scene.render(); await new Promise(r => setTimeout(r, 30)); }
  return spec.name;
};
window.AIRCRAFT = AIRCRAFT;
const p = new URLSearchParams(location.search);
window.show(p.get('id') || 'a320', p.get('view') || '34');
