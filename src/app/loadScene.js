// The loading screen's backdrop: a night approach to a lit runway (or a takeoff roll down one),
// rendered live on a 2D canvas so it needs nothing that is still loading. Progress through the
// load is progress along the flight path: at 1 the wheels touch (or leave) the runway.
//
// The lights follow the real patterns: an ALSF-II approach light system with its sequenced
// flashers (the "rabbit"), red side rows and crossbars, a green threshold bar, white edge lights
// turning amber for the last 600 m, centreline lights going red/white then red near the end, touchdown
// zone barrettes, a PAPI that shows two white and two red on the 3° glide path, blue taxiway edges
// and the airport's rotating beacon. Around it: a city grid in sodium orange, two highways with
// moving traffic, a ridge line against the last of the dusk.
//
// World axes: x right, y up, z along the runway (threshold at z = 0, far end at z = 3000), metres.

const DEG = Math.PI / 180, GS = 3 * DEG, RWY = 3000, AIM = 300;

// a seeded random source, so the city is the same every time
function rng(seed) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }; }

// a soft round glow in one colour, drawn once and scaled for every light
const makeCanvas = (w, h) => {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
};
function sprite(rgb) {
  const c = makeCanvas(64, 64);
  const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.12, `rgba(${rgb},1)`);
  gr.addColorStop(0.35, `rgba(${rgb},.35)`);
  gr.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  return c;
}
const RGB = {
  white: '255,244,222', cool: '214,230,255', amber: '255,176,84', sodium: '255,160,70', red: '255,52,40',
  green: '70,255,140', blue: '70,120,255', flash: '235,245,255', tail: '255,40,30',
};

// Progress along the flight path, shared by the page and the worker that may draw the scene:
// st = { n steps, i running step (n once ended), t0 when it started, cur, last } (times in ms)
export function advance(st, now, reduce) {
  if (st.i < st.n) {
    // creep towards the step's waypoint, never quite reaching it until the step is over
    const t = (now - st.t0) / 1000, i = Math.max(0, st.i);
    st.target = (i + 0.92 * (1 - Math.exp(-t / 3))) / st.n;
  } else st.target = 1;
  // eased by time, not per frame, so a slow frame rate during loading does not hold the bar back
  const dt = Math.min(1, Math.max(0, (now - (st.last ?? now)) / 1000)); st.last = now;
  st.cur += (st.target - st.cur) * (reduce ? 1 : 1 - Math.exp(-dt * (st.i >= st.n ? 12 : 5.7)));
  return st.cur;
}

export class LoadScene {
  // canvas: a page canvas, or an OffscreenCanvas in a worker; size: { w, h, dpr } in CSS pixels
  constructor(canvas, mode = 'approach', size) {
    this.c = canvas; this.g = canvas.getContext('2d'); this.mode = mode;
    this.sprites = Object.fromEntries(Object.entries(RGB).map(([k, v]) => [k, sprite(v)]));
    this.fill = Object.fromEntries(Object.entries(RGB).map(([k, v]) => [k, `rgb(${v})`]));
    this.build();
    if (size) this.setSize(size);
  }
  destroy() {}
  // at most 1.5 device pixels per CSS pixel: the lights are soft anyway, and a full Retina canvas
  // is four times the pixels of a plain one
  setSize({ w, h, dpr }) {
    const r = Math.min(1.5, dpr || 1);
    this.c.width = Math.max(1, Math.round(w * r)); this.c.height = Math.max(1, Math.round(h * r)); this.dpr = r;
  }

  build() {
    const R = rng(20240611), L = this.lights = [];
    const add = (x, y, z, col, size, kind = 0, k = 0) => L.push({ x, y, z, col, size, kind, k });
    // approach lights, 900 m out: a 5-light barrette every 30 m, the flashers in front of them
    for (let z = -900; z <= -30; z += 30) {
      for (let i = -2; i <= 2; i++) add(i * 1.05, 0.6, z, 'white', 0.3);
      if (z <= -330) add(0, 1.2, z, 'flash', 1.6, 1, (z + 900) / 570); // sequenced flasher, k: 0 far .. 1 near
    }
    for (const zc of [-300, -150]) for (let x = 3; x <= 15; x += 1.5) { add(x, 0.6, zc, 'white', 0.3); add(-x, 0.6, zc, 'white', 0.3); }
    for (let z = -300; z <= -30; z += 30) for (const s of [-1, 1]) for (let i = 0; i < 3; i++) add(s * (10.5 + i * 1.5), 0.6, z, 'red', 0.3);
    // threshold bar and its wing bars
    for (let x = -24; x <= 24; x += 3) add(x, 0.4, 0, 'green', 0.35);
    for (const s of [-1, 1]) for (let x = 27; x <= 39; x += 3) add(s * x, 0.4, -2, 'green', 0.35);
    // runway: edges (amber for the last 600 m), centreline, touchdown zone, end lights
    for (let z = 60; z < RWY; z += 60) for (const s of [-1, 1]) add(s * 23, 0.5, z, z > RWY - 600 ? 'amber' : 'white', 0.35);
    for (let z = 15; z < RWY; z += 15) add(0, 0.2, z, z > RWY - 300 ? 'red' : z > RWY - 900 ? (Math.round(z / 15) % 2 ? 'red' : 'white') : 'white', 0.25);
    for (let z = 60; z <= 900; z += 30) for (const s of [-1, 1]) for (let i = 0; i < 3; i++) add(s * (6 + i * 1.5), 0.2, z, 'white', 0.25);
    for (let x = -21; x <= 21; x += 3) add(x, 0.4, RWY, 'red', 0.35);
    // PAPI on the left at the aiming point; the colours are worked out per frame (kind 2)
    [2.5, 2.83, 3.17, 3.5].forEach((ang, i) => add(-(57 - i * 9), 0.9, AIM, 'white', 0.7, 2, ang));
    // a parallel taxiway with blue edges and two links
    for (let z = 0; z <= RWY; z += 50) for (const x of [158, 182]) add(x, 0.3, z, 'blue', 0.45);
    for (const zl of [400, 1500, 2600]) for (let x = 30; x < 158; x += 25) for (const dz of [-12, 12]) add(x, 0.3, zl + dz, 'blue', 0.45);
    // the apron floodlights and the terminal
    for (let i = 0; i < 26; i++) add(330 + R() * 260, 14 + R() * 6, 1100 + R() * 900, R() < 0.7 ? 'sodium' : 'white', 1.6);
    for (let i = 0; i < 90; i++) add(380 + R() * 240, 4 + R() * 9, 1150 + R() * 800, 'white', 0.5);
    add(640, 28, 1250, 'green', 1.8, 3); // the rotating beacon
    // the city: blocks of streets on a jittered grid, away from the airfield
    this.glows = [];
    for (let n = 0; n < 130; n++) {
      // a third of the town lies under the approach, the rest all around
      const under = n % 3 === 0;
      const cx = under ? (R() < 0.5 ? -1 : 1) * (500 + R() * 4500) : (R() - 0.5) * 30000, cz = under ? -8500 + R() * 8000 : -9000 + R() * 38000;
      // keep the airfield and the approach lights' field dark
      if (Math.abs(cx) < 900 + Math.max(0, cz) * 0.05 && cz > -1600 && cz < RWY + 900) continue;
      const size = 300 + R() * 1300, rot = R() * Math.PI, cr = Math.cos(rot), sr = Math.sin(rot), step = 70 + R() * 40;
      const count = Math.floor(size * size / 6500);
      this.glows.push({ x: cx, z: cz, r: size * 0.75, a: 0.05 + R() * 0.08 });
      for (let i = 0; i < count; i++) {
        // points on the streets: one coordinate on the grid, the other anywhere along it
        let u = (R() - 0.5) * size, v = (R() - 0.5) * size;
        if (R() < 0.5) u = Math.round(u / step) * step; else v = Math.round(v / step) * step;
        const r = R(), col = r < 0.68 ? 'sodium' : r < 0.93 ? 'white' : 'cool';
        add(cx + u * cr - v * sr, 0.5 + R() * 6, cz + u * sr + v * cr, col, 1.1 + R() * 1.1, 4, R() * 6.28);
      }
    }
    // highways with moving traffic (kind 5: x moves; kind 6: z moves)
    this.cars = [];
    for (let i = 0; i < 160; i++) this.cars.push({ road: 0, dir: i % 2 ? 1 : -1, off: R() * 30000, v: 25 + R() * 10 });
    for (let i = 0; i < 90; i++) this.cars.push({ road: 1, dir: i % 2 ? 1 : -1, off: R() * 30000, v: 25 + R() * 10 });
    // the ridge line: heights against the horizon, by screen angle
    this.ridge = []; let h = 0.004;
    for (let i = 0; i <= 160; i++) { h = Math.max(0.0015, Math.min(0.016, h + (R() - 0.5) * 0.0035)); this.ridge.push(h); }
    this.stars = Array.from({ length: 170 }, () => [R() * 2 - 1, R(), R() * 1.2 + 0.3, R() * 6.28]);
  }

  // where the eye is at progress p (0..1), and how the camera is turned
  pose(p, t) {
    if (this.mode === 'takeoff') {
      const z = -20 + p * p * 2100;
      const rot = Math.max(0, (p - 0.86) / 0.14);
      const y = 3.2 + rot * rot * 26;
      const shake = Math.min(1, p * 4) * (1 - rot) * 0.05;
      return { x: 0, y: y + Math.sin(t * 37) * shake, z, pitch: -1.2 * DEG + rot * 9 * DEG, roll: Math.sin(t * 0.7) * 0.2 * DEG * rot,
        kt: Math.round(p * 150), rot };
    }
    const z = -7300 + p * (7300 + AIM + 80);
    const hg = Math.max(0, (AIM - z) * Math.tan(GS));
    const flare = Math.exp(-hg / 9);
    const y = 2.6 + hg * (1 - 0.6 * flare);
    const air = Math.min(1, hg / 120);
    return {
      x: (9 * Math.sin(t * 0.21) + 4 * Math.sin(t * 0.53)) * air, y: y + Math.sin(t * 0.8) * 0.8 * air, z,
      pitch: -GS * (1 - flare) + 1.2 * DEG * flare, roll: (1.1 * Math.sin(t * 0.27) + 0.4 * Math.sin(t * 0.71)) * DEG * air,
      nm: Math.max(0, -z) / 1852, ft: Math.max(0, (y - 2.6) * 3.281),
    };
  }

  draw(p, t, still = false) {
    const g = this.g, W = this.c.width, H = this.c.height, dpr = this.dpr;
    if (!W || !H) return null;
    const cam = this.pose(p, still ? 0 : t);
    const f = H * 1.05, cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
    g.translate(W / 2, H * 0.52); g.rotate(cam.roll);
    const hy = f * Math.tan(cam.pitch); // the horizon's screen height
    const D = Math.hypot(W, H);
    // sky: the last of the dusk low down, night above
    const sky = g.createLinearGradient(0, hy - H * 0.9, 0, hy);
    sky.addColorStop(0, '#070c16'); sky.addColorStop(0.55, '#131d35'); sky.addColorStop(0.82, '#3a3552'); sky.addColorStop(0.94, '#8a5a5c'); sky.addColorStop(1, '#d08a5c');
    g.fillStyle = sky; g.fillRect(-D, hy - D, 2 * D, D + 1);
    // the town's light on the haze, low over the horizon
    const glow = g.createLinearGradient(0, hy - H * 0.12, 0, hy + 4);
    glow.addColorStop(0, 'rgba(255,150,80,0)'); glow.addColorStop(1, 'rgba(255,150,80,.16)');
    g.fillStyle = glow; g.fillRect(-D, hy - H * 0.12, 2 * D, H * 0.12 + 4);
    // stars
    for (const [sx, sy, sz, ph] of this.stars) {
      const y = hy - 30 * dpr - sy * H * 0.85, a = Math.min(1, (hy - y) / (H * 0.35)) * (0.55 + 0.45 * Math.sin(t * 1.3 + ph));
      g.fillStyle = `rgba(220,230,255,${(a * 0.8).toFixed(3)})`; g.fillRect(sx * D * 0.6, y, sz * dpr, sz * dpr);
    }
    // ground, with haze at the horizon
    const gr = g.createLinearGradient(0, hy, 0, hy + H * 0.6);
    gr.addColorStop(0, '#2a2433'); gr.addColorStop(0.05, '#121722'); gr.addColorStop(1, '#06090d');
    g.fillStyle = gr; g.fillRect(-D, hy, 2 * D, D);
    // the ridge line, far away against the glow
    g.fillStyle = '#0d1119';
    g.beginPath(); g.moveTo(-D, hy + 2);
    this.ridge.forEach((h, i) => g.lineTo(-D + (i / (this.ridge.length - 1)) * 2 * D, hy - h * f));
    g.lineTo(D, hy + 2); g.closePath(); g.fill();
    // a faint runway surface
    const corners = [[-23, 0], [23, 0], [23, RWY], [-23, RWY]].map(([x, z]) => this.proj(x, 0, z, cam, f, cp, sp)).filter(Boolean);
    if (corners.length === 4) {
      g.fillStyle = 'rgba(70,74,84,.18)'; g.beginPath(); corners.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath(); g.fill();
    }

    // lights
    g.globalCompositeOperation = 'lighter';
    const flashT = (t * 2) % 1, beacon = (t * 0.4) % 1;
    const angle = Math.atan2(cam.y - 0.9, AIM - cam.z) / DEG;
    const batch = {};
    const light = (x, y, z, col, size, bright) => {
      const s = this.proj(x, y, z, cam, f, cp, sp); if (!s) return;
      const dist = s[2];
      const haze = Math.exp(-dist / 26000);
      const r = Math.max(0.6 * dpr, size * f / dist);
      const a = Math.min(1, bright * haze);
      if (a < 0.02) return;
      if (r < 1.4 * dpr && bright <= 1) {
        // small points are batched by colour and brightness, and filled together below
        const q = Math.max(1, r * 1.3), key = col + Math.min(3, Math.floor(a * 4));
        (batch[key] ??= new Path2D()).rect(s[0] - q / 2, s[1] - q / 2, q, q);
        return;
      }
      // the glow grows more slowly than the lamp as it gets close, like a real lens
      const R = Math.min(3.2 * r, 4 * dpr + 1.6 * r, 34 * dpr) * (bright > 1 ? 2.2 : 1);
      g.globalAlpha = a; g.drawImage(this.sprites[col], s[0] - R, s[1] - R, 2 * R, 2 * R);
    };
    // the orange glow over each part of town
    for (const q of this.glows) {
      const s = this.proj(q.x, 30, q.z, cam, f, cp, sp); if (!s) continue;
      const rx = q.r * f / s[2]; if (rx < 2) continue;
      const ry = Math.max(rx * 0.12, rx * Math.abs(cam.y - 30) / s[2]);
      g.globalAlpha = q.a * Math.exp(-s[2] / 30000);
      g.drawImage(this.sprites.sodium, s[0] - rx, s[1] - ry, 2 * rx, 2 * ry);
    }
    for (const L of this.lights) {
      let col = L.col, bright = 1, size = L.size;
      if (L.kind === 1) { // sequenced flashers: one flash runs to the threshold twice a second
        const d = flashT - L.k * 0.9;
        if (still || d < 0 || d > 0.07) continue;
        bright = 2.4; size = 2.2;
      } else if (L.kind === 2) col = angle > L.k ? 'white' : 'red';
      else if (L.kind === 3) { if (still) continue; const ph = beacon < 0.5 ? beacon : beacon - 0.5; if (ph > 0.06) continue; col = beacon < 0.5 ? 'green' : 'white'; bright = 2; size = 2.2; }
      else if (L.kind === 4) bright = 0.65 + 0.35 * Math.sin(t * 2 + L.k * 5) ** 2;
      light(L.x, L.y, L.z, col, size, bright);
    }
    for (const c of this.cars) {
      const s = ((c.off + c.dir * c.v * t) % 30000 + 30000) % 30000 - 15000;
      const lane = c.dir * 6, col = c.dir > 0 ? 'white' : 'tail';
      if (c.road === 0) light(s, 1, -3200 + lane, col, 0.9, 0.9);
      else light(2600 + lane, 1, s + 6000, col, 0.9, 0.9);
    }
    for (const [key, path] of Object.entries(batch)) {
      g.globalAlpha = (+key.slice(-1) + 0.6) / 4; g.fillStyle = this.fill[key.slice(0, -1)]; g.fill(path);
    }
    g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
    // a little vignette
    g.setTransform(1, 0, 0, 1, 0, 0);
    const v = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) * 0.62);
    v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,.55)');
    g.fillStyle = v; g.fillRect(0, 0, W, H);
    return cam;
  }
  // world -> screen (in the rotated frame centred on the screen); null behind the eye
  proj(x, y, z, cam, f, cp, sp) {
    const dx = x - cam.x, dy = y - cam.y, dz = z - cam.z;
    const yc = dy * cp - dz * sp, zc = dy * sp + dz * cp;
    if (zc < 2) return null;
    return [f * dx / zc, -f * yc / zc, zc];
  }
}
