# Sounds

The aircraft, cockpit and warning sounds come from FlightGear aircraft. They are free software
under the GNU General Public License, version 2 (the licence text is in `../models/COPYING`).
`scripts/fg/sounds.mjs` converted them: it cut them to seamless loops, levelled them and saved
them as MP3. The volume and pitch curves in `src/app/audio.js` follow those aircraft's own sound
configuration files.

| Folder | Sounds | From |
| --- | --- | --- |
| `jet/`, `fx/`, `ck/`, `gpws/` | CFM56 engines (outside and cockpit), APU, packs, wind, rolling, touchdown, gear, flaps, rain, thunder, cockpit switches, chimes, warnings, radio-altitude callouts | FGAddon `A320-family` (Josh Davidson, Jonathan Redpath, Matthew Maring and the A320-family developers) |
| `prop/tp-*` | Turboprop running, propeller, starter, shutdown | FGAddon `Beechcraft-King-Air` (Emmanuel Baranger et al.) |
| `prop/p-*` | Piston engine, idle, start, crank, cut-off | [c172p-team/c172p](https://github.com/c172p-team/c172p) (David Megginson, Gilberto Agostinho, Wayne Bragg and the C172P team) |

FGAddon is the FlightGear aircraft repository: <https://sourceforge.net/p/flightgear/fgaddon/>.
The pushback tug, radio clicks and some beeps are made in the browser.
