<#
.SYNOPSIS
    CyberMusicPlayer 版本隔离快照与一键安全回溯工具 (自动识别 Visual Studio 内置 Git)
.DESCRIPTION
    用法示例:
      .\scripts\snapshot.ps1 list
      .\scripts\snapshot.ps1 save -Tag "v0.2.1-custom-lyrics" -Message "完成歌词弹簧参数调优"
      .\scripts\snapshot.ps1 branch -Name "exp/shader-test"
      .\scripts\snapshot.ps1 rollback -Target "v0.1.0-docs-baseline"
#>
param(
    [ValidateSet("list", "save", "branch", "rollback")]
    [string]$Action = "list",
    [string]$Tag = "",
    [string]$Message = "Snapshot checkpoint",
    [string]$Name = "",
    [string]$Target = ""
)

$ErrorActionPreference = "Stop"

function Get-GitExe {
    $cmd = Get-Command "git" -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidates = @(
        "E:\Microsoft Visual Studio\18\Community\Common7\IDE\CommonExtensions\Microsoft\TeamFoundation\Team Explorer\Git\cmd\git.exe",
        "C:\Program Files\Git\cmd\git.exe",
        "D:\Program Files\Git\cmd\git.exe",
        "E:\Git\cmd\git.exe"
    )
    foreach ($c in $candidates) { if (Test-Path $c) { return $c } }
    throw "未找到 git.exe，请安装 Git 后重试。"
}

$git = Get-GitExe
$repoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $repoRoot

try {
    switch ($Action) {
        "list" {
            Write-Host "=== 当前所在分支与工作区状态 ===" -ForegroundColor Cyan
            & $git status -sb
            Write-Host "`n=== 本地隔离分支列表 ===" -ForegroundColor Cyan
            & $git branch -v
            Write-Host "`n=== 可一键回溯的里程碑 Tags ===" -ForegroundColor Cyan
            & $git tag -n1
        }

        "save" {
            if ([string]::IsNullOrWhiteSpace($Tag)) {
                $Tag = "snap-" + (Get-Date -Format "yyyyMMdd-HHmmss")
            }
            & $git add -A
            $status = & $git status --porcelain
            if ($status) {
                & $git commit -m "chore(snapshot): $Message [$Tag]"
            } else {
                Write-Host "[提示] 当前工作区无未提交修改，直接在当前 HEAD 打标签..." -ForegroundColor Yellow
            }
            & $git tag -a $Tag -m $Message
            Write-Host "[成功] 已创建安全快照标签: $Tag ($Message)" -ForegroundColor Green
        }

        "branch" {
            if ([string]::IsNullOrWhiteSpace($Name)) {
                throw "请通过 -Name 指定新隔离分支名称，例如: -Name 'exp/weather-shader'"
            }
            & $git checkout -b $Name
            Write-Host "[成功] 已切换到隔离实验分支: $Name" -ForegroundColor Green
        }

        "rollback" {
            if ([string]::IsNullOrWhiteSpace($Target)) {
                throw "请通过 -Target 指定要回溯的 Tag 或分支名，例如: -Target 'v0.1.0-docs-baseline'"
            }
            $dirty = & $git status --porcelain
            if ($dirty) {
                $stashName = "auto-backup-before-rollback-" + (Get-Date -Format "yyyyMMdd-HHmmss")
                Write-Host "[保护] 检测到未提交修改，正在自动备份至 git stash ($stashName)..." -ForegroundColor Yellow
                & $git stash push -u -m $stashName
            }
            $restoreBranch = "restore/$Target-" + (Get-Date -Format "HHmmss")
            & $git checkout -b $restoreBranch $Target
            Write-Host "[成功] 已安全回溯至 '$Target'，并创建独立恢复分支 '$restoreBranch'（原分支历史完整保留，零数据丢失）！" -ForegroundColor Green
        }
    }
} finally {
    Pop-Location
}
