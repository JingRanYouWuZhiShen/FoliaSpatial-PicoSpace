# CyberMusicPlayer for PICO Space Pro (PICO OS 6)

对标 **Folia (`folia-major`)** 的沉浸式动态景深歌词/情绪流光，与 **Mineradio** 的 180° 弧形 3D 歌单架、银河频谱粒子及实时天气电台，专为 **PICO Space Pro (PICO OS 6)** 打造的双空间形态（Shared Space 空间面板 + Full Space 360° VR/MR 全景舞台）3D 音乐播放器。

---

## 🗺️ 研发路线与目录隔离架构

本项目严格遵循 **「先做路线 A（WebSpatial + WebXR）快速打磨全景 3D 体验，成熟后平滑演进至路线 B（PICO Spatial SDK Kotlin 原生）」** 的渐进式架构，并通过物理目录与 Git 快照实现多重版本隔离：

```text
CyberMusicPlayer/
├── docs/                              # 📚 完整开发资料库与模拟器联调手册
│   ├── 01-PLATFORM-AND-REFERENCES.md  # PICO Space Pro 硬件规范 + Folia/Mineradio 模块移植对照表
│   ├── 02-PICO-EMULATOR-TUTORIAL.md   # PICO Emulator (PICO OS 6) 安装、adb reverse 与远程调试教程
│   ├── 03-VERSION-ISOLATION-GUIDE.md  # Git 分支/里程碑 Tag 隔离与一键安全回溯指南
│   ├── 04-ROUTE-A-TO-B-MIGRATION.md   # 路线 A -> 路线 B (Kotlin WindowContainer/Stage) 演进蓝图
│   └── 05-USER-TEST-CHECKLIST.md      # 交由用户执行的模拟器/真机分步验收测试清单
├── scripts/                           # 🛠️ 一键调试入口与版本回溯脚本 (PowerShell)
│   ├── env-check.ps1                  # 开发环境与模拟器工具链自检
│   ├── pico-emulator-debug.ps1        # PICO Emulator 一键端口映射、拉起空间浏览器、抓取日志入口
│   └── snapshot.ps1                   # 免配 Git PATH 的一键版本快照与安全回滚工具
├── packages/
│   └── player-core/                   # 🧠 跨路线共享核心层 (歌词解析、Web Audio FFT + HRTF 空间声场、天气电台、路线B桥接契约)
└── apps/
    ├── route-a-webspatial/            # 🚀 【当前主攻：路线 A】Vite + React + Three.js/R3F + WebSpatial + WebXR
    └── route-b-pico-spatial/          # 📦 【后续预留：路线 B】PICO Spatial SDK (Android Studio / Kotlin ECS)
```

---

## ⚡ 快速开始（路线 A + PICO Emulator 联调）

### 1. 环境自检
```powershell
.\scripts\env-check.ps1
```
*(若尚未安装 Node.js 20+ 或 PICO Emulator，请按 [docs/02-PICO-EMULATOR-TUTORIAL.md](./docs/02-PICO-EMULATOR-TUTORIAL.md) 第一节指引完成首次安装)*

### 2. 启动路线 A 全景 3D 播放器
```powershell
cd apps\route-a-webspatial
npm install
npm run dev
```
* **PC 桌面浏览器先行预览**：直接访问 `http://localhost:5173`（支持内置赛博合成音轨即点即播、导入本地 MP3/FLAC、切换 HRTF 空间声场与天气电台）。

### 3. 一键连接 PICO OS 6 空间模拟器调试
启动 PICO Emulator 后，在项目根目录运行：
```powershell
.\scripts\pico-emulator-debug.ps1 connect
```
脚本会自动建立 `adb reverse tcp:5173 tcp:5173` 安全上下文隧道，并在模拟器 PICO 浏览器中唤醒 `http://localhost:5173`（从而完整解锁 `navigator.xr` 360° 全景 VR/MR 模式与 WebSpatial 独立空间窗口）。

---

## ⏪ 版本隔离与一键回溯

每次大改前或需要回退到干净里程碑时，直接使用内置快照脚本：
```powershell
.\scripts\snapshot.ps1 list                                          # 查看所有历史里程碑 Tag 与分支
.\scripts\snapshot.ps1 save -Tag "v0.2.x-note" -Message "保存快照"   # 保存当前进度快照
.\scripts\snapshot.ps1 rollback -Target "v0.1.0-docs-baseline"       # 一键无损回退到纯文档基线
.\scripts\snapshot.ps1 rollback -Target "v0.2.0-route-a-scaffold"    # 一键无损回退到路线 A 初始原型
```
