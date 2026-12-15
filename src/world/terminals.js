// Terminal buildings and jet bridges for airports with a real ground network.
//
// The real layouts have the gates exactly where they are, but no buildings (the OpenStreetMap
// buildings are left out around big airports, where they would clash with the scenery). A gate is
// a stand an aircraft parks at nose-in to a terminal, so the terminal's airside face runs just
// beyond the noses of a row of gates: the gates are grouped into rows facing the same way along one
// line, and each row gets a terminal block behind that line, as deep as the taxi routes, other
// stands and runways around it leave room for. Every gate on it gets a jet bridge to the forward
// door, which also moves the parking position back where a wing would reach the bridge (see
// standPose in airportLayout.js).
import { STAND, bridgeParts, poseHits, standPose } from './airportLayout.js';
import { AIRCRAFT } from '../sim/aircraft.js';

const FACE = 9; // the facade, metres beyond the nose stop line
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]], add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const mul = (a, k) => [a[0] * k, a[1] * k], dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const rect = (c, u, hl, hw) => ({ c, u, n: [-u[1], u[0]], hl, hw });

// does segment a-b come within margin of rectangle r?
function segHitsRect(r, a, b, m) {
  const pa = sub(a, r.c), pb = sub(b, r.c);
  let x0 = dot(pa, r.u), y0 = dot(pa, r.n), x1 = dot(pb, r.u), y1 = dot(pb, r.n);
  const X = r.hl + m, Y = r.hw + m;
  // Liang-Barsky clip against the box
  let t0 = 0, t1 = 1;
  const dx = x1 - x0, dy = y1 - y0;
  for (const [p, q] of [[-dx, x0 + X], [dx, X - x0], [-dy, y0 + Y], [dy, Y - y0]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return t0 <= t1;
}
const inRect = (r, p, m) => { const d = sub(p, r.c); return Math.abs(dot(d, r.u)) <= r.hl + m && Math.abs(dot(d, r.n)) <= r.hw + m; };

export function addTerminals(L) {
  L.bridges = [];
  if (L.size > 1) return;
  const G = L.graph;
  const gates = L.stands.filter(s => s.kind === 'gate' && STAND[s.cls]?.bridge);
  if (!gates.length) return;
  for (const s of gates) {
    s._f = [Math.sin(s.hdg), Math.cos(s.hdg)];
    s._face = add(s.stop, mul(s._f, FACE));
  }
  // rows: gates side by side (their stops close together across the way they face, not one behind
  // the other) facing roughly the same way. The published headings wander by tens of degrees along
  // one straight concourse, so the facade follows the line through the stops, not the headings.
  const parent = gates.map((_, i) => i);
  const find = i => parent[i] === i ? i : (parent[i] = find(parent[i]));
  for (let i = 0; i < gates.length; i++) for (let j = i + 1; j < gates.length; j++) {
    const A = gates[i], B = gates[j];
    const fm = add(A._f, B._f), fl = Math.hypot(...fm);
    if (fl < 2 * Math.cos(25 * Math.PI / 180)) continue; // more than 50° apart
    const d = sub(B.stop, A.stop), dl = Math.hypot(...d);
    if (dl > (A.width + B.width) / 2 + 25) continue;
    if (Math.abs(dot(d, fm)) / fl > 0.35 * dl + 6) continue;
    parent[find(i)] = find(j);
  }
  const rows = new Map();
  gates.forEach((s, i) => { const r = find(i); if (!rows.has(r)) rows.set(r, []); rows.get(r).push(s); });

  // what a building must keep clear of
  const runwayRects = L.runways.map(rw => rect(rw.mid, rw.u, rw.L / 2 + 60, rw.w / 2 + 75));
  // taxi routes, less their last metres into a stand: the data often runs a lead-in line on a little
  // past the nose stop, under where the building goes
  const allStops = L.stands.map(s => s.stop);
  const nearStop = p => allStops.some(q => Math.hypot(p[0] - q[0], p[1] - q[1]) < 18);
  const edges = G.edges.map(e => {
    let a = G.nodes[e.a].p, b = G.nodes[e.b].p;
    const d = sub(b, a), l = Math.hypot(...d); if (l < 0.1) return null;
    const k = Math.min(0.49, 18 / l);
    if (nearStop(a)) a = add(a, mul(d, k));
    if (nearStop(b)) b = sub(b, mul(d, k));
    return [a, b];
  }).filter(Boolean);
  // the ground every other stand's largest aircraft covers: from just ahead of its nose back past its tail
  const foot = L.stands.map(s => {
    const f = [Math.sin(s.hdg), Math.cos(s.hdg)], len = Math.min(80, Math.max(s.maxSpan * 1.1, 62)) + 6;
    return { s, r: rect(sub(add(s.stop, mul(f, 2)), mul(f, len / 2)), f, len / 2, s.width / 2) };
  });
  const corners = r => [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([i, j]) => add(add(r.c, mul(r.u, i * r.hl)), mul(r.n, j * r.hw)));
  // the first thing in the way of rectangle r, as points to measure it by; null when clear
  const blocker = (r, own) => {
    for (const rr of runwayRects) if (rectsOverlap(rr, r)) return corners(rr);
    for (const { s, r: fr } of foot) if (!own.has(s.stop) && rectsOverlap(fr, r, 1)) return corners(fr);
    for (const [a, b] of edges) if (segHitsRect(r, a, b, 4)) return [a, b];
    for (const b of L.buildings) if (b.rect && b.kind !== 'terminal' && rectsOverlap(b.rect, r)) return corners(b.rect);
    return null;
  };
  const blocked = (r, own) => !!blocker(r, own);

  const placed = [];
  for (const row of rows.values()) {
    // the facade: along the line through the stops (its principal axis), facing the gates
    let fmean = row.reduce((s, g) => add(s, g._f), [0, 0]); fmean = mul(fmean, 1 / (Math.hypot(...fmean) || 1));
    let f = fmean;
    if (row.length > 1) {
      const m = mul(row.reduce((s, g) => add(s, g.stop), [0, 0]), 1 / row.length);
      let sxx = 0, sxy = 0, syy = 0;
      for (const g of row) { const d = sub(g.stop, m); sxx += d[0] * d[0]; sxy += d[0] * d[1]; syy += d[1] * d[1]; }
      const a = 0.5 * Math.atan2(2 * sxy, sxx - syy), axis = [Math.cos(a), Math.sin(a)];
      f = [-axis[1], axis[0]];
      if (dot(f, fmean) < 0) f = mul(f, -1);
      if (dot(f, fmean) < Math.cos(40 * Math.PI / 180)) f = fmean; // a cluster, not a line
    }
    const u = [-f[1], f[0]];
    let lo = Infinity, hi = -Infinity, fd = 0;
    // the facade beyond the furthest-forward nose, so every aircraft in the row clears it
    fd = -Infinity;
    for (const g of row) {
      const a = dot(g._face, u); lo = Math.min(lo, a - g.width / 2); hi = Math.max(hi, a + g.width / 2);
      // the largest aircraft the gate takes, as its nose, wingtips and tail: a gate turned off the
      // facade line swings a wingtip towards it
      const gl = [-g._f[1], g._f[0]], span = g.maxSpan, len = Math.max(span * 1.05, 30);
      const P = (fw, lat) => add(add(g.stop, mul(g._f, fw)), mul(gl, lat));
      fd = Math.max(fd, dot(g._face, f), ...[P(1, 0), P(-len * 0.45, span / 2), P(-len * 0.45, -span / 2), P(-len, span * 0.2), P(-len, -span * 0.2)].map(q => dot(q, f) + 3));
    }
    // the facade runs a little past the end gates' wingtips... less where that space is needed
    const c0 = add(mul(u, (lo + hi) / 2), mul(f, fd));
    const own = new Set(row.map(g => g.stop));
    const big = row.some(g => g.big);
    // as deep as there is room for; shortened at the ends past whatever is in the way (the gate at
    // the tip of a pier, a taxi lane), keeping to the side with more of the row's gates
    let b = null;
    const base0 = dot(c0, u), mid = (lo + hi) / 2;
    for (const D of big ? [46, 36, 28, 20] : [38, 30, 22, 16]) {
      let a0 = lo - 4, a1 = hi + 4;
      for (let k = 0; k < 12 && a1 - a0 >= 24; k++) {
        const r = rect(add(add(c0, mul(u, (a0 + a1) / 2 - mid)), mul(f, D / 2)), u, (a1 - a0) / 2, D / 2);
        const q = blocker(r, own);
        if (!q) { b = { kind: 'terminal', c: r.c, u, l: a1 - a0, w: D, h: big ? 20 : 15.5, rect: r, apron: 1, gates: row }; break; }
        const pr = q.map(p => dot(p, u)), p0 = Math.min(...pr), p1 = Math.max(...pr);
        // gates on each side of the obstacle
        const left = row.filter(g => dot(g._face, u) < p0).length, right = row.filter(g => dot(g._face, u) > p1).length;
        if (p0 <= a0 && p1 >= a1) break; // across the whole length: shallower
        if (p1 >= a1 || (p0 > a0 && left >= right)) a1 = Math.min(a1, p0 - 1); else a0 = Math.max(a0, p1 + 1);
      }
      if (b) break;
    }
    if (!b) continue;
    L.buildings.push(b); placed.push(b);
    // a jet bridge for each gate along the facade
    for (const st of row) {
      const B = STAND[st.cls].bridge, sf = st._f, sl = [-sf[1], sf[0]];
      const at = (fw, lat) => add(add(st.stop, mul(sf, fw)), mul(sl, lat));
      const faceD = dot(sub(c0, st.stop), f) / Math.max(0.5, dot(sf, f)); // to the facade along the stand's own heading
      if (faceD < 5 || faceD > 24) continue;
      const cabLat = B.half + 2.2, rotLat = cabLat + 5.5;
      const face = at(faceD, rotLat);
      if (Math.abs(dot(sub(face, b.c), u)) > b.l / 2 - 3) continue;
      const br = { stand: st, face, rot: at(faceD - 5, rotLat), cab: at(-B.door, cabLat), sill: B.sill, floor: Math.min(b.h - 3, 5.2), f: sf, l: sl };
      br.leg = add(br.rot, mul(sub(br.cab, br.rot), 0.3));
      st.bridge = br;
      L.bridges.push(br);
    }
  }
  // a bridge that an aircraft parked on a neighbouring stand would reach comes out (long
  // aircraft such as Concorde on tightly packed piers); the stand's own one is dealt with by standPose
  for (const br of L.bridges.slice()) {
    const parts = bridgeParts(br), at = br.stand.stop;
    const near = L.stands.filter(o => o !== br.stand && Math.hypot(o.stop[0] - at[0], o.stop[1] - at[1]) < 140);
    if (near.some(o => AIRCRAFT.some(spec => spec.model && spec.b <= o.maxSpan && poseHits(spec, standPose(o, spec), parts)))) {
      L.bridges.splice(L.bridges.indexOf(br), 1);
      br.stand.bridge = null; br.stand._pose = null;
    }
  }
  for (const st of L.stands) st._pose = null; // poses were worked out against bridges that may have gone
  // a control tower behind the biggest terminal, on the landside
  if (placed.length && !L.buildings.some(b => b.kind === 'tower')) {
    const t = placed.reduce((a, b) => b.l > a.l ? b : a);
    const f = [t.u[1], -t.u[0]]; // away from the apron
    for (const d of [70, 110, 150]) for (const s of [0, -0.35, 0.35]) {
      const c = add(add(t.c, mul(f, t.w / 2 + d)), mul(t.u, s * t.l));
      const r = rect(c, t.u, 14, 14);
      if (!blocked(r, new Set()) && !placed.some(p => rectsOverlap(p.rect, r))) { L.buildings.push({ kind: 'tower', c, u: t.u, l: 14, w: 14, h: L.size === 0 ? 58 : 34, rect: r }); return; }
    }
  }
}

function rectsOverlap(a, b, margin = 0) {
  const corners = r => [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([s, t]) => add(add(r.c, mul(r.u, s * r.hl)), mul(r.n, t * r.hw)));
  const ca = corners(a), cb = corners(b);
  for (const ax of [a.u, a.n, b.u, b.n]) {
    const pa = ca.map(p => dot(p, ax)), pb = cb.map(p => dot(p, ax));
    if (Math.max(...pa) + margin < Math.min(...pb) || Math.max(...pb) + margin < Math.min(...pa)) return false;
  }
  return true;
}
