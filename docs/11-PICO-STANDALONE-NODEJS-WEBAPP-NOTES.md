# 11. PICO OS 6 本机内嵌 Node.js 独立网页应用（PWA）打包与排坑注意事项

> **适用范围**：`apps/route-b-pico-spatial/*`、`scripts/folia-pico-node-server.cjs`、`scripts/folia-no-icu-shim.cjs`、`scripts/pack-pico-node-runtime.mjs`、`scripts/build-pico-apk.cmd`、`apps/route-a-webspatial/*`  
> **背景说明**：总结将 Folia Spatial 打造成**无需电脑/云服务器/NAS、在 PICO Space (PICO OS 6) 头显本机 100% 独立运行的纯正空间浏览器网页应用（内嵌真 Node.js 18 + 完整原版网易云后端）**的最终成功架构与全部底层踩坑规范，供后续维护、升级依赖及功能迭代时严格遵循。

---

## 一、 最终验证成功的架构范式（为什么放弃套壳 WebView + 自研模拟 API）

```mermaid
flowchart LR
    Icon["点击 PICO 应用图标<br/>LaunchActivity (透明无框跳板)"] --> Service["本机常驻前台服务 FoliaServerService<br/>(foregroundServiceType=mediaPlayback)"]
    Service --> JNI["JNI 桥接 libfolianode.so<br/>拉起内嵌 Node.js 18.20.4 (libnode.so)"]
    JNI --> NodeSrv["127.0.0.1:15173 本机同源服务<br/>folia-pico-node-server.cjs"]
    NodeSrv --> NCM["Worker 线程运行原版未删改<br/>@neteasecloudmusicapienhanced/api"]
    NodeSrv --> PWA["静态托管 Folia PWA + 歌词封面代理<br/>+ /sdcard/Music 本地无损同步"]
    Icon --> Browser["自动唤起 PICO 原生空间浏览器<br/>打开 http://localhost:15173 并退出跳板"]
    Browser --> WebXR["Chromium Secure Context 原生解锁<br/>一步直达真双目 90Hz 360° WebXR + PWA 安装"]
```

1. **为什么不采用 APK 内嵌 Android `WebView` + 纯 Kotlin 模拟网易云接口**：
   * Android 系统 `WebView` 不支持 OpenXR `navigator.xr.requestSession('immersive-vr')`，无法原地进入真双目 360° 舞台；
   * 手写模拟网易云加密协议缺少官方增强版完整的启动期密钥/匿名凭据握手、设备指纹轮换与反风控细节，极易触发二维码拉取拒绝或协议失效。
2. **本机内嵌真 Node.js + PICO 空间浏览器直达的三大核心收益**：
   * **零外部设备依赖**：Node.js 后端直接跑在头显自己的后台服务内，出门在外不连电脑、不搭云服务器照样独立运行。
   * **100% 原版网易云扫码链路**：一字不改复用 Folia 桌面版 `sources/netease/main/neteaseBackend.cjs` + `neteaseApiWorker.cjs` 与 `@neteasecloudmusicapienhanced/api@4.41.1`，启动 1 秒内自动完成 `xeapi-key` 密钥刷新、`MUSIC_A` 匿名令牌注册与 IPv4 优先连接配置。
   * **原生 WebXR + 独立 PWA 体验**：在 PICO 空间浏览器中 `http://localhost:15173` 天生属于 **Secure Context（安全上下文）**，可原地一键进入 360° 全景模式，并可在地址栏点击「安装应用 / 添加到主屏幕」生成无地址栏的独立 PWA 网页应用（配合 `BootCompletedReceiver` 开机自启后台服务）。

---

## 二、 Android 内嵌 `nodejs-mobile` (`libnode.so`) 四大必踩底层陷阱与强制规范

### 2.1 陷阱一：`os.tmpdir()` 忽略环境变量返回只读 `/tmp`（报 `EACCES: open '/tmp/anonymous_token'`）
* **根因**：Android 根目录下的 `/tmp` 无写权限（或不存在），而 `nodejs-mobile` 编译的 `os.tmpdir()` 会忽略 C 层 `setenv("TMPDIR", ...)` 默认返回 `'/tmp'`。`@neteasecloudmusicapienhanced/api` 在 `require('./util/request')` 加载阶段就会同步向 `os.tmpdir()` 写入 `anonymous_token`、`xeapi_public_key`、`neapi_key`，直接触发 `EACCES` 导致 `502`。
* **强制规范**：
  1. 在主线程 [folia-pico-node-server.cjs](file:///f:/PicoSpacePro/CyberMusicPlayer/scripts/folia-pico-node-server.cjs) 与工作线程打包注入头（见 [pack-pico-node-runtime.mjs](file:///f:/PicoSpacePro/CyberMusicPlayer/scripts/pack-pico-node-runtime.mjs)）**第一行、`require` 任何业务模块之前**，通过 `workerData.tmpDir` 直接覆写 `os.tmpdir` 单例方法：
     ```js
     require('os').tmpdir = () => customTmpDir;
     require('node:os').tmpdir = () => customTmpDir;
     ```
  2. 同时执行 `process.chdir(DATA_DIR)`，避免 `process.cwd()` 停留在 Android 只读根目录 `/`。
  3. 临时目录统一放在应用持久化私有目录 `files/folia_data/tmp`（不要放易被系统清理的 `cacheDir`），以便跨启动复用缓存的 `xeapi_public_key` 与 `anonymous_token`。

### 2.2 陷阱二：`nodejs-mobile` 无 ICU 编译 (`--without-intl`) 导致 `TextDecoder` 抛 `ERR_NO_ICU` 与 `Intl` 缺失
* **根因**：为控制二进制体积，`nodejs-mobile` 默认带 `--without-intl` 编译（`process.versions.icu === undefined`）。此时调用 `new TextDecoder('utf-8', { fatal: true })`（位于 `@neteasecloudmusicapienhanced/api/util/crypto.js:213`）会当场抛出 `TypeError [ERR_NO_ICU]: "fatal" option is not supported on Node.js compiled without ICU`；调用 `new Intl.Segmenter()` 则会因 `Intl` 未定义抛 `ReferenceError`。
* **强制规范**：
  * 主线程和所有 `worker_threads` 工作线程入口首行必须先加载 [folia-no-icu-shim.cjs](file:///f:/PicoSpacePro/CyberMusicPlayer/scripts/folia-no-icu-shim.cjs)。
  * 该兼容层在检测到 `!process.versions.icu` 时自动挂载纯 JS RFC 3629 严格 UTF-8 字节序列校验版 `TextDecoder`（覆盖 `globalThis.TextDecoder`、`require('util').TextDecoder`、`require('node:util').TextDecoder`）及轻量 `Intl.Segmenter` / `Intl.Collator`。

### 2.3 陷阱三：无 ICU 版 V8 不支持正则 `\p{...}` Unicode 属性转义与 Node 20 `/v` 正则标志
* **根因**：Express 5 路由依赖 `path-to-regexp/dist/index.js` 使用了 `/^[$_\p{ID_Start}]$/u` 与 `\p{ID_Continue}`；`yargs` 依赖链中的 `string-width` 使用了 `\p{...}` 与 Node 20 新增的 `/v` 正则标志。在无 ICU 的 Node 18.20.4 V8 中加载即抛 `SyntaxError: Invalid regular expression ... Invalid property name in character class`。
* **强制规范**：
  * 在 [pack-pico-node-runtime.mjs](file:///f:/PicoSpacePro/CyberMusicPlayer/scripts/pack-pico-node-runtime.mjs) 打包 `nodejs-project.zip` 时自动将 `path-to-regexp` 与 `string-width` 转换为显式 UTF-16 码点范围正则。
  * **升级 npm 依赖后的必检项**：凡升级 `@neteasecloudmusicapienhanced/api` 或 `express` 相关依赖，必须对生成的 `nodejs-project.zip` 全量扫描 `\[pP]\{[A-Za-z0-9_=-]+\}`，确保归档内零残留 `\p{...}` / `\P{...}` 正则。

### 2.4 陷阱四：`libuv` 连续 `argv` 内存约束与 NDK 原生库加载顺序
* **根因**：`node::Start(argc, argv)` 底层的 `uv_setup_args` 假设 `argv[0]` 到 `argv[argc - 1]` 存储在同一块连续线性内存中，逐个指针独立分配会直接触发内存越界崩溃；此外 `libnode.so` 动态链接了 `libc++_shared.so`。
* **强制规范**：
  * JNI 层（[folia-node-jni.cpp](file:///f:/PicoSpacePro/CyberMusicPlayer/apps/route-b-pico-spatial/app/src/main/cpp/folia-node-jni.cpp)）必须先计算全部参数总字节数，一次性 `calloc` 连续 `char* args_buffer` 填入以 `\0` 分隔的参数串。
  * CMake 必须声明 `-DANDROID_STL=c++_shared` 与 `-Wl,-z,max-page-size=16384`，Kotlin 侧（[FoliaNodeRuntime.kt](file:///f:/PicoSpacePro/CyberMusicPlayer/apps/route-b-pico-spatial/app/src/main/java/com/cybermusic/foliaspatial/node/FoliaNodeRuntime.kt)）严格按 `c++_shared` → `node` → `folianode` 顺序 `System.loadLibrary`，并在 `build.gradle.kts` 开启 `packaging.jniLibs.useLegacyPackaging = true`。

---

## 三、 PICO OS 6 空间窗口、前端样式与架构纯净度注意事项

1. **纯跳板 APK 严禁混入未使用的 `com.pico.spatial.*` Compose 依赖**：
   * `LaunchActivity` 作为纯透明跳板（`Theme.Translucent.NoTitleBar` + `android:hardwareAccelerated="false"`）只负责确保本机服务就绪并拉起 PICO 浏览器。
   * 若在 `app/build.gradle.kts` 中保留未使用的 `com.pico.spatial.*` UI 库，不仅会让安装包膨胀近 20 MB，还会导致非 `SpatialLaunchActivity` 进程初始化 `RenderThreadExt::initializeSpatialSupport()` 崩溃，且因 Spatial AAR 仅含 `arm64-v8a` 原生库而导致 `x86_64` 模拟器默认走 `libhoudini.so` ARM 转译（`libhoudini` 不支持 V8 JIT `FlushICache`，会直接 `SIGSEGV`）。
2. **关于 PICO OS 6 空间窗口半透明现象（切勿强改 `#root` 背景或 `--xr-background-material`）**：
   * 在 PICO OS 6 空间桌面中，当浏览器窗口被前景窗口（例如刚点完安装的「文件管理」窗口）在空间 Z 轴上重叠遮挡时，**系统空间合成器会自动将后方被遮挡窗口整体（含浏览器自带标签栏与地址栏）降为约 50% 半透明以防空间穿模**；将前景窗口移开/关闭或点击浏览器窗口后即自动恢复。
   * **禁止**在 [index.html](file:///f:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/index.html) 强行给 `#root` 锁死不透明背景色或覆盖 `--xr-background-material: none`，保持原版 `html, body { background-color: #09090b; }` 即可，以免破坏 Folia 的主题系统与空间材质表现。
3. **增删内建歌词样式的双文件同步铁律**：
   * Folia 启动期会通过 `assertBuiltinModeList` 严格校验 `import.meta.glob` 实际加载的样式集合与静态清单逐字一致，不一致会直接白屏抛错。
   * 增删任何内建歌词样式（例如本次移除 `浮名 / fume`）时，必须同步更新：
     * [visualizerModes.ts](file:///f:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/types/visualizerModes.ts)（`BUILTIN_VISUALIZER_MODES`）
     * [registry.tsx](file:///f:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/components/visualizer/registry.tsx)（`import.meta.glob` 列表或 `!./<mode>/entry.tsx` 排除项）
     * 3D 全景侧的 [usePicoSpatialStore.ts](file:///f:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/usePicoSpatialStore.ts)（`NATIVE_SPATIAL_3D_MODES`）与 [SpatialXrTheatre.tsx](file:///f:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialXrTheatre.tsx)。
4. **PWA 静态入口禁止强缓存**：
   * 本机 Node 静态服务（[folia-pico-node-server.cjs](file:///f:/PicoSpacePro/CyberMusicPlayer/scripts/folia-pico-node-server.cjs)）对 `index.html`、`sw.js`、`registerSW.js`、`workbox-*.js`、`manifest.webmanifest`、`runtime-config.js` 必须始终返回 `Cache-Control: no-cache, no-store, must-revalidate`，确保每次覆盖安装 APK 后在 PICO 浏览器刷新即可立即加载最新前端资源。

---

## 四、 工具链隔离与发版前 PICO OS 6 模拟器真机级必检清单

1. **100% F 盘工具链与 JDK 21 约束**：
   * 系统全局安装的 JDK 25 无法运行 Android Gradle 8.13，构建脚本 [build-pico-apk.cmd](file:///f:/PicoSpacePro/CyberMusicPlayer/scripts/build-pico-apk.cmd) 与 `apps/route-b-pico-spatial/gradle.properties` 已固定指向 `F:\PicoSpacePro\DevTools\jdk-21`，并将 `GRADLE_USER_HOME`、`ANDROID_SDK_ROOT`（含 `ndk;27.0.12077973` 与 `cmake;3.22.1`）、`TEMP` 全部隔离在 `F:\PicoSpacePro\DevTools`，严禁向 C 盘写入构建缓存。
   * `.cmd` 批处理脚本修改后必须保持 Windows **`CRLF` (`\r\n`)** 换行符。
2. **发版前模拟器 60 秒冒烟必检流程**：
   * 在交付任何新 APK 前，使用 `Pico_Emulator_6_3` 实测（注意模拟器为 `x86_64` 架构，安装通用包时显式传 `--abi x86_64` 以直跑原生 `x86_64/libnode.so`，真机 PICO Space Pro 则自动走原生 `arm64-v8a/libnode.so`）：
     ```powershell
     # 1. 一键完整构建（前端 PWA + Node 运行时归档 + 单测 + 双架构签名 APK）
     .\scripts\build-pico-apk.cmd

     # 2. 启动 PICO OS 6 模拟器并以原生 x86_64 ABI 安装拉起
     .\scripts\pico-debug.cmd emulator-start
     F:\PicoSpacePro\DevTools\Android\Sdk\platform-tools\adb.exe install --abi x86_64 -r .\release\FoliaSpatial-PicoSpace-v0.9.2-release.apk
     F:\PicoSpacePro\DevTools\Android\Sdk\platform-tools\adb.exe shell am start -n com.cybermusic.foliaspatial/.platform.LaunchActivity
     F:\PicoSpacePro\DevTools\Android\Sdk\platform-tools\adb.exe forward tcp:25173 tcp:15173

     # 3. 验证本机 Node 引擎健康状态与网易云二维码全链路（需返回 code=200 及 code=801 等待扫码）
     Invoke-RestMethod http://127.0.0.1:25173/api/pico-apk/health
     Invoke-RestMethod "http://127.0.0.1:25173/api/netease/login/qr/key?timestamp=$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"
     ```
3. **版本号强制迭代与 GitHub 同步规范**：
   * 每次功能改动、视觉优化或修复打包交付 APK / 推送 GitHub 时，**必须同步递增版本号**（例如 `0.9.1` -> `0.9.2` 或 `0.10.0`），严禁复用已发布过的旧版本号覆盖构建：
     * `apps/route-a-webspatial/package.json` 与 `apps/route-a-webspatial/package-lock.json`（`"version"`）
     * `apps/route-b-pico-spatial/app/build.gradle.kts`（`versionCode` 递增，如 `901 -> 902`；`versionName = "<ver>-pico-webapp-node"`）
     * `scripts/build-pico-apk.cmd`（`set "APP_VERSION=v<ver>"`）
     * `README.md`、`apps/route-b-pico-spatial/README.md` 与本文档中的版本号徽章及产物文件名示例
     * 推送 GitHub 时保持源码提交、Git Tag（`v<ver>`）及 GitHub Release 二进制附件（遵循 AGPL-3.0 同 tag 源码对应要求）一致。
