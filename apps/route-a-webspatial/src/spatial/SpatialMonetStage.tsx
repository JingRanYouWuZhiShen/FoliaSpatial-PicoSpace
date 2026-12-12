import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { layoutWithLines, prepareWithSegments } from '@chenglou/pretext';
import * as THREE from 'three';
import {
    DEFAULT_MONET_TUNING,
    type Line,
    type SubtitleContentMode,
} from '../types';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import { useVisualizerRuntime } from '../components/visualizer/runtime';
import { buildMonetVisibleLineEntries } from '../components/visualizer/monet/monetLyricsModel';
import {
    monetTextShowsIncoming,
    resolveMonetSongText,
} from '../components/visualizer/monet/monetSongHandoff';
import { resolveMonetChromeVisibility } from '../components/visualizer/monet/tuning';
import { getLineRenderEndTime } from '../utils/lyrics/renderHints';
import { buildLineGraphemeTimeline, splitLyricGraphemes, type GraphemeTiming } from '../utils/lyrics/graphemeTiming';
import { MONET_SCROLL_SPRING, resolveMonetFillWidth, resolveMonetGlow } from '../components/visualizer/monet/monetLyricMotion';
import {
    resolveLyricSubtitleTracks,
    resolveSubtitleContentMode,
} from '../utils/lyrics/alternateText';
import {
    resolveThemeFontStack,
    resolveThemeFontWeight,
    resolveThemeTranslationFontStack,
} from '../utils/fontStacks';
import { getOriginalCoverUrl } from '../utils/coverUrl';
import { SpatialInteractiveMesh } from './SpatialXrInputSystem';
import { usePicoSpatialStore } from './usePicoSpatialStore';
import { loadCorsSafeImage } from './spatialCoverLoader';
import {
    MONET_DECOR_COUNT,
    MONET_DEFAULT_DECOR_ICONS,
    buildMonetDecorSlots,
    loadMonetDecorIcons,
    monetIntroProgress,
    rasterMonetIconTexture,
    updateMonetDecorSprite,
} from './spatialMonetDecor';
import { RASTER_DPI_SCALE, STAGE_PX_TO_METER } from './spatialLyricRaster';

// src/spatial/SpatialMonetStage.tsx
// 「莫奈 (monet)」原生 3D 空间画廊舞台（V2 真机校准版）：
// - 左右双翼微夹角布局：左翼 3D 海报头 + 7 槽位无重影滚动歌词池 (+7.5° 内倾) 与右翼无边框悬浮圆角封面 (-11.5° 内倾) 呈 ~19° 环抱夹角；
// - 纯黑实底预烘焙三通道文字掩码：彻底根除透明 Canvas 非预乘 Alpha 造成的文字灰色贴纸边框，发光清透自然；
// - 无边框立体封面 + 暗场柔和背影：彻底去除突出的半透明发光外框，仅保留封面正下方一小片四边椭圆羽化的局部水波倒影；
// - 严格分区防重叠：上移海报标题区、下沉歌词滚动锚点，并加入歌词轨顶部空间渐隐天花板，100% 杜绝上方歌词与歌名标题重叠。

const LEFT_WING_X = -0.60;
const LEFT_WING_Y = 0.17;
const LEFT_WING_Z = -2.48;
const LEFT_WING_YAW = THREE.MathUtils.degToRad(7.5);

const RIGHT_WING_X = 0.72;
const RIGHT_WING_Y = 0.18;
const RIGHT_WING_Z = -2.38;
const RIGHT_WING_YAW = THREE.MathUtils.degToRad(-11.5);

// 严格垂直分区坐标（局部米坐标）：标题底沿 >= +0.39m，歌词轨顶部渐隐上限 <= +0.32m，永不重叠
const HEADER_CENTER_Y = 0.58;
const LYRIC_ANCHOR_Y = -0.14;
const RAIL_TOP_FADE_START_Y = 0.21;
const RAIL_TOP_HARD_CEILING_Y = 0.34;
const RAIL_BOTTOM_FADE_START_Y = -0.50;
const RAIL_BOTTOM_HARD_FLOOR_Y = -0.63;
const SPECTRUM_Y = -0.77;

const RAIL_POOL_SIZE = 7;
const POOL_SLOTS = Array.from({ length: RAIL_POOL_SIZE }, (_, i) => i);
const RAIL_MAX_WIDTH_PX = 620;

const SPECTRUM_BAR_COUNT = 44;
const SPECTRUM_WIDTH_M = 0.86;
const SPECTRUM_MAX_HEIGHT_M = 0.15;

// ============================================================================
// 1. 频谱采样包络（与 2D AudioOverlay.tsx 同源对数频段曲线）
// ============================================================================

const buildSpectrumAnchors = (bands: number[]) => {
    const [bass, lowMid, mid, vocal, treble] = bands;
    return [
        bass * 1.08,
        bass * 0.96,
        bass * 0.74 + lowMid * 0.26,
        lowMid,
        lowMid * 0.58 + mid * 0.42,
        mid,
        mid * 0.42 + vocal * 0.58,
        vocal,
        vocal * 0.48 + treble * 0.52,
        treble,
        treble * 0.82,
    ].map(v => Math.max(0, Math.min(1, v)));
};

const sampleSpectrumProfile = (bands: number[], normalizedIndex: number): number => {
    const clampedIndex = Math.max(0, Math.min(1, normalizedIndex));
    const anchors = buildSpectrumAnchors(bands);
    const logIndex = Math.log10(1 + clampedIndex * 9);
    const scaledIndex = logIndex * (anchors.length - 1);
    const lowerIndex = Math.floor(scaledIndex);
    const upperIndex = Math.min(lowerIndex + 1, anchors.length - 1);
    const t = scaledIndex - lowerIndex;
    const interpolated = (anchors[lowerIndex] ?? 0) * (1 - t) + (anchors[upperIndex] ?? 0) * t;
    const contour =
        0.92
        + Math.sin(clampedIndex * Math.PI * 3.4 - Math.PI * 0.3) * 0.08
        + Math.sin(clampedIndex * Math.PI * 9.2 + Math.PI * 0.2) * 0.035;
    return Math.max(0, Math.min(1, interpolated * contour));
};

const sampleRawSpectrum = (raw: Uint8Array, normalizedIndex: number): number => {
    const minBin = 6;
    if (raw.length <= minBin) return 0;
    const clamped = Math.max(0, Math.min(1, normalizedIndex));
    const usable = Math.max(1, raw.length - minBin);
    const center = minBin + Math.expm1(clamped * Math.log(usable + 1));
    const radius = Math.max(1, Math.round(5 - (1 - Math.abs(clamped - 0.5) * 2) * 3));
    const start = Math.max(minBin, Math.floor(center - radius));
    const end = Math.min(raw.length - 1, Math.ceil(center + radius));
    let sum = 0;
    let wSum = 0;
    for (let i = start; i <= end; i += 1) {
        const w = Math.max(0.1, 1 - Math.abs(i - center) / (radius + 1));
        sum += raw[i] * w;
        wSum += w;
    }
    const avg = wSum > 0 ? sum / wSum : 0;
    const floor = 16 + (1 - clamped) * 12;
    const norm = Math.max(0, Math.min(1, (avg - floor) / (255 - floor)));
    const power = 1.8 + (1 - clamped) * 0.4;
    return Math.max(0, Math.min(1, Math.pow(norm, power) * (0.52 + clamped * 0.62)));
};

// ============================================================================
// 2. 纯黑实底左/右对齐三通道无重影歌词贴图（R=锐利字芯, G=真高斯柔焦, B=轻柔空气微光）
// ============================================================================

interface MonetLineRasterEntry {
    key: string;
    texture: THREE.CanvasTexture;
    widthM: number;
    heightM: number;
    mainRowBottomV: number;
    mainFontPx: number;
    /** Karaoke metadata (active lines only; rowCount = 0 otherwise). */
    rowCount: number;
    rowX0: Float32Array;
    rowW: Float32Array;
    /** Grapheme index range [first, last) of each main row, into `offsets`. */
    rowFirst: Int32Array;
    rowLast: Int32Array;
    /** Cumulative measured advance (px) per grapheme boundary; length = graphemes + 1. */
    offsets: number[];
    mainTopV: number;
    rowHV: number;
}

const MONET_MAX_MAIN_ROWS = 5;
let monetMeasureCtx: CanvasRenderingContext2D | null = null;
const getMeasureCtx = (): CanvasRenderingContext2D => {
    if (!monetMeasureCtx) monetMeasureCtx = document.createElement('canvas').getContext('2d')!;
    return monetMeasureCtx;
};

let monetBlurScratch: HTMLCanvasElement | null = null;
let monetGlowScratch: HTMLCanvasElement | null = null;

const ensureScratch = (which: 'blur' | 'glow', w: number, h: number): HTMLCanvasElement => {
    let c = which === 'blur' ? monetBlurScratch : monetGlowScratch;
    if (!c) {
        c = document.createElement('canvas');
        if (which === 'blur') monetBlurScratch = c;
        else monetGlowScratch = c;
    }
    if (c.width < w) c.width = Math.ceil(w * 1.2);
    if (c.height < h) c.height = Math.ceil(h * 1.2);
    return c;
};

const buildMonetAlignedRaster = (params: {
    key: string;
    line: Line;
    isActive: boolean;
    alignRight: boolean;
    mainFontPx: number;
    transFontPx: number;
    mainFontStack: string;
    transFontStack: string;
    mainWeight: number;
    transWeight: number;
    subtitleMode: SubtitleContentMode;
}): MonetLineRasterEntry => {
    const {
        key,
        line,
        isActive,
        alignRight,
        mainFontPx,
        transFontPx,
        mainFontStack,
        transFontStack,
        mainWeight,
        transWeight,
        subtitleMode,
    } = params;

    const mainFontSpec = `${mainWeight} ${mainFontPx}px ${mainFontStack}`;
    const mainLineH = Math.round(mainFontPx * 1.22);
    const preparedMain = prepareWithSegments(line.fullText?.trim() || '♪', mainFontSpec);
    const rawMainLines = layoutWithLines(preparedMain, RAIL_MAX_WIDTH_PX, mainLineH).lines;
    const mainLines = isActive ? rawMainLines.slice(0, 5) : rawMainLines.slice(0, 2);

    const tracks = isActive
        ? resolveLyricSubtitleTracks(line, subtitleMode, text => text.trim().length > 0 && text.trim() !== '//')
        : [];

    const transFontSpec = `${transWeight} ${transFontPx}px ${transFontStack}`;
    const transLineH = Math.round(transFontPx * 1.30);
    const measuredTracks = tracks.map(track => {
        const prep = prepareWithSegments(track.text, transFontSpec);
        const laid = layoutWithLines(prep, RAIL_MAX_WIDTH_PX, transLineH).lines.slice(0, 2);
        return { role: track.role, lines: laid };
    });

    let maxW = 64;
    mainLines.forEach((l) => {
        if (l.width > maxW) maxW = Math.ceil(l.width);
    });
    measuredTracks.forEach((tr) => {
        tr.lines.forEach((l) => {
            if (l.width > maxW) maxW = Math.ceil(l.width);
        });
    });
    const contentW = Math.min(RAIL_MAX_WIDTH_PX, maxW + 10);
    const mainBlockH = Math.max(1, mainLines.length) * mainLineH;
    let subBlockH = 0;
    measuredTracks.forEach((tr, idx) => {
        if (tr.lines.length > 0) {
            subBlockH += (idx === 0 ? 8 : 4) + tr.lines.length * transLineH;
        }
    });

    const padX = 36;
    const padY = 28;
    const paddedW = contentW + padX * 2;
    const paddedH = mainBlockH + subBlockH + padY * 2;

    const dpi = Math.min(2.4, RASTER_DPI_SCALE);
    const cw = Math.min(2048, Math.max(64, Math.ceil(paddedW * dpi)));
    const ch = Math.min(1536, Math.max(48, Math.ceil(paddedH * dpi)));
    const sx = cw / paddedW;
    const sy = ch / paddedH;

    const drawMaskContent = (
        ctx: CanvasRenderingContext2D,
        logicalW: number,
        scaleX: number,
        scaleY: number,
        fillColor: string,
        subAlphaFactor: number,
    ) => {
        ctx.save();
        ctx.scale(scaleX, scaleY);
        ctx.fillStyle = fillColor;
        ctx.textBaseline = 'middle';
        ctx.textAlign = alignRight ? 'right' : 'left';
        const anchorX = alignRight ? logicalW - padX : padX;

        ctx.font = mainFontSpec;
        ctx.globalAlpha = 1.0;
        let yCursor = padY;
        for (let i = 0; i < mainLines.length; i += 1) {
            ctx.fillText(mainLines[i].text, anchorX, yCursor + i * mainLineH + mainLineH * 0.52);
        }
        yCursor += mainBlockH;

        ctx.font = transFontSpec;
        for (let tIdx = 0; tIdx < measuredTracks.length; tIdx += 1) {
            const tr = measuredTracks[tIdx];
            if (tr.lines.length === 0) continue;
            yCursor += tIdx === 0 ? 8 : 4;
            ctx.globalAlpha = (tIdx === 0 ? 0.76 : 0.62) * subAlphaFactor;
            for (let i = 0; i < tr.lines.length; i += 1) {
                ctx.fillText(tr.lines[i].text, anchorX, yCursor + i * transLineH + transLineH * 0.52);
            }
            yCursor += tr.lines.length * transLineH;
        }
        ctx.restore();
    };

    // G 通道：0.44x 离屏纯黑实底真高斯柔焦（消除透明底非预乘 Alpha 边缘硬块）
    const bw = Math.max(16, Math.ceil(cw * 0.44));
    const bh = Math.max(12, Math.ceil(ch * 0.44));
    const blurCanvas = ensureScratch('blur', bw, bh);
    const bCtx = blurCanvas.getContext('2d')!;
    bCtx.fillStyle = '#000000';
    bCtx.fillRect(0, 0, bw + 2, bh + 2);
    bCtx.save();
    bCtx.filter = `blur(${Math.max(1.3, 7.6 * (bw / paddedW)).toFixed(2)}px)`;
    drawMaskContent(bCtx, paddedW, bw / paddedW, bh / paddedH, '#00ff00', 0.9);
    bCtx.filter = 'none';
    bCtx.restore();

    // B 通道：0.34x 离屏纯黑实底宽幅柔和光晕
    const gw = Math.max(16, Math.ceil(cw * 0.34));
    const gh = Math.max(12, Math.ceil(ch * 0.34));
    const glowCanvas = ensureScratch('glow', gw, gh);
    const gCtx = glowCanvas.getContext('2d')!;
    gCtx.fillStyle = '#000000';
    gCtx.fillRect(0, 0, gw + 2, gh + 2);
    gCtx.save();
    gCtx.filter = `blur(${Math.max(2.2, 18.0 * (gw / paddedW)).toFixed(2)}px)`;
    drawMaskContent(gCtx, paddedW, gw / paddedW, gh / paddedH, '#0000ff', 0.45);
    gCtx.filter = 'none';
    gCtx.restore();

    // 主画布：必须先铺满 #000000 不透明黑底，避免 WebGL 非预乘纹理把微弱半透蓝通道还原成 1.0 灰色贴纸边框！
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
    ctx.drawImage(blurCanvas, 0, 0, bw, bh, 0, 0, cw, ch);
    ctx.drawImage(glowCanvas, 0, 0, gw, gh, 0, 0, cw, ch);
    // R 通道：2.4x 原生锐利字形
    drawMaskContent(ctx, paddedW, sx, sy, '#ff0000', 1.0);
    ctx.restore();

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.NoColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;

    const mainRowBottomFraction = (padY + mainBlockH) / paddedH;

    // ---- Karaoke metadata: real measured per-grapheme advances + per-row extents (active line only) ----
    const rowX0 = new Float32Array(MONET_MAX_MAIN_ROWS);
    const rowW = new Float32Array(MONET_MAX_MAIN_ROWS);
    const rowFirst = new Int32Array(MONET_MAX_MAIN_ROWS);
    const rowLast = new Int32Array(MONET_MAX_MAIN_ROWS);
    let offsets: number[] = [0];
    let rowCount = 0;
    if (isActive) {
        const timings = getLineMotionTiming(line).timings;
        const chars = timings.length > 0
            ? timings.map(t => t.char)
            : splitLyricGraphemes(line.fullText?.trim() || '');
        const mctx = getMeasureCtx();
        mctx.font = mainFontSpec;
        offsets = new Array<number>(chars.length + 1);
        offsets[0] = 0;
        const prefix = new Array<number>(chars.length + 1);
        prefix[0] = 0;
        let joined = '';
        for (let i = 0; i < chars.length; i += 1) {
            const adv = /^\s+$/.test(chars[i]) ? Math.max(mctx.measureText(chars[i]).width, mainFontPx * 0.22) : mctx.measureText(chars[i]).width;
            offsets[i + 1] = offsets[i] + Math.max(0.5, adv);
            joined += chars[i];
            prefix[i + 1] = joined.length;
        }
        const graphemeAt = (utf16: number): number => {
            for (let i = 0; i <= chars.length; i += 1) if (prefix[i] >= utf16) return i;
            return chars.length;
        };
        rowCount = Math.min(MONET_MAX_MAIN_ROWS, mainLines.length);
        let cursor = 0;
        for (let r = 0; r < rowCount; r += 1) {
            const rowText = mainLines[r].text;
            let at = joined.indexOf(rowText, cursor);
            if (at < 0) at = cursor;
            const endAt = Math.min(joined.length, at + rowText.length);
            rowFirst[r] = graphemeAt(at);
            rowLast[r] = Math.max(rowFirst[r], graphemeAt(endAt));
            cursor = endAt;
            const wPx = Math.min(mainLines[r].width, paddedW - padX * 2);
            rowW[r] = wPx / paddedW;
            rowX0[r] = alignRight ? (paddedW - padX - wPx) / paddedW : padX / paddedW;
        }
    }

    return {
        key,
        texture,
        widthM: paddedW * STAGE_PX_TO_METER,
        heightM: paddedH * STAGE_PX_TO_METER,
        mainRowBottomV: Math.max(0, Math.min(1, 1 - mainRowBottomFraction)),
        mainFontPx,
        rowCount,
        rowX0,
        rowW,
        rowFirst,
        rowLast,
        offsets,
        mainTopV: 1 - padY / paddedH,
        rowHV: mainLineH / paddedH,
    };
};

// ============================================================================
// 3. 着色器：自然清透无边框歌词 + 无边框圆角封面 + 仅封面正下方局部羽化水波倒影
// ============================================================================

const MONET_LINE_VERT = /* glsl */ `
varying vec2 vUv;
varying float vLocalY;
uniform float uSlotCenterY;
uniform float uSlotHeightM;

void main() {
    vUv = uv;
    vLocalY = uSlotCenterY + position.y * uSlotHeightM;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const MONET_LINE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
varying float vLocalY;

uniform sampler2D uMap;
uniform vec3 uActiveColor;
uniform vec3 uMutedColor;
uniform vec3 uSubColor;
uniform vec3 uGlowColor;
uniform float uOpacity;
uniform float uBlurMix;
uniform float uIsActive;
uniform float uMainRowBottomV;
uniform float uGlowStrength;
uniform float uSweepBoost;
uniform float uRowCount;
uniform float uMainTopV;
uniform float uRowHV;
uniform float uRowFill[5];
uniform float uRowX0[5];
uniform float uRowW[5];

void main() {
    if (uOpacity <= 0.003) discard;

    // 逐像素顶部/底部安全边界渐隐，100% 保证向上滚动的歌词在靠近上方歌名标题前柔和消隐，绝不压盖标题
    float topGuard = 1.0 - smoothstep(${RAIL_TOP_FADE_START_Y.toFixed(3)}, ${RAIL_TOP_HARD_CEILING_Y.toFixed(3)}, vLocalY);
    float botGuard = smoothstep(${RAIL_BOTTOM_HARD_FLOOR_Y.toFixed(3)}, ${RAIL_BOTTOM_FADE_START_Y.toFixed(3)}, vLocalY);
    float railMask = topGuard * botGuard;
    if (railMask <= 0.003) discard;

    vec3 mask = texture2D(uMap, vUv).rgb;
    float bodyA = mix(mask.r, mask.g, clamp(uBlurMix, 0.0, 1.0));

    float isMainRow = step(uMainRowBottomV - 0.015, vUv.y);

    vec3 textCol = uMutedColor;
    float glowWave = 0.0;
    float front = 0.0;
    if (uIsActive > 0.5) {
        if (isMainRow > 0.5) {
            // Pick the wrapped main row under this pixel; its fill/extent come from measured glyph advances.
            float rowF = clamp(floor((uMainTopV - vUv.y) / max(uRowHV, 0.0001)), 0.0, max(uRowCount - 1.0, 0.0));
            float fillV = 1.0;
            float rx0 = 0.0;
            float rw = 1.0;
            for (int i = 0; i < 5; i++) {
                if (float(i) == rowF) {
                    fillV = uRowFill[i];
                    rx0 = uRowX0[i];
                    rw = uRowW[i];
                }
            }
            float localX = (vUv.x - rx0) / max(rw, 0.0001);
            const float EDGE = 0.05;
            float p = fillV * (1.0 + EDGE);
            float lit = (1.0 - smoothstep(p - EDGE, p, localX)) * smoothstep(0.0, 0.004, fillV);
            textCol = mix(uMutedColor, uActiveColor, lit);
            // Bright leading edge only while the front is travelling inside this row.
            float inRow = smoothstep(0.004, 0.03, fillV) * (1.0 - smoothstep(0.97, 1.0, fillV));
            float dFront = (localX - (p - EDGE * 0.5)) / (EDGE * 1.6);
            front = exp(-dFront * dFront) * inRow;
            textCol = min(textCol + (uActiveColor * 0.35 + vec3(0.18)) * front * 0.6 * uSweepBoost, vec3(1.0));
            glowWave = (0.30 + 0.55 * lit) * uGlowStrength + front * 0.17 * uSweepBoost;
        } else {
            textCol = uSubColor;
        }
    }

    // 二次幂收敛光晕尾迹：仅在笔画近缘形成极细腻的微光漫射，绝不出现块状边框
    float softField = pow(clamp(mask.b * 0.85 + mask.g * 0.20, 0.0, 1.0), 1.45);
    float haloA = clamp(softField * glowWave, 0.0, 0.36);
    float combinedA = bodyA + haloA * (1.0 - bodyA);
    float outA = combinedA * uOpacity * railMask;
    if (outA < 0.003) discard;

    float bodyW = clamp(bodyA / max(0.0001, combinedA), 0.0, 1.0);
    vec3 outCol = mix(uGlowColor, textCol, bodyW);

    gl_FragColor = vec4(outCol, outA);
    #include <colorspace_fragment>
}
`;

// 无发光边框的纯净圆角封面着色器（对齐 2D VisualizerMonet 的无边框圆角立绘）
const COVER_FACE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;

uniform sampler2D uTexA;
uniform sampler2D uTexB;
uniform float uBlend;
uniform float uAspect;
uniform float uIntro;
uniform float uCornerRadius;
uniform vec3 uTintColor;
uniform float uHasCover;

float sdRoundBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

void main() {
    vec2 halfSize = vec2(0.5 * uAspect, 0.5);
    vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);
    float d = sdRoundBox(p, halfSize, uCornerRadius);
    float edgeAlpha = 1.0 - smoothstep(-0.004, 0.002, d);
    if (edgeAlpha <= 0.003) discard;

    vec3 colA = texture2D(uTexA, vUv).rgb;
    vec3 colB = texture2D(uTexB, vUv).rgb;
    vec3 artCol = mix(colA, colB, clamp(uBlend, 0.0, 1.0));
    if (uHasCover < 0.5) {
        float grad = smoothstep(0.0, 1.0, vUv.y * 0.6 + vUv.x * 0.4);
        artCol = mix(uTintColor * 0.16, uTintColor * 0.38, grad);
    }

    gl_FragColor = vec4(artCol, edgeAlpha * uIntro);
    #include <colorspace_fragment>
}
`;

// 封面背面的柔和暗场悬浮投影（增加真实三维悬浮感而无任何可见浅色边框）
const COVER_SHADOW_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;

uniform float uAspect;
uniform float uIntro;
uniform float uCornerRadius;

float sdRoundBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

void main() {
    vec2 halfSize = vec2(0.38 * uAspect, 0.38);
    vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);
    float d = sdRoundBox(p, halfSize, uCornerRadius);
    float shadowA = (1.0 - smoothstep(-0.02, 0.14, d)) * 0.42;
    if (shadowA <= 0.003) discard;
    gl_FragColor = vec4(vec3(0.01, 0.012, 0.02), shadowA * uIntro);
}
`;

// 严格仅限封面正下方一小片的局部羽化水波倒影着色器
const LOCAL_WATER_REFLECTION_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;

uniform sampler2D uTexA;
uniform sampler2D uTexB;
uniform float uBlend;
uniform float uTime;
uniform float uBass;
uniform float uIntro;
uniform vec3 uPrimaryColor;
uniform vec3 uAccentColor;
uniform float uHasCover;

void main() {
    float d = clamp(1.0 - vUv.y, 0.0, 1.0);

    // 二维椭圆软羽化遮罩：左右两侧与底部平滑衰减至 0，仅在封面正下方呈现一小片水影
    float maskX = smoothstep(0.0, 0.15, vUv.x) * smoothstep(1.0, 0.85, vUv.x);
    float centerCurve = 1.0 - pow(abs(vUv.x - 0.5) * 1.92, 2.4);
    float maxReach = clamp(0.95 * max(0.14, centerCurve), 0.14, 0.95);
    float maskY = pow(1.0 - smoothstep(0.0, maxReach, d), 2.2);
    float patchMask = maskX * maskY;
    if (patchMask <= 0.003) discard;

    float rippleEnv = smoothstep(0.01, 0.72, d) * (1.0 + uBass * 0.40);
    float wave1 = sin(d * 38.0 - uTime * 2.25 + vUv.x * 4.2) * 0.010;
    float wave2 = sin(d * 86.0 + vUv.x * 11.0 - uTime * 3.55) * 0.004;
    float waveY = cos(d * 28.0 - uTime * 1.9) * 0.0055 * rippleEnv;

    vec2 reflUv = vec2(
        clamp(vUv.x + (wave1 + wave2) * rippleEnv, 0.02, 0.98),
        clamp(d * 0.56 + waveY, 0.02, 0.96)
    );

    float blurStep = 0.0075 * smoothstep(0.0, 0.8, d);
    vec3 c0 = mix(texture2D(uTexA, reflUv).rgb, texture2D(uTexB, reflUv).rgb, uBlend);
    vec3 c1 = mix(
        texture2D(uTexA, clamp(reflUv + vec2(blurStep, 0.0), 0.02, 0.98)).rgb,
        texture2D(uTexB, clamp(reflUv + vec2(blurStep, 0.0), 0.02, 0.98)).rgb,
        uBlend
    );
    vec3 c2 = mix(
        texture2D(uTexA, clamp(reflUv - vec2(blurStep, 0.0), 0.02, 0.98)).rgb,
        texture2D(uTexB, clamp(reflUv - vec2(blurStep, 0.0), 0.02, 0.98)).rgb,
        uBlend
    );
    vec3 waterCol = c0 * 0.52 + (c1 + c2) * 0.24;

    if (uHasCover < 0.5) {
        waterCol = mix(uPrimaryColor, uAccentColor, vUv.x) * 0.24;
    }

    waterCol = mix(waterCol, waterCol * mix(vec3(0.84, 0.91, 1.0), uPrimaryColor, 0.18), 0.30);
    float glintLine = exp(-pow((d - 0.030) * 95.0, 2.0)) * (0.5 + 0.5 * sin(vUv.x * 22.0 + uTime * 2.4));
    waterCol += mix(uPrimaryColor, vec3(0.92, 0.96, 1.0), 0.55) * (glintLine * 0.14);

    float outAlpha = clamp(0.42 * patchMask, 0.0, 0.46);
    gl_FragColor = vec4(waterCol, outAlpha * uIntro);
    #include <colorspace_fragment>
}
`;

const createChorusAuraTexture = (): THREE.CanvasTexture => {
    const w = 256;
    const h = 128;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.scale(1, h / w);
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, w * 0.5);
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.14)');
    grad.addColorStop(0.45, 'rgba(255, 255, 255, 0.05)');
    grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, w * 0.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = false;
    return tex;
};

const loadCoverImageSafe = (url: string, onLoaded: (img: HTMLImageElement) => void): (() => void) => (
    loadCorsSafeImage(url, (img) => {
        if (img) onLoaded(img);
    })
);

interface SlotMotionState {
    boundIndex: number;
    y: number;
    z: number;
    scale: number;
    opacity: number;
    blurMix: number;
    vy: number;
    exitK: number;
    /** Seconds since this slot's line became the active line (gates the sweep start). */
    activeAge: number;
    /** Eases raster size jumps (active 36px <-> inactive 24px texture swap) so the resize is gradual. */
    sizeK: number;
    rasterFontPx: number;
}

const MOTION_TIMING_CACHE = new WeakMap<Line, { timings: GraphemeTiming[] }>();
const getLineMotionTiming = (line: Line) => {
    let c = MOTION_TIMING_CACHE.get(line);
    if (c) return c;
    c = { timings: buildLineGraphemeTimeline(line) };
    MOTION_TIMING_CACHE.set(line, c);
    return c;
};

// VR scroll: critically damped spring derived from the 2D spring, slowed ~2x (settle ~0.6s) so lines glide instead of jumping.
const SPRING_MAX_DT = 1 / 30;
const SPRING_SUBSTEP = 1 / 120;
const VR_SCROLL_TIME_SCALE = 0.5;
const VR_SCROLL_K = MONET_SCROLL_SPRING.stiffness * VR_SCROLL_TIME_SCALE * VR_SCROLL_TIME_SCALE;
const VR_SCROLL_MASS = MONET_SCROLL_SPRING.mass;
const VR_SCROLL_C = 2 * Math.sqrt(VR_SCROLL_K * VR_SCROLL_MASS);
const VR_ENTRY_OFFSET_M = 0.09;
const VR_SWEEP_DELAY_SEC = 0.15;
const VR_RATE_OPACITY = 5.4;
const VR_RATE_SCALE = 4.2;
const VR_RATE_BLUR = 4.4;
const VR_RATE_Z = 4.6;
const VR_RATE_SIZE = 3.4;
const stepScrollSpring = (st: SlotMotionState, target: number, dtRaw: number) => {
    let rem = Math.min(SPRING_MAX_DT, Math.max(0, dtRaw));
    while (rem > 1e-6) {
        const h = Math.min(SPRING_SUBSTEP, rem);
        const a = (VR_SCROLL_K * (target - st.y) - VR_SCROLL_C * st.vy) / VR_SCROLL_MASS;
        st.vy += a * h;
        st.y += st.vy * h;
        rem -= h;
    }
};

const _dummyObj = new THREE.Object3D();
const _activeCol = new THREE.Color();
const _mutedCol = new THREE.Color();
const _subCol = new THREE.Color();
const _glowCol = new THREE.Color();
const _primCol = new THREE.Color();
const _accCol = new THREE.Color();

export interface SpatialMonetStageProps {
    visualizerProps: VisualizerSharedProps;
}

export const SpatialMonetStage: React.FC<SpatialMonetStageProps> = ({
    visualizerProps,
}) => {
    const {
        subtitleFontScale = 1,
        lyricsFontScale = 1,
        audioPower,
        audioBands,
        showText = true,
        showSubtitleTranslation = true,
        subtitleContentMode,
        coverUrl,
        staticMode = false,
        paused = false,
        monetTuning = DEFAULT_MONET_TUNING,
        monetPortraitImage = null,
        onLyricLineSeek,
        songHandoff = null,
    } = visualizerProps;

    const handoffProgress = songHandoff?.progress ?? null;
    const [handoffCrossed, setHandoffCrossed] = useState(() => (
        handoffProgress ? monetTextShowsIncoming(handoffProgress.get()) : false
    ));
    useEffect(() => {
        if (!handoffProgress) {
            setHandoffCrossed(false);
            return undefined;
        }
        const check = (val: number) => setHandoffCrossed(monetTextShowsIncoming(val));
        check(handoffProgress.get());
        return handoffProgress.on('change', check);
    }, [handoffProgress]);

    const {
        currentTime,
        currentLineIndex,
        lines,
        songTitle,
        songArtist,
        songAlbum,
        theme,
        subtitleTheme,
    } = resolveMonetSongText(visualizerProps, songHandoff, handoffCrossed);

    const resolvedSubtitleMode = resolveSubtitleContentMode(subtitleContentMode, showSubtitleTranslation);
    const mirrored = monetTuning.mirrorLayout === true;
    const side = mirrored ? -1 : 1;
    const showPortrait = monetTuning.portraitSource !== 'none';
    const isSquarePortrait = monetTuning.portraitStyle === 'square';
    const descriptionVis = resolveMonetChromeVisibility(
        monetTuning.descriptionVisibility,
        monetTuning.showDescription,
    );

    const {
        activeLine,
        recentCompletedLine,
        upcomingLine,
        currentTimeValue,
    } = useVisualizerRuntime({
        currentTime,
        currentLineIndex,
        lines,
        getLineEndTime: getLineRenderEndTime,
    });

    const visibleEntries = useMemo(() => buildMonetVisibleLineEntries({
        lines,
        currentLineIndex,
        activeLine,
        recentCompletedLine,
        upcomingLine,
        currentTime: currentTimeValue,
        before: 2,
        after: 2,
    }), [
        lines,
        currentLineIndex,
        activeLine,
        recentCompletedLine,
        upcomingLine,
        currentTimeValue,
    ]);

    const fontScale = Math.min(1.32, Math.max(0.75, (monetTuning.fontScale ?? 1) * lyricsFontScale));
    const activeFontPx = Math.round(36 * fontScale);
    const inactiveFontPx = Math.round(24 * fontScale);
    const transFontPx = Math.round(18 * fontScale * subtitleFontScale);
    const mainFontStack = useMemo(() => resolveThemeFontStack(theme), [theme]);
    const transFontStack = useMemo(
        () => resolveThemeTranslationFontStack(subtitleTheme ?? theme),
        [subtitleTheme, theme],
    );
    const mainWeight = useMemo(() => resolveThemeFontWeight(theme, 600), [theme]);
    const transWeight = useMemo(() => resolveThemeFontWeight(subtitleTheme ?? theme, 500), [subtitleTheme, theme]);

    // ------------------------------------------------------------------------
    // A. 左翼顶部紧凑 3D 海报头（底沿严格高于 +0.39m，与下方歌词区留足呼吸净空）
    // ------------------------------------------------------------------------
    const headerEntry = useMemo(() => {
        const wPx = 620;
        const hPx = 172;
        const dpi = 2.4;
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(wPx * dpi);
        canvas.height = Math.round(hPx * dpi);
        const ctx = canvas.getContext('2d')!;
        ctx.save();
        ctx.scale(dpi, dpi);
        ctx.clearRect(0, 0, wPx, hPx);

        const primary = theme.primaryColor || '#f8fafc';
        const secondary = theme.secondaryColor || '#cbd5e1';
        const accent = theme.accentColor || primary;
        const anchorX = mirrored ? wPx - 20 : 20;
        ctx.textAlign = mirrored ? 'right' : 'left';
        ctx.textBaseline = 'middle';

        const artistLabel = (songArtist?.trim() || 'Monet').slice(0, 46);
        ctx.font = `italic 500 19px ${mainFontStack}`;
        ctx.fillStyle = primary;
        ctx.globalAlpha = 0.86;
        ctx.fillText(artistLabel, anchorX, 18);

        const lineX = mirrored ? wPx - 22 : 22;

        const titleText = songTitle?.trim() || 'Folia · Monet';
        const titleFontSpec = `700 35px ${mainFontStack}`;
        const prepTitle = prepareWithSegments(titleText, titleFontSpec);
        const titleLines = layoutWithLines(prepTitle, wPx - 44, 40).lines.slice(0, 2);
        ctx.font = titleFontSpec;
        ctx.fillStyle = primary;
        ctx.globalAlpha = 0.98;
        titleLines.forEach((l, i) => {
            ctx.fillText(l.text, anchorX, 82 + i * 40);
        });

        ctx.restore();
        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = false;

        // 描述行单独一张贴图（对应 2D 的描述 pop 入场）
        const subY = 82 + titleLines.length * 40 + 4;
        const metaParts: string[] = [];
        if (songAlbum?.trim()) metaParts.push(songAlbum.trim());
        if (descriptionVis !== 'hidden') {
            const desc = monetTuning.customDescription?.trim() || theme.description?.trim();
            if (desc) metaParts.push(desc);
        }
        let metaTex: THREE.CanvasTexture | null = null;
        if (metaParts.length > 0 && subY <= hPx - 12) {
            const mCanvas = document.createElement('canvas');
            mCanvas.width = canvas.width;
            mCanvas.height = canvas.height;
            const mctx = mCanvas.getContext('2d')!;
            mctx.scale(dpi, dpi);
            mctx.textAlign = mirrored ? 'right' : 'left';
            mctx.textBaseline = 'middle';
            mctx.font = `500 15px ${transFontStack}`;
            mctx.fillStyle = secondary || accent;
            mctx.globalAlpha = 0.58;
            mctx.fillText(metaParts.join('  ·  ').slice(0, 56), anchorX, subY);
            metaTex = new THREE.CanvasTexture(mCanvas);
            metaTex.colorSpace = THREE.SRGBColorSpace;
            metaTex.minFilter = THREE.LinearFilter;
            metaTex.magFilter = THREE.LinearFilter;
            metaTex.generateMipmaps = false;
        }

        return {
            texture: tex,
            metaTexture: metaTex,
            widthM: wPx * STAGE_PX_TO_METER,
            heightM: hPx * STAGE_PX_TO_METER,
            ruleX: (lineX + 0.8 - wPx / 2) * STAGE_PX_TO_METER,
            ruleY: (hPx / 2 - 45) * STAGE_PX_TO_METER,
            ruleW: 1.6 * STAGE_PX_TO_METER,
            ruleH: 26 * STAGE_PX_TO_METER,
        };
    }, [
        songArtist,
        songTitle,
        songAlbum,
        theme.primaryColor,
        theme.secondaryColor,
        theme.accentColor,
        theme.description,
        monetTuning.customDescription,
        descriptionVis,
        mirrored,
        mainFontStack,
        transFontStack,
    ]);

    useEffect(() => () => {
        headerEntry.texture.dispose();
        headerEntry.metaTexture?.dispose();
    }, [headerEntry]);

    // 标题左侧竖线：白色渐隐纹理，颜色由材质（主题主色）染色
    const ruleTex = useMemo(() => {
        const c = document.createElement('canvas');
        c.width = 4;
        c.height = 64;
        const g = c.getContext('2d')!;
        const grad = g.createLinearGradient(0, 0, 0, 64);
        grad.addColorStop(0, 'rgba(255,255,255,1)');
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, 4, 64);
        const t = new THREE.CanvasTexture(c);
        t.colorSpace = THREE.SRGBColorSpace;
        t.generateMipmaps = false;
        t.minFilter = THREE.LinearFilter;
        t.magFilter = THREE.LinearFilter;
        return t;
    }, []);
    useEffect(() => () => ruleTex.dispose(), [ruleTex]);

    // ------------------------------------------------------------------------
    // B. 7 槽位固定歌词池与 LRU 贴图缓存
    // ------------------------------------------------------------------------
    const lineRasterCacheRef = useRef<Map<string, MonetLineRasterEntry>>(new Map());
    useEffect(() => () => {
        lineRasterCacheRef.current.forEach(item => item.texture.dispose());
        lineRasterCacheRef.current.clear();
    }, []);

    const getOrBuildLineRaster = (line: Line, lineIdx: number, isActive: boolean): MonetLineRasterEntry => {
        const key = [
            'M3D_V2',
            lineIdx,
            isActive ? 'A' : 'C',
            mirrored ? 'R' : 'L',
            activeFontPx,
            inactiveFontPx,
            transFontPx,
            resolvedSubtitleMode,
            mainFontStack,
            transFontStack,
            line.fullText,
            line.translation ?? '',
            line.romanization ?? '',
        ].join('|');

        const cache = lineRasterCacheRef.current;
        const hit = cache.get(key);
        if (hit) {
            cache.delete(key);
            cache.set(key, hit);
            return hit;
        }
        const created = buildMonetAlignedRaster({
            key,
            line,
            isActive,
            alignRight: mirrored,
            mainFontPx: isActive ? activeFontPx : inactiveFontPx,
            transFontPx,
            mainFontStack,
            transFontStack,
            mainWeight,
            transWeight,
            subtitleMode: resolvedSubtitleMode,
        });
        cache.set(key, created);
        while (cache.size > 42) {
            const oldest = cache.keys().next().value;
            if (!oldest) break;
            cache.get(oldest)?.texture.dispose();
            cache.delete(oldest);
        }
        return created;
    };

    const sharedUnitPlane = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
    const chorusAuraTex = useMemo(() => createChorusAuraTexture(), []);
    const slotGroupRefs = useRef<Array<THREE.Group | null>>(POOL_SLOTS.map(() => null));
    const slotMaterials = useMemo(() => POOL_SLOTS.map(() => new THREE.ShaderMaterial({
        vertexShader: MONET_LINE_VERT,
        fragmentShader: MONET_LINE_FRAG,
        uniforms: {
            uMap: { value: null },
            uActiveColor: { value: new THREE.Color('#ffffff') },
            uMutedColor: { value: new THREE.Color('#94a3b8') },
            uSubColor: { value: new THREE.Color('#cbd5e1') },
            uGlowColor: { value: new THREE.Color('#ffffff') },
            uOpacity: { value: 0 },
            uBlurMix: { value: 0 },
            uSweepBoost: { value: 1 },
            uRowCount: { value: 0 },
            uMainTopV: { value: 1 },
            uRowHV: { value: 0.2 },
            uRowFill: { value: new Float32Array(MONET_MAX_MAIN_ROWS) },
            uRowX0: { value: new Float32Array(MONET_MAX_MAIN_ROWS) },
            uRowW: { value: new Float32Array(MONET_MAX_MAIN_ROWS) },
            uIsActive: { value: 0 },
            uMainRowBottomV: { value: 0 },
            uGlowStrength: { value: 0.14 },
            uSlotCenterY: { value: 0 },
            uSlotHeightM: { value: 0.12 },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
    })), []);

    const slotStatesRef = useRef<SlotMotionState[]>(POOL_SLOTS.map(() => ({
        boundIndex: -999,
        y: LYRIC_ANCHOR_Y,
        z: 0,
        scale: 1,
        opacity: 0,
        blurMix: 0,
        vy: 0,
        exitK: 1,
        activeAge: 0,
        sizeK: 1,
        rasterFontPx: 0,
    })));
    const slotBoundLineRef = useRef<Array<Line | null>>(POOL_SLOTS.map(() => null));
    const chorusAuraRef = useRef<THREE.Mesh>(null);
    const chorusAuraMatRef = useRef<THREE.MeshBasicMaterial>(null);

    useEffect(() => () => {
        sharedUnitPlane.dispose();
        chorusAuraTex.dispose();
        slotMaterials.forEach(m => m.dispose());
    }, [sharedUnitPlane, chorusAuraTex, slotMaterials]);

    const activeLayoutTargets = useMemo(() => {
        if (!showText || visibleEntries.length === 0) return [];
        // 莫奈版面自带下一句（轨道的下半段），不受「下一句提示」副字幕开关影响。
        const filtered = visibleEntries;
        const items = filtered.map((entry) => {
            const isActive = entry.status === 'active' || entry.offset === 0;
            const raster = getOrBuildLineRaster(entry.line, entry.index, isActive);
            return { entry, isActive, raster };
        });

        const anchorIdx = Math.max(0, items.findIndex(it => it.entry.offset === 0));
        const yCenters = new Array<number>(items.length).fill(LYRIC_ANCHOR_Y);
        yCenters[anchorIdx] = LYRIC_ANCHOR_Y;

        const rowGapM = 0.016;
        for (let i = anchorIdx - 1; i >= 0; i -= 1) {
            yCenters[i] = yCenters[i + 1] + items[i + 1].raster.heightM * 0.5 + items[i].raster.heightM * 0.5 + rowGapM;
        }
        for (let i = anchorIdx + 1; i < items.length; i += 1) {
            yCenters[i] = yCenters[i - 1] - items[i - 1].raster.heightM * 0.5 - items[i].raster.heightM * 0.5 - rowGapM;
        }

        return items.map((it, idx) => ({
            ...it,
            targetY: yCenters[idx],
        }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        showText,
        visibleEntries,
        mirrored,
        activeFontPx,
        inactiveFontPx,
        transFontPx,
        resolvedSubtitleMode,
        mainFontStack,
        transFontStack,
    ]);

    // ------------------------------------------------------------------------
    // C. 右翼无边框悬浮圆角封面 + 暗场柔和背影 + 仅封面正下方局部羽化水波倒影
    // ------------------------------------------------------------------------
    const coverW = isSquarePortrait ? 0.84 : 0.68;
    const coverH = isSquarePortrait ? 0.84 : 0.90;
    const coverCornerR = 0.068;
    const waterPatchW = coverW * 1.04;
    const waterPatchH = coverH * 0.44;

    const coverFaceGeom = useMemo(() => new THREE.PlaneGeometry(coverW, coverH), [coverW, coverH]);
    const coverShadowGeom = useMemo(() => new THREE.PlaneGeometry(coverW * 1.28, coverH * 1.28), [coverW, coverH]);
    const waterPatchGeom = useMemo(() => new THREE.PlaneGeometry(waterPatchW, waterPatchH), [waterPatchW, waterPatchH]);

    const fallbackCoverTex = useMemo(() => {
        const t = new THREE.DataTexture(new Uint8Array([24, 30, 44, 255]), 1, 1);
        t.needsUpdate = true;
        return t;
    }, []);

    // 页面入场：封面侧滑时三层材质共享的整体透明度
    const portraitIntroUniform = useMemo(() => ({ value: 0 }), []);

    const coverUniforms = useMemo(() => ({
        uTexA: { value: fallbackCoverTex as THREE.Texture },
        uTexB: { value: fallbackCoverTex as THREE.Texture },
        uBlend: { value: 0 },
        uAspect: { value: coverW / coverH },
        uCornerRadius: { value: coverCornerR / coverH },
        uTintColor: { value: new THREE.Color('#38bdf8') },
        uHasCover: { value: 0 },
        uIntro: portraitIntroUniform,
    }), [fallbackCoverTex, coverW, coverH, coverCornerR, portraitIntroUniform]);

    const shadowUniforms = useMemo(() => ({
        uIntro: portraitIntroUniform,
        uAspect: { value: coverW / coverH },
        uCornerRadius: { value: coverCornerR / coverH },
    }), [coverW, coverH, coverCornerR, portraitIntroUniform]);

    const waterUniforms = useMemo(() => ({
        uTexA: { value: fallbackCoverTex as THREE.Texture },
        uTexB: { value: fallbackCoverTex as THREE.Texture },
        uBlend: { value: 0 },
        uTime: { value: 0 },
        uBass: { value: 0 },
        uPrimaryColor: { value: new THREE.Color('#38bdf8') },
        uAccentColor: { value: new THREE.Color('#818cf8') },
        uHasCover: { value: 0 },
        uIntro: portraitIntroUniform,
    }), [fallbackCoverTex, portraitIntroUniform]);

    useEffect(() => {
        coverUniforms.uAspect.value = coverW / coverH;
        coverUniforms.uCornerRadius.value = coverCornerR / coverH;
        shadowUniforms.uAspect.value = coverW / coverH;
        shadowUniforms.uCornerRadius.value = coverCornerR / coverH;
    }, [coverW, coverH, coverCornerR, coverUniforms, shadowUniforms]);

    const coverFaceMat = useMemo(() => new THREE.ShaderMaterial({
        vertexShader: /* glsl */ `
            varying vec2 vUv;
            void main() {
                vUv = uv;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: COVER_FACE_FRAG,
        uniforms: coverUniforms,
        transparent: true,
        depthWrite: true,
        toneMapped: false,
    }), [coverUniforms]);

    const coverShadowMat = useMemo(() => new THREE.ShaderMaterial({
        vertexShader: /* glsl */ `
            varying vec2 vUv;
            void main() {
                vUv = uv;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: COVER_SHADOW_FRAG,
        uniforms: shadowUniforms,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
    }), [shadowUniforms]);

    const waterPatchMat = useMemo(() => new THREE.ShaderMaterial({
        vertexShader: /* glsl */ `
            varying vec2 vUv;
            void main() {
                vUv = uv;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: LOCAL_WATER_REFLECTION_FRAG,
        uniforms: waterUniforms,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
    }), [waterUniforms]);

    useEffect(() => () => {
        coverFaceGeom.dispose();
        coverShadowGeom.dispose();
        waterPatchGeom.dispose();
        coverFaceMat.dispose();
        coverShadowMat.dispose();
        waterPatchMat.dispose();
        fallbackCoverTex.dispose();
    }, [
        coverFaceGeom,
        coverShadowGeom,
        waterPatchGeom,
        coverFaceMat,
        coverShadowMat,
        waterPatchMat,
        fallbackCoverTex,
    ]);

    const basePortraitUrl = useMemo(() => {
        const rawCover = coverUrl ? getOriginalCoverUrl(coverUrl) : null;
        return monetTuning.portraitSource === 'custom'
            ? monetPortraitImage?.url ?? rawCover
            : rawCover ?? monetPortraitImage?.url ?? null;
    }, [coverUrl, monetPortraitImage?.url, monetTuning.portraitSource]);

    const incomingPortraitUrl = useMemo(() => {
        if (!songHandoff?.coverUrl || monetTuning.portraitSource === 'custom') return null;
        return getOriginalCoverUrl(songHandoff.coverUrl);
    }, [songHandoff?.coverUrl, monetTuning.portraitSource]);

    const loadedTexARef = useRef<THREE.Texture | null>(null);
    const loadedTexBRef = useRef<THREE.Texture | null>(null);

    useEffect(() => {
        if (!basePortraitUrl) {
            coverUniforms.uHasCover.value = 0;
            waterUniforms.uHasCover.value = 0;
            return undefined;
        }
        return loadCoverImageSafe(basePortraitUrl, (img) => {
            const tex = new THREE.Texture(img);
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.minFilter = THREE.LinearFilter;
            tex.magFilter = THREE.LinearFilter;
            tex.generateMipmaps = false;
            tex.needsUpdate = true;
            const prev = loadedTexARef.current;
            loadedTexARef.current = tex;
            coverUniforms.uTexA.value = tex;
            waterUniforms.uTexA.value = tex;
            if (!incomingPortraitUrl) {
                coverUniforms.uTexB.value = tex;
                waterUniforms.uTexB.value = tex;
            }
            coverUniforms.uHasCover.value = 1;
            waterUniforms.uHasCover.value = 1;
            prev?.dispose();
        });
    }, [basePortraitUrl, incomingPortraitUrl, coverUniforms, waterUniforms]);

    useEffect(() => {
        if (!incomingPortraitUrl) {
            if (loadedTexARef.current) {
                coverUniforms.uTexB.value = loadedTexARef.current;
                waterUniforms.uTexB.value = loadedTexARef.current;
            }
            return undefined;
        }
        return loadCoverImageSafe(incomingPortraitUrl, (img) => {
            const tex = new THREE.Texture(img);
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.minFilter = THREE.LinearFilter;
            tex.magFilter = THREE.LinearFilter;
            tex.generateMipmaps = false;
            tex.needsUpdate = true;
            const prev = loadedTexBRef.current;
            loadedTexBRef.current = tex;
            coverUniforms.uTexB.value = tex;
            waterUniforms.uTexB.value = tex;
            prev?.dispose();
        });
    }, [incomingPortraitUrl, coverUniforms, waterUniforms]);

    useEffect(() => () => {
        loadedTexARef.current?.dispose();
        loadedTexBRef.current?.dispose();
    }, []);

    // ------------------------------------------------------------------------
    // D. 左下纯悬浮 3D 音频频谱音柱 / 流线带（无下方水面）
    // ------------------------------------------------------------------------
    const barGeom = useMemo(() => {
        const g = new THREE.BoxGeometry(0.011, 1, 0.011);
        g.translate(0, 0.5, 0);
        return g;
    }, []);
    const barMat = useMemo(() => new THREE.MeshBasicMaterial({
        color: '#ffffff',
        transparent: true,
        opacity: 0.76,
        depthWrite: false,
        toneMapped: false,
    }), []);
    const barsInstancedRef = useRef<THREE.InstancedMesh>(null);
    const barSmoothRef = useRef<Float32Array>(new Float32Array(SPECTRUM_BAR_COUNT));

    const lineCurvePositions = useMemo(() => new Float32Array(SPECTRUM_BAR_COUNT * 3), []);
    const lineCurveGeom = useMemo(() => {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(lineCurvePositions, 3));
        return g;
    }, [lineCurvePositions]);
    const lineCurveMat = useMemo(() => new THREE.LineBasicMaterial({
        color: '#38bdf8',
        transparent: true,
        opacity: 0.84,
    }), []);
    const lineCurveObj = useMemo(() => new THREE.Line(lineCurveGeom, lineCurveMat), [lineCurveGeom, lineCurveMat]);

    // 装饰：主题 lyricsIcons → 纹理精灵（10 槽池，无图标主题不渲染）
    const themeDecorIcons = (theme.lyricsIcons ?? []).filter(Boolean);
    const decorIconsKey = (themeDecorIcons.length > 0 ? themeDecorIcons : MONET_DEFAULT_DECOR_ICONS).join(',');
    const decorSlots = useMemo(
        () => buildMonetDecorSlots(decorIconsKey ? decorIconsKey.split(',') : []),
        [decorIconsKey],
    );
    const [decorIconsVersion, setDecorIconsVersion] = useState(0);
    useEffect(() => {
        if (!decorIconsKey) return undefined;
        let alive = true;
        void loadMonetDecorIcons(decorIconsKey.split(',')).then(() => {
            if (alive) setDecorIconsVersion(v => v + 1);
        });
        return () => { alive = false; };
    }, [decorIconsKey]);
    const decorTextures = useMemo(() => {
        void decorIconsVersion;
        const byName = new Map<string, THREE.CanvasTexture | null>();
        return decorSlots.map(s => {
            if (!byName.has(s.iconName)) byName.set(s.iconName, rasterMonetIconTexture(s.iconName));
            return byName.get(s.iconName) ?? null;
        });
    }, [decorSlots, decorIconsVersion]);
    useEffect(() => () => {
        new Set(decorTextures).forEach(tex => tex?.dispose());
    }, [decorTextures]);
    const decorMaterials = useMemo(() => Array.from({ length: MONET_DECOR_COUNT }, () => new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0,
        depthWrite: false,
        toneMapped: false,
    })), []);
    useEffect(() => () => decorMaterials.forEach(m => m.dispose()), [decorMaterials]);
    const decorMeshRefs = useRef<Array<THREE.Mesh | null>>(Array.from({ length: MONET_DECOR_COUNT }, () => null));
    const decorColor = useMemo(() => {
        const c = new THREE.Color();
        try {
            c.set(theme.secondaryColor || theme.primaryColor || '#94a3b8');
        } catch {
            c.set('#94a3b8');
        }
        return c;
    }, [theme.secondaryColor, theme.primaryColor]);
    const decorHasSlots = decorSlots.length > 0;
    useEffect(() => {
        decorMaterials.forEach((mat, i) => {
            const tex = decorTextures[i] ?? null;
            if (mat.map !== tex) {
                mat.map = tex;
                mat.needsUpdate = true;
            }
            mat.color.copy(decorColor);
            const mesh = decorMeshRefs.current[i];
            if (mesh) {
                const s = decorSlots[i];
                mesh.visible = !!s && !!tex;
                if (s) mesh.scale.set(s.sizeM, s.sizeM, 1);
            }
        });
    }, [decorMaterials, decorTextures, decorColor, decorSlots, showText, decorHasSlots]);

    const decorGroupRef = useRef<THREE.Group>(null);
    const rightSlabFloatRef = useRef<THREE.Group>(null);
    const portraitIntroGroupRef = useRef<THREE.Group>(null);
    const headerMeshRef = useRef<THREE.Mesh>(null);
    const headerMatRef = useRef<THREE.MeshBasicMaterial>(null);
    const metaMeshRef = useRef<THREE.Mesh>(null);
    const metaMatRef = useRef<THREE.MeshBasicMaterial>(null);
    const ruleMeshRef = useRef<THREE.Mesh>(null);
    const ruleMatRef = useRef<THREE.MeshBasicMaterial>(null);
    const headerIntroAgeRef = useRef(0);
    const pageIntroAgeRef = useRef(0);

    useEffect(() => {
        headerIntroAgeRef.current = 0;
    }, [songTitle, songArtist, songAlbum]);

    useEffect(() => () => {
        barGeom.dispose();
        barMat.dispose();
        lineCurveGeom.dispose();
        lineCurveMat.dispose();
    }, [barGeom, barMat, lineCurveGeom, lineCurveMat]);

    // ------------------------------------------------------------------------
    // E. 单一 90Hz 帧循环
    // ------------------------------------------------------------------------
    useFrame((_state, delta) => {
        const dt = Math.min(Math.max(delta, 0.001), 0.08);
        const nowSec = currentTime.get();

        try {
            _primCol.set(theme.primaryColor || '#f8fafc');
        } catch {
            _primCol.set('#f8fafc');
        }
        try {
            _accCol.set(theme.accentColor || '#38bdf8');
        } catch {
            _accCol.set('#38bdf8');
        }
        try {
            _subCol.set((subtitleTheme ?? theme).secondaryColor || '#cbd5e1');
        } catch {
            _subCol.set('#cbd5e1');
        }
        _activeCol.copy(_primCol).lerp(new THREE.Color('#ffffff'), 0.30);
        _mutedCol.copy(_primCol).lerp(new THREE.Color('#94a3b8'), 0.62);
        // 文字微光与字身保持明亮柔和同色系，即使主题 accent 为深灰也绝不染出灰色暗边
        _glowCol.copy(_activeCol).lerp(_accCol, 0.25);

        coverUniforms.uTintColor.value.copy(_primCol);
        waterUniforms.uPrimaryColor.value.copy(_primCol);
        waterUniforms.uAccentColor.value.copy(_accCol);

        const blendVal = handoffProgress ? Math.min(1, Math.max(0, handoffProgress.get())) : 0;
        coverUniforms.uBlend.value = incomingPortraitUrl ? blendVal : 0;
        waterUniforms.uBlend.value = incomingPortraitUrl ? blendVal : 0;

        const bass = audioBands ? Math.min(1.0, Math.max(0, audioBands.bass.get() / 255)) : 0;
        if (!paused && !staticMode) {
            waterUniforms.uTime.value += dt;
        }
        waterUniforms.uBass.value = THREE.MathUtils.damp(waterUniforms.uBass.value, bass, 7.5, dt);

        if (rightSlabFloatRef.current && !staticMode) {
            const t = waterUniforms.uTime.value;
            const isChaotic = theme.animationIntensity === 'chaotic';
            const omega = (Math.PI * 2) / 9.0;
            rightSlabFloatRef.current.position.x = isChaotic ? Math.sin(t * omega * 0.78) * 0.012 : 0;
            rightSlabFloatRef.current.position.y = Math.sin(t * (isChaotic ? omega : 0.62)) * (isChaotic ? 0.024 : 0.008);
            rightSlabFloatRef.current.rotation.z = Math.sin(t * (isChaotic ? omega * 0.85 : 0.40) + 0.8) * (isChaotic ? 0.021 : 0.004);
        }

        headerIntroAgeRef.current = Math.min(4, headerIntroAgeRef.current + dt);
        pageIntroAgeRef.current = Math.min(6, pageIntroAgeRef.current + dt);
        if (headerMeshRef.current && headerMatRef.current) {
            const ha = headerIntroAgeRef.current;
            // 2D: 标题 x±40 滑入 (0.3s/1.3s)、竖线 scaleY 生长 (0.5s/1.5s)、描述 pop (0.95s/1.0s)、封面 (0.25s/1.6s)
            const tp = staticMode ? 1 : monetIntroProgress(ha, 0.3, 1.3);
            headerMeshRef.current.position.x = -(1 - tp) * 0.055 * side;
            headerMeshRef.current.position.y = HEADER_CENTER_Y;
            headerMatRef.current.opacity = tp;
            if (ruleMeshRef.current && ruleMatRef.current) {
                const rp = staticMode ? 1 : monetIntroProgress(ha, 0.5, 1.5);
                ruleMeshRef.current.scale.y = Math.max(0.0001, headerEntry.ruleH * rp);
                ruleMatRef.current.opacity = 0.68 * rp;
            }
            if (metaMeshRef.current && metaMatRef.current) {
                const mp = staticMode ? 1 : monetIntroProgress(ha, 0.95, 1.0);
                metaMeshRef.current.position.y = HEADER_CENTER_Y - (1 - mp) * 0.014;
                metaMatRef.current.opacity = mp;
            }
        }
        {
            const pa = pageIntroAgeRef.current;
            const pp = staticMode ? 1 : monetIntroProgress(pa, 0.25, 1.6);
            portraitIntroUniform.value = pp;
            if (portraitIntroGroupRef.current) {
                const g = portraitIntroGroupRef.current;
                g.position.x = (1 - pp) * 0.075 * side;
                const sc = 0.95 + 0.05 * pp;
                g.scale.set(sc, sc, 1);
                g.rotation.z = -(1 - pp) * side * 0.0175;
            }
        }

        // 1. 更新 7 槽位歌词池
        const usedSlots = new Set<number>();
        let activeChorusY = LYRIC_ANCHOR_Y;
        let hasActiveChorus = false;

        for (let i = 0; i < activeLayoutTargets.length; i += 1) {
            const item = activeLayoutTargets[i];
            const lineIdx = item.entry.index;
            const slotIdx = ((lineIdx % RAIL_POOL_SIZE) + RAIL_POOL_SIZE) % RAIL_POOL_SIZE;
            usedSlots.add(slotIdx);

            const slotGroup = slotGroupRefs.current[slotIdx];
            const mat = slotMaterials[slotIdx];
            const st = slotStatesRef.current[slotIdx];
            slotBoundLineRef.current[slotIdx] = item.entry.line;
            if (!slotGroup || !mat) continue;

            const absOff = Math.abs(item.entry.offset);
            const targetZ = item.isActive ? 0.064 : (-0.036 * absOff);
            const targetScale = item.isActive ? 1.0 : Math.max(0.88, 0.96 - absOff * 0.03);
            const baseTargetOpacity = item.isActive
                ? 1.0
                : (absOff === 1 ? 0.44 : 0.18);
            const targetBlur = item.isActive ? 0.0 : Math.min(0.82, 0.26 * absOff);

            if (st.boundIndex !== lineIdx) {
                st.boundIndex = lineIdx;
                st.y = item.targetY + (item.entry.offset >= 0 ? -VR_ENTRY_OFFSET_M : VR_ENTRY_OFFSET_M);
                st.z = targetZ - 0.03;
                st.scale = targetScale * 0.96;
                st.opacity = 0;
                st.blurMix = 0.70;
                st.vy = 0;
                st.exitK = 1;
                st.activeAge = 0;
                st.sizeK = 1;
                st.rasterFontPx = item.raster.mainFontPx;
            }

            // Texture swap active<->inactive changes the raster size; start from the old apparent size and ease to 1.
            if (st.rasterFontPx !== item.raster.mainFontPx) {
                if (st.rasterFontPx > 0) st.sizeK *= st.rasterFontPx / item.raster.mainFontPx;
                st.rasterFontPx = item.raster.mainFontPx;
                if (item.isActive) st.activeAge = 0;
            }
            st.activeAge = item.isActive ? st.activeAge + dt : 0;

            stepScrollSpring(st, item.targetY, dt);
            // Separate, slower rates: opacity leads, then scale / size follow, so the old line dims first and then shrinks.
            st.z = THREE.MathUtils.damp(st.z, targetZ, VR_RATE_Z, dt);
            st.scale = THREE.MathUtils.damp(st.scale, targetScale, VR_RATE_SCALE, dt);
            st.opacity = THREE.MathUtils.damp(st.opacity, baseTargetOpacity, VR_RATE_OPACITY, dt);
            st.blurMix = THREE.MathUtils.damp(st.blurMix, targetBlur, VR_RATE_BLUR, dt);
            st.sizeK = THREE.MathUtils.damp(st.sizeK, 1, VR_RATE_SIZE, dt);

            st.exitK = 1;
            const wM = item.raster.widthM * st.scale * st.sizeK;
            const hM = item.raster.heightM * st.scale * st.sizeK;
            const alignAnchorX = mirrored
                ? (RAIL_MAX_WIDTH_PX * 0.5 * STAGE_PX_TO_METER - wM * 0.5)
                : (-RAIL_MAX_WIDTH_PX * 0.5 * STAGE_PX_TO_METER + wM * 0.5);

            // 额外整行级天花板保护：若整行中心已超出顶部/底部硬边界，直接隐去节点并关闭点击热区
            const inSafeBounds = (st.y - hM * 0.45) < RAIL_TOP_HARD_CEILING_Y
                && (st.y + hM * 0.45) > RAIL_BOTTOM_HARD_FLOOR_Y;

            slotGroup.visible = st.opacity > 0.005 && inSafeBounds;
            slotGroup.position.set(alignAnchorX, st.y, st.z);
            slotGroup.scale.set(wM, hM, 1);

            let glowEnv = 0;
            const u = mat.uniforms;
            const rowFillArr = u.uRowFill.value as Float32Array;
            const rowX0Arr = u.uRowX0.value as Float32Array;
            const rowWArr = u.uRowW.value as Float32Array;
            let rowCount = 0;
            if (item.isActive) {
                const line = item.entry.line;
                const endT = Math.max(line.startTime + 0.25, getLineRenderEndTime(line));
                const mt = getLineMotionTiming(line);
                const r = item.raster;
                const offs = r.offsets;
                const totalOff = offs[offs.length - 1] ?? 0;
                let fw: number;
                if (mt.timings.length > 0) {
                    const lastT = mt.timings[mt.timings.length - 1];
                    const fillEnd = Math.max(lastT.endTime, line.startTime + 0.05);
                    fw = resolveMonetFillWidth(nowSec, line.startTime, fillEnd, offs, mt.timings);
                } else {
                    fw = totalOff * Math.min(1, Math.max(0, (nowSec - line.startTime) / (endT - line.startTime)));
                }
                // The sweep only begins once the line has had a moment to settle in.
                const gate = THREE.MathUtils.smoothstep(st.activeAge, VR_SWEEP_DELAY_SEC, VR_SWEEP_DELAY_SEC + 0.3);
                fw *= gate;
                rowCount = r.rowCount;
                for (let ri = 0; ri < rowCount; ri += 1) {
                    const a = offs[r.rowFirst[ri]] ?? 0;
                    const b = offs[r.rowLast[ri]] ?? a;
                    rowFillArr[ri] = b - a > 1e-4 ? Math.min(1, Math.max(0, (fw - a) / (b - a))) : (fw >= b ? 1 : 0);
                    rowX0Arr[ri] = r.rowX0[ri];
                    rowWArr[ri] = r.rowW[ri];
                }
                let env = 0;
                for (let wi = 0; wi < line.words.length; wi += 1) {
                    const w = line.words[wi];
                    const g = resolveMonetGlow(nowSec, w.startTime, w.endTime, endT);
                    if (g > env) env = g;
                }
                glowEnv = env;
                if (line.isChorus) {
                    hasActiveChorus = true;
                    activeChorusY = st.y;
                }
            }

            u.uMap.value = item.raster.texture;
            u.uActiveColor.value.copy(_activeCol);
            u.uMutedColor.value.copy(_mutedCol);
            u.uSubColor.value.copy(_subCol);
            u.uGlowColor.value.copy(_glowCol);
            u.uOpacity.value = st.opacity;
            u.uBlurMix.value = st.blurMix;
            u.uRowCount.value = rowCount;
            u.uMainTopV.value = item.raster.mainTopV;
            u.uRowHV.value = item.raster.rowHV;
            u.uSweepBoost.value = item.entry.line.isChorus ? 1.35 : 1.0;
            u.uIsActive.value = item.isActive ? 1.0 : 0.0;
            u.uMainRowBottomV.value = item.raster.mainRowBottomV;
            // 自然克制的轻柔微光（平时 0.10，副歌 0.18），杜绝突兀边框感
            u.uGlowStrength.value = (item.entry.line.isChorus ? 0.18 : 0.10) * (item.isActive ? Math.max(0.15, glowEnv) : 1);
            u.uSlotCenterY.value = st.y;
            u.uSlotHeightM.value = hM;
        }

        for (let s = 0; s < RAIL_POOL_SIZE; s += 1) {
            if (usedSlots.has(s)) continue;
            const st = slotStatesRef.current[s];
            const slotGroup = slotGroupRefs.current[s];
            const mat = slotMaterials[s];
            if (!slotGroup || !mat) continue;
            st.opacity = THREE.MathUtils.damp(st.opacity, 0, 7, dt);
            st.blurMix = THREE.MathUtils.damp(st.blurMix, 1, 7, dt);
            const prevK = st.exitK;
            st.exitK = THREE.MathUtils.damp(st.exitK, 0.98, 7, dt);
            if (prevK > 0) slotGroup.scale.multiplyScalar(st.exitK / prevK);
            if (st.opacity <= 0.005) {
                st.opacity = 0;
                st.boundIndex = -999;
                slotBoundLineRef.current[s] = null;
                slotGroup.visible = false;
            } else {
                mat.uniforms.uOpacity.value = st.opacity;
                mat.uniforms.uBlurMix.value = st.blurMix;
            }
        }

        if (chorusAuraRef.current && chorusAuraMatRef.current) {
            const targetAuraOp = hasActiveChorus && showText ? 0.55 : 0;
            chorusAuraMatRef.current.opacity = THREE.MathUtils.damp(
                chorusAuraMatRef.current.opacity,
                targetAuraOp,
                6.0,
                dt,
            );
            chorusAuraMatRef.current.color.copy(_accCol);
            chorusAuraRef.current.visible = chorusAuraMatRef.current.opacity > 0.01;
            chorusAuraRef.current.position.y = THREE.MathUtils.damp(
                chorusAuraRef.current.position.y,
                activeChorusY,
                10.0,
                dt,
            );
        }

        // 2. 更新左下纯悬浮 3D 音频频谱
        if (showText && monetTuning.showAudioVisualization) {
            const rawSpec = audioBands?.spectrum?.get();
            const bandVals: number[] = audioBands
                ? [
                    audioBands.bass.get() / 255,
                    audioBands.lowMid.get() / 255,
                    audioBands.mid.get() / 255,
                    audioBands.vocal.get() / 255,
                    audioBands.treble.get() / 255,
                ]
                : [0, 0, 0, 0, 0];
            const pwr = audioPower ? Math.min(1.0, Math.max(0, audioPower.get() / 255)) : 0;
            const smoothArr = barSmoothRef.current;

            for (let i = 0; i < SPECTRUM_BAR_COUNT; i += 1) {
                const normIdx = i / (SPECTRUM_BAR_COUNT - 1);
                const envelope = Math.sin(normIdx * Math.PI);
                let targetVal = 0.08;
                if (!staticMode) {
                    const sampled = rawSpec && rawSpec.length > 16
                        ? sampleRawSpectrum(rawSpec, normIdx)
                        : sampleSpectrumProfile(bandVals, normIdx);
                    targetVal = Math.max(0.05, Math.min(1, (sampled * 0.88 + pwr * 0.14) * (0.35 + 0.65 * envelope)));
                } else {
                    targetVal = (0.14 + (Math.sin(i * 0.38) * 0.5 + 0.5) * 0.36) * envelope;
                }
                const rate = targetVal > smoothArr[i] ? 18.0 : 8.5;
                smoothArr[i] = THREE.MathUtils.damp(smoothArr[i], targetVal, rate, dt);

                const x = (normIdx - 0.5) * SPECTRUM_WIDTH_M;
                const h = Math.max(0.008, smoothArr[i] * SPECTRUM_MAX_HEIGHT_M);

                if (monetTuning.audioStyle === 'line') {
                    lineCurvePositions[i * 3] = x;
                    lineCurvePositions[i * 3 + 1] = h;
                    lineCurvePositions[i * 3 + 2] = 0;
                } else if (barsInstancedRef.current) {
                    _dummyObj.position.set(x, 0, 0);
                    _dummyObj.scale.set(1, h, 1);
                    _dummyObj.updateMatrix();
                    barsInstancedRef.current.setMatrixAt(i, _dummyObj.matrix);
                }
            }

            if (monetTuning.audioStyle === 'line') {
                lineCurveMat.color.copy(_primCol);
                lineCurveGeom.attributes.position.needsUpdate = true;
            } else if (barsInstancedRef.current) {
                barMat.color.copy(_primCol).lerp(_accCol, 0.22);
                barsInstancedRef.current.instanceMatrix.needsUpdate = true;
            }
        }

        if (decorGroupRef.current) {
            const t = waterUniforms.uTime.value;
            const n = Math.min(decorSlots.length, MONET_DECOR_COUNT);
            for (let i = 0; i < n; i++) {
                const mesh = decorMeshRefs.current[i];
                if (!mesh || !mesh.visible) continue;
                updateMonetDecorSprite(mesh, decorMaterials[i]!, decorSlots[i]!, t, pageIntroAgeRef.current, staticMode);
            }
        }
    });

    const portraitShiftM = ((monetTuning.portraitOffsetX ?? 0) * STAGE_PX_TO_METER * 0.65);
    const leftWingPosX = LEFT_WING_X * side;
    const leftWingYaw = LEFT_WING_YAW * side;
    const rightWingPosX = (RIGHT_WING_X + portraitShiftM) * side;
    const rightWingYaw = RIGHT_WING_YAW * side;
    const spectrumAnchorX = mirrored
        ? (RAIL_MAX_WIDTH_PX * 0.5 * STAGE_PX_TO_METER - SPECTRUM_WIDTH_M * 0.5)
        : (-RAIL_MAX_WIDTH_PX * 0.5 * STAGE_PX_TO_METER + SPECTRUM_WIDTH_M * 0.5);

    return (
        <group name="spatial-monet-stage">
            {showText && decorHasSlots && (
                <group ref={decorGroupRef}>
                    {Array.from({ length: MONET_DECOR_COUNT }, (_, i) => (
                        <mesh
                            key={i}
                            ref={(el) => { decorMeshRefs.current[i] = el; }}
                            position={[0, 0, -2.85 - (i % 4) * 0.16]}
                            geometry={sharedUnitPlane}
                            material={decorMaterials[i]}
                            visible={false}
                            renderOrder={-1}
                        />
                    ))}
                </group>
            )}

            {/* 左翼（内倾 +7.5°）：上方独立歌名标题区 + 下方带顶部渐隐保护的 7 槽位滚动歌词池 + 纯悬浮 3D 音频频谱 */}
            {showText && (
                <group
                    position={[leftWingPosX, LEFT_WING_Y, LEFT_WING_Z]}
                    rotation={[0, leftWingYaw, 0]}
                >
                    <mesh
                        ref={headerMeshRef}
                        position={[0, HEADER_CENTER_Y, 0.02]}
                        geometry={sharedUnitPlane}
                        scale={[headerEntry.widthM, headerEntry.heightM, 1]}
                    >
                        <meshBasicMaterial
                            ref={headerMatRef}
                            map={headerEntry.texture}
                            transparent
                            depthWrite={false}
                            toneMapped={false}
                        />
                    </mesh>

                    <mesh
                        ref={ruleMeshRef}
                        position={[headerEntry.ruleX, HEADER_CENTER_Y + headerEntry.ruleY, 0.02]}
                        geometry={sharedUnitPlane}
                        scale={[headerEntry.ruleW, headerEntry.ruleH, 1]}
                    >
                        <meshBasicMaterial
                            ref={ruleMatRef}
                            map={ruleTex}
                            color={theme.primaryColor || '#f8fafc'}
                            transparent
                            opacity={0}
                            depthWrite={false}
                            toneMapped={false}
                        />
                    </mesh>

                    {headerEntry.metaTexture && (
                        <mesh
                            ref={metaMeshRef}
                            position={[0, HEADER_CENTER_Y, 0.02]}
                            geometry={sharedUnitPlane}
                            scale={[headerEntry.widthM, headerEntry.heightM, 1]}
                        >
                            <meshBasicMaterial
                                ref={metaMatRef}
                                map={headerEntry.metaTexture}
                                transparent
                                opacity={0}
                                depthWrite={false}
                                toneMapped={false}
                            />
                        </mesh>
                    )}

                    <mesh
                        ref={chorusAuraRef}
                        position={[0, LYRIC_ANCHOR_Y, 0.01]}
                        geometry={sharedUnitPlane}
                        scale={[1.18, 0.38, 1]}
                        visible={false}
                    >
                        <meshBasicMaterial
                            ref={chorusAuraMatRef}
                            map={chorusAuraTex}
                            transparent
                            opacity={0}
                            depthWrite={false}
                            blending={THREE.AdditiveBlending}
                            toneMapped={false}
                        />
                    </mesh>

                    {POOL_SLOTS.map(slotIdx => (
                        <group
                            key={slotIdx}
                            ref={(el) => { slotGroupRefs.current[slotIdx] = el; }}
                            visible={false}
                        >
                            <SpatialInteractiveMesh
                                geometry={sharedUnitPlane}
                                material={slotMaterials[slotIdx]}
                                onSpatialClick={() => {
                                    const targetLine = slotBoundLineRef.current[slotIdx];
                                    if (targetLine && onLyricLineSeek) {
                                        onLyricLineSeek(targetLine.startTime);
                                    }
                                }}
                            />
                        </group>
                    ))}

                    {monetTuning.showAudioVisualization && (
                        <group position={[spectrumAnchorX, SPECTRUM_Y, 0.03]}>
                            {monetTuning.audioStyle === 'line' ? (
                                <primitive object={lineCurveObj} />
                            ) : (
                                <instancedMesh
                                    ref={barsInstancedRef}
                                    args={[barGeom, barMat, SPECTRUM_BAR_COUNT]}
                                    frustumCulled={false}
                                />
                            )}
                        </group>
                    )}
                </group>
            )}

            {/* 右翼（内倾 -11.5°）：无发光外框的纯净圆角立体封面 + 暗场柔和背影 + 仅封面正下方局部水波倒影 */}
            {showPortrait && (
                <group
                    position={[rightWingPosX, RIGHT_WING_Y, RIGHT_WING_Z]}
                    rotation={[0, rightWingYaw, 0]}
                >
                    <group ref={portraitIntroGroupRef}>
                    <group ref={rightSlabFloatRef}>
                        {/* 背面柔和暗场环境阴影（营造自然三维空间悬浮感，无任何外溢亮边框） */}
                        <mesh
                            position={[0, -0.018, -0.025]}
                            geometry={coverShadowGeom}
                            material={coverShadowMat}
                            renderOrder={11}
                        />

                        {/* 无边框圆角封面主体 */}
                        <mesh
                            position={[0, 0, 0.002]}
                            geometry={coverFaceGeom}
                            material={coverFaceMat}
                            renderOrder={15}
                        />
                    </group>

                    {/* 严格限制在封面底边正下方一小片的局部水面倒影 */}
                    <mesh
                        position={[0, -coverH * 0.5 - 0.016 - waterPatchH * 0.5, 0.001]}
                        geometry={waterPatchGeom}
                        material={waterPatchMat}
                        renderOrder={14}
                    />
                    </group>
                </group>
            )}
        </group>
    );
};
