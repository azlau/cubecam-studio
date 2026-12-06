// Color evidence: how likely each sticker color is, from what the camera sees.
//
// Model. Each of the 6 sticker colors is a Gaussian in Lab (mean and full covariance), learned per recording from
// labeled stickers (the cube state says which color each labeled sticker is), with the typical webcam colors
// (REF_LAB) as a prior, so it works before any calibration and settles on the recording's own colors as labels
// come in. An "other" class with a flat density takes what fits no color (skin, glare, blur, a sticker edge), so
// those give flat evidence instead of a confident wrong color.
//
// Lighting per face. The faces of a cube are lit differently (one faces the window, one is in shade), and a shaded
// orange can look like a lit red. All stickers of one face on one frame share the light, so each face gets one gain:
// its stickers' linear RGB is divided by the gain that makes them fit the model best (searched on a grid, with a
// prior that keeps it near 1). The model is fitted on gain-normalized samples, so it describes the stickers under
// "average" light.
import { REF_LAB, COLOR_KEYS } from './cube.js';

const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
export const toLin = rgb => rgb.map(lin);
export function linToLab([R, G, B]) {
  const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  const fx = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047), fy = f(0.2126 * R + 0.7152 * G + 0.0722 * B), fz = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
const labOf = (L, g) => linToLab([L[0] / g, L[1] / g, L[2] / g]);

// 3×3 symmetric matrices as [xx, xy, xz, yy, yz, zz]
function inv3(c) {
  const [a, b, d, e, f, i] = c, A = e * i - f * f, B = -(b * i - f * d), C = b * f - e * d, det = a * A + b * B + d * C;
  return { inv: [A / det, B / det, C / det, (a * i - d * d) / det, -(a * f - b * d) / det, (a * e - b * b) / det], logdet: Math.log(det) };
}
const maha = (q, m) => { const x = q[0], y = q[1], z = q[2]; return m[0] * x * x + m[3] * y * y + m[5] * z * z + 2 * (m[1] * x * y + m[2] * x * z + m[4] * y * z); };

const PRIOR_SD = [12, 10, 10];    // spread of a color around its mean before calibration (L, a, b)
const PRIOR_N = 4;               // how many samples the prior counts as (mean and covariance)
const OTHER = { p: 0.08, density: 1 / (100 * 128 * 128) }; // the "other" class: prior and flat density over Lab
const GAINS = Array.from({ length: 21 }, (_, k) => Math.exp(-0.9 + k * 0.09)); // 0.41 … 2.46
const GAIN_SD = 0.35;            // prior on log gain

// Builds a model from samples [{ c: 'W', lin: [R, G, B] linear RGB, g: gain (default 1) }].
export function fitModel(samples = [], prior = REF_LAB) {
  const by = Object.fromEntries(COLOR_KEYS.map(k => [k, []]));
  for (const s of samples) if (by[s.c]) by[s.c].push(labOf(s.lin, s.g || 1));
  const colors = {};
  for (const k of COLOR_KEYS) {
    const xs = by[k], n = xs.length, m0 = prior[k], k0 = PRIOR_N;
    const mean = [0, 1, 2].map(j => (k0 * m0[j] + xs.reduce((s, x) => s + x[j], 0)) / (k0 + n));
    const S = [0, 0, 0, 0, 0, 0], idx = [[0, 0], [0, 1], [0, 2], [1, 1], [1, 2], [2, 2]];
    for (const x of xs) idx.forEach(([p, q], j) => { S[j] += (x[p] - mean[p]) * (x[q] - mean[q]); });
    // prior covariance counts as k0 samples; a floor keeps a color with near-identical samples from becoming a spike
    const cov = idx.map(([p, q], j) => (S[j] + (p === q ? k0 * PRIOR_SD[p] ** 2 : 0)) / (k0 + n) + (p === q ? 4 : 0));
    const { inv, logdet } = inv3(cov);
    colors[k] = { mean: mean.map(v => +v.toFixed(2)), cov: cov.map(v => +v.toFixed(2)), n, inv, logdet };
  }
  return { colors, n: samples.length };
}
export const defaultModel = () => fitModel([]);
// a model saved in labels.json ({ colors: { W: { mean, cov, n } } }) back into a usable one
export function loadModel(saved) {
  if (!saved?.colors) return null;
  const colors = {};
  for (const k of COLOR_KEYS) { const c = saved.colors[k]; if (!c) return null; const { inv, logdet } = inv3(c.cov); colors[k] = { mean: c.mean, cov: c.cov, n: c.n || 0, inv, logdet }; }
  return { colors, n: saved.n || 0 };
}
export const saveModel = m => ({ n: m.n, colors: Object.fromEntries(COLOR_KEYS.map(k => [k, { mean: m.colors[k].mean, cov: m.colors[k].cov, n: m.colors[k].n }])) });

// log density of lab under color k
const logN = (model, k, lab) => { const c = model.colors[k], d = [lab[0] - c.mean[0], lab[1] - c.mean[1], lab[2] - c.mean[2]]; return -0.5 * (maha(d, c.inv) + c.logdet) - 2.7568; }; // 2.7568 = 1.5·ln(2π)
// Probabilities of the 6 colors and "other" for one sample (linear RGB) at gain g.
export function colorProbs(model, linRGB, g = 1) {
  const lab = labOf(linRGB, g), lp = COLOR_KEYS.map(k => logN(model, k, lab) + Math.log((1 - OTHER.p) / 6)), lo = Math.log(OTHER.p * OTHER.density);
  const mx = Math.max(lo, ...lp), e = lp.map(v => Math.exp(v - mx)), eo = Math.exp(lo - mx), z = e.reduce((s, v) => s + v, eo);
  const p = Object.fromEntries(COLOR_KEYS.map((k, i) => [k, e[i] / z])); p.other = eo / z;
  return { p, lab, logZ: mx + Math.log(z) };
}
// The gain for the stickers of one face on one frame (samples: linear RGB or null), and their color probabilities.
// With `known` (the colors the cube state gives, '?' unknown) the gain fits those colors; else it fits whatever
// colors explain the samples best.
export function faceEvidence(model, samples, { known = null, gain = true } = {}) {
  const ok = samples.map((s, k) => s && (!known || known[k] !== '?'));
  let best = { g: 1, score: -Infinity };
  if (gain && ok.filter(Boolean).length >= 2) {
    for (const g of GAINS) {
      let sc = -0.5 * (Math.log(g) / GAIN_SD) ** 2;
      samples.forEach((s, k) => {
        if (!ok[k]) return;
        if (known) { const lab = labOf(s, g); sc += Math.max(logN(model, known[k], lab), Math.log(OTHER.density) - 3); }
        else sc += colorProbs(model, s, g).logZ;
      });
      if (sc > best.score) best = { g, score: sc };
    }
  }
  return { gain: best.g, stickers: samples.map(s => s ? colorProbs(model, s, best.g) : null) };
}
// Calibration: fits the model to labeled samples [{ c, lin, group }] (group: one face on one frame, which shares a
// gain), alternating between the gains and the model a few times. Robust to wrong samples (a finger or glare on a
// sticker nobody marked covered, a misplaced corner): it starts from each color's median and leaves out samples far
// from their color (first on chroma alone, then Mahalanobis distance² > 25, far beyond a real sample's spread)
// before every refit.
// Returns { model, gains: Map(group → gain), outliers: number of samples left out }.
export function calibrate(samples, { rounds = 4, prior = REF_LAB } = {}) {
  const groups = new Map(); for (const s of samples) { if (!groups.has(s.group)) groups.set(s.group, []); groups.get(s.group).push(s); }
  // start: per color, the median and a spread from the median absolute deviation (both resist outliers)
  const start = {};
  for (const k of COLOR_KEYS) {
    const xs = samples.filter(s => s.c === k).map(s => labOf(s.lin, 1));
    if (!xs.length) continue;
    const med = j => { const v = xs.map(x => x[j]).sort((a, b) => a - b); return v[v.length >> 1]; }, m = [0, 1, 2].map(med);
    const mad = [0, 1, 2].map(j => { const v = xs.map(x => Math.abs(x[j] - m[j])).sort((a, b) => a - b); return Math.max(3, 1.4826 * v[v.length >> 1]); });
    start[k] = { m, sd: mad.map(v => Math.min(v, 25)) };
  }
  // first cut on chroma only (a, b): lightness still varies with each face's light before the gains are known
  let keep = samples.filter(s => { const st = start[s.c]; if (!st) return false; const l = labOf(s.lin, 1); return [1, 2].reduce((a, j) => a + ((l[j] - st.m[j]) / (st.sd[j] * 1.5)) ** 2, 0) < 16; });
  let model = fitModel(keep, prior); const gains = new Map();
  for (let r = 0; r < rounds; r++) {
    for (const [id, ss] of groups) {
      const ok = ss.filter(s => keep.includes(s));
      gains.set(id, ok.length >= 2 ? faceEvidence(model, ok.map(s => s.lin), { known: ok.map(s => s.c) }).gain : 1);
    }
    // the overall light level is arbitrary: keep the gains' geometric mean at 1
    const lg = [...gains.values()].map(Math.log), mean = lg.reduce((s, v) => s + v, 0) / Math.max(1, lg.length);
    for (const [id, g] of gains) gains.set(id, g / Math.exp(mean));
    keep = samples.filter(s => { const c = model.colors[s.c], l = labOf(s.lin, gains.get(s.group)); return maha([l[0] - c.mean[0], l[1] - c.mean[1], l[2] - c.mean[2]], c.inv) < 25; });
    model = fitModel(keep.map(s => ({ ...s, g: gains.get(s.group) })), prior);
  }
  return { model, gains, outliers: samples.length - keep.length };
}
export const best = p => COLOR_KEYS.reduce((b, k) => p[k] > p[b] ? k : b, 'W');
