// Cube tracking test (Details → Cube tracking test) on the built-in demo clip: suggested test frames spread over the
// video and off the moves, a face labeled on one of them (here a detected face accepted by hand, which counts as
// labeled by a person), the test running the color tracking over the clip without touching the labels, its report
// (B's label found on that face, corner error, the tracker's own error, Show, Download report with numbers only).
// Labels on a demo are kept in the browser: after a reload, opening the demo again brings them back; Forget them
// starts over.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const SP = path.join(__dirname, 'fixtures');
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const URL0 = 'http://127.0.0.1:8765/';
(async () => {
  const b = await chromium.launch(), ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true }), p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  const openClip = async () => {
    await p.goto(URL0 + '?try&demo'); await p.waitForSelector('dialog.demo-dlg[open]');
    await p.click('dialog.demo-dlg [data-demo=clip]'); await p.waitForFunction(() => window.__ann && document.querySelector('#annVideo').readyState >= 2, null, { timeout: 20000 });
  };
  const keys = () => p.evaluate(() => window.__ann.labels.tracks.reduce((n, t) => n + t.keyframes.length, 0));
  await openClip();
  await p.click('.ann-side .tabs button[data-tab="cube"]'); await p.waitForTimeout(200); await p.click('[data-act=loadRef]'); await p.waitForTimeout(300);
  // ---- test frames ----
  await p.click('.ann-side .tabs button[data-tab="details"]'); await p.waitForTimeout(200);
  check(await p.isDisabled('[data-act=cubeTest]'), 'Test cube tracking is off until a face is labeled by hand');
  await p.click('[data-act=testFrames]'); await p.waitForTimeout(300);
  const tf = await p.evaluate(() => ({ tf: window.__ann.labels.test_frames, moves: window.__ann.labels.moves.map(m => [m.f0, m.f1]) }));
  check(tf.tf.length >= 20 && tf.tf.every(f => !tf.moves.some(([a, z]) => f >= a - 2 && f <= z + 2)) && tf.tf.at(-1) - tf.tf[0] > 400, `about 24 test frames spread over the clip, none during a move (${tf.tf.join(' ')})`);
  check((await p.$$('#cubeTestSec [data-tf]')).length === tf.tf.length && /0 of \d+ test frames labeled/.test(await p.textContent('#cubeTestSec')), 'they are listed in Details, none labeled yet');
  // label the test frame nearest 350 (a detected face, accepted by hand)
  const f1 = tf.tf.reduce((m, f) => Math.abs(f - 350) < Math.abs(m - 350) ? f : m, tf.tf[0]);
  await p.click(`#cubeTestSec [data-tf="${f1}"]`); await p.waitForTimeout(500);
  check(await p.evaluate(() => window.__ann.cur) === f1, `a test frame's chip goes to it (${f1})`);
  await p.click('#tDetect'); await p.waitForFunction(f => window.__ann.props?.f === f, f1, { timeout: 20000 }).catch(() => {});
  const nprop = await p.evaluate(() => window.__ann.props?.list.length || 0);
  if (nprop) { await p.click('#modePill [data-pact=all]'); await p.waitForTimeout(300); }
  // labeling switches to the Faces tab; the bar under the video keeps the test frames at hand
  const bar = await p.textContent('#testBar');
  check(nprop >= 1 && await p.isVisible('#testBar') && /1 of \d+/.test(bar) && /Test frame \d+: .*labeled/.test(bar), `a face labeled on frame ${f1} counts, shown in the bar under the video (${nprop} accepted; "${bar.replace(/\s+/g, ' ').trim().slice(0, 80)}")`);
  await p.screenshot({ path: SP + '/ct0_bar.png' });
  await p.keyboard.press('j'); await p.waitForTimeout(400);
  const nx = await p.evaluate(() => window.__ann.cur);
  check(nx === tf.tf.find(f => f > f1), `J goes to the next test frame not labeled yet (${nx}), without leaving the Faces tab`);
  await p.click('#testBar [data-tb=skip]'); await p.waitForTimeout(400);
  const sk = await p.evaluate(() => ({ tf: window.__ann.labels.test_frames, cur: window.__ann.cur }));
  check(!sk.tf.includes(nx) && sk.tf.length === tf.tf.length - 1 && sk.cur !== nx, `Skip this frame leaves it out and goes on (${sk.tf.length} left, now on ${sk.cur})`);
  await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
  check((await p.evaluate(() => window.__ann.labels.test_frames.length)) === tf.tf.length, 'Ctrl+Z brings it back');
  await p.fill('#tFrame', String(nx)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(300);
  await p.click('#testBar [data-tb=prev]'); await p.waitForTimeout(300);
  check(await p.evaluate(() => window.__ann.cur) === f1, 'the bar\'s previous button goes back to the labeled test frame');
  await p.click('.ann-side .tabs button[data-tab="details"]'); await p.waitForTimeout(200);
  check(/1 of \d+ test frames labeled/.test(await p.textContent('#cubeTestSec')), 'Details shows the same progress');
  // ---- the test ----
  const before = await p.evaluate(() => JSON.stringify(window.__ann.labels.tracks));
  await p.click('#testBar [data-tb=test]'); await p.waitForSelector('#dlg[open] #ctProg'); // from the bar
  await p.waitForSelector('#dlg[open] form.bench', { timeout: 300000 });
  const rep = await p.evaluate(() => window.__ann.cubeTestRep);
  const r0 = rep.rows[0];
  check(rep.summary.truth_faces === nprop && rep.rows.every(r => r.f === f1), `the report covers the hand-labeled faces (${rep.summary.truth_faces})`);
  // (how close is what the test measures; here only that it measured: the face is found or the reason is given)
  check(['found', 'wrong face', 'cube not followed', 'during a move', 'face not shown'].includes(r0.status) && (r0.status !== 'found' || r0.err_px > 0) && r0.face_px > 50 && rep.summary.median_px != null === (r0.status === 'found'),
    `each labeled face gets B's result: ${r0.status}${r0.err_px != null ? `, ${r0.err_px} px on a ${r0.face_px} px face` : ''}; tracker ${r0.raw_err_px} px`);
  check(await p.evaluate(() => JSON.stringify(window.__ann.labels.tracks)) === before, 'the test does not change the labels');
  await p.screenshot({ path: SP + '/ct1_report.png' });
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#ctDl')]);
  const out = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
  check(out.format === 'cubecam-cube-tracking-test' && !out._pred && out.rows.length === rep.rows.length && !JSON.stringify(out).includes('data:'), 'Download report: numbers only');
  await p.click('#dlg [data-ct="0"]'); await p.waitForTimeout(400);
  check(await p.evaluate(f => window.__ann.cur === f && window.__ann.ghost?.f === f, f1), 'Show goes to the frame and draws B\'s outline');
  await p.screenshot({ path: SP + '/ct2_show.png' });
  // ---- labels on the demo are kept ----
  await p.waitForTimeout(1200); // saved
  const n0 = await keys();
  await openClip();
  const back = await p.evaluate(() => ({ n: window.__ann.labels.tracks.reduce((n, t) => n + t.keyframes.length, 0), tf: window.__ann.labels.test_frames?.length, moves: window.__ann.labels.moves.length }));
  check(back.n === n0 && back.tf === tf.tf.length && back.moves === 13, `after a reload, the demo opens with its labels, test frames and moves (${back.n} keyframes)`);
  await p.click('.ann-side .tabs button[data-tab="details"]'); await p.waitForTimeout(200);
  check(await p.isVisible('[data-act=cubeTestShow]'), 'after a reload, the last test result is still there (Last result)');
  await p.click('[data-act=cubeTestShow]'); await p.waitForSelector('#ctDl'); await p.click('#dlg [value=ok]'); await p.waitForTimeout(200);
  await p.click('[data-act=forgetDemo]'); await p.click('#dlg [value=ok]'); await p.waitForTimeout(300);
  await openClip();
  check(await keys() === 0, 'Forget them: the demo opens empty again');
  check(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
  await b.close();
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED'); process.exit(fails ? 1 : 0);
})();
