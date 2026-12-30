import type { LyricRenderOverride } from '../../../types';
import { DEFAULT_LYRIC_RENDER_OVERRIDE } from '../../../utils/lyricRenderQuality';

// src/components/visualizer/tessera/types.ts
// 织象 (Tessera)：心象质感 + 零提前浮现 + 无扫光 + AABB 零重叠 3 模式轮换独立歌词样式。

export const TESSERA_LAYOUT_MODES = ['auto', 'swiss-arc', 'cross-axis', 'cloud'] as const;
export type TesseraLayoutMode = (typeof TESSERA_LAYOUT_MODES)[number];

export interface TesseraTuning {
    /** 分辨率与抗锯齿（#929）：默认跟随全局。 */
    render?: LyricRenderOverride;
    /** 排版编排：自动轮换 / 微弧满版 / 纵横十字 / 自由星云。 */
    layoutMode: TesseraLayoutMode;
    /** 整体字号倍率。 */
    fontScale: number;
    /** 发光光晕强度。 */
    glowIntensity: number;
    /** 动态脉冲与漂移强度。 */
    motionAmount: number;
}

export const DEFAULT_TESSERA_TUNING: TesseraTuning = {
    render: DEFAULT_LYRIC_RENDER_OVERRIDE,
    layoutMode: 'auto',
    fontScale: 1.0,
    glowIntensity: 1.0,
    motionAmount: 1.0,
};
