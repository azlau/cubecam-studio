// Parts of faces: N, then G picks a size (2×3, 1×3, …); 4 clicks place a part with its own corners on this frame; it
// is drawn with its grid, has no face until one is set (1–6, 0 clears), its corners drag, Delete removes it, undo brings
// it back, it is saved in labels.json (pieces) and comes back after a reload; whole faces are not touched.
// Grid points: on the selected face or part every grid point drags on its own (saved as grid on the keyframe / part),
// Delete with the pointer on a moved one puts it back, and they are saved and come back.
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
  const homog = q => { const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q; const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3; let g = 0, h = 0; const den = dx1 * dy2 - dx2 * dy1; if (Math.abs(den) > 1e-12) { g = (dx3 * dy2 - dx2 * dy3) / den; h = (dx1 * dy3 - dx3 * dy1) / den; } const a = x1 - x0 + g * x1, b = x3 - x0 + h * x3, d = y1 - y0 + g * y1, e = y3 - y0 + h * y3; return (u, v) => { const w = g * u + h * v + 1; return [(a * u + b * v + x0) / w, (d * u + e * v + y0) / w]; }; };
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const pieces = () => A(() => (window.__ann.labels.pieces || []).map(x => ({ ...x })));

  await go(60);
  await p.keyboard.press('n'); await p.waitForTimeout(100);
  check(await p.locator('#modePill [data-pact^=size]').count() === 9 && await p.locator('#modePill [data-pact^=size] svg').count() === 9, 'New face shows 9 shapes as pictures (both orientations)');
  check(/Click the 4 corners of a face/.test(await p.textContent('#modePill')), 'starts as a whole face (3×3)');
  await p.keyboard.press('g'); await p.keyboard.press('g'); await p.keyboard.press('g'); await p.waitForTimeout(100);
  check(/first side 3 cells/.test(await p.textContent('#modePill')) && await p.getAttribute('#modePill [data-pact=size3]', 'aria-pressed') === 'true', 'G cycles to 1×3 (after 2×3 and 3×2)');
  await p.click('#modePill [data-pact=size4]'); await p.waitForTimeout(100);
  check(/first side 1 cell(?!s)/.test(await p.textContent('#modePill')), 'the picture for 3×1: first side has 1 cell');
  await p.click('#modePill [data-pact=size3]'); await p.waitForTimeout(100);
  // the top row of the face: corners 0 → 1 along the 3-cell side, then down a third
  const P = [T[0], T[1], lerp(T[1], T[2], 1 / 3), lerp(T[0], T[3], 1 / 3)];
  for (const q of P) { const s = await scr(q); await p.mouse.click(s[0], s[1]); await p.waitForTimeout(60); }
  await p.waitForTimeout(200);
  let pc = await pieces();
  check(pc.length === 1 && pc[0].rows === 1 && pc[0].cols === 3 && pc[0].f === 60, `4 clicks place a 1×3 part on frame 60 (${JSON.stringify(pc.map(x => [x.rows, x.cols, x.f]))})`);
  check(pc[0]?.face === null, `a part has no face until one is set (${pc[0]?.face})`);
  check(pc[0] && Math.max(...pc[0].corners.map((c, i) => Math.hypot((c[0] - P[i][0]) * 640, (c[1] - P[i][1]) * 360))) < 2, 'its corners are where they were clicked, in click order');
  check(await A(() => window.__ann.mode) === 'select' && await A(() => window.__ann.labels.tracks.length) === 1 && await A(() => window.__ann.labels.tracks[0].keyframes.length) === 1, 'back to selecting; whole faces untouched');
  check(/Part of a face · 1×3/.test(await p.textContent('#pieceSec')), 'the side panel shows the part');
  await p.keyboard.press('3'); await p.waitForTimeout(100);
  check((await pieces())[0].face === 'F', '3 sets its face (F)');
  await p.keyboard.press('0'); await p.waitForTimeout(100);
  check((await pieces())[0].face === null, '0 clears it');
  await p.click('#pieceSec [data-pface="R"]'); await p.waitForTimeout(100);
  check((await pieces())[0].face === 'R', 'the face buttons set it');
  await p.click('#pieceSec [data-pface=""]'); await p.waitForTimeout(100);
  check((await pieces())[0].face === null, '? clears it');
  await p.keyboard.press('3'); await p.waitForTimeout(100);
  check(JSON.stringify((await pieces())[0].center) === '[0,1]', 'a 1×3 with a face has its centre in its middle cell');
  await p.keyboard.press('r'); await p.waitForTimeout(100);
  check((await pieces())[0].center === null && await A(() => window.__ann.labels.tracks[0].rot) === 0, 'R on it: its one cell, then “centre not in this part” (the face is not rotated)');
  await p.keyboard.press('r'); await p.waitForTimeout(100);
  check(JSON.stringify((await pieces())[0].center) === '[0,1]', 'R again: back in the middle cell');
  await p.keyboard.press('0'); await p.waitForTimeout(100);
  check(!(await pieces())[0].center, '0 clears the centre with the face');
  // a 2×3: two cells can be the centre, R switches
  await p.keyboard.press('n'); await p.click('#modePill [data-pact=size1]'); await p.waitForTimeout(80);
  for (const q of [T[0], T[1], lerp(T[1], T[2], 2 / 3), lerp(T[0], T[3], 2 / 3)]) { const s = await scr(q); await p.mouse.click(s[0], s[1]); await p.waitForTimeout(60); }
  await p.waitForTimeout(150);
  const last = async () => (await pieces()).at(-1);
  check((await last()).rows === 2 && (await last()).cols === 3, 'a 2×3 part');
  await p.keyboard.press('3'); await p.waitForTimeout(100);
  check(JSON.stringify((await last()).center) === '[0,1]', 'with a face, its centre starts in the middle of its first row');
  await p.keyboard.press('r'); await p.waitForTimeout(100);
  check(JSON.stringify((await last()).center) === '[1,1]', 'R switches it to the other row');
  await p.click('#pieceSec [data-act=cycleCenter]'); await p.waitForTimeout(100);
  check((await last()).center === null && /not in this part/.test(await p.locator('#pieceSec').textContent()), 'the panel button next: the centre is not in this part');
  await p.keyboard.press('Shift+R'); await p.waitForTimeout(100);
  check(JSON.stringify((await last()).center) === '[1,1]', 'Shift+R too');
  await p.click('#pieceSec [data-pshape="2"]'); await p.waitForTimeout(100);
  check((await last()).rows === 3 && (await last()).cols === 2 && JSON.stringify((await last()).center) === '[1,0]', `its panel turns it into 3×2, keeping corners (centre ${JSON.stringify((await last()).center)})`);
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT + '_centre.png' });
  await p.mouse.move(5, 5); await p.keyboard.press('Delete'); await p.waitForTimeout(100);
  check((await pieces()).length === 1, '(removed again)');
  await p.keyboard.press('n'); await p.click('#modePill [data-pact=size3]'); await p.keyboard.press('Escape'); await p.waitForTimeout(80);
  { const s = await scr(P.reduce((m, q) => [m[0] + q[0] / 4, m[1] + q[1] / 4], [0, 0])); await p.mouse.click(s[0], s[1]); await p.waitForTimeout(120); }
  // drag a corner
  const c0 = await scr(pc[0].corners[2]);
  await p.mouse.move(c0[0], c0[1]); await p.mouse.down(); await p.mouse.move(c0[0] + 12, c0[1] + 8, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(150);
  pc = await pieces();
  check(Math.hypot((pc[0].corners[2][0] - P[2][0]) * 640, (pc[0].corners[2][1] - P[2][1]) * 360) > 3, 'its corner drags');
  // a second part, 1×3 again (the size is remembered)
  await p.keyboard.press('n'); await p.waitForTimeout(80);
  check(await p.getAttribute('#modePill [data-pact=size3]', 'aria-pressed') === 'true', 'the size is remembered');
  const P2 = [lerp(T[0], T[3], 2 / 3), lerp(T[1], T[2], 2 / 3), T[2], T[3]];
  for (const q of P2) { const s = await scr(q); await p.mouse.click(s[0], s[1]); await p.waitForTimeout(60); }
  await p.waitForTimeout(200);
  check((await pieces()).length === 2, 'two parts on one frame (layers pulled apart)');
  // grid points of the selected part (the second one): (1,0) is a third of the way along its first side
  const gp = lerp(P2[0], P2[1], 1 / 3), g0 = await scr(gp);
  await p.mouse.move(g0[0], g0[1]); await p.mouse.down(); await p.mouse.move(g0[0] + 8, g0[1] + 5, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(150);
  pc = await pieces();
  check(!pc[1].grid && Math.hypot((pc[1].corners[0][0] - P2[0][0]) * 640, (pc[1].corners[0][1] - P2[0][1]) * 360) > 3, 'grid points are off by default: the drag moves the whole part');
  await p.keyboard.press('Control+z'); await p.waitForTimeout(120);
  await p.keyboard.press('y'); await p.waitForTimeout(100);
  check(await A(() => window.__ann.gridEdit) === true && /Grid points/.test(await p.textContent('#modePill')), 'Y: editing grid points');
  await p.mouse.move(g0[0], g0[1]); await p.mouse.down(); await p.mouse.move(g0[0] + 8, g0[1] + 5, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(150);
  pc = await pieces();
  const mg = pc[1]?.grid?.['1,0'];
  check(mg && Math.hypot((mg[0] - gp[0]) * 640, (mg[1] - gp[1]) * 360) > 3 && pc.length === 2, `a part's grid point drags on its own (${JSON.stringify(pc[1]?.grid)})`);
  check(Math.max(...pc[1].corners.map((c, i) => Math.hypot((c[0] - P2[i][0]) * 640, (c[1] - P2[i][1]) * 360))) < 0.5, 'its corners stay');
  const g1 = await scr(mg); await p.mouse.move(g1[0], g1[1]); await p.keyboard.press('Delete'); await p.waitForTimeout(150);
  pc = await pieces();
  check(pc.length === 2 && !pc[1].grid, 'Delete on a moved grid point puts it back (the part stays)');
  await p.mouse.move(g0[0], g0[1]); await p.mouse.down(); await p.mouse.move(g0[0] + 8, g0[1] + 5, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(150);
  // a whole face: select it in its middle row (between the two parts), then drag its inner crossing (1,1)
  const H = homog(T), cm = await scr(H(0.5, 0.5));
  await p.mouse.click(cm[0], cm[1]); await p.waitForTimeout(150);
  check(await A(() => !!window.__ann.sel && !window.__ann.psel), 'clicking the face selects it');
  const fx = H(1 / 3, 1 / 3), f0 = await scr(fx);
  await p.mouse.move(f0[0], f0[1]); await p.mouse.down(); await p.mouse.move(f0[0] - 6, f0[1] + 7, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(150);
  const kf = await A(() => window.__ann.labels.tracks[0].keyframes.map(k => ({ ...k })));
  const fg = kf[0]?.grid?.['1,1'];
  check(kf.length === 1 && fg && Math.hypot((fg[0] - fx[0]) * 640, (fg[1] - fx[1]) * 360) > 3, `a face's grid crossing drags on its own, kept on its keyframe (${JSON.stringify(kf[0]?.grid)})`);
  check(Math.max(...kf[0].corners.map((c, i) => Math.hypot((c[0] - T[i][0]) * 640, (c[1] - T[i][1]) * 360))) < 0.5, "the face's corners stay");
  await go(60);
  const c2 = await scr(P2.reduce((m, q) => [m[0] + q[0] / 4, m[1] + q[1] / 4], [0, 0])); await p.mouse.click(c2[0], c2[1]); await p.waitForTimeout(150);
  await p.mouse.move(5, 5); await p.keyboard.press('Delete'); await p.waitForTimeout(120);
  check(!(await pieces())[1].grid && (await pieces()).length === 2, 'Delete with the pointer elsewhere puts back all its grid points');
  await p.keyboard.press('Control+z'); await p.waitForTimeout(120);
  check(!!(await pieces())[1].grid, 'undo');
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT + '_edit.png' });
  await p.keyboard.press('Escape'); await p.waitForTimeout(80);
  check(await A(() => !window.__ann.gridEdit) && await A(() => !!window.__ann.psel), 'Esc stops editing grid points (the part stays selected)');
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
  check(saved.pieces.some(x => x.grid?.['1,0']) && saved.tracks[0].keyframes[0].grid?.['1,1']?.length === 2, 'labels.json holds the moved grid points (part and face)');
  check((await pieces()).some(x => x.grid?.['1,0']) && await A(() => !!window.__ann.labels.tracks[0].keyframes[0].grid?.['1,1']), 'moved grid points come back after a reload');
  await go(60);
  const rows = await p.locator('#partList [data-psel]').allTextContents();
  check(rows.length === (await pieces()).length && rows.some(t => /^60/.test(t)), `the Faces tab lists every part (${rows.length}: ${rows.slice(0, 3).join(', ')}…)`);
  await p.click('#partList [data-psel] >> nth=0'); await p.waitForTimeout(250);
  check(await A(() => !!window.__ann.psel) && await A(() => window.__ann.cur) === (await pieces()).slice().sort((a, b) => a.f - b.f)[0].f, 'clicking one in the list goes there and selects it');
  await go(10); await p.keyboard.press('Escape');
  const tm = await A(() => { const g = window.__tlGeo(), r = g.rows.find(x => x.parts), b = document.querySelector('#timeline, #annTimeline, canvas.timeline')?.getBoundingClientRect(); return { x: g.X(60), y: r.y + g.rowH / 2 - 1, b: b && [b.left, b.top] }; });
  check(!!tm.b, 'the timeline has a Parts row');
  if (tm.b) {
    await p.mouse.click(tm.b[0] + tm.x, tm.b[1] + tm.y); await p.waitForTimeout(300);
    check(await A(() => window.__ann.cur) === 60 && await A(() => !!window.__ann.psel), `clicking its mark on the timeline goes to frame 60 and selects the part (${await A(() => window.__ann.cur)})`);
    const first = await A(() => window.__ann.psel);
    await p.mouse.click(tm.b[0] + tm.x, tm.b[1] + tm.y); await p.waitForTimeout(200);
    check(await A(() => window.__ann.psel) !== first, 'clicking it again selects the other part there');
    await p.keyboard.press('Delete'); await p.waitForTimeout(150);
    check((await pieces()).length === 1, 'and Delete removes it');
    // a part with a face: on that face's row (under its keyframes), not on the Parts row
    await p.click('#partList [data-psel] >> nth=0'); await p.waitForTimeout(200); await p.mouse.move(5, 5);
    await p.keyboard.press('2'); await p.waitForTimeout(150);
    check((await pieces())[0].face === 'R', 'the part set to the R face');
    await go(10); await p.keyboard.press('Escape'); await A(() => { window.__ann.psel = null; });
    const fr = await A(() => { const g = window.__tlGeo(), r = g.rows.find(x => x.face === 'R'); return { x: g.X(60), y: r.y + g.rowH - 4 }; });
    await p.mouse.click(tm.b[0] + fr.x, tm.b[1] + fr.y); await p.waitForTimeout(300);
    check(await A(() => window.__ann.cur) === 60 && await A(() => window.__ann.psel) === (await pieces())[0].id, 'its mark on the R row goes to frame 60 and selects it');
    await go(10); await A(() => { window.__ann.psel = null; });
    await p.mouse.click(tm.b[0] + tm.x, tm.b[1] + tm.y); await p.waitForTimeout(300);
    check(await A(() => !window.__ann.psel), 'the Parts row no longer has it (only parts without a face)');
  }
  { // J (next to label) counts a frame with only parts as labeled: a part on the suggested frame moves the suggestion
    await p.keyboard.press('j'); await p.waitForTimeout(200);
    const f1 = await A(() => window.__ann.cur);
    await A(f => { const L = window.__ann.labels; L.pieces.push({ ...L.pieces[0], id: 'jtest', f }); }, f1);
    await p.keyboard.press('j'); await p.waitForTimeout(200);
    check(await A(() => window.__ann.cur) !== f1, `J skips frame ${f1} once it has a part`);
    await A(() => { const L = window.__ann.labels; L.pieces = L.pieces.filter(x => x.id !== 'jtest'); });
  }
  await p.keyboard.press('n'); await p.keyboard.press('Escape'); await p.waitForTimeout(80);
  check(await A(() => window.__ann.mode) === 'select', 'Esc leaves New face');
  check(errs.length === 0, 'no page errors: ' + errs.join(' | '));
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL CHECKS PASSED');
  process.exit(fails ? 1 : 0);
})();
