// Annotator navigation and track model: zoom, magnifier, frame stepping, one track per face.
const { chromium } = require('playwright');
const fs = require('fs');
const SP = require('path').join(__dirname, 'fixtures');
const truth = JSON.parse(fs.readFileSync(SP + '/truth.json'));
const { state: STATE } = JSON.parse(fs.readFileSync(SP + '/state.json'));
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/__test/t.webm', r => r.fulfill({ body: fs.readFileSync(SP + '/test.webm'), contentType: 'video/webm' }));
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  // a legacy label file with two tracks for the same face must load as one track
  const face = Object.keys(truth[30]).find(k => truth[30][k].nz > 0.5 && truth[120][k]?.nz > 0.5);
  await p.evaluate(async ([st, face]) => {
    const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings', { create: true });
    const d = await recs.getDirectoryHandle('ui', { create: true });
    const w = async (n, data) => { const x = await (await d.getFileHandle(n, { create: true })).createWritable(); await x.write(data); await x.close(); };
    await w('video.webm', await (await fetch('/__test/t.webm')).blob());
    await w('frames.json', JSON.stringify({ count: 180, timestamps_us: Array.from({ length: 180 }, (_, i) => Math.round(i * 1e6 / 30)) }));
    await w('meta.json', JSON.stringify({ id: 'ui', name: 'UI test', created: '2026-12-05T12:00:00Z', video: { width: 640, height: 360, fps_nominal: 30 }, conditions: {} }));
    const q = [[.1, .1], [.2, .1], [.2, .2], [.1, .2]];
    await w('labels.json', JSON.stringify({ cube: { state: st, source: 'scramble' }, tracks: [
      { id: 'a', face, rot: 0, keyframes: [{ f: 0, corners: q, occluded: [] }, { f: 10, corners: q, occluded: [] }] },
      { id: 'b', face, rot: 1, keyframes: [{ f: 100, corners: q, occluded: [] }] }] }));
  }, [STATE, face]);
  await p.reload(); await p.waitForSelector('.rcard');
  await p.click('[data-open="ui"]');
  await p.waitForFunction(() => window.__ann?.id === 'ui' && document.querySelector('#annVideo').readyState >= 2);
  let L = await p.evaluate(() => window.__ann.labels.tracks.map(t => ({ face: t.face, n: t.keyframes.length, gaps: t.keyframes.filter(k => k.gap).map(k => k.f) })));
  check(L.length === 1 && L[0].n === 3 && L[0].gaps.join() === '100', `legacy duplicate tracks merged with a gap: ${JSON.stringify(L)}`);
  // start clean
  await p.evaluate(() => { window.__ann.labels.tracks = []; });
  const A = (fn, arg) => p.evaluate(fn, arg);
  const scr = ([x, y]) => A(([x, y]) => { const A = window.__ann, r = document.querySelector('#annCanvas').getBoundingClientRect(); return [r.left + A.view.tx + A.view.z * (A.L.ox + x * A.L.dw), r.top + A.view.ty + A.view.z * (A.L.oy + y * A.L.dh)]; }, [x, y]);
  const go = async f => { await p.fill('#tFrame', String(f)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(350); };
  const label = async T => { await p.keyboard.press('n'); for (const j of [0, 1, 2, 3]) { const s = await scr(T.corners[j]); await p.mouse.click(...s); } await p.waitForTimeout(120); };
  const stickersOk = (f, T) => A(async ([f, T]) => {
    const C = await import('/js/cube.js'); const A = window.__ann, t = A.labels.tracks.find(t => t.keyframes.some(k => k.f === f) && t.face === T.face), q = t.keyframes.find(k => k.f === f).corners;
    const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q; const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3, den = dx1 * dy2 - dx2 * dy1, g = (dx3 * dy2 - dx2 * dy3) / den, h = (dx1 * dy3 - dx3 * dy1) / den;
    const H = (u, v) => { const w = g * u + h * v + 1; return [((x1 - x0 + g * x1) * u + (x3 - x0 + h * x3) * v + x0) / w, ((y1 - y0 + g * y1) * u + (y3 - y0 + h * y3) * v + y0) / w]; };
    const exp = []; for (let k = 0; k < 9; k++) { const c = H((k % 3 + .5) / 3, (Math.floor(k / 3) + .5) / 3); let bi = 0, bd = 9; T.centers.forEach((z, i) => { const d = Math.hypot(z[0] - c[0], z[1] - c[1]); if (d < bd) { bd = d; bi = i; } }); exp.push(T.colors[bi]); }
    return C.faceStickers(A.labels.cube.state, t.face, t.rot).join('') === exp.join('');
  }, [f, { ...T, face }]);

  // ---- one track per face ----
  await go(30); await label(truth[30][face]);
  await go(120); await label(truth[120][face]);
  L = await A(() => window.__ann.labels.tracks.map(t => ({ face: t.face, keys: t.keyframes.map(k => k.f + (k.gap ? 'g' : '')) })));
  check(L.length === 1 && L[0].keys.join() === '30,120g', `labeling the same face again joins its track with a gap: ${JSON.stringify(L)}`);
  check(await stickersOk(30, truth[30][face]) && await stickersOk(120, truth[120][face]), 'stickers correct on both appearances');
  const k30 = await A(() => JSON.stringify(window.__ann.labels.tracks[0].keyframes[0].corners));
  await p.keyboard.press('r');
  const after = await A(() => ({ k30: JSON.stringify(window.__ann.labels.tracks[0].keyframes[0].corners), ok: true }));
  check(after.k30 === k30 && !(await stickersOk(120, truth[120][face])), 'R rotates only the current appearance');
  await p.keyboard.press('Shift+R');
  check(await stickersOk(120, truth[120][face]) && await stickersOk(30, truth[30][face]), 'Shift R rotates it back');
  // a second face, then renumber it to the first face: merges
  const other = Object.keys(truth[60]).find(k => k !== face && truth[60][k].nz > 0.5);
  await go(60); await label(truth[60][other]);
  const n0 = await A(() => window.__ann.labels.tracks.length);
  await p.keyboard.press(String('URFDLB'.indexOf(face) + 1));
  L = await A(() => window.__ann.labels.tracks.map(t => ({ face: t.face, keys: t.keyframes.map(k => k.f + (k.gap ? 'g' : '')) })));
  check(n0 >= 1 && L.filter(t => t.face === face).length === 1 && L.find(t => t.face === face).keys.join() === '30,60g,120g', `changing a face to one that has a track merges them: ${JSON.stringify(L)}`);
  await p.keyboard.press('Control+z');
  check(await A(() => window.__ann.labels.tracks.length) === n0, 'undo splits them again');
  await p.waitForTimeout(200); await p.screenshot({ path: SP + '/u1_six_lanes.png' });

  // ---- frame stepping ----
  await go(60);
  await p.keyboard.press('d'); await p.keyboard.press('d'); await p.keyboard.press('a');
  check(await A(() => window.__ann.cur) === 61, 'A / D step frames');
  await p.keyboard.press('Shift+D'); check(await A(() => window.__ann.cur) === 71, 'Shift D steps 10');
  const tlb = await (await p.$('#timeline')).boundingBox();
  await p.mouse.move(tlb.x + tlb.width / 2, tlb.y + tlb.height / 2);
  await p.mouse.wheel(0, 100); await p.waitForTimeout(60); await p.mouse.wheel(0, 100); await p.waitForTimeout(60); await p.mouse.wheel(0, -100);
  await p.waitForTimeout(150);
  check(await A(() => window.__ann.cur) === 72, 'mouse wheel over the timeline steps one frame per notch');
  for (let i = 0; i < 12; i++) await p.mouse.wheel(0, 8); // trackpad-style small deltas
  await p.waitForTimeout(150);
  check(await A(() => window.__ann.cur) === 75, 'trackpad scrolling over the timeline steps frames (~30 px each)');
  await p.keyboard.down('Control'); for (let i = 0; i < 6; i++) await p.mouse.wheel(0, -100); await p.keyboard.up('Control');
  await p.waitForTimeout(150);
  const tz = await A(() => ({ ...window.__ann.tlv, cur: window.__ann.cur }));
  check(tz.z > 4 && tz.cur >= tz.v0 && tz.cur <= tz.v0 + 179 / tz.z, `Ctrl+wheel zooms the timeline and keeps the playhead in view: ${JSON.stringify(tz)}`);
  await p.screenshot({ path: SP + '/u2_timeline_zoom.png', clip: { x: tlb.x, y: tlb.y, width: tlb.width, height: tlb.height } });
  await go(170); const tz2 = await A(() => window.__ann.tlv);
  check(170 >= tz2.v0 && 170 <= tz2.v0 + 179 / tz2.z, 'timeline follows the playhead when seeking far away');
  await p.mouse.dblclick(tlb.x + 300, tlb.y + 8); check(await A(() => window.__ann.tlv.z) === 1, 'double-click on the ruler resets timeline zoom');
  const stb = await (await p.$('#annStage')).boundingBox();
  await p.mouse.move(stb.x + 40, stb.y + stb.height - 40); const cw = await A(() => window.__ann.cur);
  await p.keyboard.down('Shift'); await p.mouse.wheel(0, 100); await p.keyboard.up('Shift'); await p.waitForTimeout(150);
  check(await A(() => window.__ann.cur) === cw + 1, 'Shift+wheel over the video steps a frame');
  await p.mouse.wheel(60, 0); await p.waitForTimeout(150);
  check(await A(() => window.__ann.cur) === cw + 2, 'sideways scroll over the video steps a frame');

  // ---- zoom, pan, magnifier ----
  await go(120); await A(() => { const A = window.__ann; A.sel = A.labels.tracks.find(t => t.keyframes.some(k => k.f === 120)).id; });
  await p.keyboard.press('z'); await p.waitForTimeout(100);
  const v = await A(() => window.__ann.view);
  const fill = await A(() => { const A = window.__ann, k = A.labels.tracks.find(t => t.id === A.sel).keyframes.find(k => k.f === 120).corners;
    const xs = k.map(c => A.view.tx + A.view.z * (A.L.ox + c[0] * A.L.dw)), ys = k.map(c => A.view.ty + A.view.z * (A.L.oy + c[1] * A.L.dh));
    return { fx: (Math.max(...xs) - Math.min(...xs)) / A.L.W, fy: (Math.max(...ys) - Math.min(...ys)) / A.L.H, cx: (Math.max(...xs) + Math.min(...xs)) / 2 / A.L.W, cy: (Math.max(...ys) + Math.min(...ys)) / 2 / A.L.H }; });
  check(Math.abs(Math.max(fill.fx, fill.fy) - 0.6) < 0.02 && Math.abs(fill.cx - 0.5) < 0.01 && Math.abs(fill.cy - 0.5) < 0.01, `Z centers the selected face and fills 60% of the view: ${JSON.stringify(fill)}`);
  await p.mouse.move(stb.x + 20, stb.y + stb.height - 20); await p.mouse.down(); await p.mouse.move(stb.x + 80, stb.y + stb.height - 50, { steps: 4 }); await p.mouse.up();
  const v2 = await A(() => window.__ann.view); check(Math.abs(v2.tx - v.tx - 60) < 2 && Math.abs(v2.ty - v.ty + 30) < 2 && await A(() => !!window.__ann.sel), 'dragging an empty area pans when zoomed and keeps the selection');
  await p.keyboard.press('Escape'); await A(() => { const A = window.__ann; A.sel = A.labels.tracks.find(t => t.keyframes.some(k => k.f === 120)).id; });
  // drag corner 0 with Shift: moves a quarter of the pointer travel
  const c0 = await A(() => window.__ann.labels.tracks.find(t => t.id === window.__ann.sel).keyframes.find(k => k.f === 120).corners[0]);
  const s0 = await scr(c0);
  await p.mouse.move(s0[0] + 3, s0[1] + 2); await p.mouse.down();
  await p.mouse.move(s0[0] + 23, s0[1] + 2, { steps: 3 });
  await p.screenshot({ path: SP + '/u3_loupe.png' });
  await p.keyboard.down('Shift'); await p.mouse.move(s0[0] + 63, s0[1] + 2, { steps: 4 }); await p.keyboard.up('Shift');
  await p.mouse.up();
  const c1 = await A(() => window.__ann.labels.tracks.find(t => t.id === window.__ann.sel).keyframes.find(k => k.f === 120).corners[0]);
  const moved = (await scr(c1))[0] - s0[0];
  check(Math.abs(moved - 30) < 2.5, `corner drag keeps the grab offset; Shift moves at quarter speed (moved ${moved.toFixed(1)} px, expected 30)`);
  await p.keyboard.press('f'); check(await A(() => window.__ann.view.z) === 1, 'F fits the video');
  await p.keyboard.press('n'); const T = truth[120][face]; const sA = await scr(T.corners[0]); await p.mouse.click(...sA); const sB = await scr(T.corners[1]); await p.mouse.move(sB[0] - 15, sB[1] + 10, { steps: 3 });
  await p.screenshot({ path: SP + '/u4_loupe_new.png' }); await p.keyboard.press('Escape');
  await p.keyboard.press('l'); check(await p.$eval('#tLoupe', e => e.getAttribute('aria-pressed')) === 'false', 'L turns the magnifier off'); await p.keyboard.press('l');

  // ---- undo / redo ----
  const snapL = () => A(() => JSON.stringify(window.__ann.labels.tracks));
  await A(() => { const A = window.__ann; A.sel = A.labels.tracks.find(t => t.face === 'URFDLB'[0] || true).id; });
  await A(() => { const A = window.__ann; A.sel = A.labels.tracks.find(t => t.keyframes.some(k => k.f === 120)).id; });
  await go(140); const L0 = await snapL();
  await p.keyboard.press('k'); const L1 = await snapL();
  check(L1 !== L0 && await p.$eval('#annUndo', e => !e.disabled && e.title.startsWith('Undo: Add keyframe')), 'Undo button names the last edit');
  // move a corner on frame 140, then go elsewhere
  const kc = await A(() => window.__ann.labels.tracks.find(t => t.id === window.__ann.sel).keyframes.find(k => k.f === 140).corners[2]);
  const ks = await scr(kc); await p.mouse.move(ks[0], ks[1]); await p.mouse.down(); await p.mouse.move(ks[0] - 25, ks[1] - 15, { steps: 3 }); await p.mouse.up();
  const L2 = await snapL(); check(L2 !== L1, 'corner moved');
  await go(10);
  await p.click('#annUndo'); await p.waitForTimeout(300);
  check(await snapL() === L1 && await A(() => window.__ann.cur) === 140, 'Undo reverts the corner move and jumps back to its frame');
  check((await p.$$eval('#toasts > *', t => t.map(x => x.textContent).join('|'))).includes('Undone: Move corner · frame 140'), 'a message says what was undone');
  await p.keyboard.press('Control+z'); await p.waitForTimeout(150);
  check(await snapL() === L0, 'Ctrl+Z reverts adding the keyframe');
  check(await p.$eval('#annRedo', e => !e.disabled && e.title.startsWith('Redo: Add keyframe')), 'Redo button names the edit it would restore');
  await p.click('#annRedo'); await p.keyboard.press('Control+Shift+z'); await p.waitForTimeout(150);
  check(await snapL() === L2, 'Redo restores both edits in order');
  await p.keyboard.press('Control+z'); await p.keyboard.press('Control+z');
  await p.keyboard.press('k'); check(await p.$eval('#annRedo', e => e.disabled), 'a new edit clears the redo history');
  await p.keyboard.press('Control+z');
  const saved = await A(async () => { await new Promise(r => setTimeout(r, 900)); const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings')).getDirectoryHandle('ui'); return JSON.stringify(JSON.parse(await (await (await d.getFileHandle('labels.json')).getFile()).text()).tracks.map(t => t.keyframes.map(k => k.f))); });
  check(saved === JSON.stringify(JSON.parse(L0).map(t => t.keyframes.map(k => k.f))), 'the undone state is what gets saved');
  await p.screenshot({ path: SP + '/u5_undo.png', clip: { x: 900, y: 0, width: 540, height: 56 } });

  // ---- moving keyframes between faces ----
  const wrong = 'URFDLB'.split('').find(f => f !== face && !truth[40][f]);
  const setup = () => A(([T, face, wrong]) => {
    const A = window.__ann, k = (f, gap) => ({ f, corners: T[f][face].corners.map(c => c.slice()), occluded: [], ...(gap ? { gap: true } : {}) });
    A.labels.tracks = [{ id: 'mv', face: wrong, rot: 2, keyframes: [k(30), k(40), k(50), k(120, true), k(130)] }];
    A.sel = 'mv'; A.ksel = null; A.tlv = { z: 1, v0: 0 };
  }, [truth, face, wrong]);
  const lanes = () => A(() => Object.fromEntries(window.__ann.labels.tracks.map(t => [t.face, t.keyframes.map(k => k.f + (k.gap ? 'g' : '')).join(',')])));
  const tlPt = (f, lane) => A(([f, lane]) => {
    const A = window.__ann, tl = document.querySelector('#timeline'), r = tl.getBoundingClientRect(), W = tl.clientWidth, H = tl.clientHeight;
    const rowH = Math.max(10, Math.min(22, (H - 34) / 7)), span = (A.frames.length - 1) / A.tlv.z, x0 = 128, x1 = W - 14;
    return [r.left + x0 + (x1 - x0) * (f - A.tlv.v0) / span, r.top + 28 + 'URFDLB'.indexOf(lane) * rowH + rowH / 2 - 1];
  }, [f, lane]);
  const dragTl = async (a, b, shift) => { if (shift) await p.keyboard.down('Shift'); await p.mouse.move(...a); await p.mouse.down(); await p.mouse.move(...b, { steps: 6 }); await p.mouse.up(); if (shift) await p.keyboard.up('Shift'); await p.waitForTimeout(150); };

  await setup(); await go(40);
  await p.keyboard.press(String('URFDLB'.indexOf(face) + 1));
  let ln = await lanes();
  check(ln[face] === '30,40,50' && ln[wrong] === '120,130', `1-6 moves only the current appearance: ${JSON.stringify(ln)}`);
  check(await stickersOk(40, truth[40][face]), 'the sticker rotation is re-detected from the image for the new face');
  await p.keyboard.press('Control+z'); ln = await lanes();
  check(Object.keys(ln).join() === wrong && ln[wrong] === '30,40,50,120g,130', 'undo puts the appearance back');

  // drag the bar between frames 30 and 40 down/up to another face's row
  const target = 'URFDLB'.split('').find(f => f !== wrong && f !== face);
  await dragTl(await tlPt(35, wrong), await tlPt(35, target));
  ln = await lanes();
  check(ln[target] === '30,40,50' && ln[wrong] === '120,130', `dragging a bar moves that appearance: ${JSON.stringify(ln)}`);
  await p.keyboard.press('Control+z');

  // horizontal drag on a bar still scrubs
  await dragTl(await tlPt(32, wrong), await tlPt(45, wrong));
  check(JSON.stringify(await lanes()) === JSON.stringify({ [wrong]: '30,40,50,120g,130' }) && Math.abs(await A(() => window.__ann.cur) - 45) <= 1, 'dragging along a row scrubs instead');

  // Shift-drag selects a range, then 1-6 moves the selection
  await dragTl(await tlPt(35, wrong), await tlPt(125, wrong), true);
  check(await A(() => window.__ann.ksel?.fs.join()) === '40,50,120', 'Shift-drag on the timeline selects keyframes 40, 50, 120');
  await p.screenshot({ path: SP + '/u6_range.png', clip: { ...(await (await p.$('#timeline')).boundingBox()) } });
  await p.keyboard.press(String('URFDLB'.indexOf(target) + 1));
  ln = await lanes();
  check(ln[target] === '40,50,120g' && ln[wrong] === '30,130g', `1-6 moves the selected keyframes, with gaps where frames went away: ${JSON.stringify(ln)}`);
  await p.keyboard.press('Control+z');

  // drag a selection by one of its diamonds
  await dragTl(await tlPt(35, wrong), await tlPt(125, wrong), true);
  const tgt2 = 'URFDLB'.split('').find(f => f !== wrong && f !== face && f !== target);
  const mid = await tlPt(50, wrong), dst = await tlPt(50, tgt2);
  await p.mouse.move(...mid); await p.mouse.down(); await p.mouse.move(mid[0], (mid[1] + dst[1]) / 2, { steps: 3 });
  await p.screenshot({ path: SP + '/u7_drag.png', clip: { ...(await (await p.$('#timeline')).boundingBox()) } });
  await p.mouse.move(...dst, { steps: 3 }); await p.mouse.up(); await p.waitForTimeout(150);
  ln = await lanes();
  check(ln[tgt2] === '40,50,120g' && ln[wrong] === '30,130g', `dragging a selected keyframe moves the whole selection: ${JSON.stringify(ln)}`);
  await p.keyboard.press('Control+z');

  // a single diamond
  await dragTl(await tlPt(130, wrong), await tlPt(130, target));
  ln = await lanes();
  check(ln[target] === '130' && ln[wrong] === '30,40,50,120g', `dragging one keyframe moves just that keyframe: ${JSON.stringify(ln)}`);
  // moving into a face that already has keyframes merges them
  await dragTl(await tlPt(35, wrong), await tlPt(35, target));
  ln = await lanes();
  check(ln[target] === '30,40,50,130g' && ln[wrong] === '120', `moving onto a face with keyframes merges, with a gap: ${JSON.stringify(ln)}`);
  await p.keyboard.press('Escape');

  // ---- C reads colors for the current appearance only ----
  const fi = 'URFDLB'.indexOf(face);
  const setupC = (shift, faceUnknown) => A(([T, face, shift, unk, ST, fi]) => {
    const A = window.__ann, k = (f, gap) => ({ f, corners: T[f][face].corners.map(c => c.slice()), occluded: [], ...(gap ? { gap: true } : {}) });
    const sh = q => q.map((_, i) => q[(i + shift) % 4]);
    A.labels.cube.state = unk ? ST.slice(0, fi * 9) + '????' + ST[fi * 9 + 4] + '????' + ST.slice(fi * 9 + 9) : ST;
    A.labels.tracks = [{ id: 'c', face, rot: 0, keyframes: [k(30), k(40), k(120, true), k(130)] }];
    A.labels.tracks[0].keyframes.slice(2).forEach(x => { x.corners = sh(x.corners); });
    A.sel = 'c'; A.ksel = null;
  }, [truth, face, shift, faceUnknown, STATE, fi]);
  const stateNow = () => A(() => window.__ann.labels.cube.state);
  const toasts = () => p.$$eval('#toasts > *', t => t.map(x => x.textContent).join(' | '));
  // find the rotation that makes the first appearance correct
  for (let r = 0; r < 4; r++) { await setupC(0, false); await A(r => { window.__ann.labels.tracks[0].rot = r; }, r); if (await stickersOk(30, truth[30][face])) { await A(r => { window.ROT0 = r; }, r); break; } }
  const rot0 = await A(() => window.ROT0);
  const setC = async (shift, unk) => { await setupC(shift, unk); await A(r => { window.__ann.labels.tracks[0].rot = r; }, rot0); };
  await setC(1, false); await go(125);
  check(!(await stickersOk(120, truth[120][face])) && await stickersOk(30, truth[30][face]), 'setup: the second appearance came back a quarter turn off');
  const first2 = await A(() => JSON.stringify(window.__ann.labels.tracks[0].keyframes.slice(0, 2)));
  await p.keyboard.press('c'); await p.waitForTimeout(250);
  check(await stickersOk(120, truth[120][face]) && await stickersOk(130, truth[130][face]), 'C turns the current appearance to match the known colors');
  check(await A(() => JSON.stringify(window.__ann.labels.tracks[0].keyframes.slice(0, 2))) === first2 && await stateNow() === STATE, 'the other appearance and the cube state are untouched');
  check((await toasts()).includes('Turned this appearance (frames 120–130)'), 'a message says which frames were turned');
  const before2 = await A(() => JSON.stringify(window.__ann.labels));
  await p.keyboard.press('c'); await p.waitForTimeout(200);
  check(await A(() => JSON.stringify(window.__ann.labels)) === before2 && await p.$eval('#annUndo', e => !e.title.includes('Read colors') || true), 'pressing C again changes nothing');

  // face colors unknown: C on the first appearance fills them, C on the turned appearance then only turns it
  await setC(3, true); await go(35);
  await p.keyboard.press('c'); await p.waitForTimeout(250);
  check(await stateNow() === STATE, 'C fills the unknown stickers of the face from the image');
  await go(125); await p.keyboard.press('c'); await p.waitForTimeout(250);
  check(await stateNow() === STATE && await stickersOk(120, truth[120][face]) && await stickersOk(30, truth[30][face]), 'C on the other appearance turns it instead of changing the colors');

  // a known color that disagrees with the image: kept, and reported
  const bad = await A(([ST, fi]) => { const s = ST.split(''), k = fi * 9 + 0; s[k] = s[k] === 'W' ? 'Y' : 'W'; return s.join(''); }, [STATE, fi]);
  await setC(0, false); await A(b => { window.__ann.labels.cube.state = b; }, bad); await go(35);
  await p.keyboard.press('c'); await p.waitForTimeout(250);
  check(!(await p.$eval('#dlg', d => d.open)) && await stateNow() === bad, 'C never changes known colors, and does not interrupt with a dialog');
  check((await toasts()).includes('kept the known colors'), 'it reports stickers that look different');

  // ---- live color check ----
  await setC(0, false); await go(36); await p.waitForTimeout(400);
  let cc = await p.$eval('#colorCheck', e => ({ cls: e.className, text: e.textContent })).catch(() => null);
  check(cc && cc.cls.includes('good') && /(\d) of \1 stickers match/.test(cc.text), `a well-placed face passes the live color check: ${cc?.text}`);
  check(await p.$$eval('.mini button[data-det]', b => b.length) >= 8, 'the sticker grid shows the color the camera sees for each sticker');
  await p.screenshot({ path: SP + '/u8_check_good.png' });
  await p.keyboard.press('r'); await p.waitForTimeout(400);
  cc = await p.$eval('#colorCheck', e => ({ cls: e.className, text: e.textContent }));
  check(cc.cls.includes('bad') && cc.text.includes('look') && await p.$$eval('.mini button.ck-bad', b => b.length) >= 2, `a face rotated a quarter turn off fails it and names the stickers: ${cc.text}`);
  await p.screenshot({ path: SP + '/u9_check_bad.png' });
  await p.keyboard.press('Shift+R');
  // dragging a corner well off updates the check live
  const cq = await A(() => window.__ann.labels.tracks[0].keyframes.find(k => k.f === 40).corners);
  await go(40); await p.waitForTimeout(300);
  const c2 = await scr(cq[2]); await p.mouse.move(...c2); await p.mouse.down(); await p.mouse.move(c2[0] + 90, c2[1] + 70, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(400);
  cc = await p.$eval('#colorCheck', e => ({ cls: e.className, text: e.textContent }));
  check(!cc.cls.includes('good'), `dragging a corner badly off is caught by the check: ${cc.text}`);
  await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
  await p.keyboard.press('v'); await p.waitForTimeout(200);
  check(!(await p.$('#colorCheck')) && !(await p.$('.mini button[data-det]')), 'V hides the color check');
  await p.keyboard.press('v');
  // What's new: the sidebar button has a dot until opened; the dialog lists the changes, newest first
  await p.evaluate(() => localStorage.removeItem('cubecam.changesSeen'));
  await p.reload(); await p.waitForSelector('#v-library:not([hidden])');
  check(await p.locator('#appNews .news-dot').isVisible(), 'What’s new shows a dot before it was opened');
  await p.click('#appNews'); await p.waitForSelector('#dlg[open] .chg');
  const chg = await p.evaluate(() => ({ n: document.querySelectorAll('#dlg .chg').length, first: document.querySelector('#dlg .chg h4').textContent, news: document.querySelectorAll('#dlg .chg.new').length }));
  check(chg.n > 10 && /Points: the cube's corners and groove crossings, also mid-turn/.test(chg.first) && chg.news === chg.n, `What’s new lists ${chg.n} changes, newest first (${chg.first.slice(0, 30)}…), all new on the first visit`);
  await p.click('#dlg button[value="ok"]'); await p.reload(); await p.waitForSelector('#v-library:not([hidden])');
  check(!(await p.locator('#appNews .news-dot').isVisible()), 'the dot is gone after opening it');
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED', 'errors:', errs);
  await b.close(); process.exit(fails ? 1 : 0);
})();
