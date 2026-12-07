// Anchors for the cube's tilt, after tracking (offline, on the whole tracked path).
// Where two or more faces are seen well, the tracked pose is reliable: an anchor. Where one face fills the view and the
// others are thin, the big face's outline fixes the pose only up to its tilt: a square seen in perspective fits two
// tilts nearly as well, mirror images about the line of sight, and the tracker may follow the wrong one. Between two
// anchors close enough in time, the cube's rotation is expected near the rotation interpolated between them; there the
// big face is fitted again on its own (its refined outline from the tracker), and of its two tilts the one nearer that
// expectation is kept.
import { fitPose, faceFacing, interpPose } from './pose.js';
import { FACES } from './cube.js';

export let ANCHOR = { on: true, both: 0.4, minMatch: 0.55, big: 0.7, thin: 0.5, maxGap: 45, minTurn: 0.12 };
export const setAnchor = o => { ANCHOR = { ...ANCHOR, ...o }; };
const T3 = M => [0, 1, 2].map(i => [0, 1, 2].map(j => M[j][i]));
const mm = (A, B) => A.map(r => [0, 1, 2].map(j => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
const angle = (A, B) => { const M = mm(A, T3(B)), c = (M[0][0] + M[1][1] + M[2][2] - 1) / 2; return Math.acos(Math.max(-1, Math.min(1, c))); };

// path: [{ f, pose: { R, t, focal, W, H }, faces: { F: 4 × [x, y] normalized, in the face's own corner order }, m }]
// (as the tracker's path; W, H from size where the poses lack them); changes the poses in place; returns the frames changed
export function anchorTilt(path, o = ANCHOR, size = {}) {
  if (!o.on || !path.length) return [];
  path = [...path].sort((x, y) => x.f - y.f); // (a pass backwards lists them backwards)
  const fc = e => [...FACES].map(f => [f, faceFacing(e.pose, f)]).sort((a, b) => b[1] - a[1]);
  const anchors = path.filter(e => (e.m ?? 1) >= o.minMatch && fc(e)[1][1] >= o.both).map(e => ({ f: e.f, R: e.pose.R, t: e.pose.t, focal: e.pose.focal }));
  const changed = [];
  for (const e of path) {
    const s = fc(e), big = s[0][0];
    if (s[0][1] < o.big || s[1][1] >= o.thin || !e.faces?.[big]) continue;
    let a = null, b = null; for (const x of anchors) { if (x.f < e.f) a = x; else if (x.f > e.f) { b = x; break; } }
    if (!a || !b || e.f - a.f > o.maxGap || b.f - e.f > o.maxGap) continue;
    const ip = interpPose(anchors, e.f); if (!ip) continue;
    const W = e.pose.W ?? size.W, H = e.pose.H ?? size.H;
    const fit = fitPose([{ face: big, corners: e.faces[big] }], { W, H, focal: e.pose.focal, init: { R: ip.R, t: e.pose.t } });
    if (!fit) continue;
    // keep the tracker's pose unless the refit chose the other tilt (clearly nearer the anchors than the tracker's)
    if (angle(fit.R, e.pose.R) < o.minTurn || angle(fit.R, ip.R) >= angle(e.pose.R, ip.R)) continue;
    e.pose = { ...e.pose, R: fit.R, t: fit.t };
    changed.push(e.f);
  }
  return changed;
}
