# Folia Spatial — PICO Space 本机 Node.js 独立网页应用引擎 (`apps/route-b-pico-spatial`)

本工程让 **Folia Spatial** 作为**纯正 PICO 空间浏览器网页应用（PWA + WebXR）**在 **PICO Space (PICO OS 6)** 头显本机独立运行，**不需要连接电脑、不需要云服务器、也不需要 NAS**。

---

## 核心架构（本机内嵌 Node.js 18 + PICO 原生浏览器 PWA 直达）

1. **头显本机内嵌真 Node.js 18.20.4 (`libnode.so`) + 原版完整网易云后端**
   * 通过 JNI 直接在头显后台前台服务（`FoliaServerService`，`foregroundServiceType="mediaPlayback"`）内运行真实 **Node.js 18 LTS (`arm64-v8a` + `x86_64`)**。
   * **零阉割、零第三方模拟改写**：直接运行 Folia 官方 `sources/netease/main/neteaseBackend.cjs` + `neteaseApiWorker.cjs` 工作线程与完整版 `@neteasecloudmusicapienhanced/api@4.41.1`（包含原版二维码扫码登录 `login_qr_key` / `login_qr_create` / `login_qr_check`、启动期 `MUSIC_A` 匿名凭据与 `xeapi` 密钥自动刷新、IPv4 优先防重置、扫码网络重试与身份轮换）。
   * 同源挂载 `/api/lyric-proxy`（QQ 音乐 / 酷狗逐字歌词与 3D 专辑封面代理）及 `/api/pico-apk/*`（自动增量同步头显 `/sdcard/Music` 目录中的无损音乐与伴生歌词）。

2. **纯正 PICO 空间浏览器网页应用体验（零套壳 WebView、一步直达真 360° WebXR）**
   * 点击应用库图标后，透明启动器 `LaunchActivity` 确保 `http://localhost:15173` 就绪后**立即唤起 PICO OS 6 原生空间浏览器打开 `http://localhost:15173` 并自动退出自身**，不留任何多余套壳窗口或顶栏。
   * 在 PICO 浏览器地址栏点击 **「安装应用 / 添加到主屏幕」**，即可安装为无地址栏的**独立 PWA 空间网页应用**；支持开机自启（`BOOT_COMPLETED`），重启头显后直接点 PWA 图标即可秒开。
   * `http://localhost:15173` 在 PICO Chromium 内核中天然具备 **Secure Context**，点击播控栏 **「全景模式」** 即可原地一步进入真双目 90Hz 360° `immersive-vr` / `immersive-ar` 舞台。

---

## 一键构建与安装命令

在仓库根目录 `F:\PicoSpacePro\CyberMusicPlayer` 执行：

```powershell
# 1. 一键构建前端 PWA + 打包内嵌 Node.js 18 与完整网易云后端 + 编译签名通用安装包
.\scripts\build-pico-apk.cmd

# 2. 一键安装到已连接的 PICO Space 真机或模拟器并在 PICO 浏览器打开网页应用
.\scripts\build-pico-apk.cmd install
```

构建产物输出路径：
* **正式签名版（推荐安装）**：`release\FoliaSpatial-PicoSpace-v0.9.2-release.apk`
* **调试版**：`release\FoliaSpatial-PicoSpace-v0.9.2-debug.apk`

---

## 维护与排坑注意事项

升级依赖、修改内嵌 Node.js 脚本或增删歌词样式前，请务必阅读完整踩坑与发版规范文档：
* [docs/11-PICO-STANDALONE-NODEJS-WEBAPP-NOTES.md](../../docs/11-PICO-STANDALONE-NODEJS-WEBAPP-NOTES.md)
