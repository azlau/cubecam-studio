// Corner view (Q): 2x2 zoomed tiles, one per corner, editable; and G hiding the stretch around the playhead.
const { chromium } = require('playwright');
const fs = require('fs');
const SP = require('path').join(__dirname, 'fixtures');
const truth = JSON.parse(fs.readFileSync(SP + '/truth.json'));
const { state: STATE } = JSON.parse(fs.readFileSync(SP + '/state.json'));
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await p.addInitScript(() => { if (!localStorage.getItem('cubecam.moreTools')) localStorage.setItem('cubecam.moreTools', 'true'); }); // the tools folded under More tools: open
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/__test/t.webm', r => r.fulfill({ body: fs.readFileSync(SP + '/test.webm'), contentType: 'video/webm' }));
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  const face = Object.keys(truth[60]).find(k => [30, 60, 90].every(f => truth[f][k]?.nz > 0.5));
  const T60 = truth[60][face].corners, bad = T60.map((c, j) => j === 1 ? [c[0] + 0.02, c[1] - 0.015] : c);
  await p.evaluate(async ([st, face, keys]) => {
    localStorage.removeItem('cubecam.quadZoom'); localStorage.removeItem('cubecam.quadInner');
    const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings', { create: true });
    const d = await recs.getDirectoryHandle('quad', { create: true });
    const w = async (n, data) => { const x = await (await d.getFileHandle(n, { create: true })).createWritable(); await x.write(data); await x.close(); };
    await w('video.webm', await (await fetch('/__test/t.webm')).blob());
    await w('frames.json', JSON.stringify({ count: 180, timestamps_us: Array.from({ length: 180 }, (_, i) => Math.round(i * 1e6 / 30)) }));
    await w('meta.json', JSON.stringify({ id: 'quad', name: 'Quad test', created: '2026-12-06T12:00:00Z', video: { width: 640, height: 360, fps_nominal: 30 }, conditions: {} }));
    await w('labels.json', JSON.stringify({ cube: { state: st, source: 'scramble' }, tracks: [{ id: 'a', face, rot: 0, keyframes: keys.map(([f, c]) => ({ f, corners: c, occluded: [] })) }] }));
  }, [STATE, face, [[30, truth[30][face].corners], [60, bad], [90, truth[90][face].corners]]]);
  await p.reload(); await p.waitForSelector('.rcard');
  await p.click('[data-open="quad"]');
  await p.waitForFunction(() => window.__ann?.id === 'quad' && document.querySelector('#annVideo').readyState >= 2);
  const A = (fn, arg) => p.evaluate(fn, arg);
  const go = async f => { await p.fill('#tFrame', String(f)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(350); };
  const key = f => A(f => { const k = window.__ann.labels.tracks[0].keyframes.find(k => k.f === f); return k && { corners: k.corners, gap: !!k.gap }; }, f);
  const tiles = () => A(() => { const q = window.__quadTiles(), r = document.querySelector('#annCanvas').getBoundingClientRect(); return { r: [r.left, r.top], vw: q.vw, vh: q.vh, all: q.tiles.length, inner: q.tiles.filter(T => T.inner).map(T => ({ x: T.x, y: T.y, w: T.w, h: T.h, j: T.j, uv: T.uv, c: T.c })), tiles: q.tiles.filter(T => !T.inner).map(T => ({ x: T.x, y: T.y, w: T.w, h: T.h, j: T.j, m: T.m, c: T.c, name: T.name })) }; });
  const toScr = (Q, T, n) => [Q.r[0] + T.x + T.w / 2 + (n[0] * Q.vw - T.c[0]) * T.m, Q.r[1] + T.y + T.h / 2 + (n[1] * Q.vh - T.c[1]) * T.m];
  const px = (a, c) => Math.hypot((a[0] - c[0]) * 640, (a[1] - c[1]) * 360);

  // ---- corner view ----
  await go(60);
  await p.keyboard.press('q'); await p.waitForTimeout(150);
  let Q = await tiles();
  check(await A(() => window.__ann.quad) && Q.tiles.length === 4 && new Set(Q.tiles.map(t => t.j)).size === 4, `Q shows 4 tiles, one per corner (${Q.tiles.map(t => t.name + ':' + t.j).join(', ')})`);
  const lay = Q.tiles.map(t => [t.c[0], t.c[1]]);
  check(lay[0][0] < lay[1][0] && lay[3][0] < lay[2][0] && lay[0][1] < lay[3][1] && lay[1][1] < lay[2][1], 'tiles are arranged like the corners on screen');
  check(Q.tiles[0].m / (await A(() => window.__ann.L.dw / 640)) > 3, `tiles are zoomed in (${(Q.tiles[0].m / (await A(() => window.__ann.L.dw / 640))).toFixed(1)}× the normal view)`);
  check(/Corner view/.test(await p.textContent('#infoBar')), 'hint shown');
  await p.screenshot({ path: SP + '/q1_corner_view.png' });
  // grid crossings: 4 more tiles between the corner tiles, centered on the inner grid points
  check(Q.all === 8 && Q.inner.length === 4, `grid crossing tiles shown too (${Q.all} tiles)`);
  const cx = Q.inner.map(t => t.x), corX = Q.tiles.map(t => t.x);
  check(Math.min(...cx) < Math.min(...corX) && Math.max(...cx) > Math.max(...corX) && Math.max(...corX) - Math.min(...corX) < Math.max(...cx) - Math.min(...cx), 'corner tiles in the middle, grid crossings on the left and right');
  check(Q.inner.every(t => { const c = Q.tiles.find(c => c.j === t.j); return c.y === t.y && (c.x === Math.min(...corX)) === (t.x < c.x); }), 'each crossing is beside its corner, on the same side');
  const hom = (q, u, v) => { const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q, dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3, den = dx1 * dy2 - dx2 * dy1, g = (dx3 * dy2 - dx2 * dy3) / den, h = (dx1 * dy3 - dx3 * dy1) / den, w = g * u + h * v + 1; return [((x1 - x0 + g * x1) * u + (x3 - x0 + h * x3) * v + x0) / w, ((y1 - y0 + g * y1) * u + (y3 - y0 + h * y3) * v + y0) / w]; };
  const kc = (await key(60)).corners.map(([x, y]) => [x * 640, y * 360]);
  check(Q.inner.every(t => { const e = hom(kc, ...t.uv); return Math.hypot(e[0] - t.c[0], e[1] - t.c[1]) < 0.01; }) && new Set(Q.inner.map(t => t.uv.join())).size === 4, 'each crossing tile is centered on its grid point');
  const k0 = JSON.stringify((await key(60)).corners);
  const I0 = Q.inner[0]; await p.mouse.click(Q.r[0] + I0.x + I0.w / 2 + 10, Q.r[1] + I0.y + I0.h / 2 + 10); await p.waitForTimeout(100);
  check(JSON.stringify((await key(60)).corners) === k0 && /follow the corners/.test(await p.textContent('#toasts')), 'clicking a crossing tile changes nothing and explains why');
  // click on the true position of the misplaced corner in its tile
  const T1 = Q.tiles.find(t => t.j === 1);
  await p.mouse.click(...toScr(Q, T1, T60[1])); await p.waitForTimeout(120);
  let k = await key(60);
  check(px(k.corners[1], T60[1]) < 0.6 && [0, 2, 3].every(j => px(k.corners[j], T60[j]) < 1e-6), `click in a tile places that corner exactly (${px(k.corners[1], T60[1]).toFixed(2)} px off), other corners unchanged`);
  // drag a corner on an interpolated frame: makes a keyframe there
  await go(45); Q = await tiles();
  const T3 = Q.tiles.find(t => t.j === 3), s3 = toScr(Q, T3, (await A(() => { const t = window.__ann.labels.tracks[0], [a, b] = [t.keyframes[0], t.keyframes[1]], u = (45 - a.f) / (b.f - a.f); return a.corners.map((p, j) => [p[0] + (b.corners[j][0] - p[0]) * u, p[1] + (b.corners[j][1] - p[1]) * u]); }))[3]);
  await p.keyboard.down('Shift'); await p.mouse.move(...s3); await p.mouse.down(); await p.mouse.move(s3[0] + 40, s3[1], { steps: 4 }); await p.mouse.up(); await p.keyboard.up('Shift');
  k = await key(45);
  const moved = k && (await A(() => window.__ann.labels.tracks[0].keyframes.find(k => k.f === 45).corners[3][0])) * 640;
  check(!!k, 'dragging on an interpolated frame creates a keyframe');
  const want = 40 * 0.25 / T3.m; // Shift: quarter speed, in video pixels
  const before = await A(() => { const t = window.__ann.labels.tracks[0], [a, b] = [t.keyframes[0], t.keyframes[2]], u = (45 - a.f) / (b.f - a.f); return (a.corners[3][0] + (b.corners[3][0] - a.corners[3][0]) * u) * 640; });
  check(Math.abs((moved - before) - want) < 0.3, `Shift drag moves at quarter speed (${(moved - before).toFixed(2)} px, expected ${want.toFixed(2)})`);
  await p.keyboard.press('Control+z'); await p.waitForTimeout(80);
  check(!(await key(45)), 'undo removes that keyframe');
  // wheel zooms the tiles
  const m0 = (await tiles()).tiles[0].m;
  await p.mouse.move(700, 300); await p.mouse.wheel(0, -300); await p.waitForTimeout(100);
  const m1 = (await tiles()).tiles[0].m;
  check(m1 > m0 * 1.3 && await A(() => +localStorage.getItem('cubecam.quadZoom') > 1), `wheel zooms the tiles (${m0.toFixed(1)} → ${m1.toFixed(1)}) and is remembered`);
  // frame stepping works in corner view
  await p.keyboard.press('d'); await p.waitForTimeout(250);
  check(await A(() => window.__ann.cur) === 46 && await A(() => window.__ann.quad), 'D steps frames without leaving the corner view');
  await p.keyboard.press('i'); await p.waitForTimeout(80);
  check((await tiles()).all === 4 && await A(() => localStorage.getItem('cubecam.quadInner')) === 'false', 'I hides the grid crossings (remembered)');
  await p.keyboard.press('i'); await p.waitForTimeout(80);
  check(/O hides other faces/.test(await p.textContent('#infoBar')), 'the corner view mentions O for the other faces');
  await p.keyboard.press('o'); await p.waitForTimeout(80);
  check(await A(() => localStorage.getItem('cubecam.quadOthers')) === 'false' && /O shows other faces/.test(await p.textContent('#infoBar')), 'O hides the other faces in the corner view (remembered)');
  await p.keyboard.press('o'); await p.waitForTimeout(80);
  await p.keyboard.press('Escape'); await p.waitForTimeout(80);
  check(!(await A(() => window.__ann.quad)) && await A(() => !!window.__ann.sel), 'Esc leaves the corner view, the face stays selected');
  // Files: where the recording is, to upload it
  await p.click('#annFiles'); await p.waitForTimeout(300);
  const ft = await p.textContent('#filesSec'), id = await A(() => window.__ann.id);
  check(await p.isVisible('#filesSec') && ft.includes('recordings/' + id) && /labels\.json/.test(ft) && await p.isVisible('#filesSec [data-act=dlFiles]'), 'the folder button shows where the recording\'s files are (browser storage: a button downloads them)');
  // a switch low in a long side panel never scrolls the page (that hid the header and the tabs)
  await p.click('.ann-side .tabs button[data-tab="faces"]'); await p.waitForTimeout(200);
  await p.$eval('#tab-faces', e => { e.scrollTop = 100000; });
  const sw = '#poseSec label.switch:has(input[data-act=poseInterp])'; await p.click(sw); await p.waitForTimeout(150); await p.click(sw); await p.waitForTimeout(300);
  check(await A(() => document.documentElement.scrollTop === 0 && document.querySelector('main').scrollTop === 0 && document.querySelector('.ann-side .tabs').getBoundingClientRect().top >= 0), 'clicking a switch in the side panel keeps the header and tabs in place');

  // ---- G hides the stretch around the playhead ----
  await go(45);
  await p.keyboard.press('g'); await p.waitForTimeout(100);
  check((await key(60)).gap && await A(() => !window.__ann.labels.tracks[0].keyframes.find(k => k.f === 90).gap), 'G between keyframes 30 and 60 hides that stretch (gap on 60)');
  check(/frames 31–59/.test(await p.textContent('#toasts')), 'the toast names the hidden frames');
  await go(50); await p.keyboard.press('g'); await p.waitForTimeout(100);
  check(!(await key(60)).gap, 'G inside a hidden stretch shows it again');
  await go(60); await p.keyboard.press('g'); await p.waitForTimeout(100);
  check((await key(60)).gap, 'G on a keyframe still hides the stretch before it');
  await p.keyboard.press('Control+z'); await p.waitForTimeout(80);
  check(!(await key(60)).gap, 'undo reverts it');
  await go(120); await p.keyboard.press('g'); await p.waitForTimeout(100);
  check(/after the last/.test(await p.textContent('#toasts')) && !(await A(() => window.__ann.labels.tracks[0].keyframes.some(k => k.gap))), 'after the last keyframe G explains there is nothing to hide');
  check(!errs.length, `no page errors ${JSON.stringify(errs)}`);
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL CHECKS PASSED');
  process.exit(fails ? 1 : 0);
})();
