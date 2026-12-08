// Following a layer turn. During a move the cube is no longer one rigid block: one layer (a face and the 12 stickers
// around it) turns about the face's axis while the other two layers stay put. Each frame of a turn is fitted in two
// parts: the body (the cube with the turning layer's stickers left out) by the usual color alignment, and the layer's
// angle by trying angles about its axis and scoring its stickers' colors where the turned layer puts them.
// For a turn whose kind is not known (the annotator's X, move '?'), every face is tried, and the face and angle that
// explain the frame best are kept; at the end of the turn the angle says which move it was (90° clockwise: R, −90°: R',
// 180°: R2). Angles are seen from outside the face, clockwise positive, as js/cube3d.js layerTurn.
import { FACES, faceNormal } from './cube.js';
import { project, rodrigues } from './pose.js';
import { facePt, ALIGN, alignScore, searchPose, colorMaps, cubeBox } from './cubefit.js';

const KEYS = 'WYROGB';
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mv = (R, v) => [dot(R[0], v), dot(R[1], v), dot(R[2], v)];
export let TURN = { step: 15, near: 20, refine: [6, 3, 1.5], grid: 3, extent: 0.7, minFacing: 0.15, rampW: 0.35, layerW: 1, base: 0.35, floor: -0.1, faceMin: 0.15 };
export const setTurn = o => { TURN = { ...TURN, ...o }; };

// the stickers (0..53) on the layer face f turns: its own 9 and the 12 around it (their centers lie in its layer)
const CENTER = i => { const f = FACES[Math.floor(i / 9)], k = i % 9; return facePt(f, k % 3 - 1, Math.floor(k / 3) - 1); };
export const LAYER = Object.fromEntries(FACES.split('').map(f => { const n = faceNormal(f); return [f, new Set([...Array(54).keys()].filter(i => dot(CENTER(i), n) > 0.25))]; }));
const REST = Object.fromEntries(Object.entries(LAYER).map(([f, L]) => [f, new Set([...Array(54).keys()].filter(i => !L.has(i)))]));
export const maskLayer = (state, f) => state.replace(/./g, (c, i) => LAYER[f].has(i) ? '?' : c);
const layerR = (f, deg) => rodrigues(faceNormal(f).map(x => -x * deg * Math.PI / 180));

function mapAt(M, k, x, y) {
  const fx = x - M.x0, fy = y - M.y0, ix = Math.floor(fx), iy = Math.floor(fy);
  if (ix < 0 || iy < 0 || ix >= M.bw - 1 || iy >= M.bh - 1) return 0;
  const u = fx - ix, v = fy - iy, o = k * M.n + iy * M.bw + ix, m = M.maps;
  return (m[o] * (1 - u) + m[o + 1] * u) * (1 - v) + (m[o + M.bw] * (1 - u) + m[o + M.bw + 1] * u) * v;
}
// how well the layer of face f turned by deg shows its stickers' colors (state: the cube before the turn): each sticker
// facing the camera (after the turn) scores its color's likelihood at its turned cell, weighted by how directly it faces
// the camera. Returns { s, w } (sum and weight).
export function layerScore(pose, M, state, f, deg, cx, cy, which = LAYER[f]) {
  const Rl = layerR(f, deg), G = TURN.grid; let s = 0, w = 0;
  for (const i of which) {
    const k = KEYS.indexOf(state[i]); if (k < 0) continue;
    const sf = FACES[Math.floor(i / 9)], c = i % 9, r = Math.floor(c / 3), col = c % 3;
    const n = mv(pose.R, mv(Rl, faceNormal(sf))), X = mv(Rl, facePt(sf, col - 1, r - 1)), cc = mv(pose.R, X).map((v, j) => v + pose.t[j]);
    const fac = -dot(n, cc) / Math.hypot(...cc), wt = Math.max(0, Math.min(1, (fac - TURN.minFacing) / TURN.rampW)); if (!wt) continue;
    let cs = 0;
    for (let a = 0; a < G; a++) for (let b = 0; b < G; b++) {
      const q = project(pose, mv(Rl, facePt(sf, col - 1 + ((a + 0.5) / G - 0.5) * TURN.extent, r - 1 + ((b + 0.5) / G - 0.5) * TURN.extent)), cx, cy);
      if (q) cs += mapAt(M, k, q[0], q[1]);
    }
    s += wt * Math.max(TURN.floor, cs / (G * G) - TURN.base); w += wt;
  }
  return { s, w };
}
// the best angle for face f's layer near `around` (degrees; null: anywhere), the body pose fixed
function bestAngle(pose, M, state, f, cx, cy, around = null, span = null) {
  const cands = [];
  if (around == null) for (let d = -180; d < 180; d += TURN.step) cands.push(d);
  else for (let d = around - span; d <= around + span + 1e-9; d += TURN.step / 2) cands.push(d);
  let best = null;
  for (const d of cands) { const r = layerScore(pose, M, state, f, d, cx, cy); if (!best || r.s > best.s) best = { deg: d, ...r }; }
  for (const st of TURN.refine) for (const sg of [-1, 1]) { // a few halving steps either way
    const d = best.deg + sg * st, r = layerScore(pose, M, state, f, d, cx, cy); if (r.s > best.s) best = { deg: d, ...r };
  }
  return best;
}
// One frame during a turn. starts: poses to start the body's fit from (as the tracker's); state: the cube before the
// turn (all 54 known); move: 'R', "U'", 'F2'… or '?'; u: how far through the turn the frame is (0..1, eased by the
// caller or null). Returns { pose, M, face, deg, score, match, layer } or null.
export function followTurn(rgba, w, h, starts, state, move, { center = null, R, u = null } = {}) {
  const [cx, cy] = center || [w / 2, h / 2], box = cubeBox(starts, w, h, cx, cy, 0.35); if (!box) return null;
  const M = colorMaps(rgba, w, box, R);
  const faces = move && move !== '?' ? [move[0]] : FACES.split('');
  let best = null;
  for (const f of faces) {
    const masked = maskLayer(state, f), body = searchPose(starts, M, masked, cx, cy);
    if (!body?.pose) continue;
    const q = move && move !== '?' ? (move.endsWith("'") ? -1 : move.endsWith('2') ? 2 : 1) : null;
    const a = q == null ? bestAngle(body.pose, M, state, f, cx, cy)
      : bestAngle(body.pose, M, state, f, cx, cy, u == null ? q * 45 : q * 90 * u, u == null ? Math.abs(q) * 45 + TURN.near : TURN.near + 10);
    // the same measure for every face tried: all 54 stickers where this turn puts them (the body's at angle 0)
    const total = layerScore(body.pose, M, state, f, 0, cx, cy, REST[f]).s + TURN.layerW * a.s;
    if (!best || total > best.total) best = { pose: body.pose, M, face: f, deg: a.deg, score: body.score, layer: a.s / Math.max(1e-9, a.w), match: body.match, total };
  }
  return best;
}
// the move a finished turn was: face f turned by deg (degrees, clockwise seen from outside) → 'R', "R'", 'R2', or null
// when the angle is not near a quarter or half turn
export function moveOf(f, deg) {
  const n = ((Math.round(deg / 90) % 4) + 4) % 4, off = Math.abs(deg - 90 * Math.round(deg / 90));
  if (off > 30 || n === 0) return null;
  return f + (n === 1 ? '' : n === 2 ? '2' : "'");
}
