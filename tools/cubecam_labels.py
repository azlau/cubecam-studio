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
        return a["corners"], a["occluded"], True, not a.get("auto")
    if prev + 1 >= len(ks) or ks[prev + 1].get("gap"):
        return None
    b = ks[prev + 1]
    u = (f - a["f"]) / (b["f"] - a["f"])
    corners = [[p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u] for p, q in zip(a["corners"], b["corners"])]
    # interpolated frames count as reviewed only if both keyframes around them were
    return corners, a["occluded"], False, not a.get("auto") and not b.get("auto")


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
            H = homography(corners)
            stickers = []
            for k in range(9):
                x, y = H((k % 3 + 0.5) / 3, (k // 3 + 0.5) / 3)
                stickers.append({"x": round(x, 5), "y": round(y, 5), "color": colors[k], "occluded": k in occluded})
            out.setdefault(f, []).append({
                "face": t["face"], "track": t["id"], "keyframe": is_key, "reviewed": reviewed,
                "corners": [[round(p[0], 5), round(p[1], 5)] for p in corners], "stickers": stickers,
            })
    return [{"recording": labels.get("recording", rec_dir.name), "frame": f, "t_us": times[f] if times else None,
             "cube_state": state, "state_valid": labels["cube"].get("valid"), "faces": out[f]} for f in sorted(out)]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("path", help="dataset folder (with recordings/) or a single recording folder")
    ap.add_argument("--frames", help="write one JSON line per labeled frame to this file")
    args = ap.parse_args()
    root = Path(args.path)
    recs = [root] if (root / "labels.json").exists() else sorted(p for p in (root / "recordings").iterdir() if (p / "labels.json").exists())
    rows, total_s = [], 0.0
    for r in recs:
        meta = json.loads((r / "meta.json").read_text()) if (r / "meta.json").exists() else {}
        total_s += (meta.get("video") or {}).get("duration_s") or 0
        rr = expand(r)
        faces = {fc["face"] for row in rr for fc in row["faces"]}
        print(f"{r.name}: {len(rr)} labeled frames, faces {''.join(sorted(faces, key=FACES.index)) or '-'}", file=sys.stderr)
        rows += rr
    print(f"{len(recs)} recordings, {total_s / 60:.1f} min of video, {len(rows)} labeled frames, "
          f"{sum(len(x['faces']) for x in rows)} face instances", file=sys.stderr)
    if args.frames:
        with open(args.frames, "w") as fh:
            for row in rows:
                fh.write(json.dumps(row) + "\n")
        print(f"wrote {args.frames}", file=sys.stderr)


if __name__ == "__main__":
    main()
