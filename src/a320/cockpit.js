// A320 cockpit for Advanced mode: the main instrument panel (FCU, PFD, ND, E/WD, SD, gear
// lever, autobrake, master warning and caution), the overhead panel and the pedestal. Every
// switch is clickable and drives A320Systems or the autopilot. Tab shows or hides the panels.
import { drawPFD, AV } from '../app/pfd.js';
import { DEG, FT, KT, NM, clamp, wrap360, distance, bearing, wrapPi } from '../sim/math.js';
import { ALIGN_TIME } from './systems.js';

const font = (px, w = 500) => `${w} ${px}px "Barlow Condensed", "Arial Narrow", sans-serif`;
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// push-button: data-sw names the switch. legend: [top lit legend, bottom legend, kind]
// kind 'off' = lights "OFF" when released (normally-on buttons), 'on' = lights "ON" when pressed.
const PB = (sw, name, kind = 'off', top = 'FAULT') => `<button class="pb ${kind}" data-sw="${sw}" aria-label="${esc(name)}"><span class="pb-name">${name}</span><span class="pb-face"><i class="top">${top}</i><i class="bot">${kind === 'off' ? 'OFF' : 'ON'}</i></span></button>`;
const SEL = (sw, name, opts) => `<div class="sel" data-sel="${sw}" role="radiogroup" aria-label="${esc(name)}"><span class="pb-name">${name}</span><div>${opts.map(([v, l]) => `<button role="radio" data-v="${v}">${l}</button>`).join('')}</div></div>`;
const GROUP = (title, body, cls = '') => `<section class="ovh ${cls}"><h3>${title}</h3><div class="ovh-row">${body}</div></section>`;

export class Cockpit {
  constructor(root, sim, { audio, onMsg }) {
    this.root = root; this.sim = sim; this.sys = sim.sys; this.audio = audio; this.onMsg = onMsg;
    this.el = document.createElement('div');
    this.el.className = 'cockpit';
    root.appendChild(this.el);
    this.tab = 'main'; this.visible = true; this.drawT = 0; this.syncT = 0; this.flowOpen = sim.coldDark;
    this.build();
  }
  destroy() { this.el.remove(); }
  toggle(v = !this.visible) { this.visible = v; this.el.hidden = !v; }
  controls() {}

  // ---------------------------------------------------------------- DOM
  build() {
    const s = this.sim;
    this.el.innerHTML = `
      <nav class="ck-tabs" aria-label="Cockpit panels">
        <button data-tab="main">Main panel</button><button data-tab="overhead">Overhead</button><button data-tab="pedestal">Pedestal</button>
        <button class="ck-flowbtn" aria-expanded="false">Start-up flow</button>
        <span class="ck-hint">Tab hides the panels · drag in the view to look around</span>
      </nav>
      <div class="ck-body">
        <div class="ck-page" data-page="main">
          <div class="fcu">
            <div class="fcu-win" data-k="spd"><span class="fcu-l">SPD</span><output></output><div class="fcu-knob"><button data-d="-1" aria-label="Speed down">−</button><button class="push" data-p="spd" title="Push: managed speed">Push</button><button class="pull" data-q="spd" title="Pull: selected speed">Pull</button><button data-d="1" aria-label="Speed up">+</button></div></div>
            <div class="fcu-win" data-k="hdg"><span class="fcu-l">HDG</span><output></output><div class="fcu-knob"><button data-d="-1" aria-label="Heading left">−</button><button class="push" data-p="hdg" title="Push: managed navigation (flight plan)">Push</button><button class="pull" data-q="hdg" title="Pull: selected heading">Pull</button><button data-d="1" aria-label="Heading right">+</button></div></div>
            <div class="fcu-btns"><button class="fcu-b" data-b="loc">LOC</button><button class="fcu-b" data-b="ap1">AP1</button><button class="fcu-b" data-b="ap2">AP2</button><button class="fcu-b" data-b="athr">A/THR</button><button class="fcu-b" data-b="appr">APPR</button><button class="fcu-b" data-b="exped">EXPED</button></div>
            <div class="fcu-win" data-k="alt"><span class="fcu-l">ALT</span><output></output><div class="fcu-knob"><button data-d="-1" aria-label="Altitude down">−</button><button class="push" data-p="alt" title="Push: managed climb or descent">Push</button><button class="pull" data-q="alt" title="Pull: open climb or descent">Pull</button><button data-d="1" aria-label="Altitude up">+</button></div></div>
            <div class="fcu-win" data-k="vs"><span class="fcu-l">V/S</span><output></output><div class="fcu-knob"><button data-d="-1" aria-label="Vertical speed down">−</button><button class="push" data-p="vs" title="Push: level off">Push</button><button class="pull" data-q="vs" title="Pull: fly the vertical speed">Pull</button><button data-d="1" aria-label="Vertical speed up">+</button></div></div>
            <div class="efis"><button class="fcu-b" data-b="baro">STD</button><label>ND range <select data-nd="range">${[10, 20, 40, 80, 160, 320].map(r => `<option ${r === 20 ? 'selected' : ''}>${r}</option>`).join('')}</select></label></div>
          </div>
          <div class="ck-main">
            <div class="mwc"><button class="mw" data-b="mw" aria-label="Master warning">MASTER<br>WARN</button><button class="mc" data-b="mc" aria-label="Master caution">MASTER<br>CAUT</button></div>
            <div class="du"><canvas data-du="pfd"></canvas></div>
            <div class="du"><canvas data-du="nd"></canvas></div>
            <div class="du-col"><div class="du"><canvas data-du="ewd"></canvas></div></div>
            <div class="du"><canvas data-du="sd"></canvas></div>
            <div class="ldg">
              <div class="gear-lights"><i data-g="0"></i><i data-g="1"></i><i data-g="2"></i></div>
              <button class="gear-lever" data-b="gear" aria-label="Landing gear lever"><span>UP</span><span>DOWN</span></button>
              <div class="abrk"><span class="pb-name">AUTO BRK</span><button data-ab="1">LO</button><button data-ab="2">MED</button><button data-ab="3">MAX</button></div>
            </div>
          </div>
        </div>
        <div class="ck-page" data-page="overhead">
          <div class="ovh-grid">
            ${GROUP('ADIRS', `${SEL('ir1', 'IR 1', [['OFF', 'OFF'], ['NAV', 'NAV'], ['ATT', 'ATT']])}${SEL('ir3', 'IR 3', [['OFF', 'OFF'], ['NAV', 'NAV'], ['ATT', 'ATT']])}${SEL('ir2', 'IR 2', [['OFF', 'OFF'], ['NAV', 'NAV'], ['ATT', 'ATT']])}<div class="ann" data-ann="onbat">ON BAT</div><div class="ann" data-ann="align">ALIGN</div>`, 'adirs')}
            ${GROUP('ELEC', `${PB('bat1', 'BAT 1')}<output class="volt" data-v="0"></output>${PB('bat2', 'BAT 2')}<output class="volt" data-v="1"></output>${PB('gen1', 'GEN 1')}${PB('apuGen', 'APU GEN')}${PB('extPwr', 'EXT PWR', 'on', 'AVAIL')}${PB('gen2', 'GEN 2')}`, 'elec')}
            ${GROUP('APU', `${PB('apuMaster', 'MASTER SW', 'on')}${PB('apuStart', 'START', 'on', 'AVAIL')}`, 'apu')}
            ${GROUP('FUEL', `${PB('pumpL1', 'L TK 1')}${PB('pumpL2', 'L TK 2')}${PB('pumpC1', 'CTR TK 1')}${PB('pumpC2', 'CTR TK 2')}${PB('pumpR1', 'R TK 1')}${PB('pumpR2', 'R TK 2')}`, 'fuel')}
            ${GROUP('AIR COND', `${PB('pack1', 'PACK 1')}${PB('bleed1', 'ENG 1 BLEED')}${PB('apuBleed', 'APU BLEED', 'on')}${PB('bleed2', 'ENG 2 BLEED')}${PB('pack2', 'PACK 2')}`, 'air')}
            ${GROUP('HYD', `${PB('engPump1', 'ENG 1 PUMP')}${PB('bluePump', 'BLUE ELEC PUMP')}${PB('ptu', 'PTU')}${PB('engPump2', 'ENG 2 PUMP')}${PB('yellowElec', 'YELLOW ELEC PUMP', 'on')}`, 'hyd')}
            ${GROUP('EXT LT', `${SEL('strobe', 'STROBE', [['OFF', 'OFF'], ['AUTO', 'AUTO'], ['ON', 'ON']])}${PB('beacon', 'BEACON', 'on')}${PB('wing', 'WING', 'on')}${PB('navLogo', 'NAV & LOGO', 'on')}${SEL('land', 'LAND', [['OFF', 'OFF'], ['ON', 'ON']])}${SEL('nose', 'NOSE', [['OFF', 'OFF'], ['TAXI', 'TAXI'], ['TO', 'T.O.']])}`, 'lights')}
            ${GROUP('SIGNS', `${PB('seatBelts', 'SEAT BELTS', 'on')}${PB('noSmoking', 'NO SMOKING', 'on')}`, 'signs')}
          </div>
        </div>
        <div class="ck-page" data-page="pedestal">
          <div class="ped">
            <section class="ped-thr"><h3>Thrust levers</h3><div class="thr-track"><div class="thr-handle"></div>${[['TOGA', 1], ['FLX', 0.9], ['CL', 0.78], ['IDLE', 0]].map(([l, v]) => `<button data-thr="${v}" style="--y:${(1 - v) * 100}%">${l}</button>`).join('')}</div><p class="ped-note">Keys: = and − move the levers, R holds reverse</p></section>
            <section class="ped-eng"><h3>Engines</h3>
              <div class="masters">${[1, 2].map(i => `<button class="master" data-sw="master${i}" aria-label="Engine ${i} master"><span class="pb-name">ENG ${i}</span><span class="lever"></span><span class="mlab">ON</span><span class="mlab off">OFF</span><i class="fault">FAULT</i></button>`).join('')}</div>
              ${SEL('engMode', 'MODE', [['CRANK', 'CRANK'], ['NORM', 'NORM'], ['IGN', 'IGN / START']])}
            </section>
            <section class="ped-cfg"><h3>Configuration</h3>
              <div class="sel" data-flaps><span class="pb-name">FLAPS</span><div>${s.spec.flaps.map((f, i) => `<button data-flap="${i}">${f.l}</button>`).join('')}</div></div>
              <div class="sel" data-spl><span class="pb-name">SPEED BRAKE</span><div><button data-spl="ret">RET</button><button data-spl="arm">ARM</button><button data-spl="half">½</button><button data-spl="full">FULL</button></div></div>
              <div class="sel" data-pbrk><span class="pb-name">PARKING BRAKE</span><div><button data-pbrk="0">OFF</button><button data-pbrk="1">ON</button></div></div>
              ${SEL('xpdr', 'XPDR', [['STBY', 'STBY'], ['AUTO', 'AUTO']])}
            </section>
          </div>
        </div>
      </div>
      <aside class="ck-flow" hidden><h3>Cold and dark start-up</h3><ol></ol><button class="link ck-quick">Do it for me (Ctrl+E)</button></aside>`;
    this.cv = {};
    for (const c of this.el.querySelectorAll('canvas[data-du]')) this.cv[c.dataset.du] = { c, g: c.getContext('2d') };
    this.el.addEventListener('click', e => this.click(e));
    this.el.addEventListener('wheel', e => {
      const w = e.target.closest('.fcu-win'); if (!w) return;
      e.preventDefault(); this.knob(w.dataset.k, e.deltaY < 0 ? 1 : -1, e.shiftKey);
    }, { passive: false });
    this.el.querySelector('[data-nd="range"]').onchange = e => { this.sys.sw.ndRange = +e.target.value; };
    this.el.querySelector('.ck-flowbtn').onclick = () => this.setFlow(!this.flowOpen);
    this.el.querySelector('.ck-quick').onclick = () => this.sim.command('autostart');
    this.setTab('main'); this.setFlow(this.flowOpen);
    this.sync(true);
  }
  setTab(t) {
    this.tab = t;
    for (const b of this.el.querySelectorAll('[data-tab]')) b.setAttribute('aria-current', b.dataset.tab === t ? 'page' : 'false');
    for (const p of this.el.querySelectorAll('.ck-page')) p.hidden = p.dataset.page !== t;
    this.drawT = 0;
  }
  setFlow(v) { this.flowOpen = v; this.el.querySelector('.ck-flow').hidden = !v; this.el.querySelector('.ck-flowbtn').setAttribute('aria-expanded', v); this.sync(true); }

  click(e) {
    const b = e.target.closest('button'); if (!b) return;
    const sys = this.sys, sw = sys.sw, sim = this.sim, ap = sim.ap, fm = sim.fm;
    this.audio?.play?.('click');
    if (b.dataset.tab) return this.setTab(b.dataset.tab);
    if (b.dataset.sw) {
      const k = b.dataset.sw;
      if (k === 'extPwr' && !sys.extAvail) { this.onMsg('External power is not available here'); return; }
      sw[k] = !sw[k];
      if (k === 'apuStart' && sw[k] && !sw.apuMaster) { sw[k] = false; this.onMsg('Turn the APU master switch on first'); }
    }
    const sel = b.closest('[data-sel]');
    if (sel && b.dataset.v) sw[sel.dataset.sel] = b.dataset.v;
    if (b.dataset.flap !== undefined) { const want = +b.dataset.flap; if (!sys.blocks('flaps')) { fm.flapsLever = want; } else this.onMsg(sys.blocks('flaps')); }
    if (b.dataset.spl) { const v = b.dataset.spl; fm.spoilerArmed = v === 'arm'; fm.spoilerLever = v === 'half' ? 0.5 : v === 'full' ? 1 : 0; }
    if (b.dataset.pbrk !== undefined) fm.parkingBrake = b.dataset.pbrk === '1';
    if (b.dataset.thr !== undefined) { this.sim.throttle = +b.dataset.thr; }
    if (b.dataset.ab) fm.autobrake = fm.autobrake === +b.dataset.ab ? 0 : +b.dataset.ab;
    if (b.dataset.d) this.knob(b.closest('.fcu-win').dataset.k, +b.dataset.d, e.shiftKey);
    if (b.dataset.p) this.push(b.dataset.p);
    if (b.dataset.q) this.pull(b.dataset.q);
    switch (b.dataset.b) {
      case 'ap1': case 'ap2': sim.command('ap'); break;
      case 'athr': sim.command('athr'); break;
      case 'appr': sim.command('appr'); break;
      case 'loc': if (ap.ils) { ap.armed.loc = true; this.onMsg('Localizer armed'); } else this.onMsg('No ILS tuned'); break;
      case 'exped': ap.setVert('FLCH'); ap.spdManaged = false; ap.spd = ap.alt > fm.alt / FT ? Math.round(sim.spec.speeds.v2 + 30) : 340; break;
      case 'baro': sw.baroStd = !sw.baroStd; break;
      case 'gear': sim.command('gear'); break;
      case 'mw': case 'mc': sys.ackMaster(); break;
    }
    for (const m of ap.messages.splice(0)) this.onMsg(m);
    this.sync(true); this.drawT = 0;
  }
  knob(k, d, big) {
    const ap = this.sim.ap;
    if (k === 'spd') { ap.spd = clamp(ap.spd + d * (big ? 10 : 1), 100, 399); ap.spdManaged = false; }
    if (k === 'hdg') ap.hdg = wrap360(ap.hdg + d * (big ? 10 : 1));
    if (k === 'alt') ap.alt = clamp(Math.round(ap.alt / 100) * 100 + d * (big ? 1000 : 100), 100, 39800);
    if (k === 'vs') { ap.vs = clamp(ap.vs + d * 100, -6000, 6000); }
    this.sync(true);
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

  // reflect switch state in the DOM
  sync(force) {
    const sys = this.sys, sw = sys.sw, fm = this.sim.fm, ap = this.sim.ap, dc = sys.dc;
    for (const b of this.el.querySelectorAll('.pb[data-sw]')) {
      const k = b.dataset.sw, on = !!sw[k];
      b.classList.toggle('pressed', on);
      let fault = false, avail = false;
      if (k === 'extPwr') avail = sys.extAvail && !on;
      if (k === 'apuStart') avail = sys.apu.avail;
      if (k.startsWith('pump')) fault = dc && on && fm.engines.some(e => e.running) && false;
      if (k.startsWith('gen')) fault = on && dc && !sys.engGen(+k[3] - 1);
      if (k === 'apuGen') fault = on && dc && sys.apu.avail === false && sw.apuMaster;
      if (k.startsWith('engPump')) fault = on && dc && !fm.engines[+k.slice(-1) - 1]?.running;
      if (k.startsWith('bleed')) fault = on && dc && !fm.engines[+k.slice(-1) - 1]?.running && false;
      b.classList.toggle('lit-top', dc && (fault || avail));
      b.classList.toggle('lit-bot', dc && (b.classList.contains('off') ? !on : on));
      if (k === 'bat1' || k === 'bat2') b.classList.toggle('lit-bot', !on);
    }
    for (const s of this.el.querySelectorAll('[data-sel]')) for (const b of s.querySelectorAll('button')) b.setAttribute('aria-checked', sw[s.dataset.sel] === b.dataset.v);
    for (const b of this.el.querySelectorAll('.master')) b.classList.toggle('on', !!sw[b.dataset.sw]);
    this.el.querySelectorAll('.master .fault').forEach((f, i) => f.classList.toggle('lit', dc && fm.engines[i]?.phase === 'crank' && !sys.bleedOk));
    this.el.querySelectorAll('[data-flap]').forEach(b => b.setAttribute('aria-pressed', +b.dataset.flap === fm.flapsLever));
    const spl = fm.spoilerArmed ? 'arm' : fm.spoilerLever >= 0.9 ? 'full' : fm.spoilerLever > 0.1 ? 'half' : 'ret';
    this.el.querySelectorAll('[data-spl]').forEach(b => b.dataset.spl && b.setAttribute('aria-pressed', b.dataset.spl === spl));
    this.el.querySelectorAll('[data-pbrk] button').forEach(b => b.setAttribute('aria-pressed', (b.dataset.pbrk === '1') === !!fm.parkingBrake));
    this.el.querySelectorAll('[data-ab]').forEach(b => b.classList.toggle('lit', dc && fm.autobrake === +b.dataset.ab));
    this.el.querySelector('.thr-handle').style.top = `${(1 - this.sim.throttle) * 100}%`;
    const gl = this.el.querySelector('.gear-lever'); gl.classList.toggle('down', !!fm.gearLever);
    this.el.querySelectorAll('[data-g]').forEach(i => { const p = fm.gearPos; i.className = !dc ? '' : p >= 0.999 ? 'down' : p > 0.001 ? 'transit' : ''; });
    this.el.querySelector('[data-ann="onbat"]').classList.toggle('lit', dc && !sys.ac && [sw.ir1, sw.ir2, sw.ir3].some(m => m !== 'OFF'));
    this.el.querySelector('[data-ann="align"]').classList.toggle('lit', dc && !sys.aligned && [sw.ir1, sw.ir2, sw.ir3].some(m => m !== 'OFF') && Math.floor(performance.now() / 600) % 2 === 0);
    this.el.querySelectorAll('output.volt').forEach(o => { o.textContent = dc ? sys.batV[+o.dataset.v].toFixed(1) + ' V' : ''; });
    this.el.querySelector('.mw').classList.toggle('lit', sys.masterWarning && Math.floor(performance.now() / 400) % 2 === 0);
    this.el.querySelector('.mc').classList.toggle('lit', sys.masterCaution);
    // FCU
    const pw = dc && sys.ac;
    const fcu = (k, v) => { const o = this.el.querySelector(`.fcu-win[data-k="${k}"] output`); o.textContent = pw ? v : ''; };
    fcu('spd', ap.spdManaged ? '---•' : String(Math.round(ap.spd)).padStart(3, '0'));
    fcu('hdg', ap.lat === 'LNAV' ? '---•' : String(Math.round(ap.hdg) || 360).padStart(3, '0'));
    fcu('alt', String(Math.round(ap.alt)).padStart(5, '0') + (ap.vert === 'VNAV' ? '•' : ''));
    fcu('vs', ap.vert === 'VS' ? (ap.vs >= 0 ? '+' : '−') + String(Math.abs(Math.round(ap.vs / 100))).padStart(2, '0') + 'oo' : '-----');
    const lit = { ap1: ap.engaged, ap2: false, athr: ap.athr, appr: ap.armed.gs || ap.vert === 'GS', loc: ap.armed.loc || ap.lat === 'LOC', baro: sw.baroStd, exped: false };
    this.el.querySelectorAll('.fcu-b').forEach(b => b.classList.toggle('lit', pw && !!lit[b.dataset.b]));
    // flow
    if (this.flowOpen) {
      const steps = sys.flow();
      const next = steps.findIndex(s => !s[1]);
      const nDone = steps.filter(s => s[1]).length;
      const html = `<p class="ck-prog">${nDone === steps.length ? 'Ready to taxi. Everything is set up.' : `${nDone} of ${steps.length} done`}</p>` + steps.map(([t, done, panel], i) => (next < 0 || i < next - 1 || i > next + 2) ? '' : `<li value="${i + 1}" class="${done ? 'done' : i === next ? 'next' : ''}">${esc(t)}${i === next ? ` <button class="link" data-tab="${panel}">${panel === 'overhead' ? 'Overhead' : 'Pedestal'}</button>` : ''}</li>`).join('');
      const ol = this.el.querySelector('.ck-flow ol');
      if (ol.dataset.h !== html) { ol.innerHTML = html; ol.dataset.h = html; }
    }
  }

  // ---------------------------------------------------------------- frame
  update(dt) {
    if (!this.visible) return;
    this.syncT -= dt;
    if (this.syncT <= 0) { this.syncT = 0.15; this.sync(); }
    if (this.tab !== 'main') return;
    this.drawT -= dt;
    if (this.drawT > 0) return;
    this.drawT = 1 / 15;
    for (const k in this.cv) {
      const { c, g } = this.cv[k];
      const r = c.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
      const W = Math.round(r.width * dpr), H = Math.round(r.height * dpr);
      if (!W || !H) continue;
      if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
      g.setTransform(1, 0, 0, 1, 0, 0);
      if (!this.sys.displays) { g.fillStyle = '#05080b'; g.fillRect(0, 0, W, H); continue; }
      this['draw_' + k](g, W, H);
    }
  }

  draw_pfd(g, W, H) {
    const sys = this.sys, sw = sys.sw;
    drawPFD(g, W, H, this.sim);
    const irOff = [sw.ir1, sw.ir2, sw.ir3].every(m => m === 'OFF');
    const fmaH = Math.round(H * 0.12), cx = W * 0.44, cy = fmaH + (H - fmaH) * 0.44, R = Math.min(W * 0.25, (H - fmaH) * 0.36);
    const flag = (x, y, w, h, t) => { g.fillStyle = '#0d141b'; g.fillRect(x, y, w, h); g.fillStyle = AV.red; g.font = font(R * 0.2, 700); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t, x + w / 2, y + h / 2); };
    if (!sys.aligned) {
      flag(cx - R * 1.06, cy - R * 1.11, R * 2.12, R * 2.17, 'ATT');
      flag(cx - R * 1.1, cy + R * 1.12, R * 2.2, H - (cy + R * 1.12), 'HDG');
    }
    if (irOff) { flag(0, fmaH + 2, cx - R * 1.08, H - fmaH, 'SPD'); flag(cx + R * 1.07, fmaH + 2, W - cx - R * 1.07, H - fmaH, 'ALT'); }
  }

  draw_nd(g, W, H) {
    const sim = this.sim, fm = sim.fm, ap = sim.ap, sys = this.sys;
    g.fillStyle = AV.bg; g.fillRect(0, 0, W, H);
    const f = Math.min(W, H);
    const cx = W / 2, cy = H * 0.8, R = f * 0.62;
    if (!sys.aligned) { g.fillStyle = AV.red; g.font = font(f * 0.07, 700); g.textAlign = 'center'; g.fillText('MAP NOT AVAIL', cx, H * 0.45); return; }
    const hdg = fm.heading, range = sys.sw.ndRange * NM;
    const trk = fm.gs > 2 ? Math.atan2(fm.vel[1], fm.vel[0]) : hdg;
    const toXY = (lat, lon) => { const d = distance(fm.lat, fm.lon, lat, lon), b = bearing(fm.lat, fm.lon, lat, lon) - hdg; return [cx + Math.sin(b) * d / range * R, cy - Math.cos(b) * d / range * R]; };
    // compass arc
    g.save();
    g.beginPath(); g.rect(0, 0, W, H); g.clip();
    g.strokeStyle = AV.white; g.lineWidth = Math.max(1, f * 0.004);
    g.beginPath(); g.arc(cx, cy, R, -Math.PI / 2 - 0.85, -Math.PI / 2 + 0.85); g.stroke();
    g.setLineDash([f * 0.01, f * 0.015]); g.strokeStyle = 'rgba(242,245,247,.5)';
    g.beginPath(); g.arc(cx, cy, R / 2, -Math.PI / 2 - 0.9, -Math.PI / 2 + 0.9); g.stroke(); g.setLineDash([]);
    g.fillStyle = AV.white; g.font = font(f * 0.045, 600); g.textAlign = 'center'; g.textBaseline = 'middle';
    for (let d = 0; d < 360; d += 5) {
      const a = d * DEG - hdg; if (Math.abs(wrapPi(a)) > 0.86) continue;
      const s = Math.sin(a), c = -Math.cos(a), l = d % 10 === 0 ? f * 0.03 : f * 0.015;
      g.beginPath(); g.moveTo(cx + s * R, cy + c * R); g.lineTo(cx + s * (R + l), cy + c * (R + l)); g.stroke();
      if (d % 30 === 0) g.fillText(String(d / 10), cx + s * (R + f * 0.06), cy + c * (R + f * 0.06));
    }
    g.fillStyle = AV.cyan; g.font = font(f * 0.035); g.fillText(String(sys.sw.ndRange / 2), cx - R / 2 * 0.7 - f * 0.03, cy - R / 2 * 0.7);
    // selected heading bug
    if (ap.lat !== 'LNAV') { const a = ap.hdg * DEG - hdg; if (Math.abs(wrapPi(a)) < 0.86) { g.fillStyle = AV.cyan; g.save(); g.translate(cx + Math.sin(a) * R, cy - Math.cos(a) * R); g.rotate(a); g.beginPath(); g.moveTo(-f * 0.018, -f * 0.03); g.lineTo(0, 0); g.lineTo(f * 0.018, -f * 0.03); g.closePath(); g.fill(); g.restore(); } }
    // track diamond
    { const a = trk - hdg; g.strokeStyle = AV.green; g.save(); g.translate(cx + Math.sin(a) * R, cy - Math.cos(a) * R); g.rotate(a); g.beginPath(); g.moveTo(0, -f * 0.02); g.lineTo(f * 0.012, 0); g.lineTo(0, f * 0.02); g.lineTo(-f * 0.012, 0); g.closePath(); g.stroke(); g.restore(); }
    // ILS course
    if (ap.ils) {
      const p = toXY(ap.ils.tlat, ap.ils.tlon), a = ap.ils.hdg - hdg, L = f * 1.5;
      g.strokeStyle = AV.magenta; g.setLineDash([f * 0.02, f * 0.012]); g.lineWidth = Math.max(1, f * 0.004);
      g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(p[0] - Math.sin(a) * L, p[1] + Math.cos(a) * L); g.stroke(); g.setLineDash([]);
    }
    // flight plan
    const fp = ap.fp;
    if (fp) {
      g.lineWidth = Math.max(1.5, f * 0.005);
      let prev = [cx, cy];
      fp.waypoints.forEach((w, i) => {
        if (i < fp.active) return;
        const p = toXY(w.lat, w.lon);
        g.strokeStyle = i === fp.active ? AV.green : AV.green; g.setLineDash(i === fp.active && ap.lat !== 'LNAV' ? [f * 0.015, f * 0.01] : []);
        g.beginPath(); g.moveTo(prev[0], prev[1]); g.lineTo(p[0], p[1]); g.stroke(); g.setLineDash([]);
        prev = p;
        g.strokeStyle = i === fp.active ? AV.white : AV.green; g.save(); g.translate(p[0], p[1]); g.rotate(Math.PI / 4); g.strokeRect(-f * 0.01, -f * 0.01, f * 0.02, f * 0.02); g.restore();
        g.fillStyle = i === fp.active ? AV.white : AV.green; g.font = font(f * 0.04, 600); g.textAlign = 'left'; g.fillText(w.ident, p[0] + f * 0.025, p[1] - f * 0.02);
      });
      const wp = fp.legTo;
      if (wp) { const d = distance(fm.lat, fm.lon, wp.lat, wp.lon) / NM; g.textAlign = 'right'; g.font = font(f * 0.05, 600); g.fillStyle = AV.white; g.fillText(wp.ident, W - f * 0.03, f * 0.05); g.fillStyle = AV.green; g.fillText(`${Math.round(wrap360(bearing(fm.lat, fm.lon, wp.lat, wp.lon) / DEG))}°`, W - f * 0.03, f * 0.1); g.fillStyle = AV.white; g.fillText(`${d.toFixed(d < 10 ? 1 : 0)} NM`, W - f * 0.03, f * 0.15); }
    }
    // traffic
    for (const t of sim.trafficList?.() || []) {
      const p = toXY(t.lat, t.lon); if (Math.hypot(p[0] - cx, p[1] - cy) > R) continue;
      const rel = Math.round((t.alt - fm.alt / FT) / 100);
      g.fillStyle = Math.abs(rel) < 10 && distance(fm.lat, fm.lon, t.lat, t.lon) < 3 * NM && !fm.onGround ? AV.amber : AV.white;
      g.beginPath(); g.moveTo(p[0], p[1] - f * 0.014); g.lineTo(p[0] + f * 0.01, p[1]); g.lineTo(p[0], p[1] + f * 0.014); g.lineTo(p[0] - f * 0.01, p[1]); g.closePath(); g.fill();
      g.font = font(f * 0.032); g.textAlign = 'center'; g.fillText((rel >= 0 ? '+' : '−') + String(Math.abs(rel)).padStart(2, '0'), p[0], p[1] + (rel >= 0 ? -f * 0.03 : f * 0.035));
    }
    g.restore();
    // aircraft symbol and lubber line
    g.strokeStyle = AV.yellow; g.lineWidth = Math.max(2, f * 0.007);
    g.beginPath(); g.moveTo(cx, cy - f * 0.04); g.lineTo(cx, cy + f * 0.05); g.moveTo(cx - f * 0.045, cy); g.lineTo(cx + f * 0.045, cy); g.moveTo(cx - f * 0.02, cy + f * 0.04); g.lineTo(cx + f * 0.02, cy + f * 0.04); g.stroke();
    g.beginPath(); g.moveTo(cx, cy - R - f * 0.01); g.lineTo(cx, cy - R - f * 0.05); g.stroke();
    // GS / TAS / wind
    g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.font = font(f * 0.045, 600);
    g.fillStyle = AV.white; g.fillText('GS', f * 0.03, f * 0.06); g.fillStyle = AV.green; g.fillText(String(Math.round(fm.gs / KT)), f * 0.1, f * 0.06);
    g.fillStyle = AV.white; g.fillText('TAS', f * 0.2, f * 0.06); g.fillStyle = AV.green; g.fillText(fm.tas / KT > 60 ? String(Math.round(fm.tas / KT)) : '---', f * 0.3, f * 0.06);
    const w = sim.env?.wind;
    if (w && fm.tas / KT > 60) { const ws = Math.hypot(w[0], w[1]) / KT, wd = wrap360(Math.atan2(-w[1], -w[0]) / DEG); g.fillStyle = AV.green; g.fillText(`${String(Math.round(wd) || 360).padStart(3, '0')}°/${Math.round(ws)}`, f * 0.03, f * 0.12); }
    if (ap.ils) { g.fillStyle = AV.magenta; g.textAlign = 'right'; g.font = font(f * 0.04, 600); g.fillText(`ILS ${ap.ils.apt} ${ap.ils.ident}`, W - f * 0.03, H - f * 0.03); }
  }

  draw_ewd(g, W, H) {
    const sim = this.sim, fm = sim.fm, sys = this.sys, f = Math.min(W, H);
    g.fillStyle = AV.bg; g.fillRect(0, 0, W, H);
    const gauge = (cx, cy, r, val, max, label, txt, amber, red) => {
      const a0 = Math.PI * 0.8, a1 = Math.PI * 2.05;
      g.lineWidth = Math.max(1.5, f * 0.006); g.strokeStyle = AV.white;
      g.beginPath(); g.arc(cx, cy, r, a0, a1); g.stroke();
      if (red) { g.strokeStyle = AV.red; g.beginPath(); g.arc(cx, cy, r, a0 + (a1 - a0) * red, a1); g.stroke(); }
      const a = a0 + (a1 - a0) * clamp(val / max, 0, 1);
      g.strokeStyle = amber ? AV.amber : AV.green; g.lineWidth = Math.max(2, f * 0.01);
      g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a) * r * 1.05, cy + Math.sin(a) * r * 1.05); g.stroke();
      g.fillStyle = amber ? AV.amber : AV.green; g.font = font(r * 0.55, 600); g.textAlign = 'right'; g.textBaseline = 'middle';
      g.fillText(txt, cx + r * 0.95, cy + r * 0.45);
    };
    const cols = [W * 0.27, W * 0.6];
    fm.engines.slice(0, 2).forEach((e, i) => {
      const x = cols[i], on = e.n2 > 1;
      gauge(x, H * 0.17, f * 0.11, e.n1, 110, 'N1', on ? e.n1.toFixed(1) : 'XX', !on, 101 / 110);
      gauge(x, H * 0.42, f * 0.085, e.egt, 1100, 'EGT', on ? String(Math.round(e.egt)) : 'XX', !on, 0.95);
      g.fillStyle = on ? AV.green : AV.amber; g.font = font(f * 0.055, 600); g.textAlign = 'center';
      g.fillText(on ? e.n2.toFixed(1) : 'XX', x, H * 0.58);
      g.fillText(on ? String(Math.round(e.ff * 3600 / 10) * 10) : 'XX', x, H * 0.66);
      if (e.phase === 'crank' || e.phase === 'lightoff' || e.phase === 'spoolup') { g.fillStyle = AV.white; g.font = font(f * 0.04, 600); g.fillText(e.phase === 'crank' ? 'START' : e.phase === 'lightoff' ? 'IGN' : 'AVAIL', x, H * 0.04 + f * 0.02); }
    });
    g.fillStyle = AV.white; g.font = font(f * 0.04); g.textAlign = 'center';
    g.fillText('N1 %', W * 0.435, H * 0.17); g.fillText('EGT °C', W * 0.435, H * 0.42); g.fillText('N2 %', W * 0.435, H * 0.58); g.fillText('FF KG/H', W * 0.435, H * 0.66);
    // flaps / slats indicator
    const fx = W * 0.82, fy = H * 0.12;
    g.fillStyle = AV.white; g.font = font(f * 0.04); g.fillText('S', fx - f * 0.06, fy); g.fillText('F', fx + f * 0.06, fy);
    const nf = sim.spec.flaps.length - 1, k = nf ? fm.flapPos / nf : 0;
    g.fillStyle = AV.green; g.beginPath(); g.arc(fx - f * 0.03 - k * f * 0.05, fy + f * 0.05 + k * f * 0.03, f * 0.012, 0, 7); g.fill(); g.beginPath(); g.arc(fx + f * 0.03 + k * f * 0.06, fy + f * 0.05 + k * f * 0.04, f * 0.012, 0, 7); g.fill();
    g.font = font(f * 0.05, 700); g.fillText(fm.flapsLever ? sim.spec.flaps[fm.flapsLever].l : '', fx, fy + f * 0.14);
    g.fillStyle = AV.white; g.font = font(f * 0.04); g.textAlign = 'left'; g.fillText('FOB', W * 0.72, H * 0.3); g.fillStyle = AV.green; g.font = font(f * 0.05, 600); g.fillText(`${Math.round(fm.fuel / 10) * 10} KG`, W * 0.79, H * 0.3);
    // memo / warnings
    g.strokeStyle = AV.white; g.lineWidth = 1; g.beginPath(); g.moveTo(f * 0.03, H * 0.72); g.lineTo(W - f * 0.03, H * 0.72); g.stroke();
    const col = { warning: AV.red, caution: AV.amber, memo: AV.green, 'memo-a': AV.amber };
    const list = [...sys.ecam].sort((a, b) => ['warning', 'caution', 'memo-a', 'memo'].indexOf(a.lvl) - ['warning', 'caution', 'memo-a', 'memo'].indexOf(b.lvl));
    g.font = font(f * 0.048, 600); g.textAlign = 'left';
    list.slice(0, 5).forEach((m, i) => { g.fillStyle = col[m.lvl]; g.fillText(m.t, f * 0.05, H * 0.78 + i * f * 0.055); });
  }

  draw_sd(g, W, H) {
    const sim = this.sim, fm = sim.fm, sys = this.sys, sw = sys.sw, f = Math.min(W, H);
    g.fillStyle = AV.bg; g.fillRect(0, 0, W, H);
    const T = (t, x, y, c = AV.white, sz = 0.045, al = 'left', w = 500) => { g.fillStyle = c; g.font = font(f * sz, w); g.textAlign = al; g.textBaseline = 'middle'; g.fillText(t, x, y); };
    const head = (t, x, y) => { T(t, x, y, AV.white, 0.05, 'left', 700); g.strokeStyle = AV.white; g.lineWidth = 1; g.beginPath(); g.moveTo(x, y + f * 0.03); g.lineTo(x + g.measureText(t).width, y + f * 0.03); g.stroke(); };
    // ELEC
    head('ELEC', f * 0.04, H * 0.06);
    T('BAT 1', f * 0.04, H * 0.14); T(sys.batV[0].toFixed(0) + ' V', f * 0.2, H * 0.14, sw.bat1 ? AV.green : AV.amber);
    T('BAT 2', f * 0.04, H * 0.2); T(sys.batV[1].toFixed(0) + ' V', f * 0.2, H * 0.2, sw.bat2 ? AV.green : AV.amber);
    const src = sys.engGen(0) || sys.engGen(1) ? 'GEN' : sys.apuGenOn ? 'APU GEN' : sys.extOn ? 'EXT PWR' : 'NONE';
    T('AC BUS', f * 0.04, H * 0.26); T(src, f * 0.2, H * 0.26, sys.ac ? AV.green : AV.amber);
    // HYD
    head('HYD', W * 0.52, H * 0.06);
    ['G', 'B', 'Y'].forEach((k, i) => {
      const x = W * 0.55 + i * W * 0.14, p = sys.hyd[k], ok = sys.hydOk(k);
      T({ G: 'GREEN', B: 'BLUE', Y: 'YELLOW' }[k], x, H * 0.14, ok ? AV.white : AV.amber, 0.036, 'center');
      T(String(Math.round(p / 50) * 50), x, H * 0.21, ok ? AV.green : AV.amber, 0.048, 'center', 600);
    });
    // APU / BLEED
    head('APU', f * 0.04, H * 0.38);
    T('N', f * 0.04, H * 0.46); T(sys.apu.n > 1 ? `${Math.round(sys.apu.n)} %` : 'XX', f * 0.2, H * 0.46, sys.apu.n > 1 ? AV.green : AV.amber);
    T('EGT', f * 0.04, H * 0.52); T(`${Math.round(sys.apu.egt)} °C`, f * 0.2, H * 0.52, AV.green);
    T(sys.apu.avail ? 'AVAIL' : sys.apu.starting ? 'STARTING' : sys.apu.flap > 0.5 ? 'FLAP OPEN' : '', f * 0.04, H * 0.58, AV.green, 0.045, 'left', 700);
    head('BLEED', W * 0.52, H * 0.38);
    T('DUCT', W * 0.55, H * 0.46); T(`${Math.round(sys.ductPsi)} PSI`, W * 0.72, H * 0.46, sys.ductPsi > 20 ? AV.green : AV.amber);
    T('PACKS', W * 0.55, H * 0.52); T(sw.pack1 && sw.pack2 ? (sys.bleedOk ? 'ON' : 'NO AIR') : 'OFF', W * 0.72, H * 0.52, sys.bleedOk && sw.pack1 && sw.pack2 ? AV.green : AV.amber);
    // FUEL
    head('FUEL', f * 0.04, H * 0.7);
    const p = sys.fuelPumps;
    [['L', p.L], ['CTR', p.C], ['R', p.R]].forEach(([n, on], i) => { T(n, f * 0.04 + i * W * 0.22, H * 0.78); T(on ? 'PUMPS ON' : 'PUMPS OFF', f * 0.04 + i * W * 0.22, H * 0.84, on ? AV.green : AV.amber, 0.04); });
    // status strip
    g.strokeStyle = AV.white; g.beginPath(); g.moveTo(0, H * 0.91); g.lineTo(W, H * 0.91); g.stroke();
    const atm = fm.atm; const sat = atm ? atm.T - 273.15 : 15;
    T(`SAT ${sat >= 0 ? '+' : ''}${Math.round(sat)} °C`, f * 0.04, H * 0.955, AV.green, 0.04);
    T(`GW ${Math.round(fm.mass / 100) * 100} KG`, W - f * 0.04, H * 0.955, AV.green, 0.04, 'right');
    const d = new Date(); T(`${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} Z`, W / 2, H * 0.955, AV.green, 0.04, 'center');
    if (!sys.aligned && [sw.ir1, sw.ir2, sw.ir3].some(m => m !== 'OFF')) T(`IRS ALIGN ${Math.round(Math.max(...sys.ir) * 100)} %`, W * 0.52, H * 0.62, AV.amber, 0.045);
  }
}
