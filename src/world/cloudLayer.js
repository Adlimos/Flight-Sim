// Cloud layers drawn as a screen-space pass. For each pixel, the view ray is intersected with the
// cloud base (when the camera is below the layer) or with its tops (when above). The pattern there
// is domain-warped fractal noise on a kilometre grid that drifts with the wind, and coverage
// (FEW..OVC) sets how much of it is cloud. A hit beyond the scene depth (terrain, aircraft) is
// hidden, so the clouds sit in the scene correctly from below, from above and at the horizon,
// whatever the camera does. From below: grey, darker where thick; from above: white, shaded on the
// side away from the sun. Far away the deck blends into a band at the horizon instead of
// shimmering. Inside a layer the weather's own whiteout takes over.
import * as Cesium from 'cesium';

const SRC = `
uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
in vec2 v_textureCoordinates;
uniform vec3 camRel;      // camera minus the pattern's centre, world axes (m)
uniform vec3 upW;
uniform vec3 eastW;
uniform vec3 northW;
uniform float camAlt;     // m
uniform vec2 origin;      // pattern km at the centre
uniform vec2 drift;       // km
uniform vec4 lay0;        // base m, top m, cover 0..1, on
uniform vec4 lay1;
uniform vec4 lay2;
uniform vec2 sun;         // horizontal direction to the sun (east, north)
uniform float light;
uniform float storm;
uniform vec3 haze;
uniform float pix;        // radians per pixel

float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), u.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), u.x), u.y);
}
// fbm whose finer octaves fade out when they are smaller than a pixel (fp: pixel size in km)
float fbm(vec2 p, float fp, float scale) {
  float a = 0.5, s = 0.0, norm = 0.0, f = scale;
  mat2 r = mat2(0.8, -0.6, 0.6, 0.8);
  for (int i = 0; i < 6; i++) {
    float w = smoothstep(1.2, 3.0, 1.0 / (f * fp));
    s += a * mix(0.5, vnoise(p), w); norm += a;
    p = r * p * 2.03 + 17.1; f *= 2.03; a *= 0.5;
  }
  return s / norm;
}
float field(vec2 p, float fp) {
  vec2 q = vec2(fbm(p * 0.22, fp, 0.22), fbm(p * 0.22 + vec2(5.2, 1.3), fp, 0.22));
  return fbm(p * 0.45 + q * 1.6, fp, 0.45);
}
// distance along the ray to the height h above the earth's sphere: along the ray, the height is
// camAlt + s t + k t^2 (the ground curves away). Roots in their numerically stable forms.
float hitAt(float h, float s, float k, bool below) {
  float c = camAlt - h;
  float disc = s * s - 4.0 * k * c;
  if (disc < 0.0) return -1.0;
  float sq = sqrt(disc);
  if (below) return s >= 0.0 ? -2.0 * c / max(sq + s, 1e-12) : (sq - s) / (2.0 * k);
  return s < 0.0 ? 2.0 * c / (sq - s) : -1.0;
}
// one layer: rgb and alpha at the ray's hit, or alpha 0
vec4 layer(vec4 L, vec3 dir, float s, float k, float sceneT, out float tOut) {
  tOut = -1.0;
  if (L.w < 0.5) return vec4(0.0);
  bool below = camAlt < L.x;
  bool above = camAlt > L.y;
  if (!below && !above) return vec4(0.0);
  float t = hitAt(below ? L.x : L.y, s, k, below);
  if (t <= 0.0 || t > sceneT || t > 160000.0) return vec4(0.0);
  tOut = t;
  vec3 q = camRel + dir * t;
  vec2 p = origin + vec2(dot(q, eastW), dot(q, northW)) / 1000.0 + drift;
  float as = max(abs(s), 0.02);
  float fp = t * pix / as / 1000.0;           // pixel footprint on the layer (km)
  float cover = L.z;
  float n = field(p, fp);
  float lo = 0.78 - cover * 0.5;
  float d = smoothstep(lo, lo + 0.2, n);
  if (cover > 0.97) d = max(d, 0.9 + 0.1 * smoothstep(0.3, 0.7, n));
  // towards the horizon the deck becomes an even band of its average cover
  float far = smoothstep(25000.0, 110000.0, t) + (1.0 - smoothstep(0.0, 0.07, abs(s)));
  d = mix(d, cover * 0.9, clamp(far, 0.0, 1.0));
  // light: compare with the noise a little towards the sun
  float tt = field(p + sun * 0.35, fp * 1.5);
  float lit = clamp(0.5 + (n - tt) * 3.5, 0.0, 1.0);
  vec3 col;
  if (below) {
    float thick = smoothstep(0.0, 1.0, d) * (0.55 + 0.45 * cover);
    col = mix(vec3(0.95, 0.96, 0.98), vec3(0.55, 0.58, 0.63), thick);
    col *= 0.92 + 0.12 * lit;
    col = mix(col, col * vec3(0.52, 0.54, 0.6), storm);
  } else {
    col = mix(vec3(0.74, 0.77, 0.82), vec3(1.0, 0.995, 0.98), 0.5 + 0.5 * lit);
  }
  col *= light;
  // aerial perspective
  col = mix(col, haze, smoothstep(4000.0, 120000.0, t) * 0.7);
  float a = d * (1.0 - smoothstep(120000.0, 160000.0, t));
  return vec4(col, clamp(a, 0.0, 1.0));
}
void main() {
  vec4 color = texture(colorTexture, v_textureCoordinates);
  // view ray
  vec4 ndc = vec4(v_textureCoordinates * 2.0 - 1.0, 1.0, 1.0);
  vec4 ecf = czm_inverseProjection * ndc;
  vec3 dirEC = normalize(ecf.xyz / ecf.w);
  vec3 dir = normalize((czm_inverseView * vec4(dirEC, 0.0)).xyz);
  // scene distance along it (the sky is "infinitely" far)
  // the raw (logarithmic) depth goes straight to czm_windowToEyeCoordinates, which undoes it itself:
  // undoing it twice put everything near (the aircraft above all) far beyond the cloud deck
  float depth = texture(depthTexture, v_textureCoordinates).r;
  float sceneT = 1e9;
  if (depth > 0.0 && depth < 1.0) {
    vec4 pe = czm_windowToEyeCoordinates(gl_FragCoord.xy, depth);
    sceneT = length(pe.xyz / pe.w);
  }
  float s = dot(dir, upW);
  float k = max(1.0 - s * s, 1e-6) / (2.0 * 6371000.0);
  float t0, t1, t2;
  vec4 c0 = layer(lay0, dir, s, k, sceneT, t0);
  vec4 c1 = layer(lay1, dir, s, k, sceneT, t1);
  vec4 c2 = layer(lay2, dir, s, k, sceneT, t2);
  // blend the farthest first
  vec4 A = c0, B = c1, C = c2; float ta = t0, tb = t1, tc = t2;
  if (ta < tb) { vec4 x = A; A = B; B = x; float y = ta; ta = tb; tb = y; }
  if (tb < tc) { vec4 x = B; B = C; C = x; float y = tb; tb = tc; tc = y; }
  if (ta < tb) { vec4 x = A; A = B; B = x; float y = ta; ta = tb; tb = y; }
  vec3 rgb = color.rgb;
  rgb = mix(rgb, A.rgb, A.a);
  rgb = mix(rgb, B.rgb, B.a);
  rgb = mix(rgb, C.rgb, C.a);
  out_FragColor = vec4(rgb, color.a);
}`;

const COVER = { few: 0.22, sct: 0.45, bkn: 0.75, ovc: 1 };
const FT = 0.3048, R = 6371000;
const C3 = Cesium.Cartesian3;

export class CloudLayers {
  constructor(scene) {
    this.scene = scene; this.time = 0; this.center = null;
    const z4 = () => new Cesium.Cartesian4(0, 0, 0, 0);
    this.u = {
      camRel: new C3(), upW: new C3(0, 0, 1), eastW: new C3(1, 0, 0), northW: new C3(0, 1, 0), camAlt: 0,
      origin: new Cesium.Cartesian2(), drift: new Cesium.Cartesian2(), lay0: z4(), lay1: z4(), lay2: z4(),
      sun: new Cesium.Cartesian2(0, 1), light: 1, storm: 0, haze: new C3(0.78, 0.83, 0.9), pix: 0.001,
    };
    const u = this.u;
    // uniforms are read through functions so the values set each frame are used
    const uniforms = {};
    for (const k of Object.keys(u)) uniforms[k] = () => u[k];
    this.stage = scene.postProcessStages.add(new Cesium.PostProcessStage({ name: 'cloudLayers', fragmentShader: SRC, uniforms }));
    this.stage.enabled = false;
  }
  // layers: weather cloud layers; cam: { lat, lon (rad), altM }; env: { light 0..1, sunAz rad, windDir deg, windKt, storm }
  update(dt, layers, cam, env) {
    this.time += dt;
    const u = this.u, ls = (layers || []).filter(l => COVER[l.cover]).slice(0, 3);
    this.stage.enabled = ls.length > 0;
    if (!ls.length) return;
    const camera = this.scene.camera, pos = camera.positionWC;
    // the pattern's frame: east/north at a centre that moves only when the camera has gone far
    if (!this.center || C3.distance(pos, this.center.p) > 60000) {
      const p = C3.clone(pos), carto = Cesium.Cartographic.fromCartesian(p);
      const enu = Cesium.Transforms.eastNorthUpToFixedFrame(p);
      this.center = {
        p, e: C3.normalize(new C3(enu[0], enu[1], enu[2]), new C3()), n: C3.normalize(new C3(enu[4], enu[5], enu[6]), new C3()),
        // kilometres on a grid that wraps every 2000 km
        o: new Cesium.Cartesian2((carto.longitude * R * Math.cos(carto.latitude) / 1000) % 2000, (carto.latitude * R / 1000) % 2000),
      };
    }
    C3.subtract(pos, this.center.p, u.camRel);
    C3.normalize(pos, u.upW);
    u.eastW = this.center.e; u.northW = this.center.n; u.origin = this.center.o;
    u.camAlt = cam.altM;
    ls.forEach((l, i) => {
      const base = l.baseFt * FT, top = base + Math.max(60, Math.min((l.topsFt - l.baseFt) * FT, 2500));
      const v = u['lay' + i]; v.x = base; v.y = top; v.z = COVER[l.cover]; v.w = 1;
    });
    for (let i = ls.length; i < 3; i++) u['lay' + i].w = 0;
    // wind drift (km): the pattern moves downwind
    const w = (env.windKt || 0) * 0.000514 * this.time, to = ((env.windDir || 0) + 180) * Math.PI / 180;
    u.drift.x = -Math.sin(to) * w; u.drift.y = -Math.cos(to) * w;
    u.sun.x = Math.sin(env.sunAz || 0); u.sun.y = Math.cos(env.sunAz || 0);
    u.light = env.light ?? 1; u.storm = env.storm ? 1 : 0;
    const L = u.light; u.haze.x = 0.74 * L; u.haze.y = 0.8 * L; u.haze.z = 0.88 * L;
    const fov = camera.frustum.fovy ?? camera.frustum.fov ?? 1;
    u.pix = fov / Math.max(1, this.scene.canvas.clientHeight);
  }
  destroy() { this.scene.postProcessStages.remove(this.stage); }
}
