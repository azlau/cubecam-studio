// Tracking the whole cube (B / Shift+B) on the synthetic cube video (true corners in tests/fixtures/truth.json): from
// the U and F faces labeled on one frame, the cube is followed to the end of the video; keyframes are added for every
// face facing the camera where the 3D interpolation needs them (L appears on the way), and the faces then shown on
// every frame stay close to the truth.
const { chromium } = require('playwright');
const fs = require('fs');
const SP = require('path').join(__dirname, 'fixtures');
const truth = JSON.parse(fs.readFileSync(SP + '/truth.json'));
const { state: STATE } = JSON.parse(fs.readFileSync(SP + '/state.json'));
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const orderFree = (a, b2) => Math.min(...[0, 1, 2, 3].map(s => Math.max(...[0, 1, 2, 3].map(i => Math.hypot((a[(i + s) % 4][0] - b2[i][0]) * 640, (a[(i + s) % 4][1] - b2[i][1]) * 360)))));
const key = (f, face) => ({ f, corners: truth[f][face].corners, occluded: [], src: 'human' });
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/__test/t.webm', r => r.fulfill({ body: fs.readFileSync(SP + '/test.webm'), contentType: 'video/webm' }));
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  // U and F on frames 10, 20, 30 (three two-face frames give the recording's focal length); tracking starts at 30
  const tracks = ['U', 'F'].map(face => ({ id: face, face, rot: 0, keyframes: [10, 20, 30].map(f => key(f, face)) }));
  await p.evaluate(async ([st, tracks]) => {
    const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings', { create: true });
    const d = await recs.getDirectoryHandle('ctrk', { create: true });
    const w = async (n, data) => { const x = await (await d.getFileHandle(n, { create: true })).createWritable(); await x.write(data); await x.close(); };
    await w('video.webm', await (await fetch('/__test/t.webm')).blob());
    await w('frames.json', JSON.stringify({ count: 180, timestamps_us: Array.from({ length: 180 }, (_, i) => Math.round(i * 1e6 / 30)) }));
    await w('meta.json', JSON.stringify({ id: 'ctrk', name: 'Cube track test', created: '2026-12-06T12:00:00Z', video: { width: 640, height: 360, fps_nominal: 30 }, conditions: {} }));
    await w('labels.json', JSON.stringify({ cube: { state: st, source: 'scramble' }, tracks }));
  }, [STATE, tracks]);
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('.rcard');
  await p.click('[data-open="ctrk"]');
  await p.waitForFunction(() => window.__ann?.id === 'ctrk' && document.querySelector('#annVideo').readyState >= 2);
  const go = async f => { await p.fill('#tFrame', String(f)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(250); };
  const lastToast = () => p.evaluate(() => [...document.querySelectorAll('.toast')].map(t => t.textContent).at(-1) || '');
  const run = async k => { await p.locator('#annStage').hover(); const t0 = Date.now(); await p.keyboard.press(k); await p.waitForFunction(() => window.__ann.trk, null, { timeout: 3000 }).catch(() => {}); await p.waitForFunction(() => !window.__ann.trk, null, { timeout: 110000 }); return Date.now() - t0; };
  const shownErr = async (a, z) => p.evaluate(([a, z, tr]) => { // worst / median distance of shown faces from the truth
    const A = window.__ann, es = [];
    const of = (q, t) => Math.min(...[0, 1, 2, 3].map(s => Math.max(...[0, 1, 2, 3].map(i => Math.hypot((q[(i + s) % 4][0] - t[i][0]) * 640, (q[(i + s) % 4][1] - t[i][1]) * 360)))));
    for (let f = a; f <= z; f++) for (const t of A.labels.tracks) { const at = window.__trackAt(t, f), tq = tr[f][t.face]; if (at && tq && tq.nz > 0.3) es.push(of(at.corners, tq.corners)); }
    es.sort((x, y) => x - y); return { n: es.length, med: es[es.length >> 1], p90: es[Math.floor(es.length * 0.9)], max: es.at(-1) };
  }, [a, z, truth]);
  const missing = (a, z) => p.evaluate(([a, z, tr]) => { let n = 0; for (let f = a; f <= z; f++) for (const face of Object.keys(tr[f])) if (tr[f][face].nz > 0.35 && !window.__ann.labels.tracks.some(t => t.face === face && window.__trackAt(t, f))) n++; return n; }, [a, z, truth]);

  await go(60);
  const ms = await run('b');
  const toast = await lastToast(); console.log('   ', toast, `(${(ms / 1000).toFixed(1)} s)`);
  const ks = await p.evaluate(() => window.__ann.labels.tracks.map(t => `${t.face}:${t.keyframes.length}`).join(' '));
  const added = await p.evaluate(() => window.__ann.labels.tracks.flatMap(t => t.keyframes.filter(k => k.f > 30)).every(k => k.src === 'track' && k.reviewed === false));
  console.log('    keyframes per face:', ks);
  check(/Tracked the cube from frame 30 to 179/.test(toast), 'B tracks the cube from the last cube keyframe (30) to the end');
  check(added && /L:\d/.test(ks), 'keyframes added for every facing face (L too), all unreviewed tracker keyframes');
  const e = await shownErr(31, 179), miss = await missing(31, 179);
  console.log(`    faces shown on frames 31–179: median ${e.med.toFixed(2)} px, p90 ${e.p90.toFixed(2)}, max ${e.max.toFixed(2)} (${e.n} face-frames); ${miss} face-frames clearly in view but unlabeled`);
  check(e.med < 4 && e.p90 < 8, 'faces between the added keyframes follow the real cube');
  const tw = await p.evaluate(() => window.__twists()); check(!tw.length, `no keyframes with turned corners${tw.length ? ': ' + tw.join(' ') : ''}`);
  const orderOk = await p.evaluate(tr => window.__ann.labels.tracks.every(t => t.keyframes.filter(k => k.src === 'track').every(k => { const c = JSON.parse(JSON.stringify(k.proposal.corners)), q = tr[k.f][t.face]; return !q || Math.max(...c.map((p, i) => Math.hypot((p[0] - q.corners[i][0]) * 640, (p[1] - q.corners[i][1]) * 360))) < 15; })), truth);
  check(orderOk, 'every added keyframe lists the right corner as each corner (fixed order matches the truth)');
  check(miss < 40, 'faces in view are labeled almost everywhere');
  await p.screenshot({ path: SP + '/cube_track.png' });
  // undo removes all of it
  await p.keyboard.press('Control+z'); await p.waitForTimeout(200);
  check(await p.evaluate(() => window.__ann.labels.tracks.every(t => t.keyframes.every(k => k.f <= 30))), 'one Ctrl+Z removes the added keyframes');
  // backward: label U and F at 150, Shift+B from there tracks back to the keyframe pose at 30
  await p.evaluate(tr => { const A = window.__ann; for (const t of A.labels.tracks) t.keyframes.push({ f: 150, corners: tr[150][t.face].corners, occluded: [], src: 'human' }); A.ver++; }, truth);
  await go(150); await run('B');
  const tb = await lastToast(); console.log('   ', tb);
  check(/Tracked the cube from frame 150 to 31/.test(tb) || /Tracked the cube from frame 150 to 30/.test(tb), 'Shift+B tracks back from 150 to the keyframe at 30');
  const eb = await shownErr(31, 149); console.log(`    after Shift+B, frames 31–149: median ${eb.med.toFixed(2)} px, p90 ${eb.p90.toFixed(2)}`);
  check(eb.med < 6, 'backward tracking follows the cube too (from 150, where U is too edge-on to track, F alone carries the pose for a while)');
  // Esc stops a run and keeps what was tracked
  await p.keyboard.press('Control+z'); await go(30);
  await p.locator('#annStage').hover(); await p.keyboard.press('b');
  await p.waitForFunction(() => window.__ann.trk?.path.length > 30, null, { timeout: 30000 }); await p.keyboard.press('Escape');
  await p.waitForFunction(() => !window.__ann.trk, null, { timeout: 30000 });
  const te = await lastToast(); console.log('   ', te);
  check(/\(stopped\)/.test(te) && await p.evaluate(() => window.__ann.labels.tracks.some(t => t.keyframes.some(k => k.f > 30 && k.f < 150))), 'Esc stops and keeps the keyframes up to there');
  check(!errs.length, `no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
  await b.close();
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED'); process.exit(fails ? 1 : 0);
})();
