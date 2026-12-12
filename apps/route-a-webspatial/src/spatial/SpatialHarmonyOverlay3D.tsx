import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import type { MotionValue } from 'framer-motion';
import * as THREE from 'three';
import type { Line, LyricBackgroundVocal, SubtitleContentMode, Theme } from '../types';
import {
    resolveThemeFontStack,
    resolveThemeFontWeight,
    resolveThemeTranslationFontStack,
} from '../utils/fontStacks';
import { buildLineGraphemeTimeline } from '../utils/lyrics/graphemeTiming';
import { resolveWordColor } from '../components/visualizer/wordColoring';
import {
    getLyricsBackgroundVocals,
    resolveHarmonyAlternateText,
    resolveHarmonySnapshotFromVocals,
} from '../components/visualizer/harmonyRuntime';
import {
    STAGE_PX_TO_METER,
    SpatialTextRasterCache,
    createSpatialTextMaterial,
    type SpatialSingleLineRaster,
    type SpatialTextMaterialUniforms,
} from './spatialLyricRaster';

// src/spatial/SpatialHarmonyOverlay3D.tsx
// 3D 共享顶部 TTML 背景人声 / 和声逐字扫光层（对标 2D VisualizerHarmonyOverlay.tsx）：
// - 固定预分配 2 组和声行槽位（含主和声渐进扫光字牌、可选副翻译字牌与暗场柔和光垫），零动态节点增删；
// - 利用 SpatialTextMaterial 的 uLitProgress / uUnlitBodyColor 在单张文字贴图上实现丝滑卡拉 OK 逐字点亮与 0.2s 滑入淡出。

const MAX_HARMONY_SLOTS = 2;
const SLOT_INDICES = [0, 1] as const;
const TOP_SAFE_Y = 0.72;
const TOP_SAFE_Z = -2.32;
const ROW_STEP_Y = 0.095;

export interface SpatialHarmonyOverlay3DProps {
    currentTime: MotionValue<number>;
    lines: Line[];
    showText?: boolean;
    theme: Theme;
    subtitleTheme?: Theme;
    hideTranslationSubtitle?: boolean;
    showSubtitleTranslation?: boolean;
    subtitleContentMode?: SubtitleContentMode;
    showHarmonySubtitle?: boolean;
    harmonySubtitleBackground?: boolean;
    subtitleFontScale?: number;
}

interface HarmonySlotAnim {
    boundKey: string;
    vocal: LyricBackgroundVocal | null;
    mainRaster: SpatialSingleLineRaster | null;
    altRaster: SpatialSingleLineRaster | null;
    graphemeTimings: ReturnType<typeof buildLineGraphemeTimeline>;
    alpha: number;
    yOffsetM: number;
    litProgressU: number;
    scale: number;
    altAlpha: number;
    altRiseM: number;
    graphemeColors: THREE.Color[];
    litColor: THREE.Color;
    litColorReady: boolean;
}

const ENTER_SCALE = 0.97;
const ALT_RISE_M = 0.008;

const createBackdropTexture = (): THREE.CanvasTexture => {
    const w = 256;
    const h = 96;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.scale(1, h / w);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, w * 0.5);
    // White alpha mask; tinted at runtime via material.color (theme.backgroundColor).
    g.addColorStop(0, 'rgba(255, 255, 255, 0.62)');
    g.addColorStop(0.5, 'rgba(255, 255, 255, 0.34)');
    g.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, w * 0.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    return tex;
};

const resolveVocalLitProgressU = (
    vocal: LyricBackgroundVocal,
    raster: SpatialSingleLineRaster,
    timings: ReturnType<typeof buildLineGraphemeTimeline>,
    now: number,
): number => {
    const padRatio = raster.padPx / Math.max(1, raster.paddedWidthPx);
    if (now <= vocal.startTime) return Math.max(0, padRatio - 0.02);
    if (now >= vocal.endTime) return 1.05;

    const centers = raster.graphemeCenterU;
    const count = Math.min(timings.length, centers.length);
    if (count === 0) {
        const span = Math.max(0.05, vocal.endTime - vocal.startTime);
        return padRatio + (1 - padRatio * 2) * Math.min(1, Math.max(0, (now - vocal.startTime) / span));
    }

    for (let i = 0; i < count; i += 1) {
        const t = timings[i];
        const start = Math.max(vocal.startTime, t.startTime);
        const end = Math.max(start + 0.001, t.endTime);
        const prevEdge = i === 0 ? padRatio : (centers[i - 1] + centers[i]) * 0.5;
        const nextEdge = i + 1 < count ? (centers[i] + centers[i + 1]) * 0.5 : (1 - padRatio);

        if (now < start) return prevEdge;
        if (now <= end) {
            const p = (now - start) / (end - start);
            return prevEdge + (nextEdge - prevEdge) * p;
        }
    }
    return 1.05;
};

export const SpatialHarmonyOverlay3D: React.FC<SpatialHarmonyOverlay3DProps> = ({
    currentTime,
    lines,
    showText = true,
    theme,
    subtitleTheme,
    hideTranslationSubtitle = false,
    showSubtitleTranslation = true,
    subtitleContentMode,
    showHarmonySubtitle = true,
    harmonySubtitleBackground = true,
    subtitleFontScale = 1,
}) => {
    const resolvedTheme = subtitleTheme ?? theme;
    const backgroundVocals = useMemo(() => getLyricsBackgroundVocals(lines), [lines]);
    const rasterCache = useMemo(() => new SpatialTextRasterCache(48), []);
    const sharedPlaneGeom = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
    const backdropTex = useMemo(() => createBackdropTexture(), []);

    const mainMaterials = useMemo(() => SLOT_INDICES.map(() => createSpatialTextMaterial()), []);
    const altMaterials = useMemo(() => SLOT_INDICES.map(() => createSpatialTextMaterial()), []);
    const backdropMaterials = useMemo(
        () => SLOT_INDICES.map(() => new THREE.MeshBasicMaterial({
            map: backdropTex,
            transparent: true,
            opacity: 0,
            depthWrite: false,
            toneMapped: false,
        })),
        [backdropTex],
    );

    useEffect(() => () => {
        rasterCache.disposeAll();
        sharedPlaneGeom.dispose();
        backdropTex.dispose();
        mainMaterials.forEach(m => m.dispose());
        altMaterials.forEach(m => m.dispose());
        backdropMaterials.forEach(m => m.dispose());
    }, [rasterCache, sharedPlaneGeom, backdropTex, mainMaterials, altMaterials, backdropMaterials]);

    const slotGroupRefs = useRef<Array<THREE.Group | null>>([null, null]);
    const mainMeshRefs = useRef<Array<THREE.Mesh | null>>([null, null]);
    const altMeshRefs = useRef<Array<THREE.Mesh | null>>([null, null]);
    const backdropMeshRefs = useRef<Array<THREE.Mesh | null>>([null, null]);

    const slotStatesRef = useRef<HarmonySlotAnim[]>(SLOT_INDICES.map(() => ({
        boundKey: '',
        vocal: null,
        mainRaster: null,
        altRaster: null,
        graphemeTimings: [],
        alpha: 0,
        yOffsetM: 0.024,
        litProgressU: 0,
        scale: ENTER_SCALE,
        altAlpha: 0,
        altRiseM: ALT_RISE_M,
        graphemeColors: [],
        litColor: new THREE.Color(),
        litColorReady: false,
    })));

    const backdropTintObj = useMemo(
        () => new THREE.Color(resolvedTheme.backgroundColor || theme.backgroundColor || '#06080e'),
        [resolvedTheme.backgroundColor, theme.backgroundColor],
    );
    const tmpColor = useMemo(() => new THREE.Color(), []);

    const litColorObj = useMemo(
        () => new THREE.Color(resolvedTheme.accentColor || resolvedTheme.primaryColor || '#f8fafc'),
        [resolvedTheme.accentColor, resolvedTheme.primaryColor],
    );
    const unlitColorObj = useMemo(
        () => new THREE.Color(resolvedTheme.secondaryColor || '#94a3b8'),
        [resolvedTheme.secondaryColor],
    );

    const fontFamily = useMemo(() => resolveThemeFontStack(resolvedTheme), [resolvedTheme]);
    const transFontFamily = useMemo(() => resolveThemeTranslationFontStack(resolvedTheme), [resolvedTheme]);
    const mainWeight = useMemo(() => resolveThemeFontWeight(resolvedTheme, 500), [resolvedTheme]);
    const altWeight = useMemo(() => resolveThemeFontWeight(resolvedTheme, 400), [resolvedTheme]);

    useFrame((state, rawDelta) => {
        rasterCache.pumpPrewarm(state.gl, 0.5);
        if (backgroundVocals.length === 0) {
            for (let i = 0; i < MAX_HARMONY_SLOTS; i += 1) {
                const grp = slotGroupRefs.current[i];
                if (grp) grp.visible = false;
            }
            return;
        }

        const dt = Math.min(Math.max(rawDelta, 1 / 240), 0.05);
        const now = currentTime.get();
        const snapshot = showText && showHarmonySubtitle
            ? resolveHarmonySnapshotFromVocals(backgroundVocals, now)
            : { signature: '', lines: [] };

        const mainPx = Math.max(16, Math.round(22 * subtitleFontScale));
        const altPx = Math.max(13, Math.round(16 * subtitleFontScale));
        const mainSpec = `${mainWeight} ${mainPx}px ${fontFamily}`;
        const altSpec = `${altWeight} ${altPx}px ${transFontFamily}`;

        for (let i = 0; i < MAX_HARMONY_SLOTS; i += 1) {
            const grp = slotGroupRefs.current[i];
            const mainMesh = mainMeshRefs.current[i];
            const altMesh = altMeshRefs.current[i];
            const bgMesh = backdropMeshRefs.current[i];
            if (!grp || !mainMesh || !altMesh || !bgMesh) continue;

            const activeEntry = snapshot.lines[i] ?? null;
            const st = slotStatesRef.current[i];

            if (activeEntry) {
                if (st.boundKey !== activeEntry.key) {
                    st.boundKey = activeEntry.key;
                    st.vocal = activeEntry.vocal;
                    st.mainRaster = rasterCache.getSingleLine({
                        text: activeEntry.vocal.text.trim(),
                        fontSpec: mainSpec,
                        fontPx: mainPx,
                        padPx: 24,
                    });
                    const altText = hideTranslationSubtitle
                        ? null
                        : resolveHarmonyAlternateText(
                            activeEntry.vocal,
                            subtitleContentMode,
                            showSubtitleTranslation,
                        );
                    st.altRaster = altText?.trim()
                        ? rasterCache.getSingleLine({
                            text: altText.trim(),
                            fontSpec: altSpec,
                            fontPx: altPx,
                            padPx: 18,
                        })
                        : null;
                    st.graphemeTimings = buildLineGraphemeTimeline({
                        fullText: activeEntry.vocal.text,
                        startTime: activeEntry.vocal.startTime,
                        endTime: activeEntry.vocal.endTime,
                        words: activeEntry.vocal.words,
                    });
                    st.alpha = Math.min(st.alpha, 0.15);
                    st.yOffsetM = 0.022;
                    st.scale = Math.min(st.scale, ENTER_SCALE);
                    st.altAlpha = 0;
                    st.altRiseM = ALT_RISE_M;
                    st.litColorReady = false;
                    // Per-grapheme word colour (fill-forward over whitespace), built once per bind.
                    const gt = st.graphemeTimings;
                    const gcs = st.graphemeColors;
                    gcs.length = 0;
                    const words = activeEntry.vocal.words;
                    for (let g = 0; g < gt.length; g += 1) {
                        const wi = gt[g].wordIndex;
                        const w = typeof wi === 'number' && words ? words[wi] : undefined;
                        const c = new THREE.Color(litColorObj);
                        if (w && w.text.trim()) {
                            c.set(resolveWordColor(w.text, resolvedTheme.wordColors, resolvedTheme.accentColor, { cjkMatchMode: 'exact' }));
                        } else if (g > 0) {
                            c.copy(gcs[g - 1]);
                        }
                        gcs.push(c);
                    }
                }
                st.scale = THREE.MathUtils.damp(st.scale, 1, 12.0, dt);
                st.altAlpha = THREE.MathUtils.damp(st.altAlpha, 1, 10.0, dt);
                st.altRiseM = THREE.MathUtils.damp(st.altRiseM, 0, 10.0, dt);
                st.alpha = THREE.MathUtils.damp(st.alpha, 1, 14.0, dt);
                st.yOffsetM = THREE.MathUtils.damp(st.yOffsetM, 0, 14.0, dt);
            } else {
                st.alpha = Math.max(0, st.alpha - dt / 0.2);
                st.yOffsetM = THREE.MathUtils.damp(st.yOffsetM, 0.022, 12.0, dt);
                st.scale = THREE.MathUtils.damp(st.scale, ENTER_SCALE, 12.0, dt);
                if (st.alpha <= 0.005) {
                    st.boundKey = '';
                    st.vocal = null;
                }
            }

            if (!st.vocal || !st.mainRaster || st.alpha <= 0.004) {
                grp.visible = false;
                continue;
            }

            grp.visible = true;
            const baseY = TOP_SAFE_Y - i * ROW_STEP_Y + st.yOffsetM;
            grp.position.set(0, baseY, TOP_SAFE_Z);
            grp.scale.setScalar(st.scale);

            st.litProgressU = resolveVocalLitProgressU(st.vocal, st.mainRaster, st.graphemeTimings, now);

            // Word colour: damped toward the colour of the grapheme currently being sung.
            let headIdx = -1;
            for (let g = 0; g < st.graphemeTimings.length; g += 1) {
                if (now >= st.graphemeTimings[g].startTime) headIdx = g; else break;
            }
            const targetColor = st.graphemeColors[Math.max(0, headIdx)] ?? litColorObj;
            if (!st.litColorReady) {
                st.litColor.copy(targetColor);
                st.litColorReady = true;
            } else {
                st.litColor.lerp(targetColor, 1 - Math.exp(-8 * dt));
            }
            // Keep VR subtle: blend 70% word colour with theme accent.
            tmpColor.copy(litColorObj).lerp(st.litColor, 0.7);

            const scaleM = STAGE_PX_TO_METER * 0.94;
            const mainW = st.mainRaster.paddedWidthPx * scaleM;
            const mainH = st.mainRaster.paddedHeightPx * scaleM;
            mainMesh.scale.set(mainW, mainH, 1);

            const mu = mainMaterials[i].uniforms as SpatialTextMaterialUniforms;
            mu.uMap.value = st.mainRaster.texture;
            mu.uTexSize.value.set(st.mainRaster.paddedWidthPx, st.mainRaster.paddedHeightPx);
            mu.uBodyColor.value.copy(tmpColor);
            mu.uUnlitBodyColor.value.copy(unlitColorObj);
            mu.uUnlitAlpha.value = 0.56;
            mu.uLitProgress.value = st.litProgressU;
            mu.uLitSoftness.value = Math.max(0.035, (mainPx * 1.15) / Math.max(64, st.mainRaster.paddedWidthPx));
            mu.uOpacity.value = st.alpha;
            mu.uBlurPx.value = (1 - st.alpha) * 2.2;
            mu.uGlowColor.value.copy(tmpColor);
            mu.uGlowCoreColor.value.copy(tmpColor);
            mu.uGlowStrength.value = 0.42;
            mu.uGlowRadiusPx.value = 18;

            let totalBoxH = mainH;
            let totalBoxW = mainW;

            if (st.altRaster) {
                const altW = st.altRaster.paddedWidthPx * scaleM;
                const altH = st.altRaster.paddedHeightPx * scaleM;
                const altY = -(st.mainRaster.textHeightPx * 0.5 + st.altRaster.textHeightPx * 0.5 + 4) * scaleM + st.altRiseM;
                altMesh.visible = true;
                altMesh.position.set(0, altY, 0);
                altMesh.scale.set(altW, altH, 1);

                const au = altMaterials[i].uniforms as SpatialTextMaterialUniforms;
                au.uMap.value = st.altRaster.texture;
                au.uTexSize.value.set(st.altRaster.paddedWidthPx, st.altRaster.paddedHeightPx);
                au.uBodyColor.value.copy(unlitColorObj);
                au.uLitProgress.value = -1;
                au.uOpacity.value = st.alpha * st.altAlpha * 0.82;
                au.uBlurPx.value = 0;
                au.uGlowStrength.value = 0;

                totalBoxH += altH * 0.72;
                totalBoxW = Math.max(totalBoxW, altW);
            } else {
                altMesh.visible = false;
            }

            if (harmonySubtitleBackground) {
                bgMesh.visible = true;
                bgMesh.position.set(0, st.altRaster ? -0.016 : 0, -0.006);
                bgMesh.scale.set(totalBoxW + 0.14, totalBoxH + 0.06, 1);
                backdropMaterials[i].color.copy(backdropTintObj);
                backdropMaterials[i].opacity = st.alpha * 0.82;
            } else {
                bgMesh.visible = false;
            }
        }
    });

    return (
        <group name="spatial-harmony-overlay-3d">
            {SLOT_INDICES.map(slotIdx => (
                <group
                    key={`harmony-slot-${slotIdx}`}
                    ref={el => { slotGroupRefs.current[slotIdx] = el; }}
                    visible={false}
                >
                    <mesh
                        ref={el => { backdropMeshRefs.current[slotIdx] = el; }}
                        geometry={sharedPlaneGeom}
                        material={backdropMaterials[slotIdx]}
                        renderOrder={34}
                        raycast={() => null}
                    />
                    <mesh
                        ref={el => { mainMeshRefs.current[slotIdx] = el; }}
                        geometry={sharedPlaneGeom}
                        material={mainMaterials[slotIdx]}
                        renderOrder={35}
                        raycast={() => null}
                    />
                    <mesh
                        ref={el => { altMeshRefs.current[slotIdx] = el; }}
                        geometry={sharedPlaneGeom}
                        material={altMaterials[slotIdx]}
                        visible={false}
                        renderOrder={35}
                        raycast={() => null}
                    />
                </group>
            ))}
        </group>
    );
};
