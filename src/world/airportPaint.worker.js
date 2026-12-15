// Paints airport imagery tiles off the main thread (see airportPaint.js).
import { Painter } from './airportPaint.js';

const painter = new Painter();
const canvas = new OffscreenCanvas(256, 256);
const g = canvas.getContext('2d');
self.onmessage = async e => {
  const m = e.data;
  if (m.type === 'add') painter.add(m.id, m.list);
  else if (m.type === 'remove') painter.remove(m.id);
  else if (m.type === 'tile') {
    if (canvas.width !== m.size) canvas.width = canvas.height = m.size;
    let bmp = null;
    try {
      if (painter.paint(g, m.id, m.box, m.size)) {
        // Cesium uploads imagery with UNPACK_FLIP_Y, which WebGL ignores for an ImageBitmap (its own
        // loaders make theirs pre-flipped): without this every tile shows upside down in place
        const raw = canvas.transferToImageBitmap();
        bmp = await createImageBitmap(raw, { imageOrientation: 'flipY' });
        raw.close();
      }
    } catch (err) { console.warn('airport tile', err); }
    self.postMessage({ req: m.req, bmp }, bmp ? [bmp] : []);
  }
};
