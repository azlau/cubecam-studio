#!/bin/sh
# Assembles the site like the deploy workflow does: tests/build_site.sh <out dir> <version>
set -e
cd "$(dirname "$0")/.."
rm -rf "$1"; mkdir -p "$1"
cp -r index.html sw.js manifest.webmanifest icon.svg icon-192.png icon-512.png css js vendor "$1"/
sed -i "s/__VERSION__/$2/g" "$1/index.html" "$1/sw.js"
