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

// src/spatial/SpatialCloudCrystalEnvironment.tsx
// PICO Space Pro (双 4K Micro-OLED) 原生 3D 空间背景环境层（V2 自主弹性波包版）：
// 1. 寂静星空 (starry)         — 360° 三层无极点畸变针尖星天球 + 近景 6DoF 空间视差微星
// 2. 几何海   (geo-sea)        — 100% 零填充面·纯发光线框 85m 等边三角晶格海洋（fwidth 抗锯齿线芯+微晕+交点星芒，自主弹性海浪波包流光）
// 3. 律动粒子 (pulse-particles) — 12,000 枚高 PPD 精细微粒三维流光极光丝带幕 + 悬浮多面体星云簇 + 黄金角微尘（镜台同源弹性波包涟漪，零扑脸眩晕）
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
// 3. 律动粒子 (pulse-particles) — 大间距三维游弋星团 + 离散流光星流群 + 银河涡流微尘
//    承袭镜台 Diorama 自主弹性波包与硬件裁剪管线，100% 纯黑真空大留白，全粒子簇连续三维巡航流动。
// ============================================================================

const COHERENT_PARTICLES_VERT = /* glsl */ `
#define RIPPLE_COUNT ${RIPPLE_COUNT}

attribute vec3 aNormal;
attribute vec3 aAnchor;
attribute vec4 aScale; // x: localRadius, y: layerKind (0=shoalStream, 1=roamingCluster, 2=currentMote), z: colorSlot, w: phase
attribute vec2 aWave;  // layer0: (shoalU, crossV); layer1: (clusterIdx, orbitDir); layer2: (flowDir, riseSpeed)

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
    float s1 = fract(sin(dot(p, vec3(12.9898, 78.233, 37.719)) + phase * 3.17) * 43758.5453);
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

// 三条大跨度倾斜闭合星流轨道（R ≈ 6.8m / 11.8m / 16.6m，正前方自动高拱或低潜绕开中央歌词视锥）
vec3 evalStreamSpine(float streamId, float th) {
    float rBase = streamId < 0.5 ? 6.8 : (streamId < 1.5 ? 11.8 : 16.6);
    float rUndul = streamId < 0.5
        ? (0.78 * sin(th * 2.0 + 0.6))
        : (streamId < 1.5 ? (1.15 * cos(th * 2.0 - 0.85)) : (1.55 * sin(th * 3.0 + 1.35)));
    float r = rBase + rUndul;

    float x = sin(th) * r;
    float z = -cos(th) * r;

    float frontFactor = cos(th); // +1 为正前方 -Z
    float sideFactor = sin(th);
    float y = streamId < 0.5
        ? (0.85 + 2.45 * frontFactor + 0.95 * sideFactor + 0.52 * sin(th * 2.0))
        : (streamId < 1.5
            ? (-0.60 - 2.55 * frontFactor - 1.10 * sideFactor + 0.72 * cos(th * 2.0))
            : (1.20 + 3.55 * frontFactor - 1.40 * sideFactor + 0.92 * sin(th * 3.0)));
    return vec3(x, y, z);
}

float evalParticlePacket(float r, float age, vec4 shape) {
    float dr = r - age * shape.y;
    float k = min(shape.w, 6.4); // Nyquist 安全波数上限，杜绝波峰散碎化
    float packet = exp(-(dr * dr) / max(0.04, shape.z * shape.z)) * sin(dr * k);
    return shape.x * packet * exp(-age * 1.08) * exp(-r * 0.34);
}

void main() {
    if (uParticleWeight <= 0.003) {
        gl_PointSize = 0.0;
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        vColor = vec3(0.0);
        vAlpha = 0.0;
        vReaction = 0.0;
        return;
    }

    float localRadius = max(aScale.x, 0.22);
    float layerKind = aScale.y;
    float colorSlot = aScale.z;
    float phase = aScale.w;

    float audioSwell = 0.0;
    float idleSwell = 0.0;
    float extraMask = 1.0;
    vec3 localWorld = vec3(0.0);
    vec3 shadePos = vec3(0.0);

    if (layerKind < 0.5) {
        // 第一层：大间距离散流光粒子游弋群（9 团彗尾状粒子群沿 3 层立体倾斜星轨持续向前巡航流动）
        float streamId = aAnchor.x;
        float baseTheta = aAnchor.y;
        float flowDir = aAnchor.z;
        float streamOmega = streamId < 0.5 ? 0.195 : (streamId < 1.5 ? 0.142 : 0.104);

        // 簇内微粒前后穿插游动（有界振荡保证粒子团之间 11m~28m 的纯净暗空大间距永不弥散）
        float swimSlide = 0.072 * sin(uTravelPhase * (1.15 + position.z * 0.78) + phase);
        float th = baseTheta + flowDir * uTravelPhase * streamOmega + swimSlide;

        vec3 pCurr = evalStreamSpine(streamId, th);
        vec3 pNext = evalStreamSpine(streamId, th + 0.032 * flowDir);
        vec3 tang = normalize(pNext - pCurr);
        vec3 radialDir = normalize(vec3(pCurr.x, 0.0, pCurr.z) + vec3(0.0, 0.0, -0.0001));
        vec3 binorm = normalize(cross(tang, radialDir));
        vec3 surfNorm = normalize(cross(binorm, tang));

        // 粒子群行进时围绕流向切线持续螺旋翻卷
        float twist = th * 1.85 + flowDir * uTravelPhase * 0.72 + aWave.x * 1.35;
        float ct = cos(twist);
        float st = sin(twist);
        vec3 axisAcross = binorm * ct + surfNorm * st;
        vec3 axisNorm = -binorm * st + surfNorm * ct;

        vec3 crossOutward = normalize(axisAcross * aNormal.x + axisNorm * aNormal.y + tang * 0.08);
        vec3 baseCrossOffset = axisAcross * position.x + axisNorm * position.y;
        shadePos = vec3(aWave.x * 1.6, aWave.y, streamId * 0.5);

        idleSwell = 0.14 * sin(aWave.x * 3.4 - uTravelPhase * 1.65 + phase)
                  + 0.08 * cos(th * 2.0 + aWave.y * 2.1 - uTravelPhase * 1.05);

        vec3 worldDir = normalize(pCurr + baseCrossOffset);
        for (int i = 0; i < RIPPLE_COUNT; i += 1) {
            vec4 src = uPartRippleSrc[i];
            vec4 shp = uPartRippleShape[i];
            float age = uTime - src.w;
            if (shp.x <= 0.001 || age < 0.0 || age > 4.6) continue;
            float sphDist = distance(worldDir, src.xyz) * 2.15 + aWave.x * 0.28;
            audioSwell += evalParticlePacket(sphDist, age, shp);
        }

        float crestGate0 = smoothstep(0.06, 0.44, abs(audioSwell));
        float fine0 = sin(aWave.x * 9.0 + uTime * 2.9 + phase) * cos(aWave.y * 5.0 - uTime * 2.4);
        audioSwell += fine0 * (uTrebleDetail * crestGate0 * 0.26);

        float totalSwell0 = clamp(audioSwell + idleSwell, -1.55, 1.55) * 0.42;
        vec3 swirl = curlDrift3D(vec3(aWave.x * 1.8, aWave.y * 1.4, streamId), phase, uTravelPhase * 0.82) * (0.16 * localRadius);
        float sway = sin(uTravelPhase * 0.78 + phase) * (0.11 * uMidSway * localRadius);

        localWorld = pCurr + baseCrossOffset + crossOutward * (totalSwell0 * localRadius) + swirl + axisAcross * sway;
        // 粒子团头尾柔化羽化（头部凝练明亮，长彗尾渐次消融于深空）
        extraMask = (0.42 + 0.58 * smoothstep(0.0, 0.46, aWave.x)) * (1.0 - 0.18 * smoothstep(0.90, 1.0, aWave.x));
    } else if (layerKind < 1.5) {
        // 第二层：6 座大间距三维巡航星团（分处 7.6m / 13.2m / 18.6m 三层反向倾斜轨道持续漫游与自转翻滚）
        float clusterIdx = aWave.x;
        float orbitDir = aWave.y;
        float baseAz = aAnchor.x;
        float baseR = aAnchor.y;
        float baseY = aAnchor.z;

        float orbitOmega = baseR < 9.8 ? 0.125 : (baseR < 15.6 ? 0.090 : 0.066);
        float az = baseAz + orbitDir * uTravelPhase * orbitOmega;

        float rNow = baseR + 0.65 * sin(az * 2.0 + clusterIdx * 1.7);
        float tiltSign = mod(clusterIdx, 2.0) < 0.5 ? 1.0 : -1.0;
        float frontArch = tiltSign * (2.25 + baseR * 0.075) * cos(az);
        float sideTilt = -tiltSign * (1.05 + baseR * 0.048) * sin(az);
        float yMeander = 0.52 * sin(az * 3.0 + clusterIdx * 2.1);

        vec3 clusterCenter = vec3(
            sin(az) * rNow,
            baseY + frontArch + sideTilt + yMeander,
            -cos(az) * rNow
        );

        // 星团一边巡航一边缓慢三维自转 + 内部涡流呼吸，彻底告别原地僵立
        float spinY = uTravelPhase * (0.36 * orbitDir) + clusterIdx * 1.047;
        float spinX = sin(uTravelPhase * 0.22 + clusterIdx * 1.7) * 0.54;

        vec3 unitPos = position / localRadius;
        vec3 rotPos = rotateYX(position, spinY, spinX);
        vec3 rotUnit = rotateYX(unitPos, spinY, spinX);
        vec3 rotNorm = rotateYX(normalize(aNormal), spinY, spinX);
        shadePos = rotUnit;

        idleSwell = 0.12 * sin(unitPos.x * 1.9 + uTravelPhase * 0.85 + phase) * cos(unitPos.z * 1.6 - uTravelPhase * 0.64)
                  + 0.07 * sin(unitPos.y * 2.2 - uTravelPhase * 0.92);

        for (int i = 0; i < RIPPLE_COUNT; i += 1) {
            vec4 src = uPartRippleSrc[i];
            vec4 shp = uPartRippleShape[i];
            float age = uTime - src.w;
            if (shp.x <= 0.001 || age < 0.0 || age > 4.6) continue;
            audioSwell += evalParticlePacket(distance(rotUnit, src.xyz), age, shp);
        }

        float crestGate1 = smoothstep(0.06, 0.44, abs(audioSwell));
        float fine1 = sin(unitPos.x * 4.8 + uTime * 2.8) * cos(unitPos.y * 4.5 - uTime * 2.5);
        audioSwell += fine1 * (uTrebleDetail * crestGate1 * 0.26);

        float totalSwell1 = clamp(audioSwell + idleSwell, -1.55, 1.55) * 0.34;
        vec3 internalFlow = curlDrift3D(unitPos * 1.25, phase, uTravelPhase * 0.88) * (0.20 * localRadius);
        vec3 midDrift = vec3(cos(az), 0.25, sin(az)) * (sin(uTravelPhase * 0.72 + phase) * 0.10 * uMidSway * localRadius);

        localWorld = clusterCenter + rotPos + rotNorm * (totalSwell1 * localRadius) + internalFlow + midDrift;
    } else {
        // 第三层：稀疏银河环流微尘（差速螺旋巡航 + 垂直无接缝循环上升漂流，衬托深空流动感且不填满留白）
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

    float amplitude = layerKind < 0.5 ? 0.42 : (layerKind < 1.5 ? 0.34 : 0.16);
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

    // 严格保护中央 R < 3.2m 舞台净空球，并将远景视距扩展至 25.5m 以容纳大间距深空星团巡航
    float nearLife = smoothstep(3.15, 4.45, camDist);
    float farLife = 1.0 - smoothstep(18.5, 25.8, camDist);
    float life = nearLife * farLife * extraMask * corridorClearance * uParticleWeight * uCalmScale;

    float baseLayerAlpha = layerKind < 0.5 ? 0.56 : (layerKind < 1.5 ? 0.52 : 0.30);
    vAlpha = uGlowPass > 0.5
        ? (life * smoothstep(0.08, 0.80, d) * 0.54)
        : (life * min(0.90, baseLayerAlpha + d * 0.34));

    // Adreno 硬件裁剪：不可见微粒与静止态光晕微粒直接零开销剔除
    if (vAlpha < 0.004) {
        gl_PointSize = 0.0;
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        vColor = vec3(0.0);
        vReaction = 0.0;
        return;
    }

    vec4 mvPos = viewMatrix * vec4(worldPos, 1.0);
    if (mvPos.z >= -0.05) {
        gl_PointSize = 0.0;
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        vColor = vec3(0.0);
        vReaction = 0.0;
        return;
    }

    // 双 4K Micro-OLED 高像素密度精细星点尺寸（远近透视层次分明，无粗大圆斑）
    float sizeBaseWorld = layerKind > 1.5 ? 0.024 : 0.030;
    float sizeGainWorld = layerKind > 1.5 ? 0.030 : 0.052;
    float glowExpand = mix(1.0, 2.15, uGlowPass);
    float sizeWorld = (sizeBaseWorld + (pow(d, 2.3) + uTrebleDetail * crestGate * 0.24) * sizeGainWorld) * glowExpand;
    float projectedPx = sizeWorld * uViewportHeight * projectionMatrix[1][1] * 0.5 / (-mvPos.z);
    gl_PointSize = clamp(projectedPx, mix(1.3, 1.9, uGlowPass), mix(11.2, 23.0, uGlowPass));
    gl_Position = projectionMatrix * mvPos;

    // 三色相谐波流转 + 音浪波峰高光偏移（软上限防过曝闪白）
    float gradPhase = (dot(shadePos, vec3(0.24, 0.18, 0.15)) + colorSlot * 0.33 + uTravelPhase * 0.045) * 6.2831853;
    vec3 wgt = max(vec3(0.0), 0.5 + 0.5 * cos(gradPhase - vec3(0.0, 2.094, 4.188)));
    wgt *= wgt;
    wgt /= max(wgt.x + wgt.y + wgt.z, 0.001);
    vec3 baseCol = uPrimaryColor * wgt.x + uAccentColor * wgt.y + uSecondaryColor * wgt.z;
    float hot = min(1.0, smoothstep(0.08, 0.78, d) * 0.76 + uTrebleDetail * crestGate * 0.24);
    vColor = mix(baseCol, mix(uAccentColor, vec3(0.92, 0.97, 1.0), 0.38), hot);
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
        float alpha = min(0.20, halo * vAlpha * 0.42);
        if (alpha < 0.003) discard;
        gl_FragColor = vec4(min(vColor * 1.05, vec3(0.94)), alpha);
        #include <colorspace_fragment>
        return;
    }

    float core = 1.0 - smoothstep(0.08, 0.48, r);
    float alpha = core * vAlpha;
    if (alpha < 0.008) discard;
    vec3 outCol = vColor * (0.90 + vReaction * 0.18);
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
 * 构建 10,000 枚大间距三维流动律动粒子场（彻底杜绝拥挤扎堆与原地停留）：
 * - Layer 0 (5,760 枚): 分布在 3 层大跨度倾斜闭合轨道（6.8m / 11.8m / 16.6m）上的 9 团离散流光彗尾粒子群，
 *   团与团之间保留 11m~29m 纯黑深空大留白，沿三维星轨持续巡航游弋并螺旋翻卷；
 * - Layer 1 (3,120 枚): 6 座紧凑精致的三维漫游星团（双旋臂星系簇、三叶编织环簇、双壳星团），
 *   分处 7.6m / 13.2m / 18.6m 三层反向倾斜轨道持续巡航与三维自转，簇间间距达 15m~37m；
 * - Layer 2 (1,120 枚): 稀疏差速银河环流微尘，连续螺旋漂流与无接缝垂直上升。
 * 全程严守正前方中央歌词阅读走廊净空保护。
 */
const buildCoherentHarmonicParticlesGeometry = (): THREE.BufferGeometry => {
    const streamConfigs = [
        { streamId: 0, shoalCount: 3, stepsU: 38, strandsV: 16, arcSpan: 0.44, crossR: 0.42, flowDir: 1, phaseOffset: 0.22, colorBase: 0 },
        { streamId: 1, shoalCount: 3, stepsU: 42, strandsV: 16, arcSpan: 0.38, crossR: 0.56, flowDir: -1, phaseOffset: 1.18, colorBase: 1 },
        { streamId: 2, shoalCount: 3, stepsU: 40, strandsV: 16, arcSpan: 0.34, crossR: 0.72, flowDir: 1, phaseOffset: 2.08, colorBase: 2 },
    ] as const;

    const streamTotal = streamConfigs.reduce((acc, c) => acc + c.shoalCount * c.stepsU * c.strandsV, 0); // 5,760

    const clusterCount = 6;
    const pointsPerCluster = 520;
    const clusterTotal = clusterCount * pointsPerCluster; // 3,120

    const moteTotal = 1120;
    const totalPoints = streamTotal + clusterTotal + moteTotal; // 10,000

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

    // 1) 9 团大间距离散流光粒子游弋群（分布在 3 条立体倾斜闭合星轨上，团间留出宽阔纯黑深空）
    for (let si = 0; si < streamConfigs.length; si += 1) {
        const cfg = streamConfigs[si]!;
        for (let shi = 0; shi < cfg.shoalCount; shi += 1) {
            const shoalCenterAz = cfg.phaseOffset + (shi / cfg.shoalCount) * Math.PI * 2;
            const shoalColorSlot = (cfg.colorBase + shi) % 3;

            for (let ui = 0; ui < cfg.stepsU; ui += 1) {
                // u01: 0.0 (修长彗尾) -> 1.0 (凝练流线头部)
                const u01 = (ui + 0.5) / cfg.stepsU;
                const spindleEnvelope = 0.12 + 0.88 * Math.sin(Math.pow(u01, 0.68) * Math.PI);

                for (let vi = 0; vi < cfg.strandsV; vi += 1) {
                    const idxSeed = ptr;
                    const jitterAlong = (seeded01(idxSeed, 17) - 0.5) * (cfg.arcSpan / cfg.stepsU) * 1.65;
                    const baseTheta = shoalCenterAz + cfg.flowDir * ((u01 - 0.5) * cfg.arcSpan + jitterAlong);

                    const vAngle = (vi / cfg.strandsV) * Math.PI * 2
                        + u01 * 2.35
                        + (seeded01(idxSeed, 31) - 0.5) * 0.42;
                    // 体积化流线横截面：中心核紧致，外缘轻盈羽化
                    const radFrac = 0.16 + 0.84 * Math.pow(seeded01(idxSeed, 47), 0.62);
                    const rCross = cfg.crossR * spindleEnvelope * radFrac;

                    const acrossOffset = Math.cos(vAngle) * rCross;
                    const normalOffset = Math.sin(vAngle) * rCross * 0.74;
                    const speedSeed = seeded01(idxSeed, 59);
                    const pPhase = seeded01(idxSeed, 71) * Math.PI * 2;

                    writePoint(
                        acrossOffset, normalOffset, speedSeed,
                        Math.cos(vAngle), Math.sin(vAngle), 0,
                        cfg.streamId, baseTheta, cfg.flowDir,
                        cfg.crossR * 1.45,
                        0,
                        shoalColorSlot,
                        pPhase,
                        u01,
                        Math.cos(vAngle),
                    );
                }
            }
        }
    }

    // 2) 6 座大间距三维巡航星团（分处 7.6m / 13.2m / 18.6m 三层反向倾斜轨道，簇间相距 15m~37m）
    const clusterConfigs: Array<{
        baseAz: number;
        orbitR: number;
        baseY: number;
        r: number;
        kind: 'spiral' | 'braidTorus' | 'geodesic';
        orbitDir: number;
        slot: number;
    }> = [
        { baseAz: 0.42, orbitR: 7.6, baseY: -0.30, r: 1.02, kind: 'spiral', orbitDir: 1, slot: 0 },
        { baseAz: 0.42 + Math.PI, orbitR: 7.6, baseY: 0.45, r: 1.06, kind: 'braidTorus', orbitDir: 1, slot: 1 },
        { baseAz: 1.48, orbitR: 13.2, baseY: 0.55, r: 1.20, kind: 'geodesic', orbitDir: -1, slot: 2 },
        { baseAz: 1.48 + Math.PI, orbitR: 13.2, baseY: -0.45, r: 1.24, kind: 'spiral', orbitDir: -1, slot: 0 },
        { baseAz: 2.54, orbitR: 18.6, baseY: 0.95, r: 1.36, kind: 'braidTorus', orbitDir: 1, slot: 1 },
        { baseAz: 2.54 + Math.PI, orbitR: 18.6, baseY: -0.35, r: 1.34, kind: 'geodesic', orbitDir: 1, slot: 2 },
    ];

    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    for (let ci = 0; ci < clusterConfigs.length; ci += 1) {
        const anc = clusterConfigs[ci]!;
        const cPhase = seeded01(ci, 313) * Math.PI * 2;

        for (let pi = 0; pi < pointsPerCluster; pi += 1) {
            let px = 0;
            let py = 0;
            let pz = 0;
            let nx = 0;
            let ny = 1;
            let nz = 0;

            if (anc.kind === 'spiral') {
                // 双旋臂微型星系团
                const arm = pi & 1;
                const s = (Math.floor(pi / 2) + 0.5) / (pointsPerCluster / 2);
                const rArm = Math.pow(s, 0.62) * anc.r;
                const armAngle = arm * Math.PI + s * 4.25 + (seeded01(pi, 61 + ci) - 0.5) * 0.46;
                const scatterR = (seeded01(pi, 73 + ci) - 0.5) * 0.22 * anc.r;
                const scatterY = (seeded01(pi, 89 + ci) - 0.5) * (0.44 - 0.26 * s) * anc.r;
                const rad = Math.max(0.06, rArm + scatterR);
                px = Math.cos(armAngle) * rad;
                pz = Math.sin(armAngle) * rad;
                py = scatterY + Math.sin(armAngle * 2.0) * 0.14 * rArm;
                nx = px;
                ny = py * 1.45 + 0.02;
                nz = pz;
            } else if (anc.kind === 'braidTorus') {
                // 三叶编织镂空星环簇
                const uRing = (pi / pointsPerCluster) * Math.PI * 2;
                const strand = pi % 13;
                const vTube = (strand / 13) * Math.PI * 2 + uRing * 3.0;
                const majorR = anc.r * (0.74 + 0.11 * Math.sin(uRing * 3.0));
                const minorR = anc.r * (0.23 + 0.07 * seeded01(pi, 103 + ci));
                const tubeCos = Math.cos(vTube);
                const tubeSin = Math.sin(vTube);
                nx = Math.cos(uRing) * tubeCos;
                ny = tubeSin;
                nz = Math.sin(uRing) * tubeCos;
                px = (majorR + minorR * tubeCos) * Math.cos(uRing);
                py = minorR * tubeSin + Math.cos(uRing * 3.0) * anc.r * 0.14;
                pz = (majorR + minorR * tubeCos) * Math.sin(uRing);
            } else {
                // 双层镂空斐波那契星云簇（内部通透立体）
                const yUnit = 1 - ((pi + 0.5) / pointsPerCluster) * 2;
                const radAtY = Math.sqrt(Math.max(0, 1 - yUnit * yUnit));
                const theta = pi * goldenAngle;
                nx = Math.cos(theta) * radAtY;
                ny = yUnit;
                nz = Math.sin(theta) * radAtY;
                const shellScale = (pi % 3 === 0 ? 0.58 : 0.96) + (seeded01(pi, 127 + ci) - 0.5) * 0.12;
                px = nx * anc.r * shellScale;
                py = ny * anc.r * shellScale;
                pz = nz * anc.r * shellScale;
            }

            const pPhase = cPhase + seeded01(pi, 191 + ci) * 1.4;
            writePoint(
                px, py, pz,
                nx, ny, nz,
                anc.baseAz, anc.orbitR, anc.baseY,
                anc.r,
                1,
                anc.slot,
                pPhase,
                ci,
                anc.orbitDir,
            );
        }
    }

    // 3) 1,120 枚稀疏差速银河环流微尘（大空间螺旋漂流 + 垂直无接缝循环上升，保持深空留白通透）
    for (let mi = 0; mi < moteTotal; mi += 1) {
        const u = radicalInverse(mi + 1, 2);
        const stratum = (mi + 0.5) / moteTotal;
        const rCyl = 4.8 + Math.pow(stratum, 0.68) * 15.6; // 4.8m ~ 20.4m
        const y0 = -10.5 + u * 23.0;                       // -10.5m ~ +12.5m
        const theta0 = (mi * goldenAngle) % (Math.PI * 2);
        const flowDir = (mi % 4 === 0) ? -1 : 1;
        const riseSpeed = 0.24 + seeded01(mi, 613) * 0.34;

        writePoint(
            0, 0, 0,
            Math.sin(theta0), 0.25, -Math.cos(theta0),
            rCyl, y0, theta0,
            0.78,
            2,
            mi % 3,
            seeded01(mi, 907) * Math.PI * 2,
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
    const makeParticleUniforms = (isGlowPass: boolean) => ({
        uTime: { value: 0 },
        uTravelPhase: { value: 0 },
        uParticleWeight: { value: 0 },
        uCalmScale: { value: 1 },
        uGlowPass: { value: isGlowPass ? 1.0 : 0.0 },
        uFlowSpeed: { value: 0.76 },
        uMidSway: { value: 0 },
        uTrebleDetail: { value: 0 },
        uViewportHeight: { value: 1440 },
        uPrimaryColor: { value: new THREE.Color('#38bdf8') },
        uAccentColor: { value: new THREE.Color('#22d3ee') },
        uSecondaryColor: { value: new THREE.Color('#818cf8') },
        uPartRippleSrc: { value: partRippleSrcArray },
        uPartRippleShape: { value: partRippleShapeArray },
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
            u.uPrimaryColor.value.copy(_primCol);
            u.uAccentColor.value.copy(_accCol);
            u.uSecondaryColor.value.copy(_secCol);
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
            partRippleShapeArray[globalSlot]!.set(1.38 * gain, 1.05, 0.70, 3.1);
        } else if (bandIndex === 1) {
            partRippleShapeArray[globalSlot]!.set(0.88 * gain, 1.68, 0.42, 5.0);
        } else {
            partRippleShapeArray[globalSlot]!.set(0.48 * gain, 2.35, 0.26, 6.2);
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
        const dampedMidSway = THREE.MathUtils.damp(particlesBaseUniforms.uMidSway.value, midSig.sustained, 3.2, dt);
        const targetFlow = 0.74 + bassSig.sustained * 0.46 + midSig.sustained * 0.24;
        const dampedFlow = THREE.MathUtils.damp(
            particlesBaseUniforms.uFlowSpeed.value,
            targetFlow,
            2.6,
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
            pu.uTrebleDetail.value = dampedTreble;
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
        </group>
    );
};
