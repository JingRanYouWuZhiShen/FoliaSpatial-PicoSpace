@echo off
setlocal

REM =========================================================================
REM Folia Spatial ? One-Click PICO Space On-Device WebApp + Node.js Builder
REM (100% Bound to F:\PicoSpacePro\DevTools ? Zero C: Drive Cache Pollution)
REM
REM Architecture:
REM   Embeds Node.js 18.20.4 (`libnode.so`) + genuine `@neteasecloudmusicapienhanced/api`
REM   + Folia Spatial WebXR PWA inside a resident PICO Space local service (`localhost:15173`),
REM   opening directly as a native WebXR PWA Web Application in PICO Spatial Browser!
REM
REM Usage:
REM   .\scripts\build-pico-apk.cmd              (Build frontend + Node bundle + Release/Debug APKs)
REM   .\scripts\build-pico-apk.cmd install      (Install Release APK to connected PICO / Emulator & launch)
REM   .\scripts\build-pico-apk.cmd build-install (Full rebuild + install + launch)
REM =========================================================================

set "REPO_ROOT=%~dp0.."
for %%I in ("%REPO_ROOT%") do set "REPO_ROOT=%%~fI"

if "%DEVTOOLS%"=="" (
    if exist "F:\PicoSpacePro\DevTools" set "DEVTOOLS=F:\PicoSpacePro\DevTools"
)

if not "%DEVTOOLS%"=="" (
    set "PICO_HOME=%DEVTOOLS%\PicoHome"
    set "GRADLE_USER_HOME=%DEVTOOLS%\GradleHome"
    if exist "%DEVTOOLS%\Android\Sdk" (
        set "ANDROID_HOME=%DEVTOOLS%\Android\Sdk"
        set "ANDROID_SDK_ROOT=%DEVTOOLS%\Android\Sdk"
        set "ANDROID_USER_HOME=%DEVTOOLS%\Android"
        set "ANDROID_AVD_HOME=%DEVTOOLS%\Android\avd"
    )
    if exist "%DEVTOOLS%\jdk-21" set "JAVA_HOME=%DEVTOOLS%\jdk-21"
    set "npm_config_prefix=%DEVTOOLS%\npm-global"
    set "npm_config_cache=%DEVTOOLS%\npm-cache"
    set "TEMP=%DEVTOOLS%\temp"
    set "TMP=%DEVTOOLS%\temp"
    set "PATH=%DEVTOOLS%\npm-global;%PATH%"
)

if "%ANDROID_HOME%"=="" if not "%ANDROID_SDK_ROOT%"=="" set "ANDROID_HOME=%ANDROID_SDK_ROOT%"
if "%ANDROID_HOME%"=="" if exist "%LOCALAPPDATA%\Android\Sdk" set "ANDROID_HOME=%LOCALAPPDATA%\Android\Sdk"
if not "%ANDROID_HOME%"=="" set "PATH=%ANDROID_HOME%\cmdline-tools\latest\bin;%ANDROID_HOME%\platform-tools;%PATH%"
if not "%JAVA_HOME%"=="" set "PATH=%JAVA_HOME%\bin;%PATH%"

set "PICO_CLI_NO_TELEMETRY=1"
set "GIT_DIR_VS=E:\Microsoft Visual Studio\18\Community\Common7\IDE\CommonExtensions\Microsoft\TeamFoundation\Team Explorer\Git\cmd"
if exist "%GIT_DIR_VS%" set "PATH=%GIT_DIR_VS%;%PATH%"
if exist "C:\Program Files\nodejs" set "PATH=C:\Program Files\nodejs;%PATH%"

set "NPM_CMD=npm.cmd"
if exist "C:\Program Files\nodejs\npm.cmd" set "NPM_CMD=C:\Program Files\nodejs\npm.cmd"

set "ROUTE_A_DIR=%REPO_ROOT%\apps\route-a-webspatial"
set "ROUTE_B_DIR=%REPO_ROOT%\apps\route-b-pico-spatial"
set "RELEASE_DIR=%REPO_ROOT%\release"
set "APP_VERSION=v0.9.2"
set "RELEASE_APK=%RELEASE_DIR%\FoliaSpatial-PicoSpace-%APP_VERSION%-release.apk"
set "STORE_ARM64_APK=%RELEASE_DIR%\FoliaSpatial-PicoSpace-%APP_VERSION%-store-arm64-release.apk"
set "DEBUG_APK=%RELEASE_DIR%\FoliaSpatial-PicoSpace-%APP_VERSION%-debug.apk"
set "ADB_EXE=adb"
if not "%ANDROID_HOME%"=="" if exist "%ANDROID_HOME%\platform-tools\adb.exe" set "ADB_EXE=%ANDROID_HOME%\platform-tools\adb.exe"
set "PACKAGE_NAME=com.cybermusic.foliaspatial"

set "ACTION=%~1"
if "%ACTION%"=="" set "ACTION=build"

if /I "%ACTION%"=="build" goto :do_build
if /I "%ACTION%"=="install" goto :do_install
if /I "%ACTION%"=="build-install" goto :do_build_install

echo Unknown action: %ACTION%
echo Usage: scripts\build-pico-apk.cmd [build ^| install ^| build-install]
exit /b 1

:do_build
echo ============================================================
echo   [1/3] Building Folia Spatial Production PWA Web Bundle...
echo ============================================================
pushd "%ROUTE_A_DIR%"
call "%NPM_CMD%" run build
if errorlevel 1 (
    popd
    echo [ERROR] Frontend build failed.
    exit /b 1
)
popd

echo ============================================================
echo   [2/3] Packaging Embedded Node.js 18 + NetEase API + PWA...
echo ============================================================
node "%REPO_ROOT%\scripts\pack-pico-node-runtime.mjs"
if errorlevel 1 (
    echo [ERROR] Packaging Node.js runtime and web-dist archives failed.
    exit /b 1
)

echo ============================================================
echo   [3/3] Compiling Signed PICO Space WebApp Engine APKs...
echo ============================================================
pushd "%REPO_ROOT%"
call "%REPO_ROOT%\gradlew.bat" -PincludeX86=true -PrebuildJni=true testDebugUnitTest assembleRelease assembleDebug
if errorlevel 1 (
    popd
    echo [ERROR] Gradle Universal APK compilation failed.
    exit /b 1
)
if not exist "%RELEASE_DIR%" mkdir "%RELEASE_DIR%"
copy /Y "%REPO_ROOT%\app\build\outputs\apk\release\app-release.apk" "%RELEASE_APK%" >nul
copy /Y "%REPO_ROOT%\app\build\outputs\apk\debug\app-debug.apk" "%DEBUG_APK%" >nul

call "%REPO_ROOT%\gradlew.bat" assembleRelease
if errorlevel 1 (
    popd
    echo [ERROR] Gradle Store ARM64 APK compilation failed.
    exit /b 1
)
copy /Y "%REPO_ROOT%\app\build\outputs\apk\release\app-release.apk" "%STORE_ARM64_APK%" >nul
popd

echo ============================================================
echo   [DONE] Standalone PICO Space WebApp + Node.js APK Ready:
echo     Universal Release: %RELEASE_APK%
echo     Store ARM64 APK:   %STORE_ARM64_APK%
echo     Universal Debug:   %DEBUG_APK%
echo ============================================================
goto :eof

:do_build_install
call :do_build
if errorlevel 1 exit /b 1
goto :do_install

:do_install
if not exist "%RELEASE_APK%" (
    echo [ERROR] Release APK not found at %RELEASE_APK%. Run scripts\build-pico-apk.cmd first.
    exit /b 1
)
echo ============================================================
echo   Installing Folia Spatial WebApp Engine onto PICO device...
echo ============================================================
"%ADB_EXE%" install -r "%RELEASE_APK%"
if errorlevel 1 (
    echo [ERROR] ADB install failed. Make sure PICO Space Pro or PICO Emulator is connected.
    exit /b 1
)
echo [OK] Installed %PACKAGE_NAME%. Launching in PICO Spatial Browser...
"%ADB_EXE%" shell am start -n "%PACKAGE_NAME%/.platform.LaunchActivity"
echo [DONE] Folia Spatial WebApp (http://localhost:15173) is running on PICO Space!
goto :eof
