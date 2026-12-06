// Import recordings from another dataset folder, e.g. one recorded or labeled on a laptop while offline.
// New recordings are copied in. Recordings already here are compared file by file: identical ones are skipped,
// files missing here are added, and when labels or details differ the person chooses which copy to keep.
// A replaced labels.json is kept next to the new one as labels.before-import-<time>.json.
import { $, esc, fmtBytes, fmtDate, stamp } from './util.js';
import { store } from './store.js';

const COMPARED = ['labels.json', 'meta.json', 'frames.json', 'video.webm'];

async function files(dir) { // the recording's files, and those in its reference/ folder as 'reference/<name>'
  const out = new Map();
  for await (const [name, h] of dir.entries()) {
    if (h.kind === 'file') out.set(name, h);
    else if (name === 'reference') for await (const [n, g] of h.entries()) if (g.kind === 'file') out.set(`reference/${n}`, g);
  }
  return out;
}
async function at(dir, path, create = false) { // [folder, file name] for a path like 'reference/moves.json'
  const parts = path.split('/'), name = parts.pop();
  for (const p of parts) dir = await dir.getDirectoryHandle(p, { create });
  return [dir, name];
}
const isRecording = async dir => { try { await dir.getFileHandle('meta.json'); return true; } catch { return false; } };

// The chosen folder may be a dataset folder, its recordings/ folder, or a single recording folder.
async function sources(src) {
  if (await isRecording(src)) return [[src.name, src]];
  let base = src;
  try { base = await src.getDirectoryHandle('recordings'); } catch { /* the recordings folder itself */ }
  const out = [];
  for await (const [name, h] of base.entries()) if (h.kind === 'directory' && await isRecording(h)) out.push([name, h]);
  return out.sort((a, b) => a[0].localeCompare(b[0]));
}

async function sameFile(a, b) {
  const [fa, fb] = await Promise.all([a.getFile(), b.getFile()]);
  if (fa.size !== fb.size) return false;
  if (fa.size > 8e6) return true; // video: same id and same size is the same recording
  return (await fa.text()) === (await fb.text());
}
const labelInfo = async h => {
  try {
    const l = JSON.parse(await (await h.getFile()).text()), ks = (l.tracks || []).flatMap(t => t.keyframes || []);
    return { updated: l.updated || null, faces: new Set((l.tracks || []).filter(t => t.keyframes?.length).map(t => t.face)).size, keys: ks.length };
  } catch { return null; }
};

export async function scanImport(src) {
  if (await src.isSameEntry(store.root) || await src.isSameEntry(store.rec)) throw new Error('That is the dataset folder that is open now. Choose the other folder to import from.');
  const plan = [];
  for (const [id, dir] of await sources(src)) {
    const sf = await files(dir), meta = await store.readJSON(dir, 'meta.json'), size = [...sf.values()].length ? (await Promise.all([...sf.values()].map(h => h.getFile()))).reduce((s, f) => s + f.size, 0) : 0;
    let mine = null; try { mine = await store.rec.getDirectoryHandle(id); } catch { /* new */ }
    const item = { id, dir, name: meta?.name || id, created: meta?.created, size, add: [], differ: [] };
    if (!mine) { item.kind = 'new'; item.add = [...sf.keys()]; plan.push(item); continue; }
    const mf = await files(mine); item.mine = mine;
    for (const [name, h] of sf) {
      if (!mf.has(name)) { if (!name.startsWith('labels.before-import')) item.add.push(name); continue; }
      if (COMPARED.includes(name) && !await sameFile(h, mf.get(name))) item.differ.push(name);
    }
    if (item.differ.includes('video.webm') || item.differ.includes('frames.json')) item.kind = 'clash'; // same name, different video
    else if (item.differ.length) {
      item.kind = 'changed';
      if (item.differ.includes('labels.json')) { item.theirs = await labelInfo(sf.get('labels.json')); item.ours = await labelInfo(mf.get('labels.json')); }
    } else item.kind = item.add.length ? 'fill' : 'same';
    plan.push(item);
  }
  return plan;
}

async function copyFile(fromDir, name, toDir, toName = name) {
  const [fd, fn] = await at(fromDir, name), [td, tn] = await at(toDir, toName, true);
  const f = await (await fd.getFileHandle(fn)).getFile();
  const w = await (await td.getFileHandle(tn, { create: true })).createWritable();
  await f.stream().pipeTo(w); // closes (commits) the file
  return f.size;
}

// choices: id -> 'theirs' for changed recordings whose imported copy should replace this one
export async function runImport(plan, choices = {}, progress = () => {}) {
  const res = { copied: 0, filled: 0, replaced: 0, kept: 0, same: 0, clash: 0, bytes: 0, errors: [] };
  const total = plan.reduce((s, p) => s + (p.kind === 'new' ? p.size : 0), 0); let done = 0;
  for (const p of plan) {
    try {
      if (p.kind === 'new') {
        const d = await store.rec.getDirectoryHandle(p.id, { create: true });
        try {
          // meta.json last: a folder only shows up in the library once it is complete
          for (const n of p.add.filter(n => n !== 'meta.json').concat('meta.json')) { progress(p, done, total); done += await copyFile(p.dir, n, d); }
        } catch (e) { await store.rec.removeEntry(p.id, { recursive: true }).catch(() => {}); throw e; }
        res.copied++;
      } else if (p.kind === 'clash') res.clash++;
      else {
        for (const n of p.add) res.bytes += await copyFile(p.dir, n, p.mine);
        if (p.add.length) res.filled++;
        if (p.kind === 'changed') {
          if (choices[p.id] === 'theirs') {
            for (const n of p.differ) {
              if (n === 'labels.json') await copyFile(p.mine, n, p.mine, `labels.before-import-${stamp()}.json`);
              await copyFile(p.dir, n, p.mine);
            }
            res.replaced++;
          } else res.kept++;
        } else if (p.kind === 'same') res.same++;
      }
    } catch (e) { res.errors.push(`${p.name}: ${e.message}`); }
  }
  res.bytes += done;
  return res;
}

/* ---------------- dialog ---------------- */
const labelsText = i => !i ? 'no labels' : `${i.faces} face${i.faces === 1 ? '' : 's'}, ${i.keys} keyframe${i.keys === 1 ? '' : 's'}${i.updated ? `, saved ${fmtDate(i.updated)}` : ''}`;

// Opens the review dialog for `src`; resolves with the result once the import finished (null if cancelled).
export async function importFrom(src) {
  const d = $('#dlg');
  const plan = await scanImport(src);
  const by = k => plan.filter(p => p.kind === k);
  const nw = by('new'), ch = by('changed'), fill = by('fill'), same = by('same'), clash = by('clash');
  if (!plan.length) throw new Error(`No recordings found in “${src.name}”. Choose a dataset folder, its recordings folder, or one recording folder.`);
  const newer = p => p.theirs?.updated && (!p.ours?.updated || p.theirs.updated > p.ours.updated);
  d.className = 'wide';
  d.innerHTML = `<form method="dialog" class="imp"><h3>Import from “${esc(src.name)}”</h3>
    <ul class="imp-sum">
      ${nw.length ? `<li><b>${nw.length} new</b> recording${nw.length > 1 ? 's' : ''} will be copied (${fmtBytes(nw.reduce((s, p) => s + p.size, 0))}): ${nw.map(p => esc(p.name)).join(', ')}</li>` : ''}
      ${fill.length ? `<li><b>${fill.length}</b> recording${fill.length > 1 ? 's' : ''} already here will get files that are missing here.</li>` : ''}
      ${same.length ? `<li><b>${same.length}</b> already here and identical: skipped.</li>` : ''}
      ${clash.length ? `<li class="bad"><b>${clash.length}</b> ha${clash.length > 1 ? 've' : 's'} the same folder name as a recording here but a different video, so ${clash.length > 1 ? 'they are' : 'it is'} skipped: ${clash.map(p => esc(p.id)).join(', ')}. Rename the folder to import it.</li>` : ''}
    </ul>
    ${ch.length ? `<h4>Changed in both places</h4><p class="mut sm">These recordings are here already, but their labels or details differ. Choose which copy to keep. A replaced labels file is saved next to the new one as a backup.</p>
      <div class="imp-ch">${ch.map(p => `<fieldset><legend>${esc(p.name)} <span class="mut sm">${esc(p.id)}</span></legend>
        <label><input type="radio" name="c-${esc(p.id)}" value="ours" ${newer(p) ? '' : 'checked'}> Keep this dataset's copy <span class="mut sm">(${p.differ.includes('labels.json') ? labelsText(p.ours) : 'details differ'})</span></label>
        <label><input type="radio" name="c-${esc(p.id)}" value="theirs" ${newer(p) ? 'checked' : ''}> Use the imported copy <span class="mut sm">(${p.differ.includes('labels.json') ? labelsText(p.theirs) : 'details differ'})${newer(p) ? ' · newer' : ''}</span></label>
      </fieldset>`).join('')}</div>` : ''}
    <p class="imp-prog mut sm" id="impProg" hidden></p>
    <div class="dlg-actions"><button value="cancel" class="btn">Cancel</button><button value="ok" class="btn primary" id="impGo" ${nw.length + ch.length + fill.length ? '' : 'disabled'}>Import</button></div></form>`;
  d.showModal();
  return new Promise(res => {
    d.onclose = () => { d.className = ''; res(null); };
    $('#impGo').onclick = async e => {
      e.preventDefault();
      const choices = Object.fromEntries(ch.map(p => [p.id, d.querySelector(`input[name="c-${CSS.escape(p.id)}"]:checked`)?.value]));
      d.querySelectorAll('button, input').forEach(x => { x.disabled = true; });
      const pr = $('#impProg'); pr.hidden = false;
      d.oncancel = ev => ev.preventDefault(); // do not close half way through a copy
      const r = await runImport(plan, choices, (p, done, total) => { pr.textContent = `Copying ${p.name}… ${fmtBytes(done)} of ${fmtBytes(total)}`; });
      d.oncancel = null; d.onclose = null; d.close(); d.className = ''; res(r);
    };
  });
}

export function importSummary(r) {
  const parts = [r.copied && `${r.copied} recording${r.copied > 1 ? 's' : ''} copied`, r.replaced && `${r.replaced} replaced with the imported copy`, r.kept && `${r.kept} kept as they were`, r.filled && `${r.filled} completed with missing files`, r.same && `${r.same} already identical`, r.clash && `${r.clash} skipped (different video under the same name)`].filter(Boolean);
  return `Import finished: ${parts.join(', ') || 'nothing to do'}.${r.errors.length ? ` Problems: ${r.errors.join('; ')}` : ''}`;
}
