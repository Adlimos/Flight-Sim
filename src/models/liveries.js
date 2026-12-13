// Liveries for the shipped FlightGear models. A livery replaces some of a model's textures
// (by image index); public/models/liveries.json lists them (built by scripts/fg/liveries.mjs).
// The swap rewrites the .glb's binary chunk before Cesium reads it, so each livery is a few
// small JPEGs rather than another copy of the model.

// radio callsigns of the airlines whose liveries the shipped models have (scripts/fg/liveries.mjs)
export const TELEPHONY = {
  AAL: 'American', ASA: 'Alaska', AUA: 'Austrian', AWE: 'Cactus', BAW: 'Speedbird', CAL: 'Dynasty', COA: 'Continental',
  DAL: 'Delta', DLH: 'Lufthansa', EXS: 'Channex', GIA: 'Indonesia', KAL: 'Korean Air', KLM: 'KLM', NKS: 'Spirit Wings',
  QFA: 'Qantas', QTR: 'Qatari', RYR: 'Ryanair', SAS: 'Scandinavian', SIA: 'Singapore', SKY: 'Skymark', SWR: 'Swiss',
  THY: 'Turkish', TUI: 'TUI Jet', UAL: 'United', WJA: 'WestJet',
};
let base = './models/';
let index = {};
export const setLiveriesBase = b => { base = b; };
export async function loadLiveries() {
  try { const r = await fetch(base + 'liveries.json'); if (r.ok) index = await r.json(); } catch {}
}
// [{ id, name, images? }] for an aircraft; the first one is the livery the model already has
export const liveriesFor = id => index[id] || [];
export const liveryById = (ac, lid) => liveriesFor(ac).find(l => l.id === lid) || null;
// a livery for an airline (ICAO code), or null when the aircraft has none for it
export const liveryForAirline = (ac, code) => liveriesFor(ac).find(l => l.id === code) || null;

const imgCache = new Map();
const fetchBytes = url => {
  if (!imgCache.has(url)) imgCache.set(url, fetch(base + url).then(r => { if (!r.ok) throw new Error(url + ' ' + r.status); return r.arrayBuffer(); }).then(b => new Uint8Array(b)));
  return imgCache.get(url);
};

// a copy of the .glb with the livery's images in place of the model's own
export async function applyLivery(glb, livery) {
  if (!livery?.images) return glb;
  const swaps = await Promise.all(Object.entries(livery.images).map(async ([i, url]) => [+i, await fetchBytes(url)]));
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jlen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jlen)));
  const bin = glb.subarray(20 + jlen + 8, 20 + jlen + 8 + dv.getUint32(20 + jlen, true));
  // everything stored in the binary chunk (buffer 0): plain buffer views, and the compressed data
  // of meshopt views (their own buffer is only a placeholder for the decoded data)
  const regions = [];
  for (const v of json.bufferViews) {
    if ((v.buffer ?? 0) === 0) regions.push(v);
    const m = v.extensions?.EXT_meshopt_compression;
    if (m && (m.buffer ?? 0) === 0) regions.push(m);
  }
  const data = new Map(regions.map(r => [r, bin.subarray(r.byteOffset || 0, (r.byteOffset || 0) + r.byteLength)]));
  for (const [i, bytes] of swaps) {
    const im = json.images?.[i], v = im && json.bufferViews[im.bufferView];
    if (!v || (v.buffer ?? 0) !== 0) continue;
    data.set(v, bytes);
    im.mimeType = bytes[0] === 0x89 ? 'image/png' : 'image/jpeg';
  }
  // lay them out again in their original order, 4-byte aligned
  regions.sort((a, b) => (a.byteOffset || 0) - (b.byteOffset || 0));
  let off = 0;
  for (const r of regions) { off = (off + 3) & ~3; r.byteOffset = off; r.byteLength = data.get(r).length; off += r.byteLength; }
  const binLen = (off + 3) & ~3;
  json.buffers[0].byteLength = binLen;
  let js = new TextEncoder().encode(JSON.stringify(json));
  const jsLen = (js.length + 3) & ~3;
  const out = new Uint8Array(12 + 8 + jsLen + 8 + binLen);
  const o = new DataView(out.buffer);
  o.setUint32(0, 0x46546c67, true); o.setUint32(4, 2, true); o.setUint32(8, out.length, true);
  o.setUint32(12, jsLen, true); o.setUint32(16, 0x4e4f534a, true);
  out.set(js, 20); out.fill(0x20, 20 + js.length, 20 + jsLen); // JSON padded with spaces
  const b0 = 20 + jsLen;
  o.setUint32(b0, binLen, true); o.setUint32(b0 + 4, 0x004e4942, true);
  for (const r of regions) out.set(data.get(r), b0 + 8 + r.byteOffset);
  return out;
}
