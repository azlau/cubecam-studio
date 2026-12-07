// Parts of faces: N, then G picks a size (2×3, 1×3, …); 4 clicks place a part with its own corners on this frame; it
// is drawn with its grid, takes the face it lies on (1–6 changes it), its corners drag, Delete removes it, undo brings
// it back, it is saved in labels.json (pieces) and comes back after a reload; whole faces are not touched.
const { chromium } = require('playwright');
const fs = require('fs');
const SP = require('path').join(__dirname, 'fixtures');
const truth = JSON.parse(fs.readFileSync(SP + '/truth.json'));
const { state: STATE } = JSON.parse(fs.readFileSync(SP + '/state.json'));
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/__test/t.webm', r => r.fulfill({ body: fs.readFileSync(SP + '/test.webm'), contentType: 'video/webm' }));
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  const face = Object.keys(truth[60]).find(k => truth[60][k]?.nz > 0.6);
  const T = truth[60][face].corners;
  await p.evaluate(async ([st, face, T]) => {
    localStorage.removeItem('cubecam.partSize');
    const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings', { create: true });
    const d = await recs.getDirectoryHandle('parts', { create: true });
    const w = async (n, data) => { const x = await (await d.getFileHandle(n, { create: true })).createWritable(); await x.write(data); await x.close(); };
    await w('video.webm', await (await fetch('/__test/t.webm')).blob());
    await w('frames.json', JSON.stringify({ count: 180, timestamps_us: Array.from({ length: 180 }, (_, i) => Math.round(i * 1e6 / 30)) }));
    await w('meta.json', JSON.stringify({ id: 'parts', name: 'Parts test', created: '2026-12-08T12:00:00Z', video: { width: 640, height: 360, fps_nominal: 30 }, conditions: {} }));
    await w('labels.json', JSON.stringify({ cube: { state: st, source: 'scramble' }, tracks: [{ id: 'a', face, rot: 0, keyframes: [{ f: 60, corners: T, occluded: [] }] }] }));
  }, [STATE, face, T]);
  await p.reload(); await p.waitForSelector('.rcard');
  await p.click('[data-open="parts"]');
  await p.waitForFunction(() => window.__ann?.id === 'parts' && document.querySelector('#annVideo').readyState >= 2);
  const A = (fn, arg) => p.evaluate(fn, arg);
  const go = async f => { await p.fill('#tFrame', String(f)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(350); };
  const scr = ([x, y]) => A(([x, y]) => { const A = window.__ann, r = document.querySelector('#annCanvas').getBoundingClientRect(); return [r.left + A.view.tx + A.view.z * (A.L.ox + x * A.L.dw), r.top + A.view.ty + A.view.z * (A.L.oy + y * A.L.dh)]; }, [x, y]);
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const pieces = () => A(() => (window.__ann.labels.pieces || []).map(x => ({ ...x })));

  await go(60);
  await p.keyboard.press('n'); await p.waitForTimeout(100);
  check(await p.locator('#modePill [data-pact^=size]').count() === 6, 'New face shows the sizes: a whole face or part of one');
  check(/Tap or click the 4 corners of one face/.test(await p.textContent('#modePill')), 'starts as a whole face (3×3)');
  await p.keyboard.press('g'); await p.keyboard.press('g'); await p.waitForTimeout(100);
  check(/Part of a face, 1×3/.test(await p.textContent('#modePill')) && await p.getAttribute('#modePill [data-pact=size2]', 'aria-pressed') === 'true', 'G cycles to 1×3');
  await p.click('#modePill [data-pact=size1]'); await p.waitForTimeout(100);
  check(/Part of a face, 2×3/.test(await p.textContent('#modePill')), 'a size button picks 2×3');
  await p.click('#modePill [data-pact=size2]'); await p.waitForTimeout(100);
  // the top row of the face: corners 0 → 1 along the 3-cell side, then down a third
  const P = [T[0], T[1], lerp(T[1], T[2], 1 / 3), lerp(T[0], T[3], 1 / 3)];
  for (const q of P) { const s = await scr(q); await p.mouse.click(s[0], s[1]); await p.waitForTimeout(60); }
  await p.waitForTimeout(200);
  let pc = await pieces();
  check(pc.length === 1 && pc[0].rows === 1 && pc[0].cols === 3 && pc[0].f === 60, `4 clicks place a 1×3 part on frame 60 (${JSON.stringify(pc.map(x => [x.rows, x.cols, x.f]))})`);
  check(pc[0]?.face === face, `it takes the face it lies on (${pc[0]?.face}, expected ${face})`);
  check(pc[0] && Math.max(...pc[0].corners.map((c, i) => Math.hypot((c[0] - P[i][0]) * 640, (c[1] - P[i][1]) * 360))) < 2, 'its corners are where they were clicked, in click order');
  check(await A(() => window.__ann.mode) === 'select' && await A(() => window.__ann.labels.tracks.length) === 1 && await A(() => window.__ann.labels.tracks[0].keyframes.length) === 1, 'back to selecting; whole faces untouched');
  check(/Part of a face · 1×3/.test(await p.textContent('#pieceSec')), 'the side panel shows the part');
  await p.keyboard.press('3'); await p.waitForTimeout(100);
  check((await pieces())[0].face === 'F', '3 sets its face (F)');
  // drag a corner
  const c0 = await scr(pc[0].corners[2]);
  await p.mouse.move(c0[0], c0[1]); await p.mouse.down(); await p.mouse.move(c0[0] + 12, c0[1] + 8, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(150);
  pc = await pieces();
  check(Math.hypot((pc[0].corners[2][0] - P[2][0]) * 640, (pc[0].corners[2][1] - P[2][1]) * 360) > 3, 'its corner drags');
  // a second part, 1×3 again (the size is remembered)
  await p.keyboard.press('n'); await p.waitForTimeout(80);
  check(/1×3/.test(await p.textContent('#modePill')), 'the size is remembered');
  const P2 = [lerp(T[0], T[3], 2 / 3), lerp(T[1], T[2], 2 / 3), T[2], T[3]];
  for (const q of P2) { const s = await scr(q); await p.mouse.click(s[0], s[1]); await p.waitForTimeout(60); }
  await p.waitForTimeout(200);
  check((await pieces()).length === 2, 'two parts on one frame (layers pulled apart)');
  if (process.env.SHOT) { await p.screenshot({ path: process.env.SHOT + '_parts.png' }); await p.keyboard.press('n'); await p.waitForTimeout(100); await p.screenshot({ path: process.env.SHOT + '_pill.png', clip: { x: 0, y: 500, width: 1440, height: 400 } }); await p.keyboard.press('Escape'); }
  await p.keyboard.press('Delete'); await p.waitForTimeout(150);
  check((await pieces()).length === 1, 'Delete removes the selected part');
  await p.keyboard.press('Control+z'); await p.waitForTimeout(150);
  check((await pieces()).length === 2, 'undo brings it back');
  await go(61);
  check(!(await A(() => (window.__ann.labels.pieces || []).some(x => x.f === 61))), 'parts are on their own frame only');
  // saved and loaded
  await p.waitForTimeout(1500);
  const saved = await p.evaluate(async () => { const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings')).getDirectoryHandle('parts'); return JSON.parse(await (await (await d.getFileHandle('labels.json')).getFile()).text()); });
  check(saved.pieces?.length === 2 && saved.pieces.every(x => x.rows === 1 && x.cols === 3 && x.corners.length === 4 && Number.isFinite(x.t_us)), `labels.json holds the parts (${saved.pieces?.length})`);
  await p.reload(); await p.waitForSelector('.rcard'); await p.click('[data-open="parts"]');
  await p.waitForFunction(() => window.__ann?.id === 'parts' && document.querySelector('#annVideo').readyState >= 2);
  check((await pieces()).length === 2, 'parts come back after a reload');
  await go(60);
  check(await p.locator('#pieceFrames [data-tf="60"]').count() === 1, 'the Faces tab lists the frames with parts');
  await p.keyboard.press('n'); await p.keyboard.press('Escape'); await p.waitForTimeout(80);
  check(await A(() => window.__ann.mode) === 'select', 'Esc leaves New face');
  check(errs.length === 0, 'no page errors: ' + errs.join(' | '));
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL CHECKS PASSED');
  process.exit(fails ? 1 : 0);
})();
