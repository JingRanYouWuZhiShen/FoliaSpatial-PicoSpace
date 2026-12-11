import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { Line, SubtitleOverlayLayout, Theme } from '../types';
import { resolveThemeFontWeight, resolveThemeTranslationFontStack } from '../utils/fontStacks';
import { colorWithAlpha } from '../utils/colorMix';
import {
    SECONDARY_TRACK_FONT_WEIGHT_FALLBACK,
    SECONDARY_TRACK_OPACITY,
    SECONDARY_TRACK_SIZE_FACTOR,
} from '../utils/lyrics/subtitleTrackStyle';
import {
    resolveVisualizerSubtitleOverlayContent,
    type SubtitleOverlayRow,
} from '../components/visualizer/VisualizerSubtitleOverlay';
import { usePicoSpatialStore } from './usePicoSpatialStore';
import {
    STAGE_PX_TO_METER,
    type RasterMultilineOptions,
    type SpatialMultilineRaster,
    type SpatialMultilineRowSpec,
    type SpatialTextRasterCache,
} from './spatialLyricRaster';

// src/spatial/SpatialSubtitleOverlay3D.tsx
// VR 3D 底部副字幕层：调用 2D 原版 resolveVisualizerSubtitleOverlayContent()，
// 支持通过右侧设置面板「下一句提示」开关独立屏蔽所有下一句歌词预告（保留真实双语翻译/罗马音），并空闲帧预热下一句副字幕贴图。

export interface SpatialSubtitleOverlay3DProps {
    showText: boolean;
    activeLine: Line | null;
    recentCompletedLine: Line | null;
    nextLines: Line[];
    theme: Theme;
    subtitleTheme?: Theme;
    lyricsFontScale?: number;
    subtitleFontScale?: number;
    subtitleOverlayOpacity?: number;
    subtitleOverlayBackground?: boolean;
    subtitleUpcomingLyricsBlur?: boolean;
    hideTranslationSubtitle?: boolean;
    subtitleOverlayLayout?: SubtitleOverlayLayout;
    rasterCache: SpatialTextRasterCache;
    position?: [number, number, number];
}

const buildSubtitleRasterOptions = (params: {
    rows: SubtitleOverlayRow[];
    upcomingLines: Line[];
    resolvedTheme: Theme;
    theme: Theme;
    lyricsFontScale: number;
    subtitleFontScale: number;
    subtitleOverlayBackground: boolean;
    subtitleUpcomingLyricsBlur: boolean;
}): RasterMultilineOptions | null => {
    const {
        rows,
        upcomingLines,
        resolvedTheme,
        theme,
        lyricsFontScale,
        subtitleFontScale,
        subtitleOverlayBackground,
        subtitleUpcomingLyricsBlur,
    } = params;

    if (rows.length === 0 && upcomingLines.length === 0) return null;

    const fontStack = resolveThemeTranslationFontStack(resolvedTheme);
    const primaryWeight = resolveThemeFontWeight(resolvedTheme, 400);
    const secondaryWeight = resolveThemeFontWeight(resolvedTheme, SECONDARY_TRACK_FONT_WEIGHT_FALLBACK);
    const color = resolvedTheme.secondaryColor || theme.secondaryColor || '#cbd5e1';

    const baseTransPx = Math.max(15, Math.round(23 * lyricsFontScale * subtitleFontScale));
    const baseUpcomingPx = Math.max(13, Math.round(19 * lyricsFontScale * subtitleFontScale));
    const romanPx = Math.max(13, Math.round(baseTransPx * SECONDARY_TRACK_SIZE_FACTOR));

    const specs: SpatialMultilineRowSpec[] = [];

    if (rows.length > 0) {
        rows.forEach((row, idx) => {
            if (row.source === 'next') {
                specs.push({
                    text: row.text,
                    fontSpec: `${primaryWeight} ${baseUpcomingPx}px ${fontStack}`,
                    fontPx: baseUpcomingPx,
                    lineHeightPx: Math.round(baseUpcomingPx * 1.38),
                    color,
                    opacity: 0.72,
                    blurPx: subtitleUpcomingLyricsBlur ? 1.1 : 0,
                    gapTopPx: idx === 0 ? 0 : 8,
                });
            } else if (row.source === 'romanization') {
                specs.push({
                    text: row.text,
                    fontSpec: `${secondaryWeight} ${romanPx}px ${fontStack}`,
                    fontPx: romanPx,
                    lineHeightPx: Math.round(romanPx * 1.42),
                    color,
                    opacity: SECONDARY_TRACK_OPACITY,
                    gapTopPx: idx === 0 ? 0 : 6,
                });
            } else {
                specs.push({
                    text: row.text,
                    fontSpec: `${primaryWeight} ${baseTransPx}px ${fontStack}`,
                    fontPx: baseTransPx,
                    lineHeightPx: Math.round(baseTransPx * 1.42),
                    color,
                    opacity: 1,
                    gapTopPx: idx === 0 ? 0 : 6,
                });
            }
        });
    } else {
        upcomingLines.slice(0, 2).forEach((nextLine, idx) => {
            specs.push({
                text: nextLine.fullText,
                fontSpec: `${primaryWeight} ${baseUpcomingPx}px ${fontStack}`,
                fontPx: baseUpcomingPx,
                lineHeightPx: Math.round(baseUpcomingPx * 1.38),
                color,
                opacity: idx === 0 ? 0.85 : 0.45,
                blurPx: subtitleUpcomingLyricsBlur ? 1.1 : 0,
                gapTopPx: idx === 0 ? 0 : 6,
            });
        });
    }

    if (specs.length === 0) return null;

    const bgColor = theme.backgroundColor || '#09090b';
    const backdrop = subtitleOverlayBackground
        ? {
            center: colorWithAlpha(bgColor, 0.86),
            mid: colorWithAlpha(bgColor, 0.58),
        }
        : null;

    const key = [
        'SUB3D',
        fontStack,
        color,
        bgColor,
        subtitleOverlayBackground ? '1' : '0',
        subtitleUpcomingLyricsBlur ? '1' : '0',
        baseTransPx,
        baseUpcomingPx,
        specs.map(s => `${s.fontPx}:${s.opacity.toFixed(2)}:${s.text}`).join('||'),
    ].join('|');

    return {
        key,
        rows: specs,
        maxWidthPx: 860,
        padX: 34,
        padY: 18,
        backdropColorRgba: backdrop,
    };
};

export const SpatialSubtitleOverlay3D: React.FC<SpatialSubtitleOverlay3DProps> = ({
    showText,
    activeLine,
    recentCompletedLine,
    nextLines,
    theme,
    subtitleTheme,
    lyricsFontScale = 1,
    subtitleFontScale = 1,
    subtitleOverlayOpacity,
    subtitleOverlayBackground = true,
    subtitleUpcomingLyricsBlur = true,
    hideTranslationSubtitle = false,
    subtitleOverlayLayout,
    rasterCache,
    position = [0, -0.23, -2.18],
}) => {
    const showNextLineHint = usePicoSpatialStore(s => s.showNextLineHint);
    const resolvedTheme = subtitleTheme ?? theme;
    const resolvedOpacity = subtitleOverlayOpacity ?? 0.6;

    const { shouldRenderOverlay, rows, upcomingLines } = useMemo(() => {
        const raw = resolveVisualizerSubtitleOverlayContent({
            showText,
            activeLine,
            recentCompletedLine,
            nextLines,
            hideTranslationSubtitle,
            subtitleOverlayLayout,
        });
        if (showNextLineHint) return raw;
        return {
            shouldRenderOverlay: raw.shouldRenderOverlay,
            rows: raw.rows.filter(r => r.source !== 'next'),
            upcomingLines: [] as Line[],
        };
    }, [showText, activeLine, recentCompletedLine, nextLines, hideTranslationSubtitle, subtitleOverlayLayout, showNextLineHint]);

    const targetRaster = useMemo<SpatialMultilineRaster | null>(() => {
        if (!shouldRenderOverlay) return null;
        const opts = buildSubtitleRasterOptions({
            rows,
            upcomingLines,
            resolvedTheme,
            theme,
            lyricsFontScale,
            subtitleFontScale,
            subtitleOverlayBackground,
            subtitleUpcomingLyricsBlur,
        });
        return opts ? rasterCache.getMultiline(opts) : null;
    }, [
        shouldRenderOverlay,
        rows,
        upcomingLines,
        resolvedTheme,
        theme,
        lyricsFontScale,
        subtitleFontScale,
        subtitleUpcomingLyricsBlur,
        subtitleOverlayBackground,
        rasterCache,
    ]);

    // 预热下一句副字幕贴图，消除切句瞬间副字幕 Canvas 绘制卡顿
    useEffect(() => {
        if (!showText || hideTranslationSubtitle || nextLines.length === 0) return;
        const futureActive = nextLines[0];
        const futureNext = nextLines.slice(1);
        const raw = resolveVisualizerSubtitleOverlayContent({
            showText,
            activeLine: futureActive,
            recentCompletedLine: activeLine,
            nextLines: futureNext,
            hideTranslationSubtitle,
            subtitleOverlayLayout,
        });
        const filteredRows = showNextLineHint ? raw.rows : raw.rows.filter(r => r.source !== 'next');
        const filteredUpcoming = showNextLineHint ? raw.upcomingLines : [];
        const opts = buildSubtitleRasterOptions({
            rows: filteredRows,
            upcomingLines: filteredUpcoming,
            resolvedTheme,
            theme,
            lyricsFontScale,
            subtitleFontScale,
            subtitleOverlayBackground,
            subtitleUpcomingLyricsBlur,
        });
        if (opts) {
            rasterCache.enqueueMultilinePrewarm(opts);
        }
    }, [
        showText,
        hideTranslationSubtitle,
        nextLines,
        activeLine,
        subtitleOverlayLayout,
        showNextLineHint,
        resolvedTheme,
        theme,
        lyricsFontScale,
        subtitleFontScale,
        subtitleOverlayBackground,
        subtitleUpcomingLyricsBlur,
        rasterCache,
    ]);

    const meshRef = useRef<THREE.Mesh>(null);
    const matRef = useRef<THREE.MeshBasicMaterial>(null);
    const displayStateRef = useRef<{
        current: SpatialMultilineRaster | null;
        alpha: number;
    }>({
        current: null,
        alpha: 0,
    });

    useEffect(() => {
        if (targetRaster && displayStateRef.current.current === null) {
            displayStateRef.current.current = targetRaster;
        }
    }, [targetRaster]);

    useFrame((_state, rawDelta) => {
        const mesh = meshRef.current;
        const mat = matRef.current;
        if (!mesh || !mat) return;

        const dt = Math.min(Math.max(rawDelta, 1 / 240), 0.05);
        const st = displayStateRef.current;

        if (targetRaster && st.current?.key === targetRaster.key) {
            st.alpha = THREE.MathUtils.damp(st.alpha, 1, 12.0, dt);
        } else if (targetRaster && st.current?.key !== targetRaster.key) {
            // 立即切换至新句贴图并从轻柔初值平滑浮现，杜绝新主句与旧副字幕同屏残留重叠
            st.current = targetRaster;
            st.alpha = Math.min(st.alpha, 0.25);
        } else {
            st.alpha = Math.max(0, st.alpha - dt / 0.16);
            if (st.alpha <= 0.01) {
                st.current = null;
            }
        }

        const active = st.current;
        const finalOpacity = st.alpha * Math.max(0, Math.min(1, resolvedOpacity));
        if (!active || finalOpacity <= 0.004) {
            mesh.visible = false;
            return;
        }

        mesh.visible = true;
        if (mat.map !== active.texture) {
            mat.map = active.texture;
            mat.needsUpdate = true;
        }
        mat.opacity = finalOpacity;
        const scalePx = STAGE_PX_TO_METER * 0.92;
        mesh.scale.set(active.paddedWidthPx * scalePx, active.paddedHeightPx * scalePx, 1);
    });

    return (
        <mesh
            ref={meshRef}
            position={position}
            visible={false}
            raycast={() => null}
        >
            <planeGeometry args={[1, 1]} />
            <meshBasicMaterial
                ref={matRef}
                transparent
                opacity={0}
                depthWrite={false}
                toneMapped={false}
            />
        </mesh>
    );
};
