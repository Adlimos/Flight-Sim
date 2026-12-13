# Airport ground networks

Each `<ICAO>.json` file holds the parking stands and the taxi network of one airport. The data
was converted by `scripts/build-groundnets.mjs` from the FlightGear ground networks in
<https://github.com/mherweg/airports>, which were made from the X-Plane Scenery Gateway airport
data (2017). It is free software under the GNU General Public License, version 2 or later; the
licence text is in `../../models/COPYING`. Positions were moved into a local grid in decimetres,
and fields the app does not use were dropped.
