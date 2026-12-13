// Extra liveries for the converted FlightGear models (public/models/<id>.glb).
// Each livery replaces one or more of the model's textures, by image index in the .glb. The app
// swaps them in when it loads the model (src/models/liveries.js), so a livery costs one or two
// small JPEGs rather than another copy of the model.
//
//   FG_SRC=<folder with FGAddon trunk/Aircraft folders> node scripts/fg/liveries.mjs
//
// Writes public/models/liveries/<id>/*.jpg and public/models/liveries.json. Only the texture files
// named below are needed, at their FGAddon paths (see scripts/fg/README.md for downloading them).
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = process.env.FG_SRC;
if (!SRC) { console.error('Set FG_SRC to the folder holding the FGAddon aircraft folders.'); process.exit(1); }
const OUT = join(dirname(fileURLToPath(import.meta.url)), '../../public/models');

// slots: image index in the .glb -> what it is; default: the livery baked into the .glb
// liveries: [id (ICAO airline code where there is one), name, { slot: source path }]
const A320 = 'A320-family/Models/Liveries/', LEAP = A320 + 'CFM-NEO/2k/CFM-LEAP-white.png';
const B738 = '737-800/Models/Liveries-800/';
export const LIVERIES = {
  a320: {
    slots: { 0: 'fuselage', 3: 'engines' }, default: ['SAS', 'Scandinavian Airlines'],
    liveries: [
      ['AAL', 'American Airlines', { 0: A320 + 'CFM/4k/AAL-fuselage.png', 3: LEAP }],
      ['AUA', 'Austrian Airlines', { 0: A320 + 'CFM/4k/AUA-fuselage.png', 3: LEAP }],
      ['AWE', 'America West (retro)', { 0: A320 + 'IAE/4k/N680AW-fuselage.png', 3: LEAP }],
      ['BAW', 'British Airways', { 0: A320 + 'CFM-NEO/4k/BAW-fuselage.png', 3: A320 + 'CFM-NEO/2k/BAW-engine.png' }],
      ['DAL', 'Delta Air Lines', { 0: A320 + 'CFM/4k/DAL-fuselage.png', 3: LEAP }],
      ['DLH', 'Lufthansa', { 0: A320 + 'PW-NEO/4k/DLH-fuselage.png', 3: LEAP }],
      ['NKS', 'Spirit Airlines', { 0: A320 + 'PW-NEO/4k/NKS-fuselage.png', 3: LEAP }],
      ['QTR', 'Qatar Airways', { 0: A320 + 'IAE/4k/QTR-fuselage.png', 3: LEAP }],
      ['SWR', 'Swiss', { 0: A320 + 'CFM/4k/SWR-fuselage.png', 3: LEAP }],
    ],
  },
  b738: {
    slots: { 0: 'livery' }, default: ['BOE', 'Boeing house colours'],
    liveries: [
      ['AAL', 'American Airlines', { 0: B738 + 'AAL.png' }],
      ['ASA', 'Alaska Airlines', { 0: B738 + 'ASA.png' }],
      ['CAL', 'China Airlines', { 0: B738 + 'CAL.png' }],
      ['DAL', 'Delta Air Lines', { 0: B738 + 'DAL.png' }],
      ['GIA', 'Garuda Indonesia', { 0: B738 + 'GIA.png' }],
      ['EXS', 'Jet2', { 0: B738 + 'Jet2.png' }],
      ['KAL', 'Korean Air', { 0: B738 + 'KAL.png' }],
      ['KLM', 'KLM', { 0: B738 + 'KLM-800.png' }],
      ['QFA', 'Qantas', { 0: B738 + 'QFA-800.png' }],
      ['RYR', 'Ryanair', { 0: B738 + 'RYR-800.png' }],
      ['SKY', 'Skymark Airlines', { 0: B738 + 'SKY-800.png' }],
      ['THY', 'Turkish Airlines', { 0: B738 + 'THY-800.png' }],
      ['TUI', 'TUIfly', { 0: B738 + 'TUI-800.png' }],
      ['UAL', 'United Airlines', { 0: B738 + 'UAL.png' }],
      ['WJA', 'WestJet (Disney)', { 0: B738 + 'C-GWSZ.png' }],
    ],
  },
  b789: {
    slots: { 0: 'livery' }, default: ['BOE', 'Boeing Dreamliner'],
    liveries: [
      ['BOE2', 'Boeing (white)', { 0: '787-8/Models/Liveries/BOE2.png' }],
      ['COA', 'Continental Airlines', { 0: '787-8/Models/Liveries/COA-Livery.png' }],
    ],
  },
  b744: {
    slots: { 1: 'fuselage' }, default: ['BOE', 'Boeing house colours'],
    liveries: [['KLM', 'KLM Royal Dutch Airlines', { 1: '747-400/Models/Liveries/KLM.png' }]],
  },
  a388: {
    slots: { 0: 'livery' }, default: ['AIB', 'Airbus house colours'],
    liveries: [
      ['QFA', 'Qantas', { 0: 'A380/Textures/Livery/QFA/A380.rgb' }],
      ['SIA', 'Singapore Airlines', { 0: 'A380/Textures/Livery/SIA/A380.png' }],
    ],
  },
};

const PY = `
import json, sys
from PIL import Image
for job in json.load(sys.stdin):
    im = Image.open(job['src']); im.load()
    im = im.convert('RGB')  # the models' materials are opaque: alpha is not used
    w, h = job['size']
    if im.size != (w, h): im = im.resize((w, h), Image.LANCZOS)
    im.save(job['dst'], 'JPEG', quality=86, optimize=True, progressive=True)
`;

// the size of each slot's image in the .glb, so a livery matches the texture it replaces
import { readFileSync } from 'node:fs';
function glbImageSizes(id) {
  const b = readFileSync(join(OUT, id + '.glb'));
  const len = b.readUInt32LE(12), json = JSON.parse(b.subarray(20, 20 + len).toString());
  const bin = b.subarray(20 + len + 8);
  return json.images.map(im => {
    const v = json.bufferViews[im.bufferView], d = bin.subarray(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength);
    if (d[0] === 0x89) return [d.readUInt32BE(16), d.readUInt32BE(20)]; // PNG
    for (let i = 2; i < d.length;) { // JPEG: find the SOF marker
      const m = d[i + 1], l = d.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [d.readUInt16BE(i + 7), d.readUInt16BE(i + 5)];
      i += 2 + l;
    }
    return null;
  });
}

const index = {}, jobs = [];
rmSync(join(OUT, 'liveries'), { recursive: true, force: true });
for (const [id, cfg] of Object.entries(LIVERIES)) {
  const sizes = glbImageSizes(id), dir = join(OUT, 'liveries', id), done = new Map();
  mkdirSync(dir, { recursive: true });
  const list = [{ id: cfg.default[0], name: cfg.default[1] }];
  for (const [lid, name, files] of cfg.liveries) {
    const images = {};
    for (const [slot, src] of Object.entries(files)) {
      // a texture shared by several liveries (a plain engine) is written once
      if (!done.has(src)) {
        const shared = cfg.liveries.filter(l => Object.values(l[2]).includes(src)).length > 1;
        const file = shared ? basename(src).replace(/\.\w+$/, '.jpg') : `${lid}-${cfg.slots[slot]}.jpg`;
        jobs.push({ src: join(SRC, src), dst: join(dir, file), size: sizes[slot] });
        done.set(src, file);
      }
      images[slot] = `liveries/${id}/${done.get(src)}`;
    }
    list.push({ id: lid, name, images });
  }
  index[id] = list;
}
execFileSync('python3', ['-I', '-c', PY], { input: JSON.stringify(jobs), stdio: ['pipe', 'inherit', 'inherit'] });
writeFileSync(join(OUT, 'liveries.json'), JSON.stringify(index, null, 1) + '\n');
console.log(`${jobs.length} textures, ${Object.values(index).reduce((n, l) => n + l.length, 0)} liveries`);
