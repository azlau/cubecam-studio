#!/usr/bin/env python3
"""Import a capture from the cubed-data-v1 dataset (real smart-cube solves) as a CubeCam recording.

cubed-data-v1 (https://huggingface.co/datasets/cubed-core/cubed-data-v1, CC BY-SA 4.0, attribution: Manas,
https://github.com/KingBobJoeIV) has 35 phone videos of a GAN 12 ui Bluetooth smart cube being solved, each with the
cube's own move log. This script converts one capture into a recording folder in your dataset:

- video.webm + frames.json: the video converted like add_video.py (VP9, exact frame times), optionally scaled down or
  at half the frame rate;
- labels.json: the cube state set to the capture's scrambled start state (the dataset's facelets, U = white,
  F = green, the app's default orientation), with the scramble;
- reference/moves.json: the true moves from the cube's log, with times relative to the cube session and, where known,
  the video frame of each move (gtD1 ships frame-indexed moves; for the others --align estimates the offset from the
  video's motion), plus the cube's orientation quaternions. These are reference data for testing, not labels;
- meta.json: where the capture came from, its licence and attribution.

    python3 import_cubed.py bef12b32179b4409bbb45a032f2fec7a --dataset ~/CubeCam          (downloads the capture)
    python3 import_cubed.py path/to/captures/<id> --dataset ~/CubeCam                    (an already downloaded capture)
    python3 import_cubed.py --list                                                     (the captures, with their tags)

Needs ffmpeg and ffprobe, and internet access to huggingface.co for downloading. CC BY-SA: anything you make from
these videos (labels too) is adapted material; if you share it, share it under CC BY-SA 4.0 with attribution.
"""
import argparse, datetime, json, os, re, shutil, sys, tempfile, urllib.request, urllib.error
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from add_video import run, need, recordings_dir, probe_frames, slug  # noqa: E402

DATASET = 'cubed-core/cubed-data-v1'
HUB = os.environ.get('HF_ENDPOINT', 'https://huggingface.co').rstrip('/')
PAGE = f'https://huggingface.co/datasets/{DATASET}'
LICENSE = 'CC BY-SA 4.0'
ATTRIBUTION = 'Manas (https://github.com/KingBobJoeIV)'
FILES = ['video.mp4', 'scramble.json', 'cube_session.json', 'rights_record.json', 'clip_ble_ground_truth.json']
COLOR = {'U': 'W', 'R': 'R', 'F': 'G', 'D': 'Y', 'L': 'O', 'B': 'B'}  # dataset face letters → sticker colors


def fetch(path, dest=None):
    url = f'{HUB}/datasets/{DATASET}/resolve/main/{path}'
    req = urllib.request.Request(url, headers={'User-Agent': 'cubecam-import'})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            if dest is None:
                return r.read()
            with open(dest, 'wb') as f:
                shutil.copyfileobj(r, f, 1 << 20)
            return dest
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        sys.exit(f'Could not download {path}: HTTP {e.code}')
    except urllib.error.URLError as e:
        sys.exit(f'Could not reach {HUB} ({e.reason}). Download the capture yourself and pass its folder.')


def tag_of(scramble):
    src = (scramble.get('derivation') or {}).get('source_file') or ''
    m = re.match(r'session_(\w+?)\.json$', src)
    return m.group(1) if m else None


def list_captures():
    """The captures, with the name they get, their move count and whether the moves' video frames are known."""
    man = json.loads(fetch('dataset/manifest.json'))
    print('capture id                        name    moves  move frames')
    for c in man['captures']:
        cid = c['capture_id']
        s = json.loads(fetch(f'captures/{cid}/scramble.json') or b'{}')
        gt = any(a['path'].endswith('clip_ble_ground_truth.json') for a in c.get('artifacts', []))
        tag = tag_of(s) or (gt and json.loads(fetch(f'captures/{cid}/clip_ble_ground_truth.json') or b'{}').get('tag')) or cid[:8]
        print(f"{cid}  {tag:8}  {(s.get('derivation') or {}).get('move_count') or '?':>4}  {'known' if gt else 'use --align'}")


def to_state(facelets):
    return ''.join(COLOR[c] for c in facelets)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('capture', nargs='?', help='capture id (32 hex digits) to download, or a downloaded capture folder')
    ap.add_argument('--dataset', help='the dataset folder chosen in the app (or its recordings folder)')
    ap.add_argument('--create', action='store_true', help='make --dataset a dataset folder if it is not one yet')
    ap.add_argument('--max-height', type=int, default=1280, help='scale down taller videos to this height (default 1280)')
    ap.add_argument('--half-fps', action='store_true', help='keep every second frame (120 → 60 fps, smaller files)')
    ap.add_argument('--crf', type=int, default=32, help='VP9 quality, lower is better and bigger (default 32)')
    ap.add_argument('--align', action='store_true', help='estimate the video frame of each move from the video (captures without frame-indexed moves)')
    ap.add_argument('--list', action='store_true', help='list the captures in the dataset')
    a = ap.parse_args()
    if a.list:
        return list_captures()
    if not a.capture or not a.dataset:
        ap.error('give a capture and --dataset (or --list)')
    need('ffmpeg'); need('ffprobe')
    rec = recordings_dir(a.dataset, a.create)
    with tempfile.TemporaryDirectory(prefix='cubecam-cubed-') as tmp:
        if os.path.isdir(a.capture):
            src, cid = a.capture, os.path.basename(os.path.normpath(a.capture))
        elif re.fullmatch(r'[0-9a-f]{32}', a.capture):
            src, cid = tmp, a.capture
            for f in FILES:
                print(f'Downloading {f}…', file=sys.stderr)
                fetch(f'captures/{cid}/{f}', os.path.join(tmp, f))
        else:
            sys.exit(f'{a.capture} is neither a folder nor a capture id. Use --list to see the captures.')
        P = lambda f: os.path.join(src, f)
        for f in ('video.mp4', 'scramble.json', 'cube_session.json'):
            if not os.path.isfile(P(f)):
                sys.exit(f'{f} is missing in {src}.')
        scr = json.load(open(P('scramble.json')))
        ses = json.load(open(P('cube_session.json')))
        gt = json.load(open(P('clip_ble_ground_truth.json'))) if os.path.isfile(P('clip_ble_ground_truth.json')) else None
        rights = json.load(open(P('rights_record.json'))) if os.path.isfile(P('rights_record.json')) else None
        if rights and re.fullmatch(r'[0-9a-f]{32}', str(rights.get('capture_id', ''))):
            cid = rights['capture_id']
        tag = tag_of(scr) or (gt or {}).get('tag') or cid[:8]

        # video: like add_video.py, keeping every frame (or every second one)
        st = json.loads(run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=avg_frame_rate,width,height', '-of', 'json', P('video.mp4')]))['streams'][0]
        n, _, d = st['avg_frame_rate'].partition('/'); fps = float(n) / float(d or 1) if float(d or 1) else 120.0
        vf = f"scale=-2:'min({a.max_height},ih)':flags=lanczos,format=yuv420p"
        step = 2 if a.half_fps else 1
        if step == 2:
            vf = "select='not(mod(n\\,2))'," + vf
        out = os.path.join(tmp, 'video.webm')
        print(f'Converting to VP9 WebM ({st["width"]}×{st["height"]} at {fps:.0f} fps{", every second frame" if step == 2 else ""})… this takes a while', file=sys.stderr)
        run(['ffmpeg', '-v', 'error', '-y', '-i', P('video.mp4'), '-map', '0:v:0', '-an', '-sn', '-vf', vf, '-fps_mode', 'passthrough',
             '-c:v', 'libvpx-vp9', '-crf', str(a.crf), '-b:v', '0', '-g', str(max(1, round(fps / step))), '-row-mt', '1',
             '-deadline', 'good', '-cpu-used', '5', out])
        ts = probe_frames(out)
        dims = json.loads(run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', out]))['streams'][0]

        # reference moves: frame of each move where known (gtD1), session times always
        moves = []
        if gt:
            for m in gt['moves']:
                moves.append({'move': m['move'], 'frame': m['frame'] // step, 'frame_source': 'clip_ble_ground_truth (reconstruction onset estimate)'})
            sm = ses.get('moves', [])
            if len(sm) == len(moves):
                for m, s in zip(moves, sm):
                    m['t_ms'] = s.get('t_ms')
        else:
            moves = [{'move': m['move'], 't_ms': m.get('t_ms')} for m in ses.get('moves', [])]
        ref = {'format': 'cubecam-reference-moves', 'version': 1, 'source': f'{DATASET} capture {cid} ({tag})',
               'license': LICENSE, 'attribution': ATTRIBUTION,
               'note': 'True moves from the smart cube’s Bluetooth log. t_ms: ms from the cube session start. frame: video frame '
                       'of the move (this recording’s frames), where known or estimated; offset_ms maps session time to video time.',
               'start_state': to_state(scr['initial_state']['facelets']), 'scramble': scr['scramble']['notation'],
               'fps': fps / step, 'frame_step': step, 'offset_ms': None, 'moves': moves,
               'orientations': [{'t_ms': o.get('t_ms'), 'quat': o['quat']} for o in ses.get('orientations', [])]}
        if gt and moves and moves[0].get('t_ms') is not None:  # session time → video time from the known frames
            offs = sorted(m['frame'] * step / fps * 1000 - m['t_ms'] for m in moves if m.get('t_ms') is not None)
            ref['offset_ms'] = round(offs[len(offs) // 2], 1)

        now = datetime.datetime.now()
        name = f'cubed-data-v1 {tag}'
        rid = now.strftime('%Y%m%d_%H%M%S') + '_' + slug(name)
        d = os.path.join(rec, rid)
        os.makedirs(os.path.join(d, 'reference'))
        shutil.move(out, os.path.join(d, 'video.webm'))
        size = os.path.getsize(os.path.join(d, 'video.webm'))
        dur = (ts[-1] + 1e6 * step / fps) / 1e6
        if a.align:
            try:
                from align_moves import align
                print('Aligning the moves to the video…', file=sys.stderr)
                res = align(os.path.join(d, 'video.webm'), ts, moves)
                ref['align'] = {'offset_ms': res['offset_ms'], **res['report']}
                if gt:  # frames known: keep them, report how far the estimate is
                    errs = sorted(abs(res['frame_of'](m['t_ms']) - m['frame']) for m in moves if m.get('t_ms') is not None)
                    if errs:
                        ref['align']['median_frame_error'] = errs[len(errs) // 2]
                else:
                    ref['offset_ms'] = res['offset_ms']
                    for m in moves:
                        if m.get('t_ms') is not None:
                            m['frame'] = res['frame_of'](m['t_ms']); m['frame_source'] = 'estimated from video motion (--align)'
                print(f"Offset {res['offset_ms']} ms (score {res['report']['score']}, runner-up {res['report']['runner_up']})", file=sys.stderr)
            except Exception as e:  # alignment is optional
                print(f'Could not align the moves to the video: {e}', file=sys.stderr)
        with open(os.path.join(d, 'reference', 'moves.json'), 'w') as f:
            json.dump(ref, f, indent=1)
        try:
            run(['ffmpeg', '-v', 'error', '-y', '-ss', f'{min(1.0, dur / 2):.3f}', '-i', os.path.join(d, 'video.webm'), '-frames:v', '1',
                 '-vf', 'scale=-2:480', '-q:v', '4', os.path.join(d, 'thumb.jpg')])
        except SystemExit:
            pass
        with open(os.path.join(d, 'frames.json'), 'w') as f:
            json.dump({'format': 'cubecam-frames', 'version': 1, 'count': len(ts), 'timestamps_us': ts}, f)
        state = to_state(scr['initial_state']['facelets'])
        with open(os.path.join(d, 'labels.json'), 'w') as f:
            json.dump({'format': 'cubecam-labels', 'version': 1, 'recording': rid, 'updated': now.astimezone().isoformat(timespec='seconds'),
                       'cube': {'state': state, 'source': 'scramble', 'scramble': scr['scramble']['notation'], 'orientation': {'top': 'W', 'front': 'G'}},
                       'tracks': []}, f, indent=1)
        meta = {
            'format': 'cubecam-recording', 'version': 1, 'id': rid, 'name': name, 'created': now.astimezone().isoformat(timespec='seconds'),
            'app': 'import_cubed.py',
            'video': {'width': dims['width'], 'height': dims['height'], 'fps_nominal': round(fps / step, 3), 'frames': len(ts), 'dropped_frames': 0,
                      'duration_s': round(dur, 3), 'size_bytes': size,
                      'encoder': {'codec': 'vp09.00.10.08', 'container': 'webm', 'bitrate': round(size * 8 / dur) if dur else 0, 'keyframe_interval_s': 1, 'audio': None}},
            'camera': {'label': 'iPhone (cubed-data-v1)'},
            'conditions': {'lighting': None, 'light_direction': None, 'location': None, 'background': [], 'cube': 'GAN 12 ui (smart cube)',
                           'notes': f'Real solve, {len(moves)} moves. True moves in reference/moves.json.'},
            'source': {'kind': 'dataset', 'site': 'Hugging Face', 'url': f'{PAGE}/tree/main/captures/{cid}', 'dataset': DATASET, 'capture_id': cid, 'tag': tag,
                       'title': f'{DATASET} · {tag}', 'channel': ATTRIBUTION.split(' (')[0], 'license': LICENSE, 'attribution': ATTRIBUTION,
                       'original': {'width': st['width'], 'height': st['height'], 'fps': round(fps, 3)},
                       'rights_record': (rights or {}).get('schema'), 'added': now.astimezone().isoformat(timespec='seconds')},
        }
        with open(os.path.join(d, 'meta.json'), 'w') as f:  # last: the Library lists only complete folders
            json.dump(meta, f, indent=1)
    print(f'Added "{name}": {len(ts)} frames, {dims["width"]}×{dims["height"]}, {dur:.1f} s, {size / 1e6:.1f} MB, {len(moves)} reference moves'
          + (f', offset {ref["offset_ms"]} ms' if ref['offset_ms'] is not None else ''))
    print(d)


if __name__ == '__main__':
    main()
