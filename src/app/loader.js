// Loading screen. The first load and every flight load play a scene behind it (src/app/loadScene.js):
// a night approach that touches down as the load finishes, or a takeoff roll that lifts off. The
// steps are a checklist; the eye creeps along the flight path while a step runs, so the screen
// keeps moving even when a step takes a while. Short loads (switching the map) get a plain card.
import { LoadScene, advance } from './loadScene.js';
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

// the scene is drawn by a worker where the browser can hand it the canvas
const canWorker = typeof OffscreenCanvas !== 'undefined' && 'transferControlToOffscreen' in HTMLCanvasElement.prototype && typeof Worker !== 'undefined';

export class Loader {
  constructor(el) {
    this.el = el;
    this.raf = 0; this.tip = Math.floor(Math.random() * TIPS.length); this.gen = 0;
    this.reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.frame = this.frame.bind(this);
    this.onResize = () => { const cv = this.el.querySelector('.ld-scene'); if (!cv) return; const sz = this.size(cv); if (this.remote) this.worker.postMessage({ type: 'size', size: sz }); else this.scene?.setSize(sz); };
    addEventListener('resize', this.onResize);
  }
  size(cv) { return { w: cv.clientWidth || innerWidth, h: cv.clientHeight || innerHeight, dpr: devicePixelRatio || 1 }; }
  // steps: the names of the waypoints; from / to: the ends of the line (airport idents)
  begin({ from = '', to = '', steps = [''], solid = false, title = '', scene = null } = {}) {
    clearTimeout(this.hideT); this.doneRes?.(); this.doneRes = null;
    this.steps = steps; this.done = null; this.gen++;
    this.st = { n: steps.length, i: -1, t0: performance.now(), cur: 0, last: null };
    this.scene?.destroy(); this.scene = null; this.readKey = '';
    if (this.remote) this.worker.postMessage({ type: 'stop' });
    this.remote = false;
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
    cancelAnimationFrame(this.raf);
    this.tStart = performance.now();
    if (scene) {
      const cv = this.el.querySelector('.ld-scene');
      if (canWorker) {
        try {
          const off = cv.transferControlToOffscreen();
          if (!this.worker) {
            this.worker = new Worker(new URL('./loadScene.worker.js', import.meta.url), { type: 'module' });
            this.worker.onmessage = e => this.fromWorker(e.data);
            this.worker.onerror = () => { this.workerFailed = true; };
          }
          this.worker.postMessage({ type: 'init', id: this.gen, canvas: off, mode: scene, size: this.size(cv), n: steps.length, reduce: this.reduce }, [off]);
          this.remote = true;
        } catch (e) { this.remote = false; }
      }
      if (!this.remote) { try { this.scene = new LoadScene(cv, scene, this.size(cv)); } catch { this.scene = null; } }
    }
    // the worker drives the progress while it draws; the page only follows it
    if (!this.remote) this.raf = requestAnimationFrame(this.frame);
  }
  // step i (0-based) is running; text says what is loading
  step(i, text) {
    if (!this.steps) this.begin();
    this.st.i = Math.min(i, this.steps.length - 1); this.st.t0 = performance.now();
    if (this.remote) this.worker.postMessage({ type: 'step', i: this.st.i });
    this.el.querySelector('.ld-step').textContent = text || this.steps[this.st.i];
    this.el.querySelectorAll('.ld-list li').forEach((w, k) => {
      w.className = k < this.st.i ? 'past' : k === this.st.i ? 'now' : '';
      w.querySelector('em').textContent = k < this.st.i ? 'done' : k === this.st.i ? 'loading' : '';
    });
  }
  // fly to the end of the line, then fade out
  end() {
    if (this.el.hidden) return Promise.resolve();
    this.st.i = this.steps.length;
    if (this.remote) {
      this.worker.postMessage({ type: 'end' });
      // a worker that stopped answering must not keep the loading screen up
      clearTimeout(this.endT); this.endT = setTimeout(() => { if (this.remote && !this.el.hidden) this.finish(); }, 4000);
    }
    return this.done ||= new Promise(res => { this.doneRes = res; });
  }
  fromWorker(d) {
    if (!this.remote || d.id !== this.gen) return;
    this.show(d.cur, d.cam);
    if (d.finished) this.finish();
  }
  show(cur, cam) {
    this.el.style.setProperty('--p', cur.toFixed(4));
    if (cam) this.readouts(cam);
  }
  frame(now) {
    const cur = advance(this.st, now, this.reduce);
    this.show(cur, this.scene ? this.scene.draw(cur, (now - this.tStart) / 1000, this.reduce) : null);
    if (this.st.i >= this.st.n && cur > 0.995) { this.finish(); return; }
    this.raf = requestAnimationFrame(this.frame);
  }
  finish() {
    if (this.finishing === this.gen) return;
    this.finishing = this.gen;
    clearTimeout(this.endT);
    this.el.style.setProperty('--p', '1');
    this.el.classList.add('out');
    this.el.querySelectorAll('.ld-list li').forEach(w => { w.className = 'past'; w.querySelector('em').textContent = 'done'; });
    const g = this.gen;
    this.hideT = setTimeout(() => {
      if (g !== this.gen) return;
      this.el.hidden = true; this.steps = null; this.scene?.destroy(); this.scene = null;
      if (this.remote) { this.worker.postMessage({ type: 'stop' }); this.remote = false; }
      this.doneRes?.(); this.done = null;
    }, this.reduce ? 0 : 380);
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
