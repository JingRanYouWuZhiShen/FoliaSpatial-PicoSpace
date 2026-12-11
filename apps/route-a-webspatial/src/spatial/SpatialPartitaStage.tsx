import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import {
    DEFAULT_PARTITA_TUNING,
    type Line,
    type Word as WordType,
} from '../types';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import { shouldPreheatLine, useVisualizerRuntime } from '../components/visualizer/runtime';
import { getLineRenderEndTime } from '../utils/lyrics/renderHints';
import { resolveLyricTextDirection } from '../utils/lyrics/textDirection';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../utils/fontStacks';
import {
    getGlowWordActiveEndTime,
    resolveGlowWordRenderProfile,
    type GlowWordRenderProfile,
} from '../components/visualizer/glowWordTiming';
import {
    GLOW_WORD_LINE_HEIGHT,
    getGlowWordPairGap,
    getGlowWordReach,
    measureGlowWordWidth,
} from '../components/visualizer/glowWordOverlap';
import {
    EMPTY_PARTITA_LAYOUT,
    PARTITA_PREHEAT_WINDOW,
    PartitaLayoutCache,
    buildPartitaWordConfigs,
    getActiveColor,
    resolvePartitaTuning,
    type WordLayoutConfig,
} from '../components/visualizer/partita/partitaLayout';
import {
    STAGE_PX_TO_METER,
    SpatialTextRasterCache,
    createSpatialRippleRingTexture,
    createSpatialSoftGlowBarTexture,
} from './spatialLyricRaster';
import {
    MAX_GLOW_WORD_POOL_SLOTS,
    SpatialGlowWordPool3D,
    buildGlowWordDescriptor,
    type SpatialChunkTransformState,
    type SpatialGlowWordDescriptor,
} from './SpatialGlowWord3D';
import { SpatialSubtitleOverlay3D } from './SpatialSubtitleOverlay3D';

// src/spatial/SpatialPartitaStage.tsx
// 「云阶 (partita)」原味 3D 舞台（A/B 双层叠化阶梯对象池 + 霓虹柔光 L 型引导线 + 三维景深/偏航入场 + 零重影）：
// - 补全 2D <AnimatePresence mode="popLayout"> 整句切句时的旧句膨胀散焦消融（scale -> 1.04~1.10, blur -> 8.5px, opacity -> 0）与新句对焦浮现；
// - 补全激活阶梯 L 型引导线的 `0 0 10px activeColor` 双层高斯霓虹光晕；
// - 完整展开多列布局与阶梯三维纵深（waiting 后退侧倾 -> active 二阶弹簧归位前跃）。

const STAGE_Z = -2.50;
const STAGE_CENTER_Y = 0.24;
const ROW_STEP_Z_M = 0.085;
const VIRTUAL_WINDOW_W = 1200;
const VIRTUAL_WINDOW_H = 820;
const MAX_SAFE_COLUMN_H_PX = 436;
const REM_PX = 16;
const MAX_CHUNK_SLOTS = 10;
const CHUNK_SLOT_INDICES = Array.from({ length: MAX_CHUNK_SLOTS }, (_, i) => i);

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

interface PreparedPartitaChunkMeta {
    boundKey: string;
    rowIndex: number;
    chunkWords: WordType[];
    config: WordLayoutConfig;
    activeColor: string;
    guidePosition: 'left' | 'right';
    chunkWidthPx: number;
    chunkHeightPx: number;
    colOffsetXPx: number;
    rowCenterYPx: number;
    rowBaseZM: number;
    startTime: number;
    endTime: number;
}

interface PreparedPartitaStageData {
    lineKey: string;
    chunks: PreparedPartitaChunkMeta[];
    wordDescriptors: SpatialGlowWordDescriptor[];
    fitScale: number;
    renderProfile: GlowWordRenderProfile | null;
    isChorus: boolean;
}

interface ChunkAnimState {
    boundKey: string;
    status: 'waiting' | 'active' | 'passed';
    x: number;
    velX: number;
    zOffsetM: number;
    velZ: number;
    rotYRad: number;
    velRotY: number;
    scale: number;
    velScale: number;
    opacity: number;
    guideProgress: number;
}

const createEmptyChunkAnim = (): ChunkAnimState => ({
    boundKey: '',
    status: 'waiting',
    x: 0,
    velX: 0,
    zOffsetM: -0.11,
    velZ: 0,
    rotYRad: 0,
    velRotY: 0,
    scale: 0.85,
    velScale: 0,
    opacity: 0,
    guideProgress: 0,
});

interface DeckLifecycleState {
    mode: 'idle' | 'active' | 'exiting';
    stageData: PreparedPartitaStageData | null;
    entryAge: number;
    exitAge: number;
    exitDur: number;
    exitStartOpacity: number;
    exitStartScale: number;
    exitStartBlur: number;
    exitTargetScale: number;
    lastScale: number;
}

const createEmptyDeckLifecycle = (): DeckLifecycleState => ({
    mode: 'idle',
    stageData: null,
    entryAge: 0,
    exitAge: 0,
    exitDur: 0.30,
    exitStartOpacity: 0,
    exitStartScale: 1,
    exitStartBlur: 0,
    exitTargetScale: 1.10,
    lastScale: 1,
});

export interface SpatialPartitaStageProps {
    visualizerProps: VisualizerSharedProps;
}

export const SpatialPartitaStage: React.FC<SpatialPartitaStageProps> = ({
    visualizerProps,
}) => {
    const {
        currentTime,
        currentLineIndex,
        lines,
        theme,
        subtitleTheme,
        showText = true,
        partitaTuning = DEFAULT_PARTITA_TUNING,
        lyricsFontScale = 1,
        subtitleFontScale = 1,
        subtitleOverlayOpacity,
        subtitleOverlayBackground,
        subtitleUpcomingLyricsBlur,
        hideTranslationSubtitle = false,
        subtitleOverlayLayout,
        paused = false,
    } = visualizerProps;

    const { t } = useTranslation();
    const resolvedTuning = useMemo(() => resolvePartitaTuning(partitaTuning), [partitaTuning]);

    const layoutCacheRef = useRef<PartitaLayoutCache | null>(null);
    if (layoutCacheRef.current === null) {
        layoutCacheRef.current = new PartitaLayoutCache();
    }
    const layoutCache = layoutCacheRef.current;

    const {
        activeLine,
        upcomingLine,
        recentCompletedLine,
        nextLines,
    } = useVisualizerRuntime({
        currentTime,
        currentLineIndex,
        lines,
        getLineEndTime: getLineRenderEndTime,
    });

    const activeRenderProfile = useMemo(
        () => (activeLine ? resolveGlowWordRenderProfile(activeLine) : null),
        [activeLine],
    );

    const sequentialLayout = useMemo(() => {
        if (!activeLine) return EMPTY_PARTITA_LAYOUT;
        return layoutCache.getOrBuild(activeLine, theme, VIRTUAL_WINDOW_H, resolvedTuning);
    }, [activeLine, layoutCache, theme, resolvedTuning]);

    const nextLineRef = useRef<Line | null>(upcomingLine);
    useEffect(() => {
        nextLineRef.current = upcomingLine;
    }, [upcomingLine]);

    const rasterCache = useMemo(() => new SpatialTextRasterCache(260), []);
    const rippleTexture = useMemo(() => createSpatialRippleRingTexture(), []);
    const glowBarTexture = useMemo(() => createSpatialSoftGlowBarTexture(), []);
    const sharedPlaneGeom = useMemo(() => new THREE.PlaneGeometry(1, 1), []);

    // A/B 双层 L 型霓虹柔光引导线材质池
    const deckVGuideMats = useMemo(
        () => [0, 1].map(() => CHUNK_SLOT_INDICES.map(() => new THREE.MeshBasicMaterial({
            map: glowBarTexture,
            transparent: true,
            opacity: 0,
            depthWrite: false,
            toneMapped: false,
            blending: THREE.NormalBlending,
        }))),
        [glowBarTexture],
    );
    const deckHGuideMats = useMemo(
        () => [0, 1].map(() => CHUNK_SLOT_INDICES.map(() => new THREE.MeshBasicMaterial({
            map: glowBarTexture,
            transparent: true,
            opacity: 0,
            depthWrite: false,
            toneMapped: false,
            blending: THREE.NormalBlending,
        }))),
        [glowBarTexture],
    );

    useEffect(() => () => {
        rasterCache.disposeAll();
        rippleTexture.dispose();
        glowBarTexture.dispose();
        sharedPlaneGeom.dispose();
        deckVGuideMats.forEach(list => list.forEach(m => m.dispose()));
        deckHGuideMats.forEach(list => list.forEach(m => m.dispose()));
    }, [rasterCache, rippleTexture, glowBarTexture, sharedPlaneGeom, deckVGuideMats, deckHGuideMats]);

    const preparedStage = useMemo<PreparedPartitaStageData | null>(() => {
        if (!activeLine || !activeRenderProfile || sequentialLayout.columns.length === 0) {
            return null;
        }
        const totalChunkItems = sequentialLayout.columns.reduce((sum, c) => sum + c.words.length, 0);
        if (totalChunkItems === 0) return null;

        const fontStack = resolveThemeFontStack(theme);
        const fontWeight = resolveThemeFontWeight(theme, 700);
        const densityBase = sequentialLayout.totalGraphemes > 40 ? 0.8 : 1;
        // 2D VisualizerPartita 使用 flex-row-reverse 排列多列
        const orderedCols = [...sequentialLayout.columns].reverse();

        const buildForFit = (fitScale: number) => {
            const scale = densityBase * lyricsFontScale * fitScale;
            const fontPx = Math.round(
                Math.max(2.5 * scale * REM_PX, Math.min((5.5 * scale * VIRTUAL_WINDOW_W) / 100, 4.5 * scale * REM_PX)),
            );
            const fontSpec = `${fontWeight} ${fontPx}px ${fontStack}`;
            const defaultWordGapPx = 0.8 * REM_PX * fitScale;
            const chunkPadX = 0.5 * REM_PX * fitScale;
            const chunkPadY = 0.2 * REM_PX * fitScale;
            const colGapPx = 2.0 * REM_PX * fitScale;

            let remainingSlots = MAX_CHUNK_SLOTS;
            const builtColumns = orderedCols.map(col => {
                const slice = col.words.slice(0, Math.max(0, remainingSlots));
                remainingSlots -= slice.length;

                const rawRows = slice.map(({ chunkWords, displayWords, config, rowIndex }) => {
                    const rtl = resolveLyricTextDirection(displayWords.map(w => w.text).join(' ')) === 'rtl';
                    const wordConfigs = buildPartitaWordConfigs(displayWords, config, theme.animationIntensity).map(wc => ({
                        ...wc,
                        x: wc.x * fitScale,
                        y: wc.y * fitScale,
                    }));
                    const wordWidthsPx = displayWords.map(w => Math.max(12, measureGlowWordWidth(w.text, fontPx, fontStack, fontWeight)));

                    const wordGapsPx = wordConfigs.map((wc, idx) => {
                        const nextWc = wordConfigs[idx + 1];
                        if (!nextWc) return 0;
                        if (!resolvedTuning.avoidOverlap) return defaultWordGapPx;
                        const pairGap = getGlowWordPairGap(
                            { width: wordWidthsPx[idx], pose: wc, offset: { x: wc.x, y: wc.y } },
                            { width: wordWidthsPx[idx + 1], pose: nextWc, offset: { x: nextWc.x, y: nextWc.y } },
                            fontPx,
                            rtl ? 'rtl' : 'ltr',
                        );
                        return Math.max(defaultWordGapPx, pairGap + 0.05 * fontPx);
                    });

                    let reachTopPx = 0;
                    let reachBottomPx = 0;
                    const boxH = fontPx * GLOW_WORD_LINE_HEIGHT;
                    wordConfigs.forEach((wc, idx) => {
                        const r = getGlowWordReach(wordWidthsPx[idx], fontPx, wc);
                        const over = Math.max(0, r.halfHeight - boxH * 0.5);
                        reachTopPx = Math.max(reachTopPx, over - wc.y);
                        reachBottomPx = Math.max(reachBottomPx, over + wc.y);
                    });

                    const contentW = wordWidthsPx.reduce((a, b) => a + b, 0) + wordGapsPx.reduce((a, b) => a + b, 0);
                    const chunkWidthPx = contentW + chunkPadX * 2;
                    const chunkHeightPx = boxH + chunkPadY * 2;
                    const turnLiftPx = (chunkWidthPx * 0.5) * Math.abs(Math.sin((config.rotate * Math.PI) / 180));

                    return {
                        chunkWords,
                        displayWords,
                        config,
                        rowIndex,
                        rtl,
                        wordConfigs,
                        wordWidthsPx,
                        wordGapsPx,
                        contentW,
                        chunkWidthPx,
                        chunkHeightPx,
                        reachTopPx: reachTopPx + turnLiftPx,
                        reachBottomPx: reachBottomPx + turnLiftPx,
                    };
                });

                const defaultMarginBottomPx = (theme.animationIntensity === 'chaotic' ? 0.4 : 0.6) * REM_PX * fitScale;
                const rowMarginsAfterPx = rawRows.map((row, rIdx) => {
                    const nextRow = rawRows[rIdx + 1];
                    if (!nextRow) return 0;
                    if (!resolvedTuning.avoidOverlap) return defaultMarginBottomPx;
                    const needed = row.reachBottomPx + nextRow.reachTopPx + 0.05 * fontPx - chunkPadY * 2;
                    return Math.max(defaultMarginBottomPx, needed);
                });

                const colHeightPx = rawRows.reduce(
                    (acc, r, idx) => acc + r.chunkHeightPx + rowMarginsAfterPx[idx],
                    0,
                );
                const colWidthPx = rawRows.reduce(
                    (maxW, r) => Math.max(maxW, r.chunkWidthPx + Math.abs(r.config.x * fitScale) * 2),
                    64,
                );

                return {
                    rawRows,
                    rowMarginsAfterPx,
                    colHeightPx,
                    colWidthPx,
                };
            }).filter(c => c.rawRows.length > 0);

            const maxColHeightPx = builtColumns.reduce((m, c) => Math.max(m, c.colHeightPx), 0);
            const totalColsWidthPx = builtColumns.reduce(
                (acc, c, idx) => acc + c.colWidthPx + (idx > 0 ? colGapPx : 0),
                0,
            );

            return {
                fontPx,
                fontSpec,
                builtColumns,
                maxColHeightPx,
                totalColsWidthPx,
                colGapPx,
                fitScale,
            };
        };

        let built = buildForFit(1.0);
        const shrinkH = built.maxColHeightPx > MAX_SAFE_COLUMN_H_PX
            ? MAX_SAFE_COLUMN_H_PX / built.maxColHeightPx
            : 1.0;
        const shrinkW = built.totalColsWidthPx > 1060
            ? 1060 / built.totalColsWidthPx
            : 1.0;
        const minShrink = Math.min(shrinkH, shrinkW);
        if (minShrink < 0.995) {
            built = buildForFit(Math.max(0.54, minShrink));
        }

        const { fontPx, fontSpec, builtColumns, totalColsWidthPx, colGapPx, fitScale } = built;
        const chunks: PreparedPartitaChunkMeta[] = [];
        const wordDescriptors: SpatialGlowWordDescriptor[] = [];

        let colCursorLeftPx = -totalColsWidthPx * 0.5;
        let globalChunkIdx = 0;
        const totalRowCount = builtColumns.reduce((sum, c) => sum + c.rawRows.length, 0);
        const midRow = (totalRowCount - 1) * 0.5;

        builtColumns.forEach((colData) => {
            const colCenterXPx = colCursorLeftPx + colData.colWidthPx * 0.5;
            colCursorLeftPx += colData.colWidthPx + colGapPx;

            let cursorTop = colData.colHeightPx * 0.5;
            colData.rawRows.forEach((row, rIdx) => {
                const chunkIdx = globalChunkIdx;
                globalChunkIdx += 1;

                const rowCenterYPx = cursorTop - row.chunkHeightPx * 0.5;
                cursorTop -= row.chunkHeightPx + colData.rowMarginsAfterPx[rIdx];

                const orderedIndices = row.displayWords.map((_, i) => i);
                if (row.rtl) orderedIndices.reverse();

                let penX = -row.contentW * 0.5;
                orderedIndices.forEach((origIdx, posIdx) => {
                    const w = row.displayWords[origIdx];
                    const wc = row.wordConfigs[origIdx];
                    const wWidth = row.wordWidthsPx[origIdx];
                    const centerXPx = penX + wWidth * 0.5;
                    const gapAfter = row.rtl
                        ? (posIdx + 1 < orderedIndices.length ? row.wordGapsPx[orderedIndices[posIdx + 1]] : 0)
                        : row.wordGapsPx[origIdx];
                    penX += wWidth + gapAfter;

                    if (wordDescriptors.length >= MAX_GLOW_WORD_POOL_SLOTS) return;

                    wordDescriptors.push(buildGlowWordDescriptor({
                        key: `PRT|${activeLine.startTime}|${chunkIdx}|${origIdx}|${w.text}`,
                        word: w,
                        config: wc,
                        fontPx,
                        fontSpec,
                        baseX: centerXPx * STAGE_PX_TO_METER,
                        baseY: 0,
                        baseZ: 0,
                        chunkIndex: chunkIdx,
                        activeColor: getActiveColor(w.text, theme),
                        renderProfile: activeRenderProfile,
                        rasterCache,
                    }));
                });

                chunks.push({
                    boundKey: `PRTC|${activeLine.startTime}|${row.config.id}|${chunkIdx}`,
                    rowIndex: row.rowIndex,
                    chunkWords: row.chunkWords,
                    config: row.config,
                    activeColor: getActiveColor(row.displayWords.map(w => w.text).join(' '), theme),
                    guidePosition: row.rowIndex % 2 === 0 ? 'left' : 'right',
                    chunkWidthPx: row.chunkWidthPx,
                    chunkHeightPx: row.chunkHeightPx,
                    colOffsetXPx: builtColumns.length > 1 ? colCenterXPx : 0,
                    rowCenterYPx,
                    rowBaseZM: (chunkIdx - midRow) * ROW_STEP_Z_M,
                    startTime: row.chunkWords[0].startTime,
                    endTime: getGlowWordActiveEndTime(row.chunkWords[row.chunkWords.length - 1], activeRenderProfile),
                });
            });
        });

        return {
            lineKey: `${activeLine.startTime.toFixed(4)}|${activeLine.fullText}|${lyricsFontScale.toFixed(2)}`,
            chunks,
            wordDescriptors,
            fitScale,
            renderProfile: activeRenderProfile,
            isChorus: Boolean(activeLine.isChorus),
        };
    }, [activeLine, activeRenderProfile, sequentialLayout, theme, lyricsFontScale, resolvedTuning, rasterCache]);

    // 预热下一句布局与所有词块贴图
    useEffect(() => {
        const next = nextLines[0];
        if (!showText || !next) return;
        const nextLayout = layoutCache.getOrBuild(next, theme, VIRTUAL_WINDOW_H, resolvedTuning);
        if (nextLayout.columns.length === 0) return;

        const fontStack = resolveThemeFontStack(theme);
        const fontWeight = resolveThemeFontWeight(theme, 700);
        const densityBase = nextLayout.totalGraphemes > 40 ? 0.8 : 1;
        const scale = densityBase * lyricsFontScale;
        const fontPx = Math.round(
            Math.max(2.5 * scale * REM_PX, Math.min((5.5 * scale * VIRTUAL_WINDOW_W) / 100, 4.5 * scale * REM_PX)),
        );
        const fontSpec = `${fontWeight} ${fontPx}px ${fontStack}`;
        const padPx = Math.max(38, Math.ceil(fontPx * 0.68));

        nextLayout.columns.forEach(col => {
            col.words.forEach(({ displayWords }) => {
                displayWords.forEach(w => {
                    rasterCache.enqueueSingleLinePrewarm({
                        text: w.text,
                        fontSpec,
                        fontPx,
                        padPx,
                    });
                });
            });
        });
    }, [showText, nextLines, layoutCache, theme, resolvedTuning, lyricsFontScale, rasterCache]);

    const waitingRaster = useMemo(() => {
        if (!showText || activeLine) return null;
        const fontStack = resolveThemeFontStack(theme);
        const fontPx = Math.round(26 * lyricsFontScale);
        const weight = resolveThemeFontWeight(theme, 400);
        const label = t('ui.waitingForMusic');
        const color = theme.secondaryColor || '#94a3b8';
        return rasterCache.getMultiline({
            key: `PRT_WAIT|${fontStack}|${fontPx}|${color}|${label}`,
            rows: [{
                text: label,
                fontSpec: `${weight} ${fontPx}px ${fontStack}`,
                fontPx,
                lineHeightPx: Math.round(fontPx * 1.3),
                color,
                opacity: 0.5,
            }],
            maxWidthPx: 720,
        });
    }, [showText, activeLine, theme, lyricsFontScale, t, rasterCache]);

    // A/B 双层场景引用与状态
    const floatContainerRef = useRef<THREE.Group>(null);
    const deckGroupRefs = useRef<Array<THREE.Group | null>>([null, null]);
    const deckGuideGroupRefs = useRef<Array<Array<THREE.Group | null>>>([
        CHUNK_SLOT_INDICES.map(() => null),
        CHUNK_SLOT_INDICES.map(() => null),
    ]);
    const deckVGuideMeshRefs = useRef<Array<Array<THREE.Mesh | null>>>([
        CHUNK_SLOT_INDICES.map(() => null),
        CHUNK_SLOT_INDICES.map(() => null),
    ]);
    const deckHGuideMeshRefs = useRef<Array<Array<THREE.Mesh | null>>>([
        CHUNK_SLOT_INDICES.map(() => null),
        CHUNK_SLOT_INDICES.map(() => null),
    ]);

    const deckChunkAnimsRef = useRef<Array<ChunkAnimState[]>>([
        CHUNK_SLOT_INDICES.map(() => createEmptyChunkAnim()),
        CHUNK_SLOT_INDICES.map(() => createEmptyChunkAnim()),
    ]);
    const deckChunkTransforms0Ref = useRef<SpatialChunkTransformState[]>(
        CHUNK_SLOT_INDICES.map(() => ({ xM: 0, yM: 0, zM: 0, rotZRad: 0, rotYRad: 0, scale: 1, opacity: 0 })),
    );
    const deckChunkTransforms1Ref = useRef<SpatialChunkTransformState[]>(
        CHUNK_SLOT_INDICES.map(() => ({ xM: 0, yM: 0, zM: 0, rotZRad: 0, rotYRad: 0, scale: 1, opacity: 0 })),
    );
    const deckLineOpacity0Ref = useRef(0);
    const deckLineOpacity1Ref = useRef(0);
    const deckLineBlur0Ref = useRef(0);
    const deckLineBlur1Ref = useRef(0);

    const deckStatesRef = useRef<[DeckLifecycleState, DeckLifecycleState]>([
        createEmptyDeckLifecycle(),
        createEmptyDeckLifecycle(),
    ]);
    const activeDeckIdxRef = useRef<0 | 1>(0);
    const prevTimeRef = useRef<number | null>(null);

    // React 渲染期间同步切换 A/B 双层 props，使活跃层与退场层的 SpatialGlowWordPool3D 立即拿到各自稳定的 items
    const targetStage = showText ? preparedStage : null;
    const curActiveIdx = activeDeckIdxRef.current;
    const curActiveState = deckStatesRef.current[curActiveIdx];
    const nextKey = targetStage?.lineKey ?? '';
    const curKey = curActiveState.mode === 'active' ? (curActiveState.stageData?.lineKey ?? '') : '';

    if (nextKey !== curKey) {
        const curOpRef = curActiveIdx === 0 ? deckLineOpacity0Ref : deckLineOpacity1Ref;
        const curBlurRef = curActiveIdx === 0 ? deckLineBlur0Ref : deckLineBlur1Ref;
        let writeIdx: 0 | 1 = curActiveIdx;

        if (curActiveState.mode === 'active' && curActiveState.stageData && curOpRef.current > 0.03) {
            const transMode = curActiveState.stageData.renderProfile?.lineTransitionMode ?? 'normal';
            if (transMode === 'none') {
                curActiveState.mode = 'idle';
                curActiveState.stageData = null;
            } else {
                const isFast = transMode === 'fast';
                curActiveState.mode = 'exiting';
                curActiveState.exitAge = 0;
                curActiveState.exitDur = isFast ? 0.16 : 0.30;
                curActiveState.exitStartOpacity = curOpRef.current;
                curActiveState.exitStartScale = curActiveState.lastScale;
                curActiveState.exitStartBlur = curBlurRef.current;
                curActiveState.exitTargetScale = !showText ? curActiveState.lastScale : (isFast ? 1.04 : 1.10);
                writeIdx = (1 - curActiveIdx) as 0 | 1;
                activeDeckIdxRef.current = writeIdx;
            }
        }

        const nextDeck = deckStatesRef.current[writeIdx];
        const nextOpRef = writeIdx === 0 ? deckLineOpacity0Ref : deckLineOpacity1Ref;
        const nextBlurRef = writeIdx === 0 ? deckLineBlur0Ref : deckLineBlur1Ref;

        if (targetStage) {
            const transMode = targetStage.renderProfile?.lineTransitionMode ?? 'normal';
            nextDeck.mode = 'active';
            nextDeck.stageData = targetStage;
            nextDeck.entryAge = 0;
            nextDeck.lastScale = transMode === 'none' ? 1 : transMode === 'fast' ? 0.96 : 0.90;
            nextOpRef.current = transMode === 'none' ? 1 : transMode === 'fast' ? 0.35 : 0;
            nextBlurRef.current = transMode === 'none' ? 0 : transMode === 'fast' ? 4.0 : 8.5;
        } else {
            nextDeck.mode = 'idle';
            nextDeck.stageData = null;
            nextOpRef.current = 0;
            nextBlurRef.current = 0;
        }
    }

    const colorCache = useMemo(() => new Map<string, THREE.Color>(), []);
    const whiteColorObj = useMemo(() => new THREE.Color('#ffffff'), []);
    const getColorObj = (hex: string): THREE.Color => {
        let c = colorCache.get(hex);
        if (!c) {
            c = new THREE.Color(hex || '#ffffff');
            colorCache.set(hex, c);
        }
        return c;
    };

    const floatClockRef = useRef(0);

    useFrame((state, rawDelta) => {
        rasterCache.pumpPrewarm(state.gl, 1.35);

        const dt = Math.min(Math.max(rawDelta, 1 / 240), 0.05);
        const now = currentTime.get();
        const isSeekJump = prevTimeRef.current !== null && Math.abs(now - prevTimeRef.current) > 1.35;
        prevTimeRef.current = now;

        const nextLine = nextLineRef.current;
        if (nextLine && shouldPreheatLine(nextLine, now, PARTITA_PREHEAT_WINDOW)) {
            layoutCache.getOrBuild(nextLine, theme, VIRTUAL_WINDOW_H, resolvedTuning);
        }

        if (!paused) {
            floatClockRef.current += dt;
        }

        const byInt = {
            calm: { dist: 10, dur: 8.5 },
            normal: { dist: 14, dur: 7.0 },
            chaotic: { dist: 18, dur: 5.8 },
        } as const;
        const cfg = byInt[theme.animationIntensity];
        const phase = ((floatClockRef.current % cfg.dur) / cfg.dur) * Math.PI * 2;
        const wave = Math.sin(phase);
        const yPx = wave >= 0 ? -wave * cfg.dist : -wave * cfg.dist * 0.45;
        const floatYM = -yPx * STAGE_PX_TO_METER;
        const floatScale = 1 + Math.sin(phase) * 0.008;

        if (floatContainerRef.current) {
            floatContainerRef.current.position.set(0, STAGE_CENTER_Y + floatYM, STAGE_Z);
            floatContainerRef.current.scale.setScalar(floatScale);
        }

        for (const deckIdx of [0, 1] as const) {
            const deck = deckStatesRef.current[deckIdx];
            const deckGrp = deckGroupRefs.current[deckIdx];
            const opRef = deckIdx === 0 ? deckLineOpacity0Ref : deckLineOpacity1Ref;
            const blurRef = deckIdx === 0 ? deckLineBlur0Ref : deckLineBlur1Ref;
            const chunkTransforms = deckIdx === 0 ? deckChunkTransforms0Ref.current : deckChunkTransforms1Ref.current;
            const chunkAnims = deckChunkAnimsRef.current[deckIdx];
            const guideGroups = deckGuideGroupRefs.current[deckIdx];
            const vGuideMeshes = deckVGuideMeshRefs.current[deckIdx];
            const hGuideMeshes = deckHGuideMeshRefs.current[deckIdx];
            const vMats = deckVGuideMats[deckIdx];
            const hMats = deckHGuideMats[deckIdx];

            if (!deckGrp) continue;

            if (isSeekJump && deck.mode === 'exiting') {
                deck.mode = 'idle';
                deck.stageData = null;
            }

            if (deck.mode === 'idle' || !deck.stageData || !deck.stageData.renderProfile) {
                deckGrp.visible = false;
                opRef.current = 0;
                blurRef.current = 0;
                for (let ci = 0; ci < MAX_CHUNK_SLOTS; ci += 1) {
                    if (guideGroups[ci]) guideGroups[ci]!.visible = false;
                    chunkAnims[ci].boundKey = '';
                    chunkTransforms[ci].opacity = 0;
                }
                continue;
            }

            const stageData = deck.stageData;
            const profile = stageData.renderProfile!;
            let deckScale = 1;
            let deckZ = 0;

            if (deck.mode === 'exiting') {
                deck.exitAge += dt;
                const p = clamp01(deck.exitAge / Math.max(0.08, deck.exitDur));
                const ease = 1 - Math.pow(1 - p, 3);
                opRef.current = deck.exitStartOpacity * (1 - ease);
                deckScale = deck.exitStartScale + (deck.exitTargetScale - deck.exitStartScale) * ease;
                blurRef.current = Math.max(deck.exitStartBlur, 8.5 * ease);
                deckZ = -0.11 * ease;

                if (p >= 0.995 || opRef.current <= 0.004) {
                    deck.mode = 'idle';
                    deck.stageData = null;
                    opRef.current = 0;
                    deckGrp.visible = false;
                    continue;
                }
            } else {
                deck.entryAge += dt;
                const transMode = profile.lineTransitionMode;
                if (transMode === 'none') {
                    opRef.current = 1;
                    deckScale = 1;
                    blurRef.current = 0;
                } else if (transMode === 'fast') {
                    const p = clamp01(deck.entryAge / 0.16);
                    const ease = 1 - (1 - p) * (1 - p);
                    opRef.current = 0.35 + 0.65 * ease;
                    deckScale = 0.96 + 0.04 * ease;
                    blurRef.current = 4.0 * (1 - ease);
                } else {
                    const p = clamp01(deck.entryAge / 0.30);
                    const ease = 1 - Math.pow(1 - p, 3);
                    opRef.current = ease;
                    deckScale = 0.90 + 0.10 * ease;
                    blurRef.current = 8.5 * (1 - ease);
                }
                deck.lastScale = deckScale;
            }

            deckGrp.visible = true;
            deckGrp.position.set(0, 0, deckZ);
            deckGrp.scale.setScalar(deckScale);

            const chunkCount = stageData.chunks.length;
            const fitScale = stageData.fitScale;
            const activeGlowThicknessM = 11.5 * STAGE_PX_TO_METER;
            const inactiveGlowThicknessM = 4.6 * STAGE_PX_TO_METER;

            for (let ci = 0; ci < MAX_CHUNK_SLOTS; ci += 1) {
                const gGrp = guideGroups[ci];
                const vMesh = vGuideMeshes[ci];
                const hMesh = hGuideMeshes[ci];

                if (ci >= chunkCount) {
                    if (gGrp) gGrp.visible = false;
                    chunkAnims[ci].boundKey = '';
                    chunkTransforms[ci].opacity = 0;
                    continue;
                }

                const chunk = stageData.chunks[ci];
                const st = chunkAnims[ci];
                const isLeft = chunk.guidePosition === 'left';
                const waitingShiftX = (isLeft ? -44 : 44) * fitScale;
                const waitingYaw = isLeft ? 0.15 : -0.15;
                const targetX = chunk.colOffsetXPx + chunk.config.x * fitScale;
                const targetY = chunk.config.y * fitScale;

                let nextStatus: 'waiting' | 'active' | 'passed' = 'waiting';
                if (deck.mode === 'exiting') {
                    nextStatus = st.boundKey === chunk.boundKey
                        ? (st.status === 'waiting' ? 'waiting' : 'passed')
                        : (now >= chunk.startTime - profile.wordLookahead ? 'passed' : 'waiting');
                } else if (now >= chunk.startTime - profile.wordLookahead && now <= chunk.endTime) {
                    nextStatus = 'active';
                } else if (now > chunk.endTime) {
                    nextStatus = 'passed';
                }

                if (st.boundKey !== chunk.boundKey) {
                    st.boundKey = chunk.boundKey;
                    st.status = nextStatus;
                    st.velX = 0;
                    st.velZ = 0;
                    st.velRotY = 0;
                    st.velScale = 0;
                    if (nextStatus === 'waiting') {
                        st.x = targetX + waitingShiftX;
                        st.zOffsetM = -0.12;
                        st.rotYRad = waitingYaw;
                        st.scale = 0.85;
                        st.opacity = 0;
                        st.guideProgress = 0;
                    } else {
                        st.x = targetX;
                        st.zOffsetM = nextStatus === 'active' ? 0.035 : 0;
                        st.rotYRad = 0;
                        st.scale = 1;
                        st.opacity = 1;
                        st.guideProgress = 1;
                    }
                } else {
                    st.status = nextStatus;
                }

                if (st.status === 'active') {
                    const stiffness = 200;
                    const damping = 20;
                    const subDt = dt * 0.5;
                    for (let s = 0; s < 2; s += 1) {
                        st.velX += ((targetX - st.x) * stiffness - st.velX * damping) * subDt;
                        st.x += st.velX * subDt;
                        st.velZ += ((0.035 - st.zOffsetM) * stiffness - st.velZ * damping) * subDt;
                        st.zOffsetM += st.velZ * subDt;
                        st.velRotY += ((0 - st.rotYRad) * stiffness - st.velRotY * damping) * subDt;
                        st.rotYRad += st.velRotY * subDt;
                        st.velScale += ((1 - st.scale) * stiffness - st.velScale * damping) * subDt;
                        st.scale += st.velScale * subDt;
                    }
                    st.opacity = Math.min(1, st.opacity + dt / 0.1);
                    st.guideProgress = Math.min(1, st.guideProgress + dt / 0.4);
                } else if (st.status === 'passed') {
                    st.velX = 0;
                    st.velZ = 0;
                    st.velRotY = 0;
                    st.velScale = 0;
                    st.x = THREE.MathUtils.damp(st.x, targetX, 9.0, dt);
                    st.zOffsetM = THREE.MathUtils.damp(st.zOffsetM, 0, 8.0, dt);
                    st.rotYRad = THREE.MathUtils.damp(st.rotYRad, 0, 8.0, dt);
                    st.scale = THREE.MathUtils.damp(st.scale, 1, 9.0, dt);
                    st.opacity = THREE.MathUtils.damp(st.opacity, 1, 9.0, dt);
                    st.guideProgress = Math.min(1, st.guideProgress + dt / 0.4);
                } else {
                    st.velX = 0;
                    st.velZ = 0;
                    st.velRotY = 0;
                    st.velScale = 0;
                    st.x = THREE.MathUtils.damp(st.x, targetX + waitingShiftX, 9.0, dt);
                    st.zOffsetM = THREE.MathUtils.damp(st.zOffsetM, -0.12, 9.0, dt);
                    st.rotYRad = THREE.MathUtils.damp(st.rotYRad, waitingYaw, 9.0, dt);
                    st.scale = THREE.MathUtils.damp(st.scale, 0.85, 9.0, dt);
                    st.opacity = Math.max(0, st.opacity - dt / 0.25);
                    st.guideProgress = Math.max(0, st.guideProgress - dt / 0.25);
                }

                const combinedOpacity = clamp01(st.opacity * opRef.current);
                const tr = chunkTransforms[ci];
                tr.xM = st.x * STAGE_PX_TO_METER;
                tr.yM = (chunk.rowCenterYPx - targetY) * STAGE_PX_TO_METER;
                tr.zM = chunk.rowBaseZM + st.zOffsetM;
                tr.rotZRad = -(chunk.config.rotate * Math.PI) / 180;
                tr.rotYRad = st.rotYRad;
                tr.scale = st.scale;
                tr.opacity = combinedOpacity;

                if (!gGrp || !vMesh || !hMesh) continue;
                if (!resolvedTuning.showGuideLines || combinedOpacity <= 0.003) {
                    gGrp.visible = false;
                    continue;
                }

                gGrp.visible = true;
                gGrp.position.set(tr.xM, tr.yM, tr.zM - 0.005);
                gGrp.rotation.set(0, tr.rotYRad ?? 0, tr.rotZRad);
                gGrp.scale.setScalar(tr.scale);

                const isAct = st.status === 'active' && deck.mode === 'active';
                const barThicknessM = isAct ? activeGlowThicknessM : inactiveGlowThicknessM;

                const easeG = 1 - (1 - st.guideProgress) * (1 - st.guideProgress);
                const halfW = chunk.chunkWidthPx * 0.5 * STAGE_PX_TO_METER;
                const halfH = chunk.chunkHeightPx * 0.5 * STAGE_PX_TO_METER;
                const vFullH = 32 * fitScale * STAGE_PX_TO_METER;
                const hFullW = (chunk.chunkWidthPx + 36 * fitScale) * STAGE_PX_TO_METER;

                // 竖向导引线旋转 90°，使软辉光贴图的横向亮芯 + 纵向高斯柔光精准朝左右两侧羽化
                const curVH = Math.max(0.0005, vFullH * easeG);
                const vX = isLeft
                    ? -halfW - 8 * fitScale * STAGE_PX_TO_METER
                    : halfW + 8 * fitScale * STAGE_PX_TO_METER;
                const vBottomY = -halfH - 16 * fitScale * STAGE_PX_TO_METER;
                vMesh.position.set(vX, vBottomY + curVH * 0.5, 0);
                vMesh.rotation.set(0, 0, Math.PI * 0.5);
                vMesh.scale.set(curVH, barThicknessM, 1);

                const curHW = Math.max(0.0005, hFullW * easeG);
                const hOriginX = isLeft
                    ? -halfW - 16 * fitScale * STAGE_PX_TO_METER
                    : halfW + 16 * fitScale * STAGE_PX_TO_METER;
                const hY = -halfH - 8 * fitScale * STAGE_PX_TO_METER;
                hMesh.position.set(isLeft ? hOriginX + curHW * 0.5 : hOriginX - curHW * 0.5, hY, 0);
                hMesh.rotation.set(0, 0, 0);
                hMesh.scale.set(curHW, barThicknessM, 1);

                const col = isAct ? getColorObj(chunk.activeColor) : whiteColorObj;
                const lineAlpha = (isAct ? 0.96 : st.status === 'passed' ? 0.25 : 0.15) * easeG * combinedOpacity;
                const targetBlend = isAct ? THREE.AdditiveBlending : THREE.NormalBlending;

                if (vMats[ci].blending !== targetBlend) {
                    vMats[ci].blending = targetBlend;
                    vMats[ci].needsUpdate = true;
                }
                if (hMats[ci].blending !== targetBlend) {
                    hMats[ci].blending = targetBlend;
                    hMats[ci].needsUpdate = true;
                }
                vMats[ci].color.copy(col);
                vMats[ci].opacity = lineAlpha;
                hMats[ci].color.copy(col);
                hMats[ci].opacity = lineAlpha;
            }
        }
    });

    const deck0Stage = deckStatesRef.current[0].mode !== 'idle' ? deckStatesRef.current[0].stageData : null;
    const deck1Stage = deckStatesRef.current[1].mode !== 'idle' ? deckStatesRef.current[1].stageData : null;

    return (
        <group>
            <group ref={floatContainerRef} position={[0, STAGE_CENTER_Y, STAGE_Z]}>
                {([0, 1] as const).map(deckIdx => {
                    const deckStage = deckIdx === 0 ? deck0Stage : deck1Stage;
                    const deckMode = deckStatesRef.current[deckIdx].mode;
                    const opRef = deckIdx === 0 ? deckLineOpacity0Ref : deckLineOpacity1Ref;
                    const blurRef = deckIdx === 0 ? deckLineBlur0Ref : deckLineBlur1Ref;
                    const chunkTrRef = deckIdx === 0 ? deckChunkTransforms0Ref : deckChunkTransforms1Ref;

                    return (
                        <group
                            key={`partita-deck-${deckIdx}`}
                            ref={el => { deckGroupRefs.current[deckIdx] = el; }}
                            visible={false}
                        >
                            {CHUNK_SLOT_INDICES.map(slotIdx => (
                                <group
                                    key={`partita-guide-${deckIdx}-${slotIdx}`}
                                    ref={el => { deckGuideGroupRefs.current[deckIdx][slotIdx] = el; }}
                                    visible={false}
                                >
                                    <mesh
                                        ref={el => { deckVGuideMeshRefs.current[deckIdx][slotIdx] = el; }}
                                        geometry={sharedPlaneGeom}
                                        material={deckVGuideMats[deckIdx][slotIdx]}
                                        raycast={() => null}
                                    />
                                    <mesh
                                        ref={el => { deckHGuideMeshRefs.current[deckIdx][slotIdx] = el; }}
                                        geometry={sharedPlaneGeom}
                                        material={deckHGuideMats[deckIdx][slotIdx]}
                                        raycast={() => null}
                                    />
                                </group>
                            ))}

                            <SpatialGlowWordPool3D
                                items={deckStage ? deckStage.wordDescriptors : []}
                                pxToMeter={STAGE_PX_TO_METER}
                                enableWordRotation
                                enable3DFlip={theme.animationIntensity !== 'calm'}
                                zWaitingOffsetM={-0.09}
                                zActiveOffsetM={0.055}
                                currentTime={currentTime}
                                theme={theme}
                                baseColor={theme.primaryColor || '#f8fafc'}
                                renderProfile={deckStage?.renderProfile ?? null}
                                isChorus={deckStage?.isChorus}
                                rippleTexture={rippleTexture}
                                lineOpacityRef={opRef}
                                lineBlurPxRef={blurRef}
                                forceExiting={deckMode === 'exiting'}
                                chunkTransformsRef={chunkTrRef}
                            />
                        </group>
                    );
                })}
            </group>

            {showText && !activeLine && !deck0Stage && !deck1Stage && waitingRaster && (
                <mesh
                    geometry={sharedPlaneGeom}
                    position={[0, STAGE_CENTER_Y, STAGE_Z]}
                    scale={[
                        waitingRaster.paddedWidthPx * STAGE_PX_TO_METER,
                        waitingRaster.paddedHeightPx * STAGE_PX_TO_METER,
                        1,
                    ]}
                    raycast={() => null}
                >
                    <meshBasicMaterial
                        map={waitingRaster.texture}
                        transparent
                        depthWrite={false}
                        toneMapped={false}
                    />
                </mesh>
            )}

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
            />
        </group>
    );
};
