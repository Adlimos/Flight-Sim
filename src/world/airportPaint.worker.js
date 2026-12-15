// Paints airport imagery tiles off the main thread (see airportPaint.js).
import { Painter } from './airportPaint.js';

const painter = new Painter();
const canvas = new OffscreenCanvas(256, 256);
const g = canvas.getContext('2d');
self.onmessage = e => {
  const m = e.data;
  if (m.type === 'add') painter.add(m.id, m.list);
  else if (m.type === 'remove') painter.remove(m.id);
  else if (m.type === 'tile') {
    if (canvas.width !== m.size) canvas.width = canvas.height = m.size;
    let bmp = null;
    try { if (painter.paint(g, m.id, m.box, m.size)) bmp = canvas.transferToImageBitmap(); }
    catch (err) { console.warn('airport tile', err); }
    self.postMessage({ req: m.req, bmp }, bmp ? [bmp] : []);
  }
};
