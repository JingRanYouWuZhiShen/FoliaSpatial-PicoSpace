# 02. PICO Emulator（PICO OS 6 空间模拟器）零基础安装与联调教程

本手册专为当前 Windows 工作站定制（注意到你的开发工具习惯安装在 `E:\` / `F:\` 以节省 `C:\` 空间，下文所有大体积 SDK 与模拟器镜像均提供了自定义路径指引）。

---

## 一、 F 盘隔离工具仓（已为你全部自动部署就绪！）

按你的要求，所有重型 SDK、PICO CLI、Android 35 编译套件与 **PICO OS 6 空间模拟器（v6.3.0）** 已全部安装在 **`F:\PicoSpacePro\DevTools\`** 目录下，不占用 C 盘容量：

| 组件名称 | F 盘实际安装路径 | 当前状态 |
| :--- | :--- | :--- |
| **PICO CLI (`v1.0.0`)** | `F:\PicoSpacePro\DevTools\npm-global\pico-cli.cmd` | ✅ 已就绪 |
| **PICO Emulator (`v6.3.0`)** | `F:\PicoSpacePro\DevTools\PicoHome\6.3\emulator\emulator.exe` | ✅ 已就绪 (`PICO_HOME`) |
| **PICO WebSpatial 运行时** | `F:\PicoSpacePro\DevTools\PicoHome\6.0\webspatial\PicoBrowser.apk` | ✅ 已就绪 |
| **空间模拟器 AVD 镜像实例** | `F:\PicoSpacePro\DevTools\PicoAvd\Pico_Emulator_6_3.avd` *(通过目录联接挂载)* | ✅ 已创建 (`Pico_Emulator_6_3`) |
| **Android 35 SDK & `adb.exe`** | `F:\PicoSpacePro\DevTools\Android\Sdk` (`ANDROID_HOME`) | ✅ 已就绪 (路线 A 联调与未来路线 B 编译通用) |

> [!TIP]
> 为免去修改 Windows PowerShell 脚本执行策略的麻烦，我们提供了纯 `.cmd` 批处理入口 **`scripts\start-route-a.cmd`** 与 **`scripts\pico-debug.cmd`**，你在任何 PowerShell 或 CMD 窗口都可直接运行，零权限报错！

### 随时自检 F 盘模拟器环境健康度
在项目根目录 `f:\PicoSpacePro\CyberMusicPlayer` 执行：
```powershell
.\scripts\pico-debug.cmd doctor
.\scripts\pico-debug.cmd status
```

---

## 二、 核心避坑：为什么模拟器里必须用 `adb reverse` 才能进全景 WebXR？

在 PICO OS 6 模拟器中访问宿主机 Vite 开发服务器（端口 `5173`）有两条网络路径，**权限级别截然不同**：

| 访问地址 | 连通原理 | Shared Space (WebSpatial 面板) | Full Space (`navigator.xr` 全景 3D WebXR) |
| :--- | :--- | :--- | :--- |
| `http://10.0.2.2:5173` | 模拟器虚拟网关直通宿主机 | ✅ 可正常打开并点击地址栏“作为独立应用运行” | ❌ **会被浏览器拦截！** Chromium 规定非 `localhost` 的明文 `http://` 不属于安全上下文（Secure Context），`navigator.xr` 为 `undefined` |
| **`http://localhost:5173`**<br>*(配合 `adb reverse`)* | **ADB 端口反向隧道映射** | ✅ 完美支持 WebSpatial 空间面板 | ✅ **完美解锁 WebXR (`immersive-vr` / `immersive-ar`) + Web Audio**，且无需折腾自签名 HTTPS 证书报错！ |
| `https://10.0.2.2:5173`<br>*(配合 `npm run dev:https`)* | Vite 自签名 SSL | ✅ 支持（首次需在浏览器点“高级 -> 继续前往”） | ✅ 支持（同样适合局域网 Wi-Fi 连接真机 PICO Space Pro 调试） |

因此，**本项目默认推荐并内置了 `adb reverse tcp:5173 tcp:5173` + `http://localhost:5173` 标准联调流水线**！

---

## 三、 一键启动路线 A 与连接 F 盘 PICO Emulator 标准流程

我们已在 `scripts\start-route-a.cmd` 与 `scripts\pico-debug.cmd` 中封装好全部零权限阻碍入口：

### 步骤 1：启动路线 A 开发服务器（终端 1）
```powershell
cd f:\PicoSpacePro\CyberMusicPlayer
.\scripts\start-route-a.cmd
```

### 步骤 2：一键启动 F 盘 PICO OS 6 空间模拟器（终端 2）
```powershell
cd f:\PicoSpacePro\CyberMusicPlayer
.\scripts\pico-debug.cmd emulator-start
```

### 步骤 3：一键打通模拟器隧道并唤醒空间浏览器 / 独立空间应用（终端 2 或 3）
等模拟器画面进入 PICO OS 6 空间桌面后，执行以下任一命令：
```powershell
# 模式 A：在模拟器 PICO 浏览器中打开 http://localhost:5173/?pico_debug=1 (支持 WebXR 360° 全景 VR/MR)
.\scripts\pico-debug.cmd connect

# 模式 B：直接以 PICO OS 6 原生独立空间应用 (WebSpatial Standalone App) 形态拉起 manifest.webmanifest！
.\scripts\pico-debug.cmd launch-webapp
```

其他常用联调命令：
```powershell
.\scripts\pico-debug.cmd status         # 查看模拟器运行状态与 ADB 端口映射
.\scripts\pico-debug.cmd doctor         # 检查 F 盘 PICO_HOME / Android 35 SDK / 虚拟化 5 项指标
.\scripts\pico-debug.cmd open-sandbox   # 打开零编译 WebXR & HRTF 空间音频硬件探针页
.\scripts\pico-debug.cmd logcat         # 实时监听模拟器 Chromium / WebSpatial / WebXR 日志
.\scripts\pico-debug.cmd emulator-stop  # 关闭运行中的 PICO 模拟器
```

### 步骤 3：在模拟器中体验两种空间模式
1. **升级为 Shared Space 独立空间应用（WebSpatial 模式）**：
   * 在模拟器 PICO 浏览器打开 `http://localhost:5173` 后，点击浏览器地址栏右侧的 **「作为独立应用运行 / Run as a standalone app」** 图标。
   * 页面会脱离传统浏览器标签页，变为具有原生毛玻璃背板（`--xr-background-material`）和 Z 轴立体分层的空间应用窗口。
2. **进入 Full Space 360° 全景 3D 舞台（WebXR 模式）**：
   * 点击播放器操控台上的 **「🌌 进入全景 VR 剧场」** 或 **「🪟 进入 MR 空间电台」** 按钮。
   * 系统进入独占全景空间，180° 弧形 3D 歌单架、2.8m 远场 3D 悬浮逐字歌词舞台与 360° 音频响应银河/天气粒子将环绕四周。

---

## 四、 PICO Emulator 键鼠模拟眼手交互（Gaze & Pinch）快捷键速查

没有戴真机时，在 PC 上通过键盘和鼠标操控 PICO OS 6 空间模拟器：

| 目标操作 | PICO Emulator 操作方式 |
| :--- | :--- |
| **转动头部视角（6DoF Look）** | 在模拟器视窗内按住鼠标右键（或对应视角旋转修饰键）移动鼠标，观察 360° 银河粒子与 HRTF 空间声场方位变化 |
| **眼动注视 / 射线指向（Gaze / Ray Hover）** | 移动鼠标指针指向 3D 弧形唱片架上的专辑卡片或近场播放按钮（目标卡片会向前浮出高亮） |
| **手势双指捏合确认（Pinch / Click）** | 鼠标左键单击（触发 WebXR `select` / R3F `onClick` 事件，完成选歌或播放控制） |
| **空间位移虚拟交互点 / 手柄位置** | `Shift + W`（前）、`Shift + S`（后）、`Shift + A`（左）、`Shift + D`（右）、`Shift + E`（上）、`Shift + Q`（下） |
| **打开应用内置调试抽屉（Debug HUD）** | 点击播放器右上角 **「🛠️ PICO 联调面板」**（可实时查看 WebXR 会话支持度、实时 FPS、低中高频 FFT 数值、音频源方位角测试滑块） |

---

## 五、 PC 端 Chrome 远程断点调试模拟器页面（杀手级技巧）

当 `.\scripts\pico-emulator-debug.ps1 connect` 连上模拟器后，PICO OS 6 浏览器内核本质上是 Chromium：
1. 在你宿主 PC 的 **Chrome / Edge 浏览器**地址栏输入：`chrome://inspect/#devices`
2. 勾选 `Discover USB devices`。
3. 你会直接看到 `PICO Emulator` 下正在运行的 `http://localhost:5173` 页面！
4. 点击 **`inspect`**，即可在 PC 大屏上打开完整的 Chrome DevTools，实时查看 Three.js WebGL 帧耗时、修改 CSS `--xr-*` 变量、监控 Web Audio 图谱与 Console 日志！
