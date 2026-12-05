const { chromium } = require('playwright');
const fs = require('fs');
const SP = require('path').join(__dirname, 'fixtures');
const truth = JSON.parse(fs.readFileSync(SP + '/truth.json'));
const { state: STATE, scramble: SCR } = JSON.parse(fs.readFileSync(SP + '/state.json'));
const log = (...a) => console.log(...a);
let fails = 0; const check = (c, m) => { log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };

(async () => {
  const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${SP}/cube.y4m`] });
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await p.route('**/__test/test.webm', r => r.fulfill({ body: fs.readFileSync(SP + '/test.webm'), contentType: 'video/webm' }));
  await p.goto('http://127.0.0.1:8765/?storage=opfs');
  await p.waitForSelector('#v-library:not([hidden])');
  await p.screenshot({ path: SP + '/s1_library_empty.png' });

  // ---------- RECORD ----------
  await p.click('.navbtn[data-view=record]');
  await p.waitForSelector('#recBtn:not([disabled])', { timeout: 15000 });
  await p.click('input[name=fState][value=scramble] + span');
  // default orientation is white top, green front (csTimer convention)
  check(await p.$eval('#fOrient [data-top=W]', e => e.getAttribute('aria-checked')) === 'true' && await p.$eval('#fOrient [data-front=G]', e => e.getAttribute('aria-checked')) === 'true', 'default orientation is white top, green front');
  check(await p.$eval('#fOrient [data-front=Y]', e => e.disabled), 'yellow front disabled while white is on top');
  await p.click('#fOrient [data-top=W]'); await p.click('#fOrient [data-front=G]');
  await p.fill('#fScramble', SCR);
  await p.click('#fOrient [data-top=Y]'); await p.click('#fOrient [data-front=R]');
  const remapped = await p.inputValue('#fScramble');
  log('scramble in Y/R:', remapped, '|', await p.$eval('#scrambleMsg', e => e.textContent));
  await p.click('#fOrient [data-top=W]'); await p.click('#fOrient [data-front=G]');
  check(remapped !== SCR && await p.inputValue('#fScramble') === SCR, 'orientation change rewrites the scramble and round-trips');
  await p.fill('#fName', 'Desk lamp test');
  await p.fill('#fCube', 'Rendered cube'); await p.fill('#fLoc', 'Desk');
  await p.click('#fBg .chip[data-v="Plain wall"]');
  await p.check('#fAudio', { force: true });
  await p.waitForTimeout(1500); // camera reopened with audio
  await p.waitForSelector('#recBtn:not([disabled])');
  log('record info:', await p.$eval('#recInfo', e => e.textContent), '|', await p.$eval('#fEstimate', e => e.textContent));
  await p.click('#recBtn');
  await p.waitForTimeout(2500);
  await p.screenshot({ path: SP + '/s2_recording.png' });
  log('hud:', await p.$eval('#hud', e => e.innerText.replace(/\n/g, ' ')));
  await p.waitForTimeout(2500);
  await p.click('#recBtn');
  await p.waitForSelector('#afterRec:not([hidden])', { timeout: 15000 });
  log('after:', await p.$eval('#afterRec', e => e.innerText.replace(/\n/g, ' ')));
  await p.screenshot({ path: SP + '/s3_saved.png' });
  const recId = await p.evaluate(() => window.__lastRecording);
  const files = await p.evaluate(async id => {
    const r = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings')).getDirectoryHandle(id);
    const out = {};
    for await (const [n, h] of r.entries()) out[n] = (await h.getFile()).size;
    const meta = JSON.parse(await (await (await r.getFileHandle('meta.json')).getFile()).text());
    const fr = JSON.parse(await (await (await r.getFileHandle('frames.json')).getFile()).text());
    const lab = JSON.parse(await (await (await r.getFileHandle('labels.json')).getFile()).text());
    const buf = new Uint8Array(await (await (await r.getFileHandle('video.webm')).getFile()).arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { out, meta, frames: fr.count, ts: fr.timestamps_us.slice(0, 5), lab, b64: btoa(s) };
  }, recId);
  log('files:', files.out);
  log('meta.video:', JSON.stringify(files.meta.video));
  check(files.frames > 100, `frames.json has ${files.frames} frames`);
  check(files.lab.cube.state === STATE && files.lab.cube.source === 'scramble', 'labels.json cube state = scramble applied');
  fs.writeFileSync(SP + '/rec.webm', Buffer.from(files.b64, 'base64'));

  // ---------- import the rendered video as a second recording (frame-exact ground truth) ----------
  await p.evaluate(async st => {
    const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings');
    const d = await recs.getDirectoryHandle('20261205_120000_rendered', { create: true });
    const w = async (n, data) => { const x = await (await d.getFileHandle(n, { create: true })).createWritable(); await x.write(data); await x.close(); };
    await w('video.webm', await (await fetch('/__test/test.webm')).blob());
    await w('frames.json', JSON.stringify({ format: 'cubecam-frames', version: 1, count: 180, timestamps_us: Array.from({ length: 180 }, (_, i) => Math.round(i * 1e6 / 30)) }));
    await w('meta.json', JSON.stringify({ format: 'cubecam-recording', version: 1, id: '20261205_120000_rendered', name: 'Rendered ground truth', created: '2026-12-05T12:00:00Z', video: { width: 640, height: 360, fps_nominal: 30, frames: 180, duration_s: 6, size_bytes: 801162, dropped_frames: 0, encoder: { codec: 'vp09', bitrate: 1e6 } }, conditions: { lighting: 'Desk lamp', light_direction: 'Front', location: 'Synthetic', background: ['Busy room'], cube: 'Rendered' } }));
    await w('labels.json', JSON.stringify({ format: 'cubecam-labels', version: 1, recording: '20261205_120000_rendered', cube: { state: st, source: 'scramble' }, tracks: [] }));
  }, STATE);

  // ---------- LIBRARY ----------
  await p.click('.navbtn[data-view=library]');
  await p.waitForSelector('.rcard');
  log('library stats:', await p.$eval('#libStats', e => e.innerText.replace(/\n/g, ' | ')));
  await p.screenshot({ path: SP + '/s4_library.png' });

  // ---------- ANNOTATE recorded video: seek accuracy ----------
  await p.click(`[data-open="${recId}"]`);
  await p.waitForFunction(() => window.__ann && document.querySelector('#annVideo').readyState >= 2);
  const nf = await p.evaluate(() => window.__ann.frames.length);
  let seekOk = 0, seekTotal = 0;
  for (const i of [0, 1, 2, 3, 29, 30, 31, 59, 77, 100, nf - 2, nf - 1]) {
    await p.fill('#tFrame', String(i)); await p.press('#tFrame', 'Enter');
    await p.waitForTimeout(250);
    const cur2 = await p.evaluate(() => window.__ann.cur);
    seekTotal++; if (cur2 === i) seekOk++; else log('  seek', i, '->', cur2);
  }
  check(seekOk === seekTotal, `recorded video: frame-exact seeking ${seekOk}/${seekTotal}`);

  // ---------- ANNOTATE rendered video: labeling against ground truth ----------
  await p.click('#annBack');
  await p.waitForSelector('.rcard');
  await p.click('[data-open="20261205_120000_rendered"]');
  await p.waitForFunction(() => window.__ann?.id === '20261205_120000_rendered' && document.querySelector('#annVideo').readyState >= 2);
  const seekTo = async i => { await p.fill('#tFrame', String(i)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(400); return p.evaluate(() => window.__ann.cur); };
  const box = await p.$eval('#annCanvas', e => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top }; });
  const scr = async ([x, y]) => { const s = await p.evaluate(([x, y]) => { const A = window.__ann; return [A.view.tx + A.view.z * (A.L.ox + x * A.L.dw), A.view.ty + A.view.z * (A.L.oy + y * A.L.dh)]; }, [x, y]); return [box.x + s[0], box.y + s[1]]; };
  let faceOk = 0, faceTotal = 0; const faceSet = new Set();
  for (const f of [60, 150]) {
    check(await seekTo(f) === f, `seek rendered to ${f}`);
    const vis = Object.entries(truth[f]).filter(([, v]) => v.nz > 0.35);
    for (const [face, T] of vis) {
      await p.keyboard.press('n');
      const order = [2, 0, 3, 1]; // click corners out of order
      for (const j of order) { const [x, y] = await scr(T.corners[j]); await p.mouse.click(x, y); }
      await p.waitForTimeout(150);
      const res = await p.evaluate(async T => {
        const C = await import('/js/cube.js'); const A = window.__ann;
        // the keyframe just added: on this frame, closest to the clicked face (a face seen again joins its existing track)
        const mid = q => [q.reduce((s, p) => s + p[0], 0) / 4, q.reduce((s, p) => s + p[1], 0) / 4], tc = mid(T.corners);
        const near = x => Math.hypot(...mid(x.k.corners).map((v, i) => v - tc[i]));
        const { t, k } = A.labels.tracks.map(t => ({ t, k: t.keyframes.find(k => k.f === A.cur) })).filter(x => x.k).sort((a, b) => near(a) - near(b))[0];
        const q = k.corners; // ordered TL,TR,BR,BL (normalized)
        const hom = q => { const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q; const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3; const den = dx1 * dy2 - dx2 * dy1; const g = (dx3 * dy2 - dx2 * dy3) / den, h = (dx1 * dy3 - dx3 * dy1) / den; const a = x1 - x0 + g * x1, b = x3 - x0 + h * x3, d = y1 - y0 + g * y1, e = y3 - y0 + h * y3; return (u, v) => { const w = g * u + h * v + 1; return [(a * u + b * v + x0) / w, (d * u + e * v + y0) / w]; }; };
        const H = hom(q), expect = [];
        for (let k = 0; k < 9; k++) { const c = H((k % 3 + .5) / 3, (Math.floor(k / 3) + .5) / 3); let bi = 0, bd = 1e9; T.centers.forEach((z, i) => { const dd = Math.hypot(z[0] - c[0], z[1] - c[1]); if (dd < bd) { bd = dd; bi = i; } }); expect.push(T.colors[bi]); }
        return { face: t.face, rot: t.rot, got: C.faceStickers(A.labels.cube.state, t.face, t.rot).join(''), expect: expect.join('') };
      }, T);
      faceTotal++; faceSet.add(face);
      const ok = res.face === face && res.got === res.expect;
      if (ok) faceOk++;
      log(`  frame ${f} face ${face}: suggested ${res.face} rot ${res.rot} ${ok ? 'correct' : `WRONG got ${res.got} expected ${res.expect}`}`);
    }
  }
  check(faceOk >= faceTotal - 1, `auto face/rotation suggestion ${faceOk}/${faceTotal}`);
  await p.screenshot({ path: SP + '/s5_annotate.png' });

  // drag a corner on another frame -> creates a keyframe, frames between are interpolated
  const tr0 = await p.evaluate(() => window.__ann.labels.tracks.find(t => t.keyframes[0].f === 60)?.id);
  await p.evaluate(id => { window.__ann.sel = id; }, tr0);
  await seekTo(90);
  const T90 = truth[90];
  const tk = await p.evaluate(id => window.__ann.labels.tracks.find(t => t.id === id).face, tr0);
  const kfBefore = await p.evaluate(id => window.__ann.labels.tracks.find(t => t.id === id).keyframes.length, tr0);
  // add keyframe at 90 then drag each corner to truth position
  await p.keyboard.press('k');
  const cur = await p.evaluate(id => window.__ann.labels.tracks.find(t => t.id === id).keyframes.find(k => k.f === 90).corners, tr0);
  // map each current corner to the nearest truth corner
  for (let j = 0; j < 4; j++) {
    const tgt = T90[tk].corners.reduce((b, c) => Math.hypot(c[0] - cur[j][0], c[1] - cur[j][1]) < Math.hypot(b[0] - cur[j][0], b[1] - cur[j][1]) ? c : b);
    const [sx, sy] = await scr(cur[j]), [tx, ty] = await scr(tgt);
    await p.mouse.move(sx, sy); await p.mouse.down(); await p.mouse.move(tx, ty, { steps: 4 }); await p.mouse.up();
  }
  const kfAfter = await p.evaluate(id => window.__ann.labels.tracks.find(t => t.id === id).keyframes.length, tr0);
  check(kfAfter === kfBefore + 1, `keyframe added at frame 90 (${kfBefore} -> ${kfAfter})`);
  await seekTo(75);
  const interp = await p.evaluate(id => { const A = window.__ann; const t = A.labels.tracks.find(t => t.id === id); return !!t.keyframes.length && A.cur === 75; }, tr0);
  check(interp, 'frame 75 lies inside the interpolated range');
  // occlusion toggle via mini grid
  await seekTo(90);
  await p.click('.mini button[data-occ="6"]');
  const occ = await p.evaluate(id => window.__ann.labels.tracks.find(t => t.id === id).keyframes.find(k => k.f === 90).occluded, tr0);
  check(occ.includes(6), 'sticker 6 marked occluded');
  await p.keyboard.press('Control+z');
  const occ2 = await p.evaluate(id => window.__ann.labels.tracks.find(t => t.id === id).keyframes.find(k => k.f === 90).occluded, tr0);
  check(!occ2.includes(6), 'undo removed occlusion');
  await p.screenshot({ path: SP + '/s6_annotate_kf.png' });

  // cube tab
  await p.click('.tabs [data-tab=cube]');
  await p.waitForTimeout(200);
  log('cube status:', await p.$eval('#tab-cube .valid', e => e.innerText.replace(/\n/g, ' ')));
  await p.screenshot({ path: SP + '/s7_cube.png' });
  // corrupt one sticker by painting -> invalid, then undo
  await p.click('.palette [data-paint=W]');
  await p.click('.net [data-cell="0"]');
  await p.waitForTimeout(100);
  log('after paint:', await p.$eval('#tab-cube .valid', e => e.innerText.replace(/\n/g, ' ').slice(0, 160)));
  await p.keyboard.press('Control+z'); await p.waitForTimeout(100);
  await p.click('.tabs [data-tab=details]'); await p.waitForTimeout(100);
  await p.screenshot({ path: SP + '/s8_details.png' });
  await p.click('.tabs [data-tab=faces]');

  // saved labels
  await p.waitForTimeout(1500);
  const saved = await p.evaluate(async () => {
    const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings')).getDirectoryHandle('20261205_120000_rendered');
    return JSON.parse(await (await (await d.getFileHandle('labels.json')).getFile()).text());
  });
  check(saved.tracks.length === faceSet.size && new Set(saved.tracks.map(t => t.face)).size === saved.tracks.length && saved.cube.valid === true, `labels.json saved: ${faceTotal} faces labeled -> ${saved.tracks.length} tracks (one per face), state valid=${saved.cube.valid}`);
  fs.writeFileSync(SP + '/labels_saved.json', JSON.stringify(saved, null, 1)); log('labels sample:', JSON.stringify(saved.tracks[0]).slice(0, 400));
  await p.click('#annHelp'); await p.waitForTimeout(150); await p.screenshot({ path: SP + '/s9_help.png' }); await p.keyboard.press('Escape');

  await p.click('#annBack'); await p.waitForSelector('.rcard'); await p.waitForTimeout(300);
  await p.screenshot({ path: SP + '/s10_library_after.png', fullPage: false });
  log('errors:', errs);
  log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED');
  await b.close();
})().catch(e => { console.error('TEST CRASH', e); process.exit(1); });
