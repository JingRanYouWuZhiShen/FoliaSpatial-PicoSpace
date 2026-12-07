@echo off
setlocal
echo [CyberMusicPlayer] Starting Route A (WebSpatial + WebXR) Dev Server on port 5173...
cd /d "%~dp0..\apps\route-a-webspatial"
if not exist "node_modules" (
    echo [CyberMusicPlayer] Installing dependencies via npm.cmd...
    call "C:\Program Files\nodejs\npm.cmd" install
)
set "PATH=C:\Program Files\nodejs;%PATH%"
call "C:\Program Files\nodejs\npm.cmd" run dev
