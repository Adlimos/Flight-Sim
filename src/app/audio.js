// Synthesised sound: engines, wind, rolling, gear, warnings and radio-altitude callouts.
import { clamp, KT, FT } from '../sim/math.js';

export class Audio {
  constructor() { this.ctx = null; this.vol = 0.7; this.callouts = true; this.lastRa = 9999; this.said = new Set(); }
  start() {
    if (this.ctx) { this.ctx.resume(); return; }
    const C = this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.master = C.createGain(); this.master.gain.value = this.vol; this.master.connect(C.destination);
    const noiseBuf = C.createBuffer(1, C.sampleRate * 2, C.sampleRate);
    const d = noiseBuf.getChannelData(0); let b = 0;
    for (let i = 0; i < d.length; i++) { const w = Math.random() * 2 - 1; b = 0.97 * b + 0.03 * w; d[i] = w * 0.5 + b * 3; }
    const noise = () => { const s = C.createBufferSource(); s.buffer = noiseBuf; s.loop = true; s.start(); return s; };
    const chain = (src, type, f, q, g = 0) => { const fl = C.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q; const ga = C.createGain(); ga.gain.value = g; src.connect(fl); fl.connect(ga); ga.connect(this.master); return { fl, ga }; };
    // jet: roar (low-passed noise) + fan whine (two detuned oscillators)
    this.roar = chain(noise(), 'lowpass', 400, 0.7);
    this.hiss = chain(noise(), 'bandpass', 3000, 0.8);
    this.whine = [0, 1].map(i => { const o = C.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 200; const fl = C.createBiquadFilter(); fl.type = 'bandpass'; fl.Q.value = 8; fl.frequency.value = 2000; const g = C.createGain(); g.gain.value = 0; o.connect(fl); fl.connect(g); g.connect(this.master); o.start(); o.detune.value = i * 14; return { o, fl, g }; });
    // prop / piston: buzzy oscillator + chop
    const po = C.createOscillator(); po.type = 'sawtooth'; po.frequency.value = 40;
    const pf = C.createBiquadFilter(); pf.type = 'lowpass'; pf.frequency.value = 600; pf.Q.value = 2;
    const pg = C.createGain(); pg.gain.value = 0; po.connect(pf); pf.connect(pg); pg.connect(this.master); po.start();
    this.prop = { o: po, fl: pf, g: pg };
    this.wind = chain(noise(), 'bandpass', 600, 0.5);
    this.roll = chain(noise(), 'lowpass', 160, 1.5);
    this.stall = null;
  }
  beep(freq, dur, type = 'square', vol = 0.15, when = 0) {
    if (!this.ctx) return;
    const C = this.ctx, o = C.createOscillator(), g = C.createGain();
    o.type = type; o.frequency.value = freq; g.gain.value = 0;
    const t = C.currentTime + when;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.01); g.gain.setValueAtTime(vol, t + dur - 0.02); g.gain.linearRampToValueAtTime(0, t + dur);
    o.connect(g); g.connect(this.master); o.start(t); o.stop(t + dur + 0.05);
  }
  play(name) {
    if (!this.ctx) return;
    if (name === 'click') this.beep(1800, 0.03, 'square', 0.05);
    else if (name === 'gear') { this.thump(0.25, 90); }
    else if (name === 'apoff') { for (let i = 0; i < 3; i++) { this.beep(1350, 0.18, 'triangle', 0.18, i * 0.4); this.beep(980, 0.18, 'triangle', 0.18, i * 0.4 + 0.2); } }
    else if (name === 'chime') { this.beep(880, 0.25, 'sine', 0.15); this.beep(660, 0.4, 'sine', 0.15, 0.25); }
    else if (name === 'master') { for (let i = 0; i < 3; i++) this.beep(1000, 0.12, 'square', 0.12, i * 0.25); }
    else if (name === 'crash') this.thump(1.2, 50, 1);
  }
  thump(vol = 0.5, f = 70, dur = 0.35) {
    const C = this.ctx, o = C.createOscillator(), g = C.createGain();
    o.frequency.setValueAtTime(f * 1.6, C.currentTime); o.frequency.exponentialRampToValueAtTime(f * 0.5, C.currentTime + dur);
    g.gain.setValueAtTime(clamp(vol, 0, 1), C.currentTime); g.gain.exponentialRampToValueAtTime(0.001, C.currentTime + dur);
    o.connect(g); g.connect(this.master); o.start(); o.stop(C.currentTime + dur + 0.05);
  }
  say(text, rate = 1.15) {
    if (!this.callouts || !window.speechSynthesis) return;
    const u = new SpeechSynthesisUtterance(text); u.rate = rate; u.pitch = 0.8; u.volume = 0.8;
    speechSynthesis.speak(u);
  }
  // per-frame: sim state + whether the camera is inside
  update(sim, inside) {
    if (!this.ctx) return;
    const C = this.ctx, t = C.currentTime, fm = sim.fm, s = sim.spec;
    const set = (p, v, tc = 0.08) => p.setTargetAtTime(v, t, tc);
    const e0 = fm.engines;
    const paused = sim.paused || fm.crashed;
    const inMul = inside ? 0.55 : 1;
    if (e0[0].isJet) {
      const n1 = e0.reduce((a, e) => a + e.n1, 0) / e0.length / 100, n2 = e0.reduce((a, e) => a + e.n2, 0) / e0.length / 100;
      const ab = e0.some(e => e.abOn);
      const big = s.L > 40 ? 0.75 : 1;
      set(this.roar.ga.gain, paused ? 0 : (n1 * n1 * 0.5 + (ab ? 0.35 : 0)) * inMul);
      set(this.roar.fl.frequency, 200 + n1 * 700 + (ab ? 400 : 0));
      set(this.hiss.ga.gain, paused ? 0 : n1 * n1 * 0.06 * inMul);
      this.whine.forEach((w, i) => { set(w.o.frequency, (i ? n2 * 330 : n1 * 260) * big + 40); set(w.fl.frequency, 1200 + n1 * 2600); set(w.g.gain, paused ? 0 : (n2 > 0.05 ? 0.035 + n1 * 0.04 : 0) * inMul); });
      set(this.prop.g.gain, 0);
    } else {
      const e = e0[0], rpm = e0.reduce((a, x) => a + x.rpm, 0) / e0.length;
      const tp = e.type === 'turboprop';
      set(this.prop.o.frequency, Math.max(1, rpm / 60 * (tp ? 4 : 2)));
      set(this.prop.fl.frequency, 300 + e.pfrac * 900);
      set(this.prop.g.gain, paused ? 0 : (rpm > 50 ? 0.06 + e.pfrac * 0.12 : 0) * inMul);
      set(this.roar.ga.gain, paused ? 0 : e.pfrac * 0.18 * inMul); set(this.roar.fl.frequency, 300 + e.pfrac * 300);
      this.whine.forEach(w => { set(w.g.gain, tp && !paused ? (e.n2 / 100) * 0.03 * inMul : 0); set(w.o.frequency, 180 + e.n2 * 4); });
      set(this.hiss.ga.gain, 0);
    }
    const ias = fm.ias / KT;
    set(this.wind.ga.gain, paused ? 0 : clamp(ias / 300, 0, 1) ** 2 * 0.25 * (inside ? 0.6 : 1));
    set(this.wind.fl.frequency, 300 + ias * 3);
    set(this.roll.ga.gain, paused ? 0 : fm.onGround ? clamp(fm.gs / 40, 0, 1) * 0.5 : 0);
    // stall warning
    const stall = fm.stallWarn && !paused;
    if (stall && !this.stallOn) { this.stallOn = true; this.stallTimer = setInterval(() => this.beep(s.L > 20 ? 600 : 2400, 0.12, s.L > 20 ? 'square' : 'sine', 0.12), s.L > 20 ? 250 : 180); }
    if (!stall && this.stallOn) { this.stallOn = false; clearInterval(this.stallTimer); }
    // overspeed clacker
    const os = sim.overspeed && !paused;
    if (os && !this.osOn) { this.osOn = true; this.osTimer = setInterval(() => this.beep(1300, 0.04, 'square', 0.1), 90); }
    if (!os && this.osOn) { this.osOn = false; clearInterval(this.osTimer); }
    // radio-altitude callouts on approach (airliners)
    const ra = fm.agl / FT;
    if (!fm.onGround && fm.vs < -1 && s.L > 15 && !paused) {
      for (const h of [1000, 500, 100, 50, 40, 30, 20, 10]) if (this.lastRa > h && ra <= h && !this.said.has(h)) { this.said.add(h); this.say(h === 1000 ? 'one thousand' : h === 500 ? 'five hundred' : String(h), h <= 50 ? 1.5 : 1.1); }
      if (this.lastRa > 205 && ra <= 205 && !this.said.has('min')) { this.said.add('min'); this.say('minimums', 1.2); }
    }
    if (ra > 1500) this.said.clear();
    this.lastRa = ra;
  }
}
