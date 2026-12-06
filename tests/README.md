# Tests

- `node cubetest.mjs`: cube model unit tests (moves, scrambles, validation).
- `node posetest.mjs`: 3D pose fit on the synthetic video's true corners (focal length, predicted faces, a turned face).
- `./make_fixtures.sh`: renders a synthetic cube video with a known scramble and per-frame ground truth (`fixtures/`).
- `node e2e_offline.cjs`: builds the site like the deploy (`../build.sh`), serves it on port 8766 and checks that it is installable, opens offline and offers a reload after a new deploy.
- Serve the app (`../start.sh`), then `node e2e_import.cjs` (Import recordings), `node e2e_detect.cjs` (face detection in the annotator), `node e2e_track.cjs` (face tracker: T / Shift+T), `python3 addvideo_test.py` and `node e2e_addvideo.cjs` (adding clips with tools/add_video.py; the URL path uses a stand-in for yt-dlp, no network), `node e2e_capture.cjs` (capturing a clip in the app; frames come from the player's own stream instead of tab sharing, and YouTube's player API is a stand-in), `node e2e_bench.cjs` (the tracker test), `node e2e_pose.cjs` (3D pose: fit, predicted faces, saved pose), and `node e2e.cjs` and `node e2e_rot.cjs` (Playwright + Chromium). They record from a fake camera playing the synthetic video, check the saved files, check frame-exact seeking, label faces and compare the suggested face, rotation and sticker colors with ground truth.
