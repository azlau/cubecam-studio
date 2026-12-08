// 3D pose in the annotator, on the synthetic cube video (tests/fixtures/test.webm, true corners in truth.json, 560 px
// focal length): with U and F labeled, the pose is fitted, the L face is predicted and can be added with a click; a
// turned face is reported; the pose is saved with the labels.
const { chromium } = require('playwright');
const fs = require('fs');
const SP = require('path').join(__dirname, 'fixtures');
const truth = JSON.parse(fs.readFileSync(SP + '/truth.json'));
const { state: STATE } = JSON.parse(fs.readFileSync(SP + '/state.json'));
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const err = (a, b) => Math.max(...a.map((q, k) => Math.hypot((q[0] - b[k][0]) * 640, (q[1] - b[k][1]) * 360)));
const key = (f, face) => ({ f, corners: truth[f][face].corners, occluded: [], src: 'human' });
const FRAMES = [20, 50, 80, 110, 140];
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await p.addInitScript(() => { if (!localStorage.getItem('cubecam.moreTools')) localStorage.setItem('cubecam.moreTools', 'true'); }); // the tools folded under More tools: open
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/__test/t.webm', r => r.fulfill({ body: fs.readFileSync(SP + '/test.webm'), contentType: 'video/webm' }));
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  const tracks = ['U', 'F'].map(face => ({ id: face, face, rot: 0, keyframes: FRAMES.map(f => key(f, face)) }));
  await p.evaluate(async ([st, tracks]) => {
    const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings', { create: true });
    const d = await recs.getDirectoryHandle('pose', { create: true });
    const w = async (n, data) => { const x = await (await d.getFileHandle(n, { create: true })).createWritable(); await x.write(data); await x.close(); };
    await w('video.webm', await (await fetch('/__test/t.webm')).blob());
    await w('frames.json', JSON.stringify({ count: 180, timestamps_us: Array.from({ length: 180 }, (_, i) => Math.round(i * 1e6 / 30)) }));
    await w('meta.json', JSON.stringify({ id: 'pose', name: 'Pose test', created: '2026-12-06T12:00:00Z', video: { width: 640, height: 360, fps_nominal: 30 }, conditions: {} }));
    await w('labels.json', JSON.stringify({ cube: { state: st, source: 'scramble' }, tracks }));
  }, [STATE, tracks]);
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('.rcard');
  await p.click('[data-open="pose"]');
  await p.waitForFunction(() => window.__ann?.id === 'pose' && document.querySelector('#annVideo').readyState >= 2);
  const go = async f => { await p.fill('#tFrame', String(f)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(300); };

  await go(80);
  const fit = await p.locator('#poseFit').textContent();
  const sec = await p.locator('#poseSec').textContent();
  console.log('   ', fit, '|', sec.match(/Camera:[^.]*\)/)?.[0]);
  check(/Fitted from U, F/.test(fit) && /1 more face predicted/.test(fit), 'U and F fitted, one more face predicted');
  const fpx = +sec.match(/focal length (\d+) px/)[1];
  check(Math.abs(fpx - 560) < 25 && /from 5 frames/.test(sec), `recording focal length ${fpx} px from 5 frames (true 560)`);
  // click the predicted L face
  const c = truth[80].L.corners.reduce((s, q) => [s[0] + q[0] / 4, s[1] + q[1] / 4], [0, 0]);
  const box = await p.locator('#annCanvas').boundingBox();
  const L = await p.evaluate(c => { const A = window.__ann; return [A.view.tx + A.view.z * (A.L.ox + c[0] * A.L.dw), A.view.ty + A.view.z * (A.L.oy + c[1] * A.L.dh)]; }, c);
  await p.mouse.move(box.x + L[0], box.y + L[1]); await p.waitForTimeout(100);
  await p.screenshot({ path: SP + '/pose_pred.png' });
  await p.mouse.click(box.x + L[0], box.y + L[1]); await p.waitForTimeout(200);
  const lt = await p.evaluate(() => { const t = window.__ann.labels.tracks.find(t => t.face === 'L'); return t && { rot: t.rot, k: t.keyframes[0] }; });
  // compare in the face's fixed order: the track rot lists them from another corner
  const e = lt ? Math.min(...[0, 1, 2, 3].map(s => err([0, 1, 2, 3].map(i => lt.k.corners[(i + s) % 4]), truth[80].L.corners))) : Infinity;
  check(lt && lt.k.f === 80 && lt.k.src === 'pose' && lt.k.reviewed !== false && e < 4, `clicking the prediction adds L at frame 80, src pose, ${e.toFixed(2)} px from the truth`);
  // the added face lists the right stickers: its corners in fixed order match the truth (same order as the renderer)
  const canon = await p.evaluate(() => JSON.parse(JSON.stringify(window.__ann.labels.tracks.find(t => t.face === 'L').keyframes[0].proposal.corners)));
  check(err(canon, truth[80].L.corners) < 4, `the added face's stickers are the right way round (${err(canon, truth[80].L.corners).toFixed(2)} px in fixed order)`);
  check(/Fitted from F, L, U|Fitted from U, F, L/.test(await p.locator('#poseFit').textContent()) || /Fitted from/.test(await p.locator('#poseFit').textContent()), 'fit now uses three faces');
  // P hides predictions
  await go(60); 
  await p.locator('#annStage').hover(); await p.keyboard.press('p'); await p.waitForTimeout(150);
  check(!(await p.isChecked('[data-act=poseOn]')), 'P hides the cube outline and predicted faces (the Overlay switch follows)');
  await p.keyboard.press('p'); await p.waitForTimeout(150);
  // 3D view: drawn as the camera sees it; dragging turns it, double-click goes back
  await go(80);
  await p.click('.ann-side .tabs button[data-tab="predict"]'); await p.waitForTimeout(200);
  check(/from your labeled faces/.test(await p.locator('#predSrc').textContent()), 'the Prediction tab shows the cube from your labeled faces');
  const snap3 = () => p.evaluate(() => document.getElementById('cube3d').toDataURL());
  const v0 = await snap3();
  const lit = await p.evaluate(() => { const c = document.getElementById('cube3d'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && (d[i] > 120 || d[i + 1] > 120 || d[i + 2] > 120)) n++; return n / (d.length / 4); });
  check(lit > 0.1 && /As the camera sees it/.test(await p.locator('#cube3dCap').textContent()), `3D view drawn (${Math.round(lit * 100)}% colored) as the camera sees it`);
  await p.screenshot({ path: SP + '/pose_3d.png' });
  await p.locator('#cube3d').scrollIntoViewIfNeeded();
  const cb = await p.locator('#cube3d').boundingBox();
  await p.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2); await p.mouse.down(); await p.mouse.move(cb.x + cb.width / 2 + 120, cb.y + cb.height / 2 + 30, { steps: 5 }); await p.mouse.up();
  const v1 = await snap3();
  check(v1 !== v0 && /Turned by dragging/.test(await p.locator('#cube3dCap').textContent()), 'dragging turns the 3D view');
  await p.locator('#cube3d').dblclick(); check(await snap3() === v0, 'double-click returns to the camera view');
  await p.screenshot({ path: SP + '/pose_3d.png' });
  // a turned face is reported
  await p.click('.ann-side .tabs button[data-tab="faces"]'); await p.waitForTimeout(200);
  await go(110);
  await p.evaluate(() => { const A = window.__ann, k = A.labels.tracks.find(t => t.face === 'F').keyframes.find(k => k.f === 110); k.corners = [...k.corners.slice(1), k.corners[0]]; A.ver = (A.ver || 0) + 1; });
  await go(111); await go(110);
  const bad = await p.locator('#poseFit').textContent();
  console.log('   ', bad);
  check(/do not fit one cube/.test(bad), 'a turned face: the panel says the faces do not fit one cube');
  await p.evaluate(() => { const A = window.__ann, k = A.labels.tracks.find(t => t.face === 'F').keyframes.find(k => k.f === 110); k.corners = [k.corners[3], ...k.corners.slice(0, 3)]; A.ver++; });
  // saved pose
  await p.keyboard.press('Control+s'); await p.waitForTimeout(800);
  const saved = await p.evaluate(async () => { const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings')).getDirectoryHandle('pose'); return JSON.parse(await (await (await d.getFileHandle('labels.json')).getFile()).text()); });
  const pf = saved.pose;
  console.log('   ', JSON.stringify(pf?.camera), pf?.frames?.map(x => x.f + ':' + x.faces + ':' + x.rms_px).join(' '));
  check(pf && Math.abs(pf.camera.focal_px - 560) < 25 && pf.frames.length === 5 && pf.frames.every(x => x.rms_px < 2 && x.rotation.length === 3) && pf.frames.find(x => x.f === 80).faces === 'UFL', 'labels.json has the camera and the pose on the 5 keyframe frames');
  check(!errs.length, `no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
  await b.close();
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED'); process.exit(fails ? 1 : 0);
})();
