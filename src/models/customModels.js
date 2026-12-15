// User-supplied .glb aircraft models. They are kept in IndexedDB and replace the built-in
// procedural model for one aircraft type. The model is scaled to the real length and its
// wheels are placed on the ground using its bounding box.
const DB = 'flightsim-models', STORE = 'models';
let index = {}; // id -> { name, rot, box }
const cache = new Map();
let base = './models/';
export const setModelsBase = b => { base = b; };

function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const db = await idb();
  return new Promise((res, rej) => { const t = db.transaction(STORE, mode); const st = t.objectStore(STORE); const r = fn(st); t.oncomplete = () => res(r?.result); t.onerror = () => rej(t.error); });
}

export async function initCustomModels() {
  try { index = JSON.parse(localStorage.getItem('flightsim.models') || '{}'); } catch { index = {}; }
  // also pick up models shipped with the site: public/models/<id>.glb listed in models/index.json
  try {
    const r = await fetch(base + 'index.json');
    if (r.ok) shipped = await r.json();
  } catch {}
  for (const [id, v] of Object.entries(shipped)) if (!index[id] && !off().includes(id)) index[id] = { ...v, shipped: true };
}
let shipped = {};
// shipped models the player switched off (back to the built-in model)
const off = () => { try { return JSON.parse(localStorage.getItem('flightsim.models.off') || '[]'); } catch { return []; } };
const setOff = l => localStorage.setItem('flightsim.models.off', JSON.stringify([...new Set(l)]));
export const customModelInfo = id => index[id] || null;
export const shippedModelInfo = id => shipped[id] || null;
export function useShippedModel(id) {
  if (!shipped[id]) return;
  setOff(off().filter(x => x !== id));
  index[id] = { ...shipped[id], shipped: true }; cache.delete(id); saveIndex();
}
function saveIndex() { const own = Object.fromEntries(Object.entries(index).filter(([, v]) => !v.shipped)); localStorage.setItem('flightsim.models', JSON.stringify(own)); }

export async function importCustomModel(id, file, meta) {
  if (file) {
    const buf = new Uint8Array(await file.arrayBuffer());
    const box = glbBounds(buf); // throws on a bad file
    await tx('readwrite', st => st.put(buf, id));
    index[id] = { name: file.name, rot: 90, box };
    cache.delete(id);
  } else if (meta) index[id] = meta;
  saveIndex();
}
export async function removeCustomModel(id) {
  if (!index[id]?.shipped) await tx('readwrite', st => st.delete(id));
  else setOff([...off(), id]);
  delete index[id]; cache.delete(id); saveIndex();
}
export async function loadCustomModel(id) {
  const info = index[id];
  if (!info) return null;
  if (!cache.has(id)) cache.set(id, (async () => {
    let bytes;
    if (info.shipped) bytes = new Uint8Array(await (await fetch(`${base}${id}.glb`)).arrayBuffer());
    else bytes = await tx('readonly', st => st.get(id));
    if (!bytes) return null;
    info.box ??= glbBounds(bytes);
    return bytes;
  })());
  const bytes = await cache.get(id);
  return bytes ? { bytes, info } : null;
}

// The far-view copy of a shipped FlightGear model (scripts/fg/lod.mjs): frozen in its parked pose, a few
// merged parts instead of a hundred animated ones. null where there is none.
const lodCache = new Map();
export function loadLodModel(id) {
  const info = index[id];
  if (!info?.shipped || !info.fg) return Promise.resolve(null);
  if (!lodCache.has(id)) lodCache.set(id, fetch(`${base}lod/${id}.glb`).then(async r => {
    if (!r.ok) return null;
    const b = new Uint8Array(await r.arrayBuffer());
    return b[0] === 0x67 && b[1] === 0x6c && b[2] === 0x54 && b[3] === 0x46 ? b : null; // 'glTF'
  }).catch(() => null));
  return lodCache.get(id);
}

// Local transform (column-major 4x4) placing the model in the aircraft frame (x fwd, y left, z up)
// after Cesium's Y-up to Z-up correction, which maps glTF (x, y, z) to (x, -z, y).
export function customTransform(info, spec) {
  const b = info.box; // glTF min/max
  // corners in the Z-up frame
  const lo = [b.min[0], -b.max[2], b.min[1]], hi = [b.max[0], -b.min[2], b.max[1]];
  const r = (info.rot ?? 90) * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  // extent along the aircraft's forward axis after rotation
  const ex = hi[0] - lo[0], ey = hi[1] - lo[1];
  const fwdLen = Math.abs(c) > 0.5 ? ex : ey;
  const k = spec.L / Math.max(fwdLen, 1e-6);
  const cx = (lo[0] + hi[0]) / 2, cy = (lo[1] + hi[1]) / 2;
  const legs = spec.gear.legs.filter(l => !l.aux);
  const wheelZ = Math.max(...legs.map(l => l.z)); // body frame (down)
  const tz = -wheelZ - lo[2] * k;
  // M = T * R * S * T(-centre)
  const m = [c * k, s * k, 0, 0, -s * k, c * k, 0, 0, 0, 0, k, 0, 0, 0, 0, 1];
  const tx = -(c * cx - s * cy) * k, ty = -(s * cx + c * cy) * k;
  m[12] = tx; m[13] = ty; m[14] = tz;
  return m;
}

// bounding box of all mesh positions in glTF scene space (node transforms applied)
export function glbBounds(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a binary glTF (.glb) file');
  const jsonLen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(buf.subarray(20, 20 + jsonLen)));
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const mul = (a, b) => { const o = new Array(16).fill(0); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) o[j * 4 + i] += a[k * 4 + i] * b[j * 4 + k]; return o; };
  const trs = n => {
    if (n.matrix) return n.matrix;
    const [x, y, z, w] = n.rotation || [0, 0, 0, 1], [sx, sy, sz] = n.scale || [1, 1, 1], t = n.translation || [0, 0, 0];
    return [(1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
      2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
      2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0, t[0], t[1], t[2], 1];
  };
  const visit = (ni, parent) => {
    const n = json.nodes[ni], M = mul(parent, trs(n));
    if (n.mesh !== undefined) for (const p of json.meshes[n.mesh].primitives) {
      const acc = json.accessors[p.attributes.POSITION];
      if (!acc?.min || !acc?.max) continue;
      for (let c = 0; c < 8; c++) {
        const v = [c & 1 ? acc.max[0] : acc.min[0], c & 2 ? acc.max[1] : acc.min[1], c & 4 ? acc.max[2] : acc.min[2]];
        for (let i = 0; i < 3; i++) { const w = M[i] * v[0] + M[4 + i] * v[1] + M[8 + i] * v[2] + M[12 + i]; min[i] = Math.min(min[i], w); max[i] = Math.max(max[i], w); }
      }
    }
    for (const ch of n.children || []) visit(ch, M);
  };
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const scene = json.scenes?.[json.scene ?? 0];
  for (const ni of scene?.nodes || json.nodes.map((_, i) => i)) visit(ni, I);
  if (!isFinite(min[0])) throw new Error('the file has no meshes');
  return { min, max };
}
