import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import {
    DEFAULT_CLADDAGH_TUNING,
    type Line,
    type SubtitleContentMode,
    type SubtitleOverlayLayout,
} from '../types';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import { useVisualizerRuntime } from '../components/visualizer/runtime';
import { buildLineGraphemeTimeline, splitLyricGraphemes } from '../utils/lyrics/graphemeTiming';
import { resolveLyricAlternateText } from '../utils/lyrics/alternateText';
import {
    DEFAULT_SUBTITLE_OVERLAY_LAYOUT,
    getSubtitleOverlayRows,
} from '../utils/lyrics/subtitleOverlayLayout';
import {
    resolveThemeFontStack,
    resolveThemeFontWeight,
    resolveThemeTranslationFontStack,
} from '../utils/fontStacks';
import { buildWordColorRanges } from '../components/visualizer/wordColoring';
import {
    adjustCladdaghTimeline,
    clamp,
    getLinePlaybackProgress,
    getLineWordOffset,
    getVisualLength,
    shouldHoldCladdaghFrameForPlaybackReset,
} from '../components/visualizer/claddagh/claddaghTimeline';
import {
    CLADDAGH_BACK_FOLLOW_RATIO,
    CLADDAGH_BACK_ORBIT_FOLLOW_RATIO,
    CLADDAGH_LETTER_SPACING_EM,
    CLADDAGH_NEXT_LINE_ENTRY_LEAD_SECONDS,
    buildMeasuredSpacingInfo,
    normalizeReadableAngle,
} from '../components/visualizer/claddagh/claddaghLayout';
import {
    STAGE_PX_TO_METER,
    SpatialTextRasterCache,
    createSpatialTextMaterial,
    type SpatialSingleLineRaster,
    type SpatialTextMaterialUniforms,
} from './spatialLyricRaster';

// src/spatial/SpatialCladdaghStage.tsx
// 「回环 (claddagh)」原味 3D 舞台（4 槽位循环对象池 + 空闲帧下一句预热 + 无重影三通道贴图 + 环内同行下置副字幕）：
// - 整首曲目全程复用 4 个固定环形行槽位 (slot = lineIndex & 3)，切句零 <mesh> 挂载卸载与零 ShaderMaterial 创建释放；
// - VR 下移除独立悬浮的平面副字幕遮挡，统一沿同一倾斜 3D 椭圆环在主歌词正下方同行展示缩小、微暗且带克制跟唱辉光的副字幕。

const STAGE_Z = -2.55;
const STAGE_CENTER_Y = 0.24;
const VIRTUAL_STAGE_W = 1120;
const VIRTUAL_STAGE_H = 720;
const BASE_RING_DEPTH_M = 0.66;
const CLADDAGH_TRANSLATION_FONT_RATIO = 0.5;
const DEFAULT_SUBTITLE_OVERLAY_OPACITY = 0.6;

const RING_LINE_POOL_COUNT = 4;
const MAX_GLYPHS_PER_RING_LINE = 60;
const MAX_TRANS_GLYPHS_PER_RING_LINE = 96;
const RING_SLOT_INDICES = [0, 1, 2, 3] as const;
const GLYPH_SLOT_INDICES = Array.from({ length: MAX_GLYPHS_PER_RING_LINE }, (_, i) => i);
const TRANS_SLOT_INDICES = Array.from({ length: MAX_TRANS_GLYPHS_PER_RING_LINE }, (_, i) => i);

const HAS_READABLE_SUBTITLE_RE = /[\p{L}\p{N}]/u;

const shouldPreferRomanizationSubtitle = (
    subtitleOverlayLayout: SubtitleOverlayLayout | undefined,
    subtitleContentMode: SubtitleContentMode | undefined,
): boolean => {
    if (subtitleOverlayLayout) {
        const rows = getSubtitleOverlayRows(subtitleOverlayLayout);
        if (rows.includes('romanization') && !rows.includes('translation')) {
            return true;
        }
        if (subtitleOverlayLayout === DEFAULT_SUBTITLE_OVERLAY_LAYOUT && subtitleContentMode === 'romanization') {
            return true;
        }
        return false;
    }
    return subtitleContentMode === 'romanization';
};

const resolveRingSubtitleText = (line: Line, preferRomanization: boolean): string => {
    const raw = preferRomanization
        ? resolveLyricAlternateText(line, 'romanization')
        : (resolveLyricAlternateText(line, 'translation') ?? line.translation?.trim() ?? null);
    const trimmed = raw?.trim() ?? '';
    if (!trimmed || !HAS_READABLE_SUBTITLE_RE.test(trimmed)) {
        return '';
    }
    if (trimmed === line.fullText.trim()) {
        return '';
    }
    return trimmed;
};

const createAxisGradientTexture = (): THREE.CanvasTexture => {
    const w = 256;
    const h = 64;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, w, h);

    for (let y = 0; y < h; y += 1) {
        const ny = Math.abs((y + 0.5) / h - 0.5) * 2;
        const coreA = ny < 0.09 ? 1.0 : Math.exp(-Math.pow((ny - 0.09) * 4.2, 2)) * 0.42;
        if (coreA <= 0.004) continue;
        const grad = ctx.createLinearGradient(0, y, w, y);
        grad.addColorStop(0.0, 'rgba(255, 255, 255, 0)');
        grad.addColorStop(0.2, `rgba(255, 255, 255, ${coreA.toFixed(4)})`);
        grad.addColorStop(0.8, `rgba(255, 255, 255, ${coreA.toFixed(4)})`);
        grad.addColorStop(1.0, 'rgba(255, 255, 255, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, y, w, 1);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    return tex;
};

interface PreparedRingGlyph {
    char: string;
    startTime: number;
    endTime: number;
    nominalAngle: number;
    scaleFactor: number;
    charColor: string | null;
    raster: SpatialSingleLineRaster | null;
}

interface PreparedRingTransGlyph {
    char: string;
    nominalAngle: number;
    scaleFactor: number;
    raster: SpatialSingleLineRaster | null;
}

interface PreparedRingLineData {
    line: Line;
    lineIndex: number;
    glyphs: PreparedRingGlyph[];
    transGlyphs: PreparedRingTransGlyph[];
}

export interface SpatialCladdaghStageProps {
    visualizerProps: VisualizerSharedProps;
}

export const SpatialCladdaghStage: React.FC<SpatialCladdaghStageProps> = ({
    visualizerProps,
}) => {
    const {
        currentTime,
        currentLineIndex,
        lines,
        theme,
        subtitleTheme,
        showText = true,
        lyricsFontScale = 1.0,
        subtitleFontScale = 1,
        subtitleOverlayOpacity,
        hideTranslationSubtitle = false,
        subtitleContentMode,
        subtitleOverlayLayout,
        audioBands,
        claddaghTuning = DEFAULT_CLADDAGH_TUNING,
        paused = false,
    } = visualizerProps;

    const positionX = claddaghTuning.positionX ?? 0;
    const positionY = claddaghTuning.positionY ?? 0;
    // VR 下原位环形副字幕是回环舞台的原生副字幕呈现方式：只要未全局隐藏副字幕即启用（不受默认 false 的 claddaghTuning.showTranslation 限制）
    const showRingTranslation = showText && !hideTranslationSubtitle;
    const preferRomanization = useMemo(
        () => shouldPreferRomanizationSubtitle(subtitleOverlayLayout, subtitleContentMode),
        [subtitleOverlayLayout, subtitleContentMode],
    );
    const fontStack = resolveThemeFontStack(theme);
    const translationFontStack = subtitleTheme
        ? resolveThemeTranslationFontStack(subtitleTheme)
        : fontStack;
    const translationFontWeight = resolveThemeFontWeight(subtitleTheme ?? theme, 600);
    const centerNormalTiltDeg = 90 - claddaghTuning.ellipseTiltDeg;

    const { activeLine, recentCompletedLine } = useVisualizerRuntime({
        currentTime,
        currentLineIndex,
        lines,
    });
    const isChorus = activeLine?.isChorus ?? false;

    const rasterCache = useMemo(() => new SpatialTextRasterCache(520), []);
    const axisTexture = useMemo(() => createAxisGradientTexture(), []);
    const sharedPlaneGeom = useMemo(() => new THREE.PlaneGeometry(1, 1), []);

    // 4 槽位固定对象池材质（挂载期创建一次，切句零创建释放）
    const glyphPoolMaterials = useMemo(
        () => RING_SLOT_INDICES.map(() => GLYPH_SLOT_INDICES.map(() => createSpatialTextMaterial())),
        [],
    );
    const transPoolMaterials = useMemo(
        () => RING_SLOT_INDICES.map(() => TRANS_SLOT_INDICES.map(() => createSpatialTextMaterial())),
        [],
    );

    useEffect(() => () => {
        rasterCache.disposeAll();
        axisTexture.dispose();
        sharedPlaneGeom.dispose();
        glyphPoolMaterials.forEach(row => row.forEach(m => m.dispose()));
        transPoolMaterials.forEach(row => row.forEach(m => m.dispose()));
    }, [rasterCache, axisTexture, sharedPlaneGeom, glyphPoolMaterials, transPoolMaterials]);

    const Rx = Math.min(VIRTUAL_STAGE_W * 0.44, 560) * claddaghTuning.radiusScale;
    const ringDepthM = BASE_RING_DEPTH_M * claddaghTuning.radiusScale;
    const focusSpacingScale = (1 + claddaghTuning.focusScaleRatio) / (1 + DEFAULT_CLADDAGH_TUNING.focusScaleRatio);
    const translationScale = claddaghTuning.translationScale ?? 1;
    const translationLetterSpacingOffset = claddaghTuning.translationLetterSpacingOffset ?? 0;

    const focusIndex = currentLineIndex !== -1
        ? currentLineIndex
        : (recentCompletedLine ? lines.indexOf(recentCompletedLine) : -1);
    const centerLineIndex = Math.max(-1, focusIndex);
    const [renderBaseIndex, setRenderBaseIndex] = useState(centerLineIndex);

    const baseFontSize = Math.round(72 * lyricsFontScale);
    const fontWeight = resolveThemeFontWeight(theme, 700);
    const fontSpec = `${fontWeight} ${baseFontSize}px ${fontStack}`;
    const safeSubtitleFontScale = Number.isFinite(subtitleFontScale) && subtitleFontScale > 0 ? subtitleFontScale : 1;
    const translationFontPx = Math.max(
        14,
        Math.round(baseFontSize * CLADDAGH_TRANSLATION_FONT_RATIO * translationScale * safeSubtitleFontScale),
    );
    const translationSpec = `${translationFontWeight} ${translationFontPx}px ${translationFontStack}`;

    const activeSpacingInfo = useMemo(() => {
        const line = lines[renderBaseIndex];
        if (!line) return [];
        const timeline = adjustCladdaghTimeline(buildLineGraphemeTimeline(line), line);
        return buildMeasuredSpacingInfo(
            timeline,
            fontSpec,
            baseFontSize,
            Rx,
            focusSpacingScale,
            claddaghTuning.letterSpacingOffset,
        );
    }, [lines, renderBaseIndex, fontSpec, baseFontSize, Rx, focusSpacingScale, claddaghTuning.letterSpacingOffset]);

    const lineOffsetRef = useRef(centerLineIndex * Math.PI);
    const springStateRef = useRef({
        pos: centerLineIndex * Math.PI,
        vel: 0,
        target: centerLineIndex * Math.PI,
    });
    const lastIndexRef = useRef(centerLineIndex);

    useEffect(() => {
        const prev = lastIndexRef.current;
        const curr = centerLineIndex;
        lastIndexRef.current = curr;
        setRenderBaseIndex(curr);

        const goal = curr * Math.PI;
        springStateRef.current.target = goal;
        if (Math.abs(curr - prev) > 1) {
            springStateRef.current.pos = goal;
            springStateRef.current.vel = 0;
            lineOffsetRef.current = goal;
        }
    }, [centerLineIndex]);

    const lineIndicesToRender = useMemo(() => {
        if (lines.length === 0) return [];
        // 回环版面自带前后行，不受「下一句提示」副字幕开关影响。
        const maxIdx = renderBaseIndex + 2;
        const indices: number[] = [];
        for (let i = renderBaseIndex - 1; i <= maxIdx; i += 1) {
            if (i >= 0 && i < lines.length) {
                indices.push(i);
            }
        }
        if (indices.length === 0 && centerLineIndex >= 0 && centerLineIndex < lines.length) {
            indices.push(centerLineIndex);
        }
        return indices;
    }, [centerLineIndex, lines.length, renderBaseIndex]);

    // 为当前活跃窗口最多 4 行绑定到 4 个固定环形槽位 (slot = ((lineIndex % 4) + 4) % 4)
    const slotAssignments = useMemo<Array<PreparedRingLineData | null>>(() => {
        const slots: Array<PreparedRingLineData | null> = [null, null, null, null];
        if (!showText || Rx <= 0) return slots;

        const mainPadPx = Math.max(36, Math.ceil(baseFontSize * 0.65));
        const transPadPx = Math.max(24, Math.ceil(translationFontPx * 0.64));

        for (const idx of lineIndicesToRender) {
            const line = lines[idx];
            if (!line) continue;
            const slot = ((idx % RING_LINE_POOL_COUNT) + RING_LINE_POOL_COUNT) % RING_LINE_POOL_COUNT;

            const timeline = adjustCladdaghTimeline(buildLineGraphemeTimeline(line), line);
            const wordColorRanges = buildWordColorRanges(line.fullText, theme.wordColors);
            let codeUnitCursor = 0;
            const rawData = timeline.slice(0, MAX_GLYPHS_PER_RING_LINE).map(t => {
                const charLength = t.char.length;
                const startOffset = codeUnitCursor;
                const endOffset = codeUnitCursor + charLength;
                codeUnitCursor = endOffset;

                const matchedRange = wordColorRanges.find(
                    range => startOffset < range.endOffset && range.startOffset < endOffset,
                );
                const charColor = matchedRange ? matchedRange.color : null;
                const raster: SpatialSingleLineRaster | null = /^\s+$/.test(t.char)
                    ? null
                    : rasterCache.getSingleLine({
                        text: t.char,
                        fontSpec,
                        fontPx: baseFontSize,
                        letterSpacingPx: baseFontSize * CLADDAGH_LETTER_SPACING_EM,
                        padPx: mainPadPx,
                    });
                return { ...t, charColor, raster };
            });

            const glyphs = buildMeasuredSpacingInfo(
                rawData,
                fontSpec,
                baseFontSize,
                Rx,
                focusSpacingScale,
                claddaghTuning.letterSpacingOffset,
            );

            let transGlyphs: PreparedRingTransGlyph[] = [];
            const trText = showRingTranslation ? resolveRingSubtitleText(line, preferRomanization) : '';
            if (trText) {
                const trRaw = splitLyricGraphemes(trText).slice(0, MAX_TRANS_GLYPHS_PER_RING_LINE).map(char => ({
                    char,
                    raster: /^\s+$/.test(char)
                        ? null
                        : rasterCache.getSingleLine({
                            text: char,
                            fontSpec: translationSpec,
                            fontPx: translationFontPx,
                            letterSpacingPx: translationFontPx * CLADDAGH_LETTER_SPACING_EM,
                            padPx: transPadPx,
                        }),
                }));
                transGlyphs = buildMeasuredSpacingInfo(
                    trRaw,
                    translationSpec,
                    translationFontPx,
                    Rx,
                    1,
                    translationLetterSpacingOffset,
                );
            }

            slots[slot] = {
                line,
                lineIndex: idx,
                glyphs,
                transGlyphs,
            };
        }

        return slots;
    }, [
        showText,
        Rx,
        baseFontSize,
        translationFontPx,
        lineIndicesToRender,
        lines,
        theme.wordColors,
        rasterCache,
        fontSpec,
        focusSpacingScale,
        claddaghTuning.letterSpacingOffset,
        showRingTranslation,
        preferRomanization,
        translationSpec,
        translationLetterSpacingOffset,
    ]);

    // 预热未来 3 句的字素与环内副字幕贴图
    useEffect(() => {
        if (!showText || lines.length === 0) return;
        const mainPadPx = Math.max(36, Math.ceil(baseFontSize * 0.65));
        const transPadPx = Math.max(24, Math.ceil(translationFontPx * 0.64));
        const base = Math.max(0, centerLineIndex);

        for (let step = 1; step <= 3; step += 1) {
            const nextLine = lines[base + step];
            if (!nextLine) continue;
            for (const ch of splitLyricGraphemes(nextLine.fullText).slice(0, MAX_GLYPHS_PER_RING_LINE)) {
                if (/^\s+$/.test(ch)) continue;
                rasterCache.enqueueSingleLinePrewarm({
                    text: ch,
                    fontSpec,
                    fontPx: baseFontSize,
                    letterSpacingPx: baseFontSize * CLADDAGH_LETTER_SPACING_EM,
                    padPx: mainPadPx,
                });
            }
            const nextSubText = showRingTranslation ? resolveRingSubtitleText(nextLine, preferRomanization) : '';
            if (nextSubText) {
                for (const ch of splitLyricGraphemes(nextSubText).slice(0, MAX_TRANS_GLYPHS_PER_RING_LINE)) {
                    if (/^\s+$/.test(ch)) continue;
                    rasterCache.enqueueSingleLinePrewarm({
                        text: ch,
                        fontSpec: translationSpec,
                        fontPx: translationFontPx,
                        letterSpacingPx: translationFontPx * CLADDAGH_LETTER_SPACING_EM,
                        padPx: transPadPx,
                    });
                }
            }
        }
    }, [
        showText,
        lines,
        centerLineIndex,
        baseFontSize,
        fontSpec,
        showRingTranslation,
        preferRomanization,
        translationFontPx,
        translationSpec,
        rasterCache,
    ]);

    const glyphMeshRefs = useRef<Array<Array<THREE.Mesh | null>>>(
        RING_SLOT_INDICES.map(() => GLYPH_SLOT_INDICES.map(() => null)),
    );
    const transMeshRefs = useRef<Array<Array<THREE.Mesh | null>>>(
        RING_SLOT_INDICES.map(() => TRANS_SLOT_INDICES.map(() => null)),
    );

    const isRawScaleRef = useRef(false);
    const audioSpringRef = useRef({
        bassPos: 0,
        bassVel: 0,
        vocalPos: 0,
        vocalVel: 0,
        chorusGlow: 0,
    });
    const axisMeshRef = useRef<THREE.Mesh>(null);
    const axisMatRef = useRef<THREE.MeshBasicMaterial>(null);

    const primaryHex = theme.primaryColor || '#ffffff';
    const highlightHex = theme.accentColor || primaryHex;
    const primaryColObj = useMemo(() => new THREE.Color(primaryHex), [primaryHex]);
    const defaultHiColObj = useMemo(() => new THREE.Color(highlightHex), [highlightHex]);
    const toAxisColObj = useMemo(() => {
        let toHex = theme.accentColor || '#ffffff';
        if (toHex === primaryHex && theme.secondaryColor) toHex = theme.secondaryColor;
        if (toHex === primaryHex) toHex = '#ffffff';
        return new THREE.Color(toHex);
    }, [primaryHex, theme.accentColor, theme.secondaryColor]);

    const customColCache = useMemo(() => new Map<string, THREE.Color>(), []);
    const workBodyCol = useMemo(() => new THREE.Color(), []);
    const workCoreCol = useMemo(() => new THREE.Color(), []);
    const workAxisCol = useMemo(() => new THREE.Color(), []);

    const getColorObj = (hex: string): THREE.Color => {
        let c = customColCache.get(hex);
        if (!c) {
            c = new THREE.Color(hex);
            customColCache.set(hex, c);
        }
        return c;
    };

    const previousTimeRef = useRef(currentTime.get());
    const holdResetFrameRef = useRef(false);
    const stageGroupRef = useRef<THREE.Group>(null);
    const mountAgeRef = useRef(0);

    useFrame((state, rawDelta) => {
        rasterCache.pumpPrewarm(state.gl, 1.35);

        const dt = Math.min(Math.max(rawDelta, 1 / 240), 0.05);
        mountAgeRef.current = Math.min(0.8, mountAgeRef.current + dt);
        const mountEase = 1 - Math.pow(1 - mountAgeRef.current / 0.8, 3);
        const mountBlurPx = (1 - mountEase) * 6.5;
        if (stageGroupRef.current) {
            stageGroupRef.current.scale.setScalar(0.96 + 0.04 * mountEase);
        }
        const latestTime = currentTime.get();

        if (shouldHoldCladdaghFrameForPlaybackReset(previousTimeRef.current, latestTime, centerLineIndex)) {
            holdResetFrameRef.current = true;
        }
        previousTimeRef.current = latestTime;
        if (holdResetFrameRef.current && centerLineIndex > 0) {
            return;
        }
        holdResetFrameRef.current = false;

        // 1. 切句自转弹簧 (stiffness 55, damping 14, mass 0.9)
        const sp = springStateRef.current;
        const subDt = dt * 0.5;
        for (let s = 0; s < 2; s += 1) {
            const force = (sp.target - sp.pos) * 55 - sp.vel * 14;
            sp.vel += (force / 0.9) * subDt;
            sp.pos += sp.vel * subDt;
        }
        lineOffsetRef.current = sp.pos;
        const curLineOffset = sp.pos;

        // 2. 低音与人声弹簧 + 中心轴线
        const normalizePower = (raw: number): number => {
            if (!Number.isFinite(raw)) return 0;
            if (raw > 1.0) isRawScaleRef.current = true;
            return Math.max(0, Math.min(1, isRawScaleRef.current ? raw / 255 : raw));
        };

        const rawBass = paused ? 0 : normalizePower(audioBands.bass.get());
        const rawVocal = paused ? 0 : normalizePower(audioBands.vocal.get());
        const aud = audioSpringRef.current;

        for (let s = 0; s < 2; s += 1) {
            aud.bassVel += ((rawBass - aud.bassPos) * 150 - aud.bassVel * 25) * subDt;
            aud.bassPos += aud.bassVel * subDt;
            aud.vocalVel += ((rawVocal - aud.vocalPos) * 120 - aud.vocalVel * 24) * subDt;
            aud.vocalPos += aud.vocalVel * subDt;
        }
        const bassPower = paused ? 0 : clamp(aud.bassPos, 0, 1);
        const vocalPower = paused ? 0 : clamp(aud.vocalPos, 0, 1);
        aud.chorusGlow = THREE.MathUtils.damp(aud.chorusGlow, isChorus ? 1.0 : 0.0, 6.0, dt);

        if (axisMeshRef.current && axisMatRef.current) {
            if (!claddaghTuning.showAxisLine) {
                axisMeshRef.current.visible = false;
            } else {
                axisMeshRef.current.visible = true;
                const colorPower = Math.max(bassPower, vocalPower);
                const colorRatio = Math.min(1.0, Math.max(0, colorPower - 0.02) / 0.58);
                const alpha = 0.2 + 0.75 * colorRatio;

                workAxisCol.copy(primaryColObj).lerp(toAxisColObj, colorRatio);
                axisMatRef.current.color.copy(workAxisCol);
                axisMatRef.current.opacity = Math.min(1, alpha + aud.chorusGlow * 0.12) * mountEase;

                const bassSqr = bassPower * bassPower;
                const baseW = 300 * STAGE_PX_TO_METER;
                const baseH = (22 + aud.chorusGlow * 18) * STAGE_PX_TO_METER;
                axisMeshRef.current.scale.set(baseW * (1.0 + bassSqr * 1.5), baseH * (1.0 + bassSqr * 0.5), 1);
                axisMeshRef.current.rotation.set(0, 0, -(centerNormalTiltDeg * Math.PI) / 180);
            }
        }

        // 3. 更新 4 个环形行槽位的全部字素与翻译字素
        const intensity = theme.animationIntensity || 'normal';
        const intensityMultiplier = intensity === 'calm' ? 0.08 : intensity === 'chaotic' ? 0.95 : 0.25;
        const maxScale = intensity === 'calm' ? 1.08 : intensity === 'chaotic' ? 1.95 : 1.25;
        const scaleFactor = Math.min(1 + bassPower * intensityMultiplier, maxScale);
        const currentRx = Rx * scaleFactor;
        const currentDepthM = ringDepthM * Math.min(scaleFactor, 1.35);

        const R_ref = currentRx;
        const R_major = currentRx;
        const R_minor = currentRx * 0.09;
        const thetaRot = -((claddaghTuning.ellipseTiltDeg ?? 45) * Math.PI) / 180;
        const cosTheta = Math.cos(thetaRot);
        const sinTheta = Math.sin(thetaRot);
        const maxVisibleDist = currentRx * 0.48;
        const absStageZ = Math.abs(STAGE_Z);
        const focusScaleRatio = claddaghTuning.focusScaleRatio;

        const baseActiveLine = lines[renderBaseIndex];
        const baseNextLine = lines[renderBaseIndex + 1];
        const activeRenderEnd = baseActiveLine
            ? Math.max(
                baseActiveLine.renderHints?.renderEndTime ?? baseActiveLine.endTime,
                baseNextLine ? baseNextLine.startTime - CLADDAGH_NEXT_LINE_ENTRY_LEAD_SECONDS : baseActiveLine.endTime + 10.0,
            )
            : undefined;
        const activeWordOffset = getLineWordOffset(activeSpacingInfo, latestTime, activeRenderEnd);
        const activeLineProgress = getLinePlaybackProgress(activeSpacingInfo, latestTime, activeRenderEnd);
        const backOrbitFollow = Math.PI
            * CLADDAGH_BACK_ORBIT_FOLLOW_RATIO
            * (1 - Math.pow(1 - activeLineProgress, 1.35));

        const currentCenterLine = lines[centerLineIndex];
        const currentLen = currentCenterLine ? getVisualLength(currentCenterLine.fullText) : 0;

        for (let slotIdx = 0; slotIdx < RING_LINE_POOL_COUNT; slotIdx += 1) {
            const slotData = slotAssignments[slotIdx];
            const gMeshes = glyphMeshRefs.current[slotIdx];
            const tMeshes = transMeshRefs.current[slotIdx];
            const gMats = glyphPoolMaterials[slotIdx];
            const tMats = transPoolMaterials[slotIdx];

            if (!slotData || !showText) {
                for (let i = 0; i < MAX_GLYPHS_PER_RING_LINE; i += 1) {
                    const m = gMeshes[i];
                    if (m) m.visible = false;
                }
                for (let i = 0; i < MAX_TRANS_GLYPHS_PER_RING_LINE; i += 1) {
                    const m = tMeshes[i];
                    if (m) m.visible = false;
                }
                continue;
            }

            const { line, lineIndex, glyphs, transGlyphs } = slotData;
            const isUpcomingLine = lineIndex > centerLineIndex;
            const upcomingEntryProgress = isUpcomingLine
                ? clamp(
                    (latestTime - (line.startTime - CLADDAGH_NEXT_LINE_ENTRY_LEAD_SECONDS)) / CLADDAGH_NEXT_LINE_ENTRY_LEAD_SECONDS,
                    0,
                    1,
                )
                : 0;
            const lineDiffFromCenter = Math.abs(curLineOffset - lineIndex * Math.PI) / Math.PI;
            const activeLineFactor = Math.max(0, 1 - lineDiffFromCenter);

            let lengthFadeFactor = 1.0;
            let lengthScaleFactor = 1.0;
            if (lineIndex > centerLineIndex && currentLen > 10) {
                const targetLen = getVisualLength(line.fullText);
                const fadeStrength = clamp((currentLen - 10) / 8, 0, 1);
                const targetStrength = clamp((targetLen - 5) / 5, 0.4, 1);
                const combinedStrength = fadeStrength * targetStrength;
                const transitionProgress = clamp((lineDiffFromCenter - 0.4) / 0.5, 0, 1);
                lengthFadeFactor = 1.0 - combinedStrength * transitionProgress;
                lengthScaleFactor = 1.0 - combinedStrength * 0.25 * transitionProgress;
            }

            const nextLine = lines[lineIndex + 1];
            const ownRenderEnd = Math.max(
                line.renderHints?.renderEndTime ?? line.endTime,
                nextLine ? nextLine.startTime - CLADDAGH_NEXT_LINE_ENTRY_LEAD_SECONDS : line.endTime + 10.0,
            );
            const ownWordOffset = getLineWordOffset(glyphs, latestTime, ownRenderEnd);

            let wordOffset = ownWordOffset;
            if (lineIndex >= centerLineIndex) {
                const backFollowFactor = lineIndex > centerLineIndex ? 1 : clamp(lineDiffFromCenter, 0, 1);
                wordOffset += (activeWordOffset * CLADDAGH_BACK_FOLLOW_RATIO + backOrbitFollow) * backFollowFactor;
            }

            // 更新主字素槽位
            for (let i = 0; i < MAX_GLYPHS_PER_RING_LINE; i += 1) {
                const mesh = gMeshes[i];
                if (!mesh) continue;
                if (i >= glyphs.length) {
                    mesh.visible = false;
                    continue;
                }

                const item = glyphs[i];
                if (!item.raster) {
                    mesh.visible = false;
                    continue;
                }

                const psi = lineIndex * Math.PI + item.nominalAngle - curLineOffset - wordOffset;
                const deltaDist = psi * R_ref;
                const thetaCurve = deltaDist / R_major;

                // 防止超长句首尾跨越超过 ±195° 在环面同一位置自身叠字
                if (Math.abs(thetaCurve) > Math.PI * 1.08) {
                    mesh.visible = false;
                    continue;
                }

                const localCos = Math.cos(thetaCurve);
                const D = (localCos + 1) / 2;
                const spacingFactor = 0.35 + 0.65 * Math.pow(D, 1.2);

                const rawX = Math.sin(thetaCurve) * R_major * spacingFactor;
                let rawY = localCos * R_minor;
                if (line.isChorus) {
                    const staggerAmount = baseFontSize * (0.06 + bassPower * 0.12);
                    rawY += (i % 2 === 0 ? 1 : -1) * staggerAmount;
                }

                const xCss = rawX * cosTheta - rawY * sinTheta;
                const yCss = rawX * sinTheta + rawY * cosTheta;

                const tangentX = Math.cos(thetaCurve) * R_major;
                const tangentY = -Math.sin(thetaCurve) * R_minor;
                const rotatedTangentX = tangentX * cosTheta - tangentY * sinTheta;
                const rotatedTangentY = tangentX * sinTheta + tangentY * cosTheta;
                const tangentAngle = normalizeReadableAngle((Math.atan2(rotatedTangentY, rotatedTangentX) * 180) / Math.PI);

                const distRatio = Math.min(1, Math.abs(deltaDist) / maxVisibleDist);
                const F = activeLineFactor * Math.pow(1 - distRatio, 1.8);

                const distanceOpacity = 0.68 + 0.32 * Math.pow(D, 1.9);
                let finalOpacity = (0.35 + 0.65 * Math.pow(D, 1.5) * (0.35 + 0.65 * F)) * distanceOpacity;
                finalOpacity *= clamp(2 - lineDiffFromCenter, 0, 1);

                if (lineIndex < centerLineIndex) {
                    finalOpacity *= Math.max(0, 1 - lineDiffFromCenter);
                }
                finalOpacity *= lengthFadeFactor;
                if (isUpcomingLine) {
                    finalOpacity *= 0.18 + 0.82 * upcomingEntryProgress;
                }
                if (lineDiffFromCenter > 0.02) {
                    const progress = clamp((lineDiffFromCenter - 0.3) / 0.6, 0, 1);
                    const cosThreshold = 1.0 - 1.2 * progress;
                    if (localCos > cosThreshold) {
                        finalOpacity *= clamp(1.0 - (localCos - cosThreshold) / 0.15, 0, 1);
                    }
                }
                if (Math.abs(thetaCurve) > Math.PI * 0.92) {
                    finalOpacity *= clamp((Math.PI * 1.08 - Math.abs(thetaCurve)) / (Math.PI * 0.16), 0, 1);
                }

                let charProgress = 0;
                if (latestTime >= item.endTime) {
                    charProgress = 1;
                } else if (latestTime > item.startTime) {
                    const dur = item.endTime - item.startTime;
                    charProgress = dur > 0 ? (latestTime - item.startTime) / dur : 1;
                }

                const hiCol = item.charColor ? getColorObj(item.charColor) : defaultHiColObj;
                let currentAlpha = 0.55;
                let flashPop = 0;
                if (charProgress >= 1) {
                    workBodyCol.copy(hiCol);
                    currentAlpha = 1.0;
                } else if (charProgress > 0) {
                    const progressFactor = Math.min(1, charProgress * 15.0);
                    currentAlpha = 0.55 + 0.45 * progressFactor;
                    workBodyCol.copy(primaryColObj).lerp(hiCol, progressFactor);
                    if (charProgress < 0.4) {
                        flashPop = Math.pow(1 - charProgress / 0.4, 2.0) * 0.65;
                    }
                } else {
                    workBodyCol.copy(primaryColObj);
                }

                const combinedAlpha = finalOpacity * currentAlpha * mountEase;
                if (combinedAlpha <= 0.004) {
                    mesh.visible = false;
                    continue;
                }

                const scale2D = (0.22 + 0.98 * Math.pow(D, 1.5))
                    * (1.0 + focusScaleRatio * F)
                    * lengthScaleFactor
                    * item.scaleFactor;
                const blurPx = Math.max(mountBlurPx, 8.0 * (1 - D) * (1 - 0.5 * F));
                const tiltAngleDeg = clamp(tangentAngle * (0.4 + 0.6 * D), -38, 38);

                const zOffsetM = localCos * currentDepthM;
                const perspComp = (absStageZ - zOffsetM) / absStageZ;

                mesh.visible = true;
                mesh.position.set(
                    xCss * STAGE_PX_TO_METER * perspComp,
                    -yCss * STAGE_PX_TO_METER * perspComp,
                    zOffsetM,
                );
                mesh.rotation.set(0, 0, -(tiltAngleDeg * Math.PI) / 180);
                mesh.renderOrder = Math.round(20 + localCos * 12);

                const worldScale = STAGE_PX_TO_METER * scale2D * perspComp;
                mesh.scale.set(
                    item.raster.paddedWidthPx * worldScale,
                    item.raster.paddedHeightPx * worldScale,
                    1,
                );

                const baseGlow = line.isChorus
                    ? (36 + bassPower * 24) * Math.pow(F, 1.5)
                    : 24 * Math.pow(F, 2.0);
                const currentGlowRadius = baseGlow * (1.0 + flashPop);
                const shadowFade = clamp((currentGlowRadius - 0.5) / 2.0, 0, 1);

                workCoreCol.copy(workBodyCol).lerp(primaryColObj, 0.65);

                const u = gMats[i].uniforms as SpatialTextMaterialUniforms;
                if (u.uMap.value !== item.raster.texture) {
                    u.uMap.value = item.raster.texture;
                }
                u.uTexSize.value.set(item.raster.paddedWidthPx, item.raster.paddedHeightPx);
                u.uBodyColor.value.copy(workBodyCol);
                u.uOpacity.value = combinedAlpha;
                u.uBlurPx.value = blurPx;
                u.uGlowColor.value.copy(workBodyCol);
                u.uGlowCoreColor.value.copy(workCoreCol);
                u.uGlowStrength.value = currentGlowRadius > 0.5 ? shadowFade * (line.isChorus ? 1.15 : 0.92) : 0;
                u.uGlowRadiusPx.value = Math.min(48, currentGlowRadius * (line.isChorus ? 1.25 : 1.0));
                u.uCoreStrength.value = line.isChorus ? 0.65 : 0;
                u.uSweepCenterU.value = -1;
            }

            // 更新环上副字幕字素槽位（与主歌词共轨倾斜、小一号且亮度克制）
            const transLen = transGlyphs.length;
            const gapPx = baseFontSize * 0.62 * (1 + focusScaleRatio * 0.5)
                + translationFontPx * 0.82
                + (line.isChorus ? baseFontSize * 0.14 : 0);
            const sungGlyphs = transLen > 0
                ? getLinePlaybackProgress(glyphs, latestTime, ownRenderEnd) * transLen
                : 0;
            const subtitleOpacityScale = (subtitleOverlayOpacity !== undefined && Number.isFinite(subtitleOverlayOpacity))
                ? (subtitleOverlayOpacity >= DEFAULT_SUBTITLE_OVERLAY_OPACITY
                    ? 1 + (Math.min(1, subtitleOverlayOpacity) - DEFAULT_SUBTITLE_OVERLAY_OPACITY) * 0.45
                    : Math.max(0.2, subtitleOverlayOpacity / DEFAULT_SUBTITLE_OVERLAY_OPACITY))
                : 1;

            for (let i = 0; i < MAX_TRANS_GLYPHS_PER_RING_LINE; i += 1) {
                const mesh = tMeshes[i];
                if (!mesh) continue;
                if (i >= transLen) {
                    mesh.visible = false;
                    continue;
                }

                const item = transGlyphs[i];
                if (!item.raster) {
                    mesh.visible = false;
                    continue;
                }

                const psi = lineIndex * Math.PI + item.nominalAngle - curLineOffset - wordOffset;
                const deltaDist = psi * R_ref;
                const thetaCurve = deltaDist / R_major;
                if (Math.abs(thetaCurve) > Math.PI * 1.08) {
                    mesh.visible = false;
                    continue;
                }

                const localCos = Math.cos(thetaCurve);
                const D = (localCos + 1) / 2;
                const depthScale = 0.22 + 0.98 * Math.pow(D, 1.5);
                const spacingFactor = 0.35 + 0.65 * Math.pow(D, 1.2);
                const rawX = Math.sin(thetaCurve) * R_major * spacingFactor;
                const rawY = localCos * R_minor + gapPx * depthScale;
                const xCss = rawX * cosTheta - rawY * sinTheta;
                const yCss = rawX * sinTheta + rawY * cosTheta;

                const tangentX = Math.cos(thetaCurve) * R_major;
                const tangentY = -Math.sin(thetaCurve) * R_minor;
                const tangentAngle = normalizeReadableAngle(
                    (Math.atan2(tangentX * sinTheta + tangentY * cosTheta, tangentX * cosTheta - tangentY * sinTheta) * 180) / Math.PI,
                );

                const F = activeLineFactor * Math.pow(1 - Math.min(1, Math.abs(deltaDist) / maxVisibleDist), 1.8);
                let opacity = (0.35 + 0.65 * Math.pow(D, 1.5) * (0.35 + 0.65 * F)) * (0.68 + 0.32 * Math.pow(D, 1.9));
                opacity *= clamp(2 - lineDiffFromCenter, 0, 1) * lengthFadeFactor * 0.9;
                if (lineIndex < centerLineIndex) opacity *= Math.max(0, 1 - lineDiffFromCenter);
                if (isUpcomingLine) opacity *= 0.18 + 0.82 * upcomingEntryProgress;
                if (lineDiffFromCenter > 0.02) {
                    const cosThreshold = 1.0 - 1.2 * clamp((lineDiffFromCenter - 0.3) / 0.6, 0, 1);
                    if (localCos > cosThreshold) opacity *= clamp(1.0 - (localCos - cosThreshold) / 0.15, 0, 1);
                }
                if (Math.abs(thetaCurve) > Math.PI * 0.92) {
                    opacity *= clamp((Math.PI * 1.08 - Math.abs(thetaCurve)) / (Math.PI * 0.16), 0, 1);
                }

                const sung = clamp(sungGlyphs - i, 0, 1);
                const transAlphaFactor = Math.min(0.72, (0.36 + 0.28 * sung) * subtitleOpacityScale);
                const finalAlpha = opacity * transAlphaFactor * mountEase;
                if (finalAlpha <= 0.004) {
                    mesh.visible = false;
                    continue;
                }

                const scale2D = depthScale * (1 + focusScaleRatio * 0.35 * F) * lengthScaleFactor * item.scaleFactor;
                const blurPx = Math.max(mountBlurPx, 8.0 * (1 - D) * (1 - 0.5 * F));
                const tiltAngleDeg = clamp(tangentAngle * (0.4 + 0.6 * D), -38, 38);

                const zOffsetM = localCos * currentDepthM;
                const perspComp = (absStageZ - zOffsetM) / absStageZ;

                mesh.visible = true;
                mesh.position.set(
                    xCss * STAGE_PX_TO_METER * perspComp,
                    -yCss * STAGE_PX_TO_METER * perspComp,
                    zOffsetM,
                );
                mesh.rotation.set(0, 0, -(tiltAngleDeg * Math.PI) / 180);
                mesh.renderOrder = Math.round(19 + localCos * 12);

                const worldScale = STAGE_PX_TO_METER * scale2D * perspComp;
                mesh.scale.set(
                    item.raster.paddedWidthPx * worldScale,
                    item.raster.paddedHeightPx * worldScale,
                    1,
                );

                const baseGlow = line.isChorus
                    ? (36 + bassPower * 24) * Math.pow(F, 1.5)
                    : 24 * Math.pow(F, 2.0);
                const currentGlowRadius = Math.min(16, baseGlow * 0.5);

                workBodyCol.copy(primaryColObj).lerp(defaultHiColObj, sung);
                const u = tMats[i].uniforms as SpatialTextMaterialUniforms;
                if (u.uMap.value !== item.raster.texture) {
                    u.uMap.value = item.raster.texture;
                }
                u.uTexSize.value.set(item.raster.paddedWidthPx, item.raster.paddedHeightPx);
                u.uBodyColor.value.copy(workBodyCol);
                u.uOpacity.value = finalAlpha;
                u.uBlurPx.value = blurPx;
                u.uGlowColor.value.copy(workBodyCol);
                u.uGlowCoreColor.value.copy(workBodyCol);
                u.uGlowStrength.value = currentGlowRadius > 0.5 ? 0.22 * sung * F : 0;
                u.uGlowRadiusPx.value = currentGlowRadius;
                u.uCoreStrength.value = 0;
                u.uSweepCenterU.value = -1;
            }
        }
    });

    const stageOffsetXM = (positionX / 100) * VIRTUAL_STAGE_W * STAGE_PX_TO_METER;
    const stageOffsetYM = -(positionY / 100) * VIRTUAL_STAGE_H * STAGE_PX_TO_METER;

    return (
        <group>
            <group ref={stageGroupRef} position={[stageOffsetXM, STAGE_CENTER_Y + stageOffsetYM, STAGE_Z]}>
                <mesh
                    ref={axisMeshRef}
                    geometry={sharedPlaneGeom}
                    visible={claddaghTuning.showAxisLine}
                    renderOrder={20}
                    raycast={() => null}
                >
                    <meshBasicMaterial
                        ref={axisMatRef}
                        map={axisTexture}
                        transparent
                        opacity={0.25}
                        depthWrite={false}
                        toneMapped={false}
                    />
                </mesh>

                {RING_SLOT_INDICES.map(slotIdx => (
                    <group key={`claddagh-ring-slot-${slotIdx}`}>
                        {GLYPH_SLOT_INDICES.map(gi => (
                            <mesh
                                key={`clad-g-${slotIdx}-${gi}`}
                                ref={el => { glyphMeshRefs.current[slotIdx][gi] = el; }}
                                geometry={sharedPlaneGeom}
                                material={glyphPoolMaterials[slotIdx][gi]}
                                visible={false}
                                raycast={() => null}
                            />
                        ))}
                        {TRANS_SLOT_INDICES.map(ti => (
                            <mesh
                                key={`clad-t-${slotIdx}-${ti}`}
                                ref={el => { transMeshRefs.current[slotIdx][ti] = el; }}
                                geometry={sharedPlaneGeom}
                                material={transPoolMaterials[slotIdx][ti]}
                                visible={false}
                                raycast={() => null}
                            />
                        ))}
                    </group>
                ))}
            </group>
        </group>
    );
};
