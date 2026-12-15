import '@fontsource/barlow/400.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow-condensed/500.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import './styles.css';
import * as Cesium from 'cesium';
import { initRunwayFlat, flatHeightAsync, prefetchRunways } from './world/runwayFlat.js';
import { createViewer, applyMapSettings, makeHeightSampler, terrariumHeightAsync, providerHeightAsync } from './world/globe.js';
import { AircraftVisual } from './world/aircraftVisual.js';
import { AirportDB } from './world/airportDB.js';
import { AirportRenderer } from './world/airportRender.js';
import { fitStand, standPose } from './world/airportLayout.js';
import { byId } from './sim/aircraft.js';
import { DEG, FT, NM, clamp, destination, distance, bearing, wrapPi, qFromEuler } from './sim/math.js';
import { loadSettings, saveSettings } from './app/settings.js';
import { Weather, WeatherVisuals } from './app/weather.js';
import { Input } from './app/input.js';
import { Sim } from './app/sim.js';
import { CameraRig } from './app/camera.js';
import { HUD } from './app/hud.js';
import { Audio } from './app/audio.js';
import { Menu } from './app/menu.js';
import { buildRoute } from './app/route.js';
import { autoFuel } from './app/fuel.js';
import { MapPanel } from './app/mapPanel.js';
import { worldBaseReady } from './app/worldBase.js';
import { ATC } from './app/atc.js';
import { OSMBuildings } from './world/osmBuildings.js';
import { Traffic } from './app/traffic.js';
import { A320Systems } from './a320/systems.js';
import { Cockpit } from './a320/cockpit.js';
import { GlassPanel } from './app/glass.js';
import { FlightDeck } from './app/flightDeck.js';
import { Loader } from './app/loader.js';
import { TitleScreen } from './app/title.js';
import { catchUp } from './app/catchup.js';
import { initCustomModels, customModelInfo } from './models/customModels.js';
import { loadLiveries, liveryById, liveriesFor } from './models/liveries.js';
import { sunElevation } from './app/sun.js';

const S = loadSettings();
const $ = s => document.querySelector(s);
const loader = window.__boot?.loader || new Loader($('#loading')); // boot.js starts it
// a one-step load (switching the map); '' ends it
const setLoading = t => { if (!t) { loader.end(); return; } loader.begin({ steps: [t] }); loader.step(0, t); };

if (!window.__boot) { loader.begin({ solid: true, scene: 'approach', steps: ['Globe', 'Airports', 'Hangar'] }); loader.step(0, 'Loading the globe'); }
await Promise.all([initCustomModels(), loadLiveries()]);
// the livery chosen for an aircraft (the first is the one its model already has)
const liveryOf = spec => customModelInfo(spec.id)?.shipped ? (liveryById(spec.id, S.flight.liveries?.[spec.id]) || liveriesFor(spec.id)[0] || null) : null;
const viewer = await createViewer($('#globe'), S.map);
const scene = viewer.scene, globe = scene.globe;
// behind the opaque loading screen the globe still draws (it has to, to load its tiles), but a
// couple of dozen frames a second will do, leaving the machine to the loading itself
{
  const el = $('#loading');
  const sync = () => { const v = el.hidden ? 60 : 24; if (viewer.targetFrameRate !== v) viewer.targetFrameRate = v; };
  new MutationObserver(sync).observe(el, { attributes: true, attributeFilter: ['hidden'] }); sync();
}
loader.step(1, 'Loading 9,500 airports');
const [db] = await Promise.all([new AirportDB().load(), worldBaseReady]);
initRunwayFlat(db, terrariumHeightAsync);
const airports = new AirportRenderer(viewer, db, { heightAt: (lat, lon) => heightSampler(lat, lon) });
const input = new Input();
const audio = new Audio();
const rig = new CameraRig(viewer, viewer.canvas);
let weather = new Weather(S.weather);
const wxVis = new WeatherVisuals(viewer, weather);
let mode = 'menu';
let fuelNote = null, viewHints = 0;
let sim = null, vis = null, hud = null, mapPanel = null, atc = null, traffic = null, cockpit = null, glass = null, deck = null;
let preview = null, lastSpawn = null;
window.app = { Cesium, viewer, db, airports, get sim() { return sim; }, get atc() { return atc; }, get traffic() { return traffic; }, rig, S, doAction: a => doAction(a), start: () => startFlight(), terrainH: (a, b) => terrainH(a, b), get buildings() { return buildings; }, get vis() { return vis; }, applyMap: () => applyMapSettings(viewer, S.map), groundAt: (a, b) => groundAt(a, b) };

// ------------------------------------------------------------------ time of day
function applyTime(lonRad) {
  const t = S.time;
  const now = new Date();
  const date = t.date ? new Date(t.date + 'T00:00:00Z') : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const offset = Math.round(lonRad / DEG / 15);
  viewer.clock.currentTime = Cesium.JulianDate.fromDate(new Date(date.getTime() + (t.hour - offset) * 3600e3));
  viewer.clock.multiplier = 1;
}
const sunNow = (lat, lon) => sunElevation(Cesium.JulianDate.toDate(viewer.clock.currentTime), lat, lon);

// ------------------------------------------------------------------ ground
const heightSampler = makeHeightSampler(viewer);
const terrainH = (lat, lon) => heightSampler(lat, lon);
// real buildings, kept clear of the airports (they have their own terminals)
const buildings = new OSMBuildings(viewer, {
  heightAt: (lat, lon) => heightSampler(lat, lon), enabled: S.map.buildings !== false,
  avoid: (lat, lon) => { for (const v of airports.loaded.values()) { const a = v.apt; if (distance(lat, lon, a.lat, a.lon) < ([2600, 1500, 600][a.type] ?? 600)) return true; } return false; },
});
const visH = (lat, lon) => globe.getHeight(Cesium.Cartographic.fromRadians(lon, lat));
let lastGround = { h: 0, gN: 0, gE: 0, mu: 1, grass: false };
let prefetchT = 0;
function groundAt(lat, lon) {
  // keep elevation tiles ahead of the aircraft downloaded
  if (sim && (prefetchT -= 1) <= 0) {
    prefetchT = 30;
    const v = sim.fm.vel, sp = Math.hypot(v[0], v[1]);
    if (sp > 5) for (const t of [20, 60, 150]) { const [a, b] = destination(lat, lon, Math.atan2(v[1], v[0]), sp * t); terrainH(a, b); }
  }
  const h0 = terrainH(lat, lon);
  if (h0 === undefined) return lastGround;
  const surf = airports.surfaceAt(lat, lon);
  // the ground is a plane through the aircraft; its slope comes from samples either side. Pavement is
  // nearly flat (runways stay under ~2%), while the elevation data next to a runway edge or a sea wall
  // can step by metres, which tilted the plane enough to put an engine or wingtip underground.
  const paved = surf && surf !== 'grass';
  const d = paved ? 30 : 15, la = d / 6371000, lo = d / (6371000 * Math.cos(lat)), gMax = paved ? 0.02 : 0.15;
  const hN = terrainH(lat + la, lon), hS = terrainH(lat - la, lon), hE = terrainH(lat, lon + lo), hW = terrainH(lat, lon - lo);
  const gN = hN !== undefined && hS !== undefined ? (hN - hS) / (2 * d) : 0, gE = hE !== undefined && hW !== undefined ? (hE - hW) / (2 * d) : 0;
  const geo = sim ? sim.geoid : 0;
  lastGround = { h: h0 - geo, gN: clamp(gN, -gMax, gMax), gE: clamp(gE, -gMax, gMax), mu: (surf === 'grass' ? 0.6 : 1) * weather.mu, grass: surf === 'grass' };
  return lastGround;
}
async function sampleHeight(lat, lon) {
  if (viewer._terrainKind === 'terrarium') return flatHeightAsync(lat, lon, await terrariumHeightAsync(lat, lon));
  if (viewer._terrainKind === 'none') return 0;
  return providerHeightAsync(viewer.terrainProvider, lat, lon);
}
function towerPos(lat, lon) {
  let best = null, bd = 20000;
  for (const r of airports.loaded.values()) {
    const d = distance(lat, lon, r.apt.lat, r.apt.lon);
    if (d > bd) continue;
    const t = r.layout.buildings.find(b => b.kind === 'tower');
    const [tla, tlo] = t ? r.layout.P.toGeo(...t.c) : destination(r.apt.lat, r.apt.lon, r.layout.prim.hdg + Math.PI / 2, 400);
    const gh = terrainH(tla, tlo) ?? r.apt.elev * FT;
    best = { lat: tla, lon: tlo, alt: gh + (t ? t.h + 4 : 25) }; bd = d;
  }
  return best;
}

// ------------------------------------------------------------------ menu + preview
const menu = new Menu($('#ui'), {
  db, settings: S, layoutOf: apt => airports.layout(apt), prepareLayout: apt => airports.prepare(apt),
  onSave: () => saveSettings(S),
  onChange: what => {
    if (what === 'weather') { weather.set(S.weather); }
    if (what === 'hud') hud?.setVisible(S.ui.hud !== false);
    if (what === 'audio') { audio.vol = S.audio.volume; if (audio.master) audio.master.gain.value = S.audio.volume; }
    if (mode === 'menu' && ['aircraft', 'livery', 'airport', 'stand', 'model', 'time'].includes(what)) showPreview();
  },
  onFly: arg => { if (arg === 'resume') resume(); else startFlight(); },
  onHome: () => toTitle(),
  onMapSettings: async () => { setLoading('Switching map'); await applyMapSettings(viewer, S.map); airports.reloadAll(); buildings.clear(); buildings.setEnabled(S.map.buildings !== false);
    // ion terrain is in ellipsoid heights, Terrarium in sea-level heights: re-measure the offset under a paused flight
    const a = sim && lastSpawn && db.get(lastSpawn.aptId);
    if (a) { const h = await sampleHeight(a.lat, a.lon); sim.geoid = h !== undefined && Math.abs(h - a.elev * FT) < 120 ? h - a.elev * FT : 0; }
    setLoading(''); },
});

const title = new TitleScreen($('#ui'), {
  db, S, livery: liveryOf,
  onFly: () => startFlight(), onPlan: () => openPlanner(), onSettings: () => openPlanner('settings'),
  onResume: () => resume(), onEnd: () => toMenu(),
});

function previewSpot() {
  const apt = db.get(S.flight.airport) || db.get('KSFO');
  const L = airports.layout(apt);
  const st = fitStand(L, byId(S.flight.aircraft), +S.flight.stand);
  if (st) { const pose = standPose(st, byId(S.flight.aircraft)); const [la, lo] = L.P.toGeo(...pose.p); return { apt, lat: la, lon: lo, hdg: pose.hdg }; }
  const r = db.activeRunway(apt, S.weather.windDir, S.weather.windKt);
  return { apt, lat: r ? r.tlat : apt.lat, lon: r ? r.tlon : apt.lon, hdg: r ? r.hdg : 0 };
}
const modelKey = spec => (localStorage.getItem('flightsim.models') || '') + spec.id + ':' + (liveryOf(spec)?.id || '');
// spinner over the hangar preview while a model loads; a short delay keeps cached models from flashing it
const acload = $('#acload');
let acloadFor = null;
function acLoading(v, spec) {
  acloadFor = v;
  const t = setTimeout(() => { if (acloadFor === v && mode === 'menu') { acload.querySelector('p').textContent = `Loading ${spec.name}`; acload.hidden = false; } }, 120);
  v.loaded.then(() => { clearTimeout(t); if (acloadFor === v) { acload.hidden = true; acloadFor = null; } });
}
let previewTok = 0;
async function showPreview() {
  const tok = ++previewTok;
  // the airport's real gates, where there are any, before placing the aircraft on one
  await airports.prepare(db.get(S.flight.airport) || db.get('KSFO'));
  if (tok !== previewTok || mode !== 'menu') return;
  const spec = byId(S.flight.aircraft);
  const spot = previewSpot();
  airports.pin(spot.apt.ident);
  applyTime(spot.lon);
  if (!preview || preview.spec !== spec || preview.modelKey !== modelKey(spec)) {
    preview?.vis.destroy();
    preview = { spec, vis: new AircraftVisual(scene, spec, { shadows: S.map.quality !== 'low', fgLivery: liveryOf(spec)?.id }), modelKey: modelKey(spec) };
    acLoading(preview.vis, spec);
  }
  preview.spot = spot; preview.t0 = performance.now(); preview.h = undefined;
  sampleHeight(spot.lat, spot.lon).then(h => { if (preview?.spot === spot) preview.h = h; });
}
function restAttitude(spec) {
  const legs = spec.gear.legs.filter(l => !l.aux);
  const s = legs.find(l => l.steer), mains = legs.filter(l => !l.steer);
  const xm = mains.reduce((a, l) => a + l.x, 0) / mains.length, zm = mains.reduce((a, l) => a + l.z, 0) / mains.length;
  const pitch = s ? Math.atan((zm - s.z) / (xm - s.x)) : 0;
  return { pitch, d: -xm * Math.sin(pitch) + zm * Math.cos(pitch) };
}
function updatePreview(now) {
  if (!preview) return;
  const { spot, spec, vis } = preview;
  const gh = terrainH(spot.lat, spot.lon) ?? preview.h ?? spot.apt.elev * FT;
  const att = restAttitude(spec);
  vis.update({ lat: spot.lat, lon: spot.lon, alt: gh + att.d, q: qFromEuler(spot.hdg, att.pitch, 0), gearPos: window.__previewGear ?? 1, gearCompress: window.__previewCompress, steer: window.__previewSteer, flapFrac: 0, lights: { beacon: true, nav: true }, props: [] }, 1 / 60);
  const t = (now - preview.t0) / 1000;
  const R = Math.max(spec.L, spec.b) * 1.6 + 14;
  const target = Cesium.Cartesian3.fromRadians(spot.lon, spot.lat, gh + att.d * 0.6);
  viewer.camera.lookAt(target, new Cesium.HeadingPitchRange(spot.hdg + (window.__previewHdg ?? 2.3 + t * 0.05), window.__previewPitch ?? -0.18, R * (window.__previewZoom ?? 1)));
  if (innerWidth > 900) viewer.camera.moveLeft(R * 0.46);
  viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
  const sun = sunNow(spot.lat, spot.lon);
  airports.update(spot.lat, spot.lon, now, viewer.camera.positionWC, sun);
  prefetchRunways(spot.lat, spot.lon);
  const c = Cesium.Cartographic.fromCartesian(viewer.camera.positionWC);
  wxVis.update(1 / 60, c.latitude, c.longitude, c.height, gh, sun, false);
}

// ------------------------------------------------------------------ flight setup
async function startFlight() {
  audio.start(); audio.vol = S.audio.volume; if (audio.master) audio.master.gain.value = S.audio.volume; audio.callouts = S.flight.voice;
  teardownFlight();
  menu.hide(); title.hide();
  mode = 'loading';
  const spec = byId(S.flight.aircraft);
  const apt = db.get(S.flight.airport) || db.get('KSFO');
  const destApt = S.flight.dest && S.flight.dest !== apt.ident ? db.get(S.flight.dest) : null, lv = liveryOf(spec);
  loader.begin({ from: apt.ident, to: destApt?.ident || '', title: spec.name + (lv ? ` \u00b7 ${lv.name}` : ''), steps: ['Airport', 'Scenery', 'Aircraft', 'Systems'], scene: 'takeoff' });
  loader.step(0, `Preparing ${apt.name}`);
  airports.pin(apt.ident);
  weather = new Weather(S.weather);
  wxVis.w = weather; wxVis.fogInit = false;
  applyTime(apt.lon);
  const L = await airports.prepare(apt);
  const f = S.flight, w = S.weather;
  const rwy = (f.runway && db.runwayEnds(apt).find(r => r.ident === f.runway)) || db.activeRunway(apt, w.windDir, w.windKt, spec.L > 30 ? 1800 : 0);
  let where;
  if (f.spawn === 'stand' && L.stands.length) {
    // the chosen stand if the aircraft fits it, else the nearest one that does
    const asked = L.stands[+f.stand] || L.stands[0];
    const st = fitStand(L, spec, +f.stand);
    const pose = standPose(st, spec);
    const [la, lo] = L.P.toGeo(...pose.p);
    where = { lat: la, lon: lo, heading: pose.hdg, parked: true, stand: st, moved: st !== asked ? asked : null };
  } else if (f.spawn === 'runway' || f.spawn === 'stand') {
    const [la, lo] = destination(rwy.lat, rwy.lon, rwy.hdg, Math.min(60, rwy.len * 0.03) + spec.L * 0.4);
    where = { lat: la, lon: lo, heading: rwy.hdg, runway: rwy };
  } else if (f.spawn === 'approach') {
    const d = f.approachNm * NM;
    const [la, lo] = destination(rwy.tlat, rwy.tlon, rwy.hdg + Math.PI, d);
    const nf = spec.flaps.length - 1;
    const altFt = rwy.elevFt + (Math.tan(3 * DEG) * d) / FT + 50;
    where = { lat: la, lon: lo, heading: rwy.hdg, air: { altFt, kias: spec.speeds.vref + (f.approachNm > 7 ? 25 : 8), gear: spec.gear.retract ? f.approachNm <= 8 : true, flaps: f.approachNm > 7 ? Math.max(0, nf - 2) : nf, vsFpm: -700 }, approach: rwy };
  } else {
    const kias = Math.min(f.airAltFt > 10000 ? 300 : 250, spec.speeds.cruise * (f.airAltFt > 10000 ? 0.62 : 0.55));
    where = { lat: apt.lat, lon: apt.lon, heading: rwy ? rwy.hdg : 0, air: { altFt: f.airAltFt + apt.elev, kias: Math.max(kias, spec.speeds.vref + 30), gear: !spec.gear.retract } };
  }
  lastSpawn = { where, aptId: apt.ident, rwy };
  loader.step(1, 'Loading the scenery');
  const hT = await sampleHeight(where.lat, where.lon);
  const groundMSL = apt.elev * FT;
  const geoid = hT !== undefined && Math.abs(hT - groundMSL) < 120 ? hT - groundMSL : 0;
  viewer.camera.setView({ destination: Cesium.Cartesian3.fromRadians(where.lon, where.lat, (hT ?? groundMSL) + (where.air ? where.air.altFt * FT - groundMSL : 0) + 80), orientation: { heading: where.heading, pitch: -0.3, roll: 0 } });
  await waitTiles(9000);
  sim = new Sim(spec, { mode: f.mode, weather, coldDark: f.coldDark && f.spawn === 'stand' });
  sim.geoid = geoid;
  sim.runwayAt = runwayAt;
  if (sim.advanced) sim.sys = new A320Systems(sim);
  const gh = (terrainH(where.lat, where.lon) ?? hT ?? groundMSL + geoid) - geoid;
  sim.place({ ...where, groundH: gh });
  sim.stand = where.stand || null;
  sim.layout = L;
  sim.sys?.init(sim.coldDark);
  if (f.dest && db.get(f.dest) && f.dest !== apt.ident) {
    const dest = db.get(f.dest);
    const arr = db.activeRunway(dest, w.windDir, w.windKt, spec.L > 30 ? 1800 : 0);
    sim.ap.fp = buildRoute(db, spec, { origin: apt, depRwy: where.air ? null : rwy, dest, arrRwy: arr, cruiseAlt: f.cruiseAlt });
    if (arr) sim.ap.ils = ilsOf(arr);
    // enough fuel for the trip and the reserves
    if (!where.air) fuelNote = autoFuel(sim.fm, spec, sim.ap.fp);
  } else if (where.approach) sim.ap.ils = ilsOf(where.approach);
  vis = new AircraftVisual(scene, spec, { shadows: S.map.quality !== 'low', fgLivery: liveryOf(spec)?.id });
  acload.hidden = true; acloadFor = null;
  loader.step(2, `Loading the ${spec.name}`);
  await Promise.race([vis.loaded, new Promise(r => setTimeout(r, 30000))]);
  preview?.vis.destroy(); preview = null;
  loader.step(3, sim.coldDark ? 'Cold and dark: systems off' : 'Starting the systems');
  rig.setMode(sim.advanced ? 'cockpit' : 'chase');
  hud = new HUD($('#hud'), sim, act => doAction(act));
  hud.setVisible(S.ui.hud !== false);
  const msg = m => hud?.message(m);
  if (sim.advanced) cockpit = new Cockpit($('#cockpit'), sim, { audio, onMsg: msg });
  glass = new GlassPanel($('#cockpit'), sim, { db });
  deck = new FlightDeck($('#cockpit'), sim, { db, glass });
  rig.setDeck(deck.available);
  mapPanel = new MapPanel($('#panels'), { sim, db, airports, S, buildRoute: o => buildRoute(db, spec, o), onMsg: msg });
  if (f.traffic !== 'off') traffic = new Traffic(viewer, db, airports, { density: f.traffic, sim, terrainH, weather });
  if (f.atc) atc = new ATC($('#panels'), { sim, db, airports, traffic, weather, audio, voice: f.voice, apt, rwy, where, airline: liveryOf(spec)?.id, onMsg: msg });
  traffic?.attachATC(atc);
  sim.on((type, data) => {
    if (type === 'msg') msg(data);
    else if (type === 'tug') vis?.setTug(!!data);
    else if (type === 'sound') audio.play(data);
    else if (type === 'touchdown') { hud?.showLanding(data); audio.thump(clamp(data.fpm / 600, 0.15, 1), 60); atc?.onTouchdown(data); }
    else if (type === 'crash') { audio.play('crash'); hud?.showCrash(data.reason, restart, toMenu); }
  });
  mode = 'flying'; visOff = visOffTarget = 0;
  if (import.meta.env.DEV) window.__dbg = { vis, sim, renderState, terrainH, viewer, atc, audio, rig, traffic, wxVis };
  loader.end();
  if (fuelNote) { setTimeout(() => msg(fuelNote), 2500); fuelNote = null; }
  if (where.moved) msg(`Stand ${where.moved.name} is too small for the ${spec.short}: parked at ${where.stand.name} instead.`);
  msg(where.air ? (!sim.ap.hasAP ? `In the air. The ${spec.short} has no autopilot: hand fly it.` : sim.ap.ils ? `On final for runway ${sim.ap.ils.ident}. Shift+A arms the approach, Z engages the autopilot.` : 'In the air. Z engages the autopilot.')
    : where.parked ? (sim.coldDark ? 'Cold and dark. Tab opens the cockpit panels: start with the batteries on the overhead.' : 'At the gate. Release the parking brake (P), add a little throttle and steer with Q and E.')
      : `Lined up on runway ${rwy.ident}. Full throttle (F4) and rotate at ${spec.speeds.vr} kt.`);
}
function ilsOf(r) { return { tlat: r.tlat, tlon: r.tlon, hdg: r.hdg, elevFt: r.elevFt, ident: r.ident, apt: r.apt, len: r.len }; }
function runwayAt(lat, lon) {
  for (const r of airports.loaded.values()) {
    if (distance(lat, lon, r.apt.lat, r.apt.lon) > 6000) continue;
    for (const e of db.runwayEnds(r.apt)) {
      const brg = bearing(e.lat, e.lon, lat, lon), d = distance(e.lat, e.lon, lat, lon);
      const along = Math.cos(brg - e.hdg) * d, cross = Math.sin(brg - e.hdg) * d;
      if (along > -50 && along < e.len / 2 + 50 && Math.abs(cross) < e.width) return e;
    }
  }
  return null;
}
function waitTiles(maxMs) {
  return new Promise(res => {
    const t0 = performance.now();
    const check = () => { const el = performance.now() - t0; if ((globe.tilesLoaded && el > 800) || el > maxMs) res(); else setTimeout(check, 200); };
    check();
  });
}
// the first few view changes say how to look around
function lookHint() { return viewHints++ < 3 ? '. Drag the mouse (or Shift + arrows) to look around, scroll to zoom, double-click to recentre.' : ''; }
function teardownFlight() {
  audio.reset();
  vis?.destroy(); vis = null;
  hud = null; $('#hud').innerHTML = '';
  cockpit?.destroy(); cockpit = null;
  glass?.destroy(); glass = null;
  deck?.destroy(); deck = null;
  mapPanel?.destroy(); mapPanel = null;
  atc?.destroy(); atc = null;
  traffic?.destroy(); traffic = null;
  $('#panels').innerHTML = '';
  sim = null;
}
function restart() { startFlight(); }
// the title screen is home: after a flight ends, and while one is paused
function toMenu() { teardownFlight(); mode = 'menu'; menu.hide(); title.show(false); showPreview(); }
function pauseToMenu() { if (!sim) return; sim.paused = true; audio.suspend(); mode = 'paused'; menu.hide(); title.show(true); }
function resume() { menu.hide(); title.hide(); mode = 'flying'; if (sim) sim.paused = false; }
function openPlanner(tab) { title.hide(); if (tab) menu.tab = tab; menu.show(mode === 'paused'); }
function toTitle() { menu.hide(); title.show(mode === 'paused'); }

// ------------------------------------------------------------------ actions
function doAction(act) {
  if (act === 'menu') {
    if (atc?.open && atc.close()) return;
    if (mapPanel?.open) { mapPanel.toggle(false); return; }
    if (menu.visible && (mode === 'menu' || mode === 'paused')) toTitle();
    else if (mode === 'flying') pauseToMenu(); else if (mode === 'paused') resume();
    return;
  }
  if (mode !== 'flying' || !sim) return;
  switch (act) {
    case 'camera': msgOut('View: ' + rig.next() + lookHint()); break;
    case 'cockpit': case 'chase': case 'tower': case 'flyby': rig.setMode(act); if (viewHints < 2) msgOut('View: ' + act + lookHint()); break;
    case 'hud': S.ui.hud = S.ui.hud === false; hud.setVisible(S.ui.hud); msgOut(S.ui.hud ? 'HUD on' : 'HUD hidden. H or the HUD button brings it back.'); saveSettings(S); break;
    case 'pause': sim.paused = !sim.paused; msgOut(sim.paused ? 'Paused' : 'Resumed'); break;
    case 'map': mapPanel?.toggle(); break;
    case 'atc': atc ? atc.toggle() : msgOut('ATC is turned off in the menu (Mode)'); break;
    case 'panel': if (cockpit) cockpit.toggle(); else msgOut('The full cockpit is available for the A320 in Advanced mode'); break;
    case 'help': mapPanel?.showKeys(); break;
    case 'glass': S.ui.glass = !S.ui.glass; saveSettings(S); msgOut(S.ui.glass ? 'Instrument panel overlay on (I hides it)' : 'Instrument panel overlay off'); break;
    default: sim.command(act);
  }
}
const msgOut = m => hud?.message(m);
const noseLeg = spec => spec.gear.legs.find(l => l.steer);
input.on(doAction);

// ------------------------------------------------------------------ main loop
let last = performance.now(), lastWall = Date.now();
scene.preUpdate.addEventListener(() => {
  const now = performance.now();
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  // the wall clock keeps going while the page sleeps (hidden tab, closed lid); frames do not
  const wall = Date.now(), gap = (wall - lastWall) / 1000; lastWall = wall;
  if (mode === 'menu') { updatePreview(now); return; }
  if ((mode !== 'flying' && mode !== 'paused') || !sim) return;
  const fm = sim.fm;
  if (gap > 5 && mode === 'flying' && !sim.paused) {
    const m = catchUp(sim, gap * sim.rate);
    if (m) { hud?.message(m, '', 12000); rig.smoothHdg = null; rig.tower = null; visOff = visOffTarget = 0; }
  }
  const ctl = input.poll(dt);
  cockpit?.controls(ctl, dt);
  if (mode === 'flying') sim.step(dt, ctl, groundAt);
  viewer.clock.multiplier = sim.paused ? 0 : sim.rate;
  const st = renderState(dt);
  vis?.update(st, sim.paused ? 0 : dt);
  const inside = rig.mode === 'cockpit';
  vis?.setShow(!inside);
  // the flight deck round the eye; the flat instrument panel along the bottom is for aircraft without
  // one, or on request (I)
  const panels = !!(cockpit && cockpit.visible);
  deck?.setVisible(inside && !panels);
  glass?.setVisible(inside && !panels && S.ui.hud !== false && (!deck?.available || !!S.ui.glass));
  glass?.update(dt);
  rig.update(dt, { ...st, vel: fm.vel, heading: fm.heading, L: sim.spec.L, eye: sim.spec.eye }, (a, b) => visH(a, b) ?? terrainH(a, b), towerPos);
  deck?.update(dt, rig.head, viewer.camera.frustum.fovy, wxVis.dayLight ?? 1);
  const sun = sunNow(fm.lat, fm.lon);
  airports.update(fm.lat, fm.lon, now, viewer.camera.positionWC, sun);
  prefetchRunways(fm.lat, fm.lon);
  const c = rig.carto || Cesium.Cartographic.fromCartesian(viewer.camera.positionWC);
  wxVis.update(sim.paused ? 0 : dt, c.latitude, c.longitude, c.height - sim.geoid, fm.groundH, sun, inside);
  buildings.update(dt, c.latitude, c.longitude, c.height - sim.geoid - (fm.groundH || 0));
  const simDt = sim.paused ? 0 : dt * sim.rate;
  traffic?.update(simDt, now);
  atc?.update(simDt);
  hud?.update(dt);
  // the HUD follows the setting, but steps aside while the A320's own cockpit panels are open
  if (hud) { const want = S.ui.hud !== false && !cockpit?.visible; if (hud.visible !== want) hud.setVisible(want); hud.setActive('hud', S.ui.hud !== false); }
  hud?.setActive('atc', atc?.open); hud?.setActive('map', mapPanel?.open); hud?.setActive('panel', cockpit?.visible);
  cockpit?.update(dt);
  mapPanel?.update(dt);
  audio.update(sim, { inside, lat: c.latitude, lon: c.longitude, h: c.height, heading: viewer.camera.heading, pitch: viewer.camera.pitch, me: { lat: st.lat, lon: st.lon, h: st.alt } }, traffic?.soundList(), sim.paused ? 0 : dt);
  autoTune(dt);
});
// The flight model stands on the sampled elevation data, but the ground you see is Cesium's rendered
// terrain mesh, whose triangles (at the level of detail loaded right now) can sit a metre or more
// above or below those samples: wheels sank into the apron or hovered over it. Near the ground the
// aircraft is drawn shifted by that difference so the wheels touch the visible surface.
let visOff = 0, visOffTarget = 0, visOffT = 0;
const visCarto = new Cesium.Cartographic();
function renderOffset(dt, fm) {
  if ((visOffT -= dt) <= 0) {
    visOffT = 0.25;
    visOffTarget = 0;
    if (fm.agl < 80 && viewer._terrainKind !== 'none') {
      visCarto.longitude = fm.lon; visCarto.latitude = fm.lat; visCarto.height = 0;
      const r = viewer.scene.globe.getHeight(visCarto), s = terrainH(fm.lat, fm.lon);
      // a wildly different value means the tile under the aircraft is not the detailed one yet
      if (r !== undefined && s !== undefined && Math.abs(r - s) < 8) visOffTarget = r - s;
    }
  }
  const fade = clamp(1 - fm.agl / 80, 0, 1);
  visOff += (visOffTarget * fade - visOff) * Math.min(1, dt * 3);
  return visOff;
}
function renderState(dt) {
  const fm = sim.fm, nf = sim.spec.flaps.length - 1;
  const k = sim.paused ? 0 : dt * sim.rate;
  return {
    lat: fm.lat, lon: fm.lon, alt: fm.alt + sim.geoid + renderOffset(dt, fm), q: fm.q, surf: fm.surf,
    flapFrac: nf ? fm.flapPos / nf : 0, gearPos: fm.gearPos, spoiler: fm.spoilerPos, gearCompress: fm.gearCompress, steer: sim.tug ? clamp((sim.tug.steerAng || 0) / ((noseLeg(sim.spec)?.steerMax || 60) * DEG), -1, 1) : fm.tiller, tugYaw: -(sim.tug?.steerAng || 0),
    props: fm.engines.map(e => { const rpm = e.rpm || e.n2 * 12; e.propAngle = ((e.propAngle || 0) + rpm / 60 * 2 * Math.PI * k) % (2 * Math.PI); return { angle: e.propAngle, rpm }; }),
    lights: sim.sys ? sim.sys.extLights() : sim.lights,
    engines: fm.engines.map(e => ({ n1: e.n1 || 0, n2: e.n2 || 0, rpm: e.rpm || 0, running: e.running, reverse: e.revPos || 0 })),
    onGround: fm.onGround, gs: Math.hypot(fm.vel[0], fm.vel[1]), trim: fm.trim, gearDown: !!fm.gearLever,
  };
}
// without a flight plan, tune the ILS of the runway ahead when approaching an airport
let tuneT = 0;
function autoTune(dt) {
  tuneT -= dt; if (tuneT > 0 || !sim || sim.ap.fp) return; tuneT = 3;
  const fm = sim.fm;
  if (fm.onGround) return;
  const trk = Math.atan2(fm.vel[1], fm.vel[0]);
  let best = null, bs = Infinity;
  for (const { item: apt, d } of db.near(fm.lat, fm.lon, 25 * NM)) {
    if (apt.type > 1 && d > 8 * NM) continue;
    for (const r of db.runwayEnds(apt)) {
      const brg = bearing(fm.lat, fm.lon, r.tlat, r.tlon);
      const off = Math.abs(wrapPi(r.hdg - trk)), side = Math.abs(wrapPi(brg - r.hdg));
      if (off > 50 * DEG || side > 35 * DEG) continue;
      const score = d + off * 20000;
      if (score < bs) { bs = score; best = r; }
    }
  }
  if (best && (!sim.ap.ils || sim.ap.ils.ident !== best.ident || sim.ap.ils.apt !== best.apt) && sim.ap.lat !== 'LOC' && sim.ap.vert !== 'GS') {
    sim.ap.ils = ilsOf(best);
    msgOut(`ILS tuned: ${best.apt} runway ${best.ident}`);
  }
}

addEventListener('beforeunload', () => saveSettings(S));
// the title screen, over the hangar preview once the aircraft has had a moment to load
menu.hide();
loader.step(2, 'Opening the hangar');
await showPreview();
await Promise.race([preview?.vis.loaded, new Promise(r => setTimeout(r, 6000))]);
title.show(false);
loader.end();
