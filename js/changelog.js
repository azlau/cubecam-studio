// What's new: the app's changes, newest first, shown from the "What's new" button in the sidebar. Add an entry at the
// top for every user-visible change (id: unique, increasing). The button shows a dot until the newest entry was seen.
import { $, esc, prefs } from './util.js';

export const CHANGES = [
  { id: 74, date: '2026-12-08', title: 'Predictions have their own tab', items: [
    'A new <b>Prediction</b> tab shows what the app predicts about the cube, apart from your labels: the predicted cube in 3D (the cube tracker\'s where it follows the cube, else the one your labeled faces fit) and the cube tracker (W, was Preview tracking) with its error against your labels. <b>Nothing on it changes your labels</b>, except the two buttons under <b>Copy into your labels</b>: This frame (U) and Whole video.',
    'The <b>Faces</b> tab is now only for labeling. Its More tools are the helpers that write keyframes: Detect faces, the whole cube from your faces (Outline, P: click a dashed face to add it; Fit cube, M; Track cube, B) and colors.',
  ] },
  { id: 73, date: '2026-12-08', title: 'A tidier Library', items: [
    'Recordings are listed one per row: thumbnail, name, date and setup, which faces are labeled, and Annotate. <b>Grid</b> (next to the filters) brings back the cards.',
    'The totals are one line under the title (hover them for more), the less used buttons are under <b>More ▾</b>, and the dataset coverage is folded below the list.',
  ] },
  { id: 72, date: '2026-12-08', title: 'X marks a turn; Shift+X names it', items: [
    '<b>X</b> now marks a turn starting on this frame without asking what kind it is (shown as <b>?</b> on the Moves row). Drag it or its ends to where the layer turns. Roughly right is fine.',
    '<b>Shift+X</b> adds a named move (R, U\', …), or names the selected turn. After a turn that is not named, only the centers are known (as with Turns not marked from here); name it and the colors after it come back.',
  ] },
  { id: 71, date: '2026-12-08', title: 'Preview tracking uses your recording\'s colors', items: [
    'Once a recording\'s colors are calibrated (Faces tab → Calibrate colors), Preview tracking (W) starts from those colors instead of typical ones (tracker version 7). On your labelled videos: in odd light (20261207_173024, first half) faces within half a sticker 39% → 47%, and the cube drawn spilling past your faces on 38% → 11% of frames; on 20261206_222212, 95% → 97%. Run the preview again to see it.',
  ] },
  { id: 70, date: '2026-12-08', title: 'Corners line up by themselves as you label', items: [
    'After you add or change a face on a frame where another face is labeled, the app checks the cube\'s shape and, when the corners clearly fit only if listed from another corner, re-lists them at once (no corner moves; a message says so). Ctrl+Z takes it back for good. So you no longer need to mind which corner you click first.',
    'Library → <b>Bring labels up to date</b> does the same to every recording in the folder: each labels.json that changes is first copied to labels.backup-&lt;date&gt;.json, and a table lists what changed and the frames that still fit no cube (a face with the wrong name, or loose corners).',
  ] },
  { id: 69, date: '2026-12-08', title: 'Line up corners from the cube\'s shape', items: [
    'On a solved or stickerless cube the colors cannot tell which corner of a face is which, so keyframes far apart can list a face\'s corners from different corners, and then the faces fit no cube pose (no 3D pose, no predicted faces). The 3D pose panel now says how many frames with 2 or more faces fit no cube, with links to them.',
    '<b>Line up from the cube\'s shape</b> there turns those keyframes: on each frame with 2 or more faces only one way of listing the corners fits a cube; a keyframe of one face alone follows the pose around it. Ctrl+Z undoes. A face with the wrong name (1–6) or loose corners it leaves for you.',
  ] },
  { id: 68, date: '2026-12-08', title: 'The Cube state tab shows this frame; paint stickers from the Faces tab', items: [
    'The net in the Cube state tab now shows the cube <b>on the current frame</b>, with the moves marked so far done (it changes as you step through the video, and when you mark a move). Painting a sticker there sets it as seen on this frame; the moves are taken back for you. The tab says in plain words how the cube is worked out: from a starting point (Set solved, Centers only or a scramble at that frame) with your marked moves done on it. New section is now <b>Start again here</b>.',
    'Under the selected face\'s stickers in the Faces tab there is a row of colors: pick one, then click a sticker to change its color as seen on this frame. Click the color again to go back to marking stickers covered.',
    'A paint that would make the cube impossible (a color 10 times, a piece that does not exist or appears twice) is refused with the reason; Shift+click paints anyway, for when a sticker painted earlier is the wrong one.',
    '<kbd>J</kbd> (Next to label) no longer suggests a frame you labeled only with parts (partial grids).',
  ] },
  { id: 67, date: '2026-12-08', title: 'Cube state in sections; parts on their face\'s row', items: [
    'The Cube state tab now sets the state of the <b>section</b> the current frame is in (named at the top): Set solved, Centers only, a scramble and the net change only those frames. <b>New section from here</b> gives the frames from this one on a state of their own; <b>Turns not marked from here</b> is one where only the centers count (it replaces First turn starts here). Sections are listed in the tab and marked on the Moves row.',
    'A part of a face can have any face (1–6), not only when its centre is in it; <b>R</b> now also offers “centre not in this part”. A part with a face shows on that face\'s row of the timeline; the Parts row shows the ones without a face.',
    'The Faces tab lists every part (frame, shape, face) to review: click one to go there.',
  ] },
  { id: 66, date: '2026-12-08', title: 'Turns you don\'t mark', items: [
    'For a solve you label for its faces only: enter the scramble as before (Cube tab), go to the frame where the first turn starts and press <b>First turn starts here</b> (Cube tab, <b>Turns not marked</b>). The colors hold up to there; after it only the centers count, so nothing is drawn or checked wrong, and you never need to mark when turns happen. The Moves row shows the stretch hatched.',
    'Label faces (N) and parts of faces as usual after it: corners are enough, and a part needs no face. Preview tracking follows the cube up to the first turn.',
  ] },
  { id: 65, date: '2026-12-08', title: 'Tracking holds the right tilt more often', items: [
    'When the tracker is unsure on a frame, it now also looks for the cube from scratch and keeps whichever pose lines up better with the grooves between the stickers. It used to carry on from its guess, which could leave the cube tilted wrongly for a hundred frames or more.',
    'On the four test videos, faces placed within half a sticker: 96% (was 89%), and it no longer depends much on small changes in the focal length.',
  ] },
  { id: 64, date: '2026-12-08', title: 'Parts on the timeline', items: [
    'The timeline has a <b>Parts</b> row under Moves: a mark on every frame with parts of faces (a number where there are several). Click a mark to go there and select the part (again: the next part on that frame); Delete removes it.',
  ] },
  { id: 63, date: '2026-12-08', title: 'Instructions under the video fit', items: [
    'The bar under the video is a little taller and its text takes two lines where needed, so the instructions are not cut off with “…”; hover over it to see all of it.',
    'In a narrow window, New face shows only the current shape: click it (or press G) for the next one.',
  ] },
  { id: 62, date: '2026-12-08', title: 'Grid points on request; shapes as pictures', items: [
    'Grid points are no longer draggable all the time: only the corners are, so a drag inside a face moves the whole face. Press <b>Y</b> (or <b>Edit grid points</b> in the panel) to drag the selected face\'s grid points; Y or Esc stops.',
    'While editing grid points, <b>Delete</b> puts back the one under the pointer, or with the pointer elsewhere all of them on that face here (Ctrl+Z undoes). <b>Put grid back</b> in the panel does the same.',
    'A moved grid point on the edge of a face now bends its outline too, instead of leaving the outline straight and the grid broken.',
    'Part sizes are pictures, in both orientations (2×3 and 3×2, 1×3 and 3×1, 1×2 and 2×1): the filled cells are the part, the dot is the corner you start from and the top edge the first side you click. A placed part can change shape in its panel.',
  ] },
  { id: 61, date: '2026-12-08', title: 'The centre of a part', items: [
    'When you set the face of a part of a face (1–6), a ring in the face\'s colour marks its centre sticker. Where the centre could be in more than one cell (a 2×3 has two, a 2×2 four), <b>R</b> switches it (Shift+R back), or <b>Other cell</b> in the panel. A 1×3 or 1×1 has only one.',
  ] },
  { id: 60, date: '2026-12-08', title: 'Grid points you can move; parts of faces are back', items: [
    'Every grid point of a face you label (its corners, where the grooves meet its edge, and the groove crossings) counts as a label. Select a face and drag any of them onto the groove; moved ones turn orange, and Delete with the pointer on one puts it back. Moving a corner leaves them where you put them.',
    'Parts of faces are back in New face (N, then G or the size buttons): 3×3 down to 1×1, for a face partly hidden or a layer turned part of the way. Their grid points move the same way. A part has no face unless its centre sticker is in it and you set one (1–6; 0 clears).',
    'Points mode is gone: label what you see as faces or parts instead.',
  ] },
  { id: 59, date: '2026-12-08', title: 'Points: the cube\'s corners and groove crossings, also mid-turn', items: [
    '<b>Points</b> (O, or the button next to New face): where the cube pose is known on the frame, a dot sits on each corner of the cube and each groove crossing and groove end you can see. Drag the ones that are off; <b>Enter</b> says the rest are right. No face to name: each dot knows where on the cube it is.',
    'During a turn, pick the layer that turns in the bar (U D L R F B M E S) and drag one of its points: the layer turns with it. Then fix single points. J goes to the middle of the next move without points.',
    'Parts of faces are gone from New face (Points does turns better); parts you made are kept and still shown.',
  ] },
  { id: 58, date: '2026-12-08', title: 'One face in view: tilt from the frames around', items: [
    'When one face fills the view, its outline barely tells which way the cube is tipped. Preview tracking now takes the tilt from nearby frames where two faces were seen well, so the thin faces beside the big one land on the right side more often.',
    'Previews made before this are marked as made by an older tracker: Run again to see the new one.',
  ] },
  { id: 57, date: '2026-12-08', title: 'Parts of faces', items: [
    'New face (N) has sizes: besides a whole face (3×3), a part of one (2×3, 1×3, 2×2, 1×2, 1×1; G cycles). Click the part\'s 4 corners, starting along its long side. For a layer turned part of the way, or layers pulled apart: each part has its own corners, so they need not line up.',
    'A part belongs to its frame only and takes the face it lies on (1–6 changes it). Drag its corners; Delete removes it. Parts are saved with your labels and leave whole faces alone.',
  ] },
  { id: 56, date: '2026-12-08', title: 'The tracker reads the grooves', items: [
    'Preview tracking and B now look for the grooves between the tiles and where they cross (the lines you place faces by), on every face it follows, thin ones beside a big face too, and fit the cube to them. Face outlines are about a fifth closer to yours, and faces seen at a steep angle are placed right more often.',
    'Previews made before this are marked as made by an older tracker: Run again to see the new one.',
  ] },
  { id: 55, date: '2026-12-07', title: 'Stop on a phone', items: [
    'While Preview tracking, B or T runs, the bar under the video has a <b>Stop</b> button (on a phone or tablet there is no Esc). New face (N) has <b>Cancel</b> and Fit cube has <b>Done</b> there too.',
    'The bar says what the tracker is doing in fewer words: which way, which of the two passes, and the frame (the count of frames followed is gone).',
  ] },
  { id: 54, date: '2026-12-07', title: 'The tracker learns the background', items: [
    'Preview tracking and B learn what is behind the cube: on the way back over the video, each pixel is compared with what is usually there when the cube is not (the table, the wall, where your hands usually are), so those colors are not taken for stickers. This helps most where one face fills the view and the next one is seen nearly edge-on: on your recordings, those faces within half a sticker went from 31% to 41%.',
    'Previews made before this are marked as made by an older tracker: Run again to see the new one.',
  ] },
  { id: 53, date: '2026-12-07', title: 'The preview first', items: [
    'The Faces tab is about the preview (W). Detect faces, Fit cube, Track cube, the 3D pose and colors are folded under <b>More tools</b>, each saying what it is for: the preview does what they do for the whole video.',
    '<b>Use here (U)</b>: on a frame where the preview is off, copy its faces into your labels (not reviewed) and drag the corners where they are wrong, instead of N and four clicks.',
    'The steps in the bar under the video are named <b>Cube lost</b> (where the preview does not follow the cube) and <b>Big error</b> (a face you labeled that it misses by more than 0.3 sticker).',
    'Colors are learned by themselves once about 4 frames are labeled, and again as you label more: no need to press Calibrate.',
  ] },
  { id: 52, date: '2026-12-07', title: 'More room for the video', items: [
    'The side bar folds to icons: the button at its foot, or <b>\\</b>. It stays folded until you unfold it.',
    'Under the video, one bar is always there, so the video never changes size: what is labeled on this frame, why J suggested it, the preview and its error, or what to do in the current mode. The instructions for a new face (N), Fit cube and tracking, and the faces found by Detect, are now in this bar instead of over the video.',
    'The controls under the video are one row, and <b>Next to label (J)</b> is in it. The test frames bar is gone.',
    'The Faces tab starts with the selected face, then the preview, the 3D pose, colors and detection. Face coverage and the list of face tracks are gone: the timeline shows both, each face\'s row with its number of keyframes.',
    '<b>Delete track</b> is on the timeline: point at a face\'s row label and click the bin (or Shift+Delete).',
    'The cube tracking test is replaced by the preview (W): the Faces tab gives its error against all the faces you labeled (shown, median, 90%, readable), and <b>Details</b> lists each face and downloads the same report. J picks the frames to label.',
  ] },
  { id: 51, date: '2026-12-07', title: 'The cube tracker on stickerless cubes', items: [
    'Track cube by colors (B), Preview tracking and the cube tracking test now also go back over the video and keep, on each frame, the pose that fits the colors better, so a wrong turn one way is fixed by the other. They take about twice as long.',
    'B finds the cube by its colors alone when the tile gaps are hard to see (stickerless cubes), weighs brightness less than hue (the top of the cube is usually brighter than its sides), and checks every few frames whether the cube has turned onto another side. On your two recordings: faces found 69% → 97% and 86% → 98%; outlines close enough to read the colors 64% → 88% and 87% → 97%.',
    'While you place the 4th corner of a new face (N), its 3×3 grid follows the pointer, so you can see whether the stickers line up before clicking. <b>I</b> hides or shows it.',
    'A saved preview (it is kept in this browser, per recording, not in the recording folder) made by an older version of the tracker is marked as such, with a button to run it again: the outlines you see are then the current tracker\'s.',
    'The Faces tab flags frames where two opposite faces are labeled (U and D, R and L, F and B), which cannot both be in view: one is the wrong face. The button goes to the frame.',
  ] },
  { id: 50, date: '2026-12-07', title: 'Where the files are', items: [
    'Fixed: clicking a switch low in the side panel (for example Show under Preview tracking) could push the whole annotator up, hiding the header and the tabs. The side panel now scrolls on its own, as it should have (long panels could be cut off before).',
    'The folder button at the top of the annotator (and <b>Details → Files</b>) shows where the recording is in your dataset folder (<code>recordings/&lt;name&gt;</code>, with a Copy button), its files, and how to upload the folder or just its labels to a data repository on GitHub. In browser storage, <b>Download the files</b> saves them instead.',
  ] },
  { id: 49, date: '2026-12-06', title: 'Label next to the preview', items: [
    'The corner view\'s instructions and the preview\'s status moved to a bar under the video, so they no longer cover the picture or the corner tiles.',
    'Preview tracking (W) now shows your labels too, with the preview lighter (dashed green), so you can keep labeling and compare as you go. The bar gives its error against the faces labeled on this frame (green ≤ 0.3 sticker, amber, red over 0.5) and steps to the <b>next frame it does not follow</b> or the <b>next labeled face it misses</b>. Apply and Discard are only in the Faces tab now (Apply asks first). The preview is kept in this browser, so it is still there after a reload (hidden until W).',
    '<b>J / Next to label</b> picks the frame worth labeling next: the test frames not labeled yet first (they keep the test fair), then where the preview loses the cube, has just found it or is about to lose it, or is unsure, away from frames you already labeled. <b>Skip</b> moves on.',
  ] },
  { id: 48, date: '2026-12-06', title: 'Preview tracking', items: [
    '<b>W</b> (or <b>Faces → Preview tracking</b>) tracks the cube by its colors over the whole video and shows the result on its own, in green, without changing your labels: step or play through it, with your own labels hidden or shown under it. The timeline marks where the cube was followed, and on a frame with faces you labeled the bar at the top gives the error against them in stickers.',
    '<b>Apply</b> adds the preview as unreviewed keyframes, as B does (your keyframes stay; Ctrl+Z removes them); <b>Discard</b> drops it. W hides and shows it. The preview is not saved: it is gone when the recording is closed.',
  ] },
  { id: 47, date: '2026-12-06', title: 'Steadier outlines from B', items: [
    'Track cube by colors (B) no longer copies each frame\'s own fit of a face\'s outline: it smooths how the outlines differ from the cube\'s pose over about a fifth of a second (ignoring stray fits) and smooths the pose a little more, so the outlines between and on keyframes hold still. Frame-to-frame jitter of the corners on a real recording: 0.07 → 0.02 sticker (90%: 0.33 → 0.08), with the same accuracy.',
    'The cube tracking test scores exactly what B shows on each frame and reports this jitter as <b>wobble</b>.',
  ] },
  { id: 46, date: '2026-12-06', title: 'Other faces in the corner view', items: [
    'The corner view (Q) also shows the other faces labeled on the frame: their outlines, and a ring at each of their corners with the face\'s letter (white on a keyframe, amber when interpolated), so corners the faces share can be placed consistently. <b>O</b> hides or shows them.',
  ] },
  { id: 45, date: '2026-12-06', title: 'Cube tracking off the page', items: [
    'Track cube by colors (B) and the cube tracking test run the tracker in the background (a worker), so the app stays responsive while they work, also offline.',
    'The last cube tracking test result is kept in this browser: <b>Last result</b> and <b>Download report</b> are still there after a reload.',
  ] },
  { id: 44, date: '2026-12-06', title: 'A more accurate cube tracker', items: [
    'Track cube by colors (B) now aligns the cube to the colors each sticker should have (learned on the video), tries the cube one sticker over in every direction, and fits each face\'s outline on its own. Measured against your hand labels on the demo: faces found 75% → 88%, outlines close enough to read the colors 44% → about 80%, typical error from half a sticker to a fifth.',
    'B also adds keyframes wherever the cube moves, not only at the ends of a stretch (a bug left the outlines off between sparse keyframes), and is about twice as fast.',
    'The cube tracking test reports errors in stickers on your labeled face, so they mean the same at any distance and angle, with the targets (median 0.15 sticker, 90% within 0.3, 95% found); faces seen at a steep angle count for found only.',
    'B and the cube tracking test keep going at full speed in a minimized or hidden window.',
  ] },
  { id: 43, date: '2026-12-06', title: 'Corners outside the picture', items: [
    'A face cut by the edge of the picture can now be labeled at its true size: zoom out below 100% (− key or the wheel) to get room around the video, then place the corner outside the picture. Dragging corners and whole faces works there too (up to half the frame\'s size out).',
  ] },
  { id: 42, date: '2026-12-06', title: 'Download labels in a dataset folder', items: [
    '<b>Details → Recording</b> now has <b>Download labels</b> with a dataset folder too, and says where the labels file is saved.',
  ] },
  { id: 41, date: '2026-12-06', title: 'Test frames at hand', items: [
    'Once test frames are suggested (Details → Cube tracking test), a bar under the video shows your progress and steps through them, whatever tab is open: <b>J</b> goes to the next test frame not labeled yet, and <b>Test cube tracking</b> is right there. The test frames are marked on the timeline (green once labeled). <b>Skip this frame</b> leaves out a frame where a layer is turning.',
  ] },
  { id: 40, date: '2026-12-06', title: 'The demo clip in your dataset folder', items: [
    '<b>Load a demo…</b> now also works with a dataset folder (and so in the installed app): the 8-second clip is added to the folder as a recording, with its true moves, and labels on it are saved there like on any recording. Loading it again opens it. Labels you made on it in try mode in this browser come along.',
  ] },
  { id: 39, date: '2026-12-06', title: 'Cube tracking test', items: [
    '<b>Details → Cube tracking test</b>: label faces on about 24 suggested frames, then <b>Test cube tracking</b> measures how far the labels Track cube by colors (B) would put there are from yours, face by face. Show draws its outline over yours; Download report saves the numbers to send.',
    'Labels on a demo video are now kept in your browser, so they survive a reload: open the demo again and they are back.',
  ] },
  { id: 38, date: '2026-12-06', title: 'Reload works in every window', items: [
    '<b>Reload</b> (“A new version is ready”) did nothing in a window when the update had already been applied in another one, for example the installed app with a browser tab open. It now reloads in every window, and if the open recording’s labels cannot be saved first, it says so and asks.',
  ] },
  { id: 37, date: '2026-12-06', title: 'Track the cube by its colors', items: [
    '<b>Track cube</b> (B) no longer needs labeled faces to start: when the cube state and its moves are known, it finds the cube by its colors, follows it through the video and adds keyframes (not reviewed) for every face it sees. On the stickerless demo solve it finds a correct face on about 80% of the frames between moves.',
  ] },
  { id: 36, date: '2026-12-06', title: 'Detection on stickerless cubes', items: [
    '<b>Detect</b> (S) now finds faces on stickerless cubes: tiles of one color are split along the thin seams between them.',
    'When the cube state on the frame is known (load the true moves on the demo, for example), Detect also fits the whole cube to the frame and outlines the faces the color grid missed. It takes about a second.',
  ] },
  { id: 35, date: '2026-12-06', title: 'A quick demo clip', items: [
    '<b>Load a demo video</b> now offers an 8-second clip served with the app (1 MB): it opens at once, also on a phone, and tracking works on it. The whole 42 MB solve from Hugging Face is still there.',
  ] },
  { id: 34, date: '2026-12-06', title: 'Load a demo video', items: [
    'No cube video at hand? <b>Load a demo video</b> (start screen, or Library in try mode) downloads a real solve from the cubed-data-v1 dataset on Hugging Face (by Manas, CC BY-SA 4.0) and opens it to try detection and labeling.',
    'It starts from the scrambled cube state, and <b>Cube state → Load the true moves</b> shows the 91 moves the smart cube logged, on the timeline.',
  ] },
  { id: 33, date: '2026-12-06', title: 'Updates on phones', items: [
    'On a phone (or any narrow window) “A new version is ready · Reload” now shows as a banner at the top; before, it was hidden with the sidebar.',
  ] },
  { id: 32, date: '2026-12-06', title: 'Calibrated colors and color evidence', items: [
    '<b>Calibrate colors</b> (Faces tab) learns the recording’s own sticker colors from the labeled keyframes, allowing for the light on each face, so a shaded orange is no longer taken for red. Stickers under a finger nobody marked covered are left out.',
    'The color check, <b>C</b>, face suggestions and detection then use those colors.',
    '<b>E</b> shows the color evidence: a square on every sticker the labels or the 3D pose show, in the color it most likely is; a grey ring for a finger or glare; a red ring where the cube state disagrees.',
  ] },
  { id: 31, date: '2026-12-06', title: 'Try it without a folder, also on a phone', items: [
    'The start screen has <b>Try it without a folder</b> (or open the app with <code>?try</code>): open a video from your files or camera roll, or record one, and try face detection and labeling. Nothing is saved; Annotate → Details downloads the labels and the video to keep them.',
    'Works on phones and tablets, where no folder can be chosen: the app lays itself out for a small screen, detected faces get <b>Accept all</b> and <b>Dismiss</b> buttons, and on a touch screen <b>Record with the camera app</b> records a clip with the phone’s own camera.',
    'Record → <b>Detect faces live</b> outlines the faces the detector finds on the camera preview, before or while recording.',
  ] },
  { id: 30, date: '2026-12-06', title: 'The layer turns during a move', items: [
    'Between a move’s first and last frame the layer now turns on the video: the turning face’s stickers spin, and with a 3D pose the stickers it carries off the side faces are drawn where they are, with the layer’s outline in orange. A move with the wrong face or timing stands out at once.',
    'The 3D view turns the layer too, and the color check leaves the moving stickers out.',
  ] },
  { id: 29, date: '2026-12-06', title: 'Moves on the timeline', items: [
    'A solve can be labeled past its first move: <b>X</b> adds a layer turn at the current frame (type the face, then <kbd>\'</kbd> or <kbd>2</kbd>), or changes the selected one. Moves appear in their own row on the timeline: drag one to shift it, drag its ends to set when it starts and finishes; <b>Delete</b> removes it, <b>,</b> / <b>.</b> go between moves.',
    'Every frame now has its own cube state (the start state plus the moves done by then): the sticker overlay, the color check, face suggestions, the 3D view and <b>C</b> use it.',
    'The Cube state tab lists the moves and says whether they end solved. Recordings imported from cubed-data-v1 can load their true moves, to review and fine-tune.',
  ] },
  { id: 28, date: '2026-12-06', title: 'Real solves with known moves', items: [
    '<b>tools/import_cubed.py</b> imports a real solve from the cubed-data-v1 dataset (phone videos of a smart cube, 120 fps, CC BY-SA 4.0): the cube state is set to the scrambled start, and the cube’s true moves are kept in <code>reference/moves.json</code> for testing.',
    'With <code>--align</code> it finds where the move log sits in the video from the video’s motion (within about 4 frames on the capture with known frames).',
    'The Library marks these recordings as Dataset; Details shows the capture, attribution and licence.',
  ] },
  { id: 27, date: '2026-12-06', title: 'Track the whole cube', items: [
    '<b>B / Shift+B</b> follows the whole cube forward or back from the last cube pose on a keyframe: every visible face is tracked, one 3D pose holds them together, and faces turning into view are picked up.',
    'Afterwards it adds unreviewed keyframes for every face facing the camera, only where the 3D interpolation needs them, and marks where faces leave view. Esc stops and keeps what was tracked; Ctrl+Z removes it all.',
  ] },
  { id: 26, date: '2026-12-06', title: '3D interpolation, one-face poses, Fit cube', items: [
    'Between keyframes, faces follow the cube’s 3D pose interpolated smoothly, so a turning face swings and changes perspective like the real one (switch in the 3D pose panel). Far fewer keyframes are needed.',
    'A keyframe with a single face gets a pose too, once the recording’s focal length is known.',
    '<b>Fit cube (M)</b>: place the whole cube by dragging its corners (or inside it to move it); every face facing the camera gets a keyframe from the one pose.',
    'The Python loader (tools/cubecam_labels.py) interpolates the same way.',
  ] },
  { id: 25, date: '2026-12-06', title: 'Whole-cube outline and 3D view', items: [
    'With a 3D pose, all 12 cube edges are drawn over the video (hidden ones dashed).',
    'The 3D pose panel shows the cube in 3D as the camera sees it, in the cube state’s colors. Drag to look around; double-click goes back.',
  ] },
  { id: 24, date: '2026-12-06', title: '3D pose fitting', items: [
    'With 2 or more faces labeled on a frame, the cube’s 3D pose and the camera’s focal length are fitted. The other faces are predicted (dashed blue); click one to add it. <b>P</b> shows or hides them.',
    'The panel says when faces do not fit one cube (wrong face, turned, or a corner off). The pose is saved in labels.json.',
  ] },
  { id: 23, date: '2026-12-06', title: 'Labeling timer', items: ['A timer at the top of the annotator shows the active time spent labeling the recording (it pauses after 20 s without input).'] },
  { id: 22, date: '2026-12-06', title: 'No more wrong covers from the tracker', items: ['The tracker no longer marks stickers as covered. The Faces panel offers to clear covers an earlier version set.'] },
  { id: 21, date: '2026-12-06', title: 'T tracks to this frame', items: ['<b>T</b> tracks the selected face from its previous keyframe to the current frame and adds one unreviewed keyframe there (<b>Shift+T</b>: from the next one). <b>H</b> goes to where interpolation is furthest from the tracked path.'] },
  { id: 20, date: '2026-12-06', title: 'Tracker test and clip capture', items: [
    'Details → Test the tracker measures the face tracker against your keyframes (numbers only, safe to share).',
    'Add video → Capture: record a clip of a YouTube video or a video file straight into the dataset.',
  ] },
  { id: 19, date: '2026-12-06', title: 'Add video clips', items: ['Library → Add video: add a clip of a YouTube video or a video file (tools/add_video.py), with where it came from.'] },
  { id: 18, date: '2026-12-06', title: 'Face tracker', items: ['The annotator can follow a labeled face from frame to frame.'] },
  { id: 17, date: '2026-12-06', title: 'Labeling time and keyframe history', items: [
    'The active labeling time is saved with each recording.',
    'Every keyframe records where it came from (you, detection, tracking), whether it was reviewed, and what a tool proposed.',
  ] },
  { id: 16, date: '2026-12-06', title: 'Corner view', items: ['<b>Q</b> shows zoomed views of the 4 corners of the selected face; click or drag in one to place it. <b>G</b> hides a face between two keyframes.'] },
  { id: 15, date: '2026-12-06', title: 'Installable, offline, updates', items: [
    'Install CubeCam Studio as an app that also opens without internet; Import recordings from another folder.',
    'Check for updates in the sidebar; the app version is shown below it.',
  ] },
  { id: 14, date: '2026-12-06', title: 'Face detection and color check', items: [
    '<b>S</b> finds faces on the current frame; click one to accept it.',
    'Live color check: a ring around each sticker shows the color the camera sees (<b>V</b>).',
  ] },
  { id: 13, date: '2026-12-06', title: 'Easier editing', items: ['Named undo / redo steps, moving keyframes between faces on the timeline, <b>C</b> reads colors for the current appearance only.'] },
  { id: 12, date: '2026-12-05', title: 'Annotator basics', items: ['Corner magnifier, zoom and frame stepping, one track per face; orientation picker on the Record form (white top, green front by default).'] },
  { id: 11, date: '2026-12-05', title: 'CubeCam Studio', items: ['Record cube videos with your webcam, keep them in a dataset folder, and label the faces frame by frame.'] },
];

const seen = () => +prefs.get('changesSeen', 0);
export const hasNews = () => CHANGES[0].id > seen();
export function markSeen() { prefs.set('changesSeen', CHANGES[0].id); }

// Fills the dialog with the changes; entries newer than the last visit are marked new.
export function showChanges(dlg) {
  const last = seen();
  dlg.className = 'wide';
  dlg.innerHTML = `<form method="dialog"><h3>What’s new</h3>
    <div class="changes">${CHANGES.map(c => `<section class="chg${c.id > last ? ' new' : ''}"><h4>${esc(c.title)}${c.id > last ? ' <span class="tag new">new</span>' : ''} <span class="mut sm">${c.date}</span></h4><ul>${c.items.map(i => `<li>${i}</li>`).join('')}</ul></section>`).join('')}</div>
    <p class="mut sm" style="margin-top:12px">Planned next: see ROADMAP.md in the repository.</p>
    <div class="dlg-actions"><button class="btn primary" value="ok">Close</button></div></form>`;
  dlg.onclose = () => { dlg.className = ''; };
  markSeen(); dlg.showModal();
}
