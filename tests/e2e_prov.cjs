// Keyframe provenance: source (human / interp / detect / track), review state, the tool's proposal, who and when;
// the Python loader measures how much proposals were edited.
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs'), path = require('path'), os = require('os');
const SP = path.join(__dirname, 'fixtures');
const truth = JSON.parse(fs.readFileSync(SP + '/truth.json'));
const { state: STATE } = JSON.parse(fs.readFileSync(SP + '/state.json'));
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/__test/t.webm', r => r.fulfill({ body: fs.readFileSync(SP + '/test.webm'), contentType: 'video/webm' }));
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  const face = Object.keys(truth[60]).find(k => [30, 60, 90].every(f => truth[f][k]?.nz > 0.5));
  const C = f => truth[f][face].corners, sh = (c, s) => c.map((_, i) => c[(i + s) % 4]);
  // old file: one keyframe from detection still marked auto; a second track for the same face (another rotation)
  // holding a detected keyframe, which gets merged in when the file is opened
  await p.evaluate(async ([st, face, a, b2]) => {
    localStorage.removeItem('cubecam.annotator');
    const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings', { create: true });
    const d = await recs.getDirectoryHandle('prov', { create: true });
    const w = async (n, data) => { const x = await (await d.getFileHandle(n, { create: true })).createWritable(); await x.write(data); await x.close(); };
    await w('video.webm', await (await fetch('/__test/t.webm')).blob());
    await w('frames.json', JSON.stringify({ count: 180, timestamps_us: Array.from({ length: 180 }, (_, i) => Math.round(i * 1e6 / 30)) }));
    await w('meta.json', JSON.stringify({ id: 'prov', name: 'prov', created: '2026-12-06T12:00:00Z', video: { width: 640, height: 360, fps_nominal: 30 }, conditions: {} }));
    await w('labels.json', JSON.stringify({ cube: { state: st, source: 'scramble' }, tracks: [
      { id: 'a', face, rot: 0, keyframes: [{ f: 30, corners: a, occluded: [], auto: true }] },
      { id: 'b', face, rot: 1, keyframes: [{ f: 150, corners: b2, occluded: [2], src: 'detect', reviewed: true }] }] }));
  }, [STATE, face, C(30), sh(C(30), 1)]);
  await p.reload(); await p.waitForSelector('.rcard');
  await p.click('[data-open="prov"]');
  await p.waitForFunction(() => window.__ann?.id === 'prov' && document.querySelector('#annVideo').readyState >= 2);
  const A = (fn, arg) => p.evaluate(fn, arg);
  const go = async f => { await p.fill('#tFrame', String(f)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(350); };
  const save = async () => { await A(() => { window.__ann.dirty = true; }); await p.keyboard.press('Control+s'); await p.waitForTimeout(500); return A(async () => { const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings')).getDirectoryHandle('prov'); return JSON.parse(await (await (await d.getFileHandle('labels.json')).getFile()).text()); }); };
  const keyOf = (L, f) => L.tracks.flatMap(t => t.keyframes).find(k => k.f === f);
  const scr = ([x, y]) => A(([x, y]) => { const A = window.__ann, r = document.querySelector('#annCanvas').getBoundingClientRect(); return [r.left + A.view.tx + A.view.z * (A.L.ox + x * A.L.dw), r.top + A.view.ty + A.view.z * (A.L.oy + y * A.L.dh)]; }, [x, y]);
  const loader = L => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prov-'));
    fs.writeFileSync(dir + '/labels.json', JSON.stringify(L)); fs.writeFileSync(dir + '/meta.json', JSON.stringify({ video: { width: 640, height: 360 } }));
    const out = execFileSync('python3', ['-I', '-c', `import sys, json; sys.path.insert(0, ${JSON.stringify(path.join(__dirname, '../tools'))}); import cubecam_labels as c; c.expand(${JSON.stringify(dir)}); print(json.dumps(c.edits(${JSON.stringify(dir)})))`]).toString();
    fs.rmSync(dir, { recursive: true }); return JSON.parse(out);
  };

  // ---- old files ----
  let L = await save();
  let k30 = keyOf(L, 30), k150 = keyOf(L, 150);
  check(k30.src === 'detect' && k30.reviewed === false && !('auto' in k30) && !k30.proposal, `old auto flag becomes src detect, not reviewed (${JSON.stringify({ src: k30.src, reviewed: k30.reviewed })})`);
  check(L.tracks.length === 1 && k150.src === 'detect' && k150.reviewed === true && !k150.proposal, 'merging a detected keyframe from another track is not an edit (no proposal written)');

  // ---- annotator name ----
  await p.click('.ann-side .tabs button[data-tab="details"]');
  await p.fill('#annotatorName', 'AL'); await p.press('#annotatorName', 'Tab'); await p.waitForTimeout(100);
  check(await A(() => localStorage.getItem('cubecam.annotator')) === '"AL"', 'annotator name saved on this computer');
  await p.click('.ann-side .tabs button[data-tab="faces"]');

  // ---- K reviews a tool keyframe; drag records the proposal ----
  await go(30); await A(() => { const A = window.__ann; A.sel = A.labels.tracks[0].id; });
  await p.keyboard.press('k'); await p.waitForTimeout(100);
  L = await save(); k30 = keyOf(L, 30);
  check(k30.reviewed === true && k30.by === 'AL' && /^\d{4}-\d\d-\d\dT/.test(k30.updated) && !k30.proposal, 'K marks it reviewed, with who and when; unchanged, so no proposal written');
  const s0 = await scr(C(30)[0]);
  await p.mouse.move(...s0); await p.mouse.down(); await p.mouse.move(s0[0] + 12, s0[1], { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(100);
  L = await save(); k30 = keyOf(L, 30);
  const vidPx = await A(() => 640 / window.__ann.L.dw / window.__ann.view.z) * 12;
  let E = loader(L).find(e => e.frame === 30);
  check(k30.proposal && k30.proposal.face === face && E.src === 'detect' && E.reviewed && E.by === 'AL', 'after a drag the original proposal is saved');
  check(Math.abs(E.edit.corner_px_max - vidPx) < 0.6 && E.edit.turn === 0 && !E.edit.face_changed, `loader measures the correction: ${E.edit.corner_px_max} px (dragged ${vidPx.toFixed(2)} px), no turn`);
  // R turns the sticker layout: a correction of the proposal's orientation
  await p.keyboard.press('r'); await p.waitForTimeout(100);
  L = await save(); E = loader(L).find(e => e.frame === 30);
  check(E.edit.turn !== 0 && Math.abs(E.edit.corner_px_max - vidPx) < 0.6, `R is measured as a turn (${E.edit.turn} quarter turns), corner correction unchanged`);
  await p.keyboard.press('Shift+R'); await p.waitForTimeout(100);

  // ---- human keyframes ----
  await go(60); await p.keyboard.press('n');
  for (const q of C(60)) await p.mouse.click(...await scr(q));
  await p.waitForTimeout(150);
  L = await save(); const k60 = keyOf(L, 60);
  check(k60.src === 'human' && !('reviewed' in k60) && !k60.proposal && k60.by === 'AL', 'a face labeled with N is src human, with who');
  await go(45); await p.keyboard.press('g'); await p.waitForTimeout(80); // labeling at 60 started a new appearance: show 30–60 again
  await p.keyboard.press('k'); await p.waitForTimeout(100);
  L = await save();
  check(keyOf(L, 45).src === 'interp', 'K on an interpolated frame is src interp');
  // no name: nothing recorded
  await p.click('.ann-side .tabs button[data-tab="details"]');
  await p.fill('#annotatorName', ''); await p.press('#annotatorName', 'Tab'); await p.waitForTimeout(100);
  await p.click('.ann-side .tabs button[data-tab="faces"]');
  await go(45); const s45 = await scr((await A(() => window.__ann.labels.tracks[0].keyframes.find(k => k.f === 45).corners[2])));
  await p.mouse.move(...s45); await p.mouse.down(); await p.mouse.move(s45[0] + 3, s45[1] + 3, { steps: 2 }); await p.mouse.up(); await p.waitForTimeout(100);
  L = await save();
  check(!('by' in keyOf(L, 45)) && keyOf(L, 45).src === 'interp', 'without a name, edits record no annotator');
  // undo restores the provenance too
  await p.keyboard.press('Control+z'); await p.waitForTimeout(80);
  L = await save();
  check(keyOf(L, 45).by === 'AL', 'undo restores the previous provenance');
  // ---- active labeling time ----
  await A(() => { window.__ann.idleCap = 0.5; window.__ann.time = { active_s: 0, by: {} }; window.__ann.lastAct = null; });
  await p.click('.ann-side .tabs button[data-tab="details"]');
  await p.fill('#annotatorName', 'AL'); await p.press('#annotatorName', 'Tab');
  await p.click('.ann-side .tabs button[data-tab="faces"]');
  await A(() => { window.__ann.time = { active_s: 0, by: {} }; window.__ann.lastAct = null; });
  await p.keyboard.press('d'); await p.waitForTimeout(300); await p.keyboard.press('a'); // 0.3 s
  await p.waitForTimeout(2000); await p.keyboard.press('d'); // a 2 s pause counts as 0.5 s
  let T = await A(() => window.__ann.time);
  check(T.active_s > 0.7 && T.active_s < 1.0 && Math.abs(T.by.AL - T.active_s) < 1e-9, `active time counts inputs and caps pauses (${T.active_s.toFixed(2)} s for 0.3 s + a 2 s pause)`);
  const t0 = T.active_s;
  await p.keyboard.press('Space'); await p.waitForTimeout(1200); await p.keyboard.press('Space'); await p.waitForTimeout(200);
  T = await A(() => window.__ann.time);
  check(T.active_s - t0 > 0.9, `playback counts as active time (+${(T.active_s - t0).toFixed(2)} s for 1.2 s of playback)`);
  const t1 = T.active_s;
  await p.keyboard.press('Control+z'); await p.waitForTimeout(100);
  check((await A(() => window.__ann.time.active_s)) >= t1, 'undo does not take time away');
  L = await save();
  check(L.annotation_time && L.annotation_time.active_s === Math.round(await A(() => window.__ann.time.active_s)) && L.annotation_time.by.AL >= 1 && !L.tracks.flatMap(t => t.keyframes).some(k => 'edit_s' in k), `labels.json stores the total time (${JSON.stringify(L.annotation_time)}), nothing per keyframe`);
  check(/Labeling time/.test(await (async () => { await p.click('.ann-side .tabs button[data-tab="details"]'); return p.textContent('#tab-details'); })()), 'Details tab shows the labeling time');
  await A(() => { window.__ann.time.active_s += 100; window.__ann.dirty = false; });
  await p.click('#annBack'); await p.waitForTimeout(600);
  const L2 = await A(async () => { const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings')).getDirectoryHandle('prov'); return JSON.parse(await (await (await d.getFileHandle('labels.json')).getFile()).text()); });
  check(L2.annotation_time.active_s >= 100, 'leaving the recording saves the time even without other changes');
  check(!errs.length, `no page errors ${JSON.stringify(errs)}`);
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL CHECKS PASSED');
  process.exit(fails ? 1 : 0);
})();
