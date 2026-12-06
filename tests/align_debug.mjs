// Debug the alignment on one frame of the demo clip against the pose fitted to the hand labels (labels.pose): scores at
// the label pose, where alignment from it goes, and what the tracker's acquisition finds. Draws a PNG (white: hand
// labels, cyan: label pose, green: aligned from the label pose, red: acquisition).  node tests/align_debug.mjs F out.png (labels: ../cubecam-data/demo/gtd1s-clip/labels.json)
import { execFileSync } from 'child_process';
import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url';
import { cubeTracker, alignScore, alignPose, colorMaps, measureColors, cubeBox, setAlign, ALIGN } from '../js/cubefit.js';
import { predictFaces, rodrigues } from '../js/pose.js';
import { applyAlg, REF_LAB } from '../js/cube.js';
if (process.env.AL) setAlign(JSON.parse(process.env.AL));
const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..');
const F = +process.argv[2], OUT = process.argv[3];
const L = JSON.parse(fs.readFileSync(path.join(ROOT, '..', 'cubecam-data', 'demo', 'gtd1s-clip', 'labels.json'), 'utf8'));
const W = 480, H = 640, focal = L.pose.camera.focal_px, cx = W / 2, cy = H / 2;
let st = L.cube.state; for (const m of [...L.moves].sort((a, b) => a.f1 - b.f1)) if (m.f1 <= F) st = applyAlg(st, m.move);
const buf = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', path.join(ROOT, 'demo/gtd1s/video.webm'), '-vf', `select=eq(n\\,${F})`, '-fps_mode', 'passthrough', '-frames:v', '1', '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 26 });
const rgba = new Uint8ClampedArray(buf.buffer, buf.byteOffset, W * H * 4);
const lp = L.pose.frames.find(x => x.f === F) || L.pose.frames[0];
const P0 = { R: rodrigues(lp.rotation), t: lp.translation, focal };
const tru = L.tracks.flatMap(t => t.keyframes.filter(k => k.f === F && k.src === 'human').map(k => ({ face: t.face, c: k.corners.map(([x, y]) => [x * W, y * H]) })));
const err = p => tru.map(t => { const q = predictFaces({ ...p, W, H }, { minFacing: 0.15 }).find(x => x.face === t.face); if (!q) return t.face + ' –'; let best = 1e9; for (let s = 0; s < 4; s++) { let e = 0; for (let n = 0; n < 4; n++) { const a = q.corners[(n + s) % 4]; e += Math.hypot(a[0] * W - t.c[n][0], a[1] * H - t.c[n][1]); } best = Math.min(best, e / 4); } return `${t.face} ${best.toFixed(1)}px`; }).join(' ');
const R0 = [...'WYROGB'].map(k => REF_LAB[k]), Rm = measureColors(rgba, W, H, P0, st, cx, cy, R0);
const M = colorMaps(rgba, W, cubeBox([P0], W, H, cx, cy, 0.3), Rm);
const sc = p => { const r = alignScore(p, M, st, cx, cy); return `${r.score.toFixed(2)} (norm ${r.norm.toFixed(2)})`; };
const a = alignPose(P0, M, st, cx, cy);
const trk = cubeTracker({ focal }), r = trk.step(rgba, W, H, { state: st });
console.log(`label pose: ${err(P0)}  score ${sc(P0)}`);
console.log(`aligned from it: ${err(a.pose)}  score ${sc(a.pose)}`);
console.log(`acquired (${r.status}): ${trk.pose ? err(trk.pose) + '  score ' + sc(trk.pose) : '–'}`);
const img = Buffer.from(rgba);
const line = (p, q, col) => { const n = Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1])); for (let i = 0; i <= n; i++) { const x = Math.round(p[0] + (q[0] - p[0]) * i / n), y = Math.round(p[1] + (q[1] - p[1]) * i / n); if (x >= 0 && y >= 0 && x < W && y < H) { const o = (y * W + x) * 4; img[o] = col[0]; img[o + 1] = col[1]; img[o + 2] = col[2]; } } };
const quad = (q, col) => { for (let k = 0; k < 4; k++) line(q[k], q[(k + 1) % 4], col); };
const grid = (p, col) => { for (const q of predictFaces({ ...p, W, H }, { minFacing: 0.15 })) { const c = q.corners.map(([x, y]) => [x * W, y * H]); quad(c, col); const lerp = (u, v, s) => [u[0] + (v[0] - u[0]) * s, u[1] + (v[1] - u[1]) * s]; for (const s of [1 / 3, 2 / 3]) { line(lerp(c[0], c[1], s), lerp(c[3], c[2], s), col); line(lerp(c[0], c[3], s), lerp(c[1], c[2], s), col); } } };
if (trk.pose) grid(trk.pose, [255, 0, 0]); grid(P0, [0, 255, 255]); grid(a.pose, [0, 255, 0]);
for (const t of tru) quad(t.c, [255, 255, 255]);
if (OUT) { const tmp = OUT + '.rgba'; fs.writeFileSync(tmp, img); execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-i', tmp, OUT]); fs.unlinkSync(tmp); }
if (process.env.CORNERS) for (const t of tru) { const q = predictFaces({ ...a.pose, W, H }, { minFacing: 0.15 }).find(x => x.face === t.face); console.log(t.face, 'label', t.c.map(p => p.map(v => v.toFixed(0)).join(',')).join(' '), ' aligned', q?.corners.map(p => [p[0] * W, p[1] * H].map(v => v.toFixed(0)).join(',')).join(' ')); }
