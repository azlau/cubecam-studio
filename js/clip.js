// Capturing a clip that plays on this page (a YouTube player or a video) into a recording folder. The browser records
// its own tab, cropped to the player element (Region Capture, desktop Chrome and Edge), and the frames are encoded
// like the app's own recordings: VP9 WebM with a keyframe every second, frames.json, meta.json, empty labels.json.
import { Muxer, FileSystemWritableFileStreamTarget, StreamTarget } from '../vendor/webm-muxer.mjs';
import { muxTarget } from './memfs.js';
import { store, META_FORMAT, LABELS_FORMAT } from './store.js';
import { stamp, slug } from './util.js';

export const canCapture = () => !!(navigator.mediaDevices?.getDisplayMedia && window.CropTarget && window.MediaStreamTrackProcessor && window.VideoEncoder);

// Asks to share this tab and crops the capture to `el`. Throws a readable error if another tab or screen was chosen.
export async function tabStream(el) {
  if (!canCapture()) throw new Error('Capturing a clip needs Chrome or Edge on a computer.');
  let s;
  try {
    s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60 }, cursor: 'never', displaySurface: 'browser', width: { max: 3840 }, height: { max: 2160 } },
      audio: false, preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude', monitorTypeSurfaces: 'exclude' });
  } catch (e) { throw new Error(e.name === 'NotAllowedError' ? 'Sharing was cancelled. Choose “this tab” when the browser asks what to share.' : e.message); }
  const t = s.getVideoTracks()[0];
  try { await t.cropTo(await CropTarget.fromElement(el)); }
  catch { s.getTracks().forEach(x => x.stop()); throw new Error('Choose “this tab” (CubeCam Studio) when the browser asks what to share, not another tab or the screen.'); }
  return s;
}

async function vp9Config(w, h, fps) {
  const bitrate = Math.round(Math.min(10e6, Math.max(1.2e6, w * h * fps * 0.08)));
  for (const codec of ['vp09.00.41.08', 'vp09.00.40.08', 'vp09.00.31.08', 'vp09.00.10.08']) {
    const cfg = { codec, width: w, height: h, bitrate, framerate: fps, latencyMode: 'quality' };
    try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg; } catch { /* try the next */ }
  }
  throw new Error(`This browser cannot encode VP9 at ${w}×${h}.`);
}

// Records frames from `stream` into a new recording folder until done() says so (or stop()). For every frame,
// keep() says whether it belongs in the clip (e.g. the player is playing inside the chosen range) and the source time
// it shows. Output size: the frame size, scaled to at most maxHeight. Resolves with { id, frames, width, height }.
export async function recordClip({ stream, keep, done, stop = () => false, maxHeight = 1080, name, meta = {}, onProgress = () => {} }) {
  const track = stream.getVideoTracks()[0], reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  let first = null;
  while (!first) { // first frame tells the size
    const { value, done: end } = await reader.read(); if (end) throw new Error('The capture ended before it started.');
    if (value.displayWidth > 8 && value.displayHeight > 8) first = value; else value.close();
  }
  const sc = Math.min(1, maxHeight / first.displayHeight), W = Math.round(first.displayWidth * sc / 2) * 2, H = Math.round(first.displayHeight * sc / 2) * 2;
  const fps = Math.round(track.getSettings().frameRate || 30) || 30, cfg = await vp9Config(W, H, Math.min(60, fps));
  const id = stamp() + (slug(name) ? '_' + slug(name) : ''), dir = await store.createRecording(id);
  const ws = await (await dir.getFileHandle('video.webm', { create: true })).createWritable();
  const muxer = new Muxer({ target: muxTarget(ws, { FileSystemWritableFileStreamTarget, StreamTarget }), video: { codec: 'V_VP9', width: W, height: H, frameRate: cfg.framerate }, firstTimestampBehavior: 'permissive', type: 'webm' });
  let err = null; const enc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: e => { err = e; } });
  enc.configure(cfg);
  const cv = new OffscreenCanvas(W, H), g = cv.getContext('2d'), ts = [], src = [];
  let lastCap = null, out = -1, lastKey = -Infinity, thumb = null, frame = first, startedAt = null;
  try {
    while (!stop() && !err) {
      if (!frame) { const r = await reader.read(); if (r.done) break; frame = r.value; }
      const k = keep();
      if (k.done || done()) { frame.close(); frame = null; break; }
      if (!k.ok) { lastCap = null; frame.close(); frame = null; continue; }
      // output time: follows the capture clock while frames come in a row; a skipped stretch (an ad, buffering) is cut out
      const nominal = 1e6 / cfg.framerate, t = out < 0 ? 0 : out + (lastCap == null ? nominal : Math.max(1000, Math.min(4 * nominal, frame.timestamp - lastCap)));
      lastCap = frame.timestamp;
      g.drawImage(frame, 0, 0, W, H); frame.close(); frame = null;
      out = Math.round(t); const vf = new VideoFrame(cv, { timestamp: out }), key = out - lastKey >= 1e6; if (key) lastKey = out;
      while (enc.encodeQueueSize > 6) await new Promise(r => setTimeout(r, 5));
      enc.encode(vf, { keyFrame: key }); vf.close();
      ts.push(out); src.push(k.t == null ? null : Math.round(k.t * 1000) / 1000); startedAt ??= new Date().toISOString();
      if (ts.length === 15) thumb = await (async () => { const c = new OffscreenCanvas(480, Math.round(480 * H / W)); c.getContext('2d').drawImage(cv, 0, 0, c.width, c.height); return c.convertToBlob({ type: 'image/jpeg', quality: 0.82 }); })();
      onProgress({ frames: ts.length, t: k.t });
    }
    if (err) throw err;
    await enc.flush();
  } catch (e) {
    try { enc.close(); await ws.abort?.(); } catch { /* ignore */ }
    await store.remove(id).catch(() => {}); throw e;
  } finally { reader.cancel().catch(() => {}); stream.getTracks().forEach(x => x.stop()); }
  enc.close(); muxer.finalize(); await ws.close();
  if (ts.length < 2) { await store.remove(id).catch(() => {}); throw new Error('No frames were captured. Was the video playing inside the chosen range?'); }
  const size = (await store.file(dir, 'video.webm'))?.size || 0, dur = (ts.at(-1) + 1e6 / cfg.framerate) / 1e6;
  await store.writeJSON(dir, 'frames.json', { format: 'cubecam-frames', version: 1, count: ts.length, timestamps_us: ts, source_time_s: src });
  if (thumb) await store.writeBlob(dir, 'thumb.jpg', thumb);
  await store.writeJSON(dir, 'labels.json', { format: LABELS_FORMAT, version: 1, recording: id, updated: new Date().toISOString(), cube: { state: null, source: 'manual', scramble: null }, tracks: [] });
  await store.writeJSON(dir, 'meta.json', { // last: the Library lists only complete folders
    format: META_FORMAT, version: 1, id, name: name || null, created: startedAt || new Date().toISOString(), app: 'CubeCam Studio (clip capture)',
    video: { width: W, height: H, fps_nominal: cfg.framerate, frames: ts.length, dropped_frames: 0, duration_s: +dur.toFixed(3), size_bytes: size,
      encoder: { codec: cfg.codec, container: 'webm', bitrate: cfg.bitrate, keyframe_interval_s: 1, audio: null } },
    camera: { label: meta.source?.channel ? `${meta.source.site || 'Video'}: ${meta.source.channel}` : 'Captured clip' },
    conditions: { lighting: null, light_direction: null, location: null, background: [], cube: null, notes: meta.notes || null },
    ...meta,
  });
  return { id, frames: ts.length, width: W, height: H };
}
