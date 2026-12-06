// How the app's face detector (S) and colour reading (C, colour check) do on cubes that look like popular speedcube
// models (tests/synth.py: MoYu RS3M 2020 / V5 / Super RS3M, GAN V100, Swift Block 355S, plus the plain test cube).
// For each style it renders a short clip of the cube turning R and U', then on every frame measures:
//   faces found   share of the faces facing the camera (between moves) the detector outlines, and the corner error
//   colours       share of visible stickers whose colour is read right with the app's fixed reference colours, and
//                 with colours calibrated on the first frame (what per-recording calibration, ROADMAP step 3, would give)
// Prints a table; fails if calibrated colours drop below 88% on any style or detection breaks on the plain cube.
// Only visible stickers count: not under a hand, not edge-on, and not centres (their colour is the face's; caps carry logos).
import { execFileSync } from 'child_process';
import fs from 'fs'; import os from 'os'; import path from 'path'; import { fileURLToPath } from 'url';
import { detectFaces } from '../js/detect.js';
import { rgb2lab, dE, REF_LAB } from '../js/cube.js';
const HERE = path.dirname(fileURLToPath(import.meta.url));
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const styles = process.argv.slice(2).length ? process.argv.slice(2) : ['classic', 'moyu-rs3m-2020', 'moyu-rs3m-2020-black', 'moyu-rs3m-v5', 'moyu-super-rs3m', 'gan-v100', 'swift-block-355s'];
const med = a => a.length ? a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)] : NaN;
const rows = [];
for (const style of styles) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-brand-'));
  execFileSync('python3', [path.join(HERE, 'synth.py'), '--frames', dir, '--style', style, '--n', '48']);
  const T = JSON.parse(fs.readFileSync(path.join(dir, 'truth.json'))), W = T.w, H = T.h, raw = fs.readFileSync(path.join(dir, 'frames.rgb'));
  const busy = f => T.moves.some(m => f > m.f0 && f < m.f1);
  const frame = f => { const rgba = new Uint8ClampedArray(W * H * 4), o = f * W * H * 3; for (let p = 0; p < W * H; p++) { rgba[p * 4] = raw[o + p * 3]; rgba[p * 4 + 1] = raw[o + p * 3 + 1]; rgba[p * 4 + 2] = raw[o + p * 3 + 2]; rgba[p * 4 + 3] = 255; } return rgba; };
  const sample = (rgba, [x, y]) => { // median colour of a 5×5 patch around a sticker centre, as Lab
    const X = Math.round(x * W), Y = Math.round(y * H), ch = [[], [], []];
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const j = ((Y + dy) * W + X + dx) * 4; for (let k = 0; k < 3; k++) ch[k].push(rgba[j + k]); }
    return rgb2lab(...ch.map(med));
  };
  let calib = null, found = 0, want = 0; const cornerErr = [], fixedOk = [], calOk = [];
  const seen = s => !s.covered && s.facing > 0.2 && s.i % 9 !== 4; // not under a hand, not edge-on, not a centre (its colour is the face's, and caps carry logos)
  const nearest = (lab, refs) => Object.keys(refs).reduce((b, k) => dE(lab, refs[k]) < dE(lab, refs[b]) ? k : b, 'W');
  for (let f = 0; f < T.frames.length; f++) {
    const rgba = frame(f), tr = T.frames[f];
    if (f === 0) { // calibration: the mean colour of each colour's stickers on the first frame (labels say which is which)
      const acc = {}; for (const s of tr.stickers.filter(seen)) { const l = sample(rgba, s.at); (acc[s.color] = acc[s.color] || []).push(l); }
      calib = Object.fromEntries(Object.entries(acc).map(([k, ls]) => [k, [0, 1, 2].map(i => ls.reduce((a, l) => a + l[i], 0) / ls.length)]));
      for (const k of Object.keys(REF_LAB)) if (!calib[k]) calib[k] = REF_LAB[k];
    }
    if (busy(f)) continue;
    for (const s of tr.stickers.filter(seen)) { const l = sample(rgba, s.at); fixedOk.push(nearest(l, REF_LAB) === s.color); calOk.push(nearest(l, calib) === s.color); }
    const det = detectFaces(rgba, W, H);
    for (const [face, tf] of Object.entries(tr.faces)) {
      if (tf.facing < 0.35) continue; want++;
      const tc = tf.corners.map(([x, y]) => [x * W, y * H]), size = Math.hypot(tc[0][0] - tc[2][0], tc[0][1] - tc[2][1]);
      let best = Infinity;
      for (const d of det) for (let r = 0; r < 4; r++) for (const flip of [false, true]) {
        const q = [0, 1, 2, 3].map(i => d.corners[flip ? (4 - i + r) % 4 : (i + r) % 4]);
        best = Math.min(best, Math.max(...q.map((p, i) => Math.hypot(p[0] - tc[i][0], p[1] - tc[i][1]))));
      }
      if (best < size * 0.12) { found++; cornerErr.push(best); }
    }
  }
  const pct = a => 100 * a.filter(Boolean).length / a.length;
  rows.push({ style, name: T.name, faces: 100 * found / want, corner: med(cornerErr), fixed: pct(fixedOk), cal: pct(calOk) });
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('\n' + 'style'.padEnd(46) + 'faces found  corner px  colours (fixed)  colours (calibrated)');
for (const r of rows) console.log(r.name.padEnd(46) + `${r.faces.toFixed(0).padStart(5)}%     ${isNaN(r.corner) ? '   –' : r.corner.toFixed(1).padStart(5)}      ${r.fixed.toFixed(1).padStart(6)}%          ${r.cal.toFixed(1).padStart(6)}%`);
console.log('');
// Floors just under today's numbers, so a regression shows. The misses left after calibration are orange read as red on
// the shaded side face: one colour per sticker colour cannot follow lighting, which ROADMAP step 3 (colour evidence) is for.
for (const r of rows) check(r.cal >= 88, `${r.name}: colours read right after calibration (${r.cal.toFixed(1)}%)`);
const plain = rows.find(r => r.style === 'classic'); if (plain) check(plain.faces >= 50, `plain test cube: the detector finds most faces (${plain.faces.toFixed(0)}%)`);
console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED'); process.exit(fails ? 1 : 0);
