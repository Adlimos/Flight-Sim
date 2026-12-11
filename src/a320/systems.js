// A320 aircraft systems for Advanced mode: electrics, APU, ADIRS, fuel pumps, bleed air,
// hydraulics, engine start (master levers + mode selector), exterior lights and ECAM messages.
// Simplified, but it keeps the real dependencies and start-up order:
//   batteries -> external power or APU -> ADIRS align -> fuel pumps -> APU bleed -> engine
//   mode IGN/START -> master 2, then master 1 -> generators and engine-driven hydraulic pumps.
import { approach, FT } from '../sim/math.js';

export const ALIGN_TIME = 120; // s; about 7 minutes in the real aircraft

export class A320Systems {
  constructor(sim) {
    this.sim = sim;
    this.sw = {};
    this.apu = { n: 0, flap: 0, avail: false, starting: false, egt: 15 };
    this.ir = [0, 0, 0];
    this.bleedOk = true;
    this.batV = [25.6, 25.4];
    this.hyd = { G: 0, B: 0, Y: 0 };
    this.ecam = []; this.ackKeys = new Set();
    this.masterCaution = false; this.masterWarning = false;
    this.lastSurf = null; this.lastFlap = 0; this.lastGear = 1;
    this.fuelPumps = { L: false, R: false, C: false };
    this.ductPsi = 0;
  }

  init(coldDark) {
    const fm = this.sim.fm;
    this.extAvail = fm.onGround && fm.parkingBrake;
    this.sw = {
      bat1: false, bat2: false, extPwr: false, apuGen: true, gen1: true, gen2: true,
      apuMaster: false, apuStart: false, apuBleed: false,
      ir1: 'OFF', ir2: 'OFF', ir3: 'OFF',
      pumpL1: false, pumpL2: false, pumpC1: false, pumpC2: false, pumpR1: false, pumpR2: false,
      bleed1: true, bleed2: true, pack1: true, pack2: true,
      engPump1: true, engPump2: true, bluePump: true, yellowElec: false, ptu: true,
      beacon: false, strobe: 'OFF', wing: false, navLogo: 'OFF', land: 'OFF', nose: 'OFF',
      seatBelts: false, noSmoking: 'AUTO', emerExit: 'OFF',
      master1: false, master2: false, engMode: 'NORM',
      xpdr: 'STBY', xpdrCode: '2000', baroStd: false, ndRange: 20, ndMode: 'ARC', sdPage: 'auto', fd: true, ls: false, arpt: false, wpt: true, cstr: false, vord: false, ndb: false, altInc: 100, spdMach: 'SPD', trkFpa: false,
      // overhead extras
      irPb1: true, irPb2: true, irPb3: true,
      elac1: true, elac2: true, sec1: true, sec2: true, sec3: true, fac1: true, fac2: true,
      fire1: false, fire2: false, fireApu: false,
      busTie: true, idg1: true, idg2: true, acEssFeed: true, galyCab: true, commercial: true,
      xBleed: 'AUTO', packFlow: 'NORM', hotAir: true, ramAir: false,
      fuelModeSel: true, xFeed: false,
      wingAI: false, eng1AI: false, eng2AI: false, probeHeat: false,
      pressMode: true, ditching: false, ldgElev: 'AUTO',
      ratMan: false, gpws: true, evacCmd: false, wiper: 'OFF',
      rwyTurnoff: false, landL: 'RETRACT', landR: 'RETRACT', dome: 'OFF', annLt: 'BRT',
      flapLever: 0, rmpActive: 121.8, rmpStby: 118.3,
    };
    if (!coldDark) this.quickStart(true);
  }
  // everything on, engines running, ADIRS aligned
  quickStart() {
    const s = this.sw, fm = this.sim.fm;
    Object.assign(s, {
      bat1: true, bat2: true, extPwr: false, apuMaster: false, apuStart: false, apuBleed: false,
      ir1: 'NAV', ir2: 'NAV', ir3: 'NAV',
      pumpL1: true, pumpL2: true, pumpC1: true, pumpC2: true, pumpR1: true, pumpR2: true,
      beacon: true, navLogo: '2', seatBelts: true, noSmoking: 'AUTO', emerExit: 'ARM', xBleed: 'AUTO',
      strobe: fm.onGround ? 'AUTO' : 'ON', land: fm.onGround ? 'OFF' : 'ON', nose: fm.onGround ? 'TAXI' : 'TO',
      landL: fm.onGround ? 'OFF' : 'ON', landR: fm.onGround ? 'OFF' : 'ON', rwyTurnoff: fm.onGround,
      master1: true, master2: true, engMode: 'NORM', xpdr: 'AUTO',
    });
    this.ir = [1, 1, 1];
    this.batV = [27.5, 27.5];
    fm.engines.forEach(e => { if (!e.running) e.setRunning(true); });
    this.hyd = { G: 3000, B: 3000, Y: 3000 };
  }

  // ---------------------------------------------------------------- derived state
  get dcBat() { return (this.sw.bat1 && this.batV[0] > 20) || (this.sw.bat2 && this.batV[1] > 20); }
  get extOn() { return this.extAvail && this.sw.extPwr; }
  get apuGenOn() { return this.apu.avail && this.sw.apuGen; }
  engGen(i) { const e = this.sim.fm.engines[i]; return !!(e && e.running && e.n2 > 55 && this.sw['gen' + (i + 1)]); }
  get ac() { return this.extOn || this.apuGenOn || this.engGen(0) || this.engGen(1); }
  get dc() { return this.ac || this.dcBat; }
  get aligned() { return this.ir.some((p, i) => p >= 1 && this.sw['ir' + (i + 1)] === 'NAV'); }
  get displays() { return this.ac; }
  bleedFor(i) { return this.bleedSrc ? this.bleedSrc[i] : this.bleedOk; }
  hydOk(k) { return this.hyd[k] > 2400; }
  get hydAny() { return this.hydOk('G') || this.hydOk('Y') || this.hydOk('B'); }

  blocks(what) {
    if (what === 'ap') {
      if (!this.ac) return 'Autopilot needs AC power';
      if (!this.aligned) return 'Autopilot needs the ADIRS aligned (overhead: IR knobs to NAV)';
      if (!this.sim.fm.engines.some(e => e.running)) return 'Autopilot needs an engine running';
    }
    if (what === 'flaps' && !this.hydOk('G') && !this.hydOk('Y') && !this.hydOk('B')) return 'Flaps need hydraulic pressure: start an engine or the yellow electric pump';
    if (what === 'gear' && !this.hydOk('G') && !this.sim.fm.onGround) return 'Gear needs the green hydraulic system';
    return null;
  }

  // ---------------------------------------------------------------- update (once per frame)
  update(dt) {
    const s = this.sw, fm = this.sim.fm, apu = this.apu;
    const stopped = fm.onGround && fm.gs < 0.5;
    if (!this.extAvail && stopped && fm.parkingBrake && !fm.engines.some(e => e.running)) this.extAvail = true;
    if (this.extAvail && !stopped) { this.extAvail = false; s.extPwr = false; }
    // batteries drain slowly on their own and charge from AC
    for (let i = 0; i < 2; i++) {
      if (!s['bat' + (i + 1)]) continue;
      this.batV[i] = this.ac ? approach(this.batV[i], 28, 0.05, dt) : approach(this.batV[i], 21, 0.002, dt);
    }
    // APU: master opens the air intake flap; start spools it up in about 40 s
    const dc = this.dc;
    apu.flap = approach(apu.flap, s.apuMaster && dc ? 1 : 0, 0.3, dt);
    if (!s.apuMaster || !dc) { s.apuStart = false; apu.starting = false; }
    if (s.apuStart && apu.flap >= 1 && !apu.avail) apu.starting = true;
    const apuRun = (apu.starting || apu.avail) && s.apuMaster && dc;
    apu.n = approach(apu.n, apuRun ? 100 : 0, apuRun ? (apu.n < 50 ? 2.2 : 3.4) : 6, dt);
    apu.egt = approach(apu.egt, apuRun ? (apu.n < 95 ? 250 + apu.n * 5 : 520) : 15, 40, dt);
    if (apuRun && apu.n >= 95 && !apu.avail) { apu.avail = true; apu.starting = false; s.apuStart = false; this.sim.emit('msg', 'APU available'); this.sim.emit('sound', 'chime'); }
    if (!apuRun) apu.avail = false;
    this.apuAvailT = apu.avail ? (this.apuAvailT || 0) + dt : 0;
    this.bothRunT = fm.engines.every(e => e.running) ? (this.bothRunT || 0) + dt : 0;
    if (this.toTestT > 0) this.toTestT -= dt;
    // ADIRS: aligns only while powered and stationary
    for (let i = 0; i < 3; i++) {
      const mode = s['ir' + (i + 1)];
      if (mode === 'OFF' || !dc) { this.ir[i] = Math.max(0, this.ir[i] - dt * 0.5); continue; }
      if (this.ir[i] < 1 && (stopped || mode === 'ATT')) this.ir[i] = Math.min(1, this.ir[i] + dt / (mode === 'ATT' ? 20 : ALIGN_TIME));
    }
    // bleed air (engine start, packs)
    const engBleed = fm.engines.some((e, i) => e.running && s['bleed' + (i + 1)]);
    const apuBleed = apu.avail && s.apuBleed;
    this.bleedOk = engBleed || apuBleed;
    // crossbleed: APU bleed reaches both engines while the X BLEED valve is AUTO (opens with APU
    // bleed) or OPEN; the other engine's bleed reaches across only with the valve open
    const xOpen = s.xBleed === 'OPEN' || (s.xBleed === 'AUTO' && apuBleed);
    const own = fm.engines.map((e, i) => e.running && s['bleed' + (i + 1)]);
    this.bleedSrc = fm.engines.map((e, i) => (apuBleed && (xOpen || i === 0)) || own[i] || (xOpen && own.some((o, j) => o && j !== i)));
    this.fuelCut = fm.engines.map((e, i) => !!s['fire' + (i + 1)]);
    if (s.fireApu) { s.apuMaster = false; }
    this.ductPsi = approach(this.ductPsi, this.bleedOk ? (engBleed ? 45 : 38) : 0, 25, dt);
    // engines: FADEC needs DC power; the master lever opens the fuel valve, IGN/START arms the starter
    fm.engines.forEach((e, i) => {
      const m = s['master' + (i + 1)];
      e.master = m && dc;
      if (!e.running && e.phase !== 'spooldown') {
        if (m && dc && s.engMode === 'IGN') { e.starter = true; e.ignition = true; }
        else if (!m && dc && s.engMode === 'CRANK') { e.starter = true; e.ignition = false; }
        else if (!m) { e.starter = false; e.ignition = false; }
      }
    });
    // hydraulics: green = engine 1 pump, yellow = engine 2 pump or its electric pump, blue = electric pump once an engine runs
    const e1 = fm.engines[0]?.running, e2 = fm.engines[1]?.running;
    const tgt = {
      G: e1 && s.engPump1 ? 3000 : 0,
      Y: (e2 && s.engPump2) || (s.yellowElec && this.ac) ? 3000 : 0,
      B: s.bluePump && this.ac && (e1 || e2) ? 3000 : 0,
    };
    if (s.ptu) { if (tgt.G && !tgt.Y) tgt.Y = 2900; else if (tgt.Y && !tgt.G) tgt.G = 2900; }
    for (const k of 'GBY') this.hyd[k] = approach(this.hyd[k], tgt[k], tgt[k] > this.hyd[k] ? 1500 : 200, dt);
    this.fuelPumps = { L: s.pumpL1 || s.pumpL2, R: s.pumpR1 || s.pumpR2, C: s.pumpC1 || s.pumpC2 };
    // flaps lever 1 gives CONF 1+F below 100 kt or on the ground, and CONF 1 above 210 kt
    if (s.flapLever === 1) { const ias = fm.ias / 0.514444; if (fm.flapsLever === 2 && ias > 210 && !fm.onGround) fm.flapsLever = 1; }
    // keep the lever position in step with keyboard flap changes
    const lv = [0, 1, 1, 2, 3, 4][fm.flapsLever] ?? 0; if (lv !== s.flapLever) s.flapLever = lv;
    // fuel used, brakes temperature
    this.fuelUsed = (this.fuelUsed || 0) + fm.fuelFlow * dt;
    const bE = (fm.brakeL + fm.brakeR) / 2 * fm.gs;
    this.brakeT = Math.max(15, (this.brakeT ?? 20) + (bE * 0.9 - ((this.brakeT ?? 20) - 15) * 0.004) * dt);
    this.cabAlt = approach(this.cabAlt ?? 0, fm.onGround ? fm.alt / FT : Math.min(8000, Math.max(0, fm.alt / FT * 0.2)), 8, dt);
    this.sim.baroStd = s.baroStd;
    this.updateEcam();
  }

  // per physics substep: hydraulics drive the control surfaces, flaps, gear and brakes
  applyControls() {
    const fm = this.sim.fm;
    if (!this.hydAny) { if (this.lastSurf) Object.assign(fm.surf, this.lastSurf); }
    else this.lastSurf = { ...fm.surf };
    if (!this.hydAny) fm.flapPos = this.lastFlap; else this.lastFlap = fm.flapPos;
    // gear: green system; with no pressure the lever down still free-falls the gear
    if (!this.hydOk('G') && !(fm.gearLever && !fm.onGround)) fm.gearPos = this.lastGear;
    this.lastGear = fm.gearPos;
    if (!this.hydOk('G') && !this.hydOk('Y') && !fm.parkingBrake) { fm.brakeL *= 0.4; fm.brakeR *= 0.4; }
    // nose wheel steering needs the A/SKID & N/W STRG switch and the yellow system
    if (this.sw.nwStrg === 'OFF' || !this.hydOk('Y')) fm.tiller = 0;
  }

  extLights() {
    const s = this.sw, fm = this.sim.fm, p = this.dc;
    const L = {
      beacon: p && s.beacon, nav: p && s.navLogo !== 'OFF', logo: p && s.navLogo !== 'OFF', wing: p && s.wing,
      strobe: p && (s.strobe === 'ON' || (s.strobe === 'AUTO' && !fm.onGround)),
      landing: this.ac && (s.landL === 'ON' || s.landR === 'ON'), taxi: this.ac && (s.nose !== 'OFF' || s.rwyTurnoff),
    };
    this.sim.lights = L;
    return L;
  }
  toggleLanding() { const s = this.sw, on = s.landL !== 'ON'; s.landL = s.landR = on ? 'ON' : 'OFF'; s.nose = on ? 'TO' : 'TAXI'; s.strobe = on ? 'ON' : 'AUTO'; return on; }

  // ---------------------------------------------------------------- ECAM
  updateEcam() {
    const s = this.sw, fm = this.sim.fm, out = [];
    const W = (key, t, lvl = 'caution') => out.push({ key, t, lvl });
    const anyRun = fm.engines.some(e => e.running);
    if (this.dc) {
      if (!this.ac && (anyRun || !fm.onGround)) W('elec-ac', 'ELEC AC BUS 1+2 OFF', 'warning');
      if (s.bat1 !== s.bat2) W('bat', `ELEC BAT ${s.bat1 ? 2 : 1} OFF`);
      if (anyRun && (!this.fuelPumps.L || !this.fuelPumps.R)) W('fuel', `FUEL ${!this.fuelPumps.L ? 'L' : 'R'} TK PUMP 1+2 LO PR`);
      fm.engines.forEach((e, i) => { if (!e.running && !fm.onGround) W('eng' + i, `ENG ${i + 1} SHUT DOWN`, 'warning'); });
      if (anyRun && !this.hydOk('G')) W('hydg', 'HYD G SYS LO PR');
      if (anyRun && !this.hydOk('Y')) W('hydy', 'HYD Y SYS LO PR');
      if (fm.engines.some(e => e.starter && !e.running) && !this.bleedOk) W('bleed', 'ENG START: NO BLEED AIR');
      if (fm.parkingBrake && this.sim.throttle > 0.6 && fm.onGround) W('pbrk', 'CONFIG PARK BRK ON', 'warning');
      if (!fm.onGround && fm.agl / FT < 750 && fm.vs < -1 && !fm.gearLever) W('gear', 'L/G GEAR NOT DOWN', 'warning');
      if (this.ac && s.ir1 === 'OFF' && s.ir2 === 'OFF' && s.ir3 === 'OFF') W('irs', 'NAV IRS 1+2+3 OFF', 'memo-a');
      if (this.ac && !this.aligned && [s.ir1, s.ir2, s.ir3].some(m => m !== 'OFF')) out.push({ key: 'align', t: `IRS IN ALIGN ${Math.max(1, Math.ceil((1 - Math.max(...this.ir)) * ALIGN_TIME / 60))} MN`, lvl: 'memo-a' });
      if (this.apu.avail) out.push({ key: 'apu', t: s.apuBleed ? 'APU BLEED' : 'APU AVAIL', lvl: 'memo' });
      if (s.seatBelts) out.push({ key: 'sb', t: 'SEAT BELTS', lvl: 'memo' });
      if (s.noSmoking !== 'OFF') out.push({ key: 'ns', t: 'NO SMOKING', lvl: 'memo' });
      if (fm.parkingBrake) out.push({ key: 'pb', t: 'PARK BRK', lvl: 'memo' });
      if (s.engMode === 'IGN') out.push({ key: 'ign', t: 'IGNITION', lvl: 'memo' });
      if (fm.spoilerArmed) out.push({ key: 'spl', t: 'GND SPLRS ARMED', lvl: 'memo' });
      if (fm.autobrake) out.push({ key: 'ab', t: 'AUTO BRK ' + ['', 'LO', 'MED', 'MAX'][fm.autobrake], lvl: 'memo' });
      if (s.eng1AI || s.eng2AI) out.push({ key: 'eai', t: 'ENG A.ICE', lvl: 'memo' });
      if (s.wingAI) out.push({ key: 'wai', t: 'WING A.ICE', lvl: 'memo' });
      if (s.xFeed) out.push({ key: 'xf', t: 'FUEL X FEED', lvl: 'memo' });
      if (s.ratMan) out.push({ key: 'rat', t: 'RAT OUT', lvl: 'memo' });
      if (!s.elac1 && !s.elac2) W('elac', 'F/CTL ELAC 1+2 FAULT');
      else if (!s.elac1 || !s.elac2) W('elac', `F/CTL ELAC ${s.elac1 ? 2 : 1} FAULT`);
      if (!s.sec1 || !s.sec2 || !s.sec3) W('sec', `F/CTL SEC ${!s.sec1 ? 1 : !s.sec2 ? 2 : 3} FAULT`);
      if (!s.fac1 && !s.fac2) W('fac', 'F/CTL FAC 1+2 FAULT');
      [1, 2].forEach(i => { if (!s['idg' + i]) W('idg' + i, `ELEC IDG ${i} DISC`); if (anyRun && !s['pack' + i]) W('pack' + i, `AIR PACK ${i} OFF`, 'memo-a'); });
      if (!s.gpws) W('gpws', 'NAV GPWS FAULT', 'memo-a');
      if (s.fire1 || s.fire2) W('fire', `ENG ${s.fire1 ? 1 : 2} FIRE PB OUT`, 'memo-a');
      if (s.xpdr === 'STBY' && !fm.onGround) W('xpdr', 'NAV ATC/XPDR STBY', 'memo-a');
      if (fm.onGround && s.strobe === 'OFF' && anyRun && this.sim.throttle > 0.7) W('strobe', 'STROBE LT OFF', 'memo-a');
      if (this.toTestT > 0 && this.toTestFault) W('totest', this.toTestFault, 'warning');
      if (this.sim.fm.onGround && fm.engines.every(e => e.running) && this.sim.throttle > 0.7 && (fm.flapsLever === 0 || fm.spoilerLever > 0.1 || Math.abs(fm.trim) > 0.6)) W('tocfg', fm.flapsLever === 0 ? 'CONFIG FLAPS NOT IN T.O CONFIG' : fm.spoilerLever > 0.1 ? 'CONFIG SPD BRK NOT RETRACTED' : 'CONFIG PITCH TRIM NOT IN T.O RANGE', 'warning');
    }
    const prev = new Set(this.ecam.map(m => m.key));
    this.ecam = out;
    for (const m of out) {
      if ((m.lvl === 'caution' || m.lvl === 'warning') && !prev.has(m.key) && !this.ackKeys.has(m.key)) {
        if (m.lvl === 'warning') { this.masterWarning = true; this.sim.emit('sound', 'master'); }
        else { this.masterCaution = true; this.sim.emit('sound', 'chime'); }
      }
    }
    for (const k of this.ackKeys) if (!out.some(m => m.key === k)) this.ackKeys.delete(k);
  }
  // T.O CONFIG pushbutton on the ECAM control panel
  toConfigTest() {
    const fm = this.sim.fm, bad = this.toConfigFault();
    this.toTestT = 6;
    if (bad) { this.toTestFault = bad; this.masterWarning = true; this.sim.emit('sound', 'master'); }
    else { this.toTestFault = null; this.toTested = true; }
  }
  toConfigFault() {
    const fm = this.sim.fm;
    if (fm.flapsLever < 2 || fm.flapsLever > 4) return 'CONFIG FLAPS NOT IN T.O CONFIG';
    if (fm.spoilerLever > 0.1) return 'CONFIG SPD BRK NOT RETRACTED';
    if (Math.abs(fm.trim) > 0.6) return 'CONFIG PITCH TRIM NOT IN T.O RANGE';
    if (fm.parkingBrake) return 'CONFIG PARK BRK ON';
    return null;
  }
  // green memo shown on the E/WD before takeoff and on approach
  phaseMemo() {
    const fm = this.sim.fm, s = this.sw;
    if (this.toTestT > 0 && !this.toTestFault) return { title: 'T.O CONFIG NORMAL', items: [] };
    if (fm.onGround && this.bothRunT > 2 && this.sim.throttle < 0.7 && !fm.wasAirborne) return { title: 'T.O', items: [
      ['AUTO BRK', fm.autobrake === 3, 'MAX'], ['SIGNS', s.seatBelts && s.noSmoking !== 'OFF', 'ON'], ['CABIN', this.bothRunT > 60, 'CHECK'],
      ['SPLRS', fm.spoilerArmed, 'ARM'], ['FLAPS', fm.flapsLever >= 2 && fm.flapsLever <= 4, 'T.O'], ['T.O CONFIG', !!this.toTested, 'TEST']] };
    if (!fm.onGround && fm.agl / FT < 2000 && fm.vs < 0) return { title: 'LDG', items: [
      ['LDG GEAR', fm.gearLever === 1 && fm.gearPos > 0.99, 'DN'], ['SIGNS', s.seatBelts && s.noSmoking !== 'OFF', 'ON'], ['CABIN', true, 'READY'],
      ['SPLRS', fm.spoilerArmed, 'ARM'], ['FLAPS', fm.flapsLever >= 4, fm.flapsLever === 4 ? 'CONF 3' : 'FULL']] };
    return null;
  }
  ackMaster() { this.masterCaution = this.masterWarning = false; for (const m of this.ecam) if (m.lvl === 'caution' || m.lvl === 'warning') this.ackKeys.add(m.key); }

  // start-up flow shown in the cockpit until done: [text, done, panel]
  flow() {
    const s = this.sw, e = this.sim.fm.engines;
    const both = e.every(x => x.running);
    return [
      ['Batteries 1 and 2 on', s.bat1 && s.bat2, 'overhead'],
      ['External power (or the APU generator) on', this.ac, 'overhead'],
      ['ADIRS: all three IR knobs to NAV', s.ir1 === 'NAV' && s.ir2 === 'NAV' && s.ir3 === 'NAV', 'overhead'],
      ['Fuel pumps on', this.fuelPumps.L && this.fuelPumps.R, 'overhead'],
      ['APU master switch, then APU start', this.apu.avail || both, 'overhead'],
      ['APU bleed on', this.bleedOk, 'overhead'],
      ['Beacon on, seat belts on, emergency exit lights ARM', s.beacon && s.seatBelts && s.emerExit === 'ARM', 'overhead'],
      ['Engine mode selector to IGN/START', s.engMode === 'IGN' || both, 'pedestal'],
      ['Engine 2 master on, wait for idle', e[1]?.running, 'pedestal'],
      ['Engine 1 master on', e[0]?.running, 'pedestal'],
      ['Mode selector to NORM, APU bleed off', both && s.engMode === 'NORM' && !s.apuBleed, 'pedestal'],
      ['ADIRS aligned (2 minutes here)', this.aligned, 'overhead'],
    ];
  }
}
