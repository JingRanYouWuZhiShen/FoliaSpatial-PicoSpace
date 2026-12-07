@echo off
setlocal

REM =========================================================================
REM PICO Emulator (PICO OS 6 v6.3.0) Debug Entry (100% Bound to F: Drive)
REM Usage:
REM   .\scripts\pico-debug.cmd status
REM   .\scripts\pico-debug.cmd doctor
REM   .\scripts\pico-debug.cmd emulator-start
REM   .\scripts\pico-debug.cmd emulator-stop
REM   .\scripts\pico-debug.cmd connect
REM   .\scripts\pico-debug.cmd launch-webapp
REM   .\scripts\pico-debug.cmd open-sandbox
REM   .\scripts\pico-debug.cmd logcat
REM =========================================================================

set "DEVTOOLS=F:\PicoSpacePro\DevTools"
set "PICO_HOME=%DEVTOOLS%\PicoHome"
set "ANDROID_HOME=%DEVTOOLS%\Android\Sdk"
set "ANDROID_SDK_ROOT=%DEVTOOLS%\Android\Sdk"
set "ANDROID_USER_HOME=%DEVTOOLS%\Android"
set "ANDROID_AVD_HOME=%DEVTOOLS%\Android\avd"
set "JAVA_HOME=C:\Program Files\Microsoft\jdk-25.0.4.7-hotspot"
set "npm_config_prefix=%DEVTOOLS%\npm-global"
set "npm_config_cache=%DEVTOOLS%\npm-cache"
set "TEMP=%DEVTOOLS%\temp"
set "TMP=%DEVTOOLS%\temp"
set "PICO_CLI_NO_TELEMETRY=1"
set "GIT_DIR_VS=E:\Microsoft Visual Studio\18\Community\Common7\IDE\CommonExtensions\Microsoft\TeamFoundation\Team Explorer\Git\cmd"
set "PATH=%DEVTOOLS%\npm-global;%DEVTOOLS%\Android\Sdk\cmdline-tools\latest\bin;%DEVTOOLS%\Android\Sdk\platform-tools;%GIT_DIR_VS%;C:\Program Files\nodejs;%JAVA_HOME%\bin;%PATH%"

set "ADB_EXE=%DEVTOOLS%\Android\Sdk\platform-tools\adb.exe"
set "PICO_CLI=%DEVTOOLS%\npm-global\pico-cli.cmd"
set "ACTION=%~1"
if "%ACTION%"=="" set "ACTION=status"

if /I "%ACTION%"=="status" goto :do_status
if /I "%ACTION%"=="doctor" goto :do_doctor
if /I "%ACTION%"=="emulator-start" goto :do_start
if /I "%ACTION%"=="emulator-stop" goto :do_stop
if /I "%ACTION%"=="connect" goto :do_connect
if /I "%ACTION%"=="launch-webapp" goto :do_webapp
if /I "%ACTION%"=="open-sandbox" goto :do_sandbox
if /I "%ACTION%"=="logcat" goto :do_logcat

echo Unknown action: %ACTION%
echo Available: status ^| doctor ^| emulator-start ^| emulator-stop ^| connect ^| launch-webapp ^| open-sandbox ^| logcat
goto :eof

:do_status
echo ============================================================
echo   CyberMusicPlayer F-Drive DevTools Status [%DEVTOOLS%]
echo ============================================================
echo [OK] PICO_HOME    : %PICO_HOME%
echo [OK] ANDROID_HOME : %ANDROID_HOME%
echo [OK] AVD Storage  : %DEVTOOLS%\PicoAvd (Pico_Emulator_6_3)
call "%PICO_CLI%" --version
call "%PICO_CLI%" emulator status
echo --- Active ADB Devices ---
"%ADB_EXE%" devices
echo --- Active ADB Reverse Tunnels ---
"%ADB_EXE%" reverse --list
goto :eof

:do_doctor
call "%PICO_CLI%" emulator doctor
goto :eof

:do_start
echo [PICO] Starting PICO OS 6 Spatial Emulator from F: drive (Pico_Emulator_6_3)...
call "%PICO_CLI%" emulator start --avd Pico_Emulator_6_3
goto :eof

:do_stop
echo [PICO] Stopping running PICO Spatial Emulator...
call "%PICO_CLI%" emulator stop
goto :eof

:do_connect
echo [1/2] Setting up ADB Reverse Tunnel (tcp:5173 to tcp:5173)...
"%ADB_EXE%" reverse tcp:5173 tcp:5173
echo [2/2] Opening Route A in PICO Browser via true localhost Secure Context...
"%ADB_EXE%" shell am start -a android.intent.action.VIEW -d "http://localhost:5173/?pico_debug=1"
echo [DONE] Opened http://localhost:5173 (WebXR Unlocked!). Inspect via PC Chrome at chrome://inspect/#devices
goto :eof

:do_webapp
echo [1/2] Setting up ADB Reverse Tunnel (tcp:5173 to tcp:5173)...
"%ADB_EXE%" reverse tcp:5173 tcp:5173
echo [2/2] Launching CyberMusicPlayer as Standalone WebSpatial App...
call "%PICO_CLI%" url launch --manifest-url "http://localhost:5173/manifest.webmanifest"
echo [DONE] Launched WebSpatial Standalone App.
goto :eof

:do_sandbox
"%ADB_EXE%" reverse tcp:5173 tcp:5173
"%ADB_EXE%" shell am start -a android.intent.action.VIEW -d "http://localhost:5173/emulator-sandbox.html"
goto :eof

:do_logcat
echo [Logcat] Streaming PICO Emulator WebXR / Chromium logs (Press Ctrl+C to stop)...
"%ADB_EXE%" logcat -v time chromium:V WebSpatial:V PicoBrowser:V *:S
goto :eof
