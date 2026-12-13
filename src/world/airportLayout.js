// Procedural airport layout generated from real runway geometry.
// Produces taxiways (with a routing graph), aprons, stands, buildings, holding points and lights,
// all in local metres (x = east, y = north) around the airport reference point.
import { DEG, FT, R_EARTH, rng, wrapPi } from '../sim/math.js';

const v2 = (x, y) => [x, y];
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const mul = (a, s) => [a[0] * s, a[1] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const len = a => Math.hypot(a[0], a[1]);
const clampA = (v, h) => Math.max(-h, Math.min(h, v));

export function makeProjection(lat0, lon0) {
  const k = R_EARTH, c = Math.cos(lat0);
  return {
    lat0, lon0,
    toLocal: (lat, lon) => [wrapPi(lon - lon0) * k * c, (lat - lat0) * k],
    toGeo: (x, y) => [lat0 + y / k, lon0 + x / (k * c)],
  };
}

// oriented rectangle helpers: { c, u (unit along), hl (half length), hw (half width) }
const rect = (c, u, hl, hw) => ({ c, u, n: [-u[1], u[0]], hl, hw });
function inRect(r, p, margin = 0) {
  const d = sub(p, r.c);
  return Math.abs(dot(d, r.u)) <= r.hl + margin && Math.abs(dot(d, r.n)) <= r.hw + margin;
}
function rectsOverlap(a, b, margin = 0) {
  // separating axis test
  const corners = r => [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([s, t]) => add(add(r.c, mul(r.u, s * r.hl)), mul(r.n, t * r.hw)));
  const ca = corners(a), cb = corners(b);
  for (const ax of [a.u, a.n, b.u, b.n]) {
    const pa = ca.map(p => dot(p, ax)), pb = cb.map(p => dot(p, ax));
    if (Math.max(...pa) + margin < Math.min(...pb) || Math.max(...pb) + margin < Math.min(...pa)) return false;
  }
  return true;
}
export const rectCorners = r => [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([s, t]) => add(add(r.c, mul(r.u, s * r.hl)), mul(r.n, t * r.hw)));

// Stand sizes: wingspan limit, stand width, and how far behind the nose a typical aircraft's
// reference point is (used for the taxi graph node; parking itself goes by the real nose).
// The jet bridge cab waits beside the forward door: door distance aft of the nose, fuselage
// half width of the largest aircraft the stand takes, and the door sill height.
export const STAND = {
  B: { span: 30, width: 34, ref: 9, bridge: null },
  C: { span: 36, width: 44, ref: 17, bridge: { door: 5.5, half: 2.0, sill: 3.3 } },
  E: { span: 65, width: 72, ref: 31, bridge: { door: 8, half: 3.3, sill: 4.9 } },
  F: { span: 80, width: 86, ref: 33, bridge: { door: 9.5, half: 3.6, sill: 5.1 } },
};
// Space an aircraft takes up: (x forward, y right) in body metres -> [bottom, top] height
// above the ground, or null where it has nothing. Fuselage, and the wing at its real height.
export function bodyOccupancy(spec) {
  const f = spec.model.fus, W = spec.model.wing;
  const gz = Math.max(...spec.gear.legs.map(l => l.z)) + (spec.gear.wheelR || 0.4);
  const semi = spec.b / 2, tsw = Math.tan((W.sweep || 0) * DEG), dih = Math.tan((W.dihedral || 0) * DEG);
  return (x, y) => {
    const ay = Math.abs(y);
    if (x <= f.nose + 0.3 && x >= f.tail - 0.3 && ay <= f.dia / 2 + 0.3) return [0, 99];
    if (ay <= semi + 0.5) {
      const le = W.x - tsw * ay, c = W.root + (W.tip - W.root) * Math.min(1, ay / semi);
      if (x <= le + 0.8 && x >= le - c - 0.8) {
        const z = gz - W.z + dih * ay;
        return [z - 1.0, z + 0.8 + (W.winglet && ay > semi - 3 ? 2.6 : 0)];
      }
    }
    return null;
  };
}
// a jet bridge as boxes: { c, u, hl, hw, z: [bottom, top] }
export function bridgeParts(b) {
  const seg = (a, c, w) => { const d = sub(c, a), L = len(d); return rect(mul(add(a, c), 0.5), mul(d, 1 / L), L / 2, w / 2); };
  const fixed = seg(b.face, b.rot, 3.2), tele = seg(b.rot, b.cab, 3.2), cab = rect(b.cab, b.f, 1.9, 1.7);
  fixed.z = [b.floor - 0.5, b.floor + 3.2]; tele.z = [Math.min(b.floor, b.sill) - 0.6, Math.max(b.floor, b.sill) + 3.2]; cab.z = [b.sill - 0.7, b.sill + 3];
  const rot = rect(b.rot, b.f, 2.4, 2.4), leg = rect(b.leg, b.f, 1.5, 2.2);
  rot.z = [0, b.floor + 3.4]; leg.z = [0, b.floor];
  return [fixed, tele, cab, rot, leg];
}
// does an aircraft at pose {p, hdg} touch any of the boxes?
export function poseHits(spec, pose, boxes, occ = bodyOccupancy(spec)) {
  const f = [Math.sin(pose.hdg), Math.cos(pose.hdg)], r = [f[1], -f[0]];
  const reach = Math.max(spec.L, spec.b) * 0.75 + 2;
  for (const b of boxes) {
    // nearest point of the box to the aircraft: skip boxes out of reach
    const d0 = sub(pose.p, b.c), cu = clampA(dot(d0, b.u), b.hl), cn = clampA(dot(d0, b.n), b.hw);
    if (len(sub(d0, add(mul(b.u, cu), mul(b.n, cn)))) > reach) continue;
    // sample only the part of the box within reach, every 0.5 m
    const u0 = Math.max(-b.hl, dot(d0, b.u) - reach), u1 = Math.min(b.hl, dot(d0, b.u) + reach);
    const n0 = Math.max(-b.hw, dot(d0, b.n) - reach), n1 = Math.min(b.hw, dot(d0, b.n) + reach);
    const nu = Math.max(2, Math.ceil((u1 - u0) / 0.5)), nn = Math.max(2, Math.ceil((n1 - n0) / 0.5));
    for (let i = 0; i <= nu; i++) for (let j = 0; j <= nn; j++) {
      const q = add(b.c, add(mul(b.u, u0 + (u1 - u0) * i / nu), mul(b.n, n0 + (n1 - n0) * j / nn)));
      const d = sub(q, pose.p), z = occ(dot(d, f), dot(d, r));
      if (z && z[0] < b.z[1] && b.z[0] < z[1]) return true;
    }
  }
  return false;
}
// where an aircraft stops on a stand: its nose on the stop line, or further back if its wing
// would reach the jet bridge (high-wing props, small jets)
export function standPose(st, spec) {
  st._pose ??= new Map();
  const key = spec?.id ?? '';
  if (st._pose.has(key)) return st._pose.get(key);
  const nose = spec?.model?.fus?.nose ?? STAND[st.cls || 'C'].ref;
  const d = [Math.sin(st.hdg), Math.cos(st.hdg)];
  const stop = st.stop || st.p;
  let pose = { p: [stop[0] - d[0] * nose, stop[1] - d[1] * nose], hdg: st.hdg, setback: 0 };
  if (st.bridge && spec?.model) {
    const parts = bridgeParts(st.bridge), occ = bodyOccupancy(spec);
    for (let back = 0; back <= 40; back += 0.5) {
      const p = { p: [stop[0] - d[0] * (nose + back), stop[1] - d[1] * (nose + back)], hdg: st.hdg, setback: back };
      if (!poseHits(spec, p, parts, occ)) { pose = p; break; }
    }
  }
  st._pose.set(key, pose);
  return pose;
}
export const standFits = (st, spec) => spec.b <= (st.maxSpan ?? 36) + 0.01;
// the stand to use for an aircraft: the chosen one if it fits, else the nearest one that does,
// else the widest one on the airport
export function fitStand(L, spec, want = 0) {
  const S = L.stands; if (!S.length) return null;
  const w = S[Math.max(0, Math.min(S.length - 1, want | 0))];
  if (standFits(w, spec)) return w;
  const ok = S.filter(s => standFits(s, spec));
  const far = s => len(sub(s.stop || s.p, w.stop || w.p));
  if (ok.length) return ok.sort((a, b) => far(a) - far(b))[0];
  return S.slice().sort((a, b) => b.maxSpan - a.maxSpan || far(a) - far(b))[0];
}
// stands whose space a parked aircraft of this span would overlap
export function standsOverlapping(L, st, span) {
  const at = st.stop || st.p;
  return L.stands.filter(o => o !== st && len(sub(o.stop || o.p, at)) < span / 2 + o.width / 2 - 1);
}

export function buildLayout(apt) {
  const P = makeProjection(apt.lat, apt.lon);
  const R = rng(apt.ident);
  const size = apt.type; // 0 large, 1 medium, 2 small
  const runways = apt.runways.map((rw, i) => {
    const a = P.toLocal(rw[1] * DEG, rw[2] * DEG), b = P.toLocal(rw[4] * DEG, rw[5] * DEG);
    const L = len(sub(b, a));
    const u = mul(sub(b, a), 1 / (L || 1));
    const w = Math.max(15, Math.min(80, (rw[7] || (size === 2 ? 75 : 148)) * FT));
    return {
      i, idents: [rw[0], rw[3]], a, b, u, n: [-u[1], u[0]], L, w, mid: mul(add(a, b), 0.5), surface: rw[8], lighted: rw[9] || size < 2,
      disp: [rw[10] * FT, rw[11] * FT], rect: rect(mul(add(a, b), 0.5), u, L / 2, w / 2),
      hdg: Math.atan2(u[0], u[1]),
    };
  }).filter(r => r.L > 200);
  const hard = runways.filter(r => r.surface <= 1);
  const prim = (hard.length ? hard : runways).slice().sort((x, y) => y.L - x.L)[0];
  const strips = runways.map(r => rect(r.mid, r.u, r.L / 2 + 60, r.w / 2 + 75));
  const blocked = (rc, except = -1) => strips.some((s, i) => i !== except && rectsOverlap(s, rc));

  const L = { apt, P, runways, prim, taxiways: [], aprons: [], stands: [], buildings: [], holds: [], graph: { nodes: [], edges: [] }, size };
  if (!prim) return L;

  // --- choose the apron side: prefer the side the airport reference point is on
  const taxiOff = size === 0 ? 185 : size === 1 ? 150 : 85;
  const apronDepth = size === 0 ? 240 : size === 1 ? 150 : 70;
  const refSide = Math.sign(dot(sub([0, 0], prim.mid), prim.n)) || 1;
  let best = null;
  for (const s of [refSide, -refSide]) {
    for (const t of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]) for (const frac of [0.55, 0.4, 0.28, 0.18]) {
      const along = Math.max(120, Math.min(prim.L * frac, size === 0 ? 1500 : size === 1 ? 700 : 250));
      const c = add(add(prim.a, mul(prim.u, prim.L * t)), mul(prim.n, s * (taxiOff + 45 + apronDepth / 2)));
      const r = rect(c, prim.u, along / 2, apronDepth / 2);
      const bld = rect(add(c, mul(prim.n, s * (apronDepth / 2 + 45))), prim.u, along / 2, 35);
      if (!blocked(r, prim.i) && !blocked(bld, prim.i)) { best = { s, t, r, along }; break; }
    }
    if (best) break;
  }
  if (!best) { const s = refSide; const along = 150; const c = add(add(prim.a, mul(prim.u, prim.L * 0.5)), mul(prim.n, s * (taxiOff + 45 + apronDepth / 2))); best = { s, t: 0.5, r: rect(c, prim.u, along / 2, apronDepth / 2), along }; }
  const S = best.s;
  L.side = S;

  // --- routing graph helpers
  const G = L.graph;
  const node = (p, tag = {}) => { G.nodes.push({ id: G.nodes.length, p, ...tag }); return G.nodes.length - 1; };
  const edge = (a, b, name, kind = 'taxi') => { const d = len(sub(G.nodes[a].p, G.nodes[b].p)); G.edges.push({ a, b, name, kind, d }); };
  const twWidth = size === 0 ? 23 : size === 1 ? 18 : 10;
  const addTaxi = (pts, name, w = twWidth) => { L.taxiways.push({ pts, name, w }); };

  // --- primary parallel taxiway with connectors
  const pOff = mul(prim.n, S * taxiOff);
  const tA = add(prim.a, pOff), tB = add(prim.b, pOff);
  addTaxi([tA, tB], 'A');
  const fracs = size === 2 ? [0, 1] : size === 1 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1];
  const along = [];
  let cn = 1;
  for (const f of fracs) {
    const onRw = add(prim.a, mul(prim.u, prim.L * f));
    const onTw = add(onRw, pOff);
    const name = 'A' + cn++;
    addTaxi([onRw, onTw], name);
    // holding point 75-90 m from centreline
    const holdD = size === 2 ? 45 : 85;
    const hp = add(onRw, mul(prim.n, S * holdD));
    const nRw = node(onRw, { rw: prim.i, f, runway: true }), nHp = node(hp, { hold: true, rw: prim.i, f, name }), nTw = node(onTw, { tw: 'A', f });
    edge(nRw, nHp, name, 'conn'); edge(nHp, nTw, name, 'conn');
    along.push({ f, nTw, nHp, nRw });
    L.holds.push({ p: hp, rw: prim.i, f, name, dir: prim.n.map(x => x * S) });
  }
  // high-speed exits on large airports
  if (size === 0 && prim.L > 2500) {
    for (const [f, dir] of [[0.62, 1], [0.38, -1]]) {
      const onRw = add(prim.a, mul(prim.u, prim.L * f));
      const onTw = add(add(prim.a, mul(prim.u, prim.L * f + dir * taxiOff * 1.6)), pOff);
      addTaxi([onRw, add(onRw, add(mul(prim.u, dir * taxiOff * 0.8), mul(prim.n, S * taxiOff * 0.45))), onTw], 'A' + cn++);
      const nRw = node(onRw, { rw: prim.i, f, runway: true, rapid: dir }), nTw = node(onTw, { tw: 'A', f: f + dir * taxiOff * 1.6 / prim.L });
      edge(nRw, nTw, 'A' + (cn - 1), 'conn');
      along.push({ f: f + dir * taxiOff * 1.6 / prim.L, nTw });
    }
  }
  along.sort((x, y) => x.f - y.f);
  for (let i = 0; i < along.length - 1; i++) edge(along[i].nTw, along[i + 1].nTw, 'A');
  // runway centreline as graph edges (for landing roll-out & line-up)
  const rwNodes = G.nodes.filter(n => n.runway && n.rw === prim.i).sort((x, y) => x.f - y.f);
  for (let i = 0; i < rwNodes.length - 1; i++) edge(rwNodes[i].id, rwNodes[i + 1].id, 'RWY', 'runway');

  // --- apron, taxilane, stands
  const ap = best.r;
  L.aprons.push({ rect: ap, kind: 'apron' });
  const apNear = add(ap.c, mul(prim.n, -S * ap.hw)); // edge facing taxiway
  const laneC = add(ap.c, mul(prim.n, -S * ap.hw * 0.45));
  const laneA = add(laneC, mul(prim.u, -ap.hl + 20)), laneB = add(laneC, mul(prim.u, ap.hl - 20));
  addTaxi([laneA, laneB], 'APRON', twWidth * 0.8);
  // link apron lane to parallel taxiway at both ends + middle
  const laneNodes = [];
  const fOf = p => dot(sub(p, prim.a), prim.u) / prim.L;
  for (const t of [0, 0.5, 1]) {
    const lp = add(laneA, mul(sub(laneB, laneA), t));
    const tp = add(add(prim.a, mul(prim.u, prim.L * fOf(lp))), pOff);
    addTaxi([lp, tp], 'APRON');
    const nl = node(lp, { lane: true, t }), nt = node(tp, { tw: 'A', f: fOf(lp) });
    laneNodes.push(nl);
    edge(nl, nt, 'APRON');
    // connect nt into the A chain
    along.push({ f: fOf(lp), nTw: nt });
  }
  along.sort((x, y) => x.f - y.f);
  G.edges = G.edges.filter(e => e.name !== 'A');
  for (let i = 0; i < along.length - 1; i++) edge(along[i].nTw, along[i + 1].nTw, 'A');
  edge(laneNodes[0], laneNodes[1], 'APRON'); edge(laneNodes[1], laneNodes[2], 'APRON');

  // Stands sized by wingspan (ICAO code letters). The nose stop line sits 9 m short of the
  // terminal face, so any aircraft parked by its nose clears the building and the jet bridge.
  const farEdge = add(ap.c, mul(prim.n, S * ap.hw));
  const toTerm = mul(prim.n, S);
  const hdgTerm = Math.atan2(toTerm[0], toTerm[1]); // nose toward the terminal
  const pattern = size === 0 ? 'ECCFCCECCCEC' : size === 1 ? 'CCECCC' : 'B';
  const stopBack = size === 2 ? 6 : 1; // nose stop line, metres back from the apron's far edge
  let cur = -ap.hl + 15, k = 0;
  for (;;) {
    const cls = pattern[k % pattern.length];
    const w = STAND[cls].width;
    if (cur + w > ap.hl - 15) break;
    const off = cur + w / 2;
    cur += w;
    const stop = add(add(farEdge, mul(prim.u, off)), mul(toTerm, -stopBack));
    const sp = add(stop, mul(toTerm, -STAND[cls].ref));
    const lp = add(laneA, mul(prim.u, off + ap.hl - 20));
    const name = (size === 2 ? 'P' : (best.t < 0.5 ? 'A' : 'B')) + (k + 1);
    const ns = node(sp, { stand: true, name }), nl = node(lp, { lane: true });
    edge(ns, nl, 'STAND');
    L.stands.push({ p: sp, stop, hdg: hdgTerm, name, lead: lp, node: ns, cls, maxSpan: STAND[cls].span, width: w, off, big: cls === 'E' || cls === 'F' });
    k++;
  }
  // chain lane nodes in order along the lane
  const lane = G.nodes.filter(n => n.lane).sort((x, y) => dot(x.p, prim.u) - dot(y.p, prim.u));
  G.edges = G.edges.filter(e => e.name !== 'APRON' || G.nodes[e.a].lane !== true || G.nodes[e.b].lane !== true);
  for (let i = 0; i < lane.length - 1; i++) edge(lane[i].id, lane[i + 1].id, 'APRON');

  // --- secondary runways: own parallel taxiway, linked to the main network
  let letter = 1;
  for (const r of runways) {
    if (r === prim || r.surface > 1 && size < 2) { if (r !== prim) { /* grass strips: no taxiways */ } continue; }
    const name = 'ABCDEFGHJKLMNP'[letter++] || 'Z';
    const toApron = Math.sign(dot(sub(ap.c, r.mid), r.n)) || 1;
    const off = mul(r.n, toApron * Math.min(taxiOff, 160));
    const a = add(r.a, off), b = add(r.b, off);
    const tr = rect(add(r.mid, off), r.u, r.L / 2, twWidth);
    if (blocked(tr, r.i)) { /* still draw: taxiways may cross runways */ }
    addTaxi([a, b], name);
    const nodesR = [];
    for (const f of [0, 0.5, 1]) {
      const onRw = add(r.a, mul(r.u, r.L * f)), onTw = add(onRw, off);
      const hp = add(onRw, mul(r.n, toApron * (size === 2 ? 45 : 85)));
      addTaxi([onRw, onTw], name + (f === 0 ? 1 : f === 1 ? 3 : 2));
      const nRw = node(onRw, { rw: r.i, f, runway: true }), nHp = node(hp, { hold: true, rw: r.i, f, name: name + (f === 0 ? 1 : f === 1 ? 3 : 2) }), nTw = node(onTw, { tw: name, f });
      edge(nRw, nHp, name, 'conn'); edge(nHp, nTw, name, 'conn');
      L.holds.push({ p: hp, rw: r.i, f, name: name + (f === 0 ? 1 : f === 1 ? 3 : 2), dir: mul(r.n, toApron) });
      nodesR.push({ nTw, nRw });
    }
    edge(nodesR[0].nTw, nodesR[1].nTw, name); edge(nodesR[1].nTw, nodesR[2].nTw, name);
    edge(nodesR[0].nRw, nodesR[1].nRw, 'RWY', 'runway'); edge(nodesR[1].nRw, nodesR[2].nRw, 'RWY', 'runway');
    // link to the closest main-network taxiway node
    const mains = G.nodes.filter(n => n.tw === 'A' || n.lane);
    for (const nr of [nodesR[0], nodesR[2]]) {
      let bn = null, bd = Infinity;
      for (const m of mains) { const d = len(sub(m.p, G.nodes[nr.nTw].p)); if (d < bd) { bd = d; bn = m; } }
      if (bn && bd < 1200) { addTaxi([G.nodes[nr.nTw].p, bn.p], name); edge(nr.nTw, bn.id, name); }
    }
  }

  // --- buildings
  const termDepth = size === 0 ? 55 : size === 1 ? 35 : 14;
  const termC = add(farEdge, mul(prim.n, S * (termDepth / 2 + 8)));
  const termLen = ap.hl * 2 * (size === 2 ? 0.35 : 0.85);
  const tryB = (b) => { const r = rect(b.c, b.u, b.l / 2, b.w / 2); if (!blocked(r)) L.buildings.push({ ...b, rect: r }); };
  tryB({ kind: 'terminal', c: termC, u: prim.u, l: termLen, w: termDepth, h: size === 0 ? 22 : size === 1 ? 14 : 6 });
  if (size < 2) {
    // concourse piers on big airports
    if (size === 0 && termLen > 600) for (const t of [-0.3, 0.3]) tryB({ kind: 'terminal', c: add(add(termC, mul(prim.u, termLen * t)), mul(prim.n, S * (termDepth + 25))), u: prim.n, l: 60, w: 40, h: 16 });
    const towerP = add(add(termC, mul(prim.u, termLen / 2 + 70)), mul(prim.n, S * 30));
    tryB({ kind: 'tower', c: towerP, u: prim.u, l: 14, w: 14, h: size === 0 ? 62 : 34 });
    // parking garage + car park
    tryB({ kind: 'garage', c: add(termC, mul(prim.n, S * (termDepth / 2 + 70))), u: prim.u, l: termLen * 0.5, w: 70, h: 14 });
  }
  // hangars beyond the apron ends
  for (const [t, k] of [[1, 0], [1, 1], [-1, 0]]) {
    const hl = size === 0 ? 90 : size === 1 ? 60 : 25;
    const c = add(add(ap.c, mul(prim.u, t * (ap.hl + 30 + hl / 2 + k * (hl + 25)))), mul(prim.n, S * (ap.hw * 0.4)));
    tryB({ kind: 'hangar', c, u: prim.u, l: hl, w: hl * 0.8, h: size === 0 ? 24 : size === 1 ? 15 : 7 });
    // hangar apron
    const ar = rect(add(c, mul(prim.n, -S * (hl * 0.4 + 25))), prim.u, hl / 2 + 10, 25);
    if (!blocked(ar)) L.aprons.push({ rect: ar, kind: 'apron' });
  }
  // jet bridges: fixed tunnel from the terminal to a rotunda, then a telescopic tunnel to the
  // cab waiting beside the forward left door (clear of the widest fuselage the stand takes)
  L.bridges = [];
  const term = L.buildings.find(b => b.kind === 'terminal' && b.c === termC);
  if (term && size < 2) for (const st of L.stands) {
    const B = STAND[st.cls].bridge; if (!B) continue;
    const f = [Math.sin(st.hdg), Math.cos(st.hdg)], l = [-f[1], f[0]];
    const at = (fw, lat) => add(add(st.stop, mul(f, fw)), mul(l, lat));
    const cabLat = B.half + 2.2, rotLat = cabLat + 5.5, faceD = stopBack + 8;
    // only where the terminal facade is behind the stand: stands beyond its ends are remote stands
    const along = dot(sub(at(faceD, rotLat), term.c), term.u);
    if (Math.abs(along) > term.l / 2 - 4) continue;
    const br = { stand: st, face: at(faceD, rotLat), rot: at(faceD - 5, rotLat), cab: at(-B.door, cabLat), sill: B.sill, floor: Math.min(term.h - 3, 5.2), f, l };
    br.leg = add(br.rot, mul(sub(br.cab, br.rot), 0.3));
    st.bridge = br;
    L.bridges.push(br);
  }
  if (size < 2) for (let k = 0; k < 3; k++) tryB({ kind: 'tank', c: add(add(ap.c, mul(prim.u, -(ap.hl + 120 + k * 28))), mul(prim.n, S * (ap.hw + 60))), u: prim.u, l: 20, w: 20, h: 14 });
  return L;
}

// --- graph search (Dijkstra) returning node ids and the taxiway names traversed
export function findPath(G, from, to, avoidRunways = true) {
  // Dijkstra with a binary heap (real ground networks have thousands of nodes)
  const n = G.nodes.length, dist = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1), via = new Array(n), done = new Uint8Array(n);
  const adj = Array.from({ length: n }, () => []);
  for (const e of G.edges) { if (avoidRunways && e.kind === 'runway') continue; adj[e.a].push([e.b, e]); adj[e.b].push([e.a, e]); }
  const heap = [];
  const push = (d, v) => { heap.push([d, v]); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  dist[from] = 0; push(0, from);
  while (heap.length) {
    const [d, u] = pop();
    if (done[u]) continue;
    done[u] = 1;
    if (u === to) break;
    for (const [v, e] of adj[u]) { const nd = d + e.d * (e.kind === 'runway' ? 3 : 1); if (nd < dist[v]) { dist[v] = nd; prev[v] = u; via[v] = e; push(nd, v); } }
  }
  if (dist[to] === Infinity) return null;
  const ids = []; for (let v = to; v >= 0; v = prev[v]) ids.unshift(v);
  const names = [];
  for (let i = 1; i < ids.length; i++) {
    const e = via[ids[i]];
    if (e && e.name !== 'STAND' && e.name !== 'APRON' && e.name !== 'RWY' && names[names.length - 1] !== e.name) names.push(e.name);
  }
  return { ids, names, d: dist[to] };
}
export { inRect, rect };
