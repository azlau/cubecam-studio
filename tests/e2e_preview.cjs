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
  await p.goto(URL0 + '?try&demo');
  await p.waitForSelector('dialog.demo-dlg[open]'); await p.keyboard.press('Escape'); // (the demo dialog: opened again below)
  // the side bar folds to icons (\, or its button), remembered
  const railW = () => p.evaluate(() => document.querySelector('.rail').getBoundingClientRect().width);
  const w0 = await railW(); await p.click('#railToggle'); await p.waitForTimeout(200); const w1 = await railW();
  check(w0 > 150 && w1 < 80 && await p.evaluate(() => localStorage.getItem('cubecam.railMin')) === 'true', `the side bar folds to icons (${Math.round(w0)} → ${Math.round(w1)} px), remembered`);
  await p.keyboard.press('Backslash'); await p.waitForTimeout(200);
  check(await railW() > 150, '\\ shows it again');
  await p.keyboard.press('Backslash'); await p.waitForTimeout(200);
  await p.goto(URL0 + '?try&demo'); await p.waitForSelector('dialog.demo-dlg[open]');
  await p.click('dialog.demo-dlg [data-demo=clip]'); await p.waitForFunction(() => window.__ann && document.querySelector('#annVideo').readyState >= 2, null, { timeout: 20000 });
  await p.click('.ann-side .tabs button[data-tab="cube"]'); await p.waitForTimeout(200); await p.click('[data-act=loadRef]'); await p.waitForTimeout(300);
  // one face labeled by hand (a detected face accepted with a click) on frame 350
  await p.fill('#tFrame', '350'); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(400);
  await p.click('#tDetect'); await p.waitForFunction(() => window.__ann.props?.f === 350, null, { timeout: 20000 }).catch(() => {});
  if (await p.evaluate(() => window.__ann.props?.list.length || 0)) { await p.click('#modePill [data-pact=all]'); await p.waitForTimeout(300); }
  await p.click('.ann-side .tabs button[data-tab="predict"]'); await p.waitForTimeout(200);
  check(await railW() < 80, 'the folded side bar stays folded after a reload');
  check(await p.isVisible('#previewSec [data-act=preview]'), 'the Prediction tab offers the cube tracker');
  // the video keeps its size: the bar under it is always there, on one line, the transport too
  const stageH = () => p.evaluate(() => document.querySelector('#annStage').getBoundingClientRect().height);
  const oneLine = sel => p.evaluate(s => { const e = document.querySelector(s); return e.scrollHeight <= e.clientHeight + 1 && e.getBoundingClientRect().height < 48; }, sel);
  const h0 = await stageH();
  check(await p.isVisible('#infoBar') && await oneLine('#infoBar') && await oneLine('.transport'), 'the bar under the video and the transport keep one height each');
  check(!(await p.$('#testBar')) && !(await p.$('#cubeTestSec')) && await p.isVisible('#tTodo'), 'no test frames: Next to label (J) is in the transport');
  const before = await p.evaluate(() => JSON.stringify(window.__ann.labels));
  const nk = () => p.evaluate(() => window.__ann.labels.tracks.reduce((n, t) => n + t.keyframes.length, 0));
  const k0 = await nk();
  // on a touch screen there is no Esc: the bar has a Stop button (it stays the same element while the frame number changes)
  await p.keyboard.press('w');
  await p.waitForFunction(() => window.__ann.trk?.preview, null, { timeout: 10000 });
  await p.waitForTimeout(800);
  const stopTxt = (await p.textContent('#modePill')).replace(/\s+/g, ' ');
  check(/^Cube tracker: forward \(pass 1\/2\) · frame \d+\/479/.test(stopTxt.trim()) && !/ frames ·/.test(stopTxt), `the bar says what the preview is doing ("${stopTxt.trim().slice(0, 70)}")`);
  const btn0 = await p.$('#modePill [data-pact=stop]'); await p.waitForTimeout(300);
  check(await btn0.evaluate(b => b.isConnected), 'the Stop button stays while the frames go by');
  await btn0.click();
  await p.waitForFunction(() => !window.__ann.trk, null, { timeout: 20000 }).catch(() => {});
  check(await p.evaluate(() => !window.__ann.trk && (!window.__ann.preview || window.__ann.preview.reason === 'stopped')), 'Stop ends the preview run');
  await p.evaluate(() => { window.__ann.preview = null; });
  // N, then Cancel in the bar (no Esc on a phone)
  await p.locator('#annStage').hover(); await p.keyboard.press('n'); await p.waitForTimeout(200);
  await p.click('#modePill [data-pact=cancelNew]'); await p.waitForTimeout(200);
  check(await p.evaluate(() => window.__ann.mode !== 'new'), 'Cancel in the bar leaves New face');
  await p.keyboard.press('w');
  await p.waitForFunction(() => window.__ann.trk?.preview, null, { timeout: 10000 });
  check(/^Cube tracker: /.test((await p.textContent('#modePill')).trim()), 'W starts the preview run (the bar says so)');
  await p.waitForFunction(() => window.__ann.preview && !window.__ann.trk, null, { timeout: 300000 });
  const pv = await p.evaluate(() => ({ n: window.__ann.preview.followed, st: window.__ann.preview.labels.stretches, show: window.__ann.preview.show, mine: window.__ann.preview.mine }));
  check(pv.n > 300 && pv.show && pv.mine, `the preview covers most of the clip (${pv.n} frames, ${pv.st.length} stretches), shown with your labels`);
  check(await p.evaluate(() => JSON.stringify(window.__ann.labels)) === before, 'the preview does not change the labels');
  await p.fill('#tFrame', '340'); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(400);
  check(Math.abs(await stageH() - h0) < 1 && await oneLine('#infoBar'), 'with the preview shown, the video keeps its size and the bar keeps its height');
  const bar = (await p.textContent('#ibMain')).replace(/\s+/g, ' ');
  check(await p.isVisible('#infoBar') && /Tracker/.test(bar) && await p.isHidden('#modePill'), `the preview's status is in the bar under the video, not over it ("${bar.slice(0, 60)}")`);
  await p.click('#infoBar [data-ib=err][data-dir="1"]'); await p.waitForTimeout(400);
  const fe = await p.evaluate(() => window.__ann.cur), bar2 = (await p.textContent('#ibMain')).replace(/\s+/g, ' ');
  check(fe === 350 ? /vs yours: [URFDLB] /.test(bar2) : fe === 340, `Next large error goes to a labeled frame the preview misses, if any (frame ${fe}: "${bar2.slice(0, 80)}")`);
  await p.fill('#tFrame', '350'); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(400);
  check(/vs yours: [URFDLB] (\d\.\d\d|not shown)/.test((await p.textContent('#ibMain')).replace(/\s+/g, ' ')) || k0 === 0, 'on a frame with a hand-labeled face the bar gives the error against it');
  await p.screenshot({ path: SP + '/pv1_preview.png' });
  // labeling goes on with the preview shown: a corner drag still makes a keyframe (here: K on the frame)
  await p.click('#infoBar label.switch'); await p.waitForTimeout(200);
  check(await p.evaluate(() => !window.__ann.preview.mine), 'My labels in the bar hides your labels under the preview');
  await p.click('#infoBar label.switch'); await p.waitForTimeout(200);
  check(/Followed on/.test(await p.textContent('#previewSec')) && !(await p.$('#previewSec .btn.primary')), 'the Prediction tab summarizes the tracker; no primary button once it has run');
  // against your labels (what the cube tracking test gave): the summary, then each face and a report to download
  const sum = k0 ? (await p.textContent('#pvSummary')).replace(/\s+/g, ' ') : '';
  check(!k0 || /Against your \d+ labeled face/.test(sum) && /readable/.test(sum), `the Prediction tab gives the preview's error against your labels ("${sum.slice(0, 90)}")`);
  if (k0) {
    await p.click('#previewSec [data-act=previewReport]'); await p.waitForSelector('#dlg[open] #ctDl');
    const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#ctDl')]);
    const rep = JSON.parse(require('fs').readFileSync(await dl.path(), 'utf8'));
    check(rep.format === 'cubecam-cube-tracking-test' && rep.rows.length === rep.summary.truth_faces && rep.rows.length >= 1 && !rep._pred && rep.rows.every(r => r.truth.length === 4), `Details lists each face and downloads the report (${rep.rows.length} faces, no images)`);
    await p.click('#dlg [value=ok]'); await p.waitForTimeout(200);
  }
  // More tools (detect, fit, track, 3D pose, colors) is folded by default; the preview is what the tab is about
  check(await p.evaluate(() => !document.querySelector('#moreTools')?.open) && !(await p.isVisible('[data-act=calibrate]')) && /Cube lost/.test(await p.textContent('#ibMain')) && /Big error/.test(await p.textContent('#ibMain')), 'More tools is folded; the bar names its steps (Cube lost, Big error)');
  // U / Use here: the preview's faces on this frame become keyframes, not reviewed, to correct; Ctrl+Z takes them back
  await p.fill('#tFrame', '200'); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(400);
  const nu = await p.evaluate(() => window.__ann.labels.tracks.filter(t => t.keyframes.some(k => k.f === 200)).length);
  check(nu === 0 && await p.isVisible('#infoBar [data-ib=use]'), 'on a frame you have not labeled, the bar offers Use here');
  await p.locator('#annStage').hover(); await p.keyboard.press('u'); await p.waitForTimeout(300);
  const used = await p.evaluate(() => window.__ann.labels.tracks.flatMap(t => t.keyframes.filter(k => k.f === 200).map(k => ({ face: t.face, src: k.src, reviewed: k.reviewed }))));
  check(used.length >= 1 && used.every(k => k.src === 'track' && k.reviewed === false) && !(await p.isVisible('#infoBar [data-ib=use]')), `U copies the preview's faces here, not reviewed (${used.map(k => k.face).join(', ')})`);
  await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
  check(await p.evaluate(() => !window.__ann.labels.tracks.some(t => t.keyframes.some(k => k.f === 200))), 'Ctrl+Z takes them back');
  // J: the frame where a label helps most (no test frames here), then Skip suggests another
  await p.keyboard.press('j'); await p.waitForTimeout(400);
  const sg = await p.evaluate(() => ({ f: window.__ann.cur, s: window.__ann.suggested, moves: window.__ann.labels.moves.map(m => [m.f0, m.f1]) }));
  check(sg.s?.f === sg.f && !sg.moves.some(([a, z]) => sg.f >= a - 2 && sg.f <= z + 2) && sg.f !== 350, `J suggests a frame to label off the moves (${sg.f}: ${sg.s?.why})`);
  await p.click('#infoBar [data-ib=skipSg]'); await p.waitForTimeout(400);
  const sg2 = await p.evaluate(() => window.__ann.cur);
  check(sg2 !== sg.f, `Skip suggests another frame (${sg2})`);
  await p.keyboard.press('w'); await p.waitForTimeout(200);
  const hid = { show: await p.evaluate(() => window.__ann.preview.show), bar: (await p.textContent('#ibMain')).replace(/\s+/g, ' '), dh: await stageH() - h0 };
  check(!hid.show && !/^Tracker/.test(hid.bar.trim()) && Math.abs(hid.dh) < 1, `W hides the preview (the bar stays, the video keeps its size) ${JSON.stringify(hid)}`);
  await p.keyboard.press('w'); await p.waitForTimeout(200);
  check(await p.evaluate(() => window.__ann.preview.show), 'W shows it again');
  await p.click('.ann-side .tabs button[data-tab="predict"]'); await p.waitForTimeout(200);
  await p.click('#copySec [data-act=previewApply]'); await p.waitForSelector('#dlg[open]'); await p.click('#dlg [value=ok]'); await p.waitForTimeout(500);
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
  await p.click('.ann-side .tabs button[data-tab="predict"]'); await p.waitForTimeout(200);
  check(/older version of the tracker/.test(await p.textContent('#previewSec')), 'and the Prediction tab says so');
  await p.click('#previewSec [data-act=previewDiscard]'); await p.waitForTimeout(300);
  check(await p.evaluate(() => !window.__ann.preview && !localStorage.getItem('cubecam.preview.demo.' + window.__ann.meta.demo)) && await p.isVisible('#previewSec [data-act=preview]'), 'Discard drops the preview (also from the browser)');
  // two opposite faces labeled on one frame: flagged in the Faces tab, with a button to the frame
  await p.evaluate(() => { const k = f => ({ f, corners: [[0.4, 0.4], [0.5, 0.4], [0.5, 0.5], [0.4, 0.5]], src: 'human', occluded: [] });
    window.__ann.labels.tracks.push({ id: 'xa', face: 'R', rot: 0, keyframes: [k(100)] }, { id: 'xb', face: 'L', rot: 0, keyframes: [k(100)] }); });
  await p.click('.ann-side .tabs button[data-tab="cube"]'); await p.click('.ann-side .tabs button[data-tab="faces"]'); await p.waitForTimeout(200);
  check(/100: R \+ L/.test(await p.textContent('.warn-sec') || ''), 'opposite faces labeled on one frame are flagged');
  await p.click('.warn-sec [data-tf="100"]'); await p.waitForTimeout(300);
  check(await p.evaluate(() => window.__ann.cur) === 100, 'the flag goes to the frame');
  // the timeline: each face's row label gives its keyframes and, under the pointer, a bin that deletes the track
  const tb = await p.$eval('#timeline', e => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top }; });
  const rowY = await p.evaluate(() => { const r = window.__tlGeo().rows.find(x => x.face === 'L'); return (r.y0 + r.y1) / 2; });
  await p.mouse.move(tb.x + 60, tb.y + rowY); await p.waitForTimeout(150); await p.mouse.move(tb.x + 128 - 21, tb.y + rowY); await p.waitForTimeout(150);
  check(/Delete the Left face track/.test(await p.getAttribute('#timeline', 'title')), 'the bin by a row label offers to delete that track');
  await p.mouse.click(tb.x + 128 - 21, tb.y + rowY); await p.waitForTimeout(300);
  check(await p.evaluate(() => !window.__ann.labels.tracks.some(t => t.id === 'xb')), 'clicking it deletes the track (one keyframe: no question)');
  check(!errs.length, `no page errors ${JSON.stringify(errs)}`);
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED');
  await b.close(); process.exit(fails ? 1 : 0);
})();
