#!/usr/bin/env python3
"""Reference loader for CubeCam Studio datasets.

Expands the keyframed face tracks in labels.json into per-frame labels:
for every labeled frame, every visible face with its 4 image corners and the
image position, color and visibility of each of its 9 stickers.

Usage:
    python3 cubecam_labels.py <dataset folder or recording folder> [--frames out.jsonl]

Only the Python standard library is needed.
"""
import argparse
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


def track_at(track, f):
    """Corners and occluded stickers of a track at frame f, or None if the face is not labeled there."""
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
    out = {}
    for t in labels.get("tracks", []):
        ks = t["keyframes"]
        if not ks:
            continue
        colors = face_stickers(state, t["face"], t["rot"])
        for f in range(ks[0]["f"], ks[-1]["f"] + 1):
            at = track_at(t, f)
            if not at:
                continue
            corners, occluded, is_key, reviewed = at
            kf = next((x for x in t["keyframes"] if x["f"] == f), None) if is_key else None
            H = homography(corners)
            stickers = []
            for k in range(9):
                x, y = H((k % 3 + 0.5) / 3, (k // 3 + 0.5) / 3)
                stickers.append({"x": round(x, 5), "y": round(y, 5), "color": colors[k], "occluded": k in occluded})
            out.setdefault(f, []).append({
                "face": t["face"], "track": t["id"], "keyframe": is_key, "reviewed": reviewed,
                **({"src": kf.get("src") or ("detect" if kf.get("auto") else None)} if kf else {}),
                "corners": [[round(p[0], 5), round(p[1], 5)] for p in corners], "stickers": stickers,
            })
    return [{"recording": labels.get("recording", rec_dir.name), "frame": f, "t_us": times[f] if times else None,
             "cube_state": state, "state_valid": labels["cube"].get("valid"), "faces": out[f]} for f in sorted(out)]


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
