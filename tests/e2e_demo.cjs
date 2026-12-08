// Load a demo video: the start screen and the try-mode Library offer it; the dialog names the dataset, its licence
// and the sizes. The built-in clip (demo/gtd1s/) opens with exact frame times, the scrambled start and its 13 true
// moves, and the tracker runs on it; with the true moves loaded, Detect fits the cube (js/cubefit.js) and B finds and tracks it by its colors. The whole capture from Hugging Face: Load downloads the video and data from Hugging Face (mocked here: a VP9 MP4 stands in for
// the real H.264 one, which Playwright's Chromium cannot play) with a progress bar, and the video opens in the
// annotator at the dataset's frame rate, with the scrambled start as the cube state, the dataset as its source and the
// cube's true moves ready to load. A failed download says so and can be retried.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), os = require('os'), { execFileSync } = require('child_process');
const SP = path.join(__dirname, 'fixtures');
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const URL0 = 'http://127.0.0.1:8765/';
const CAP = 'bef12b32179b4409bbb45a032f2fec7a', HF = `https://huggingface.co/datasets/cubed-core/cubed-data-v1/resolve/main/captures/${CAP}/`;
const FACE = { W: 'U', R: 'R', G: 'F', Y: 'D', O: 'L', B: 'B' };
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-demo-')), mp4 = path.join(tmp, 'v.mp4');
  // test.webm is 30 fps; re-timed to 120 fps so the demo's frame rate shows in the frame count
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', path.join(SP, 'test.webm'), '-c:v', 'copy', '-bsf:v', 'setts=ts=TS/4', '-r', '120', mp4]);
  const { state } = JSON.parse(fs.readFileSync(SP + '/state.json'));
  const scramble = { initial_state: { facelets: [...state].map(c => FACE[c]).join('') }, scramble: { notation: "R U R' U'" } };
  const truth = { tag: 'gtD1s', moves: [{ move: 'U', frame: 20 }, { move: 'R', frame: 60 }, { move: "U'", frame: 100 }, { move: "R'", frame: 140 }] };
  const video = fs.readFileSync(mp4);
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  let videoAsked = 0, failNext = true;
  await p.route(HF + '**', r => {
    const f = r.request().url().split('/').pop(), h = { 'access-control-allow-origin': '*' };
    if (f === 'scramble.json') return r.fulfill({ json: scramble, headers: h });
    if (f === 'clip_ble_ground_truth.json') return r.fulfill({ json: truth, headers: h });
    if (f === 'video.mp4') { videoAsked++; if (failNext) { failNext = false; return r.fulfill({ status: 503, body: 'busy', headers: h }); } return r.fulfill({ body: video, contentType: 'video/mp4', headers: h }); }
    return r.fulfill({ status: 404, headers: h });
  });

  // ---- start screen ----
  await p.goto(URL0); await p.waitForSelector('#gate:not([hidden])');
  check(await p.isVisible('#gDemo'), 'the start screen offers "Load a demo video"');
  await p.click('#gDemo'); await p.waitForSelector('dialog.demo-dlg[open]');
  check(new URL(p.url()).searchParams.has('try'), 'it enters try mode and opens the demo dialog');
  const txt = await p.textContent('dialog.demo-dlg');
  check(/cubed-data-v1/.test(txt) && /CC BY-SA 4\.0/.test(txt) && /Manas/.test(txt) && /41\.6 MB|39\.7 MB|42 MB/.test(txt), `the dialog names the dataset, licence, author and download size`);
  await p.screenshot({ path: SP + '/d1_demo_dialog.png' });
  // ---- the built-in clip ----
  check(/1 MB|979 KB|0\.98 MB|956 KB/.test(txt) && (await p.$$('dialog.demo-dlg [data-demo]')).length === 2, 'it offers the built-in clip (about 1 MB) and the whole capture');
  await p.click('dialog.demo-dlg [data-demo=clip]');
  await p.waitForFunction(() => window.__ann && document.querySelector('#annVideo').readyState >= 2, null, { timeout: 20000 });
  const c = await p.evaluate(() => ({ n: window.__ann.frames.length, approx: !!window.__ann.approx, st: window.__ann.labels.cube.state, ref: window.__ann.ref?.moves?.length, w: window.__ann.meta.video.width, lic: window.__ann.meta.source?.license }));
  check(c.n === 480 && !c.approx && c.w === 480 && c.ref === 13 && c.lic === 'CC BY-SA 4.0' && /^[WYROGB]{54}$/.test(c.st) && c.st !== 'WWWWWWWWWRRRRRRRRRGGGGGGGGGYYYYYYYYYOOOOOOOOOBBBBBBBBB',
    `the clip opens with its frame times (${c.n} frames), the scrambled start, its ${c.ref} true moves and the licence`);
  // detect on a frame and track a few frames: works because it is WebM with frame times
  await p.fill('#tFrame', '280'); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(500); // the stickerless cube defeats the color-grid detector on most frames; 280 works
  await p.click('#tDetect'); await p.waitForFunction(() => window.__ann.props?.f === 280, null, { timeout: 20000 }).catch(() => {});
  const nd = await p.evaluate(() => window.__ann.props?.list.length || 0);
  check(nd >= 1, `Detect finds a face on frame 280 of the clip (${nd})`);
  if (nd) {
    await p.click('#modePill [data-pact=all]'); await p.waitForTimeout(300);
    await p.fill('#tFrame', '300'); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(400);
    await p.click('#tTrack'); await p.waitForFunction(() => !window.__ann.trk, null, { timeout: 30000 }).catch(() => {});
    const toasts = await p.evaluate(() => [...document.querySelectorAll('#toasts > *')].map(t => t.textContent).join(' | '));
    const kf = await p.evaluate(() => Math.max(...window.__ann.labels.tracks.map(t => t.keyframes.length)));
    check(!/WebM/.test(toasts) && kf > 1, `the tracker runs on it (${kf} keyframes on a face; ${toasts})`);
  }
  // with the true moves loaded, every frame's cube state is known: Detect fits the whole cube to the frame, and
  // finds the Down face on frame 350, where the color grid alone sees nothing reliable
  await p.click('.ann-side .tabs button[data-tab="cube"]'); await p.waitForTimeout(200);
  await p.click('[data-act=loadRef]'); await p.waitForTimeout(300);
  await p.fill('#tFrame', '350'); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(500);
  await p.click('#tDetect');
  await p.waitForFunction(() => window.__ann.props?.f === 350, null, { timeout: 20000 }).catch(() => {});
  const cube = await p.evaluate(() => (window.__ann.props?.list || []).map(x => x.face + ':' + x.src + (x.confident ? '!' : '')));
  check(cube.some(x => /^D:cube!$/.test(x)), `with the true moves, Detect fits the cube and finds the Down face on frame 350 (${cube.join(' ') || 'none'})`);
  await p.keyboard.press('Escape');
  // B with no cube pose labeled: the cube is found by its colors and followed to the end of the clip
  await p.fill('#tFrame', '330'); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(400);
  const before = await p.evaluate(() => window.__ann.labels.tracks.reduce((n, t) => n + t.keyframes.length, 0));
  await p.keyboard.press('b'); await p.waitForFunction(() => window.__ann.trk, null, { timeout: 5000 }).catch(() => {});
  await p.waitForFunction(() => !window.__ann.trk, null, { timeout: 240000 });
  const bt = await p.evaluate(() => [...document.querySelectorAll('#toasts > *')].map(t => t.textContent).join(' | '));
  const kb = await p.evaluate(() => window.__ann.labels.tracks.flatMap(t => t.keyframes.filter(k => k.f > 330).map(k => t.face + k.f)));
  check(/Found and tracked the cube by its colors/.test(bt) && kb.some(x => /^D/.test(x)) && kb.length >= 4, `B finds the cube by its colors and adds keyframes (${kb.length} after frame 330, ${before} before; ${kb.slice(0, 8).join(' ')})`);
  await p.screenshot({ path: SP + '/d0_demo_clip.png' });
  await p.click('.navbtn[data-view=library]'); await p.waitForFunction(() => document.querySelectorAll('.rcard').length >= 1);
  await p.click('#libDemo'); await p.waitForSelector('dialog.demo-dlg[open]');
  // ---- a failed download ----
  await p.click('dialog.demo-dlg [data-demo=gtD1s]');
  await p.waitForFunction(() => /Could not load/.test(document.querySelector('dialog.demo-dlg [data-st]')?.textContent || ''), null, { timeout: 10000 });
  check(/503/.test(await p.textContent('dialog.demo-dlg [data-st]')) && await p.isEnabled('dialog.demo-dlg [data-demo=gtD1s]'), `a failed download says so and Load can be pressed again ("${await p.textContent('dialog.demo-dlg [data-st]')}")`);
  // ---- load ----
  await p.click('dialog.demo-dlg [data-demo=gtD1s]');
  await p.waitForFunction(() => window.__ann && document.querySelector('#annVideo').readyState >= 2, null, { timeout: 20000 });
  check(!(await p.$('dialog.demo-dlg')), 'after the download the dialog closes');
  const a = await p.evaluate(() => ({ name: window.__ann.meta.name, fps: window.__ann.meta.video.fps_nominal, n: window.__ann.frames.length, st: window.__ann.labels.cube.state, src: window.__ann.meta.source, ref: window.__ann.ref }));
  check(a.name === 'Demo: cubed-data-v1 gtD1s' && a.fps === 120 && Math.abs(a.n - 180) <= 4, `the demo opens at the dataset's 120 fps (1.5 s, so 180 frames, not 45): ${a.name}, ${a.n} frames`);
  check(a.st === state, 'the cube state is the dataset’s scrambled start (face letters turned into colors)');
  check(a.src?.kind === 'dataset' && a.src.license === 'CC BY-SA 4.0' && /Manas/.test(a.src.attribution) && a.src.capture_id === CAP, 'the source is the dataset, with licence and attribution');
  check(a.ref?.moves?.length === 4 && a.ref.moves[1].frame === 60 && a.ref.start_state === state, 'the true moves come along (reference/moves.json)');
  check(videoAsked === 2, `the video was asked for twice (failed, then loaded): ${videoAsked}`);
  await p.click('.ann-side .tabs button[data-tab="details"]'); await p.waitForTimeout(200);
  check(/Hugging Face|cubed-data-v1/.test(await p.textContent('#tab-details')) && /CC BY-SA/.test(await p.textContent('#tab-details')), 'Details shows the source and licence');
  // ---- true moves ----
  await p.click('.ann-side .tabs button[data-tab="cube"]'); await p.waitForTimeout(200);
  await p.click('[data-act=loadRef]'); await p.waitForTimeout(300);
  const mv = await p.evaluate(() => window.__ann.labels.moves.map(m => m.move + '@' + m.f0).join(' '));
  check(/^U@\d+ R@\d+ U'@\d+ R'@\d+$/.test(mv), `Load the true moves puts them on the timeline (${mv})`);
  await p.screenshot({ path: SP + '/d2_demo_open.png' });
  // ---- the Library offers it too ----
  await p.click('.navbtn[data-view=library]'); await p.waitForFunction(() => document.querySelectorAll('.rcard').length >= 2, null, { timeout: 5000 }).catch(() => {});
  check(await p.isVisible('#libDemo') && (await p.$$('.rcard')).length === 2, 'the try-mode Library has "Load a demo…" and lists both demos');
  if (!(await p.$eval('#libMore', d => d.open))) await p.click('#libMore > summary'); await p.click('#libDemo'); await p.waitForSelector('dialog.demo-dlg[open]');
  await p.click('dialog.demo-dlg [data-close]');
  check(!(await p.$('dialog.demo-dlg')), 'Close closes the dialog');
  // ---- ?try&demo opens it straight away ----
  await p.goto(URL0 + '?try&demo'); await p.waitForSelector('dialog.demo-dlg[open]');
  check(!new URL(p.url()).searchParams.has('demo'), 'a link with ?try&demo opens the demo dialog');
  // ---- in a dataset folder (here the browser's private folder): the clip is added as a recording, saved there ----
  await p.goto(URL0 + '?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  if (!(await p.$eval('#libMore', d => d.open))) await p.click('#libMore > summary'); check(await p.isVisible('#libDemo'), 'a dataset folder\'s Library offers "Load a demo…" too');
  await p.click('#libDemo'); await p.waitForSelector('dialog.demo-dlg[open]');
  check((await p.$$('dialog.demo-dlg [data-demo]')).length === 1 && /added to your dataset folder/.test(await p.textContent('dialog.demo-dlg')), 'there it offers the built-in clip, added to the folder');
  await p.click('dialog.demo-dlg [data-demo=clip]');
  await p.waitForFunction(() => window.__ann && document.querySelector('#annVideo').readyState >= 2, null, { timeout: 20000 });
  const fo = await p.evaluate(() => ({ n: window.__ann.frames.length, ref: window.__ann.ref?.moves?.length, demo: window.__ann.meta.demo }));
  check(fo.n === 480 && fo.ref === 13 && fo.demo === 'clip', `the clip opens from the folder with its frame times and true moves (${fo.n} frames)`);
  await p.click('.ann-side .tabs button[data-tab="details"]'); await p.waitForTimeout(200);
  const [dlf] = await Promise.all([p.waitForEvent('download'), p.click('#tab-details [data-act=dlLabels]')]);
  const lab = JSON.parse(fs.readFileSync(await dlf.path(), 'utf8'));
  check(/recordings\/\S+/.test(await p.textContent("#filesSec")) && /labels\.json/.test(await p.textContent("#filesSec")) && lab.format && lab.cube?.state?.length === 54, `in a folder, Details says where the labels are saved and Download labels gives them (${dlf.suggestedFilename()})`);
  await p.goto(URL0 + '?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  await p.waitForFunction(() => document.querySelectorAll('.rcard').length >= 1, null, { timeout: 5000 }).catch(() => {});
  const nrec = (await p.$$('.rcard')).length;
  if (!(await p.$eval('#libMore', d => d.open))) await p.click('#libMore > summary'); await p.click('#libDemo'); await p.waitForSelector('dialog.demo-dlg[open]'); await p.click('dialog.demo-dlg [data-demo=clip]');
  await p.waitForFunction(() => window.__ann && document.querySelector('#annVideo').readyState >= 2, null, { timeout: 20000 });
  await p.goto(URL0 + '?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])'); await p.waitForTimeout(800);
  const nrec2 = (await p.$$('.rcard')).length;
  check(nrec === 1 && nrec2 === 1, `it stays in the Library after a reload, and loading it again opens it instead of adding another (${nrec} then ${nrec2})`);
  check(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
  await b.close(); fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED'); process.exit(fails ? 1 : 0);
})();
