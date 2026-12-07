# 02. PICO Emulator（PICO OS 6 空间模拟器）零基础安装与联调教程

本手册专为当前 Windows 工作站定制（注意到你的开发工具习惯安装在 `E:\` / `F:\` 以节省 `C:\` 空间，下文所有大体积 SDK 与模拟器镜像均提供了自定义路径指引）。

---

## 一、 前置环境安装（仅首次需要）

通过自动检测，当前机器已安装 **Git 2.56.1**（位于 `E:\Microsoft Visual Studio\...`）和 **Microsoft JDK 25**，还需补充 **Node.js 20+** 与 **PICO Emulator（通过 PICO CLI 或 Android Studio 安装）**。

### 1. 安装 Node.js 20/22 LTS（路线 A 与 `pico-cli` 必需）
在 PowerShell 中执行（或前往 https://nodejs.org 下载 LTS 安装包并指定安装到 `E:\nodejs`）：
```powershell
winget install OpenJS.NodeJS.LTS --source winget
```
安装完成后重开一个终端验证：
```powershell
node -v   # 应 >= v20.0.0
npm.cmd -v
```

> [!IMPORTANT]
> **Windows PowerShell 常见报错修复（`禁止运行脚本 / npm.ps1 UnauthorizedAccess`）**
> Windows 默认限制 PowerShell 执行 `.ps1` 脚本（会导致直接输入 `npm`、`pico-cli` 或 `.\scripts\*.ps1` 报 `PSSecurityException`）。
> * **一劳永逸官方配置（推荐）**：在你的 PowerShell 中执行一次以下命令开启当前用户的本地脚本权限（输入 `Y` 确认）：
>   ```powershell
>   Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned
>   ```
> * **不想改策略时的替代写法**：把 `npm` 写成 `npm.cmd`（如 `npm.cmd install`、`npm.cmd run dev`），或直接双击/运行 `.\scripts\start-route-a.cmd`。

### 2. 安装 PICO Emulator（两种官方方式任选其一）

#### 方式一：通过官方 `@picoxr/pico-cli` 命令行一键部署（推荐，最快跑通路线 A）
```powershell
# 1. 全局安装 PICO 官方 CLI
npm install -g @picoxr/pico-cli

# 2. 初始化 PICO 开发环境
pico-cli setup

# 3. 安装 PICO OS 6 空间模拟器镜像并自检环境（需 NVIDIA 显卡 >= 8GB 显存，预留 ~20GB 磁盘空间）
pico-cli emulator install
pico-cli emulator setup
pico-cli emulator doctor

# 4. 启动 PICO OS 6 空间模拟器
pico-cli emulator start
```

#### 方式二：通过 Android Studio 可视化安装（兼顾未来路线 B Kotlin 原生开发）
1. 下载安装 **Android Studio**（建议安装到 `E:\Android\Android Studio`，首次向导中将 **Android SDK Location** 设为 `E:\Android\Sdk` 以免占满 C 盘）。
2. 将 `E:\Android\Sdk\platform-tools` 加入系统环境变量 `Path`（即可在任意终端使用 `adb`）。
3. 打开 Android Studio -> **File > Settings > Plugins**，搜索并安装 **PICO Spatial Plugin**（或参考 https://developer.picoxr.com 配置插件源）。
4. 进入 **Settings > Languages & Frameworks > PICO Spatial Tools**，勾选 **PICO OS 6** 下的 **PICO Emulator**，指定工具存储路径（如 `E:\Android\PicoSpatialTools`），点击 **OK** 下载。
5. 打开 Android Studio 右侧边栏的 **PICO** 面板 -> 点击 **Device** 旁的 **`+`** 号创建 PICO Space Pro / PICO OS 6 模拟器实例 -> 点击 **Start (▶)** 启动。

> [!TIP]
> 随时可在项目根目录运行我们预置的自检脚本，查看上述工具是否已就绪：
> ```powershell
> .\scripts\env-check.ps1
> ```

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

## 三、 一键启动路线 A 与连接 PICO Emulator 标准流程

我们已在 `scripts/pico-emulator-debug.ps1` 中封装好全部调试入口：

### 步骤 1：启动路线 A 开发服务器（终端 1）
```powershell
cd f:\PicoSpacePro\CyberMusicPlayer\apps\route-a-webspatial
npm install
npm run dev
```

### 步骤 2：一键打通模拟器隧道并唤醒空间浏览器（终端 2）
确保 PICO Emulator 已经启动并显示出 PICO OS 6 空间桌面后，在项目根目录执行：
```powershell
# 自动检测模拟器 ADB 连接 -> 建立 5173 端口反向映射 -> 在模拟器 PICO 浏览器中直接打开 http://localhost:5173
.\scripts\pico-emulator-debug.ps1 connect
```

该脚本同时支持以下快捷子命令：
```powershell
.\scripts\pico-emulator-debug.ps1 status          # 检查模拟器连接、端口映射与本地 5173 服务状态
.\scripts\pico-emulator-debug.ps1 start-emulator  # 调用 pico-cli 启动 PICO OS 6 模拟器
.\scripts\pico-emulator-debug.ps1 open-sandbox    # 在模拟器中打开零编译依赖的 WebXR 硬件能力探针页
.\scripts\pico-emulator-debug.ps1 logcat          # 实时过滤模拟器中的 Chromium / WebSpatial / WebXR 控制台日志与报错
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
