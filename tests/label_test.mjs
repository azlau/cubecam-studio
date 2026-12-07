// The cube tracking test of the annotator (Details → Cube tracking test), offline: runs the color cube tracker
// (js/cubefit.js cubeTracker, as B and the in-app test run it) through a recording and compares its outlines with the
// faces labeled by hand in a labels.json. Labels and recordings are private data and are not in this repository:
// they come from the data repository (cubecam-data), checked out next to this one by default.
//
// Errors are measured in stickers on the hand-labeled face (a face is 3 stickers wide): the predicted corners are mapped
// into the labeled face's own 3×3 grid through the perspective of its 4 labeled corners, so an error means the same at
// any distance and angle. Faces squashed to less than half their width (steeper than about 60°) count for "found" but
// not for accuracy. Targets: median ≤ 0.15 sticker, 90% ≤ 0.3, 95% of the labeled faces found.
//
//   node tests/label_test.mjs [--labels path/labels.json] [--video path/video.webm] [--step N] [--json out.json]
//        [--verbose] [--frames f0-f1]
// Defaults: the demo clip (demo/gtd1s/video.webm) with ../cubecam-data/demo/gtd1s-clip/labels.json.
import { spawn, execFileSync } from 'child_process';
import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url';
import { cubeTracker, setTrack, TRACK, setAlign, ALIGN, setRefine, buildPlate, setPlate } from '../js/cubefit.js';
if (process.env.PLT) setPlate(JSON.parse(process.env.PLT));
if (process.env.AL) setAlign(JSON.parse(process.env.AL));
if (process.env.RF) setRefine(JSON.parse(process.env.RF));
import { predictFaces, interpPose } from '../js/pose.js';
import { applyAlg } from '../js/cube.js';
import { homography, hApply } from '../js/grid.js';
import { isTruth, outlineError, squash, STEEP } from '../js/bench.js';
import { trackedLabels } from '../js/cuberun.js';
import { anchorTilt, setAnchor, ANCHOR } from '../js/anchors.js';
if (process.env.TRK) setTrack(JSON.parse(process.env.TRK));

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..');
const opt = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const LABELS = opt('--labels', path.join(ROOT, '..', 'cubecam-data', 'demo', 'gtd1s-clip', 'labels.json'));
const VIDEO = opt('--video', path.join(ROOT, 'demo', 'gtd1s', 'video.webm'));
const VERBOSE = process.argv.includes('--verbose'), REFINED = !process.argv.includes('--no-refined');
const L = JSON.parse(fs.readFileSync(LABELS, 'utf8'));
const W0 = L.pose?.camera?.width || +opt('--width'), H0 = L.pose?.camera?.height || +opt('--height');
// the tracker runs on frames at most 640 px wide or high, as in the app (colorTrack: maxWidth 640)
const SC = Math.min(1, +opt('--max-width', 640) / Math.max(W0, H0)), W = Math.round(W0 * SC), H = Math.round(H0 * SC);
L.moves ||= [];
const N = L.frame_count, FT = path.join(path.dirname(VIDEO), 'frames.json'), ts = Array.isArray(L.frame_times) ? L.frame_times : fs.existsSync(FT) ? JSON.parse(fs.readFileSync(FT, 'utf8')).timestamps_us : null;
const fps = +opt('--fps', ts ? (ts.length - 1) / ((ts.at(-1) - ts[0]) / 1e6) : 30);
const STEP = +opt('--step', Math.max(1, Math.round(fps / 30)));
const [FA, FB] = (opt('--frames', `0-${N - 1}`)).split('-').map(Number);
const focal = L.pose?.camera?.focal_px ? L.pose.camera.focal_px * SC : null, NEAR = +opt('--near', 0);

// cube state on each frame: the start state with the moves done by then
const moves = [...L.moves].sort((a, b) => a.f1 - b.f1), steps = []; { let s = L.cube.state; for (const m of moves) { s = applyAlg(s, m.move); steps.push({ f: m.f1, s }); } }
const stateAt = f => { let s = L.cube.state; for (const x of steps) if (x.f <= f) s = x.s; return Number.isInteger(L.cube.turns_from) && f >= L.cube.turns_from ? s.replace(/./g, (c, i) => i % 9 === 4 ? c : '?') : s; }; // turns not marked from cube.turns_from: centers only
const moving = f => L.moves.some(m => m.f0 <= f && f < m.f1);

// truth: hand-labeled faces
const truth = L.tracks.flatMap(t => t.keyframes.filter(k => isTruth(k) && k.corners && k.f >= FA && k.f <= FB).map(k => ({ face: t.face, f: k.f, corners: k.corners.map(([x, y]) => [x * W, y * H]) })));
// parts of faces (pieces): scored by shape only, against any face the tracker shows (no face name needed); env
// PIECES=1 also cuts test parts from the face keyframes (their names dropped) to check the scoring itself
const pieceTruth = (L.pieces || []).filter(x => x.f >= FA && x.f <= FB && x.corners?.length === 4).map(x => ({ f: x.f, rows: x.rows, cols: x.cols, corners: x.corners.map(([u, v]) => [u * W, v * H]) }));
if (process.env.PIECES) for (const [n, x] of truth.entries()) { const [r, c] = [[2, 3], [1, 3], [1, 1], [2, 2]][n % 4], Hm = homography([[0, 0], [3, 0], [3, 3], [0, 3]], x.corners), o = n % (4 - Math.max(r, c));
  pieceTruth.push({ f: x.f, rows: r, cols: c, corners: [[o, o], [o + c, o], [o + c, o + r], [o, o + r]].map(q => hApply(Hm, q)) }); }
const truthFrames = new Set([...truth.map(x => x.f), ...pieceTruth.map(x => x.f)]);

const outlineErr = outlineError;
const size = q => { let a = 0; for (let i = 0; i < 4; i++) { const p = q[i], r = q[(i + 1) % 4]; a += p[0] * r[1] - r[0] * p[1]; } return Math.sqrt(Math.abs(a) / 2); };

// ---- frames: decoded by ffmpeg at the video's size, streamed ----
async function* frames() {
  const ff = spawn('ffmpeg', ['-loglevel', 'fatal', '-i', VIDEO, '-fps_mode', 'passthrough', ...(SC < 1 ? ['-vf', `scale=${W}:${H}:flags=area`] : []), '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const FS = W * H * 4; let buf = Buffer.alloc(0), i = 0;
  for await (const chunk of ff.stdout) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= FS) { yield { i: i++, rgba: new Uint8ClampedArray(buf.buffer.slice(buf.byteOffset, buf.byteOffset + FS)) }; buf = buf.subarray(FS); }
    if (i > FB) { ff.kill(); break; }
  }
}

// --draw F out.png: frame F with the hand labels (white), the tracker's pose (red: every face it predicts) and its
// refined faces (green)
const DRAW = +opt('--draw', -1), DRAWOUT = process.argv[process.argv.indexOf('--draw') + 2];
function drawFrame(rgba, f, r) {
  const img = Buffer.from(rgba), put = (x, y, c) => { x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= W || y >= H) return; const o = (y * W + x) * 4; img[o] = c[0]; img[o + 1] = c[1]; img[o + 2] = c[2]; };
  const line = (p, q, c) => { const n = Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1])) || 1; for (let k = 0; k <= n; k++) { const x = p[0] + (q[0] - p[0]) * k / n, y = p[1] + (q[1] - p[1]) * k / n; put(x, y, c); put(x + 1, y, c); } };
  const quad = (q, c) => q.forEach((v, k) => line(v, q[(k + 1) % 4], c));
  if (tracker.pose) for (const q of predictFaces({ ...tracker.pose, W, H }, { minFacing: 0.05 })) quad(q.corners.map(([x, y]) => [x * W, y * H]), [255, 60, 60]);
  for (const q of r.faces || []) quad(q.fixed, [60, 255, 120]);
  for (const t of truth.filter(x => x.f === f)) quad(t.corners, [255, 255, 255]);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-i', '-', DRAWOUT], { input: img });
  console.log(`drew frame ${f} (${r.status}, match ${r.match?.toFixed?.(2)}, faces ${(r.faces || []).map(q => q.face).join('')}) to ${DRAWOUT}`);
}
const t0 = performance.now(), tracker = cubeTracker(focal ? { focal } : {}), tpath = [], status = {}, raw = new Map(), line = [];
let processed = 0;
const PATHF = opt('--path', null); // cache of the tracked path (--path file: reused if it exists, else written)
if (PATHF && fs.existsSync(PATHF)) { const c = JSON.parse(fs.readFileSync(PATHF, 'utf8')); tpath.push(...c.tpath); for (const x of c.tpath) raw.set(x.f, x); Object.assign(status, c.status); processed = c.processed; }
else for await (const { i, rgba } of frames()) {
  if (i < FA || i > FB) continue;
  if ((i - FA) % STEP && !truthFrames.has(i)) continue;
  processed++;
  const near = L.moves.filter(m => i >= m.f0 - NEAR && i < m.f1 + NEAR), alt = near.flatMap(m => [stateAt(m.f0 - 1), stateAt(m.f1)]);
  const r = tracker.step(rgba, W, H, { state: stateAt(i), moving: moving(i), alt });
  status[r.status] = (status[r.status] || 0) + 1;
  if ((r.status === 'tracked' || r.status === 'acquired') && r.faces.length) { const p = tracker.pose; const pose = { R: p.R, t: p.t, focal: p.focal, W, H }, faces = Object.fromEntries(r.faces.map(q => [q.face, q.fixed.map(([x, y]) => [x / W, y / H])])); tpath.push({ f: i, pose, faces, m: r.match }); raw.set(i, { pose, faces }); }
  if (VERBOSE) line.push(`${i}:${r.status[0]}${r.faces?.length ?? 0}${r.faces?.map(q => q.face).join("") || ""}@${r.match?.toFixed(2) ?? "-"}`);
  if (i === DRAW) drawFrame(rgba, i, r);
}
// track backward too (as the app does; --one-way: forward only) (frames decoded in chunks, each run in reverse) and keep, per frame, the direction whose pose
// matches the colors better
// as the app: after the forward pass, a background picture from its poses (buildPlate) for the backward pass (--no-plate:
// none; env PL=2: also a second forward pass with it)
let plate = null;
const PLM = process.env.PL ?? (process.argv.includes('--no-plate') || process.argv.includes('--one-way') ? '' : '1');
if (PLM && !(PATHF && fs.existsSync(PATHF))) {
  const byF = new Map(tpath.map(p => [p.f, p])), samples = [], EV = +(process.env.PLSTEP || 8);
  for await (const { i, rgba } of frames()) if (i % EV === 0 && byF.has(i)) samples.push({ rgba, pose: byF.get(i).pose });
  const tp = performance.now(); plate = buildPlate(samples, W, H); console.log(`plate: ${plate.frames} frames, ${Math.round(plate.covered * 100)}% of the picture, ${Math.round(performance.now() - tp)} ms`);
  if (+PLM >= 2) {
    const fw = cubeTracker({ ...(focal ? { focal } : {}), plate }), cur = new Map(tpath.map(p => [p.f, p])); let took = 0;
    for await (const { i: f, rgba } of frames()) {
      if (f < FA || f > FB || ((f - FA) % STEP && !truthFrames.has(f))) continue;
      const r = fw.step(rgba, W, H, { state: stateAt(f), moving: moving(f) });
      if ((r.status === 'tracked' || r.status === 'acquired') && r.faces.length) {
        const p = fw.pose, e = { f, pose: { R: p.R, t: p.t, focal: p.focal, W, H }, faces: Object.fromEntries(r.faces.map(q => [q.face, q.fixed.map(([x, y]) => [x / W, y / H])])), m: r.match };
        const o = cur.get(f); if (!o || e.m > o.m + 0.02 || process.env.PLREPLACE) { cur.set(f, e); took++; }
      }
    }
    tpath.length = 0; tpath.push(...[...cur.values()].sort((x, y) => x.f - y.f)); raw.clear(); for (const x of tpath) raw.set(x.f, x);
    console.log(`forward with the plate: used on ${took}`);
  }
}
if (!process.argv.includes('--one-way') && !(PATHF && fs.existsSync(PATHF))) {
  const back = cubeTracker({ ...(focal ? { focal } : {}), plate }), fwd = new Map(tpath.map(p => [p.f, p])), CH = 120;
  let nb = 0, took = 0;
  for (let b = FB; b >= FA; b -= CH) {
    const a = Math.max(FA, b - CH + 1), chunk = [];
    const ff = spawn('ffmpeg', ['-loglevel', 'fatal', '-i', VIDEO, '-fps_mode', 'passthrough', '-vf', `select='between(n\\,${a}\\,${b})'${SC < 1 ? `,scale=${W}:${H}:flags=area` : ''}`, '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'], { stdio: ['ignore', 'pipe', 'inherit'] });
    const FS = W * H * 4; let buf = Buffer.alloc(0), i = a;
    for await (const c of ff.stdout) { buf = buf.length ? Buffer.concat([buf, c]) : c; while (buf.length >= FS) { chunk.push({ i: i++, rgba: new Uint8ClampedArray(buf.buffer.slice(buf.byteOffset, buf.byteOffset + FS)) }); buf = buf.subarray(FS); } }
    for (const { i: f, rgba } of chunk.reverse()) {
      if ((f - FA) % STEP && !truthFrames.has(f)) continue;
      const r = back.step(rgba, W, H, { state: stateAt(f), moving: moving(f) });
      if ((r.status === 'tracked' || r.status === 'acquired') && r.faces.length) {
        nb++; const p = back.pose, e = { f, pose: { R: p.R, t: p.t, focal: p.focal, W, H }, faces: Object.fromEntries(r.faces.map(q => [q.face, q.fixed.map(([x, y]) => [x / W, y / H])])), m: r.match };
        const o = fwd.get(f); if (!o || e.m > o.m + 0.02) { fwd.set(f, e); took++; }
      }
    }
  }
  tpath.length = 0; tpath.push(...[...fwd.values()].sort((x, y) => x.f - y.f)); raw.clear(); for (const x of tpath) raw.set(x.f, x);
  console.log(`backward: followed ${nb} frames, used on ${took}`);
}
const secs = (performance.now() - t0) / 1000;
if (PATHF && !fs.existsSync(PATHF)) fs.writeFileSync(PATHF, JSON.stringify({ tpath, status, processed }));

// B's labels: keyframes chosen on the tracked poses (as the annotator adds them), interpolated
if (process.env.ANCH) setAnchor(JSON.parse(process.env.ANCH));
if (!process.argv.includes('--no-anchors')) { const ch = anchorTilt(tpath, ANCHOR); for (const e of tpath) raw.set(e.f, e); console.log(`anchors: tilt changed on ${ch.length} frames${ch.length ? ' (' + ch.slice(0, 20).join(' ') + (ch.length > 20 ? ' …' : '') + ')' : ''}`); }
const lab = trackedLabels(tpath, { fps, W, H, legacy: process.argv.includes('--legacy'), ...(process.env.LAB ? JSON.parse(process.env.LAB) : {}) });
const labPose = f => lab.poseAt(f);

const rows = truth.map(x => {
  const sq = squash(x.corners), sz = size(x.corners), steep = sq < STEEP;
  const one = p => { if (!p) return null; const q = predictFaces(p, { minFacing: 0.15 }).find(y => y.face === x.face); return q ? outlineErr(q.corners.map(([u, v]) => [u * W, v * H]), x.corners) : null; };
  const fromFaces = fc => fc?.[x.face] ? outlineErr(fc[x.face].map(([u, v]) => [u * W, v * H]), x.corners) : null; // refined outlines (normalized)
  const lp = labPose(x.f), rw = raw.get(x.f);
  const e = REFINED ? (lp && fromFaces(lab.facesAt(x.f))) : one(lp), re = (REFINED && fromFaces(rw?.faces)) || one(rw?.pose);
  const st = e ? 'found' : lp ? 'face not shown' : moving(x.f) ? 'during a move' : 'cube not followed';
  return { f: x.f, face: x.face, status: st, squash: +sq.toFixed(2), steep, face_px: +sz.toFixed(1), err_px: e && +e.px.toFixed(1), err_st: e && +e.st.toFixed(3), raw_err_px: re && +re.px.toFixed(1), raw_err_st: re && +re.st.toFixed(3) };
});
// a part against the faces shown on its frame: every place (and turn) it could have in each face's 3×3, the one that
// fits best; error in stickers of the part (through the perspective of its own corners)
function partError(faces, x) {
  const toGrid = homography(x.corners, [[0, 0], [x.cols, 0], [x.cols, x.rows], [0, x.rows]]), own = [[0, 0], [x.cols, 0], [x.cols, x.rows], [0, x.rows]];
  let best = null;
  for (const fc of faces) { const Hm = homography([[0, 0], [3, 0], [3, 3], [0, 3]], fc);
    for (const [r, c] of [[x.rows, x.cols], [x.cols, x.rows]]) for (let i = 0; i + r <= 3; i++) for (let j = 0; j + c <= 3; j++) {
      const q = [[j, i], [j + c, i], [j + c, i + r], [j, i + r]].map(p => hApply(Hm, p));
      for (const dir of [1, -1]) for (let s0 = 0; s0 < 4; s0++) { let px = 0, st = 0;
        for (let n = 0; n < 4; n++) { const p = q[((s0 + dir * n) % 4 + 4) % 4], t = x.corners[n], g = hApply(toGrid, p); px += Math.hypot(p[0] - t[0], p[1] - t[1]); st += Math.hypot(g[0] - own[n][0], g[1] - own[n][1]); }
        if (!best || px < best.px) best = { px: px / 4, st: st / 4 }; }
    } }
  return best;
}
const pieceRows = pieceTruth.map(x => { const p = labPose(x.f); if (!p) return { ...x, status: 'cube not followed' };
  const fc = REFINED ? lab.facesAt(x.f) : null, faces = predictFaces(p, { minFacing: 0.05 }).map(q => (fc?.[q.face] || q.corners).map(([u, v]) => [u * W, v * H]));
  const e = partError(faces, x); return { ...x, status: e ? 'found' : 'face not shown', err_st: e && +e.st.toFixed(3), err_px: e && +e.px.toFixed(1) }; });
const med = xs => { if (!xs.length) return null; const v = xs.slice().sort((a, b) => a - b), m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const q90 = xs => { if (!xs.length) return null; const v = xs.slice().sort((a, b) => a - b); return v[Math.min(v.length - 1, Math.floor(0.9 * v.length))]; };
const r3 = v => v == null ? null : Math.round(v * 1000) / 1000;
const acc = rows.filter(r => !r.steep), found = rows.filter(r => r.status === 'found'), accF = acc.filter(r => r.status === 'found');
const est = accF.map(r => r.err_st), rawSt = acc.filter(r => r.raw_err_st != null).map(r => r.raw_err_st);
// wobble: what B's labels show on every frame of their stretches (a keyframe's refined outline, else the interpolated
// pose), and per face corner the second difference over 3 consecutive frames, in stickers of that face (1/3 of its side)
const shown = f => { const p = lab.poseAt(f); if (!p) return null; const fc = REFINED ? lab.facesAt(f) : null, out = {};
  for (const q of predictFaces(p, { minFacing: 0.3 })) out[q.face] = (fc?.[q.face] || q.corners).map(([u, v]) => [u * W, v * H]);
  return out; };
const wob = [];
for (const [f0, f1] of lab.stretches) {
  let a = shown(f0), b = shown(f0 + 1);
  for (let f = f0 + 2; f <= f1; f++) {
    const c = shown(f);
    if (a && b && c) for (const face in c) { if (!a[face] || !b[face]) continue;
      const side = (Math.hypot(b[face][1][0] - b[face][0][0], b[face][1][1] - b[face][0][1]) + Math.hypot(b[face][2][0] - b[face][1][0], b[face][2][1] - b[face][1][1])) / 2;
      for (let k = 0; k < 4; k++) wob.push(Math.hypot(c[face][k][0] - 2 * b[face][k][0] + a[face][k][0], c[face][k][1] - 2 * b[face][k][1] + a[face][k][1]) / (side / 3)); }
    a = b; b = c;
  }
}
const summary = {
  truth_faces: rows.length, truth_frames: truthFrames.size, steep_faces: rows.length - acc.length,
  found: r3(found.length / rows.length),
  median_st: r3(med(est)), p90_st: r3(q90(est)),
  within_half_st: r3(acc.filter(r => r.status === 'found' && r.err_st <= 0.5).length / (acc.length || 1)), // found and readable, of the non-steep faces
  // the steep faces on their own (nearly edge-on beside one big face: where the pose is least pinned down); not found counts as not readable
  steep_median_st: r3(med(rows.filter(r => r.steep).map(r => r.status === 'found' ? r.err_st : 9))), steep_within_half_st: r3(rows.filter(r => r.steep && r.status === 'found' && r.err_st <= 0.5).length / (rows.length - acc.length || 1)),
  within_0_3_st: r3(acc.filter(r => r.status === 'found' && r.err_st <= 0.3).length / (acc.length || 1)),
  median_px: med(accF.map(r => r.err_px)),
  tracker_median_st: r3(med(rawSt)), tracker_faces: rawSt.length,
  wobble_st: r3(med(wob)), wobble_p90_st: r3(q90(wob)),
  frames_processed: processed, followed: tpath.length, keyframes: lab.keyframes, stretches: lab.stretches, s: +secs.toFixed(1), ms_per_frame: +(1000 * secs / processed).toFixed(0),
};
if (VERBOSE) { console.log(line.join(' ')); for (const r of rows) console.log(`${String(r.f).padStart(4)} ${r.face} ${r.status.padEnd(17)} ${r.err_st ?? '–'} st (${r.err_px ?? '–'} px)  tracker ${r.raw_err_st ?? '–'} st  squash ${r.squash}${r.steep ? ' steep' : ''}`); }
console.log(`statuses: ${Object.entries(status).map(([k, v]) => `${k} ${v}`).join(', ')}`);
console.log(`found ${Math.round(100 * summary.found)}% of ${rows.length} faces; error (not steep, ${accF.length}): median ${summary.median_st} st, 90% ${summary.p90_st} st (median ${summary.median_px} px); readable (≤ 0.5 st) ${Math.round(100 * summary.within_half_st)}%, ≤ 0.3 st ${Math.round(100 * summary.within_0_3_st)}%; tracker alone median ${summary.tracker_median_st} st on ${summary.tracker_faces}; wobble ${summary.wobble_st} st (90% ${summary.wobble_p90_st}); ${summary.keyframes} keyframes; ${summary.s} s (${summary.ms_per_frame} ms/frame)`);
console.log(`steep faces (${rows.length - acc.length}): median ${summary.steep_median_st} st, readable ${Math.round(100 * summary.steep_within_half_st)}%`);
// excess: on each labeled frame, the part of the cube as drawn (all faces facing the camera ≥ 0.05) that lies outside
// the labeled faces, as a share of the labeled area (a cube tipped too far or drawn too big shows faces that are not
// there); rasterized at 1/4 scale. Faces too steep to label add a little.
const inPolyT = (x, y, P) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) if ((P[i][1] > y) !== (P[j][1] > y) && x < (P[j][0] - P[i][0]) * (y - P[i][1]) / (P[j][1] - P[i][1]) + P[i][0]) c = !c; return c; };
const excess = [];
for (const f of new Set(truth.map(x => x.f))) { const p = labPose(f); if (!p) continue;
  const tq = [...truth.filter(x => x.f === f).map(x => x.corners), ...pieceTruth.filter(x => x.f === f).map(x => x.corners)];
  const fc = REFINED ? lab.facesAt(f) : null, pq = predictFaces(p, { minFacing: 0.05 }).map(q => (fc?.[q.face] || q.corners).map(([u, v]) => [u * W, v * H]));
  let ta = 0, out = 0; for (let y = 0; y < H; y += 4) for (let x = 0; x < W; x += 4) { const inT = tq.some(P => inPolyT(x, y, P)); if (inT) ta++; else if (pq.some(P => inPolyT(x, y, P))) out++; }
  if (ta) excess.push({ f, e: out / ta }); }
if (excess.length) { const ev = excess.map(x => x.e); console.log(`excess (drawn cube outside the labeled faces, ${ev.length} frames): median ${r3(med(ev))}, 90% ${r3(q90(ev))}, over 0.3 on ${Math.round(100 * ev.filter(v => v > 0.3).length / ev.length)}%`);
  if (VERBOSE) console.log('excess by frame: ' + excess.map(x => `${x.f}:${x.e.toFixed(2)}`).join(' ')); }
if (pieceRows.length) { const pe = pieceRows.filter(r => r.status === 'found').map(r => r.err_st);
  console.log(`parts (${pieceRows.length}): found ${Math.round(100 * pe.length / pieceRows.length)}%, median ${r3(med(pe))} st, readable (≤ 0.5 st) ${Math.round(100 * pe.filter(v => v <= 0.5).length / pieceRows.length)}%`);
  if (VERBOSE) for (const r of pieceRows) console.log(`part ${String(r.f).padStart(4)} ${r.rows}×${r.cols} ${r.status} ${r.err_st ?? '–'} st (${r.err_px ?? '–'} px)`); }
const out = opt('--json', null);
if (out) fs.writeFileSync(out, JSON.stringify({ labels: path.basename(path.dirname(LABELS)), track: TRACK, align: ALIGN, summary, rows, parts: pieceRows }, null, 1));
