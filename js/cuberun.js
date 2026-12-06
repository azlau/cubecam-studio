// Following the whole cube through a recording: one face tracker per visible face, and on every frame one rigid cube
// pose fitted to all the faces tracked (js/pose.js). The pose keeps the faces consistent: a face whose tracker drifts
// or fails is put back where the cube says it is, faces turning into view get a tracker, and the cube is followed as
// long as at least one face can be tracked. Tracking stops when no face can be followed, when the faces stop fitting
// one cube (usually a layer turning), at `end`, or when stop() says so.
import { pyramid, FaceTracker } from './tracker.js';
import { fitPose, predictFaces, faceFacing, rotvec, rodrigues, interpPose } from './pose.js';

const START_FACING = 0.3;   // a face gets a tracker once it faces the camera at least this much (cosine)
const KEEP_FACING = 0.12;   // and loses it below this (too edge-on to track)

// pose: { R, t, focal, W, H } on frame f0 (W, H: the video's full size; corners are normalized, so the pose works at
// any decoding size). faces: the faces labeled on frame f0 ({ face, corners } in fixed order): they get trackers from
// their labeled corners, however edge-on they are. Resolves with { path: [{ f, pose, faces, rms, diag }], reason }.
export async function followCube(src, { f0, pose, faces: given = [], dir = 1, end, maxWidth = 960, maxRms = 6, tracker: topts = {} }, { onFrame = () => {}, stop = () => false } = {}) {
  const { W, H, focal } = pose, path = [], trackers = new Map(), lostAt = new Map();
  let reason = null, prev = pose, bad = 0;
  const toPx = (c, fr) => c.map(([x, y]) => [x * fr.w - 0.5, y * fr.h - 0.5]), toNorm = (q, fr) => q.map(([x, y]) => [(x + 0.5) / fr.w, (y + 0.5) / fr.h]);
  const inside = (c) => c.every(([x, y]) => x > 0.005 && y > 0.005 && x < 0.995 && y < 0.995);
  const startFaces = (P, fr, ps, f) => { // trackers for faces turned toward the camera that have none
    for (const q of predictFaces(ps, { minFacing: START_FACING })) {
      if (trackers.has(q.face) || !inside(q.corners) || (lostAt.has(q.face) && Math.abs(f - lostAt.get(q.face)) < 8)) continue;
      try { trackers.set(q.face, new FaceTracker(P, toPx(q.corners, fr), topts)); } catch { /* too small or degenerate */ }
    }
  };
  for await (const fr of src.frames(f0, dir, { end, maxWidth })) {
    if (stop()) { fr.bmp.close(); reason = 'stopped'; break; }
    const P = pyramid(fr.gray, fr.w, fr.h);
    if (!path.length) {
      for (const g of given) if (faceFacing(pose, g.face) > 0.05) { try { trackers.set(g.face, new FaceTracker(P, toPx(g.corners, fr), topts)); } catch { /* too small */ } }
      startFaces(P, fr, pose, fr.i);
      const p = { f: fr.i, pose, faces: [...trackers.keys()], rms: 0, diag: { start: true } };
      path.push(p); fr.bmp.close(); await onFrame(p, null); continue;
    }
    // follow each face, then fit one cube to the faces that were found
    const got = [], lost = {};
    for (const [face, tr] of trackers) {
      const r = tr.step(P);
      if (r.q) got.push({ face, corners: toNorm(r.q, fr), ncc: r.ncc, tr }); else lost[face] = r.lost;
    }
    let fit = null, used = got;
    if (got.length) {
      fit = fitPose(got, { W, H, focal, init: prev });
      // one face that does not fit the others (a tracker that slipped onto a neighbor, a hand): drop it and refit
      if (fit && got.length >= 2 && fit.rms > maxRms / 2) {
        const worst = Object.entries(fit.perFace).sort((a, b) => b[1] - a[1])[0][0], rest = got.filter(g => g.face !== worst);
        const f2 = fitPose(rest, { W, H, focal, init: prev });
        if (f2 && f2.rms < fit.rms / 2) { fit = f2; used = rest; lost[worst] = 'did not fit the cube'; }
      }
    }
    if (!fit) { reason = got.length ? 'the faces do not fit one cube' : `lost every face (${Object.values(lost)[0] || 'none in view'})`; fr.bmp.close(); break; }
    bad = fit.rms > maxRms ? bad + 1 : 0;
    if (bad >= 2) { reason = 'the faces stopped fitting one cube (a layer turning?)'; fr.bmp.close(); break; }
    // trackers that failed or did not fit restart from where the cube puts their face (or stop if it turned away)
    for (const face of Object.keys(lost)) { trackers.delete(face); lostAt.set(face, fr.i); }
    for (const [face, tr] of trackers) if (faceFacing(fit, face) < KEEP_FACING) trackers.delete(face);
    startFaces(P, fr, fit, fr.i);
    const p = { f: fr.i, pose: { R: fit.R, t: fit.t, focal, W, H }, faces: used.map(g => g.face), rms: +fit.rms.toFixed(2), diag: { tracked: used.length, lost } };
    path.push(p); prev = fit;
    await onFrame(p, fr.bmp);
  }
  return { path, reason };
}

// Fewest frames whose poses, interpolated, stay within tol pixels of every tracked pose (corners of the faces turned
// toward the camera): starts from the two ends and adds the frame of the largest disagreement until it fits.
// interp(nodes, f) is pose.js interpPose; returns the chosen path points.
export function choosePoseKeys(path, interp, { tol = 3, max = 60, context = [] } = {}) {
  if (path.length < 2) return path.slice();
  const keys = [path[0], path.at(-1)], W = path[0].pose.W, H = path[0].pose.H;
  const corners = ps => predictFaces({ ...ps, W, H }, { minFacing: 0.15 });
  const dev = (a, b) => { // largest corner distance between two poses, over faces visible in both
    const A = corners(a), B = new Map(corners(b).map(q => [q.face, q.corners])); let m = 0;
    for (const q of A) { const c = B.get(q.face); if (c) for (let k = 0; k < 4; k++) m = Math.max(m, Math.hypot((q.corners[k][0] - c[k][0]) * W, (q.corners[k][1] - c[k][1]) * H)); }
    return m;
  };
  while (keys.length < max) {
    const nodes = [...context, ...keys.map(k => ({ ...k.pose, f: k.f }))].sort((a, b) => a.f - b.f);
    let worst = null, wd = tol;
    for (const p of path) { if (keys.includes(p)) continue; const ip = interp(nodes, p.f); if (!ip) continue; const d = dev(ip, p.pose); if (d > wd) { wd = d; worst = p; } }
    if (!worst) break;
    keys.push(worst);
  }
  return keys.sort((a, b) => a.f - b.f);
}

// Removes frame-to-frame jitter from the tracked poses (a single face leaves its tilt loosely fixed): a local
// quadratic fit over 2h+1 frames of the translation and of the rotation (as rotation vectors relative to the frame
// itself). The first pose (the starting keyframe) stays exactly as it was.
const mm = (A, B) => A.map(r => [0, 1, 2].map(j => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
const T3 = A => [0, 1, 2].map(j => [A[0][j], A[1][j], A[2][j]]);
export function smoothPoses(path, h = 4) {
  const n = path.length, out = path.map(p => ({ ...p, pose: { ...p.pose } }));
  for (let i = 1; i < n; i++) {
    const a = Math.max(0, i - h), b = Math.min(n - 1, i + h); if (b - a < 2) continue;
    const Ri = path[i].pose.R, Rt = T3(Ri), M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], rhs = Array.from({ length: 6 }, () => [0, 0, 0]);
    for (let j = a; j <= b; j++) {
      const x = j - i, w = 1 - Math.abs(x) / (h + 1), v = [1, x, x * x], r = rotvec(mm(path[j].pose.R, Rt)), t = path[j].pose.t, y = [...r, ...t];
      for (let r1 = 0; r1 < 3; r1++) { for (let c = 0; c < 3; c++) M[r1][c] += w * v[r1] * v[c]; for (let k = 0; k < 6; k++) rhs[k][r1] += w * v[r1] * y[k]; }
    }
    const det = M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
    if (Math.abs(det) < 1e-9) continue;
    const c0 = y => { // first coefficient of M⁻¹ y (Cramer's rule)
      const m = [[y[0], M[0][1], M[0][2]], [y[1], M[1][1], M[1][2]], [y[2], M[2][1], M[2][2]]];
      return (m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])) / det;
    };
    const v = rhs.map(c0);
    out[i].pose = { ...path[i].pose, R: mm(rodrigues(v.slice(0, 3)), Ri), t: v.slice(3) };
  }
  return out;
}

// Labels from color tracking (js/cubefit.js cubeTracker run over frames, as B and the cube tracking test run it):
// path [{ f, pose: { R, t, focal } (video px), faces: { face: corners (normalized, the face's own order) } }] →
// stretches where the cube was followed (split where it was not for more than `gap` frames), each with the keyframes the
// annotator adds: the fewest whose 3D interpolation stays within tol px of the tracked poses, plus where a face comes
// into or leaves view.
// Wobble: the poses are smoothed over time (smoothPoses, ±`smooth` tracked frames), and so is each face's refinement:
// its corners' offsets from where the pose puts them, averaged over ±`smoothFaces` s (outliers left out), so the
// outlines follow the cube's motion and not each frame's fitting noise.
// poseAt(f): the labels' pose on frame f; facesAt(f): the outlines they show ({ face: corners, normalized }): on a
// keyframe its (smoothed) faces, between keyframes the interpolated pose plus the offsets interpolated between the two
// keyframes. opts: { fps, W, H, tol, gap, smooth, smoothFaces, legacy }.
export function trackedLabels(path, { fps = 30, W, H, tol = 3, gap = null, smooth = 6, smoothFaces = 0.2, legacy = false } = {}) {
  const step = Math.max(1, Math.round(fps / 30)); gap ??= Math.max(3 * step, Math.round(0.4 * fps));
  const P = path.map(p => ({ ...p, pose: legacy ? { R: p.pose.R, t: p.pose.t, focal: p.pose.focal } : { ...p.pose, W, H } })).sort((a, b) => a.f - b.f), segs = [];
  for (const p of P) { if (!segs.length || p.f - segs.at(-1).at(-1).f > gap) segs.push([]); segs.at(-1).push(p); }
  const proj = p => Object.fromEntries(predictFaces({ ...p.pose, W, H }, { minFacing: 0.05 }).map(q => [q.face, q.corners]));
  const facingAt = p => new Set(predictFaces({ ...p.pose, W, H }, { minFacing: 0.15 }).map(q => q.face));
  const out = segs.filter(sg => sg.length >= 2).map(sg => {
    const sorted = (smooth ? smoothPoses(sg, smooth) : sg).slice().sort((a, b) => a.f - b.f), force = [];
    // each face's refinement as offsets from the (smoothed) pose's outline, smoothed over time
    const pr = sorted.map(proj), off = sorted.map((p, i) => Object.fromEntries(Object.entries(p.faces || {}).filter(([f]) => pr[i][f]).map(([f, c]) => [f, c.map((v, k) => [v[0] - pr[i][f][k][0], v[1] - pr[i][f][k][1]])])));
    const win = smoothFaces * fps;
    sorted.forEach((p, i) => {
      if (!p.faces || legacy) return;
      const faces = {};
      for (const f in off[i]) {
        const near = []; // offsets of this face within the window, weighted by closeness in time
        for (let j = i; j >= 0 && p.f - sorted[j].f <= win; j--) if (off[j][f]) near.push([off[j][f], 1 - (p.f - sorted[j].f) / (win + 1)]);
        for (let j = i + 1; j < sorted.length && sorted[j].f - p.f <= win; j++) if (off[j][f]) near.push([off[j][f], 1 - (sorted[j].f - p.f) / (win + 1)]);
        const mean = ws => [0, 1, 2, 3].map(k => [0, 1].map(a => { let s = 0, w = 0; for (const [o, wt] of ws) { s += wt * o[k][a]; w += wt; } return s / w; }));
        let m = mean(near); // leave out offsets far from the first mean (a frame where the face was fitted wrong), once
        const d = o => Math.max(...o.map((v, k) => Math.hypot(v[0] - m[k][0], v[1] - m[k][1]))), ds = near.map(([o]) => d(o)).sort((x, y) => x - y), cut = 2.5 * (ds[ds.length >> 1] || 0) + 1e-4;
        const kept = near.filter(([o]) => d(o) <= cut); if (kept.length) m = mean(kept);
        faces[f] = pr[i][f].map((v, k) => [v[0] + m[k][0], v[1] + m[k][1]]); off[i][f]._s = m;
      }
      p.faces = faces;
    });
    for (let i = 1; i < sorted.length; i++) { const A0 = facingAt(sorted[i - 1]), B0 = facingAt(sorted[i]); for (const f of B0) if (!A0.has(f)) force.push(sorted[i]); for (const f of A0) if (!B0.has(f)) force.push(sorted[i - 1]); }
    const keys = [...new Set([...choosePoseKeys(sorted, interpPose, { tol, max: Math.max(60, sorted.length) }), ...force, sorted[0], sorted.at(-1)])].sort((a, b) => a.f - b.f);
    const koff = keys.map(k => { const i = sorted.indexOf(k); return Object.fromEntries(Object.entries(off[i]).map(([f, o]) => [f, o._s || o])); });
    return { f0: sorted[0].f, f1: sorted.at(-1).f, sorted, keys, koff, nodes: keys.map(k => ({ f: k.f, ...k.pose, W, H })) };
  });
  const segAt = f => out.find(x => f >= x.f0 && f <= x.f1);
  return {
    stretches: out.map(s => [s.f0, s.f1]), keyframes: out.reduce((n, s) => n + s.keys.length, 0), segments: out,
    poseAt: f => { const s = segAt(f); return s ? interpPose(s.nodes, f) : null; },
    keyAt: f => { for (const s of out) { const k = s.keys.find(x => x.f === f); if (k) return k; } return null; },
    facesAt: f => {
      const s = segAt(f); if (!s) return null;
      const i = s.keys.findIndex(k => k.f >= f), k1 = s.keys[i];
      if (k1?.f === f) return { ...proj(k1), ...(k1.faces || {}) };
      const k0 = s.keys[i - 1], p = interpPose(s.nodes, f); if (!p || !k0 || !k1) return null;
      const pp = Object.fromEntries(predictFaces(p, { minFacing: 0.05 }).map(q => [q.face, q.corners])), u = (f - k0.f) / (k1.f - k0.f), o0 = s.koff[i - 1], o1 = s.koff[i];
      for (const face in pp) { const a = o0[face], b = o1[face]; if (!a && !b) continue; const A = a || b, B = b || a; pp[face] = pp[face].map((v, k) => [v[0] + A[k][0] + (B[k][0] - A[k][0]) * u, v[1] + A[k][1] + (B[k][1] - A[k][1]) * u]); }
      return pp;
    },
  };
}

// How much the outlines trackedLabels shows (lab.facesAt over its stretches, faces facing ≥ 0.3) jitter from frame to
// frame: per face corner the second difference over 3 consecutive frames, in stickers of that face (a third of its side).
// Returns the list of values (empty if nothing was followed).
export function labelWobble(lab, W, H) {
  const shown = f => { const p = lab.poseAt(f); if (!p) return null; const fc = lab.facesAt(f), out = {};
    for (const q of predictFaces({ ...p, W, H }, { minFacing: 0.3 })) out[q.face] = (fc?.[q.face] || q.corners).map(([u, v]) => [u * W, v * H]);
    return out; };
  const wob = [];
  for (const [f0, f1] of lab.stretches) {
    let a = shown(f0), b = shown(f0 + 1);
    for (let f = f0 + 2; f <= f1; f++) {
      const c = shown(f);
      if (a && b && c) for (const face in c) { if (!a[face] || !b[face]) continue;
        const B = b[face], side = (Math.hypot(B[1][0] - B[0][0], B[1][1] - B[0][1]) + Math.hypot(B[2][0] - B[1][0], B[2][1] - B[1][1])) / 2;
        for (let k = 0; k < 4; k++) wob.push(Math.hypot(c[face][k][0] - 2 * B[k][0] + a[face][k][0], c[face][k][1] - 2 * B[k][1] + a[face][k][1]) / (side / 3)); }
      a = b; b = c;
    }
  }
  return wob;
}
