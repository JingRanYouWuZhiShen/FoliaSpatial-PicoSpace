# 09. PICO OS 6 / WebXR 空间与 2D 按钮点击触发开发注意事项

> **适用范围**：`apps/route-a-webspatial/src/spatial/*`、`src/components/FloatingPlayerControls.tsx`、`src/components/floating-player/*`、`src/index.css`  
> **背景说明**：记录修复「PC 浏览器可点击、VR 内悬停能使按钮浮起，但扣右手柄扳机键与大拇指+食指捏合均不触发任何点击事件」的核心工程规范，供后续新增 3D 空间控件、2D 浮动控件及 Route B 迁移时严格遵循。

---

## 一、 3D WebXR 空间交互注册表：严禁无条件包裹未传入的拖拽回调

### 1.1 踩坑现象
* 悬停高亮（`onHoverChange`）在 `useFrame` 中每帧正常执行，因此按钮浮起/高亮正常；PC 桌面浏览器直接走 R3F DOM 指针事件并判断原始 Props，因此电脑端点击也正常。
* 一旦进入头显原生 WebXR（`immersive-ar` / `immersive-vr`），所有 3D 按钮无论是**手柄扳机**（`tracked-pointer`）、**眼手协同捏合**（`transient-pointer`）、**裸手关节捏合**还是**近场食指直触**，全部静默失效，且眼动微磁吸完全不生效。

### 1.2 核心规范
* **按需注册回调引用**：在 [SpatialXrInputSystem.tsx](file:///f:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialXrInputSystem.tsx#L122-L152) 的 `SpatialInteractiveMesh` 中，空间输入引擎依赖 `Boolean(target.callbacks.onDrag || target.callbacks.onRayDrag)` 区分「连续拖拽滑块」与「普通点击按钮」。
* **禁止写法**（会导致 `callbacks.onDrag` 恒为 truthy 函数引用，使所有普通按钮在 `selectstart` 时被误判为滑块锁入 `draggingTargetIdRef` 并在 `select` 时直接 `return` 吞掉 `onClick`）：
  ```ts
  // ❌ 错误：即便 onSpatialDrag 为 undefined，注册表收到的 onDrag 依然是非空函数！
  registry.register(id, mesh, {
      onClick: (hit) => callbacksRef.current.onClick?.(hit),
      onDrag: (hit) => callbacksRef.current.onDrag?.(hit),
      onRayDrag: (o, d, phase) => callbacksRef.current.onRayDrag?.(o, d, phase),
  });
  ```
* **正确写法**（仅在对应 Prop 实际存在时才传入包装函数，并将 `hasClick` / `hasDrag` / `hasRayDrag` 纳入 `useEffect` 依赖）：
  ```ts
  // ✅ 正确：未传拖拽回调的普通按钮保持 onDrag / onRayDrag === undefined
  registry.register(id, mesh, {
      onClick: hasClick ? (hit) => callbacksRef.current.onClick?.(hit) : undefined,
      onDrag: hasDrag ? (hit) => callbacksRef.current.onDrag?.(hit) : undefined,
      onRayDrag: hasRayDrag ? (o, d, phase) => callbacksRef.current.onRayDrag?.(o, d, phase) : undefined,
      onHoverChange: hasHover ? (hovered) => callbacksRef.current.onHoverChange?.(hovered) : undefined,
      onPressChange: hasPress ? (pressed) => callbacksRef.current.onPressChange?.(pressed) : undefined,
  });
  ```

---

## 二、 PICO 浏览器 2D 窗口与 `preview-3d`：`mouse` 悬停切 `touch` 按压的双态指针陷阱

### 2.1 PICO OS 6 浏览器底层指针派发机制（实机 CDP 抓包结论）
在 PICO 浏览器（`com.picoxr.browser`）的 2D 窗口或 `preview-3d` 画布中：
1. **射线 / 眼手悬停移动时**：浏览器持续派发 `pointermove`，其 **`pointerType === "mouse"`**（`button: -1, buttons: 0`），触发 CSS `:hover`、`onMouseEnter` 与 R3F `onPointerOver`（使胶囊展开、快捷按钮浮起）。
2. **扣下扳机或双指捏合瞬间**：浏览器会**先派发一条 `pointerType: "mouse"` 的 `pointerout`**，紧接着切换为 **`pointerType === "touch"`** 派发 `pointerdown → touchstart → pointerup → touchend → click`（且新的 `touch` 事件拥有全新的 `pointerId`）。

### 2.2 2D 浮动 UI 必须遵守的防坍缩规则
* **严禁仅凭 `event.pointerType === 'touch'` 判定为无悬停纯触屏设备**：
  * 在 [FloatingPlayerControls.tsx](file:///f:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/components/FloatingPlayerControls.tsx#L281-L299) 中，若在 `pointerdown` 时因收到 `touch` 而将 `isTouchHover` 设为 `true`，会瞬间推翻此前 `mouse` 悬停建立的展开态（`hoverExpands` 与 `hasDwelled` 立即变为 `false`），**在 `pointerup` / `click` 尚未触发前就把刚浮起来的按钮从 DOM 卸载或收起**，导致点击落空。
  * **标准做法**：结合 [picoBrowserDetect.ts](file:///f:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/picoBrowserDetect.ts) 中的 `isXrHeadsetBrowser()` 区分：
    ```ts
    const isPureTouchDevice = event.pointerType === 'touch' && !isXrHeadsetBrowser();
    setIsTouchHover(isPureTouchDevice);
    ```
* **小尺寸悬浮按钮严禁在 XR 浏览器下释放隐式指针捕获**：
  * 如 [TrackTitleNavigator.tsx](file:///f:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/components/floating-player/TrackTitleNavigator.tsx#L94-L106) 中的 `<` / `>` 切歌箭头（宽仅 `24px`），移动端触屏为了支持“滑出取消”常调用 `releasePointerCapture(e.pointerId)`；但在头显中扣扳机或捏合存在 `8~25px` 的自然手部微颤，一旦释放捕获极易滑出小按钮导致不派发 `click`。在 `isXrHeadsetBrowser()` 下必须保留指针捕获。
* **全局开启 `touch-action: manipulation`**：
  * 在 [index.css](file:///f:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/index.css#L48-L54) 的 `@layer base` 中为 `button, a, [role="button"]` 声明 `touch-action: manipulation`，防止扣扳机/捏合期间的微小光标位移被 Chromium Android WebLayer 识别为滚动手势（`pointercancel`）而吞掉合成 `click`。（注意必须放在 `@layer base` 内，避免覆盖 Tailwind v4 `@layer utilities` 中的 `touch-none`）。

### 2.3 R3F 3D 预览画布（`preview-3d`）必须遵守的指针锁规则
* **`onPointerOut` 严禁清空活动按压态**：在 [SpatialXrInputSystem.tsx](file:///f:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialXrInputSystem.tsx#L166-L176) 中，只要 `activePointerIdRef.current !== null`，`onPointerOut` 绝不能将其置空（否则 `mouse -> touch` 切换补发的 `pointerout` 或手部微抖移出网格边缘会直接作废当前按压）。
* **挂载 `window` 级捕获态 `pointerup` / `pointercancel` 兜底**：R3F 的 `<mesh onPointerUp>` 仅在松手瞬间射线仍命中该 3D 网格时才触发。必须在 `onPointerDown` 时注册 `window` 级 `pointerup` 监听（容差在 XR 浏览器/触控下放宽至 `28px`），确保手腕微抖滑出网格边缘松手时仍能可靠触发点击并复位拖拽锁。
* **同步锁止 `OrbitControls` 与真实 DOM 捕获**：
  * R3F 事件中的 `e.target` 是 `THREE.Object3D` 而非 `<canvas>`，调用 `setPointerCapture` 必须针对 `e.nativeEvent.target` 并包裹 `try/catch`；
  * 在 [SpatialXrTheatre.tsx](file:///f:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialXrTheatre.tsx#L506-L512) 中，不能仅依赖 React `useState` 异步更新 `<OrbitControls enabled={!isSpatialDragging} />`，必须同时通过 `orbitControlsRef.current.enabled = !dragging` **在同一事件同步栈内立即冻结相机旋转**。

---

## 三、 原生 WebXR 多模态切换与抗抖动注意事项

1. **`XRSession` 事件回调内严禁直接读取 R3F 默认 `camera` 姿态**
   * R3F `useThree().camera` 仅在 `gl.render()` 执行期间同步头显姿态；在异步触发的 `selectstart` / `select` 事件回调中直接读取它可能拿到初始静态坐标 `[0, 1.55, 0.01]`。
   * **标准做法**：在 `useFrame` 中每帧缓存 `state.camera` 的世界坐标与朝向（`lastHeadOriginRef` / `lastHeadDirRef`），事件回调优先读取 `250ms` 内的新鲜帧缓存，超时则读取 `gl.xr.isPresenting ? gl.xr.getCamera() : camera` 并先调用 `updateMatrixWorld()`（见 [SpatialXrInputSystem.tsx](file:///f:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialXrInputSystem.tsx#L966-L977)）。

2. **手柄与裸手会话中途切换：原生 `select` 抑制标志必须区分输入源类型**
   * 为避免一次裸手捏合同时触发系统原生 `select` 与 `XRHand` 骨骼距离捏合（导致点一次触发两下），需要对原生 `select` 做互斥礼让；
   * **切记**：只能统计**非物理手柄**（`!isPhysicalController(event.inputSource)`）的最近原生 `select` 时间戳（`lastNativeHandSelectAtRef`，滑动窗口 `360ms`），**绝不能因为物理手柄扣过一次扳机就永久关闭 `XRHand` 裸手关节捏合兜底**，否则用户中途放下手柄改用裸手捏合将彻底失灵（见 [SpatialXrInputSystem.tsx](file:///f:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialXrInputSystem.tsx#L1101-L1112) 与 [#L2070-L2148](file:///f:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialXrInputSystem.tsx#L2070-L2148)）。

3. **物理手柄扣扳机的防下沉回溯与 Gamepad 主扳机兜底**
   * **扣扳机手腕容差**：真机食指扣动扳机到底时手腕常有 `2°~4.5°` 自然下沉。应在扳机初段 `[0.12, 0.55)` 启用射线方向低通阻尼稳定，在 `selectstart` 未直接命中时允许回溯该手柄 `120ms` 内刚锁定的悬停目标，并在 `select` 释放时给予 `< 5.0° (0.088 rad)` 的微抖容差。
   * **帧级绑定自愈与 `buttons[0]` 边沿兜底**：在 `useFrame` 入口每帧校验 `syncSessionListener()` 防止 `<Suspense>` 异步挂载错过 `sessionstart`；同时轮询手柄 `gamepad.buttons[0]`（`pressed || value > 0.65`），当底层未在 `130ms` 内派发原生 `select` 时由帧循环直接接管按压与点击生命周期。

4. **Three.js 半透明 HUD 层级：显式向子 `Mesh` 下发 `renderOrder`**
   * Three.js 中在父级 `<group renderOrder={40}>` 上设置 `renderOrder` **不会自动继承给子 `<mesh>`**。所有子 `<mesh>` 默认仍为 `renderOrder = 0`，与远端半透明舞台巨幕（`SpatialFoliaStageScreen`）同级排序时极易出现展开面板被巨幕遮挡。
   * **标准做法**：如 [SpatialFoliaChrome3D.tsx](file:///f:/PicoSpacePro/CyberMusicPlayer/apps/route-a-webspatial/src/spatial/SpatialFoliaChrome3D.tsx#L1031-L1047) 所示，在状态切换时通过 `barRootRef.current.traverse(...)` 显式为所有子 `Mesh` 赋予高于背景巨幕的 `renderOrder`（底栏 `40`、弹出菜单/面板 `46`），且所有隐形碰撞热区材质必须显式声明 `depthWrite={false}`。
