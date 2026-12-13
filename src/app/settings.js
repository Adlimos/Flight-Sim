// Persistent user settings and the last flight setup.
import { PRESETS } from './weather.js';

const KEY = 'flightsim.settings.v1';
export const DEFAULTS = {
  map: { imagery: 'esri', terrain: 'terrarium', ionToken: '', googleKey: '', quality: 'medium', buildings: true, mapBase: 'dark' },
  flight: {
    aircraft: 'a320', airport: 'KSFO', spawn: 'stand', stand: 0, runway: '', mode: 'simple', coldDark: true,
    approachNm: 10, airAltFt: 8000, dest: '', cruiseAlt: 0, traffic: 'normal', atc: true, voice: true,
    liveries: {}, // aircraft id -> livery id (public/models/liveries.json)
  },
  weather: { ...PRESETS.fair, preset: 'fair' },
  time: { mode: 'local', hour: 14, date: '' },
  audio: { volume: 0.7, callouts: true },
  ui: { hud: true },
};

export function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    const out = structuredClone(DEFAULTS);
    for (const k of Object.keys(out)) if (s[k] && typeof s[k] === 'object') Object.assign(out[k], s[k]);
    return out;
  } catch { return structuredClone(DEFAULTS); }
}
export function saveSettings(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {} }
