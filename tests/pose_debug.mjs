// Scores on one frame of a recording: the cube pose fitted to the hand-labeled faces there ("truth"), the tracker's
// pose (tracked from --from to the frame), and where alignment goes from each; per face facing and mean cell likelihood.
//   node tests/pose_debug.mjs --labels L.json --video V.webm --frame F [--from F0] [--out out.png]
// Labels are private data (cubecam-data); nothing is written except --out.
import { spawn, execFileSync } from 'child_process';
import fs from 'fs';
import { cubeTracker, alignScore, searchPose, colorMaps, cubeBox, setAlign, colorAcquire } from '../js/cubefit.js';
if (process.env.AL) setAlign(JSON.parse(process.env.AL));
import { fitPose, predictFaces } from '../js/pose.js';
import { isTruth, outlineError } from '../js/bench.js';
import { localToCanon } from '../js/cube.js';
const CC = [0, 2, 8, 6], canon = (corners, rot) => CC.map(k => corners[CC.indexOf(localToCanon(Math.floor(k / 3), k % 3, rot))]); // (inverse of annotate's canonPose? try both: CANON env)
const opt = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const L = JSON.parse(fs.readFileSync(opt('--labels'), 'utf8')), VIDEO = opt('--video'), F = +opt('--frame'), F0 = +opt('--from', Math.max(0, F - 60)), OUT = opt('--out');
const W0 = L.pose.camera.width, H0 = L.pose.camera.height, SC = Math.min(1, 640 / Math.max(W0, H0)), W = Math.round(W0 * SC), H = Math.round(H0 * SC);
const focal = L.pose.camera.focal_px * SC, cx = W / 2, cy = H / 2, state = L.cube.state;
const truth = L.tracks.flatMap(t => t.keyframes.filter(k => k.f === F && isTruth(k) && k.corners).map(k => ({ face: t.face, corners: k.corners, canon: canon(k.corners, t.rot) })));
async function* frames() {
  const ff = spawn('ffmpeg', ['-loglevel', 'fatal', '-i', VIDEO, '-fps_mode', 'passthrough', '-vf', `scale=${W}:${H}:flags=area`, '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const FS = W * H * 4; let buf = Buffer.alloc(0), i = 0;
  for await (const chunk of ff.stdout) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= FS) { yield { i: i++, rgba: new Uint8ClampedArray(buf.buffer.slice(buf.byteOffset, buf.byteOffset + FS)) }; buf = buf.subarray(FS); }
    if (i > F) { ff.kill(); break; }
  }
}
const trk = cubeTracker({ focal }); let rgba = null, last = null;
for await (const fr of frames()) { if (fr.i < F0) continue; if (fr.i === F) { rgba = fr.rgba; break; } const r = trk.step(fr.rgba, W, H, { state }); last = r; }
const tp = trk.pose && { ...trk.pose };
// the corners' order on each face (its rotation) is not trusted: every combination of the 4 cyclic orders, best fit kept
let tf = null; const fits = [];
for (let c = 0; c < 4 ** truth.length; c++) {
  const fs2 = truth.map((t, i) => { const r = Math.floor(c / 4 ** i) % 4; return { face: t.face, corners: t.corners.map((_, j) => t.corners[(j + r) % 4]) }; });
  const r = fitPose(fs2, { W, H, focal }); if (r) fits.push(r);
}
// a lone face fits equally in its 4 rotations: among fits within 1.5× of the best, the one whose cells show the state's colors


const err = p => truth.map(t => { const q = p && predictFaces({ ...p, W, H }, { minFacing: 0.15 }).find(x => x.face === t.face); return `${t.face} ${q ? outlineError(q.corners.map(([x, y]) => [x * W, y * H]), t.corners.map(([x, y]) => [x * W, y * H])).st.toFixed(2) : '–'}`; }).join(' ');
const best0 = fits.reduce((m, r) => Math.min(m, r.rms), Infinity), near = fits.filter(r => r.rms <= 1.5 * best0 + 0.5);
const box = cubeBox([...near, tp].filter(Boolean), W, H, cx, cy, 0.3), M = colorMaps(rgba, W, box, trk.colors ? 'WYROGB'.split('').map(k => trk.colors[k]) : undefined);
const P = near.length ? near.map(r => ({ r, m: alignScore(r, M, state, cx, cy, { read: true }).match })).sort((a, b) => b.m - a.m)[0].r : null;
const show = (name, p) => { if (!p) return console.log(name, '–'); const s = alignScore(p, M, state, cx, cy, { read: true }); console.log(`${name.padEnd(22)} score ${s.score.toFixed(2)} match ${s.match.toFixed(2)} | ${s.faces.map(f => `${f.face} fc ${f.facing.toFixed(2)} m ${f.mean.toFixed(2)}`).join(', ')} | err ${err(p)}`); };
console.log(`frame ${F}: labeled ${truth.map(t => t.face).join('')}; tracker before: ${last?.status}`);
show('truth (fit to labels)', P);
show('tracker', tp);
if (P) show('aligned from truth', searchPose([P], M, state, cx, cy).pose);
{ const { setAcq } = await import('../js/cubefit.js'); setAcq({ debug: d => { console.log('acq region', JSON.stringify(d.reg), 'z0', d.z0.toFixed(2), 'box', d.box.join(','), 'best light', d.best.map(v => v.toFixed(2)).join(' '), 'truth t', P && P.t.map(v => v.toFixed(2)).join(','), 'truth light at z', P && alignScore(P, d.M, state, cx, cy, { light: true }).score.toFixed(2)); } });
  const ca = colorAcquire(rgba, W, H, state, { focal }); show('color acquisition', ca?.pose); }
if (tp) show('aligned from tracker', searchPose([tp], M, state, cx, cy).pose);
if (OUT) {
  const img = Buffer.from(rgba), put = (x, y, c) => { x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= W || y >= H) return; const o = (y * W + x) * 4; img[o] = c[0]; img[o + 1] = c[1]; img[o + 2] = c[2]; };
  const line = (p, q, c) => { const n = Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1])) || 1; for (let k = 0; k <= n; k++) put(p[0] + (q[0] - p[0]) * k / n, p[1] + (q[1] - p[1]) * k / n, c); };
  const quads = (p, c) => p && predictFaces({ ...p, W, H }, { minFacing: 0.05 }).forEach(q => { const s = q.corners.map(([x, y]) => [x * W, y * H]); s.forEach((v, k) => line(v, s[(k + 1) % 4], c)); });
  quads(P, [255, 255, 255]); quads(tp, [255, 60, 60]);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-i', '-', OUT], { input: img });
}
if (process.argv.includes('--colors') && P) { // the colors at the label pose's cell centers (Lab), per sticker color
  const { labAt } = await import('../js/detect.js'); const acc = {};
  for (const q of predictFaces({ ...P, W, H }, { minFacing: 0.3 })) {
    const C = q.corners.map(([x, y]) => [x * W, y * H]), at = (u, v) => [0, 1].map(k => C[0][k] * (1 - u) * (1 - v) + C[1][k] * u * (1 - v) + C[2][k] * u * v + C[3][k] * (1 - u) * v);
    const fi = 'URFDLB'.indexOf(q.face);
    for (let k = 0; k < 9; k++) { const [x, y] = at((k % 3 + 0.5) / 3, (Math.floor(k / 3) + 0.5) / 3), L = labAt(rgba, W, Math.round(x), Math.round(y)), c = state[fi * 9 + k]; (acc[c] ||= []).push(L.map(Math.round)); }
  }
  for (const [c, v] of Object.entries(acc)) console.log(c, v.map(x => x.join(',')).join('  '));
}
