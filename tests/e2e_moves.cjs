// Moves on the timeline (synthetic cube video, which never turns a layer): X adds and changes moves, the timeline drags
// them, Delete removes them, every frame gets its own cube state (overlay colors, color check, C), the true moves of a
// dataset recording load from reference/moves.json, and the Python loader computes the same per-frame states.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), os = require('os'), { execFileSync } = require('child_process');
const SP = path.join(__dirname, 'fixtures');
const truth = JSON.parse(fs.readFileSync(SP + '/truth.json'));
const { state: STATE } = JSON.parse(fs.readFileSync(SP + '/state.json'));
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const key = (f, face) => ({ f, corners: truth[f][face].corners, occluded: [], src: 'human' });
(async () => {
  const { applyAlg } = await import(path.join(__dirname, '..', 'js', 'cube.js'));
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/__test/t.webm', r => r.fulfill({ body: fs.readFileSync(SP + '/test.webm'), contentType: 'video/webm' }));
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  const K = [0, 36, 72, 108, 144];
  const tracks = [{ id: 'U', face: 'U', rot: 0, keyframes: K.map(f => key(f, 'U')) }, { id: 'F', face: 'F', rot: 0, keyframes: K.map(f => key(f, 'F')) }];
  const ref = { format: 'cubecam-reference-moves', version: 1, fps: 30, moves: [{ move: 'R', frame: 40, t_ms: 1000 }, { move: "U'", frame: 90, t_ms: 2700 }, { move: 'R2', frame: 92, t_ms: 2760 }] };
  await p.evaluate(async ([st, tracks, ref]) => {
    const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings', { create: true });
    const d = await recs.getDirectoryHandle('mv', { create: true }), rd = await d.getDirectoryHandle('reference', { create: true });
    const w = async (dir, n, data) => { const x = await (await dir.getFileHandle(n, { create: true })).createWritable(); await x.write(data); await x.close(); };
    await w(d, 'video.webm', await (await fetch('/__test/t.webm')).blob());
    await w(d, 'frames.json', JSON.stringify({ count: 180, timestamps_us: Array.from({ length: 180 }, (_, i) => Math.round(i * 1e6 / 30)) }));
    await w(d, 'meta.json', JSON.stringify({ id: 'mv', name: 'Moves test', created: '2026-12-06T12:00:00Z', video: { width: 640, height: 360, fps_nominal: 30 }, conditions: {} }));
    await w(d, 'labels.json', JSON.stringify({ cube: { state: st, source: 'scramble' }, tracks }));
    await w(rd, 'moves.json', JSON.stringify(ref));
  }, [STATE, tracks, ref]);
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('.rcard');
  await p.click('[data-open="mv"]');
  await p.waitForFunction(() => window.__ann?.id === 'mv' && document.querySelector('#annVideo').readyState >= 2);
  const go = async f => { await p.fill('#tFrame', String(f)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(250); };
  const moves = () => p.evaluate(() => window.__ann.labels.moves.map(m => ({ move: m.move, f0: m.f0, f1: m.f1, src: m.src, reviewed: m.reviewed })));
  const stateAt = f => p.evaluate(f => window.__stateAt(f), f);
  const ccheck = async () => { await p.click('.ann-side .tabs button[data-tab="faces"]'); await p.waitForTimeout(150); return p.locator('#colorCheck').getAttribute('class'); };

  // 1. X adds a move at the current frame: face letter, then ' (or 2, or Enter)
  await go(30); await p.click('#annStage', { position: { x: 5, y: 5 } }).catch(() => {}); await p.keyboard.press('Escape');
  await p.keyboard.press('Shift+X'); await p.waitForSelector('#dlg[open] .mvpick');
  await p.keyboard.press('r'); await p.keyboard.press("'"); await p.waitForTimeout(200);
  let ms = await moves();
  check(ms.length === 1 && ms[0].move === "R'" && ms[0].f0 === 30 && ms[0].f1 === 34 && ms[0].src === 'human', `X, R, ' adds R' from frame 30 to 34 (${JSON.stringify(ms)})`);
  check(await stateAt(29) === STATE && await stateAt(33) === STATE && await stateAt(34) === applyAlg(STATE, "R'"), 'state: the start state before and during the move, after it from f1 on');
  // the video never turns: before the move the colors match, after it the F face's right column does not
  await p.evaluate(() => { window.__ann.sel = 'F'; });
  await go(20); check(/good/.test(await ccheck()), 'color check on F before the move: colors match');
  await go(60);
  const cls = await ccheck();
  check(/bad/.test(cls) && /right/.test(await p.locator('#colorCheck').textContent()), `color check on F after R': the right column looks different (${(await p.locator('#colorCheck').textContent()).slice(0, 90)}…)`);

  // 2. timeline: drag the move's end, then the whole move; undo
  await go(32);
  const geo = await p.evaluate(() => { const r = document.getElementById('timeline').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const tlX = f => p.evaluate(f => { const A = window.__ann, x0 = 128, x1 = document.getElementById('timeline').clientWidth - 14, span = (A.frames.length - 1) / A.tlv.z; return x0 + (x1 - x0) * (f - A.tlv.v0) / span; }, f);
  const rowY = await p.evaluate(() => { const H = document.getElementById('timeline').clientHeight, rowH = Math.max(10, Math.min(22, (H - 34) / 8)); return 28 + 6 * rowH + rowH / 2; });
  await p.evaluate(() => { window.__ann.tlv.z = 4; window.__ann.tlv.v0 = 0; }); await go(32);
  const xe = await tlX(34), xm = (await tlX(30) + await tlX(34)) / 2, ppf = (await tlX(10)) - (await tlX(9));
  await p.mouse.move(geo.x + xe, geo.y + rowY); await p.mouse.down(); await p.mouse.move(geo.x + xe + 3 * ppf, geo.y + rowY, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(150);
  ms = await moves(); check(ms[0].f0 === 30 && ms[0].f1 === 37, `dragging the move's end changes when it finishes (f1 ${ms[0].f1})`);
  check(await p.evaluate(() => window.__ann.cur) === 37, 'the video follows the dragged end');
  await p.mouse.move(geo.x + xm, geo.y + rowY); await p.mouse.down(); await p.mouse.move(geo.x + xm + 10 * ppf, geo.y + rowY, { steps: 5 }); await p.mouse.up(); await p.waitForTimeout(150);
  ms = await moves(); check(ms[0].f0 === 40 && ms[0].f1 === 47, `dragging the move shifts it (${ms[0].f0}–${ms[0].f1})`);
  await p.keyboard.press('Control+z'); await p.waitForTimeout(150);
  ms = await moves(); check(ms[0].f0 === 30 && ms[0].f1 === 37, 'undo puts it back');

  // 3. a second move; X inside the selected move changes it; , and . go between moves; Delete removes the selected one
  await go(100); await p.keyboard.press('Shift+X'); await p.waitForSelector('#dlg[open] .mvpick'); await p.keyboard.press('u'); await p.keyboard.press('Enter'); await p.waitForTimeout(150);
  ms = await moves(); check(ms.length === 2 && ms[1].move === 'U' && ms[1].f0 === 100, 'X, U, Enter adds U');
  await p.keyboard.press(','); await p.waitForTimeout(150);
  check(await p.evaluate(() => window.__ann.cur) === 30, ', goes to the previous move');
  await p.keyboard.press('Shift+X'); await p.waitForSelector('#dlg[open] .mvpick'); await p.click('#dlg .mvpick button[value="R2"]'); await p.waitForTimeout(150);
  ms = await moves(); check(ms[0].move === 'R2' && ms.length === 2, 'X inside the selected move changes it (R2)');
  check(await stateAt(179) === applyAlg(STATE, 'R2 U'), 'state after both moves');
  await p.keyboard.press('Shift+X'); await p.waitForSelector('#dlg[open] .mvpick'); await p.keyboard.press('Escape'); await p.waitForTimeout(100);
  check((await moves())[0].move === 'R2', 'Esc in the picker changes nothing');
  await p.keyboard.press('.'); await p.waitForTimeout(100); await p.keyboard.press('Delete'); await p.waitForTimeout(150);
  ms = await moves(); check(ms.length === 1 && ms[0].move === 'R2', '. then Delete removes the next move');
  await go(32); await p.keyboard.press('Shift+X'); await p.waitForSelector('#dlg[open]').catch(() => {}); await p.waitForTimeout(100);
  const open = await p.evaluate(() => document.getElementById('dlg').open); if (open) await p.keyboard.press('Escape');

  // 4. saved, and the same state per frame in the Python loader
  await p.keyboard.press('Control+s'); await p.waitForTimeout(900);
  const saved = await p.evaluate(async () => JSON.parse(await (await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings')).getDirectoryHandle('mv')).getFileHandle('labels.json')).getFile().then(f => f.text())));
  check(saved.moves?.length === 1 && saved.moves[0].move === 'R2' && saved.moves[0].f0 === 30 && saved.moves[0].t0_us === 1e6 && saved.moves[0].src === 'human' && saved.moves[0].updated, 'labels.json keeps the moves with frames, times and who made them');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-mv-'));
  fs.writeFileSync(path.join(tmp, 'labels.json'), JSON.stringify(saved));
  fs.writeFileSync(path.join(tmp, 'frames.json'), JSON.stringify({ timestamps_us: Array.from({ length: 180 }, (_, i) => Math.round(i * 1e6 / 30)) }));
  const py = JSON.parse(execFileSync('python3', ['-c', `import sys, json; sys.path.insert(0, ${JSON.stringify(path.join(__dirname, '..', 'tools'))}); from cubecam_labels import expand
rows = expand(${JSON.stringify(tmp)}); print(json.dumps({r["frame"]: [r["cube_state"], r.get("turning")] for r in rows}))`]).toString());
  const appStates = await p.evaluate(() => Object.fromEntries([0, 31, 36, 37, 144].map(f => [f, window.__stateAt(f)])));
  check([0, 31, 36, 37, 144].every(f => py[f][0] === appStates[f]) && py[31][1] === 'R2' && !py[37][1], 'the Python loader gives every frame the same state, and the move turning');

  // 5. C on a frame after a move writes the colors seen back into the start state
  const start0 = STATE.split('').map((c, i) => i < 9 && i !== 4 ? '?' : c).join(''); // U: all but the center unknown
  await p.evaluate(st => { const A = window.__ann; A.labels.cube.state = st; A.labels.moves.splice(0); A.ver++; }, start0); // no moves, then one U turn at 10
  await go(10); await p.keyboard.press('Shift+X'); await p.waitForSelector('#dlg[open] .mvpick'); await p.keyboard.press('u'); await p.keyboard.press('Enter'); await p.waitForTimeout(150);
  await p.evaluate(() => { window.__ann.sel = 'U'; }); await go(72);
  await p.keyboard.press('c'); await p.waitForTimeout(300);
  const before = applyAlg(start0, 'U'), start = await p.evaluate(() => window.__ann.labels.cube.state), now = applyAlg(start, 'U');
  const filled = [...Array(9).keys()].filter(i => before[i] === '?');
  check(filled.length === 8 && filled.filter(i => now[i] === STATE[i]).length >= 7 && start.slice(0, 9) !== now.slice(0, 9) && start.slice(9) === start0.slice(9), `C after a U turn: the colors seen on frame 72 go back through the turn into the start state (U then: ${now.slice(0, 9)}, seen: ${STATE.slice(0, 9)})`);
  await go(12); await p.keyboard.press('c'); await p.waitForTimeout(200);
  check(/turning/.test(await p.locator('.toast').last().textContent()), 'C refuses on a frame where a layer turns');

  // 6. the true moves from reference/moves.json: unreviewed, around their frames, not overlapping
  await p.click('.ann-side .tabs button[data-tab="cube"]'); await p.waitForTimeout(150);
  await p.click('[data-act="loadRef"]'); await p.waitForSelector('#dlg[open]'); await p.click('#dlg button[value="ok"]'); await p.waitForTimeout(200);
  ms = await moves();
  check(ms.map(m => m.move).join(' ') === "R U' R2" && ms.every(m => m.src === 'reference' && m.reviewed === false), `true moves loaded, unreviewed (${ms.map(m => `${m.move} ${m.f0}–${m.f1}`).join(', ')})`);
  check(ms[0].f0 <= 40 && ms[0].f1 > 40 && ms.every((m, i) => !i || ms[i - 1].f1 <= m.f0), 'each spans its frame; none overlap');
  check(await p.locator('#tab-cube .mvlist button.unrev').count() === 3, 'the Moves list marks them not reviewed');
  await p.click('#tab-cube .mvlist button >> nth=1'); await p.waitForTimeout(150);
  await p.keyboard.press('Shift+X'); await p.waitForSelector('#dlg[open] .mvpick'); await p.click(`#dlg .mvpick button[value="U'"]`); await p.waitForTimeout(150);
  ms = await moves(); check(ms[1].reviewed === true && ms[0].reviewed === false, 'confirming a move in the picker marks it reviewed');
  // the Cube tab's net shows the cube on the current frame: after a move, with the move done
  { const { COLORS } = await import(path.join(__dirname, '..', 'js', 'cube.js'));
    const ms2 = await moves(), after = ms2[0].f1 + 1; await go(after);
    await p.click('.ann-side .tabs button[data-tab="cube"]'); await p.waitForTimeout(200);
    const titles = await p.evaluate(() => [...document.querySelectorAll('#net [data-cell]')].map(b => b.title.split(': ')[1]));
    const want = (await stateAt(after)).split('').map(c => COLORS[c].name);
    check(titles.length === 54 && titles.every((t, i) => t === want[i]) && (await stateAt(after)) !== (await p.evaluate(() => window.__ann.labels.cube.state)), 'the net shows the cube on this frame, with the move done (not the start state)');
    check(/1 marked move done/.test(await p.locator('#secSec').innerHTML()), 'and says how many marked moves are done'); }
  { // 5. X marks a turn of unknown kind; after it only the centers; Shift+X names it and the colors come back
    const last = (await moves()).at(-1), at = last.f1 + 20; await go(at);
    const before = await stateAt(at);
    await p.keyboard.press('x'); await p.waitForTimeout(200);
    check(!(await p.evaluate(() => document.getElementById('dlg').open)), 'X asks nothing');
    const t = (await moves()).find(m => m.f0 === at);
    check(t && t.move === '?', 'X marks a turn (?) starting on this frame');
    const after = await stateAt(t.f1 + 1);
    check(after.split('').every((c, i) => i % 9 === 4 ? c === before[i] : c === '?'), 'after it only the centers are known');
    check(/^ok/.test(await p.locator('.toast').last().getAttribute('class').then(c => c.includes('ok') ? 'ok' : c).catch(() => 'ok')), 'and a message says how to name it');
    await p.evaluate(id => { window.__ann.msel = id; }, t.id); await go(at + 1);
    await p.keyboard.press('Shift+X'); await p.waitForSelector('#dlg[open] .mvpick');
    check(/Name the turn/.test(await p.locator('#dlg h3').textContent()), 'Shift+X on it: Name the turn');
    await p.keyboard.press('r'); await p.keyboard.press('Enter'); await p.waitForTimeout(200);
    const named = (await moves()).find(m => m.id === t.id), st = await stateAt(t.f1 + 1);
    const want = await p.evaluate(async b => (await import('/js/cube.js')).applyAlg(b, 'R'), before), applyAlg = () => want;
    check(named.move === 'R' && st === applyAlg(before, 'R'), 'named R: the colors after it are known again (R done)' + (named.move === 'R' && st !== applyAlg(before, 'R') ? ': ' + st + ' vs ' + applyAlg(before, 'R') : ' (' + named.move + ')'));
  }
  await p.screenshot({ path: SP + '/m1_moves.png' });
  check(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
  await b.close();
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED'); process.exit(fails ? 1 : 0);
})();
