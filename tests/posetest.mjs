// 3D pose fit (js/pose.js) on the synthetic cube video's true face corners (tests/fixtures/truth.json, rendered with a
// 560 px focal length; its image center wanders up to 25 px, which the fit has to absorb as a small shift).
import fs from 'fs';
import { fitPose, predictFaces, estimateFocal, rodrigues, rotvec } from '../js/pose.js';
const truth = JSON.parse(fs.readFileSync(new URL('./fixtures/truth.json', import.meta.url)));
const W = 640, H = 360;
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const err = (a, b) => Math.max(...a.map((q, k) => Math.hypot((q[0] - b[k][0]) * W, (q[1] - b[k][1]) * H)));
const facesOf = (f, which) => which.map(face => ({ face, corners: truth[f][face].corners }));

// rotation helpers round-trip
const w = [0.3, -1.2, 2.1], w2 = rotvec(rodrigues(w));
check(Math.hypot(w[0] - w2[0], w[1] - w2[1], w[2] - w2[2]) < 1e-9, 'rotvec inverts rodrigues');

// 2 faces: fit focal and pose, predict the third face
let worst = 0, worstF = -1, fpx = [], n = 0, rmsMax = 0;
for (let f = 0; f < 180; f += 6) {
  const vis = Object.keys(truth[f]).sort((a, b) => truth[f][b].nz - truth[f][a].nz);
  if (vis.length < 3 || truth[f][vis[2]].nz < 0.3) continue; // third face clearly in view
  const p = fitPose(facesOf(f, vis.slice(0, 2)), { W, H });
  if (!p) { check(false, `frame ${f}: no fit`); continue; }
  n++; fpx.push(p.focal); rmsMax = Math.max(rmsMax, p.rms);
  const pred = predictFaces(p), third = pred.find(q => q.face === vis[2]);
  const e = third ? err(third.corners, truth[f][vis[2]].corners) : Infinity;
  if (e > worst) { worst = e; worstF = f; }
}
fpx.sort((a, b) => a - b);
console.log(`    ${n} frames, focal ${fpx[0].toFixed(0)}–${fpx.at(-1).toFixed(0)} px (true 560), fit rms up to ${rmsMax.toFixed(2)} px, third face up to ${worst.toFixed(2)} px off (frame ${worstF})`);
check(n >= 10, 'fits on frames with 3 faces clearly in view');
check(Math.abs(fpx[Math.floor(fpx.length / 2)] - 560) < 40, 'median focal length within 40 px of 560');
check(worst < 6, 'third face predicted within 6 px from two faces');

// recording focal, then a fixed-focal fit; a predicted face that is not visible is left out
const frames = []; for (let f = 0; f < 180; f += 3) { const vis = Object.keys(truth[f]); if (vis.length >= 2) frames.push(facesOf(f, vis)); }
const ef = estimateFocal(frames, { W, H });
check(ef && Math.abs(ef.focal - 560) < 25, `recording focal ${ef?.focal.toFixed(1)} px from ${ef?.n} frames`);
let worst2 = 0;
for (let f = 0; f < 180; f += 5) {
  const vis = Object.keys(truth[f]).sort((a, b) => truth[f][b].nz - truth[f][a].nz); if (vis.length < 3 || truth[f][vis[2]].nz < 0.3) continue; // third face clearly in view
  const p = fitPose(facesOf(f, vis.slice(0, 2)), { W, H, focal: ef.focal }), pr = predictFaces(p);
  worst2 = Math.max(worst2, err(pr.find(q => q.face === vis[2]).corners, truth[f][vis[2]].corners));
  const hidden = 'URFDLB'.split('').filter(x => !truth[f][x]);
  if (pr.some(q => hidden.includes(q.face) && q.facing > 0.2)) { check(false, `frame ${f}: a hidden face is predicted as facing`); break; }
}
check(worst2 < 5, `with the recording focal: third face within ${worst2.toFixed(2)} px`);

// a face labeled turned (corners listed from another corner) does not fit, and the fit says which face
const f0 = 60, vis = Object.keys(truth[f0]).sort((a, b) => truth[f0][b].nz - truth[f0][a].nz);
const bad = facesOf(f0, vis.slice(0, 3)); bad[2] = { ...bad[2], corners: [...bad[2].corners.slice(1), bad[2].corners[0]] };
const pb = fitPose(bad, { W, H, focal: ef.focal });
const worstFace = Object.entries(pb.perFace).sort((a, b) => b[1] - a[1])[0];
console.log(`    turned ${vis[2]}: rms ${pb.rms.toFixed(1)} px, per face ${JSON.stringify(Object.fromEntries(Object.entries(pb.perFace).map(([k, v]) => [k, +v.toFixed(1)])))}`);
check(pb.rms > 8 && worstFace[0] === vis[2], 'a turned face makes the fit bad, and is the worst-fitting face');
// speed
const t0 = performance.now(); for (let i = 0; i < 20; i++) fitPose(facesOf(30, Object.keys(truth[30]).slice(0, 2)), { W, H }); const ms = (performance.now() - t0) / 20;
check(ms < 30, `free-focal fit takes ${ms.toFixed(1)} ms`);
console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED'); process.exit(fails ? 1 : 0);
