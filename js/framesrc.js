// Exact frame reader for recordings: reads the WebM container directly and decodes with WebCodecs, so every frame
// comes out once, in order, with its frame number (seeking a <video> element is slow and only approximately exact).
// Used by the face tracker. Works forwards, and backwards by decoding one keyframe interval at a time.

/* ---------- WebM (EBML) ---------- */
const ID = {
  Segment: 0x18538067, Info: 0x1549a966, TimecodeScale: 0x2ad7b1, Tracks: 0x1654ae6b, TrackEntry: 0xae, TrackNumber: 0xd7,
  TrackType: 0x83, CodecID: 0x86, CodecPrivate: 0x63a2, Cluster: 0x1f43b675, Timecode: 0xe7, SimpleBlock: 0xa3,
  BlockGroup: 0xa0, Block: 0xa1, ReferenceBlock: 0xfb,
};
const UNKNOWN = -1;
// variable-length integer at p; id keeps the length marker, a size drops it (all ones = unknown size)
function vint(b, p, keepMarker) {
  const first = b[p]; let len = 1, mask = 0x80;
  while (len <= 8 && !(first & mask)) { len++; mask >>= 1; }
  if (len > 8) throw new Error('Damaged video file (bad EBML number).');
  let v = keepMarker ? first : first & (mask - 1), allOnes = (first & (mask - 1)) === mask - 1;
  for (let i = 1; i < len; i++) { v = v * 256 + b[p + i]; if (b[p + i] !== 0xff) allOnes = false; }
  return { v: !keepMarker && allOnes ? UNKNOWN : v, len };
}
function uint(b, p, n) { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[p + i]; return v; }
// children of an element whose payload is b[p..end)
function* children(b, p, end) {
  while (p < end) {
    const id = vint(b, p, true), sz = vint(b, p + id.len, false), d = p + id.len + sz.len;
    const e = sz.v === UNKNOWN ? end : Math.min(end, d + sz.v);
    yield { id: id.v, d, e, unknown: sz.v === UNKNOWN };
    p = e;
  }
}
const readSlice = async (file, a, b) => new Uint8Array(await file.slice(a, b).arrayBuffer());

const CODECS = { V_VP9: ['vp09.00.10.08', 'vp09.00.41.08', 'vp09.01.10.08'], V_VP8: ['vp8'], V_AV1: ['av01.0.08M.08', 'av01.0.05M.08', 'av01.0.12M.08'] };

export class FrameSource {
  // file: the recording's video.webm; timesUs: frame timestamps (frames.json), frame i shown at timesUs[i]
  static async open(file, timesUs) {
    const s = new FrameSource(); s.file = file; s.times = timesUs; s.cache = new Map();
    await s.index();
    return s;
  }

  async index() {
    const f = this.file, head = await readSlice(f, 0, Math.min(f.size, 1 << 20));
    if (uint(head, 0, 4) !== 0x1a45dfa3) throw new Error('Tracking works on WebM videos (recorded or captured in the app). This video is another format; detection (S) and labeling by hand work on it.');
    let seg = null;
    for (const el of children(head, 0, head.length)) if (el.id === ID.Segment) { seg = el; break; }
    if (!seg) throw new Error('Not a WebM video file.');
    this.scale = 1e6; // ns per timecode unit
    let p = seg.d; const clusters = [];
    // top-level elements: read headers only, jump over the payload; Info and Tracks are parsed fully
    while (p < f.size) {
      const h = await readSlice(f, p, Math.min(f.size, p + 16));
      if (h.length < 2) break;
      const id = vint(h, 0, true), sz = vint(h, id.len, false), d = p + id.len + sz.len;
      if (id.v === ID.Cluster) {
        if (sz.v === UNKNOWN) { clusters.push(...await this.scanUnknown(d)); break; }
        clusters.push({ pos: d, end: d + sz.v });
        p = d + sz.v; continue;
      }
      if (sz.v === UNKNOWN) break;
      if (id.v === ID.Info || id.v === ID.Tracks) {
        const b = await readSlice(f, d, d + sz.v);
        if (id.v === ID.Info) for (const el of children(b, 0, b.length)) { if (el.id === ID.TimecodeScale) this.scale = uint(b, el.d, el.e - el.d); }
        else this.parseTracks(b);
      }
      p = d + sz.v;
    }
    if (!this.track) throw new Error('The video file has no video track.');
    if (!clusters.length) throw new Error('The video file has no frames.');
    this.clusters = clusters;
    // first block of each cluster (and of the file) for mapping times to frames
    for (const c of clusters) {
      const b = await readSlice(f, c.pos, Math.min(c.end, c.pos + 64));
      for (const el of children(b, 0, b.length)) if (el.id === ID.Timecode) { c.tc = uint(b, el.d, el.e - el.d); break; }
    }
    const first = await this.blocks(0);
    this.t0 = first.length ? first[0].ts : 0;
    clusters.forEach(c => { c.f0 = this.frameAt((c.tc * this.scale / 1000) - this.t0); });
  }
  // a live-written file whose clusters have no sizes: read the rest and split it at cluster IDs
  async scanUnknown(d) {
    const b = await readSlice(this.file, d, this.file.size), out = [];
    const isCluster = i => b[i] === 0x1f && b[i + 1] === 0x43 && b[i + 2] === 0xb6 && b[i + 3] === 0x75;
    let start = 0;
    for (let i = 0; i + 5 < b.length; i++) {
      if (!isCluster(i)) continue;
      out.push({ pos: d + start, end: d + i });
      start = i + 4 + vint(b, i + 4, false).len; i = start - 1;
    }
    out.push({ pos: d + start, end: d + b.length });
    return out;
  }
  parseTracks(b) {
    for (const t of children(b, 0, b.length)) {
      if (t.id !== ID.TrackEntry) continue;
      const tr = {};
      for (const el of children(b, t.d, t.e)) {
        if (el.id === ID.TrackNumber) tr.num = uint(b, el.d, el.e - el.d);
        else if (el.id === ID.TrackType) tr.type = uint(b, el.d, el.e - el.d);
        else if (el.id === ID.CodecID) tr.codec = new TextDecoder().decode(b.subarray(el.d, el.e)).replace(/\0+$/, '');
        else if (el.id === ID.CodecPrivate) tr.priv = b.slice(el.d, el.e);
      }
      if (tr.type === 1 && !this.track) this.track = tr;
    }
  }
  frameAt(us) { // nearest frame to a time in µs from the first frame
    const F = this.times; let lo = 0, hi = F.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (F[m] < us) lo = m + 1; else hi = m; }
    return lo > 0 && Math.abs(F[lo - 1] - us) < Math.abs(F[lo] - us) ? lo - 1 : lo;
  }
  // video blocks of cluster ci: { ts (µs, absolute), i (frame), key, data }
  async blocks(ci) {
    if (this.cache.has(ci)) return this.cache.get(ci);
    const c = this.clusters[ci], b = await readSlice(this.file, c.pos, c.end), out = [];
    let tc = c.tc ?? 0;
    const block = (p, e, simple, ref) => {
      const tn = vint(b, p, false); if (tn.v !== this.track.num) return;
      const q = p + tn.len, rel = (b[q] << 24 >> 16) | b[q + 1], flags = b[q + 2];
      if (flags & 0x06) throw new Error('Laced video blocks are not supported.');
      const ts = (tc + rel) * this.scale / 1000;
      out.push({ ts, key: simple ? !!(flags & 0x80) : !ref, data: b.subarray(q + 3, e) });
    };
    for (const el of children(b, 0, b.length)) {
      if (el.id === ID.Timecode) tc = uint(b, el.d, el.e - el.d);
      else if (el.id === ID.SimpleBlock) block(el.d, el.e, true);
      else if (el.id === ID.BlockGroup) {
        let blk = null, ref = false;
        for (const g of children(b, el.d, el.e)) { if (g.id === ID.Block) blk = g; else if (g.id === ID.ReferenceBlock) ref = true; }
        if (blk) block(blk.d, blk.e, false, ref);
      }
    }
    out.sort((a, b2) => a.ts - b2.ts);
    out.forEach(x => { x.i = this.frameAt(x.ts - (this.t0 ?? x.ts)); });
    if (this.cache.size > 6) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(ci, out);
    return out;
  }
  // index of the cluster holding frame i
  clusterOf(i) { let ci = 0; for (let k = 0; k < this.clusters.length; k++) if (this.clusters[k].f0 <= i) ci = k; return ci; }
  // cluster and block index of the last keyframe at or before frame i
  async keyBefore(i) {
    for (let ci = this.clusterOf(i); ci >= 0; ci--) {
      const bl = await this.blocks(ci);
      for (let j = bl.length - 1; j >= 0; j--) if (bl[j].i <= i && bl[j].key) return { ci, j };
    }
    return { ci: 0, j: 0 };
  }

  async decoder(onFrame) {
    if (!this.config) {
      const opts = CODECS[this.track.codec];
      if (!opts) throw new Error(`Video codec ${this.track.codec} is not supported for tracking.`);
      for (const codec of opts) {
        const cfg = { codec, ...(this.track.codec === 'V_AV1' && this.track.priv ? { description: this.track.priv } : {}), optimizeForLatency: true };
        if ((await VideoDecoder.isConfigSupported(cfg)).supported) { this.config = cfg; break; }
      }
      if (!this.config) throw new Error('This browser cannot decode the video for tracking.');
    }
    const dec = new VideoDecoder({ output: onFrame, error: e => { this.err = e; } });
    dec.configure(this.config);
    return dec;
  }
  // Decodes frames a..b (inclusive, a <= b) and calls take(i, VideoFrame) for each, in order; take must close frames.
  async decodeRange(a, b, take) {
    const { ci, j } = await this.keyBefore(a);
    let pending = [], wake = null;
    const dec = await this.decoder(fr => { pending.push(fr); wake?.(); });
    const drain = async () => {
      while (pending.length) {
        const fr = pending.shift(), i = this.frameAt(fr.timestamp);
        if (i >= a && i <= b && !this.stop) await take(i, fr); else fr.close();
      }
    };
    try {
      outer: for (let c = ci; c < this.clusters.length; c++) {
        const bl = await this.blocks(c);
        for (let k = c === ci ? j : 0; k < bl.length; k++) {
          const x = bl[k];
          if (x.i > b || this.stop) break outer;
          dec.decode(new EncodedVideoChunk({ type: x.key ? 'key' : 'delta', timestamp: x.ts - this.t0, data: x.data }));
          while (dec.decodeQueueSize > 3 || pending.length > 2) { await new Promise(r => { wake = r; setTimeout(r, 30); }); wake = null; await drain(); }
          await drain();
          if (this.err) throw this.err;
        }
      }
      await dec.flush(); await drain();
      if (this.err) throw this.err;
    } finally { pending.forEach(f => f.close()); if (dec.state !== 'closed') dec.close(); }
  }
  // Frames from `start` onwards (dir 1) or backwards (dir -1), as { i, gray (Float32Array, luma), w, h, bmp }, at most
  // maxWidth wide. bmp is an ImageBitmap of the frame for display (close it when done). Set src.stop = true to end.
  // With rgba, each frame also has its RGBA pixels (rgba: Uint8ClampedArray, w × h).
  async *frames(start, dir = 1, { maxWidth = 960, end, rgba = false } = {}) {
    this.stop = false;
    const n = this.times.length;
    end = end ?? (dir > 0 ? n - 1 : 0);
    const scale = fr => Math.min(1, maxWidth / fr.displayWidth);
    const cv = new OffscreenCanvas(16, 16), g = cv.getContext('2d', { willReadFrequently: true });
    const convert = async (i, fr) => {
      const s = scale(fr), w = Math.round(fr.displayWidth * s), h = Math.round(fr.displayHeight * s);
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      g.drawImage(fr, 0, 0, w, h); fr.close();
      const d = g.getImageData(0, 0, w, h).data, gray = new Float32Array(w * h);
      for (let p = 0, q = 0; p < gray.length; p++, q += 4) gray[p] = 0.299 * d[q] + 0.587 * d[q + 1] + 0.114 * d[q + 2];
      return { i, gray, w, h, scale: s, bmp: await createImageBitmap(cv), ...(rgba ? { rgba: d } : {}) };
    };
    if (dir > 0) {
      const queue = []; let wake = null, done = false, error = null;
      const run = this.decodeRange(start, end, async (i, fr) => {
        queue.push(await convert(i, fr)); wake?.();
        while (queue.length > 3 && !this.stop) await new Promise(r => { wake = r; setTimeout(r, 50); }); // consumer is slower: wait
      }).catch(e => { error = e; }).finally(() => { done = true; wake?.(); });
      try {
        while (!this.stop) {
          if (queue.length) { const x = queue.shift(); wake?.(); yield x; continue; }
          if (done) break;
          await new Promise(r => { wake = r; setTimeout(r, 30); });
        }
        if (error) throw error;
      } finally { this.stop = true; await run; queue.forEach(x => x.bmp.close()); }
      return;
    }
    // backwards: decode one keyframe interval into memory, hand it out in reverse, then the interval before
    let hi = start;
    while (hi >= end && !this.stop) {
      const { ci, j } = await this.keyBefore(hi), lo = Math.max(end, (await this.blocks(ci))[j].i), got = [];
      await this.decodeRange(lo, hi, async (i, fr) => { got.push(await convert(i, fr)); });
      try { while (got.length && !this.stop) yield got.pop(); } finally { got.forEach(x => x.bmp.close()); }
      if (lo <= end) break;
      hi = lo - 1;
    }
  }
}
