// Points mode (O): the cube's corners and groove crossings are drawn where the pose puts them; a dot drags (moved),
// Enter confirms the rest, Delete resets one, a turning layer is picked in the bar and one drag of its points turns
// it; J goes to the middle of the next move without points; points and turns are saved and come back after a reload.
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
  const tracks = ['U', 'F', 'L'].map((face, i) => ({ id: 't' + i, face, rot: 0, keyframes: [60, 100, 110].map(f => ({ f, corners: truth[f][face].corners, occluded: [] })) }));
  await p.evaluate(async ([st, tracks]) => {
    const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings', { create: true });
    const d = await recs.getDirectoryHandle('pts', { create: true });
    const w = async (n, data) => { const x = await (await d.getFileHandle(n, { create: true })).createWritable(); await x.write(data); await x.close(); };
    await w('video.webm', await (await fetch('/__test/t.webm')).blob());
    await w('frames.json', JSON.stringify({ count: 180, timestamps_us: Array.from({ length: 180 }, (_, i) => Math.round(i * 1e6 / 30)) }));
    await w('meta.json', JSON.stringify({ id: 'pts', name: 'Points test', created: '2026-12-08T12:00:00Z', video: { width: 640, height: 360, fps_nominal: 30 }, conditions: {} }));
    await w('labels.json', JSON.stringify({ cube: { state: st, source: 'scramble' }, tracks, moves: [{ f0: 100, f1: 110, move: 'R' }] }));
  }, [STATE, tracks]);
  await p.reload(); await p.waitForSelector('.rcard');
  await p.click('[data-open="pts"]');
  await p.waitForFunction(() => window.__ann?.id === 'pts' && document.querySelector('#annVideo').readyState >= 2);
  const A = (fn, arg) => p.evaluate(fn, arg);
  const go = async f => { await p.fill('#tFrame', String(f)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(350); };
  const scr = ([x, y]) => A(([x, y]) => { const A = window.__ann, r = document.querySelector('#annCanvas').getBoundingClientRect(); return [r.left + A.view.tx + A.view.z * (A.L.ox + x * A.L.dw), r.top + A.view.ty + A.view.z * (A.L.oy + y * A.L.dh)]; }, [x, y]);
  const pts = () => A(() => (window.__ann.labels.points || []).map(x => ({ ...x })));
  const dots = () => A(() => window.__annDebug.framePoints());

  await go(150);
  await p.keyboard.press('o'); await p.waitForTimeout(100);
  check(await A(() => window.__ann.mode) !== 'points', 'no pose on a frame without labels: Points does not start');
  await go(60);
  await p.click('#tPoints'); await p.waitForTimeout(150);
  check(await A(() => window.__ann.mode) === 'points', 'the Points button starts Points mode');
  let D = await dots();
  check(D.length >= 25 && D.every(q => !q.src), `dots drawn where the pose puts them (${D.length}), none checked yet`);
  check(await p.locator('#modePill [data-pact^=layer]').count() === 10, 'the bar has No turn and the 9 layers');
  // the cube corner nearest the image centre: drag it a little
  const q0 = D.filter(q => q.id.split(',').every(v => v === '0' || v === '3')).sort((a, b) => b.facing - a.facing)[0];
  const s0 = await scr(q0.at);
  await p.mouse.move(s0[0], s0[1]); await p.mouse.down(); await p.mouse.move(s0[0] + 10, s0[1] + 6, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(150);
  let P = await pts();
  check(P.length === 1 && P[0].id === q0.id && P[0].src === 'moved' && P[0].f === 60, `a dot drags: saved as moved (${JSON.stringify(P.map(x => [x.id, x.src]))})`);
  check(Math.hypot((P[0].at[0] - q0.at[0]) * 640, (P[0].at[1] - q0.at[1]) * 360) > 3, 'it moved');
  await p.keyboard.press('Enter'); await p.waitForTimeout(150);
  P = await pts(); const N0 = D.length;
  check(P.length === D.length && P.filter(x => x.src === 'confirmed').length === D.length - 1, `Enter confirms the rest (${P.length})`);
  check(/Points \d+\/\d+/.test(await p.textContent('#modePill')), 'the bar counts checked points');
  // Delete resets the dot under the pointer
  const s1 = await scr(P.find(x => x.id === q0.id).at);
  await p.mouse.move(s1[0], s1[1]); await p.keyboard.press('Delete'); await p.waitForTimeout(120);
  check((await pts()).length === D.length - 1 && !(await pts()).some(x => x.id === q0.id), 'Delete resets the dot under the pointer');
  await p.keyboard.press('Control+z'); await p.waitForTimeout(120);
  check((await pts()).some(x => x.id === q0.id && x.src === 'moved'), 'undo brings it back');

  // a turn: J goes to the middle of the move, pick R, drag one of its points
  await p.keyboard.press('j'); await p.waitForTimeout(400);
  check(await A(() => window.__ann.cur) === 105, `J: the middle of the next move without points (${await A(() => window.__ann.cur)})`);
  check(await A(() => window.__ann.mode) === 'points', 'still in Points mode');
  await p.click('#modePill [data-pact=layerR]'); await p.waitForTimeout(150);
  check(await A(() => JSON.stringify(window.__ann.labels.turns)) === JSON.stringify([{ f: 105, layer: 'R', angle: 0 }]), 'picking R sets the turn on this frame');
  D = await dots();
  const ld = D.filter(q => q.body === 'layer').sort((a, b) => b.facing - a.facing);
  check(ld.length >= 4, `the R layer's points are its own (${ld.length})`);
  if (ld.length) {
    const s2 = await scr(ld[0].at), ctr = await scr(D.reduce((s, q) => [s[0] + q.at[0] / D.length, s[1] + q.at[1] / D.length], [0, 0]));
    // move perpendicular to the centre-to-point direction
    const dx = s2[0] - ctr[0], dy = s2[1] - ctr[1], n = Math.hypot(dx, dy) || 1;
    await p.mouse.move(s2[0], s2[1]); await p.mouse.down(); await p.mouse.move(s2[0] - dy / n * 25, s2[1] + dx / n * 25, { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(200);
    const tr = await A(() => window.__ann.labels.turns[0]);
    check(Math.abs(tr.angle) > 3, `one drag of a layer point turns the layer (${tr.angle.toFixed(1)}°)`);
    check(!(await pts()).some(x => x.f === 105), 'turning the layer moves no single point');
    const D2 = await dots(), a2 = D2.find(q => q.id === ld[0].id);
    check(a2 && Math.hypot((a2.at[0] - ld[0].at[0]) * 640, (a2.at[1] - ld[0].at[1]) * 360) > 5, 'its dots follow the turn');
    check(await A(() => window.__ann.pdrag) === 'dot', 'after the turn, drags move single points again');
  }
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT + '_points.png' });
  await p.keyboard.press('Escape'); await p.waitForTimeout(100);
  check(await A(() => window.__ann.mode) === 'select', 'Esc leaves Points');
  // saved and loaded
  await p.waitForTimeout(1500);
  const saved = await p.evaluate(async () => { const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings')).getDirectoryHandle('pts'); return JSON.parse(await (await (await d.getFileHandle('labels.json')).getFile()).text()); });
  check(saved.points?.length === N0 && saved.points.every(x => x.at.length === 2 && Number.isFinite(x.t_us)), `labels.json holds the points (${saved.points?.length})`);
  check(saved.turns?.length === 1 && saved.turns[0].layer === 'R', 'and the turn');
  await p.reload(); await p.waitForSelector('.rcard'); await p.click('[data-open="pts"]');
  await p.waitForFunction(() => window.__ann?.id === 'pts' && document.querySelector('#annVideo').readyState >= 2);
  check((await pts()).length === N0 && (await A(() => window.__ann.labels.turns.length)) === 1, 'points and turns come back after a reload');
  check(errs.length === 0, 'no page errors: ' + errs.join(' | '));
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL CHECKS PASSED');
  process.exit(fails ? 1 : 0);
})();
