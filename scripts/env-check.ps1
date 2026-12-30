<#
.SYNOPSIS
    CyberMusicPlayer 开发环境与 PICO OS 6 模拟器工具链自检脚本 (默认优先绑定 F:\PicoSpacePro\DevTools)
#>
param()

$ErrorActionPreference = "Continue"
$DevToolsRoot = if ($env:DEVTOOLS) { $env:DEVTOOLS } elseif (Test-Path "F:\PicoSpacePro\DevTools") { "F:\PicoSpacePro\DevTools" } else { $null }

# 若本机存在隔离工具目录（默认 F:\PicoSpacePro\DevTools），优先绑定当前会话环境变量
if ($DevToolsRoot) {
    if (Test-Path "$DevToolsRoot\Android\Sdk") {
        $env:ANDROID_HOME      = "$DevToolsRoot\Android\Sdk"
        $env:ANDROID_SDK_ROOT  = "$DevToolsRoot\Android\Sdk"
        $env:ANDROID_USER_HOME = "$DevToolsRoot\Android"
        $env:ANDROID_AVD_HOME  = "$DevToolsRoot\Android\avd"
    }
    $env:npm_config_prefix = "$DevToolsRoot\npm-global"
    $env:npm_config_cache  = "$DevToolsRoot\npm-cache"
    $env:Path              = "$DevToolsRoot\npm-global;$DevToolsRoot\Android\Sdk\platform-tools;C:\Program Files\nodejs;" + $env:Path
} elseif (Test-Path "C:\Program Files\nodejs") {
    $env:Path              = "C:\Program Files\nodejs;" + $env:Path
}

function Find-Executable {
    param([string]$Name, [string[]]$FallbackPaths)
    foreach ($p in $FallbackPaths) {
        if ($p -and $p -notmatch '^\\' -and (Test-Path $p)) { return $p }
    }
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}

$displayRoot = if ($DevToolsRoot) { $DevToolsRoot } else { "系统默认环境变量 / PATH" }
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  CyberMusicPlayer 环境与模拟器工具链自检" -ForegroundColor Cyan
Write-Host "  工具根目录: $displayRoot" -ForegroundColor DarkCyan
Write-Host "============================================================" -ForegroundColor Cyan

# 1. Git 检测
$gitExe = Find-Executable "git" @(
    "F:\PicoSpacePro\DevTools\Git\cmd\git.exe",
    "E:\Microsoft Visual Studio\18\Community\Common7\IDE\CommonExtensions\Microsoft\TeamFoundation\Team Explorer\Git\cmd\git.exe",
    "C:\Program Files\Git\cmd\git.exe"
)
if ($gitExe) {
    $gitVer = & $gitExe --version
    Write-Host "[OK] Git          : $gitVer ($gitExe)" -ForegroundColor Green
} else {
    Write-Host "[!!] Git          : 未找到" -ForegroundColor Red
}

# 2. Node.js 检测
$nodeExe = Find-Executable "node" @(
    "F:\PicoSpacePro\DevTools\nodejs\node.exe",
    "C:\Program Files\nodejs\node.exe",
    "E:\nodejs\node.exe"
)
if ($nodeExe) {
    $nodeVer = & $nodeExe -v
    Write-Host "[OK] Node.js      : $nodeVer ($nodeExe)" -ForegroundColor Green
} else {
    Write-Host "[缺失] Node.js    : 未安装" -ForegroundColor Yellow
}

# 3. PICO CLI 检测 (F:\PicoSpacePro\DevTools\npm-global)
$picoCli = Find-Executable "pico-cli" @(
    "$DevToolsRoot\npm-global\pico-cli.cmd",
    "$env:APPDATA\npm\pico-cli.cmd"
)
if ($picoCli) {
    $picoVer = & $picoCli --version 2>$null
    Write-Host "[OK] PICO CLI     : $picoVer ($picoCli)" -ForegroundColor Green
} else {
    Write-Host "[待装] PICO CLI   : 未检测到 ($DevToolsRoot\npm-global)" -ForegroundColor Yellow
}

# 4. ADB 检测 (F:\PicoSpacePro\DevTools\Android\Sdk\platform-tools)
$adbExe = Find-Executable "adb" @(
    "$DevToolsRoot\Android\Sdk\platform-tools\adb.exe",
    "F:\Android\Sdk\platform-tools\adb.exe",
    "E:\Android\Sdk\platform-tools\adb.exe",
    "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe"
)
if ($adbExe) {
    $adbVer = (& $adbExe version | Select-Object -First 1)
    Write-Host "[OK] Android ADB  : $adbVer ($adbExe)" -ForegroundColor Green
    $devices = & $adbExe devices
    Write-Host "     当前 ADB 设备列表:" -ForegroundColor DarkCyan
    $devices | ForEach-Object { if ($_ -match "\S") { Write-Host "       $_" } }
} else {
    Write-Host "[待装] Android ADB: 未检测到" -ForegroundColor Yellow
}

# 5. 本地 5173 路线 A 开发服务端口检测
$portActive = Get-NetTCPConnection -LocalPort 5173 -State Listen -ErrorAction SilentlyContinue
if ($portActive) {
    Write-Host "[OK] 路线A开发服务: 端口 5173 正在监听 (http://localhost:5173)" -ForegroundColor Green
} else {
    Write-Host "[提示] 路线A服务  : 端口 5173 当前未启动 (可运行 scripts\start-route-a.cmd 启动)" -ForegroundColor DarkGray
}

Write-Host "============================================================" -ForegroundColor Cyan
