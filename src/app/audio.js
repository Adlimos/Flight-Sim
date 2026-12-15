// Sound. Recorded engine, airframe, cockpit and GPWS sounds from FlightGear aircraft (GPL v2,
// see public/sounds/CREDITS.md), layered and crossfaded the way FlightGear's sound configuration
// does it: each engine is a set of loops whose volume and pitch follow N1/N2, with separate sets
// for the flight deck and outside (front, rear, close and distant). AI traffic gets the same
// engine model as positioned 3D sources around the camera, with distance, air absorption and
// Doppler, so the airport sounds busy while you sit at the gate.
import { clamp, KT, FT, DEG } from '../sim/math.js';

const BASE = './sounds/';
const R_EARTH = 6371000;
// piecewise-linear table, clamped at both ends (FlightGear <table> semantics)
const tab = (pts, x) => {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (x <= pts[i][0]) { const [a, va] = pts[i - 1], [b, vb] = pts[i]; return va + (vb - va) * (x - a) / (b - a); }
  return pts[pts.length - 1][1];
};
// FlightGear's CFM56 curves (Systems/cfm56-sound.xml of the A320-family), by N1 or "fake N2"
const CURVE = {
  // outside
  idleV: [[12, 0], [14, 0.01], [18.9, 0.9], [41.7, 0.31], [70, 0.018], [99.8, 0]], idleP: [[18.9, 1], [42.5, 1.5]],
  idleRV: [[12, 0], [14, 0.01], [18.9, 1], [41.7, 0.41], [55, 0.24], [57.2, 0.1], [70, 0.018], [99.8, 0]],
  idleCV: [[12, 0], [14, 0.01], [18.9, 1], [41.7, 0.41], [70, 0.018], [99.8, 0]],
  spoolV: [[31, 0], [60, 0.6], [76, 0.63], [91, 0.55], [95, 0.2]], spoolP: [[31, 0.63], [95, 2]],
  rumbleV: [[60, 0], [90, 0.25], [100, 0.83]], rumbleP: [[60, 0.5], [100, 1]],
  rumbleDV: [[62, 0], [74, 0.05], [88, 0.55], [90, 0.8], [94, 0.83], [99, 0.85]],
  buzzV: [[75, 0], [82, 0.6], [87, 0.8], [90, 0.83], [95, 0.85]], buzzP: [[31, 0.315], [95, 1]],
  revV: [[30, 0], [70, 0.8], [100, 0.995]], revP: [[60, 0.3], [90, 1]],
  // flight deck
  cIdleV: [[12, 0], [18.9, 0.9], [41.7, 0.673], [55, 0.297], [57.2, 0.042], [70, 0]], cIdleP: [[18.9, 1.1], [42.5, 1.65]],
  cIdle2V: [[12, 0], [18.9, 0], [41.7, 0.62], [55, 0.964], [57.2, 1], [83, 0.18]], cIdle2P: [[58, 1], [82.5, 1.5]],
  cSpoolV: [[31, 0], [50, 0.07], [69, 0.98], [76.4, 0.886], [88, 0.172]], cSpoolP: [[31, 0.63], [95, 2]],
  cHumV: [[20, 0], [41.7, 0.005], [55, 0.02], [57.2, 0.09], [65, 0.8], [75, 0]], cHumP: [[58, 1], [82, 1.5]],
  cLowV: [[31, 0], [50, 0.464], [69, 0.24], [76.4, 0.205], [88, 0.043]],
  cCombV: [[59, 0], [62, 0.4], [74, 0.128], [78, 0.056], [84, 0.056], [94.4, 0.04]], cCombP: [[60, 1], [100, 2]],
  cComb2V: [[62, 0], [74, 0.013], [78, 0.4025], [84, 0.98], [94.4, 1]], cComb2P: [[60, 0.5], [100, 1]],
  cBuzzV: [[75, 0], [80, 0.894], [87, 0.995], [89, 1], [95, 0.936]],
};
// distance attenuation: OpenAL's inverse-distance-clamped model (what FlightGear uses)
const att = (d, ref) => ref / Math.max(d, ref);

// ------------------------------------------------------------------ voices
// a looping sample with smoothed volume and pitch; its source only runs while it is audible
class Loop {
  constructor(au, name, out) {
    this.au = au; this.name = name; this.g = au.ctx.createGain(); this.g.gain.value = 0; this.g.connect(out);
    this.src = null; this.vol = 0; this.rate = 1; this.quiet = 0;
  }
  set(vol, rate = 1, tc = 0.12) {
    const au = this.au, t = au.ctx.currentTime;
    vol = vol > 1e-4 ? vol : 0; rate = clamp(rate, 0.1, 4);
    if (vol > 0 && !this.src) {
      const b = au.buf(this.name); if (!b) return;
      const s = this.src = au.ctx.createBufferSource(); s.buffer = b.buffer; s.loop = true;
      const [ls, len] = b.loop || [0, b.buffer.duration];
      s.loopStart = ls; s.loopEnd = ls + len;
      s.playbackRate.value = rate; s.connect(this.g);
      s.start(t, ls + Math.random() * len); // random phase: two engines on the same sample do not comb
      this.g.gain.setValueAtTime(0, t);
    }
    if (!this.src) return;
    this.g.gain.setTargetAtTime(vol, t, tc);
    this.src.playbackRate.setTargetAtTime(rate, t, tc);
    this.vol = vol; this.rate = rate;
    // stop after two seconds of silence
    if (vol === 0) { if ((this.quiet += 1) > 120) this.stop(); } else this.quiet = 0;
  }
  stop() { try { this.src?.stop(); } catch {} this.src?.disconnect(); this.src = null; this.quiet = 0; }
  dispose() { this.stop(); this.g.disconnect(); }
}

// a sound source in the world: panner + air absorption, positioned relative to the listener
class Emitter {
  constructor(au, bus) {
    const C = au.ctx;
    this.au = au;
    this.in = C.createGain();
    this.lp = C.createBiquadFilter(); this.lp.type = 'lowpass'; this.lp.frequency.value = 18000; this.lp.Q.value = 0.5;
    this.pan = C.createPanner(); Object.assign(this.pan, { panningModel: 'equalpower', distanceModel: 'linear', rolloffFactor: 0, refDistance: 1, maxDistance: 1e6 });
    this.in.connect(this.lp); this.lp.connect(this.pan); this.pan.connect(bus);
    this.d = null; this.vr = 0;
  }
  // rel: [east, north, up] metres from the listener; returns the Doppler factor
  place(rel, dt) {
    const t = this.au.ctx.currentTime, p = this.pan;
    const d = Math.hypot(rel[0], rel[1], rel[2]);
    // the Web Audio listener sits at the origin: x east, y up, z south
    if (p.positionX) { p.positionX.setTargetAtTime(rel[0], t, 0.03); p.positionY.setTargetAtTime(rel[2], t, 0.03); p.positionZ.setTargetAtTime(-rel[1], t, 0.03); }
    else p.setPosition(rel[0], rel[2], -rel[1]);
    // air absorption: high frequencies fade with distance
    this.lp.frequency.setTargetAtTime(clamp(19000 * Math.exp(-d / 900), 900, 19000), t, 0.1);
    // closing speed from the change in distance, smoothed; Doppler on the pitch
    if (this.d != null && dt > 0) this.vr += ((this.d - d) / dt - this.vr) * Math.min(1, dt * 3);
    this.d = d;
    return clamp(343 / (343 - clamp(this.vr, -150, 150)), 0.7, 1.45);
  }
  dispose() { this.in.disconnect(); this.lp.disconnect(); this.pan.disconnect(); }
}

// CFM56 outside: FlightGear's external layers, weighted by where the listener is (front/rear of
// the engines, near/far) with each layer's own reference distance
class JetOutside {
  constructor(au, out) {
    const L = n => new Loop(au, 'jet/' + n, out);
    this.l = { idle: L('x-idle'), idleR: L('x-idle-rear'), idleD: L('x-idle-dist'), idleC: L('x-idle-close'), spool: L('x-spool'), low: L('x-lowspool'),
      buzz: L('x-buzz'), buzzD: L('x-buzz-dist'), rumble: L('x-rumble'), rumbleD: L('x-rumble-dist'), rev: L('x-reverse') };
  }
  // n1, fake N2 (FG's), reverser 0..1, d metres, front 0..1 (listener ahead of the engines), k overall gain, pitch factor
  set(n1, n2, rev, d, front, k, pf, size = 1) {
    const l = this.l, rear = 1 - front, C = CURVE;
    const ip = tab(C.idleP, n1) * pf, sp = tab(C.spoolP, n1) * pf, bp = tab(C.buzzP, n1) * pf, rp = tab(C.rumbleP, n2) * pf;
    // bigger engines sound lower
    const lo = size > 1.3 ? 0.86 : size < 0.8 ? 1.1 : 1;
    l.idle.set(k * tab(C.idleV, n1) * (0.35 + 0.65 * front) * att(d, 90), ip * lo);
    l.idleR.set(k * tab(C.idleRV, n1) * rear * att(d, 90), ip * lo);
    l.idleC.set(k * tab(C.idleCV, n1) * 0.6 * att(d, 30) * clamp(1 - d / 120, 0, 1), ip * lo);
    l.idleD.set(k * tab(C.idleV, n1) * 0.7 * att(d, 500) * clamp((d - 150) / 400, 0, 1), ip * lo);
    l.spool.set(k * tab(C.spoolV, n1) * (0.3 + 0.7 * front) * att(d, 90), sp * lo);
    l.low.set(k * tab(C.spoolV, n1) * 0.5 * att(d, 200) * clamp((d - 80) / 300, 0, 1), sp * lo);
    l.buzz.set(k * tab(C.buzzV, n1) * (0.25 + 0.75 * front) * att(d, 90), bp * lo);
    l.buzzD.set(k * tab(C.buzzV, n1) * 0.8 * att(d, 250) * clamp((d - 100) / 300, 0, 1), bp * lo);
    l.rumble.set(k * tab(C.rumbleV, n2) * (0.4 + 0.6 * rear) * att(d, 120), rp * lo);
    l.rumbleD.set(k * tab(C.rumbleDV, n1) * (0.5 + 0.5 * rear) * att(d, 1000) * clamp((d - 100) / 500, 0.15, 1), rp * lo);
    l.rev.set(k * rev * tab(C.revV, n2) * att(d, 500) * 0.8, tab(C.revP, n2) * pf * lo);
  }
  dispose() { for (const x of Object.values(this.l)) x.dispose(); }
}
// CFM56 on the flight deck
class JetInside {
  constructor(au, out) {
    const L = n => new Loop(au, 'jet/' + n, out);
    this.l = { idle: L('c-idle'), idle2: L('c-idle2'), spool: L('c-spool'), hum: L('c-hum'), low: L('c-lowspool'), comb: L('c-comb'), comb2: L('c-comb-full'), buzz: L('c-buzz'), rev: L('c-reverse') };
  }
  set(n1, n2, rev, k, size = 1) {
    const l = this.l, C = CURVE, lo = size > 1.3 ? 0.88 : size < 0.8 ? 1.12 : 1;
    l.idle.set(k * tab(C.cIdleV, n1), tab(C.cIdleP, n1) * lo);
    l.idle2.set(k * tab(C.cIdle2V, n2), tab(C.cIdle2P, n2) * lo);
    l.spool.set(k * tab(C.cSpoolV, n1), tab(C.cSpoolP, n1) * lo);
    l.hum.set(k * tab(C.cHumV, n2), tab(C.cHumP, n2) * lo);
    l.low.set(k * tab(C.cLowV, n1), tab(C.cSpoolP, n1) * lo);
    l.comb.set(k * tab(C.cCombV, n2), tab(C.cCombP, n2) * lo);
    l.comb2.set(k * tab(C.cComb2V, n2), tab(C.cComb2P, n2) * lo);
    l.buzz.set(k * tab(C.cBuzzV, n1), tab(C.buzzP, n1) * lo);
    l.rev.set(k * rev * tab(C.revV, n2), tab(C.revP, n2) * lo);
  }
  dispose() { for (const x of Object.values(this.l)) x.dispose(); }
}
// turboprop (King Air recordings): core whine by N2, propeller by power and rpm
class Turboprop {
  constructor(au, out) { this.run = new Loop(au, 'prop/tp-running', out); this.prop = new Loop(au, 'prop/tp-propeller', out); }
  set(n2, pfrac, rpm, k, pf = 1, inside = false) {
    const on = n2 > 5;
    this.run.set(on ? k * clamp(n2 / 62, 0, 1) * (0.55 + 0.3 * pfrac) * (inside ? 0.7 : 1) : 0, (0.45 + 0.6 * n2 / 100) * pf);
    this.prop.set(rpm > 200 ? k * (0.25 + 0.75 * pfrac) * clamp(rpm / 1200, 0, 1) * (inside ? 0.6 : 0.9) : 0, (0.55 + 0.5 * rpm / 1700) * pf);
  }
  dispose() { this.run.dispose(); this.prop.dispose(); }
}
// piston (c172p recording): one loop, pitch by rpm like FlightGear's c172p
class Piston {
  constructor(au, out) { this.eng = new Loop(au, 'prop/p-engine', out); }
  set(rpm, pfrac, k, pf = 1) {
    this.eng.set(rpm > 10 ? k * clamp(rpm * 0.000294 + 0.206, 0.5, 0.95) * (0.75 + 0.25 * pfrac) : 0, Math.max(0.2, rpm * 0.000435) * pf, 0.06);
  }
  dispose() { this.eng.dispose(); }
}

// ------------------------------------------------------------------ the mixer
export class Audio {
  constructor() {
    this.ctx = null; this.vol = 0.7; this.callouts = true;
    this.lastRa = 9999; this.said = new Set();
    this.bufs = new Map(); this.manifest = null; this.ai = new Map();
    this.prevPhase = []; this.prevFlap = 0; this.prevGear = null; this.t = 0;
  }
  start() {
    if (this.ctx) { this.ctx.resume(); return; }
    const C = this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    // master -> gentle limiter -> speakers
    this.master = C.createGain(); this.master.gain.value = this.vol;
    const lim = C.createDynamicsCompressor(); Object.assign(lim, {}); lim.threshold.value = -10; lim.knee.value = 8; lim.ratio.value = 4; lim.attack.value = 0.005; lim.release.value = 0.25;
    this.master.connect(lim); lim.connect(C.destination);
    const bus = g => { const n = C.createGain(); n.gain.value = g; n.connect(this.master); return n; };
    // outside sounds reach the flight deck muffled through the hull
    this.worldOut = bus(1);
    this.hull = C.createBiquadFilter(); this.hull.type = 'lowpass'; this.hull.frequency.value = 20000; this.hull.Q.value = 0.4;
    this.worldIn = C.createGain(); this.worldIn.gain.value = 1; this.worldIn.connect(this.hull); this.hull.connect(this.worldOut);
    this.inside = bus(1);   // flight-deck engine, wind, roll, air conditioning
    this.ui = bus(0.9);     // cockpit clicks, chimes, GPWS, radio
    this.load();
    // the player's aircraft: an emitter outside (so it pans as you orbit), plus the flight deck set
    this.me = { em: new Emitter(this, this.worldIn) };
    this.loops = {};
    const L = (n, out) => new Loop(this, n, out);
    Object.assign(this.loops, {
      windIn: L('fx/wind-cockpit', this.inside), windOut: L('jet/x-windrush', this.me.em.in), aircond: L('fx/aircond', this.inside),
      rollIn: L('fx/roll-cockpit', this.inside), roll: L('fx/roll', this.me.em.in), rollLight: L('fx/roll-light', this.me.em.in),
      flap: L('fx/flap-motor', this.inside), flapLight: L('fx/flaps-light', this.inside), apu: L('fx/apu', this.me.em.in), ptu: L('fx/ptu', this.inside),
      push: L('fx/pushback', this.me.em.in), rain: L('fx/rain', this.worldOut), rainIn: L('fx/rain-windshield', this.inside),
      stallHorn: L('fx/stall-horn', this.ui), crc: L('ck/crc', this.ui),
    });
    this.noise = (() => { const b = C.createBuffer(1, C.sampleRate, C.sampleRate), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; return b; })();
  }
  // between flights: drop every voice (the next aircraft may be a different type)
  reset() {
    if (!this.ctx) return;
    const me = this.me;
    for (const k of ['jetOut', 'jetIn', 'tp', 'pis', 'ab']) { me[k]?.dispose(); me[k] = null; }
    for (const l of Object.values(this.loops)) l.set(0, 1, 0.02);
    for (const [, v] of this.ai) { v.eng.dispose(); v.apuL?.dispose(); v.rollL.dispose(); v.em.dispose(); }
    this.ai.clear(); this.prevPhase = []; this.prevGear = null; this.said.clear(); this.stallOn = false;
    this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
  }
  // the title screen and pause: silence everything
  suspend() { if (this.ctx) this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08); }
  async load() {
    try {
      this.manifest = await (await fetch(BASE + 'sounds.json')).json();
      await Promise.all(Object.keys(this.manifest).map(async n => {
        try {
          const ab = await (await fetch(BASE + n + '.mp3')).arrayBuffer();
          const buffer = await new Promise((ok, no) => this.ctx.decodeAudioData(ab, ok, no));
          this.bufs.set(n, { buffer, loop: this.manifest[n].loop });
        } catch (e) { console.warn('sound', n, e); }
      }));
    } catch (e) { console.warn('sounds', e); }
  }
  buf(n) { return this.bufs.get(n); }
  // a one-shot sample; returns the source (or null if it has not loaded yet)
  shot(name, vol = 1, { out = this.ui, rate = 1, when = 0 } = {}) {
    const b = this.ctx && this.buf(name); if (!b) return null;
    const C = this.ctx, s = C.createBufferSource(), g = C.createGain();
    s.buffer = b.buffer; s.playbackRate.value = rate; g.gain.value = vol;
    s.connect(g); g.connect(out); s.start(C.currentTime + when);
    s.onended = () => { s.disconnect(); g.disconnect(); };
    return s;
  }
  beep(freq, dur, type = 'square', vol = 0.15, when = 0) {
    if (!this.ctx) return;
    const C = this.ctx, o = C.createOscillator(), g = C.createGain();
    o.type = type; o.frequency.value = freq; g.gain.value = 0;
    const t = C.currentTime + when;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.01); g.gain.setValueAtTime(vol, t + dur - 0.02); g.gain.linearRampToValueAtTime(0, t + dur);
    o.connect(g); g.connect(this.ui); o.start(t); o.stop(t + dur + 0.05);
  }
  // band-passed noise burst (radio squelch)
  hiss(dur, vol, f = 2200, when = 0) {
    if (!this.ctx) return;
    const C = this.ctx, s = C.createBufferSource(), fl = C.createBiquadFilter(), g = C.createGain(), t = C.currentTime + when;
    s.buffer = this.noise; fl.type = 'bandpass'; fl.frequency.value = f; fl.Q.value = 0.9;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.008); g.gain.setValueAtTime(vol, t + dur * 0.6); g.gain.linearRampToValueAtTime(0, t + dur);
    s.connect(fl); fl.connect(g); g.connect(this.ui); s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.02);
    s.onended = () => { s.disconnect(); fl.disconnect(); g.disconnect(); };
  }
  // radio: a squelch break when a transmission starts, a squelch tail when it ends, a mic click
  radio(kind, who) {
    if (!this.ctx) return;
    if (kind === 'open') { this.hiss(0.09, who === 'pilot' ? 0.05 : 0.11); this.beep(1400, 0.015, 'square', 0.03); }
    else if (kind === 'close') { this.hiss(who === 'pilot' ? 0.06 : 0.16, who === 'pilot' ? 0.04 : 0.12, 2600, 0.02); }
    else if (kind === 'press') this.shot('ck/pushbutton', 0.5);
    else if (kind === 'release') { this.shot('ck/pushbutton', 0.4); this.hiss(0.05, 0.05); }
  }
  get airliner() { return (this.spec?.L ?? 0) > 20; }
  play(name) {
    if (!this.ctx) return;
    const big = this.airliner;
    if (name === 'click') { if (!this.shot(big ? 'ck/detent' : 'ck/ga-click', 0.7)) this.beep(1800, 0.03, 'square', 0.05); }
    else if (name === 'gear') { this.shot(big ? 'fx/gear' : 'ck/switch', big ? 0.9 : 0.6, { out: big ? this.inside : this.ui }); }
    else if (name === 'apoff') {
      if (big) { if (!this.shot('ck/cavalry', 0.6)) for (let i = 0; i < 3; i++) this.beep(1350, 0.18, 'triangle', 0.18, i * 0.4); }
      else if (!this.shot('ck/ap-off-ga', 0.6)) this.beep(1200, 0.4, 'sine', 0.12);
    }
    else if (name === 'chime') { if (!this.shot('ck/chime', 0.6)) { this.beep(880, 0.25, 'sine', 0.15); this.beep(660, 0.4, 'sine', 0.15, 0.25); } }
    else if (name === 'master') { if (!this.shot('ck/crc', 0.5)) for (let i = 0; i < 3; i++) this.beep(1000, 0.12, 'square', 0.12, i * 0.25); }
    else if (name === 'crash') { this.shot('fx/crash', 1, { out: this.worldOut }) || this.thump(1.2, 50, 1); }
    else if (name === 'button') this.shot('ck/pushbutton', 0.6);
    else if (name === 'switch') this.shot('ck/switch', 0.6);
  }
  // touchdown: tyres hitting the runway, a screech scaled by the sink rate
  thump(vol = 0.5, f = 70, dur = 0.35) {
    if (!this.ctx) return;
    const v = clamp(vol, 0, 1);
    const out = this.isInside ? this.inside : this.me?.em.in;
    if (this.shot('fx/touch', 0.5 + v * 0.6, { out })) { this.shot('fx/screech', 0.25 + v * 0.5, { out, rate: 0.95 + Math.random() * 0.1 }); return; }
    const C = this.ctx, o = C.createOscillator(), g = C.createGain();
    o.frequency.setValueAtTime(f * 1.6, C.currentTime); o.frequency.exponentialRampToValueAtTime(f * 0.5, C.currentTime + dur);
    g.gain.setValueAtTime(v, C.currentTime); g.gain.exponentialRampToValueAtTime(0.001, C.currentTime + dur);
    o.connect(g); g.connect(this.ui); o.start(); o.stop(C.currentTime + dur + 0.05);
  }
  // spoken calls (V1, rotate, and any recording not loaded yet). They go ahead of ATC: queued behind a
  // radio call, "V1" came seconds late or not at all
  say(text, rate = 1.15) {
    if (!this.callouts || !window.speechSynthesis) return;
    const S = speechSynthesis;
    if (S.speaking || S.pending) S.cancel();
    if (S.paused) S.resume();
    const u = new SpeechSynthesisUtterance(text); u.rate = rate; u.pitch = 0.8; u.volume = 1; u.lang = 'en-US';
    const vs = S.getVoices?.().filter(v => /^en/i.test(v.lang)) || [];
    if (vs.length) u.voice = vs.find(v => /^en-US/i.test(v.lang) && v.localService) || vs.find(v => /^en-US/i.test(v.lang)) || vs[0];
    // Chrome may drop an utterance nothing refers to before it is spoken
    this.utter = u; u.onend = u.onerror = () => { if (this.utter === u) this.utter = null; };
    S.speak(u);
  }
  // GPWS / FWC voice: the recording, or speech synthesis until it has loaded
  callout(name, text) {
    if (!this.callouts) return;
    if (!this.shot('gpws/' + name, 0.85)) this.say(text, 1.3);
  }
  // FlightGear's "fake N2": N2 while starting, otherwise a stand-in from N1 with idle at 18.9 %
  static fg(e) {
    const idle = e.idleN1 ?? 20;
    const n1 = e.n1 <= idle ? e.n1 * 18.9 / idle : 18.9 + (e.n1 - idle) * (104 - 18.9) / (104 - idle);
    const n2 = e.n2 < 59.4 ? e.n2 : tab([[0, 0], [18.9, 59.4], [104, 100]], n1);
    return [n1, n2];
  }

  // per frame. view: { inside, lat, lon, h, heading, pitch } of the camera; traffic: AI list
  update(sim, view, traffic, dt = 1 / 60) {
    if (!this.ctx) return;
    if (typeof view === 'boolean') view = { inside: view };
    const C = this.ctx, t = C.currentTime, fm = sim.fm, s = sim.spec;
    this.spec = s; this.t += dt;
    const paused = sim.paused || fm.crashed;
    const inside = !!view.inside; this.isInside = inside;
    this.master.gain.setTargetAtTime(paused ? 0 : this.vol, t, 0.15);
    // the hull muffles the outside world on the flight deck
    this.hull.frequency.setTargetAtTime(inside ? (s.L > 20 ? 700 : 1400) : 20000, t, 0.08);
    this.worldIn.gain.setTargetAtTime(inside ? (s.L > 20 ? 0.32 : 0.55) : 1, t, 0.08);
    this.inside.gain.setTargetAtTime(inside ? 1 : 0, t, 0.08);
    if (paused) return;

    // listener orientation: the camera's heading and pitch
    const lst = C.listener, hd = view.heading ?? fm.heading, pt = view.pitch ?? 0;
    const fwd = [Math.sin(hd) * Math.cos(pt), Math.sin(pt), -Math.cos(hd) * Math.cos(pt)], up = [-Math.sin(hd) * Math.sin(pt), Math.cos(pt), Math.cos(hd) * Math.sin(pt)];
    if (lst.forwardX) { lst.forwardX.value = fwd[0]; lst.forwardY.value = fwd[1]; lst.forwardZ.value = fwd[2]; lst.upX.value = up[0]; lst.upY.value = up[1]; lst.upZ.value = up[2]; }
    else lst.setOrientation(...fwd, ...up);
    const camLat = view.lat ?? fm.lat, camLon = view.lon ?? fm.lon, camH = view.h ?? fm.alt;
    const rel = (lat, lon, h) => [(lon - camLon) * R_EARTH * Math.cos(camLat), (lat - camLat) * R_EARTH, h - camH];

    // ---- the player's aircraft
    const me = this.me, mp = view.me || { lat: fm.lat, lon: fm.lon, h: fm.alt }, mr = inside ? [0, 0, 0] : rel(mp.lat, mp.lon, mp.h);
    const dMe = Math.hypot(...mr), dop = inside ? 1 : me.em.place(mr, dt);
    if (inside) me.em.place([0, 0.01, 0], dt);
    // where the camera is relative to the nose: 1 straight ahead, 0 straight behind
    const bear = Math.atan2(-mr[0], -mr[1]), front = inside ? 0.5 : clamp(0.5 + 0.5 * Math.cos(bear - fm.heading), 0, 1);
    const E = fm.engines, n = E.length, big = s.L > 20, size = s.L > 55 ? 1.5 : s.L > 35 ? 1.15 : s.L < 25 ? 0.75 : 1;
    const engK = Math.sqrt(n / 2);
    if (E[0]?.isJet) {
      let n1 = 0, n2 = 0, rev = 0;
      for (const e of E) { const [a, b] = Audio.fg(e); n1 += a / n; n2 += b / n; rev += (e.revPos || 0) / n; }
      me.jetOut ??= new JetOutside(this, me.em.in);
      me.jetIn ??= new JetInside(this, this.inside);
      // outside: full mix; on the flight deck the cockpit set plays and the outside set is faint
      me.jetOut.set(n1, n2, rev, Math.max(dMe, 12), front, (inside ? 0.12 : 1) * engK * 1.1, dop * (E[0].abOn ? 0.8 : 1), size);
      me.jetIn.set(n1, n2, rev, 0.55 * engK, size);
      // afterburner: a deep roar from the outside rumble pitched down
      me.ab ??= new Loop(this, 'jet/x-rumble', me.em.in);
      me.ab.set(E.some(e => e.abOn) ? (inside ? 0.25 : 1) * att(Math.max(dMe, 12), 150) : 0, 0.62 * dop);
    } else if (E[0]) {
      const tp = E[0].type === 'turboprop';
      const k = engK * (inside ? 0.7 : 1);
      if (tp) { me.tp ??= new Turboprop(this, me.em.in); let n2 = 0, pf = 0, rpm = 0; for (const e of E) { n2 += e.n2 / n; pf += e.pfrac / n; rpm += e.rpm / n; } me.tp.set(n2, pf, rpm, k * att(Math.max(dMe, 10), 40), dop, inside); }
      else { me.pis ??= new Piston(this, me.em.in); const e = E[0]; me.pis.set(e.rpm, e.pfrac, k * att(Math.max(dMe, 8), 30) * (inside ? 0.9 : 1), dop); }
    }
    // engine start and shutdown, once per engine phase change
    E.forEach((e, i) => {
      const was = this.prevPhase[i], ph = e.phase || (e.running ? 'running' : 'off');
      if (was && was !== ph) {
        const out = inside ? this.inside : me.em.in, v = inside ? 0.6 : att(Math.max(dMe, 10), 40);
        if (e.isJet) {
          if ((ph === 'starting' || ph === 'crank') && was === 'off') this.shot(inside ? 'jet/c-starter' : 'jet/x-starter', v * 0.8, { out });
          else if (ph === 'lightoff') this.shot(inside ? 'jet/c-startup' : 'jet/x-startup', v * 0.8, { out });
          else if (ph === 'spooldown' && was === 'running') this.shot(inside ? 'jet/c-shutdown' : 'jet/x-shutdown', v * 0.7, { out });
        } else if (e.type === 'turboprop') {
          if ((ph === 'starting' || ph === 'crank') && was === 'off') this.shot('prop/tp-starter', v * 0.7, { out });
          else if (ph === 'spooldown' && was === 'running') this.shot('prop/tp-shutdown', v * 0.6, { out });
        } else {
          if (ph === 'crank' && was === 'off') this.shot('prop/p-crank', v * 0.8, { out });
          else if (ph === 'running' && was === 'crank') this.shot('prop/p-start', v * 0.8, { out });
          else if (ph === 'spooldown' && was === 'running') this.shot('prop/p-cut', v * 0.7, { out });
        }
      }
      this.prevPhase[i] = ph;
    });
    // APU (Airbus systems model, or any parked airliner with its engines off)
    const apuN = sim.sys?.apu ? sim.sys.apu.n / 100 : big && fm.onGround && !E.some(e => e.running) && !sim.coldDark ? 1 : 0;
    this.loops.apu.set(apuN * 0.55 * (inside ? 0.5 : att(Math.max(dMe, 10), 35)), 0.6 + 0.4 * apuN);
    // air conditioning on the flight deck of airliners, louder with the APU bleed on the ground
    this.loops.aircond.set(big && (apuN > 0.9 || E.some(e => e.running)) ? 0.16 : 0, 1);

    // airflow
    const ias = Math.max(0, fm.ias / KT);
    this.loops.windIn.set(clamp((ias - 40) / 260, 0, 1.1) ** 1.5 * 0.55, 0.8 + ias / 700);
    this.loops.windOut.set(clamp((ias - 60) / 250, 0, 1) ** 2 * 0.5 * att(Math.max(dMe, 10), 60), (0.8 + ias / 600) * dop);
    // tyres
    const gs = fm.onGround ? fm.gs : 0;
    this.loops.rollIn.set(big ? clamp(gs / 30, 0, 1) * 0.55 : 0, 0.7 + clamp(gs / 80, 0, 0.6));
    this.loops.roll.set(big ? clamp(gs / 30, 0, 1) * 0.5 * att(Math.max(dMe, 10), 40) : 0, 0.7 + clamp(gs / 80, 0, 0.6));
    this.loops.rollLight.set(!big ? clamp(gs / 20, 0, 1) * 0.5 * (inside ? 0.8 : att(Math.max(dMe, 8), 25)) : 0, 0.8 + clamp(gs / 60, 0, 0.5));
    // flaps moving
    const flapMoving = Math.abs(fm.flapPos - this.prevFlap) > 1e-5; this.prevFlap = fm.flapPos;
    this.flapT = flapMoving ? 0.25 : Math.max(0, (this.flapT || 0) - dt);
    (big ? this.loops.flap : this.loops.flapLight).set(this.flapT > 0 ? 0.45 : 0, 1, 0.08);
    (big ? this.loops.flapLight : this.loops.flap).set(0);
    // Airbus PTU barks briefly when the hydraulics come up or the flaps run on one engine
    this.loops.ptu.set(0);
    // gear locking down / up
    if (this.prevGear != null && Math.abs(fm.gearPos - this.prevGear) > 1e-5 && (fm.gearPos === 1 || fm.gearPos === 0)) this.thumpLock();
    this.prevGear = fm.gearPos;
    // pushback tug
    this.loops.push.set(sim.tug ? 0.5 * (inside ? 0.35 : att(Math.max(dMe, 10), 25)) : 0, 1);
    // rain and thunder
    const px = sim.weather?.cfg?.precip;
    const wet = px === 'rain' || px === 'storm';
    this.loops.rain.set(wet ? (inside ? 0.15 : 0.35) : 0, 1, 0.8);
    this.loops.rainIn.set(wet && inside ? 0.4 + clamp(ias / 200, 0, 0.5) : 0, 1, 0.8);
    if (px === 'storm') { this.thunderT = (this.thunderT ?? 8 + Math.random() * 20) - dt; if (this.thunderT <= 0) { this.thunderT = 15 + Math.random() * 35; this.shot('fx/thunder' + (1 + Math.floor(Math.random() * 3)), 0.4 + Math.random() * 0.5, { out: this.worldOut, when: Math.random() * 2 }); } }

    // warnings
    const stall = fm.stallWarn;
    if (big) {
      if (stall && !this.stallOn) { this.stallOn = true; this.stallT = 0; }
      if (this.stallOn) { this.stallT -= dt; if (this.stallT <= 0) { this.stallT = 1.6; this.shot('ck/cricket', 0.5); this.shot('ck/stall', 0.8, { when: 0.45 }); } }
      if (!stall) this.stallOn = false;
      this.loops.stallHorn.set(0);
    } else this.loops.stallHorn.set(stall ? 0.6 : 0, 1, 0.03);
    this.loops.crc.set(sim.overspeed ? 0.45 : 0, 1, 0.03);

    // radio-altimeter callouts and the main GPWS modes on approach
    this.gpws(sim, fm, s);

    // ---- AI traffic around you
    this.traffic(traffic || [], rel, dt, inside);
  }
  thumpLock() { this.shot('ck/relay', this.isInside ? 0.5 : 0.25, { out: this.isInside ? this.inside : this.me.em.in, rate: 0.7 }); }

  gpws(sim, fm, s) {
    const ra = fm.agl / FT;
    // airliners, regional types and Concorde have these; light aircraft and the fighter do not
    const big = !/General aviation|Aerobatic|Military|^Turboprop$/.test(s.category || '') && s.L > 15;
    if (!big) { this.lastRa = ra; return; }
    const ias = fm.ias / KT, boeing = /^b7/.test(s.id), airbus = /^a3/.test(s.id);
    // takeoff: "V1" (synthetic on the Airbus, the pilot monitoring on the others) and "rotate"
    if (fm.onGround) {
      if (ias < 30) this.toSaid = new Set();
      const vr = s.speeds.vr, v1 = vr - (s.speeds.v1Gap ?? Math.min(8, vr * 0.05));
      const T = this.toSaid ??= new Set(), thrust = fm.engines.some(e => (e.throttle ?? 0) > 0.6);
      if (thrust && fm.vs > -1) {
        if (!T.has('v1') && this.lastIas < v1 && ias >= v1) { T.add('v1'); this.say('vee one', 1.15); }
        if (!T.has('vr') && this.lastIas < vr && ias >= vr) { T.add('vr'); this.say('rotate', 1.1); }
      }
    }
    this.lastIas = ias;
    if (!fm.onGround) {
      const vs = fm.vs / FT * 60;
      // the height calls: armed once descending on an approach; from then on each height is called
      // as it is passed on the way down, flare included (where the sink rate is almost nothing)
      if (fm.vs < -1 && ra < 2600) this.appr = true;
      if (this.appr && fm.vs < 0.3) {
        const H = [[2500, '2500', 'twenty five hundred'], [1000, '1000', 'one thousand'], [500, '500', 'five hundred'], [400, '400', 'four hundred'], [300, '300', 'three hundred'],
          [200, '200', 'two hundred'], [100, '100', 'one hundred'], [50, '50', 'fifty'], [40, '40', 'forty'], [30, '30', 'thirty'], [20, '20', 'twenty'], [10, '10', 'ten']];
        for (const [h, f, txt] of H) {
          if (boeing && h >= 200 && h <= 400) continue; // Boeing: 2500, 1000, 500, then 100 down
          if (this.lastRa > h && ra <= h && !this.said.has(h)) { this.said.add(h); this.callout(f, txt); }
        }
        const dh = sim.ap?.ils ? 200 : 0;
        if (dh && this.lastRa > dh + 100 && ra <= dh + 100 && !this.said.has('100a')) { this.said.add('100a'); this.callout('100-above', 'one hundred above'); }
        if (dh && this.lastRa > dh + 5 && ra <= dh + 5 && !this.said.has('min')) { this.said.add('min'); this.callout('minimum', 'minimum'); }
        // Airbus: "retard" in the flare while the thrust levers are not at idle
        if (airbus && ra < 20 && ra > 3 && !this.said.has('retard') && fm.engines.some(e => (e.throttle ?? 0) > 0.05)) { this.said.add('retard'); this.callout('retard', 'retard'); }
      }
      // mode 1 excessive sink rate, mode 4 too low gear
      this.gpwsT = Math.max(0, (this.gpwsT || 0) - 1 / 60);
      if (this.gpwsT <= 0 && ra < 2450 && ra > 30) {
        const lim = 1000 + ra * 1.1;
        if (-vs > lim * 1.35) { this.callout('pull-up', 'pull up'); this.gpwsT = 2.2; }
        else if (-vs > lim) { this.callout('sink-rate', 'sink rate'); this.gpwsT = 2.5; }
        else if (ra < 500 && fm.gearLever === 0 && fm.ias / KT < 190 && fm.vs < 0) { this.callout('too-low-gear', 'too low gear'); this.gpwsT = 4; }
      }
    }
    // climbing away (or a go-around) re-arms the calls for the next approach
    if (ra > 1500 || (fm.vs > 2 && ra > 200)) { this.said.clear(); if (ra > 2700 || fm.vs > 2) this.appr = false; }
    this.lastRa = ra;
  }

  // AI aircraft: engines by what they are doing, placed in 3D around the camera
  traffic(list, rel, dt, inside) {
    const seen = new Set();
    // nearest first; only so many voices at once
    const cand = [];
    for (const a of list) {
      const r = rel(a.lat, a.lon, a.h ?? 0), d = Math.hypot(...r);
      const loud = a.state === 'takeoff' || a.state === 'climb' || a.state === 'rollout';
      if (d > (loud ? 9000 : 3500)) continue;
      cand.push({ a, r, d: loud ? d * 0.35 : d });
    }
    cand.sort((x, y) => x.d - y.d);
    for (const { a, r } of cand.slice(0, 8)) {
      seen.add(a.key);
      let v = this.ai.get(a.key);
      if (!v) {
        const em = new Emitter(this, this.worldIn);
        v = { em, type: a.type, size: a.size, apu: Math.random() < 0.6, state: null, t: 0 };
        if (a.type === 'jet') v.eng = new JetOutside(this, em.in);
        else if (a.type === 'turboprop') v.eng = new Turboprop(this, em.in);
        else v.eng = new Piston(this, em.in);
        v.apuL = a.type === 'jet' && a.size > 25 ? new Loop(this, 'fx/apu', em.in) : null;
        v.rollL = new Loop(this, a.size > 20 ? 'fx/roll' : 'fx/roll-light', em.in);
        this.ai.set(a.key, v);
      }
      const d = Math.max(Math.hypot(...r), 8), dop = v.em.place(r, dt);
      if (v.state !== a.state) { this.aiEvent(v, a, d); v.state = a.state; v.t = 0; } else v.t += dt;
      // engine power by phase
      const st = a.state, run = a.engines;
      let n1 = 0, rev = 0;
      if (run) {
        n1 = 19;
        if (st === 'taxi-out' || st === 'taxi-in' || st === 'pushback') n1 = 19 + clamp((a.v || 0) < 2 ? 6 : 2, 0, 8);
        if (st === 'lineup') n1 = 24;
        if (st === 'takeoff') n1 = clamp(30 + v.t * 25, 30, 95);
        if (st === 'climb') n1 = clamp(92 - v.t * 0.6, 80, 92);
        if (st === 'final' || st === 'landing') n1 = 48;
        if (st === 'rollout') { rev = v.t < 9 ? 1 : 0; n1 = v.t < 9 ? 72 : 22; }
        if (st === 'go-around') n1 = 90;
      }
      // relative position of the listener to the aircraft's nose
      const bear = Math.atan2(-r[0], -r[1]), front = clamp(0.5 + 0.5 * Math.cos(bear - (a.hdg || 0)), 0, 1);
      const k = (a.engines ? Math.sqrt((a.count || 2) / 2) : 0);
      if (v.type === 'jet') {
        const n2 = tab([[0, 0], [18.9, 59.4], [104, 100]], n1);
        v.eng.set(run ? n1 : 0, run ? n2 : 0, rev, d, front, k * 0.9, dop, a.size > 55 ? 1.5 : a.size > 35 ? 1.15 : 1);
      } else if (v.type === 'turboprop') v.eng.set(run ? 62 + n1 * 0.35 : 0, run ? clamp((n1 - 19) / 76, 0.05, 1) : 0, run ? 1100 + n1 * 6 : 0, k * att(d, 40), dop);
      else v.eng.set(run ? 800 + n1 * 18 : 0, run ? clamp((n1 - 19) / 76, 0.1, 1) : 0, k * att(d, 30), dop);
      // parked airliners run their APU (some of them)
      v.apuL?.set(st === 'parked' && v.apu ? 0.45 * att(d, 35) : (st === 'pushback' ? 0.4 * att(d, 35) : 0), 1 * dop);
      const gsp = a.alt < 3 ? (a.v || 0) : 0;
      v.rollL.set(clamp(gsp / 30, 0, 1) * 0.45 * att(d, 40), (0.7 + clamp(gsp / 80, 0, 0.6)) * dop);
    }
    for (const [key, v] of this.ai) if (!seen.has(key)) { v.eng.dispose(); v.apuL?.dispose(); v.rollL.dispose(); v.em.dispose(); this.ai.delete(key); }
  }
  // one-shots when an AI aircraft changes what it is doing
  aiEvent(v, a, d) {
    if (!v.state) return; // first sight: no event
    const out = v.em.in;
    if (a.state === 'pushback' && v.type === 'jet') this.shot('jet/x-starter', 0.5 * att(d, 40), { out, when: 3 });
    if (a.state === 'pushback' && v.type === 'jet') this.shot('jet/x-startup', 0.5 * att(d, 40), { out, when: 14 });
    if (a.state === 'parked' && v.state !== 'parked' && v.type === 'jet') this.shot('jet/x-shutdown', 0.5 * att(d, 40), { out });
    if (a.state === 'rollout') this.shot('fx/touch', 0.6 * att(d, 60), { out });
  }
}
