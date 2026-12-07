# 05. 用户端分步测试与模拟器验收清单（手工联调指南）

由于 AI 助手运行在命令行与代码沙盒中，无法直接佩戴头显或操作你桌面上的 **PICO Emulator（PICO OS 6 空间模拟器）** 图形窗口及聆听空间声场变化，以下测试已拆解为**零歧义的分步操作清单**。你可以按阶段逐项勾选测试，并将任何异常现象按文末模板反馈给我定位修复。

---

## 阶段 0：零编译依赖快速硬件/模拟器探针测试（无需先装 Node 也可测！）

如果你刚装好 PICO Emulator（或想先在本地 Edge/Chrome 测试 3D WebGL 与 HRTF 空间音频），甚至不需要等 `npm install` 完成：
1. 用任意静态服务（如 VS Code `Live Server` 插件，或装完 Node 后 `npx serve apps/route-a-webspatial/public -l 5173`）托管 `apps/route-a-webspatial/public/emulator-sandbox.html`。
2. 在浏览器或 PICO Emulator 中打开 `/emulator-sandbox.html`。
3. **验收标准**：
   - [ ] 页面顶部探针卡片准确显示 `Secure Context: YES`、`WebXR API` 支持状态与 `WebSpatial Runtime` 标识；
   - [ ] 点击 **「▶ 启动内置赛博合成音轨 + HRTF 探针」**，能听到律动节拍，且拖动声源方位滑块（`-90° 左耳 <-> +90° 右耳`）时耳机左右声场定位明显移动。

---

## 阶段 1：PC 桌面浏览器 3D 视觉与音频基准测试（2 分钟快速验证）

在启动重度模拟器前，先在宿主机 Chrome / Edge 验证路线 A 完整工程逻辑：

1. 打开 PowerShell 启动路线 A：
   ```powershell
   cd f:\PicoSpacePro\CyberMusicPlayer\apps\route-a-webspatial
   npm install
   npm run dev
   ```
2. 在宿主机 Chrome / Edge 打开 `http://localhost:5173`。
3. **逐项验收步骤**：
   - [ ] **内置演示音轨与本地音乐导入**：
     * 点击底部近场播控台的 **「▶ 播放」**，无需外部文件即可听到内置实时合成的赛博电子演示曲并看到频谱跳动；
     * 点击 **「📂 导入本地音频」** 选择你电脑上的任意 `.mp3` / `.flac` / `.wav`（例如 `F:\CloudMusic` 下的歌曲），能正常切换播放并实时驱动 3D 粒子。
   - [ ] **Mineradio 风格 180° 弧形 3D 唱片架（防眩晕验证）**：
     * 点击弧形架左右两侧的专辑卡片；
     * **预期现象**：**唱片架整体平滑旋转将目标专辑转至正中，而你的视角（相机）绝对不发生强制晃动**；背景主题色与曲目同步切换。
   - [ ] **Folia 风格 3D 景深逐字歌词舞台**：
     * 观察正前方远场 3D 歌词墙；
     * **预期现象**：当前正在演唱的歌词行向前浮出（`Z` 轴推进）、高亮放大并随低频微幅呼吸，历史与未来歌词退后半透明排列。
   - [ ] **Mineradio 天气电台（空间粒子 + 环境音）**：
     * 在顶部或操控台切换天气电台模式：`🌌 赛博星夜` / `🌧️ 霓虹微雨` / `❄️ 极光落雪` / `☀️ 晴空流光`（或点击 `📍 同步实时天气` 拉取 Open-Meteo）；
     * **预期现象**：3D 空间粒子形态与运动轨迹立即改变（如雨滴垂直下落、雪花飘舞、星尘环绕），开启环境白噪音开关可听到对应空间雨声/风声。
   - [ ] **HRTF 真空间音频 vs 头锁立体声**：
     * 戴上耳机，将音频模式从 `🎧 头锁立体声` 切换为 `🌐 HRTF 空间舞台`；
     * 在 3D 视窗按住鼠标左键旋转观察角度（模拟转头），感受主声源是否固定在舞台正前方方位。

---

## 阶段 2：PICO Emulator — Shared Space（共享空间 WebSpatial 面板测试）

测试播放器在 PICO OS 6 多任务桌面下作为独立毛玻璃空间应用的表现：

1. 启动 PICO OS 6 空间模拟器（通过 `pico-cli emulator start` 或 Android Studio 右侧 PICO 面板）。
2. 保持终端 1 的 `npm run dev` 运行，在新 PowerShell 终端运行：
   ```powershell
   cd f:\PicoSpacePro\CyberMusicPlayer
   .\scripts\pico-emulator-debug.ps1 connect
   ```
3. **逐项验收步骤**：
   - [ ] **自动拉起验证**：模拟器内的 PICO 浏览器自动弹出并加载 `http://localhost:5173`。
   - [ ] **WebSpatial 独立空间化升级**：
     * 点击模拟器浏览器地址栏右侧的 **「作为独立应用运行 (Run as a standalone app)」** 按钮；
     * **预期现象**：浏览器外框消失，播放器主控面板与歌单面板呈现 PICO OS 6 原生毛玻璃材质背板与 Z 轴悬浮层次感。
   - [ ] **调试抽屉检查**：点击右上角 **「🛠️ PICO 联调面板」**，确认 `Secure Context` 为绿灯 `true`，且 `immersive-vr` / `immersive-ar` 检测结果正常显示。

---

## 阶段 3：PICO Emulator — Full Space（360° 全景 VR 剧场 & MR 透视房间测试）

测试“移植为全景 3D 版本”的核心沉浸效果与眼手（Gaze + Pinch）交互：

1. 在模拟器内的播放器界面点击 **「🌌 进入全景 VR 剧场」**（测试全虚拟 360° 银河歌词舞台）或 **「🪟 进入 MR 空间电台」**（测试真实/模拟房间背景叠加 3D 唱片架与天气粒子）。
2. **逐项验收步骤**：
   - [ ] **360° 环绕空间感**：在模拟器中转动头部视角，确认银河星尘/雨雪粒子是 **360° 全方位包裹**，而非一块扁平的 2D 屏幕。
   - [ ] **距离舒适度验证**：
     * 低头约 `15°` 能轻松看到近场悬浮操控台（`~0.8m`）；
     * 平视前方能清晰阅读远场 3D 逐字歌词（`~2.8m`），MSDF 文字边缘锐利无锯齿；
     * 左右转头 `±45°` 能浏览 180° 弧形 3D 歌单架（`~1.5m`）。
   - [ ] **眼动注视 + 捏合（Gaze + Pinch）选碟切歌**：
     * 用鼠标引导模拟器视线/射线指向弧形架上的另一张 3D 专辑卡片；
     * **预期现象**：被注视的专辑卡片自动向前微浮并发光提示（Hover 反馈）；单击左键（模拟双指捏合 Pinch）后成功切歌并旋转唱片架。
   - [ ] **退出与回切稳定性**：退出全景 WebXR 会话后，能平稳回到 Shared Space 空间面板且音乐播放不崩溃。

---

## 阶段 4：问题反馈模板（遇到异常时直接发给我）

如果上述任意一步出现报错、黑屏、无法进入 XR 或掉帧，只需在根目录执行 `.\scripts\pico-emulator-debug.ps1 status`（或打开 PC Chrome `chrome://inspect/#devices`），按下面三行发给我即可快速修复：

* **卡住的步骤编号**：（例如：阶段 3 - 点击进入全景 VR 剧场无反应）
* **内置「🛠️ PICO 联调面板」显示的指标**：（例如：`SecureContext: true, VR: false, FPS: 45`）
* **控制台或 `pico-emulator-debug.ps1 logcat` 报错信息**：（粘贴关键红色报错文本或截图）
