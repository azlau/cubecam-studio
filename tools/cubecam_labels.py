#!/usr/bin/env python3
"""Reference loader for CubeCam Studio datasets.

Expands the keyframed face tracks in labels.json into per-frame labels:
for every labeled frame, every visible face with its 4 image corners and the
image position, color and visibility of each of its 9 stickers. With moves labeled, every
frame has its own cube state (the start state with the moves finished by then applied).

Usage:
    python3 cubecam_labels.py <dataset folder or recording folder> [--frames out.jsonl]

Only the Python standard library is needed.
"""
import argparse
import math
import json
import sys
from pathlib import Path

FACES = "URFDLB"


def local_to_canon(r, c, rot):
    """Canonical facelet index (0..8) shown at image-local cell (r, c) of a face rotated `rot` quarter turns."""
    for _ in range(rot & 3):
        r, c = 2 - c, r
    return r * 3 + c


def face_stickers(state, face, rot):
    base = FACES.index(face) * 9
    return [state[base + local_to_canon(r, c, rot)] for r in range(3) for c in range(3)]


CORNER_CELLS = [0, 2, 8, 6]


def canon_pose(corners, occluded, rot):
    """Corners in the face's own fixed order (at facelets 0, 2, 8, 6) and covered stickers as facelet indices."""
    out = [None] * 4
    for i, p in enumerate(corners):
        c = CORNER_CELLS[i]
        out[CORNER_CELLS.index(local_to_canon(c // 3, c % 3, rot))] = p
    return out, sorted(local_to_canon(c // 3, c % 3, rot) for c in occluded)


def is_reviewed(k):
    return not k.get("auto") and k.get("reviewed") is not False


def edit_amount(k, face, rot, size):
    """How much a person changed a tool's proposal for keyframe k, or None if it has no recorded proposal.

    turn: quarter turns (0-3) the sticker layout was turned; corner_px_*: corner movement in video pixels,
    after taking out that turn; occluded_changed: stickers marked or unmarked as covered; face_changed: moved to
    another face (corner distances are then still reported, but the stickers were reassigned)."""
    P = k.get("proposal")
    if not P:
        return None
    W, H = size
    now, occ = canon_pose(k["corners"], k.get("occluded", []), rot)
    d = lambda a, b: ((a[0] - b[0]) * W) ** 2 + ((a[1] - b[1]) * H) ** 2
    # canonical corner order around the face: 0, 2, 8, 6 is clockwise, so a turn is a cyclic shift
    best = min(range(4), key=lambda s: sum(d(now[(i + s) % 4], P["corners"][i]) for i in range(4)))
    dist = [d(now[(i + best) % 4], P["corners"][i]) ** 0.5 for i in range(4)]
    return {"face_changed": P["face"] != face, "turn": best, "corner_px_max": round(max(dist), 2),
            "corner_px_mean": round(sum(dist) / 4, 2), "occluded_changed": len(set(occ) ^ set(P.get("occluded", [])))}


def homography(q):
    """Projective map of the unit square onto quad q = [TL, TR, BR, BL]."""
    (x0, y0), (x1, y1), (x2, y2), (x3, y3) = q
    dx1, dx2, dx3 = x1 - x2, x3 - x2, x0 - x1 + x2 - x3
    dy1, dy2, dy3 = y1 - y2, y3 - y2, y0 - y1 + y2 - y3
    den = dx1 * dy2 - dx2 * dy1
    g = h = 0.0
    if abs(den) > 1e-12:
        g = (dx3 * dy2 - dx2 * dy3) / den
        h = (dx1 * dy3 - dx3 * dy1) / den
    a, b = x1 - x0 + g * x1, x3 - x0 + h * x3
    d, e = y1 - y0 + g * y1, y3 - y0 + h * y3

    def f(u, v):
        w = g * u + h * v + 1
        return ((a * u + b * v + x0) / w, (d * u + e * v + y0) / w)
    return f


# ---- 3D pose (labels.json "pose", written by the annotator) ----
# Cube with edge 1 centered at the origin: x toward R, y toward U, z toward F. Pinhole camera, principal point at the
# image center, x right, y down, z forward; pixel 0..W spans the image like the labels' 0..1.
FACE_DEF = {
    "U": ((0, 1, 0), lambda r, c: (c - 1, 1, r - 1)), "R": ((1, 0, 0), lambda r, c: (1, 1 - r, 1 - c)),
    "F": ((0, 0, 1), lambda r, c: (c - 1, 1 - r, 1)), "D": ((0, -1, 0), lambda r, c: (c - 1, -1, 1 - r)),
    "L": ((-1, 0, 0), lambda r, c: (-1, 1 - r, c - 1)), "B": ((0, 0, -1), lambda r, c: (1 - c, 1 - r, -1)),
}
CORNERS3D = {f: [tuple(v * 0.5 for v in FACE_DEF[f][1](i // 3, i % 3)) for i in CORNER_CELLS] for f in FACES}


# ---- moves (labels.json "moves"): the state on each frame ----
# labels.cube.state is the start state; each move turns one face layer from frame f0 to f1. On frame f the state is the
# start state with every move whose f1 <= f applied (during a move, the state before it). Same permutations as js/cube.js.
def _turn_perm(face):
    n = FACE_DEF[face][0]
    geo = [(FACE_DEF[f][1](i // 3, i % 3), FACE_DEF[f][0]) for f in FACES for i in range(9)]
    index = {g: i for i, g in enumerate(geo)}
    def cw(v):  # clockwise quarter turn seen from outside the face: -90 degrees about n
        d = sum(a * b for a, b in zip(n, v)); c = (n[1] * v[2] - n[2] * v[1], n[2] * v[0] - n[0] * v[2], n[0] * v[1] - n[1] * v[0])
        return tuple(n[k] * d - c[k] for k in range(3))
    return [index[(cw(p), cw(nv))] if sum(a * b for a, b in zip(p, n)) == 1 else i for i, (p, nv) in enumerate(geo)]


_PERM = {}


def apply_moves(state, moves):
    """Apply face turns ("R", "U'", "F2" ...; a list or a space-separated string) to a 54-sticker state. "?" is a turn
    whose kind is not known (the annotator's X): after it only the centers are known."""
    if isinstance(moves, str):
        moves = moves.split()
    for m in moves:
        if m == "?":
            state = centers_only(state)
            continue
        f, n = m[0], {"": 1, "2": 2, "'": 3}[m[1:]]
        perm = _PERM.get(f) or _PERM.setdefault(f, _turn_perm(f))
        for _ in range(n):
            out = [None] * 54
            for i in range(54):
                out[perm[i]] = state[i]
            state = "".join(out)
    return state


def centers_only(state):
    """Only the centers of a state; the other stickers '?'."""
    return "".join(c if i % 9 == 4 else "?" for i, c in enumerate(state))


def sections(labels):
    """cube.sections ({f, state}: the state set again from frame f on), with cube.turns_from (the first version:
    centers only from there) as one."""
    cube = labels["cube"]
    secs = [x for x in cube.get("sections", []) if isinstance(x.get("f"), int) and len(x.get("state", "")) == 54]
    u = cube.get("turns_from")
    if isinstance(u, int) and u > 0 and not any(x["f"] == u for x in secs):
        secs.append({"f": u, "state": centers_only(cube["state"])})
    return sorted(secs, key=lambda x: x["f"])


def state_at(labels, f):
    """Cube state on frame f: the state of the section it is in (the start state, or a section of cube.sections from its
    frame on) with every move that ended after the section began and by frame f applied."""
    s, f0 = labels["cube"]["state"], -1
    for x in sections(labels):
        if x["f"] <= f:
            s, f0 = x["state"], x["f"]
    return apply_moves(s, [m["move"] for m in sorted(labels.get("moves", []), key=lambda m: m["f1"]) if f0 < m["f1"] <= f])


def layer_of(face):
    """Sticker indices (0..53) on the layer that face turns: its own 9 and the 12 around it."""
    n = FACE_DEF[face][0]
    return {FACES.index(f) * 9 + i for f in FACES for i in range(9) if sum(a * b for a, b in zip(FACE_DEF[f][1](i // 3, i % 3), n)) == 1}


def turn_angle(m, f):
    """How far move m has turned on frame f, in degrees seen from outside its face (clockwise positive), eased like the app."""
    u = max(0.0, min(1.0, (f - m["f0"]) / max(1, m["f1"] - m["f0"])))
    q = -1 if m["move"].endswith("'") else 2 if m["move"].endswith("2") else 1
    return q * 90 * u * u * (3 - 2 * u)


def move_at(labels, f):
    """The move turning on frame f (f0 <= f < f1), or None."""
    return next((m for m in labels.get("moves", []) if m["f0"] <= f < m["f1"]), None)


def rodrigues(w):
    import math
    th = math.sqrt(sum(v * v for v in w))
    if th < 1e-12:
        return [[1, -w[2], w[1]], [w[2], 1, -w[0]], [-w[1], w[0], 1]]
    x, y, z = (v / th for v in w)
    c, s = math.cos(th), math.sin(th)
    C = 1 - c
    return [[c + x * x * C, x * y * C - z * s, x * z * C + y * s], [y * x * C + z * s, c + y * y * C, y * z * C - x * s],
            [z * x * C - y * s, z * y * C + x * s, c + z * z * C]]


def rotvec(R):
    import math
    c = max(-1.0, min(1.0, (R[0][0] + R[1][1] + R[2][2] - 1) / 2))
    th = math.acos(c)
    v = [R[2][1] - R[1][2], R[0][2] - R[2][0], R[1][0] - R[0][1]]
    if th < 1e-9:
        return [x * 0.5 for x in v]
    if math.pi - th < 1e-4:
        i = max(range(3), key=lambda k: R[k][k])
        a = [(R[k][i] + (1 if k == i else 0)) / 2 for k in range(3)]
        n = math.sqrt(sum(x * x for x in a))
        return [x * th / n for x in a]
    return [x * th / (2 * math.sin(th)) for x in v]


def matmul(A, B):
    return [[sum(A[i][k] * B[k][j] for k in range(3)) for j in range(3)] for i in range(3)]


def transpose(A):
    return [[A[j][i] for j in range(3)] for i in range(3)]


def pose_nodes(labels, size):
    """Poses saved by the annotator, sorted by frame: [{f, R, t, focal}], or [] if the file has none."""
    P = labels.get("pose") or {}
    cam = P.get("camera") or {}
    out = []
    for n in P.get("frames", []):
        focal = n.get("focal_px") or cam.get("focal_px")
        if focal:
            out.append({"f": n["f"], "R": rodrigues(n["rotation"]), "t": n["translation"], "focal": focal})
    return out


def interp_pose(nodes, f):
    """Pose at frame f between nodes: cubic Hermite with Catmull-Rom tangents, rotations as rotation vectors relative
    to the node before f (the same curve as the annotator's 3D interpolation)."""
    i = max((k for k, n in enumerate(nodes) if n["f"] <= f), default=-1)
    if i < 0 or i == len(nodes) - 1:
        return nodes[i] if i >= 0 and nodes[i]["f"] == f else None
    a, b = nodes[i], nodes[i + 1]
    if a["f"] == f:
        return a
    R0t = transpose(a["R"])
    fr = [None if not (0 <= k < len(nodes)) else {"f": nodes[k]["f"], "r": rotvec(matmul(nodes[k]["R"], R0t)), "t": nodes[k]["t"]}
          for k in (i - 1, i, i + 1, i + 2)]

    def tan(p, q, key):
        return [(qv - pv) / (q["f"] - p["f"]) for pv, qv in zip(p[key], q[key])] if p and q else None

    h, u = b["f"] - a["f"], (f - a["f"]) / (b["f"] - a["f"])

    def herm(key):
        p0, p1 = fr[1][key], fr[2][key]
        m0 = tan(fr[0], fr[2], key) or tan(fr[1], fr[2], key)
        m1 = tan(fr[1], fr[3], key) or tan(fr[1], fr[2], key)
        t2, t3 = u * u, u * u * u
        return [(2 * t3 - 3 * t2 + 1) * p0[k] + (t3 - 2 * t2 + u) * h * m0[k] + (-2 * t3 + 3 * t2) * p1[k] + (t3 - t2) * h * m1[k] for k in range(3)]
    return {"f": f, "R": matmul(rodrigues(herm("r")), a["R"]), "t": herm("t"), "focal": a["focal"]}


def project_face(pose, face, rot, size):
    """Image corners (normalized, the track's image order) of a face seen with this pose."""
    W, H = size
    fixed = []
    for X in CORNERS3D[face]:
        q = [sum(pose["R"][i][k] * X[k] for k in range(3)) + pose["t"][i] for i in range(3)]
        if q[2] <= 1e-6:
            return None
        fixed.append(((pose["focal"] * q[0] / q[2] + W / 2) / W, (pose["focal"] * q[1] / q[2] + H / 2) / H))
    return [fixed[CORNER_CELLS.index(local_to_canon(c // 3, c % 3, rot))] for c in CORNER_CELLS]


def track_at(track, f, nodes=None, size=None):
    """Corners and occluded stickers of a track at frame f, or None if the face is not labeled there.
    With pose nodes (labels.json "pose" with "interpolation": "pose"), frames between two keyframes that both have a
    pose follow the interpolated pose, blended with the keyframes' offsets from it, as in the annotator."""
    ks = track["keyframes"]
    prev = None
    for i, k in enumerate(ks):
        if k["f"] <= f:
            prev = i
    if prev is None:
        return None
    a = ks[prev]
    if a["f"] == f:
        return a["corners"], a["occluded"], True, is_reviewed(a)
    if prev + 1 >= len(ks) or ks[prev + 1].get("gap"):
        return None
    b = ks[prev + 1]
    u = (f - a["f"]) / (b["f"] - a["f"])
    corners = [[p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u] for p, q in zip(a["corners"], b["corners"])]
    by_f = {n["f"]: n for n in nodes or []}
    if a["f"] in by_f and b["f"] in by_f:
        ip = interp_pose(nodes, f)
        pf, pa, pb = (project_face(x, track["face"], track["rot"], size) if x else None for x in (ip, by_f[a["f"]], by_f[b["f"]]))
        if pf and pa and pb:
            corners = [[pf[n][d] + (a["corners"][n][d] - pa[n][d]) * (1 - u) + (b["corners"][n][d] - pb[n][d]) * u for d in (0, 1)] for n in range(4)]
    # interpolated frames count as reviewed only if both keyframes around them were
    return corners, a["occluded"], False, is_reviewed(a) and is_reviewed(b)


def video_size(rec_dir):
    meta_file = Path(rec_dir) / "meta.json"
    v = (json.loads(meta_file.read_text()).get("video") or {}) if meta_file.exists() else {}
    return v.get("width") or 1, v.get("height") or 1


def edits(rec_dir):
    """One entry per keyframe: where it came from, whether it was reviewed, and how much a tool proposal was edited."""
    labels = json.loads((Path(rec_dir) / "labels.json").read_text())
    size, out = video_size(rec_dir), []
    for t in labels.get("tracks", []):
        for k in t["keyframes"]:
            src = k.get("src") or ("detect" if k.get("auto") else None)
            out.append({"track": t["id"], "face": t["face"], "frame": k["f"], "src": src, "reviewed": is_reviewed(k),
                        "by": k.get("by"), "edit": edit_amount(k, t["face"], t["rot"], size)})
    return out


def expand(rec_dir):
    rec_dir = Path(rec_dir)
    labels = json.loads((rec_dir / "labels.json").read_text())
    frames_file = rec_dir / "frames.json"
    times = json.loads(frames_file.read_text())["timestamps_us"] if frames_file.exists() else None
    state = labels["cube"]["state"]
    size = video_size(rec_dir)
    nodes = pose_nodes(labels, size) if (labels.get("pose") or {}).get("interpolation") == "pose" else []
    moves = sorted(labels.get("moves", []), key=lambda m: m["f1"])
    cache = {}

    secs = sections(labels)

    def states(f):  # state on frame f, one computation per section and move boundary
        k = (sum(1 for x in secs if x["f"] <= f), sum(1 for m in moves if m["f1"] <= f))
        if k not in cache:
            cache[k] = state_at(labels, f)
        return cache[k]
    out = {}
    for t in labels.get("tracks", []):
        ks = t["keyframes"]
        if not ks:
            continue
        for f in range(ks[0]["f"], ks[-1]["f"] + 1):
            colors = face_stickers(states(f), t["face"], t["rot"])
            at = track_at(t, f, nodes, size)
            if not at:
                continue
            corners, occluded, is_key, reviewed = at
            kf = next((x for x in t["keyframes"] if x["f"] == f), None) if is_key else None
            H = homography(corners)
            stickers, m = [], move_at(labels, f)
            unknown = bool(m) and m["move"] == "?" and f > m["f0"]  # a turn of unknown kind: any sticker but a center may move
            layer = {i for i in range(54) if i % 9 != 4} if unknown else layer_of(m["move"][0]) if m and f > m["f0"] else set()
            for k in range(9):
                u, v = (k % 3 + 0.5) / 3, (k // 3 + 0.5) / 3
                moving = FACES.index(t["face"]) * 9 + local_to_canon(k // 3, k % 3, t["rot"]) in layer
                if moving and not unknown and t["face"] == m["move"][0]:  # the turning face spins about its center
                    a = math.radians(turn_angle(m, f)); du, dv = u - 0.5, v - 0.5
                    u, v, moving = 0.5 + math.cos(a) * du - math.sin(a) * dv, 0.5 + math.sin(a) * du + math.cos(a) * dv, False
                x, y = H(u, v)
                stickers.append({"x": round(x, 5), "y": round(y, 5), "color": colors[k], "occluded": k in occluded,
                                 **({"moving": True} if moving else {})})
            out.setdefault(f, []).append({
                "face": t["face"], "track": t["id"], "keyframe": is_key, "reviewed": reviewed,
                **({"src": kf.get("src") or ("detect" if kf.get("auto") else None)} if kf else {}),
                "corners": [[round(p[0], 5), round(p[1], 5)] for p in corners], "stickers": stickers,
            })
    return [{"recording": labels.get("recording", rec_dir.name), "frame": f, "t_us": times[f] if times else None,
             "cube_state": states(f), "state_valid": labels["cube"].get("valid"),
             **({"turning": move_at(labels, f)["move"]} if move_at(labels, f) else {}), "faces": out[f]} for f in sorted(out)]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("path", help="dataset folder (with recordings/) or a single recording folder")
    ap.add_argument("--frames", help="write one JSON line per labeled frame to this file")
    ap.add_argument("--edits", help="write one JSON line per keyframe (source, review, how much a tool proposal was edited)")
    args = ap.parse_args()
    root = Path(args.path)
    recs = [root] if (root / "labels.json").exists() else sorted(p for p in (root / "recordings").iterdir() if (p / "labels.json").exists())
    rows, total_s, edit_rows, label_s = [], 0.0, [], 0.0
    for r in recs:
        meta = json.loads((r / "meta.json").read_text()) if (r / "meta.json").exists() else {}
        total_s += (meta.get("video") or {}).get("duration_s") or 0
        rr = expand(r)
        faces = {fc["face"] for row in rr for fc in row["faces"]}
        spent = (json.loads((r / "labels.json").read_text()).get("annotation_time") or {}).get("active_s") or 0
        label_s += spent
        print(f"{r.name}: {len(rr)} labeled frames, faces {''.join(sorted(faces, key=FACES.index)) or '-'}"
              + (f", {spent / 60:.0f} min labeling" if spent else ""), file=sys.stderr)
        rows += rr
        edit_rows += [{"recording": r.name, **e} for e in edits(r)]
    print(f"{len(recs)} recordings, {total_s / 60:.1f} min of video, {len(rows)} labeled frames, "
          f"{sum(len(x['faces']) for x in rows)} face instances"
          + (f", {label_s / 60:.0f} min active labeling time ({label_s / total_s:.0f} min per minute of video)" if label_s and total_s else ""), file=sys.stderr)
    by_src = {}
    for e in edit_rows:
        by_src.setdefault(e["src"] or "unknown", []).append(e)
    for src, es in sorted(by_src.items()):
        ed = [e["edit"] for e in es if e["edit"]]
        moved = [x["corner_px_mean"] for x in ed]
        print(f"  keyframes from {src}: {len(es)}, {sum(not e['reviewed'] for e in es)} not reviewed"
              + (f", {len(ed)} corrected (mean corner move {sum(moved) / len(moved):.1f} px, {sum(x['turn'] != 0 for x in ed)} turned, "
                 f"{sum(x['face_changed'] for x in ed)} moved to another face)" if ed else ""), file=sys.stderr)
    if args.edits:
        with open(args.edits, "w") as fh:
            for e in edit_rows:
                fh.write(json.dumps(e) + "\n")
        print(f"wrote {args.edits}", file=sys.stderr)
    if args.frames:
        with open(args.frames, "w") as fh:
            for row in rows:
                fh.write(json.dumps(row) + "\n")
        print(f"wrote {args.frames}", file=sys.stderr)


if __name__ == "__main__":
    main()
