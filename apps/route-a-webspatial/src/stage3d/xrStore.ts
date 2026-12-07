import { createXRStore } from '@react-three/xr';

/**
 * 全局 WebXR 会话控制器 (适配 PICO Space Pro / PICO OS 6 Emulator)
 * 默认开启自然手势追踪 (Pinch)、眼动注视指针 (Gaze) 与 6DoF 手柄射线
 */
export const picoXRStore = createXRStore({
  hand: true,
  gaze: true,
  controller: true,
});
