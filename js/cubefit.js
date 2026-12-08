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
import { classify, seamMask, DEFAULT_SEAMS, labImage, labAt } from './detect.js';
import { REF_LAB, FACES, faceNormal, facePos, dE } from './cube.js';
import { project, rodrigues, fitPoints } from './pose.js';
import { findGrid, GRID, GRID16, homography as gridH, hApply, UNIT } from './grid.js';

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
export const facePt = (f, a, b) => { const F = FRAME[f]; return [F.c[0] + a * F.u[0] + b * F.v[0], F.c[1] + a * F.u[1] + b * F.v[1], F.c[2] + a * F.u[2] + b * F.v[2]]; };
// face cell (row r, column c) center: a = c − 1, b = r − 1

export function facing(pose, f) {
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

// ---- Alignment with the cube state known ----
// The fit's score counts sample points (a cell is one color, a line lies on an edge), so it is flat over about ±0.2
// sticker around the true pose and cannot tell the true pose from one shifted by a cell. With the cube state known,
// every cell's color is known, and a pose is scored by how likely the image is under it: the likelihood of each cell's
// expected color over a grid of points on its tile, minus that color in the gaps between tiles and on the rim at the
// cube's edge, plus, beyond the outline where no other visible face continues, points that should not have the color
// of the cell next to them. The likelihood comes from per-pixel color maps (bilinear, so the score changes with
// fractions of a pixel). The colors are learned on the video itself (each color's mean over the cell centers where
// accepted poses put it), so the light, the camera and the cube's plastic do not matter much.
export let ALIGN = { anyW: 0, lw: 0.4, floor: -0.1, minFacing: 0.3, rampW: 0.4, base: 0.35, sigma: 14, other: 30, grid: 5, extent: 0.85, band: [0.2, 0.4], outW: 0.5, borderW: 0.3, border: [0.47, 0.5], learn: 0.3, levels: 5, ang: 0.04, px: 4, iters: 6, keep: 4, shifts: true };
export const setAlign = o => { ALIGN = { ...ALIGN, ...o }; };
// raised whenever the tracker's results change: a preview saved by an older tracker is marked as such (Run again)
export const TRACKER_VERSION = 7;
const NEIGH = Object.fromEntries(FACES.split('').map(f => {
  const F = FRAME[f], dirOf = v => { const n = Math.hypot(...v); return FACES.split('').find(g => dot(faceNormal(g), v) / n > 0.9); };
  return [f, { ap: dirOf(F.u), an: dirOf(F.u.map(x => -x)), bp: dirOf(F.v), bn: dirOf(F.v.map(x => -x)) }];
}));
const REFS0 = [...KEYS].map(k => REF_LAB[k]);
// the box around the cube at these poses (the corners' bounding box, grown by `grow` of its size), clipped to the image
export function cubeBox(poses, w, h, cx, cy, grow = 0.25) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of poses) for (const X of CORNERS) { const q = project(p, X, cx, cy); if (!q) continue; x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); }
  if (!(x1 > x0)) return null;
  const m = grow * Math.max(x1 - x0, y1 - y0);
  const b = [Math.max(0, Math.floor(x0 - m)), Math.max(0, Math.floor(y0 - m)), Math.min(w, Math.ceil(x1 + m)), Math.min(h, Math.ceil(y1 + m))];
  return b[2] - b[0] >= 8 && b[3] - b[1] >= 8 ? b : null;
}
// per-pixel likelihood of each color in the box: exp(−ΔE²/2σ²) normalized over the 6 colors and "something else"
export function colorMaps(rgba, w, box, R) {
  const [x0, y0, x1, y1] = box, bw = x1 - x0, bh = y1 - y0, n = bw * bh, lab = labImage(rgba, w, x0, y0, x1, y1);
  const maps = new Float32Array(6 * n), s2 = 2 * ALIGN.sigma * ALIGN.sigma, eps = Math.exp(-ALIGN.other * ALIGN.other / s2), P = new Float64Array(6);
  const pl = PLATE.cur && PLATE.w && PLATE.cur.w === w ? PLATE.cur : null, sp2 = 2 * PLATE.sigma * PLATE.sigma;
  for (let p = 0, o = 0; p < n; p++, o += 3) {
    let tot = eps;
    for (let k = 0; k < 6; k++) { const a = ALIGN.lw * (lab[o] - R[k][0]), b = lab[o + 1] - R[k][1], c = lab[o + 2] - R[k][2]; P[k] = Math.exp(-(a * a + b * b + c * c) / s2); tot += P[k]; }
    if (pl) { // what is usually at this pixel when the cube is not (background, hands): a color close to it is likely that
      const q = 3 * ((y0 + Math.floor(p / bw)) * w + x0 + p % bw);
      if (pl.lab[q] >= 0) { const a = ALIGN.lw * (lab[o] - pl.lab[q]), b = lab[o + 1] - pl.lab[q + 1], c = lab[o + 2] - pl.lab[q + 2]; tot += PLATE.w * Math.exp(-(a * a + b * b + c * c) / sp2); }
    }
    for (let k = 0; k < 6; k++) maps[k * n + p] = P[k] / tot;
  }
  return { maps, x0, y0, bw, bh, n };
}
// The background picture (plate): on frames where the cube was tracked, every pixel outside the cube's box (grown by
// PLATE.grow) is a sample of what is there when the cube is not; per pixel, the median of its samples (Lab; L < 0 where
// a pixel had fewer than PLATE.min samples: no picture there). With a static camera that is the table, the wall and
// where the hands usually are. samples: [{ rgba, pose }] at w×h. A tracker given it (cubeTracker({ plate })) counts
// colors close to it as background.
export let PLATE = { w: 1, sigma: 10, grow: 0.15, min: 3, cur: null, every: 8, max: 60 };
export const setPlate = o => { PLATE = { ...PLATE, ...o }; };
export function buildPlate(samples, w, h, center) {
  const [cx, cy] = center || [w / 2, h / 2], N = w * h, use = [];
  for (const { rgba, pose } of samples) { const b = pose && cubeBox([pose], w, h, cx, cy, PLATE.grow); if (b) use.push({ rgba, b }); }
  const out = new Uint8ClampedArray(N * 4), ok = new Uint8Array(N), vals = [[], [], []];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    vals[0].length = vals[1].length = vals[2].length = 0;
    const i = y * w + x;
    for (const { rgba, b } of use) { if (x >= b[0] && x < b[2] && y >= b[1] && y < b[3]) continue; vals[0].push(rgba[4 * i]); vals[1].push(rgba[4 * i + 1]); vals[2].push(rgba[4 * i + 2]); }
    if (vals[0].length < PLATE.min) continue;
    ok[i] = 1; for (let c = 0; c < 3; c++) { const v = vals[c].sort((p, q) => p - q); out[4 * i + c] = v[v.length >> 1]; }
    out[4 * i + 3] = 255;
  }
  const lab = labImage(out, w, 0, 0, w, h);
  for (let i = 0; i < N; i++) if (!ok[i]) lab[3 * i] = -1;
  return { lab, w, h, frames: use.length, covered: ok.reduce((n, v) => n + v, 0) / N };
}
function mapAt(M, k, x, y) {
  if (k === 6) { let a = 0; for (let j = 0; j < 6; j++) a += mapAt(M, j, x, y); return Math.min(1, a); } // any color
  const fx = x - M.x0, fy = y - M.y0, ix = Math.floor(fx), iy = Math.floor(fy);
  if (ix < 0 || iy < 0 || ix >= M.bw - 1 || iy >= M.bh - 1) return 0;
  const u = fx - ix, v = fy - iy, o = k * M.n + iy * M.bw + ix, m = M.maps;
  return (m[o] * (1 - u) + m[o + 1] * u) * (1 - v) + (m[o + M.bw] * (1 - u) + m[o + M.bw + 1] * u) * v;
}
// the colors as they look at this pose: each color's mean Lab over the cell centers where the pose expects it (samples
// further than 40 from the current estimate left out: fingers, highlights); colors not seen keep their estimate
export function measureColors(rgba, w, h, pose, state, cx, cy, R) {
  const acc = R.map(() => [0, 0, 0, 0]);
  for (const f of FACES) {
    if (facing(pose, f) < 0.35) continue;
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      const k = KEYS.indexOf(state[FACES.indexOf(f) * 9 + 3 * r + c]); if (k < 0) continue;
      for (const [da, db] of [[0, 0], [-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]]) {
        const q = project(pose, facePt(f, c - 1 + da, r - 1 + db), cx, cy); if (!q) continue;
        const x = Math.round(q[0]), y = Math.round(q[1]); if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const L = labAt(rgba, w, x, y); if (dE(L, R[k]) > 40) continue;
        acc[k][0] += L[0]; acc[k][1] += L[1]; acc[k][2] += L[2]; acc[k][3]++;
      }
    }
  }
  return R.map((r, k) => acc[k][3] >= 3 ? [acc[k][0] / acc[k][3], acc[k][1] / acc[k][3], acc[k][2] / acc[k][3]] : r);
}
const ramp = fc => Math.max(0, Math.min(1, (fc - ALIGN.minFacing) / ALIGN.rampW));
const GRID3 = [-0.25, 0, 0.25];
// score of a pose (see above); norm: per visible cell (about −0.5 … 1; ~0.6 and more when the pose is right);
// with `read`, also each face's mean cell likelihood and which of its cells show their color
export function alignScore(pose, M, state, cx, cy, { light = false, read = false } = {}) {
  const G = light ? 3 : ALIGN.grid, vis = {}, faces = []; let s = 0, wsum = 0;
  for (const f of FACES) vis[f] = ramp(facing(pose, f));
  for (const f of FACES) {
    const wf = vis[f]; if (!wf) continue;
    const base = FACES.indexOf(f) * 9, nb = NEIGH[f], cellP = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      const ch = state[base + 3 * r + c], k = ch === '?' && ALIGN.anyW ? 6 : KEYS.indexOf(ch); if (k < 0) { cellP.push(null); continue; }
      const wc = k === 6 ? wf * ALIGN.anyW : wf;
      let cs = 0;
      for (let i = 0; i < G; i++) for (let j = 0; j < G; j++) {
        const q = project(pose, facePt(f, c - 1 + ((i + 0.5) / G - 0.5) * ALIGN.extent, r - 1 + ((j + 0.5) / G - 0.5) * ALIGN.extent), cx, cy); if (q) cs += mapAt(M, k, q[0], q[1]);
      }
      cs /= G * G; cellP.push(cs); s += wc * Math.max(ALIGN.floor, cs - ALIGN.base); wsum += wc;
      if (ALIGN.borderW) { // gaps between tiles, rim at the cube's edge
        let bs = 0, nn = 0;
        for (const d of light ? [0.5] : ALIGN.border) for (const t of GRID3) for (const [a, b] of [[d, t], [-d, t], [t, d], [t, -d]]) {
          const q = project(pose, facePt(f, c - 1 + a, r - 1 + b), cx, cy); if (q) { bs += mapAt(M, k, q[0], q[1]); nn++; }
        }
        if (nn) s -= ALIGN.borderW * wc * bs / nn;
      }
      if (light || !ALIGN.outW) continue;
      const out = []; // outline band: beyond the face's edge next to this cell, where no visible face continues
      if (c === 2) out.push([nb.ap, (d, t) => [1.5 + d, r - 1 + t]]); if (c === 0) out.push([nb.an, (d, t) => [-1.5 - d, r - 1 + t]]);
      if (r === 2) out.push([nb.bp, (d, t) => [c - 1 + t, 1.5 + d]]); if (r === 0) out.push([nb.bn, (d, t) => [c - 1 + t, -1.5 - d]]);
      for (const [g, at] of out) {
        const wo = wc * (1 - vis[g]); if (wo <= 0) continue;
        let bs = 0, nn = 0;
        for (const d of ALIGN.band) for (const t of GRID3) { const [a, b] = at(d, t), q = project(pose, facePt(f, a, b), cx, cy); if (q) { bs += mapAt(M, k, q[0], q[1]); nn++; } }
        if (nn) s -= ALIGN.outW * wo * bs / nn;
      }
    }
    if (read) faces.push({ face: f, facing: facing(pose, f), cellP, mean: cellP.reduce((a, v) => a + (v ?? 0), 0) / 9 });
  }
  // match: the visible cells' mean likelihood of their colors (0 … 1), weighted by how directly each face is seen
  let mw = 0, ms = 0; for (const f of faces) { const w2 = vis[f.face]; mw += w2; ms += w2 * f.mean; }
  return { score: s, norm: wsum ? s / wsum : 0, match: mw ? ms / mw : 0, faces };
}
// the cube moved by one cell along each of its axes, either way (a grid fitted one cell off fits the geometry nearly
// as well; the colors decide)
const shiftsOf = p => [p, ...[0, 1, 2].flatMap(i => [1, -1].map(sg => ({ ...p, t: p.t.map((v, k) => v + sg * p.R[k][i] / 3) })))];
// pattern search on alignScore from a pose: 3 small rotations about the camera axes, position across the image (px)
// and distance, halving the steps over ALIGN.levels levels
export function alignPose(pose, M, state, cx, cy, { levels = ALIGN.levels, ang = ALIGN.ang, px = ALIGN.px } = {}) {
  let best = pose, bs = alignScore(pose, M, state, cx, cy).score;
  for (let lv = 0; lv < levels; lv++) {
    for (let it = 0, improved = true; improved && it < ALIGN.iters; it++) {
      improved = false;
      for (let k = 0; k < 6; k++) for (const sg of [1, -1]) {
        const z = best.t[2];
        const cand = k < 3 ? { ...best, R: mm(rodrigues([0, 1, 2].map(j => j === k ? sg * ang : 0)), best.R) }
          : { ...best, t: best.t.map((v, j) => j !== k - 3 ? v : j < 2 ? v + sg * px * z / best.focal : v * (1 + sg * px / best.focal * 4)) };
        const sc = alignScore(cand, M, state, cx, cy).score;
        if (sc > bs + 1e-7) { best = cand; bs = sc; improved = true; }
      }
    }
    ang /= 2; px /= 2;
  }
  return { pose: best, score: bs };
}
// the best pose near some starting poses: all scored roughly, the best few also shifted by a cell, the best of those
// aligned; returns { pose, score, norm, faces } (alignScore with read)
export function searchPose(starts, M, state, cx, cy) {
  const rank = ps => ps.map(p => ({ p, s: alignScore(p, M, state, cx, cy, { light: true }).score })).sort((a, b) => b.s - a.s);
  let top = rank(starts).slice(0, ALIGN.keep).map(x => x.p);
  if (ALIGN.shifts) top = rank(top.flatMap(shiftsOf)).slice(0, ALIGN.keep).map(x => x.p);
  let best = null;
  for (const p of top) { const r = alignPose(p, M, state, cx, cy); if (!best || r.score > best.score) best = r; }
  return { ...best, ...alignScore(best.pose, M, state, cx, cy, { read: true }) };
}
// ---- One face's outline refined on its own ----
// The rigid cube pose places all faces at once; a layer left a little turned between moves, the lens or a small error
// in the focal length then leave a face's outline a few pixels off. Each face given by the tracker is refined in the
// image: its 4 corners move freely (a homography of the face's 3×3 grid), scored like alignScore on that face alone
// (its cells' expected colors on the tiles, not in the gaps and on the rim, not beyond the outline). Corners move at
// most `maxMove` cells from where the pose put them.
export let REFINE = { grid: true, on: true, maxMove: 0.35, levels: 4, step: 3, iters: 6, outW: 0.5 };
export const setRefine = o => { REFINE = { ...REFINE, ...o }; };
function homog4(q) { // unit square corners (0,0) (1,0) (1,1) (0,1) → quad q
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q, dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2, sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
  const den = dx1 * dy2 - dx2 * dy1, g = (sx * dy2 - dx2 * sy) / den, h = (dx1 * sy - sx * dy1) / den;
  const a = x1 - x0 + g * x1, b = x3 - x0 + h * x3, d = y1 - y0 + g * y1, e = y3 - y0 + h * y3;
  return (u, v) => { const w = g * u + h * v + 1; return [(a * u + b * v + x0) / w, (d * u + e * v + y0) / w]; };
}
// score of a face outline q (corners in the order of cells: q[0] at cell 0's outer corner, q[1] at cell 2's, q[2] at
// cell 8's, q[3] at cell 6's); colors: the 9 color indexes (−1 unknown)
function quadScore(q, M, colors) {
  const Hq = homog4(q), G = ALIGN.grid, E = ALIGN.extent; let s = 0;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const k = colors[3 * r + c]; if (k < 0) continue;
    let cs = 0;
    for (let i = 0; i < G; i++) for (let j = 0; j < G; j++) { const p = Hq((c + 0.5 + ((i + 0.5) / G - 0.5) * E) / 3, (r + 0.5 + ((j + 0.5) / G - 0.5) * E) / 3); cs += mapAt(M, k, p[0], p[1]); }
    s += Math.max(ALIGN.floor, cs / (G * G) - ALIGN.base);
    if (ALIGN.borderW) {
      let bs = 0, nn = 0;
      for (const d of ALIGN.border) for (const t of GRID3) for (const [a, b] of [[d, t], [-d, t], [t, d], [t, -d]]) { const p = Hq((c + 0.5 + a) / 3, (r + 0.5 + b) / 3); bs += mapAt(M, k, p[0], p[1]); nn++; }
      s -= ALIGN.borderW * bs / nn;
    }
    if (REFINE.outW) { // beyond the outline next to this cell
      let bs = 0, nn = 0;
      for (const d of ALIGN.band) for (const t of GRID3) {
        const pts = []; if (c === 0) pts.push([-d, r + 0.5 + t]); if (c === 2) pts.push([3 + d, r + 0.5 + t]); if (r === 0) pts.push([c + 0.5 + t, -d]); if (r === 2) pts.push([c + 0.5 + t, 3 + d]);
        for (const [u, v] of pts) { const p = Hq(u / 3, v / 3); bs += mapAt(M, k, p[0], p[1]); nn++; }
      }
      if (nn) s -= REFINE.outW * bs / nn;
    }
  }
  return s;
}
// refine one face outline (corners as quadScore wants them); returns { corners, score, gain }
export function refineQuad(q0, M, colors) {
  const size = Math.sqrt(Math.abs((q0[2][0] - q0[0][0]) * (q0[3][1] - q0[1][1]) - (q0[3][0] - q0[1][0]) * (q0[2][1] - q0[0][1])) / 2), lim = REFINE.maxMove * size / 3;
  let q = q0.map(p => p.slice()), bs = quadScore(q, M, colors); const s0 = bs;
  let st = REFINE.step;
  for (let lv = 0; lv < REFINE.levels; lv++) {
    for (let it = 0, improved = true; improved && it < REFINE.iters; it++) {
      improved = false;
      for (let k = 0; k < 4; k++) for (let a = 0; a < 2; a++) for (const sg of [1, -1]) {
        const c = q.map(p => p.slice()); c[k][a] += sg * st;
        if (Math.hypot(c[k][0] - q0[k][0], c[k][1] - q0[k][1]) > lim) continue;
        const sc = quadScore(c, M, colors); if (sc > bs + 1e-7) { q = c; bs = sc; improved = true; }
      }
    }
    st /= 2;
  }
  return { corners: q, score: bs, gain: bs - s0 };
}
// the faces of a pose refined one by one (faces facing the camera at least minFacing); [{ face, corners }] with
// corners in facePt's order (cell 0, 2, 8, 6 outer corners), px
export function refineFaces(pose, M, state, cx, cy, { minFacing = 0.3 } = {}) {
  const out = [];
  for (const f of FACES) {
    if (facing(pose, f) < minFacing) continue;
    const q0 = [[-1.5, -1.5], [1.5, -1.5], [1.5, 1.5], [-1.5, 1.5]].map(([a, b]) => project(pose, facePt(f, a, b), cx, cy)); if (q0.some(p => !p)) continue;
    const colors = [...state.slice(FACES.indexOf(f) * 9, FACES.indexOf(f) * 9 + 9)].map(ch => ch === '?' && ALIGN.anyW ? 6 : KEYS.indexOf(ch));
    const r = REFINE.on ? refineQuad(q0, M, colors) : { corners: q0 };
    out.push({ face: f, corners: r.corners, pose: q0 });
  }
  return out;
}

// One frame: the best pose near `starts` with colors R ([6 Lab], KEYS order); returns searchPose's result and the box
export function alignFrame(rgba, w, h, starts, state, { center = null, R = REFS0 } = {}) {
  const [cx, cy] = center || [w / 2, h / 2], box = cubeBox(starts, w, h, cx, cy, 0.3); if (!box) return null;
  const M = colorMaps(rgba, w, box, R);
  return { ...searchPose(starts, M, state, cx, cy), M };
}

// ---- Tracking the cube over frames ----
// Once a fit is locked to the cube state (which of the cube's 24 rotations makes its faces show the state's colors),
// each next frame starts from the pose predicted by the last two frames and is aligned to the expected colors (see
// "Alignment" above), so a frame where the grid is hard to read (fingers, highlights) keeps a good pose instead of
// searching from scratch. The tracker knows which face is which; each face it gives is refined in the image on its
// own. Frames during a move are skipped (the turning layer breaks the rigid fit); the pose is kept.
// Measured with tests/label_test.mjs against hand labels (offline; in the app: Preview tracking against your labels).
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
export let TRACK = { unknown: false, learn: false, learnFacing: 0.5, learnDecay: 0.85, learnMin: 1.2, learnShare: 0.6, carry: 3, minMatch: 0.45, lockMatch: 0.5, lostAfter: 1, retryEvery: 2, half: true, turns: [0.15, 0.3, 0.5], bigTurns: [], locks: 3, faceMean: 0.45, cellP: 0.35, moved: true, recheck: 10, recheckBelow: 0.65, recheckTurns: [0.6, 1.0], recheckMargin: 0.3, gridPose: true, gridFacing: 0.1, reacq: true, reacqEvery: Infinity, reacqMargin: 0.03, steepBelow: 0.5, steepRep: 1, thin: false, thinDom: 0.6, thinOther: 0.4, thinFacing: 0.05, thinRamp: 0.25, thinMargin: 0.05, thinGrid: 0.03 };
// R and R turned by each of TRACK.turns (radians) either way about each camera axis
const turnsOf = (R, big = false) => [R, ...[0, 1, 2].flatMap(k => (big ? [...TRACK.turns, ...TRACK.bigTurns] : TRACK.turns).flatMap(a => [a, -a].map(sg => mm(rodrigues([0, 1, 2].map(j => j === k ? sg : 0)), R))))];
export const setTrack = o => { TRACK = { ...TRACK, ...o }; };
// How well a pose's faces sit on the grooves in the image (js/grid.js): every face it shows (facing ≥ gridFacing) has
// its grid looked for near where the pose draws it. err: how far the crossings had to move (cells), the faces weighted
// by how directly they face the camera, a face whose grid is not found counting as the most (GRID.maxMove); pts: the
// 16 grid points of each face found, with their places on the cube (for fitPoints).
export function gridCheck(pose, rgba, w, h, cx, cy) {
  const pts = []; let es = 0, ws = 0;
  for (const f of FACES) {
    const fa = facing(pose, f); if (fa < TRACK.gridFacing) continue;
    const cs = [[-1.5, -1.5], [1.5, -1.5], [1.5, 1.5], [-1.5, 1.5]].map(([a, b]) => project(pose, facePt(f, a, b), cx, cy)); if (cs.some(q => !q)) continue;
    const g = findGrid(rgba, w, h, cs), ok = g?.corners && (g.moved ?? 0) <= GRID.maxMove;
    es += fa * (ok ? g.moved : GRID.maxMove); ws += fa;
    if (!ok) continue;
    const Hg = gridH(UNIT, g.corners); if (!Hg) continue;
    const rep = fa < TRACK.steepBelow ? TRACK.steepRep : 1; // a steep face's points count more (its grooves pin the tilt; few pixels each)
    for (const [u, v] of GRID16) { const q = hApply(Hg, [u, v]), P = { X: facePt(f, 3 * u - 1.5, 3 * v - 1.5), at: [q[0] / w, q[1] / h] }; for (let k = 0; k < rep; k++) pts.push(P); }
  }
  return { pts, err: ws ? es / ws : GRID.maxMove };
}
// an aligned result (alignFrame's) moved onto the grooves: the pose fitted to the grid points found, kept where its
// colors still match. Returns it with its grid error (gridErr)
function onGrooves(r, rgba, w, h, state, cx, cy) {
  const g = gridCheck(r.pose, rgba, w, h, cx, cy);
  if (g.pts.length < 16) return { ...r, gridErr: g.err };
  const fp = fitPoints(g.pts, { W: w, H: h, focal: r.pose.focal, init: r.pose });
  if (!fp?.R) return { ...r, gridErr: g.err };
  const p2 = { R: fp.R, t: fp.t, focal: r.pose.focal }, m = alignScore(p2, r.M, state, cx, cy, { read: true });
  if (!(m.match >= TRACK.minMatch)) return { ...r, gridErr: g.err };
  return { ...r, ...m, pose: p2, gridErr: gridCheck(p2, rgba, w, h, cx, cy).err };
}
// One face seen nearly face-on hardly says which way the cube is tipped: the thin faces beside it can be on either
// side, and the color score (which leaves out faces seen steeper than ALIGN.minFacing) barely tells. With one face
// dominant, the cube is also tried tipped toward each of the other 3 sides by the same angle (the dominant face kept
// where it is), each aligned; a score that counts thin faces too picks the side (and the grooves must not object).
const thinScore = (p, M, state, cx, cy) => { const a = ALIGN; ALIGN = { ...a, minFacing: TRACK.thinFacing, rampW: TRACK.thinRamp }; try { return alignScore(p, M, state, cx, cy).score; } finally { ALIGN = a; } };
function thinSides(r, rgba, w, h, state, cx, cy) {
  const p = r.pose, fc = FACES.split('').map(f => [f, facing(p, f)]).sort((a, b) => b[1] - a[1]);
  if (fc[0][1] < TRACK.thinDom || fc[1][1] > TRACK.thinOther) return r;
  const nf = faceNormal(fc[0][0]), n = mv(p.R, nf), c0 = mv(p.R, nf.map(x => x * 0.5)), c = [0, 1, 2].map(k => c0[k] + p.t[k]);
  const L = Math.hypot(...c), v = c.map(x => x / L), nv = dot(n, v), perp = n.map((x, k) => x - nv * v[k]), pl = Math.hypot(...perp);
  if (pl < 0.05) return r;
  const base = thinScore(p, r.M, state, cx, cy);
  let best = null;
  for (const phi of [Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const Rv = rodrigues(v.map(x => x * phi)), np = mv(Rv, perp), n2 = n.map((x, k) => nv * v[k] + np[k]);
    const ax = [n[1] * n2[2] - n[2] * n2[1], n[2] * n2[0] - n[0] * n2[2], n[0] * n2[1] - n[1] * n2[0]], s = Math.hypot(...ax), ang = Math.atan2(s, dot(n, n2));
    const Q = s < 1e-9 ? rodrigues(v.map(x => x * Math.PI)) : rodrigues(ax.map(x => x / s * ang));
    const tq = mv(Q, p.t.map((x, k) => x - c[k])).map((x, k) => x + c[k]);
    const a = alignPose({ ...p, R: mm(Q, p.R), t: tq }, r.M, state, cx, cy), ts = thinScore(a.pose, r.M, state, cx, cy);
    if (!best || ts > best.ts) best = { pose: a.pose, ts };
  }
  if (TRACK.thinDebug) TRACK.thinDebug({ dom: fc[0], base, best: best.ts });
  if (TRACK.thinLog) console.log('THIN', fc[0][0], fc[0][1].toFixed(2), 'base', base.toFixed(2), 'best', best.ts.toFixed(2), 'grid', r.gridErr?.toFixed?.(3), gridCheck(best.pose, rgba, w, h, cx, cy).err?.toFixed?.(3), 'match', alignScore(best.pose, r.M, state, cx, cy, { read: true }).match.toFixed(2), r.match.toFixed(2));
  if (!(best.ts > base + TRACK.thinMargin)) return r;
  const m = alignScore(best.pose, r.M, state, cx, cy, { read: true }); if (!(m.match >= TRACK.minMatch)) return r;
  const g = gridCheck(best.pose, rgba, w, h, cx, cy).err;
  if (r.gridErr != null && g != null && g > r.gridErr + TRACK.thinGrid) return r;
  return { ...r, ...m, pose: best.pose, gridErr: g, flipped: true };
}
// faces in detectFaces form from an aligned pose (alignScore's faces): a face is given where it faces the camera and
// its cells show their colors on average; its cells are the state's colors where they show, else null
function alignedFaces(pose, faces, state, cx, cy, M, img = null) {
  const out = [], ref = M ? new Map(refineFaces(pose, M, state, cx, cy).map(r => [r.face, r.corners])) : new Map();
  for (const f of faces) {
    if (f.facing < 0.3 || f.mean < TRACK.faceMean) continue;
    const k = FACES.indexOf(f.face);
    let corners = ref.get(f.face) || [[-1.5, -1.5], [1.5, -1.5], [1.5, 1.5], [-1.5, 1.5]].map(([a, b]) => project(pose, facePt(f.face, a, b), cx, cy));
    if (img && REFINE.grid) { const g = findGrid(img.rgba, img.w, img.h, corners); if (g?.corners) corners = g.corners; } // the grooves between tiles, where found
    let cells = f.cellP.map((p, i) => p != null && p >= TRACK.cellP && state[k * 9 + i] !== '?' ? state[k * 9 + i] : null);
    const fixed = corners.map(p => p.slice()); // the face's own corner order (cells 0, 2, 8, 6), as pose.js predictFaces
    const [a, b, , d] = corners, cr = (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]);
    if (cr < 0) { corners = [corners[0], corners[3], corners[2], corners[1]]; cells = [0, 3, 6, 1, 4, 7, 2, 5, 8].map(i => cells[i]); }
    out.push({ corners, cells, stickers: cells.filter(Boolean).length, face: f.face, fit: f.mean, cube: true, src: 'track', fixed });
  }
  return out;
}
// the image at half size (2×2 box average): the rough steps (where the colored region is, the whole-cube fit) run on it
function halfImage(rgba, w, h) {
  const w2 = w >> 1, h2 = h >> 1, out = new Uint8ClampedArray(w2 * h2 * 4);
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
    const o = (y * w2 + x) * 4, a = ((2 * y) * w + 2 * x) * 4, b = a + w * 4;
    for (let c = 0; c < 3; c++) out[o + c] = (rgba[a + c] + rgba[a + 4 + c] + rgba[b + c] + rgba[b + 4 + c] + 2) >> 2;
    out[o + 3] = 255;
  }
  return { rgba: out, w: w2, h: h2 };
}
// A tracker for one video: call step() on frames in order (any spacing; a large gap only makes the prediction worse).
// Each frame starts from the pose predicted by the last two (and the last pose), each also moved onto the colored
// region and turned a little about each axis, and keeps the best aligned pose (alignment above). Where the cube is
// lost it is found again by a whole-cube fit (fitCube), locked to the state by the colors: of the cube's 24 rotations,
// the one whose expected colors fit best. The colors are learned along the way.
// Finding the cube by its colors alone (no tile gaps needed: stickerless cubes have none): the region of sticker
// colors gives where the cube is and roughly how far; orientations on a grid (each face turned up to ~50° from facing
// the camera, with the 24 ways the cube can sit) are scored against the colors the state says each cell has; the best
// few, at a few distances, are aligned. Returns searchPose's result with M, or null.
export let ACQ = { on: true, step: 15, maxAng: 52.5, rolls: [-30, -15, 0, 15, 30], z: [0.8, 1, 1.25], top: 8 };
export const setAcq = o => { ACQ = { ...ACQ, ...o }; };
export function colorAcquire(rgba, w, h, state, { focal, center = null, R = REFS0, refs = null } = {}) {
  const [cx, cy] = center || [w / 2, h / 2], hf = halfImage(rgba, w, h);
  const r2 = cubeRegion(evidence(hf.rgba, hf.w, hf.h, { refs: refs || REF_LAB, seams: null })); if (!r2) return null;
  const reg = { x: 2 * r2.x + 0.5, y: 2 * r2.y + 0.5, area: 4 * r2.area };
  // distance: a cube seen at an angle covers about 1.5 squares of its edge (1 unit); white stickers are not in the region
  const z0 = focal * Math.sqrt(1.5 / (reg.area * 1.2)), at = z => [(reg.x - cx) / focal * z, (reg.y - cy) / focal * z, z];
  const half = Math.sqrt(reg.area) * 1.1, box = [Math.max(0, Math.floor(reg.x - half)), Math.max(0, Math.floor(reg.y - half)), Math.min(w, Math.ceil(reg.x + half)), Math.min(h, Math.ceil(reg.y + half))];
  if (box[2] - box[0] < 8 || box[3] - box[1] < 8) return null;
  const M = colorMaps(rgba, w, box, R), d = Math.PI / 180, angs = [];
  for (let a = -ACQ.maxAng; a <= ACQ.maxAng + 1e-9; a += ACQ.step) angs.push(a * d);
  const cands = [];
  for (const yaw of angs) for (const pitch of angs) for (const roll of ACQ.rolls) {
    const V = mm(rodrigues([0, 0, roll * d]), mm(rodrigues([pitch, 0, 0]), rodrigues([0, yaw, 0])));
    for (const G of SYM) { const p = { R: mm(V, G), t: at(z0), focal }; cands.push({ p, s: alignScore(p, M, state, cx, cy, { light: true }).score }); }
  }
  cands.sort((a, b) => b.s - a.s);
  if (ACQ.debug) ACQ.debug({ reg, z0, box, best: cands.slice(0, 3).map(c => c.s), M });
  const starts = cands.slice(0, ACQ.top).flatMap(c => ACQ.z.map(k => ({ ...c.p, t: at(z0 * k) })));
  const box2 = cubeBox(starts, w, h, cx, cy, 0.3); if (!box2) return null;
  const M2 = colorMaps(rgba, w, box2, R);
  return { ...searchPose(starts, M2, state, cx, cy), M: M2 };
}
// tracker options as sent to the worker: plateFrom (frames and poses of an earlier pass) becomes the plate
export function trackerOpts({ plateFrom, ...o }) {
  if (!plateFrom?.samples?.length) return o;
  try { return { ...o, plate: buildPlate(plateFrom.samples.map(x => ({ rgba: new Uint8ClampedArray(x.buf), pose: x.pose })), plateFrom.w, plateFrom.h, o.center) }; }
  catch { return o; } // (frames already handed to a worker that then failed: no picture)
}
export function cubeTracker({ focal, center, refs, seams, plate = null } = {}) {
  let pose = null, shown = null, prev = null, weak = 0, sinceTry = Infinity, sinceCheck = 0, sinceAcq = 0, R = refs ? [...KEYS].map(k => refs[k]) : REFS0;
  // Unknown stickers (turns not marked: only the centers known): learned from the video as it goes. Each tracked frame
  // reads the stickers of the faces it sees well (per color, the cell's mean likelihood) into votes that fade
  // (learnDecay per frame seen), so a sticker a turn has changed is read anew. Where the known state turns into one
  // with unknown stickers and the centers agree, the last full state starts the votes (carry). TRACK.learn.
  let lastFull = null, votes = null;
  const working = given => {
    if (!/\?/.test(given)) { lastFull = given; votes = null; return given; }
    if (!TRACK.learn) return TRACK.unknown ? given : null; // (TRACK.unknown: followed with the unknown stickers scored as any color)
    if (!votes) {
      votes = new Float32Array(54 * 6);
      if (lastFull && [4, 13, 22, 31, 40, 49].every(i => given[i] === '?' || given[i] === lastFull[i]))
        for (let i = 0; i < 54; i++) { const k = KEYS.indexOf(lastFull[i]); if (given[i] === '?' && k >= 0) votes[i * 6 + k] = TRACK.carry; }
    }
    return given.replace(/\?/g, (_, i) => {
      let b = -1, bv = 0, tot = 0; for (let k = 0; k < 6; k++) { const v = votes[i * 6 + k]; tot += v; if (v > bv) { bv = v; b = k; } }
      return bv >= TRACK.learnMin && bv >= TRACK.learnShare * tot ? KEYS[b] : '?';
    });
  };
  const learnFrom = (pose, M, given, cx, cy) => {
    if (!votes || !M) return;
    const G = 3;
    for (const f of FACES) {
      if (facing(pose, f) < TRACK.learnFacing) continue;
      const base = FACES.indexOf(f) * 9;
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
        const i = base + 3 * r + c; if (given[i] !== '?') continue;
        const pk = new Array(6).fill(0);
        for (let a = 0; a < G; a++) for (let b = 0; b < G; b++) {
          const q = project(pose, facePt(f, c - 1 + ((a + 0.5) / G - 0.5) * 0.6, r - 1 + ((b + 0.5) / G - 0.5) * 0.6), cx, cy); if (!q) continue;
          for (let k = 0; k < 6; k++) pk[k] += mapAt(M, k, q[0], q[1]) / (G * G);
        }
        for (let k = 0; k < 6; k++) votes[i * 6 + k] = votes[i * 6 + k] * TRACK.learnDecay + pk[k];
      }
    }
  };
  const predict = () => {
    if (!prev) return pose;
    const dR = mm(pose.R, tr3(prev.R));
    return { ...pose, R: mm(dR, pose.R), t: pose.t.map((v, k) => v + (v - prev.t[k])) };
  };
  const accept = (r, rgba, w, h, state, cx, cy, ro = r) => { // colors learned at the tracked pose r; faces of the shown one ro
    const m = measureColors(rgba, w, h, r.pose, state, cx, cy, R);
    R = R.map((v, k) => v.map((x, i) => x + ALIGN.learn * (m[k][i] - x)));
    return alignedFaces(ro.pose, ro.faces, state, cx, cy, ro.M, { rgba, w, h });
  };
  return {
    get pose() { return shown || pose; }, // (the pose shown on the last frame; tracking goes on from its own)
    get colors() { return Object.fromEntries([...KEYS].map((k, i) => [k, R[i]])); },
    seed(p) { pose = p; prev = shown = null; weak = 0; sinceTry = Infinity; }, // (tests: track on from this pose)
    reset() { pose = prev = shown = null; weak = 0; sinceTry = Infinity; lastFull = votes = null; },
    step(rgba, w, h, opts = {}) { PLATE.cur = plate; try { return this.step0(rgba, w, h, opts); } finally { PLATE.cur = null; } }, // (colorMaps reads the plate while this frame is fitted)
    // the cube found from scratch on this frame: a whole-cube fit, locked to the state by the colors, then aligned
    acquire(rgba, w, h, state, cx, cy) {
      let fit;
      if (TRACK.half) { // at half size (same pose with half the focal length and center), then aligned at full size
        const hf = halfImage(rgba, w, h), F = focal || 0.8 * Math.max(w, h);
        fit = fitCube(hf.rgba, hf.w, hf.h, { state, focal: F / 2, center: [cx / 2, cy / 2], ...(refs ? { refs } : {}), ...(seams ? { seams } : {}) });
        if (fit) fit.pose = { ...fit.pose, focal: F };
      } else fit = fitCube(rgba, w, h, { state, ...(focal ? { focal } : {}), ...(center ? { center } : {}), ...(refs ? { refs } : {}), ...(seams ? { seams } : {}) });
      let r = null;
      const box = fit && cubeBox([fit.pose], w, h, cx, cy, 0.3);
      if (box) {
        let M = colorMaps(rgba, w, box, R);
        const locks = SYM.map(G => ({ ...fit.pose, R: mm(fit.pose.R, G) }));
        const lockOf = n => locks.map(p => ({ p, s: alignScore(p, M, state, cx, cy, { light: true }).score })).sort((a, b) => b.s - a.s).slice(0, n).map(x => x.p);
        const Rm = measureColors(rgba, w, h, lockOf(1)[0], state, cx, cy, R); // the colors at the best lock, then lock again with them
        M = colorMaps(rgba, w, box, Rm);
        for (const p0 of lockOf(TRACK.locks)) { const r2 = searchPose([p0], M, state, cx, cy); if (!r || r2.match > r.match) r = r2; }
        r = { ...r, M };
      }
      // no fit, or a weak one (a stickerless cube has no tile gaps for the fit to find): find it by its colors alone
      if (ACQ.on && !(r?.match >= TRACK.lockMatch + 0.15)) {
        const F = focal || 0.8 * Math.max(w, h), r2 = colorAcquire(rgba, w, h, state, { focal: F, center: [cx, cy], R, refs });
        if (r2 && (!r || r2.match > r.match)) r = r2;
      }
      return r;
    },
    step0(rgba, w, h, { state, moving = false, alt = [] } = {}) {
      if (!state) return { status: 'no-state', faces: [] };
      const given = state; state = working(given); if (!state) return { status: 'no-state', faces: [] };
      if (moving) { prev = null; return { status: 'move', faces: [] }; }
      const [cx, cy] = center || [w / 2, h / 2];
      sinceTry++;
      let ev = null;
      if (pose) {
        const starts = [], bases = prev ? [predict(), pose] : [pose];
        if (TRACK.moved) { // the colored region's center (hands move the cube fast: it can be a sixth of the frame away)
          let reg;
          if (TRACK.half) { const hf = halfImage(rgba, w, h), r2 = cubeRegion(evidence(hf.rgba, hf.w, hf.h, { refs: refs || REF_LAB, seams: null })); reg = r2 && { x: 2 * r2.x + 0.5, y: 2 * r2.y + 0.5, area: 4 * r2.area }; }
          else { ev = evidence(rgba, w, h, { refs: refs || REF_LAB, seams: seams || DEFAULT_SEAMS }); reg = cubeRegion(ev); }
          if (reg) for (const p of bases.slice()) { const z = p.t[2], c = project(p, [0, 0, 0], cx, cy); if (c && Math.hypot(reg.x - c[0], reg.y - c[1]) > 4) bases.push({ ...p, t: [p.t[0] + (reg.x - c[0]) / p.focal * z, p.t[1] + (reg.y - c[1]) / p.focal * z, z] }); }
        }
        for (const p of bases) for (const Rr of turnsOf(p.R, !prev)) starts.push({ ...p, R: Rr }); // no motion known (after a move): larger turns too
        let r = alignFrame(rgba, w, h, starts, state, { center: [cx, cy], R });
        // near a move the video may still show the state before it (or already the one after): try those too
        if (!(r?.match >= TRACK.minMatch)) for (const st2 of alt) {
          if (!st2 || st2 === state || /\?/.test(st2)) continue;
          const r2 = alignFrame(rgba, w, h, starts, st2, { center: [cx, cy], R });
          if (r2 && r2.match > (r?.match ?? -1)) { r = r2; state = st2; }
        }
        // wrong locks: a pose can follow the cube one face or a big tilt off and still match a little. When the match
        // weakens (or every so often), also try the cube turned onto its other orientations and by big turns, and
        // move there if that clearly scores better
        sinceCheck++;
        if (r && TRACK.recheck && (r.match < TRACK.recheckBelow || sinceCheck >= TRACK.recheck)) {
          sinceCheck = 0;
          const alts = [...SYM.slice(1).map(G => ({ ...r.pose, R: mm(r.pose.R, G) })),
            ...[0, 1, 2].flatMap(k => TRACK.recheckTurns.flatMap(a => [a, -a].map(sg => ({ ...r.pose, R: mm(rodrigues([0, 1, 2].map(j => j === k ? sg : 0)), r.pose.R) }))))];
          const r2 = alignFrame(rgba, w, h, alts, state, { center: [cx, cy], R });
          if (r2 && r2.score > r.score + TRACK.recheckMargin && r2.match > r.match) r = r2;
        }
        // the pose fitted to the faces' grids found in the image (grooves and outlines; js/grid.js), thin faces
        // included: a face seen steeply still shows where its grooves are, which fixes the cube's tilt
        if (r && r.M && TRACK.gridPose && !center) r = onGrooves(r, rgba, w, h, state, cx, cy);
        // a wrong tilt can follow the cube for a long time and still match its colors (one big face matches well, the
        // thin faces it hides cost little). Right after a weak frame, and every so often, the cube is also found from
        // scratch; the grooves decide: the new pose is kept where its faces sit clearly better on them
        sinceAcq++;
        if (r && r.match >= TRACK.minMatch && TRACK.reacq && r.gridErr != null && (weak > 0 || sinceAcq >= TRACK.reacqEvery)) {
          sinceAcq = 0;
          let a = this.acquire(rgba, w, h, state, cx, cy);
          if (a && a.match >= TRACK.lockMatch) {
            a = onGrooves(a, rgba, w, h, state, cx, cy);
            if (a.gridErr != null && a.gridErr < r.gridErr - TRACK.reacqMargin && a.match >= TRACK.minMatch) r = { ...a, reacquired: true };
          }
        }
        if (r && r.match >= TRACK.minMatch) {
          prev = pose; pose = r.pose; weak = 0;
          // what is shown may be tipped the other way (thinSides); the tracker goes on from its own pose
          const ro = r.M && TRACK.thin ? thinSides(r, rgba, w, h, state, cx, cy) : r; shown = ro.pose;
          if (given !== state || /\?/.test(given)) learnFrom(r.pose, r.M, given, cx, cy);
          return { status: 'tracked', score: ro.score, match: ro.match, flipped: !!ro.flipped, faces: accept(r, rgba, w, h, state, cx, cy, ro) };
        }
        weak++; prev = null; shown = null;
        if (weak < TRACK.lostAfter || sinceTry < TRACK.retryEvery) return { status: 'weak', match: r?.match, faces: [] };
      } else if (sinceTry < TRACK.retryEvery) return { status: 'lost', faces: [] };
      // (re)acquire: a whole-cube fit, locked to the state by the colors, then aligned
      sinceTry = 0; sinceAcq = 0;
      const r = this.acquire(rgba, w, h, state, cx, cy);
      if (!r || r.match < TRACK.lockMatch) return { status: pose ? 'weak' : 'lost', match: r?.match, faces: [] };
      pose = r.pose; shown = null; prev = null; weak = 0;
      if (/\?/.test(given)) learnFrom(r.pose, r.M, given, cx, cy);
      return { status: 'acquired', score: r.score, match: r.match, faces: accept(r, rgba, w, h, state, cx, cy) };
    },
  };
}
