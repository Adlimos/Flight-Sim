// Draws airports near the camera: textured runways with real markings, generated taxiways/aprons,
// terminals, towers, hangars, and a full lighting system (edge, centreline, approach with sequenced
// flashers, PAPI that responds to your glide path, taxiway edge lights).
import * as Cesium from 'cesium';
import { buildLayout, rectCorners } from './airportLayout.js';
import { groundnetIndex, loadGroundnet, buildLayoutGN } from './groundnet.js';
import { loadSurface, along, LIGHTS, signCanvas } from './airportSurface.js';
import { drawList } from './airportPaint.js';
import { AirportGround } from './airportImagery.js';
import { glbBasePath } from '../models/glb.js';
import { buildAirportGLB } from './airportModels.js';
import { DEG, FT, distance, rng } from '../sim/math.js';

const C = Cesium.Color;
// a ground corridor instance, or null where Cesium cannot work out its extent (doubling back,
// repeated points): one bad instance stops the renderer for the whole batch
const DETAIL_KM = 14; // real airport surfaces are drawn within this range

const COL = {
  asphalt: C.fromCssColorString('#3b3d40'), shoulder: C.fromCssColorString('#55575a'), taxi: C.fromCssColorString('#45474a'),
  apron: C.fromCssColorString('#8e9091'), grass: C.fromCssColorString('#5b6b3a'), yellow: C.fromCssColorString('#e8b923'),
  glass: C.fromCssColorString('#5d7e96'), concrete: C.fromCssColorString('#b7b4ad'), hangar: C.fromCssColorString('#8a9399'),
  tank: C.fromCssColorString('#e9e9e4'), carpark: C.fromCssColorString('#2f3133'),
};

// ---------------------------------------------------------------- textures
function lightSprite() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.18, 'rgba(255,255,255,0.95)'); gr.addColorStop(0.4, 'rgba(255,255,255,0.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  return c;
}
let SPRITE;
const PAPI_W = C.fromCssColorString('#fff8e8'), PAPI_R = C.fromCssColorString('#ff2a1f');

function facadeTexture(kind) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 128;
  const g = c.getContext('2d');
  if (kind === 'terminal') {
    const gr = g.createLinearGradient(0, 0, 0, 128); gr.addColorStop(0, '#9fb6c6'); gr.addColorStop(1, '#4f6577');
    g.fillStyle = gr; g.fillRect(0, 0, 256, 128);
    g.fillStyle = 'rgba(30,40,50,0.55)'; for (let x = 0; x < 256; x += 16) g.fillRect(x, 0, 2, 128);
    g.fillStyle = '#d8d8d4'; g.fillRect(0, 0, 256, 10); g.fillRect(0, 62, 256, 4);
  } else if (kind === 'hangar') {
    g.fillStyle = '#8e979d'; g.fillRect(0, 0, 256, 128);
    g.fillStyle = 'rgba(0,0,0,0.18)'; for (let x = 0; x < 256; x += 6) g.fillRect(x, 0, 1, 128);
    g.fillStyle = '#6d757a'; g.fillRect(20, 40, 216, 88);
  } else {
    g.fillStyle = '#b9b6ae'; g.fillRect(0, 0, 256, 128);
    g.fillStyle = '#3b3f44'; for (let y = 14; y < 128; y += 28) g.fillRect(0, y, 256, 10);
  }
  return c;
}

export class AirportRenderer {
  constructor(viewer, db, { heightAt } = {}) {
    this.viewer = viewer; this.db = db; this.scene = viewer.scene; this.heightAt = heightAt;
    this.loaded = new Map();   // ident -> { ds, lights, layout }
    this.layouts = new Map();
    this.radius = 32000;
    this.sun = 0.5;
    SPRITE ??= lightSprite();
    this.texCache = { terminal: facadeTexture('terminal'), hangar: facadeTexture('hangar'), garage: facadeTexture('garage') };
    this.pinned = new Set();
    this.lastCheck = 0;
    this.gn = new Map(); // ident -> ground network data, or null where there is none
    this.surf = new Map(); // ident -> real pavements, paint and signs, or null
    this.ground = new AirportGround(viewer);
    this.groundKey = new Map();
    groundnetIndex().then(i => { this.gnIndex = i; });
  }
  // The airport's ground layout: its real gates and taxiways where a ground network exists, else a
  // generated one. Call prepare() first so the real data is in; until then an airport that has real
  // data gets a generated layout that is not kept.
  layout(apt) {
    if (this.layouts.has(apt.ident)) return this.layouts.get(apt.ident);
    const gn = this.gn.get(apt.ident);
    if (gn === undefined && this.gnIndex?.has(apt.ident)) { this.prepare(apt); return buildLayout(apt); }
    const L = gn ? buildLayoutGN(apt, gn, buildLayout(apt)) : buildLayout(apt);
    this.layouts.set(apt.ident, L);
    return L;
  }
  async prepare(apt) {
    if (!apt) return null;
    this.gnIndex ??= await groundnetIndex();
    if (!this.gn.has(apt.ident)) {
      const [gn, surf] = await Promise.all([this.gnIndex.has(apt.ident) ? loadGroundnet(apt.ident) : null, loadSurface(apt.ident).catch(() => null)]);
      this.surf.set(apt.ident, surf); this.gn.set(apt.ident, gn);
    }
    return this.layout(apt);
  }
  hasRealLayout(apt) { return !!this.gnIndex?.has(apt.ident); }
  pin(ident) { this.pinned.add(ident); }
  // after the terrain source changes: drop everything so it is rebuilt on the new ground heights
  reloadAll() { for (const id of [...this.loaded.keys()]) this.unload(id); this.lastCheck = -Infinity; }

  update(lat, lon, now, camPos, sunElev) {
    this.sun = sunElev;
    if (now - this.lastCheck > 2000) {
      this.lastCheck = now;
      const near = this.db.near(lat, lon, this.radius).filter(x => x.item.type < 2 || x.d < 15000).slice(0, 8).map(x => x.item);
      for (const id of this.pinned) { const a = this.db.get(id); if (a && !near.includes(a) && distance(lat, lon, a.lat, a.lon) < 80000) near.push(a); }
      const want = new Set(near.map(a => a.ident));
      for (const [id, v] of this.loaded) if (!want.has(id) && distance(lat, lon, v.apt.lat, v.apt.lon) > this.radius * 1.4) this.unload(id);
      // fetch the real layout first; the airport is drawn on the next check once it is in
      // the real pavement and paint only near the aircraft (each airport's set costs a few stencil
      // passes a frame); farther airports keep the light generated surface until we get close
      this.pos = [lat, lon];
      for (const [id, v] of this.loaded) {
        if (!this.surf.get(id)) continue;
        const d = distance(lat, lon, v.apt.lat, v.apt.lon);
        if (v.detail ? d > DETAIL_KM * 1300 : d < DETAIL_KM * 1000) this.unload(id, true);
      }
      for (const a of near) if (!this.loaded.has(a.ident)) { if (this.gnIndex && !this.gnIndex.has(a.ident) || this.gn.has(a.ident)) this.load(a); else this.prepare(a); }
    }
    this.animateLights(now, camPos);
  }

  load(apt) {
    const L = this.layout(apt);
    const P = L.P;
    const lights = new Cesium.BillboardCollection({ scene: this.scene });
    this.scene.primitives.add(lights);
    const rec = { apt, lights, layout: L, papi: [], flash: [], dayDim: [] };
    this.loaded.set(apt.ident, rec);
    // the real pavement and paint wherever the data is in; the lights along the painted lines only near
    const S = this.surf.get(apt.ident) || null;
    rec.detail = !!S && !!this.pos && distance(this.pos[0], this.pos[1], apt.lat, apt.lon) < DETAIL_KM * 1000;
    // the ground: painted into imagery tiles on the terrain, kept across detail changes
    const key = (S ? 'real' : 'gen') + ':' + (L.gn ? 'gn' : '-');
    if (this.groundKey.get(apt.ident) !== key) {
      const seed = apt.ident.split('').reduce((a, c) => a * 31 + c.charCodeAt(0), 7) >>> 0;
      this.ground.add(apt.ident, P, drawList(L, S, seed));
      this.groundKey.set(apt.ident, key);
    }
    // taxiway signs
    if (S?.signs.length && rec.detail) {
      const B = rec.signs = this.scene.primitives.add(new Cesium.BillboardCollection({ scene: this.scene }));
      for (const sg of S.signs) {
        const cv = signCanvas(sg.text); if (!cv.width) continue;
        const [la, lo] = P.toGeo(...sg.p), h = 1.0;
        B.add({ position: Cesium.Cartesian3.fromRadians(lo, la, 0.9), image: cv, width: h * cv.width / cv.height, height: h, sizeInMeters: true, heightReference: Cesium.HeightReference.RELATIVE_TO_GROUND, verticalOrigin: Cesium.VerticalOrigin.BOTTOM, distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 1200) });
      }
    }
    // buildings and jet bridges: one generated model per airport (for the real layouts, terminals
    // along their rows of gates, see terminals.js)
    if (L.buildings.length || L.bridges?.length) this.loadModels(rec);
    this.buildLights(rec);
  }

  async loadModels(rec) {
    const L = rec.layout, P = L.P, apt = rec.apt;
    try {
      // ground heights: wait (a few seconds at most) for the terrain under the airport
      const hAt = (x, y) => { const [la, lo] = P.toGeo(x, y); return this.heightAt?.(la, lo); };
      let h0;
      // (Cesium World Terrain needs a few tile round trips to reach its most detailed level)
      for (let i = 0; i < 100 && (h0 = hAt(0, 0)) === undefined && this.heightAt; i++) await new Promise(r => setTimeout(r, 150));
      if (rec.dead) return;
      const R = 6371000;
      const groundAt = (x, y) => {
        if (h0 === undefined) return 0;
        // lowest point of a small footprint, and the drop of the earth's curve away from the origin
        let h = Infinity;
        for (const [dx, dy] of [[0, 0], [8, 0], [-8, 0], [0, 8], [0, -8]]) { const v = hAt(x + dx, y + dy); if (v !== undefined) h = Math.min(h, v); }
        return (isFinite(h) ? h - h0 : 0) - (x * x + y * y) / (2 * R) - 0.15;
      };
      const glb = await buildAirportGLB(L, groundAt);
      if (rec.dead) return;
      const origin = Cesium.Cartesian3.fromRadians(apt.lon, apt.lat, h0 ?? 0);
      const opts = { gltf: glb, basePath: glbBasePath(glb), upAxis: Cesium.Axis.Z, forwardAxis: Cesium.Axis.X, modelMatrix: Cesium.Transforms.eastNorthUpToFixedFrame(origin), allowPicking: false, shadows: Cesium.ShadowMode.DISABLED };
      if (h0 === undefined) Object.assign(opts, { heightReference: Cesium.HeightReference.CLAMP_TO_GROUND, scene: this.scene });
      const model = await Cesium.Model.fromGltfAsync(opts);
      if (rec.dead) { model.destroy(); return; }
      rec.model = this.scene.primitives.add(model);
    } catch (e) { console.warn('airport buildings', apt.ident, e); }
  }

  buildLights(rec) {
    const L = rec.layout, P = L.P, B = rec.lights;
    const S = rec.detail ? this.surf.get(rec.apt.ident) : null;
    if (S) for (const ln of S.lines) {
      const spec = LIGHTS[ln.light]; if (!spec) continue;
      const [c1, step, c2] = spec, A = C.fromCssColorString(c1), Bc = c2 ? C.fromCssColorString(c2) : A;
      along(ln.pts, step).forEach((q, k) => {
        const [la, lo] = P.toGeo(...q), col = k % 2 ? Bc : A;
        const b = B.add({ position: Cesium.Cartesian3.fromRadians(lo, la, 0.35), image: SPRITE, color: col, width: 4.5, height: 4.5, heightReference: Cesium.HeightReference.RELATIVE_TO_GROUND, scaleByDistance: new Cesium.NearFarScalar(100, 1.5, 6000, 0.35), distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 9000) });
        b._base = col.clone(); b._kind = 'taxi';
      });
    }
    const add = (x, y, color, size = 7, kind = 'edge') => {
      const [la, lo] = P.toGeo(x, y);
      const b = B.add({ position: Cesium.Cartesian3.fromRadians(lo, la, 0.6), image: SPRITE, color, width: size, height: size, heightReference: Cesium.HeightReference.RELATIVE_TO_GROUND, scaleByDistance: new Cesium.NearFarScalar(150, 1.6, 12000, 0.45), disableDepthTestDistance: 0 });
      b._base = color.clone(); b._kind = kind;
      return b;
    };
    const W = C.fromCssColorString('#fff7e0'), Y = C.fromCssColorString('#ffcf4a'), G = C.fromCssColorString('#3dff7a'), Rd = C.fromCssColorString('#ff3b30'), Bl = C.fromCssColorString('#3a7bff');
    for (const rw of L.runways) {
      if (!rw.lighted || rw.surface > 1) continue;
      const pt = (d, lat) => [rw.a[0] + rw.u[0] * d + rw.n[0] * lat, rw.a[1] + rw.u[1] * d + rw.n[1] * lat];
      for (let d = 0; d <= rw.L; d += 60) for (const s of [-1, 1]) {
        const caution = d > rw.L - 600 || d < 600;
        add(...pt(d, s * (rw.w / 2 + 1.5)), caution ? Y : W, 7, 'edge');
      }
      // thresholds (green) and ends (red), both directions
      for (let lat = -rw.w / 2; lat <= rw.w / 2; lat += 3.5) {
        add(...pt(-2, lat), G, 8, 'thr'); add(...pt(rw.L + 2, lat), G, 8, 'thr');
        add(...pt(2, lat), Rd, 6, 'end'); add(...pt(rw.L - 2, lat), Rd, 6, 'end');
      }
      if (rw.L > 2400 && L.size === 0) for (let d = 15; d < rw.L; d += 30) {
        const toEnd = Math.min(d, rw.L - d);
        add(...pt(d, 0), toEnd < 300 ? Rd : toEnd < 900 && (Math.floor(d / 30) % 2) ? Rd : W, 5, 'cl');
      }
      // approach lights + PAPI for each end
      for (const end of [0, 1]) {
        const th = end === 0 ? 0 : rw.L, dir = end === 0 ? -1 : 1;
        const side = end === 0 ? -1 : 1;
        if (rw.L > 1800 && L.size < 2) {
          const alsLen = L.size === 0 ? 900 : 420;
          for (let d = 30; d <= alsLen; d += 30) {
            for (let k = -2; k <= 2; k++) add(...pt(th + dir * d, k * 1.0), W, 7, 'als');
            if (d === 300) for (let k = -15; k <= 15; k += 1.5) add(...pt(th + dir * d, k), W, 7, 'als');
            if (d >= 330) rec.flash.push({ b: add(...pt(th + dir * d, 0), C.WHITE, 16, 'flash'), d, len: alsLen });
          }
        }
        // PAPI: 4 units on the left of the landing direction, abeam the aiming point
        if (rw.L > 1000) {
          const dTh = end === 0 ? 300 + (rw.disp[0] || 0) : rw.L - 300 - (rw.disp[1] || 0);
          const units = [];
          for (let k = 0; k < 4; k++) {
            const lat = side * (rw.w / 2 + 15 + k * 9) * -1;
            const p = pt(dTh, end === 0 ? -(rw.w / 2 + 15 + k * 9) : (rw.w / 2 + 15 + k * 9));
            const [la, lo] = P.toGeo(...p);
            units.push({ b: add(...p, W, 11, 'papi'), pos: Cesium.Cartesian3.fromRadians(lo, la, 0), angle: [3.5, 3.17, 2.83, 2.5][k] });
          }
          rec.papi.push(...units);
        }
      }
    }
    // taxiway edge lights (blue) on the main taxiway
    for (const t of L.taxiways) {
      if (L.size === 2) break;
      if (t.gn) {
        // real networks: blue edge lights along every leg, sparser
        for (let i = 0; i < t.pts.length - 1; i++) {
          const a = t.pts[i], b = t.pts[i + 1], d = Math.hypot(b[0] - a[0], b[1] - a[1]);
          if (d < 1) continue;
          const u = [(b[0] - a[0]) / d, (b[1] - a[1]) / d], n = [-u[1], u[0]];
          for (let s = 0; s < d; s += 60) for (const k of [-1, 1]) add(a[0] + u[0] * s + n[0] * k * (t.w / 2 + 1), a[1] + u[1] * s + n[1] * k * (t.w / 2 + 1), Bl, 5, 'taxi');
        }
        continue;
      }
      const [a, b] = [t.pts[0], t.pts[t.pts.length - 1]];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const u = [(b[0] - a[0]) / d, (b[1] - a[1]) / d], n = [-u[1], u[0]];
      for (let s = 0; s <= d; s += 45) for (const k of [-1, 1]) add(a[0] + u[0] * s + n[0] * k * (t.w / 2 + 1), a[1] + u[1] * s + n[1] * k * (t.w / 2 + 1), Bl, 5, 'taxi');
    }
  }

  animateLights(now, camPos) {
    const night = Cesium.Math.clamp(1 - (this.sun + 4) / 10, 0, 1); // 1 at night, 0 in bright day
    const vis = 0.08 + 0.92 * night;
    for (const rec of this.loaded.values()) {
      // the steady lights follow the daylight, which changes slowly: only touch them (thousands of
      // billboards, each rewritten to the GPU when changed) when it has moved on noticeably
      if (rec.lightVis === undefined || Math.abs(rec.lightVis - vis) > 0.02) {
        rec.lightVis = vis;
        for (const b of rec.lights._billboards || []) {
          if (!b || b._kind === 'papi' || b._kind === 'flash') continue;
          b.color = b._base.withAlpha(vis * (b._kind === 'taxi' ? 0.85 : 1), b.color);
        }
      }
      // sequenced flashers ("the rabbit"): runs towards the threshold twice per second
      const ph = (now / 500) % 1;
      for (const f of rec.flash) {
        const t = 1 - (f.d - 330) / (f.len - 330);
        f.b.color = C.WHITE.withAlpha(Math.abs(ph - t) < 0.04 ? 1 : 0, f.b.color);
      }
      // PAPI shows white above, red below each unit's setting angle
      if (camPos) for (const u of rec.papi) {
        const d = Cesium.Cartesian3.distance(camPos, u.pos);
        const up = Cesium.Cartesian3.normalize(u.pos, new Cesium.Cartesian3());
        const rel = Cesium.Cartesian3.subtract(camPos, u.pos, new Cesium.Cartesian3());
        const h = Cesium.Cartesian3.dot(rel, up);
        const ang = Math.asin(Cesium.Math.clamp(h / Math.max(d, 1), -1, 1)) / DEG;
        u.b.color = (ang > u.angle ? PAPI_W : PAPI_R).withAlpha(d < 15000 ? 1 : 0, u.b.color);
      }
    }
  }

  // keepGround: only the detail changes (the painted ground stays)
  unload(id, keepGround = false) {
    const r = this.loaded.get(id);
    if (!r) return;
    if (!keepGround) { this.ground.remove(id); this.groundKey.delete(id); }
    this.scene.primitives.remove(r.lights);
    if (r.signs) this.scene.primitives.remove(r.signs);
    r.dead = true;
    if (r.model) this.scene.primitives.remove(r.model);
    this.loaded.delete(id);
  }
  // is a local point on a paved surface (runway / taxiway / apron)?
  surfaceAt(lat, lon) {
    for (const r of this.loaded.values()) {
      if (distance(lat, lon, r.apt.lat, r.apt.lon) > 8000) continue;
      const L = r.layout, p = L.P.toLocal(lat, lon);
      for (const rw of L.runways) {
        const d = [p[0] - rw.mid[0], p[1] - rw.mid[1]];
        if (Math.abs(d[0] * rw.u[0] + d[1] * rw.u[1]) <= rw.L / 2 + 30 && Math.abs(d[0] * rw.n[0] + d[1] * rw.n[1]) <= rw.w / 2 + 7) return rw.surface <= 1 ? 'paved' : 'grass';
      }
      for (const t of L.taxiways) for (let i = 0; i < t.pts.length - 1; i++) {
        const a = t.pts[i], b = t.pts[i + 1], ab = [b[0] - a[0], b[1] - a[1]], l2 = ab[0] ** 2 + ab[1] ** 2;
        const tt = Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / l2));
        if (Math.hypot(p[0] - a[0] - ab[0] * tt, p[1] - a[1] - ab[1] * tt) < t.w / 2 + 4) return 'paved';
      }
      for (const q of L.pads || []) if (Math.hypot(p[0] - q.c[0], p[1] - q.c[1]) < q.r) return 'paved';
      for (const a of L.aprons) { const d = [p[0] - a.rect.c[0], p[1] - a.rect.c[1]]; if (Math.abs(d[0] * a.rect.u[0] + d[1] * a.rect.u[1]) <= a.rect.hl && Math.abs(d[0] * a.rect.n[0] + d[1] * a.rect.n[1]) <= a.rect.hw) return 'paved'; }
    }
    return 'grass';
  }
}
