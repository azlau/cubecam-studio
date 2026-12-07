// How precise hand labels are, from the labels alone (no second annotator):
//  1. shared corners: two neighboring faces labeled on one frame share an edge, so its 2 corners were clicked twice
//     (once per face); the gap between the two clicks, in stickers of the smaller face (side / 3). One click's own
//     error is about gap / √2 (two independent errors).
//  2. rigid cube: one cube pose fitted to all faces labeled on a frame (2 or more), corner residuals in stickers: click
//     error plus what the model leaves out (lens distortion, rounded cube corners).
//   node tests/label_noise.mjs labels.json [labels2.json ...]   (labels are private data: cubecam-data)
import fs from 'fs';
import { fitPose } from '../js/pose.js';
import { isTruth } from '../js/bench.js';
const OPP = { U: 'D', D: 'U', R: 'L', L: 'R', F: 'B', B: 'F' };
const med = v => { const s = v.slice().sort((a, b) => a - b), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : NaN; };
const q = (v, p) => { const s = v.slice().sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; };
const all = { gap: [], fit: [] };
for (const file of process.argv.slice(2)) {
  const L = JSON.parse(fs.readFileSync(file, 'utf8')), W = L.pose?.camera?.width || 1, H = L.pose?.camera?.height || 1, focal = L.pose?.camera?.focal_px;
  const by = new Map();
  for (const t of L.tracks) for (const k of t.keyframes) if (isTruth(k) && k.corners) (by.get(k.f) || by.set(k.f, []).get(k.f)).push({ face: t.face, c: k.corners.map(([x, y]) => [x * W, y * H]) });
  const side = c => (Math.hypot(c[1][0] - c[0][0], c[1][1] - c[0][1]) + Math.hypot(c[2][0] - c[1][0], c[2][1] - c[1][1]) + Math.hypot(c[3][0] - c[2][0], c[3][1] - c[2][1]) + Math.hypot(c[0][0] - c[3][0], c[0][1] - c[3][1])) / 4;
  const gap = [], fit = [];
  for (const [, fs2] of by) {
    for (let i = 0; i < fs2.length; i++) for (let j = i + 1; j < fs2.length; j++) {
      const a = fs2[i], b = fs2[j]; if (OPP[a.face] === b.face) continue;
      // the shared edge: the two closest corner pairs (distinct corners)
      const pairs = []; for (let u = 0; u < 4; u++) for (let v = 0; v < 4; v++) pairs.push([Math.hypot(a.c[u][0] - b.c[v][0], a.c[u][1] - b.c[v][1]), u, v]);
      pairs.sort((x, y) => x[0] - y[0]); const p1 = pairs[0], p2 = pairs.find(p => p[1] !== p1[1] && p[2] !== p1[2]);
      const st = Math.min(side(a.c), side(b.c)) / 3;
      for (const p of [p1, p2]) gap.push(p[0] / st);
    }
    if (fs2.length >= 2 && focal) { // all 4 corner orders per face (the labels' order is not trusted), best fit
      let best = null;
      for (let c = 0; c < 4 ** fs2.length; c++) {
        const faces = fs2.map((x, i) => { const r = Math.floor(c / 4 ** i) % 4; return { face: x.face, corners: x.c.map((_, k) => [x.c[(k + r) % 4][0] / W, x.c[(k + r) % 4][1] / H]) }; });
        const r = fitPose(faces, { W, H, focal }); if (r && (!best || r.rms < best.rms)) best = r;
      }
      if (best) { const st = Math.min(...fs2.map(x => side(x.c))) / 3; fit.push(best.rms / st); }
    }
  }
  all.gap.push(...gap); all.fit.push(...fit);
  console.log(`${file.split('/').slice(-2, -1)[0]}: shared corners ${gap.length}: gap median ${med(gap).toFixed(3)} st, 90% ${q(gap, 0.9).toFixed(3)} → one click ≈ ${(med(gap) / Math.SQRT2).toFixed(3)} st; rigid-cube fit on ${fit.length} frames: rms median ${med(fit).toFixed(3)} st, 90% ${q(fit, 0.9).toFixed(3)}`);
}
console.log(`all: gap median ${med(all.gap).toFixed(3)} st (90% ${q(all.gap, 0.9).toFixed(3)}), one click ≈ ${(med(all.gap) / Math.SQRT2).toFixed(3)} st; rigid fit rms median ${med(all.fit).toFixed(3)} st (90% ${q(all.fit, 0.9).toFixed(3)})`);
