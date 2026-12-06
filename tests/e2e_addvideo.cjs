// Clips added with tools/add_video.py open in the app like recordings: Library tag, Source section in Details,
// frame-exact reading by the tracker's frame reader, and the Add video dialog writes the right command.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), os = require('os'), { execFileSync } = require('child_process');
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-addv-'));
  execFileSync('python3', [path.join(__dirname, 'addvideo_test.py'), tmp], { stdio: 'pipe' });
  const recs = fs.readdirSync(path.join(tmp, 'recordings'));
  const files = Object.fromEntries(recs.map(r => [r, Object.fromEntries(fs.readdirSync(path.join(tmp, 'recordings', r)).map(n => [n, fs.readFileSync(path.join(tmp, 'recordings', r, n)).toString('base64')]))]));
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  await p.evaluate(async files => {
    const root = await navigator.storage.getDirectory(), recs = await root.getDirectoryHandle('recordings', { create: true });
    for (const [r, fl] of Object.entries(files)) {
      const d = await recs.getDirectoryHandle(r, { create: true });
      for (const [n, b64] of Object.entries(fl)) { const w = await (await d.getFileHandle(n, { create: true })).createWritable(); await w.write(Uint8Array.from(atob(b64), c => c.charCodeAt(0))); await w.close(); }
    }
  }, files);
  await p.reload(); await p.waitForSelector('.rcard');
  const yt = recs.find(r => r.includes('fast-solve'));
  check(await p.locator(`.rcard[data-id="${yt}"] .tag.src`).textContent() === 'Youtube', 'Library card shows where the clip came from');
  await p.fill('#libSearch', 'some cuber'); await p.waitForTimeout(200);
  check(await p.locator('.rcard').count() === 1, 'Library search finds the clip by channel'); await p.fill('#libSearch', '');
  await p.click(`[data-open="${yt}"]`);
  await p.waitForFunction(() => window.__ann && document.querySelector('#annVideo').readyState >= 2);
  check(await p.evaluate(() => window.__ann.frames.length === 75 && !window.__ann.approx), 'frames.json is used (75 frames, exact times)');
  await p.click('.ann-side .tabs button[data-tab="details"]');
  const src = await p.locator('#tab-details .sec').filter({ hasText: 'Source' }).innerText();
  const href = await p.locator('#tab-details .sec a[href*="youtube"]').getAttribute('href');
  check(/Fast solve/.test(src) && /Some Cuber/.test(src) && /0:02 – 0:04\.5/.test(src) && /Creative Commons/.test(src) && href.endsWith('&t=2'), `Details shows the source (${src.replace(/\s+/g, ' ').slice(0, 120)}…), link starts at the clip`);
  // frame reader on the converted clip: every frame once, in order
  const fr = await p.evaluate(async () => {
    const { FrameSource } = await import('/js/framesrc.js'); const A = window.__ann, s = await FrameSource.open(A.file, A.frames); const out = [];
    for await (const x of s.frames(0, 1)) { out.push(x.i); x.bmp.close(); }
    const back = []; for await (const x of s.frames(74, -1)) { back.push(x.i); x.bmp.close(); }
    return { n: out.length, seq: out.every((v, i) => v === i), back: back.length === 75 && back.every((v, i) => v === 74 - i) };
  });
  check(fr.n === 75 && fr.seq && fr.back, 'frame reader reads every frame of the clip once, forwards and backwards');
  // the tracker runs on it
  await p.evaluate(() => { const A = window.__ann; A.labels.tracks.push({ id: 'x', face: 'F', rot: 0, keyframes: [{ f: 0, corners: [[0.47, 0.4], [0.75, 0.33], [0.71, 0.72], [0.48, 0.86]], occluded: [], src: 'human' }] }); A.sel = 'x'; });
  await p.fill('#tFrame', '20'); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(300); // T tracks to this frame
  await p.locator('#annStage').hover(); await p.keyboard.press('t');
  await p.waitForFunction(() => !window.__ann.trk && window.__ann.labels.tracks[0].keyframes.length > 1, null, { timeout: 30000 }).catch(() => {});
  check(await p.evaluate(() => window.__ann.labels.tracks[0].keyframes.length > 1), 'the tracker runs on an added clip');
  // Add video dialog
  await p.click('#annBack'); await p.waitForSelector('#v-library:not([hidden])');
  await p.evaluate(() => localStorage.removeItem('cubecam.addVideo')); await p.click('#libAddVideo'); await p.click('[data-mode="script"]');
  await p.fill('#avSrc', "https://youtu.be/xyz?si=1"); await p.fill('#avStart', '1:05'); await p.fill('#avEnd', '1:20'); await p.fill('#avName', "Tom's solve"); await p.fill('#avDs', '/home/me/CubeCam');
  const cmd = await p.locator('#avCmd').textContent();
  check(cmd === `python3 ./add_video.py 'https://youtu.be/xyz?si=1' --start '1:05' --end '1:20' --name 'Tom'\\''s solve' --dataset '/home/me/CubeCam'`, `dialog command: ${cmd}`);
  check(await p.locator('#dlg a[download]').getAttribute('href') === 'tools/add_video.py' && (await p.request.get('http://127.0.0.1:8765/tools/add_video.py')).ok(), 'the script can be downloaded from the dialog');
  await p.screenshot({ path: path.join(__dirname, 'fixtures', 'a1_add_video.png') });
  await p.click('#avDone'); await p.waitForTimeout(300);
  check(!(await p.evaluate(() => document.querySelector('#dlg').open)), 'Refresh closes the dialog');
  check(!errs.length, `no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
  await b.close(); fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED'); process.exit(fails ? 1 : 0);
})();
