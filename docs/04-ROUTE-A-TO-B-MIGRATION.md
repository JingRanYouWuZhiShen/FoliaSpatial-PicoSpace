# 04. 路线 A 成熟后向路线 B（PICO Spatial SDK Kotlin）平滑演进蓝图

遵循**“先做路线 A 快速打磨全景 3D 视觉与交互体验，成熟后再平滑切入路线 B 原生空间架构”**的策略，我们在第一天就在 `packages/player-core/types.ts` 中预留了跨路线通信契约（`NativeSpatialBridge`）。

---

## 一、 什么时机适合启动路线 B？

当路线 A（WebSpatial + WebXR）完成以下核心验证后，即可在 `route-b/dev` 分支启动路线 B：
1. **空间人机工学定型**：确定了最舒适的歌词距离（如 `2.8m`）、字号、弹簧阻尼参数以及 180° 弧形唱片架的交互手感。
2. **音源与歌单数据结构稳定**：确定了主力音源（Navidrome / 本地 FLAC / 在线 API）与逐字歌词格式。
3. **出现纯 Web 难以突破的原生诉求**：
   * 需要**系统级后台常驻播放**（关掉主空间窗口、打开其他办公/游戏应用时音乐不断流，并接入 PICO OS 6 系统快捷控制中心 MediaSession）；
   * 需要直接扫描头显大容量本地 `Music/` 存储或硬解高码率 `DSD / Hi-Res FLAC`；
   * 需要 PICO Spatial SDK 独有的 **`WindowContainer (Form.Volumetric)` 真 3D 桌面立体摆件**（与其他 2D 应用同屏共处时依然保持真 3D 立体唱片机，而非独占 Full Space）。

---

## 二、 两阶段平滑演进路径（拒绝推倒重来）

```mermaid
flowchart LR
    A["阶段一：路线 A 纯 WebSpatial + WebXR<br/>快速验证 3D 歌词/唱片架/天气粒子"] --> B1["阶段二 (B1)：Kotlin 原生壳 + Web 渲染混合架构<br/>ExoPlayer 后台无损播放 + SpatialActivity 多容器"]
    B1 --> B2["阶段三 (B2)：纯血 PICO Spatial SDK (Kotlin ECS)<br/>Compose Spatial UI + 原生 GLB/Shader 立体摆件与 Stage"]
```

### 阶段 B1：Hybrid 混合架构（最小成本获得原生后台与本地文件能力）
在 `apps/route-b-pico-spatial` 创建 Android Studio Kotlin 工程：
1. **音频下沉到 Android 原生 Service**：使用 `androidx.media3:media3-exoplayer` 构建 `PlaybackService`，实现锁屏/后台多任务播放、无损解码与原生 FFT 频谱采样。
2. **容器托管给 `SpatialActivity`**：
   * `DefaultWindowContainer (Planar)`：用 Jetpack Compose Spatial UI 或空间 Web 容器承载歌单管理；
   * 通过 `window.PicoNativeBridge`（已定义在 `packages/player-core/types.ts`）双向同步播放进度、64 段 FFT 频谱数组与当前逐字歌词时间戳。

### 阶段 B2：纯原生 PICO Spatial SDK (`WindowContainer` + `Stage` + `ECS`)
当追求极致低功耗与 90Hz 原生合成渲染时，将 3D 视图层迁移至 PICO Spatial SDK 的 ECS 引擎：

```kotlin
// apps/route-b-pico-spatial 目标核心入口结构示例
class CyberMusicSpatialActivity : SpatialActivity() {
    @Composable
    override fun SpatializeContent() {
        SpatialAppScope {
            // 1. 共享空间 2D 毛玻璃主控面板
            DefaultWindowContainer {
                PlaylistAndControlPanel()
            }

            // 2. 共享空间桌面 3D 黑胶唱机立体摆件 (0.6m x 0.6m x 0.6m)
            WindowContainer(
                id = "vinyl_turntable_volume",
                form = Form.Volumetric,
                defaultSize = WindowContainerSize(600.dp, 600.dp, 600.dp)
            ) {
                VolumetricTurntableScene()
            }

            // 3. 独占全景 3D 音乐舞台 (混合现实 Mixed 或 全虚拟 Full)
            Stage(id = "cyber_music_full_stage") {
                FullSpaceLyricsAndGalaxyStage()
            }
        }
    }
}
```

---

## 三、 路线 A 开发期需遵守的“路线 B 友好公约”

1. **领域逻辑不碰 DOM**：所有歌词时间轴解析（`lyricsParser.ts`）、天气电台状态机（`weatherRadio.ts`）、曲目数据结构（`types.ts`）统一放在 `packages/player-core/`，不依赖 `document` 或 `React`，方便未来直接对照移植到 Kotlin 数据类或通过 JSBridge 复用。
2. **统一音频状态接口**：UI 与 3D 舞台组件只订阅标准化的 `AudioTelemetry`（`currentTime`, `duration`, `bassEnergy`, `midEnergy`, `trebleEnergy`, `frequencyBins`），不直接强耦合底层是 `Web Audio API` 还是路线 B 的 `ExoPlayer Native Bridge`。
3. **3D 尺寸统一采用物理米（Meters）**：Three.js 场景中 `1 unit = 1 meter`，与 PICO Spatial SDK ECS 及 OpenXR 物理世界单位严格 `1:1` 对齐，确保路线 A 调好的距离参数（如 `2.8m` 歌词墙、`1.5m` 唱片架半径）可直接填进路线 B 的 `TransformComponent`。
