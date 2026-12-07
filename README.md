# Folia for PICO Space Pro (PICO OS 6 · Route A)

基于官方开源音乐播放器 **Folia (`chthollyphile/folia-major` v0.8.2)** 移植的 **PICO Space Pro (PICO OS 6)** 路线 A（**WebSpatial + WebXR**）版本。

保持原版 Folia 全部设置、操作、默认项与 18 套动态歌词渲染器不变，仅在原版体系内无缝接入 PICO 空间适配：

* **原生入口与设置**：
  * **设置页**：`设置 → 界面 → 空间`，按 Folia 原版套件风格提供全景模式开关、`VR / MR` 环境切换与 3D 镜台运镜（`跟随 / 固定`）。
  * **底部播控胶囊**：悬停/轻点底部胶囊浮岛中的 `全景模式` 图标（支持在 `设置 → 播放页 → 进度条按钮` 中拖入主/副槽位）或通过命令面板（`Ctrl+K` / `S`）一键进出全景。
* **全景 WebXR（VR / MR）舞台**：
  * 歌词样式为 `镜台 (Diorama)` 时，以水平锁平的防眩晕反向运镜直接运行原版 3D `DioramaScene`；其余 17 套歌词样式与着色器背景通过 WebXR 帧中继实时投射至空间微曲巨幕。
  * 全景底部播控条复刻 Folia 原版三段式结构（左侧 `NowPlayingToast` 胶囊、居中 `FloatingPlayerControls` 播控胶囊与进度条、右侧 `PanelHandle` 圆形面板开关及展开后的样式/背景/队列面板），支持眼动注视 + 双指捏合及 6DoF 射线操作。
* **本地曲库 OPFS 兼容**：在 PICO 浏览器缺少 `showDirectoryPicker` 时自动回退至 OPFS 持久化，直接沿用 Folia 原生本地音乐导入流程。

---

## 目录结构

```text
CyberMusicPlayer/
├── docs/                              # 平台规范、PICO 模拟器联调与验收手册
│   ├── 01-PLATFORM-AND-REFERENCES.md
│   ├── 02-PICO-EMULATOR-TUTORIAL.md
│   ├── 03-VERSION-ISOLATION-GUIDE.md
│   ├── 04-ROUTE-A-TO-B-MIGRATION.md
│   └── 05-USER-TEST-CHECKLIST.md
├── scripts/                           # F 盘工具链启动、联调与快照脚本
│   ├── start-route-a.cmd              # 启动路线 A 开发服务 (端口 5173)
│   ├── pico-debug.cmd                 # PICO 模拟器 adb reverse 隧道与打开页面
│   ├── env-check.ps1                  # 环境自检
│   └── snapshot.ps1                   # Git 快照与回滚
└── apps/
    ├── route-a-webspatial/            # 路线 A：Folia v0.8.2 + PICO WebXR 移植版
    │   └── src/spatial/               # PICO WebXR 舞台、Folia 3D 播控、帧中继与 OPFS 兼容层
    └── route-b-pico-spatial/          # 路线 B：PICO Spatial SDK (Kotlin) 预留目录
```

---

## 快速启动与联调

1. 启动开发服务器（端口 `5173`）：
   ```powershell
   .\scripts\start-route-a.cmd
   ```
2. 桌面浏览器访问 `http://localhost:5173`，或连接 PICO OS 6 模拟器：
   ```powershell
   .\scripts\pico-debug.cmd connect
   ```
3. 版本快照：
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\snapshot.ps1 list
   powershell -ExecutionPolicy Bypass -File .\scripts\snapshot.ps1 save -Tag "v0.3.x" -Message "保存进度"
   ```
