# Roadmap

Ideas that have been discussed but not built yet, roughly in the planned order.

## Next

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
   - Next for cube tracking: a selected range instead of keyframe to keyframe; less drift where one face carries the pose (fix the face tracker's covered-column failure; a constant-velocity motion prior for the pose); re-detect faces that were lost (detector + pose) instead of only predicting them; run it in a worker.
7. **Layer turns (articulated cube):** during a solve the cube is only rigid between moves. Model the turning layer as its own rigid part, so moves can be placed on the timeline and frames during a turn can be fitted too (see Moves on the timeline).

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
When a layer is part-way through a turn, each side face splits into a 1×3 strip and a 2×3 block. Each piece is flat, so four corners per piece describe it exactly.
- A key on a selected face splits it at the nearest row or column boundary into two quads, keyframed and interpolated separately.
- It is stored as an optional `split` on the keyframe; the loader still outputs 9 sticker positions.
- The face of the turning layer itself stays a regular 3×3.
- Planned for after the review queue, which will find the frames that need it.
- Until then: fit the grid to the part that didn't move and mark the turned row's stickers as covered, or leave the stretch unlabelled.

### Moves on the timeline
Each recording currently has one cube state. A completed turn changes 20 stickers for the rest of the video. Mark moves on the timeline (e.g. "U, frames 120–135") and work out the state after each one with the scramble move logic. Until then, label recordings without completed turns, or only up to the first one. Needed to label solve videos (e.g. clips added from YouTube):
- Moves as timeline events with a start and end frame; the cube state on any frame follows from the start state and the moves before it. Whole-cube rotations (x, y, z) need no move: tracks follow faces by their center.
- During a turn, faces next to the turning layer are split (two rows rigid, one sliding): hide them for those frames by default (see Split face); the turning face itself stays a rigid square and can be tracked.
- Help: suggest move boundaries from the tracker (it loses side faces when a turn starts), and check each move against the colours seen afterwards.

### Anonymized export
Export the dataset with the person in the video hidden, for example by blurring faces and the background outside the cube.

### Per-recording colour calibration
Measure the six sticker colours under each recording's lighting, and use them for the face detector, the live colour check and Read colours (C), instead of fixed reference colours.

### Phone recorder (Android)
Chrome on Android can encode video but cannot write to a folder the user chooses.
- Record into the browser's private storage on the phone.
- A "Send to computer" button packages each recording as a zip, or shares it through Android's Share sheet.
- On the computer, bring the recording in with Import recordings…
- Caveats:
  - Clearing site data deletes recordings that haven't been sent yet.
  - Phone footage looks different from a webcam's, so use it for variety rather than as most of the dataset.

### Touch-friendly annotation
A phone or tablet layout for labeling:
- pinch to zoom
- corner dragging with an offset magnifier
- on-screen buttons for frame stepping, R, K and so on

### Combining labels from two computers
Import currently keeps one copy of a recording's labels or the other. Instead, combine two sets of labels for the same recording keyframe by keyframe, and show a short review list for real conflicts. Each copy has to remember which version it started from for this to be reliable.

### Restrict who can open the hosted app
The GitHub Pages site is public to anyone with the address. Search engines are already asked not to index it.
- **Rename the repository** to something random, e.g. `cc-n42odjfc97`, so the address can't be guessed from the username. This is done in GitHub under Settings → General. The installed app and the dataset folder choice then have to be redone once.
- **Cloudflare Pages + Access:** an email login (one-time code) in front of the app, free for up to 50 users. The step-by-step setup is in [docs/CLOUDFLARE.md](docs/CLOUDFLARE.md). The app already handles an expired sign-in. After switching, unpublish GitHub Pages and delete `.github/workflows/pages.yml`.
