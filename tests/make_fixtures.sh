#!/bin/sh
# Builds the synthetic test video (needs node, python3 with numpy + Pillow, ffmpeg).
set -e
cd "$(dirname "$0")"; mkdir -p fixtures
node -e "import('../js/cube.js').then(C=>{const s=\"R U2 F' L D2 B R' U F2 D' L2 B' U R2 F D L' B2 U' R\";require('fs').writeFileSync('fixtures/state.json',JSON.stringify({scramble:s,state:C.applyAlg(C.solved(),s)}))})"
python3 render.py
python3 render_turn.py
ffmpeg -loglevel error -y -i fixtures/cube.y4m -c:v libvpx-vp9 -b:v 1M -g 30 -an -r 30 fixtures/test.webm
ffmpeg -loglevel error -y -i fixtures/test.webm -vf transpose=1 -c:v libvpx-vp9 -b:v 1M -g 30 fixtures/test_rot.webm
echo "fixtures ready"
