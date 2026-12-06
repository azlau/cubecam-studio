#!/usr/bin/env node
// Runs the tracker benchmark (js/bench.js, the same code as "Test the tracker" in the app) on recordings in a dataset
// folder, in headless Chromium, and writes one JSON report per recording plus a combined summary.
//
//   node tools/bench_tracker.cjs <dataset folder> [--rec <id>]... [--out <dir>] [--tracker '{"minNcc":0.6}'] [--ahead 4]
//
// Needs Node and Playwright (npm i -g playwright, or run from a folder where it is installed). Only recordings with
// at least two hand-placed keyframes of a face in one visible stretch are measured. Nothing leaves your computer.
const http = require('http'), fs = require('fs'), path = require('path');
let chromium; try { ({ chromium } = require('playwright')); } catch { console.error('Playwright is needed: npm i playwright'); process.exit(2); }

const args = process.argv.slice(2), opt = { rec: [] }; let ds = null;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--rec') opt.rec.push(args[++i]); else if (a === '--out') opt.out = args[++i];
  else if (a === '--tracker') opt.tracker = JSON.parse(args[++i]); else if (a === '--ahead') opt.ahead = +args[++i];
  else if (a === '--max-width') opt.maxWidth = +args[++i]; else if (a === '-h' || a === '--help') { console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 8).join('\n')); process.exit(0); }
  else ds = a;
}
if (!ds) { console.error('Usage: node tools/bench_tracker.cjs <dataset folder> [--rec id] [--out dir] [--tracker json] [--ahead n]'); process.exit(2); }
const ROOT = path.join(__dirname, '..'), REC = fs.existsSync(path.join(ds, 'recordings')) ? path.join(ds, 'recordings') : ds;
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.webm': 'video/webm' };

const server = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const f = u.startsWith('/__rec/') ? path.join(REC, u.slice(7)) : u === '/' ? null : path.join(ROOT, u);
  if (!f || !f.startsWith(u.startsWith('/__rec/') ? REC : ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(u === '/' ? 200 : 404, { 'content-type': 'text/html' }); return res.end(u === '/' ? '<!doctype html><title>bench</title>' : ''); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const ids = (opt.rec.length ? opt.rec : fs.readdirSync(REC)).filter(id => fs.existsSync(path.join(REC, id, 'meta.json')) && fs.existsSync(path.join(REC, id, 'labels.json')));
  const outDir = opt.out || path.join(process.cwd(), 'tracker-bench-' + new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '_'));
  fs.mkdirSync(outDir, { recursive: true });
  const b = await chromium.launch(), p = await b.newPage();
  p.on('pageerror', e => console.error('page error:', e.message));
  await p.goto(base + '/');
  const all = [];
  for (const id of ids) {
    const rep = await p.evaluate(async ({ id, opt }) => {
      const { benchmark, stretches } = await import('/js/bench.js');
      const get = async n => { const r = await fetch(`/__rec/${encodeURIComponent(id)}/${n}`); return r.ok ? r : null; };
      const labels = await (await get('labels.json')).json();
      if (!(labels.tracks || []).some(t => stretches(t).length)) return null;
      const meta = await (await get('meta.json')).json(), fr = await get('frames.json');
      let frames = fr ? (await fr.json()).timestamps_us : null;
      if (!frames) { const fps = meta.video?.fps_nominal || 30, n = meta.video?.frames || 0; frames = Array.from({ length: n }, (_, i) => Math.round(i * 1e6 / fps)); }
      const file = new File([await (await get('video.webm')).blob()], 'video.webm');
      return benchmark({ file, frames, labels, meta: { ...meta, id } }, null, { includeName: true, appVersion: 'bench_tracker', ahead: opt.ahead, tracker: opt.tracker, maxWidth: opt.maxWidth });
    }, { id, opt });
    if (!rep) { console.log(`${id}: skipped (no face with two hand keyframes in one stretch)`); continue; }
    fs.writeFileSync(path.join(outDir, `${id}.json`), JSON.stringify(rep, null, 1));
    const s = rep.summary;
    console.log(`${id}: median ${s.tracker_median} px (interpolation ${s.interp_median} px), better on ${s.better_than_interp == null ? '–' : Math.round(s.better_than_interp * 100) + '%'}, ${s.reached}/${s.truth_frames} reached, ${s.stopped_early} stopped early, ${rep.timing.ms_per_frame} ms/frame`);
    all.push({ id, rep });
  }
  // combined summary over all recordings
  if (all.length) {
    const { summarize, summaryText } = await import(path.join(ROOT, 'js', 'bench.js'));
    const rows = all.flatMap(x => x.rep.rows), runs = all.flatMap(x => x.rep.runs);
    const comb = { format: 'cubecam-tracker-bench-summary', created: new Date().toISOString(), recordings: all.map(x => x.id), options: all[0].rep.options, summary: summarize(rows, runs),
      timing: { ms_per_frame: Math.round(all.reduce((s, x) => s + x.rep.timing.ms_per_frame * x.rep.timing.frames, 0) / Math.max(1, all.reduce((s, x) => s + x.rep.timing.frames, 0)) * 100) / 100, frames: all.reduce((s, x) => s + x.rep.timing.frames, 0) } };
    fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(comb, null, 1));
    console.log('\n' + summaryText({ ...comb, complete: true, label: `${all.length} recording${all.length > 1 ? 's' : ''}`, recording: { video: {} } }));
  }
  console.log(`\nReports: ${outDir}`);
  await b.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
