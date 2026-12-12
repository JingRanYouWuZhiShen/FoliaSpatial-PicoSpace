import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { DEFAULT_FUME_TUNING, type FumeTuning, type Line, type Theme } from '../types';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import { getRecentCompletedLine, getSubtitleNextLines } from '../components/visualizer/runtime';
import {
    buildFumeBackgroundScene,
    type FumeBackgroundAudioLevels,
    type FumeBackgroundScene,
} from '../components/visualizer/fume/FumeBackground';
import {
    buildArticleLayout,
    buildLayoutCacheKey,
    runLayoutInSlices,
} from '../components/visualizer/fume/fumeArticleLayout';
import {
    resolveFumeBlockTiming,
    resolveFumeGlowBases,
    type FumeBlockTiming,
} from '../components/visualizer/fume/fumeBlockFrame';
import { resolveArticleOverviewCamera } from '../components/visualizer/fume/fumeCamera';
import {
    createFumeCameraState,
    resolveFumeBackgroundView,
    stepFumeCamera,
    syncFumeCameraToArticle,
    type FumeCameraState,
} from '../components/visualizer/fume/fumeCameraStep';
import { buildCanvasFont, drawFumeLiveBlock } from '../components/visualizer/fume/fumeCanvasText';
import { clamp, easeInOutCubic, easeOutCubic, isCJK, mix, quadraticBezier, seeded } from '../components/visualizer/fume/fumeMath';
import { resolveVisualProgressWithCutoff } from '../components/visualizer/fume/fumeReveal';
import {
    resolveSegmentGlyphAdvance,
    resolveSegmentGlyphOffset,
} from '../components/visualizer/fume/fumeTextMeasure';
import {
    getActiveColor,
    resolveFumePassedFadeDuration,
    resolvePassedDimAmount,
    resolvePassedTextStyle,
} from '../components/visualizer/fume/fumeTextStyle';
import type { FumeArticleLayout, FumeBlock, ViewportSize } from '../components/visualizer/fume/fumeTypes';
import { resolveThemeFontStack } from '../utils/fontStacks';
import { getLineRenderEndTime } from '../utils/lyrics/renderHints';
import { SpatialTextRasterCache } from './spatialLyricRaster';
import { SpatialSubtitleOverlay3D } from './SpatialSubtitleOverlay3D';

// src/spatial/SpatialFumeStage.tsx
// 「浮名 (fume)」原生 3D 无边框·三层同心景深穿梭 + 动能微距俯冲 + 句间弧面流光引线舞台（V3）：
// 1. 100% 纯无边框悬浮（零矩形外框、零玻璃背板）：所有歌词直接悬浮在无垠三维曲面上，与后方星空/纯线框海/流动粒子彻底融合；
// 2. 三层同心弧幕 2 米 Z 轴空间穿梭（强烈双目立体纵深与 6DoF 歪头视差）：
//    - 远景母版弧幕 (Z ≈ -3.82m, Δr = -1.06m)：全曲未唱暗刻词块带柔和远景光学微虚化静候深空；
//    - 近景特写舞台 (Z ≈ -1.84m, Δr = +0.92m)：轮到开唱时，词块跨越近 2 米三维纵深迎面飞升至眼前焦点层大字流光打印 + 立体活字落印；
//    - 中景余温弧幕 (Z ≈ -2.76m, Δr = 0.00m)：唱毕词块平稳沉降归位至中景层保留温润余韵；
// 3. 动能微距俯冲 + 跨栏抛物线腾空飞掠：切远栏时整座三层弧幕沿抛物线向深空优雅后跃腾空、高速弧转掠过中间列再俯冲锁定新句；
// 4. 句间弧面流光引线（Constellation Light Threads）：上一句唱完瞬间，一道三维弧面发光彗星游丝自句尾破空飞射，跨越曲面精准点燃下一句句首，
//    走过的路径化作幽微星图细丝；终章拉远至 Z = -6.0m 时，前中后三层弧幕严丝合缝合拢成碑，全曲歌词与完整星图轨迹同步璀璨点亮！

const LAYOUT_VIEWPORT: ViewportSize = { width: 1560, height: 490 };
const CAMERA_VIEWPORT: ViewportSize = { width: 1440, height: 860 };

const FUME_BASE_PX_TO_METER = 0.00242;
const STAGE_CENTER_Y_M = 0.28;
const SUBTITLE_ANCHOR = { position: [0, -0.10, -2.18] as [number, number, number] };

// 中景基准弧幕 Z = -2.76m；加上 Δr 后：远景未唱层 = -3.82m，中景已唱层 = -2.76m，近景正唱特写层 = -1.84m！
const READING_MID_Z_M = -2.76;
const OVERVIEW_UNIFIED_Z_M = -6.05;
const READING_RADIUS_H_M = 3.28;
const OVERVIEW_RADIUS_H_M = 6.30;
const READING_RADIUS_V_M = 6.40;
const OVERVIEW_RADIUS_V_M = 9.80;

const FAR_WAITING_OFFSET_M = -1.06;
const MID_PASSED_OFFSET_M = 0.0;
const NEAR_ACTIVE_OFFSET_M = 0.92;
const STAMP_EXTRA_LIFT_REST_M = 0.055;
const STAMP_EXTRA_LIFT_DROP_M = 0.095;

const MAX_BLOCK_SLOTS = 240;
const MAX_HALO_SLOTS = 22;
const MAX_STAMP_SLOTS = 8;
const LIVE_BUFFER_COUNT = 3;
const LIVE_CANVAS_GRANULE = 256;
const STATIC_RASTER_SCALE = 2.0;
const LIVE_RASTER_SCALE = 2.2;
const THREAD_SEGMENTS = 30;

const BLOCK_SLOT_INDICES = Array.from({ length: MAX_BLOCK_SLOTS }, (_, i) => i);
const HALO_SLOT_INDICES = Array.from({ length: MAX_HALO_SLOTS }, (_, i) => i);
const STAMP_SLOT_INDICES = Array.from({ length: MAX_STAMP_SLOTS }, (_, i) => i);

const SPATIAL_FUME_LAYOUT_CACHE_LIMIT = 4;
const spatialFumeLayoutCache = new Map<string, FumeArticleLayout | null>();

const rememberSpatialFumeLayout = (key: string, layout: FumeArticleLayout | null) => {
    spatialFumeLayoutCache.delete(key);
    spatialFumeLayoutCache.set(key, layout);
    if (spatialFumeLayoutCache.size > SPATIAL_FUME_LAYOUT_CACHE_LIMIT) {
        const oldest = spatialFumeLayoutCache.keys().next().value;
        if (typeof oldest === 'string') {
            spatialFumeLayoutCache.delete(oldest);
        }
    }
};

// ============================================================================
// 1. 三层同心无边框曲面顶点着色器（词块 / 几何光环 / 立体活字落印共用）
// ============================================================================

const CURVED_BOARD_VERT = /* glsl */ `
varying vec2 vUv;
varying float vBoardMask;

uniform vec2 uRectCenter;
uniform vec2 uRectSize;
uniform vec2 uCameraXY;
uniform float uBoardScaleM;
uniform float uCurveRadiusH;
uniform float uCurveRadiusV;
uniform float uBoardAnchorZ;
uniform float uStageCenterY;
uniform float uRadialOffsetM;
uniform float uLocalRotation;

void main() {
    vUv = uv;

    vec2 localPx = vec2(position.x * uRectSize.x, -position.y * uRectSize.y);
    if (abs(uLocalRotation) > 0.0001) {
        float cr = cos(uLocalRotation);
        float sr = sin(uLocalRotation);
        localPx = vec2(localPx.x * cr - localPx.y * sr, localPx.x * sr + localPx.y * cr);
    }

    float artX = uRectCenter.x + localPx.x;
    float artY = uRectCenter.y + localPx.y;

    float s = (artX - uCameraXY.x) * uBoardScaleM;
    float h = -(artY - uCameraXY.y) * uBoardScaleM;

    float safeRh = max(1.1, uCurveRadiusH);
    float safeRv = max(2.5, uCurveRadiusV);
    // 支持广角 ±120° 沉浸环抱，全曲无边框自由排布
    float theta = clamp(s / safeRh, -2.10, 2.10);
    float phi = clamp(h / safeRv, -1.32, 1.32);

    // 同心曲面层半径：正唱块 rEff 缩小约 0.92m -> 真实飞跃至眼前 ~1.84m；未唱块 rEff 扩大 1.06m -> 潜伏于 ~3.82m 远幕
    float rEff = max(0.55, safeRh - uRadialOffsetM);

    vec3 curvedPos = vec3(
        rEff * sin(theta),
        uStageCenterY + safeRv * sin(phi),
        uBoardAnchorZ + safeRh - rEff * cos(theta) + safeRv * (1.0 - cos(phi))
    );

    vBoardMask = 1.0 - smoothstep(1.82, 2.08, abs(theta));
    gl_Position = projectionMatrix * modelViewMatrix * vec4(curvedPos, 1.0);
}
`;

// 静态 RG 双通道词块支持远景光学柔焦混合（uSoftFocusMix: 0=锐利 R 通道, 1=高斯柔焦 G 通道）
const CURVED_BLOCK_FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;
varying float vBoardMask;

uniform sampler2D uMap;
uniform float uMode;
uniform float uOpacity;
uniform float uGlowOpacity;
uniform float uSoftFocusMix;
uniform vec3 uBodyColor;
uniform vec3 uGlowColor;

void main() {
    float maskVis = vBoardMask * uOpacity;
    if (maskVis <= 0.002) discard;

    if (uMode > 0.5) {
        vec4 texel = texture2D(uMap, vUv);
        float outA = texel.a * maskVis;
        if (outA <= 0.002) discard;
        gl_FragColor = vec4(texel.rgb, outA);
    } else {
        vec2 rg = texture2D(uMap, vUv).rg;
        // 远景层未唱词块融入微量 G 通道柔焦，营造真实光学景深感；飞升至近景或终章拉远时 100% 恢复刀锋锐利
        float glyphMask = mix(rg.r, max(rg.r * 0.55, rg.g * 0.95), clamp(uSoftFocusMix, 0.0, 1.0));
        float bodyA = glyphMask * uOpacity;
        float haloA = rg.g * uGlowOpacity;
        float combinedA = bodyA + haloA * (1.0 - bodyA);
        float outA = combinedA * vBoardMask;
        if (outA <= 0.002) discard;

        float bodyWeight = clamp(bodyA / max(0.0001, combinedA), 0.0, 1.0);
        vec3 outRgb = mix(uGlowColor, uBodyColor, bodyWeight);
        gl_FragColor = vec4(outRgb, outA);
    }
    #include <colorspace_fragment>
}
`;

const CURVED_HALO_FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;
varying float vBoardMask;

uniform sampler2D uMap;
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform float uOpacity;

void main() {
    float vis = vBoardMask * uOpacity;
    if (vis <= 0.002) discard;

    vec4 texel = texture2D(uMap, vUv);
    float outA = texel.a * vis;
    if (outA <= 0.002) discard;

    float gradT = clamp(vUv.x * 0.68 + (1.0 - vUv.y) * 0.32, 0.0, 1.0);
    vec3 tint = mix(uColorA, uColorB, gradT);
    gl_FragColor = vec4(tint * texel.rgb, outA);
    #include <colorspace_fragment>
}
`;

const CURVED_STAMP_FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;
varying float vBoardMask;

uniform vec2 uSizePx;
uniform vec3 uColor;
uniform float uOpacity;

float sdRoundRect(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

void main() {
    float vis = vBoardMask * uOpacity;
    if (vis <= 0.003) discard;

    vec2 halfSize = max(uSizePx * 0.5, vec2(2.0));
    vec2 p = (vUv - 0.5) * uSizePx;
    float cornerR = min(min(halfSize.x, halfSize.y) * 0.32, 6.0);
    float d = sdRoundRect(p, halfSize * 0.72, cornerR);

    float coreFill = 1.0 - smoothstep(-0.8, 0.8, d);
    float borderRim = 1.0 - smoothstep(0.0, 1.6, abs(d));
    float softHalo = exp(-max(d, 0.0) * 0.22) * 0.56;

    float alpha = clamp(coreFill * 0.80 + borderRim * 0.36 + softHalo, 0.0, 1.0) * vis;
    if (alpha <= 0.003) discard;

    vec3 col = mix(uColor, vec3(0.96, 0.99, 1.0), borderRim * 0.55 + coreFill * 0.20);
    gl_FragColor = vec4(col, alpha);
    #include <colorspace_fragment>
}
`;

// ============================================================================
// 2. 句间弧面流光引线着色器（Constellation Light Threads — 单 DrawCall 全曲星轨网络）
//    上一句唱毕瞬间自句尾腾空跃出三维发光彗星弧线，跨越曲面精准命中并点燃下一句句首；
//    已走过的轨迹沉淀为极细星图连线，终章三幕合一拉远时全曲星轨网络璀璨浮现！
// ============================================================================

const CONSTELLATION_THREAD_VERT = /* glsl */ `
attribute vec2 aTangent;
attribute vec3 aThreadMeta;   // x: prog [0..1], y: side [-1..1], z: archVaultFactor [0..1]
attribute vec2 aFlightWindow; // x: flightStartSec, y: flightEndSec

varying float vSide;
varying float vProg;
varying float vHeadProg;
varying float vFlightActive;
varying float vSettledFade;
varying float vBoardMask;

uniform float uTime;
uniform vec2 uCameraXY;
uniform float uBoardScaleM;
uniform float uCurveRadiusH;
uniform float uCurveRadiusV;
uniform float uBoardAnchorZ;
uniform float uStageCenterY;
uniform float uDepthScale;
uniform float uOverviewT;
uniform float uRibbonHalfWidthPx;

void main() {
    float startT = aFlightWindow.x;
    float endT = aFlightWindow.y;

    // 尚未轮到的未来连线直接在硬件裁剪空间零开销丢弃
    if (uTime < startT) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        vSide = 0.0;
        vProg = 0.0;
        vHeadProg = 0.0;
        vFlightActive = 0.0;
        vSettledFade = 0.0;
        vBoardMask = 0.0;
        return;
    }

    float dur = max(0.08, endT - startT);
    float rawPhase = clamp((uTime - startT) / dur, 0.0, 1.0);
    // 三次缓入缓出彗星飞行进度
    vHeadProg = rawPhase < 0.5
        ? 4.0 * rawPhase * rawPhase * rawPhase
        : 1.0 - pow(-2.0 * rawPhase + 2.0, 3.0) * 0.5;

    float afterArrival = max(0.0, uTime - endT);
    vFlightActive = 1.0 - smoothstep(0.0, 0.55, afterArrival);
    vSettledFade = smoothstep(0.0, 0.55, afterArrival);

    vProg = aThreadMeta.x;
    vSide = aThreadMeta.y;

    // 飞行期彗星线宽更饱满，沉淀为背景星图丝线后收细，终章总览适度加宽保持远景清晰度
    float widthMul = mix(mix(0.52, 1.35, vFlightActive), 1.45, uOverviewT);
    vec2 perp = vec2(-aTangent.y, aTangent.x);
    float artX = position.x + perp.x * (vSide * uRibbonHalfWidthPx * widthMul);
    float artY = position.y + perp.y * (vSide * uRibbonHalfWidthPx * widthMul);

    float s = (artX - uCameraXY.x) * uBoardScaleM;
    float h = -(artY - uCameraXY.y) * uBoardScaleM;

    float safeRh = max(1.1, uCurveRadiusH);
    float safeRv = max(2.5, uCurveRadiusV);
    float theta = clamp(s / safeRh, -2.10, 2.10);
    float phi = clamp(h / safeRv, -1.32, 1.32);

    // 飞行期连线沿曲面法线向前拱起一道 +42cm 立体三维虹桥飞向近景新句；沉淀后贴合中景弧幕，终章合拢归零
    float flightArchM = (0.12 + 0.44 * aThreadMeta.z) * vFlightActive;
    float settledOffsetM = -0.02 * vSettledFade;
    float radialOffset = (flightArchM + settledOffsetM) * uDepthScale;

    float rEff = max(0.55, safeRh - radialOffset);
    vec3 curvedPos = vec3(
        rEff * sin(theta),
        uStageCenterY + safeRv * sin(phi),
        uBoardAnchorZ + safeRh - rEff * cos(theta) + safeRv * (1.0 - cos(phi))
    );

    vBoardMask = 1.0 - smoothstep(1.82, 2.08, abs(theta));
    gl_Position = projectionMatrix * modelViewMatrix * vec4(curvedPos, 1.0);
}
`;

const CONSTELLATION_THREAD_FRAG = /* glsl */ `
precision highp float;

varying float vSide;
varying float vProg;
varying float vHeadProg;
varying float vFlightActive;
varying float vSettledFade;
varying float vBoardMask;

uniform vec3 uAccentColor;
uniform vec3 uSecondaryColor;
uniform float uOverviewT;
uniform float uMasterOpacity;

void main() {
    if (vBoardMask <= 0.002 || uMasterOpacity <= 0.002) discard;
    // 彗星尚未飞抵的前方区段完全透明
    if (vProg > vHeadProg + 0.018) discard;

    float absSide = abs(vSide);
    float coreProfile = exp(-absSide * absSide * 11.5);
    float haloProfile = exp(-absSide * absSide * 2.4) * 0.45;
    float crossProfile = coreProfile + haloProfile;

    // 1) 正在破空飞行的流光彗星头 + 渐变长拖尾 + 命中句首闪耀脉冲
    float distBehindHead = max(0.0, vHeadProg - vProg);
    float cometHead = exp(-pow(abs(vProg - vHeadProg) / 0.055, 2.0));
    float cometTail = exp(-distBehindHead * 3.2) * step(vProg, vHeadProg + 0.005);
    float impactFlash = exp(-pow((1.0 - vProg) / 0.06, 2.0))
        * smoothstep(0.90, 1.0, vHeadProg)
        * vFlightActive
        * 1.35;

    float activeAlpha = (cometHead * 0.96 + cometTail * 0.58 + impactFlash) * vFlightActive;

    // 2) 已走过的历史星图细丝：阅读态保持极幽微 0.065 不抢字，终章拉远时亮起至 0.30 呈现整曲星图脉络
    float traceBase = mix(0.065, 0.30, uOverviewT);
    // 端点微亮锚点（句尾与句首星点）
    float endpointNode = (exp(-vProg * 28.0) + exp(-(1.0 - vProg) * 28.0)) * 0.55;
    float settledAlpha = (traceBase + endpointNode * mix(0.05, 0.22, uOverviewT)) * vSettledFade;

    float outAlpha = clamp((activeAlpha + settledAlpha) * crossProfile * vBoardMask * uMasterOpacity, 0.0, 0.96);
    if (outAlpha <= 0.0025) discard;

    vec3 traceCol = mix(uSecondaryColor, uAccentColor, 0.48 + 0.35 * uOverviewT);
    float whiteHot = clamp((cometHead * 0.82 + impactFlash * 0.75) * coreProfile * vFlightActive, 0.0, 0.92);
    vec3 activeCol = mix(uAccentColor, vec3(0.96, 0.99, 1.0), whiteHot);
    vec3 finalRgb = mix(traceCol, activeCol, clamp(vFlightActive + endpointNode * 0.35, 0.0, 1.0));

    gl_FragColor = vec4(finalRgb, outAlpha);
    #include <colorspace_fragment>
}
`;

// ============================================================================
// Dark-Cosmos VR Theme Guard & Raster / Constellation Geometry Builders
// ============================================================================

const _tmpColor = new THREE.Color();
const _tmpHsl = { h: 0, s: 0, l: 0 };

const ensureReadableOnBlack = (
    cssColor: string | undefined,
    fallbackHex: string,
    minLightness: number,
    minSatIfColored = 0,
): string => {
    try {
        _tmpColor.set(cssColor || fallbackHex);
    } catch {
        _tmpColor.set(fallbackHex);
    }
    _tmpColor.getHSL(_tmpHsl);
    if (_tmpHsl.l < minLightness) {
        const nextS = _tmpHsl.s < 0.08 ? _tmpHsl.s : Math.max(_tmpHsl.s, minSatIfColored);
        _tmpColor.setHSL(_tmpHsl.h, nextS, minLightness);
    }
    return `#${_tmpColor.getHexString()}`;
};

const buildVrSafeFumeTheme = (theme: Theme): Theme => {
    const safePrimary = ensureReadableOnBlack(theme.primaryColor, '#f1f5f9', 0.85);
    const safeSecondary = ensureReadableOnBlack(theme.secondaryColor, '#94a3b8', 0.62, 0.24);
    let safeAccent = ensureReadableOnBlack(theme.accentColor || theme.primaryColor, '#38bdf8', 0.63, 0.56);
    _tmpColor.set(safeAccent).getHSL(_tmpHsl);
    if (_tmpHsl.s < 0.14) {
        safeAccent = '#38bdf8';
    }
    return {
        ...theme,
        backgroundColor: '#000000',
        primaryColor: safePrimary,
        secondaryColor: safeSecondary,
        accentColor: safeAccent,
    };
};

/**
 * 构建整首歌按演唱时序串联各打乱词块的单网格星轨引线几何体：
 * 每条引线连接上一句句尾 -> 二次贝塞尔优美弧拱控制点 -> 下一句句首。
 */
const buildConstellationThreadsGeometry = (article: FumeArticleLayout | null): THREE.BufferGeometry | null => {
    if (!article || article.chronologicalBlocks.length < 2) {
        return null;
    }

    const chrono = article.chronologicalBlocks;
    const edgeCount = chrono.length - 1;
    const quadCount = edgeCount * THREAD_SEGMENTS;
    const vertCount = quadCount * 6;

    const positions = new Float32Array(vertCount * 3);
    const tangents = new Float32Array(vertCount * 2);
    const metas = new Float32Array(vertCount * 3);
    const windows = new Float32Array(vertCount * 2);

    let vPtr = 0;
    const writeVert = (
        x: number, y: number,
        tx: number, ty: number,
        prog: number, side: number, arch: number,
        startT: number, endT: number,
    ) => {
        positions[vPtr * 3] = x;
        positions[vPtr * 3 + 1] = y;
        positions[vPtr * 3 + 2] = 0;

        tangents[vPtr * 2] = tx;
        tangents[vPtr * 2 + 1] = ty;

        metas[vPtr * 3] = prog;
        metas[vPtr * 3 + 1] = side;
        metas[vPtr * 3 + 2] = arch;

        windows[vPtr * 2] = startT;
        windows[vPtr * 2 + 1] = endT;
        vPtr += 1;
    };

    for (let ei = 0; ei < edgeCount; ei += 1) {
        const fromBlk = chrono[ei]!;
        const toBlk = chrono[ei + 1]!;

        const lastLine = fromBlk.renderLines[fromBlk.renderLines.length - 1];
        const firstLine = toBlk.renderLines[0];

        const p0x = lastLine
            ? fromBlk.x + lastLine.left + lastLine.width
            : fromBlk.x + fromBlk.width * 0.85;
        const p0y = lastLine
            ? fromBlk.y + lastLine.top + fromBlk.lineHeight * 0.5
            : fromBlk.y + fromBlk.height * 0.5;

        const p2x = firstLine
            ? toBlk.x + firstLine.left
            : toBlk.x + toBlk.width * 0.15;
        const p2y = firstLine
            ? toBlk.y + firstLine.top + toBlk.lineHeight * 0.5
            : toBlk.y + toBlk.height * 0.5;

        const dx = p2x - p0x;
        const dy = p2y - p0y;
        const span = Math.max(1, Math.hypot(dx, dy));
        const nx = -dy / span;
        const ny = dx / span;

        // 确定性交错弧拱弯曲方向，勾勒优雅星图曲线
        const bendSign = seeded(`thread:${ei}:${fromBlk.id}:${toBlk.id}`) > 0.5 ? 1 : -1;
        const bendMag = Math.min(420, Math.max(64, span * 0.24)) * bendSign;
        const p1x = (p0x + p2x) * 0.5 + nx * bendMag;
        const p1y = (p0y + p2y) * 0.5 + ny * bendMag;

        // 引线起飞与命中时间窗：在上一句尾音收束或下一句开唱前 0.42s 起飞，恰在下一句开唱瞬间精准命中点燃！
        const fromEnd = getLineRenderEndTime(fromBlk.line);
        const toStart = toBlk.line.startTime;
        const leadDur = clamp((toStart - fromBlk.line.startTime) * 0.28, 0.18, 0.52);
        const flightEnd = toStart + 0.04;
        const flightStart = Math.min(
            flightEnd - 0.14,
            Math.max(fromBlk.line.startTime + 0.08, Math.min(fromEnd, toStart) - leadDur * 0.65),
        );

        for (let si = 0; si < THREAD_SEGMENTS; si += 1) {
            const tA = si / THREAD_SEGMENTS;
            const tB = (si + 1) / THREAD_SEGMENTS;

            const xA = quadraticBezier(p0x, p1x, p2x, tA);
            const yA = quadraticBezier(p0y, p1y, p2y, tA);
            const xB = quadraticBezier(p0x, p1x, p2x, tB);
            const yB = quadraticBezier(p0y, p1y, p2y, tB);

            const dtxA = 2 * (1 - tA) * (p1x - p0x) + 2 * tA * (p2x - p1x);
            const dtyA = 2 * (1 - tA) * (p1y - p0y) + 2 * tA * (p2y - p1y);
            const lenA = Math.hypot(dtxA, dtyA) || 1;
            const txA = dtxA / lenA;
            const tyA = dtyA / lenA;

            const dtxB = 2 * (1 - tB) * (p1x - p0x) + 2 * tB * (p2x - p1x);
            const dtyB = 2 * (1 - tB) * (p1y - p0y) + 2 * tB * (p2y - p1y);
            const lenB = Math.hypot(dtxB, dtyB) || 1;
            const txB = dtxB / lenB;
            const tyB = dtyB / lenB;

            const archA = Math.sin(tA * Math.PI);
            const archB = Math.sin(tB * Math.PI);

            // Quad = 2 triangles: (A,-1), (A,+1), (B,+1) & (A,-1), (B,+1), (B,-1)
            writeVert(xA, yA, txA, tyA, tA, -1, archA, flightStart, flightEnd);
            writeVert(xA, yA, txA, tyA, tA, 1, archA, flightStart, flightEnd);
            writeVert(xB, yB, txB, tyB, tB, 1, archB, flightStart, flightEnd);

            writeVert(xA, yA, txA, tyA, tA, -1, archA, flightStart, flightEnd);
            writeVert(xB, yB, txB, tyB, tB, 1, archB, flightStart, flightEnd);
            writeVert(xB, yB, txB, tyB, tB, -1, archB, flightStart, flightEnd);
        }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('aTangent', new THREE.BufferAttribute(tangents, 2));
    geom.setAttribute('aThreadMeta', new THREE.BufferAttribute(metas, 3));
    geom.setAttribute('aFlightWindow', new THREE.BufferAttribute(windows, 2));
    return geom;
};

interface StaticFumeBlockRaster {
    texture: THREE.CanvasTexture;
    paddingPx: number;
    totalWidthPx: number;
    totalHeightPx: number;
    gpuUploaded: boolean;
}

let sharedGlowScratch: HTMLCanvasElement | null = null;
const getSharedGlowScratch = (w: number, h: number): HTMLCanvasElement => {
    if (!sharedGlowScratch) {
        sharedGlowScratch = document.createElement('canvas');
    }
    if (sharedGlowScratch.width < w) sharedGlowScratch.width = Math.ceil(w * 1.25);
    if (sharedGlowScratch.height < h) sharedGlowScratch.height = Math.ceil(h * 1.25);
    return sharedGlowScratch;
};

const buildStaticFumeBlockRaster = (block: FumeBlock, theme: Theme): StaticFumeBlockRaster => {
    const paddingPx = Math.ceil(Math.max(block.fontPx * 0.42, 16));
    const totalWidthPx = Math.max(16, Math.ceil(block.width + paddingPx * 2));
    const totalHeightPx = Math.max(16, Math.ceil(block.height + paddingPx * 2));

    const cw = Math.min(2048, Math.max(32, Math.ceil(totalWidthPx * STATIC_RASTER_SCALE)));
    const ch = Math.min(2048, Math.max(32, Math.ceil(totalHeightPx * STATIC_RASTER_SCALE)));
    const scaleX = cw / totalWidthPx;
    const scaleY = ch / totalHeightPx;

    const fontSpec = buildCanvasFont(block, theme);
    const baselineOffset = block.lineHeight * (isCJK(block.line.fullText) ? 0.52 : 0.5);

    const glowScale = 0.42;
    const gw = Math.max(16, Math.ceil(totalWidthPx * glowScale));
    const gh = Math.max(16, Math.ceil(totalHeightPx * glowScale));
    const glowScratch = getSharedGlowScratch(gw + 4, gh + 4);
    const gCtx = glowScratch.getContext('2d')!;
    gCtx.save();
    gCtx.clearRect(0, 0, gw + 4, gh + 4);
    gCtx.scale(gw / totalWidthPx, gh / totalHeightPx);
    gCtx.font = fontSpec;
    gCtx.textAlign = 'left';
    gCtx.textBaseline = 'middle';
    gCtx.fillStyle = '#00ff00';
    const blurDev = Math.max(1.3, (4 + block.fontPx * 0.18) * (gw / totalWidthPx));
    gCtx.filter = `blur(${blurDev.toFixed(2)}px)`;
    for (const renderLine of block.renderLines) {
        gCtx.fillText(
            renderLine.text,
            renderLine.left + paddingPx,
            renderLine.top + baselineOffset + paddingPx,
        );
    }
    gCtx.filter = 'none';
    gCtx.restore();

    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, cw, ch);

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(glowScratch, 0, 0, gw, gh, 0, 0, cw, ch);

    ctx.scale(scaleX, scaleY);
    ctx.font = fontSpec;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ff0000';
    for (const renderLine of block.renderLines) {
        ctx.fillText(
            renderLine.text,
            renderLine.left + paddingPx,
            renderLine.top + baselineOffset + paddingPx,
        );
    }
    ctx.restore();

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.NoColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;

    return {
        texture,
        paddingPx,
        totalWidthPx,
        totalHeightPx,
        gpuUploaded: false,
    };
};

interface LiveFumeBlockBuffer {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    texture: THREE.CanvasTexture;
    capW: number;
    capH: number;
    boundBlockId: string;
    lastUsedFrame: number;
}

const createLiveCanvasTexture = (canvas: HTMLCanvasElement): THREE.CanvasTexture => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    return tex;
};

const createLiveBlockBuffer = (): LiveFumeBlockBuffer => {
    const capW = 1024;
    const capH = 384;
    const canvas = document.createElement('canvas');
    canvas.width = capW;
    canvas.height = capH;
    const ctx = canvas.getContext('2d')!;
    return {
        canvas,
        ctx,
        texture: createLiveCanvasTexture(canvas),
        capW,
        capH,
        boundBlockId: '',
        lastUsedFrame: -1,
    };
};

const ensureLiveBufferCapacity = (buf: LiveFumeBlockBuffer, reqW: number, reqH: number): void => {
    const clampedW = Math.min(2048, reqW);
    const clampedH = Math.min(2048, reqH);
    if (clampedW <= buf.capW && clampedH <= buf.capH) {
        return;
    }
    const nextCapW = Math.min(2048, Math.ceil(Math.max(buf.capW, clampedW) / LIVE_CANVAS_GRANULE) * LIVE_CANVAS_GRANULE);
    const nextCapH = Math.min(2048, Math.ceil(Math.max(buf.capH, clampedH) / LIVE_CANVAS_GRANULE) * LIVE_CANVAS_GRANULE);
    buf.texture.dispose();
    buf.capW = nextCapW;
    buf.capH = nextCapH;
    buf.canvas.width = nextCapW;
    buf.canvas.height = nextCapH;
    buf.texture = createLiveCanvasTexture(buf.canvas);
};

interface ActivePrintStampSpec {
    centerX: number;
    centerY: number;
    widthPx: number;
    heightPx: number;
    alpha: number;
    dropProgress: number;
    baseRadialLiftM: number;
    color: string;
}

const collectActivePrintStamps = (
    block: FumeBlock,
    timing: FumeBlockTiming,
    time: number,
    theme: Theme,
    baseRadialLiftM: number,
    out: ActivePrintStampSpec[],
): void => {
    const { baselineOffset, linePassCutoffTime, lineDuration } = timing;

    for (const renderLine of block.renderLines) {
        const baseX = block.x + renderLine.left;
        const baseY = block.y + renderLine.top + baselineOffset;

        for (const segment of renderLine.segments) {
            for (let globalOffset = segment.start; globalOffset < segment.end; globalOffset += 1) {
                if (out.length >= MAX_STAMP_SLOTS) return;

                const graphemeIndex = globalOffset - renderLine.start;
                const grapheme = renderLine.graphemes[graphemeIndex];
                if (!grapheme || grapheme.trim().length === 0) continue;

                const rangeIndex = block.wordRangeIndexByOffset[globalOffset] ?? -1;
                const range = rangeIndex >= 0 ? block.wordRanges[rangeIndex] : null;
                if (!range) continue;

                const colorRangeIndex = block.colorRangeIndexByOffset[globalOffset] ?? -1;
                const colorRange = colorRangeIndex >= 0 ? block.wordRanges[colorRangeIndex] : range;

                const wordDuration = Math.max(range.word.endTime - range.word.startTime, 0.08);
                const glyphCount = Math.max(range.end - range.start, 1);
                const glyphIndexInRange = globalOffset - range.start;
                const glyphTiming = range.word.syllables?.length
                    ? range.graphemeTimings[Math.min(glyphIndexInRange, Math.max(range.graphemeTimings.length - 1, 0))]
                    : undefined;
                const glyphStartTime = glyphTiming?.startTime
                    ?? (range.word.startTime + (glyphIndexInRange / glyphCount) * wordDuration);
                const glyphEndTime = glyphTiming?.endTime
                    ?? (range.word.startTime + ((glyphIndexInRange + 1) / glyphCount) * wordDuration);
                const glyphDuration = Math.max(glyphEndTime - glyphStartTime, 0.001);
                const glyphTrailStart = glyphStartTime + glyphDuration * 0.18;

                const glyphWindowDuration = Math.max(wordDuration / glyphCount, 0.04);
                const activationLeadDuration = clamp(
                    Math.min(glyphWindowDuration * 0.86, lineDuration * 0.16),
                    0.055,
                    block.variant === 'hero' ? 0.2 : 0.16,
                );
                const activationReleaseDuration = activationLeadDuration * 0.42;
                const activationWindowStart = glyphTrailStart - activationLeadDuration;
                const activationWindowEnd = glyphTrailStart + activationReleaseDuration;

                const stampProgress = resolveVisualProgressWithCutoff(
                    activationWindowStart,
                    activationWindowEnd - activationWindowStart,
                    time,
                    linePassCutoffTime,
                );

                if (stampProgress > 0 && stampProgress < 1) {
                    const glyphTrailPhase = resolveVisualProgressWithCutoff(
                        glyphTrailStart,
                        Math.max(activationWindowEnd - glyphTrailStart, 0.001),
                        time,
                        linePassCutoffTime,
                    );
                    const isDropping = glyphTrailPhase <= 0;
                    const dropProgress = isDropping
                        ? easeOutCubic(
                            resolveVisualProgressWithCutoff(
                                activationWindowStart,
                                Math.max(glyphTrailStart - activationWindowStart, 0.001),
                                time,
                                linePassCutoffTime,
                            ),
                        )
                        : 1;
                    const fadeProgress = isDropping ? 0 : easeInOutCubic(glyphTrailPhase);
                    const blockPulse = isDropping
                        ? mix(0.18, 1, Math.pow(dropProgress, 0.78))
                        : Math.pow(1 - fadeProgress, 1.2);

                    const glyphAdvance = resolveSegmentGlyphAdvance(segment, globalOffset);
                    const glyphVisualWidth = Math.max(
                        glyphAdvance * 0.88,
                        isCJK(grapheme) ? block.fontPx * 0.56 : block.fontPx * 0.38,
                    );
                    const blockCenterX = baseX + segment.x + resolveSegmentGlyphOffset(segment, globalOffset) + glyphAdvance * 0.5;
                    const dropDistance = block.lineHeight * (block.variant === 'hero' ? 0.24 : 0.2);
                    const activationBlockAlpha = blockPulse * (block.variant === 'hero' ? 0.88 : 0.78);
                    const activationBlockWidth = glyphVisualWidth + block.fontPx * (block.variant === 'hero' ? 0.22 : 0.16);
                    const activationBlockHeight = block.fontPx * (block.variant === 'hero' ? 0.76 : 0.66);
                    const activationBlockY = baseY - block.fontPx * 0.38 - mix(dropDistance, 0, dropProgress);

                    if (activationBlockWidth > 0 && activationBlockAlpha > 0.01) {
                        out.push({
                            centerX: blockCenterX,
                            centerY: activationBlockY,
                            widthPx: activationBlockWidth * 1.26,
                            heightPx: activationBlockHeight * 1.26,
                            alpha: activationBlockAlpha,
                            dropProgress,
                            baseRadialLiftM,
                            color: getActiveColor((colorRange ?? range).word.text, theme),
                        });
                    }
                }
            }
        }
    }
};

type HaloShapeKind = 'ring' | 'square' | 'cross' | 'spark';

const createHaloShapeTextures = (): Record<HaloShapeKind, THREE.CanvasTexture> => {
    const buildOne = (kind: HaloShapeKind): THREE.CanvasTexture => {
        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d')!;
        ctx.clearRect(0, 0, size, size);

        ctx.save();
        ctx.translate(size * 0.5, size * 0.5);
        ctx.strokeStyle = '#ffffff';
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        const drawPath = () => {
            ctx.beginPath();
            const span = size * 0.78;
            if (kind === 'ring') {
                ctx.arc(0, 0, span * 0.5, 0.22, Math.PI * 1.84);
            } else if (kind === 'square') {
                ctx.rect(-span * 0.5, -span * 0.5, span, span);
            } else if (kind === 'cross') {
                const arm = span * 0.30;
                const half = span * 0.5;
                ctx.moveTo(-arm, -half);
                ctx.lineTo(arm, -half);
                ctx.lineTo(arm, -arm);
                ctx.lineTo(half, -arm);
                ctx.lineTo(half, arm);
                ctx.lineTo(arm, arm);
                ctx.lineTo(arm, half);
                ctx.lineTo(-arm, half);
                ctx.lineTo(-arm, arm);
                ctx.lineTo(-half, arm);
                ctx.lineTo(-half, -arm);
                ctx.lineTo(-arm, -arm);
                ctx.closePath();
            } else {
                const outer = span * 0.5;
                const inner = span * 0.13;
                ctx.moveTo(0, -outer);
                ctx.lineTo(inner, -inner);
                ctx.lineTo(outer, 0);
                ctx.lineTo(inner, inner);
                ctx.lineTo(0, outer);
                ctx.lineTo(-inner, inner);
                ctx.lineTo(-outer, 0);
                ctx.lineTo(-inner, -inner);
                ctx.closePath();
            }
        };

        ctx.save();
        ctx.globalAlpha = kind === 'spark' ? 0.55 : 0.28;
        ctx.filter = kind === 'spark' ? 'blur(5px)' : 'blur(2.5px)';
        ctx.lineWidth = kind === 'spark' ? 5.2 : 3.4;
        drawPath();
        ctx.stroke();
        ctx.restore();

        ctx.globalAlpha = 0.96;
        ctx.lineWidth = kind === 'spark' ? 2.6 : 1.7;
        drawPath();
        ctx.stroke();

        ctx.restore();

        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = false;
        return tex;
    };

    return {
        ring: buildOne('ring'),
        square: buildOne('square'),
        cross: buildOne('cross'),
        spark: buildOne('spark'),
    };
};

export interface SpatialFumeStageProps {
    visualizerProps: VisualizerSharedProps;
}

export const SpatialFumeStage: React.FC<SpatialFumeStageProps> = ({
    visualizerProps,
}) => {
    const {
        currentTime,
        currentLineIndex,
        lines,
        theme,
        subtitleTheme,
        audioPower,
        audioBands,
        showText = true,
        songTitle,
        songArtist,
        seed,
        staticMode = false,
        lyricsFontScale = 1,
        subtitleFontScale = 1,
        fumeTuning,
        subtitleOverlayOpacity,
        subtitleOverlayBackground,
        subtitleUpcomingLyricsBlur,
        hideTranslationSubtitle = false,
        subtitleOverlayLayout,
        paused = false,
    } = visualizerProps;

    const vrTheme = useMemo(() => buildVrSafeFumeTheme(theme), [theme]);

    const resolvedFumeTuning = useMemo<FumeTuning>(() => ({
        render: fumeTuning?.render ?? DEFAULT_FUME_TUNING.render,
        hidePrintSymbols: fumeTuning?.hidePrintSymbols ?? DEFAULT_FUME_TUNING.hidePrintSymbols,
        disableGeometricBackground: fumeTuning?.disableGeometricBackground ?? DEFAULT_FUME_TUNING.disableGeometricBackground,
        backgroundObjectOpacity: clamp(
            fumeTuning?.backgroundObjectOpacity ?? DEFAULT_FUME_TUNING.backgroundObjectOpacity,
            0,
            1,
        ),
        textHoldRatio: clamp(fumeTuning?.textHoldRatio ?? DEFAULT_FUME_TUNING.textHoldRatio, 0, 1),
        cameraTrackingMode: fumeTuning?.cameraTrackingMode === 'stepped' || fumeTuning?.cameraTrackingMode === 'smooth'
            ? fumeTuning.cameraTrackingMode
            : DEFAULT_FUME_TUNING.cameraTrackingMode,
        cameraSpeed: clamp(fumeTuning?.cameraSpeed ?? DEFAULT_FUME_TUNING.cameraSpeed, 0.55, 1.85),
        glowIntensity: clamp(fumeTuning?.glowIntensity ?? DEFAULT_FUME_TUNING.glowIntensity, 0, 1.8),
        heroScale: clamp(fumeTuning?.heroScale ?? DEFAULT_FUME_TUNING.heroScale, 0.82, 1.32),
    }), [fumeTuning]);

    const layoutTheme = useMemo(() => ({
        name: vrTheme.name,
        fontStyle: vrTheme.fontStyle,
        fontFamily: vrTheme.fontFamily,
        fontFamilyStack: vrTheme.fontFamilyStack,
        fontWeight: vrTheme.fontWeight,
    }), [vrTheme.fontFamily, vrTheme.fontFamilyStack, vrTheme.fontStyle, vrTheme.fontWeight, vrTheme.name]);

    const layoutFumeTuning = useMemo<FumeTuning>(() => ({
        ...DEFAULT_FUME_TUNING,
        heroScale: resolvedFumeTuning.heroScale,
    }), [resolvedFumeTuning.heroScale]);

    const effectiveLines = useMemo<Line[]>(() => {
        if (lines.length > 0) return lines;
        const fallbackTitle = songTitle?.trim() || 'Folia';
        const fallbackArtist = songArtist?.trim();
        const out: Line[] = [
            {
                startTime: 0,
                endTime: 99999,
                fullText: fallbackTitle,
                words: [],
                isChorus: true,
            },
        ];
        if (fallbackArtist) {
            out.push({
                startTime: 0.2,
                endTime: 99999,
                fullText: fallbackArtist,
                words: [],
                isChorus: false,
            });
        }
        return out;
    }, [lines, songTitle, songArtist]);

    const [article, setArticle] = useState<FumeArticleLayout | null>(null);
    const layoutVersionRef = useRef(0);
    const cameraStateRef = useRef<FumeCameraState>(createFumeCameraState());
    const currentLineIndexRef = useRef(currentLineIndex);

    useEffect(() => {
        currentLineIndexRef.current = currentLineIndex;
    }, [currentLineIndex]);

    useEffect(() => {
        const version = layoutVersionRef.current + 1;
        layoutVersionRef.current = version;

        if (effectiveLines.length === 0) {
            setArticle(null);
            return undefined;
        }

        const cacheKey = `V3_CONCENTRIC|${buildLayoutCacheKey(
            effectiveLines,
            LAYOUT_VIEWPORT,
            layoutTheme,
            lyricsFontScale,
            layoutFumeTuning,
        )}`;
        if (spatialFumeLayoutCache.has(cacheKey)) {
            setArticle(spatialFumeLayoutCache.get(cacheKey) ?? null);
            return undefined;
        }

        const stopSlices = runLayoutInSlices(
            buildArticleLayout(
                effectiveLines,
                LAYOUT_VIEWPORT,
                layoutTheme,
                lyricsFontScale,
                layoutFumeTuning,
            ),
            (nextArticle) => {
                if (layoutVersionRef.current !== version) return;
                rememberSpatialFumeLayout(cacheKey, nextArticle);
                setArticle(nextArticle);
            },
        );

        return () => {
            stopSlices();
        };
    }, [effectiveLines, layoutFumeTuning, layoutTheme, lyricsFontScale]);

    useEffect(() => {
        cameraStateRef.current.initialized = false;
        syncFumeCameraToArticle(cameraStateRef.current, article);
    }, [article]);

    const lastRenderableLine = useMemo(() => {
        for (let i = effectiveLines.length - 1; i >= 0; i -= 1) {
            const line = effectiveLines[i];
            if (line?.fullText.trim().length) return line;
        }
        return null;
    }, [effectiveLines]);

    const overviewStartTime = useMemo(() => {
        if (lines.length === 0 || !lastRenderableLine) {
            return Number.POSITIVE_INFINITY;
        }
        const start = lastRenderableLine.startTime;
        const end = getLineRenderEndTime(lastRenderableLine);
        return start + Math.max(end - start, 0) * 0.5;
    }, [lines.length, lastRenderableLine]);

    const overviewCamera = useMemo(
        () => (article ? resolveArticleOverviewCamera(article, CAMERA_VIEWPORT) : null),
        [article],
    );

    const backgroundScene = useMemo<FumeBackgroundScene>(
        () => buildFumeBackgroundScene({
            viewport: CAMERA_VIEWPORT,
            world: {
                width: article?.width ?? CAMERA_VIEWPORT.width * 1.8,
                height: article?.height ?? CAMERA_VIEWPORT.height * 1.8,
            },
            paperBounds: article?.paperBounds,
            seed: `${seed ?? 'fume'}:${vrTheme.name}`,
        }),
        [article?.height, article?.paperBounds, article?.width, seed, vrTheme.name],
    );

    const passedFadeDuration = useMemo(
        () => resolveFumePassedFadeDuration(effectiveLines, resolvedFumeTuning.textHoldRatio),
        [effectiveLines, resolvedFumeTuning.textHoldRatio],
    );

    // 构建单网格全曲星轨引线几何体
    const threadsGeom = useMemo(() => buildConstellationThreadsGeometry(article), [article]);
    useEffect(() => () => {
        threadsGeom?.dispose();
    }, [threadsGeom]);

    const curvedPatchGeom = useMemo(() => new THREE.PlaneGeometry(1, 1, 16, 4), []);
    const subtitleRasterCache = useMemo(() => new SpatialTextRasterCache(36), []);
    const haloTextures = useMemo(() => createHaloShapeTextures(), []);
    const fallbackBlackTex = useMemo(() => {
        const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
        tex.needsUpdate = true;
        return tex;
    }, []);

    const staticBlockCacheRef = useRef<Map<string, StaticFumeBlockRaster>>(new Map());
    const prewarmCursorRef = useRef(0);
    const liveBuffersRef = useRef<LiveFumeBlockBuffer[] | null>(null);
    if (!liveBuffersRef.current && typeof document !== 'undefined') {
        liveBuffersRef.current = Array.from({ length: LIVE_BUFFER_COUNT }, () => createLiveBlockBuffer());
    }

    const clearStaticBlockCache = () => {
        staticBlockCacheRef.current.forEach(entry => entry.texture.dispose());
        staticBlockCacheRef.current.clear();
        prewarmCursorRef.current = 0;
    };

    const fontIdentity = resolveThemeFontStack(vrTheme);
    useEffect(() => {
        clearStaticBlockCache();
    }, [article, fontIdentity, vrTheme.fontStyle, vrTheme.fontWeight]);

    const threadsMaterial = useMemo(
        () => new THREE.ShaderMaterial({
            vertexShader: CONSTELLATION_THREAD_VERT,
            fragmentShader: CONSTELLATION_THREAD_FRAG,
            uniforms: {
                uTime: { value: 0 },
                uCameraXY: { value: new THREE.Vector2(0, 0) },
                uBoardScaleM: { value: FUME_BASE_PX_TO_METER },
                uCurveRadiusH: { value: READING_RADIUS_H_M },
                uCurveRadiusV: { value: READING_RADIUS_V_M },
                uBoardAnchorZ: { value: READING_MID_Z_M },
                uStageCenterY: { value: STAGE_CENTER_Y_M },
                uDepthScale: { value: 1.0 },
                uOverviewT: { value: 0 },
                uRibbonHalfWidthPx: { value: 6.5 },
                uAccentColor: { value: new THREE.Color('#38bdf8') },
                uSecondaryColor: { value: new THREE.Color('#94a3b8') },
                uMasterOpacity: { value: 1.0 },
            },
            transparent: true,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            depthTest: true,
            side: THREE.DoubleSide,
            toneMapped: false,
        }),
        [],
    );

    const blockMaterials = useMemo(
        () => BLOCK_SLOT_INDICES.map(() => new THREE.ShaderMaterial({
            vertexShader: CURVED_BOARD_VERT,
            fragmentShader: CURVED_BLOCK_FRAG,
            uniforms: {
                uRectCenter: { value: new THREE.Vector2(0, 0) },
                uRectSize: { value: new THREE.Vector2(100, 40) },
                uCameraXY: { value: new THREE.Vector2(0, 0) },
                uBoardScaleM: { value: FUME_BASE_PX_TO_METER },
                uCurveRadiusH: { value: READING_RADIUS_H_M },
                uCurveRadiusV: { value: READING_RADIUS_V_M },
                uBoardAnchorZ: { value: READING_MID_Z_M },
                uStageCenterY: { value: STAGE_CENTER_Y_M },
                uRadialOffsetM: { value: FAR_WAITING_OFFSET_M },
                uLocalRotation: { value: 0 },
                uMap: { value: fallbackBlackTex as THREE.Texture },
                uMode: { value: 0 },
                uOpacity: { value: 0 },
                uGlowOpacity: { value: 0 },
                uSoftFocusMix: { value: 0 },
                uBodyColor: { value: new THREE.Color('#f1f5f9') },
                uGlowColor: { value: new THREE.Color('#38bdf8') },
            },
            transparent: true,
            depthWrite: false,
            depthTest: true,
            side: THREE.DoubleSide,
            toneMapped: false,
        })),
        [fallbackBlackTex],
    );

    const haloMaterials = useMemo(
        () => HALO_SLOT_INDICES.map(() => new THREE.ShaderMaterial({
            vertexShader: CURVED_BOARD_VERT,
            fragmentShader: CURVED_HALO_FRAG,
            uniforms: {
                uRectCenter: { value: new THREE.Vector2(0, 0) },
                uRectSize: { value: new THREE.Vector2(300, 300) },
                uCameraXY: { value: new THREE.Vector2(0, 0) },
                uBoardScaleM: { value: FUME_BASE_PX_TO_METER },
                uCurveRadiusH: { value: READING_RADIUS_H_M },
                uCurveRadiusV: { value: READING_RADIUS_V_M },
                uBoardAnchorZ: { value: READING_MID_Z_M },
                uStageCenterY: { value: STAGE_CENTER_Y_M },
                uRadialOffsetM: { value: -1.25 },
                uLocalRotation: { value: 0 },
                uMap: { value: haloTextures.ring as THREE.Texture },
                uColorA: { value: new THREE.Color('#94a3b8') },
                uColorB: { value: new THREE.Color('#38bdf8') },
                uOpacity: { value: 0 },
            },
            transparent: true,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            depthTest: true,
            side: THREE.DoubleSide,
            toneMapped: false,
        })),
        [haloTextures],
    );

    const stampMaterials = useMemo(
        () => STAMP_SLOT_INDICES.map(() => new THREE.ShaderMaterial({
            vertexShader: CURVED_BOARD_VERT,
            fragmentShader: CURVED_STAMP_FRAG,
            uniforms: {
                uRectCenter: { value: new THREE.Vector2(0, 0) },
                uRectSize: { value: new THREE.Vector2(36, 36) },
                uCameraXY: { value: new THREE.Vector2(0, 0) },
                uBoardScaleM: { value: FUME_BASE_PX_TO_METER },
                uCurveRadiusH: { value: READING_RADIUS_H_M },
                uCurveRadiusV: { value: READING_RADIUS_V_M },
                uBoardAnchorZ: { value: READING_MID_Z_M },
                uStageCenterY: { value: STAGE_CENTER_Y_M },
                uRadialOffsetM: { value: NEAR_ACTIVE_OFFSET_M + STAMP_EXTRA_LIFT_REST_M },
                uLocalRotation: { value: 0 },
                uSizePx: { value: new THREE.Vector2(36, 36) },
                uColor: { value: new THREE.Color('#38bdf8') },
                uOpacity: { value: 0 },
            },
            transparent: true,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            depthTest: true,
            side: THREE.DoubleSide,
            toneMapped: false,
        })),
        [],
    );

    const threadsMeshRef = useRef<THREE.Mesh | null>(null);
    const blockMeshRefs = useRef<Array<THREE.Mesh | null>>([]);
    const haloMeshRefs = useRef<Array<THREE.Mesh | null>>([]);
    const stampMeshRefs = useRef<Array<THREE.Mesh | null>>([]);

    const blockDepthStateRef = useRef<Map<string, { liftM: number; softFocus: number }>>(new Map());
    const smoothedAnchorZRef = useRef(READING_MID_Z_M);
    const smoothedRadiusHRef = useRef(READING_RADIUS_H_M);
    const smoothedRadiusVRef = useRef(READING_RADIUS_V_M);
    const smoothedOverviewTRef = useRef(0);
    const smoothedVaultZRef = useRef(0);
    const frameCounterRef = useRef(0);

    useEffect(() => () => {
        clearStaticBlockCache();
        subtitleRasterCache.disposeAll();
        curvedPatchGeom.dispose();
        fallbackBlackTex.dispose();
        threadsMaterial.dispose();
        Object.values(haloTextures).forEach(tex => tex.dispose());
        blockMaterials.forEach(mat => mat.dispose());
        haloMaterials.forEach(mat => mat.dispose());
        stampMaterials.forEach(mat => mat.dispose());
        if (liveBuffersRef.current) {
            liveBuffersRef.current.forEach(buf => {
                buf.texture.dispose();
                buf.canvas.width = 0;
                buf.canvas.height = 0;
            });
            liveBuffersRef.current = null;
        }
    }, [
        blockMaterials,
        curvedPatchGeom,
        fallbackBlackTex,
        haloMaterials,
        haloTextures,
        stampMaterials,
        subtitleRasterCache,
        threadsMaterial,
    ]);

    const subtitleRuntime = useMemo(() => {
        const activeLine = lines[currentLineIndex] ?? null;
        const timeNow = currentTime.get();
        const recentCompletedLine = getRecentCompletedLine({
            lines,
            currentLineIndex,
            currentTime: timeNow,
            getLineEndTime: getLineRenderEndTime,
        });
        return {
            activeLine,
            recentCompletedLine,
            nextLines: getSubtitleNextLines(lines, currentLineIndex, recentCompletedLine),
        };
    }, [currentLineIndex, currentTime, lines]);

    const candidateScratchRef = useRef<Array<{
        block: FumeBlock;
        timing: FumeBlockTiming;
        priority: number;
    }>>([]);
    const stampScratchRef = useRef<ActivePrintStampSpec[]>([]);
    const primColorObj = useMemo(() => new THREE.Color(), []);
    const secColorObj = useMemo(() => new THREE.Color(), []);
    const accColorObj = useMemo(() => new THREE.Color(), []);

    useFrame((state, delta) => {
        const dt = clamp(delta, 1 / 240, 0.05);
        const nowMs = performance.now();
        const time = currentTime.get();
        frameCounterRef.current += 1;
        const frameNo = frameCounterRef.current;

        subtitleRasterCache.pumpPrewarm(state.gl, 0.85);

        primColorObj.set(vrTheme.primaryColor);
        secColorObj.set(vrTheme.secondaryColor);
        accColorObj.set(vrTheme.accentColor);

        if (article && prewarmCursorRef.current < article.blocks.length) {
            const startWarm = performance.now();
            let warmed = 0;
            while (prewarmCursorRef.current < article.blocks.length && warmed < 3) {
                const blk = article.blocks[prewarmCursorRef.current]!;
                prewarmCursorRef.current += 1;
                if (!staticBlockCacheRef.current.has(blk.id)) {
                    const built = buildStaticFumeBlockRaster(blk, vrTheme);
                    built.gpuUploaded = true;
                    staticBlockCacheRef.current.set(blk.id, built);
                    try {
                        state.gl.initTexture(built.texture);
                    } catch {
                        // Ignore context loss
                    }
                    warmed += 1;
                }
                if (performance.now() - startWarm >= 1.4) {
                    break;
                }
            }
        }

        const audioLevels: FumeBackgroundAudioLevels = {
            power: !paused && !staticMode ? audioPower.get() : 0,
            bass: !paused && !staticMode ? audioBands.bass.get() : 0,
            lowMid: !paused && !staticMode ? audioBands.lowMid.get() : 0,
            mid: !paused && !staticMode ? audioBands.mid.get() : 0,
            vocal: !paused && !staticMode ? audioBands.vocal.get() : 0,
            treble: !paused && !staticMode ? audioBands.treble.get() : 0,
        };

        let shouldShowOverview = false;
        let overviewTextRestoreProgress = 0;
        const cameraState = cameraStateRef.current;

        if (article) {
            syncFumeCameraToArticle(cameraState, article);
            if (!paused) {
                const res = stepFumeCamera(cameraState, {
                    article,
                    time,
                    now: nowMs,
                    dt,
                    lineIndex: lines.length > 0 ? currentLineIndexRef.current : 0,
                    viewport: CAMERA_VIEWPORT,
                    overviewCamera,
                    overviewStartTime,
                    cameraSpeed: resolvedFumeTuning.cameraSpeed,
                    cameraTrackingMode: resolvedFumeTuning.cameraTrackingMode,
                    staticMode,
                    animationIntensity: vrTheme.animationIntensity,
                });
                shouldShowOverview = res.shouldShowOverview;
                overviewTextRestoreProgress = res.overviewTextRestoreProgress;
            } else {
                shouldShowOverview = overviewCamera !== null && time >= overviewStartTime;
                overviewTextRestoreProgress = shouldShowOverview ? 1 : 0;
            }
        }

        const cam = cameraState.camera;
        const retarget = cameraState.retarget;
        const rawScale = article ? cam.scale : 1.0;

        const paperLeft = article ? article.paperBounds.left : 0;
        const paperRight = article ? article.paperBounds.right : 2400;
        const paperTop = article ? article.paperBounds.top : 0;
        const paperBottom = article ? article.paperBounds.bottom : 1200;
        const paperCenterX = (paperLeft + paperRight) * 0.5;
        const paperCenterY = (paperTop + paperBottom) * 0.5;
        const paperSpanW = Math.max(600, paperRight - paperLeft + 180);
        const paperSpanH = Math.max(400, paperBottom - paperTop + 160);

        // 1) 终章三幕合一全景进度 overviewT
        const targetOverviewT = shouldShowOverview ? 1.0 : 0.0;
        smoothedOverviewTRef.current = THREE.MathUtils.damp(smoothedOverviewTRef.current, targetOverviewT, 3.8, dt);
        const overviewT = smoothedOverviewTRef.current;
        // 三层同心纵深比例：平时 100% 展开 2 米纵深穿梭，终章归零使三层严丝合缝合拢成同一块全曲丰碑
        const depthScale = 1.0 - overviewT;

        // 2) 跨栏抛物线腾空飞掠纵深后跃 (Parabolic Flight Vault)
        const camVelocityPx = Math.hypot(cam.velocityX, cam.velocityY);
        const retargetPhase = clamp((time - retarget.startedAt) / Math.max(0.05, retarget.duration), 0, 1);
        const retargetJumpPx = Math.hypot(cam.focusX - retarget.fromX, cam.focusY - retarget.fromY);
        const bridgeArc = retargetPhase < 1 ? Math.sin(retargetPhase * Math.PI) * clamp((retargetJumpPx - 260) / 1100, 0, 1) : 0;
        const velocityVault = clamp((camVelocityPx - 450) / 3600, 0, 1);
        const targetVaultZ = -1.35 * Math.max(bridgeArc, velocityVault * 0.72) * depthScale;
        smoothedVaultZRef.current = THREE.MathUtils.damp(smoothedVaultZRef.current, targetVaultZ, 7.5, dt);

        const targetAnchorZ = mix(READING_MID_Z_M, OVERVIEW_UNIFIED_Z_M, overviewT) + smoothedVaultZRef.current;
        const targetRadiusH = mix(READING_RADIUS_H_M, OVERVIEW_RADIUS_H_M, overviewT);
        const targetRadiusV = mix(READING_RADIUS_V_M, OVERVIEW_RADIUS_V_M, overviewT);
        smoothedAnchorZRef.current = THREE.MathUtils.damp(smoothedAnchorZRef.current, targetAnchorZ, 5.5, dt);
        smoothedRadiusHRef.current = THREE.MathUtils.damp(smoothedRadiusHRef.current, targetRadiusH, 4.6, dt);
        smoothedRadiusVRef.current = THREE.MathUtils.damp(smoothedRadiusVRef.current, targetRadiusV, 4.6, dt);

        const anchorZ = smoothedAnchorZRef.current;
        const radiusH = smoothedRadiusHRef.current;
        const radiusV = smoothedRadiusVRef.current;

        // 阅读态释放大胆镜头缩放张力 + 正唱焦点 100% 居中锁定；终章全景缩至辽阔剧场比例
        const readingZoomFactor = mix(0.86, 1.34, clamp((rawScale - 0.75) / 1.40, 0, 1));
        const readingScaleM = FUME_BASE_PX_TO_METER * readingZoomFactor;
        const finaleFitScaleM = Math.min(
            4.30 / paperSpanW,
            2.42 / paperSpanH,
        );
        const boardScaleM = mix(readingScaleM, finaleFitScaleM, overviewT);

        // 阅读态 0.92 高权重锁定正唱词块至正前方（配合 1.84m 近景飞升特写极具冲击力），终章平滑归中全板中心
        const panFollow = mix(0.92, 0.0, overviewT);
        const viewCamX = mix(paperCenterX, cam.x, panFollow);
        const viewCamY = mix(paperCenterY, cam.y, panFollow);

        // ====================================================================
        // A) 远景几何光环层 (!disableGeometricBackground)
        // ====================================================================
        const showGeoHalo = !staticMode
            && !resolvedFumeTuning.disableGeometricBackground
            && resolvedFumeTuning.backgroundObjectOpacity > 0.005;

        if (showGeoHalo) {
            const bgView = resolveFumeBackgroundView(backgroundScene, {
                ...cam,
                x: viewCamX,
                y: viewCamY,
            }, CAMERA_VIEWPORT);
            const bgScaleM = boardScaleM * 0.96;
            const objOpacityMul = clamp(resolvedFumeTuning.backgroundObjectOpacity * 2.0, 0, 2.0);
            const shapeCount = Math.min(MAX_HALO_SLOTS, backgroundScene.shapes.length);

            for (let i = 0; i < MAX_HALO_SLOTS; i += 1) {
                const mesh = haloMeshRefs.current[i];
                if (!mesh) continue;
                if (i >= shapeCount) {
                    mesh.visible = false;
                    continue;
                }

                const shape = backgroundScene.shapes[i]!;
                const bandVal = shape.audioBand ? audioLevels[shape.audioBand] : undefined;
                const audioNorm = bandVal === undefined ? 0 : clamp((bandVal - 10) / 190, 0, 1);
                const audioScale = bandVal === undefined ? 1 : mix(0.95, 1.45, audioNorm);
                const audioOpacity = bandVal === undefined ? 1 : mix(0.85, 1.55, audioNorm);

                const finalOpacity = clamp(shape.opacity * audioOpacity * objOpacityMul, 0, 0.44);
                if (finalOpacity <= 0.003) {
                    mesh.visible = false;
                    continue;
                }

                const layerResponse = mix(0.58, 1.16, shape.depth);
                const parallaxStrength = 0.72;
                const px = shape.x + (bgView.backgroundCameraX - bgView.backgroundCenterX) * (1 - layerResponse) * parallaxStrength;
                const py = shape.y + (bgView.backgroundCameraY - bgView.backgroundCenterY) * (1 - layerResponse) * parallaxStrength;

                const u = haloMaterials[i]!.uniforms;
                u.uRectCenter.value.set(px, py);
                u.uRectSize.value.set(shape.width * audioScale * 1.28, shape.height * audioScale * 1.28);
                u.uCameraXY.value.set(bgView.backgroundCameraX, bgView.backgroundCameraY);
                u.uBoardScaleM.value = bgScaleM;
                u.uCurveRadiusH.value = radiusH;
                u.uCurveRadiusV.value = radiusV;
                u.uBoardAnchorZ.value = anchorZ;
                u.uStageCenterY.value = STAGE_CENTER_Y_M;
                u.uRadialOffsetM.value = mix(-1.45, -1.12, shape.depth) * depthScale - 0.14;
                u.uLocalRotation.value = shape.rotation + time * shape.rotationSpeed;
                u.uMap.value = haloTextures[shape.kind];

                if (shape.color === 'accent') {
                    u.uColorA.value.copy(secColorObj).lerp(accColorObj, 0.45);
                    u.uColorB.value.copy(accColorObj);
                } else {
                    u.uColorA.value.copy(secColorObj);
                    u.uColorB.value.copy(secColorObj).lerp(accColorObj, 0.55);
                }
                u.uOpacity.value = finalOpacity;
                mesh.visible = true;
            }
        } else {
            for (let i = 0; i < MAX_HALO_SLOTS; i += 1) {
                const mesh = haloMeshRefs.current[i];
                if (mesh) mesh.visible = false;
            }
        }

        // ====================================================================
        // B) 句间弧面流光引线层（Constellation Light Threads）
        // ====================================================================
        if (threadsMeshRef.current) {
            if (!article || !threadsGeom || !showText) {
                threadsMeshRef.current.visible = false;
            } else {
                const tu = threadsMaterial.uniforms;
                tu.uTime.value = time;
                tu.uCameraXY.value.set(viewCamX, viewCamY);
                tu.uBoardScaleM.value = boardScaleM;
                tu.uCurveRadiusH.value = radiusH;
                tu.uCurveRadiusV.value = radiusV;
                tu.uBoardAnchorZ.value = anchorZ;
                tu.uStageCenterY.value = STAGE_CENTER_Y_M;
                tu.uDepthScale.value = depthScale;
                tu.uOverviewT.value = overviewT;
                tu.uAccentColor.value.copy(accColorObj);
                tu.uSecondaryColor.value.copy(secColorObj);
                tu.uMasterOpacity.value = 1.0;
                threadsMeshRef.current.visible = true;
            }
        }

        // ====================================================================
        // C) 无边框三层同心景深穿梭词块层 & 近景 3D 活字落印层
        // ====================================================================
        if (!article || !showText) {
            for (let i = 0; i < MAX_BLOCK_SLOTS; i += 1) {
                const m = blockMeshRefs.current[i];
                if (m) m.visible = false;
            }
            for (let i = 0; i < MAX_STAMP_SLOTS; i += 1) {
                const m = stampMeshRefs.current[i];
                if (m) m.visible = false;
            }
            return;
        }

        const candidates = candidateScratchRef.current;
        candidates.length = 0;

        for (let i = 0; i < article.blocks.length; i += 1) {
            const block = article.blocks[i]!;
            const cx = block.x + block.width * 0.5;
            const cy = block.y + block.height * 0.5;

            const nextLineStart = effectiveLines[block.sourceLineIndex + 1]?.startTime ?? null;
            const timing = resolveFumeBlockTiming(
                block,
                time,
                nextLineStart,
                resolvedFumeTuning.textHoldRatio,
            );

            const distFromFocus = Math.hypot((cx - viewCamX) * boardScaleM, (cy - viewCamY) * boardScaleM);
            const stateBias = timing.staticState === null
                ? -1000
                : timing.staticState === 'passed'
                    ? -10
                    : 0;
            candidates.push({
                block,
                timing,
                priority: stateBias + distFromFocus,
            });
        }

        if (candidates.length > MAX_BLOCK_SLOTS) {
            candidates.sort((a, b) => a.priority - b.priority);
            candidates.length = MAX_BLOCK_SLOTS;
        }

        const { activeGlowBoost, passedGlowBase } = resolveFumeGlowBases(
            vrTheme.animationIntensity,
            resolvedFumeTuning.glowIntensity,
        );
        const showPrintStamp = !resolvedFumeTuning.hidePrintSymbols;
        const activeStamps = stampScratchRef.current;
        activeStamps.length = 0;

        const liveBuffers = liveBuffersRef.current ?? [];

        const acquireLiveBuffer = (blockId: string): LiveFumeBlockBuffer | null => {
            if (liveBuffers.length === 0) return null;
            const existing = liveBuffers.find(b => b.boundBlockId === blockId);
            if (existing) {
                existing.lastUsedFrame = frameNo;
                return existing;
            }
            let oldest = liveBuffers[0]!;
            for (let i = 1; i < liveBuffers.length; i += 1) {
                if (liveBuffers[i]!.lastUsedFrame < oldest.lastUsedFrame) {
                    oldest = liveBuffers[i]!;
                }
            }
            oldest.boundBlockId = blockId;
            oldest.lastUsedFrame = frameNo;
            return oldest;
        };

        for (let slotIdx = 0; slotIdx < MAX_BLOCK_SLOTS; slotIdx += 1) {
            const mesh = blockMeshRefs.current[slotIdx];
            if (!mesh) continue;

            if (slotIdx >= candidates.length) {
                mesh.visible = false;
                continue;
            }

            const { block, timing } = candidates[slotIdx]!;
            const isLivePrinting = timing.staticState === null;
            const isStrictlyActive = time >= block.line.startTime && time <= timing.linePassCutoffTime;
            // 开唱前 0.30s 配合飞来的弧面流光引线提前从 -3.82m 远幕向 -1.84m 近景舞台飞升！
            const isPreRising = !isStrictlyActive
                && timing.staticState === 'waiting'
                && (block.line.startTime - time) <= 0.30
                && (block.line.startTime - time) >= 0;

            let rawTargetOffsetM: number;
            let rawTargetSoftFocus: number;
            if (isStrictlyActive) {
                rawTargetOffsetM = NEAR_ACTIVE_OFFSET_M;
                rawTargetSoftFocus = 0.0;
            } else if (isPreRising) {
                const riseP = 1 - clamp((block.line.startTime - time) / 0.30, 0, 1);
                rawTargetOffsetM = mix(FAR_WAITING_OFFSET_M, NEAR_ACTIVE_OFFSET_M * 0.78, easeOutCubic(riseP));
                rawTargetSoftFocus = mix(0.42, 0.0, riseP);
            } else if (isLivePrinting) {
                // 刚唱完处于色彩余晖期：从 +0.92m 近景温柔缓降向 0.0m 中景层
                rawTargetOffsetM = NEAR_ACTIVE_OFFSET_M * 0.36;
                rawTargetSoftFocus = 0.0;
            } else if (timing.staticState === 'passed') {
                rawTargetOffsetM = MID_PASSED_OFFSET_M;
                rawTargetSoftFocus = 0.08;
            } else {
                rawTargetOffsetM = FAR_WAITING_OFFSET_M;
                rawTargetSoftFocus = 0.42;
            }

            let dState = blockDepthStateRef.current.get(block.id);
            if (!dState) {
                dState = { liftM: rawTargetOffsetM, softFocus: rawTargetSoftFocus };
                blockDepthStateRef.current.set(block.id, dState);
            } else {
                const dampSpeed = isStrictlyActive || isPreRising ? 8.8 : 4.6;
                dState.liftM = THREE.MathUtils.damp(dState.liftM, rawTargetOffsetM, dampSpeed, dt);
                dState.softFocus = THREE.MathUtils.damp(dState.softFocus, rawTargetSoftFocus, 6.5, dt);
            }

            const effectiveRadialOffsetM = dState.liftM * depthScale;
            const effectiveSoftFocus = dState.softFocus * depthScale;

            const mat = blockMaterials[slotIdx]!;
            const u = mat.uniforms;
            u.uCameraXY.value.set(viewCamX, viewCamY);
            u.uBoardScaleM.value = boardScaleM;
            u.uCurveRadiusH.value = radiusH;
            u.uCurveRadiusV.value = radiusV;
            u.uBoardAnchorZ.value = anchorZ;
            u.uStageCenterY.value = STAGE_CENTER_Y_M;
            u.uRadialOffsetM.value = effectiveRadialOffsetM;
            u.uLocalRotation.value = 0;

            let drawnAsLive = false;
            if (isLivePrinting) {
                const liveBuf = acquireLiveBuffer(block.id);
                if (liveBuf) {
                    const glowPadPx = Math.ceil(
                        Math.max(
                            block.fontPx * 0.65,
                            (12 + block.fontPx * 0.7) * Math.max(resolvedFumeTuning.glowIntensity, 1),
                            24,
                        ),
                    );
                    const totalLogicW = block.width + glowPadPx * 2;
                    const totalLogicH = block.height + glowPadPx * 2;
                    const reqDevW = Math.max(32, Math.ceil(totalLogicW * LIVE_RASTER_SCALE));
                    const reqDevH = Math.max(32, Math.ceil(totalLogicH * LIVE_RASTER_SCALE));

                    ensureLiveBufferCapacity(liveBuf, reqDevW, reqDevH);

                    const scaleX = liveBuf.capW / totalLogicW;
                    const scaleY = liveBuf.capH / totalLogicH;
                    const leftOrigin = block.x - glowPadPx;
                    const topOrigin = block.y - glowPadPx;

                    const ctx = liveBuf.ctx;
                    ctx.setTransform(1, 0, 0, 1, 0, 0);
                    ctx.clearRect(0, 0, liveBuf.capW, liveBuf.capH);
                    ctx.setTransform(scaleX, 0, 0, scaleY, -leftOrigin * scaleX, -topOrigin * scaleY);

                    drawFumeLiveBlock(ctx, block, timing, {
                        time,
                        theme: vrTheme,
                        glowIntensity: resolvedFumeTuning.glowIntensity,
                        activeGlowBoost,
                        passedGlowBase,
                        showPrintStamp: false,
                    });
                    liveBuf.texture.needsUpdate = true;

                    u.uRectCenter.value.set(block.x + block.width * 0.5, block.y + block.height * 0.5);
                    u.uRectSize.value.set(totalLogicW, totalLogicH);
                    u.uMap.value = liveBuf.texture;
                    u.uMode.value = 1.0;
                    u.uOpacity.value = 1.0;
                    u.uGlowOpacity.value = 0.0;
                    u.uSoftFocusMix.value = 0.0;
                    mesh.renderOrder = 16;
                    mesh.visible = true;
                    drawnAsLive = true;

                    if (showPrintStamp) {
                        collectActivePrintStamps(
                            block,
                            timing,
                            time,
                            vrTheme,
                            effectiveRadialOffsetM,
                            activeStamps,
                        );
                    }
                }
            }

            if (!drawnAsLive) {
                let staticRaster = staticBlockCacheRef.current.get(block.id);
                if (!staticRaster) {
                    staticRaster = buildStaticFumeBlockRaster(block, vrTheme);
                    staticBlockCacheRef.current.set(block.id, staticRaster);
                }

                // 远景未唱层保留通透深邃的暗刻星影 (0.125 ~ 0.18)，预飞升瞬间渐亮；已唱层驻留中景温润余光
                let bodyOpacity = block.variant === 'hero' ? 0.18 : 0.125;
                if (isPreRising) {
                    const riseP = 1 - clamp((block.line.startTime - time) / 0.30, 0, 1);
                    bodyOpacity = mix(bodyOpacity, 0.38, riseP);
                }
                let glowOpacity = 0;

                if (timing.staticState === 'passed') {
                    const standardStyle = resolvePassedTextStyle(block.variant, 'standard');
                    const dimmedFloor = block.variant === 'hero' ? 0.24 : 0.17;
                    if (timing.effectiveTextHoldStyle === 'dimmed') {
                        const passedAt = timing.lineEndTime + timing.colorTrailDuration;
                        const baseDim = resolvePassedDimAmount(time, passedAt, passedFadeDuration);
                        const dimAmount = baseDim * (1 - overviewTextRestoreProgress);
                        bodyOpacity = mix(standardStyle.opacity, dimmedFloor, dimAmount);
                        glowOpacity = mix(
                            clamp(0.30 * passedGlowBase * standardStyle.glowMultiplier, 0, 0.68),
                            0,
                            dimAmount,
                        );
                    } else {
                        bodyOpacity = standardStyle.opacity;
                        glowOpacity = clamp(0.30 * passedGlowBase * standardStyle.glowMultiplier, 0, 0.68);
                    }
                }

                u.uRectCenter.value.set(block.x + block.width * 0.5, block.y + block.height * 0.5);
                u.uRectSize.value.set(staticRaster.totalWidthPx, staticRaster.totalHeightPx);
                u.uMap.value = staticRaster.texture;
                u.uMode.value = 0.0;
                u.uOpacity.value = bodyOpacity;
                u.uGlowOpacity.value = glowOpacity;
                u.uSoftFocusMix.value = effectiveSoftFocus;
                u.uBodyColor.value.copy(primColorObj);
                u.uGlowColor.value.copy(primColorObj).lerp(accColorObj, 0.28);
                mesh.renderOrder = timing.staticState === 'passed' ? 12 : 9;
                mesh.visible = bodyOpacity > 0.003;
            }
        }

        // 近景焦点层立体活字落印（紧随正唱词块的 +0.92m 近景高度，从更前方敲落）
        for (let i = 0; i < MAX_STAMP_SLOTS; i += 1) {
            const stampMesh = stampMeshRefs.current[i];
            if (!stampMesh) continue;
            if (i >= activeStamps.length) {
                stampMesh.visible = false;
                continue;
            }

            const spec = activeStamps[i]!;
            const su = stampMaterials[i]!.uniforms;
            su.uRectCenter.value.set(spec.centerX, spec.centerY);
            su.uRectSize.value.set(spec.widthPx, spec.heightPx);
            su.uCameraXY.value.set(viewCamX, viewCamY);
            su.uBoardScaleM.value = boardScaleM;
            su.uCurveRadiusH.value = radiusH;
            su.uCurveRadiusV.value = radiusV;
            su.uBoardAnchorZ.value = anchorZ;
            su.uStageCenterY.value = STAGE_CENTER_Y_M;
            su.uRadialOffsetM.value = spec.baseRadialLiftM
                + mix(STAMP_EXTRA_LIFT_DROP_M, STAMP_EXTRA_LIFT_REST_M, spec.dropProgress);
            su.uLocalRotation.value = 0;
            su.uSizePx.value.set(spec.widthPx, spec.heightPx);
            su.uColor.value.set(spec.color);
            su.uOpacity.value = spec.alpha;

            stampMesh.renderOrder = 18;
            stampMesh.visible = true;
        }
    });

    return (
        <group name="spatial-fume-concentric-stage">
            {/* 远景层：3D 矢量几何光环 */}
            {HALO_SLOT_INDICES.map(idx => (
                <mesh
                    key={`fume-halo-${idx}`}
                    ref={(el) => { haloMeshRefs.current[idx] = el; }}
                    geometry={curvedPatchGeom}
                    material={haloMaterials[idx]}
                    visible={false}
                    renderOrder={7}
                    frustumCulled={false}
                />
            ))}

            {/* 句间弧面流光引线与终章星图网络（单 DrawCall，100% 无边框） */}
            {threadsGeom && (
                <mesh
                    ref={threadsMeshRef}
                    geometry={threadsGeom}
                    material={threadsMaterial}
                    visible={false}
                    renderOrder={11}
                    frustumCulled={false}
                />
            )}

            {/* 远/中/近三层同心景深穿梭词块池 (240 槽位，零矩形外框) */}
            {BLOCK_SLOT_INDICES.map(idx => (
                <mesh
                    key={`fume-block-${idx}`}
                    ref={(el) => { blockMeshRefs.current[idx] = el; }}
                    geometry={curvedPatchGeom}
                    material={blockMaterials[idx]}
                    visible={false}
                    renderOrder={10}
                    frustumCulled={false}
                />
            ))}

            {/* 近景焦点层三维立体活字落印池 */}
            {STAMP_SLOT_INDICES.map(idx => (
                <mesh
                    key={`fume-stamp-${idx}`}
                    ref={(el) => { stampMeshRefs.current[idx] = el; }}
                    geometry={curvedPatchGeom}
                    material={stampMaterials[idx]}
                    visible={false}
                    renderOrder={18}
                    frustumCulled={false}
                />
            ))}

            {/* 底部 3D 翻译与下一句提示副字幕层 */}
            <SpatialSubtitleOverlay3D
                showText={showText}
                activeLine={subtitleRuntime.activeLine}
                recentCompletedLine={subtitleRuntime.recentCompletedLine}
                nextLines={subtitleRuntime.nextLines}
                theme={vrTheme}
                subtitleTheme={subtitleTheme}
                lyricsFontScale={lyricsFontScale}
                subtitleFontScale={subtitleFontScale}
                subtitleOverlayOpacity={subtitleOverlayOpacity}
                subtitleOverlayBackground={subtitleOverlayBackground}
                subtitleUpcomingLyricsBlur={subtitleUpcomingLyricsBlur}
                hideTranslationSubtitle={hideTranslationSubtitle}
                subtitleOverlayLayout={subtitleOverlayLayout}
                rasterCache={subtitleRasterCache}
                currentTime={currentTime}
                anchor={SUBTITLE_ANCHOR}
            />
        </group>
    );
};
