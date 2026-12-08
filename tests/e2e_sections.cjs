// Cube state sections: the Cube tab sets the state of the section the current frame is in; New section from here,
// Turns not marked from here (only the centers), Delete; undo; saved as cube.sections; cube.turns_from (older files)
// read as a section; preview tracking still allowed.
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
    await w('meta.json', JSON.stringify({ id: 'tf', name: 'Sections test', created: '2026-12-08T12:00:00Z', video: { width: 640, height: 360, fps_nominal: 30 }, conditions: {} }));
    await w('labels.json', JSON.stringify({ cube: { state: st, source: 'scramble' }, tracks }));
  }, [STATE, tracks]);
  const open = async () => { await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('.rcard'); await p.click('[data-open="tf"]');
    await p.waitForFunction(() => window.__ann?.id === 'tf' && document.querySelector('#annVideo').readyState >= 2); };
  await open();
  const go = async f => { await p.fill('#tFrame', String(f)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(250); };
  const stateAt = f => p.evaluate(f => window.__stateAt(f), f);
  const saved = () => p.evaluate(async () => JSON.parse(await (await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings')).getDirectoryHandle('tf')).getFileHandle('labels.json')).getFile().then(f => f.text())));
  const centers = STATE.replace(/./g, (c, i) => i % 9 === 4 ? c : '?');

  const { solved } = await import(path.join(__dirname, '..', 'js', 'cube.js'));
  const cubeTab = async () => { await p.click('.ann-side .tabs button[data-tab="cube"]'); await p.waitForTimeout(150); };
  const act = async a => { await p.click(`#tab-cube [data-act="${a}"]`); await p.waitForTimeout(200); };
  await cubeTab();
  check(/frames 0–179/.test(await p.locator('#secSec h3').textContent()) && await p.locator('#secSec [data-act="secDel"]').count() === 0, 'Cube tab: one section, 0–179, no Delete');
  await go(100); await cubeTab();
  check(/\(100\)/.test(await p.locator('#secSec [data-act="secNew"]').textContent()), 'New section names the current frame');
  await act('secTurns');
  check(await stateAt(99) === STATE && await stateAt(100) === centers && await stateAt(179) === centers, 'Turns not marked from 100: the state holds up to 99, only the centers from 100');
  await p.waitForTimeout(1500);
  let sv = await saved();
  check(sv.cube.sections?.length === 1 && sv.cube.sections[0].f === 100 && sv.cube.sections[0].source === 'turns' && !('turns_from' in sv.cube), 'labels.json: cube.sections [{ f: 100, turns }]');
  await go(50); await cubeTab(); await act('secNew');
  check(await stateAt(50) === STATE && (await p.evaluate(() => window.__ann.labels.cube.sections.length)) === 2, 'New section from 50, in the state the cube is in there');
  await go(60); await cubeTab();
  check(/frames 50–99/.test(await p.locator('#secSec h3').textContent()), 'on frame 60: section 50–99');
  await act('solved');
  const S0 = solved({ top: 'W', front: 'G' });
  check(await stateAt(60) === S0 && await stateAt(49) === STATE && await stateAt(100) === centers, 'Set solved changes only this section (50–99)');
  check(await p.locator('#secSec .chip').count() === 3, 'the sections listed: 3');
  await act('secDel');
  check(await stateAt(60) === STATE && (await p.evaluate(() => window.__ann.labels.cube.sections.length)) === 1, 'Delete this section: 50–99 follow the start again');
  await p.click('#annStage', { position: { x: 5, y: 5 } }).catch(() => {}); await p.keyboard.press('Escape');
  await p.keyboard.press('Control+z'); await p.waitForTimeout(200);
  check(await stateAt(60) === S0, 'Ctrl+Z brings the section back');
  await p.keyboard.press('Control+z'); await p.waitForTimeout(200);
  await p.keyboard.press('Control+z'); await p.waitForTimeout(200);
  check(await stateAt(60) === STATE && await stateAt(120) === centers, 'and back further: only the centers section left');
  await p.click('.ann-side .tabs button[data-tab="predict"]'); await p.waitForTimeout(150);
  check(await p.locator('#previewSec [data-act="preview"]:not([disabled])').count() === 1, 'preview tracking still offered (the start state is known)');
  await cubeTab(); await p.screenshot({ path: SP + '/tf_cube.png' });
  await p.click('#secSec .chip[data-sec="100"]'); await p.waitForTimeout(300);
  check(await p.evaluate(() => window.__ann.cur) === 100, 'a section chip goes to its first frame');
  await p.waitForTimeout(1500);
  // paint a sticker of the selected face from the Faces tab (into this section's state); the centre stays; G again stops
  await go(40); await p.click('.ann-side .tabs button[data-tab="faces"]'); await p.waitForTimeout(150);
  await p.evaluate(() => { window.__ann.sel = window.__ann.labels.tracks[0].id; }); await go(41); await go(40);
  await p.click('[data-fpaint="G"]'); await p.waitForTimeout(150);
  const pb = await stateAt(40); await p.click('.mini [data-occ="0"]'); await p.waitForTimeout(200);
  check(await stateAt(40) === pb && /Not painted: .*(10 times|not a real piece|twice)/.test(await p.locator('.toast').last().textContent()), 'a paint that makes the cube impossible is refused, with the reason');
  await p.click('.mini [data-occ="0"]', { modifiers: ['Shift'] }); await p.waitForTimeout(200);
  const pa = await stateAt(40), mini = await p.evaluate(() => [...document.querySelectorAll('.mini [data-occ]')].map(b => b.textContent).join(''));
  check(pa !== pb && mini[0] === 'G' && await stateAt(120) === centers, `Shift+click paints it anyway (${mini}); the centers-only section is untouched`);
  await p.click('.mini [data-occ="4"]', { modifiers: ['Shift'] }); await p.waitForTimeout(150);
  check(await stateAt(40) === pa, 'the centre is not painted');
  await p.click('[data-fpaint="G"]'); await p.waitForTimeout(150);
  await p.click('.mini [data-occ="1"]'); await p.waitForTimeout(150);
  check(await stateAt(40) === pa && await p.evaluate(() => window.__ann.labels.tracks[0].keyframes.some(k => k.occluded.length)), 'G again: a click marks a sticker covered as before');
  await p.waitForTimeout(1500);
  // in the centers-only section a consistent paint goes through without Shift
  await go(144); await p.waitForTimeout(200);
  if (await p.locator('.mini [data-occ="0"]:not([disabled])').count()) {
    await p.click('[data-fpaint="G"]'); await p.waitForTimeout(150);
    await p.click('.mini [data-occ="0"]'); await p.waitForTimeout(200);
    { const s144 = await stateAt(144), tt = await p.locator('.toast').last().textContent().catch(() => ''); check(s144 !== centers && s144.split('').filter(c => c !== '?').length === 7 && await stateAt(99) === pa, `in the centers-only section a possible color paints at once (only that section) (${s144.split('').filter(c => c !== '?').length} known; ${tt})`); }
    await p.click('[data-fpaint="G"]'); await p.waitForTimeout(150);
  } else check(false, 'the U face is labeled on frame 144');
  await p.waitForTimeout(1500);
  // the first version's cube.turns_from becomes a section
  await p.evaluate(async st => { const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings')).getDirectoryHandle('tf');
    const x = await (await d.getFileHandle('labels.json')).createWritable(); await x.write(JSON.stringify({ cube: { state: st, source: 'scramble', turns_from: 120 }, tracks: [] })); await x.close(); }, STATE);
  await open();
  check(await stateAt(119) === STATE && await stateAt(130) === centers, 'cube.turns_from from an older file: only the centers from 120');
  check(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
  await b.close();
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED'); process.exit(fails ? 1 : 0);
})();
