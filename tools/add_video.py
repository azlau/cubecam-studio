#!/usr/bin/env python3
"""Add a video clip to a CubeCam dataset folder as a recording that can be annotated.

The source can be a YouTube (or other yt-dlp supported) URL, or a video file on disk. Only the chosen time range is
kept. The clip is converted to the format the app records in (VP9 WebM, one keyframe per second, no audio), and the
recording folder gets frames.json (exact frame times), meta.json (with where the clip came from) and an empty
labels.json, so it shows up in the Library like any recording.

    python3 add_video.py "https://www.youtube.com/watch?v=..." --start 1:23 --end 1:45 --dataset ~/CubeCam
    python3 add_video.py solve.mp4 --start 10 --end 25 --name "OH solve" --dataset ~/CubeCam

Needs ffmpeg and ffprobe; for URLs also yt-dlp (pip install yt-dlp). Only add videos you are allowed to use: your own,
ones under a licence that permits it (e.g. Creative Commons), or with the owner's permission. YouTube's terms do not
allow downloading other people's videos without permission. The source URL, channel and licence are kept in
meta.json so the dataset records where each clip came from.
"""
import argparse, datetime, glob, json, os, re, shutil, subprocess, sys, tempfile

def parse_time(s):
    if s is None: return None
    parts = str(s).strip().split(':')
    try:
        v = 0.0
        for p in parts: v = v * 60 + float(p)
        return v
    except ValueError:
        sys.exit(f'Could not read the time "{s}". Use seconds (83.5) or m:ss / h:mm:ss (1:23.5).')

def slug(s):
    s = re.sub(r'[^a-z0-9]+', '-', (s or '').lower()).strip('-')
    return s[:40].strip('-')

def run(cmd, **kw):
    r = subprocess.run(cmd, capture_output=True, text=True, **kw)
    if r.returncode:
        sys.exit(f'Command failed: {" ".join(cmd[:3])} …\n{(r.stderr or r.stdout).strip()[-2000:]}')
    return r.stdout

def need(tool):
    if not shutil.which(tool): sys.exit(f'{tool} was not found. Install ffmpeg (which includes ffprobe) first.')

def ytdlp_cmd():
    if os.environ.get('CUBECAM_YTDLP'): return os.environ['CUBECAM_YTDLP'].split()  # for tests
    try:
        import yt_dlp  # noqa: F401
        return [sys.executable, '-m', 'yt_dlp']
    except ImportError:
        pass
    if shutil.which('yt-dlp'): return ['yt-dlp']
    sys.exit('yt-dlp is needed to download from a URL: pip install yt-dlp (or download the clip yourself and pass the file).')

def recordings_dir(dataset, create):
    d = os.path.abspath(os.path.expanduser(dataset))
    if os.path.basename(d) == 'recordings' and os.path.isdir(d): return d
    rec = os.path.join(d, 'recordings')
    if os.path.isdir(rec): return rec
    if create or (os.path.isdir(d) and not os.listdir(d)) or not os.path.exists(d):
        os.makedirs(rec, exist_ok=True); return rec
    sys.exit(f'{d} does not look like a CubeCam dataset folder (it has no "recordings" folder). '
             'Pass the folder you chose in the app, or add --create to make it one.')

def download(url, start, end, max_h, tmp):
    """Downloads only the time range (yt-dlp cuts it with ffmpeg). Returns (file, info)."""
    out = os.path.join(tmp, 'src.%(ext)s')
    cmd = ytdlp_cmd() + ['--no-playlist', '--no-progress', '--dump-single-json', '--no-simulate',
                         '-f', f'bv*[height<={max_h}][vcodec!=none]/bv*/b', '-o', out]
    if start is not None or end is not None:
        cmd += ['--download-sections', f'*{start or 0}-{end if end is not None else "inf"}', '--force-keyframes-at-cuts']
    info = json.loads(run(cmd + [url]).strip().splitlines()[-1])
    files = [f for f in glob.glob(os.path.join(tmp, 'src.*')) if not f.endswith(('.part', '.json'))]
    if not files: sys.exit('yt-dlp finished but no video file was written.')
    return files[0], info

def probe_frames(path):
    out = run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=pts_time,best_effort_timestamp_time',
               '-of', 'json', path])
    ts = []
    for fr in json.loads(out).get('frames', []):
        t = fr.get('pts_time', fr.get('best_effort_timestamp_time'))
        if t not in (None, 'N/A'): ts.append(float(t))
    if not ts: sys.exit('The converted clip has no video frames (is the time range inside the video?).')
    t0 = ts[0]
    return [round((t - t0) * 1e6) for t in ts]

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('source', help='YouTube (or other) URL, or a video file')
    ap.add_argument('--dataset', required=True, help='the dataset folder chosen in the app (or its recordings folder)')
    ap.add_argument('--start', help='start of the clip: seconds or m:ss (default: beginning)')
    ap.add_argument('--end', help='end of the clip: seconds or m:ss (default: end of the video)')
    ap.add_argument('--name', help='name shown in the Library (default: the video title)')
    ap.add_argument('--max-height', type=int, default=1080, help='scale down taller videos to this height (default 1080)')
    ap.add_argument('--crf', type=int, default=30, help='VP9 quality, lower is better and bigger (default 30)')
    ap.add_argument('--license', help='licence of the video, if known (YouTube videos: taken from the page)')
    ap.add_argument('--notes', help='notes stored with the recording')
    ap.add_argument('--create', action='store_true', help='make --dataset a dataset folder if it is not one yet')
    a = ap.parse_args()
    need('ffmpeg'); need('ffprobe')
    start, end = parse_time(a.start), parse_time(a.end)
    if start is not None and end is not None and end <= start: sys.exit('--end must be after --start.')
    rec = recordings_dir(a.dataset, a.create)
    is_url = re.match(r'^[a-z]+://', a.source, re.I) is not None
    with tempfile.TemporaryDirectory(prefix='cubecam-') as tmp:
        info, cut = {}, []
        if is_url:
            print('Downloading the clip…', file=sys.stderr)
            src, info = download(a.source, start, end, a.max_height, tmp)
            # yt-dlp already cut the range, but a little slack can remain at the start: trim to the exact length
            if end is not None: cut = ['-t', f'{end - (start or 0):.3f}']
        else:
            src = os.path.expanduser(a.source)
            if not os.path.isfile(src): sys.exit(f'No such file: {src}')
            if start is not None: cut += ['-ss', f'{start:.3f}']
            if end is not None: cut += ['-to', f'{end:.3f}']
        fps_s = run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=avg_frame_rate,r_frame_rate',
                     '-of', 'json', src])
        st = json.loads(fps_s)['streams'][0]
        def rate(r):
            n, _, d = (r or '0/1').partition('/'); return float(n) / float(d or 1) if float(d or 1) else 0
        fps = rate(st.get('avg_frame_rate')) or rate(st.get('r_frame_rate')) or 30
        out = os.path.join(tmp, 'video.webm')
        print('Converting to VP9 WebM…', file=sys.stderr)
        # -ss/-to after -i: frame-exact cut. Keyframe every second, like the app's recordings, so seeking stays fast.
        run(['ffmpeg', '-v', 'error', '-y', '-i', src, *cut, '-map', '0:v:0', '-an', '-sn',
             '-vf', f"scale=-2:'min({a.max_height},ih)':flags=lanczos,format=yuv420p", '-fps_mode', 'passthrough',
             '-c:v', 'libvpx-vp9', '-crf', str(a.crf), '-b:v', '0', '-g', str(max(1, round(fps))), '-row-mt', '1',
             '-deadline', 'good', '-cpu-used', '4', out])
        ts = probe_frames(out)
        dims = json.loads(run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
                               '-of', 'json', out]))['streams'][0]
        now = datetime.datetime.now()
        title = info.get('title') or os.path.splitext(os.path.basename(src if not is_url else a.source))[0]
        name = a.name or title
        rid = now.strftime('%Y%m%d_%H%M%S') + ('_' + slug(name) if slug(name) else '')
        d = os.path.join(rec, rid)
        os.makedirs(d)
        shutil.move(out, os.path.join(d, 'video.webm'))
        size = os.path.getsize(os.path.join(d, 'video.webm'))
        dur = (ts[-1] + 1e6 / fps) / 1e6 if ts else 0
        bitrate = round(size * 8 / dur) if dur else 0
        source = {
            'kind': 'url' if is_url else 'file',
            'url': info.get('webpage_url') or (a.source if is_url else None),
            'site': info.get('extractor_key') or None,
            'video_id': info.get('id') or None,
            'title': info.get('title') or (None if is_url else os.path.basename(src)),
            'channel': info.get('channel') or info.get('uploader') or None,
            'license': a.license or info.get('license') or None,
            'start_s': start, 'end_s': end,
            'original': {'width': info.get('width'), 'height': info.get('height'), 'fps': info.get('fps') or round(fps, 3)},
            'added': now.astimezone().isoformat(timespec='seconds'),
        }
        meta = {
            'format': 'cubecam-recording', 'version': 1, 'id': rid, 'name': name, 'created': now.astimezone().isoformat(timespec='seconds'),
            'app': 'add_video.py',
            'video': {'width': dims['width'], 'height': dims['height'], 'fps_nominal': round(fps, 3), 'frames': len(ts),
                      'dropped_frames': 0, 'duration_s': round(dur, 3), 'size_bytes': size,
                      'encoder': {'codec': 'vp09.00.10.08', 'container': 'webm', 'bitrate': bitrate, 'keyframe_interval_s': 1, 'audio': None}},
            'camera': {'label': f"{source['site'] or 'Video'}: {source['channel']}" if source['channel'] else ('Video file' if not is_url else 'Downloaded video')},
            'conditions': {'lighting': None, 'light_direction': None, 'location': None, 'background': [], 'cube': None, 'notes': a.notes or None},
            'source': source,
        }
        try:  # preview image for the Library, from the middle of the clip
            run(['ffmpeg', '-v', 'error', '-y', '-ss', f'{dur / 2:.3f}', '-i', os.path.join(d, 'video.webm'), '-frames:v', '1',
                 '-vf', 'scale=480:-2', '-q:v', '4', os.path.join(d, 'thumb.jpg')])
        except SystemExit:
            pass  # the thumbnail is optional
        with open(os.path.join(d, 'frames.json'), 'w') as f:
            json.dump({'format': 'cubecam-frames', 'version': 1, 'count': len(ts), 'timestamps_us': ts}, f)
        with open(os.path.join(d, 'labels.json'), 'w') as f:
            json.dump({'format': 'cubecam-labels', 'version': 1, 'recording': rid, 'updated': now.astimezone().isoformat(timespec='seconds'),
                       'cube': {'state': None, 'source': 'manual', 'scramble': None}, 'tracks': []}, f, indent=1)
        with open(os.path.join(d, 'meta.json'), 'w') as f:  # last: the Library only lists complete folders
            json.dump(meta, f, indent=1)
    print(f'Added "{name}": {len(ts)} frames, {dims["width"]}×{dims["height"]}, {dur:.1f} s, {size / 1e6:.1f} MB')
    print(d)
    print('Open the Library in CubeCam Studio (or reload it) to annotate it.', file=sys.stderr)

if __name__ == '__main__':
    main()
