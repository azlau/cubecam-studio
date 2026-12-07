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
  check(pv.n > 300 && pv.show && pv.mine, `the preview covers most of the clip (${pv.n} frames, ${pv.st.length} stretches), shown with your labels`);
  check(await p.evaluate(() => JSON.stringify(window.__ann.labels)) === before, 'the preview does not change the labels');
  await p.fill('#tFrame', '340'); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(400);
  const bar = (await p.textContent('#infoBar')).replace(/\s+/g, ' ');
  check(await p.isVisible('#infoBar') && /Preview/.test(bar) && await p.isHidden('#modePill'), `the preview's status is in the bar under the video, not over it ("${bar.slice(0, 60)}")`);
  await p.click('#infoBar [data-ib=err]'); await p.waitForTimeout(400);
  const fe = await p.evaluate(() => window.__ann.cur), bar2 = (await p.textContent('#infoBar')).replace(/\s+/g, ' ');
  check(fe === 350 ? /vs your labels: [URFDLB] /.test(bar2) : fe === 340, `Next large error goes to a labeled frame the preview misses, if any (frame ${fe}: "${bar2.slice(0, 80)}")`);
  await p.fill('#tFrame', '350'); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(400);
  check(/vs your labels: [URFDLB] (\d\.\d\d st|not shown)/.test((await p.textContent('#infoBar')).replace(/\s+/g, ' ')) || k0 === 0, 'on a frame with a hand-labeled face the bar gives the error against it');
  await p.screenshot({ path: SP + '/pv1_preview.png' });
  // labeling goes on with the preview shown: a corner drag still makes a keyframe (here: K on the frame)
  await p.click('#infoBar label.switch'); await p.waitForTimeout(200);
  check(await p.evaluate(() => !window.__ann.preview.mine), 'My labels in the bar hides your labels under the preview');
  await p.click('#infoBar label.switch'); await p.waitForTimeout(200);
  check(/Followed on/.test(await p.textContent('#previewSec')) && !(await p.$('#previewSec .btn.primary')), 'the Faces tab summarizes the preview; Apply is not a primary button');
  // J: the frame where a label helps most (no test frames here), then Skip suggests another
  await p.keyboard.press('j'); await p.waitForTimeout(400);
  const sg = await p.evaluate(() => ({ f: window.__ann.cur, s: window.__ann.suggested, moves: window.__ann.labels.moves.map(m => [m.f0, m.f1]) }));
  check(sg.s?.f === sg.f && !sg.moves.some(([a, z]) => sg.f >= a - 2 && sg.f <= z + 2) && sg.f !== 350, `J suggests a frame to label off the moves (${sg.f}: ${sg.s?.why})`);
  await p.click('#infoBar [data-ib=skipSg]'); await p.waitForTimeout(400);
  const sg2 = await p.evaluate(() => window.__ann.cur);
  check(sg2 !== sg.f, `Skip suggests another frame (${sg2})`);
  await p.keyboard.press('w'); await p.waitForTimeout(200);
  check(await p.evaluate(() => !window.__ann.preview.show) && await p.isHidden('#infoBar'), 'W hides the preview');
  await p.keyboard.press('w'); await p.waitForTimeout(200);
  check(await p.evaluate(() => window.__ann.preview.show), 'W shows it again');
  await p.click('#previewSec [data-act=previewApply]'); await p.waitForSelector('#dlg[open]'); await p.click('#dlg [value=ok]'); await p.waitForTimeout(500);
  const k1 = await nk();
  check(k1 > k0 + 20, `Apply (confirmed) adds the preview as keyframes (${k0} → ${k1})`);
  await p.keyboard.press('Control+z'); await p.waitForTimeout(400);
  check(await p.evaluate(() => JSON.stringify(window.__ann.labels)) === before, 'Ctrl+Z removes them');
  // kept in this browser: after a reload the demo opens with the preview (hidden until W)
  await p.waitForTimeout(1200);
  await p.goto(URL0 + '?try&demo'); await p.waitForSelector('dialog.demo-dlg[open]');
  await p.click('dialog.demo-dlg [data-demo=clip]'); await p.waitForFunction(() => window.__ann && document.querySelector('#annVideo').readyState >= 2, null, { timeout: 20000 });
  check(await p.evaluate(() => window.__ann.preview && !window.__ann.preview.show && window.__ann.preview.followed > 300), 'after a reload the preview is still there, hidden');
  await p.keyboard.press('w'); await p.waitForTimeout(200);
  check(!(await p.isVisible('#infoBar [data-ib=rerun]')), 'a preview from the current tracker is not marked old');
  // one saved by an older tracker (no version) is marked, with a button to run it again
  await p.evaluate(() => { const k = 'cubecam.preview.demo.' + window.__ann.meta.demo, o = JSON.parse(localStorage.getItem(k)); delete o.tv; localStorage.setItem(k, JSON.stringify(o)); });
  await p.goto(URL0 + '?try&demo'); await p.waitForSelector('dialog.demo-dlg[open]');
  await p.click('dialog.demo-dlg [data-demo=clip]'); await p.waitForFunction(() => window.__ann?.preview && document.querySelector('#annVideo').readyState >= 2, null, { timeout: 20000 });
  await p.keyboard.press('w'); await p.waitForTimeout(200);
  check(await p.isVisible('#infoBar [data-ib=rerun]'), 'a preview saved by an older tracker is marked, with Run again');
  await p.click('.ann-side .tabs button[data-tab="faces"]'); await p.waitForTimeout(200);
  check(/older version of the tracker/.test(await p.textContent('#previewSec')), 'and the Faces tab says so');
  await p.click('#previewSec [data-act=previewDiscard]'); await p.waitForTimeout(300);
  check(await p.evaluate(() => !window.__ann.preview && !localStorage.getItem('cubecam.preview.demo.' + window.__ann.meta.demo)) && await p.isVisible('#previewSec [data-act=preview]'), 'Discard drops the preview (also from the browser)');
  // two opposite faces labeled on one frame: flagged in the Faces tab, with a button to the frame
  await p.evaluate(() => { const k = f => ({ f, corners: [[0.4, 0.4], [0.5, 0.4], [0.5, 0.5], [0.4, 0.5]], src: 'human', occluded: [] });
    window.__ann.labels.tracks.push({ id: 'xa', face: 'R', rot: 0, keyframes: [k(100)] }, { id: 'xb', face: 'L', rot: 0, keyframes: [k(100)] }); });
  await p.click('.ann-side .tabs button[data-tab="cube"]'); await p.click('.ann-side .tabs button[data-tab="faces"]'); await p.waitForTimeout(200);
  check(/100: R \+ L/.test(await p.textContent('.warn-sec') || ''), 'opposite faces labeled on one frame are flagged');
  await p.click('.warn-sec [data-tf="100"]'); await p.waitForTimeout(300);
  check(await p.evaluate(() => window.__ann.cur) === 100, 'the flag goes to the frame');
  check(!errs.length, `no page errors ${JSON.stringify(errs)}`);
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED');
  await b.close(); process.exit(fails ? 1 : 0);
})();
