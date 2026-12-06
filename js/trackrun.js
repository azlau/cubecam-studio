// Following one face through a recording: the loop shared by the annotator (T) and the tracker benchmark.
import { pyramid, FaceTracker } from './tracker.js';

// Follows a face from frame f0 (corners: normalized [TL, TR, BR, BL], occ: covered stickers) in direction dir up to
// frame `end`. Calls onFrame(point, bitmap) for every frame (bitmap: the frame image, or null; the callee owns it).
// A point is { f, corners, occ, diag } with diag = tracker diagnostics for that frame. Resolves with
// { path, reason } where reason says why it stopped early (null when it reached `end`, 'stopped' when stop() said so).
export async function followFace(src, { f0, corners, occ = [], dir = 1, end, maxWidth = 960, tracker: topts = {} }, { onFrame = () => {}, stop = () => false } = {}) {
  const path = [], cov = new Set(occ), cov0 = new Set(occ); // covered at the start: the template shows the cover, so these stay as they are
  let tr = null, reason = null;
  for await (const fr of src.frames(f0, dir, { end, maxWidth })) {
    if (stop()) { fr.bmp.close(); reason = 'stopped'; break; }
    const P = pyramid(fr.gray, fr.w, fr.h);
    if (!tr) { // labels use pixel edges (0..1 spans the image), the tracker pixel centers
      tr = new FaceTracker(P, corners.map(([x, y]) => [x * fr.w - 0.5, y * fr.h - 0.5]), topts);
      const p = { f: fr.i, corners: corners.map(q => q.slice()), occ: [...cov], diag: { start: true, w: fr.w, h: fr.h } };
      path.push(p); fr.bmp.close(); await onFrame(p, null); continue;
    }
    const t0 = performance.now(), r = tr.step(P), ms = performance.now() - t0;
    const edge = r.q && r.q.some(([x, y]) => x < -0.5 || y < -0.5 || x > fr.w - 0.5 || y > fr.h - 0.5);
    if (!r.q || edge) { reason = edge ? 'the face reached the edge of the image' : r.lost; fr.bmp.close(); break; }
    for (let k = 0; k < 9; k++) if (!cov0.has(k)) { if (r.cells[k] > 0.9) cov.add(k); else if (r.cells[k] < 0.6) cov.delete(k); } // hysteresis
    const p = { f: fr.i, corners: r.q.map(([x, y]) => [(x + 0.5) / fr.w, (y + 0.5) / fr.h]), occ: [...cov].sort((a, b) => a - b),
      diag: { ncc: +r.ncc.toFixed(4), visible: +(r.visible ?? 1).toFixed(3), flow: r.klt.q ? `${r.klt.inliers}/${r.klt.tracked}` : r.klt.lost, refreshed: tr.refreshed, ms: +ms.toFixed(1), cells: r.cells.map(c => +c.toFixed(2)) } };
    path.push(p);
    await onFrame(p, fr.bmp);
  }
  return { path, reason };
}

// Removes frame-to-frame jitter from the followed path: a local quadratic fit over 7 frames (centered, so it does not
// lag behind the motion). The starting pose stays exactly as it was.
export function smoothPath(path, h = 3) {
  const n = path.length, out = path.map(p => ({ ...p, corners: p.corners.map(c => c.slice()) }));
  for (let i = 1; i < n; i++) {
    const a = Math.max(0, i - h), b = Math.min(n - 1, i + h);
    if (b - a < 2) continue;
    // least squares fit of c(t) = c0 + c1 t + c2 t² with t = frame offset; the value at t = 0 is c0
    const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], ts = [];
    for (let j = a; j <= b; j++) { const t = path[j].f - path[i].f, v = [1, t, t * t]; ts.push(v); for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) M[r][c] += v[r] * v[c]; }
    const inv = inv3(M); if (!inv) continue;
    const w = ts.map(v => inv[0][0] * v[0] + inv[0][1] * v[1] + inv[0][2] * v[2]); // weights giving c0
    for (let k = 0; k < 4; k++) for (let d = 0; d < 2; d++) out[i].corners[k][d] = w.reduce((s, wj, j) => s + wj * path[a + j].corners[k][d], 0);
  }
  return out;
}
function inv3(m) {
  const [[a, b, c], [d, e, f], [g, h, i]] = m, A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  return [[A, c * h - b * i, b * f - c * e], [B, a * i - c * g, c * d - a * f], [C, b * g - a * h, a * e - b * d]].map(r => r.map(v => v / det));
}
// Keeps the fewest frames of the path that reproduce it within tol px by linear interpolation (and every frame where
// the covered stickers change, since covers hold until the next keyframe).
export function simplify(path, vw, vh, tol = 1) {
  const keep = new Set([0, path.length - 1]);
  path.forEach((p, i) => { if (i && p.occ.join() !== path[i - 1].occ.join()) keep.add(i); });
  const dev = (i, j, k) => { const u = (path[k].f - path[i].f) / (path[j].f - path[i].f);
    return Math.max(...path[k].corners.map((c, n) => { const a = path[i].corners[n], b = path[j].corners[n]; return Math.hypot((a[0] + (b[0] - a[0]) * u - c[0]) * vw, (a[1] + (b[1] - a[1]) * u - c[1]) * vh); })); };
  const split = (i, j) => { let m = -1, md = tol; for (let k = i + 1; k < j; k++) { const d = dev(i, j, k); if (d > md) { md = d; m = k; } } if (m > 0) { keep.add(m); split(i, m); split(m, j); } };
  const idx = [...keep].sort((a, b) => a - b);
  for (let n = 1; n < idx.length; n++) split(idx[n - 1], idx[n]);
  return [...keep].sort((a, b) => a - b).map(i => path[i]);
}
