// Minimal ordered XML reader for FlightGear PropertyList files.
// Produces { tag, attrs, children: [element], text } trees; element order is kept (animation order matters).
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const unescape = s => s.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e] ?? m);

export function parseXML(src) {
  let i = 0;
  const root = { tag: '#doc', attrs: {}, children: [], text: '' };
  const stack = [root];
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    const top = stack[stack.length - 1];
    if (lt < 0) { top.text += unescape(src.slice(i)); break; }
    if (lt > i) top.text += unescape(src.slice(i, lt));
    if (src.startsWith('<!--', lt)) { const e = src.indexOf('-->', lt + 4); i = e < 0 ? src.length : e + 3; continue; }
    if (src.startsWith('<![CDATA[', lt)) { const e = src.indexOf(']]>', lt); top.text += src.slice(lt + 9, e); i = e + 3; continue; }
    if (src.startsWith('<?', lt) || src.startsWith('<!', lt)) { i = src.indexOf('>', lt) + 1; continue; }
    const gt = findTagEnd(src, lt);
    const body = src.slice(lt + 1, gt);
    i = gt + 1;
    if (body[0] === '/') { if (stack.length > 1) stack.pop(); continue; }
    const self = body.endsWith('/');
    const m = /^([^\s/>]+)/.exec(body);
    const el = { tag: m[1], attrs: {}, children: [], text: '' };
    const ar = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
    let a;
    while ((a = ar.exec(body.slice(m[1].length)))) el.attrs[a[1]] = unescape(a[3] ?? a[4]);
    top.children.push(el);
    if (!self) stack.push(el);
  }
  return root.children.find(c => c.tag) || root;
}
function findTagEnd(s, i) {
  let q = null;
  for (let k = i + 1; k < s.length; k++) {
    const c = s[k];
    if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>') return k;
  }
  return s.length - 1;
}

// Load a PropertyList file and expand include="..." attributes (included content first, own children win).
// resolvePath(p, baseDir) maps FlightGear paths to files on disk.
export function loadPropertyList(file, resolvePath, depth = 0) {
  const el = parseXML(readFileSync(file, 'utf8'));
  expandIncludes(el, dirname(file), resolvePath, depth);
  el.file = file;
  return el;
}
function expandIncludes(el, dir, resolvePath, depth) {
  if (el.attrs.include && depth < 8) {
    const f = resolvePath(el.attrs.include, dir);
    if (f && existsSync(f)) {
      const inc = loadPropertyList(f, resolvePath, depth + 1);
      const own = el.children;
      el.children = inc.children;
      if (!el.text.trim()) el.text = inc.text;
      mergeInto(el, own);
    }
    delete el.attrs.include;
  }
  for (const c of el.children) expandIncludes(c, dir, resolvePath, depth);
}
// FlightGear property merge: a child's index is its n attribute, or else its position among the
// same-named children of its file; children with the same name and index merge recursively
function indexed(children) {
  const cnt = {};
  return children.map(c => { const i = c.attrs.n !== undefined ? +c.attrs.n : (cnt[c.tag] = (cnt[c.tag] ?? -1) + 1); if (c.attrs.n !== undefined) cnt[c.tag] = Math.max(cnt[c.tag] ?? -1, i); return [c, i]; });
}
function mergeInto(base, ownChildren) {
  const have = indexed(base.children);
  for (const [c, i] of indexed(ownChildren)) {
    const hit = have.find(([b, j]) => b.tag === c.tag && j === i);
    if (hit) {
      const b = hit[0];
      if (c.children.length === 0) { b.text = c.text; b.children = []; Object.assign(b.attrs, c.attrs); }
      else { Object.assign(b.attrs, c.attrs); mergeInto(b, c.children); }
    } else { base.children.push(c); have.push([c, i]); }
  }
}

// helpers
export const kids = (el, tag) => el ? el.children.filter(c => c.tag === tag) : [];
export const kid = (el, tag) => el?.children.find(c => c.tag === tag);
export const txt = (el, tag, def) => { const k = kid(el, tag); return k ? k.text.trim() : def; };
export const num = (el, tag, def) => { const k = kid(el, tag); if (!k) return def; const v = parseFloat(k.text); return isFinite(v) ? v : def; };
export const resolveDir = (p, dir) => resolve(dir, p);
