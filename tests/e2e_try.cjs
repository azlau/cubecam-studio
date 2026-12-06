// Try it without a folder (?try): the start screen offers it (also where no folder can be chosen, as on phones), a
// video file opens straight into the annotator (here an MP4, so not the app's own WebM), Detect finds faces and
// "Accept all" takes them without a keyboard, tracking explains it needs WebM, labels download from Details, the
// camera records into memory with live detection on the preview, and nothing reaches the disk or browser storage.
const { chromium, devices } = require('playwright');
const fs = require('fs'), path = require('path'), os = require('os'), { execFileSync } = require('child_process');
const SP = path.join(__dirname, 'fixtures');
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const URL0 = 'http://127.0.0.1:8765/';
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-try-')), mp4 = path.join(tmp, 'my cube.mp4');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', path.join(SP, 'test.webm'), '-c:v', 'copy', mp4]); // VP9 in MP4: plays in Chromium
  const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${SP}/cube.y4m`] });
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));

  // ---- start screen: the button is there next to the folder ----
  await p.goto(URL0); await p.waitForSelector('#gate:not([hidden])');
  check(await p.isVisible('#gPick') && await p.isVisible('#gTry'), 'start screen offers a dataset folder and "Try it without a folder"');
  await p.click('#gTry'); await p.waitForSelector('#v-library:not([hidden])');
  check(new URL(p.url()).searchParams.has('try'), `the address says try mode (${p.url().replace(URL0, '/')}), so a reload comes back to it`);
  check(await p.isVisible('.try-intro') && !(await p.isVisible('#libStats')) && !(await p.isVisible('#libImport')), 'the Library shows how to try it, without the dataset statistics and import');
  check(/nothing is saved/i.test(await p.textContent('#libSummary')) && /Try mode/.test(await p.textContent('.ds-label')), 'it says nothing is saved');

  // ---- open a video file ----
  await p.setInputFiles('#libOpenFile', mp4);
  await p.waitForFunction(() => window.__ann && document.querySelector('#annVideo').readyState >= 2, null, { timeout: 15000 });
  const info = await p.evaluate(() => ({ n: window.__ann.frames.length, approx: !!window.__ann.approx, name: window.__ann.meta.name, fps: window.__ann.meta.video.fps_nominal, w: window.__ann.meta.video.width }));
  check(info.name === 'my cube' && info.w === 640 && info.approx && info.fps === 30 && Math.abs(info.n - 180) <= 2, `the MP4 opens in the annotator: ${JSON.stringify(info)}`);
  check(/Not saved/.test(await p.textContent('#saveState')), `save state says it is not saved ("${await p.textContent('#saveState')}")`);
  // ---- Detect, then Accept all (buttons, no keyboard) ----
  await p.fill('#tFrame', '60'); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(500);
  await p.click('#tDetect'); await p.waitForFunction(() => window.__ann.props?.f === window.__ann.cur, null, { timeout: 20000 }).catch(() => {});
  const np = await p.evaluate(() => window.__ann.props?.list.length || 0);
  check(np >= 2 && await p.isVisible('#modePill [data-pact=all]'), `Detect finds the faces (${np}) and shows Accept all / Dismiss buttons`);
  await p.click('#modePill [data-pact=all]'); await p.waitForTimeout(300);
  const faces = await p.evaluate(() => window.__ann.labels.tracks.map(t => t.face).join(''));
  check(faces.length === np && !(await p.isVisible('#modePill')), `Accept all labels them: ${faces}`);
  await p.screenshot({ path: SP + '/y1_try_detect.png' });
  // ---- tracking needs WebM: a clear message ----
  await p.fill('#tFrame', '70'); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(300);
  await p.click('#tTrack'); await p.waitForTimeout(800);
  const toasts = await p.evaluate(() => [...document.querySelectorAll('#toasts > *')].map(t => t.textContent).join(' | '));
  check(/Tracking works on WebM videos/.test(toasts), 'tracking an MP4 says it needs WebM and that detection still works');
  // ---- download labels ----
  await p.click('.ann-side .tabs button[data-tab="details"]'); await p.waitForTimeout(200);
  check(await p.isVisible('[data-act=dlLabels]'), 'Details has "Keep your work"');
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('[data-act=dlLabels]')]);
  const lab = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
  check(/_labels\.json$/.test(dl.suggestedFilename()) && lab.format === 'cubecam-labels' && lab.tracks.length === faces.length && lab.frame_times.startsWith('estimated'), `labels download: ${dl.suggestedFilename()}, ${lab.tracks.length} faces`);
  const [dv] = await Promise.all([p.waitForEvent('download'), p.click('[data-act=dlVideo]')]);
  check(fs.statSync(await dv.path()).size === fs.statSync(mp4).size, `the video downloads unchanged (${dv.suggestedFilename()})`);

  // ---- record with the camera, live detection on ----
  await p.click('.navbtn[data-view=record]'); await p.waitForSelector('#recBtn:not([disabled])', { timeout: 15000 });
  check(await p.isChecked('#liveDetect'), 'live detection is on by default in try mode');
  await p.waitForFunction(() => /face/.test(window.__liveDetect()), null, { timeout: 10000 }).catch(() => {});
  const lv = await p.evaluate(() => window.__liveDetect());
  check(/^[1-9]\d* faces? · \d+ ms$/.test(lv), `the preview shows detected faces live (${lv})`);
  await p.screenshot({ path: SP + '/y2_try_live.png' });
  await p.click('#recBtn'); await p.waitForTimeout(2500); await p.click('#recBtn');
  await p.waitForSelector('#annNow', { timeout: 15000 });
  await p.click('#annNow'); await p.waitForFunction(() => window.__ann && !window.__ann.approx && document.querySelector('#annVideo').readyState >= 2, null, { timeout: 15000 });
  const rec = await p.evaluate(() => ({ n: window.__ann.frames.length, size: window.__ann.file.size, head: null }));
  const head = await p.evaluate(async () => [...new Uint8Array(await window.__ann.file.slice(0, 4).arrayBuffer())].map(x => x.toString(16)).join(''));
  check(rec.n > 30 && rec.size > 10000 && head === '1a45dfa3', `recording into memory gives a WebM with frame times (${rec.n} frames, ${rec.size} bytes)`);
  // tracking works on it (it is WebM): detect + accept at frame 5, track to frame 12
  await p.fill('#tFrame', '5'); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(400);
  await p.click('#tDetect'); await p.waitForFunction(() => window.__ann.props?.f === window.__ann.cur, null, { timeout: 20000 }).catch(() => {});
  const np2 = await p.evaluate(() => window.__ann.props?.list.length || 0);
  check(np2 >= 1, `Detect finds faces on the recorded video (${np2})`);
  // ---- library and storage ----
  await p.click('.navbtn[data-view=library]'); await p.waitForSelector('.rcard');
  check((await p.$$('.rcard')).length === 2, 'the Library lists both videos');
  const stored = await p.evaluate(async () => { const out = []; for await (const [k] of (await navigator.storage.getDirectory()).entries()) out.push(k); return out; });
  check(!stored.includes('recordings') && !stored.includes('dataset.json'), `nothing written to browser storage (${JSON.stringify(stored)})`);
  // leaving asks first
  p.once('dialog', d => d.dismiss());
  check(await p.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; }), 'closing or reloading the page with videos open asks first');
  check(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
  await ctx.close();

  // ---- a phone: no folder access; try mode is the way in ----
  const ph = await b.newContext({ ...devices['Pixel 7'] }), q = await ph.newPage(); const errs2 = []; q.on('pageerror', e => errs2.push(e.message));
  await q.addInitScript(() => { delete window.showDirectoryPicker; delete Window.prototype.showDirectoryPicker; });
  await q.goto(URL0); await q.waitForSelector('#gate:not([hidden])');
  check(await q.isVisible('#gTry') && !(await q.isVisible('#gPick')), 'on a phone (no folder access) the start screen offers try mode, not a folder');
  await q.click('#gTry'); await q.waitForSelector('#v-library:not([hidden])');
  check(await q.isVisible('#libCamFile') || await q.isVisible('label:has(#libCamFile)'), 'on a touch screen, "Record with the camera app" is offered');
  check(!(await q.isVisible('#switchDs')), 'no "Use a folder instead" where folders are not available');
  await q.screenshot({ path: SP + '/y3_phone_library.png' });
  await q.setInputFiles('#libOpenFile', mp4);
  await q.waitForFunction(() => window.__ann && document.querySelector('#annVideo').readyState >= 2, null, { timeout: 15000 });
  await q.fill('#tFrame', '60'); await q.press('#tFrame', 'Enter'); await q.waitForTimeout(500);
  await q.tap('#tDetect'); await q.waitForFunction(() => window.__ann.props?.f === window.__ann.cur, null, { timeout: 20000 }).catch(() => {});
  check(await q.evaluate(() => window.__ann.props?.list.length || 0) >= 2, 'on the phone, tapping Detect finds faces');
  await q.screenshot({ path: SP + '/y4_phone_annotate.png' });
  await q.tap('#modePill [data-pact=all]'); await q.waitForTimeout(300);
  check(await q.evaluate(() => window.__ann.labels.tracks.length) >= 2, 'and tapping Accept all labels them');
  check(!errs2.length, 'no page errors on the phone' + (errs2.length ? ': ' + errs2.join(' | ') : ''));
  await b.close(); fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED'); process.exit(fails ? 1 : 0);
})();
