#!/usr/bin/env python3
"""Makes the app's built-in demo clip (demo/gtd1s/) from capture gtD1s of the cubed-data-v1 dataset
(https://huggingface.co/datasets/cubed-core/cubed-data-v1, by Manas, CC BY-SA 4.0).

    python3 tools/make_demo.py CAPTURE_FOLDER

CAPTURE_FOLDER holds the capture's video.mp4, scramble.json and clip_ble_ground_truth.json. The clip is the first
8 seconds (the scrambled cube, then its first 13 moves), cropped to the cube, every second frame (60 fps), as a
480×640 VP9 WebM, with its frame times (frames.json) and demo.json: the start state and the true moves in the clip's
frames. The clip is adapted from the dataset and shared under the same licence (demo/gtd1s/README.md)."""
import json, os, subprocess, sys

FRAMES, STEP, CROP, SIZE, CRF = 960, 2, '1080:1440:0:320', '480:640', 38  # source frames (120 fps), keep every STEP-th
COLOR = {'U': 'W', 'R': 'R', 'F': 'G', 'D': 'Y', 'L': 'O', 'B': 'B'}
src = sys.argv[1] if len(sys.argv) > 1 else sys.exit(__doc__)
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'demo', 'gtd1s')
os.makedirs(out, exist_ok=True)
P = lambda f: os.path.join(src, f)
scr, gt = json.load(open(P('scramble.json'))), json.load(open(P('clip_ble_ground_truth.json')))
video = os.path.join(out, 'video.webm')
subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', P('video.mp4'), '-map', '0:v:0', '-an',
                '-vf', f"select='lt(n\\,{FRAMES})*not(mod(n\\,{STEP}))',crop={CROP},scale={SIZE}:flags=lanczos,format=yuv420p",
                '-fps_mode', 'passthrough', '-c:v', 'libvpx-vp9', '-crf', str(CRF), '-b:v', '0', '-g', '60', '-row-mt', '1',
                '-deadline', 'good', '-cpu-used', '2', video], check=True)
pts = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', video],
                     check=True, capture_output=True, text=True).stdout.split()
ts = sorted(round(float(t) * 1e6) for t in pts if t not in ('', 'N/A'))
json.dump({'format': 'cubecam-frames', 'version': 1, 'count': len(ts), 'timestamps_us': ts}, open(os.path.join(out, 'frames.json'), 'w'))
fps = gt['clip']['fps'] / STEP
moves = [{'move': m['move'], 'frame': m['frame'] // STEP} for m in gt['moves'] if m['frame'] < FRAMES]
json.dump({
    'format': 'cubecam-demo', 'version': 1, 'name': 'Demo: an 8-second solve clip (cubed-data-v1 gtD1s)',
    'about': 'The first 8 seconds of capture gtD1s: the scrambled cube, then its first moves.',
    'start_state': ''.join(COLOR[c] for c in scr['initial_state']['facelets']), 'scramble': scr['scramble']['notation'],
    'fps': fps, 'width': 480, 'height': 640, 'cube': 'GAN 12 ui (smart cube)',
    'moves': moves, 'moves_note': 'True moves from the smart cube’s log; frame: the dataset’s estimate (reconstruction onset), in this clip’s frames.',
    'source': {'dataset': 'cubed-core/cubed-data-v1', 'capture_id': gt.get('capture_id') or scr['capture_id'], 'tag': gt['tag'],
               'url': f"https://huggingface.co/datasets/cubed-core/cubed-data-v1/tree/main/captures/{scr['capture_id']}",
               'original': {'width': 1080, 'height': 1920, 'fps': gt['clip']['fps']},
               'adapted': f'source frames 0–{FRAMES - 1}, every {STEP}nd, cropped to {CROP.replace(":", "×", 1).split(":")[0]} at y 320, scaled to 480×640, VP9'},
    'license': 'CC BY-SA 4.0', 'attribution': 'Manas (https://github.com/KingBobJoeIV)',
}, open(os.path.join(out, 'demo.json'), 'w'), indent=1, ensure_ascii=False)
print(f'{video}: {len(ts)} frames, {os.path.getsize(video) / 1e6:.2f} MB, {len(moves)} moves')
