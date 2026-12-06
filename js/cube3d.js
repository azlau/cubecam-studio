// Small 3D view of the cube: the 54 stickers in their colors, turned by a rotation (normally the pose fitted to the
// video, so the cube looks as the camera sees it). Drawn on a 2D canvas, faces sorted back to front, orthographic.
import { FACES, COLORS, facePos, faceNormal } from './cube.js';

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const sc = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const mv = (R, v) => [R[0][0] * v[0] + R[0][1] * v[1] + R[0][2] * v[2], R[1][0] * v[0] + R[1][1] * v[1] + R[1][2] * v[2], R[2][0] * v[0] + R[2][1] * v[1] + R[2][2] * v[2]];
export const mm = (A, B) => A.map(r => [0, 1, 2].map(j => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
export const I3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
// rotation about the camera's x (pitch) then y (yaw) axes, for dragging the view
export function turn(yaw, pitch) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  return mm([[1, 0, 0], [0, cp, -sp], [0, sp, cp]], [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]]);
}
// Per face: the outer square and the 9 sticker squares, in cube coordinates (edge 1).
const GEOM = FACES.split('').map(f => {
  const n = faceNormal(f), o = facePos(f, 0, 0), a = sub(facePos(f, 0, 1), o), b = sub(facePos(f, 1, 0), o);
  const ctr = (r, c) => add(sc(facePos(f, r, c), 1 / 3), sc(n, 1 / 6));
  const sq = (c0, h) => [[-h, -h], [h, -h], [h, h], [-h, h]].map(([u, v]) => add(c0, add(sc(a, u), sc(b, v))));
  return { f, n, body: sq(sc(n, 0.5), 0.5), stickers: Array.from({ length: 9 }, (_, i) => sq(ctr(Math.floor(i / 3), i % 3), 0.142)) };
});

// Draws the cube turned by R (camera coordinates: x right, y down, z away from the viewer) into a w×h area of ctx.
// state: 54-character cube state ('?' unknown). opts: dim (draw faded, e.g. no pose on this frame), mark (faces to
// outline, e.g. the labeled ones).
export function drawCube3D(ctx, w, h, R, state, { dim = false, mark = new Set() } = {}) {
  const s = Math.min(w, h) * 0.52, P = v => { const q = mv(R, v); return [w / 2 + q[0] * s, h / 2 + q[1] * s]; };
  ctx.save(); ctx.globalAlpha = dim ? 0.35 : 1;
  const faces = GEOM.map(g => ({ g, nz: mv(R, g.n)[2] })).filter(x => x.nz < 0).sort((a, b) => b.nz - a.nz);
  for (const { g, nz } of faces) {
    const poly = (pts, fill, stroke, lw) => { ctx.beginPath(); pts.map(P).forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.closePath(); if (fill) { ctx.fillStyle = fill; ctx.fill(); } if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); } };
    poly(g.body, '#0b0c0f', mark.has(g.f) ? '#5b8cff' : '#000', mark.has(g.f) ? 2 : 1);
    const shade = 0.6 + 0.4 * Math.min(1, -nz);
    g.stickers.forEach((q, i) => {
      const c = state?.[FACES.indexOf(g.f) * 9 + i] || '?', col = COLORS[c]?.hex || '#777';
      poly(q, col, 'rgba(0,0,0,.6)', 1);
      if (shade < 1) poly(q, `rgba(0,0,0,${(1 - shade).toFixed(2)})`);
    });
    const cp = P(sc(g.n, 0.5)), c = state?.[FACES.indexOf(g.f) * 9 + 4] || '?';
    if (-nz > 0.35) { ctx.fillStyle = COLORS[c]?.ink || '#000'; ctx.font = `700 ${Math.round(s * 0.16)}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(g.f, cp[0], cp[1] + 1); }
  }
  ctx.restore();
}
