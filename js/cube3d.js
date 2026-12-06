// The cube in 3D: sticker geometry, the layer that turns during a move, and a small 3D view drawn on a 2D canvas.
// Cube coordinates: edge 1, centered, x toward R, y toward U, z toward F (as in js/pose.js).
import { FACES, COLORS, facePos, faceNormal } from './cube.js';
import { rodrigues, project } from './pose.js';

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const sc = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mv = (R, v) => [R[0][0] * v[0] + R[0][1] * v[1] + R[0][2] * v[2], R[1][0] * v[0] + R[1][1] * v[1] + R[1][2] * v[2], R[2][0] * v[0] + R[2][1] * v[1] + R[2][2] * v[2]];
export const mm = (A, B) => A.map(r => [0, 1, 2].map(j => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
export const I3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
// rotation about the camera's x (pitch) then y (yaw) axes, for dragging the view
export function turn(yaw, pitch) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  return mm([[1, 0, 0], [0, cp, -sp], [0, sp, cp]], [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]]);
}

// Every sticker (index 0..53, as in the cube state): its center, outward normal, square (half size h) and the cubie it
// sits on (coordinates -1..1).
const STICKERS = [];
for (const f of FACES) {
  const n = faceNormal(f), o = facePos(f, 0, 0), a = sub(facePos(f, 0, 1), o), b = sub(facePos(f, 1, 0), o);
  for (let i = 0; i < 9; i++) {
    const r = Math.floor(i / 3), c = i % 3, cubie = facePos(f, r, c), ctr = add(sc(cubie, 1 / 3), sc(n, 1 / 6));
    const sq = h => [[-h, -h], [h, -h], [h, h], [-h, h]].map(([u, v]) => add(ctr, add(sc(a, u), sc(b, v))));
    STICKERS.push({ i, face: f, n, cubie, ctr, quad: sq(0.142) });
  }
}
export const stickerCenter = i => STICKERS[i].ctr;
// The stickers on the layer that face f turns: its own 9 and the 12 around it.
const LAYER = Object.fromEntries(FACES.split('').map(f => [f, new Set(STICKERS.map((s, i) => dot(s.cubie, faceNormal(f)) === 1 ? i : -1).filter(i => i >= 0))]));
export const layerOf = f => LAYER[f];

// How far a move has turned on frame f (f0 <= f < f1): eased from 0 to 1, so the layer starts and stops smoothly.
export const turnProgress = (m, f) => { const u = Math.max(0, Math.min(1, (f - m.f0) / Math.max(1, m.f1 - m.f0))); return u * u * (3 - 2 * u); };
// The turning layer of move m (e.g. "R'") at progress e (0..1): the face, its axis (outward normal), the stickers on
// the layer, the rotation that takes them from where they were before the move (R: cube coordinates), and the angle
// as seen from outside the face (degrees, clockwise positive). A clockwise turn seen from outside is a rotation by
// -90° about the outward axis.
export function layerTurn(m, e) {
  const face = m.move[0], q = m.move.endsWith("'") ? -1 : m.move.endsWith('2') ? 2 : 1, n = faceNormal(face), ang = q * 90 * e;
  return { face, axis: n, layer: LAYER[face], deg: ang, R: rodrigues(sc(n, -ang * Math.PI / 180)) };
}

// Where the stickers on the turning layer are in the image (the layer turned, everything else in place): the pose's
// view of each layer sticker turned toward the camera. pose: { R, t, focal, W, H }; tr: layerTurn(). Returns
// [{ i, at: [x, y] normalized, quad: 4 corners normalized, facing }].
export function turnedStickers(pose, tr, opts) { return poseStickers(pose, tr, { ...opts, only: tr.layer }); }
// Every sticker the pose shows (facing the camera at least minFacing), with the turning layer turned if tr is given.
// Same output as turnedStickers, plus turning: whether the sticker is on the turning layer.
export function poseStickers(pose, tr = null, { minFacing = 0.05, only = null } = {}) {
  const out = [], cx = pose.W / 2, cy = pose.H / 2, norm = p => [p[0] / pose.W, p[1] / pose.H];
  for (const i of only || STICKERS.map((_, k) => k)) {
    const turning = !!tr && tr.layer.has(i), Rl = turning ? tr.R : I3;
    const s = STICKERS[i], c = mv(Rl, s.ctr), n = mv(Rl, s.n);
    const cc = add(mv(pose.R, c), pose.t), nc = mv(pose.R, n), facing = -dot(nc, cc) / Math.hypot(...cc);
    if (facing < minFacing) continue;
    const p = project(pose, c, cx, cy), qd = s.quad.map(X => project(pose, mv(Rl, X), cx, cy));
    if (!p || qd.some(x => !x)) continue;
    out.push({ i, at: norm(p), quad: qd.map(norm), facing, turning });
  }
  return out;
}
// Visible edges of the turning layer's block in the image: [{ a, b }] normalized.
export function turnedLayerEdges(pose, tr) {
  const box = boxOf(tr, true), cx = pose.W / 2, cy = pose.H / 2, out = [];
  const vis = box.faces.map(fc => { const c = add(mv(pose.R, mv(tr.R, fc.c)), pose.t), n = mv(pose.R, mv(tr.R, fc.d)); return dot(n, c) < 0; });
  const seen = new Map();
  box.faces.forEach((fc, k) => { for (let j = 0; j < 4; j++) { const a = fc.quad[j], b = fc.quad[(j + 1) % 4], key = [a, b].map(p => p.map(v => v.toFixed(3)).join()).sort().join('|'); seen.set(key, (seen.get(key) || []).concat([{ a, b, vis: vis[k] }])); } });
  for (const es of seen.values()) {
    if (!es.some(e => e.vis)) continue;
    const pa = project(pose, mv(tr.R, es[0].a), cx, cy), pb = project(pose, mv(tr.R, es[0].b), cx, cy); if (!pa || !pb) continue;
    out.push({ a: [pa[0] / pose.W, pa[1] / pose.H], b: [pb[0] / pose.W, pb[1] / pose.H] });
  }
  return out;
}
// A box of the cube: the whole cube, or during a move the part that stays (rigid) or the turning layer (slab), each
// with its 6 faces { d: outward direction, c: center, quad }. Boxes are drawn without their rotation here.
function boxOf(tr, slab) {
  const lo = [-0.5, -0.5, -0.5], hi = [0.5, 0.5, 0.5];
  if (tr) { const k = tr.axis.findIndex(v => v), s = tr.axis[k]; if (slab === (s > 0)) lo[k] = 1 / 6; else hi[k] = -1 / 6; }
  const faces = [];
  for (let k = 0; k < 3; k++) for (const s of [-1, 1]) {
    const d = [0, 0, 0]; d[k] = s; const o = [0, 1, 2].filter(j => j !== k), c = lo.map((v, j) => (v + hi[j]) / 2); c[k] = s > 0 ? hi[k] : lo[k];
    const quad = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => { const p = c.slice(); p[o[0]] += u * (hi[o[0]] - lo[o[0]]) / 2; p[o[1]] += v * (hi[o[1]] - lo[o[1]]) / 2; return p; });
    faces.push({ d, c, quad });
  }
  return { faces };
}

// Draws the cube turned by R (camera coordinates: x right, y down, z away from the viewer) into a w×h area of ctx.
// state: 54-character cube state ('?' unknown), before the move if one is turning. opts: dim (draw faded, e.g. no pose
// on this frame), mark (faces to outline, e.g. the labeled ones), turning (layerTurn() of the move in progress).
export function drawCube3D(ctx, w, h, R, state, { dim = false, mark = new Set(), turning = null } = {}) {
  const s = Math.min(w, h) * 0.52, P = v => { const q = mv(R, v); return [w / 2 + q[0] * s, h / 2 + q[1] * s]; };
  ctx.save(); ctx.globalAlpha = dim ? 0.35 : 1;
  const poly = (pts, fill, stroke, lw) => { ctx.beginPath(); pts.map(P).forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.closePath(); if (fill) { ctx.fillStyle = fill; ctx.fill(); } if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); } };
  // the part that stays and the turning layer are two boxes on either side of a plane: draw the far one first
  const boxes = [{ slab: false, Rs: I3 }];
  if (turning) { boxes.push({ slab: true, Rs: turning.R }); if (mv(R, turning.axis)[2] > 0) boxes.reverse(); }
  for (const { slab, Rs } of boxes) {
    const box = boxOf(turning, slab), T = v => mv(Rs, v);
    for (const fc of box.faces) {
      const nz = mv(R, T(fc.d))[2]; if (nz >= 0) continue;
      const outer = STICKERS.some(st => st.n.every((v, j) => v === fc.d[j]) && Math.abs(dot(st.ctr, fc.d) - dot(fc.c, fc.d)) < 1e-9);
      const fname = outer ? FACES.split('').find(f => faceNormal(f).every((v, j) => v === fc.d[j])) : null;
      poly(fc.quad.map(T), '#0b0c0f', fname && mark.has(fname) && !slab ? '#5b8cff' : '#000', fname && mark.has(fname) && !slab ? 2 : 1);
      if (!outer) continue;
      const shade = 0.6 + 0.4 * Math.min(1, -nz);
      STICKERS.forEach((st, i) => {
        if (st.face !== fname || (turning ? turning.layer.has(i) : false) !== slab) return;
        const c = state?.[i] || '?', col = COLORS[c]?.hex || '#777', q = st.quad.map(T);
        poly(q, col, 'rgba(0,0,0,.6)', 1);
        if (shade < 1) poly(q, `rgba(0,0,0,${(1 - shade).toFixed(2)})`);
        if (st.i === 4 && -nz > 0.35) { const cp = P(T(sc(st.n, 0.5))); ctx.fillStyle = COLORS[c]?.ink || '#000'; ctx.font = `700 ${Math.round(s * 0.16)}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(st.face, cp[0], cp[1] + 1); }
      });
    }
  }
  ctx.restore();
}
