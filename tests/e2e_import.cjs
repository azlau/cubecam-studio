// Import recordings: new ones copied, identical ones skipped, missing files added, changed labels by choice
// (with a backup), same name with a different video left alone.
const { chromium } = require('playwright');
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('http://127.0.0.1:8765/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  await p.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [n] of root.entries()) await root.removeEntry(n, { recursive: true });
    const mk = async (base, id, files) => {
      const d = await (await base.getDirectoryHandle('recordings', { create: true })).getDirectoryHandle(id, { create: true });
      for (const [n, data] of Object.entries(files)) { const w = await (await d.getFileHandle(n, { create: true })).createWritable(); await w.write(data); await w.close(); }
    };
    const meta = id => JSON.stringify({ id, name: 'Rec ' + id, created: '2026-12-0' + (id.length % 9) + 'T10:00:00Z', video: { width: 640, height: 360 } });
    const labels = (n, updated) => JSON.stringify({ updated, cube: { state: 'x' }, tracks: [{ face: 'U', keyframes: Array.from({ length: n }, (_, i) => ({ f: i * 10, corners: [[0, 0], [1, 0], [1, 1], [0, 1]] })) }] });
    const video = n => new Blob([new Uint8Array(n).fill(7)]);
    const laptop = await root.getDirectoryHandle('laptop', { create: true });
    // this dataset (OPFS root)
    await mk(root, 'same', { 'meta.json': meta('same'), 'video.webm': video(1000), 'labels.json': labels(2, '2026-12-01T00:00:00Z') });
    await mk(root, 'changed', { 'meta.json': meta('changed'), 'video.webm': video(1000), 'labels.json': labels(2, '2026-12-01T00:00:00Z') });
    await mk(root, 'older', { 'meta.json': meta('older'), 'video.webm': video(1000), 'labels.json': labels(5, '2026-12-05T00:00:00Z') });
    await mk(root, 'clash', { 'meta.json': meta('clash'), 'video.webm': video(1000) });
    await mk(root, 'fill', { 'meta.json': meta('fill'), 'video.webm': video(1000) });
    // the laptop's dataset
    await mk(laptop, 'new1', { 'meta.json': meta('new1'), 'video.webm': video(3_000_000), 'frames.json': '{"count":1}', 'labels.json': labels(3, '2026-12-06T00:00:00Z') });
    await mk(laptop, 'same', { 'meta.json': meta('same'), 'video.webm': video(1000), 'labels.json': labels(2, '2026-12-01T00:00:00Z') });
    await mk(laptop, 'changed', { 'meta.json': meta('changed'), 'video.webm': video(1000), 'labels.json': labels(4, '2026-12-06T00:00:00Z') });
    await mk(laptop, 'older', { 'meta.json': meta('older'), 'video.webm': video(1000), 'labels.json': labels(1, '2026-12-02T00:00:00Z') });
    await mk(laptop, 'clash', { 'meta.json': meta('clash'), 'video.webm': video(2000) });
    await mk(laptop, 'fill', { 'meta.json': meta('fill'), 'video.webm': video(1000), 'labels.json': labels(6, '2026-12-06T00:00:00Z') });
  });
  await p.reload(); await p.waitForSelector('#v-library:not([hidden])'); await p.waitForTimeout(300);
  const ls = () => p.evaluate(async () => {
    const r = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings'), out = {};
    for await (const [id, d] of r.entries()) { out[id] = {}; for await (const [n, h] of d.entries()) { const f = await h.getFile(); out[id][n] = n.endsWith('.json') ? JSON.parse(await f.text()) : f.size; } }
    return out;
  });
  if (!(await p.$eval('#libMore', d => d.open))) await p.click('#libMore > summary'); check(await p.isVisible('#libImport'), 'Import recordings button in the library');

  // importing the open dataset into itself is refused
  await p.evaluate(async () => { window.__r0 = await window.__importFrom(await navigator.storage.getDirectory()); });
  check(await p.evaluate(() => window.__r0 === null) && /dataset folder that is open/.test(await p.textContent('#toasts')), 'importing the open dataset into itself is refused');

  await p.evaluate(async () => { window.__res = window.__importFrom(await (await navigator.storage.getDirectory()).getDirectoryHandle('laptop')); });
  await p.waitForSelector('#dlg[open] .imp');
  const txt = await p.textContent('#dlg');
  check(/1 new/.test(txt) && /Rec new1/.test(txt), 'dialog lists the new recording');
  check(/1<\/b> already here and identical|1 already here and identical/.test(txt.replace(/\s+/g, ' ')), 'dialog counts the identical recording');
  check(/different video/.test(txt) && /clash/.test(txt), 'dialog warns about the same name with a different video');
  check(/Changed in both places/.test(txt) && await p.isChecked('input[name="c-changed"][value="theirs"]') && await p.isChecked('input[name="c-older"][value="ours"]'), 'changed recordings offered, defaulting to the newer copy');
  await p.screenshot({ path: __dirname + '/fixtures/i1_import.png' });
  await p.click('#impGo');
  await p.waitForFunction(() => !document.querySelector('#dlg').open, null, { timeout: 15000 });
  const r = await p.evaluate(() => window.__res);
  check(r && r.copied === 1 && r.replaced === 1 && r.kept === 1 && r.same === 1 && r.clash === 1 && r.filled === 1 && !r.errors.length, `import result ${JSON.stringify(r)}`);
  const L = await ls();
  check(L.new1 && L.new1['video.webm'] === 3_000_000 && L.new1['frames.json'].count === 1 && L.new1['labels.json'].tracks[0].keyframes.length === 3, 'new recording copied completely');
  const bk = Object.keys(L.changed).find(n => n.startsWith('labels.before-import-'));
  check(L.changed['labels.json'].tracks[0].keyframes.length === 4 && bk && L.changed[bk].tracks[0].keyframes.length === 2, 'chosen imported labels replace ours, with a backup of ours');
  check(L.older['labels.json'].tracks[0].keyframes.length === 5 && !Object.keys(L.older).some(n => n.startsWith('labels.before')), 'kept copy left untouched');
  check(L.clash['video.webm'] === 1000, 'recording with a different video under the same name left untouched');
  check(L.fill['labels.json']?.tracks[0].keyframes.length === 6, 'missing labels file added to an existing recording');
  await p.waitForTimeout(400);
  check(await p.locator('[data-open="new1"]').count() > 0, 'library shows the imported recording');
  check(/Import finished/.test(await p.textContent('#toasts')), `summary toast: ${(await p.textContent('#toasts')).slice(0, 160)}`);

  // importing again changes nothing; choosing a single recording folder works
  await p.evaluate(async () => { window.__res = window.__importFrom(await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('laptop')).getDirectoryHandle('recordings')).getDirectoryHandle('new1')); });
  await p.waitForSelector('#dlg[open] .imp');
  check(/identical/.test(await p.textContent('#dlg')) && await p.isDisabled('#impGo'), 'a single recording folder can be chosen; already imported, nothing to do');
  await p.click('#dlg button[value="cancel"]'); await p.waitForTimeout(100);
  check(await p.evaluate(() => window.__res) === null, 'cancel imports nothing');
  check(!errs.length, `no page errors ${JSON.stringify(errs)}`);
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL CHECKS PASSED');
  process.exit(fails ? 1 : 0);
})();
