// Real 3D buildings from OpenStreetMap, streamed around the camera from the public Overpass
// API and extruded on the terrain. Buildings are fetched in cells of about 2 x 2 km while
// the camera is low enough to see them, one request at a time, and dropped when far away.
// Data © OpenStreetMap contributors (ODbL).
import * as Cesium from 'cesium';
import { DEG, distance } from '../sim/math.js';

const CELL = 0.02;                       // degrees of latitude per cell
const ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const PALETTE = ['#d9d4c7', '#cfc9bb', '#c4c2bd', '#e2ddd2', '#b9b4aa', '#d3cbbb', '#bfc5c9', '#a9a49b', '#ddd8cc', '#c8bba5'];
const MAX_PER_CELL = 4000;

function parseLen(v) {
  if (!v) return NaN;
  const m = /^\s*([\d.]+)\s*(m|ft|')?/.exec(String(v));
  if (!m) return NaN;
  return +m[1] * (m[2] === 'ft' || m[2] === "'" ? 0.3048 : 1);
}
function hash(n) { n = Math.imul(n ^ (n >>> 16), 0x45d9f3b); n = Math.imul(n ^ (n >>> 16), 0x45d9f3b); return (n ^ (n >>> 16)) >>> 0; }

export class OSMBuildings {
  constructor(viewer, { heightAt, enabled = true, avoid = () => false } = {}) {
    this.viewer = viewer; this.heightAt = heightAt; this.enabled = enabled; this.avoid = avoid;
    this.cells = new Map();   // key -> { state, prim, lat, lon }
    this.busy = false; this.t = 0; this.fails = 0; this.ep = 0;
    this.collection = viewer.scene.primitives.add(new Cesium.PrimitiveCollection());
    this.credit = new Cesium.Credit('Buildings © OpenStreetMap contributors');
  }
  setEnabled(v) { this.enabled = v; this.collection.show = v; }
  clear() { this.collection.removeAll(); this.cells.clear(); }
  destroy() { this.viewer.scene.primitives.remove(this.collection); }

  // lat/lon in radians, agl in metres (camera height above the ground)
  update(dt, lat, lon, agl) {
    if (!this.enabled) return;
    this.t -= dt; if (this.t > 0) return; this.t = 1.5;
    if (this.collection.length) this.viewer.creditDisplay?.addCreditToNextFrame?.(this.credit);
    const la = lat / DEG, lo = lon / DEG;
    // drop far cells
    for (const [k, c] of this.cells) {
      if (distance(lat, lon, c.lat * DEG, c.lon * DEG) > 9000) { if (c.prim) this.collection.remove(c.prim); this.cells.delete(k); }
    }
    if (agl > 3500 || this.busy || this.fails > 6) return;
    // nearest missing cell within about 3.5 km
    const reach = agl < 800 ? 2 : 1;
    const ci = Math.floor(la / CELL), cj = Math.floor(lo / (CELL * 1.25));
    let best = null, bd = Infinity;
    for (let i = ci - reach; i <= ci + reach; i++) for (let j = cj - reach; j <= cj + reach; j++) {
      const k = `${i},${j}`; if (this.cells.has(k)) continue;
      const cLat = (i + 0.5) * CELL, cLon = (j + 0.5) * CELL * 1.25;
      const d = distance(lat, lon, cLat * DEG, cLon * DEG);
      if (d < bd && d < 4000) { bd = d; best = { k, i, j, cLat, cLon }; }
    }
    if (best) this.load(best);
  }

  async load({ k, i, j, cLat, cLon }) {
    const cell = { state: 'loading', lat: cLat, lon: cLon, prim: null };
    this.cells.set(k, cell); this.busy = true;
    const s = i * CELL, n = s + CELL, w = j * CELL * 1.25, e = w + CELL * 1.25;
    const q = `[out:json][timeout:25];way["building"](${s},${w},${n},${e});out geom qt;`;
    try {
      const res = await fetch(ENDPOINTS[this.ep % ENDPOINTS.length], { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      if (res.status === 429 || res.status >= 500) throw new Error('busy ' + res.status);
      if (!res.ok) throw new Error('http ' + res.status);
      const data = await res.json();
      if (!this.cells.has(k)) return;
      await this.build(cell, data.elements || []);
      cell.state = 'done'; this.fails = 0;
    } catch (err) {
      this.fails++; this.ep++;
      console.warn('OSM buildings:', err.message);
      this.cells.delete(k);
      this.t = 4 * this.fails;
    } finally { this.busy = false; }
  }

  async build(cell, els) {
    const instances = [];
    // make sure the terrain under the cell is known
    for (let tries = 0; tries < 40 && this.heightAt(cell.lat * DEG, cell.lon * DEG) === undefined; tries++) await new Promise(r => setTimeout(r, 100));
    for (const el of els) {
      if (instances.length >= MAX_PER_CELL) break;
      const g = el.geometry; if (!g || g.length < 4) continue;
      const t = el.tags || {};
      if (t.building === 'roof' || t['building:part'] || t.location === 'underground' || t.layer < 0) continue;
      let clat = 0, clon = 0;
      for (const p of g) { clat += p.lat; clon += p.lon; }
      clat /= g.length; clon /= g.length;
      if (this.avoid(clat * DEG, clon * DEG)) continue;
      // footprint area (m²) for the default height
      let area = 0;
      const kx = Math.cos(clat * DEG) * 111320, ky = 110540;
      for (let a = 0; a < g.length - 1; a++) area += (g[a].lon * kx) * (g[a + 1].lat * ky) - (g[a + 1].lon * kx) * (g[a].lat * ky);
      area = Math.abs(area / 2);
      if (area < 12) continue;
      let h = parseLen(t.height);
      if (!(h > 0)) { const lv = parseFloat(t['building:levels']); if (lv > 0) h = lv * 3.1 + (parseFloat(t['roof:levels']) || 0) * 2; }
      if (!(h > 0)) h = ['house', 'detached', 'residential', 'garage', 'shed', 'hut', 'garages'].includes(t.building) ? (t.building.startsWith('gara') || t.building === 'shed' ? 3 : 6.5) : area < 150 ? 5 : area < 1500 ? 9 : area < 6000 ? 12 : 15;
      const minH = parseLen(t.min_height) || 0;
      // base on the lowest corner so the building never floats
      let base = Infinity;
      for (let a = 0; a < g.length; a += Math.max(1, Math.floor(g.length / 6))) { const z = this.heightAt(g[a].lat * DEG, g[a].lon * DEG); if (z !== undefined && z < base) base = z; }
      if (!isFinite(base)) base = this.heightAt(clat * DEG, clon * DEG) ?? 0;
      const flat = [];
      for (let a = 0; a < g.length - 1; a++) flat.push(g[a].lon, g[a].lat);
      let color = t['building:colour'] && Cesium.Color.fromCssColorString(t['building:colour']);
      if (!color) color = Cesium.Color.fromCssColorString(PALETTE[hash(el.id) % PALETTE.length]);
      try {
        instances.push(new Cesium.GeometryInstance({
          geometry: new Cesium.PolygonGeometry({
            polygonHierarchy: new Cesium.PolygonHierarchy(Cesium.Cartesian3.fromDegreesArray(flat)),
            height: base - 1.5 + minH, extrudedHeight: base + h,
            vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT,
          }),
          attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(color) },
        }));
      } catch { /* malformed footprint */ }
    }
    if (!instances.length) return;
    cell.prim = this.collection.add(new Cesium.Primitive({
      geometryInstances: instances,
      appearance: new Cesium.PerInstanceColorAppearance({ closed: true, translucent: false }),
      asynchronous: true, releaseGeometryInstances: true, allowPicking: false,
      shadows: Cesium.ShadowMode.DISABLED,
    }));
    cell.count = instances.length;
  }
}
