// Tracker unit test: a synthetic 3x3 sticker face moved by known homographies.
import { pyramid, trackStep, fitHomography, applyH, quadOk, FaceTracker } from '../js/tracker.js';
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const W = 640, H = 360;
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const cols = Array.from({ length: 9 }, () => 60 + rnd() * 180);
// render: the face is the unit square mapped by quad q; outside is a smooth background
function render(q) {
  const Hm = fitHomography([[0, 0], [1, 0], [1, 1], [0, 1]], q), Hi = fitHomography(q, [[0, 0], [1, 0], [1, 1], [0, 1]]);
  const img = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = 40 + 20 * Math.sin(x / 37) + 15 * Math.cos(y / 23);
    const [u, w] = applyH(Hi, [x + 0.5, y + 0.5]);
    if (u >= 0 && u <= 1 && w >= 0 && w <= 1) {
      const cu = u * 3, cw = w * 3, fu = cu - Math.floor(cu), fw = cw - Math.floor(cw);
      const gap = fu < 0.08 || fu > 0.92 || fw < 0.08 || fw > 0.92;
      v = gap ? 15 : cols[Math.min(2, cw | 0) * 3 + Math.min(2, cu | 0)];
    }
    img[y * W + x] = v;
  }
  // light blur so edges are not perfectly sharp
  const o = new Float32Array(W * H);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x; o[i] = (img[i] * 4 + img[i - 1] + img[i + 1] + img[i - W] + img[i + W]) / 8; }
  return o;
}
const q0 = [[250, 100], [400, 110], [395, 255], [245, 250]];
const motions = {
  'shift 6 px': q => q.map(([x, y]) => [x + 6, y - 3]),
  'rotate 4°': q => { const c = [320, 180], a = 4 * Math.PI / 180; return q.map(([x, y]) => [c[0] + (x - c[0]) * Math.cos(a) - (y - c[1]) * Math.sin(a), c[1] + (x - c[0]) * Math.sin(a) + (y - c[1]) * Math.cos(a)]); },
  'perspective': q => [[q[0][0] + 5, q[0][1] + 2], [q[1][0] - 4, q[1][1] + 6], [q[2][0] - 2, q[2][1] - 3], [q[3][0] + 3, q[3][1] - 1]],
  'fast 18 px': q => q.map(([x, y]) => [x - 18, y + 9]),
};
const P0 = pyramid(render(q0), W, H);
for (const [name, m] of Object.entries(motions)) {
  const q1 = m(q0), t0 = performance.now(), r = trackStep(P0, pyramid(render(q1), W, H), q0), ms = performance.now() - t0;
  const err = r.q ? Math.max(...r.q.map((p, i) => Math.hypot(p[0] - q1[i][0], p[1] - q1[i][1]))) : Infinity;
  check(err < 1, `${name}: corner error ${err.toFixed(3)} px, ${r.inliers}/${r.tracked} inliers of ${r.features} features, ${ms.toFixed(0)} ms`);
}
// drift over 60-frame sequences: rotation + translation, and a perspective change (face turning away)
for (const [name, mv] of [
  ['rotation', (tq, f) => { const a = 0.6 * Math.PI / 180, c = [320, 180]; return tq.map(([x, y]) => [c[0] + (x - c[0]) * Math.cos(a) - (y - c[1]) * Math.sin(a) + 1.2, c[1] + (x - c[0]) * Math.sin(a) + (y - c[1]) * Math.cos(a) + 0.4]); }],
  ['turning away', (tq, f) => [[tq[0][0] + 0.6, tq[0][1] + 0.25], [tq[1][0] - 0.3, tq[1][1] - 0.1], [tq[2][0] - 0.3, tq[2][1] + 0.1], [tq[3][0] + 0.6, tq[3][1] - 0.25]]],
]) {
  let truthQ = q0, maxErr = 0, kltErr = 0, qk = q0, Pp = P0; const tr = new FaceTracker(P0, q0); const t0 = performance.now();
  for (let f = 1; f <= 60; f++) {
    truthQ = mv(truthQ, f);
    const Pn = pyramid(render(truthQ), W, H), r = tr.step(Pn), rk = trackStep(Pp, Pn, qk);
    if (rk.q) { qk = rk.q; kltErr = Math.max(kltErr, ...qk.map((p, i) => Math.hypot(p[0] - truthQ[i][0], p[1] - truthQ[i][1]))); } Pp = Pn;
    if (!r.q) { check(false, `${name}: lost at frame ${f}: ${r.lost} (ncc ${r.ncc})`); maxErr = Infinity; break; }
    maxErr = Math.max(maxErr, ...r.q.map((p, i) => Math.hypot(p[0] - truthQ[i][0], p[1] - truthQ[i][1])));
  }
  check(maxErr < 1, `60-frame ${name}: max corner error ${maxErr.toFixed(2)} px with refinement (frame-to-frame only: ${kltErr.toFixed(2)} px), ${((performance.now() - t0) / 60).toFixed(0)} ms/frame`);
}
// turning until edge-on: stays accurate, then stops by itself; shrinking to 40%: the template is refreshed on the way
for (const [name, n, mv, expectLost] of [
  ['turning edge-on', 200, tq => [[tq[0][0] + 0.9, tq[0][1] + 0.3], [tq[1][0] - 0.1, tq[1][1]], [tq[2][0] - 0.1, tq[2][1]], [tq[3][0] + 0.9, tq[3][1] - 0.3]], true],
  ['shrinking to 40%', 90, (tq, f) => { const c = [330, 175], s = Math.pow(0.4, 1 / 90); return tq.map(([x, y]) => [c[0] + (x - c[0]) * s + 0.3, c[1] + (y - c[1]) * s]); }, false],
]) {
  let truthQ = q0, maxErr = 0, lost = null, f = 0; const tr = new FaceTracker(P0, q0);
  for (f = 1; f <= n; f++) {
    truthQ = mv(truthQ, f);
    const r = tr.step(pyramid(render(truthQ), W, H));
    if (!r.q) { lost = r.lost; break; }
    maxErr = Math.max(maxErr, ...r.q.map((p, i) => Math.hypot(p[0] - truthQ[i][0], p[1] - truthQ[i][1])));
  }
  check(maxErr < 1.5 && (expectLost ? /turned too far|edge-on/.test(lost || '') : !lost && tr.refreshed > 0),
    `${name}: max corner error ${maxErr.toFixed(2)} px over ${f - 1} frames, ${lost ? `stopped: ${lost}` : 'not lost'}, template refreshed ${tr.refreshed}×`);
}
// a face covered by a flat "hand" is reported lost
const Pc = pyramid((() => { const im = render(q0); for (let y = 90; y < 270; y++) for (let x = 240; x < 410; x++) im[y * W + x] = 150 + 10 * Math.sin(x / 9); return im; })(), W, H);
const rc = new FaceTracker(P0, q0).step(Pc);
check(!rc.q, `fully covered face is reported lost (${rc.lost}, ncc ${rc.ncc?.toFixed(2)})`);
// a finger over one sticker: still tracked, that sticker flagged
const Pf = pyramid((() => { const im = render(q0); for (let y = 105; y < 150; y++) for (let x = 255; x < 300; x++) im[y * W + x] = 200; return im; })(), W, H);
const rf = new FaceTracker(P0, q0).step(Pf);
const fe = rf.q ? Math.max(...rf.q.map((p, i) => Math.hypot(p[0] - q0[i][0], p[1] - q0[i][1]))) : Infinity;
check(fe < 1 && rf.cells.indexOf(Math.max(...rf.cells)) === 0 && rf.cells[0] > 0.8 && Math.max(...rf.cells.slice(1)) < 0.5, `a finger on one sticker: still tracked (error ${fe.toFixed(2)} px), only that sticker flagged (${rf.cells?.map(c => c.toFixed(2)).join(' ')})`);
check(quadOk(q0, W, H) && !quadOk([q0[0], q0[2], q0[1], q0[3]], W, H), 'quad sanity check rejects a self-crossing outline');
console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED'); process.exit(fails ? 1 : 0);
