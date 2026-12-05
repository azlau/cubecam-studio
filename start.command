#!/bin/sh
# Serves CubeCam Studio on http://localhost:8765 and opens it in your browser.
cd "$(dirname "$0")" || exit 1
PORT="${PORT:-8765}"
URL="http://localhost:$PORT/"
if command -v python3 >/dev/null 2>&1; then PY=python3; else PY=python; fi
( sleep 1; if command -v open >/dev/null 2>&1; then open "$URL"; elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL"; fi ) &
echo "CubeCam Studio is running at $URL (open it in Chrome or Edge). Press Ctrl+C to stop."
exec "$PY" -m http.server "$PORT" --bind 127.0.0.1
