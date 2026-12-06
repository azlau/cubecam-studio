// Demo videos: real solves from the cubed-data-v1 dataset (phone videos of a smart cube, 120 fps, by Manas,
// CC BY-SA 4.0). Two kinds:
// - built in: a short clip served with the app (demo/gtd1s/, made by tools/make_demo.py: 1 MB, VP9 WebM with frame
//   times, so tracking works on it too);
// - from Hugging Face: a whole capture, downloaded when asked for (the original H.264 MP4, 120 fps, ~40 MB).
// Either opens like an opened video file (in try mode, in memory), with the scrambled start as the cube state and the
// cube's true moves, where known, as the recording's reference moves (reference/moves.json, as tools/import_cubed.py
// makes).
import { $, esc, fmtBytes } from './util.js';

export const DATASET = 'cubed-core/cubed-data-v1';
export const LICENSE = 'CC BY-SA 4.0';
export const ATTRIBUTION = 'Manas (https://github.com/KingBobJoeIV)';
const PAGE = `https://huggingface.co/datasets/${DATASET}`;
export const fileUrl = (capture, f) => `${PAGE}/resolve/main/captures/${capture}/${f}`;
const COLOR = { U: 'W', R: 'R', F: 'G', D: 'Y', L: 'O', B: 'B' }; // the dataset's face letters → sticker colors

export const DEMOS = [
  { id: 'clip', local: './demo/gtd1s/', title: 'An 8-second clip',
    about: 'The start of a solve: a scrambled smart cube, then its first 13 moves. Small and quick, served with this app; tracking works on it.',
    bytes: 979045, width: 480, height: 640 },
  { id: 'gtD1s', capture: 'bef12b32179b4409bbb45a032f2fec7a', title: 'A full solve with the true moves',
    about: 'A phone filming a person solving a scrambled smart cube (GAN 12 ui), 48 seconds at 120 fps. The cube logged its 91 moves, and the dataset gives the video frame of each.',
    bytes: 41578864, fps: 120, frames: 5804, width: 1080, height: 1920, cube: 'GAN 12 ui (smart cube)', truth: 'clip_ble_ground_truth.json' },
];

// a file from Hugging Face; onProgress(bytes so far, total)
async function fetchFile(url, { signal, onProgress, type } = {}) {
  const r = await fetch(url, { signal, mode: 'cors' });
  if (!r.ok) throw new Error(`Hugging Face answered ${r.status} for ${url.split('/').pop()}`);
  const total = +r.headers.get('content-length') || 0;
  if (!r.body || !onProgress) return new Blob([await r.arrayBuffer()], { type: type || r.headers.get('content-type') || '' });
  const reader = r.body.getReader(), parts = []; let got = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; onProgress(got, total); }
  if (total && got !== total) throw new Error(`The download stopped early (${fmtBytes(got)} of ${fmtBytes(total)}). Try again.`);
  return new Blob(parts, { type: type || r.headers.get('content-type') || '' });
}

// Downloads a demo: { file (the video, a File), name, fps, cube (labels.cube), reference (reference/moves.json or
// null), source (meta.source), notes }.
export async function fetchDemo(demo, { signal, onProgress } = {}) {
  if (demo.local) return fetchLocal(demo, { signal, onProgress });
  const json = async f => JSON.parse(await (await fetchFile(fileUrl(demo.capture, f), { signal })).text());
  const [scr, truth] = await Promise.all([json('scramble.json'), demo.truth ? json(demo.truth).catch(() => null) : null]);
  const facelets = scr?.initial_state?.facelets;
  if (!/^[URFDLB]{54}$/.test(facelets || '')) throw new Error('The demo’s scramble.json has no start state.');
  const state = [...facelets].map(c => COLOR[c]).join(''), scramble = scr.scramble?.notation || null;
  const blob = await fetchFile(fileUrl(demo.capture, 'video.mp4'), { signal, onProgress, type: 'video/mp4' });
  const moves = (truth?.moves || []).filter(m => Number.isInteger(m.frame) && typeof m.move === 'string')
    .map(m => ({ move: m.move, frame: m.frame, frame_source: `${demo.truth} (reconstruction onset estimate)` }));
  const tag = truth?.tag || demo.id;
  return {
    id: demo.id, file: new File([blob], `${DATASET.split('/')[1]} ${tag}.mp4`, { type: 'video/mp4' }), name: `Demo: cubed-data-v1 ${tag}`, fps: demo.fps,
    cube: { state, source: 'scramble', scramble, orientation: { top: 'W', front: 'G' } },
    reference: moves.length ? { format: 'cubecam-reference-moves', version: 1, source: `${DATASET} capture ${demo.capture} (${tag})`, license: LICENSE, attribution: ATTRIBUTION,
      note: 'True moves from the smart cube’s Bluetooth log. frame: video frame of the move, as the dataset estimates it.',
      start_state: state, scramble, fps: demo.fps, frame_step: 1, offset_ms: null, moves } : null,
    source: { kind: 'dataset', site: 'Hugging Face', url: `${PAGE}/tree/main/captures/${demo.capture}`, dataset: DATASET, capture_id: demo.capture, tag,
      title: `${DATASET} · ${tag}`, channel: ATTRIBUTION.split(' (')[0], license: LICENSE, attribution: ATTRIBUTION,
      original: { width: demo.width, height: demo.height, fps: demo.fps }, added: new Date().toISOString() },
    conditions: { cube: demo.cube, notes: `Demo from ${DATASET}${moves.length ? `: real solve, ${moves.length} true moves in reference/moves.json` : ''}.` },
  };
}

// the built-in clip: demo.json (start state, true moves in the clip's frames, source), frames.json, video.webm
async function fetchLocal(demo, { signal, onProgress }) {
  const get = async (f, o = {}) => { const r = await fetch(demo.local + f, { signal }); if (!r.ok) throw new Error(`${f}: ${r.status}`); return o.blob ? read(r, o) : r.json(); };
  const read = async (r, { type }) => {
    const total = +r.headers.get('content-length') || demo.bytes || 0;
    if (!r.body) return new Blob([await r.arrayBuffer()], { type });
    const reader = r.body.getReader(), parts = []; let got = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; onProgress?.(got, total); }
    return new Blob(parts, { type });
  };
  const [d, frames] = await Promise.all([get('demo.json'), get('frames.json')]);
  const blob = await get('video.webm', { blob: true, type: 'video/webm' }), s = d.source || {};
  return {
    id: demo.id, file: new File([blob], 'video.webm', { type: 'video/webm' }), name: d.name, fps: d.fps, frames,
    cube: { state: d.start_state, source: 'scramble', scramble: d.scramble || null, orientation: { top: 'W', front: 'G' } },
    reference: d.moves?.length ? { format: 'cubecam-reference-moves', version: 1, source: `${s.dataset} capture ${s.capture_id} (${s.tag}), ${s.adapted}`, license: d.license, attribution: d.attribution,
      note: d.moves_note, start_state: d.start_state, scramble: d.scramble || null, fps: d.fps, frame_step: 1, offset_ms: null, moves: d.moves } : null,
    source: { kind: 'dataset', site: 'Hugging Face', url: s.url, dataset: s.dataset, capture_id: s.capture_id, tag: `${s.tag} (first 8 s)`, title: `${s.dataset} · ${s.tag}`,
      channel: (d.attribution || '').split(' (')[0], license: d.license, attribution: d.attribution, original: s.original, adapted: s.adapted, added: new Date().toISOString() },
    conditions: { cube: d.cube, notes: `${d.about} ${d.moves?.length || 0} true moves in reference/moves.json.` },
  };
}

// The "Load a demo video" dialog. open(demo download) opens it in the app.
export function demoDialog({ open, folder = false }) {
  // in a dataset folder only the built-in clip (WebM with frame times, like the folder's recordings); it is added there
  const list = folder ? DEMOS.filter(x => x.local) : DEMOS;
  const d = document.createElement('dialog'); d.className = 'wide demo-dlg';
  d.innerHTML = `<h3>Load a demo video</h3>
    <p class="mut sm">Real solves from the <a href="${PAGE}" target="_blank" rel="noopener">cubed-data-v1</a> dataset on Hugging Face, by ${esc(ATTRIBUTION.split(' (')[0])}, shared under ${LICENSE}. ${folder ? 'The demo is added to your dataset folder as a recording: labels made on it are saved there. (The whole 42 MB solve can be opened in try mode.)' : 'The demo opens in try mode; labels on it are kept in this browser.'}</p>
    <div class="demo-list">${list.map((x, i) => `<div class="demo-item card"><div><b>${esc(x.title)}</b> <span class="mut sm">${esc(x.id)}</span>
      <p class="mut sm">${esc(x.about)}</p><p class="mut sm">${x.width}×${x.height} · ${fmtBytes(x.bytes)}${x.local ? '' : ' download from Hugging Face'}</p></div>
      <button class="btn ${i ? '' : 'primary'}" data-demo="${esc(x.id)}" ${i ? '' : 'autofocus'}>Load</button></div>`).join('')}</div>
    <div class="demo-prog" hidden><progress max="1" value="0"></progress><span class="mut sm" data-st></span></div>
    <p class="mut sm">Labels made on it are adapted material: share them under ${LICENSE}, crediting ${esc(ATTRIBUTION)}.</p>
    <div class="dlg-actions"><button class="btn" data-close>Close</button></div>`;
  document.body.append(d);
  let ctl = null;
  const close = () => { ctl?.abort(); d.close(); d.remove(); };
  d.addEventListener('cancel', e => { e.preventDefault(); close(); });
  d.querySelector('[data-close]').onclick = close;
  const st = d.querySelector('[data-st]'), bar = d.querySelector('progress');
  d.querySelectorAll('[data-demo]').forEach(b => b.onclick = async () => {
    const demo = DEMOS.find(x => x.id === b.dataset.demo);
    ctl = new AbortController();
    d.querySelectorAll('[data-demo]').forEach(x => { x.disabled = true; });
    d.querySelector('.demo-prog').hidden = false; d.querySelector('[data-close]').textContent = 'Cancel';
    st.textContent = demo.local ? 'Loading…' : 'Connecting to Hugging Face…'; bar.removeAttribute('value');
    try {
      const got = await fetchDemo(demo, { signal: ctl.signal, onProgress: (n, t) => { t ||= demo.bytes; bar.value = n / t; st.textContent = `${demo.local ? 'Loading' : 'Downloading'} the video: ${fmtBytes(n)} of ${fmtBytes(t)}`; } });
      st.textContent = 'Opening…'; ctl = null;
      close(); await open(got);
    } catch (e) {
      if (e.name === 'AbortError') return;
      st.textContent = `Could not load the demo: ${e.message === 'Failed to fetch' ? `${demo.local ? 'the app’s server' : 'Hugging Face'} could not be reached. Are you online?` : e.message}`;
      d.querySelectorAll('[data-demo]').forEach(x => { x.disabled = false; }); d.querySelector('[data-close]').textContent = 'Close'; bar.value = 0; ctl = null;
    }
  });
  d.showModal();
  return d;
}
