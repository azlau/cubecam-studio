// One frame at a time, no tracking path: on every frame where 2 or more faces are labeled by hand, the cube's pose the
// annotator fitted to them (labels.json pose.frames) is the truth; it is disturbed (turned and moved a little or more, or tipped the other way about the face
// most toward the camera, which a face seen alone cannot tell apart), and the tracker takes one step from there
// (cubeTracker.seed + step, with the colors it starts with). Reported per disturbance: how often its faces are within
// half a sticker of the labeled ones and the median error (in stickers on each labeled face), and the drawn cube
// outside the labeled faces ("excess"). Without the path a tracking run follows, a change to how one frame is fitted
// shows here at once and the same way every time.
//   node tests/pose_test.mjs --labels ../cubecam-data/recordings/X/labels.json --video ../cubecam-data/recordings/X/video.webm
// Options: --max-width 640, --no-single (only frames with 2+ faces), --warm 3 (steps from the truth first, so the colors are learned), --verbose. Env TRK / AL / RF as label_test.
import { spawn } from 'child_process';
import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url';
import { cubeTracker, setTrack, setAlign, setRefine, facing } from '../js/cubefit.js';
import { predictFaces, rodrigues, mirrored } from '../js/pose.js';
import { isTruth, outlineError, squash, STEEP } from '../js/bench.js';
import { FACES, localToCanon } from '../js/cube.js';
import { fitPose } from '../js/pose.js';
if (process.env.AL) setAlign(JSON.parse(process.env.AL));
if (process.env.RF) setRefine(JSON.parse(process.env.RF));
if (process.env.TRK) setTrack(JSON.parse(process.env.TRK));
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const opt = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const LABELS = opt('--labels', path.join(ROOT, '..', 'cubecam-data', 'demo', 'gtd1s-clip', 'labels.json'));
const WARM = +opt('--warm', 3), ONE = !process.argv.includes('--no-single');
const VIDEO = opt('--video', path.join(ROOT, 'demo', 'gtd1s', 'video.webm')), VERBOSE = process.argv.includes('--verbose');
const L = JSON.parse(fs.readFileSync(LABELS, 'utf8'));
const W0 = L.pose?.camera?.width || +opt('--width'), H0 = L.pose?.camera?.height || +opt('--height');
const SC = Math.min(1, +opt('--max-width', 640) / Math.max(W0, H0)), W = Math.round(W0 * SC), H = Math.round(H0 * SC);
const focal = L.pose?.camera?.focal_px ? L.pose.camera.focal_px * SC : null;
if (!focal) { console.log('no focal length in the labels: label 2 faces on a few frames first'); process.exit(1); }
import { cubeStateAt } from './cubestate.mjs';
const stateAt = cubeStateAt(L);
const moving = f => (L.moves || []).some(m => m.f0 <= f && f < m.f1);
// frames with 2 or more hand-labeled faces, not during a move, with a known state
const byF = new Map();
// (corners as labeled, and in the face's own order, cells 0 2 8 6, for fitting a pose to them)
const CC = [0, 2, 8, 6], canon = (cs, rot) => { const o = new Array(4); cs.forEach((p, i) => { o[CC.indexOf(localToCanon(Math.floor(CC[i] / 3), CC[i] % 3, rot))] = p; }); return o; };
for (const t of L.tracks) for (const k of t.keyframes) if (isTruth(k) && k.corners) { if (!byF.has(k.f)) byF.set(k.f, []); byF.get(k.f).push({ face: t.face, corners: k.corners, canon: canon(k.corners, t.rot & 3) }); }
const frames = [...byF].filter(([f, fs]) => fs.length >= 2 && !moving(f) && !/\?/.test(stateAt(f))).sort((a, b) => a[0] - b[0]);
// the truth: the pose the annotator fitted to the labeled faces (labels.json pose.frames), on frames it has one
const PF = new Map((L.pose?.frames || []).map(x => [x.f, x]));
// frames with one labeled face: no truth pose (one face fits two tilts), so both are tried as starts: the pose fitted to
// the face, and the same tipped the other way; from either, the step should keep the face and add no faces that are not
// there (excess; a face too steep to label adds a little)
const singles = new Set(ONE ? [...byF].filter(([f, fs]) => fs.length === 1 && !moving(f) && !/\?/.test(stateAt(f))).map(x => x[0]) : []);
const want = new Set([...frames.map(x => x[0]).filter(f => PF.has(f)), ...singles]), last = Math.max(-1, ...want);
// disturbances of a pose (seeded, the same every run)
let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
const unit = () => { const v = [rnd(), rnd(), rnd()], n = Math.hypot(...v); return v.map(x => x / n); };
const turned = (p, deg, shift) => { const a = unit().map(x => x * deg * Math.PI / 180), Q = rodrigues(a), z = p.t[2];
  return { ...p, R: Q.map(r => [0, 1, 2].map(j => r[0] * p.R[0][j] + r[1] * p.R[1][j] + r[2] * p.R[2][j])), t: [p.t[0] + rnd() * 2 * shift * z, p.t[1] + rnd() * 2 * shift * z, p.t[2]] }; };
const KINDS = { fit: p => p, exact: p => p, near: p => turned(p, 6, 0.02), far: p => turned(p, 15, 0.05),
  mirror: p => { const f = [...FACES].sort((a, b) => facing(p, b) - facing(p, a))[0]; return mirrored(p, f) || p; } };
const ONEK = { one: p => p, one_flip: p => mirrored(p, [...FACES].sort((a, b) => facing(p, b) - facing(p, a))[0]) || p };
const inPoly = (x, y, P) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) if ((P[i][1] > y) !== (P[j][1] > y) && x < (P[j][0] - P[i][0]) * (y - P[i][1]) / (P[j][1] - P[i][1]) + P[i][0]) c = !c; return c; };
const res = Object.fromEntries([...Object.keys(KINDS), ...Object.keys(ONEK)].map(k => [k, { err: [], steep: [], excess: [], lost: 0 }]));
const t0 = performance.now();
const ff = spawn('ffmpeg', ['-loglevel', 'fatal', '-i', VIDEO, '-fps_mode', 'passthrough', ...(SC < 1 ? ['-vf', `scale=${W}:${H}:flags=area`] : []), '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'], { stdio: ['ignore', 'pipe', 'inherit'] });
const FS = W * H * 4; let buf = Buffer.alloc(0), i = 0;
outer: for await (const chunk of ff.stdout) {
  buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
  while (buf.length >= FS) {
    const f = i++, rgba = new Uint8ClampedArray(buf.buffer.slice(buf.byteOffset, buf.byteOffset + FS)); buf = buf.subarray(FS);
    if (want.has(f)) {
      const faces = byF.get(f), pf = PF.get(f);
      const one = singles.has(f) && fitPose([{ face: faces[0].face, corners: faces[0].canon }], { W, H, focal });
      if (!pf && !one) continue;
      const truthP = pf ? { R: rodrigues(pf.rotation), t: pf.translation, focal } : { R: one.R, t: one.t, focal };
      const px = faces.map(x => ({ face: x.face, c: x.corners.map(([u, v]) => [u * W, v * H]) }));
      const line = [];
      for (const [k, fn] of Object.entries(pf ? KINDS : ONEK)) {
        if (k === 'fit') { const R = res[k], shown = predictFaces({ ...truthP, focal, W, H }, { minFacing: 0.05 }), es = [];
          for (const x of px) { const q = shown.find(y => y.face === x.face); const e = q ? outlineError(q.corners.map(([u, v]) => [u * W, v * H]), x.c).st : 9; (squash(x.c) < STEEP ? R.steep : R.err).push(e); es.push(`${x.face}${e.toFixed(2)}`); }
          R.excess.push(0); line.push(`fit ${es.join(' ')}`); continue; }
        const tr = cubeTracker({ focal }), T = { R: truthP.R, t: truthP.t, focal };
        for (let w = 0; w < WARM; w++) { tr.seed(T); tr.step(rgba, W, H, { state: stateAt(f) }); } // the colors learned near the truth first
        tr.seed(fn(T));
        const r = tr.step(rgba, W, H, { state: stateAt(f) }), R = res[k];
        if (!(r.status === 'tracked' || r.status === 'acquired')) { R.lost++; line.push(`${k} ${r.status}`); continue; }
        const shown = predictFaces({ ...tr.pose, W, H }, { minFacing: 0.05 }), fixed = new Map((r.faces || []).map(q => [q.face, q.fixed]));
        const es = [];
        for (const x of px) { const q = fixed.get(x.face) || shown.find(y => y.face === x.face)?.corners.map(([u, v]) => [u * W, v * H]);
          const e = q ? outlineError(q, x.c).st : 9; (squash(x.c) < STEEP ? R.steep : R.err).push(e); es.push(`${x.face}${e.toFixed(2)}`); }
        let ta = 0, out = 0; const pq = shown.map(q => fixed.get(q.face) || q.corners.map(([u, v]) => [u * W, v * H]));
        for (let y = 0; y < H; y += 4) for (let x = 0; x < W; x += 4) { if (px.some(P => inPoly(x, y, P.c))) ta++; else if (pq.some(P => inPoly(x, y, P))) out++; }
        R.excess.push(out / ta); line.push(`${k} ${es.join(' ')} ex ${(out / ta).toFixed(2)}${r.flipped ? ' flipped' : ''}`);
      }
      if (VERBOSE) console.log(String(f).padStart(4), line.join(' | '));
    }
    if (f >= last) { ff.kill(); break outer; }
  }
}
const med = xs => { if (!xs.length) return null; const v = xs.slice().sort((a, b) => a - b), m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const pc = (xs, t) => xs.length ? Math.round(100 * xs.filter(v => v <= t).length / xs.length) : null;
console.log(`${frames.filter(x => PF.has(x[0])).length} frames with 2+ labeled faces and a fitted pose, ${singles.size} with one, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
for (const [k, R] of Object.entries(RES = res)) if (R.err.length + R.steep.length + R.lost) console.log(`${k.padEnd(6)} faces ≤0.5 st ${pc(R.err, 0.5)}% (median ${med(R.err)?.toFixed(3)}, ${R.err.length}); steep ≤0.5 ${pc(R.steep, 0.5)}% (${R.steep.length}); excess median ${med(R.excess)?.toFixed(3)}, over 0.3 ${100 - pc(R.excess, 0.3)}%; not tracked ${R.lost}`);
var RES;
