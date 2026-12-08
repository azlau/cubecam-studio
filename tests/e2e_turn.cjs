// The turning layer during a move (synthetic video of a cube turning R, then U': tests/render_turn.py): with keyframes
// only before and after each move, the stickers the layer carries are drawn where the video shows them, the turning
// face's stickers spin with it, the color check skips the moving stickers, and the 3D view turns the layer too.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), os = require('os'), { execFileSync } = require('child_process');
const SP = path.join(__dirname, 'fixtures');
const T = JSON.parse(fs.readFileSync(SP + '/turn_truth.json'));
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const med = a => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await p.addInitScript(() => { if (!localStorage.getItem('cubecam.moreTools')) localStorage.setItem('cubecam.moreTools', 'true'); }); // the tools folded under More tools: open
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/__test/turn.webm', r => r.fulfill({ body: fs.readFileSync(SP + '/turn.webm'), contentType: 'video/webm' }));
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  const inMove = f => T.moves.some(m => f > m.f0 && f < m.f1);
  const K = []; for (let f = 0; f < 120; f += 6) if (!inMove(f)) K.push(f); for (const m of T.moves) K.push(m.f0, m.f1); K.push(119);
  const keys = [...new Set(K)].sort((a, c) => a - c);
  const tracks = ['U', 'R', 'F'].map(face => ({ id: face, face, rot: 0, keyframes: keys.map(f => ({ f, corners: T.frames[f].faces[face], occluded: [], src: 'human' })) }));
  const moves = T.moves.map(m => ({ ...m, src: 'human' }));
  await p.evaluate(async ([st, tracks, moves]) => {
    const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings', { create: true });
    const d = await recs.getDirectoryHandle('turn', { create: true });
    const w = async (n, data) => { const x = await (await d.getFileHandle(n, { create: true })).createWritable(); await x.write(data); await x.close(); };
    await w('video.webm', await (await fetch('/__test/turn.webm')).blob());
    await w('frames.json', JSON.stringify({ count: 120, timestamps_us: Array.from({ length: 120 }, (_, i) => Math.round(i * 1e6 / 30)) }));
    await w('meta.json', JSON.stringify({ id: 'turn', name: 'Turn test', created: '2026-12-06T12:00:00Z', video: { width: 640, height: 360, fps_nominal: 30 }, conditions: {} }));
    await w('labels.json', JSON.stringify({ cube: { state: st, source: 'scramble' }, moves, tracks }));
  }, [T.start_state, tracks, moves]);
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('.rcard');
  await p.click('[data-open="turn"]');
  await p.waitForFunction(() => window.__ann?.id === 'turn' && document.querySelector('#annVideo').readyState >= 2);
  const go = async f => { await p.fill('#tFrame', String(f)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(120); };

  // every frame inside a move: the app's sticker positions against the rendered ones
  const eTurn = [], eRigid = [], eNaive = [], missing = [], wrongColor = [];
  for (const m of T.moves) for (let f = m.f0 + 1; f < m.f1; f++) {
    await go(f);
    const app = await p.evaluate(() => window.__stickers()), by = new Map(app.map(s => [s.i, s]));
    const naive = await p.evaluate(() => { const A = window.__ann, out = new Map(); for (const t of A.labels.tracks) { const at = window.__trackAt(t, A.cur); if (at) out.set(t.face, at.corners); } return Object.fromEntries(out); });
    for (const s of T.frames[f].stickers) {
      const a = by.get(s.i), e = a && Math.hypot((a.at[0] - s.at[0]) * 640, (a.at[1] - s.at[1]) * 360);
      if (!a) { missing.push(`${f}:${s.i}`); continue; }
      if (a.color !== s.color) wrongColor.push(`${f}:${s.i}`);
      (s.turning ? eTurn : eRigid).push(e);
      if (s.turning) { // where the sticker would be drawn without the turn: its place on the face before the move
        const face = 'URFDLB'[Math.floor(s.i / 9)], c = naive[face]; if (!c) continue;
        const k = s.i % 9, u = (k % 3 + 0.5) / 3, v = (Math.floor(k / 3) + 0.5) / 3, q = c; // bilinear is enough for a baseline
        const x = (1 - v) * ((1 - u) * q[0][0] + u * q[1][0]) + v * ((1 - u) * q[3][0] + u * q[2][0]), y = (1 - v) * ((1 - u) * q[0][1] + u * q[1][1]) + v * ((1 - u) * q[3][1] + u * q[2][1]);
        eNaive.push(Math.hypot((x - s.at[0]) * 640, (y - s.at[1]) * 360));
      }
    }
  }
  console.log(`    turning stickers: median ${med(eTurn).toFixed(2)} px, max ${Math.max(...eTurn).toFixed(2)} (${eTurn.length}) · without the turn: median ${med(eNaive).toFixed(1)} px · rigid stickers: median ${med(eRigid).toFixed(2)} px`);
  check(eTurn.length > 300 && med(eTurn) < 2.5 && Math.max(...eTurn) < 8, 'stickers on the turning layer are drawn where the video shows them');
  check(med(eNaive) > 4 * med(eTurn), 'much closer than leaving them in place');
  check(med(eRigid) < 2.5, 'stickers that stay are unchanged');
  check(missing.length <= eTurn.length * 0.03, `nearly every visible sticker is drawn (${missing.length} missing${missing.length ? ': ' + missing.slice(0, 6).join(' ') : ''})`);
  check(!wrongColor.length, `every drawn sticker has the right color${wrongColor.length ? ' (wrong: ' + wrongColor.slice(0, 6).join(' ') + ')' : ''}`);

  // the turning face spins with the layer even without a pose (P off does not matter: no 3D needed for it)
  await go(80);
  const spin = await p.evaluate(() => window.__stickers().filter(s => s.how === 'turned face').length);
  check(spin === 8, `the turning face's stickers spin about its center (${spin} turned)`);
  // color check: the moving stickers are not checked, the rest still match
  await p.evaluate(() => { window.__ann.sel = 'F'; }); await go(42);
  await p.click('.ann-side .tabs button[data-tab="faces"]'); await p.waitForTimeout(200);
  const cc = await p.locator('#colorCheck').textContent();
  check(/6 of 6 stickers match/.test(cc), `color check during R skips F's right column (${cc.slice(14, 70)}…)`);
  // the 3D view: the layer turned
  await p.click('.ann-side .tabs button[data-tab="predict"]'); await p.waitForTimeout(200);
  const px = async () => p.evaluate(() => { const c = document.getElementById('cube3d'); return c ? c.toDataURL() : ''; });
  await go(29); const before = await px(); await go(42); const mid = await px();
  check(before && mid && before !== mid, '3D view redraws with the layer turned');
  await go(42); await p.screenshot({ path: SP + '/r1_turning.png' });
  // the Python loader: the turning face spins, side-strip stickers are flagged as moving, the rest match the video
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-turn-'));
  fs.writeFileSync(path.join(tmp, 'labels.json'), JSON.stringify({ cube: { state: T.start_state }, moves, tracks }));
  fs.writeFileSync(path.join(tmp, 'frames.json'), JSON.stringify({ timestamps_us: Array.from({ length: 120 }, (_, i) => Math.round(i * 1e6 / 30)) }));
  const rows = JSON.parse(execFileSync('python3', ['-c', `import sys, json; sys.path.insert(0, ${JSON.stringify(path.join(__dirname, '..', 'tools'))}); from cubecam_labels import expand
print(json.dumps(expand(${JSON.stringify(tmp)})))`], { maxBuffer: 1 << 26 }).toString());
  const ePy = [], wrongMoving = [];
  for (const r of rows) { if (!inMove(r.frame)) continue; const tr = new Map(T.frames[r.frame].stickers.map(s => [s.i, s]));
    for (const fc of r.faces) fc.stickers.forEach((s, k) => { const i = 'URFDLB'.indexOf(fc.face) * 9 + k, t = tr.get(i); if (!t) return;
      if (!!s.moving !== (t.turning && T.moves.find(m => r.frame > m.f0 && r.frame < m.f1).move[0] !== fc.face)) wrongMoving.push(`${r.frame}:${i}`);
      if (!s.moving) ePy.push(Math.hypot((s.x - t.at[0]) * 640, (s.y - t.at[1]) * 360)); }); }
  check(ePy.length > 500 && med(ePy) < 2.5 && !wrongMoving.length, `Python loader: stickers within ${med(ePy).toFixed(2)} px (median) during moves, the turning face spun, side strips flagged moving${wrongMoving.length ? ' (wrong: ' + wrongMoving.slice(0, 5).join(' ') + ')' : ''}`);
  check(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
  await b.close();
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED'); process.exit(fails ? 1 : 0);
})();
