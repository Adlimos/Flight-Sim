// A320 cockpit for Advanced mode. The panels themselves are laid out in panels.js after
// photographs of the real flight deck; this file wires them to the aircraft systems, draws the
// display units (PFD, ND, E/WD, SD, standby instrument, clock, MCDU) and keeps every legend,
// light and lever in step with the simulation.
import { drawPFD, AV } from '../app/pfd.js';
import { FT, KT, NM, DEG, clamp, wrap360, distance } from '../sim/math.js';
import { drawND, drawEWD, drawSD, autoPage } from './displays.js';
import { esc, overheadHTML, mainHTML, pedestalHTML, OVH, MAIN, PED } from './panels.js';

// controls that exist on the real panels and sit pressed in / ON in normal operation
const NORMALLY_ON = ['adr1', 'adr2', 'adr3', 'gpwsTerr', 'gpwsGs', 'gpwsFlap', 'crewOxy', 'blower', 'extract', 'cabFans', 'aftIsol', 'gen1Line'];
const DEFAULTS = { altRptg: 'ON', rmpOn: 'ON', tcas: 'TARA', tcasRange: 'ALL', tCkpt: 'M', tFwd: 'M', tAft: 'M', manVs: 'N', iceInd: 'OFF', ckptDoor: 'NORM', swAttHdg: 'NORM', swAirData: 'NORM', swEis: 'NORM', swEcamNd: 'NORM', evacCapt: 'CAPT', wiperR: 'OFF', ovhdLt: 'BRT', floodLt: 'OFF', pedLt: 'BRT', integLt: 'BRT', pfdBrt: 'BRT', ndBrt: 'BRT', ecamUprBrt: 'BRT', ecamLwrBrt: 'BRT', loudSpkr: 'MAX' };
const SIZES = { main: MAIN, overhead: OVH, pedestal: PED };

export class Cockpit {
  constructor(root, sim, { audio, onMsg }) {
    this.root = root; this.sim = sim; this.sys = sim.sys; this.audio = audio; this.onMsg = onMsg;
    const sw = this.sys.sw;
    for (const k of NORMALLY_ON) if (sw[k] === undefined) sw[k] = true;
    for (const k in DEFAULTS) if (sw[k] === undefined) sw[k] = DEFAULTS[k];
    this.el = document.createElement('div');
    this.el.className = 'cockpit';
    root.appendChild(this.el);
    this.tab = 'main'; this.visible = true; this.drawT = 0; this.syncT = 0; this.flowOpen = sim.coldDark;
    this.guards = new Set(); this.mcduPage = 'FPLN'; this.mcduScroll = 0;
    this.build();
    this.onResize = () => this.fit();
    addEventListener('resize', this.onResize);
  }
  destroy() { removeEventListener('resize', this.onResize); this.el.remove(); }
  toggle(v = !this.visible) { this.visible = v; this.el.hidden = !v; if (v) this.fit(); }
  controls() {}

  // ---------------------------------------------------------------- DOM
  build() {
    this.el.innerHTML = `
      <nav class="ck-tabs" aria-label="Cockpit panels">
        <button data-tab="main">Main panel</button><button data-tab="overhead">Overhead</button><button data-tab="pedestal">Pedestal</button>
        <button class="ck-flowbtn" aria-expanded="false">Start-up flow</button>
        <span class="ck-hint">Tab hides the panels · wheel turns FCU knobs · drag the thrust levers</span>
      </nav>
      <div class="ck-body">
        <div class="ck-page" data-page="main"><div class="board-wrap">${mainHTML()}</div></div>
        <div class="ck-page" data-page="overhead"><div class="board-wrap">${overheadHTML()}</div></div>
        <div class="ck-page" data-page="pedestal"><div class="board-wrap">${pedestalHTML()}</div></div>
      </div>
      <aside class="ck-flow" hidden><h3>Cold and dark start-up</h3><ol></ol><button class="link ck-quick">Do it for me (Ctrl+E)</button></aside>`;
    this.cv = {};
    for (const c of this.el.querySelectorAll('canvas[data-du]')) this.cv[c.dataset.du] = { c, g: c.getContext('2d') };
    this.brk = this.el.querySelector('.brk-ind').getContext('2d');
    this.mcdu = this.el.querySelector('.mcdu-scr').getContext('2d');
    this.el.addEventListener('click', e => this.click(e));
    this.el.addEventListener('wheel', e => {
      const u = e.target.closest('[data-k]'); if (!u) return;
      e.preventDefault(); this.knob(u.dataset.k, e.deltaY < 0 ? 1 : -1, e.shiftKey);
    }, { passive: false });
    // thrust levers, speed brake and flaps can be dragged along their tracks
    this.el.addEventListener('pointerdown', e => {
      const tr = e.target.closest('.thr-track, .lever-track'); if (!tr || e.target.closest('button')) return;
      e.preventDefault(); tr.setPointerCapture(e.pointerId);
      const move = ev => this.dragLever(tr, ev);
      move(e);
      tr.onpointermove = move;
      tr.onpointerup = tr.onpointercancel = () => { tr.onpointermove = null; this.audio?.play?.('click'); };
    });
    this.el.querySelector('.ck-flowbtn').onclick = () => this.setFlow(!this.flowOpen);
    this.el.querySelector('.ck-quick').onclick = () => this.sim.command('autostart');
    this.setTab('main'); this.setFlow(this.flowOpen);
    this.sync();
  }
  setTab(t) {
    this.tab = t;
    this.el.dataset.tab = t;
    for (const b of this.el.querySelectorAll('[data-tab]')) b.setAttribute('aria-current', b.dataset.tab === t ? 'page' : 'false');
    for (const p of this.el.querySelectorAll('.ck-page')) p.hidden = p.dataset.page !== t;
    this.drawT = 0;
    this.fit();
  }
  // scale the current board to the space the drawer has; below 0.62 it scrolls instead
  fit() {
    const page = this.el.querySelector(`.ck-page[data-page="${this.tab}"]`), body = this.el.querySelector('.ck-body');
    if (!page || !body) return;
    const { w, h } = SIZES[this.tab];
    const maxH = Math.max(200, innerHeight * (this.tab === 'main' ? 0.7 : 0.86) - 44);
    const availW = (body.clientWidth || innerWidth) - 16;
    const s = Math.max(0.62, Math.min(availW / w, maxH / h, 1.25));
    const wrap = page.querySelector('.board-wrap'), board = wrap.firstElementChild;
    board.style.transform = `scale(${s})`;
    wrap.style.width = `${w * s}px`; wrap.style.height = `${h * s}px`;
    body.style.height = `${Math.min(h * s + 12, maxH + 12)}px`;
    this.scale = s;
    // the start-up checklist sits above the panels in whatever room the outside view has left
    const flow = this.el.querySelector('.ck-flow');
    if (flow) flow.style.maxHeight = `${Math.max(84, innerHeight - this.el.offsetHeight - 70)}px`;
  }
  setFlow(v) { this.flowOpen = v; this.el.querySelector('.ck-flow').hidden = !v; this.el.querySelector('.ck-flowbtn').setAttribute('aria-expanded', v); this.sync(); }

  dragLever(tr, e) {
    const r = tr.getBoundingClientRect(), f = clamp((e.clientY - r.top) / r.height, 0, 1);
    const sim = this.sim, fm = sim.fm;
    if (tr.classList.contains('thr-track')) {
      // the lever travels over 94% of the quadrant from 14 px down; IDLE sits at 80% of that,
      // the rest is the reverse gate (reverse itself is held with R)
      const ft = clamp((e.clientY - r.top - 14 * (r.height / 330)) / (r.height * 0.94), 0, 1);
      let v = clamp(1 - ft / 0.8, 0, 1);
      for (const d of [1, 0.9, 0.78, 0]) if (Math.abs(v - d) < 0.035) v = d; // detents
      sim.throttle = v;
    } else if (tr.classList.contains('flaps')) {
      const pos = Math.round(f * 4);
      if (pos !== (this.sys.sw.flapLever ?? 0)) this.setFlapLever(pos);
    } else {
      fm.spoilerArmed = f < 0.07;
      fm.spoilerLever = f < 0.2 ? 0 : clamp((f - 0.14) / 0.86, 0, 1);
    }
    this.sync();
  }

  click(e) {
    const b = e.target.closest('button'); if (!b) return;
    const sys = this.sys, sw = sys.sw, sim = this.sim, ap = sim.ap, fm = sim.fm;
    this.audio?.play?.('click');
    if (b.dataset.tab) return this.setTab(b.dataset.tab);
    if (b.dataset.sw) {
      const k = b.dataset.sw, gk = b.dataset.guard;
      // guarded buttons: the first click lifts the guard
      if (gk && !this.guards.has(gk)) { this.guards.add(gk); this.sync(); return; }
      if (k === 'extPwr' && !sys.extAvail) { this.onMsg('External power is not available here'); return; }
      if (b.classList.contains('rnd')) { this.momentary(b, k); return; }
      sw[k] = !sw[k];
      if (k === 'apuStart' && sw[k] && !sw.apuMaster) { sw[k] = false; this.onMsg('Turn the APU master switch on first'); }
      if (k === 'idg1' || k === 'idg2') sw[k] = false; // an IDG cannot be reconnected in flight
    }
    const tog = b.closest('[data-tog]');
    if (tog && b.dataset.v !== undefined) { const v = b.dataset.v; sw[tog.dataset.tog] = v === 'true' ? true : v === 'false' ? false : v; }
    const rot = b.closest('[data-rot]');
    if (rot) {
      const key = rot.dataset.rot, opts = [...rot.querySelectorAll('[data-v]')].map(x => x.dataset.v);
      let v = b.dataset.v;
      if (b.classList.contains('rot-knob')) { const cur = opts.indexOf(String(this.rotVal(key))); v = opts[(cur + 1) % opts.length]; }
      if (v !== undefined) this.setRot(key, v);
    }
    if (b.dataset.flap !== undefined) this.setFlapLever(+b.dataset.flap);
    if (b.dataset.spl) { const v = b.dataset.spl; fm.spoilerArmed = v === 'arm'; fm.spoilerLever = v === 'half' ? 0.5 : v === 'full' ? 1 : 0; }
    if (b.dataset.thr !== undefined) sim.throttle = +b.dataset.thr;
    if (b.dataset.trim) sim.command(+b.dataset.trim > 0 ? 'trimUpTap' : 'trimDownTap');
    if (b.dataset.ab) { fm.autobrake = fm.autobrake === +b.dataset.ab ? 0 : +b.dataset.ab; }
    if (b.dataset.d) this.knob(b.closest('[data-k]').dataset.k, +b.dataset.d, e.shiftKey);
    if (b.dataset.p) this.push(b.dataset.p);
    if (b.dataset.q) this.pull(b.dataset.q);
    if (b.dataset.fcu) this.fcuButton(b.dataset.fcu);
    if (b.dataset.efis) { const k = b.dataset.efis; if (k === 'fd') ap.fd = !ap.fd; else sw[k] = !sw[k]; }
    if (b.dataset.baro) { const v = b.dataset.baro; if (v === 'std') sw.baroStd = true; else if (v === 'qnh') sw.baroStd = false; else sim.weather.cfg.qnh = clamp(Math.round(sim.weather.cfg.qnh) + +v, 940, 1060); }
    if (b.dataset.ecp) this.ecp(b.dataset.ecp);
    if (b.dataset.rmp) { const v = b.dataset.rmp; if (v === 'xfer') [sw.rmpActive, sw.rmpStby] = [sw.rmpStby, sw.rmpActive]; else sw.rmpStby = clamp(Math.round((sw.rmpStby + +v) * 1000) / 1000, 118, 136.975); this.rmpManual = true; }
    if (b.dataset.xk) { const v = b.dataset.xk; if (v === 'clr') this.xpdrEntry = ''; else if (v === 'ident') this.onMsg('Squawking ident'); else { this.xpdrEntry = ((this.xpdrEntry || '') + v).slice(-4); if (this.xpdrEntry.length === 4) { sw.xpdrCode = this.xpdrEntry; this.xpdrEntry = ''; this.xpdrSet = true; } } }
    if (b.dataset.mk) this.mcduKey(b.dataset.mk);
    if (b.dataset.lsk) this.mcduLsk(b.dataset.lsk);
    if (b.hasAttribute('data-rudreset')) this.onMsg('Rudder trim reset');
    switch (b.dataset.b) {
      case 'gear': sim.command('gear'); break;
      case 'mw': case 'mc': sys.ackMaster(); break;
    }
    for (const m of ap.messages.splice(0)) this.onMsg(m);
    this.sync(); this.drawT = 0;
  }
  // spring-loaded round buttons light while held for a moment
  momentary(b, k) {
    b.classList.add('held'); setTimeout(() => b.classList.remove('held'), 400);
    if (k.startsWith('fireTest')) { this.fireTest = performance.now() + 2500; this.onMsg('Fire test: FIRE lights and the master warning'); }
    if (k === 'smokeTest') this.smokeTest = performance.now() + 2500;
    if (k === 'emerGenTest') this.onMsg('Emergency generator test (only on the ground with the blue system pressurised)');
    if (k === 'cvrTest') this.onMsg('CVR test tone');
  }
  rotVal(key) { const sw = this.sys.sw, fm = this.sim.fm; return key === 'pbrk' ? (fm.parkingBrake ? 'ON' : 'OFF') : sw[key]; }
  setRot(key, v) {
    const sw = this.sys.sw, fm = this.sim.fm;
    if (key === 'pbrk') { fm.parkingBrake = v === 'ON'; return; }
    sw[key] = /^-?\d+$/.test(v) && key !== 'ldgElev' && key !== 'xpdrCode' ? +v : v;
  }
  // flaps lever: 0, 1, 2, 3, FULL. Position 1 selects CONF 1+F at low speed and CONF 1 above 210 kt
  setFlapLever(pos) {
    const sys = this.sys, fm = this.sim.fm;
    const r = sys.blocks('flaps'); if (r) { this.onMsg(r); return; }
    const ias = fm.ias / KT;
    fm.flapsLever = [0, ias > 210 && !fm.onGround ? 1 : 2, 3, 4, 5][pos];
    sys.sw.flapLever = pos;
  }
  fcuButton(k) {
    const sim = this.sim, ap = sim.ap, sw = this.sys.sw, fm = sim.fm;
    switch (k) {
      case 'ap1': case 'ap2': sim.command('ap'); break;
      case 'athr': sim.command('athr'); break;
      case 'appr': sim.command('appr'); break;
      case 'loc': if (ap.ils) { ap.armed.loc = true; ap.armed.gs = false; this.onMsg('Localizer armed'); } else this.onMsg('No ILS tuned'); break;
      case 'exped': ap.setVert('FLCH'); ap.spdManaged = false; ap.spd = ap.alt > fm.alt / FT ? Math.round(sim.spec.speeds.v2 + 30) : 340; this.expedOn = true; break;
      case 'spdMach': sw.spdMach = sw.spdMach === 'SPD' ? 'MACH' : 'SPD'; ap.useMach = sw.spdMach === 'MACH'; break;
      case 'trkFpa': sw.trkFpa = !sw.trkFpa; break;
      case 'metric': this.metric = !this.metric; break;
    }
  }
  ecp(k) {
    const sys = this.sys, sw = sys.sw;
    if (k === 'CLR' || k === 'EMER') { sys.ackMaster(); if (sw.sdPage !== 'auto') sw.sdPage = 'auto'; return; }
    if (k === 'TOCFG') { sys.toConfigTest(); return; }
    if (k === 'RCL') { sys.ackKeys.clear(); return; }
    if (k === 'ALL') { const pages = ['ENG', 'BLEED', 'PRESS', 'ELEC', 'HYD', 'FUEL', 'APU', 'COND', 'DOOR', 'WHEEL', 'F/CTL']; const i = pages.indexOf(sw.sdPage); sw.sdPage = pages[(i + 1) % pages.length]; return; }
    sw.sdPage = sw.sdPage === k ? 'auto' : k;
  }
  knob(k, d, big) {
    const ap = this.sim.ap, sw = this.sys.sw;
    if (k === 'spd') { if (ap.useMach) ap.mach = clamp(Math.round((ap.mach + d * (big ? 0.05 : 0.01)) * 100) / 100, 0.3, 0.82); else ap.spd = clamp(ap.spd + d * (big ? 10 : 1), 100, 399); ap.spdManaged = false; }
    if (k === 'hdg') ap.hdg = wrap360(ap.hdg + d * (big ? 10 : 1));
    if (k === 'alt') { const inc = big ? 1000 : sw.altInc || 100; ap.alt = clamp(Math.round(ap.alt / inc) * inc + d * inc, 100, 39000); }
    if (k === 'vs') ap.vs = clamp(ap.vs + d * 100, -6000, 6000);
    this.sync();
  }
  push(k) {
    const ap = this.sim.ap;
    if (k === 'spd') ap.spdManaged = true;
    if (k === 'hdg') { if (ap.fp) this.sim.command('lnav'); else this.onMsg('No flight plan to follow (M opens the map)'); }
    if (k === 'alt') { if (ap.fp) this.sim.command('vnav'); else ap.setVert('ALT'); }
    if (k === 'vs') { ap.setVert('VS'); ap.vs = 0; }
  }
  pull(k) {
    const ap = this.sim.ap;
    if (k === 'spd') { ap.spdManaged = false; ap.spd = Math.round(this.sim.fm.ias / KT); }
    if (k === 'hdg') ap.setLat('HDG');
    if (k === 'alt') ap.setVert('FLCH');
    if (k === 'vs') ap.setVert('VS');
  }

  // ---------------------------------------------------------------- MCDU
  mcduKey(k) {
    if (k === 'UP' || k === 'DN') { this.mcduScroll = Math.max(0, this.mcduScroll + (k === 'DN' ? 1 : -1)); return; }
    this.mcduPage = k; this.mcduScroll = 0;
  }
  mcduLsk(k) {
    const fp = this.sim.ap.fp, fm = this.sim.fm;
    if (this.mcduPage === 'DIR' && fp && k[0] === 'L' && +k[1] >= 2) {
      const i = fp.active + this.mcduScroll + (+k[1] - 2);
      if (i < fp.waypoints.length) { fp.directTo(i, fm.lat / DEG, fm.lon / DEG); this.onMsg(`Direct to ${fp.waypoints[fp.active].ident}`); this.mcduPage = 'FPLN'; this.mcduScroll = 0; }
    }
  }
  drawMcdu() {
    const g = this.mcdu, W = 560, H = 400, sys = this.sys, sim = this.sim, fm = sim.fm, ap = sim.ap, fp = ap.fp;
    g.fillStyle = '#020403'; g.fillRect(0, 0, W, H);
    if (!sys.ac) return;
    const row = i => 30 + i * 27; // 14 lines: title, then six label / data pairs, scratchpad
    const txt = (t, x, y, col = '#fff', align = 'left', size = 24) => { g.fillStyle = col; g.font = `500 ${size}px "Barlow Condensed", monospace`; g.textAlign = align; g.textBaseline = 'alphabetic'; g.fillText(t, x, y); };
    const G = '#3ae06a', C = '#3ad0ef', A = '#f6a33c', Mg = '#e060e0', Wh = '#f2f4f5';
    const small = (t, x, y, align = 'left') => txt(t, x, y, Wh, align, 18);
    const pg = this.mcduPage;
    if (pg === 'FPLN' || pg === 'DIR') {
      if (!fp) { txt(pg === 'DIR' ? 'DIR TO' : 'F-PLN', W / 2, row(0), Wh, 'center'); txt('NO F-PLN', W / 2, row(5), A, 'center'); small('BUILD ONE ON THE MAP (M)', W / 2, row(7), 'center'); return; }
      const wps = fp.waypoints, first = Math.max(0, fp.active - 1) + this.mcduScroll;
      if (pg === 'DIR') {
        txt('DIR TO', W / 2, row(0), Wh, 'center'); small(' WAYPOINT', 14, row(1));
        txt('[        ]', 14, row(2), C);
        for (let r = 0; r < 5; r++) { const w = wps[fp.active + this.mcduScroll + r]; if (w) txt(`←${w.ident}`, 14, row(4 + r * 2), C); }
        return;
      }
      txt(` FROM`, 14, row(0), Wh, 'left', 20); txt(fp.waypoints[0]?.ident ?? '', 90, row(0), Wh);
      let prev = wps[first - 1] || null;
      for (let r = 0; r < 5; r++) {
        const i = first + r, w = wps[i]; if (!w) break;
        const y = row(2 + r * 2);
        if (prev) small(`${(distance(prev.lat, prev.lon, w.lat, w.lon) / NM).toFixed(0)}NM`, 300, y - 27, 'right');
        const col = i < fp.active ? Wh : i === fp.active ? Wh : G;
        txt(w.ident, 14, y, col);
        txt(i === fp.active ? '---' : ' ', 250, y, G, 'right');
        const alt = w.alt != null ? (w.alt >= 10000 ? `FL${Math.round(w.alt / 100)}` : String(Math.round(w.alt))) : (i > 0 && i < wps.length - 1 ? `FL${Math.round(fp.cruiseAlt / 100)}` : '-----');
        txt(`/${alt}`, W - 14, y, w.alt != null ? Mg : G, 'right');
        prev = w;
      }
      const d = fp.distToGo(fm.lat / DEG, fm.lon / DEG) / NM;
      small(' DEST', 14, row(12)); small('DIST', 360, row(12), 'right'); small('EFOB', W - 14, row(12), 'right');
      txt(`${wps[wps.length - 1]?.ident ?? ''}`, 14, row(13), Wh); txt(`${Math.round(d)}`, 360, row(13), G, 'right');
      txt(`${((fm.fuel ?? fm.fuelKg ?? 0) / 1000).toFixed(1)}`, W - 14, row(13), G, 'right');
      return;
    }
    if (pg === 'PROG') {
      txt(`${ap.phase || 'PREFLIGHT'}`, W / 2, row(0), G, 'center');
      small(' CRZ', 14, row(1)); small('OPT', 300, row(1)); small('REC MAX', W - 14, row(1), 'right');
      txt(fp ? `FL${Math.round(fp.cruiseAlt / 100)}` : '-----', 14, row(2), C); txt('FL370', 300, row(2), G); txt('FL398', W - 14, row(2), Mg, 'right');
      small(' BRG / DIST TO', 14, row(5));
      const to = fp?.legTo;
      if (to) txt(`${to.ident}  ${(distance(fm.lat / DEG, fm.lon / DEG, to.lat, to.lon) / NM).toFixed(1)}NM`, 14, row(6), G);
      small(' REQUIRED   ACCUR   ESTIMATED', 14, row(9)); txt('1.0NM      HIGH     0.05NM', 14, row(10), G);
      txt(sys.aligned ? 'GPS PRIMARY' : 'IRS IN ALIGN', W / 2, row(12), sys.aligned ? G : A, 'center');
      return;
    }
    if (pg === 'PERF') {
      txt('TAKE OFF', W / 2, row(0), Wh, 'center');
      const v = sim.spec.speeds || {}, v2 = v.v2 || 145;
      small(' V1', 14, row(1)); small('FLP RETR', 200, row(1)); small('RWY', W - 14, row(1), 'right');
      txt(`${Math.round(v.v1 || v.vr || 140)}`, 14, row(2), C); txt(`F=${Math.round(v2 + 20)}`, 200, row(2), G); txt(fp?.depRwy?.ident ?? '---', W - 14, row(2), G, 'right');
      small(' VR', 14, row(3)); small('SLT RETR', 200, row(3)); txt(`${Math.round(v.vr || 145)}`, 14, row(4), C); txt(`S=${Math.round(v2 + 50)}`, 200, row(4), G);
      small(' V2', 14, row(5)); small('CLEAN', 200, row(5)); txt(`${Math.round(v2)}`, 14, row(6), C); txt(`O=${Math.round(v2 + 75)}`, 200, row(6), G);
      small(' TRANS ALT', 14, row(7)); small('FLAPS/THS', W - 14, row(7), 'right'); txt('18000', 14, row(8), C); txt(`${this.sys.sw.flapLever ?? 0}/UP0.0`, W - 14, row(8), C, 'right');
      small(' THR RED/ACC', 14, row(9)); small('FLEX TO TEMP', W - 14, row(9), 'right'); txt('1500/1500', 14, row(10), C); txt('---°', W - 14, row(10), C, 'right');
      return;
    }
    if (pg === 'INIT') {
      txt('INIT', W / 2, row(0), Wh, 'center');
      small(' CO RTE', 14, row(1)); small('FROM/TO', W - 14, row(1), 'right');
      const from = fp?.origin?.ident ?? fp?.waypoints[0]?.ident, to = fp?.dest?.ident ?? fp?.waypoints[fp.waypoints.length - 1]?.ident;
      txt('----------', 14, row(2), A); txt(fp ? `${from}/${to}` : '□□□□/□□□□', W - 14, row(2), fp ? C : A, 'right');
      txt('ALIGN IRS →', W - 14, row(4), sys.aligned ? G : A, 'right');
      small(' FLT NBR', 14, row(5)); txt('WPT001', 14, row(6), C);
      small(' CRZ FL/TEMP', 14, row(11)); txt(fp ? `FL${Math.round(fp.cruiseAlt / 100)}/-54°` : '-----/---°', 14, row(12), C);
      return;
    }
    txt(pg === 'MENU' ? 'MCDU MENU' : pg, W / 2, row(0), Wh, 'center');
    if (pg === 'MENU') { txt('<FMGC (REQ)', 14, row(2), G); txt('<ATSU', 14, row(4), Wh); txt('<AIDS', 14, row(6), Wh); txt('<CFDS', 14, row(8), Wh); }
    else small('PAGE NOT SIMULATED', W / 2, row(6), 'center');
  }

  // ---------------------------------------------------------------- state -> DOM
  sync() {
    const sys = this.sys, sw = sys.sw, fm = this.sim.fm, ap = this.sim.ap, dc = sys.dc, ac = sys.ac, sim = this.sim;
    const now = performance.now();
    const test = sw.annLt === 'TEST' && dc;
    const fireTest = this.fireTest > now && dc;
    const faults = {
      gen1: !sys.engGen(0), gen2: !sys.engGen(1),
      apuGen: sw.apuMaster && !sys.apu.avail && sys.apu.n > 5,
      engPump1: !fm.engines[0]?.running, engPump2: !fm.engines[1]?.running,
      pack1: sw.pack1 && !sys.bleedOk && fm.engines.some(e => e.running), pack2: sw.pack2 && !sys.bleedOk && fm.engines.some(e => e.running),
      bat1: sys.batV[0] < 24 && sw.bat1, bat2: sys.batV[1] < 24 && sw.bat2,
    };
    const tops = { extPwr: sys.extAvail && !sw.extPwr, apuStart: sys.apu.avail, xFeed: sw.xFeed,
      irPb1: sw.ir1 !== 'OFF' && sys.ir[0] < 1, irPb2: sw.ir2 !== 'OFF' && sys.ir[1] < 1, irPb3: sw.ir3 !== 'OFF' && sys.ir[2] < 1,
      agent11: fireTest, agent12: fireTest, agent21: fireTest, agent22: fireTest, agentApu: fireTest };
    for (const b of this.el.querySelectorAll('.pb[data-sw]')) {
      const k = b.dataset.sw, on = !!sw[k], bot = b.dataset.bot, topL = b.dataset.top;
      b.classList.toggle('pressed', on);
      const blink = (topL === 'ALIGN') && Math.floor(now / 500) % 2 === 0;
      const topLit = topL === 'FAULT' ? !!(on && faults[k] && dc) : !!(tops[k] && dc && (topL !== 'ALIGN' || blink));
      let botLit = ['OFF', 'DISC', 'OVRD'].includes(bot) ? !on : bot === 'DISCH' ? false : on;
      if (k.startsWith('bat')) botLit = !on; // battery OFF legend lights from the battery itself
      else botLit = botLit && dc;
      b.classList.toggle('lit-top', topLit || test);
      b.classList.toggle('lit-bot', botLit || test);
      b.classList.toggle('blue', bot === 'ON' || bot === 'SYS ON');
      b.classList.toggle('amber-bot', bot === 'DISCH');
      b.classList.toggle('green-top', topL === 'AVAIL' || topL === 'OPEN');
      b.classList.toggle('white-top', topL === 'ALIGN' || topL === 'SQUIB');
      const gk = b.dataset.guard;
      if (gk) b.classList.toggle('open', this.guards.has(gk));
    }
    for (const t of this.el.querySelectorAll('[data-tog]')) {
      const v = String(sw[t.dataset.tog] ?? (t.dataset.tog === 'nwStrg' ? 'ON' : ''));
      const btns = [...t.querySelectorAll('button')], i = btns.findIndex(x => x.dataset.v === v);
      btns.forEach((x, j) => x.setAttribute('aria-checked', j === i));
      t.style.setProperty('--pos', btns.length > 1 ? Math.max(0, i) / (btns.length - 1) : 0);
    }
    for (const r of this.el.querySelectorAll('[data-rot]')) {
      const v = String(this.rotVal(r.dataset.rot)), btns = [...r.querySelectorAll('[data-v]')];
      let ang = null;
      btns.forEach(x => { const on = x.dataset.v === v; x.setAttribute('aria-checked', on); if (on) ang = x.dataset.a; });
      if (r.classList.contains('pbrk')) r.classList.toggle('on', v === 'ON');
      else r.querySelector('.rot-knob').style.setProperty('--k', `${ang ?? 0}deg`);
    }
    for (const b of this.el.querySelectorAll('.fire')) { b.classList.toggle('pushed', !!sw[b.dataset.sw]); b.classList.toggle('lit', fireTest || test); }
    for (const a of this.el.querySelectorAll('[data-ann]')) {
      const k = a.dataset.ann;
      const lit = k === 'onbat' ? dc && !ac && [sw.ir1, sw.ir2, sw.ir3].some(m => m !== 'OFF') : k.startsWith('smoke') ? this.smokeTest > now && dc : false;
      a.classList.toggle('lit', lit || test);
    }
    this.el.querySelectorAll('.master').forEach((b, i) => {
      b.classList.toggle('on', !!sw[b.dataset.sw]);
      b.querySelector('.fault').classList.toggle('lit', dc && ((fm.engines[i]?.starter && !sys.bleedFor(i) && !fm.engines[i]?.running) || test));
      b.querySelector('.fire-l').classList.toggle('lit', test || fireTest);
    });
    // levers
    const fl = sw.flapLever ?? 0;
    this.el.querySelector('.flap-h').style.top = `${fl * 25}%`;
    this.el.querySelectorAll('[data-flap]').forEach(b => b.setAttribute('aria-pressed', +b.dataset.flap === fl));
    const spl = fm.spoilerArmed ? 0 : fm.spoilerLever > 0.05 ? 14 + fm.spoilerLever * 86 : 14;
    const sh = this.el.querySelector('.spl-h'); sh.style.top = `${spl}%`; sh.classList.toggle('armed', !!fm.spoilerArmed);
    const thrY = sim.revHeld ? 94 : (1 - sim.throttle) * 80;
    this.el.querySelectorAll('.thr-handle').forEach(h => { h.style.top = `calc(${(thrY * 0.94).toFixed(2)}% + 14px)`; });
    this.el.querySelector('.thr').classList.toggle('rev', !!sim.revHeld);
    const trim = (fm.trim || 0) * 13.5; this.el.querySelector('.trim-val').textContent = `${Math.abs(trim).toFixed(1)} ${trim >= 0 ? 'UP' : 'DN'}`;
    this.el.querySelectorAll('.tw-marks').forEach(m => m.style.setProperty('--t', `${(fm.trim || 0) * 60}px`));
    // landing gear
    this.el.querySelector('.gear-lever').classList.toggle('down', !!fm.gearLever);
    this.el.querySelector('.gear-arrow').classList.toggle('lit', (dc && !fm.onGround && fm.agl / FT < 750 && fm.vs < -1 && fm.gearPos < 0.999) || test);
    this.el.querySelectorAll('[data-g]').forEach(i => { const p = fm.gearPos; i.className = !dc ? '' : test ? 'down' : p >= 0.999 ? 'down' : p > 0.001 ? 'unlk' : ''; });
    this.el.querySelectorAll('[data-ab]').forEach(b => { const v = +b.dataset.ab; b.classList.add('blue', 'green-top'); b.classList.toggle('lit-bot', (dc && fm.autobrake === v) || test); b.classList.toggle('lit-top', (dc && fm.autobrake === v && fm.onGround && fm.gs > 10 && fm.brakeL > 0.1) || test); });
    this.el.querySelectorAll('.volt').forEach(o => { const i = +o.dataset.v; o.textContent = dc || sw['bat' + (i + 1)] ? `${sys.batV[i].toFixed(1)}V` : ''; });
    const mw = (sys.masterWarning && Math.floor(now / 400) % 2 === 0) || test || fireTest;
    this.el.querySelectorAll('.mw').forEach(b => b.classList.toggle('lit', mw));
    this.el.querySelectorAll('.mc').forEach(b => b.classList.toggle('lit', sys.masterCaution || test));
    this.el.querySelector('.autoland').classList.toggle('lit', test);
    // FCU and EFIS
    const pw = ac;
    const u = k => this.el.querySelector(`.fcu-unit[data-k="${k}"]`);
    const win = (k, v) => { u(k).querySelector('.fcu-win').textContent = pw ? v : ''; };
    const lab = (k, l, on) => { const e = (k ? u(k) : this.el.querySelector('.fcu-mid'))?.querySelector(`[data-l="${l}"]`); if (e) e.classList.toggle('on', pw && (on || test)); };
    const mach = sw.spdMach === 'MACH';
    win('spd', test ? '888' : ap.spdManaged ? '---•' : mach ? '0.' + String(Math.round(ap.mach * 100)).padStart(2, '0') : String(Math.round(ap.spd)).padStart(3, '0'));
    lab('spd', 'SPD', !mach); lab('spd', 'MACH', mach);
    win('hdg', test ? '888' : ap.lat === 'LNAV' ? '---•' : String(Math.round(ap.hdg) || 360).padStart(3, '0'));
    lab('hdg', 'HDG', !sw.trkFpa); lab('hdg', 'TRK', sw.trkFpa); lab('hdg', 'LAT', ap.lat === 'LNAV');
    const altV = this.metric ? Math.round(ap.alt * FT / 10) * 10 : Math.round(ap.alt);
    win('alt', test ? '88888' : String(altV).padStart(5, '0') + (ap.vert === 'VNAV' ? '•' : ''));
    lab('alt', 'ALT', true); lab('alt', 'LVL/CH', ap.vert === 'FLCH' || ap.vert === 'VNAV');
    win('vs', test ? '+8888' : ap.vert === 'VS' ? (sw.trkFpa ? `${ap.vs >= 0 ? '+' : '−'}${(Math.abs(ap.vs) / 1000).toFixed(1)}` : `${ap.vs >= 0 ? '+' : '−'}${String(Math.abs(Math.round(ap.vs / 100))).padStart(2, '0')}oo`) : '-----');
    lab('vs', 'V/S', !sw.trkFpa); lab('vs', 'FPA', sw.trkFpa);
    lab(null, 'HDGVS', !sw.trkFpa); lab(null, 'TRKFPA', sw.trkFpa); lab(null, 'VS1', !sw.trkFpa); lab(null, 'FPA1', sw.trkFpa);
    if (this.expedOn && ap.vert !== 'FLCH') this.expedOn = false;
    const lit = { ap1: ap.engaged, ap2: false, athr: ap.athr, appr: ap.armed.gs || ap.vert === 'GS', loc: (ap.armed.loc || ap.lat === 'LOC') && !(ap.armed.gs || ap.vert === 'GS'), exped: this.expedOn, metric: this.metric, fd: ap.fd, ls: sw.ls, cstr: sw.cstr, wpt: sw.wpt, vord: sw.vord, ndb: sw.ndb, arpt: sw.arpt, terrNd: sw.terrNd };
    this.el.querySelectorAll('.fcu-b').forEach(b => { const k = b.dataset.fcu || b.dataset.efis; if (k) b.classList.toggle('lit', (pw && !!lit[k]) || test); });
    this.el.querySelector('.baro-win').textContent = pw ? (test ? '8888' : sw.baroStd ? 'Std' : String(Math.round(sim.weather.cfg.qnh))) : '';
    // ECAM control panel
    const page = sw.sdPage;
    this.el.querySelectorAll('[data-ecp]').forEach(b => b.classList.toggle('lit', (dc && b.dataset.ecp === page) || (b.dataset.ecp === 'CLR' && dc && (sys.masterCaution || sys.masterWarning)) || test));
    // RMP and transponder
    const atc = window.app?.atc;
    if (atc && !this.rmpManual) { const f = atc.freq(atc.unitApt, atc.unit); if (f) sw.rmpActive = f; }
    const rmpOn = dc && sw.rmpOn !== 'OFF';
    this.el.querySelector('.rmp-act').textContent = rmpOn ? sw.rmpActive.toFixed(3) : '';
    this.el.querySelector('.rmp-stby').textContent = rmpOn ? sw.rmpStby.toFixed(3) : '';
    this.el.querySelectorAll('.rk').forEach((b, i) => b.classList.toggle('lit', (rmpOn && i === 0) || test));
    this.el.querySelector('.xpdr-code').textContent = dc ? (this.xpdrEntry ? this.xpdrEntry.padEnd(4, '-') : (atc?.squawk && !this.xpdrSet ? atc.squawk : sw.xpdrCode)) : '';
    this.el.querySelector('.rud output').textContent = dc ? 'R 0.0' : '';
    this.el.querySelectorAll('.mcdu-ann i').forEach((i, n) => i.classList.toggle('lit', test || (n === 1 && dc && !ac)));
    // start-up flow
    if (this.flowOpen) {
      const steps = sys.flow();
      const next = steps.findIndex(s => !s[1]);
      const nDone = steps.filter(s => s[1]).length;
      const html = `<p class="ck-prog">${nDone === steps.length ? 'Ready to taxi. Everything is set up.' : `${nDone} of ${steps.length} done`}</p>` + steps.map(([t, done, panel], i) => (next < 0 || i < next - 1 || i > next + 2) ? '' : `<li value="${i + 1}" class="${done ? 'done' : i === next ? 'next' : ''}">${esc(t)}${i === next ? ` <button class="link" data-tab="${panel}">${panel === 'overhead' ? 'Overhead' : panel === 'main' ? 'Main panel' : 'Pedestal'}</button>` : ''}</li>`).join('');
      const ol = this.el.querySelector('.ck-flow ol');
      if (ol.dataset.h !== html) { ol.innerHTML = html; ol.dataset.h = html; }
    }
  }

  // ---------------------------------------------------------------- frame
  update(dt) {
    if (!this.visible) return;
    this.syncT -= dt;
    if (this.syncT <= 0) { this.syncT = 0.15; this.sync(); }
    this.drawT -= dt;
    if (this.drawT > 0) return;
    this.drawT = 1 / 15;
    if (this.tab === 'pedestal') { this.drawMcdu(); return; }
    if (this.tab !== 'main') return;
    const sys = this.sys;
    for (const k in this.cv) {
      const { c, g } = this.cv[k];
      const r = c.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
      const W = Math.round(r.width * dpr), H = Math.round(r.height * dpr);
      if (!W || !H) continue;
      if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
      g.setTransform(1, 0, 0, 1, 0, 0);
      const powered = k === 'isis' || k === 'clk' ? sys.dc : sys.displays;
      if (!powered) { g.fillStyle = '#05080b'; g.fillRect(0, 0, W, H); continue; }
      if (k === 'pfd') this.drawPfd(g, W, H);
      else if (k === 'nd') drawND(g, W, H, this.sim, sys, window.app?.db);
      else if (k === 'ewd') drawEWD(g, W, H, this.sim, sys);
      else if (k === 'sd') drawSD(g, W, H, this.sim, sys, sys.sw.sdPage === 'auto' ? autoPage(this.sim, sys) : sys.sw.sdPage);
      else if (k === 'isis') this.drawIsis(g, W, H);
      else if (k === 'clk') this.drawClock(g, W, H);
    }
    this.drawBrakes();
  }
  drawPfd(g, W, H) {
    const sys = this.sys, sw = sys.sw, sim = this.sim;
    drawPFD(g, W, H, sim, { ls: sw.ls, fpv: sw.trkFpa });
    const font = px => `700 ${px}px "Barlow Condensed", sans-serif`;
    const irOff = [sw.ir1, sw.ir2, sw.ir3].every(m => m === 'OFF');
    const fmaH = Math.round(H * 0.12), cx = W * 0.44, cy = fmaH + (H - fmaH) * 0.44, R = Math.min(W * 0.25, (H - fmaH) * 0.36);
    const flag = (x, y, w, h, t) => { g.fillStyle = '#0d141b'; g.fillRect(x, y, w, h); g.fillStyle = AV.red; g.font = font(R * 0.2); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t, x + w / 2, y + h / 2); };
    if (!sys.aligned) {
      flag(cx - R * 1.06, cy - R * 1.11, R * 2.12, R * 2.17, 'ATT');
      flag(cx - R * 1.1, cy + R * 1.12, R * 2.2, H - (cy + R * 1.12), 'HDG');
    }
    if (irOff) { flag(0, fmaH + 2, cx - R * 1.08, H - fmaH, 'SPD'); flag(cx + R * 1.07, fmaH + 2, W - cx - R * 1.07, H - fmaH, 'ALT'); }
  }
  // integrated standby instrument: attitude, airspeed and altitude on its own sensors
  drawIsis(g, W, H) {
    const fm = this.sim.fm, cx = W / 2, cy = H * 0.5, px = H / 50;
    g.save(); g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    g.beginPath(); g.rect(W * 0.22, H * 0.08, W * 0.56, H * 0.82); g.clip();
    g.translate(cx, cy); g.rotate(-fm.roll);
    const p = fm.pitch / DEG * px;
    g.fillStyle = '#1f8fe0'; g.fillRect(-W, -H * 2 + p, W * 2, H * 2);
    g.fillStyle = '#8a5a26'; g.fillRect(-W, p, W * 2, H * 2);
    g.strokeStyle = '#fff'; g.lineWidth = Math.max(1, W / 120); g.beginPath(); g.moveTo(-W, p); g.lineTo(W, p);
    for (const d of [-10, 10, 20]) { const y = p - d * px; g.moveTo(-W * 0.08, y); g.lineTo(W * 0.08, y); }
    g.stroke(); g.restore();
    g.strokeStyle = '#f6d23c'; g.lineWidth = Math.max(2, W / 60); g.beginPath(); g.moveTo(cx - W * 0.2, cy); g.lineTo(cx - W * 0.07, cy); g.moveTo(cx + W * 0.07, cy); g.lineTo(cx + W * 0.2, cy); g.stroke();
    g.fillStyle = '#fff'; g.font = `600 ${Math.round(H / 9)}px "Barlow Condensed", sans-serif`; g.textBaseline = 'middle';
    g.textAlign = 'left'; g.fillText(String(Math.round(Math.max(30, fm.ias / KT))), 2, cy);
    g.textAlign = 'right'; g.fillText(String(Math.round(fm.alt / FT / 10) * 10), W - 2, cy);
    g.textAlign = 'center'; g.fillStyle = '#3ad0ef'; g.font = `600 ${Math.round(H / 12)}px "Barlow Condensed", sans-serif`;
    g.fillText(`${Math.round(this.sim.weather.cfg.qnh)} hPa`, cx, H * 0.95);
  }
  drawClock(g, W, H) {
    const d = new Date();
    g.fillStyle = '#060606'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#ffb547'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `500 ${Math.round(H * 0.42)}px "Barlow Condensed", monospace`;
    g.fillText(`${String(d.getUTCHours()).padStart(2, '0')} ${String(d.getUTCMinutes()).padStart(2, '0')}`, W / 2, H * 0.4);
    g.font = `500 ${Math.round(H * 0.22)}px "Barlow Condensed", monospace`;
    g.fillText(`UTC  ${String(d.getUTCSeconds()).padStart(2, '0')}`, W / 2, H * 0.8);
  }
  // triple indicator: accumulator and left / right brake pressure (x1000 PSI)
  drawBrakes() {
    const g = this.brk, sys = this.sys, fm = this.sim.fm;
    g.fillStyle = '#0b0d0e'; g.fillRect(0, 0, 150, 112);
    const accu = sys.hydOk('Y') ? 3 : fm.parkingBrake ? 2.8 : 2.2;
    const bp = fm.parkingBrake ? 2 : Math.max(fm.brakeL, fm.brakeR) * (sys.hydOk('G') ? 1 : 0.4) * 3;
    g.font = '600 10px "Barlow Condensed", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    g.strokeStyle = '#e8ecef'; g.lineWidth = 1.5; g.beginPath(); g.arc(75, 58, 30, Math.PI * 1.2, Math.PI * 1.8); g.stroke();
    g.strokeStyle = '#2fe05a'; g.lineWidth = 4; g.beginPath(); g.arc(75, 58, 33, Math.PI * 1.65, Math.PI * 1.8); g.stroke();
    const needle = (cx, cy, a, len) => { g.strokeStyle = '#fff'; g.lineWidth = 2.5; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len); g.stroke(); };
    needle(75, 58, Math.PI * 1.2 + Math.PI * 0.6 * clamp(accu / 4, 0, 1), 28);
    for (const [x, dir] of [[26, 1], [124, -1]]) {
      g.strokeStyle = '#e8ecef'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x, 40); g.lineTo(x, 92); g.stroke();
      g.strokeStyle = '#2fe05a'; g.lineWidth = 4; g.beginPath(); g.moveTo(x - dir * 4, 52); g.lineTo(x - dir * 4, 66); g.stroke();
      const y = 92 - clamp(bp / 3, 0, 1) * 52;
      g.fillStyle = '#fff'; g.beginPath(); g.moveTo(x + dir * 2, y); g.lineTo(x + dir * 18, y - 4); g.lineTo(x + dir * 18, y + 4); g.fill();
    }
    g.fillStyle = '#e8ecef';
    g.fillText('ACCU', 75, 74); g.fillText('PRESS', 75, 85); g.fillText('BRAKES', 75, 104); g.fillText('L', 26, 104); g.fillText('R', 124, 104);
    g.fillText('3', 14, 46); g.fillText('0', 14, 94); g.fillText('3', 136, 46); g.fillText('0', 136, 94);
    g.font = '600 8px "Barlow Condensed", sans-serif'; g.fillText('PSI x 1000', 75, 16);
  }
}
