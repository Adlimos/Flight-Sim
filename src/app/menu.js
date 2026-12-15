// Main menu. The flight is set up as a stack of flight strips (aircraft, departure,
// destination, weather, mode); the selected strip opens its detail pane on the right.
import { AIRCRAFT, byId } from '../sim/aircraft.js';
import { PRESETS, COVER } from './weather.js';
import { IMAGERY, TERRAIN } from '../world/globe.js';
import { BINDINGS } from './input.js';
import { DEG, FT, NM, distance } from '../sim/math.js';
const STAND_KIND = { B: 'light aircraft', C: 'narrow-body', E: 'wide-body', F: 'A380 size' };
const standSize = s => s.maxSpan <= 30 ? 'small' : s.maxSpan < 52 ? 'narrow-body' : s.maxSpan <= 66 ? 'wide-body' : 'A380 size';
import { suggestCruise } from './route.js';
import { WorldMap } from './worldMap.js';
import { StandMap } from './standMap.js';
import { liveriesFor } from '../models/liveries.js';
import { customModelInfo, importCustomModel, removeCustomModel, shippedModelInfo, useShippedModel } from '../models/customModels.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtWind = w => w.windKt < 1 ? 'Calm' : `${String(Math.round(w.windDir)).padStart(3, '0')}° at ${w.windKt} kt${w.gustKt ? `, gusts ${w.windKt + w.gustKt}` : ''}`;

export class Menu {
  constructor(root, { db, settings, layoutOf, prepareLayout, onChange, onFly, onSave, onMapSettings, onHome }) {
    Object.assign(this, { root, db, S: settings, layoutOf, prepareLayout, onChange, onFly, onSave, onMapSettings, onHome });
    this.tab = 'aircraft';
    this.el = document.createElement('div');
    this.el.className = 'menu';
    root.appendChild(this.el);
    this.render();
  }
  show(inFlight = false) { this.inFlight = inFlight; this.el.style.display = ''; this.render(); }
  hide() { this.world?.close(); this.closeStandMap(); this.el.style.display = 'none'; }
  closeStandMap() { const m = this.standMap; this.standMap = null; if (m) { m.onClose = null; m.close(); } }
  get visible() { return this.el.style.display !== 'none'; }
  changed(what) { this.onSave(); this.onChange?.(what); this.renderStrips(); }

  render() {
    this.world?.close();
    const resume = this.inFlight ? '<button class="resume" data-act="resume">Resume flight</button>' : '';
    this.el.innerHTML = `
      <button class="brand home" data-act="home" title="Back to the title screen"><div class="mark" aria-hidden="true"><svg viewBox="0 0 40 40"><path d="M4 30 L36 10" /><circle cx="36" cy="10" r="3"/><circle cx="4" cy="30" r="3"/></svg></div><div><span class="bt">Waypoint</span><p>${this.inFlight ? 'Back to your flight' : 'Back to the title screen'}</p></div></button>
      <nav class="strips" aria-label="Flight setup"></nav>
      <section class="pane" aria-live="polite"></section>
      <footer class="fly">${resume}<button class="go" data-act="fly">${this.inFlight ? 'Start new flight' : 'Fly'}</button></footer>`;
    this.el.querySelector('.brand').onclick = () => this.onHome?.();
    this.el.querySelector('.fly').addEventListener('click', e => {
      const a = e.target.closest('button')?.dataset.act;
      if (a === 'fly') this.onFly(); else if (a === 'resume') this.onFly('resume');
    });
    this.renderStrips();
    this.renderPane();
  }
  renderStrips() {
    const S = this.S, f = S.flight, ac = byId(f.aircraft), apt = this.db.get(f.airport);
    const spawn = { stand: 'At the gate', runway: 'On the runway', approach: `${f.approachNm} nm final`, air: `In the air, ${f.airAltFt.toLocaleString()} ft` }[f.spawn];
    const dest = f.dest && this.db.get(f.dest);
    const dist = dest && apt ? distance(apt.lat, apt.lon, dest.lat, dest.lon) / NM : 0;
    const w = S.weather;
    const adv = f.mode === 'advanced' && ac.advanced;
    const strip = (id, kind, label, main, sub, side = '') => `<button class="strip ${kind} ${this.tab === id ? 'sel' : ''}" data-tab="${id}" aria-pressed="${this.tab === id}"><span class="s-label">${label}</span><span class="s-main">${main}</span><span class="s-sub">${sub}</span>${side ? `<span class="s-side">${side}</span>` : ''}</button>`;
    this.el.querySelector('.strips').innerHTML =
      strip('aircraft', 'k-ac', 'Aircraft', esc(ac.name), esc(this.livery(ac)?.name || ac.category), ac.short) +
      strip('departure', 'k-dep', 'Departure', apt ? esc(apt.ident) + ' ' + esc(apt.name) : 'Choose an airport', spawn + (f.spawn === 'stand' || f.spawn === 'runway' ? '' : ''), apt?.iata || '') +
      strip('destination', 'k-arr', 'Destination', dest ? esc(dest.ident) + ' ' + esc(dest.name) : 'No flight plan', dest ? `${Math.round(dist)} nm · cruise ${(f.cruiseAlt || suggestCruise(ac, dist)).toLocaleString()} ft` : 'Optional: plan a route for LNAV and ATC', dest?.iata || '') +
      strip('weather', 'k-wx', 'Weather and time', esc(w.name || 'Custom'), `${fmtWind(w)} · vis ${w.visKm >= 10 ? '10+' : w.visKm} km · ${this.timeLabel()}`) +
      strip('mode', 'k-mode', 'Mode', adv ? 'Advanced' : 'Simple', adv ? (f.coldDark ? 'Cold and dark cockpit' : 'Systems running') : ac.advanced ? 'Keyboard flying, engines running' : 'Advanced cockpit is A320 only') +
      strip('settings', 'k-set', 'Settings', 'Map, controls, models', `${IMAGERY[S.map.imagery]?.name || ''}`);
    this.el.querySelectorAll('.strip').forEach(b => b.onclick = () => {
      this.tab = b.dataset.tab;
      // the world map stays open between departure and destination, and follows the tab
      if (this.world) { if (this.tab === 'departure' || this.tab === 'destination') this.world.setField(this.tab === 'departure' ? 'airport' : 'dest'); else this.world.close(); }
      if (this.tab !== 'departure') this.closeStandMap();
      this.renderStrips(); this.renderPane();
    });
  }
  timeLabel() { const t = this.S.time; return `${String(Math.floor(t.hour)).padStart(2, '0')}:${String(Math.round((t.hour % 1) * 60)).padStart(2, '0')} local`; }

  renderPane() {
    const p = this.el.querySelector('.pane');
    p.innerHTML = '';
    p.scrollTop = 0;
    ({ aircraft: () => this.paneAircraft(p), departure: () => this.paneAirport(p, 'airport'), destination: () => this.paneAirport(p, 'dest'), weather: () => this.paneWeather(p), mode: () => this.paneMode(p), settings: () => this.paneSettings(p) })[this.tab]();
  }

  // ------------------------------------------------------------------ aircraft
  paneAircraft(p) {
    const f = this.S.flight;
    const cats = [...new Set(AIRCRAFT.map(a => a.category))];
    p.innerHTML = `<h2>Choose an aircraft</h2><div class="ac-grid">${AIRCRAFT.map(a => {
      const sp = a.speeds;
      return `<button class="ac-card ${a.id === f.aircraft ? 'sel' : ''}" data-id="${a.id}">
        <svg class="ac-sil" viewBox="-1 -1 2 2" aria-hidden="true">${silhouette(a)}</svg>
        <span class="ac-name">${esc(a.name)}</span>
        <span class="ac-cat">${esc(a.category)}${a.advanced ? ' · full cockpit' : ''}${customModelInfo(a.id) ? (customModelInfo(a.id).fg ? ' · FlightGear model' : ' · custom model') : ''}</span>
        <span class="ac-stats"><span><b>${sp.cruise}</b> kt</span><span><b>${(sp.ceiling / 1000).toFixed(0)}k</b> ft</span><span><b>${a.engines.count || a.engines.pos.length}</b> ${a.engines.type === 'jet' ? 'jet' : a.engines.type === 'turboprop' ? 'turboprop' : 'piston'}</span><span>${a.autopilot ? 'Autopilot' : 'No autopilot'}</span></span>
      </button>`;
    }).join('')}</div><div class="livery-pick"></div><p class="note">${esc(byId(f.aircraft).desc || '')}</p>`;
    p.querySelectorAll('.ac-card').forEach(b => b.onclick = () => { f.aircraft = b.dataset.id; f.stand = 0; this.changed('aircraft'); this.paneAircraftSel(p); });
    this.liveryPick(p);
  }
  paneAircraftSel(p) { p.querySelectorAll('.ac-card').forEach(b => b.classList.toggle('sel', b.dataset.id === this.S.flight.aircraft)); p.querySelector('.note').textContent = byId(this.S.flight.aircraft).desc || ''; this.liveryPick(p); }
  // the liveries of the chosen aircraft's model (only the shipped FlightGear models have them)
  liveries(ac) { return customModelInfo(ac.id)?.shipped ? liveriesFor(ac.id) : []; }
  livery(ac) { const l = this.liveries(ac); return l.find(x => x.id === this.S.flight.liveries?.[ac.id]) || l[0] || null; }
  liveryPick(p) {
    const box = p.querySelector('.livery-pick'), ac = byId(this.S.flight.aircraft), list = this.liveries(ac);
    if (list.length < 2) { box.innerHTML = ''; box.hidden = true; return; }
    const cur = this.livery(ac);
    box.hidden = false;
    box.innerHTML = `<h3>Livery <small>${list.length} for the ${esc(ac.name)}</small></h3><div class="chips" role="radiogroup" aria-label="Livery">${list.map(l => `<button role="radio" data-id="${esc(l.id)}" aria-checked="${l === cur}" class="${l === cur ? 'sel' : ''}">${esc(l.name)}</button>`).join('')}</div>`;
    box.querySelectorAll('button').forEach(b => b.onclick = () => {
      (this.S.flight.liveries ||= {})[ac.id] = b.dataset.id;
      this.changed('livery'); this.liveryPick(p);
    });
  }

  // ------------------------------------------------------------------ airports
  paneAirport(p, field) {
    const f = this.S.flight, isDest = field === 'dest';
    p.innerHTML = `<h2>${isDest ? 'Where to?' : 'Where are you flying from?'}</h2>
      <label class="search"><span class="sr">Search airports</span><input type="search" placeholder="Search by ICAO, IATA, name or city" value=""></label>
      <div class="apt-actions"><button class="link wm-open" aria-pressed="${!!this.world}">${this.world ? 'Hide the world map' : 'Choose on the world map'}</button>${isDest ? '<button class="link clear-dest">Fly without a flight plan</button>' : ''}</div>
      <ul class="apt-list" role="listbox"></ul><div class="apt-detail"></div>`;
    const input = p.querySelector('input'), list = p.querySelector('.apt-list');
    const show = () => {
      const res = this.db.search(input.value, 30);
      const sel = f[field];
      list.innerHTML = res.map(a => `<li><button data-id="${a.ident}" class="${a.ident === sel ? 'sel' : ''}"><b>${esc(a.ident)}</b>${a.iata ? `<i>${esc(a.iata)}</i>` : ''}<span>${esc(a.name)}</span><small>${esc(a.city)}${a.city ? ', ' : ''}${esc(a.country)}</small></button></li>`).join('') || '<li class="empty">No airports match. Try a city name or a four-letter code.</li>';
      list.querySelectorAll('button').forEach(b => b.onclick = () => {
        f[field] = b.dataset.id;
        if (!isDest) { f.stand = 0; f.runway = ''; } else f.cruiseAlt = 0;
        this.changed(field);
        if (isDest) { this.routeMapOff = false; if (this.world) this.world.fit(); else this.openWorld(field); }
        list.querySelectorAll('button').forEach(x => x.classList.toggle('sel', x === b));
        this.airportDetail(p.querySelector('.apt-detail'), field);
      });
    };
    input.oninput = show; show();
    p.querySelector('.wm-open').onclick = () => {
      if (this.world) { if (isDest) this.routeMapOff = true; this.world.close(); return; }
      this.routeMapOff = false;
      this.openWorld(field);
    };
    if (isDest) p.querySelector('.clear-dest').onclick = () => { f.dest = ''; this.changed('dest'); this.world?.close(); this.renderPane(); };
    // with a destination chosen, the route shows on the world map
    if (isDest && f.dest && !this.world && !this.routeMapOff) this.openWorld(field);
    this.airportDetail(p.querySelector('.apt-detail'), field);
    setTimeout(() => input.focus(), 0);
  }
  openWorld(field) {
      this.closeStandMap();
      this.world = new WorldMap(this.el, {
        db: this.db, S: this.S, field,
        onPick: id => {
          const fl = this.world.field;
          this.S.flight[fl] = id;
          if (fl === 'airport') { this.S.flight.stand = 0; this.S.flight.runway = ''; } else this.S.flight.cruiseAlt = 0;
          this.changed(fl);
          if (fl === 'dest') this.world.fit();
          if (this.tab === 'departure' || this.tab === 'destination') this.renderPane();
        },
        onClose: () => { this.world = null; const b = this.el.querySelector('.wm-open'); if (b) { b.textContent = 'Choose on the world map'; b.setAttribute('aria-pressed', 'false'); } const d = this.el.querySelector('.apt-detail'); if (d && this.tab === 'departure') this.airportDetail(d, 'airport'); },
      });
      const b = this.el.querySelector('.wm-open'); if (b) { b.textContent = 'Hide the world map'; b.setAttribute('aria-pressed', 'true'); }
  }
  // the stands as a list you can filter; hovering one shows it on the stand map, which opens with it
  standList(opts, L, apt) {
    const f = this.S.flight, ac = byId(f.aircraft);
    if (!L.stands.length) { opts.innerHTML = '<p>This airport has no parking stands. You will start at the runway hold.</p>'; this.closeStandMap(); return; }
    const many = L.stands.length > 10;
    opts.innerHTML = `<div class="stand-head"><span>${L.gn ? `${L.stands.length} real stands` : `${L.stands.length} stands (generated layout)`}</span>${many ? '<input type="search" class="stand-filter" placeholder="Find a stand or airline" aria-label="Find a stand">' : ''}<button class="link sm-toggle"></button></div><ul class="stand-list" role="listbox" aria-label="Parking stands"></ul>`;
    const list = opts.querySelector('.stand-list'), filt = opts.querySelector('.stand-filter'), tog = opts.querySelector('.sm-toggle');
    const fits = s => ac.b <= (s.maxSpan ?? 36) + 0.01;
    const draw = () => {
      const q = (filt?.value || '').trim().toUpperCase();
      const rows = L.stands.map((s, i) => [s, i]).filter(([s]) => !q || s.name.toUpperCase().includes(q) || (s.airlines || []).some(a => a.includes(q)) || (s.kind || '').toUpperCase().includes(q));
      list.innerHTML = rows.map(([s, i]) => `<li><button data-i="${i}" role="option" aria-selected="${i === +f.stand}" class="${i === +f.stand ? 'sel' : ''} ${fits(s) ? '' : 'small'}"><b>${esc(s.name)}</b><span>${esc(s.kind ? s.kind[0].toUpperCase() + s.kind.slice(1) : 'Stand')} · ${standSize(s)}${s.airlines?.length ? ' · ' + esc(s.airlines.slice(0, 4).join(' ')) : ''}</span><small>${fits(s) ? '' : 'Too small'}</small></button></li>`).join('') || '<li class="empty">No stands match.</li>';
      list.querySelectorAll('button').forEach(b => {
        b.onclick = () => pick(+b.dataset.i, false);
        b.onmouseenter = b.onfocus = () => this.standMap?.highlight(+b.dataset.i);
      });
    };
    const pick = (i, fromMap) => {
      f.stand = i; this.changed('stand');
      list.querySelectorAll('button').forEach(x => { const on = +x.dataset.i === i; x.classList.toggle('sel', on); x.setAttribute('aria-selected', on); });
      if (fromMap) list.querySelector(`[data-i="${i}"]`)?.scrollIntoView({ block: 'nearest' });
    };
    list.onmouseleave = () => this.standMap?.highlight(null);
    if (filt) filt.oninput = draw;
    const label = () => { tog.textContent = this.standMap ? 'Hide the map' : 'Show on the map'; };
    // the two maps share the space: asking for the stand map puts the world map away (closing it
    // redraws this list, which may already open the stand map)
    tog.onclick = () => {
      if (this.standMap) { this.standMapOff = true; this.closeStandMap(); }
      else { this.standMapOff = false; this.world?.close(); if (!this.standMap) open(); }
      label();
    };
    const open = () => {
      this.closeStandMap();
      if (this.world) return;
      this.standMap = new StandMap(this.el, { L, spec: ac, selected: () => +f.stand, onPick: i => pick(i, true), onClose: () => { this.standMap = null; this.standMapOff = true; label(); } });
    };
    draw();
    if (!this.standMapOff && (!this.standMap || this.standMap.L !== L)) open();
    else if (this.standMap) this.standMap.setSpec(ac);
    label();
    list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  }
  airportDetail(el, field) {
    const f = this.S.flight, apt = this.db.get(f[field]);
    if (!apt) { el.innerHTML = ''; return; }
    const ends = this.db.runwayEnds(apt);
    const rwList = ends.map(r => `<option value="${r.ident}" ${r.ident === f.runway ? 'selected' : ''}>${r.ident} · ${Math.round(r.len / FT).toLocaleString()} ft${r.surface > 1 ? ' (unpaved)' : ''}</option>`).join('');
    if (field === 'dest') {
      const ac = byId(f.aircraft), from = this.db.get(f.airport);
      const dist = from ? distance(from.lat, from.lon, apt.lat, apt.lon) / NM : 0;
      el.innerHTML = `<div class="detail"><h3>${esc(apt.name)}</h3><p>${Math.round(dist)} nm from ${esc(f.airport)}. A route is built through the VORs along the way and ends on the final approach of the active runway.</p>
        <label>Cruise altitude <input type="number" step="1000" min="2000" max="${ac.speeds.ceiling}" value="${f.cruiseAlt || suggestCruise(ac, dist)}" class="cruise"> ft</label>
        ${dist > ac.speeds.cruise * (ac.mass.fuelMax / (ac.mass.fuelMax || 1)) * 8 ? '<p class="warn">This is a long flight for this aircraft. Consider the simulation-rate key (Ctrl + =).</p>' : ''}</div>`;
      el.querySelector('.cruise').onchange = e => { f.cruiseAlt = +e.target.value; this.changed('cruise'); };
      return;
    }
    // the real stands may still be loading
    const token = this.detailTok = (this.detailTok || 0) + 1;
    if (this.prepareLayout && !this.prepared?.has(apt.ident)) {
      el.innerHTML = `<div class="detail"><h3>${esc(apt.name)}</h3><p>Loading the airport's stands…</p></div>`;
      this.prepareLayout(apt).then(() => { (this.prepared ??= new Set()).add(apt.ident); if (token === this.detailTok && el.isConnected) this.airportDetail(el, field); });
      return;
    }
    const L = this.layoutOf(apt);
    el.innerHTML = `<div class="detail"><h3>${esc(apt.name)}</h3><p>${esc(apt.city)} · elevation ${apt.elev} ft · ${apt.runways.length} runway${apt.runways.length === 1 ? '' : 's'}${apt.freq?.TWR ? ' · tower ' + apt.freq.TWR.toFixed(3) : ''}</p>
      <fieldset class="seg"><legend>Start</legend>
        ${['stand', 'runway', 'approach', 'air'].map(k => `<label><input type="radio" name="spawn" value="${k}" ${f.spawn === k ? 'checked' : ''}><span>${{ stand: 'Gate', runway: 'Runway', approach: 'Final approach', air: 'In the air' }[k]}</span></label>`).join('')}
      </fieldset>
      <div class="spawn-opts"></div></div>`;
    const opts = el.querySelector('.spawn-opts');
    const draw = () => {
      if (f.spawn !== 'stand') this.closeStandMap();
      if (f.spawn === 'stand') { this.standList(opts, L, apt); }
      else if (f.spawn === 'runway' || f.spawn === 'approach') opts.innerHTML = `<label>Runway <select class="rw"><option value="">Into the wind</option>${rwList}</select></label>${f.spawn === 'approach' ? `<label>Distance <input type="range" min="3" max="25" step="1" value="${f.approachNm}" class="nm"><output>${f.approachNm} nm</output></label>` : ''}`;
      else opts.innerHTML = `<label>Altitude <input type="range" min="1500" max="${byId(f.aircraft).speeds.ceiling}" step="500" value="${f.airAltFt}" class="alt"><output>${f.airAltFt.toLocaleString()} ft</output></label>`;
      opts.querySelector('.rw')?.addEventListener('change', e => { f.runway = e.target.value; this.changed('runway'); });
      const nm = opts.querySelector('.nm'); if (nm) nm.oninput = e => { f.approachNm = +e.target.value; nm.nextElementSibling.textContent = f.approachNm + ' nm'; this.changed('nm'); };
      const al = opts.querySelector('.alt'); if (al) al.oninput = e => { f.airAltFt = +e.target.value; al.nextElementSibling.textContent = f.airAltFt.toLocaleString() + ' ft'; this.changed('alt'); };
    };
    el.querySelectorAll('input[name=spawn]').forEach(r => r.onchange = () => { f.spawn = r.value; this.changed('spawn'); draw(); });
    draw();
  }

  // ------------------------------------------------------------------ weather
  paneWeather(p) {
    const w = this.S.weather, t = this.S.time;
    const layers = () => w.clouds.map((l, i) => `<div class="layer"><select data-i="${i}" data-f="cover">${Object.keys(COVER).map(c => `<option value="${c}" ${l.cover === c ? 'selected' : ''}>${{ few: 'Few', sct: 'Scattered', bkn: 'Broken', ovc: 'Overcast' }[c]}</option>`).join('')}</select><label>Base <input type="number" step="100" min="100" value="${l.baseFt}" data-i="${i}" data-f="baseFt"> ft</label><label>Tops <input type="number" step="500" min="500" value="${l.topsFt}" data-i="${i}" data-f="topsFt"> ft</label><button class="link" data-del="${i}" aria-label="Remove layer">Remove</button></div>`).join('');
    p.innerHTML = `<h2>Weather and time</h2>
      <div class="presets">${Object.entries(PRESETS).map(([k, v]) => `<button data-p="${k}" class="${w.preset === k ? 'sel' : ''}">${v.name}</button>`).join('')}</div>
      <div class="metar" title="The weather as a METAR report">${esc(this.metar())}</div>
      <div class="wx-grid">
        <label>Wind from <input type="range" min="0" max="359" step="5" value="${w.windDir}" data-k="windDir"><output>${w.windDir}°</output></label>
        <label>Wind speed <input type="range" min="0" max="50" value="${w.windKt}" data-k="windKt"><output>${w.windKt} kt</output></label>
        <label>Gusts <input type="range" min="0" max="30" value="${w.gustKt}" data-k="gustKt"><output>+${w.gustKt} kt</output></label>
        <label>Turbulence <input type="range" min="0" max="1" step="0.05" value="${w.turb}" data-k="turb"><output>${['None', 'Light', 'Moderate', 'Severe'][Math.min(3, Math.ceil(w.turb * 3))]}</output></label>
        <label>Visibility <input type="range" min="0.1" max="60" step="0.1" value="${w.visKm}" data-k="visKm"><output>${w.visKm} km</output></label>
        <label>Temperature <input type="range" min="-30" max="45" value="${w.tempC}" data-k="tempC"><output>${w.tempC} °C</output></label>
        <label>Pressure (QNH) <input type="range" min="960" max="1050" value="${w.qnh}" data-k="qnh"><output>${w.qnh} hPa</output></label>
        <label>Precipitation <select data-k="precip">${['none', 'rain', 'storm', 'snow'].map(x => `<option value="${x}" ${w.precip === x ? 'selected' : ''}>${{ none: 'None', rain: 'Rain', storm: 'Thunderstorm', snow: 'Snow' }[x]}</option>`).join('')}</select></label>
        <label>Runway <select data-k="rwy">${['dry', 'wet', 'snow', 'ice'].map(x => `<option value="${x}" ${w.rwy === x ? 'selected' : ''}>${{ dry: 'Dry', wet: 'Wet', snow: 'Snow covered', ice: 'Icy' }[x]}</option>`).join('')}</select></label>
      </div>
      <h3>Cloud layers</h3><div class="layers">${layers()}</div><button class="link add-layer">Add a layer</button>
      <h3>Time of day</h3>
      <label class="time">Local time <input type="range" min="0" max="23.75" step="0.25" value="${t.hour}" class="hour"><output>${this.timeLabel()}</output></label>
      <label class="time">Date <input type="date" value="${t.date || new Date().toISOString().slice(0, 10)}" class="date"></label>`;
    p.querySelectorAll('.presets button').forEach(b => b.onclick = () => { Object.assign(this.S.weather, structuredClone(PRESETS[b.dataset.p]), { preset: b.dataset.p }); this.changed('weather'); this.renderPane(); });
    p.querySelectorAll('[data-k]').forEach(inp => inp.oninput = () => {
      const k = inp.dataset.k; w[k] = inp.tagName === 'SELECT' ? inp.value : +inp.value; w.preset = ''; w.name = 'Custom';
      const out = inp.nextElementSibling;
      if (out?.tagName === 'OUTPUT') out.textContent = { windDir: v => v + '°', windKt: v => v + ' kt', gustKt: v => '+' + v + ' kt', turb: v => ['None', 'Light', 'Moderate', 'Severe'][Math.min(3, Math.ceil(v * 3))], visKm: v => v + ' km', tempC: v => v + ' °C', qnh: v => v + ' hPa' }[k](w[k]);
      p.querySelector('.metar').textContent = this.metar();
      p.querySelectorAll('.presets button').forEach(b => b.classList.remove('sel'));
      this.changed('weather');
    });
    const bindLayers = () => {
      p.querySelectorAll('.layer [data-f]').forEach(inp => inp.onchange = () => { const l = w.clouds[+inp.dataset.i]; l[inp.dataset.f] = inp.tagName === 'SELECT' ? inp.value : +inp.value; if (l.topsFt <= l.baseFt) l.topsFt = l.baseFt + 1000; w.name = 'Custom'; this.changed('weather'); p.querySelector('.metar').textContent = this.metar(); });
      p.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { w.clouds.splice(+b.dataset.del, 1); this.changed('weather'); this.renderPane(); });
    };
    bindLayers();
    p.querySelector('.add-layer').onclick = () => { if (w.clouds.length >= 3) return; const top = w.clouds.at(-1); w.clouds.push({ cover: 'sct', baseFt: top ? top.topsFt + 1000 : 3000, topsFt: top ? top.topsFt + 3000 : 5000 }); this.changed('weather'); this.renderPane(); };
    const hr = p.querySelector('.hour');
    hr.oninput = () => { t.hour = +hr.value; hr.nextElementSibling.textContent = this.timeLabel(); this.changed('time'); };
    p.querySelector('.date').onchange = e => { t.date = e.target.value; this.changed('time'); };
  }
  metar() { const w = this.S.weather; const fake = { cfg: w }; return metarOf(this.S.flight.airport, w); }

  // ------------------------------------------------------------------ mode
  paneMode(p) {
    const f = this.S.flight, ac = byId(f.aircraft);
    p.innerHTML = `<h2>How do you want to fly?</h2>
      <div class="modes">
        <button class="mode ${f.mode === 'simple' ? 'sel' : ''}" data-m="simple"><b>Simple</b><span>Every system is on a key. Engines are running, trim is automatic on conventional aircraft and the HUD shows everything you need.</span></button>
        <button class="mode ${f.mode === 'advanced' ? 'sel' : ''}" data-m="advanced" ${ac.advanced ? '' : 'aria-describedby="adv-note"'}><b>Advanced</b><span>The A320 cockpit with working overhead, pedestal, FCU and displays. Batteries, APU, ADIRS, fuel pumps, bleed and engine start all have to be set up.</span></button>
      </div>
      ${ac.advanced ? '' : `<p class="warn" id="adv-note">Advanced mode is only available for the A320. The ${esc(ac.short)} flies in simple mode.</p>`}
      <label class="check"><input type="checkbox" class="cd" ${f.coldDark ? 'checked' : ''} ${f.mode === 'advanced' && ac.advanced ? '' : 'disabled'}> Start cold and dark at the gate</label>
      <h3>Around you</h3>
      <label>AI traffic <select class="traffic">${['off', 'light', 'normal', 'busy'].map(x => `<option value="${x}" ${f.traffic === x ? 'selected' : ''}>${{ off: 'Off', light: 'Light', normal: 'Normal', busy: 'Busy' }[x]}</option>`).join('')}</select></label>
      <label class="check"><input type="checkbox" class="atc" ${f.atc ? 'checked' : ''}> Air traffic control</label>
      <label class="check"><input type="checkbox" class="voice" ${f.voice ? 'checked' : ''}> Spoken ATC and callouts</label>
      <p class="hint">In flight, open the radio with <kbd>T</kbd> or the Radio button at the top right.</p>
      <h3>Screen</h3>
      <label class="check"><input type="checkbox" class="hudopt" ${this.S.ui.hud !== false ? 'checked' : ''}> Show the HUD (speed, altitude, engines and autopilot) in every view</label>`;
    p.querySelectorAll('.mode').forEach(b => b.onclick = () => { f.mode = b.dataset.m; this.changed('mode'); this.renderPane(); });
    p.querySelector('.cd').onchange = e => { f.coldDark = e.target.checked; this.changed('mode'); };
    p.querySelector('.traffic').onchange = e => { f.traffic = e.target.value; this.changed('traffic'); };
    p.querySelector('.atc').onchange = e => { f.atc = e.target.checked; this.changed('atc'); };
    p.querySelector('.voice').onchange = e => { f.voice = e.target.checked; this.changed('voice'); };
    p.querySelector('.hudopt').onchange = e => { this.S.ui.hud = e.target.checked; this.changed('hud'); };
  }

  // ------------------------------------------------------------------ settings
  paneSettings(p) {
    const m = this.S.map;
    p.innerHTML = `<h2>Settings</h2>
      <h3>Map</h3>
      <label>Imagery <select class="imagery">${Object.entries(IMAGERY).map(([k, v]) => `<option value="${k}" ${m.imagery === k ? 'selected' : ''}>${v.name}${v.key ? ' (needs a key)' : ''}</option>`).join('')}</select></label>
      <label>Terrain <select class="terrain">${Object.entries(TERRAIN).map(([k, v]) => `<option value="${k}" ${m.terrain === k ? 'selected' : ''}>${v.name}${v.key ? ' (needs a key)' : ''}</option>`).join('')}</select></label>
      <label>Graphics <select class="quality">${['low', 'medium', 'high'].map(q => `<option value="${q}" ${m.quality === q ? 'selected' : ''}>${q[0].toUpperCase() + q.slice(1)}</option>`).join('')}</select></label>
      <label class="check"><input type="checkbox" class="bld" ${m.buildings !== false ? 'checked' : ''}> Real 3D buildings from OpenStreetMap (streamed near the ground)</label>
      <label>Cesium ion token <input type="password" class="ion" value="${esc(m.ionToken)}" placeholder="For Bing imagery, world terrain or Google 3D via ion"></label>
      <label>Google Maps API key <input type="password" class="gkey" value="${esc(m.googleKey)}" placeholder="For Google Photorealistic 3D Tiles"></label>
      <p class="note">Keys stay in this browser. Get a free ion token at cesium.com/ion and a Google key with the Map Tiles API enabled at console.cloud.google.com.</p>
      <button class="apply">Apply map settings</button>
      <h3>Sound</h3>
      <label>Volume <input type="range" min="0" max="1" step="0.05" value="${this.S.audio.volume}" class="vol"></label>
      <h3>Aircraft models</h3>
      <p class="note">Most aircraft use models from the FlightGear project, with their gear, doors, control surfaces, flaps and engines animated. They are free software under the GPL; the authors are listed in <a href="models/CREDITS.md" target="_blank" rel="noopener">the model credits</a>. You can also drop in your own .glb model (for example a free one from Sketchfab or Poly Pizza) to replace the model for an aircraft; it is scaled to the real length automatically.</p>
      <div class="models">${AIRCRAFT.map(a => { const c = customModelInfo(a.id); return `<div class="model-row"><span>${esc(a.short)}</span><span class="dim">${c ? esc(c.fg ? 'FlightGear model (GPL)' : c.name) : 'Built-in model'}</span>${c?.fg ? `<button class="link" data-rm="${a.id}">Use built-in</button>` : !c && shippedModelInfo(a.id) ? `<button class="link" data-fg="${a.id}">Use FlightGear model</button><label class="file">Import .glb<input type="file" accept=".glb,model/gltf-binary" data-imp="${a.id}"></label>` : c ? `<label>Nose points along <select data-rot="${a.id}">${[[90, '+Z (glTF standard)'], [270, '−Z'], [0, '+X'], [180, '−X']].map(([r, t]) => `<option value="${r}" ${c.rot === r ? 'selected' : ''}>${t}</option>`).join('')}</select></label><button class="link" data-rm="${a.id}">Remove</button>` : `<label class="file">Import .glb<input type="file" accept=".glb,model/gltf-binary" data-imp="${a.id}"></label>`}</div>`; }).join('')}</div>
      <h3>Keys</h3>
      <div class="keys">${BINDINGS.map(g => `<div><h4>${g.group}</h4><dl>${g.items.map(([, label, keys]) => `<dt>${label}</dt><dd>${keys.slice(0, 2).map(k => `<kbd>${k.replace('Key', '').replace('Digit', '').replace('Arrow', '').replace('Numpad', 'Num ').replace('Equal', '=').replace('Minus', '−').replace('Slash', '/').replace('Period', '.').replace('Bracket', '').replace('Escape', 'Esc')}</kbd>`).join(' ')}</dd>`).join('')}</dl></div>`).join('')}
        <div><h4>Mouse and controller</h4><dl><dt>Look / orbit</dt><dd>Drag</dd><dt>Zoom</dt><dd>Wheel</dd><dt>Reset view</dt><dd>Double-click</dd><dt>Controller</dt><dd>Left stick flies, right stick rudder and throttle, triggers brake, A gear, X/Y flaps</dd></dl></div></div>`;
    const sel = c => p.querySelector(c);
    sel('.apply').onclick = () => { m.imagery = sel('.imagery').value; m.terrain = sel('.terrain').value; m.quality = sel('.quality').value; m.ionToken = sel('.ion').value.trim(); m.googleKey = sel('.gkey').value.trim(); m.buildings = sel('.bld').checked; this.changed('map'); this.onMapSettings(); };
    sel('.vol').oninput = e => { this.S.audio.volume = +e.target.value; this.changed('audio'); };
    p.querySelectorAll('[data-imp]').forEach(inp => inp.onchange = async () => {
      const file = inp.files[0]; if (!file) return;
      try { await importCustomModel(inp.dataset.imp, file); this.changed('model'); this.renderPane(); }
      catch (e) { alert('That file could not be used: ' + e.message); }
    });
    p.querySelectorAll('[data-fg]').forEach(b => b.onclick = () => { useShippedModel(b.dataset.fg); this.changed('model'); this.renderPane(); });
    p.querySelectorAll('[data-rm]').forEach(b => b.onclick = async () => { await removeCustomModel(b.dataset.rm); this.changed('model'); this.renderPane(); });
    p.querySelectorAll('[data-rot]').forEach(s => s.onchange = async () => { const c = customModelInfo(s.dataset.rot); c.rot = +s.value; await importCustomModel(s.dataset.rot, null, c); this.changed('model'); });
  }
}

export function metarOf(ident, w) {
  const wind = w.windKt < 1 ? '00000KT' : `${String(Math.round(w.windDir / 10) * 10 || 360).padStart(3, '0')}${String(Math.round(w.windKt)).padStart(2, '0')}${w.gustKt > 0 ? 'G' + Math.round(w.windKt + w.gustKt) : ''}KT`;
  const vis = w.visKm >= 10 ? '9999' : String(Math.round(w.visKm * 10) * 100).padStart(4, '0');
  const wx = w.precip === 'rain' ? ' RA' : w.precip === 'storm' ? ' +TSRA' : w.precip === 'snow' ? ' SN' : w.visKm < 1 ? ' FG' : w.visKm < 5 ? ' BR' : '';
  const cl = w.clouds.length ? w.clouds.map((l, i) => l.cover.toUpperCase() + String(Math.round(l.baseFt / 100)).padStart(3, '0') + (w.precip === 'storm' && i === 0 ? 'CB' : '')).join(' ') : 'SKC';
  const tt = v => (v < 0 ? 'M' : '') + String(Math.abs(Math.round(v))).padStart(2, '0');
  return `${ident} ${wind} ${vis}${wx} ${cl} ${tt(w.tempC)}/${tt(w.tempC - (w.visKm < 5 ? 1 : 6))} Q${Math.round(w.qnh)}`;
}

// top-view silhouette from the model spec, normalised to [-1, 1]
function silhouette(a) {
  const m = a.model, L = Math.max(a.L, a.b) * 0.55;
  const X = x => (-x / L).toFixed(3), Y = y => (y / L).toFixed(3);
  const f = m.fus, w = m.wing;
  const out = [];
  const r = f.dia / 2;
  out.push(`<path d="M${Y(0)} ${X(f.nose)} C${Y(r)} ${X(f.nose - f.noseLen * 0.4)} ${Y(r)} ${X(f.nose - f.noseLen)} ${Y(r)} ${X(f.nose - f.noseLen)} L${Y(r)} ${X(f.tail + f.tailLen)} L${Y(r * 0.25)} ${X(f.tail)} L${Y(-r * 0.25)} ${X(f.tail)} L${Y(-r)} ${X(f.tail + f.tailLen)} L${Y(-r)} ${X(f.nose - f.noseLen)} C${Y(-r)} ${X(f.nose - f.noseLen)} ${Y(-r)} ${X(f.nose - f.noseLen * 0.4)} ${Y(0)} ${X(f.nose)}Z"/>`);
  const planform = (s, span, x, root, tip, sweep) => {
    const hs = span / 2, sw = Math.tan(sweep * DEG) * hs;
    const le0 = x + root * 0.25, le1 = le0 - sw;
    return `<path d="M${Y(0)} ${X(le0)} L${Y(s * hs)} ${X(le1)} L${Y(s * hs)} ${X(le1 - tip)} L${Y(0)} ${X(le0 - root)}Z"/>`;
  };
  if (w.ogee) out.push(`<path d="M${Y(0)} ${X(w.x + w.root * 0.5)} Q${Y(w.span * 0.2)} ${X(w.x)} ${Y(w.span / 2)} ${X(w.x - w.root * 0.45)} L${Y(w.span / 2)} ${X(w.x - w.root * 0.55)} L${Y(-w.span / 2)} ${X(w.x - w.root * 0.55)} L${Y(-w.span / 2)} ${X(w.x - w.root * 0.45)} Q${Y(-w.span * 0.2)} ${X(w.x)} ${Y(0)} ${X(w.x + w.root * 0.5)}Z"/>`);
  else for (const s of [-1, 1]) out.push(planform(s, w.span, w.x, w.root, w.tip, w.sweep));
  if (m.htail) for (const s of [-1, 1]) out.push(planform(s, m.htail.span, m.htail.x, m.htail.root, m.htail.tip, m.htail.sweep));
  for (const e of m.engines || []) if (e.y) out.push(`<rect x="${Y(e.y - (e.dia || 1) / 2)}" y="${X(e.x + (e.len || 2) / 2)}" width="${((e.dia || 1) / L).toFixed(3)}" height="${((e.len || 2) / L).toFixed(3)}" rx="0.01"/>`);
  return out.join('');
}
