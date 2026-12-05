const { chromium } = require('playwright');
const fs = require('fs');
const SP = require('path').join(__dirname, 'fixtures');
// transpose=1 rotates 90° clockwise: (x, y) -> (1 - y, x) in normalized coords
const tr = ([x, y]) => [1 - y, x];
const truth = JSON.parse(fs.readFileSync(SP + '/truth.json')).map(fr => Object.fromEntries(Object.entries(fr).map(([k, v]) => [k, { ...v, corners: v.corners.map(tr), centers: v.centers.map(tr) }])));
const { state: STATE } = JSON.parse(fs.readFileSync(SP + '/state.json'));
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/__test/rot.webm', r => r.fulfill({ body: fs.readFileSync(SP + '/test_rot.webm'), contentType: 'video/webm' }));
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  await p.evaluate(async st => {
    const recs = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings');
    const d = await recs.getDirectoryHandle('rot', { create: true });
    const w = async (n, data) => { const x = await (await d.getFileHandle(n, { create: true })).createWritable(); await x.write(data); await x.close(); };
    await w('video.webm', await (await fetch('/__test/rot.webm')).blob());
    await w('frames.json', JSON.stringify({ count: 180, timestamps_us: Array.from({ length: 180 }, (_, i) => Math.round(i * 1e6 / 30)) }));
    await w('meta.json', JSON.stringify({ id: 'rot', name: 'Rotated', created: '2026-12-05T12:00:00Z', video: { width: 360, height: 640, fps_nominal: 30 }, conditions: {} }));
    await w('labels.json', JSON.stringify({ cube: { state: st, source: 'scramble' }, tracks: [] }));
  }, STATE);
  await p.reload(); await p.waitForSelector('.rcard');
  await p.click('[data-open="rot"]');
  await p.waitForFunction(() => window.__ann?.id === 'rot' && document.querySelector('#annVideo').readyState >= 2);
  let ok = 0, tot = 0;
  for (const f of [30, 60, 120]) {
    await p.fill('#tFrame', String(f)); await p.press('#tFrame', 'Enter'); await p.waitForTimeout(400);
    const box = await p.$eval('#annCanvas', e => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top }; });
    for (const [face, T] of Object.entries(truth[f]).filter(([, v]) => v.nz > 0.35)) {
      await p.keyboard.press('n');
      for (const j of [1, 3, 0, 2]) {
        const s = await p.evaluate(([x, y]) => { const A = window.__ann; return [A.view.tx + A.view.z * (A.L.ox + x * A.L.dw), A.view.ty + A.view.z * (A.L.oy + y * A.L.dh)]; }, T.corners[j]);
        await p.mouse.click(box.x + s[0], box.y + s[1]);
      }
      await p.waitForTimeout(100);
      const r = await p.evaluate(async T => {
        const C = await import('/js/cube.js'); const A = window.__ann;
        // the keyframe just added: on this frame, closest to the clicked face (faces seen twice join their existing track)
        const mid = q => [q.reduce((s, p) => s + p[0], 0) / 4, q.reduce((s, p) => s + p[1], 0) / 4], tc = mid(T.corners);
        const cand = A.labels.tracks.map(t => ({ t, k: t.keyframes.find(k => k.f === A.cur) })).filter(x => x.k);
        const { t, k } = cand.sort((a, b) => Math.hypot(...mid(a.k.corners).map((v, i) => v - tc[i])) - Math.hypot(...mid(b.k.corners).map((v, i) => v - tc[i])))[0], q = k.corners;
        const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q; const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3, den = dx1 * dy2 - dx2 * dy1, g = (dx3 * dy2 - dx2 * dy3) / den, h = (dx1 * dy3 - dx3 * dy1) / den;
        const H = (u, v) => { const w = g * u + h * v + 1; return [((x1 - x0 + g * x1) * u + (x3 - x0 + h * x3) * v + x0) / w, ((y1 - y0 + g * y1) * u + (y3 - y0 + h * y3) * v + y0) / w]; };
        const exp = []; for (let k = 0; k < 9; k++) { const c = H((k % 3 + .5) / 3, (Math.floor(k / 3) + .5) / 3); let bi = 0, bd = 9; T.centers.forEach((z, i) => { const d = Math.hypot(z[0] - c[0], z[1] - c[1]); if (d < bd) { bd = d; bi = i; } }); exp.push(T.colors[bi]); }
        return { face: t.face, rot: t.rot, got: C.faceStickers(A.labels.cube.state, t.face, t.rot).join(''), exp: exp.join('') };
      }, T);
      tot++; const good = r.face === face && r.got === r.exp; if (good) ok++;
      console.log(`frame ${f} ${face}: suggested ${r.face} rot ${r.rot} ${good ? 'correct' : 'WRONG ' + r.got + ' vs ' + r.exp}`);
    }
  }
  await p.screenshot({ path: SP + '/s11_rotated.png' });
  console.log(`${ok}/${tot} correct`, 'errors:', errs);
  await b.close();
})();
