// Automatic face detection in the annotator: S shows proposals, a click accepts one, Enter accepts all,
// and with "Accept automatically" on, confident faces become keyframes flagged auto until reviewed.
const { chromium } = require('playwright');
const fs = require('fs');
const SP = require('path').join(__dirname, 'fixtures');
const truth = JSON.parse(fs.readFileSync(SP + '/truth.json'));
const { state: STATE } = JSON.parse(fs.readFileSync(SP + '/state.json'));
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const cornerErr = (a, b) => Math.min(...[0, 1, 2, 3].map(s => Math.max(...a.map((q, k) => Math.hypot((q[0] - b[(k + s) % 4][0]) * 640, (q[1] - b[(k + s) % 4][1]) * 360)))));
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await p.addInitScript(() => { if (!localStorage.getItem('cubecam.moreTools')) localStorage.setItem('cubecam.moreTools', 'true'); }); // the tools folded under More tools: open
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/__test/t.webm', r => r.fulfill({ body: fs.readFileSync(SP + '/test.webm'), contentType: 'video/webm' }));
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  await p.evaluate(async st => {
    localStorage.removeItem('cubecam.autoAccept');
    const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings', { create: true });
    const d = await recs.getDirectoryHandle('det', { create: true });
    const w = async (n, data) => { const x = await (await d.getFileHandle(n, { create: true })).createWritable(); await x.write(data); await x.close(); };
    await w('video.webm', await (await fetch('/__test/t.webm')).blob());
    await w('frames.json', JSON.stringify({ count: 180, timestamps_us: Array.from({ length: 180 }, (_, i) => Math.round(i * 1e6 / 30)) }));
    await w('meta.json', JSON.stringify({ id: 'det', name: 'Detect test', created: '2026-12-06T12:00:00Z', video: { width: 640, height: 360, fps_nominal: 30 }, conditions: {} }));
    await w('labels.json', JSON.stringify({ cube: { state: st, source: 'scramble' }, tracks: [] }));
  }, STATE);
  await p.reload(); await p.waitForSelector('.rcard');
  await p.click('[data-open="det"]');
  await p.waitForFunction(() => window.__ann?.id === 'det' && document.querySelector('#annVideo').readyState >= 2);
  const A = (fn, arg) => p.evaluate(fn, arg);
  const scr = ([x, y]) => A(([x, y]) => { const A = window.__ann, r = document.querySelector('#annCanvas').getBoundingClientRect(); return [r.left + A.view.tx + A.view.z * (A.L.ox + x * A.L.dw), r.top + A.view.ty + A.view.z * (A.L.oy + y * A.L.dh)]; }, [x, y]);
  const go = async f => { await p.fill('#tFrame', String(f)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(400); };
  const props = () => A(() => window.__ann.props?.f === window.__ann.cur ? window.__ann.props.list.map(x => ({ face: x.face, rot: x.rot, corners: x.corners, confident: x.confident })) : []);
  const tracks = () => A(() => window.__ann.labels.tracks.map(t => ({ face: t.face, rot: t.rot, keys: t.keyframes.map(k => ({ f: k.f, auto: k.reviewed === false, src: k.src, corners: k.corners })) })));
  // the stickers each labeled face shows match the rendered truth
  const stickersOk = (f, face) => A(async ([f, face, T]) => {
    const C = await import('/js/cube.js'); const A = window.__ann, t = A.labels.tracks.find(t => t.face === face), q = t.keyframes.find(k => k.f === f).corners;
    const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q; const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3, den = dx1 * dy2 - dx2 * dy1, g = (dx3 * dy2 - dx2 * dy3) / den, h = (dx1 * dy3 - dx3 * dy1) / den;
    const H = (u, v) => { const w = g * u + h * v + 1; return [((x1 - x0 + g * x1) * u + (x3 - x0 + h * x3) * v + x0) / w, ((y1 - y0 + g * y1) * u + (y3 - y0 + h * y3) * v + y0) / w]; };
    const exp = []; for (let k = 0; k < 9; k++) { const c = H((k % 3 + .5) / 3, (Math.floor(k / 3) + .5) / 3); let bi = 0, bd = 9; T.centers.forEach((z, i) => { const d = Math.hypot(z[0] - c[0], z[1] - c[1]); if (d < bd) { bd = d; bi = i; } }); exp.push(T.colors[bi]); }
    return C.faceStickers(A.labels.cube.state, t.face, t.rot).join('') === exp.join('');
  }, [f, face, truth[f][face]]);
  const seen = f => Object.keys(truth[f]).filter(k => truth[f][k].nz >= 0.5);

  // ---- S shows proposals ----
  const F1 = 60;
  await go(F1); await p.keyboard.press('s'); await p.waitForTimeout(200);
  let P = await props();
  const want = seen(F1);
  check(P.length === want.length && want.every(f => P.some(x => x.face === f)), `S proposes every clearly visible face with the right name: ${P.map(x => x.face).join('')} (truth ${want.join('')})`);
  check(P.every(x => cornerErr(x.corners, truth[F1][x.face].corners) < 6), `proposal corners within 6 px: ${P.map(x => cornerErr(x.corners, truth[F1][x.face].corners).toFixed(1)).join(', ')}`);
  check((await tracks()).length === 0, 'nothing is labeled before a proposal is accepted');
  check(await p.isVisible('#modePill') && /found/.test(await p.textContent('#modePill')), `hint shown: "${await p.textContent('#modePill')}"`);
  await p.screenshot({ path: SP + '/d1_proposals.png' });

  // ---- click accepts one ----
  const first = P[0];
  const c = first.corners.reduce((s, q) => [s[0] + q[0] / 4, s[1] + q[1] / 4], [0, 0]);
  await p.mouse.click(...await scr(c)); await p.waitForTimeout(150);
  let T = await tracks();
  check(T.length === 1 && T[0].face === first.face && T[0].keys[0].f === F1 && !T[0].keys[0].auto && T[0].keys[0].src === 'detect', `click accepts that face as a reviewed keyframe: ${JSON.stringify(T.map(t => t.face))}`);
  check(await stickersOk(F1, first.face), 'accepted face has the right stickers and rotation');
  check((await props()).length === P.length - 1, 'the accepted proposal is no longer shown');

  // ---- Enter accepts the rest; undo takes them back in one step ----
  await p.keyboard.press('Enter'); await p.waitForTimeout(150);
  T = await tracks();
  check(T.length === want.length && (await props()).length === 0, `Enter accepts all remaining: ${T.map(t => t.face).join('')}`);
  let allOk = true; for (const f of want) allOk = allOk && await stickersOk(F1, f);
  check(allOk, 'every accepted face has the right stickers');
  await p.keyboard.press('Control+z'); await p.waitForTimeout(100);
  check((await tracks()).length === 1, 'one undo removes the faces accepted with Enter');
  await p.keyboard.press('Control+Shift+z'); await p.waitForTimeout(100);

  // ---- labeled faces are not proposed again ----
  await p.keyboard.press('s'); await p.waitForTimeout(150);
  check((await props()).length === 0, 'S on a fully labeled frame proposes nothing');

  // ---- Esc dismisses; moving to another frame hides proposals ----
  await go(90); await p.keyboard.press('s'); await p.waitForTimeout(150);
  const n90 = (await props()).length;
  await p.keyboard.press('Escape'); await p.waitForTimeout(80);
  check(n90 > 0 && (await props()).length === 0, `Esc dismisses the ${n90} proposals`);
  await p.keyboard.press('s'); await p.waitForTimeout(150); await go(91);
  check((await props()).length === 0, 'proposals disappear when the frame changes');

  // ---- auto-accept ----
  await p.click('label.switch:has([data-act="autoAccept"])'); await p.waitForTimeout(80);
  check(await A(() => localStorage.getItem('cubecam.autoAccept')) === 'true', 'auto-accept setting is remembered');
  const F2 = 120;
  await go(F2); await p.click('#tDetect'); await p.waitForTimeout(200);
  T = await tracks();
  const autoKeys = T.flatMap(t => t.keys.filter(k => k.f === F2 && k.auto).map(() => t.face));
  const conf = seen(F2);
  check(autoKeys.length >= 1 && autoKeys.every(f => conf.includes(f)), `confident faces added without a click, flagged auto: ${autoKeys.join('')} (visible ${conf.join('')}, ${(await props()).length} left to click)`);
  let ok2 = true; for (const f of autoKeys) ok2 = ok2 && await stickersOk(F2, f);
  check(ok2, 'auto-accepted faces have the right stickers');
  await p.screenshot({ path: SP + '/d2_auto.png' });
  // K marks reviewed
  const fa = autoKeys[0];
  await A(face => { const A = window.__ann; A.sel = A.labels.tracks.find(t => t.face === face).id; }, fa);
  await p.keyboard.press('k'); await p.waitForTimeout(100);
  T = await tracks();
  check(!T.find(t => t.face === fa).keys.find(k => k.f === F2).auto, 'K marks an auto keyframe reviewed');
  // dragging a corner of another auto keyframe also marks it reviewed
  // dragging a corner of an auto keyframe also marks it reviewed
  await A(([face, f]) => { window.__ann.labels.tracks.find(t => t.face === face).keyframes.find(k => k.f === f).reviewed = false; }, [fa, F2]);
  const k = T.find(t => t.face === fa).keys.find(k => k.f === F2), s0 = await scr(k.corners[0]);
  await p.mouse.move(...s0); await p.mouse.down(); await p.mouse.move(s0[0] + 3, s0[1] + 2, { steps: 3 }); await p.mouse.up(); await p.waitForTimeout(100);
  T = await tracks();
  check(!T.find(t => t.face === fa).keys.find(k => k.f === F2).auto, 'editing an auto keyframe marks it reviewed');
  // saved file keeps the flag for keyframes still unreviewed
  await A(() => { const A = window.__ann; const t = A.labels.tracks[0]; t.keyframes.push({ f: 170, corners: t.keyframes[0].corners, occluded: [], src: 'track', reviewed: false }); });
  await p.keyboard.press('Control+s'); await p.waitForTimeout(400);
  const saved = await A(async () => { const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings')).getDirectoryHandle('det'); return JSON.parse(await (await (await d.getFileHandle('labels.json')).getFile()).text()); });
  const allK = saved.tracks.flatMap(t => t.keyframes);
  check(allK.some(k => k.f === 170 && k.reviewed === false) && allK.filter(k => k.reviewed === false).length === 1 && !allK.some(k => 'auto' in k), 'labels.json stores reviewed: false only on unreviewed keyframes (no old auto flag)');
  fs.writeFileSync(SP + '/labels_detect.json', JSON.stringify(saved, null, 1));
  check(!errs.length, `no page errors ${JSON.stringify(errs)}`);
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL CHECKS PASSED');
  process.exit(fails ? 1 : 0);
})();
