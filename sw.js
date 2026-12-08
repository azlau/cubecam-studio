// Offline support: keeps one complete copy of the app per version, so it opens without internet.
// The deploy workflow replaces __VERSION__ with the commit; a new commit means a new cache. The new version
// waits until the page asks it to take over ("Reload" in the app), so a running session never mixes versions.
// Recordings and labels are never cached here: they live in the dataset folder.
const VERSION = '__VERSION__', CACHE = 'cubecam-' + VERSION, V = '?v=' + VERSION;
const MODULES = ['addvideo', 'anchors', 'annotate', 'app', 'bench', 'changelog', 'clip', 'colors', 'cube', 'cube3d', 'cubefit', 'cuberun', 'cubeworker', 'demo', 'detect', 'framesrc', 'grid', 'import', 'memfs', 'orient-ui', 'pose', 'recorder', 'store', 'tracker', 'trackrun', 'turnfit', 'util'];
const FILES = ['./index.html', './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png', './css/app.css' + V,
  ...MODULES.map(m => `./js/${m}.js${V}`), './vendor/webm-muxer.mjs' + V];

self.addEventListener('install', e => {
  // bypass the HTTP cache so every file is from this very version
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('cubecam-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('message', e => { if (e.data === 'skipWaiting') self.skipWaiting(); });
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  // ?signin: go to the network, so a login page in front of the site (Cloudflare Access) can show
  if (req.mode === 'navigate' && url.searchParams.has('signin')) { e.respondWith(fetch(req).catch(() => caches.open(CACHE).then(c => c.match('./index.html')))); return; }
  if (req.mode === 'navigate') { // the app page, whatever the query (?storage=…, ?view=…)
    e.respondWith(caches.open(CACHE).then(c => c.match('./index.html')).then(r => r || fetch(req)));
    return;
  }
  // a module imported inside a worker (no import map there) asks for js/x.js without the version: this version's copy
  const ver = /\/js\/[^/]+\.js$/.test(url.pathname) && !url.searchParams.has('v') ? url.pathname.slice(url.pathname.lastIndexOf('/js/') + 1) + V : null;
  e.respondWith(caches.open(CACHE).then(c => c.match(req).then(r => r || (ver ? c.match('./' + ver) : null))).then(r => r || fetch(req)));
});
