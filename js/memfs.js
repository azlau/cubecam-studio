// A folder that lives only in memory, with the parts of the File System Access API the app uses (directory and file
// handles, writable streams). "Try it without a folder" runs the whole app on one: nothing is written to disk, and
// everything is gone when the page closes. Works in every browser, including those without folder access (phones).
const notFound = name => new DOMException(`${name} was not found`, 'NotFoundError');
const toBlobPart = d => d instanceof Blob || d instanceof ArrayBuffer || ArrayBuffer.isView(d) || typeof d === 'string' ? d : new Uint8Array(d);

class MemWritable {
  constructor(file, keep) { this.memory = true; this.file = file; this.parts = keep ? [file.blob] : []; this.pos = keep ? file.blob.size : 0; this.size = this.pos; this.buf = null; }
  // writes go to one growing buffer when positioned (the muxer seeks back to patch sizes), else they are appended
  async write(d) {
    if (d && typeof d === 'object' && 'type' in d && !(d instanceof Blob)) {
      if (d.type === 'seek') { this.pos = d.position; return; }
      if (d.type === 'truncate') { this.flat(); this.size = d.size; this.pos = Math.min(this.pos, d.size); return; }
      if (d.position != null) this.pos = d.position;
      d = d.data;
    }
    this.writeAt(d instanceof Uint8Array ? d : new Uint8Array(await new Blob([toBlobPart(d)]).arrayBuffer()), this.pos);
  }
  // synchronous positioned write, for the WebM muxer's StreamTarget (see muxTarget)
  writeAt(bytes, pos) {
    this.flat(); this.pos = pos;
    const end = this.pos + bytes.length;
    if (end > this.buf.length) { const nb = new Uint8Array(Math.max(end, this.buf.length * 2, 1 << 16)); nb.set(this.buf.subarray(0, this.size)); this.buf = nb; }
    this.buf.set(bytes, this.pos); this.pos = end; this.size = Math.max(this.size, end);
  }
  seek(position) { this.pos = position; }
  truncate(size) { return this.write({ type: 'truncate', size }); }
  flat() { if (this.buf) return; this.buf = new Uint8Array(Math.max(1 << 16, this.size)); let o = 0; for (const p of this.parts) { if (p instanceof Uint8Array) { this.buf.set(p, o); o += p.length; } } this.parts = []; }
  async close() {
    if (this.buf) this.file.blob = new Blob([this.buf.slice(0, this.size)]);
    else if (this.parts.length) { const b = await new Blob(this.parts).arrayBuffer(); this.file.blob = new Blob([b]); }
    else this.file.blob = new Blob([]);
    this.file.modified = Date.now();
  }
  async abort() { this.buf = null; this.parts = []; }
}
class MemFile {
  constructor(name, blob) { this.kind = 'file'; this.name = name; this.blob = blob || new Blob([]); this.modified = Date.now(); }
  async getFile() { return new File([this.blob], this.name, { lastModified: this.modified, type: this.blob.type || '' }); }
  async createWritable({ keepExistingData = false } = {}) {
    const w = new MemWritable(this, false);
    if (keepExistingData) { const b = new Uint8Array(await this.blob.arrayBuffer()); w.buf = b.slice(); w.size = b.length; w.pos = 0; }
    return w;
  }
  async queryPermission() { return 'granted'; } async requestPermission() { return 'granted'; }
  async isSameEntry(o) { return o === this; }
}
export class MemDir {
  constructor(name = 'memory') { this.kind = 'directory'; this.name = name; this.items = new Map(); this.memory = true; }
  async getDirectoryHandle(name, { create = false } = {}) {
    let h = this.items.get(name);
    if (!h) { if (!create) throw notFound(name); h = new MemDir(name); this.items.set(name, h); }
    if (h.kind !== 'directory') throw new DOMException(`${name} is a file`, 'TypeMismatchError');
    return h;
  }
  async getFileHandle(name, { create = false } = {}) {
    let h = this.items.get(name);
    if (!h) { if (!create) throw notFound(name); h = new MemFile(name); this.items.set(name, h); }
    if (h.kind !== 'file') throw new DOMException(`${name} is a folder`, 'TypeMismatchError');
    return h;
  }
  async removeEntry(name, { recursive = false } = {}) {
    const h = this.items.get(name); if (!h) throw notFound(name);
    if (h.kind === 'directory' && h.items.size && !recursive) throw new DOMException(`${name} is not empty`, 'InvalidModificationError');
    this.items.delete(name);
  }
  async *entries() { for (const e of [...this.items]) yield e; }
  async *keys() { for (const k of [...this.items.keys()]) yield k; }
  async *values() { for (const v of [...this.items.values()]) yield v; }
  [Symbol.asyncIterator]() { return this.entries(); }
  async queryPermission() { return 'granted'; } async requestPermission() { return 'granted'; }
  async isSameEntry(o) { return o === this; }
  async resolve() { return null; }
}
// a File put into a folder without copying its bytes (an opened video can be large)
export function putFile(dir, name, file) { const h = new MemFile(name, file); dir.items.set(name, h); return h; }
export const isMemory = h => !!h?.memory;
// The WebM muxer's output for a writable: straight to the file on disk, or into a memory file.
export const muxTarget = (ws, { FileSystemWritableFileStreamTarget, StreamTarget }) =>
  ws.memory ? new StreamTarget({ onData: (data, position) => ws.writeAt(data, position) }) : new FileSystemWritableFileStreamTarget(ws);
