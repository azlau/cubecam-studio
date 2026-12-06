// Face detector on the rendered test videos: every clearly visible face found, corners close to the truth.
const { chromium } = require('playwright');
const fs = require('fs');
const SP = require('path').join(__dirname, 'fixtures');
const truthUp = JSON.parse(fs.readFileSync(SP + '/truth.json'));
const tr = ([x, y]) => [1 - y, x]; // test_rot.webm is transposed (rotated 90° clockwise)
const truthRot = truthUp.map(fr => Object.fromEntries(Object.entries(fr).map(([k, v]) => [k, { ...v, corners: v.corners.map(tr) }])));
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
(async () => {
  const b = await chromium.launch(); const p = await b.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/__test/*.webm', r => r.fulfill({ body: fs.readFileSync(SP + '/' + r.request().url().split('/').pop()), contentType: 'video/webm' }));
  await p.goto('http://127.0.0.1:8765/manifest.webmanifest');
  for (const [file, truth] of [['test.webm', truthUp], ['test_rot.webm', truthRot]]) {
    const frames = [10, 30, 45, 60, 75, 90, 105, 120, 135, 150, 165];
    const res = await p.evaluate(async ([file, frames]) => {
      const { detectFaces } = await import('/js/detect.js');
      const v = document.createElement('video'); v.muted = true; document.body.appendChild(v); v.src = URL.createObjectURL(await (await fetch('/__test/' + file)).blob()); await new Promise(r => v.onloadeddata = r);
      const c = document.createElement('canvas'), out = [];
      for (const f of frames) {
        await new Promise(r => { v.addEventListener('seeked', () => setTimeout(r, 80), { once: true }); v.currentTime = f / 30 + 0.0005; });
        c.width = v.videoWidth; c.height = v.videoHeight; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(v, 0, 0);
        const t0 = performance.now(), faces = detectFaces(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
        out.push({ f, ms: performance.now() - t0, w: c.width, h: c.height, faces: faces.map(x => ({ corners: x.corners.map(([a, b]) => [a / c.width, b / c.height]), stickers: x.stickers, cells: x.cells.join('') })) });
      }
      return out;
    }, [file, frames]);
    let found = 0, total = 0, errSum = 0, worst = 0, extra = 0, ms = 0, steepFound = 0, steepTotal = 0;
    for (const r of res) {
      ms += r.ms;
      const vis = Object.entries(truth[r.f]).filter(([, v]) => v.nz > 0.35), matched = new Set();
      for (const [face, T] of vis) {
        const steep = T.nz < 0.5; if (steep) steepTotal++; else total++;
        const tc = T.corners, size = Math.hypot((tc[0][0] - tc[2][0]) * r.w, (tc[0][1] - tc[2][1]) * r.h);
        let bestE = Infinity, bi = -1;
        r.faces.forEach((d, i) => { for (let s = 0; s < 4; s++) { const e = Math.max(...tc.map((q, k) => Math.hypot((q[0] - d.corners[(k + s) % 4][0]) * r.w, (q[1] - d.corners[(k + s) % 4][1]) * r.h))) / size; if (e < bestE) { bestE = e; bi = i; } } });
        if (bestE < 0.15) { matched.add(bi); if (steep) { steepFound++; continue; } found++; errSum += bestE; worst = Math.max(worst, bestE); }
        else if (!steep) console.log(`   missed ${file} frame ${r.f} face ${face} (nz ${T.nz.toFixed(2)}; best error ${(bestE * 100).toFixed(0)}% of face size; ${r.faces.length} detections)`);
      }
      extra += r.faces.length - matched.size;
    }
    check(found === total, `${file}: found ${found}/${total} faces seen at a moderate angle (steep faces: ${steepFound}/${steepTotal}), mean corner error ${(errSum / found * 100).toFixed(1)}% of face diagonal (worst ${(worst * 100).toFixed(1)}%), ${extra} extra detections, ${(ms / res.length).toFixed(0)} ms/frame`);
    check(extra <= 2, `${file}: few false detections (${extra})`);
  }
  console.log(fails ? `${fails} FAILURES` : 'ALL CHECKS PASSED', 'errors:', errs);
  await b.close(); process.exit(fails ? 1 : 0);
})();
