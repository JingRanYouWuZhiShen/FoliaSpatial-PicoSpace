@echo off
chcp 65001 >nul
echo [CyberMusicPlayer] 正在启动路线 A (WebSpatial + WebXR) 开发服务器...
cd /d "%~dp0..\apps\route-a-webspatial"
if not exist "node_modules" (
    echo [CyberMusicPlayer] 首次运行，正在调用 npm.cmd 安装依赖...
    call npm.cmd install
)
call npm.cmd run dev
