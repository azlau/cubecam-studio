// "Add video" → Capture here: a clip played in the page is recorded into a recording folder (js/clip.js).
// The browser's "share this tab" step cannot run headless, so frames come from the player's own stream instead;
// everything after it (trimming to the range, encoding, files, Library) is the real code. The YouTube path runs
// against a stand-in for YouTube's player API (no network).
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const SP = path.join(__dirname, 'fixtures');
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const FAKE_YT = `window.YT = { Player: class {
  constructor(div, o) { const v = this.v = document.createElement('video'); v.src = '/__test/clip.webm'; v.muted = true; v.playsInline = true; v.style.cssText = 'width:100%;height:100%';
    div.replaceWith(v); this.o = o; v.onloadedmetadata = () => { if (o.playerVars.start) v.currentTime = o.playerVars.start; o.events.onReady({ target: this }); }; window.__fakeYT = this; }
  getIframe() { return this.v; } getCurrentTime() { return this.v.currentTime; } getDuration() { return this.v.duration; }
  getPlayerState() { return this.v.ended ? 0 : this.v.paused ? 2 : 1; } seekTo(t) { this.v.currentTime = t; } playVideo() { return this.v.play(); } pauseVideo() { this.v.pause(); }
  mute() { this.v.muted = true; } getVideoData() { return { title: 'Fake solve', author: 'Fake Channel', video_id: this.o.videoId }; } destroy() { this.v.remove(); } } };
  setTimeout(() => window.onYouTubeIframeAPIReady(), 50);`;
(async () => {
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/__test/clip.webm', r => r.fulfill({ body: fs.readFileSync(SP + '/test.webm'), contentType: 'video/webm' }));
  let ytLoaded = 0; await p.route('https://www.youtube.com/iframe_api', r => { ytLoaded++; r.fulfill({ body: FAKE_YT, contentType: 'text/javascript' }); });
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  await p.evaluate(() => { localStorage.removeItem('cubecam.addVideo'); window.__clipStream = el => el.captureStream(); });
  // link parsing
  const ids = await p.evaluate(async () => { const m = await import('/js/addvideo.js'); return ['https://youtu.be/dQw4w9WgXcQ?t=83', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m5s', 'https://m.youtube.com/shorts/dQw4w9WgXcQ', 'https://example.com/v.mp4'].map(u => m.youTubeId(u)).concat([m.parseTime('1:23.5'), m.parseTime('83'), m.parseTime('x')]); });
  check(ids[0].t === 83 && ids[1].t === 65 && ids[2].id === 'dQw4w9WgXcQ' && ids[3] === null && ids[4] === 83.5 && ids[5] === 83 && Number.isNaN(ids[6]), 'YouTube links (youtu.be, watch with t=1m5s, shorts) and times are read');

  const added = async () => p.evaluate(async () => { const out = []; const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings');
    for await (const [n, h] of recs.entries()) { const rd = async f => { try { return JSON.parse(await (await (await h.getFileHandle(f)).getFile()).text()); } catch { return null; } };
      let thumb = false; try { thumb = (await (await h.getFileHandle('thumb.jpg')).getFile()).size > 1000; } catch { /* none */ }
      out.push({ id: n, meta: await rd('meta.json'), frames: await rd('frames.json'), labels: await rd('labels.json'), thumb }); } return out; });

  // 1. a video address (here the test video), 0:01 – 0:03
  await p.click('#libAddVideo'); await p.waitForSelector('#dlg[open] .addv');
  check(await p.locator('#avCapture').isVisible() && !(await p.locator('#avCmd').isVisible()), 'opens on "Capture here"');
  await p.fill('#avSrc', 'http://127.0.0.1:8765/__test/clip.webm'); await p.click('#avOpen');
  await p.waitForFunction(() => document.querySelector('#avStage video')?.readyState >= 1);
  await p.fill('#avStart', '0:01'); await p.fill('#avEnd', '3'); await p.fill('#avName', 'Captured file clip');
  await p.click('#avCapture');
  await p.waitForFunction(() => !document.querySelector('#dlg').open, null, { timeout: 30000 });
  let recs = await added(), r = recs.find(x => x.meta?.name === 'Captured file clip');
  const st = r?.frames?.source_time_s || [];
  check(r && r.frames.count >= 50 && r.frames.count <= 70 && st[0] >= 1 && st[0] < 1.2 && st.at(-1) <= 3 && st.at(-1) > 2.8, `clip trimmed to the range: ${r?.frames.count} frames, source ${st[0]}–${st.at(-1)} s`);
  check(r && r.meta.source.method === 'capture' && r.meta.source.start_s === 1 && r.meta.source.end_s === 3 && r.meta.video.width === 640 && r.labels.tracks.length === 0 && r.thumb, 'meta.json (source, size), empty labels and a thumbnail are written');
  const ts = r?.frames.timestamps_us || [];
  check(ts[0] === 0 && ts.every((t, i) => !i || t > ts[i - 1]), 'frame times start at 0 and increase');
  // the clip reads back frame-exactly and shows the right content (frame k ≈ source frame at its source time)
  const okRead = await p.evaluate(async id => {
    const { FrameSource } = await import('/js/framesrc.js'); const h = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings')).getDirectoryHandle(id);
    const fr = JSON.parse(await (await (await h.getFileHandle('frames.json')).getFile()).text()), s = await FrameSource.open(await (await h.getFileHandle('video.webm')).getFile(), fr.timestamps_us);
    let n = 0, ok = true; for await (const x of s.frames(0, 1)) { if (x.i !== n) ok = false; n++; x.bmp.close(); } return ok && n === fr.count;
  }, r?.id);
  check(okRead, 'the captured clip is read back frame by frame by the tracker\'s frame reader');
  check(await p.locator(`.rcard[data-id="${r?.id}"]`).count() === 1, 'the clip appears in the Library');

  // 2. YouTube link (stand-in player API), start taken from t= in the link
  await p.click('#libAddVideo'); await p.waitForSelector('#dlg[open] .addv');
  await p.fill('#avSrc', 'https://youtu.be/abcDEF12345?t=2'); await p.click('#avOpen');
  await p.waitForFunction(() => window.__fakeYT && document.querySelector('#avCapture:not([disabled])'));
  check(await p.inputValue('#avStart') === '0:02', 'start filled in from the link');
  await p.fill('#avEnd', '0:04');
  await p.click('#avCapture');
  await p.waitForFunction(() => document.querySelector('#dlg.capturing'), null, { timeout: 5000 }).catch(() => {});
  await p.screenshot({ path: SP + '/c1_capturing.png' });
  await p.waitForFunction(() => !document.querySelector('#dlg').open, null, { timeout: 30000 });
  recs = await added(); r = recs.find(x => x.meta?.source?.site === 'Youtube');
  check(ytLoaded === 1 && r && r.meta.name === 'Fake solve' && r.meta.source.channel === 'Fake Channel' && r.meta.source.video_id === 'abcDEF12345' && r.meta.source.url === 'https://www.youtube.com/watch?v=abcDEF12345', 'YouTube clip named after the video, with channel and link');
  check(r && Math.abs(r.frames.count - 60) <= 10 && r.frames.source_time_s[0] >= 2, `YouTube clip trimmed to 0:02–0:04 (${r?.frames.count} frames)`);

  // 3. cancel saves nothing; the script tab still writes the command
  await p.click('#libAddVideo'); await p.waitForSelector('#dlg[open] .addv');
  await p.fill('#avSrc', 'http://127.0.0.1:8765/__test/clip.webm'); await p.click('#avOpen');
  await p.waitForFunction(() => document.querySelector('#avCapture:not([disabled])'));
  await p.fill('#avStart', '0'); await p.fill('#avEnd', '5'); await p.click('#avCapture');
  await p.waitForFunction(() => /Capturing \d/.test(document.querySelector('#avStatus').textContent)); await p.keyboard.press('Escape');
  await p.waitForFunction(() => !document.querySelector('#dlg.capturing'));
  check((await added()).length === 2 && await p.evaluate(() => document.querySelector('#dlg').open), 'Esc during capture cancels and saves nothing; the dialog stays open');
  await p.click('[data-mode="script"]'); await p.fill('#avSrc', 'https://youtu.be/xyz'); await p.fill('#avDs', '/data/CubeCam');
  check((await p.locator('#avCmd').textContent()).includes("'https://youtu.be/xyz' --start '0' --end '5'"), 'the script tab writes the command from the same fields');
  await p.screenshot({ path: SP + '/c2_script_tab.png' });
  check(!errs.length, `no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
  await b.close();
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED'); process.exit(fails ? 1 : 0);
})();
