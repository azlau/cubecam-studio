// Face tracker: follows one planar cube face from frame to frame.
// Feature points inside the face are tracked with pyramidal Lucas-Kanade optical flow (checked forwards and
// backwards), a homography is fitted to them with RANSAC, and the face corners are moved with it.
// Pure functions on grayscale images; no DOM access.

/* ---------- images ---------- */
export function toGray(rgba, w, h) {
  const g = new Float32Array(w * h);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
  return g;
}
function half(img, w, h) {
  const w2 = w >> 1, h2 = h >> 1, out = new Float32Array(w2 * h2);
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
    const i = 2 * y * w + 2 * x;
    out[y * w2 + x] = (img[i] + img[i + 1] + img[i + w] + img[i + w + 1]) * 0.25;
  }
  return { img: out, w: w2, h: h2 };
}
function grads(L) {
  const { img, w, h } = L, gx = new Float32Array(w * h), gy = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    // Scharr operator: accurate gradient directions for small windows
    gx[i] = (3 * (img[i - w + 1] - img[i - w - 1]) + 10 * (img[i + 1] - img[i - 1]) + 3 * (img[i + w + 1] - img[i + w - 1])) / 32;
    gy[i] = (3 * (img[i + w - 1] - img[i - w - 1]) + 10 * (img[i + w] - img[i - w]) + 3 * (img[i + w + 1] - img[i - w + 1])) / 32;
  }
  L.gx = gx; L.gy = gy; return L;
}
export function pyramid(gray, w, h, levels = 4) {
  const P = [grads({ img: gray, w, h })];
  while (P.length < levels && P.at(-1).w >= 40 && P.at(-1).h >= 40) P.push(grads(half(P.at(-1).img, P.at(-1).w, P.at(-1).h)));
  return P;
}
function bil(img, w, h, x, y) {
  if (x < 0) x = 0; else if (x > w - 1.001) x = w - 1.001;
  if (y < 0) y = 0; else if (y > h - 1.001) y = h - 1.001;
  const x0 = x | 0, y0 = y | 0, ax = x - x0, ay = y - y0, i = y0 * w + x0;
  return (img[i] * (1 - ax) + img[i + 1] * ax) * (1 - ay) + (img[i + w] * (1 - ax) + img[i + w + 1] * ax) * ay;
}

/* ---------- features ---------- */
function inPoly(x, y, q) {
  let inside = false;
  for (let i = 0, j = 3; i < 4; j = i++) {
    const [xi, yi] = q[i], [xj, yj] = q[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// Shi-Tomasi corners inside quad q (pixel coordinates): sticker corners and the dark gaps between stickers.
export function goodFeatures(L, q, { max = 90, minDist = 5, win = 3 } = {}) {
  const { w, h, gx, gy } = L, cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
  const qi = q.map(([x, y]) => [cx + (x - cx) * 0.94, cy + (y - cy) * 0.94]); // stay off the silhouette edge
  const xs = qi.map(p => p[0]), ys = qi.map(p => p[1]);
  const x0 = Math.max(win + 1, Math.floor(Math.min(...xs))), x1 = Math.min(w - win - 2, Math.ceil(Math.max(...xs)));
  const y0 = Math.max(win + 1, Math.floor(Math.min(...ys))), y1 = Math.min(h - win - 2, Math.ceil(Math.max(...ys)));
  const step = Math.max(1, Math.round(Math.sqrt((x1 - x0) * (y1 - y0) / 2500)));
  const cand = [];
  for (let y = y0; y <= y1; y += step) for (let x = x0; x <= x1; x += step) {
    if (!inPoly(x, y, qi)) continue;
    let a = 0, b = 0, c = 0;
    for (let dy = -win; dy <= win; dy++) for (let dx = -win; dx <= win; dx++) {
      const i = (y + dy) * w + x + dx, u = gx[i], v = gy[i]; a += u * u; b += u * v; c += v * v;
    }
    const e = (a + c) / 2 - Math.sqrt(((a - c) / 2) ** 2 + b * b); // smaller eigenvalue
    if (e > 0) cand.push([x, y, e]);
  }
  if (!cand.length) return [];
  cand.sort((p, r) => r[2] - p[2]);
  const thr = cand[0][2] * 0.02, out = [], md2 = minDist * minDist;
  for (const p of cand) {
    if (p[2] < thr) break;
    if (out.every(o => (o[0] - p[0]) ** 2 + (o[1] - p[1]) ** 2 >= md2)) out.push([p[0], p[1]]);
    if (out.length >= max) break;
  }
  return out;
}

/* ---------- Lucas-Kanade ---------- */
export function lk(P0, P1, x, y, { win = 7, iters = 25, eps = 0.01 } = {}) {
  let dx = 0, dy = 0;
  const n = (2 * win + 1) ** 2, T = new Float32Array(n), GX = new Float32Array(n), GY = new Float32Array(n);
  for (let l = P0.length - 1; l >= 0; l--) {
    const A = P0[l], B = P1[l], s = 1 / (1 << l), px = x * s, py = y * s;
    if (l < P0.length - 1) { dx *= 2; dy *= 2; }
    let a = 0, b = 0, c = 0, k = 0;
    for (let j = -win; j <= win; j++) for (let i = -win; i <= win; i++, k++) {
      T[k] = bil(A.img, A.w, A.h, px + i, py + j);
      const u = GX[k] = bil(A.gx, A.w, A.h, px + i, py + j), v = GY[k] = bil(A.gy, A.w, A.h, px + i, py + j);
      a += u * u; b += u * v; c += v * v;
    }
    const det = a * c - b * b;
    if (det < 1e-6 * n * n || (a + c) / 2 - Math.sqrt(((a - c) / 2) ** 2 + b * b) < 1e-3 * n) return null;
    for (let it = 0; it < iters; it++) {
      let ex = 0, ey = 0; k = 0;
      for (let j = -win; j <= win; j++) for (let i = -win; i <= win; i++, k++) {
        const d = T[k] - bil(B.img, B.w, B.h, px + dx + i, py + dy + j);
        ex += d * GX[k]; ey += d * GY[k];
      }
      const ux = (c * ex - b * ey) / det, uy = (a * ey - b * ex) / det;
      dx += ux; dy += uy;
      if (ux * ux + uy * uy < eps * eps) break;
    }
  }
  const nx = x + dx, ny = y + dy, W = P0[0].w, H = P0[0].h;
  return nx < 0 || ny < 0 || nx > W - 1 || ny > H - 1 ? null : [nx, ny];
}

/* ---------- homography ---------- */
function solve(M, v) { // Gaussian elimination with partial pivoting, n x n
  const n = v.length;
  for (let i = 0; i < n; i++) {
    let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r;
    if (Math.abs(M[p][i]) < 1e-12) return null;
    [M[i], M[p]] = [M[p], M[i]]; [v[i], v[p]] = [v[p], v[i]];
    for (let r = i + 1; r < n; r++) { const f = M[r][i] / M[i][i]; for (let c = i; c < n; c++) M[r][c] -= f * M[i][c]; v[r] -= f * v[i]; }
  }
  const x = new Array(n);
  for (let i = n - 1; i >= 0; i--) { let s = v[i]; for (let c = i + 1; c < n; c++) s -= M[i][c] * x[c]; x[i] = s / M[i][i]; }
  return x;
}
function normT(pts) {
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const d = pts.reduce((s, p) => s + Math.hypot(p[0] - cx, p[1] - cy), 0) / pts.length || 1, k = Math.SQRT2 / d;
  return { f: p => [(p[0] - cx) * k, (p[1] - cy) * k], cx, cy, k };
}
// Least-squares homography (h33 = 1) mapping src -> dst, with Hartley normalization.
export function fitHomography(src, dst) {
  if (src.length < 4) return null;
  const ns = normT(src), nd = normT(dst), M = Array.from({ length: 8 }, () => new Array(8).fill(0)), v = new Array(8).fill(0);
  for (let i = 0; i < src.length; i++) {
    const [x, y] = ns.f(src[i]), [u, w] = nd.f(dst[i]);
    const rows = [[x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -w * x, -w * y, w]];
    for (const r of rows) for (let a = 0; a < 8; a++) { v[a] += r[a] * r[8]; for (let b = 0; b < 8; b++) M[a][b] += r[a] * r[b]; }
  }
  const h = solve(M, v); if (!h) return null;
  // undo normalization: H = Td^-1 * Hn * Ts
  const Hn = [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1]];
  const Ts = [[ns.k, 0, -ns.k * ns.cx], [0, ns.k, -ns.k * ns.cy], [0, 0, 1]], Tdi = [[1 / nd.k, 0, nd.cx], [0, 1 / nd.k, nd.cy], [0, 0, 1]];
  const mul = (A, B) => A.map(r => [0, 1, 2].map(j => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
  const H = mul(Tdi, mul(Hn, Ts)), s = H[2][2];
  return Math.abs(s) < 1e-12 ? null : H.map(r => r.map(e => e / s));
}
export const applyH = (H, [x, y]) => { const w = H[2][0] * x + H[2][1] * y + H[2][2]; return [(H[0][0] * x + H[0][1] * y + H[0][2]) / w, (H[1][0] * x + H[1][1] * y + H[1][2]) / w]; };
function area3(a, b, c) { return Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2; }
export function ransacHomography(src, dst, { iters = 250, thr = 1.5, rand = Math.random } = {}) {
  const n = src.length; if (n < 6) return null;
  let best = null, bestIn = [];
  for (let it = 0; it < iters; it++) {
    const ids = new Set(); while (ids.size < 4) ids.add((rand() * n) | 0);
    const I = [...ids], S = I.map(i => src[i]);
    if (Math.min(area3(S[0], S[1], S[2]), area3(S[0], S[1], S[3]), area3(S[0], S[2], S[3]), area3(S[1], S[2], S[3])) < 4) continue;
    const H = fitHomography(S, I.map(i => dst[i])); if (!H) continue;
    const inl = []; for (let i = 0; i < n; i++) { const p = applyH(H, src[i]); if (Math.hypot(p[0] - dst[i][0], p[1] - dst[i][1]) < thr) inl.push(i); }
    if (inl.length > bestIn.length) { best = H; bestIn = inl; if (inl.length > 0.9 * n) break; }
  }
  if (!best || bestIn.length < 6) return null;
  // refit on all inliers, then once more on the refit's inliers
  let H = fitHomography(bestIn.map(i => src[i]), bestIn.map(i => dst[i])) || best;
  const inl = []; for (let i = 0; i < n; i++) { const p = applyH(H, src[i]); if (Math.hypot(p[0] - dst[i][0], p[1] - dst[i][1]) < thr) inl.push(i); }
  if (inl.length >= 6) H = fitHomography(inl.map(i => src[i]), inl.map(i => dst[i])) || H;
  return { H, inliers: inl.length, total: n };
}

/* ---------- one tracking step ---------- */
// Moves the quad q (pixel coords, [TL, TR, BR, BL]) from pyramid P0 to P1. Returns null when the face is lost.
export function trackStep(P0, P1, q, opts = {}) {
  const pts = goodFeatures(P0[0], q, opts);
  if (pts.length < 10) return { lost: 'too few features', features: pts.length };
  const src = [], dst = [];
  for (const p of pts) {
    const f = lk(P0, P1, p[0], p[1]); if (!f) continue;
    const b = lk(P1, P0, f[0], f[1]); if (!b) continue;
    if (Math.hypot(b[0] - p[0], b[1] - p[1]) > 0.8) continue; // forward-backward check
    src.push(p); dst.push(f);
  }
  if (src.length < 8) return { lost: 'motion could not be followed', features: pts.length, tracked: src.length };
  const r = ransacHomography(src, dst, opts);
  if (!r || r.inliers < 8 || r.inliers < 0.45 * src.length) return { lost: 'motion is inconsistent (covered or blurred)', features: pts.length, tracked: src.length, inliers: r?.inliers || 0 };
  const nq = q.map(p => applyH(r.H, p));
  return { q: nq, features: pts.length, tracked: src.length, inliers: r.inliers };
}

// Is q a plausible face outline: convex, clockwise, not tiny, not far outside the image?
export function quadOk(q, w, h) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4], z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (!sign) sign = Math.sign(z); else if (Math.sign(z) !== sign) return false;
  }
  const ar = Math.abs(q.reduce((s, p, i) => { const n = q[(i + 1) % 4]; return s + p[0] * n[1] - n[0] * p[1]; }, 0)) / 2;
  if (ar < 0.0015 * w * h) return false;
  return q.every(([x, y]) => x > -0.08 * w && x < 1.08 * w && y > -0.08 * h && y < 1.08 * h);
}

/* ---------- drift-free refinement against the starting keyframe ---------- */
// The face is planar, so the image of the face at the starting keyframe, unwarped to a square, should look the same
// in every later frame once that frame is unwarped with the right homography. Aligning the two (inverse-compositional
// Lucas-Kanade on all 8 homography parameters, with lighting normalization and robust weights against fingers and
// glare) removes the drift that frame-to-frame tracking accumulates, and its match score says when to stop.
const SQ = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
function blur3(a, S) {
  const o = new Float32Array(a.length);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let s = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < S && Y < S) { const v = a[Y * S + X]; if (v === v) { s += v; n++; } } }
    o[y * S + x] = n ? s / n : NaN;
  }
  return o;
}
function sampleSquare(L, Hm, S, inset, out) {
  for (let j = 0, k = 0; j < S; j++) for (let i = 0; i < S; i++, k++) {
    const x = inset * (2 * (i + 0.5) / S - 1), y = inset * (2 * (j + 0.5) / S - 1), [u, v] = applyH(Hm, [x, y]);
    out[k] = u < 0 || v < 0 || u > L.w - 1 || v > L.h - 1 ? NaN : bil(L.img, L.w, L.h, u, v);
  }
  return out;
}
export function makeTemplate(L, q, { S = 112, inset = 0.96 } = {}) {
  const Hm = fitHomography(SQ, q), T = blur3(sampleSquare(L, Hm, S, inset, new Float32Array(S * S)), S);
  const n = S * S, step = 2 * inset / S, SD = Array.from({ length: 8 }, () => new Float32Array(n)), ok = new Uint8Array(n);
  let m = 0, c = 0;
  for (let k = 0; k < n; k++) if (T[k] === T[k]) { m += T[k]; c++; }
  m /= c || 1; let sd = 0;
  for (let k = 0; k < n; k++) if (T[k] === T[k]) sd += (T[k] - m) ** 2;
  sd = Math.sqrt(sd / (c || 1)) || 1;
  for (let j = 1; j < S - 1; j++) for (let i = 1; i < S - 1; i++) {
    const k = j * S + i, tx = (T[k + 1] - T[k - 1]) / (2 * step), ty = (T[k + S] - T[k - S]) / (2 * step);
    if (!(tx === tx && ty === ty && T[k] === T[k])) continue;
    const x = inset * (2 * (i + 0.5) / S - 1), y = inset * (2 * (j + 0.5) / S - 1);
    const J = [tx * x, ty * x, tx * y, ty * y, tx, ty, -tx * x * x - ty * x * y, -tx * x * y - ty * y * y];
    for (let p = 0; p < 8; p++) SD[p][k] = J[p];
    ok[k] = 1;
  }
  const cell = new Uint8Array(n); // which sticker each template pixel belongs to
  for (let j = 0, k = 0; j < S; j++) for (let i = 0; i < S; i++, k++) cell[k] = Math.min(2, (j * 3 / S) | 0) * 3 + Math.min(2, (i * 3 / S) | 0);
  return { S, inset, T, SD, ok, mean: m, sd, cell };
}
function quickMedian(a, n) { // median of the first n values (modifies a)
  let lo = 0, hi = n - 1; const k = n >> 1;
  while (lo < hi) {
    const piv = a[(lo + hi) >> 1]; let i = lo, j = hi;
    while (i <= j) { while (a[i] < piv) i++; while (a[j] > piv) j--; if (i <= j) { const t = a[i]; a[i] = a[j]; a[j] = t; i++; j--; } }
    if (k <= j) hi = j; else if (k >= i) lo = i; else break;
  }
  return a[k];
}
// Refines quad q in image L against template tpl. Returns { q, ncc, cells } (cells: per-sticker mismatch, 0 = identical).
export function align(tpl, L, q, { iters = 20 } = {}) {
  const { S, inset, T, SD, ok, mean: mT, sd: sT, cell } = tpl, n = S * S;
  let Hm = fitHomography(SQ, q); if (!Hm) return null;
  const Wv = new Float32Array(n), E = new Float32Array(n), A = new Float32Array(n), Wt = new Float32Array(n).fill(1);
  let e2 = null;
  for (let it = 0; it < iters; it++) {
    const Wb = blur3(sampleSquare(L, Hm, S, inset, Wv), S);
    // lighting normalization (gain and offset), using only pixels that matched in the previous iteration
    let sw = 0, swW = 0, swT = 0, c = 0;
    for (let k = 0; k < n; k++) if (ok[k] && Wb[k] === Wb[k]) { c++; const w = Wt[k]; sw += w; swW += w * Wb[k]; swT += w * T[k]; }
    if (c < n * 0.5 || sw < n * 0.2) return null;
    const m = swW / sw, mt = swT / sw; let vW = 0, vT = 0;
    for (let k = 0; k < n; k++) if (ok[k] && Wb[k] === Wb[k]) { const w = Wt[k]; vW += w * (Wb[k] - m) ** 2; vT += w * (T[k] - mt) ** 2; }
    const gain = Math.sqrt(vT / Math.max(1e-6, vW)) || 1;
    let na = 0;
    for (let k = 0; k < n; k++) { if (ok[k] && Wb[k] === Wb[k]) { E[k] = (Wb[k] - m) * gain - (T[k] - mt); A[na++] = Math.abs(E[k]); } else E[k] = NaN; }
    // Tukey threshold: never below the template's contrast, or the sticker edges (large errors while slightly off,
    // and the only thing that pins the position down) get thrown out with the fingers and the fit stops short
    const sigma = Math.max(2, 1.4826 * quickMedian(A, na)), cT = Math.max(4.685 * sigma, sT);
    // stickers that clearly do not match (a finger or hand over them) are left out whole
    const cE = new Float64Array(9), cN = new Float64Array(9);
    for (let k = 0; k < n; k++) { const e = E[k]; if (e === e) { cE[cell[k]] += Math.abs(e); cN[cell[k]]++; } }
    const cm = Array.from(cE, (v, c) => cN[c] ? v / cN[c] / sT : 0), med = cm.slice().sort((x, y) => x - y)[4];
    const out = cm.map(v => v > Math.max(0.6, 2.5 * med));
    const Hs = Array.from({ length: 8 }, () => new Array(8).fill(0)), b = new Array(8).fill(0);
    for (let k = 0; k < n; k++) {
      const e = E[k]; if (e !== e) continue;
      if (out[cell[k]]) { Wt[k] = 0; continue; }
      const r = e / cT, w = Wt[k] = Math.abs(r) < 1 ? (1 - r * r) ** 2 : 0; // Tukey: fingers and glare get no say
      if (!w) continue;
      for (let p = 0; p < 8; p++) { const sp = SD[p][k] * w; b[p] += sp * e; for (let r = p; r < 8; r++) Hs[p][r] += sp * SD[r][k]; }
    }
    for (let p = 0; p < 8; p++) for (let r = 0; r < p; r++) Hs[p][r] = Hs[r][p];
    const d = solve(Hs, b); if (!d) return null;
    const D = [[1 + d[0], d[2], d[4]], [d[1], 1 + d[3], d[5]], [d[6], d[7], 1]];
    const det = D[0][0] * (D[1][1] * D[2][2] - D[1][2] * D[2][1]) - D[0][1] * (D[1][0] * D[2][2] - D[1][2] * D[2][0]) + D[0][2] * (D[1][0] * D[2][1] - D[1][1] * D[2][0]);
    if (Math.abs(det) < 1e-9) return null;
    const inv = [ // adjugate / det
      [(D[1][1] * D[2][2] - D[1][2] * D[2][1]) / det, (D[0][2] * D[2][1] - D[0][1] * D[2][2]) / det, (D[0][1] * D[1][2] - D[0][2] * D[1][1]) / det],
      [(D[1][2] * D[2][0] - D[1][0] * D[2][2]) / det, (D[0][0] * D[2][2] - D[0][2] * D[2][0]) / det, (D[0][2] * D[1][0] - D[0][0] * D[1][2]) / det],
      [(D[1][0] * D[2][1] - D[1][1] * D[2][0]) / det, (D[0][1] * D[2][0] - D[0][0] * D[2][1]) / det, (D[0][0] * D[1][1] - D[0][1] * D[1][0]) / det]];
    Hm = Hm.map(r => [0, 1, 2].map(j => r[0] * inv[0][j] + r[1] * inv[1][j] + r[2] * inv[2][j]));
    const shift = SQ.reduce((s, p) => { const a = applyH(D, p); return Math.max(s, Math.hypot(a[0] - p[0], a[1] - p[1])); }, 0);
    if (shift * Math.max(...q.map((p, i) => Math.hypot(p[0] - q[(i + 2) % 4][0], p[1] - q[(i + 2) % 4][1]))) / 2 < 0.01) { e2 = it; break; }
  }
  // final match quality
  const Wb = blur3(sampleSquare(L, Hm, S, inset, Wv), S);
  // match quality over the pixels that still agree with the template (a hand over part of the face does not count
  // against it), and how much of the face that is
  let sw = 0, st = 0, sww = 0, stt = 0, swt = 0, c = 0, all = 0;
  const cellE = new Array(9).fill(0), cellN = new Array(9).fill(0);
  for (let k = 0; k < n; k++) if (ok[k] && Wb[k] === Wb[k]) { all++; if (!(Wt[k] > 0)) continue; const w = Wb[k], t = T[k]; sw += w; st += t; sww += w * w; stt += t * t; swt += w * t; c++; }
  if (all < n * 0.5 || c < 50) return null;
  const mw = sw / c, mt = st / c, vw = sww / c - mw * mw, vt = stt / c - mt * mt, ncc = (swt / c - mw * mt) / Math.sqrt(Math.max(1e-6, vw * vt));
  const g = Math.sqrt(Math.max(1e-6, vt / Math.max(1e-6, vw)));
  for (let j = 0, k = 0; j < S; j++) for (let i = 0; i < S; i++, k++) {
    if (!ok[k] || Wb[k] !== Wb[k]) continue;
    const cell = Math.min(2, (j * 3 / S) | 0) * 3 + Math.min(2, (i * 3 / S) | 0);
    cellE[cell] += Math.abs((Wb[k] - mw) * g - (T[k] - mt)); cellN[cell]++;
  }
  return { q: SQ.map(p => applyH(Hm, p)), ncc, visible: c / all, cells: cellE.map((e, i) => cellN[i] ? e / cellN[i] / Math.sqrt(Math.max(1e-6, vt)) : 1), iters: e2 ?? iters };
}

// Shape of a face outline: area, shortest side, and foreshortening (shortest side over longest).
export function quadShape(q) {
  const sides = q.map((p, i) => Math.hypot(q[(i + 1) % 4][0] - p[0], q[(i + 1) % 4][1] - p[1]));
  const area = Math.abs(q.reduce((s, p, i) => { const n = q[(i + 1) % 4]; return s + p[0] * n[1] - n[0] * p[1]; }, 0)) / 2;
  return { area, minSide: Math.min(...sides), ratio: Math.min(...sides) / Math.max(...sides) };
}

// How differently shaped two outlines are, ignoring position, size and rotation: the largest change of a corner angle
// (radians) or of a side's share of the perimeter (log ratio).
function distortion(q0, q1) {
  const info = q => {
    const sides = q.map((p, i) => Math.hypot(q[(i + 1) % 4][0] - p[0], q[(i + 1) % 4][1] - p[1])), per = sides.reduce((s, x) => s + x, 0);
    const ang = q.map((p, i) => { const a = q[(i + 3) % 4], c = q[(i + 1) % 4]; return Math.atan2(Math.abs((a[0] - p[0]) * (c[1] - p[1]) - (a[1] - p[1]) * (c[0] - p[0])), (a[0] - p[0]) * (c[0] - p[0]) + (a[1] - p[1]) * (c[1] - p[1])); });
    return { sides: sides.map(x => x / per), ang };
  };
  const A = info(q0), B = info(q1);
  return Math.max(...A.ang.map((x, i) => Math.abs(x - B.ang[i])), ...A.sides.map((x, i) => Math.abs(Math.log(B.sides[i] / x))));
}

// Follows one face through consecutive frames. Construct with the pyramid and quad of a verified frame, then call
// step() with each next frame's pyramid. Returns { q, ncc, cells } or { lost: reason }.
// The appearance template comes from the starting frame. When the face has since grown, shrunk or turned a lot it is
// rebuilt from the current frame (only after a confident match), so the template always looks like what is on screen.
// Tracking stops when the face is too small or seen too edge-on to place its corners well.
export class FaceTracker {
  constructor(P, q, { minNcc = 0.7, minVisible = 0.5, minSide = 14, minRatio = 0.28 } = {}) {
    Object.assign(this, { P, q, minNcc, minVisible, minSide, minRatio, prev: null, refreshed: 0 });
    this.setTemplate(P, q);
  }
  setTemplate(P, q) { this.tpl = makeTemplate(P[0], q); this.tplShape = quadShape(q); this.tplQ = q; }
  step(P1) {
    const k = trackStep(this.P, P1, this.q);
    // predictor: frame-to-frame flow, or constant velocity when flow fails
    const guess = k.q || (this.prev ? this.q.map((p, i) => [2 * p[0] - this.prev[i][0], 2 * p[1] - this.prev[i][1]]) : this.q);
    const a = align(this.tpl, P1[0], guess);
    if (!a) return { lost: k.lost || 'face left the image' };
    if (a.ncc < this.minNcc || a.visible < this.minVisible) return { lost: k.lost || 'face no longer matches (covered, blurred or turned away)', ncc: a.ncc, visible: a.visible };
    if (!quadOk(a.q, P1[0].w, P1[0].h)) return { lost: 'face outline became implausible' };
    const sh = quadShape(a.q);
    if (sh.minSide < this.minSide) return { lost: 'face too small or too edge-on', ncc: a.ncc };
    if (sh.ratio < this.minRatio) return { lost: 'face turned too far', ncc: a.ncc };
    this.prev = this.q; this.q = a.q; this.P = P1;
    // refresh the template once the face looks different: much bigger or smaller, or seen from a different angle
    // (moving or turning within the image changes nothing, since the template is the face unwarped to a square).
    // Not while a sticker looks covered, or the cover would become part of the template.
    const scale = Math.sqrt(sh.area / this.tplShape.area), d = distortion(this.tplQ, a.q);
    if (a.ncc > 0.8 && Math.max(...a.cells) < 0.6 && (scale < 0.75 || scale > 1.33 || d > 0.22)) { this.setTemplate(P1, a.q); this.refreshed++; }
    return { q: a.q, ncc: a.ncc, cells: a.cells, klt: k, shape: sh };
  }
}
