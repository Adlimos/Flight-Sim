// Cesium viewer, imagery and terrain sources.
import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';

// --- free global terrain: Mapzen/AWS "Terrarium" elevation tiles (public dataset, no key)
function terrariumProvider() {
  const MAXZ = 14;
  const cache = new Map();
  const order = [];
  async function getTile(z, x, y) {
    const key = `${z}/${x}/${y}`;
    if (cache.has(key)) return cache.get(key);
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
      return h;
    })();
    cache.set(key, p); order.push(key);
    if (order.length > 400) cache.delete(order.shift());
    p.catch(() => cache.delete(key));
    return p;
  }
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
        return out;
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
    creditContainer: credits, msaaSamples: settings.quality === 'low' ? 1 : 4, shouldAnimate: true,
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
  scene.highDynamicRange = true;
  scene.postProcessStages.fxaa.enabled = true;
  if (scene.postProcessStages.bloom) scene.postProcessStages.bloom.enabled = false;
  scene.light = new Cesium.SunLight();
  viewer.resolutionScale = Math.min(window.devicePixelRatio || 1, settings.quality === 'high' ? 2 : 1.25);
  await applyMapSettings(viewer, settings);
  return viewer;
}

export async function applyMapSettings(viewer, settings) {
  const scene = viewer.scene, globe = scene.globe;
  const layers = viewer.imageryLayers;
  layers.removeAll();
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
