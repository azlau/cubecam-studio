// "Add video" dialog: adds part of a YouTube video (or a video file) to the dataset as a recording.
// Capture here: the clip plays in this page and the browser records that part of its own tab (js/clip.js).
// Download with the script: tools/add_video.py fetches the original video with yt-dlp (best quality); the dialog
// writes the command.
import { $, esc, toast, prefs } from './util.js';
import { store } from './store.js';
import { canCapture, tabStream, recordClip } from './clip.js';

/* ---------- command for tools/add_video.py ---------- */
const shq = (s, win) => win ? `"${String(s).replace(/"/g, '\\"')}"` : `'${String(s).replace(/'/g, `'\\''`)}'`;
export function addVideoCommand({ src, start, end, name, license, dataset }, win = false) {
  const py = win ? 'python' : 'python3', tool = win ? 'add_video.py' : './add_video.py';
  return [py, tool, shq(src || 'URL', win), start && `--start ${shq(start, win)}`, end && `--end ${shq(end, win)}`,
    name && `--name ${shq(name, win)}`, license && `--license ${shq(license, win)}`, `--dataset ${shq(dataset || 'PATH/TO/DATASET', win)}`].filter(Boolean).join(' ');
}

/* ---------- times and links ---------- */
export function parseTime(s) {
  s = String(s ?? '').trim(); if (!s) return null;
  if (!/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(s)) return NaN;
  return s.split(':').reduce((v, p) => v * 60 + parseFloat(p), 0);
}
export const fmtTime = t => { if (t == null || isNaN(t)) return ''; const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s < 10 ? '0' : ''}${(Math.round(s * 10) / 10).toString()}`; };
export function youTubeId(url) {
  try {
    const u = new URL(url.trim()), h = u.hostname.replace(/^(www|m|music)\./, '');
    let id = null;
    if (h === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
    else if (h === 'youtube.com' || h === 'youtube-nocookie.com') id = u.searchParams.get('v') || (u.pathname.match(/^\/(shorts|embed|live|v)\/([^/?#]+)/) || [])[2];
    if (!id || !/^[\w-]{6,20}$/.test(id)) return null;
    const t = u.searchParams.get('t') || u.searchParams.get('start');
    const ts = t ? (/^\d+$/.test(t) ? +t : ((m => m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : null)(t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/)))) : null;
    return { id, t: ts };
  } catch { return null; }
}

/* ---------- players: the same small interface for YouTube and for a <video> ---------- */
let ytReady = null;
function loadYT() {
  if (window.YT?.Player) return Promise.resolve();
  return ytReady ||= new Promise((res, rej) => {
    const prev = window.onYouTubeIframeAPIReady; window.onYouTubeIframeAPIReady = () => { prev?.(); res(); };
    const s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api'; s.onerror = () => { ytReady = null; rej(new Error('Could not load the YouTube player. Are you online?')); };
    document.head.append(s);
    setTimeout(() => { if (!window.YT?.Player) { ytReady = null; rej(new Error('The YouTube player did not load. Are you online?')); } }, 20000);
  });
}
class YTPlayer {
  static async create(host, id, start) {
    await loadYT();
    const p = new YTPlayer(); p.kind = 'youtube'; p.videoId = id;
    const div = document.createElement('div'); host.append(div);
    await new Promise((res, rej) => {
      p.yt = new YT.Player(div, { videoId: id, width: '100%', height: '100%',
        playerVars: { start: Math.floor(start || 0), rel: 0, modestbranding: 1, playsinline: 1, iv_load_policy: 3, cc_load_policy: 0, fs: 0, disablekb: 0 },
        events: { onReady: res, onError: e => rej(new Error({ 2: 'That is not a valid YouTube link.', 100: 'The video was not found (removed or private).', 101: 'The owner does not allow this video to be played on other sites.', 150: 'The owner does not allow this video to be played on other sites.' }[e.data] || `YouTube error ${e.data}.`)) } });
    });
    p.el = p.yt.getIframe();
    return p;
  }
  get time() { return this.yt.getCurrentTime() || 0; }
  get duration() { return this.yt.getDuration() || 0; }
  get playing() { return this.yt.getPlayerState() === 1; }
  get ended() { return this.yt.getPlayerState() === 0; }
  seek(t) { this.yt.seekTo(t, true); } play() { this.yt.playVideo(); } pause() { this.yt.pauseVideo(); } mute() { this.yt.mute(); }
  info() { const d = this.yt.getVideoData?.() || {}; return { title: d.title || null, channel: d.author || null }; }
  destroy() { try { this.yt.destroy(); } catch { /* gone */ } }
}
class VideoPlayer {
  static async create(host, url, title) {
    const p = new VideoPlayer(); p.kind = 'file'; p.title = title;
    const v = p.el = document.createElement('video'); v.controls = true; v.playsInline = true; v.preload = 'auto'; v.crossOrigin = 'anonymous'; v.src = url;
    host.append(v);
    await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = () => rej(new Error('This video cannot be played in the browser.')); });
    return p;
  }
  get time() { return this.el.currentTime; } get duration() { return this.el.duration || 0; }
  get playing() { return !this.el.paused && !this.el.ended && this.el.readyState >= 3; } get ended() { return this.el.ended; }
  seek(t) { this.el.currentTime = t; } play() { return this.el.play(); } pause() { this.el.pause(); } mute() { this.el.muted = true; }
  info() { return { title: this.title, channel: null }; }
  destroy() { this.el.pause(); this.el.removeAttribute('src'); this.el.load(); if (this.url) URL.revokeObjectURL(this.url); }
}

/* ---------- dialog ---------- */
export function addVideoDialog({ onAdded = () => {} } = {}) {
  const d = $('#dlg'), win = /Win/.test(navigator.platform), last = prefs.get('addVideo', {});
  const ds = last.dataset || (store.root?.name ? (win ? `C:\\Users\\you\\${store.root.name}` : `~/${store.root.name}`) : '');
  let mode = last.mode === 'script' ? 'script' : 'capture', player = null, busy = null, fileName = null;
  d.className = 'wide';
  d.innerHTML = `<form method="dialog" class="addv"><h3>Add a video clip</h3>
    <div class="seg" role="tablist"><button type="button" class="seg-b" data-mode="capture">Capture here</button><button type="button" class="seg-b" data-mode="script">Download with the script</button></div>
    <div class="row2"><label class="field grow"><span>YouTube link or video address</span><input id="avSrc" placeholder="https://www.youtube.com/watch?v=…"></label>
      <div class="field av-open" data-pane="capture"><span>&nbsp;</span><div class="row"><button type="button" class="btn" id="avOpen">Open</button><button type="button" class="btn" id="avFile">Video file…</button></div></div></div>
    <div data-pane="capture">
      <div class="av-stage" id="avStage"><p class="mut sm" id="avHint">Paste a link and press Open, or choose a video file.</p><div class="av-shield" id="avShield" hidden></div>
        <div class="av-bar" id="avBar" hidden><span id="avStatus">Capturing…</span><button type="button" class="btn sm" id="avCancel">Cancel</button></div></div>
    </div>
    <div class="row3"><label class="field"><span>Start</span><div class="row"><input id="avStart" placeholder="1:23"><button type="button" class="btn sm" data-set="avStart" data-pane="capture" title="Use the player's current time">Now</button></div></label>
      <label class="field"><span>End</span><div class="row"><input id="avEnd" placeholder="1:45"><button type="button" class="btn sm" data-set="avEnd" data-pane="capture" title="Use the player's current time">Now</button></div></label>
      <label class="field"><span>Name (default: the video title)</span><input id="avName"></label></div>
    <label class="field"><span>Licence (optional)</span><input id="avLic" placeholder="e.g. CC BY, own video, permission from the owner"></label>
    <div data-pane="capture"><p class="mut sm">The clip plays here and the browser records it from this tab: when it asks what to share, choose <b>this tab</b>. The bigger the window, the sharper the clip (up to 1080p); for the original quality, use the script. YouTube may show its own buttons or an ad; check the clip afterwards. Desktop Chrome or Edge.</p></div>
    <div data-pane="script">
      <label class="field"><span>Path of this dataset folder (“${esc(store.root?.name || 'dataset')}”) on your computer</span><input id="avDs" value="${esc(ds)}"></label>
      <p class="sm"><b>Run this</b> in a terminal, in the folder where you saved <a href="tools/add_video.py" download>add_video.py</a>:</p>
      <pre class="addv-cmd" id="avCmd"></pre>
      <p class="mut sm">Downloads the original video, so the clip is sharper and every frame is kept. Needs Python 3, <a href="https://ffmpeg.org/download.html" target="_blank" rel="noopener">ffmpeg</a> and yt-dlp (<code>pip install yt-dlp</code>). Then press Refresh Library.</p>
    </div>
    <p class="mut sm">Only add videos you may use: your own, ones with a licence that allows it (e.g. Creative Commons), or with the owner's permission. YouTube's terms do not allow downloading or recording other people's videos without permission.</p>
    <div class="dlg-actions"><button type="button" class="btn" id="avCopy" data-pane="script">Copy command</button><button value="cancel" class="btn">Close</button>
      <button type="button" class="btn primary" id="avCapture" data-pane="capture" disabled>Capture clip</button><button value="ok" class="btn primary" id="avDone" data-pane="script">Refresh Library</button></div></form>`;
  const vals = () => ({ src: $('#avSrc').value.trim(), start: $('#avStart').value.trim(), end: $('#avEnd').value.trim(), name: $('#avName').value.trim(), license: $('#avLic').value.trim(), dataset: $('#avDs').value.trim() });
  const save = () => prefs.set('addVideo', { dataset: vals().dataset, mode });
  const upd = () => { $('#avCmd').textContent = addVideoCommand(vals(), win); $('#avCapture').disabled = !player || !!busy; save(); };
  const setMode = m => { mode = m; d.querySelectorAll('[data-mode]').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === m)); d.querySelectorAll('[data-pane]').forEach(x => { x.hidden = x.dataset.pane !== m; }); upd(); };
  d.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => setMode(b.dataset.mode));
  d.querySelectorAll('input').forEach(i => i.addEventListener('input', upd));
  const stage = $('#avStage');
  const open = async (make, label) => {
    player?.destroy(); player = null; stage.querySelectorAll('iframe, video, div:not(.av-shield):not(.av-bar)').forEach(x => x.remove());
    $('#avHint').hidden = false; $('#avHint').textContent = `Opening ${label}…`; upd();
    try { player = await make(); $('#avHint').hidden = true; } catch (e) { $('#avHint').textContent = e.message; }
    upd();
  };
  $('#avOpen').onclick = () => {
    const u = $('#avSrc').value.trim(); if (!u) return toast('Paste a link first.');
    const y = youTubeId(u); fileName = null;
    if (y) { if (y.t != null && !$('#avStart').value) $('#avStart').value = fmtTime(y.t); return open(() => YTPlayer.create(stage, y.id, y.t), 'the YouTube video'); }
    if (!/^https?:\/\//i.test(u)) return toast('That does not look like a link.');
    open(() => VideoPlayer.create(stage, u, decodeURIComponent(u.split(/[?#]/)[0].split('/').pop() || 'video')), 'the video');
  };
  $('#avSrc').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('#avOpen').click(); } });
  $('#avFile').onclick = () => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'video/*';
    inp.onchange = () => { const f = inp.files[0]; if (!f) return; fileName = f.name; const url = URL.createObjectURL(f); open(async () => { const p = await VideoPlayer.create(stage, url, f.name); p.url = url; return p; }, f.name); };
    inp.click();
  };
  d.querySelectorAll('[data-set]').forEach(b => b.onclick = () => { if (!player) return toast('Open a video first.'); $('#' + b.dataset.set).value = fmtTime(player.time); upd(); });
  $('#avCopy').onclick = async () => { try { await navigator.clipboard.writeText($('#avCmd').textContent); toast('Command copied.', 'ok'); } catch { toast('Could not copy: select the command and copy it.', 'error'); } };
  $('#avCapture').onclick = () => capture();
  $('#avCancel').onclick = () => { if (busy) busy.cancel = true; };
  d.oncancel = e => { if (busy) { e.preventDefault(); busy.cancel = true; } };
  d.onclose = () => { player?.destroy(); player = null; d.className = ''; d.oncancel = null; if (d.returnValue === 'ok') onAdded(); };

  async function capture() {
    const v = vals(), start = parseTime(v.start) ?? 0, end = parseTime(v.end) ?? player.duration;
    if (isNaN(start) || isNaN(end)) return toast('Write times as seconds or m:ss, e.g. 83 or 1:23.', 'error');
    if (!(end > start)) return toast('The end must be after the start.', 'error');
    if (end - start > 600) return toast('Capture at most 10 minutes at a time.', 'error');
    busy = { cancel: false }; upd();
    const p = player, yt = p.kind === 'youtube';
    d.classList.add('capturing'); $('#avShield').hidden = false; $('#avBar').hidden = false; $('#avStatus').textContent = 'Choose “this tab” to share…';
    if (!yt) p.el.controls = false;
    p.pause(); p.mute();
    let res = null, err = null;
    try {
      const stream = window.__clipStream ? await window.__clipStream(p.el) : await tabStream(p.el); // tests feed the video's own stream
      // play from a little before the start so YouTube's buttons have faded out when the clip begins
      p.seek(Math.max(0, start - (yt ? 3 : 0.25))); await p.play();
      let lastT = -1, lastChange = performance.now();
      const keep = () => {
        const t = p.time, now = performance.now();
        if (t !== lastT) { lastT = t; lastChange = now; }
        if (p.ended || t >= end) return { done: true };
        const frozen = yt && now - lastChange > 600; // an ad or buffering: the video's own time stands still
        return { ok: p.playing && !frozen && t >= start, t };
      };
      const info = p.info(), y = yt ? youTubeId(v.src) : null;
      const source = { kind: yt ? 'url' : fileName ? 'file' : 'url', method: 'capture', url: yt ? `https://www.youtube.com/watch?v=${p.videoId}` : fileName ? null : v.src,
        site: yt ? 'Youtube' : null, video_id: y?.id || null, title: info.title || fileName || null, channel: info.channel, license: v.license || null,
        start_s: start, end_s: end, added: new Date().toISOString() };
      res = await recordClip({ stream, keep, done: () => false, stop: () => busy.cancel, name: v.name || info.title || fileName || 'Clip', meta: { source },
        onProgress: ({ frames, t }) => { $('#avStatus').textContent = `Capturing ${fmtTime(t)} of ${fmtTime(end)} · ${frames} frames · Esc cancels`; } });
      if (busy.cancel) { await store.remove(res.id).catch(() => {}); res = null; }
    } catch (e) { err = e; }
    p.pause(); if (!yt) p.el.controls = true;
    d.classList.remove('capturing'); $('#avShield').hidden = true; $('#avBar').hidden = true;
    const cancelled = busy.cancel; busy = null; upd();
    if (err) return toast('Capture failed: ' + err.message, 'error');
    if (cancelled || !res) return toast('Capture cancelled; nothing was saved.');
    d.returnValue = 'ok'; d.close();
    toast(`Added “${v.name || p.info().title || fileName || 'Clip'}”: ${res.frames} frames at ${res.width}×${res.height}. Open it from the Library to annotate.`, 'ok');
  }
  setMode(mode);
  if (!canCapture() && !window.__clipStream) { $('#avCapture').title = 'Needs desktop Chrome or Edge'; $('#avHint').textContent = 'Capturing in the app needs Chrome or Edge on a computer. Use the script instead.'; }
  d.showModal(); $('#avSrc').focus();
}
