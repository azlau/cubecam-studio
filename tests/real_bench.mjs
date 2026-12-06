// The face detector (js/detect.js) on a real video: capture gtD1s of the cubed-data-v1 dataset (a phone filming a
// person solving a stickerless smart cube, 1080×1920 at 120 fps, by Manas, CC BY-SA 4.0). The video and its data are
// downloaded from Hugging Face into tests/fixtures/real/ on the first run (not part of the repository).
//
// No hand labels are needed: the dataset gives the cube's state before each of its 91 moves. On frames between moves
// (away from any move's onset) a detected face is compared with each face of the true state in its 4 rotations: it is
// right if every cell it read matches (at least 5 read; with 8 or 9 read, one mismatch is allowed), wrong if 2 or more
// read cells disagree with the best match. Frames are scaled to 360×640, as the annotator does (longest side 640).
//
//   node tests/real_bench.mjs [--step N] [--offset K] [--min-frames F] [--quiet] [--both | --cube [--state]]
// --both runs Detect as the annotator does when the frame's state is known (js/cubefit.js detectAll); --cube only the
// cube fit (--state: with the known state).
// Prints, over the sampled frames: frames with a right face, faces found, right, wrong, and the time per frame.
// With --min-frames F it fails unless at least F % of the frames get a right face and at most 10 % of faces are wrong.
import { execFileSync } from 'child_process';
import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url';
import { detectFaces } from '../js/detect.js';
import { cubeFaces, detectAll } from '../js/cubefit.js';
const DET = process.argv.includes('--both') ? 'both' : process.argv.includes('--cube') ? 'cube' : 'faces';
const HERE = path.dirname(fileURLToPath(import.meta.url)), DIR = path.join(HERE, 'fixtures', 'real');
const CAP = 'bef12b32179b4409bbb45a032f2fec7a', HF = `https://huggingface.co/datasets/cubed-core/cubed-data-v1/resolve/main/captures/${CAP}/`;
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? +process.argv[i + 1] : d; };
const STEP = arg('--step', 30), OFF = arg('--offset', 0), MIN = arg('--min-frames', null), QUIET = process.argv.includes('--quiet');
const W = +process.env.BW || 360, H = Math.round(W * 16 / 9);

fs.mkdirSync(DIR, { recursive: true });
for (const f of ['video.mp4', 'clip_ble_ground_truth.json']) {
  const p = path.join(DIR, f);
  if (!fs.existsSync(p)) { console.error(`Downloading ${f}…`); execFileSync('curl', ['-sSfL', '-o', p, HF + f]); }
}
const gt = JSON.parse(fs.readFileSync(path.join(DIR, 'clip_ble_ground_truth.json')));
const COLOR = { U: 'W', R: 'R', F: 'G', D: 'Y', L: 'O', B: 'B' };
const states = gt.states.map(s => [...s].map(c => COLOR[c]).join('')), onsets = gt.moves.map(m => m.frame);
// a frame is "still" if no move starts within 12 frames before or 30 after (a quarter turn takes ~15 frames at 120 fps)
const still = f => !onsets.some(o => f > o - 12 && f < o + 30);
const stateAt = f => states[onsets.filter(o => o <= f).length];
// faces of a state as 9 colors, each in its 4 rotations (row-major 3×3; rotating the grid by 90°)
const rot = c => [6, 3, 0, 7, 4, 1, 8, 5, 2].map(i => c[i]);
const facesOf = st => [0, 1, 2, 3, 4, 5].flatMap(k => { let c = [...st.slice(k * 9, k * 9 + 9)]; const out = []; for (let r = 0; r < 4; r++) { out.push(c); c = rot(c); } return out; });
// fewest mismatches over the faces and rotations of the state, among the cells read; and how many were read
const score = (cells, st) => ({ read: cells.filter(Boolean).length, miss: Math.min(...facesOf(st).map(c => c.reduce((n, x, i) => n + (cells[i] && cells[i] !== x ? 1 : 0), 0))) });
const isRight = s => (s.miss === 0 && s.read >= 5) || (s.read >= 8 && s.miss <= 1), isWrong = s => s.miss >= 2;

// frames: every STEP-th, decoded once and cached as raw RGB
const N = gt.clip.frame_count, frames = [];
for (let f = OFF; f < N; f += STEP) if (still(f)) frames.push(f);
const raw = path.join(DIR, `frames_${STEP}_${OFF}_${W}.rgb`);
if (!fs.existsSync(raw)) {
  console.error(`Decoding ${frames.length} frames…`);
  const sel = frames.map(f => `eq(n\\,${f})`).join('+');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', path.join(DIR, 'video.mp4'), '-vf', `select='${sel}',scale=${W}:${H}:flags=area`, '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo', raw], { maxBuffer: 1 << 30 });
}
const buf = fs.readFileSync(raw), FS = W * H * 3;
if (buf.length !== frames.length * FS) throw new Error(`frames file has ${buf.length / FS} frames, expected ${frames.length}`);

let withRight = 0, found = 0, right = 0, wrong = 0, flagged = 0, flaggedWrong = 0, ms = 0; const per = [];
frames.forEach((f, k) => {
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let p = 0, o = k * FS; p < W * H; p++) { rgba[p * 4] = buf[o + p * 3]; rgba[p * 4 + 1] = buf[o + p * 3 + 1]; rgba[p * 4 + 2] = buf[o + p * 3 + 2]; rgba[p * 4 + 3] = 255; }
  const t0 = performance.now(), faces = DET === 'both' ? detectAll(rgba, W, H, { state: stateAt(f), detect: detectFaces }) : DET === 'cube' ? cubeFaces(rgba, W, H, process.argv.includes('--state') ? { state: stateAt(f) } : {}) : detectFaces(rgba, W, H, process.env.MINST ? { minStickers: +process.env.MINST } : {}); ms += performance.now() - t0;
  const st = stateAt(f), sc = faces.map(d => score(d.cells, st));
  found += faces.length; const r = sc.filter(isRight).length; right += r; wrong += sc.filter(isWrong).length; if (r) withRight++;
  faces.forEach((d, i) => { if (d.offState) { flagged++; if (isWrong(sc[i])) flaggedWrong++; } });
  per.push(`${f}:${sc.map(s => `${s.read - s.miss}/${s.read}`).join(',') || '-'}`);
  if (process.env.DEBUG) faces.forEach((d, i) => { const fs6 = facesOf(st), mir = c => [2, 1, 0, 5, 4, 3, 8, 7, 6].map(j => c[j]); let b = null, bs = -1, bm = -1; for (const c of fs6) { const n = c.reduce((a, x, j) => a + (d.cells[j] === x), 0), nm = mir(c).reduce((a, x, j) => a + (d.cells[j] === x), 0); if (n > bs) { bs = n; b = c; } bm = Math.max(bm, nm); }
    const sc1 = score(d.cells, st); if (isWrong(sc1)) console.log(f, 'WRONG', d.cells.map(c => c || '.').join(''), 'best', b.join(''), 'miss', sc1.miss, 'read', sc1.read, 'edge', d.edge?.toFixed(2), 'n', d.stickers, 'src', d.src, 'corners', d.corners.map(q => q.map(Math.round).join(',')).join(' ')); });
});
const pct = x => (100 * x / frames.length).toFixed(0) + '%';
if (!QUIET) console.log(per.join(' '));
console.log(`${frames.length} frames (every ${STEP}th from ${OFF}, between moves): a right face on ${withRight} (${pct(withRight)}); faces found ${found}, right ${right}, wrong ${wrong}${flagged ? ` (${flagged} flagged as not matching the state, ${flaggedWrong} of them wrong)` : ''}; ${(ms / frames.length).toFixed(1)} ms per frame`);
if (MIN != null) {
  const ok = 100 * withRight / frames.length >= MIN && wrong <= 0.1 * Math.max(1, found);
  console.log(ok ? 'ALL CHECKS PASSED' : `FAIL: needs a right face on ${MIN}% of frames and at most 10% wrong faces`);
  process.exit(ok ? 0 : 1);
}
