// Line up from the cube's shape: on the synthetic cube video, U and F labeled, L on three of them on keyframes; some keyframes list
// their corners from another corner (as on a solved or stickerless cube, where the colors cannot tell). The 3D pose
// panel says how many frames with 2 or more faces fit no cube, and its button turns exactly those keyframes back
// (also a keyframe of one face alone, from the pose around it); Ctrl+Z undoes. While labeling, an edit on a frame lines
// up that frame's keyframes at once (Ctrl+Z takes it back for good). Library → Bring labels up to date does it to
// every recording, with a backup.
const { chromium } = require('playwright');
const fs = require('fs');
const SP = require('path').join(__dirname, 'fixtures');
const truth = JSON.parse(fs.readFileSync(SP + '/truth.json'));
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const shift = (cs, s) => cs.map((_, i) => cs[(i + s) % 4]);
const FRAMES = [20, 50, 80, 110, 140];
const BAD = { 'U50': 1, 'F110': 2, 'L80': 3, 'U65': 1 }; // keyframes listed from another corner (U65: U alone)
const key = (f, face) => ({ f, corners: shift(truth[f][face].corners, BAD[face + f] || 0), occluded: [], src: 'human' });
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await p.addInitScript(() => { localStorage.setItem('cubecam.moreTools', 'true'); localStorage.setItem('cubecam.autoColors', 'false'); });
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/__test/t.webm', r => r.fulfill({ body: fs.readFileSync(SP + '/test.webm'), contentType: 'video/webm' }));
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  const FR = { U: [...FRAMES, 65].sort((x, y) => x - y), F: FRAMES, L: [50, 80, 110] };
  const tracks = ['U', 'F', 'L'].map(face => ({ id: face, face, rot: 0, keyframes: FR[face].map(f => key(f, face)) }));
  const write = () => p.evaluate(async tracks => {
    const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings', { create: true });
    try { await recs.removeEntry('shape', { recursive: true }); } catch { /* first run */ }
    const d = await recs.getDirectoryHandle('shape', { create: true });
    const w = async (n, data) => { const x = await (await d.getFileHandle(n, { create: true })).createWritable(); await x.write(data); await x.close(); };
    await w('video.webm', await (await fetch('/__test/t.webm')).blob());
    await w('frames.json', JSON.stringify({ count: 180, timestamps_us: Array.from({ length: 180 }, (_, i) => Math.round(i * 1e6 / 30)) }));
    await w('meta.json', JSON.stringify({ id: 'shape', name: 'Shape test', created: '2026-12-08T12:00:00Z', video: { width: 640, height: 360, fps_nominal: 30 }, conditions: {} }));
    await w('labels.json', JSON.stringify({ cube: { state: 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB'.replace(/./g, c => ({ U: 'W', R: 'R', F: 'G', D: 'Y', L: 'O', B: 'B' })[c]), source: 'solved' }, tracks }));
  }, tracks);
  await write();
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('.rcard');
  await p.click('[data-open="shape"]');
  await p.waitForFunction(() => window.__ann?.id === 'shape' && document.querySelector('#annVideo').readyState >= 2);
  await p.evaluate(() => { window.__ann.sel = 'U'; }); await p.keyboard.press('ArrowRight'); await p.waitForTimeout(300);
  const kf = (face, f) => p.evaluate(([face, f]) => window.__ann.labels.tracks.find(t => t.face === face).keyframes.find(k => k.f === f).corners, [face, f]);
  const same = (a, c) => a.every((q, i) => Math.hypot(q[0] - c[i][0], q[1] - c[i][1]) < 1e-4); // labels.json keeps 5 decimals
  { // while labeling: an edit on frame 110 lines up the keyframes there, and only there
    await p.fill('#tFrame', '110'); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(300);
    await p.evaluate(() => window.__edited()); await p.waitForTimeout(900);
    check(same(await kf('F', 110), truth[110].F.corners) && !same(await kf('U', 50), truth[50].U.corners), 'an edit on frame 110 lines up F there at once (frame 50 is left for its own edit)');
    check(/corners re-listed/.test(await p.locator('.toast').last().textContent().catch(() => '')), 'and says so');
    await p.keyboard.press('Control+z'); await p.waitForTimeout(900);
    check(!same(await kf('F', 110), truth[110].F.corners), 'Ctrl+Z takes it back, and it is not lined up again');
    await p.fill('#tFrame', '1'); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(300);
  }
  const warn = await p.locator('#unfitWarn').textContent().catch(() => '');
  check(/3 of 5 frames/.test(warn) && /50/.test(warn) && /80/.test(warn) && /110/.test(warn), 'the pose panel: 3 of 5 frames with 2+ faces fit no cube (50, 80, 110): ' + warn.slice(0, 60));
  await p.click('#unfitWarn [data-act="shapeLineUp"]'); await p.waitForTimeout(400);
  const got = await p.evaluate(() => Object.fromEntries(window.__ann.labels.tracks.flatMap(t => t.keyframes.map(k => [t.face + k.f, k.corners]))));
  const near = (a, c) => a.every((q, i) => Math.hypot(q[0] - c[i][0], q[1] - c[i][1]) < 1e-6);
  const wrong = Object.keys(got).filter(k => { const f = +k.slice(1), face = k[0]; return !near(got[k], truth[f][face].corners); });
  check(!wrong.length, 'every keyframe lists its corners as the truth does again (U65, alone, too)' + (wrong.length ? ': ' + wrong.join(' ') : ''));
  check(!(await p.locator('#unfitWarn').count()), 'no frame left that fits no cube');
  await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
  check(await p.evaluate(() => { const k = window.__ann.labels.tracks.find(t => t.face === 'F').keyframes.find(k => k.f === 110); return !!k; }) && /3 of 5/.test(await p.locator('#unfitWarn').textContent().catch(() => '')), 'Ctrl+Z undoes it');
  { // Library → Bring labels up to date: the same recording written again with the corners listed wrong
    await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('.rcard');
    await write(); await p.reload(); await p.waitForSelector('.rcard');
    check(await p.locator('#libCards.list .rrow').count() >= 1 && /keyframes/.test(await p.textContent('#libStats')), 'the Library lists recordings in rows under one summary line');
    await p.click('#libView [data-view=grid]'); const g = await p.locator('#libCards:not(.list) .rcard:not(.rrow)').count(); await p.click('#libView [data-view=list]');
    check(g >= 1 && await p.locator('#libCards.list .rrow').count() >= 1, 'the Grid/List switch changes the layout');
    await p.click('#libMore > summary'); check(await p.isVisible('#libUpgrade'), 'More opens the menu'); await p.click('#libStats'); check(!(await p.isVisible('#libUpgrade')), 'a click elsewhere closes it');
    if (!(await p.$eval('#libMore', d => d.open))) await p.click('#libMore > summary'); await p.click('#libUpgrade'); await p.click('#dlg button[value="ok"]');
    await p.waitForSelector('#upgradeRes', { timeout: 30000 });
    const txt = await p.locator('#upgradeRes').textContent();
    check(/Shape test/.test(txt) && /4 keyframes lined up/.test(txt), 'the library lines up the 4 keyframes: ' + txt.replace(/\s+/g, ' ').slice(0, 120));
    const saved = await p.evaluate(async () => { const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings')).getDirectoryHandle('shape'); const names = []; for await (const [n] of d.entries()) names.push(n); return { names, L: JSON.parse(await (await (await d.getFileHandle('labels.json')).getFile()).text()) }; });
    const all = saved.L.tracks.flatMap(t => t.keyframes.map(k => [t.face, k]));
    const off = all.filter(([face, k]) => !same(k.corners, truth[k.f][face].corners)).map(([face, k]) => face + k.f + ':' + JSON.stringify(k.corners.map(q => q.map(v => +v.toFixed(3)))) + ' vs ' + JSON.stringify(truth[k.f][face].corners.map(q => q.map(v => +v.toFixed(3)))));
    check(!off.length, 'labels.json in the folder has every keyframe lined up' + (off.length ? ': ' + off.join(' ') : ''));
    check(saved.names.some(n => /^labels\.backup-\d{8}_\d{6}\.json$/.test(n)), 'and a backup of the old labels.json: ' + saved.names.join(' '));
    await p.click('#dlg button[value="ok"]');
  }
  check(errs.length === 0, 'no page errors: ' + errs.join(' | '));
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL CHECKS PASSED');
  process.exit(fails ? 1 : 0);
})();
