# Tests

- `node cubetest.mjs`: cube model unit tests (moves, scrambles, validation).
- `./make_fixtures.sh`: renders a synthetic cube video with a known scramble and per-frame ground truth (`fixtures/`).
- Serve the app (`../start.sh`), then `node e2e.cjs` and `node e2e_rot.cjs` (Playwright + Chromium). They record from a fake camera playing the synthetic video, check the saved files, check frame-exact seeking, label faces and compare the suggested face, rotation and sticker colors with ground truth.
