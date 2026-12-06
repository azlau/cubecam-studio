"""Renders a short synthetic video of a cube turning two layers (R, then U'), with the true image position of every
visible sticker on every frame (fixtures/turn_truth.json), for testing the turning-layer overlay. Written
independently of the app's code: the layer turns by rotating its stickers about the face's axis, and the state after
each move comes from tools/cubecam_labels.py. Needs numpy, Pillow, ffmpeg."""
import json, math, os, subprocess, sys
import numpy as np
from PIL import Image, ImageDraw
HERE = os.path.dirname(os.path.abspath(__file__)); OUT = os.path.join(HERE, 'fixtures')
sys.path.insert(0, os.path.join(HERE, '..', 'tools'))
from cubecam_labels import apply_moves  # noqa: E402
W, H, FPS, N = 640, 360, 30, 120
MOVES = [{'move': 'R', 'f0': 30, 'f1': 54}, {'move': "U'", 'f0': 70, 'f1': 90}]
S0 = json.load(open(os.path.join(OUT, 'state.json')))['state']
RGB = {'W': (232, 234, 228), 'Y': (240, 205, 20), 'R': (190, 20, 35), 'O': (245, 105, 15), 'G': (15, 150, 70), 'B': (20, 65, 175)}
FD = {'U': ((0, 1, 0), lambda r, c: (c - 1, 1, r - 1)), 'R': ((1, 0, 0), lambda r, c: (1, 1 - r, 1 - c)), 'F': ((0, 0, 1), lambda r, c: (c - 1, 1 - r, 1)),
      'D': ((0, -1, 0), lambda r, c: (c - 1, -1, 1 - r)), 'L': ((-1, 0, 0), lambda r, c: (-1, 1 - r, c - 1)), 'B': ((0, 0, -1), lambda r, c: (1 - c, 1 - r, -1))}
FACES = 'URFDLB'
STK = []  # every sticker: face normal, cubie position (-1..1), center on the surface (cube from -1.5 to 1.5), in-plane axes
for fc in FACES:
    n, pf = FD[fc]; n = np.array(n, float)
    right = np.array(pf(0, 1), float) - np.array(pf(0, 0), float); down = np.array(pf(1, 0), float) - np.array(pf(0, 0), float)
    for i in range(9):
        cub = np.array(pf(*divmod(i, 3)), float)
        STK.append({'n': n, 'cub': cub, 'ctr': cub + 0.5 * n, 'right': right, 'down': down})


def axis_rot(axis, ang):  # right-handed rotation by ang (radians) about a unit axis
    x, y, z = axis; c, s, C = math.cos(ang), math.sin(ang), 1 - math.cos(ang)
    return np.array([[c + x * x * C, x * y * C - z * s, x * z * C + y * s], [y * x * C + z * s, c + y * y * C, y * z * C - x * s], [z * x * C - y * s, z * y * C + x * s, c + z * z * C]])


def turning(f):  # (move, layer sticker set, rotation) on frame f, or None
    for m in MOVES:
        if m['f0'] < f < m['f1']:
            u = (f - m['f0']) / (m['f1'] - m['f0']); e = u * u * (3 - 2 * u)
            q = -1 if m['move'].endswith("'") else 2 if m['move'].endswith('2') else 1
            n = np.array(FD[m['move'][0]][0], float)
            layer = {i for i, s in enumerate(STK) if s['cub'] @ n == 1}
            return m, n, layer, axis_rot(n, -q * math.pi / 2 * e)  # clockwise seen from outside: -90 degrees per quarter turn
    return None


def state_at(f):
    return apply_moves(S0, [m['move'] for m in MOVES if m['f1'] <= f])


# self-check: at the end of each turn, the layer's stickers land where the next state puts them
ids = ''.join(chr(48 + i) for i in range(54))
for m in MOVES:
    n = np.array(FD[m['move'][0]][0], float); q = -1 if m['move'].endswith("'") else 1
    Rf = axis_rot(n, -q * math.pi / 2); post = apply_moves(ids, [m['move']])
    for i, s in enumerate(STK):
        if s['cub'] @ n == 1:
            assert np.allclose(Rf @ s['ctr'], STK[post.index(ids[i])]['ctr']), (m, i)


def rot(yaw, pitch):
    cy, sy, cp, sp = math.cos(yaw), math.sin(yaw), math.cos(pitch), math.sin(pitch)
    return np.array([[1, 0, 0], [0, cp, -sp], [0, sp, cp]]) @ np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])


def box_faces(lo, hi):
    out = []
    for k in range(3):
        for sgn in (-1, 1):
            d = np.zeros(3); d[k] = sgn; o = [j for j in range(3) if j != k]
            c = (lo + hi) / 2; c[k] = hi[k] if sgn > 0 else lo[k]
            quad = []
            for u, v in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                p = c.copy(); p[o[0]] += u * (hi[o[0]] - lo[o[0]]) / 2; p[o[1]] += v * (hi[o[1]] - lo[o[1]]) / 2; quad.append(p)
            out.append((d, c, quad))
    return out


truth = []
ff = subprocess.Popen(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-',
                      '-c:v', 'libvpx-vp9', '-b:v', '1M', '-g', '30', '-an', os.path.join(OUT, 'turn.webm')], stdin=subprocess.PIPE)
yy, xx = np.mgrid[0:H, 0:W]
bg = np.zeros((H, W, 3), np.uint8); bg[..., 0] = 70 + 30 * xx / W; bg[..., 1] = 62 + 20 * yy / H; bg[..., 2] = 55
rng = np.random.default_rng(1)
for k in range(N):
    t = k / FPS
    R = rot(math.radians(-38 + 14 * math.sin(t * 0.5)), math.radians(30 + 6 * math.sin(t * 0.7)))
    f, dist, cx, cy = 560, 9.0, W / 2, H / 2

    def proj(p):
        q = R @ p; s = f / (dist - q[2]); return (cx + s * q[0], cy - s * q[1])

    def facing(n, p):  # the surface at p with normal n faces the camera (at (0, 0, dist) in the rotated frame)
        return (R @ n) @ (np.array([0, 0, dist]) - R @ p) > 0
    st, tr = state_at(k), turning(k)
    img = Image.fromarray(bg.copy()); d = ImageDraw.Draw(img)
    boxes = [(np.full(3, -1.5), np.full(3, 1.5), np.eye(3), False)]
    if tr:
        m, n, layer, Rl = tr; ax = int(np.argmax(np.abs(n))); sgn = n[ax]
        lo, hi = np.full(3, -1.5), np.full(3, 1.5); lo2, hi2 = lo.copy(), hi.copy()
        if sgn > 0: hi[ax] = 0.5; lo2[ax] = 0.5
        else: lo[ax] = -0.5; hi2[ax] = -0.5
        boxes = [(lo, hi, np.eye(3), False), (lo2, hi2, Rl, True)]
        if (R @ n) @ (np.array([0, 0, dist]) - R @ (n * 0.5)) < 0: boxes.reverse()  # the camera is on the rigid side: turning layer first
    frame = {'stickers': [], 'faces': {}}
    for lo, hi, Rb, slab in boxes:
        for dvec, c, quad in box_faces(lo, hi):
            if not facing(Rb @ dvec, Rb @ c): continue
            d.polygon([proj(Rb @ p) for p in quad], fill=(12, 12, 12))
            for i, s in enumerate(STK):
                on = (tr is not None and i in tr[2]) == slab
                if not on or not np.allclose(s['n'], dvec) or abs(s['ctr'] @ dvec - c @ dvec) > 1e-9: continue
                ctr = Rb @ s['ctr']
                q = [proj(Rb @ (s['ctr'] + a * 0.43 * s['right'] + b * 0.43 * s['down'])) for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
                nz = (R @ (Rb @ s['n']))[2]; shade = 0.55 + 0.45 * max(0, min(1, nz))
                d.polygon(q, fill=tuple(int(v * shade) for v in RGB[st[i]]))
                p = proj(ctr)
                frame['stickers'].append({'i': i, 'at': [p[0] / W, p[1] / H], 'color': st[i], 'turning': slab})
    for fc in FACES:  # outlines of the faces of the cube without the turn (for keyframes outside moves)
        n, pf = FD[fc]; n = np.array(n, float)
        if (R @ n)[2] <= 0.08: continue
        right = np.array(pf(0, 1), float) - np.array(pf(0, 0), float); down = np.array(pf(1, 0), float) - np.array(pf(0, 0), float)
        c0 = np.array(pf(1, 1), float) + 0.5 * n
        frame['faces'][fc] = [[p[0] / W, p[1] / H] for p in (proj(c0 + a * 1.5 * right + b * 1.5 * down) for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1)))]
    a = np.asarray(img).astype(np.int16) + rng.integers(-5, 6, (H, W, 3))
    ff.stdin.write(np.clip(a, 0, 255).astype(np.uint8).tobytes())
    truth.append(frame)
ff.stdin.close(); ff.wait()
json.dump({'moves': MOVES, 'start_state': S0, 'frames': truth}, open(os.path.join(OUT, 'turn_truth.json'), 'w'))
print('frames', len(truth), 'faces at 0:', list(truth[0]['faces']), 'stickers at 42:', len(truth[42]['stickers']))
