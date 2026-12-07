// The color cube tracker (js/cubefit.js cubeTracker) in a worker, so B and the cube tracking test leave the page free
// while the next frames are decoded. Messages: { type: 'init', opts } makes a tracker; { type: 'step', id, buf (RGBA,
// transferred), w, h, args } steps it and answers { id, r: { status, faces, match }, pose } (or { id, error }).
import { cubeTracker } from './cubefit.js';
let tracker = null;
self.onmessage = e => {
  const m = e.data;
  if (m.type === 'init') { tracker = cubeTracker(m.opts || {}); return; }
  if (m.type === 'step') {
    try {
      const r = tracker.step(new Uint8ClampedArray(m.buf), m.w, m.h, m.args);
      self.postMessage({ id: m.id, r: { status: r.status, faces: r.faces || [], match: r.match }, pose: tracker.pose });
    } catch (err) { self.postMessage({ id: m.id, error: String(err?.message || err) }); }
  }
};
