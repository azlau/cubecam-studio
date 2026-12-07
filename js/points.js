// Points on the cube: the lattice of cubie corners on its surface, for labelling without naming faces.
// The cube is 1 wide in its own coordinates (−0.5 … 0.5, as js/pose.js); its cubies' corners sit at −0.5, −1/6, 1/6,
// 0.5 along each axis. A surface point is named by its three indices (0 … 3), e.g. "3,1,2": a corner of the cube, a
// groove meeting an edge, or a groove crossing. During a turn the turning layer is a second rigid body: its points on
// the plane it shares with the rest of the cube come apart from the rest's, and are named with the layer, e.g.
// "2,1,3@R". Each point knows where it is, so a person only drags points onto the grooves.
import { faceNormal, FACES } from './cube.js';
import { project, rodrigues } from './pose.js';

const V = [-0.5, -1 / 6, 1 / 6, 0.5];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mv = (R, v) => [dot(R[0], v), dot(R[1], v), dot(R[2], v)];
const axisOf = n => n.findIndex(x => Math.abs(x) > 0.5);
// layers: the 6 outer ones (by their face) and the 3 middle slices (M between L and R, turning like L; E between U and
// D, like D; S between F and B, like F); { axis (cube coordinates 0–2), lo, hi (index range of their corners along it),
// n (the turning axis: a face normal) }
export const LAYERS = (() => {
  const out = {};
  for (const f of FACES) { const n = faceNormal(f), a = axisOf(n); out[f] = n[a] > 0 ? { axis: a, lo: 2, hi: 3, n } : { axis: a, lo: 0, hi: 1, n }; }
  for (const [m, f] of [['M', 'L'], ['E', 'D'], ['S', 'F']]) { const n = faceNormal(f); out[m] = { axis: axisOf(n), lo: 1, hi: 2, n }; }
  return out;
})();
export const LAYER_NAMES = ['U', 'D', 'L', 'R', 'F', 'B', 'M', 'E', 'S'];
// every surface lattice point: { id, idx: [i, j, k], X (cube coordinates), normals (of the faces it lies on) }
export const LATTICE = (() => {
  const out = [];
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) {
    const idx = [i, j, k]; if (!idx.some(v => v === 0 || v === 3)) continue;
    const normals = []; idx.forEach((v, a) => { if (v === 0 || v === 3) { const n = [0, 0, 0]; n[a] = v ? 1 : -1; normals.push(n); } });
    out.push({ id: idx.join(','), idx, X: idx.map(v => V[v]), normals });
  }
  return out;
})();

// The points on one frame from a cube pose ({ R, t, focal }, video pixels) and an optional turn ({ layer, angle } in
// degrees about the layer's face normal): [{ id, base (lattice id), idx, body ('rest' | 'layer'), at: [x, y]
// (normalized), facing (of its most directly seen face) }], only points on a face seen from the front (facing > minFacing).
export function cubePoints(pose, { W, H, turn = null, minFacing = 0.04 } = {}) {
  if (!pose) return [];
  const L = turn?.layer && LAYERS[turn.layer], Q = L ? rodrigues(L.n.map(x => x * (turn.angle || 0) * Math.PI / 180)) : null;
  const seen = (X, n) => { const c = mv(pose.R, X).map((v, i) => v + pose.t[i]), m = mv(pose.R, n); return -dot(m, c) / Math.hypot(...c); };
  const out = [];
  for (const p of LATTICE) {
    const a = L ? p.idx[L.axis] : -1, inLayer = L && a >= L.lo && a <= L.hi, boundary = inLayer && (a === L.lo || a === L.hi) && !(a === 0 || a === 3);
    const bodies = !L ? ['rest'] : inLayer ? (boundary ? ['rest', 'layer'] : ['layer']) : ['rest'];
    for (const body of bodies) {
      const X = body === 'layer' ? mv(Q, p.X) : p.X, normals = body === 'layer' ? p.normals.map(n => mv(Q, n)) : p.normals;
      // (a boundary point lies on faces of both bodies; each copy is seen on the faces of its own body: those not
      // across the boundary plane)
      const facing = Math.max(...normals.map(n => seen(X, n)));
      if (!(facing > minFacing)) continue;
      const q = project(pose, X, W / 2, H / 2); if (!q) continue;
      out.push({ id: body === 'layer' && boundary ? `${p.id}@${turn.layer}` : p.id, base: p.id, idx: p.idx, body, layer: body === 'layer' ? turn.layer : null, at: [q[0] / W, q[1] / H], facing });
    }
  }
  return out;
}
// neighbouring points (one index apart, on a face they share, same body): the grid lines between them
export function latticeLinks(points) {
  const by = new Map(points.map(p => [p.id, p])), out = [];
  for (const p of points) for (let a = 0; a < 3; a++) {
    if (p.idx[a] >= 3) continue;
    const idx = p.idx.slice(); idx[a]++;
    const shares = [0, 1, 2].some(b => b !== a && (idx[b] === 0 || idx[b] === 3));
    if (!shares) continue;
    const base = idx.join(','), q = by.get(p.body === 'layer' && by.has(`${base}@${p.layer}`) ? `${base}@${p.layer}` : base);
    if (q && q.body === p.body) out.push([p, q]);
  }
  return out;
}
// the turn angle (degrees) that brings point `id` of the layer nearest the image point `at` (normalized)
export function angleTo(pose, { W, H, layer, id, at }) {
  const L = LAYERS[layer], base = LATTICE.find(p => p.id === id.split('@')[0]); if (!L || !base) return null;
  const err = deg => { const q = project(pose, mv(rodrigues(L.n.map(x => x * deg * Math.PI / 180)), base.X), W / 2, H / 2); return q ? Math.hypot(q[0] / W - at[0], (q[1] / H - at[1]) * H / W) : Infinity; };
  let best = 0, be = Infinity;
  for (let d = -180; d < 180; d += 2) { const e = err(d); if (e < be) { be = e; best = d; } }
  for (let s = 1; s > 0.05; s /= 2) for (const d of [best - s, best + s]) { const e = err(d); if (e < be) { be = e; best = d; } }
  return Math.round(best * 10) / 10;
}
