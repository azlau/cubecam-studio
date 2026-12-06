// Demo videos: real solves from the cubed-data-v1 dataset on Hugging Face (phone videos of a smart cube, 120 fps,
// CC BY-SA 4.0), downloaded when asked for. Nothing of the dataset is in this app's code or repository: the video and
// its data come from Hugging Face each time, and open like an opened video file (in try mode, in memory). The cube
// state is set to the scrambled start from the dataset, and where the dataset knows the video frame of each of the
// cube's moves, they come along as the recording's true moves (reference/moves.json, as tools/import_cubed.py makes).
import { $, esc, fmtBytes } from './util.js';

export const DATASET = 'cubed-core/cubed-data-v1';
export const LICENSE = 'CC BY-SA 4.0';
export const ATTRIBUTION = 'Manas (https://github.com/KingBobJoeIV)';
const PAGE = `https://huggingface.co/datasets/${DATASET}`;
export const fileUrl = (capture, f) => `${PAGE}/resolve/main/captures/${capture}/${f}`;
const COLOR = { U: 'W', R: 'R', F: 'G', D: 'Y', L: 'O', B: 'B' }; // the dataset's face letters → sticker colors

export const DEMOS = [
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
    file: new File([blob], `${DATASET.split('/')[1]} ${tag}.mp4`, { type: 'video/mp4' }), name: `Demo: cubed-data-v1 ${tag}`, fps: demo.fps,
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

// The "Load a demo video" dialog. open(demo download) opens it in the app.
export function demoDialog({ open }) {
  const d = document.createElement('dialog'); d.className = 'wide demo-dlg';
  d.innerHTML = `<h3>Load a demo video</h3>
    <p class="mut sm">Real solves from the <a href="${PAGE}" target="_blank" rel="noopener">cubed-data-v1</a> dataset on Hugging Face, by ${esc(ATTRIBUTION.split(' (')[0])}, shared under ${LICENSE}. The video is downloaded from Hugging Face now; it opens in try mode and is not saved.</p>
    <div class="demo-list">${DEMOS.map(x => `<div class="demo-item card"><div><b>${esc(x.title)}</b> <span class="mut sm">${esc(x.id)}</span>
      <p class="mut sm">${esc(x.about)}</p><p class="mut sm">${x.width}×${x.height} · ${fmtBytes(x.bytes)} download</p></div>
      <button class="btn primary" data-demo="${esc(x.id)}" autofocus>Load</button></div>`).join('')}</div>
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
    st.textContent = 'Connecting to Hugging Face…'; bar.removeAttribute('value');
    try {
      const got = await fetchDemo(demo, { signal: ctl.signal, onProgress: (n, t) => { t ||= demo.bytes; bar.value = n / t; st.textContent = `Downloading the video: ${fmtBytes(n)} of ${fmtBytes(t)}`; } });
      st.textContent = 'Opening…'; ctl = null;
      close(); await open(got);
    } catch (e) {
      if (e.name === 'AbortError') return;
      st.textContent = `Could not load the demo: ${e.message === 'Failed to fetch' ? 'Hugging Face could not be reached. Are you online?' : e.message}`;
      d.querySelectorAll('[data-demo]').forEach(x => { x.disabled = false; }); d.querySelector('[data-close]').textContent = 'Close'; bar.value = 0; ctl = null;
    }
  });
  d.showModal();
  return d;
}
