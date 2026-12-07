# 01. PICO Space Pro 平台规范与 Folia / Mineradio 深度拆解参考手册

本文档汇总在 **PICO Space Pro (PICO OS 6)** 上构建全景 3D 音乐播放器的全部核心硬件参数、系统空间容器机制、对标开源项目源码级模块映射，以及官方文档与开源生态书签。

---

## 一、 PICO Space Pro 硬件特性与空间人机工学约束

### 1. 核心硬件基准
* **显示光学**：双 1.35 寸 Micro-OLED + 曲面 Pancake 光学模组
  * 单眼物理分辨率：`3840 × 3552`（双眼总计超 2720 万像素，中心角分辨率 **40–45+ PPD**）
  * 刷新率：**90 Hz**（帧预算 `11.1 ms`，低于 90 FPS 转动头部会产生明显重影与眩晕）
  * 视场角（FOV）：水平 `105°` × 垂直 `85°`
* **计算架构**：分体式外置计算盒（高通 3nm 空间计算旗舰芯片 + `16 GB LPDDR5X`）+ 头显内置自研 **PICO Luna** 空间感知协处理器
* **混合现实感知**：12 颗追踪/透视摄像头 + LiDAR 激光雷达，端到端彩色透视（Passthrough）延迟 `< 10 ms`，支持眼动联动自动对焦
* **一等公民输入模态**：**眼动注视（Eye Gaze）+ 自然手势双指捏合（Hand Pinch）**，同时兼容 6DoF 空间手柄与近场手指直触（Direct Poke）

### 2. 全景 3D 音乐播放器的四层空间深度分区（黄金人机工学）

在空间计算中，所有 UI 与 3D 物体必须按距离分层排布，避免辐辏调节冲突（VAC）引起眼疲劳：

| 空间层 | 距用户距离 | 俯仰角建议 | 承载的播放器模块 | 交互方式 |
| :--- | :--- | :--- | :--- | :--- |
| **近场操控层 (Near)** | `0.65m – 0.90m` | `-12° ~ -18°` | 主播控台（播放/暂停、进度条、HRTF 空间声场开关、模式切换、模拟器调试面板） | 近场手部直触 或 眼动注视 + 捏合 |
| **中场陈列层 (Mid)** | `1.30m – 1.85m` | `-5° ~ +10°`（水平环绕 `±65°`） | **Mineradio 风格 180° 弧形 3D 歌单/黑胶唱片架** + 中央悬浮唱机 | 眼动注视高亮专辑 -> 捏合切歌 / 左右拨动旋转唱片架 |
| **远场舞台层 (Far)** | `2.40m – 3.50m` | `0° ~ +8°` | **Folia 风格 3D 景深逐字动态歌词墙**（MSDF 矢量文字 + 弹簧位移 + 辉光染色） | 纯视觉欣赏区（放松睫状肌） |
| **天球环境层 (Sky)** | `10.0m – 80.0m` | `360° 全包围` | **Mineradio 银河频谱粒子海洋** + **天气电台空间粒子**（飘雨/落雪/星尘）+ **Folia 封面提取色流光天球** | 环境氛围随音频 FFT 与实时天气自动演化 |

---

## 二、 对标开源项目源码级模块拆解与移植映射

### 1. Folia (`chthollyphile/folia-major`)
* **仓库**：https://github.com/chthollyphile/folia-major （协议：`AGPL-3.0`）
* **原始架构**：`Electron` + `Vite` + `React` + `TypeScript` + `Three.js` / `R3F` + `Pixi.js` + `Web Audio API`

| Folia 核心特性 | 桌面版原始实现 | 路线 A（WebSpatial + WebXR）全景 3D 升级方案 |
| :--- | :--- | :--- |
| **多主题沉浸歌词**<br>*(Diorama / Tilt / Luminous / Fume)* | 2D DOM / CSS3 Transform / Pixi 2D 滤镜模糊 | 升维为 **Three.js 3D 空间弧面排布 + `troika-three-text` (MSDF 字体)**：当前行推进至 `Z = -2.5m` 高亮放大，未唱/已唱行退至 `Z = -3.1m` 降低不透明度并附带弹簧阻尼过渡。 |
| **封面动态色彩情绪** | Canvas 提取封面主色/次色 -> 驱动 2D WebGL 背景 Shader | 提取曲目主色板（Primary / Accent / Glow）-> 同时注入 **WebSpatial 面板毛玻璃光晕** 与 **WebXR 360° 球面渐变流体 Skybox Shader**。 |
| **Web Audio 音效与频谱** | `AudioContext` -> `AnalyserNode` (FFT) + EQ / 磁带混响链 | **完全复用** `AnalyserNode` 提取 Bass (`20–140Hz`)、Mid (`140–2000Hz`)、Treble (`2k–16kHz`) 归一化能量，额外串联 **`PannerNode (HRTF)`** 实现真 3D 空间声源定位。 |
| **多音源接入** | 本地文件、Navidrome (Subsonic)、网易云/QQ 音乐 (Electron Node 代理) | 首推 **本地文件导入 (`File` / `ObjectURL`)** + **Navidrome Subsonic 纯前端直连** + **可配置在线 API 网关地址**（彻底解耦 Electron 主进程）。 |

### 2. Mineradio (`XxHuberrr/Mineradio` 及社区分支)
* **仓库**：
  * 原仓：https://github.com/XxHuberrr/Mineradio （协议：`GPL-3.0`）
  * 活跃增强分支：https://github.com/liulasty/Mineradio 、 https://github.com/oirge/Mineradio
* **原始架构**：`Electron` (`desktop/main.js`) + `server.js` (`NeteaseCloudMusicApi`) + `public/` (`Three.js` + `GSAP` + `mpg123-decoder`)

| Mineradio 核心特性 | 桌面版原始实现 | 路线 A（WebSpatial + WebXR）全景 3D 升级方案 |
| :--- | :--- | :--- |
| **3D 歌单架** | Three.js 平面或微弧排列专辑Mesh，鼠标滚轮平移相机浏览 | 改为**以用户原点 `(0, 1.5, 0)` 为圆心的半圆弧形空间唱片架**；切换专辑时**平滑旋转唱片架 `Group.rotation.y`**，严禁旋转用户相机。 |
| **电影镜头运镜 (GSAP)** | 随节拍用 GSAP 推拉摇移 `PerspectiveCamera` | **⚠️ 严禁移植相机位移！** 在头显中改为驱动**舞台聚光灯环、黑胶转盘浮动高度与外围星环旋转角速度**，实现零眩晕的律动感。 |
| **粒子海洋与银河背景** | Three.js `Points` + 粒子顶点动画 | 扩展为 `360°` 球壳/漩涡分布粒子场，由 Bass 低频能量驱动径向呼吸脉冲，避免全屏高开销 Bloom 后处理，改用 Additive Blending 软光点贴图确保双目 8K 90FPS。 |
| **天气电台 (Weather Radio)** | 请求 `Open-Meteo` API 获取实时气象 -> 切换主题与推荐歌单 | 接入 `Open-Meteo`（带离线预设切换：赛博星夜 / 微雨霓虹 / 极光飘雪 / 晴空暖阳），实时切换 **3D 空间天气粒子物理下落轨迹** 与 **空间环境白噪音**（雨声/风声围绕四周）。 |

---

## 三、 PICO OS 6 双模空间架构（路线 A vs 路线 B 对照）

1. **路线 A（当前实施）：WebSpatial SDK + WebXR**
   * **共享空间态（Shared Space）**：通过 `manifest.webmanifest` (`display: standalone`) + `@webspatial/react-sdk` 的 `enable-xr` 属性与 `--xr-background-material` CSS 变量，在 PICO OS 6 的 Web App Runtime 中呈现原生质感的**空间毛玻璃多面板应用**，同时内嵌交互式 3D 预览舞台。
   * **全景沉浸态（Full Space）**：点击“进入全景 VR 剧场”或“进入全景 MR 房间”，直接调用标准 `navigator.xr.requestSession('immersive-vr' | 'immersive-ar')`（由 `@react-three/xr` 托管），接管双目 8K 渲染与眼手追踪（Gaze + Hand Pinch）。
2. **路线 B（成熟后演进）：PICO Spatial SDK (Kotlin)**
   * 使用 Android Studio + Kotlin `SpatialActivity` 声明 `DefaultWindowContainer`（2D 歌单）、`WindowContainer(form = Form.Volumetric)`（桌面 3D 唱片机摆件）与 `Stage`（全屋沉浸舞台），底层由 Android `Media3 ExoPlayer` 提供系统锁屏/后台多任务常驻播放。详见 [04-ROUTE-A-TO-B-MIGRATION.md](./04-ROUTE-A-TO-B-MIGRATION.md)。

---

## 四、 一站式官方文档、工具链与开源库导航

### 1. PICO 官方开发生态
* **PICO 开发者中心主页**：https://developer.picoxr.com/
* **PICO 官方 GitHub 组织**：https://github.com/Pico-Developer
* **PICO Spatial SDK 官方示例合集**（含 Spatial Audio、Spatial UI、ECS、物理交互）：https://github.com/Pico-Developer/PICO-Spatial-SDK-Samples
* **WelcomeSpace 官方空间示范应用**（`WindowContainer` + `Stage` 标准范式）：https://github.com/Pico-Developer/PICO-Spatial-SDK-Sample-WelcomeSpace
* **PICO CLI (`@picoxr/pico-cli`)**：`npm install -g @picoxr/pico-cli`

### 2. WebSpatial 与 WebXR 核心技术栈（MIT 协议生态，可闭源商用）
* **WebSpatial 官方文档门户**：https://webspatial.dev/
* **WebSpatial SDK 源码仓库**：https://github.com/webspatial/webspatial-sdk
* **React Three Fiber WebXR (`@react-three/xr`)**：https://github.com/pmndrs/xr
* **React Three 3D Flexbox UI (`@react-three/uikit`)**：https://github.com/pmndrs/uikit
* **Troika 高清 MSDF 3D 文本引擎 (`troika-three-text`)**：https://github.com/protectwise/troika/tree/main/packages/troika-three-text
* **Apple Music 风格逐字歌词核心库 (`AMLL`)**：https://amll.dev/ | https://github.com/amll-dev/applemusic-like-lyrics
* **Open-Meteo 免密钥实时气象接口**：https://open-meteo.com/
* **Navidrome 自建私有云无损音乐服务器（Subsonic API）**：https://www.navidrome.org/
