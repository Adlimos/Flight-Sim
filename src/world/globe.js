// Cesium viewer, imagery and terrain sources.
import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { flatHeight, flattenTile, takeRefreshable } from './runwayFlat.js';

// --- free global terrain: Mapzen/AWS "Terrarium" elevation tiles (public dataset, no key)
const MAXZ = 14;
const tileCache = new Map();
const tileOrder = [];
const decoded = new Map(); // key -> Float32Array once loaded (synchronous access for physics)
function getTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (tileCache.has(key)) return tileCache.get(key);
  const p = (async () => {
    const res = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${key}.png`);
    if (!res.ok) throw new Error('tile ' + res.status);
    const bmp = await createImageBitmap(await res.blob());
    const c = new OffscreenCanvas(256, 256);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, 256, 256).data;
    const h = new Float32Array(256 * 256);
    for (let i = 0; i < h.length; i++) h[i] = Math.max(-5, d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768);
    decoded.set(key, h);
    return h;
  })();
  tileCache.set(key, p); tileOrder.push(key);
  if (tileOrder.length > 600) { const k = tileOrder.shift(); tileCache.delete(k); decoded.delete(k); }
  p.catch(() => { tileCache.delete(key); });
  return p;
}
// Synchronous terrain height (m) from the elevation tiles at zoom 13, or undefined while the
// tile is still downloading (the download is started). Used by the flight model.
const HZ = 13;
export function terrariumHeight(lat, lon) {
  const n = 1 << HZ;
  const fx = (lon / Math.PI + 1) / 2 * n;
  const fy = (1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2 * n;
  const tx = Math.floor(fx), ty = Math.floor(fy);
  const h = decoded.get(`${HZ}/${tx}/${ty}`);
  if (!h) { getTile(HZ, tx, ty); return undefined; }
  const px = (fx - tx) * 256 - 0.5, py = (fy - ty) * 256 - 0.5;
  const x0 = Math.max(0, Math.min(255, Math.floor(px))), y0 = Math.max(0, Math.min(255, Math.floor(py)));
  const x1 = Math.min(255, x0 + 1), y1 = Math.min(255, y0 + 1), ax = Math.max(0, Math.min(1, px - x0)), ay = Math.max(0, Math.min(1, py - y0));
  return (h[y0 * 256 + x0] * (1 - ax) + h[y0 * 256 + x1] * ax) * (1 - ay) + (h[y1 * 256 + x0] * (1 - ax) + h[y1 * 256 + x1] * ax) * ay;
}
// the same, waiting for the tile's download (undefined if it fails)
export async function terrariumHeightAsync(lat, lon) {
  const h = terrariumHeight(lat, lon);
  if (h !== undefined) return h;
  const n = 1 << HZ;
  const tx = Math.floor((lon / Math.PI + 1) / 2 * n), ty = Math.floor((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2 * n);
  try { await getTile(HZ, tx, ty); } catch { return undefined; }
  return terrariumHeight(lat, lon);
}
// physics height source for the current terrain setting
export function makeHeightSampler(viewer) {
  return (lat, lon) => {
    const k = viewer._terrainKind;
    if (k === 'none') return 0;
    if (k === 'terrarium') return flatHeight(lat, lon, terrariumHeight(lat, lon));
    return providerHeight(viewer.terrainProvider, lat, lon);
  };
}
export async function providerHeightAsync(tp, lat, lon) {
  for (let i = 0; i < 80; i++) { const h = providerHeight(tp, lat, lon); if (h !== undefined) return h; await new Promise(r => setTimeout(r, 100)); }
  return undefined;
}

// Heights straight from the terrain provider's most detailed tiles (Cesium World Terrain etc.).
// globe.getHeight() answers from whatever tile happens to be drawn, often a coarse one far off the real
// ground, and airports, buildings and the aircraft were placed on that and left floating once it refined.
const provTiles = new Map();
let provOf = null;
const scratchC = new Cesium.Cartographic();
function providerHeight(tp, lat, lon) {
  if (provOf !== tp) { provTiles.clear(); provOf = tp; }
  const ts = tp.tilingScheme;
  scratchC.longitude = lon; scratchC.latitude = lat; scratchC.height = 0;
  let top = 15;
  const av = tp.availability;
  if (av) { const m = av.computeMaximumLevelAtPosition(scratchC); if (m >= 0) top = Math.min(top, m); }
  for (let L = top; L >= 0; L--) {
    const xy = ts.positionToTileXY(scratchC, L);
    if (!xy) return undefined;
    const key = L + '/' + xy.x + '/' + xy.y;
    let e = provTiles.get(key);
    if (e?.data) return e.data.interpolateHeight(ts.tileXYToRectangle(xy.x, xy.y, L), lon, lat);
    if (e?.fail) continue; // not available at this level: try the parent
    if (!e) {
      const pr = tp.requestTileGeometry(xy.x, xy.y, L);
      if (!pr) return undefined; // throttled, ask again next time
      e = {}; provTiles.set(key, e);
      pr.then(d => { e.data = d; }, () => { e.fail = true; });
      if (provTiles.size > 400) provTiles.delete(provTiles.keys().next().value);
    }
    return undefined;
  }
  return undefined;
}

function terrariumProvider() {
  const W = 65;
  return new Cesium.CustomHeightmapTerrainProvider({
    width: W, height: W,
    tilingScheme: new Cesium.WebMercatorTilingScheme(),
    credit: new Cesium.Credit('Terrain: Mapzen Terrarium / AWS Open Data'),
    callback: async (x, y, level) => {
      try {
        const z = Math.min(level, MAXZ);
        const k = level - z, n = 1 << k;
        const tx = x >> k, ty = y >> k;
        const sub = { x: x - tx * n, y: y - ty * n };
        const src = await getTile(z, tx, ty);
        const out = new Float32Array(W * W);
        for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
          const fx = ((sub.x + i / (W - 1)) / n) * 255, fy = ((sub.y + j / (W - 1)) / n) * 255;
          const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(255, x0 + 1), y1 = Math.min(255, y0 + 1);
          const ax = fx - x0, ay = fy - y0;
          out[j * W + i] = (src[y0 * 256 + x0] * (1 - ax) + src[y0 * 256 + x1] * ax) * (1 - ay) + (src[y1 * 256 + x0] * (1 - ax) + src[y1 * 256 + x1] * ax) * ay;
        }
        return await flattenTile(out, W, x, y, level);
      } catch (e) { return undefined; }
    },
  });
}

export const IMAGERY = {
  esri: { name: 'Satellite (Esri World Imagery)', key: false },
  osm: { name: 'Map (OpenStreetMap)', key: false },
  bing: { name: 'Satellite (Bing via Cesium ion)', key: 'ion' },
  google3d: { name: 'Google Photorealistic 3D Tiles', key: 'google' },
};
export const TERRAIN = {
  terrarium: { name: 'Free global terrain (Terrarium)', key: false },
  cesium: { name: 'Cesium World Terrain (ion)', key: 'ion' },
  none: { name: 'Flat (no terrain)', key: false },
};

export async function createViewer(container, settings) {
  if (settings.ionToken) Cesium.Ion.defaultAccessToken = settings.ionToken;
  const credits = document.createElement('div');
  credits.className = 'credits';
  document.body.appendChild(credits);
  const viewer = new Cesium.Viewer(container, {
    baseLayer: false, animation: false, timeline: false, baseLayerPicker: false, geocoder: false, homeButton: false,
    sceneModePicker: false, navigationHelpButton: false, fullscreenButton: false, infoBox: false, selectionIndicator: false,
    creditContainer: credits, msaaSamples: settings.quality === 'low' ? 1 : settings.quality === 'high' ? 4 : 2, shouldAnimate: true,
    contextOptions: { webgl: { preserveDrawingBuffer: false, powerPreference: 'high-performance' } },
  });
  const scene = viewer.scene, globe = scene.globe;
  viewer.cesiumWidget.creditContainer.style.display = 'block';
  scene.screenSpaceCameraController.enableInputs = false;
  globe.depthTestAgainstTerrain = true;
  globe.enableLighting = true;
  globe.dynamicAtmosphereLighting = true;
  globe.dynamicAtmosphereLightingFromSun = true;
  globe.showGroundAtmosphere = true;
  globe.baseColor = Cesium.Color.fromCssColorString('#2b4a35');
  globe.maximumScreenSpaceError = settings.quality === 'high' ? 1.5 : settings.quality === 'low' ? 4 : 2;
  globe.tileCacheSize = 300;
  globe.preloadSiblings = true;
  scene.fog.enabled = true;
  scene.fog.density = 1.2e-4;
  scene.fog.minimumBrightness = 0.05;
  scene.skyAtmosphere.show = true;
  scene.highDynamicRange = settings.quality !== 'low';
  scene.postProcessStages.fxaa.enabled = true;
  if (scene.postProcessStages.bloom) scene.postProcessStages.bloom.enabled = false;
  scene.light = new Cesium.SunLight();
  // 60 frames a second at most: ProMotion and other 120 Hz screens would otherwise draw twice as
  // many, for little gain, and laptops heat up and slow down
  viewer.targetFrameRate = 60;
  viewer.resolutionScale = baseScale(settings.quality);
  autoResolution(viewer);
  // terrain tiles drawn before the runways in them were flattened are loaded again (from cached
  // elevation, so quickly): the area shows its parent tile for a moment meanwhile
  let refreshN = 0;
  scene.postRender.addEventListener(() => {
    if (++refreshN % 20) return;
    const keys = takeRefreshable();
    if (!keys.length) return;
    const want = new Set(keys), hit = [];
    globe._surface.forEachLoadedTile(t => { if (want.has(t.level + '/' + t.x + '/' + t.y)) hit.push(t); });
    for (const t of hit) t.freeResources();
  });
  await applyMapSettings(viewer, settings);
  return viewer;
}
// the lowest the scene may be drawn at: below about 0.75 of a pixel it looks smeared
const resFloor = base => Math.min(base, Math.max(0.75, base * 0.6));
const baseScale = q => q === 'low' ? 0.7 : Math.min(window.devicePixelRatio || 1, q === 'high' ? 2 : 1.25);

// Dynamic resolution: when frames come too slowly for a few seconds the scene is drawn at a lower
// resolution (most of the GPU's work scales with the pixel count), and back up while there is room.
// The HUD and panels are page elements and stay sharp.
function autoResolution(viewer) {
  const A = viewer._autoRes = { base: viewer.resolutionScale, scale: viewer.resolutionScale, floor: resFloor(viewer.resolutionScale), frames: 0, t0: performance.now(), good: 0, failedAt: 0 };
  viewer.scene.postRender.addEventListener(() => {
    A.frames++;
    const now = performance.now(), dt = now - A.t0;
    if (dt < 2000) return;
    const fps = A.frames * 1000 / dt;
    A.frames = 0; A.t0 = now;
    // a hidden tab, or a frame held up by loading: not a measurement
    if (document.hidden || dt > 6000) return;
    // only a real struggle costs sharpness (a blurry picture is worse than 35 frames a second), and
    // the frame cap is 60, so a steady 48 already means there is room to go back up
    if (fps < 30 && A.scale > A.floor + 0.01) {
      A.failed = A.scale; A.failedAt = now;
      A.scale = Math.max(A.floor, A.scale * (fps < 20 ? 0.85 : 0.92));
      A.good = 0;
    } else if (fps > 48 && A.scale < A.base - 0.01) {
      // up again after a few seconds at a steady frame rate, and not straight back to where it struggled
      if (++A.good >= 2 && !(A.failed && A.scale * 1.1 >= A.failed && now - A.failedAt < 30000)) { A.scale = Math.min(A.base, A.scale * 1.1); A.good = 0; }
    } else A.good = 0;
    if (Math.abs(viewer.resolutionScale - A.scale) > 0.005) viewer.resolutionScale = A.scale;
  });
}

export async function applyMapSettings(viewer, settings) {
  const scene = viewer.scene, globe = scene.globe;
  const layers = viewer.imageryLayers;
  if (viewer._autoRes) { const b = baseScale(settings.quality); if (b !== viewer._autoRes.base) { viewer._autoRes.base = viewer._autoRes.scale = viewer.resolutionScale = b; viewer._autoRes.floor = resFloor(b); viewer._autoRes.failed = 0; } }
  // the base imagery goes; the airports' painted ground layers stay (and stay on top)
  for (let i = layers.length - 1; i >= 0; i--) { const l = layers.get(i); if (!l._airport) layers.remove(l, true); }
  if (viewer._google) { scene.primitives.remove(viewer._google); viewer._google = null; }
  globe.show = true;
  let im = settings.imagery || 'esri';
  if ((im === 'bing' && !settings.ionToken) || (im === 'google3d' && !settings.googleKey && !settings.ionToken)) im = 'esri';
  try {
    if (im === 'osm') layers.addImageryProvider(new Cesium.OpenStreetMapImageryProvider({ url: 'https://tile.openstreetmap.org/' }));
    else if (im === 'bing') layers.add(Cesium.ImageryLayer.fromProviderAsync(Cesium.IonImageryProvider.fromAssetId(2)));
    else layers.addImageryProvider(new Cesium.UrlTemplateImageryProvider({
      url: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      maximumLevel: 19, credit: new Cesium.Credit('Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community'),
    }));
  } catch (e) { console.warn('imagery', e); }
  for (let i = layers.length - 1; i >= 0; i--) if (!layers.get(i)._airport) { layers.lowerToBottom(layers.get(i)); break; }
  if (im === 'google3d') {
    try {
      let ts;
      if (settings.googleKey) { Cesium.GoogleMaps.defaultApiKey = settings.googleKey; ts = await Cesium.createGooglePhotorealistic3DTileset(); }
      else ts = await Cesium.Cesium3DTileset.fromIonAssetId(2275207);
      ts.maximumScreenSpaceError = 8;
      scene.primitives.add(ts);
      viewer._google = ts;
      globe.show = false; // the 3D tiles include the ground
    } catch (e) { console.warn('Google 3D tiles failed', e); }
  }
  let tr = settings.terrain || 'terrarium';
  if (tr === 'cesium' && !settings.ionToken) tr = 'terrarium';
  try {
    if (tr === 'none') viewer.terrainProvider = new Cesium.EllipsoidTerrainProvider();
    else if (tr === 'cesium') viewer.terrainProvider = await Cesium.createWorldTerrainAsync({ requestWaterMask: true, requestVertexNormals: true });
    else viewer.terrainProvider = terrariumProvider();
  } catch (e) { console.warn('terrain', e); viewer.terrainProvider = terrariumProvider(); }
  viewer._terrainKind = tr;
  viewer._imageryKind = im;
}

export { Cesium };
