// Air traffic control. Menu-driven radio (T, then number keys or click), spoken with the
// browser's speech synthesis, with optional push-to-talk speech recognition (hold V).
// Covers clearance, pushback, taxi (route drawn on the ground), takeoff, departure, centre,
// approach, landing and taxi-in, plus ATIS, and reacts to runway incursions and altitude busts.
import { findPath, standFits, standPose } from '../world/airportLayout.js';
import { DEG, FT, KT, NM, clamp, distance, bearing, wrapPi, rng } from '../sim/math.js';
import { metarOf } from './menu.js';
import { TELEPHONY } from '../models/liveries.js';
import { TaxiMap } from './taxiMap.js';

const NATO = ['Alfa', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliett', 'Kilo', 'Lima', 'Mike', 'November', 'Oscar', 'Papa', 'Quebec', 'Romeo', 'Sierra', 'Tango', 'Uniform', 'Victor', 'Whiskey', 'X-ray', 'Yankee', 'Zulu'];
const DIG = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'niner'];
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const sayDigits = n => String(n).split('').map(c => c === '.' ? 'decimal' : DIG[+c] ?? c).join(' ');
const sayRunway = id => { const m = /^(\d+)([LRC]?)$/.exec(id || ''); if (!m) return id; return sayDigits(m[1]) + (m[2] ? ' ' + { L: 'left', R: 'right', C: 'center' }[m[2]] : ''); };
const sayAlt = ft => ft >= 18000 ? `flight level ${sayDigits(Math.round(ft / 100))}` : ft >= 1000 ? `${Math.floor(ft / 1000) ? sayDigits(Math.floor(ft / 1000)) + ' thousand' : ''}${ft % 1000 ? ' ' + sayDigits((ft % 1000) / 100) + ' hundred' : ''}` : `${ft} feet`;
const sayHdg = h => sayDigits(String(Math.round(((h % 360) + 360) % 360) || 360).padStart(3, '0'));
const sayFreq = f => sayDigits(f.toFixed(3).replace(/0+$/, '').replace(/\.$/, ''));
const fmtFreq = f => f.toFixed(3);
const fmtAlt = ft => ft >= 18000 ? 'FL' + Math.round(ft / 100) : ft.toLocaleString() + ' ft';


const UNITS = { DEL: 'Clearance', GND: 'Ground', TWR: 'Tower', DEP: 'Departure', CTR: 'Center', APP: 'Approach', ATIS: 'ATIS' };
// words that carry a request's meaning, with the ways pilots say them; used to match spoken requests
const SYN = [
  ['clearance', /\b(ifr|clearance|clearence|cleared|flight plan)\b/], ['skip', /\b(skip|without)\b/],
  ['pushback', /\b(push ?back|push|pushing)\b/], ['taxi', /\b(taxi|taxiing)\b/],
  ['departure', /\b(departure|depart|take ?off|takeoff)\b/], ['ready', /\b(ready|holding short|holding point)\b/],
  ['weather', /\b(atis|weather|information|metar|wind)\b/], ['again', /\b(say again|repeat|again|pardon)\b/],
  ['higher', /\b(higher|climb|climbing)\b/], ['lower', /\b(lower|descend|descent|descending)\b/],
  ['landing', /\b(land|landing)\b/], ['ils', /\b(ils|approach|localizer)\b/], ['runway', /\b((different|another|other) runway|change (the )?runway)\b/],
  ['goaround', /\b(go ?around|going around|missed approach)\b/], ['gate', /\b(gate|stand|parking|parked|ramp)\b/],
  ['return', /\b(return|back to|go back)\b/], ['complete', /\b(complete|completed|done|finished)\b/],
  ['clear', /\b(clear of|vacated|vacating|off the runway)\b/], ['checkin', /\b(check ?in|checking in|with you)\b/],
  ['nearest', /\b(nearest|divert|diversion|emergency|mayday|pan pan)\b/], ['vectors', /\b(vectors|vector|heading)\b/],
];
const intents = text => { const t = ' ' + String(text).toLowerCase().replace(/[^a-z0-9 ]/g, ' ') + ' '; return SYN.filter(([, re]) => re.test(t)).map(([k]) => k); };

export class ATC {
  constructor(root, { sim, db, airports, traffic, weather, audio, voice, apt, rwy, where, airline, onMsg }) {
    Object.assign(this, { sim, db, airports, traffic, weather, audio, voice, onMsg });
    this.R = rng(Date.now() % 7777);
    const spec = sim.spec;
    const ga = spec.category === 'General aviation' || spec.category === 'Aerobatic' || spec.id === 'kingair';
    if (ga) { const reg = 'N' + (200 + Math.floor(this.R() * 700)) + 'W' + 'P'; this.cs = reg; this.spoken = `November ${sayDigits(reg.slice(1, 4))} Whiskey Papa`; this.short = `${sayDigits(reg.slice(2, 4))} Whiskey Papa`; }
    else {
      // flying an airline's livery: that airline's callsign
      const n = 100 + Math.floor(this.R() * 800), tel = airline && TELEPHONY[airline];
      this.cs = (tel ? airline : 'WPT') + n; this.spoken = `${tel || 'Waypoint'} ${sayDigits(n)}`; this.short = this.spoken;
    }
    if (spec.id === 'f16') { this.cs = 'VIPER1'; this.spoken = 'Viper one'; this.short = this.spoken; }
    this.apt = apt; this.rwy = rwy;
    this.ifr = !!sim.ap.fp || !ga;
    this.squawk = String(1000 + Math.floor(this.R() * 6000)).replace(/[89]/g, '4');
    // where we are in the flow
    this.phase = where.parked ? 'gate' : where.runway ? 'lineup-self' : 'airborne';
    this.unit = where.parked ? (this.freq(apt, 'DEL') ? 'DEL' : 'GND') : where.runway ? 'TWR' : (where.approach ? 'TWR' : 'APP');
    this.unitApt = apt;
    this.assignedAlt = null; this.clearedTakeoff = !!where.runway; this.clearedLand = false; this.reserved = false;
    this.log = []; this.open = false; this.pending = null;
    this.el = document.createElement('div'); this.el.className = 'atc'; this.el.hidden = true;
    root.appendChild(this.el);
    this.root = root; this.taxiMap = null;
    this.checkT = 0; this.warned = {};
    this.render();
    this.setupVoiceInput();
    addEventListener('keydown', this.keyH = e => {
      if (!this.open || e.repeat) return;
      const t = e.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      const m = /^Digit([1-9])$/.exec(e.code);
      if (m) { const o = this.options()[+m[1] - 1]; if (o) { e.preventDefault(); e.stopImmediatePropagation(); this.choose(o); } }
    }, true);
    if (where.runway) setTimeout(() => this.atc(`${this.spoken}, runway ${sayRunway(rwy.ident)}, ${this.weather.spokenWind()}, cleared for takeoff.`, `${this.short}, runway ${rwy.ident}, ${this.weather.spokenWind()}, cleared for takeoff.`), 2500);
    if (where.approach) { this.phase = 'final'; this.clearedLand = false; setTimeout(() => this.onMsg('Tower is waiting for your call. T opens the radio.'), 4000); }
  }
  destroy() {
    removeEventListener('keydown', this.keyH, true);
    if (this.pttDown) { removeEventListener('keydown', this.pttDown, true); removeEventListener('keyup', this.pttUp, true); }
    this.clearRoute(); this.el.remove(); speechSynthesis?.cancel(); try { this.rec?.abort?.(); } catch {}
  }
  toggle(v = !this.open) { this.open = v; this.el.hidden = !v; if (v) this.render(); }
  close() { if (!this.open) return false; this.toggle(false); return true; }

  // ------------------------------------------------------------------ helpers
  freq(apt, kind) {
    const f = apt?.freq || {};
    if (kind === 'DEL') return f.DEL;
    if (kind === 'GND') return f.GND || f.TWR && f.TWR - 0.9 || null;
    if (kind === 'TWR') return f.TWR || f.CTAF || 118.3;
    if (kind === 'DEP') return f.DEP || f.APP || 125.35;
    if (kind === 'APP') return f.APP || 124.7;
    if (kind === 'ATIS') return f.ATIS || 127.85;
    return 132.45; // center
  }
  unitName(kind = this.unit, apt = this.unitApt) {
    const city = (apt?.city || apt?.name || '').split(/[\/,(]/)[0].trim() || apt?.ident;
    if (kind === 'CTR') return `${this.centerName || city} Center`;
    if ((kind === 'GND' || kind === 'DEL') && !apt?.freq?.TWR && !apt?.freq?.GND) return `${city} Traffic`;
    return `${city} ${UNITS[kind]}`;
  }
  get fm() { return this.sim.fm; }
  local() { return this.L ? this.L.P.toLocal(this.fm.lat, this.fm.lon) : [0, 0]; }
  get L() { return this.unitApt ? this.airports.layout(this.unitApt) : null; }
  activeRwy(apt = this.unitApt) { const w = this.weather.cfg; return this.db.activeRunway(apt, w.windDir, w.windKt, this.sim.spec.L > 30 ? 1800 : 0); }
  runwayReservedForPlayer() { return this.reserved; }
  canDepart() { return !this.reserved && !(this.phase === 'final' && this.distToThr() < 5 * NM); }
  distToThr() { const r = this.arrRwy(); return r ? distance(this.fm.lat, this.fm.lon, r.tlat, r.tlon) : Infinity; }
  arrRwy() { return this.sim.ap.ils ? this.db.runwayEnds(this.db.get(this.sim.ap.ils.apt)).find(r => r.ident === this.sim.ap.ils.ident) : null; }
  destApt() { return this.sim.ap.fp?.dest || (this.sim.ap.ils && this.db.get(this.sim.ap.ils.apt)) || this.apt; }

  // ------------------------------------------------------------------ speech
  voices() {
    const vs = speechSynthesis?.getVoices?.().filter(v => /^en/i.test(v.lang)) || [];
    return vs;
  }
  speak(text, who) {
    if (!this.voice || !window.speechSynthesis) return;
    if (who === 'ai' && speechSynthesis.pending) return;
    const u = new SpeechSynthesisUtterance(text);
    const vs = this.voices();
    if (vs.length) {
      const idx = who === 'pilot' ? 0 : who === 'ai' ? 2 : 1 + (Object.keys(UNITS).indexOf(this.unit) % Math.max(1, vs.length - 1));
      u.voice = vs[idx % vs.length];
    }
    u.rate = who === 'pilot' ? 1.15 : 1.08; u.pitch = who === 'pilot' ? 0.9 : who === 'ai' ? 1.1 : 0.85; u.volume = who === 'ai' ? 0.6 : 0.9;
    // radio keying around each transmission; keep a reference so Chrome does not drop the utterance
    u.onstart = () => this.audio?.radio?.('open', who);
    u.onend = u.onerror = () => { this.audio?.radio?.('close', who); this.utter = this.utter?.filter(x => x !== u); };
    (this.utter ||= []).push(u);
    // Chrome can leave speech paused after the tab was in the background
    if (speechSynthesis.paused) speechSynthesis.resume();
    speechSynthesis.speak(u);
  }
  // controller transmission to us
  atc(spoken, text, opts = {}) {
    this.push('atc', text || spoken, this.unitName());
    this.speak(spoken, 'atc');
    if (!opts.quiet) this.onMsg?.(text || spoken);
    this.render();
  }
  pilot(spoken, text) { this.push('pilot', text || spoken, this.cs); this.speak(spoken, 'pilot'); }
  push(kind, text, who) { this.log.push({ kind, text, who, t: Date.now() }); if (this.log.length > 40) this.log.shift(); }
  // other aircraft on frequency
  chatter(a, unit, pilotLine, atcLine) {
    const near = this.home() && this.traffic?.home === this.unitApt;
    const map = { ground: ['GND', 'DEL'], tower: ['TWR'] };
    if (!near || !map[unit]?.includes(this.unit)) return;
    if (pilotLine) { this.push('ai', pilotLine, a.callsign); this.speak(pilotLine, 'ai'); }
    const who = this.unitName(unit === 'tower' ? 'TWR' : 'GND');
    if (atcLine) setTimeout(() => { this.push('atc', atcLine, who); this.speak(atcLine, 'atc-ai'); this.render(); }, pilotLine ? 2200 : 0);
    this.render();
  }
  home() { return this.unitApt && distance(this.fm.lat, this.fm.lon, this.unitApt.lat, this.unitApt.lon) < 20000; }

  // ------------------------------------------------------------------ options
  options() {
    const fm = this.fm, ap = this.sim.ap, o = [];
    const agl = fm.agl / FT, gs = fm.gs / KT;
    const dest = this.destApt();
    const add = (label, fn, spoken) => o.push({ label, fn, spoken: spoken || label });
    if (this.pending) { add(this.pending.label, this.pending.fn); }
    switch (this.phase) {
      case 'gate':
        if (this.unit === 'DEL' && !this.cleared) add(this.ifr ? `Request IFR clearance${dest !== this.apt ? ' to ' + dest.ident : ''}` : 'Request VFR departure', () => this.reqClearance());
        else add('Request pushback', () => this.reqPush());
        if (this.unit === 'DEL') add('Skip clearance, call ground', () => this.handoff('GND', this.apt, true));
        add('Request taxi (no pushback)', () => this.reqTaxi());
        break;
      case 'pushback': add(this.sim.tug ? 'Request taxi' : 'Pushback complete, request taxi', () => this.reqTaxi()); break;
      case 'taxi':
        add('Ready for departure', () => this.readyDep());
        add('Request a different runway', () => this.reqTaxi(true));
        break;
      case 'holding': add('Ready for departure', () => this.readyDep()); break;
      case 'lineup': case 'lineup-self': add('Ready for takeoff', () => this.readyDep()); break;
      case 'departure': add(`Check in with ${UNITS[this.unit] || 'departure'}`, () => this.checkIn()); add('Request higher', () => this.reqAlt(+1)); break;
      case 'enroute':
        add('Request higher', () => this.reqAlt(+1)); add('Request lower', () => this.reqAlt(-1));
        add('Request descent', () => this.reqDescent());
        if (!ap.fp) add('Request vectors to the nearest airport', () => this.reqVectors());
        break;
      case 'approach': add('Request ILS approach', () => this.reqApproach()); add('Request lower', () => this.reqAlt(-1)); break;
      case 'final': add('Request landing clearance', () => this.reqLanding()); add('Going around', () => this.goAround()); break;
      case 'landed': add('Clear of the runway, request taxi to the gate', () => this.reqTaxiIn()); break;
      case 'taxi-in': add('Parked at the gate', () => { this.phase = 'done'; this.clearRoute(); this.atc(`${this.short}, welcome. Have a good day.`, `${this.short}, welcome, have a good day.`); }); break;
      case 'airborne': add(`Check in with ${UNITS[this.unit]}`, () => this.checkIn()); break;
    }
    add('Request weather (ATIS)', () => this.atis());
    if (this.log.some(l => l.kind === 'atc')) add('Say again', () => { const last = [...this.log].reverse().find(l => l.kind === 'atc'); if (last) this.speak(last.text, 'atc'); });
    if (fm.onGround && this.phase !== 'gate' && this.phase !== 'done') add('Return to the gate', () => this.reqTaxiIn());
    return o.slice(0, 9);
  }
  choose(o) { this.pending = this.pending && o.fn === this.pending.fn ? null : this.pending; o.fn(); this.render(); }

  // ------------------------------------------------------------------ flows
  reqClearance() {
    const dest = this.destApt(), fp = this.sim.ap.fp;
    const init = Math.min(fp?.cruiseAlt || 5000, this.sim.spec.speeds.ceiling > 20000 ? 5000 : 3000);
    this.assignedAlt = init + Math.round(this.apt.elev / 1000) * 1000;
    this.pilot(`${this.unitName()}, ${this.spoken}, request ${this.ifr ? 'IFR clearance to ' + dest.name : 'VFR departure'}.`);
    this.cleared = true;
    const route = fp ? 'via the flight plan route' : this.ifr ? 'radar vectors' : 'as filed';
    const exp = fp ? `, expect ${sayAlt(fp.cruiseAlt)} ten minutes after departure` : '';
    setTimeout(() => {
      this.atc(`${this.spoken}, cleared to ${this.ifr && dest !== this.apt ? dest.name : 'depart'} ${route}, climb and maintain ${sayAlt(this.assignedAlt)}${exp}, departure frequency ${sayFreq(this.freq(this.apt, 'DEP'))}, squawk ${sayDigits(this.squawk)}.`,
        `${this.cs}, cleared to ${this.ifr && dest !== this.apt ? dest.ident : 'depart'} ${route}, climb ${fmtAlt(this.assignedAlt)}${fp ? `, expect ${fmtAlt(fp.cruiseAlt)} after 10 min` : ''}, departure ${fmtFreq(this.freq(this.apt, 'DEP'))}, squawk ${this.squawk}.`);
      this.sim.ap.alt = this.assignedAlt;
      this.pending = { label: 'Read back the clearance', fn: () => {
        this.pilot(`Cleared to ${this.ifr && dest !== this.apt ? dest.name : 'depart'} ${route}, climb ${sayAlt(this.assignedAlt)}, squawk ${sayDigits(this.squawk)}, ${this.short}.`);
        setTimeout(() => { this.atc(`${this.short}, readback correct. Contact ground ${sayFreq(this.freq(this.apt, 'GND') || this.freq(this.apt, 'TWR'))}.`, `${this.cs}, readback correct. Contact ground ${fmtFreq(this.freq(this.apt, 'GND') || this.freq(this.apt, 'TWR'))}.`); this.handoff('GND', this.apt, true); }, 1800);
        this.pending = null;
      } };
      this.render();
    }, 2200);
  }
  reqPush() {
    this.pilot(`${this.unitName()}, ${this.spoken}, at the gate, request pushback.`);
    // face the departure runway's end of the airport after the push
    const tail = this.pushTail();
    setTimeout(() => {
      this.atc(`${this.short}, pushback approved, tail ${tail === 'left' ? 'left' : 'right'}.`, `${this.cs}, pushback approved, tail ${tail}.`);
      this.phase = 'pushback';
      this.sim.pushback?.({ tail });
      this.onMsg('Pushing back. Release the parking brake (P) if it is set.');
    }, 1800);
  }
  // tail left turns the nose right: pick the side that points the nose toward the runway's holding point
  pushTail() {
    try {
      const L = this.airports.layout(this.apt), rwy = this.activeRwy(this.apt);
      const rw = rwy && L.runways.find(x => x.idents.includes(rwy.ident));
      const f0 = rw && rw.idents[0] === rwy.ident ? 0 : 1;
      const hold = rw && L.graph.nodes.filter(n => n.hold && n.rw === rw.i).sort((x, y) => Math.abs(x.f - f0) - Math.abs(y.f - f0))[0];
      if (hold) {
        const here = this.local(), h = this.fm.heading;
        const d = [hold.p[0] - here[0], hold.p[1] - here[1]];
        // right of the current heading -> nose should end pointing right -> tail left
        return d[0] * Math.cos(h) - d[1] * Math.sin(h) > 0 ? 'left' : 'right';
      }
    } catch {}
    return this.R() < 0.5 ? 'left' : 'right';
  }
  reqTaxi(other = false) {
    const L = this.airports.layout(this.apt), G = L.graph;
    let rwy = this.activeRwy(this.apt);
    if (other) { const ends = this.db.runwayEnds(this.apt).filter(r => r.ident !== rwy?.ident && r.surface <= 1); if (ends.length) rwy = ends[Math.floor(this.R() * ends.length)]; }
    if (!rwy) return this.atc(`${this.short}, unable, no runway available.`, 'No runway available.');
    this.rwy = rwy;
    const rw = L.runways.find(x => x.idents.includes(rwy.ident));
    const f0 = rw && rw.idents[0] === rwy.ident ? 0 : 1;
    const hold = G.nodes.filter(n => n.hold && rw && n.rw === rw.i).sort((x, y) => Math.abs(x.f - f0) - Math.abs(y.f - f0))[0];
    const here = this.nearestNode(G, this.local());
    const path = hold && here != null && findPath(G, here, hold.id, true);
    this.pilot(`${this.unitName()}, ${this.spoken}, request taxi.`);
    setTimeout(() => {
      if (!path) { this.atc(`${this.short}, taxi to runway ${sayRunway(rwy.ident)} at your discretion.`, `${this.cs}, taxi to runway ${rwy.ident} at your discretion.`); this.phase = 'taxi'; return; }
      const via = path.names.length ? path.names.join(' ') : 'the apron';
      const viaSp = path.names.map(n => n.replace(/^([A-Z])(\d*)$/, (m, a, d) => NATO[a.charCodeAt(0) - 65] + (d ? ' ' + sayDigits(d) : ''))).join(', ') || 'the apron';
      this.atc(`${this.short}, taxi to holding point ${hold.name.replace(/^([A-Z])(\d*)$/, (m, a, d) => NATO[a.charCodeAt(0) - 65] + (d ? ' ' + sayDigits(d) : ''))}, runway ${sayRunway(rwy.ident)}, via ${viaSp}. Hold short of runway ${sayRunway(rwy.ident)}.`,
        `${this.cs}, taxi to holding point ${hold.name} runway ${rwy.ident} via ${via}, hold short runway ${rwy.ident}. Your route is on the taxi map.`);
      this.phase = 'taxi'; this.holdNode = hold;
      this.drawRoute(G, path.ids, null, L, { title: `Taxi to ${hold.name} · runway ${rwy.ident}`, via: path.names.length ? 'via ' + path.names.join(', ') : 'via the apron', end: 'hold', endLabel: `${hold.name} · hold short ${rwy.ident}`, rwyIdent: rwy.ident });
      this.sim.ap.ils ||= null;
      if (!this.sim.ap.fp) this.sim.ap.hdg = Math.round(((rwy.hdg / DEG) + 360) % 360);
    }, 1800);
  }
  readyDep() {
    if (this.unit !== 'TWR') { this.handoff('TWR', this.apt, false); }
    const rwy = this.rwy || this.activeRwy(this.apt);
    this.pilot(`${this.unitName('TWR', this.apt)}, ${this.spoken}, ready for departure runway ${sayRunway(rwy.ident)}.`);
    setTimeout(() => {
      const free = this.runwayFreeForPlayer();
      if (free === true) {
        this.reserved = true; this.clearedTakeoff = true; this.phase = 'lineup';
        this.atc(`${this.short}, ${this.weather.spokenWind()}, runway ${sayRunway(rwy.ident)}, cleared for takeoff.`, `${this.cs}, ${this.weather.spokenWind()}, runway ${rwy.ident}, cleared for takeoff.`);
        this.clearRoute();
      } else {
        this.phase = 'holding';
        this.atc(`${this.short}, hold short runway ${sayRunway(rwy.ident)}, ${free}.`, `${this.cs}, hold short runway ${rwy.ident}, ${free}.`);
        this.retryT = 12;
      }
    }, 1800);
  }
  runwayFreeForPlayer() {
    for (const a of this.traffic?.list_ || []) {
      if (['takeoff', 'lineup'].includes(a.state)) return 'traffic departing';
      if (a.state === 'rollout' || a.state === 'landing') return 'traffic on the runway';
      if (a.state === 'final' && a.distThr < 4 * NM) return `traffic on ${Math.max(1, Math.round(a.distThr / NM))} mile final`;
    }
    return true;
  }
  checkIn() {
    const fm = this.fm, alt = Math.round(fm.alt / FT / 100) * 100;
    this.pilot(`${this.unitName()}, ${this.spoken}, ${fm.vs > 2 ? 'passing ' + sayAlt(alt) + ' for ' + sayAlt(this.sim.ap.alt) : 'level ' + sayAlt(alt)}.`);
    setTimeout(() => {
      const fp = this.sim.ap.fp;
      if (this.unit === 'DEP' || this.unit === 'CTR') {
        const target = this.unit === 'DEP' ? Math.min(fp?.cruiseAlt || 10000, 10000) : (fp?.cruiseAlt || Math.max(alt, 8000));
        this.assignedAlt = target;
        const next = fp?.legTo;
        this.atc(`${this.short}, radar contact, climb and maintain ${sayAlt(target)}${next ? ', proceed direct ' + next.ident.split('').map(c => /[A-Z]/.test(c) ? NATO[c.charCodeAt(0) - 65] : DIG[+c]).join(' ') : ''}.`,
          `${this.cs}, radar contact, climb ${fmtAlt(target)}${next ? ', proceed direct ' + next.ident : ''}.`);
        this.sim.ap.alt = target; this.phase = 'enroute';
      } else if (this.unit === 'APP') { this.reqApproach(true); }
      else { this.atc(`${this.short}, roger.`, `${this.cs}, roger.`); this.phase = 'enroute'; }
    }, 1800);
  }
  reqAlt(dir) {
    const cur = this.assignedAlt || Math.round(this.fm.alt / FT / 1000) * 1000;
    const step = cur >= 18000 ? 2000 : 1000;
    const want = clamp(cur + dir * step, 2000, this.sim.spec.speeds.ceiling);
    this.pilot(`${this.unitName()}, ${this.spoken}, request ${sayAlt(want)}.`);
    setTimeout(() => { this.assignedAlt = want; this.sim.ap.alt = want; this.atc(`${this.short}, ${dir > 0 ? 'climb' : 'descend'} and maintain ${sayAlt(want)}.`, `${this.cs}, ${dir > 0 ? 'climb' : 'descend'} ${fmtAlt(want)}.`); }, 1600);
  }
  reqDescent() {
    const dest = this.destApt();
    const want = Math.max(3000 + Math.round(dest.elev / 1000) * 1000, Math.min(10000, (this.assignedAlt || 10000)));
    this.pilot(`${this.unitName()}, ${this.spoken}, request descent.`);
    setTimeout(() => { this.assignedAlt = want; this.sim.ap.alt = want; this.atc(`${this.short}, descend and maintain ${sayAlt(want)}, ${dest.name} altimeter ${sayDigits(Math.round(this.weather.cfg.qnh))}.`, `${this.cs}, descend ${fmtAlt(want)}, QNH ${Math.round(this.weather.cfg.qnh)}.`); }, 1600);
  }
  reqVectors() {
    const near = this.db.near(this.fm.lat, this.fm.lon, 120 * NM).find(x => x.item.type < 2 && x.item.runways.some(r => r[6] > (this.sim.spec.L > 30 ? 6000 : 2500)));
    if (!near) return this.atc(`${this.short}, no suitable airport nearby.`, 'No suitable airport nearby.');
    const apt = near.item, rwy = this.activeRwy(apt);
    this.sim.ap.ils = { tlat: rwy.tlat, tlon: rwy.tlon, hdg: rwy.hdg, elevFt: rwy.elevFt, ident: rwy.ident, apt: apt.ident, len: rwy.len };
    const hdg = bearing(this.fm.lat, this.fm.lon, rwy.tlat, rwy.tlon) / DEG;
    this.pilot(`${this.unitName()}, ${this.spoken}, request vectors to the nearest airport.`);
    setTimeout(() => { this.sim.ap.hdg = Math.round((hdg + 360) % 360); this.atc(`${this.short}, fly heading ${sayHdg(hdg)}, vectors for ${apt.name}, runway ${sayRunway(rwy.ident)}.`, `${this.cs}, fly heading ${String(Math.round((hdg + 360) % 360)).padStart(3, '0')}, vectors ${apt.ident} runway ${rwy.ident}. ILS tuned.`); this.phase = 'approach'; this.handoff('APP', apt, true); }, 1600);
  }
  reqApproach(checkin) {
    const rwy = this.arrRwy() || this.activeRwy(this.destApt());
    if (!rwy) return;
    const apt = this.db.get(rwy.apt);
    const alt = Math.round(apt.elev / 100) * 100 + 3000;
    if (!checkin) this.pilot(`${this.unitName()}, ${this.spoken}, request ILS runway ${sayRunway(rwy.ident)}.`);
    setTimeout(() => {
      this.sim.ap.ils = { tlat: rwy.tlat, tlon: rwy.tlon, hdg: rwy.hdg, elevFt: rwy.elevFt, ident: rwy.ident, apt: rwy.apt, len: rwy.len };
      this.assignedAlt = alt; this.sim.ap.alt = alt;
      this.atc(`${this.short}, expect ILS runway ${sayRunway(rwy.ident)}, descend and maintain ${sayAlt(alt)}, cleared ILS approach runway ${sayRunway(rwy.ident)}.`, `${this.cs}, descend ${fmtAlt(alt)}, cleared ILS runway ${rwy.ident}. Shift+A arms the approach.`);
      this.phase = 'approach'; this.clearedApp = true;
    }, 1600);
  }
  reqLanding() {
    const rwy = this.arrRwy();
    if (this.unit !== 'TWR') this.handoff('TWR', this.db.get(rwy?.apt) || this.destApt(), false);
    this.pilot(`${this.unitName()}, ${this.spoken}, ${Math.max(1, Math.round(this.distToThr() / NM))} mile final runway ${sayRunway(rwy?.ident)}.`);
    setTimeout(() => {
      const busy = this.traffic?.list_.find(a => ['takeoff', 'lineup', 'rollout', 'landing'].includes(a.state));
      if (busy && this.distToThr() > 2 * NM) { this.atc(`${this.short}, continue approach, traffic on the runway.`, `${this.cs}, continue approach, traffic on the runway.`); this.retryLandT = 15; return; }
      this.clearedLand = true; this.reserved = true; this.phase = 'final';
      this.atc(`${this.short}, runway ${sayRunway(rwy?.ident)}, ${this.weather.spokenWind()}, cleared to land.`, `${this.cs}, runway ${rwy?.ident}, ${this.weather.spokenWind()}, cleared to land.`);
    }, 1600);
  }
  goAround() {
    const rwy = this.arrRwy();
    this.pilot(`${this.short}, going around.`);
    this.clearedLand = false; this.reserved = false;
    setTimeout(() => { const alt = Math.round(this.unitApt.elev / 100) * 100 + 3000; this.assignedAlt = alt; this.sim.ap.alt = alt; this.atc(`${this.short}, roger, fly runway heading, climb and maintain ${sayAlt(alt)}.`, `${this.cs}, fly runway heading, climb ${fmtAlt(alt)}.`); this.phase = 'approach'; if (rwy) this.sim.ap.hdg = Math.round((rwy.hdg / DEG + 360) % 360); }, 1500);
  }
  reqTaxiIn() {
    const apt = this.nearestApt();
    if (!apt) return;
    if (this.unit !== 'GND') this.handoff('GND', apt, true);
    const L = this.airports.layout(apt), G = L.graph;
    const taken = new Set((this.traffic?.list_ || []).filter(a => a.stand).map(a => a.stand));
    const free = L.stands.filter(s => !taken.has(s) && !s.taken);
    const stand = free.filter(s => standFits(s, this.sim.spec)).sort(() => this.R() - 0.5)[0] || free.sort((a, b) => b.maxSpan - a.maxSpan)[0] || L.stands[0];
    const here = this.nearestNode(G, L.P.toLocal(this.fm.lat, this.fm.lon), true);
    const path = stand && here != null && findPath(G, here, stand.node, false);
    this.pilot(`${this.unitName()}, ${this.spoken}, clear of the runway, request taxi to the gate.`);
    setTimeout(() => {
      this.reserved = false;
      if (!path) { this.atc(`${this.short}, taxi to parking at your discretion.`, `${this.cs}, taxi to parking at your discretion.`); this.phase = 'taxi-in'; return; }
      if (stand) stand.taken = 'player';
      this.atc(`${this.short}, taxi to stand ${stand.name.split('').map(c => /[A-Z]/.test(c) ? NATO[c.charCodeAt(0) - 65] : DIG[+c]).join(' ')} via ${path.names.join(', ') || 'the apron'}.`, `${this.cs}, taxi to stand ${stand.name} via ${path.names.join(' ') || 'the apron'}. Your route is on the taxi map.`);
      this.drawRoute(G, path.ids.slice(0, -1), standPose(stand, this.sim.spec).p, L, { title: `Taxi to stand ${stand.name}`, via: path.names.length ? 'via ' + path.names.join(', ') : 'via the apron', end: 'stand', endLabel: `Stand ${stand.name}` });
      this.phase = 'taxi-in';
    }, 1600);
  }
  atis() {
    const apt = this.nearestApt() || this.apt, w = this.weather.cfg;
    const rwy = this.activeRwy(apt);
    const letter = NATO[(new Date().getUTCHours()) % 26];
    const cl = w.clouds.length ? w.clouds.map(l => `${{ few: 'few', sct: 'scattered', bkn: 'broken', ovc: 'overcast' }[l.cover]} ${sayAlt(l.baseFt)}`).join(', ') : 'sky clear';
    const spoken = `${apt.name} information ${letter}. ${this.weather.spokenWind()}, visibility ${w.visKm >= 10 ? 'one zero kilometers or more' : sayDigits(Math.round(w.visKm * 1000)) + ' meters'}, ${cl}, temperature ${sayDigits(Math.round(w.tempC))}, QNH ${sayDigits(Math.round(w.qnh))}. Landing and departing runway ${sayRunway(rwy?.ident)}.`;
    this.push('atc', `ATIS ${apt.ident} ${letter}: ${metarOf(apt.ident, w)}, runway ${rwy?.ident}`, `${apt.ident} ATIS`);
    this.speak(spoken, 'atc'); this.render();
  }
  handoff(unit, apt, silent) {
    this.unit = unit; this.unitApt = apt;
    if (!silent) this.push('sys', `Tuned ${this.unitName()} ${fmtFreq(this.freq(apt, unit))}`, '');
    this.render();
  }
  nearestApt() { return this.db.near(this.fm.lat, this.fm.lon, 15000)[0]?.item || null; }
  nearestNode(G, p, allowRunway = false) {
    let best = null, bd = Infinity;
    for (const n of G.nodes) { if (n.runway && !allowRunway) continue; const d = Math.hypot(n.p[0] - p[0], n.p[1] - p[1]); if (d < bd) { bd = d; best = n.id; } }
    return best;
  }
  // the cleared route goes on the taxi chart (no line painted on the ground)
  drawRoute(G, ids, last, L, info) {
    this.clearRoute();
    const pts = ids.map(id => G.nodes[id].p), segNames = [];
    for (let i = 1; i < ids.length; i++) {
      const a = ids[i - 1], b = ids[i];
      segNames.push(G.edges.find(e => (e.a === a && e.b === b) || (e.a === b && e.b === a))?.name || '');
    }
    if (last) { pts.push(last); segNames.push('STAND'); }
    if (pts.length < 2) return;
    this.taxiMap = new TaxiMap(this.root, L, { ...info, pts, segNames }, () => ({ lat: this.fm.lat, lon: this.fm.lon, heading: this.fm.heading }));
  }
  clearRoute() { this.taxiMap?.destroy(); this.taxiMap = null; }

  // ------------------------------------------------------------------ monitoring
  update(dt) {
    if (!dt) return;
    const fm = this.fm, agl = fm.agl / FT, altFt = fm.alt / FT;
    this.checkT -= dt;
    if (this.retryT !== undefined && (this.retryT -= dt) <= 0 && this.phase === 'holding') { this.retryT = undefined; if (this.runwayFreeForPlayer() === true) { const r = this.rwy; this.reserved = true; this.clearedTakeoff = true; this.phase = 'lineup'; this.atc(`${this.short}, runway ${sayRunway(r.ident)}, ${this.weather.spokenWind()}, cleared for takeoff.`, `${this.cs}, runway ${r.ident}, cleared for takeoff.`); this.clearRoute(); } else this.retryT = 10; }
    if (this.retryLandT !== undefined && (this.retryLandT -= dt) <= 0) { this.retryLandT = undefined; if (this.phase === 'final' || this.phase === 'approach') this.reqLanding(); }
    if (this.checkT > 0) return;
    this.checkT = 1;
    // pushback finished
    if (this.phase === 'pushback' && !this.sim.tug) this.pending = null;
    // runway incursion and unauthorised takeoff
    const onRwy = fm.onGround && this.sim.runwayAt?.(fm.lat, fm.lon);
    if (onRwy && !this.clearedTakeoff && !this.clearedLand && ['gate', 'pushback', 'taxi', 'holding', 'taxi-in'].includes(this.phase) && !this.warned.incursion && fm.gs > 1) {
      this.warned.incursion = true;
      this.handoff('TWR', this.apt, true);
      this.atc(`${this.short}, stop immediately, you entered runway ${sayRunway(onRwy.ident)} without a clearance!`, `${this.cs}, STOP, you entered runway ${onRwy.ident} without a clearance.`);
      setTimeout(() => { this.warned.incursion = false; }, 60000);
    }
    // takeoff -> departure
    if (!fm.onGround && fm.wasAirborne !== false && agl > 400 && ['lineup', 'lineup-self', 'holding', 'taxi'].includes(this.phase)) {
      if (!this.clearedTakeoff && this.phase !== 'lineup-self') this.atc(`${this.short}, you departed without a takeoff clearance. Contact departure.`, `${this.cs}, you departed without a takeoff clearance.`, { quiet: false });
      this.reserved = false; this.clearedTakeoff = false;
      this.phase = 'climb-out';
    }
    if (this.phase === 'climb-out' && agl > 1500) {
      this.atc(`${this.short}, contact departure ${sayFreq(this.freq(this.apt, 'DEP'))}, good day.`, `${this.cs}, contact departure ${fmtFreq(this.freq(this.apt, 'DEP'))}.`);
      this.handoff('DEP', this.apt, true); this.phase = 'departure';
    }
    // departure -> center
    if (this.phase === 'enroute' && this.unit === 'DEP' && altFt > 9000) {
      this.centerName = (this.destApt()?.city || '').split(/[\/,(]/)[0] && this.apt.city?.split(/[\/,(]/)[0];
      this.atc(`${this.short}, contact center ${sayFreq(this.freq(null, 'CTR'))}.`, `${this.cs}, contact center ${fmtFreq(this.freq(null, 'CTR'))}.`);
      this.handoff('CTR', this.apt, true); this.phase = 'departure';
    }
    // descent and approach handoffs on a flight plan
    const fp = this.sim.ap.fp;
    if (fp && ['enroute', 'departure'].includes(this.phase) && this.unit === 'CTR') {
      const dtg = fp.distToGo(fm.lat, fm.lon) / NM;
      const tod = (altFt - (fp.arrRwy?.elevFt || 0)) / 1000 * 3 + 15;
      if (dtg < tod && !this.descentGiven) { this.descentGiven = true; this.reqDescentAuto(); }
    }
    const arr = this.arrRwy();
    const dThr = arr ? distance(fm.lat, fm.lon, arr.tlat, arr.tlon) / NM : Infinity;
    if (!fm.onGround && ['enroute', 'departure'].includes(this.phase) && dThr < 35 && this.unit !== 'APP' && this.unit !== 'TWR' && altFt - (arr?.elevFt || 0) > 1500) {
      const apt = this.db.get(arr.apt);
      this.atc(`${this.short}, contact ${apt.name} approach ${sayFreq(this.freq(apt, 'APP'))}.`, `${this.cs}, contact ${apt.ident} approach ${fmtFreq(this.freq(apt, 'APP'))}.`);
      this.handoff('APP', apt, true); this.phase = 'approach';
    }
    if (!fm.onGround && (this.phase === 'approach' || this.phase === 'airborne') && dThr < 9 && (this.sim.ap.lat === 'LOC' || Math.abs(wrapPi(fm.heading - (arr?.hdg || 0))) < 30 * DEG)) {
      const apt = this.db.get(arr.apt);
      this.atc(`${this.short}, contact ${apt.name} tower ${sayFreq(this.freq(apt, 'TWR'))}.`, `${this.cs}, contact tower ${fmtFreq(this.freq(apt, 'TWR'))}.`);
      this.handoff('TWR', apt, true); this.phase = 'final';
    }
    // altitude deviation
    if (this.assignedAlt && !fm.onGround && ['enroute', 'approach'].includes(this.phase) && Math.abs(altFt - this.assignedAlt) > 400 && Math.abs(fm.vs) < 2 && !this.warned.alt) {
      this.warned.alt = true; this.atc(`${this.short}, check altitude, maintain ${sayAlt(this.assignedAlt)}.`, `${this.cs}, check altitude, maintain ${fmtAlt(this.assignedAlt)}.`);
      setTimeout(() => { this.warned.alt = false; }, 90000);
    }
    // landed without clearance
    if (fm.onGround && this.phase === 'final' && fm.wasAirborne === false && !this.landNoted) {
      this.landNoted = true;
      if (!this.clearedLand) this.atc(`${this.short}, you landed without a landing clearance.`, `${this.cs}, you landed without clearance.`, { quiet: false });
    }
    if (this.phase === 'final' && fm.onGround && fm.gs < 35 * KT && fm.groundTime > 5) {
      this.phase = 'landed';
      this.atc(`${this.short}, vacate the runway when able, contact ground ${sayFreq(this.freq(this.unitApt, 'GND') || this.freq(this.unitApt, 'TWR'))}.`, `${this.cs}, vacate when able, contact ground.`);
    }
    if (this.phase === 'landed' && !this.sim.runwayAt?.(fm.lat, fm.lon)) this.reserved = false;
    if (this.open) this.renderOptions();
  }
  reqDescentAuto() {
    const dest = this.destApt();
    const want = Math.round(dest.elev / 1000) * 1000 + 6000;
    this.assignedAlt = want;
    this.atc(`${this.short}, descend and maintain ${sayAlt(want)}, ${dest.name} QNH ${sayDigits(Math.round(this.weather.cfg.qnh))}.`, `${this.cs}, descend ${fmtAlt(want)}, QNH ${Math.round(this.weather.cfg.qnh)}.`);
    this.sim.ap.alt = want;
  }
  onTouchdown() { this.landNoted = false; if (this.phase === 'approach') this.phase = 'final'; }

  // ------------------------------------------------------------------ UI
  render() {
    if (!this.open) return;
    this.el.innerHTML = `<header><div class="freq"><b>${esc(this.unitName())}</b><span>${fmtFreq(this.freq(this.unitApt, this.unit) || 122.8)}</span></div><div class="cs">${esc(this.cs)} · squawk ${this.squawk}</div><button class="close" aria-label="Close radio">×</button></header>
      <ol class="log">${this.log.slice(-12).map(l => `<li class="${l.kind}"><span>${esc(l.who)}</span>${esc(l.text)}</li>`).join('')}</ol>
      <div class="opts"></div>
      ${this.recOk ? `<div class="ptt"><button class="talk" aria-label="Hold to talk">Hold to talk <kbd>V</kbd></button><span class="ptt-live">Say a request, or press its number.</span></div>`
        : '<p class="ptt">Press a number or click a request. Speaking to ATC needs Chrome, Edge or Safari.</p>'}`;
    this.el.querySelector('.close').onclick = () => this.toggle(false);
    const talk = this.el.querySelector('.talk');
    if (talk) {
      talk.onpointerdown = e => { e.preventDefault(); talk.setPointerCapture?.(e.pointerId); this.talkStart(); };
      talk.onpointerup = talk.onpointercancel = () => this.talkStop();
    }
    const log = this.el.querySelector('.log'); log.scrollTop = log.scrollHeight;
    this.renderOptions();
  }
  renderOptions() {
    const box = this.el.querySelector('.opts'); if (!box) return;
    const opts = this.options();
    const key = opts.map(o => o.label).join('|');
    if (key === this.optKey && box.children.length) return;
    this.optKey = key;
    box.innerHTML = opts.map((o, i) => `<button data-i="${i}"><kbd>${i + 1}</kbd>${esc(o.label)}</button>`).join('');
    box.querySelectorAll('button').forEach(b => b.onclick = () => this.choose(opts[+b.dataset.i]));
  }
  // push to talk: hold V (or the talk button) and say a request. Chrome, Edge and Safari have speech
  // recognition (Chrome's and Edge's go through an online service); Firefox does not.
  setupVoiceInput() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    this.recOk = !!SR;
    if (!SR) return;
    let active = false, heard = '', stopT = 0;
    const show = text => { const el = this.el.querySelector('.ptt-live'); if (el) el.textContent = text; };
    this.talkStart = () => {
      if (!this.open) this.toggle(true);
      clearTimeout(stopT);
      if (active) return;
      active = true; heard = '';
      const rec = this.rec = new SR();
      rec.lang = 'en-US'; rec.interimResults = true; rec.continuous = true; rec.maxAlternatives = 3;
      rec.onresult = e => {
        heard = [...e.results].map(r => r[0].transcript).join(' ').trim();
        show(heard ? `\u201c${heard}\u201d` : 'Listening\u2026');
        this.alts = [...e.results].filter(r => r.isFinal).flatMap(r => [...r].map(x => x.transcript));
      };
      rec.onend = () => {
        active = false; this.el.classList.remove('talking');
        const said = [heard, ...(this.alts || [])].filter(Boolean);
        this.alts = null;
        if (said.length) this.understand(said);
        this.audio?.radio?.('release');
      };
      rec.onerror = e => {
        active = false; this.el.classList.remove('talking');
        const why = {
          'not-allowed': 'The microphone is blocked. Allow it for this site (the icon in the address bar), then hold V again.',
          'service-not-allowed': 'The microphone is blocked. Allow it for this site (the icon in the address bar), then hold V again.',
          'audio-capture': 'No microphone was found.',
          'network': 'Speech recognition needs an internet connection in this browser. Press a number instead.',
          'no-speech': 'Nothing was heard. Hold V while you speak, then let go.',
        }[e.error];
        if (why) { this.push('sys', why, ''); this.render(); }
      };
      try { rec.start(); this.el.classList.add('talking'); show('Listening\u2026'); this.audio?.radio?.('key'); }
      catch { active = false; }
    };
    // a short delay after letting go, so the end of the sentence is not cut off
    this.talkStop = () => { clearTimeout(stopT); stopT = setTimeout(() => { try { this.rec?.stop(); } catch {} }, 350); };
    const typing = t => t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    addEventListener('keydown', this.pttDown = e => {
      if (e.code !== 'KeyV' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (!e.repeat) this.talkStart();
    }, true);
    addEventListener('keyup', this.pttUp = e => { if (e.code === 'KeyV') this.talkStop(); }, true);
  }
  // match what was said against the requests on offer
  understand(said) {
    const opts = this.options();
    if (!opts.length) return;
    const norm = t => ' ' + t.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ') + ' ';
    // "option two", "number 3"
    const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
    for (const t of said) {
      const m = /(?:option|number|request) (one|two|three|four|five|six|seven|eight|nine|[1-9]) ?$/.exec(norm(t).trim());
      if (m) { const o = opts[(NUM[m[1]] || +m[1]) - 1]; if (o) { this.choose(o); return; } }
    }
    let best = null, bs = 0;
    for (const o of opts) {
      const want = intents(o.label.replace(/\(.*?\)/g, ''));
      if (!want.length) continue;
      for (const t of said) {
        const got = intents(t);
        const hit = want.filter(w => got.includes(w)).length;
        const sc = hit / want.length + hit * 0.01; // more matched words wins a tie
        if (sc > bs) { bs = sc; best = o; }
      }
    }
    // a readback is accepted from its usual words alone
    const rb = opts.find(o => /read back/i.test(o.label));
    if (rb && said.some(t => /cleared|squawk|read ?back|wilco|roger|climb|maintain/.test(norm(t)))) { best = rb; bs = 1; }
    if (best && bs >= 0.5) this.choose(best);
    else { this.push('sys', `Not understood: \u201c${said[0]}\u201d. Say one of the requests, for example \u201c${opts[0].label}\u201d, or press its number.`, ''); this.render(); }
  }
}
