# Route B 预留隔离区：PICO Spatial SDK (Kotlin 原生版)

> **当前状态**：冻结预留（当前主攻 `apps/route-a-webspatial` 路线 A 原型）。

待路线 A（WebSpatial + WebXR）完成空间排版人机工学、歌单/歌词交互与视觉风格定型后，将在独立 Git 分支 `route-b/dev` 的本目录下初始化 **Android Studio + PICO Spatial SDK (Kotlin)** 原生空间工程：

1. **`DefaultWindowContainer (Form.Planar)`**：承载 Jetpack Compose Spatial UI 歌单与音源管理面板；
2. **`WindowContainer (Form.Volumetric)`**：在 PICO OS 6 共享空间（Shared Space）桌面渲染 3D 立体黑胶唱机摆件；
3. **`Stage (StageStyle.Mixed / Full)`**：承载全景 3D 空间歌词剧场与天气粒子舞台；
4. **`Media3 ExoPlayer Service`**：提供系统级后台多任务常驻播放、高码率无损 FLAC/DSD 硬解及 `PicoNativeSpatialBridge`（定义见 `../../packages/player-core/types.ts`）。

详细演进步骤见：[../../docs/04-ROUTE-A-TO-B-MIGRATION.md](../../docs/04-ROUTE-A-TO-B-MIGRATION.md)。
