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

export function classify(rgba, w, h, refs = REF_LAB) {
  const R = [...KEYS].map(k => refs[k]), cls = new Int8Array(w * h).fill(-1), L = [0, 0, 0];
  for (let p = 0, j = 0; p < w * h; p++, j += 4) {
    const q = lab5(rgba[j], rgba[j + 1], rgba[j + 2]) * 3; L[0] = LUT[q]; L[1] = LUT[q + 1]; L[2] = LUT[q + 2];
    if (L[0] < 18) continue; // cube body, shadows
    let b1 = -1, d1 = 1e9, d2 = 1e9;
    for (let k = 0; k < 6; k++) { const d = dE(L, R[k]); if (d < d1) { d2 = d1; d1 = d; b1 = k; } else if (d < d2) d2 = d; }
    const chroma = Math.hypot(L[1], L[2]);
    if (d1 > 40 || d2 - d1 < 3) continue;
    if (b1 === 0 ? chroma > 28 || L[0] < 55 : chroma < 22) continue; // white is unsaturated; the others are not
    cls[p] = b1;
  }
  return cls;
}

// Connected regions of each color (4-connectivity) that look like a sticker: compact, convex-ish, not too elongated.
export function stickerCandidates(cls, w, h) {
  const seen = new Uint8Array(w * h), out = [], stack = new Int32Array(w * h);
  const minA = Math.max(30, w * h * 0.00015), maxA = w * h * 0.03;
  for (let s = 0; s < w * h; s++) {
    if (seen[s] || cls[s] < 0) continue;
    const c = cls[s]; let top = 0, n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
    stack[top++] = s; seen[s] = 1;
    while (top) {
      const p = stack[--top], x = p % w, y = (p / w) | 0;
      n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
      if (x > 0 && !seen[p - 1] && cls[p - 1] === c) { seen[p - 1] = 1; stack[top++] = p - 1; }
      if (x < w - 1 && !seen[p + 1] && cls[p + 1] === c) { seen[p + 1] = 1; stack[top++] = p + 1; }
      if (y > 0 && !seen[p - w] && cls[p - w] === c) { seen[p - w] = 1; stack[top++] = p - w; }
      if (y < h - 1 && !seen[p + w] && cls[p + w] === c) { seen[p + w] = 1; stack[top++] = p + w; }
    }
    if (n < minA || n > maxA) continue;
    const mx = sx / n, my = sy / n, cxx = sxx / n - mx * mx, cyy = syy / n - my * my, cxy = sxy / n - mx * my;
    const tr = cxx + cyy, det = cxx * cyy - cxy * cxy, disc = Math.sqrt(Math.max(0, tr * tr / 4 - det)), l1 = tr / 2 + disc, l2 = tr / 2 - disc;
    if (l2 <= 0) continue;
    const elong = Math.sqrt(l1 / l2), fill = n / (12 * Math.sqrt(l1 * l2)); // a filled rectangle has fill 1
    if (elong > 3.2 || fill < 0.62 || fill > 1.3) continue;
    const k = 1 / Math.sqrt(det); // shape tensor with unit determinant: elongation and direction, not size
    out.push({ x: mx + 0.5, y: my + 0.5, area: n, size: Math.sqrt(n), color: KEYS[c], S: [cxx * k, cyy * k, cxy * k] });
  }
  return out;
}

// Stickers of one face share their perspective distortion, so their shape tensors are alike; a neighboring face differs.
const shapeDist = (a, b) => Math.hypot(a.S[0] - b.S[0], a.S[1] - b.S[1], Math.SQRT2 * (a.S[2] - b.S[2]));
const SHAPE_TOL = 0.45;

// Assigns candidates to integer lattice cells around seed s with lattice vectors u, v (affine first, then homography).
function latticeFit(G, s, u, v) {
  const det = u[0] * v[1] - u[1] * v[0]; if (Math.abs(det) < 1e-6) return null;
  let cells = new Map();
  const put = (key, p, r) => { const o = cells.get(key); if (!o || r < o.r) cells.set(key, { p, r }); };
  for (const p of G) {
    if (shapeDist(p, s) > SHAPE_TOL) continue;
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
        if (d < bd && shapeDist(p, s) < SHAPE_TOL && p.area > 0.3 * cellA && p.area < 1.15 * cellA) { bd = d; best = p; }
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

export function detectFaces(rgba, w, h, { refs = REF_LAB, minStickers = 5 } = {}) {
  const cand = stickerCandidates(classify(rgba, w, h, refs), w, h);
  // clusters of neighboring candidates of similar size
  const parent = cand.map((_, i) => i), find = i => parent[i] === i ? i : (parent[i] = find(parent[i]));
  for (let a = 0; a < cand.length; a++) for (let b = a + 1; b < cand.length; b++) {
    const A = cand[a], B = cand[b], s = Math.max(A.size, B.size);
    if (Math.max(A.area, B.area) / Math.min(A.area, B.area) < 3.5 && Math.hypot(A.x - B.x, A.y - B.y) < 1.9 * s && shapeDist(A, B) < SHAPE_TOL) parent[find(a)] = find(b);
  }
  const groups = new Map(); cand.forEach((c, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(c); });
  const faces = [];
  for (let G of groups.values()) {
    while (G.length >= minStickers) {
      let best = null;
      for (const s of G) {
        const nb = G.filter(p => p !== s && shapeDist(p, s) < SHAPE_TOL && Math.hypot(p.x - s.x, p.y - s.y) < 1.9 * Math.max(p.size, s.size)).sort((a, b) => Math.hypot(a.x - s.x, a.y - s.y) - Math.hypot(b.x - s.x, b.y - s.y)).slice(0, 6);
        for (let a = 0; a < nb.length; a++) for (let b = a + 1; b < nb.length; b++) {
          const u = [nb[a].x - s.x, nb[a].y - s.y], v = [nb[b].x - s.x, nb[b].y - s.y], lu = Math.hypot(...u), lv = Math.hypot(...v);
          if (Math.abs((u[0] * v[0] + u[1] * v[1]) / (lu * lv)) > 0.7 || lu / lv > 2.6 || lv / lu > 2.6) continue;
          const f = latticeFit(G, s, u, v);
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
      const corners = [[-0.5, -0.5], [2.5, -0.5], [2.5, 2.5], [-0.5, 2.5]].map(c => applyH(Hm, c));
      if (!quadOk(corners, w, h)) continue;
      const cells = new Array(9).fill(null); best.pts.forEach(q => { cells[q.j * 3 + q.i] = q.p.color; });
      faces.push({ corners, cells, stickers: best.n, fit: 1 - best.pts.reduce((s, q) => s + q.r, 0) / best.pts.length });
    }
  }
  return faces.sort((a, b) => b.stickers - a.stickers);
}
