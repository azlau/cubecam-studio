// Turns not marked (cube.turns_from): the state holds up to the frame, only the centers after it; set and cleared in
// the Cube tab, undone with Ctrl+Z, saved in labels.json, hatched on the Moves lane; preview tracking still allowed.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const SP = path.join(__dirname, 'fixtures');
const truth = JSON.parse(fs.readFileSync(SP + '/truth.json'));
const { state: STATE } = JSON.parse(fs.readFileSync(SP + '/state.json'));
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const key = (f, face) => ({ f, corners: truth[f][face].corners, occluded: [], src: 'human' });
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/__test/t.webm', r => r.fulfill({ body: fs.readFileSync(SP + '/test.webm'), contentType: 'video/webm' }));
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  const tracks = [{ id: 'U', face: 'U', rot: 0, keyframes: [0, 72, 144].map(f => key(f, 'U')) }];
  await p.evaluate(async ([st, tracks]) => {
    const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings', { create: true });
    const d = await recs.getDirectoryHandle('tf', { create: true });
    const w = async (n, data) => { const x = await (await d.getFileHandle(n, { create: true })).createWritable(); await x.write(data); await x.close(); };
    await w('video.webm', await (await fetch('/__test/t.webm')).blob());
    await w('frames.json', JSON.stringify({ count: 180, timestamps_us: Array.from({ length: 180 }, (_, i) => Math.round(i * 1e6 / 30)) }));
    await w('meta.json', JSON.stringify({ id: 'tf', name: 'Turns test', created: '2026-12-08T12:00:00Z', video: { width: 640, height: 360, fps_nominal: 30 }, conditions: {} }));
    await w('labels.json', JSON.stringify({ cube: { state: st, source: 'scramble' }, tracks }));
  }, [STATE, tracks]);
  const open = async () => { await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('.rcard'); await p.click('[data-open="tf"]');
    await p.waitForFunction(() => window.__ann?.id === 'tf' && document.querySelector('#annVideo').readyState >= 2); };
  await open();
  const go = async f => { await p.fill('#tFrame', String(f)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(250); };
  const stateAt = f => p.evaluate(f => window.__stateAt(f), f);
  const saved = () => p.evaluate(async () => JSON.parse(await (await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings')).getDirectoryHandle('tf')).getFileHandle('labels.json')).getFile().then(f => f.text())));
  const centers = STATE.replace(/./g, (c, i) => i % 9 === 4 ? c : '?');

  await p.click('.ann-side .tabs button[data-tab="cube"]'); await p.waitForTimeout(150);
  check(await p.locator('#turnsSec [data-act="turnsFrom"]').count() === 1 && await p.locator('#turnsSec [data-act="turnsClear"]').count() === 0, 'Cube tab: Turns not marked offers First turn starts here, no Clear yet');
  await go(100); await p.waitForTimeout(200);
  check(/\(100\)/.test(await p.locator('#turnsSec [data-act="turnsFrom"]').textContent()), 'the button names the current frame');
  await p.click('#turnsSec [data-act="turnsFrom"]'); await p.waitForTimeout(200);
  check(await stateAt(99) === STATE && await stateAt(100) === centers && await stateAt(179) === centers, 'the state holds up to frame 99; from 100 only the centers');
  check(/frame <b>100<\/b>|frame 100/.test(await p.locator('#turnsSec').innerHTML()) && await p.locator('#turnsSec [data-act="turnsClear"]').count() === 1, 'the section says from frame 100, with Clear');
  await p.waitForTimeout(1500);
  check((await saved()).cube.turns_from === 100, 'labels.json: cube.turns_from 100');
  await p.click('.ann-side .tabs button[data-tab="faces"]'); await p.waitForTimeout(150);
  check(await p.locator('#previewSec [data-act="preview"]:not([disabled])').count() === 1, 'preview tracking still offered on a frame after the first turn (the start state is known)');
  await p.click('#annStage', { position: { x: 5, y: 5 } }).catch(() => {}); await p.keyboard.press('Escape');
  await p.keyboard.press('Control+z'); await p.waitForTimeout(200);
  check(await stateAt(150) === STATE, 'Ctrl+Z takes it back');
  await p.keyboard.press('Control+Shift+z'); await p.waitForTimeout(200);
  if (await stateAt(150) !== centers) { await p.keyboard.press('Control+y'); await p.waitForTimeout(200); }
  check(await stateAt(150) === centers, 'redo puts it back');
  await p.waitForTimeout(1500); await open();
  check(await stateAt(120) === centers && await stateAt(50) === STATE, 'kept after reopening');
  await p.click('.ann-side .tabs button[data-tab="cube"]'); await p.waitForTimeout(150);
  await p.screenshot({ path: SP + '/tf_cube.png' });
  await p.click('#turnsSec [data-act="turnsGo"]'); await p.waitForTimeout(300);
  check(await p.evaluate(() => window.__ann.cur) === 100, 'Go to frame 100');
  await p.click('#turnsSec [data-act="turnsClear"]'); await p.waitForTimeout(200);
  check(await stateAt(150) === STATE, 'Clear: the state holds everywhere again');
  await p.waitForTimeout(1500);
  check(!('turns_from' in (await saved()).cube), 'labels.json without turns_from after Clear');
  check(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
  await b.close();
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED'); process.exit(fails ? 1 : 0);
})();
