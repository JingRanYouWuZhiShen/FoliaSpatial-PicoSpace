import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { layoutWithLines, prepareWithSegments } from '@chenglou/pretext';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import {
    DEFAULT_CAPPELLA_TUNING,
    type CappellaTuning,
    type Line,
    type Theme,
} from '../types';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import { shouldPreheatLine, useVisualizerRuntime } from '../components/visualizer/runtime';
import {
    builtinAvatarImages,
    resolveCappellaAvatarUrl,
} from '../components/visualizer/cappella/avatarImages';
import {
    measureBubbleText,
} from '../components/visualizer/cappella/cappellaBubbleMetrics';
import {
    AVATAR_GRID_SIZE,
    CAPPELLA_BUBBLE_FONT_WEIGHT,
    CAPPELLA_BUBBLE_TEXT_OPTIONS,
    CAPPELLA_LAYOUT_CACHE_LIMIT,
    CAPPELLA_PREHEAT_WINDOW,
    CAPPELLA_WIDTH_LOOKAHEAD_SECONDS,
    DEFAULT_CHAR_FADE_MS,
    LEFT_AVATAR_INDICES,
    MAX_VISIBLE_MESSAGES,
    RIGHT_AVATAR_INDEX,
} from '../components/visualizer/cappella/cappellaConstants';
import { getCappellaIntensityConfig } from '../components/visualizer/cappella/cappellaIntensity';
import {
    formatTimestamp,
    getTimedMessageState,
    getVisibleLineIndexAtTime,
    getVisibleMessages,
} from '../components/visualizer/cappella/cappellaMessageLayout';
import { buildCappellaMessages } from '../components/visualizer/cappella/cappellaMessages';
import {
    buildCharacterFadeDurationsMs,
    buildCharacterRevealTimes,
    getCharacterCountAtTime,
    getTimestampReadyTimeFromMetrics,
} from '../components/visualizer/cappella/cappellaReveal';
import {
    isTimedMessage,
    type BubbleSize,
    type CappellaMessage,
} from '../components/visualizer/cappella/cappellaTypes';
import { builtinEmoImages } from '../components/visualizer/cappella/emoImages';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../utils/fontStacks';
import { splitLyricGraphemes } from '../utils/lyrics/graphemeTiming';
import { getLineRenderEndTime } from '../utils/lyrics/renderHints';
import { rememberBounded } from '../utils/textMeasureCache';
import { loadCorsSafeImage } from './spatialCoverLoader';
import {
    RASTER_DPI_SCALE,
    SpatialTextRasterCache,
    createSpatialTextMaterial,
    type SpatialSingleLineRaster,
    type SpatialTextMaterialUniforms,
} from './spatialLyricRaster';
import { SpatialSubtitleOverlay3D } from './SpatialSubtitleOverlay3D';

// src/spatial/SpatialCappellaStage.tsx
// 「群唱 (cappella)」原生 3D 空间对唱聊天舞台：
// - 1:1 复刻 2D 群唱多歌手对话编排、0.2s 前瞻气泡平滑扩宽、逐字按音长淡入、105° 斜向流光扫掠、四源圆形头像、
//   间奏/情绪回复贴纸摇摆 (±1.6°) 及句尾唱毕时间戳 (m:ss) 延迟上浮；
// - 定制高通透深色黑系磨砂玻璃气泡着色器（左气泡 alpha ~0.22-0.30，右气泡 alpha ~0.26-0.36 + 1px 微光细边 + 不对称对话尾角），
//   后方 360° 星空清晰透出且亮白文字对比锐利；
// - 预分配固定 22 槽位对象池（20 条可见 + 2 条顶部退场缓冲），切句零 <mesh> 挂载销毁。

const STAGE_Z = -2.38;
const ACTIVE_POP_Z_M = 0.065;
const CHAT_PX_TO_METER = 0.00182;
const VIRTUAL_VIEWPORT_W = 920;
const VIRTUAL_VIEWPORT_H = 690;
const PANEL_WIDTH_PX = 760;
const BUBBLE_GROUP_RATIO = 0.68;
const AVATAR_SIZE_PX = 40;
const AVATAR_GAP_PX = 12;
const ROW_GAP_PX = 12;
const EMO_TOP_PAD_PX = 32;
const CHAT_TOP_WORLD_Y = 0.62;
const POOL_SIZE = MAX_VISIBLE_MESSAGES + 2;
const POOL_INDICES = Array.from({ length: POOL_SIZE }, (_, i) => i);
const LEFT_YAW_RAD = THREE.MathUtils.degToRad(4.5);
const RIGHT_YAW_RAD = THREE.MathUtils.degToRad(-4.5);

const COMMON_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

// SDF 四角独立圆角深色黑系高通透半透明磨砂聊天框着色器（含 1px 玻璃亮边与正唱 105° 斜向流光扫掠）
const CAPPELLA_DARK_BUBBLE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;

uniform vec2 uSizePx;
uniform vec4 uRadiiPx; // (top-right, bottom-right, top-left, bottom-left) in Inigo Quilez sdRoundBox order
uniform vec3 uBgColor;
uniform float uBgAlpha;
uniform vec3 uBorderColor;
uniform float uBorderAlpha;
uniform float uOpacity;
uniform float uIsActive;
uniform float uGlowPhase;
uniform float uGlowAlpha;

float sdRoundedBox(vec2 p, vec2 b, vec4 r) {
    r.xy = (p.x > 0.0) ? r.xy : r.zw;
    r.x  = (p.y > 0.0) ? r.x  : r.y;
    vec2 q = abs(p) - b + r.x;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r.x;
}

void main() {
    if (uOpacity <= 0.003) discard;

    vec2 halfSize = uSizePx * 0.5;
    // vUv: (0,0) bottom-left -> (1,1) top-right
    vec2 p = (vUv - 0.5) * uSizePx;
    vec4 maxR = min(uRadiiPx, vec4(min(halfSize.x, halfSize.y)));
    float d = sdRoundedBox(p, halfSize - vec2(0.75), maxR);

    float fillMask = 1.0 - smoothstep(-0.65, 0.65, d);
    if (fillMask <= 0.003) discard;

    // 1.15px 锐利抗锯齿玻璃微光描边 + 顶部极细腻微高光折射
    float borderBand = 1.0 - smoothstep(0.0, 1.35, abs(d + 0.55));
    float topSheen = smoothstep(0.35, 1.0, vUv.y) * 0.05;

    vec3 col = uBgColor + vec3(topSheen);
    float alpha = uBgAlpha;

    // 2D CappellaBubbleGlow 105° 斜向流光扫掠
    if (uIsActive > 0.5 && uGlowAlpha > 0.003) {
        float diag = (vUv.x * 0.966 + (1.0 - vUv.y) * 0.259);
        float sweepCenter = fract(uGlowPhase) * 1.65 - 0.32;
        float dist = abs(diag - sweepCenter);
        float sweep = exp(-dist * dist * 34.0) * uGlowAlpha;
        col = mix(col, vec3(0.95, 0.97, 1.0), clamp(sweep * 0.65, 0.0, 0.45));
        alpha = min(0.88, alpha + sweep * 0.24);
    }

    // 合成边缘描边
    float rimMix = clamp(borderBand * (uBorderAlpha / max(0.08, alpha + uBorderAlpha)), 0.0, 1.0);
    vec3 finalRgb = mix(col, uBorderColor, rimMix * 0.85);
    float finalA = clamp(max(alpha, borderBand * uBorderAlpha), 0.0, 0.95) * fillMask * uOpacity;
    if (finalA <= 0.003) discard;

    gl_FragColor = vec4(finalRgb, finalA);
    #include <colorspace_fragment>
}
`;

// 激活气泡柔和投影：SDF 圆角矩形外侧高斯近似衰减，仅外部发光（气泡内部由气泡自身覆盖，避免深色底上出现黑盒）
const CAPPELLA_SOFT_SHADOW_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;

uniform vec2 uQuadPx;   // 整个阴影 quad 的像素尺寸
uniform vec2 uBoxPx;    // 气泡本体像素尺寸
uniform vec2 uOffsetPx; // 阴影相对气泡的偏移（y 向下为负）
uniform vec4 uRadiiPx;
uniform vec3 uColor;
uniform float uAlpha;
uniform float uSigmaPx;

float sdRoundedBox(vec2 p, vec2 b, vec4 r) {
    r.xy = (p.x > 0.0) ? r.xy : r.zw;
    r.x  = (p.y > 0.0) ? r.x  : r.y;
    vec2 q = abs(p) - b + r.x;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r.x;
}

void main() {
    if (uAlpha <= 0.003) discard;
    vec2 p = (vUv - 0.5) * uQuadPx - uOffsetPx;
    vec2 halfBox = uBoxPx * 0.5;
    vec4 maxR = min(uRadiiPx, vec4(min(halfBox.x, halfBox.y)));
    float d = sdRoundedBox(p, halfBox, maxR);
    float t = d / max(1.0, uSigmaPx);
    float a = exp(-max(t + 0.35, 0.0) * max(t + 0.35, 0.0) * 2.2);
    // \u6c14\u6ce1\u5185\u90e8\u5927\u5e45\u51cf\u5f31\uff0c\u907f\u514d\u900f\u8fc7\u78e8\u7802\u73bb\u7483\u770b\u5230\u9ed1\u76d2
    a *= 0.3 + 0.7 * smoothstep(-14.0, 2.0, d);
    // quad 边缘淡出，保证无硬边
    vec2 e = min(vUv, 1.0 - vUv) * uQuadPx;
    a *= smoothstep(0.0, uSigmaPx * 0.8, min(e.x, e.y));
    float outA = a * uAlpha;
    if (outA <= 0.002) discard;
    gl_FragColor = vec4(uColor, outA);
    #include <colorspace_fragment>
}
`;

// 圆形歌手头像着色器（支持图片/九宫格封面 UV 裁切/双色渐变 + 1px 柔白圆环描边）
const CAPPELLA_AVATAR_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;

uniform sampler2D uMap;
uniform float uHasMap;
uniform vec2 uUvOffset;
uniform vec2 uUvScale;
uniform vec3 uGradColorA;
uniform vec3 uGradColorB;
uniform float uOpacity;

void main() {
    if (uOpacity <= 0.003) discard;
    vec2 p = vUv - 0.5;
    float r = length(p);
    float circleMask = 1.0 - smoothstep(0.475, 0.50, r);
    if (circleMask <= 0.003) discard;

    vec3 col;
    if (uHasMap > 0.5) {
        vec2 sampleUv = uUvOffset + vUv * uUvScale;
        col = texture2D(uMap, clamp(sampleUv, 0.002, 0.998)).rgb;
    } else {
        float g = clamp((vUv.x + (1.0 - vUv.y)) * 0.5, 0.0, 1.0);
        col = mix(uGradColorA, uGradColorB, g);
    }

    float rim = smoothstep(0.445, 0.475, r) * (1.0 - smoothstep(0.478, 0.50, r));
    col = mix(col, vec3(1.0), rim * 0.30);

    gl_FragColor = vec4(col, circleMask * uOpacity);
    #include <colorspace_fragment>
}
`;

// 圆角表情贴纸着色器
const CAPPELLA_EMO_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;

uniform sampler2D uMap;
uniform float uHasMap;
uniform float uOpacity;
uniform vec3 uFallbackColor;

float sdRoundRect(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

void main() {
    if (uOpacity <= 0.003) discard;
    float d = sdRoundRect(vUv - 0.5, vec2(0.48), 0.12);
    float mask = 1.0 - smoothstep(-0.012, 0.012, d);
    if (mask <= 0.003) discard;

    if (uHasMap < 0.5) {
        gl_FragColor = vec4(uFallbackColor * 0.25, mask * 0.25 * uOpacity);
        return;
    }

    vec4 texel = texture2D(uMap, vUv);
    float outA = texel.a * mask * uOpacity;
    if (outA <= 0.003) discard;
    gl_FragColor = vec4(texel.rgb, outA);
    #include <colorspace_fragment>
}
`;

interface BubbleBodyRaster {
    key: string;
    texture: THREE.CanvasTexture;
    widthPx: number;
    heightPx: number;
}

const buildStaticBubbleTextRaster = (params: {
    key: string;
    text: string;
    fontSpec: string;
    lineHeightPx: number;
    maxTextWidthPx: number;
    boxWidthPx: number;
    boxHeightPx: number;
    padX: number;
    padY: number;
}): BubbleBodyRaster => {
    const {
        key,
        text,
        fontSpec,
        lineHeightPx,
        maxTextWidthPx,
        boxWidthPx,
        boxHeightPx,
        padX,
        padY,
    } = params;

    const prepared = prepareWithSegments(text || ' ', fontSpec, CAPPELLA_BUBBLE_TEXT_OPTIONS);
    const layout = layoutWithLines(prepared, Math.max(16, maxTextWidthPx), Math.round(lineHeightPx));

    const dpi = Math.min(2.35, RASTER_DPI_SCALE);
    const safeBoxW = Math.max(32, Math.ceil(boxWidthPx));
    const safeBoxH = Math.max(32, Math.ceil(boxHeightPx));
    const cw = Math.min(2048, Math.max(64, Math.ceil(safeBoxW * dpi)));
    const ch = Math.min(2048, Math.max(48, Math.ceil(safeBoxH * dpi)));
    const logicalW = cw / dpi;
    const logicalH = ch / dpi;

    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d')!;

    // 纯黑实底写入 R 通道锐利字形掩码，100% 杜绝深黑半透气泡上的灰色边缘光圈
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, cw, ch);

    ctx.save();
    ctx.scale(dpi, dpi);
    ctx.font = fontSpec;
    ctx.fillStyle = '#ff0000';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < layout.lines.length; i += 1) {
        const lineText = layout.lines[i].text;
        const midY = padY + i * lineHeightPx + lineHeightPx * 0.52;
        ctx.fillText(lineText, padX, midY);
    }
    ctx.restore();

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.NoColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;

    return {
        key,
        texture,
        widthPx: logicalW,
        heightPx: logicalH,
    };
};

// ============================================================================
// 严格卡点逐字/逐音节流式输出时间表与固定尺寸 WebGL2 流式文字画布缓冲
// 100% 对齐 2D 群唱及全套卡拉 OK 歌词时间轴（TTML / YRC / QRC / LRC 唱到哪输出到哪，绝不提前抢跑），
// 并根除 WebGL2 immutable texStorage2D 动态改 canvas 宽高导致的贴图冻结/拉伸问题。
// ============================================================================

const STREAM_DPI = 2.3;
const DEFAULT_STREAM_LOGICAL_W = 576;
const DEFAULT_STREAM_LOGICAL_H = 384;
const STREAM_POOL_COUNT = 4;
const MIN_CHAR_FADE_SEC = 0.045;
const MAX_CHAR_FADE_SEC = 0.42;

interface SpatialStreamingBubbleMetrics {
    characters: string[];
    sizes: BubbleSize[];
    streamRevealTimes: number[];
    charFadeDurationsSec: number[];
    bubbleTargetTimes: number[];
    streamCompleteTime: number;
    timestampReadyTime: number;
}

const buildKaraokeRevealTimeline = (line: Line, characters: string[]): {
    streamRevealTimes: number[];
    charFadeDurationsSec: number[];
    streamCompleteTime: number;
    timestampReadyTime: number;
} => {
    const count = characters.length;
    if (count === 0) {
        return {
            streamRevealTimes: [],
            charFadeDurationsSec: [],
            streamCompleteTime: line.startTime,
            timestampReadyTime: line.endTime,
        };
    }

    const rawRevealTimes = buildCharacterRevealTimes(line, characters);
    const rawFadeMs = buildCharacterFadeDurationsMs(line, characters);

    const streamRevealTimes = new Array<number>(count);
    const charFadeDurationsSec = new Array<number>(count);

    // 100% 保留词/音节原始开唱时刻（仅做单调非递减保护以确保二分查找精确，绝不压缩句长或限制单字时长）
    let monotonicFloor = line.startTime;
    for (let i = 0; i < count; i += 1) {
        const rawT = rawRevealTimes[i];
        const safeT = Number.isFinite(rawT) ? Math.max(monotonicFloor, rawT) : monotonicFloor;
        streamRevealTimes[i] = safeT;
        monotonicFloor = safeT;

        const fadeSec = (rawFadeMs[i] ?? DEFAULT_CHAR_FADE_MS) / 1000;
        charFadeDurationsSec[i] = THREE.MathUtils.clamp(fadeSec, MIN_CHAR_FADE_SEC, MAX_CHAR_FADE_SEC);
    }

    const lastIdx = count - 1;
    const lastFadeComplete = streamRevealTimes[lastIdx]! + charFadeDurationsSec[lastIdx]! + 0.02;
    const timestampReadyTime = getTimestampReadyTimeFromMetrics(line, streamRevealTimes, rawFadeMs);

    return {
        streamRevealTimes,
        charFadeDurationsSec,
        streamCompleteTime: lastFadeComplete,
        timestampReadyTime: Math.max(lastFadeComplete, timestampReadyTime),
    };
};

const getOrBuildStreamingBubbleMetrics = (
    cache: Map<string, SpatialStreamingBubbleMetrics>,
    params: {
        line: Line;
        theme: Theme;
        fontSize: number;
        lineHeightPx: number;
        maxTextWidth: number;
        paddingX: number;
        paddingY: number;
    },
): SpatialStreamingBubbleMetrics => {
    const {
        line,
        theme,
        fontSize,
        lineHeightPx,
        maxTextWidth,
        paddingX,
        paddingY,
    } = params;

    const wordTimingDigest = line.words.length > 0
        ? `${line.words[0]!.startTime.toFixed(3)}_${line.words[line.words.length - 1]!.endTime.toFixed(3)}`
        : 'nowords';

    const cacheKey = [
        'KARAOKE_SYNC_V3',
        line.startTime.toFixed(3),
        line.endTime.toFixed(3),
        line.words.length,
        wordTimingDigest,
        line.fullText,
        resolveThemeFontStack(theme),
        resolveThemeFontWeight(theme, CAPPELLA_BUBBLE_FONT_WEIGHT),
        fontSize.toFixed(2),
        lineHeightPx.toFixed(2),
        maxTextWidth,
        paddingX,
        paddingY,
    ].join('|');

    const hit = cache.get(cacheKey);
    if (hit) {
        cache.delete(cacheKey);
        cache.set(cacheKey, hit);
        return hit;
    }

    const characters = splitLyricGraphemes(line.fullText);
    const {
        streamRevealTimes,
        charFadeDurationsSec,
        streamCompleteTime,
        timestampReadyTime,
    } = buildKaraokeRevealTimeline(line, characters);
    const bubbleTargetTimes = streamRevealTimes.map(t => t - CAPPELLA_WIDTH_LOOKAHEAD_SECONDS);

    // 预计算前缀气泡尺寸并保证宽高单调不减，使气泡随正唱文字向右/向下丝滑生长
    const sizes: BubbleSize[] = [];
    let maxWSoFar = 72;
    let maxHSoFar = Math.ceil(lineHeightPx + paddingY * 2 + 2);

    for (let visibleCount = 0; visibleCount <= characters.length; visibleCount += 1) {
        const prefixText = characters.slice(0, visibleCount).join('');
        const measured = measureBubbleText({
            text: prefixText,
            theme,
            fontSize,
            lineHeightPx,
            maxTextWidth,
            paddingX,
            paddingY,
        });
        maxWSoFar = Math.max(maxWSoFar, measured.width);
        maxHSoFar = Math.max(maxHSoFar, measured.height);
        sizes.push({
            width: maxWSoFar,
            height: maxHSoFar,
        });
    }

    const built: SpatialStreamingBubbleMetrics = {
        characters,
        sizes,
        streamRevealTimes,
        charFadeDurationsSec,
        bubbleTargetTimes,
        streamCompleteTime,
        timestampReadyTime,
    };
    return rememberBounded(cache, cacheKey, built, CAPPELLA_LAYOUT_CACHE_LIMIT);
};

interface StreamingTextBuffer {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    texture: THREE.CanvasTexture;
    logicalW: number;
    logicalH: number;
    lastSignature: string;
    boundMessageId: string;
    lastUsedFrame: number;
}

const createTextureForStreamingCanvas = (canvas: HTMLCanvasElement): THREE.CanvasTexture => {
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.NoColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    return texture;
};

const createStreamingTextBuffer = (): StreamingTextBuffer => {
    const logicalW = DEFAULT_STREAM_LOGICAL_W;
    const logicalH = DEFAULT_STREAM_LOGICAL_H;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(logicalW * STREAM_DPI);
    canvas.height = Math.ceil(logicalH * STREAM_DPI);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    return {
        canvas,
        ctx,
        texture: createTextureForStreamingCanvas(canvas),
        logicalW,
        logicalH,
        lastSignature: '',
        boundMessageId: '',
        lastUsedFrame: -1,
    };
};

/**
 * 若极端超长多段落歌词超出默认 576x384 逻辑画布，安全销毁旧 WebGL2 纹理并按新容量重建 CanvasTexture，
 * 严禁在已初始化的 WebGL2 texStorage2D 纹理背后直接原地改大 canvas.width/height。
 */
const ensureStreamingBufferCapacity = (
    buf: StreamingTextBuffer,
    requiredBoxW: number,
    requiredBoxH: number,
): void => {
    if (requiredBoxW <= buf.logicalW && requiredBoxH <= buf.logicalH) {
        return;
    }
    const nextLogicalW = Math.max(buf.logicalW, Math.ceil(requiredBoxW + 32));
    const nextLogicalH = Math.max(buf.logicalH, Math.ceil(requiredBoxH + 48));
    buf.texture.dispose();
    buf.logicalW = nextLogicalW;
    buf.logicalH = nextLogicalH;
    buf.canvas.width = Math.min(2048, Math.ceil(nextLogicalW * STREAM_DPI));
    buf.canvas.height = Math.min(2048, Math.ceil(nextLogicalH * STREAM_DPI));
    buf.texture = createTextureForStreamingCanvas(buf.canvas);
    buf.lastSignature = '';
};

/** 绘制正在流式输出的当前激活气泡文字（1:1 恒定逻辑像素比例，保留原生字距连字，永不拉伸） */
const updateStreamingTextBuffer = (
    buf: StreamingTextBuffer,
    params: {
        messageId: string;
        metrics: SpatialStreamingBubbleMetrics;
        visibleCharCount: number;
        nowSec: number;
        fontSpec: string;
        lineHeightPx: number;
        maxTextWidthPx: number;
        fullBoxW: number;
        fullBoxH: number;
        padX: number;
        padY: number;
    },
): void => {
    const {
        messageId,
        metrics,
        visibleCharCount,
        nowSec,
        fontSpec,
        lineHeightPx,
        maxTextWidthPx,
        fullBoxW,
        fullBoxH,
        padX,
        padY,
    } = params;

    ensureStreamingBufferCapacity(buf, fullBoxW, fullBoxH);

    const clampedCount = Math.max(0, Math.min(visibleCharCount, metrics.characters.length));
    const charAlphas: number[] = new Array<number>(clampedCount);
    let fadeHash = '';
    for (let i = 0; i < clampedCount; i += 1) {
        const revTime = metrics.streamRevealTimes[i] ?? 0;
        const fadeSec = metrics.charFadeDurationsSec[i] ?? 0.14;
        const raw = THREE.MathUtils.clamp((nowSec - revTime) / Math.max(MIN_CHAR_FADE_SEC, fadeSec), 0, 1);
        const eased = 1 - (1 - raw) * (1 - raw);
        charAlphas[i] = eased;
        if (eased < 0.995) {
            fadeHash += `${i}:${Math.round(eased * 24)};`;
        }
    }

    const sig = `${messageId}|${fontSpec}|${clampedCount}|${fadeHash}`;
    if (buf.lastSignature === sig) {
        return;
    }
    buf.lastSignature = sig;

    const cw = buf.canvas.width;
    const ch = buf.canvas.height;
    const ctx = buf.ctx;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, cw, ch);

    if (clampedCount === 0) {
        buf.texture.needsUpdate = true;
        return;
    }

    const visibleStr = metrics.characters.slice(0, clampedCount).join('');
    const prepared = prepareWithSegments(visibleStr, fontSpec, CAPPELLA_BUBBLE_TEXT_OPTIONS);
    const layout = layoutWithLines(prepared, Math.max(16, maxTextWidthPx), Math.round(lineHeightPx));

    ctx.save();
    ctx.scale(cw / buf.logicalW, ch / buf.logicalH);
    ctx.font = fontSpec;
    ctx.fillStyle = '#ff0000';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    let charCursor = 0;
    for (let rowIdx = 0; rowIdx < layout.lines.length; rowIdx += 1) {
        const rowText = layout.lines[rowIdx].text;
        const rowGraphemes = splitLyricGraphemes(rowText);
        const midY = padY + rowIdx * lineHeightPx + lineHeightPx * 0.52;

        // 统计本行前部已完成淡入 (alpha >= 0.995) 的稳定前缀，一次性整串绘制以保留 100% 原生字体连字与字距
        let settledCount = 0;
        for (let ci = 0; ci < rowGraphemes.length; ci += 1) {
            const a = charAlphas[Math.min(charCursor + ci, charAlphas.length - 1)] ?? 1;
            if (a >= 0.995) {
                settledCount = ci + 1;
            } else {
                break;
            }
        }

        if (settledCount > 0) {
            ctx.globalAlpha = 1;
            ctx.fillText(rowGraphemes.slice(0, settledCount).join(''), padX, midY);
        }

        // 仅对末尾正在流式浮现的 1~4 个字符按前缀真实排版宽度逐字叠加柔和渐显
        for (let ci = settledCount; ci < rowGraphemes.length; ci += 1) {
            const alpha = charAlphas[Math.min(charCursor + ci, charAlphas.length - 1)] ?? 1;
            if (alpha > 0.005) {
                const prefixStr = ci > 0 ? rowGraphemes.slice(0, ci).join('') : '';
                const offsetX = prefixStr ? ctx.measureText(prefixStr).width : 0;
                ctx.globalAlpha = alpha;
                ctx.fillText(rowGraphemes[ci], padX + offsetX, midY);
            }
        }

        charCursor += rowGraphemes.length;
        // 跳过行间折行吸收的空白或换行符，保持与 metrics.characters 索引严格对齐
        while (
            charCursor < clampedCount
            && (metrics.characters[charCursor] === '\n' || /^\s+$/.test(metrics.characters[charCursor]))
        ) {
            const nextRowFirst = layout.lines[rowIdx + 1]
                ? splitLyricGraphemes(layout.lines[rowIdx + 1].text)[0]
                : null;
            if (nextRowFirst && metrics.characters[charCursor] === nextRowFirst) {
                break;
            }
            charCursor += 1;
        }
    }

    ctx.globalAlpha = 1;
    ctx.restore();
    buf.texture.needsUpdate = true;
};

/** 解析高通透偏深色黑色系聊天框配色 */
const SCRATCH_PRIM = new THREE.Color();
const SCRATCH_SEC = new THREE.Color();
const SCRATCH_ACC = new THREE.Color();
const SCRATCH_WHITE = new THREE.Color('#ffffff');
const BUBBLE_STATE_TWEEN_SEC = 0.2;
const SHADOW_QUAD_PAD_PX = 56;
const SHADOW_OFFSET_Y_PX = -18;
const SHADOW_SIGMA_PX = 22;
const bubbleBgAlphaOut = { bgAlpha: 0, borderAlpha: 0 };

const resolveDarkTranslucentBubbleColors = (
    message: CappellaMessage,
    activeT: number,
    theme: Theme,
    outBg: THREE.Color,
    outBorder: THREE.Color,
    outText: THREE.Color,
): { bgAlpha: number; borderAlpha: number } => {
    const prim = SCRATCH_PRIM.set(theme.primaryColor || '#f1f5f9');
    const sec = SCRATCH_SEC.set(theme.secondaryColor || '#94a3b8');
    const acc = SCRATCH_ACC.set(theme.accentColor || theme.primaryColor || '#38bdf8');
    const white = SCRATCH_WHITE;
    const out = bubbleBgAlphaOut;

    if (message.side === 'right') {
        // 右侧主声部：深炭黑微染主题暗调 + 高通透半透明 (active 0.36 / passed 0.26)
        outBg.set('#080a10').lerp(acc, 0.11);
        outBorder.copy(white).lerp(acc, 0.50);
        outText.set('#f8fafc');
        out.bgAlpha = 0.26 + (0.36 - 0.26) * activeT;
        out.borderAlpha = 0.16 + (0.28 - 0.16) * activeT;
        return out;
    }

    // 左侧群唱声部：曜石冷黑高通透底 (active 0.30 / passed 0.22)，随歌手 avatarIndex 微调冷色阶
    const avatarTone = (message.avatarIndex % (AVATAR_GRID_SIZE * AVATAR_GRID_SIZE))
        / (AVATAR_GRID_SIZE * AVATAR_GRID_SIZE - 1);
    outBg.set('#06080d').lerp(sec, 0.05 + avatarTone * 0.06);
    outBorder.copy(white).lerp(sec, 0.28);
    outText.set('#e8edf5').lerp(prim, 0.28);
    out.bgAlpha = 0.22 + (0.30 - 0.22) * activeT;
    out.borderAlpha = 0.13 + (0.22 - 0.13) * activeT;
    return out;
};

interface RowSlotState {
    messageId: string;
    message: CappellaMessage | null;
    exiting: boolean;
    exitElapsed: number;
    yPx: number;
    velYPx: number;
    targetYPx: number;
    scale: number;
    velScale: number;
    opacity: number;
    zPopM: number;
    bubbleW: number;
    bubbleH: number;
    fullBoxW: number;
    fullBoxH: number;
    tsOpacity: number;
    tsSlidePx: number;
    /** 0..1 线性进度（200ms），渲染时经 smoothstep 缓动 */
    activeP: number;
}

const createEmptyRowSlot = (): RowSlotState => ({
    messageId: '',
    message: null,
    exiting: false,
    exitElapsed: 0,
    yPx: 0,
    velYPx: 0,
    targetYPx: 0,
    scale: 1,
    velScale: 0,
    opacity: 0,
    zPopM: 0,
    bubbleW: 120,
    bubbleH: 52,
    fullBoxW: 120,
    fullBoxH: 52,
    tsOpacity: 0,
    tsSlidePx: 4,
    activeP: 0,
});

export interface SpatialCappellaStageProps {
    visualizerProps: VisualizerSharedProps;
}

export const SpatialCappellaStage: React.FC<SpatialCappellaStageProps> = ({
    visualizerProps,
}) => {
    const {
        currentTime,
        currentLineIndex,
        lines,
        theme,
        subtitleTheme,
        showText = true,
        songTitle,
        coverUrl,
        seed,
        lyricsFontScale = 1,
        subtitleFontScale = 1,
        subtitleOverlayOpacity,
        subtitleOverlayBackground,
        subtitleUpcomingLyricsBlur,
        hideTranslationSubtitle = false,
        subtitleOverlayLayout,
        cappellaTuning = DEFAULT_CAPPELLA_TUNING,
        cappellaCustomEmojiImages = [],
        cappellaCustomAvatarImages = [],
        paused = false,
    } = visualizerProps;

    const { t } = useTranslation();
    const titleText = songTitle?.trim() || t('ui.noTrack');
    const avatarSeed = seed ?? titleText;
    const intensityConfig = useMemo(
        () => getCappellaIntensityConfig(theme.animationIntensity),
        [theme.animationIntensity],
    );

    const resolvedTuning = useMemo<CappellaTuning>(() => ({
        showEmoMessages: cappellaTuning?.showEmoMessages ?? DEFAULT_CAPPELLA_TUNING.showEmoMessages,
        emojiPackSource: (
            cappellaTuning?.emojiPackSource === 'custom' && cappellaCustomEmojiImages.length > 0
                ? 'custom'
                : DEFAULT_CAPPELLA_TUNING.emojiPackSource
        ),
        avatarSource: (
            cappellaTuning?.avatarSource === 'builtin'
            || cappellaTuning?.avatarSource === 'color'
            || cappellaTuning?.avatarSource === 'cover'
            || (cappellaTuning?.avatarSource === 'custom' && cappellaCustomAvatarImages.length > 0)
                ? cappellaTuning.avatarSource
                : DEFAULT_CAPPELLA_TUNING.avatarSource
        ),
    }), [
        cappellaCustomAvatarImages.length,
        cappellaCustomEmojiImages.length,
        cappellaTuning?.avatarSource,
        cappellaTuning?.emojiPackSource,
        cappellaTuning?.showEmoMessages,
    ]);

    const activeEmoImages = useMemo(
        () => (resolvedTuning.emojiPackSource === 'custom' && cappellaCustomEmojiImages.length > 0
            ? cappellaCustomEmojiImages
            : builtinEmoImages),
        [cappellaCustomEmojiImages, resolvedTuning.emojiPackSource],
    );

    const customAvatarImages = useMemo(
        () => (resolvedTuning.avatarSource === 'custom' ? cappellaCustomAvatarImages : []),
        [cappellaCustomAvatarImages, resolvedTuning.avatarSource],
    );

    const messages = useMemo(
        () => buildCappellaMessages(lines, titleText, intensityConfig, resolvedTuning, activeEmoImages, false),
        [activeEmoImages, intensityConfig, lines, resolvedTuning, titleText],
    );

    const baseFontSize = Math.max(16, Math.min(26, Math.round(19 * lyricsFontScale)));
    const maxTextWidthPx = Math.max(140, Math.floor(PANEL_WIDTH_PX * BUBBLE_GROUP_RATIO - 56));

    const { activeLine, recentCompletedLine, upcomingLine, nextLines } = useVisualizerRuntime({
        currentTime,
        currentLineIndex,
        lines,
        getLineEndTime: getLineRenderEndTime,
    });

    const streamingMetricsCacheRef = useRef(new Map<string, SpatialStreamingBubbleMetrics>());
    const staticBubbleRasterCacheRef = useRef(new Map<string, BubbleBodyRaster>());
    const imageTexCacheRef = useRef(new Map<string, THREE.Texture | null>());
    const imageLoadCancelRef = useRef<Array<() => void>>([]);

    const rasterCache = useMemo(() => new SpatialTextRasterCache(120), []);
    const streamingBuffers = useMemo(
        () => Array.from({ length: STREAM_POOL_COUNT }, () => createStreamingTextBuffer()),
        [],
    );
    const sharedPlaneGeom = useMemo(() => new THREE.PlaneGeometry(1, 1), []);

    const bubbleMaterials = useMemo(
        () => POOL_INDICES.map(() => new THREE.ShaderMaterial({
            vertexShader: COMMON_VERT,
            fragmentShader: CAPPELLA_DARK_BUBBLE_FRAG,
            uniforms: {
                uSizePx: { value: new THREE.Vector2(160, 56) },
                uRadiiPx: { value: new THREE.Vector4(24, 24, 24, 6) },
                uBgColor: { value: new THREE.Color('#080a10') },
                uBgAlpha: { value: 0.30 },
                uBorderColor: { value: new THREE.Color('#ffffff') },
                uBorderAlpha: { value: 0.16 },
                uOpacity: { value: 0 },
                uIsActive: { value: 0 },
                uGlowPhase: { value: 0 },
                uGlowAlpha: { value: 0 },
            },
            transparent: true,
            depthWrite: false,
            toneMapped: false,
        })),
        [],
    );

    const shadowMaterials = useMemo(
        () => POOL_INDICES.map(() => new THREE.ShaderMaterial({
            vertexShader: COMMON_VERT,
            fragmentShader: CAPPELLA_SOFT_SHADOW_FRAG,
            uniforms: {
                uQuadPx: { value: new THREE.Vector2(200, 100) },
                uBoxPx: { value: new THREE.Vector2(160, 56) },
                uOffsetPx: { value: new THREE.Vector2(0, SHADOW_OFFSET_Y_PX) },
                uRadiiPx: { value: new THREE.Vector4(24, 24, 24, 6) },
                uColor: { value: new THREE.Color('#000000') },
                uAlpha: { value: 0 },
                uSigmaPx: { value: SHADOW_SIGMA_PX },
            },
            transparent: true,
            depthWrite: false,
            toneMapped: false,
        })),
        [],
    );

    const textMaterials = useMemo(() => POOL_INDICES.map(() => createSpatialTextMaterial()), []);
    const tsMaterials = useMemo(() => POOL_INDICES.map(() => createSpatialTextMaterial()), []);

    const avatarMaterials = useMemo(
        () => POOL_INDICES.map(() => new THREE.ShaderMaterial({
            vertexShader: COMMON_VERT,
            fragmentShader: CAPPELLA_AVATAR_FRAG,
            uniforms: {
                uMap: { value: null },
                uHasMap: { value: 0 },
                uUvOffset: { value: new THREE.Vector2(0, 0) },
                uUvScale: { value: new THREE.Vector2(1, 1) },
                uGradColorA: { value: new THREE.Color('#38bdf8') },
                uGradColorB: { value: new THREE.Color('#818cf8') },
                uOpacity: { value: 0 },
            },
            transparent: true,
            depthWrite: false,
            toneMapped: false,
        })),
        [],
    );

    const emoMaterials = useMemo(
        () => POOL_INDICES.map(() => new THREE.ShaderMaterial({
            vertexShader: COMMON_VERT,
            fragmentShader: CAPPELLA_EMO_FRAG,
            uniforms: {
                uMap: { value: null },
                uHasMap: { value: 0 },
                uOpacity: { value: 0 },
                uFallbackColor: { value: new THREE.Color('#94a3b8') },
            },
            transparent: true,
            depthWrite: false,
            toneMapped: false,
        })),
        [],
    );

    useEffect(() => () => {
        rasterCache.disposeAll();
        streamingBuffers.forEach(b => b.texture.dispose());
        sharedPlaneGeom.dispose();
        bubbleMaterials.forEach(m => m.dispose());
        shadowMaterials.forEach(m => m.dispose());
        textMaterials.forEach(m => m.dispose());
        tsMaterials.forEach(m => m.dispose());
        avatarMaterials.forEach(m => m.dispose());
        emoMaterials.forEach(m => m.dispose());
        staticBubbleRasterCacheRef.current.forEach(r => r.texture.dispose());
        staticBubbleRasterCacheRef.current.clear();
        imageLoadCancelRef.current.forEach(cancel => cancel());
        imageLoadCancelRef.current = [];
        imageTexCacheRef.current.forEach(tex => tex?.dispose());
        imageTexCacheRef.current.clear();
    }, [
        rasterCache,
        streamingBuffers,
        sharedPlaneGeom,
        bubbleMaterials,
        shadowMaterials,
        textMaterials,
        tsMaterials,
        avatarMaterials,
        emoMaterials,
    ]);

    const getOrLoadImageTexture = (url: string | null | undefined): THREE.Texture | null => {
        const clean = url?.trim();
        if (!clean) return null;
        const map = imageTexCacheRef.current;
        if (map.has(clean)) {
            return map.get(clean) ?? null;
        }
        map.set(clean, null);
        const cancel = loadCorsSafeImage(clean, (img) => {
            if (!img) return;
            const tex = new THREE.Texture(img);
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.minFilter = THREE.LinearFilter;
            tex.magFilter = THREE.LinearFilter;
            tex.generateMipmaps = false;
            tex.needsUpdate = true;
            map.set(clean, tex);
        });
        imageLoadCancelRef.current.push(cancel);
        return null;
    };

    const getOrBuildStaticBubbleRaster = (params: {
        id: string;
        text: string;
        fontSpec: string;
        lineHeightPx: number;
        boxWidthPx: number;
        boxHeightPx: number;
        padX: number;
        padY: number;
    }): BubbleBodyRaster => {
        const key = `${params.id}|${params.fontSpec}|${params.boxWidthPx}x${params.boxHeightPx}|${params.text}`;
        const cache = staticBubbleRasterCacheRef.current;
        const hit = cache.get(key);
        if (hit) {
            cache.delete(key);
            cache.set(key, hit);
            return hit;
        }
        const created = buildStaticBubbleTextRaster({
            key,
            text: params.text,
            fontSpec: params.fontSpec,
            lineHeightPx: params.lineHeightPx,
            maxTextWidthPx: maxTextWidthPx,
            boxWidthPx: params.boxWidthPx,
            boxHeightPx: params.boxHeightPx,
            padX: params.padX,
            padY: params.padY,
        });
        cache.set(key, created);
        while (cache.size > 56) {
            const oldest = cache.keys().next().value;
            if (oldest === undefined) break;
            cache.get(oldest)?.texture.dispose();
            cache.delete(oldest);
        }
        return created;
    };

    const rowGroupRefs = useRef<Array<THREE.Group | null>>(POOL_INDICES.map(() => null));
    const avatarMeshRefs = useRef<Array<THREE.Mesh | null>>(POOL_INDICES.map(() => null));
    const bubbleMeshRefs = useRef<Array<THREE.Mesh | null>>(POOL_INDICES.map(() => null));
    const shadowMeshRefs = useRef<Array<THREE.Mesh | null>>(POOL_INDICES.map(() => null));
    const textMeshRefs = useRef<Array<THREE.Mesh | null>>(POOL_INDICES.map(() => null));
    const emoMeshRefs = useRef<Array<THREE.Mesh | null>>(POOL_INDICES.map(() => null));
    const tsMeshRefs = useRef<Array<THREE.Mesh | null>>(POOL_INDICES.map(() => null));

    const slotsRef = useRef<RowSlotState[]>(POOL_INDICES.map(() => createEmptyRowSlot()));
    const clockRef = useRef(0);
    const frameCounterRef = useRef(0);

    const workBgCol = useMemo(() => new THREE.Color(), []);
    const workBorderCol = useMemo(() => new THREE.Color(), []);
    const workTextCol = useMemo(() => new THREE.Color(), []);
    const tsColObj = useMemo(() => new THREE.Color(theme.secondaryColor || '#94a3b8'), [theme.secondaryColor]);
    const gradColA = useMemo(() => new THREE.Color(theme.primaryColor || '#38bdf8'), [theme.primaryColor]);
    const gradColB = useMemo(() => new THREE.Color(theme.accentColor || '#818cf8'), [theme.accentColor]);

    useFrame((state, rawDelta) => {
        rasterCache.pumpPrewarm(state.gl, 1.0);
        const dt = Math.min(Math.max(rawDelta, 1 / 240), 0.05);
        if (!paused) {
            clockRef.current += dt;
        }
        const clock = clockRef.current;
        const now = currentTime.get();
        const motionCfg = intensityConfig.motion;

        if (!showText) {
            for (let i = 0; i < POOL_SIZE; i += 1) {
                const grp = rowGroupRefs.current[i];
                if (grp) grp.visible = false;
            }
            return;
        }

        // 预热即将开唱行的流式气泡尺寸序列
        if (upcomingLine && shouldPreheatLine(upcomingLine, now, CAPPELLA_PREHEAT_WINDOW)) {
            const actFs = baseFontSize * motionCfg.activeFontMultiplier;
            getOrBuildStreamingBubbleMetrics(streamingMetricsCacheRef.current, {
                line: upcomingLine,
                theme,
                fontSize: actFs,
                lineHeightPx: actFs * 1.45,
                maxTextWidth: maxTextWidthPx,
                paddingX: motionCfg.activePaddingX,
                paddingY: motionCfg.activePaddingY,
            });
        }

        const visibleLineIdx = getVisibleLineIndexAtTime(lines, now);
        // 90Hz 实时从 currentTime 解析当前正唱行索引，消除 React currentLineIndex prop 跨帧滞后导致的首帧全句闪现
        let liveCurrentLineIndex = currentLineIndex;
        if (
            liveCurrentLineIndex < 0
            || liveCurrentLineIndex >= lines.length
            || now < lines[liveCurrentLineIndex]!.startTime
            || now >= getLineRenderEndTime(lines[liveCurrentLineIndex]!)
        ) {
            liveCurrentLineIndex = -1;
            for (let li = visibleLineIdx; li >= 0; li -= 1) {
                const cand = lines[li];
                if (cand && now >= cand.startTime && now < getLineRenderEndTime(cand)) {
                    liveCurrentLineIndex = li;
                    break;
                }
            }
        }

        const visibleMsgs = getVisibleMessages(
            messages,
            visibleLineIdx,
            VIRTUAL_VIEWPORT_H,
            liveCurrentLineIndex,
            now,
            motionCfg,
            theme,
            baseFontSize,
            maxTextWidthPx,
        );

        const fontStack = resolveThemeFontStack(theme);
        const fontWeight = resolveThemeFontWeight(theme, CAPPELLA_BUBBLE_FONT_WEIGHT);
        const tsFontSpec = `500 13px ${fontStack}`;

        // 1. 计算可见消息列表从上往下的精确像素布局坐标（yPx 向下递增）
        let cursorYPx = 0;
        const targetMap = new Map<string, {
            msg: CappellaMessage;
            topYPx: number;
            rowHeightPx: number;
            isActive: boolean;
            isPassed: boolean;
            targetBoxW: number;
            targetBoxH: number;
            fullBoxW: number;
            fullBoxH: number;
            fontSize: number;
            padX: number;
            padY: number;
            lineHeightPx: number;
            metrics: SpatialStreamingBubbleMetrics | null;
        }>();

        for (let idx = 0; idx < visibleMsgs.length; idx += 1) {
            const msg = visibleMsgs[idx];
            const timed = isTimedMessage(msg) ? msg : null;
            const tState = timed ? getTimedMessageState(timed, now, liveCurrentLineIndex) : null;
            const isActive = tState?.isActive ?? false;
            const isEmo = msg.kind === 'emo';

            const fs = isActive
                ? baseFontSize * motionCfg.activeFontMultiplier
                : (msg.kind === 'title' ? baseFontSize : baseFontSize * motionCfg.inactiveFontMultiplier);
            const padX = isActive ? motionCfg.activePaddingX : motionCfg.inactivePaddingX;
            const padY = isActive ? motionCfg.activePaddingY : motionCfg.inactivePaddingY;
            const lhPx = fs * 1.45;

            let metrics: SpatialStreamingBubbleMetrics | null = null;
            if (msg.kind === 'lyric' && (isActive || now < msg.line.endTime + 0.6)) {
                metrics = getOrBuildStreamingBubbleMetrics(streamingMetricsCacheRef.current, {
                    line: msg.line,
                    theme,
                    fontSize: fs,
                    lineHeightPx: lhPx,
                    maxTextWidth: maxTextWidthPx,
                    paddingX: padX,
                    paddingY: padY,
                });
            }

            // 仅当真正唱完（或非对唱重叠未完句）才转入 passed 态，保证对唱交叠句也能严格唱到哪输出到哪
            const isStillSingingOverlap = msg.kind === 'lyric'
                && metrics != null
                && now >= msg.line.startTime
                && now < metrics.streamCompleteTime;
            const isPassed = !isActive
                && !isStillSingingOverlap
                && (Boolean(tState?.isPassed) || (msg.kind === 'lyric' && now >= msg.line.endTime));

            let boxW = 120;
            let boxH = 52;
            let finalFullW = 120;
            let finalFullH = 52;

            if (isEmo) {
                const emoSz = isActive ? motionCfg.emoActiveSize : motionCfg.emoInactiveSize;
                boxW = emoSz;
                boxH = emoSz;
                finalFullW = emoSz;
                finalFullH = emoSz;
            } else if (msg.kind === 'lyric' && metrics && (isActive || isStillSingingOverlap)) {
                const minH = Math.max(
                    isActive ? motionCfg.activeMinHeight : motionCfg.inactiveMinHeight,
                    lhPx + padY * 2,
                );
                const fullSz = metrics.sizes[metrics.sizes.length - 1];
                finalFullW = Math.max(72, fullSz?.width ?? 120);
                finalFullH = Math.max(minH, fullSz?.height ?? minH);

                if (now >= metrics.streamCompleteTime) {
                    boxW = finalFullW;
                    boxH = finalFullH;
                } else {
                    const targetCount = getCharacterCountAtTime(metrics.bubbleTargetTimes, now);
                    const clamped = Math.max(0, Math.min(targetCount, metrics.sizes.length - 1));
                    const sz = metrics.sizes[clamped];
                    boxW = Math.max(72, sz.width);
                    boxH = Math.max(minH, sz.height);
                }
            } else {
                const fullText = msg.kind === 'title' ? msg.text : (msg.kind === 'lyric' ? msg.line.fullText : '');
                const measured = measureBubbleText({
                    text: fullText,
                    theme,
                    fontSize: fs,
                    lineHeightPx: lhPx,
                    maxTextWidth: maxTextWidthPx,
                    paddingX: padX,
                    paddingY: padY,
                });
                const minH = Math.max(
                    isActive ? motionCfg.activeMinHeight : motionCfg.inactiveMinHeight,
                    lhPx + padY * 2,
                );
                boxW = measured.width;
                boxH = Math.max(minH, measured.height);
                finalFullW = boxW;
                finalFullH = boxH;
            }

            const scaleOverflowPx = isActive && motionCfg.activeScale > 1
                ? Math.ceil(Math.max(finalFullH, 40) * (motionCfg.activeScale - 1))
                : 0;
            const topExtraPx = (isEmo ? EMO_TOP_PAD_PX : 0) + scaleOverflowPx;
            const topYPx = cursorYPx + topExtraPx;
            const rowHeightPx = Math.max(boxH, AVATAR_SIZE_PX);

            targetMap.set(msg.id, {
                msg,
                topYPx,
                rowHeightPx,
                isActive,
                isPassed,
                targetBoxW: boxW,
                targetBoxH: boxH,
                fullBoxW: finalFullW,
                fullBoxH: finalFullH,
                fontSize: fs,
                padX,
                padY,
                lineHeightPx: lhPx,
                metrics,
            });

            cursorYPx = topYPx + rowHeightPx + ROW_GAP_PX;
        }

        // 2. 将 targetMap 对齐到固定 POOL_SIZE 槽位（已存在的保持原槽位弹簧顺移，滑出顶部的转入 exiting 平滑淡出）
        const slots = slotsRef.current;
        const matchedIds = new Set<string>();

        for (let i = 0; i < POOL_SIZE; i += 1) {
            const slot = slots[i];
            if (!slot.messageId) continue;
            const hit = targetMap.get(slot.messageId);
            if (hit) {
                matchedIds.add(slot.messageId);
                slot.message = hit.msg;
                slot.exiting = false;
                slot.exitElapsed = 0;
                slot.targetYPx = hit.topYPx + hit.rowHeightPx;
            } else if (!slot.exiting) {
                slot.exiting = true;
                slot.exitElapsed = 0;
                slot.targetYPx = slot.yPx + motionCfg.rowExitY;
            }
        }

        targetMap.forEach((entry, id) => {
            if (matchedIds.has(id)) return;
            // 寻找空闲槽或最旧已接近退场完毕的槽位
            let freeIdx = slots.findIndex(s => !s.messageId);
            if (freeIdx < 0) {
                freeIdx = slots.findIndex(s => s.exiting);
            }
            if (freeIdx < 0) return;

            const s = slots[freeIdx];
            const bottomYPx = entry.topYPx + entry.rowHeightPx;
            s.messageId = id;
            s.message = entry.msg;
            s.exiting = false;
            s.exitElapsed = 0;
            s.targetYPx = bottomYPx;
            s.yPx = bottomYPx + motionCfg.rowEnterY;
            s.velYPx = 0;
            s.scale = entry.msg.kind === 'emo' ? motionCfg.emoEnterScale : motionCfg.rowEnterScale;
            s.velScale = 0;
            s.opacity = 0;
            s.zPopM = -0.04;
            s.bubbleW = entry.targetBoxW;
            s.bubbleH = entry.targetBoxH;
            s.fullBoxW = entry.fullBoxW;
            s.fullBoxH = entry.fullBoxH;
            s.tsOpacity = 0;
            s.tsSlidePx = 4;
            s.activeP = 0;
        });

        // 3. 逐槽位推进二阶弹簧动画与 SDF 着色器属性
        const sprStiff = motionCfg.avatarSpring.stiffness;
        const sprDamp = motionCfg.avatarSpring.damping;
        const sprMass = Math.max(0.4, motionCfg.avatarSpring.mass);
        const halfPanelM = PANEL_WIDTH_PX * 0.5 * CHAT_PX_TO_METER;
        frameCounterRef.current += 1;
        const frameNo = frameCounterRef.current;

        const acquireStreamingBuffer = (msgId: string): StreamingTextBuffer => {
            const hit = streamingBuffers.find(b => b.boundMessageId === msgId);
            if (hit) {
                hit.lastUsedFrame = frameNo;
                return hit;
            }
            let lru = streamingBuffers[0]!;
            for (let bi = 1; bi < streamingBuffers.length; bi += 1) {
                if (streamingBuffers[bi]!.lastUsedFrame < lru.lastUsedFrame) {
                    lru = streamingBuffers[bi]!;
                }
            }
            lru.boundMessageId = msgId;
            lru.lastUsedFrame = frameNo;
            return lru;
        };

        for (let i = 0; i < POOL_SIZE; i += 1) {
            const grp = rowGroupRefs.current[i];
            const avatarMesh = avatarMeshRefs.current[i];
            const bubbleMesh = bubbleMeshRefs.current[i];
            const textMesh = textMeshRefs.current[i];
            const emoMesh = emoMeshRefs.current[i];
            const tsMesh = tsMeshRefs.current[i];
            const shadowMesh = shadowMeshRefs.current[i];
            const slot = slots[i];

            if (!grp || !avatarMesh || !bubbleMesh || !textMesh || !emoMesh || !tsMesh) continue;

            if (!slot.messageId || !slot.message) {
                grp.visible = false;
                continue;
            }

            if (slot.exiting) {
                slot.exitElapsed += dt;
                const exitDur = Math.max(0.12, motionCfg.rowExitDuration);
                const p = THREE.MathUtils.clamp(slot.exitElapsed / exitDur, 0, 1);
                slot.yPx = THREE.MathUtils.damp(slot.yPx, slot.targetYPx, 12.0, dt);
                slot.scale = THREE.MathUtils.damp(slot.scale, motionCfg.rowExitScale, 12.0, dt);
                slot.opacity = Math.max(0, (1 - p * p) * slot.opacity);
                slot.zPopM = THREE.MathUtils.damp(slot.zPopM, -0.03, 10.0, dt);

                if (p >= 1 || slot.opacity <= 0.006) {
                    slot.messageId = '';
                    slot.message = null;
                    slot.exiting = false;
                    grp.visible = false;
                    continue;
                }
            }

            const entry = targetMap.get(slot.messageId);
            const msg = slot.message;
            const isRight = msg.side === 'right';
            const isEmo = msg.kind === 'emo';
            const isActive = !slot.exiting && Boolean(entry?.isActive);
            const isPassed = slot.exiting || Boolean(entry?.isPassed);

            if (!slot.exiting && entry) {
                const goalScale = isActive
                    ? motionCfg.activeScale
                    : (isPassed ? motionCfg.passedScale : 1.0);
                const goalOpacity = isPassed ? motionCfg.passedOpacity : 1.0;
                const goalZ = isActive ? ACTIVE_POP_Z_M : 0;

                const subDt = dt * 0.5;
                for (let step = 0; step < 2; step += 1) {
                    const fy = ((slot.targetYPx - slot.yPx) * sprStiff - slot.velYPx * sprDamp) / sprMass;
                    slot.velYPx += fy * subDt;
                    slot.yPx += slot.velYPx * subDt;

                    const fs = ((goalScale - slot.scale) * sprStiff - slot.velScale * sprDamp) / sprMass;
                    slot.velScale += fs * subDt;
                    slot.scale += slot.velScale * subDt;
                }

                slot.opacity = THREE.MathUtils.damp(
                    slot.opacity,
                    goalOpacity,
                    1 / Math.max(0.08, motionCfg.rowEnterDuration * 0.38),
                    dt,
                );
                slot.zPopM = THREE.MathUtils.damp(slot.zPopM, goalZ, 11.0, dt);
                slot.bubbleW = THREE.MathUtils.damp(slot.bubbleW, entry.targetBoxW, 16.5, dt);
                slot.bubbleH = THREE.MathUtils.damp(slot.bubbleH, entry.targetBoxH, 16.5, dt);
                if (entry.metrics) {
                    const curVisCount = Math.max(
                        0,
                        Math.min(
                            getCharacterCountAtTime(entry.metrics.streamRevealTimes, now),
                            entry.metrics.sizes.length - 1,
                        ),
                    );
                    const visSz = entry.metrics.sizes[curVisCount];
                    if (visSz) {
                        slot.bubbleW = Math.max(slot.bubbleW, visSz.width);
                        slot.bubbleH = Math.max(slot.bubbleH, visSz.height);
                    }
                }
                slot.fullBoxW = entry.fullBoxW;
                slot.fullBoxH = entry.fullBoxH;
            }

            if (slot.opacity <= 0.004) {
                grp.visible = false;
                continue;
            }

            grp.visible = true;
            // 以每行左下角（左声道）或右下角（右声道）为世界锚点进行整体缩放，保证头像与气泡底沿零跳动
            const anchorWorldX = isRight ? halfPanelM : -halfPanelM;
            const anchorWorldY = CHAT_TOP_WORLD_Y - slot.yPx * CHAT_PX_TO_METER;
            const anchorWorldZ = STAGE_Z + slot.zPopM;

            grp.position.set(anchorWorldX, anchorWorldY, anchorWorldZ);
            grp.rotation.set(0, isRight ? RIGHT_YAW_RAD : LEFT_YAW_RAD, 0);
            grp.scale.setScalar(Math.max(0.4, slot.scale));

            const dir = isRight ? -1 : 1;

            // A) 圆形歌手头像
            const avatarM = AVATAR_SIZE_PX * CHAT_PX_TO_METER;
            avatarMesh.position.set(dir * avatarM * 0.5, avatarM * 0.5, 0.002);
            avatarMesh.scale.set(avatarM, avatarM, 1);

            const avatarUrl = resolveCappellaAvatarUrl({
                avatarSource: resolvedTuning.avatarSource,
                coverUrl,
                avatarIndex: msg.avatarIndex,
                side: msg.side,
                seed: avatarSeed,
                avatars: builtinAvatarImages,
                customAvatarImages,
            });
            const avatarTex = getOrLoadImageTexture(avatarUrl);
            const useGridCrop = resolvedTuning.avatarSource === 'cover' && Boolean(coverUrl);
            const avU = avatarMaterials[i].uniforms;
            if (avatarTex) {
                avU.uMap.value = avatarTex;
                avU.uHasMap.value = 1;
                if (useGridCrop) {
                    const gridIdx = isRight
                        ? RIGHT_AVATAR_INDEX
                        : LEFT_AVATAR_INDICES[msg.avatarIndex % LEFT_AVATAR_INDICES.length];
                    const safeIdx = ((gridIdx % 9) + 9) % 9;
                    const col = safeIdx % AVATAR_GRID_SIZE;
                    const row = Math.floor(safeIdx / AVATAR_GRID_SIZE);
                    const cell = 1 / AVATAR_GRID_SIZE;
                    avU.uUvScale.value.set(cell, cell);
                    avU.uUvOffset.value.set(col * cell, (AVATAR_GRID_SIZE - 1 - row) * cell);
                } else {
                    avU.uUvScale.value.set(1, 1);
                    avU.uUvOffset.value.set(0, 0);
                }
            } else {
                avU.uMap.value = null;
                avU.uHasMap.value = 0;
                avU.uGradColorA.value.copy(gradColA);
                avU.uGradColorB.value.copy(gradColB);
            }
            avU.uOpacity.value = slot.opacity;

            const contentStartM = (AVATAR_SIZE_PX + AVATAR_GAP_PX) * CHAT_PX_TO_METER;
            const curW = Math.max(44, slot.bubbleW);
            const curH = Math.max(38, slot.bubbleH);
            const boxWM = curW * CHAT_PX_TO_METER;
            const boxHM = curH * CHAT_PX_TO_METER;
            const boxCenterXM = dir * (contentStartM + boxWM * 0.5);
            const boxCenterYM = boxHM * 0.5;

            if (isEmo) {
                // B1) 表情贴纸卡片 + 1.9s 周期 ±1.6° 摇摆
                bubbleMesh.visible = false;
                if (shadowMesh) shadowMesh.visible = false;
                textMesh.visible = false;
                emoMesh.visible = true;

                const wiggleRad = Math.sin((clock / 1.9) * Math.PI * 2 + i * 0.9) * THREE.MathUtils.degToRad(1.6);
                emoMesh.position.set(boxCenterXM, boxCenterYM, 0.002);
                emoMesh.rotation.set(0, 0, wiggleRad);
                emoMesh.scale.set(boxWM, boxHM, 1);

                const emoTex = getOrLoadImageTexture(msg.emoImageUrl);
                const emU = emoMaterials[i].uniforms;
                emU.uMap.value = emoTex;
                emU.uHasMap.value = emoTex ? 1 : 0;
                emU.uOpacity.value = slot.opacity;
                emU.uFallbackColor.value.copy(tsColObj);
            } else {
                // B2) 深黑高通透半透明磨砂聊天气泡 + 逐字/静态文字层
                emoMesh.visible = false;
                bubbleMesh.visible = true;
                textMesh.visible = true;

                bubbleMesh.position.set(boxCenterXM, boxCenterYM, 0);
                bubbleMesh.scale.set(boxWM, boxHM, 1);

                // 200ms 状态过渡：active ↔ passed/waiting（线性进度 + smoothstep 缓动）
                const stepP = dt / BUBBLE_STATE_TWEEN_SEC;
                slot.activeP = isActive
                    ? Math.min(1, slot.activeP + stepP)
                    : Math.max(0, slot.activeP - stepP);
                const activeT = slot.activeP * slot.activeP * (3 - 2 * slot.activeP);

                const { bgAlpha, borderAlpha } = resolveDarkTranslucentBubbleColors(
                    msg,
                    activeT,
                    theme,
                    workBgCol,
                    workBorderCol,
                    workTextCol,
                );

                const bU = bubbleMaterials[i].uniforms;
                bU.uSizePx.value.set(curW, curH);
                // (top-right, bottom-right, top-left, bottom-left)
                if (isRight) {
                    bU.uRadiiPx.value.set(24, 6, 24, 24);
                } else {
                    bU.uRadiiPx.value.set(24, 24, 24, 6);
                }
                bU.uBgColor.value.copy(workBgCol);
                bU.uBgAlpha.value = bgAlpha;
                bU.uBorderColor.value.copy(workBorderCol);
                bU.uBorderAlpha.value = borderAlpha;
                bU.uOpacity.value = slot.opacity;
                bU.uIsActive.value = activeT > 0.02 ? 1 : 0;
                bU.uGlowPhase.value = clock / Math.max(0.6, motionCfg.glowDuration);
                bU.uGlowAlpha.value = (isRight ? motionCfg.glowRightAlpha : motionCfg.glowLeftAlpha)
                    * motionCfg.glowOpacity
                    * 1.45
                    * activeT;

                // 激活气泡柔和投影（对应 2D `0 18px 48px`，alpha 取自强度配置）
                if (shadowMesh) {
                    const shAlpha = motionCfg.activeShadowAlpha * 0.6 * activeT * slot.opacity;
                    if (shAlpha > 0.004) {
                        const quadW = curW + SHADOW_QUAD_PAD_PX * 2;
                        const quadH = curH + SHADOW_QUAD_PAD_PX * 2;
                        shadowMesh.visible = true;
                        shadowMesh.position.set(
                            boxCenterXM,
                            boxCenterYM + SHADOW_OFFSET_Y_PX * CHAT_PX_TO_METER,
                            -0.002,
                        );
                        shadowMesh.scale.set(quadW * CHAT_PX_TO_METER, quadH * CHAT_PX_TO_METER, 1);
                        const sU = shadowMaterials[i].uniforms;
                        sU.uQuadPx.value.set(quadW, quadH);
                        sU.uBoxPx.value.set(curW, curH);
                        sU.uOffsetPx.value.set(0, 0);
                        if (isRight) sU.uRadiiPx.value.set(24, 6, 24, 24);
                        else sU.uRadiiPx.value.set(24, 24, 24, 6);
                        sU.uColor.value.copy(workBgCol).lerp(SCRATCH_ACC, 0.12).multiplyScalar(0.6);
                        sU.uAlpha.value = shAlpha;
                    } else {
                        shadowMesh.visible = false;
                    }
                }

                // 文字贴图：正唱且尚在流式揭示期内使用恒定尺寸流式缓冲（1:1 逻辑像素锁定，彻底杜绝文字拉伸），
                // 流式输出完成后（含超长持续句的后半段）立即无缝切换至完整全文静态高清缓存贴图
                const fs = entry?.fontSize ?? (baseFontSize * motionCfg.inactiveFontMultiplier);
                const padX = entry?.padX ?? motionCfg.inactivePaddingX;
                const padY = entry?.padY ?? motionCfg.inactivePaddingY;
                const lhPx = entry?.lineHeightPx ?? (fs * 1.45);
                // 与 measureBubbleText 的字号字符串严格一致，确保折行宽度 100% 吻合
                const fontSpec = `${fontWeight} ${fs}px ${fontStack}`;

                let texToUse: THREE.Texture;
                let texW: number;
                let texH: number;

                const isStillStreaming = msg.kind === 'lyric'
                    && entry?.metrics != null
                    && now < entry.metrics.streamCompleteTime
                    && (isActive || now >= msg.line.startTime);

                if (isStillStreaming && msg.kind === 'lyric' && entry?.metrics) {
                    const visCount = getCharacterCountAtTime(entry.metrics.streamRevealTimes, now);
                    const streamBuf = acquireStreamingBuffer(msg.id);

                    updateStreamingTextBuffer(streamBuf, {
                        messageId: msg.id,
                        metrics: entry.metrics,
                        visibleCharCount: visCount,
                        nowSec: now,
                        fontSpec,
                        lineHeightPx: lhPx,
                        maxTextWidthPx,
                        fullBoxW: entry.fullBoxW,
                        fullBoxH: entry.fullBoxH,
                        padX,
                        padY,
                    });
                    texToUse = streamBuf.texture;
                    texW = streamBuf.logicalW;
                    texH = streamBuf.logicalH;
                } else {
                    const staticBoxW = Math.max(56, Math.ceil(entry?.fullBoxW ?? slot.fullBoxW));
                    const staticBoxH = Math.max(40, Math.ceil(entry?.fullBoxH ?? slot.fullBoxH));
                    const fullStr = msg.kind === 'title' ? msg.text : msg.line.fullText;
                    const staticRaster = getOrBuildStaticBubbleRaster({
                        id: msg.id,
                        text: fullStr,
                        fontSpec,
                        lineHeightPx: lhPx,
                        boxWidthPx: staticBoxW,
                        boxHeightPx: staticBoxH,
                        padX,
                        padY,
                    });
                    texToUse = staticRaster.texture;
                    texW = staticRaster.widthPx;
                    texH = staticRaster.heightPx;
                }

                // 文字面板贴合当前气泡左上锚点，并以贴图自身的精确逻辑像素宽高 1:1 映射世界尺寸，永不随气泡扩宽拉伸变形
                const textWM = texW * CHAT_PX_TO_METER;
                const textHM = texH * CHAT_PX_TO_METER;
                const bubbleLeftXM = boxCenterXM - boxWM * 0.5;
                const bubbleTopYM = boxHM;
                textMesh.position.set(
                    bubbleLeftXM + textWM * 0.5,
                    bubbleTopYM - textHM * 0.5,
                    0.003,
                );
                textMesh.scale.set(textWM, textHM, 1);

                const tU = textMaterials[i].uniforms as SpatialTextMaterialUniforms;
                tU.uMap.value = texToUse;
                tU.uTexSize.value.set(texW, texH);
                tU.uBodyColor.value.copy(workTextCol);
                tU.uLitProgress.value = -1;
                tU.uOpacity.value = slot.opacity;
                tU.uBlurPx.value = 0;
                tU.uGlowStrength.value = 0;
            }

            // C) 唱毕时间戳 (m:ss)：严格对齐全句最后一字真实唱完并完成淡入时刻（timestampReadyTime）
            const timed = isTimedMessage(msg) ? msg : null;
            if (timed) {
                const tsReady = timed.kind === 'emo'
                    ? now >= timed.activationEndTime
                    : (isPassed || (entry?.metrics ? now >= entry.metrics.timestampReadyTime : now >= timed.line.endTime));
                if (tsReady) {
                    slot.tsOpacity = THREE.MathUtils.damp(slot.tsOpacity, 0.62, 14.0, dt);
                    slot.tsSlidePx = THREE.MathUtils.damp(slot.tsSlidePx, 0, 14.0, dt);
                } else {
                    slot.tsOpacity = 0;
                    slot.tsSlidePx = 4;
                }

                if (slot.tsOpacity > 0.01) {
                    const tsStr = formatTimestamp(timed.line.endTime);
                    const tsRaster: SpatialSingleLineRaster = rasterCache.getSingleLine({
                        text: tsStr,
                        fontSpec: tsFontSpec,
                        fontPx: 13,
                        padPx: 10,
                    });
                    const tsWM = tsRaster.paddedWidthPx * CHAT_PX_TO_METER;
                    const tsHM = tsRaster.paddedHeightPx * CHAT_PX_TO_METER;
                    const tsTextHalfM = tsRaster.textWidthPx * 0.5 * CHAT_PX_TO_METER;
                    const outerEdgeXM = dir * (contentStartM + boxWM + 8 * CHAT_PX_TO_METER + tsTextHalfM);
                    const tsYM = (10 - slot.tsSlidePx) * CHAT_PX_TO_METER;

                    tsMesh.visible = true;
                    tsMesh.position.set(outerEdgeXM, tsYM, 0.002);
                    tsMesh.scale.set(tsWM, tsHM, 1);

                    const tsU = tsMaterials[i].uniforms as SpatialTextMaterialUniforms;
                    tsU.uMap.value = tsRaster.texture;
                    tsU.uTexSize.value.set(tsRaster.paddedWidthPx, tsRaster.paddedHeightPx);
                    tsU.uBodyColor.value.copy(tsColObj);
                    tsU.uLitProgress.value = -1;
                    tsU.uOpacity.value = slot.tsOpacity * slot.opacity;
                    tsU.uBlurPx.value = 0;
                    tsU.uGlowStrength.value = 0;
                } else {
                    tsMesh.visible = false;
                }
            } else {
                tsMesh.visible = false;
            }
        }
    });

    return (
        <group name="spatial-cappella-stage">
            {POOL_INDICES.map(slotIdx => (
                <group
                    key={`cappella-row-${slotIdx}`}
                    ref={el => { rowGroupRefs.current[slotIdx] = el; }}
                    visible={false}
                >
                    <mesh
                        ref={el => { avatarMeshRefs.current[slotIdx] = el; }}
                        geometry={sharedPlaneGeom}
                        material={avatarMaterials[slotIdx]}
                        renderOrder={24}
                        raycast={() => null}
                    />
                    <mesh
                        ref={el => { shadowMeshRefs.current[slotIdx] = el; }}
                        geometry={sharedPlaneGeom}
                        material={shadowMaterials[slotIdx]}
                        visible={false}
                        renderOrder={22}
                        raycast={() => null}
                    />
                    <mesh
                        ref={el => { bubbleMeshRefs.current[slotIdx] = el; }}
                        geometry={sharedPlaneGeom}
                        material={bubbleMaterials[slotIdx]}
                        renderOrder={23}
                        raycast={() => null}
                    />
                    <mesh
                        ref={el => { textMeshRefs.current[slotIdx] = el; }}
                        geometry={sharedPlaneGeom}
                        material={textMaterials[slotIdx]}
                        renderOrder={25}
                        raycast={() => null}
                    />
                    <mesh
                        ref={el => { emoMeshRefs.current[slotIdx] = el; }}
                        geometry={sharedPlaneGeom}
                        material={emoMaterials[slotIdx]}
                        visible={false}
                        renderOrder={25}
                        raycast={() => null}
                    />
                    <mesh
                        ref={el => { tsMeshRefs.current[slotIdx] = el; }}
                        geometry={sharedPlaneGeom}
                        material={tsMaterials[slotIdx]}
                        visible={false}
                        renderOrder={24}
                        raycast={() => null}
                    />
                </group>
            ))}

            <SpatialSubtitleOverlay3D
                showText={showText}
                activeLine={activeLine}
                recentCompletedLine={recentCompletedLine}
                nextLines={nextLines}
                theme={theme}
                subtitleTheme={subtitleTheme}
                lyricsFontScale={lyricsFontScale}
                subtitleFontScale={subtitleFontScale}
                subtitleOverlayOpacity={subtitleOverlayOpacity}
                subtitleOverlayBackground={subtitleOverlayBackground}
                subtitleUpcomingLyricsBlur={subtitleUpcomingLyricsBlur}
                hideTranslationSubtitle={hideTranslationSubtitle}
                subtitleOverlayLayout={subtitleOverlayLayout}
                rasterCache={rasterCache}
                position={[0, -0.31, -2.18]}
                currentTime={currentTime}
            />
        </group>
    );
};
