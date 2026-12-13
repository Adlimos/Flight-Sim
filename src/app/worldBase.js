// Vector world base map (Natural Earth land, lakes and borders, built by scripts/build-worldmap.mjs).
// Shipped with the app and loaded once at start-up, so the maps draw the whole world immediately at any
// zoom; the online raster tiles only add detail on top as they arrive.
let paths = null;
export const worldBaseReady = fetch('./data/world.json').then(r => r.json()).then(d => {
  const build = (rings, close) => {
    const p = new Path2D();
    for (const r of rings) {
      let x = r[0] / d.q, y = r[1] / d.q;
      p.moveTo(x, y);
      for (let i = 2; i < r.length; i += 2) { x += r[i] / d.q; y += r[i + 1] / d.q; p.lineTo(x, y); }
      if (close) p.closePath();
    }
    return p;
  };
  paths = { land: build(d.land, true), lakes: build(d.lakes, true), borders: build(d.borders, false) };
  return true;
}).catch(e => { console.warn('world base map', e); return false; });

export const WORLD_COLORS = { water: '#18212a', land: '#2c353d', border: 'rgba(170, 186, 200, .35)', coast: 'rgba(150, 170, 186, .35)' };

// draw the base for a view centred on zoom-0 pixel (cx, cy); returns false until the data has arrived
export function drawWorldBase(g, zoom, cx, cy, W, H, dpr) {
  g.fillStyle = WORLD_COLORS.water; g.fillRect(0, 0, W, H);
  if (!paths) return false;
  const s = 2 ** zoom;
  g.save();
  // one copy of the world per 256 px of longitude that is on screen
  const k0 = Math.floor((cx - W / 2 / s) / 256), k1 = Math.floor((cx + W / 2 / s) / 256);
  for (let k = k0; k <= k1; k++) {
    g.setTransform(dpr * s, 0, 0, dpr * s, dpr * (W / 2 + (k * 256 - cx) * s), dpr * (H / 2 - cy * s));
    g.fillStyle = WORLD_COLORS.land; g.fill(paths.land);
    g.fillStyle = WORLD_COLORS.water; g.fill(paths.lakes);
    g.lineWidth = 1 / s; g.strokeStyle = WORLD_COLORS.coast; g.stroke(paths.land);
    g.lineWidth = 1 / s; g.strokeStyle = WORLD_COLORS.border; g.stroke(paths.borders);
  }
  g.restore();
  return true;
}
