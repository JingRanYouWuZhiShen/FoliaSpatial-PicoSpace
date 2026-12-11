# 07. 全景底部控制条多模态操控专项计划书

> **适用范围**：`src/spatial/SpatialFoliaChrome3D.tsx`、`src/spatial/SpatialXrInputSystem.tsx`、`src/spatial/SpatialXrTheatre.tsx`  
> **核心目标**：在 **100% 保持已定稿草图界面结构、绝不增加任何多余按钮** 的前提下，把眼动捏合、6DoF 手柄、自然裸手（近场直触 + 远场捏合）及 PICO 2D 浏览器预览四套操控链路打磨至「指哪打哪、零误触、零断连、手感跟手」的量产级体验。

---

## 一、 界面形态冻结基线（严禁新增按钮）

底部空间控制条严格锁定为用户确认的两态弧面方案（同心圆弧曲率半径 $R = 1.15\text{m}$，默认视距 $D = 0.98\text{m}$，默认俯仰角 $-0.32\text{rad} \approx -18.3^\circ$）：

1. **原始收起态（纯净沉浸）**
   * **居中信息胶囊**：`[ (圆形封面) | 歌名 / 作者 | [↩ 返回按钮] ]`（点击胶囊主体展开控制条，点击右侧 `[↩]` 退出全景返回 2D）。
   * **底部空间锚点 `◎`**：悬浮于胶囊正下方；按住拖拽可沿以人眼为球心的球面自由摆放整条控制栏。
   * **注视唤醒 `⤢`**：仅当视线/射线悬停于 `◎` 时，在其右侧平滑浮现 `⤢`（展开按钮），移开后延迟淡出。
2. **完整展开态（Folia 原版同款三段式）**
   * **左段**（沿弧左滑至 $s = -0.66\text{m}$）：原信息与 `[↩]` 胶囊（展开态下点击主体可快捷开关右侧面板）。
   * **中段**（居中 $s = 0\text{m}$）：原版 Folia 同款播控胶囊——左侧主色播放/暂停大圆钮，中上 `< 歌名 >`（点击歌名展开正上方「快捷控制 / 歌词跳转」双标签菜单），中下时间进度条，右侧 `循环模式` 与 `歌词时间轴` 双槽位。
   * **右段**（沿弧排布于 $s = +0.515\text{m}$）：圆形调节按钮（点击展开右上方「歌词样式 / 背景 / 空间环境 VR·MR / 镜台运镜 / 音量 / 播放队列」弧面面板）。
   * **底部锚点**：`◎` 右侧浮现按钮切换为 `—`（点击收起全部展开面板与中右两段，平滑复位至收起态）。

> [!IMPORTANT]
> 本计划所有操控升级均通过**隐形碰撞体标定、注视磁吸滞回算法、连续滑块投影平面、手柄/手势物理滤波与原控件内微交互反馈**实现，**不添加任何新的可见按钮、底栏握把或开关**。

---

## 二、 现状操控痛点与几何热区诊断

通过对 `SpatialFoliaChrome3D.tsx` 像素热区与 `0.98m` 视距下真实物理尺寸（$1\text{px} \approx 0.5\text{mm}$，$1^\circ \approx 17.1\text{mm}$）的逐一核算，定位出 **6 个影响操控准确率的核心问题**：

### 2.1 相邻控件纵向间距过窄导致眼动焦点串扰
* **问题数据**：
  * 中部播控胶囊（`1680×312 px` → `840×156 mm`）内，上排 `hitTitle`（`cy=98, bh=128 → y∈[34, 162]`）与下排进度条 `hitSeek`（`cy=240, bh=128 → y∈[176, 304]`）之间的物理净空仅 **`14px = 7mm`（视角仅 `0.41°`）**！
  * 右侧设置面板（`1080×1420 px` → `540×710 mm`）内，`歌词样式`、`背景`、`空间环境 (VR/MR)`、`镜台运镜` 四行的碰撞高度仅 **`84~88px = 42~44mm`（视角 `2.45°`）**，低于 PICO Space Pro 眼动追踪推荐的 `3.2°~3.5°`（约 `55~60mm`）舒适纵向热区标准。
* **后果**：人眼生理微颤（Microsaccades，约 `0.5°~0.8°`）叠加抬手捏合时的轻微头部联动，极易让原本盯着「歌名」的焦点在捏下瞬间跳到下方的「进度条」（把打开菜单变成误跳歌曲进度），或在右侧面板点 `VR/MR` 时串行到上下的「背景 / 镜台运镜」。

### 2.2 眼动微磁吸缺少「驻留滞回（Hysteresis）」，边界反复横跳
* **代码位置**：[SpatialXrInputSystem.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialXrInputSystem.tsx#L514-L551)
* **根因**：当前 `hitTestRay` 在未直接命中网格时采用固定阈值 `GAZE_MAGNET_RAD = 0.028`（`1.6°`）按最近包围盒中心吸附，但对**已处于悬停态的当前目标**没有赋予粘性权重；当视线停在两个相邻按钮中线附近时，焦点会在两颗按钮之间高频闪烁跳变。

### 2.3 进度条与音量条：点击即跳变 + 拖出窄条即断连
* **代码位置**：[SpatialXrInputSystem.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialXrInputSystem.tsx#L704-L709) 与 [#L980-L995](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialXrInputSystem.tsx#L980-L995)
* **根因**：
  1. **捏合起始即触发 seek**：`handleSelectStart` 与 `onPointerDown` 在按下第一帧立刻执行 `target.callbacks.onDrag(hit.hitInfo)`，导致用户稍有瞄准偏差就在捏下瞬间误跳进度，无法观察准星落点或中途取消。
  2. **拖出热区高度立即失灵**：持续拖拽阶段使用 `rc.intersectObject(dragEntry.object)` 求交 `hit.uv.x`；由于进度条热区高仅 `64mm`、面板音量条高仅 `41mm`，用户捏住左右横拉时手或视线只要上下偏移超过 `2~3cm`，射线脱离窄条网格，`intersectObject` 返回空数组，滑块当场卡死不再跟手！

### 2.4 `◎` 与右侧 `⤢ / —` 之间存在悬停真空带，且 `◎` 轻点与拖拽缺少区分
* **代码位置**：[SpatialFoliaChrome3D.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialFoliaChrome3D.tsx#L53-L55)
* **根因**：
  * `◎` 热区宽 `72mm`（$x \in [-36, +36]\text{mm}$），右侧 `⤢` 中心在 `+86mm`、热区 $x \in [+50, +122]\text{mm}$，两者之间有 **`14mm` 空白间隙**；视线从 `◎` 移向 `⤢` 途中，眼动磁吸可能被正上方距离很近的胶囊边缘吸走，导致焦点丢失。
  * `◎` 目前只绑定了 `onSpatialRayDrag`，若用户误以为点击 `◎` 本身就能展开控制条而做了一次短促点击（位移 `< 0.5°`），当前没有任何反应，也未高亮提示旁边的 `⤢`。

### 2.5 6DoF 手柄扣扳机瞬间的手腕下沉（Trigger-Pull Dip）脱靶
* **根因**：物理手柄食指扣动模拟扳机（行程 `0.0 → 1.0`）时，手部肌肉牵拉会使手柄前端自然下偏 `1.0°~2.2°`；虽然 `SpatialXrInputSystem` 在 `selectstart` 做了锁定，但 WebXR 浏览器通常在扳机压到 `~0.55` 时才派发 `selectstart`，而下偏在 `0.10 → 0.55` 初段就已经发生，导致准星在 `selectstart` 前一刻滑出小按钮下沿。

### 2.6 近场食指直触（Direct Poke）抽手回穿二次触发
* **代码位置**：[SpatialXrInputSystem.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialXrInputSystem.tsx#L1021-L1089)
* **根因**：当前直触探测从指尖后退 `3.5cm` 沿视线投射，只要 `signedDist ∈ (-0.055, +0.024]` 且距上次触发 `> 240ms` 就触发点击；当用户食指戳穿弧面面板较深（如 `-4cm`）再慢速往回抽手（耗时 `> 240ms`）经过 `0 ~ +2.4cm` 区间时，若中途某一帧关节追踪短暂丢帧重置了 `pokeActiveHandRef`，回抽过程会被误判为第二次按下，导致播放/暂停或 VR/MR 状态翻回。

---

## 三、 多模态操控体系架构

```mermaid
flowchart TD
    subgraph Modalities["四路输入源采集"]
        M1["眼手协同 Look & Pinch\n(transient-pointer / gaze)"]
        M2["双 6DoF 空间手柄\n(tracked-pointer + Gamepad)"]
        M3["自然裸手 XRHand\n(近场食指 Poke / 远场双指 Pinch)"]
        M4["2D 浏览器 3D 预览\n(Pointer + OrbitControls 隔离)"]
    end

    subgraph Filter["防抖与意图识别层 (SpatialXrInputSystem)"]
        M1 --> F1["1.4° 粘性滞回焦点锁 + selectstart 意图锚定"]
        M2 --> F2["扳机初段 (>0.12) 射线阻尼冻结 + 双柄智能抢占"]
        M3 --> F3["正向法线速度门控 + 42mm 退离滞回锁 + 原生 select 互斥"]
        M4 --> F4["14px 像素位移阈值 + 按下即锁止 OrbitControls"]
    end

    subgraph Solver["弧面交互解算层 (SpatialFoliaChrome3D)"]
        F1 & F2 & F3 & F4 --> H1["零重叠安全间距弧面热区 (纵向净空 ≥16mm)"]
        F1 & F2 & F3 & F4 --> H2["同心圆柱面 (R=1.15m) 无界滑块投影解算"]
        F1 & F2 & F3 & F4 --> H3["眼心球面 (R=0.98m) 阻尼拖拽 + 姿态本地记忆"]
    end
```

---

## 四、 分模块详细技术方案

### 4.1 弧面热区重标定（不改外观布局，精准消弭串扰）
* **目标文件**：[SpatialFoliaChrome3D.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialFoliaChrome3D.tsx)
* **标定方案**：
  1. **中部胶囊上下排防串扰隔离带**：
     * 上排 `<`、`歌名`、`>` 热区修改为 `cy = 88, bh = 112`（覆盖 `y ∈ [32, 144]`）；
     * 下排进度条 `hitSeek` 热区修改为 `cy = 244, bh = 104`（覆盖 `y ∈ [192, 296]`）；
     * 上下两排之间的安全死区从 `14px (7mm)` 扩大至 **`48px (24mm ≈ 1.4°)`**！同时由于进度条开启了 `onDrag && onClick`，在 `hitTestRay` 眼动磁吸中**彻底排除滑块控件参与磁吸**（`if (entry.callbacks.onDrag) return;`——修复当前第 `524` 行 `if (entry.callbacks.onDrag && !entry.callbacks.onClick)` 因进度条同时传了 `onClick` 而仍被磁吸的漏洞！）。这一处改动即可 `100%` 杜绝看歌名时被进度条吸走误跳进度。
  2. **`◎` 与 `⤢ / —` 无缝连桥唤醒区**：
     * 将 `TOGGLE_OFFSET_X` 设为 `0.078m`，并在 `showToggleBtn === true` 期间，为 `◎` 与 `⤢/—` 外围维持一个共享的隐形保活区（不拦截点击，仅刷新 `850ms` 显隐计时器），消除两钮之间的悬停断层；
     * 为 `◎` 增加**短按无位移轻触响应**：当用户对 `◎` 执行了一次未发生球面位移（`< 0.012 rad`）的轻点时，若 `⤢` 尚未展开则立即唤出并脉冲高亮 `⤢`，若在收起态下连续轻点/或直接赋予无位移轻点展开体验（可选保持纯唤醒脉冲以确保职责纯粹，优先做脉冲引导高亮）。
  3. **右侧弧面面板行高与间距微调**：
     * 在保持面板总尺寸（`0.54m × 0.71m`）与 4 行设置 + 音量 + 队列内容完全不变的前提下，将顶部 4 行核心控件（`歌词样式`、`背景`、`空间环境 VR/MR`、`镜台运镜`）的触控热区高度统一提升至 `96px (48mm)`，行中心间距拉至 `114px (57mm)`，相邻行保留 `18px (9mm)` 隔离缝，并将分段按钮 `VR` 与 `MR` 之间留出 `16px (8mm)` 横向防串扰缝隙。

### 4.2 连续滑块（进度条 & 音量条）：圆柱面无界拖拽与防误跳
* **目标文件**：[SpatialXrInputSystem.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialXrInputSystem.tsx)、[SpatialFoliaChrome3D.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialFoliaChrome3D.tsx)
* **改造细节**：
  1. **圆柱弧面解析投影（脱离网格高度限制）**：
     * 新增弧面水平比例解算函数 `projectRayToArcSliderRatio(rayOriginWorld, rayDirWorld, sliderGroup, sMin, sMax, radius = R_CURVE)`：
     * 拖拽一旦在滑块热区内启动（`selectstart` / `pointerdown`），后续每帧移动**不再依赖 `raycaster.intersectObject` 必须命中窄条网格**，而是直接将世界射线变换至控制条局部坐标系，求射线与半径 $R = 1.15\text{m}$ 无限高同心圆柱面的交角 $\theta$，映射为弧长 $s = \theta \cdot R \in [s_{\min}, s_{\max}]$ 得出归一化比例 `ratio01`！
     * 效果：用户捏住进度条或音量条后，哪怕手腕上下偏移 `20cm` 甚至闭眼横拉，滑块依然 `100%` 丝滑跟手，**绝不断连**。
  2. **进度条「预览游标 → 松手/滑动提交」防误触机制**：
     * **音量条**：保持实时连续响应（边拖边听音量变化）；
     * **播放进度条（`hitSeek`）**：
       * 按下瞬间（`start`）：**不立即切断音频跳转**，而是在进度条上实时绘制高对比预览时间气泡与虚拟游标位置（`scrubPreviewRatio`）；
       * 拖动中（`move`）：虚拟游标与预览时间跟随射线实时滑动，原曲保持连贯播放不爆音；
       * 松开瞬间（`end`）：提交最终 `onSeekRatio(scrubPreviewRatio)` 完成精准一次跳转（若用户在拖拽途中按手柄 `B/Y` 键或 `pointercancel` 则取消跳转）。

### 4.3 眼动追踪（Look & Pinch）：粘性滞回焦点锁
* **目标文件**：[SpatialXrInputSystem.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialXrInputSystem.tsx)
* **改造细节**：
  1. **进入/退出双阈值滞回（Angular Hysteresis）**：
     * 新目标捕获磁吸角：`GAZE_ENGAGE_RAD = 0.024`（`1.38°`）；
     * 当前已悬停目标的保持角：`GAZE_RETAIN_RAD = 0.033`（`1.89°`）；
     * 只有当视线偏离当前已高亮按钮超过 `1.89°`，或者**直接几何命中（Direct Mesh Hit）**了另一颗按钮时，焦点才切换至新按钮——彻底消除两钮交界处的焦点闪烁。
  2. **捏合准备期回溯窗口（Pre-Pinch Gaze Buffer，120ms）**：
     * 维护最近 `120ms`（约 10 帧）的眼动悬停目标环形队列；
     * 当 `selectstart` 触发时，若当帧因眨眼或抬手微震恰好落空（`directHit === null`），自动回溯取 `120ms` 内驻留帧数最多的有效悬停目标作为锁定目标，点击成功率接近 `100%`。

### 4.4 双 6DoF 手柄：扳机防下沉阻尼与全快捷键协同
* **目标文件**：[SpatialXrInputSystem.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialXrInputSystem.tsx)、[SpatialFoliaChrome3D.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialFoliaChrome3D.tsx)
* **改造细节**：
  1. **扳机初段射线阻尼稳定（Trigger Pre-Pull Stabilization）**：
     * 每帧读取活跃手柄 `gamepad.buttons[0].value`（扳机模拟行程 `0..1`）；
     * 当行程进入 `[0.12, 0.55)`（手指已搭上并开始下压、但系统尚未触发 `selectstart`）时，将射线方向低通滤波系数收紧至原来的 `0.18` 倍（强阻尼抗抖），冻结扣扳机瞬间的手腕下沉偏移；当行程回落 `< 0.08` 或进入拖拽态（移动角 `> 1.5°`）后立即恢复 `1:1` 零延迟跟手。
  2. **手柄物理快捷键矩阵（零额外 UI 按钮）**：
     * **扳机键（Trigger）**：射线点击按钮 / 拖拽进度条、音量条与 `◎` 球面锚点；
     * **侧握键（Squeeze / Grip）**：按住即可在空间任意方向直接抓移底部控制栏（与拖拽 `◎` 共享同一套球面阻尼解算）；
     * **A / X 主键**：播放 / 暂停；
     * **B / Y 返回键**：符合 PICO OS 6 系统直觉的逐级返回——优先关闭中部快捷/歌词菜单 → 其次关闭右侧设置/队列面板 → 最后在展开与收起态之间切换底部控制栏（绝不误退 WebXR 会话，退出全景仅由 `[↩]` 按钮承担）；
     * **摇杆上下**：打开歌词菜单时翻页歌词、打开右侧面板时翻页播放队列（支持按住 `220ms` 连发）、均未打开时平滑调节主音量；
     * **摇杆左右**：快进 / 快退 `5 秒`；
     * **摇杆按下（Thumbstick Click）**：一键将舞台与底部控制条回正至当前视线正前方默认姿态。

### 4.5 自然裸手追踪：近场直触（Poke）法线门控与远场捏合互斥
* **目标文件**：[SpatialXrInputSystem.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialXrInputSystem.tsx)
* **改造细节**：
  1. **正向触达速度门控（Forward Approach Gating）**：
     * 记录左右食指指尖上一帧到面板的有符号距离 `prevSignedDist`；
     * 仅当指尖**由外向内正向靠近面板**（`prevSignedDist > POKE_ENGAGE_M` 且当前 `signedDist <= POKE_ENGAGE_M`，即从面板正面穿入）时才允许触发 `onClick` / `onDrag`；从面板背面回抽手指（`signedDist` 由负变正）绝不触发点击。
  2. **退离滞回解锁（42mm Reset Hysteresis）**：
     * 一次直触点击触发后，必须等指尖退离面板表面超过 `POKE_RELEASE_M = 0.042m`（`4.2cm`）后才解锁下一次直触资格；若指尖停留在表面并横向移动且目标是滑块，则无缝转入直触滑动调进度/调音量。
  3. **近场与远场严格互斥**：
     * 当任一只手食指进入面板前方 `15cm` 近场感应圈（`nearestPokeDist < 0.15m`）时，自动屏蔽该手的远场双指捏合判定，防止伸手戳按钮时拇指与食指自然靠拢误触发远场捏合。

### 4.6 控制条与主舞台解耦锚定、立体厚度与摆放记忆
* **目标文件**：[SpatialFoliaChrome3D.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialFoliaChrome3D.tsx)、[SpatialXrTheatre.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialXrTheatre.tsx)
* **改造细节**（与《06. MR 真空间感架构重塑计划书》协同）：
  1. **近身播控架（`SpatialHudFollowRig`）与房间主舞台（`SpatialStageAnchorRig`）解耦**：
     * 底部控制条挂载于独立的 `SpatialHudFollowRig`（距人眼舒适伸手距离 `0.88m`），使主歌词舞台在 MR 下锁死房间世界坐标的同时，控制条依然能在用户换位置走动后懒跟随至伸手可及范围；
     * **头部微晃位置死区（`8cm` Positional Dead-zone）**：即使在 `跟随` 模式下，用户日常左右歪头 `< 8cm` 时控制条在世界坐标中保持静止不跟着脸平移，配合弧面卡片 `6mm` 磨砂玻璃立体侧沿倒角（Extruded Bevel Rim），歪头看控制条同样具备真实的玻璃实体厚度与运动视差，彻底摆脱“贴脸 2D 贴纸感”。
  2. **球面偏移持久化**：用户在头显内通过 `◎` 拖好的习惯偏角 `(yaw, pitch)` 在拖拽结束（`phase === 'end'`）时写入 `localStorage`（`folia_pico_bar_pose_v1`），下次进入全景自动恢复到最顺手的高度与角度；双击 `◎` 或按下手柄摇杆一键归零至 `(0, -0.32)`。
  3. **交互期绝对锁止与真手遮挡协同**：只要准星/指尖进入底部控制条、中部菜单或右侧面板感应区，`SpatialHudFollowRig` 完全冻结一切跟随位移与旋转，控制条稳如桌面实体控制台；当真手伸向控制条时，手掌自然遮挡控制条后侧，指尖进入 `< 3.5cm` 直触区时浮现云晶触控涟漪光环。

---

## 五、 实施步骤与优先级排序

| 阶段 | 任务项 | 涉及核心文件 | 优先级 |
| --- | --- | --- | --- |
| **Step 1** | 修复滑块参与眼动磁吸的漏洞 + 拉开中部胶囊上下排安全隔离带（`7mm → 24mm`）与右侧面板行高标定 | `SpatialXrInputSystem.tsx`、`SpatialFoliaChrome3D.tsx` | **P0** |
| **Step 2** | 实装同心圆柱面无界滑块投影解算 + 进度条「预览游标 → 松手提交」防误跳机制 | `SpatialFoliaChrome3D.tsx`、`SpatialXrInputSystem.tsx` | **P0** |
| **Step 3** | 眼动 `1.38°/1.89°` 双阈值粘性滞回锁 + `120ms` 捏合前注视回溯缓冲 | `SpatialXrInputSystem.tsx` | **P0** |
| **Step 4** | 6DoF 手柄扳机初段（`0.12~0.55`）射线阻尼防下沉 + 近场食指直触正向门控与 `42mm` 退离滞回 | `SpatialXrInputSystem.tsx` | **P1** |
| **Step 5** | `◎` 与 `⤢/—` 连桥悬停保活区 + 双击 `◎` 复位 + 控制栏球面位置本地持久化 | `SpatialFoliaChrome3D.tsx` | **P1** |

---

## 六、 验收标准（DoD）

1. **界面零增减**：收起态与展开态的所有可见元素与手绘草图方案 `100%` 一致，无任何新增按钮。
2. **眼动零串扰**：在头显内用眼动 + 捏合连续点击中部「歌名」20 次，打开/关闭快捷菜单准确率 `≥ 95%`，**0 次**误跳下方进度条；在右侧面板连续切换 `VR / MR` 与 `跟随 / 固定` 20 次无跨行误触。
3. **滑块不断连**：捏住或扣扳机按住进度条/音量条后，手部上下偏离控制条 `15cm` 左右横拉，进度预览游标与音量依然连续跟手无卡顿，松手精准跳转且音频无爆音。
4. **手柄与裸手防重触**：手柄快扣扳机小按钮不脱靶；食指近场直触点按播放/暂停或 VR/MR 后慢速抽回手指，**0 次**发生回穿二次翻转。
5. **交互不追逃**：在 `跟随` 模式下转头注视左侧 `[↩]` 或右侧圆钮时，控制栏保持静止不漂移；移开视线回看歌词舞台后平滑恢复舒适跟随。
