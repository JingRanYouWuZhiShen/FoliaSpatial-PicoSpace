<#
.SYNOPSIS
    CyberMusicPlayer 开发环境与 PICO OS 6 模拟器工具链自检脚本
#>
param()

$ErrorActionPreference = "Continue"

function Find-Executable {
    param([string]$Name, [string[]]$FallbackPaths)
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    foreach ($p in $FallbackPaths) {
        if (Test-Path $p) { return $p }
    }
    return $null
}

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  CyberMusicPlayer (PICO Space Pro) 环境与模拟器工具链自检" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan

# 1. Git 检测 (兼容 Visual Studio 内置 Git)
$gitExe = Find-Executable "git" @(
    "E:\Microsoft Visual Studio\18\Community\Common7\IDE\CommonExtensions\Microsoft\TeamFoundation\Team Explorer\Git\cmd\git.exe",
    "C:\Program Files\Git\cmd\git.exe",
    "D:\Program Files\Git\cmd\git.exe",
    "E:\Git\cmd\git.exe"
)
if ($gitExe) {
    $gitVer = & $gitExe --version
    Write-Host "[OK] Git          : $gitVer ($gitExe)" -ForegroundColor Green
} else {
    Write-Host "[!!] Git          : 未找到。建议执行: winget install Git.Git" -ForegroundColor Red
}

# 2. Node.js 检测 (路线 A 与 @picoxr/pico-cli 必需 >= v20)
$nodeExe = Find-Executable "node" @(
    "C:\Program Files\nodejs\node.exe",
    "D:\Program Files\nodejs\node.exe",
    "E:\nodejs\node.exe",
    "F:\nodejs\node.exe"
)
if ($nodeExe) {
    $nodeVer = & $nodeExe -v
    Write-Host "[OK] Node.js      : $nodeVer ($nodeExe)" -ForegroundColor Green
} else {
    Write-Host "[缺失] Node.js    : 未安装 (路线 A Vite 工程与 pico-cli 需要 Node.js 20+)" -ForegroundColor Yellow
    Write-Host "       -> 安装命令: winget install OpenJS.NodeJS.LTS --source winget" -ForegroundColor Gray
}

# 3. PICO CLI 检测
$picoCli = Find-Executable "pico-cli" @(
    "$env:APPDATA\npm\pico-cli.cmd"
)
if ($picoCli) {
    Write-Host "[OK] PICO CLI     : 已安装 ($picoCli)" -ForegroundColor Green
} else {
    Write-Host "[可选] PICO CLI   : 未安装 (可用于命令行一键安装/启动 PICO OS 6 模拟器)" -ForegroundColor Yellow
    Write-Host "       -> 安装命令: npm install -g @picoxr/pico-cli && pico-cli setup" -ForegroundColor Gray
}

# 4. ADB 检测 (连接 PICO Emulator / 真机端口转发必需)
$adbExe = Find-Executable "adb" @(
    "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe",
    "E:\Android\Sdk\platform-tools\adb.exe",
    "D:\Android\Sdk\platform-tools\adb.exe",
    "F:\Android\Sdk\platform-tools\adb.exe"
)
if ($adbExe) {
    Write-Host "[OK] Android ADB  : 已就绪 ($adbExe)" -ForegroundColor Green
    $devices = & $adbExe devices
    Write-Host "     当前 ADB 设备列表:" -ForegroundColor DarkCyan
    $devices | ForEach-Object { if ($_ -match "\S") { Write-Host "       $_" } }
} else {
    Write-Host "[待装] Android ADB: 未检测到 (安装 PICO Emulator 或 Android SDK Platform-Tools 后自动就绪)" -ForegroundColor Yellow
    Write-Host "       -> 详见教程: docs\02-PICO-EMULATOR-TUTORIAL.md" -ForegroundColor Gray
}

# 5. 本地 5173 路线 A 开发服务端口检测
$portActive = Get-NetTCPConnection -LocalPort 5173 -State Listen -ErrorAction SilentlyContinue
if ($portActive) {
    Write-Host "[OK] 路线A开发服务: 端口 5173 正在监听 (http://localhost:5173)" -ForegroundColor Green
} else {
    Write-Host "[提示] 路线A服务  : 端口 5173 当前未启动 (进入 apps\route-a-webspatial 执行 npm run dev 启动)" -ForegroundColor DarkGray
}

Write-Host "============================================================" -ForegroundColor Cyan
