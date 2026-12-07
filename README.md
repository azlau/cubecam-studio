# CubeCam Studio

Record webcam videos of a Rubik's cube under varied conditions, then label the visible faces frame by frame. The result is a training dataset for a webcam cube tracker.

- **Record**: streams VP9/AV1 video straight to a folder on your disk (constant memory, about 7.5 MB per minute at 720p), with a keyframe every second for exact seeking, an exact timestamp for every frame, optional audio for turn clicks, and capture conditions (lighting, light direction, location, background, cube).
- **Library**: every recording with thumbnail, size and label progress, plus coverage of conditions across the dataset, so gaps are easy to spot.
- **Annotate**: frame-exact player. Click the four corners of a face; the app guesses which face it is and how it is rotated from the cube state. Corners are interpolated between keyframes, and covered stickers can be marked. The cube state is checked against the real cube constraints (colour counts, valid pieces, twist, flip and parity).

Everything stays on your computer. There is no server, account or upload.

## Try it without a folder (any browser, also on a phone)

On the start screen, click **Try it without a folder**, or open the app with `?try` at the end of the address (e.g. `https://<user>.github.io/cubecam-studio/?try`). Nothing is saved, so no folder is needed:

- **Open a video…** takes any video the browser can play (MP4 from a phone camera roll, WebM, MOV on Safari). Frame times are estimated from the frame rate.
- **Load a demo…** (in the Library, also with a dataset folder; on the start screen; or open the app with `?try&demo`) opens a real solve from the [cubed-data-v1](https://huggingface.co/datasets/cubed-core/cubed-data-v1) dataset (by Manas, CC BY-SA 4.0), with the scrambled start as the cube state; **Cube state → Load the true moves** puts the moves the smart cube logged on the timeline. Two choices:
  - **An 8-second clip**, served with the app (`demo/gtd1s/`, 1 MB, 480×640 at 60 fps, made by `tools/make_demo.py`): the scrambled cube and its first 13 moves. It is WebM with frame times, so tracking works on it too.
  - **The whole solve** (48 s, 91 moves), downloaded from Hugging Face when chosen: the original 1080×1920 H.264 video at 120 fps, 42 MB.

  With a dataset folder (and so in the installed app), the clip is added to the folder as a recording and its labels are saved there; loading it again opens it. In try mode, labels on a demo are kept in the browser. Labels made on either are adapted material: share them under CC BY-SA 4.0 with the attribution. The cube in these videos is stickerless; after **Load the true moves**, Detect fits the whole cube to the frame (see below).
- **Record:** in Chrome or Edge on a computer, and Chrome on Android, the Record tab records as usual, into memory. On a touch screen, **Record with the camera app** opens the phone's camera instead (also on iPhone and iPad, where in-browser recording is not available).
- **Detect** (the scan button, or S) outlines the faces it finds on the current frame; tap one to accept it, or **Accept all**. **Detect faces live** on the Record tab does the same on the camera preview. The detector looks for the 3×3 grid of sticker colors; on stickerless cubes, where neighboring tiles of one color merge, it splits them along the thin dark seams between tiles and checks the grid lines. When the cube state on the frame is fully known (the start state plus the moves before it, and no move in progress), Detect also fits the whole cube: it searches for the 3D pose whose faces show the grid and the state's colors, and outlines the faces the color grid missed (it takes about a second). On real frames of the stickerless demo cube, between moves, it finds a correct face on about half the frames (the color grid alone: about a quarter). A color-grid face that matches no face of the state is kept, since the moves may not be labeled yet, but it is never added automatically; on those frames it is usually a misread. The trained detector on the roadmap will take its place.
- Label faces, fit the cube and so on as in a dataset. Tracking (T, B) needs a WebM video recorded or captured in the app.
- Everything is gone when the page is closed or reloaded (the app asks first). **Annotate → Details → Download labels** (and Download video) keeps them; bring both into a dataset later.

## Requirements

- For a dataset folder: **Google Chrome or Microsoft Edge** (version 114 or newer) on Windows, macOS or Linux (to just try the app, any recent browser works: see above). The app uses WebCodecs and the File System Access API, which Firefox and Safari do not support yet.
- Python 3, only to serve the app locally (any static web server works).

## Start

| System | How |
|---|---|
| macOS | Double-click `start.command` (first time: right-click, Open) |
| Windows | Double-click `start.bat` |
| Linux / terminal | `./start.sh` |

Your browser opens `http://localhost:8765`. Choose a **dataset folder** (an empty folder for a new dataset) and allow editing. The app remembers the folder next time.

**Hosted version:** every push to `main` deploys the app to GitHub Pages (`.github/workflows/pages.yml`), at `https://<user>.github.io/cubecam-studio/`. Only the app code is published; videos and labels stay in the folder you choose on your computer. The page asks search engines not to index it. To allow only invited people, host it behind a login with Cloudflare instead: see [docs/CLOUDFLARE.md](docs/CLOUDFLARE.md).

### Install it and use it offline

Open the hosted version once in Chrome or Edge, then click **Install app** at the bottom left (or the install icon in the address bar). CubeCam Studio then opens from your apps in its own window, **also without internet**: the whole app is kept on your computer after the first visit. Recording and labeling work offline as usual, because your data is in your folder anyway.

When a new version has been deployed and you're online, the app says *A new version is ready*. Click **Reload** to switch (label edits are saved first). Until then you keep working in the version you have.

The local copy started with the start scripts is not cached this way; it runs from your disk and is already offline.

### Combine datasets: Import recordings

To bring recordings from another dataset folder into this one, for example ones recorded or labeled on a laptop, click **Import recordings…** in the Library and choose that folder (a dataset folder, its `recordings` folder, or one recording folder). Copy it over on a USB stick or synced drive first if it is on another computer. The app shows what it will do before copying anything:

- **New** recordings are copied in.
- Recordings that are **already here and identical** are skipped; files missing here (e.g. labels made on the laptop) are added.
- Recordings **changed in both places** (labels or details differ) are listed with each copy's face count, keyframe count and save time; you choose which copy to keep, and the newer one is preselected. A replaced labels file is kept as `labels.before-import-<time>.json` in the recording folder.
- A folder with the same name as a recording here but a **different video** is skipped; rename it to import it.

Import never merges two sets of labels for the same recording keyframe by keyframe; it keeps one copy or the other. To avoid choosing, label each recording on one computer at a time.

## Recording workflow

1. **Record** tab: pick camera and quality. Compact (720p, 1 Mbps) is enough for colour and geometry; Standard leaves headroom.
2. Fill in the **cube** and **conditions**. They are remembered between recordings, so you only change what varies.
3. Set the **cube state**: *Solved*, *Scrambled* (the app generates a scramble; pick how you hold the cube, white on top and green in front by default, as in csTimer, and the scramble is rewritten to match; a preview shows how the top, front and right faces should look once you've applied it), or *Label later*. With a known state, labeling a face takes 4 clicks.
4. Press **Record** (or Space) and follow the protocol on screen: show every face slowly, tilt, let fingers cover a few stickers, move around the frame. **Do not turn layers**, so the state stays constant. 20–60 s is enough.
5. Click **Lock exposure** before recording if your webcam supports it, so colours don't drift mid-video.

Vary one or two conditions per recording (lighting, room, background, distance, cube) rather than recording long videos. The Library shows which conditions are under-represented.

### Adding clips from YouTube or video files

**Add video…** in the Library adds part of a YouTube video (or a video file or address) as a recording, to annotate it or to test the app on footage you didn't record. Two ways:

- **Capture here** (no installs): paste the link and press Open, set Start and End (type the times, or play to the moment and press Now), then **Capture clip**. When the browser asks what to share, choose *this tab*. The player fills the window and plays the range while the app records it, cropped to the video, into a new recording (VP9 WebM, up to 1080p, the times in the original video kept per frame). A bigger window gives a sharper clip. YouTube may show its own buttons or an ad: frames where the video's time stands still are left out, but check the clip. Esc cancels and saves nothing. Needs desktop Chrome or Edge.
- **Download with the script** (original quality, every frame): `tools/add_video.py` downloads the original video with yt-dlp; the dialog's second tab links to it and writes the command for you:

```bash
python3 tools/add_video.py "https://www.youtube.com/watch?v=..." --start 1:23 --end 1:45 --dataset ~/CubeCam
```

It downloads only that part, converts it to the format the app records in (VP9 WebM, a keyframe every second, no audio, at most 1080p), writes `frames.json` with the exact frame times, an empty `labels.json`, a thumbnail and `meta.json` with the source (link, title, channel, licence, time range), and the clip appears in the Library after a refresh. The Details tab shows the source with a link to that moment of the video. Needs Python 3, ffmpeg and `pip install yt-dlp`. Run `python3 tools/add_video.py --help` for all options (`--name`, `--license`, `--max-height`, `--crf`, `--create`).

**Real solves with known moves**: `tools/import_cubed.py` imports a capture of the [cubed-data-v1](https://huggingface.co/datasets/cubed-core/cubed-data-v1) dataset (35 phone videos of a smart cube being solved, 120 fps, CC BY-SA 4.0, by Manas) as a recording, with the cube state set to the scrambled start state and the cube's true moves in `reference/moves.json`:

```bash
python3 tools/import_cubed.py --list
```

```bash
python3 tools/import_cubed.py bef12b32179b4409bbb45a032f2fec7a --dataset ~/CubeCam --align
```

It downloads the capture (or takes a downloaded capture folder), converts the video (at most 1280 high by default, `--half-fps` for 60 fps), and with `--align` finds where the cube's move log sits in the video from the video's motion (on the capture with known move frames it lands within about 4 frames, 33 ms). Labels made on these videos are adapted material: share them under CC BY-SA 4.0 with the attribution.

Only add videos you may use: your own, videos whose licence allows it (e.g. Creative Commons, shown as such on YouTube), or with the owner's permission. YouTube's terms don't allow downloading other people's videos without permission, and keep that in mind before sharing a dataset that contains such clips.

## Labeling workflow

**Layout:** the side bar folds to icons (its button at the foot, or **\\**) for a bigger video. Under the video, one bar is always there (so the video never changes size): what is labeled on this frame, why J suggested it, the preview's error, or the current mode (new face, fit cube, tracking, faces found). The timeline has a row per face with its number of keyframes; click a row's label to select the face, and the bin that appears by it deletes the track (or Shift+Delete). The Faces tab shows the selected face first, then the preview; the hand tools (Detect faces, Fit cube, Track cube, the 3D pose, colors) are folded under **More tools**. **Use here (U)** copies the preview's faces on the current frame into your labels (not reviewed), to correct. Colors are learned by themselves once about 4 frames off the moves are labeled, and again as you label more (**Learn again** under More tools does it now). **Parts of faces:** New face (N) also takes a part of a face (2×3, 1×3, 2×2, 1×2, 1×1; G cycles the size): its 4 corners are clicked starting along its long side, and it is drawn with its own grid. For a layer turned part of the way, or layers pulled apart, each part has its own corners. Parts belong to one frame, are saved in labels.json as `pieces` ({ f, face, rows, cols, corners }), and leave the face tracks alone.

1. Open a recording. Press **S** (or **Detect**) to find the faces on the current frame: each one is outlined in amber with the face it looks like. Click a face to accept it, press Enter to accept all, or Esc to dismiss them. Faces that are already labeled on the frame are skipped. For a face the detector misses (seen at a steep angle, covered, in glare), press **N** and click its 4 corners, in any order.
   With **Accept automatically** on (Faces panel), faces found with a clear 3×3 grid and a matching center colour become keyframes without a click. They are marked *not reviewed* (amber diamond on the timeline) until you press **K** on them or adjust them.
2. The overlay shows the expected sticker colours. If they don't match the video, press **R** to rotate or pick the right face (1–6). Both change only the current appearance of the face (the stretch between gaps), not its other appearances.
   To move other keyframes to a different face, drag a keyframe or a bar on the timeline onto that face's row, or Shift-drag along a row to select a range of keyframes, then drag them or press 1–6.
3. **Track (T):** go to the frame where you want the next keyframe and press **T** (or the Track button). The tracker follows the selected face from its previous keyframe to this frame (you see it live; Esc stops) and puts **one** keyframe here, marked *not reviewed* (amber) until you check it (K) or adjust it. Frames in between stay interpolated. **Shift+T** does the same from the face's next keyframe backwards. The message then says whether interpolation follows the face: if the face moves in a curve somewhere, it names the frame where interpolation is furthest from where the tracker saw the face; press **H** to go there and T again to add a keyframe. Repeat until it says interpolation follows the tracked path (within 3 px). If the face is lost on the way (covered, turned away, out of the image), nothing is added and the playhead shows where it was lost. Existing keyframes are never changed; one Ctrl+Z removes the added keyframe.
4. Step through frames: ←/→ or A/D (Shift for 10), the mouse wheel over the timeline, or Shift+wheel / a sideways trackpad swipe over the video. Ctrl+wheel (or pinch) over the timeline zooms it down to single frames. When the overlay drifts, drag a corner or the whole face: this creates a keyframe, and frames in between are interpolated. Every 10–20 frames is typical for slow motion.
5. To place corners precisely, zoom with the wheel or pinch (drag an empty area to pan, **Z** zooms to the selected face, **F** fits), and use the magnifier that appears while you place or drag a corner (**L** toggles it). Hold **Shift** while dragging a corner to move it at quarter speed. A face cut by the edge of the picture: zoom out below 100% to get room around the video and place the corner outside the picture, where it really is (up to half the frame's size out).
   **Corner view (Q)** turns the video area into a 2×2 grid of zoomed views, one per corner of the selected face, laid out like the corners on screen. Click the true corner in a tile to place it there, or drag it (Shift: quarter speed). The wheel zooms all four tiles; frame stepping keeps working, so you can go through a stretch fixing corners without leaving the view. On the left and right of the corner tiles are the four **grid crossings**, where the sticker grid lines meet: when the corners are right, each cyan crosshair sits on the dark gap between four stickers, so they show at a glance whether the face is outlined well. They follow the corners as you drag (**I** hides them). The other faces labeled on the frame are drawn too, with a ring at each of their corners, so shared corners can be placed consistently (**O** hides them). Q or Esc returns.
6. Double-click a sticker (or click it in the panel) to mark it as covered. Covers are only set by you: the tracker does not guess them. A cover holds from its keyframe until the next one. If older tracked keyframes still have covers the tracker set, the Faces panel offers **Clear them**, which removes those covers in one step (Ctrl+Z undoes it) and keeps any you set or changed.
   The live color check reads every labeled sticker on the current frame: the outer ring around each sticker dot is the color the camera sees, a red ring means it looks like a different color than the label, and an amber dashed ring means a close call. The Faces panel summarizes it for the selected face (e.g. "9 of 9 stickers match the image"). Use it to tell whether the corners are good enough for automatic colours. **V** hides it.
7. Each face has one track, named by its center color. When a face comes back into view, press **N** and click its corners again: the keyframe joins that face's track and starts a gap, so the hidden frames stay unlabeled. **Corner order:** the app keeps track of which physical corner of the face each corner is, so the stickers are drawn in the right place; you don't need to manage it. A new keyframe made with N or detection inside a labeled stretch takes the order of its neighbors. If two neighboring keyframes still disagree (the stickers of one are drawn a quarter or half turn off), that stretch turns red on the timeline and the Faces panel offers **Line up corners**, which turns the odd keyframes to match the rest. **R** turns the whole appearance, or only the keyframes selected on the timeline (Shift-drag along the row).
   To hide a face by hand, put the playhead between two of its keyframes and press **G**: the face is unlabeled between them (on a keyframe, G hides the stretch before it). G inside a hidden stretch shows it again. The whole stretch between the two keyframes is hidden, so first add keyframes where the face actually leaves and comes back.
8. **3D pose:** once 2 or more faces are labeled on a frame, the app fits the cube's 3D position and angle, and the camera's focal length, to them (Faces panel, **3D pose**). It then draws the whole cube's outline over the video (hidden edges dashed) and the other faces that point toward the camera as dashed blue outlines; click one to add it as a keyframe, then drag its corners if needed. **P** shows or hides these overlays. The panel also shows the cube in 3D as the camera sees it, in the colors of the cube state: drag it to look at the hidden side, double-click to go back. On a frame without a pose it shows the last one, faded. The focal length is shared by the whole recording (the median over frames with 2 or more faces), so it gets steadier as you label. If the faces on a frame do not fit one cube, the panel says so: usually one face is the wrong face, turned (R), or has a corner on the wrong spot. The fitted pose is saved in labels.json next to the corners (see docs/FORMAT.md).
   - **3D interpolation** (on by default, panel switch): between two keyframes that both have a pose, faces follow the cube's 3D pose interpolated smoothly through all keyframe poses, instead of corners moving in straight lines. A turning face swings and changes perspective like the real one, so far fewer keyframes are needed (on the test video, keyframes 36 frames apart are off by a median of 1.4 px instead of 8.7 px). Keyframes stay exactly where you put them.
   - **One face is enough** once the recording's focal length is known (2 faces labeled together on a few frames): a keyframe with a single face gets a pose from the poses nearby, which tell the two possible tilts of a single square apart.
   - **Fit cube (M):** place the whole cube instead of single faces. Drag a cube corner (square handle) onto the real corner; one or two pinned corners move the cube as little as possible, four or more fix it. Drag inside the cube to move all of it. Every change writes keyframes on this frame for every face pointing toward the camera, all from the same cube. Stepping to another frame keeps the cube where you left it (or uses that frame's own pose), so you can walk through a video dragging a corner or two per frame. M or Esc ends; Ctrl+Z undoes each change.
   - **Track the cube (B / Shift+B):** follows the whole cube forward (back) from the last cube pose on a keyframe (on this frame, or the nearest one before / after it) to the next one, or to the end of the video. Each visible face gets its own tracker, one cube pose is fitted to all of them on every frame, faces turning into view are picked up, and a face whose tracker slips is put back where the cube says it is. Afterwards the tracked poses are smoothed and keyframes are added (amber, not reviewed) for every face facing the camera, only on the frames the 3D interpolation needs to stay within 3 px of the tracked cube, plus where faces come into or leave view (with gaps where a face is out of view). Existing keyframes are never changed; Esc stops and keeps what was tracked so far; one Ctrl+Z removes everything it added. On the test video it follows the cube from one labeled frame to the end of the video (150 frames, about 10 s), with the faces shown on every frame a median of about 3 px from the truth. Review its keyframes: it drifts most where only one face can be tracked and a hand covers part of it.
     **Without labels, by the cube's colors:** when there is no cube pose on a keyframe to start from but the cube state on the frame is known (the start state and its moves, e.g. the demo after **Load the true moves**), B finds the cube by itself: it fits the whole cube to the frame and locks it to the cube state (so it knows which face is which), then follows it frame to frame at about 30 frames per second, starting each frame from where the cube was heading and finding it again where it was lost. Frames during a move are skipped. Keyframes are added as above for the stretches where the cube was followed; between stretches the faces get a gap rather than being interpolated across. On the real stickerless demo solve it finds a correct face on about 80% of the frames between moves, against about 45% for fitting each frame on its own, with no wrong faces in our test. It takes about a quarter of a second per frame processed (about a minute for the 8-second demo clip). It then goes back over the same frames with a second tracker and keeps, on each frame, the pose that fits the colors better (about twice the time). Stickerless cubes work too: where the tile gaps are too faint to fit the cube by, it is found by its colors alone. Going back over the video it also uses a background picture built from the first pass: for each pixel, what is there when the tracked cube is not (the table, the wall, where the hands usually are), so those colors are not taken for stickers; this matters most when one face fills the view and the next is seen nearly edge-on. On every frame it also looks for the grooves between the tiles and the face outlines near where the cube is (on thin faces beside a big one too), finds where they cross, and fits the cube to those points (js/grid.js): over four labelled videos this put 96% of the faces seen face-on within half a sticker of the hand labels (88% before), the median error down from 0.16 to 0.12 sticker.
     **Files (folder button at the top, or Details → Files):** where the recording is in the dataset folder (`recordings/<name>/`, Copy copies it), its files, and how to upload the folder (or only `labels.json`) to a data repository on GitHub; in browser storage, Download the files.
     **Preview tracking (W, Faces tab):** runs B by colors over the whole video and shows the result next to your labels (dashed green outlines with the stickers' colors, green on the timeline where the cube was followed), without changing them, so you can keep labeling and compare. The bar under the video gives its error against the faces labeled on this frame in stickers, and steps to the next frame it does not follow or the next labeled face it misses by more than 0.3 sticker; **My labels** there hides yours. In the Faces tab, **Apply** adds it as unreviewed keyframes like B (it asks first; existing keyframes stay; Ctrl+Z removes them) and **Discard** drops it. W hides and shows it. It is kept in this browser per recording. The Faces tab gives its error against all the faces you labeled by hand (shown, median and 90% in stickers, readable within half a sticker); **Details** lists each face and downloads the report (numbers only, no images). This replaces the cube tracking test. A preview made by an older version of the tracker is marked, with Run again.
     **Next to label (J, in the transport):** the frame where a label helps the tracker most: where the preview loses the cube, has just found it or is about to lose it, or where its own fit and its smoothed outline disagree, weighed away from frames you labeled (Skip moves on). Without a preview it picks the frame furthest from any you labeled.
9. **Cube state** tab: if the state wasn't known, paint the net, or select a face in the video and press **C** to read its colours. **C** only affects the current appearance of the face: if the face already has known colours it turns that appearance to match them (useful when the face comes back into view turned), and it fills only stickers that are still unknown. It never changes known colours; paint those in the net. The validator lists impossible pieces and parity problems.
10. **Moves:** to label a solve past its first move, press **X** on the frame where a layer starts turning and type the move (the face, then `'` or `2`, or Enter). The move appears in the **Moves** row under the face tracks: drag it to shift it, drag its ends to set the frames where the layer starts and stops turning; **X** inside the selected move changes it, **Delete** removes it, **,** / **.** go to the previous / next move. Every frame gets its own cube state, the start state (the Cube state net) with the moves done by then applied, and the sticker overlay, the color check, the 3D view and **C** use it. During a move the layer turns: its face's stickers spin, and with a 3D pose the stickers it carries off the side faces are drawn where they are, along with the layer's outline (orange); the 3D view turns it too. A move whose timing or face is wrong shows at once. The color check skips stickers on the moving layer. The Cube state tab lists the moves and says whether they end solved. Recordings imported from cubed-data-v1 offer **Load the true moves**: the smart cube's moves at the frames found for them, unreviewed, ready to check and fine-tune.
11. **Colors:** once a few faces are labeled (and the cube state is known), click **Calibrate colors** in the Faces tab. The app reads the labeled keyframes and learns this recording's sticker colors (the cube state says which color each labeled sticker is), allowing for the light on each face: a face in shade is darker than one facing the window, and a shaded orange is not mistaken for red. Stickers that fit no color (a finger or glare nobody marked covered) are left out. From then on the color check, **C**, face suggestions and detection use the recording's own colors. **E** shows the **color evidence**: a small square on every sticker the labels or the 3D pose show (also faces nobody labeled), in the color it most likely is, faint when unsure; a grey ring where it looks like no sticker color (a finger, glare, blur); a red ring where it is not the color the cube state says. Recalibrate after labeling more frames, especially in different light.

**Testing the tracker:** in the Details tab, **Test the tracker** measures it on the open recording. From every keyframe you placed by hand it follows the face to your next few hand keyframes and compares, and it also shows what plain interpolation would give at each of those keyframes if you had skipped it, so you can see whether tracking actually saves work. **Show** next to the largest errors goes to that frame and draws the tracker's corners (dashed magenta) over yours. **Download report** saves the numbers (corner positions and errors, no images; the recording's name only if you tick the box), so you can send a report without the video. `node tools/bench_tracker.cjs <dataset folder>` runs the same test on every recording in a dataset (needs Playwright).

Every keyframe records where it came from (placed by you, detected or tracked), whether a tool's keyframe has been reviewed, and, if you corrected a tool's proposal, what the tool proposed, so the loader can measure how much editing each tool needed. To record who labeled what, enter your name or initials in the **Details** tab (optional). The timer at the top of the annotator shows the active time spent labeling the recording, over all sessions: it counts while you click, type, drag or play the video and stops after 20 s without input (a longer pause counts as 20 s). Click it for details. The loader adds it up for the dataset. Labels save automatically. Every edit can be undone with the undo/redo arrows at the top right or Ctrl+Z / Ctrl+Shift+Z (⌘ on a Mac); undo jumps back to the frame where the edit was made and says what it reverted. Press **?** for all shortcuts.

## Files

See [docs/FORMAT.md](docs/FORMAT.md) for the dataset layout and label schema. `tools/cubecam_labels.py` expands labels into per-frame sticker positions and colours for training.

## Project layout

```
index.html, css/app.css     interface
js/app.js                   folder gate, library, recording screen
js/recorder.js              camera → WebCodecs → WebM muxer → disk
js/annotate.js              player, face tracks, timeline, cube state editor
js/import.js                Import recordings from another dataset folder
tools/add_video.py          add a clip from YouTube or a video file as a recording
tools/import_cubed.py       import a real solve from cubed-data-v1 (tools/align_moves.py: find its moves in the video)
tools/bench_tracker.cjs     run the tracker test on a dataset folder
js/addvideo.js, js/clip.js  Add video dialog; capturing a clip played in the page
js/bench.js, js/trackrun.js tracker test; the tracking loop shared with T
sw.js                       offline cache of the hosted app (service worker)
js/detect.js                face detector (sticker colours → 3×3 grid → corners; seams for stickerless cubes)
js/cubefit.js               whole-cube fit: the 3D pose that explains the frame, checked against the cube state; tracking it by its colors
js/cubeworker.js           the color cube tracker in a worker (B and Preview tracking)
js/tracker.js               face tracker (feature flow + alignment to the face's appearance)
js/framesrc.js              exact frame reader (WebM demuxer + WebCodecs decoder) for the tracker
js/cube.js                  cube model: moves, scrambles, validation, colours
js/store.js                 dataset folder access
vendor/webm-muxer.mjs       webm-muxer 5.1.4 (MIT)
tools/cubecam_labels.py     Python reference loader
```

Developer note: `?storage=opfs` in the URL uses the browser's private storage instead of a folder (for automated tests).
