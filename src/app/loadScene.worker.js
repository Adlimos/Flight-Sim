// Draws the loading screen's scene off the page's main thread, so it keeps moving while the page
// is busy (the app's code being parsed, the globe starting up). See loader.js.
import { LoadScene, advance } from './loadScene.js';

let scene = null, st = null, gen = 0, id = 0;
const raf = typeof self.requestAnimationFrame === 'function' ? cb => self.requestAnimationFrame(cb) : cb => setTimeout(() => cb(performance.now()), 16);
self.onmessage = e => {
  const m = e.data, now = performance.now();
  if (m.type === 'init') {
    scene = new LoadScene(m.canvas, m.mode, m.size); id = m.id;
    st = { n: m.n, i: -1, t0: now, cur: 0, last: null, start: now, reduce: m.reduce };
    const g = ++gen;
    raf(t => frame(t, g));
  } else if (!st) return;
  else if (m.type === 'size') scene.setSize(m.size);
  else if (m.type === 'step') { st.i = Math.min(m.i, st.n - 1); st.t0 = now; }
  else if (m.type === 'end') st.i = st.n;
  else if (m.type === 'stop') { gen++; scene = null; st = null; }
};
function frame(now, g) {
  if (g !== gen || !st) return;
  const cur = advance(st, now, st.reduce);
  const cam = scene.draw(cur, (now - st.start) / 1000, st.reduce);
  const finished = st.i >= st.n && cur > 0.995;
  self.postMessage({ id, cur, cam, finished });
  if (!finished) raf(t => frame(t, g));
}
