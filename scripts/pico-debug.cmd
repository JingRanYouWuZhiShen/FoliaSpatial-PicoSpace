@echo off
chcp 65001 >nul
setlocal

REM =========================================================================
REM PICO Emulator (PICO OS 6 v6.3.0) 一键联调批处理入口 (100% 绑定 F 盘工具仓)
REM 无需修改 PowerShell 执行策略，直接在 PowerShell 或 CMD 运行:
REM   .\scripts\pico-debug.cmd status
REM   .\scripts\pico-debug.cmd emulator-start
REM   .\scripts\pico-debug.cmd emulator-stop
REM   .\scripts\pico-debug.cmd connect
REM   .\scripts\pico-debug.cmd launch-webapp
REM   .\scripts\pico-debug.cmd open-sandbox
REM   .\scripts\pico-debug.cmd doctor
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

if /I "%ACTION%"=="status" (
    echo ============================================================
    echo   CyberMusicPlayer F 盘空间开发工具仓状态 [%DEVTOOLS%]
    echo ============================================================
    echo [OK] PICO_HOME    : %PICO_HOME%
    echo [OK] ANDROID_HOME : %ANDROID_HOME%
    echo [OK] AVD 存储实体 : %DEVTOOLS%\PicoAvd ^(Pico_Emulator_6_3^)
    call "%PICO_CLI%" --version
    call "%PICO_CLI%" emulator status
    echo --- ADB Reverse 端口映射 ---
    "%ADB_EXE%" reverse --list
    goto :eof
)

if /I "%ACTION%"=="doctor" (
    call "%PICO_CLI%" emulator doctor
    goto :eof
)

if /I "%ACTION%"=="emulator-start" (
    echo [PICO] 正在从 F 盘启动 PICO OS 6 空间模拟器 ^(Pico_Emulator_6_3^)...
    call "%PICO_CLI%" emulator start --avd Pico_Emulator_6_3
    goto :eof
)

if /I "%ACTION%"=="emulator-stop" (
    echo [PICO] 正在关闭运行中的 PICO 空间模拟器...
    call "%PICO_CLI%" emulator stop
    goto :eof
)

if /I "%ACTION%"=="connect" (
    echo [1/2] 正在通过 F 盘 ADB 建立安全上下文隧道 ^(tcp:5173 -^> tcp:5173^)...
    "%ADB_EXE%" reverse tcp:5173 tcp:5173
    echo [2/2] 正在唤醒 PICO OS 6 模拟器空间浏览器打开 http://localhost:5173/?pico_debug=1 ...
    call "%PICO_CLI%" url launch --url "http://localhost:5173/?pico_debug=1"
    echo [完成] 已在模拟器浏览器打开路线 A！在宿主机 Chrome 访问 chrome://inspect/#devices 可远程断点调试。
    goto :eof
)

if /I "%ACTION%"=="launch-webapp" (
    echo [1/2] 正在通过 F 盘 ADB 建立安全上下文隧道 ^(tcp:5173 -^> tcp:5173^)...
    "%ADB_EXE%" reverse tcp:5173 tcp:5173
    echo [2/2] 正在以 PICO OS 6 独立空间 WebSpatial 应用形态启动 manifest.webmanifest ...
    call "%PICO_CLI%" url launch --manifest-url "http://localhost:5173/manifest.webmanifest"
    echo [完成] 已以独立空间应用形态拉起 CyberMusicPlayer！
    goto :eof
)

if /I "%ACTION%"=="open-sandbox" (
    "%ADB_EXE%" reverse tcp:5173 tcp:5173
    call "%PICO_CLI%" url launch --url "http://localhost:5173/emulator-sandbox.html"
    goto :eof
)

if /I "%ACTION%"=="logcat" (
    echo [Logcat] 正在监听 PICO Emulator WebXR / Chromium 日志 ^(按 Ctrl+C 退出^)...
    "%ADB_EXE%" logcat -v time chromium:V WebSpatial:V PicoBrowser:V *:S
    goto :eof
)

echo 未知参数: %ACTION%
echo 可用参数: status ^| emulator-start ^| emulator-stop ^| connect ^| launch-webapp ^| open-sandbox ^| doctor ^| logcat
