// Loading screen. The first load and every flight load play a scene behind it (src/app/loadScene.js):
// a night approach that touches down as the load finishes, or a takeoff roll that lifts off. The
// steps are a checklist; the eye creeps along the flight path while a step runs, so the screen
// keeps moving even when a step takes a while. Short loads (switching the map) get a plain card.
import { LoadScene } from './loadScene.js';
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const TIPS = [
  'T opens the radio. Ask ground for taxi, then tower for takeoff.',
  'M shows the map and your flight plan.',
  'C changes the camera. The cockpit, chase, tower and fly-by views are all there.',
  'H hides the HUD for a clean view, and brings it back.',
  'K lists every key.',
  'Pick your gate on the satellite map in Departure.',
  'Choose a livery under the aircraft list. ATC will use that airline’s callsign.',
  'A destination builds a route through real VORs, ending on the final approach.',
  'Esc pauses the flight and takes you to the title screen.',
];

export class Loader {
  constructor(el) {
    this.el = el;
    this.cur = 0; this.target = 0; this.raf = 0; this.tip = Math.floor(Math.random() * TIPS.length);
    this.reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.frame = this.frame.bind(this);
  }
  // steps: the names of the waypoints; from / to: the ends of the line (airport idents)
  begin({ from = '', to = '', steps = [''], solid = false, title = '', scene = null } = {}) {
    clearTimeout(this.hideT); this.doneRes?.(); this.doneRes = null;
    this.steps = steps; this.i = -1; this.cur = 0; this.target = 0; this.done = null; this.lastNow = null;
    this.scene?.destroy(); this.scene = null; this.readKey = '';
    this.el.className = 'loader' + (solid ? ' solid' : '') + (scene ? ' scened' : '');
    const route = from || to ? `<p class="ld-route"><b>${esc(from)}</b>${to ? `<i></i><b>${esc(to)}</b>` : ''}</p>` : '';
    this.el.innerHTML = `
      ${scene ? '<canvas class="ld-scene" aria-hidden="true"></canvas>' : ''}
      ${solid ? '<div class="ld-brand" aria-hidden="true">Waypoint</div>' : ''}
      <div class="ld">
        ${title ? `<p class="ld-title">${esc(title)}</p>` : ''}
        ${route}
        <p class="ld-step" role="status" aria-live="polite"></p>
        ${steps.length > 1 ? `<ol class="ld-list">${steps.map(s => `<li><span>${esc(s)}</span><i></i><em></em></li>`).join('')}</ol>` : ''}
        <p class="ld-tip"><span>Tip</span> ${esc(TIPS[this.tip++ % TIPS.length])}</p>
      </div>
      ${scene ? '<div class="ld-read" aria-hidden="true"><div><b></b><span></span></div><div><b></b><span></span></div></div>' : ''}
      <div class="ld-bar"></div>`;
    this.el.hidden = false;
    this.el.classList.remove('out');
    if (scene) { try { this.scene = new LoadScene(this.el.querySelector('.ld-scene'), scene); } catch { this.scene = null; } }
    this.t0 = performance.now(); this.tStart = this.t0;
    cancelAnimationFrame(this.raf); this.raf = requestAnimationFrame(this.frame);
  }
  // step i (0-based) is running; text says what is loading
  step(i, text) {
    if (!this.steps) this.begin();
    this.i = Math.min(i, this.steps.length - 1); this.t0 = performance.now();
    this.el.querySelector('.ld-step').textContent = text || this.steps[this.i];
    this.el.querySelectorAll('.ld-list li').forEach((w, k) => {
      w.className = k < this.i ? 'past' : k === this.i ? 'now' : '';
      w.querySelector('em').textContent = k < this.i ? 'done' : k === this.i ? 'loading' : '';
    });
  }
  // fly to the end of the line, then fade out
  end() {
    if (this.el.hidden) return Promise.resolve();
    this.i = this.steps.length; this.target = 1;
    return this.done ||= new Promise(res => { this.doneRes = res; });
  }
  frame(now) {
    const n = this.steps.length;
    if (this.i < n) {
      // creep towards the step's waypoint, never quite reaching it until the step is over
      const t = (now - this.t0) / 1000, i = Math.max(0, this.i);
      this.target = (i + 0.92 * (1 - Math.exp(-t / 3))) / n;
    }
    // eased by time, not per frame, so a slow frame rate during loading does not hold the bar back
    const dt = Math.min(1, Math.max(0, (now - (this.lastNow ?? now)) / 1000)); this.lastNow = now;
    this.cur += (this.target - this.cur) * (this.reduce ? 1 : 1 - Math.exp(-dt * (this.i >= n ? 12 : 5.7)));
    this.el.style.setProperty('--p', this.cur.toFixed(4));
    if (this.scene) this.readouts(this.scene.draw(this.cur, (now - this.tStart) / 1000, this.reduce));
    if (this.i >= n && this.cur > 0.995) {
      this.el.classList.add('out');
      this.el.querySelectorAll('.ld-list li').forEach(w => { w.className = 'past'; w.querySelector('em').textContent = 'done'; });
      this.hideT = setTimeout(() => { this.el.hidden = true; this.steps = null; this.scene?.destroy(); this.scene = null; this.doneRes?.(); this.done = null; }, this.reduce ? 0 : 380);
      return;
    }
    this.raf = requestAnimationFrame(this.frame);
  }
  // the numbers in the corner: distance and height on the approach, speed on the takeoff roll
  readouts(cam) {
    if (!cam) return;
    let v;
    if (cam.kt !== undefined) v = cam.rot > 0 ? [['Rotate', ''], [String(cam.kt), 'knots']] : [[String(cam.kt), 'knots'], ['', '']];
    else if (cam.nm < 0.005) v = cam.ft < 4 ? [['Touchdown', ''], ['', '']] : [[String(Math.round(cam.ft)), 'feet'], ['', '']];
    else v = [[cam.nm.toFixed(1), 'nm to the runway'], [Math.round(cam.ft / 10) * 10 + '', 'feet']];
    const key = JSON.stringify(v); if (key === this.readKey) return; this.readKey = key;
    this.el.querySelectorAll('.ld-read div').forEach((d, i) => { d.querySelector('b').textContent = v[i][0] ? Number.isFinite(+v[i][0]) ? (+v[i][0]).toLocaleString('en-US', { maximumFractionDigits: 1, minimumFractionDigits: v[i][0].includes('.') ? 1 : 0 }) : v[i][0] : ''; d.querySelector('span').textContent = v[i][1]; });
  }
}
