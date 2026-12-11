import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { Line } from '../types';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import {
    resolveThemeFontStack,
    resolveThemeFontWeight,
    resolveThemeTranslationFontStack,
} from '../utils/fontStacks';
import { usePicoSpatialStore } from './usePicoSpatialStore';
import {
    STAGE_PX_TO_METER,
    SpatialTextRasterCache,
    type RasterMultilineOptions,
    type SpatialMultilineRaster,
    type SpatialMultilineRowSpec,
} from './spatialLyricRaster';

// src/spatial/SpatialStillStage.tsx
// 「静止 (still)」原味 3D 舞台（无重影 + 下一句提示开关 + 下一句空闲帧预热）：
// 固定 3 个预分配平面网格，切句零节点增删；当关闭「下一句提示」时同步隐藏下方 offset = +1 预显行。

const CENTER_Z = -2.45;
const NEIGHBOR_Z = -2.62;
const BASE_CENTER_Y = 0.22;
const ROW_GAP_M = 0.085;
const MAX_LINE_WIDTH_PX = 920;

const buildStillLineOptions = (params: {
    line: Line;
    idx: number;
    isCurrent: boolean;
    mainFontStack: string;
    transFontStack: string;
    primaryColor: string;
    secondaryColor: string;
    mainWeight: number;
    transWeight: number;
    lyricsFontScale: number;
    subtitleFontScale: number;
    hideTranslationSubtitle: boolean;
}): RasterMultilineOptions | null => {
    const {
        line,
        idx,
        isCurrent,
        mainFontStack,
        transFontStack,
        primaryColor,
        secondaryColor,
        mainWeight,
        transWeight,
        lyricsFontScale,
        subtitleFontScale,
        hideTranslationSubtitle,
    } = params;

    if (!line.fullText?.trim() && !line.translation?.trim()) return null;

    const mainPx = Math.max(18, Math.round((isCurrent ? 42 : 31) * lyricsFontScale));
    const rows: SpatialMultilineRowSpec[] = [];

    if (line.fullText?.trim()) {
        rows.push({
            text: line.fullText.trim(),
            fontSpec: `${mainWeight} ${mainPx}px ${mainFontStack}`,
            fontPx: mainPx,
            lineHeightPx: Math.round(mainPx * 1.26),
            color: primaryColor,
            opacity: isCurrent ? 1.0 : 0.30,
        });
    }

    if (line.translation?.trim() && !hideTranslationSubtitle) {
        const transPx = Math.max(14, Math.round((isCurrent ? 25 : 20) * lyricsFontScale * subtitleFontScale));
        rows.push({
            text: line.translation.trim(),
            fontSpec: `${transWeight} ${transPx}px ${transFontStack}`,
            fontPx: transPx,
            lineHeightPx: Math.round(transPx * 1.36),
            color: secondaryColor,
            opacity: isCurrent ? 0.80 : 0.30,
            gapTopPx: isCurrent ? 12 : 8,
        });
    }

    if (rows.length === 0) return null;

    const key = [
        'STILL',
        isCurrent ? 'C' : 'N',
        idx,
        mainFontStack,
        transFontStack,
        primaryColor,
        secondaryColor,
        mainPx,
        hideTranslationSubtitle ? '1' : '0',
        subtitleFontScale.toFixed(2),
        line.fullText,
        line.translation ?? '',
    ].join('|');

    return {
        key,
        rows,
        maxWidthPx: MAX_LINE_WIDTH_PX,
        padX: 24,
        padY: 16,
    };
};

export interface SpatialStillStageProps {
    visualizerProps: VisualizerSharedProps;
}

export const SpatialStillStage: React.FC<SpatialStillStageProps> = ({
    visualizerProps,
}) => {
    const {
        currentLineIndex,
        lines,
        theme,
        subtitleTheme,
        lyricsFontScale = 1,
        subtitleFontScale = 1,
        hideTranslationSubtitle = false,
        showText = true,
        songTitle,
        songArtist,
    } = visualizerProps;

    const showNextLineHint = usePicoSpatialStore(s => s.showNextLineHint);
    const [effectiveIndex, setEffectiveIndex] = useState(() => Math.max(0, currentLineIndex));

    useEffect(() => {
        if (currentLineIndex !== -1) {
            setEffectiveIndex(currentLineIndex);
        } else if (effectiveIndex >= lines.length) {
            setEffectiveIndex(0);
        }
    }, [currentLineIndex, effectiveIndex, lines.length]);

    const rasterCache = useMemo(() => new SpatialTextRasterCache(56), []);
    const sharedPlaneGeom = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
    useEffect(() => () => {
        rasterCache.disposeAll();
        sharedPlaneGeom.dispose();
    }, [rasterCache, sharedPlaneGeom]);

    const resolvedSubtitleTheme = subtitleTheme ?? theme;

    const slotRasters = useMemo<Array<{ offset: -1 | 0 | 1; raster: SpatialMultilineRaster | null }>>(() => {
        if (!showText) {
            return [
                { offset: -1, raster: null },
                { offset: 0, raster: null },
                { offset: 1, raster: null },
            ];
        }

        const mainFontStack = resolveThemeFontStack(theme);
        const transFontStack = resolveThemeTranslationFontStack(resolvedSubtitleTheme);
        const primaryColor = theme.primaryColor || '#f8fafc';
        const secondaryColor = resolvedSubtitleTheme.secondaryColor || theme.secondaryColor || '#94a3b8';

        if (lines.length === 0) {
            const titleText = songTitle?.trim();
            if (!titleText) {
                return [
                    { offset: -1, raster: null },
                    { offset: 0, raster: null },
                    { offset: 1, raster: null },
                ];
            }
            const titlePx = Math.max(22, Math.round(42 * lyricsFontScale));
            const artistPx = Math.max(15, Math.round(24 * lyricsFontScale * subtitleFontScale));
            const rows: SpatialMultilineRowSpec[] = [{
                text: titleText,
                fontSpec: `${resolveThemeFontWeight(theme, 700)} ${titlePx}px ${mainFontStack}`,
                fontPx: titlePx,
                lineHeightPx: Math.round(titlePx * 1.25),
                color: primaryColor,
                opacity: 1,
            }];
            if (songArtist?.trim()) {
                rows.push({
                    text: songArtist.trim(),
                    fontSpec: `${resolveThemeFontWeight(resolvedSubtitleTheme, 500)} ${artistPx}px ${transFontStack}`,
                    fontPx: artistPx,
                    lineHeightPx: Math.round(artistPx * 1.35),
                    color: secondaryColor,
                    opacity: 0.75,
                    gapTopPx: 14,
                });
            }
            const raster = rasterCache.getMultiline({
                key: `STILL_EMPTY|${mainFontStack}|${transFontStack}|${primaryColor}|${secondaryColor}|${titlePx}|${artistPx}|${titleText}|${songArtist ?? ''}`,
                rows,
                maxWidthPx: MAX_LINE_WIDTH_PX,
                padX: 24,
                padY: 16,
            });
            return [
                { offset: -1, raster: null },
                { offset: 0, raster },
                { offset: 1, raster: null },
            ];
        }

        return ([-1, 0, 1] as const).map(offset => {
            if (offset === 1 && !showNextLineHint) {
                return { offset, raster: null };
            }
            const idx = effectiveIndex + offset;
            const line = lines[idx];
            if (!line) return { offset, raster: null };

            const isCurrent = offset === 0;
            const opts = buildStillLineOptions({
                line,
                idx,
                isCurrent,
                mainFontStack,
                transFontStack,
                primaryColor,
                secondaryColor,
                mainWeight: resolveThemeFontWeight(theme, isCurrent ? 700 : 600),
                transWeight: resolveThemeFontWeight(resolvedSubtitleTheme, isCurrent ? 500 : 400),
                lyricsFontScale,
                subtitleFontScale,
                hideTranslationSubtitle,
            });
            return {
                offset,
                raster: opts ? rasterCache.getMultiline(opts) : null,
            };
        });
    }, [
        showText,
        showNextLineHint,
        lines,
        effectiveIndex,
        theme,
        resolvedSubtitleTheme,
        lyricsFontScale,
        subtitleFontScale,
        hideTranslationSubtitle,
        songTitle,
        songArtist,
        rasterCache,
    ]);

    // 预热接下来 2 句的主态与邻句态贴图，使切句帧 100% 命中显存缓存
    useEffect(() => {
        if (!showText || lines.length === 0) return;
        const mainFontStack = resolveThemeFontStack(theme);
        const transFontStack = resolveThemeTranslationFontStack(resolvedSubtitleTheme);
        const primaryColor = theme.primaryColor || '#f8fafc';
        const secondaryColor = resolvedSubtitleTheme.secondaryColor || theme.secondaryColor || '#94a3b8';

        for (let step = 1; step <= 2; step += 1) {
            const idx = effectiveIndex + step;
            const line = lines[idx];
            if (!line) continue;
            for (const isCurrent of [true, false]) {
                const opts = buildStillLineOptions({
                    line,
                    idx,
                    isCurrent,
                    mainFontStack,
                    transFontStack,
                    primaryColor,
                    secondaryColor,
                    mainWeight: resolveThemeFontWeight(theme, isCurrent ? 700 : 600),
                    transWeight: resolveThemeFontWeight(resolvedSubtitleTheme, isCurrent ? 500 : 400),
                    lyricsFontScale,
                    subtitleFontScale,
                    hideTranslationSubtitle,
                });
                if (opts) {
                    rasterCache.enqueueMultilinePrewarm(opts);
                }
            }
        }
    }, [
        showText,
        lines,
        effectiveIndex,
        theme,
        resolvedSubtitleTheme,
        lyricsFontScale,
        subtitleFontScale,
        hideTranslationSubtitle,
        rasterCache,
    ]);

    const meshRefs = useRef<Array<THREE.Mesh | null>>([null, null, null]);
    const matRefs = useRef<Array<THREE.MeshBasicMaterial | null>>([null, null, null]);
    const fadeAlphaRef = useRef(1);
    const lastIdxRef = useRef(effectiveIndex);

    // 同步捕获切句起始帧，避免 useEffect 晚一帧造成的首帧闪烁
    if (lastIdxRef.current !== effectiveIndex) {
        lastIdxRef.current = effectiveIndex;
        fadeAlphaRef.current = 0.24;
    }

    const slotTransforms = useMemo(() => {
        const prevR = slotRasters[0]?.raster;
        const currR = slotRasters[1]?.raster;
        const nextR = slotRasters[2]?.raster;

        const currContentH = (currR?.contentHeightPx ?? 80) * STAGE_PX_TO_METER;
        const prevContentH = (prevR?.contentHeightPx ?? 64) * STAGE_PX_TO_METER;
        const nextContentH = (nextR?.contentHeightPx ?? 64) * STAGE_PX_TO_METER;

        const prevY = BASE_CENTER_Y + currContentH * 0.5 + ROW_GAP_M + prevContentH * 0.5;
        const nextY = BASE_CENTER_Y - currContentH * 0.5 - ROW_GAP_M - nextContentH * 0.5;

        return [
            { y: prevY, z: NEIGHBOR_Z, raster: prevR },
            { y: BASE_CENTER_Y, z: CENTER_Z, raster: currR },
            { y: nextY, z: NEIGHBOR_Z, raster: nextR },
        ];
    }, [slotRasters]);

    useFrame((state, rawDelta) => {
        rasterCache.pumpPrewarm(state.gl, 1.2);

        const dt = Math.min(Math.max(rawDelta, 1 / 240), 0.05);
        if (fadeAlphaRef.current < 0.999) {
            fadeAlphaRef.current = THREE.MathUtils.damp(fadeAlphaRef.current, 1, 12.0, dt);
        } else {
            fadeAlphaRef.current = 1;
        }

        for (let i = 0; i < 3; i += 1) {
            const mesh = meshRefs.current[i];
            const mat = matRefs.current[i];
            const slot = slotTransforms[i];
            if (!mesh || !mat) continue;

            if (!slot.raster || !showText) {
                mesh.visible = false;
                continue;
            }

            mesh.visible = true;
            mesh.position.set(0, slot.y, slot.z);
            mesh.scale.set(
                slot.raster.paddedWidthPx * STAGE_PX_TO_METER,
                slot.raster.paddedHeightPx * STAGE_PX_TO_METER,
                1,
            );
            if (mat.map !== slot.raster.texture) {
                mat.map = slot.raster.texture;
                mat.needsUpdate = true;
            }
            mat.opacity = fadeAlphaRef.current;
        }
    });

    return (
        <group>
            {[0, 1, 2].map(i => (
                <mesh
                    key={`spatial-still-slot-${i}`}
                    ref={el => { meshRefs.current[i] = el; }}
                    geometry={sharedPlaneGeom}
                    visible={false}
                    raycast={() => null}
                >
                    <meshBasicMaterial
                        ref={el => { matRefs.current[i] = el; }}
                        transparent
                        opacity={1}
                        depthWrite={false}
                        toneMapped={false}
                    />
                </mesh>
            ))}
        </group>
    );
};
