// src/spatial/spatialGlowBudget.ts
// VR 歌词发光统一预算：所有舞台共享的文字 ShaderMaterial 通过这些常量在 shader 内集中限幅。
// Classic 的峰值 (≈1.0) 作为 100% 基线。

export const SPATIAL_GLOW_BUDGET = {
    /** 全局 uGlowStrength 上限（相对 Classic 基线 1.0） */
    peakCap: 1.0,
    /** 内圈(紧贴字缘 G 通道)权重 */
    innerRatio: 0.28,
    /** 外圈(宽幅 B 通道)权重 */
    outerRatio: 0.92,
    /** 软限幅系数 k：alpha = (1-exp(-k*a)) / (1-exp(-k)) */
    softK: 1.6,
    /** halo 最终 alpha 上限，避免暗背景叠加爆白 */
    haloAlphaMax: 0.85,
    /** 高亮度下核心色混合衰减：luma 超过该值开始降低 coreMix */
    coreLumaKnee: 0.6,
    /** 参考字高(px)：glow 半径 / 字高 的参考比例的分母 */
    refGlyphHeightPx: 56,
    /** 参考 glow 半径 (px) */
    refGlowRadiusPx: 28,
    /** 参考观看距离(m)，距离归一化以此为 1 */
    refDistanceM: 1.8,
    /** 距离归一化范围 (1.2–3m 内稳定) */
    distanceMinScale: 0.7,
    distanceMaxScale: 1.35,
} as const;

const f = (n: number): string => (Number.isInteger(n) ? `${n}.0` : String(n));

/** 注入 fragment shader 的 #define 头部 */
export const buildGlowBudgetGlslDefines = (): string => {
    const b = SPATIAL_GLOW_BUDGET;
    return `
#define GLOW_PEAK_CAP ${f(b.peakCap)}
#define GLOW_INNER ${f(b.innerRatio)}
#define GLOW_OUTER ${f(b.outerRatio)}
#define GLOW_SOFT_K ${f(b.softK)}
#define GLOW_ALPHA_MAX ${f(b.haloAlphaMax)}
#define GLOW_CORE_KNEE ${f(b.coreLumaKnee)}
#define GLOW_REF_GLYPH_H ${f(b.refGlyphHeightPx)}
#define GLOW_REF_RADIUS ${f(b.refGlowRadiusPx)}
#define GLOW_REF_DIST ${f(b.refDistanceM)}
#define GLOW_DIST_MIN ${f(b.distanceMinScale)}
#define GLOW_DIST_MAX ${f(b.distanceMaxScale)}
`;
};
