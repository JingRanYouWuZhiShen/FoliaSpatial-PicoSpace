# 10. 群唱 3D 化、三维歌词缺失动画补全与绘光排版修复专项计划书

> **适用范围**：`apps/route-a-webspatial/src/spatial/` 与 `src/components/visualizer/` 联动渲染链路  
> **核心目标**：  
> 1. **群唱 (`cappella`) 原味 3D 化**：1:1 参照 2D 版聊天室编排与微交互，重塑为**偏深色黑色系、高通透磨砂半透明聊天框**的空间立体对唱舞台；  
> 2. **三维化遗漏动画全量找回**：打通 3D 舞台漏调 `applyVisualizerTuning()` 与单句硬切覆盖两大底层断链，参照 2D 原版逐项补齐 **心象 (`cadenza`)、云阶 (`partita`)、流光 (`classic`)、倾诉 (`tilt`)** 及关联样式在三维化后丢失的过渡、柔焦、辉光、错位与漂浮动画；  
> 3. **绘光 (`lumiere`) 歌词排版根治**：彻底修复英文歌词被拆成单个字母乱飞、超 44 字符硬截断、`fitScale` 漏乘导致字叠字、空格词距失效及长句不折行重叠五大问题。  
> **UI 铁律**：**零新增多余按钮**，全部复用现有样式切换器与各样式原有 `Tuning` 配置项。

---

## 一、 全局底层根因诊断（为什么三维化后「很多歌词动画都没了」）

通过对 `src/spatial/` 全部 3D 舞台与 `src/components/visualizer/` 2D 源码的逐行比对，定位出导致大量歌词动效消失的 **4 个全局共性根因**：

### 1.1 根因一：3D 链路漏调 `applyVisualizerTuning()`，所有样式个性化动效参数 100% 落空
* **代码位置**：
  * 2D 正常链路：[VisualizerRenderer.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/components/visualizer/VisualizerRenderer.tsx#L41) 在渲染前调用 `applyVisualizerTuning(shownMode, sharedProps, props.visualizerTunings)`，将 `visualizerTunings` 拆包注入为 `classicTuning`、`partitaTuning`、`tiltTuning`、`cappellaTuning`、`cadenzaTuning`、`lumiereTuning` 等独立字段。
  * 3D 断链位置：[useVisualizerRendererModel.ts](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/components/visualizer/useVisualizerRendererModel.ts#L152-L195) 仅输出打包态 `visualizerTunings`，而 [App.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/App.tsx#L2902-L2903) → [PicoSpatialHost.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/PicoSpatialHost.tsx#L72-L73) → [SpatialXrTheatre.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialXrTheatre.tsx#L400-L440) 全程未调用 `applyVisualizerTuning()`！
* **直接后果**：所有 `Spatial*Stage` 读取到的 `*Tuning` 永远是 `undefined`（被迫回退静态默认值），用户在 2D 设置中调节的呼吸浮动倍率、旋转开关、阶梯错位、防重叠、光晕强度、群唱头像/表情源等在 3D 下全部失效。

### 1.2 根因二：单句对象池「瞬切覆盖」抹杀了 2D `<AnimatePresence>` 的旧句离场叠化动画
* **代码位置**：[SpatialClassicStage.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialClassicStage.tsx#L406-L414)、[SpatialPartitaStage.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialPartitaStage.tsx#L443-L451)、[SpatialTiltStage.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialTiltStage.tsx#L639-L642)
* **直接后果**：
  * 在 2D 版中，`AnimatePresence mode="popLayout"` 会让唱完的上一句保留在舞台上执行 **`0.16s ~ 0.45s` 的离场动画**（`流光/云阶` 膨胀至 `scale: 1.1` 并化作 `blur(20px)` 柔光雾散开，`倾诉` 向上轻移 `y: -16px` 渐隐），同时新句从柔焦中凝聚浮现，形成极具生命力的空间呼吸叠化。
  * 现有 3D 舞台只有一个绑定当前 `activeLine` 的单句对象池——**切句瞬间上一句在 `0ms` 内直接被清零覆盖为新句的 `waiting (opacity = 0)`**，造成句与句之间生硬的「断电式瞬灭」。

### 1.3 根因三：DOM 混合渲染模式掉入巨幕兜底后丢失全部 DOM 歌词与特效层
* **代码位置**：[SpatialFoliaStageScreen.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialFoliaStageScreen.tsx#L19-L25) & [#L246-L260](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialFoliaStageScreen.tsx#L246-L260)
* **直接后果**：
  * **`心象 (cadenza)` 100% 空白**：2D 版 [VisualizerCadenza.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/components/visualizer/cadenza/VisualizerCadenza.tsx#L398-L475) 的所有词块和辉光均绘制在 DOM `overlayRef`（[cadenzaOverlayNodes.ts](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/components/visualizer/cadenza/cadenzaOverlayNodes.ts)），`<canvas>` 仅画副歌圆环；巨幕只抓取 `<canvas>` 且未将其列入 `DOM_TEXT_MODES`，导致 **3D 下心象模式连一个字都没有**！
  * **`群唱 (cappella)` 特效全毁**：落入 `DOM_TEXT_MODES` 后被 `ctx.fillText` 降级成 4 行死板的平面居中字，气泡、头像、打字动画、表情贴纸全部丢失。

### 1.4 根因四：顶部 TTML 和声/背景人声动画层 (`VisualizerHarmonyOverlay`) 未接入 3D
* **代码位置**：2D [VisualizerRenderer.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/components/visualizer/VisualizerRenderer.tsx#L89-L102) 挂载了共享顶部和声逐字扫光层，而 `SpatialXrTheatre.tsx` 完全缺失对应 3D 组件。

```mermaid
flowchart TD
    Model["useVisualizerRendererModel"] --> Tune["applyVisualizerTuning(mode, props, visualizerTunings)\n修复所有 3D 舞台 Tuning 参数断链"]
    Tune --> Router{"SpatialXrTheatre 舞台分发"}

    Router -->|"cappella (新建)"| Cap["SpatialCappellaStage\n深黑半透磨砂气泡 + 20槽位弹簧聊天流"]
    Router -->|"cadenza (新建)"| Cad["SpatialCadenzaStage\nPretext 词云场 + 10Hz脉动 + 径向漂散"]
    Router -->|"partita / classic (升级)"| GlowPool["A/B 双句乒乓叠化池 + SpatialGlowWordPool3D\n补齐退场化雾、垂直跳变、L线霓虹辉光、3D翻转"]
    Router -->|"tilt (升级)"| Tilt["SpatialTiltStage 双句槽\n补齐上浮退场 + 逐字柔焦入场 + 脉冲聚光微晕"]
    Router -->|"lumiere (排版重构)"| Lum["SpatialLumiereStage\n英文整词原子化 + Pretext双行折行 + fitScale闭环零重叠"]
    Router -->|"monet / claddagh (补全)"| Others["补齐漂浮装饰图标 / 切歌入场序列 / 圆环偏移"]

    Cap & Cad & GlowPool & Tilt & Lum & Others --> Harmony["SpatialHarmonyOverlay3D (新建)\n顶部 TTML 背景人声/和声逐字流光层"]
```

---

## 二、 专项一：「群唱 (`cappella`)」深黑半透聊天框 3D 化方案

新建 **`src/spatial/SpatialCappellaStage.tsx`**，并将其加入 [usePicoSpatialStore.ts](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/usePicoSpatialStore.ts#L8-L18) 的 `NATIVE_SPATIAL_3D_MODES`（进入 3D 时自动卸载后台 2D DOM，彻底移出 `SpatialFoliaStageScreen` 的 `DOM_TEXT_MODES`）。

### 2.1 聊天框配色重构：偏深色黑色系 + 高通透半透明磨砂质感

2D 原版 [getBubbleColors](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/components/visualizer/cappella/cappellaMessageLayout.ts#L152-L169) 使用高不透明度实心主题色（右侧 `alpha = 0.94` 亮色底配深色字，左侧 `alpha = 1.0` 实心底），在 360° 深空 VR 背景下会形成刺眼色块。3D 版定制 **`CappellaDarkGlassShader`（SDF 圆角黑曜石半透着色器）**：

| 视觉要素 | 左侧气泡（群唱/他方声部） | 右侧气泡（主唱/己方声部） | 设计说明 |
| --- | --- | --- | --- |
| **气泡底色** | `mix(#080a0f, theme.secondaryColor, 0.06 + avatarTone * 0.08)` | `mix(#0a0c12, theme.accentColor, 0.14)` | 纯正深色黑系基底，仅透出极克制的声部冷暖微调 |
| **背景不透明度** | 正唱 **`0.44`** / 已唱 **`0.36`** | 正唱 **`0.52`** / 已唱 **`0.42`** | 半透明通透感，后方星空粒子与环境光晕可自然透出 |
| **边缘玻璃描边** | `1px` `rgba(255, 255, 255, 0.14)` | `1px` `mix(#ffffff, theme.accentColor, 0.55)` @ `alpha 0.28` | 菲涅尔微亮细边勾勒轮廓，暗场中黑框依然边界分明 |
| **气泡正文颜色** | `mix(#e2e8f0, theme.primaryColor, 0.35)` | `#f8fafc`（高对比清透亮白） | 修正 2D 右气泡深色字逻辑，确保深黑半透底上字迹锐利 |
| **不对称对话尾角** | 左上/右上/右下圆角 `24px`，**左下尾角 `6px`** | 左上/右上/左下圆角 `24px`，**右下尾角 `6px`** | 1:1 还原 2D `rounded-3xl` + `rounded-bl-md / br-md` 聊天气泡造型 |
| **正唱悬浮柔影** | 背面暗场柔影 + 微弱声部色晕 | 主题色柔和环境背光（`alpha 0.20`） | 凸显当前正在发声的气泡焦点 |

> [!TIP]
> 气泡框采用独立 SDF 矢量着色器面板绘制（非烘焙进文字贴图），因此在气泡「边打字边横向扩宽」的 `0.2s` 连续变形过程中，圆角与 `1px` 玻璃描边始终保持像素级完美几何锐度，绝无贴图拉伸畸变！

### 2.2 空间三维构图与 2D 全套微动画 1:1 还原清单

1. **立体微环抱聊天流舞台（固定 `20` 槽位对象池）**：
   * 舞台基准置于舒适视距 `Z = -2.40m`（可视面板宽约 `1.85m`，上下预留顶部安全区与底部播控栏净空，复用 [getVisibleMessages](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/components/visualizer/cappella/cappellaMessageLayout.ts#L70-L126) 动态高度裁剪算子）；
   * 左右两侧消息列呈轻微环抱夹角（左列内倾 `+5°`，右列内倾 `-5°`）；
   * **空间 Z 轴焦点分层**：正唱激活消息（`isActive`）除触发二阶弹簧放大 `activeScale`（`calm: 1.07 / normal: 1.12 / chaotic: 1.18`）外，向前真实浮出 **`+6.5cm` (`Z = -2.335m`)**；唱完转为 `passed` 后平滑退回 `Z = -2.40m` 并缩至 `passedScale (0.88~0.96)`；首条歌名标题气泡（`kind: 'title'`）稳驻消息流顶端。
2. **完整复刻 2D 群唱 7 项标志性动画**：
   * **多歌手确定性对话编排**：直接复用 [buildCappellaMessages](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/components/visualizer/cappella/cappellaMessages.ts#L36) 与 [cappellaMessageSenders.ts](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/components/visualizer/cappella/cappellaMessageSenders.ts)（识别 TTML 对唱角色、短句同人连发、`calm/normal/chaotic` 翻转节奏）。
   * **新消息上浮弹入 & 历史列表弹簧顺移 & 顶部淡出**：每条消息绑定独立二阶弹簧（对齐 `avatarSpring: stiffness 340, damping 28`），新气泡从下方 `-rowEnterY` 及微后方 `-4cm` 柔和弹入，上方全部历史气泡丝滑向上推挤；滚出可视区顶部的旧消息执行 `rowExitY + rowExitScale` 渐隐离场。
   * **`0.2s` 宽度前瞻动态生长气泡**：直接调用 [getOrBuildBubbleMetrics](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/components/visualizer/cappella/cappellaBubbleMetrics.ts)（`@chenglou/pretext` 预计算字符级尺寸表 + `CAPPELLA_WIDTH_LOOKAHEAD_SECONDS = 0.2s`），气泡外框提前 `0.2s` 平滑横向扩展，随后字符浮现，杜绝换行瞬间掉字。
   * **逐字按音长柔和渐显 (`cappella-char-fade`)**：复用 [cappellaReveal.ts](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/components/visualizer/cappella/cappellaReveal.ts) 的 `revealTimes` 与 `fadeDurationsMs`，在 3D 气泡文字层实现逐字素独立淡入曲线。
   * **正唱气泡 `105°` 斜向流光扫掠 (`CappellaBubbleGlow`)**：在 `CappellaDarkGlassShader` 内置 `105°` 斜向柔白微光扫掠带，仅在 `isActive` 气泡表面按 `glowDuration (1.35s ~ 2.2s)` 循环流淌（右气泡光强 `glowRightAlpha`，左气泡 `glowLeftAlpha`）。
   * **四源歌手圆形头像 (`CappellaAvatar`) 联动缩放**：完整支持 `builtin`（内置头像集）、`cover`（专辑封面 `3×3` 九宫格 UV 裁切）、`color`（主题双色渐变）、`custom`（自定义头像包）；头像与气泡组严格以左下角（左消息）或右下角（右消息）为共同缩放原点，激活放大与恢复时头像绝不跳位。
   * **表情贴纸摇摆 (`cappella-emo-wiggle`) 与唱毕时间戳 (`m:ss`)**：间奏 `......` 与随机情绪回复渲染圆角贴纸网格（支持 `emoActiveSize -> emoInactiveSize` 缩放与 `1.9s` 周期 `±1.6°` 持续轻摇）；当句末最后一字淡入完成（`now >= timestampReadyTime`）时，气泡外侧底角平滑上浮浮现 `0:00` 时间戳（`opacity: 0.62`）。
   * **底部 3D 副字幕挂载**：底部挂载 `SpatialSubtitleOverlay3D` 展示翻译与下一句提示。

---

## 三、 专项二：三维化后省略/丢失的 2D 歌词动画全量补全方案

### 3.1 各模式缺失动画全景对照表

| 样式 | 当前 3D 现状缺陷 | 对比 2D 原版丢失的动画明细 | 3D 补全核心手段 |
| --- | --- | --- | --- |
| **心象 (`cadenza`)** | **完全空白无歌词**（DOM 层被巨幕丢弃） | 1. Pretext 碰撞词云 + Hero 核心词 `1.46x+` 放大居中<br>2. 整行预入场与 `linePassHold` 膨胀柔焦退场<br>3. `waiting → active → passed` 跃迁与 `10Hz` 正唱高频脉动<br>4. 音频能量驱动的全场浮动 + 单词独立微漂浮<br>5. 唱过词 `5s` 径向旋转飘散 + 逐字母扫光 + 副歌涟漪 | 新建 **`SpatialCadenzaStage.tsx`**，100% 接入 `cadenzaPreparedState` 与 `cadenzaEnvelopes` 并赋予三层 Z 景深 |
| **云阶 (`partita`)** | 单池瞬切、引导线寡淡无光、无入场对焦 | 1. 切句时旧句 `scale→1.08 + blur→16px` 化雾退场叠化<br>2. 新句整行 `blur(10px→0)` 光学对焦入场<br>3. L 型横纵引导线的 `0 0 10px activeColor` 霓虹外发光<br>4. 阶梯待唱态三维侧后纵深滑入与多列遍历<br>5. 单字词持续高光至 `0.9` 词长后的柔和余晖 | 升级 **`SpatialPartitaStage.tsx`**：A/B 双句叠化池 + 软辉光引导线纹理 + 容器柔焦通道 + 阶梯 3D 偏航推进 |
| **流光 (`classic`)** | 单池瞬切、全钉死同一高度、缺 3D 翻转 | 1. 切句时旧句膨胀 `1.1x + blur(20px)` 柔焦散开退场<br>2. 行级 `alignItems (start/center/end)` 高中低错落跳变<br>3. `chaotic` 词级 `alignSelf` 垂直跳脱与 `perspective` 3D 迎面翻飞<br>4. 长英文词 `charDuration * 6` 宽幅多字素流光拖尾<br>5. 回拖进度条时副歌涟漪不重触发 | 升级 **`SpatialClassicStage.tsx`** & **`SpatialGlowWord3D.tsx`**：A/B 双句池 + 舞台垂直落点 + 3D 微俯仰回正 + 多峰流光积分 |
| **倾诉 (`tilt`)** | 句末 1 帧硬切熄灭、柔焦与辉光被写死为 0 | 1. 句末与分段 `0.45s` 向上飘升渐隐（`y: -16px, scale: 0.95`）<br>2. 逐字显现柔焦渐清（`uBlurPx` 被硬编码为 `0`）<br>3. 逐字唱到脉冲放大时的聚光微晕与余晖（`uGlowStrength` 被写死为 `0`）<br>4. 双语/英文长句超 `72` 字素截断 | 升级 **`SpatialTiltStage.tsx`**：A/B 双句退场槽（每槽 96 字素）+ 解锁逐字入场柔焦与脉冲辉光 + 斜体行近身微呼吸 |
| **莫奈 / 回环** | 缺装饰粒子与切歌序列；圆环偏移失效 | 1. `莫奈` 缺 `MonetFloatingDecor` 主题图标漂浮、切歌海报头交错滑入、`chaotic` 封面慢摇摆、副歌椭圆柔光<br>2. `回环` 读取了 `positionX/Y` 但未生效、缺入场柔焦展开 | 顺带补齐 `SpatialMonetStage.tsx` 与 `SpatialCladdaghStage.tsx` 对应动效 |

### 3.2 四大重点模式详细技术规格

#### 1) 心象 (`cadenza`) —— 新建 `SpatialCadenzaStage.tsx`
* **布局与时间轴 100% 同源**：直接调用 [buildPreparedState](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/components/visualizer/cadenza/cadenzaPreparedState.ts)（复用 `@chenglou/pretext` 分片与 [cadenzaPlacements.ts](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/components/visualizer/cadenza/cadenzaPlacements.ts) 的 Hero 核心强调词评分及椭圆螺旋碰撞避让）与 [cadenzaEnvelopes.ts](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/components/visualizer/cadenza/cadenzaEnvelopes.ts)。
* **A/B 双句固定词块池（每池 `48` 词槽，切句零卡顿）**：
  * **整行呼吸包络**：由 `getClassicLineEnvelope(time, line, lineTiming)` 实时驱动整句组的 `opacity`、`scale (0.9 → 1.0 → 1.1)` 与 `lineBlurPx (10 → 0 → 20)`，并叠加 `verticalLift = sin(time * 2.3) * (3 + motionEnergy * 8)`；
  * **三维景深状态机**：
    * `waiting`：潜伏于远景层 `Z = -2.62m`，`scale * 0.5`、`rotate + 20°`、`blur = 10px`；
    * `active`：按阻尼系数 `1 - exp(-11 * dt)` 跃迁至主焦点层 `Z = -2.38m`（**`emphasis > 1` 的 Hero 核心强调词额外前突至 `Z = -2.28m`**），放大 `1.3x` 并叠加 `10Hz` 正唱微脉动 `1 + sin(time * 10 + word.startTime * 5) * 0.04 * motionAmount`；
    * `passed`：由 `getClassicPassedDrift`（5 秒缓动）驱动每个词沿径向向外缓慢旋转飘散（`passedDriftX / passedDriftY / passedRotate`）并微退至 `Z = -2.48m`；
  * **音频能量局部悬浮 + 逐字扫光 + 副歌圆环涟漪**：完整叠加每词独立相位 `localFloatX / localFloatY`，长英文词走 `getClassicCharGlow` 多字素流光扫掠，副歌激活词触发扩散圆环网格。

#### 2) 云阶 (`partita`) —— 升级 `SpatialPartitaStage.tsx`
* **A/B 双句乒乓过渡**：将单句池扩展为 `ActiveDeck + ExitingDeck` 双缓冲。切句瞬间，原 `ActiveDeck` 冻结歌词绑定转为 `ExitingDeck`，在 `0.16s (fast) / 0.30s (normal)` 内将整组放大至 `1.04 ~ 1.10`、驱动所有词块 `uBlurPx` 推向 `8.5px`（最大柔焦）同时 `opacity → 0`；新句同步在 `ActiveDeck` 从 `scale 0.90 + blur 8.5px` 凝聚入场。
* **L 型发光引导线升级**：生成一张 `64×64` **双层高斯软辉光线段贴图**（中心 `2px` 锐利亮芯 + 外围 `10px` 柔和光晕），替代原先无光晕的纯色细片；`active` 态绽放 `activeColor` 霓虹呼吸光晕，`passed` 态柔和褪为 `22%` 银白细线。
* **三维阶梯空间感强化与多列支持**：遍历 `sequentialLayout.columns` 全列（不再硬取 `columns[0]`）；阶梯在 `waiting` 态除了水平错开 `±40px`，还在 Z 轴后退 `-14cm` 并带 `±8°` 空间偏航角（`rotY`），激活瞬间随弹簧（`stiffness: 200, damping: 20`）立体滑入踏板位并回正。

#### 3) 流光 (`classic`) —— 升级 `SpatialClassicStage.tsx` & `SpatialGlowWord3D.tsx`
* **共用 A/B 双句乒乓叠化**：通过向 `SpatialGlowWordPool3D` 增加 `lineBlurPxRef` 并实例化双缓冲槽，完美复现 2D 流光切句时「旧句化雾散开、新句凝光浮现」的标志性过渡。
* **找回舞台高/中/低位垂直跳变与词级跳脱**：
  * 按 2D 同源行种子 `alignOptions[Math.floor((seed * 2) % 3)]`（`calm` 锁定居中）在安全视场内动态偏置整句基准高度（`+0.16m / 0m / -0.14m`，严格避开底部副字幕）；
  * 在 `chaotic` 强度下恢复 `30%` 词块的 `alignSelf: flex-start / flex-end` 垂直错落偏移；
  * 在 `waiting → active` 弹簧跃进（Z 轴从 `-16cm` 跃至 `+8cm`）过程中，为词块注入与偏移方向耦合的轻柔 3D 迎面翻转角（`rotX / rotY` 从 `±14°` 弹簧回正至 `0°`，复刻 2D `perspective: 500~1000px` 空间张力）。
* **校准 `SpatialGlowWordPool3D` 辉光曲线与涟漪重触发**：
  * 多字素英文词扫光生命周期对齐 2D [wordGlow.ts](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/components/visualizer/wordGlow.ts#L138) 的 `charDuration * 6` 宽幅流光接力；单字 CJK 高光维持至 `0.9` 词长后再进入 `0.9s` 二次方柔和余晖衰减；
  * 当用户回拖进度条使词块从 `passed` 重回 `waiting / active` 时，重置 `rippleAge` 确保副歌涟漪每次重唱都能准确绽放。

#### 4) 倾诉 (`tilt`) —— 升级 `SpatialTiltStage.tsx`
* **告别 1 帧硬切：双句槽 `0.45s` 飘升消散退场**：设立 A/B 双句字槽池（每槽扩容至 `96` 字素）。当切句或 `now > lineEnd` 时，旧句进入 `0.45s` 缓动退场态：各分段沿 Y 轴向上轻柔飘升 `+16px`（斜体行微缩至 `0.95`），同时 `uBlurPx` 从 `0` 柔和散焦至 `5.5px`、`uOpacity` 归零。
* **解锁逐字柔焦显现与脉冲聚光微晕**：
  * 废除第 746–747 行写死的 `uBlurPx = 0; uGlowStrength = 0`；
  * **逐字入场**：`charReveal (0 → 1)` 期间驱动 `uBlurPx = (1 - charReveal) * 4.2`，让每个字像从暗处呼吸对焦般浮现；
  * **逐字唱到脉冲**：在 `pulse = getCharPulseIntensity(now, timing)` 驱动字形放大 `+15%~18%` 并向前突进 `+3.5cm` 的同时，同步驱动 `uGlowStrength = pulse * (isTilt ? 0.58 : 0.42)`、`uGlowRadiusPx = 22`，唱完保留柔润余晖；斜体强调段（`isTilt`）前移至 `+10cm` 近身层并叠加微幅慢呼吸浮动。

---

## 四、 专项三：「绘光 (`lumiere`)」英文分词拆字母与字间重叠根治方案

### 4.1 现状四大排版 Bug 深度复盘

对 [SpatialLumiereStage.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialLumiereStage.tsx#L778-L934) 与 2D 原版 `src/components/visualizer/lumiere/text/` 进行逐行比对后，确认全部问题由以下 **4 处具体代码缺陷**叠加导致：

1. **缺陷 1：无视英文单词完整性，强拆单字母独立飞行 + 44 字符硬截断**
   * **位置**：[SpatialLumiereStage.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialLumiereStage.tsx#L778-L890)
   * **原因**：直接对整行执行 `splitLyricGraphemes(line.fullText)` 并截断 `Math.min(44, fullGraphemes.length)`，把英文单词（如 `"believing"`）拆成 9 个独立 `mesh`，每个字母赋予随机散落偏移、随机旋转与不同起飞时间——英文歌词满屏碎字母乱飞且超过 44 字母后半句直接丢失！
2. **缺陷 2（字叠字头号元凶）：`measureWordAwareOffsets` 算出的 `fitScale` 只缩坐标、漏缩字形 `mesh.scale`！**
   * **位置**：[#L917-L929](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialLumiereStage.tsx#L917-L929) vs [#L1295-L1298](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialLumiereStage.tsx#L1295-L1298) & [#L1401-L1403](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialLumiereStage.tsx#L1401-L1403)
   * **原因**：当一句总宽 `rawTotal` 超过 `2.12m`（邻句 `1.36m`）时，第 917 行算出 `fitScale = maxSpanM / rawTotal`（英文句常为 `0.45 ~ 0.70`），并用 `fitScale` 把所有字心间距 `offsets` 压窄了；**但返回值直接丢弃了 `fitScale`**！渲染时 `mesh.scale` 仍按 `1.0x` 原尺寸画字牌——坐标挤成了 `0.5x`，字还是 `1.0x` 大，必然字字相叠！
3. **缺陷 3：空格边界判断逻辑写反，英文词间距 `interWordGapM` 永远无法触发**
   * **位置**：[#L906-L911](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialLumiereStage.tsx#L906-L911)
   * **原因**：`segmentWords` 切出的两个英文词之间必夹着空白 token `" "`。第 909 行写的是 `if (g.char.trim().length === 0 || nextG.char.trim().length === 0) return intraCharGapM * 0.5;`，导致「词尾字母 → 空格」和「空格 → 下一词首字母」全部命中 `1.2px` 极窄字内距，第 910 行的 `interWordGapM (14.5px)` 在带空格的英文歌里 **100% 永远走不到**！叠加重点词 `1.45x` 放大后相邻英文词直接撞在一起。
4. **缺陷 4：缺失 2D `lineWrap.ts` 双行均衡折行与竖排拉丁词保护**
   * **位置**：[#L1219-L1238](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialLumiereStage.tsx#L1219-L1238) & [#L1453-L1454](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialLumiereStage.tsx#L1453-L1454)
   * **原因**：2D 版 [lineWrap.ts](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/components/visualizer/lumiere/text/lineWrap.ts#L207-L264) 以单词为 `break: 'never'` 原子盒，单行缩至 `0.8x` 仍超宽时自动均衡折成 2 行；3D 版强压单行，且在 `vertical` 竖排镜头下把不旋转的英文字母硬塞进 `1.04m / N` 的窄缝导致上下叠压，退场时又跳回横排 `heroOffsetsM` 引发错位。

### 4.2 根治架构：「语义运动单元 (`LumiereMotionToken`)」+ Pretext 双行零重叠排版引擎

```mermaid
flowchart LR
    Line["歌词行 Line"] --> Seg["segmentLyricWords(line)\n尊重手动分词 / icu-folia / Intl.Segmenter"]
    Seg --> Sticky["粘性标点归并 (unitsOf)\nDon't / it's / 尾随标点与词保持一体"]
    Sticky --> Tokenize{"脚本类型分流"}

    Tokenize -->|"英文 / 拉丁 / 数字词"| WordToken["整词原子 LumiereMotionToken\n整词单张光栅保留原生 Kerning\n整词一起散落 -> 旋飞落位 -> 飘散\n词内 uSweepCenterU 逐字母受光流淌"]
    Tokenize -->|"中日韩 (CJK)"| CjkToken["单字 LumiereMotionToken\n单字光栅，共享所属语义词的\nwordScale 字号节奏与 wordJag 错落"]

    WordToken & CjkToken --> Wrap["Pretext 双行均衡零重叠排版\n1. 真实墨迹宽 + 脉动安全余量\n2. 超宽 (<0.8x) 按词边界均衡折 2 行\n3. fitScale 严格同步注入坐标与 mesh.scale"]
```

1. **英文整词原子化，彻底告别拆单字母与 44 字截断**：
   * 统一调用 [segmentLyricWords](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/utils/lyrics/wordSegmentation.ts#L106) 并执行同 2D `lineWrap.ts` `unitsOf` 的粘性标点合并（撇号与紧邻标点如 `Don't`、`world,` 与单词合为一个原子单元）：
     * **拉丁/英文/数字单元**（含纯拉丁词及带撇号缩写）：**整个单词作为一个 `LumiereMotionToken`**，一次性整词光栅化（`rasterCache.getSingleLine({ text: unitText, ... })`），100% 保留浏览器原生英文连字与字距微调（Kerning）；整词在空间中作为一个完整词牌漂浮、沿贝塞尔曲线旋飞入位、唱后整词随烟尘上浮，**绝不拆成散碎单字母**！
     * **整词内部的细腻逐字母点亮**：利用 `SpatialSingleLineRaster.graphemeCenterU` 与该词关联的 `GraphemeTiming[]`，在 `SpatialTextMaterial` 中驱动平滑左→右受光进度（扩展 `uLitProgress` 或连续 `uSweepCenterU` 宽带包络），让长英文单词在保持整词严整不散架的同时，依然拥有光束从词首流淌点亮至词尾的高级光学质感！
     * **中日韩（CJK）单元**：每个汉字/假名仍作为独立 `LumiereMotionToken` 飞行聚拢，但严格继承 `segmentWords` 赋予所属语义词的 `wordScale`（重点实词 `1.30x`、虚词 `0.68x`）与 `wordJag` 上下错落。
     * **对象池容量升级**：`MAX_TOKEN_POOL = 128`。一句 20 个单词（110+ 个字母）的英文长句仅消耗 20 个槽位，主句 + 上一句 + 下一句三句同屏零截断！

2. **数学级零重叠排版与智能双行折行**：
   * **精确宽度与真实词距**：
     * 每个非空白 Token 的物理排版占宽定义为：$W_i = \text{raster}_i.\text{textWidthPx} \times \text{STAGE\_PX\_TO\_METER} \times \text{wordScale}_i \times 1.05$（预留 `5%` 的正唱 `singPulse` 呼吸膨胀安全余量）；
     * 空白段不再渲染网格，而是转化为两侧 Token 之间的**显式词间安全间距**：英文词间基准间距 $G_{\text{word}} = \max(0.36, 0.28 \times \frac{s_L + s_R}{2}) \times \text{fontPx} \times \text{STAGE\_PX\_TO\_METER}$；CJK 同词内字距 $0.04 \times \text{fontPx}$，CJK 跨词距 $0.14 \times \text{fontPx}$。
   * **对齐 2D `lineWrap.ts` 的双行均衡折行（`SINGLE_MIN_FIT = 0.80`, `MAX_LINES = 2`）**：
     * 若单行总宽 $W_{\text{total}} \le W_{\text{max}}$（主句 `2.16m`，邻句 `1.42m`）：单行居中排布，`fitScale = 1.0`；
     * 若单行缩至 `0.80x` 内可容纳（$W_{\text{total}} \times 0.80 \le W_{\text{max}}$）：保持单行，`fitScale = W_{\text{max}} / W_{\text{total}}$；
     * 若更长（$W_{\text{total}} \times 0.80 > W_{\text{max}}$）：以单词 Token 为不可拆原子（**绝不在英文单词中间断行**），寻找使上下两行宽度最接近均衡点 $\frac{1}{2}W_{\text{total}}$ 的词界断为 **2 行**，行心距 `rowPitchM = 1.58 * fontPx * STAGE_PX_TO_METER * fitScale`，若折两行后较宽行仍超 $W_{\text{max}}$，再取 $fitScale = \min(1, W_{\text{max}} / \max(W_{\text{row0}}, W_{\text{row1}}))$。
   * **`fitScale` 全链路严格闭环**：将 `heroFitScale` 与 `neighborFitScale` 存入 `PreparedLumiereLine`，在 `useFrame` 更新主句、待唱句、退场句三处的 `mesh.scale` 时**统一乘入对应 `fitScale`**，保证坐标缩放比与字形缩放比恒等（$1:1$），从几何上彻底消灭重叠！

3. **竖排镜头 (`vertical`) 的中英自适应保护与退场无缝衔接**：
   * 当镜头 `typography === 'vertical'` 时：
     * **含多字母英文词的句子**：自动切换为**保持单词水平的双行/阶梯错落横排**（绝不将水平英文长词硬塞进窄竖列造成上下叠字）；
     * **纯 CJK 句子**：执行古典竖排，每个字的纵向步进严格按该字真实缩放高度 $H_i = \text{fontPx} \times \text{wordScale}_i \times 1.12 \times \text{STAGE\_PX\_TO\_METER}$ 逐字累加（超安全高度 `0.98m` 时自动按右起双列折列，列距 `1.62 * fontPx`）；
   * 每个 `PreparedLumiereLine` 实时记录当前句实际渲染的最终槽位局部坐标 `(lastTargetX, lastTargetY)`，切入 `prevPrep` 退场时直接从真实落点无缝滑出漂散，消除横竖切换瞬移。

4. **补回 2D 绘光追字柔光雾斑 (`spot`)**：
   * 在正唱主句背后增加一枚沿当前唱到 Token 轨迹时间平滑游走（`0.3s` 窗口均值滤波）的大尺寸暖金柔光雾斑精灵，抹平词间停顿并增强丁达尔受光层次。

---

## 五、 分阶段实施路线图与涉及文件清单

| 阶段 | 核心任务 | 涉及新增 / 修改文件 | 优先级 |
| --- | --- | --- | --- |
| **Phase 1：全局 Tuning 打通与双句叠化底座** | 1. 在 `SpatialXrTheatre.tsx` 接入 `applyVisualizerTuning()` 打通全样式配置<br>2. 扩展 `SpatialGlowWord3D.tsx` 支持 `lineBlurPxRef`、校准 `wordGlow.ts` 流光积分包络与涟漪重触发<br>3. 新建 `SpatialHarmonyOverlay3D.tsx` 补齐顶部 TTML 和声逐字扫光 | [SpatialXrTheatre.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialXrTheatre.tsx)<br>[SpatialGlowWord3D.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialGlowWord3D.tsx)<br>`src/spatial/SpatialHarmonyOverlay3D.tsx` (新) | **P0** |
| **Phase 2：绘光 (`lumiere`) 中英分词与零重叠重构** | 实现 `LumiereMotionToken`（英文整词原子化 + 词内逐字母受光扫掠 + CJK 单字聚词）、Pretext 双行均衡折行、`fitScale` 坐标/字形严格闭环、竖排中英自适应与追字柔光斑 | [SpatialLumiereStage.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialLumiereStage.tsx)<br>[spatialLyricRaster.ts](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/spatialLyricRaster.ts) | **P0** |
| **Phase 3：群唱 (`cappella`) 深黑半透聊天框 3D 化** | 新建 `SpatialCappellaStage.tsx`：实现 `CappellaDarkGlassShader` 曜石黑半透磨砂气泡（含不对称尾角与 `105°` 斜向扫光）、`0.2s` 前瞻生长、逐字淡入、四源圆形头像、摇摆表情包与唱毕时间戳；注册进 `NATIVE_SPATIAL_3D_MODES` | `src/spatial/SpatialCappellaStage.tsx` (新)<br>[usePicoSpatialStore.ts](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/usePicoSpatialStore.ts)<br>[SpatialFoliaStageScreen.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialFoliaStageScreen.tsx) | **P0** |
| **Phase 4：心象 / 云阶 / 流光 / 倾诉 缺失动画全量回归** | 1. 新建 `SpatialCadenzaStage.tsx` 完整还原 2D 心象词云与 7 层动态包络<br>2. `SpatialPartitaStage.tsx` 实装 A/B 双句化雾退场、软辉光 L 引导线与 3D 阶梯滑入<br>3. `SpatialClassicStage.tsx` 实装 A/B 双句叠化、舞台高/中/低跳变与 3D 迎面翻转<br>4. `SpatialTiltStage.tsx` 实装双句 `0.45s` 上浮退场、逐字入场柔焦与脉冲聚光微晕<br>5. 顺带补齐 `SpatialMonetStage` 漂浮装饰图标/入场序列与 `SpatialCladdaghStage` 偏移生效 | `src/spatial/SpatialCadenzaStage.tsx` (新)<br>[SpatialPartitaStage.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialPartitaStage.tsx)<br>[SpatialClassicStage.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialClassicStage.tsx)<br>[SpatialTiltStage.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialTiltStage.tsx)<br>[SpatialMonetStage.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialMonetStage.tsx)<br>[SpatialCladdaghStage.tsx](file:///F:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialCladdaghStage.tsx) | **P1** |

---

## 六、 验收标准（DoD）

1. **群唱 (`cappella`) 视觉与动效**：
   * 3D 模式下完整呈现左右分列聊天室布局，气泡为**偏深色黑色系半透明磨砂质感**（可清晰透视后方 360° 深空星点，文字高对比清晰可读）；
   * 歌手圆形头像、气泡 `0.2s` 前瞻平滑扩宽、逐字淡入、正唱气泡斜向流光扫掠 + 向前立体浮出 `+6.5cm`、间奏/回复表情贴纸摇摆、句尾 `m:ss` 时间戳浮现 100% 正常工作。
2. **绘光 (`lumiere`) 中英排版**：
   * 播放纯英文、中英混排及超长句歌曲时，**英文单词 100% 保持整词一体运动与排版**（绝不拆成单个字母乱飞，绝无 44 字符截断）；
   * 横排、纵横交错、竖排三种镜头下，任意字号缩放与重点词放大倍率下**词与词、字与字之间 0 重叠挤压**，超长句自动优雅均衡折为两行。
3. **2D 动画回归完整性**：
   * `心象` 完整显示三维动态词云、Hero 核心词放大前突、`10Hz` 脉冲与唱后径向飘散；
   * `云阶 / 流光 / 倾诉` 切句全部具备丝滑的旧句散焦/上浮离场与新句对焦入场叠化（彻底消除 1 帧硬切瞬灭），L 型引导线发光、行位置高低跳变、逐字脉冲微晕及 2D 面板中的所有 `Tuning` 调节项在 3D 下实时生效。
4. **性能红线**：全部新增与升级舞台均采用预分配固定容量对象池 + 空闲帧 `pumpPrewarm` 显存预上传，切句帧 `0` `<mesh>` 创建销毁，TypeScript 编译零报错，PICO Space Pro 真机稳定 `72/90 FPS`。
