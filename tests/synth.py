"""Synthetic cube images in the style of popular speedcube models, for testing detection, colour reading and the
overlay on cubes that look like real ones rather than the plain stickered test cube.

Each style is an approximation measured from retailer product photos (December 2026): the six plastic colours (taken
from evenly lit side faces), stickerless or stickered, tile size and corner rounding, the colour of the gaps between
tiles, frosted or glossy (UV coated) finish, and the centre cap on the white centre. The cap's emblem is a generic
mark, not the brand's logo. The cube turns layers like render_turn.py, and every frame comes with the true image
position, colour and index of every visible sticker and the outline of every visible face.

    python3 synth.py --stills fixtures/brands         one picture per style and a contact sheet
    python3 synth.py --frames out_dir --style gan-v100 raw frames + truth for tests (see brands_test.mjs)

Needs numpy and Pillow (and tools/cubecam_labels.py for the cube states after each move).
"""
import argparse, json, math, os, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'tools'))
from cubecam_labels import apply_moves  # noqa: E402

# colours: W Y R O G B as sRGB; gap: the colour seen between tiles (None: a darker shade of the tile, as with
# coloured internals); tile: half size of a tile as a fraction of the cubie (0.5 = no gap); round: corner radius as a
# fraction of the tile; gloss: strength of the specular highlight (frosted ~0.1, UV coated ~0.4); cap: centre cap on
# the white centre (size as a fraction of the tile, cap colour, emblem colours).
STYLES = {
    'classic': dict(name='Plain stickered test cube', colors=dict(W=(232, 234, 228), Y=(240, 205, 20), R=(190, 20, 35), O=(245, 105, 15), G=(15, 150, 70), B=(20, 65, 175)),
                    gap=(12, 12, 12), tile=0.43, round=0.04, gloss=0.05, cap=None),
    'moyu-rs3m-2020': dict(name='MoYu RS3M 2020 (stickerless, frosted)', colors=dict(W=(214, 216, 218), Y=(246, 237, 3), R=(225, 35, 35), O=(245, 145, 12), G=(71, 191, 19), B=(25, 124, 188)),
                           gap=None, tile=0.478, round=0.14, gloss=0.10, cap=dict(size=0.7, color=(246, 246, 244), emblem=[(230, 40, 40), (40, 150, 220), (250, 200, 0), (60, 180, 60)])),
    'moyu-rs3m-2020-black': dict(name='MoYu RS3M 2020 (black, stickered)', colors=dict(W=(225, 228, 230), Y=(246, 237, 3), R=(225, 35, 35), O=(245, 145, 12), G=(71, 191, 19), B=(25, 124, 188)),
                                 gap=(18, 18, 20), tile=0.41, round=0.10, gloss=0.12, cap=dict(size=0.7, color=(246, 246, 244), emblem=[(230, 40, 40), (40, 150, 220), (250, 200, 0), (60, 180, 60)])),
    'moyu-rs3m-v5': dict(name='MoYu RS3M V5 (stickerless, frosted)', colors=dict(W=(218, 218, 218), Y=(210, 232, 1), R=(250, 24, 26), O=(253, 112, 6), G=(90, 215, 110), B=(4, 114, 195)),
                         gap=None, tile=0.48, round=0.2, gloss=0.12, cap=dict(size=0.7, color=(248, 248, 248), emblem=[(30, 120, 200)])),
    'moyu-super-rs3m': dict(name='MoYu Super RS3M (stickerless)', colors=dict(W=(238, 238, 238), Y=(226, 250, 60), R=(245, 12, 6), O=(252, 168, 10), G=(120, 225, 150), B=(40, 140, 215)),
                            gap=None, tile=0.48, round=0.2, gloss=0.18, cap=dict(size=0.7, color=(250, 250, 250), emblem=[(40, 150, 220)])),
    'gan-v100': dict(name='GAN V100 (stickerless, UV coated)', colors=dict(W=(228, 228, 228), Y=(252, 240, 5), R=(232, 48, 50), O=(252, 150, 40), G=(60, 205, 70), B=(30, 110, 205)),
                     gap=(28, 34, 50), tile=0.45, round=0.24, gloss=0.42, cap=dict(size=0.66, color=(242, 242, 242), emblem=[(25, 90, 200)])),
    'swift-block-355s': dict(name='GAN Swift Block 355S (stickerless)', colors=dict(W=(240, 240, 238), Y=(250, 250, 90), R=(220, 45, 35), O=(249, 103, 2), G=(89, 214, 36), B=(5, 52, 220)),
                             gap=None, tile=0.47, round=0.26, gloss=0.25, cap=dict(size=0.7, color=(246, 246, 246), emblem=[(20, 20, 20)])),
}
FD = {'U': ((0, 1, 0), lambda r, c: (c - 1, 1, r - 1)), 'R': ((1, 0, 0), lambda r, c: (1, 1 - r, 1 - c)), 'F': ((0, 0, 1), lambda r, c: (c - 1, 1 - r, 1)),
      'D': ((0, -1, 0), lambda r, c: (c - 1, -1, 1 - r)), 'L': ((-1, 0, 0), lambda r, c: (-1, 1 - r, c - 1)), 'B': ((0, 0, -1), lambda r, c: (1 - c, 1 - r, -1))}
FACES = 'URFDLB'
STK = []
for fc in FACES:
    n, pf = FD[fc]; n = np.array(n, float)
    right = np.array(pf(0, 1), float) - np.array(pf(0, 0), float); down = np.array(pf(1, 0), float) - np.array(pf(0, 0), float)
    for i in range(9):
        cub = np.array(pf(*divmod(i, 3)), float)
        STK.append({'face': fc, 'n': n, 'cub': cub, 'ctr': cub + 0.5 * n, 'right': right, 'down': down})


def axis_rot(axis, ang):
    x, y, z = axis; c, s, C = math.cos(ang), math.sin(ang), 1 - math.cos(ang)
    return np.array([[c + x * x * C, x * y * C - z * s, x * z * C + y * s], [y * x * C + z * s, c + y * y * C, y * z * C - x * s], [z * x * C - y * s, z * y * C + x * s, c + z * z * C]])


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


def rounded(half, rad, steps=5):
    """Outline of a rounded square (half size, corner radius) in face-plane units, clockwise from the top left."""
    pts = []
    for cx, cy, a0 in ((half - rad, -(half - rad), -90), (half - rad, half - rad, 0), (-(half - rad), half - rad, 90), (-(half - rad), -(half - rad), 180)):
        for s in range(steps + 1):
            a = math.radians(a0 + 90 * s / steps); pts.append((cx + rad * math.cos(a), cy + rad * math.sin(a)))
    return pts


def turning(f, moves):
    for m in moves:
        if m['f0'] < f < m['f1']:
            u = (f - m['f0']) / (m['f1'] - m['f0']); e = u * u * (3 - 2 * u)
            q = -1 if m['move'].endswith("'") else 2 if m['move'].endswith('2') else 1
            n = np.array(FD[m['move'][0]][0], float)
            return m, n, {i for i, s in enumerate(STK) if s['cub'] @ n == 1}, axis_rot(n, -q * math.pi / 2 * e)
    return None


def render(style, state, R, turn=None, W=640, H=360, ss=2, bg=None, hands=True, seed=0, focal=560, dist=9.0, lighting='even'):
    """One frame: (RGB uint8 array, truth). R: cube rotation; turn: turning() result or None.
    lighting: 'even' (soft light from above) or 'harsh' (a low, warm side light and little ambient light, as from a
    desk lamp: faces turned away are much darker, and every color is tinted)."""
    S = STYLES[style]; col = S['colors']; Wb, Hb = W * ss, H * ss; f, cx, cy = focal * ss, Wb / 2, Hb / 2
    light = np.array([-0.4, 0.8, 0.45]) if lighting == 'even' else np.array([0.9, 0.25, 0.35]); light /= np.linalg.norm(light)
    amb, dif = (0.55, 0.54) if lighting == 'even' else (0.28, 0.95)
    tint = np.array([1.0, 1.0, 1.0]) if lighting == 'even' else np.array([1.0, 0.9, 0.74])

    def proj(p):
        q = R @ p; s = f / (dist - q[2]); return (cx + s * q[0], cy - s * q[1])

    def facing(n, p):
        return (R @ n) @ (np.array([0, 0, dist]) - R @ p) > 0
    if bg is None:
        yy, xx = np.mgrid[0:Hb, 0:Wb]; bg = np.zeros((Hb, Wb, 3), np.uint8); bg[..., 0] = 70 + 30 * xx / Wb; bg[..., 1] = 62 + 20 * yy / Hb; bg[..., 2] = 55
    img = Image.fromarray(bg).convert('RGBA'); d = ImageDraw.Draw(img); glow = Image.new('RGBA', img.size, (0, 0, 0, 0)); g = ImageDraw.Draw(glow)
    boxes = [(np.full(3, -1.5), np.full(3, 1.5), np.eye(3), False)]
    if turn:
        m, n, layer, Rl = turn; ax = int(np.argmax(np.abs(n))); sgn = n[ax]
        lo, hi = np.full(3, -1.5), np.full(3, 1.5); lo2, hi2 = lo.copy(), hi.copy()
        if sgn > 0: hi[ax] = 0.5; lo2[ax] = 0.5
        else: lo[ax] = -0.5; hi2[ax] = -0.5
        boxes = [(lo, hi, np.eye(3), False), (lo2, hi2, Rl, True)]
        if (R @ n) @ (np.array([0, 0, dist]) - R @ (n * 0.5)) < 0: boxes.reverse()
    truth = {'stickers': [], 'faces': {}}
    tile = rounded(S['tile'], S['round'] * S['tile'] * 2)
    for lo, hi, Rb, slab in boxes:
        for dvec, c, quad in box_faces(lo, hi):
            if not facing(Rb @ dvec, Rb @ c): continue
            nw = R @ (Rb @ dvec); lit = amb + dif * max(0.0, float(nw @ light))
            outer = any(np.allclose(s['n'], dvec) and abs(s['ctr'] @ dvec - c @ dvec) < 1e-9 for s in STK)
            base = S['gap'] or (40, 40, 40)
            if S['gap'] is None and outer:  # coloured internals: the gaps show a darker shade of the face's centre colour
                ctr = next(i for i, s in enumerate(STK) if np.allclose(s['n'], dvec) and s['cub'] @ dvec == 1 and abs(s['cub']).sum() == 1)
                base = tuple(int(v * 0.5) for v in col[state[ctr]])
            d.polygon([proj(Rb @ p) for p in quad], fill=tuple(int(min(255, v * lit)) for v in base))
            if not outer: continue
            for i, s in enumerate(STK):
                if ((turn is not None and i in turn[2]) != slab) or not np.allclose(s['n'], dvec): continue
                rgb = col[state[i]]
                P = lambda u, v: proj(Rb @ (s['ctr'] + u * s['right'] + v * s['down']))
                d.polygon([P(u, v) for u, v in tile], fill=tuple(int(min(255, v * lit)) for v in rgb))
                if S['gloss'] > 0:  # specular highlight toward the light, stronger on faces turned to it
                    spec = max(0.0, float(nw @ (light + np.array([0, 0, 1])) / np.linalg.norm(light + np.array([0, 0, 1])))) ** 6
                    a = int(255 * S['gloss'] * (0.25 + 0.75 * spec))
                    hl = rounded(S['tile'] * 0.5, S['tile'] * 0.25)
                    g.polygon([P(u * 1.2 - 0.06, v * 0.45 - 0.22) for u, v in hl], fill=(255, 255, 255, a))
                cap = S['cap']
                if cap and abs(s['cub']).sum() == 1 and state[i] == 'W':  # centre cap and a generic emblem
                    cs = S['tile'] * cap['size']
                    d.polygon([P(u, v) for u, v in rounded(cs, cs * 0.3)], fill=tuple(int(min(255, v * lit)) for v in cap['color']))
                    em = cap['emblem']; e = cs * 0.5
                    if len(em) == 4:
                        for k, ec in enumerate(em):
                            ox, oy = (-1 if k % 2 == 0 else 1) * e * 0.55, (-1 if k < 2 else 1) * e * 0.55
                            d.polygon([P(ox + u, oy + v) for u, v in rounded(e * 0.42, e * 0.12)], fill=tuple(int(v * lit) for v in ec))
                    else:
                        ec = tuple(int(v * lit) for v in em[0])
                        d.polygon([P(u * 0.9, v * 0.9) for u, v in rounded(e, e * 0.25)], outline=ec, width=max(2, ss * 2))
                        d.polygon([P(u * 0.35, v * 0.35 + e * 0.15) for u, v in rounded(e, e * 0.3)], fill=ec)
                p = proj(Rb @ s['ctr']); fz = float(nw @ (np.array([0, 0, dist]) - R @ (Rb @ s['ctr']))) / np.linalg.norm(np.array([0, 0, dist]) - R @ (Rb @ s['ctr']))
                truth['stickers'].append({'i': i, 'at': [p[0] / Wb, p[1] / Hb], 'color': state[i], 'turning': slab, 'facing': round(fz, 3)})
    img = Image.alpha_composite(img, glow.filter(ImageFilter.GaussianBlur(ss * 4)))
    d = ImageDraw.Draw(img)
    for fc in FACES:
        n, pf = FD[fc]; n = np.array(n, float)
        nz = (R @ n)[2]
        if nz <= 0.08: continue
        right = np.array(pf(0, 1), float) - np.array(pf(0, 0), float); down = np.array(pf(1, 0), float) - np.array(pf(0, 0), float)
        c0 = np.array(pf(1, 1), float) + 0.5 * n
        truth['faces'][fc] = {'corners': [[p[0] / Wb, p[1] / Hb] for p in (proj(c0 + a * 1.5 * right + b * 1.5 * down) for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1)))], 'facing': float(nz)}
    if hands:  # stickers under a hand are covered
        for e in ((cx - 150 * ss, cy + 25 * ss, cx - 92 * ss, cy + 130 * ss), (cx + 92 * ss, cy + 25 * ss, cx + 150 * ss, cy + 130 * ss)):
            ex, ey, ax2, ay2 = (e[0] + e[2]) / 2, (e[1] + e[3]) / 2, (e[2] - e[0]) / 2 + 6 * ss, (e[3] - e[1]) / 2 + 6 * ss
            for st in truth['stickers']:
                if ((st['at'][0] * Wb - ex) / ax2) ** 2 + ((st['at'][1] * Hb - ey) / ay2) ** 2 < 1: st['covered'] = True
        d.ellipse([cx - 150 * ss, cy + 25 * ss, cx - 92 * ss, cy + 130 * ss], fill=(210, 160, 130)); d.ellipse([cx + 92 * ss, cy + 25 * ss, cx + 150 * ss, cy + 130 * ss], fill=(210, 160, 130))
    out = img.convert('RGB').resize((W, H), Image.LANCZOS)
    rng = np.random.default_rng(seed)
    a = (np.asarray(out) * tint).astype(np.int16) + rng.integers(-4, 5, (H, W, 3))
    return np.clip(a, 0, 255).astype(np.uint8), truth


START = json.load(open(os.path.join(HERE, 'fixtures', 'state.json')))['state']
MOVES = [{'move': 'R', 'f0': 10, 'f1': 22}, {'move': "U'", 'f0': 30, 'f1': 40}]


def sequence(style, n=48, seed=0, lighting='even'):
    """Frames of the cube turning slowly and doing MOVES: yields (frame index, image, truth). With harsh lighting the
    cube also swings further, so each face's light changes a lot over the clip."""
    swing = 14 if lighting == 'even' else 40
    for k in range(n):
        t = k / 30
        R = rot(math.radians(-38 + swing * math.sin(t * 0.9 + seed)), math.radians(30 + 6 * math.sin(t * 1.1 + seed)))
        st = apply_moves(START, [m['move'] for m in MOVES if m['f1'] <= k])
        img, tr = render(style, st, R, turning(k, MOVES), seed=k, lighting=lighting)
        yield k, img, tr


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--stills', help='write one picture per style and a contact sheet to this folder')
    ap.add_argument('--frames', help='write raw RGB frames (frames.rgb) and truth.json for --style to this folder')
    ap.add_argument('--style', default='classic', choices=sorted(STYLES))
    ap.add_argument('--n', type=int, default=48)
    ap.add_argument('--lighting', default='even', choices=['even', 'harsh'])
    a = ap.parse_args()
    if a.stills:
        os.makedirs(a.stills, exist_ok=True); tiles = []
        for k, sid in enumerate(STYLES):
            R = rot(math.radians(-36), math.radians(28))
            img, _ = render(sid, START, R, hands=False, W=480, H=360, focal=480)
            img2, _ = render(sid, START, R, turning(16, MOVES), hands=False, W=480, H=360, focal=480)
            Image.fromarray(img).save(os.path.join(a.stills, f'{sid}.png'))
            pair = Image.new('RGB', (960, 392), (24, 26, 32)); pair.paste(Image.fromarray(img), (0, 32)); pair.paste(Image.fromarray(img2), (480, 32))
            ImageDraw.Draw(pair).text((10, 10), STYLES[sid]['name'] + '   (right: turning R)', fill=(230, 230, 230))
            tiles.append(pair)
        sheet = Image.new('RGB', (960, 392 * len(tiles)))
        for k, t in enumerate(tiles): sheet.paste(t, (0, 392 * k))
        sheet.save(os.path.join(a.stills, 'sheet.png')); print('wrote', len(tiles), 'styles to', a.stills)
    if a.frames:
        os.makedirs(a.frames, exist_ok=True); truth = []
        with open(os.path.join(a.frames, 'frames.rgb'), 'wb') as fh:
            for k, img, tr in sequence(a.style, a.n, lighting=a.lighting):
                fh.write(img.tobytes()); truth.append(tr)
        json.dump({'style': a.style, 'lighting': a.lighting, 'name': STYLES[a.style]['name'], 'colors': STYLES[a.style]['colors'], 'w': 640, 'h': 360, 'moves': MOVES, 'start_state': START, 'frames': truth},
                  open(os.path.join(a.frames, 'truth.json'), 'w'))


if __name__ == '__main__':
    main()
