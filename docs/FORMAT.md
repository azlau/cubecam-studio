# Dataset format

A dataset is a plain folder. Every recording is self-contained, so recordings can be copied, moved, backed up or deleted one at a time.

```
my-cube-dataset/
  dataset.json
  README.md
  recordings/
    20261205_193012_desk-lamp/
      video.webm
      frames.json
      meta.json
      labels.json
      thumb.jpg
```

The folder name of a recording is its id: local start time `YYYYMMDD_HHMMSS`, plus an optional slug of the name.

## Conventions

- **Image coordinates** are normalized: `x` and `y` in 0..1, origin at the top-left of the stored (unmirrored) video frame. Multiply by the video width/height for pixels.
- **Frames** are identified by index `f` into `frames.json` → `timestamps_us`. Each label keyframe also stores `t_us` (the same timestamp) for safety.
- **Colors** are single letters: `W` white, `Y` yellow, `R` red, `O` orange, `G` green, `B` blue, `?` unknown.
- **Cube state** is a 54-character string in Kociemba facelet order `U1..U9 R1..R9 F1..F9 D1..D9 L1..L9 B1..B9`. Each face is read row by row as you look straight at it: U with B at the top, D with F at the top, R/F/L/B with U at the top. Face letters refer to the cube held as `cube.orientation` says: U is the face whose center was on top, F the one in front. Track `face` letters use the same frame, so a track's face is found by its center color.

## video.webm

- Video: VP9 (`vp09.00.31.08` for ≤720p) or AV1, variable bitrate, recorded with WebCodecs.
- **A keyframe every second**, so seeking to any frame decodes at most ~30 frames.
- Optional Opus audio (32 kbps mono) for turn-click detection.
- Timestamps start at 0 at the first video frame.

| Preset | Resolution | VP9 | AV1 | ≈ size per minute (VP9) |
|---|---|---|---|---|
| Compact | 1280×720 @ 30 | 1.0 Mbps | 0.7 Mbps | 7.5 MB |
| Standard | 1280×720 @ 30 | 2.0 Mbps | 1.4 Mbps | 15 MB |
| High | 1920×1080 @ 30 | 5.0 Mbps | 3.5 Mbps | 37.5 MB |

The camera may deliver a lower resolution than requested; `meta.json` records what was actually captured.

## frames.json

```json
{ "format": "cubecam-frames", "version": 1, "count": 1203, "timestamps_us": [0, 33366, 66733, ...] }
```

The exact presentation time of every encoded frame. Webcams deliver a slightly variable frame rate, so use these timestamps rather than `index / fps`. Frames dropped because the encoder fell behind are not listed. Their count is in `meta.json` → `video.dropped_frames`.

## meta.json

```json
{
  "format": "cubecam-recording", "version": 1,
  "id": "20261205_193012_desk-lamp", "name": "Desk lamp", "created": "2026-12-05T19:30:12.004Z",
  "video": {
    "width": 1280, "height": 720, "fps_nominal": 30, "frames": 1203, "dropped_frames": 0,
    "duration_s": 40.1, "size_bytes": 5012345,
    "encoder": { "codec": "vp09.00.31.08", "container": "webm", "bitrate": 1000000, "keyframe_interval_s": 1,
                 "audio": { "codec": "opus", "bitrate": 32000 } },
    "clock": { "video_offset_us": -1424785300, "audio_offset_us": 301 }
  },
  "camera": { "label": "FaceTime HD Camera", "width": 1280, "height": 720, "frame_rate": 30,
              "auto_adjust": "White balance: locked · Exposure: locked" },
  "conditions": { "lighting": "Desk lamp", "light_direction": "Side", "location": "Desk",
                  "background": ["Busy room"], "cube": "GAN 356, stickerless", "notes": null }
}
```

Clips added with `tools/add_video.py` have no `camera` details or `clock`, `app` is `"add_video.py"`, and they carry a `source`:

```json
"source": { "kind": "url", "url": "https://www.youtube.com/watch?v=…", "site": "Youtube", "video_id": "…",
            "title": "…", "channel": "…", "license": "Creative Commons Attribution license (reuse allowed)",
            "start_s": 83.0, "end_s": 105.0, "original": { "width": 1920, "height": 1080, "fps": 60 },
            "added": "2026-12-06T15:04:05+00:00" }
```

`kind` is `url` or `file` (then `url`, `site`, `video_id` and `channel` are null and `title` is the file name). Clips captured in the app (Add video → Capture here) have `"method": "capture"`, `app` `"CubeCam Studio (clip capture)"`, and their `frames.json` also has `source_time_s`: for every frame, the time it showed in the original video (YouTube reports this coarsely, so treat it as approximate there). `start_s`/`end_s` are the clip's range in the original video (null: from the start / to the end). Frame 0 of the clip is the frame at `start_s`.

Recordings imported from the cubed-data-v1 dataset with `tools/import_cubed.py` have `app` `"import_cubed.py"` and a source of kind `dataset`:

```json
"source": { "kind": "dataset", "site": "Hugging Face", "dataset": "cubed-core/cubed-data-v1", "capture_id": "bef12b32…",
            "tag": "gtD1s", "url": "https://huggingface.co/datasets/cubed-core/cubed-data-v1/tree/main/captures/…",
            "title": "cubed-core/cubed-data-v1 · gtD1s", "license": "CC BY-SA 4.0", "attribution": "Manas (https://github.com/KingBobJoeIV)",
            "original": { "width": 1080, "height": 1920, "fps": 120 }, "added": "…" }
```

Their `labels.json` starts with the cube state set to the capture's scrambled start state (`cube.source` `scramble`), and the folder has `reference/moves.json`: the true moves from the smart cube's Bluetooth log. These are reference data for testing tools, not labels:

```json
{ "format": "cubecam-reference-moves", "version": 1, "license": "CC BY-SA 4.0", "attribution": "…",
  "start_state": "OYYGWOBWY…", "scramble": "R' L2 F …", "fps": 120, "frame_step": 1, "offset_ms": -30730.7,
  "moves": [ { "move": "U", "t_ms": 31681, "frame": 120, "frame_source": "…" }, … ],
  "orientations": [ { "t_ms": 31600, "quat": [0.81, -0.20, -0.21, 0.51] }, … ],
  "align": { "offset_ms": -30701.7, "score": 0.77, "runner_up": 0.33, "median_frame_error": 4 } }
```

`t_ms` is the cube's time (ms from its session start); `frame` is the move's frame in this recording, where known (capture gtD1 ships frame-indexed moves, estimated from the video by the dataset's author) or estimated with `--align`; video time = `t_ms + offset_ms`. `frame_step` is 2 when every second frame was kept. `align` (with `--align`) is the estimate from the video's motion: `score` is the mean motion z-score at the move times and `runner_up` the best offset more than 0.3 s away; `median_frame_error` compares with known frames. `orientations` are the cube's own orientation quaternions as the dataset gives them (component order not documented there), in the cube's sensor frame, not the camera's. Moves use the same notation and directions as the app; replayed from `start_state` they end solved.

`clock` holds the offsets used to put camera and microphone timestamps on one clock (`performance.now()`). They are recorded so audio/video alignment can be corrected later if needed.

## labels.json

```json
{
  "format": "cubecam-labels", "version": 1, "recording": "20261205_193012_desk-lamp",
  "updated": "2026-12-05T20:02:41.511Z", "frame_count": 1203, "frame_times": "frames.json",
  "cube": {
    "state": "OOBOWWOYBYRYORGYBRWGRWGBBYRWRGRYYRGBGWGROBWBOOYYWBGWOG",
    "source": "scramble", "scramble": "R U2 F' L D2 B R' U F2 D' L2 B' U R2 F D L' B2 U' R",
    "orientation": { "top": "W", "front": "G" },
    "valid": true, "unknown_stickers": 0
  },
  "moves": [
    { "move": "R'", "f0": 312, "f1": 326, "t0_us": 10400000, "t1_us": 10866667, "src": "human", "updated": "…" },
    { "move": "U", "f0": 340, "f1": 352, "t0_us": 11333333, "t1_us": 11733333, "src": "reference", "reviewed": false }
  ],
  "tracks": [
    {
      "id": "byxef02r", "face": "U", "rot": 0, "colors": "OOBOWWOYB",
      "keyframes": [
        { "f": 60, "t_us": 2000000, "corners": [[0.331, 0.209], [0.597, 0.096], [0.773, 0.342], [0.452, 0.530]], "occluded": [] },
        { "f": 90, "t_us": 3000000, "corners": [[0.317, 0.210], [0.567, 0.087], [0.768, 0.278], [0.483, 0.479]], "occluded": [6, 7] },
        { "f": 140, "t_us": 4666667, "gap": true, "corners": [...], "occluded": [] }
      ]
    }
  ]
}
```

### Cube state

`cube.source` is `solved`, `scramble` (applied to a solved cube) or `manual` (painted or read from the video). `cube.orientation` gives the center colors on top and in front for `solved` and the scramble; the app's default is white top, green front (`{"top": "W", "front": "G"}`), the csTimer/WCA convention, which is also what label files written before this field existed used. To compare scrambles across recordings held differently, rewrite the moves so each one turns the face with the same center color. `valid` is true only when all 54 stickers are known and the state is reachable: every color appears 9 times, all pieces are real and unique, and the corner twist, edge flip and permutation parity are consistent.

`cube.sections` (optional): `[{ "f": 100, "state": "…", "source": "turns" }]`, the cube's state set again from frame `f` on (a cube scrambled again, or turned without the turns in `moves`). The state on a frame is that of the section it is in (`cube.state` before the first one), with each move that ends after the section starts and by that frame applied. `source` is `solved`, `scramble` (with `scramble`), `manual`, or `turns`: only the centers known (the other stickers `?`), for a solve labeled for its faces only. The centers are the same in every section (they name the faces). Files written by the first version have `cube.turns_from: f` instead, read as a `turns` section from `f`.

### Moves

`cube.state` is the start state: the cube before the first move. `moves` (optional) lists the layer turns in the video, sorted and not overlapping: `move` is a face turn (`U R F D L B`, with `'` for counterclockwise and `2` for a half turn, seen from that face; slice and wide moves are written as face turns, since face tracks follow the centers; `?` is a turn whose kind was not given (the annotator's X): from its `f1` on only the centers are known, the other stickers `?`, and during it any sticker but a center may move), `f0` the first frame where the layer turns and `f1` the frame where it is done. The cube state on frame `f` is the start state with every move whose `f1 <= f` applied; during a move (`f0 <= f < f1`) it is the state before it, with that layer turning. The layer's angle on frame `f` is eased from 0 to 90° (180° for a half turn) between `f0` and `f1`: with `u = (f - f0) / (f1 - f0)`, angle = 90° × `u²(3 − 2u)` × (1, −1 or 2 for `X`, `X'`, `X2`), clockwise seen from outside the face; in cube coordinates the layer turns by minus that angle about the face's outward axis. Track `colors` are the start state's. `src` is `human` or `reference` (loaded from `reference/moves.json`); moves not made by a person carry `reviewed`, false until someone changes or confirms them.

### Labeling time

`annotation_time` (optional): `active_s` is the active time spent labeling the recording in the app, all sessions together, in seconds. Every input (click, drag, key, wheel) and every frame shown during playback adds the time since the previous one; pauses longer than 20 seconds count as 20 seconds, so breaks barely count. `by` splits it per annotator name, for the time a name was set. Undo does not change it.

### Face tracks

A **track** follows one physical face of the cube through time. There is at most one track per face; a face that leaves the view and comes back stays in the same track, with a `gap` on the keyframe where it reappears.

- `face`: which face (`U R F D L B`), i.e. which center the face has in the state.
- `rot`: how many clockwise quarter turns the face appears rotated in the image. The image-local sticker at row `r`, column `c` is canonical facelet `localToCanon(r, c, rot)` of that face.
- `colors`: the 9 sticker colors in image-local order (row-major from the `TL` corner), derived from `state`, `face` and `rot` at save time.
- `keyframes[].corners`: the face's outer corners as `[TL, TR, BR, BL]`, in the face's image-local order. When the face reappears turned differently in the image, its keyframes list the corners starting from a different image corner, so `rot` stays valid for the whole track.
- `keyframes[].occluded`: image-local sticker indices (0..8) that are covered (fingers, glare) from this keyframe until the next one. Set by a person only; the tracker leaves it empty (versions before December 2026 filled it from appearance changes, often wrongly).
- `keyframes[].gap`: the face is not labeled between the previous keyframe and this one (it left the view or was hidden).
- `keyframes[].src`: how the keyframe was made. `human`: corners placed by a person (N, or dragging on an interpolated frame). `interp`: a person added it on an interpolated frame with K without moving anything. `detect`: the face detector. `track`: the face tracker (T in the annotator: tracked from the face's previous or next keyframe to this frame), or the cube tracker (B: projected from the tracked cube pose). `pose`: predicted from the cube's 3D pose fitted to the other faces on the frame, and added by a person's click. `cube`: written by Fit cube in the annotator, from a whole-cube pose a person placed by dragging cube corners. Missing in files from before this field existed, meaning unknown.
- `keyframes[].reviewed`: only on `detect`, `track` and `pose` keyframes. `false` until a person accepts, edits or marks the keyframe reviewed (K). Treat unreviewed keyframes as lower-confidence labels, or drop them. Older files used `"auto": true` for an unreviewed detector keyframe.
- `keyframes[].proposal`: only on `detect`, `track` and `pose` keyframes that a person changed afterwards: the tool's original `face`, `corners` and `occluded`. Unlike the keyframe's own fields, these use the face's fixed order: `corners` are the corners at facelets 0, 2, 8 and 6 of that face (clockwise in the net), and `occluded` lists facelet indices. So listing the same corners differently (merging tracks, lining up corners) does not count as a change, while a moved corner, a turn (R) or a move to another face does. `tools/cubecam_labels.py --edits` turns this into the amount of editing per keyframe.
- `keyframes[].updated`, `keyframes[].by`: when a person last changed or confirmed the keyframe, and who, if an annotator name was set in the app (Details tab). Both are optional.

**Interpolation:** a track is labeled on every frame from its first to its last keyframe, except inside gaps. Between two keyframes, the corners are interpolated linearly (or along the 3D pose, see 3D pose below) and `occluded` is taken from the earlier keyframe. Sticker centers are found by mapping cell centers `((c + 0.5) / 3, (r + 0.5) / 3)` of the unit square through the homography defined by the four corners.

Keyframes are exact. Interpolated frames are approximate: they are good when keyframes are close together relative to how fast the cube moves. Use `keyframe: true` rows as the highest-quality labels.

### 3D pose

`pose` (optional) is derived from the face corners at save time; the corners stay the labels. The cube is a rigid cube with edge length 1 centered at the origin, in cube coordinates: x toward R, y toward U, z toward F. The camera is a pinhole with square pixels and its principal point at the image center, x right, y down, z forward. A cube point X appears at pixel `(f·Xc/Zc + W/2, f·Yc/Zc + H/2)` with `Xc = R·X + t`, where pixel 0..W spans the image like the labels' 0..1.

- `camera.focal_px`: the recording's focal length `f` in pixels: the median of fits on frames where 2 or more faces are labeled (keyframes or interpolated). `camera.focal_frames`: how many fits it comes from; with fewer than 3 the frames are fitted with their own focal length.
- `interpolation`: `pose` when the annotator showed faces between keyframes following the interpolated 3D pose (see below), `linear` when it used straight lines.
- `frames[]`: one entry per pose node: every frame where 2 or more faces are keyframes and fit one cube, and every frame where a single face is a keyframe and its pose could be fitted (with the recording's focal length, its tilt chosen from the poses nearby). `faces`: which faces the fit used. `rotation`: R as a rotation vector (axis × angle in radians, Rodrigues). `translation`: t in cube edge lengths. `rms_px`: how far the labeled corners are from the fitted cube's corners (root mean square, pixels); a few pixels or more means a face is labeled wrong or the cube is turning layers. `focal_px`: only when the frame was fitted with its own focal length.
- **3D interpolation** (`interpolation: pose`): between two keyframes of a track that both have a pose frame, the face is projected from the pose interpolated between all pose frames (cubic Hermite through them with Catmull–Rom tangents, for translation and for rotation as a rotation vector relative to the pose frame before), plus the two keyframes' offsets from their own pose frames, blended linearly by position between them. So the face passes exactly through both keyframes. Elsewhere, linear interpolation as above. `tools/cubecam_labels.py` implements both.
- Faces are fitted with their corners in the face's fixed order (facelets 0, 2, 8, 6), so the fit also checks that each face is the right face and turned the right way.

### Color model

`color_model` (optional) is the recording's sticker colors, from **Calibrate colors** (js/colors.js): `colors.<W|Y|R|O|G|B>` with `mean` (CIE Lab, D65) and `cov` (Lab covariance as `[LL, La, Lb, aa, ab, bb]`) of that color under average light, and `n` (stickers it was learned from); `n` (stickers used), `left_out` (labeled stickers that fit no color: fingers, glare), `keyframes` (frames read), `faces` (face-frames), `updated`. Colors with few samples lean on typical webcam colors.

To read a sticker: take its mean sRGB, convert to linear RGB, divide by the face's gain, convert to Lab, and compare with each color's Gaussian; an "other" class with a flat density (prior 0.08 over a 100 × 128 × 128 Lab box) takes fingers and glare. The gain is shared by the stickers of one face on one frame (its light): the one that makes them fit best, searched from 0.41 to 2.46 with a log-normal prior (σ 0.35) around 1.


`tools/cubecam_labels.py` (Python standard library only) expands every recording into one JSON line per labeled frame:

```bash
python3 tools/cubecam_labels.py /path/to/my-cube-dataset --frames frames.jsonl
```

```json
{"recording": "20261205_193012_desk-lamp", "frame": 75, "t_us": 2500000, "cube_state": "OOB…", "state_valid": true,
 "faces": [{"face": "U", "track": "byxef02r", "keyframe": false, "reviewed": true, "corners": [[...], ...],
            "stickers": [{"x": 0.40, "y": 0.22, "color": "O", "occluded": false}, ...]}]}
```

`cube_state` is the state on that frame (the start state with the moves finished by then applied), and frames inside a move have `"turning": "R'"`. On those frames the turning face's stickers are placed turned about its center by the layer's angle, and stickers on a side face's turning strip carry `"moving": true` (during a turn of unknown kind, `"turning": "?"`, every sticker but the center does) (their `x`, `y` are where they were before the move: they have left the face's plane, so use the pose to place them, or leave them out). In Python, `state_at(labels, f)`, `move_at(labels, f)` and `apply_moves(state, moves)` do the same.

`reviewed` is false when the frame comes from a keyframe a tool added that nobody has checked yet (or lies between two keyframes, either of which is unchecked). Keyframe rows also carry `src`.

`--edits edits.jsonl` writes one line per keyframe with its source, review state, annotator, and, for corrected tool keyframes, how much was changed:

```json
{"recording": "20261205_193012_desk-lamp", "track": "byxef02r", "face": "U", "frame": 60, "src": "track", "reviewed": true, "by": "AL",
 "edit": {"face_changed": false, "turn": 0, "corner_px_max": 3.4, "corner_px_mean": 1.9, "occluded_changed": 1}}
```

`turn` is how many quarter turns the sticker layout was turned; corner distances are in video pixels after taking out that turn. The summary printed at the end gives, per source, how many keyframes were corrected and the mean corner correction: a direct measure of how well the detector and tracker do on your footage.

To get the image for a frame, decode `video.webm` and pick the frame whose timestamp equals `t_us` (e.g. with PyAV or `ffmpeg -ss`). Seeking is cheap because of the 1 s keyframe interval.
