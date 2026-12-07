<#
.SYNOPSIS
    PICO Emulator (PICO OS 6 空间模拟器) 一键调试入口脚本
.DESCRIPTION
    支持子命令:
      status         - 查看 ADB 设备、端口反向映射及本地 5173 服务状态
      start-emulator - 调用 pico-cli 启动 PICO OS 6 空间模拟器
      adb-reverse    - 建立 adb reverse tcp:5173 tcp:5173 (解锁模拟器内 localhost WebXR 安全上下文)
      connect        - 一键建立端口隧道并在模拟器 PICO 浏览器中打开路线 A 播放器 (http://localhost:5173)
      open-sandbox   - 在模拟器中打开零编译依赖的 WebXR 硬件与 HRTF 空间音频探针页
      logcat         - 实时过滤模拟器中 Chromium / WebSpatial / WebXR 的调试日志
      doctor         - 调用 pico-cli emulator doctor 诊断模拟器健康度
#>
param(
    [ValidateSet("status", "start-emulator", "adb-reverse", "connect", "open-sandbox", "logcat", "doctor")]
    [string]$Action = "status",
    [int]$Port = 5173,
    [string]$DeviceSerial = ""
)

$ErrorActionPreference = "Continue"

function Get-AdbPath {
    $cmd = Get-Command "adb" -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidates = @(
        "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe",
        "E:\Android\Sdk\platform-tools\adb.exe",
        "D:\Android\Sdk\platform-tools\adb.exe",
        "F:\Android\Sdk\platform-tools\adb.exe"
    )
    foreach ($c in $candidates) { if (Test-Path $c) { return $c } }
    return $null
}

function Get-PicoCliPath {
    $cmd = Get-Command "pico-cli" -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    if (Test-Path "$env:APPDATA\npm\pico-cli.cmd") { return "$env:APPDATA\npm\pico-cli.cmd" }
    return $null
}

function Invoke-Adb {
    param([string[]]$AdbArgs)
    $adb = Get-AdbPath
    if (-not $adb) {
        Write-Host "[错误] 未找到 adb.exe！请先参考 docs\02-PICO-EMULATOR-TUTORIAL.md 安装 PICO Emulator 或 Android Platform-Tools。" -ForegroundColor Red
        exit 1
    }
    if ($DeviceSerial -ne "") {
        & $adb -s $DeviceSerial @AdbArgs
    } else {
        & $adb @AdbArgs
    }
}

switch ($Action) {
    "status" {
        & "$PSScriptRoot\env-check.ps1"
        $adb = Get-AdbPath
        if ($adb) {
            Write-Host "`n--- 当前 ADB Reverse 端口隧道 ---" -ForegroundColor Cyan
            Invoke-Adb @("reverse", "--list")
        }
    }

    "start-emulator" {
        $picoCli = Get-PicoCliPath
        if (-not $picoCli) {
            Write-Host "[提示] 未检测到 pico-cli。请执行 'npm install -g @picoxr/pico-cli && pico-cli setup'，或从 Android Studio 右侧 PICO 面板点击 Start 启动模拟器。" -ForegroundColor Yellow
            exit 1
        }
        Write-Host "[PICO] 正在通过 pico-cli 启动 PICO OS 6 空间模拟器..." -ForegroundColor Cyan
        & $picoCli emulator start
    }

    "doctor" {
        $picoCli = Get-PicoCliPath
        if (-not $picoCli) {
            Write-Host "[提示] 未检测到 pico-cli，正在回退运行本地 env-check.ps1..." -ForegroundColor Yellow
            & "$PSScriptRoot\env-check.ps1"
            exit 0
        }
        & $picoCli emulator doctor
    }

    "adb-reverse" {
        Write-Host "[ADB] 正在建立模拟器安全上下文隧道 tcp:$Port -> tcp:$Port ..." -ForegroundColor Cyan
        Invoke-Adb @("reverse", "tcp:$Port", "tcp:$Port")
        Invoke-Adb @("reverse", "--list")
        Write-Host "[完成] 现在模拟器内访问 http://localhost:$Port 即可完整启用 WebSpatial 与 WebXR！" -ForegroundColor Green
    }

    "connect" {
        Write-Host "[1/3] 检查宿主机端口 $Port 服务状态..." -ForegroundColor Cyan
        $listening = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
        if (-not $listening) {
            Write-Host "[警告] 宿主机端口 $Port 尚未监听！请先在另一个终端进入 apps\route-a-webspatial 运行 'npm run dev'。" -ForegroundColor Yellow
        }

        Write-Host "[2/3] 建立 ADB Reverse 隧道 (tcp:$Port -> tcp:$Port)..." -ForegroundColor Cyan
        Invoke-Adb @("reverse", "tcp:$Port", "tcp:$Port")

        $targetUrl = "http://localhost:$Port/?pico_debug=1"
        Write-Host "[3/3] 正在唤醒 PICO OS 6 模拟器空间浏览器打开: $targetUrl" -ForegroundColor Cyan
        Invoke-Adb @("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", $targetUrl)

        Write-Host "`n[就绪] 已发送启动指令！" -ForegroundColor Green
        Write-Host "  -> 体验共享空间态: 点击模拟器浏览器地址栏右侧「作为独立应用运行」" -ForegroundColor Gray
        Write-Host "  -> 体验全景 3D 态: 点击播放器界面「进入全景 VR 剧场」或「进入 MR 空间电台」" -ForegroundColor Gray
        Write-Host "  -> 远程断点调试  : 在宿主机 Chrome 打开 chrome://inspect/#devices" -ForegroundColor Gray
    }

    "open-sandbox" {
        Invoke-Adb @("reverse", "tcp:$Port", "tcp:$Port")
        $sandboxUrl = "http://localhost:$Port/emulator-sandbox.html"
        Write-Host "[PICO] 正在模拟器中打开零编译 WebXR & HRTF 硬件探针页: $sandboxUrl" -ForegroundColor Cyan
        Invoke-Adb @("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", $sandboxUrl)
    }

    "logcat" {
        Write-Host "[Logcat] 正在监听 PICO Emulator 中的 Chromium / WebSpatial / WebXR 日志 (按 Ctrl+C 停止)..." -ForegroundColor Cyan
        Invoke-Adb @("logcat", "-v", "time", "chromium:V", "WebSpatial:V", "PicoBrowser:V", "*:S")
    }
}
