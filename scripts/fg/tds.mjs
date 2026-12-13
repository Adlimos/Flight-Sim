// 3D Studio (.3ds) reader producing the same structure as readAC(): one object per mesh and material.
import { readFileSync } from 'node:fs';
import { I4 } from './ac3d.mjs';

export function read3DS(file) {
  const b = readFileSync(file);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const cstr = (o) => { let e = o; while (e < b.length && b[e]) e++; return [b.toString('latin1', o, e), e + 1]; };
  const mats = []; const meshes = [];
  const color = (o, end) => {
    while (o < end) {
      const id = dv.getUint16(o, true), len = dv.getUint32(o + 2, true);
      if (id === 0x0010 || id === 0x0013) return [dv.getFloat32(o + 6, true), dv.getFloat32(o + 10, true), dv.getFloat32(o + 14, true)];
      if (id === 0x0011 || id === 0x0012) return [b[o + 6] / 255, b[o + 7] / 255, b[o + 8] / 255];
      o += Math.max(6, len);
    }
    return null;
  };
  const pct = (o, end) => {
    while (o < end) {
      const id = dv.getUint16(o, true), len = dv.getUint32(o + 2, true);
      if (id === 0x0030) return dv.getUint16(o + 6, true) / 100;
      if (id === 0x0031) return dv.getFloat32(o + 6, true) / 100;
      o += Math.max(6, len);
    }
    return 0;
  };
  const walk = (o, end, ctx) => {
    while (o + 6 <= end) {
      const id = dv.getUint16(o, true), len = dv.getUint32(o + 2, true);
      const ce = Math.min(end, o + len), d = o + 6;
      if (len < 6) break;
      switch (id) {
        case 0x4d4d: case 0x3d3d: walk(d, ce, ctx); break;
        case 0xafff: { const m = { name: '', rgb: [0.8, 0.8, 0.8], emis: [0, 0, 0], spec: [0, 0, 0], shi: 20, trans: 0, texture: null }; mats.push(m); walk(d, ce, { mat: m }); break; }
        case 0xa000: ctx.mat.name = cstr(d)[0]; break;
        case 0xa020: ctx.mat.rgb = color(d, ce) || ctx.mat.rgb; break;
        case 0xa030: ctx.mat.spec = color(d, ce) || ctx.mat.spec; break;
        case 0xa040: ctx.mat.shi = pct(d, ce) * 128; break;
        case 0xa050: ctx.mat.trans = pct(d, ce); break;
        case 0xa200: walk(d, ce, ctx); break;
        case 0xa300: if (ctx.mat) ctx.mat.texture = cstr(d)[0]; break;
        case 0x4000: { const [name, n] = cstr(d); walk(n, ce, { name }); break; }
        case 0x4100: { const m = { name: ctx.name, verts: [], uvs: [], faces: [], fmat: [] }; meshes.push(m); walk(d, ce, { mesh: m }); break; }
        case 0x4110: { const n = dv.getUint16(d, true); for (let i = 0; i < n; i++) ctx.mesh.verts.push([dv.getFloat32(d + 2 + i * 12, true), dv.getFloat32(d + 6 + i * 12, true), dv.getFloat32(d + 10 + i * 12, true)]); break; }
        case 0x4140: { const n = dv.getUint16(d, true); for (let i = 0; i < n; i++) ctx.mesh.uvs.push([dv.getFloat32(d + 2 + i * 8, true), dv.getFloat32(d + 6 + i * 8, true)]); break; }
        case 0x4120: {
          const n = dv.getUint16(d, true);
          for (let i = 0; i < n; i++) ctx.mesh.faces.push([dv.getUint16(d + 2 + i * 8, true), dv.getUint16(d + 4 + i * 8, true), dv.getUint16(d + 6 + i * 8, true)]);
          walk(d + 2 + n * 8, ce, ctx); break;
        }
        case 0x4130: { const [name, q] = cstr(d); const n = dv.getUint16(q, true); for (let i = 0; i < n; i++) ctx.mesh.fmat[dv.getUint16(q + 2 + i * 2, true)] = name; break; }
      }
      o += len;
    }
  };
  walk(0, b.length, {});
  // to the readAC structure
  const materials = mats.map(m => ({ name: m.name, rgb: m.rgb, emis: m.emis, spec: m.spec, shi: m.shi, trans: m.trans }));
  const root = { type: 'world', name: '', M: I4, verts: [], surfs: [], kids: [], texrep: [1, 1], texoff: [0, 0], crease: 45 };
  for (const m of meshes) {
    const byMat = new Map();
    m.faces.forEach((f, i) => { const k = m.fmat[i] ?? ''; if (!byMat.has(k)) byMat.set(k, []); byMat.get(k).push(f); });
    for (const [mn, faces] of byMat) {
      const mi = Math.max(0, mats.findIndex(x => x.name === mn));
      root.kids.push({
        type: 'poly', name: m.name, M: I4, verts: m.verts, texture: mats[mi]?.texture || null, texrep: [1, 1], texoff: [0, 0], crease: 45, kids: [],
        surfs: faces.map(f => ({ flags: 0x10, mat: mi, refs: f.map(vi => [vi, m.uvs[vi]?.[0] ?? 0, m.uvs[vi]?.[1] ?? 0]) })),
      });
    }
  }
  return { materials, root, file };
}
