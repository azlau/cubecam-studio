import json, math, os, subprocess, sys
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures')
import numpy as np
from PIL import Image, ImageDraw
W, H, FPS, N = 640, 360, 30, 180
S = json.load(open(os.path.join(OUT, 'state.json')))['state']
RGB = {'W': (232, 234, 228), 'Y': (240, 205, 20), 'R': (190, 20, 35), 'O': (245, 105, 15), 'G': (15, 150, 70), 'B': (20, 65, 175)}
FD = {'U': ((0,1,0), lambda r,c: (c-1,1,r-1)), 'R': ((1,0,0), lambda r,c: (1,1-r,1-c)), 'F': ((0,0,1), lambda r,c: (c-1,1-r,1)),
      'D': ((0,-1,0), lambda r,c: (c-1,-1,1-r)), 'L': ((-1,0,0), lambda r,c: (-1,1-r,c-1)), 'B': ((0,0,-1), lambda r,c: (1-c,1-r,-1))}
FACES = 'URFDLB'
def rot(yaw, pitch):
    cy, sy, cp, sp = math.cos(yaw), math.sin(yaw), math.cos(pitch), math.sin(pitch)
    Ry = np.array([[cy,0,sy],[0,1,0],[-sy,0,cy]]); Rx = np.array([[1,0,0],[0,cp,-sp],[0,sp,cp]])
    return Rx @ Ry
truth = []
ff = subprocess.Popen(['ffmpeg','-loglevel','error','-y','-f','rawvideo','-pix_fmt','rgb24','-s',f'{W}x{H}','-r',str(FPS),'-i','-','-pix_fmt','yuv420p',os.path.join(OUT, 'cube.y4m')], stdin=subprocess.PIPE)
yy, xx = np.mgrid[0:H, 0:W]
bg = np.zeros((H, W, 3), np.uint8)
bg[..., 0] = 70 + 30 * xx / W; bg[..., 1] = 62 + 20 * yy / H; bg[..., 2] = 55
for k in range(N):
    t = k / FPS
    R = rot(math.radians(-35 + 70 * math.sin(t * 0.55)), math.radians(28 + 12 * math.sin(t * 0.8)))
    cx, cy, f, dist = W/2 + 25*math.sin(t*0.7), H/2 + 10*math.cos(t*0.9), 560, 9.0
    def proj(p):
        q = R @ np.array(p, float); s = f / (dist - q[2]); return (cx + s*q[0], cy - s*q[1]), q[2]
    img = Image.fromarray(bg.copy()); d = ImageDraw.Draw(img)
    d.ellipse([W*0.38, H*0.02, W*0.62, H*0.5], fill=(200, 155, 125)); d.rectangle([W*0.25, H*0.55, W*0.75, H], fill=(60, 70, 110))
    # cube body
    polys = []; fr = {}
    for fc in FACES:
        n, pf = FD[fc]
        nz = (R @ np.array(n, float))[2]
        if nz <= 0.08: continue
        n = np.array(n, float)
        right = np.array(pf(0,1), float) - np.array(pf(0,0), float); down = np.array(pf(1,0), float) - np.array(pf(0,0), float)
        c0 = np.array(pf(1,1), float) + 0.5*n
        body = [proj(c0 + a*1.5*right + b*1.5*down)[0] for a,b in ((-1,-1),(1,-1),(1,1),(-1,1))]
        polys.append((nz, body, (12,12,12)))
        cen = []; cols = []
        for i in range(9):
            r, c = divmod(i, 3); ctr = np.array(pf(r,c), float) + 0.5*n
            q = [proj(ctr + a*0.43*right + b*0.43*down)[0] for a,b in ((-1,-1),(1,-1),(1,1),(-1,1))]
            col = RGB[S[FACES.index(fc)*9+i]]; shade = 0.55 + 0.45*nz
            polys.append((nz + 0.001, q, tuple(int(v*shade) for v in col)))
            pc = proj(ctr)[0]; cen.append([pc[0]/W, pc[1]/H]); cols.append(S[FACES.index(fc)*9+i])
        fr[fc] = {'corners': [[p[0]/W, p[1]/H] for p in body], 'centers': cen, 'colors': ''.join(cols), 'nz': nz}
    for _, q, col in sorted(polys, key=lambda x: x[0]):
        d.polygon(q, fill=col)
    # hands holding the cube (partially covering the lower stickers)
    d.ellipse([cx-150, cy+15, cx-85, cy+120], fill=(210, 160, 130)); d.ellipse([cx+85, cy+15, cx+150, cy+120], fill=(210, 160, 130))
    a = np.asarray(img).astype(np.int16) + np.random.randint(-6, 7, (H, W, 3))
    ff.stdin.write(np.clip(a, 0, 255).astype(np.uint8).tobytes())
    truth.append(fr)
ff.stdin.close(); ff.wait()
json.dump(truth, open(os.path.join(OUT, 'truth.json'), 'w'))
print('frames', len(truth), 'visible faces at 0:', list(truth[0].keys()))
