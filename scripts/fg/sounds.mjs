// Builds public/sounds/ from FlightGear aircraft sound sets (GPL v2):
//   A320-family (engines, cockpit, GPWS, effects), Beechcraft-King-Air (turboprop), c172p (piston).
// FG_SRC points at a folder holding A320-family/Sounds, KingAir and c172p/Sounds.
//   FG_SRC=/path/to/fg node scripts/fg/sounds.mjs
// Loops are crossfaded end-into-start, then stored with PAD seconds of their own tail before and
// head after, so the player can loop [PAD, PAD + len] seamlessly whatever padding the MP3
// decoder adds. One-shots are trimmed of silence. Everything becomes mono MP3.
import { spawnSync } from 'child_process';
import { mkdirSync, writeFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = process.env.FG_SRC;
if (!SRC) { console.error('set FG_SRC'); process.exit(1); }
const OUT = join(ROOT, 'public/sounds');
const RATE = 44100, PAD = 0.25, XFADE = 0.08;

const A = 'A320-family/Sounds/', E = A + 'SASA/CFM56B/external/', C = A + 'SASA/CFM56B/cockpit/', S = A + 'SASA/CFM56B/start/';
const K = 'KingAir/', P = 'c172p/Sounds/';
// [output name, source, loop?, kbps]
const LIST = [
  // jet engine, outside (FlightGear layer names; volumes and pitches follow its CFM56 curves)
  ['jet/x-idle', E + 'cfm-idle.wav', 1], ['jet/x-idle-rear', E + 'cfm-idleRear.wav', 1], ['jet/x-idle-dist', E + 'cfm-idleDist.wav', 1],
  ['jet/x-idle-close', E + 'cfm-idleClose.wav', 1], ['jet/x-spool', E + 'cfm-spool.wav', 1], ['jet/x-lowspool', E + 'cfm-lowspool.wav', 1],
  ['jet/x-buzz', E + 'cfm-buzz.wav', 1], ['jet/x-buzz-dist', E + 'cfm-buzzDist.wav', 1], ['jet/x-rumble', E + 'cfm-rumble.wav', 1],
  ['jet/x-rumble-dist', E + 'cfm-rumbleDist.wav', 1], ['jet/x-reverse', E + 'cfm-reverse.wav', 1], ['jet/x-windrush', E + 'cfm-windrush.wav', 1],
  ['jet/x-starter', E + 'cfm-starter.wav', 0], ['jet/x-startup', E + 'cfm-startup.wav', 0], ['jet/x-shutdown', E + 'cfm-shutdown.wav', 0],
  // jet engine, flight deck
  ['jet/c-idle', C + 'cfm-idle.wav', 1], ['jet/c-idle2', C + 'cfm-idle2.wav', 1], ['jet/c-lowspool', C + 'cfm-lowspool.wav', 1],
  ['jet/c-spool', C + 'cfm-spool.wav', 1], ['jet/c-hum', C + 'cfm-hum.wav', 1], ['jet/c-comb', C + 'cfm-comb.wav', 1],
  ['jet/c-comb-full', C + 'cfm-comb-full.wav', 1], ['jet/c-buzz', C + 'cfm-buzz.wav', 1], ['jet/c-reverse', C + 'cfm-reverse.wav', 1],
  ['jet/c-starter', S + 'A320_cockpit_starter.wav', 0], ['jet/c-startup', S + 'A320_cockpit_startup.wav', 0], ['jet/c-shutdown', S + 'A320_cockpit_shutdown.wav', 0],
  // turboprop and piston
  ['prop/tp-running', K + 'running.wav', 1], ['prop/tp-propeller', K + 'propeller.wav', 1], ['prop/tp-starter', K + 'starter.wav', 0], ['prop/tp-shutdown', K + 'shutdown.wav', 0],
  ['prop/p-engine', P + 'engine.wav', 1], ['prop/p-idle', P + 'engine-idle.wav', 1], ['prop/p-start', P + 'engine-start.wav', 0], ['prop/p-crank', P + 'engine-crank.wav', 0], ['prop/p-cut', P + 'engine-cut.wav', 0],
  // airframe and surroundings
  ['fx/apu', A + 'SASA/x320_apu.wav', 1], ['fx/aircond', A + 'SASA/A320_aircond.wav', 1], ['fx/cabin', A + 'SASA/A320_cabin.wav', 1],
  ['fx/wind-cockpit', A + 'SASA/wind_cockpit.wav', 1], ['fx/wind-cabin', A + 'SASA/wind_cabin.wav', 1],
  ['fx/roll', A + 'SASA/Roll.wav', 1], ['fx/roll-cockpit', A + 'SASA/Cockpit_Roll.wav', 1], ['fx/roll-light', P + 'tires-rolling-asphalt.wav', 1],
  ['fx/touch', A + 'SASA/Touch-Main.wav', 0], ['fx/screech', A + 'Effects/tires-screech-asphalt.wav', 0],
  ['fx/gear', A + 'SASA/A320_gear.wav', 0], ['fx/flap-motor', A + 'SASA/A320_flapmotor.wav', 1], ['fx/flap-lever', A + 'SASA/A320_flaplever.wav', 0], ['fx/flaps-light', P + 'flaps-motor.wav', 1],
  ['fx/pushback', A + 'Effects/pushback.wav', 1], ['fx/rain', A + 'Effects/rain.wav', 1], ['fx/rain-windshield', A + 'Effects/rain-windshield.wav', 1],
  ['fx/thunder1', A + 'Effects/thunder1.wav', 0], ['fx/thunder2', A + 'Effects/thunder2.wav', 0], ['fx/thunder3', A + 'Effects/thunder3.wav', 0],
  ['fx/ptu', A + 'Hydraulic/airbus_ptu.wav', 1], ['fx/pack-in', A + 'SASA/Pack-In.wav', 0], ['fx/pack-out', A + 'SASA/Pack-Out.wav', 0],
  ['fx/crash', P + 'crash.wav', 0], ['fx/stall-horn', P + 'stall2.wav', 1],
  // flight deck
  ['ck/click', A + 'Cockpit/click.wav', 0], ['ck/button', A + 'Cockpit/button.wav', 0], ['ck/switch', A + 'Cockpit/switch.wav', 0], ['ck/knob', A + 'Cockpit/knob.wav', 0],
  ['ck/pushbutton', A + 'Cockpit/pushbutton.wav', 0], ['ck/detent', A + 'Cockpit/detenta.wav', 0], ['ck/chime', A + 'Cockpit/chime.wav', 0],
  ['ck/cabin-chime', A + 'Cockpit/cabin-chime.wav', 0], ['ck/cavalry', A + 'Cockpit/cavalry-charge-once.wav', 0], ['ck/crc', A + 'Cockpit/crc.wav', 1],
  ['ck/cricket', A + 'Cockpit/cricket.wav', 0], ['ck/c-chord', A + 'Cockpit/c-chord.wav', 0], ['ck/stall', A + 'Cockpit/stall_voice.wav', 0],
  ['ck/relay', A + 'Cockpit/relay-apu.wav', 0], ['ck/ga-click', P + 'click.wav', 0], ['ck/ap-off-ga', P + 'kap140-disengage.wav', 0],
  // GPWS voice
  ...['2500', '1000', '500', '400', '300', '200', '100', '50', '40', '30', '20', '10', '5', '100-above', 'minimum', 'retard', 'sink-rate', 'pull-up', 'terrain',
    'too-low-gear', 'too-low-flaps', 'too-low-terrain', 'dont-sink', 'glideslope'].map(n => ['gpws/' + n, A + 'GPWS/' + n + '.wav', 0]),
];

function decode(file) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
  if (r.status) throw new Error(r.stderr.toString());
  const b = r.stdout; return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4).slice();
}
function encode(x, file, kbps) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'f32le', '-ar', String(RATE), '-ac', '1', '-i', '-', '-c:a', 'libmp3lame', '-b:a', kbps + 'k', file], { input: Buffer.from(x.buffer) });
  if (r.status) throw new Error(r.stderr.toString());
}
function trimSilence(x) {
  const th = 0.002;
  let a = 0, b = x.length - 1;
  while (a < b && Math.abs(x[a]) < th) a++;
  while (b > a && Math.abs(x[b]) < th) b--;
  a = Math.max(0, a - 220); b = Math.min(x.length - 1, b + 2200);
  return x.slice(a, b + 1);
}
// crossfade the last XFADE seconds into the first ones (equal power): a loop of len - n samples
function makeLoop(x) {
  const n = Math.min(Math.round(XFADE * RATE), Math.floor(x.length / 4)), len = x.length - n;
  const y = x.slice(0, len);
  for (let i = 0; i < n; i++) { const t = (i + 0.5) / n; y[i] = x[i] * Math.sin(t * Math.PI / 2) + x[len + i] * Math.cos(t * Math.PI / 2); }
  return y;
}

mkdirSync(OUT, { recursive: true });
const manifest = {};
let total = 0;
for (const [name, src, loop, kbps] of LIST) {
  const file = join(SRC, src);
  if (!existsSync(file)) { console.warn('missing', src); continue; }
  let x = decode(file);
  if (!x.length) { console.warn('empty', src); continue; }
  const out = join(OUT, name + '.mp3');
  mkdirSync(dirname(out), { recursive: true });
  if (loop) {
    const y = makeLoop(x), p = Math.min(Math.round(PAD * RATE), y.length);
    const z = new Float32Array(y.length + 2 * p);
    for (let i = 0; i < z.length; i++) z[i] = y[((i - p) % y.length + y.length) % y.length];
    encode(z, out, kbps || 112);
    manifest[name] = { loop: [p / RATE, y.length / RATE] };
  } else {
    x = trimSilence(x);
    encode(x, out, kbps || 96);
    manifest[name] = {};
  }
  total += spawnSync('stat', ['-c', '%s', out]).stdout.toString() * 1;
}
writeFileSync(join(OUT, 'sounds.json'), JSON.stringify(manifest));
console.log(Object.keys(manifest).length, 'sounds,', (total / 1e6).toFixed(1), 'MB');
