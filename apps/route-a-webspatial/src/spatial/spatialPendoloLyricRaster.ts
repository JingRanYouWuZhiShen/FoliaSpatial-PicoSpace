import * as THREE from 'three';
import type { Line, SubtitleContentMode, Theme } from '../types';
import { mixColors } from '../utils/colorMix';
import {
    resolveThemeFontStack,
    resolveThemeFontWeight,
    resolveThemeTranslationFontStack,
} from '../utils/fontStacks';
import {
    buildLineGraphemeTimeline,
    splitLyricGraphemes,
    type GraphemeTiming,
} from '../utils/lyrics/graphemeTiming';
import { measureMonetGraphemeOffsets } from '../components/visualizer/monet/monetLyricsModel';
import {
    buildWordColorRangesFromMatchers,
    prepareWordColorMatchers,
    resolveTokenColorMap,
    type WordColorToken,
} from '../components/visualizer/wordColoring';
import { buildPendoloColorRuns } from '../components/visualizer/pendolo/pendoloColorRuns';
import { buildPendoloTextLayout } from '../components/visualizer/pendolo/pendoloTextLayout';
import {
    buildPendoloSubtitleFontSpec,
    resolvePendoloSubtitleTracks,
} from '../components/visualizer/pendolo/pendoloSubtitleTracks';

// src/spatial/spatialPendoloLyricRaster.ts
// VR 空间 3D 时计歌词字牌光栅缓存与 90Hz GPU 逐字扫光着色器：
// - 每句歌词仅光栅化 1 次（含 pretext 自动断行、关键词染色 wordColors、双语翻译/罗马音副轨），LRU 缓存纹理；
// - 无论处于等待/已唱邻句态还是焦点正唱态，均复用同一张高清纹理，切句瞬间零 Canvas2D 重绘与零 texImage2D 卡顿；
// - 焦点句的逐字时间轴卡拉 OK 扫光由轻量级 Fragment Shader 通过 4 行 UV 进度 uniform 实时驱动。

const RASTER_SCALE = 2.4;
const BASE_MAIN_FONT_PX = 30;
const PAD_X_PX = 18;
const PAD_Y_PX = 14;
const MAX_TRACKED_ROWS = 4;
const MAX_CACHE_ENTRIES = 44;

export type SpatialLyricAlign = 'left' | 'right' | 'center';

export interface SpatialPendoloRowTimingMeta {
    /** 该折行在逻辑画布宽度 (0..logicalW) 中的文字起始 X */
    drawStartX: number;
    /** 该折行文字逻辑总宽 */
    rowWidth: number;
    /** 该折行在画布顶部向下归一化坐标 (0..1) 的上边界与下边界 */
    yTopNorm: number;
    yBotNorm: number;
    /** 逐字累计像素偏移 [0, w1, w1+w2, ...] */
    graphemeOffsets: number[];
    /** 对应的逐字时间轴 */
    timings: GraphemeTiming[];
}

export interface SpatialPendoloCardRaster {
    key: string;
    texture: THREE.CanvasTexture;
    /** 逻辑像素宽高（用于换算三维空间字牌米制尺寸） */
    logicalWidthPx: number;
    logicalHeightPx: number;
    /** 主歌词区域与副字幕区域的分界归一化 Y（从画布顶部起 0..1） */
    mainBottomNorm: number;
    /** 主歌词各折行的逐字扫光元数据（最多前 4 行） */
    rows: SpatialPendoloRowTimingMeta[];
    lineEndTime: number;
}

export interface SpatialPendoloRasterOptions {
    line: Line;
    lineIndex: number;
    theme: Theme;
    subtitleTheme?: Theme;
    lyricsFontScale: number;
    subtitleFontScale: number;
    subtitleMode: SubtitleContentMode;
    hideSubtitle: boolean;
    maxLogicalWidthPx: number;
    align: SpatialLyricAlign;
    isChorus: boolean;
}

const buildRasterKey = (opts: SpatialPendoloRasterOptions): string => {
    const {
        line,
        lineIndex,
        theme,
        subtitleTheme,
        lyricsFontScale,
        subtitleFontScale,
        subtitleMode,
        hideSubtitle,
        maxLogicalWidthPx,
        align,
        isChorus,
    } = opts;
    const wordColorSig = theme.wordColors?.length
        ? theme.wordColors.map(w => `${w.word}:${w.color}`).join(',')
        : '';
    return [
        line.id ?? lineIndex,
        line.fullText,
        line.translation ?? '',
        line.romanization ?? '',
        theme.fontFamily ?? '',
        theme.fontWeight ?? '',
        theme.primaryColor ?? '',
        theme.accentColor ?? '',
        theme.secondaryColor ?? '',
        subtitleTheme?.fontFamily ?? '',
        lyricsFontScale.toFixed(2),
        subtitleFontScale.toFixed(2),
        subtitleMode,
        hideSubtitle ? '1' : '0',
        Math.round(maxLogicalWidthPx),
        align,
        isChorus ? 'C' : 'V',
        wordColorSig,
    ].join('|');
};

export const rasterSpatialPendoloCard = (opts: SpatialPendoloRasterOptions): SpatialPendoloCardRaster => {
    const {
        line,
        theme,
        subtitleTheme,
        lyricsFontScale,
        subtitleFontScale,
        subtitleMode,
        hideSubtitle,
        maxLogicalWidthPx,
        align,
        isChorus,
    } = opts;

    const key = buildRasterKey(opts);
    const primaryColor = theme.primaryColor || '#f8fafc';
    const accentColor = theme.accentColor || '#7dd3fc';
    const secondaryColor = theme.secondaryColor || '#94a3b8';

    const fontFamily = resolveThemeFontStack(theme);
    const fontWeight = resolveThemeFontWeight(theme, 600);
    const fontPx = Math.max(18, Math.round(BASE_MAIN_FONT_PX * lyricsFontScale));
    const fontSpec = `${fontWeight} ${fontPx}px ${fontFamily}`;
    const lineHeight = Math.round(fontPx * 1.24);

    const text = line.fullText || ' ';
    const mainLayout = buildPendoloTextLayout(text, fontSpec, maxLogicalWidthPx, lineHeight);
    const graphemeTimings = buildLineGraphemeTimeline(line);

    // 关键词染色与副歌混色
    const accentMix = isChorus ? 0.58 : 0.32;
    const defaultSungFill = mixColors(primaryColor, accentColor, accentMix);
    const matchers = prepareWordColorMatchers(theme.wordColors ?? [], true);
    const wordRanges = buildWordColorRangesFromMatchers(text, matchers);
    let charCursor = 0;
    const charTokens: WordColorToken[] = splitLyricGraphemes(text).map((ch, idx) => {
        const startOffset = charCursor;
        charCursor += ch.length;
        return {
            key: String(idx),
            timed: true,
            startOffset,
            endOffset: charCursor,
        };
    });
    const tokenColors = resolveTokenColorMap(charTokens, wordRanges);

    // 副字幕（罗马音 / 翻译）排版测量
    const subFontFamily = resolveThemeTranslationFontStack(subtitleTheme ?? theme);
    const subTracks = resolvePendoloSubtitleTracks(line, {
        mode: subtitleMode,
        hidden: hideSubtitle,
        focal: true,
        subtitleFontScale: Math.max(0.75, subtitleFontScale),
    });

    const measuredSubs = subTracks.map(track => {
        const subWeight = resolveThemeFontWeight(subtitleTheme ?? theme, track.fontWeightFallback);
        const subSpec = buildPendoloSubtitleFontSpec(track, subWeight, subFontFamily);
        const subLineH = Math.round(track.lineHeightPx);
        const layout = buildPendoloTextLayout(track.text, subSpec, maxLogicalWidthPx, subLineH);
        const gapPx = Math.round(track.gapEm * track.fontPx);
        return {
            track,
            subSpec,
            subLineH,
            layout,
            gapPx,
        };
    });

    // 计算紧凑逻辑画布宽高（避免浪费透明纹素）
    let maxRowWidth = 24;
    for (const row of mainLayout.lines) {
        if (row.width > maxRowWidth) maxRowWidth = row.width;
    }
    for (const sub of measuredSubs) {
        for (const sRow of sub.layout.lines) {
            if (sRow.width > maxRowWidth) maxRowWidth = sRow.width;
        }
    }

    const contentWidthPx = Math.min(maxLogicalWidthPx, Math.ceil(maxRowWidth) + 4);
    const mainHeightPx = Math.max(1, mainLayout.lines.length) * lineHeight;
    let subTotalHeightPx = 0;
    for (const sub of measuredSubs) {
        subTotalHeightPx += sub.gapPx + sub.layout.height;
    }

    const logicalWidthPx = Math.max(64, contentWidthPx + PAD_X_PX * 2);
    const logicalHeightPx = Math.max(36, mainHeightPx + subTotalHeightPx + PAD_Y_PX * 2);

    const canvasW = Math.min(4096, Math.max(64, Math.ceil(logicalWidthPx * RASTER_SCALE)));
    const canvasH = Math.min(2048, Math.max(36, Math.ceil(logicalHeightPx * RASTER_SCALE)));
    const scaleX = canvasW / logicalWidthPx;
    const scaleY = canvasH / logicalHeightPx;

    const canvas = document.createElement('canvas');
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext('2d')!;
    ctx.save();
    ctx.scale(scaleX, scaleY);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    const resolveStartX = (rowW: number): number => {
        if (align === 'right') return logicalWidthPx - PAD_X_PX - rowW;
        if (align === 'center') return (logicalWidthPx - rowW) * 0.5;
        return PAD_X_PX;
    };

    const rowsMeta: SpatialPendoloRowTimingMeta[] = [];

    // 1. 绘制主歌词折行（使用激活态颜色，非焦点态或未唱段由 Shader 动态压成柔和主色）
    ctx.font = fontSpec;
    mainLayout.lines.forEach((layoutLine, rowIdx) => {
        const rowTop = PAD_Y_PX + rowIdx * lineHeight;
        const rowMidY = rowTop + lineHeight * 0.52;
        const startX = resolveStartX(layoutLine.width);

        const runs = buildPendoloColorRuns(
            layoutLine.text,
            layoutLine.graphemeStart,
            tokenColors,
            defaultSungFill,
        );
        let penX = startX;
        for (const run of runs) {
            ctx.fillStyle = run.color;
            ctx.fillText(run.text, penX, rowMidY);
            penX += ctx.measureText(run.text).width;
        }

        if (rowIdx < MAX_TRACKED_ROWS) {
            const offsets = measureMonetGraphemeOffsets(layoutLine.text, fontPx, fontSpec);
            const sliceTimings = graphemeTimings.slice(layoutLine.graphemeStart, layoutLine.graphemeEnd);
            rowsMeta.push({
                drawStartX: startX,
                rowWidth: offsets[offsets.length - 1] ?? layoutLine.width,
                yTopNorm: rowIdx === 0 ? 0 : rowTop / logicalHeightPx,
                yBotNorm: (rowTop + lineHeight) / logicalHeightPx,
                graphemeOffsets: offsets,
                timings: sliceTimings,
            });
        }
    });

    const mainBottomPx = PAD_Y_PX + mainHeightPx + 2;
    const mainBottomNorm = measuredSubs.length > 0
        ? Math.min(1, mainBottomPx / logicalHeightPx)
        : 1.0;

    // 2. 绘制副字幕（罗马音 / 翻译）
    let cursorY = PAD_Y_PX + mainHeightPx;
    for (const sub of measuredSubs) {
        cursorY += sub.gapPx;
        ctx.font = sub.subSpec;
        ctx.fillStyle = secondaryColor;
        ctx.globalAlpha = Math.max(0.25, Math.min(1, sub.track.opacityFactor * 0.92));
        for (let r = 0; r < sub.layout.lines.length; r += 1) {
            const sRow = sub.layout.lines[r];
            const sStartX = resolveStartX(sRow.width);
            const sMidY = cursorY + r * sub.subLineH + sub.subLineH * 0.52;
            ctx.fillText(sRow.text, sStartX, sMidY);
        }
        cursorY += sub.layout.height;
    }
    ctx.globalAlpha = 1;
    ctx.restore();

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 2;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;

    return {
        key,
        texture,
        logicalWidthPx,
        logicalHeightPx,
        mainBottomNorm,
        rows: rowsMeta,
        lineEndTime: line.endTime,
    };
};

/** 计算单折行在给定播放时刻的归一化扫光横坐标 U (0..1) */
export const computeRowSweepNormU = (
    row: SpatialPendoloRowTimingMeta,
    logicalWidthPx: number,
    nowSec: number,
    lineEndTime: number,
): number => {
    const featherPad = 14;
    const { timings, graphemeOffsets, drawStartX, rowWidth } = row;
    if (logicalWidthPx <= 0) return 1;

    if (timings.length === 0) {
        return nowSec >= lineEndTime
            ? (drawStartX + rowWidth + featherPad) / logicalWidthPx
            : (drawStartX - featherPad) / logicalWidthPx;
    }

    if (nowSec <= timings[0].startTime) {
        return (drawStartX - featherPad) / logicalWidthPx;
    }

    for (let i = 0; i < timings.length; i += 1) {
        const tm = timings[i];
        const w0 = graphemeOffsets[i] ?? 0;
        const w1 = graphemeOffsets[i + 1] ?? w0;
        if (nowSec < tm.startTime) {
            return (drawStartX + w0) / logicalWidthPx;
        }
        if (nowSec <= tm.endTime) {
            const ratio = (nowSec - tm.startTime) / Math.max(0.001, tm.endTime - tm.startTime);
            return (drawStartX + w0 + (w1 - w0) * ratio) / logicalWidthPx;
        }
    }

    return (drawStartX + rowWidth + featherPad) / logicalWidthPx;
};

/** LRU 字牌纹理缓存：保证整场 VR 会话显存恒定且卸载时 100% 释放 */
export class SpatialPendoloCardCache {
    private readonly map = new Map<string, SpatialPendoloCardRaster>();

    getOrCreate(opts: SpatialPendoloRasterOptions): SpatialPendoloCardRaster {
        const key = buildRasterKey(opts);
        const hit = this.map.get(key);
        if (hit) {
            this.map.delete(key);
            this.map.set(key, hit);
            return hit;
        }
        const created = rasterSpatialPendoloCard(opts);
        this.map.set(key, created);
        while (this.map.size > MAX_CACHE_ENTRIES) {
            const oldestKey = this.map.keys().next().value;
            if (oldestKey === undefined) break;
            const evicted = this.map.get(oldestKey);
            evicted?.texture.dispose();
            this.map.delete(oldestKey);
        }
        return created;
    }

    disposeAll(): void {
        this.map.forEach(entry => entry.texture.dispose());
        this.map.clear();
    }
}

// ============================================================================
// 90Hz GPU 逐字扫光与邻句态复用 ShaderMaterial
// ============================================================================

const LYRIC_CARD_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;

void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const LYRIC_CARD_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

varying vec2 vUv;

uniform sampler2D uMap;
uniform vec3 uUnsungColor;
uniform vec3 uAccentColor;
uniform float uCardOpacity;
uniform float uIsFocal;
uniform float uMainBottomNorm;
uniform float uFeatherU;
uniform float uChorusGlow;
uniform vec2 uGlowTexel;
uniform vec4 uRowSweepU;
uniform vec4 uRowBotNorm;

void main() {
    vec4 texel = texture2D(uMap, vUv);
    // 副歌柔光：焦点句字形周围 8 点环采样的低成本模糊辉光（VR 下刻意克制）
    if (uChorusGlow > 0.001 && uIsFocal > 0.5 && 1.0 - vUv.y <= uMainBottomNorm) {
        float g = 0.0;
        for (int i = 0; i < 8; i++) {
            float a = float(i) * 0.7853982;
            vec2 d = vec2(cos(a), sin(a));
            g += texture2D(uMap, vUv + d * uGlowTexel).a + texture2D(uMap, vUv + d * uGlowTexel * 2.2).a;
        }
        g = clamp(g * 0.0625, 0.0, 1.0) * clamp(uChorusGlow, 0.0, 1.5) * 0.22;
        if (texel.a < 0.004) {
            if (g < 0.004) discard;
            gl_FragColor = vec4(uAccentColor, g * uCardOpacity);
            #include <colorspace_fragment>
            return;
        }
    }
    if (texel.a < 0.004) discard;

    float yFromTop = 1.0 - vUv.y;

    // 副字幕区域（罗马音 / 翻译）：不参与逐字卡拉 OK 扫光，保持稳定可读
    if (yFromTop > uMainBottomNorm) {
        float subAlpha = texel.a * uCardOpacity * mix(0.68, 0.94, uIsFocal);
        gl_FragColor = vec4(texel.rgb, subAlpha);
        #include <colorspace_fragment>
        return;
    }

    // 非焦点等待/已唱邻句态：直接映射为柔和主色，零重绘复用同张纹理
    if (uIsFocal < 0.5) {
        gl_FragColor = vec4(uUnsungColor, texel.a * 0.78 * uCardOpacity);
        #include <colorspace_fragment>
        return;
    }

    // 焦点正唱句：定位当前像素所属折行 (0..3) 的扫光前沿 U
    float sweepU = uRowSweepU.w;
    if (yFromTop <= uRowBotNorm.x) {
        sweepU = uRowSweepU.x;
    } else if (yFromTop <= uRowBotNorm.y) {
        sweepU = uRowSweepU.y;
    } else if (yFromTop <= uRowBotNorm.z) {
        sweepU = uRowSweepU.z;
    }

    float sungMask = 1.0 - smoothstep(sweepU - uFeatherU, sweepU + uFeatherU, vUv.x);
    // 扫光交界前沿微晶高光（星盘指针刻写感）
    float edgeSpark = exp(-abs(vUv.x - sweepU) / max(0.004, uFeatherU * 1.35)) * step(0.02, sweepU) * step(sweepU, 0.99);

    vec3 sungRgb = texel.rgb + uAccentColor * (edgeSpark * 0.30 + uChorusGlow * 0.14);
    vec3 finalRgb = mix(uUnsungColor, sungRgb, sungMask);
    float finalAlpha = texel.a * mix(0.46, 1.0, sungMask) * uCardOpacity;

    gl_FragColor = vec4(finalRgb, finalAlpha);
    #include <colorspace_fragment>
}
`;

export interface SpatialPendoloCardMaterialUniforms {
    [uniform: string]: THREE.IUniform<unknown>;
    uMap: THREE.IUniform<THREE.Texture | null>;
    uUnsungColor: THREE.IUniform<THREE.Color>;
    uAccentColor: THREE.IUniform<THREE.Color>;
    uCardOpacity: THREE.IUniform<number>;
    uIsFocal: THREE.IUniform<number>;
    uMainBottomNorm: THREE.IUniform<number>;
    uFeatherU: THREE.IUniform<number>;
    uChorusGlow: THREE.IUniform<number>;
    uGlowTexel: THREE.IUniform<THREE.Vector2>;
    uRowSweepU: THREE.IUniform<THREE.Vector4>;
    uRowBotNorm: THREE.IUniform<THREE.Vector4>;
}

export const createSpatialPendoloCardMaterial = (): THREE.ShaderMaterial => {
    const uniforms: SpatialPendoloCardMaterialUniforms = {
        uMap: { value: null },
        uUnsungColor: { value: new THREE.Color('#f8fafc') },
        uAccentColor: { value: new THREE.Color('#7dd3fc') },
        uCardOpacity: { value: 1 },
        uIsFocal: { value: 0 },
        uMainBottomNorm: { value: 1 },
        uFeatherU: { value: 0.022 },
        uChorusGlow: { value: 0 },
        uGlowTexel: { value: new THREE.Vector2(0.004, 0.01) },
        uRowSweepU: { value: new THREE.Vector4(0, 0, 0, 0) },
        uRowBotNorm: { value: new THREE.Vector4(1, 1, 1, 1) },
    };

    return new THREE.ShaderMaterial({
        vertexShader: LYRIC_CARD_VERTEX_SHADER,
        fragmentShader: LYRIC_CARD_FRAGMENT_SHADER,
        uniforms,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.DoubleSide,
        toneMapped: false,
    });
};
