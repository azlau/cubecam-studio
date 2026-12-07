# Roadmap

Ideas that have been discussed but not built yet, roughly in the planned order.

## Next

Suggested order from here (the cubed-data-v1 importer, moves on the timeline and the turning layer are done): color
evidence and move suggestions (steps 3–4), then detection,
tracking through turns and whole-solve decoding (steps 5–6), each measured on the real data.

### Face tracker
Follow a labeled face from frame to frame so fewer keyframes need to be placed by hand.
- Done: T / Shift+T in the annotator (see the README): track to the current frame, one unreviewed keyframe, H points to where interpolation is furthest from the tracked path. On the synthetic test video: corners within 1.3–1.7 px on average (max 4.5 px, the video is drawn without anti-aliasing), about one keyframe per 4 frames, ~45 ms per frame.
- Benchmark: Details → Test the tracker (or `node tools/bench_tracker.cjs <dataset>`) measures it against hand keyframes and against interpolation. On the synthetic video it is not yet better than interpolating keyframes 12 frames apart (median 1.7 vs 1.6 px), and it pulls a side inward when a hand covers a column of stickers.
- Next: fix the covered-column failure, then tune on real recordings with the benchmark; a "track all visible faces" command; tracking in a background worker so the page stays responsive on long videos.

### 3D cube pose
One rigid cube pose per frame instead of separate face outlines. Planned order:
- Done: fit the pose and focal length to 2 or more labeled faces on a frame, predict the other faces (click to add), report faces that do not fit, save the pose in labels.json.
1. Done: **Whole-cube outline:** on every frame with a pose, draw the full cube: all 12 edges (hidden ones faint) and the 54 sticker positions, so disagreements between labels and the cube are easy to see.
2. Done: **3D cube view:** a small panel showing the cube in 3D as the video shows it: the fitted pose, the colors from the cube state (unknown stickers grey), and the camera direction. It follows the playhead, can be dragged to look at the hidden side, and makes wrong faces, turns and colors easy to spot.
3. Done: **Fit cube mode (label the cube, not faces):** drag any visible cube corner and the whole cube refits; a frame with 3 faces needs a few drags instead of 12 corner placements. A cube keyframe stores one pose; face outlines are derived from it (still saved as corners, so the label format stays the same). Single faces can still be adjusted where the real cube differs (rounded corners, lens distortion).
4. Done: **Pose interpolation:** physically plausible transitions between keyframes. Today corners move in straight lines, which is wrong when the cube turns: a turning face swings on an arc and changes perspective. Interpolate the 3D pose instead (rotation by slerp or a smooth rotation spline, translation by a cubic spline through neighboring keyframes) and project every face from it. All faces move together, faces turning into or out of view appear and disappear at the right frame, and fewer keyframes are needed. Where there is no pose, fall back to interpolating each face's homography rather than its corners. Measure the gain with the benchmark's interpolation baseline.
5. Done: **Pose from a single face** once the recording's focal length is known (the two-fold ambiguity is resolved from the neighboring frames), so the pose exists on frames where only one face is in view.
6. Done (first version): **Cube tracking and propagation:** track the whole cube (all visible faces at once, solving for one pose per frame), which is far harder to lose than one face and survives a hand covering part of a face. Run it over the whole video or a selected range: propagate the current cube annotation forward and backward from the nearest keyframe (or the selected one), stop where the fit gets bad (a layer turn, the cube leaving the view, motion blur), and add unreviewed cube keyframes where interpolation would drift, like T does for one face. Benchmark it like the face tracker.
   - Done: **tracking without labels, by the cube's colors** (js/cubefit.js cubeTracker, B when no cube pose is labeled
     but the state is known): a whole-cube fit locked to the cube state, followed from the predicted pose (and the last one,
     each moved onto the colored region and turned up to 0.5 rad), found again by a full fit as soon as a frame is weak. On
     `tests/real_track.mjs`: a right face on 81% of the frames between moves (single-frame fit: ~45%), no wrong faces.
   - Done: **aligned to the expected colors** (December 2026): with the state known, each pose is scored by the likelihood
     of every cell's color on a dense grid (colors learned on the video), the tile gaps and the rim, and one-cell shifts
     are tried; each face is then refined in the image on its own (a layer left a little turned, lens). Keyframes are
     chosen on the tracked poses (they were not: the poses lacked the video size). Measured offline against hand labels
     (`tests/label_test.mjs`, labels in the data repository) on the demo clip: found 75% → 88% of the labeled faces,
     readable (≤ 0.5 sticker) 44% → 78–82%, median error 0.46 → ~0.2 sticker (target 0.15); real_track.mjs 81% → 84%.
     Next: track lost stretches backwards too (forward–backward), a constant-velocity filter on the pose with gating
     (rejects wrong locks); fit during moves with the turning layer. Done: it runs in a worker (js/cubeworker.js).
     Done: **steadier labels** — each face's refinement is kept as an offset from the smoothed pose and smoothed over
     ~0.2 s (stray fits dropped), and between keyframes the offsets are interpolated with the pose; wobble (frame-to-frame
     second difference of the corners) on a real recording 0.067 → 0.018 sticker, 90% 0.33 → 0.08, accuracy unchanged.
     Done (December 2026): **stickerless cubes and wrong locks** — colors compared with lightness weighed 0.4 (faces lit
     differently), the cube found by its colors alone when the fit by tile gaps fails, a re-check of the cube's other
     orientations every 10 frames or when the match weakens, and tracking both ways with the better pose kept per frame.
     Two own recordings: found 69% → 97%, 86% → 98%; real_track.mjs 84% → 98%. Next: the demo (81% found: a face seen
     straight on leaves the tilt loose), a motion filter, fit during moves.
     Done: **preview tracking** (W): the result over the whole video shown on its own, compared with hand labels per
     frame, applied or discarded without touching the labels.
   - Next for cube tracking: a selected range instead of keyframe to keyframe; less drift where one face carries the pose (fix the face tracker's covered-column failure; a constant-velocity motion prior for the pose); re-detect faces that were lost (detector + pose) instead of only predicting them.
7. **Layer turns and the cube state during a solve:** see *Solves: turning layers and the cube state* below.

### Corner renumbering and an "up" arrow
When the cube turns out of view and comes back, the face's corners may be listed from a different image corner.
- Renumber the corners automatically, so the face's stickers stay assigned correctly without pressing R.
- Draw an arrow on each face showing which edge is its "up" edge.

## Later

### Training loop: filter, predict, review
Label the easy frames by hand first, then let a trained model point to the hard ones.
- **Colour-consistency filter for training:** interpolated labels are wrong where a layer was part-way through a turn. Before a frame or sticker is used for training, compare its label with the colour the camera sees (as the live colour check does) and drop disagreements. This could be an option in `tools/cubecam_labels.py`. Alternatively, weight keyframes and frames close to them more.
- **Prediction import:** run the model on every frame and save its predictions per recording.
- **Review queue:** the app lists frames worth a look, worst first, and shows the prediction as a proposal to accept or fix (accepted labels count as reviewed). Retrain and repeat.
  - frames where the model is unsure
  - frames where it disagrees with an interpolated label
  - frames that fail the colour check
  - frames with an unlabelled visible face

### Turned layers: split face
(Likely superseded: with moves on the timeline and the articulated cube model below, split faces follow from the pose, the move and its angle, without labeling them by hand.)
When a layer is part-way through a turn, each side face splits into a 1×3 strip and a 2×3 block. Each piece is flat, so four corners per piece describe it exactly.
- A key on a selected face splits it at the nearest row or column boundary into two quads, keyframed and interpolated separately.
- It is stored as an optional `split` on the keyframe; the loader still outputs 9 sticker positions.
- The face of the turning layer itself stays a regular 3×3.
- Planned for after the review queue, which will find the frames that need it.
- Until then: fit the grid to the part that didn't move and mark the turned row's stickers as covered, or leave the stretch unlabelled.

### Solves: turning layers and the cube state
Each recording has one cube state today, so a solve can only be labeled up to its first move. The plan: model the cube
as a pose plus one turning layer, and use the fact that from a known state only a few moves are possible, so the
stickers the camera sees can tell which one happened.

**Why the state constrains the moves.** From a known state the next move is one of 18 face turns (U, U', U2, … B2;
slice and wide moves are face turns plus a whole-cube rotation, and smart cubes report them that way). Each candidate
predicts a different arrangement of 20 stickers, and with 2–3 faces in view about 6–9 of them can be seen, so usually
only one candidate matches. When the deciding stickers are hidden (a D turn while D faces away), several candidates
stay open until a later frame shows them. A solve also ends solved, which constrains the whole sequence from the end.

**Model.** The cube is the pose of its rigid part (centers and the two layers not turning) plus, during a move, which
layer turns (axis x/y/z, outer layer ±1) and by what angle θ (0–90°, or 180° for a half turn). The pose fit already
exists; the turning layer is a rotation of 9 cubies about the axis through the cube center. From pose + state + move
+ θ, every sticker's 3D position, visibility and expected color on every frame follows, including the split side
faces (so the planned manual "split face" labels become unnecessary: they are derived).

Steps, each useful on its own:
1. **Moves on the timeline (data and UI).** *Done*. `labels.json` gains `moves: [{ move: "R'", f0, f1, src, reviewed }]`;
   the state on any frame follows from the start state and the moves completed before it (cube.js already applies
   moves). The timeline shows moves as blocks; add, drag, delete, change with keys. The 3D view, the sticker overlay,
   the color check and the Python loader use each frame's own state, and frames inside a move use the turning layer
   at θ interpolated from f0 to f1. Face tracks stay per center, so whole-cube rotations need no moves.
2. **Articulated overlay and 3D view.** *Done* (on a synthetic turning cube, the layer's stickers are drawn within 0.15 px of the
   rendered ones, median). Still to come: hide the side faces' grid where the strip has left it. Draw the turning layer turned by θ over the video and in the 3D view; the side
   faces' stickers move with it. A wrong move or timing is then visible at a glance.
3. **Color evidence per frame.** *Done*: js/colors.js, Calibrate colors and E in the annotator (README, docs/FORMAT.md). A Gaussian per color in Lab, an "other" class for fingers and glare, a lighting gain per face, calibration robust to unmarked fingers. On the brand benchmark, calibrated on one frame: 100% of visible stickers in even and harsh light (one color per sticker color: 83–89% in harsh light; without the per-face gain 95–100%); on the synthetic video 141 of 141 between keyframes, skin never read as a color. Still to come: per-frame evidence in the Python loader, and using it for automatic covers. Original plan: for every visible sticker (pose → projected sticker center, not covered) sample its
   color, and turn it into probabilities for the 6 colors with a per-recording calibration (learned from the labeled
   frames: the cube state says which color each labeled sticker is). Skin, glare and blur give flat probabilities.
   Baseline on cubes styled like popular models (`tests/brands_test.mjs`, `tests/synth.py`; MoYu RS3M 2020 / V5 /
   Super RS3M, GAN V100, Swift Block 355S, plain): with one calibrated colour per sticker colour, 90–100% of visible
   non-centre stickers read right; the misses are orange read as red on a shaded side face, so calibration must allow
   for lighting per face (or compare stickers on the same face). The fixed reference colours fail on the Super RS3M's
   pink-red (69%). Face detection finds 34–75% of facing faces; it is weakest on the V5 and Swift Block, whose
   dark-shaded, low-contrast tiles have narrow gaps.
   *Done (stickerless cubes)*: js/detect.js splits same-colour tiles along the dark seams and checks grid lines; js/cubefit.js
   fits the cube pose to the frame without labels, using the known cube state to pick the right grid (without it the fit
   is often one cell off). On held-out real frames (`tests/real_bench.mjs`, capture gtD1s of cubed-data-v1): a right face on
   0% of frames before, 27% with the new detector, 52% with the cube fit and the known state; the cube fit gave no wrong
   faces, and the few wrong colour-grid faces are flagged as not matching the state.
4. **Move suggestions after a turn.** When the cube settles after motion, score every candidate move (and "no move")
   by how well its predicted stickers match the color evidence; show the best ones to accept with a click. Fast
   sequences get a short search (2–4 moves deep, 18 branches, pruning same-face repeats and cancelling pairs, with
   the timing taken from where faces stopped tracking).
5. **Pose tracking through turns.** While a layer turns, fit the pose only to the rigid part: the face opposite the
   turning layer, the two rigid rows of each side face, the centers. The turning face itself is still a rigid square
   (it rotates about its normal), and its rotation measures θ. Needs trackers on parts of faces instead of whole
   faces (corner points of the 2×3 blocks, or feature points assigned to cubies by the pose).
6. **Whole-solve decoding.** A beam search (or HMM / Viterbi) over hidden states per frame: (cube state, move in
   progress, θ). Transitions: stay settled, start one of the 18 moves, advance θ, finish the move. Emissions: color
   evidence of the visible stickers for the predicted arrangement, plus motion cues (side faces lost, the turning face
   rotating in the image). Start from the labeled start state; optionally require the end state (solved). Keep the
   best few hundred hypotheses, so a move whose deciding stickers are hidden is decided later. The result is a
   proposed move list with frames, added unreviewed, and a review mode that steps through the moves showing predicted
   against observed stickers.
7. **Benchmark** on recordings with known moves (cubed-data-v1 below): move error rate (edit distance to the true move
   list), timing error per move, the fraction of solves decoded exactly, and how often the beam kept the right
   answer. Like the tracker test, it runs locally and reports numbers only.

### Real solve data: cubed-data-v1
[cubed-data-v1](https://huggingface.co/datasets/cubed-core/cubed-data-v1) (CC BY-SA 4.0, attribution: Manas): 35 phone
videos (1080×1920, ~120 fps, H.264) of a GAN 12 ui smart cube being solved, each with the cube's Bluetooth move log
(`moves[].t_ms`, verified to replay from the scramble to solved), the cube's orientation quaternions (~10 per
second), phone IMU for most, and the scrambled start state as 54 facelets in the same URFDLB row-major layout as
cube.js (U white, F green: the app's default orientation).
- **Done**: `tools/import_cubed.py` imports a capture (video converted like add_video.py, start state, source and
  licence, true moves and orientations in `reference/moves.json`), and `--align` finds the move log's offset in the
  video from the video's motion (gtD1: within a median 4 frames of its frame-indexed ground truth).
- **Next for the data**: align on the cube's region only (hands moving without turning add noise), check `--align`
  on more captures by eye, and fit the fixed rotation between the cube's quaternions and the camera.
- **Uses**: ground truth for steps 1–7 above (true moves and their frames); ground truth for the pose tracker's
  rotation (the cube's quaternions, up to one fixed rotation between the cube's sensor frame and the camera, fitted
  once per capture); and real-world test videos for the face and cube trackers (fast hands, motion blur, 120 fps).
- **Licence**: CC BY-SA. Labels made on these videos are adapted material: if shared, share them under CC BY-SA with
  attribution. The videos and anything derived from them stay in the local dataset folder, not in this repository.

### Detection trained on the annotations
The labels describe every labeled frame completely: face corners, sticker positions and colors, visibility, and now
the cube's pose (8 cube corners, 6 face centers). That is enough to train a detector that finds the cube on any frame
without a starting keyframe, which is what the trackers, Fit cube and solve decoding need to start and to recover.
A classical first step exists: the label-free cube fit in js/cubefit.js (see step 3 above); the trained detector should beat
it on `tests/real_bench.mjs`.
- **What to predict**: keypoints with visibility: the 8 cube corners and the 6 face centers (and optionally the 54
  sticker centers), each identified by which corner or face it is. Identity comes from colors: a center's color names
  its face. The existing pose fit (fitPoints) turns 4 or more keypoints into the full cube pose, so the detector only
  has to find points, and the pose fit checks that they make one cube.
- **Training data**: `tools/cubecam_labels.py` gains an export of frames and keypoints (from the pose on keyframes and
  from the 3D interpolation in between), weighted by how trustworthy each frame is (reviewed keyframes highest,
  interpolated frames near keyframes next, color-check disagreements dropped). Split by recording, never by frame.
  Pretrain on synthetic renders (tests/render.py extended: random states, poses, backgrounds, lighting, hands, blur),
  then fine-tune on real labeled recordings, the cubed-data-v1 videos once labeled, and the user's own.
- **Model**: a small keypoint network (heatmaps, MobileNet-class backbone, or a YOLO-pose-nano-class model) trained
  in Python, exported to ONNX and run in the browser with ONNX Runtime Web (WebGPU, WASM fallback), so detection stays
  local like everything else. Target: real time at 640 px.
- **In the app**: S, the live detection on the camera preview and try mode use the model (the classic detector stays as a fallback); "detect every Nth frame" proposes cube
  keyframes for a whole video; the cube tracker re-detects lost faces instead of only predicting them; the review queue
  (Training loop above) shows the frames where the model is unsure or disagrees with the labels.
- **Benchmark**: keypoint error (px), face identity accuracy, pose angle error and the fraction of frames found, on
  held-out recordings; reported like the tracker test.

### Anonymized export
Export the dataset with the person in the video hidden, for example by blurring faces and the background outside the cube.

### Per-recording colour calibration
Measure the six sticker colours under each recording's lighting, and use them for the face detector, the live colour check and Read colours (C), instead of fixed reference colours.

### Phone recorder (Android)
Chrome on Android can encode video but cannot write to a folder the user chooses.
- Done (first step): **Try it without a folder** records on the phone into memory (or through the camera app), with
  live detection on the preview; labels and video download from Details. Nothing persists between visits yet.
- Record into the browser's private storage on the phone.
- A "Send to computer" button packages each recording as a zip, or shares it through Android's Share sheet.
- On the computer, bring the recording in with Import recordings…
- Caveats:
  - Clearing site data deletes recordings that haven't been sent yet.
  - Phone footage looks different from a webcam's, so use it for variety rather than as most of the dataset.

### Touch-friendly annotation
A phone or tablet layout for labeling:
- Done: a stacked phone layout (video, transport and timeline on top, side panel below, navigation at the bottom),
  larger transport buttons, Accept all / Dismiss buttons for detected faces.
- pinch to zoom
- corner dragging with an offset magnifier
- on-screen buttons for frame stepping, R, K and so on

### Combining labels from two computers
Import currently keeps one copy of a recording's labels or the other. Instead, combine two sets of labels for the same recording keyframe by keyframe, and show a short review list for real conflicts. Each copy has to remember which version it started from for this to be reliable.

### Restrict who can open the hosted app
The GitHub Pages site is public to anyone with the address. Search engines are already asked not to index it.
- **Rename the repository** to something random, e.g. `cc-n42odjfc97`, so the address can't be guessed from the username. This is done in GitHub under Settings → General. The installed app and the dataset folder choice then have to be redone once.
- **Cloudflare Pages + Access:** an email login (one-time code) in front of the app, free for up to 50 users. The step-by-step setup is in [docs/CLOUDFLARE.md](docs/CLOUDFLARE.md). The app already handles an expired sign-in. After switching, unpublish GitHub Pages and delete `.github/workflows/pages.yml`.
