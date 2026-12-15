// Weather: wind with altitude, gusts, turbulence, visibility, cloud layers, precipitation,
// temperature and pressure. Produces the wind vector the flight model flies through and
// drives the visual effects (fog post-process, cloud billboards, rain/snow).
import * as Cesium from 'cesium';
import { CloudLayers } from '../world/cloudLayer.js';
import { DEG, FT, KT, clamp, rng, fromLocal, toLocal } from '../sim/math.js';

export const PRESETS = {
  clear: { name: 'Clear skies', windDir: 270, windKt: 5, gustKt: 0, turb: 0, visKm: 60, clouds: [], precip: 'none', tempC: 15, qnh: 1013, rwy: 'dry' },
  fair: { name: 'Fair weather cumulus', windDir: 240, windKt: 10, gustKt: 0, turb: 0.15, visKm: 40, clouds: [{ cover: 'few', baseFt: 4500, topsFt: 6500 }, { cover: 'sct', baseFt: 6500, topsFt: 8500 }], precip: 'none', tempC: 22, qnh: 1018, rwy: 'dry' },
  overcast: { name: 'Low overcast', windDir: 200, windKt: 14, gustKt: 6, turb: 0.3, visKm: 8, clouds: [{ cover: 'bkn', baseFt: 1400, topsFt: 3200 }, { cover: 'ovc', baseFt: 3200, topsFt: 6000 }], precip: 'none', tempC: 11, qnh: 1006, rwy: 'dry' },
  rain: { name: 'Rain and gusts', windDir: 190, windKt: 18, gustKt: 12, turb: 0.5, visKm: 4, clouds: [{ cover: 'ovc', baseFt: 900, topsFt: 9000 }], precip: 'rain', tempC: 9, qnh: 998, rwy: 'wet' },
  storm: { name: 'Thunderstorm', windDir: 230, windKt: 25, gustKt: 20, turb: 0.9, visKm: 2, clouds: [{ cover: 'ovc', baseFt: 700, topsFt: 30000 }], precip: 'storm', tempC: 18, qnh: 991, rwy: 'wet' },
  fog: { name: 'Dense fog', windDir: 0, windKt: 0, gustKt: 0, turb: 0, visKm: 0.25, clouds: [{ cover: 'ovc', baseFt: 200, topsFt: 900 }], precip: 'none', tempC: 6, qnh: 1022, rwy: 'wet' },
  snow: { name: 'Snow', windDir: 330, windKt: 12, gustKt: 5, turb: 0.25, visKm: 1.5, clouds: [{ cover: 'ovc', baseFt: 1500, topsFt: 7000 }], precip: 'snow', tempC: -6, qnh: 1009, rwy: 'snow' },
};
export const COVER = { few: 0.18, sct: 0.4, bkn: 0.7, ovc: 1 };
export const RWY_MU = { dry: 1, wet: 0.62, snow: 0.35, ice: 0.15 };

export class Weather {
  constructor(cfg) { this.set(cfg || PRESETS.clear); this.t = 0; this.R = rng(7); this.turbState = [0, 0, 0, 0, 0, 0]; this.gust = 0; this.gustT = 0; }
  set(cfg) { this.cfg = JSON.parse(JSON.stringify(cfg)); this.cfg.clouds ??= []; }
  get mu() { return RWY_MU[this.cfg.rwy] ?? 1; }
  get isaDev() { return this.cfg.tempC - 15; }
  get qnhPa() { return this.cfg.qnh * 100; }

  // mean wind (m/s, NED, the direction the air moves) at a height above ground
  meanWind(altFt, aglFt) {
    const c = this.cfg;
    // boundary layer: power law near the ground, veering and strengthening with height
    const surf = c.windKt * KT;
    const bl = aglFt < 2000 ? Math.pow(Math.max(aglFt, 10) / 33, 0.14) : Math.pow(2000 / 33, 0.14);
    const aloft = 1 + clamp((altFt - 3000) / 30000, 0, 1) * (c.aloftMul ?? 2.2);
    const spd = surf * Math.min(bl, 1.6) * (aglFt > 2000 ? aloft : 1) + (altFt > 10000 ? (c.jetKt ?? 30) * KT * clamp((altFt - 10000) / 25000, 0, 1) : 0);
    const dir = (c.windDir + clamp(aglFt / 2000, 0, 1) * 20) * DEG;
    return [-spd * Math.cos(dir), -spd * Math.sin(dir), 0];
  }
  inCloud(altFt) {
    for (const l of this.cfg.clouds) if (altFt > l.baseFt && altFt < l.topsFt) return COVER[l.cover] || 0;
    return 0;
  }
  // total wind including gusts and turbulence. tas for the turbulence length scale.
  wind(dt, altFt, aglFt, tas) {
    this.t += dt;
    const c = this.cfg, R = this.R;
    const mean = this.meanWind(altFt, aglFt);
    // discrete gusts: random gust events of the configured strength along the mean wind
    if (c.gustKt > 0) {
      this.gustT -= dt;
      if (this.gustT <= 0) { this.gustTarget = R() * c.gustKt * KT; this.gustT = 2 + R() * 6; }
      this.gust += ((this.gustTarget || 0) - this.gust) * Math.min(1, dt * 0.8);
    } else this.gust = 0;
    const mspd = Math.hypot(mean[0], mean[1]) || 1;
    let w = [mean[0] + mean[0] / mspd * this.gust, mean[1] + mean[1] / mspd * this.gust, 0];
    // turbulence: first-order filtered noise (Dryden-like), stronger near the ground and in cloud / storms
    const cloud = this.inCloud(altFt);
    const intensity = c.turb * (aglFt < 3000 ? 1 : 0.6) + cloud * (c.precip === 'storm' ? 0.8 : 0.15) + (c.windKt > 15 && aglFt < 1500 ? (c.windKt - 15) * 0.02 : 0);
    if (intensity > 0) {
      const sigma = intensity * 3.2; // m/s
      const Lu = aglFt < 1000 ? Math.max(aglFt * FT, 30) : 530;
      const a = Math.min(1, Math.max(tas, 30) * dt / Lu);
      const s = this.turbState;
      for (let i = 0; i < 3; i++) {
        s[i] += (Math.sqrt(2 / a) * sigma * (R() * 2 - 1) * 0.58 - s[i]) * a;
        s[i + 3] += (s[i] - s[i + 3]) * a; // smoothing for a more natural feel
      }
      w = [w[0] + s[3], w[1] + s[4], w[2] + s[5] * (aglFt < 200 ? aglFt / 200 : 1) * 0.8];
    }
    return w;
  }
  metar(ident) {
    const c = this.cfg;
    const wind = c.windKt < 1 ? '00000KT' : `${String(Math.round(c.windDir / 10) * 10 || 360).padStart(3, '0')}${String(Math.round(c.windKt)).padStart(2, '0')}${c.gustKt > 0 ? 'G' + Math.round(c.windKt + c.gustKt) : ''}KT`;
    const vis = c.visKm >= 10 ? '9999' : String(Math.round(c.visKm * 1000 / 100) * 100).padStart(4, '0');
    const wx = c.precip === 'rain' ? ' RA' : c.precip === 'storm' ? ' +TSRA' : c.precip === 'snow' ? ' SN' : c.visKm < 1 ? ' FG' : c.visKm < 5 ? ' BR' : '';
    const cl = c.clouds.length ? c.clouds.map(l => l.cover.toUpperCase() + String(Math.round(l.baseFt / 100)).padStart(3, '0') + (c.precip === 'storm' && l === c.clouds[0] ? 'CB' : '')).join(' ') : 'SKC';
    const t = Math.round(c.tempC), dp = Math.round(c.tempC - (c.visKm < 5 ? 1 : 6));
    const tt = v => (v < 0 ? 'M' : '') + String(Math.abs(v)).padStart(2, '0');
    return `${ident} ${wind} ${vis}${wx} ${cl} ${tt(t)}/${tt(dp)} Q${Math.round(c.qnh)}`;
  }
  // spoken form used by ATIS / ATC
  spokenWind() {
    const c = this.cfg;
    if (c.windKt < 2) return 'wind calm';
    return `wind ${String(Math.round(c.windDir / 10) * 10 || 360).padStart(3, '0')} at ${Math.round(c.windKt)}${c.gustKt > 0 ? ', gusting ' + Math.round(c.windKt + c.gustKt) : ''}`;
  }
}

// ------------------------------------------------------------------ visuals
// Distance fog. The sky test reads the raw depth buffer: the cleared value is exactly 1.0 there, whereas
// czm_readDepth() pushes it through exp2/log2 and lands a hair either side of 1.0 depending on the frame's
// near/far planes, which made the whole sky flash between clear and fogged. Distance comes from
// czm_windowToEyeCoordinates, which understands the logarithmic depth buffer.
const FOG_GLSL = `
uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
uniform float visibility;
uniform float skyFog;
uniform float horizonFog;
uniform float amount;
uniform vec3 fogColor;
uniform vec3 upEC;
uniform float cloudFog;
in vec2 v_textureCoordinates;
void main() {
  vec4 color = texture(colorTexture, v_textureCoordinates);
  float raw = texture(depthTexture, v_textureCoordinates).r;
  float f;
  if (raw >= 1.0) {
    // sky: haze thickens towards the horizon so it meets the fogged ground without a seam
    vec2 xy = 2.0 * v_textureCoordinates - vec2(1.0);
    vec4 p = czm_inverseProjection * vec4(xy, 0.0, 1.0);
    float s = dot(normalize(p.xyz / p.w), upEC);
    f = mix(max(horizonFog, skyFog), skyFog, smoothstep(-0.03, 0.14, s));
  } else {
    vec4 posEC = czm_windowToEyeCoordinates(gl_FragCoord.xy, raw);
    float d = length(posEC.xyz / posEC.w);
    f = 1.0 - exp(-3.0 * d / visibility);
  }
  f = max(f * amount, cloudFog);
  out_FragColor = vec4(mix(color.rgb, fogColor, clamp(f, 0.0, 1.0)), color.a);
}`;

const PRECIP_GLSL = `
uniform sampler2D colorTexture;
uniform float time;
uniform float amount;
uniform float snow;
uniform vec2 drift;
in vec2 v_textureCoordinates;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  vec4 color = texture(colorTexture, v_textureCoordinates);
  vec2 uv = v_textureCoordinates;
  float a = 0.0;
  for (int layer = 0; layer < 3; layer++) {
    float s = 1.0 + float(layer) * 0.7;
    if (snow > 0.5) {
      vec2 p = uv * vec2(28.0, 16.0) * s + vec2(drift.x * time * 0.3 + sin(time * 0.7 + float(layer)) * 0.4, time * (1.2 + float(layer) * 0.3));
      vec2 cell = floor(p); vec2 f = fract(p) - 0.5;
      float h = hash(cell + float(layer) * 17.0);
      vec2 o = vec2(hash(cell + 3.1), hash(cell + 7.7)) - 0.5;
      float d = length(f - o * 0.6);
      a += step(1.0 - amount * 0.9, h) * smoothstep(0.09 / s, 0.0, d) * 0.9;
    } else {
      vec2 p = uv * vec2(90.0, 3.0) * s + vec2(drift.x * time * 0.6, time * (7.0 + float(layer) * 2.0));
      p.x += uv.y * drift.x * 3.0;
      vec2 cell = floor(p); vec2 f = fract(p);
      float h = hash(cell + float(layer) * 31.0);
      float streak = smoothstep(0.035, 0.0, abs(f.x - 0.5)) * smoothstep(0.0, 0.3, f.y) * smoothstep(1.0, 0.7, f.y);
      a += step(1.0 - amount * 0.35, h) * streak * 0.45;
    }
  }
  out_FragColor = vec4(mix(color.rgb, vec3(0.85, 0.88, 0.92), clamp(a, 0.0, 0.8)), color.a);
}`;

export class WeatherVisuals {
  constructor(viewer, weather) {
    this.viewer = viewer; this.w = weather; this.scene = viewer.scene;
    const stages = this.scene.postProcessStages;
    this.fogU = { visibility: 60000, skyFog: 0, horizonFog: 0, amount: 1, fogColor: new Cesium.Cartesian3(0.7, 0.74, 0.78), upEC: new Cesium.Cartesian3(0, 1, 0), cloudFog: 0 };
    this.fog = stages.add(new Cesium.PostProcessStage({ fragmentShader: FOG_GLSL, uniforms: this.fogU }));
    this.preU = { time: 0, amount: 0, snow: 0, drift: new Cesium.Cartesian2(0, 0) };
    this.precip = stages.add(new Cesium.PostProcessStage({ fragmentShader: PRECIP_GLSL, uniforms: this.preU }));
    // billboard puff clouds: a soft sprite drawn once, many camera-facing puffs per cloud
    this.clouds = this.scene.primitives.add(new Cesium.BillboardCollection({ blendOption: Cesium.BlendOption.TRANSLUCENT }));
    this.puff = puffSprite().toDataURL();
    // cloud layers: procedural sheets (the puffs above are no longer drawn)
    this.layers = new CloudLayers(this.scene);
    this.cells = new Map();
    this.cellSize = 6000;
    this.flash = 0;
  }
  rebuild() { for (const c of this.cells.values()) for (const cl of c) this.clouds.remove(cl); this.cells.clear(); }
  // camera geodetic position, sun elevation in degrees, inside-cockpit flag
  update(dt, camLat, camLon, camAltM, groundM, sunElev, inside) {
    const c = this.w.cfg;
    const altFt = camAltM / FT;
    const day = clamp((sunElev + 6) / 16, 0, 1);
    const grey = c.clouds.some(l => l.cover === 'ovc' || l.cover === 'bkn') ? 0.82 : 1;
    const base = [0.68 * grey, 0.72 * grey, 0.77 * grey];
    const b = 0.08 + 0.92 * day;
    this.fogU.fogColor = new Cesium.Cartesian3(base[0] * b, base[1] * b, base[2] * b);
    // visibility (metres): near the ground the configured value, clearing above the haze layer / cloud tops
    const topFt = Math.max(0, ...c.clouds.filter(l => l.cover === 'ovc' || l.cover === 'bkn').map(l => l.topsFt));
    let vis = c.visKm * 1000;
    const hazeTop = Math.max(topFt, 3000 + groundM / FT);
    if (altFt > hazeTop) vis = Math.max(vis, Math.min(150000, vis * (1 + (altFt - hazeTop) / 800)));
    // below an overcast layer, the sky is the cloud base
    const ovcBelow = c.clouds.some(l => (l.cover === 'ovc' || l.cover === 'bkn') && l.baseFt > altFt);
    const ovcAbove = c.clouds.some(l => l.cover === 'ovc' && l.topsFt < altFt);
    // targets, eased towards below so crossing a layer boundary or the haze top never snaps the picture
    const tg = { visibility: Math.max(vis, 50), skyFog: ovcBelow ? 0.92 : clamp(1 - vis / 40000, 0, 0.95) };
    // inside a solid layer: white-out, faded in over the outer 150 ft of the layer
    let inC = 0;
    for (const l of c.clouds) if ((COVER[l.cover] || 0) >= 0.99) inC = Math.max(inC, clamp(Math.min(altFt - l.baseFt, l.topsFt - altFt) / 150, 0, 1));
    tg.cloudFog = inC * 0.97;
    // fair weather: fade the haze out between 60 and 110 km visibility rather than switching it off
    tg.amount = ovcBelow || ovcAbove ? 1 : clamp((110000 - vis) / 50000, 0, 1);
    if (ovcAbove) tg.visibility = 1200;
    // the sky right at the horizon carries the haze of the ground at the horizon distance
    const hAgl = Math.max(2, camAltM - groundM), Rn = 6371000;
    const dh = Math.max(20000, Math.sqrt(2 * Rn * hAgl + hAgl * hAgl));
    tg.horizonFog = ovcAbove ? 0 : 0.85 * (1 - Math.exp(-3 * dh / tg.visibility));
    const k = this.fogInit ? 1 - Math.exp(-Math.min(dt, 0.25) / 0.4) : 1;
    this.fogInit = true;
    for (const n in tg) this.fogU[n] += (tg[n] - this.fogU[n]) * k;
    const cam = this.scene.camera;
    const up = Cesium.Ellipsoid.WGS84.geodeticSurfaceNormal(cam.positionWC, new Cesium.Cartesian3());
    this.fogU.upEC = Cesium.Matrix4.multiplyByPointAsVector(cam.viewMatrix, up, this.fogU.upEC);
    this.fog.enabled = this.fogU.amount > 0.002 || this.fogU.cloudFog > 0.002;
    // a cloud deck under us: tint the ground like a cloud top
    if (ovcAbove) this.fogU.fogColor = new Cesium.Cartesian3(0.92 * b, 0.93 * b, 0.95 * b);
    // precipitation (only visible below the cloud base)
    const precipOn = c.precip !== 'none' && c.clouds.some(l => l.baseFt > altFt) && !ovcAbove;
    this.preU.time += dt;
    this.preU.amount = precipOn ? (c.precip === 'storm' ? 1 : c.precip === 'snow' ? 0.7 : 0.6) : 0;
    this.preU.snow = c.precip === 'snow' ? 1 : 0;
    this.preU.drift = new Cesium.Cartesian2(clamp(c.windKt / 25, 0, 1) * 0.3, 0);
    this.precip.enabled = precipOn;
    // lightning in storms
    if (c.precip === 'storm') {
      this.flash = Math.max(0, this.flash - dt * 4);
      if (Math.random() < dt * 0.05) this.flash = 1;
      if (this.flash > 0) { const f = this.flash; this.fogU.fogColor = new Cesium.Cartesian3(0.7 + f * 0.3, 0.72 + f * 0.3, 0.8 + f * 0.2); }
    }
    const storm = c.precip === 'storm';
    this.dayLight = Math.min(1, 0.16 + 0.9 * day) * (storm ? 0.75 : 1); // also lights the flight deck
    this.layers.update(dt, c.clouds, { lat: camLat, lon: camLon, altM: camAltM }, { light: this.dayLight, sunAz: this.sunAz ?? 2.4, windDir: c.windDir, windKt: c.windKt, storm });
  }
  updateClouds(lat, lon, groundM, day) {
    const c = this.w.cfg, S = this.cellSize;
    const key = JSON.stringify(c.clouds);
    if (key !== this.cloudKey) { this.cloudKey = key; this.rebuild(); }
    if (!c.clouds.length) return;
    // cells on a global grid around the camera
    const ci = Math.floor(lat * 6371000 / S), cj = Math.floor(lon * 6371000 * Math.cos(lat) / S);
    const want = new Set();
    const Rr = 4;
    for (let i = -Rr; i <= Rr; i++) for (let j = -Rr; j <= Rr; j++) {
      const k = `${ci + i},${cj + j}`; want.add(k);
      if (!this.cells.has(k)) { this.cells.set(k, this.makeCell(ci + i, cj + j)); this.dirty = true; }
    }
    for (const [k, list] of this.cells) if (!want.has(k)) { for (const cl of list) this.clouds.remove(cl); this.cells.delete(k); }
    const br = Math.min(1, 0.2 + 0.95 * day), storm = c.precip === 'storm' ? 0.6 : c.clouds.some(l => l.cover === 'ovc') ? 0.85 : 1;
    if (Math.abs((this.lastBr ?? -1) - br * storm) > 0.02 || this.dirty) {
      this.lastBr = br * storm; this.dirty = false;
      for (const list of this.cells.values()) for (const cl of list) { const v = br * storm * cl._shade; cl.color = new Cesium.Color(v, v, Math.min(1, v * 1.03), cl.color.alpha); }
    }
  }
  makeCell(i, j) {
    const c = this.w.cfg, S = this.cellSize, out = [];
    const R = rng(i * 7919 + j * 104729);
    const lat = (i + 0.5) * S / 6371000;
    const mPerLat = 1 / 6371000, mPerLon = 1 / (6371000 * Math.cos(lat));
    for (const l of c.clouds) {
      const cover = COVER[l.cover] || 0;
      const flat = l.cover === 'ovc' || l.cover === 'bkn';
      const nClouds = Math.round((flat ? 10 : 6) * cover + R() * 2);
      const thick = Math.min(l.topsFt - l.baseFt, flat ? 2500 : 5000) * FT;
      for (let k = 0; k < nClouds; k++) {
        const cla = (i + R()) * S, clo = (j + R()) * S;
        const w = flat ? 1500 + R() * 1500 : 500 + R() * 900;
        const puffs = flat ? 10 : 6 + Math.floor(R() * 5);
        for (let q = 0; q < puffs; q++) {
          const a = R() * Math.PI * 2, rr = Math.sqrt(R()) * w;
          const hFrac = flat ? R() * 0.6 : Math.pow(R(), 1.5);
          const h = l.baseFt * FT + thick * (flat ? 0.15 + hFrac * 0.5 : 0.25 + hFrac * 0.7);
          const size = (flat ? 900 + R() * 900 : (450 + R() * 500) * (1 - hFrac * 0.45)) * (thick < 600 ? 0.6 : 1);
          const b = this.clouds.add({
            position: Cesium.Cartesian3.fromRadians((clo + Math.sin(a) * rr) * mPerLon, (cla + Math.cos(a) * rr) * mPerLat, h),
            image: this.puff, width: size, height: size * (flat ? 0.55 : 0.8), sizeInMeters: true,
            color: new Cesium.Color(1, 1, 1, flat ? 0.85 : 0.9),
          });
          b._shade = 0.9 + 0.1 * hFrac; // darker bases, bright tops
          out.push(b);
        }
      }
    }
    return out;
  }
  destroy() {
    const st = this.scene.postProcessStages;
    st.remove(this.fog); st.remove(this.precip);
    this.scene.primitives.remove(this.clouds);
    this.layers.destroy();
  }
}

function puffSprite() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  const R = rng(3);
  // several overlapping soft blobs make an irregular puff
  for (let k = 0; k < 14; k++) {
    const x = 64 + (R() - 0.5) * 50, y = 64 + (R() - 0.5) * 34, r = 22 + R() * 26;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(255,255,255,0.7)'); gr.addColorStop(0.6, 'rgba(255,255,255,0.32)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
  }
  // shade the lower half slightly
  const sh = g.createLinearGradient(0, 30, 0, 110);
  sh.addColorStop(0, 'rgba(0,0,0,0)'); sh.addColorStop(1, 'rgba(90,100,115,0.22)');
  g.globalCompositeOperation = 'source-atop'; g.fillStyle = sh; g.fillRect(0, 0, 128, 128);
  return c;
}
