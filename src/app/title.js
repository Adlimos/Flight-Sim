// Title screen: the first thing shown, over the hangar preview (the aircraft at its gate).
// It sums up the next flight on a flight strip and draws its route across the screen.
// From here: fly straight away, plan the flight (the setup menu), or resume / end a paused one.
import { byId } from '../sim/aircraft.js';
import { NM, distance } from '../sim/math.js';
import { buildRoute } from './route.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export class TitleScreen {
  // livery(spec) -> { name } | null; actions: onFly, onPlan, onResume, onEnd, onSettings
  constructor(root, { db, S, livery, onFly, onPlan, onResume, onEnd, onSettings }) {
    Object.assign(this, { db, S, livery, onFly, onPlan, onResume, onEnd, onSettings });
    this.el = document.createElement('div');
    this.el.className = 'title';
    this.el.hidden = true;
    root.appendChild(this.el);
    this.el.addEventListener('click', e => {
      const a = e.target.closest('[data-act]')?.dataset.act;
      ({ fly: this.onFly, plan: this.onPlan, resume: this.onResume, end: this.onEnd, settings: this.onSettings })[a]?.();
    });
    addEventListener('resize', () => { if (!this.el.hidden) this.drawRoute(false); });
    // Enter flies (or resumes) unless a button has focus, which Enter presses anyway; P plans
    addEventListener('keydown', e => {
      if (this.el.hidden || e.ctrlKey || e.metaKey || e.altKey || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
      if (e.key === 'Enter' && !e.target.closest?.('button')) { e.preventDefault(); (this.paused ? this.onResume : this.onFly)?.(); }
      else if (e.key === 'p' || e.key === 'P') { e.preventDefault(); this.onPlan?.(); }
    });
  }
  get visible() { return !this.el.hidden; }
  show(paused = false) {
    this.paused = paused;
    this.render();
    this.el.hidden = false;
    document.body.classList.add('titled'); // the flight's HUD and panels stay out of the way
    this.drawRoute(true);
    requestAnimationFrame(() => this.el.querySelector('.t-actions button')?.focus({ preventScroll: true }));
  }
  hide() { this.el.hidden = true; document.body.classList.remove('titled'); }

  render() {
    const f = this.S.flight, ac = byId(f.aircraft), apt = this.db.get(f.airport), dest = f.dest && this.db.get(f.dest);
    const lv = this.livery?.(ac);
    const nm = apt && dest ? Math.round(distance(apt.lat, apt.lon, dest.lat, dest.lon) / NM) : 0;
    const where = { stand: 'At the gate', runway: 'On the runway', approach: `On a ${f.approachNm} nm final`, air: `In the air at ${f.airAltFt.toLocaleString()} ft` }[f.spawn];
    const w = this.S.weather;
    const actions = this.paused
      ? `<button class="t-go" data-act="resume">Resume flight</button><button class="t-btn" data-act="plan">Plan a new flight</button><button class="t-btn" data-act="end">End flight</button>`
      : `<button class="t-go" data-act="fly">Fly</button><button class="t-btn" data-act="plan">Plan a flight</button><button class="t-link" data-act="settings">Settings</button>`;
    this.el.innerHTML = `
      <svg class="t-route" aria-hidden="true"></svg>
      <div class="t-lockup">
        <h1 class="t-word">Waypoint</h1>
        <p class="t-tag">Fly anywhere on a real-world globe: ${this.db.airports.length.toLocaleString()} airports, live terrain and imagery, ATC and traffic.</p>
        <div class="t-strip" role="group" aria-label="${this.paused ? 'Current flight' : 'Next flight'}">
          <span class="s-label">${this.paused ? 'Current flight' : 'Next flight'}</span>
          <span class="s-main">${esc(ac.name)}${lv ? ` <i>${esc(lv.name)}</i>` : ''}</span>
          <span class="s-route"><b>${esc(apt?.ident || '----')}</b>${dest ? `<span class="arrow" aria-label="to"></span><b>${esc(dest.ident)}</b><small>${nm.toLocaleString()} nm</small>` : '<small>No flight plan</small>'}</span>
          <span class="s-sub">${esc(where)} · ${esc(w.name || 'Custom weather')}</span>
        </div>
        <div class="t-actions">${actions}</div>
        <p class="t-keys">${this.paused ? '<kbd>Esc</kbd> resumes' : '<kbd>Enter</kbd> to fly'} · <kbd>P</kbd> to plan</p>
      </div>`;
  }

  // the route's waypoints, laid out as a climbing line from the lockup to the top right corner
  waypoints() {
    const f = this.S.flight, apt = this.db.get(f.airport), dest = f.dest && this.db.get(f.dest);
    if (!apt) return [];
    if (!dest) return [apt.ident, '', '', '', ''];
    let mid = [];
    try { mid = buildRoute(this.db, { speeds: {} }, { origin: apt, dest, cruiseAlt: 10000 }).waypoints.filter(w => w.kind === 'vor').map(w => w.ident); } catch {}
    // at most four in between, spread along the route
    if (mid.length > 4) mid = [0, 1, 2, 3].map(i => mid[Math.round(i * (mid.length - 1) / 3)]);
    while (mid.length < 2) mid.push('');
    return [apt.ident, ...mid, dest.ident];
  }
  drawRoute(animate) {
    const svg = this.el.querySelector('.t-route');
    if (!svg) return;
    const W = innerWidth, H = innerHeight, ids = this.waypoints();
    if (!ids.length) { svg.innerHTML = ''; return; }
    // from just above the wordmark, rising to the right in uneven legs
    const lock = this.el.querySelector('.t-word').getBoundingClientRect();
    const x0 = lock.left + 8, y0 = lock.top - 34, x1 = W - Math.max(60, W * 0.07), y1 = Math.max(70, H * 0.12);
    const n = ids.length - 1, jog = [0, 0.16, -0.08, 0.1, -0.05, 0];
    const pts = ids.map((_, i) => {
      const t = i / n, e = 1 - (1 - t) ** 1.6; // climbs steeply, then levels
      return [x0 + (x1 - x0) * t, y0 + (y1 - y0) * e + (i && i < n ? jog[i % jog.length] * (y0 - y1) * 0.35 : 0)];
    });
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('');
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    let acc = 0;
    svg.innerHTML = `<path class="leg" d="${d}" style="--len:${len.toFixed(0)}" />` + pts.map((p, i) => {
      if (i) acc += Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]);
      const end = i === 0 || i === n;
      return `<g class="wpt ${end ? 'end' : ''}" style="--at:${(acc / len).toFixed(3)}"><circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="${end ? 7 : 5}" />${ids[i] ? `<text x="${(p[0] + 12).toFixed(1)}" y="${(p[1] - 12).toFixed(1)}">${esc(ids[i])}</text>` : ''}</g>`;
    }).join('');
    svg.classList.toggle('draw', !!animate);
  }
}
