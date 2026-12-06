// The cube tracker (js/cubefit.js cubeTracker) on the real video of tests/real_bench.mjs (capture gtD1s of
// cubed-data-v1, stickerless cube, by Manas, CC BY-SA 4.0; downloaded into tests/fixtures/real/ by real_bench.mjs).
// The tracker runs through the whole video, every STEP-th frame, with the dataset's cube state on each frame and the
// moves' frames marked as moving (as the annotator knows them from the moves on the timeline). It is scored like
// real_bench.mjs, on the frames between moves that real_bench samples (every 30th frame from 0 and from 15): a face is
// right if the cells read on it match a face of the true state. "Detect" is what the annotator's Detect would show with
// the tracker: the color-grid detector's faces plus the tracker's where they don't overlap.
//   node tests/real_track.mjs [--step N] [--min-frames F]
import { execFileSync } from 'child_process';
import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url';
import { detectFaces } from '../js/detect.js';
import { cubeTracker, stateAgreement, setTrack } from '../js/cubefit.js';
if (process.env.TRK) setTrack(JSON.parse(process.env.TRK)); // e.g. TRK='{"lostAfter":2}'
const HERE = path.dirname(fileURLToPath(import.meta.url)), DIR = path.join(HERE, 'fixtures', 'real');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? +process.argv[i + 1] : d; };
const STEP = arg('--step', 5), MIN = arg('--min-frames', null), W = 360, H = 640, FS = W * H * 3;
if (!fs.existsSync(path.join(DIR, 'video.mp4'))) execFileSync('node', [path.join(HERE, 'real_bench.mjs'), '--quiet'], { stdio: 'inherit' });
const gt = JSON.parse(fs.readFileSync(path.join(DIR, 'clip_ble_ground_truth.json')));
const COLOR = { U: 'W', R: 'R', F: 'G', D: 'Y', L: 'O', B: 'B' };
const states = gt.states.map(s => [...s].map(c => COLOR[c]).join('')), onsets = gt.moves.map(m => m.frame);
const stateAt = f => states[onsets.filter(o => o <= f).length];
const still = f => !onsets.some(o => f > o - 12 && f < o + 30);
const moving = f => onsets.some(o => f >= o - 3 && f < o + 20); // a quarter turn takes ~15 frames at 120 fps
const rot = c => [6, 3, 0, 7, 4, 1, 8, 5, 2].map(i => c[i]);
const facesOf = st => [0, 1, 2, 3, 4, 5].flatMap(k => { let c = [...st.slice(k * 9, k * 9 + 9)]; const out = []; for (let r = 0; r < 4; r++) { out.push(c); c = rot(c); } return out; });
const score = (cells, st) => ({ read: cells.filter(Boolean).length, miss: Math.min(...facesOf(st).map(c => c.reduce((n, x, i) => n + (cells[i] && cells[i] !== x ? 1 : 0), 0))) });
const isRight = s => (s.miss === 0 && s.read >= 5) || (s.read >= 8 && s.miss <= 1), isWrong = s => s.miss >= 2;

const N = gt.clip.frame_count, frames = []; for (let f = 0; f < N; f += STEP) frames.push(f);
const raw = path.join(DIR, `seq_${STEP}_${W}.rgb`);
if (!fs.existsSync(raw)) {
  console.error(`Decoding ${frames.length} frames…`);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', path.join(DIR, 'video.mp4'), '-vf', `select='not(mod(n\\,${STEP}))',scale=${W}:${H}:flags=area`, '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo', raw]);
}
const fd = fs.openSync(raw, 'r'), nb = fs.fstatSync(fd).size / FS;
if (nb !== frames.length) throw new Error(`${nb} frames decoded, expected ${frames.length}`);
const isEval = f => (f % 30 === 0 || f % 30 === 15) && still(f);

const trk = cubeTracker(), buf = Buffer.alloc(FS), rgba = new Uint8ClampedArray(W * H * 4).fill(255);
const T = { n: 0, right: 0, wrong: 0, found: 0 }, D = { n: 0, right: 0, wrong: 0, found: 0 }, st8 = {}, half = [{ n: 0, d: 0, N: 0 }, { n: 0, d: 0, N: 0 }]; let nEval = 0, ms = 0;
const tally = (A, faces, st) => { const sc = faces.map(d => score(d.cells, st)); A.found += faces.length; const r = sc.filter(isRight).length; A.right += r; A.wrong += sc.filter(isWrong).length; if (r) A.n++; };
const ctr = q => [q.reduce((s, p) => s + p[0], 0) / 4, q.reduce((s, p) => s + p[1], 0) / 4], size = q => Math.hypot(q[2][0] - q[0][0], q[2][1] - q[0][1]) / 1.41;
const line = [];
frames.forEach((f, k) => {
  fs.readSync(fd, buf, 0, FS, k * FS);
  for (let p = 0; p < W * H; p++) { rgba[p * 4] = buf[p * 3]; rgba[p * 4 + 1] = buf[p * 3 + 1]; rgba[p * 4 + 2] = buf[p * 3 + 2]; }
  const st = stateAt(f), t0 = performance.now(), r = trk.step(rgba, W, H, { state: st, moving: moving(f) }); ms += performance.now() - t0;
  st8[r.status] = (st8[r.status] || 0) + 1;
  if (!isEval(f)) return;
  nEval++; const n0 = T.n, d0 = D.n; tally(T, r.faces, st);
  // Detect with the tracker: color-grid faces (those matching no face of the state flagged and replaceable) + tracked
  let out = detectFaces(rgba, W, H).map(d => ({ ...d, off: stateAgreement(d.cells, st) < 0 }));
  for (const d of r.faces) { const c = ctr(d.corners), near = o => Math.hypot(...ctr(o.corners).map((v, i) => v - c[i])) < 0.5 * size(d.corners); if (out.some(o => near(o) && !o.off)) continue; out = out.filter(o => !near(o)); out.push(d); }
  tally(D, out, st);
  const hf = half[f % 30 ? 1 : 0]; hf.N++; hf.n += T.n - n0; hf.d += D.n - d0;
  line.push(`${f}:${r.status[0]}${r.faces.length}`);
});
const pct = x => (100 * x / nEval).toFixed(0) + '%';
if (process.argv.includes('--verbose')) console.log(line.join(' '));
console.log(`tracker over ${frames.length} frames (every ${STEP}th): ${Object.entries(st8).map(([k, v]) => `${k} ${v}`).join(', ')}; ${(ms / frames.length).toFixed(0)} ms per frame`);
console.log(`${nEval} scored frames: tracker alone: a right face on ${T.n} (${pct(T.n)}), faces ${T.found}, right ${T.right}, wrong ${T.wrong}`);
console.log(`  Detect with the tracker: a right face on ${D.n} (${pct(D.n)}), faces ${D.found}, right ${D.right}, wrong ${D.wrong}`);
console.log(`  by frame set (every 30th from 0 / from 15): tracker ${half.map(h => (100 * h.n / h.N).toFixed(0) + '%').join(' / ')}, Detect ${half.map(h => (100 * h.d / h.N).toFixed(0) + '%').join(' / ')}`);
if (MIN != null) { const ok = 100 * D.n / nEval >= MIN && D.wrong <= 0.1 * Math.max(1, D.found); console.log(ok ? 'ALL CHECKS PASSED' : `FAIL: needs ${MIN}%`); process.exit(ok ? 0 : 1); }
