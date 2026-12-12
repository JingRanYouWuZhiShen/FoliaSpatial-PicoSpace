import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { DEFAULT_CLASSIC_TUNING, type ClassicTuning, type Line } from '../types';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import { useVisualizerRuntime } from '../components/visualizer/runtime';
import { getLineRenderEndTime } from '../utils/lyrics/renderHints';
import { resolveLyricTextDirection } from '../utils/lyrics/textDirection';
import {
    buildDisplayWordsFromLayoutUnits,
    buildPostLyricLayoutUnits,
} from '../utils/lyrics/cjkSemanticLayout';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../utils/fontStacks';
import { resolveWordColor } from '../components/visualizer/wordColoring';
import {
    resolveGlowWordRenderProfile,
    type GlowWordRenderProfile,
} from '../components/visualizer/glowWordTiming';
import {
    GLOW_WORD_LINE_HEIGHT,
    getGlowWordOverflow,
    getGlowWordPairGap,
    measureGlowWordWidth,
    type GlowWordPlacement,
} from '../components/visualizer/glowWordOverlap';
import {
    STAGE_PX_TO_METER,
    SpatialTextRasterCache,
    createSpatialRippleRingTexture,
} from './spatialLyricRaster';
import {
    MAX_GLOW_WORD_POOL_SLOTS,
  mergeOverflowWords,
    SpatialGlowWordPool3D,
    buildGlowWordDescriptor,
    type SpatialGlowWordConfig,
    type SpatialGlowWordDescriptor,
} from './SpatialGlowWord3D';
import { SpatialSubtitleOverlay3D } from './SpatialSubtitleOverlay3D';
import { resolveLineHandoffTime, useLineDeckTransition } from './useLineDeckTransition';

// src/spatial/SpatialClassicStage.tsx
// 「流光 (classic)」原味 3D 舞台（A/B 双层叠化词块对象池 + 舞台高中低跳位与混乱级单字纵跳 + 三维透视翻转 + 无重影三通道贴图）：
// - 补全 2D <AnimatePresence mode="popLayout"> 整句切句时的旧句膨胀散焦消融（scale -> 1.04~1.10, blur -> 8.5px, opacity -> 0）与新句对焦浮现；
// - 补全 2D `alignItems`（items-start / items-center / items-end）整句舞台高中低随机跃迁及 chaotic 级单字 `alignSelf` 纵向跳脱；
// - 开启三维迎面飞入微俯仰/偏航翻转（等效 2D perspective 立体翻转）。

const STAGE_Z = -2.50;
const STAGE_CENTER_Y = 0.24;
const SUBTITLE_ANCHOR = { position: [0, -0.10, -2.18] as [number, number, number] };
const STAGE_ARC_RADIUS_M = 3.6;
const VIRTUAL_VIEWPORT_W = 1200;
const MAX_LINE_BOX_W_PX = 1040;
const MAX_SAFE_TOTAL_H_PX = 420;

const clampRange = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

const resolveClassicTuning = (tuning?: ClassicTuning): ClassicTuning => ({
    enableWordRotation: tuning?.enableWordRotation ?? DEFAULT_CLASSIC_TUNING.enableWordRotation,
    breathingFloatMultiplier: clampRange(
        tuning?.breathingFloatMultiplier ?? DEFAULT_CLASSIC_TUNING.breathingFloatMultiplier,
        0,
        2,
    ),
    useLegacyLayout: tuning?.useLegacyLayout ?? DEFAULT_CLASSIC_TUNING.useLegacyLayout,
    wordSpacing: clampRange(
        tuning?.wordSpacing ?? DEFAULT_CLASSIC_TUNING.wordSpacing ?? 0.7,
        0,
        2,
    ),
    avoidOverlap: tuning?.avoidOverlap ?? DEFAULT_CLASSIC_TUNING.avoidOverlap,
});

const resolveDisplayWords = (line: Line, useLegacyLayout?: boolean) => {
    if (useLegacyLayout) return mergeOverflowWords(line.words);
    const units = buildPostLyricLayoutUnits(line, { semantic: true, sticky: true });
    return mergeOverflowWords(buildDisplayWordsFromLayoutUnits(units));
};

interface PreparedClassicStageData {
    lineKey: string;
    descriptors: SpatialGlowWordDescriptor[];
    alignOffsetYM: number;
    renderProfile: GlowWordRenderProfile | null;
    isChorus: boolean;
}

export interface SpatialClassicStageProps {
    visualizerProps: VisualizerSharedProps;
}

export const SpatialClassicStage: React.FC<SpatialClassicStageProps> = ({
    visualizerProps,
}) => {
    const {
        currentTime,
        currentLineIndex,
        lines,
        theme,
        subtitleTheme,
        showText = true,
        lyricsFontScale = 1,
        subtitleFontScale = 1,
        subtitleOverlayOpacity,
        subtitleOverlayBackground,
        subtitleUpcomingLyricsBlur,
        hideTranslationSubtitle = false,
        subtitleOverlayLayout,
        classicTuning,
        paused = false,
    } = visualizerProps;

    const { t } = useTranslation();
    const resolvedTuning = useMemo(() => resolveClassicTuning(classicTuning), [classicTuning]);

    const {
        activeLine,
        recentCompletedLine,
        upcomingLine,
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

    const rasterCache = useMemo(() => new SpatialTextRasterCache(260), []);
    const rippleTexture = useMemo(() => createSpatialRippleRingTexture(), []);
    useEffect(() => () => {
        rasterCache.disposeAll();
        rippleTexture.dispose();
    }, [rasterCache, rippleTexture]);

    const displayWords = useMemo(
        () => (activeLine ? resolveDisplayWords(activeLine, resolvedTuning.useLegacyLayout) : []),
        [activeLine, resolvedTuning.useLegacyLayout],
    );

    const preparedStage = useMemo<PreparedClassicStageData | null>(() => {
        if (!activeLine || !activeRenderProfile || displayWords.length === 0) {
            return null;
        }

        const seed = activeLine.startTime;
        const intensity = theme.animationIntensity;
        const isChaotic = intensity === 'chaotic';
        const isCalm = intensity === 'calm';
        const isInterlude = activeLine.fullText === '......';
        const rtl = resolveLyricTextDirection(activeLine.fullText) === 'rtl';
        const avoidOverlap = Boolean(resolvedTuning.avoidOverlap) && !resolvedTuning.useLegacyLayout;

        const justifyOptions = isCalm
            ? ['justify-center']
            : ['justify-start', 'justify-center', 'justify-end', 'justify-around', 'justify-between'];
        const alignOptions = isCalm
            ? ['items-center']
            : ['items-start', 'items-center', 'items-end'];

        const justifyContent = isInterlude
            ? 'justify-center'
            : justifyOptions[Math.floor(seed % justifyOptions.length)];
        const alignItems = isInterlude
            ? 'items-center'
            : alignOptions[Math.floor((seed * 2) % alignOptions.length)];

        const fontStack = resolveThemeFontStack(theme);
        const fontWeight = resolveThemeFontWeight(theme, 700);

        const computeForScale = (fitScale: number) => {
            const effScale = lyricsFontScale * fitScale;
            const rem = 16;
            const pxFontSize = Math.round(
                Math.max(2.25 * effScale * rem, Math.min((6 * effScale * VIRTUAL_VIEWPORT_W) / 100, 4.5 * effScale * rem)),
            );
            const fontSpec = `${fontWeight} ${pxFontSize}px ${fontStack}`;
            const wordWidths = displayWords.map(w => Math.max(12, measureGlowWordWidth(w.text, pxFontSize, fontStack, fontWeight)));

            const baseSpread = (isChaotic ? 60 : isCalm ? 0 : 20) * fitScale;
            const baseRotate = isChaotic ? 30 : isCalm ? 0 : 5;

            const placementOf = (i: number): Required<GlowWordPlacement> => {
                const random = (offset: number) => {
                    const x = Math.sin(seed + i + offset) * 10000;
                    return x - Math.floor(x);
                };
                if (isInterlude) {
                    return {
                        width: wordWidths[i] ?? 24,
                        pose: { scale: 1.5, rotate: 0, passedRotate: 0 },
                        offset: { x: 0, y: (random(2) - 0.5) * 15 * fitScale },
                    };
                }
                return {
                    width: wordWidths[i] ?? 24,
                    pose: {
                        scale: isChaotic ? 0.8 + random(4) * 0.6 : 1.1 + random(4) * 0.2,
                        rotate: resolvedTuning.enableWordRotation ? (random(3) - 0.5) * baseRotate * 2 : 0,
                        passedRotate: resolvedTuning.enableWordRotation ? (random(8) - 0.5) * 45 : 0,
                    },
                    offset: {
                        x: (random(1) - 0.5) * baseSpread * 2,
                        y: (random(2) - 0.5) * baseSpread * 2,
                    },
                };
            };

            let rowReachTop = 0;
            let rowReachBottom = 0;

            const itemSpecs = displayWords.map((w, i) => {
                const random = (offset: number) => {
                    const x = Math.sin(seed + i + offset) * 10000;
                    return x - Math.floor(x);
                };
                const placement = placementOf(i);
                let gapAfterPx = isInterlude
                    ? 48 * fitScale
                    : (isChaotic ? random(5) * 24 : 12.8) * fitScale;

                if (!isInterlude && !resolvedTuning.useLegacyLayout) {
                    const w_i = placement.width;
                    const s_i = placement.pose.scale * 1.4;
                    let w_next = 0;
                    let s_next = 1.0;
                    let x_next = 0;
                    if (i + 1 < displayWords.length) {
                        const next = placementOf(i + 1);
                        w_next = next.width;
                        s_next = next.pose.scale * 1.4;
                        x_next = next.offset.x;
                    }
                    const spacingMul = resolvedTuning.wordSpacing ?? 0.7;
                    const baseGap = 0.05 * pxFontSize;
                    const halfOverI = (w_i * (s_i - 1)) / 2;
                    const halfOverNext = (w_next * (s_next - 1)) / 2;
                    const xDiff = rtl ? x_next - placement.offset.x : placement.offset.x - x_next;
                    const calcMargin = (halfOverI + halfOverNext + xDiff + baseGap) * spacingMul;
                    const minMargin = (isChaotic ? 0.08 * pxFontSize : 0.12 * pxFontSize) * spacingMul;
                    let finalMargin = Math.max(minMargin, calcMargin);

                    if (avoidOverlap) {
                        if (i + 1 < displayWords.length) {
                            const pairGap = getGlowWordPairGap(placement, placementOf(i + 1), pxFontSize, rtl ? 'rtl' : 'ltr');
                            finalMargin = Math.max(finalMargin, pairGap + baseGap);
                        }
                        const overflow = getGlowWordOverflow(placement.width, pxFontSize, placement.pose, placement.offset);
                        rowReachTop = Math.max(rowReachTop, overflow.top);
                        rowReachBottom = Math.max(rowReachBottom, overflow.bottom);
                    }
                    gapAfterPx = finalMargin;
                }

                // 复刻 2D chaotic 模式下的 alignSelf (flex-start / flex-end) 单字纵向跳脱
                const alignSelfShiftYPx = !isInterlude && isChaotic && random(6) > 0.7
                    ? (random(7) > 0.5 ? 0.28 * pxFontSize : -0.28 * pxFontSize)
                    : 0;

                return {
                    word: w,
                    origIdx: i,
                    widthPx: placement.width,
                    gapAfterPx,
                    alignSelfShiftYPx,
                    config: {
                        id: `${w.text}-${i}-${seed}`,
                        x: placement.offset.x,
                        y: placement.offset.y,
                        rotate: placement.pose.rotate,
                        scale: placement.pose.scale,
                        passedRotate: placement.pose.passedRotate,
                    } satisfies SpatialGlowWordConfig,
                };
            });

            const rows: Array<typeof itemSpecs> = [];
            let curRow: typeof itemSpecs = [];
            let curW = 0;
            for (let i = 0; i < itemSpecs.length; i += 1) {
                const it = itemSpecs[i];
                const needed = curRow.length === 0 ? it.widthPx : curW + curRow[curRow.length - 1].gapAfterPx + it.widthPx;
                if (curRow.length > 0 && needed > MAX_LINE_BOX_W_PX) {
                    rows.push(curRow);
                    curRow = [it];
                    curW = it.widthPx;
                } else {
                    curRow.push(it);
                    curW = needed;
                }
            }
            if (curRow.length > 0) rows.push(curRow);

            const baseLineBoxH = pxFontSize * GLOW_WORD_LINE_HEIGHT;
            const rowGapPx = avoidOverlap ? Math.ceil(rowReachTop + rowReachBottom) : Math.round(pxFontSize * 0.26);
            const totalHeightPx = rows.length * baseLineBoxH + Math.max(0, rows.length - 1) * rowGapPx;

            return {
                pxFontSize,
                fontSpec,
                rows,
                baseLineBoxH,
                rowGapPx,
                totalHeightPx,
            };
        };

        let built = computeForScale(1.0);
        if (avoidOverlap && built.totalHeightPx > MAX_SAFE_TOTAL_H_PX) {
            const shrink = Math.max(0.58, MAX_SAFE_TOTAL_H_PX / built.totalHeightPx);
            built = computeForScale(shrink);
        }

        const { pxFontSize, fontSpec, rows, baseLineBoxH, rowGapPx, totalHeightPx } = built;
        const descriptors: SpatialGlowWordDescriptor[] = [];

        rows.forEach((rowItems, rowIdx) => {
            const rowContentW = rowItems.reduce(
                (acc, it, idx) => acc + it.widthPx + (idx + 1 < rowItems.length ? it.gapAfterPx : 0),
                0,
            );
            let startX = -rowContentW * 0.5;
            let extraBetween = 0;

            if (rows.length > 1 || justifyContent !== 'justify-center') {
                if (justifyContent === 'justify-start') {
                    startX = -Math.min(MAX_LINE_BOX_W_PX, Math.max(rowContentW, 680)) * 0.5;
                } else if (justifyContent === 'justify-end') {
                    const boxW = Math.min(MAX_LINE_BOX_W_PX, Math.max(rowContentW, 680));
                    startX = boxW * 0.5 - rowContentW;
                } else if (justifyContent === 'justify-between' && rowItems.length > 1 && rows.length === 1) {
                    const boxW = Math.min(MAX_LINE_BOX_W_PX, rowContentW + 180);
                    startX = -boxW * 0.5;
                    extraBetween = (boxW - rowContentW) / (rowItems.length - 1);
                } else if (justifyContent === 'justify-around' && rowItems.length > 1 && rows.length === 1) {
                    const boxW = Math.min(MAX_LINE_BOX_W_PX, rowContentW + 160);
                    extraBetween = (boxW - rowContentW) / rowItems.length;
                    startX = -boxW * 0.5 + extraBetween * 0.5;
                }
            }

            const ordered = rtl ? [...rowItems].reverse() : rowItems;
            const rowCenterYPx = totalHeightPx * 0.5 - (rowIdx * (baseLineBoxH + rowGapPx) + baseLineBoxH * 0.5);

            let cursorX = startX;
            ordered.forEach((it, idxInOrdered) => {
                const centerXPx = cursorX + it.widthPx * 0.5;
                const gap = rtl
                    ? (idxInOrdered + 1 < ordered.length ? ordered[idxInOrdered + 1].gapAfterPx : 0)
                    : it.gapAfterPx;
                cursorX += it.widthPx + gap + extraBetween;

                if (descriptors.length >= MAX_GLOW_WORD_POOL_SLOTS) return;

                const linearXM = centerXPx * STAGE_PX_TO_METER;
                const theta = linearXM / STAGE_ARC_RADIUS_M;
                const arcX = Math.sin(theta) * STAGE_ARC_RADIUS_M;
                const arcZOffset = STAGE_ARC_RADIUS_M * (1 - Math.cos(theta));

                descriptors.push(buildGlowWordDescriptor({
                    key: `CLS|${seed}|${it.origIdx}|${it.word.text}`,
                    word: it.word,
                    config: it.config,
                    fontPx: pxFontSize,
                    fontSpec,
                    baseX: arcX,
                    baseY: (rowCenterYPx + it.alignSelfShiftYPx) * STAGE_PX_TO_METER,
                    baseZ: -arcZOffset * 0.45,
                    arcYaw: -theta * 0.45,
                    activeColor: resolveWordColor(it.word.text, theme.wordColors, theme.accentColor),
                    renderProfile: activeRenderProfile,
                    rasterCache,
                }));
            });
        });

        // 复刻 2D alignItems (items-start / items-center / items-end) 舞台高中低跳位，并避让底部副字幕区
        const halfSpanM = (totalHeightPx * 0.5) * STAGE_PX_TO_METER;
        let alignOffsetYM = 0;
        if (alignItems === 'items-start') {
            alignOffsetYM = Math.max(0, Math.min(0.16, 0.34 - halfSpanM));
        } else if (alignItems === 'items-end') {
            alignOffsetYM = -Math.max(0, Math.min(0.11, 0.28 - halfSpanM));
        }

        return {
            lineKey: `${seed.toFixed(4)}|${activeLine.fullText}|${lyricsFontScale.toFixed(2)}`,
            descriptors,
            alignOffsetYM,
            renderProfile: activeRenderProfile,
            isChorus: Boolean(activeLine.isChorus),
        };
    }, [activeLine, activeRenderProfile, displayWords, resolvedTuning, theme, lyricsFontScale, rasterCache]);

    // 预热下一句所有词块贴图
    useEffect(() => {
        // 预光栅化 N+1：切句帧只命中缓存，不再现场建贴图
        const next = nextLines[0] ?? upcomingLine;
        if (!showText || !next) return;
        const fontStack = resolveThemeFontStack(theme);
        const fontWeight = resolveThemeFontWeight(theme, 700);
        const rem = 16;
        const pxFontSize = Math.round(
            Math.max(2.25 * lyricsFontScale * rem, Math.min((6 * lyricsFontScale * VIRTUAL_VIEWPORT_W) / 100, 4.5 * lyricsFontScale * rem)),
        );
        const fontSpec = `${fontWeight} ${pxFontSize}px ${fontStack}`;
        const padPx = Math.max(38, Math.ceil(pxFontSize * 0.68));
        const nextWords = resolveDisplayWords(next, resolvedTuning.useLegacyLayout);

        nextWords.forEach(w => {
            rasterCache.enqueueSingleLinePrewarm({
                text: w.text,
                fontSpec,
                fontPx: pxFontSize,
                padPx,
            });
        });
    }, [showText, nextLines, upcomingLine, theme, lyricsFontScale, resolvedTuning.useLegacyLayout, rasterCache]);

    const waitingRaster = useMemo(() => {
        if (!showText || activeLine) return null;
        const fontStack = resolveThemeFontStack(theme);
        const fontPx = Math.round(28 * lyricsFontScale);
        const weight = resolveThemeFontWeight(theme, 400);
        const label = t('ui.waitingForMusic');
        const color = theme.secondaryColor || '#94a3b8';
        return rasterCache.getMultiline({
            key: `CLS_WAIT|${fontStack}|${fontPx}|${color}|${label}`,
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

    // A/B 双层等功率叠化（共享状态机，见 useLineDeckTransition.ts）
    const floatContainerRef = useRef<THREE.Group>(null);
    const deckGroupRefs = useRef<Array<THREE.Group | null>>([null, null]);
    const deckCtl = useLineDeckTransition<PreparedClassicStageData>();
    const floatClockRef = useRef(0);

    const targetStage = showText ? preparedStage : null;
    deckCtl.sync(targetStage, showText);

    const handoffNextLine = nextLines[0] ?? upcomingLine;
    const handoffAt = useMemo(
        () => (activeLine ? resolveLineHandoffTime(activeLine, handoffNextLine, getLineRenderEndTime(activeLine)) : Number.POSITIVE_INFINITY),
        [activeLine, handoffNextLine],
    );
    deckCtl.setHandoff(preparedStage?.lineKey ?? '', handoffAt);

    useFrame((state, rawDelta) => {
        const dt = Math.min(Math.max(rawDelta, 1 / 240), 0.05);
        const now = currentTime.get();
        rasterCache.pumpPrewarm(state.gl, deckCtl.prewarmBudgetMs(now));
        deckCtl.beginFrame(now, paused, showText);

        if (!paused) {
            floatClockRef.current += dt;
        }

        const mult = resolvedTuning.breathingFloatMultiplier;
        let floatYM = 0;
        let floatScale = 1;
        if (mult > 0) {
            const byInt = {
                calm: { dist: 10, dur: 8.5 },
                normal: { dist: 14, dur: 7.0 },
                chaotic: { dist: 18, dur: 5.8 },
            } as const;
            const cfg = byInt[theme.animationIntensity];
            const phase = ((floatClockRef.current % cfg.dur) / cfg.dur) * Math.PI * 2;
            const wave = Math.sin(phase);
            const yPx = (wave >= 0 ? -wave * cfg.dist : -wave * cfg.dist * 0.45) * mult;
            floatYM = -yPx * STAGE_PX_TO_METER;
            // 对齐 2D 关键帧：上浮 +1% / 下沉 -0.5%
            floatScale = 1 + (wave >= 0 ? wave * 0.01 : wave * 0.005) * mult;
        }

        if (floatContainerRef.current) {
            floatContainerRef.current.position.set(0, STAGE_CENTER_Y + floatYM, STAGE_Z);
            floatContainerRef.current.scale.setScalar(floatScale);
        }

        for (const deckIdx of [0, 1] as const) {
            const deckGrp = deckGroupRefs.current[deckIdx];
            if (!deckGrp) continue;
            const stageData = deckCtl.decks[deckIdx].stageData;
            const visible = deckCtl.step(deckIdx, dt);
            if (!visible || !stageData) {
                deckGrp.visible = false;
                continue;
            }
            deckGrp.visible = true;
            deckGrp.position.set(0, stageData.alignOffsetYM, deckCtl.pose.z);
            deckGrp.scale.setScalar(deckCtl.pose.scale);
        }
    });

    const deck0Stage = deckCtl.decks[0].mode !== 'idle' ? deckCtl.decks[0].stageData : null;
    const deck1Stage = deckCtl.decks[1].mode !== 'idle' ? deckCtl.decks[1].stageData : null;

    return (
        <group>
            <group ref={floatContainerRef} position={[0, STAGE_CENTER_Y, STAGE_Z]}>
                {([0, 1] as const).map(deckIdx => {
                    const deckStage = deckIdx === 0 ? deck0Stage : deck1Stage;
                    const deckMode = deckCtl.decks[deckIdx].mode;
                    const opRef = deckCtl.opacity[deckIdx];
                    const blurRef = deckCtl.blur[deckIdx];

                    return (
                        <group
                            key={`classic-deck-${deckIdx}`}
                            ref={el => { deckGroupRefs.current[deckIdx] = el; }}
                            visible={false}
                        >
                            <SpatialGlowWordPool3D
                                items={deckStage ? deckStage.descriptors : []}
                                pxToMeter={STAGE_PX_TO_METER}
                                enableWordRotation={resolvedTuning.enableWordRotation}
                                enable3DFlip={resolvedTuning.enableWordRotation}
                                zWaitingOffsetM={-0.17}
                                zActiveOffsetM={0.085}
                                currentTime={currentTime}
                                theme={theme}
                                baseColor={theme.primaryColor || '#f8fafc'}
                                renderProfile={deckStage?.renderProfile ?? null}
                                isChorus={deckStage?.isChorus}
                                rippleTexture={rippleTexture}
                                lineOpacityRef={opRef}
                                lineBlurPxRef={blurRef}
                                forceExiting={deckMode === 'exiting'}
                            />
                        </group>
                    );
                })}
            </group>

            {showText && !activeLine && !deck0Stage && !deck1Stage && waitingRaster && (
                <mesh
                    position={[0, STAGE_CENTER_Y, STAGE_Z]}
                    scale={[
                        waitingRaster.paddedWidthPx * STAGE_PX_TO_METER,
                        waitingRaster.paddedHeightPx * STAGE_PX_TO_METER,
                        1,
                    ]}
                    raycast={() => null}
                >
                    <planeGeometry args={[1, 1]} />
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
                currentTime={currentTime}
                anchor={SUBTITLE_ANCHOR}
            />
        </group>
    );
};
