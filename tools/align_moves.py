#!/usr/bin/env python3
"""Find where a smart cube's move log sits in a video of the solve.

The cube's moves carry times from its own clock (ms from the session start), not video times. Turning a layer moves
the picture, so the video's motion energy (how much the picture changes from frame to frame, in a small grayscale
copy) rises around every move. This finds the offset that best lines the move times up with the motion bursts:
video_ms = t_ms + offset_ms.

    python3 align_moves.py video.webm cube_session.json      (prints the offset and each move's frame)

Used by import_cubed.py --align. Pure Python; needs ffmpeg.
"""
import json, math, subprocess, sys

W = 48  # width of the grayscale copy the motion is measured on


def motion(path, w=W):
    """Mean absolute change of every frame from the one before (the first frame: 0), on a w-pixel-wide gray copy."""
    probe = json.loads(subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
                                       '-of', 'json', path], capture_output=True, check=True, text=True).stdout)['streams'][0]
    h = max(2, round(probe['height'] * w / probe['width'] / 2) * 2)
    p = subprocess.Popen(['ffmpeg', '-v', 'error', '-i', path, '-map', '0:v:0', '-vf', f'scale={w}:{h}:flags=area,format=gray',
                          '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], stdout=subprocess.PIPE)
    n, out, prev = w * h, [], None
    while True:
        buf = p.stdout.read(n)
        if len(buf) < n:
            break
        out.append(0.0 if prev is None else sum(abs(a - b) for a, b in zip(buf, prev)) / n)
        prev = buf
    p.wait()
    if not out:
        raise RuntimeError('no frames decoded')
    return out


def _smooth(x, s):
    """Gaussian blur, sigma s samples."""
    r = max(1, int(3 * s)); k = [math.exp(-i * i / (2 * s * s)) for i in range(-r, r + 1)]; n = len(x)
    out = []
    for i in range(n):
        a, b = max(0, i - r), min(n, i + r + 1)
        ws = k[a - i + r:b - i + r]
        out.append(sum(w * v for w, v in zip(ws, x[a:b])) / sum(ws))
    return out


def align(path, ts_us, moves, energy=None, search=None):
    """ts_us: the video's frame times (µs); moves: [{t_ms, ...}]. Returns {offset_ms, frame_of(t_ms), report}.
    search: (lo, hi) offsets in ms to try (default: every offset that puts all the moves inside the video)."""
    e = energy if energy is not None else motion(path)
    n = min(len(e), len(ts_us))
    fps = (n - 1) / ((ts_us[n - 1] - ts_us[0]) / 1e6) if n > 1 else 30.0
    # bursts against the background: subtract a slow average, keep the positive part, blur by ~30 ms
    slow = _smooth(e[:n], fps * 0.75)
    hp = _smooth([max(0.0, a - b) for a, b in zip(e[:n], slow)], max(1.0, fps * 0.03))
    m = sum(hp) / n; sd = math.sqrt(sum((v - m) ** 2 for v in hp) / n) or 1.0
    z = [(v - m) / sd for v in hp]
    t = [mv['t_ms'] for mv in moves if mv.get('t_ms') is not None]
    if not t:
        raise RuntimeError('no move times')
    t0us = ts_us[0]; dur = (ts_us[n - 1] - t0us) / 1000
    lo, hi = search or (-min(t), dur - max(t))
    if hi < lo:  # the log is longer than the video: allow moves outside it
        lo, hi = -max(t), dur - min(t)
    step = 1000 / fps

    def frame_at(ms):  # nearest frame to video time ms (from the first frame)
        i = round(ms / step)
        return i if 0 <= i < n else None

    def score(off):
        s = c = 0
        for x in t:
            i = frame_at(x + off)
            if i is not None:
                s += z[i]; c += 1
        return s / len(t) if c else -1e9

    # coarse search every frame, then the best few refined to 1 ms
    cands = [(score(lo + k * step), lo + k * step) for k in range(int((hi - lo) / step) + 1)]
    cands.sort(reverse=True)
    best = max(((score(o + d), o + d) for _, o in cands[:5] for d in range(-int(step), int(step) + 1)), default=(None, 0))
    second = next((sc for sc, o in cands if abs(o - best[1]) > 300), None)
    off = best[1]

    def frame_of(ms):
        i = frame_at(ms + off)
        return i if i is not None else (0 if ms + off < 0 else n - 1)

    return {'offset_ms': round(off, 1), 'frame_of': frame_of,
            'report': {'score': round(best[0], 3), 'runner_up': round(second, 3) if second is not None else None, 'fps': round(fps, 3),
                       'note': 'score: mean motion z-score at the move times; runner_up: the best offset more than 0.3 s away. '
                               'A score well above the runner-up means a clear match.'}}


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    video, log = sys.argv[1:]
    moves = json.load(open(log))['moves']
    out = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', video],
                         capture_output=True, check=True, text=True).stdout.split()
    ts = sorted(round(float(x) * 1e6) for x in out if x not in ('', 'N/A'))
    r = align(video, ts, moves)
    print(json.dumps({'offset_ms': r['offset_ms'], **r['report']}))
    for mv in moves:
        print(mv['move'], mv['t_ms'], r['frame_of'](mv['t_ms']))


if __name__ == '__main__':
    main()
