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
import { usePicoSpatialStore } from './usePicoSpatialStore';
import { SpatialPulseShowpieces } from './SpatialPulseShowpieces';

// src/spatial/SpatialCloudCrystalEnvironment.tsx
// PICO Space Pro (双 4K Micro-OLED) 原生 3D 空间背景环境层（V2 自主弹性波包版）：
// 1. 寂静星空 (starry)         — 360° 三层无极点畸变针尖星天球 + 近景 6DoF 空间视差微星
// 2. 几何海   (geo-sea)        — 100% 零填充面·纯发光线框 85m 等边三角晶格海洋（fwidth 抗锯齿线芯+微晕+交点星芒，自主弹性海浪波包流光）
// 3. 律动粒子 (pulse-particles) — ≤14,000 枚独立随机漂移的 8 种形态星团（寿命重生）+ 稀疏银河微尘（镜台同源弹性波包涟漪，零扑脸眩晕）
// 4. 空       (void)           — 100% #000000 纯黑无垠真空，过渡完成后全部环境网格 visible=false 零 GPU 开销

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
}

const RIPPLE_SLOTS_PER_BAND = 3;
const RIPPLE_BAND_COUNT = 3;
const RIPPLE_COUNT = RIPPLE_BAND_COUNT * RIPPLE_SLOTS_PER_BAND; // 9 live autonomous wave-packet slots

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
// 2. 几何海 (geo-sea) — 零填充面 · 85m 纯发光线框等边三角晶格海洋
//    100% 镂空无实体面（内部直接 discard），仅渲染抗锯齿几何框线与顶点交点微芒，
//    由 9 槽位自主弹性海浪波包驱动立体线框巨浪由舞台向 85m 远海天际翻滚传播。
// ============================================================================

const GEO_SEA_VERT = /* glsl */ `
#define RIPPLE_COUNT ${RIPPLE_COUNT}

attribute vec3 aBarycentric;

varying vec3 vBary;
varying float vRadialDist;
varying float vIdleCrest;
varying float vAudioReaction;
varying float vColorPhase;

uniform float uTime;
uniform float uSeaWeight;
uniform float uTrebleDetail;
uniform vec4 uSeaRippleSrc[RIPPLE_COUNT];   // xy: localXZ origin, z: timeDecay, w: birthTime
uniform vec4 uSeaRippleShape[RIPPLE_COUNT]; // x: amplitudeM, y: speedMps, z: widthM, w: wavenumber

float evalSeaRipplePacket(float r, float age, float timeDecay, vec4 shape) {
    float dr = r - age * shape.y;
    float env = exp(-(dr * dr) / max(0.25, shape.z * shape.z));
    float carrier = sin(dr * shape.w);
    return shape.x * env * carrier * exp(-age * timeDecay) * exp(-r * 0.022);
}

void main() {
    vBary = aBarycentric;
    vec2 xz = position.xz;
    vRadialDist = length(xz);

    float t = uTime;

    // 静息深海长周期慢涌（连续柔和、绝不空闪，与真实音频激励严格解耦）
    float idle1 = sin(xz.x * 0.24 + xz.y * 0.19 + t * 0.58) * 0.22;
    float idle2 = cos(xz.x * -0.17 + xz.y * 0.31 - t * 0.44) * 0.16;
    float idle3 = sin((xz.x - xz.y) * 0.42 + t * 0.72) * 0.08;
    float idleWave = idle1 + idle2 + idle3;
    vIdleCrest = clamp(idleWave / 0.44 * 0.5 + 0.5, 0.0, 1.0);

    // 9 槽位自主弹性海浪波包叠加（三波源立体交叉干涉）
    float audioWave = 0.0;
    for (int i = 0; i < RIPPLE_COUNT; i += 1) {
        vec4 src = uSeaRippleSrc[i];
        vec4 shp = uSeaRippleShape[i];
        float age = uTime - src.w;
        if (shp.x <= 0.0005 || age < 0.0 || age > 9.5) continue;
        float distToEpicenter = distance(xz, src.xy);
        audioWave += evalSeaRipplePacket(distToEpicenter, age, src.z, shp);
    }

    // 持续高频仅在已涌起的音浪波峰上叠加细微折脊纹理，静默海面绝对平滑
    float crestGate = smoothstep(0.05, 0.42, abs(audioWave));
    audioWave += sin(xz.x * 1.35 + t * 2.6) * cos(xz.y * 1.35 - t * 2.3) * (uTrebleDetail * crestGate * 0.085);

    float clampedAudio = clamp(audioWave, -1.35, 1.35);
    float dispY = (idleWave + clampedAudio) * (0.35 + 0.65 * uSeaWeight);
    // 远海天际微沉弧度，增强无垠海平线地球曲率深邃感
    float horizonCurvature = -0.00038 * vRadialDist * vRadialDist;

    vAudioReaction = clamp(abs(clampedAudio) / 0.72, 0.0, 1.0);
    vColorPhase = xz.x * 0.035 + xz.y * 0.025 + uTime * 0.06;

    vec3 displacedPos = vec3(position.x, position.y + dispY + horizonCurvature, position.z);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(displacedPos, 1.0);
}
`;

const GEO_SEA_FRAG = /* glsl */ `
precision highp float;

varying vec3 vBary;
varying float vRadialDist;
varying float vIdleCrest;
varying float vAudioReaction;
varying float vColorPhase;

uniform float uSeaWeight;
uniform float uCalmScale;
uniform vec3 uPrimaryColor;
uniform vec3 uAccentColor;
uniform vec3 uSecondaryColor;

void main() {
    if (uSeaWeight <= 0.002) discard;

    // 82m 辽阔远海平滑渐隐，彻底消除脚底小方片截断感
    float horizonFade = exp(-pow(vRadialDist / 44.0, 2.25)) * smoothstep(84.0, 26.0, vRadialDist);
    // 脚下正中心 0.8m 极近处轻柔收暗防低头眩光
    float nadirGuard = smoothstep(0.45, 2.10, vRadialDist);
    float masterVis = horizonFade * nadirGuard * uSeaWeight * uCalmScale;
    if (masterVis <= 0.002) discard;

    // 屏幕空间像素级精确距离（fwidth 能量守恒抗锯齿，远海亚像素自动衰减防闪烁）
    vec3 fw = max(fwidth(vBary), vec3(1e-4));
    vec3 baryPx = vBary / fw;
    float edgePx = min(min(baryPx.x, baryPx.y), baryPx.z);

    // 严格「不要面，只要框」：距离框线超过 3.8 屏幕像素的三角面内部 100% 直接丢弃，零任何面填充！
    if (edgePx > 3.85) discard;

    // 亚像素三角形能量守恒系数：远海密集网格自动转化为柔和细丝，杜绝摩尔纹与像素跳闪
    float triRadiusPx = 1.0 / max(max(fw.x, fw.y), fw.z);
    float subpixelEnergy = clamp(triRadiusPx / 3.4, 0.06, 1.0);

    // 1.15px 锐利线芯 + 3.4px 柔和霓虹光晕
    float coreLine = 1.0 - smoothstep(0.32, 1.32, edgePx);
    float haloLine = exp(-edgePx * 0.82) * 0.36;

    // 第二小重心像素距 = 距三角形顶点（6 线交汇节点）的精确像素距离 -> 几何交点星芒
    float secondEdgePx = max(min(baryPx.x, baryPx.y), min(max(baryPx.x, baryPx.y), baryPx.z));
    float vertexNode = exp(-secondEdgePx * secondEdgePx * 0.24) * (0.28 + 0.72 * vAudioReaction);

    float lineProfile = (coreLine + haloLine + vertexNode * 0.65) * subpixelEnergy;
    if (lineProfile <= 0.003) discard;

    // 三色相空间流转调色板：静息态为幽邃冷青/靛紫细框，音浪波峰滚过时绽放高亮强调色与冰白线芯
    vec3 wgt = max(vec3(0.0), 0.5 + 0.5 * cos(vColorPhase - vec3(0.0, 2.094, 4.188)));
    wgt *= wgt;
    wgt /= max(wgt.x + wgt.y + wgt.z, 0.001);
    vec3 basePalette = uPrimaryColor * wgt.x + uSecondaryColor * wgt.y + uAccentColor * wgt.z;

    float idleAlpha = mix(0.11, 0.24, smoothstep(0.25, 0.88, vIdleCrest));
    float audioAlpha = vAudioReaction * 0.64;
    float totalAlpha = clamp((idleAlpha + audioAlpha) * lineProfile * masterVis, 0.0, 0.90);
    if (totalAlpha <= 0.0025) discard;

    float hotWhite = clamp(vAudioReaction * (coreLine * 0.52 + vertexNode * 0.58), 0.0, 0.78);
    vec3 hotCol = mix(basePalette, uAccentColor, vAudioReaction * 0.65);
    vec3 finalRgb = mix(hotCol * (0.68 + 0.45 * vAudioReaction), vec3(0.94, 0.98, 1.0), hotWhite);

    gl_FragColor = vec4(finalRgb, totalAlpha);
    #include <colorspace_fragment>
}
`;

// ============================================================================
// 3. 律动粒子 (pulse-particles) — 独立随机漂移的多形态星团 + 稀疏银河微尘
//    去轨道化：每团由 seeded 出生点 + 着色器内时间驱动的缓漂/低频旋度噪声/寿命淡入淡出重生；
//    承袭镜台 Diorama 自主弹性波包与硬件裁剪管线。零每帧 CPU 缓冲写入。
// ============================================================================

/** 律动粒子全部可调参数（集中管理）。 */
export const PULSE_PARTICLE_TUNING = {
    seed: 20260611,
    /** 总点数上限（团点 + 微尘） */
    totalPointBudget: 14000,
    moteCount: 800,
    minPointsPerCluster: 120,
    /** 团尺寸分级：半径在 [rMin, rMax] 内对数均匀分布；出生壳层 [shellMin, shellMax] m */
    sizeClasses: [
        { count: 8, rMin: 0.35, rMax: 0.7, shellMin: 7.5, shellMax: 26.0 },
        { count: 6, rMin: 0.7, rMax: 1.3, shellMin: 12.0, shellMax: 36.0 },
        { count: 3, rMin: 1.3, rMax: 2.4, shellMin: 30.0, shellMax: 52.0 },
        { count: 2, rMin: 2.8, rMax: 4.2, shellMin: 40.0, shellMax: 70.0 },
    ],
    /** 团型数量（0 旋臂 1 编织环 2 球壳 3 薄盘星云 4 双螺旋带 5 彗星流 6 噪声云 7 同心多环） */
    kindCount: 8,
    /** 漂移 / 寿命 */
    driftSpeedMin: 0.03,
    driftSpeedMax: 0.10,
    lifeMin: 40,
    lifeMax: 90,
    /** 寿命首尾淡入淡出占比（≥40s×0.09≈3.6s，保证重生无突跳） */
    fadeFraction: 0.09,
    /** 预生成的出生点槽位数（寿命轮转取模） */
    birthCycles: 3,
    /** 低频旋度噪声：空间频率 / 时间频率 / 幅度(m) */
    curlSpatial: 0.07,
    curlTime: 0.045,
    curlAmp: 0.9,
    /** 漂移方向切向偏置（0=纯随机，1=纯环绕） */
    driftTangentBias: 0.6,
    /** 出生点：避开正前方歌词走廊的半锥角(°) 与出生点垂直方向限幅；团间最小间距 = (ri+rj)*k + margin */
    corridorHalfAngleDeg: 32,
    maxAbsDirY: 0.75,
    spacingScale: 1.35,
    spacingMargin: 2.0,
    /** 响应：每团随机增益 / 非偏好频段衰减 / 位移（较旧版减半）/ 呼吸 / 局部闪亮 */
    gainMin: 0.4,
    gainMax: 1.4,
    offBandWeight: 0.28,
    displacement: 0.17,
    breathIdle: 0.035,
    breathAudio: 0.05,
    /** 流速：基础 / 音乐增量上限 / 总上限 / 阻尼（damp 系数，越小越“黏”） */
    flowBase: 0.22,
    flowMusicMax: 0.12,
    flowCap: 0.34,
    flowDamping: 0.9,
    /** 团自转（rad/s，随机符号）与内部涡流幅度（相对半径） */
    spinMin: 0.02,
    spinMax: 0.06,
    swirlAmp: 0.12,
    /** 点尺寸随团半径放大（0.35m→min, 3.2m→max） */
    sizeScaleMin: 0.85,
    sizeScaleMax: 1.7,
    /** 视距：近眼淡出 / 远端淡出 */
    nearFade: [3.15, 4.45] as const,
    farFade: [62.0, 80.0] as const,
    /** Deep-space depth dimming: alpha x mix(1, distAlphaMin, smoothstep(distDim[0], distDim[1], camDist)); size x mix(1, distSizeMin, ..) */
    distDim: [8.0, 40.0] as const,
    distAlphaMin: 0.25,
    distSizeMin: 0.72,
    /** Far objects shift toward this cool dark desaturated tint (farTintMix at full distance) and darken by distDarken */
    farTint: [0.30, 0.38, 0.52] as const,
    farTintMix: 0.55,
    distDarken: 0.55,
    /** Overall intensity multipliers (previously 1.0) */
    pointAlphaScale: 0.7,
    glowAlphaScale: 0.65,
    /** Overbright clamps (max channel) for core / glow pass, glow alpha cap */
    coreColorCap: 0.78,
    glowColorCap: 0.62,
    glowAlphaCap: 0.14,
    /** Palette: HSL saturation range / lightness range for particle colours, weight of theme colour vs space palette */
    paletteSat: [0.35, 0.5] as const,
    paletteLight: [0.4, 0.58] as const,
    themeWeight: 0.3,
    spacePalette: ['#5f7fa6', '#7c6a9e', '#4f8a8c', '#a08c78', '#a07482'] as const,
} as const;

interface PulseClusterPlan {
    radius: number;
    points: number;
    kind: number;
    slot: number;
    life: number;
    offset: number;
    driftSpeed: number;
    gain: number;
    band: number;
    spin: number;
    births: Array<[number, number, number, number]>; // x,y,z,seed
}

const buildPulseClusterPlan = (): PulseClusterPlan[] => {
    const T = PULSE_PARTICLE_TUNING;
    let s = T.seed >>> 0;
    const rnd = (): number => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const plans: PulseClusterPlan[] = [];
    const shells: Array<[number, number]> = [];
    for (const cls of T.sizeClasses) {
        for (let k = 0; k < cls.count; k += 1) {
            const radius = Math.exp(Math.log(cls.rMin) + rnd() * (Math.log(cls.rMax) - Math.log(cls.rMin)));
            const ci = plans.length;
            const life = T.lifeMin + rnd() * (T.lifeMax - T.lifeMin);
            plans.push({
                radius,
                points: 0,
                kind: (ci * 3) % T.kindCount,
                slot: ci % 3,
                life,
                offset: rnd() * life,
                driftSpeed: T.driftSpeedMin + rnd() * (T.driftSpeedMax - T.driftSpeedMin),
                gain: T.gainMin + rnd() * (T.gainMax - T.gainMin),
                band: Math.floor(rnd() * 3),
                spin: (rnd() < 0.5 ? -1 : 1) * (T.spinMin + rnd() * (T.spinMax - T.spinMin)),
                births: [],
            });
            shells.push([cls.shellMin, cls.shellMax]);
        }
    }

    // 点数按半径线性分配，总量受预算约束
    const clusterBudget = T.totalPointBudget - T.moteCount;
    const radiusSum = plans.reduce((a, p) => a + p.radius, 0);
    for (const p of plans) {
        p.points = Math.max(T.minPointsPerCluster, Math.floor((clusterBudget * p.radius) / radiusSum));
    }

    // 出生点：由大到小放置，球壳采样 + 避开前方走廊 + 拒绝采样最小间距（全部槽位互斥）
    const placed: Array<{ x: number; y: number; z: number; r: number }> = [];
    const cosCorridor = Math.cos((T.corridorHalfAngleDeg * Math.PI) / 180);
    const order = plans.map((_, i) => i).sort((a, b) => plans[b]!.radius - plans[a]!.radius);
    for (const ci of order) {
        const plan = plans[ci]!;
        const [shellMin, shellMax] = shells[ci]!;
        for (let slot = 0; slot < T.birthCycles; slot += 1) {
            let relax = 1;
            let best: [number, number, number, number] | null = null;
            for (let attempt = 0; attempt < 400 && !best; attempt += 1) {
                if (attempt > 0 && attempt % 100 === 0) relax *= 0.8;
                const dy = (rnd() * 2 - 1) * T.maxAbsDirY;
                const az = rnd() * Math.PI * 2;
                const ring = Math.sqrt(1 - dy * dy);
                const dx = Math.cos(az) * ring;
                const dz = Math.sin(az) * ring;
                const dist = shellMin + rnd() * (shellMax - shellMin);
                // 走廊：前方 -Z 半锥角 + 团自身角半径
                const angHalf = Math.acos(cosCorridor) + Math.asin(Math.min(1, (plan.radius * 1.2) / dist));
                if (Math.acos(Math.max(-1, Math.min(1, -dz))) < angHalf) continue;
                const x = dx * dist;
                const y = dy * dist;
                const z = dz * dist;
                let ok = true;
                for (const q of placed) {
                    const need = (plan.radius + q.r) * T.spacingScale * relax + T.spacingMargin * relax;
                    if (Math.hypot(x - q.x, y - q.y, z - q.z) < need) { ok = false; break; }
                }
                if (ok) best = [x, y, z, rnd()];
            }
            if (!best) {
                // 极端兜底：背向 +Z 半球
                const az = rnd() * Math.PI - Math.PI / 2;
                const dist = shellMax;
                best = [Math.sin(az) * dist * 0.5, (rnd() - 0.5) * 6, Math.cos(az) * dist, rnd()];
            }
            plan.births.push(best);
            placed.push({ x: best[0], y: best[1], z: best[2], r: plan.radius });
        }
    }
    return plans;
};

const PULSE_CLUSTER_PLAN: readonly PulseClusterPlan[] = buildPulseClusterPlan();
const PULSE_CLUSTER_COUNT = PULSE_CLUSTER_PLAN.length;
const PULSE_BIRTH_CYCLES = PULSE_PARTICLE_TUNING.birthCycles;

const makePulseClusterUniformArrays = () => ({
    a: PULSE_CLUSTER_PLAN.map(p => new THREE.Vector4(p.radius, p.life, p.offset, p.driftSpeed)),
    b: PULSE_CLUSTER_PLAN.map(p => new THREE.Vector4(p.gain, p.band, p.spin, p.kind)),
    birth: PULSE_CLUSTER_PLAN.flatMap(p => p.births.map(b => new THREE.Vector4(b[0], b[1], b[2], b[3]))),
});

const glslFloat = (v: number): string => (Number.isInteger(v) ? `${v}.0` : `${v}`);

const COHERENT_PARTICLES_VERT = /* glsl */ `
#define RIPPLE_COUNT ${RIPPLE_COUNT}
#define CLUSTER_COUNT ${PULSE_CLUSTER_COUNT}
#define BIRTH_CYCLES ${PULSE_BIRTH_CYCLES}

attribute vec3 aNormal;
attribute vec3 aAnchor;
attribute vec4 aScale; // x: localRadius, y: layerKind (1=cluster, 2=mote), z: colorSlot, w: phase
attribute vec2 aWave;  // cluster: (clusterIdx, pointMask); mote: (flowDir, riseSpeed)

uniform float uTime;
uniform float uTravelPhase;
uniform float uParticleWeight;
uniform float uCalmScale;
uniform float uGlowPass;
uniform float uFlowSpeed;
uniform float uMidSway;
uniform float uTrebleDetail;
uniform float uViewportHeight;
uniform vec3 uPrimaryColor;
uniform vec3 uAccentColor;
uniform vec3 uSecondaryColor;
uniform vec4 uPartRippleSrc[RIPPLE_COUNT];   // xyz: unitSphereDir, w: birthTime
uniform vec4 uPartRippleShape[RIPPLE_COUNT]; // x: strength, y: speed, z: width, w: wavenumber
uniform vec4 uClusterA[CLUSTER_COUNT];       // radius, lifetime, timeOffset, driftSpeed
uniform vec4 uClusterB[CLUSTER_COUNT];       // gain, band, spinRate(rad/s), kind
uniform vec4 uClusterBirth[CLUSTER_COUNT * BIRTH_CYCLES]; // xyz birth, w seed

varying vec3 vColor;
varying float vAlpha;
varying float vReaction;

vec3 rotateYX(vec3 v, float ay, float ax) {
    float cy = cos(ay);
    float sy = sin(ay);
    vec3 ry = vec3(v.x * cy + v.z * sy, v.y, -v.x * sy + v.z * cy);
    float cx = cos(ax);
    float sx = sin(ax);
    return vec3(ry.x, ry.y * cx - ry.z * sx, ry.y * sx + ry.z * cx);
}

vec3 curlDrift3D(vec3 p, float phase, float t) {
    // FIX(twitch): hash seeds ONLY from the stable per-cluster/per-point phase. It used to hash dot(p,..) where p
    // (cluster centre / mote position) moves every frame, so fract(sin(huge)) re-rolled slowOrb frequencies and
    // phases each frame -> metre-scale per-frame jumps of whole clusters and motes (the visible 'twitching').
    float s1 = fract(sin(phase * 12.9898 + 4.137) * 43758.5453);
    float s2 = fract(s1 * 17.31 + 0.6180339);
    float s3 = fract(s2 * 23.77 + s1 * 11.13);
    vec3 wave = vec3(
        sin(p.y * 1.4 + p.z * 1.1 + t * 0.92 + phase) * cos(p.z * 0.9 - t * 0.54),
        sin(p.z * 1.3 + p.x * 1.2 - t * 0.84 + phase * 1.3) * cos(p.x * 1.0 + t * 0.49),
        sin(p.x * 1.5 + p.y * 1.1 + t * 0.88 - phase * 0.7) * cos(p.y * 1.1 - t * 0.58)
    );
    vec3 slowOrb = vec3(
        sin(t * (0.72 + s1 * 0.35) + s2 * 6.2831853),
        cos(t * (0.68 + s2 * 0.35) + s3 * 6.2831853),
        sin(t * (0.75 + s3 * 0.35) + s1 * 6.2831853)
    ) * 0.38;
    return wave * 0.52 + slowOrb;
}

float evalParticlePacket(float r, float age, vec4 shape) {
    float dr = r - age * shape.y;
    float k = min(shape.w, 6.4); // Nyquist 安全波数上限，杜绝波峰散碎化
    float packet = exp(-(dr * dr) / max(0.04, shape.z * shape.z)) * sin(dr * k);
    // FIX(twitch): soft attack + guaranteed-zero tail before the ring-buffer slot can be reused (no pop on reuse)
    float env = smoothstep(0.0, 0.55, age) * (1.0 - smoothstep(2.7, 4.0, age)) * exp(-age * 0.45);
    return shape.x * packet * env * exp(-r * 0.34);
}

void cullPoint() {
    gl_PointSize = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = vec3(0.0);
    vAlpha = 0.0;
    vReaction = 0.0;
}

void main() {
    if (uParticleWeight <= 0.003) {
        cullPoint();
        return;
    }

    float localRadius = max(aScale.x, 0.22);
    float layerKind = aScale.y;
    float colorSlot = aScale.z;
    float phase = aScale.w;

    float audioSwell = 0.0;
    float extraMask = 1.0;
    float sizeScale = 1.0;
    vec3 localWorld = vec3(0.0);
    vec3 shadePos = vec3(0.0);

    if (layerKind < 1.5) {
        // 星团：独立随机出生点 + 时间驱动缓漂 + 低频旋度噪声 + 寿命淡入淡出重生（零 CPU 逐帧更新）
        int ci = int(aWave.x + 0.5);
        vec4 cA = uClusterA[ci];
        vec4 cB = uClusterB[ci];
        float clusterR = cA.x;
        float lifeT = cA.y;
        float tc = uTime + cA.z;
        float cyc = floor(tc / lifeT);
        float fr = tc / lifeT - cyc;
        float fadeF = ${glslFloat(PULSE_PARTICLE_TUNING.fadeFraction)};
        float lifeFade = smoothstep(0.0, fadeF, fr) * (1.0 - smoothstep(1.0 - fadeF, 1.0, fr));
        if (lifeFade < 0.004) {
            cullPoint();
            return;
        }

        int slot = int(mod(cyc, float(BIRTH_CYCLES)));
        vec4 bd = uClusterBirth[ci * BIRTH_CYCLES + slot];
        vec3 bdir = normalize(bd.xyz);
        float sa = bd.w * 6.2831853;
        vec3 rndv = vec3(cos(sa), (fract(bd.w * 7.31) - 0.5) * 0.7, sin(sa));
        vec3 dirv = normalize(rndv - bdir * dot(rndv, bdir) * ${glslFloat(PULSE_PARTICLE_TUNING.driftTangentBias)});

        vec3 clusterCenter = bd.xyz + dirv * (cA.w * fr * lifeT);
        clusterCenter += curlDrift3D(clusterCenter * ${glslFloat(PULSE_PARTICLE_TUNING.curlSpatial)}, bd.w * 6.2831853, uTime * ${glslFloat(PULSE_PARTICLE_TUNING.curlTime)}) * ${glslFloat(PULSE_PARTICLE_TUNING.curlAmp)};

        // 缓慢自转（rad/s，按基础流速归一）；彗星流头部朝向漂移方向
        float spinY = bd.w * 6.2831853 + uTravelPhase * cB.z / ${glslFloat(PULSE_PARTICLE_TUNING.flowBase)};
        float spinX = (fract(bd.w * 13.7) - 0.5) * 1.5;
        if (cB.w > 4.5 && cB.w < 5.5) {
            spinY = atan(dirv.x, dirv.z);
            spinX = 0.0;
        }

        vec3 unitPos = position / localRadius;
        vec3 rotPos = rotateYX(position, spinY, spinX);
        vec3 rotUnit = rotateYX(unitPos, spinY, spinX);
        vec3 rotNorm = rotateYX(normalize(aNormal), spinY, spinX);
        shadePos = rotUnit;

        // 空间一致的波包：以团内点的世界方向取距，音浪自远而近扫过各团
        vec3 waveDir = normalize(clusterCenter + rotPos);
        float gainC = cB.x;
        for (int i = 0; i < RIPPLE_COUNT; i += 1) {
            vec4 src = uPartRippleSrc[i];
            vec4 shp = uPartRippleShape[i];
            float age = uTime - src.w;
            if (shp.x <= 0.001 || age < 0.0 || age > 4.6) continue;
            float bandSel = floor(float(i) / 3.0);
            float bw = abs(bandSel - cB.y) < 0.5 ? 1.0 : ${glslFloat(PULSE_PARTICLE_TUNING.offBandWeight)};
            audioSwell += evalParticlePacket(distance(waveDir, src.xyz) * 2.15, age, shp) * bw;
        }
        audioSwell *= gainC;

        // FIX(twitch): removed the uTime*2.8 'fine' displacement term (0.45 Hz per-point oscillation gated by noisy treble)

        float swellC = clamp(audioSwell, -1.55, 1.55);
        // 呼吸（整体缩放）+ 减半的法向位移；待机以 uTime 呼吸，不依赖流速
        float breath = 1.0 + ${glslFloat(PULSE_PARTICLE_TUNING.breathIdle)} * sin(uTime * 0.42 + bd.w * 17.0)
                     + swellC * ${glslFloat(PULSE_PARTICLE_TUNING.breathAudio)};
        vec3 internalFlow = curlDrift3D(unitPos * 1.25, phase, uTravelPhase * 0.88) * (${glslFloat(PULSE_PARTICLE_TUNING.swirlAmp)} * localRadius);
        vec3 midDrift = dirv * (sin(uTime * 0.3 + phase) * 0.06 * uMidSway * localRadius);

        localWorld = clusterCenter + rotPos * breath + rotNorm * (swellC * ${glslFloat(PULSE_PARTICLE_TUNING.displacement)} * localRadius) + internalFlow + midDrift;
        extraMask = lifeFade * aWave.y;
        sizeScale = mix(${glslFloat(PULSE_PARTICLE_TUNING.sizeScaleMin)}, ${glslFloat(PULSE_PARTICLE_TUNING.sizeScaleMax)}, clamp((clusterR - 0.35) / 2.85, 0.0, 1.0));
    } else {
        // 稀疏银河环流微尘（差速螺旋巡航 + 垂直无接缝循环上升，衬托深空流动感且不填满留白）
        float rCyl = aAnchor.x + 0.58 * sin(uTravelPhase * 0.26 + phase);
        float flowSign = aWave.x;
        float riseSpeed = aWave.y;
        float moteOmega = flowSign * (0.46 / sqrt(max(rCyl, 4.2)));
        float th = aAnchor.z + uTravelPhase * moteOmega;

        float ySpan = 23.0;
        float yWrapped = mod(aAnchor.y + 10.5 + uTravelPhase * riseSpeed, ySpan) - 10.5;
        extraMask = smoothstep(-10.5, -7.8, yWrapped) * (1.0 - smoothstep(9.8, 12.5, yWrapped));

        vec3 moteBase = vec3(sin(th) * rCyl, yWrapped, -cos(th) * rCyl);
        vec3 moteDrift = curlDrift3D(moteBase * 0.16, phase, uTravelPhase * 0.68) * 0.68;
        localWorld = moteBase + moteDrift;
        shadePos = normalize(localWorld + vec3(0.0, 0.001, 0.0));

        for (int i = 0; i < 3; i += 1) {
            vec4 src = uPartRippleSrc[i];
            vec4 shp = uPartRippleShape[i];
            float age = uTime - src.w;
            if (shp.x <= 0.001 || age < 0.0 || age > 4.6) continue;
            audioSwell += evalParticlePacket(distance(shadePos, src.xyz) * 1.85, age, shp) * 0.58;
        }
    }

    float amplitude = layerKind < 1.5 ? 0.34 : 0.16;
    float d = clamp(abs(clamp(audioSwell, -1.55, 1.55) * amplitude) / 0.34, 0.0, 1.0);
    float crestGate = smoothstep(0.06, 0.44, abs(audioSwell));

    // 正前方中央歌词视锥净空保护（杜绝任何游弋粒子穿入近景歌词阅读窗口）
    float inFrontBox = (1.0 - smoothstep(2.5, 3.8, abs(localWorld.x)))
                     * (1.0 - smoothstep(1.55, 2.55, abs(localWorld.y - 0.15)))
                     * smoothstep(-7.0, -5.6, localWorld.z)
                     * (1.0 - smoothstep(-1.1, -0.2, localWorld.z));
    float corridorClearance = 1.0 - inFrontBox;

    vec3 worldPos = (modelMatrix * vec4(localWorld, 1.0)).xyz;
    float camDist = distance(worldPos, cameraPosition);

    // 严格保护中央 R < 3.15m 舞台净空球；远端淡出覆盖大尺寸远景团
    float nearLife = smoothstep(${glslFloat(PULSE_PARTICLE_TUNING.nearFade[0])}, ${glslFloat(PULSE_PARTICLE_TUNING.nearFade[1])}, camDist);
    float farLife = 1.0 - smoothstep(${glslFloat(PULSE_PARTICLE_TUNING.farFade[0])}, ${glslFloat(PULSE_PARTICLE_TUNING.farFade[1])}, camDist);
    float life = nearLife * farLife * extraMask * corridorClearance * uParticleWeight * uCalmScale;
    float depthT = smoothstep(${glslFloat(PULSE_PARTICLE_TUNING.distDim[0])}, ${glslFloat(PULSE_PARTICLE_TUNING.distDim[1])}, camDist);
    life *= mix(1.0, ${glslFloat(PULSE_PARTICLE_TUNING.distAlphaMin)}, depthT);

    float baseLayerAlpha = layerKind < 1.5 ? 0.52 : 0.30;
    vAlpha = uGlowPass > 0.5
        ? (life * smoothstep(0.08, 0.80, d) * 0.54 * ${glslFloat(PULSE_PARTICLE_TUNING.glowAlphaScale)})
        : (life * min(0.90, baseLayerAlpha + d * 0.42) * ${glslFloat(PULSE_PARTICLE_TUNING.pointAlphaScale)});

    // Adreno 硬件裁剪：不可见微粒与静止态光晕微粒直接零开销剔除
    if (vAlpha < 0.004) {
        cullPoint();
        return;
    }

    vec4 mvPos = viewMatrix * vec4(worldPos, 1.0);
    if (mvPos.z >= -0.05) {
        cullPoint();
        return;
    }

    // 双 4K Micro-OLED 高像素密度精细星点尺寸（团越大点越大，补偿低密度）
    float sizeBaseWorld = layerKind > 1.5 ? 0.024 : 0.030 * sizeScale;
    float sizeGainWorld = layerKind > 1.5 ? 0.030 : 0.052 * sizeScale;
    float glowExpand = mix(1.0, 2.15, uGlowPass);
    float sizeWorld = (sizeBaseWorld + (pow(d, 2.3) + uTrebleDetail * crestGate * 0.06) * sizeGainWorld) * glowExpand * mix(1.0, ${glslFloat(PULSE_PARTICLE_TUNING.distSizeMin)}, depthT);
    float projectedPx = sizeWorld * uViewportHeight * projectionMatrix[1][1] * 0.5 / (-mvPos.z);
    gl_PointSize = clamp(projectedPx, mix(1.3, 1.9, uGlowPass), mix(11.2, 23.0, uGlowPass));
    gl_Position = projectionMatrix * mvPos;

    // 三色相谐波流转 + 音浪波峰高光偏移（软上限防过曝闪白）
    float gradPhase = (dot(shadePos, vec3(0.24, 0.18, 0.15)) + colorSlot * 0.33 + uTravelPhase * 0.045) * 6.2831853;
    vec3 wgt = max(vec3(0.0), 0.5 + 0.5 * cos(gradPhase - vec3(0.0, 2.094, 4.188)));
    wgt *= wgt;
    wgt /= max(wgt.x + wgt.y + wgt.z, 0.001);
    vec3 baseCol = uPrimaryColor * wgt.x + uAccentColor * wgt.y + uSecondaryColor * wgt.z;
    float hot = min(1.0, smoothstep(0.08, 0.78, d) * 0.76 + uTrebleDetail * crestGate * 0.08);
    vColor = mix(baseCol, mix(uAccentColor, vec3(0.66, 0.74, 0.86), 0.30), hot);
    // atmospheric depth: far -> cooler, darker, desaturated
    float lum = dot(vColor, vec3(0.299, 0.587, 0.114));
    vec3 farCol = vec3(${PULSE_PARTICLE_TUNING.farTint.map((v) => v.toFixed(3)).join(', ')}) * (lum * 1.6 + 0.12);
    vColor = mix(vColor, farCol, depthT * ${glslFloat(PULSE_PARTICLE_TUNING.farTintMix)});
    vColor *= mix(1.0, ${glslFloat(PULSE_PARTICLE_TUNING.distDarken)}, depthT);
    vReaction = d;
}
`;

const COHERENT_PARTICLES_FRAG = /* glsl */ `
precision highp float;

uniform float uGlowPass;

varying vec3 vColor;
varying float vAlpha;
varying float vReaction;

void main() {
    vec2 pt = gl_PointCoord - vec2(0.5);
    float r = length(pt);
    if (r > 0.5) discard;

    if (uGlowPass > 0.5) {
        // 严格限幅柔和星晕，重叠波峰绝不堆叠成刺眼白斑
        float halo = pow(clamp(1.0 - r * 2.0, 0.0, 1.0), 1.95);
        float alpha = min(${glslFloat(PULSE_PARTICLE_TUNING.glowAlphaCap)}, halo * vAlpha * 0.42);
        if (alpha < 0.003) discard;
        gl_FragColor = vec4(min(vColor, vec3(${glslFloat(PULSE_PARTICLE_TUNING.glowColorCap)})), alpha);
        #include <colorspace_fragment>
        return;
    }

    float core = 1.0 - smoothstep(0.08, 0.48, r);
    float alpha = core * vAlpha;
    if (alpha < 0.008) discard;
    vec3 outCol = min(vColor * (0.88 + vReaction * 0.12), vec3(${glslFloat(PULSE_PARTICLE_TUNING.coreColorCap)}));
    gl_FragColor = vec4(outCol, alpha);
    #include <colorspace_fragment>
}
`;

// ============================================================================
// Geometry Builders
// ============================================================================

const seeded01 = (i: number, salt: number): number => {
    let x = Math.imul(i + 1, 374761393) ^ Math.imul(salt + 1, 668265263);
    x = (x ^ (x >>> 13)) * 1274126177;
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
};

const radicalInverse = (index: number, base: number): number => {
    let result = 0;
    let fraction = 1 / base;
    let n = index;
    while (n > 0) {
        result += (n % base) * fraction;
        n = Math.floor(n / base);
        fraction /= base;
    }
    return result;
};

/**
 * 构建 85m 径向平滑舒展 60° 等边三角晶格纯线框海面网格：
 * - 近中景为精良规整的 0.52m 60° 等边三角晶格（脚下无极坐标靶心辐射伪影）；
 * - 向远海平滑非线性延展至 ~86m 地平线，保持远近透视网格密度均衡。
 */
const buildIsometricWireframeSeaGeometry = (): THREE.BufferGeometry => {
    const N = 110;
    const cols = N + 1;
    const baseStep = 0.52;
    const rowStep = baseStep * (Math.sqrt(3) * 0.5);

    const gridX = new Float32Array(cols * cols);
    const gridZ = new Float32Array(cols * cols);

    for (let j = 0; j < cols; j += 1) {
        const rowShift = (j & 1) * 0.5;
        const z0 = (j - N * 0.5) * rowStep;
        for (let i = 0; i < cols; i += 1) {
            const x0 = (i - N * 0.5 + rowShift) * baseStep;
            const r0 = Math.hypot(x0, z0);
            // 平滑径向延展：近处 1:1 精细，边缘 28m 处自然拉伸至 ~86m 辽阔远海
            const stretch = 1.0 + 0.041 * Math.pow(r0, 1.18);
            const idx = j * cols + i;
            gridX[idx] = x0 * stretch;
            gridZ[idx] = z0 * stretch;
        }
    }

    const triCount = N * N * 2;
    const vertCount = triCount * 3;
    const positions = new Float32Array(vertCount * 3);
    const barycentrics = new Float32Array(vertCount * 3);

    let cursor = 0;
    const emitTri = (i0: number, i1: number, i2: number) => {
        const ids = [i0, i1, i2];
        for (let k = 0; k < 3; k += 1) {
            const gi = ids[k]!;
            const p = cursor * 3;
            positions[p] = gridX[gi]!;
            positions[p + 1] = 0;
            positions[p + 2] = gridZ[gi]!;

            barycentrics[p] = k === 0 ? 1 : 0;
            barycentrics[p + 1] = k === 1 ? 1 : 0;
            barycentrics[p + 2] = k === 2 ? 1 : 0;
            cursor += 1;
        }
    };

    for (let j = 0; j < N; j += 1) {
        const odd = (j & 1) === 1;
        for (let i = 0; i < N; i += 1) {
            const a = j * cols + i;
            const b = a + 1;
            const c = (j + 1) * cols + i;
            const d = c + 1;
            // 严格按奇偶交错行连接 60° 等边三角形对角线！
            if (!odd) {
                emitTri(a, c, b);
                emitTri(b, c, d);
            } else {
                emitTri(a, c, d);
                emitTri(a, d, b);
            }
        }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('aBarycentric', new THREE.BufferAttribute(barycentrics, 3));
    return geom;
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

/**
 * 构建律动粒子场（全部为 seeded 静态属性，逐帧零 CPU 缓冲写入）：
 * - 团点：PULSE_CLUSTER_PLAN 中每个星团按半径比例分配点数，共 8 种团型
 *   （旋臂 / 编织环 / 球壳 / 薄盘星云 / 双螺旋带 / 彗星流 / 噪声云 / 同心多环）；
 *   位置、漂移、寿命重生全部由着色器按 uTime 与 uniform 出生点计算。
 * - 微尘：稀疏差速银河环流微尘。
 * 总点数 ≤ PULSE_PARTICLE_TUNING.totalPointBudget。
 */
const buildCoherentHarmonicParticlesGeometry = (): THREE.BufferGeometry => {
    const T = PULSE_PARTICLE_TUNING;
    const clusterTotal = PULSE_CLUSTER_PLAN.reduce((a, p) => a + p.points, 0);
    const moteTotal = T.moteCount;
    const totalPoints = clusterTotal + moteTotal;

    const positions = new Float32Array(totalPoints * 3);
    const normals = new Float32Array(totalPoints * 3);
    const anchors = new Float32Array(totalPoints * 3);
    const scales = new Float32Array(totalPoints * 4);
    const waves = new Float32Array(totalPoints * 2);

    let ptr = 0;
    const writePoint = (
        px: number, py: number, pz: number,
        nx: number, ny: number, nz: number,
        ax: number, ay: number, az: number,
        localRadius: number, layerKind: number, colorSlot: number, phase: number,
        w1: number, w2: number,
    ) => {
        const i3 = ptr * 3;
        const i4 = ptr * 4;
        const i2 = ptr * 2;
        positions[i3] = px;
        positions[i3 + 1] = py;
        positions[i3 + 2] = pz;

        const nLen = Math.hypot(nx, ny, nz) || 1;
        normals[i3] = nx / nLen;
        normals[i3 + 1] = ny / nLen;
        normals[i3 + 2] = nz / nLen;

        anchors[i3] = ax;
        anchors[i3 + 1] = ay;
        anchors[i3 + 2] = az;

        scales[i4] = localRadius;
        scales[i4 + 1] = layerKind;
        scales[i4 + 2] = colorSlot;
        scales[i4 + 3] = phase;

        waves[i2] = w1;
        waves[i2 + 1] = w2;
        ptr += 1;
    };

    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    const TAU = Math.PI * 2;

    for (let ci = 0; ci < PULSE_CLUSTER_PLAN.length; ci += 1) {
        const plan = PULSE_CLUSTER_PLAN[ci]!;
        const R = plan.radius;
        const n = plan.points;
        const cPhase = seeded01(ci, 313) * TAU;
        const salt = 1000 + ci * 53;
        const rr = (i: number, k: number): number => seeded01(i, salt + k);

        for (let pi = 0; pi < n; pi += 1) {
            let px = 0, py = 0, pz = 0;
            let nx = 0, ny = 1, nz = 0;
            let mask = 0.78 + 0.22 * rr(pi, 5);

            switch (plan.kind) {
                case 0: { // 双旋臂星系
                    const arm = pi & 1;
                    const s = (Math.floor(pi / 2) + 0.5) / (n / 2);
                    const rArm = Math.pow(s, 0.62) * R;
                    const armAngle = arm * Math.PI + s * 4.25 + (rr(pi, 1) - 0.5) * 0.46;
                    const scatterR = (rr(pi, 2) - 0.5) * 0.22 * R;
                    const scatterY = (rr(pi, 3) - 0.5) * (0.44 - 0.26 * s) * R;
                    const rad = Math.max(0.06 * R, rArm + scatterR);
                    px = Math.cos(armAngle) * rad;
                    pz = Math.sin(armAngle) * rad;
                    py = scatterY + Math.sin(armAngle * 2.0) * 0.14 * rArm;
                    nx = px; ny = py * 1.45 + 0.02 * R; nz = pz;
                    break;
                }
                case 1: { // 编织环
                    const uRing = (pi / n) * TAU;
                    const strand = pi % 13;
                    const vTube = (strand / 13) * TAU + uRing * 3.0;
                    const majorR = R * (0.74 + 0.11 * Math.sin(uRing * 3.0));
                    const minorR = R * (0.23 + 0.07 * rr(pi, 1));
                    const tc = Math.cos(vTube);
                    const ts = Math.sin(vTube);
                    nx = Math.cos(uRing) * tc; ny = ts; nz = Math.sin(uRing) * tc;
                    px = (majorR + minorR * tc) * Math.cos(uRing);
                    py = minorR * ts + Math.cos(uRing * 3.0) * R * 0.14;
                    pz = (majorR + minorR * tc) * Math.sin(uRing);
                    break;
                }
                case 2: { // 双层斐波那契球壳
                    const yUnit = 1 - ((pi + 0.5) / n) * 2;
                    const radAtY = Math.sqrt(Math.max(0, 1 - yUnit * yUnit));
                    const theta = pi * goldenAngle;
                    nx = Math.cos(theta) * radAtY; ny = yUnit; nz = Math.sin(theta) * radAtY;
                    const shell = (pi % 3 === 0 ? 0.58 : 0.96) + (rr(pi, 1) - 0.5) * 0.12;
                    px = nx * R * shell; py = ny * R * shell; pz = nz * R * shell;
                    break;
                }
                case 3: { // 薄盘星云：中心浓、边缘疏，轻微旋臂调制
                    const u = (pi + 0.5) / n;
                    const rad = R * Math.pow(u, 0.62);
                    const a = pi * goldenAngle + 0.9 * Math.sin((rad / R) * 5.0);
                    const thick = 0.05 * R * (1.0 - 0.6 * (rad / R));
                    const g = (rr(pi, 1) + rr(pi, 2) + rr(pi, 3) - 1.5) * 1.3;
                    px = Math.cos(a) * rad; pz = Math.sin(a) * rad; py = g * thick;
                    nx = px * 0.4; ny = 1; nz = pz * 0.4;
                    mask = 0.55 + 0.45 * (1 - rad / R) + 0.2 * rr(pi, 5);
                    break;
                }
                case 4: { // 双螺旋带：两股缠绕 + 横档
                    const s = (pi + 0.5) / n;
                    const strand = pi & 1;
                    const rung = rr(pi, 1) < 0.16;
                    const a = s * TAU * 3.0 + strand * Math.PI;
                    const hr = R * 0.34 * (0.9 + 0.2 * rr(pi, 2));
                    const y = (s - 0.5) * 2 * R;
                    if (rung) {
                        const k = rr(pi, 3) * 2 - 1;
                        px = Math.cos(a) * hr * k; pz = Math.sin(a) * hr * k;
                        py = y + (rr(pi, 4) - 0.5) * 0.04 * R;
                        mask = 0.6;
                    } else {
                        px = Math.cos(a) * hr; pz = Math.sin(a) * hr;
                        py = y + (rr(pi, 4) - 0.5) * 0.10 * R;
                    }
                    nx = Math.cos(a); ny = 0; nz = Math.sin(a);
                    break;
                }
                case 5: { // 彗星流：头 +Z 致密，尾 -Z 稀疏拉长
                    const s = Math.pow(rr(pi, 1), 2.2);
                    const spread = R * (0.07 + 0.30 * s) * Math.sqrt(rr(pi, 2));
                    const a = rr(pi, 3) * TAU;
                    pz = R * (0.78 - 2.0 * s * 0.95);
                    px = Math.cos(a) * spread; py = Math.sin(a) * spread;
                    nx = px; ny = py; nz = 0.3;
                    mask = 1.0 - 0.72 * s;
                    break;
                }
                case 6: { // 不规则噪声云：多瓣调制的拒绝采样
                    let best = -1;
                    for (let t = 0; t < 6; t += 1) {
                        const dx = rr(pi, 10 + t * 4) * 2 - 1;
                        const dy = rr(pi, 11 + t * 4) * 2 - 1;
                        const dz = rr(pi, 12 + t * 4) * 2 - 1;
                        const l = Math.hypot(dx, dy, dz);
                        if (l > 1 || l < 1e-3) continue;
                        const rad = Math.pow(l, 0.6);
                        const ux = (dx / l) * rad, uy = (dy / l) * rad, uz = (dz / l) * rad;
                        const nz1 = 0.5 + 0.5 * Math.sin(ux * 4.1 + 1.3) * Math.sin(uy * 3.4 + cPhase) * Math.sin(uz * 4.6 - 0.7);
                        const score = nz1 - rr(pi, 13 + t * 4) * 0.5;
                        if (score > best) {
                            best = score;
                            px = ux * R; py = uy * R * 0.8; pz = uz * R;
                            mask = 0.45 + 0.55 * Math.max(0, Math.min(1, nz1));
                        }
                        if (score > 0.15) break;
                    }
                    if (best < -0.5) { px = (rr(pi, 90) - 0.5) * R; py = (rr(pi, 91) - 0.5) * R; pz = (rr(pi, 92) - 0.5) * R; }
                    nx = px; ny = py; nz = pz;
                    break;
                }
                default: { // 7: 同心多环（各环倾角不同）
                    const ringCount = 4;
                    const k = pi % ringCount;
                    const per = Math.max(1, Math.floor(n / ringCount));
                    const a = (Math.floor(pi / ringCount) / per) * TAU + (rr(pi, 1) - 0.5) * 0.06;
                    const rad = R * (0.32 + 0.68 * (k / (ringCount - 1)));
                    const tilt = (k - 1.5) * 0.42 + cPhase * 0.2;
                    const x0 = Math.cos(a) * rad;
                    const z0 = Math.sin(a) * rad;
                    const y0 = (rr(pi, 2) - 0.5) * 0.03 * R;
                    px = x0;
                    py = y0 * Math.cos(tilt) - z0 * Math.sin(tilt);
                    pz = y0 * Math.sin(tilt) + z0 * Math.cos(tilt);
                    nx = Math.cos(a); ny = 0; nz = Math.sin(a);
                    break;
                }
            }

            writePoint(
                px, py, pz,
                nx, ny, nz,
                0, 0, 0,
                R, 1, ci % 3,
                cPhase + rr(pi, 6) * 1.4,
                ci, mask,
            );
        }
    }

    // 稀疏差速银河环流微尘
    for (let mi = 0; mi < moteTotal; mi += 1) {
        const u = radicalInverse(mi + 1, 2);
        const stratum = (mi + 0.5) / moteTotal;
        const rCyl = 4.8 + Math.pow(stratum, 0.68) * 15.6; // 4.8m ~ 20.4m
        const y0 = -10.5 + u * 23.0;                       // -10.5m ~ +12.5m
        const theta0 = (mi * goldenAngle) % TAU;
        const flowDir = (mi % 4 === 0) ? -1 : 1;
        const riseSpeed = 0.24 + seeded01(mi, 613) * 0.34;

        writePoint(
            0, 0, 0,
            Math.sin(theta0), 0.25, -Math.cos(theta0),
            rCyl, y0, theta0,
            0.78,
            2,
            mi % 3,
            seeded01(mi, 907) * TAU,
            flowDir,
            riseSpeed,
        );
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('aNormal', new THREE.BufferAttribute(normals, 3));
    geom.setAttribute('aAnchor', new THREE.BufferAttribute(anchors, 3));
    geom.setAttribute('aScale', new THREE.BufferAttribute(scales, 4));
    geom.setAttribute('aWave', new THREE.BufferAttribute(waves, 2));
    return geom;
};

const _hsl = { h: 0, s: 0, l: 0 };

const resolveVibrantVrColor = (
    hexOrCss: string | undefined,
    fallbackHex: string,
    targetMinSat: number,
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
    const s = Math.max(targetMinSat, Math.min(0.92, _hsl.s));
    const l = THREE.MathUtils.clamp(_hsl.l, minLight, maxLight);
    out.setHSL(_hsl.h, s, l);
    return out;
};

const _camPos = new THREE.Vector3();
const _primCol = new THREE.Color();
const _accCol = new THREE.Color();
const _secCol = new THREE.Color();
const _mutP = new THREE.Color();
const _mutA = new THREE.Color();
const _mutS = new THREE.Color();

export const SpatialCloudCrystalEnvironment: React.FC<SpatialCloudCrystalEnvironmentProps> = ({
    theme,
    audioPower,
    audioBands,
    calmDim = false,
    visualizerMode = 'diorama',
    paused = false,
    staticMode = false,
}) => {
    const vrBackgroundMode = usePicoSpatialStore(s => s.vrBackgroundMode);

    const domeRef = useRef<THREE.Mesh>(null);
    const parallaxStarsRef = useRef<THREE.Points>(null);
    const seaRef = useRef<THREE.Mesh>(null);
    const particlesBaseRef = useRef<THREE.Points>(null);
    const particlesGlowRef = useRef<THREE.Points>(null);

    const anchorOriginRef = useRef<{ initialized: boolean; pos: THREE.Vector3 }>({
        initialized: false,
        pos: new THREE.Vector3(0, 1.55, 0),
    });

    // 自主弹性波包池状态（9 槽位 = 3 频段 × 3 槽位）
    const rippleStateRef = useRef({
        bassTracker: createDioramaBandTracker(),
        midTracker: createDioramaBandTracker(),
        trebleTracker: createDioramaBandTracker(),
        beatCounter: createDioramaBeatCounter(),
        cursors: [0, 0, 0],
        spawnCount: 0,
        lastParticleSpawn: [-100, -100, -100],
    });

    const seaRippleSrcArray = useMemo(
        () => Array.from({ length: RIPPLE_COUNT }, () => new THREE.Vector4(0, 0, 0.35, -100)),
        [],
    );
    const seaRippleShapeArray = useMemo(
        () => Array.from({ length: RIPPLE_COUNT }, () => new THREE.Vector4(0, 8, 3, 1)),
        [],
    );
    const partRippleSrcArray = useMemo(
        () => Array.from({ length: RIPPLE_COUNT }, () => new THREE.Vector4(0, 0, 0, -100)),
        [],
    );
    const partRippleShapeArray = useMemo(
        () => Array.from({ length: RIPPLE_COUNT }, () => new THREE.Vector4(0, 1, 0.5, 3)),
        [],
    );

    // 1. 寂静星空材质与几何体
    const domeGeom = useMemo(() => new THREE.SphereGeometry(42, 40, 28), []);
    const domeUniforms = useMemo(() => ({
        uTime: { value: 0 },
        uStarVis: { value: 1 },
        uStarDrift: { value: 0 },
        uAccentColor: { value: new THREE.Color('#38bdf8') },
    }), []);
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
        uWeight: { value: 1 },
        uAccentColor: { value: new THREE.Color('#38bdf8') },
    }), []);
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

    // 2. 纯线框 85m 等边三角晶格几何海（零填充面，AdditiveBlending 叠透）
    const seaGeom = useMemo(() => buildIsometricWireframeSeaGeometry(), []);
    const seaUniforms = useMemo(() => ({
        uTime: { value: 0 },
        uSeaWeight: { value: 0 },
        uCalmScale: { value: 1 },
        uTrebleDetail: { value: 0 },
        uPrimaryColor: { value: new THREE.Color('#38bdf8') },
        uAccentColor: { value: new THREE.Color('#22d3ee') },
        uSecondaryColor: { value: new THREE.Color('#818cf8') },
        uSeaRippleSrc: { value: seaRippleSrcArray },
        uSeaRippleShape: { value: seaRippleShapeArray },
    }), [seaRippleShapeArray, seaRippleSrcArray]);
    const seaMat = useMemo(() => new THREE.ShaderMaterial({
        vertexShader: GEO_SEA_VERT,
        fragmentShader: GEO_SEA_FRAG,
        uniforms: seaUniforms,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: true,
        side: THREE.DoubleSide,
        toneMapped: false,
    }), [seaUniforms]);

    // 3. 10,000 微粒大间距三维巡航星流群与漫游星团（共享同一 BufferGeometry 的锐核层 + 限幅柔光层）
    const particlesGeom = useMemo(() => buildCoherentHarmonicParticlesGeometry(), []);
    const travelPhaseRef = useRef(0);
    const pulseClusterArrays = useMemo(() => makePulseClusterUniformArrays(), []);
    const makeParticleUniforms = (isGlowPass: boolean) => ({
        uTime: { value: 0 },
        uTravelPhase: { value: 0 },
        uParticleWeight: { value: 0 },
        uCalmScale: { value: 1 },
        uGlowPass: { value: isGlowPass ? 1.0 : 0.0 },
        uFlowSpeed: { value: PULSE_PARTICLE_TUNING.flowBase as number },
        uMidSway: { value: 0 },
        uTrebleDetail: { value: 0 },
        uViewportHeight: { value: 1440 },
        uPrimaryColor: { value: new THREE.Color('#38bdf8') },
        uAccentColor: { value: new THREE.Color('#22d3ee') },
        uSecondaryColor: { value: new THREE.Color('#818cf8') },
        uPartRippleSrc: { value: partRippleSrcArray },
        uPartRippleShape: { value: partRippleShapeArray },
        uClusterA: { value: pulseClusterArrays.a },
        uClusterB: { value: pulseClusterArrays.b },
        uClusterBirth: { value: pulseClusterArrays.birth },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const particlesBaseUniforms = useMemo(() => makeParticleUniforms(false), [partRippleShapeArray, partRippleSrcArray]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const particlesGlowUniforms = useMemo(() => makeParticleUniforms(true), [partRippleShapeArray, partRippleSrcArray]);

    const particlesBaseMat = useMemo(() => new THREE.ShaderMaterial({
        vertexShader: COHERENT_PARTICLES_VERT,
        fragmentShader: COHERENT_PARTICLES_FRAG,
        uniforms: particlesBaseUniforms,
        transparent: true,
        blending: THREE.NormalBlending,
        depthWrite: false,
        depthTest: true,
        toneMapped: false,
    }), [particlesBaseUniforms]);

    const particlesGlowMat = useMemo(() => new THREE.ShaderMaterial({
        vertexShader: COHERENT_PARTICLES_VERT,
        fragmentShader: COHERENT_PARTICLES_FRAG,
        uniforms: particlesGlowUniforms,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: true,
        toneMapped: false,
    }), [particlesGlowUniforms]);

    useEffect(() => () => {
        domeGeom.dispose();
        domeMat.dispose();
        parallaxGeom.dispose();
        parallaxMat.dispose();
        seaGeom.dispose();
        seaMat.dispose();
        particlesGeom.dispose();
        particlesBaseMat.dispose();
        particlesGlowMat.dispose();
    }, [
        domeGeom,
        domeMat,
        parallaxGeom,
        parallaxMat,
        seaGeom,
        seaMat,
        particlesGeom,
        particlesBaseMat,
        particlesGlowMat,
    ]);

    useEffect(() => {
        resolveVibrantVrColor(theme.primaryColor, '#38bdf8', 0.52, 0.56, 0.72, _primCol);
        resolveVibrantVrColor(theme.accentColor || theme.primaryColor, '#22d3ee', 0.62, 0.60, 0.76, _accCol);
        resolveVibrantVrColor(theme.secondaryColor || theme.primaryColor, '#818cf8', 0.48, 0.52, 0.68, _secCol);
        // muted deep-space particle palette (theme colours at low weight over a restrained space palette)
        const PT = PULSE_PARTICLE_TUNING;
        const muted = (theme3: THREE.Color, idx: number, out: THREE.Color): THREE.Color => {
            out.set(PT.spacePalette[idx % PT.spacePalette.length]!);
            out.lerp(theme3, PT.themeWeight);
            out.getHSL(_hsl);
            out.setHSL(
                _hsl.h,
                THREE.MathUtils.clamp(_hsl.s, PT.paletteSat[0], PT.paletteSat[1]),
                THREE.MathUtils.clamp(_hsl.l, PT.paletteLight[0], PT.paletteLight[1]),
            );
            return out;
        };
        const hueIdx = Math.abs(Math.round(_primCol.getHex() % 5));
        muted(_primCol, hueIdx, _mutP);
        muted(_accCol, hueIdx + 1, _mutA);
        muted(_secCol, hueIdx + 2, _mutS);

        const dSec = (_primCol.r - _secCol.r) ** 2 + (_primCol.g - _secCol.g) ** 2 + (_primCol.b - _secCol.b) ** 2;
        if (dSec < 0.025) {
            _secCol.offsetHSL(0.11, 0, -0.03);
        }
        const dAcc = (_primCol.r - _accCol.r) ** 2 + (_primCol.g - _accCol.g) ** 2 + (_primCol.b - _accCol.b) ** 2;
        if (dAcc < 0.015) {
            _accCol.offsetHSL(-0.07, 0.06, 0.04);
        }

        domeUniforms.uAccentColor.value.copy(_accCol);
        parallaxUniforms.uAccentColor.value.copy(_accCol);

        seaUniforms.uPrimaryColor.value.copy(_primCol);
        seaUniforms.uAccentColor.value.copy(_accCol);
        seaUniforms.uSecondaryColor.value.copy(_secCol);

        for (const u of [particlesBaseUniforms, particlesGlowUniforms]) {
            u.uPrimaryColor.value.copy(_mutP);
            u.uAccentColor.value.copy(_mutA);
            u.uSecondaryColor.value.copy(_mutS);
        }
    }, [
        theme.primaryColor,
        theme.accentColor,
        theme.secondaryColor,
        domeUniforms,
        parallaxUniforms,
        seaUniforms,
        particlesBaseUniforms,
        particlesGlowUniforms,
    ]);

    const weightsRef = useRef({
        starDome: vrBackgroundMode === 'starry' ? 1 : 0,
        parallaxStar: vrBackgroundMode === 'starry' ? 1 : 0,
        sea: vrBackgroundMode === 'geo-sea' ? 1 : 0,
        particles: vrBackgroundMode === 'pulse-particles' ? 1 : 0,
    });

    const spawnAutonomousWavePacket = (bandIndex: 0 | 1 | 2, strengthScale: number, nowClock: number) => {
        const rs = rippleStateRef.current;
        const slotInBand = rs.cursors[bandIndex]!;
        rs.cursors[bandIndex] = (slotInBand + 1) % RIPPLE_SLOTS_PER_BAND;
        const globalSlot = bandIndex * RIPPLE_SLOTS_PER_BAND + slotInBand;

        rs.spawnCount += 1;
        const n = rs.spawnCount;
        // FIX(twitch): per-band minimum spacing so a ring-buffer slot is never recycled while its packet is alive
        const particleSlotFree = nowClock - rs.lastParticleSpawn[bandIndex]! >= 1.35;
        if (particleSlotFree) rs.lastParticleSpawn[bandIndex] = nowClock;
        const r1 = seeded01(n, 53);
        const r2 = seeded01(n, 97);
        const r3 = seeded01(n, 149);
        const gain = THREE.MathUtils.clamp(strengthScale, 0.15, 1.45);

        // A) 写入纯线框几何海波源（三震源立体干涉）
        if (bandIndex === 0) {
            // 舞台正下方主震源：宽幅深沉巨浪向四周与 85m 远海翻滚推进
            const ox = (r1 - 0.5) * 2.4;
            const oz = -3.8 + (r2 - 0.5) * 1.8;
            seaRippleSrcArray[globalSlot]!.set(ox, oz, 0.28, nowClock);
            seaRippleShapeArray[globalSlot]!.set(
                0.76 * gain,
                8.6 + r3 * 1.4,
                3.8 + r1 * 1.1,
                0.86,
            );
        } else if (bandIndex === 1) {
            // 双翼和声副震源：左右交叉斜向干涉涟漪
            const side = (n & 1) === 0 ? -1 : 1;
            const ox = side * (6.2 + r1 * 3.2);
            const oz = -7.2 - r2 * 4.5;
            seaRippleSrcArray[globalSlot]!.set(ox, oz, 0.42, nowClock);
            seaRippleShapeArray[globalSlot]!.set(
                0.46 * gain,
                10.6 + r3 * 1.8,
                2.5 + r1 * 0.7,
                1.34,
            );
        } else {
            // 高频细浪涟漪
            const ox = (r1 - 0.5) * 9.0;
            const oz = -4.5 - r2 * 6.0;
            seaRippleSrcArray[globalSlot]!.set(ox, oz, 0.65, nowClock);
            seaRippleShapeArray[globalSlot]!.set(
                0.26 * gain,
                13.2 + r3 * 2.0,
                1.7 + r1 * 0.5,
                1.92,
            );
        }

        // B) 写入律动粒子三维单位球面波源（同时驱动巡航粒子游弋群、漫游星团与银河环流微尘）
        if (!particleSlotFree) return;
        const theta = r1 * Math.PI * 2;
        const cosP = -0.85 + r2 * 1.70;
        const sinP = Math.sqrt(Math.max(0, 1 - cosP * cosP));
        partRippleSrcArray[globalSlot]!.set(
            sinP * Math.cos(theta),
            cosP,
            sinP * Math.sin(theta),
            nowClock,
        );

        if (bandIndex === 0) {
            partRippleShapeArray[globalSlot]!.set(0.95 * gain, 0.85, 1.15, 1.7);
        } else if (bandIndex === 1) {
            partRippleShapeArray[globalSlot]!.set(0.55 * gain, 1.05, 0.95, 2.1);
        } else {
            partRippleShapeArray[globalSlot]!.set(0.30 * gain, 1.25, 0.85, 2.5);
        }
    };

    useFrame((state, delta) => {
        const dt = Math.min(Math.max(delta, 0.001), 0.1);
        state.camera.getWorldPosition(_camPos);

        if (!anchorOriginRef.current.initialized || anchorOriginRef.current.pos.distanceToSquared(_camPos) > 36) {
            anchorOriginRef.current.pos.copy(_camPos);
            anchorOriginRef.current.initialized = true;
        }

        const isFrozen = paused || staticMode;
        const timeStep = staticMode ? 0 : dt * (paused ? 0.22 : 1.0);
        if (timeStep > 0) {
            domeUniforms.uTime.value += timeStep;
            parallaxUniforms.uTime.value += timeStep;
            seaUniforms.uTime.value += timeStep;
            particlesBaseUniforms.uTime.value += timeStep;
            particlesGlowUniforms.uTime.value = particlesBaseUniforms.uTime.value;
        }

        const rawPower = !isFrozen && audioPower ? audioPower.get() / 255 : 0;
        const rawBass = !isFrozen && audioBands ? audioBands.bass.get() / 255 : rawPower;
        const rawMid = !isFrozen && audioBands
            ? Math.max(audioBands.mid.get(), audioBands.vocal.get()) / 255
            : rawPower;
        const rawTreble = !isFrozen && audioBands ? audioBands.treble.get() / 255 : rawPower;

        const rs = rippleStateRef.current;
        const bassSig = stepDioramaBandTracker(rs.bassTracker, rawBass, dt);
        const midSig = stepDioramaBandTracker(rs.midTracker, rawMid, dt);
        const trebleSig = stepDioramaBandTracker(rs.trebleTracker, rawTreble, dt);
        const beatTriggers = stepDioramaBeatCounter(rs.beatCounter, getBeatFxFiredCounts());

        const nowClock = seaUniforms.uTime.value;
        const waveEnvActive = weightsRef.current.sea > 0.005 || weightsRef.current.particles > 0.005;

        if (!isFrozen && waveEnvActive) {
            if (isBeatFxReady()) {
                // 智能动感节拍时钟精准驱动重拍与轻拍波源
                const intensities = getBeatFxIntensities();
                const trackScale = getBeatFxTrackScale();
                if (beatTriggers.downbeat) {
                    const r = resolveDioramaBeatRipple('downbeat', getBeatFxLastDownbeat(), trackScale, intensities.downbeat);
                    spawnAutonomousWavePacket(0, r.strength, nowClock);
                }
                if (beatTriggers.beat) {
                    const r = resolveDioramaBeatRipple('beat', getBeatFxLastBeat(), trackScale, intensities.beat);
                    spawnAutonomousWavePacket(r.index === 0 ? 0 : 1, r.strength, nowClock);
                }
            } else {
                // 未完成节拍分析曲目：由自适应迟滞频段瞬态捕捉器无缝接管
                if (bassSig.onset) {
                    spawnAutonomousWavePacket(0, 0.58 + bassSig.transient * 0.62, nowClock);
                }
                if (midSig.onset) {
                    spawnAutonomousWavePacket(1, 0.50 + midSig.transient * 0.55, nowClock);
                }
            }

            if (trebleSig.onset) {
                spawnAutonomousWavePacket(2, 0.45 + trebleSig.transient * 0.55, nowClock);
            }
        }

        // 四套 VR 背景权重绝对纯净隔离（律动粒子不再混入 22% 星空底图）
        const w = weightsRef.current;
        w.starDome = THREE.MathUtils.damp(w.starDome, vrBackgroundMode === 'starry' ? 1.0 : 0.0, 4.2, dt);
        w.parallaxStar = THREE.MathUtils.damp(w.parallaxStar, vrBackgroundMode === 'starry' ? 1.0 : 0.0, 4.2, dt);
        w.sea = THREE.MathUtils.damp(w.sea, vrBackgroundMode === 'geo-sea' ? 1.0 : 0.0, 4.0, dt);
        w.particles = THREE.MathUtils.damp(w.particles, vrBackgroundMode === 'pulse-particles' ? 1.0 : 0.0, 4.0, dt);

        const calmTarget = visualizerMode === 'still'
            ? 0.58
            : calmDim
                ? 0.74
                : 1.0;
        const nextCalm = THREE.MathUtils.damp(seaUniforms.uCalmScale.value, calmTarget, 3.2, dt);
        seaUniforms.uCalmScale.value = nextCalm;
        particlesBaseUniforms.uCalmScale.value = nextCalm;
        particlesGlowUniforms.uCalmScale.value = nextCalm;

        const dampedTreble = THREE.MathUtils.damp(seaUniforms.uTrebleDetail.value, trebleSig.sustained, 4.5, dt);
        // FIX(twitch): particles get their own heavily low-passed + rate-limited treble/mid/flow signals
        const pTrebleTarget = Math.min(0.6, trebleSig.sustained);
        const pTreblePrev = particlesBaseUniforms.uTrebleDetail.value;
        const pTrebleNext = THREE.MathUtils.damp(pTreblePrev, pTrebleTarget, 1.2, dt);
        const pTrebleLimited = pTreblePrev + THREE.MathUtils.clamp(pTrebleNext - pTreblePrev, -0.35 * dt, 0.35 * dt);
        const dampedMidSway = THREE.MathUtils.damp(particlesBaseUniforms.uMidSway.value, Math.min(0.7, midSig.sustained), 1.0, dt);
        const targetFlow = Math.min(
            PULSE_PARTICLE_TUNING.flowCap,
            PULSE_PARTICLE_TUNING.flowBase + Math.min(
                PULSE_PARTICLE_TUNING.flowMusicMax,
                bassSig.sustained * 0.07 + midSig.sustained * 0.05,
            ),
        );
        const dampedFlow = THREE.MathUtils.damp(
            particlesBaseUniforms.uFlowSpeed.value,
            targetFlow,
            0.45, // FIX(twitch): heavily smoothed rate (time constant ~2.2 s) so integrated travelPhase has no speed stutter
            dt,
        );
        if (timeStep > 0) {
            // 单调积分连续巡航相位：音乐高潮时星团与粒子流平滑加速，静默时优雅减速滑行，绝无相位跳变回退
            travelPhaseRef.current += timeStep * dampedFlow;
        }

        seaUniforms.uTrebleDetail.value = dampedTreble;

        const vpH = Math.max(720, state.size.height * state.gl.getPixelRatio());
        for (const pu of [particlesBaseUniforms, particlesGlowUniforms]) {
            pu.uTravelPhase.value = travelPhaseRef.current;
            pu.uTrebleDetail.value = pTrebleLimited;
            pu.uMidSway.value = dampedMidSway;
            pu.uFlowSpeed.value = dampedFlow;
            pu.uViewportHeight.value = vpH;
            pu.uParticleWeight.value = w.particles;
        }

        // 1) 寂静星空
        domeUniforms.uStarVis.value = w.starDome * nextCalm;
        if (!isFrozen && w.starDome > 0.002) {
            domeUniforms.uStarDrift.value += dt * 0.0024;
        }
        if (domeRef.current) {
            domeRef.current.visible = w.starDome > 0.002;
            if (domeRef.current.visible) {
                domeRef.current.position.copy(_camPos);
            }
        }

        parallaxUniforms.uWeight.value = w.parallaxStar * nextCalm;
        if (parallaxStarsRef.current) {
            parallaxStarsRef.current.visible = w.parallaxStar > 0.002;
            if (parallaxStarsRef.current.visible) {
                parallaxStarsRef.current.position.copy(anchorOriginRef.current.pos);
            }
        }

        // 2) 纯线框 85m 几何海（锁定房间水平锚点，6DoF 身体微移具备真实立体透视且零网格跳格，海面抬升至 -1.76m）
        seaUniforms.uSeaWeight.value = w.sea;
        if (seaRef.current) {
            seaRef.current.visible = w.sea > 0.002;
            if (seaRef.current.visible) {
                seaRef.current.position.set(
                    anchorOriginRef.current.pos.x,
                    _camPos.y - 1.76,
                    anchorOriginRef.current.pos.z,
                );
            }
        }

        // 3) 12,000 微粒三维流光星云幕
        const showParticles = w.particles > 0.002;
        if (particlesBaseRef.current) {
            particlesBaseRef.current.visible = showParticles;
            if (showParticles) {
                particlesBaseRef.current.position.copy(anchorOriginRef.current.pos);
            }
        }
        if (particlesGlowRef.current) {
            particlesGlowRef.current.visible = showParticles;
            if (showParticles) {
                particlesGlowRef.current.position.copy(anchorOriginRef.current.pos);
            }
        }
    });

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
            <mesh
                ref={seaRef}
                geometry={seaGeom}
                material={seaMat}
                renderOrder={-90}
                frustumCulled={false}
            />
            <points
                ref={particlesBaseRef}
                geometry={particlesGeom}
                material={particlesBaseMat}
                renderOrder={-86}
                frustumCulled={false}
            />
            <points
                ref={particlesGlowRef}
                geometry={particlesGeom}
                material={particlesGlowMat}
                renderOrder={-85}
                frustumCulled={false}
            />
            <SpatialPulseShowpieces active={vrBackgroundMode === 'pulse-particles'} paused={paused} staticMode={staticMode} calmTarget={visualizerMode === 'still' ? 0.58 : calmDim ? 0.74 : 1.0} audioPower={audioPower} audioBands={audioBands} anchorRef={anchorOriginRef} colors={{ primary: _primCol, accent: _accCol, secondary: _secCol }} />
        </group>
    );
};
