# 03. 版本隔离与一键回溯规范手册

为确保从“资料基线 -> 路线 A 原型 -> 视觉/音源迭代 -> 路线 B 原生演进”的每一步都**完全隔离、随时可无损回退**，本仓库采用 **目录物理隔离 + Git 分支隔离 + 里程碑 Tag 快照** 三重保护机制。

---

## 一、 目录级物理隔离（路线 A 与路线 B 互不污染）

```text
CyberMusicPlayer/
├── docs/                       # 跨路线共享文档、模拟器教程与测试清单
├── scripts/                    # 跨路线环境检测、模拟器联调与 Git 快照回溯脚本
├── packages/
│   └── player-core/            # 纯 TypeScript 领域核心（歌词解析、FFT/HRTF 音频状态、天气映射、路线 B 桥接协议）
└── apps/
    ├── route-a-webspatial/     # 【当前路线 A】WebSpatial + WebXR (Vite + React + Three.js/R3F) 独立工程
    └── route-b-pico-spatial/   # 【后续路线 B】PICO Spatial SDK (Android Studio + Kotlin) 独立预留区
```

* 修改或重装 `apps/route-a-webspatial` 的任何依赖，绝对不会影响 `packages/player-core` 与未来的 `apps/route-b-pico-spatial`。
* 未来开启路线 B 时，只需在 `apps/route-b-pico-spatial` 内初始化 Gradle / Kotlin 工程，路线 A 依然可独立编译运行作为视觉基准对照（Golden Reference）。

---

## 二、 Git 分支与里程碑 Tag 隔离体系

### 1. 分支规划
* **`main`**：稳定主干分支，仅合入通过编译校验或你验收确认的里程碑版本。
* **`route-a/dev`**：路线 A（WebSpatial + WebXR）日常开发与功能迭代分支。
* **`route-b/dev`** *(预留)*：待路线 A 成熟后，从此分支启动 PICO Spatial SDK Kotlin 原生开发。
* **`exp/<feature>`** *(按需创建)*：高风险视觉实验分支（例如测试重度 Shader、新音源插件），效果不满意可一行命令直接丢弃。

### 2. 预置基线里程碑 Tags
| Tag 名称 | 包含内容 | 回溯用途 |
| :--- | :--- | :--- |
| **`v0.1.0-docs-baseline`** | 仅含 `README.md`、`docs/`、`scripts/`、`.gitignore`（零应用代码） | 当你想推翻所有前端工程选型、回到纯文档+联调脚本的干净起点时使用 |
| **`v0.2.0-route-a-scaffold`** | 完整的路线 A 全景 3D 播放器初始工程 + `player-core` + 模拟器内置调试 HUD + 零构建探针页 | 当后续改坏了 3D 场景、Shader 或依赖版本，想瞬间恢复到可运行的路线 A 初始原型时使用 |

---

## 三、 一键快照与回溯脚本使用方法（免配 Git 环境变量）

考虑到你机器上的 `git.exe` 位于 Visual Studio 内部目录、未加入全局 `PATH`，我们编写了 **`scripts/snapshot.ps1`** 自动定位 Git 并封装全部安全回溯操作：

### 1. 查看当前所有分支与可回溯的里程碑快照
```powershell
.\scripts\snapshot.ps1 list
```

### 2. 在动手改大功能前，一键保存当前安全快照
```powershell
# 自动提交当前改动并打上带描述的里程碑 Tag（例如 v0.2.1-custom-shader）
.\scripts\snapshot.ps1 save -Tag "v0.2.1-before-shader-tuning" -Message "备份修改粒子着色器前的稳定状态"
```

### 3. 开启隔离实验分支（失败不伤主分支）
```powershell
.\scripts\snapshot.ps1 branch -Name "exp/netease-api"
```

### 4. 安全回溯到任意历史里程碑（自动备份未提交改动）
```powershell
# 脚本会先自动将未提交修改存入 git stash 防止误丢代码，再切换到指定 Tag 创建恢复分支（或切回检视）
.\scripts\snapshot.ps1 rollback -Target "v0.1.0-docs-baseline"
# 或回退到路线 A 初始原型：
.\scripts\snapshot.ps1 rollback -Target "v0.2.0-route-a-scaffold"
```
