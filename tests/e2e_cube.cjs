// Whole-cube labeling on the synthetic cube video (true corners in tests/fixtures/truth.json): faces between keyframes
// follow the interpolated 3D pose (closer to the truth than straight lines), a face keyed alone gets a pose from its
// neighbors, and Fit cube (M) places the whole cube from dragged corners and writes every face facing the camera.
const { chromium } = require('playwright');
const fs = require('fs');
const SP = require('path').join(__dirname, 'fixtures');
const truth = JSON.parse(fs.readFileSync(SP + '/truth.json'));
const { state: STATE } = JSON.parse(fs.readFileSync(SP + '/state.json'));
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const err = (a, b) => Math.max(...a.map((q, k) => Math.hypot((q[0] - b[k][0]) * 640, (q[1] - b[k][1]) * 360)));
const key = (f, face) => ({ f, corners: truth[f][face].corners, occluded: [], src: 'human' });
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await p.addInitScript(() => { if (!localStorage.getItem('cubecam.moreTools')) localStorage.setItem('cubecam.moreTools', 'true'); }); // the tools folded under More tools: open
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/__test/t.webm', r => r.fulfill({ body: fs.readFileSync(SP + '/test.webm'), contentType: 'video/webm' }));
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  // U and F keyed every 36 frames from 0 to 144; U alone also at 162
  const K = [0, 36, 72, 108, 144];
  const tracks = [{ id: 'U', face: 'U', rot: 0, keyframes: [...K, 162].map(f => key(f, 'U')) }, { id: 'F', face: 'F', rot: 0, keyframes: K.map(f => key(f, 'F')) }];
  await p.evaluate(async ([st, tracks]) => {
    const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings', { create: true });
    const d = await recs.getDirectoryHandle('cube', { create: true });
    const w = async (n, data) => { const x = await (await d.getFileHandle(n, { create: true })).createWritable(); await x.write(data); await x.close(); };
    await w('video.webm', await (await fetch('/__test/t.webm')).blob());
    await w('frames.json', JSON.stringify({ count: 180, timestamps_us: Array.from({ length: 180 }, (_, i) => Math.round(i * 1e6 / 30)) }));
    await w('meta.json', JSON.stringify({ id: 'cube', name: 'Cube test', created: '2026-12-06T12:00:00Z', video: { width: 640, height: 360, fps_nominal: 30 }, conditions: {} }));
    await w('labels.json', JSON.stringify({ cube: { state: st, source: 'scramble' }, tracks }));
  }, [STATE, tracks]);
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('.rcard');
  await p.click('[data-open="cube"]');
  await p.waitForFunction(() => window.__ann?.id === 'cube' && document.querySelector('#annVideo').readyState >= 2);
  const go = async f => { await p.fill('#tFrame', String(f)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(250); };
  const shown = (face, f) => p.evaluate(([face, f]) => { const A = window.__ann, t = A.labels.tracks.find(t => t.face === face); return window.__trackAt(t, f)?.corners; }, [face, f]);
  const lin = (face, f) => { const a = K.filter(k => k <= f).at(-1), c = K.find(k => k > f), u = (f - a) / (c - a); return truth[a][face].corners.map((q, n) => [q[0] + (truth[c][face].corners[n][0] - q[0]) * u, q[1] + (truth[c][face].corners[n][1] - q[1]) * u]); };

  // 1. 3D interpolation between keyframes
  const eP = [], eL = [];
  for (let f = 1; f < 144; f++) { if (K.includes(f)) continue; for (const face of ['U', 'F']) { eP.push(err(await shown(face, f), truth[f][face].corners)); eL.push(err(lin(face, f), truth[f][face].corners)); } }
  const med = a => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)], mx = a => Math.max(...a);
  console.log(`    keyframes every 36 frames: 3D interpolation median ${med(eP).toFixed(2)} px, max ${mx(eP).toFixed(2)} · straight lines median ${med(eL).toFixed(2)} px, max ${mx(eL).toFixed(2)}`);
  check(med(eP) < 3 && mx(eP) < mx(eL) / 2, 'faces between keyframes follow the 3D pose, much closer than straight lines');
  check(err(await shown('U', 36), truth[36].U.corners) < 1e-6, 'keyframes stay exactly where they were placed');
  await go(54);
  check(/Interpolated between the poses at frames 36 and 72/.test(await p.locator('#poseFit').textContent()), 'panel: pose interpolated between keyframe poses');
  // switching it off gives straight lines again
  await p.locator('label:has([data-act="poseInterp"])').click(); await p.waitForTimeout(150);
  check(err(await shown('U', 54), lin('U', 54)) < 1e-6, '3D interpolation off: straight lines');
  await p.locator('label:has([data-act="poseInterp"])').click(); await p.waitForTimeout(150);

  // the Python loader (tools/cubecam_labels.py) interpolates the same way, from the poses saved in labels.json
  await p.keyboard.press('Control+s'); await p.waitForTimeout(900);
  const files = await p.evaluate(async () => { const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings')).getDirectoryHandle('cube'); const r = async n => (await (await d.getFileHandle(n)).getFile()).text(); return { labels: await r('labels.json'), meta: await r('meta.json') }; });
  const os = require('os'), path = require('path'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cubecam-')), rd = path.join(tmp, 'cube'); fs.mkdirSync(rd);
  fs.writeFileSync(path.join(rd, 'labels.json'), files.labels); fs.writeFileSync(path.join(rd, 'meta.json'), files.meta);
  const py = require('child_process').execFileSync('python3', ['-c', `import sys, json; sys.path.insert(0, ${JSON.stringify(path.join(__dirname, '..', 'tools'))}); import cubecam_labels as c; print(json.dumps(c.expand(${JSON.stringify(rd)})))`]).toString();
  const rows = JSON.parse(py); let dPy = 0;
  for (const r of rows) for (const fc of r.faces) { if (r.frame > 143 || fc.keyframe) continue; dPy = Math.max(dPy, err(fc.corners, await shown(fc.face, r.frame))); }
  check(rows.length > 100 && dPy < 0.15, `Python loader gives the same interpolated corners as the app (within ${dPy.toFixed(3)} px)`);
  fs.rmSync(tmp, { recursive: true });
  // 2. U keyed alone at 162: pose from one face (recording focal + the pose at 144), U interpolated 144..162 follows it
  await go(162);
  const fit1 = await p.locator('#poseFit').textContent(); console.log('   ', fit1);
  check(/Fitted from U alone/.test(fit1), 'a face keyed alone gets a pose');
  const fpred = await p.evaluate(() => window.__posePreds()?.find(q => q.face === 'F')?.corners);
  // the predicted F face uses fixed order = truth order
  check(fpred && err(fpred, truth[162].F.corners) < 4, `the other face predicted from one face: F within ${fpred ? err(fpred, truth[162].F.corners).toFixed(2) : '–'} px`);
  check(err(await shown('U', 153), truth[153].U.corners) < 2.5, `between the two-face pose at 144 and the one-face pose at 162: U within ${err(await shown('U', 153), truth[153].U.corners).toFixed(2)} px`);

  // 3. Fit cube on frame 120 (U, F interpolated there; L not labeled): drag 4 cube corners to the true corners
  await go(120);
  await p.locator('#annStage').hover(); await p.keyboard.press('m'); await p.waitForTimeout(150);
  check(await p.evaluate(() => !!window.__ann.cube), 'M starts Fit cube');
  const pts = await p.evaluate(async (tr) => {
    const { cornerPoints, faceCorners3D } = await import('/js/pose.js');
    const A = window.__ann, cs = cornerPoints(A.cube.pose).filter(c => c.visible);
    const out = [];
    for (const c of cs) { // where this cube corner really is: a face corner with the same 3D point
      let at = null; for (const face of Object.keys(tr)) faceCorners3D(face).forEach((X, i) => { if (X.every((v, k) => v === c.X[k])) at = tr[face].corners[i]; });
      if (!at) continue;
      const S = x => [A.view.tx + A.view.z * (A.L.ox + x[0] * A.L.dw), A.view.ty + A.view.z * (A.L.oy + x[1] * A.L.dh)];
      out.push({ from: S(c.at), to: S(at) });
    }
    return out;
  }, truth[120]);
  const box = await p.locator('#annCanvas').boundingBox();
  // first nudge the whole cube (drag inside it), then pin corners
  const mid = pts.reduce((s, q) => [s[0] + q.from[0] / pts.length, s[1] + q.from[1] / pts.length], [0, 0]);
  await p.mouse.move(box.x + mid[0], box.y + mid[1]); await p.mouse.down(); await p.mouse.move(box.x + mid[0] + 15, box.y + mid[1] - 10, { steps: 4 }); await p.mouse.up();
  const after = await p.evaluate(() => window.__ann.labels.tracks.map(t => t.face + (t.keyframes.some(k => k.f === 120) ? '*' : '')).join(' '));
  check(/U\*/.test(after) && /F\*/.test(after), `moving the cube writes keyframes on this frame (${after})`);
  // drag 5 visible corners onto the truth, re-reading where the handles are before each drag (each drag moves the cube)
  const handles = () => p.evaluate(async (tr) => {
    const { cornerPoints, faceCorners3D } = await import('/js/pose.js');
    const A = window.__ann, S = x => [A.view.tx + A.view.z * (A.L.ox + x[0] * A.L.dw), A.view.ty + A.view.z * (A.L.oy + x[1] * A.L.dh)];
    return cornerPoints(A.cube.pose).filter(c => c.visible).map(c => { let at = null; for (const face of Object.keys(tr)) faceCorners3D(face).forEach((X, i) => { if (X.every((v, k) => v === c.X[k])) at = tr[face].corners[i]; }); return at && { i: c.i, from: S(c.at), to: S(at) }; }).filter(Boolean);
  }, truth[120]);
  const order = (await handles()).slice(0, 5).map(q => q.i);
  for (const i of order) {
    const q = (await handles()).find(h => h.i === i);
    await p.mouse.move(box.x + q.from[0], box.y + q.from[1]); await p.mouse.down(); await p.mouse.move(box.x + q.to[0], box.y + q.to[1], { steps: 4 }); await p.mouse.up();
  }
  const res = await p.evaluate(() => window.__ann.labels.tracks.map(t => ({ face: t.face, k: t.keyframes.find(k => k.f === 120) })).filter(x => x.k).map(x => ({ face: x.face, src: x.k.src, fixed: JSON.parse(JSON.stringify(x.k)).corners, rot: window.__ann.labels.tracks.find(t => t.face === x.face).rot })));
  const orderFree = (a, b2) => Math.min(...[0, 1, 2, 3].map(s => err([0, 1, 2, 3].map(i => a[(i + s) % 4]), b2)));
  const e3 = Object.fromEntries(res.map(r => [r.face, +orderFree(r.fixed, truth[120][r.face].corners).toFixed(2)]));
  console.log('    after pinning corners:', JSON.stringify(e3), res.map(r => r.face + ':' + r.src).join(' '));
  check(['U', 'F', 'L'].every(f => e3[f] != null && e3[f] < 3), 'Fit cube: U, F and the new L face land within 3 px of the truth');
  check(res.find(r => r.face === 'L').src === 'cube', 'a face added by Fit cube is marked src "cube"');
  await p.screenshot({ path: SP + '/cube_fit.png' });
  await p.keyboard.press('Escape'); check(await p.evaluate(() => !window.__ann.cube), 'Esc ends Fit cube');
  await p.keyboard.press('Control+z'); await p.waitForTimeout(150);
  check(err(await shown('U', 120), truth[120].U.corners) < 20, 'Ctrl+Z undoes the last cube change');
  check(!errs.length, `no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
  await b.close();
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED'); process.exit(fails ? 1 : 0);
})();
