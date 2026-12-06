// Dataset storage on the local disk through the File System Access API.
//
// <dataset>/
//   dataset.json                 dataset manifest
//   README.md                    format description (written once)
//   recordings/<id>/
//     video.webm                 VP9/AV1 video (+ optional Opus audio), keyframe every second
//     frames.json                exact timestamp of every frame (µs from first frame)
//     meta.json                  recording settings and capture conditions
//     labels.json                annotations (cube state + face tracks)
//     thumb.jpg                  preview image

import { MemDir } from './memfs.js';

const DB = 'cubecam-studio', OS = 'kv';
function idb(mode, fn) {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(OS);
    r.onerror = () => rej(r.error);
    r.onsuccess = () => { const tx = r.result.transaction(OS, mode), q = fn(tx.objectStore(OS)); tx.oncomplete = () => res(q?.result); tx.onerror = () => rej(tx.error); };
  });
}
const kvGet = k => idb('readonly', s => s.get(k)).catch(() => null);
const kvSet = (k, v) => idb('readwrite', s => s.put(v, k)).catch(() => null);

export const DATASET_FORMAT = 'cubecam-dataset';
export const LABELS_FORMAT = 'cubecam-labels';
export const META_FORMAT = 'cubecam-recording';

const README = `# Cube video dataset

Created by CubeCam Studio. Each folder in \`recordings/\` is one self-contained recording:

| File | Contents |
|---|---|
| video.webm | VP9 or AV1 video, optional Opus audio. A keyframe every second for fast, exact seeking. |
| frames.json | \`timestamps_us\`: presentation time of every frame in microseconds from the first frame. Frame *i* in labels means \`timestamps_us[i]\`. |
| meta.json | Camera, encoder settings, capture conditions (lighting, location, background, cube), clock offsets. |
| labels.json | Cube state (54 facelets) and face tracks: per keyframe, the 4 image corners of a visible face and occluded stickers. |
| thumb.jpg | Preview image. |

Coordinates are normalized to the video frame: x and y in 0..1, origin top-left, unmirrored.
See docs/FORMAT.md in the CubeCam Studio folder for the full schema.
`;

export const store = {
  root: null, rec: null, name: '',

  async restore() {
    const h = await kvGet('root');
    if (!h) return null;
    const perm = await h.queryPermission({ mode: 'readwrite' }).catch(() => 'denied');
    if (perm === 'granted') { await this.open(h); return 'open'; }
    this.pending = h; return 'prompt';
  },
  async reconnect() {
    if (!this.pending) return false;
    if (await this.pending.requestPermission({ mode: 'readwrite' }) !== 'granted') return false;
    await this.open(this.pending); this.pending = null; return true;
  },
  async pick() {
    const h = await window.showDirectoryPicker({ id: 'cubecam-dataset', mode: 'readwrite', startIn: 'videos' });
    await this.open(h);
  },
  async useOPFS() { await this.open(await navigator.storage.getDirectory(), true); }, // test/demo storage
  // Try it without a folder: everything in memory, nothing saved (js/memfs.js)
  async useMemory() { await this.open(new MemDir('Not saved'), true); this.memory = true; this.name = 'Trying it out: nothing is saved'; },
  memory: false,
  async open(h, temp = false) {
    this.root = h; this.name = temp ? 'Browser storage (test)' : h.name; this.memory = false;
    let ds = await this.readJSON(h, 'dataset.json');
    if (!ds) {
      ds = { format: DATASET_FORMAT, version: 1, created: new Date().toISOString(), color_scheme: { U: 'W', R: 'R', F: 'G', D: 'Y', L: 'O', B: 'B' }, colors: { W: 'white', Y: 'yellow', R: 'red', O: 'orange', G: 'green', B: 'blue' } };
      await this.writeJSON(h, 'dataset.json', ds);
      await this.writeText(h, 'README.md', README);
    }
    this.dataset = ds;
    this.rec = await h.getDirectoryHandle('recordings', { create: true });
    if (!temp) await kvSet('root', h);
  },

  async readJSON(dir, name) {
    try { return JSON.parse(await (await (await dir.getFileHandle(name)).getFile()).text()); } catch { return null; }
  },
  async writeText(dir, name, text) {
    const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
    await w.write(text); await w.close(); // close() commits atomically
  },
  writeJSON(dir, name, obj) { return this.writeText(dir, name, JSON.stringify(obj, null, 1)); },
  async writeBlob(dir, name, blob) { const w = await (await dir.getFileHandle(name, { create: true })).createWritable(); await w.write(blob); await w.close(); },
  async file(dir, name) { try { return await (await dir.getFileHandle(name)).getFile(); } catch { return null; } },

  async createRecording(id) { return this.rec.getDirectoryHandle(id, { create: true }); },
  async dir(id) { return this.rec.getDirectoryHandle(id); },
  async remove(id) { await this.rec.removeEntry(id, { recursive: true }); },

  async list() {
    const out = [];
    for await (const [id, h] of this.rec.entries()) {
      if (h.kind !== 'directory') continue;
      const meta = await this.readJSON(h, 'meta.json');
      if (!meta) continue;
      const labels = await this.readJSON(h, 'labels.json');
      out.push({ id, dir: h, meta, labels });
    }
    return out.sort((a, b) => (b.meta.created || '').localeCompare(a.meta.created || ''));
  },
};
