// Cube fit: finds the whole cube on one frame, without labels, by searching for the 3D pose whose projection best
// explains the image, then reads every visible cell where the pose puts it. Made for stickerless cubes, where touching
// cells of one color merge and the sticker-blob detector (js/detect.js) finds too few separate stickers to start from:
// the fit uses the whole cube at once.
//
// Evidence (from js/detect.js): each pixel's sticker color (or none), with the thin seams between cubies cut out, and
// an edge map (a seam, or a change of color). A pose scores well when the cells of its visible faces are each one
// sticker color and the lines between cells (and the faces' outlines) lie on edges.
// Search: the cube's position and size come from the largest dense region of sticker colors; orientations are sampled
// (the cube looks the same under its 24 rotations, so view directions in one octant and every in-plane roll cover all
// cases), each placed on the region and scored; the best few are refined by a local search over rotation, position
// and distance. Which face is which is not known from geometry alone: faces are returned with their cells' colors.
import { classify, seamMask, DEFAULT_SEAMS } from './detect.js';
import { REF_LAB, FACES, faceNormal, facePos } from './cube.js';
import { project, rodrigues } from './pose.js';

const KEYS = 'WYROGB';
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mv = (R, v) => [dot(R[0], v), dot(R[1], v), dot(R[2], v)];
const mm = (A, B) => A.map(r => [0, 1, 2].map(j => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));

// a face's frame in cube coordinates: center, and unit vectors along its rows (u) and columns (v) as facePos lays out
// facelets (row r, column c → index 3r + c), so that face point (a, b) in cell units (−1.5 … 1.5) is c + a·u/3 + b·v/3
const FRAME = Object.fromEntries(FACES.split('').map(f => {
  // facePos is in cubie units (cubie centers at −1, 0, 1; the cube's edge is 3 of them): one cell is 1/3 of the edge
  const p0 = facePos(f, 1, 1), c = p0.map(x => x * 0.5), u = facePos(f, 1, 2).map((x, k) => (x - p0[k]) / 3), v = facePos(f, 2, 1).map((x, k) => (x - p0[k]) / 3);
  return [f, { c, u, v }];
}));
const facePt = (f, a, b) => { const F = FRAME[f]; return [F.c[0] + a * F.u[0] + b * F.v[0], F.c[1] + a * F.u[1] + b * F.v[1], F.c[2] + a * F.u[2] + b * F.v[2]]; };
// face cell (row r, column c) center: a = c − 1, b = r − 1

function facing(pose, f) {
  const n = mv(pose.R, faceNormal(f)), c = mv(pose.R, faceNormal(f).map(x => x * 0.5)), v = [c[0] + pose.t[0], c[1] + pose.t[1], c[2] + pose.t[2]];
  return -dot(n, v) / Math.hypot(...v);
}

// Evidence maps for one frame.
export function evidence(rgba, w, h, { refs = REF_LAB, seams = DEFAULT_SEAMS } = {}) {
  const sm = seams ? seamMask(rgba, w, h, seams) : null, cls = classify(rgba, w, h, refs, sm);
  // edge: a seam, or a color change to the right or below (also to or from "no color"), dilated by one pixel
  const e0 = new Uint8Array(w * h), edge = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if ((sm && sm[p]) || (x < w - 1 && cls[p] !== cls[p + 1]) || (y < h - 1 && cls[p] !== cls[p + w])) e0[p] = 1;
  }
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const p = y * w + x; if (e0[p] || e0[p - 1] || e0[p + 1] || e0[p - w] || e0[p + w]) edge[p] = 1;
  }
  return { cls, edge, w, h };
}

// The largest dense region of saturated sticker colors (white left out: walls and paper are white): its center and
// area in pixels, from a coarse grid of 8×8 blocks.
export function cubeRegion(ev) {
  const { cls, w, h } = ev, B = 8, gw = Math.ceil(w / B), gh = Math.ceil(h / B), dense = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    let n = 0, tot = 0;
    for (let y = gy * B; y < Math.min(h, gy * B + B); y++) for (let x = gx * B; x < Math.min(w, gx * B + B); x++) { tot++; if (cls[y * w + x] > 0) n++; }
    if (n / tot > 0.35) dense[gy * gw + gx] = 1;
  }
  const seen = new Uint8Array(gw * gh); let best = null;
  for (let s = 0; s < gw * gh; s++) {
    if (!dense[s] || seen[s]) continue;
    const st = [s]; seen[s] = 1; let n = 0, sx = 0, sy = 0;
    while (st.length) {
      const p = st.pop(), x = p % gw, y = (p / gw) | 0; n++; sx += x; sy += y;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = x + dx, Y = y + dy, q = Y * gw + X; if (X >= 0 && Y >= 0 && X < gw && Y < gh && dense[q] && !seen[q]) { seen[q] = 1; st.push(q); } }
    }
    if (!best || n > best.n) best = { n, x: (sx / n + 0.5) * B, y: (sy / n + 0.5) * B };
  }
  return best && best.n >= 6 ? { x: best.x, y: best.y, area: best.n * B * B } : null;
}

// Score of a pose: per visible face, the share of its 9 cells that are one sticker color, and the share of points on
// its 4 inner lines (and, at half weight, its outline) that lie on an edge; weighted by how directly it faces the
// camera. Also returns the faces with their corners and cell colors when `read` is set.
const CELL_PTS = [[0, 0], [-0.28, -0.28], [0.28, -0.28], [-0.28, 0.28], [0.28, 0.28], [0, -0.3], [0, 0.3], [-0.3, 0], [0.3, 0]];
export let FACE_BASE = 1.7, LINE_MODE = 'loose';
export const setLineMode = v => { LINE_MODE = v; };
export const setFaceBase = v => { FACE_BASE = v; }; // for tuning
const LINE_T = Array.from({ length: 13 }, (_, k) => -1.35 + k * 0.225);
const CELL_PTS_LIGHT = [[0, 0], [-0.28, -0.28], [0.28, 0.28], [0.28, -0.28], [-0.28, 0.28]];
const LINE_T_LIGHT = [-1.2, -0.7, -0.2, 0.3, 0.8, 1.3];
export function scorePose(pose, ev, { read = false, minFacing = 0.2, light = false } = {}) {
  const CP = light ? CELL_PTS_LIGHT : CELL_PTS, LT = light ? LINE_T_LIGHT : LINE_T, NEED = light ? 4 : 7;
  const { cls, edge, w, h } = ev, cx = ev.cx ?? w / 2, cy = ev.cy ?? h / 2;
  const at = X => { const q = project(pose, X, cx, cy); if (!q) return -3; const x = Math.round(q[0]), y = Math.round(q[1]); return x < 0 || y < 0 || x >= w || y >= h ? -3 : y * w + x; };
  let score = 0; const faces = [];
  for (const f of FACES) {
    const fc = facing(pose, f); if (fc < minFacing) continue;
    let cells = 0; const colors = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      const n = [0, 0, 0, 0, 0, 0]; let bad = 0;
      for (const [da, db] of CP) { const p = at(facePt(f, c - 1 + da, r - 1 + db)); const k = p < 0 ? -1 : cls[p]; if (k >= 0) n[k]++; else bad++; }
      const k = n.indexOf(Math.max(...n)), one = n[k] >= NEED;
      if (one) cells++; colors.push(one ? KEYS[k] : null);
    }
    // a line between cells has an edge where it crosses: the colors 0.25 cell to either side differ, or a seam/edge
    // runs along it; on the outline, also where the outside is not the same color as the cell inside (else the cell
    // goes on past the outline: the cube is larger, or shifted)
    let inner = 0, ni = 0, outer = 0, no = 0;
    const cl = p => p < 0 ? -3 : cls[p];
    for (const l of [-0.5, 0.5]) for (const t of LT) for (const vert of [true, false]) {
      const P = (a, b) => at(vert ? facePt(f, a, b) : facePt(f, b, a));
      const m = P(l, t), a = cl(P(l - 0.25, t)), b = cl(P(l + 0.25, t)); ni++;
      if (LINE_MODE === 'loose') { if ((m >= 0 && edge[m]) || (a >= 0 && b >= 0 && a !== b)) inner++; }
      else if (m >= 0 && edge[m]) inner++; // an edge right on the line: rewards lines placed exactly
    }
    for (const l of [-1.5, 1.5]) for (const t of LT) for (const vert of [true, false]) {
      const P = (a, b) => at(vert ? facePt(f, a, b) : facePt(f, b, a)), sg = Math.sign(l);
      const m = P(l, t), a = cl(P(l - 0.25 * sg, t)), b = cl(P(l + 0.25 * sg, t)); no++;
      if (LINE_MODE === 'loose' ? a !== b : (m >= 0 && edge[m] && a !== b) || (m < 0 && a >= 0)) outer++;
    }
    const s = cells / 9 + inner / ni + outer / no;
    // only what a face explains beyond what any grid laid on a colorful picture gets (~1.2–1.7) counts: one face that
    // fits well beats three that fit a little (the true pose often has one clear face and others under fingers)
    score += Math.min(1, fc * 1.6) * Math.max(0, s - FACE_BASE);
    if (read) {
      const corners = [[-1.5, -1.5], [1.5, -1.5], [1.5, 1.5], [-1.5, 1.5]].map(([a, b]) => project(pose, facePt(f, a, b), cx, cy));
      faces.push({ face: f, facing: fc, corners, cells: colors, stickers: cells, score: s, edge: inner / ni, outer: outer / no });
    }
  }
  return { score, faces };
}

// Orientations: view directions in one octant (the cube's rotations map every direction there) × in-plane rolls.
function orientations(nDir = 7, nRoll = 36) {
  const out = [];
  for (let i = 0; i <= nDir; i++) for (let j = 0; j <= nDir - i; j++) {
    const d = [i / nDir, j / nDir, (nDir - i - j) / nDir], n = Math.hypot(...d); if (n < 1e-9) continue;
    const z = d.map(x => -x / n); // camera looks along −d (from outside, toward the cube)
    // rotation taking cube direction −z (toward camera… ) : build R with third row = −d so that cube point d maps to −Z (toward camera)
    const up = Math.abs(z[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let x = [up[1] * z[2] - up[2] * z[1], up[2] * z[0] - up[0] * z[2], up[0] * z[1] - up[1] * z[0]]; const xn = Math.hypot(...x); x = x.map(v => v / xn);
    const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
    const R0 = [x, y, z]; // rows: camera axes in cube coordinates; R0·d = (0, 0, −1)·|d|… camera z axis points from camera into the scene
    for (let k = 0; k < nRoll; k++) { const a = 2 * Math.PI * k / nRoll, c = Math.cos(a), s = Math.sin(a); out.push(mm([[c, -s, 0], [s, c, 0], [0, 0, 1]], R0)); }
  }
  return out;
}
const ORIENTS = orientations();

// projected area of the cube's silhouette (convex hull of its 8 corners) for a pose
const CORNERS = Array.from({ length: 8 }, (_, i) => [(i & 4 ? 0.5 : -0.5), (i & 2 ? 0.5 : -0.5), (i & 1 ? 0.5 : -0.5)]);
function hullArea(pts) {
  const P = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]), cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const p of P) { while (lo.length >= 2 && cr(lo.at(-2), lo.at(-1), p) <= 0) lo.pop(); lo.push(p); }
  for (const p of P.slice().reverse()) { while (up.length >= 2 && cr(up.at(-2), up.at(-1), p) <= 0) up.pop(); up.push(p); }
  const H = lo.slice(0, -1).concat(up.slice(0, -1)); let a = 0; for (let i = 0; i < H.length; i++) { const p = H[i], q = H[(i + 1) % H.length]; a += p[0] * q[1] - q[0] * p[1]; }
  return Math.abs(a) / 2;
}
// place rotation R so that the cube's center projects to (x, y) and its silhouette covers `area` px
function place(R, x, y, area, focal, cx, cy) {
  let z = 4; const t = () => [(x - cx) / focal * z, (y - cy) / focal * z, z];
  for (let it = 0; it < 3; it++) { const pose = { R, t: t(), focal }; const a = hullArea(CORNERS.map(X => project(pose, X, cx, cy))); z *= Math.sqrt(a / area); }
  return { R, t: t(), focal };
}

// Local search around a pose: pattern search over the 6 pose parameters (3 small rotations about the camera axes,
// position across the image, distance), halving the steps when no step improves.
function refine(pose, ev, { rounds = 5 } = {}) {
  let best = pose, bs = scorePose(pose, ev).score, ang = 0.08, mov = 0.04;
  const moves = () => [0, 1, 2].flatMap(k => [1, -1].map(sg => ({ w: [0, 1, 2].map(j => j === k ? sg * ang : 0) })))
    .concat([0, 1, 2].flatMap(k => [1, -1].map(sg => ({ dt: k, d: sg }))));
  for (let r = 0; r < rounds; r++) {
    let improved = true, guard = 0;
    while (improved && guard++ < 12) {
      improved = false;
      for (const m of moves()) {
        const z = best.t[2], cand = m.w ? { ...best, R: mm(rodrigues(m.w), best.R) }
          : { ...best, t: best.t.map((v, j) => j !== m.dt ? v : j < 2 ? v + m.d * mov * z / 4 : v * (1 + m.d * mov)) };
        const sc = scorePose(cand, ev).score;
        if (sc > bs + 1e-6) { best = cand; bs = sc; improved = true; }
      }
    }
    ang /= 2; mov /= 2;
  }
  return { pose: best, score: bs };
}

// How well a face's read cells (9 colors or null, row-major) agree with some face of a cube state (54 colors) in one of
// its 4 rotations: matches minus twice the mismatches, for the best face and rotation.
const ROT = [6, 3, 0, 7, 4, 1, 8, 5, 2];
export let STATE_WEIGHT = 0.08;
export const setStateWeight = v => { STATE_WEIGHT = v; };
function minMismatch(cells, state) {
  let best = 9;
  for (let k = 0; k < 6; k++) {
    let c = [...state.slice(k * 9, k * 9 + 9)];
    for (let r = 0; r < 4; r++) { let m = 0; for (let i = 0; i < 9; i++) if (cells[i] && cells[i] !== c[i]) m++; best = Math.min(best, m); c = ROT.map(i => c[i]); }
  }
  return best;
}
export function stateAgreement(cells, state) {
  let best = -Infinity;
  for (let k = 0; k < 6; k++) {
    let c = [...state.slice(k * 9, k * 9 + 9)];
    for (let r = 0; r < 4; r++) {
      let s = 0; for (let i = 0; i < 9; i++) if (cells[i] && c[i] !== '?') s += cells[i] === c[i] ? 1 : -2;
      if (s > best) best = s; c = ROT.map(i => c[i]);
    }
  }
  return best;
}

// Fits the cube on one frame. Returns { pose, score, faces: [{ corners (px, clockwise from the face's first corner),
// cells (9 colors or null), stickers (cells read), facing, face (in the pose's arbitrary labeling) }] } or null.
export function fitCube(rgba, w, h, { focal = 0.8 * Math.max(w, h), refs = REF_LAB, seams = DEFAULT_SEAMS, minScore = 0.35, keep = 6, state = null, center = null } = {}) {
  // center: the camera's optical center in pixels (default the image's middle; differs when the image is a crop)
  const ev = evidence(rgba, w, h, { refs, seams }), reg = cubeRegion(ev);
  [ev.cx, ev.cy] = center || [w / 2, h / 2];
  if (!reg) return null;
  // the cube is about as large as the colored region (hands cover some of it; another face may read white)
  // the visible colors often cover only part of the cube (one face, or fingers over the rest): also start off center
  const hyps = [], L = Math.sqrt(reg.area);
  const offs = [[0, 0], [0.25, 0], [-0.25, 0], [0, 0.25], [0, -0.25]];
  for (const s of [0.9, 1.3, 1.8]) for (const [ox, oy] of offs) for (const R of ORIENTS) {
    const pose = place(R, reg.x + ox * L, reg.y + oy * L, reg.area * s, focal, ev.cx, ev.cy);
    hyps.push({ pose, score: scorePose(pose, ev, { light: true }).score });
  }
  hyps.sort((a, b) => b.score - a.score);
  // with a known cube state, more candidates are refined and the colors decide among poses that fit about as well
  // (a grid shifted by one cell across the cube's edge fits the geometry nearly as well, but not the colors)
  const refined = hyps.slice(0, state ? keep * 2 : keep).map(hy => refine(hy.pose, ev));
  for (const r of refined) {
    r.read = scorePose(r.pose, ev, { read: true, minFacing: 0.25 }).faces;
    r.agree = state ? r.read.reduce((a, f) => a + Math.max(0, stateAgreement(f.cells, state)), 0) : 0;
    r.total = r.score + STATE_WEIGHT * r.agree;
  }
  refined.sort((a, b) => b.total - a.total);
  const best = refined[0];
  if (!best || best.score < minScore) return null;
  return { pose: best.pose, score: best.score, agree: best.agree, region: reg, faces: best.read };
}

// Faces in the form of detectFaces (js/detect.js): corners clockwise on screen, cells row-major from the first corner.
export function cubeFaces(rgba, w, h, opts = {}) {
  const fit = fitCube(rgba, w, h, opts); if (!fit) return [];
  const out = [];
  for (const f of fit.faces) {
    if (f.score < FACE_BASE + (opts.minExcess ?? 0.35) || f.stickers < (opts.minCells ?? 6)) continue;
    if (opts.state && stateAgreement(f.cells, opts.state) < (opts.minAgree ?? 3)) continue;
    let corners = f.corners, cells = f.cells;
    // the face frame may be mirrored on screen (depends on the face): make corners clockwise (y down)
    const [a, b, , d] = corners, cr = (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]);
    if (cr < 0) { corners = [corners[0], corners[3], corners[2], corners[1]]; cells = [0, 3, 6, 1, 4, 7, 2, 5, 8].map(i => f.cells[i]); }
    out.push({ corners, cells, stickers: f.stickers, fit: f.score / 2.5, cube: true });
  }
  return out;
}

// Both detectors: the sticker-blob detector's faces, plus, when the cube state on this frame is known, the cube fit's
// faces where the blob detector found none (on the real stickerless benchmark the blob detector finds a right face on
// about a quarter of the frames; the cube fit with the known state on about 45%, and without a state is too often
// wrong to use). Each face says where it came from (src 'blobs' or 'cube').
export function detectAll(rgba, w, h, { state = null, refs, detect, focal, center, seams } = {}) {
  let out = detect(rgba, w, h, refs ? { refs } : {}).map(f => ({ ...f, src: 'blobs' }));
  if (!state || /\?/.test(state)) return out;
  // with the state known, a color-grid face that matches no face of the state (2 or more cells off in every rotation)
  // is flagged: usually a misread, but the state may be out of date (moves not labeled yet), so it is kept, never
  // proposed as sure, and a cube-fit face in the same place replaces it
  for (const f of out) if (minMismatch(f.cells, state) >= 2) f.offState = true;
  const ctr = q => [q.reduce((s, p) => s + p[0], 0) / 4, q.reduce((s, p) => s + p[1], 0) / 4];
  const size = q => Math.sqrt(Math.abs((q[2][0] - q[0][0]) * (q[3][1] - q[1][1]) - (q[3][0] - q[1][0]) * (q[2][1] - q[0][1])) / 2);
  for (const f of cubeFaces(rgba, w, h, { state, ...(refs ? { refs } : {}), ...(focal ? { focal } : {}), ...(center ? { center } : {}), ...(seams ? { seams } : {}) })) {
    const c = ctr(f.corners), s = size(f.corners);
    const near = o => { const d = ctr(o.corners); return Math.hypot(c[0] - d[0], c[1] - d[1]) < 0.5 * s; };
    if (out.some(o => near(o) && !o.offState)) continue;
    out = out.filter(o => !near(o));
    out.push({ ...f, src: 'cube' });
  }
  return out;
}

// ---- Tracking the cube over frames ----
// Once a fit is locked to the cube state (which of the cube's 24 rotations makes its faces show the state's colors),
// each next frame starts from the pose predicted by the last two frames and only refines it locally, so a frame where
// the grid is hard to read (fingers, highlights) keeps a good pose instead of searching from scratch. The tracker knows
// which face is which, and accepts a face when the cells read where the pose puts them agree with that face of the
// state. Frames during a move are skipped (the turning layer breaks the rigid fit); the pose is kept.
const det3 = M => M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
const tr3 = M => [0, 1, 2].map(i => [0, 1, 2].map(j => M[j][i]));
const SYM = (() => {
  const out = [];
  for (const p of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) for (let s = 0; s < 8; s++) {
    const M = [0, 1, 2].map(i => [0, 1, 2].map(j => j === p[i] ? ((s >> i) & 1 ? -1 : 1) : 0));
    if (det3(M) > 0) out.push(M);
  }
  return out;
})();
// cells read at a pose compared with the state's own face (no rotation search: the pose says which face and how turned)
function lockedFaces(pose, ev, state, minFacing = 0.25) {
  const faces = scorePose(pose, ev, { read: true, minFacing }).faces;
  let agree = 0;
  for (const f of faces) {
    const k = FACES.indexOf(f.face), want = state.slice(k * 9, k * 9 + 9);
    f.match = 0; f.miss = 0;
    f.cells.forEach((c, i) => { if (c && want[i] !== '?') { if (c === want[i]) f.match++; else f.miss++; } });
    agree += f.match - 2 * f.miss;
  }
  return { faces, agree };
}
// the cube rotation that best matches the state, for a pose fitted without knowing which face is which
export function lockPose(pose, ev, state) {
  let best = null;
  for (const G of SYM) {
    const p = { ...pose, R: mm(pose.R, G) }, r = lockedFaces(p, ev, state);
    if (!best || r.agree > best.agree) best = { pose: p, ...r };
  }
  return best;
}
export let TRACK = { minScore: 0.3, minAgree: 0, lostAfter: 1, retryEvery: 1, lockAgree: 5, rounds: 3, refineTop: 5, turns: [0.15, 0.3, 0.5] };
// R and R turned by each of TRACK.turns (radians) either way about each camera axis
const turnsOf = R => [R, ...[0, 1, 2].flatMap(k => TRACK.turns.flatMap(a => [a, -a].map(sg => mm(rodrigues([0, 1, 2].map(j => j === k ? sg : 0)), R))))];
export const setTrack = o => { TRACK = { ...TRACK, ...o }; };
// faces in detectFaces form from a locked pose: accepted where the read cells agree with that face of the state
function trackedFaces(faces) {
  const out = [];
  for (const f of faces) {
    if (f.facing < 0.3 || !((f.match >= 4 && f.miss === 0) || (f.match >= 6 && f.miss <= 1))) continue;
    let corners = f.corners, cells = f.cells;
    const [a, b, , d] = corners, cr = (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]);
    if (cr < 0) { corners = [corners[0], corners[3], corners[2], corners[1]]; cells = [0, 3, 6, 1, 4, 7, 2, 5, 8].map(i => f.cells[i]); }
    out.push({ corners, cells, stickers: f.match, face: f.face, fit: f.score / 2.5, cube: true, src: 'track' });
  }
  return out;
}
// A tracker for one video: call step() on frames in order (any spacing; a large gap only makes the prediction worse).
export function cubeTracker({ focal, center, refs, seams } = {}) {
  let pose = null, prev = null, weak = 0, sinceTry = Infinity;
  const predict = () => {
    if (!prev) return pose;
    const dR = mm(pose.R, tr3(prev.R));
    return { ...pose, R: mm(dR, pose.R), t: pose.t.map((v, k) => v + (v - prev.t[k])) };
  };
  return {
    get pose() { return pose; },
    reset() { pose = prev = null; weak = 0; sinceTry = Infinity; },
    step(rgba, w, h, { state, moving = false } = {}) {
      if (!state || /\?/.test(state)) return { status: 'no-state', faces: [] };
      if (moving) { prev = null; return { status: 'move', faces: [] }; }
      const ev = evidence(rgba, w, h, { refs: refs || REF_LAB, seams: seams || DEFAULT_SEAMS });
      [ev.cx, ev.cy] = center || [w / 2, h / 2];
      sinceTry++;
      if (pose) {
        // hands turn the cube fast (at 24–30 fps it can move a sixth of the frame and turn 20° between frames): start
        // from the predicted and the last pose, each also moved onto the colored region, and turned a little about
        // each axis; score them roughly, refine the best few
        const reg = cubeRegion(ev), starts = [];
        for (const p of prev ? [predict(), pose] : [pose]) {
          const z = p.t[2], ctr = project(p, [0, 0, 0], ev.cx, ev.cy);
          const moved = reg && ctr ? { ...p, t: [p.t[0] + (reg.x - ctr[0]) / p.focal * z, p.t[1] + (reg.y - ctr[1]) / p.focal * z, z] } : null;
          for (const R of turnsOf(p.R)) { starts.push({ ...p, R }); if (moved) starts.push({ ...moved, R }); }
        }
        const ranked = starts.map(p => ({ p, s: scorePose(p, ev, { light: true }).score })).sort((a, b) => b.s - a.s);
        let best = null;
        for (const { p } of ranked.slice(0, TRACK.refineTop)) {
          const r = refine(p, ev, { rounds: TRACK.rounds }), l = lockedFaces(r.pose, ev, state);
          const total = r.score + STATE_WEIGHT * l.agree;
          if (!best || total > best.total) best = { ...r, ...l, total };
        }
        if (best.score >= TRACK.minScore && best.agree >= TRACK.minAgree) {
          prev = pose; pose = best.pose; weak = 0;
          return { status: 'tracked', score: best.score, agree: best.agree, faces: trackedFaces(best.faces) };
        }
        weak++; prev = null;
        if (weak < TRACK.lostAfter || sinceTry < TRACK.retryEvery) return { status: 'weak', score: best.score, agree: best.agree, faces: trackedFaces(best.faces) };
      } else if (sinceTry < TRACK.retryEvery) return { status: 'lost', faces: [] };
      // (re)acquire: a full fit with the state, locked to it
      sinceTry = 0;
      const fit = fitCube(rgba, w, h, { state, ...(focal ? { focal } : {}), ...(center ? { center } : {}), ...(refs ? { refs } : {}), ...(seams ? { seams } : {}) });
      const l = fit && lockPose(fit.pose, ev, state);
      if (!l || l.agree < TRACK.lockAgree) { if (!pose) return { status: 'lost', faces: [] }; return { status: 'weak', faces: [] }; }
      pose = l.pose; prev = null; weak = 0;
      return { status: 'acquired', score: fit.score, agree: l.agree, faces: trackedFaces(l.faces) };
    },
  };
}
