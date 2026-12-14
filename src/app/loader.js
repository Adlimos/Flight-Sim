// Loading screen: the load drawn as a flight from one end of a route to the other. Each step is
// a waypoint on the line; the aircraft creeps towards the next one while a step runs, so the
// screen keeps moving even when a step takes a while.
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
const PLANE = '<svg viewBox="-12 -12 24 24" aria-hidden="true"><path d="M11 0 L7 -1.2 L1.5 -1.4 L-3 -10 L-5.5 -10 L-3.2 -1.5 L-8 -1.3 L-10 -4.5 L-11.5 -4.5 L-10.6 0 L-11.5 4.5 L-10 4.5 L-8 1.3 L-3.2 1.5 L-5.5 10 L-3 10 L1.5 1.4 L7 1.2 Z"/></svg>';

export class Loader {
  constructor(el) {
    this.el = el;
    this.cur = 0; this.target = 0; this.raf = 0; this.tip = Math.floor(Math.random() * TIPS.length);
    this.reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.frame = this.frame.bind(this);
  }
  // steps: the names of the waypoints; from / to: the ends of the line (airport idents)
  begin({ from = '', to = '', steps = [''], solid = false, title = '' } = {}) {
    clearTimeout(this.hideT); this.doneRes?.(); this.doneRes = null;
    this.steps = steps; this.i = -1; this.cur = 0; this.target = 0; this.done = null; this.lastNow = null;
    this.el.className = 'loader' + (solid ? ' solid' : '');
    this.el.innerHTML = `
      ${solid ? '<div class="ld-brand" aria-hidden="true">Waypoint</div>' : ''}
      <div class="ld" role="status" aria-live="polite">
        ${title ? `<p class="ld-title">${esc(title)}</p>` : ''}
        <p class="ld-step"></p>
        <div class="ld-track">
          <b class="ld-end">${esc(from)}</b>
          <div class="ld-line">
            <div class="ld-rest"></div><div class="ld-done"></div>
            ${steps.map((s, k) => `<span class="ld-wpt" style="left:${((k + 1) / steps.length * 100).toFixed(2)}%"><i></i><em>${esc(s)}</em></span>`).join('')}
            <span class="ld-plane">${PLANE}</span>
          </div>
          <b class="ld-end">${esc(to)}</b>
        </div>
        <p class="ld-tip"><span>Tip</span> ${esc(TIPS[this.tip++ % TIPS.length])}</p>
      </div>`;
    this.el.hidden = false;
    this.el.classList.remove('out');
    this.t0 = performance.now();
    cancelAnimationFrame(this.raf); this.raf = requestAnimationFrame(this.frame);
  }
  // step i (0-based) is running; text says what is loading
  step(i, text) {
    if (!this.steps) this.begin();
    this.i = Math.min(i, this.steps.length - 1); this.t0 = performance.now();
    this.el.querySelector('.ld-step').textContent = text || this.steps[this.i];
    this.el.querySelectorAll('.ld-wpt').forEach((w, k) => { w.classList.toggle('past', k < this.i); w.classList.toggle('now', k === this.i); });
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
    const line = this.el.querySelector('.ld-line');
    if (line) line.style.setProperty('--p', this.cur.toFixed(4));
    if (this.i >= n && this.cur > 0.995) {
      this.el.classList.add('out');
      this.hideT = setTimeout(() => { this.el.hidden = true; this.steps = null; this.doneRes?.(); this.done = null; }, this.reduce ? 0 : 380);
      return;
    }
    this.raf = requestAnimationFrame(this.frame);
  }
}
