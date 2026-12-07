/// <reference types="vite/client" />
import 'react';

declare module 'react' {
  interface HTMLAttributes<T> extends AriaAttributes, DOMAttributes<T> {
    /**
     * PICO OS 6 WebSpatial Runtime 空间化属性：
     * 标记该 DOM 容器在 Shared Space 中提升为具有独立 Z 轴深度与空间材质的面板
     */
    'enable-xr'?: boolean | '';
  }
}
