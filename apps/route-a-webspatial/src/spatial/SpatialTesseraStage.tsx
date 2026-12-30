import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { Line, Word } from '../types';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import { useVisualizerRuntime } from '../components/visualizer/runtime';
import { resolveWordColor } from '../components/visualizer/wordColoring';
import { resolveGlowWordRenderProfile, type GlowWordRenderProfile } from '../components/visualizer/glowWordTiming';
import {
    computeTesseraZeroOverlapLayout,
    resolveTesseraEffectiveMode,
    resolveTesseraTimedWords,
    type TesseraHairline,
} from '../components/visualizer/tessera/tesseraLayout';
import tesseraTuning from '../components/visualizer/tessera/tuning';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../utils/fontStacks';
import { splitLyricGraphemes } from '../utils/lyrics/graphemeTiming';
import { getLineRenderEndTime } from '../utils/lyrics/renderHints';
import {
    STAGE_PX_TO_METER,
    SpatialTextRasterCache,
    createSpatialRippleRingTexture,
    createSpatialTextMaterial,
    type SpatialSingleLineRaster,
    type SpatialTextMaterialUniforms,
} from './spatialLyricRaster';
import { SpatialSubtitleOverlay3D } from './SpatialSubtitleOverlay3D';
import { resolveLineHandoffTime, useLineDeckTransition } from './useLineDeckTransition';

// src/spatial/SpatialTesseraStage.tsx
// 「织象 (tessera)」原生 3D VR 空间舞台：
// - 直接共享 2D `computeTesseraZeroOverlapLayout`（微弧满版 / 四象限纵横十字 / 心象自由星云，AABB 零重叠保证）；
// - 严格零提前浮现（now < word.startTime 时完全隐藏），整词心象光学对焦 + R/G/B 真高斯光晕（无扫光）；
// - 竖排中文主脊拆为垂直叠放单字槽位共享同一词时序，100% 兼容三通道真高斯柔焦与外发光着色器；
// - A/B 双缓冲预分配对象池，90Hz 切句零节点增删与卡顿。

export interface SpatialTesseraStageProps {
    visualizerProps: VisualizerSharedProps;
}

const VIRTUAL_VIEWPORT = { width: 1180, height: 760 } as const;
const STAGE_Z = -2.48;
const STAGE_FOCUS_Y_M = 0.25;
const SUBTITLE_ANCHOR = { position: [0, -0.30, -2.18] as [number, number, number] };
const PX_TO_M = STAGE_PX_TO_METER * 0.96;

const MAX_SLOTS_PER_DECK = 64;
const MAX_RIPPLES_PER_DECK = 10;
const MAX_HAIRLINES_PER_DECK = 4;
const DECK_INDICES = [0, 1] as const;
const SLOT_INDICES = Array.from({ length: MAX_SLOTS_PER_DECK }, (_, i) => i);
const RIPPLE_INDICES = Array.from({ length: MAX_RIPPLES_PER_DECK }, (_, i) => i);
const HAIRLINE_INDICES = Array.from({ length: MAX_HAIRLINES_PER_DECK }, (_, i) => i);

interface TesseraSlotDescriptor {
    id: string;
    word: Word;
    raster: SpatialSingleLineRaster;
    cx: number;
    cy: number;
    zOffsetM: number;
    fontPx: number;
    rotDeg: number;
    isHero: boolean;
    peakScale: number;
    driftX: number;
    driftY: number;
    wordColor: THREE.Color;
    rippleHost: boolean;
}

interface TesseraDeckStageData {
    lineKey: string;
    line: Line;
    lineEndTime: number;
    isChorus: boolean;
    renderProfile: GlowWordRenderProfile | null;
    slots: TesseraSlotDescriptor[];
    hairlines: TesseraHairline[];
}

interface SlotAnim3D {
    alpha: number;
    scale: number;
    blur: number;
    drift: number;
    activeMix: number;
    z: number;
}

const resolveGlowEnv = (time: number, start: number, end: number, lineEnd: number): number => {
    if (time < start) return 0;
    const rise = Math.max(0.06, (end - start) * 0.28);
    if (time <= start + rise) {
        const p = (time - start) / rise;
        return 1 - Math.pow(1 - p, 3);
    }
    if (time <= end) return 1.0;
    const tail = Math.max(0.45, Math.min(0.95, lineEnd - end + 0.35));
    const rem = 1 - Math.min(1, (time - end) / tail);
    return rem * rem;
};

export const SpatialTesseraStage: React.FC<SpatialTesseraStageProps> = ({ visualizerProps }) => {
    const { gl } = useThree();
    const {
        currentTime,
        currentLineIndex,
        lines,
        theme,
        subtitleTheme,
        audioPower,
        showText = true,
        lyricsFontScale = 1,
        subtitleFontScale = 1,
        subtitleOverlayOpacity,
        subtitleOverlayBackground,
        subtitleUpcomingLyricsBlur,
        hideTranslationSubtitle = false,
        subtitleOverlayLayout,
        paused = false,
        staticMode = false,
        seed,
        visualizerTunings,
    } = visualizerProps;

    const tuning = tesseraTuning.read(visualizerTunings);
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

    const rasterCache = useMemo(() => new SpatialTextRasterCache(), []);
    const rippleTexture = useMemo(() => createSpatialRippleRingTexture(), []);
    const unitPlane = useMemo(() => new THREE.PlaneGeometry(1, 1), []);

    // Pre-allocate A/B deck ShaderMaterials once
    const deckMaterials = useMemo(() => [
        Array.from({ length: MAX_SLOTS_PER_DECK }, () => createSpatialTextMaterial()),
        Array.from({ length: MAX_SLOTS_PER_DECK }, () => createSpatialTextMaterial()),
    ], []);

    useEffect(() => {
        return () => {
            rasterCache.disposeAll();
            rippleTexture.dispose();
            unitPlane.dispose();
            deckMaterials.forEach(list => list.forEach(m => m.dispose()));
        };
    }, [rasterCache, rippleTexture, unitPlane, deckMaterials]);

    const fontStack = useMemo(() => resolveThemeFontStack(theme), [theme]);
    const fontWeight = useMemo(() => resolveThemeFontWeight(theme, 700), [theme]);

    const preparedStage = useMemo<TesseraDeckStageData | null>(() => {
        if (!activeLine) return null;
        const timedWords = resolveTesseraTimedWords(activeLine);
        if (timedWords.length === 0) return null;

        const effectiveMode = resolveTesseraEffectiveMode(
            tuning.layoutMode,
            lines,
            currentLineIndex,
            activeLine,
            timedWords.length,
            seed ?? 0,
        );

        const layout = computeTesseraZeroOverlapLayout({
            line: activeLine,
            words: timedWords,
            mode: effectiveMode,
            stageWidthPx: VIRTUAL_VIEWPORT.width,
            stageHeightPx: VIRTUAL_VIEWPORT.height,
            fontStack,
            baseWeight: fontWeight,
            fontScale: lyricsFontScale * tuning.fontScale,
        });

        const slots: TesseraSlotDescriptor[] = [];
        const accentBase = theme.accentColor || '#74d8ff';

        for (const pl of layout.placements) {
            if (slots.length >= MAX_SLOTS_PER_DECK) break;
            const fontSpec = `${pl.fontWeight} ${pl.fontPx}px ${fontStack}`;
            const padPx = Math.max(30, Math.ceil(pl.fontPx * 0.62));
            const wordColor = new THREE.Color(resolveWordColor(pl.word.text, theme.wordColors, accentBase));

            if (pl.vertical) {
                const chars = splitLyricGraphemes(pl.word.text);
                const stepPx = pl.fontPx * 1.08;
                const startY = pl.cy - ((chars.length - 1) * stepPx) * 0.5;
                chars.forEach((ch, ci) => {
                    if (slots.length >= MAX_SLOTS_PER_DECK) return;
                    const raster = rasterCache.getSingleLine({
                        text: ch,
                        fontSpec,
                        fontPx: pl.fontPx,
                        padPx,
                    });
                    slots.push({
                        id: `${pl.id}|v${ci}`,
                        word: pl.word,
                        raster,
                        cx: pl.cx,
                        cy: startY + ci * stepPx,
                        zOffsetM: pl.zOffsetM,
                        fontPx: pl.fontPx,
                        rotDeg: 0,
                        isHero: pl.isHero,
                        peakScale: pl.peakScale,
                        driftX: pl.driftX,
                        driftY: pl.driftY,
                        wordColor,
                        rippleHost: ci === Math.floor(chars.length / 2),
                    });
                });
            } else {
                const raster = rasterCache.getSingleLine({
                    text: pl.word.text,
                    fontSpec,
                    fontPx: pl.fontPx,
                    padPx,
                });
                slots.push({
                    id: pl.id,
                    word: pl.word,
                    raster,
                    cx: pl.cx,
                    cy: pl.cy,
                    zOffsetM: pl.zOffsetM,
                    fontPx: pl.fontPx,
                    rotDeg: pl.rotDeg,
                    isHero: pl.isHero,
                    peakScale: pl.peakScale,
                    driftX: pl.driftX,
                    driftY: pl.driftY,
                    wordColor,
                    rippleHost: true,
                });
            }
        }

        return {
            lineKey: `${activeLine.startTime.toFixed(4)}|${effectiveMode}|${activeLine.fullText}|${(lyricsFontScale * tuning.fontScale).toFixed(2)}`,
            line: activeLine,
            lineEndTime: getLineRenderEndTime(activeLine),
            isChorus: Boolean(activeLine.isChorus),
            renderProfile: resolveGlowWordRenderProfile(activeLine),
            slots,
            hairlines: layout.hairlines.slice(0, MAX_HAIRLINES_PER_DECK),
        };
    }, [
        activeLine,
        tuning.layoutMode,
        tuning.fontScale,
        lines,
        currentLineIndex,
        seed,
        fontStack,
        fontWeight,
        lyricsFontScale,
        theme.accentColor,
        theme.wordColors,
        rasterCache,
    ]);

    // Idle prewarm for next line's words
    useEffect(() => {
        const next = nextLines[0] ?? upcomingLine;
        if (!showText || !next) return;
        const words = resolveTesseraTimedWords(next);
        const fPx = Math.round(42 * lyricsFontScale * tuning.fontScale);
        const fontSpec = `${fontWeight} ${fPx}px ${fontStack}`;
        const padPx = Math.max(30, Math.ceil(fPx * 0.62));
        for (const w of words.slice(0, 14)) {
            rasterCache.enqueueSingleLinePrewarm({ text: w.text, fontSpec, fontPx: fPx, padPx });
        }
    }, [nextLines, upcomingLine, showText, lyricsFontScale, tuning.fontScale, fontWeight, fontStack, rasterCache]);

    const deckCtl = useLineDeckTransition<TesseraDeckStageData>();
    const targetStage = showText ? preparedStage : null;
    deckCtl.sync(targetStage, showText);
    const handoffNextLine = nextLines[0] ?? upcomingLine;
    const handoffAt = useMemo(
        () => (activeLine ? resolveLineHandoffTime(activeLine, handoffNextLine, getLineRenderEndTime(activeLine)) : Number.POSITIVE_INFINITY),
        [activeLine, handoffNextLine],
    );
    deckCtl.setHandoff(preparedStage?.lineKey ?? '', handoffAt);

    const deckGroupRefs = useRef<(THREE.Group | null)[]>([null, null]);
    const wordMeshRefs = useRef<Array<Array<THREE.Mesh | null>>>([[], []]);
    const rippleMeshRefs = useRef<Array<Array<THREE.Mesh | null>>>([[], []]);
    const hairlineMeshRefs = useRef<Array<Array<THREE.Mesh | null>>>([[], []]);
    const deckAnimMaps = useRef<[Map<string, SlotAnim3D>, Map<string, SlotAnim3D>]>([new Map(), new Map()]);
    const primaryColorObj = useMemo(() => new THREE.Color('#f1f5f9'), []);
    const accentColorObj = useMemo(() => new THREE.Color('#74d8ff'), []);
    const workColor = useMemo(() => new THREE.Color(), []);

    useFrame((_state, rawDelta) => {
        const dt = Math.min(Math.max(rawDelta, 1 / 240), 0.05);
        const now = currentTime.get();
        rasterCache.pumpPrewarm(gl, deckCtl.prewarmBudgetMs(now));
        deckCtl.beginFrame(now, paused, showText);

        primaryColorObj.set(theme.primaryColor || '#f1f5f9');
        accentColorObj.set(theme.accentColor || '#74d8ff');

        const energy = Math.min(1, Math.max(0, (audioPower.get() || 0) / 255));
        const breathY = paused || staticMode ? 0 : Math.sin(now * 2.1) * (0.008 + energy * 0.012) * tuning.motionAmount;

        const alphaLerp = 1 - Math.exp(-26 * dt);
        const geomLerp = 1 - Math.exp(-16 * dt);
        const driftLerp = 1 - Math.exp(-4.5 * dt);

        for (const deckIdx of DECK_INDICES) {
            const grp = deckGroupRefs.current[deckIdx];
            if (!grp) continue;
            const stageData = deckCtl.decks[deckIdx].stageData;
            const visible = deckCtl.step(deckIdx, dt);
            if (!visible || !stageData) {
                grp.visible = false;
                continue;
            }

            grp.visible = true;
            grp.position.set(0, STAGE_FOCUS_Y_M + breathY, STAGE_Z + deckCtl.pose.z);
            grp.scale.setScalar(deckCtl.pose.scale);

            const lineOpacity = deckCtl.opacity[deckIdx].current;
            const lineBlurPx = deckCtl.blur[deckIdx].current;
            const isExiting = deckCtl.decks[deckIdx].mode === 'exiting';
            const animMap = deckAnimMaps.current[deckIdx];
            const meshList = wordMeshRefs.current[deckIdx];
            const matList = deckMaterials[deckIdx];
            const ripList = rippleMeshRefs.current[deckIdx];
            const hlList = hairlineMeshRefs.current[deckIdx];

            // 1. Hairlines (only visible after hl.triggerTime)
            for (let hi = 0; hi < MAX_HAIRLINES_PER_DECK; hi += 1) {
                const hlMesh = hlList[hi];
                if (!hlMesh) continue;
                const hl = stageData.hairlines[hi];
                if (!hl || (!staticMode && now < hl.triggerTime)) {
                    hlMesh.visible = false;
                    continue;
                }
                const grow = staticMode ? 1 : Math.min(1, (now - hl.triggerTime) / 0.28);
                const ease = 1 - Math.pow(1 - grow, 3);
                const dx = (hl.x2 - hl.x1) * PX_TO_M;
                const dy = -(hl.y2 - hl.y1) * PX_TO_M;
                const len = Math.max(0.001, Math.hypot(dx, dy) * ease);
                const ang = Math.atan2(dy, dx);
                hlMesh.visible = true;
                hlMesh.position.set(((hl.x1 + hl.x2) * 0.5) * PX_TO_M, -((hl.y1 + hl.y2) * 0.5) * PX_TO_M, -0.04);
                hlMesh.rotation.set(0, 0, ang);
                hlMesh.scale.set(len, 0.0028, 1);
                const m = hlMesh.material as THREE.MeshBasicMaterial;
                m.color.copy(accentColorObj);
                m.opacity = 0.22 * ease * lineOpacity;
            }

            // 2. Word slots
            let ripCursor = 0;
            for (let si = 0; si < MAX_SLOTS_PER_DECK; si += 1) {
                const mesh = meshList[si];
                const mat = matList[si];
                if (!mesh || !mat) continue;

                const slot = stageData.slots[si];
                if (!slot) {
                    mesh.visible = false;
                    continue;
                }

                const w = slot.word;
                let st = animMap.get(slot.id);
                if (!st) {
                    st = { alpha: 0, scale: 0.72, blur: 8.5, drift: 0, activeMix: 0, z: -0.14 };
                    animMap.set(slot.id, st);
                }

                // STRICT ZERO-PREMATURE-REVEAL: un-sung words stay 100% hidden!
                if (!staticMode && !isExiting && now < w.startTime) {
                    st.alpha = 0;
                    st.scale = 0.72;
                    st.blur = 8.5;
                    st.drift = 0;
                    st.activeMix = 0;
                    st.z = -0.14;
                    mesh.visible = false;
                    continue;
                }

                const isActive = staticMode ? true : (!isExiting && now <= w.endTime);
                const isPassed = isExiting || (!staticMode && now > w.endTime);
                const wordProg = isPassed
                    ? 1
                    : Math.min(1, Math.max(0, (now - w.startTime) / Math.max(0.01, w.endTime - w.startTime)));
                const pulse = isActive && !paused && !staticMode
                    ? 1 + Math.sin(now * 10 + w.startTime * 5) * 0.025 * tuning.motionAmount
                    : 1;

                const targetScale = isActive ? slot.peakScale * pulse : 1.0;
                const targetAlpha = isActive ? 1.0 : 0.86;
                const targetDrift = isPassed ? Math.min(1, Math.max(0, now - w.endTime) / 4.2) : 0;
                const targetMix = isActive ? 1.0 : Math.max(0, 1 - Math.max(0, now - w.endTime) / 0.75);
                const targetZ = isActive ? (slot.isHero ? 0.12 : 0.05) + slot.zOffsetM : -0.035 + slot.zOffsetM * 0.5;

                if (staticMode) {
                    st.alpha = 1;
                    st.scale = 1;
                    st.blur = 0;
                    st.drift = 0;
                    st.activeMix = 0.7;
                    st.z = targetZ;
                } else if (!isExiting) {
                    st.alpha += (targetAlpha - st.alpha) * alphaLerp;
                    st.scale += (targetScale - st.scale) * geomLerp;
                    st.blur += (0 - st.blur) * alphaLerp;
                    st.drift += (targetDrift - st.drift) * driftLerp;
                    st.activeMix += (targetMix - st.activeMix) * alphaLerp;
                    st.z += (targetZ - st.z) * geomLerp;
                }

                const outAlpha = st.alpha * lineOpacity;
                if (outAlpha < 0.01) {
                    mesh.visible = false;
                    continue;
                }

                const wx = (slot.cx + slot.driftX * st.drift * tuning.motionAmount) * PX_TO_M;
                const wy = -(slot.cy + slot.driftY * st.drift * tuning.motionAmount) * PX_TO_M;

                mesh.visible = true;
                mesh.position.set(wx, wy, st.z);
                mesh.rotation.set(0, 0, -THREE.MathUtils.degToRad(slot.rotDeg));
                mesh.scale.set(
                    slot.raster.paddedWidthPx * PX_TO_M * st.scale,
                    slot.raster.paddedHeightPx * PX_TO_M * st.scale,
                    1,
                );
                mesh.renderOrder = isActive ? (slot.isHero ? 32 : 28) : 22;

                const uniforms = mat.uniforms as SpatialTextMaterialUniforms;
                workColor.copy(primaryColorObj).lerp(slot.wordColor, st.activeMix);
                const glowEnv = staticMode || isExiting
                    ? 0
                    : resolveGlowEnv(now, w.startTime, w.endTime, stageData.lineEndTime) * tuning.glowIntensity;

                uniforms.uMap.value = slot.raster.texture;
                uniforms.uBodyColor.value.copy(workColor);
                uniforms.uLitProgress.value = -1; // Whole-word uniform Mindscape glow, ZERO sweep!
                uniforms.uSweepCenterU.value = -1;
                uniforms.uOpacity.value = outAlpha;
                uniforms.uBlurPx.value = Math.min(8.5, st.blur + lineBlurPx);
                uniforms.uGlowColor.value.copy(slot.wordColor);
                uniforms.uGlowCoreColor.value.set('#ffffff');
                uniforms.uGlowStrength.value = glowEnv * 0.92;
                uniforms.uGlowRadiusPx.value = 34;
                uniforms.uGlyphHeightPx.value = slot.fontPx;
                uniforms.uCoreStrength.value = glowEnv * 0.35;

                // Chorus ripple ring
                if (isActive && stageData.isChorus && slot.rippleHost && ripCursor < MAX_RIPPLES_PER_DECK) {
                    const rMesh = ripList[ripCursor];
                    if (rMesh) {
                        const rDiam = Math.max(0.14, slot.fontPx * PX_TO_M * (1.8 + wordProg * 1.4));
                        rMesh.visible = true;
                        rMesh.position.set(wx, wy, st.z - 0.015);
                        rMesh.scale.set(rDiam, rDiam, 1);
                        const rm = rMesh.material as THREE.MeshBasicMaterial;
                        rm.color.copy(slot.wordColor);
                        rm.opacity = 0.42 * (1 - wordProg) * lineOpacity;
                    }
                    ripCursor += 1;
                }
            }

            // Hide unused ripple slots
            for (let ri = ripCursor; ri < MAX_RIPPLES_PER_DECK; ri += 1) {
                const rMesh = ripList[ri];
                if (rMesh) rMesh.visible = false;
            }
        }
    });

    return (
        <group>
            {DECK_INDICES.map(deckIdx => (
                <group
                    key={`tessera-deck-${deckIdx}`}
                    ref={el => { deckGroupRefs.current[deckIdx] = el; }}
                    visible={false}
                >
                    {HAIRLINE_INDICES.map(hi => (
                        <mesh
                            key={`hl-${deckIdx}-${hi}`}
                            ref={el => { hairlineMeshRefs.current[deckIdx][hi] = el; }}
                            visible={false}
                            geometry={unitPlane}
                            raycast={() => null}
                        >
                            <meshBasicMaterial transparent depthWrite={false} toneMapped={false} opacity={0} />
                        </mesh>
                    ))}
                    {RIPPLE_INDICES.map(ri => (
                        <mesh
                            key={`rip-${deckIdx}-${ri}`}
                            ref={el => { rippleMeshRefs.current[deckIdx][ri] = el; }}
                            visible={false}
                            geometry={unitPlane}
                            raycast={() => null}
                        >
                            <meshBasicMaterial
                                map={rippleTexture}
                                transparent
                                depthWrite={false}
                                toneMapped={false}
                                opacity={0}
                            />
                        </mesh>
                    ))}
                    {SLOT_INDICES.map(si => (
                        <mesh
                            key={`slot-${deckIdx}-${si}`}
                            ref={el => { wordMeshRefs.current[deckIdx][si] = el; }}
                            visible={false}
                            geometry={unitPlane}
                            material={deckMaterials[deckIdx][si]}
                            raycast={() => null}
                        />
                    ))}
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
                currentTime={currentTime}
                anchor={SUBTITLE_ANCHOR}
            />
        </group>
    );
};

export default SpatialTesseraStage;
