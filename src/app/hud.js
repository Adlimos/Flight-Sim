// In-flight overlay: PFD, engine and configuration strip, autopilot panel, messages,
// landing report and crash screen.
import { drawPFD, AV } from './pfd.js';
import { DEG, FT, KT, NM, clamp, wrap360 } from '../sim/math.js';

const h = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; };

export class HUD {
  constructor(root, sim, actions) {
    this.root = root; this.sim = sim; this.actions = actions;
    root.innerHTML = '';
    this.el = h('div', 'hud');
    root.appendChild(this.el);
    // PFD
    this.pfdWrap = h('div', 'hud-pfd');
    this.pfd = h('canvas'); this.pfdWrap.appendChild(this.pfd);
    this.el.appendChild(this.pfdWrap);
    // systems strip
    this.strip = h('div', 'hud-strip');
    this.el.appendChild(this.strip);
    // autopilot panel
    this.apEl = h('div', 'hud-ap');
    this.el.appendChild(this.apEl);
    this.buildAP();
    // top bar
    this.top = h('div', 'hud-top');
    this.el.appendChild(this.top);
    // dock: always on screen, even with the HUD hidden, so the radio, map and views are easy to find
    this.dock = h('nav', 'hud-dock');
    this.dock.setAttribute('aria-label', 'Flight tools');
    const tools = [['atc', 'Radio', 'T', 'ATC radio'], ['map', 'Map', 'M', 'Map and flight plan'], ['camera', 'View', 'C', 'Next camera view'],
      ['panel', 'Panels', 'Tab', 'Cockpit panels'], ['hud', 'HUD', 'H', 'Show or hide the HUD'], ['help', 'Keys', 'K', 'Key help'], ['menu', 'Menu', 'Esc', 'Main menu']];
    this.dock.innerHTML = tools.filter(([a]) => a !== 'panel' || sim.advanced).map(([a, label, key, title]) => `<button data-act="${a}" title="${title} (${key})">${label}<kbd>${key}</kbd></button>`).join('');
    this.dock.addEventListener('click', e => { const b = e.target.closest('button'); if (b) { this.actions(b.dataset.act); b.blur(); } });
    root.appendChild(this.dock);
    // messages
    this.msgs = h('div', 'hud-msgs'); root.appendChild(this.msgs);
    this.center = h('div', 'hud-center'); root.appendChild(this.center);
    this.corner = h('div', 'hud-corner'); root.appendChild(this.corner); // the landing report, out of the way of the view
    // pushback: shown while stopped on the ground, and while the tug is connected
    this.push = h('div', 'hud-push'); root.appendChild(this.push);
    this.push.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.tail === 'stop') sim.stopPushback(); else sim.pushback({ tail: b.dataset.tail });
    });
    this.pushState = '';
    this.visible = true;
    this.lastStrip = 0;
  }
  setVisible(v) { this.visible = v; this.el.style.display = v ? '' : 'none'; }
  setActive(act, on) { this.dock.querySelector(`[data-act=${act}]`)?.classList.toggle('on', !!on); }
  message(t, tone = '', ms = 3500) {
    const m = h('div', 'msg ' + tone, t);
    this.msgs.appendChild(m);
    while (this.msgs.children.length > 4) this.msgs.firstChild.remove();
    setTimeout(() => { m.classList.add('out'); setTimeout(() => m.remove(), 400); }, ms);
  }
  buildAP() {
    const sim = this.sim, ap = sim.ap;
    // hand-flown aircraft: no autopilot panel at all
    // hand-flown aircraft have no autopilot; in advanced mode the A320's own FCU is the autopilot panel
    if (!ap.hasAP || sim.advanced) { this.apEl.innerHTML = ''; this.apEl.style.display = 'none'; return; }
    const knob = (id, label, step, big) => `<div class="ap-knob" data-k="${id}"><span class="ap-label">${label}</span><button data-d="-${big}" aria-label="${label} down big">«</button><button data-d="-${step}" aria-label="${label} down">‹</button><output></output><button data-d="${step}" aria-label="${label} up">›</button><button data-d="${big}" aria-label="${label} up big">»</button></div>`;
    this.apEl.innerHTML = `
      <div class="ap-row">${knob('spd', 'Speed', 1, 10)}${knob('hdg', 'Heading', 1, 10)}</div>
      <div class="ap-row">${knob('alt', 'Altitude', 100, 1000)}${knob('vs', 'Vertical speed', 100, 500)}</div>
      <div class="ap-btns">
        <button data-a="ap" title="Autopilot (Z)">AP</button><button data-a="athr" title="Autothrottle (X)">A/THR</button>
        <button data-m="HDG" title="Fly the selected heading">HDG</button><button data-m="LNAV" title="Follow the flight plan (Shift+N)">NAV</button>
        <button data-m="FLCH" title="Climb or descend at the selected speed">LVL CHG</button><button data-m="VS" title="Hold the selected vertical speed">V/S</button>
        <button data-m="ALT" title="Hold altitude">ALT</button><button data-m="VNAV" title="Managed climb and descent (Shift+V)">VNAV</button>
        <button data-a="appr" title="Arm localizer and glideslope (Shift+A)">APPR</button><button data-m="SPDM" title="Managed speed">SPD MGD</button>
      </div>`;
    this.apEl.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      const k = b.closest('.ap-knob');
      if (k) {
        const d = +b.dataset.d, key = k.dataset.k;
        if (key === 'spd') { ap.spd = clamp(ap.spd + d, 60, 600); ap.spdManaged = false; }
        if (key === 'hdg') ap.hdg = wrap360(ap.hdg + d);
        if (key === 'alt') ap.alt = clamp(Math.round((ap.alt + d) / 100) * 100, 0, 60000);
        if (key === 'vs') { ap.vs = clamp(ap.vs + d, -6000, 6000); if (ap.vert !== 'VS') ap.setVert('VS'), ap.vs = clamp(ap.vs, -6000, 6000); }
        return;
      }
      if (b.dataset.a) this.actions(b.dataset.a);
      const m = b.dataset.m;
      if (m === 'HDG') ap.setLat('HDG');
      else if (m === 'LNAV') this.actions('lnav');
      else if (m === 'VNAV') this.actions('vnav');
      else if (m === 'SPDM') ap.spdManaged = !ap.spdManaged;
      else if (m === 'VS') { ap.setVert('VS'); }
      else if (m) ap.setVert(m);
      for (const m of ap.messages.splice(0)) this.message(m);
    });
    this.apEl.addEventListener('wheel', e => {
      const k = e.target.closest('.ap-knob'); if (!k) return;
      e.preventDefault();
      const btn = k.querySelectorAll('button')[e.deltaY < 0 ? 3 : 1];
      btn.click();
    }, { passive: false });
  }
  updatePush() {
    const sim = this.sim, fm = sim.fm, T = sim.tug;
    const show = fm.onGround && (T || (fm.gs < 0.5 && !fm.engines.some(e => e.throttle > 0.3)));
    const state = !show ? '' : T ? `tug:${T.tail}:${T.stopping}:${T.waiting}:${T.connect > 0}:${Math.round(T.s)}` : 'idle';
    if (state === this.pushState) return;
    this.pushState = state;
    this.push.style.display = show ? '' : 'none';
    if (!show) return;
    if (T) {
      const what = T.tail === 'manual' ? 'Q / E swing the tail' : T.tail === 'straight' ? 'Straight back' : `Tail ${T.tail}`;
      const left = isFinite(T.total) ? ` · ${Math.max(0, Math.round(T.total - T.s))} m to go` : ` · ${Math.round(T.s)} m`;
      this.push.innerHTML = `<span class="push-label">${T.connect > 0 ? 'Tug connecting' : T.waiting ? 'Tug waiting: release the parking brake (P)' : T.stopping ? 'Tug stopping' : 'Pushing back'}</span><span class="push-sub">${what}${left}</span><button data-tail="stop">Stop</button>`;
    } else {
      this.push.innerHTML = `<span class="push-label">Pushback</span><button data-tail="auto" title="Follow the stand's published pushback route (straight back where there is none)">Auto</button><button data-tail="left" title="Push back and swing the tail left (nose ends pointing right)">Tail left</button><button data-tail="straight">Straight</button><button data-tail="right" title="Push back and swing the tail right (nose ends pointing left)">Tail right</button><button data-tail="manual" title="Push back and steer the tail yourself with Q / E. U stops.">Steer (U)</button>`;
    }
  }
  update(dt) {
    this.updatePush();
    if (!this.visible) return;
    const sim = this.sim, fm = sim.fm, ap = sim.ap, s = sim.spec;
    // PFD canvas
    const r = this.pfdWrap.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    if (this.pfd.width !== Math.round(r.width * dpr)) { this.pfd.width = Math.round(r.width * dpr); this.pfd.height = Math.round(r.height * dpr); }
    const g = this.pfd.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawPFD(g, r.width, r.height, sim);
    // strip (10 Hz)
    this.lastStrip += dt;
    if (this.lastStrip < 0.1) return;
    this.lastStrip = 0;
    const eng = fm.engines.map((e, i) => {
      const val = e.isJet ? e.n1 : e.type === 'turboprop' ? e.pfrac * 100 : e.rpm;
      const pct = e.isJet ? e.n1 / 100 : e.type === 'turboprop' ? e.pfrac : e.rpm / 2700;
      const label = e.isJet ? 'N1' : e.type === 'turboprop' ? 'TQ' : 'RPM';
      const st = e.phase !== 'running' && e.phase !== 'off' ? e.phase : '';
      return `<div class="eng ${e.running ? '' : 'off'}"><div class="eng-bar"><i style="height:${clamp(pct, 0, 1) * 100}%"></i><b style="bottom:${e.throttle * 100}%"></b></div><span>${label} ${e.isJet ? val.toFixed(1) : Math.round(val)}${e.abOn ? ' AB' : ''}${e.revPos > 0.1 ? ' REV' : ''}</span>${st ? `<em>${st}</em>` : ''}</div>`;
    }).join('');
    const nf = s.flaps.length - 1;
    const gear = !s.gear.retract ? '<span class="g fixed">Fixed gear</span>' : fm.gearPos > 0.99 ? '<span class="g down">Gear down</span>' : fm.gearPos < 0.01 ? '<span class="g up">Gear up</span>' : '<span class="g moving">Gear in transit</span>';
    const fuelPct = fm.fuel / s.mass.fuelMax * 100;
    const endur = fm.fuelFlow > 0 ? fm.fuel / fm.fuelFlow / 60 : 0;
    const w = sim.env?.wind || [0, 0, 0];
    const wSpd = Math.hypot(w[0], w[1]) / KT, wFrom = wrap360(Math.atan2(-w[1], -w[0]) / DEG);
    const relWind = (wFrom - fm.heading / DEG) * DEG;
    this.strip.innerHTML = `
      <div class="engs">${eng}<div class="thr-num">${ap.athr ? 'A/THR' : 'Throttle'} ${Math.round(fm.engines[0].throttle * 100)}%</div></div>
      <div class="cfg">
        <div class="flaps"><span>Flaps</span><div class="flap-track">${s.flaps.map((f, i) => `<i class="${i === fm.flapsLever ? 'on' : ''}">${f.l}</i>`).join('')}</div></div>
        ${gear}
        <span class="${fm.spoilerPos > 0.05 ? 'warn' : fm.spoilerArmed ? 'armed' : 'dim'}">${fm.spoilerPos > 0.05 ? 'Spoilers ' + Math.round(fm.spoilerPos * 100) + '%' : fm.spoilerArmed ? 'Spoilers armed' : 'Spoilers in'}</span>
        <span class="${fm.parkingBrake ? 'warn' : fm.brakeL > 0.05 ? 'armed' : 'dim'}">${fm.parkingBrake ? 'Parking brake' : fm.brakeL > 0.05 ? 'Braking' : 'Brakes off'}${fm.autobrake ? ' · AB ' + ['', 'LO', 'MED', 'MAX'][fm.autobrake] : ''}</span>
        <span class="dim">Trim ${(fm.trim * 100).toFixed(0)}</span>
      </div>
      <div class="nav">
        <div><b>${Math.round(fm.gs / KT)}</b> kt GS</div>
        <div><b>${Math.round(fm.tas / KT)}</b> kt TAS</div>
        <div class="wind"><svg viewBox="-10 -10 20 20" style="transform:rotate(${relWind + Math.PI}rad)"><path d="M0 -8 L0 8 M-4 3 L0 8 L4 3"/></svg><b>${String(Math.round(wFrom)).padStart(3, '0')}°/${Math.round(wSpd)}</b></div>
        <div>Fuel <b>${Math.round(fm.fuel).toLocaleString()}</b> kg · ${fuelPct.toFixed(0)}%${endur ? ` · ${Math.floor(endur / 60)}h${String(Math.round(endur % 60)).padStart(2, '0')}` : ''}</div>
        ${ap.fp ? `<div class="fp">To <b>${ap.fp.legTo ? ap.fp.legTo.ident : '—'}</b> ${ap.fp.legTo ? (sim.distTo(ap.fp.legTo) / NM).toFixed(1) + ' nm' : ''} · ${ap.fp.dest ? ap.fp.dest.ident + ' ' + Math.round(ap.fp.distToGo(fm.lat, fm.lon) / NM) + ' nm' : ''}</div>` : ''}
      </div>`;
    // AP readouts
    if (ap.hasAP) {
      const outs = this.apEl.querySelectorAll('output');
      if (outs.length) {
        outs[0].textContent = ap.spdManaged ? '---' : Math.round(ap.spd); outs[0].className = ap.spdManaged ? 'mgd' : '';
        outs[1].textContent = String(Math.round(ap.hdg) % 360).padStart(3, '0'); outs[1].className = ap.lat === 'LNAV' ? 'mgd' : '';
        outs[2].textContent = Math.round(ap.alt); outs[3].textContent = ap.vert === 'VS' ? (ap.vs > 0 ? '+' : '') + ap.vs : '-----';
        for (const b of this.apEl.querySelectorAll('.ap-btns button')) {
          const a = b.dataset.a, m = b.dataset.m;
          const on = a === 'ap' ? ap.engaged : a === 'athr' ? ap.athr : a === 'appr' ? (ap.armed.loc || ap.lat === 'LOC') : m === 'SPDM' ? ap.spdManaged : m === 'HDG' || m === 'LNAV' ? ap.lat === m : ap.vert === m;
          b.classList.toggle('on', !!on);
        }
      }
    }
    // top bar
    const paused = sim.paused ? '<span class="paused">Paused</span>' : '';
    this.top.innerHTML = `${paused}${sim.rate > 1 ? `<span class="rate">×${sim.rate}</span>` : ''}<span class="ac">${s.name}</span><span>${sim.mode === 'advanced' && s.advanced ? 'Advanced' : 'Simple'}</span>${fm.stallWarn ? '<span class="stall">Stall</span>' : ''}${sim.overspeed ? '<span class="stall">Overspeed</span>' : ''}`;
  }
  showLanding(r) {
    const off = r.offCl !== undefined ? `<div><span>Centreline</span><b>${Math.abs(r.offCl).toFixed(1)} m ${r.offCl > 0 ? 'right' : 'left'}</b></div><div><span>From threshold</span><b>${Math.round(r.fromThr)} m${r.inTdz ? '' : ' (outside touchdown zone)'}</b></div>` : '';
    const el = h('div', 'landing ' + r.tone, `<h3>${r.grade}</h3><div class="lgrid"><div><span>Rate</span><b>${Math.round(r.fpm)} fpm</b></div><div><span>Load</span><b>${r.g.toFixed(2)} g</b></div><div><span>Pitch</span><b>${r.pitch.toFixed(1)}°</b></div><div><span>Speed</span><b>${Math.round(r.ias)} kt</b></div>${off}</div>${r.runway ? `<p>Runway ${r.runway}</p>` : ''}`);
    this.corner.innerHTML = ''; this.corner.appendChild(el);
    setTimeout(() => el.classList.add('out'), 9000);
    setTimeout(() => el.remove(), 9600);
  }
  showCrash(reason, onReset, onMenu) {
    this.center.innerHTML = '';
    const el = h('div', 'crash', `<h3>${reason}</h3><p>The flight ended. Try again from where you started, or pick a new flight.</p><div class="row"><button class="primary">Restart flight</button><button>Main menu</button></div>`);
    const [b1, b2] = el.querySelectorAll('button');
    b1.onclick = () => { this.center.innerHTML = ''; onReset(); };
    b2.onclick = () => { this.center.innerHTML = ''; onMenu(); };
    this.center.appendChild(el);
  }
}
