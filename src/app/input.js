// Keyboard, mouse and gamepad input. Continuous axes are smoothed; discrete actions are
// emitted as named commands so the same command set drives simple and advanced mode.
import { clamp } from '../sim/math.js';

// action -> keys (KeyboardEvent.code, optional modifiers as "Shift+", "Ctrl+")
export const BINDINGS = [
  { group: 'Flight controls', items: [
    ['pitchDown', 'Nose down', ['KeyW', 'ArrowUp', 'Numpad8']],
    ['pitchUp', 'Nose up', ['KeyS', 'ArrowDown', 'Numpad2']],
    ['rollLeft', 'Roll left', ['KeyA', 'ArrowLeft', 'Numpad4']],
    ['rollRight', 'Roll right', ['KeyD', 'ArrowRight', 'Numpad6']],
    ['yawLeft', 'Rudder left', ['KeyQ', 'Numpad0']],
    ['yawRight', 'Rudder right', ['KeyE', 'NumpadEnter']],
    ['center', 'Centre controls', ['Numpad5']],
    ['trimDown', 'Trim nose down', ['Home', 'Numpad7']],
    ['trimUp', 'Trim nose up', ['End', 'Numpad1']],
  ] },
  { group: 'Engines', items: [
    ['thrUp', 'Throttle up', ['Equal', 'PageUp', 'F3']],
    ['thrDown', 'Throttle down', ['Minus', 'PageDown', 'F2']],
    ['thrIdle', 'Throttle idle', ['F1']],
    ['thrFull', 'Throttle full', ['F4']],
    ['reverse', 'Reverse thrust (hold)', ['KeyR']],
    ['autostart', 'Start engines', ['Ctrl+KeyE']],
  ] },
  { group: 'Configuration', items: [
    ['flapsDown', 'Flaps down', ['KeyF', 'F7', 'BracketRight']],
    ['flapsUp', 'Flaps up', ['Shift+KeyF', 'F6', 'BracketLeft']],
    ['gear', 'Landing gear', ['KeyG']],
    ['spoilers', 'Speed brakes', ['Slash']],
    ['armSpoilers', 'Arm ground spoilers', ['Shift+Slash']],
    ['brakes', 'Wheel brakes (hold)', ['KeyB', 'Period']],
    ['parking', 'Parking brake', ['KeyP', 'Ctrl+Period']],
    ['pushback', 'Pushback (Q / E swing the tail, again to stop)', ['KeyU']],
    ['autobrake', 'Cycle autobrake', ['Shift+KeyB']],
    ['lights', 'Exterior lights', ['KeyL']],
  ] },
  { group: 'Autoflight', items: [
    ['ap', 'Autopilot on/off', ['KeyZ']],
    ['athr', 'Autothrottle on/off', ['KeyX']],
    ['appr', 'Arm approach (LOC + G/S)', ['Shift+KeyA']],
    ['lnav', 'Follow flight plan (LNAV)', ['Shift+KeyN']],
    ['vnav', 'Managed climb/descent (VNAV)', ['Shift+KeyV']],
    ['hdgSync', 'Heading to current', ['Shift+KeyH']],
  ] },
  { group: 'Views and windows', items: [
    ['camera', 'Next camera', ['KeyC']],
    ['cockpit', 'Cockpit view', ['Digit1']],
    ['chase', 'Chase view', ['Digit2']],
    ['tower', 'Tower view', ['Digit3']],
    ['flyby', 'Flyby view', ['Digit4']],
    ['panel', 'Show cockpit panels', ['Tab']],
    ['glass', 'Instrument panel overlay (cockpit view)', ['KeyI']],
    ['map', 'Map and flight plan', ['KeyM']],
    ['atc', 'ATC radio', ['KeyT']],
    ['hud', 'Hide HUD', ['KeyH']],
    ['pause', 'Pause', ['Pause', 'Shift+KeyP']],
    ['rate', 'Simulation rate', ['Ctrl+Equal']],
    ['menu', 'Main menu', ['Escape']],
    ['help', 'Key help', ['Shift+F1', 'KeyK']],
  ] },
];

const AXIS_KEYS = new Set(['pitchDown', 'pitchUp', 'rollLeft', 'rollRight', 'yawLeft', 'yawRight', 'thrUp', 'thrDown', 'trimDown', 'trimUp', 'brakes', 'reverse']);

export class Input {
  constructor() {
    this.down = new Set();         // held actions
    this.handlers = [];
    this.axes = { pitch: 0, roll: 0, yaw: 0 };
    this.mouseYoke = false; this.mouse = { x: 0, y: 0 };
    this.gamepad = null;
    this.enabled = true;
    this.map = new Map();
    for (const g of BINDINGS) for (const [act, , keys] of g.items) for (const k of keys) this.map.set(k, act);
    addEventListener('keydown', e => this.key(e, true));
    addEventListener('keyup', e => this.key(e, false));
    addEventListener('blur', () => this.down.clear());
    addEventListener('gamepadconnected', e => { this.gamepad = e.gamepad.index; this.emit('message', `Controller connected: ${e.gamepad.id.slice(0, 40)}`); });
  }
  on(fn) { this.handlers.push(fn); }
  emit(a, v) { for (const h of this.handlers) h(a, v); }
  key(e, isDown) {
    if (!this.enabled) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    const mods = (e.ctrlKey || e.metaKey ? 'Ctrl+' : '') + (e.shiftKey ? 'Shift+' : '');
    if (!isDown) {
      for (const [k, a] of this.map) if ((k === e.code || k.endsWith('+' + e.code)) && this.down.has(a)) { this.down.delete(a); if (a === 'reverse') this.emit('reverseOff', true); }
      return;
    }
    const act = this.map.get(mods + e.code) ?? this.map.get(e.code);
    if (!act) return;
    e.preventDefault();
    if (AXIS_KEYS.has(act)) this.down.add(act);
    if (!e.repeat) this.emit(act, true);
  }
  // integrate keyboard axes; returns { pitch, roll, yaw, thrRate, trimRate, brake, gp }
  poll(dt) {
    const d = this.down, a = this.axes;
    const k = (pos, neg, cur, rate = 2.2, ret = 3.5) => {
      const tgt = (d.has(pos) ? 1 : 0) - (d.has(neg) ? 1 : 0);
      if (tgt) return clamp(cur + Math.sign(tgt - cur) * Math.min(Math.abs(tgt - cur), rate * dt * (Math.sign(tgt) !== Math.sign(cur) && cur ? 2 : 1)), -1, 1);
      return Math.sign(cur) * Math.max(0, Math.abs(cur) - ret * dt);
    };
    a.pitch = k('pitchUp', 'pitchDown', a.pitch, 1.2, 2.5);
    a.roll = k('rollRight', 'rollLeft', a.roll, 2.0, 4);
    a.yaw = k('yawRight', 'yawLeft', a.yaw, 1.6, 3);
    // expo: a tap or a short hold gives a gentle input, holding the key still reaches full travel
    const expo = v => v * (0.35 + 0.65 * v * v);
    let out = { pitch: expo(a.pitch), roll: expo(a.roll), yaw: expo(a.yaw), thrRate: (d.has('thrUp') ? 1 : 0) - (d.has('thrDown') ? 1 : 0), trimRate: (d.has('trimUp') ? 1 : 0) - (d.has('trimDown') ? 1 : 0), brake: d.has('brakes') ? 1 : 0, reverse: d.has('reverse'), throttleAxis: null };
    if (this.mouseYoke) { out.pitch = expo(clamp(this.mouse.y * 1.4, -1, 1)); out.roll = expo(clamp(this.mouse.x * 1.4, -1, 1)); }
    // gamepad (standard mapping)
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = pads && [...pads].find(p => p && p.connected);
    if (gp) {
      const dz = v => Math.abs(v) < 0.08 ? 0 : (v - Math.sign(v) * 0.08) / 0.92;
      const curve = v => Math.sign(v) * Math.pow(Math.abs(v), 1.6);
      const lx = dz(gp.axes[0] || 0), ly = dz(gp.axes[1] || 0), rx = dz(gp.axes[2] || 0), ry = dz(gp.axes[3] || 0);
      if (lx || ly) { out.roll = curve(lx); out.pitch = curve(ly); }
      if (rx) out.yaw = curve(rx);
      if (ry) out.thrRate = -ry;
      const btn = i => gp.buttons[i] && gp.buttons[i].pressed;
      const lt = gp.buttons[6]?.value || 0, rt = gp.buttons[7]?.value || 0;
      if (lt || rt) out.brake = Math.max(lt, rt);
      this.gpPrev ??= [];
      const edge = (i, act) => { if (btn(i) && !this.gpPrev[i]) this.emit(act, true); this.gpPrev[i] = btn(i); };
      edge(0, 'gear'); edge(2, 'flapsDown'); edge(3, 'flapsUp'); edge(1, 'spoilers'); edge(4, 'ap'); edge(5, 'athr');
      edge(8, 'camera'); edge(9, 'pause'); edge(12, 'trimDownTap'); edge(13, 'trimUpTap');
    }
    return out;
  }
}
