#!/usr/bin/env python3
"""Tests tools/add_video.py: a clip from a local file, and from a URL through a stand-in for yt-dlp (no network)."""
import json, os, subprocess, sys, tempfile
HERE = os.path.dirname(os.path.abspath(__file__)); TOOL = os.path.join(HERE, '..', 'tools', 'add_video.py')
SRC = os.path.join(HERE, 'fixtures', 'test.webm')  # 180 frames at 30 fps, 640x360
fails = 0
def check(c, m):
    global fails; print(('ok   ' if c else 'FAIL ') + m); fails += not c
def add(*args, env=None):
    r = subprocess.run([sys.executable, TOOL, *args], capture_output=True, text=True, env={**os.environ, **(env or {})})
    return r.returncode, r.stdout.strip().splitlines()[-1] if r.stdout.strip() else '', r.stderr
with tempfile.TemporaryDirectory() as tmp:
    ds = os.path.join(tmp, 'dataset'); os.makedirs(os.path.join(ds, 'recordings'))
    # local file, 1.0 s to 3.0 s
    code, d, err = add(SRC, '--dataset', ds, '--start', '1', '--end', '0:03', '--name', 'Clip from file')
    check(code == 0 and os.path.isdir(d), f'local file clip added ({err.strip()[-200:] if code else os.path.basename(d)})')
    if code == 0:
        meta, fr, lab = (json.load(open(os.path.join(d, n))) for n in ('meta.json', 'frames.json', 'labels.json'))
        ts = fr['timestamps_us']
        check(fr['count'] == len(ts) == 60 and ts[0] == 0 and all(33000 <= b - a <= 34000 for a, b in zip(ts, ts[1:])), f'frames.json: {len(ts)} frames from 0 µs at 30 fps (WebM stores whole ms)')
        check(meta['video']['width'] == 640 and meta['video']['frames'] == 60 and meta['source']['kind'] == 'file' and meta['source']['start_s'] == 1.0, 'meta.json: size, frame count and source range')
        check(os.path.getsize(os.path.join(d, 'thumb.jpg')) > 1000 and lab['tracks'] == [] and lab['recording'] == meta['id'] == os.path.basename(d), 'labels.json is empty and matches the folder; thumbnail written')
        codec = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', os.path.join(d, 'video.webm')], capture_output=True, text=True).stdout.strip()
        check(codec == 'vp9', f'video is VP9 WebM ({codec})')
    # URL through a fake yt-dlp that "downloads" the fixture and prints info JSON like yt-dlp --dump-single-json
    fake = os.path.join(tmp, 'fake_ytdlp.py')
    open(fake, 'w').write(f'''import json, shutil, sys
a = sys.argv[1:]; out = a[a.index('-o') + 1].replace('%(ext)s', 'webm'); sec = a[a.index('--download-sections') + 1]
assert sec == '*2.0-4.5', sec
import subprocess; subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', '2', '-to', '4.6', '-i', {SRC!r}, '-c', 'copy', out], check=True)
print(json.dumps({{"id": "abc123", "title": "Fast solve", "channel": "Some Cuber", "webpage_url": "https://www.youtube.com/watch?v=abc123", "extractor_key": "Youtube", "license": "Creative Commons Attribution license (reuse allowed)", "width": 640, "height": 360, "fps": 30}}))
''')
    code, d, err = add('https://www.youtube.com/watch?v=abc123', '--dataset', ds, '--start', '2', '--end', '4.5', env={'CUBECAM_YTDLP': f'{sys.executable} {fake}'})
    check(code == 0, f'URL clip added via yt-dlp ({err.strip()[-300:] if code else os.path.basename(d)})')
    if code == 0:
        meta, fr = (json.load(open(os.path.join(d, n))) for n in ('meta.json', 'frames.json'))
        s = meta['source']
        check(meta['name'] == 'Fast solve' and s['kind'] == 'url' and s['video_id'] == 'abc123' and s['channel'] == 'Some Cuber' and 'Creative Commons' in s['license'], 'meta.json keeps title, channel, link and licence')
        check(abs(fr['count'] - 75) <= 1, f'clip trimmed to the asked length: {fr["count"]} frames (2.5 s)')
    code, _, err = add(SRC, '--dataset', os.path.join(tmp, 'not-a-dataset-file.txt') if False else HERE)
    check(code != 0 and 'does not look like a CubeCam dataset' in err, 'refuses a folder that is not a dataset')
    code, _, err = add(SRC, '--dataset', ds, '--start', '5', '--end', '2')
    check(code != 0 and 'after --start' in err, 'refuses an end before the start')
    if len(sys.argv) > 1: import shutil; shutil.copytree(ds, sys.argv[1], dirs_exist_ok=True)  # keep the dataset (for the e2e test)
print(f'{fails} FAILURES' if fails else 'ALL CHECKS PASSED'); sys.exit(1 if fails else 0)
