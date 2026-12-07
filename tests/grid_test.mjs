// Grid crossings found in the image (js/grid.js) against hand-labelled faces: each labelled face's 4 corners give its
// 16 grid points (corners, groove ends, inner crossings) through its perspective. Inner crossings a person moved (keyframe grid) are used as they are. From the labelled outline moved by a
// random error (each corner by up to --err stickers, plus the whole face), findGrid looks for the grooves; reported: how
// often all 4 inner lines are found, and the error of the inner crossings and of the corners before and after, in
// stickers (median, 90th percentile), for faces seen face-on and steep faces apart.
//   node tests/grid_test.mjs --labels ../cubecam-data/recordings/X/labels.json --video ../cubecam-data/recordings/X/video.webm
// Options: --max-width 640 (as the tracker; 0: full size), --err 0.2, --seeds 3, --verbose. Env GRD='{…}' sets GRID.
import { spawn } from 'child_process';
import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url';
import { findGrid, setGrid, homography, hApply, UNIT, INNER, GRID16 } from '../js/grid.js';
import { isTruth, squash, STEEP } from '../js/bench.js';
if (process.env.GRD) setGrid(JSON.parse(process.env.GRD));
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const opt = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const LABELS = opt('--labels', path.join(ROOT, '..', 'cubecam-data', 'demo', 'gtd1s-clip', 'labels.json'));
const VIDEO = opt('--video', path.join(ROOT, 'demo', 'gtd1s', 'video.webm'));
const L = JSON.parse(fs.readFileSync(LABELS, 'utf8')), VERBOSE = process.argv.includes('--verbose');
const W0 = L.pose?.camera?.width || +opt('--width'), H0 = L.pose?.camera?.height || +opt('--height'), MW = +opt('--max-width', 640);
const SC = MW ? Math.min(1, MW / Math.max(W0, H0)) : 1, W = Math.round(W0 * SC), H = Math.round(H0 * SC);
const ERR = +opt('--err', 0.2), SEEDS = +opt('--seeds', 3);
const truth = L.tracks.flatMap(t => t.keyframes.filter(k => isTruth(k) && k.corners).map(k => ({ face: t.face, f: k.f, corners: k.corners.map(([x, y]) => [x * W, y * H]), grid: k.grid || null })));
// the inner crossings as labelled: where a person moved one (keyframe grid), there; else where the corners put it
const KEYS_IN = ['1,1', '2,1', '2,2', '1,2'];
const want = new Set(truth.map(x => x.f)), last = Math.max(...want);
let seed = 12345; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const rows = [];
const ff = spawn('ffmpeg', ['-loglevel', 'fatal', '-i', VIDEO, '-fps_mode', 'passthrough', ...(SC < 1 ? ['-vf', `scale=${W}:${H}:flags=area`] : []), '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'], { stdio: ['ignore', 'pipe', 'inherit'] });
const FS = W * H * 4; let buf = Buffer.alloc(0), i = 0;
const errSt = (Hinv, pts, ref) => pts.reduce((a, p, k) => { const g = hApply(Hinv, p); return a + 3 * Math.hypot(g[0] - ref[k][0], g[1] - ref[k][1]); }, 0) / pts.length;
function measure(rgba, f) {
  for (const t of truth.filter(x => x.f === f)) {
    const Ht = homography(UNIT, t.corners), Hinv = homography(t.corners, UNIT), steep = squash(t.corners) < STEEP;
    const REF = KEYS_IN.map((k, n) => t.grid?.[k] ? hApply(Hinv, [t.grid[k][0] * W, t.grid[k][1] * H]) : INNER[n]);
    for (let s = 0; s < SEEDS; s++) {
      const sh = [(rnd() - 0.5) * 2 * ERR / 3, (rnd() - 0.5) * 2 * ERR / 3];
      const start = UNIT.map(([u, v]) => hApply(Ht, [u + sh[0] + (rnd() - 0.5) * ERR / 3, v + sh[1] + (rnd() - 0.5) * ERR / 3]));
      const Hs = homography(UNIT, start), before = errSt(Hinv, INNER.map(p => hApply(Hs, p)), REF), cb = errSt(Hinv, start, UNIT);
      const r = findGrid(rgba, W, H, start);
      const after = r?.inner ? errSt(Hinv, r.inner, REF) : null, ca = r?.corners ? errSt(Hinv, r.corners, UNIT) : null;
      rows.push({ f, face: t.face, steep, before, after, cb, ca, lines: r ? r.lines.filter(Boolean).length : 0 });
      if (VERBOSE && s === 0) console.log(`${String(f).padStart(5)} ${t.face}${steep ? '*' : ' '} lines ${rows.at(-1).lines}/4  crossings ${before.toFixed(3)} → ${after?.toFixed(3) ?? '–'} st  corners ${cb.toFixed(3)} → ${ca?.toFixed(3) ?? '–'} st`);
    }
  }
}
for await (const chunk of ff.stdout) {
  buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
  while (buf.length >= FS) { if (want.has(i)) measure(new Uint8ClampedArray(buf.buffer.slice(buf.byteOffset, buf.byteOffset + FS)), i); i++; buf = buf.subarray(FS); }
  if (i > last) { ff.kill(); break; }
}
const q = (a, p) => { const v = a.filter(x => x != null).sort((x, y) => x - y); return v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))].toFixed(3) : '–'; };
for (const [name, g] of [['face-on', rows.filter(r => !r.steep)], ['steep', rows.filter(r => r.steep)]]) {
  if (!g.length) continue;
  const ok = g.filter(r => r.after != null), better = ok.filter(r => r.after < r.before).length;
  console.log(`${name} (${g.length / SEEDS} faces × ${SEEDS}, start error ${ERR} st, ${W}×${H}): grid found ${Math.round(100 * ok.length / g.length)}%; crossings median ${q(g.map(r => r.before), 0.5)} → ${q(ok.map(r => r.after), 0.5)} st, p90 ${q(g.map(r => r.before), 0.9)} → ${q(ok.map(r => r.after), 0.9)}; corners median ${q(g.map(r => r.cb), 0.5)} → ${q(ok.map(r => r.ca), 0.5)}, p90 ${q(g.map(r => r.cb), 0.9)} → ${q(ok.map(r => r.ca), 0.9)}; closer on ${Math.round(100 * better / Math.max(1, ok.length))}%`);
}
