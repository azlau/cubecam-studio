// Corner order: a keyframe whose corners are listed from another corner (stickers drawn turned) is flagged and
// fixed by "Line up corners"; new keyframes inside a stretch take their neighbor's order; R on selected keyframes.
const { chromium } = require('playwright');
const fs = require('fs');
const SP = require('path').join(__dirname, 'fixtures');
const truth = JSON.parse(fs.readFileSync(SP + '/truth.json'));
const { state: STATE } = JSON.parse(fs.readFileSync(SP + '/state.json'));
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const sh = (c, s) => c.map((_, i) => c[(i + s) % 4]);
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/__test/t.webm', r => r.fulfill({ body: fs.readFileSync(SP + '/test.webm'), contentType: 'video/webm' }));
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  const face = Object.keys(truth[60]).find(k => [30, 45, 60].every(f => truth[f][k]?.nz > 0.5));
  const setup = async (id, keys) => {
    await p.evaluate(async ([st, face, keys, id]) => {
      const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings', { create: true });
      const d = await recs.getDirectoryHandle(id, { create: true });
      const w = async (n, data) => { const x = await (await d.getFileHandle(n, { create: true })).createWritable(); await x.write(data); await x.close(); };
      await w('video.webm', await (await fetch('/__test/t.webm')).blob());
      await w('frames.json', JSON.stringify({ count: 180, timestamps_us: Array.from({ length: 180 }, (_, i) => Math.round(i * 1e6 / 30)) }));
      await w('meta.json', JSON.stringify({ id, name: id, created: '2026-12-06T12:00:00Z', video: { width: 640, height: 360, fps_nominal: 30 }, conditions: {} }));
      await w('labels.json', JSON.stringify({ cube: { state: st, source: 'scramble' }, tracks: [{ id: 'a', face, rot: 0, keyframes: keys.map(([f, c]) => ({ f, corners: c, occluded: [] })) }] }));
    }, [STATE, face, keys, id]);
  };
  const A = (fn, arg) => p.evaluate(fn, arg);
  const open = async id => { await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('.rcard'); await p.click(`[data-open="${id}"]`); await p.waitForFunction(id => window.__ann?.id === id && document.querySelector('#annVideo').readyState >= 2, id); };
  const go = async f => { await p.fill('#tFrame', String(f)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(350); };
  const keys = () => A(() => window.__ann.labels.tracks[0].keyframes.map(k => ({ f: k.f, c: k.corners, occ: k.occluded })));
  const same = (a, b) => a.every((q, i) => Math.hypot(q[0] - b[i][0], q[1] - b[i][1]) < 0.005);
  // which rotation of the truth corners the stored list is (0 = same order as frame 30's)
  const orderOf = (c, T) => [0, 1, 2, 3].find(s => same(c, sh(T, s)));

  // ---- a turned keyframe is flagged and lined up ----
  const C = f => truth[f][face].corners;
  await setup('tw', [[30, C(30)], [45, sh(C(45), 1)], [60, C(60)]]);
  await open('tw'); await go(45);
  check(await p.isVisible('#twistWarn') && /Corners turned/.test(await p.textContent('#twistWarn')), 'turned keyframe is flagged in the panel');
  await p.screenshot({ path: SP + '/c1_twist.png' });
  await A(() => { window.__ann.labels.tracks[0].keyframes[1].occluded = [0]; }); // a covered sticker (image cell 0) stays the same cell
  await p.click('[data-act="lineup"]'); await p.waitForTimeout(150);
  let K = await keys();
  check(orderOf(K[0].c, C(30)) === 0 && orderOf(K[1].c, C(45)) === 0 && orderOf(K[2].c, C(60)) === 0, 'Line up corners turns only the odd keyframe back');
  const cellAt = (c, k) => { const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = c, u = (k % 3 + .5) / 3, v = (Math.floor(k / 3) + .5) / 3; const top = [x0 + (x1 - x0) * u, y0 + (y1 - y0) * u], bot = [x3 + (x2 - x3) * u, y3 + (y2 - y3) * u]; return [top[0] + (bot[0] - top[0]) * v, top[1] + (bot[1] - top[1]) * v]; };
  const before = cellAt(sh(C(45), 1), 0), after = cellAt(K[1].c, K[1].occ[0]);
  check(K[1].occ.length === 1 && Math.hypot(before[0] - after[0], before[1] - after[1]) < 0.02, 'a covered sticker stays on the same image cell');
  check(await p.isHidden('#twistWarn'), 'warning gone');
  await p.keyboard.press('Control+z'); await p.waitForTimeout(100);
  check(orderOf((await keys())[1].c, C(45)) === 1, 'undo restores it');

  // ---- R on selected keyframes only ----
  await A(() => { const A = window.__ann; A.ksel = { id: A.labels.tracks[0].id, a: 45, b: 45, fs: [45] }; });
  await p.keyboard.press('Shift+R'); await p.waitForTimeout(100);
  K = await keys();
  check(orderOf(K[1].c, C(45)) !== 1 && orderOf(K[0].c, C(30)) === 0 && orderOf(K[2].c, C(60)) === 0, `R with a keyframe selected turns only that keyframe (order ${orderOf(K[1].c, C(45))})`);

  // ---- a new keyframe inside a stretch takes its neighbor's corner order ----
  await setup('nw', [[30, sh(C(30), 2)], [60, sh(C(60), 2)]]);
  await open('nw'); await go(45);
  await p.keyboard.press('n');
  const scr = ([x, y]) => A(([x, y]) => { const A = window.__ann, r = document.querySelector('#annCanvas').getBoundingClientRect(); return [r.left + A.view.tx + A.view.z * (A.L.ox + x * A.L.dw), r.top + A.view.ty + A.view.z * (A.L.oy + y * A.L.dh)]; }, [x, y]);
  for (const q of C(45)) await p.mouse.click(...await scr(q));
  await p.waitForTimeout(150);
  K = await keys();
  check(await A(() => window.__ann.labels.tracks.length) === 1 && K.length === 3 && K[1].f === 45 && orderOf(K[1].c, C(45)) === 2, `new keyframe at 45 lists its corners like its neighbors (order ${orderOf(K[1].c, C(45))})`);
  check(await p.isHidden('#twistWarn'), 'no warning after labeling inside the stretch');
  // ---- a corner outside the picture: zoom out below 100%, place it in the margin ----
  await go(90); await p.keyboard.press('Escape');
  for (let i = 0; i < 3; i++) await p.keyboard.press('-');
  await p.waitForTimeout(200);
  const z = await A(() => window.__ann.view.z);
  const box = await p.$eval('#annCanvas', e => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top }; });
  const at = xy => A(([x, y]) => { const a = window.__ann; return [a.view.tx + a.view.z * (a.L.ox + x * a.L.dw), a.view.ty + a.view.z * (a.L.oy + y * a.L.dh)]; }, xy);
  const n0 = await A(() => window.__ann.labels.tracks.reduce((n, t) => n + t.keyframes.length, 0));
  await p.keyboard.press('n');
  for (const q of [[-0.12, 0.2], [0.3, 0.2], [0.3, 0.7], [-0.12, 0.7]]) { const s2 = await at(q); await p.mouse.click(box.x + s2[0], box.y + s2[1]); await p.waitForTimeout(80); }
  await p.waitForTimeout(300);
  const nk = await A(() => { const a = window.__ann; for (const t of a.labels.tracks) { const k = t.keyframes.find(k => k.f === a.cur); if (k) return k.corners; } return null; });
  check(z < 1 && nk && Math.min(...nk.map(c => c[0])) < -0.1 && (await A(() => window.__ann.labels.tracks.reduce((n, t) => n + t.keyframes.length, 0))) === n0 + 1, `zoomed out to ${Math.round(z * 100)}%, a face with 2 corners left of the picture is kept as placed (x ${nk && Math.min(...nk.map(c => c[0])).toFixed(2)})`);
  await p.keyboard.press('f');
  check(!errs.length, `no page errors ${JSON.stringify(errs)}`);
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL CHECKS PASSED');
  process.exit(fails ? 1 : 0);
})();
