// Color evidence (ROADMAP step 3) on the synthetic cube video: with U and F labeled on 5 keyframes, Calibrate colors
// learns the recording's colors; on frames between the keyframes every sticker the labels or the 3D pose show (also
// the L face, which nobody labeled) gets the right color; a wrong sticker in the cube state is flagged by the evidence
// and the color check; E draws the overlay; the model is saved in labels.json and loaded again.
const { chromium } = require('playwright');
const fs = require('fs');
const SP = require('path').join(__dirname, 'fixtures');
const truth = JSON.parse(fs.readFileSync(SP + '/truth.json'));
const { state: STATE } = JSON.parse(fs.readFileSync(SP + '/state.json'));
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const key = (f, face) => ({ f, corners: truth[f][face].corners, occluded: [], src: 'human' });
const FRAMES = [20, 50, 80, 110, 140];
// render.py draws two hands at fixed places (ellipses around x 170–235 and 405–470 px, y 195–300 px): stickers there
// show skin, which should read as "other", not as a color (where the sticker still shows, its own color is fine)
const underHand = ([x, y]) => [[202.5, 247.5], [437.5, 247.5]].some(([cx, cy]) => ((x * 640 - cx) / 38) ** 2 + ((y * 360 - cy) / 58) ** 2 < 1);
// the true color under an evidence point: the nearest rendered sticker center of its face
function trueColor(f, e) {
  const tf = truth[f]['URFDLB'[Math.floor(e.i / 9)]]; if (!tf) return null;
  let bi = -1, bd = Infinity; tf.centers.forEach((c, i) => { const d = Math.hypot((c[0] - e.at[0]) * 640, (c[1] - e.at[1]) * 360); if (d < bd) { bd = d; bi = i; } });
  return bd < 8 ? tf.colors[bi] : null;
}
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await p.addInitScript(() => { if (!localStorage.getItem('cubecam.moreTools')) localStorage.setItem('cubecam.moreTools', 'true'); localStorage.setItem('cubecam.autoColors', 'false'); }); // the tools folded under More tools: open
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/__test/t.webm', r => r.fulfill({ body: fs.readFileSync(SP + '/test.webm'), contentType: 'video/webm' }));
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  const tracks = ['U', 'F'].map(face => ({ id: face, face, rot: 0, keyframes: FRAMES.map(f => key(f, face)) }));
  await p.evaluate(async ([st, tracks]) => {
    localStorage.removeItem('cubecam.colorEvidence');
    const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings', { create: true });
    try { await recs.removeEntry('col', { recursive: true }); } catch { /* first run */ }
    const d = await recs.getDirectoryHandle('col', { create: true });
    const w = async (n, data) => { const x = await (await d.getFileHandle(n, { create: true })).createWritable(); await x.write(data); await x.close(); };
    await w('video.webm', await (await fetch('/__test/t.webm')).blob());
    await w('frames.json', JSON.stringify({ count: 180, timestamps_us: Array.from({ length: 180 }, (_, i) => Math.round(i * 1e6 / 30)) }));
    await w('meta.json', JSON.stringify({ id: 'col', name: 'Color test', created: '2026-12-06T12:00:00Z', video: { width: 640, height: 360, fps_nominal: 30 }, conditions: {} }));
    await w('labels.json', JSON.stringify({ cube: { state: st, source: 'scramble' }, tracks }));
  }, [STATE, tracks]);
  const open = async () => {
    await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('.rcard');
    await p.click('[data-open="col"]');
    await p.waitForFunction(() => window.__ann?.id === 'col' && document.querySelector('#annVideo').readyState >= 2);
  };
  await open();
  const go = async f => { await p.fill('#tFrame', String(f)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(350); };

  // ---- before calibration ----
  check(await p.isVisible('#colorSec') && /typical/.test(await p.textContent('#colorSec h4')), 'the Faces tab says the colors are the typical ones');
  check(await p.evaluate(() => window.__colorModel()) === null, 'no color model yet');
  // ---- calibrate ----
  await p.click('#colorSec [data-act=calibrate]');
  await p.waitForFunction(() => window.__colorModel(), null, { timeout: 30000 });
  const cm = await p.evaluate(() => ({ ...window.__ann.labels.color_model, colors: undefined }));
  check(cm.n >= 60 && cm.keyframes === 5 && cm.faces === 10, `Calibrate colors reads the 5 keyframes: ${cm.n} stickers on ${cm.faces} faces`);
  check(/Learned from \d+ stickers on 5 labeled frames/.test(await p.textContent('#colorStatus')), `the panel says so ("${(await p.textContent('#colorStatus')).slice(0, 50)}…")`);

  // ---- evidence between keyframes ----
  let n = 0, right = 0, fromPose = 0, poseRight = 0, unsure = 0, hand = 0, handOk = 0; const wrong = [];
  for (const f of [25, 35, 45, 65, 75, 95, 105, 125, 135]) {
    await go(f);
    const ev = await p.evaluate(() => window.__evidence());
    for (const e of ev) {
      if (underHand(e.at)) { hand++; if (e.p.other > 0.5 || e.p[e.best] < 0.6 || e.best === trueColor(f, e)) handOk++; continue; }
      const tc = trueColor(f, e); if (!tc || e.i % 9 === 4) continue;
      n++; if (e.best === tc) right++; else wrong.push(`${f}:${e.i}:${e.best}/${tc}`);
      if (e.p[e.best] < 0.8) unsure++;
      if (e.how === 'pose') { fromPose++; if (e.best === tc) poseRight++; }
    }
  }
  check(n > 120 && right / n >= 0.98, `evidence names the right color on ${right} of ${n} visible stickers between keyframes${wrong.length ? ' (wrong: ' + wrong.slice(0, 6).join(' ') + ')' : ''}`);
  check(hand >= 5 && handOk === hand, `stickers under a hand read as "other" (or unsure), never as a wrong color: ${handOk} of ${hand}`);
  check(unsure / n < 0.1, `and is sure of it (p ≥ 0.8) on ${n - unsure} of ${n}`);
  check(fromPose >= 5 && poseRight === fromPose, `stickers only the 3D pose shows (L, R) get evidence too: ${poseRight} of ${fromPose} right`);
  // gains: the faces differ in light, each gets its own
  await go(95);
  const gains = await p.evaluate(() => { const g = {}; for (const e of window.__evidence()) g['URFDLB'[Math.floor(e.i / 9)]] = e.gain; return g; });
  check(Object.keys(gains).length >= 3, `each face gets its own lighting gain (${JSON.stringify(gains)})`);

  // ---- a wrong sticker in the cube state is flagged ----
  await go(65);
  const target = await p.evaluate(() => window.__evidence().find(e => e.i === 18 + 2)); // F, top right
  const bad = target.best === 'W' ? 'Y' : 'W';
  await p.evaluate(([i, c]) => { const A = window.__ann, s = A.labels.cube.state; A.labels.cube.state = s.slice(0, i) + c + s.slice(i + 1); A.ver++; }, [20, bad]);
  await go(66); await go(65);
  const t2 = await p.evaluate(() => window.__evidence().find(e => e.i === 20));
  check(t2.expect === bad && t2.best === target.best && t2.p[t2.best] > 0.8, `a sticker the cube state gets wrong (says ${bad}, is ${target.best}) still reads as ${t2.best}`);
  await p.evaluate(() => { window.__ann.sel = 'F'; }); await go(64); await go(65);
  await p.click('.ann-side .tabs button[data-tab="faces"]'); await p.waitForTimeout(200);
  const cc = await p.textContent('#colorCheck');
  check(/1 of \d+ stickers? looks? like a different color: top right/.test(cc), `the color check (now using the model) flags it: "${cc.slice(14, 90)}…"`);
  // ---- E: overlay ----
  const shot = async () => p.locator('#annCanvas').screenshot();
  const before = await shot(); await p.keyboard.press('e'); await p.waitForTimeout(250); const after = await shot();
  check(!before.equals(after) && await p.isChecked('#colorSec [data-act=evidence]'), 'E draws the evidence overlay (and ticks Evidence in the panel)');
  await p.screenshot({ path: SP + '/c1_evidence.png' });
  // undo the wrong sticker; the calibration is kept
  await p.evaluate(([i, c]) => { const A = window.__ann, s = A.labels.cube.state; A.labels.cube.state = s.slice(0, i) + c + s.slice(i + 1); A.ver++; }, [20, STATE[20]]);
  // ---- C reads with the model; saved and loaded again ----
  await p.keyboard.press('Control+s'); await p.waitForTimeout(600);
  const saved = await p.evaluate(async () => JSON.parse(await (await (await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings')).getDirectoryHandle('col')).getFileHandle('labels.json')).getFile()).text()));
  check(saved.color_model && Object.keys(saved.color_model.colors).length === 6 && saved.color_model.colors.G.mean.length === 3, 'the model is saved in labels.json (color_model: a mean and covariance per color)');
  await open();
  check(!!(await p.evaluate(() => window.__colorModel())) && /learned/.test(await p.textContent('#colorSec h4')), 'reopened: the recording is still calibrated');
  await go(95);
  const ev2 = await p.evaluate(() => window.__evidence()); let r2 = 0, n2 = 0;
  for (const e of ev2) { const tc = trueColor(95, e); if (!tc || e.i % 9 === 4 || underHand(e.at)) continue; n2++; if (e.best === tc) r2++; }
  check(n2 > 15 && r2 === n2, `and reads the colors the same way (${r2}/${n2})`);
  check(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
  await b.close();
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED'); process.exit(fails ? 1 : 0);
})();
