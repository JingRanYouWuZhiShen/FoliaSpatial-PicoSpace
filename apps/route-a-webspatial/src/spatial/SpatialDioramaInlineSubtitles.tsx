import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { type MotionValue } from 'framer-motion';
import * as THREE from 'three';
import { layoutWithLines, prepareWithSegments } from '@chenglou/pretext';
import {
    type Line,
    type SubtitleContentMode,
    type SubtitleOverlayLayout,
    type Theme,
} from '../types';
import { DIORAMA_HERO_DISTANCE } from '../components/visualizer/diorama/cameraPath';
import {
    resolveGlobal,
    type SequencerState,
    totalGlobalLines,
} from '../components/visualizer/diorama/dioramaSequencer';
import {
    buildDioramaVisibleLines,
    resolveDioramaMountedIndices,
} from '../components/visualizer/diorama/dioramaSceneLayout';
import {
    COLOR_DAMP_RATE,
    DEG_TO_RAD,
    LINE_FONT_SIZE,
    clamp01,
    resolveNeighborLineOpacity,
    resolveOutgoingLineOpacity,
} from '../components/visualizer/diorama/dioramaSceneConstants';
import {
    distanceToOrientedRect3D,
    resolveFrameFitScale,
    resolveTextLife,
} from '../components/visualizer/diorama/dioramaSceneUnits';
import {
    buildDioramaFontSpec,
    DIORAMA_RASTER_FONT_PX,
    measureDioramaText,
} from '../components/visualizer/diorama/dioramaTextRaster';
import { type VisibleLineEntry } from '../components/visualizer/diorama/dioramaSceneTypes';
import {
    resolveThemeFontStack,
    resolveThemeFontWeight,
    resolveThemeTranslationFontStack,
} from '../utils/fontStacks';
import { resolveLyricAlternateText } from '../utils/lyrics/alternateText';
import { buildLineGraphemeTimeline, type GraphemeTiming } from '../utils/lyrics/graphemeTiming';
import { isInterludeLine } from '../utils/lyrics/parserCore';
import { getLineRenderEndTime } from '../utils/lyrics/renderHints';
import { getSubtitleOverlayRows } from '../utils/lyrics/subtitleOverlayLayout';
import { resolveLyricTextDirection } from '../utils/lyrics/textDirection';

// src/spatial/SpatialDioramaInlineSubtitles.tsx
// VR 镜台 (Diorama) 原生走廊伴随式 3D 副字幕：
// - 与 DioramaScene 共处同一 <group ref={worldRigRef}> 空间坐标系，共享完全一致的走廊路径帧、姿态四元数与进退场窗口；
// - 固定排布在每句 3D 主歌词正下方一行（沿行局部 -Y 轴偏移），字形风格与主歌词一致，尺幅小一号、亮度柔和暗一点；
// - 超长翻译通过 @chenglou/pretext 自动均衡折为双行居中，避免单行缩成微缩蚂蚁字；
// - 增量分帧光栅化（每帧最多构建 2 张 CanvasTexture）+ 显存预上传 + 窗口淘汰/卸载确定性 dispose，零切句卡顿、零显存泄漏。

const SUB_RASTER_FONT_PX = 96;
const SUB_WRAP_THRESHOLD_PX = 2200;
const SUB_LINE_STEP_EM = 1.32;
const SUB_PAD_X_EM = 0.24;
const SUB_PAD_Y_EM = 0.36;
const MAX_CANVAS_PX = 4096;
const SUBTITLE_RASTER_BUDGET = 2;

const READABLE_SUBTITLE_RE = /[\p{L}\p{N}]/u;

const hasReadableSubtitleText = (text?: string | null): text is string =>
    Boolean(text && READABLE_SUBTITLE_RE.test(text));

const resolvePreferredSubtitlePolicy = (
    subtitleOverlayLayout?: SubtitleOverlayLayout,
    subtitleContentMode?: SubtitleContentMode,
): { preferredRole: 'translation' | 'romanization'; allowBothFallback: boolean } => {
    const layoutRows = subtitleOverlayLayout ? getSubtitleOverlayRows(subtitleOverlayLayout) : [];
    const layoutHasTranslation = layoutRows.includes('translation');
    const layoutHasRomanization = layoutRows.includes('romanization');

    const prefersRomanization = subtitleContentMode === 'romanization'
        || (layoutHasRomanization && !layoutHasTranslation);
    const allowBothFallback = subtitleContentMode === 'both'
        || (layoutHasTranslation && layoutHasRomanization);

    return {
        preferredRole: prefersRomanization ? 'romanization' : 'translation',
        allowBothFallback,
    };
};

const resolveDioramaInlineSubtitleText = (
    line: Line | null | undefined,
    preferredRole: 'translation' | 'romanization',
    allowBothFallback: boolean,
): string | null => {
    if (!line?.fullText || isInterludeLine(line)) return null;
    const mainTrimmed = line.fullText.trim();
    const pickRole = (role: 'translation' | 'romanization'): string | null => {
        const raw = resolveLyricAlternateText(line, role);
        if (!raw) return null;
        const trimmed = raw.trim();
        if (!hasReadableSubtitleText(trimmed)) return null;
        if (trimmed === mainTrimmed) return null;
        return trimmed;
    };

    const primary = pickRole(preferredRole);
    if (primary) return primary;
    if (allowBothFallback) {
        return pickRole(preferredRole === 'translation' ? 'romanization' : 'translation');
    }
    return null;
};

const resolveWordProgress = (line: Line, timeline: readonly GraphemeTiming[], now: number): number => {
    const renderEndTime = getLineRenderEndTime(line);
    if (now >= renderEndTime) return 1;
    if (now <= line.startTime) return 0;
    if (timeline.length === 0) {
        const span = renderEndTime - line.startTime;
        return span > 0 ? clamp01((now - line.startTime) / span) : 1;
    }
    let revealed = 0;
    for (let i = 0; i < timeline.length; i += 1) {
        const timing = timeline[i];
        if (now >= timing.endTime) {
            revealed = i + 1;
        } else if (now >= timing.startTime) {
            const span = Math.max(timing.endTime - timing.startTime, 0.001);
            revealed = i + clamp01((now - timing.startTime) / span);
            break;
        } else {
            break;
        }
    }
    return revealed / timeline.length;
};

interface DioramaSubtitleRaster {
    texture: THREE.CanvasTexture;
    canvasWidthPx: number;
    canvasHeightPx: number;
    contentWidthPx: number;
    contentHeightPx: number;
    fontPx: number;
    gpuUploaded: boolean;
}

const WRAP_RATIO_CANDIDATES = [0.54, 0.62, 0.72, 0.84, 1.0] as const;

const rasterDioramaSubtitle = (
    text: string,
    fontStack: string,
    fontWeight: number,
): DioramaSubtitleRaster => {
    let fontPx = SUB_RASTER_FONT_PX;
    let fontSpec = `${fontWeight} ${fontPx}px ${fontStack}`;
    const singleWidthPx = Math.max(1, Math.ceil(measureDioramaText(text, fontSpec)));

    let linesToDraw: string[] = [text];
    let maxLineWidthPx = singleWidthPx;

    if (singleWidthPx > SUB_WRAP_THRESHOLD_PX) {
        const lineHeightPx = Math.ceil(fontPx * SUB_LINE_STEP_EM);
        const maxAllowedLinePx = MAX_CANVAS_PX - Math.ceil(fontPx * SUB_PAD_X_EM) * 2;
        const prepared = prepareWithSegments(text, fontSpec);

        let pickedLines: string[] | null = null;
        for (let i = 0; i < WRAP_RATIO_CANDIDATES.length; i += 1) {
            const candidateWidth = Math.min(
                maxAllowedLinePx,
                Math.max(1150, Math.ceil(singleWidthPx * WRAP_RATIO_CANDIDATES[i])),
            );
            const layout = layoutWithLines(prepared, candidateWidth, lineHeightPx);
            if (layout.lines.length <= 2) {
                pickedLines = layout.lines
                    .map((line) => line.text.trim())
                    .filter((line) => line.length > 0);
                break;
            }
        }

        if (!pickedLines || pickedLines.length === 0) {
            const fallbackLayout = layoutWithLines(prepared, maxAllowedLinePx, lineHeightPx);
            const rawLines = fallbackLayout.lines
                .map((line) => line.text.trim())
                .filter((line) => line.length > 0);
            if (rawLines.length > 2) {
                pickedLines = [rawLines[0], rawLines.slice(1).join(' ')];
            } else if (rawLines.length > 0) {
                pickedLines = rawLines;
            }
        }

        if (pickedLines && pickedLines.length > 0) {
            linesToDraw = pickedLines;
            maxLineWidthPx = 1;
            for (let i = 0; i < linesToDraw.length; i += 1) {
                const w = Math.ceil(measureDioramaText(linesToDraw[i], fontSpec));
                if (w > maxLineWidthPx) maxLineWidthPx = w;
            }
        }
    }

    let padX = Math.ceil(fontPx * SUB_PAD_X_EM);
    if (maxLineWidthPx + padX * 2 > MAX_CANVAS_PX) {
        const shrink = (MAX_CANVAS_PX - padX * 2) / maxLineWidthPx;
        fontPx = Math.max(24, Math.floor(fontPx * shrink));
        fontSpec = `${fontWeight} ${fontPx}px ${fontStack}`;
        padX = Math.ceil(fontPx * SUB_PAD_X_EM);
        maxLineWidthPx = 1;
        for (let i = 0; i < linesToDraw.length; i += 1) {
            const w = Math.ceil(measureDioramaText(linesToDraw[i], fontSpec));
            if (w > maxLineWidthPx) maxLineWidthPx = w;
        }
    }

    const lineCount = Math.max(1, linesToDraw.length);
    const padY = Math.ceil(fontPx * SUB_PAD_Y_EM);
    const contentWidthPx = Math.max(1, maxLineWidthPx);
    const contentHeightPx = Math.ceil(fontPx * (1 + (lineCount - 1) * SUB_LINE_STEP_EM));
    const canvasWidthPx = Math.min(MAX_CANVAS_PX, contentWidthPx + padX * 2);
    const canvasHeightPx = Math.min(MAX_CANVAS_PX, contentHeightPx + padY * 2);

    const canvas = document.createElement('canvas');
    canvas.width = canvasWidthPx;
    canvas.height = canvasHeightPx;
    const ctx = canvas.getContext('2d')!;
    ctx.font = fontSpec;
    ctx.direction = resolveLyricTextDirection(text);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';

    const centerX = canvasWidthPx * 0.5;
    const midY = canvasHeightPx * 0.5;
    const stepPx = fontPx * SUB_LINE_STEP_EM;
    for (let i = 0; i < lineCount; i += 1) {
        const rowY = midY + (i - (lineCount - 1) * 0.5) * stepPx;
        ctx.fillText(linesToDraw[i], centerX, rowY);
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.anisotropy = 4;
    texture.colorSpace = THREE.SRGBColorSpace;

    return {
        texture,
        canvasWidthPx,
        canvasHeightPx,
        contentWidthPx,
        contentHeightPx,
        fontPx,
        gpuUploaded: false,
    };
};

interface CachedSubtitleRasterEntry {
    text: string;
    raster: DioramaSubtitleRaster;
}

interface ResolvedVisibleSubtitle {
    entry: VisibleLineEntry;
    subText: string;
    mainWorldWidth: number;
}

interface SubtitleRasterSyncInput {
    entries: readonly ResolvedVisibleSubtitle[];
    globalIndex: number;
    fontKey: string;
    fontStack: string;
    fontWeight: number;
    linesEpoch: number;
    onChange: () => void;
}

class DioramaSubtitleRasterCache {
    readonly rasters = new Map<number, CachedSubtitleRasterEntry>();
    private readonly pendingGpuUploads: DioramaSubtitleRaster[] = [];
    private fontKey = '';
    private linesEpoch = -1;

    private ensureEpochAndFont(fontKey: string, linesEpoch: number) {
        if (this.fontKey === fontKey && this.linesEpoch === linesEpoch) return;
        this.disposeAll();
        this.fontKey = fontKey;
        this.linesEpoch = linesEpoch;
    }

    get(index: number): DioramaSubtitleRaster | undefined {
        return this.rasters.get(index)?.raster;
    }

    /**
     * Synchronously guarantees a critical visible line (active line on cold start/seek, or outgoing
     * transition anchor) has its subtitle texture ready on frame 0 without a 1-frame pop.
     */
    ensureImmediate(
        targetIndex: number,
        entries: readonly ResolvedVisibleSubtitle[],
        fontKey: string,
        fontStack: string,
        fontWeight: number,
        linesEpoch: number,
    ) {
        this.ensureEpochAndFont(fontKey, linesEpoch);
        const item = entries.find((candidate) => candidate.entry.index === targetIndex);
        if (!item) return;
        const existing = this.rasters.get(targetIndex);
        if (existing && existing.text === item.subText) return;
        if (existing) {
            existing.raster.texture.dispose();
            this.rasters.delete(targetIndex);
        }
        const raster = rasterDioramaSubtitle(item.subText, fontStack, fontWeight);
        this.rasters.set(targetIndex, { text: item.subText, raster });
        this.pendingGpuUploads.push(raster);
    }

    sync({
        entries,
        globalIndex,
        fontKey,
        fontStack,
        fontWeight,
        linesEpoch,
        onChange,
    }: SubtitleRasterSyncInput) {
        this.ensureEpochAndFont(fontKey, linesEpoch);

        const wanted = new Map<number, string>();
        for (let i = 0; i < entries.length; i += 1) {
            wanted.set(entries[i].entry.index, entries[i].subText);
        }

        let changed = false;
        this.rasters.forEach((cached, index) => {
            const wantText = wanted.get(index);
            if (wantText === undefined || wantText !== cached.text) {
                cached.raster.texture.dispose();
                this.rasters.delete(index);
                changed = true;
            }
        });

        const missing: ResolvedVisibleSubtitle[] = [];
        for (let i = 0; i < entries.length; i += 1) {
            const item = entries[i];
            if (!this.rasters.has(item.entry.index)) {
                missing.push(item);
            }
        }
        // Prioritise active and closest upcoming lines first
        missing.sort(
            (a, b) => Math.abs(a.entry.index - globalIndex) - Math.abs(b.entry.index - globalIndex),
        );

        if (missing.length === 0) {
            if (changed) onChange();
            return undefined;
        }

        let cancelled = false;
        let rafId = 0;
        let cursor = 0;
        const buildBatch = () => {
            if (cancelled) return;
            let built = 0;
            while (cursor < missing.length && built < SUBTITLE_RASTER_BUDGET) {
                const item = missing[cursor];
                cursor += 1;
                const existing = this.rasters.get(item.entry.index);
                if (!existing || existing.text !== item.subText) {
                    if (existing) existing.raster.texture.dispose();
                    const raster = rasterDioramaSubtitle(item.subText, fontStack, fontWeight);
                    this.rasters.set(item.entry.index, { text: item.subText, raster });
                    this.pendingGpuUploads.push(raster);
                    built += 1;
                }
            }
            onChange();
            if (cursor < missing.length) {
                rafId = requestAnimationFrame(buildBatch);
            }
        };
        rafId = requestAnimationFrame(buildBatch);
        return () => {
            cancelled = true;
            if (rafId) cancelAnimationFrame(rafId);
        };
    }

    pumpGpuUploads(gl: THREE.WebGLRenderer, maxPerFrame = 2) {
        let uploaded = 0;
        while (this.pendingGpuUploads.length > 0 && uploaded < maxPerFrame) {
            const raster = this.pendingGpuUploads.shift()!;
            if (!raster.gpuUploaded) {
                raster.gpuUploaded = true;
                try {
                    gl.initTexture(raster.texture);
                } catch {
                    // Ignore if XR/WebGL context is transitioning
                }
                uploaded += 1;
            }
        }
    }

    disposeAll() {
        this.pendingGpuUploads.length = 0;
        this.rasters.forEach((cached) => cached.raster.texture.dispose());
        this.rasters.clear();
    }
}

interface DampedSubtitleColors {
    primary: THREE.Color;
    secondary: THREE.Color;
    accent: THREE.Color;
}

export interface SpatialDioramaInlineSubtitlesProps {
    theme: Theme;
    subtitleTheme?: Theme;
    sequencer: SequencerState;
    globalIndex: number;
    transitionOutgoingIndex: number | null;
    currentTime: MotionValue<number>;
    weaveScale: number;
    /** Matches DioramaScene's effective lyricsFontScale (lyricsFontScale * 1.08 in VR). */
    effectiveLyricsFontScale: number;
    subtitleFontScale?: number;
    subtitleOverlayOpacity?: number;
    hideTranslationSubtitle?: boolean;
    subtitleOverlayLayout?: SubtitleOverlayLayout;
    subtitleContentMode?: SubtitleContentMode;
    maxLineWidthUnits?: number;
}

const _downOffset = new THREE.Vector3();
const _activeColorScratch = new THREE.Color();

export const SpatialDioramaInlineSubtitles: React.FC<SpatialDioramaInlineSubtitlesProps> = ({
    theme,
    subtitleTheme,
    sequencer,
    globalIndex,
    transitionOutgoingIndex,
    currentTime,
    weaveScale,
    effectiveLyricsFontScale,
    subtitleFontScale = 1,
    subtitleOverlayOpacity,
    hideTranslationSubtitle = false,
    subtitleOverlayLayout,
    subtitleContentMode,
    maxLineWidthUnits,
}) => {
    const groupRef = useRef<THREE.Group>(null);
    const localCamPosRef = useRef(new THREE.Vector3());
    const meshRefs = useRef<Map<number, THREE.Mesh>>(new Map());
    const matRefs = useRef<Map<number, THREE.MeshBasicMaterial>>(new Map());

    const colors = useMemo(
        () => ({
            primary: theme.primaryColor,
            secondary: theme.secondaryColor,
            accent: theme.accentColor || theme.primaryColor,
        }),
        [theme.primaryColor, theme.secondaryColor, theme.accentColor],
    );

    const colorTargets = useMemo<DampedSubtitleColors>(
        () => ({
            primary: new THREE.Color(colors.primary),
            secondary: new THREE.Color(colors.secondary),
            accent: new THREE.Color(colors.accent),
        }),
        [colors],
    );
    const dampedColorsRef = useRef<DampedSubtitleColors | null>(null);

    const [fontsEpoch, setFontsEpoch] = useState(0);
    useEffect(() => {
        let mounted = true;
        if (typeof document !== 'undefined' && document.fonts?.ready) {
            document.fonts.ready.then(() => {
                if (mounted) setFontsEpoch((epoch) => epoch + 1);
            });
        }
        return () => {
            mounted = false;
        };
    }, []);

    // Main lyric font spec (used strictly to reproduce DioramaScene's exact parent mainFit scale)
    const mainFontStack = useMemo(
        () => resolveThemeFontStack(theme),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [theme.fontStyle, theme.fontFamily, theme.fontFamilyStack, fontsEpoch],
    );
    const mainFontWeight = resolveThemeFontWeight(theme, 700);
    const mainFontSpec = useMemo(
        () => buildDioramaFontSpec(mainFontStack, mainFontWeight),
        [mainFontStack, mainFontWeight],
    );

    // Subtitle font stack: matches main 3D lyric typeface by default unless subtitleTheme is explicitly configured
    const subFontStack = useMemo(
        () => (subtitleTheme
            ? resolveThemeTranslationFontStack(subtitleTheme)
            : resolveThemeFontStack(theme)),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [
            subtitleTheme,
            subtitleTheme?.fontStyle,
            subtitleTheme?.fontFamily,
            subtitleTheme?.fontFamilyStack,
            theme.fontStyle,
            theme.fontFamily,
            theme.fontFamilyStack,
            fontsEpoch,
        ],
    );
    const subFontWeight = subtitleTheme
        ? resolveThemeFontWeight(subtitleTheme, 600)
        : resolveThemeFontWeight(theme, 600);
    const subFontKey = `${subFontWeight}|${subFontStack}`;

    const activeSeg = sequencer.segments[sequencer.segments.length - 1] ?? null;
    const activeSegKey = activeSeg?.key ?? '';
    const total = totalGlobalLines(sequencer);
    const linesEpoch = activeSeg?.linesEpoch ?? 0;

    const mountedIndices = useMemo(
        () => resolveDioramaMountedIndices(globalIndex, transitionOutgoingIndex, total),
        [globalIndex, transitionOutgoingIndex, total],
    );

    const visibleLines = useMemo(
        () => buildDioramaVisibleLines(
            sequencer,
            mountedIndices,
            globalIndex,
            transitionOutgoingIndex,
            weaveScale,
        ),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [mountedIndices, sequencer, activeSegKey, linesEpoch, transitionOutgoingIndex, globalIndex, weaveScale],
    );

    const { preferredRole, allowBothFallback } = useMemo(
        () => resolvePreferredSubtitlePolicy(subtitleOverlayLayout, subtitleContentMode),
        [subtitleOverlayLayout, subtitleContentMode],
    );

    const resolvedSubtitles = useMemo<ResolvedVisibleSubtitle[]>(() => {
        if (hideTranslationSubtitle) return [];
        const mainWorldPerPx = LINE_FONT_SIZE / DIORAMA_RASTER_FONT_PX;
        const result: ResolvedVisibleSubtitle[] = [];
        for (let i = 0; i < visibleLines.length; i += 1) {
            const entry = visibleLines[i];
            const subText = resolveDioramaInlineSubtitleText(
                entry.line,
                preferredRole,
                allowBothFallback,
            );
            if (!subText) continue;
            if (entry.index !== globalIndex) {
                const baseOpacity = entry.isOutgoing
                    ? resolveOutgoingLineOpacity(entry.index - (transitionOutgoingIndex ?? entry.index))
                    : resolveNeighborLineOpacity(entry.index - globalIndex);
                if (baseOpacity <= 0) continue;
            }
            const mainWorldWidth = Math.max(
                0.01,
                measureDioramaText(entry.line.fullText, mainFontSpec) * mainWorldPerPx,
            );
            result.push({ entry, subText, mainWorldWidth });
        }
        return result;
    }, [
        hideTranslationSubtitle,
        visibleLines,
        preferredRole,
        allowBothFallback,
        globalIndex,
        transitionOutgoingIndex,
        mainFontSpec,
    ]);

    const activeLine = useMemo(
        () => resolveGlobal(sequencer, globalIndex)?.line ?? null,
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [sequencer, globalIndex, activeSegKey, linesEpoch],
    );
    const activeTimeline = useMemo(
        () => (activeLine ? buildLineGraphemeTimeline(activeLine) : []),
        [activeLine],
    );

    const cacheRef = useRef<DioramaSubtitleRasterCache | null>(null);
    if (!cacheRef.current) cacheRef.current = new DioramaSubtitleRasterCache();
    const subtitleCache = cacheRef.current;

    const [, bumpRasterTick] = useState(0);
    useEffect(
        () => subtitleCache.sync({
            entries: resolvedSubtitles,
            globalIndex,
            fontKey: subFontKey,
            fontStack: subFontStack,
            fontWeight: subFontWeight,
            linesEpoch,
            onChange: () => bumpRasterTick((tick) => tick + 1),
        }),
        [resolvedSubtitles, globalIndex, subFontKey, subFontStack, subFontWeight, linesEpoch, subtitleCache],
    );

    useEffect(() => () => {
        subtitleCache.disposeAll();
    }, [subtitleCache]);

    if (!hideTranslationSubtitle && resolvedSubtitles.length > 0) {
        subtitleCache.ensureImmediate(
            globalIndex,
            resolvedSubtitles,
            subFontKey,
            subFontStack,
            subFontWeight,
            linesEpoch,
        );
        if (transitionOutgoingIndex != null) {
            subtitleCache.ensureImmediate(
                transitionOutgoingIndex,
                resolvedSubtitles,
                subFontKey,
                subFontStack,
                subFontWeight,
                linesEpoch,
            );
        }
    }

    useFrame((frameState, rawDelta) => {
        const dt = Math.min(Math.max(rawDelta, 1 / 240), 0.05);
        subtitleCache.pumpGpuUploads(frameState.gl, 2);

        if (!dampedColorsRef.current) {
            dampedColorsRef.current = {
                primary: colorTargets.primary.clone(),
                secondary: colorTargets.secondary.clone(),
                accent: colorTargets.accent.clone(),
            };
        }
        const damped = dampedColorsRef.current;
        const colorK = THREE.MathUtils.damp(0, 1, COLOR_DAMP_RATE, dt);
        damped.primary.lerp(colorTargets.primary, colorK);
        damped.secondary.lerp(colorTargets.secondary, colorK);
        damped.accent.lerp(colorTargets.accent, colorK);

        if (hideTranslationSubtitle || resolvedSubtitles.length === 0) return;

        const camPos = localCamPosRef.current;
        const activeCamera = frameState.gl.xr.isPresenting
            ? frameState.gl.xr.getCamera()
            : frameState.camera;
        activeCamera.getWorldPosition(camPos);
        if (groupRef.current) {
            groupRef.current.updateWorldMatrix(true, false);
            groupRef.current.worldToLocal(camPos);
        }

        const { camera } = frameState;
        const aspect = camera instanceof THREE.PerspectiveCamera ? camera.aspect : 1;
        const fov = camera instanceof THREE.PerspectiveCamera ? camera.fov : 55;

        const now = currentTime.get();
        const wordProgress = activeLine ? resolveWordProgress(activeLine, activeTimeline, now) : 0;
        const subRatio = 0.50 * THREE.MathUtils.clamp(subtitleFontScale, 0.65, 1.6);
        const opacityScale = subtitleOverlayOpacity != null
            ? THREE.MathUtils.clamp(subtitleOverlayOpacity / 0.6, 0.4, 1.25)
            : 1;
        const maxFrameSubWidth = 2 * DIORAMA_HERO_DISTANCE * Math.tan((fov * DEG_TO_RAD) / 2) * aspect * 0.74;
        const maxSubWidth = maxLineWidthUnits !== undefined
            ? Math.min(maxLineWidthUnits * 0.90, maxFrameSubWidth)
            : maxFrameSubWidth;

        for (let i = 0; i < resolvedSubtitles.length; i += 1) {
            const { entry, mainWorldWidth } = resolvedSubtitles[i];
            const mesh = meshRefs.current.get(entry.index);
            const mat = matRefs.current.get(entry.index);
            const raster = subtitleCache.get(entry.index);
            if (!mesh || !mat || !raster) continue;

            // Exact parent lyric fit scale matching DioramaScene
            let mainFit = resolveFrameFitScale(mainWorldWidth, DIORAMA_HERO_DISTANCE, fov, aspect)
                * entry.placement.scale
                * effectiveLyricsFontScale;
            if (maxLineWidthUnits !== undefined && mainWorldWidth * mainFit > maxLineWidthUnits) {
                mainFit = Math.max(0.12, maxLineWidthUnits / mainWorldWidth);
            }
            const mainEmWorld = LINE_FONT_SIZE * mainFit;

            // Nominal "小一号" subtitle scale + VR safe-frame width clamp
            const subWorldPerPx = LINE_FONT_SIZE / raster.fontPx;
            const subRawWorldWidth = raster.contentWidthPx * subWorldPerPx;
            let subScale = mainFit * subRatio;
            if (subRawWorldWidth * subScale > maxSubWidth && subRawWorldWidth > 0) {
                subScale = Math.max(0.08, maxSubWidth / subRawWorldWidth);
            }
            mesh.scale.setScalar(subScale);

            // Orient identically to the parent 3D lyric plane and offset straight down along local -Y
            mesh.quaternion.set(
                entry.quaternion[0],
                entry.quaternion[1],
                entry.quaternion[2],
                entry.quaternion[3],
            );
            const subContentHeightWorld = raster.contentHeightPx * subWorldPerPx * subScale;
            const offsetDownWorld = mainEmWorld * 0.72 + subContentHeightWorld * 0.5;
            _downOffset.set(0, -offsetDownWorld, 0).applyQuaternion(mesh.quaternion);
            mesh.position.set(
                entry.position[0] + _downOffset.x,
                entry.position[1] + _downOffset.y,
                entry.position[2] + _downOffset.z,
            );

            // Exact 3D oriented-rectangle Near-Camera Fade + Far Haze lifecycle
            const halfW = (raster.canvasWidthPx * subWorldPerPx * subScale) * 0.5;
            const halfH = (raster.canvasHeightPx * subWorldPerPx * subScale) * 0.5;
            const rectDist = distanceToOrientedRect3D(camPos, mesh.position, mesh.quaternion, halfW, halfH);
            const life = resolveTextLife(rectDist);

            const isActive = entry.index === globalIndex;
            if (mat.map !== raster.texture) {
                mat.map = raster.texture;
                mat.needsUpdate = true;
            }
            mesh.renderOrder = isActive ? 16 : 0;
            const wantDepthTest = !isActive;
            if (mat.depthTest !== wantDepthTest) {
                mat.depthTest = wantDepthTest;
                mat.needsUpdate = true;
            }

            if (isActive) {
                const activeBaseOpacity = Math.min(0.68, (0.44 + 0.16 * wordProgress) * opacityScale);
                mat.opacity = activeBaseOpacity * life;
                _activeColorScratch
                    .copy(damped.primary)
                    .lerp(damped.secondary, 0.30)
                    .lerp(damped.accent, 0.15 * wordProgress);
                mat.color.copy(_activeColorScratch);
            } else if (entry.isOutgoing) {
                const outgoingOpacity = resolveOutgoingLineOpacity(
                    entry.index - (transitionOutgoingIndex ?? entry.index),
                );
                mat.opacity = Math.min(0.54, outgoingOpacity * 0.62 * opacityScale) * life;
                mat.color.copy(damped.primary);
            } else {
                const offset = entry.index - globalIndex;
                const neighborOpacity = resolveNeighborLineOpacity(offset);
                mat.opacity = Math.min(0.54, neighborOpacity * 0.62 * opacityScale) * life;
                mat.color.copy(offset < 0 ? damped.primary : damped.secondary);
            }

            mesh.visible = mat.opacity > 0.004;
        }
    });

    if (hideTranslationSubtitle || resolvedSubtitles.length === 0) {
        return null;
    }

    return (
        <group ref={groupRef}>
            {resolvedSubtitles.map(({ entry }) => {
                const raster = subtitleCache.get(entry.index);
                if (!raster) return null;
                const subWorldPerPx = LINE_FONT_SIZE / raster.fontPx;
                const isActive = entry.index === globalIndex;
                const offset = entry.index - globalIndex;
                const initialColor = isActive || entry.isOutgoing || offset < 0
                    ? colors.primary
                    : colors.secondary;

                return (
                    <mesh
                        key={entry.index}
                        ref={(el) => {
                            if (el) meshRefs.current.set(entry.index, el);
                            else meshRefs.current.delete(entry.index);
                        }}
                        visible={false}
                        raycast={() => null}
                        renderOrder={isActive ? 16 : 0}
                    >
                        <planeGeometry
                            args={[
                                raster.canvasWidthPx * subWorldPerPx,
                                raster.canvasHeightPx * subWorldPerPx,
                            ]}
                        />
                        <meshBasicMaterial
                            ref={(el) => {
                                if (el) matRefs.current.set(entry.index, el);
                                else matRefs.current.delete(entry.index);
                            }}
                            map={raster.texture}
                            transparent
                            opacity={0}
                            depthTest={!isActive}
                            depthWrite={false}
                            color={initialColor}
                        />
                    </mesh>
                );
            })}
        </group>
    );
};
