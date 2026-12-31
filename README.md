# Folia for PICO Space Pro (PICO OS 6 · WebXR & Standalone Port)

![License: GNU AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)
![Version](https://img.shields.io/badge/Version-v0.9.2-informational.svg)

> **非官方社区移植声明（Unofficial Port Notice）**：本项目是基于开源音乐播放器 **[Folia (`chthollyphile/folia-major`)](https://github.com/chthollyphile/folia-major)** 进行二次开发的 **非官方 PICO Space Pro (PICO OS 6) 空间移植版**，与原项目作者无官方隶属关系。遇到与 PICO 头显、WebXR 全景舞台或独立 APK 安装包相关的问题，**请在本仓库提交 Issue，切勿前往上游原仓库反馈以免打扰原作者**。

## 实机演示（PICO Space Pro · WebXR 全景舞台）

### 1. 原生 3D 空间歌词样式（寂静星空背景）

| 时计（`pendolo`） · 3D 天文机械表盘 | 织象（`tessera`） · 零重叠跳字 |
| :---: | :---: |
| ![3D 时计](./docs/assets/lyric-pendolo.gif) | ![3D 织象](./docs/assets/lyric-tessera.gif) |

| 心象（`cadenza`） · 空间词云脉冲 | 流光（`classic`） · 立体散落点亮 |
| :---: | :---: |
| ![3D 心象](./docs/assets/lyric-cadenza.gif) | ![3D 流光](./docs/assets/lyric-classic.gif) |

| 莫奈（`monet`） · 封面倒影与逐行扫光 | 群唱（`cappella`） · 气泡与新贴纸 |
| :---: | :---: |
| ![3D 莫奈](./docs/assets/lyric-monet.gif) | ![3D 群唱](./docs/assets/lyric-cappella.gif) |

| 回环（`claddagh`） · 斜环轨道旋转 | 倾诉（`tilt`） · 立体倾角压印 |
| :---: | :---: |
| ![3D 回环](./docs/assets/lyric-claddagh.gif) | ![3D 倾诉](./docs/assets/lyric-tilt.gif) |

| 静止（`still`） · 三行极简居中 | |
| :---: | :---: |
| ![3D 静止](./docs/assets/lyric-still.gif) | 以上 9 套演示均录制于 `寂静星空` 背景；工程内另外内置 `镜台 (diorama)`、`云阶 (partita)`、`绘光 (lumiere)` 3 套原生 3D 舞台（未在本次录屏中出镜）。 |

### 2. 3D 全景空间环境背景

| 深海迷航（`pulse-particles`） | 流光丝弦（`silk-strings`） |
| :---: | :---: |
| ![深海迷航](./docs/assets/bg-pulse-particles.gif) | ![流光丝弦](./docs/assets/bg-silk-strings.gif) |

| 极光星云（`aurora-nebula`） | 寂静星空（`starry`） |
| :---: | :---: |
| ![极光星云](./docs/assets/bg-aurora-nebula.gif) | 见上方 9 套歌词演示（默认背景） |

基于开源音乐播放器 **[Folia (`chthollyphile/folia-major`)](https://github.com/chthollyphile/folia-major)** 移植的 **PICO Space Pro (PICO OS 6)** 空间版本（**WebSpatial + WebXR + 本机内嵌 Node.js 独立服务**）。

保持原版 Folia 全部设置、操作、默认项与 18 套动态歌词渲染器不变，仅在原版体系内无缝接入 PICO 空间适配：

* **原生入口与设置**：
  * **设置页**：`设置 → 界面 → 空间`，按 Folia 原版套件风格提供全景模式开关、`VR / MR` 环境切换与 3D 镜台运镜（`跟随 / 固定`）。
  * **底部播控胶囊**：悬停/轻点底部胶囊浮岛中的 `全景模式` 图标（支持在 `设置 → 播放页 → 进度条按钮` 中拖入主/副槽位）或通过命令面板（`Ctrl+K` / `S`）一键进出全景。
* **全景 WebXR（VR / MR）舞台**：
  * 现共包含 **18 套内建动态歌词样式**（含新增的独立零重叠跳字样式 **「织象 (`tessera`)」** 与扩充后的 **「群唱 (`cappella`)」** 头像/表情包），其中 **12 套** 已完成原生纯 3D WebXR 空间舞台重构（`diorama`、`pendolo`、`tessera`、`still`、`tilt`、`classic`、`partita`、`claddagh`、`monet`、`lumiere`、`cappella`、`cadenza`），并支持 4 种 3D 全景空间环境与纯虚空模式；其余样式通过 WebXR 帧中继实时投射至空间微曲巨幕。
  * 全景底部播控条复刻 Folia 原版三段式结构（左侧 `NowPlayingToast` 胶囊、居中 `FloatingPlayerControls` 播控胶囊与进度条、右侧 `PanelHandle` 圆形面板开关及展开后的样式/背景/队列面板），支持眼动注视 + 双指捏合及 6DoF 射线操作。
* **本地曲库 OPFS 兼容**：在 PICO 浏览器缺少 `showDirectoryPicker` 时自动回退至 OPFS 持久化，直接沿用 Folia 原生本地音乐导入流程。

---

## 目录结构

```text
CyberMusicPlayer/
├── docs/                              # PICO 模拟器联调与开发排坑文档
│   ├── 02-PICO-EMULATOR-TUTORIAL.md               # F 盘工具链与 PICO OS 6 模拟器联调教程
│   ├── 09-VR-BUTTON-CLICK-INTERACTION-NOTES.md    # PICO OS 6 / WebXR 空间与 2D 按钮点击开发注意事项
│   └── 11-PICO-STANDALONE-NODEJS-WEBAPP-NOTES.md  # 本机内嵌 Node.js 独立网页应用打包与排坑注意事项
├── scripts/                           # F 盘工具链启动、联调与快照脚本
│   ├── start-route-a.cmd              # 启动路线 A 开发服务 (端口 5173)
│   ├── pico-debug.cmd                 # PICO 模拟器 adb reverse 隧道与打开页面
│   ├── env-check.ps1                  # 环境自检
│   └── snapshot.ps1                   # Git 快照与回滚
└── apps/
    ├── route-a-webspatial/            # 路线 A：Folia v0.8.2 + PICO WebXR 移植版前端源码
    │   └── src/spatial/               # PICO WebXR 舞台、Folia 3D 播控、帧中继、双模接力与 OPFS 兼容层
    └── route-b-pico-spatial/          # 路线 B：PICO Spatial SDK (v6.3.4) 独立运行双模空间 APK 工程
```

---

## 本机独立网页应用打包与安装（脱离电脑 · 内嵌真 Node.js 18 + PICO 浏览器 PWA）

无需电脑、云服务器或 NAS：安装包直接在 PICO Space 后台内嵌运行 **Node.js 18 LTS (`libnode.so`) + 原版完整 `@neteasecloudmusicapienhanced/api` 网易云后端** 与本地 `http://localhost:15173` 安全上下文服务，点击图标即在 **PICO 原生空间浏览器**中作为纯正 WebXR 网页应用打开（支持一键添加到主屏幕成为无地址栏独立 PWA 应用，并原地一步进入真 360° 全景舞台）：

1. 一键编译前端 PWA、封装 Node.js 运行时并生成已签名通用安装包（支持 PICO Space Pro 真机 `arm64-v8a` 与 PC 空间模拟器 `x86_64`）：
   ```powershell
   .\scripts\build-pico-apk.cmd
   ```
   生成产物位于：`release\FoliaSpatial-PicoSpace-v0.9.2-release.apk`。
2. 连接 PICO Space 头显或启动模拟器后，一键安装并在 PICO 空间浏览器拉起网页应用：
   ```powershell
   .\scripts\build-pico-apk.cmd install
   ```

> **维护与升级必读**：Android 内嵌 `nodejs-mobile` 的 `/tmp` 沙箱权限、无 ICU 版 `TextDecoder` / `\p{...}` 正则兼容、空间窗口遮挡半透明机制及模拟器发版前验证规范详见 [docs/11-PICO-STANDALONE-NODEJS-WEBAPP-NOTES.md](./docs/11-PICO-STANDALONE-NODEJS-WEBAPP-NOTES.md)。

---

## 开发服务器联调（路线 A 热更新）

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

---

## 上游致谢与二次开发修改说明（Upstream Credits & Modifications）

本项目谨向 **[Folia (`chthollyphile/folia-major`)](https://github.com/chthollyphile/folia-major)** 原作者及所有贡献者致以诚挚感谢。Folia 原有的播放器架构、UI 套件、动态歌词渲染器、音频管线及内置视觉资源的版权与设计均归属上游原作者及对应贡献者。

根据 **GNU AGPL-3.0 第 5 条** 关于传达修改后源码的声明要求，本衍生仓库相对于上游 Folia（自 v0.8.2 起并持续迭代至 **v0.9.2**）在 2026 年所做的主要修改包括：

1. **PICO OS 6 / WebXR 3D 全景舞台与 MR 空间适配**（`apps/route-a-webspatial/src/spatial/` 等）：新增 VR / MR 双环境全景舞台、**12 套**原生 3D 空间歌词舞台（镜台防晕动连续运镜、时计、织象、静止、倾诉、流光、云阶、回环、莫奈、绘光、群唱、心象）、4 套 3D 全景空间背景、底部三段式空间播控胶囊（支持眼动注视 + 双指捏合与 6DoF 射线）以及原生 `设置 → 界面 → 空间` 配置页。
2. **新增独立歌词样式与素材扩展**：新增 **「织象 (`tessera`)」** 零重叠无扫光跳字样式（2D & VR 3D，含 `微弧满版 / 纵横十字 / 自由星云` 3 模式轮换与 LRC 自动分词回退）；扩充 **「群唱 (`cappella`)」** 内置 AI 头像（`avatar18–29`）与表情包（11 张透明贴纸），原版「流光」「心象」「时计」保持完整独立。
3. **PICO 浏览器本地曲库兼容**：在缺少 `showDirectoryPicker` 的移动/XR 浏览器环境下新增 OPFS（Origin Private File System）本地无损音频与逐字歌词导入回退层。
4. **本机独立运行 Android / PICO 宿主引擎**（`apps/route-b-pico-spatial/` 与 `scripts/`）：新增基于 `nodejs-mobile`（Node.js 18 `libnode.so`）的本机后台驻留服务，内嵌 `@neteasecloudmusicapienhanced/api` 与无 ICU 环境兼容垫片（`scripts/folia-no-icu-shim.cjs`），在头显端本地提供 `http://localhost:15173` 安全上下文以解锁原生浏览器 WebXR PWA 运行。

完整第三方组件与资源归属清单详见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

---

## 开源许可证（License）

本仓库遵循上游项目的 **[GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE)** 开源协议发布，第三方组件与资源清单详见 **[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)**。

* 你可以自由使用、修改和分发本项目源码或编译产物，但任何衍生作品、网络服务部署或二进制（APK）分发**必须继续以 AGPL-3.0 协议完整公开对应修改后的源代码**（GitHub Release 附件与同 tag 源码保持一一对应），并保留原有的版权与修改声明。
* `cappella/avatar` 与 `cappella/emo` 目录下的 AI 生成图像资源遵循上游仓库自带的免版权限制声明（详见对应目录下的 `README.md`）；其余第三方字体或组件遵循各自目录内的附加许可证条款。
* 本项目仅供个人学习与 WebXR 空间交互技术研究，不提供任何商业音乐内容或内置曲库，请支持正版音乐服务。
