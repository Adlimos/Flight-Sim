# FlightGear aircraft → animated glTF

These scripts turn FlightGear aircraft (GPL) into the `.glb` models in `public/models`.
Each output is one glTF file. Its moving parts are separate nodes, and the animation
stack for each node is stored in the file (`extras.fg`). The app
(`src/world/aircraftVisual.js`) evaluates the stacks every frame from the sim state. The
FlightGear property names are mapped to sim values in `src/models/fgProps.js`.

## Getting the sources

Download each aircraft folder from FGAddon trunk. SourceForge's "Download snapshot"
link works for this:
`https://sourceforge.net/p/flightgear/fgaddon/HEAD/tree/trunk/Aircraft/<dir>/`

Unzip each snapshot into `<src>/<dir>/`. The Cessna 172P is not in FGAddon. Clone it
from <https://github.com/c172p-team/c172p> and point `C172P` at the clone.

## Converting

Install the dependencies with `npm install`; the texture step also needs Python 3 with
Pillow. Then run, for example:

```
FG_SRC=<src> node scripts/fg/convert.mjs b738 --report
```

`--report` prints these checks:

- size and gear positions, against the aircraft's spec;
- the tyre heights at rest;
- which FlightGear properties are animated, and which are fixed at one setting;
- the parts that were dropped.

`scripts/fg/aircraft.mjs` holds the settings for each aircraft:

- the model file and the livery;
- fixed values for options the sim does not model;
- property overrides (`runtime`);
- fuselage plugs;
- gear order.

After a conversion:

- Update the gear legs in `src/sim/aircraft.js` if the report shows they differ from the
  model.
- Run `npm run test:handling`.
- Check the surface directions with `scripts/fg/pose.mjs`.

## Liveries

`scripts/fg/liveries.mjs` makes the extra liveries in `public/models/liveries`. It needs only the
texture files it names, at their FGAddon paths under `FG_SRC`. Single files can be downloaded with
`https://sourceforge.net/p/flightgear/fgaddon/HEAD/tree/trunk/Aircraft/<path>?format=raw`.
A livery replaces the model's textures by image index. Run the script again after reconverting a
model, so the replacements match the new textures.

## Licence

The converted models stay under the GPL. `public/models/CREDITS.md` lists their authors
and the changes made, and `public/models/COPYING` holds the licence text. Keep both up to
date when you add a model.
