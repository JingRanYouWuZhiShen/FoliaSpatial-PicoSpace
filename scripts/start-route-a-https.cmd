@echo off
setlocal
echo [Folia Spatial] Starting Route A LAN HTTPS Dev Server (port 5174) for Physical PICO Headset Wi-Fi WebXR/MR...
if "%DEVTOOLS%"=="" if exist "F:\PicoSpacePro\DevTools" set "DEVTOOLS=F:\PicoSpacePro\DevTools"
if not "%DEVTOOLS%"=="" set "npm_config_cache=%DEVTOOLS%\npm-cache"
set "GIT_DIR_VS=E:\Microsoft Visual Studio\18\Community\Common7\IDE\CommonExtensions\Microsoft\TeamFoundation\Team Explorer\Git\cmd"
if exist "%GIT_DIR_VS%" set "PATH=%GIT_DIR_VS%;%PATH%"
if exist "C:\Program Files\nodejs" set "PATH=C:\Program Files\nodejs;%PATH%"
set "NPM_CMD=npm.cmd"
if exist "C:\Program Files\nodejs\npm.cmd" set "NPM_CMD=C:\Program Files\nodejs\npm.cmd"
cd /d "%~dp0..\apps\route-a-webspatial"
if not exist "node_modules" (
    echo [Folia Spatial] Installing dependencies via npm...
    call "%NPM_CMD%" install --no-audit --no-fund
)
call "%NPM_CMD%" run dev:https
