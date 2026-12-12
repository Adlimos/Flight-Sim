// A320 display units drawn on canvases: navigation display (ARC, ROSE NAV/VOR/LS, PLAN),
// engine/warning display (E/WD) and the system display (SD) synoptic pages.
// Every drawing works in a 1000 x 1000 box scaled to the canvas, in Airbus colours:
// green values, white labels and symbols, cyan units and selected targets, amber cautions.
import { AV } from '../app/pfd.js';
import { DEG, FT, KT, NM, clamp, wrap360, distance, bearing, wrapPi } from '../sim/math.js';

export const C = { g: '#2fe05a', w: '#f2f5f7', c: '#33d3f0', a: '#ffa21f', r: '#ff3b30', m: '#f04fe8', y: '#ffe14a', grey: '#8a97a3', bg: '#05090c' };
const FONT = '"Barlow Condensed", "Arial Narrow", sans-serif';

export function kit(g, W, H) {
  g.setTransform(W / 1000, 0, 0, H / 1000, 0, 0);
  g.fillStyle = C.bg; g.fillRect(0, 0, 1000, 1000);
  g.lineJoin = 'round'; g.lineCap = 'round';
  const k = {
    t(text, x, y, col = C.w, size = 34, align = 'left', w = 500) { g.fillStyle = col; g.font = `${w} ${size}px ${FONT}`; g.textAlign = align; g.textBaseline = 'middle'; g.fillText(text, x, y); return g.measureText(text).width; },
    l(pts, col = C.w, w = 4, dash) { g.strokeStyle = col; g.lineWidth = w; g.setLineDash(dash || []); g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])); g.stroke(); g.setLineDash([]); },
    box(x, y, w, h, col = C.w, lw = 3) { g.strokeStyle = col; g.lineWidth = lw; g.strokeRect(x, y, w, h); },
    // Airbus valve symbol: circle with a bar, along the line when open
    valve(x, y, open, vert = true, col) { const c = col || (open ? C.g : C.a); g.strokeStyle = c; g.lineWidth = 4; g.beginPath(); g.arc(x, y, 22, 0, 7); g.stroke(); const a = (vert ? Math.PI / 2 : 0) + (open ? 0 : Math.PI / 2); g.beginPath(); g.moveTo(x - Math.cos(a) * 22, y - Math.sin(a) * 22); g.lineTo(x + Math.cos(a) * 22, y + Math.sin(a) * 22); g.stroke(); },
    title(text, x = 30, y = 40) { const w = k.t(text, x, y, C.w, 40, 'left', 700); k.l([[x, y + 24], [x + w, y + 24]], C.w, 3); },
    arcGauge(cx, cy, r, val, max, { amber, red, txt, col, dec = 0, label } = {}) {
      const a0 = Math.PI * 0.75, a1 = Math.PI * 2.0;
      g.lineWidth = 5; g.strokeStyle = C.w; g.beginPath(); g.arc(cx, cy, r, a0, a1); g.stroke();
      if (amber) { g.strokeStyle = C.a; g.beginPath(); g.arc(cx, cy, r, a0 + (a1 - a0) * amber, a1); g.stroke(); }
      if (red) { g.strokeStyle = C.r; g.lineWidth = 9; g.beginPath(); g.arc(cx, cy, r, a0 + (a1 - a0) * red, a1); g.stroke(); }
      if (val !== null && val !== undefined) {
        const a = a0 + (a1 - a0) * clamp(val / max, 0, 1);
        k.l([[cx + Math.cos(a) * r * 0.25, cy + Math.sin(a) * r * 0.25], [cx + Math.cos(a) * r * 1.08, cy + Math.sin(a) * r * 1.08]], col || C.g, 7);
      }
      if (txt !== undefined) { k.box(cx + r * 0.05, cy + r * 0.18, r * 0.98, r * 0.5, C.grey, 2); k.t(txt, cx + r * 0.95, cy + r * 0.45, col || C.g, r * 0.42, 'right', 600); }
      if (label) k.t(label, cx, cy - r - 24, C.w, 30, 'center');
    },
  };
  return k;
}

// ------------------------------------------------------------------ ND
export function drawND(g, W, H, sim, sys, db) {
  const k = kit(g, W, H), fm = sim.fm, ap = sim.ap, sw = sys.sw;
  if (!sys.aligned) { k.t('MAP NOT AVAIL', 500, 450, C.r, 46, 'center', 600); k.t('HDG', 500, 120, C.r, 46, 'center', 600); return; }
  const mode = sw.ndMode, range = sw.ndRange * NM;
  const plan = mode === 'PLAN', arc = mode === 'ARC';
  const hdg = plan ? 0 : fm.heading;
  const cx = 500, cy = arc ? 800 : 520, R = arc ? 640 : 340;
  const trk = fm.gs > 2 ? Math.atan2(fm.vel[1], fm.vel[0]) : fm.heading;
  const fp = ap.fp;
  const ref = plan && fp?.legTo ? [fp.legTo.lat, fp.legTo.lon] : [fm.lat, fm.lon];
  const scale = (arc ? R : R) / range;
  const toXY = (lat, lon) => { const d = distance(ref[0], ref[1], lat, lon), b = bearing(ref[0], ref[1], lat, lon) - hdg; return [cx + Math.sin(b) * d * scale, cy - Math.cos(b) * d * scale]; };
  g.save(); g.beginPath(); g.rect(0, 70, 1000, 870); g.clip();
  // compass
  const span = arc ? 0.85 : Math.PI;
  g.strokeStyle = C.w; g.lineWidth = 4;
  g.beginPath(); g.arc(cx, cy, R, -Math.PI / 2 - span, -Math.PI / 2 + span); g.stroke();
  if (!plan) {
    for (let d = 0; d < 360; d += 5) {
      const a = d * DEG - hdg; if (Math.abs(wrapPi(a)) > span + 0.01) continue;
      const s = Math.sin(a), c = -Math.cos(a), l = d % 10 === 0 ? 26 : 13;
      k.l([[cx + s * R, cy + c * R], [cx + s * (R + l), cy + c * (R + l)]], C.w, 4);
      if (d % 30 === 0) { g.save(); g.translate(cx + s * (R + 52), cy + c * (R + 52)); g.rotate(a); k.t(String(d / 10), 0, 0, C.w, d % 90 === 0 ? 44 : 36, 'center', 600); g.restore(); }
    }
  } else {
    k.t('N', cx, cy - R - 30, C.w, 40, 'center', 700);
    for (const [t, x, y] of [['E', cx + R + 30, cy], ['S', cx, cy + R + 30], ['W', cx - R - 30, cy]]) k.t(t, x, y, C.w, 40, 'center', 700);
  }
  // range rings
  g.setLineDash([12, 14]); g.strokeStyle = 'rgba(242,245,247,.55)'; g.lineWidth = 3;
  g.beginPath(); g.arc(cx, cy, R / 2, arc ? -Math.PI / 2 - span : 0, arc ? -Math.PI / 2 + span : 7); g.stroke(); g.setLineDash([]);
  k.t(String(arc ? sw.ndRange / 2 : sw.ndRange / 4), cx - R / 2 * 0.72 - 20, cy - R / 2 * 0.72, C.c, 30, 'right');
  // selected heading
  if (!plan && ap.lat !== 'LNAV') {
    const a = ap.hdg * DEG - hdg;
    if (Math.abs(wrapPi(a)) < span) { g.save(); g.translate(cx + Math.sin(a) * R, cy - Math.cos(a) * R); g.rotate(a); g.fillStyle = C.c; g.beginPath(); g.moveTo(-15, -30); g.lineTo(0, -2); g.lineTo(15, -30); g.closePath(); g.fill(); g.restore(); }
    else k.t(String(Math.round(ap.hdg)).padStart(3, '0'), wrapPi(a) > 0 ? 940 : 60, 120, C.c, 34, 'center', 600);
  }
  // track diamond
  if (!plan) { const a = trk - hdg; g.save(); g.translate(cx + Math.sin(a) * R, cy - Math.cos(a) * R); g.rotate(a); k.l([[0, -14], [10, 4], [0, 22], [-10, 4], [0, -14]], C.g, 4); g.restore(); }
  // airports / navaids (ARPT, VOR.D, NDB filters) in magenta
  if (db) {
    const lim = range * 1.15;
    if (sw.arpt) for (const { item } of db.near(ref[0], ref[1], lim).slice(0, 60)) {
      if (item.type > 1) continue;
      const [x, y] = toXY(item.lat, item.lon);
      g.strokeStyle = C.m; g.lineWidth = 3; g.beginPath(); g.moveTo(x - 14, y); g.lineTo(x + 14, y); g.moveTo(x, y - 14); g.lineTo(x, y + 14); g.moveTo(x - 10, y - 10); g.lineTo(x + 10, y + 10); g.moveTo(x + 10, y - 10); g.lineTo(x - 10, y + 10); g.stroke();
      k.t(item.ident, x + 20, y + 18, C.m, 30);
    }
    if (sw.vord || sw.ndb) for (const { item } of db.near(ref[0], ref[1], lim, 'n').slice(0, 60)) {
      const isNdb = item.type.startsWith('NDB'); if ((isNdb && !sw.ndb) || (!isNdb && !sw.vord)) continue;
      const [x, y] = toXY(item.lat, item.lon);
      if (isNdb) { g.strokeStyle = C.m; g.lineWidth = 3; g.beginPath(); g.moveTo(x, y - 14); g.lineTo(x + 12, y + 10); g.lineTo(x - 12, y + 10); g.closePath(); g.stroke(); }
      else { k.l([[x - 14, y], [x + 14, y]], C.m, 3); k.l([[x, y - 14], [x, y + 14]], C.m, 3); g.beginPath(); g.arc(x, y, 10, 0, 7); g.stroke(); }
      k.t(item.ident, x + 18, y + 18, C.m, 30);
    }
  }
  // ILS course
  if (ap.ils && (mode === 'LS' || arc || mode === 'NAV' || plan)) {
    const p = toXY(ap.ils.tlat, ap.ils.tlon), a = ap.ils.hdg - hdg;
    k.l([p, [p[0] - Math.sin(a) * 1600, p[1] + Math.cos(a) * 1600]], C.m, 4, [24, 14]);
  }
  // flight plan: active leg green, active waypoint white
  if (fp && mode !== 'VOR' && mode !== 'LS') {
    let prev = plan ? toXY(fm.lat, fm.lon) : [cx, cy];
    fp.waypoints.forEach((w, i) => {
      if (i < fp.active) return;
      const p = toXY(w.lat, w.lon);
      k.l([prev, p], C.g, 4, i === fp.active && ap.lat !== 'LNAV' ? [20, 14] : null);
      prev = p;
      g.save(); g.translate(p[0], p[1]); g.rotate(Math.PI / 4); g.strokeStyle = i === fp.active ? C.w : C.g; g.lineWidth = 4; g.strokeRect(-11, -11, 22, 22); g.restore();
      k.t(w.ident, p[0] + 26, p[1] - 22, i === fp.active ? C.w : C.g, 34, 'left', 600);
      if (w.alt && sw.cstr) k.t(String(Math.round(w.alt / 100) * 100), p[0] + 26, p[1] + 10, C.m, 28);
    });
  }
  // TCAS traffic
  for (const t of sim.trafficList?.() || []) {
    const p = toXY(t.lat, t.lon); if (Math.hypot(p[0] - cx, p[1] - cy) > R * 1.02) continue;
    const rel = Math.round((t.alt - fm.alt / FT) / 100), near = Math.abs(rel) < 12 && distance(fm.lat, fm.lon, t.lat, t.lon) < 4 * NM && !fm.onGround;
    g.fillStyle = g.strokeStyle = near ? C.a : C.w; g.lineWidth = 3;
    g.beginPath(); g.moveTo(p[0], p[1] - 16); g.lineTo(p[0] + 12, p[1]); g.lineTo(p[0], p[1] + 16); g.lineTo(p[0] - 12, p[1]); g.closePath(); near ? g.fill() : g.stroke();
    k.t((rel >= 0 ? '+' : '−') + String(Math.abs(rel)).padStart(2, '0'), p[0], p[1] + (rel >= 0 ? -32 : 36), g.fillStyle, 28, 'center');
  }
  g.restore();
  // ownship
  const [ox, oy] = plan ? toXY(fm.lat, fm.lon) : [cx, cy];
  g.save(); g.translate(ox, oy); if (plan) g.rotate(fm.heading);
  k.l([[0, -44], [0, 52]], C.y, 8); k.l([[-50, 0], [50, 0]], C.y, 8); k.l([[-20, 42], [20, 42]], C.y, 7);
  g.restore();
  if (!plan) { k.l([[cx, cy - R - 6], [cx, cy - R - 54]], C.y, 7); }
  // ILS deviation scales in ROSE LS
  if (mode === 'LS' && ap.ils && ap.locDev !== null && ap.locDev !== undefined) {
    for (const d of [-2, -1, 1, 2]) { g.strokeStyle = C.w; g.lineWidth = 3; g.beginPath(); g.arc(cx + d * 70, cy, 8, 0, 7); g.stroke(); }
    const x = cx + clamp(ap.locDev / 0.8, -2.2, 2.2) * 70; k.l([[x, cy - 150], [x, cy + 150]], C.m, 6);
  }
  // header lines
  k.t('GS', 24, 40, C.w, 34); k.t(String(Math.round(fm.gs / KT)), 72, 40, C.g, 40, 'left', 600);
  k.t('TAS', 160, 40, C.w, 34); k.t(fm.tas / KT > 60 ? String(Math.round(fm.tas / KT)) : '---', 222, 40, C.g, 40, 'left', 600);
  const w = sim.env?.wind;
  if (w && fm.tas / KT > 100) {
    const ws = Math.hypot(w[0], w[1]) / KT, wd = wrap360(Math.atan2(-w[1], -w[0]) / DEG);
    k.t(`${String(Math.round(wd) || 360).padStart(3, '0')}/${Math.round(ws)}`, 24, 88, C.g, 38, 'left', 600);
    const a = wd * DEG + Math.PI - hdg; g.save(); g.translate(60, 150); g.rotate(a); k.l([[0, -30], [0, 30]], C.g, 5); k.l([[-10, 18], [0, 30], [10, 18]], C.g, 5); g.restore();
  } else k.t('---/---', 24, 88, C.g, 38);
  const wp = fp?.legTo;
  if (wp && mode !== 'VOR' && mode !== 'LS') {
    const d = distance(fm.lat, fm.lon, wp.lat, wp.lon) / NM;
    k.t(wp.ident, 976, 40, C.w, 40, 'right', 600);
    k.t(`${String(Math.round(wrap360(bearing(fm.lat, fm.lon, wp.lat, wp.lon) / DEG)) || 360).padStart(3, '0')}°`, 976, 86, C.g, 38, 'right', 600);
    k.t(`${d.toFixed(d < 20 ? 1 : 0)}`, 900, 132, C.g, 38, 'right', 600); k.t('NM', 976, 132, C.c, 30, 'right');
  }
  if (ap.ils && (mode === 'LS' || ap.armed.loc || ap.lat === 'LOC')) { k.t(`ILS1 ${ap.ils.apt.slice(-3)}${ap.ils.ident}`, 976, mode === 'LS' ? 40 : 200, C.m, 34, 'right'); }
  k.t(mode === 'PLAN' ? 'PLAN' : mode === 'ARC' ? '' : 'ROSE ' + mode, 500, 970, C.w, 30, 'center');
  if (sw.ndRange && mode !== 'PLAN') k.t(fm.onGround ? '' : '', 0, 0);
}

// ------------------------------------------------------------------ E/WD
export function drawEWD(g, W, H, sim, sys) {
  const k = kit(g, W, H), fm = sim.fm, s = sim.spec, sw = sys.sw;
  const L = sim.throttle;
  // thrust limit (top right)
  const lim = fm.onGround && L < 0.8 ? 'TOGA' : L > 0.95 ? 'TOGA' : L > 0.8 ? 'MCT' : 'CLB';
  k.t(lim, 800, 40, C.c, 38, 'right', 600); k.t(lim === 'CLB' ? '89.4' : lim === 'MCT' ? '93.2' : '95.0', 930, 40, C.g, 40, 'right', 600); k.t('%', 960, 40, C.c, 32, 'right');
  if (sim.athrActive === false && sim.ap.athr && L <= 0.03) k.t('A/THR LIMITED', 30, 40, C.a, 34);
  const xs = [260, 640];
  fm.engines.slice(0, 2).forEach((e, i) => {
    const x = xs[i], on = e.n2 > 1, starting = ['crank', 'lightoff', 'spoolup'].includes(e.phase);
    k.arcGauge(x, 180, 118, on ? e.n1 : null, 110, { red: 101 / 110, txt: on ? e.n1.toFixed(1) : 'XX', col: on ? C.g : C.a });
    // commanded N1 (thrust lever position) in cyan
    if (on) { const a = Math.PI * 0.75 + Math.PI * 1.25 * clamp((e.idleN1 + (100 - e.idleN1) * e.throttle) / 110, 0, 1); g.fillStyle = C.c; g.beginPath(); g.arc(x + Math.cos(a) * 132, 180 + Math.sin(a) * 132, 8, 0, 7); g.fill(); }
    if (e.reverse && e.revPos > 0.1) k.t('REV', x, 140, e.revPos > 0.9 ? C.g : C.a, 40, 'center', 700);
    k.arcGauge(x, 420, 88, on ? e.egt : null, 1100, { red: 1060 / 1100, txt: on ? String(Math.round(e.egt)) : 'XX', col: on ? C.g : C.a });
    k.t(on ? e.n2.toFixed(1) : 'XX', x + 40, 560, on ? C.g : C.a, 48, 'right', 600);
    if (starting) k.box(x - 100, 530, 150, 60, C.grey, 2);
    k.t(on ? String(Math.round(e.ff * 3600 / 20) * 20) : 'XX', x + 40, 630, on ? C.g : C.a, 48, 'right', 600);
    if (e.phase === 'running' && e.n2 < 59 && sys.startTimer?.[i] > 0) k.t('AVAIL', x, 30, C.g, 34, 'center', 700);
    if (starting && sw.engMode === 'IGN') k.t('IGN', x - 120, 120, C.w, 30);
  });
  k.t('N1', 450, 150, C.w, 36, 'center'); k.t('%', 450, 190, C.c, 30, 'center');
  k.t('EGT', 450, 400, C.w, 36, 'center'); k.t('°C', 450, 440, C.c, 30, 'center');
  k.t('N2', 450, 545, C.w, 34, 'center'); k.t('%', 450, 578, C.c, 28, 'center');
  k.t('FF', 450, 618, C.w, 34, 'center'); k.t('KG/H', 450, 650, C.c, 28, 'center');
  // FOB
  k.t('FOB :', 30, 700, C.w, 38); k.t(String(Math.round(fm.fuel / 10) * 10), 250, 700, C.g, 44, 'right', 600); k.t('KG', 262, 700, C.c, 32);
  // slats / flaps
  const nf = s.flaps.length - 1, fp = nf ? fm.flapPos / nf : 0, lever = s.flaps[fm.flapsLever]?.l ?? '';
  k.t('S', 770, 560, C.w, 34, 'center'); k.t('F', 900, 560, C.w, 34, 'center');
  for (let i = 0; i < 4; i++) { g.fillStyle = C.w; g.fillRect(770 - i * 28, 600 + i * 14, 6, 6); g.fillRect(900 + i * 32, 600 + i * 16, 6, 6); }
  k.l([[790, 590], [880, 590]], C.w, 6);
  g.fillStyle = C.g; g.beginPath(); const sx = 770 - Math.min(1, fp * 1.6) * 84, sy = 600 + Math.min(1, fp * 1.6) * 42; g.moveTo(sx, sy - 8); g.lineTo(sx - 26, sy + 14); g.lineTo(sx + 6, sy + 14); g.fill();
  const fx = 900 + fp * 96, fy = 600 + fp * 48; g.beginPath(); g.moveTo(fx, fy - 8); g.lineTo(fx + 28, fy + 14); g.lineTo(fx - 4, fy + 14); g.fill();
  if (fm.flapsLever || fp > 0.01) k.t(lever, 835, 680, Math.abs(fm.flapPos - fm.flapsLever) > 0.05 ? C.c : C.g, 40, 'center', 700);
  // memo area
  k.l([[20, 750], [980, 750]], C.w, 3); k.l([[600, 770], [600, 980]], C.w, 3);
  const warn = sys.ecam.filter(m => m.lvl === 'warning' || m.lvl === 'caution' || m.lvl === 'memo-a');
  const memos = sys.ecam.filter(m => m.lvl === 'memo');
  let y = 790;
  for (const m of warn.slice(0, 6)) { k.t(m.t, 30, y, m.lvl === 'warning' ? C.r : C.a, 36, 'left', 600); y += 40; }
  // T.O / LDG memo on the left when nothing else is shown
  const memoBlock = sys.phaseMemo?.();
  if (!warn.length && memoBlock) {
    k.t(memoBlock.title, 30, y, C.w, 36, 'left', 600);
    for (const [item, done, want] of memoBlock.items) { y += 38; k.t(item, 130, y, C.g, 34); k.t(done ? want : ' .'.repeat(Math.max(2, 7 - want.length / 2)) + want, 330, y, done ? C.g : C.c, 34); }
  }
  y = 790;
  for (const m of memos.slice(0, 6)) { k.t(m.t, 620, y, C.g, 34, 'left', 600); y += 38; }
}

// ------------------------------------------------------------------ SD
export const SD_PAGES = ['ENG', 'BLEED', 'PRESS', 'ELEC', 'HYD', 'FUEL', 'APU', 'COND', 'DOOR', 'WHEEL', 'F/CTL', 'STS', 'CRUISE'];

export function autoPage(sim, sys) {
  const fm = sim.fm, e = fm.engines, sw = sys.sw;
  const starting = e.some(x => ['crank', 'lightoff', 'spoolup'].includes(x.phase)) || (sw.engMode === 'IGN' && fm.onGround && !e.every(x => x.running));
  if (starting) return 'ENG';
  if (sw.apuMaster && (!sys.apu.avail || (sys.apuAvailT ?? 0) < 10) && !e.every(x => x.running)) return 'APU';
  if (fm.onGround) {
    if (!e.some(x => x.running)) return 'DOOR';
    if (sim.throttle > 0.7) return 'ENG';
    return 'WHEEL';
  }
  if (fm.agl / FT < 1500 && sim.throttle > 0.7) return 'ENG';
  if (fm.gearLever && fm.agl / FT < 16000) return 'WHEEL';
  return 'CRUISE';
}

export function drawSD(g, W, H, sim, sys, page) {
  const k = kit(g, W, H), fm = sim.fm, sw = sys.sw, e = fm.engines;
  const P = { ENG: sdEng, BLEED: sdBleed, PRESS: sdPress, ELEC: sdElec, HYD: sdHyd, FUEL: sdFuel, APU: sdApu, COND: sdCond, DOOR: sdDoor, WHEEL: sdWheel, 'F/CTL': sdFctl, STS: sdSts, CRUISE: sdCruise }[page] || sdCruise;
  P(k, g, sim, sys, fm, sw, e);
  // permanent data strip
  k.l([[0, 905], [1000, 905]], C.w, 3); k.l([[330, 905], [330, 1000]], C.w, 3); k.l([[670, 905], [670, 1000]], C.w, 3);
  const sat = fm.atm ? fm.atm.T - 273.15 : 15, tat = sat + (fm.tas * fm.tas) / 2010;
  k.t('TAT', 20, 935, C.w, 30); k.t(`${tat >= 0 ? '+' : ''}${Math.round(tat)}`, 160, 935, C.g, 34, 'right', 600); k.t('°C', 170, 935, C.c, 28);
  k.t('SAT', 20, 975, C.w, 30); k.t(`${sat >= 0 ? '+' : ''}${Math.round(sat)}`, 160, 975, C.g, 34, 'right', 600); k.t('°C', 170, 975, C.c, 28);
  const d = new Date(); k.t(`${String(d.getUTCHours()).padStart(2, '0')} H ${String(d.getUTCMinutes()).padStart(2, '0')}`, 500, 955, C.g, 40, 'center', 600);
  k.t('GW', 700, 935, C.w, 30); k.t(String(Math.round(fm.mass / 100) * 100), 920, 935, C.g, 36, 'right', 600); k.t('KG', 930, 935, C.c, 28);
  k.t('C.G', 700, 975, C.w, 30); k.t('28.4', 920, 975, C.g, 34, 'right', 600); k.t('%', 930, 975, C.c, 28);
}

function sdEng(k, g, sim, sys, fm, sw, e) {
  k.title('ENG', 30, 40);
  k.t('F.USED', 500, 110, C.w, 32, 'center'); k.t('KG', 500, 145, C.c, 28, 'center');
  const xs = [250, 750];
  e.slice(0, 2).forEach((en, i) => {
    const x = xs[i], on = en.n2 > 5;
    k.t(String(Math.round((sys.fuelUsedE?.[i] ?? (sys.fuelUsed || 0) / 2) / 10) * 10), x, 125, C.g, 44, 'center', 600);
    k.arcGauge(x, 300, 80, on ? 12 + en.n2 * 0.05 : 15.5, 25, { txt: (on ? 12 + en.n2 * 0.05 : 15.5).toFixed(1), col: C.g });
    k.t(on ? String(Math.round(25 + en.n2 * 0.6)) : '0', x, 455, on ? C.g : C.a, 42, 'center', 600);
    k.t(on ? String(Math.round(40 + en.n2 * 0.8)) : String(Math.round(fm.atm ? fm.atm.T - 273 : 15)), x, 525, C.g, 42, 'center', 600);
    k.t(`${(on ? 0.1 + en.n1 / 300 : 0).toFixed(1)}`, x, 600, C.g, 40, 'center', 600);
    k.t(`${(on ? 0.2 + en.n2 / 250 : 0).toFixed(1)}`, x, 650, C.g, 40, 'center', 600);
    const starting = ['crank', 'lightoff', 'spoolup'].includes(en.phase);
    if (starting || sw.engMode === 'IGN') {
      k.t('IGN', x - 70, 730, C.w, 32); if (en.ignition && en.phase !== 'crank') k.t('A', x + 10, 730, C.g, 34, 'left', 600);
      k.valve(x, 800, starting && en.starter, true); k.l([[x, 822], [x, 870]], C.g, 4);
      k.t(`${Math.round(sys.ductPsi)}`, x, 885 - 10, sys.ductPsi > 20 ? C.g : C.a, 30, 'center');
    }
  });
  k.t('OIL', 500, 260, C.w, 32, 'center'); k.t('QT', 500, 295, C.c, 28, 'center');
  k.t('PSI', 500, 455, C.c, 28, 'center'); k.t('°C', 500, 525, C.c, 28, 'center');
  k.t('VIB N1', 500, 600, C.w, 30, 'center'); k.t('N2', 525, 650, C.w, 30, 'center');
  if (sw.engMode === 'IGN' || e.some(x => x.starter)) k.t('START', 500, 800, C.w, 30, 'center');
}

function sdBleed(k, g, sim, sys, fm, sw, e) {
  k.title('BLEED', 30, 40);
  const xOpen = sw.xBleed === 'OPEN' || (sw.xBleed === 'AUTO' && sys.apu.avail && sw.apuBleed);
  const xs = [250, 750];
  // packs
  xs.forEach((x, i) => {
    const on = sw['pack' + (i + 1)] && sys.bleedOk;
    k.box(x - 90, 120, 180, 90, C.w, 3); k.t(`PACK ${i + 1}`, x, 145, C.w, 30, 'center'); k.t(on ? '12' : 'XX', x, 185, on ? C.g : C.a, 34, 'center', 600);
    k.valve(x, 260, on, true); k.l([[x, 282], [x, 430]], on ? C.g : C.w, 4);
  });
  k.l([[150, 430], [850, 430]], sys.bleedOk ? C.g : C.w, 4);
  k.valve(500, 430, xOpen, false);
  k.t('X BLEED', 500, 385, C.w, 28, 'center');
  // APU
  const apuB = sys.apu.avail && sw.apuBleed;
  k.l([[500, 452], [500, 520]], apuB ? C.g : C.w, 4); k.valve(500, 540, apuB, true); k.t('APU', 500, 600, C.w, 34, 'center');
  // engines
  xs.forEach((x, i) => {
    const run = e[i]?.running, open = run && sw['bleed' + (i + 1)];
    k.l([[x, 430], [x, 640]], open ? C.g : C.w, 4); k.valve(x, 660, open, true);
    k.t(`${open ? Math.round(sys.ductPsi) : 0}`, x - 60, 520, open ? C.g : C.a, 34, 'right', 600); k.t('PSI', x - 52, 520, C.c, 26);
    k.t(`${open ? 180 : Math.round(fm.atm ? fm.atm.T - 273 : 15)}`, x - 60, 565, C.g, 34, 'right', 600); k.t('°C', x - 52, 565, C.c, 26);
    k.l([[x, 682], [x, 760]], open ? C.g : C.w, 4); k.t('IP', x - 50, 760, C.w, 26); k.l([[x, 760], [x + 70, 760]], C.w, 3); k.t('HP', x + 80, 760, C.w, 26);
    k.box(x - 40, 790, 80, 70, C.w, 3); k.t(String(i + 1), x, 825, C.w, 44, 'center', 700);
  });
}

function sdPress(k, g, sim, sys, fm, sw) {
  k.title('CAB PRESS', 30, 40);
  const cab = sys.cabAlt || 0, dp = fm.onGround ? 0 : Math.max(0, (fm.alt / FT - cab) / 4200);
  k.t('LDG ELEV', 520, 60, C.w, 30); k.t('AUTO', 680, 60, C.g, 32, 'left', 600); k.t(String(Math.round((sim.ap.fp?.dest?.elev ?? 0) / 50) * 50), 900, 60, C.g, 34, 'right', 600); k.t('FT', 910, 60, C.c, 26);
  k.arcGauge(200, 280, 110, dp, 9, { red: 8.6 / 9, txt: dp.toFixed(1), col: C.g, label: 'ΔP' }); k.t('PSI', 200, 440, C.c, 28, 'center');
  const vs = fm.onGround ? 0 : clamp(fm.vs / FT * 60 * 0.2, -750, 750);
  k.arcGauge(500, 280, 110, vs + 2000, 4000, { txt: String(Math.round(vs / 50) * 50), col: C.g, label: 'V/S' }); k.t('FT/MIN', 500, 440, C.c, 28, 'center');
  k.arcGauge(800, 280, 110, cab, 10000, { amber: 0.88, red: 0.95, txt: String(Math.round(cab / 50) * 50), col: C.g, label: 'CAB ALT' }); k.t('FT', 800, 440, C.c, 28, 'center');
  k.t('SYS 1', 500, 560, C.g, 34, 'center', 600);
  k.l([[120, 820], [880, 820]], C.w, 4); k.valve(700, 760, true, false); k.t('OUTFLOW', 700, 700, C.w, 28, 'center');
  k.t('SAFETY', 300, 700, C.w, 28, 'center'); k.valve(300, 760, false, false, C.g);
  k.t('PACK 1', 150, 870, sw.pack1 ? C.g : C.a, 28); k.t('PACK 2', 760, 870, sw.pack2 ? C.g : C.a, 28);
}

function sdElec(k, g, sim, sys, fm, sw, e) {
  k.title('ELEC', 30, 40);
  const bus = (x, y, w, label, on) => { k.box(x, y, w, 56, on ? C.g : C.a, 3); k.t(label, x + w / 2, y + 28, on ? C.g : C.a, 34, 'center', 600); };
  const src = (x, y, label, on, avail, val) => {
    k.box(x, y, 190, 190, avail ? C.w : C.w, 3); k.t(label, x + 95, y + 30, avail ? C.w : C.a, 32, 'center', 600);
    if (avail) { k.t(val[0], x + 120, y + 80, C.g, 36, 'right', 600); k.t('%', x + 130, y + 80, C.c, 26); k.t(val[1], x + 120, y + 120, C.g, 36, 'right', 600); k.t('V', x + 130, y + 120, C.c, 26); k.t(val[2], x + 120, y + 160, C.g, 36, 'right', 600); k.t('HZ', x + 130, y + 160, C.c, 26); }
  };
  // batteries
  [0, 1].forEach(i => {
    const x = i ? 700 : 110, on = sw['bat' + (i + 1)];
    k.box(x, 80, 190, 130, C.w, 3); k.t(`BAT ${i + 1}`, x + 95, 105, on ? C.w : C.a, 32, 'center', 600);
    k.t(sys.batV[i].toFixed(0), x + 120, 150, sys.batV[i] > 25 ? C.g : C.a, 36, 'right', 600); k.t('V', x + 130, 150, C.c, 26);
    k.t(sys.ac ? '0' : on ? '12' : '0', x + 120, 190, C.g, 36, 'right', 600); k.t('A', x + 130, 190, C.c, 26);
    if (!on) k.t('OFF', x + 95, 240, C.w, 30, 'center');
  });
  const dc = sys.dc, ac = sys.ac;
  bus(400, 120, 200, 'DC BAT', dc);
  bus(30, 300, 230, 'DC 1', ac); bus(400, 300, 200, 'DC ESS', dc); bus(740, 300, 230, 'DC 2', ac);
  bus(30, 470, 230, 'AC 1', ac); bus(400, 470, 200, 'AC ESS', ac); bus(740, 470, 230, 'AC 2', ac);
  const g1 = sys.engGen(0), g2 = sys.engGen(1);
  src(40, 640, 'GEN 1', g1, e[0]?.running, ['27', '115', '400']);
  src(770, 640, 'GEN 2', g2, e[1]?.running, ['26', '115', '400']);
  if (sw.apuMaster || sys.apu.avail) src(290, 680, 'APU GEN', sys.apuGenOn, sys.apu.avail, ['31', '115', '400']); else { k.t('APU GEN', 385, 720, C.w, 30, 'center'); }
  if (sys.extAvail) { k.box(520, 680, 190, 150, C.w, 3); k.t('EXT PWR', 615, 710, C.w, 30, 'center', 600); k.t('115', 650, 760, C.g, 36, 'right', 600); k.t('V', 660, 760, C.c, 26); k.t('400', 650, 800, C.g, 36, 'right', 600); k.t('HZ', 660, 800, C.c, 26); }
  // feeds
  const feed = g1 || g2 ? [[135, 640], [135, 526]] : sys.apuGenOn ? [[385, 680], [385, 600], [135, 600], [135, 526]] : sys.extOn ? [[615, 680], [615, 600], [855, 600], [855, 526]] : null;
  if (feed) k.l(feed, C.g, 4);
  if (ac) { k.l([[260, 498], [400, 498]], C.g, 4); k.l([[600, 498], [740, 498]], C.g, 4); k.l([[145, 470], [145, 356]], C.g, 4); k.l([[855, 470], [855, 356]], C.g, 4); }
  k.t('IDG 1', 80, 880, C.w, 28); k.t(e[0]?.running ? '62' : '15', 200, 880, C.g, 30, 'right', 600); k.t('°C', 210, 880, C.c, 24);
  k.t('IDG 2', 820, 880, C.w, 28); k.t(e[1]?.running ? '64' : '15', 940, 880, C.g, 30, 'right', 600); k.t('°C', 950, 880, C.c, 24);
  if (sw.busTie) k.t('BUS TIE', 500, 600, C.w, 28, 'center');
}

function sdHyd(k, g, sim, sys, fm, sw, e) {
  k.title('HYD', 30, 40);
  const cols = [['GREEN', 'G', 200], ['BLUE', 'B', 500], ['YELLOW', 'Y', 800]];
  for (const [name, key, x] of cols) {
    const p = sys.hyd[key], ok = sys.hydOk(key);
    g.fillStyle = ok ? C.g : C.a; g.beginPath(); g.moveTo(x, 70); g.lineTo(x + 24, 110); g.lineTo(x - 24, 110); g.closePath(); g.fill();
    k.t(name, x, 145, ok ? C.w : C.a, 36, 'center', 600);
    k.t(String(Math.round(p / 50) * 50), x, 200, ok ? C.g : C.a, 48, 'center', 600);
    k.l([[x, 230], [x, 560]], ok ? C.g : C.a, 5);
    // pump box
    const pumpOn = key === 'G' ? e[0]?.running && sw.engPump1 : key === 'Y' ? e[1]?.running && sw.engPump2 : sw.bluePump && sys.ac && e.some(x => x.running);
    k.box(x - 45, 560, 90, 90, pumpOn ? C.g : C.a, 4);
    if (pumpOn) k.l([[x, 560], [x, 650]], C.g, 5); else k.t(key === 'B' ? 'OFF' : 'LO', x, 605, C.a, 34, 'center', 600);
    k.t(key === 'G' ? '1' : key === 'Y' ? '2' : 'ELEC', x, 690, C.w, 32, 'center', 600);
    // reservoir
    k.l([[x, 760], [x, 860]], C.w, 4); g.fillStyle = C.g; g.fillRect(x - 6, 780, 12, 70);
  }
  // PTU
  const ptu = sw.ptu && (sys.hydOk('G') !== sys.hydOk('Y'));
  k.t('PTU', 350, 300, C.w, 32, 'center'); k.l([[230, 330], [470, 330]], C.w, 3); k.l([[530, 330], [770, 330]], C.w, 3);
  if (ptu) { g.fillStyle = C.g; g.beginPath(); g.moveTo(470, 318); g.lineTo(500, 330); g.lineTo(470, 342); g.fill(); }
  // yellow electric pump
  if (sw.yellowElec) { k.t('ELEC', 900, 430, C.g, 32, 'center', 600); g.fillStyle = C.g; g.beginPath(); g.moveTo(830, 430); g.lineTo(810, 418); g.lineTo(810, 442); g.fill(); k.l([[810, 430], [860, 430]], C.g, 4); }
  k.t('RAT', 600, 760, C.w, 32); if (sw.ratMan) { g.fillStyle = C.g; g.fillRect(560, 750, 20, 20); }
}

function sdFuel(k, g, sim, sys, fm, sw, e) {
  k.title('FUEL', 30, 40);
  const tot = fm.fuel, ctr = Math.max(0, tot - 12400), wing = (tot - ctr) / 2, inner = Math.max(0, wing - 690), outer = wing - inner;
  k.t('F.USED', 500, 90, C.w, 30, 'center'); k.t('1+2', 500, 125, C.w, 30, 'center'); k.t(String(Math.round((sys.fuelUsed || 0) / 10) * 10), 500, 165, C.g, 42, 'center', 600); k.t('KG', 500, 200, C.c, 26, 'center');
  [0, 1].forEach(i => { const x = i ? 750 : 250, run = e[i]?.running; k.t(String(i + 1), x, 90, C.w, 44, 'center', 700); k.valve(x, 170, sw['master' + (i + 1)] && !sw['fire' + (i + 1)], true); k.l([[x, 192], [x, 330]], run ? C.g : C.w, 4); });
  if (sw.xFeed) { k.l([[250, 260], [750, 260]], C.g, 4); k.valve(500, 260, true, false); } else k.valve(500, 260, false, false, C.w);
  // tank outline
  const tank = [[60, 520], [120, 400], [880, 400], [940, 520], [940, 650], [60, 650], [60, 520]];
  k.l(tank, C.w, 3); k.l([[200, 400], [200, 650]], C.w, 3); k.l([[380, 400], [380, 650]], C.w, 3); k.l([[620, 400], [620, 650]], C.w, 3); k.l([[800, 400], [800, 650]], C.w, 3);
  const pumps = (x, a, b) => { [a, b].forEach((on, j) => { const px = x + (j ? 40 : -40); k.box(px - 20, 340, 40, 40, on ? C.g : C.a, 3); if (on) k.l([[px, 340], [px, 380]], C.g, 4); else k.l([[px - 12, 360], [px + 12, 360]], C.a, 4); }); };
  pumps(290, sw.pumpL1, sw.pumpL2); pumps(500, sw.pumpC1, sw.pumpC2); pumps(710, sw.pumpR1, sw.pumpR2);
  const q = (v, x) => k.t(String(Math.round(v / 10) * 10), x, 580, C.g, 38, 'center', 600);
  q(outer, 130); q(inner, 290); q(ctr, 500); q(inner, 710); q(outer, 870);
  k.t('FOB', 120, 760, C.w, 36); k.t(String(Math.round(tot / 10) * 10), 380, 760, C.g, 44, 'right', 600); k.t('KG', 390, 760, C.c, 28);
  if (!sw.fuelModeSel) k.t('MAN', 500, 690, C.w, 30, 'center');
  k.t('APU', 840, 760, sys.apu.avail ? C.g : C.w, 32, 'center');
}

function sdApu(k, g, sim, sys, fm, sw) {
  k.title('APU', 30, 40);
  const apu = sys.apu;
  if (apu.avail) k.t('AVAIL', 500, 60, C.g, 44, 'center', 700);
  // APU GEN box
  k.box(60, 110, 230, 200, C.w, 3); k.t('APU GEN', 175, 140, apu.avail ? C.w : C.w, 32, 'center', 600);
  if (apu.avail) { k.t('32', 210, 195, C.g, 36, 'right', 600); k.t('%', 220, 195, C.c, 26); k.t('115', 210, 240, C.g, 36, 'right', 600); k.t('V', 220, 240, C.c, 26); k.t('400', 210, 285, C.g, 36, 'right', 600); k.t('HZ', 220, 285, C.c, 26); }
  // bleed
  k.t('APU BLEED', 760, 140, C.w, 30, 'center'); k.t(apu.avail && sw.apuBleed ? '35' : '0', 760, 190, C.g, 40, 'center', 600); k.t('PSI', 820, 190, C.c, 26);
  k.valve(760, 260, apu.avail && sw.apuBleed, true); k.l([[760, 282], [760, 340]], C.w, 4);
  k.l([[40, 380], [960, 380]], C.w, 2);
  k.arcGauge(270, 560, 120, apu.n, 110, { red: 107 / 110, txt: String(Math.round(apu.n)), col: C.g, label: 'N' }); k.t('%', 270, 720, C.c, 28, 'center');
  k.arcGauge(730, 560, 120, apu.egt, 1100, { red: 0.9, txt: String(Math.round(apu.egt / 5) * 5), col: C.g, label: 'EGT' }); k.t('°C', 730, 720, C.c, 28, 'center');
  if (apu.flap > 0.9) k.t('FLAP OPEN', 500, 790, C.g, 34, 'center', 600);
  if (!(sys.fuelPumps.L || sys.fuelPumps.R)) k.t('FUEL LO PR', 500, 850, C.a, 34, 'center', 600);
}

function sdCond(k, g, sim, sys, fm, sw) {
  k.title('COND', 30, 40); k.t('TEMP :', 650, 40, C.w, 32); k.t('°C', 900, 40, C.c, 28);
  k.l([[120, 400], [180, 220], [820, 220], [880, 400], [880, 520], [120, 520], [120, 400]], C.w, 3);
  [['CKPT', 230], ['FWD', 480], ['AFT', 730]].forEach(([n, x]) => { k.t(n, x, 270, C.w, 32, 'center'); k.t('22', x, 330, C.g, 40, 'center', 600); k.t('20', x, 380, C.c, 30, 'center'); });
  k.t('HOT AIR', 820, 640, C.w, 30, 'center'); k.valve(820, 700, sw.hotAir && sys.bleedOk, false);
  k.l([[180, 700], [798, 700]], sw.hotAir && sys.bleedOk ? C.g : C.w, 4);
}

function sdDoor(k, g, sim, sys, fm, sw) {
  k.title('DOOR/OXY', 30, 40); k.t('CKPT', 760, 110, C.w, 30); k.t('1850', 900, 110, C.g, 36, 'right', 600); k.t('PSI', 910, 110, C.c, 24);
  // fuselage outline
  const xs = 360, xe = 640;
  k.l([[500, 90], [xe, 230], [xe, 860], [500, 900], [xs, 860], [xs, 230], [500, 90]], C.w, 3);
  const open = fm.onGround && !sw.beacon && !fm.engines.some(e => e.running);
  const door = (x, y, label, side, isOpen) => { g.strokeStyle = isOpen ? C.a : C.g; g.lineWidth = 4; g.strokeRect(x, y, 36, 60); if (isOpen) { g.fillStyle = C.a; g.fillRect(x, y, 36, 60); } k.t(label, side < 0 ? x - 20 : x + 56, y + 30, isOpen ? C.a : C.g, 28, side < 0 ? 'right' : 'left'); };
  door(xs - 18, 250, 'CABIN', -1, open); door(xe - 18, 250, 'CABIN', 1, false);
  door(xs - 18, 780, 'CABIN', -1, false); door(xe - 18, 780, 'CABIN', 1, open);
  door(xe - 18, 360, 'CARGO', 1, open); door(xe - 18, 640, 'CARGO', 1, false);
  [[xs - 18, 520], [xe - 18, 520]].forEach(([x, y]) => { g.strokeStyle = C.g; g.strokeRect(x, y, 36, 30); });
  k.t('EMER EXIT', 500, 535, C.g, 26, 'center');
  k.t('V/S', 100, 760, C.w, 30); k.t('FT/MIN', 100, 800, C.c, 24); k.t('0', 230, 760, C.g, 34, 'right', 600);
}

function sdWheel(k, g, sim, sys, fm, sw) {
  k.title('WHEEL', 30, 40);
  const gp = fm.gearPos, down = gp > 0.999, transit = gp > 0.001 && !down;
  const tri = (x, y) => { g.strokeStyle = g.fillStyle = down ? C.g : transit ? C.r : C.grey; g.lineWidth = 4; [[0, 0], [52, 0]].forEach(([dx]) => { g.beginPath(); g.moveTo(x + dx, y); g.lineTo(x + dx + 24, y + 40); g.lineTo(x + dx - 24, y + 40); g.closePath(); down ? g.fill() : g.stroke(); }); if (transit) k.t('UNLK', x + 26, y + 70, C.r, 28, 'center', 600); };
  if (sys.dc && gp > 0.001 || true) { tri(474, 130); tri(170, 360); tri(780, 360); }
  k.t('LDG GEAR', 500, 110, C.w, 26, 'center');
  // spoilers
  const spl = fm.spoilerPos;
  for (let i = 0; i < 5; i++) { [-1, 1].forEach(sd => { const x = 500 + sd * (110 + i * 60); g.fillStyle = C.g; g.strokeStyle = C.g; g.lineWidth = 3; g.beginPath(); g.moveTo(x - 14, 260); g.lineTo(x + 14, 260); g.lineTo(x, 260 - 26 - spl * 20); g.closePath(); spl > 0.1 ? g.fill() : k.l([[x - 14, 260], [x + 14, 260]], C.g, 4); k.t(String(i + 1), x, 290, C.w, 22, 'center'); }); }
  // brakes
  const bt = Math.round(sys.brakeT ?? 20);
  [[200, 640], [370, 640], [630, 640], [800, 640]].forEach(([x, y], i) => { k.box(x - 70, y - 50, 140, 140, C.w, 2); k.t(String(bt + (i % 2 ? 5 : 0)), x, y, bt > 300 ? C.a : C.g, 44, 'center', 600); k.t(String(i + 1), x, y + 60, C.w, 30, 'center'); });
  k.t('°C', 500, 640, C.c, 30, 'center'); k.t('REL', 500, 700, C.w, 28, 'center');
  if (fm.autobrake) k.t('AUTO BRK', 500, 820, C.g, 32, 'center', 600);
  if (fm.autobrake) k.t(['', 'LO', 'MED', 'MAX'][fm.autobrake], 500, 860, C.g, 32, 'center', 600);
  if (fm.parkingBrake) k.t('PARK BRK', 500, 470, C.g, 32, 'center', 600);
}

function sdFctl(k, g, sim, sys, fm, sw) {
  k.title('F/CTL', 30, 40);
  const hyd = (x, y) => ['G', 'B', 'Y'].forEach((c, i) => k.t(c, x + i * 30, y, sys.hydOk(c) ? C.g : C.a, 30, 'center', 600));
  // spoilers
  for (let i = 0; i < 5; i++) [-1, 1].forEach(sd => { const x = 500 + sd * (100 + i * 55); k.l([[x - 14, 120], [x + 14, 120]], C.g, 4); k.t(String(i + 1), x, 150, C.w, 22, 'center'); });
  k.t('SPD BRK', 500, 70, C.w, 28, 'center');
  // ailerons
  [['L AIL', 140, -1], ['R AIL', 860, 1]].forEach(([n, x, sd]) => {
    k.t(n, x, 230, C.w, 30, 'center'); k.l([[x, 270], [x, 470]], C.w, 3); k.l([[x - 14, 370], [x + 14, 370]], C.w, 3);
    const d = -sd * (fm.surf?.ur ?? 0) * 90; g.fillStyle = C.g; g.beginPath(); g.moveTo(x + 6, 370 + d); g.lineTo(x + 30, 358 + d); g.lineTo(x + 30, 382 + d); g.fill();
    hyd(x - 30, 500);
  });
  k.t('ELAC', 380, 330, C.w, 30, 'center'); k.box(330, 350, 50, 50, sw.elac1 ? C.g : C.a, 3); k.t('1', 355, 375, sw.elac1 ? C.g : C.a, 30, 'center'); k.box(390, 350, 50, 50, sw.elac2 ? C.g : C.a, 3); k.t('2', 415, 375, sw.elac2 ? C.g : C.a, 30, 'center');
  k.t('SEC', 620, 330, C.w, 30, 'center'); [1, 2, 3].forEach((n, i) => { const on = sw['sec' + n]; k.box(550 + i * 55, 350, 50, 50, on ? C.g : C.a, 3); k.t(String(n), 575 + i * 55, 375, on ? C.g : C.a, 30, 'center'); });
  // elevators and pitch trim
  [['L ELEV', 280], ['R ELEV', 720]].forEach(([n, x]) => {
    k.t(n, x, 560, C.w, 30, 'center'); k.l([[x, 600], [x, 800]], C.w, 3);
    const d = (fm.surf?.up ?? 0) * -90; g.fillStyle = C.g; g.beginPath(); g.moveTo(x + 6, 700 + d); g.lineTo(x + 30, 688 + d); g.lineTo(x + 30, 712 + d); g.fill();
    hyd(x - 30, 840);
  });
  k.t('PITCH TRIM', 500, 600, C.w, 30, 'center'); const tr = (fm.trim || 0) * 13.5; k.t(`${Math.abs(tr).toFixed(1)}°`, 480, 650, C.g, 36, 'right', 600); k.t(tr >= 0 ? 'UP' : 'DN', 495, 650, C.g, 30);
  // rudder
  k.t('RUD', 500, 760, C.w, 30, 'center'); g.strokeStyle = C.w; g.lineWidth = 3; g.beginPath(); g.arc(500, 720, 120, Math.PI * 0.3, Math.PI * 0.7); g.stroke();
  const ra = Math.PI / 2 - (fm.surf?.uy ?? 0) * 0.35; k.l([[500, 720], [500 + Math.cos(ra) * 120, 720 + Math.sin(ra) * 120]], C.g, 5);
}

function sdSts(k, g, sim, sys) {
  k.title('STATUS', 30, 40);
  const inop = [];
  const sw = sys.sw;
  if (!sw.elac1 || !sw.elac2) inop.push('ELAC ' + (!sw.elac1 ? 1 : 2));
  if (!sw.gpws) inop.push('GPWS');
  if (!sys.hydOk('G') && sim.fm.engines.some(e => e.running)) inop.push('G HYD');
  if (!sys.hydOk('Y') && sim.fm.engines.some(e => e.running)) inop.push('Y HYD');
  if (!inop.length) { k.t('NORMAL', 500, 400, C.g, 56, 'center', 700); return; }
  k.t('INOP SYS', 640, 120, C.a, 34, 'left', 600);
  inop.forEach((t, i) => k.t(t, 640, 180 + i * 44, C.a, 34));
}

function sdCruise(k, g, sim, sys, fm, sw, e) {
  k.t('ENGINE', 40, 50, C.w, 40, 'left', 700); k.l([[40, 74], [180, 74]], C.w, 3);
  k.t('F.USED', 500, 90, C.w, 30, 'center'); k.t('KG', 500, 125, C.c, 26, 'center');
  k.t(String(Math.round((sys.fuelUsed || 0) / 20) * 10), 300, 110, C.g, 40, 'center', 600); k.t(String(Math.round((sys.fuelUsed || 0) / 20) * 10), 700, 110, C.g, 40, 'center', 600);
  k.t('OIL', 500, 190, C.w, 30, 'center'); k.t('QT', 500, 225, C.c, 26, 'center'); k.t('15.5', 300, 210, C.g, 40, 'center', 600); k.t('15.0', 700, 210, C.g, 40, 'center', 600);
  k.t('VIB', 500, 290, C.w, 30, 'center'); k.t('(N1)', 500, 325, C.w, 26, 'center'); k.t('0.3', 300, 300, C.g, 38, 'center', 600); k.t('0.3', 700, 300, C.g, 38, 'center', 600);
  k.t('AIR', 40, 440, C.w, 40, 'left', 700); k.l([[40, 464], [100, 464]], C.w, 3);
  const cab = sys.cabAlt || 0, dp = fm.onGround ? 0 : Math.max(0, (fm.alt / FT - cab) / 4200);
  k.t('LDG ELEV AUTO', 550, 440, C.w, 30); k.t(String(Math.round((sim.ap.fp?.dest?.elev ?? 0) / 50) * 50), 900, 440, C.g, 34, 'right', 600); k.t('FT', 910, 440, C.c, 24);
  k.t('ΔP', 600, 520, C.w, 30); k.t(dp.toFixed(1), 760, 520, C.g, 36, 'right', 600); k.t('PSI', 770, 520, C.c, 24);
  k.t('CAB V/S', 600, 580, C.w, 30); k.t(String(fm.onGround ? 0 : Math.round(clamp(fm.vs / FT * 12, -750, 750) / 50) * 50), 840, 580, C.g, 36, 'right', 600); k.t('FT/MIN', 850, 580, C.c, 24);
  k.t('CAB ALT', 600, 640, C.w, 30); k.t(String(Math.round(cab / 50) * 50), 840, 640, C.g, 36, 'right', 600); k.t('FT', 850, 640, C.c, 24);
  k.l([[80, 760], [130, 690], [430, 690], [470, 760], [80, 760]], C.w, 3);
  [['CKPT', 150], ['FWD', 270], ['AFT', 390]].forEach(([n, x]) => { k.t(n, x, 720, C.w, 24, 'center'); k.t('22', x, 800, C.g, 34, 'center', 600); });
}
