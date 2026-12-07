# Folia Spatial for PICO Space Pro (PICO OS 6 · Route A)

基于官方开源音乐播放器 **Folia (`chthollyphile/folia-major` v0.8.2)** 深度移植的 **PICO Space Pro (PICO OS 6)** 路线 A（**WebSpatial + WebXR**）全景 3D 空间动态歌词播放器。

完整保留原版 Folia 的 **18 套全屏动态歌词主题**（镜台 `Diorama`、浮名 `Fume`、绘光 `Lumiere`、雾笺 `Nebbia`、心象 `Cadenza`、云阶 `Partita`、倾诉 `Tilt`、时计 `Pendolo`、商籁 `Sonnet`、凝彩 `Tempera`、群唱 `Cappella`、莫奈 `Monet`、花火 `Hanabi`、町景 `Machi` 等）、**多格式逐字歌词引擎**（`.ttml` / `.yrc` / `.qrc` / `.krc` / `.lrc` / `.vtt`）、**OKLab 专辑封面动态情绪取色**以及 **Navidrome / 在线音源体系**，并针对 PICO Space Pro 头显完成双空间形态升级：

* **Shared Space（共享空间毛玻璃应用态）**：集成 PICO OS 6 WebSpatial 空间材质背板与顶部可折叠 **`Folia Spatial` 空间悬浮舱**。
* **Full Space（360° 全景 WebXR 剧场 & MR 透视房间）**：
  * **原版 3D 镜台 (`Diorama`) 防眩晕世界反向运镜**：绝不强行摇晃头显相机（水平锁平零横滚），由 3D 点云走廊、心象叠加辉光逐字栅格与灵魂出窍漂移副本平滑流淌至用户正前方 `3.2m` 黄金视距；支持 **「🌊 防眩晕反向流淌」** 与 **「⚓ 零位移定轴凝视」** 一键切换。
  * **5 大真 3D 空间歌词主题切换**：在全景 VR/MR 内直接通过眼动注视 + 双指捏合（Gaze + Pinch）切换 `镜台 Diorama`、`倾诉 Tilt`、`绘光 Lumiere`、`时计 Pendolo`、`心象 Cadenza`。
  * **跨端 OPFS 本地无损曲库桥接**：突破移动端/头显 Chromium 无 `showDirectoryPicker` 的限制，支持直接多选导入 `.flac` / `.wav` / `.mp3` / `.m4a` + `.ttml` / `.yrc` / `.qrc` / `.krc` / `.lrc` 并持久化至 OPFS，开箱自动提取封面 OKLab 动态色板。

---

## 🗺️ 目录结构

```text
CyberMusicPlayer/
├── docs/                              # 📚 平台规范、PICO 模拟器联调与验收手册
│   ├── 01-PLATFORM-AND-REFERENCES.md  # PICO Space Pro 硬件人机工学与模块对照表
│   ├── 02-PICO-EMULATOR-TUTORIAL.md   # PICO OS 6 模拟器 adb reverse 安全上下文联调教程
│   ├── 03-VERSION-ISOLATION-GUIDE.md  # Git 分支/里程碑 Tag 隔离与一键安全回溯指南
│   ├── 04-ROUTE-A-TO-B-MIGRATION.md   # 路线 A -> 路线 B (PICO Spatial SDK Kotlin) 演进蓝图
│   └── 05-USER-TEST-CHECKLIST.md      # Folia Spatial 桌面与 PICO 模拟器分步验收清单
├── scripts/                           # 🛠️ F 盘隔离工具链一键启动、联调与快照脚本
│   ├── start-route-a.cmd              # 一键启动路线 A Folia Spatial 开发服务 (端口 5173)
│   ├── pico-debug.cmd                 # PICO Emulator 启动、adb reverse 隧道与拉起浏览器
│   ├── env-check.ps1                  # 开发环境与模拟器工具链自检
│   └── snapshot.ps1                   # 免配 Git PATH 的一键版本快照与回滚脚本
└── apps/
    ├── route-a-webspatial/            # 🚀 【当前主线：路线 A】Folia v0.8.2 + WebSpatial + WebXR 全景空间版
    │   └── src/spatial/               # 🥽 PICO 空间核心层 (防眩晕 Diorama 世界运镜、多主题 3D 舞台、眼手交互、OPFS 无损桥接)
    └── route-b-pico-spatial/          # 📦 【后续预留：路线 B】PICO Spatial SDK (Kotlin 原生容器演进区)
```

---

## ⚡ 快速启动与 PICO OS 6 模拟器联调

### 1. 启动 Folia Spatial 开发服务器（端口 `5173`）
在项目根目录直接运行：
```powershell
.\scripts\start-route-a.cmd
```
* **PC 桌面浏览器先行体验**：打开 `http://localhost:5173`，点击顶部空间胶囊的 **「🎵 空间逐字演示曲」** 即可一键体验无损 WAV + 动态封面 OKLab 取色 + Apple Music 级逐字双语 `.ttml` 辉光/灵魂出窍跟唱，或点击 **「🪐 3D 舞台预览」** 拖拽鼠标 360° 环视空间剧场。

### 2. 一键连接 PICO OS 6 空间模拟器 (`emulator-5554`)
保持 `start-route-a.cmd` 运行，在另一终端执行：
```powershell
.\scripts\pico-debug.cmd connect
```
脚本会自动建立 `adb reverse tcp:5173 tcp:5173` 安全隧道并在 PICO 空间浏览器打开 `http://localhost:5173/?pico_debug=1`（完整解锁 `navigator.xr` 全景 VR/MR 与 OPFS 无损持久化曲库）。

---

## ⏪ 版本快照与安全回溯

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\snapshot.ps1 list
powershell -ExecutionPolicy Bypass -File .\scripts\snapshot.ps1 save -Tag "v0.3.x-note" -Message "保存进度快照"
```
