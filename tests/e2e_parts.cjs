// Parts of faces (labels.pieces): no longer made from New face (Points mode replaced them), but parts saved earlier
// load, are drawn and selectable, take 1–6, their corners drag, Delete removes one, undo brings it back, they are
// saved and come back after a reload; whole faces are not touched.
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
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const P = [T[0], T[1], lerp(T[1], T[2], 1 / 3), lerp(T[0], T[3], 1 / 3)], P2 = [lerp(T[0], T[3], 2 / 3), lerp(T[1], T[2], 2 / 3), T[2], T[3]];
  await p.evaluate(async ([st, face, T, P, P2]) => {
    localStorage.removeItem('cubecam.partSize');
    const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings', { create: true });
    const d = await recs.getDirectoryHandle('parts', { create: true });
    const w = async (n, data) => { const x = await (await d.getFileHandle(n, { create: true })).createWritable(); await x.write(data); await x.close(); };
    await w('video.webm', await (await fetch('/__test/t.webm')).blob());
    await w('frames.json', JSON.stringify({ count: 180, timestamps_us: Array.from({ length: 180 }, (_, i) => Math.round(i * 1e6 / 30)) }));
    await w('meta.json', JSON.stringify({ id: 'parts', name: 'Parts test', created: '2026-12-08T12:00:00Z', video: { width: 640, height: 360, fps_nominal: 30 }, conditions: {} }));
    await w('labels.json', JSON.stringify({ cube: { state: st, source: 'scramble' }, tracks: [{ id: 'a', face, rot: 0, keyframes: [{ f: 60, corners: T, occluded: [] }] }], pieces: [{ id: 'p1', f: 60, face, rows: 1, cols: 3, corners: P }, { id: 'p2', f: 60, face, rows: 1, cols: 3, corners: P2 }] }));
  }, [STATE, face, T, P, P2]);
  await p.reload(); await p.waitForSelector('.rcard');
  await p.click('[data-open="parts"]');
  await p.waitForFunction(() => window.__ann?.id === 'parts' && document.querySelector('#annVideo').readyState >= 2);
  const A = (fn, arg) => p.evaluate(fn, arg);
  const go = async f => { await p.fill('#tFrame', String(f)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(350); };
  const scr = ([x, y]) => A(([x, y]) => { const A = window.__ann, r = document.querySelector('#annCanvas').getBoundingClientRect(); return [r.left + A.view.tx + A.view.z * (A.L.ox + x * A.L.dw), r.top + A.view.ty + A.view.z * (A.L.oy + y * A.L.dh)]; }, [x, y]);
  const pieces = () => A(() => (window.__ann.labels.pieces || []).map(x => ({ ...x })));

  await go(60);
  await p.keyboard.press('n'); await p.waitForTimeout(100);
  check(await p.locator('#modePill [data-pact^=size]').count() === 0, 'New face no longer offers part sizes (Points mode does turns)');
  await p.keyboard.press('Escape');
  let pc = await pieces();
  check(pc.length === 2 && pc.every(x => x.rows === 1 && x.cols === 3 && x.f === 60), `parts saved earlier load (${pc.length})`);
  // select the first part by clicking inside it
  const mid = await scr(pc[0].corners.reduce((s, c) => [s[0] + c[0] / 4, s[1] + c[1] / 4], [0, 0]));
  await p.mouse.click(mid[0], mid[1]); await p.waitForTimeout(150);
  check(/Part of a face · 1×3/.test(await p.textContent('#pieceSec')), 'clicking a part selects it; the side panel shows it');
  await p.keyboard.press('3'); await p.waitForTimeout(100);
  check((await pieces())[0].face === 'F', '3 sets its face (F)');
  const c0 = await scr(pc[0].corners[2]);
  await p.mouse.move(c0[0], c0[1]); await p.mouse.down(); await p.mouse.move(c0[0] + 12, c0[1] + 8, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(150);
  pc = await pieces();
  check(Math.hypot((pc[0].corners[2][0] - P[2][0]) * 640, (pc[0].corners[2][1] - P[2][1]) * 360) > 3, 'its corner drags');
  check(await A(() => window.__ann.labels.tracks[0].keyframes.length) === 1, 'whole faces untouched');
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
  check(errs.length === 0, 'no page errors: ' + errs.join(' | '));
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL CHECKS PASSED');
  process.exit(fails ? 1 : 0);
})();
