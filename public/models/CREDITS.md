# Aircraft model credits

The aircraft models in this folder (`*.glb`) are converted from aircraft of the
[FlightGear](https://www.flightgear.org/) flight simulator. They are free software:
you can redistribute and modify them under the terms of the GNU General Public
License, version 2 or (at your option) any later version. The licence text is in
[COPYING](COPYING). They come with no warranty.

| File | Model | Authors | Source |
| --- | --- | --- | --- |
| `b738.glb` | Boeing 737-800 | Innis Cunningham, Michael Soitanen et al. | FGAddon `737-800` |
| `a388.glb` | Airbus A380 | Ampere K., Innis Cunningham, F. Dalvi, S. Hamilton et al. | FGAddon `A380` |
| `b744.glb` | Boeing 747-400 | Gijs de Rooy et al. | FGAddon `747-400` |
| `b789.glb` | Boeing 787 | Narendran Muraleedharan, Dwayne Gable, Nicky Ivy | FGAddon `787-8` |
| `a320.glb` | Airbus A320neo | Semir Gebran (3D, textures), Josh Davidson, Jonathan Redpath, Matthew Maring, Thorsten Herrmann et al. | FGAddon `A320-family` |
| `atr72.glb` | ATR 72 | Ryan Miller | FGAddon `ATR-72-500` |
| `kingair.glb` | Beechcraft King Air | Emmanuel Baranger | FGAddon `Beechcraft-King-Air` |
| `f16.glb` | F-16 | Erik Hofman, Martin Schmitt, Nikolai V. Chr., Richard Harrison, Josh Davidson et al. | FGAddon `f16` |
| `concorde.glb` | Concorde | The FlightGear Concorde developers | FGAddon `Concorde` |
| `c172.glb` | Cessna 172P | David Megginson (original), Gilberto Agostinho, Wayne Bragg, Juan Vera del Campo and the C172P team | [c172p-team/c172p](https://github.com/c172p-team/c172p) |

FGAddon is the FlightGear aircraft repository:
<https://sourceforge.net/p/flightgear/fgaddon/> (trunk, revision 21878). The full
author lists are in each aircraft's `-set.xml` file there.

## Changes made

The models were converted with `scripts/fg/convert.mjs` in this repository. That
script, together with the original aircraft folders above, is the source for these files.

- The AC3D/3DS geometry, the model XML and its animations were converted to glTF. The
  animations (gear, doors, flaps, slats, spoilers, control surfaces, engine fans,
  propellers, reversers, wheels) are kept, so the app can move these parts. Options the
  app does not simulate were fixed at one setting.
- Interiors, cockpits, lights, effects, weapons, ground equipment and crew were left out.
- Textures were resized and recompressed.
- The models were moved so their landing gear matches the app's flight model. The 787-8
  was lengthened by 6.1 m with two fuselage plugs, so it matches the 787-9.
- Each model uses one of its FlightGear liveries:
  - 737-800, 747-400 and 787: Boeing house colours
  - A380: Airbus house colours
  - A320neo: SAS
  - ATR 72: its default livery
  - Concorde: British Airways
  - King Air and Cessna 172P: their default liveries

## Extra liveries

`liveries/` holds more liveries for the A320neo, 737-800, 787, 747-400 and A380, listed in
`liveries.json`. They are the FlightGear liveries of the same aircraft (FGAddon `A320-family`,
`737-800`, `787-8`, `747-400` and `A380`, same authors and licence as above), resized and saved as
JPEG by `scripts/fg/liveries.mjs`. The app swaps them in for the model's own textures when it
loads the model. The A320 family's liveries were painted for several engine types; on the
A320neo model, liveries made for other engines use the plain LEAP-1A engine texture.

Airline and manufacturer names and logos on the liveries belong to their owners. They
are shown as they are in FlightGear, and this project is not affiliated with them.
