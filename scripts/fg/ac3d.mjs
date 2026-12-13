// AC3D (.ac) reader. Returns { materials, root } where root is an object tree:
// { name, type, M (4x4 local->model, column-major), verts:[[x,y,z]] (object local), surfs:[{flags, mat, refs:[[vi,u,v]]}],
//   texture, texrep, texoff, crease, kids:[] }
import { readFileSync } from 'node:fs';

export function readAC(file) {
  const src = readFileSync(file, 'latin1');
  let p = 0;
  const line = () => {
    if (p >= src.length) return null;
    let e = src.indexOf('\n', p); if (e < 0) e = src.length;
    const l = src.slice(p, e).replace(/\r$/, ''); p = e + 1; return l;
  };
  const toks = l => { const t = []; const re = /"([^"]*)"|(\S+)/g; let m; while ((m = re.exec(l))) t.push(m[1] ?? m[2]); return t; };
  const head = line();
  if (!head || !head.startsWith('AC3D')) throw new Error('not an AC3D file: ' + file);
  const materials = [];
  const readObject = (t0) => {
    const o = { type: t0[1], name: '', loc: [0, 0, 0], rot: null, verts: [], surfs: [], texture: null, texrep: [1, 1], texoff: [0, 0], crease: 61, kids: [] };
    for (;;) {
      const l = line(); if (l === null) return o;
      const t = toks(l); if (!t.length) continue;
      switch (t[0]) {
        case 'name': o.name = t[1] ?? ''; break;
        case 'data': { const n = +t[1]; p += n; if (src[p] === '\r') p++; if (src[p] === '\n') p++; break; }
        case 'texture': o.texture = t[1]; break;
        case 'texrep': o.texrep = [+t[1], +t[2]]; break;
        case 'texoff': o.texoff = [+t[1], +t[2]]; break;
        case 'rot': o.rot = t.slice(1, 10).map(Number); break;
        case 'loc': o.loc = t.slice(1, 4).map(Number); break;
        case 'crease': o.crease = +t[1]; break;
        case 'url': case 'subdiv': case 'hidden': case 'locked': case 'folded': break;
        case 'numvert': {
          const n = +t[1];
          for (let i = 0; i < n; i++) { const v = toks(line()); o.verts.push([+v[0], +v[1], +v[2]]); }
          break;
        }
        case 'numsurf': {
          const n = +t[1];
          for (let s = 0; s < n; s++) {
            const surf = { flags: 0, mat: 0, refs: [] };
            for (;;) {
              const st = toks(line());
              if (st[0] === 'SURF') surf.flags = parseInt(st[1], 16);
              else if (st[0] === 'mat') surf.mat = +st[1];
              else if (st[0] === 'refs') {
                const r = +st[1];
                for (let k = 0; k < r; k++) { const v = toks(line()); surf.refs.push([+v[0], +(v[1] ?? 0), +(v[2] ?? 0)]); }
                break;
              }
            }
            o.surfs.push(surf);
          }
          break;
        }
        case 'kids': {
          const n = +t[1];
          for (let k = 0; k < n; k++) {
            let l2; do { l2 = line(); } while (l2 !== null && !/^OBJECT/.test(l2));
            if (l2 === null) break;
            o.kids.push(readObject(toks(l2)));
          }
          return o;
        }
      }
    }
  };
  let root = null;
  for (;;) {
    const l = line(); if (l === null) break;
    const t = toks(l);
    if (t[0] === 'MATERIAL') {
      const g = k => { const i = t.indexOf(k); return i < 0 ? null : t.slice(i + 1, i + 4).map(Number); };
      const gi = k => { const i = t.indexOf(k); return i < 0 ? 0 : +t[i + 1]; };
      materials.push({ name: t[1], rgb: g('rgb') || [1, 1, 1], amb: g('amb'), emis: g('emis') || [0, 0, 0], spec: g('spec') || [0, 0, 0], shi: gi('shi'), trans: gi('trans') });
    } else if (t[0] === 'OBJECT') { root = readObject(t); break; }
  }
  // object transforms (as OpenSceneGraph's AC3D reader does): v'_x = r0 v0 + r1 v1 + r2 v2, ... + loc;
  // children inherit the parent's
  const setM = (o, parent) => {
    const r = o.rot || [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const L = [r[0], r[3], r[6], 0, r[1], r[4], r[7], 0, r[2], r[5], r[8], 0, o.loc[0], o.loc[1], o.loc[2], 1];
    o.M = mul4(parent, L);
    for (const k of o.kids) setM(k, o.M);
  };
  if (root) setM(root, I4);
  return { materials, root, file };
}

export const I4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export function mul4(a, b) {
  const o = new Array(16);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + i] * b[j * 4 + k];
    o[j * 4 + i] = s;
  }
  return o;
}
export const xform = (M, v) => [M[0] * v[0] + M[4] * v[1] + M[8] * v[2] + M[12], M[1] * v[0] + M[5] * v[1] + M[9] * v[2] + M[13], M[2] * v[0] + M[6] * v[1] + M[10] * v[2] + M[14]];
export const xdir = (M, v) => [M[0] * v[0] + M[4] * v[1] + M[8] * v[2], M[1] * v[0] + M[5] * v[1] + M[9] * v[2], M[2] * v[0] + M[6] * v[1] + M[10] * v[2]];
