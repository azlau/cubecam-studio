#!/bin/sh
# Assembles the deployable site (app files only, with the version stamped in):
#   ./build.sh <out dir> <version>
# Used by the GitHub Pages workflow, Cloudflare Pages and tests/e2e_offline.cjs.
set -e
cd "$(dirname "$0")"
# version: the argument, else the commit Cloudflare Pages builds, else "dev"
OUT="${1:-_site}"; VER="${2:-$(printf %s "${CF_PAGES_COMMIT_SHA:-dev}" | cut -c1-7)}"
rm -rf "$OUT"; mkdir -p "$OUT"
cp -r index.html sw.js manifest.webmanifest icon.svg icon-192.png icon-512.png css js vendor demo "$OUT"/
mkdir -p "$OUT/tools" && cp tools/add_video.py "$OUT/tools/"   # downloadable from the Add video dialog
touch "$OUT/.nojekyll"
printf 'User-agent: *\nDisallow: /\n' > "$OUT/robots.txt"
sed -i "s/__VERSION__/$VER/g" "$OUT/index.html" "$OUT/sw.js"
