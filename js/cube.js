// Cube model: facelet geometry, moves, scrambles and state validation.
//
// A cube state is a 54-character string in Kociemba facelet order:
//   U1..U9 R1..R9 F1..F9 D1..D9 L1..L9 B1..B9
// Each character is a sticker color letter (W Y R O G B) or '?' for unknown.
// Faces are read row by row as you look straight at them:
//   U with B at the top, D with F at the top, R/F/L/B with U at the top.

export const FACES = 'URFDLB';
export const COLORS = {
  W: { name: 'White', hex: '#f2f2ee', ink: '#111' },
  Y: { name: 'Yellow', hex: '#ffd500', ink: '#111' },
  R: { name: 'Red', hex: '#c8102e', ink: '#fff' },
  O: { name: 'Orange', hex: '#ff6f00', ink: '#111' },
  G: { name: 'Green', hex: '#009b48', ink: '#fff' },
  B: { name: 'Blue', hex: '#0046ad', ink: '#fff' },
  '?': { name: 'Unknown', hex: '#3a3f4b', ink: '#cfd5df' },
};
export const COLOR_KEYS = ['W', 'Y', 'R', 'O', 'G', 'B'];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const FACE_NAMES = { U: 'Up', R: 'Right', F: 'Front', D: 'Down', L: 'Left', B: 'Back' };

// ---- holding orientation ----
// Standard (Western) color scheme as directions in WCA orientation (white up, green front):
// x = right, y = up, z = front. Opposite pairs: W/Y, R/O, G/B.
const COLOR_DIR = { W: [0, 1, 0], Y: [0, -1, 0], G: [0, 0, 1], B: [0, 0, -1], R: [1, 0, 0], O: [-1, 0, 0] };
const colorAt = v => Object.keys(COLOR_DIR).find(c => COLOR_DIR[c].every((x, i) => x === v[i]));
export const DEFAULT_ORIENTATION = { top: 'W', front: 'G' }; // csTimer / WCA convention
export const WCA_ORIENTATION = { top: 'W', front: 'G' };
export const OPPOSITE = { W: 'Y', Y: 'W', R: 'O', O: 'R', G: 'B', B: 'G' };
export const adjacent = (a, b) => a !== b && OPPOSITE[a] !== b;
// Center color of every face when the cube is held with `top` up and `front` facing you.
export function scheme({ top, front } = DEFAULT_ORIENTATION) {
  if (!COLOR_DIR[top] || !COLOR_DIR[front] || !adjacent(top, front)) throw new Error('Top and front must be two neighbouring colors.');
  const u = COLOR_DIR[top], f = COLOR_DIR[front], r = cross(u, f), neg = v => v.map(x => -x);
  return { U: top, F: front, R: colorAt(r), D: colorAt(neg(u)), L: colorAt(neg(r)), B: colorAt(neg(f)) };
}
export const SCHEME = scheme(WCA_ORIENTATION); // white top, green front
export const solved = (o = WCA_ORIENTATION) => { const s = scheme(o); return FACES.split('').map(f => s[f].repeat(9)).join(''); };
export const centersOnly = (o = WCA_ORIENTATION) => { const s = scheme(o); return FACES.split('').map(f => '????' + s[f] + '????').join(''); };
export const orientationText = o => `${COLORS[o.top].name.toLowerCase()} on top, ${COLORS[o.front].name.toLowerCase()} in front`;
// Rewrites a scramble written for one holding orientation so it gives the same physical scramble
// when the cube is held in another: each move turns the layer with the same center color.
export function remapAlg(alg, from, to) {
  const a = scheme(from), b = scheme(to), byColor = Object.fromEntries(Object.entries(b).map(([f, c]) => [c, f]));
  return parseAlg(alg).map(({ f, n }) => byColor[a[f]] + ['', '', '2', "'"][n]).join(' ');
}
export const faceOf = i => FACES[Math.floor(i / 9)];

// ---- geometry: cubie position + outward normal of every facelet ----
const FACE_DEF = {
  // pos(r, c) in cubie coordinates (-1..1), x = right, y = up, z = front
  U: { n: [0, 1, 0], p: (r, c) => [c - 1, 1, r - 1] },
  R: { n: [1, 0, 0], p: (r, c) => [1, 1 - r, 1 - c] },
  F: { n: [0, 0, 1], p: (r, c) => [c - 1, 1 - r, 1] },
  D: { n: [0, -1, 0], p: (r, c) => [c - 1, -1, 1 - r] },
  L: { n: [-1, 0, 0], p: (r, c) => [-1, 1 - r, c - 1] },
  B: { n: [0, 0, -1], p: (r, c) => [1 - c, 1 - r, -1] },
};
// cubie center of facelet (r, c) of a face and the face's outward normal, in cube coordinates (x right, y up, z front)
export const facePos = (f, r, c) => FACE_DEF[f].p(r, c);
export const faceNormal = f => FACE_DEF[f].n;
const GEO = [];
for (const f of FACES) for (let i = 0; i < 9; i++) GEO.push({ p: FACE_DEF[f].p(Math.floor(i / 3), i % 3), n: FACE_DEF[f].n });
const key = (p, n) => p.join(',') + '|' + n.join(',');
const INDEX = new Map(GEO.map((g, i) => [key(g.p, g.n), i]));
// clockwise quarter turn seen from outside the face = rotation by -90° about the outward axis
const rotCW = (v, ax) => { const c = cross(ax, v), d = dot(ax, v); return [ax[0] * d - c[0], ax[1] * d - c[1], ax[2] * d - c[2]]; };

const PERM = {}; // PERM[f][i] = destination index of the sticker at i
for (const f of FACES) {
  const ax = FACE_DEF[f].n, perm = [];
  for (let i = 0; i < 54; i++) {
    const g = GEO[i];
    perm.push(dot(g.p, ax) === 1 ? INDEX.get(key(rotCW(g.p, ax), rotCW(g.n, ax))) : i);
  }
  PERM[f] = perm;
}
function turn(s, f) { const out = new Array(54); for (let i = 0; i < 54; i++) out[PERM[f][i]] = s[i]; return out.join(''); }
const ROT = {}; // whole-cube rotations x (like R), y (like U), z (like F)
for (const [r, f] of [['x', 'R'], ['y', 'U'], ['z', 'F']]) { const ax = FACE_DEF[f].n; ROT[r] = GEO.map(g => INDEX.get(key(rotCW(g.p, ax), rotCW(g.n, ax)))); }
export function rotateCube(s, r) { const out = new Array(54); for (let i = 0; i < 54; i++) out[ROT[r][i]] = s[i]; return out.join(''); }

export function parseAlg(alg) {
  const toks = alg.trim().split(/\s+/).filter(Boolean), out = [];
  for (const t of toks) {
    const m = /^([URFDLB])(2'?|'|2)?$/.exec(t);
    if (!m) throw new Error(`Unsupported move "${t}". Use face turns like R, U', F2.`);
    out.push({ f: m[1], n: m[2] === "'" ? 3 : m[2] ? 2 : 1 });
  }
  return out;
}
export function applyAlg(state, alg) {
  let s = state;
  for (const { f, n } of parseAlg(alg)) for (let k = 0; k < n; k++) s = turn(s, f);
  return s;
}
// the moves that undo alg: reversed, each turned the other way
export const invertAlg = alg => parseAlg(alg).reverse().map(({ f, n }) => f + ['', "'", '2', ''][n]).join(' ');
export function randomScramble(len = 25) {
  const axis = { U: 0, D: 0, R: 1, L: 1, F: 2, B: 2 }, out = [];
  let last = null, prev = null;
  while (out.length < len) {
    const f = FACES[Math.floor(Math.random() * 6)];
    if (f === last) continue;
    if (prev && axis[f] === axis[last] && axis[f] === axis[prev]) continue;
    out.push(f + ['', "'", '2'][Math.floor(Math.random() * 3)]);
    prev = last; last = f;
  }
  return out.join(' ');
}

// ---- face stickers in an annotated quad ----
// rot = number of clockwise quarter turns of the face as it appears in the image.
// Returns canonical facelet index (0..8) shown at image-local cell (r, c).
export function localToCanon(r, c, rot) {
  for (let k = 0; k < (rot & 3); k++) [r, c] = [2 - c, r];
  return r * 3 + c;
}
export function faceStickers(state, face, rot) {
  const base = FACES.indexOf(face) * 9, out = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out.push(state[base + localToCanon(r, c, rot)]);
  return out;
}
export function setFaceFromLocal(state, face, rot, local) {
  const s = state.split(''), base = FACES.indexOf(face) * 9;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) if (local[r * 3 + c]) s[base + localToCanon(r, c, rot)] = local[r * 3 + c];
  return s.join('');
}

// ---- validation ----
const C = (f, n) => FACES.indexOf(f) * 9 + n - 1;
const CORNERS = [[C('U', 9), C('R', 1), C('F', 3)], [C('U', 7), C('F', 1), C('L', 3)], [C('U', 1), C('L', 1), C('B', 3)], [C('U', 3), C('B', 1), C('R', 3)],
  [C('D', 3), C('F', 9), C('R', 7)], [C('D', 1), C('L', 9), C('F', 7)], [C('D', 7), C('B', 9), C('L', 7)], [C('D', 9), C('R', 9), C('B', 7)]];
const CORNER_FACES = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGES = [[C('U', 6), C('R', 2)], [C('U', 8), C('F', 2)], [C('U', 4), C('L', 2)], [C('U', 2), C('B', 2)], [C('D', 6), C('R', 8)], [C('D', 2), C('F', 8)],
  [C('D', 4), C('L', 8)], [C('D', 8), C('B', 8)], [C('F', 6), C('R', 4)], [C('F', 4), C('L', 6)], [C('B', 6), C('L', 4)], [C('B', 4), C('R', 6)]];
const EDGE_FACES = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
const OPP = { U: 'D', D: 'U', R: 'L', L: 'R', F: 'B', B: 'F' };
const cname = c => COLORS[c]?.name || c;
function parity(perm) { let p = 0; const seen = []; for (let i = 0; i < perm.length; i++) { if (seen[i]) continue; let j = i, len = 0; while (!seen[j]) { seen[j] = true; j = perm[j]; len++; } p += len - 1; } return p % 2; }

export function validate(state) {
  const errors = [], counts = Object.fromEntries(COLOR_KEYS.map(k => [k, 0]));
  let unknown = 0;
  for (const ch of state) { if (ch === '?') unknown++; else if (ch in counts) counts[ch]++; }
  for (const k of COLOR_KEYS) if (counts[k] > 9) errors.push(`${cname(k)} appears ${counts[k]} times (max 9).`);
  const centers = FACES.split('').map(f => state[C(f, 5)]);
  const c2f = {};
  centers.forEach((c, i) => { if (c !== '?') { if (c2f[c]) errors.push(`Two centers are ${cname(c)}.`); c2f[c] = FACES[i]; } });
  const centersKnown = centers.every(c => c !== '?');
  if (!centersKnown) errors.push('All six centers must be set.');
  const result = { complete: unknown === 0, unknown, counts, errors, ok: false };
  if (!centersKnown || errors.length) return result;

  const cp = [], co = [], ep = [], eo = [];
  const usedC = new Set(), usedE = new Set();
  CORNERS.forEach((idx, pos) => {
    const cols = idx.map(i => state[i]);
    if (cols.includes('?')) return;
    const f = cols.map(c => c2f[c]), where = CORNER_FACES[pos].split('').join('-');
    if (new Set(f).size < 3 || f.some(x => f.includes(OPP[x]))) { errors.push(`Corner ${where}: ${cols.map(cname).join('/')} is not a real piece.`); return; }
    let found = -1, twist = 0;
    CORNER_FACES.forEach((cf, j) => { for (let o = 0; o < 3; o++) if ([0, 1, 2].every(k => f[(k + o) % 3] === cf[k])) { found = j; twist = (3 - o) % 3; } });
    if (found < 0) { errors.push(`Corner ${where}: ${cols.map(cname).join('/')} has its colors in mirror order.`); return; }
    if (usedC.has(found)) errors.push(`Corner ${cols.map(cname).join('/')} appears twice.`);
    usedC.add(found); cp[pos] = found; co[pos] = twist;
  });
  EDGES.forEach((idx, pos) => {
    const cols = idx.map(i => state[i]);
    if (cols.includes('?')) return;
    const f = cols.map(c => c2f[c]), where = EDGE_FACES[pos].split('').join('-');
    if (f[0] === f[1] || OPP[f[0]] === f[1]) { errors.push(`Edge ${where}: ${cols.map(cname).join('/')} is not a real piece.`); return; }
    const j = EDGE_FACES.findIndex(e => (e[0] === f[0] && e[1] === f[1]) || (e[0] === f[1] && e[1] === f[0]));
    if (usedE.has(j)) errors.push(`Edge ${cols.map(cname).join('/')} appears twice.`);
    usedE.add(j); ep[pos] = j; eo[pos] = EDGE_FACES[j][0] === f[0] ? 0 : 1;
  });
  if (!errors.length && result.complete) {
    if (co.reduce((a, b) => a + b, 0) % 3) errors.push('One corner is twisted in place (impossible by turning).');
    if (eo.reduce((a, b) => a + b, 0) % 2) errors.push('One edge is flipped in place (impossible by turning).');
    if (parity(cp) !== parity(ep)) errors.push('Two pieces are swapped (parity error).');
  }
  result.ok = !errors.length && result.complete;
  return result;
}

// ---- color helpers ----
const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
export function rgb2lab(r, g, b) {
  const R = lin(r), G = lin(g), B = lin(b), f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  const fx = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047), fy = f(0.2126 * R + 0.7152 * G + 0.0722 * B), fz = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
export const dE = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
// Typical webcam appearance of each sticker color (Lab); refined per video from labelled samples.
export const REF_LAB = { W: [88, 0, 4], Y: [82, -4, 75], R: [42, 58, 36], O: [60, 42, 62], G: [52, -50, 30], B: [34, 12, -50] };
