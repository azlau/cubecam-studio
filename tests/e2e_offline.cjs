// Installable, offline app: built site (as deployed) is cached by the service worker, opens without network,
// and offers a reload when a new version is deployed. Serves the build itself on port 8766.
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
let fails = 0; const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'cubecam-site-'));
const build = v => execFileSync(path.join(__dirname, '..', 'build.sh'), [OUT, v]);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
let requests = 0, locked = false, navs = 0; // locked: pretend a login (Cloudflare Access) sits in front of the site
const srv = http.createServer((q, r) => {
  requests++;
  if (q.headers['sec-fetch-mode'] === 'navigate') navs++;
  if (locked) { r.writeHead(302, { Location: 'http://localhost:8767/login' }); return r.end(); }
  let f = path.join(OUT, decodeURIComponent(new URL(q.url, 'http://x').pathname)); if (f.endsWith('/')) f += 'index.html';
  fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'max-age=600' }); r.end(d); });
});
(async () => {
  build('aaa1111'); await new Promise(r => srv.listen(8766, '127.0.0.1', r));
  const b = await chromium.launch(), ctx = await b.newContext({ viewport: { width: 1280, height: 800 } }), p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('http://127.0.0.1:8766/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  check((await p.textContent('#appVer')).includes('aaa1111'), 'built version shown');
  await p.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 10000 });
  const cached = await p.evaluate(async () => { const c = await caches.open('cubecam-aaa1111'); return (await c.keys()).map(r => new URL(r.url).pathname + new URL(r.url).search); });
  check(cached.length >= 16 && cached.some(u => u.includes('detect.js?v=aaa1111')) && cached.some(u => u.includes('import.js?v=aaa1111')), `app cached for offline use (${cached.length} files)`);
  const mods = fs.readdirSync(path.join(__dirname, '../js')).filter(f => f.endsWith('.js'));
  const missing = mods.filter(m => !cached.some(u => u.startsWith('/js/' + m + '?v=')));
  check(!missing.length, `every module is in the offline cache (missing: ${missing.join(', ') || 'none'})`);
  const cdp = await ctx.newCDPSession(p);
  const inst = await cdp.send('Page.getInstallabilityErrors');
  check(!inst.installabilityErrors.length, `installable: ${JSON.stringify(inst.installabilityErrors)}`);
  const man = await cdp.send('Page.getAppManifest');
  check(!man.errors.length, `manifest has no errors ${JSON.stringify(man.errors)}`);
  check(await p.isHidden('#appUpdate'), 'no update banner on first install');
  check(await p.isVisible('#appCheck'), 'Check for updates button shown');

  check(await p.isHidden('#appSignin'), 'no sign-in prompt while signed in');
  // ---- sign-in expired ----
  locked = true;
  await p.reload(); await p.waitForSelector('#v-library:not([hidden])');
  await p.waitForSelector('#appSignin:not([hidden])', { timeout: 5000 }).catch(() => {});
  check(await p.isVisible('#appSignin') && !errs.length, 'app still opens when the sign-in expired, and asks to sign in again');
  locked = false; navs = 0;
  await Promise.all([p.waitForNavigation(), p.click('#appSignin a')]); await p.waitForSelector('#v-library:not([hidden])');
  await p.waitForTimeout(500);
  check(navs === 1 && await p.isHidden('#appSignin') && !(new URL(p.url())).searchParams.has('signin'), `Sign in loads the page from the network (${navs} request), then the prompt goes away`);
  // ---- offline ----
  await ctx.setOffline(true);
  await p.reload(); await p.waitForSelector('#v-library:not([hidden])', { timeout: 10000 });
  check((await p.textContent('#appVer')).includes('aaa1111') && !errs.length, `opens offline (errors: ${JSON.stringify(errs)})`);
  await p.goto('http://127.0.0.1:8766/?storage=opfs&view=record').catch(() => {});
  await p.waitForSelector('#app:not([hidden])', { timeout: 10000 });
  check(!errs.length, 'other app URLs open offline too');
  // the cube tracker's worker loads offline: its own imports (no import map in a worker) come from this version's cache
  const wk = await p.evaluate(() => new Promise(res => {
    const w = new Worker(new URL('./js/cubeworker.js?v=aaa1111', location.href), { type: 'module' }), img = new Uint8ClampedArray(64 * 48 * 4).fill(128);
    w.onmessage = e => res(e.data.r?.status || e.data.error); w.onerror = e => res('error: ' + (e.message || 'load'));
    w.postMessage({ type: 'init', opts: {} }); w.postMessage({ type: 'step', id: 1, buf: img.buffer, w: 64, h: 48, args: { state: 'WWWWWWWWWRRRRRRRRRGGGGGGGGGYYYYYYYYYOOOOOOOOOBBBBBBBBB' } }, [img.buffer]);
    setTimeout(() => res('timeout'), 8000);
  }));
  check(wk === 'lost', `the cube tracker's worker runs offline (answered: ${wk})`);
  await ctx.setOffline(false);

  // ---- update ----
  await p.goto('http://127.0.0.1:8766/?storage=opfs'); await p.waitForSelector('#v-library:not([hidden])');
  await p.click('#appCheck'); await p.waitForTimeout(800);
  check(/latest version \(aaa1111\)/.test(await p.textContent('#toasts')) && await p.isHidden('#appUpdate'), 'Check for updates: says when the app is up to date');
  // a second window (the installed app and a browser tab, say), with a recording open in the annotator
  const q = await ctx.newPage(); q.on('pageerror', e => errs.push(e.message));
  await q.goto('http://127.0.0.1:8766/?try&demo'); await q.waitForSelector('dialog.demo-dlg[open]');
  await q.click('dialog.demo-dlg [data-demo=clip]'); await q.waitForFunction(() => window.__ann, null, { timeout: 20000 });
  build('bbb2222');
  await p.click('#appCheck');
  await p.waitForSelector('#appUpdate:not([hidden])', { timeout: 15000 });
  check((await p.textContent('#appVer')).includes('aaa1111'), 'new version waits: the running page keeps its version');
  await Promise.all([p.waitForNavigation({ timeout: 15000 }), p.click('#appReload')]);
  await p.waitForSelector('#v-library:not([hidden])');
  check((await p.textContent('#appVer')).includes('bbb2222'), 'Reload switches to the new version');
  // the other window: the new version is already running there under it; its Reload still has to reload the page
  await q.waitForSelector('#appUpdate:not([hidden])', { timeout: 15000 });
  const qnav = await Promise.all([q.waitForNavigation({ timeout: 8000 }).then(() => true).catch(() => false), q.click('#appReload')]);
  await q.waitForSelector('#appVer', { timeout: 5000 }).catch(() => {});
  check(qnav[0] && (await q.textContent('#appVer')).includes('bbb2222'), 'Reload in a second window (annotator open) after the update was applied in the first one also switches it');
  const keys = await p.evaluate(() => caches.keys());
  check(keys.length === 1 && keys[0] === 'cubecam-bbb2222', `old version's cache removed: ${keys}`);
  check(!errs.length, `no page errors ${JSON.stringify(errs)}`);
  await b.close(); srv.close(); fs.rmSync(OUT, { recursive: true, force: true });
  console.log(fails ? `${fails} FAILED` : 'ALL CHECKS PASSED');
  process.exit(fails ? 1 : 0);
})();
