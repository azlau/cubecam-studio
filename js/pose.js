// 3D pose of the cube from labeled face outlines. The cube is a rigid cube with edge 1 centered at the origin (cube
// coordinates as in cube.js: x right, y up, z front). The camera is a pinhole with square pixels, its principal point at
// the image center, looking along +z with y down (x_img = f·X/Z + W/2, y_img = f·Y/Z + H/2, in pixels with 0..W
// spanning the image like the labels' 0..1). Given the 4 corners of 2 or more faces on one frame, fitPose finds the
// rotation R, translation t and focal length f that best reproject the 3D face corners onto the labeled ones
// (Levenberg–Marquardt on the corner distances in pixels); predictFaces then gives the outlines of the other faces.
import { FACES, facePos, faceNormal } from './cube.js';

const CORNER_CELLS = [0, 2, 8, 6]; // a face's corners in its own fixed order (facelets 0, 2, 8, 6), as in labels' proposals
const CORNERS3D = Object.fromEntries(FACES.split('').map(f => [f, CORNER_CELLS.map(i => facePos(f, Math.floor(i / 3), i % 3).map(v => v * 0.5))]));
export const faceCorners3D = f => CORNERS3D[f];

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => Math.hypot(a[0], a[1], a[2]);
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const mv = (R, v) => [dot(R[0], v), dot(R[1], v), dot(R[2], v)];
const mm = (A, B) => A.map(r => [0, 1, 2].map(j => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
const T3 = A => [0, 1, 2].map(j => [A[0][j], A[1][j], A[2][j]]);
export function rodrigues(w) {
  const th = norm(w); if (th < 1e-12) return [[1, -w[2], w[1]], [w[2], 1, -w[0]], [-w[1], w[0], 1]];
  const [x, y, z] = scale(w, 1 / th), c = Math.cos(th), s = Math.sin(th), C = 1 - c;
  return [[c + x * x * C, x * y * C - z * s, x * z * C + y * s], [y * x * C + z * s, c + y * y * C, y * z * C - x * s], [z * x * C - y * s, z * y * C + x * s, c + z * z * C]];
}
export function rotvec(R) { // inverse of rodrigues
  const c = Math.max(-1, Math.min(1, (R[0][0] + R[1][1] + R[2][2] - 1) / 2)), th = Math.acos(c), v = [R[2][1] - R[1][2], R[0][2] - R[2][0], R[1][0] - R[0][1]];
  if (th < 1e-9) return scale(v, 0.5);
  if (Math.PI - th < 1e-4) { // near 180°: axis from the largest diagonal entry
    const i = [0, 1, 2].reduce((m, k) => R[k][k] > R[m][m] ? k : m, 0), a = [0, 1, 2].map(k => (R[k][i] + (k === i ? 1 : 0)) / 2), n = norm(a);
    return scale(a, th / n);
  }
  return scale(v, th / (2 * Math.sin(th)));
}
function solve(A, b) { // Gaussian elimination with partial pivoting; A is n×n (copied)
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-14) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) { const k = M[r][c] / M[c][c]; for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j]; }
  }
  const x = new Array(n);
  for (let r = n - 1; r >= 0; r--) { let s = M[r][n]; for (let j = r + 1; j < n; j++) s -= M[r][j] * x[j]; x[r] = s / M[r][r]; }
  return x;
}
// homography mapping src[i] (2D) to dst[i] (2D), 4 points; 3×3 rows with h33 = 1
function homography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solve(A, b); if (!h) return null;
  return [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1]];
}

// Projects cube point X with pose { R, t, focal } into pixels (cx, cy: principal point). Null behind the camera.
export function project(pose, X, cx, cy) {
  const q = mv(pose.R, X); q[0] += pose.t[0]; q[1] += pose.t[1]; q[2] += pose.t[2];
  return q[2] > 1e-6 ? [pose.focal * q[0] / q[2] + cx, pose.focal * q[1] / q[2] + cy] : null;
}
const LOCAL = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
// Pose from one face's corners for a guessed focal length (planar homography decomposition).
function poseFromFace(face, px, focal, cx, cy) {
  const P = CORNERS3D[face], a = sub(P[1], P[0]), b = sub(P[3], P[0]), c = scale(P.reduce((s, p) => [s[0] + p[0], s[1] + p[1], s[2] + p[2]], [0, 0, 0]), 0.25);
  const Hm = homography(LOCAL, px.map(([x, y]) => [(x - cx) / focal, (y - cy) / focal])); if (!Hm) return null;
  let m1 = [Hm[0][0], Hm[1][0], Hm[2][0]], m2 = [Hm[0][1], Hm[1][1], Hm[2][1]], m3 = [Hm[0][2], Hm[1][2], Hm[2][2]];
  let l = 2 / (norm(m1) + norm(m2)); if (m3[2] < 0) l = -l;
  m1 = scale(m1, l); m2 = scale(m2, l); m3 = scale(m3, l);
  const x = scale(m1, 1 / norm(m1)), z = cross(x, m2); if (norm(z) < 1e-9) return null;
  const zn = scale(z, 1 / norm(z)), y = cross(zn, x);
  const R = mm(T3([x, y, zn]), [a, b, cross(a, b)]); // R maps a → x, b → y, a×b → z
  return { R, t: sub(m3, mv(R, c)), focal };
}
function residuals(pose, obs, cx, cy) {
  const r = [];
  for (const o of obs) for (let i = 0; i < 4; i++) {
    const p = project(pose, CORNERS3D[o.face][i], cx, cy);
    if (!p) { r.push(1e4, 1e4); continue; }
    r.push(p[0] - o.px[i][0], p[1] - o.px[i][1]);
  }
  return r;
}
const sq = r => r.reduce((s, v) => s + v * v, 0);
const step = (pose, d, freeF) => ({ R: mm(rodrigues([d[0], d[1], d[2]]), pose.R), t: [pose.t[0] + d[3], pose.t[1] + d[4], pose.t[2] + d[5]], focal: freeF ? pose.focal * Math.exp(d[6]) : pose.focal });
function refine(pose, obs, cx, cy, freeF, iters = 40) {
  const n = freeF ? 7 : 6;
  let r = residuals(pose, obs, cx, cy), e = sq(r), mu = 1e-3;
  for (let it = 0; it < iters; it++) {
    const J = [];
    for (let j = 0; j < n; j++) {
      const d = new Array(7).fill(0), h = j < 3 ? 1e-6 : j < 6 ? 1e-6 * Math.max(1, Math.abs(pose.t[2])) : 1e-6; d[j] = h;
      const rj = residuals(step(pose, d, freeF), obs, cx, cy); J.push(rj.map((v, k) => (v - r[k]) / h));
    }
    const JtJ = J.map(a => J.map(b => dot2(a, b))), Jtr = J.map(a => dot2(a, r));
    let improved = false;
    for (let tries = 0; tries < 10; tries++) {
      const A = JtJ.map((row, i) => row.map((v, j) => i === j ? v * (1 + mu) + 1e-12 : v)), d = solve(A, Jtr.map(v => -v));
      if (!d) { mu *= 10; continue; }
      const np = step(pose, [...d, 0], freeF), nr = residuals(np, obs, cx, cy), ne = sq(nr);
      if (ne < e) { const gain = (e - ne) / Math.max(e, 1e-12); pose = np; r = nr; e = ne; mu = Math.max(mu / 3, 1e-9); improved = true; if (gain < 1e-10) it = iters; break; }
      mu *= 10;
    }
    if (!improved) break;
  }
  return { pose, e };
}
const dot2 = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

// Fits the cube pose to labeled faces on one frame.
//   faces: [{ face: 'U'..'B', corners: 4 × [x, y] normalized (0..1), in the face's fixed order (facelets 0, 2, 8, 6) }]
//   W, H: image size in pixels. focal: fix the focal length (pixels) instead of fitting it. init: a previous pose.
// Returns { R, t, focal, rms, max, perFace: { face: max corner error px }, freeFocal } or null.
export function fitPose(faces, { W, H, focal = null, init = null } = {}) {
  if (!faces?.length || !W || !H) return null;
  const cx = W / 2, cy = H / 2, obs = faces.map(o => ({ face: o.face, px: o.corners.map(([x, y]) => [x * W, y * H]) }));
  const freeF = !focal && faces.length >= 2, D = Math.max(W, H);
  const guesses = focal ? [focal] : [0.5, 0.8, 1.2, 1.8, 3].map(k => k * D);
  let best = null;
  const tryPose = p => { if (!p) return; const r = refine(p, obs, cx, cy, freeF, 15); if (!best || r.e < best.e) best = r; };
  if (init) tryPose({ R: init.R, t: init.t, focal: focal || init.focal });
  for (const f of guesses) for (const o of obs) tryPose(poseFromFace(o.face, o.px, f, cx, cy));
  if (!best) return null;
  best = refine(best.pose, obs, cx, cy, freeF, 60);
  const r = residuals(best.pose, obs, cx, cy), err = [];
  for (let k = 0; k < r.length; k += 2) err.push(Math.hypot(r[k], r[k + 1]));
  const perFace = Object.fromEntries(obs.map((o, i) => [o.face, Math.max(...err.slice(i * 4, i * 4 + 4))]));
  if (!(best.pose.focal > 0.05 * D && best.pose.focal < 50 * D)) return null;
  return { ...best.pose, rms: Math.sqrt(err.reduce((s, v) => s + v * v, 0) / err.length), max: Math.max(...err), perFace, freeFocal: freeF, W, H };
}

// Outlines of the faces that point toward the camera, from a fitted pose: [{ face, corners (normalized, fixed order),
// facing (cosine between the face normal and the view direction, 0..1) }]. minFacing leaves out faces seen edge-on.
export function predictFaces(pose, { minFacing = 0.12 } = {}) {
  const out = [], cx = pose.W / 2, cy = pose.H / 2;
  for (const f of FACES) {
    const n = mv(pose.R, faceNormal(f)), c = mv(pose.R, scale(faceNormal(f), 0.5)), v = [c[0] + pose.t[0], c[1] + pose.t[1], c[2] + pose.t[2]];
    const facing = -dot(n, v) / norm(v);
    if (facing < minFacing) continue;
    const px = CORNERS3D[f].map(X => project(pose, X, cx, cy)); if (px.some(p => !p)) continue;
    out.push({ face: f, corners: px.map(([x, y]) => [x / pose.W, y / pose.H]), facing });
  }
  return out;
}

// How directly face f points at the camera with this pose (cosine; negative: facing away).
export function faceFacing(pose, f) {
  const n = mv(pose.R, faceNormal(f)), c = mv(pose.R, scale(faceNormal(f), 0.5)), v = [c[0] + pose.t[0], c[1] + pose.t[1], c[2] + pose.t[2]];
  return -dot(n, v) / norm(v);
}
// The 12 cube edges in the image: [{ a, b (normalized), hidden (both faces along it point away) }].
export function cubeEdges(pose) {
  const out = [], cx = pose.W / 2, cy = pose.H / 2, AX = ['RL', 'UD', 'FB'], facing = Object.fromEntries(FACES.split('').map(f => [f, faceFacing(pose, f) > 0]));
  for (let ax = 0; ax < 3; ax++) for (const s1 of [-0.5, 0.5]) for (const s2 of [-0.5, 0.5]) {
    const o = [0, 1, 2].filter(k => k !== ax), A = [0, 0, 0], B = [0, 0, 0];
    A[ax] = -0.5; B[ax] = 0.5; A[o[0]] = B[o[0]] = s1; A[o[1]] = B[o[1]] = s2;
    const pa = project(pose, A, cx, cy), pb = project(pose, B, cx, cy); if (!pa || !pb) continue;
    const f1 = AX[o[0]][s1 > 0 ? 0 : 1], f2 = AX[o[1]][s2 > 0 ? 0 : 1];
    out.push({ a: [pa[0] / pose.W, pa[1] / pose.H], b: [pb[0] / pose.W, pb[1] / pose.H], hidden: !facing[f1] && !facing[f2] });
  }
  return out;
}
// Focal length for a whole recording: the median of free fits on frames with 2 or more faces. frames: list of face lists
// (as for fitPose). Returns { focal, n } or null. Fits that do not fit well (rms over maxRms px) are left out.
export function estimateFocal(frames, { W, H, maxRms = 4, maxFrames = 60 } = {}) {
  const use = frames.filter(fs => fs.length >= 2);
  const pick = use.length <= maxFrames ? use : Array.from({ length: maxFrames }, (_, i) => use[Math.floor(i * use.length / maxFrames)]);
  const fs = [];
  for (const faces of pick) { const p = fitPose(faces, { W, H }); if (p && p.rms <= maxRms) fs.push(p.focal); }
  if (!fs.length) return null;
  fs.sort((a, b) => a - b);
  return { focal: fs[Math.floor(fs.length / 2)], n: fs.length };
}
// Horizontal field of view in degrees for a focal length in pixels.
export const fovDeg = (focal, W) => 2 * Math.atan(W / 2 / focal) * 180 / Math.PI;
