// Minimal glTF 2.0 binary (GLB) writer for procedurally generated meshes.
export class Mesh {
  constructor() { this.pos = []; this.nrm = []; this.uv = []; this.idx = []; }
  get count() { return this.pos.length / 3; }
  vert(p, uv = [0, 0], n = null) { this.pos.push(p[0], p[1], p[2]); this.uv.push(uv[0], uv[1]); this.nrm.push(...(n || [0, 0, 0])); return this.count - 1; }
  tri(a, b, c) { this.idx.push(a, b, c); }
  quad(a, b, c, d) { this.idx.push(a, b, c, a, c, d); }
  // smooth normals from faces (only fills normals that were not supplied)
  computeNormals(force = false) {
    const n = new Float64Array(this.pos.length);
    const P = this.pos;
    for (let i = 0; i < this.idx.length; i += 3) {
      const a = this.idx[i] * 3, b = this.idx[i + 1] * 3, c = this.idx[i + 2] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
      const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (const k of [a, b, c]) { n[k] += nx; n[k + 1] += ny; n[k + 2] += nz; }
    }
    for (let i = 0; i < n.length; i += 3) {
      if (!force && (this.nrm[i] || this.nrm[i + 1] || this.nrm[i + 2])) continue;
      const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
      this.nrm[i] = n[i] / l; this.nrm[i + 1] = n[i + 1] / l; this.nrm[i + 2] = n[i + 2] / l;
    }
    return this;
  }
  append(m) {
    const o = this.count;
    this.pos.push(...m.pos); this.nrm.push(...m.nrm); this.uv.push(...m.uv);
    for (const i of m.idx) this.idx.push(i + o);
    return this;
  }
}

// nodes: [{ name, meshes: [{ mesh, material }], children: [indices], translation? }]
// materials: [{ name, color:[r,g,b,a], metallic, roughness, emissive:[r,g,b], texture: imageIndex, mrTexture: imageIndex, alpha }]
// images: [Uint8Array png]
export function buildGLB({ nodes, materials, images = [], rootChildren, repeat = false }) {
  const chunks = []; let byteLength = 0;
  const bufferViews = [], accessors = [];
  function addView(data, target) {
    const pad = (4 - (byteLength % 4)) % 4;
    if (pad) { chunks.push(new Uint8Array(pad)); byteLength += pad; }
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    chunks.push(bytes);
    bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: bytes.byteLength, ...(target ? { target } : {}) });
    byteLength += bytes.byteLength;
    return bufferViews.length - 1;
  }
  function addAccessor(arr, type, comp, target, minmax) {
    const view = addView(arr, target);
    const n = { VEC3: 3, VEC2: 2, SCALAR: 1 }[type];
    const acc = { bufferView: view, componentType: comp, count: arr.length / n, type };
    if (minmax) {
      const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < arr.length; i += 3) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], arr[i + k]); mx[k] = Math.max(mx[k], arr[i + k]); }
      acc.min = mn; acc.max = mx;
    }
    accessors.push(acc);
    return accessors.length - 1;
  }
  const meshes = [];
  const gnodes = nodes.map(nd => {
    const prims = [];
    for (const { mesh, material } of nd.meshes || []) {
      if (!mesh.idx.length) continue;
      mesh.computeNormals();
      prims.push({
        attributes: {
          POSITION: addAccessor(new Float32Array(mesh.pos), 'VEC3', 5126, 34962, true),
          NORMAL: addAccessor(new Float32Array(mesh.nrm), 'VEC3', 5126, 34962),
          TEXCOORD_0: addAccessor(new Float32Array(mesh.uv), 'VEC2', 5126, 34962),
        },
        indices: addAccessor(new Uint32Array(mesh.idx), 'SCALAR', 5125, 34963),
        material,
      });
    }
    const g = { name: nd.name };
    if (prims.length) { meshes.push({ primitives: prims }); g.mesh = meshes.length - 1; }
    if (nd.children && nd.children.length) g.children = nd.children;
    if (nd.translation) g.translation = nd.translation;
    if (nd.rotation) g.rotation = nd.rotation;
    return g;
  });
  const imgs = images.map(png => ({ bufferView: addView(png), mimeType: 'image/png' }));
  const gltf = {
    asset: { version: '2.0', generator: 'flight-sim procedural' },
    scene: 0, scenes: [{ nodes: rootChildren }],
    nodes: gnodes, meshes, accessors, bufferViews,
    materials: materials.map(m => ({
      name: m.name, doubleSided: true,
      pbrMetallicRoughness: { baseColorFactor: m.color || [1, 1, 1, 1], metallicFactor: m.metallic ?? 0.1, roughnessFactor: m.roughness ?? 0.5, ...(m.texture !== undefined ? { baseColorTexture: { index: m.texture } } : {}), ...(m.mrTexture !== undefined ? { metallicRoughnessTexture: { index: m.mrTexture } } : {}) },
      ...(m.emissive ? { emissiveFactor: m.emissive } : {}),
      ...(m.emTexture !== undefined ? { emissiveTexture: { index: m.emTexture } } : {}),
      ...(m.alpha ? { alphaMode: 'BLEND' } : {}),
    })),
    buffers: [{ byteLength }],
  };
  if (imgs.length) { gltf.images = imgs; gltf.textures = imgs.map((_, i) => ({ source: i, sampler: 0 })); gltf.samplers = [{ magFilter: 9729, minFilter: 9987, wrapS: repeat ? 10497 : 33071, wrapT: repeat ? 10497 : 33071 }]; }
  const json = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonPad = (4 - (json.length % 4)) % 4;
  const binPad = (4 - (byteLength % 4)) % 4;
  const total = 12 + 8 + json.length + jsonPad + 8 + byteLength + binPad;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546C67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, json.length + jsonPad, true); dv.setUint32(16, 0x4E4F534A, true);
  out.set(json, 20); for (let i = 0; i < jsonPad; i++) out[20 + json.length + i] = 0x20;
  let o = 20 + json.length + jsonPad;
  dv.setUint32(o, byteLength + binPad, true); dv.setUint32(o + 4, 0x004E4942, true); o += 8;
  for (const c of chunks) { out.set(c, o); o += c.byteLength; }
  return out;
}

// Cesium caches glTF loaded from bytes under the model's basePath (default ''), so two different
// in-memory models alive at once would share the first one's JSON and buffers. Give every distinct
// byte array its own path; models made from the same bytes still share the cache.
const glbIds = new WeakMap();
let glbNext = 0;
export function glbBasePath(bytes) {
  if (!glbIds.has(bytes)) glbIds.set(bytes, ++glbNext);
  return `memory-glb/${glbIds.get(bytes)}/`;
}
