// Annotation workspace: frame-accurate player, face tracks with keyframes, cube state editor.
import { $, $$, esc, fmtBytes, fmtDur, fmtDate, toast, confirmDialog, debounce, uid, prefs, yieldNow } from './util.js';
import { store, LABELS_FORMAT } from './store.js';
import { FACES, COLORS, COLOR_KEYS, FACE_NAMES, faceStickers, setFaceFromLocal, localToCanon, validate, solved, centersOnly, applyAlg, invertAlg, remapAlg, orientationText, DEFAULT_ORIENTATION, rgb2lab, dE, REF_LAB } from './cube.js';
import { orientPicker } from './orient-ui.js';
import { detectFaces } from './detect.js';
import { detectAll, cubeTracker, trackerOpts, TRACKER_VERSION, PLATE } from './cubefit.js';
import { FrameSource } from './framesrc.js';
import { calibrate, faceEvidence, defaultModel, loadModel, saveModel, toLin, best as bestColor } from './colors.js';
import { followFace, smoothPath } from './trackrun.js';
import { followCube, smoothPoses, choosePoseKeys, trackedLabels, labelWobble } from './cuberun.js';
import { anchorTilt, ANCHOR } from './anchors.js';
import { labelGrid } from './grid.js';
import { benchmark, stretches, summaryText, isTruth, outlineError, squash, STEEP } from './bench.js';
import { fitPose, fitPoints, predictFaces, estimateFocal, rotvec, rodrigues, fovDeg, cubeEdges, interpPose, cornerPoints, faceFacing, CUBE_CORNERS } from './pose.js';
import { drawCube3D, turn, mm, layerTurn, turnProgress, turnedStickers, turnedLayerEdges, poseStickers } from './cube3d.js';

let poseOn = prefs.get('posePred', true), poseInterp = prefs.get('poseInterp', true), opts = {}, A = null, bound = false, raf = 0, loupeOn = prefs.get('loupe', true), quadZ = prefs.get('quadZoom', 1), quadInner = prefs.get('quadInner', true), quadOthers = prefs.get('quadOthers', true), newGrid = prefs.get('newGrid', true), partSize = Math.max(0, Math.min(8, prefs.get('partSize', 0) | 0)), checkOn = prefs.get('colorCheck', true), wacc = 0, frameSeq = 0, grabSeq = -1;
const video = $('#annVideo'), cv = $('#annCanvas'), ctx = cv.getContext('2d'), stage = $('#annStage');
const tl = $('#timeline'), tctx = tl.getContext('2d');
const grab = document.createElement('canvas'), gctx = grab.getContext('2d', { willReadFrequently: true });
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
// a face corner may lie outside the frame (the face is cut by the edge of the picture): up to half the frame's size
const OUTSIDE = 0.5, clampC = v => clamp(v, -OUTSIDE, 1 + OUTSIDE);
const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
const typing = e => e.target.closest('input, textarea, select, [contenteditable]');

/* ================= lifecycle ================= */
export function initAnnotator(o) {
  opts = o;
  if (bound) return; bound = true;
  bindStage(); bindTransport(); bindTimeline(); bindKeys(); bind3D();
  // capture phase: counted before the input's own handler changes the frame or makes an edit
  const view = $('#v-annotate');
  ['pointerdown', 'wheel'].forEach(ev => view.addEventListener(ev, activity, { capture: true, passive: true }));
  view.addEventListener('pointermove', e => { if (e.buttons) activity(); }, { capture: true, passive: true });
  document.addEventListener('keydown', () => { if (A && !view.hidden) activity(); }, true);
  // while the tracker runs, clicks and wheel steps do nothing (except the Track button and the bar's Stop, which stop it)
  ['pointerdown', 'click', 'dblclick', 'wheel'].forEach(ev => view.addEventListener(ev, e => {
    if (A?.trk && !e.target.closest('#tTrack, #annBack, [data-pact=stop]')) { e.stopPropagation(); if (ev !== 'wheel') e.preventDefault(); }
  }, { capture: true }));
  $('#annBack').onclick = () => opts.onClose?.();
  $('#annHelp').onclick = showHelp;
  $('#annFiles').onclick = () => { if (!A) return; setTab('details'); const el = $('#filesSec'); if (el) { el.scrollIntoView({ block: 'nearest' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1200); } else toast('Try mode keeps nothing in a folder: download the labels and video in Details.'); };
  $('#annUndo').onclick = () => undo(false); $('#annRedo').onclick = () => undo(true);
  $$('.ann-side .tabs button').forEach(b => b.onclick = () => setTab(b.dataset.tab));
  new ResizeObserver(() => { if (A) { A.L = layout(); applyView(); requestRender(); } }).observe(stage);
  new ResizeObserver(() => A && drawTimeline()).observe(tl);
  video.addEventListener('play', updateTransport); video.addEventListener('pause', () => { if (A) seek(nearestFrame(video.currentTime)); updateTransport(); renderSide(); });
}

export async function openAnnotator({ id, dir }) {
  await closeAnnotator();
  const [meta, labels, fr, file] = await Promise.all([store.readJSON(dir, 'meta.json'), store.readJSON(dir, 'labels.json'), store.readJSON(dir, 'frames.json'), store.file(dir, 'video.webm')]);
  if (!file) throw new Error('video.webm is missing in this recording folder');
  A = {
    id, dir, meta: meta || {}, labels: normalize(labels, id), frames: fr?.timestamps_us || null, file, url: URL.createObjectURL(file),
    cur: 0, sel: null, mode: 'select', pending: [], mouse: null, undo: [], redo: [], view: { z: 1, tx: 0, ty: 0 }, ksel: null, tlv: { z: 1, v0: 0 }, hoverHandle: false, paint: 'W', tab: A?.tab || 'faces', dirty: false,
  };
  try { A.ref = await store.readJSON(await dir.getDirectoryHandle('reference'), 'moves.json'); } catch { A.ref = null; }
  A.time = { active_s: +labels?.annotation_time?.active_s || 0, by: { ...(labels?.annotation_time?.by || {}) } }; A.timeSaved = A.time.active_s;
  video.src = A.url;
  await new Promise((res, rej) => { video.onloadedmetadata = res; video.onerror = () => rej(new Error('This browser cannot play the video file.')); });
  if (!A.frames) { // recordings from elsewhere: assume constant frame rate
    const fps = A.meta.video?.fps_nominal || 30, n = Math.max(1, Math.round(video.duration * fps));
    A.frames = Array.from({ length: n }, (_, i) => Math.round(i * 1e6 / fps)); A.approx = true;
  }
  A.L = layout();
  loadPreview(A); // a tracking preview made earlier on this recording (hidden until W)
  autoCalibrate(); // this recording's colors, if enough frames are labeled and they were not learned yet
  $('#annTitle').textContent = A.meta.name || id;
  const v = A.meta.video || {};
  $('#annSub').textContent = [v.width && `${v.width}×${v.height}`, `${A.frames.length} frames`, fmtDur(video.duration), fmtBytes(file.size), A.meta.conditions?.lighting].filter(Boolean).join(' · ');
  $('#tFrame').max = A.frames.length - 1; $('#tTotal').textContent = `/ ${A.frames.length - 1}`;
  setSave('', 'Saved'); setTab(A.tab); applyView(); updateUndo(); $('#tLoupe').setAttribute('aria-pressed', loupeOn);
  if (!A.labels.tracks.length) A.sel = null; else A.sel = A.labels.tracks[0].id;
  video.requestVideoFrameCallback(onVideoFrame);
  seek(0);
  updateTimer(); $('#annTimer').onclick = () => setTab('details');
  window.__ann = A; window.__evidence = evidenceAt; window.__calibrate = calibrateColors; window.__colorModel = () => calibrated() ? cmodel() : null; window.__stateAt = f => stateAt(f); window.__stickers = stickersHere; window.__quadTiles = () => quadTiles(A.L.W, A.L.H); window.__trackAt = trackAt; window.__posePreds = posePreds; window.__tlGeo = () => tlGeo; window.__edited = () => changed(); window.__twists = () => A.labels.tracks.flatMap(t => twists(t.keyframes).map(f => t.face + f)); // for automated tests
}

export async function closeAnnotator() {
  if (!A) return;
  if (A.trk) { A.trk.stop = true; await A.trk.done; }
  if (A.time.active_s - A.timeSaved >= 1) A.dirty = true; // keep the labeling time even if nothing else changed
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
  // sections: from frame f on, the cube is in this state (moves after f apply to it); turns_from (the first version) is one
  // with only the centers
  { const secs = (Array.isArray(out.cube.sections) ? out.cube.sections : []).filter(x => Number.isInteger(x?.f) && x.f > 0 && typeof x.state === 'string' && x.state.length === 54).map(x => ({ f: x.f, state: x.state, source: x.source || 'manual', ...(x.scramble ? { scramble: x.scramble } : {}) }));
    if (Number.isInteger(out.cube.turns_from) && out.cube.turns_from > 0 && !secs.some(x => x.f === out.cube.turns_from)) secs.push({ f: out.cube.turns_from, state: out.cube.state.replace(/./g, (c, i) => i % 9 === 4 ? c : '?'), source: 'turns' });
    delete out.cube.turns_from; secs.sort((a, b) => a.f - b.f);
    out.cube = { ...out.cube }; if (secs.length) out.cube.sections = secs.filter((x, i) => !i || x.f !== secs[i - 1].f); else delete out.cube.sections; }
  const tracks = (l.tracks || []).map(t => ({ id: t.id || uid(), face: FACES.includes(t.face) ? t.face : 'F', rot: t.rot & 3, keyframes: (t.keyframes || []).map(k => ({ f: k.f, corners: k.corners, occluded: k.occluded || [], ...(k.gap ? { gap: true } : {}), ...gridIn(k.grid), ...provIn(k, t) })).sort((a, b) => a.f - b.f) }));
  // one track per face: older files could hold several tracks for the same face
  out.tracks = [];
  for (const t of tracks) { const ex = out.tracks.find(x => x.face === t.face); if (ex) mergeInto(ex, t); else out.tracks.push(t); }
  sortTracks(out.tracks);
  out.pieces = (Array.isArray(l.pieces) ? l.pieces : []).filter(x => Number.isInteger(x?.f) && x.corners?.length === 4 && PART_SIZES.some(([r, c]) => r === x.rows && c === x.cols))
    .map(x => ({ id: x.id || uid(), f: x.f, face: FACES.includes(x.face) ? x.face : null, rows: x.rows, cols: x.cols, corners: x.corners, ...gridIn(x.grid), ...(FACES.includes(x.face) && Array.isArray(x.center) && x.center.length === 2 && x.center[0] < x.rows && x.center[1] < x.cols ? { center: x.center } : FACES.includes(x.face) && x.center === null ? { center: null } : {}) }));
  out.moves = (Array.isArray(l.moves) ? l.moves : []).filter(m => (MOVE_RE.test(m?.move) || m?.move === '?') && Number.isInteger(m.f0) && Number.isInteger(m.f1) && m.f1 > m.f0)
    .map(m => ({ id: m.id || uid(), move: m.move, f0: m.f0, f1: m.f1, src: m.src || 'human', ...(m.src && m.src !== 'human' ? { reviewed: m.reviewed !== false } : {}), ...(m.updated ? { updated: m.updated } : {}), ...(m.by ? { by: m.by } : {}) }))
    .sort((a, b) => a.f0 - b.f0);
  return out;
}

/* ================= provenance ================= */
// Every keyframe remembers where it came from and what a person did to it, so the dataset can tell human labels from
// tool output and measure how much each tool's proposals had to be corrected.
//   src       'human' (corners placed by a person), 'interp' (K on an interpolated frame), 'detect', 'track', 'pose'
//   reviewed  tool keyframes only: false until a person accepts, edits or marks it (K)
//   proposal  tool keyframes only: the tool's face, corners and covered stickers, written in the face's own fixed
//             order (corner at facelet 0, 2, 8, 6) so that re-listing corners (merging tracks, lining up) is no edit
//   updated, by  when a person last changed or confirmed it, and who (if an annotator name is set)
const TOOL = new Set(['detect', 'track', 'pose']);
const CORNER_CELLS = [0, 2, 8, 6];
const annotator = () => String(prefs.get('annotator', '') || '').trim().slice(0, 60);
function canonPose(k, face, rot) {
  const corners = new Array(4);
  k.corners.forEach((p, i) => { corners[CORNER_CELLS.indexOf(ltcK(CORNER_CELLS[i], rot))] = p.slice(); });
  return { face, corners, occluded: (k.occluded || []).map(c => ltcK(c, rot)).sort((a, b) => a - b) };
}
function provIn(k, t) {
  const o = {};
  if (k.src) o.src = k.src; else if (k.auto) o.src = 'detect';
  if (TOOL.has(o.src)) o.reviewed = k.auto ? false : k.reviewed !== false;
  if (k.proposal) o.proposal = k.proposal;
  else if (TOOL.has(o.src) && t) o.proposal = canonPose(k, t.face, t.rot & 3); // unchanged so far
  if (k.updated) o.updated = k.updated;
  if (k.by) o.by = k.by;
  return o;
}
// Active labeling time for the whole recording: every input in the annotator (click, drag, key, wheel), and every
// frame shown while the video plays, adds the time since the previous one. Gaps are capped, so a break counts as at
// most IDLE_CAP seconds. Kept outside the labels, so undo doesn't change it; saved with them, per annotator if named.
const IDLE_CAP = 20;
function activity() {
  if (!A) return;
  const now = performance.now(), dt = A.lastAct == null ? 0 : Math.min((now - A.lastAct) / 1000, A.idleCap ?? IDLE_CAP);
  A.lastAct = now;
  if (!dt) return;
  const who = annotator() || null;
  A.time.active_s += dt;
  if (who) A.time.by[who] = (A.time.by[who] || 0) + dt;
}
// Header timer: active labeling time, counting live while someone works and stopping after IDLE_CAP s without input.
const fmtTimer = s => { s = Math.floor(s); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
function updateTimer() {
  const el = $('#annTimer'); if (!A || !el) return;
  const since = A.lastAct == null ? Infinity : (performance.now() - A.lastAct) / 1000, idle = since > IDLE_CAP;
  const s = A.time.active_s + (idle ? 0 : since); // the stretch since the last input is added at the next one
  el.querySelector('span').textContent = fmtTimer(s);
  el.classList.toggle('idle', idle);
  el.title = `Time spent labeling this recording: ${fmtActive(s)} (all sessions${Object.keys(A.time.by).length ? ', saved per annotator' : ''}). ${idle ? `Paused: it counts while you click, type, drag or play the video, and stops after ${IDLE_CAP} s without input.` : 'Counting.'} Click for details.`;
}
setInterval(updateTimer, 1000);
// a person changed or confirmed keyframe k
function touch(k) {
  k.updated = new Date().toISOString();
  const by = annotator(); if (by) k.by = by; else delete k.by;
  if (TOOL.has(k.src)) k.reviewed = true;
}
const unreviewed = k => TOOL.has(k.src) && k.reviewed === false;
function provOut(k, t) {
  const o = {}, r5 = v => Math.round(v * 1e5) / 1e5;
  if (k.src) o.src = k.src;
  if (TOOL.has(k.src)) o.reviewed = k.reviewed !== false;
  if (k.proposal) {
    const now = canonPose(k, t.face, t.rot), P = k.proposal;
    const same = P.face === now.face && P.corners.every((p, i) => Math.hypot(p[0] - now.corners[i][0], p[1] - now.corners[i][1]) < 1e-6) && P.occluded.join() === now.occluded.join();
    if (!same) o.proposal = { face: P.face, corners: P.corners.map(p => [r5(p[0]), r5(p[1])]), occluded: P.occluded };
  }
  if (k.updated) o.updated = k.updated;
  if (k.by) o.by = k.by;
  return o;
}

/* ================= saving & undo ================= */
function setSave(cls, txt) { if (store.memory && cls !== 'err' && /^Saved/.test(txt)) txt = 'Not saved (try mode)'; const s = $('#saveState'); s.className = 'save-state ' + cls; s.textContent = txt; }
const gridIn = g => { const e = g && typeof g === 'object' ? Object.entries(g).filter(([k, q]) => /^\d,\d$/.test(k) && q?.length === 2 && q.every(Number.isFinite)) : []; return e.length ? { grid: Object.fromEntries(e) } : {}; };
const gridOut = (g, r5) => g && Object.keys(g).length ? { grid: Object.fromEntries(Object.keys(g).sort().map(k => [k, [r5(g[k][0]), r5(g[k][1])]])) } : {};
function serialize(a) {
  const st = a.labels.cube.state, r5 = v => Math.round(v * 1e5) / 1e5;
  const tracks = a.labels.tracks.filter(t => t.keyframes.length).map(t => ({
    id: t.id, face: t.face, rot: t.rot, colors: faceStickers(st, t.face, t.rot).join(''),
    keyframes: t.keyframes.map(k => ({ f: k.f, t_us: a.frames[k.f], corners: k.corners.map(p => [r5(p[0]), r5(p[1])]), occluded: [...k.occluded].sort((x, y) => x - y), ...(k.gap ? { gap: true } : {}), ...gridOut(k.grid, r5), ...provOut(k, t) })),
  }));
  const v = validate(st);
  return {
    format: LABELS_FORMAT, version: 1, recording: a.id, updated: new Date().toISOString(),
    frame_count: a.frames.length, frame_times: a.approx ? 'estimated (no frames.json)' : 'frames.json',
    cube: { ...a.labels.cube, valid: v.ok, unknown_stickers: v.unknown },
    ...(a.time.active_s ? { annotation_time: { active_s: Math.round(a.time.active_s), ...(Object.keys(a.time.by).length ? { by: Object.fromEntries(Object.entries(a.time.by).map(([k, s]) => [k, Math.round(s)])) } : {}) } } : {}),
    ...(() => { const p = poseExport(a); return p ? { pose: p } : {}; })(),
    ...(a.labels.color_model ? { color_model: a.labels.color_model } : {}),
    ...(a.labels.test_frames?.length ? { test_frames: a.labels.test_frames } : {}),
    ...(a.labels.moves.length ? { moves: a.labels.moves.map(m => ({ move: m.move, f0: m.f0, f1: m.f1, t0_us: a.frames[m.f0], t1_us: a.frames[Math.min(m.f1, a.frames.length - 1)], src: m.src, ...(m.src !== 'human' ? { reviewed: m.reviewed !== false } : {}), ...(m.updated ? { updated: m.updated } : {}), ...(m.by ? { by: m.by } : {}) })) } : {}),
    tracks,
    ...(a.labels.pieces?.length ? { pieces: a.labels.pieces.map(x => ({ id: x.id, f: x.f, t_us: a.frames[x.f], face: x.face, rows: x.rows, cols: x.cols, corners: x.corners.map(p => [r5(p[0]), r5(p[1])]), ...(x.face && x.center !== undefined ? { center: x.center } : {}), ...gridOut(x.grid, r5) })) } : {}),
  };
}
/* ================= moves ================= */
// labels.cube.state is the start state, before the first move. labels.moves lists the layer turns in the video, each
// from frame f0 (the layer starts turning) to f1 (it is done), sorted and not overlapping. The state on frame f is the
// start state with every move done by then (f1 <= f) applied; during a move the state before it is used. Face tracks
// follow the centers, which face turns never move, so they need no change.
const MOVE_RE = /^[URFDLB](2|')?$/; // a named move; '?' is a turn whose kind is not known (X), after which only the centers are
// cube.sections: [{ f, state, source }] the cube's state set again from frame f (a solve whose turns are not marked,
// a cube put down and scrambled again, …); a move counts in the section it ends in, after its start.
const stateCache = new WeakMap();
const sections = (a = A) => a.labels.cube.sections || [];
function stateSteps(a = A) { // the state after each move and from each section (cached until the next edit)
  const l = a.labels, secs = sections(a), key = `${a.ver}|${l.cube.state}|${l.moves.length}|${secs.map(x => x.f + x.state).join()}`, hit = stateCache.get(l);
  if (hit?.key === key) return hit.steps;
  const ev = [...l.moves.map(m => ({ f: m.f1, m })), ...secs.map(x => ({ f: x.f, x }))].sort((p, q) => p.f - q.f || (p.x ? 1 : 0) - (q.x ? 1 : 0));
  let s = l.cube.state; const steps = [];
  for (const e of ev) { s = e.x ? e.x.state : e.m.move === '?' ? centersKept(s) : applyAlg(s, e.m.move); steps.push({ f: e.f, s }); }
  stateCache.set(l, { key, steps }); return steps;
}
const centersKept = s => s.replace(/./g, (c, i) => i % 9 === 4 ? c : '?');
const centersOnlyState = s => [...s].every((c, i) => i % 9 === 4 || c === '?');
function stateAt(f, a = A) {
  const st = stateSteps(a); let lo = 0, hi = st.length; // lo: steps by frame f
  while (lo < hi) { const m = (lo + hi) >> 1; if (st[m].f <= f) lo = m + 1; else hi = m; }
  return lo ? st[lo - 1].s : a.labels.cube.state;
}
// a new section from this frame: in the state the cube is in here (turns: only the centers, for turns not marked)
function addSection(turns) {
  const f = A.cur; if (f <= 0) return toast('Frame 0 is already a starting point: set the cube there with the buttons below.');
  const secs = A.labels.cube.sections ||= [], ex = secs.find(x => x.f === f);
  if (ex && !turns) return toast(`Frame ${f} is already a starting point.`);
  snap(turns ? 'Turns not marked from here' : 'New cube state section');
  const st = turns ? centersKept(stateAt(f)) : stateAt(f);
  if (ex) Object.assign(ex, { state: st, source: 'turns' }); else { secs.push({ f, state: st, source: turns ? 'turns' : 'manual' }); secs.sort((a, b) => a.f - b.f); }
  changed(); drawTimeline(); setTab('cube');
  toast(turns ? `From frame ${f} only the centers count (turns not marked); before it the state holds.` : `From frame ${f} the cube is worked out from here. It starts as the cube on this frame; change it with the net or the buttons. Earlier frames are not affected.`, 'ok');
}
function delSection() {
  const sc = sectionAt(); if (sc.i < 0) return;
  snap('Delete cube state section'); A.labels.cube.sections.splice(sc.i, 1); if (!A.labels.cube.sections.length) delete A.labels.cube.sections;
  changed(); drawTimeline(); toast(`Starting point removed: frames ${sc.f0}–${sc.f1} are worked out from the one before.`, 'ok');
}
const SOURCE_TXT = { solved: 'solved', scramble: 'scramble', manual: 'set by hand', turns: 'turns not marked: centers only' };
// the section frame f is in: { x (the labels.cube object for the start, else the section), i (-1 for the start), f0, f1 }
function sectionAt(f = A.cur) {
  const secs = sections(); let i = -1; while (i + 1 < secs.length && secs[i + 1].f <= f) i++;
  return { x: i < 0 ? A.labels.cube : secs[i], i, f0: i < 0 ? 0 : secs[i].f, f1: (secs[i + 1]?.f ?? A.frames.length) - 1 };
}
const movesDone = f => A.labels.moves.filter(m => m.f1 <= f);
// an unnamed turn (X) done by frame f in the section f is in: the colors there are not known from the section's start
const unnamedBefore = (f = A.cur) => { const sc = sectionAt(f); return movesDone(f).filter(m => m.move === '?' && (sc.i < 0 || m.f1 > sc.f0)).at(-1) || null; };
const unnamedMsg = m => `The turn at frame ${m.f0} is not named, so the colors after it are not known. Name it (click it on the timeline, Shift+X), or press Start again here to set the cube from this frame.`;
const moveAt = f => A.labels.moves.find(m => m.f0 <= f && f < m.f1);
// The layer turning on frame f (layerTurn(): face, stickers, rotation, angle), or null between moves.
function turnAt(f = A.cur) { const m = moveAt(f); return m && m.move !== '?' && f > m.f0 ? layerTurn(m, turnProgress(m, f)) : null; }
// Where local cell k of track t is drawn, in the face's own 0..1 coordinates: turned with the layer when the face is the
// one turning (it spins about its center), null when the sticker sits on a side face's turning strip (it has left
// the face's plane: only the 3D pose can place it).
function cellUV(t, k, tr) {
  const u = (k % 3 + 0.5) / 3, v = (Math.floor(k / 3) + 0.5) / 3;
  if (!tr || !tr.layer.has(FACES.indexOf(t.face) * 9 + localToCanon(Math.floor(k / 3), k % 3, t.rot))) return [u, v];
  if (t.face !== tr.face) return null;
  const a = tr.deg * Math.PI / 180, du = u - 0.5, dv = v - 0.5; // clockwise seen from outside = clockwise in the face's own coordinates
  return [0.5 + Math.cos(a) * du - Math.sin(a) * dv, 0.5 + Math.sin(a) * du + Math.cos(a) * dv];
}
// For tests: every sticker drawn on the current frame, { i (index in the cube state), at (normalized), color, how }.
function stickersHere() {
  const tr = turnAt(A.cur), tp = tr && turnPose(), out = [], st = stateAt(A.cur);
  for (const { t, at } of visibleTracks()) {
    const Hm = homog(at.corners);
    for (let k = 0; k < 9; k++) { const uv = cellUV(t, k, tr); if (uv) out.push({ i: FACES.indexOf(t.face) * 9 + localToCanon(Math.floor(k / 3), k % 3, t.rot), at: Hm(uv[0], uv[1]), how: uv[0] === (k % 3 + 0.5) / 3 && uv[1] === (Math.floor(k / 3) + 0.5) / 3 ? 'face' : 'turned face' }); }
  }
  const drawn = new Set(visibleTracks().map(x => x.t.face));
  if (tp) for (const q of turnedStickers(tp, tr)) if (!(Math.floor(q.i / 9) === FACES.indexOf(tr.face) && drawn.has(tr.face))) out.push({ i: q.i, at: q.at, how: '3d' });
  return out.map(o => ({ ...o, color: st[o.i] }));
}
function turnPose() { // pose for drawing the turning layer's side stickers
  if (!A || A.trk || A.mode === 'new') return null;
  if (A.cube) { cubeSync(); return A.cube.pose; }
  const p = poseHere(); return poseGood(p) ? p : null;
}
const selMove = () => A.msel && A.labels.moves.find(m => m.id === A.msel);
const unreviewedMove = m => m.src !== 'human' && m.reviewed === false;
const isSolved = s => !s.includes('?') && [...FACES].every((_, i) => s.slice(i * 9, i * 9 + 9) === s[i * 9 + 4].repeat(9));
function touchMove(m) { m.updated = new Date().toISOString(); const by = annotator(); if (by) m.by = by; else delete m.by; if (m.src !== 'human') m.reviewed = true; }
function moveCaption() {
  const n = A.labels.moves.length; if (!n) return '';
  const m = moveAt(A.cur);
  return ` · after ${movesDone(A.cur).length} of ${n} moves${m ? ` · ${m.move} turning` : ''}`;
}
function moveDur() { return Math.max(2, Math.round((A.meta.video?.fps_nominal || 30) * 0.12)); }
// X: a turn starting on this frame, its kind not known (Shift+X names it). After it only the centers are known, until
// it is named.
function addTurn() {
  const busy = moveAt(A.cur); if (busy) { A.msel = busy.id; drawTimeline(); renderSide(); return toast(`A turn${busy.move === '?' ? '' : ` (${busy.move})`} is already marked on this frame. Shift+X names it; drag it or its ends on the timeline.`); }
  if (A.cur >= A.frames.length - 1) return toast('No room for a turn on the last frame.');
  const next = A.labels.moves.find(m => m.f0 > A.cur), f1 = Math.min(A.cur + moveDur(), next ? next.f0 : A.frames.length - 1);
  if (f1 <= A.cur) return toast('No room here: the next turn starts on the next frame.');
  snap('Mark a turn'); const m = { id: uid(), move: '?', f0: A.cur, f1, src: 'human' }; touchMove(m);
  A.labels.moves.push(m); A.labels.moves.sort((a, b) => a.f0 - b.f0); A.msel = m.id; changed();
  toast(`Turn marked at frame ${A.cur}. Drag it on the timeline to where the layer turns; Shift+X names it (R, U', …) if you know it.`, 'ok');
}
// Shift+X: add a named move starting on this frame, or name / change the selected move when this frame is inside it
function movePicker() {
  const cur = selMove(), edit = cur && A.cur >= cur.f0 && A.cur <= cur.f1 ? cur : moveAt(A.cur); // the selected move, or the one turning here
  if (!edit) {
    if (A.cur >= A.frames.length - 1) return toast('No room for a move on the last frame.');
  }
  const d = $('#dlg'), names = [...FACES].flatMap(f => [f, f + "'", f + '2']);
  d.innerHTML = `<form method="dialog"><h3>${edit ? edit.move === '?' ? `Name the turn at frame ${edit.f0}` : `Change move ${esc(edit.move)}` : `Add a move at frame ${A.cur}`}</h3>
    <div class="mvpick">${names.map(n => `<button class="btn${edit?.move === n ? ' primary' : ''}" value="${n}" type="submit">${n}</button>`).join('')}</div>
    <p class="mut sm">Type the face (U R F D L B), then <kbd>'</kbd> or <kbd>2</kbd>, or Enter for a clockwise quarter turn. A move means the layer with that center color turns, seen from that face.</p>
    <div class="dlg-actions"><button class="btn" value="">Cancel</button></div></form>`;
  let face = null;
  const done = v => { d.onkeydown = null; d.close(v); };
  d.onkeydown = e => {
    const k = e.key.toUpperCase();
    if ('URFDLB'.includes(k) && k.length === 1) { e.preventDefault(); face = k; d.querySelectorAll('.mvpick button').forEach(b => b.classList.toggle('primary', b.value === face)); }
    else if (face && (e.key === "'" || e.key === '2')) { e.preventDefault(); done(face + e.key); }
    else if (e.key === 'Enter' && (face || !e.target.closest?.('button'))) { e.preventDefault(); if (face) done(face); } // a typed face wins over the focused button
  };
  d.onclose = () => {
    d.onkeydown = null; const v = d.returnValue; if (!MOVE_RE.test(v)) return;
    if (edit) { if (v === edit.move && !unreviewedMove(edit)) return; snap(edit.move === '?' ? `Name the turn ${v}` : `Change move to ${v}`); edit.move = v; touchMove(edit); }
    else {
      const next = A.labels.moves.find(m => m.f0 > A.cur), f1 = Math.min(A.cur + moveDur(), next ? next.f0 : A.frames.length - 1);
      if (f1 <= A.cur) return toast('No room here: the next move starts on the next frame.');
      snap(`Add move ${v}`); const m = { id: uid(), move: v, f0: A.cur, f1, src: 'human' }; touchMove(m);
      A.labels.moves.push(m); A.labels.moves.sort((a, b) => a.f0 - b.f0); A.msel = m.id;
    }
    changed();
  };
  d.returnValue = ''; d.showModal();
}
function delMove() {
  const m = selMove(); if (!m) return false;
  snap(`Delete move ${m.move}`); A.labels.moves = A.labels.moves.filter(x => x !== m); A.msel = null; changed(); return true;
}
function jumpMove(dir) {
  const ms = A.labels.moves; if (!ms.length) return toast('No turns yet. Press X to mark one at this frame.');
  const m = dir > 0 ? ms.find(x => x.f0 > A.cur) : [...ms].reverse().find(x => x.f0 < A.cur);
  if (!m) return toast(dir > 0 ? 'No later move.' : 'No earlier move.');
  A.msel = m.id; video.pause(); seek(m.f0); renderSide();
}
// The true moves of a recording imported from a dataset (reference/moves.json), as unreviewed moves around their frames
function loadRefMoves() {
  const r = A.ref, fs = r?.moves?.filter(m => Number.isInteger(m.frame) && MOVE_RE.test(m.move)) || [];
  if (!fs.length) return toast('The reference moves have no video frames. Import the recording again with --align.');
  const go = () => {
    const fps = r.fps || A.meta.video?.fps_nominal || 30, pre = Math.round(fps * 0.03), post = Math.max(1, Math.round(fps * 0.07)), N = A.frames.length, out = [];
    for (const m of [...fs].sort((a, b) => a.frame - b.frame)) {
      const f0 = clamp(Math.max(m.frame - pre, out.at(-1)?.f1 ?? 0), 0, N - 2), f1 = clamp(Math.max(f0 + 1, m.frame + post), f0 + 1, N - 1);
      out.push({ id: uid(), move: m.move, f0, f1, src: 'reference', reviewed: false });
    }
    for (let i = 0; i + 1 < out.length; i++) if (out[i].f1 > out[i + 1].f0) out[i].f1 = Math.max(out[i].f0 + 1, out[i + 1].f0);
    snap('Load the true moves'); A.labels.moves = out; A.msel = null; changed();
    const end = stateAt(N - 1);
    toast(`Loaded ${out.length} moves (unreviewed: dragging or changing one marks it reviewed).${r.start_state && r.start_state !== A.labels.cube.state ? ' The start state differs from the dataset’s: check the Cube state.' : isSolved(end) ? ' They end solved.' : ''}`, 'ok');
  };
  if (A.labels.moves.length) confirmDialog({ title: 'Replace the moves?', body: `This replaces the ${A.labels.moves.length} moves labeled here with the ${fs.length} true moves (undo brings them back).`, ok: 'Replace' }).then(y => y && go());
  else go();
}
function movesSection() {
  const ms = A.labels.moves, n = ms.length; if (!n && !A.ref) return '';
  const end = n ? stateAt(A.frames.length - 1) : null, m = moveAt(A.cur), sel = A.msel, nu = ms.filter(unreviewedMove).length;
  return `<div class="sec"><h3>Moves <span class="mut">${n}</span></h3>
    ${n ? `<p class="mut sm">On this frame: after ${movesDone(A.cur).length} of ${n}${m ? `, <b>${esc(m.move)}</b> turning` : ''}.${end ? isSolved(end) ? ' After the last move the cube is solved.' : validate(end).unknown ? '' : ' After the last move the cube is not solved: a move may be missing or wrong.' : ''}${nu ? ` ${nu} not reviewed.` : ''}</p>
    <div class="mvlist">${ms.map(x => `<button data-mv="${x.id}" class="${x.id === sel ? 'sel' : ''}${unreviewedMove(x) ? ' unrev' : ''}${m === x ? ' now' : ''}" title="frames ${x.f0}–${x.f1}${unreviewedMove(x) ? ', not reviewed' : ''}">${esc(x.move)}</button>`).join('')}</div>` : ''}
    ${A.ref ? `<button class="btn sm" data-act="loadRef">${n ? 'Replace with' : 'Load'} the true moves (${A.ref.moves?.length || 0})</button>` : ''}
    <p class="mut sm">The net below shows the cube on this frame, after the moves done by now. <kbd>X</kbd> marks a turn at this frame (its kind need not be known: shown as ?); <kbd>Shift</kbd>+<kbd>X</kbd> adds a named move, or names / changes the selected one; drag a move or its ends on the timeline; <kbd>Delete</kbd> removes the selected move; <kbd>,</kbd> / <kbd>.</kbd> go to the previous / next move.</p></div>`;
}

/* ================= 3D pose ================= */
// The cube's 3D pose on a frame is fitted to the outlines of the faces labeled there (2 or more): rotation,
// translation and the camera's focal length (js/pose.js). The focal length is shared by the whole recording: the
// median of the fits on frames where 2 or more faces are labeled. With the pose known, the outlines of the other faces
// that point toward the camera are predicted; clicking one adds it as a keyframe (src 'pose').
const POSE_MAX_RMS = 6; // px: a worse fit means a face is labeled wrong (wrong face, turned, or corners off); no predictions
const vidSize = a => ({ W: a.meta.video?.width || video.videoWidth, H: a.meta.video?.height || video.videoHeight });
function poseFaces(a, f, exactOnly = false) { // labeled faces on frame f (straight interpolation), corners in each face's fixed order
  const out = [];
  for (const t of a.labels.tracks) { const at = trackAtLin(t, f); if (at && (!exactOnly || at.key)) out.push({ face: t.face, corners: canonPose({ corners: at.corners }, t.face, t.rot).corners }); }
  return out;
}
function recFocal(a) { // focal length for the recording, from frames where 2 or more faces are keyframes or interpolated
  if (a.focal && a.focal.ver === a.ver) return a.focal.v;
  const { W, H } = vidSize(a), fs = new Set();
  for (const t of a.labels.tracks) for (const k of t.keyframes) fs.add(k.f);
  const frames = [...fs].sort((x, y) => x - y).map(f => poseFaces(a, f)).filter(x => x.length >= 2);
  const v = W && H && frames.length ? estimateFocal(frames, { W, H }) : null;
  a.focal = { ver: a.ver, v }; return v;
}
const recFocalFixed = a => { const rf = recFocal(a); return rf && rf.n >= 3 ? rf.focal : null; };
const poseCache = new Map();
// fits faces on one frame; one face needs the recording's focal length, and `init` (a nearby pose) to pick its tilt
function poseFit(a, faces, init = null) {
  const { W, H } = vidSize(a), focal = recFocalFixed(a);
  if (!faces.length || (faces.length < 2 && !focal)) return null;
  const key = JSON.stringify([W, H, focal, faces, faces.length === 1 && init ? rotvec(init.R).map(v => v.toFixed(2)) : 0]);
  if (poseCache.has(key)) return poseCache.get(key);
  const p = fitPose(faces, { W, H, focal, init: faces.length === 1 ? init : null });
  if (poseCache.size > 4000) poseCache.clear();
  poseCache.set(key, p); return p;
}
// Pose nodes: the pose on every frame where faces are keyframes. Frames with 2 or more keyed faces come first (anchors);
// then frames with one keyed face, each fitted from the anchors' pose at that frame (so its tilt is the right one).
// Between nodes the pose is interpolated (pose.js interpPose), and so are the faces (trackAt).
function poseNodes(a) {
  if (a.nodes && a.nodes.ver === a.ver) return a.nodes;
  const fs = new Set(); for (const t of a.labels.tracks) for (const k of t.keyframes) fs.add(k.f);
  const frames = [...fs].sort((x, y) => x - y).map(f => ({ f, faces: poseFaces(a, f, true) })), ok = p => p && p.rms <= POSE_MAX_RMS;
  const anchors = [];
  for (const x of frames) if (x.faces.length >= 2) { const p = poseFit(a, x.faces); if (ok(p)) anchors.push({ ...p, f: x.f, faces: x.faces.map(o => o.face).join('') }); }
  const list = anchors.slice();
  if (recFocalFixed(a) && anchors.length) for (const x of frames) if (x.faces.length === 1) {
    const near = interpPose(anchors, x.f) || anchors.reduce((b, n) => Math.abs(n.f - x.f) < Math.abs(b.f - x.f) ? n : b, anchors[0]);
    if (Math.abs(near.f - x.f) > 90 && !near.interpolated) continue; // too far from any anchor to trust the tilt
    const p = poseFit(a, x.faces, near); if (ok(p)) list.push({ ...p, f: x.f, faces: x.faces[0].face, single: true });
  }
  list.sort((p, q) => p.f - q.f);
  a.nodes = { ver: a.ver, list, byF: new Map(list.map(n => [n.f, n])) };
  return a.nodes;
}
// image-order corners of `face` projected from `pose`, listed for track rotation rot
const projFace = (pose, face, rot) => { const c = predictFaces(pose, { minFacing: -2 }).find(q => q.face === face)?.corners; return c && [0, 1, 2, 3].map(i => c[CORNER_CELLS.indexOf(ltcK(CORNER_CELLS[i], rot))]); };
// The pose on the current frame: a node, interpolated between nodes, or fitted to the faces shown here.
function poseAt(a, f) {
  const N = poseNodes(a), n = N.byF.get(f);
  if (n) return { ...n, src: n.single ? 'single' : 'keys' };
  const keyed = poseFaces(a, f, true);
  if (keyed.length >= 2) { const p = poseFit(a, keyed); if (p) return { ...p, src: 'keys' }; } // a keyframe that does not fit: say so
  const ip = interpPose(N.list, f);
  if (ip) { const i = N.list.findIndex(x => x.f > f); return { ...ip, rms: null, src: 'interp', from: N.list[i - 1].f, to: N.list[i].f }; }
  const faces = poseFaces(a, f); if (!faces.length) return null;
  const near = N.list.length ? N.list.reduce((b, x) => Math.abs(x.f - f) < Math.abs(b.f - f) ? x : b, N.list[0]) : null;
  const p = poseFit(a, faces, near && Math.abs(near.f - f) <= 30 ? near : null);
  return p && (faces.length >= 2 || !p.ambiguous) ? { ...p, src: faces.length >= 2 ? 'faces' : 'single' } : null;
}
const poseHere = () => A && poseAt(A, A.cur);
const poseGood = p => p && (p.rms == null || p.rms <= POSE_MAX_RMS);
function posePreds() { // predicted outlines of unlabeled faces on the current frame
  if (!A || !poseOn || A.cube || A.trk || A.mode === 'new' || A.quad) return null;
  const p = poseHere(); if (!poseGood(p)) return null;
  const have = new Set(visibleTracks().map(x => x.t.face));
  return predictFaces(p).filter(q => !have.has(q.face));
}
// image corners and rotation for a predicted face (fixed order) to add to the face's track
function predToKey(q) {
  const t = A.labels.tracks.find(x => x.face === q.face);
  const forRot = r => [0, 1, 2, 3].map(i => q.corners[CORNER_CELLS.indexOf(ltcK(CORNER_CELLS[i], r))].map(clampC));
  if (t) return { corners: forRot(t.rot), rot: t.rot };
  // a new track: the rotation that lists the corners from the top-left one, like a face clicked with N
  let best = 0, bs = Infinity;
  for (let r = 0; r < 4; r++) { const c = forRot(r)[0], s = c[0] + c[1]; if (s < bs) { bs = s; best = r; } }
  return { corners: forRot(best), rot: best };
}
function addPred(q) {
  const { corners, rot } = predToKey(q);
  snap(`Add predicted ${FACE_NAMES[q.face]} face`);
  addFace(corners, q.face, rot, 'pose', true, A.cur, true);
  toast(`Added the ${FACE_NAMES[q.face]} face where the 3D pose puts it. Drag its corners if it is off.`, 'ok');
  setTab('faces'); changed();
}
// pose to draw overlays from on the current frame (null if none, or if the labeled faces do not fit one cube)
function goodPose() { if (!A || (!poseOn && !A.cube) || A.trk || A.mode === 'new' || A.quad) return null; if (A.cube) { cubeSync(); return A.cube.pose; } const p = poseHere(); return poseGood(p) ? p : null; }
// 3D view: the cube as the camera sees it (looking along the ray to the cube's center), turned further by dragging
let v3 = { yaw: 0, pitch: 0 }, v3drag = null;
function viewRot(p) {
  const n = Math.hypot(...p.t), d = p.t.map(v => v / n), ax = [d[1], -d[0], 0], s = Math.hypot(ax[0], ax[1]), ang = Math.acos(Math.max(-1, Math.min(1, d[2])));
  const ray = s < 1e-9 ? rodrigues([0, 0, 0]) : rodrigues(ax.map(v => v / s * ang)); // turns the ray onto the view axis
  return mm(turn(v3.yaw, v3.pitch), mm(ray, p.R));
}
function draw3D() {
  const c = document.getElementById('cube3d'); if (!c || !A) return;
  const dpr = devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight; if (!w || !h) return;
  if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
  if (A.cube) cubeSync();
  const tp = !A.cube && A.preview?.labels.poseAt(A.cur), p = A.cube?.pose || tp || poseHere(), ok = !!tp || poseGood(p);
  const src = document.getElementById('predSrc'); if (src) src.textContent = A.cube ? '· the cube you are fitting' : tp ? "· the tracker's" : ok ? '· from your labeled faces' : '';
  if (ok) A.lastPose = { R: p.R, t: p.t, f: A.cur };
  const q = ok ? p : A.lastPose;
  if (!q) { g.fillStyle = '#8a91a0'; g.font = '13px system-ui'; g.textAlign = 'center'; g.fillText(A.preview ? 'No pose yet' : 'No pose yet: run the tracker (W)', w / 2, h / 2); return; }
  drawCube3D(g, w, h, viewRot(q), stateAt(A.cur), { turning: turnAt(A.cur), dim: !ok, mark: new Set(visibleTracks().map(x => x.t.face)) });
  const cap = document.getElementById('cube3dCap');
  if (cap) cap.textContent = (ok ? (v3.yaw || v3.pitch ? 'Turned by dragging · double-click: back to the camera view' : 'As the camera sees it · drag to look around') : `No pose on this frame · showing frame ${q.f}`) + moveCaption();
}
function bind3D() {
  const side = $('.ann-side');
  side.addEventListener('pointerdown', e => { if (e.target.id !== 'cube3d') return; v3drag = { x: e.clientX, y: e.clientY, yaw: v3.yaw, pitch: v3.pitch }; e.target.setPointerCapture(e.pointerId); e.preventDefault(); });
  side.addEventListener('pointermove', e => { if (!v3drag) return; v3.yaw = v3drag.yaw - (e.clientX - v3drag.x) * 0.012; v3.pitch = Math.max(-1.6, Math.min(1.6, v3drag.pitch + (e.clientY - v3drag.y) * 0.012)); draw3D(); });
  const end = () => { v3drag = null; };
  side.addEventListener('pointerup', end); side.addEventListener('pointercancel', end);
  side.addEventListener('dblclick', e => { if (e.target.id === 'cube3d') { v3 = { yaw: 0, pitch: 0 }; draw3D(); } });
}
// Fit cube mode (M): the cube is placed as a whole. Dragging a visible cube corner pins it there and refits the pose
// (one or two pins move the cube as little as possible; four or more fix it); dragging inside the cube moves all of it.
// Each change writes keyframes on this frame for every face pointing toward the camera, from the one pose.
function cubeStart() {
  const p = poseHere();
  if (poseGood(p)) return p;
  const N = poseNodes(A).list; if (!N.length) return null;
  return N.reduce((b, x) => Math.abs(x.f - A.cur) < Math.abs(b.f - A.cur) ? x : b, N[0]); // nearest pose: drag it into place
}
function cubeSync() { // a new frame starts from its own pose, or from where the cube was left
  if (!A.cube || A.cube.f === A.cur) return;
  const p = poseHere(), start = poseGood(p) ? p : A.cube.pose;
  Object.assign(A.cube, { f: A.cur, start, pose: start, pins: new Map() });
}
function toggleCube() {
  if (!A || A.trk) return;
  if (A.cube) { A.cube = null; toast('Fit cube ended.'); }
  else {
    const s = cubeStart();
    if (!s) return toast('Fit cube needs a 3D pose somewhere in the recording: label 2 faces on one frame first.');
    if (A.mode === 'new') cancelNew(); if (A.quad) toggleQuad(); video.pause();
    A.cube = { f: A.cur, start: s, pose: s, pins: new Map() };
    toast('Fit cube: drag a cube corner (square) to put it on the real corner, or drag inside the cube to move it all. M ends.');
  }
  requestRender(); renderSide();
}
function cubeRefit(pts) {
  const { W, H } = vidSize(A), focal = recFocalFixed(A) || A.cube.start.focal;
  A.cube.pose = fitPoints(pts, { W, H, focal, init: A.cube.start });
}
function cubeCommit() {
  const p = A.cube.pose, faces = predictFaces(p, { minFacing: 0.15 }), names = [];
  for (const q of faces) {
    const t = A.labels.tracks.find(x => x.face === q.face), { corners, rot } = predToKey(q);
    if (t?.keyframes.some(k => k.f === A.cur)) setKey(t, A.cur, corners); // an edit by a person: keeps its source
    else addFace(corners, q.face, rot, 'cube', true, A.cur, true);
    names.push(q.face);
  }
  A.cube.start = p; A.cube.f = A.cur;
  changed();
  return names;
}
function togglePose() { poseOn = !poseOn; prefs.set('posePred', poseOn); toast(poseOn ? 'Cube outline and predicted faces from the 3D pose shown.' : 'Cube outline and predicted faces hidden.'); requestRender(); renderSide(); }
// Saved with the labels: the camera and the pose on every frame where 2 or more faces are keyframes.
function poseExport(a) {
  const { W, H } = vidSize(a); if (!W || !H) return null;
  const r4 = v => Math.round(v * 1e4) / 1e4, nodes = poseNodes(a).list;
  const frames = nodes.map(p => ({ f: p.f, faces: p.faces, rotation: rotvec(p.R).map(r4), translation: p.t.map(r4), rms_px: Math.round(p.rms * 100) / 100, ...(p.freeFocal ? { focal_px: Math.round(p.focal * 10) / 10 } : {}) }));
  const rf = recFocal(a);
  if (!frames.length && !rf) return null;
  return { model: 'rigid cube, edge 1, centered; x right, y up, z front (cube.js)', camera: { model: 'pinhole, principal point at the image center, x right, y down, z forward', width: W, height: H, focal_px: rf ? Math.round(rf.focal * 10) / 10 : null, focal_frames: rf?.n || 0 },
    interpolation: poseInterp ? 'pose' : 'linear', frames };
}
const DEMO_LABELS = 'cubecam.demoLabels.'; // labels on a demo, kept in this browser (see js/app.js)
const saveNow = debounce(async () => {
  if (!A?.dirty) return;
  const a = A; a.dirty = false; setSave('busy', 'Saving…');
  try {
    const t = a.time.active_s, out = serialize(a); await store.writeJSON(a.dir, 'labels.json', out); a.timeSaved = t; if (A === a && !a.dirty) setSave('', 'Saved');
    if (a.meta.demo && store.memory) try { localStorage.setItem(DEMO_LABELS + a.meta.demo, JSON.stringify(out)); } catch { /* storage full or off: try mode keeps nothing then */ }
  }
  catch (e) { a.dirty = true; setSave('err', 'Not saved'); toast('Could not save labels: ' + e.message, 'error'); }
}, 600);
// Undo history: each entry holds the labels before an edit, what the edit was, and the frame it was made on.
function snap(label) {
  A.undo.push({ s: JSON.stringify(A.labels), label, f: A.cur, sel: A.sel });
  if (A.undo.length > 300) A.undo.shift();
  A.redo = []; updateUndo();
}
function updateUndo() {
  if (!A) return;
  const u = A.undo.at(-1), r = A.redo.at(-1), mac = /Mac|iPhone|iPad/.test(navigator.platform), m = mac ? '⌘' : 'Ctrl+';
  $('#annUndo').disabled = !u; $('#annUndo').title = u ? `Undo: ${u.label} (${m}Z)` : 'Nothing to undo';
  $('#annRedo').disabled = !r; $('#annRedo').title = r ? `Redo: ${r.label} (${m}Shift+Z)` : 'Nothing to redo';
}
function changed(side = true) { autoCalibrate(); A.ver = (A.ver || 0) + 1; A.dirty = true; setSave('busy', 'Unsaved'); saveNow(); requestRender(); drawTimeline(); if (side) renderSide(); autoLineSoon(); }
const autoLineSoon = debounce(() => { if (A && !drag && A.noAutoLine !== A.ver) autoLineUp(A.cur); }, 400);
function undo(redo) {
  if (!A || drag || A.trk) return;
  const from = redo ? A.redo : A.undo, to = redo ? A.undo : A.redo;
  if (!from.length) return toast(redo ? 'Nothing to redo.' : 'Nothing to undo.');
  const e = from.pop();
  to.push({ s: JSON.stringify(A.labels), label: e.label, f: e.f, sel: A.sel });
  A.labels = JSON.parse(e.s); A.sel = e.sel; A.ksel = null;
  if (!A.labels.tracks.some(t => t.id === A.sel)) A.sel = null;
  if (!A.labels.moves.some(m => m.id === A.msel)) A.msel = null;
  if (A.mode === 'new') cancelNew();
  if (e.f !== A.cur) { video.pause(); seek(e.f); } // show the frame where the change was made
  changed(); A.noAutoLine = A.ver; updateUndo(); // what undo brings back is not lined up again
  toast(`${redo ? 'Redone' : 'Undone'}: ${e.label}${e.f !== undefined ? ` · frame ${e.f}` : ''}`);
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
  const zp = $('#zoomPill'); zp.hidden = A.view.z === 1; zp.textContent = `${Math.round(A.view.z * 100)}% · F to fit · drag to pan`;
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
// convex hull of points (monotone chain)
function hull(pts) {
  const P = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]), cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  if (P.length < 3) return P;
  const lo = [], up = [];
  for (const p of P) { while (lo.length >= 2 && cr(lo.at(-2), lo.at(-1), p) <= 0) lo.pop(); lo.push(p); }
  for (const p of P.slice().reverse()) { while (up.length >= 2 && cr(up.at(-2), up.at(-1), p) <= 0) up.pop(); up.push(p); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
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
function trackAtLin(t, f) {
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
// The same, with the 3D pose: when the cube's pose is known on both keyframes around frame f, the face follows the
// pose interpolated between all pose nodes (it swings and turns with the cube) plus the keyframes' small offsets from
// the fitted cube, blended linearly, so it still passes exactly through both keyframes. Otherwise straight lines.
function trackAt(t, f) {
  const lin = trackAtLin(t, f);
  if (!lin || lin.key || !poseInterp || !A) return lin;
  const ks = t.keyframes; let i = -1; for (let j = 0; j < ks.length && ks[j].f <= f; j++) i = j;
  const ka = ks[i], kb = ks[i + 1], N = poseNodes(A), na = N.byF.get(ka.f), nb = N.byF.get(kb.f);
  if (!na || !nb) return lin;
  const ip = interpPose(N.list, f), pf = ip && projFace(ip, t.face, t.rot), pa = projFace(na, t.face, t.rot), pb = projFace(nb, t.face, t.rot);
  if (!pf || !pa || !pb) return lin;
  const u = (f - ka.f) / (kb.f - ka.f);
  return { ...lin, corners: pf.map((p, n) => [0, 1].map(d => p[d] + (ka.corners[n][d] - pa[n][d]) * (1 - u) + (kb.corners[n][d] - pb[n][d]) * u)), pose: true };
}
// setKey is only used for edits made by a person; src applies to a keyframe it creates.
function setKey(t, f, corners, occ, src = 'human') {
  let k = t.keyframes.find(x => x.f === f);
  if (k) { k.corners = corners; if (occ) k.occluded = occ; } // an edited keyframe counts as reviewed
  else { k = { f, corners, occluded: (occ || []).slice(), src }; t.keyframes.push(k); t.keyframes.sort((a, b) => a.f - b.f); }
  touch(k);
  return k;
}
function nearestKey(t, f) { return t.keyframes.reduce((b, k) => !b || Math.abs(k.f - f) < Math.abs(b.f - f) ? k : b, null); }
const sortTracks = ts => ts.sort((a, b) => FACES.indexOf(a.face) - FACES.indexOf(b.face));
// Shifting the corner order by s rotates the 3x3 grid: SHIFT_PERM[s][k2] = sticker cell under the original order.
let SHIFT_PERM = null;
const ltcK = (k, rot) => localToCanon(Math.floor(k / 3), k % 3, rot);
const perms = () => SHIFT_PERM ||= [0, 1, 2, 3].map(s => {
  const U = [[0, 0], [1, 0], [1, 1], [0, 1]], H = homog(U.map((_, i) => U[(i + s) % 4]));
  return Array.from({ length: 9 }, (_, k) => { const [x, y] = H((k % 3 + 0.5) / 3, (Math.floor(k / 3) + 0.5) / 3); return Math.floor(y * 3) * 3 + Math.floor(x * 3); });
});
// Lists the corners starting s places later; covered stickers stay the same image cells.
function shiftKey(key, s) {
  s = ((s % 4) + 4) % 4; if (!s) return key;
  const inv = new Map(perms()[s].map((k, k2) => [k, k2]));
  const corners = key.corners.map((_, i) => key.corners[(i + s) % 4].slice());
  return { ...key, corners, occluded: (key.occluded || []).map(k => inv.get(k)), ...(key.grid ? { grid: rekeyGrid(key.grid, key.corners, corners) } : {}) };
}
// Corner order: the corners of neighboring keyframes must be listed from the same physical corner, or the stickers
// of one of them are drawn turned and the corners are interpolated across the face. cornerShift finds the shift s
// for which c[(i + s) % 4] lands nearest ref[i]. strict: 0 unless another order is clearly better (a turned keyframe).
function cornerShift(ref, c, strict = true) {
  const ar = (video.videoWidth || 16) / (video.videoHeight || 9);
  const cost = s => ref.reduce((sum, p, i) => sum + Math.hypot((c[(i + s) % 4][0] - p[0]) * ar, c[(i + s) % 4][1] - p[1]), 0);
  let best = 0; for (let s = 1; s < 4; s++) if (cost(s) < cost(best)) best = s;
  return !strict || cost(best) < cost(0) * 0.6 ? best : 0;
}
// pairs of consecutive keyframes (no gap between them) whose corner orders disagree
// pairs of neighboring keyframes whose corners look listed from different corners (judged from image positions);
// not for two keyframes that both fit the cube's pose: the fit already checked which corner is which
const bothPosed = (a, b) => { if (!A) return false; const N = poseNodes(A).byF; return N.has(a.f) && N.has(b.f); };
const twists = ks => ks.slice(1).map((k, i) => !k.gap && !bothPosed(ks[i], k) && cornerShift(ks[i].corners, k.corners) ? k.f : null).filter(f => f != null);
// Line up corners: turns the keyframes of the current appearance whose corner order disagrees with most of the others.
function lineUp() {
  const t = selTrack(); if (!t) return;
  const seg = segmentKeys(t, A.cur), R = [0];
  for (let i = 1; i < seg.length; i++) R.push((R[i - 1] + cornerShift(seg[i - 1].corners, seg[i].corners)) % 4);
  const n = [0, 1, 2, 3].map(r => R.filter(x => x === r).length), ref = n.indexOf(Math.max(...n));
  const fix = seg.filter((k, i) => R[i] !== ref);
  if (!fix.length) return toast('The corners of this appearance already line up.');
  snap('Line up corners');
  seg.forEach((k, i) => { if (R[i] !== ref) { Object.assign(k, shiftKey(k, R[i] - ref)); touch(k); } });
  changed();
  toast(`Turned ${fix.length} keyframe${fix.length > 1 ? 's' : ''} (frame${fix.length > 1 ? 's' : ''} ${fix.map(k => k.f).join(', ')}) to line up with the rest. If all stickers now look turned, press R.`, 'ok');
}
// Line up corners from the cube's shape. On a solved or stickerless cube the colors cannot tell which corner of a face
// is which, and keyframes far apart (the cube turned in the hand) cannot be lined up by where their corners are. The
// cube's shape can: on a frame with 2 or more keyed faces only one way of listing each face's corners fits one cube
// (the next best is off by tens of px). Keyframes of one face alone follow the pose interpolated from those frames.
// Returns the keyframes to turn: [{ t, k, s, f }] (shiftKey(k, s)), and how many frames were judged.
function shapeShifts(a, only = null) { // only: a Set of frames to judge (the anchors for one face alone still come from all)
  const { W, H } = vidSize(a), byF = new Map(), out = [], anchors = [], fixed = new Set();
  for (const t of a.labels.tracks) for (const k of t.keyframes) { if (!byF.has(k.f)) byF.set(k.f, []); byF.get(k.f).push({ t, k }); }
  const fs = [...byF.keys()].sort((x, y) => x - y);
  let judged = 0;
  for (const f of fs) {
    const xs = byF.get(f); if (xs.length < 2 || xs.length > 4 || (only && !only.has(f))) continue;
    const res = [];
    for (let m = 0; m < 4 ** xs.length; m++) {
      const sh = xs.map((_, i) => Math.floor(m / 4 ** i) % 4);
      const p = fitPose(xs.map(({ t, k }, i) => ({ face: t.face, corners: canonPose(shiftKey(k, sh[i]), t.face, t.rot).corners })), { W, H });
      if (p) res.push({ p, sh });
    }
    res.sort((x, y) => x.p.rms - y.p.rms);
    const [b, c] = res;
    // the order is judged by how much better it fits than the next: loose corners (a fit up to twice the usual limit) still say which
    if (!b || b.p.rms > 2 * POSE_MAX_RMS || (c && c.p.rms < Math.max(3 * b.p.rms, 25))) continue; // no fit, or not clear which
    judged++; if (b.p.rms <= POSE_MAX_RMS) anchors.push({ ...b.p, f });
    xs.forEach((x, i) => { fixed.add(x.k); if (b.sh[i]) out.push({ ...x, s: b.sh[i], f }); });
  }
  if (only) { for (const n of poseNodes(a).list) if (!n.single && !anchors.some(x => x.f === n.f)) anchors.push(n); anchors.sort((x, y) => x.f - y.f); } // judging a few frames: the poses fitted already
  for (const f of fs) {
    const xs = byF.get(f); if (xs.length !== 1 || fixed.has(xs[0].k) || (only && !only.has(f))) continue;
    const ip = interpPose(anchors, f); if (!ip) continue;
    const i = anchors.findIndex(n => n.f > f); if (i > 0 && anchors[i].f - anchors[i - 1].f > 90 && !anchors.some(n => n.f === f)) continue; // too far apart to trust
    const { t, k } = xs[0], pred = projFace(ip, t.face, t.rot); if (!pred) continue;
    const ar = W / H, cost = sh => pred.reduce((sum, q, j) => sum + Math.hypot((k.corners[(j + sh) % 4][0] - q[0]) * ar, k.corners[(j + sh) % 4][1] - q[1]), 0);
    const cs = [0, 1, 2, 3].map(cost), best = cs.indexOf(Math.min(...cs)), next = Math.min(...cs.filter((_, j) => j !== best));
    judged++;
    const side = (Math.hypot((pred[1][0] - pred[0][0]) * ar, pred[1][1] - pred[0][1]) + Math.hypot((pred[2][0] - pred[1][0]) * ar, pred[2][1] - pred[1][1])) / 2;
    if (best && next > 2 * cs[best] && cs[best] / 4 < 0.3 * side) out.push({ t, k, s: best, f }); // clearly that order, and the pose around it agrees
  }
  return { out, judged };
}
// frames with 2 or more keyed faces that fit no cube as labeled (shown with the Line up from the cube's shape button)
function unfitFrames(a) {
  const N = poseNodes(a), fs = new Map();
  for (const t of a.labels.tracks) for (const k of t.keyframes) fs.set(k.f, (fs.get(k.f) || 0) + 1);
  const multi = [...fs].filter(([, n]) => n >= 2).map(([f]) => f);
  const bad = multi.filter(f => !N.byF.has(f)).sort((x, y) => x - y);
  return { multi: multi.length, bad: bad.length, frames: bad };
}
// While labeling: after an edit, the keyframes on the edited frame whose corners clearly fit the cube only when listed
// from another corner are turned at once (no corner moves; Ctrl+Z undoes it on its own). Off with prefs autoLineUp.
let autoLineBusy = false;
function autoLineUp(f) {
  if (autoLineBusy || !A || prefs.get('autoLineUp', true) === false) return;
  if (!A.labels.tracks.some(t => t.keyframes.some(k => k.f === f))) return;
  let out; try { out = shapeShifts(A, new Set([f])).out; } catch { return; }
  if (!out.length) return;
  autoLineBusy = true;
  try {
    snap('Line up corners from the cube');
    for (const { k, s } of out) Object.assign(k, shiftKey(k, s));
    changed();
    toast(`Frame ${f}: ${out.map(x => FACE_NAMES[x.t.face]).join(', ')} corners re-listed to fit the cube (no corner moved; Ctrl+Z undoes).`, 'ok');
  } finally { autoLineBusy = false; }
}
// Library → Bring labels up to date: lines up the corners of every recording from the cube's shape. A changed
// labels.json is first copied to labels.backup-<time>.json. Returns [{ id, name, turned, frames, skipped }].
export async function upgradeLabels(recs) {
  const res = [], when = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '_');
  for (const r of recs) {
    const row = { id: r.id, name: r.meta?.name || r.id, turned: 0, frames: [] };
    try {
      if (!r.labels?.tracks?.length) { row.skipped = 'no faces labeled'; res.push(row); continue; }
      if (!r.meta?.video?.width) { row.skipped = 'video size not recorded'; res.push(row); continue; }
      const fr = await store.readJSON(r.dir, 'frames.json'), fps = r.meta.video.fps_nominal || 30;
      const a = { id: r.id, dir: r.dir, meta: r.meta, labels: normalize(r.labels, r.id), ver: 0,
        frames: fr?.timestamps_us || Array.from({ length: r.labels.frame_count || 1 }, (_, i) => Math.round(i * 1e6 / fps)), approx: !fr?.timestamps_us,
        time: { active_s: +r.labels.annotation_time?.active_s || 0, by: { ...(r.labels.annotation_time?.by || {}) } } };
      const { out } = shapeShifts(a);
      if (out.length) {
        await store.writeJSON(r.dir, `labels.backup-${when}.json`, r.labels);
        for (const { k, s } of out) Object.assign(k, shiftKey(k, s));
        a.ver = 1; a.nodes = null; a.focal = null;
        await store.writeJSON(r.dir, 'labels.json', serialize(a));
      }
      row.turned = out.length; row.frames = [...new Set(out.map(x => x.f))].sort((x, y) => x - y);
      row.unfit = unfitFrames({ ...a, ver: 2 }).frames;
    } catch (e) { row.skipped = e.message; }
    res.push(row);
  }
  return res;
}
function shapeLineUp() {
  const { out, judged } = shapeShifts(A);
  if (!out.length) return toast(judged ? `The corners already fit the cube's shape on the ${judged} keyframe frames it could judge.` : 'No frame with 2 or more faces fits one cube in any corner order: check which face each one is (1–6).');
  snap('Line up corners from the cube');
  for (const { k, s } of out) { Object.assign(k, shiftKey(k, s)); touch(k); }
  changed();
  const fr = [...new Set(out.map(x => x.f))].sort((x, y) => x - y);
  toast(`Turned ${out.length} keyframe${out.length > 1 ? 's' : ''} (frame${fr.length > 1 ? 's' : ''} ${fr.slice(0, 12).join(', ')}${fr.length > 12 ? ', …' : ''}) to fit the cube's shape. Ctrl+Z undoes.`, 'ok');
}
function reexpress(key, fromRot, toRot) { // same stickers in the same places, written for another track rotation
  perms();
  for (let s = 0; s < 4; s++) {
    const Pm = SHIFT_PERM[s];
    if (!Pm.every((k, k2) => ltcK(k2, toRot) === ltcK(k, fromRot))) continue;
    const inv = new Map(Pm.map((k, k2) => [k, k2]));
    const corners = key.corners.map((_, i) => key.corners[(i + s) % 4].slice());
    return { ...key, corners, occluded: (key.occluded || []).map(k => inv.get(k)), ...(key.grid ? { grid: rekeyGrid(key.grid, key.corners, corners) } : {}) };
  }
  return key;
}
// Moves src's keyframes into dst (same face). Where neither track labeled the face between two neighboring keys
// that came from different tracks, the later key starts a gap, so nothing is interpolated across the hidden stretch.
function mergeInto(dst, src) {
  const before = { ...dst, keyframes: dst.keyframes.map(k => ({ ...k })) };
  const keys = dst.keyframes.filter(k => !src.keyframes.some(x => x.f === k.f)).map(k => ({ k, o: 0 }))
    .concat(src.keyframes.map(k => ({ k: reexpress(k, src.rot, dst.rot), o: 1 }))).sort((a, b) => a.k.f - b.k.f);
  keys.forEach(({ k, o }, i) => {
    if (!i) { delete k.gap; return; }
    const prev = keys[i - 1]; if (prev.o === o) return;
    const m = (prev.k.f + k.f) / 2;
    if (trackAt(before, m) || trackAt(src, m)) delete k.gap; else k.gap = true;
  });
  dst.keyframes = keys.map(x => x.k);
}
function segmentKeys(t, f) { // keyframes of the visible stretch around frame f (bounded by gaps)
  const ks = t.keyframes, n = nearestKey(t, f); let i = ks.indexOf(n);
  const at = trackAt(t, f); if (at) { i = 0; while (i + 1 < ks.length && ks[i + 1].f <= f) i++; }
  let a = i, b = i; while (a > 0 && !ks[a].gap) a--; while (b + 1 < ks.length && !ks[b + 1].gap) b++;
  return ks.slice(a, b + 1);
}
function visibleTracks(f = A.cur) { return A.labels.tracks.map(t => ({ t, at: trackAt(t, f) })).filter(x => x.at); }

/* ================= color sampling ================= */
function grabFrame() { // the displayed frame at full resolution (cached per frame)
  const vw = video.videoWidth, vh = video.videoHeight;
  if (grab.width !== vw || grab.height !== vh) { grab.width = vw; grab.height = vh; grabSeq = -1; }
  if (grabSeq !== frameSeq || grab.dataset.src !== video.src) { gctx.drawImage(video, 0, 0, vw, vh); grabSeq = frameSeq; grab.dataset.src = video.src; }
  return { g: gctx, vw, vh };
}
// mean colour (sRGB) of each of the 9 stickers of a face; .rgb keeps them, the return value is Lab (null: glare)
function sampleCells(corners, img = grabFrame()) {
  const { g: gctx, vw, vh } = img;
  const H = homog(corners.map(([x, y]) => [x * vw, y * vh]));
  const side = (dist(H(0, 0), H(1, 0)) + dist(H(0, 1), H(1, 1)) + dist(H(0, 0), H(0, 1)) + dist(H(1, 0), H(1, 1))) / 12;
  const rad = Math.max(1, Math.round(side * 0.16)), out = []; out.rgb = [];
  for (let k = 0; k < 9; k++) {
    const [px, py] = H((k % 3 + 0.5) / 3, (Math.floor(k / 3) + 0.5) / 3);
    const x0 = clamp(Math.round(px - rad), 0, vw - 1), y0 = clamp(Math.round(py - rad), 0, vh - 1), w = clamp(2 * rad + 1, 1, vw - x0), h = clamp(2 * rad + 1, 1, vh - y0);
    const d = gctx.getImageData(x0, y0, w, h).data; let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) { if (d[i] > 250 && d[i + 1] > 250 && d[i + 2] > 250) continue; r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
    out.push(n ? rgb2lab(r / n, g / n, b / n) : null); out.rgb.push(n ? [r / n, g / n, b / n] : null);
  }
  return out;
}
// Live color check: reads each sticker of a labeled face on the displayed frame and compares it with its label.
// status: 'ok' (clear match), 'close' (matches, but another color is nearly as close), 'bad' (looks like another
// color), 'unknown' (label is ?; det is what the image shows), 'covered' (marked covered, not checked).
const POS = ['top left', 'top', 'top right', 'left', 'center', 'right', 'bottom left', 'bottom', 'bottom right'];
const ccache = new Map();
function colorCheck(t, at) {
  if (!video.videoWidth || video.readyState < 2) return null;
  const st = stateAt(A.cur), tr = turnAt(A.cur), key = `${frameSeq}|${A.cur}|${t.rot}|${st}|${JSON.stringify(at.corners)}|${at.occ.join()}`, hit = ccache.get(t.id);
  if (hit?.key === key) return hit.res;
  const labs = sampleCells(at.corners), cols = faceStickers(st, t.face, t.rot), occ = new Set(at.occ);
  const moving = k => tr && tr.layer.has(FACES.indexOf(t.face) * 9 + localToCanon(Math.floor(k / 3), k % 3, t.rot));
  // calibrated: the color model, with this face's light fitted without looking at its labels
  const ev = calibrated() ? faceEvidence(cmodel(), labs.rgb.map((c, k) => c && !occ.has(k) && !moving(k) ? toLin(c) : null)) : null;
  const res = labs.map((lab, k) => {
    if (occ.has(k)) return { status: 'covered' };
    if (moving(k)) return { status: 'turning' };
    if (!lab) return { status: 'glare' };
    if (ev) {
      const p = ev.stickers[k].p, det = bestColor(p), c = cols[k];
      if (p.other > 0.5) return { status: 'glare' };
      if (c === '?') return { status: 'unknown', det };
      return { det, p: +p[c].toFixed(3), status: p[c] >= 0.85 ? 'ok' : p[c] >= 0.3 || p[det] < 0.6 ? 'close' : 'bad' };
    }
    const d = COLOR_KEYS.map(c => [c, dE(lab, REF_LAB[c])]).sort((a, b) => a[1] - b[1]), det = d[0][0], c = cols[k];
    if (c === '?') return { status: 'unknown', det };
    const dl = dE(lab, REF_LAB[c]), other = Math.min(...d.filter(x => x[0] !== c).map(x => x[1]));
    return { det, status: dl >= other ? 'bad' : other - dl < 8 ? 'close' : 'ok' };
  });
  ccache.set(t.id, { key, res });
  return res;
}
function checkSummary(res) {
  const n = s => res.filter(r => r.status === s).length, bad = res.map((r, k) => r.status === 'bad' ? k : -1).filter(k => k >= 0);
  const known = n('ok') + n('close') + bad.length;
  if (!known) return { cls: '', text: n('unknown') ? `Colors unknown: the image shows ${res.filter(r => r.status === 'unknown').length} readable stickers. Press C to fill them in.` : 'No stickers readable on this frame.' };
  if (!bad.length) return { cls: n('close') ? 'warn' : 'good', text: `${n('ok') + n('close')} of ${known} stickers match the image${n('close') ? ` (${n('close')} close call${n('close') > 1 ? 's' : ''})` : ''}. Good enough for automatic colors.` };
  return { cls: 'bad', text: `${bad.length} of ${known} sticker${known > 1 ? 's' : ''} look${bad.length === 1 ? 's' : ''} like a different color: ${bad.map(k => `${POS[k]} (looks ${COLORS[res[k].det].name.toLowerCase()})`).join(', ')}. Check the corners, the rotation (R), or whether ${bad.length === 1 ? 'it is' : 'they are'} covered or in glare.` };
}
/* ================= color evidence (js/colors.js) ================= */
// The recording's color model: calibrated from the labeled keyframes (Calibrate colors) and saved in labels.json as
// color_model; until then nothing changes (the fixed typical colors). With it, every sticker the labels or the 3D
// pose show on a frame gets probabilities for the 6 colors and "other" (finger, glare, blur): its evidence.
let evOn = prefs.get('colorEvidence', false);
const modelCache = new WeakMap();
const calibrated = () => !!A?.labels.color_model;
function cmodel() {
  const saved = A.labels.color_model; if (!saved) return defaultModel();
  if (!modelCache.has(saved)) modelCache.set(saved, loadModel(saved) || defaultModel());
  return modelCache.get(saved);
}
// median sRGB of a square patch (radius r px) around (x, y) px; null when mostly blown out (glare)
function patchRGB({ g, vw, vh }, x, y, r) {
  const x0 = clamp(Math.round(x - r), 0, vw - 1), y0 = clamp(Math.round(y - r), 0, vh - 1), w = clamp(2 * r + 1, 1, vw - x0), h = clamp(2 * r + 1, 1, vh - y0);
  const d = g.getImageData(x0, y0, w, h).data, ch = [[], [], []]; let blown = 0;
  for (let i = 0; i < d.length; i += 4) { if (d[i] > 250 && d[i + 1] > 250 && d[i + 2] > 250) { blown++; continue; } ch[0].push(d[i]); ch[1].push(d[i + 1]); ch[2].push(d[i + 2]); }
  if (!ch[0].length || blown > (d.length / 4) * 0.4) return null;
  return ch.map(a => { a.sort((p, q) => p - q); return a[a.length >> 1]; });
}
// Evidence on the displayed frame: [{ i, at, p: {W…B, other}, best, expect (the state's color), gain, how }]. Labeled
// faces give their stickers from the corners; the 3D pose adds every other sticker it shows. Covered stickers and
// stickers seen nearly edge-on are left out. Each face (and, during a move, the turning layer apart) gets its own gain.
function evidenceAt() {
  if (!A || !video.videoWidth || video.readyState < 2) return [];
  const img = grabFrame(), st = stateAt(A.cur), tr = turnAt(A.cur), pts = [], seen = new Set(), skip = new Set(), rOf = new Map();
  for (const { t, at } of visibleTracks()) {
    const S = at.corners.map(([x, y]) => [x * img.vw, y * img.vh]), side = (dist(S[0], S[1]) + dist(S[1], S[2]) + dist(S[2], S[3]) + dist(S[3], S[0])) / 12;
    for (const k of at.occ) skip.add(FACES.indexOf(t.face) * 9 + localToCanon(Math.floor(k / 3), k % 3, t.rot));
    rOf.set(t.face, Math.max(1, Math.round(side * 0.16)));
  }
  for (const o of stickersHere()) { if (skip.has(o.i) || seen.has(o.i)) continue; seen.add(o.i); pts.push({ i: o.i, at: o.at, r: rOf.get(FACES[Math.floor(o.i / 9)]) || 2, turning: !!tr?.layer.has(o.i), how: o.how === '3d' ? 'pose' : 'label' }); }
  const pose = turnPose() || (poseGood(poseHere()) ? poseHere() : null);
  if (pose) for (const q of poseStickers(pose, tr, { minFacing: 0.3 })) {
    if (seen.has(q.i) || skip.has(q.i)) continue; seen.add(q.i);
    const Q = q.quad.map(([x, y]) => [x * img.vw, y * img.vh]), e = Math.min(dist(Q[0], Q[1]), dist(Q[1], Q[2]));
    pts.push({ i: q.i, at: q.at, r: Math.max(1, Math.round(e * 0.19)), turning: q.turning, how: 'pose' });
  }
  const groups = new Map();
  for (const q of pts) { const key = Math.floor(q.i / 9) + (q.turning ? 't' : ''); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(q); }
  const model = cmodel(), out = [];
  for (const qs of groups.values()) {
    const rgb = qs.map(q => patchRGB(img, q.at[0] * img.vw, q.at[1] * img.vh, q.r)), ev = faceEvidence(model, rgb.map(c => c && toLin(c)));
    qs.forEach((q, k) => { const e = ev.stickers[k]; if (!e) return; out.push({ i: q.i, at: q.at, p: e.p, best: bestColor(e.p), expect: st[q.i], gain: +ev.gain.toFixed(3), how: q.how }); });
  }
  return out.sort((a, b) => a.i - b.i);
}
// the evidence overlay (E): a small square per sticker in the color it most likely is, faint when unsure; a grey ring
// when it looks like none of the colors; a red ring where it is not the color the cube state says
let evCache = null;
function drawEvidence() {
  const key = `${frameSeq}|${A.cur}|${A.ver}|${A.labels.color_model?.updated}|${poseOn}`;
  if (evCache?.key !== key) evCache = { key, list: evidenceAt() };
  for (const e of evCache.list) {
    const [x, y] = toScreen(e.at), pb = e.p[e.best], r = 4.5;
    if (e.p.other > 0.5) { ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(200,200,200,.9)'; ctx.stroke(); continue; }
    ctx.globalAlpha = 0.3 + 0.7 * pb; ctx.fillStyle = COLORS[e.best].hex; ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
    ctx.globalAlpha = 1; ctx.lineWidth = 1.5; ctx.strokeStyle = '#000'; ctx.strokeRect(x - r, y - r, 2 * r, 2 * r);
    if (e.expect !== '?' && e.best !== e.expect && pb >= 0.6) { ctx.beginPath(); ctx.arc(x, y, r + 5, 0, 7); ctx.lineWidth = 2.2; ctx.strokeStyle = '#ff4757'; ctx.stroke(); }
  }
}
function colorSection() {
  const m = A.labels.color_model, nk = new Set(A.labels.tracks.flatMap(t => t.keyframes.filter(k => !k.gap && k.reviewed !== false).map(k => k.f))).size;
  const text = calibrating ? `Reading frame ${calibrating.done} of ${calibrating.n}…`
    : m ? `Learned from ${m.n} stickers on ${m.keyframes} labeled frame${m.keyframes === 1 ? '' : 's'}${m.updated ? ` (${fmtDate(m.updated)})` : ''}, and again by themselves as you label more. The color check, C and detection use them (not the tracker, which learns as it tracks).`
    : `Typical webcam colors, until about ${AUTO_CAL} frames are labeled: then this recording's colors are learned by themselves.`;
  return `<div class="sub" id="colorSec" title="The cube state says which color each sticker is, so labeled faces teach the app this recording's colors; more labeled faces in different light give better colors"><h4>Colors <span class="mut sm">${m ? 'learned' : 'typical'}</span></h4>
    <p class="mut sm" style="margin:0 0 8px" id="colorStatus">${esc(text)}</p>
    <div class="det-row"><button class="btn sm" data-act="calibrate" ${calibrating || !nk ? 'disabled' : ''} title="Learn the colors again now (it also happens by itself)">${m ? 'Learn again' : 'Learn now'}</button>
    <label class="switch" title="A dot on every sticker the labels or the 3D pose show, in the color it most likely is (E)"><input type="checkbox" data-act="evidence" ${evOn ? 'checked' : ''}><span></span>Evidence <kbd>E</kbd></label></div></div>`;
}
function toggleEvidence() { evOn = !evOn; prefs.set('colorEvidence', evOn); renderSide(); toast(evOn ? `Color evidence on: every sticker the labels or the 3D pose show gets a dot with the color it most likely is${calibrated() ? '' : ' (not calibrated yet: Calibrate colors in the Faces tab)'}.` : 'Color evidence off.'); requestRender(); }

// Calibrate colors: reads every keyframe a person placed or reviewed (on frames between moves) and fits the model to
// its stickers, whose colors the cube state gives. Frames are read from a second player, so they are the frames shown
// when labeling. Up to 80 frames, spread over the video.
let calibrating = null;
const AUTO_CAL = 4;
const labeledFrames = a => new Set(a.labels.tracks.flatMap(t => t.keyframes.filter(k => !k.gap && k.reviewed !== false && !moveAt(k.f)).map(k => k.f))).size;
const autoCalibrate = debounce(() => {
  if (!A || calibrating || !prefs.get('autoColors', true) || /\?/.test(A.labels.cube.state)) return;
  if (A.trk || A.bench || A.mode === 'new' || A.cube || !video.paused) return autoCalibrate(); // busy: try again in a moment
  const n = labeledFrames(A), m = A.labels.color_model;
  if (n >= AUTO_CAL && (!m || n >= Math.max(m.keyframes + 3, Math.ceil(m.keyframes * 1.33)))) calibrateColors({ auto: true });
}, 4000);
async function calibrateColors({ auto = false } = {}) {
  if (!A || calibrating) return;
  const a = A, byF = new Map();
  for (const t of a.labels.tracks) for (const k of t.keyframes) if (!k.gap && k.reviewed !== false && !moveAt(k.f)) { if (!byF.has(k.f)) byF.set(k.f, []); byF.get(k.f).push({ t, k }); }
  let frames = [...byF.keys()].sort((x, y) => x - y);
  if (!frames.length) return auto ? undefined : toast('Label a face first: calibration learns the colors from labeled keyframes.');
  if (frames.length > 80) frames = Array.from({ length: 80 }, (_, j) => frames[Math.round(j * (frames.length - 1) / 79)]);
  const v = document.createElement('video'); v.muted = true; v.preload = 'auto'; v.playsInline = true; v.src = a.url;
  const cv = document.createElement('canvas'), g = cv.getContext('2d', { willReadFrequently: true });
  calibrating = { done: 0, n: frames.length }; renderSide();
  const samples = [];
  try {
    await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('could not read the video')); });
    cv.width = v.videoWidth; cv.height = v.videoHeight;
    for (const f of frames) {
      if (A !== a) return;
      const t0 = a.frames[f] / 1e6, dt = a.frames[f + 1] ? (a.frames[f + 1] - a.frames[f]) / 1e6 : 1 / 30;
      await new Promise(res => { v.onseeked = res; v.currentTime = t0 + dt * 0.5; setTimeout(res, 3000); });
      g.drawImage(v, 0, 0); const img = { g, vw: cv.width, vh: cv.height }, st = stateAt(f);
      for (const { t, k } of byF.get(f)) {
        const labs = sampleCells(k.corners, img), cols = faceStickers(st, t.face, t.rot), occ = new Set(k.occluded || []);
        // centers are left out: caps often carry a logo in another color
        labs.rgb.forEach((c, j) => { if (c && j !== 4 && !occ.has(j) && cols[j] !== '?') samples.push({ c: cols[j], lin: toLin(c), group: `${f}|${t.face}` }); });
      }
      calibrating.done++; if (calibrating.done % 4 === 0) renderSide();
    }
  } catch (e) { if (!auto) toast('Calibration failed: ' + e.message, 'error'); return; }
  finally { calibrating = null; v.removeAttribute('src'); v.load(); if (A === a) renderSide(); }
  if (samples.length < 12) return auto ? undefined : toast(`Only ${samples.length} stickers with known colors on the labeled keyframes: label more faces (or fill in the cube state) and calibrate again.`);
  const { model, gains, outliers } = calibrate(samples), counts = Object.fromEntries(COLOR_KEYS.map(c => [c, samples.filter(x => x.c === c).length]));
  if (!auto) snap('Calibrate colors');
  A.labels.color_model = { ...saveModel(model), keyframes: frames.length, faces: gains.size, left_out: outliers, updated: new Date().toISOString() };
  changed();
  if (auto) return;
  const missing = COLOR_KEYS.filter(c => counts[c] < 3);
  toast(`Calibrated the colors on ${samples.length - outliers} stickers from ${frames.length} frame${frames.length > 1 ? 's' : ''}${outliers ? ` (${outliers} left out: they fit no color, likely a finger or glare on a sticker not marked covered)` : ''}.${missing.length ? ` Few samples of ${missing.map(c => COLORS[c].name.toLowerCase()).join(', ')}: they keep the typical colors for now.` : ''} The color check, C, face suggestions and detection now use them; E shows the evidence.`, 'ok');
}
function toggleCheck() { checkOn = !checkOn; prefs.set('colorCheck', checkOn); toast(checkOn ? 'Live color check on.' : 'Live color check off.'); requestRender(); renderSide(); }
const nearestColor = lab => COLOR_KEYS.reduce((b, k) => dE(lab, REF_LAB[k]) < dE(lab, REF_LAB[b]) ? k : b, 'W');
// cost of sticker k of a sampled face being color c (lower is better): Lab distance to the typical colors, or with a
// calibrated model 10 × −log p (both about 0–60 for a plausible color; '?' costs about as much as a so-so match)
function cellCost(labs) {
  if (!calibrated()) return (k, c) => !labs[k] ? 0 : c === '?' ? 22 : dE(labs[k], REF_LAB[c]);
  const ev = faceEvidence(cmodel(), labs.rgb.map(c => c && toLin(c)));
  return (k, c) => !ev.stickers[k] ? 0 : c === '?' ? 18 : -10 * Math.log(Math.max(1e-4, ev.stickers[k].p[c]));
}
function suggest(corners, excludeFaces) {
  const labs = sampleCells(corners), st = stateAt(A.cur), cc = cellCost(labs);
  let best = { face: 'F', rot: 0, cost: Infinity };
  for (const face of FACES) for (let rot = 0; rot < 4; rot++) {
    const s = faceStickers(st, face, rot); let cost = excludeFaces.has(face) ? 400 : 0;
    labs.forEach((lab, k) => { cost += cc(k, s[k]); });
    if (cost < best.cost) best = { face, rot, cost };
  }
  return best;
}

/* ================= parts of faces ================= */
// A part is a block of a face's cells (1×3, 2×3, …) placed on one frame with its own 4 corners: a layer turned part of
// the way, or pulled away from the others, is labeled as parts that need not line up. Parts are kept apart from the
// face tracks (labels.pieces), so tools working on whole faces never see them. The first side clicked runs along the
// part's columns (its long side); rows × cols.
const PART_SIZES = [[3, 3], [2, 3], [3, 2], [1, 3], [3, 1], [2, 2], [1, 2], [2, 1], [1, 1]];
// a size as a picture: a face's 3×3 faint, the part's cells filled; its top edge is the first side clicked, from the
// dot (rows × cols: cols cells along the first side)
function sizeIcon([r, c]) {
  const u = 6, o = 2.5; let cells = '';
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) cells += i < c && j < r ? `<rect x="${o + i * u}" y="${o + j * u}" width="${u - 1}" height="${u - 1}" rx=".8" fill="currentColor"/>` : `<rect x="${o + i * u + 0.5}" y="${o + j * u + 0.5}" width="${u - 2}" height="${u - 2}" rx=".8" fill="none" stroke="currentColor" stroke-width=".8" opacity=".45"/>`;
  return `<svg class="size-ico" viewBox="0 0 22 22" width="22" height="22" aria-hidden="true">${cells}<circle cx="${o}" cy="${o}" r="2.2" fill="#ff9f1c" stroke="#000" stroke-width=".6"/></svg>`;
}
const sizeTitle = ([r, c]) => r === 3 && c === 3 ? 'A whole face (3×3)' : `Part of a face: ${c} cell${c === 1 ? '' : 's'} along the first side you click (from the dot), ${r} along the second`;
const pieces = () => (A.labels.pieces ||= []);
const pieceSel = () => A.psel && pieces().find(x => x.id === A.psel) || null;
const piecesAt = (f = A.cur) => pieces().filter(x => x.f === f);
const sizeTxt = ([r, c]) => `${r}×${c}`;
function setPartSize(i) { partSize = (i + PART_SIZES.length) % PART_SIZES.length; prefs.set('partSize', partSize); requestRender(); }
function addPiece(corners, [rows, cols]) {
  const c = corners.reduce((m, q) => [m[0] + q[0] / 4, m[1] + q[1] / 4], [0, 0]);
  const under = visibleTracks().find(({ at }) => inPoly(c, at.corners));
  snap(`Label part of a face ${rows}×${cols}`);
  const x = { id: uid(), f: A.cur, face: rows === 3 && cols === 3 && under ? under.t.face : null, rows, cols, corners: corners.map(q => q.slice()) };
  pieces().push(x); A.psel = x.id; A.sel = null;
  toast(`Added a ${rows}×${cols} part${x.face ? ` of the ${FACE_NAMES[x.face]} face` : ''}. Drag its corners and grid points onto the grooves; if the face's centre is in it, 1–6 sets its face; Delete removes it.`);
  setTab('faces'); changed();
}
function delPiece() {
  const x = pieceSel(); if (!x) return false;
  snap('Delete part of a face'); A.labels.pieces = pieces().filter(y => y !== x); A.psel = null; changed(); return true;
}
function setPieceFace(face) {
  const x = pieceSel(); if (!x) return false; snap('Part of a face: which face'); x.face = face;
  if (!face) delete x.center;
  else if (x.center !== null) { const o = centerOptions(x); if (!x.center || !o.some(c => c[0] === x.center[0] && c[1] === x.center[1])) x.center = o[0]; toast(`The ring marks its centre sticker: R moves it${o.length > 1 ? ` to the other cell${o.length > 2 ? 's' : ''} it could be, then` : ''} to “centre not in this part”.`); }
  changed(); return true;
}
// The cells of a part ([row, col]) that can be its face's centre: those that leave the part inside the 3×3 face. One for
// 3×3, 1×3 (its middle cell) and 1×1; two for 2×3 and 1×2; four for 2×2. R / Shift+R cycles them on the selected part.
function centerOptions(x) {
  const out = [];
  for (let r = Math.max(0, x.rows - 2); r <= Math.min(1, x.rows - 1); r++) for (let c = Math.max(0, x.cols - 2); c <= Math.min(1, x.cols - 1); c++) out.push([r, c]);
  return out;
}
function setPieceShape(i) {
  const x = pieceSel(), z = PART_SIZES[i]; if (!x || !z || (x.rows === z[0] && x.cols === z[1])) return;
  snap('Part of a face: shape'); const had = x.grid && Object.keys(x.grid).length;
  x.rows = z[0]; x.cols = z[1]; delete x.grid; if (x.face) x.center = centerOptions(x)[0];
  if (had) toast('Its moved grid points were put back: the grid has changed.'); changed();
}
function cycleCenter(d) {
  const x = pieceSel(); if (!x) return false;
  if (!x.face) { toast('Set the part\'s face first (1–6).'); return true; }
  const o = [...centerOptions(x), null]; // the cells that can be its centre, then none (the centre is not in this part)
  const i = x.center ? Math.max(0, o.findIndex(c => c && c[0] === x.center[0] && c[1] === x.center[1])) : o.length - 1;
  snap('Centre of a part'); x.center = o[(i + d + o.length) % o.length]; changed(); return true;
}
function pieceHit(p) { // the selected part's corner handle, else the smallest part under the point
  const sel = pieceSel();
  if (sel && sel.f === A.cur) { const j = sel.corners.map(toScreen).findIndex(q => dist(q, p) < 10); if (j >= 0) return { x: sel, j }; }
  const area = q => { let a = 0; for (let i = 0; i < 4; i++) { const u = q[i], v = q[(i + 1) % 4]; a += u[0] * v[1] - v[0] * u[1]; } return Math.abs(a); };
  const hit = piecesAt().filter(x => inPoly(p, x.corners.map(toScreen))).sort((a, b) => area(a.corners) - area(b.corners))[0];
  return hit ? { x: hit, j: -1 } : null;
}
function drawPieces() {
  for (const x of piecesAt()) {
    const S = x.corners.map(toScreen), sel = x.id === A.psel;
    drawLabelGrid(x.corners, x.rows, x.cols, x.grid, sel ? '#3fd0ff' : 'rgba(63,208,255,.8)', sel ? 1.6 : 1.1, sel && A.mode === 'select' && A.gridEdit);
    if (x.face && x.center) { // the centre sticker: a ring in the face's colour
      const Hm = homog(S), [cx, cy] = Hm((x.center[1] + 0.5) / x.cols, (x.center[0] + 0.5) / x.rows), r = clamp(Math.min(dist(S[0], S[1]) / x.cols, dist(S[0], S[3]) / x.rows) * 0.36, 6, 20), c = COLORS[centerOf(x.face)];
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, 7); ctx.lineWidth = 4.5; ctx.strokeStyle = 'rgba(0,0,0,.8)'; ctx.stroke(); ctx.lineWidth = 2.8; ctx.strokeStyle = c.hex; ctx.stroke();
      ctx.beginPath(); ctx.arc(cx, cy, 1.8, 0, 7); ctx.fillStyle = c.hex; ctx.fill();
    }
    ctx.setLineDash([]); ctx.strokeStyle = sel ? '#3fd0ff' : 'rgba(63,208,255,.8)'; ctx.lineWidth = sel ? 2.2 : 1.4; ctx.beginPath(); outlinePts(x.corners, x.rows, x.cols, x.grid).map(toScreen).forEach((q, i) => i ? ctx.lineTo(...q) : ctx.moveTo(...q)); ctx.closePath(); ctx.stroke();
    if (sel) S.forEach((q, i) => { ctx.beginPath(); ctx.arc(q[0], q[1], i ? 5 : 6.5, 0, 7); ctx.fillStyle = i ? '#3fd0ff' : '#fff'; ctx.fill(); ctx.strokeStyle = '#000'; ctx.lineWidth = 1.5; ctx.stroke(); });
    const label = `${x.face || '?'} ${sizeTxt([x.rows, x.cols])}`, top = S.reduce((m, q) => q[1] < m[1] ? q : m, S[0]);
    ctx.font = '600 11px system-ui'; const tw = ctx.measureText(label).width;
    ctx.fillStyle = sel ? '#3fd0ff' : 'rgba(63,208,255,.85)'; roundRect(top[0] - tw / 2 - 6, top[1] - 22, tw + 12, 17, 8); ctx.fill();
    ctx.fillStyle = '#001a22'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(label, top[0], top[1] - 13);
  }
}
function pieceSection() {
  const x = pieceSel(), all = pieces();
  if (!x && !all.length) return '';
  const frames = [...new Set(all.map(y => y.f))].sort((a, b) => a - b), nf = all.filter(y => !y.face).length;
  // every part, by frame, to review: click one to go there and select it
  const list = `<div class="part-list" id="partList">${all.slice().sort((a, b) => a.f - b.f || (a.face || '~').localeCompare(b.face || '~')).map(y => { const c = y.face && COLORS[centerOf(y.face)];
    return `<button class="part-row${x && y.id === x.id ? ' sel' : ''}" data-psel="${y.id}" title="Frame ${y.f}: ${sizeTxt([y.rows, y.cols])}${y.face ? ` of the ${esc(FACE_NAMES[y.face])} face` : ', face not set'}"><span class="pr-f">${y.f}</span>${sizeIcon([y.rows, y.cols])}<span class="pr-face" style="${c ? `background:${c.hex};color:${c.ink}` : ''}">${y.face || '?'}</span>${y.face && y.center ? '<span class="mut sm">centre</span>' : ''}${Object.keys(y.grid || {}).length ? '<span class="mut sm">grid</span>' : ''}</button>`; }).join('')}</div>`;
  const head = `${all.length} on ${frames.length} frame${frames.length === 1 ? '' : 's'}${nf ? `, ${nf} without a face` : ''}`;
  if (!x) return `<div class="sec" id="pieceSec"><h3>Parts of faces <span class="mut sm">${head}</span></h3>${list}</div>`;
  const chips = list;
  return `<div class="sec editor" id="pieceSec"><h3>Part of a face · ${sizeTxt([x.rows, x.cols])} <span class="mut sm">frame ${x.f}</span></h3>
    <div class="part-sizes side" role="group" aria-label="Shape">${PART_SIZES.map((z, i) => `<button class="btn sm${z[0] === x.rows && z[1] === x.cols ? ' on' : ''}" data-pshape="${i}" aria-pressed="${z[0] === x.rows && z[1] === x.cols}" aria-label="${sizeTxt(z)}" title="${sizeTitle(z)}; the white corner is the dot">${sizeIcon(z)}</button>`).join('')}</div>
    <div class="face-pick" role="group" aria-label="Which face this part is on">${FACES.split('').map(f => { const c = COLORS[centerOf(f)]; return `<button data-pface="${f}" aria-pressed="${f === x.face}" style="background:${c.hex};color:${c.ink}" title="${esc(FACE_NAMES[f])} (${FACES.indexOf(f) + 1})">${f}</button>`; }).join('')}<button data-pface="" aria-pressed="${!x.face}" title="Not known (0)">?</button></div>
    <p class="mut sm" style="margin:6px 0 8px">Drag its corners and grid points (Shift: finer); the white corner is where you started, its first side runs along the ${x.cols} column${x.cols === 1 ? '' : 's'}. Set its face (1–6) if you know which face it is part of (it then shows on that face's row of the timeline); leave it at ? if not (it shows on the Parts row). ${Object.keys(x.grid || {}).length ? `${Object.keys(x.grid).length} grid point${Object.keys(x.grid).length === 1 ? '' : 's'} moved. ` : ''}Parts do not move other labels.</p>
    ${x.face ? `<p class="sm" style="margin:0 0 8px">${x.center ? `Centre sticker: the ring (row ${x.center[0] + 1}, column ${x.center[1] + 1}).` : 'The centre sticker is not in this part.'} <button class="btn sm" data-act="cycleCenter" title="R; Shift+R goes back">${x.center ? (centerOptions(x).length > 1 ? 'Other cell / none' : 'Not in this part') : 'Centre is in it'}</button> <kbd>R</kbd></p>` : ''}
    <div class="row" style="gap:6px;margin-bottom:8px"><button class="btn sm${A.gridEdit ? ' on' : ''}" data-act="gridEdit" aria-pressed="${!!A.gridEdit}" title="Drag its grid points, not only its corners (Y)">Edit grid points <kbd>Y</kbd></button>${x.grid ? `<button class="btn sm" data-act="gridReset" title="Put its moved grid points back">Put grid back</button>` : ''}</div>
    <button class="btn sm" data-act="delPiece">Delete part</button>
    <p class="mut sm" style="margin:10px 0 4px">All parts (${head}):</p>${chips}</div>`;
}

/* ================= grid points ================= */
// Every grid point of a labelled face or part (corners, groove ends at the outline, groove crossings) is a label: where
// the corners' perspective puts it unless a person moved it. Moved ones are kept on the keyframe (k.grid) or the part
// (x.grid) as { "i,j": [x, y] }, in the image, so fixing a corner does not move them.
function gridOf(sel = true) { // the selected face's grid on this frame (its keyframe, if there is one), else the selected part's
  const t = selTrack(), at = t && trackAt(t, A.cur);
  if (at) { const k = at.key ? t.keyframes.find(k => k.f === A.cur) : null; return { t, k, rows: 3, cols: 3, corners: at.corners, grid: k?.grid || null }; }
  const x = pieceSel(); if (x && x.f === A.cur) return { x, rows: x.rows, cols: x.cols, corners: x.corners, grid: x.grid || null };
  return null;
}
function gridHit(p) { // a grid point of the selected face or part that is not a corner (while editing grid points)
  if (!A.gridEdit) return null;
  const G = gridOf(); if (!G) return null;
  const pts = labelGrid(G.corners, G.rows, G.cols, G.grid).filter(q => !q.corner);
  let best = null, bd = 8; for (const q of pts) { const d = dist(toScreen(q.at), p); if (d < bd) { bd = d; best = q; } }
  return best && { G, q: best };
}
function setGridPoint(G, key, at) { // on a face, the point belongs to this frame's keyframe (made here if needed)
  let o = G.x;
  if (G.t) { o = G.t.keyframes.find(k => k.f === A.cur); if (!o) { const at0 = trackAt(G.t, A.cur); o = setKey(G.t, A.cur, at0.corners.map(q => q.slice()), at0.occ.slice()); } else touch(o); }
  (o.grid ||= {})[key] = at; return o;
}
function resetGridPoint() { // while editing grid points: the moved one under the pointer, else all of the selected face's / part's here
  if (!A.gridEdit) return false;
  const h = A.mouse && gridHit(A.mouse);
  if (h?.q.moved) { const o = h.G.x || h.G.k; snap('Put back a grid point'); delete o.grid[h.q.key]; if (!Object.keys(o.grid).length) delete o.grid; changed(); return true; }
  const G = gridOf(), o = G && (G.x || G.k), n = o?.grid ? Object.keys(o.grid).length : 0;
  if (!n) { toast('No moved grid points on the selected face here.'); return true; }
  snap('Put back grid points'); delete o.grid; toast(`${n} grid point${n === 1 ? '' : 's'} put back (Ctrl+Z undoes).`); changed(); return true;
}
function toggleGridEdit(on = !A.gridEdit) {
  if (on && !gridOf()) return toast('Select a face or a part first: then Y lets you drag its grid points.');
  A.gridEdit = on; renderSide(); requestRender();
}
// A keyframe written for another corner order (R): its moved grid points get the names they have in the new order.
function rekeyGrid(grid, from, to, rows = 3, cols = 3) {
  if (!grid) return grid;
  const a = labelGrid(from, rows, cols), b = labelGrid(to, rows, cols), out = {};
  for (const [key, at] of Object.entries(grid)) { const q = a.find(q => q.key === key); if (!q) continue; const n = b.reduce((m, r) => dist(r.at, q.at) < dist(m.at, q.at) ? r : m, b[0]); out[n.key] = at; }
  return out;
}
const shiftGrid = (grid, dx, dy) => grid && Object.fromEntries(Object.entries(grid).map(([k, q]) => [k, [clampC(q[0] + dx), clampC(q[1] + dy)]]));
// the outline through the grid points on it (in order around: corner 0 → 1 → 2 → 3), so a moved edge point bends it
function outlinePts(corners, rows, cols, grid) {
  if (!grid) return corners;
  const P = labelGrid(corners, rows, cols, grid), at = (i, j) => P[j * (cols + 1) + i].at, out = [];
  for (let i = 0; i < cols; i++) out.push(at(i, 0));
  for (let j = 0; j < rows; j++) out.push(at(cols, j));
  for (let i = cols; i > 0; i--) out.push(at(i, rows));
  for (let j = rows; j > 0; j--) out.push(at(0, j));
  return out;
}
// the grid lines through the grid points (bent where points were moved), and handles on the selected one
function drawLabelGrid(corners, rows, cols, grid, color, lw, handles) {
  const P = labelGrid(corners, rows, cols, grid), S = P.map(q => toScreen(q.at)), at = (i, j) => S[j * (cols + 1) + i];
  ctx.beginPath();
  for (let i = 1; i < cols; i++) for (let j = 0; j <= rows; j++) (j ? ctx.lineTo : ctx.moveTo).call(ctx, ...at(i, j));
  for (let j = 1; j < rows; j++) for (let i = 0; i <= cols; i++) (i ? ctx.lineTo : ctx.moveTo).call(ctx, ...at(i, j));
  ctx.lineWidth = lw + 1.5; ctx.strokeStyle = 'rgba(0,0,0,.45)'; ctx.stroke(); ctx.lineWidth = lw; ctx.strokeStyle = color; ctx.stroke();
  P.forEach((q, n) => {
    if (q.corner || (!handles && !q.moved)) return;
    const [x, y] = S[n], r = handles ? 4.5 : 2.6, hov = handles && A.mouse && !drag && dist(A.mouse, S[n]) < 8;
    ctx.beginPath(); ctx.moveTo(x, y - r - (hov ? 2 : 0)); ctx.lineTo(x + r + (hov ? 2 : 0), y); ctx.lineTo(x, y + r + (hov ? 2 : 0)); ctx.lineTo(x - r - (hov ? 2 : 0), y); ctx.closePath();
    ctx.fillStyle = q.moved ? '#ff9f1c' : '#fff'; ctx.fill(); ctx.lineWidth = 1.2; ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.stroke();
  });
}

/* ================= rendering ================= */
function requestRender() { if (!raf) raf = requestAnimationFrame(render); }
// the 3×3 grid of a face from its 4 corners (screen px, in click order): the outline closed and the lines between stickers
function drawGuideGrid(S, rows = 3, cols = 3, color = 'rgba(255,213,0,.95)', lw = 1.1) { // (rows × cols; the first side runs along the columns)
  const Hm = homog(S);
  ctx.lineWidth = lw + 1.5; ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.beginPath();
  for (let i = 1; i < cols; i++) { ctx.moveTo(...Hm(i / cols, 0)); ctx.lineTo(...Hm(i / cols, 1)); }
  for (let i = 1; i < rows; i++) { ctx.moveTo(...Hm(0, i / rows)); ctx.lineTo(...Hm(1, i / rows)); }
  ctx.stroke(); ctx.lineWidth = lw; ctx.strokeStyle = color; ctx.stroke();
}
function render() {
  raf = 0; if (!A) return;
  const dpr = devicePixelRatio || 1, W = stage.clientWidth, H = stage.clientHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  const st = stateAt(A.cur), tr = turnAt(A.cur), tp = tr && turnPose();
  const dotAt = (x, y, r, c, o = false, ck = null) => { // one sticker: its label color, and a ring with the color the camera sees
    if (ck?.det) {
      ctx.beginPath(); ctx.arc(x, y, r + 3.2, 0, 7); ctx.lineWidth = 3.4; ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.stroke();
      ctx.lineWidth = 2.4; ctx.strokeStyle = COLORS[ck.det].hex; ctx.stroke();
      if (ck.status === 'bad' || ck.status === 'close') {
        ctx.beginPath(); ctx.arc(x, y, r + 6.6, 0, 7); ctx.lineWidth = 2.2; ctx.strokeStyle = ck.status === 'bad' ? '#ff4757' : '#ffb020';
        if (ck.status === 'close') ctx.setLineDash([3, 3]); ctx.stroke(); ctx.setLineDash([]);
      }
    }
    ctx.globalAlpha = o ? 0.45 : 1;
    ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fillStyle = COLORS[c].hex; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.stroke();
    if (o) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x - r * 1.2, y - r * 1.2); ctx.lineTo(x + r * 1.2, y + r * 1.2); ctx.moveTo(x + r * 1.2, y - r * 1.2); ctx.lineTo(x - r * 1.2, y + r * 1.2); ctx.stroke(); }
    else if (r >= 8) { ctx.fillStyle = COLORS[c].ink; ctx.font = `700 ${Math.round(r * 1.05)}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(c === '?' ? '?' : c, x, y + 0.5); }
    ctx.globalAlpha = 1;
  };
  if (A.trk?.bmp) { const [x0, y0] = toScreen([0, 0]), [x1, y1] = toScreen([1, 1]); ctx.drawImage(A.trk.bmp, x0, y0, x1 - x0, y1 - y0); }
  const pvOn = !A.trk && A.preview?.show;
  for (const { t, at } of visibleTracks()) {
    if (A.trk && (t === A.trk.t || A.trk.kind === 'cube')) continue;
    if (pvOn && !A.preview.mine) continue;
    const sel = t.id === A.sel, S = at.corners.map(toScreen), Hm = homog(S), kg0 = at.key ? t.keyframes.find(k => k.f === A.cur)?.grid : null;
    ctx.beginPath(); outlinePts(at.corners, 3, 3, kg0).map(toScreen).forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.closePath();
    ctx.fillStyle = sel ? 'rgba(91,140,255,.12)' : 'rgba(255,255,255,.04)'; ctx.fill();
    ctx.lineWidth = sel ? 2.2 : 1.4; ctx.strokeStyle = sel ? '#5b8cff' : 'rgba(255,255,255,.8)'; ctx.stroke();
    const kg = at.key ? t.keyframes.find(k => k.f === A.cur)?.grid : null;
    drawLabelGrid(at.corners, 3, 3, kg, sel ? 'rgba(91,140,255,.75)' : 'rgba(255,255,255,.4)', 1, sel && A.mode === 'select' && A.gridEdit);
    const cols = faceStickers(st, t.face, t.rot), occ = new Set(at.occ), cell = Math.min(dist(S[0], S[1]), dist(S[0], S[3])) / 3, r = clamp(cell * 0.2, 3.5, 13);
    const chk = checkOn && (video.paused || sel) ? colorCheck(t, at) : null;
    cols.forEach((c, k) => {
      const uv = cellUV(t, k, tr);
      if (!uv) { // on the turning layer's strip: drawn from the 3D pose below, or marked as moving
        if (tp) return;
        const [x, y] = Hm((k % 3 + 0.5) / 3, (Math.floor(k / 3) + 0.5) / 3);
        ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.setLineDash([2, 3]); ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.stroke(); ctx.setLineDash([]); return;
      }
      const [x, y] = Hm(uv[0], uv[1]), ck = chk?.[k];
      dotAt(x, y, r, c, occ.has(k), ck);
    });
    const center = st[FACES.indexOf(t.face) * 9 + 4], label = `${t.face} · ${COLORS[center].name}${at.key ? ' ◆' : ''}`;
    ctx.font = '600 12px system-ui'; const tw = ctx.measureText(label).width, top = S.reduce((m, p) => p[1] < m[1] ? p : m, S[0]);
    const lx = clamp(top[0] - tw / 2 - 8, 4, W - tw - 20), ly = clamp(top[1] - 30, 4, H - 24);
    ctx.fillStyle = sel ? '#5b8cff' : 'rgba(15,17,21,.85)'; roundRect(lx, ly, tw + 16, 22, 11); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(label, lx + 8, ly + 11.5);
    if (sel) S.forEach((p, j) => {
      ctx.beginPath(); ctx.rect(p[0] - 5.5, p[1] - 5.5, 11, 11);
      ctx.fillStyle = at.key ? '#fff' : 'rgba(15,17,21,.9)'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#5b8cff'; ctx.stroke();
    });
  }
  if (pvOn) for (const q of previewFaces()) { // preview tracking: what B's labels would show here (lighter over your labels)
    const lite = A.preview.mine, S = q.corners.map(toScreen), Hm = homog(S), cell = Math.min(dist(S[0], S[1]), dist(S[0], S[3])) / 3, r = clamp(cell * (lite ? 0.08 : 0.14), 2, 8);
    ctx.beginPath(); S.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.closePath();
    ctx.setLineDash(lite ? [6, 4] : []); ctx.lineWidth = 2; ctx.strokeStyle = '#3ecf8e'; ctx.stroke(); ctx.setLineDash([]);
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(62,207,142,.6)'; ctx.beginPath();
    for (let i = 1; i < 3; i++) { ctx.moveTo(...Hm(i / 3, 0)); ctx.lineTo(...Hm(i / 3, 1)); ctx.moveTo(...Hm(0, i / 3)); ctx.lineTo(...Hm(1, i / 3)); }
    ctx.stroke();
    for (let k = 0; k < 9; k++) { const [x, y] = Hm((k % 3 + 0.5) / 3, (Math.floor(k / 3) + 0.5) / 3), c = st[FACES.indexOf(q.face) * 9 + k];
      ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fillStyle = COLORS[c]?.hex || '#888'; ctx.fill(); ctx.lineWidth = 1.2; ctx.strokeStyle = 'rgba(0,0,0,.8)'; ctx.stroke(); }
    if (q.key) S.forEach(p => { ctx.beginPath(); ctx.arc(p[0], p[1], 3.5, 0, 7); ctx.fillStyle = '#3ecf8e'; ctx.fill(); });
    const label = `${q.face} · tracker`;
    ctx.font = '600 11px system-ui'; const tw = ctx.measureText(label).width, bot = S.reduce((m, p) => p[1] > m[1] ? p : m, S[0]);
    const lx = clamp(bot[0] - tw / 2 - 7, 4, W - tw - 18), ly = clamp(bot[1] + 8, 4, H - 22);
    ctx.fillStyle = 'rgba(15,17,21,.85)'; roundRect(lx, ly, tw + 14, 20, 10); ctx.fill(); ctx.fillStyle = '#3ecf8e'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(label, lx + 7, ly + 10.5);
  }
  const gp = goodPose();
  if (gp) { // whole cube outline: visible edges solid, hidden ones faint
    for (const e of cubeEdges(gp)) {
      const a = toScreen(e.a), b2 = toScreen(e.b);
      ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b2);
      ctx.setLineDash(e.hidden ? [3, 5] : []); ctx.lineWidth = e.hidden ? 1 : 1.3; ctx.strokeStyle = e.hidden ? 'rgba(58,214,255,.35)' : 'rgba(58,214,255,.75)'; ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  if (tp) { // the turning layer from the 3D pose: its block's edges and the stickers it carries off the side faces
    ctx.setLineDash([]); ctx.lineWidth = 1.6; ctx.strokeStyle = 'rgba(255,176,32,.9)'; ctx.beginPath();
    for (const e of turnedLayerEdges(tp, tr)) { ctx.moveTo(...toScreen(e.a)); ctx.lineTo(...toScreen(e.b)); }
    ctx.stroke();
    const drawn = new Set(visibleTracks().map(x => x.t.face));
    for (const q of turnedStickers(tp, tr)) {
      if (Math.floor(q.i / 9) === FACES.indexOf(tr.face) && drawn.has(tr.face)) continue; // drawn with its face track
      const S = q.quad.map(toScreen), [x, y] = toScreen(q.at), cell = Math.min(dist(S[0], S[1]), dist(S[0], S[3])) / 0.284 / 3;
      dotAt(x, y, clamp(cell * 0.2 * Math.max(0.4, q.facing), 3, 13), st[q.i]);
    }
  }
  if (A.cube && gp) for (const c of cornerPoints(gp)) { // fit cube: corner handles
    if (!c.at) continue;
    const [x, y] = toScreen(c.at), pin = A.cube.pins.has(c.i);
    ctx.beginPath(); if (c.visible) ctx.rect(x - 6, y - 6, 12, 12); else ctx.arc(x, y, 3.5, 0, 7);
    ctx.fillStyle = c.visible ? (pin ? '#3ad6ff' : 'rgba(15,17,21,.9)') : 'rgba(58,214,255,.35)'; ctx.fill();
    if (c.visible) { ctx.lineWidth = 2; ctx.strokeStyle = '#3ad6ff'; ctx.stroke(); }
  }
  for (const q of posePreds() || []) { // faces the 3D pose predicts (not labeled on this frame)
    const S = q.corners.map(toScreen), Hm = homog(S), hov = A.mouse && inPoly(A.mouse, S);
    ctx.beginPath(); S.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.closePath();
    ctx.fillStyle = hov ? 'rgba(58,214,255,.2)' : 'rgba(58,214,255,.05)'; ctx.fill();
    ctx.setLineDash([5, 5]); ctx.lineWidth = hov ? 2.2 : 1.5; ctx.strokeStyle = '#3ad6ff'; ctx.stroke();
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(58,214,255,.45)'; ctx.beginPath();
    for (let i = 1; i < 3; i++) { ctx.moveTo(...Hm(i / 3, 0)); ctx.lineTo(...Hm(i / 3, 1)); ctx.moveTo(...Hm(0, i / 3)); ctx.lineTo(...Hm(1, i / 3)); }
    ctx.stroke(); ctx.setLineDash([]);
    if (hov || q.facing > 0.3) {
      const label = `${q.face} · ${COLORS[centerOf(q.face)].name} · predicted${hov ? ' · click to add' : ''}`;
      ctx.font = '600 12px system-ui'; const tw = ctx.measureText(label).width, c = centroid(S);
      const lx = clamp(c[0] - tw / 2 - 8, 4, W - tw - 20), ly = clamp(c[1] - 11, 4, H - 24);
      ctx.fillStyle = hov ? '#3ad6ff' : 'rgba(15,17,21,.75)'; roundRect(lx, ly, tw + 16, 22, 11); ctx.fill();
      ctx.fillStyle = hov ? '#00151c' : '#3ad6ff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(label, lx + 8, ly + 11.5);
    }
  }
  for (const pr of props() || []) {
    const S = pr.corners.map(toScreen), hov = A.mouse && inPoly(A.mouse, S);
    ctx.beginPath(); S.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.closePath();
    ctx.fillStyle = hov ? 'rgba(255,176,32,.22)' : 'rgba(255,176,32,.08)'; ctx.fill();
    ctx.setLineDash([7, 5]); ctx.lineWidth = hov ? 2.4 : 1.8; ctx.strokeStyle = '#ffb020'; ctx.stroke(); ctx.setLineDash([]);
    const label = `${pr.face} · ${COLORS[centerOf(pr.face)].name}? · click to accept`;
    ctx.font = '600 12px system-ui'; const tw = ctx.measureText(label).width, top = S.reduce((m, p) => p[1] < m[1] ? p : m, S[0]);
    const lx = clamp(top[0] - tw / 2 - 8, 4, W - tw - 20), ly = clamp(top[1] - 30, 4, H - 24);
    ctx.fillStyle = '#ffb020'; roundRect(lx, ly, tw + 16, 22, 11); ctx.fill();
    ctx.fillStyle = '#1a1300'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(label, lx + 8, ly + 11.5);
  }
  drawPieces();
  if (A.mode === 'new') {
    const P = A.pending.map(toScreen);
    if (A.mouse && P.length < 4) P.push(A.mouse);
    ctx.setLineDash([6, 5]); ctx.strokeStyle = '#ffd500'; ctx.lineWidth = 1.6; ctx.beginPath();
    P.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); if (P.length === 4) ctx.closePath(); ctx.stroke(); ctx.setLineDash([]);
    if (P.length === 4 && newGrid) drawGuideGrid(P, ...PART_SIZES[partSize]); // placing the 4th corner: the grid follows the pointer
    A.pending.map(toScreen).forEach(p => { ctx.beginPath(); ctx.arc(p[0], p[1], 5, 0, 7); ctx.fillStyle = '#ffd500'; ctx.fill(); ctx.strokeStyle = '#000'; ctx.lineWidth = 1.5; ctx.stroke(); });
  }
  if (A.trk?.kind === 'cube' && A.trk.pose) for (const e of cubeEdges(A.trk.pose)) {
    ctx.beginPath(); ctx.moveTo(...toScreen(e.a)); ctx.lineTo(...toScreen(e.b)); ctx.setLineDash(e.hidden ? [3, 5] : []);
    ctx.lineWidth = e.hidden ? 1 : 2; ctx.strokeStyle = e.hidden ? 'rgba(255,176,32,.45)' : '#ffb020'; ctx.stroke(); ctx.setLineDash([]);
  }
  if (A.trk?.q) {
    const S = A.trk.q.map(toScreen), Hm = homog(S);
    ctx.beginPath(); S.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.closePath();
    ctx.fillStyle = 'rgba(255,176,32,.12)'; ctx.fill(); ctx.lineWidth = 2.2; ctx.strokeStyle = '#ffb020'; ctx.stroke();
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,176,32,.7)'; ctx.beginPath();
    for (let i = 1; i < 3; i++) { ctx.moveTo(...Hm(i / 3, 0)); ctx.lineTo(...Hm(i / 3, 1)); ctx.moveTo(...Hm(0, i / 3)); ctx.lineTo(...Hm(1, i / 3)); }
    ctx.stroke();
    const occ = A.trk.path.at(-1)?.occ || [];
    occ.forEach(k => { const [x, y] = Hm((k % 3 + 0.5) / 3, (Math.floor(k / 3) + 0.5) / 3); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x - 6, y - 6); ctx.lineTo(x + 6, y + 6); ctx.moveTo(x + 6, y - 6); ctx.lineTo(x - 6, y + 6); ctx.stroke(); });
  }
  if (A.ghost?.f === A.cur) { // tracker benchmark: where the tracker put the face on this frame
    const S = A.ghost.corners.map(toScreen);
    ctx.beginPath(); S.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.closePath();
    ctx.setLineDash([6, 4]); ctx.lineWidth = 2; ctx.strokeStyle = '#ff4fd8'; ctx.stroke(); ctx.setLineDash([]);
    S.forEach(p => { ctx.beginPath(); ctx.arc(p[0], p[1], 3.5, 0, 7); ctx.fillStyle = '#ff4fd8'; ctx.fill(); });
    ctx.font = '600 12px system-ui'; const bot = S.reduce((m, p) => p[1] > m[1] ? p : m, S[0]), tw = ctx.measureText(A.ghost.label).width;
    const lx = clamp(bot[0] - tw / 2 - 8, 4, W - tw - 20), ly = clamp(bot[1] + 10, 4, H - 24);
    ctx.fillStyle = '#ff4fd8'; roundRect(lx, ly, tw + 16, 22, 11); ctx.fill(); ctx.fillStyle = '#1a0016'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(A.ghost.label, lx + 8, ly + 11.5);
  }
  if (evOn && !A.trk && video.paused) drawEvidence();
  if (A.trk) { /* no magnifier or corner view while tracking: they read the paused video */ }
  else if (A.quad) drawQuad(W, H); else drawLoupe(W, H);
  const mp = $('#modePill');
  if (A.gridEdit && !gridOf()) A.gridEdit = false; // grid editing is for the selected face or part
  const np = props()?.length || 0;
  mp.hidden = A.mode !== 'new' && !np && !(A.gridEdit && gridOf());
  mp.classList.remove('bottom');
  // each mode with a button to leave it (touch screens have no Esc); the keys are mentioned where there is a keyboard
  // (the text changes on every frame while tracking; the buttons stay the same elements, so a tap on them always lands)
  const pill = (txt, btns = '') => {
    mp.hidden = false;
    if (mp.dataset.btns !== btns || !mp.firstElementChild) { mp.innerHTML = `<span class="ib-txt"></span>${btns}`; mp.dataset.btns = btns; mp.dataset.txt = ''; }
    if (mp.dataset.txt !== txt) { const e = mp.firstElementChild; e.innerHTML = txt; e.title = e.textContent; mp.dataset.txt = txt; }
  };
  const key = k => `<span class="pill-hint"> (${k})</span>`;
  if (A.trk?.kind === 'cube') {
    const t = A.trk, way = t.pass ? 'back again, to check' : t.dir > 0 ? 'forward' : 'backward', both = t.colors && COLOR_BOTH ? ` (pass ${t.pass ? 2 : 1}/2)` : '';
    pill(`${t.preview ? 'Cube tracker' : 'Tracking the cube'}: ${way}${both} · frame ${A.cur}/${A.frames.length - 1}`, `<button class="btn sm" data-pact="stop" title="Stop tracking${t.preview ? '' : ', keeping what was tracked'} (Esc)">Stop</button>${key('Esc')}`);
  }
  else if (A.trk) pill(`Tracking the ${FACE_NAMES[A.trk.t.face]} face ${A.trk.dir > 0 ? 'forward' : 'backward'} · frame ${A.cur}`, `<button class="btn sm" data-pact="stop" title="Stop tracking (Esc)">Stop</button>${key('Esc')}`);
  else if (A.cube) pill(`Fit cube · drag a corner square onto the real corner, or inside the cube to move it`, `<button class="btn sm" data-pact="cubeDone" title="Finish fitting the cube (M or Esc)">Done</button>${key('M')}`);
  else if (A.mode === 'new') { const sz = PART_SIZES[partSize], part = partSize > 0; pill(part ? `<b>${A.pending.length}/4</b> Part: 4 corners from the dot, first side ${sz[1]} cell${sz[1] === 1 ? '' : 's'}${A.pending.length === 3 ? '<span class="pill-hint"> · G: shape</span>' : ''}` : `<b>${A.pending.length}/4</b> Click the 4 corners of a face, going around it${A.pending.length === 3 ? `<span class="pill-hint"> · I ${newGrid ? 'hides' : 'shows'} the grid</span>` : ''}`, `<span class="part-sizes" role="group" aria-label="Size: a whole face or part of one">${PART_SIZES.map((z, i) => `<button class="btn sm${i === partSize ? ' on' : ''}" data-pact="size${i}" aria-pressed="${i === partSize}" aria-label="${sizeTxt(z)}" title="${sizeTitle(z)}${i === partSize ? '. Click again (or G) for the next shape' : ' (G cycles)'}">${sizeIcon(z)}</button>`).join('')}</span><button class="btn sm" data-pact="cancelNew" title="Cancel (Esc)">Cancel</button>`); }
  else if (A.gridEdit && gridOf()) pill(`<b>Grid points</b> · drag the diamonds onto the grooves (Shift: finer)<span class="pill-hint"> · Delete: put back the one under the pointer, or all of them here</span>`, `<button class="btn sm" data-pact="gridDone" title="Stop editing grid points (Y or Esc)">Done</button>${key('Y')}`);
  else if (np) pill(`${np} face${np > 1 ? 's' : ''} found<span class="pill-hint"> · tap one to accept</span>`, `<button class="btn sm primary" data-pact="all">${np > 1 ? 'Accept all' : 'Accept'}</button> <button class="btn sm" data-pact="none">Dismiss</button>`);
  else { delete mp.dataset.btns; delete mp.dataset.txt; }
  renderInfoBar(pvOn); $('#ibMain').hidden = !mp.hidden; // (a mode's message takes the bar's place)
  draw3D();
}
// Magnifier: shows the video around the corner being placed or dragged, drawn from the full-resolution frame.
function drawLoupe(W, H) {
  if (!loupeOn || !video.videoWidth) return;
  const focus = drag?.kind === 'corner' ? drag.cur : A.mouse && (A.mode === 'new' || A.hoverHandle) ? A.mouse : null;
  if (!focus) return;
  const vw = video.videoWidth, vh = video.videoHeight, s0 = A.view.z * A.L.dw / vw; // screen px per video px
  const m = Math.max(s0 * 2, Math.min(s0 * 4, 12)), k = m / s0, D = Math.round(Math.min(220, W * 0.4, H * 0.45));
  if (D < 80) return;
  const right = focus[0] < D + 40 && focus[1] < D + 40, X = right ? W - D - 12 : 12, Y = 12, cx = X + D / 2, cy = Y + D / 2;
  const n = toNorm(...focus), half = D / 2 / m, Lm = q => [cx + (q[0] - focus[0]) * k, cy + (q[1] - focus[1]) * k];
  ctx.save(); roundRect(X, Y, D, D, 10); ctx.clip();
  ctx.fillStyle = '#000'; ctx.fillRect(X, Y, D, D);
  ctx.imageSmoothingEnabled = m < 5;
  ctx.drawImage(video, n[0] * vw - half, n[1] * vh - half, 2 * half, 2 * half, X, Y, D, D);
  ctx.imageSmoothingEnabled = true;
  const t = selTrack(), at = A.mode !== 'new' && t && trackAt(t, A.cur);
  if (at) {
    const S = at.corners.map(toScreen).map(Lm);
    ctx.beginPath(); S.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.closePath();
    ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(91,140,255,.9)'; ctx.stroke();
  }
  if (A.mode === 'new') {
    const P = A.pending.map(toScreen).map(Lm);
    if (P.length) { ctx.setLineDash([6, 5]); ctx.strokeStyle = '#ffd500'; ctx.lineWidth = 1.5; ctx.beginPath(); [...P, [cx, cy]].forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.stroke(); ctx.setLineDash([]); }
    if (P.length === 3 && newGrid) drawGuideGrid([...P, [cx, cy]], ...PART_SIZES[partSize]);
    P.forEach(p => { ctx.beginPath(); ctx.arc(p[0], p[1], 4, 0, 7); ctx.fillStyle = '#ffd500'; ctx.fill(); });
  }
  // crosshair with a dark outline so it shows on any background
  const arm = (w, col) => { ctx.lineWidth = w; ctx.strokeStyle = col; ctx.beginPath();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { ctx.moveTo(cx + dx * 4, cy + dy * 4); ctx.lineTo(cx + dx * 16, cy + dy * 16); } ctx.stroke(); };
  arm(3, 'rgba(0,0,0,.8)'); arm(1.2, '#fff');
  const label = `${Math.round(k)}× · L hides`; ctx.font = '600 11px system-ui';
  const tw = ctx.measureText(label).width; ctx.fillStyle = 'rgba(10,12,16,.8)'; ctx.fillRect(X, Y + D - 20, tw + 14, 20);
  ctx.fillStyle = '#e8eaef'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(label, X + 7, Y + D - 10);
  ctx.restore();
  roundRect(X, Y, D, D, 10); ctx.lineWidth = 1.5; ctx.strokeStyle = '#5b8cff'; ctx.stroke();
}
// Corner view (Q): the stage becomes a 2x2 grid of zoomed views, one per corner of the selected face, each placed
// where its corner is on screen. Tiles are drawn from the full-resolution frame; editing happens in video pixels.
function quadTiles(W, H) {
  const t = selTrack(), at = t && trackAt(t, A.cur);
  if (!at || !video.videoWidth) return { t, at, tiles: [] };
  const vw = video.videoWidth, vh = video.videoHeight, V = at.corners.map(([x, y]) => [x * vw, y * vh]);
  // with the grid crossings: 4 columns (crossing, corner, corner, crossing) x 2 rows; the editable corners stay together
  // in the middle, each crossing beside its corner on the same side
  const cols = quadInner ? 4 : 2, g = 6, tw = (W - (cols + 1) * g) / cols, th = (H - 3 * g) / 2;
  const side = (dist(V[0], V[1]) + dist(V[1], V[2]) + dist(V[2], V[3]) + dist(V[3], V[0])) / 4;
  // by default a tile spans about a third of the face's side; the wheel scales that
  const m = clamp(Math.sqrt(tw * th) * 3.2 / Math.max(side, 1) * quadZ, 0.5, 40);
  const s0 = V.reduce((b, p, i) => p[0] + p[1] < V[b][0] + V[b][1] ? i : b, 0); // top-left corner on screen
  const col = i => g + i * (tw + g), r0 = g, r1 = 2 * g + th, a = quadInner ? 1 : 0, b = a + 1;
  const tiles = [[col(a), r0], [col(b), r0], [col(b), r1], [col(a), r1]].map(([x, y], q) => {
    const j = (s0 + q) % 4, live = drag?.kind === 'qcorner' && drag.j === j;
    return { x, y, w: tw, h: th, j, m, c: live ? drag.center : V[j], name: ['Top left', 'Top right', 'Bottom right', 'Bottom left'][q] };
  });
  if (quadInner) { // where the sticker grid lines cross, next to each corner: on the dark gaps when the corners are right
    const Hm = homog(V), U = [[0, 0], [1, 0], [1, 1], [0, 1]];
    [[col(0), r0], [col(3), r0], [col(3), r1], [col(0), r1]].forEach(([x, y], q) => {
      const j = (s0 + q) % 4, uv = [(1 + U[j][0]) / 3, (1 + U[j][1]) / 3];
      tiles.push({ x, y, w: tw, h: th, j, m, inner: true, uv, c: Hm(...uv), name: 'Grid crossing' });
    });
  }
  return { t, at, tiles, V, vw, vh };
}
const tileMap = (T, v) => [T.x + T.w / 2 + (v[0] - T.c[0]) * T.m, T.y + T.h / 2 + (v[1] - T.c[1]) * T.m];
const tileInv = (T, p) => [T.c[0] + (p[0] - T.x - T.w / 2) / T.m, T.c[1] + (p[1] - T.y - T.h / 2) / T.m];
function drawQuad(W, H) {
  ctx.fillStyle = '#0b0d11'; ctx.fillRect(0, 0, W, H);
  const { t, at, tiles, V } = quadTiles(W, H);
  if (!tiles.length) {
    ctx.fillStyle = '#98a1b0'; ctx.font = '14px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(t ? 'The selected face is not labeled on this frame.' : visibleTracks().length ? 'Press Tab to select a face.' : 'No face is labeled on this frame.', W / 2, H / 2);
    return;
  }
  const s0 = A.L.dw / video.videoWidth; // screen px per video px in the fitted view
  for (const T of tiles) {
    ctx.save(); roundRect(T.x, T.y, T.w, T.h, 8); ctx.clip();
    ctx.fillStyle = '#000'; ctx.fillRect(T.x, T.y, T.w, T.h);
    ctx.imageSmoothingEnabled = T.m < 5;
    ctx.drawImage(video, T.c[0] - T.w / 2 / T.m, T.c[1] - T.h / 2 / T.m, T.w / T.m, T.h / T.m, T.x, T.y, T.w, T.h);
    ctx.imageSmoothingEnabled = true;
    if (quadOthers) { // the other faces labeled on this frame, for consistent corners (O hides them)
      const vw2 = video.videoWidth, vh2 = video.videoHeight;
      for (const { t: o, at: oa } of visibleTracks()) {
        if (o === t) continue;
        const P = oa.corners.map(([x, y]) => tileMap(T, [x * vw2, y * vh2])), Ho = homog(P);
        ctx.beginPath(); P.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.closePath();
        ctx.lineWidth = 1.3; ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.stroke();
        ctx.beginPath(); for (let i = 1; i < 3; i++) { ctx.moveTo(...Ho(i / 3, 0)); ctx.lineTo(...Ho(i / 3, 1)); ctx.moveTo(...Ho(0, i / 3)); ctx.lineTo(...Ho(1, i / 3)); }
        ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,.3)'; ctx.stroke();
        for (const p of P) { // its corners: a ring (white: keyframe, amber: interpolated), with the face's letter
          ctx.beginPath(); ctx.arc(p[0], p[1], 6, 0, 7); ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,.8)'; ctx.stroke();
          ctx.lineWidth = 1.5; ctx.strokeStyle = oa.key ? '#fff' : '#ffd500'; ctx.stroke();
          ctx.font = '700 10px system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillStyle = 'rgba(0,0,0,.8)'; ctx.fillText(o.face, p[0] + 9, p[1] - 8); ctx.fillStyle = '#fff'; ctx.fillText(o.face, p[0] + 8, p[1] - 9);
        }
      }
    }
    const S = V.map(v => tileMap(T, v)), Hm = homog(S);
    ctx.beginPath(); S.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.closePath();
    ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(91,140,255,.9)'; ctx.stroke();
    ctx.beginPath(); for (let i = 1; i < 3; i++) { ctx.moveTo(...Hm(i / 3, 0)); ctx.lineTo(...Hm(i / 3, 1)); ctx.moveTo(...Hm(0, i / 3)); ctx.lineTo(...Hm(1, i / 3)); }
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(91,140,255,.45)'; ctx.stroke();
    // the corner: crosshair with a gap, so the pixel under it stays visible
    const [cx, cy] = T.inner ? Hm(...T.uv) : S[T.j];
    const arm = (w, col) => { ctx.lineWidth = w; ctx.strokeStyle = col; ctx.beginPath();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { ctx.moveTo(cx + dx * 5, cy + dy * 5); ctx.lineTo(cx + dx * 18, cy + dy * 18); } ctx.stroke(); };
    arm(3.2, 'rgba(0,0,0,.85)'); arm(1.4, T.inner ? '#3ee0ff' : at.key ? '#fff' : '#ffd500');
    const label = T.inner ? T.name : `${T.name} · ${Math.round(T.m / s0)}×`;
    ctx.font = '600 11.5px system-ui'; const lw = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(10,12,16,.82)'; ctx.fillRect(T.x, T.y, lw + 16, 22);
    ctx.fillStyle = '#e8eaef'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(label, T.x + 8, T.y + 11.5);
    ctx.restore();
    roundRect(T.x, T.y, T.w, T.h, 8); ctx.lineWidth = drag?.kind === 'qcorner' && drag.j === T.j ? 2.2 : 1; ctx.strokeStyle = drag?.kind === 'qcorner' && drag.j === T.j ? '#5b8cff' : '#2a303b'; ctx.stroke();
  }
}
function toggleNewGrid() { newGrid = !newGrid; prefs.set('newGrid', newGrid); requestRender(); toast(newGrid ? 'The 3×3 grid shows while you place the 4th corner.' : 'No grid while placing corners (I shows it again).'); }
function toggleOthers() {
  if (!A?.quad) return;
  quadOthers = !quadOthers; prefs.set('quadOthers', quadOthers); requestRender();
}
function toggleInner() {
  if (!A?.quad) return;
  quadInner = !quadInner; prefs.set('quadInner', quadInner); requestRender();
}
function toggleQuad() {
  if (!A) return;
  A.quad = !A.quad;
  if (A.quad) {
    if (A.mode === 'new') cancelNew();
    if (!(selTrack() && trackAt(selTrack(), A.cur))) { const v = visibleTracks()[0]; if (v) { A.sel = v.t.id; renderSide(); drawTimeline(); } }
  }
  $('#tQuad').setAttribute('aria-pressed', !!A.quad); cv.style.cursor = A.quad ? 'crosshair' : ''; requestRender();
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
    if (A.quad) {
      const q = quadTiles(A.L.W, A.L.H), T = q.tiles.find(T => p[0] >= T.x && p[0] < T.x + T.w && p[1] >= T.y && p[1] < T.y + T.h);
      if (!T) return;
      if (T.inner) return toast('Grid crossings follow the corners: adjust a corner until the crosshairs sit on the gaps between stickers.');
      snap('Move corner');
      // click: the corner goes where you clicked; Shift: keep it and drag it at quarter speed
      drag = { kind: 'qcorner', t: q.t, j: T.j, center: T.c, m: T.m, last: p, cur: e.shiftKey ? q.V[T.j] : tileInv(T, p) };
      setQuadCorner(q.vw, q.vh); cv.setPointerCapture(e.pointerId); requestRender(); return;
    }
    if (A.cube) {
      cubeSync();
      const cs = cornerPoints(A.cube.pose).filter(c => c.visible && c.at), hit = cs.find(c => dist(toScreen(c.at), p) < 12);
      if (hit) { snap('Fit cube'); drag = { kind: 'cubecorner', i: hit.i }; cv.setPointerCapture(e.pointerId); return; }
      if (inPoly(p, hull(cs.map(c => toScreen(c.at))))) { snap('Move cube'); drag = { kind: 'cubemove', start: toNorm(...p), base: cs.map(c => ({ X: c.X, at: c.at })) }; cv.setPointerCapture(e.pointerId); return; }
    }
    if (A.mode === 'new') {
      A.pending.push(toNorm(...p).map(clampC));
      if (A.pending.length === 4) finishNew(); else requestRender();
      return;
    }
    const t = selTrack(), at = t && trackAt(t, A.cur);
    if (at) {
      const S = at.corners.map(toScreen), j = S.findIndex(q => dist(q, p) < 10);
      if (j >= 0) { snap('Move corner'); drag = { kind: 'corner', t, j, cur: S[j].slice(), last: p }; cv.setPointerCapture(e.pointerId); requestRender(); return; }
    }
    const pc = pieceSel(), onPieceCorner = pc && pc.f === A.cur && pc.corners.some(q => dist(toScreen(q), p) < 10);
    const gh = !onPieceCorner && gridHit(p);
    if (gh) { snap('Move grid point'); drag = { kind: 'gpt', G: gh.G, key: gh.q.key, cur: toScreen(gh.q.at), last: p, moved: false }; cv.setPointerCapture(e.pointerId); requestRender(); return; }
    const ph = pieceHit(p);
    if (ph) {
      if (A.psel !== ph.x.id || A.sel) { A.psel = ph.x.id; A.sel = null; renderSide(); drawTimeline(); }
      if (ph.j >= 0) { snap('Move corner of a part'); drag = { kind: 'pcorner', x: ph.x, j: ph.j, cur: toScreen(ph.x.corners[ph.j]), last: p }; }
      else { snap('Move part of a face'); drag = { kind: 'pmove', x: ph.x, start: toNorm(...p), base: ph.x.corners.map(c => c.slice()), gbase: ph.x.grid || null, moved: false }; }
      cv.setPointerCapture(e.pointerId); requestRender(); return;
    }
    if (A.psel) { A.psel = null; renderSide(); }
    const pr = (props() || []).find(q => inPoly(p, q.corners.map(toScreen)));
    if (pr) { accept([pr]); return; }
    const pq = (posePreds() || []).find(q => inPoly(p, q.corners.map(toScreen)));
    if (pq) { addPred(pq); return; }
    const hit = visibleTracks().reverse().find(({ at }) => inPoly(p, at.corners.map(toScreen)));
    if (hit) {
      if (A.sel !== hit.t.id) { A.sel = hit.t.id; A.psel = null; renderSide(); drawTimeline(); }
      snap('Move face'); drag = { kind: 'move', t: hit.t, start: toNorm(...p), base: hit.at.corners.map(c => c.slice()), occ: hit.at.occ, gbase: hit.at.key ? hit.t.keyframes.find(k => k.f === A.cur)?.grid : null, moved: false };
      cv.setPointerCapture(e.pointerId);
    } else { drag = { kind: 'pan', p, tx: A.view.tx, ty: A.view.ty, click: true, moved: false }; cv.setPointerCapture(e.pointerId); }
    requestRender();
  });
  const setQuadCorner = (vw, vh) => {
    const at = trackAt(drag.t, A.cur); if (!at) return;
    const c = at.corners.map(q => q.slice()); c[drag.j] = [clampC(drag.cur[0] / vw), clampC(drag.cur[1] / vh)];
    setKey(drag.t, A.cur, c, at.occ.slice()); A.dirty = true; setSave('busy', 'Unsaved');
  };
  cv.addEventListener('pointermove', e => {
    if (!A) return;
    const p = stagePoint(e); A.mouse = p;
    if (drag?.kind === 'cubecorner' || drag?.kind === 'cubemove') {
      const q = toNorm(...p);
      if (drag.kind === 'cubecorner') { A.cube.pins.set(drag.i, q); cubeRefit([...A.cube.pins].map(([i, at]) => ({ X: CUBE_CORNERS[i], at }))); }
      else cubeRefit(drag.base.map(c => ({ X: c.X, at: [c.at[0] + q[0] - drag.start[0], c.at[1] + q[1] - drag.start[1]] })));
      drag.moved = true; requestRender(); return;
    }
    if (drag?.kind === 'qcorner') {
      const f = (e.shiftKey ? 0.25 : 1) / drag.m;
      drag.cur = [drag.cur[0] + (p[0] - drag.last[0]) * f, drag.cur[1] + (p[1] - drag.last[1]) * f]; drag.last = p;
      setQuadCorner(video.videoWidth, video.videoHeight); requestRender(); return;
    }
    if (A.quad && !drag) return;
    if (!drag) {
      if (A.mode === 'new') return requestRender();
      const t = selTrack(), at = t && trackAt(t, A.cur);
      const onHandle = (!!at && at.corners.map(toScreen).some(q => dist(q, p) < 10)) || !!gridHit(p);
      const preds = posePreds(), onProp = !onHandle && [...(props() || []), ...(preds || [])].some(q => inPoly(p, q.corners.map(toScreen)));
      if (props() || preds?.length) requestRender(); // hover highlight
      cv.style.cursor = onHandle ? 'grab' : onProp ? 'pointer' : visibleTracks().some(({ at }) => inPoly(p, at.corners.map(toScreen))) ? 'move' : A.view.z > 1 ? 'grab' : 'crosshair';
      if (onHandle || onHandle !== A.hoverHandle) { A.hoverHandle = onHandle; requestRender(); }
      return;
    }
    if (drag.kind === 'pan') {
      if (drag.click && (A.view.z === 1 || (!drag.moved && dist(p, drag.p) < 3))) return;
      drag.moved = true; cv.style.cursor = 'grabbing';
      A.view.tx = drag.tx + p[0] - drag.p[0]; A.view.ty = drag.ty + p[1] - drag.p[1]; applyView(); requestRender(); return;
    }
    const n = toNorm(...p).map(clampC);
    if (drag.kind === 'gpt') {
      const f = e.shiftKey ? 0.25 : 1;
      drag.cur = [drag.cur[0] + (p[0] - drag.last[0]) * f, drag.cur[1] + (p[1] - drag.last[1]) * f]; drag.last = p;
      setGridPoint(drag.G, drag.key, toNorm(...drag.cur).map(clampC)); drag.moved = true;
    } else if (drag.kind === 'pcorner') {
      const f = e.shiftKey ? 0.25 : 1;
      drag.cur = [drag.cur[0] + (p[0] - drag.last[0]) * f, drag.cur[1] + (p[1] - drag.last[1]) * f]; drag.last = p;
      drag.x.corners[drag.j] = toNorm(...drag.cur).map(clampC);
    } else if (drag.kind === 'pmove') {
      const dx = n[0] - drag.start[0], dy = n[1] - drag.start[1];
      if (!drag.moved && Math.hypot(dx * A.L.dw, dy * A.L.dh) * A.view.z < 3) return;
      drag.moved = true; drag.x.corners = drag.base.map(q => [clampC(q[0] + dx), clampC(q[1] + dy)]); if (drag.gbase) drag.x.grid = shiftGrid(drag.gbase, dx, dy);
    } else if (drag.kind === 'corner') {
      const at = trackAt(drag.t, A.cur); if (!at) return;
      const f = e.shiftKey ? 0.25 : 1; // Shift: fine adjustment
      drag.cur = [drag.cur[0] + (p[0] - drag.last[0]) * f, drag.cur[1] + (p[1] - drag.last[1]) * f]; drag.last = p;
      const c = at.corners.map(q => q.slice()); c[drag.j] = toNorm(...drag.cur).map(clampC); setKey(drag.t, A.cur, c, at.occ.slice());
    } else {
      const dx = n[0] - drag.start[0], dy = n[1] - drag.start[1];
      if (!drag.moved && Math.hypot(dx * A.L.dw, dy * A.L.dh) * A.view.z < 3) return;
      drag.moved = true; const k = setKey(drag.t, A.cur, drag.base.map(q => [clampC(q[0] + dx), clampC(q[1] + dy)]), drag.occ.slice()); if (drag.gbase) k.grid = shiftGrid(drag.gbase, dx, dy);
    }
    A.dirty = true; setSave('busy', 'Unsaved'); requestRender();
  });
  const end = () => {
    if (!drag || !A) { drag = null; return; }
    const d = drag; drag = null;
    if ((d.kind === 'move' || d.kind === 'pmove' || d.kind === 'gpt') && !d.moved) { A.undo.pop(); updateUndo(); return; }
    if (d.kind === 'cubecorner' || d.kind === 'cubemove') {
      if (!d.moved) { A.undo.pop(); updateUndo(); return; }
      if (d.kind === 'cubemove') A.cube.pins = new Map();
      const names = cubeCommit(); A.cube.lastFaces = names; return;
    }
    if (d.kind === 'pan') { if (d.click && !d.moved && A.sel) { A.sel = null; renderSide(); drawTimeline(); } requestRender(); return; }
    changed();
  };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  cv.addEventListener('pointerleave', () => { if (A && !drag) { A.mouse = null; A.hoverHandle = false; requestRender(); } });
  cv.addEventListener('dblclick', e => {
    if (!A || A.mode !== 'select' || A.quad) return;
    const t = selTrack(), at = t && trackAt(t, A.cur); if (!at) return;
    const p = stagePoint(e), Hm = homog(at.corners.map(toScreen));
    for (let k = 0; k < 9; k++) { const c = Hm((k % 3 + 0.5) / 3, (Math.floor(k / 3) + 0.5) / 3), cell = dist(Hm(0, 0), Hm(1 / 3, 0)); if (dist(c, p) < cell * 0.45) { toggleOcc(k); break; } }
  });
  cv.addEventListener('wheel', e => {
    if (!A) return; e.preventDefault();
    // horizontal scroll (trackpad swipe) or Shift + wheel steps frames; vertical wheel or pinch zooms
    if (!e.ctrlKey && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))) { const n = wheelSteps(e); if (n) { video.pause(); seek(A.cur + n); } return; }
    const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    if (A.quad) { quadZ = clamp(quadZ * f, 0.2, 10); prefs.set('quadZoom', quadZ); requestRender(); return; }
    zoomAt(stagePoint(e), f);
  }, { passive: false });
}
// Turns wheel/trackpad deltas into whole frame steps: one per mouse-wheel notch, one per ~30 px of trackpad travel.
function wheelSteps(e) {
  let d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
  if (e.deltaMode === 1) d *= 40; else if (e.deltaMode === 2) d *= 400;
  if (Math.abs(d) >= 50) { wacc = 0; return Math.sign(d); }
  wacc += d; const n = Math.trunc(wacc / 30); wacc -= n * 30; return n;
}
function zoomAt(p, factor) {
  const z = clamp(A.view.z * factor, 0.4, 16), k = z / A.view.z;
  A.view.tx = p[0] - (p[0] - A.view.tx) * k; A.view.ty = p[1] - (p[1] - A.view.ty) * k; A.view.z = z;
  if (z === 1 || (z < 1 && Math.abs(z - 1) < 1e-9)) { A.view.tx = 0; A.view.ty = 0; }
  if (z < 1) { A.view.tx = A.L.W * (1 - z) / 2; A.view.ty = A.L.H * (1 - z) / 2; } // zoomed out: centered
  applyView(); requestRender();
}
const zoomKey = f => { if (A.quad) { quadZ = clamp(quadZ * f, 0.2, 10); prefs.set('quadZoom', quadZ); return requestRender(); } zoomAt(A.mouse || [A.L.W / 2, A.L.H / 2], f); };
function zoomToFace() {
  const t = selTrack(), at = t && trackAt(t, A.cur);
  if (!at) return toast(t ? 'The selected face is not in view on this frame.' : 'Select a face first.');
  const xs = at.corners.map(c => A.L.ox + c[0] * A.L.dw), ys = at.corners.map(c => A.L.oy + c[1] * A.L.dh);
  const bw = Math.max(...xs) - Math.min(...xs), bh = Math.max(...ys) - Math.min(...ys);
  const z = clamp(Math.min(A.L.W / Math.max(bw, 1), A.L.H / Math.max(bh, 1)) * 0.6, 1, 16);
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2, cy = (Math.max(...ys) + Math.min(...ys)) / 2;
  A.view = { z, tx: A.L.W / 2 - z * cx, ty: A.L.H / 2 - z * cy }; applyView(); requestRender();
}
function toggleLoupe() {
  loupeOn = !loupeOn; prefs.set('loupe', loupeOn); $('#tLoupe').setAttribute('aria-pressed', loupeOn);
  toast(loupeOn ? 'Corner magnifier on: it appears while you place or drag a corner.' : 'Corner magnifier off.'); requestRender();
}
function fit() { A.view = { z: 1, tx: 0, ty: 0 }; applyView(); requestRender(); }

/* ================= actions ================= */
function startNew() { if (!A) return; video.pause(); A.mode = 'new'; A.pending = []; requestRender(); }
function cancelNew() { A.mode = 'select'; A.pending = []; requestRender(); }
function finishNew() {
  if (partSize > 0) { const c = A.pending.slice(); A.mode = 'select'; A.pending = []; return addPiece(c, PART_SIZES[partSize]); }
  const corners = orderCorners(A.pending);
  A.mode = 'select'; A.pending = [];
  // faces already shown elsewhere on this frame are unlikely; one whose overlay this quad covers is being relabeled
  const c = corners.reduce((m, q) => [m[0] + q[0] / 4, m[1] + q[1] / 4], [0, 0]);
  const used = new Set(visibleTracks().filter(({ at }) => !inPoly(c, at.corners)).map(x => x.t.face));
  const s = suggest(corners, used);
  snap(`Label ${FACE_NAMES[s.face]} face`);
  toast(addFace(corners, s.face, s.rot) ? `Added to the ${FACE_NAMES[s.face]} face track. Check the colors; R rotates, 1–6 changes the face.` : `Added ${FACE_NAMES[s.face]} face. Check the colors; R rotates.`);
  setTab('faces'); changed();
}
// Adds a keyframe for `face` on the current frame, into that face's track (made if needed). True if the track existed.
function addFace(corners, face, rot, src = 'human', reviewed = true, f = A.cur, fromPose = false) {
  const t = { id: uid(), face, rot, keyframes: [{ f: f, corners, occluded: [], src }] };
  const done = (k, tr) => { // record the tool's proposal as it was placed; a person who accepted it reviewed it
    if (TOOL.has(src)) { k.proposal = canonPose(k, tr.face, tr.rot); k.reviewed = reviewed; if (reviewed) touch(k); } else touch(k);
  };
  const ex = A.labels.tracks.find(x => x.face === face);
  if (ex) {
    mergeInto(ex, t); A.sel = ex.id;
    // a new keyframe inside or next to a labeled stretch takes the corner order of its nearest connected neighbor
    const ks = ex.keyframes, i = ks.findIndex(k => k.f === f), k = ks[i];
    const nb = [!k.gap && ks[i - 1], ks[i + 1] && !ks[i + 1].gap && ks[i + 1]].filter(Boolean).sort((a, b) => Math.abs(a.f - f) - Math.abs(b.f - f))[0];
    // (faces projected from a cube pose already list the right corners: no guessing from image positions)
    if (nb && !fromPose) Object.assign(k, shiftKey(k, cornerShift(nb.corners, k.corners, false)));
    done(k, ex); return true;
  }
  done(t.keyframes[0], t);
  A.labels.tracks.push(t); sortTracks(A.labels.tracks); A.sel = t.id; return false;
}

/* ================= face tracker ================= */
// T: track the selected face from its previous keyframe up to this frame and put one keyframe here (Shift+T: from
// its next keyframe back to this frame). The keyframe is marked src 'track' and not reviewed; frames in between stay
// interpolated. If the face does not move in a straight line in between, the message says where interpolation is
// furthest off, so a keyframe can be added there the same way. Existing keyframes are never changed; Esc stops.
const TRACK_HINT_PX = 3; // interpolation further off than this from the tracked path: suggest a keyframe there
async function runTrack(dir) {
  if (!A || A.trk) return;
  const t = selTrack(); if (!t) return toast('Select a face first, then press T to track it to this frame.');
  const f1 = A.cur, ks = t.keyframes;
  if (ks.some(k => k.f === f1)) return toast(`There is already a keyframe of the ${FACE_NAMES[t.face]} face here. Go to the frame where you want the next keyframe and press T (Shift+T tracks back from the next keyframe).`);
  const from = dir > 0 ? ks.slice().reverse().find(k => k.f < f1) : ks.find(k => k.f > f1);
  if (!from) return toast(dir > 0 ? `The ${FACE_NAMES[t.face]} face has no keyframe before this frame. Shift+T tracks back to here from its next keyframe.` : `The ${FACE_NAMES[t.face]} face has no keyframe after this frame. T tracks to here from its previous keyframe.`);
  video.pause(); if (A.mode === 'new') cancelNew(); A.props = null;
  const trk = A.trk = { t, dir, f0: from.f, f1, from, stop: false, path: [], q: null, bmp: null, reason: '' };
  let resolve; trk.done = new Promise(r => { resolve = r; });
  renderSide(); requestRender();
  const a = A;
  try {
    a.src ||= await FrameSource.open(a.file, a.frames);
    let last = performance.now();
    const res = await followFace(a.src, { f0: from.f, corners: from.corners, occ: from.occluded || [], dir, end: f1 }, {
      stop: () => trk.stop || A !== a,
      onFrame: async (p, bmp) => {
        trk.path.push(p);
        if (!bmp) return;
        trk.bmp?.close(); trk.bmp = bmp; trk.q = p.corners; A.cur = p.f;
        if (performance.now() - last > 30) { updateTransport(); drawTimeline(); requestRender(); await yieldNow(); last = performance.now(); }
      },
    });
    trk.reason = res.reason || '';
  } catch (e) { trk.reason = 'error'; toast('Tracking failed: ' + e.message, 'error'); }
  finally {
    trk.bmp?.close(); trk.bmp = null;
    if (A === a) { a.trk = null; applyTrack(trk); }
    resolve();
  }
}
function applyTrack(trk) {
  const { t, dir, f0, f1, from, path } = trk, name = FACE_NAMES[t.face];
  const lastF = path.at(-1)?.f ?? f0;
  if (!A.labels.tracks.includes(t)) { seek(f1); return; } // the track went away while tracking
  // remember where the tracker saw the face (this session only): used to point out badly interpolated frames
  if (path.length > 1) { const m = (A.tpaths ||= {})[t.id] ||= new Map(); for (const p of smoothPath(path).slice(1)) m.set(p.f, p.corners); }
  if (lastF !== f1) { // did not get here: add nothing, show where it was lost
    seek(trk.reason === 'stopped' || trk.reason === 'error' ? f1 : lastF); requestRender(); renderSide();
    if (trk.reason === 'error') return;
    return toast(trk.reason === 'stopped' ? 'Stopped; no keyframe added.' : `Lost the ${name} face at frame ${lastF} (${trk.reason}), before reaching frame ${f1}. No keyframe added. Label the face nearer to frame ${f0} (or here by hand), then press T again.`);
  }
  const end = path.at(-1);
  snap(`Track ${name} face to frame ${f1}`);
  const k = { f: f1, corners: end.corners.map(q => q.slice()), occluded: end.occ.slice(), src: 'track', reviewed: false };
  k.proposal = canonPose(k, t.face, t.rot); k.updated = new Date().toISOString(); const by = annotator(); if (by) k.by = by;
  const ks = t.keyframes; ks.push(k); ks.sort((x, y) => x.f - y.f);
  // gaps (a gap on a keyframe hides the stretch before it): the tracked stretch between the two keyframes is shown;
  // a hidden stretch on the other side of the new keyframe stays hidden
  if (dir < 0 && from.gap) { delete from.gap; if (ks.indexOf(k) > 0) k.gap = true; }
  A.sel = t.id; const h = A.trackHint = trackHint(t);
  seek(f1); changed();
  toast(`Tracked the ${name} face from frame ${f0} to ${f1}: keyframe added here, not reviewed yet (K marks it reviewed).` +
    (h ? ` Between frames ${h.a} and ${h.b} the face does not move in a straight line: interpolation is up to ${h.d.toFixed(1)} px off at frame ${h.f}. Press H to go there, then T to add a keyframe.` : ' Interpolation now follows the tracked path within ' + TRACK_HINT_PX + ' px everywhere it was tracked.'), 'ok');
}
// Where is interpolation between the face's keyframes furthest from where the tracker saw the face? (null if within
// TRACK_HINT_PX everywhere the tracker went this session)
function trackHint(t) {
  const m = A.tpaths?.[t.id]; if (!m) return null;
  const vw = A.meta.video?.width || video.videoWidth, vh = A.meta.video?.height || video.videoHeight, ks = t.keyframes;
  let best = null;
  for (let i = 0; i + 1 < ks.length; i++) {
    const a = ks[i], b = ks[i + 1]; if (b.gap) continue;
    for (let f = a.f + 1; f < b.f; f++) {
      const c = m.get(f); if (!c) continue;
      const u = (f - a.f) / (b.f - a.f), d = Math.max(...c.map((q, n) => Math.hypot((a.corners[n][0] + (b.corners[n][0] - a.corners[n][0]) * u - q[0]) * vw, (a.corners[n][1] + (b.corners[n][1] - a.corners[n][1]) * u - q[1]) * vh)));
      if (d > TRACK_HINT_PX && (!best || d > best.d)) best = { id: t.id, f, d, a: a.f, b: b.f };
    }
  }
  return best;
}
// Covers the tracker set by itself (earlier versions marked stickers that looked different as covered): tracked
// keyframes whose covered stickers are still exactly what the tracker proposed. Covers a person changed are kept.
function trackerCovers() {
  const out = [];
  for (const t of A.labels.tracks) for (const k of t.keyframes) {
    if (k.src !== 'track' || !k.occluded?.length) continue;
    const now = canonPose(k, t.face, t.rot).occluded, was = k.proposal?.occluded || now;
    if (JSON.stringify(now) === JSON.stringify(was)) out.push(k);
  }
  return out;
}
function clearTrackerCovers() {
  const ks = trackerCovers(); if (!ks.length) return;
  snap('Clear covers set by the tracker');
  for (const k of ks) k.occluded = []; // the tracker's proposal keeps what it had marked
  changed(); toast(`Cleared the covered stickers on ${ks.length} tracked keyframe${ks.length > 1 ? 's' : ''}. Ctrl+Z brings them back.`, 'ok');
}
function gotoHint() {
  const t0 = A && selTrack(); if (t0) A.trackHint = trackHint(t0); // the selected face, with its keyframes as they are now
  const h = A?.trackHint; if (!h) return toast('No suggestion right now. After T, H goes to where interpolation is furthest from the tracked path.');
  const t = track(h.id); if (!t) { A.trackHint = null; return; }
  A.sel = t.id; seek(h.f); renderSide();
}
// B / Shift+B: track the whole cube forward / backward from the last cube pose on a keyframe (this frame's, or the
// nearest one before / after it) up to the next one or the end of the video. Afterwards the tracked poses are smoothed
// and keyframes are added (not reviewed) for every face facing the camera on the fewest frames that make the 3D
// interpolation follow the tracked cube within CUBE_TOL px, plus where faces come into or leave view. Existing
// keyframes are never changed. Esc stops; what was tracked up to there is kept.
const CUBE_TOL = 3;
async function runCube(dir) {
  if (!A || A.trk) return;
  const N = poseNodes(A).list, rf = recFocalFixed(A);
  const start = rf && (dir > 0 ? N.filter(n => n.f <= A.cur).at(-1) : N.find(n => n.f >= A.cur));
  // no labeled cube pose to start from: with the cube state known, find and follow the cube by its colors
  if (!start && !/\?/.test(stateAt(A.cur))) return runColorCube(dir);
  if (!rf) return toast('Tracking the cube needs the recording\'s focal length: label 2 faces together on a few frames first, or enter the cube state (and its moves) so the cube can be found by its colors.');
  if (!start) return toast(dir > 0 ? 'No cube pose on a keyframe at or before this frame. Label 2 faces here (or use Fit cube, M), then press B.' : 'No cube pose on a keyframe at or after this frame. Shift+B tracks back from one.');
  const next = dir > 0 ? N.find(n => n.f > start.f) : N.filter(n => n.f < start.f).at(-1), end = next ? next.f : dir > 0 ? A.frames.length - 1 : 0;
  if (end === start.f) return toast('Already at the end of the video.');
  video.pause(); if (A.mode === 'new') cancelNew(); if (A.cube) A.cube = null; A.props = null;
  const { W, H } = vidSize(A), trk = A.trk = { kind: 'cube', t: null, dir, f0: start.f, f1: end, stop: false, path: [], q: null, bmp: null, pose: null, reason: '' };
  let resolve; trk.done = new Promise(r => { resolve = r; });
  seek(start.f); renderSide(); requestRender();
  const a = A;
  try {
    a.src ||= await FrameSource.open(a.file, a.frames);
    let last = performance.now();
    const res = await followCube(a.src, { f0: start.f, pose: { R: start.R, t: start.t, focal: rf, W, H }, faces: poseFaces(A, start.f, true), dir, end }, {
      stop: () => trk.stop || A !== a,
      onFrame: async (p, bmp) => {
        trk.path.push(p);
        if (!bmp) return;
        trk.bmp?.close(); trk.bmp = bmp; trk.pose = { ...p.pose, W, H }; A.cur = p.f;
        if (performance.now() - last > 30) { updateTransport(); drawTimeline(); requestRender(); await yieldNow(); last = performance.now(); }
      },
    });
    trk.reason = res.reason || '';
  } catch (e) { trk.reason = 'error'; toast('Tracking failed: ' + e.message, 'error'); }
  finally {
    trk.bmp?.close(); trk.bmp = null;
    if (A === a) { a.trk = null; applyCube(trk, next); }
    resolve();
  }
}
// B without a labeled pose to start from, when the cube state is known: the cube is found by its colors (js/cubefit.js
// cubeTracker: a whole-cube fit locked to the cube state, then followed frame to frame, found again where it is lost)
// from this frame to the next cube keyframe or the end, at about 30 frames per second, skipping frames during moves.
// Stretches where the cube was followed get keyframes as after B; between them the faces get a gap (not interpolated).
// The tracking itself, shared by B and Preview tracking: frames f0 → end, plus the frames in `force`. Resolves with
// { path: [{ f, pose, faces }] (in tracking order, video-pixel poses where the cube was followed; faces: refined outlines), labels (trackedLabels), reason }.
// The color cube tracker in a worker (js/cubeworker.js), or on the page where workers cannot load modules; step()
// resolves with { r: { status, faces }, pose }. The frame's pixels are handed over to the worker (not copied).
// the recording's calibrated colors (Calibrate colors), as the tracker starts from them; null: its typical colors
const trackRefs = a => { const c = a.labels.color_model?.colors; return c && 'WYROGB'.split('').every(k => c[k]?.mean?.length === 3) ? Object.fromEntries('WYROGB'.split('').map(k => [k, c[k].mean])) : null; };
function trackerClient(opts) {
  let w = null, local = null, id = 0, ok = false; const waiting = new Map();
  try {
    w = new Worker(new URL(`./cubeworker.js?v=${APP_VERSION}`, import.meta.url), { type: 'module' });
    w.onmessage = e => { ok = true; const p = waiting.get(e.data.id); waiting.delete(e.data.id); if (e.data.error) p?.rej(new Error(e.data.error)); else p?.res(e.data); };
    w.onerror = e => { e.preventDefault?.(); w.terminate(); w = null; for (const p of waiting.values()) p.retry(); waiting.clear(); };
    w.postMessage({ type: 'init', opts }, (opts.plateFrom?.samples || []).map(x => x.buf));
  } catch { w = null; }
  const inline = (rgba, wd, ht, args) => { local ||= cubeTracker(trackerOpts(opts)); const r = local.step(rgba, wd, ht, args); return { r, pose: local.pose }; };
  return {
    step(rgba, wd, ht, args) {
      if (!w) return Promise.resolve(inline(rgba, wd, ht, args));
      // the worker could still fail to load (offline without the module, an old browser): then on the page, from here on
      const copy = ok ? null : rgba.slice();
      return new Promise((res, rej) => {
        const k = ++id; waiting.set(k, { res, rej, retry: () => { try { res(inline(copy, wd, ht, args)); } catch (err) { rej(err); } } });
        w.postMessage({ type: 'step', id: k, buf: rgba.buffer, w: wd, h: ht, args }, [rgba.buffer]);
      });
    },
    close() { w?.terminate(); w = null; },
  };
}
// Both ways (COLOR_BOTH): after the pass from f0 to the end, a second tracker goes back from the end to f0, and each frame
// keeps the pose that matches the colors better (a wrong lock one way is rarely there the other way; frames where the
// cube was lost one way are often followed the other way). The way back also has the background picture (js/cubefit.js
// buildPlate): from frames of the first pass (every PLATE.every-th, at most PLATE.max), what is at each pixel when the
// tracked cube is not there (table, wall, where the hands usually are), so those colors are not taken for stickers.
const COLOR_BOTH = true;
async function colorTrack(a, { f0, end, dir = 1, force = null, stop = () => false, onFrame = async () => {} }) {
  const fps = a.meta.video?.fps_nominal || 30, step = Math.max(1, Math.round(fps / 30)), rf = recFocalFixed(a), best = new Map();
  let reason = '', last = f0;
  a.src ||= await FrameSource.open(a.file, a.frames);
  const plateFrom = { samples: [], w: 0, h: 0 }, every = Math.max(PLATE.every, Math.ceil(Math.abs(end - f0) / PLATE.max));
  const pass = async (from, d, to, n) => {
    let tracker = null;
    try {
      for await (const fr of a.src.frames(from, d, { end: to, maxWidth: 640, rgba: true })) {
        if (stop()) { fr.bmp.close(); reason = 'stopped'; break; }
        if ((fr.i - f0) % step && !force?.has(fr.i)) { fr.bmp.close(); continue; }
        if (n === 0) last = fr.i;
        tracker ||= trackerClient({ ...(rf ? { focal: rf * fr.scale } : {}), ...(trackRefs(a) ? { refs: trackRefs(a) } : {}), ...(n === 1 && plateFrom.samples.length ? { plateFrom } : {}) });
        const keep = n === 0 && COLOR_BOTH && fr.i % every === 0 ? fr.rgba.slice() : null; // (the step hands the frame to the worker)
        const { r, pose: p } = await tracker.step(fr.rgba, fr.w, fr.h, { state: stateAt(fr.i, a), moving: !!a.labels.moves.find(m => m.f0 <= fr.i && fr.i < m.f1) });
        let pose = null;
        if ((r.status === 'tracked' || r.status === 'acquired') && r.faces.length) {
          pose = { R: p.R, t: p.t, focal: p.focal / fr.scale };
          if (keep) { plateFrom.samples.push({ buf: keep.buffer, pose: { R: p.R, t: p.t, focal: p.focal } }); plateFrom.w = fr.w; plateFrom.h = fr.h; }
          // each face's outline refined in the image (normalized, the face's own corner order); m: how well it matches
          const e = { f: fr.i, pose, faces: Object.fromEntries(r.faces.map(q => [q.face, q.fixed.map(([x, y]) => [x / fr.w, y / fr.h])])), m: r.match ?? 0 };
          const o = best.get(fr.i); if (!o || e.m > o.m + 0.02) best.set(fr.i, e);
        }
        await onFrame(fr, pose, n); // closes fr.bmp (or keeps it)
      }
    } finally { tracker?.close(); }
  };
  await pass(f0, dir, end, 0);
  if (COLOR_BOTH && reason !== 'stopped' && last !== f0) await pass(last, -dir, f0, 1);
  const path = [...best.values()].sort((x, y) => dir * (x.f - y.f));
  // stretches (split where the cube was not followed for more than 0.4 s; a move alone is shorter) and their keyframes
  const { W, H } = vidSize(a);
  anchorTilt(path, ANCHOR, { W, H }); // one big face: its tilt from the frames around where two faces were seen (js/anchors.js)
  return { path, labels: trackedLabels(path, { fps, W, H }), reason };
}
async function runColorCube(dir, { preview = false } = {}) {
  const N = poseNodes(A).list, next = preview ? null : dir > 0 ? N.find(n => n.f > A.cur) : N.filter(n => n.f < A.cur).at(-1);
  const f0 = preview ? 0 : A.cur, end = next ? next.f : dir > 0 ? A.frames.length - 1 : 0;
  if (end === f0) return toast('Already at the end of the video.');
  video.pause(); if (A.mode === 'new') cancelNew(); if (A.cube) A.cube = null; A.props = null;
  const { W, H } = vidSize(A), trk = A.trk = { kind: 'cube', colors: true, preview, pass: 0, t: null, dir, f0, f1: end, stop: false, path: [], q: null, bmp: null, pose: null, reason: '' };
  let resolve; trk.done = new Promise(r => { resolve = r; });
  renderSide(); requestRender();
  const a = A; let last = performance.now();
  try {
    const res = await colorTrack(a, { f0, end, dir, stop: () => trk.stop || A !== a, onFrame: async (fr, pose, n) => {
      trk.pass = n; trk.bmp?.close(); trk.bmp = fr.bmp; trk.pose = pose ? { ...pose, W, H } : null; A.cur = fr.i;
      if (performance.now() - last > 30) { updateTransport(); drawTimeline(); requestRender(); await yieldNow(); last = performance.now(); }
    } });
    trk.path = res.path; trk.labels = res.labels; trk.reason = res.reason;
  } catch (e) { trk.reason = 'error'; toast(/WebM|frame times/i.test(e.message) ? e.message : 'Tracking failed: ' + e.message, 'error'); }
  finally {
    trk.bmp?.close(); trk.bmp = null;
    if (A === a) { a.trk = null; if (preview) finishPreview(trk); else applyCube(trk, next); }
    resolve();
  }
}
// Preview tracking (W): the color cube tracker over the whole video, kept next to the labels instead of written into
// them. The overlay draws what B's labels would show on each frame (green), the timeline marks where the cube was
// followed, and on frames with faces labeled by hand the pill gives the error against them. Apply adds the result as
// unreviewed keyframes, exactly as B (existing keyframes stay; Ctrl+Z removes them); Discard drops it. It is kept in
// this browser (localStorage), not in the recording's folder.
function runPreview() {
  if (!A || A.trk) return;
  if (/\?/.test(stateAt(0))) return toast('The cube tracker finds the cube by its colors: enter the cube state (and its moves) first (Cube tab).');
  A.preview = null; return runColorCube(1, { preview: true });
}
function finishPreview(trk) {
  const lab = trk.labels;
  if (!lab?.segments.length) { renderSide(); requestRender(); return toast(`Could not find the cube by its colors${trk.reason === 'stopped' ? ' (stopped)' : ''}. Check the cube state and its moves.`); }
  const followed = lab.stretches.reduce((n, [a, b]) => n + b - a + 1, 0);
  A.preview = { labels: lab, path: trk.path, reason: trk.reason, show: true, mine: true, followed, created: Date.now(), tv: TRACKER_VERSION };
  savePreview(A); renderSide(); drawTimeline(); requestRender();
  toast(`Tracker done${trk.reason === 'stopped' ? ' (stopped early)' : ''}: the cube was followed on ${followed} of ${A.frames.length} frames in ${lab.stretches.length} stretch${lab.stretches.length === 1 ? '' : 'es'} (green). Your labels are unchanged; its numbers are in the Prediction tab.`, 'ok');
}
// the preview is kept in this browser (per recording) so it is still there after a reload; poses and outlines rounded
const previewKey = a => 'cubecam.preview.' + (a.meta.demo ? 'demo.' + a.meta.demo : a.id);
function savePreview(a) {
  const pv = a.preview, r = (v, d) => Array.isArray(v) ? v.map(x => r(x, d)) : Math.round(v * d) / d;
  try {
    if (!pv) return localStorage.removeItem(previewKey(a));
    const path = pv.path.map(p => [p.f, r(p.pose.R, 1e5), r(p.pose.t, 1e4), r(p.pose.focal, 10), Object.fromEntries(Object.entries(p.faces || {}).map(([k, c]) => [k, c.map(([x, y]) => [r(x, 1e4), r(y, 1e4)])]))]);
    localStorage.setItem(previewKey(a), JSON.stringify({ v: 1, tv: pv.tv, created: pv.created, reason: pv.reason, path }));
  } catch { /* storage full or off: the preview stays in memory */ }
}
function loadPreview(a) {
  try {
    const o = JSON.parse(localStorage.getItem(previewKey(a)) || 'null'); if (o?.v !== 1 || !o.path.length) return;
    const path = o.path.map(([f, R, t, focal, faces]) => ({ f, pose: { R, t, focal }, faces })), { W, H } = vidSize(a);
    const lab = trackedLabels(path, { fps: a.meta.video?.fps_nominal || 30, W, H }); if (!lab.segments.length) return;
    a.preview = { labels: lab, path, reason: o.reason, show: false, mine: true, followed: lab.stretches.reduce((n, [x, y]) => n + y - x + 1, 0), created: o.created, tv: o.tv || 1 };
  } catch { a.preview = null; }
}
// the next frame (dir 1) or previous (-1) after this one where the preview does not follow the cube ('lost'), or where it
// misses a face labeled by hand by more than 0.3 sticker or does not show it ('err')
function previewNext(kind, dir) {
  const lab = A.preview.labels, N = A.frames.length;
  if (kind === 'lost') { // the start of the next stretch not followed (past the one this frame is in)
    let f = A.cur; while (f >= 0 && f < N && !lab.poseAt(f)) f += dir;
    for (; f >= 0 && f < N; f += dir) if (!lab.poseAt(f)) return f;
    return null; }
  const fs = [...new Set(truthKeys().map(x => x.k.f))].filter(f => dir > 0 ? f > A.cur : f < A.cur).sort((x, y) => dir * (x - y));
  return fs.find(f => previewVsMine(f).some(v => v.st == null || v.st > 0.3)) ?? null;
}
// what the preview shows on frame f: [{ face, corners (normalized, cells 0 2 8 6), key }] for faces facing the camera
function previewFaces(f = A.cur) {
  const pv = A?.preview; if (!pv) return [];
  const lab = pv.labels, p = lab.poseAt(f); if (!p) return [];
  const fc = lab.facesAt(f) || {}, key = !!lab.keyAt(f), { W, H } = vidSize(A);
  return predictFaces({ ...p, W, H }, { minFacing: 0.15 }).map(q => ({ face: q.face, corners: fc[q.face] || q.corners, key }));
}
function togglePreview() {
  if (!A) return;
  if (!A.preview) return runPreview();
  A.preview.show = !A.preview.show; renderSide(); drawTimeline(); requestRender();
  toast(A.preview.show ? 'Tracker shown (green).' : 'Tracker hidden. W shows it again.');
}
function previewMine() { if (!A?.preview) return; A.preview.mine = !A.preview.mine; renderSide(); requestRender(); }
async function applyPreview() {
  const pv = A?.preview; if (!pv || A.trk) return;
  if (!await confirmDialog({ title: 'Copy the tracker into your labels?', body: `Adds keyframes (not reviewed) for every face it shows, as B does, on ${pv.labels.keyframes} frames. Your keyframes stay; Ctrl+Z removes what was added.`, ok: 'Apply' }) || A?.preview !== pv) return;
  applyCube({ kind: 'cube', colors: true, dir: 1, f0: 0, labels: pv.labels, path: pv.path, reason: pv.reason }, null);
  pv.show = false; pv.mine = true; renderSide(); drawTimeline(); requestRender();
}
// U / Use here: the preview's faces on this frame that you have not labeled here become keyframes (not reviewed, like
// B's), to correct by dragging corners: a quick start on frames where it is off, instead of N and four clicks
const usable = (f = A.cur) => { if (!A?.preview?.show) return []; const mine = new Set(A.labels.tracks.filter(t => t.keyframes.some(k => k.f === f)).map(t => t.face)); return previewFaces(f).filter(q => !mine.has(q.face)); };
function usePreviewHere() {
  const qs = usable();
  if (!A?.preview) return toast('The tracker has not run yet: W runs it.');
  if (!A.preview.show) return toast('The tracker is hidden: W shows it.');
  if (!qs.length) return toast(previewFaces().length ? 'Every face the tracker shows here is labeled already.' : 'The tracker does not follow the cube on this frame.');
  snap(`Copy the tracker on frame ${A.cur}`);
  for (const q of qs) { const { corners, rot } = predToKey(q); addFace(corners, q.face, rot, 'track', false, A.cur, true); }
  setTab('faces'); changed();
  toast(`Added the tracker's ${qs.map(q => q.face).join(', ')} face${qs.length > 1 ? 's' : ''} here (amber: not reviewed). Drag the corners where they are off; K marks a face right as it is.`, 'ok');
}
function discardPreview() { if (!A?.preview) return; A.preview = null; savePreview(A); renderSide(); drawTimeline(); requestRender(); toast('Tracker result discarded. Your labels were not changed.'); }
// the preview against the faces labeled by hand on frame f: [{ face, st }] (error in stickers)
function previewVsMine(f = A.cur) {
  const { W, H } = vidSize(A), px = c => c.map(([x, y]) => [x * W, y * H]), pf = previewFaces(f);
  return truthAt(f).map(({ t, k }) => { const q = pf.find(x => x.face === t.face); return { face: t.face, st: q ? outlineError(px(q.corners), px(k.corners)).st : null }; });
}
function previewSection() {
  const pv = A.preview, st = !/\?/.test(stateAt(0));
  if (!pv) return `<div class="sec" id="previewSec"><h3>Cube tracker</h3>
    <p class="mut sm" style="margin:0 0 8px">Follows the cube by its colors over the whole video and draws it in green on the video, next to your labels, with its error against the faces you labeled.${st ? '' : ' Needs the cube state (and its moves): Cube state tab.'}</p>
    <div class="det-row"><button class="btn sm primary" data-act="preview" ${st ? '' : 'disabled'} title="Track the cube by its colors over the whole video (W)">Run the tracker <kbd>W</kbd></button></div></div>`;
  const lab = pv.labels, n = lab.keyframes ?? lab.segments.reduce((m, sg) => m + sg.keys.length, 0);
  return `<div class="sec" id="previewSec"><h3>Cube tracker <label class="switch" style="float:right" title="Draw the tracker's cube on the video, in green (W)"><input type="checkbox" data-act="previewShow" ${pv.show ? 'checked' : ''}><span></span>On video</label></h3>
    <p class="sm" style="margin:0 0 6px">Followed on <b>${pv.followed}</b> of ${A.frames.length} frames in ${lab.stretches.length} stretch${lab.stretches.length === 1 ? '' : 'es'} (green on the timeline).${pv.reason === 'stopped' ? ' Stopped early.' : ''} Made ${fmtDate(pv.created)}, kept in this browser.${pv.tv !== TRACKER_VERSION ? ' <b class="ib-warn">Made by an older version of the tracker: Run again to see the current one.</b>' : ''}</p>
    ${(() => { const r = previewReport(), s = r?.summary; if (!s?.truth_faces) return '<p class="mut sm" style="margin:0 0 6px">Label faces by hand (J suggests where) to see its error against them here.</p>';
      const pct = x => x == null ? '–' : Math.round(x * 100) + '%', st = v => v == null ? '–' : v.toFixed(2);
      return `<p class="sm" id="pvSummary" style="margin:0 0 6px">Against your <b>${s.truth_faces}</b> labeled face${s.truth_faces === 1 ? '' : 's'}: shown on <b>${pct(s.found_share)}</b>, error median <b>${st(s.median_st)}</b> sticker, 90% within ${st(s.p90_st)}, readable (within half a sticker) <b>${pct(s.readable)}</b>. <button class="btn sm" data-act="previewReport" title="Each face, its error, and a report to download (numbers only, no images)">Details</button></p>`; })()}
    <div class="det-row" style="margin-top:6px"><button class="btn sm" data-act="preview" title="Run the tracker again (W runs it when there is none)">Run again</button><button class="btn sm" data-act="previewDiscard" title="Drop the tracker's result (your labels are not changed)">Discard</button></div></div>
    <div class="sec" id="copySec"><h3>Copy into your labels</h3>
    <p class="mut sm" style="margin:0 0 6px">The only buttons here that change your labels. Copied faces are marked not reviewed (amber); Ctrl+Z undoes.</p>
    <div class="det-row"><button class="btn sm" data-act="previewUse" ${pv.show ? '' : 'disabled'} title="Add the tracker's faces on this frame that you have not labeled here (U)">This frame <kbd>U</kbd></button><button class="btn sm" data-act="previewApply" title="Add the tracker's cube as ${n} unreviewed keyframes over the whole video (existing keyframes stay; Ctrl+Z removes them)">Whole video</button></div></div>`;
}
// The frames that get keyframes in one tracked stretch (sorted by frame): where the 3D interpolation needs them to stay
// within CUBE_TOL px of the tracked poses, and where a face comes into or leaves view
function cubeKeys(sorted, { colors = false, f0 = null, next = null } = {}) {
  const { W, H } = vidSize(A); sorted = sorted.map(p => ({ ...p, pose: { ...p.pose, W, H } })); // (the key chooser measures in px)
  const facingAt = p => new Set(predictFaces({ ...p.pose, W, H }, { minFacing: 0.15 }).map(q => q.face));
  const force = [];
  for (let i = 1; i < sorted.length; i++) { const A0 = facingAt(sorted[i - 1]), B0 = facingAt(sorted[i]); for (const f of B0) if (!A0.has(f)) force.push(sorted[i]); for (const f of A0) if (!B0.has(f)) force.push(sorted[i - 1]); }
  const inRange = n => n.f >= sorted[0].f && n.f <= sorted.at(-1).f, context = colors ? [] : poseNodes(A).list.filter(n => !inRange(n));
  const chosen = new Set([...choosePoseKeys(sorted, interpPose, { tol: CUBE_TOL, context }), ...force]);
  if (colors) { chosen.add(sorted[0]); chosen.add(sorted.at(-1)); } // no keyframe of the user's at either end
  return [...chosen].filter(p => (colors || p.f !== f0) && !(next && p.f === next.f)).sort((x, y) => x.f - y.f);
}
function applyCube(trk, next) {
  // in tracking order: the starting pose (a keyframe's) stays as it is; color tracking gives one or more stretches
  // color tracking: stretches and keyframes from trackedLabels (js/cuberun.js), each key with its faces' refined outlines
  const segs = trk.labels ? trk.labels.segments.map(sg => sg.sorted) : [smoothPoses(trk.path).slice().sort((x, y) => x.f - y.f)].filter(sg => sg.length >= 2);
  if (!segs.length) { renderSide(); requestRender(); return toast(trk.colors ? `Could not find the cube by its colors from frame ${trk.f0}${trk.reason === 'stopped' ? ' (stopped)' : ''}. Try another frame, check the cube state and moves, or label 2 faces and press B.` : `Could not track the cube from frame ${trk.f0}${trk.reason ? ` (${trk.reason})` : ''}.`); }
  const { W, H } = vidSize(A), facingAt = p => new Set(predictFaces({ ...p.pose, W, H }, { minFacing: 0.15 }).map(q => q.face));
  const keysOf = sorted => cubeKeys(sorted, { colors: trk.colors, f0: trk.f0, next });
  const keyss = trk.labels ? trk.labels.segments.map(sg => sg.keys.filter(p => !(next && p.f === next.f))) : segs.map(keysOf), nKeys = keyss.reduce((n, k) => n + k.length, 0);
  if (!nKeys) { renderSide(); requestRender(); return toast(`The cube moved too little to need keyframes${trk.reason ? ` (stopped: ${trk.reason})` : ''}.`); }
  snap(`${trk.colors ? 'Find and track' : 'Track'} the cube ${trk.dir > 0 ? 'forward' : 'back'} from frame ${trk.f0}`);
  let added = 0;
  segs.forEach((sorted, si) => {
    for (const p of keyss[si]) for (const q0 of predictFaces({ ...p.pose, W, H }, { minFacing: 0.15 })) {
      const q = p.faces?.[q0.face] ? { ...q0, corners: p.faces[q0.face] } : q0;
      const t = A.labels.tracks.find(x => x.face === q.face);
      if (t?.keyframes.some(k => k.f === p.f)) continue; // existing keyframes stay
      const { corners, rot } = predToKey(q); addFace(corners, q.face, rot, 'track', false, p.f, true); added++;
    }
    // inside the tracked stretch the pose says when each face is in view: a face is hidden (gap) between two of its
    // keyframes exactly when it was out of view somewhere between them
    const vis = new Map(sorted.map(p => [p.f, facingAt(p)])), lo = sorted[0].f, hi = sorted.at(-1).f;
    for (const t of A.labels.tracks) for (let i = 1; i < t.keyframes.length; i++) {
      const k0 = t.keyframes[i - 1], k1 = t.keyframes[i];
      if (k1.f < lo || k0.f > hi) continue;
      // color tracking: the first keyframe of a stretch after an earlier keyframe starts a gap (the cube was lost in
      // between, so its faces are not interpolated across)
      if (trk.colors && k0.f < lo && k1.f >= lo && k1.f <= hi) { k1.gap = true; continue; }
      let known = 0, hidden = false;
      for (let f = k0.f + 1; f < k1.f; f++) { const v = vis.get(f); if (!v) continue; known++; if (!v.has(t.face)) { hidden = true; break; } }
      if (hidden) k1.gap = true; else if (known || k1.f - k0.f === 1) delete k1.gap;
    }
  });
  const first = segs[0][0].f, lastF = segs.at(-1).at(-1).f, why = trk.reason === 'stopped' ? ' (stopped)' : trk.reason ? ` (stopped: ${trk.reason})` : '';
  const to = trk.dir > 0 ? lastF : first, span = trk.colors ? ` on ${segs.length} stretch${segs.length === 1 ? '' : 'es'} between frames ${first} and ${lastF}` : ` from frame ${trk.f0} to ${to}`;
  seek(to);
  changed();
  toast(`${trk.colors ? 'Found and tracked the cube by its colors' : 'Tracked the cube'}${span}${why}: added ${added} keyframe${added === 1 ? '' : 's'} on ${nKeys} frame${nKeys === 1 ? '' : 's'}, not reviewed yet (amber). Ctrl+Z removes them.`, 'ok');
}
function stopTrack() { if (A?.trk) A.trk.stop = true; }

/* ================= tracker benchmark ================= */
const benchCount = () => A.labels.tracks.reduce((s, t) => s + stretches(t).reduce((x, S) => x + S.length - 1, 0), 0);
const APP_VERSION = new URL(import.meta.url).searchParams.get('v') || 'local';
async function runBench() {
  if (!A || A.trk || A.bench) return;
  if (!benchCount()) return toast('The tracker test needs a face with at least two keyframes placed by hand in one visible stretch.');
  video.pause();
  const d = $('#dlg'), a = A, b = A.bench = { stop: false };
  d.className = ''; d.innerHTML = `<form method="dialog"><h3>Testing the tracker…</h3><p class="mut sm" id="bnProg">Starting…</p><progress id="bnBar" max="1" value="0" style="width:100%"></progress>
    <div class="dlg-actions"><button class="btn" value="cancel">Stop</button></div></form>`;
  d.onclose = () => { b.stop = true; }; d.showModal();
  try {
    a.src ||= await FrameSource.open(a.file, a.frames);
    const rep = await benchmark({ file: a.file, frames: a.frames, labels: a.labels, meta: a.meta }, a.src, { appVersion: APP_VERSION }, {
      stop: () => b.stop || A !== a,
      onProgress: ({ run, runs, face, f }) => { if (!$('#bnProg')) return; $('#bnProg').textContent = `Run ${run} of ${runs}: ${FACE_NAMES[face]} face from frame ${f}`; $('#bnBar').value = run / runs; },
    });
    if (A !== a) return;
    a.benchRep = rep; d.onclose = null;
    if (!rep.runs.length) { d.close(); return toast('Stopped before the first run finished.'); }
    showBench(); renderSide();
  } catch (e) { d.onclose = null; d.close(); toast('Tracker test failed: ' + e.message, 'error'); }
  finally { if (A === a) a.bench = null; }
}
function showBench() {
  const rep = A?.benchRep; if (!rep) return;
  const s = rep.summary, pct = x => x == null ? '–' : Math.round(x * 100) + '%', d = $('#dlg');
  const worst = rep.rows.filter(r => r.reached).sort((x, y) => y.err - x.err).slice(0, 10);
  d.className = 'wide';
  d.innerHTML = `<form method="dialog" class="bench"><h3>Tracker test${rep.complete ? '' : ' (stopped early)'}</h3>
    <p class="sm">From ${s.runs} hand keyframes the tracker reached ${s.reached} of ${s.truth_frames} later hand keyframes. Corner error is the largest of the 4 corners, in video pixels.
      Median <b>${s.tracker_median ?? '–'} px</b>; interpolation with that keyframe skipped: median <b>${s.interp_median ?? '–'} px</b>; tracker better on ${pct(s.better_than_interp)} of keyframes. ${rep.timing.ms_per_frame ?? '–'} ms per frame.</p>
    <table class="bench-t"><thead><tr><th>Frames from start</th><th>Keyframes</th><th>Reached</th><th>Median</th><th>90%</th><th>Interpolation median</th><th>Tracker better</th></tr></thead>
      <tbody>${s.by_distance.map(r => `<tr><td>${r.frames}</td><td>${r.n}</td><td>${r.reached}</td><td>${r.median ?? '–'}</td><td>${r.p90 ?? '–'}</td><td>${r.interp_median ?? '–'}</td><td>${pct(r.better_than_interp)}</td></tr>`).join('')}</tbody></table>
    <p class="sm">Within 1 / 2 / 4 / 8 px: ${[1, 2, 4, 8].map(px => pct(s.within_px[px])).join(' / ')}. Stopped before the target: ${s.stopped_early} of ${s.runs}${Object.keys(s.stop_reasons).length ? ` (${Object.entries(s.stop_reasons).map(([k, n]) => `${esc(k)}: ${n}`).join('; ')})` : ''}.</p>
    ${worst.length ? `<h4>Largest errors</h4><p class="mut sm">Show goes to the frame and draws the tracker's corners (dashed magenta) over your keyframe.</p>
    <table class="bench-t"><thead><tr><th>Face</th><th>Frame</th><th>Tracked from</th><th>Error</th><th>Interpolation</th><th></th></tr></thead><tbody>
      ${worst.map((r, i) => `<tr><td>${FACE_NAMES[r.face]}</td><td>${r.f}</td><td>${r.start}</td><td>${r.err} px</td><td>${r.interp ?? '–'}${r.interp != null ? ' px' : ''}</td><td><button class="btn sm" data-worst="${i}">Show</button></td></tr>`).join('')}</tbody></table>` : ''}
    <label class="check sm"><input type="checkbox" id="bnName"> Include the recording's name and source link in the report</label>
    <div class="dlg-actions"><button class="btn" id="bnCopy" value="">Copy summary</button><button class="btn" id="bnDl" value="">Download report</button><button class="btn primary" value="ok">Close</button></div></form>`;
  const out = () => { const r = { ...rep }; if (!$('#bnName').checked) return r; r.recording = { ...r.recording, id: A.id, name: A.meta.name || null, source: A.meta.source ? { ...r.recording.source, url: A.meta.source.url } : r.recording.source }; return r; };
  $('#bnCopy').onclick = async e => { e.preventDefault(); try { await navigator.clipboard.writeText(summaryText(rep)); toast('Summary copied.', 'ok'); } catch { toast('Could not copy.', 'error'); } };
  $('#bnDl').onclick = e => {
    e.preventDefault();
    const url = URL.createObjectURL(new Blob([JSON.stringify(out(), null, 1)], { type: 'application/json' })), l = document.createElement('a');
    l.href = url; l.download = `tracker-test-${rep.created.slice(0, 19).replace(/[-:]/g, '').replace('T', '_')}.json`; document.body.append(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  d.querySelectorAll('[data-worst]').forEach(btn => btn.onclick = e => {
    e.preventDefault(); const r = worst[+btn.dataset.worst]; d.close();
    const t = A.labels.tracks.find(x => x.face === r.face); if (t) A.sel = t.id;
    A.ghost = { f: r.f, corners: r.pred, label: `tracker from frame ${r.start}: ${r.err} px off` }; seek(r.f); renderSide();
  });
  d.onclose = () => { d.className = ''; };
  if (!d.open) d.showModal();
}

/* ================= the preview against your labels ================= */
// The preview (W) is the color tracker run over the whole video, turned into keyframes as B would add them: on every face
// labeled by hand (or a tool's proposal a person corrected) it is compared with the outline B's labels would show there.
// The report holds numbers only (corner positions and errors), no images, so it can be sent without the video.
const CUBE_TEST_FORMAT = 'cubecam-cube-tracking-test';
const truthAt = f => A.labels.tracks.flatMap(t => t.keyframes.filter(k => k.f === f && isTruth(k)).map(k => ({ t, k })));
const truthKeys = () => A.labels.tracks.flatMap(t => t.keyframes.filter(isTruth).map(k => ({ t, k }))).sort((x, y) => x.k.f - y.k.f);
// J / Next to label: the frame where a label teaches the tracker most (suggestFrame).
function nextToLabel() {
  const sg = suggestFrame();
  if (!sg) return toast('No frame to suggest: every frame off the moves is labeled or skipped.');
  A.suggested = sg; video.pause(); seek(sg.f); renderSide();
  toast(`Frame ${sg.f}: ${sg.why}. Label every face you can see at least half of (N), or Skip it in the bar under the video.${A.preview ? '' : ' (Preview tracking, W, makes these suggestions aim at where the tracker fails.)'}`);
}
// The frame worth labeling next, off the moves (±2 frames) and away from frames already labeled by hand. With a tracking
// preview: where it lost the cube, at the ends of what it followed, or where the tracker's own fit and the smoothed labels
// disagree most; each weighed down near labeled frames, so labels spread out. Without one: the middle of the longest
// stretch without labels. Returns { f, why } or null.
function skipSuggested() { if (!A?.suggested) return; (A.skipSuggest ||= new Set()).add(A.suggested.f); A.suggested = null; nextToLabel(); }
function suggestFrame() {
  const N = A.frames.length, fps = A.meta.video?.fps_nominal || 30, moves = A.labels.moves, skip = A.skipSuggest ||= new Set();
  const inMove = f => moves.some(m => f >= m.f0 - 2 && f <= m.f1 + 2);
  const labeled = [...new Set([...truthKeys().map(x => x.k.f), ...pieces().map(x => x.f)])].sort((x, y) => x - y); // faces or parts (partial grids) by hand
  const gapTo = f => { let d = Infinity; for (const g of labeled) d = Math.min(d, Math.abs(g - f)); for (const g of skip) d = Math.min(d, Math.abs(g - f)); return d; }; // skipped frames push suggestions away too
  const spread = f => Math.min(1, gapTo(f) / (0.7 * fps));
  const ok = f => !inMove(f) && !skip.has(f) && !labeled.includes(f);
  const pv = A.preview, { W, H } = vidSize(A);
  let best = null;
  const offer = (f, v, why) => { if (ok(f) && (!best || v > best.v)) best = { f, v, why }; };
  if (pv) {
    const lab = pv.labels, raw = new Map(pv.path.map(p => [p.f, p])), side = q => (Math.hypot((q[1][0] - q[0][0]) * W, (q[1][1] - q[0][1]) * H) + Math.hypot((q[2][0] - q[1][0]) * W, (q[2][1] - q[1][1]) * H)) / 2;
    const E = Math.round(0.2 * fps), run = new Array(N).fill(0); // run: length of the stretch not followed f is in
    for (let f = 0; f < N;) { if (lab.poseAt(f)) { f++; continue; } let g = f; while (g < N && !lab.poseAt(g)) g++; for (let k = f; k < g; k++) run[k] = g - f; f = g; }
    for (let f = 0; f < N; f++) {
      if (run[f]) { offer(f, Math.min(1, run[f] / (0.3 * fps)) * spread(f), `the tracker loses the cube here (${run[f]} frames)`); continue; }
      // near where it finds or loses the cube (not at the ends of the video)
      const S = lab.stretches.find(([x, y]) => f >= x && f <= y);
      if (S && ((S[0] > 0 && f - S[0] <= E) || (S[1] < N - 1 && S[1] - f <= E))) offer(f, 0.8 * spread(f), 'the tracker has just found the cube here or is about to lose it');
      const rp = raw.get(f); if (!rp?.faces) continue;
      const fc = lab.facesAt(f) || {}; let d = 0, n = 0;
      for (const k in rp.faces) { const q = fc[k]; if (!q) continue; const st = side(q) / 3 || 1; for (let i = 0; i < 4; i++) d += Math.hypot((rp.faces[k][i][0] - q[i][0]) * W, (rp.faces[k][i][1] - q[i][1]) * H) / st; n += 4; }
      if (n) offer(f, Math.min(0.75, d / n / 0.4) * spread(f), `the tracker's fit and its smoothed outline disagree here (${(d / n).toFixed(2)} sticker)`);
    }
  }
  if (!best || best.v < 0.15) { // nothing stands out (or no preview): the middle of the longest stretch without labels
    let bf = null, bd = -1;
    for (let f = 0; f < N; f++) if (ok(f)) { const d = gapTo(f); if (d > bd) { bd = d; bf = f; } }
    if (bf != null && (!best || bd > 0.5 * fps)) best = { f: bf, why: labeled.length ? `the furthest frame from any you labeled (${Number.isFinite(bd) ? bd + ' frames' : 'none yet'})` : 'nothing labeled yet' };
  }
  return best && { f: best.f, why: best.why };
}
// corner error between two outlines (normalized corners), in video px: the mean over the 4 corners, in the best of the
// 4 corner orders (which corner is which does not matter for where the outline is)
function outlineErr(pred, truth, W, H) {
  let best = Infinity;
  for (let s = 0; s < 4; s++) { let e = 0; for (let n = 0; n < 4; n++) { const p = pred[(n + s) % 4], q = truth[n]; e += Math.hypot((p[0] - q[0]) * W, (p[1] - q[1]) * H); } best = Math.min(best, e / 4); }
  return best;
}
const quadSize = (q, W, H) => { let a = 0; for (let i = 0; i < 4; i++) { const p = q[i], r = q[(i + 1) % 4]; a += p[0] * W * r[1] * H - r[0] * W * p[1] * H; } return Math.sqrt(Math.abs(a) / 2); };
const median = xs => { if (!xs.length) return null; const v = xs.slice().sort((x, y) => x - y), m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const quantile = (xs, q) => { if (!xs.length) return null; const v = xs.slice().sort((x, y) => x - y); return v[Math.min(v.length - 1, Math.floor(q * v.length))]; };
function previewReport() {
  const pv = A?.preview; if (!pv) return null;
  if (pv.rep && pv.repVer === A.ver) return pv.rep;
  const truth = truthKeys(), n = A.frames.length, { W, H } = vidSize(A);
  // B's labels on every frame of its stretches: on a keyframe the face outlines B adds (refined in the image), between
  // keyframes 3D interpolation of the cube pose
  const lab = pv.labels, raw = new Map(pv.path.map(p => [p.f, p]));
  const moving = f => A.labels.moves.some(m => m.f0 <= f && f < m.f1), r1 = v => v == null ? null : Math.round(v * 10) / 10, r3 = v => v == null ? null : Math.round(v * 1000) / 1000;
  const px = c => c.map(([x, y]) => [x * W, y * H]);
  const outline = (pose, faces, face) => { // normalized corners of `face`: the refined outline if given, else the pose's
    if (faces?.[face]) return faces[face];
    return pose ? predictFaces({ ...pose, W, H }, { minFacing: 0.15 }).find(x => x.face === face)?.corners || null : null;
  };
  const rows = truth.map(({ t, k }) => {
    const T = px(k.corners), sq = squash(T), steep = sq < STEEP, p = lab.poseAt(k.f);
    const q = p ? lab.facesAt(k.f)?.[t.face] || null : null, rp = raw.get(k.f), rq = rp ? outline(rp.pose, rp.faces, t.face) : null;
    const faces = p ? predictFaces({ ...p, W, H }, { minFacing: 0.15 }) : [], c = centroid(k.corners), other = !q && faces.find(x => inPoly(c, x.corners));
    const status = q ? 'found' : other ? 'wrong face' : !p ? (moving(k.f) ? 'during a move' : 'cube not followed') : 'face not shown';
    const e = q && outlineError(px(q), T), re = rq && outlineError(px(rq), T);
    return { f: k.f, face: t.face, status, err_st: e ? r3(e.st) : null, err_px: e ? r1(e.px) : null, raw_err_st: re ? r3(re.st) : null, raw_err_px: re ? r1(re.px) : null,
      face_px: r1(quadSize(k.corners, W, H)), squash: Math.round(sq * 100) / 100, steep, ...(other ? { shown_as: other.face } : {}), truth: T.map(v => v.map(r1)), pred: q ? px(q).map(v => v.map(r1)) : null, pred_n: q };
  });
  const acc = rows.filter(r => !r.steep), found = rows.filter(r => r.status === 'found'), accF = acc.filter(r => r.status === 'found');
  const est = accF.map(r => r.err_st), rawSt = acc.filter(r => r.raw_err_st != null).map(r => r.raw_err_st);
  const by = {}; for (const r of rows) by[r.status] = (by[r.status] || 0) + 1;
  const wob = labelWobble(lab, W, H);
  pv.rep = {
    format: CUBE_TEST_FORMAT, version: 2, created: new Date().toISOString(), app_version: APP_VERSION,
    recording: { frames: n, width: W, height: H, fps: A.meta.video?.fps_nominal || null, source: A.meta.source ? { kind: A.meta.source.kind, dataset: A.meta.source.dataset || null, capture_id: A.meta.source.capture_id || null } : null, demo: A.meta.demo || null, moves: A.labels.moves.length },
    tracking: { stretches: lab.stretches, frames_followed: pv.path.length, keyframes: lab.keyframes },
    summary: { truth_faces: rows.length, truth_frames: new Set(rows.map(r => r.f)).size, steep_faces: rows.length - acc.length, found: found.length, ...Object.fromEntries(Object.entries(by).map(([k, v]) => [k.replace(/ /g, '_'), v])),
      found_share: r3(found.length / (rows.length || 1)), median_st: r3(median(est)), p90_st: r3(quantile(est, 0.9)),
      readable: r3(accF.filter(r => r.err_st <= 0.5).length / (acc.length || 1)), within_0_3_st: r3(accF.filter(r => r.err_st <= 0.3).length / (acc.length || 1)),
      median_px: accF.length ? r1(median(accF.map(r => r.err_px))) : null, tracker_median_st: r3(median(rawSt)), tracker_faces: rawSt.length,
      wobble_st: r3(median(wob)), wobble_p90_st: r3(quantile(wob, 0.9)) },
    rows: rows.map(({ pred_n, ...r }) => r), _pred: rows.map(r => r.pred_n),
  };
  pv.repVer = A.ver; pv.rep.created = new Date(pv.created).toISOString();
  return pv.rep;
}
function showCubeTest() {
  const rep = previewReport(); if (!rep) return;
  const s = rep.summary, d = $('#dlg'), pct = x => x == null ? '–' : Math.round(x * 100) + '%', stk = v => v == null ? '–' : `${v.toFixed(2)} st`;
  const st = r => r.status === 'found' ? `${stk(r.err_st)} (${r.err_px} px)` : r.status + (r.shown_as ? ` (${FACE_NAMES[r.shown_as]})` : '');
  const ok = (v, t) => v != null && v <= t ? 'ct-ok' : 'ct-bad';
  d.className = 'wide';
  d.innerHTML = `<form method="dialog" class="bench"><h3>The preview against your labels</h3>
    <p class="sm">${s.truth_faces} faces labeled by hand on ${s.truth_frames} frames. The preview shows <b>${s.found}</b> of them (<b>${pct(s.found_share)}</b>; target 95%).
      Errors are in <b>stickers</b> on your labeled face (a face is 3 stickers wide), on the ${s.truth_faces - s.steep_faces} faces not seen at a steep angle:
      median <b class="${ok(s.median_st, 0.15)}">${stk(s.median_st)}</b> (target 0.15), 90% <b class="${ok(s.p90_st, 0.3)}">${stk(s.p90_st)}</b> (target 0.3).
      Readable (within half a sticker, so colors are read from the right sticker): <b>${pct(s.readable)}</b>; within 0.3 sticker: ${pct(s.within_0_3_st)}.</p>
    <p class="sm">Not shown: ${['wrong_face', 'cube_not_followed', 'during_a_move', 'face_not_shown'].filter(k => s[k]).map(k => `${k.replace(/_/g, ' ')} ${s[k]}`).join(', ') || 'none'}. The tracker on the frames it followed: median ${stk(s.tracker_median_st)} (${s.tracker_faces} faces). Followed on ${rep.tracking.frames_followed} frames in ${rep.tracking.stretches.length} stretch${rep.tracking.stretches.length === 1 ? '' : 'es'}, ${rep.tracking.keyframes} keyframes.${s.wobble_st != null ? ` Wobble (how much an outline's corners jitter from one frame to the next): median ${stk(s.wobble_st)}, 90% ${stk(s.wobble_p90_st)}.` : ''}</p>
    <table class="bench-t"><thead><tr><th>Frame</th><th>Face</th><th>Preview</th><th>Tracker</th><th></th></tr></thead><tbody>
      ${rep.rows.map((r, i) => `<tr${r.steep ? ' class="mut" title="Seen at a steep angle: counts for found, not for accuracy"' : ''}><td>${r.f}</td><td>${FACE_NAMES[r.face]}${r.steep ? ' (steep)' : ''}</td><td>${esc(st(r))}</td><td>${stk(r.raw_err_st)}</td><td><button class="btn sm" data-ct="${i}">Show</button></td></tr>`).join('')}</tbody></table>
    <div class="dlg-actions"><button class="btn" id="ctDl" value="">Download report</button><button class="btn primary" value="ok">Close</button></div></form>`;
  $('#ctDl').onclick = e => {
    e.preventDefault(); const { _pred, ...out } = rep;
    download(new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' }), `cube-tracking-test-${rep.created.slice(0, 19).replace(/[-:]/g, '').replace('T', '_')}.json`);
  };
  d.querySelectorAll('[data-ct]').forEach(btn => btn.onclick = e => {
    e.preventDefault(); const i = +btn.dataset.ct, r = rep.rows[i]; d.close();
    const t = A.labels.tracks.find(x => x.face === r.face); if (t) A.sel = t.id;
    A.ghost = rep._pred[i] ? { f: r.f, corners: rep._pred[i], label: `tracker: ${r.err_st != null ? r.err_st.toFixed(2) + ' sticker' : r.err_px + ' px'} off` } : null;
    if (!rep._pred[i]) toast(`Frame ${r.f}, ${FACE_NAMES[r.face]} face: ${st(r)}.`);
    seek(r.f); renderSide();
  });
  d.onclose = () => { d.className = ''; };
  if (!d.open) d.showModal();
}

/* ================= automatic face detection ================= */
// S finds faces on the displayed frame and shows them as proposals; clicking one accepts it (Enter: all).
// With "accept automatically" on, confident proposals become keyframes at once, flagged auto (not reviewed by a person).
let autoAccept = prefs.get('autoAccept', false);
const dgrab = document.createElement('canvas'), dctx = dgrab.getContext('2d', { willReadFrequently: true });
const centroid = q => [q.reduce((s, p) => s + p[0], 0) / q.length, q.reduce((s, p) => s + p[1], 0) / q.length];
const props = () => A.props?.f === A.cur ? A.props.list : null;
// Detection: the sticker-blob detector (js/detect.js); when the cube state on this frame is fully known (and no move
// is turning), also the cube fit (js/cubefit.js), which finds the cube's pose and reads its faces, and is what works
// on stickerless cubes. The frame is scaled to 640 px on its longer side.
let detecting = false;
async function detect() {
  if (!A || detecting) return;
  video.pause(); if (A.mode === 'new') cancelNew();
  if (!video.videoWidth || video.readyState < 2) return toast('The video frame is not ready yet. Try again in a moment.');
  const vw = video.videoWidth, vh = video.videoHeight, sc = Math.min(1, 640 / Math.max(vw, vh)), w = Math.round(vw * sc), h = Math.round(vh * sc);
  dgrab.width = w; dgrab.height = h; dctx.drawImage(video, 0, 0, w, h);
  const refs = calibrated() ? Object.fromEntries(COLOR_KEYS.map(k => [k, cmodel().colors[k].mean])) : null, rgba = dctx.getImageData(0, 0, w, h).data, a = A, f0 = A.cur;
  const st = stateAt(A.cur), useCube = !/\?/.test(st) && !moveAt(A.cur);
  let found;
  if (useCube) {
    detecting = true; toast('Fitting the cube…');
    await new Promise(r => setTimeout(r, 30)); // let the message show: the fit takes about a second
    const rf = recFocalFixed(A);
    try { found = detectAll(rgba, w, h, { state: st, refs, detect: detectFaces, ...(rf ? { focal: rf * sc } : {}) }); } finally { detecting = false; }
    if (A !== a || A.cur !== f0) return;
  } else found = detectFaces(rgba, w, h, refs ? { refs } : {});
  const vis = visibleTracks(), used = new Set(vis.map(x => x.t.face)), list = [];
  for (const d of found) {
    const corners = orderCorners(d.corners.map(([x, y]) => [clampC(x / w), clampC(y / h)])), c = centroid(corners);
    // skip faces that are already labeled on this frame
    if (vis.some(({ at }) => inPoly(c, at.corners) || inPoly(centroid(at.corners), corners)) || list.some(p => inPoly(c, p.corners))) continue;
    const g = suggest(corners, used); used.add(g.face);
    list.push({ corners, face: g.face, rot: g.rot, stickers: d.stickers, src: d.src || 'blobs', confident: !d.offState && d.stickers >= 7 && (d.src === 'cube' || d.fit > 0.75) && d.cells[4] === centerOf(g.face) });
  }
  A.props = { f: A.cur, list };
  const auto = autoAccept ? list.filter(p => p.confident) : [];
  if (auto.length) accept(auto, true);
  const rest = props()?.length || 0;
  if (!list.length) toast(vis.length ? 'No other faces found on this frame.' : 'No faces found on this frame. Try another frame, or label one with N.');
  else if (auto.length) toast(`Added ${auto.map(p => FACE_NAMES[p.face]).join(', ')} automatically (marked not reviewed; K marks a keyframe reviewed).${rest ? ` ${rest} more found: click to accept.` : ''}`, 'ok');
  else toast(`Found ${list.length} face${list.length > 1 ? 's' : ''}. Click one to accept it${list.length > 1 ? ', Enter accepts all' : ''}; Esc dismisses.`);
  requestRender();
}
function accept(list, auto = false) {
  if (!list?.length) return;
  snap(list.length === 1 ? `Accept detected ${FACE_NAMES[list[0].face]} face` : `Accept ${list.length} detected faces`);
  for (const p of list) addFace(p.corners, p.face, p.rot, 'detect', !auto);
  A.props.list = A.props.list.filter(p => !list.includes(p));
  if (!auto) toast(list.length === 1 ? `Added ${FACE_NAMES[list[0].face]} face. Check the colors; R rotates, 1–6 changes the face.` : `Added ${list.map(p => FACE_NAMES[p.face]).join(', ')}.`);
  setTab('faces'); changed();
}
function download(blob, name) { const url = URL.createObjectURL(blob), l = document.createElement('a'); l.href = url; l.download = name; document.body.append(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000); }
function dismissProps() { A.props = null; requestRender(); }
// The bar between the video and the transport: the corner view's instructions, or where the preview stands on this
// frame (faces it shows, its error against the faces labeled here) with steps to the frames worth labeling
// The bar under the video: one line, always there (so the video never changes size). Corner view: how to use it.
// Preview on: its faces here and their error against yours, steps to where it is lost or off. Else: this frame's labels,
// or why it was suggested (J), or what to do.
function renderInfoBar(pvOn) {
  const el = $('#ibMain'); let html;
  const sg = A.suggested?.f === A.cur && !truthAt(A.cur).length;
  const skip = sg ? '<button class="btn sm" data-ib="skipSg" title="Do not suggest this frame again (a layer is turning, or the cube is hidden or blurred)">Skip</button>' : '';
  const nav = (k, label, tip) => `<span class="ib-grp" title="${tip}"><button class="icon-btn" data-ib="${k}" data-dir="-1" aria-label="Previous: ${tip}"><svg><use href="#i-prev"/></svg></button>${label}<button class="icon-btn" data-ib="${k}" data-dir="1" aria-label="Next: ${tip}"><svg><use href="#i-next"/></svg></button></span>`;
  if (A.quad && !A.trk) { const t = selTrack(), at = t && trackAt(t, A.cur);
    html = `<span class="ib-txt"><b>Corner view</b>${at ? ` · ${FACE_NAMES[t.face]} face · ${at.key ? 'keyframe' : 'interpolated'}` : ''} · click or drag in a corner tile to place it · <kbd>I</kbd> ${quadInner ? 'hides' : 'shows'} grid crossings · <kbd>O</kbd> ${quadOthers ? 'hides' : 'shows'} other faces · <kbd>Q</kbd> returns</span>`; }
  else if (pvOn) {
    const pf = previewFaces(), vs = previewVsMine(), cls = v => v == null || v > 0.5 ? 'ib-bad' : v > 0.3 ? 'ib-warn' : 'ib-ok';
    html = `<span class="ib-txt" title="The cube tracker (W hides it): the faces it shows here (◆ a keyframe it would add) and how far each is from yours, in stickers"><span class="ib-pv">Tracker</span>${A.preview.tv !== TRACKER_VERSION ? ' <button class="btn sm" data-ib="rerun" title="This result was made by an older version of the tracker: track again with the current one">Old tracker: run again</button>' : ''} ${pf.length ? `${pf.map(q => q.face).join(' ')}${pf[0].key ? ' ◆' : ''}` : '<span class="ib-bad">cube not followed here</span>'}${vs.length ? ` · vs yours: ${vs.map(v => `<b class="${cls(v.st)}">${v.face} ${v.st == null ? 'not shown' : v.st.toFixed(2)}</b>`).join(' ')}` : ''}</span>
      ${usable().length ? `<button class="btn sm" data-ib="use" title="Copy the tracker's ${usable().map(q => q.face).join(', ')} face${usable().length > 1 ? 's' : ''} on this frame into your labels, to correct (U)">Copy here <kbd>U</kbd></button>` : ''}
      ${skip}${nav('lost', 'Cube lost', 'previous / next frame where the tracker does not follow the cube')}${nav('err', 'Big error', 'previous / next frame with a face you labeled that the tracker misses by more than 0.3 sticker, or does not show')}
      <label class="switch sm" title="Show your own labels with the tracker"><input type="checkbox" data-ib="mine" ${A.preview.mine ? 'checked' : ''}><span></span>Mine</label>`;
  } else {
    const here = visibleTracks().filter(x => x.at), keys = here.filter(x => x.at.key);
    const txt = A.trk ? 'Tracking… Esc stops' : sg ? `<b>Suggested:</b> ${esc(A.suggested.why)}. Label every face you can see at least half of (N), or Skip`
      : here.length ? `Frame ${A.cur} · ${here.map(x => `<b>${x.t.face}</b>${x.at.key ? ' ◆' : ''}`).join(' ')}${keys.length < here.length ? ' <span class="mut">(◆ keyframe, others interpolated)</span>' : ''}`
      : `<span class="mut">No faces here. <kbd>N</kbd> labels one, <kbd>S</kbd> detects, <kbd>J</kbd> goes to the frame worth labeling next${A.preview ? ', <kbd>W</kbd> shows the tracker' : ''}.</span>`;
    html = `<span class="ib-txt">${txt}</span>${skip}`;
  }
  if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
}
$('#infoBar').addEventListener('click', e => {
  const b = e.target.closest('button[data-ib]'); if (!b || !A) return;
  if (b.dataset.ib === 'skipSg') return skipSuggested();
  if (!A.preview) return;
  if (b.dataset.ib === 'rerun') return runPreview();
  if (b.dataset.ib === 'use') return usePreviewHere();
  const dir = +b.dataset.dir || 1, f = previewNext(b.dataset.ib, dir);
  if (f == null) return toast(b.dataset.ib === 'lost' ? 'The tracker follows the cube on every frame that way.' : 'No labeled face that way with an error over 0.3 sticker (or not shown).');
  video.pause(); seek(f);
});
$('#infoBar').addEventListener('change', e => { if (e.target.dataset.ib === 'mine') previewMine(); });
$('#modePill').addEventListener('click', e => {
  const b = e.target.closest('[data-pact]'); if (!b || !A) return; const k = b.dataset.pact;
  if (/^size\d$/.test(k)) setPartSize(+k.slice(4) === partSize ? partSize + 1 : +k.slice(4)); else if (k === 'gridDone') toggleGridEdit(false); else if (k === 'stop') stopTrack(); else if (k === 'cubeDone') toggleCube(); else if (k === 'cancelNew') cancelNew(); else if (k === 'all') accept(props()); else dismissProps(); });
function toggleAuto(on = !autoAccept) {
  autoAccept = on; prefs.set('autoAccept', on);
  toast(on ? 'Confident detections will be added without a click (marked not reviewed).' : 'Detected faces wait for your click.'); renderSide();
}
function rotate(d) {
  const t = selTrack(); if (!t) return; snap('Rotate stickers');
  const seg = selectedKeys(t) || segmentKeys(t, A.cur);
  if (seg.length === t.keyframes.length) t.rot = (t.rot + d + 4) % 4;
  else seg.forEach(k => Object.assign(k, reexpress(k, t.rot + d, t.rot))); // each appearance can be turned differently in the image
  seg.forEach(touch);
  changed();
}
// 1-6 / face buttons: move the selected keyframes, or else the current appearance (keyframes between gaps), to another face.
function setFace(face) {
  const t = selTrack(); if (!t) return;
  const keys = selectedKeys(t) || segmentKeys(t, A.cur);
  moveKeys(t, keys, face);
}
const selectedKeys = t => A.ksel && A.ksel.id === t.id && A.ksel.fs.length ? t.keyframes.filter(k => A.ksel.fs.includes(k.f)) : null;
// Sticker rotation that best matches the image for `face`, if the moved keys label the current frame; otherwise keep `fallback`.
function bestRot(keys, face, fallback) {
  const at = trackAt({ keyframes: keys }, A.cur);
  if (!at || video.readyState < 2) return fallback;
  const labs = sampleCells(at.corners), st = stateAt(A.cur), cc = cellCost(labs);
  const cost = rot => faceStickers(st, face, rot).reduce((s, c, k) => s + cc(k, c), 0);
  let best = fallback, bc = cost(fallback);
  for (let r = 0; r < 4; r++) { const c = cost(r); if (c < bc - 1e-6) { best = r; bc = c; } }
  return best;
}
function moveKeys(src, keys, face) {
  if (!keys?.length) return;
  if (src.face === face) { A.ksel = null; drawTimeline(); return toast(`Already on the ${FACE_NAMES[face]} face.`); }
  const set = new Set(keys), n = keys.length, all = n === src.keyframes.length;
  snap(`Move ${all ? 'all' : n} keyframe${n === 1 ? '' : 's'} to ${FACE_NAMES[face]}`);
  const moved = src.keyframes.filter(k => set.has(k)).map(k => ({ ...k, corners: k.corners.map(c => c.slice()), occluded: [...k.occluded] }));
  moved.forEach(touch);
  // what stays on the old face is not interpolated across the frames that were moved away
  const rest = []; let removed = false;
  for (const k of src.keyframes) { if (set.has(k)) { removed = true; continue; } if (removed && rest.length) k.gap = true; removed = false; rest.push(k); }
  if (rest[0]) delete rest[0].gap;
  src.keyframes = rest;
  const tmp = { id: uid(), face, rot: bestRot(moved, face, src.rot), keyframes: moved };
  let dst = A.labels.tracks.find(x => x.face === face && x !== src);
  if (dst) mergeInto(dst, tmp); else { A.labels.tracks.push(tmp); dst = tmp; }
  if (!rest.length) A.labels.tracks = A.labels.tracks.filter(x => x !== src);
  sortTracks(A.labels.tracks); A.sel = dst.id; A.ksel = null;
  changed();
  toast(`Moved ${all ? 'the whole track' : `${n} keyframe${n === 1 ? '' : 's'} (frames ${moved[0].f}–${moved.at(-1).f})`} to the ${FACE_NAMES[face]} face. Check the colors; R rotates.`);
}
function addKey() {
  const t = selTrack(); if (!t) return toast('Select a face first.');
  const at = trackAt(t, A.cur);
  if (at?.key) {
    const k = t.keyframes.find(x => x.f === A.cur);
    if (!unreviewed(k)) return toast('There is already a keyframe here.');
    snap('Mark keyframe reviewed'); touch(k); changed(); return toast('Marked reviewed.');
  }
  snap('Add keyframe'); const src = at || nearestKey(t, A.cur);
  setKey(t, A.cur, src.corners.map(q => q.slice()), (at ? at.occ : src.occluded).slice(), at ? 'interp' : 'human'); changed();
}
function delKey() {
  const t = selTrack(); if (!t) return;
  const i = t.keyframes.findIndex(k => k.f === A.cur);
  if (i < 0) return toast('No keyframe on this frame. Use [ and ] to jump to one.');
  snap('Delete keyframe'); t.keyframes.splice(i, 1);
  if (t.keyframes[0]?.gap) delete t.keyframes[0].gap;
  if (!t.keyframes.length) { A.labels.tracks = A.labels.tracks.filter(x => x !== t); A.sel = null; }
  changed();
}
// G: hides (or shows again) the stretch between two keyframes of the selected face: the one the playhead is in,
// or, on a keyframe, the one just before it. A hidden stretch is a gap on its later keyframe.
function toggleGap() {
  const t = selTrack(); if (!t) return toast('Select a face first.');
  const ks = t.keyframes; let i = ks.findIndex(k => k.f === A.cur);
  if (i === 0) return toast('This is the first keyframe of the face: there is nothing before it to hide.');
  if (i < 0) {
    i = ks.findIndex(k => k.f > A.cur);
    if (i <= 0) return toast(`This frame is ${i === 0 ? 'before the first' : 'after the last'} keyframe of the ${FACE_NAMES[t.face]} face, so it is already unlabeled.`);
  }
  const k = ks[i], a = ks[i - 1], hide = !k.gap;
  snap(hide ? 'Hide stretch' : 'Show stretch'); if (hide) k.gap = true; else delete k.gap; changed();
  const range = k.f - a.f > 1 ? `frames ${a.f + 1}–${k.f - 1}` : 'nothing in between';
  toast(hide ? `Hidden: ${FACE_NAMES[t.face]} face between keyframes ${a.f} and ${k.f} (${range}). G again shows it.` : `Shown again: ${FACE_NAMES[t.face]} face, frames ${a.f}–${k.f} are interpolated.`);
}
async function delTrack() {
  const t = selTrack(); if (!t) return;
  if (t.keyframes.length > 1 && !await confirmDialog({ title: 'Delete face track?', body: `This removes all ${t.keyframes.length} keyframes of the ${FACE_NAMES[t.face]} face track.`, ok: 'Delete', danger: true })) return;
  snap(`Delete ${FACE_NAMES[t.face]} face track`); A.labels.tracks = A.labels.tracks.filter(x => x !== t); A.sel = null; changed();
}
// A paint that would make the cube impossible (a color 10 times, a piece that does not exist or appears twice) is
// refused with the reason; Shift overrides (when the sticker painted before was the wrong one). Returns the reason or null.
function paintProblem(before, after) {
  const was = new Set(validate(before).errors), now = validate(after).errors.filter(e => !was.has(e));
  return now.length ? now[0] : null;
}
const refusePaint = why => toast(`Not painted: ${why} The cube state would be impossible; Shift+click paints anyway (if a sticker painted earlier is the wrong one).`, 'error');
// a sticker of the selected face painted from the Faces tab (its palette): written into the cube state of the section
// this frame is in, taken back through the moves done since the section began, so it is this sticker as seen here
function paintFaceSticker(k, color, force = false) {
  const t = selTrack(), at = t && trackAt(t, A.cur); if (!at) return toast('The selected face is not labeled on this frame.');
  if (k === 4) return toast('The centre names the face: to change which face this is, use the face buttons above (1–6).');
  if (moveAt(A.cur)) return toast('A layer is turning on this frame: paint on a frame before or after the move.');
  const ub = unnamedBefore(); if (ub) return toast(unnamedMsg(ub));
  const st = stateAt(A.cur), cur = faceStickers(st, t.face, t.rot)[k]; if (cur === color) return;
  const local = Array(9).fill(null); local[k] = color;
  const sc = sectionAt(), now = setFaceFromLocal(st, t.face, t.rot, local), done = movesDone(A.cur).filter(m => sc.i < 0 || m.f1 > sc.f0).map(m => m.move).join(' ');
  const next = done ? applyAlg(now, invertAlg(done)) : now, why = !force && paintProblem(sc.x.state, next); if (why) return refusePaint(why);
  snap('Paint sticker'); sc.x.state = next; sc.x.source = 'manual'; changed();
}
function toggleOcc(k, force = false) {
  if (A.fpaint) return paintFaceSticker(k, A.fpaint, force);
  const t = selTrack(), at = t && trackAt(t, A.cur); if (!at) return toast('The selected face is not labeled on this frame.');
  snap(at.occ.includes(k) ? 'Uncover sticker' : 'Mark sticker covered'); const occ = new Set(at.occ); occ.has(k) ? occ.delete(k) : occ.add(k);
  setKey(t, A.cur, at.corners.map(q => q.slice()), [...occ]); changed();
}
// C / "Read colors": works on the current appearance (the keyframes between gaps around this frame).
// The cube state holds one set of colors per face, shared by every appearance. When the face already has known
// colors, the appearance is turned to the rotation that matches them (a face often comes back into view turned),
// and only stickers that are still unknown are filled in. Known colors are never changed here (paint them instead).
async function fillFromImage() {
  const t = selTrack(), at = t && trackAt(t, A.cur); if (!at) return toast('The selected face is not labeled on this frame.');
  const turning = moveAt(A.cur); if (turning) return toast(`A layer is turning on this frame (${turning.move}). Read colors on a frame between moves.`);
  const labs = sampleCells(at.corners), occ = new Set(at.occ), st = stateAt(A.cur);
  const ev = calibrated() ? faceEvidence(cmodel(), labs.rgb.map((c, k) => c && !occ.has(k) ? toLin(c) : null)) : null;
  const guess = labs.map((l, k) => k === 4 || occ.has(k) || !l ? null : !ev ? nearestColor(l) : (p => p.other < 0.5 && p[bestColor(p)] >= 0.6 ? bestColor(p) : null)(ev.stickers[k].p));
  const seg = segmentKeys(t, A.cur), whole = seg.length === t.keyframes.length;
  // which rotation of this appearance agrees best with the face's known colors?
  const score = r => faceStickers(st, t.face, r).reduce((s, c, k) => s + (!guess[k] || c === '?' ? 0 : c === guess[k] ? 1 : -1), 0);
  let rot = t.rot; for (let r = 0; r < 4; r++) if (score(r) > score(rot)) rot = r;
  const cur = faceStickers(st, t.face, rot);
  const unknown = guess.map((g, k) => g && cur[k] === '?' ? g : null), conflicts = guess.filter((g, k) => g && cur[k] !== '?' && cur[k] !== g).length;
  const write = unknown; // known colors are shared by every appearance: never changed from here
  const n = write.filter(Boolean).length;
  const note = conflicts ? ` ${conflicts} sticker${conflicts > 1 ? 's look' : ' looks'} different from the known colors (glare, shadow or a finger?); kept the known colors. To change one, paint it in the Cube state tab.` : '';
  if (rot === t.rot && !n) return toast(conflicts ? note.trim() : 'The colors seen here match the cube state: nothing to change.');
  snap(rot !== t.rot ? 'Turn appearance to match colors' : 'Read colors from image');
  const d = (rot - t.rot + 4) % 4;
  if (d) { if (whole) t.rot = rot; else seg.forEach(k => Object.assign(k, reexpress(k, rot, t.rot))); seg.forEach(touch); }
  if (n && unnamedBefore()) toast(unnamedMsg(unnamedBefore()));
  else if (n) { // the colors seen on this frame, taken back through the moves before it to the start state
    const sc = sectionAt(), now = setFaceFromLocal(st, t.face, t.rot, write.map((g, k) => g)), done = movesDone(A.cur).filter(m => m.f1 > sc.f0 || sc.i < 0).map(m => m.move).join(' ');
    sc.x.state = done ? applyAlg(now, invertAlg(done)) : now; sc.x.source = 'manual';
  }
  changed();
  const range = whole ? '' : ` (frames ${seg[0].f}–${seg.at(-1).f})`;
  toast([d ? `Turned this appearance${range} ${d === 2 ? 'a half turn' : 'a quarter turn'} to match the known colors.` : '', n ? `Filled ${n} unknown sticker${n > 1 ? 's' : ''} from the image.` : '', note.trim()].filter(Boolean).join(' '), 'ok');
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
  if (!A || A.trk) return;
  i = clamp(Math.round(i), 0, A.frames.length - 1); if (A.props && A.props.f !== i) A.props = null; A.cur = i;
  video.currentTime = Math.round(A.frames[i] / 1000) / 1000 + 0.0005;
  updateTransport(); requestRender(); drawTimeline(); renderSideSoon();
}
function onVideoFrame(now, md) {
  if (!A || !video.src) return;
  // while paused, the frame chosen by seek() is authoritative: a late callback for an earlier frame must not move the playhead
  frameSeq++;
  const i = nearestFrame(md.mediaTime);
  if (!video.paused) activity(); // watching the video play is review work
  if (!video.paused && i !== A.cur) { A.cur = i; updateTransport(); drawTimeline(); }
  requestRender(); // redraw the magnifier, which shows pixels of the displayed frame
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
  $('#tTodo').onclick = () => A && nextToLabel();
  $('#tFrame').onchange = () => seek(+$('#tFrame').value);
  $('#tFrame').onkeydown = e => { if (e.key === 'Enter' || e.key === 'Escape') { if (e.key === 'Enter') seek(+$('#tFrame').value); e.target.blur(); } };
  $('#tRate').onchange = () => { video.playbackRate = +$('#tRate').value; };
  $('#tFit').onclick = fit; $('#tZoomFace').onclick = zoomToFace; $('#tLoupe').onclick = toggleLoupe; $('#tQuad').onclick = toggleQuad;
  $('#tNew').onclick = startNew; $('#tDetect').onclick = detect; $('#tTrack').onclick = e => A?.trk ? stopTrack() : runTrack(e.shiftKey ? -1 : 1);
}

/* ================= timeline ================= */
let tlGeo = null, tlDrag = null, tlHover = null; // tlHover: the face whose row label the pointer is on (its bin shows)
function drawTimeline() {
  if (!A?.frames) return; // (a resize can come while a recording is still opening)
  const dpr = devicePixelRatio || 1, W = tl.clientWidth, H = tl.clientHeight;
  if (tl.width !== Math.round(W * dpr) || tl.height !== Math.round(H * dpr)) { tl.width = Math.round(W * dpr); tl.height = Math.round(H * dpr); }
  const c = tctx; c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
  const LBL = 128, N = A.frames.length, x0 = LBL, x1 = W - 14, tv = A.tlv;
  tv.z = clamp(tv.z, 1, Math.max(1, (N - 1) * 30 / Math.max(1, x1 - x0)));
  const span = Math.max(1, (N - 1) / tv.z);
  // keep the playhead in view
  if (A.cur < tv.v0) tv.v0 = A.cur - span * 0.05; else if (A.cur > tv.v0 + span) tv.v0 = A.cur - span * 0.95;
  tv.v0 = clamp(tv.v0, 0, Math.max(0, N - 1 - span));
  const X = f => x0 + (x1 - x0) * (f - tv.v0) / span, ppf = (x1 - x0) / span;
  const st = A.labels.cube.state, rowH = clamp((H - 34) / 8, 10, 22), tracks = A.labels.tracks;
  const lanes = [...FACES].map(face => ({ face, t: tracks.find(x => x.face === face) }));
  c.fillStyle = '#12151b'; c.fillRect(0, 0, W, 22);
  c.fillStyle = '#98a1b0'; c.font = '600 11px system-ui'; c.textBaseline = 'middle'; c.textAlign = 'left';
  c.fillText(tv.z > 1.01 ? `FACE TRACKS · ${tv.z < 10 ? tv.z.toFixed(1) : Math.round(tv.z)}×` : 'FACE TRACKS', 12, 10);
  const rows = [];
  lanes.forEach(({ face, t }, i) => {
    const y = 28 + i * rowH, sel = !!t && t.id === A.sel, col = COLORS[st[FACES.indexOf(face) * 9 + 4]].hex;
    if (sel) { c.fillStyle = 'rgba(91,140,255,.12)'; c.fillRect(0, y - 1, W, rowH); }
    c.globalAlpha = t ? 1 : 0.4;
    c.fillStyle = col; c.fillRect(12, y + rowH / 2 - 5, 10, 10);
    if (rowH >= 14) { c.fillStyle = sel ? '#e8eaef' : '#98a1b0'; c.font = `${sel ? 600 : 500} 11.5px system-ui`; c.fillText(`${face} · ${COLORS[st[FACES.indexOf(face) * 9 + 4]].name}`, 28, y + rowH / 2); }
    c.globalAlpha = 1;
    if (t && tlHover === face) drawBin(c, LBL - 21, y + rowH / 2); // delete this track
    else if (t && rowH >= 14) { c.fillStyle = '#6b7383'; c.font = '500 10.5px system-ui'; c.textAlign = 'right'; c.fillText(String(t.keyframes.length), LBL - 10, y + rowH / 2); c.textAlign = 'left'; }
    rows.push({ id: t?.id, t, face, y0: y - 1, y1: y + rowH - 1, y, col });
  });
  { // moves lane
    const y = 28 + 6 * rowH, n = A.labels.moves.length;
    c.strokeStyle = '#2a303b'; c.beginPath(); c.moveTo(0, y - 1.5); c.lineTo(W, y - 1.5); c.stroke();
    if (rowH >= 14) { c.fillStyle = '#98a1b0'; c.font = '500 11.5px system-ui'; c.fillText(n ? `Moves · ${n}` : 'Moves', 28, y + rowH / 2); }
    c.fillStyle = '#98a1b0'; c.font = '700 10px system-ui'; c.textAlign = 'center'; c.fillText('⟳', 17, y + rowH / 2); c.textAlign = 'left';
    rows.push({ moves: true, y0: y - 1, y1: y + rowH - 1, y });
  }
  { // parts lane: a mark on every frame with parts of faces
    const y = 28 + 7 * rowH, n = pieces().filter(x => !x.face).length;
    if (rowH >= 14) { c.fillStyle = '#98a1b0'; c.font = '500 11.5px system-ui'; c.fillText(n ? `Parts · ${n}` : 'Parts', 28, y + rowH / 2); }
    c.strokeStyle = '#3fd0ff'; c.lineWidth = 1.4; c.strokeRect(13, y + rowH / 2 - 4, 8, 8); c.beginPath(); c.moveTo(13, y + rowH / 2); c.lineTo(21, y + rowH / 2); c.stroke();
    rows.push({ parts: true, y0: y - 1, y1: y + rowH - 1, y });
  }
  c.save(); c.beginPath(); c.rect(x0 - 7, 0, x1 - x0 + 14, H); c.clip();
  c.font = '11px ui-monospace, Menlo, monospace'; c.fillStyle = '#6b7383'; c.strokeStyle = '#2a303b'; c.lineWidth = 1;
  const f0 = Math.max(0, Math.floor(tv.v0)), f1 = Math.min(N - 1, Math.ceil(tv.v0 + span));
  if (A.preview?.show) { c.fillStyle = '#3ecf8e'; for (const [a0, a1] of A.preview.labels.stretches) if (a1 >= f0 && a0 <= f1) c.fillRect(X(a0), 23, Math.max(2, X(a1) - X(a0)), 3); }
  if (ppf >= 4) { // zoomed in: one tick per frame, labeled with frame numbers
    const fs = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find(s => s * ppf >= 44) || 1200;
    c.beginPath(); for (let f = f0; f <= f1; f++) { const x = X(f); c.moveTo(x, 17); c.lineTo(x, 22); } c.stroke();
    for (let f = Math.ceil(f0 / fs) * fs; f <= f1; f += fs) { const x = X(f); c.beginPath(); c.moveTo(x, 12); c.lineTo(x, H); c.stroke(); c.fillText(String(f), x + 3, 8); }
  } else {
    const t0 = A.frames[f0] / 1e6, t1 = A.frames[f1] / 1e6, step = [1, 2, 5, 10, 15, 30, 60].find(s => (x1 - x0) / ((t1 - t0) / s) > 56) || 120;
    for (let s = Math.ceil(t0 / step) * step; s <= t1; s += step) { const x = X(nearestFrame(s)); c.beginPath(); c.moveTo(x, 14); c.lineTo(x, H); c.stroke(); c.fillText(`${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`, x + 3, 9); }
  }
  rows.forEach(({ t, y, col }) => {
    if (!t) return;
    const ks = t.keyframes, bh = Math.min(8, rowH - 6);
    c.fillStyle = col; c.globalAlpha = 0.75;
    ks.forEach((k, j) => { const n = ks[j + 1]; if (n && !n.gap) c.fillRect(X(k.f), y + rowH / 2 - bh / 2, Math.max(1, X(n.f) - X(k.f)), bh); });
    c.globalAlpha = 1;
    c.fillStyle = '#ff4757'; // keyframes whose corners are listed a quarter or half turn apart
    for (const f of twists(ks)) { const j = ks.findIndex(k => k.f === f); c.fillRect(X(ks[j - 1].f), y + rowH / 2 - bh / 2 - 1, Math.max(2, X(f) - X(ks[j - 1].f)), bh + 2); }
    const ksel = A.ksel?.id === t.id ? A.ksel : null;
    if (ksel) { c.fillStyle = 'rgba(91,140,255,.22)'; c.fillRect(X(ksel.a), y, Math.max(2, X(ksel.b) - X(ksel.a)), rowH - 2); }
    ks.forEach(k => { const x = X(k.f), m = y + rowH / 2, s = Math.min(5, rowH / 2 - 1); if (x < x0 - 8 || x > x1 + 8) return; c.beginPath(); c.moveTo(x, m - s); c.lineTo(x + s, m); c.lineTo(x, m + s); c.lineTo(x - s, m); c.closePath(); c.fillStyle = ksel?.fs.includes(k.f) ? '#5b8cff' : unreviewed(k) ? '#ffb020' : '#fff'; c.fill(); c.strokeStyle = '#000'; c.lineWidth = 1; c.stroke(); });
  });
  { // sections: a mark where each starts; hatched where only the centers are known (turns not marked)
    const r = rows.find(x => x.moves), secs = sections();
    secs.forEach((sx, i) => {
      const xa = Math.max(x0, X(sx.f)), xb = X((secs[i + 1]?.f ?? N) - 1), y = r.y + 2, h = rowH - 5;
      if (centersOnlyState(sx.state) && xb > xa) { c.save(); c.beginPath(); c.rect(xa, y, xb - xa, h); c.clip(); c.fillStyle = 'rgba(152,161,176,.12)'; c.fillRect(xa, y, xb - xa, h);
        c.strokeStyle = 'rgba(152,161,176,.35)'; c.lineWidth = 1; c.beginPath(); for (let x = xa - h; x < xb; x += 7) { c.moveTo(x, y + h); c.lineTo(x + h, y); } c.stroke();
        if (xb - xa > 90 && rowH >= 14) { c.fillStyle = '#c4cad4'; c.font = '500 10.5px system-ui'; c.fillText('turns not marked', xa + 6, y + h / 2); } c.restore(); }
      if (X(sx.f) >= x0 - 2 && X(sx.f) <= x1 + 2) { c.fillStyle = '#c4cad4'; c.fillRect(X(sx.f) - 1, r.y, 2, rowH - 1); c.beginPath(); c.moveTo(X(sx.f) - 4, r.y); c.lineTo(X(sx.f) + 4, r.y); c.lineTo(X(sx.f), r.y + 5); c.closePath(); c.fill(); }
    });
  }
  { // moves: a block from f0 to f1 each, labeled with the move
    const r = rows.find(x => x.moves), m0 = moveAt(A.cur);
    c.font = '600 10.5px ui-monospace, Menlo, monospace'; c.textBaseline = 'middle';
    for (const m of A.labels.moves) {
      const xa = X(m.f0), xb = Math.max(X(m.f1), xa + 3); if (xb < x0 - 8 || xa > x1 + 8) continue;
      const sel = m.id === A.msel, un = unreviewedMove(m);
      c.fillStyle = sel ? '#5b8cff' : un ? 'rgba(255,176,32,.28)' : m === m0 ? '#4a5263' : '#353c4a'; c.fillRect(xa, r.y + 1, xb - xa, rowH - 4);
      c.strokeStyle = sel ? '#cfdcff' : un ? '#ffb020' : '#6b7383'; c.lineWidth = 1; c.strokeRect(xa + 0.5, r.y + 1.5, xb - xa - 1, rowH - 5);
      const w = c.measureText(m.move).width;
      if (xb - xa >= w + 4) { c.fillStyle = sel ? '#fff' : '#e8eaef'; c.textAlign = 'center'; c.fillText(m.move, (xa + xb) / 2, r.y + rowH / 2 - 0.5); c.textAlign = 'left'; }
      else if (ppf * 2 > 1 || sel) { c.fillStyle = sel ? '#cfdcff' : '#98a1b0'; c.fillText(m.move, xb + 2, r.y + rowH / 2 - 0.5); }
    }
    c.textBaseline = 'middle';
  }
  { // parts: one mark per frame (a number where there are several), the selected part's filled
    // (parts with a face on that face's row, under its keyframes; the others on the Parts row)
    const sp = pieceSel();
    for (const r of rows.filter(x => x.parts || x.face)) {
      const byF = new Map(); for (const x of pieces()) if (r.parts ? !x.face : x.face === r.face) byF.set(x.f, [...(byF.get(x.f) || []), x]);
      const m = r.parts ? r.y + rowH / 2 - 1 : r.y + rowH - 4, s = r.parts ? Math.min(5, rowH / 2 - 1) : Math.min(3, rowH / 4);
      for (const [f, xs] of byF) {
        const x = X(f); if (x < x0 - 8 || x > x1 + 8) continue;
        c.beginPath(); c.rect(x - s, m - s, 2 * s, 2 * s); c.fillStyle = sp && xs.includes(sp) ? '#3fd0ff' : 'rgba(63,208,255,.25)'; c.fill(); c.strokeStyle = '#3fd0ff'; c.lineWidth = 1.2; c.stroke();
        if (xs.length > 1 && rowH >= 14 && r.parts) { c.fillStyle = '#cfefff'; c.font = '600 9.5px system-ui'; c.fillText(String(xs.length), x + s + 2, m); }
      }
    }
  }
  if (tlDrag?.kind === 'move' && tlDrag.target) { // where the dragged keyframes will land
    const r = tlDrag.target, same = r.face === tlDrag.t.face, m = r.y + rowH / 2, s = Math.min(5, rowH / 2 - 1);
    c.strokeStyle = same ? '#6b7383' : '#5b8cff'; c.lineWidth = 1.5; c.setLineDash([4, 3]); c.strokeRect(x0 - 6, r.y - 1, x1 - x0 + 12, rowH); c.setLineDash([]);
    c.globalAlpha = 0.85; c.fillStyle = '#5b8cff';
    const fs = tlDrag.keys.map(k => k.f); c.fillRect(X(fs[0]), m - 1, Math.max(1, X(fs.at(-1)) - X(fs[0])), 2);
    fs.forEach(f => { const x = X(f); c.beginPath(); c.moveTo(x, m - s); c.lineTo(x + s, m); c.lineTo(x, m + s); c.lineTo(x - s, m); c.closePath(); c.fill(); });
    c.globalAlpha = 1;
  }
  if (!tracks.length) { c.fillStyle = '#6b7383'; c.font = '12px system-ui'; c.fillText('No faces labeled yet. Press N or click "New face" to label the first one.', x0 + 4, 52); }
  const px = X(A.cur); c.strokeStyle = '#ff4757'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(px, 0); c.lineTo(px, H); c.stroke();
  c.fillStyle = '#ff4757'; c.beginPath(); c.moveTo(px - 5, 0); c.lineTo(px + 5, 0); c.lineTo(px, 7); c.closePath(); c.fill();
  c.restore();
  tlGeo = { LBL, x0, x1, rows, span, rowH, X, inv: x => tv.v0 + (x - x0) / (x1 - x0) * span };
}
// a bin (12 px), centered at x, y
function drawBin(c, x, y) {
  c.save(); c.strokeStyle = '#ff6b7a'; c.lineWidth = 1.4; c.lineCap = 'round'; c.lineJoin = 'round';
  c.beginPath(); c.moveTo(x - 6, y - 4); c.lineTo(x + 6, y - 4); c.moveTo(x - 2, y - 4); c.lineTo(x - 1.5, y - 6); c.lineTo(x + 1.5, y - 6); c.lineTo(x + 2, y - 4);
  c.moveTo(x - 4.5, y - 4); c.lineTo(x - 3.5, y + 6); c.lineTo(x + 3.5, y + 6); c.lineTo(x + 4.5, y - 4); c.moveTo(x - 1, y - 1); c.lineTo(x - 1, y + 3.5); c.moveTo(x + 1.5, y - 1); c.lineTo(x + 1.5, y + 3.5); c.stroke();
  c.restore();
}
function bindTimeline() {
  const at = e => { const r = tl.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const rowAt = y => tlGeo.rows.find(r => y >= r.y0 && y < r.y1);
  const hit = (x, y) => { // lane, keyframe diamond or segment bar under the pointer
    const row = rowAt(y);
    if (row?.moves && x >= tlGeo.x0 - 6) { // a move block, or one of its ends
      const X = tlGeo.X, ms = A.labels.moves;
      for (const m of ms) { const xa = X(m.f0), xb = Math.max(X(m.f1), xa + 3); if (Math.abs(x - xb) <= 4 && xb - xa > 6) return { row, mv: m, edge: 'f1' }; if (Math.abs(x - xa) <= 4 && xb - xa > 6) return { row, mv: m, edge: 'f0' }; }
      const m = ms.find(m => x >= X(m.f0) - 2 && x <= Math.max(X(m.f1), X(m.f0) + 3) + 2);
      return m ? { row, mv: m, edge: null } : { row };
    }
    if (row?.parts) return { row };
    if (row?.face && x >= tlGeo.x0 - 6 && y > row.y + tlGeo.rowH / 2 + 1) { // a part's mark on a face's row
      const X = tlGeo.X, fs = [...new Set(pieces().filter(p => p.face === row.face).map(p => p.f))], f = fs.filter(f => Math.abs(X(f) - x) <= 5).sort((a, b) => Math.abs(X(a) - x) - Math.abs(X(b) - x))[0];
      if (f != null) return { row, partF: f };
    }
    if (!row?.t || x < tlGeo.x0 - 6) return { row };
    const ks = row.t.keyframes, X = tlGeo.X, key = ks.find(k => Math.abs(X(k.f) - x) <= 6);
    if (key) return { row, key };
    for (let i = 0; i + 1 < ks.length; i++) if (!ks[i + 1].gap && x > X(ks[i].f) && x < X(ks[i + 1].f)) return { row, seg: segmentKeys(row.t, ks[i].f) };
    return { row };
  };
  const setRange = () => { const d = tlDrag, a = Math.min(d.f0, d.f1), b = Math.max(d.f0, d.f1); A.ksel = { id: d.t.id, a, b, fs: d.t.keyframes.filter(k => k.f >= a - 0.5 && k.f <= b + 0.5).map(k => k.f) }; };
  tl.addEventListener('pointerdown', e => {
    if (!A || !tlGeo) return;
    const [x, y] = at(e), h = hit(x, y);
    if (h.row?.t && tlHover === h.row.face && x >= tlGeo.LBL - 32 && x < tlGeo.LBL - 8) { A.sel = h.row.id; renderSide(); return delTrack(); } // its bin
    if (h.row?.id && A.sel !== h.row.id) { A.sel = h.row.id; renderSide(); requestRender(); }
    if (x < tlGeo.LBL - 4) return drawTimeline();
    video.pause(); tl.setPointerCapture(e.pointerId);
    if (h.row?.parts || h.partF != null) { // a part's mark: go to its frame and select it (again: the next part there)
      const X = tlGeo.X, mine = p => h.row.parts ? !p.face : p.face === h.row.face, fs = [...new Set(pieces().filter(mine).map(x => x.f))];
      const f = h.partF ?? fs.filter(f => Math.abs(X(f) - x) <= 6).sort((a, b) => Math.abs(X(a) - x) - Math.abs(X(b) - x))[0];
      if (f == null) { tlDrag = { kind: 'scrub', x, y }; return seek(tlGeo.inv(x)); }
      const xs = pieces().filter(p => p.f === f && mine(p)), i = xs.findIndex(p => p.id === A.psel);
      seek(f); A.psel = xs[(i + 1) % xs.length].id; A.sel = null; A.ksel = null; renderSide(); requestRender(); drawTimeline(); return;
    }
    if (h.row?.moves) {
      if (!h.mv) { if (A.msel) { A.msel = null; renderSide(); } tlDrag = { kind: 'scrub', x, y }; return seek(tlGeo.inv(x)); }
      A.msel = h.mv.id; A.ksel = null; renderSide();
      tlDrag = { kind: 'mvpick', mv: h.mv, edge: h.edge, x, f: tlGeo.inv(x), o: { f0: h.mv.f0, f1: h.mv.f1 } };
      return seek(h.edge === 'f1' ? h.mv.f1 : h.mv.f0);
    }
    if (e.shiftKey && h.row?.t) { tlDrag = { kind: 'range', t: h.row.t, f0: tlGeo.inv(x), f1: tlGeo.inv(x) }; setRange(); return drawTimeline(); }
    const sel = h.row?.t && selectedKeys(h.row.t);
    let keys = null;
    if (h.key) keys = sel?.includes(h.key) ? sel : [h.key];
    else if (h.seg) keys = sel && h.seg.some(k => sel.includes(k)) ? sel : h.seg;
    if (!keys || keys !== sel) A.ksel = null;
    tlDrag = { kind: keys ? 'pick' : 'scrub', t: h.row?.t, keys, x, y };
    seek(h.key ? h.key.f : tlGeo.inv(x));
  });
  tl.addEventListener('pointermove', e => {
    if (!A || !tlGeo) return;
    const [x, y] = at(e);
    if (!tlDrag) {
      const h = hit(x, y), hv = x < tlGeo.LBL - 4 && h.row?.t ? h.row.face : null;
      if (hv !== tlHover) { tlHover = hv; drawTimeline(); }
      tl.title = hv ? (x >= tlGeo.LBL - 32 && x < tlGeo.LBL - 8 ? `Delete the ${FACE_NAMES[hv]} face track (Shift+Delete)` : `${FACE_NAMES[hv]} face: ${h.row.t.keyframes.length} keyframes; click to select it`) : '';
      tl.style.cursor = h.edge ? 'ew-resize' : h.key || h.seg || h.mv || hv ? (hv ? 'pointer' : 'grab') : ''; return;
    }
    if (tlDrag.kind === 'mvpick' && Math.abs(x - tlDrag.x) > 3) { snap(tlDrag.edge ? `Change the timing of ${tlDrag.mv.move}` : `Move ${tlDrag.mv.move}`); tlDrag.kind = 'mvdrag'; }
    if (tlDrag.kind === 'mvdrag') { // keep moves in order, not overlapping, at least one frame long
      const d = tlDrag, m = d.mv, ms = A.labels.moves, i = ms.indexOf(m), lo = i > 0 ? ms[i - 1].f1 : 0, hi = i + 1 < ms.length ? ms[i + 1].f0 : A.frames.length - 1;
      const df = Math.round(tlGeo.inv(x) - d.f);
      if (d.edge === 'f0') m.f0 = clamp(d.o.f0 + df, lo, m.f1 - 1);
      else if (d.edge === 'f1') m.f1 = clamp(d.o.f1 + df, m.f0 + 1, hi);
      else { const len = d.o.f1 - d.o.f0; m.f0 = clamp(d.o.f0 + df, lo, hi - len); m.f1 = m.f0 + len; }
      tl.style.cursor = d.edge ? 'ew-resize' : 'grabbing';
      A.ver++; seek(d.edge === 'f1' ? m.f1 : m.f0); return;
    }
    if (tlDrag.kind === 'range') { tlDrag.f1 = tlGeo.inv(x); setRange(); return drawTimeline(); }
    if (tlDrag.kind === 'pick') {
      if (Math.abs(y - tlDrag.y) > tlGeo.rowH * 0.6) tlDrag.kind = 'move';
      else if (Math.abs(x - tlDrag.x) > 4) tlDrag.kind = 'scrub';
    }
    if (tlDrag.kind === 'scrub') seek(tlGeo.inv(x));
    if (tlDrag.kind === 'move') { tl.style.cursor = 'grabbing'; tlDrag.target = rowAt(clamp(y, tlGeo.rows[0].y0, tlGeo.rows.at(-1).y1 - 1)); drawTimeline(); }
  });
  const tlEnd = () => {
    const d = tlDrag; tlDrag = null; tl.style.cursor = ''; if (!d || !A) return;
    if (d.kind === 'mvdrag') { if (d.mv.f0 !== d.o.f0 || d.mv.f1 !== d.o.f1) { touchMove(d.mv); changed(); } else { A.undo.pop(); updateUndo(); } return; }
    if (d.kind === 'range') {
      if (!A.ksel?.fs.length) A.ksel = null;
      else toast(`${A.ksel.fs.length} keyframe${A.ksel.fs.length === 1 ? '' : 's'} selected. Drag ${A.ksel.fs.length === 1 ? 'it' : 'them'} to another face's row, or press 1–6. Esc clears.`);
    }
    if (d.kind === 'move' && FACES.includes(d.target?.face)) moveKeys(d.t, d.keys, d.target.face);
    drawTimeline();
  };
  tl.addEventListener('pointerup', tlEnd); tl.addEventListener('pointercancel', tlEnd);
  tl.addEventListener('pointerleave', () => { if (tlHover) { tlHover = null; drawTimeline(); } });
  tl.addEventListener('wheel', e => {
    if (!A || !tlGeo) return; e.preventDefault();
    if (e.ctrlKey || e.metaKey) { // zoom the timeline around the pointer
      const x = clamp(at(e)[0], tlGeo.x0, tlGeo.x1), f = tlGeo.inv(x), N = A.frames.length;
      A.tlv.z = clamp(A.tlv.z * Math.exp(-e.deltaY * (Math.abs(e.deltaY) < 50 ? 0.01 : 0.003)), 1, Math.max(1, (N - 1) * 30 / Math.max(1, tlGeo.x1 - tlGeo.x0)));
      A.tlv.v0 = f - (x - tlGeo.x0) / (tlGeo.x1 - tlGeo.x0) * ((N - 1) / A.tlv.z);
      return drawTimeline();
    }
    const n = wheelSteps(e); if (n) { video.pause(); seek(A.cur + n * (e.shiftKey ? 10 : 1)); }
  }, { passive: false });
  tl.addEventListener('dblclick', e => { if (A && at(e)[1] < 22) { A.tlv = { z: 1, v0: 0 }; drawTimeline(); } });
}

/* ================= keyboard ================= */
function bindKeys() {
  document.addEventListener('keydown', e => {
    if (!A || $('#v-annotate').hidden || typing(e) || $('#dlg').open) return;
    const k = e.key, mod = e.ctrlKey || e.metaKey;
    if (A.trk) { e.preventDefault(); if (k === 'Escape' || k === 't' || k === 'T' || k === 'b' || k === 'B' || k === 'w' || k === 'W' || k === ' ') stopTrack(); return; } // nothing else while tracking
    const act = {
      ' ': () => video.paused ? video.play() : video.pause(),
      ArrowLeft: () => seek(A.cur - (e.shiftKey ? 10 : 1)), ArrowRight: () => seek(A.cur + (e.shiftKey ? 10 : 1)),
      a: () => seek(A.cur - 1), A: () => seek(A.cur - 10), d: () => seek(A.cur + 1), D: () => seek(A.cur + 10),
      Home: () => seek(0), End: () => seek(A.frames.length - 1),
      '+': () => zoomKey(1.4), '=': () => zoomKey(1.4), '-': () => zoomKey(1 / 1.4), '_': () => zoomKey(1 / 1.4),
      z: zoomToFace, Z: zoomToFace, l: toggleLoupe, L: toggleLoupe, v: toggleCheck, V: toggleCheck, e: toggleEvidence, E: toggleEvidence,
      n: startNew, N: startNew, s: detect, S: detect, Enter: () => props()?.length && accept(props().slice()),
      q: toggleQuad, Q: toggleQuad, i: () => A.mode === 'new' ? toggleNewGrid() : toggleInner(), I: () => A.mode === 'new' ? toggleNewGrid() : toggleInner(), o: toggleOthers, O: toggleOthers,
      y: () => toggleGridEdit(), Y: () => toggleGridEdit(),
      Escape: () => A.gridEdit ? toggleGridEdit(false) : A.psel && A.mode !== 'new' ? (A.psel = null, renderSide(), requestRender()) : A.cube ? toggleCube() : A.ghost ? (A.ghost = null, requestRender()) : A.mode === 'new' ? cancelNew() : A.quad ? toggleQuad() : props()?.length ? dismissProps() : A.msel ? (A.msel = null, drawTimeline(), renderSide()) : A.ksel ? (A.ksel = null, drawTimeline()) : (A.sel = null, renderSide(), drawTimeline(), requestRender()),
      r: () => cycleCenter(1) || rotate(1), R: () => cycleCenter(-1) || rotate(-1), t: () => runTrack(1), T: () => runTrack(-1), h: gotoHint, H: gotoHint, k: addKey, K: addKey, g: () => A.mode === 'new' ? setPartSize(partSize + 1) : toggleGap(), G: () => A.mode === 'new' ? setPartSize(partSize - 1) : toggleGap(), j: nextToLabel, J: nextToLabel, u: usePreviewHere, U: usePreviewHere,
      Delete: () => e.shiftKey ? delTrack() : resetGridPoint() || delPiece() || delMove() || delKey(), Backspace: () => e.shiftKey ? delTrack() : resetGridPoint() || delPiece() || delMove() || delKey(),
      '[': () => jumpKey(-1), ']': () => jumpKey(1), x: addTurn, X: movePicker, ',': () => jumpMove(-1), '.': () => jumpMove(1), Tab: cycleTrack, f: fit, F: fit, p: togglePose, P: togglePose, m: toggleCube, M: toggleCube, b: () => runCube(1), B: () => runCube(-1), w: togglePreview, W: togglePreview, c: fillFromImage, '?': showHelp,
    };
    if (mod && (k === 'z' || k === 'Z')) { e.preventDefault(); return undo(e.shiftKey); }
    if (mod && k === 'y') { e.preventDefault(); return undo(true); }
    if (mod && k === 's') { e.preventDefault(); return saveNow.flush(); }
    if (mod || e.altKey) return;
    if (/^[1-6]$/.test(k)) { e.preventDefault(); return setPieceFace(FACES[+k - 1]) || setFace(FACES[+k - 1]); }
    if (k === '0' && pieceSel()) { e.preventDefault(); return setPieceFace(null); }
    if (act[k]) { e.preventDefault(); act[k](); }
  });
}
function showHelp() {
  const d = $('#dlg'); d.className = 'wide';
  const rows = [['S', 'Detect faces on this frame; click one to accept (Enter: all, Esc: dismiss)'], ['N', 'Label a new face: click its 4 corners, going around it; at the 4th the 3×3 grid follows the pointer (I hides / shows it)'], ['N, then G', 'Part of a face (2×3, 3×2, 1×3, 3×1, 2×2, 1×2, 2×1, 1×1; the picture shows its cells, the dot is where you start and its top edge the first side you click): for a layer turned part of the way, pulled apart or partly hidden; click its corners starting along its long side. 1–6 sets its face only if its centre sticker is in it (a ring marks the centre; R switches it to the other cell it could be), 0 clears it'], ['Y', 'Edit grid points of the selected face or part: every groove crossing and groove end is a label; drag the ones that are off (a keyframe is made here). Delete puts back the one under the pointer, or all of them on this face here. Y or Esc stops (then a drag inside a face moves the whole face)'], ['Drag corner / face', 'Adjust; creates a keyframe on this frame'], ['Double-click sticker', 'Mark as covered (occluded)'],
    ['R / Shift R', 'Rotate sticker layout of this appearance (or of the selected keyframes)'], ['1 – 6', 'Move this appearance (or the selected keyframes) to face U R F D L B'], ['Drag on timeline', "Drag a keyframe or a bar to another face's row"], ['Shift drag on timeline', 'Select a range of keyframes (Esc clears)'], ['C', 'Read colors: turn this appearance to match the known colors, fill unknown stickers'], ['T / Shift T', 'Track the selected face to this frame from its previous / next keyframe and put an unreviewed keyframe here (Esc stops)'], ['H', 'After T: go to the frame where interpolation is furthest from the tracked path'], ['B / Shift B', 'Track the whole cube forward / back from the last cube pose on a keyframe to the next one (or the end) and add unreviewed keyframes for every face where needed (Esc stops, keeping what was tracked). With no cube pose labeled yet but the cube state (and moves) known, the cube is found by its colors instead'], ['W', 'Cube tracker: follow the cube by its colors over the whole video and show it (green dashed) next to your labels, without changing them; then W hides / shows it. Its numbers, and the buttons that copy it into your labels, are in the Prediction tab'], ['M', 'Fit cube: place the whole cube by dragging its corners (or inside it to move it); writes keyframes for every face facing the camera'], ['P', '3D pose: show / hide the cube outline and the faces it predicts (with 2 or more faces labeled); click a predicted face to add it'], ['X', 'Mark a turn (a layer turning) starting on this frame; its kind need not be known'], ['Shift X', 'Add a named move (R, U\', …) starting on this frame, or name / change the selected turn'], [', / .', 'Previous / next move'], ['K', 'Add keyframe here (on a detected keyframe: mark it reviewed)'], ['U', 'Copy the tracker here: its faces on this frame become keyframes (not reviewed) to correct'], ['J', 'Next to label: the frame where a label helps the tracker most (where the tracker, W, loses the cube or is unsure; away from frames you labeled)'], ['Delete', 'Delete the selected move, or the keyframe here (Shift: whole track)'],
    ['G', 'Hide / show the selected face between the two keyframes around this frame (on a keyframe: the stretch before it)'], ['Shift', 'Hold while dragging a corner for fine adjustment'],
    ['← / →', 'Previous / next frame (Shift: 10)'], ['A / D', 'Previous / next frame, left hand (Shift: 10)'], ['Wheel on timeline', 'Step frames (Shift: 10 · Ctrl or pinch: zoom the timeline)'],
    ['Shift wheel on video', 'Step frames (or swipe sideways on a trackpad)'], ['[ / ]', 'Previous / next keyframe'], ['Space', 'Play / pause'], ['Tab', 'Select next face'],
    ['Wheel / pinch on video', 'Zoom at the pointer (+ / − keys too); below 100% there is room around the picture to place a corner outside it'], ['Drag empty area', 'Pan when zoomed (or right-drag)'], ['Z', 'Zoom to the selected face'], ['F', 'Fit the whole video'],
    ['L', 'Corner magnifier on / off'], ['Q', 'Corner view: zoomed views of all 4 corners; click or drag in one to place it (wheel zooms)'], ['I', 'In corner view: show / hide the 4 grid crossings (they sit on the gaps between stickers when the corners are right)'], ['O', 'In corner view: show / hide the other faces labeled on this frame (white rings: their corners), to place shared corners consistently'], ['V', 'Live color check on / off (ring = color the camera sees)'], ['E', 'Color evidence on / off: a dot on every sticker the labels or the 3D pose show, in the color it most likely is (faint: unsure; grey ring: finger, glare or blur; red ring: not the color the cube state says)'], ['Ctrl Z / Ctrl Shift Z', 'Undo / redo']];
  d.innerHTML = `<form method="dialog"><h3>Labeling shortcuts</h3><dl class="keys">${rows.map(([a, b]) => `<dt>${a.split(' / ').map(x => `<kbd>${esc(x)}</kbd>`).join(' / ')}</dt><dd>${esc(b)}</dd>`).join('')}</dl>
    <p class="mut sm" style="margin-top:14px">Labels are interpolated between keyframes. Add a keyframe whenever the overlay drifts off the stickers, or let the tracker (T) add them and review its keyframes.</p>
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
  if (A.tab === 'faces') renderFaces(); else if (A.tab === 'cube') { renderCube(); mountOrient(); } else if (A.tab === 'predict') renderPredict(); else renderDetails();
}
const centerOf = f => A.labels.cube.state[FACES.indexOf(f) * 9 + 4];
function renderFaces() {
  const st = stateAt(A.cur), tracks = A.labels.tracks;
  const t = selTrack(), at = t && trackAt(t, A.cur);
  const used = new Set(visibleTracks().filter(x => x.t !== t).map(x => x.t.face));
  let ed = '';
  if (t) {
    const cols = faceStickers(st, t.face, t.rot), occ = new Set(at?.occ || []), ks = t.keyframes;
    const kHere = ks.find(k => k.f === A.cur), nAuto = ks.filter(unreviewed).length;
    const status = at ? (at.key ? unreviewed(kHere) ? `${kHere.src === 'track' ? 'Tracked' : kHere.src === 'pose' ? 'Predicted from the 3D pose' : 'Detected'} automatically on this frame, not reviewed yet (K or any edit marks it reviewed)` : 'Keyframe on this frame' : 'Interpolated on this frame') : 'Not labeled on this frame';
    const chk = checkOn && at ? colorCheck(t, at) : null, sum = chk && checkSummary(chk);
    ed = `<div class="sec editor">
      <h3>${esc(FACE_NAMES[t.face])} face · ${esc(COLORS[centerOf(t.face)].name)} center <span class="mut sm">${ks.length} key${ks.length === 1 ? '' : 's'}${nAuto ? ` (${nAuto} not reviewed)` : ''} · ${ks[0].f}–${ks.at(-1).f}</span></h3>
      <div class="face-pick" role="group" aria-label="Which face is this">${FACES.split('').map((f, i) => { const c = COLORS[centerOf(f)]; return `<button data-face="${f}" aria-pressed="${f === t.face}" class="${used.has(f) ? 'used' : ''}" style="background:${c.hex};color:${c.ink}" title="${FACE_NAMES[f]} (${i + 1})">${f}<br>${i + 1}</button>`; }).join('')}</div>
      <p class="mut sm" style="margin:-4px 0 10px">${(() => { const sk = selectedKeys(t), seg = sk || segmentKeys(t, A.cur); return sk ? `1–6 and R apply to the ${sk.length} selected keyframe${sk.length === 1 ? '' : 's'}` : seg.length === ks.length ? 'Changes the whole track' : `Moves this appearance only (frames ${seg[0].f}–${seg.at(-1).f})`; })()}. Drag keyframes on the timeline to move them too.</p>
      <div class="ed-row">
        <div class="mini-col"><div class="mini" role="group" aria-label="Stickers as seen in the image; click to mark covered, or to paint with the color picked below">${cols.map((c, k) => `<button data-occ="${k}" class="${occ.has(k) ? 'occ' : ''} ${chk?.[k] ? 'ck-' + chk[k].status : ''}" ${chk?.[k]?.det ? `data-det="${chk[k].det}"` : ''} style="background:${COLORS[c].hex};color:${COLORS[c].ink}" aria-pressed="${occ.has(k)}" title="${COLORS[c].name}${occ.has(k) ? ' (covered)' : ''}${A.fpaint ? ` – click to paint ${COLORS[A.fpaint].name}` : ' – click to mark covered'}" ${at ? '' : 'disabled'}>${c}</button>`).join('')}</div>
        <div class="palette fpal" role="group" aria-label="Paint this face's stickers">${[...COLOR_KEYS, '?'].map(k => `<button data-fpaint="${k}" aria-pressed="${A.fpaint === k}" style="background:${COLORS[k].hex};color:${COLORS[k].ink}" title="Paint: pick ${COLORS[k].name}, then click stickers of this face (click again to stop)">${k}</button>`).join('')}</div></div>
        <div class="ed-actions">
          <div class="row"><button class="btn sm" data-act="rotL" title="Rotate left (Shift R)" aria-label="Rotate left"><svg style="transform:scaleX(-1)"><use href="#i-rot"/></svg></button><button class="btn sm" data-act="rotR" title="Rotate right (R)" aria-label="Rotate right"><svg><use href="#i-rot"/></svg></button></div>
          <button class="btn sm" data-act="fill" title="Turn this appearance to match the known colors and fill unknown stickers from the image (C)" ${at ? '' : 'disabled'}>Read colors <kbd>C</kbd></button>
          <button class="btn sm${A.gridEdit ? ' on' : ''}" data-act="gridEdit" aria-pressed="${!!A.gridEdit}" title="Drag the grid points (groove crossings and ends), not only the corners (Y)" ${at ? '' : 'disabled'}>Edit grid points <kbd>Y</kbd></button>
          ${at?.key && ks.find(k => k.f === A.cur)?.grid ? `<button class="btn sm" data-act="gridReset" title="Put this keyframe's moved grid points back">Put grid back</button>` : ''}
          ${at?.key ? `<button class="btn sm" data-act="delKey">Delete keyframe</button>` : `<button class="btn sm" data-act="addKey"><svg><use href="#i-key"/></svg>Add keyframe</button>`}
          ${at?.key && ks[0].f !== A.cur ? `<label class="switch"><input type="checkbox" data-act="gap" ${ks.find(k => k.f === A.cur)?.gap ? 'checked' : ''}><span></span>Hidden before this key</label>` : ''}
        </div>
      </div>
      ${(() => { const n = trackerCovers().length; return n ? `<p class="ccheck warn" id="coverWarn"><b>Covers from the tracker</b> · ${n} tracked keyframe${n > 1 ? 's have' : ' has'} stickers marked covered by an earlier version of the tracker, often wrongly (a cover also holds until the next keyframe). <button class="btn sm" data-act="clearCovers">Clear them</button></p>` : ''; })()}
      ${(() => { const tw = twists(segmentKeys(t, A.cur)); return tw.length ? `<p class="ccheck bad" id="twistWarn"><b>Corners turned</b> · ${tw.length === 1 ? `The keyframes before and at frame ${tw[0]} list` : `${tw.length} pairs of keyframes (at frames ${tw.join(', ')}) list`} their corners from different corners of the face, so the stickers of one are drawn turned (red on the timeline). <button class="btn sm" data-act="lineup">Line up corners</button></p>` : ''; })()}
      ${sum ? `<p class="ccheck ${sum.cls}" id="colorCheck"><b>Color check</b> · ${esc(sum.text)}</p>` : ''}
      <p class="mut sm" style="margin:10px 0 0">${status}. ${A.fpaint ? `Painting ${esc(COLORS[A.fpaint].name)}: click a sticker to change its color as seen on this frame; click ${A.fpaint} again to stop.` : 'Click a sticker to mark it covered by a finger; to change its color, pick one under the stickers, then click the sticker.'}${checkOn ? ' Outer rings show the color the camera sees (V hides them).' : ''} To delete the whole track, use the bin by its row on the timeline (or Shift+Delete).</p>
    </div>`;
  }
  // two opposite faces (U and D, R and L, F and B) can never both be in view: one of them is the wrong face
  const OPP = { U: 'D', D: 'U', R: 'L', L: 'R', F: 'B', B: 'F' }, byF = new Map();
  for (const x of tracks) for (const k of x.keyframes) (byF.get(k.f) || byF.set(k.f, []).get(k.f)).push(x.face);
  const clash = [...byF].filter(([, fs]) => fs.some(f => fs.includes(OPP[f]))).sort((p, q) => p[0] - q[0]);
  const clashSec = clash.length ? `<div class="sec warn-sec"><h3>Check these frames</h3><p class="sm" style="margin:0 0 6px">Opposite faces are both labeled here, which cannot happen: one of them is the wrong face (move its keyframe to the right face with 1–6).</p>
    <div class="chips">${clash.slice(0, 12).map(([f, fs]) => `<button class="chip" data-tf="${f}" title="Frame ${f}: ${fs.join(', ')}">${f}: ${fs.filter(x => fs.includes(OPP[x])).join(' + ')}</button>`).join('')}</div></div>` : '';
  $('#tab-faces').innerHTML = `${clashSec}
    ${pieceSel() ? pieceSection() : ed}
    ${pieceSel() ? '' : pieceSection()}
    <details class="sec more" id="moreTools" ${moreTools ? 'open' : ''}><summary><h3>More tools <span class="mut sm">detect, place the whole cube, colors</span></h3></summary>
      <p class="mut sm" style="margin:6px 0 10px">Labeling helpers: each one writes keyframes into your labels (marked not reviewed; Ctrl+Z undoes). To only look at what the app predicts, use the <b>Prediction</b> tab.</p>
      <div class="sub"><h4>Detect faces <kbd>S</kbd></h4>
      <p class="mut sm" style="margin:0 0 6px">Finds faces on this frame by their 3×3 grid of tile gaps: good on stickered cubes, weak on stickerless ones.</p>
      <div class="det-row"><button class="btn sm" data-act="detect" title="Find faces on this frame (S)">Detect faces <kbd>S</kbd></button>
      <label class="switch" title="Faces found with a clear 3x3 grid and a matching center are added without a click, marked not reviewed"><input type="checkbox" data-act="autoAccept" ${autoAccept ? 'checked' : ''}><span></span>Accept automatically</label></div></div>
      ${poseSection()}
      ${colorSection()}
    </details>
    ${tracks.length ? '' : `<div class="hint"><b>How to label:</b> press <kbd>N</kbd> and click the four corners of a face (the app guesses which face it is from the colors), or <kbd>S</kbd> to detect faces and click one to accept it. Then step through the frames and drag the corners where they drift: each drag makes a keyframe. <kbd>J</kbd> goes to the frame worth labeling next. Click a face, or its row on the timeline, to edit it here.</div>`}`;
  draw3D();
}
let moreTools = prefs.get('moreTools', false);
// Prediction tab: what the app predicts about the cube, kept apart from the labels. Nothing here writes labels except
// the buttons under "Copy into your labels".
function renderPredict() {
  $('#tab-predict').innerHTML = `<p class="mut sm" style="margin:0 0 10px">What the app predicts about the cube. <b>Nothing on this tab changes your labels</b>, except the buttons under Copy into your labels.</p>
    <div class="sec" id="predCube"><h3>Predicted cube <span class="mut sm" id="predSrc"></span></h3>
    <canvas id="cube3d" class="cube3d" aria-label="3D view of the cube"></canvas><p class="mut sm cube3d-cap" id="cube3dCap"></p></div>
    ${previewSection()}`;
  draw3D();
}
function poseSection() {
  if (A.cube) cubeSync();
  const p = A.cube?.pose || poseHere(), rf = recFocal(A), { W } = vidSize(A), faces = poseFaces(A, A.cur);
  const fov = f => `${Math.round(fovDeg(f, W))}° wide`, n = (posePreds() || []).length, more = n ? ` ${n} more face${n > 1 ? 's' : ''} predicted: click ${n > 1 ? 'one' : 'it'} to add it.` : '';
  let body;
  if (A.cube) body = `<p class="ccheck good" id="poseFit"><b>Fit cube</b> · drag a cube corner (square) to move it there, or drag inside the cube to move it all. Each change makes keyframes for all faces facing the camera. M or Esc ends.</p>`;
  else if (!p) body = `<p class="mut sm">${faces.length >= 2 ? 'The labeled faces do not fit any cube pose. Check which face each one is.' : faces.length ? `With one face, the pose needs the recording's focal length (label 2 faces on a few frames) and a pose on a nearby frame.` : 'Label two faces on a frame to fit the cube\'s 3D pose; it then shows the whole cube and where the other faces are.'}</p>`;
  else if (p.src === 'interp') body = `<p class="ccheck good" id="poseFit"><b>Interpolated</b> between the poses at frames ${p.from} and ${p.to}${poseInterp ? '; faces between keyframes follow it' : ''}.${more}</p>`;
  else {
    const bad = p.rms > POSE_MAX_RMS, fs = Object.keys(p.perFace || {}), worst = Object.entries(p.perFace || {}).sort((x, y) => y[1] - x[1])[0];
    body = `<p class="ccheck ${bad ? 'bad' : p.rms > 3 ? 'warn' : 'good'}" id="poseFit">${bad
      ? `<b>Faces do not fit one cube</b> · corners up to ${worst[1].toFixed(0)} px from the best cube, ${fs.length === 2 ? `on the ${FACE_NAMES[fs[0]]} or the ${FACE_NAMES[fs[1]]} face (with two faces it cannot tell which)` : `most on the ${FACE_NAMES[worst[0]]} face`}. Is each the right face (1–6), not turned (R), with its corners on the cube's corners?`
      : `<b>Fitted</b> from ${fs.join(', ')}${p.src === 'single' ? ' alone (using the recording\'s focal length and the pose nearby)' : ''} · corners within ${p.max.toFixed(1)} px (rms ${p.rms.toFixed(1)}).${more}`}</p>`;
  }
  const cam = p ? `Camera: focal length ${Math.round(p.focal)} px (${fov(p.focal)}), ${p.freeFocal ? 'fitted on this frame' : `from ${rf?.n || 0} frames of this recording`}. ` : '';
  return `<div class="sub" id="poseSec"><h4>Whole cube from your faces <label class="switch" style="float:right" title="On the video: the cube's outline and, dashed, the faces your labeled faces imply (P)"><input type="checkbox" data-act="poseOn" ${poseOn ? 'checked' : ''}><span></span>Outline</label></h4>
    <p class="mut sm" style="margin:0 0 6px">Two faces you label on a frame fix the whole cube. With <b>Outline</b> on, the faces it implies are drawn dashed on the video; <b>clicking one adds it to your labels</b>. <b>Fit cube</b> (M) places the cube by dragging its corners and <b>Track cube</b> (B) follows it to your next cube keyframe; both write keyframes.</p>${body}
    <div class="det-row" style="margin-top:8px"><button class="btn sm" data-act="cubeMode" aria-pressed="${!!A.cube}" title="Place the whole cube by dragging its corners (M)">${A.cube ? 'Done' : 'Fit cube'} <kbd>M</kbd></button>
    <button class="btn sm" data-act="cubeBack" title="Track the whole cube back from the next cube keyframe; with none, find it by its colors (needs the cube state) (Shift B)">◀ Track cube</button><button class="btn sm" data-act="cubeFwd" title="Track the whole cube forward from the last cube keyframe; with none, find it by its colors (needs the cube state) (B)">Track cube ▶ <kbd>B</kbd></button></div>
    <div class="det-row" style="margin-top:6px"><label class="switch" title="Between keyframes, faces follow the cube's 3D pose interpolated smoothly, instead of corners moving in straight lines"><input type="checkbox" data-act="poseInterp" ${poseInterp ? 'checked' : ''}><span></span>3D interpolation</label></div>
    ${(() => { const u = unfitFrames(A); return u.bad ? `<div class="ccheck warn" id="unfitWarn" style="margin-top:8px"><b>${u.bad} of ${u.multi} frames</b> with 2 or more faces do not fit one cube as labeled: ${u.frames.slice(0, 12).map(f => `<button class="chip" data-sec="${f}" title="Go to frame ${f}">${f}</button>`).join(' ')}${u.bad > 12 ? ' …' : ''}<br><span class="sm">A face's corners listed from a different corner on some keyframes (the colors of a solved or stickerless cube cannot tell): the button fixes that. A face with the wrong name (1–6), or corners a few px off: fix them by hand.</span> <button class="btn sm" data-act="shapeLineUp">Line up from the cube's shape</button></div>` : ''; })()}
    ${cam ? `<p class="mut sm" style="margin:6px 0 0">${cam}</p>` : ''}</div>`;
}
// the moves done by frame f since the section it is in began (these turn the section's start state into frame f's)
const movesInSection = (f = A.cur, sc = sectionAt(f)) => movesDone(f).filter(m => sc.i < 0 || m.f1 > sc.f0);
function renderCube() {
  // the net shows the cube on this frame: the section's start state with its moves done by now; painting it changes
  // the start state so that this frame shows the paint
  const sc = sectionAt(), st = stateAt(A.cur), v = validate(st), t = selTrack(), nMv = movesInSection().length, mNow = moveAt(A.cur);
  const hl = t ? FACES.indexOf(t.face) : -1;
  const pos = { U: [3, 0], L: [0, 3], F: [3, 3], R: [6, 3], B: [9, 3], D: [3, 6] };
  let cells = '';
  for (const f of FACES) for (let i = 0; i < 9; i++) {
    const idx = FACES.indexOf(f) * 9 + i, c = st[idx], [x, y] = pos[f];
    cells += `<button data-cell="${idx}" class="${i === 4 ? 'center' : ''} ${FACES.indexOf(f) === hl ? 'hl' : ''}" style="grid-column:${x + i % 3 + 1};grid-row:${y + Math.floor(i / 3) + 1};background:${COLORS[c].hex};color:${COLORS[c].ink}" title="${f}${i + 1}: ${COLORS[c].name}">${i === 4 ? f : c === '?' ? '?' : ''}</button>`;
  }
  const status = v.ok ? `<div class="valid ok"><b>Valid cube state.</b> All 54 stickers are consistent; every sticker in a labeled face is known.</div>`
    : `<div class="valid ${v.errors.length ? 'bad' : ''}"><b>${v.errors.length ? 'Impossible state' : `${v.unknown} sticker${v.unknown === 1 ? '' : 's'} unknown`}</b>${v.errors.length ? `<ul>${v.errors.slice(0, 6).map(e => `<li>${esc(e)}</li>`).join('')}</ul>` : '<br><span class="mut sm">Fill them with the palette, or select a face in the video and press <kbd>C</kbd> to read its colors from the image.</span>'}</div>`;
  const secs = [{ f: 0, x: A.labels.cube }, ...sections().map(x => ({ f: x.f, x }))];
  const secLine = (y, i) => { const f1 = (secs[i + 1]?.f ?? A.frames.length) - 1, cur = i === sc.i + 1; return `<button class="chip" aria-pressed="${cur}" data-sec="${y.f}" title="Go to frame ${y.f}">${y.f}–${f1}: ${esc(SOURCE_TXT[y.x.source] || y.x.source || '')}${y.x.scramble ? ' ' + esc(y.x.scramble.split(' ').length + ' moves') : ''}</button>`; };
  const secSec = `<div class="sec" id="secSec"><h3>Cube on frame ${A.cur} <span class="mut sm">worked out from frame ${sc.f0} (frames ${sc.f0}–${sc.f1})</span></h3>
    <p class="sm" style="margin:0 0 6px">This is the cube <b>as it looks on this frame</b>. It follows the moves you mark (<kbd>X</kbd>; named with <kbd>Shift</kbd>+<kbd>X</kbd>): step past a move and the net turns; after a turn not named (?) only the centers are known.${nMv ? ` ${nMv} marked move${nMv === 1 ? '' : 's'} done since frame ${sc.f0}.` : ''}${mNow ? ` <b>${esc(mNow.move)}</b> is turning now; the net shows the cube before it.` : ''} If a sticker is wrong, paint what you see here.</p>
    <p class="mut sm" style="margin:0 0 6px">How it is worked out: the app takes the cube at frame ${sc.f0} (set with Set solved, Centers only or a scramble, below) and does your marked moves on it. If the cube changes in a way your moves don't cover (put down and scrambled again, turned without marking), press <b>Start again here</b> on that frame: from there on, the app starts from the cube you set at that frame.</p>
    ${secs.length > 1 ? `<div class="chips" style="margin-bottom:6px"><span class="mut sm">Starting points:</span> ${secs.map(secLine).join('')}</div>` : ''}
    <div class="det-row"><button class="btn sm" data-act="secNew" title="From this frame on, work the cube out from here (it starts as the cube here; change it with the buttons below)">Start again here (${A.cur})</button><button class="btn sm" data-act="secTurns" title="The layers start turning here and you will not mark the turns: from here only the centers count">Turns not marked from here</button>${sc.i >= 0 ? `<button class="btn sm" data-act="secDel" title="Frames ${sc.f0}–${sc.f1} are worked out from the starting point before">Remove the starting point at ${sc.f0}</button>` : ''}</div></div>`;
  $('#tab-cube').innerHTML = `${secSec}${movesSection()}${status}
    <div class="counts">${COLOR_KEYS.map(k => `<div><i style="background:${COLORS[k].hex};opacity:${v.counts[k] === 9 ? 1 : .45}"></i>${v.counts[k]}/9</div>`).join('')}</div>
    <div class="net" id="net">${cells}</div>
    <div class="palette" role="group" aria-label="Paint color">${[...COLOR_KEYS, '?'].map(k => `<button data-paint="${k}" aria-pressed="${A.paint === k}" style="background:${COLORS[k].hex};color:${COLORS[k].ink}" title="${COLORS[k].name}">${k}</button>`).join('')}</div>
    <div class="row" style="justify-content:center;margin-bottom:16px"><button class="btn sm" data-act="solved">Set solved</button><button class="btn sm" data-act="clear">Centers only</button></div>
    ${sc.i < 0 ? '<div class="field"><span>Apply a scramble to a solved cube held with</span><div id="annOrient"></div></div>' : `<p class="mut sm">Solved and scrambles here: held as at frame 0 (${esc(orientationText(A.labels.cube.orientation))}).</p>`}
    <label class="field"><span>Scramble</span><textarea id="scr" rows="2" spellcheck="false">${esc(A.scrDraft ?? sc.x.scramble ?? '')}</textarea></label>
    <button class="btn sm" data-act="scramble">Apply scramble</button>
    <p class="mut sm" style="margin-top:14px">Source: <b>${esc(SOURCE_TXT[sc.x.source] || sc.x.source)}</b>${sc.x.source === 'scramble' && sc.i < 0 ? `, held with ${esc(orientationText(A.labels.cube.orientation))}` : ''}. The net shows Up on top, then Left, Front, Right, Back, then Down. Only the relative layout matters; each face is identified by its center color.</p>`;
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
const fmtClock = s => s == null ? '' : `${Math.floor(s / 60)}:${(s % 60).toFixed(s % 1 ? 1 : 0).padStart(s % 1 ? 4 : 2, '0')}`;
function sourceSection(s) { // where an added clip came from (tools/add_video.py, tools/import_cubed.py)
  const range = s.start_s != null || s.end_s != null ? `${fmtClock(s.start_s ?? 0) || '0:00'} – ${s.end_s != null ? fmtClock(s.end_s) : 'end'}` : 'whole video';
  const link = s.url && /^https?:\/\//.test(s.url) ? `<a href="${esc(s.url + (s.start_s && /youtube\.com|youtu\.be/.test(s.url) ? `${s.url.includes('?') ? '&' : '?'}t=${Math.floor(s.start_s)}` : ''))}" target="_blank" rel="noopener">${esc(s.title || s.url)}</a>` : esc(s.title || '–');
  if (s.kind === 'dataset') return `<div class="sec"><h3>Source</h3><dl class="kv">
    <dt>Dataset</dt><dd>${link}</dd><dt>Capture</dt><dd>${esc(s.tag || '')} <span class="mut sm">${esc(s.capture_id || '')}</span></dd>
    <dt>By</dt><dd>${esc(s.attribution || s.channel || '–')}</dd><dt>Licence</dt><dd>${esc(s.license || 'not recorded')}</dd>${s.original?.width ? `<dt>Original</dt><dd>${s.original.width}×${s.original.height}${s.original.fps ? ` @ ${s.original.fps} fps` : ''}</dd>` : ''}</dl>
    ${/BY-SA/.test(s.license || '') ? '<p class="mut sm">Labels made on this video are adapted material: share them under the same licence, with the attribution.</p>' : ''}</div>`;
  return `<div class="sec"><h3>Source</h3><dl class="kv">
    <dt>Video</dt><dd>${link}</dd>${s.channel ? `<dt>Channel</dt><dd>${esc(s.channel)}</dd>` : ''}<dt>Part</dt><dd>${range}</dd>
    <dt>Licence</dt><dd>${esc(s.license || 'not recorded')}</dd>${s.original?.width ? `<dt>Original</dt><dd>${s.original.width}×${s.original.height}${s.original.fps ? ` @ ${s.original.fps} fps` : ''}</dd>` : ''}</dl></div>`;
}
// Where this recording's files are: the folder in the dataset folder, its files, and how to put them in a data
// repository on GitHub (the folder as it is, under recordings/). Browser storage cannot be opened from a file manager:
// there the files are downloaded instead.
const REC_FILES = ['video.webm', 'frames.json', 'meta.json', 'labels.json'];
function filesSection() {
  if (store.memory) return '';
  const inBrowser = store.name === 'Browser storage (test)', rel = `recordings/${A.id}`;
  return `<div class="sec" id="filesSec"><h3>Files</h3>
    <p class="sm" style="margin:0 0 6px">${inBrowser ? 'In this browser\'s own storage (not a folder you can open): download the files to upload them.' : `In your dataset folder <b>${esc(store.name)}</b>:`}</p>
    <div class="path-row"><code id="recPath">${esc(inBrowser ? rel : `${store.name}/${rel}/`)}</code><button class="btn sm" data-act="copyPath" title="Copy the folder's path in the dataset (recordings/…)">Copy</button></div>
    <p class="mut sm" style="margin:6px 0 8px">${REC_FILES.map(f => `<code>${f}</code>`).join(' ')}${A.ref ? ' and the folder <code>reference/</code> (true moves)' : ''}. Labels are saved there as you work (${esc(saveState())}).
      To add the recording to a data repository on GitHub: open its <code>recordings</code> folder, <b>Add file → Upload files</b>, and drag the folder <code>${esc(A.id)}</code> onto the page (it keeps the folder's name). To update only the labels, upload <code>labels.json</code> inside <code>${esc(rel)}</code>.</p>
    <div class="row">${inBrowser ? '<button class="btn sm" data-act="dlFiles">Download the files</button>' : ''}<button class="btn sm" data-act="dlLabels">Download labels</button></div></div>`;
}
const saveState = () => $('#saveState')?.textContent?.trim() || 'saved';
async function downloadFiles() {
  saveNow.flush?.();
  for (const f of REC_FILES) {
    const blob = f === 'labels.json' ? new Blob([JSON.stringify(serialize(A), null, 1)], { type: 'application/json' }) : f === 'video.webm' ? A.file : await store.file(A.dir, f).catch(() => null);
    if (blob) download(blob, `${A.id}_${f}`);
    await new Promise(r => setTimeout(r, 400)); // browsers drop downloads started together
  }
  toast(`Downloaded as ${A.id}_<name>: rename each to its name (video.webm, …) in a folder named ${A.id}.`, 'ok');
}
const fmtActive = s => s < 60 ? `${Math.round(s)} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round(s % 3600 / 60)} min`;
function renderDetails() {
  const m = A.meta, v = m.video || {}, c = m.conditions || {}, L = opts.lists || {};
  const sel = (id, list, val) => `<select data-cond="${id}">${list.map(x => `<option ${x === val ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>`;
  $('#tab-details').innerHTML = `${store.memory ? `
    <div class="sec keep"><h3>Keep your work</h3>
      <p class="mut sm" style="margin:0 0 8px">${A.meta.demo ? 'Labels on this demo are kept in this browser: they come back when you open the demo again (not if you clear the browser’s data). Download them to keep a copy or to send them.' : 'Try mode saves nothing: the labels are gone when you close or reload the page. Download them to keep them; Import recordings in a dataset folder takes the video and labels together.'}</p>
      <div class="row"><button class="btn sm primary" data-act="dlLabels">Download labels</button><button class="btn sm" data-act="dlVideo">Download video</button>${A.meta.demo ? '<button class="btn sm" data-act="forgetDemo">Forget them</button>' : ''}</div></div>` : ''}
    ${filesSection()}
    <div class="sec"><h3>Recording</h3><dl class="kv">
      <dt>${m.source ? 'Added' : 'Recorded'}</dt><dd>${m.created ? fmtDate(m.created) : '–'}</dd><dt>Duration</dt><dd>${fmtDur(v.duration_s)}</dd><dt>Frames</dt><dd>${A.frames.length}${A.approx ? ' (estimated)' : ''}</dd>
      <dt>Resolution</dt><dd>${v.width || '–'}×${v.height || '–'} @ ${v.fps_nominal || '–'} fps</dd><dt>Codec</dt><dd>${esc(v.encoder?.codec || '–')}</dd><dt>Bitrate</dt><dd>${v.encoder ? Math.round(v.encoder.bitrate / 1000) + ' kbps' : '–'}</dd>
      <dt>Size</dt><dd>${fmtBytes(v.size_bytes)}</dd><dt>Dropped frames</dt><dd>${v.dropped_frames ?? '–'}</dd><dt>Audio</dt><dd>${v.encoder?.audio ? 'Opus' : 'None'}</dd>
      <dt>Camera</dt><dd>${esc(m.camera?.label || '–')}</dd><dt>Auto adjust</dt><dd>${esc(m.camera?.auto_adjust || '–')}</dd><dt>Folder</dt><dd>${esc(A.id)}</dd></dl></div>
    ${m.source ? sourceSection(m.source) : ''}
    <div class="sec"><h3>Labeling time</h3><p id="annTime">${fmtActive(A.time.active_s)}</p>
      <p class="mut sm" style="margin:-4px 0 0">Active time spent labeling this recording, all sessions together. Pauses longer than ${IDLE_CAP} seconds count as ${IDLE_CAP} seconds, so breaks barely count.${Object.keys(A.time.by).length > 1 ? ` By person: ${Object.entries(A.time.by).map(([k, s]) => `${esc(k)} ${fmtActive(s)}`).join(', ')}.` : ''}</p></div>
    <div class="sec"><h3>Tracker test</h3>
      <p class="mut sm" style="margin:0 0 8px">Measures the tracker (T) on this recording: from each keyframe you placed by hand, it follows the face to your next keyframes and compares. The report holds numbers only, no images, so you can send it without the video.${benchCount() ? ` ${benchCount()} runs.` : ' Needs a face with at least two hand-placed keyframes in one visible stretch.'}</p>
      <div class="row"><button class="btn sm" data-act="bench" ${benchCount() ? '' : 'disabled'}>Test the tracker</button>${A.benchRep ? '<button class="btn sm" data-act="benchShow">Last result</button>' : ''}</div></div>
    <div class="sec"><h3>Annotator</h3>
      <label class="field"><span>Your name or initials (optional)</span><input id="annotatorName" value="${esc(annotator())}" placeholder="e.g. AL" maxlength="60"></label>
      <p class="mut sm" style="margin:-4px 0 0">Saved on this computer and written into the labels of keyframes you add or change, so labels from several people can be told apart. Leave empty to record no name.</p></div>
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
  const b = e.target.closest('[data-sel],[data-face],[data-pface],[data-pshape],[data-occ],[data-act],[data-paint],[data-bg],[data-mv],[data-tf],[data-sec],[data-psel],[data-fpaint]'); if (!b) return;
  if (b.dataset.mv) { const m = A.labels.moves.find(x => x.id === b.dataset.mv); if (m) { A.msel = m.id; video.pause(); seek(m.f0); renderSide(); } }
  else if (b.dataset.sel) { A.psel = null; A.sel = b.dataset.sel; const t = selTrack(); if (!trackAt(t, A.cur)) seek(nearestKey(t, A.cur).f); renderSide(); drawTimeline(); requestRender(); }
  else if (b.dataset.psel) { const x = pieces().find(y => y.id === b.dataset.psel); if (x) { video.pause(); seek(x.f); A.psel = x.id; A.sel = null; A.ksel = null; renderSide(); requestRender(); drawTimeline(); } }
  else if (b.dataset.pshape !== undefined) setPieceShape(+b.dataset.pshape);
  else if (b.dataset.pface !== undefined) setPieceFace(b.dataset.pface || null);
  else if (b.dataset.face) setFace(b.dataset.face);
  else if (b.dataset.occ) toggleOcc(+b.dataset.occ, e.shiftKey);
  else if (b.dataset.paint) { A.paint = b.dataset.paint; renderCube(); mountOrient(); }
  else if (b.dataset.fpaint) { A.fpaint = A.fpaint === b.dataset.fpaint ? null : b.dataset.fpaint; renderSide(); if (A.fpaint) toast(`Click stickers of this face to paint them ${COLORS[A.fpaint].name} as seen on this frame. Click ${A.fpaint} again to go back to marking stickers covered.`); }
  else if (b.dataset.bg) { const c = A.meta.conditions = A.meta.conditions || {}; const s = new Set(c.background || []); s.has(b.dataset.bg) ? s.delete(b.dataset.bg) : s.add(b.dataset.bg); c.background = [...s]; b.setAttribute('aria-pressed', s.has(b.dataset.bg)); saveMeta(); }
  else {
    const a = b.dataset.act;
    if (a === 'help') { e.preventDefault(); showHelp(); }
    if (a === 'rotL') rotate(-1); if (a === 'rotR') rotate(1); if (a === 'fill') fillFromImage();
    if (a === 'clearCovers') clearTrackerCovers();
    if (a === 'delPiece') delPiece();
    if (a === 'cycleCenter') cycleCenter(1);
    if (a === 'gridEdit') toggleGridEdit();
    if (a === 'gridReset') { const G = gridOf(), o = G && (G.x || G.k); if (o?.grid) { snap('Put back grid points'); delete o.grid; changed(); } }
    if (a === 'copyPath') { const t = `recordings/${A.id}`; navigator.clipboard.writeText(t).then(() => toast(`Copied: ${t}`, 'ok'), () => toast('Could not copy: select the path and copy it.', 'error')); }
    if (a === 'dlFiles') downloadFiles();
    if (a === 'dlLabels') download(new Blob([JSON.stringify(serialize(A), null, 1)], { type: 'application/json' }), `${A.id}_labels.json`);
    if (a === 'dlVideo') download(A.file, `${A.id}.${/mp4|quicktime/.test(A.file.type) ? (A.file.type.includes('quicktime') ? 'mov' : 'mp4') : 'webm'}`);
    if (a === 'cubeMode') toggleCube();
    if (a === 'cubeFwd') runCube(1);
    if (a === 'cubeBack') runCube(-1);
    if (a === 'preview') runPreview(); if (a === 'previewApply') applyPreview(); if (a === 'previewUse') usePreviewHere(); if (a === 'previewDiscard') discardPreview();
    if (a === 'loadRef') loadRefMoves();
    if (a === 'bench') runBench(); if (a === 'benchShow') showBench();
    if (a === 'previewReport') showCubeTest();
    if (b.dataset.tf) seek(+b.dataset.tf);
    if (a === 'forgetDemo') confirmDialog({ title: 'Forget the labels on this demo?', body: 'They are removed from this browser now; the labels open here stay until you reload or open the demo again. Download them first to keep a copy.', ok: 'Forget them', danger: true }).then(ok => { if (!ok || !A) return; try { localStorage.removeItem(DEMO_LABELS + A.meta.demo); } catch { /* */ } A.meta = { ...A.meta, demo: null }; renderSide(); toast('Forgotten: the next time you open this demo it starts empty.', 'ok'); });
    if (a === 'addKey') addKey(); if (a === 'delKey') delKey(); if (a === 'delTrack') delTrack(); if (a === 'detect') detect(); if (a === 'lineup') lineUp(); if (a === 'shapeLineUp') shapeLineUp(); if (a === 'calibrate') calibrateColors();
    const o = A.orientDraft || A.labels.cube.orientation;
    if (a === 'secNew' || a === 'secTurns') addSection(a === 'secTurns');
    if (a === 'secDel') delSection();
    if (b.dataset.sec != null) seek(+b.dataset.sec);
    const sc = sectionAt(), so = sc.i < 0 ? o : A.labels.cube.orientation; // a later section: held as at the start (the centers name the faces)
    const setSec = (msg, v) => { snap(msg); if (sc.i < 0) A.labels.cube = { ...A.labels.cube, ...v, orientation: o }; else { const { orientation, ...w } = v; Object.assign(sc.x, w); if (!w.scramble) delete sc.x.scramble; } changed(); drawTimeline(); };
    if (a === 'solved') setSec('Set cube to solved', { state: solved(so), source: 'solved', scramble: null });
    if (a === 'clear') setSec('Reset to centers only', { state: centersOnly(so), source: sc.i < 0 ? 'manual' : 'turns', scramble: null });
    if (a === 'scramble') {
      const s = $('#scr').value.trim();
      try { const st = applyAlg(solved(so), s); setSec('Apply scramble', { state: st, source: 'scramble', scramble: s }); A.scrDraft = null; toast(`Scramble applied with ${orientationText(so)}${sc.i < 0 ? '' : ` to section from frame ${sc.f0}`}.`, 'ok'); }
      catch (err) { toast(err.message, 'error'); }
    }
  }
});
// More tools open or folded (remembered); the 3D view draws once it is visible
$('.ann-side').addEventListener('toggle', e => { if (e.target.id !== 'moreTools') return; moreTools = e.target.open; prefs.set('moreTools', moreTools); if (moreTools) draw3D(); }, true);
$('.ann-side').addEventListener('change', e => {
  if (!A) return;
  if (e.target.dataset.act === 'gap') toggleGap();
  if (e.target.dataset.act === 'autoAccept') toggleAuto(e.target.checked);
  if (e.target.dataset.act === 'evidence' && e.target.checked !== evOn) toggleEvidence();
  if (e.target.dataset.act === 'poseOn' && e.target.checked !== poseOn) togglePose();
  if (e.target.dataset.act === 'previewShow' && A?.preview && e.target.checked !== A.preview.show) togglePreview();
  if (e.target.dataset.act === 'previewMine' && A?.preview && e.target.checked !== A.preview.mine) previewMine();
  if (e.target.dataset.act === 'poseInterp') { poseInterp = e.target.checked; prefs.set('poseInterp', poseInterp); toast(poseInterp ? 'Faces between keyframes follow the 3D pose.' : 'Faces between keyframes move in straight lines.'); changed(); }
  if (e.target.id === 'annotatorName') { prefs.set('annotator', e.target.value.trim().slice(0, 60)); toast(e.target.value.trim() ? `Labels you add or change will name “${e.target.value.trim()}”.` : 'No annotator name will be recorded.'); }
  const k = e.target.dataset.cond, m = e.target.dataset.meta;
  if (k) { (A.meta.conditions = A.meta.conditions || {})[k] = e.target.value || null; saveMeta(); }
  if (m) { A.meta[m] = e.target.value || null; $('#annTitle').textContent = A.meta.name || A.id; saveMeta(); }
});
function paintCell(b) {
  const i = +b.dataset.cell, sc = sectionAt(), st = sc.x.state, here = stateAt(A.cur);
  if (here[i] === A.paint) return;
  if (i % 9 === 4 && sc.i >= 0) return toast('The centers never change (they name the faces): change them at frame 0.');
  if (moveAt(A.cur)) { if (paintRefused !== 'move') toast('A layer is turning on this frame: paint on a frame before or after the move.'); paintRefused = 'move'; return; }
  const ub = unnamedBefore(); if (ub) { if (paintRefused !== 'unnamed') toast(unnamedMsg(ub)); paintRefused = 'unnamed'; return; }
  const done = movesInSection().map(m => m.move).join(' '), now = here.slice(0, i) + A.paint + here.slice(i + 1);
  const next = done ? applyAlg(now, invertAlg(done)) : now, why = !paintForce && paintProblem(st, next); if (why) { if (why !== paintRefused) refusePaint(why); paintRefused = why; return; }
  sc.x.state = next; sc.x.source = 'manual';
  b.style.background = COLORS[A.paint].hex; b.style.color = COLORS[A.paint].ink;
  A.dirty = true; setSave('busy', 'Unsaved'); saveNow(); requestRender(); drawTimeline();
}
let paintForce = false, paintRefused = null; // (Shift while painting the net: paint even if impossible; the last refusal shown)
$('.ann-side').addEventListener('pointerdown', e => { const b = e.target.closest('[data-cell]'); if (!b || !A) return; e.preventDefault(); snap('Paint stickers'); painting = true; paintForce = e.shiftKey; paintRefused = null; paintCell(b); });
$('.ann-side').addEventListener('pointerover', e => { const b = e.target.closest('[data-cell]'); if (b && painting && A) paintCell(b); });
document.addEventListener('pointerup', () => { if (!painting) return; painting = false; if (A?.tab === 'cube') { renderCube(); mountOrient(); } });
