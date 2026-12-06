// Tracker benchmark: measures the face tracker against keyframes placed by hand, on the recording's own video.
// From every hand keyframe it follows the face to the next few hand keyframes (ignoring everything in between) and
// compares the tracker's corners there with the hand-placed ones. As a baseline it also measures plain interpolation:
// the error at each of those keyframes if that keyframe had been skipped (interpolating its two neighbors).
// The report holds numbers only (corner positions and errors), never images, so it can be shared without the video.
import { followFace, smoothPath } from './trackrun.js';
import { quadShape } from './tracker.js';

export const BENCH_FORMAT = 'cubecam-tracker-bench';
const TOOL = new Set(['detect', 'track', 'pose']);
// keyframes trusted as ground truth: placed or corrected by a person (not interpolation copies, not unchecked tool output)
export const isTruth = k => k.src === 'human' || k.src == null || (TOOL.has(k.src) && k.reviewed !== false && !!k.proposal);

// Visible stretches of a track (split at gaps), each as its list of truth keyframes.
export function stretches(track) {
  const out = []; let cur = [];
  for (const k of track.keyframes) { if (k.gap && cur.length) { out.push(cur); cur = []; } if (isTruth(k)) cur.push(k); }
  if (cur.length) out.push(cur);
  return out.filter(s => s.length >= 2);
}
const lerp = (a, b, u) => a.corners.map((p, n) => [p[0] + (b.corners[n][0] - p[0]) * u, p[1] + (b.corners[n][1] - p[1]) * u]);
function errors(pred, truth, W, H) {
  const d = pred.map((p, n) => [(p[0] - truth[n][0]) * W, (p[1] - truth[n][1]) * H]), e = d.map(([x, y]) => Math.hypot(x, y));
  return { max: Math.max(...e), mean: e.reduce((s, x) => s + x, 0) / 4, d };
}
const r2 = x => Math.round(x * 100) / 100;

// Runs the benchmark. rec: { file (video.webm File), frames (timestamps µs), labels, meta }, src: an open FrameSource
// (optional). opts: { ahead (truth keyframes to run past, default 4), maxFrames (per run, default 240), tracker,
// maxWidth, includeName }. onProgress({ run, runs, face, f }) after each run; stop() ends early.
export async function benchmark(rec, src, opts = {}, { onProgress = () => {}, stop = () => false } = {}) {
  const { ahead = 4, maxFrames = 240, includeName = false } = opts;
  const W = rec.meta?.video?.width || opts.width, H = rec.meta?.video?.height || opts.height;
  if (!W || !H) throw new Error('The recording has no video size in meta.json.');
  if (!src) { const { FrameSource } = await import('./framesrc.js'); src = await FrameSource.open(rec.file, rec.frames); }
  const plan = [];
  for (const t of rec.labels.tracks || []) for (const S of stretches(t)) for (let i = 0; i + 1 < S.length; i++) plan.push({ t, S, i });
  const runs = [], rows = [], t0 = performance.now();
  let frames = 0;
  for (const [ri, { t, S, i }] of plan.entries()) {
    if (stop()) break;
    const a = S[i], last = S[Math.min(S.length - 1, i + ahead)], end = Math.min(last.f, a.f + maxFrames);
    const res = await followFace(src, { f0: a.f, corners: a.corners, occ: a.occluded || [], dir: 1, end, maxWidth: opts.maxWidth, tracker: opts.tracker }, { stop });
    if (res.reason === 'stopped') break;
    const raw = res.path, sm = smoothPath(raw), byF = new Map(raw.map((p, n) => [p.f, n]));
    frames += raw.length - 1;
    const reachedTo = raw.at(-1).f;
    runs.push({ face: t.face, track: t.id, start: a.f, target: end, reached: reachedTo, stopped: reachedTo < end ? res.reason : null, frames: raw.length - 1 });
    for (let j = i + 1; j < S.length && S[j].f <= end; j++) {
      const g = S[j], n = byF.get(g.f), row = { face: t.face, start: a.f, f: g.f, dist: g.f - a.f };
      const sh = quadShape(g.corners.map(([x, y]) => [x * W, y * H]));
      row.size = r2(Math.sqrt(sh.area)); row.ratio = r2(sh.ratio);
      const prev = S[j - 1]; row.speed = r2(Math.max(...g.corners.map((p, k) => Math.hypot((p[0] - prev.corners[k][0]) * W, (p[1] - prev.corners[k][1]) * H))) / (g.f - prev.f)); // px/frame
      row.occluded = (g.occluded || []).length;
      if (S[j + 1] && j - 1 >= 0) { const b = S[j + 1], e = errors(lerp(S[j - 1], b, (g.f - S[j - 1].f) / (b.f - S[j - 1].f)), g.corners, W, H); row.interp = r2(e.max); row.interp_gap = b.f - S[j - 1].f; }
      if (n == null) { row.reached = false; rows.push(row); continue; }
      const e = errors(sm[n].corners, g.corners, W, H), er = errors(raw[n].corners, g.corners, W, H);
      Object.assign(row, { reached: true, err: r2(e.max), err_mean: r2(e.mean), err_raw: r2(er.max), d: e.d.map(v => v.map(r2)), pred: sm[n].corners.map(v => v.map(x => +x.toFixed(5))), truth: g.corners.map(v => v.map(x => +x.toFixed(5))), diag: raw[n].diag });
      rows.push(row);
    }
    onProgress({ run: ri + 1, runs: plan.length, face: t.face, f: a.f });
  }
  const ms = performance.now() - t0, v = rec.meta?.video || {}, c = rec.meta?.conditions || {};
  return {
    format: BENCH_FORMAT, version: 1, created: new Date().toISOString(), app_version: opts.appVersion || null,
    recording: { ...(includeName ? { id: rec.meta?.id, name: rec.meta?.name } : {}), video: { width: W, height: H, fps: v.fps_nominal, frames: rec.frames.length, codec: v.encoder?.codec },
      conditions: { lighting: c.lighting || null, light_direction: c.light_direction || null, background: c.background || [], cube: c.cube || null }, source: rec.meta?.source ? { kind: rec.meta.source.kind, site: rec.meta.source.site, url: includeName ? rec.meta.source.url : undefined } : null },
    options: { ahead, maxFrames, maxWidth: opts.maxWidth || 960, tracker: opts.tracker || {} },
    timing: { frames, ms_per_frame: frames ? r2(ms / frames) : null },
    complete: runs.length === plan.length,
    summary: summarize(rows, runs), runs, rows,
  };
}

const quant = (a, q) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return r2(s[Math.min(s.length - 1, Math.floor(q * (s.length - 1) + 0.5))]); };
export const BUCKETS = [[1, 5], [6, 15], [16, 30], [31, Infinity]];
export function summarize(rows, runs) {
  const reached = rows.filter(r => r.reached), cmp = reached.filter(r => r.interp != null);
  const stopReasons = {};
  for (const r of runs) if (r.stopped) stopReasons[r.stopped] = (stopReasons[r.stopped] || 0) + 1;
  return {
    truth_frames: rows.length, reached: reached.length, runs: runs.length,
    within_px: Object.fromEntries([1, 2, 4, 8].map(px => [px, reached.length ? r2(reached.filter(r => r.err <= px).length / reached.length) : null])),
    by_distance: BUCKETS.map(([a, b]) => {
      const R = rows.filter(r => r.dist >= a && r.dist <= b), E = R.filter(r => r.reached).map(r => r.err), I = R.filter(r => r.reached && r.interp != null);
      return { frames: b === Infinity ? `${a}+` : `${a}–${b}`, n: R.length, reached: E.length, median: quant(E, 0.5), p90: quant(E, 0.9), interp_median: quant(I.map(r => r.interp), 0.5), better_than_interp: I.length ? r2(I.filter(r => r.err < r.interp).length / I.length) : null };
    }),
    tracker_median: quant(reached.map(r => r.err), 0.5), interp_median: quant(cmp.map(r => r.interp), 0.5),
    better_than_interp: cmp.length ? r2(cmp.filter(r => r.err < r.interp).length / cmp.length) : null,
    stopped_early: runs.filter(r => r.stopped).length, stop_reasons: stopReasons,
  };
}
// Short text version of a report, for pasting into a message.
export function summaryText(rep) {
  const s = rep.summary, v = rep.recording.video;
  const lines = [`Tracker benchmark: ${rep.label || `${v.width}×${v.height} @ ${v.fps || '?'} fps`}, ${s.runs} runs from hand keyframes, ${s.reached}/${s.truth_frames} hand keyframes reached, ${rep.timing.ms_per_frame ?? '–'} ms/frame${rep.complete ? '' : ' (stopped early)'}`,
    `Corner error (max of 4 corners, px): median ${s.tracker_median ?? '–'} · interpolation with that keyframe skipped: median ${s.interp_median ?? '–'} · tracker better on ${s.better_than_interp == null ? '–' : Math.round(s.better_than_interp * 100) + '%'}`,
    `Within 1/2/4/8 px: ${[1, 2, 4, 8].map(px => s.within_px[px] == null ? '–' : Math.round(s.within_px[px] * 100) + '%').join(' / ')}`,
    'Frames from start | n | reached | median | p90 | interp median | better than interp',
    ...s.by_distance.map(b => `${b.frames} | ${b.n} | ${b.reached} | ${b.median ?? '–'} | ${b.p90 ?? '–'} | ${b.interp_median ?? '–'} | ${b.better_than_interp == null ? '–' : Math.round(b.better_than_interp * 100) + '%'}`),
    `Stopped before the target: ${s.stopped_early} of ${s.runs}${Object.keys(s.stop_reasons).length ? ' (' + Object.entries(s.stop_reasons).map(([k, n]) => `${k}: ${n}`).join('; ') + ')' : ''}`];
  return lines.join('\n');
}

// ---- outline errors in stickers (the cube tracking test, in the app and offline) ----
// A predicted face outline against a hand-labeled one (corners in px): the mean corner distance in px, and in stickers
// on the labeled face (its 3×3 grid, through the perspective of its 4 labeled corners), in the corner order (any start,
// either direction) that fits best. In stickers an error means the same at any distance and angle; half a sticker is
// the limit for reading colors.
function homography(src, dst) { // 4 point pairs → 3×3 (h33 = 1)
  const A = [], b = [];
  for (let i = 0; i < 4; i++) { const [x, y] = src[i], [u, v] = dst[i]; A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u); A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v); }
  for (let c = 0; c < 8; c++) { let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r; [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]]; for (let r = 0; r < 8; r++) if (r !== c) { const k = A[r][c] / A[c][c]; for (let j = c; j < 8; j++) A[r][j] -= k * A[c][j]; b[r] -= k * b[c]; } }
  const h = b.map((v, i) => v / A[i][i]); return [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1]];
}
const hApply = (M, [x, y]) => { const w = M[2][0] * x + M[2][1] * y + M[2][2]; return [(M[0][0] * x + M[0][1] * y + M[0][2]) / w, (M[1][0] * x + M[1][1] * y + M[1][2]) / w]; };
const SQ = [[0, 0], [3, 0], [3, 3], [0, 3]];
export function outlineError(pred, truth) {
  const toGrid = homography(truth, SQ); let best = null;
  for (const dir of [1, -1]) for (let s = 0; s < 4; s++) {
    let px = 0, st = 0;
    for (let n = 0; n < 4; n++) { const p = pred[((s + dir * n) % 4 + 4) % 4], q = truth[n], g = hApply(toGrid, p), t = SQ[n]; px += Math.hypot(p[0] - q[0], p[1] - q[1]); st += Math.hypot(g[0] - t[0], g[1] - t[1]); }
    if (!best || px < best.px) best = { px: px / 4, st: st / 4 };
  }
  return best;
}
// how squashed a labeled face is (px corners): the shorter of its two mid-lines over the longer (1: face-on; below
// 0.5, steeper than about 60°: too steep to read colors, so left out of the accuracy)
export function squash(q) {
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const m1 = d(mid(q[0], q[1]), mid(q[2], q[3])), m2 = d(mid(q[1], q[2]), mid(q[3], q[0])); return Math.min(m1, m2) / Math.max(m1, m2);
}
export const STEEP = 0.5;
