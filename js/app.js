import { $, $$, esc, fmtBytes, fmtDur, fmtDate, stamp, slug, toast, confirmDialog, prefs, debounce } from './util.js';
import { store, META_FORMAT, LABELS_FORMAT } from './store.js';
import { putFile } from './memfs.js';
import { demoDialog } from './demo.js';
import { Recorder, PRESETS, mbPerMin, supported, codecSupport } from './recorder.js';
import { solved, centersOnly, applyAlg, randomScramble, validate, remapAlg, orientationText, DEFAULT_ORIENTATION, COLORS, FACES } from './cube.js';
import { orientPicker } from './orient-ui.js';

{ const v = $('#appVer'); v.textContent = v.textContent.startsWith('__') ? 'Version: local copy' : `Version ${v.textContent}`; }
import { initAnnotator, openAnnotator, closeAnnotator, upgradeLabels } from './annotate.js';
import { importFrom, importSummary } from './import.js';
import { addVideoDialog } from './addvideo.js';
import { detectFaces } from './detect.js';
import { showChanges, hasNews } from './changelog.js';

export const LIGHTING = ['Daylight (window)', 'Overhead room light', 'Desk lamp', 'Mixed', 'Dim / evening', 'Backlit (window behind)'];
export const DIRECTION = ['Front', 'Side', 'Above', 'Behind', 'Even / diffuse'];
export const BACKGROUNDS = ['Plain wall', 'Busy room', 'Bookshelf', 'People moving', 'Sticker-colored clothing', 'Outdoors'];
const params = new URLSearchParams(location.search);

/* ---------------- routing ---------------- */
let view = null;
function show(v) {
  if (v === view) return;
  if (view === 'record' && recorder.rec) { toast('Stop the recording first.', 'error'); return; }
  if (view === 'record') recorder.close();
  if (view === 'annotate') closeAnnotator();
  view = v;
  $$('.view').forEach(s => s.hidden = s.id !== 'v-' + v);
  $$('.navbtn').forEach(b => b.dataset.view === v ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (v === 'library') renderLibrary();
  if (v === 'record') enterRecord();
}
export const go = show;
document.addEventListener('click', e => { const g = e.target.closest('[data-go]'); if (g) show(g.dataset.go); });
$$('.navbtn[data-view]').forEach(b => b.onclick = () => show(b.dataset.view));
// the side bar folds to icons (remembered), for a bigger video when annotating
function foldRail(on = !$('#app').classList.contains('rail-min')) {
  $('#app').classList.toggle('rail-min', on); prefs.set('railMin', on);
  const t = $('#railToggle'); t.setAttribute('aria-pressed', on); t.title = on ? 'Show the side bar (\\)' : 'Fold the side bar to icons, for a bigger video (\\)';
  t.querySelector('span').textContent = on ? 'Show side bar' : 'Fold side bar';
  window.dispatchEvent(new Event('resize')); // the annotator's video and timeline fit the new width
}
$('#railToggle').onclick = () => foldRail();
foldRail(!!prefs.get('railMin', false));
document.addEventListener('keydown', e => {
  if (e.key !== '\\' || e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input, textarea, select, [contenteditable]')) return;
  e.preventDefault(); foldRail();
});

/* ---------------- gate ---------------- */
async function boot() {
  if (params.has('try')) { await enterTry(); if (params.has('demo')) { params.delete('demo'); history.replaceState(null, '', location.pathname + '?' + params.toString().replace(/=(&|$)/g, '$1')); openDemo(); } return; }
  const tryBtn = primary => `<button class="btn ${primary ? 'primary' : ''}" id="gTry"><svg><use href="#i-play"/></svg>Try it without a folder</button>`;
  const tryNote = '<div class="note sm"><b>Try it without a folder:</b> open or record a video and try face detection and labeling. Nothing is saved; download the labels to keep them.</div>';
  const demoBtn = '<button class="btn ghost" id="gDemo"><svg><use href="#i-demo"/></svg>Load a demo video</button>';
  const wire = () => { $('#gTry').onclick = () => enterTry(); $('#gDemo').onclick = async () => { await enterTry(); openDemo(); }; };
  if (!supported() || !window.showDirectoryPicker) { // phones, tablets, Safari, Firefox: no dataset folder, but trying works
    $('#gate').hidden = false;
    $('#gateBody').innerHTML = `${tryBtn(true)} ${demoBtn}${tryNote}<div class="note">A dataset folder needs <b>Google Chrome</b> or <b>Microsoft Edge</b> (version 114 or newer) on a computer.</div>`;
    return wire();
  }
  if (params.get('storage') === 'opfs') { await store.useOPFS(); return enter(); }
  const st = await store.restore();
  if (st === 'open') return enter();
  $('#gate').hidden = false;
  $('#gateBody').innerHTML = `
    ${st === 'prompt' ? `<button class="btn primary" id="gReconnect"><svg><use href="#i-folder"/></svg>Reopen “${esc(store.pending.name)}”</button> ` : ''}
    <button class="btn ${st === 'prompt' ? '' : 'primary'}" id="gPick"><svg><use href="#i-folder"/></svg>${st === 'prompt' ? 'Choose another folder' : 'Choose dataset folder'}</button>
    <div class="note">Pick an empty folder for a new dataset, or a folder you used before. The app creates <code>recordings/</code> inside it, one subfolder per video. Your browser will ask for permission to edit files in that folder.</div>
    <div class="gate-or">${tryBtn(false)} ${demoBtn}</div>${tryNote}`;
  wire();
  $('#gPick').onclick = async () => { try { await store.pick(); enter(); } catch (e) { if (e.name !== 'AbortError') toast(e.message, 'error'); } };
  if ($('#gReconnect')) $('#gReconnect').onclick = async () => { if (await store.reconnect()) enter(); else toast('Permission was not granted.', 'error'); };
}
// Try it without a folder: the whole app on a folder in memory (js/memfs.js). Recording needs WebCodecs and
// MediaStreamTrackProcessor (desktop Chrome/Edge, Chrome on Android); elsewhere the phone's camera app records instead.
async function enterTry() {
  await store.useMemory();
  document.body.classList.add('trying'); $('#libMore').open = true; document.body.classList.toggle('no-rec', !supported());
  $('.navbtn[data-view=record]').hidden = !supported();
  $('#switchDs').textContent = 'Use a folder instead'; $('#switchDs').hidden = !window.showDirectoryPicker;
  $('.ds-label').textContent = 'Try mode';
  if (!params.has('try')) { params.set('try', ''); history.replaceState(null, '', location.pathname + '?' + params.toString().replace(/=(&|$)/g, '$1')); }
  enter();
}
window.addEventListener('beforeunload', e => { if (store.memory && library.length) { e.preventDefault(); e.returnValue = ''; } });
function enter() {
  $('#gate').hidden = true; $('#app').hidden = false;
  $('#dsName').textContent = store.name;
  initAnnotator({ onClose: () => show('library'), lists: { lighting: LIGHTING, direction: DIRECTION, background: BACKGROUNDS } });
  show(params.get('view') || 'library');
}
$('#switchDs').onclick = async () => {
  if (recorder.rec) return toast('Stop the recording first.', 'error');
  if (store.memory) {
    if (library.length && !await confirmDialog({ title: 'Leave try mode?', body: 'The videos and labels you made here are not saved and will be gone. Download the labels first (Annotate → Details) to keep them.', ok: 'Leave', danger: true })) return;
    library = []; params.delete('try'); location.href = location.pathname + (params.size ? '?' + params : ''); return;
  }
  try { await store.pick(); $('#dsName').textContent = store.name; view = null; show('library'); toast(`Opened ${store.name}`, 'ok'); } catch (e) { if (e.name !== 'AbortError') toast(e.message, 'error'); }
};

/* ---------------- import ---------------- */
async function runImportFrom(src) {
  try {
    const r = await importFrom(src);
    if (!r) return null;
    toast(importSummary(r), r.errors.length ? 'error' : 'ok');
    if (view === 'library') renderLibrary();
    return r;
  } catch (e) { toast(e.message, 'error'); return null; }
}
window.__importFrom = runImportFrom; // for automated tests
// Bring labels up to date: what newer versions of the app do to labels as they are made, done to every recording here
// (today: corners lined up from the cube's shape). Each changed labels.json is backed up first.
$('#libUpgrade').onclick = async () => {
  if (!await confirmDialog({ title: 'Bring labels up to date', body: 'Checks the labels of every recording in this folder and lines up face corners listed from a different corner (judged from the cube\'s shape; no corner moves). Each labels.json that changes is first copied to labels.backup-<date>.json in its folder. Faces with the wrong name are only listed, for you to fix.', ok: 'Check all recordings' })) return;
  const btn = $('#libUpgrade'); btn.disabled = true; btn.textContent = 'Checking…';
  try {
    const res = await upgradeLabels(await store.list());
    const ch = res.filter(r => r.turned), d = $('#dlg');
    const row = r => `<tr><td>${esc(r.name)}</td><td>${r.skipped ? `<span class="mut">skipped: ${esc(r.skipped)}</span>` : r.turned ? `${r.turned} keyframe${r.turned > 1 ? 's' : ''} lined up (frame${r.frames.length > 1 ? 's' : ''} ${r.frames.slice(0, 10).join(', ')}${r.frames.length > 10 ? ', …' : ''})` : 'up to date'}</td><td>${r.unfit?.length ? `${r.unfit.length} frame${r.unfit.length > 1 ? 's' : ''} still fit no cube: ${r.unfit.slice(0, 8).join(', ')}${r.unfit.length > 8 ? ', …' : ''}` : ''}</td></tr>`;
    d.className = 'wide';
    d.innerHTML = `<form method="dialog"><h3>Labels brought up to date</h3><p>${ch.length ? `${ch.length} of ${res.length} recordings changed (a backup of each is in its folder).` : `All ${res.length} recordings were up to date.`} Frames that still fit no cube have a face with the wrong name, or loose corners: open the recording, the 3D pose panel lists them.</p>
      <table class="bench-t" id="upgradeRes"><thead><tr><th>Recording</th><th>Corners</th><th>Still to check</th></tr></thead><tbody>${res.map(row).join('')}</tbody></table>
      <div class="dlg-actions"><button class="btn primary" value="ok">Close</button></div></form>`;
    d.onclose = () => { d.className = ''; };
    d.showModal(); renderLibrary();
  } catch (e) { toast('Could not update the labels: ' + e.message, 'error'); }
  finally { btn.disabled = false; btn.textContent = 'Bring labels up to date'; }
};
$('#libImport').onclick = async () => {
  let src; try { src = await window.showDirectoryPicker({ id: 'cubecam-import', mode: 'read' }); } catch (e) { if (e.name !== 'AbortError') toast(e.message, 'error'); return; }
  runImportFrom(src);
};

/* ---------------- add a video clip (YouTube or a file): js/addvideo.js ---------------- */
$('#libAddVideo').onclick = () => addVideoDialog({ onAdded: () => renderLibrary() });
// Open a video file (try mode): the file is used as it is (any format the browser plays), frame times estimated
// A demo (js/demo.js) opens the same way, with its name, frame rate, cube state, source and true moves.
const DEMO_LABELS = 'cubecam.demoLabels.';
async function openVideoFile(file, demo = null) {
  if (!file) return;
  if (!/^video\//.test(file.type) && !/\.(mp4|m4v|mov|webm|mkv|ogv)$/i.test(file.name)) return toast('That is not a video file.', 'error');
  toast(`Opening ${demo?.name || file.name}…`);
  try {
    if (!store.memory && demo?.id) { // in a dataset folder: a demo added before is opened, not added again
      const had = (await store.list()).find(r => r.meta.demo === demo.id);
      if (had) { await openRecording(had.id); return toast('This demo is already in your folder: opened it.', 'ok'); }
      if (file.type !== 'video/webm') return toast('Only the built-in clip can be added to a dataset folder; the whole solve opens in try mode.', 'error');
    }
    const info = await probeVideo(file, !demo?.fps), name = demo?.name || file.name.replace(/\.[^.]+$/, ''), id = stamp() + (slug(name) ? '_' + slug(name) : '');
    if (demo?.fps) info.fps = demo.fps;
    const dir = await store.createRecording(id);
    if (store.memory) putFile(dir, 'video.webm', file); else await store.writeBlob(dir, 'video.webm', file);
    if (info.thumb) await store.writeBlob(dir, 'thumb.jpg', info.thumb);
    if (demo?.frames) await store.writeJSON(dir, 'frames.json', demo.frames);
    if (demo?.reference) await store.writeJSON(await dir.getDirectoryHandle('reference', { create: true }), 'moves.json', demo.reference);
    // labels made on a demo are kept in this browser (try mode keeps nothing else) and come back when it is opened again
    let kept = null; try { kept = demo?.id ? JSON.parse(localStorage.getItem(DEMO_LABELS + demo.id) || 'null') : null; } catch { kept = null; }
    await store.writeJSON(dir, 'labels.json', kept ? { ...kept, recording: id } : { format: LABELS_FORMAT, version: 1, recording: id, updated: new Date().toISOString(), cube: demo?.cube || { state: centersOnly(DEFAULT_ORIENTATION), source: 'manual', scramble: null, orientation: DEFAULT_ORIENTATION }, tracks: [] });
    await store.writeJSON(dir, 'meta.json', { ...(demo?.id ? { demo: demo.id } : {}), format: META_FORMAT, version: 1, id, name, created: new Date(demo ? Date.now() : file.lastModified || Date.now()).toISOString(), app: demo ? 'CubeCam Studio (demo)' : 'CubeCam Studio (opened file)',
      video: { width: info.width, height: info.height, fps_nominal: info.fps, duration_s: +info.duration.toFixed(3), size_bytes: file.size, frames: demo?.frames?.count || Math.round(info.duration * info.fps), encoder: demo?.frames ? { codec: 'vp09', container: 'webm' } : { codec: file.type || null, container: file.type || null } },
      camera: { label: demo ? 'Phone (cubed-data-v1)' : 'Video file' }, conditions: demo?.conditions || {}, source: demo?.source || { kind: 'file', title: file.name } });
    await openRecording(id);
    if (view === 'annotate' && kept) toast(`Your earlier labels on this demo are back (${kept.tracks?.reduce((n, t) => n + t.keyframes.length, 0) || 0} keyframes)${store.memory ? '. Details → Forget them starts over' : ', from this browser'}.`, 'ok');
    else if (view === 'annotate') toast(demo?.reference ? `The cube state is the scrambled start. Cube state tab → Load the true moves (${demo.reference.moves.length}) shows the cube's moves; Detect (S) finds the faces.` : 'Press Detect (S, or the scan button) to find the cube’s faces on this frame.', 'ok');
  } catch (e) { toast('Could not open the video: ' + e.message, 'error'); console.error(e); }
}
// size, duration, frame rate (from the frames the player shows for a moment; 30 if that does not work) and a thumbnail
async function probeVideo(file, measureFps = true) {
  const v = document.createElement('video'), url = URL.createObjectURL(file);
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
  try {
    await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = () => rej(new Error('this browser cannot play it')); });
    const out = { width: v.videoWidth, height: v.videoHeight, duration: v.duration || 0, fps: 30, thumb: null };
    if (measureFps && v.requestVideoFrameCallback) {
      const ts = [];
      await new Promise(res => {
        const done = () => { v.pause(); res(); }, tick = (_, m) => { ts.push(m.mediaTime); if (ts.length >= 12) done(); else v.requestVideoFrameCallback(tick); };
        v.requestVideoFrameCallback(tick); v.play().catch(done); setTimeout(done, 1500);
      });
      const d = ts.slice(1).map((t, i) => t - ts[i]).filter(x => x > 0.002).sort((a, b) => a - b);
      if (d.length >= 4) { const f = 1 / d[Math.floor(d.length / 2)]; out.fps = [24, 25, 30, 48, 50, 60, 90, 120, 240].reduce((b, x) => Math.abs(x - f) < Math.abs(b - f) ? x : b, 30); }
    }
    await new Promise(res => { v.onseeked = res; v.currentTime = Math.min(0.5, out.duration / 2); setTimeout(res, 1500); });
    const c = document.createElement('canvas'); c.width = 480; c.height = Math.round(480 * out.height / Math.max(1, out.width));
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    out.thumb = await new Promise(res => c.toBlob(res, 'image/jpeg', 0.82));
    return out;
  } finally { v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); }
}
for (const id of ['libOpenFile', 'libCamFile', 'emptyOpenFile', 'emptyCamFile']) { const i = $('#' + id); if (i) i.onchange = () => { openVideoFile(i.files[0]); i.value = ''; }; }
window.__openVideoFile = openVideoFile; // for automated tests
// Load a demo video (try mode): a real solve from Hugging Face
const openDemo = () => demoDialog({ open: got => openVideoFile(got.file, got), folder: !store.memory });
for (const id of ['libDemo', 'emptyDemo']) { const b = $('#' + id); if (b) b.onclick = openDemo; }

/* ---------------- offline app: service worker, updates, install ---------------- */
// The hosted app caches itself so it opens without internet. A local copy (start scripts) is not cached:
// it is already offline, and caching would hide code changes.
if ('serviceWorker' in navigator && !$('#appVer').textContent.includes('local')) {
  // Reload: hand over to the waiting new version, then reload the page. The new version may already be running here
  // (another window of the app, e.g. the installed app and a browser tab, pressed Reload first): then there is nothing
  // to hand over and a plain reload loads it. Look at the registration when clicked, not when the banner appeared.
  let reloading = false;
  const hadController = !!navigator.serviceWorker.controller;
  const offer = () => { if (navigator.serviceWorker.controller) $('#appUpdate').hidden = false; }; // first install: nothing old is running
  const reload = () => { reloading = true; location.reload(); };
  $('#appReload').onclick = async () => {
    if (recorder.rec) return toast('Stop the recording first.', 'error');
    if (view === 'annotate') { // save pending label edits first
      let err = null;
      try { await Promise.race([closeAnnotator(), new Promise((_, no) => setTimeout(() => no(new Error('saving took too long')), 8000))]); } catch (e) { err = e; }
      if (err && !await confirmDialog({ title: 'Reload anyway?', body: `The labels could not be saved (${err.message}). Reloading now loses the latest changes.`, ok: 'Reload', danger: true })) return;
    }
    const reg = await navigator.serviceWorker.getRegistration().catch(() => null), w = reg?.waiting;
    if (!w) return reload();
    reloading = true; w.postMessage('skipWaiting');
    setTimeout(() => location.reload(), 4000); // if the switch is never reported, reload anyway
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return location.reload();
    // another window switched to the new version: this page still runs the old code, so offer to reload it
    if (hadController) $('#appUpdate').hidden = false;
  });
  if (params.has('signin')) { params.delete('signin'); history.replaceState(null, '', location.pathname + (params.size ? '?' + params : '')); }
  navigator.serviceWorker.register('./sw.js').then(reg => {
    if (reg.waiting) offer();
    reg.addEventListener('updatefound', () => { const w = reg.installing; w?.addEventListener('statechange', () => { if (w.state === 'installed') offer(); }); });
    // behind a login (Cloudflare Access) the app still opens from its cache after the sign-in expires,
    // but updates are redirected to the login page: notice that and offer to sign in again
    const signedIn = async () => { try { const r = await fetch(`./robots.txt?${Date.now()}`, { cache: 'no-store', redirect: 'manual' }); $('#appSignin').hidden = r.type !== 'opaqueredirect'; $('#appSignin a').href = location.pathname + (location.search ? location.search + '&' : '?') + 'signin=1'; } catch { /* offline */ } };
    signedIn();
    setInterval(() => { reg.update().catch(() => {}); signedIn(); }, 30 * 60 * 1000);
    window.__swReg = reg; // for automated tests
    const btn = $('#appCheck'); btn.hidden = false;
    btn.onclick = async () => {
      if (!navigator.onLine) return toast("You're offline. Connect to the internet to check for updates.");
      btn.disabled = true; btn.textContent = 'Checking…';
      try {
        await reg.update();
        if (reg.installing) { toast('Downloading the new version…'); await new Promise(r => { const w = reg.installing; w.addEventListener('statechange', () => { if (w.state !== 'installing') r(); }); }); }
        if (reg.waiting) { offer(); toast('A new version is ready: click Reload.', 'ok'); }
        else toast(`You have the latest version (${$('#appVer').textContent.replace('Version ', '')}).`, 'ok');
      } catch { toast('Could not reach the update server. Try again in a moment.', 'error'); }
      btn.disabled = false; btn.textContent = 'Check for updates';
    };
  }).catch(e => console.warn('Offline mode unavailable:', e));
}
let installEvt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; $('#appInstall').hidden = false; });
window.addEventListener('appinstalled', () => { $('#appInstall').hidden = true; toast('Installed. CubeCam Studio now opens from your apps, also without internet.', 'ok'); });
$('#appInstall').onclick = async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; $('#appInstall').hidden = true; };

/* ---------------- library ---------------- */
let library = [], thumbs = [];
export function summarize(labels) {
  const tracks = labels?.tracks || [];
  const faces = new Set(tracks.filter(t => t.keyframes.length).map(t => t.face));
  let keys = 0, frames = 0;
  for (const t of tracks) {
    keys += t.keyframes.length;
    t.keyframes.forEach((k, i) => { const n = t.keyframes[i + 1]; frames += n && !n.gap ? n.f - k.f : 1; });
  }
  const v = labels?.cube?.state ? validate(labels.cube.state) : null;
  return { tracks: tracks.length, keys, frames, faces, valid: v };
}
async function renderLibrary() {
  $('#libSummary').textContent = 'Loading…';
  thumbs.forEach(u => URL.revokeObjectURL(u)); thumbs = [];
  try { library = await store.list(); } catch (e) { toast('Could not read the dataset folder: ' + e.message, 'error'); library = []; }
  for (const r of library) {
    r.sum = summarize(r.labels);
    const f = await store.file(r.dir, 'thumb.jpg');
    if (f) { r.thumb = URL.createObjectURL(f); thumbs.push(r.thumb); }
  }
  const secs = library.reduce((s, r) => s + (r.meta.video?.duration_s || 0), 0);
  const bytes = library.reduce((s, r) => s + (r.meta.video?.size_bytes || 0), 0);
  const keys = library.reduce((s, r) => s + r.sum.keys, 0), lframes = library.reduce((s, r) => s + r.sum.frames, 0);
  const full = library.filter(r => r.sum.faces.size === 6).length;
  $('#libSummary').textContent = store.memory ? `Try mode: ${library.length ? `${library.length} video${library.length === 1 ? '' : 's'}, ` : ''}nothing is saved` : library.length ? `${library.length} recording${library.length === 1 ? '' : 's'} in ${store.name}` : `Dataset folder: ${store.name}`;
  $('#libStats').hidden = !library.length;
  $('#libStats').innerHTML = [
    [fmtDur(secs), 'of video', `${fmtBytes(bytes)} on disk, ${secs ? fmtBytes(bytes / (secs / 60)) : '–'} per minute`], [keys.toLocaleString(), 'keyframes', `${lframes.toLocaleString()} labeled face-frames`],
    [`${full} of ${library.length}`, 'with all 6 faces labeled'],
  ].map(([b, s, t]) => `<span title="${esc(t || '')}"><b>${esc(b)}</b> ${esc(s)}</span>`).join('');
  const countBy = (key, opts, multi) => {
    const m = Object.fromEntries(opts.map(o => [o, 0]));
    for (const r of library) { const v = r.meta.conditions?.[key]; (multi ? v || [] : [v]).forEach(x => { if (x) m[x] = (m[x] || 0) + 1; }); }
    const max = Math.max(1, ...Object.values(m));
    return Object.entries(m).map(([k, n]) => `<div class="bar-row"><span>${esc(k)}</span><div class="bar"><i style="width:${n / max * 100}%"></i></div><b>${n}</b></div>`).join('');
  };
  const locs = [...new Set(library.map(r => r.meta.conditions?.location).filter(Boolean))];
  $('#libCovWrap').hidden = !library.length;
  $('#libCoverage').innerHTML = `<div><h3>Lighting coverage</h3>${countBy('lighting', LIGHTING)}</div><div><h3>Background coverage</h3>${countBy('background', BACKGROUNDS, true)}</div>
    <div><h3>Light direction</h3>${countBy('light_direction', DIRECTION)}<p class="mut sm" style="margin-top:10px">${locs.length} location${locs.length === 1 ? '' : 's'}${locs.length ? ': ' + esc(locs.slice(0, 6).join(', ')) + (locs.length > 6 ? '…' : '') : ''}</p></div>`;
  const sel = $('#libLight'), cur = sel.value;
  sel.innerHTML = '<option value="">All lighting</option>' + LIGHTING.map(l => `<option ${l === cur ? 'selected' : ''}>${esc(l)}</option>`).join('');
  drawCards();
}
function drawCards() {
  const q = $('#libSearch').value.trim().toLowerCase(), light = $('#libLight').value, status = $('#libStatus').value;
  const list = library.filter(r => {
    const c = r.meta.conditions || {};
    if (light && c.lighting !== light) return false;
    const n = r.sum.faces.size;
    if (status === 'none' && r.sum.keys) return false;
    if (status === 'partial' && (!r.sum.keys || n === 6)) return false;
    if (status === 'full' && n < 6) return false;
    if (q && ![r.id, r.meta.name, c.location, c.cube, c.notes, c.lighting, r.meta.source?.title, r.meta.source?.channel].join(' ').toLowerCase().includes(q)) return false;
    return true;
  });
  $('#libEmpty').hidden = library.length > 0;
  const asList = libView() === 'list';
  $('#libCards').className = 'cards' + (asList ? ' list' : '');
  $$('#libView [data-view]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === libView())));
  $('#libCards').innerHTML = list.map(r => {
    const m = r.meta, c = m.conditions || {}, v = r.sum.valid;
    const st = !v ? '<span class="tag">No state</span>' : v.ok ? '<span class="tag ok">State verified</span>' : v.errors.length ? '<span class="tag bad">State invalid</span>' : `<span class="tag warn">State ${54 - v.unknown}/54</span>`;
    const faces = FACES.split('').map(f => `<i class="${r.sum.faces.has(f) ? 'on' : ''}" style="background:${COLORS[(r.labels?.cube?.state || '')[FACES.indexOf(f) * 9 + 4]]?.hex || COLORS['?'].hex}" title="${f}"></i>`).join('');
    const src = m.source ? `<span class="tag src" title="${esc([m.source.title, m.source.channel].filter(Boolean).join(' · '))}">${m.source.kind === 'url' ? esc(m.source.site || 'Web') : m.source.kind === 'dataset' ? 'Dataset' : 'Video file'}</span>` : '';
    if (asList) return `<article class="rcard rrow" data-id="${esc(r.id)}">
      <button class="rthumb" data-open="${esc(r.id)}" aria-label="Annotate ${esc(m.name || r.id)}">${r.thumb ? `<img src="${r.thumb}" alt="">` : ''}<span class="dur">${fmtDur(m.video?.duration_s)}</span></button>
      <div class="rmain"><div class="rtitle" title="${esc(r.id)}">${esc(m.name || r.id)}</div>
        <div class="rmeta"><span>${fmtDate(m.created)}</span>${[c.lighting, c.location, c.cube].filter(Boolean).map(t => `<span>${esc(t)}</span>`).join('')}${src}${m.video?.dropped_frames ? `<span class="tag warn">${m.video.dropped_frames} dropped</span>` : ''}</div></div>
      <div class="rlab"><span class="tag"><span class="faces6">${faces}</span>${r.sum.keys} keyframes</span>${st}</div>
      <div class="ractions"><button class="btn sm primary" data-open="${esc(r.id)}">Annotate</button><button class="btn sm" data-del="${esc(r.id)}" aria-label="Delete ${esc(r.id)}" title="Delete"><svg><use href="#i-trash"/></svg></button></div></article>`;
    return `<article class="rcard" data-id="${esc(r.id)}">
      <button class="rthumb" data-open="${esc(r.id)}" aria-label="Annotate ${esc(m.name || r.id)}">${r.thumb ? `<img src="${r.thumb}" alt="">` : ''}<span class="dur">${fmtDur(m.video?.duration_s)}</span></button>
      <div class="rbody">
        <div class="rtitle" title="${esc(r.id)}">${esc(m.name || r.id)}</div>
        <div class="rmeta"><span>${fmtDate(m.created)}</span><span>${fmtBytes(m.video?.size_bytes)}</span><span>${m.video ? `${m.video.width}×${m.video.height}` : ''}</span></div>
        <div class="rtags">${m.source ? `<span class="tag src" title="${esc([m.source.title, m.source.channel].filter(Boolean).join(' · '))}">${m.source.kind === 'url' ? esc(m.source.site || 'Web') : m.source.kind === 'dataset' ? 'Dataset' : 'Video file'}</span>` : ''}${[c.lighting, c.location, c.cube].filter(Boolean).map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div>
        <div class="rtags">${st}<span class="tag"><span class="faces6">${faces}</span>${r.sum.keys} keyframes</span>${m.video?.dropped_frames ? `<span class="tag warn">${m.video.dropped_frames} dropped</span>` : ''}</div>
        <div class="ractions"><button class="btn sm primary" data-open="${esc(r.id)}">Annotate</button><button class="btn sm" data-del="${esc(r.id)}" aria-label="Delete ${esc(r.id)}"><svg><use href="#i-trash"/></svg></button></div>
      </div></article>`;
  }).join('') || (library.length ? '<p class="mut">No recordings match the filters.</p>' : '');
}
['#libSearch', '#libLight', '#libStatus'].forEach(s => $(s).addEventListener('input', drawCards));
const libView = () => prefs.get('libView', 'list');
$('#libView').onclick = e => { const b = e.target.closest('[data-view]'); if (!b) return; prefs.set('libView', b.dataset.view); drawCards(); };
// the More menu: closes after a choice or a click elsewhere; in try mode its few buttons show in the row instead
$('#libMore').addEventListener('click', e => { if (e.target.closest('.menu-pop .btn') && !document.body.classList.contains('trying')) $('#libMore').open = false; });
document.addEventListener('click', e => { const m = $('#libMore'); if (m?.open && !document.body.classList.contains('trying') && !m.contains(e.target)) m.open = false; });
$('#libCards').onclick = async e => {
  const o = e.target.closest('[data-open]'), d = e.target.closest('[data-del]');
  if (o) openRecording(o.dataset.open);
  if (d) {
    const r = library.find(x => x.id === d.dataset.del);
    if (await confirmDialog({ title: 'Delete recording?', body: `“${r.meta.name || r.id}” (${fmtBytes(r.meta.video?.size_bytes)}) and its labels will be permanently deleted from the dataset folder.`, ok: 'Delete', danger: true })) {
      try { await store.remove(r.id); toast('Recording deleted.', 'ok'); renderLibrary(); } catch (err) { toast('Delete failed: ' + err.message, 'error'); }
    }
  }
};
async function openRecording(id) {
  if (view === 'record' && recorder.rec) return toast('Stop the recording first.', 'error');
  if (view === 'record') recorder.close();
  try {
    const dir = await store.dir(id);
    view = 'annotate';
    $$('.view').forEach(s => s.hidden = s.id !== 'v-annotate');
    $$('.navbtn').forEach(b => b.dataset.view === 'annotate' ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
    $('.navbtn[data-view=annotate]').disabled = false;
    await openAnnotator({ id, dir });
  } catch (e) { toast('Could not open recording: ' + e.message, 'error'); console.error(e); show('library'); }
}
export { openRecording };

/* ---------------- record ---------------- */
const recorder = new Recorder($('#recVideo'));
let codecs = null, camReady = false, locked = false, orient = null;
const form = {
  get: () => ({
    cam: $('#fCam').value, preset: $('#fPreset').value, codec: $('#fCodec').value, audio: $('#fAudio').checked,
    cube: $('#fCube').value.trim(), state: $('input[name=fState]:checked').value, scramble: $('#fScramble').value.trim(),
    lighting: $('#fLight').value, dir: $('#fDir').value, location: $('#fLoc').value.trim(), background: $$('#fBg .chip[aria-pressed=true]').map(c => c.dataset.v),
    name: $('#fName').value.trim(), notes: $('#fNotes').value.trim(), mirror: $('#mirror').checked, orient: orient ? orient.get() : DEFAULT_ORIENTATION,
  }),
};
function setupForm() {
  $('#fPreset').innerHTML = Object.entries(PRESETS).map(([k, p]) => `<option value="${k}">${p.label}: ${p.h}p ${p.fps} fps</option>`).join('');
  $('#fLight').innerHTML = LIGHTING.map(l => `<option>${esc(l)}</option>`).join('');
  $('#fDir').innerHTML = DIRECTION.map(l => `<option>${esc(l)}</option>`).join('');
  $('#fBg').innerHTML = BACKGROUNDS.map(b => `<button type="button" class="chip" aria-pressed="false" data-v="${esc(b)}">${esc(b)}</button>`).join('');
  $('#fBg').onclick = e => { const c = e.target.closest('.chip'); if (c) { c.setAttribute('aria-pressed', c.getAttribute('aria-pressed') !== 'true'); savePrefs(); } };
  const p = prefs.get('recForm', {});
  if (p.preset) $('#fPreset').value = p.preset;
  $('#fAudio').checked = !!p.audio; $('#fCube').value = p.cube || ''; $('#fLight').value = p.lighting || LIGHTING[0]; $('#fDir').value = p.dir || DIRECTION[0];
  $('#fLoc').value = p.location || ''; $('#mirror').checked = p.mirror !== false;
  (p.background || []).forEach(b => { const c = $(`#fBg .chip[data-v="${CSS.escape(b)}"]`); if (c) c.setAttribute('aria-pressed', 'true'); });
  const st = $(`input[name=fState][value=${p.state || 'solved'}]`); if (st) st.checked = true;
  let o0 = DEFAULT_ORIENTATION; try { if (p.orient) { solved(p.orient); o0 = p.orient; } } catch { /* invalid saved value */ }
  orient = orientPicker($('#fOrient'), o0, (o, old) => {
    const t = $('#fScramble').value.trim();
    if (t) try { $('#fScramble').value = remapAlg(t, old, o); } catch { /* leave invalid text alone */ }
    checkScramble(); savePrefs();
  });
  $('#cubeList').innerHTML = (prefs.get('cubes', [])).map(c => `<option value="${esc(c)}">`).join('');
  $('#locList').innerHTML = (prefs.get('locations', [])).map(c => `<option value="${esc(c)}">`).join('');
  syncState();
}
const savePrefs = debounce(() => { const f = form.get(); delete f.name; delete f.notes; delete f.scramble; prefs.set('recForm', f); updateEstimate(); }, 200);
function syncState() {
  const s = $('input[name=fState]:checked').value;
  $('#scrambleBox').hidden = s !== 'scramble';
  $('#stateHint').textContent = s === 'unknown' ? 'You can enter the sticker colors later while labeling (Cube state tab).' : 'With a known state, every visible sticker can be labeled from the face corners alone.';
  if (s === 'scramble' && !$('#fScramble').value.trim()) $('#fScramble').value = randomScramble();
  checkScramble();
}
function checkScramble() {
  const m = $('#scrambleMsg'), pv = $('#scrPreview');
  if ($('input[name=fState]:checked').value !== 'scramble') return true;
  try {
    const o = orient.get(), alg = $('#fScramble').value, st = applyAlg(solved(o), alg);
    m.textContent = `Apply it with ${orientationText(o)}.`; m.style.color = '';
    pv.hidden = !alg.trim();
    if (alg.trim()) {
      const face = (f, name, note) => `<figure><div class="mini3">${[...st.slice(f * 9, f * 9 + 9)].map(c => `<i style="background:${COLORS[c].hex}" title="${COLORS[c].name}"></i>`).join('')}</div><figcaption>${name}<br><span>${note}</span></figcaption></figure>`;
      pv.innerHTML = `<p>Check your cube after scrambling, still holding it with ${esc(orientationText(o))}:</p>`
        + face(0, 'Top', 'front edge at the bottom') + face(2, 'Front', 'top edge at the top') + face(1, 'Right', 'top edge at the top');
    }
    return true;
  } catch (e) { m.textContent = e.message; m.style.color = 'var(--bad)'; pv.hidden = true; return false; }
}
$('#recForm').addEventListener('input', e => { if (e.target.name === 'fState') syncState(); if (e.target.id === 'fScramble') checkScramble(); savePrefs(); });
$('#genScramble').onclick = () => { $('#fScramble').value = randomScramble(); checkScramble(); };
$('#mirror').onchange = () => { $('#recStage').classList.toggle('mirror', $('#mirror').checked); savePrefs(); };
$('#fPreset').addEventListener('change', () => openCamera());
$('#fCam').addEventListener('change', () => openCamera());
$('#fAudio').addEventListener('change', () => openCamera());
function updateEstimate() {
  const f = form.get(); if (!f.codec) return;
  const mb = mbPerMin(f.preset, f.codec, f.audio);
  $('#fEstimate').textContent = `About ${mb.toFixed(1)} MB per minute, so a 40 s video is about ${(mb * 40 / 60).toFixed(1)} MB. Keyframe every second for exact seeking.`;
  const s = recorder.settings();
  $('#recInfo').textContent = s ? `${s.width}×${s.height} · ${Math.round(s.frameRate || 0)} fps · ${f.codec.toUpperCase()} · ≈${mb.toFixed(1)} MB/min` : '–';
}
let formReady = false;
async function enterRecord() {
  $('#afterRec').hidden = true;
  if (!formReady) { setupForm(); formReady = true; }
  if (!codecs) {
    codecs = await codecSupport();
    $('#fCodec').innerHTML = [codecs.vp9 && '<option value="vp9">VP9 (recommended)</option>', codecs.av1 && '<option value="av1">AV1 (≈30% smaller, more CPU)</option>'].filter(Boolean).join('');
    const pc = prefs.get('recForm', {}).codec; if (pc && codecs[pc]) $('#fCodec').value = pc;
    if (!codecs.vp9 && !codecs.av1) { $('#recMsg').textContent = 'This browser cannot encode VP9 or AV1 video.'; return; }
  }
  $('#recStage').classList.toggle('mirror', $('#mirror').checked);
  $('#liveDetect').checked = live.on = prefs.get('liveDetect', store.memory);
  await openCamera(); liveLoop();
}
async function openCamera() {
  if (view !== 'record' || recorder.rec) return;
  camReady = false; $('#recBtn').disabled = true; $('#lockBtn').disabled = true; locked = false; $('#lockBtn').textContent = 'Lock exposure';
  $('#recMsg').hidden = false; $('#recMsg').textContent = 'Starting camera…';
  const f = form.get();
  try {
    await recorder.open({ deviceId: f.cam, preset: f.preset, audio: f.audio });
    const cams = await recorder.cameras(), curLabel = recorder.settings()?.label;
    $('#fCam').innerHTML = cams.map(c => `<option value="${esc(c.id)}" ${c.label === curLabel ? 'selected' : ''}>${esc(c.label)}</option>`).join('');
    $('#recMsg').hidden = true; camReady = true; $('#recBtn').disabled = false; $('#lockBtn').disabled = false;
    $('#recLock').textContent = 'Exposure and white balance: automatic';
    updateEstimate();
  } catch (e) {
    $('#recMsg').innerHTML = `<div><b>Camera unavailable</b><br>${esc(e.message || e.name)}<br><button class="btn sm" id="retryCam" style="margin-top:10px">Try again</button></div>`;
    $('#retryCam').onclick = openCamera;
  }
}
$('#lockBtn').onclick = async () => {
  locked = !locked;
  const r = await recorder.lockAuto(locked);
  $('#lockBtn').textContent = locked ? 'Unlock exposure' : 'Lock exposure';
  $('#recLock').textContent = `White balance: ${r.wb} · Exposure: ${r.exp}`;
};
$('#recBtn').onclick = () => recorder.rec ? stopRec() : startRec();
document.addEventListener('keydown', e => {
  if (view !== 'record' || e.code !== 'Space' || e.target.closest('input, textarea, select, button')) return;
  e.preventDefault(); if (camReady) recorder.rec ? stopRec() : startRec();
});
window.addEventListener('beforeunload', e => { if (recorder.rec) { e.preventDefault(); e.returnValue = ''; } });

let recCtx = null;
async function startRec() {
  if (!checkScramble()) return toast('Fix the scramble first.', 'error');
  const f = form.get();
  const id = stamp() + (f.name ? '_' + slug(f.name) : '');
  try {
    const dir = await store.createRecording(id);
    const s = recorder.settings();
    recCtx = { id, dir, f, created: new Date().toISOString(), camera: { label: s.label, width: s.width, height: s.height, frame_rate: s.frameRate, white_balance: s.whiteBalanceMode || null, exposure: s.exposureMode || null } };
    await recorder.start({
      dir, preset: f.preset, codec: f.codec, audio: f.audio,
      onStats: st => { $('#hudTime').textContent = fmtDur(st.seconds); $('#hudSize').textContent = fmtBytes(st.bytes); $('#hudDrop').textContent = st.dropped ? `${st.dropped} dropped` : ''; },
      onError: e => { toast('Recording error: ' + e.message + '. Saving what was recorded.', 'error'); stopRec(); },
    });
    $('#recBtn').classList.add('on'); $('#recBtnTxt').textContent = 'Stop'; $('#hud').hidden = false; $('#recStage').classList.add('recording');
    $$('#recForm select, #recForm input#fAudio').forEach(x => x.disabled = true);
    $('#afterRec').hidden = true;
  } catch (e) { toast('Could not start recording: ' + e.message, 'error'); console.error(e); }
}
let stopping = false;
async function stopRec() {
  if (stopping || !recorder.rec) return; stopping = true;
  $('#recBtn').disabled = true; $('#recBtnTxt').textContent = 'Saving…';
  try {
    const v = await recorder.stop(), { id, dir, f, created, camera } = recCtx;
    const lockInfo = $('#recLock').textContent;
    const meta = {
      format: META_FORMAT, version: 1, id, name: f.name || null, created, app: 'CubeCam Studio 1.0',
      video: v, camera: { ...camera, auto_adjust: lockInfo },
      conditions: { lighting: f.lighting, light_direction: f.dir, location: f.location || null, background: f.background, cube: f.cube || null, notes: f.notes || null },
      protocol_checked: $$('#protocol input').map(x => x.checked),
    };
    await store.writeJSON(dir, 'meta.json', meta);
    const state = f.state === 'solved' ? solved(f.orient) : f.state === 'scramble' ? applyAlg(solved(f.orient), f.scramble) : centersOnly(f.orient);
    await store.writeJSON(dir, 'labels.json', {
      format: LABELS_FORMAT, version: 1, recording: id, updated: new Date().toISOString(),
      cube: { state, source: f.state === 'unknown' ? 'manual' : f.state, scramble: f.state === 'scramble' ? f.scramble : null, orientation: f.orient },
      tracks: [],
    });
    if (f.cube) prefs.set('cubes', [f.cube, ...prefs.get('cubes', []).filter(x => x !== f.cube)].slice(0, 12));
    if (f.location) prefs.set('locations', [f.location, ...prefs.get('locations', []).filter(x => x !== f.location)].slice(0, 12));
    setupLists();
    const th = await store.file(dir, 'thumb.jpg'), url = th ? URL.createObjectURL(th) : '';
    $('#afterRec').hidden = false;
    $('#afterRec').innerHTML = `${url ? `<img src="${url}" alt="">` : ''}<div style="flex:1"><h3 style="margin:0 0 4px">Saved ${esc(id)}</h3><div class="mut">${fmtDur(v.duration_s)} · ${v.frames} frames · ${fmtBytes(v.size_bytes)}${v.dropped_frames ? ` · <span style="color:var(--warn)">${v.dropped_frames} frames dropped (try Compact quality or VP9)</span>` : ''}</div></div>
      <button class="btn primary" id="annNow">Annotate now</button><button class="btn" id="recAgain">Record another</button>`;
    $('#annNow').onclick = () => openRecording(id);
    $('#recAgain').onclick = () => { $('#afterRec').hidden = true; $('#fName').value = ''; $('#fNotes').value = ''; if ($('input[name=fState]:checked').value === 'scramble') $('#fScramble').value = randomScramble(); };
    toast(`Saved ${fmtDur(v.duration_s)} video (${fmtBytes(v.size_bytes)}).`, 'ok');
    window.__lastRecording = id;
  } catch (e) { toast('Saving failed: ' + e.message, 'error'); console.error(e); }
  $('#recBtn').classList.remove('on'); $('#recBtnTxt').textContent = 'Record'; $('#recBtn').disabled = false; $('#hud').hidden = true; $('#recStage').classList.remove('recording');
  $$('#recForm select, #recForm input#fAudio').forEach(x => x.disabled = false);
  stopping = false;
}
/* ---------------- live detection on the camera preview ---------------- */
// Runs the face detector (js/detect.js) on the preview a few times a second and outlines the faces it finds, with
// their center color. Only drawn, never saved.
const live = { on: false, busy: false, timer: null, cv: document.createElement('canvas'), n: 0, ms: 0 };
function liveLoop() {
  clearTimeout(live.timer);
  if (!live.on || view !== 'record') { $('#recDetect').hidden = true; return; }
  live.timer = setTimeout(liveLoop, 120);
  const v = $('#recVideo'), out = $('#recDetect');
  if (live.busy || !v.videoWidth || v.readyState < 2) return;
  live.busy = true;
  try {
    const t0 = performance.now(), sc = Math.min(1, 480 / v.videoWidth), w = Math.round(v.videoWidth * sc), h = Math.round(v.videoHeight * sc);
    live.cv.width = w; live.cv.height = h; const g = live.cv.getContext('2d', { willReadFrequently: true }); g.drawImage(v, 0, 0, w, h);
    const found = detectFaces(g.getImageData(0, 0, w, h).data, w, h);
    live.ms = live.ms ? live.ms * 0.8 + (performance.now() - t0) * 0.2 : performance.now() - t0;
    // the overlay covers the stage; the video is letterboxed inside it (object-fit: contain)
    const r = out.getBoundingClientRect(), dpr = devicePixelRatio || 1; out.width = Math.round(r.width * dpr); out.height = Math.round(r.height * dpr); out.hidden = false;
    const k = Math.min(out.width / w, out.height / h), ox = (out.width - w * k) / 2, oy = (out.height - h * k) / 2, c = out.getContext('2d');
    c.clearRect(0, 0, out.width, out.height); c.lineWidth = 3 * dpr; c.lineJoin = 'round';
    for (const d of found) {
      const col = COLORS[d.cells?.[4]]?.hex || '#5b8cff';
      c.strokeStyle = '#000'; c.lineWidth = 5 * dpr; c.beginPath(); d.corners.forEach(([x, y], i) => i ? c.lineTo(ox + x * k, oy + y * k) : c.moveTo(ox + x * k, oy + y * k)); c.closePath(); c.stroke();
      c.strokeStyle = col; c.lineWidth = 3 * dpr; c.stroke();
    }
    $('#recInfo').dataset.live = `${found.length} face${found.length === 1 ? '' : 's'} · ${Math.round(live.ms)} ms`;
    $('#liveInfo').textContent = `Live detection: ${$('#recInfo').dataset.live}`;
  } catch (e) { console.warn(e); } finally { live.busy = false; }
}
$('#liveDetect').onchange = () => { live.on = $('#liveDetect').checked; prefs.set('liveDetect', live.on); $('#liveInfo').textContent = ''; liveLoop(); };
window.__liveDetect = () => $('#recInfo').dataset.live || ''; // for automated tests
function setupLists() {
  $('#cubeList').innerHTML = (prefs.get('cubes', [])).map(c => `<option value="${esc(c)}">`).join('');
  $('#locList').innerHTML = (prefs.get('locations', [])).map(c => `<option value="${esc(c)}">`).join('');
}

boot();

// What's new: a dot on the button until the newest change has been looked at
{ const b = $('#appNews'), dot = b.querySelector('.news-dot'); dot.hidden = !hasNews(); b.onclick = () => { showChanges($('#dlg')); dot.hidden = true; }; }
