# Folia Spatial for PICO Space Pro — Workspace Agent Rules

## 1. 强制版本号迭代规范（Mandatory Version Bump on Changes）

每次完成功能开发、视觉优化或问题修复并构建 APK 或提交推送 GitHub 时，**必须先迭代递增版本号**（严禁复用已发布的旧版本号）：

1. `apps/route-a-webspatial/package.json` 与 `apps/route-a-webspatial/package-lock.json`：递增 `"version"`（如 `0.9.0` → `0.9.1`）。
2. `apps/route-b-pico-spatial/app/build.gradle.kts`：同步递增 `versionCode`（按 `Major * 10000 + Minor * 100 + Patch` 编码，如 `0.9.0` → `900`，`0.9.1` → `901`）与 `versionName = "<version>-pico-webapp-node"`。
3. `scripts/build-pico-apk.cmd`：更新 `set "APP_VERSION=v<version>"`（注意保持 `.cmd` 文件为 Windows `CRLF` 换行符）。
4. 文档版本号同步：同步更新 `README.md`（顶部 Version 徽章、APK 路径示例、AGPL-3.0 迭代版本声明）、`apps/route-b-pico-spatial/README.md` 与 `docs/11-PICO-STANDALONE-NODEJS-WEBAPP-NOTES.md` 中的版本号示例。
5. Git / GitHub 发布一致性：遵循 AGPL-3.0 规范，推送到 GitHub 时确保最新源码提交、Git Tag `v<version>` 与对应构建出的 `release/FoliaSpatial-PicoSpace-v<version>-release.apk` 版本号完全一致。

## 2. F 盘隔离工具链与构建约束

- 打包 APK 统一通过 `cmd.exe /c "scripts\build-pico-apk.cmd build"` 执行，自动绑定 `F:\PicoSpacePro\DevTools\jdk-21`、`F:\PicoSpacePro\DevTools\Android\Sdk` 与 `F:\PicoSpacePro\DevTools\GradleHome`，严禁污染 C 盘缓存或调用全局 JDK 25。
- 修改任何 `.cmd` 批处理脚本后，必须校验保持 `CRLF` (`\r\n`) 换行符。
- 严禁修改或删除 `VisualizerDiorama.tsx` 中带有 `@ai-ignore` 的上游版本控制注释。
