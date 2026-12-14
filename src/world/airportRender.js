// Draws airports near the camera: textured runways with real markings, generated taxiways/aprons,
// terminals, towers, hangars, and a full lighting system (edge, centreline, approach with sequenced
// flashers, PAPI that responds to your glide path, taxiway edge lights).
import * as Cesium from 'cesium';
import { buildLayout, rectCorners } from './airportLayout.js';
import { groundnetIndex, loadGroundnet, buildLayoutGN } from './groundnet.js';
import { surfaceIndex, loadSurface, offsetLine, dashes, along, strokesFor, LIGHTS, PAVEMENT, signCanvas } from './airportSurface.js';
import { glbBasePath } from '../models/glb.js';
import { buildAirportGLB } from './airportModels.js';
import { DEG, FT, distance, rng } from '../sim/math.js';

const C = Cesium.Color;
// a ground corridor instance, or null where Cesium cannot work out its extent (doubling back,
// repeated points): one bad instance stops the renderer for the whole batch
const DETAIL_KM = 14; // real airport surfaces are drawn within this range

function corridorInstance(positions, width, color, corner) {
  const opts = { positions, width, ...(corner ? { cornerType: corner } : {}) };
  try {
    const r = Cesium.CorridorGeometry.computeRectangle(opts);
    if (!r || ![r.west, r.south, r.east, r.north].every(Number.isFinite) || r.east - r.west > 0.01 || r.north - r.south > 0.01) return null;
  } catch { return null; }
  return new Cesium.GeometryInstance({ geometry: new Cesium.CorridorGeometry(opts), attributes: { color } });
}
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

// 7-segment style glyphs for runway designators: segments a..g
const SEGS = { '0': 'abcdef', '1': 'bc', '2': 'abged', '3': 'abgcd', '4': 'fgbc', '5': 'afgcd', '6': 'afgedc', '7': 'abc', '8': 'abcdefg', '9': 'abcdfg', 'L': 'fed', 'R': 'efabgx', 'C': 'afed' };
function glyph(ch, w, h, t) {
  // returns rectangles [x0,x1,y0,y1] in a cell (x across, y along: 0 = bottom nearest the threshold)
  const out = [], s = SEGS[ch] || '';
  const H = h, W = w;
  const seg = { a: [0, W, H - t, H], b: [W - t, W, H / 2, H], c: [W - t, W, 0, H / 2], d: [0, W, 0, t], e: [0, t, 0, H / 2], f: [0, t, H / 2, H], g: [0, W, H / 2 - t / 2, H / 2 + t / 2], x: [W / 2, W, 0, H / 2 - t] };
  for (const k of s) { const r = seg[k]; if (k === 'x') out.push([W * 0.45, W * 0.45 + t, 0, H / 2]); else if (!(ch === 'R' && k === 'c')) out.push(r); }
  return out;
}
// runway paint as rectangles in runway coordinates: [lat0, lat1, d0, d1] with d measured from the `a` end
function runwayMarkings(rw, size) {
  const L = rw.L, W = rw.w, out = [];
  const instrument = L > 1500 && size < 2;
  const R = (lat0, lat1, d0, d1, end) => out.push(end === 0 ? [lat0, lat1, d0, d1] : [-lat1, -lat0, L - d1, L - d0]);
  R(-W / 2 + 0.3, -W / 2 + 1.2, 0, L, 0); R(W / 2 - 1.2, W / 2 - 0.3, 0, L, 0);
  for (const end of [0, 1]) {
    const disp = rw.disp[end] || 0;
    const nStripes = W >= 60 ? 16 : W >= 45 ? 12 : W >= 30 ? 8 : 6;
    const sw = 1.8, half = nStripes / 2, gap = Math.max(0.9, (W / 2 - 3 - half * sw) / half);
    for (let k = 0; k < half; k++) { const o = gap / 2 + k * (sw + gap) + 0.8; R(o, o + sw, disp + 6, disp + 36, end); R(-o - sw, -o, disp + 6, disp + 36, end); }
    if (disp > 30) { for (let d = 10; d < disp - 20; d += 40) R(-0.5, 0.5, d, d + 20, end); R(-W / 2 + 1, W / 2 - 1, disp, disp + 3, end); }
    // designator, readable by a pilot approaching this end
    const ident = rw.idents[end] || '';
    const num = ident.replace(/[LRC]$/, ''), side = (ident.match(/[LRC]$/) || [''])[0];
    const gh = Math.min(18, W * 0.4), gw = gh * 0.5, t = Math.max(0.9, gh * 0.12);
    const drawStr = (str, d0) => {
      const total = str.length * gw + (str.length - 1) * gw * 0.45;
      [...str].forEach((ch, i) => {
        const x0 = -total / 2 + i * gw * 1.45;
        for (const [a0, a1, b0, b1] of glyph(ch, gw, gh, t)) R(x0 + a0, x0 + a1, d0 + b0, d0 + b1, end);
      });
    };
    drawStr(num, disp + 46);
    if (side) drawStr(side, disp + 46 + gh + 6);
    const afterNum = disp + 46 + gh + (side ? gh + 6 : 0) + 10;
    if (instrument) {
      const aw = Math.min(10, W * 0.2);
      R(-W / 2 + 4, -W / 2 + 4 + aw, disp + 300, disp + 345, end); R(W / 2 - 4 - aw, W / 2 - 4, disp + 300, disp + 345, end);
      for (const [d, n] of [[150, 3], [450, 2], [600, 2], [750, 1], [900, 1]]) for (let k = 0; k < n; k++) {
        const off = W / 2 - 4 - k * 3.2;
        R(-off, -off + 1.8, disp + d, disp + d + 22, end); R(off - 1.8, off, disp + d, disp + d + 22, end);
      }
    }
    if (end === 0) rw._clStart = afterNum; else rw._clEnd = L - afterNum;
  }
  const cw = W > 40 ? 0.9 : 0.6;
  for (let d = rw._clStart; d < rw._clEnd - 36; d += 60) R(-cw / 2, cw / 2, d, d + 36, 0);
  return out;
}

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
        if (v.detail ? d > DETAIL_KM * 1300 : d < DETAIL_KM * 1000) this.unload(id);
      }
      for (const a of near) if (!this.loaded.has(a.ident)) { if (this.gnIndex && !this.gnIndex.has(a.ident) || this.gn.has(a.ident)) this.load(a); else this.prepare(a); }
    }
    this.animateLights(now, camPos);
  }

  load(apt) {
    const L = this.layout(apt);
    const P = L.P;
    const ds = new Cesium.CustomDataSource(apt.ident);
    this.viewer.dataSources.add(ds);
    const E = ds.entities;
    const pos = pts => pts.map(([x, y]) => { const [la, lo] = P.toGeo(x, y); return Cesium.Cartesian3.fromRadians(lo, la); });
    const lights = new Cesium.BillboardCollection({ scene: this.scene });
    this.scene.primitives.add(lights);
    const rec = { apt, ds, lights, layout: L, papi: [], flash: [], dayDim: [] };
    this.loaded.set(apt.ident, rec);

    const S = this.pos && distance(this.pos[0], this.pos[1], apt.lat, apt.lon) < DETAIL_KM * 1000 ? this.surf.get(apt.ident) : null;
    rec.detail = !!S;
    // aprons (the real pavement replaces them)
    if (!S) for (const a of L.aprons) E.add({ polygon: { hierarchy: pos(rectCorners(a.rect)), material: COL.apron, zIndex: 0, classificationType: Cesium.ClassificationType.TERRAIN } });
    // taxiways. Real networks: yellow centrelines only, batched (the imagery shows the real pavement)
    if (S) this.drawSurface(rec, S, pos);
    else if (L.gn) {
      const yel = Cesium.ColorGeometryInstanceAttribute.fromColor(COL.yellow);
      // drop repeated points: a zero-length corridor stops the renderer
      const clean = pts => pts.filter((q, k) => !k || Math.hypot(q[0] - pts[k - 1][0], q[1] - pts[k - 1][1]) > 0.5);
      const inst = L.taxiways.map(t => clean(t.pts)).filter(q => q.length > 1).map(q => corridorInstance(pos(q), 0.5, yel, Cesium.CornerType.ROUNDED)).filter(Boolean);
      if (inst.length) (rec.paint ??= []).push(inst);
    } else for (const t of L.taxiways) {
      E.add({ corridor: { positions: pos(t.pts), width: t.w + 8, material: COL.shoulder.withAlpha(0.9), zIndex: 1, cornerType: Cesium.CornerType.ROUNDED, classificationType: Cesium.ClassificationType.TERRAIN } });
      E.add({ corridor: { positions: pos(t.pts), width: t.w, material: COL.taxi, zIndex: 2, cornerType: Cesium.CornerType.ROUNDED, classificationType: Cesium.ClassificationType.TERRAIN } });
      E.add({ corridor: { positions: pos(t.pts), width: 0.5, material: COL.yellow, zIndex: 5, classificationType: Cesium.ClassificationType.TERRAIN } });
    }
    // runways
    for (const rw of L.runways) {
      const corners = [[rw.a, -1], [rw.b, -1], [rw.b, 1], [rw.a, 1]].map(([p, s]) => [p[0] + rw.n[0] * s * rw.w / 2, p[1] + rw.n[1] * s * rw.w / 2]);
      const shoulder = [[rw.a, -1, -1], [rw.b, -1, 1], [rw.b, 1, 1], [rw.a, 1, -1]].map(([p, s, e]) => [p[0] + rw.n[0] * s * (rw.w / 2 + 7.5) + rw.u[0] * e * 30, p[1] + rw.n[1] * s * (rw.w / 2 + 7.5) + rw.u[1] * e * 30]);
      if (rw.surface > 1) {
        E.add({ polygon: { hierarchy: pos(corners), material: rw.surface === 2 ? COL.grass.brighten(0.15, new C()) : C.fromCssColorString('#8d7b5e'), zIndex: 3, classificationType: Cesium.ClassificationType.TERRAIN } });
        continue;
      }
      E.add({ polygon: { hierarchy: pos(shoulder), material: COL.shoulder, zIndex: 2, classificationType: Cesium.ClassificationType.TERRAIN } });
      E.add({ polygon: { hierarchy: pos(corners), material: rw.surface === 1 ? C.fromCssColorString('#7d7d79') : COL.asphalt, zIndex: 3, classificationType: Cesium.ClassificationType.TERRAIN } });
      // rubber deposits in the touchdown zones
      for (const [d0, d1] of [[80, 700], [rw.L - 700, rw.L - 80]]) {
        const q = [[d0, -rw.w * 0.22], [d1, -rw.w * 0.22], [d1, rw.w * 0.22], [d0, rw.w * 0.22]].map(([d, l]) => [rw.a[0] + rw.u[0] * d + rw.n[0] * l, rw.a[1] + rw.u[1] * d + rw.n[1] * l]);
        E.add({ polygon: { hierarchy: pos(q), material: C.BLACK.withAlpha(0.28), zIndex: 4, classificationType: Cesium.ClassificationType.TERRAIN } });
      }
      const paint = runwayMarkings(rw, L.size);
      const white = C.fromCssColorString('#f1f1ec');
      const geo = paint.map(([l0, l1, d0, d1]) => [[d0, l0], [d1, l0], [d1, l1], [d0, l1]].map(([d, l]) => [rw.a[0] + rw.u[0] * d + rw.n[0] * l, rw.a[1] + rw.u[1] * d + rw.n[1] * l]));
      // one batched ground primitive per runway for all its paint
      const inst = geo.map(q => new Cesium.GeometryInstance({ geometry: new Cesium.PolygonGeometry({ polygonHierarchy: new Cesium.PolygonHierarchy(pos(q)) }), attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(white) } }));
      rec.paint ??= [];
      rec.paint.push(inst);
    }
    // hold-short markings + stand lead-in lines (the real paint has its own hold lines)
    if (!S) for (const h of L.holds) {
      const n = h.dir, u = [n[1], -n[0]];
      const w = (L.size === 0 ? 23 : 18) / 2 + 2;
      for (const off of [0, 1.2, 3.2, 4.4]) {
        const c0 = [h.p[0] + n[0] * off, h.p[1] + n[1] * off];
        E.add({ corridor: { positions: pos([[c0[0] - u[0] * w, c0[1] - u[1] * w], [c0[0] + u[0] * w, c0[1] + u[1] * w]]), width: 0.35, material: COL.yellow, zIndex: 6, classificationType: Cesium.ClassificationType.TERRAIN } });
      }
    }
    // stand markings: lead-in line to the nose stop bar, red safety lines between stands
    const red = C.fromCssColorString('#c8372d');
    if (L.gn) {
      const yel = Cesium.ColorGeometryInstanceAttribute.fromColor(COL.yellow), inst = [];
      for (const s of L.stands) {
        const stop = s.stop, f = [Math.sin(s.hdg), Math.cos(s.hdg)], l = [-f[1], f[0]];
        const P = (fw, lat) => [stop[0] + f[0] * fw + l[0] * lat, stop[1] + f[1] * fw + l[1] * lat];
        const depth = Math.max(8, Math.min(60, Math.hypot(s.lead[0] - stop[0], s.lead[1] - stop[1])));
        if (!S) inst.push(corridorInstance(pos([P(-depth, 0), stop]), 0.45, yel));
        inst.push(corridorInstance(pos([P(0, -3), P(0, 3)]), 0.9, yel));
      }
      const ok = inst.filter(Boolean);
      if (ok.length) (rec.paint ??= []).push(ok);
    } else for (const s of L.stands) {
      const stop = s.stop || s.p, f = [Math.sin(s.hdg), Math.cos(s.hdg)], l = [-f[1], f[0]];
      const P = (fw, lat) => [stop[0] + f[0] * fw + l[0] * lat, stop[1] + f[1] * fw + l[1] * lat];
      const depth = Math.hypot(s.lead[0] - stop[0], s.lead[1] - stop[1]);
      E.add({ corridor: { positions: pos([s.lead, P(-depth * 0.55, 0), stop]), width: 0.45, material: COL.yellow, zIndex: 6, classificationType: Cesium.ClassificationType.TERRAIN } });
      E.add({ corridor: { positions: pos([P(0, -3), P(0, 3)]), width: 0.9, material: COL.yellow, zIndex: 6, classificationType: Cesium.ClassificationType.TERRAIN } });
      if (L.size < 2) for (const side of [-1, 1]) E.add({ corridor: { positions: pos([P(1, side * s.width / 2), P(-Math.min(depth * 0.7, 80), side * s.width / 2)]), width: 0.3, material: red, zIndex: 6, classificationType: Cesium.ClassificationType.TERRAIN } });
    }
    // buildings and jet bridges: one generated model per airport (real layouts rely on the
    // OpenStreetMap buildings instead)
    if (!L.gn) this.loadModels(rec);
    // paint goes on top of the entity ground geometry: add once those are ready
    const addPaint = () => {
      if (rec.dead) return;
      for (const inst of [rec.paintUnder || [], (rec.paint || []).flat()]) {
        if (!inst.length) continue; // an empty batch has no extent and stops the renderer
        const prim = new Cesium.GroundPrimitive({ geometryInstances: inst, appearance: new Cesium.PerInstanceColorAppearance({ flat: true, translucent: false }), classificationType: Cesium.ClassificationType.TERRAIN, asynchronous: true });
        (rec.prims ??= []).push(this.scene.groundPrimitives.add(prim));
      }
      rec.paint = rec.paintUnder = null;
    };
    setTimeout(addPaint, 400);
    this.buildLights(rec);
  }

  // real pavement (in the data's order, so later areas lie on top), then its paint, then the signs
  drawSurface(rec, S, pos) {
    const R = rng(rec.apt.ident.split('').reduce((a, c) => a * 31 + c.charCodeAt(0), 7) >>> 0);
    const pave = [];
    for (const pv of S.pavements) {
      const css = PAVEMENT[pv.surface]; if (!css) continue;
      const v = 1 + (R() - 0.5) * 0.07, b = C.fromCssColorString(css);
      const color = Cesium.ColorGeometryInstanceAttribute.fromColor(new C(b.red * v, b.green * v, b.blue * v, 1));
      const [outer, ...holes] = pv.rings;
      const geometry = new Cesium.PolygonGeometry({ polygonHierarchy: new Cesium.PolygonHierarchy(pos(outer), holes.map(h => new Cesium.PolygonHierarchy(pos(h)))) });
      // a polygon Cesium cannot triangulate would stop the whole batch: test each one first
      try { if (!Cesium.PolygonGeometry.createGeometry(geometry)) continue; } catch { continue; }
      pave.push(new Cesium.GeometryInstance({ geometry, attributes: { color } }));
    }
    // one primitive for all of it: every ground primitive costs a stencil pass
    if (pave.length) {
      const prim = new Cesium.GroundPrimitive({ geometryInstances: pave, appearance: new Cesium.PerInstanceColorAppearance({ flat: true, translucent: false }), classificationType: Cesium.ClassificationType.TERRAIN, asynchronous: true });
      (rec.prims ??= []).push(this.scene.groundPrimitives.add(prim));
    }
    // paint: black borders under the yellow, then the yellow and white lines
    const col = { yellow: Cesium.ColorGeometryInstanceAttribute.fromColor(C.fromCssColorString('#e3b830')), white: Cesium.ColorGeometryInstanceAttribute.fromColor(C.fromCssColorString('#ecebe6')), black: Cesium.ColorGeometryInstanceAttribute.fromColor(C.fromCssColorString('#16181a')) };
    const out = { black: [], yellow: [], white: [] };
    for (const ln of S.lines) {
      const st = strokesFor(ln.line); if (!st) continue;
      for (const [off, w, on, gap] of st.s) {
        const base = offsetLine(ln.pts, off);
        const parts = on ? dashes(base, on, gap) : [base];
        for (const p of parts) {
          const inst = corridorInstance(pos(p), w, col[st.color]); if (inst) out[st.color].push(inst);
        }
      }
      if (st.border) {
        const span = Math.max(...st.s.map(([o, w]) => Math.abs(o) + w / 2)) * 2 + 0.35;
        const inst = corridorInstance(pos(ln.pts), span, col.black); if (inst) out.black.push(inst);
      }
    }
    // the black borders in one batch under everything else; the rest of the airport's paint goes in a
    // single batch above them (see addPaint)
    rec.paintUnder = out.black;
    (rec.paint ??= []).push(out.yellow, out.white);
    // taxiway signs
    if (S.signs.length) {
      const B = rec.signs = this.scene.primitives.add(new Cesium.BillboardCollection({ scene: this.scene }));
      const P = rec.layout.P;
      for (const sg of S.signs) {
        const cv = signCanvas(sg.text); if (!cv.width) continue;
        const [la, lo] = P.toGeo(...sg.p), h = 1.0;
        B.add({ position: Cesium.Cartesian3.fromRadians(lo, la, 0.9), image: cv, width: h * cv.width / cv.height, height: h, sizeInMeters: true, heightReference: Cesium.HeightReference.RELATIVE_TO_GROUND, verticalOrigin: Cesium.VerticalOrigin.BOTTOM, distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 1200) });
      }
    }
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
      for (const b of rec.lights._billboards || []) {
        if (!b || b._kind === 'papi' || b._kind === 'flash') continue;
        b.color = b._base.withAlpha(vis * (b._kind === 'taxi' ? 0.85 : 1), b.color);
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
        u.b.color = (ang > u.angle ? C.fromCssColorString('#fff8e8') : C.fromCssColorString('#ff2a1f')).withAlpha(d < 15000 ? 1 : 0, u.b.color);
      }
    }
  }

  unload(id) {
    const r = this.loaded.get(id);
    if (!r) return;
    this.viewer.dataSources.remove(r.ds, true);
    for (const p of r.prims || []) this.scene.groundPrimitives.remove(p);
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
