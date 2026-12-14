# Waypoint

A flight simulator that runs in the browser, on a real-world globe (satellite imagery and terrain),
with real airports, weather, ATC, AI traffic, flight plans with autopilot, and an Airbus A320 with
a cold-and-dark cockpit in Advanced mode.

**Play:** https://adlimos.github.io/Flight-Sim/

Long flights keep going while you are away. Browsers stop a page that is hidden or on a computer
with the lid closed. When it wakes, the sim works out how long it slept and, if the autopilot was
flying, moves the aircraft on: along the flight plan (or the held heading), at its cruise speed and
altitude, burning the fuel it would have burnt. It stops at the top of descent, so the approach is
always yours, or with 30 minutes of fuel left. Below 1,500 ft, or with the autopilot off, the
flight waits.

## Controls (Simple mode)

| Key | Action |
| --- | --- |
| W / S or ↑ / ↓ | Nose down / up (joysticks and gamepads work too) |
| A / D or ← / → | Roll left / right |
| Q / E | Rudder |
| Page Up / Page Down, or = / − | Thrust (F1 idle, F4 full) |
| R (hold) | Reverse thrust |
| F / Shift+F | Flaps down / up |
| G | Landing gear |
| B (hold) | Wheel brakes · P parking brake · Shift+B autobrake |
| / | Speed brakes · Shift+/ arm ground spoilers |
| Z / X | Autopilot / autothrottle |
| Shift+N, Shift+V, Shift+A | Follow flight plan, managed climb/descent, arm approach |
| M | Map and flight plan |
| T | ATC radio (hold V to talk, where the browser supports it) |
| U | Pushback: straight back, Q / E swing the tail, U again to stop (the on-screen Pushback bar has tail-left / tail-right pushes to the taxilane) |
| C, 1–4 | Cameras (the cockpit view, 1, shows the PFD, navigation display and engine display) |
| Tab | Hide / show the A320 panels (Advanced mode) |
| Ctrl+E | Start the engines |
| K | Key help |

Every key can be changed in Settings. In Advanced mode the A320 starts cold and dark: open
**Start-up flow** in the cockpit for the steps, or press Ctrl+E to do them all at once.

## Run it locally

```bash
npm install
npm run dev
```

Then open http://localhost:5173.

## Deploying to GitHub Pages

The workflow in `.github/workflows/pages.yml` builds the site and publishes it on every push.
One-time setup in the repository: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
After that, each push redeploys within a couple of minutes (watch it under the **Actions** tab).

## Aircraft models

Most aircraft use models converted from the [FlightGear](https://www.flightgear.org/) flight
simulator. Their gear, doors, flaps, slats, spoilers, control surfaces, fans and propellers move
with the sim. These models are GPL-licensed; the authors and changes are listed in
[public/models/CREDITS.md](public/models/CREDITS.md). The converter is in `scripts/fg`. The
Extra 330 and Embraer E175 have no FlightGear model and keep the built-in models.
Settings → **Aircraft models** can switch any aircraft back to its built-in model.

### Your own 3D models

Settings → **Aircraft models** imports a `.glb` file for any aircraft; it is stored in your
browser only. To ship models with the site for everyone, put `<aircraft-id>.glb` in
`public/models/` and list it in `public/models/index.json`, for example
`{ "a320": { "name": "a320.glb", "rot": 90 } }`. Free CC0 / CC-BY aircraft models can be found on
Poly Pizza, Sketchfab (filter by downloadable + license) and Quaternius.

## Data

Imagery © Esri World Imagery; terrain from the AWS Terrain Tiles (Terrarium); 3D buildings
© OpenStreetMap contributors via Overpass; airport and navaid data from OurAirports (public domain); the world map outline from Natural Earth (public domain, built by `scripts/build-worldmap.mjs`).

### Airport stands and taxiways

`public/data/gn` holds the real parking stands and taxi networks of about 1,100 airports.
They come from the FlightGear ground networks in
[mherweg/airports](https://github.com/mherweg/airports), which were made from the X-Plane
Scenery Gateway airport data. That data is licensed under the GNU General Public License,
version 2 or later. `scripts/build-groundnets.mjs` converts it: it keeps only the airports in
`public/data/airports.json` and stores the positions in a compact local grid. Airports without
a network get a generated layout.

`public/data/ap` holds the real pavement, painted markings, taxiway lights and signs of about
1,700 large and medium airports, converted by `scripts/build-airports.mjs` from the X-Plane
airport data (`apt.dat`) shipped with FlightGear (GPL, version 2 or later). See
[public/data/ap/README.md](public/data/ap/README.md).

## Sounds

Engine, cockpit, warning and ambient sounds are recordings from the FlightGear A320 family,
King Air and Cessna 172P (GPL, version 2), converted to loops by `scripts/fg/sounds.mjs`. The
authors are listed in [public/sounds/CREDITS.md](public/sounds/CREDITS.md).
