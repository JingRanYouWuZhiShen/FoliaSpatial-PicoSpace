import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import type { MotionValue } from 'framer-motion';
import * as THREE from 'three';
import type { AudioBands, Theme, VisualizerMode } from '../types';
import {
    createDioramaBandTracker,
    stepDioramaBandTracker,
} from '../components/visualizer/diorama/dioramaParticleModel';
import {
    createDioramaBeatCounter,
    resolveDioramaBeatRipple,
    stepDioramaBeatCounter,
} from '../components/visualizer/diorama/dioramaBeatRipples';
import {
    getBeatFxFiredCounts,
    getBeatFxIntensities,
    getBeatFxLastBeat,
    getBeatFxLastDownbeat,
    getBeatFxTrackScale,
    isBeatFxReady,
} from '../services/beatFx/beatFxLive';
import {
    MICRO_OLED_COMFORT_LIMITS,
    SPATIAL_COLOSSUS_REPEL_SLOTS,
    SPATIAL_ENV_RIPPLE_COUNT,
    SPATIAL_ENV_RIPPLE_SLOTS_PER_BAND,
    SPATIAL_WAKE_MAX_EMITTERS,
    type SpatialEnvSharedState,
} from './spatialEnvTypes';
import { usePicoSpatialStore } from './usePicoSpatialStore';
import { SpatialAuroraNebula } from './SpatialAuroraNebula';
import { SpatialSilkStrings } from './SpatialSilkStrings';
import { SpatialPulseParticles } from './SpatialPulseParticles';
import { SpatialBioFishSchools } from './SpatialBioFishSchools';
import { SpatialPulseShowpieces } from './SpatialPulseShowpieces';
import { SpatialPulseColossus } from './SpatialPulseColossus';
import { SpatialBiolumWake } from './SpatialBiolumWake';

// src/spatial/SpatialCloudCrystalEnvironment.tsx
// PICO Space Pro (PICO OS 6, 双 4K Micro-OLED #000000 纯黑底) 模块化 360° 空间背景环境宿主：
// 1. 寂静星空 (starry)          — 360° 三层无极点畸变针尖星天球 + 近景 6DoF 空间视差微星（宿主内置常驻轻量层）
// 2. 极光星云 (aurora-nebula)   — 模块化按需挂载极光帷幕与深空体积星云层
// 3. 流光丝弦 (silk-strings)    — 模块化按需挂载 3D 谐波丝弦空间乐器层
// 4. 深海迷航 (pulse-particles) — 模块化按需挂载深海微粒水柱、生物荧光奇观群落、深海巨兽与消散尾迹层
// 5. 空       (void)            — 100% #000000 纯黑无垠真空，过渡完成后全部环境层零 GPU 开销

export interface SpatialCloudCrystalEnvironmentProps {
    theme: Theme;
    isDaylight?: boolean;
    audioPower?: MotionValue<number>;
    audioBands?: AudioBands;
    /** 静止 (still) / 绘光 (lumiere) 等专注暗场模式下适度收敛背景亮度 */
    calmDim?: boolean;
    visualizerMode?: VisualizerMode;
    paused?: boolean;
    staticMode?: boolean;
    /** 当前曲目标识（切歌时触发巨物背景粒子团缓慢涡流重组） */
    songKey?: string;
}

const DEEP_SPACE_BASE_PALETTE = [
    '#4f6d8e',
    '#685888',
    '#3f7378',
    '#847264',
    '#825c6a',
] as const;

// ============================================================================
// 1. 寂静星空 (starry) — 360° 球面各向同性针尖星天球着色器 + 近景 6DoF 空间微星
// ============================================================================

const STAR_DOME_VERT = /* glsl */ `
varying vec3 vWorldDir;

void main() {
    vWorldDir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const STAR_DOME_FRAG = /* glsl */ `
precision highp float;

varying vec3 vWorldDir;

uniform float uTime;
uniform float uStarVis;
uniform float uStarDrift;
uniform vec3 uAccentColor;

float hash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
}

vec3 hash33(vec3 p3) {
    p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yxz + 33.33);
    return fract((p3.xxy + p3.yxx) * p3.zyx);
}

vec3 evalPinprickStarLayer(
    vec3 dir,
    float gridScale,
    float densityThreshold,
    float pointRadius,
    float maxLinearPeak,
    float seedOffset
) {
    vec3 p = dir * gridScale + vec3(seedOffset);
    vec3 cell = floor(p);
    float rnd = hash31(cell);
    if (rnd < densityThreshold) return vec3(0.0);

    vec3 jitter = (hash33(cell + 19.17) - 0.5) * 0.66;
    vec3 localOffset = fract(p) - 0.5 - jitter;
    float d = length(localOffset);
    if (d >= pointRadius) return vec3(0.0);

    float core = smoothstep(pointRadius, pointRadius * 0.10, d);
    core *= core;

    float phase = rnd * 62.83;
    float breath = 0.70 + 0.30 * sin(uTime * (0.65 + fract(rnd * 13.7) * 0.85) + phase);

    vec3 silver = mix(vec3(0.74, 0.82, 0.96), vec3(0.94, 0.96, 1.0), fract(rnd * 7.3));
    vec3 tinted = mix(silver, uAccentColor, step(0.80, fract(rnd * 31.1)) * 0.52);

    float skyMask = smoothstep(-0.72, -0.06, dir.y);
    return tinted * (core * breath * maxLinearPeak * skyMask);
}

void main() {
    if (uStarVis <= 0.002) {
        gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }

    vec3 dir = normalize(vWorldDir);
    float cd = cos(uStarDrift);
    float sd = sin(uStarDrift);
    vec3 starDir = vec3(dir.x * cd - dir.z * sd, dir.y, dir.x * sd + dir.z * cd);

    vec3 starLinear = vec3(0.0);
    starLinear += evalPinprickStarLayer(starDir, 54.0, 0.982, 0.130, 0.045, 3.7);
    starLinear += evalPinprickStarLayer(starDir, 28.0, 0.987, 0.112, 0.125, 17.3);
    starLinear += evalPinprickStarLayer(starDir, 16.0, 0.993, 0.102, 0.215, 41.9);
    starLinear *= uStarVis;

    gl_FragColor = vec4(starLinear, 1.0);
    #include <colorspace_fragment>
}
`;

const PARALLAX_STAR_VERT = /* glsl */ `
attribute float aSeed;
attribute float aSize;

varying float vAlpha;
varying float vTintMix;

uniform float uTime;
uniform float uWeight;

void main() {
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    float breath = 0.65 + 0.35 * sin(uTime * (0.7 + aSeed * 0.9) + aSeed * 43.0);
    vAlpha = breath * uWeight;
    vTintMix = step(0.76, fract(aSeed * 19.7));

    float dist = max(1.5, -mvPos.z);
    gl_PointSize = clamp(aSize * (160.0 / dist), 1.5, 6.5);
    gl_Position = projectionMatrix * mvPos;
}
`;

const PARALLAX_STAR_FRAG = /* glsl */ `
precision highp float;

varying float vAlpha;
varying float vTintMix;

uniform vec3 uAccentColor;

void main() {
    if (vAlpha <= 0.003) discard;
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0) discard;

    float core = exp(-d * d * 9.5);
    vec3 col = mix(vec3(0.84, 0.90, 1.0), uAccentColor, vTintMix * 0.55);
    float a = core * vAlpha * 0.62;
    if (a <= 0.003) discard;

    gl_FragColor = vec4(col, a);
    #include <colorspace_fragment>
}
`;

// ============================================================================
// Geometry & Palette Helpers
// ============================================================================

const seeded01 = (i: number, salt: number): number => {
    let x = Math.imul(i + 1, 374761393) ^ Math.imul(salt + 1, 668265263);
    x = (x ^ (x >>> 13)) * 1274126177;
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
};

const hashSongKey = (key: string | undefined): number => {
    const str = key || 'default-song';
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i += 1) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
};

const buildParallaxStarsGeometry = (count = 260): THREE.BufferGeometry => {
    const positions = new Float32Array(count * 3);
    const seeds = new Float32Array(count);
    const sizes = new Float32Array(count);

    for (let i = 0; i < count; i += 1) {
        const u = seeded01(i, 101);
        const v = seeded01(i, 203);
        const theta = u * Math.PI * 2;
        const cosPhi = -0.35 + v * 1.33;
        const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
        const r = 10.5 + seeded01(i, 307) * 14.5;

        positions[i * 3] = r * sinPhi * Math.cos(theta);
        positions[i * 3 + 1] = r * cosPhi;
        positions[i * 3 + 2] = r * sinPhi * Math.sin(theta);

        seeds[i] = seeded01(i, 409);
        sizes[i] = 0.24 + seeded01(i, 503) * 0.34;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    geom.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    return geom;
};

const _hsl = { h: 0, s: 0, l: 0 };

const resolveVibrantVrColor = (
    hexOrCss: string | undefined,
    fallbackHex: string,
    minSat: number,
    maxSat: number,
    minLight: number,
    maxLight: number,
    out: THREE.Color,
): THREE.Color => {
    try {
        out.set(hexOrCss || fallbackHex);
    } catch {
        out.set(fallbackHex);
    }
    out.getHSL(_hsl);
    if (_hsl.s < 0.14) {
        out.set(fallbackHex);
        out.getHSL(_hsl);
    }
    const s = THREE.MathUtils.clamp(_hsl.s, minSat, maxSat);
    const l = THREE.MathUtils.clamp(_hsl.l, minLight, maxLight);
    out.setHSL(_hsl.h, s, l);
    return out;
};

const updateEnvThemePalettes = (
    primaryHex: string | undefined,
    accentHex: string | undefined,
    secondaryHex: string | undefined,
    env: SpatialEnvSharedState,
): void => {
    const vp = env.vibrantColors.primary;
    const va = env.vibrantColors.accent;
    const vs = env.vibrantColors.secondary;

    // 适度饱和度与亮度 (0.48..0.68)，确保星穹点缀色清澈不刺眼
    resolveVibrantVrColor(primaryHex, '#38bdf8', 0.42, 0.70, 0.50, 0.66, vp);
    resolveVibrantVrColor(accentHex || primaryHex, '#22d3ee', 0.48, 0.74, 0.52, 0.68, va);
    resolveVibrantVrColor(secondaryHex || primaryHex, '#818cf8', 0.40, 0.68, 0.48, 0.64, vs);

    const dVibrantSec = (vp.r - vs.r) ** 2 + (vp.g - vs.g) ** 2 + (vp.b - vs.b) ** 2;
    if (dVibrantSec < 0.025) {
        vs.getHSL(_hsl);
        vs.setHSL(
            (_hsl.h + 0.11) % 1,
            THREE.MathUtils.clamp(_hsl.s, 0.40, 0.68),
            THREE.MathUtils.clamp(_hsl.l - 0.03, 0.48, 0.66),
        );
    }
    const dVibrantAcc = (vp.r - va.r) ** 2 + (vp.g - va.g) ** 2 + (vp.b - va.b) ** 2;
    if (dVibrantAcc < 0.018) {
        va.getHSL(_hsl);
        va.setHSL(
            (_hsl.h + 1 - 0.08) % 1,
            THREE.MathUtils.clamp(_hsl.s + 0.05, 0.48, 0.74),
            THREE.MathUtils.clamp(_hsl.l + 0.03, 0.50, 0.68),
        );
    }

    // 双 4K Micro-OLED 护眼深空主调色板：严格按 MICRO_OLED_COMFORT_LIMITS 限幅并保持三色相分离
    const [satMin, satMax] = MICRO_OLED_COMFORT_LIMITS.paletteSat;
    const [lightMin, lightMax] = MICRO_OLED_COMFORT_LIMITS.paletteLight;
    const blendComfortColor = (
        vibrantCol: THREE.Color,
        slotIdx: number,
        out: THREE.Color,
    ): THREE.Color => {
        out.set(DEEP_SPACE_BASE_PALETTE[slotIdx % DEEP_SPACE_BASE_PALETTE.length]!);
        out.lerp(vibrantCol, MICRO_OLED_COMFORT_LIMITS.themeMixWeight);
        out.getHSL(_hsl);
        out.setHSL(
            _hsl.h,
            THREE.MathUtils.clamp(_hsl.s, satMin, satMax),
            THREE.MathUtils.clamp(_hsl.l, lightMin, lightMax),
        );
        return out;
    };

    const cp = env.colors.primary;
    const ca = env.colors.accent;
    const cs = env.colors.secondary;
    const hueIdx = Math.abs(Math.round(vp.getHex() % DEEP_SPACE_BASE_PALETTE.length));
    blendComfortColor(vp, hueIdx, cp);
    blendComfortColor(va, hueIdx + 1, ca);
    blendComfortColor(vs, hueIdx + 2, cs);

    const ensureDistinctComfortHue = (
        refCol: THREE.Color,
        targetCol: THREE.Color,
        hueOffset: number,
        minDistSq: number,
    ) => {
        const distSq =
            (refCol.r - targetCol.r) ** 2 +
            (refCol.g - targetCol.g) ** 2 +
            (refCol.b - targetCol.b) ** 2;
        if (distSq < minDistSq) {
            targetCol.getHSL(_hsl);
            targetCol.setHSL(
                (_hsl.h + hueOffset + 1) % 1,
                THREE.MathUtils.clamp(_hsl.s, satMin, satMax),
                THREE.MathUtils.clamp(_hsl.l, lightMin, lightMax),
            );
        }
    };

    ensureDistinctComfortHue(cp, cs, 0.12, 0.012);
    ensureDistinctComfortHue(cp, ca, -0.09, 0.010);
    ensureDistinctComfortHue(cs, ca, 0.09, 0.008);
};

export const SpatialCloudCrystalEnvironment: React.FC<SpatialCloudCrystalEnvironmentProps> = ({
    theme,
    audioPower,
    audioBands,
    calmDim = false,
    visualizerMode = 'diorama',
    paused = false,
    staticMode = false,
    songKey,
}) => {
    const vrBackgroundMode = usePicoSpatialStore(s => s.vrBackgroundMode);

    const domeRef = useRef<THREE.Mesh>(null);
    const parallaxStarsRef = useRef<THREE.Points>(null);

    const rippleStateRef = useRef({
        anchorInitialized: false,
        bassTracker: createDioramaBandTracker(),
        midTracker: createDioramaBandTracker(),
        trebleTracker: createDioramaBandTracker(),
        beatCounter: createDioramaBeatCounter(),
        cursors: [0, 0, 0],
        spawnCount: 0,
        lastParticleSpawn: [-100, -100, -100],
    });

    const initialEnvState = useMemo<SpatialEnvSharedState>(() => {
        const initialCalm = visualizerMode === 'still' ? 0.58 : calmDim ? 0.74 : 1.0;
        const state: SpatialEnvSharedState = {
            uTime: 0,
            timeStep: 0,
            rawDt: 1 / 90,
            isFrozen: paused || staticMode,
            paused,
            staticMode,
            viewportHeight: 1440,
            calmScale: initialCalm,
            songSeq: 0,
            songHash: hashSongKey(songKey),
            weights: {
                starry: vrBackgroundMode === 'starry' ? 1 : 0,
                auroraNebula: vrBackgroundMode === 'aurora-nebula' ? 1 : 0,
                silkStrings: vrBackgroundMode === 'silk-strings' ? 1 : 0,
                pulseParticles: vrBackgroundMode === 'pulse-particles' ? 1 : 0,
            },
            anchorPos: new THREE.Vector3(0, 1.55, 0),
            camPos: new THREE.Vector3(0, 1.55, 0),
            colors: {
                primary: new THREE.Color('#4f6d8e'),
                accent: new THREE.Color('#685888'),
                secondary: new THREE.Color('#3f7378'),
            },
            vibrantColors: {
                primary: new THREE.Color('#38bdf8'),
                accent: new THREE.Color('#22d3ee'),
                secondary: new THREE.Color('#818cf8'),
            },
            audio: {
                rawPower: 0,
                rawBass: 0,
                rawMid: 0,
                rawTreble: 0,
                bassSustained: 0,
                midSustained: 0,
                trebleSustained: 0,
                bassTransient: 0,
                midTransient: 0,
                trebleTransient: 0,
                bassOnset: false,
                midOnset: false,
                trebleOnset: false,
                pulseSeq: 0,
                pulseStrength: 0,
                pulseBand: 0,
            },
            partRippleSrc: Array.from(
                { length: SPATIAL_ENV_RIPPLE_COUNT },
                () => new THREE.Vector4(0, 0, 1, -100),
            ),
            partRippleShape: Array.from(
                { length: SPATIAL_ENV_RIPPLE_COUNT },
                () => new THREE.Vector4(0, 1, 0.5, 3),
            ),
            wakeBus: {
                activeCount: 0,
                slots: Array.from({ length: SPATIAL_WAKE_MAX_EMITTERS }, () => ({
                    pos: new THREE.Vector3(),
                    vel: new THREE.Vector3(),
                    sizeMul: 1,
                    colorRole: 0,
                    spread: 0.3,
                    count: 0,
                })),
            },
            colossusRepel: Array.from(
                { length: SPATIAL_COLOSSUS_REPEL_SLOTS },
                () => new THREE.Vector4(0, 0, -999, 0),
            ),
        };
        updateEnvThemePalettes(theme.primaryColor, theme.accentColor, theme.secondaryColor, state);
        return state;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const envRef: React.MutableRefObject<SpatialEnvSharedState> =
        useRef<SpatialEnvSharedState>(initialEnvState);

    // 1. 寂静星空材质与几何体（常驻超轻量内置层）
    const domeGeom = useMemo(() => new THREE.SphereGeometry(42, 40, 28), []);
    const domeUniforms = useMemo(() => ({
        uTime: { value: 0 },
        uStarVis: { value: initialEnvState.weights.starry * initialEnvState.calmScale },
        uStarDrift: { value: 0 },
        uAccentColor: { value: initialEnvState.vibrantColors.accent.clone() },
    }), [initialEnvState]);
    const domeMat = useMemo(() => new THREE.ShaderMaterial({
        vertexShader: STAR_DOME_VERT,
        fragmentShader: STAR_DOME_FRAG,
        uniforms: domeUniforms,
        side: THREE.BackSide,
        transparent: false,
        depthWrite: false,
        depthTest: false,
        toneMapped: false,
    }), [domeUniforms]);

    const parallaxGeom = useMemo(() => buildParallaxStarsGeometry(260), []);
    const parallaxUniforms = useMemo(() => ({
        uTime: { value: 0 },
        uWeight: { value: initialEnvState.weights.starry * initialEnvState.calmScale },
        uAccentColor: { value: initialEnvState.vibrantColors.accent.clone() },
    }), [initialEnvState]);
    const parallaxMat = useMemo(() => new THREE.ShaderMaterial({
        vertexShader: PARALLAX_STAR_VERT,
        fragmentShader: PARALLAX_STAR_FRAG,
        uniforms: parallaxUniforms,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: true,
        toneMapped: false,
    }), [parallaxUniforms]);

    useEffect(() => () => {
        domeGeom.dispose();
        domeMat.dispose();
        parallaxGeom.dispose();
        parallaxMat.dispose();
    }, [domeGeom, domeMat, parallaxGeom, parallaxMat]);

    const lastSongKeyRef = useRef<string | undefined>(songKey);
    useEffect(() => {
        if (songKey === lastSongKeyRef.current) return;
        lastSongKeyRef.current = songKey;
        const env = envRef.current;
        env.songSeq += 1;
        env.songHash = hashSongKey(songKey);
    }, [songKey]);

    useEffect(() => {
        const env = envRef.current;
        updateEnvThemePalettes(theme.primaryColor, theme.accentColor, theme.secondaryColor, env);
        domeUniforms.uAccentColor.value.copy(env.vibrantColors.accent);
        parallaxUniforms.uAccentColor.value.copy(env.vibrantColors.accent);
    }, [
        theme.primaryColor,
        theme.accentColor,
        theme.secondaryColor,
        domeUniforms,
        parallaxUniforms,
    ]);

    const triggerReactiveWavePulse = (
        bandIndex: 0 | 1 | 2,
        strengthScale: number,
        nowClock: number,
    ) => {
        const env = envRef.current;
        const rs = rippleStateRef.current;
        const gain = THREE.MathUtils.clamp(strengthScale, 0.15, 1.45);

        env.audio.pulseSeq += 1;
        env.audio.pulseStrength = gain;
        env.audio.pulseBand = bandIndex;

        // 每频段 >= 1.35s 最小槽位复用保护（3 槽 × 1.35s = 4.05s > 4.0s 波包寿命），杜绝活跃波包跳变
        const particleSlotFree = nowClock - rs.lastParticleSpawn[bandIndex]! >= 1.35;
        if (!particleSlotFree) return;
        rs.lastParticleSpawn[bandIndex] = nowClock;

        const slotInBand = rs.cursors[bandIndex]!;
        rs.cursors[bandIndex] = (slotInBand + 1) % SPATIAL_ENV_RIPPLE_SLOTS_PER_BAND;
        const globalSlot = bandIndex * SPATIAL_ENV_RIPPLE_SLOTS_PER_BAND + slotInBand;

        rs.spawnCount += 1;
        const n = rs.spawnCount;
        const r1 = seeded01(n, 53);
        const r2 = seeded01(n, 97);

        const theta = r1 * Math.PI * 2;
        const cosP = -0.85 + r2 * 1.70;
        const sinP = Math.sqrt(Math.max(0, 1 - cosP * cosP));
        env.partRippleSrc[globalSlot]!.set(
            sinP * Math.cos(theta),
            cosP,
            sinP * Math.sin(theta),
            nowClock,
        );

        if (bandIndex === 0) {
            env.partRippleShape[globalSlot]!.set(0.95 * gain, 0.85, 1.15, 1.7);
        } else if (bandIndex === 1) {
            env.partRippleShape[globalSlot]!.set(0.55 * gain, 1.05, 0.95, 2.1);
        } else {
            env.partRippleShape[globalSlot]!.set(0.30 * gain, 1.25, 0.85, 2.5);
        }
    };

    // Priority -10: 在所有子层默认 0 优先级 useFrame 之前完成 envRef 零分配更新，同时保持 R3F 自动渲染
    useFrame((state, delta) => {
        const env = envRef.current;
        const rs = rippleStateRef.current;
        env.wakeBus.activeCount = 0;
        for (let i = 0; i < SPATIAL_COLOSSUS_REPEL_SLOTS; i += 1) {
            env.colossusRepel[i]!.w = 0;
        }

        const rawDt = Math.min(Math.max(delta, 0.001), 0.1);
        const isFrozen = paused || staticMode;
        const timeStep = staticMode ? 0 : rawDt * (paused ? 0.22 : 1.0);

        env.rawDt = rawDt;
        env.isFrozen = isFrozen;
        env.paused = paused;
        env.staticMode = staticMode;
        env.timeStep = timeStep;
        if (timeStep > 0) {
            env.uTime += timeStep;
        }
        env.viewportHeight = Math.max(720, state.size.height * state.gl.getPixelRatio());

        state.camera.getWorldPosition(env.camPos);
        if (!rs.anchorInitialized || env.anchorPos.distanceToSquared(env.camPos) > 36) {
            env.anchorPos.copy(env.camPos);
            rs.anchorInitialized = true;
        }

        const calmTarget = visualizerMode === 'still'
            ? 0.58
            : calmDim
                ? 0.74
                : 1.0;
        env.calmScale = THREE.MathUtils.damp(env.calmScale, calmTarget, 3.2, rawDt);

        const w = env.weights;
        w.starry = THREE.MathUtils.damp(
            w.starry,
            vrBackgroundMode === 'starry' ? 1.0 : 0.0,
            4.0,
            rawDt,
        );
        w.auroraNebula = THREE.MathUtils.damp(
            w.auroraNebula,
            vrBackgroundMode === 'aurora-nebula' ? 1.0 : 0.0,
            4.0,
            rawDt,
        );
        w.silkStrings = THREE.MathUtils.damp(
            w.silkStrings,
            vrBackgroundMode === 'silk-strings' ? 1.0 : 0.0,
            4.0,
            rawDt,
        );
        w.pulseParticles = THREE.MathUtils.damp(
            w.pulseParticles,
            vrBackgroundMode === 'pulse-particles' ? 1.0 : 0.0,
            4.0,
            rawDt,
        );

        const rawPower = !isFrozen && audioPower ? audioPower.get() / 255 : 0;
        const rawBass = !isFrozen && audioBands ? audioBands.bass.get() / 255 : rawPower;
        const rawMid = !isFrozen && audioBands
            ? Math.max(audioBands.mid.get(), audioBands.vocal.get()) / 255
            : rawPower;
        const rawTreble = !isFrozen && audioBands ? audioBands.treble.get() / 255 : rawPower;

        const bassSig = stepDioramaBandTracker(rs.bassTracker, rawBass, rawDt);
        const midSig = stepDioramaBandTracker(rs.midTracker, rawMid, rawDt);
        const trebleSig = stepDioramaBandTracker(rs.trebleTracker, rawTreble, rawDt);
        const beatTriggers = stepDioramaBeatCounter(rs.beatCounter, getBeatFxFiredCounts());

        const aud = env.audio;
        aud.rawPower = rawPower;
        aud.rawBass = rawBass;
        aud.rawMid = rawMid;
        aud.rawTreble = rawTreble;
        aud.bassSustained = isFrozen ? 0 : bassSig.sustained;
        aud.midSustained = isFrozen ? 0 : midSig.sustained;
        aud.trebleSustained = isFrozen ? 0 : trebleSig.sustained;
        aud.bassTransient = isFrozen ? 0 : bassSig.transient;
        aud.midTransient = isFrozen ? 0 : midSig.transient;
        aud.trebleTransient = isFrozen ? 0 : trebleSig.transient;
        aud.bassOnset = !isFrozen && bassSig.onset;
        aud.midOnset = !isFrozen && midSig.onset;
        aud.trebleOnset = !isFrozen && trebleSig.onset;

        const reactiveEnvVisible =
            w.auroraNebula > 0.004 ||
            w.silkStrings > 0.004 ||
            w.pulseParticles > 0.004;

        if (!isFrozen && reactiveEnvVisible) {
            const nowClock = env.uTime;
            // 先触发高频、再中频/轻拍、最后低频/重拍：同帧并发时保证主重拍占据最终 pulseBand / pulseStrength
            if (trebleSig.onset) {
                triggerReactiveWavePulse(2, 0.45 + trebleSig.transient * 0.55, nowClock);
            }
            if (isBeatFxReady()) {
                const intensities = getBeatFxIntensities();
                const trackScale = getBeatFxTrackScale();
                if (beatTriggers.beat) {
                    const r = resolveDioramaBeatRipple(
                        'beat',
                        getBeatFxLastBeat(),
                        trackScale,
                        intensities.beat,
                    );
                    triggerReactiveWavePulse(r.index === 0 ? 0 : 1, r.strength, nowClock);
                }
                if (beatTriggers.downbeat) {
                    const r = resolveDioramaBeatRipple(
                        'downbeat',
                        getBeatFxLastDownbeat(),
                        trackScale,
                        intensities.downbeat,
                    );
                    triggerReactiveWavePulse(0, r.strength, nowClock);
                }
            } else {
                if (midSig.onset) {
                    triggerReactiveWavePulse(1, 0.50 + midSig.transient * 0.55, nowClock);
                }
                if (bassSig.onset) {
                    triggerReactiveWavePulse(0, 0.58 + bassSig.transient * 0.62, nowClock);
                }
            }
        }

        // 寂静星空内置层更新
        const starryVis = w.starry * env.calmScale;
        domeUniforms.uTime.value = env.uTime;
        domeUniforms.uStarVis.value = starryVis;
        if (!isFrozen && w.starry > 0.002) {
            domeUniforms.uStarDrift.value += rawDt * 0.0024;
        }
        if (domeRef.current) {
            domeRef.current.visible = w.starry > 0.002;
            if (domeRef.current.visible) {
                domeRef.current.position.copy(env.camPos);
            }
        }

        parallaxUniforms.uTime.value = env.uTime;
        parallaxUniforms.uWeight.value = starryVis;
        if (parallaxStarsRef.current) {
            parallaxStarsRef.current.visible = w.starry > 0.002;
            if (parallaxStarsRef.current.visible) {
                parallaxStarsRef.current.position.copy(env.anchorPos);
            }
        }
    }, -10);

    return (
        <group name="spatial-vr-environment">
            <mesh
                ref={domeRef}
                geometry={domeGeom}
                material={domeMat}
                renderOrder={-100}
                frustumCulled={false}
            />
            <points
                ref={parallaxStarsRef}
                geometry={parallaxGeom}
                material={parallaxMat}
                renderOrder={-95}
                frustumCulled={false}
            />
            <SpatialAuroraNebula
                active={vrBackgroundMode === 'aurora-nebula'}
                envRef={envRef}
            />
            <SpatialSilkStrings
                active={vrBackgroundMode === 'silk-strings'}
                envRef={envRef}
            />
            <SpatialPulseParticles
                active={vrBackgroundMode === 'pulse-particles'}
                envRef={envRef}
            />
            <SpatialBioFishSchools
                active={vrBackgroundMode === 'pulse-particles'}
                envRef={envRef}
            />
            <SpatialPulseShowpieces
                active={vrBackgroundMode === 'pulse-particles'}
                envRef={envRef}
            />
            <SpatialPulseColossus
                active={vrBackgroundMode === 'pulse-particles'}
                envRef={envRef}
            />
            <SpatialBiolumWake
                active={vrBackgroundMode === 'pulse-particles'}
                envRef={envRef}
            />
        </group>
    );
};
