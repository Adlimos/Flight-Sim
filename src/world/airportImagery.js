// Airport ground surfaces as imagery layers on the terrain (see airportPaint.js for why). One layer
// per airport, its tiles painted on request by a worker (or, without OffscreenCanvas, on the main
// thread a few at a time).
import * as Cesium from 'cesium';
import { Painter } from './airportPaint.js';

const SIZE = 256;
const MAX_LEVEL = 21; // ~4 cm a pixel
let worker = null, workerFailed = false, reqN = 0;
const pending = new Map();
function getWorker() {
  if (worker || workerFailed) return worker;
  try {
    if (typeof OffscreenCanvas === 'undefined' || !('transferToImageBitmap' in OffscreenCanvas.prototype)) throw new Error('no OffscreenCanvas');
    worker = new Worker(new URL('./airportPaint.worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = e => { const p = pending.get(e.data.req); if (p) { pending.delete(e.data.req); p(e.data.bmp); } };
    worker.onerror = e => { console.warn('airport painter worker', e.message || e); workerFailed = true; worker = null; for (const p of pending.values()) p(null); pending.clear(); };
  } catch (e) { workerFailed = true; worker = null; }
  return worker;
}
// main-thread fallback: paint queued tiles within a few milliseconds per frame
let local = null;
const queue = [];
function paintLocal(id, box) {
  local ??= { painter: new Painter(), lists: new Map() };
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
    if (this.inflight >= 6) return undefined;
    this.inflight++;
    const done = img => { this.inflight--; return img || EMPTY; };
    const w = getWorker();
    if (w) {
      const req = ++reqN;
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
    const w = getWorker();
    if (w) w.postMessage({ type: 'add', id, list });
    else { local ??= { painter: new Painter(), lists: new Map() }; local.painter.add(id, structuredClone(list)); }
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
    if (worker) worker.postMessage({ type: 'remove', id });
    else local?.painter.remove(id);
  }
  has(id) { return this.layers.has(id); }
}
