// Airport ground surfaces as imagery layers on the terrain (see airportPaint.js for why). One layer
// per airport, its tiles painted on request by a worker (or, without OffscreenCanvas, on the main
// thread a few at a time).
import * as Cesium from 'cesium';
import { Painter } from './airportPaint.js';

// Big tiles, few levels: a view of an airport from the ground needs hundreds of tiles, and each
// costs a request, a round trip to a worker and a texture upload, so fewer, larger ones fill the
// view much sooner (512 px at level 19 is ~7 cm a pixel, as sharp as 256 px at level 20)
const SIZE = 512;
const MAX_LEVEL = 19;
const IN_FLIGHT = 16; // per airport; the nearest tiles are asked for first
const N_WORKERS = 2;
let workers = null, workerFailed = false, reqN = 0, rr = 0;
const pending = new Map();
// the worker's tiles are ImageBitmaps, which need flipping as they are made (see the worker); where
// that is not supported (Cesium's own test) tiles are painted on canvases on the main thread instead
let bitmapsOk = null;
Cesium.Resource.supportsImageBitmapOptions().then(v => { bitmapsOk = v; }, () => { bitmapsOk = false; });
// the painters: every one holds every airport's drawing list; tiles go round-robin
function getWorkers() {
  if (workers || workerFailed) return workers;
  try {
    if (!bitmapsOk) throw new Error('no ImageBitmap options');
    if (typeof OffscreenCanvas === 'undefined' || !('transferToImageBitmap' in OffscreenCanvas.prototype)) throw new Error('no OffscreenCanvas');
    const n = Math.max(1, Math.min(N_WORKERS, (navigator.hardwareConcurrency || 2) - 1));
    workers = Array.from({ length: n }, () => {
      const w = new Worker(new URL('./airportPaint.worker.js', import.meta.url), { type: 'module' });
      w.onmessage = e => { const p = pending.get(e.data.req); if (p) { pending.delete(e.data.req); p(e.data.bmp); } };
      w.onerror = e => { console.warn('airport painter worker', e.message || e); workerFailed = true; workers = null; for (const p of pending.values()) p(null); pending.clear(); };
      return w;
    });
  } catch (e) { workerFailed = true; workers = null; }
  return workers;
}
// main-thread fallback: paint queued tiles within a few milliseconds per frame
let local = null;
const queue = [];
const lists = new Map(); // id -> drawing list, for the main-thread painter should the workers fail
function paintLocal(id, box) {
  local ??= { painter: new Painter() };
  if (!local.painter.airports.has(id) && lists.has(id)) local.painter.add(id, structuredClone(lists.get(id)));
  return new Promise(res => { queue.push({ id, box, res }); if (queue.length === 1) setTimeout(drain, 0); });
}
function drain() {
  const t0 = performance.now();
  while (queue.length && performance.now() - t0 < 6) {
    const { id, box, res } = queue.shift();
    const c = document.createElement('canvas'); c.width = c.height = SIZE;
    res(local.painter.paint(c.getContext('2d'), id, box, SIZE) ? c : null);
  }
  if (queue.length) setTimeout(drain, 16);
}
const EMPTY = (() => { const c = document.createElement('canvas'); c.width = c.height = 1; return c; })();

class AirportTiles {
  constructor(id, P, list) {
    this.id = id; this.P = P; this.list = list;
    this.tilingScheme = new Cesium.GeographicTilingScheme();
    const [x0, y0, x1, y1] = list.bb;
    const sw = P.toGeo(x0 - 20, y0 - 20), ne = P.toGeo(x1 + 20, y1 + 20);
    this.rectangle = new Cesium.Rectangle(sw[1], sw[0], ne[1], ne[0]);
    // the coarsest level: the airport within a couple of tiles
    const span = Math.max(this.rectangle.width, this.rectangle.height);
    this.minimumLevel = Math.max(0, Math.min(16, Math.floor(Math.log2(Math.PI / span))));
    this.maximumLevel = MAX_LEVEL;
    this.tileWidth = this.tileHeight = SIZE;
    this.hasAlphaChannel = true;
    this.errorEvent = new Cesium.Event();
    this.credit = undefined; this.proxy = undefined; this.tileDiscardPolicy = undefined;
    this.inflight = 0;
  }
  getTileCredits() { return undefined; }
  pickFeatures() { return undefined; }
  requestImage(x, y, level) {
    if (this.dead) return Promise.resolve(EMPTY);
    const r = this.tilingScheme.tileXYToRectangle(x, y, level);
    const a = this.P.toLocal(r.south, r.west), b = this.P.toLocal(r.north, r.east);
    const box = [a[0], a[1], b[0], b[1]];
    const B = this.list.bb;
    if (B[0] > box[2] || B[2] < box[0] || B[1] > box[3] || B[3] < box[1]) return Promise.resolve(EMPTY);
    // a handful at a time, so the nearest (asked for first) are not stuck behind far ones
    if (this.inflight >= IN_FLIGHT || bitmapsOk === null) return undefined;
    this.inflight++;
    const done = img => { this.inflight--; return img || EMPTY; };
    const ws = getWorkers();
    if (ws) {
      const req = ++reqN, w = ws[rr++ % ws.length];
      return new Promise(res => { pending.set(req, res); w.postMessage({ type: 'tile', id: this.id, box, size: SIZE, req }); }).then(done);
    }
    return paintLocal(this.id, box).then(done);
  }
}

// one layer per airport, added above the base imagery
export class AirportGround {
  constructor(viewer) { this.viewer = viewer; this.layers = new Map(); }
  add(id, P, list) {
    this.remove(id);
    const ws = getWorkers();
    lists.set(id, list);
    if (ws) for (const w of ws) w.postMessage({ type: 'add', id, list });
    const provider = new AirportTiles(id, P, list);
    const layer = new Cesium.ImageryLayer(provider, { rectangle: provider.rectangle });
    layer._airport = id;
    this.viewer.imageryLayers.add(layer);
    this.layers.set(id, { layer, provider });
  }
  remove(id) {
    const e = this.layers.get(id);
    if (!e) return;
    e.provider.dead = true;
    this.viewer.imageryLayers.remove(e.layer, true);
    this.layers.delete(id);
    lists.delete(id);
    if (workers) for (const w of workers) w.postMessage({ type: 'remove', id });
    local?.painter.remove(id);
  }
  has(id) { return this.layers.has(id); }
}
