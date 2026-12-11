import * as Cesium from 'cesium';
import { createViewer } from './world/globe.js';
import { AircraftVisual } from './world/aircraftVisual.js';
import { AirportDB } from './world/airportDB.js';
import { AirportRenderer } from './world/airportRender.js';
import { byId } from './sim/aircraft.js';
import { qFromEuler, DEG } from './sim/math.js';

const params = new URLSearchParams(location.search);
const viewer = await createViewer(document.getElementById('globe'), { imagery: 'esri', terrain: params.get('terrain') || 'terrarium' });
const db = await new AirportDB().load();
const ar = new AirportRenderer(viewer, db);
const apt = db.get(params.get('apt') || 'KSFO');
window.db = db; window.ar = ar; window.viewer = viewer;
const L = ar.layout(apt);
const st = L.stands[2] || L.stands[0];
const [sla, slo] = L.P.toGeo(...st.p);
viewer.clock.currentTime = Cesium.JulianDate.fromIso8601(params.get('time') || '2026-06-21T20:00:00Z');
const spec = byId(params.get('ac') || 'a320');
const vis = new AircraftVisual(viewer.scene, spec);
viewer.scene.preRender.addEventListener(() => {
  const h = viewer.scene.globe.getHeight(Cesium.Cartographic.fromRadians(slo, sla)) ?? 0;
  vis.update({ lat: sla, lon: slo, alt: h + spec.gear.legs[1].z, q: qFromEuler(st.hdg, 0, 0), gearPos: 1, flapFrac: 0 }, 1 / 60);
  ar.update(apt.lat, apt.lon, performance.now(), viewer.camera.positionWC, +(params.get('sun') || 20));
});
const range = +(params.get('range') || 2500);
const lk = params.get('look') || '';
let [tla, tlo] = lk === 'stand' ? [sla, slo] : [apt.lat, apt.lon];
if (lk.startsWith('rw')) { const r = L.runways[+lk.slice(2)]; const p = r.a.map((v, i) => v + r.u[i] * 250); [tla, tlo] = L.P.toGeo(...p); }
viewer.camera.lookAt(Cesium.Cartesian3.fromRadians(tlo, tla, apt.elev * 0.3048), new Cesium.HeadingPitchRange((+params.get('ch') || 0) * DEG, (+params.get('cp') || -89) * DEG, range));
