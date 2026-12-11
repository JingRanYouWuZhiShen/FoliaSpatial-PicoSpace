@echo off
setlocal
echo [Folia Spatial] Starting Route A LAN HTTPS Dev Server (port 5174) for Physical PICO Headset Wi-Fi WebXR/MR...
set "DEVTOOLS=F:\PicoSpacePro\DevTools"
set "npm_config_cache=%DEVTOOLS%\npm-cache"
set "GIT_DIR_VS=E:\Microsoft Visual Studio\18\Community\Common7\IDE\CommonExtensions\Microsoft\TeamFoundation\Team Explorer\Git\cmd"
set "PATH=C:\Program Files\nodejs;%GIT_DIR_VS%;%PATH%"
cd /d "%~dp0..\apps\route-a-webspatial"
if not exist "node_modules" (
    echo [Folia Spatial] Installing dependencies via npm.cmd...
    call "C:\Program Files\nodejs\npm.cmd" install --no-audit --no-fund
)
call "C:\Program Files\nodejs\npm.cmd" run dev:https
