// Face tracker in the annotator: T tracks the selected face to the current frame from its previous keyframe (Shift+T:
// from its next keyframe) and adds one unreviewed keyframe there; on the synthetic cube video
// (tests/fixtures/test.webm, whose true face corners are in truth.json; it is drawn without anti-aliasing and hands
// cover some stickers, so 1–2 px disagreement with the truth is expected).
const { chromium } = require('playwright');
const fs = require('fs');
const SP = require('path').join(__dirname, 'fixtures');
const truth = JSON.parse(fs.readFileSync(SP + '/truth.json'));
const { state: STATE } = JSON.parse(fs.readFileSync(SP + '/state.json'));
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const err = (a, b) => Math.max(...a.map((q, k) => Math.hypot((q[0] - b[k][0]) * 640, (q[1] - b[k][1]) * 360)));
const key = (f, face) => ({ f, corners: truth[f][face].corners, occluded: [], src: 'human' });
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/__test/t.webm', r => r.fulfill({ body: fs.readFileSync(SP + '/test.webm'), contentType: 'video/webm' }));
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  const setup = async tracks => {
    await p.evaluate(async ([st, tracks]) => {
      const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings', { create: true });
      const d = await recs.getDirectoryHandle('trk', { create: true });
      const w = async (n, data) => { const x = await (await d.getFileHandle(n, { create: true })).createWritable(); await x.write(data); await x.close(); };
      if (!(await (await d.getFileHandle('video.webm', { create: true })).getFile()).size) await w('video.webm', await (await fetch('/__test/t.webm')).blob());
      await w('frames.json', JSON.stringify({ count: 180, timestamps_us: Array.from({ length: 180 }, (_, i) => Math.round(i * 1e6 / 30)) }));
      await w('meta.json', JSON.stringify({ id: 'trk', name: 'Track test', created: '2026-12-06T12:00:00Z', video: { width: 640, height: 360, fps_nominal: 30 }, conditions: {} }));
      await w('labels.json', JSON.stringify({ cube: { state: st, source: 'scramble' }, tracks }));
    }, [STATE, tracks]);
    await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('.rcard');
    await p.click('[data-open="trk"]');
    await p.waitForFunction(() => window.__ann?.id === 'trk' && document.querySelector('#annVideo').readyState >= 2);
  };
  const A = (fn, arg) => p.evaluate(fn, arg);
  const go = async f => { await p.fill('#tFrame', String(f)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(250); };
  const sel = face => A(face => { const A = window.__ann; A.sel = A.labels.tracks.find(t => t.face === face).id; }, face);
  const track = async (k, face) => {
    await sel(face); await p.locator('#annStage').hover(); const t0 = Date.now();
    await p.keyboard.press(k);
    await p.waitForFunction(() => window.__ann.trk, null, { timeout: 5000 }).catch(() => {});
    await p.waitForFunction(() => !window.__ann.trk, null, { timeout: 60000 });
    return { ms: Date.now() - t0, toast: await p.evaluate(() => [...document.querySelectorAll('.toast')].map(t => t.textContent).at(-1) || '') };
  };
  const keys = face => A(face => window.__ann.labels.tracks.find(t => t.face === face).keyframes.map(k => ({ ...k })), face);
  const poses = (face, a, b2) => A(([face, a, b2]) => { // labeled corners per frame (interpolated between keyframes)
    const t = window.__ann.labels.tracks.find(t => t.face === face), out = {};
    for (let f = a; f <= b2; f++) { const ks = t.keyframes; let i = -1; for (let j = 0; j < ks.length && ks[j].f <= f; j++) i = j; if (i < 0) continue;
      const k0 = ks[i], k1 = ks[i + 1]; if (k0.f === f) { out[f] = k0.corners; continue; } if (!k1 || k1.gap) continue;
      const u = (f - k0.f) / (k1.f - k0.f); out[f] = k0.corners.map((c, n) => [c[0] + (k1.corners[n][0] - c[0]) * u, c[1] + (k1.corners[n][1] - c[1]) * u]); }
    return out;
  }, [face, a, b2]);

  const lastToast = () => p.evaluate(() => [...document.querySelectorAll('.toast')].map(t => t.textContent).at(-1) || '');
  const press = async (k, face) => { // press T (or Shift+T) and wait for the run to finish
    if (face) await sel(face); await p.locator('#annStage').hover(); const t0 = Date.now();
    await p.keyboard.press(k);
    await p.waitForFunction(() => window.__ann.trk, null, { timeout: 3000 }).catch(() => {});
    await p.waitForFunction(() => !window.__ann.trk, null, { timeout: 60000 });
    return { ms: Date.now() - t0, toast: await lastToast() };
  };
  // 1. T on frame 60 tracks the U face from its keyframe at 30 and adds one unreviewed keyframe at 60
  await setup([{ id: 'u', face: 'U', rot: 0, keyframes: [key(30, 'U')] }, { id: 'f', face: 'F', rot: 0, keyframes: [key(0, 'F'), { ...key(120, 'F'), gap: true }] }]);
  await go(60);
  let r = await press('t', 'U'), ks = await keys('U');
  console.log('   ', r.toast);
  const k60 = ks.find(k => k.f === 60);
  check(ks.length === 2 && k60 && k60.src === 'track' && k60.reviewed === false && k60.proposal, `one keyframe added at frame 60, src track, not reviewed (${r.ms} ms for 30 frames)`);
  check(err(k60.corners, truth[60].U.corners) < 3, `its corners are ${err(k60.corners, truth[60].U.corners).toFixed(2)} px from the truth`);
  check(await A(() => window.__ann.cur) === 60 && /from frame 30 to 60/.test(r.toast), 'the playhead stays on frame 60 and the message says what was tracked');
  await p.keyboard.press('Control+z'); await p.waitForTimeout(200);
  check((await keys('U')).length === 1, 'one undo removes it');

  // 2. a long stretch: the message points to where interpolation is furthest off; H goes there, T adds a keyframe there
  await go(100); r = await press('t', 'U');
  console.log('   ', r.toast);
  const hint = await A(() => window.__ann.trackHint);
  check(hint && /not move in a straight line/.test(r.toast) && hint.f > 30 && hint.f < 100, `30→100: interpolation is off in between, hint at frame ${hint?.f}`);
  await p.keyboard.press('h'); await p.waitForTimeout(300);
  check(await A(() => window.__ann.cur) === hint?.f, 'H goes to the suggested frame');
  r = await press('t'); ks = await keys('U');
  check(ks.map(k => k.f).join() === `30,${hint?.f},100` && ks.find(k => k.f === hint?.f).src === 'track', `T there adds a keyframe from frame 30 (keys ${ks.map(k => k.f).join(', ')})`);
  // keep following the hint (H, then T) until interpolation follows the tracked path everywhere
  let rounds = 0;
  while (rounds < 12 && await A(() => window.__ann.trackHint)) {
    const f = await A(() => window.__ann.trackHint.f), before = (await keys('U')).filter(k => k.f < f).at(-1).f;
    await p.keyboard.press('h'); await p.waitForTimeout(150); await press(f - before > 0 ? 't' : 'Shift+T'); rounds++;
  }
  ks = await keys('U');
  const P = await poses('U', 30, 100), e1 = Object.entries(P).map(([f, c]) => err(c, truth[f].U.corners)), m1 = e1.reduce((s, e) => s + e, 0) / e1.length;
  console.log(`    after ${rounds} more H + T: keyframes ${ks.map(k => k.f).join(', ')}`);
  check(!await A(() => window.__ann.trackHint) && ks.length <= 16 && Math.max(...e1) < 5 && m1 < 2.5, `following the hints: ${ks.length} keyframes for frames 30–100, max ${Math.max(...e1).toFixed(2)} px, mean ${m1.toFixed(2)} px from the truth`);

  // 3. Shift+T: from the next keyframe (120, after a hidden stretch) back to frame 60
  await go(60); r = await press('Shift+T', 'F'); ks = await keys('F');
  console.log('   ', r.toast);
  const f60 = ks.find(k => k.f === 60), f120 = ks.find(k => k.f === 120);
  check(f60 && f60.src === 'track' && f60.gap && !f120.gap, 'Shift+T adds a keyframe at 60 tracked back from 120; 60–120 is shown, 0–60 stays hidden');
  check(err(f60.corners, truth[60].F.corners) < 3, `corners ${err(f60.corners, truth[60].F.corners).toFixed(2)} px from the truth`);

  // 4. lost on the way: nothing added, the playhead shows where
  const nBefore = (await keys('U')).length; await go(170); r = await press('t', 'U'); ks = await keys('U');
  console.log('   ', r.toast);
  const cur = await A(() => window.__ann.cur);
  check(ks.length === nBefore && /Lost the Up face at frame \d+/.test(r.toast) && cur > 100 && cur < 170, `U turned away: no keyframe added, playhead at frame ${cur} where it was lost`);

  // 5. Esc stops (nothing added); T on a keyframe or with no keyframe before explains itself
  await go(175); await sel('F'); await p.locator('#annStage').hover(); await p.keyboard.press('t');
  await p.waitForFunction(() => window.__ann.trk?.path.length > 15); await p.keyboard.press('Escape'); await p.waitForFunction(() => !window.__ann.trk);
  check((await keys('F')).length === 3 && /Stopped; no keyframe added/.test(await lastToast()), 'Esc stops the run and adds nothing');
  await go(120); await p.keyboard.press('t'); await p.waitForTimeout(200);
  check(/already a keyframe/.test(await lastToast()), 'T on a keyframe explains what to do');
  await sel('U'); await go(10); await p.keyboard.press('t'); await p.waitForTimeout(200);
  check(/no keyframe before this frame/.test(await lastToast()), 'T with no keyframe before explains Shift+T');
  // header timer: counts active labeling time live, opens Details on click
  const tm = await p.evaluate(async () => { const A = window.__ann; A.time.active_s = 3725; A.lastAct = performance.now(); await new Promise(r => setTimeout(r, 1300)); const el = document.querySelector('#annTimer'); return { txt: el.textContent, idle: el.classList.contains('idle') }; });
  check(/^1:02:0\d$/.test(tm.txt) && !tm.idle, `timer shows the active time and counts (${tm.txt})`);
  await p.click('#annTimer'); check(await p.locator('#annTime').isVisible(), 'clicking the timer opens Labeling time in Details');
  await p.click('[data-tab="faces"]');
  // 6. tracked keyframes carry no covers; covers an older tracker set can be cleared in one step (a person's are kept)
  const tk = (await A(() => window.__ann.labels.tracks.flatMap(t => t.keyframes.filter(k => k.src === 'track')).map(k => k.occluded.length)));
  check(tk.length >= 2 && tk.every(n => n === 0), `tracked keyframes have no covered stickers (${tk.length} keys)`);
  await A(() => { const ks = window.__ann.labels.tracks.flatMap(t => t.keyframes.filter(k => k.src === 'track'));
    ks[0].occluded = [0, 4]; delete ks[0].proposal.occluded; // as the old tracker left it
    ks[1].occluded = [2]; ks[1].proposal.occluded = []; }); // a person marked this one
  await sel('U'); await p.click('[data-tab="faces"]').catch(() => {}); await go(61); await go(60);
  const warn = await p.locator('#coverWarn').textContent().catch(() => '');
  check(/1 tracked keyframe has/.test(warn), `panel offers to clear tracker covers: "${warn.slice(0, 60)}"`);
  await p.click('[data-act="clearCovers"]');
  const after = await A(() => window.__ann.labels.tracks.flatMap(t => t.keyframes.filter(k => k.src === 'track')).slice(0, 2).map(k => k.occluded));
  check(after[0].length === 0 && after[1].join() === '2' && /Cleared the covered stickers on 1 tracked keyframe/.test(await lastToast()), `tracker covers cleared, the person's kept (${JSON.stringify(after)})`);
  check(!(await p.locator('#coverWarn').count()), 'the warning goes away');
  await p.screenshot({ path: SP + '/t1_tracked.png' });
  check(!errs.length, `no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
  await b.close();
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED'); process.exit(fails ? 1 : 0);
})();
