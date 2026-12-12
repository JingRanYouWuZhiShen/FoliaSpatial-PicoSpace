import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { useTranslation } from 'react-i18next';
import { layoutWithLines, prepareWithSegments } from '@chenglou/pretext';
import * as THREE from 'three';
import {
    DEFAULT_TILT_TUNING,
    type Line,
    type Theme,
    type TiltColorScheme,
    type TiltTuning,
} from '../types';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import { useVisualizerRuntime } from '../components/visualizer/runtime';
import { buildWordGraphemeTimings } from '../utils/lyrics/graphemeTiming';
import { getLineRenderEndTime } from '../utils/lyrics/renderHints';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../utils/fontStacks';
import { SentenceLayout } from '../utils/lyrics/sentenceLayout';
import {
    STAGE_PX_TO_METER,
    SpatialTextRasterCache,
    createSpatialTextMaterial,
    measureCanvasTextWidth,
    type SpatialSingleLineRaster,
    type SpatialTextMaterialUniforms,
} from './spatialLyricRaster';
import { SpatialSubtitleOverlay3D } from './SpatialSubtitleOverlay3D';
import {
    LINE_ENTRY_PUSH_M,
    LINE_EXIT_PUSH_M,
    LINE_SOFT_EXIT_SEC,
    equalPowerOut,
    resolveLineHandoffTime,
} from './useLineDeckTransition';

// src/spatial/SpatialTiltStage.tsx
// 「倾诉 (tilt)」原味 3D 舞台（A/B 双层字牌对象池 + 0.45s 向上漂浮消散离场 + 逐字入场柔焦与脉冲柔光 + 空闲帧预热）：
// - A/B 双层各 84 枚预分配 3D 字牌，彻底消除切句或句尾到达 `lineEnd` 时整句在 1 帧内突兀瞬断消失的问题，
//   完整复刻 2D `exit: { opacity: 0, y: -16, scale: 0.95 }` 的 0.45s 向上轻盈漂浮柔焦消散；
// - 解锁逐字入场光学对焦 (`uBlurPx: 4.5 -> 0`) 与发声脉冲柔光 (`uGlowStrength` + 0.25 余晖) 及斜体强调段 +10cm 亲密前跃呼吸。

const STAGE_Z = -2.35;
const TILT_Z_OFFSET = 0.10;
const PULSE_Z_MAX = 0.04;
const STAGE_CENTER_Y = 0.24;
const SUBTITLE_ANCHOR = { position: [0, -0.10, -2.18] as [number, number, number] };
const VIRTUAL_VIEWPORT_W = 1200;
const AVAILABLE_WIDTH_PX = VIRTUAL_VIEWPORT_W * 0.85;
const REM_PX = 16;
const RESPLIT_THRESHOLD = 1.6;
const SCALE_FLOOR_NORMAL = 0.55;
const SCALE_FLOOR_TILT = 0.5;
const CHAR_REF_LENGTH = 20;
const LOG_OFFSET = 4;
const LINE_THRESHOLDS = [0.45, 1.05, 1.7];
const MAX_TILT_CHAR_SLOTS = 84;
const CHAR_SLOT_INDICES = Array.from({ length: MAX_TILT_CHAR_SLOTS }, (_, i) => i);
const DECK_INDICES = [0, 1] as const;
const EXIT_DURATION_SEC = 0.45;

const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

interface TiltSegment {
    text: string;
    isTilt: boolean;
    isShortLastLine: boolean;
    charOffset: number;
}

interface TiltLayout {
    segments: TiltSegment[];
    scaleMultiplier: number;
}

interface CharTiming {
    charIndex: number;
    startTime: number;
    endTime: number;
}

const seededRandom = (seed: number, offset: number): number => {
    const x = Math.sin(seed * 1000 + offset) * 10000;
    return x - Math.floor(x);
};

const determineLineCount = (charCount: number, seed: number, splitProbability: number): number => {
    const normalized = Math.log(charCount + LOG_OFFSET) / Math.log(CHAR_REF_LENGTH + LOG_OFFSET);
    const jitter = seededRandom(seed, 1) * 0.6 + 0.7;
    const score = normalized * jitter * splitProbability;
    if (score < LINE_THRESHOLDS[0]) return 1;
    if (score < LINE_THRESHOLDS[1]) return 2;
    if (score < LINE_THRESHOLDS[2]) return 3;
    return 4;
};

const measureAtSize = (text: string, pxSize: number, fontSpec: string): number => {
    if (!text) return 0;
    const prepared = prepareWithSegments(text, fontSpec);
    const layout = layoutWithLines(prepared, 99999, pxSize * 1.4);
    return layout.lines[0]?.width ?? text.length * pxSize * 0.6;
};

const findSegmentWordRange = (
    charOffset: number,
    segmentText: string,
    fullText: string,
    words: Array<{ text: string; startTime: number; endTime: number }>,
): { startWordIndex: number; endWordIndex: number } => {
    const segmentStart = charOffset;
    if (segmentStart < 0 || segmentStart >= fullText.length) {
        return { startWordIndex: 0, endWordIndex: words.length };
    }
    const segmentEnd = segmentStart + segmentText.length;
    let fullTextPos = 0;
    let startWordIndex = 0;
    let endWordIndex = words.length;

    for (let wi = 0; wi < words.length; wi += 1) {
        const wordText = words[wi].text;
        const wordFullStart = fullText.indexOf(wordText, fullTextPos);
        if (wordFullStart === -1) {
            fullTextPos += wordText.length;
            continue;
        }
        const wordFullEnd = wordFullStart + wordText.length;
        if (wordFullStart <= segmentStart && wordFullEnd > segmentStart) {
            startWordIndex = wi;
        }
        if (wordFullStart < segmentEnd && wordFullEnd >= segmentEnd) {
            endWordIndex = wi + 1;
            break;
        }
        fullTextPos = wordFullEnd;
    }

    return { startWordIndex, endWordIndex };
};

const buildCharTimings = (
    charOffset: number,
    segmentText: string,
    segmentStartTime: number,
    segmentEndTime: number,
    activeLine: Line | null,
): CharTiming[] => {
    const graphemes = [...GRAPHEME_SEGMENTER.segment(segmentText)];
    if (!activeLine || graphemes.length === 0) return [];

    const nonSpaceGraphemes = graphemes.filter(g => !/^\s+$/.test(g.segment));
    if (nonSpaceGraphemes.length === 0) return [];

    const totalDuration = Math.max(segmentEndTime - segmentStartTime, 0.3);
    const { startWordIndex, endWordIndex } = findSegmentWordRange(
        charOffset,
        segmentText,
        activeLine.fullText,
        activeLine.words,
    );
    const segmentWords = activeLine.words.slice(startWordIndex, endWordIndex);

    let currentCharIndex = 0;
    const timings: CharTiming[] = [];

    if (segmentWords.length > 0) {
        for (const word of segmentWords) {
            if (word.syllables?.length) {
                const wordTimings = buildWordGraphemeTimings(word).filter(timing => !/^\s+$/.test(timing.char));
                for (const timing of wordTimings) {
                    if (currentCharIndex >= nonSpaceGraphemes.length) break;
                    timings.push({
                        charIndex: currentCharIndex,
                        startTime: timing.startTime,
                        endTime: timing.endTime,
                    });
                    currentCharIndex += 1;
                }
                continue;
            }

            const wordGraphemes = [...GRAPHEME_SEGMENTER.segment(word.text)];
            const wordNonSpaceCount = wordGraphemes.filter(g => !/^\s+$/.test(g.segment)).length;
            if (wordNonSpaceCount === 0) continue;

            const wordDuration = Math.max(word.endTime - word.startTime, 0.05);
            const charDuration = wordDuration / wordNonSpaceCount;
            let nonSpaceCi = 0;

            for (const grapheme of wordGraphemes) {
                if (currentCharIndex >= nonSpaceGraphemes.length) break;
                if (/^\s+$/.test(grapheme.segment)) continue;
                timings.push({
                    charIndex: currentCharIndex,
                    startTime: word.startTime + nonSpaceCi * charDuration,
                    endTime: word.startTime + (nonSpaceCi + 1) * charDuration,
                });
                currentCharIndex += 1;
                nonSpaceCi += 1;
            }
        }
    }

    if (timings.length === 0 || timings.length !== nonSpaceGraphemes.length) {
        const avgCharDuration = totalDuration / nonSpaceGraphemes.length;
        timings.length = 0;
        currentCharIndex = 0;
        for (let i = 0; i < graphemes.length; i += 1) {
            if (/^\s+$/.test(graphemes[i].segment)) continue;
            timings.push({
                charIndex: currentCharIndex,
                startTime: segmentStartTime + currentCharIndex * avgCharDuration,
                endTime: segmentStartTime + (currentCharIndex + 1) * avgCharDuration,
            });
            currentCharIndex += 1;
        }
    }

    return timings;
};

const getCharPulseIntensity = (now: number, charTiming: CharTiming): number => {
    const { startTime, endTime } = charTiming;
    const rawDuration = Math.max(endTime - startTime, 0.05);
    const duration = Math.min(Math.max(rawDuration, 0.2), 0.9);
    const elapsed = now - startTime;

    if (elapsed < 0) return 0;
    if (elapsed <= duration) {
        return Math.sin((elapsed / duration) * Math.PI);
    }

    const afterElapsed = elapsed - duration;
    const afterglowRamp = duration * 1.2;
    if (afterElapsed >= afterglowRamp) return 0.25;
    return 0.25 * (afterElapsed / afterglowRamp);
};

const buildTiltLayout = (
    fullText: string,
    lineSeed: number,
    tuning: TiltTuning,
    theme: Theme,
    fontScale: number,
): TiltLayout => {
    const fontStack = resolveThemeFontStack(theme);
    const measureMaxPx = Math.max(VIRTUAL_VIEWPORT_W * 0.06875, 5.625 * REM_PX * fontScale);
    const normalFontSpec = `${resolveThemeFontWeight(theme, 400)} ${measureMaxPx}px ${fontStack}`;
    const tiltFontSpec = `italic ${resolveThemeFontWeight(theme, 300)} ${measureMaxPx}px ${fontStack}`;

    const charCount = fullText.trim().length;
    const isEllipsisOnly = /^[\s.…·。]+$/.test(fullText.trim());
    let mergedSegments: string[];

    if (isEllipsisOnly) {
        mergedSegments = [fullText];
    } else {
        const numLines = determineLineCount(charCount, lineSeed, tuning.splitProbability);
        const layoutUnits = SentenceLayout.splitIntoSentences(fullText, numLines, lineSeed);
        mergedSegments = layoutUnits.map(u => u.text);
    }

    const candidates: number[] = [];
    mergedSegments.forEach((_, i) => {
        if (seededRandom(lineSeed, 100 + i) < tuning.tiltStyleProbability) {
            candidates.push(i);
        }
    });

    let finalTiltIndex = -1;
    if (candidates.length > 0) {
        finalTiltIndex = candidates[Math.floor(seededRandom(lineSeed, 200) * candidates.length)];
    }

    let offsetAccum = 0;
    const segments: TiltSegment[] = mergedSegments.map((text, i) => {
        const trimmed = text.trimStart().trimEnd();
        const leadingSpaces = text.length - text.trimStart().length;
        const seg: TiltSegment = {
            text: trimmed,
            isTilt: i === finalTiltIndex,
            isShortLastLine: false,
            charOffset: offsetAccum + leadingSpaces,
        };
        offsetAccum += text.length;
        return seg;
    });

    const markShortLastLine = (segs: TiltSegment[]): TiltSegment[] => {
        if (segs.length < 2) return segs;
        const last = segs[segs.length - 1];
        if (last.isTilt || last.text.trim().length > 2) return segs;
        const prev = segs[segs.length - 2];
        if (last.text.trim().length * 2 <= prev.text.length) {
            segs[segs.length - 1] = { ...last, isShortLastLine: true };
        }
        return segs;
    };

    let scaleMultiplier = 1;
    const widestTilt = segments
        .filter(s => s.isTilt)
        .map(s => measureAtSize(s.text, measureMaxPx, tiltFontSpec) * 1.12)
        .sort((a, b) => b - a)[0] ?? 0;
    const widestNormal = segments
        .filter(s => !s.isTilt)
        .map(s => measureAtSize(s.text, measureMaxPx, normalFontSpec) * 1.06)
        .sort((a, b) => b - a)[0] ?? 0;

    const tiltOverflow = widestTilt / AVAILABLE_WIDTH_PX;
    const normalOverflow = widestNormal / AVAILABLE_WIDTH_PX;
    const maxOverflow = Math.max(tiltOverflow, normalOverflow);

    if (maxOverflow > 1) {
        if (maxOverflow >= RESPLIT_THRESHOLD) {
            const targetWidth = AVAILABLE_WIDTH_PX * (RESPLIT_THRESHOLD - 0.15);
            const totalEstWidth = measureAtSize(fullText, measureMaxPx, normalFontSpec);
            const extraSplitsNeeded = Math.min(4, Math.max(segments.length + 1, Math.ceil(totalEstWidth / targetWidth)));
            if (extraSplitsNeeded > segments.length) {
                const reSplitUnits = SentenceLayout.splitIntoSentences(fullText, extraSplitsNeeded, lineSeed);
                let reSplitOffset = 0;
                const newSegments: TiltSegment[] = reSplitUnits.map(u => {
                    const trimmed = u.text.trimStart().trimEnd();
                    const leadingSpaces = u.text.length - u.text.trimStart().length;
                    const seg: TiltSegment = {
                        text: trimmed,
                        isTilt: false,
                        isShortLastLine: false,
                        charOffset: reSplitOffset + leadingSpaces,
                    };
                    reSplitOffset += u.text.length;
                    return seg;
                });
                if (newSegments.length > 0 && seededRandom(lineSeed, 300) < tuning.tiltStyleProbability) {
                    const picked = Math.floor(seededRandom(lineSeed, 301) * newSegments.length);
                    newSegments[picked].isTilt = true;
                }

                const postTilt = newSegments.find(s => s.isTilt);
                const postNormalW = newSegments
                    .filter(s => !s.isTilt)
                    .map(s => measureAtSize(s.text, measureMaxPx, normalFontSpec) * 1.06)
                    .sort((a, b) => b - a)[0] ?? 0;

                let postScale = 1;
                if (postTilt) {
                    const w = measureAtSize(postTilt.text, measureMaxPx, tiltFontSpec) * 1.12;
                    if (w > AVAILABLE_WIDTH_PX) postScale = Math.max(SCALE_FLOOR_TILT, AVAILABLE_WIDTH_PX / w);
                } else if (postNormalW > AVAILABLE_WIDTH_PX) {
                    postScale = Math.max(SCALE_FLOOR_NORMAL, AVAILABLE_WIDTH_PX / postNormalW);
                }
                return { segments: markShortLastLine(newSegments), scaleMultiplier: postScale };
            }
        }

        if (tiltOverflow >= normalOverflow && widestTilt > 0) {
            scaleMultiplier = Math.max(SCALE_FLOOR_TILT, AVAILABLE_WIDTH_PX / widestTilt);
        } else if (widestNormal > 0) {
            scaleMultiplier = Math.max(SCALE_FLOOR_NORMAL, AVAILABLE_WIDTH_PX / widestNormal);
        }
    }

    return { segments: markShortLastLine(segments), scaleMultiplier };
};

const resolveTiltColors = (theme: Theme, scheme: TiltColorScheme = 'default') => {
    const primary = theme.primaryColor || '#f8fafc';
    const accent = theme.accentColor || primary;
    switch (scheme) {
        case 'swap':
            return { normal: accent, tilt: primary };
        case 'accentAll':
            return { normal: accent, tilt: accent };
        case 'primaryAll':
            return { normal: primary, tilt: primary };
        default:
            return { normal: primary, tilt: accent };
    }
};

const easeCubicOut = (t: number): number => {
    const c = Math.min(1, Math.max(0, t));
    return 1 - Math.pow(1 - c, 3);
};

interface FlatTiltCharSlot {
    segIndex: number;
    visualIndex: number;
    timing: CharTiming | null;
    raster: SpatialSingleLineRaster;
    centerXPx: number;
    yStaggerDir: number;
}

interface PreparedTiltSegment {
    segment: TiltSegment;
    startTime: number;
    endTime: number;
    fontPx: number;
    yOffsetPx: number;
    rowCenterYPx: number;
    colorObj: THREE.Color;
}

interface PreparedTiltLineData {
    lineKey: string;
    lineStartTime: number;
    lineEndTime: number;
    segments: PreparedTiltSegment[];
    flatChars: FlatTiltCharSlot[];
}

interface TiltDeckRuntime {
    mode: 'idle' | 'active' | 'exiting';
    data: PreparedTiltLineData | null;
    revealTimes: Array<number | null>;
    exitAge: number;
    exitDur: number;
    exitSoft: boolean;
    hasVisibleChars: boolean;
}

const createEmptyTiltDeck = (): TiltDeckRuntime => ({
    mode: 'idle',
    data: null,
    revealTimes: [],
    exitAge: 0,
    exitDur: EXIT_DURATION_SEC,
    exitSoft: false,
    hasVisibleChars: false,
});

export interface SpatialTiltStageProps {
    visualizerProps: VisualizerSharedProps;
}

export const SpatialTiltStage: React.FC<SpatialTiltStageProps> = ({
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
        tiltTuning = DEFAULT_TILT_TUNING,
        paused = false,
    } = visualizerProps;

    const { t } = useTranslation();

    const {
        activeLine,
        recentCompletedLine,
        nextLines,
    } = useVisualizerRuntime({
        currentTime,
        currentLineIndex,
        lines,
        getLineEndTime: getLineRenderEndTime,
    });

    const rasterCache = useMemo(() => new SpatialTextRasterCache(280), []);
    const sharedPlaneGeom = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
    const deckMaterials = useMemo(
        () => DECK_INDICES.map(() => CHAR_SLOT_INDICES.map(() => createSpatialTextMaterial())),
        [],
    );

    useEffect(() => () => {
        rasterCache.disposeAll();
        sharedPlaneGeom.dispose();
        deckMaterials.forEach(list => list.forEach(m => m.dispose()));
    }, [rasterCache, sharedPlaneGeom, deckMaterials]);

    const preparedLine = useMemo<PreparedTiltLineData | null>(() => {
        if (!activeLine?.fullText) {
            return null;
        }
        const layout = buildTiltLayout(
            activeLine.fullText,
            activeLine.startTime,
            tiltTuning,
            theme,
            lyricsFontScale,
        );

        const fontStack = resolveThemeFontStack(theme);
        const colors = resolveTiltColors(theme, tiltTuning?.colorScheme);
        const baseFontScale = lyricsFontScale * layout.scaleMultiplier;

        const segMeta = layout.segments.map(seg => {
            const { startWordIndex, endWordIndex } = findSegmentWordRange(
                seg.charOffset,
                seg.text,
                activeLine.fullText,
                activeLine.words,
            );
            const segWords = activeLine.words.slice(startWordIndex, endWordIndex);
            const start = segWords.length > 0 ? segWords[0].startTime : activeLine.startTime;
            const end = segWords.length > 0 ? segWords[segWords.length - 1].endTime : getLineRenderEndTime(activeLine);

            const shortLastBoost = seg.isShortLastLine ? 1.18 : 1;
            const fontPx = Math.round(
                Math.min(
                    VIRTUAL_VIEWPORT_W * 0.06875 * baseFontScale * shortLastBoost,
                    5.625 * REM_PX * baseFontScale * shortLastBoost,
                ),
            );
            const rowHeightPx = Math.round(fontPx * (seg.isTilt ? 1.28 : 1.35));
            return { seg, start, end, fontPx, rowHeightPx };
        });

        const gapYPx = 16;
        const totalHeightPx = segMeta.reduce((acc, m, idx) => acc + m.rowHeightPx + (idx > 0 ? gapYPx : 0), 0);
        let cursorTopPx = -totalHeightPx * 0.5;

        const builtSegments: PreparedTiltSegment[] = [];
        const builtChars: FlatTiltCharSlot[] = [];

        segMeta.forEach(({ seg, start, end, fontPx, rowHeightPx }, segIndex) => {
            const rowCenterYPx = -(cursorTopPx + rowHeightPx * 0.5);
            cursorTopPx += rowHeightPx + gapYPx;

            const weight = resolveThemeFontWeight(theme, seg.isTilt ? 300 : 400);
            const fontSpec = seg.isTilt
                ? `italic ${weight} ${fontPx}px ${fontStack}`
                : `${weight} ${fontPx}px ${fontStack}`;
            const letterSpacingPx = fontPx * (seg.isTilt ? 0.15 : 0.08);
            const spaceAdvancePx = fontPx * (seg.isTilt ? 0.35 : 0.25);
            const padPx = Math.max(28, Math.ceil(fontPx * 0.52));

            const graphemes = [...GRAPHEME_SEGMENTER.segment(seg.text)];
            const timings = buildCharTimings(seg.charOffset, seg.text, start, end, activeLine);

            const tempRow: Array<{
                isSpace: boolean;
                visualIndex: number;
                timing: CharTiming | null;
                raster: SpatialSingleLineRaster | null;
                advancePx: number;
                yStaggerDir: number;
            }> = [];

            let vIdx = 0;
            let totalWidthPx = 0;
            for (let i = 0; i < graphemes.length; i += 1) {
                const ch = graphemes[i].segment;
                const isSpace = /^\s+$/.test(ch);
                if (isSpace) {
                    const adv = spaceAdvancePx + (i + 1 < graphemes.length ? letterSpacingPx : 0);
                    tempRow.push({
                        isSpace: true,
                        visualIndex: vIdx,
                        timing: null,
                        raster: null,
                        advancePx: adv,
                        yStaggerDir: 0,
                    });
                    totalWidthPx += adv;
                } else {
                    const ci = vIdx;
                    const yStaggerDir = ci % 2 === 0 ? -1 : 1;
                    vIdx += 1;
                    const raster = rasterCache.getSingleLine({
                        text: ch,
                        fontSpec,
                        fontPx,
                        padPx,
                    });
                    const glyphW = measureCanvasTextWidth(ch, fontSpec, 0);
                    const adv = glyphW + (i + 1 < graphemes.length ? letterSpacingPx : 0);
                    tempRow.push({
                        isSpace: false,
                        visualIndex: ci,
                        timing: timings[ci] ?? null,
                        raster,
                        advancePx: adv,
                        yStaggerDir,
                    });
                    totalWidthPx += adv;
                }
            }

            let penX = -totalWidthPx * 0.5;
            for (const item of tempRow) {
                const centerXPx = penX + item.advancePx * 0.5;
                penX += item.advancePx;
                if (!item.isSpace && item.raster && builtChars.length < MAX_TILT_CHAR_SLOTS) {
                    builtChars.push({
                        segIndex,
                        visualIndex: item.visualIndex,
                        timing: item.timing,
                        raster: item.raster,
                        centerXPx,
                        yStaggerDir: item.yStaggerDir,
                    });
                }
            }

            builtSegments.push({
                segment: seg,
                startTime: start,
                endTime: end,
                fontPx,
                yOffsetPx: fontPx / 6,
                rowCenterYPx,
                colorObj: new THREE.Color(seg.isTilt ? colors.tilt : colors.normal),
            });
        });

        return {
            lineKey: `${activeLine.startTime.toFixed(4)}|${activeLine.fullText}|${lyricsFontScale.toFixed(2)}`,
            lineStartTime: activeLine.startTime,
            lineEndTime: getLineRenderEndTime(activeLine),
            segments: builtSegments,
            flatChars: builtChars,
        };
    }, [activeLine, tiltTuning, theme, lyricsFontScale, rasterCache]);

    // 预热下一句字素贴图，使切句帧 100% 命中显存缓存
    useEffect(() => {
        const next = nextLines[0];
        if (!showText || !next?.fullText) return;
        const layout = buildTiltLayout(next.fullText, next.startTime, tiltTuning, theme, lyricsFontScale);
        const fontStack = resolveThemeFontStack(theme);
        const baseFontScale = lyricsFontScale * layout.scaleMultiplier;

        layout.segments.forEach(seg => {
            const shortLastBoost = seg.isShortLastLine ? 1.18 : 1;
            const fontPx = Math.round(
                Math.min(
                    VIRTUAL_VIEWPORT_W * 0.06875 * baseFontScale * shortLastBoost,
                    5.625 * REM_PX * baseFontScale * shortLastBoost,
                ),
            );
            const weight = resolveThemeFontWeight(theme, seg.isTilt ? 300 : 400);
            const fontSpec = seg.isTilt
                ? `italic ${weight} ${fontPx}px ${fontStack}`
                : `${weight} ${fontPx}px ${fontStack}`;
            const padPx = Math.max(28, Math.ceil(fontPx * 0.52));

            for (const g of GRAPHEME_SEGMENTER.segment(seg.text)) {
                if (/^\s+$/.test(g.segment)) continue;
                rasterCache.enqueueSingleLinePrewarm({
                    text: g.segment,
                    fontSpec,
                    fontPx,
                    padPx,
                });
            }
        });
    }, [showText, nextLines, tiltTuning, theme, lyricsFontScale, rasterCache]);

    const waitingRaster = useMemo(() => {
        if (!showText || activeLine) return null;
        const fontStack = resolveThemeFontStack(theme);
        const fontPx = Math.round(26 * lyricsFontScale);
        const weight = resolveThemeFontWeight(theme, 400);
        const label = t('ui.waitingForMusic');
        const color = theme.secondaryColor || '#94a3b8';
        return rasterCache.getMultiline({
            key: `TILT_WAIT|${fontStack}|${fontPx}|${color}|${label}`,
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

    const deckMeshRefs = useRef<Array<Array<THREE.Mesh | null>>>([
        CHAR_SLOT_INDICES.map(() => null),
        CHAR_SLOT_INDICES.map(() => null),
    ]);
    const decksRef = useRef<[TiltDeckRuntime, TiltDeckRuntime]>([
        createEmptyTiltDeck(),
        createEmptyTiltDeck(),
    ]);
    const activeDeckIdxRef = useRef<0 | 1>(0);
    const prevTimeRef = useRef<number | null>(null);
    const floatClockRef = useRef(0);
    const waitingMeshRef = useRef<THREE.Mesh>(null);
    const whiteColorObj = useMemo(() => new THREE.Color('#ffffff'), []);

    // 提前接力：下一句已知且衔接时，当前句在行末前 0.12s 起退场
    const handoffNextLine = nextLines[0];
    const handoffAt = useMemo(
        () => (activeLine ? resolveLineHandoffTime(activeLine, handoffNextLine, getLineRenderEndTime(activeLine)) : Number.POSITIVE_INFINITY),
        [activeLine, handoffNextLine],
    );
    const handoffKeyRef = useRef('');
    const handoffAtRef = useRef(Number.POSITIVE_INFINITY);
    handoffKeyRef.current = preparedLine?.lineKey ?? '';
    handoffAtRef.current = handoffAt;

    // 同步新歌词行至活跃层，并将正在显示的上一句转入 0.45s 向上漂浮消散离场层
    useEffect(() => {
        const decks = decksRef.current;
        const curIdx = activeDeckIdxRef.current;
        const curDeck = decks[curIdx];
        const targetData = showText ? preparedLine : null;
        const nextKey = targetData?.lineKey ?? '';
        const curKey = curDeck.mode === 'active' ? (curDeck.data?.lineKey ?? '') : '';

        if (nextKey === curKey) return;
        // 该句已在（自然/提前）退场中，不再重写回另一层
        if (curDeck.mode === 'exiting' && nextKey !== '' && curDeck.data?.lineKey === nextKey) return;

        let writeIdx: 0 | 1 = curIdx;
        if (curDeck.mode === 'active' && curDeck.data && curDeck.hasVisibleChars) {
            curDeck.mode = 'exiting';
            curDeck.exitAge = 0;
            curDeck.exitSoft = !showText;
            curDeck.exitDur = curDeck.exitSoft ? LINE_SOFT_EXIT_SEC : EXIT_DURATION_SEC;
            writeIdx = (1 - curIdx) as 0 | 1;
            activeDeckIdxRef.current = writeIdx;
        } else if (curDeck.mode === 'exiting') {
            // 当前层正在退场（行末已到或提前接力），新句写入另一层，保留其淡出
            writeIdx = (1 - curIdx) as 0 | 1;
            activeDeckIdxRef.current = writeIdx;
        }

        const nextDeck = decks[writeIdx];
        nextDeck.exitSoft = false;
        nextDeck.exitDur = EXIT_DURATION_SEC;
        if (targetData) {
            nextDeck.mode = 'active';
            nextDeck.data = targetData;
            nextDeck.revealTimes = targetData.segments.map(() => null);
            nextDeck.exitAge = 0;
            nextDeck.hasVisibleChars = false;
        } else {
            nextDeck.mode = 'idle';
            nextDeck.data = null;
            nextDeck.revealTimes = [];
            nextDeck.exitAge = 0;
            nextDeck.hasVisibleChars = false;
        }
    }, [showText, preparedLine]);

    useFrame((state, rawDelta) => {
        rasterCache.pumpPrewarm(state.gl, 1.35);

        const dt = Math.min(Math.max(rawDelta, 1 / 240), 0.05);
        const now = currentTime.get();
        const isSeekJump = prevTimeRef.current !== null && Math.abs(now - prevTimeRef.current) > 1.35;
        prevTimeRef.current = now;

        if (!paused) {
            floatClockRef.current += dt;
        }
        const tiltBreathY = Math.sin(floatClockRef.current * 1.15) * 0.008;

        let anyVisible = false;

        for (const deckIdx of DECK_INDICES) {
            const deck = decksRef.current[deckIdx];
            const meshList = deckMeshRefs.current[deckIdx];
            const matList = deckMaterials[deckIdx];

            if (isSeekJump && deck.mode === 'exiting') {
                deck.mode = 'idle';
                deck.data = null;
            }

            // 当前句自然播过 lineEndTime 时，自动平滑转入 0.45s 向上漂浮消散态（不再 1 帧瞬断消失）
            if (deck.mode === 'active' && deck.data && now > deck.data.lineEndTime) {
                if (deck.hasVisibleChars) {
                    deck.mode = 'exiting';
                    deck.exitAge = 0;
                    deck.exitSoft = false;
                    deck.exitDur = EXIT_DURATION_SEC;
                } else {
                    deck.mode = 'idle';
                }
            } else if (
                deck.mode === 'active' && deck.data && deck.hasVisibleChars && !isSeekJump && !paused && showText
                && deckIdx === activeDeckIdxRef.current
                && deck.data.lineKey === handoffKeyRef.current
                && now >= handoffAtRef.current
            ) {
                // 提前 0.12s 起退场与下一句接力
                deck.mode = 'exiting';
                deck.exitAge = 0;
                deck.exitSoft = false;
                deck.exitDur = EXIT_DURATION_SEC;
            }

            if ((!showText && deck.mode !== 'exiting') || deck.mode === 'idle' || !deck.data || deck.data.flatChars.length === 0) {
                for (let i = 0; i < MAX_TILT_CHAR_SLOTS; i += 1) {
                    const m = meshList[i];
                    if (m) m.visible = false;
                }
                continue;
            }

            const { segments, flatChars, lineStartTime } = deck.data;
            let exitProgress = 0;
            let exitOpacityMul = 1;
            if (deck.mode === 'exiting') {
                deck.exitAge += dt;
                const exitLinear = Math.min(1, deck.exitAge / deck.exitDur);
                exitProgress = easeCubicOut(deck.exitAge / deck.exitDur);
                exitOpacityMul = equalPowerOut(exitLinear);
                if (deck.exitAge >= deck.exitDur || exitProgress >= 0.996) {
                    deck.mode = 'idle';
                    deck.data = null;
                    deck.hasVisibleChars = false;
                    for (let i = 0; i < MAX_TILT_CHAR_SLOTS; i += 1) {
                        const m = meshList[i];
                        if (m) m.visible = false;
                    }
                    continue;
                }
            } else {
                // 更新各分段揭示时间戳（仅在向前拖动进度条回退到分段开始前时才重置）
                const beforeLine = now < lineStartTime - 0.12;
                for (let si = 0; si < segments.length; si += 1) {
                    if (!beforeLine && now >= segments[si].startTime - 0.25) {
                        if (deck.revealTimes[si] == null) {
                            deck.revealTimes[si] = now;
                        }
                    } else if (beforeLine || now < segments[si].startTime - 0.35) {
                        deck.revealTimes[si] = null;
                    }
                }
            }

            let deckVisibleCount = 0;
            const charCount = flatChars.length;
            // 隐藏歌词的退场仅淡出：不上浮 / 微缩 / 模糊 / 后撤
            const motionExit = deck.exitSoft ? 0 : exitProgress;

            for (let i = 0; i < MAX_TILT_CHAR_SLOTS; i += 1) {
                const mesh = meshList[i];
                if (!mesh) continue;
                if (i >= charCount) {
                    mesh.visible = false;
                    continue;
                }

                const chSlot = flatChars[i];
                const segData = segments[chSlot.segIndex];
                const revealedAt = deck.revealTimes[chSlot.segIndex];
                if (!segData || revealedAt == null) {
                    mesh.visible = false;
                    continue;
                }

                const isTilt = segData.segment.isTilt;
                const segElapsed = Math.max(0, now - revealedAt);
                const segDur = isTilt ? 0.6 : 0.55;
                const segEase = deck.mode === 'exiting' ? 1 : easeCubicOut(segElapsed / segDur);
                const delayStep = isTilt ? 0.05 : 0.04;
                const charElapsed = segElapsed - chSlot.visualIndex * delayStep;

                if (charElapsed <= 0 && deck.mode !== 'exiting') {
                    mesh.visible = false;
                    continue;
                }

                const charReveal = charElapsed <= 0 ? 0 : easeCubicOut(charElapsed / 0.5);
                const charOpacity = segEase * charReveal * exitOpacityMul;
                if (charOpacity <= 0.004) {
                    mesh.visible = false;
                    continue;
                }

                deckVisibleCount += 1;
                anyVisible = true;

                // 复刻 2D 入场上滑 (24px/20px -> 0) 与 0.45s 离场向上漂浮 (-16px/-12px) 及微缩 (0.95)
                const entrySlidePx = (isTilt ? 24 : 20) * (1 - segEase);
                const exitLiftPx = (isTilt ? 18 : 13) * motionExit;
                const exitShrink = isTilt ? (1 - 0.05 * motionExit) : (1 - 0.025 * motionExit);
                const segScale = (isTilt ? 0.92 + 0.08 * segEase : 1) * exitShrink;
                const segZ = STAGE_Z + (isTilt ? TILT_Z_OFFSET : 0)
                    + LINE_ENTRY_PUSH_M * (1 - segEase)
                    + LINE_EXIT_PUSH_M * motionExit;

                const pulse = chSlot.timing ? getCharPulseIntensity(now, chSlot.timing) : 0;
                const pulseMult = isTilt ? 0.18 : 0.15;
                const totalScale = segScale * (1 + pulse * pulseMult * (1 - exitProgress * 0.6));

                const cssStaggerY = isTilt
                    ? chSlot.yStaggerDir * segData.yOffsetPx * (2 - charReveal)
                    : 0;

                const worldX = chSlot.centerXPx * STAGE_PX_TO_METER * segScale;
                const worldY = STAGE_CENTER_Y
                    + (segData.rowCenterYPx - entrySlidePx + exitLiftPx) * STAGE_PX_TO_METER
                    - cssStaggerY * STAGE_PX_TO_METER * segScale
                    + (isTilt ? tiltBreathY : 0);
                const worldZ = segZ + pulse * PULSE_Z_MAX * (1 - exitProgress);

                mesh.visible = true;
                mesh.position.set(worldX, worldY, worldZ);
                mesh.scale.set(
                    chSlot.raster.paddedWidthPx * STAGE_PX_TO_METER * totalScale,
                    chSlot.raster.paddedHeightPx * STAGE_PX_TO_METER * totalScale,
                    1,
                );

                const entryBlurPx = (1 - charReveal) * 4.5;
                const exitBlurPx = motionExit * 5.6;
                const glowStrength = pulse * (isTilt ? 0.58 : 0.42) * (1 - exitProgress);

                const u = matList[i].uniforms as SpatialTextMaterialUniforms;
                if (u.uMap.value !== chSlot.raster.texture) {
                    u.uMap.value = chSlot.raster.texture;
                }
                u.uTexSize.value.set(chSlot.raster.paddedWidthPx, chSlot.raster.paddedHeightPx);
                u.uBodyColor.value.copy(segData.colorObj);
                u.uLitProgress.value = -1;
                u.uOpacity.value = charOpacity;
                u.uBlurPx.value = Math.min(8.5, entryBlurPx + exitBlurPx);
                u.uGlowColor.value.copy(segData.colorObj);
                u.uGlowCoreColor.value.copy(whiteColorObj);
                u.uGlowStrength.value = glowStrength;
                u.uGlowRadiusPx.value = isTilt ? 26 : 22;
                u.uCoreStrength.value = pulse * 0.34;
                u.uSweepCenterU.value = -1;
            }

            deck.hasVisibleChars = deckVisibleCount > 0;
        }

        if (waitingMeshRef.current) {
            waitingMeshRef.current.visible = Boolean(showText && !activeLine && !anyVisible && waitingRaster);
        }
    });

    return (
        <group>
            {DECK_INDICES.map(deckIdx => (
                <group key={`tilt-deck-${deckIdx}`}>
                    {CHAR_SLOT_INDICES.map(slotIdx => (
                        <mesh
                            key={`tilt-pool-${deckIdx}-${slotIdx}`}
                            ref={el => { deckMeshRefs.current[deckIdx][slotIdx] = el; }}
                            geometry={sharedPlaneGeom}
                            material={deckMaterials[deckIdx][slotIdx]}
                            visible={false}
                            raycast={() => null}
                        />
                    ))}
                </group>
            ))}

            {waitingRaster && (
                <mesh
                    ref={waitingMeshRef}
                    geometry={sharedPlaneGeom}
                    position={[0, STAGE_CENTER_Y, STAGE_Z]}
                    scale={[
                        waitingRaster.paddedWidthPx * STAGE_PX_TO_METER,
                        waitingRaster.paddedHeightPx * STAGE_PX_TO_METER,
                        1,
                    ]}
                    visible={false}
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
                currentTime={currentTime}
                anchor={SUBTITLE_ANCHOR}
            />
        </group>
    );
};
