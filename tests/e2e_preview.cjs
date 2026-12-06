// Preview tracking (W, Faces tab → Preview tracking) on the built-in demo clip: the color cube tracker runs over the
// whole clip and its result is shown on its own (green outlines, stretches on the timeline, the error against a face
// labeled by hand in the pill) without changing the labels; W hides and shows it; Apply adds it as unreviewed keyframes
// (Ctrl+Z removes them); Discard drops it.
const { chromium } = require('playwright');
const path = require('path');
const SP = path.join(__dirname, 'fixtures');
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const URL0 = 'http://127.0.0.1:8765/';
(async () => {
  const b = await chromium.launch(), p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto(URL0 + '?try&demo'); await p.waitForSelector('dialog.demo-dlg[open]');
  await p.click('dialog.demo-dlg [data-demo=clip]'); await p.waitForFunction(() => window.__ann && document.querySelector('#annVideo').readyState >= 2, null, { timeout: 20000 });
  await p.click('.ann-side .tabs button[data-tab="cube"]'); await p.waitForTimeout(200); await p.click('[data-act=loadRef]'); await p.waitForTimeout(300);
  // one face labeled by hand (a detected face accepted with a click) on frame 350
  await p.fill('#tFrame', '350'); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(400);
  await p.click('#tDetect'); await p.waitForFunction(() => window.__ann.props?.f === 350, null, { timeout: 20000 }).catch(() => {});
  if (await p.evaluate(() => window.__ann.props?.list.length || 0)) { await p.click('#modePill [data-pact=all]'); await p.waitForTimeout(300); }
  await p.click('.ann-side .tabs button[data-tab="faces"]'); await p.waitForTimeout(200);
  check(await p.isVisible('#previewSec [data-act=preview]'), 'the Faces tab offers Preview tracking');
  const before = await p.evaluate(() => JSON.stringify(window.__ann.labels));
  const nk = () => p.evaluate(() => window.__ann.labels.tracks.reduce((n, t) => n + t.keyframes.length, 0));
  const k0 = await nk();
  await p.keyboard.press('w');
  await p.waitForFunction(() => window.__ann.trk?.preview, null, { timeout: 10000 });
  check(/Preview: tracking the cube/.test(await p.textContent('#modePill')), 'W starts the preview run (the pill says so)');
  await p.waitForFunction(() => window.__ann.preview && !window.__ann.trk, null, { timeout: 300000 });
  const pv = await p.evaluate(() => ({ n: window.__ann.preview.followed, st: window.__ann.preview.labels.stretches, show: window.__ann.preview.show, mine: window.__ann.preview.mine }));
  check(pv.n > 300 && pv.show && !pv.mine, `the preview covers most of the clip (${pv.n} frames, ${pv.st.length} stretches), shown, own labels hidden`);
  check(await p.evaluate(() => JSON.stringify(window.__ann.labels)) === before, 'the preview does not change the labels');
  await p.fill('#tFrame', '350'); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(500);
  const pill = (await p.textContent('#modePill')).replace(/\s+/g, ' ');
  check(/Preview · frame 350/.test(pill) && (/vs your labels: [URFDLB] (\d\.\d\d st|not shown)/.test(pill) || k0 === 0), `the pill shows the frame and the error against the face labeled here ("${pill.slice(0, 90)}")`);
  await p.screenshot({ path: SP + '/pv1_preview.png' });
  check(/Followed on/.test(await p.textContent('#previewSec')), 'the Faces tab summarizes the preview');
  await p.click('#modePill [data-vact=mine]'); await p.waitForTimeout(200);
  check(await p.evaluate(() => window.__ann.preview.mine), 'Show my labels draws them under the preview');
  await p.keyboard.press('w'); await p.waitForTimeout(200);
  check(await p.evaluate(() => !window.__ann.preview.show) && await p.isHidden('#modePill'), 'W hides the preview');
  await p.keyboard.press('w'); await p.waitForTimeout(200);
  check(await p.evaluate(() => window.__ann.preview.show), 'W shows it again');
  await p.click('#modePill [data-vact=apply]'); await p.waitForTimeout(500);
  const k1 = await nk();
  check(k1 > k0 + 20, `Apply adds the preview as keyframes (${k0} → ${k1})`);
  await p.keyboard.press('Control+z'); await p.waitForTimeout(400);
  check(await p.evaluate(() => JSON.stringify(window.__ann.labels)) === before, 'Ctrl+Z removes them');
  await p.keyboard.press('w'); await p.waitForTimeout(200);
  await p.click('#modePill [data-vact=discard]'); await p.waitForTimeout(300);
  check(await p.evaluate(() => !window.__ann.preview) && await p.isVisible('#previewSec [data-act=preview]'), 'Discard drops the preview');
  check(!errs.length, `no page errors ${JSON.stringify(errs)}`);
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED');
  await b.close(); process.exit(fails ? 1 : 0);
})();
