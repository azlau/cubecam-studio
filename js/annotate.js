// Annotation workspace: frame-accurate player, face tracks with keyframes, cube state editor.
import { $, $$, esc, fmtBytes, fmtDur, fmtDate, toast, confirmDialog, debounce, uid } from './util.js';
import { store, LABELS_FORMAT } from './store.js';
import { FACES, COLORS, COLOR_KEYS, FACE_NAMES, faceStickers, setFaceFromLocal, validate, solved, centersOnly, applyAlg, remapAlg, orientationText, DEFAULT_ORIENTATION, rgb2lab, dE, REF_LAB } from './cube.js';
import { orientPicker } from './orient-ui.js';

let opts = {}, A = null, bound = false, raf = 0;
const video = $('#annVideo'), cv = $('#annCanvas'), ctx = cv.getContext('2d'), stage = $('#annStage');
const tl = $('#timeline'), tctx = tl.getContext('2d');
const grab = document.createElement('canvas'), gctx = grab.getContext('2d', { willReadFrequently: true });
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
const typing = e => e.target.closest('input, textarea, select, [contenteditable]');

/* ================= lifecycle ================= */
export function initAnnotator(o) {
  opts = o;
  if (bound) return; bound = true;
  bindStage(); bindTransport(); bindTimeline(); bindKeys();
  $('#annBack').onclick = () => opts.onClose?.();
  $('#annHelp').onclick = showHelp;
  $$('.ann-side .tabs button').forEach(b => b.onclick = () => setTab(b.dataset.tab));
  new ResizeObserver(() => { if (A) { A.L = layout(); applyView(); requestRender(); } }).observe(stage);
  new ResizeObserver(() => A && drawTimeline()).observe(tl);
  video.addEventListener('play', updateTransport); video.addEventListener('pause', () => { updateTransport(); renderSide(); });
}

export async function openAnnotator({ id, dir }) {
  await closeAnnotator();
  const [meta, labels, fr, file] = await Promise.all([store.readJSON(dir, 'meta.json'), store.readJSON(dir, 'labels.json'), store.readJSON(dir, 'frames.json'), store.file(dir, 'video.webm')]);
  if (!file) throw new Error('video.webm is missing in this recording folder');
  A = {
    id, dir, meta: meta || {}, labels: normalize(labels, id), frames: fr?.timestamps_us || null, url: URL.createObjectURL(file),
    cur: 0, sel: null, mode: 'select', pending: [], mouse: null, undo: [], redo: [], view: { z: 1, tx: 0, ty: 0 }, paint: 'W', tab: A?.tab || 'faces', dirty: false,
  };
  video.src = A.url;
  await new Promise((res, rej) => { video.onloadedmetadata = res; video.onerror = () => rej(new Error('This browser cannot play the video file.')); });
  if (!A.frames) { // recordings from elsewhere: assume constant frame rate
    const fps = A.meta.video?.fps_nominal || 30, n = Math.max(1, Math.round(video.duration * fps));
    A.frames = Array.from({ length: n }, (_, i) => Math.round(i * 1e6 / fps)); A.approx = true;
  }
  A.L = layout();
  $('#annTitle').textContent = A.meta.name || id;
  const v = A.meta.video || {};
  $('#annSub').textContent = [v.width && `${v.width}×${v.height}`, `${A.frames.length} frames`, fmtDur(video.duration), fmtBytes(file.size), A.meta.conditions?.lighting].filter(Boolean).join(' · ');
  $('#tFrame').max = A.frames.length - 1; $('#tTotal').textContent = `/ ${A.frames.length - 1}`;
  setSave('', 'Saved'); setTab(A.tab); applyView();
  if (!A.labels.tracks.length) A.sel = null; else A.sel = A.labels.tracks[0].id;
  video.requestVideoFrameCallback(onVideoFrame);
  seek(0);
  window.__ann = A; // for automated tests
}

export async function closeAnnotator() {
  if (!A) return;
  await saveNow.flush();
  video.pause(); video.removeAttribute('src'); video.load();
  URL.revokeObjectURL(A.url); A = null;
}

function normalize(l, id) {
  l = l || {};
  const out = { format: LABELS_FORMAT, version: 1, recording: id, ...l };
  out.cube = { state: centersOnly(DEFAULT_ORIENTATION), source: 'manual', scramble: null, ...(l.cube || {}) };
  // labels written before orientations existed used white top, green front for scrambles
  const legacy = l.cube?.source === 'scramble' ? { top: 'W', front: 'G' } : DEFAULT_ORIENTATION;
  try { if (!out.cube.orientation) throw 0; solved(out.cube.orientation); } catch { out.cube.orientation = legacy; }
  if (!out.cube.state || out.cube.state.length !== 54) out.cube.state = centersOnly(out.cube.orientation);
  out.tracks = (l.tracks || []).map(t => ({ id: t.id || uid(), face: t.face || 'F', rot: t.rot | 0, keyframes: (t.keyframes || []).map(k => ({ f: k.f, corners: k.corners, occluded: k.occluded || [], ...(k.gap ? { gap: true } : {}) })).sort((a, b) => a.f - b.f) }));
  return out;
}

/* ================= saving & undo ================= */
function setSave(cls, txt) { const s = $('#saveState'); s.className = 'save-state ' + cls; s.textContent = txt; }
function serialize(a) {
  const st = a.labels.cube.state, r5 = v => Math.round(v * 1e5) / 1e5;
  const tracks = a.labels.tracks.filter(t => t.keyframes.length).map(t => ({
    id: t.id, face: t.face, rot: t.rot, colors: faceStickers(st, t.face, t.rot).join(''),
    keyframes: t.keyframes.map(k => ({ f: k.f, t_us: a.frames[k.f], corners: k.corners.map(p => [r5(p[0]), r5(p[1])]), occluded: [...k.occluded].sort((x, y) => x - y), ...(k.gap ? { gap: true } : {}) })),
  }));
  const v = validate(st);
  return {
    format: LABELS_FORMAT, version: 1, recording: a.id, updated: new Date().toISOString(),
    frame_count: a.frames.length, frame_times: a.approx ? 'estimated (no frames.json)' : 'frames.json',
    cube: { ...a.labels.cube, valid: v.ok, unknown_stickers: v.unknown },
    tracks,
  };
}
const saveNow = debounce(async () => {
  if (!A?.dirty) return;
  const a = A; a.dirty = false; setSave('busy', 'Saving…');
  try { await store.writeJSON(a.dir, 'labels.json', serialize(a)); if (A === a && !a.dirty) setSave('', 'Saved'); }
  catch (e) { a.dirty = true; setSave('err', 'Not saved'); toast('Could not save labels: ' + e.message, 'error'); }
}, 600);
function snap() { A.undo.push(JSON.stringify(A.labels)); if (A.undo.length > 300) A.undo.shift(); A.redo = []; }
function changed(side = true) { A.dirty = true; setSave('busy', 'Unsaved'); saveNow(); requestRender(); drawTimeline(); if (side) renderSide(); }
function undo(redo) {
  const from = redo ? A.redo : A.undo, to = redo ? A.undo : A.redo;
  if (!from.length) return toast(redo ? 'Nothing to redo.' : 'Nothing to undo.');
  to.push(JSON.stringify(A.labels)); A.labels = JSON.parse(from.pop());
  if (!A.labels.tracks.some(t => t.id === A.sel)) A.sel = null;
  changed();
}

/* ================= geometry ================= */
function layout() {
  const W = stage.clientWidth, H = stage.clientHeight, vw = video.videoWidth || 16, vh = video.videoHeight || 9, s = Math.min(W / vw, H / vh);
  return { W, H, dw: vw * s, dh: vh * s, ox: (W - vw * s) / 2, oy: (H - vh * s) / 2 };
}
const toScreen = ([x, y]) => [A.view.tx + A.view.z * (A.L.ox + x * A.L.dw), A.view.ty + A.view.z * (A.L.oy + y * A.L.dh)];
const toNorm = (sx, sy) => [((sx - A.view.tx) / A.view.z - A.L.ox) / A.L.dw, ((sy - A.view.ty) / A.view.z - A.L.oy) / A.L.dh];
function applyView() {
  if (!A) return;
  video.style.transform = `translate(${A.view.tx}px, ${A.view.ty}px) scale(${A.view.z})`;
  const zp = $('#zoomPill'); zp.hidden = A.view.z === 1; zp.textContent = `${Math.round(A.view.z * 100)}% · F to fit`;
}
// projective map of the unit square onto quad q = [TL, TR, BR, BL]
function homog(q) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
  let g = 0, h = 0; const den = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(den) > 1e-12) { g = (dx3 * dy2 - dx2 * dy3) / den; h = (dx1 * dy3 - dx3 * dy1) / den; }
  const a = x1 - x0 + g * x1, b = x3 - x0 + h * x3, d = y1 - y0 + g * y1, e = y3 - y0 + h * y3;
  return (u, v) => { const w = g * u + h * v + 1; return [(a * u + b * v + x0) / w, (d * u + e * v + y0) / w]; };
}
function orderCorners(pts) {
  const cx = pts.reduce((s, p) => s + p[0], 0) / 4, cy = pts.reduce((s, p) => s + p[1], 0) / 4;
  const s = pts.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  const k = s.reduce((bi, p, i) => p[0] + p[1] < s[bi][0] + s[bi][1] ? i : bi, 0);
  return [...s.slice(k), ...s.slice(0, k)];
}
function inPoly(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/* ================= tracks ================= */
const track = id => A.labels.tracks.find(t => t.id === id);
const selTrack = () => track(A.sel);
// Pose of a track at frame f: exact at keyframes, linear between keyframes unless the later one starts a gap.
function trackAt(t, f) {
  const ks = t.keyframes; let i = -1;
  for (let j = 0; j < ks.length && ks[j].f <= f; j++) i = j;
  if (i < 0) return null;
  const a = ks[i];
  if (a.f === f) return { corners: a.corners, occ: a.occluded, key: true };
  const b = ks[i + 1];
  if (!b || b.gap) return null;
  const u = (f - a.f) / (b.f - a.f);
  return { corners: a.corners.map((p, j) => [p[0] + (b.corners[j][0] - p[0]) * u, p[1] + (b.corners[j][1] - p[1]) * u]), occ: a.occluded, key: false };
}
function setKey(t, f, corners, occ) {
  let k = t.keyframes.find(x => x.f === f);
  if (k) { k.corners = corners; if (occ) k.occluded = occ; }
  else { k = { f, corners, occluded: (occ || []).slice() }; t.keyframes.push(k); t.keyframes.sort((a, b) => a.f - b.f); }
  return k;
}
function nearestKey(t, f) { return t.keyframes.reduce((b, k) => !b || Math.abs(k.f - f) < Math.abs(b.f - f) ? k : b, null); }
function visibleTracks(f = A.cur) { return A.labels.tracks.map(t => ({ t, at: trackAt(t, f) })).filter(x => x.at); }

/* ================= color sampling ================= */
function sampleCells(corners) {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (grab.width !== vw || grab.height !== vh) { grab.width = vw; grab.height = vh; }
  gctx.drawImage(video, 0, 0, vw, vh);
  const H = homog(corners.map(([x, y]) => [x * vw, y * vh]));
  const side = (dist(H(0, 0), H(1, 0)) + dist(H(0, 1), H(1, 1)) + dist(H(0, 0), H(0, 1)) + dist(H(1, 0), H(1, 1))) / 12;
  const rad = Math.max(1, Math.round(side * 0.16)), out = [];
  for (let k = 0; k < 9; k++) {
    const [px, py] = H((k % 3 + 0.5) / 3, (Math.floor(k / 3) + 0.5) / 3);
    const x0 = clamp(Math.round(px - rad), 0, vw - 1), y0 = clamp(Math.round(py - rad), 0, vh - 1), w = clamp(2 * rad + 1, 1, vw - x0), h = clamp(2 * rad + 1, 1, vh - y0);
    const d = gctx.getImageData(x0, y0, w, h).data; let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) { if (d[i] > 250 && d[i + 1] > 250 && d[i + 2] > 250) continue; r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
    out.push(n ? rgb2lab(r / n, g / n, b / n) : null);
  }
  return out;
}
const nearestColor = lab => COLOR_KEYS.reduce((b, k) => dE(lab, REF_LAB[k]) < dE(lab, REF_LAB[b]) ? k : b, 'W');
function suggest(corners, excludeFaces) {
  const labs = sampleCells(corners), st = A.labels.cube.state;
  let best = { face: 'F', rot: 0, cost: Infinity };
  for (const face of FACES) for (let rot = 0; rot < 4; rot++) {
    const s = faceStickers(st, face, rot); let cost = excludeFaces.has(face) ? 400 : 0;
    labs.forEach((lab, k) => { cost += !lab ? 0 : s[k] === '?' ? 22 : dE(lab, REF_LAB[s[k]]); });
    if (cost < best.cost) best = { face, rot, cost };
  }
  return best;
}

/* ================= rendering ================= */
function requestRender() { if (!raf) raf = requestAnimationFrame(render); }
function render() {
  raf = 0; if (!A) return;
  const dpr = devicePixelRatio || 1, W = stage.clientWidth, H = stage.clientHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  const st = A.labels.cube.state;
  for (const { t, at } of visibleTracks()) {
    const sel = t.id === A.sel, S = at.corners.map(toScreen), Hm = homog(S);
    ctx.beginPath(); S.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.closePath();
    ctx.fillStyle = sel ? 'rgba(91,140,255,.12)' : 'rgba(255,255,255,.04)'; ctx.fill();
    ctx.lineWidth = sel ? 2.2 : 1.4; ctx.strokeStyle = sel ? '#5b8cff' : 'rgba(255,255,255,.8)'; ctx.stroke();
    ctx.lineWidth = 1; ctx.strokeStyle = sel ? 'rgba(91,140,255,.6)' : 'rgba(255,255,255,.35)'; ctx.beginPath();
    for (let i = 1; i < 3; i++) { ctx.moveTo(...Hm(i / 3, 0)); ctx.lineTo(...Hm(i / 3, 1)); ctx.moveTo(...Hm(0, i / 3)); ctx.lineTo(...Hm(1, i / 3)); }
    ctx.stroke();
    const cols = faceStickers(st, t.face, t.rot), occ = new Set(at.occ), cell = Math.min(dist(S[0], S[1]), dist(S[0], S[3])) / 3, r = clamp(cell * 0.2, 3.5, 13);
    cols.forEach((c, k) => {
      const [x, y] = Hm((k % 3 + 0.5) / 3, (Math.floor(k / 3) + 0.5) / 3), o = occ.has(k);
      ctx.globalAlpha = o ? 0.45 : 1;
      ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fillStyle = COLORS[c].hex; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.stroke();
      if (o) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x - r * 1.2, y - r * 1.2); ctx.lineTo(x + r * 1.2, y + r * 1.2); ctx.moveTo(x + r * 1.2, y - r * 1.2); ctx.lineTo(x - r * 1.2, y + r * 1.2); ctx.stroke(); }
      else if (r >= 8) { ctx.fillStyle = COLORS[c].ink; ctx.font = `700 ${Math.round(r * 1.05)}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(c === '?' ? '?' : c, x, y + 0.5); }
      ctx.globalAlpha = 1;
    });
    const center = st[FACES.indexOf(t.face) * 9 + 4], label = `${t.face} · ${COLORS[center].name}${at.key ? ' ◆' : ''}`;
    ctx.font = '600 12px system-ui'; const tw = ctx.measureText(label).width, top = S.reduce((m, p) => p[1] < m[1] ? p : m, S[0]);
    const lx = clamp(top[0] - tw / 2 - 8, 4, W - tw - 20), ly = clamp(top[1] - 30, 4, H - 24);
    ctx.fillStyle = sel ? '#5b8cff' : 'rgba(15,17,21,.85)'; roundRect(lx, ly, tw + 16, 22, 11); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(label, lx + 8, ly + 11.5);
    if (sel) S.forEach((p, j) => {
      ctx.beginPath(); ctx.rect(p[0] - 5.5, p[1] - 5.5, 11, 11);
      ctx.fillStyle = at.key ? '#fff' : 'rgba(15,17,21,.9)'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#5b8cff'; ctx.stroke();
      if (j === 0) { ctx.fillStyle = '#5b8cff'; ctx.beginPath(); ctx.arc(p[0], p[1], 2.2, 0, 7); ctx.fill(); }
    });
  }
  if (A.mode === 'new') {
    const P = A.pending.map(toScreen);
    if (A.mouse && P.length < 4) P.push(A.mouse);
    ctx.setLineDash([6, 5]); ctx.strokeStyle = '#ffd500'; ctx.lineWidth = 1.6; ctx.beginPath();
    P.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); if (P.length === 4) ctx.closePath(); ctx.stroke(); ctx.setLineDash([]);
    A.pending.map(toScreen).forEach(p => { ctx.beginPath(); ctx.arc(p[0], p[1], 5, 0, 7); ctx.fillStyle = '#ffd500'; ctx.fill(); ctx.strokeStyle = '#000'; ctx.lineWidth = 1.5; ctx.stroke(); });
  }
  const mp = $('#modePill');
  mp.hidden = A.mode !== 'new';
  if (A.mode === 'new') mp.textContent = `Click the 4 corners of one face (${A.pending.length}/4) · Esc cancels`;
}
function roundRect(x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }

/* ================= stage interaction ================= */
let drag = null;
function stagePoint(e) { const r = stage.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
function bindStage() {
  cv.addEventListener('contextmenu', e => e.preventDefault());
  cv.addEventListener('pointerdown', e => {
    if (!A) return;
    const p = stagePoint(e);
    if (e.button === 1 || e.button === 2 || (e.button === 0 && e.altKey)) { drag = { kind: 'pan', p, tx: A.view.tx, ty: A.view.ty }; cv.setPointerCapture(e.pointerId); return; }
    if (e.button !== 0) return;
    video.pause();
    if (A.mode === 'new') {
      A.pending.push(toNorm(...p).map(v => clamp(v, 0, 1)));
      if (A.pending.length === 4) finishNew(); else requestRender();
      return;
    }
    const t = selTrack(), at = t && trackAt(t, A.cur);
    if (at) {
      const S = at.corners.map(toScreen), j = S.findIndex(q => dist(q, p) < 10);
      if (j >= 0) { snap(); drag = { kind: 'corner', t, j }; cv.setPointerCapture(e.pointerId); return; }
    }
    const hit = visibleTracks().reverse().find(({ at }) => inPoly(p, at.corners.map(toScreen)));
    if (hit) {
      if (A.sel !== hit.t.id) { A.sel = hit.t.id; renderSide(); drawTimeline(); }
      snap(); drag = { kind: 'move', t: hit.t, start: toNorm(...p), base: hit.at.corners.map(c => c.slice()), occ: hit.at.occ, moved: false };
      cv.setPointerCapture(e.pointerId);
    } else if (A.sel) { A.sel = null; renderSide(); drawTimeline(); }
    requestRender();
  });
  cv.addEventListener('pointermove', e => {
    if (!A) return;
    const p = stagePoint(e); A.mouse = p;
    if (!drag) {
      if (A.mode === 'new') return requestRender();
      const t = selTrack(), at = t && trackAt(t, A.cur);
      const onHandle = at && at.corners.map(toScreen).some(q => dist(q, p) < 10);
      cv.style.cursor = onHandle ? 'grab' : visibleTracks().some(({ at }) => inPoly(p, at.corners.map(toScreen))) ? 'move' : 'crosshair';
      return;
    }
    if (drag.kind === 'pan') { A.view.tx = drag.tx + p[0] - drag.p[0]; A.view.ty = drag.ty + p[1] - drag.p[1]; applyView(); requestRender(); return; }
    const n = toNorm(...p).map(v => clamp(v, 0, 1));
    if (drag.kind === 'corner') {
      const at = trackAt(drag.t, A.cur); if (!at) return;
      const c = at.corners.map(q => q.slice()); c[drag.j] = n; setKey(drag.t, A.cur, c, at.occ.slice());
    } else {
      const dx = n[0] - drag.start[0], dy = n[1] - drag.start[1];
      if (!drag.moved && Math.hypot(dx * A.L.dw, dy * A.L.dh) * A.view.z < 3) return;
      drag.moved = true; setKey(drag.t, A.cur, drag.base.map(q => [clamp(q[0] + dx, 0, 1), clamp(q[1] + dy, 0, 1)]), drag.occ.slice());
    }
    A.dirty = true; setSave('busy', 'Unsaved'); requestRender();
  });
  const end = () => {
    if (!drag || !A) { drag = null; return; }
    const d = drag; drag = null;
    if (d.kind === 'move' && !d.moved) { A.undo.pop(); return; }
    if (d.kind !== 'pan') changed();
  };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  cv.addEventListener('dblclick', e => {
    if (!A || A.mode !== 'select') return;
    const t = selTrack(), at = t && trackAt(t, A.cur); if (!at) return;
    const p = stagePoint(e), Hm = homog(at.corners.map(toScreen));
    for (let k = 0; k < 9; k++) { const c = Hm((k % 3 + 0.5) / 3, (Math.floor(k / 3) + 0.5) / 3), cell = dist(Hm(0, 0), Hm(1 / 3, 0)); if (dist(c, p) < cell * 0.45) { toggleOcc(k); break; } }
  });
  cv.addEventListener('wheel', e => {
    if (!A) return; e.preventDefault();
    const p = stagePoint(e), z = clamp(A.view.z * Math.exp(-e.deltaY * 0.0015), 1, 8), k = z / A.view.z;
    A.view.tx = p[0] - (p[0] - A.view.tx) * k; A.view.ty = p[1] - (p[1] - A.view.ty) * k; A.view.z = z;
    if (z === 1) { A.view.tx = 0; A.view.ty = 0; }
    applyView(); requestRender();
  }, { passive: false });
}
function fit() { A.view = { z: 1, tx: 0, ty: 0 }; applyView(); requestRender(); }

/* ================= actions ================= */
function startNew() { if (!A) return; video.pause(); A.mode = 'new'; A.pending = []; requestRender(); }
function cancelNew() { A.mode = 'select'; A.pending = []; requestRender(); }
function finishNew() {
  const corners = orderCorners(A.pending);
  A.mode = 'select'; A.pending = [];
  const used = new Set(visibleTracks().map(x => x.t.face));
  const s = suggest(corners, used);
  snap();
  const t = { id: uid(), face: s.face, rot: s.rot, keyframes: [{ f: A.cur, corners, occluded: [] }] };
  A.labels.tracks.push(t); A.sel = t.id; setTab('faces'); changed();
  toast(`Added ${FACE_NAMES[s.face]} face. Check the colors; R rotates.`);
}
function rotate(d) { const t = selTrack(); if (!t) return; snap(); t.rot = (t.rot + d + 4) % 4; changed(); }
function setFace(face) { const t = selTrack(); if (!t || t.face === face) return; snap(); t.face = face; changed(); }
function addKey() {
  const t = selTrack(); if (!t) return toast('Select a face first.');
  const at = trackAt(t, A.cur);
  if (at?.key) return toast('There is already a keyframe here.');
  snap(); const src = at || nearestKey(t, A.cur);
  setKey(t, A.cur, src.corners.map(q => q.slice()), (at ? at.occ : src.occluded).slice()); changed();
}
function delKey() {
  const t = selTrack(); if (!t) return;
  const i = t.keyframes.findIndex(k => k.f === A.cur);
  if (i < 0) return toast('No keyframe on this frame. Use [ and ] to jump to one.');
  snap(); t.keyframes.splice(i, 1);
  if (t.keyframes[0]?.gap) delete t.keyframes[0].gap;
  if (!t.keyframes.length) { A.labels.tracks = A.labels.tracks.filter(x => x !== t); A.sel = null; }
  changed();
}
function toggleGap() {
  const t = selTrack(); if (!t) return;
  const i = t.keyframes.findIndex(k => k.f === A.cur);
  if (i <= 0) return toast(i === 0 ? 'The first keyframe cannot start a gap.' : 'Go to a keyframe to mark a gap before it.');
  snap(); const k = t.keyframes[i]; if (k.gap) delete k.gap; else k.gap = true; changed();
}
async function delTrack() {
  const t = selTrack(); if (!t) return;
  if (t.keyframes.length > 1 && !await confirmDialog({ title: 'Delete face track?', body: `This removes all ${t.keyframes.length} keyframes of the ${FACE_NAMES[t.face]} face track.`, ok: 'Delete', danger: true })) return;
  snap(); A.labels.tracks = A.labels.tracks.filter(x => x !== t); A.sel = null; changed();
}
function toggleOcc(k) {
  const t = selTrack(), at = t && trackAt(t, A.cur); if (!at) return toast('The selected face is not labeled on this frame.');
  snap(); const occ = new Set(at.occ); occ.has(k) ? occ.delete(k) : occ.add(k);
  setKey(t, A.cur, at.corners.map(q => q.slice()), [...occ]); changed();
}
async function fillFromImage() {
  const t = selTrack(), at = t && trackAt(t, A.cur); if (!at) return toast('The selected face is not labeled on this frame.');
  const labs = sampleCells(at.corners), occ = new Set(at.occ), st = A.labels.cube.state;
  const cur = faceStickers(st, t.face, t.rot), guess = labs.map((l, k) => k === 4 || occ.has(k) || !l ? null : nearestColor(l));
  const overwrite = guess.some((g, k) => g && cur[k] !== '?' && cur[k] !== g);
  let write = guess.map((g, k) => g && (cur[k] === '?') ? g : null);
  if (overwrite && await confirmDialog({ title: 'Replace known stickers?', body: 'Some stickers already have a different color in the cube state. Replace them with the colors seen in this frame?', ok: 'Replace' })) write = guess;
  const n = write.filter(Boolean).length;
  if (!n) return toast('No unknown stickers to fill on this face.');
  snap(); A.labels.cube.state = setFaceFromLocal(st, t.face, t.rot, write); A.labels.cube.source = 'manual'; changed();
  toast(`Filled ${n} sticker${n > 1 ? 's' : ''} from the image. Check them in the Cube state tab.`, 'ok');
}
function jumpKey(d) {
  const t = selTrack(); const fs = (t ? t.keyframes : A.labels.tracks.flatMap(x => x.keyframes)).map(k => k.f).sort((a, b) => a - b);
  const f = d > 0 ? fs.find(x => x > A.cur) : fs.reverse().find(x => x < A.cur);
  if (f != null) seek(f);
}
function cycleTrack() {
  const vis = visibleTracks().map(x => x.t), list = vis.length ? vis : A.labels.tracks; if (!list.length) return;
  const i = list.findIndex(t => t.id === A.sel); A.sel = list[(i + 1) % list.length].id; renderSide(); drawTimeline(); requestRender();
}

/* ================= player ================= */
function nearestFrame(sec) {
  const us = sec * 1e6, F = A.frames; let lo = 0, hi = F.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (F[m] < us) lo = m + 1; else hi = m; }
  return lo > 0 && Math.abs(F[lo - 1] - us) < Math.abs(F[lo] - us) ? lo - 1 : lo;
}
function seek(i) {
  if (!A) return;
  i = clamp(Math.round(i), 0, A.frames.length - 1); A.cur = i;
  video.currentTime = Math.round(A.frames[i] / 1000) / 1000 + 0.0005;
  updateTransport(); requestRender(); drawTimeline(); renderSideSoon();
}
function onVideoFrame(now, md) {
  if (!A || !video.src) return;
  const i = nearestFrame(md.mediaTime);
  if (i !== A.cur) { A.cur = i; updateTransport(); requestRender(); drawTimeline(); if (video.paused) renderSideSoon(); }
  video.requestVideoFrameCallback(onVideoFrame);
}
const renderSideSoon = debounce(() => renderSide(), 80);
function updateTransport() {
  if (!A) return;
  $('#tPlay').innerHTML = `<svg><use href="#i-${video.paused ? 'play' : 'pause'}"/></svg>`;
  if (document.activeElement !== $('#tFrame')) $('#tFrame').value = A.cur;
  const s = A.frames[A.cur] / 1e6; $('#tTime').textContent = `${Math.floor(s / 60)}:${(s % 60).toFixed(3).padStart(6, '0')}`;
}
function bindTransport() {
  $('#tPlay').onclick = () => { if (!A) return; video.paused ? video.play() : video.pause(); };
  $('#tPrev').onclick = e => seek(A.cur - (e.shiftKey ? 10 : 1));
  $('#tNext').onclick = e => seek(A.cur + (e.shiftKey ? 10 : 1));
  $('#tKPrev').onclick = () => jumpKey(-1); $('#tKNext').onclick = () => jumpKey(1);
  $('#tFrame').onchange = () => seek(+$('#tFrame').value);
  $('#tFrame').onkeydown = e => { if (e.key === 'Enter' || e.key === 'Escape') { if (e.key === 'Enter') seek(+$('#tFrame').value); e.target.blur(); } };
  $('#tRate').onchange = () => { video.playbackRate = +$('#tRate').value; };
  $('#tFit').onclick = fit;
  $('#tNew').onclick = startNew;
}

/* ================= timeline ================= */
let tlGeo = null, scrub = false;
function drawTimeline() {
  if (!A) return;
  const dpr = devicePixelRatio || 1, W = tl.clientWidth, H = tl.clientHeight;
  if (tl.width !== Math.round(W * dpr) || tl.height !== Math.round(H * dpr)) { tl.width = Math.round(W * dpr); tl.height = Math.round(H * dpr); }
  const c = tctx; c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
  const LBL = 128, N = A.frames.length, x0 = LBL, x1 = W - 14, X = f => x0 + (x1 - x0) * (N > 1 ? f / (N - 1) : 0);
  const tracks = A.labels.tracks, rowH = clamp((H - 34) / Math.max(3, tracks.length), 10, 22), st = A.labels.cube.state;
  c.fillStyle = '#12151b'; c.fillRect(0, 0, W, 22);
  const dur = A.frames[N - 1] / 1e6, step = [1, 2, 5, 10, 15, 30, 60].find(s => (x1 - x0) / (dur / s) > 56) || 120;
  c.font = '11px ui-monospace, Menlo, monospace'; c.fillStyle = '#6b7383'; c.strokeStyle = '#2a303b'; c.textBaseline = 'middle';
  for (let s = 0; s <= dur; s += step) { const x = X(nearestFrame(s)); c.beginPath(); c.moveTo(x, 14); c.lineTo(x, H); c.stroke(); c.fillText(`${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`, x + 3, 9); }
  c.fillStyle = '#98a1b0'; c.font = '600 11px system-ui'; c.fillText('FACE TRACKS', 12, 10);
  const rows = [];
  tracks.forEach((t, i) => {
    const y = 28 + i * rowH, sel = t.id === A.sel, col = COLORS[st[FACES.indexOf(t.face) * 9 + 4]].hex;
    if (sel) { c.fillStyle = 'rgba(91,140,255,.12)'; c.fillRect(0, y - 1, W, rowH); }
    c.fillStyle = col; c.fillRect(12, y + rowH / 2 - 5, 10, 10);
    if (rowH >= 14) { c.fillStyle = sel ? '#e8eaef' : '#98a1b0'; c.font = `${sel ? 600 : 500} 11.5px system-ui`; c.fillText(`${t.face} · ${COLORS[st[FACES.indexOf(t.face) * 9 + 4]].name}`, 28, y + rowH / 2); }
    const ks = t.keyframes, bh = Math.min(8, rowH - 6);
    c.fillStyle = col; c.globalAlpha = 0.75;
    ks.forEach((k, j) => { const n = ks[j + 1]; if (n && !n.gap) c.fillRect(X(k.f), y + rowH / 2 - bh / 2, Math.max(1, X(n.f) - X(k.f)), bh); });
    c.globalAlpha = 1;
    ks.forEach(k => { const x = X(k.f), m = y + rowH / 2, s = Math.min(5, rowH / 2 - 1); c.beginPath(); c.moveTo(x, m - s); c.lineTo(x + s, m); c.lineTo(x, m + s); c.lineTo(x - s, m); c.closePath(); c.fillStyle = '#fff'; c.fill(); c.strokeStyle = '#000'; c.lineWidth = 1; c.stroke(); });
    rows.push({ id: t.id, y0: y - 1, y1: y + rowH - 1 });
  });
  if (!tracks.length) { c.fillStyle = '#6b7383'; c.font = '12px system-ui'; c.fillText('No faces labeled yet. Press N or click "New face" to label the first one.', x0 + 4, 52); }
  const px = X(A.cur); c.strokeStyle = '#ff4757'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(px, 0); c.lineTo(px, H); c.stroke();
  c.fillStyle = '#ff4757'; c.beginPath(); c.moveTo(px - 5, 0); c.lineTo(px + 5, 0); c.lineTo(px, 7); c.closePath(); c.fill();
  tlGeo = { LBL, rows, inv: x => (x - x0) / (x1 - x0) * (N - 1) };
}
function bindTimeline() {
  const at = e => { const r = tl.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  tl.addEventListener('pointerdown', e => {
    if (!A || !tlGeo) return;
    const [x, y] = at(e), row = tlGeo.rows.find(r => y >= r.y0 && y < r.y1);
    if (row) { A.sel = row.id; renderSide(); requestRender(); }
    if (x >= tlGeo.LBL - 4) { video.pause(); scrub = true; tl.setPointerCapture(e.pointerId); seek(tlGeo.inv(x)); }
    else drawTimeline();
  });
  tl.addEventListener('pointermove', e => { if (scrub && A) seek(tlGeo.inv(at(e)[0])); });
  tl.addEventListener('pointerup', () => { scrub = false; });
}

/* ================= keyboard ================= */
function bindKeys() {
  document.addEventListener('keydown', e => {
    if (!A || $('#v-annotate').hidden || typing(e) || $('#dlg').open) return;
    const k = e.key, mod = e.ctrlKey || e.metaKey;
    const act = {
      ' ': () => video.paused ? video.play() : video.pause(),
      ArrowLeft: () => seek(A.cur - (e.shiftKey ? 10 : 1)), ArrowRight: () => seek(A.cur + (e.shiftKey ? 10 : 1)),
      Home: () => seek(0), End: () => seek(A.frames.length - 1),
      n: startNew, N: startNew, Escape: () => A.mode === 'new' ? cancelNew() : (A.sel = null, renderSide(), drawTimeline(), requestRender()),
      r: () => rotate(1), R: () => rotate(-1), k: addKey, K: addKey, g: toggleGap, G: toggleGap,
      Delete: () => e.shiftKey ? delTrack() : delKey(), Backspace: () => e.shiftKey ? delTrack() : delKey(),
      '[': () => jumpKey(-1), ']': () => jumpKey(1), Tab: cycleTrack, f: fit, F: fit, c: fillFromImage, '?': showHelp,
    };
    if (mod && (k === 'z' || k === 'Z')) { e.preventDefault(); return undo(e.shiftKey); }
    if (mod && k === 'y') { e.preventDefault(); return undo(true); }
    if (mod && k === 's') { e.preventDefault(); return saveNow.flush(); }
    if (mod || e.altKey) return;
    if (/^[1-6]$/.test(k)) { e.preventDefault(); return setFace(FACES[+k - 1]); }
    if (act[k]) { e.preventDefault(); act[k](); }
  });
}
function showHelp() {
  const d = $('#dlg'); d.className = 'wide';
  const rows = [['N', 'Label a new face: click its 4 corners'], ['Drag corner / face', 'Adjust; creates a keyframe on this frame'], ['Double-click sticker', 'Mark as covered (occluded)'],
    ['R / Shift R', 'Rotate sticker layout'], ['1 – 6', 'Set face U R F D L B'], ['C', 'Fill unknown stickers from the image'], ['K', 'Add keyframe here'], ['Delete', 'Delete keyframe here (Shift: whole track)'],
    ['G', 'Toggle gap before this keyframe (face hidden in between)'], ['← / →', 'Previous / next frame (Shift: 10)'], ['[ / ]', 'Previous / next keyframe'], ['Space', 'Play / pause'],
    ['Tab', 'Select next face'], ['Wheel · right-drag', 'Zoom · pan (F to fit)'], ['Ctrl Z / Ctrl Shift Z', 'Undo / redo']];
  d.innerHTML = `<form method="dialog"><h3>Labeling shortcuts</h3><dl class="keys">${rows.map(([a, b]) => `<dt>${a.split(' / ').map(x => `<kbd>${esc(x)}</kbd>`).join(' / ')}</dt><dd>${esc(b)}</dd>`).join('')}</dl>
    <p class="mut sm" style="margin-top:14px">Labels are interpolated between keyframes. Add a keyframe whenever the overlay drifts off the stickers; every 10–20 frames is typical for slow motion.</p>
    <div class="dlg-actions"><button class="btn primary" value="ok">Got it</button></div></form>`;
  d.onclose = () => { d.className = ''; };
  d.showModal();
}

/* ================= side panel ================= */
function setTab(tab) {
  if (A) A.tab = tab;
  $$('.ann-side .tabs button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  $$('.ann-side .tabpanel').forEach(p => p.hidden = p.id !== 'tab-' + tab);
  renderSide();
}
function renderSide() {
  if (!A) return;
  if (A.tab === 'faces') renderFaces(); else if (A.tab === 'cube') { renderCube(); mountOrient(); } else renderDetails();
}
const centerOf = f => A.labels.cube.state[FACES.indexOf(f) * 9 + 4];
function renderFaces() {
  const st = A.labels.cube.state, tracks = A.labels.tracks, covered = new Set(tracks.map(t => t.face)), vis = new Set(visibleTracks().map(x => x.t.id));
  const t = selTrack(), at = t && trackAt(t, A.cur);
  const used = new Set(visibleTracks().filter(x => x.t !== t).map(x => x.t.face));
  let ed = '';
  if (t) {
    const cols = faceStickers(st, t.face, t.rot), occ = new Set(at?.occ || []), ks = t.keyframes;
    const status = at ? (at.key ? 'Keyframe on this frame' : 'Interpolated on this frame') : 'Not labeled on this frame';
    ed = `<div class="sec editor">
      <h3>${esc(FACE_NAMES[t.face])} face · ${esc(COLORS[centerOf(t.face)].name)} center <span class="mut sm">${ks.length} key${ks.length === 1 ? '' : 's'} · ${ks[0].f}–${ks.at(-1).f}</span></h3>
      <div class="face-pick" role="group" aria-label="Which face is this">${FACES.split('').map((f, i) => { const c = COLORS[centerOf(f)]; return `<button data-face="${f}" aria-pressed="${f === t.face}" class="${used.has(f) ? 'used' : ''}" style="background:${c.hex};color:${c.ink}" title="${FACE_NAMES[f]} (${i + 1})">${f}<br>${i + 1}</button>`; }).join('')}</div>
      <div class="ed-row">
        <div class="mini" role="group" aria-label="Stickers as seen in the image; click to mark covered">${cols.map((c, k) => `<button data-occ="${k}" class="${occ.has(k) ? 'occ' : ''}" style="background:${COLORS[c].hex};color:${COLORS[c].ink}" aria-pressed="${occ.has(k)}" title="${COLORS[c].name}${occ.has(k) ? ' (covered)' : ''}" ${at ? '' : 'disabled'}>${c}</button>`).join('')}</div>
        <div class="ed-actions">
          <div class="row"><button class="btn sm" data-act="rotL" title="Rotate left (Shift R)" aria-label="Rotate left"><svg style="transform:scaleX(-1)"><use href="#i-rot"/></svg></button><button class="btn sm" data-act="rotR" title="Rotate right (R)" aria-label="Rotate right"><svg><use href="#i-rot"/></svg></button></div>
          <button class="btn sm" data-act="fill" title="Fill unknown stickers from the image (C)" ${at ? '' : 'disabled'}>Read colors <kbd>C</kbd></button>
          ${at?.key ? `<button class="btn sm" data-act="delKey">Delete keyframe</button>` : `<button class="btn sm" data-act="addKey"><svg><use href="#i-key"/></svg>Add keyframe</button>`}
          ${at?.key && ks[0].f !== A.cur ? `<label class="switch"><input type="checkbox" data-act="gap" ${ks.find(k => k.f === A.cur)?.gap ? 'checked' : ''}><span></span>Hidden before this key</label>` : ''}
          <button class="btn sm danger" data-act="delTrack"><svg><use href="#i-trash"/></svg>Delete track</button>
        </div>
      </div>
      <p class="mut sm" style="margin:10px 0 0">${status}. Click a sticker to mark it covered by a finger.</p>
    </div>`;
  }
  $('#tab-faces').innerHTML = `
    <div class="sec"><h3>Face coverage <span class="mut sm">${covered.size}/6 labeled</span></h3>
      <div class="cover6">${FACES.split('').map(f => `<div class="${covered.has(f) ? 'on' : ''}"><i style="background:${COLORS[centerOf(f)].hex}"></i>${f}</div>`).join('')}</div></div>
    ${ed}
    <div class="sec"><h3>Face tracks <span class="mut sm">${tracks.length}</span></h3>
      <div class="tlist" role="listbox" aria-label="Face tracks">${tracks.map(x => `<button class="titem" role="option" data-sel="${x.id}" aria-selected="${x.id === A.sel}">
        <i style="background:${COLORS[centerOf(x.face)].hex}"></i><span><b>${x.face}</b> · ${esc(COLORS[centerOf(x.face)].name)}<br><span class="mut sm">${x.keyframes.length} keyframe${x.keyframes.length === 1 ? "" : "s"} · frames ${x.keyframes[0].f}–${x.keyframes.at(-1).f}</span></span>
        <span class="vis ${vis.has(x.id) ? '' : 'no'}">${vis.has(x.id) ? 'in view' : '–'}</span></button>`).join('') || '<p class="mut sm">None yet.</p>'}</div></div>
    <div class="hint"><b>How to label:</b> press <kbd>N</kbd> and click the four corners of a face. The app guesses which face it is from the colors. Check the overlay, then step through frames and drag the corners when they drift; each drag makes a keyframe and frames in between are interpolated. <a href="#" data-act="help">All shortcuts</a></div>`;
}
function renderCube() {
  const st = A.labels.cube.state, v = validate(st), t = selTrack();
  const hl = t ? FACES.indexOf(t.face) : -1;
  const pos = { U: [3, 0], L: [0, 3], F: [3, 3], R: [6, 3], B: [9, 3], D: [3, 6] };
  let cells = '';
  for (const f of FACES) for (let i = 0; i < 9; i++) {
    const idx = FACES.indexOf(f) * 9 + i, c = st[idx], [x, y] = pos[f];
    cells += `<button data-cell="${idx}" class="${i === 4 ? 'center' : ''} ${FACES.indexOf(f) === hl ? 'hl' : ''}" style="grid-column:${x + i % 3 + 1};grid-row:${y + Math.floor(i / 3) + 1};background:${COLORS[c].hex};color:${COLORS[c].ink}" title="${f}${i + 1}: ${COLORS[c].name}">${i === 4 ? f : c === '?' ? '?' : ''}</button>`;
  }
  const status = v.ok ? `<div class="valid ok"><b>Valid cube state.</b> All 54 stickers are consistent; every sticker in a labeled face is known.</div>`
    : `<div class="valid ${v.errors.length ? 'bad' : ''}"><b>${v.errors.length ? 'Impossible state' : `${v.unknown} sticker${v.unknown === 1 ? '' : 's'} unknown`}</b>${v.errors.length ? `<ul>${v.errors.slice(0, 6).map(e => `<li>${esc(e)}</li>`).join('')}</ul>` : '<br><span class="mut sm">Fill them with the palette, or select a face in the video and press <kbd>C</kbd> to read its colors from the image.</span>'}</div>`;
  $('#tab-cube').innerHTML = `${status}
    <div class="counts">${COLOR_KEYS.map(k => `<div><i style="background:${COLORS[k].hex};opacity:${v.counts[k] === 9 ? 1 : .45}"></i>${v.counts[k]}/9</div>`).join('')}</div>
    <div class="net" id="net">${cells}</div>
    <div class="palette" role="group" aria-label="Paint color">${[...COLOR_KEYS, '?'].map(k => `<button data-paint="${k}" aria-pressed="${A.paint === k}" style="background:${COLORS[k].hex};color:${COLORS[k].ink}" title="${COLORS[k].name}">${k}</button>`).join('')}</div>
    <div class="row" style="justify-content:center;margin-bottom:16px"><button class="btn sm" data-act="solved">Set solved</button><button class="btn sm" data-act="clear">Centers only</button></div>
    <div class="field"><span>Apply a scramble to a solved cube held with</span><div id="annOrient"></div></div>
    <label class="field"><span>Scramble</span><textarea id="scr" rows="2" spellcheck="false">${esc(A.scrDraft ?? A.labels.cube.scramble ?? '')}</textarea></label>
    <button class="btn sm" data-act="scramble">Apply scramble</button>
    <p class="mut sm" style="margin-top:14px">Source: <b>${esc(A.labels.cube.source)}</b>${A.labels.cube.source === 'scramble' ? `, held with ${esc(orientationText(A.labels.cube.orientation))}` : ''}. The net shows Up on top, then Left, Front, Right, Back, then Down. Only the relative layout matters; each face is identified by its center color.</p>`;
}
function mountOrient() {
  const el = $('#annOrient'); if (!el) return;
  A.orientDraft = A.orientDraft || { ...A.labels.cube.orientation };
  orientPicker(el, A.orientDraft, (o, old) => {
    A.orientDraft = o;
    const t = $('#scr').value.trim();
    if (t) try { $('#scr').value = A.scrDraft = remapAlg(t, old, o); } catch { /* leave invalid text alone */ }
  });
  $('#scr').oninput = e => { A.scrDraft = e.target.value; };
}
function renderDetails() {
  const m = A.meta, v = m.video || {}, c = m.conditions || {}, L = opts.lists || {};
  const sel = (id, list, val) => `<select data-cond="${id}">${list.map(x => `<option ${x === val ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>`;
  $('#tab-details').innerHTML = `
    <div class="sec"><h3>Recording</h3><dl class="kv">
      <dt>Recorded</dt><dd>${m.created ? fmtDate(m.created) : '–'}</dd><dt>Duration</dt><dd>${fmtDur(v.duration_s)}</dd><dt>Frames</dt><dd>${A.frames.length}${A.approx ? ' (estimated)' : ''}</dd>
      <dt>Resolution</dt><dd>${v.width || '–'}×${v.height || '–'} @ ${v.fps_nominal || '–'} fps</dd><dt>Codec</dt><dd>${esc(v.encoder?.codec || '–')}</dd><dt>Bitrate</dt><dd>${v.encoder ? (v.encoder.bitrate / 1000) + ' kbps' : '–'}</dd>
      <dt>Size</dt><dd>${fmtBytes(v.size_bytes)}</dd><dt>Dropped frames</dt><dd>${v.dropped_frames ?? '–'}</dd><dt>Audio</dt><dd>${v.encoder?.audio ? 'Opus' : 'None'}</dd>
      <dt>Camera</dt><dd>${esc(m.camera?.label || '–')}</dd><dt>Auto adjust</dt><dd>${esc(m.camera?.auto_adjust || '–')}</dd><dt>Folder</dt><dd>${esc(A.id)}</dd></dl></div>
    <div class="sec"><h3>Conditions</h3>
      <label class="field"><span>Name</span><input data-meta="name" value="${esc(m.name || '')}"></label>
      <label class="field"><span>Lighting</span>${sel('lighting', L.lighting || [], c.lighting)}</label>
      <label class="field"><span>Light direction</span>${sel('light_direction', L.direction || [], c.light_direction)}</label>
      <label class="field"><span>Location</span><input data-cond="location" value="${esc(c.location || '')}"></label>
      <div class="field"><span>Background</span><div class="chips">${(L.background || []).map(b => `<button class="chip" data-bg="${esc(b)}" aria-pressed="${(c.background || []).includes(b)}">${esc(b)}</button>`).join('')}</div></div>
      <label class="field"><span>Cube</span><input data-cond="cube" value="${esc(c.cube || '')}"></label>
      <label class="field"><span>Notes</span><textarea data-cond="notes" rows="3">${esc(c.notes || '')}</textarea></label>
    </div>`;
}
const saveMeta = debounce(async () => { if (!A) return; try { await store.writeJSON(A.dir, 'meta.json', A.meta); } catch (e) { toast('Could not save details: ' + e.message, 'error'); } }, 500);

// delegated side-panel events
let painting = false;
$('.ann-side').addEventListener('click', e => {
  if (!A) return;
  const b = e.target.closest('[data-sel],[data-face],[data-occ],[data-act],[data-paint],[data-bg]'); if (!b) return;
  if (b.dataset.sel) { A.sel = b.dataset.sel; const t = selTrack(); if (!trackAt(t, A.cur)) seek(nearestKey(t, A.cur).f); renderSide(); drawTimeline(); requestRender(); }
  else if (b.dataset.face) setFace(b.dataset.face);
  else if (b.dataset.occ) toggleOcc(+b.dataset.occ);
  else if (b.dataset.paint) { A.paint = b.dataset.paint; renderCube(); mountOrient(); }
  else if (b.dataset.bg) { const c = A.meta.conditions = A.meta.conditions || {}; const s = new Set(c.background || []); s.has(b.dataset.bg) ? s.delete(b.dataset.bg) : s.add(b.dataset.bg); c.background = [...s]; b.setAttribute('aria-pressed', s.has(b.dataset.bg)); saveMeta(); }
  else {
    const a = b.dataset.act;
    if (a === 'help') { e.preventDefault(); showHelp(); }
    if (a === 'rotL') rotate(-1); if (a === 'rotR') rotate(1); if (a === 'fill') fillFromImage();
    if (a === 'addKey') addKey(); if (a === 'delKey') delKey(); if (a === 'delTrack') delTrack();
    const o = A.orientDraft || A.labels.cube.orientation;
    if (a === 'solved') { snap(); A.labels.cube = { ...A.labels.cube, state: solved(o), source: 'solved', scramble: null, orientation: o }; changed(); }
    if (a === 'clear') { snap(); A.labels.cube = { ...A.labels.cube, state: centersOnly(o), source: 'manual', scramble: null, orientation: o }; changed(); }
    if (a === 'scramble') {
      const s = $('#scr').value.trim();
      try { const st = applyAlg(solved(o), s); snap(); A.labels.cube = { ...A.labels.cube, state: st, source: 'scramble', scramble: s, orientation: o }; A.scrDraft = null; changed(); toast(`Scramble applied with ${orientationText(o)}.`, 'ok'); }
      catch (err) { toast(err.message, 'error'); }
    }
  }
});
$('.ann-side').addEventListener('change', e => {
  if (!A) return;
  if (e.target.dataset.act === 'gap') toggleGap();
  const k = e.target.dataset.cond, m = e.target.dataset.meta;
  if (k) { (A.meta.conditions = A.meta.conditions || {})[k] = e.target.value || null; saveMeta(); }
  if (m) { A.meta[m] = e.target.value || null; $('#annTitle').textContent = A.meta.name || A.id; saveMeta(); }
});
function paintCell(b) {
  const i = +b.dataset.cell, st = A.labels.cube.state;
  if (st[i] === A.paint) return;
  A.labels.cube.state = st.slice(0, i) + A.paint + st.slice(i + 1); A.labels.cube.source = 'manual';
  b.style.background = COLORS[A.paint].hex; b.style.color = COLORS[A.paint].ink;
  A.dirty = true; setSave('busy', 'Unsaved'); saveNow(); requestRender(); drawTimeline();
}
$('.ann-side').addEventListener('pointerdown', e => { const b = e.target.closest('[data-cell]'); if (!b || !A) return; e.preventDefault(); snap(); painting = true; paintCell(b); });
$('.ann-side').addEventListener('pointerover', e => { const b = e.target.closest('[data-cell]'); if (b && painting && A) paintCell(b); });
document.addEventListener('pointerup', () => { if (!painting) return; painting = false; if (A?.tab === 'cube') { renderCube(); mountOrient(); } });
