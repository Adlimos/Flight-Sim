# Airport surfaces

Each `<ICAO>.json` file holds the pavement outlines, painted lines, edge and centreline lights
and taxi signs of one airport. `scripts/build-airports.mjs` converted them from the X-Plane
airport data (`apt.dat`, 1000 format) shipped with FlightGear, compiled by Robin Peel and the
X-Plane Scenery Gateway contributors. It is free software under the GNU General Public License,
version 2 or later; the licence text is in `../../models/COPYING`. Only large and medium airports
that have a ground network are kept. Positions were moved into the same local grid as
`../gn`, in decimetres, and Bezier curves are kept as control points.
