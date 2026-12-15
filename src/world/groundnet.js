// Real airport ground layouts: parking positions (gate names, headings, airlines) and the taxi
// network, from the FlightGear AI ground networks built out of the X-Plane scenery gateway
// (scripts/build-groundnets.mjs, GPL v2). Turned into the same layout structure the generated
// airports use, so ATC taxi routes, AI traffic, spawning and the stand markings all work on them.
import { addTerminals } from './terminals.js';
import { DEG } from '../sim/math.js';
import { STAND } from './airportLayout.js';

const base = './data/gn/';
let indexP = null;
const cache = new Map(); // ident -> Promise<data | null>

// the idents that have a ground network
export function groundnetIndex() {
  indexP ??= fetch(base + 'index.json').then(r => r.ok ? r.json() : []).then(a => new Set(a)).catch(() => new Set());
  return indexP;
}
export async function loadGroundnet(ident) {
  const idx = await groundnetIndex();
  if (!idx.has(ident)) return null;
  if (!cache.has(ident)) cache.set(ident, fetch(base + ident + '.json').then(r => r.ok ? r.json() : null).catch(() => null));
  return cache.get(ident);
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const len = a => Math.hypot(a[0], a[1]);
const KIND = { g: 'gate', c: 'cargo', a: 'GA', m: 'military' };

function standClass(span) { return span <= 30 ? 'B' : span < 52 ? 'C' : span <= 66 ? 'E' : 'F'; }

// base: the generated layout of the same airport (runways, projection, size class)
export function buildLayoutGN(apt, gn, base) {
  const { P, runways, size } = base;
  const L = { apt, P, runways, prim: base.prim, taxiways: [], aprons: [], pads: [], stands: [], buildings: [], holds: [], graph: { nodes: [], edges: [] }, size, gn: true, side: base.side };
  const G = L.graph;
  const pts = gn.n.map(([x, y]) => [x / 10, y / 10]);

  // which runway (if any) a point is on, and how far along it
  const onRunway = (p, slack) => {
    let best = null;
    for (const r of runways) {
      const d = sub(p, r.mid), along = dot(d, r.u), off = Math.abs(dot(d, r.n));
      if (Math.abs(along) <= r.L / 2 + 40 && off <= r.w / 2 + slack && (!best || off < best.off)) best = { r, off, f: Math.max(0, Math.min(1, (along + r.L / 2) / r.L)) };
    }
    return best;
  };
  const distFrom = (p, r) => Math.abs(dot(sub(p, r.mid), r.n));

  // nodes: parkings first (graph node i is parking i), then the taxi network
  const np = gn.p.length;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (i < np) { G.nodes.push({ id: i, p, stand: true, name: gn.p[i][0] }); continue; }
    const rw = onRunway(p, gn.n[i][2] ? 30 : 4);
    if (rw) {
      // put runway nodes on the centreline
      const r = rw.r, q = [r.a[0] + r.u[0] * rw.f * r.L, r.a[1] + r.u[1] * rw.f * r.L];
      G.nodes.push({ id: i, p: q, runway: true, rw: r.i, f: rw.f });
    } else G.nodes.push({ id: i, p, tw: true });
  }
  // edges
  const adj = Array.from({ length: pts.length }, () => []);
  for (const [a, b, ni, push] of gn.a) {
    const A = G.nodes[a], B = G.nodes[b];
    if (!A || !B) continue;
    const both = A.runway && B.runway && A.rw === B.rw;
    const name = both ? 'RWY' : push || A.stand || B.stand ? 'STAND' : ni >= 0 ? gn.s[ni] : 'APRON';
    const kind = both ? 'runway' : A.runway || B.runway ? 'conn' : 'taxi';
    const e = { a, b, name, kind, d: len(sub(A.p, B.p)), push: !!push };
    G.edges.push(e);
    adj[a].push(e); adj[b].push(e);
  }
  // along each runway: chain its nodes so roll-outs and line-ups can follow the centreline
  for (const r of runways) {
    const on = G.nodes.filter(n => n.runway && n.rw === r.i).sort((x, y) => x.f - y.f);
    for (let i = 0; i < on.length - 1; i++) {
      if (adj[on[i].id].some(e => e.a === on[i + 1].id || e.b === on[i + 1].id)) continue;
      const e = { a: on[i].id, b: on[i + 1].id, name: 'RWY', kind: 'runway', d: (on[i + 1].f - on[i].f) * r.L };
      G.edges.push(e); adj[e.a].push(e); adj[e.b].push(e);
    }
  }

  // holding points: walking off a runway along a taxiway, the first node clear of the runway strip
  const holdD = size === 2 ? 40 : 60;
  const held = new Set();
  let hn = 1;
  for (const n of G.nodes) {
    if (!n.runway) continue;
    const r = runways.find(x => x.i === n.rw);
    for (const e0 of adj[n.id]) {
      if (e0.kind === 'runway') continue;
      let prev = n.id, cur = e0.a === n.id ? e0.b : e0.a, name = e0.name !== 'APRON' && e0.name !== 'STAND' ? e0.name : null;
      for (let step = 0; step < 6 && cur !== undefined; step++) {
        const c = G.nodes[cur];
        if (c.runway || c.stand) { cur = undefined; break; }
        if (distFrom(c.p, r) >= holdD) break;
        const next = adj[cur].filter(e => e.kind !== 'runway').map(e => ({ e, o: e.a === cur ? e.b : e.a })).filter(x => x.o !== prev && !G.nodes[x.o].runway)
          .sort((x, y) => distFrom(G.nodes[y.o].p, r) - distFrom(G.nodes[x.o].p, r))[0];
        if (!next) { cur = undefined; break; }
        name ||= next.e.name !== 'APRON' && next.e.name !== 'STAND' ? next.e.name : null;
        prev = cur; cur = next.o;
      }
      if (cur === undefined || held.has(cur)) continue;
      const h = G.nodes[cur];
      if (distFrom(h.p, r) > 250) continue;
      held.add(cur);
      // name it after its taxiway where the network says, else number the holds
      Object.assign(h, { hold: true, rw: r.i, f: n.f, name: name && /^[A-Z]{1,2}\d{0,2}$/.test(name) ? name : 'H' + hn++ });
      const side = Math.sign(dot(sub(h.p, r.mid), r.n)) || 1;
      L.holds.push({ p: h.p, rw: r.i, f: n.f, name: h.name, dir: [r.n[0] * side, r.n[1] * side] });
    }
  }

  // stands. The parking point is where the nose wheel stops; the nose stop line is a little ahead.
  const stops = gn.p.map(q => [q[1] / 10, q[2] / 10]);
  for (let i = 0; i < np; i++) {
    const [name, , , hdg10, r10, type, airlines, push] = gn.p[i];
    const hdg = hdg10 / 10 * DEG, f = [Math.sin(hdg), Math.cos(hdg)];
    const at = stops[i], stop = [at[0] + f[0] * 3, at[1] + f[1] * 3];
    // the room between neighbouring stands limits the wingspan more than the published radius
    let near = Infinity;
    for (let j = 0; j < np; j++) if (j !== i) near = Math.min(near, len(sub(stops[j], at)));
    // (the published radius is often a generic default: it only says how big a stand could be,
    // up to a narrow-body for the common values; the spacing decides)
    const span = Math.max(12, Math.min(80, near - 3, Math.max(2 * r10 / 10, 36)));
    const cls = standClass(span);
    const pushP = push >= 0 && G.nodes[push] ? G.nodes[push].p : [at[0] - f[0] * 45, at[1] - f[1] * 45];
    const st = { p: [stop[0] - f[0] * STAND[cls].ref, stop[1] - f[1] * STAND[cls].ref], stop, hdg, name, lead: pushP, pushNode: push >= 0 && G.nodes[push] ? push : null, node: i, cls, maxSpan: span, width: Math.min(span + 6, near), big: cls === 'E' || cls === 'F', kind: KIND[type] || 'gate', airlines: airlines ? airlines.split(',') : [] };
    L.stands.push(st);
    G.nodes[i].p = st.p;
    L.pads.push({ c: at, r: Math.max(span / 2 + 6, 20) });
  }
  // a stand with no route of its own: link it to the nearest taxi node
  for (const st of L.stands) {
    if (adj[st.node].length) continue;
    let best = null, bd = 250;
    for (const n of G.nodes) if (n.tw && !n.hold) { const d = len(sub(n.p, st.lead)); if (d < bd) { bd = d; best = n; } }
    if (best) { const e = { a: st.node, b: best.id, name: 'STAND', kind: 'taxi', d: bd + len(sub(st.lead, st.p)) }; G.edges.push(e); adj[st.node].push(e); adj[best.id].push(e); }
  }
  for (const e of G.edges) e.d = len(sub(G.nodes[e.a].p, G.nodes[e.b].p)) || e.d;

  // taxiway lines for drawing and for the paved-surface test: chains of edges through simple nodes
  const twW = size === 0 ? 23 : size === 1 ? 18 : 10;
  const used = new Set(), taxiEdges = G.edges.filter(e => e.kind !== 'runway' && !e.push && e.name !== 'STAND');
  const tadj = new Map();
  for (const e of taxiEdges) for (const v of [e.a, e.b]) { if (!tadj.has(v)) tadj.set(v, []); tadj.get(v).push(e); }
  const other = (e, v) => (e.a === v ? e.b : e.a);
  const walk = (start, e) => {
    const line = [G.nodes[start].p];
    let v = start;
    while (e && !used.has(e)) {
      used.add(e); v = other(e, v); line.push(G.nodes[v].p);
      const nx = tadj.get(v) || [];
      e = nx.length === 2 ? nx.find(x => !used.has(x)) : null;
    }
    return line;
  };
  for (const [v, es] of tadj) if (es.length !== 2) for (const e of es) if (!used.has(e)) L.taxiways.push({ pts: walk(v, e), name: e.name, w: twW, gn: true });
  for (const e of taxiEdges) if (!used.has(e)) L.taxiways.push({ pts: walk(e.a, e), name: e.name, w: twW, gn: true });
  addTerminals(L);
  return L;
}
