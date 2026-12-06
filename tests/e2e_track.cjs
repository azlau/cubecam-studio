// Face tracker in the annotator: T follows the selected face forward, Shift+T backward, on the synthetic cube video
// (tests/fixtures/test.webm, whose true face corners are in truth.json; it is drawn without anti-aliasing and hands
// cover some stickers, so 1–2 px disagreement with the truth is expected). Checks accuracy against the truth, sparse
// keyframes marked src 'track' and not reviewed, stopping rules, gaps, Esc, and that one undo removes a whole run.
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

  // 1. U face from frame 30 forward: follows it until it turns away, accurately, with few keyframes
  await setup([{ id: 'u', face: 'U', rot: 0, keyframes: [key(30, 'U')] }, { id: 'f', face: 'F', rot: 0, keyframes: [key(0, 'F'), { ...key(120, 'F'), gap: true }] }]);
  await go(30);
  let r = await track('t', 'U'), ks = await keys('U'); const end = ks.at(-1).f;
  console.log('   ', r.toast);
  check(end > 100 && /turned too far|no longer matches|edge|too small/.test(r.toast), `U tracked from 30 to ${end} and stopped by itself (${r.ms} ms, ${((r.ms) / (end - 30)).toFixed(0)} ms/frame)`);
  const added = ks.filter(k => k.f > 30);
  check(added.length >= 2 && added.length < (end - 30) / 3 && added.every(k => k.src === 'track' && k.reviewed === false && k.proposal), `${added.length} sparse keyframes for ${end - 30} frames, all src track and not reviewed`);
  let P = await poses('U', 30, end), errs1 = Object.entries(P).filter(([f]) => truth[f].U?.nz > 0.35).map(([f, c]) => err(c, truth[f].U.corners));
  check(errs1.length > 60 && Math.max(...errs1) < 5 && errs1.reduce((s, e) => s + e, 0) / errs1.length < 2, `U corners vs truth over ${errs1.length} frames: max ${Math.max(...errs1).toFixed(2)} px, mean ${(errs1.reduce((s, e) => s + e, 0) / errs1.length).toFixed(2)} px`);
  check(await A(() => window.__ann.cur) === end, 'playhead ends on the last tracked frame');
  // one undo removes the whole run
  await p.keyboard.press('Control+z'); await p.waitForTimeout(200);
  check((await keys('U')).length === 1, 'one undo removes the whole run');

  // 2. F from 0 forward into a hidden stretch: stops at the keyframe at 120 and joins it (gap removed)
  await go(0); r = await track('t', 'F'); ks = await keys('F');
  console.log('   ', r.toast);
  const k120 = ks.find(k => k.f === 120);
  check(/next keyframe \(frame 120\)/.test(r.toast) && ks.filter(k => k.f > 0 && k.f < 120).every(k => k.src === 'track') && k120 && !k120.gap && k120.src === 'human', `F stops at the next keyframe and connects to it (gap removed); ${ks.length - 2} keyframes added`);
  P = await poses('F', 0, 120); const e2 = Object.entries(P).map(([f, c]) => err(c, truth[f].F.corners)), m2 = e2.reduce((s, e) => s + e, 0) / e2.length;
  check(ks.some(k => k.src === 'track' && k.occluded.length), `stickers under the hands are marked covered on tracked keyframes (${[...new Set(ks.flatMap(k => k.occluded))].join(',')})`);
  check(e2.length === 121 && Math.max(...e2) < 5 && m2 < 2, `F corners vs truth over frames 0–120: max ${Math.max(...e2).toFixed(2)} px, mean ${m2.toFixed(2)} px`);
  await p.keyboard.press('Control+z'); await p.waitForTimeout(200);

  // 3. backward from the gapped keyframe at 120: fills the hidden stretch back to frame 1 and shows it
  await go(120); r = await track('Shift+T', 'F'); ks = await keys('F');
  console.log('   ', r.toast);
  check(/previous keyframe \(frame 0\)/.test(r.toast) && ks.every(k => !k.gap) && ks.filter(k => k.src === 'track').length >= 2, `backward run reaches frame 1 and the stretch is shown (${ks.length - 2} keyframes)`);
  P = await poses('F', 0, 120); const e3 = Object.entries(P).map(([f, c]) => err(c, truth[f].F.corners)), m3 = e3.reduce((s, e) => s + e, 0) / e3.length;
  check(e3.length === 121 && Math.max(...e3) < 5 && m3 < 2, `backward: F corners vs truth max ${Math.max(...e3).toFixed(2)} px, mean ${m3.toFixed(2)} px`);
  await p.keyboard.press('Control+z'); await p.waitForTimeout(200);

  // 4. starting on an interpolated frame adds a start keyframe there; Esc stops a run early
  await A(() => { const t = window.__ann.labels.tracks.find(t => t.face === 'F'); delete t.keyframes[1].gap; });
  await go(10); await sel('F'); await p.locator('#annStage').hover();
  await p.keyboard.press('t'); await p.waitForFunction(() => window.__ann.trk?.path.length > 15);
  await p.keyboard.press('Escape'); await p.waitForFunction(() => !window.__ann.trk);
  ks = await keys('F'); const last = ks.filter(k => k.f < 120).at(-1).f;
  check(ks.some(k => k.f === 10 && k.src === 'interp') && last > 20 && last < 110 && ks.find(k => k.f === 120 && !k.gap), `Esc stops early (at frame ${last}); a start keyframe was added on the interpolated frame; the rest stays interpolated`);
  // tracking nothing: unlabeled frame
  await A(() => { window.__ann.sel = window.__ann.labels.tracks.find(t => t.face === 'U').id; }); await go(5); await p.keyboard.press('t'); await p.waitForTimeout(300);
  check(await A(() => !window.__ann.trk && [...document.querySelectorAll('.toast')].at(-1).textContent.includes('not labeled on this frame')), 'T on a frame where the face is not labeled explains why');
  await p.screenshot({ path: SP + '/t1_tracked.png' });
  check(!errs.length, `no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
  await b.close();
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED'); process.exit(fails ? 1 : 0);
})();
