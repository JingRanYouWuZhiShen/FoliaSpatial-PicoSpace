import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import type { MotionValue } from 'framer-motion';
import * as THREE from 'three';
import type { Theme, Word as WordType } from '../types';
import { buildWordGraphemeTimings, type GraphemeTiming } from '../utils/lyrics/graphemeTiming';
import {
    getGlowWordActiveEndTime,
    getGlowWordDisplayDuration,
    type GlowWordRenderProfile,
} from '../components/visualizer/glowWordTiming';
import { GLOW_WORD_ACTIVE_SCALE } from '../components/visualizer/glowWordVariants';
import {
    createSpatialTextMaterial,
    type SpatialSingleLineRaster,
    type SpatialTextMaterialUniforms,
    type SpatialTextRasterCache,
} from './spatialLyricRaster';

// src/spatial/SpatialGlowWord3D.tsx
// 流光 (classic) 与 云阶 (partita) 共用的固定容量 3D 单词对象池（SpatialGlowWordPool3D）：
// - 舞台挂载时一次性预分配 MAX_POOL_SLOTS 组 <mesh> 与 ShaderMaterial，切句时零节点销毁重建、零 Shader 重编译；
// - 单个 useFrame 循环统一更新所有可见词块的二阶弹簧缩放/位移、R/G/B 无重影真高斯柔焦与外发光及副歌圆环涟漪。

export const MAX_GLOW_WORD_POOL_SLOTS = 72;
const POOL_GROW_STEP = 16;
const POOL_MIN_CAPACITY = 16;

/** 超出池容量时把尾部词合并进最后一个槽位（文本不丢失）。 */
export const mergeOverflowWords = (words: WordType[], cap: number = MAX_GLOW_WORD_POOL_SLOTS): WordType[] => {
    if (cap < 1 || words.length <= cap) return words;
    const head = words.slice(0, cap - 1);
    const tail = words.slice(cap - 1);
    return [...head, {
        text: tail.map(w => w.text).join(' '),
        startTime: tail[0].startTime,
        endTime: tail[tail.length - 1].endTime,
    }];
};

export interface SpatialGlowWordConfig {
    id: string;
    x: number;
    y: number;
    rotate: number;
    scale: number;
    passedRotate: number;
    /** Structured choreography modes (swiss-arc / cross-axis) keep waiting words softly visible in place. */
    waitingOpacity?: number;
    waitingInPlace?: boolean;
    activeScaleMul?: number;
}

export interface SpatialGlowWordDescriptor {
    key: string;
    word: WordType;
    config: SpatialGlowWordConfig;
    raster: SpatialSingleLineRaster;
    baseX: number;
    baseY: number;
    baseZ: number;
    arcYaw?: number;
    /** 可选父级 Chunk 的动态局部偏移与不透明度（供云阶 PartitaChunk 注入） */
    chunkIndex?: number;
    activeColor: string;
    duration: number;
    activeEndTime: number;
    graphemeTimings: GraphemeTiming[];
    rippleTargetScale: number;
}

export interface SpatialChunkTransformState {
    xM: number;
    yM: number;
    zM: number;
    rotZRad: number;
    rotYRad?: number;
    scale: number;
    opacity: number;
}

export interface SpatialGlowWordPool3DProps {
    items: SpatialGlowWordDescriptor[];
    pxToMeter: number;
    enableWordRotation?: boolean;
    /** 启用 2D perspective 等效的三维迎面飞入微俯仰/偏航翻转（流光模式） */
    enable3DFlip?: boolean;
    zWaitingOffsetM?: number;
    zActiveOffsetM?: number;
    currentTime: MotionValue<number>;
    theme: Theme;
    baseColor: string;
    renderProfile: GlowWordRenderProfile | null;
    isChorus?: boolean;
    rippleTexture: THREE.Texture;
    lineOpacityRef: React.MutableRefObject<number>;
    /** 整句入场/离场容器级光学散焦半径（px），与词块自身 blur 叠加 */
    lineBlurPxRef?: React.MutableRefObject<number>;
    /** 当整句处于离场退场态时冻结为退场柔焦淡出，不再随 currentTime 重置 */
    forceExiting?: boolean;
    /** 云阶模式下各 Chunk 的实时变换数组引用 */
    chunkTransformsRef?: React.MutableRefObject<SpatialChunkTransformState[]>;
}

type WordPhase = 'waiting' | 'active' | 'passed';

interface SlotAnimState {
    boundKey: string;
    phase: WordPhase;
    phaseEnteredTime: number;
    offX: number;
    velX: number;
    offY: number;
    velY: number;
    offZ: number;
    velZ: number;
    scale: number;
    velScale: number;
    rotDeg: number;
    velRot: number;
    tiltXDeg: number;
    velTiltX: number;
    tiltYDeg: number;
    velTiltY: number;
    passedRotStartDeg: number;
    opacity: number;
    blurPx: number;
    colorMix: number;
    glowPeakOnExit: number;
    rippleAge: number;
}

const createEmptySlotAnim = (): SlotAnimState => ({
    boundKey: '',
    phase: 'waiting',
    phaseEnteredTime: 0,
    offX: 0,
    velX: 0,
    offY: 0,
    velY: 0,
    offZ: -0.16,
    velZ: 0,
    scale: 0.5,
    velScale: 0,
    rotDeg: 0,
    velRot: 0,
    tiltXDeg: 0,
    velTiltX: 0,
    tiltYDeg: 0,
    velTiltY: 0,
    passedRotStartDeg: 0,
    opacity: 0,
    blurPx: 10,
    colorMix: 0,
    glowPeakOnExit: 0,
    rippleAge: -1,
});

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

const glowOuterRadiusPx = (wordRevealMode: GlowWordRenderProfile['wordRevealMode']): number => (
    wordRevealMode === 'instant' ? 24 : wordRevealMode === 'fast' ? 32 : 40
);

export const buildGlowWordDescriptor = (params: {
    key: string;
    word: WordType;
    config: SpatialGlowWordConfig;
    fontPx: number;
    fontSpec: string;
    baseX: number;
    baseY: number;
    baseZ?: number;
    arcYaw?: number;
    chunkIndex?: number;
    activeColor: string;
    renderProfile: GlowWordRenderProfile;
    rasterCache: SpatialTextRasterCache;
}): SpatialGlowWordDescriptor => {
    const {
        key,
        word,
        config,
        fontPx,
        fontSpec,
        baseX,
        baseY,
        baseZ = 0,
        arcYaw = 0,
        chunkIndex,
        activeColor,
        renderProfile,
        rasterCache,
    } = params;

    const raster = rasterCache.getSingleLine({
        text: word.text,
        fontSpec,
        fontPx,
        padPx: Math.max(38, Math.ceil(fontPx * 0.68)),
    });

    const seed = word.startTime * 13.37 + word.text.length * 3.1;
    const frac = Math.sin(seed) * 10000 - Math.floor(Math.sin(seed) * 10000);

    return {
        key,
        word,
        config,
        raster,
        baseX,
        baseY,
        baseZ,
        arcYaw,
        chunkIndex,
        activeColor,
        duration: getGlowWordDisplayDuration(word, renderProfile),
        activeEndTime: getGlowWordActiveEndTime(word, renderProfile),
        graphemeTimings: buildWordGraphemeTimings(word),
        rippleTargetScale: 1.5 + frac * 2.0,
    };
};

export const SpatialGlowWordPool3D: React.FC<SpatialGlowWordPool3DProps> = ({
    items,
    pxToMeter,
    enableWordRotation = true,
    enable3DFlip = false,
    zWaitingOffsetM = -0.16,
    zActiveOffsetM = 0.08,
    currentTime,
    theme,
    baseColor,
    renderProfile,
    isChorus = false,
    rippleTexture,
    lineOpacityRef,
    lineBlurPxRef,
    forceExiting = false,
    chunkTransformsRef,
}) => {
    const sharedPlaneGeom = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
    // 惰性增长：容量只增不减（按需以 16 为步长扩容，上限 MAX_GLOW_WORD_POOL_SLOTS），材质只在首次需要该槽位时创建一次，之后跨句复用。
    const capacityRef = useRef(POOL_MIN_CAPACITY);
    const neededCapacity = Math.min(MAX_GLOW_WORD_POOL_SLOTS, Math.ceil(items.length / POOL_GROW_STEP) * POOL_GROW_STEP);
    if (neededCapacity > capacityRef.current) capacityRef.current = neededCapacity;
    const capacity = capacityRef.current;
    const poolIndices = useMemo(() => Array.from({ length: capacity }, (_, i) => i), [capacity]);

    const materialsRef = useRef<THREE.ShaderMaterial[]>([]);
    const rippleMaterialsRef = useRef<THREE.MeshBasicMaterial[]>([]);
    const rippleTextureRef = useRef(rippleTexture);
    if (rippleTextureRef.current !== rippleTexture) {
        rippleTextureRef.current = rippleTexture;
        rippleMaterialsRef.current.forEach(m => { m.map = rippleTexture; m.needsUpdate = true; });
    }
    while (materialsRef.current.length < capacity) {
        materialsRef.current.push(createSpatialTextMaterial());
        rippleMaterialsRef.current.push(new THREE.MeshBasicMaterial({
            map: rippleTexture,
            transparent: true,
            opacity: 0,
            depthWrite: false,
            toneMapped: false,
        }));
    }
    const materials = materialsRef.current;
    const rippleMaterials = rippleMaterialsRef.current;

    useEffect(() => () => {
        sharedPlaneGeom.dispose();
        materialsRef.current.forEach(m => m.dispose());
        rippleMaterialsRef.current.forEach(m => m.dispose());
    }, [sharedPlaneGeom]);

    const outerGroupRefs = useRef<Array<THREE.Group | null>>([]);
    const innerGroupRefs = useRef<Array<THREE.Group | null>>([]);
    const wordMeshRefs = useRef<Array<THREE.Mesh | null>>([]);
    const rippleMeshRefs = useRef<Array<THREE.Mesh | null>>([]);
    const slotStatesRef = useRef<SlotAnimState[]>([]);
    while (slotStatesRef.current.length < capacity) slotStatesRef.current.push(createEmptySlotAnim());

    const baseColorObj = useMemo(() => new THREE.Color(baseColor || '#ffffff'), [baseColor]);
    const colorCache = useMemo(() => new Map<string, THREE.Color>(), []);
    const workColorObj = useMemo(() => new THREE.Color(), []);

    const getColorObj = (hex: string): THREE.Color => {
        let c = colorCache.get(hex);
        if (!c) {
            c = new THREE.Color(hex || '#ffffff');
            colorCache.set(hex, c);
        }
        return c;
    };

    useFrame((_state, rawDelta) => {
        const dt = Math.min(Math.max(rawDelta, 1 / 240), 0.05);
        const now = currentTime.get();
        const activeCount = renderProfile ? Math.min(items.length, capacityRef.current) : 0;
        const passedTargetOpacity = theme.animationIntensity === 'chaotic' ? 0.9 : 0.82;
        const lineAlpha = lineOpacityRef.current;
        const containerBlurPx = lineBlurPxRef?.current ?? 0;
        const chunkStates = chunkTransformsRef?.current;
        const flipAmp = !enable3DFlip || theme.animationIntensity === 'calm'
            ? 0
            : (theme.animationIntensity === 'chaotic' ? 24 : 13);

        const slotTotal = capacityRef.current;
        for (let i = 0; i < slotTotal; i += 1) {
            const outerGrp = outerGroupRefs.current[i];
            const innerGrp = innerGroupRefs.current[i];
            const wordMesh = wordMeshRefs.current[i];
            const rippleMesh = rippleMeshRefs.current[i];
            if (!outerGrp || !innerGrp || !wordMesh || !rippleMesh) continue;

            if (i >= activeCount || !renderProfile) {
                outerGrp.visible = false;
                slotStatesRef.current[i].boundKey = '';
                continue;
            }

            const desc = items[i];
            const { word, config, raster } = desc;
            const st = slotStatesRef.current[i];

            const inPlace = Boolean(config.waitingInPlace);
            const waitingTargetOpacity = config.waitingOpacity ?? 0;
            const waitingTargetBlur = inPlace ? 1.5 : 8.5;
            const waitingTargetScale = inPlace ? (config.scale || 1) * 0.96 : 0.5;
            const waitingTargetZ = inPlace ? Math.max(zWaitingOffsetM, -0.045) : zWaitingOffsetM;
            const waitingOffsetX = inPlace ? config.x : config.x + Math.sin(config.y) * 100;
            const waitingOffsetY = inPlace ? config.y + 8 : config.y + Math.cos(config.x) * 50;
            const waitingRotDeg = inPlace ? config.rotate : (enableWordRotation ? config.rotate + 20 : 0);
            const waitingTiltX = !inPlace && flipAmp > 0 ? Math.cos(config.x * 0.37 + i) * flipAmp : 0;
            const waitingTiltY = !inPlace && flipAmp > 0 ? Math.sin(config.y * 0.41 + i) * flipAmp : 0;
            const activeMul = config.activeScaleMul ?? GLOW_WORD_ACTIVE_SCALE;
            const activeTargetScale = Number.isNaN(config.scale) ? 1.5 : config.scale * activeMul;
            const passedTargetScale = config.scale || 1;

            let nextPhase: WordPhase = 'waiting';
            if (forceExiting) {
                // 离场叠化快照池：已显现的词保持 passed 余韵，未出场的词保持隐藏，随父容器柔焦放大消散
                nextPhase = st.boundKey === desc.key
                    ? (st.phase === 'waiting' ? 'waiting' : 'passed')
                    : (now >= word.startTime - renderProfile.wordLookahead ? 'passed' : 'waiting');
            } else if (now >= word.startTime - renderProfile.wordLookahead && now <= desc.activeEndTime) {
                nextPhase = 'active';
            } else if (now > desc.activeEndTime) {
                nextPhase = 'passed';
            }

            if (st.boundKey !== desc.key) {
                st.boundKey = desc.key;
                st.phase = nextPhase;
                st.phaseEnteredTime = now;
                st.velX = 0;
                st.velY = 0;
                st.velZ = 0;
                st.velScale = 0;
                st.velRot = 0;
                st.velTiltX = 0;
                st.velTiltY = 0;
                st.rippleAge = !forceExiting && nextPhase === 'active' && isChorus ? 0 : -1;

                if (nextPhase === 'waiting') {
                    st.offX = waitingOffsetX;
                    st.offY = waitingOffsetY;
                    st.offZ = waitingTargetZ;
                    st.scale = waitingTargetScale;
                    st.rotDeg = waitingRotDeg;
                    st.tiltXDeg = waitingTiltX;
                    st.tiltYDeg = waitingTiltY;
                    st.opacity = waitingTargetOpacity;
                    st.blurPx = waitingTargetBlur;
                    st.colorMix = 0;
                    st.glowPeakOnExit = 0;
                } else if (nextPhase === 'active') {
                    st.offX = waitingOffsetX * 0.35 + config.x * 0.65;
                    st.offY = waitingOffsetY * 0.35 + config.y * 0.65;
                    st.offZ = zWaitingOffsetM * 0.5;
                    st.scale = 0.75;
                    st.rotDeg = waitingRotDeg * 0.5 + config.rotate * 0.5;
                    st.tiltXDeg = waitingTiltX * 0.5;
                    st.tiltYDeg = waitingTiltY * 0.5;
                    st.opacity = 0.35;
                    st.blurPx = 5.0;
                    st.colorMix = 0.25;
                    st.glowPeakOnExit = 0.85;
                } else {
                    st.offX = config.x;
                    st.offY = config.y;
                    st.offZ = 0;
                    st.scale = passedTargetScale;
                    st.rotDeg = config.rotate + (enableWordRotation ? (forceExiting ? config.passedRotate * 0.25 : config.passedRotate) : 0);
                    st.tiltXDeg = 0;
                    st.tiltYDeg = 0;
                    st.passedRotStartDeg = st.rotDeg;
                    st.opacity = passedTargetOpacity;
                    st.blurPx = 0;
                    st.colorMix = forceExiting ? 0.18 : 0;
                    st.glowPeakOnExit = forceExiting ? 0.32 : 0;
                }
            } else if (nextPhase !== st.phase) {
                if (nextPhase === 'waiting') {
                    st.rippleAge = -1;
                } else if (nextPhase === 'active' && isChorus && !forceExiting) {
                    st.rippleAge = 0;
                }
                if (nextPhase === 'passed') {
                    st.passedRotStartDeg = st.rotDeg;
                }
                st.phase = nextPhase;
                st.phaseEnteredTime = now;
            }

            const revealMode = renderProfile.wordRevealMode;

            if (st.phase === 'active') {
                const stiffness = 200;
                const damping = 20;
                const subDt = dt * 0.5;
                for (let s = 0; s < 2; s += 1) {
                    st.velX += ((config.x - st.offX) * stiffness - st.velX * damping) * subDt;
                    st.offX += st.velX * subDt;

                    st.velY += ((config.y - st.offY) * stiffness - st.velY * damping) * subDt;
                    st.offY += st.velY * subDt;

                    st.velZ += ((zActiveOffsetM - st.offZ) * stiffness - st.velZ * damping) * subDt;
                    st.offZ += st.velZ * subDt;

                    st.velScale += ((activeTargetScale - st.scale) * stiffness - st.velScale * damping) * subDt;
                    st.scale += st.velScale * subDt;

                    const targetRot = enableWordRotation ? config.rotate : 0;
                    st.velRot += ((targetRot - st.rotDeg) * stiffness - st.velRot * damping) * subDt;
                    st.rotDeg += st.velRot * subDt;

                    st.velTiltX += ((0 - st.tiltXDeg) * stiffness - st.velTiltX * damping) * subDt;
                    st.tiltXDeg += st.velTiltX * subDt;

                    st.velTiltY += ((0 - st.tiltYDeg) * stiffness - st.velTiltY * damping) * subDt;
                    st.tiltYDeg += st.velTiltY * subDt;
                }

                st.opacity = Math.min(1, st.opacity + dt / 0.1);
                const blurDur = revealMode === 'instant' ? 0.08 : revealMode === 'fast' ? 0.12 : 0.2;
                st.blurPx = Math.max(0, st.blurPx - (8.5 / blurDur) * dt);
                st.colorMix = Math.min(1, st.colorMix + dt / Math.max(0.08, desc.duration || 0.2));
            } else if (st.phase === 'passed') {
                st.velX = 0;
                st.velY = 0;
                st.velZ = 0;
                st.velScale = 0;
                st.velRot = 0;
                st.velTiltX = 0;
                st.velTiltY = 0;

                st.offX = THREE.MathUtils.damp(st.offX, config.x, 7.5, dt);
                st.offY = THREE.MathUtils.damp(st.offY, config.y, 7.5, dt);
                st.offZ = THREE.MathUtils.damp(st.offZ, 0, 6.5, dt);
                st.scale = THREE.MathUtils.damp(st.scale, passedTargetScale, 7.5, dt);
                st.opacity = THREE.MathUtils.damp(st.opacity, passedTargetOpacity, 7.5, dt);
                st.tiltXDeg = THREE.MathUtils.damp(st.tiltXDeg, flipAmp * 0.18, 4.0, dt);
                st.tiltYDeg = THREE.MathUtils.damp(st.tiltYDeg, -flipAmp * 0.15, 4.0, dt);

                const targetPassedRot = enableWordRotation ? config.rotate + config.passedRotate : 0;
                const rotElapsed = Math.max(0, now - st.phaseEnteredTime);
                const rotT = clamp01(rotElapsed / 5.0);
                st.rotDeg = st.passedRotStartDeg + (targetPassedRot - st.passedRotStartDeg) * rotT;

                const blurFadeDur = revealMode === 'instant' ? 0.12 : revealMode === 'fast' ? 0.2 : 0.5;
                st.blurPx = Math.max(0, st.blurPx - (8.5 / blurFadeDur) * dt);

                const colorFadeDur = revealMode === 'instant' ? 0.12 : revealMode === 'fast' ? 0.24 : 0.8;
                st.colorMix = Math.max(0, st.colorMix - dt / colorFadeDur);
            } else {
                st.velX = 0;
                st.velY = 0;
                st.velZ = 0;
                st.velScale = 0;
                st.velRot = 0;
                st.velTiltX = 0;
                st.velTiltY = 0;

                st.offX = THREE.MathUtils.damp(st.offX, waitingOffsetX, 9.0, dt);
                st.offY = THREE.MathUtils.damp(st.offY, waitingOffsetY, 9.0, dt);
                st.offZ = THREE.MathUtils.damp(st.offZ, waitingTargetZ, 9.0, dt);
                st.scale = THREE.MathUtils.damp(st.scale, waitingTargetScale, 9.0, dt);
                st.rotDeg = THREE.MathUtils.damp(st.rotDeg, waitingRotDeg, 9.0, dt);
                st.tiltXDeg = THREE.MathUtils.damp(st.tiltXDeg, waitingTiltX, 9.0, dt);
                st.tiltYDeg = THREE.MathUtils.damp(st.tiltYDeg, waitingTiltY, 9.0, dt);
                st.opacity = THREE.MathUtils.damp(st.opacity, waitingTargetOpacity, 7.5, dt);
                st.blurPx = THREE.MathUtils.damp(st.blurPx, waitingTargetBlur, 6.5, dt);
                st.colorMix = Math.max(0, st.colorMix - dt / 0.25);
            }

            let glowStrength = 0;
            let sweepCenterU = -1;
            let sweepHalfWidthU = 0.25;

            if (st.phase === 'active') {
                const elapsed = Math.max(0, now - Math.min(word.startTime, st.phaseEnteredTime));
                if (revealMode === 'instant') {
                    const dur = Math.min(desc.duration || 0.08, 0.12);
                    const p = clamp01(elapsed / Math.max(0.01, dur));
                    glowStrength = p < 0.35 ? p / 0.35 : 1 - (p - 0.35) / 0.65;
                } else if (revealMode === 'fast') {
                    const dur = Math.min(Math.max(desc.duration || 0.12, 0.12), 0.2);
                    const p = clamp01(elapsed / dur);
                    glowStrength = p < 0.4 ? p / 0.4 : 1 - (p - 0.4) / 0.6;
                } else if (desc.graphemeTimings.length > 1 && raster.graphemeCenterU.length > 1) {
                    // 对齐 2D wordGlow.ts (duration = charDuration * 6, times = [0, 0.3, 1]) 的宽幅多字素接力流光
                    const total = desc.graphemeTimings.length;
                    const singleDur = Math.max(0.02, (desc.duration || 0.1) / total);
                    let weightedU = 0;
                    let weightSum = 0;
                    let accumGlow = 0;

                    for (let gi = 0; gi < total; gi += 1) {
                        const gt = desc.graphemeTimings[gi];
                        const charDur = Math.max(gt.endTime - gt.startTime, 0.012, singleDur * 0.5);
                        const sweepLife = charDur * 6.0;
                        const charElapsed = now - gt.startTime;
                        if (charElapsed <= 0 || charElapsed >= sweepLife) continue;
                        const p = charElapsed / sweepLife;
                        const peak = p < 0.3 ? (1 - Math.pow(1 - p / 0.3, 2)) : 1 - (p - 0.3) / 0.7;
                        const uCenter = raster.graphemeCenterU[Math.min(gi, raster.graphemeCenterU.length - 1)] ?? 0.5;
                        weightedU += uCenter * peak;
                        weightSum += peak;
                        accumGlow = Math.max(accumGlow, peak);
                    }

                    if (weightSum > 0.001) {
                        glowStrength = Math.min(1.12, accumGlow + Math.min(0.18, weightSum * 0.06));
                        sweepCenterU = weightedU / weightSum;
                        const textUWidth = raster.textWidthPx / Math.max(1, raster.paddedWidthPx);
                        sweepHalfWidthU = Math.max(0.14, (textUWidth / total) * 3.15);
                    } else if (now < desc.graphemeTimings[0].startTime) {
                        glowStrength = 0.28;
                        sweepCenterU = raster.graphemeCenterU[0] ?? 0.2;
                        sweepHalfWidthU = 0.20;
                    }
                } else {
                    // 单字 / CJK 持续高光：对齐 2D wordGlow.ts [0, 0.9, 1] 持续绽放至词尾
                    const p = clamp01(elapsed / Math.max(0.08, desc.duration || 0.1));
                    glowStrength = p < 0.14 ? p / 0.14 : 1.0;
                }
                st.glowPeakOnExit = Math.max(0.45, glowStrength);
            } else if (st.phase === 'passed') {
                const fadeDur = revealMode === 'instant' ? 0.12 : revealMode === 'fast' ? 0.22 : 0.9;
                const passedElapsed = Math.max(0, now - st.phaseEnteredTime);
                const remain = 1 - clamp01(passedElapsed / fadeDur);
                glowStrength = st.glowPeakOnExit * remain * remain;
            }

            const chunkTr = desc.chunkIndex !== undefined && chunkStates ? chunkStates[desc.chunkIndex] : undefined;
            const parentAlpha = chunkTr ? chunkTr.opacity : lineAlpha;
            const finalOpacity = clamp01(st.opacity * parentAlpha);

            if (finalOpacity <= 0.003 && (st.rippleAge < 0 || st.rippleAge >= 0.5)) {
                outerGrp.visible = false;
                continue;
            }
            outerGrp.visible = true;

            if (chunkTr) {
                outerGrp.position.set(chunkTr.xM, chunkTr.yM, chunkTr.zM);
                outerGrp.rotation.set(0, chunkTr.rotYRad ?? 0, chunkTr.rotZRad);
                outerGrp.scale.setScalar(chunkTr.scale);
            } else {
                outerGrp.position.set(0, 0, 0);
                outerGrp.rotation.set(0, desc.arcYaw ?? 0, 0);
                outerGrp.scale.setScalar(1);
            }

            const localX = desc.baseX + st.offX * pxToMeter;
            const localY = desc.baseY - st.offY * pxToMeter;
            const localZ = desc.baseZ + st.offZ;

            innerGrp.position.set(localX, localY, localZ);
            innerGrp.rotation.set(
                (st.tiltXDeg * Math.PI) / 180,
                (st.tiltYDeg * Math.PI) / 180,
                -(st.rotDeg * Math.PI) / 180,
            );

            const quadW = raster.paddedWidthPx * pxToMeter * st.scale;
            const quadH = raster.paddedHeightPx * pxToMeter * st.scale;
            wordMesh.scale.set(quadW, quadH, 1);

            const activeColObj = getColorObj(desc.activeColor);
            workColorObj.copy(baseColorObj).lerp(activeColObj, clamp01(st.colorMix));

            const mat = materials[i];
            const u = mat.uniforms as SpatialTextMaterialUniforms;
            if (u.uMap.value !== raster.texture) {
                u.uMap.value = raster.texture;
            }
            u.uTexSize.value.set(raster.paddedWidthPx, raster.paddedHeightPx);
            u.uBodyColor.value.copy(workColorObj);
            u.uLitProgress.value = -1;
            u.uOpacity.value = finalOpacity;
            u.uBlurPx.value = Math.min(8.5, Math.max(st.blurPx, containerBlurPx));
            u.uGlowColor.value.copy(activeColObj);
            u.uGlowCoreColor.value.copy(activeColObj);
            u.uGlowStrength.value = glowStrength;
            u.uGlowRadiusPx.value = glowOuterRadiusPx(revealMode);
            u.uGlyphHeightPx.value = raster.textHeightPx;
            u.uCoreStrength.value = 0;
            u.uSweepCenterU.value = sweepCenterU;
            u.uSweepHalfWidthU.value = sweepHalfWidthU;

            const rMat = rippleMaterials[i];
            if (st.rippleAge >= 0 && st.rippleAge < 0.5) {
                st.rippleAge += dt;
                const rt = clamp01(st.rippleAge / 0.5);
                const easeOut = 1 - (1 - rt) * (1 - rt);
                const baseD = raster.textHeightPx * pxToMeter * 1.5 * Math.max(0.8, st.scale);
                const curScale = (0.2 + (desc.rippleTargetScale - 0.2) * easeOut) * baseD;
                rippleMesh.visible = true;
                rippleMesh.scale.set(curScale, curScale, 1);
                rMat.color.copy(activeColObj);
                rMat.opacity = 0.8 * (1 - easeOut) * parentAlpha;
            } else {
                rippleMesh.visible = false;
                if (st.rippleAge >= 0.5) {
                    st.rippleAge = -1;
                }
            }
        }
    });

    return (
        <group>
            {poolIndices.map(slotIdx => (
                <group
                    key={`glow-word-pool-${slotIdx}`}
                    ref={el => { outerGroupRefs.current[slotIdx] = el; }}
                    visible={false}
                >
                    <group ref={el => { innerGroupRefs.current[slotIdx] = el; }}>
                        <mesh
                            ref={el => { rippleMeshRefs.current[slotIdx] = el; }}
                            geometry={sharedPlaneGeom}
                            material={rippleMaterials[slotIdx]}
                            visible={false}
                            position={[0, 0, -0.004]}
                            raycast={() => null}
                        />
                        <mesh
                            ref={el => { wordMeshRefs.current[slotIdx] = el; }}
                            geometry={sharedPlaneGeom}
                            material={materials[slotIdx]}
                            raycast={() => null}
                        />
                    </group>
                </group>
            ))}
        </group>
    );
};
