// Face detector: finds cube faces on one frame without any training.
// 1. Classify pixels by sticker color (Lab distance to reference colors).
// 2. Connected regions of one color that are roughly square become sticker candidates.
// 3. Candidates that sit on a common 3x3 lattice form a face; a homography fitted to the lattice gives its outline.
// Several faces can share one cluster of candidates (adjacent faces of the cube); each lattice is fitted and removed in turn.
import { rgb2lab, dE, REF_LAB } from './cube.js';
import { fitHomography, applyH, quadOk } from './tracker.js';

const KEYS = 'WYROGB';
let LUT = null; // Lab for RGB quantized to 5 bits per channel
function lab5(r, g, b) {
  if (!LUT) {
    LUT = new Float32Array(32 * 32 * 32 * 3);
    for (let i = 0; i < 32768; i++) { const l = rgb2lab(((i >> 10) & 31) * 8.2258, ((i >> 5) & 31) * 8.2258, (i & 31) * 8.2258); LUT[i * 3] = l[0]; LUT[i * 3 + 1] = l[1]; LUT[i * 3 + 2] = l[2]; }
  }
  return ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
}

// Seams: on a stickerless cube, touching cells of one color have no black border between them, only a thin seam a
// little darker than the plastic on both sides. The black top-hat of lightness (its closing, max then min over a
// (2r+1)² square, minus itself) is high on thin dark lines and near zero on flat areas and wide dark regions.
function boxFilter(a, w, h, r, max) {
  const t = new Float32Array(a.length), o = new Float32Array(a.length);
  for (let y = 0; y < h; y++) { const row = y * w; for (let x = 0; x < w; x++) { let m = a[row + x]; for (let xx = Math.max(0, x - r), e = Math.min(w - 1, x + r); xx <= e; xx++) { const v = a[row + xx]; if (max ? v > m : v < m) m = v; } t[row + x] = m; } }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let m = t[y * w + x]; for (let yy = Math.max(0, y - r), e = Math.min(h - 1, y + r); yy <= e; yy++) { const v = t[yy * w + x]; if (max ? v > m : v < m) m = v; } o[y * w + x] = m; }
  return o;
}
export function seamMask(rgba, w, h, { r = 2, thr = 3 } = {}) {
  const L = new Float32Array(w * h);
  for (let p = 0, j = 0; p < w * h; p++, j += 4) { lab5(0, 0, 0); L[p] = LUT[lab5(rgba[j], rgba[j + 1], rgba[j + 2]) * 3]; }
  const c = boxFilter(boxFilter(L, w, h, r, true), w, h, r, false), m = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) if (c[p] - L[p] > thr) m[p] = 1;
  return m;
}

// Lab of every pixel in the box [x0, x1) × [y0, y1): Float32Array of 3 values per pixel, row by row.
export function labImage(rgba, w, x0, y0, x1, y1) {
  const bw = x1 - x0, out = new Float32Array(bw * (y1 - y0) * 3); lab5(0, 0, 0);
  for (let y = y0, o = 0; y < y1; y++) for (let x = x0, j = (y * w + x0) * 4; x < x1; x++, j += 4, o += 3) { const q = lab5(rgba[j], rgba[j + 1], rgba[j + 2]) * 3; out[o] = LUT[q]; out[o + 1] = LUT[q + 1]; out[o + 2] = LUT[q + 2]; }
  return out;
}

// Lab of one pixel.
export function labAt(rgba, w, x, y) { const j = (y * w + x) * 4, q = lab5(rgba[j], rgba[j + 1], rgba[j + 2]) * 3; return [LUT[q], LUT[q + 1], LUT[q + 2]]; }

export let CLS = { maxD: 60, minChroma: 36 };
export const setCls = c => { CLS = c; }; // for tuning
export function classify(rgba, w, h, refs = REF_LAB, seams = null) {
  const R = [...KEYS].map(k => refs[k]), cls = new Int8Array(w * h).fill(-1), L = [0, 0, 0];
  for (let p = 0, j = 0; p < w * h; p++, j += 4) {
    if (seams?.[p]) continue;
    const q = lab5(rgba[j], rgba[j + 1], rgba[j + 2]) * 3; L[0] = LUT[q]; L[1] = LUT[q + 1]; L[2] = LUT[q + 2];
    if (L[0] < 18) continue; // cube body, shadows
    let b1 = -1, d1 = 1e9, d2 = 1e9;
    for (let k = 0; k < 6; k++) { const d = dE(L, R[k]); if (d < d1) { d2 = d1; d1 = d; b1 = k; } else if (d < d2) d2 = d; }
    const chroma = Math.hypot(L[1], L[2]);
    if (d1 > CLS.maxD || d2 - d1 < 3) continue;
    // white is unsaturated; the others are strongly saturated (skin, wood and shadows on a colored cube are not)
    if (b1 === 0 ? chroma > 28 || L[0] < 55 : chroma < CLS.minChroma) continue;
    cls[p] = b1;
  }
  return cls;
}

// Connected regions of each color (4-connectivity) that look like a sticker: compact, convex-ish, not too elongated.
// On a stickerless cube, touching cells of one color merge into one region when no seam separates them; a region
// shaped like a row of 2 or 3 cells (a filled rectangle about 2 or 3 times as long as wide) also gives one candidate
// per cell, split along its long axis (and, if it could also be one cell seen at a slant, itself as well): the
// lattice fit then takes whichever fits.
const moments = (pix, n, w) => {
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (let k = 0; k < n; k++) { const p = pix[k], x = p % w, y = (p / w) | 0; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; }
  const mx = sx / n, my = sy / n, cxx = sxx / n - mx * mx, cyy = syy / n - my * my, cxy = sxy / n - mx * my;
  const tr = cxx + cyy, det = cxx * cyy - cxy * cxy, disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
  return { mx, my, cxx, cyy, cxy, det, l1: tr / 2 + disc, l2: tr / 2 - disc };
};
const candOf = (m, n, color) => { const k = 1 / Math.sqrt(m.det); return { x: m.mx + 0.5, y: m.my + 0.5, area: n, size: Math.sqrt(n), color, S: [m.cxx * k, m.cyy * k, m.cxy * k] }; };
export let SPLIT = false;
export const setSplit = v => { SPLIT = v; }; // for tuning
// AREA_REF: the image area (px²) the blob size limits refer to; null means the image's own area. A crop around the
// cube sets it to the area the whole frame would have at the crop's scale, so the limits stay the same in cube terms.
export let AREA_REF = null;
export const setAreaRef = v => { AREA_REF = v; };
export function stickerCandidates(cls, w, h) {
  const seen = new Uint8Array(w * h), out = [], stack = new Int32Array(w * h), pix = new Int32Array(w * h), part = new Int32Array(w * h);
  const A = AREA_REF || w * h, minA = Math.max(30, A * 0.00015), maxA = A * 0.03;
  for (let s = 0; s < w * h; s++) {
    if (seen[s] || cls[s] < 0) continue;
    const c = cls[s]; let top = 0, n = 0;
    stack[top++] = s; seen[s] = 1;
    while (top) {
      const p = stack[--top], x = p % w;
      pix[n++] = p;
      if (x > 0 && !seen[p - 1] && cls[p - 1] === c) { seen[p - 1] = 1; stack[top++] = p - 1; }
      if (x < w - 1 && !seen[p + 1] && cls[p + 1] === c) { seen[p + 1] = 1; stack[top++] = p + 1; }
      if (p >= w && !seen[p - w] && cls[p - w] === c) { seen[p - w] = 1; stack[top++] = p - w; }
      if (p < w * (h - 1) && !seen[p + w] && cls[p + w] === c) { seen[p + w] = 1; stack[top++] = p + w; }
    }
    if (n < minA || n > 3 * maxA) continue;
    const m = moments(pix, n, w);
    if (m.l2 <= 0) continue;
    const elong = Math.sqrt(m.l1 / m.l2), fill = n / (12 * Math.sqrt(m.l1 * m.l2)); // a filled rectangle has fill 1
    if (n <= maxA && elong <= 3.2 && fill >= 0.62 && fill <= 1.3) out.push(candOf(m, n, KEYS[c]));
    if (!SPLIT || fill < 0.8 || fill > 1.2 || elong < 1.6 || elong > 3.6) continue;
    // a row of k cells: cut into k equal parts along the long axis
    const k = elong < 2.5 ? 2 : 3, ang = 0.5 * Math.atan2(2 * m.cxy, m.cxx - m.cyy), ux = Math.cos(ang), uy = Math.sin(ang), half = Math.sqrt(3 * m.l1);
    for (let q = 0; q < k; q++) {
      let np = 0; const a0 = -half + 2 * half * q / k, a1 = -half + 2 * half * (q + 1) / k;
      for (let t = 0; t < n; t++) { const p = pix[t], d = (p % w - m.mx) * ux + (((p / w) | 0) - m.my) * uy; if (d >= a0 && d < a1) part[np++] = p; }
      if (np < minA || np > maxA) continue;
      const mq = moments(part, np, w); if (mq.l2 <= 0) continue;
      const e = Math.sqrt(mq.l1 / mq.l2); if (e > 3.2) continue;
      out.push(candOf(mq, np, KEYS[c]));
    }
  }
  return out;
}

// Stickers of one face share their perspective distortion, so their shape tensors are alike; a neighboring face differs.
const shapeDist = (a, b) => Math.hypot(a.S[0] - b.S[0], a.S[1] - b.S[1], Math.SQRT2 * (a.S[2] - b.S[2]));
export let SHAPE_TOL = 1.2, CLASSIC_GRID = { minEdge: 0.45, minLine: 0.4, minOuter: 0.4, minUniform: 5, shift: false };
export const setClassicGrid = g => { CLASSIC_GRID = g; };
export const setShapeTol = v => { SHAPE_TOL = v; }; // for tuning

// Assigns candidates to integer lattice cells around seed s with lattice vectors u, v (affine first, then homography).
function latticeFit(G, s, u, v, TOL) {
  const det = u[0] * v[1] - u[1] * v[0]; if (Math.abs(det) < 1e-6) return null;
  let cells = new Map();
  const put = (key, p, r) => { const o = cells.get(key); if (!o || r < o.r) cells.set(key, { p, r }); };
  for (const p of G) {
    if (shapeDist(p, s) > TOL) continue;
    const dx = p.x - s.x, dy = p.y - s.y, i = (dx * v[1] - dy * v[0]) / det, j = (u[0] * dy - u[1] * dx) / det, ri = Math.round(i), rj = Math.round(j);
    const r = Math.hypot(i - ri, j - rj);
    if (r < 0.3 && Math.abs(ri) <= 2 && Math.abs(rj) <= 2) put(`${ri},${rj}`, p, r);
  }
  // refine with a homography: perspective makes the far stickers drift from an affine lattice
  for (let pass = 0; pass < 2 && cells.size >= 5; pass++) {
    const ks = [...cells.keys()].map(k => k.split(',').map(Number)), Hm = fitHomography(ks, ks.map(k => { const c = cells.get(`${k[0]},${k[1]}`).p; return [c.x, c.y]; }));
    if (!Hm) break;
    const nc = new Map();
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) {
      const q = applyH(Hm, [i, j]), q1 = applyH(Hm, [i + 1, j]), q2 = applyH(Hm, [i, j + 1]), pitch = Math.min(Math.hypot(q1[0] - q[0], q1[1] - q[1]), Math.hypot(q2[0] - q[0], q2[1] - q[1]));
      const cellA = Math.abs((q1[0] - q[0]) * (q2[1] - q[1]) - (q1[1] - q[1]) * (q2[0] - q[0]));
      let best = null, bd = 0.3 * pitch;
      for (const p of G) {
        const d = Math.hypot(p.x - q[0], p.y - q[1]);
        // a sticker fills most of its cell: rejects specks and blobs that merely line up
        if (d < bd && shapeDist(p, s) < TOL && p.area > 0.3 * cellA && p.area < 1.15 * cellA) { bd = d; best = p; }
      }
      if (best) nc.set(`${i},${j}`, { p: best, r: bd / pitch });
    }
    // a candidate may only sit in one cell
    const used = new Map(); for (const [k, c] of nc) { const o = used.get(c.p); if (!o || c.r < nc.get(o).r) used.set(c.p, k); }
    cells = new Map([...used.values()].map(k => [k, nc.get(k)]));
  }
  // the 3x3 window holding the most stickers
  let best = null;
  for (let i0 = -2; i0 <= 0; i0++) for (let j0 = -2; j0 <= 0; j0++) {
    let n = 0, r = 0, I = new Set(), J = new Set();
    for (const [k, c] of cells) { const [i, j] = k.split(',').map(Number); if (i >= i0 && i <= i0 + 2 && j >= j0 && j <= j0 + 2) { n++; r += c.r; I.add(i); J.add(j); } }
    if (I.size < 2 || J.size < 2) continue;
    const score = n - 3 * r;
    if (!best || score > best.score) best = { i0, j0, n, score };
  }
  if (!best) return null;
  const pts = [];
  for (const [k, c] of cells) { const [i, j] = k.split(',').map(Number); if (i >= best.i0 && i <= best.i0 + 2 && j >= best.j0 && j <= best.j0 + 2) pts.push({ i: i - best.i0, j: j - best.j0, p: c.p, r: c.r }); }
  return { ...best, pts };
}

// How well a 3×3 grid (cell (i, j) centered at H(i, j), i, j = 0…2) fits the image: on a real face the lines between
// cells lie on a seam or a color change, and each cell is one color. A grid shifted by a cell, or straddling two faces,
// has lines through the middle of cells. Returns { edge: share of points on the 4 inner lines with an edge, minLine:
// the same on the line with the fewest (a grid cut across a stripe of one color has a line without edges), outer: the
// same on the weakest of the 4 outline edges (a grid shifted by part of a cell has an outline through cells), uniform:
// number of one-color cells, colors: the 9 cells' majority colors (null if not one color) }.
function gridEvidence(H, cls, seams, w, h) {
  const at = (i, j) => { const [x, y] = applyH(H, [i, j]), X = Math.round(x), Y = Math.round(y); return X < 0 || Y < 0 || X >= w || Y >= h ? null : Y * w + X; };
  const clsAt = (i, j) => { const p = at(i, j); return p == null ? -2 : cls[p]; };
  const seamNear = (i, j) => { const p = at(i, j); if (p == null || !seams) return false; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const q = p + dy * w + dx; if (q >= 0 && q < w * h && seams[q]) return true; } return false; };
  // the 4 inner lines (i = 0.5, 1.5 and j = 0.5, 1.5), each sampled along its length
  const lines = [];
  for (const l of [0.5, 1.5]) for (const vert of [true, false]) {
    let n = 0, e = 0;
    for (let t = -0.4; t <= 2.41; t += 0.2) {
      const [a, b, m] = vert ? [[l - 0.25, t], [l + 0.25, t], [l, t]] : [[t, l - 0.25], [t, l + 0.25], [t, l]];
      const ca = clsAt(...a), cb = clsAt(...b); n++;
      // a seam, a change of color, or a border: no color on the line between two colored cells (stickered cubes)
      if (seamNear(...m) || (ca >= 0 && cb >= 0 && (ca !== cb || clsAt(...m) === -1))) e++;
    }
    lines.push(e / n);
  }
  // the 4 outer lines (the face's outline): a real face ends there, at the cube's silhouette or at the fold to the
  // next face, so its color changes (or turns to background, or a seam/shadow runs along it)
  const outer = [];
  for (const l of [-0.5, 2.5]) for (const vert of [true, false]) {
    let n = 0, e = 0;
    for (let t = 0; t <= 2.01; t += 0.2) {
      const [a, b, m] = vert ? [[l - 0.25, t], [l + 0.25, t], [l, t]] : [[t, l - 0.25], [t, l + 0.25], [t, l]];
      const ca = clsAt(...a), cb = clsAt(...b); n++;
      if (seamNear(...m) || ca !== cb) e++;
    }
    outer.push(e / n);
  }
  const colors = [], uni = [];
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
    const n = new Array(7).fill(0);
    for (let a = -0.3; a <= 0.31; a += 0.15) for (let b = -0.3; b <= 0.31; b += 0.15) { const c = clsAt(i + a, j + b); n[c >= 0 ? c : 6]++; }
    const k = n.slice(0, 6).reduce((bk, v, kk) => v > n[bk] ? kk : bk, 0), tot = n.reduce((x, y) => x + y, 0);
    const one = n[k] / tot >= 0.6; colors.push(one ? KEYS[k] : null); uni.push(one);
  }
  return { edge: lines.reduce((a, b) => a + b, 0) / 4, minLine: Math.min(...lines), outer: Math.min(...outer), uniform: uni.filter(Boolean).length, colors };
}
export let DEFAULT_SEAMS = { r: 3, thr: 2 };
export let GRID = { minEdge: 0.45, minLine: 0.45, minOuter: 0.4, minUniform: 7 };
export const setGrid = g => { GRID = g; }; // for tuning
export const setSeams = s => { DEFAULT_SEAMS = s; }; // for tuning
// Two passes, merged: the classic one (sticker borders separate the stickers; best on stickered cubes and clean
// renders) and the stickerless one (seams cut, every face checked against the image). Where both find a face, the
// classic one is kept.
export function detectFaces(rgba, w, h, { refs = REF_LAB, minStickers = 5, seams = DEFAULT_SEAMS, grid = GRID } = {}) {
  const a = detectPass(rgba, w, h, { refs, minStickers, seams: null, grid: CLASSIC_GRID, tol: 0.45 });
  if (!seams) return a;
  const ctr = q => [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4];
  const size = q => Math.hypot(q[2][0] - q[0][0], q[2][1] - q[0][1]) / 1.41;
  const out = [...a];
  for (const f of detectPass(rgba, w, h, { refs, minStickers, seams, grid, tol: SHAPE_TOL })) {
    const c = ctr(f.corners);
    if (!out.some(o => { const d = ctr(o.corners); return Math.hypot(c[0] - d[0], c[1] - d[1]) < 0.5 * Math.max(size(o.corners), size(f.corners)); })) out.push(f);
  }
  return out.sort((x, y) => y.stickers - x.stickers);
}
function detectPass(rgba, w, h, { refs, minStickers, seams, grid, tol }) {
  const GRID = grid, TOL = tol;
  const sm = seams ? seamMask(rgba, w, h, seams) : null, cls = classify(rgba, w, h, refs, sm), cand = stickerCandidates(cls, w, h);
  // clusters of neighboring candidates of similar size
  const parent = cand.map((_, i) => i), find = i => parent[i] === i ? i : (parent[i] = find(parent[i]));
  for (let a = 0; a < cand.length; a++) for (let b = a + 1; b < cand.length; b++) {
    const A = cand[a], B = cand[b], s = Math.max(A.size, B.size);
    if (Math.max(A.area, B.area) / Math.min(A.area, B.area) < 3.5 && Math.hypot(A.x - B.x, A.y - B.y) < 1.9 * s && shapeDist(A, B) < TOL) parent[find(a)] = find(b);
  }
  const groups = new Map(); cand.forEach((c, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(c); });
  const faces = [];
  for (let G of groups.values()) {
    while (G.length >= minStickers) {
      let best = null;
      for (const s of G) {
        const nb = G.filter(p => p !== s && shapeDist(p, s) < TOL && Math.hypot(p.x - s.x, p.y - s.y) < 1.9 * Math.max(p.size, s.size)).sort((a, b) => Math.hypot(a.x - s.x, a.y - s.y) - Math.hypot(b.x - s.x, b.y - s.y)).slice(0, 6);
        for (let a = 0; a < nb.length; a++) for (let b = a + 1; b < nb.length; b++) {
          const u = [nb[a].x - s.x, nb[a].y - s.y], v = [nb[b].x - s.x, nb[b].y - s.y], lu = Math.hypot(...u), lv = Math.hypot(...v);
          if (Math.abs((u[0] * v[0] + u[1] * v[1]) / (lu * lv)) > 0.7 || lu / lv > 2.6 || lv / lu > 2.6) continue;
          const f = latticeFit(G, s, u, v, TOL);
          if (f && (!best || f.score > best.score)) best = f;
        }
      }
      if (!best || best.n < minStickers) break;
      // corners clockwise on screen (y down), starting from lattice cell (0, 0): transpose the lattice if needed
      const sgn = (() => { const H0 = fitHomography(best.pts.map(q => [q.i, q.j]), best.pts.map(q => [q.p.x, q.p.y])); if (!H0) return 1; const a = applyH(H0, [0, 0]), b = applyH(H0, [1, 0]), c = applyH(H0, [0, 1]); return Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])); })();
      if (sgn < 0) best.pts.forEach(q => { [q.i, q.j] = [q.j, q.i]; });
      const Hm = fitHomography(best.pts.map(q => [q.i, q.j]), best.pts.map(q => [q.p.x, q.p.y]));
      const used = new Set(best.pts.map(q => q.p));
      G = G.filter(p => !used.has(p));
      if (!Hm) continue;
      // check the grid against the image, and its shifts by one cell (merged same-color cells can put the window off)
      let pick = null;
      if (GRID) {
        const S = GRID.shift === false ? [0] : [-1, 0, 1];
        for (const di of S) for (const dj of S) {
          const Hs = fitHomography(best.pts.map(q => [q.i - di, q.j - dj]), best.pts.map(q => [q.p.x, q.p.y]));
          if (!Hs) continue;
          const ev = gridEvidence(Hs, cls, sm, w, h), sc = ev.edge + ev.minLine + ev.outer + ev.uniform / 9 - (di || dj ? 0.05 : 0);
          if (!pick || sc > pick.sc) pick = { Hs, ev, sc, di, dj };
        }
        if (!pick || pick.ev.edge < GRID.minEdge || pick.ev.minLine < GRID.minLine || pick.ev.outer < (GRID.minOuter ?? 0) || pick.ev.uniform < GRID.minUniform) continue;
      }
      const Hf = pick ? pick.Hs : Hm;
      const corners = [[-0.5, -0.5], [2.5, -0.5], [2.5, 2.5], [-0.5, 2.5]].map(c => applyH(Hf, c));
      if (!quadOk(corners, w, h)) continue;
      const cells = new Array(9).fill(null);
      if (pick) pick.ev.colors.forEach((c, k) => { cells[k] = c; });
      best.pts.forEach(q => { const i = q.i - (pick?.di || 0), j = q.j - (pick?.dj || 0); if (i >= 0 && i < 3 && j >= 0 && j < 3) cells[j * 3 + i] = q.p.color; });
      faces.push({ corners, cells, stickers: best.n, fit: 1 - best.pts.reduce((s, q) => s + q.r, 0) / best.pts.length, edge: pick?.ev.edge });
    }
  }
  return faces.sort((a, b) => b.stickers - a.stickers);
}
