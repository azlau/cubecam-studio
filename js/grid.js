// Grid lines and crossings of one face, found in the image.
// On a stickerless cube (and a stickered one) the tiles of a face are separated by grooves: thin dark lines, visible
// even between two tiles of the same color. Where four tiles meet, their rounded corners leave a dark diamond: the grid
// crossing. Annotators place faces by these; here they are found from a rough outline of the face (4 corners, e.g.
// where the tracker's pose puts them): each of the face's 4 inner grid lines is searched for across its own direction
// (the darkest thin line near where the outline puts it), fitted as a straight line (straight in the image too: a
// face is flat and a pinhole camera keeps lines straight), and the lines' crossings give the face's 4 inner crossings.
// Those fix the face's perspective (a homography), and with it the outline: refined corners.
export let GRID = { search: 0.22, side: 0.14, samples: 14, minRidge: 6, minPts: 5, trim: 1.5, maxMove: 0.3, iters: 2, step: 1.5, ridgeW: 2, stepW: 0.5, outline: true };
export const setGrid = o => { GRID = { ...GRID, ...o }; };

export function homography(src, dst) { // 4 point pairs → 3×3 (h33 = 1)
  const A = [], b = [];
  for (let i = 0; i < 4; i++) { const [x, y] = src[i], [u, v] = dst[i]; A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u); A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v); }
  for (let c = 0; c < 8; c++) { let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r; [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]]; if (Math.abs(A[c][c]) < 1e-12) return null; for (let r = 0; r < 8; r++) if (r !== c) { const k = A[r][c] / A[c][c]; for (let j = c; j < 8; j++) A[r][j] -= k * A[c][j]; b[r] -= k * b[c]; } }
  const h = b.map((v, i) => v / A[i][i]); return [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1]];
}
export const hApply = (M, [x, y]) => { const w = M[2][0] * x + M[2][1] * y + M[2][2]; return [(M[0][0] * x + M[0][1] * y + M[0][2]) / w, (M[1][0] * x + M[1][1] * y + M[1][2]) / w]; };
export const UNIT = [[0, 0], [1, 0], [1, 1], [0, 1]];
// the 16 grid points of a face in its own coordinates (0 … 1): the 4 corners, the 8 points where grooves meet the
// outline, and the 4 inner crossings (the last 4)
export const GRID16 = [0, 1 / 3, 2 / 3, 1].flatMap(v => [0, 1 / 3, 2 / 3, 1].map(u => [u, v]));
export const INNER = [[1 / 3, 1 / 3], [2 / 3, 1 / 3], [2 / 3, 2 / 3], [1 / 3, 2 / 3]];
// The grid points of a labelled face or part of one (rows × cols cells; i runs along its first side, 0 … cols, j along
// the second, 0 … rows): every point is a label. Where the corners' perspective puts it, unless a person moved it:
// grid = { "i,j": [x, y] } (same coordinates as the corners). Row by row, j then i.
export function labelGrid(corners, rows = 3, cols = 3, grid = null) {
  const H = homography(UNIT, corners), out = [];
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    const m = grid?.[`${i},${j}`], c = (i === 0 || i === cols) && (j === 0 || j === rows);
    out.push({ i, j, key: `${i},${j}`, corner: c, moved: !!m && !c, at: m && !c ? m : H ? hApply(H, [i / cols, j / rows]) : corners[0] });
  }
  return out;
}

// luminance (0 … 255), bilinear
function lumAt(rgba, w, h, x, y) {
  if (!(x >= 0 && y >= 0 && x < w - 1 && y < h - 1)) return NaN;
  const ix = x | 0, iy = y | 0, fx = x - ix, fy = y - iy, o = (iy * w + ix) * 4;
  const L = j => 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
  return (L(o) * (1 - fx) + L(o + 4) * fx) * (1 - fy) + (L(o + 4 * w) * (1 - fx) + L(o + 4 * w + 4) * fx) * fy;
}

function rgbAt(rgba, w, h, x1, y1, x2, y2) { // mean color at two points (nearest pixel)
  const P = (x, y) => { x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= w || y >= h) return null; const o = (y * w + x) * 4; return [rgba[o], rgba[o + 1], rgba[o + 2]]; };
  const a = P(x1, y1), b = P(x2, y2); if (!a || !b) return [NaN, NaN, NaN]; return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
}
// one inner line of the face: u = const (dir 0) or v = const (dir 1); returns a fitted image line { p, d } (a point and
// a unit direction) or null, and the found points
function findLine(rgba, w, h, Hm, k, dir, o) {
  const pts = [];
  for (let i = 0; i < o.samples; i++) {
    const t = 0.06 + 0.88 * (i + 0.5) / o.samples;
    if (Math.abs(t - 1 / 3) < 0.05 || Math.abs(t - 2 / 3) < 0.05) continue; // the crossings themselves: a dark diamond, not a line
    const at = (a, b) => hApply(Hm, dir ? [b, a] : [a, b]); // a: across the line (u for dir 0), b: along it
    const P = at(k, t), A = at(k, t - 0.02), B = at(k, t + 0.02), C = at(k + 1 / 3, t);
    let dx = B[0] - A[0], dy = B[1] - A[1]; const n = Math.hypot(dx, dy); if (!n) continue; dx /= n; dy /= n;
    const nx = -dy, ny = dx, cell = Math.hypot(C[0] - P[0], C[1] - P[1]); if (cell < 6) continue;
    const R = o.search * cell, d = Math.max(1.5, o.side * cell), st = Math.max(0.5, cell / 80);
    let best = -Infinity, bs = 0;
    for (let s = -R; s <= R; s += st) {
      const x = P[0] + s * nx, y = P[1] + s * ny;
      const c = (lumAt(rgba, w, h, x, y) * 2 + lumAt(rgba, w, h, x - 0.7 * nx, y - 0.7 * ny) + lumAt(rgba, w, h, x + 0.7 * nx, y + 0.7 * ny)) / 4;
      const l = lumAt(rgba, w, h, x - d * nx, y - d * ny), r = lumAt(rgba, w, h, x + d * nx, y + d * ny);
      // a groove between tiles: darker than the tiles on both sides; between two colors, at this size, mostly a step
      // from one color to the other (the groove is a pixel or two)
      const a = rgbAt(rgba, w, h, x - o.step * nx, y - o.step * ny, x - 2 * o.step * nx, y - 2 * o.step * ny), b = rgbAt(rgba, w, h, x + o.step * nx, y + o.step * ny, x + 2 * o.step * nx, y + 2 * o.step * ny);
      const v = Math.max(0, Math.min(l, r) - c) * o.ridgeW + Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * o.stepW;
      if (v > best) { best = v; bs = s; }
    }
    if (best >= o.minRidge) pts.push({ x: P[0] + bs * nx, y: P[1] + bs * ny, wt: best });
  }
  if (pts.length < o.minPts) return { line: null, pts };
  let use = pts, line = null;
  for (let it = 0; it < 3; it++) {
    line = fitLine(use); if (!line) break;
    const res = pts.map(q => Math.abs((q.x - line.p[0]) * -line.d[1] + (q.y - line.p[1]) * line.d[0]));
    const med = [...res].sort((a, b) => a - b)[res.length >> 1], lim = Math.max(1, o.trim * 1.4826 * med * 2);
    const nu = pts.filter((_, i) => res[i] <= lim); if (nu.length < o.minPts || nu.length === use.length) break; use = nu;
  }
  return { line, pts };
}
function fitLine(P) { // weighted total least squares
  let sw = 0, mx = 0, my = 0; for (const q of P) { sw += q.wt; mx += q.wt * q.x; my += q.wt * q.y; } if (!sw) return null; mx /= sw; my /= sw;
  let a = 0, b = 0, c = 0; for (const q of P) { const x = q.x - mx, y = q.y - my; a += q.wt * x * x; b += q.wt * x * y; c += q.wt * y * y; }
  const th = 0.5 * Math.atan2(2 * b, a - c); return { p: [mx, my], d: [Math.cos(th), Math.sin(th)] };
}
function meet(L1, L2) {
  const [x1, y1] = L1.p, [a1, b1] = L1.d, [x2, y2] = L2.p, [a2, b2] = L2.d, den = a1 * b2 - b1 * a2;
  if (Math.abs(den) < 1e-6) return null; const t = ((x2 - x1) * b2 - (y2 - y1) * a2) / den; return [x1 + t * a1, y1 + t * b1];
}

// From a rough outline (4 corners in px, in the face's own order) to the face's grid found in the image:
// { lines (4, null where not found), inner (the 4 crossings, null unless all 4 lines were found), corners (the outline
// through those crossings, or null), moved (how far, in cells, the crossings moved from where the rough outline put them) }
export function findGrid(rgba, w, h, corners, opts = {}) {
  const o = { ...GRID, ...opts }; let r = null, c = corners;
  for (let i = 0; i < o.iters; i++) { const r2 = findGrid1(rgba, w, h, c, o); if (!r2?.corners) return r || r2; r = r2; c = r2.corners; }
  if (r) { const Hinv = homography(corners, UNIT); r.moved = Math.max(...r.inner.map((p, i) => { const g = hApply(Hinv, p); return 3 * Math.hypot(g[0] - INNER[i][0], g[1] - INNER[i][1]); })); }
  return r;
}
function findGrid1(rgba, w, h, corners, o) {
  const Hm = homography(UNIT, corners); if (!Hm) return null;
  const K = o.outline ? [0, 1 / 3, 2 / 3, 1] : [1 / 3, 2 / 3];
  const fu = K.map(k => findLine(rgba, w, h, Hm, k, 0, o)), fv = K.map(k => findLine(rgba, w, h, Hm, k, 1, o));
  const out = { lines: [...fu, ...fv].map(f => f.line), pts: [...fu, ...fv].map(f => f.pts), inner: null, corners: null, moved: null };
  const src = [], dst = [];
  K.forEach((u, i) => K.forEach((v, j) => { const a = fu[i].line, b = fv[j].line; if (!a || !b) return; const p = meet(a, b); if (p) { src.push([u, v]); dst.push(p); } }));
  if (fu.filter(f => f.line).length < 2 || fv.filter(f => f.line).length < 2 || src.length < 4) return out;
  const Hf = homographyLS(src, dst); if (!Hf) return out;
  const X = INNER.map(p => hApply(Hf, p));
  const Hinv = homography(corners, UNIT); out.moved = Math.max(...X.map((p, i) => { const g = hApply(Hinv, p); return 3 * Math.hypot(g[0] - INNER[i][0], g[1] - INNER[i][1]); }));
  if (!(out.moved <= o.maxMove)) return out; // (a crossing far off: a neighbouring groove or an edge, not this one)
  out.inner = X; out.corners = UNIT.map(p => hApply(Hf, p));
  return out;
}
// least squares homography (h33 = 1) from n ≥ 4 point pairs
export function homographyLS(src, dst) {
  if (src.length === 4) return homography(src, dst);
  const N = Array.from({ length: 8 }, () => new Float64Array(9));
  const add = (r, b) => { for (let i = 0; i < 8; i++) { for (let j = 0; j < 8; j++) N[i][j] += r[i] * r[j]; N[i][8] += r[i] * b; } };
  src.forEach(([x, y], k) => { const [u, v] = dst[k]; add([x, y, 1, 0, 0, 0, -u * x, -u * y], u); add([0, 0, 0, x, y, 1, -v * x, -v * y], v); });
  for (let c = 0; c < 8; c++) { let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(N[r][c]) > Math.abs(N[p][c])) p = r; [N[c], N[p]] = [N[p], N[c]]; if (Math.abs(N[c][c]) < 1e-12) return null; for (let r = 0; r < 8; r++) if (r !== c) { const k = N[r][c] / N[c][c]; for (let j = c; j < 9; j++) N[r][j] -= k * N[c][j]; } }
  const h = N.map((r, i) => r[8] / r[i]); return [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1]];
}
