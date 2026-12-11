// Primary flight display drawn on a canvas (used by the simple-mode HUD and the A320 panel).
import { DEG, FT, KT, clamp, wrap360 } from '../sim/math.js';

export const AV = { green: '#4fdc6b', amber: '#f2a33a', cyan: '#36c5e0', magenta: '#e05ae0', white: '#f2f5f7', red: '#ff4b3e', sky: '#2c7bd1', ground: '#8a5a2b', bg: '#0d141b', yellow: '#ffe14a' };

export function drawPFD(g, W, H, sim, opts = {}) {
  const fm = sim.fm, ap = sim.ap, s = sim.spec;
  g.save();
  g.clearRect(0, 0, W, H);
  g.fillStyle = AV.bg; g.fillRect(0, 0, W, H);
  const font = (px, w = 500) => `${w} ${px}px "Barlow Condensed", "Arial Narrow", sans-serif`;
  const fmaH = Math.round(H * 0.12);
  const cx = W * 0.44, cy = fmaH + (H - fmaH) * 0.44;
  const R = Math.min(W * 0.25, (H - fmaH) * 0.36);
  const pxDeg = R / 22;
  const pitch = fm.pitch / DEG, roll = fm.roll;
  // ---------------------------------------------------------------- attitude
  g.save();
  g.beginPath(); g.rect(cx - R * 1.05, cy - R * 1.1, R * 2.1, R * 2.15); g.clip();
  g.translate(cx, cy); g.rotate(-roll);
  g.fillStyle = AV.sky; g.fillRect(-R * 3, -R * 6 + pitch * pxDeg, R * 6, R * 6);
  g.fillStyle = AV.ground; g.fillRect(-R * 3, pitch * pxDeg, R * 6, R * 6);
  g.strokeStyle = AV.white; g.lineWidth = 2;
  g.beginPath(); g.moveTo(-R * 3, pitch * pxDeg); g.lineTo(R * 3, pitch * pxDeg); g.stroke();
  g.fillStyle = AV.white; g.font = font(R * 0.11); g.textAlign = 'right'; g.textBaseline = 'middle';
  for (let p = -30; p <= 30; p += 2.5) {
    if (!p) continue;
    const y = (pitch - p) * pxDeg;
    if (Math.abs(y) > R * 1.1) continue;
    const w = p % 10 === 0 ? R * 0.35 : p % 5 === 0 ? R * 0.18 : R * 0.08;
    g.lineWidth = 1.6; g.beginPath(); g.moveTo(-w, y); g.lineTo(w, y); g.stroke();
    if (p % 10 === 0) { g.textAlign = 'right'; g.fillText(Math.abs(p), -w - 4, y); g.textAlign = 'left'; g.fillText(Math.abs(p), w + 4, y); }
  }
  g.restore();
  // bank scale
  g.save(); g.translate(cx, cy);
  g.strokeStyle = AV.white; g.lineWidth = 2;
  for (const a of [-45, -30, -20, -10, 0, 10, 20, 30, 45]) {
    const r = a * DEG, l = a % 30 === 0 ? 14 : 8;
    g.beginPath(); g.moveTo(Math.sin(r) * R, -Math.cos(r) * R); g.lineTo(Math.sin(r) * (R + l), -Math.cos(r) * (R + l)); g.stroke();
  }
  g.rotate(-roll);
  g.fillStyle = AV.yellow; g.beginPath(); g.moveTo(0, -R + 2); g.lineTo(-9, -R + 16); g.lineTo(9, -R + 16); g.closePath(); g.fill();
  // sideslip
  const ss = clamp(fm.ny * 60, -20, 20);
  g.fillRect(-10 + ss, -R + 19, 20, 5);
  g.restore();
  // aircraft symbol
  g.fillStyle = '#111'; g.strokeStyle = AV.yellow; g.lineWidth = 3;
  const wing = (dir) => { g.beginPath(); g.moveTo(cx + dir * R * 0.75, cy - 3); g.lineTo(cx + dir * R * 0.32, cy - 3); g.lineTo(cx + dir * R * 0.32, cy + 12); g.lineTo(cx + dir * R * 0.26, cy + 12); g.lineTo(cx + dir * R * 0.26, cy + 3); g.lineTo(cx + dir * R * 0.75, cy + 3); g.closePath(); g.fill(); g.stroke(); };
  wing(-1); wing(1); g.fillRect(cx - 4, cy - 4, 8, 8); g.strokeRect(cx - 4, cy - 4, 8, 8);
  // flight director
  if (ap.fd && ap.hasAP && !fm.onGround && ap.out.phiCmd !== undefined && ap.engaged) {
    g.strokeStyle = AV.green; g.lineWidth = 3;
    const fdx = clamp((ap.out.phiCmd - roll) / DEG * 2.5, -R * 0.8, R * 0.8);
    const fdy = clamp(-(ap.out.qcmd || 0) / DEG * 12, -R * 0.8, R * 0.8);
    g.beginPath(); g.moveTo(cx + fdx, cy - R * 0.6); g.lineTo(cx + fdx, cy + R * 0.6); g.stroke();
    g.beginPath(); g.moveTo(cx - R * 0.6, cy + fdy); g.lineTo(cx + R * 0.6, cy + fdy); g.stroke();
  }
  // flight path vector
  if (fm.gs > 20 && opts.fpv !== false) {
    const gam = Math.atan2(fm.vs, fm.gs) / DEG, drift = Math.atan2(fm.vel[1], fm.vel[0]) - fm.heading;
    const fx = cx + clamp(Math.sin(drift) / DEG * pxDeg * 57.3 / 57.3, -R, R), fy = cy - (gam - pitch) * pxDeg;
    g.strokeStyle = AV.green; g.lineWidth = 2; g.beginPath(); g.arc(fx, fy, 6, 0, 7); g.moveTo(fx - 16, fy); g.lineTo(fx - 6, fy); g.moveTo(fx + 6, fy); g.lineTo(fx + 16, fy); g.moveTo(fx, fy - 6); g.lineTo(fx, fy - 13); g.stroke();
  }
  // ILS deviation
  if (opts.ls !== false && ap.ils && ap.locDev !== null && ap.locDev !== undefined && Math.abs(ap.locDev) < 10 && ap.ilsDist < 30 * 1852) {
    g.fillStyle = AV.magenta;
    const lx = cx + clamp(-ap.locDev / 2.5, -1, 1) * R * 0.8;
    g.beginPath(); g.moveTo(lx, cy + R * 1.12 - 8); g.lineTo(lx + 9, cy + R * 1.12); g.lineTo(lx, cy + R * 1.12 + 8); g.lineTo(lx - 9, cy + R * 1.12); g.fill();
    if (ap.gsDev !== null) { const gy = cy + clamp(ap.gsDev / 300, -1, 1) * R * 0.8; g.beginPath(); g.moveTo(cx + R * 1.12 - 8, gy); g.lineTo(cx + R * 1.12, gy - 9); g.lineTo(cx + R * 1.12 + 8, gy); g.lineTo(cx + R * 1.12, gy + 9); g.fill(); }
    g.fillStyle = AV.white; for (const k of [-1, -0.5, 0.5, 1]) { g.beginPath(); g.arc(cx + k * R * 0.8, cy + R * 1.12, 3, 0, 7); g.fill(); g.beginPath(); g.arc(cx + R * 1.12, cy + k * R * 0.8, 3, 0, 7); g.fill(); }
  }
  // radio altitude
  const ra = fm.agl / FT;
  if (ra < 2500 && !fm.onGround) { g.fillStyle = ra < (ap.dh || 200) ? AV.amber : AV.green; g.font = font(R * 0.2, 600); g.textAlign = 'center'; g.fillText(Math.round(ra / (ra > 50 ? 10 : 1)) * (ra > 50 ? 10 : 1), cx, cy + R * 0.85); }

  // ---------------------------------------------------------------- speed tape
  const tw = W * 0.12, th = R * 2.1, tx = cx - R * 1.05 - tw - W * 0.025, ty = cy - th / 2;
  const ias = Math.max(fm.ias / KT, 30), pxKt = th / 84;
  g.fillStyle = '#3a4652'; g.fillRect(tx, ty, tw, th);
  g.save(); g.beginPath(); g.rect(tx, ty, tw, th); g.clip();
  g.strokeStyle = AV.white; g.fillStyle = AV.white; g.font = font(R * 0.13); g.textAlign = 'right'; g.lineWidth = 2;
  for (let v = Math.floor((ias - 45) / 10) * 10; v < ias + 45; v += 10) {
    if (v < 30) continue;
    const y = cy - (v - ias) * pxKt;
    g.beginPath(); g.moveTo(tx + tw - 10, y); g.lineTo(tx + tw, y); g.stroke();
    if (v % 20 === 0) g.fillText(v, tx + tw - 14, y);
  }
  // stall / overspeed bands
  const vs = s.speeds.vs * Math.sqrt(fm.mass / s.mass.default) * (1 - 0.18 * (fm.flapPos / Math.max(1, s.flaps.length - 1)));
  g.fillStyle = AV.red; const ys = cy - (vs - ias) * pxKt; if (ys < ty + th) g.fillRect(tx + tw - 6, ys, 6, th);
  const vmax = Math.min(s.speeds.vmo || 999, s.vfe[fm.flapsLever] || 999);
  const yo = cy - (vmax - ias) * pxKt; if (yo > ty) { for (let y = yo; y > ty - 10; y -= 12) { g.fillRect(tx + tw - 6, y - 6, 6, 6); } }
  // speed target
  const tgt = ap.tgtIas || ap.spd;
  if (ap.hasAP) { g.fillStyle = ap.spdManaged ? AV.magenta : AV.cyan; const y = clamp(cy - (tgt - ias) * pxKt, ty, ty + th); g.beginPath(); g.moveTo(tx + tw, y); g.lineTo(tx + tw + 9, y - 7); g.lineTo(tx + tw + 9, y + 7); g.fill(); }
  // speed trend (10 s)
  const trend = (ap.dV || 0) / KT * 10;
  if (Math.abs(trend) > 2) { g.strokeStyle = AV.yellow; g.beginPath(); g.moveTo(tx + tw - 2, cy); g.lineTo(tx + tw - 2, cy - trend * pxKt); g.stroke(); }
  g.restore();
  g.strokeStyle = AV.yellow; g.lineWidth = 3; g.beginPath(); g.moveTo(tx - 4, cy); g.lineTo(tx + tw + 2, cy); g.stroke();
  g.fillStyle = AV.bg; g.strokeStyle = AV.white; g.lineWidth = 1.5; g.fillRect(tx - 2, cy - R * 0.11, tw - 8, R * 0.22); g.strokeRect(tx - 2, cy - R * 0.11, tw - 8, R * 0.22);
  g.fillStyle = AV.white; g.font = font(R * 0.17, 600); g.textAlign = 'center'; g.fillText(Math.round(fm.ias / KT), tx + tw / 2 - 5, cy + 1);
  g.font = font(R * 0.12); g.fillStyle = ap.spdManaged ? AV.magenta : AV.cyan; if (ap.hasAP) g.fillText(Math.round(tgt), tx + tw / 2, ty - R * 0.08);
  g.fillStyle = AV.green; g.fillText(fm.mach > 0.45 ? 'M ' + fm.mach.toFixed(2).slice(1) : 'GS ' + Math.round(fm.gs / KT), tx + tw / 2, ty + th + R * 0.1);

  // ---------------------------------------------------------------- altitude tape
  const ax = cx + R * 1.05 + W * 0.035, aw = W * 0.13;
  const alt = sim.indicatedAlt(), pxFt = th / 1000;
  g.fillStyle = '#3a4652'; g.fillRect(ax, ty, aw, th);
  g.save(); g.beginPath(); g.rect(ax, ty, aw, th); g.clip();
  g.strokeStyle = AV.white; g.fillStyle = AV.white; g.font = font(R * 0.13); g.textAlign = 'left'; g.lineWidth = 2;
  for (let a = Math.floor((alt - 600) / 100) * 100; a < alt + 600; a += 100) {
    const y = cy - (a - alt) * pxFt;
    g.beginPath(); g.moveTo(ax, y); g.lineTo(ax + (a % 500 === 0 ? 14 : 8), y); g.stroke();
    if (a % 500 === 0) g.fillText(a, ax + 17, y);
  }
  // ground
  const gy = cy - (sim.groundAltFt() - alt) * pxFt;
  if (gy < ty + th) { g.fillStyle = 'rgba(160,82,45,0.7)'; g.fillRect(ax, gy, aw, ty + th - gy); }
  if (ap.hasAP) { g.fillStyle = AV.cyan; const y = clamp(cy - (ap.alt - alt) * pxFt, ty, ty + th); g.fillRect(ax, y - 7, 6, 14); }
  g.restore();
  g.strokeStyle = AV.yellow; g.lineWidth = 3; g.beginPath(); g.moveTo(ax - 2, cy); g.lineTo(ax + aw + 4, cy); g.stroke();
  g.fillStyle = AV.bg; g.strokeStyle = AV.white; g.lineWidth = 1.5; g.fillRect(ax + 6, cy - R * 0.11, aw, R * 0.22); g.strokeRect(ax + 6, cy - R * 0.11, aw, R * 0.22);
  g.fillStyle = AV.green; g.font = font(R * 0.17, 600); g.textAlign = 'center'; g.fillText(Math.round(alt / 10) * 10, ax + aw / 2 + 6, cy + 1);
  if (ap.hasAP) { g.fillStyle = AV.cyan; g.font = font(R * 0.13); g.fillText(Math.round(ap.alt), ax + aw / 2, ty - R * 0.08); }
  g.fillStyle = AV.cyan; g.font = font(R * 0.1); g.fillText(sim.baroStd ? 'STD' : 'QNH ' + Math.round(sim.weather.cfg.qnh), ax + aw / 2, ty + th + R * 0.1);
  // vertical speed
  const vx = ax + aw + W * 0.022, vsFpm = fm.vs / FT * 60;
  g.fillStyle = '#3a4652'; g.fillRect(vx, cy - th * 0.38, W * 0.035, th * 0.76);
  const vy = cy - clamp(Math.sign(vsFpm) * Math.sqrt(Math.abs(vsFpm) / 6000), -1, 1) * th * 0.36;
  g.strokeStyle = Math.abs(vsFpm) > 6000 ? AV.amber : AV.green; g.lineWidth = 3; g.beginPath(); g.moveTo(vx + W * 0.035, cy); g.lineTo(vx + 2, vy); g.stroke();
  if (Math.abs(vsFpm) > 200) { g.fillStyle = AV.green; g.font = font(R * 0.11, 600); g.textAlign = 'center'; g.fillText(Math.round(Math.abs(vsFpm) / 100), vx + W * 0.018, vsFpm > 0 ? cy - th * 0.42 : cy + th * 0.42); }

  // ---------------------------------------------------------------- heading
  const hy = ty + th + R * 0.28, hw = R * 2.1, hx = cx - hw / 2, hh = R * 0.2;
  const hdg = wrap360(fm.heading / DEG), pxH = hw / 50;
  g.fillStyle = '#3a4652'; g.fillRect(hx, hy, hw, hh);
  g.save(); g.beginPath(); g.rect(hx, hy, hw, hh); g.clip();
  g.strokeStyle = AV.white; g.fillStyle = AV.white; g.font = font(R * 0.12); g.textAlign = 'center'; g.lineWidth = 2;
  for (let h = Math.floor((hdg - 30) / 5) * 5; h < hdg + 30; h += 5) {
    const x = cx + (h - hdg) * pxH;
    g.beginPath(); g.moveTo(x, hy); g.lineTo(x, hy + (h % 10 === 0 ? 10 : 6)); g.stroke();
    if (h % 10 === 0) g.fillText(String(wrap360(h) / 10 | 0).padStart(2, '0'), x, hy + hh * 0.7);
  }
  if (ap.hasAP) { g.fillStyle = AV.cyan; const d = ((ap.hdg - hdg + 540) % 360) - 180; g.fillRect(cx + clamp(d, -25, 25) * pxH - 3, hy, 6, 12); }
  const trk = wrap360(Math.atan2(fm.vel[1], fm.vel[0]) / DEG);
  if (fm.gs > 10) { g.fillStyle = AV.green; const d = ((trk - hdg + 540) % 360) - 180; g.beginPath(); g.moveTo(cx + d * pxH, hy + 2); g.lineTo(cx + d * pxH - 5, hy + 10); g.lineTo(cx + d * pxH + 5, hy + 10); g.fill(); }
  g.restore();
  g.strokeStyle = AV.yellow; g.lineWidth = 3; g.beginPath(); g.moveTo(cx, hy - 6); g.lineTo(cx, hy + hh * 0.5); g.stroke();

  // ---------------------------------------------------------------- FMA
  g.strokeStyle = '#5a6672'; g.lineWidth = 1;
  const cols = 5, cw = W / cols;
  for (let i = 1; i < cols; i++) { g.beginPath(); g.moveTo(i * cw, 4); g.lineTo(i * cw, fmaH - 4); g.stroke(); }
  g.font = font(fmaH * 0.36, 600); g.textAlign = 'center'; g.textBaseline = 'middle';
  const fma = sim.fma();
  fma.forEach((c, i) => { c.forEach((t, j) => { if (!t) return; g.fillStyle = t.c || AV.green; g.fillText(t.t, (i + 0.5) * cw, fmaH * (j ? 0.72 : 0.3)); if (t.box) { const w = g.measureText(t.t).width + 8; g.strokeStyle = AV.white; g.strokeRect((i + 0.5) * cw - w / 2, fmaH * (j ? 0.72 : 0.3) - fmaH * 0.2, w, fmaH * 0.4); } }); });
  g.restore();
}
