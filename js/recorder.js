// Camera capture -> WebCodecs encoder -> WebM muxer -> file on disk (streamed, constant memory).
// Every encoded frame's timestamp is logged so labels can reference exact frames.
import { Muxer, FileSystemWritableFileStreamTarget, StreamTarget } from '../vendor/webm-muxer.mjs';
import { muxTarget } from './memfs.js';
import { store } from './store.js';

export const PRESETS = {
  compact: { label: 'Compact', w: 1280, h: 720, fps: 30, kbps: { vp9: 1000, av1: 700 } },
  standard: { label: 'Standard', w: 1280, h: 720, fps: 30, kbps: { vp9: 2000, av1: 1400 } },
  high: { label: 'High', w: 1920, h: 1080, fps: 30, kbps: { vp9: 5000, av1: 3500 } },
};
export const AUDIO_KBPS = 32;
export const mbPerMin = (preset, codec, audio) => (PRESETS[preset].kbps[codec] + (audio ? AUDIO_KBPS : 0)) * 60 / 8 / 1000;
const CODECS = {
  vp9: { mux: 'V_VP9', strings: h => h > 720 ? ['vp09.00.40.08', 'vp09.00.41.08'] : ['vp09.00.31.08', 'vp09.00.40.08'] },
  av1: { mux: 'V_AV1', strings: () => ['av01.0.08M.08', 'av01.0.05M.08'] },
};

export function supported() {
  return !!(window.showDirectoryPicker || navigator.storage?.getDirectory) && 'VideoEncoder' in window && 'MediaStreamTrackProcessor' in window;
}
async function encoderConfig(codec, w, h, fps, bitrate) {
  for (const s of CODECS[codec].strings(h)) {
    for (const extra of [{ latencyMode: 'realtime', bitrateMode: 'variable' }, {}]) {
      const cfg = { codec: s, width: w, height: h, framerate: fps, bitrate, ...extra };
      try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg; } catch { /* try next */ }
    }
  }
  return null;
}
export async function codecSupport() {
  const out = {};
  for (const c of Object.keys(CODECS)) out[c] = !!(await encoderConfig(c, 1280, 720, 30, 1e6));
  return out;
}

export class Recorder {
  constructor(preview) { this.preview = preview; this.stream = null; this.rec = null; }

  async cameras() {
    const devs = await navigator.mediaDevices.enumerateDevices();
    return devs.filter(d => d.kind === 'videoinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` }));
  }
  async open({ deviceId, preset, audio }) {
    this.close();
    const p = PRESETS[preset];
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { deviceId: deviceId ? { exact: deviceId } : undefined, width: { ideal: p.w }, height: { ideal: p.h }, frameRate: { ideal: p.fps } },
      audio: audio ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } : false,
    });
    this.preview.srcObject = this.stream;
    await this.preview.play().catch(() => {});
    return this.settings();
  }
  settings() {
    const t = this.stream?.getVideoTracks()[0];
    return t ? { ...t.getSettings(), label: t.label } : null;
  }
  close() { if (this.stream) this.stream.getTracks().forEach(t => t.stop()); this.stream = null; this.preview.srcObject = null; }

  async lockAuto(lock) {
    const t = this.stream?.getVideoTracks()[0]; if (!t?.getCapabilities) return { wb: 'n/a', exp: 'n/a' };
    const caps = t.getCapabilities(), mode = lock ? 'manual' : 'continuous', adv = {};
    if (caps.whiteBalanceMode?.includes(mode)) adv.whiteBalanceMode = mode;
    if (caps.exposureMode?.includes(mode)) adv.exposureMode = mode;
    try { if (Object.keys(adv).length) await t.applyConstraints({ advanced: [adv] }); } catch { /* unsupported */ }
    const s = t.getSettings(), st = (m, c) => m === 'manual' ? 'locked' : c ? 'auto' : 'n/a';
    return { wb: st(s.whiteBalanceMode, caps.whiteBalanceMode), exp: st(s.exposureMode, caps.exposureMode) };
  }

  // Starts recording into recordings/<id>/. onStats({frames, bytes, seconds, dropped}) is called ~4x/s.
  async start({ dir, preset, codec, audio, onStats, onError }) {
    const vt = this.stream.getVideoTracks()[0], s = vt.getSettings();
    const W = s.width, H = s.height, fps = Math.round(s.frameRate || 30);
    const cfg = await encoderConfig(codec, W, H, fps, PRESETS[preset].kbps[codec] * 1000);
    if (!cfg) throw new Error(`${codec.toUpperCase()} encoding is not supported at ${W}×${H} in this browser.`);
    const at = audio ? this.stream.getAudioTracks()[0] : null, as = at?.getSettings();
    const fileStream = await (await dir.getFileHandle('video.webm', { create: true })).createWritable();
    const muxer = new Muxer({
      target: muxTarget(fileStream, { FileSystemWritableFileStreamTarget, StreamTarget }),
      video: { codec: CODECS[codec].mux, width: W, height: H, frameRate: fps },
      audio: at ? { codec: 'A_OPUS', numberOfChannels: as.channelCount || 1, sampleRate: as.sampleRate || 48000 } : undefined,
      firstTimestampBehavior: 'permissive', type: 'webm',
    });
    const r = this.rec = { dir, W, H, fps, cfg, codec, preset, muxer, fileStream, frames: [], bytes: 0, dropped: 0, t0: null, vOff: null, aOff: null, running: true, error: null, startedAt: new Date().toISOString() };
    const fail = e => { if (!r.error) { r.error = e; onError?.(e); } };
    r.venc = new VideoEncoder({ output: (chunk, meta) => { r.bytes += chunk.byteLength; muxer.addVideoChunk(chunk, meta); }, error: fail });
    r.venc.configure(cfg);
    // video loop: timestamps are mapped onto the performance.now() clock, then made relative to the first frame
    r.vReader = new MediaStreamTrackProcessor({ track: (r.vTrack = vt.clone()) }).readable.getReader();
    let lastKey = -Infinity;
    r.vLoop = (async () => {
      while (r.running) {
        const { value: f, done } = await r.vReader.read().catch(() => ({ done: true }));
        if (done || !f) break;
        if (!r.running) { f.close(); break; }
        if (r.vOff === null) { r.vOff = performance.now() * 1000 - f.timestamp; r.t0 = f.timestamp + r.vOff; }
        const ts = Math.round(f.timestamp + r.vOff - r.t0);
        if (r.venc.encodeQueueSize > 4 || (r.frames.length && ts <= r.frames[r.frames.length - 1])) { r.dropped++; f.close(); continue; }
        const frame = new VideoFrame(f, { timestamp: ts }); f.close();
        const key = ts - lastKey >= 1e6; if (key) lastKey = ts;
        try { r.venc.encode(frame, { keyFrame: key }); r.frames.push(ts); } catch (e) { fail(e); } finally { frame.close(); }
        if (r.frames.length === 15) this.thumb(dir);
      }
    })();
    if (at) {
      r.aenc = new AudioEncoder({ output: (chunk, meta) => { r.bytes += chunk.byteLength; muxer.addAudioChunk(chunk, meta); }, error: fail });
      r.aenc.configure({ codec: 'opus', sampleRate: as.sampleRate || 48000, numberOfChannels: as.channelCount || 1, bitrate: AUDIO_KBPS * 1000 });
      r.aReader = new MediaStreamTrackProcessor({ track: (r.aTrack = at.clone()) }).readable.getReader();
      r.aLoop = (async () => {
        while (r.running) {
          const { value: a, done } = await r.aReader.read().catch(() => ({ done: true }));
          if (done || !a) break;
          if (r.aOff === null) r.aOff = performance.now() * 1000 - a.timestamp;
          const ts = Math.round(a.timestamp + r.aOff - (r.t0 ?? Infinity));
          if (r.t0 === null || ts < 0 || !r.running) { a.close(); continue; }
          try { r.aenc.encode(retime(a, ts)); } catch (e) { fail(e); } finally { a.close(); }
        }
      })();
    }
    r.timer = setInterval(() => onStats?.({ frames: r.frames.length, bytes: r.bytes, seconds: (r.frames.at(-1) || 0) / 1e6, dropped: r.dropped }), 250);
    return r;
  }

  async thumb(dir) {
    try {
      const v = this.preview, c = document.createElement('canvas'), w = 480;
      c.width = w; c.height = Math.round(w * v.videoHeight / v.videoWidth);
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      const blob = await new Promise(res => c.toBlob(res, 'image/jpeg', 0.82));
      if (blob) await store.writeBlob(dir, 'thumb.jpg', blob);
    } catch { /* thumbnail is optional */ }
  }

  async stop() {
    const r = this.rec; if (!r) return null;
    r.running = false; clearInterval(r.timer);
    await r.vReader.cancel().catch(() => {}); await r.aReader?.cancel().catch(() => {});
    await r.vLoop; await r.aLoop;
    r.vTrack.stop(); r.aTrack?.stop();
    try { await r.venc.flush(); } catch { /* encoder closed after error */ }
    try { await r.aenc?.flush(); } catch { /* ignore */ }
    r.venc.close(); r.aenc?.close();
    r.muxer.finalize();
    await r.fileStream.close();
    this.rec = null;
    const durUs = r.frames.length ? r.frames.at(-1) + Math.round(1e6 / r.fps) : 0;
    await store.writeJSON(r.dir, 'frames.json', { format: 'cubecam-frames', version: 1, count: r.frames.length, timestamps_us: r.frames });
    const size = (await store.file(r.dir, 'video.webm'))?.size || 0;
    return {
      width: r.W, height: r.H, fps_nominal: r.fps, frames: r.frames.length, dropped_frames: r.dropped, duration_s: +(durUs / 1e6).toFixed(3),
      size_bytes: size, encoder: { codec: r.cfg.codec, container: 'webm', bitrate: r.cfg.bitrate, keyframe_interval_s: 1, audio: !!r.aenc ? { codec: 'opus', bitrate: AUDIO_KBPS * 1000 } : null },
      clock: { video_offset_us: r.vOff, audio_offset_us: r.aOff, note: 'video/audio capture timestamps mapped onto performance.now(); t=0 is the first video frame' },
      started: r.startedAt, error: r.error ? String(r.error.message || r.error) : null,
    };
  }
}

function retime(a, ts) {
  const planar = a.format.endsWith('-planar'), planes = planar ? a.numberOfChannels : 1;
  const sizes = [...Array(planes)].map((_, i) => a.allocationSize({ planeIndex: i }));
  const buf = new Uint8Array(sizes.reduce((x, y) => x + y, 0));
  let off = 0;
  for (let i = 0; i < planes; i++) { a.copyTo(buf.subarray(off, off + sizes[i]), { planeIndex: i }); off += sizes[i]; }
  return new AudioData({ format: a.format, sampleRate: a.sampleRate, numberOfFrames: a.numberOfFrames, numberOfChannels: a.numberOfChannels, timestamp: ts, data: buf });
}
