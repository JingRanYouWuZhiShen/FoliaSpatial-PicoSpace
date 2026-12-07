<#
.SYNOPSIS
    PICO Emulator (PICO OS 6 v6.3.0) 一键调试入口脚本 (100% 绑定 F:\PicoSpacePro\DevTools)
#>
param(
    [ValidateSet("status", "start-emulator", "stop-emulator", "adb-reverse", "connect", "launch-webapp", "open-sandbox", "logcat", "doctor")]
    [string]$Action = "status"
)

$cmdMap = @{
    "status"         = "status"
    "start-emulator" = "emulator-start"
    "stop-emulator"  = "emulator-stop"
    "adb-reverse"    = "connect"
    "connect"        = "connect"
    "launch-webapp"  = "launch-webapp"
    "open-sandbox"   = "open-sandbox"
    "logcat"         = "logcat"
    "doctor"         = "doctor"
}

& "$PSScriptRoot\pico-debug.cmd" $cmdMap[$Action]
