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
