// Panel geometry for the A320 cockpit, drawn after photographs of the real flight deck.
// Every page is a fixed-size board (in board pixels) that the cockpit scales to the window, so
// the modules keep the real proportions: Dzus-fastened blue-grey plates, white engraved
// legends, green synoptic flow lines on HYD / FUEL / ELEC / AIR COND, Airbus square
// push-buttons (amber FAULT above, boxed white OFF or blue ON below), white pointer selectors,
// bat-handle toggles and red guards.
//
// Positions follow the panels as fitted: overhead left column ADIRS, FLT CTL, EVAC, EMER ELEC
// PWR, GPWS, RCDR, OXYGEN, CALLS, WIPER; centre FIRE, HYD, FUEL, ELEC, AIR COND, ANTI ICE /
// PROBE HEAT / CABIN PRESS, EXT LT / APU / INT LT + SIGNS; right column FLT CTL, CARGO SMOKE,
// VENTILATION, ENG MAN START, WIPER. Main panel: glareshield (MASTER WARN/CAUT, EFIS CP, FCU),
// PFD + ND, standby instruments, E/WD over SD, landing gear column. Pedestal: MCDU, ECAM
// control panel, thrust quadrant with speed brake, trim wheels and flaps, ENG MASTER / MODE,
// RMP, ATC/TCAS, parking brake and rudder trim.

export const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const plain = s => esc(String(s).replace(/<br>/g, ' '));

// absolute placement inside a module; x is the centre of the control, y its top
const at = (x, y, html, cls = '') => `<div class="at${cls ? ' ' + cls : ''}" style="left:${x}px;top:${y}px">${html}</div>`;
// panel text (sub-titles, scale marks)
export const T = (x, y, t, cls = '') => `<span class="ttl${cls ? ' ' + cls : ''}" style="left:${x}px;top:${y}px">${t}</span>`;

// Airbus push-button: x is the centre and y the top of the 36 px face. bot is the lower legend
// (OFF / ON / MAN / ALTN / DISC), top the upper one (FAULT / AVAIL / ALIGN / OPEN / ...).
// guard: 'red' (flip cover) or 'grid' (IDG striped cover); both need a first click to lift.
export const PB = (x, y, sw, name, bot = 'OFF', top = 'FAULT', o = {}) => at(x, y,
  `<button class="pb${o.guard ? ' guarded' : ''}${o.cls ? ' ' + o.cls : ''}" data-sw="${sw}" data-bot="${bot}" data-top="${top}"${o.guard ? ` data-guard="${o.gk || sw}"` : ''} aria-label="${plain(name)}">` +
  `<span class="pb-name">${name}</span><span class="pb-face"><i class="top">${top}</i><i class="bot">${bot}</i></span>${o.guard ? `<span class="guard ${o.guard}"></span>` : ''}</button>`);
// small round push-button (TEST, CVR ERASE, MECH ...)
export const RND = (x, y, sw, name) => at(x, y, `<button class="rnd" data-sw="${sw}" aria-label="${plain(name)}"><span class="pb-name">${name}</span><span class="rnd-face"></span></button>`);
// annunciator light (ON BAT, RAT & EMER GEN FAULT, SMOKE ...)
export const ANN = (x, y, key, l1, l2 = '', name = '') => at(x, y, `<div class="ann" data-ann="${key}">${name ? `<span class="pb-name">${name}</span>` : ''}<span class="ann-face"><i>${l1}</i><i>${l2}</i></span></div>`);
// bat-handle toggle switch: x is the lever, positions listed top to bottom as engraved on the panel
export const TOG = (x, y, sw, name, pos) => `<div class="tog" style="left:${x}px;top:${y}px;--n:${pos.length}" data-tog="${sw}" role="radiogroup" aria-label="${plain(name)}"><span class="pb-name">${name}</span><span class="tog-lever"><i></i></span><span class="tog-pos">${pos.map(([v, l]) => `<button role="radio" data-v="${v}">${l}</button>`).join('')}</span></div>`;
// rotary selector: (x, y) is the knob centre, labels on an arc above it.
// o.r knob radius, o.span total arc in degrees, o.style 'bat' (pointer bar) or 'round' (fluted)
export const KNOB = (x, y, sw, name, pos, o = {}) => {
  const r = o.r || 15, R = r + (o.gap || 12), span = o.span ?? (pos.length > 3 ? 150 : 100);
  const labels = pos.map(([v, l], i) => {
    const a = pos.length === 1 ? 0 : -span / 2 + span * i / (pos.length - 1), ar = a * Math.PI / 180;
    return `<button role="radio" data-v="${v}" data-a="${a.toFixed(1)}" style="left:${(Math.sin(ar) * R).toFixed(1)}px;top:${(-Math.cos(ar) * R).toFixed(1)}px">${l}</button>`;
  }).join('');
  return `<div class="rot ${o.style || 'bat'}" style="left:${x}px;top:${y}px;--r:${r}px" data-rot="${sw}" role="radiogroup" aria-label="${plain(name || sw)}">${name ? `<span class="pb-name" style="top:${-R - 22}px">${name}</span>` : ''}${labels}<button class="rot-knob" aria-label="Turn ${plain(name || sw)}"><i></i></button></div>`;
};
// FCU / EFIS push-button with the three green bars that light when the mode is on
export const LB = (x, y, id, label, attr = 'data-fcu', w = 44) => at(x, y, `<button class="fcu-b" ${attr}="${id}" style="width:${w}px"><span>${label}</span><i></i></button>`);

// module plate. o.title engraved at the top, o.side printed down both edges (HYD, FUEL ...)
export const MOD = (x, y, w, h, inner, o = {}) =>
  `<section class="mod${o.cls ? ' ' + o.cls : ''}" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px">` +
  (o.title ? `<h4>${o.title}</h4>` : '') +
  (o.side ? `<b class="side l">${[...o.side].join('<br>')}</b><b class="side r">${[...o.side].join('<br>')}</b>` : '') +
  (o.svg || '') + inner + '<i class="scr a"></i><i class="scr b"></i><i class="scr c"></i><i class="scr d"></i></section>';

// green synoptic lines and white boxed captions. paths: SVG path strings ('>' suffix = arrow head)
export const SYN = (w, h, paths, boxes = [], extra = '') => `<svg class="syn" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">
  <defs><marker id="ah" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L8 4 L0 8 z" fill="#45d468"/></marker></defs>
  ${paths.map(p => p.endsWith('>') ? `<path d="${p.slice(0, -1)}" marker-end="url(#ah)"/>` : `<path d="${p}"/>`).join('')}
  ${boxes.map(([x, y, bw, bh, t]) => `<rect x="${x}" y="${y}" width="${bw}" height="${bh}"/><text x="${x + bw / 2}" y="${y + bh / 2 + 0.5}">${t}</text>`).join('')}
  ${extra}</svg>`;

// ===================================================================== OVERHEAD (1200 x 1040)
export const OVH = { w: 1200, h: 1040 };
export function overheadHTML() {
  const L = 10, C = 310, Rx = 900, LW = 290, CW = 580;
  const left = [
    MOD(L, 10, LW, 255,
      PB(55, 34, 'irPb1', 'IR 1', 'OFF', 'ALIGN') + PB(145, 34, 'irPb3', 'IR 3', 'OFF', 'ALIGN') + PB(235, 34, 'irPb2', 'IR 2', 'OFF', 'ALIGN') +
      ANN(145, 80, 'onbat', 'ON BAT') +
      KNOB(55, 150, 'ir1', 'IR 1', [['OFF', 'OFF'], ['NAV', 'NAV'], ['ATT', 'ATT']], { style: 'white' }) +
      KNOB(145, 150, 'ir3', 'IR 3', [['OFF', 'OFF'], ['NAV', 'NAV'], ['ATT', 'ATT']], { style: 'white' }) +
      KNOB(235, 150, 'ir2', 'IR 2', [['OFF', 'OFF'], ['NAV', 'NAV'], ['ATT', 'ATT']], { style: 'white' }) +
      PB(55, 200, 'adr1', 'ADR 1') + PB(145, 200, 'adr3', 'ADR 3') + PB(235, 200, 'adr2', 'ADR 2'), { title: 'ADIRS' }),
    MOD(L, 270, LW, 78, PB(70, 32, 'elac1', 'ELAC 1') + PB(145, 32, 'sec1', 'SEC 1') + PB(220, 32, 'fac1', 'FAC 1'), { title: 'FLT CTL' }),
    MOD(L, 353, LW, 74, PB(60, 30, 'evacCmd', 'COMMAND', 'ON', 'EVAC') + RND(145, 34, 'evacHorn', 'HORN SHUT OFF') + TOG(225, 30, 'evacCapt', 'CAPT & PURS', [['CAPT', 'CAPT'], ['CP', 'CAPT &amp; PURS']]), { title: 'EVAC' }),
    MOD(L, 432, LW, 84, RND(42, 38, 'emerGenTest', 'EMER GEN TEST') + PB(110, 34, 'gen1Line', 'GEN 1 LINE', 'OFF', 'SMOKE') + ANN(178, 36, 'ratEmer', 'FAULT', '', 'RAT &amp;<br>EMER GEN') + PB(245, 34, 'ratMan', 'MAN ON', 'ON', '', { guard: 'red', gk: 'ratElec', cls: 'nolegend' }), { title: 'EMER ELEC PWR' }),
    MOD(L, 521, LW, 80, PB(40, 34, 'gpwsTerr', 'TERR') + PB(95, 34, 'gpws', 'SYS') + PB(150, 34, 'gpwsGs', 'G/S MODE') + PB(205, 34, 'gpwsFlap', 'FLAP MODE') + PB(258, 34, 'ldgFlap3', 'LDG FLAP 3', 'ON', ''), { title: 'GPWS' }),
    MOD(L, 606, LW, 72, PB(60, 30, 'rcdrGnd', 'GND CTL', 'ON', '') + RND(145, 34, 'cvrErase', 'CVR ERASE') + RND(225, 34, 'cvrTest', 'CVR TEST'), { title: 'RCDR' }),
    MOD(L, 683, LW, 80, PB(55, 34, 'maskMan', 'MASK MAN ON', 'ON', '', { guard: 'red', cls: 'nolegend' }) + PB(145, 34, 'paxOxy', 'PASSENGER', 'SYS ON', '') + PB(230, 34, 'crewOxy', 'CREW SUPPLY'), { title: 'OXYGEN' }),
    MOD(L, 768, LW, 70, RND(42, 32, 'callMech', 'MECH') + RND(105, 32, 'callFwd', 'FWD') + RND(168, 32, 'callAft', 'AFT') + PB(240, 28, 'callEmer', 'EMER', 'ON', 'CALL'), { title: 'CALLS' }),
    MOD(L, 843, LW, 120, RND(70, 52, 'rainRpl', 'RAIN RPLNT') + KNOB(190, 80, 'wiper', 'WIPER', [['OFF', 'OFF'], ['SLOW', 'SLOW'], ['FAST', 'FAST']], { style: 'white' }), { title: '' }),
    MOD(L, 968, LW, 62, '', { cls: 'blank' }),
  ];
  const right = [
    MOD(Rx, 10, LW, 125, T(145, 50, 'MAINTENANCE PANEL', 'dim'), { cls: 'blank' }),
    MOD(Rx, 140, LW, 125, T(145, 50, '', 'dim'), { cls: 'blank' }),
    MOD(Rx, 270, LW, 78, PB(50, 32, 'elac2', 'ELAC 2') + PB(115, 32, 'sec2', 'SEC 2') + PB(180, 32, 'sec3', 'SEC 3') + PB(245, 32, 'fac2', 'FAC 2'), { title: 'FLT CTL' }),
    MOD(Rx, 353, LW, 70, PB(245, 26, 'aftIsol', 'AFT ISOL VALVE'), { title: 'CARGO VENT' }),
    MOD(Rx, 428, LW, 92, PB(45, 40, 'discFwd', 'DISCH', 'DISCH', '', { guard: 'red', cls: 'nolegend' }) + ANN(100, 42, 'smokeFwd', 'SMOKE', '', 'FWD') + RND(145, 44, 'smokeTest', 'TEST') + ANN(190, 42, 'smokeAft', 'SMOKE', '', 'AFT') + PB(245, 40, 'discAft', 'DISCH', 'DISCH', '', { guard: 'red', cls: 'nolegend' }), { title: 'CARGO SMOKE' }),
    MOD(Rx, 525, LW, 80, PB(50, 34, 'blower', 'BLOWER', 'OVRD') + PB(115, 34, 'extract', 'EXTRACT', 'OVRD') + PB(240, 34, 'cabFans', 'CAB FANS'), { title: 'VENTILATION' }),
    MOD(Rx, 610, LW, 80, PB(110, 34, 'manStart1', '1', 'ON', '') + PB(180, 34, 'manStart2', '2', 'ON', '') + T(145, 18, 'MAN START'), { title: 'ENG' }),
    MOD(Rx, 695, LW, 120, KNOB(100, 80, 'wiperR', 'WIPER', [['OFF', 'OFF'], ['SLOW', 'SLOW'], ['FAST', 'FAST']], { style: 'white' }) + RND(220, 52, 'rainRplR', 'RAIN RPLNT'), { title: '' }),
    MOD(Rx, 820, LW, 210, '', { cls: 'blank' }),
  ];
  // ---- centre column
  const fireSvg = '';
  const fire = MOD(C, 10, CW, 140,
    ['fire1', 'fireApu', 'fire2'].map((k, i) => {
      const x = [110, 290, 470][i], n = ['ENG 1', 'APU', 'ENG 2'][i];
      return at(x, 14, `<button class="fire" data-sw="${k}" aria-label="${n} fire push-button"><span>${n}</span><b>FIRE</b><small>PUSH</small></button>`);
    }).join('') +
    RND(40, 92, 'fireTest1', 'TEST') + PB(92, 86, 'agent11', 'AGENT 1', 'DISCH', 'SQUIB', { cls: 'agent' }) + PB(150, 86, 'agent12', 'AGENT 2', 'DISCH', 'SQUIB', { cls: 'agent' }) +
    RND(240, 92, 'fireTestApu', 'TEST') + PB(310, 86, 'agentApu', 'AGENT', 'DISCH', 'SQUIB', { cls: 'agent' }) +
    PB(430, 86, 'agent21', 'AGENT 1', 'DISCH', 'SQUIB', { cls: 'agent' }) + PB(488, 86, 'agent22', 'AGENT 2', 'DISCH', 'SQUIB', { cls: 'agent' }) + RND(540, 92, 'fireTest2', 'TEST'),
    { svg: fireSvg });
  const hyd = MOD(C, 155, CW, 110,
    PB(100, 56, 'engPump1', 'ENG 1 PUMP') + PB(180, 56, 'ratMan', 'RAT MAN ON', 'ON', '', { guard: 'red', cls: 'nolegend' }) +
    PB(265, 56, 'bluePump', 'ELEC PUMP') + PB(360, 56, 'ptu', 'PTU') + PB(450, 56, 'engPump2', 'ENG 2 PUMP') + PB(528, 56, 'yellowElec', 'ELEC PUMP', 'ON') +
    T(265, 100, 'AUTO', 'tiny') + T(360, 100, 'AUTO', 'tiny'),
    { side: 'HYD', svg: SYN(CW, 110, ['M100 0 V30', 'M265 0 V30', 'M450 0 V30', 'M528 0 V30', 'M450 10 H528', 'M100 18 H252 M278 18 H450', 'M360 18 V30', 'M180 0 V30'], [[156, 2, 48, 14, 'BLUE'], [70, 2, 0, 0, '']]) });
  const fuel = MOD(C, 270, CW, 130,
    PB(290, 30, 'xFeed', 'X FEED', 'ON', 'OPEN') +
    PB(85, 90, 'pumpL1', '1') + PB(145, 90, 'pumpL2', '2') + T(115, 60, 'L TK PUMPS') +
    PB(232, 90, 'pumpC1', 'CTR TK<br>PUMP 1') + PB(290, 90, 'fuelModeSel', 'MODE SEL', 'MAN') + PB(348, 90, 'pumpC2', 'CTR TK<br>PUMP 2') +
    PB(435, 90, 'pumpR1', '1') + PB(495, 90, 'pumpR2', '2') + T(465, 60, 'R TK PUMPS') + T(290, 126, 'AUTO', 'tiny'),
    { side: 'FUEL', svg: SYN(CW, 130, ['M115 48 V24>', 'M115 48 H272', 'M308 48 H465', 'M465 48 V24>', 'M230 48 V24>', 'M232 74 V48', 'M348 74 V48', 'M85 74 V70 H100 M130 70 H145 V74', 'M115 56 V48', 'M435 74 V70 H450 M480 70 H495 V74', 'M465 56 V48'], [[80, 8, 70, 16, 'ENG 1'], [208, 8, 44, 16, 'APU'], [430, 8, 70, 16, 'ENG 2']]) });
  const elec = MOD(C, 405, CW, 192,
    at(195, 8, '<output class="volt" data-v="0"></output>') + at(385, 8, '<output class="volt" data-v="1"></output>') + T(195, 34, 'BAT 1', 'tiny') + T(385, 34, 'BAT 2', 'tiny') +
    PB(265, 26, 'bat1', '1') + PB(315, 26, 'bat2', '2') + T(290, 6, 'BAT') +
    PB(40, 70, 'galyCab', 'GALY &amp;<br>CAB') + PB(395, 52, 'acEssFeed', 'AC ESS FEED', 'ALTN') + PB(540, 70, 'commercial', 'COMMER-<br>CIAL') +
    PB(40, 146, 'idg1', 'IDG 1', 'DISC', 'FAULT', { guard: 'grid' }) + PB(105, 146, 'gen1', 'GEN 1') + PB(200, 146, 'apuGen', 'APU GEN') + PB(290, 146, 'busTie', 'BUS TIE') +
    PB(380, 146, 'extPwr', 'EXT PWR', 'ON', 'AVAIL') + PB(475, 146, 'gen2', 'GEN 2') + PB(540, 146, 'idg2', 'IDG 2', 'DISC', 'FAULT', { guard: 'grid' }) + T(290, 184, 'AUTO', 'tiny'),
    { side: 'ELEC', svg: SYN(CW, 192, ['M105 26 V90', 'M475 26 V90', 'M140 98 H245', 'M335 98 H440', 'M395 88 V98', 'M105 106 V120 H272 M308 120 H475 V106', 'M200 120 V128', 'M380 120 V128', 'M140 17 H165', 'M225 17 H247 M333 17 H355', 'M415 17 H440'], [[70, 9, 70, 16, 'DC BUS 1'], [440, 9, 70, 16, 'DC BUS 2'], [70, 90, 70, 16, 'AC BUS 1'], [245, 90, 90, 16, 'AC ESS BUS'], [440, 90, 70, 16, 'AC BUS 2']]) });
  const temp = [['C', 'COLD'], ['M', ''], ['H', 'HOT']];
  const air = MOD(C, 602, CW, 195,
    KNOB(70, 62, 'packFlow', 'PACK FLOW', [['LO', 'LO'], ['NORM', 'NORM'], ['HI', 'HI']], { style: 'white' }) +
    KNOB(215, 58, 'tCkpt', '', temp, { style: 'white' }) + KNOB(300, 58, 'tFwd', '', temp, { style: 'white' }) + KNOB(385, 58, 'tAft', '', temp, { style: 'white' }) +
    PB(505, 30, 'hotAir', 'HOT AIR') +
    PB(55, 104, 'pack1', 'PACK 1') + PB(525, 104, 'pack2', 'PACK 2') +
    PB(120, 150, 'bleed1', 'ENG 1 BLEED') + PB(210, 150, 'ramAir', 'RAM AIR', 'ON', '', { guard: 'red', cls: 'nolegend' }) + PB(300, 150, 'apuBleed', 'APU BLEED', 'ON') + PB(450, 150, 'bleed2', 'ENG 2 BLEED') +
    KNOB(375, 166, 'xBleed', 'X BLEED', [['SHUT', 'SHUT'], ['AUTO', 'AUTO'], ['OPEN', 'OPEN']], { style: 'white', gap: 8 }),
    { side: 'AIR COND', svg: SYN(CW, 195, ['M245 16 H262', 'M338 16 H347', 'M423 16 H487', 'M171 102 H425', 'M215 102 V80', 'M300 102 V80', 'M385 102 V80', 'M143 110 V126', 'M453 110 V126', 'M120 126 H368 M382 126 H450', 'M120 126 V134', 'M450 126 V134', 'M300 126 V134'], [[185, 8, 60, 16, 'COCKPIT'], [262, 8, 76, 16, 'FWD CABIN'], [347, 8, 76, 16, 'AFT CABIN'], [115, 94, 56, 16, 'PACK 1'], [425, 94, 56, 16, 'PACK 2']],
      '<circle cx="375" cy="126" r="6" class="valve"/><text x="168" y="121" class="sm">START</text><text x="414" y="121" class="sm">START</text>') });
  const ai = MOD(C, 802, 225, 80, PB(40, 34, 'wingAI', 'WING', 'ON') + PB(125, 34, 'eng1AI', 'ENG 1', 'ON') + PB(185, 34, 'eng2AI', 'ENG 2', 'ON'), { title: 'ANTI ICE' });
  const probe = MOD(C + 230, 802, 80, 80, PB(40, 34, 'probeHeat', 'AUTO', 'ON', ''), { title: 'PROBE/WINDOW<br>HEAT', cls: 'tight' });
  const press = MOD(C + 315, 802, 265, 80,
    TOG(28, 30, 'manVs', 'MAN V/S CTL', [['UP', 'UP'], ['N', ''], ['DN', 'DN']]) + PB(105, 34, 'pressMode', 'MODE SEL', 'MAN') +
    KNOB(170, 52, 'ldgElev', 'LDG ELEV', [['AUTO', 'AUTO'], ['-2', '-2'], ['0', '0'], ['4', '4'], ['8', '8'], ['14', '14']], { style: 'white', r: 12, gap: 9, span: 200 }) +
    PB(232, 34, 'ditching', 'DITCHING', 'ON', '', { guard: 'red', cls: 'nolegend' }), { title: 'CABIN PRESS' });
  const extlt = MOD(C, 887, 300, 150,
    TOG(30, 32, 'strobe', 'STROBE', [['ON', 'ON'], ['AUTO', 'AUTO'], ['OFF', 'OFF']]) + TOG(100, 32, 'beacon', 'BEACON', [['true', 'ON'], ['false', 'OFF']]) +
    TOG(170, 32, 'wing', 'WING', [['true', 'ON'], ['false', 'OFF']]) + TOG(238, 32, 'navLogo', 'NAV &amp; LOGO', [['2', '2'], ['1', '1'], ['OFF', 'OFF']]) +
    TOG(30, 100, 'rwyTurnoff', 'RWY TURN OFF', [['true', 'ON'], ['false', 'OFF']]) + TOG(100, 100, 'landL', 'L', [['ON', 'ON'], ['OFF', 'OFF'], ['RETRACT', 'RETRACT']]) +
    TOG(170, 100, 'landR', 'R', [['ON', 'ON'], ['OFF', 'OFF'], ['RETRACT', 'RETRACT']]) + TOG(238, 100, 'nose', 'NOSE', [['TO', 'T.O.'], ['TAXI', 'TAXI'], ['OFF', 'OFF']]) + T(135, 74, 'LAND'),
    { title: 'EXT LT' });
  const apu = MOD(C + 305, 887, 80, 150, PB(40, 40, 'apuMaster', 'MASTER SW', 'ON') + PB(40, 104, 'apuStart', 'START', 'ON', 'AVAIL'), { title: 'APU' });
  const intlt = MOD(C + 390, 887, 190, 150,
    KNOB(28, 46, 'ovhdLt', '', [['OFF', 'OFF'], ['BRT', 'BRT']], { style: 'round', r: 10, gap: 6 }) + T(28, 64, 'OVHD INTEG LT', 'tiny') +
    TOG(70, 30, 'iceInd', 'ICE IND &amp;<br>STBY COMPASS', [['ON', 'ON'], ['OFF', 'OFF']]) + TOG(112, 30, 'dome', 'DOME', [['BRT', 'BRT'], ['DIM', 'DIM'], ['OFF', 'OFF']]) +
    TOG(152, 30, 'annLt', 'ANN LT', [['TEST', 'TEST'], ['BRT', 'BRT'], ['DIM', 'DIM']]) +
    T(95, 80, 'SIGNS', 'sub') +
    TOG(24, 108, 'seatBelts', 'SEAT BELTS', [['true', 'ON'], ['false', 'OFF']]) + TOG(82, 108, 'noSmoking', 'NO SMOKING', [['ON', 'ON'], ['AUTO', 'AUTO'], ['OFF', 'OFF']]) +
    TOG(140, 108, 'emerExit', 'EMER EXIT LT', [['ON', 'ON'], ['ARM', 'ARM'], ['OFF', 'OFF']]),
    { title: 'INT LT' });
  return `<div class="board ovh-board" style="width:${OVH.w}px;height:${OVH.h}px">${left.join('')}${right.join('')}${fire}${hyd}${fuel}${elec}${air}${ai}${probe}${press}${extlt}${apu}${intlt}</div>`;
}

// ===================================================================== MAIN PANEL (1236 x 736)
export const MAIN = { w: 1236, h: 736 };
export function mainHTML() {
  const mwc = x => at(x, 18, '<button class="mw" data-b="mw" aria-label="Master warning"><span>MASTER<br>WARN</span></button>') + at(x, 62, '<button class="mc" data-b="mc" aria-label="Master caution"><span>MASTER<br>CAUT</span></button>');
  const efis = MOD(70, 8, 336, 106,
    at(48, 8, '<output class="baro-win"></output>') + T(48, 0, 'BARO', 'tiny') +
    at(48, 34, '<div class="fcu-knob baro-knob"><button data-baro="-1" aria-label="QNH down" class="kd">‹</button><span class="k-body"><button data-baro="std" class="k-pull">PULL STD</button><button data-baro="qnh" class="k-push">PUSH</button></span><button data-baro="1" aria-label="QNH up" class="ki">›</button></div>') +
    LB(28, 78, 'fd', 'FD', 'data-efis', 36) + LB(70, 78, 'ls', 'LS', 'data-efis', 36) +
    [['cstr', 'CSTR'], ['wpt', 'WPT'], ['vord', 'VOR.D'], ['ndb', 'NDB'], ['arpt', 'ARPT']].map(([k, l], i) => LB(132 + i * 46, 6, k, l, 'data-efis', 40)).join('') +
    KNOB(170, 72, 'ndMode', '', [['LS', 'LS'], ['VOR', 'VOR'], ['NAV', 'NAV'], ['ARC', 'ARC'], ['PLAN', 'PLAN']], { style: 'round', r: 13, gap: 9, span: 180 }) +
    KNOB(270, 72, 'ndRange', '', [[10, '10'], [20, '20'], [40, '40'], [80, '80'], [160, '160'], [320, '320']], { style: 'round', r: 13, gap: 9, span: 200 }),
    { cls: 'glare-mod' });
  const unit = (k, x, w, labels) => at(x, 6, `<div class="fcu-unit" data-k="${k}" style="width:${w}px"><div class="fcu-lcd"><div class="fcu-labels">${labels.map(l => `<span data-l="${l}">${l}</span>`).join('')}</div><output class="fcu-win"></output></div></div>`) +
    at(x, 54, `<div class="fcu-knob" data-k="${k}"><button class="kd" data-d="-1" aria-label="Turn ${k} left">‹</button><span class="k-body"><button class="k-pull" data-q="${k}" title="Pull: selected">PULL</button><button class="k-push" data-p="${k}" title="Push: managed">PUSH</button></span><button class="ki" data-d="1" aria-label="Turn ${k} right">›</button></div>`);
  const fcu = MOD(414, 8, 760, 106,
    LB(34, 60, 'spdMach', 'SPD<br>MACH') + unit('spd', 118, 84, ['SPD', 'MACH']) +
    LB(190, 60, 'trkFpa', 'HDG V/S<br>TRK FPA', 'data-fcu', 50) + unit('hdg', 272, 90, ['HDG', 'TRK', 'LAT']) + LB(338, 66, 'loc', 'LOC') +
    at(402, 6, '<div class="fcu-mid fcu-lcd"><span data-l="HDGVS">HDG</span><span data-l="VS1">V/S</span><span data-l="TRKFPA">TRK</span><span data-l="FPA1">FPA</span></div>') +
    LB(380, 48, 'ap1', 'AP1', 'data-fcu', 38) + LB(424, 48, 'ap2', 'AP2', 'data-fcu', 38) + LB(402, 76, 'athr', 'A/THR', 'data-fcu', 48) +
    unit('alt', 515, 104, ['ALT', 'LVL/CH']) + LB(464, 66, 'exped', 'EXPED') +
    at(566, 54, KNOB(0, 18, 'altInc', '', [[100, '100'], [1000, '1000']], { style: 'round', r: 9, gap: 7, span: 90 })) +
    LB(611, 10, 'metric', 'METRIC<br>ALT') + unit('vs', 694, 84, ['V/S', 'FPA']) + LB(640, 66, 'appr', 'APPR'),
    { cls: 'glare-mod fcu' });
  const glare = MOD(8, 8, 1220, 122, at(30, 0, '') + mwc(32) + mwc(1190) + at(1120, 30, '<div class="ssp"><span class="pb-name">AUTO LAND</span><i class="autoland"></i></div>'), { cls: 'glare' }) ;
  const du = (k, x, y, s = 280) => `<div class="du" style="left:${x}px;top:${y}px;width:${s}px;height:${s}px"><canvas data-du="${k}"></canvas></div>`;
  const capt = MOD(8, 138, 600, 590,
    du('pfd', 14, 14) + du('nd', 306, 14) +
    LB(300, 312, 'terrNd', 'TERR<br>ON ND', 'data-efis', 50) +
    KNOB(90, 360, 'pfdBrt', 'PFD', [['OFF', 'OFF'], ['BRT', 'BRT']], { style: 'round', r: 11, gap: 7 }) +
    KNOB(190, 360, 'ndBrt', 'ND', [['OFF', 'OFF'], ['BRT', 'BRT']], { style: 'round', r: 11, gap: 7 }) +
    KNOB(450, 360, 'loudSpkr', 'LOUD SPKR', [['OFF', 'OFF'], ['MAX', 'MAX']], { style: 'round', r: 11, gap: 7 }) +
    LB(540, 352, 'pfdNdXfr', 'PFD/ND<br>XFR', 'data-efis', 50) + T(300, 540, 'CAPT', 'dim'), { cls: 'mainp' });
  const center = MOD(616, 138, 432, 590,
    `<div class="du sb" style="left:14px;top:14px;width:118px;height:118px"><canvas data-du="isis"></canvas></div>` +
    `<div class="du sb" style="left:14px;top:142px;width:118px;height:58px"><canvas data-du="clk"></canvas></div>` + T(73, 206, 'CHRONO', 'tiny') +
    du('ewd', 140, 14) + du('sd', 140, 302) +
    KNOB(73, 330, 'ecamUprBrt', 'UPPER', [['OFF', 'OFF'], ['BRT', 'BRT']], { style: 'round', r: 11, gap: 7 }) +
    KNOB(73, 420, 'ecamLwrBrt', 'LOWER', [['OFF', 'OFF'], ['BRT', 'BRT']], { style: 'round', r: 11, gap: 7 }) + T(73, 288, 'ECAM', 'tiny'), { cls: 'mainp' });
  const gear = MOD(1056, 138, 172, 590,
    at(86, 14, '<div class="ldg-ind"><span class="pb-name">LDG GEAR</span><div class="tris"><i data-g="0"></i><i data-g="1"></i><i data-g="2"></i></div></div>') +
    at(70, 80, '<button class="gear-lever" data-b="gear" aria-label="Landing gear lever"><span class="gl-up">UP</span><i class="gl-slot"></i><i class="gl-knob"></i><span class="gl-dn">DOWN</span></button>') +
    at(132, 120, '<i class="gear-arrow"></i>') +
    TOG(46, 270, 'nwStrg', 'A/SKID &amp;<br>N/W STRG', [['ON', 'ON'], ['OFF', 'OFF']]) +
    T(86, 318, 'AUTO/BRK', 'sub') +
    [[1, 'LO'], [2, 'MED'], [3, 'MAX']].map(([v, l], i) => at(34 + i * 52, 346, `<button class="pb ab" data-ab="${v}"><span class="pb-name">${l}</span><span class="pb-face"><i class="top">DECEL</i><i class="bot">ON</i></span></button>`)).join('') +
    at(86, 400, '<canvas class="brk-ind" width="150" height="112" aria-label="Accumulator and brake pressure"></canvas>') +
    T(86, 540, 'BRK FAN', 'tiny') + at(86, 552, '<button class="pb" data-sw="brkFan" data-bot="ON" data-top="HOT" aria-label="Brake fan"><span class="pb-face"><i class="top">HOT</i><i class="bot">ON</i></span></button>'),
    { cls: 'mainp' });
  return `<div class="board main-board" style="width:${MAIN.w}px;height:${MAIN.h}px">${glare}${efis}${fcu}${capt}${center}${gear}</div>`;
}

// ===================================================================== PEDESTAL (1200 x 690)
export const PED = { w: 1200, h: 690 };
export function pedestalHTML() {
  const lsk = side => [0, 1, 2, 3, 4, 5].map(i => at(side === 'L' ? 18 : 342, 42 + i * 30, `<button class="lsk" data-lsk="${side}${i + 1}" aria-label="Line select key ${side}${i + 1}"></button>`)).join('');
  const fkeys = [['DIR', 'DIR'], ['PROG', 'PROG'], ['PERF', 'PERF'], ['INIT', 'INIT'], ['DATA', 'DATA'], ['', ''], ['FPLN', 'F-PLN'], ['RAD', 'RAD<br>NAV'], ['FUEL', 'FUEL<br>PRED'], ['SEC', 'SEC<br>F-PLN'], ['ATC', 'ATC<br>COMM'], ['MENU', 'MCDU<br>MENU']];
  const mcdu = MOD(10, 10, 360, 340,
    at(180, 26, '<canvas class="mcdu-scr" width="560" height="400" aria-label="MCDU display"></canvas>') + lsk('L') + lsk('R') +
    fkeys.map(([k, l], i) => k ? at(48 + (i % 6) * 53, 240 + Math.floor(i / 6) * 34, `<button class="mkey" data-mk="${k}">${l}</button>`) : '').join('') +
    at(48, 308, '<button class="mkey" data-mk="UP">↑</button>') + at(101, 308, '<button class="mkey" data-mk="DN">↓</button>') +
    at(250, 308, '<span class="mcdu-ann"><i>FAIL</i><i>FM</i><i>IND</i><i>RDY</i></span>'), { title: '', cls: 'mcdu' });
  const ecp = MOD(390, 10, 420, 120,
    ['ENG', 'BLEED', 'PRESS', 'ELEC', 'HYD', 'FUEL', 'APU', 'COND', 'DOOR', 'WHEEL', 'F/CTL', 'ALL'].map((p, i) => at(40 + (i % 6) * 68, 12 + Math.floor(i / 6) * 34, `<button class="ek" data-ecp="${p}">${p}</button>`)).join('') +
    [['TOCFG', 'T.O<br>CONFIG'], ['EMER', 'EMER<br>CANC'], ['CLR', 'CLR'], ['STS', 'STS'], ['RCL', 'RCL']].map(([k, l], i) => at([40, 108, 210, 312, 380][i], 82, `<button class="ek${k === 'CLR' ? ' clr' : ''}" data-ecp="${k}">${l}</button>`)).join(''),
    { cls: 'ecp' });
  // thrust quadrant: detents from the top. lever position 1 = TOGA, 0.9 = FLX/MCT, 0.78 = CL, 0 = IDLE
  const det = [['TOGA', 1], ['FLX<br>MCT', 0.9], ['CL', 0.78], ['IDLE', 0]];
  const quad = MOD(390, 138, 420, 404,
    // speed brake
    T(46, 10, 'SPEED<br>BRAKE', 'sub') +
    at(46, 46, `<div class="lever-track splr">${[['arm', 'ARM', 0], ['ret', 'RET', 14], ['half', '1/2', 55], ['full', 'FULL', 100]].map(([v, l, y]) => `<button data-spl="${v}" style="--y:${y}%">${l}</button>`).join('')}<span class="lever-handle spl-h"></span></div>`) +
    // pitch trim wheels either side of the levers
    at(110, 46, '<div class="trim-wheel"><button data-trim="1" aria-label="Trim nose up"></button><button data-trim="-1" aria-label="Trim nose down"></button><span class="tw-marks"></span></div>') +
    at(310, 46, '<div class="trim-wheel r"><button data-trim="1" aria-label="Trim nose up"></button><button data-trim="-1" aria-label="Trim nose down"></button><span class="tw-marks"></span></div>') +
    T(110, 22, 'NOSE UP', 'tiny') + T(110, 346, 'NOSE DN', 'tiny') + at(310, 340, '<output class="trim-val"></output>') + T(310, 22, 'PITCH TRIM', 'tiny') +
    // thrust levers
    at(210, 30, `<div class="thr"><div class="thr-track">${det.map(([l, v]) => `<button data-thr="${v}" style="--y:${((1 - v) * 80).toFixed(1)}%">${l}</button>`).join('')}<span class="athr-band"><i>A/THR</i></span><span class="rev-band">REV</span><span class="thr-handle h1"><b>1</b></span><span class="thr-handle h2"><b>2</b></span></div></div>`) +
    // flaps
    T(374, 10, 'FLAPS', 'sub') +
    at(374, 46, `<div class="lever-track flaps">${['0', '1', '2', '3', 'FULL'].map((l, i) => `<button data-flap="${i}" style="--y:${i * 25}%">${l}</button>`).join('')}<span class="lever-handle flap-h"></span></div>`),
    { cls: 'quad' });
  const eng = MOD(390, 550, 420, 130,
    [1, 2].map(i => at(i === 1 ? 110 : 210, 22, `<button class="master" data-sw="master${i}" aria-label="Engine ${i} master switch"><span class="pb-name">ENG ${i}</span><span class="m-on">ON</span><span class="m-slot"><i class="m-lever"></i></span><span class="m-off">OFF</span><span class="m-lt"><i class="fire-l">FIRE</i><i class="fault">FAULT</i></span></button>`)).join('') +
    KNOB(336, 76, 'engMode', 'MODE', [['CRANK', 'CRANK'], ['NORM', 'NORM'], ['IGN', 'IGN<br>START']], { style: 'white', r: 16, gap: 12, span: 110 }) + T(160, 6, 'ENG', 'sub'),
    { cls: 'engp' });
  const left = [
    MOD(10, 358, 360, 150,
      KNOB(60, 80, 'swAttHdg', 'ATT HDG', [['CAPT', 'CAPT 3'], ['NORM', 'NORM'], ['FO', 'F/O 3']], { style: 'white', r: 13 }) +
      KNOB(145, 80, 'swAirData', 'AIR DATA', [['CAPT', 'CAPT 3'], ['NORM', 'NORM'], ['FO', 'F/O 3']], { style: 'white', r: 13 }) +
      KNOB(230, 80, 'swEis', 'EIS DMC', [['CAPT', 'CAPT 3'], ['NORM', 'NORM'], ['FO', 'F/O 3']], { style: 'white', r: 13 }) +
      KNOB(310, 80, 'swEcamNd', 'ECAM/ND XFR', [['CAPT', 'CAPT'], ['NORM', 'NORM'], ['FO', 'F/O']], { style: 'white', r: 13 }), { title: 'SWITCHING' }),
    MOD(10, 514, 360, 166,
      KNOB(70, 80, 'floodLt', 'FLOOD LT MAIN PNL', [['OFF', 'OFF'], ['BRT', 'BRT']], { style: 'round', r: 13 }) +
      KNOB(180, 80, 'pedLt', 'PED', [['OFF', 'OFF'], ['BRT', 'BRT']], { style: 'round', r: 13 }) +
      KNOB(290, 80, 'integLt', 'INTEG LT', [['OFF', 'OFF'], ['BRT', 'BRT']], { style: 'round', r: 13 }) +
      TOG(150, 118, 'ckptDoor', 'COCKPIT DOOR', [['UNLOCK', 'UNLOCK'], ['NORM', 'NORM'], ['LOCK', 'LOCK']]), { title: '' }),
  ];
  const right = [
    MOD(830, 10, 360, 160,
      at(95, 22, '<output class="rmp-act"></output>') + T(95, 10, 'ACTIVE', 'tiny') + at(180, 26, '<button class="rmp-xfer" data-rmp="xfer" aria-label="Transfer standby to active"><span>⇆</span></button>') +
      at(265, 22, '<output class="rmp-stby"></output>') + T(265, 10, 'STBY/CRS', 'tiny') +
      at(265, 60, '<div class="fcu-knob rmp-knob"><button class="kd" data-rmp="-1" aria-label="Outer knob down">«</button><span class="k-body"><button data-rmp="-0.025" class="k-pull">−</button><button data-rmp="0.025" class="k-push">+</button></span><button class="ki" data-rmp="1" aria-label="Outer knob up">»</button></div>') +
      ['VHF1', 'VHF2', 'VHF3', 'HF1', 'HF2', 'AM'].map((l, i) => at(28 + i * 46, 118, `<button class="rk${i === 0 ? ' lit' : ''}">${l.replace(/(\d)/, ' $1')}<i></i></button>`)).join('') +
      TOG(70, 62, 'rmpOn', '', [['ON', 'ON'], ['OFF', 'OFF']]) + T(180, 70, 'SEL', 'tiny'), { title: '', cls: 'rmp' }),
    MOD(830, 178, 360, 212,
      at(250, 20, '<output class="xpdr-code"></output>') +
      KNOB(70, 74, 'xpdr', 'XPDR', [['STBY', 'STBY'], ['AUTO', 'AUTO'], ['ON', 'ON']], { style: 'white', r: 14 }) +
      TOG(150, 52, 'altRptg', 'ALT RPTG', [['ON', 'ON'], ['OFF', 'OFF']]) +
      at(250, 60, `<div class="keypad">${[1, 2, 3, 4, 5, 6, 7, 0].map(n => `<button data-xk="${n}">${n}</button>`).join('')}<button data-xk="clr">CLR</button><button data-xk="ident">IDENT</button></div>`) +
      KNOB(70, 170, 'tcas', 'TCAS', [['STBY', 'STBY'], ['TA', 'TA'], ['TARA', 'TA/RA']], { style: 'white', r: 14 }) +
      KNOB(160, 170, 'tcasRange', 'TRAFFIC', [['THRT', 'THRT'], ['ALL', 'ALL'], ['ABV', 'ABV'], ['BLW', 'BLW']], { style: 'round', r: 12 }), { title: 'ATC', cls: 'atcp' }),
    MOD(830, 398, 360, 150,
      at(90, 30, '<div class="pbrk" data-rot="pbrk" role="radiogroup" aria-label="Parking brake"><span class="pb-name">PARK BRK</span><button role="radio" data-v="OFF" class="pb-off">OFF</button><button role="radio" data-v="ON" class="pb-on">ON</button><button class="rot-knob" aria-label="Turn parking brake"><i></i></button></div>') +
      at(260, 30, '<div class="rud"><span class="pb-name">RUD TRIM</span><output>R 0.0</output><span class="rud-k"></span></div>') + at(260, 118, '<button class="rnd" data-rudreset aria-label="Rudder trim reset"><span class="pb-name">RESET</span><span class="rnd-face"></span></button>'),
      { cls: 'pbrkp' }),
    MOD(830, 556, 360, 124, at(180, 34, '<div class="grav"><span class="pb-name">GRAVITY GEAR EXTN</span><i></i></div>') + T(180, 100, 'TURN 3 TIMES CLOCKWISE', 'tiny'), { cls: 'blank' }),
  ];
  return `<div class="board ped-board" style="width:${PED.w}px;height:${PED.h}px">${mcdu}${ecp}${quad}${eng}${left.join('')}${right.join('')}</div>`;
}
