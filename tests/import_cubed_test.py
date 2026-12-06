#!/usr/bin/env python3
"""Tests tools/import_cubed.py and tools/align_moves.py with a stand-in capture (the synthetic fixture video, made-up
move logs), downloaded from a local stand-in for Hugging Face. No network, no dataset videos."""
import functools, http.server, json, math, os, random, shutil, subprocess, sys, tempfile, threading
HERE = os.path.dirname(os.path.abspath(__file__)); TOOLS = os.path.join(HERE, '..', 'tools'); TOOL = os.path.join(TOOLS, 'import_cubed.py')
SRC = os.path.join(HERE, 'fixtures', 'test.webm')  # 180 frames at 30 fps, 640x360
sys.path.insert(0, TOOLS)
from align_moves import align  # noqa: E402
fails = 0
def check(c, m):
    global fails; print(('ok   ' if c else 'FAIL ') + m); fails += not c

# alignment on a made-up motion signal: bursts at the moves' video times plus noise and unrelated hand motion
rnd = random.Random(3); fps = 120; n = 60 * fps
t_ms = sorted(rnd.uniform(20000, 70000) for _ in range(60)); off = -15432.0
e = [abs(rnd.gauss(1, 0.3)) for _ in range(n)]
for _ in range(30):  # hand motion that is not a move
    c = rnd.randrange(n); e[c:c + 30] = [v + 1.5 for v in e[c:c + 30]]
for t in t_ms:
    c = round((t + off) / 1000 * fps)
    for k in range(-12, 13):
        if 0 <= c + k < n: e[c + k] += 3 * math.exp(-k * k / 40)
ts = [round(i * 1e6 / fps) for i in range(n)]
r = align(None, ts, [{'t_ms': t} for t in t_ms], energy=e)
errs = [abs(r['frame_of'](t) - round((t + off) / 1000 * fps)) for t in t_ms]
check(abs(r['offset_ms'] - off) < 10 and max(errs) <= 1, f'alignment finds the offset: {r["offset_ms"]} ms (true {off}), frames within {max(errs)}')
check(r['report']['score'] > 2 * r['report']['runner_up'], f'clear match reported (score {r["report"]["score"]}, runner-up {r["report"]["runner_up"]})')

CID = 'ab' * 16
FACELETS = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB'
with tempfile.TemporaryDirectory() as tmp:
    cap = os.path.join(tmp, 'hub', 'datasets', 'cubed-core', 'cubed-data-v1', 'resolve', 'main', 'captures', CID); os.makedirs(cap)
    subprocess.run(['ffmpeg', '-v', 'error', '-i', SRC, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', os.path.join(cap, 'video.mp4')], check=True)
    json.dump({'scramble': {'notation': "R U R' U'"}, 'initial_state': {'facelets': FACELETS[::-1]}, 'derivation': {'source_file': 'session_tst1.json'}},
              open(os.path.join(cap, 'scramble.json'), 'w'))
    moves = [{'t_ms': 1000 + 400 * i, 'move': m} for i, m in enumerate(['R', 'U', "R'", "U'"])]
    json.dump({'moves': moves, 'orientations': [{'t_ms': 1000, 'quat': [1, 0, 0, 0]}]}, open(os.path.join(cap, 'cube_session.json'), 'w'))
    json.dump({'capture_id': CID, 'schema': 'rights-record'}, open(os.path.join(cap, 'rights_record.json'), 'w'))
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=os.path.join(tmp, 'hub')))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    env = {**os.environ, 'HF_ENDPOINT': f'http://127.0.0.1:{srv.server_address[1]}'}
    ds = os.path.join(tmp, 'ds')

    def imp(*args):
        p = subprocess.run([sys.executable, TOOL, *args, '--dataset', ds, '--create', '--crf', '45'], capture_output=True, text=True, env=env)
        return p.returncode, (p.stdout.strip().splitlines() or [''])[-1], p.stderr

    code, d, err = imp(CID)
    check(code == 0 and os.path.isdir(d), f'capture downloaded and imported ({err.strip()[-300:] if code else os.path.basename(d)})')
    if code == 0:
        meta, fr, lab, ref = (json.load(open(os.path.join(d, n))) for n in ('meta.json', 'frames.json', 'labels.json', 'reference/moves.json'))
        check(fr['count'] == 180 and meta['video']['frames'] == 180 and meta['video']['width'] == 640, f'every frame kept ({fr["count"]}), size kept')
        exp = ''.join({'U': 'W', 'R': 'R', 'F': 'G', 'D': 'Y', 'L': 'O', 'B': 'B'}[c] for c in FACELETS[::-1])
        check(lab['cube']['state'] == exp and lab['cube']['scramble'] == "R U R' U'" and lab['cube']['orientation'] == {'top': 'W', 'front': 'G'}, 'start state: dataset faces map to sticker colors (U white, F green)')
        s = meta['source']
        check(meta['name'] == 'cubed-data-v1 tst1' and s['kind'] == 'dataset' and s['capture_id'] == CID and s['license'] == 'CC BY-SA 4.0' and 'Manas' in s['attribution'], 'meta.json: name from the tag, capture, licence and attribution')
        check([m['move'] for m in ref['moves']] == ['R', 'U', "R'", "U'"] and ref['moves'][0]['t_ms'] == 1000 and 'frame' not in ref['moves'][0] and ref['offset_ms'] is None, 'reference moves without frames (none known, no --align)')
        check(len(ref['orientations']) == 1 and ref['license'] == 'CC BY-SA 4.0', 'orientations and licence in the reference file')
        check(os.path.getsize(os.path.join(d, 'thumb.jpg')) > 1000, 'thumbnail written')

    # an already downloaded capture with frame-indexed moves, at half the frame rate, and aligned for comparison
    local = os.path.join(tmp, 'local'); shutil.copytree(cap, local)
    json.dump({'tag': 'tst2', 'moves': [{'move': m['move'], 'frame': 40 + 12 * i} for i, m in enumerate(moves)]}, open(os.path.join(local, 'clip_ble_ground_truth.json'), 'w'))
    code, d, err = imp(local, '--half-fps', '--align')
    check(code == 0, f'local capture imported ({err.strip()[-300:] if code else os.path.basename(d)})')
    if code == 0:
        meta, fr, ref = (json.load(open(os.path.join(d, n))) for n in ('meta.json', 'frames.json', 'reference/moves.json'))
        check(fr['count'] == 90 and meta['video']['fps_nominal'] == 15 and meta['source']['capture_id'] == CID, f'half the frames ({fr["count"]}), capture id from the rights record')
        check([m['frame'] for m in ref['moves']] == [20, 26, 32, 38] and ref['frame_step'] == 2, 'known frames scaled to the kept frames')
        check(ref['offset_ms'] == round(40 / 30 * 1000 - 1000, 1), f'offset from the known frames: {ref["offset_ms"]} ms')
        check('align' in ref and 'median_frame_error' in ref['align'], 'alignment estimate reported next to the known frames')
    code, _, err = imp(os.path.join(tmp, 'nothing-here'))
    check(code != 0 and 'neither a folder nor a capture id' in err, 'refuses something that is not a capture')
    srv.shutdown()
print(f'{fails} FAILURES' if fails else 'ALL CHECKS PASSED'); sys.exit(1 if fails else 0)
