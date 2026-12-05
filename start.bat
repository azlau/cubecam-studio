@echo off
cd /d "%~dp0"
echo CubeCam Studio is running at http://localhost:8765/ (open it in Chrome or Edge). Close this window to stop.
start "" http://localhost:8765/
python -m http.server 8765 --bind 127.0.0.1 2>nul || py -m http.server 8765 --bind 127.0.0.1
pause
