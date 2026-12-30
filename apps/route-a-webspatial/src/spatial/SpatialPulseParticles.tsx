import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import {
    GLSL_LYRIC_CORRIDOR_FN,
    SPATIAL_ENV_RIPPLE_COUNT,
    type SpatialLazyEnvLayerProps,
} from './spatialEnvTypes';

// src/spatial/SpatialPulseParticles.tsx
// 「深海迷航」(Particle Subnautica) — Tier 3 小型深海发光浮游群落与海洋雪 (6,000 点, 2 Draw Calls):
// - 4 群冰海天使裸海蝶群 (Clione Sea Angels, 2,240 点 = 160 只 14 顶点海天使):
//   半透明锥形身躯与头角 + 暖琥珀玫瑰色发光内脏心核 + 对称上下划水扑翼的一对翼足；
// - 4 群发光水母幼体与海蝴蝶群 (Ephyra Jelly Larvae, 1,760 点 = 176 只 10 顶点八瓣星形水母幼体):
//   8 瓣放射状星臂随节律同步舒张收缩并沿深海洋流缓缓上浮；
// - 2,000 点深渊海洋雪与上升流浮游孢子 (4.2m..48m 多层景深微尘与柔焦浮游光斑)；
// - 双通道共享单 BufferGeometry（NormalBlending 清晰发光核心层 renderOrder=-86 + AdditiveBlending 柔和生物荧光晕层 renderOrder=-85）。

export const PULSE_PARTICLE_TUNING = {
    seed: 20260828,
    /** 总点数 4,000 (8 群小型深海发光浮游生物) + 2,000 (海洋雪与浮游孢子) = 6,000 */
    totalPointBudget: 6000,
    moteCount: 2000,
    /** 8 个深海生物群落巡航速度 (m/s) 与无缝淡入淡出生命周期 (s) */
    driftSpeedMin: 0.045,
    driftSpeedMax: 0.125,
    lifeMin: 42,
    lifeMax: 78,
    /** 预生成的出生点轮转槽位数 */
    birthCycles: 3,
    /** 群落中心深海暗流旋度场：空间频率 / 时间频率 / 幅度 (m) */
    curlSpatial: 0.058,
    curlTime: 0.048,
    curlAmp: 1.45,
    /** 漂移方向切向环绕偏置 */
    driftTangentBias: 0.68,
    /** 出生点避让正前方歌词视锥半锥角(°) 与群间最小安全间距 */
    corridorHalfAngleDeg: 32,
    maxAbsDirY: 0.68,
    spacingScale: 1.32,
    spacingMargin: 2.0,
    /** 9 槽自主球面音浪波包响应参数 */
    gainMin: 0.52,
    gainMax: 1.38,
    offBandWeight: 0.34,
    /** 单调连续积分水流相位参数 */
    flowBase: 0.24,
    flowMusicMax: 0.14,
    flowCap: 0.38,
    /** 鱼群环流角速度基准 (rad/s) */
    spinMin: 0.22,
    spinMax: 0.44,
    /** 视距裁剪与深海远景生物发光清晰度校准（无远景黑压暗） */
    nearFade: [2.85, 4.15] as const,
    farFade: [82.0, 108.0] as const,
    distDim: [16.0, 68.0] as const,
    distAlphaMin: 0.80,
    distSizeBoost: 1.48,
    farTint: [0.32, 0.72, 0.88] as const,
    farTintMix: 0.20,
    distDarken: 0.90,
    /** 双通道亮度系数与 Micro-OLED 舒适上限 */
    pointAlphaScale: 0.86,
    glowAlphaScale: 0.80,
    baseGlowMistAlpha: 0.24,
    coreColorCap: 0.74,
    glowColorCap: 0.60,
    glowAlphaCap: 0.14,
} as const;

interface ColonyPlan {
    radius: number;
    points: number;
    /** 3: 冰海天使裸海蝶群 | 4: 八瓣发光水母幼体群 */
    kind: number;
    life: number;
    offset: number;
    driftSpeed: number;
    gain: number;
    band: number;
    spin: number;
    births: Array<[number, number, number, number]>; // x, y, z, seed
}

const makeSeededRng = (seed: number) => {
    let s = seed >>> 0;
    return (): number => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
};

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
 * 8 群小型深海发光浮游生物精确点预算分配：
 * - 4 群冰海天使 (kind 3)：14 顶点/只，每群 40 只 = 560 点/群，共 2,240 点
 * - 4 群水母幼体 (kind 4)：10 顶点/只，每群 44 只 = 440 点/群，共 1,760 点
 * 合计 4,000 点 + 2,000 海洋雪 = 6,000 点
 */
const COLONY_BLUEPRINTS: ReadonlyArray<{
    kind: number;
    points: number;
    rMin: number;
    rMax: number;
    shellMin: number;
    shellMax: number;
}> = [
    // 4 Clione Sea Angel Flapping Blooms (2,240 pts = 4 x 40 angels x 14 verts)
    { kind: 3, points: 560, rMin: 1.8, rMax: 2.6, shellMin: 8.5, shellMax: 21.0 },
    { kind: 3, points: 560, rMin: 2.1, rMax: 3.0, shellMin: 14.0, shellMax: 32.0 },
    { kind: 3, points: 560, rMin: 2.4, rMax: 3.4, shellMin: 20.0, shellMax: 44.0 },
    { kind: 3, points: 560, rMin: 2.7, rMax: 3.8, shellMin: 28.0, shellMax: 56.0 },
    // 4 Pulsing Ephyra Jelly Larvae Colonies (1,760 pts = 4 x 44 ephyrae x 10 verts)
    { kind: 4, points: 440, rMin: 1.7, rMax: 2.4, shellMin: 8.0, shellMax: 20.0 },
    { kind: 4, points: 440, rMin: 2.0, rMax: 2.9, shellMin: 13.0, shellMax: 30.0 },
    { kind: 4, points: 440, rMin: 2.4, rMax: 3.3, shellMin: 22.0, shellMax: 46.0 },
    { kind: 4, points: 440, rMin: 2.8, rMax: 3.9, shellMin: 30.0, shellMax: 60.0 },
];

const buildColonyPlan = (): ColonyPlan[] => {
    const T = PULSE_PARTICLE_TUNING;
    const rnd = makeSeededRng(T.seed);

    const plans: ColonyPlan[] = [];
    const shells: Array<[number, number]> = [];
    for (let ci = 0; ci < COLONY_BLUEPRINTS.length; ci += 1) {
        const bp = COLONY_BLUEPRINTS[ci]!;
        const radius = bp.rMin + rnd() * (bp.rMax - bp.rMin);
        const life = T.lifeMin + rnd() * (T.lifeMax - T.lifeMin);
        plans.push({
            radius,
            points: bp.points,
            kind: bp.kind,
            life,
            offset: rnd() * life,
            driftSpeed: T.driftSpeedMin + rnd() * (T.driftSpeedMax - T.driftSpeedMin),
            gain: T.gainMin + rnd() * (T.gainMax - T.gainMin),
            band: ci % 3,
            spin: (rnd() < 0.5 ? -1 : 1) * (T.spinMin + rnd() * (T.spinMax - T.spinMin)),
            births: [],
        });
        shells.push([bp.shellMin, bp.shellMax]);
    }

    // 球壳拒绝采样放置出生槽位：避开正前方歌词视锥并保持深海开阔层次
    const placed: Array<{ x: number; y: number; z: number; r: number }> = [];
    const cosCorridor = Math.cos((T.corridorHalfAngleDeg * Math.PI) / 180);
    const order = plans
        .map((_, i) => i)
        .sort((a, b) => plans[b]!.radius - plans[a]!.radius);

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
                const ring = Math.sqrt(Math.max(0, 1 - dy * dy));
                const dx = Math.cos(az) * ring;
                const dz = Math.sin(az) * ring;
                const dist = shellMin + rnd() * (shellMax - shellMin);
                const angHalf =
                    Math.acos(cosCorridor) +
                    Math.asin(Math.min(1, (plan.radius * 1.28) / dist));
                if (Math.acos(Math.max(-1, Math.min(1, -dz))) < angHalf) continue;
                const x = dx * dist;
                const y = dy * dist;
                const z = dz * dist;
                let ok = true;
                for (const q of placed) {
                    const need =
                        (plan.radius + q.r) * T.spacingScale * relax +
                        T.spacingMargin * relax;
                    if (Math.hypot(x - q.x, y - q.y, z - q.z) < need) {
                        ok = false;
                        break;
                    }
                }
                if (ok) best = [x, y, z, rnd()];
            }
            if (!best) {
                const az = rnd() * Math.PI - Math.PI / 2;
                const dist = shellMax;
                best = [
                    Math.sin(az) * dist * 0.55,
                    (rnd() - 0.5) * 6,
                    Math.cos(az) * dist,
                    rnd(),
                ];
            }
            plan.births.push(best);
            placed.push({ x: best[0], y: best[1], z: best[2], r: plan.radius });
        }
    }

    return plans;
};

const COLONY_PLAN: readonly ColonyPlan[] = buildColonyPlan();
const COLONY_COUNT = COLONY_PLAN.length;
const BIRTH_CYCLES = PULSE_PARTICLE_TUNING.birthCycles;

const glslFloat = (v: number): string => (Number.isInteger(v) ? `${v}.0` : `${v}`);

// ============================================================================
// Shaders: Flapping Sea Angels + Pulsing Ephyrae + Marine Snow
// ============================================================================

const PULSE_PARTICLES_VERT = /* glsl */ `
#define RIPPLE_COUNT ${SPATIAL_ENV_RIPPLE_COUNT}
#define COLONY_COUNT ${COLONY_COUNT}
#define BIRTH_CYCLES ${BIRTH_CYCLES}

// position:
//   Sea Angel (kind 3) / Ephyra (kind 4): (localBx, localBy, localBz)
//   Marine Snow (layerKind == 2): (0, 0, 0)
attribute vec3 aBody;   // x: creaturePhase, y: pointSizeMul, z: partRole (or sporeType)
attribute vec3 aAnchor; // Angel/Ephyra: (cx, cy, cz); Snow: (rCyl, y0, theta0)
attribute vec4 aScale;  // x: colonyRadius (or creatureSize), y: layerKind (1=colony, 2=snow), z: colorSlot, w: phase
attribute vec2 aWave;   // Colony: (colonyIdx, pointMask); Snow: (flowDir, riseSpeed)

uniform float uTime;
uniform float uTravelPhase;
uniform float uParticleWeight;
uniform float uCalmScale;
uniform float uGlowPass;
uniform float uMidSway;
uniform float uTrebleDetail;
uniform float uViewportHeight;
uniform vec3 uPrimaryColor;
uniform vec3 uAccentColor;
uniform vec3 uSecondaryColor;
uniform vec4 uPartRippleSrc[RIPPLE_COUNT];   // xyz: unitSphereDir, w: birthTime
uniform vec4 uPartRippleShape[RIPPLE_COUNT]; // x: strength, y: speed, z: width, w: wavenumber
uniform vec4 uColonyA[COLONY_COUNT];         // radius, lifetime, timeOffset, driftSpeed
uniform vec4 uColonyB[COLONY_COUNT];         // gain, band, spinRate(rad/s), kind
uniform vec4 uColonyBirth[COLONY_COUNT * BIRTH_CYCLES]; // xyz birth, w seed

varying vec3 vColor;
varying float vAlpha;
varying float vReaction;
varying float vSoftness;

${GLSL_LYRIC_CORRIDOR_FN}

vec3 rotateYX(vec3 v, float ay, float ax) {
    float cy = cos(ay);
    float sy = sin(ay);
    vec3 ry = vec3(v.x * cy + v.z * sy, v.y, -v.x * sy + v.z * cy);
    float cx = cos(ax);
    float sx = sin(ax);
    return vec3(ry.x, ry.y * cx - ry.z * sx, ry.y * sx + ry.z * cx);
}

vec3 curlDrift3D(vec3 p, float phase, float t) {
    float s1 = fract(sin(phase * 12.9898 + 4.137) * 43758.5453);
    float s2 = fract(s1 * 17.31 + 0.6180339);
    float s3 = fract(s2 * 23.77 + s1 * 11.13);
    vec3 wave = vec3(
        sin(p.y * 1.25 + p.z * 1.02 + t * 0.85 + phase) * cos(p.z * 0.84 - t * 0.48),
        sin(p.z * 1.18 + p.x * 1.12 - t * 0.78 + phase * 1.3) * cos(p.x * 0.90 + t * 0.44),
        sin(p.x * 1.36 + p.y * 1.02 + t * 0.82 - phase * 0.7) * cos(p.y * 1.02 - t * 0.52)
    );
    vec3 slowOrb = vec3(
        sin(t * (0.62 + s1 * 0.30) + s2 * 6.2831853),
        cos(t * (0.58 + s2 * 0.30) + s3 * 6.2831853),
        sin(t * (0.66 + s3 * 0.30) + s1 * 6.2831853)
    ) * 0.36;
    return wave * 0.54 + slowOrb;
}

float evalParticlePacket(float r, float age, vec4 shape) {
    float dr = r - age * shape.y;
    float k = min(shape.w, 6.4);
    float packet = exp(-(dr * dr) / max(0.04, shape.z * shape.z)) * sin(dr * k);
    float env = smoothstep(0.0, 0.55, age) * (1.0 - smoothstep(2.7, 4.0, age)) * exp(-age * 0.45);
    return shape.x * packet * env * exp(-r * 0.34);
}

void cullPoint() {
    gl_PointSize = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = vec3(0.0);
    vAlpha = 0.0;
    vReaction = 0.0;
    vSoftness = 0.0;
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

    float creaturePhase = aBody.x;
    float pointSizeMul = aBody.y;
    float partRole = aBody.z;

    float audioSwell = 0.0;
    float extraMask = 1.0;
    float sizeScale = 1.0;
    float biolumHalo = 0.35;
    float softness = 0.0;
    vec3 localWorld = vec3(0.0);
    vec3 faunaColor = vec3(0.32, 0.76, 0.88);
    float flashBoost = 0.0;

    if (layerKind < 1.5) {
        int ci = int(aWave.x + 0.5);
        vec4 cA = uColonyA[ci];
        vec4 cB = uColonyB[ci];
        float colonyR = cA.x;
        float lifeT = cA.y;
        float tc = uTime + cA.z;
        float cyc = floor(tc / lifeT);
        float fr = tc / lifeT - cyc;
        float kind = cB.w;

        // Seamless colony fade-in & fade-out
        float lifeFade = smoothstep(0.0, 0.095, fr) * (1.0 - smoothstep(0.87, 1.0, fr));
        if (lifeFade < 0.004) {
            cullPoint();
            return;
        }

        int slot = int(mod(cyc, float(BIRTH_CYCLES)));
        vec4 bd = uColonyBirth[ci * BIRTH_CYCLES + slot];
        vec3 bdir = normalize(bd.xyz + vec3(0.0, 1e-5, 0.0));
        float sa = bd.w * 6.2831853;
        vec3 rndv = vec3(cos(sa), (fract(bd.w * 7.31) - 0.5) * 0.42, sin(sa));
        vec3 dirRaw = rndv - bdir * dot(rndv, bdir) * ${glslFloat(PULSE_PARTICLE_TUNING.driftTangentBias)};
        vec3 dirv = normalize(dirRaw + vec3(1e-5, 0.0, 0.0));

        // Smooth 3D abyssal current cruising path for the colony center
        vec3 colonyCenter = bd.xyz + dirv * (cA.w * fr * lifeT);
        colonyCenter += curlDrift3D(
            colonyCenter * ${glslFloat(PULSE_PARTICLE_TUNING.curlSpatial)},
            bd.w * 6.2831853,
            uTime * ${glslFloat(PULSE_PARTICLE_TUNING.curlTime)}
        ) * ${glslFloat(PULSE_PARTICLE_TUNING.curlAmp)};

        // Evaluate 9 spherical audio wave packets at the colony position
        vec3 waveDir = normalize(colonyCenter + vec3(0.0, 1e-5, 0.0));
        for (int i = 0; i < RIPPLE_COUNT; i += 1) {
            vec4 src = uPartRippleSrc[i];
            vec4 shp = uPartRippleShape[i];
            float age = uTime - src.w;
            if (shp.x <= 0.001 || age < 0.0 || age > 4.6) continue;
            float bandSel = floor(float(i) / 3.0);
            float bw = abs(bandSel - cB.y) < 0.5 ? 1.0 : ${glslFloat(PULSE_PARTICLE_TUNING.offBandWeight)};
            audioSwell += evalParticlePacket(distance(waveDir, src.xyz) * 2.15, age, shp) * bw;
        }
        audioSwell *= cB.x;
        float startle = clamp(abs(audioSwell), 0.0, 1.45);

        float tiltY = bd.w * 6.2831853;
        float tiltX = (fract(bd.w * 13.7) - 0.5) * 0.58;

        if (kind < 3.5) {
            // ================================================================
            // Kind 3: Clione Sea Angel Flapping Blooms (冰海天使裸海蝶群)
            // ================================================================
            vec3 pLocal = position;
            if (partRole > 1.5) {
                // Paired lateral parapodia wings gracefully rowing/flapping up & down
                float side = pLocal.x >= 0.0 ? 1.0 : -1.0;
                float hingeX = side * 0.045;
                float hingeY = 0.10;
                float wx = pLocal.x - hingeX;
                float wy = pLocal.y - hingeY;
                float wingAngle = 0.72 * sin(uTime * 3.6 + creaturePhase);
                float cW = cos(wingAngle * side);
                float sW = sin(wingAngle * side);
                pLocal.x = hingeX + wx * cW - wy * sW;
                pLocal.y = hingeY + wx * sW + wy * cW;
                // Gentle fore-aft rowing feathering
                pLocal.z += -0.05 * abs(wx) * cos(uTime * 3.6 + creaturePhase);
            }

            // Gentle hover bobbing & subtle upright sway
            float bobY = 0.14 * sin(uTime * 1.8 + creaturePhase - 0.65) + 0.05 * startle;
            float swayX = 0.08 * sin(uTime * 0.9 + creaturePhase * 1.3);
            float yaw = creaturePhase + 0.28 * sin(uTime * 0.55 + creaturePhase);
            vec3 angelRot = rotateYX(pLocal, yaw, 0.14 * sin(uTime * 1.8 + creaturePhase));
            vec3 angelPos = aAnchor + vec3(swayX, bobY, 0.06 * cos(uTime * 0.85 + creaturePhase)) + angelRot;

            localWorld = colonyCenter + rotateYX(angelPos, tiltY, tiltX * 0.35);

            if (partRole > 0.5 && partRole < 1.5) {
                // Warm glowing amber-rose visceral heart core
                faunaColor = mix(vec3(0.96, 0.48, 0.34), vec3(0.95, 0.68, 0.38), 0.35 + 0.25 * sin(uTime * 2.4 + creaturePhase));
                biolumHalo = 0.78;
                softness = 0.22;
            } else if (partRole > 1.5) {
                // Translucent ice-cyan parapodia wings
                faunaColor = mix(vec3(0.46, 0.86, 0.96), uAccentColor, 0.22);
                biolumHalo = 0.42;
                softness = 0.35;
            } else {
                // Translucent tapered body cone & head horns
                faunaColor = mix(vec3(0.56, 0.78, 0.96), uPrimaryColor, 0.25);
                biolumHalo = 0.32;
                softness = 0.25;
            }
            flashBoost = smoothstep(0.10, 0.85, startle) * 0.35;
            sizeScale = 1.12;
        } else {
            // ================================================================
            // Kind 4: Pulsing Ephyra Jelly Larvae & Sea Butterflies (发光水母幼体群)
            // ================================================================
            float pulse = sin(uTime * 2.4 + creaturePhase);
            vec3 pLocal = position;
            if (partRole > 0.5) {
                // 8-lobed star arms contract inward & cup downward rhythmically
                float radialContract = 1.0 - 0.28 * pulse;
                pLocal.xz *= radialContract;
                pLocal.y -= (0.08 + 0.10 * pulse) * length(position.xz);
            } else {
                // Central manubrium pulses subtly
                pLocal.y += 0.025 * pulse;
            }

            // Upward propulsion surge synced to lobe contraction
            float surgeY = 0.16 * sin(uTime * 2.4 + creaturePhase - 0.9) + 0.06 * startle;
            float driftYaw = creaturePhase + uTime * 0.18 * (cB.z >= 0.0 ? 1.0 : -1.0);
            float tiltLob = 0.24 * sin(uTime * 0.72 + creaturePhase);
            vec3 ephyraRot = rotateYX(pLocal, driftYaw, tiltLob);
            vec3 ephyraPos = aAnchor + vec3(
                0.09 * sin(uTime * 0.65 + creaturePhase),
                surgeY,
                0.09 * cos(uTime * 0.60 + creaturePhase)
            ) + ephyraRot;

            localWorld = colonyCenter + rotateYX(ephyraPos, tiltY, tiltX * 0.4);

            vec3 lobeCol = mix(vec3(0.58, 0.54, 0.96), vec3(0.32, 0.86, 0.92), 0.5 + 0.5 * sin(colorSlot * 2.1 + uTime * 0.35));
            vec3 coreCol = mix(vec3(0.88, 0.52, 0.86), vec3(0.45, 0.92, 0.88), 0.45);
            faunaColor = partRole < 0.5 ? coreCol : mix(lobeCol, uSecondaryColor, 0.22);
            biolumHalo = partRole < 0.5 ? 0.64 : (0.36 + 0.18 * max(0.0, pulse));
            softness = 0.32;
            flashBoost = smoothstep(0.10, 0.85, startle) * 0.38;
            sizeScale = 1.08;
        }

        extraMask = lifeFade * aWave.y;
    } else {
        // ================================================================
        // Ambient Layer (2,000 pts): Abyssal Marine Snow & Upwelling Plankton Spores
        // ================================================================
        float rCyl = aAnchor.x + 0.85 * sin(uTravelPhase * 0.22 + phase);
        float flowSign = aWave.x;
        float riseSpeed = aWave.y;
        float moteOmega = flowSign * (0.28 / sqrt(max(rCyl, 4.2)));
        float th = aAnchor.z + uTravelPhase * moteOmega;

        float ySpan = 28.0;
        float yWrapped = mod(aAnchor.y + 13.0 + uTravelPhase * riseSpeed, ySpan) - 13.0;
        extraMask = smoothstep(-13.0, -9.5, yWrapped) * (1.0 - smoothstep(11.5, 15.0, yWrapped));

        vec3 moteBase = vec3(sin(th) * rCyl, yWrapped, -cos(th) * rCyl);
        vec3 moteDrift = curlDrift3D(moteBase * 0.12, phase, uTravelPhase * 0.55) * 0.92;
        localWorld = moteBase + moteDrift;

        vec3 snowDir = normalize(localWorld + vec3(0.0, 1e-4, 0.0));
        for (int i = 0; i < 3; i += 1) {
            vec4 src = uPartRippleSrc[i];
            vec4 shp = uPartRippleShape[i];
            float age = uTime - src.w;
            if (shp.x <= 0.001 || age < 0.0 || age > 4.6) continue;
            audioSwell += evalParticlePacket(distance(snowDir, src.xyz) * 1.85, age, shp) * 0.48;
        }

        bool isPlanktonSpore = partRole > 0.5;
        faunaColor = isPlanktonSpore
            ? mix(vec3(0.30, 0.78, 0.86), uAccentColor, 0.35)
            : mix(vec3(0.54, 0.70, 0.82), uPrimaryColor, 0.25);
        biolumHalo = isPlanktonSpore ? 0.26 : 0.06;
        softness = isPlanktonSpore ? 0.55 : 0.12;
        flashBoost = clamp(abs(audioSwell), 0.0, 1.0) * 0.25;
        sizeScale = isPlanktonSpore ? 1.18 : 0.82;
    }

    float d = clamp(abs(clamp(audioSwell, -1.55, 1.55)), 0.0, 1.0);
    float crestGate = smoothstep(0.06, 0.44, abs(audioSwell));

    // Central lyric corridor clearance (localWorld is anchor-relative)
    float corridorClearance = evalLyricCorridorClearance(localWorld, 1.0);

    vec3 worldPos = (modelMatrix * vec4(localWorld, 1.0)).xyz;
    float camDist = distance(worldPos, cameraPosition);

    float nearLife = smoothstep(
        ${glslFloat(PULSE_PARTICLE_TUNING.nearFade[0])},
        ${glslFloat(PULSE_PARTICLE_TUNING.nearFade[1])},
        camDist
    );
    float farLife = 1.0 - smoothstep(
        ${glslFloat(PULSE_PARTICLE_TUNING.farFade[0])},
        ${glslFloat(PULSE_PARTICLE_TUNING.farFade[1])},
        camDist
    );
    float life = nearLife * farLife * extraMask * corridorClearance * uParticleWeight * uCalmScale;
    float depthT = smoothstep(
        ${glslFloat(PULSE_PARTICLE_TUNING.distDim[0])},
        ${glslFloat(PULSE_PARTICLE_TUNING.distDim[1])},
        camDist
    );
    life *= mix(1.0, ${glslFloat(PULSE_PARTICLE_TUNING.distAlphaMin)}, depthT);

    float baseLayerAlpha = layerKind < 1.5 ? 0.78 : 0.34;
    float glowResponse = (${glslFloat(PULSE_PARTICLE_TUNING.baseGlowMistAlpha)} * biolumHalo)
                       + smoothstep(0.08, 0.82, d) * (layerKind < 1.5 ? 0.42 : 0.22);

    vAlpha = uGlowPass > 0.5
        ? (life * glowResponse * ${glslFloat(PULSE_PARTICLE_TUNING.glowAlphaScale)})
        : (life * min(0.94, baseLayerAlpha + flashBoost * 0.32) * ${glslFloat(PULSE_PARTICLE_TUNING.pointAlphaScale)});

    if (vAlpha < 0.0035) {
        cullPoint();
        return;
    }

    vec4 mvPos = viewMatrix * vec4(worldPos, 1.0);
    if (mvPos.z >= -0.05) {
        cullPoint();
        return;
    }

    float sizeBaseWorld = (layerKind > 1.5 ? 0.028 : 0.044 * sizeScale) * pointSizeMul;
    float sizeGainWorld = (layerKind > 1.5 ? 0.022 : 0.036 * sizeScale) * pointSizeMul;
    float glowExpand = mix(1.0, 2.55, uGlowPass);
    float distSizeFactor = layerKind < 1.5
        ? mix(1.0, ${glslFloat(PULSE_PARTICLE_TUNING.distSizeBoost)}, depthT)
        : mix(1.0, 0.96, depthT);
    float sizeWorld = (sizeBaseWorld + (pow(max(d, 1e-5), 2.0) + uTrebleDetail * crestGate * 0.06) * sizeGainWorld)
                    * glowExpand
                    * distSizeFactor;
    float effVH = min(uViewportHeight, 1600.0) + max(0.0, uViewportHeight - 1600.0) * 0.25;
    float projectedPx = sizeWorld * effVH * projectionMatrix[1][1] * 0.5 / (-mvPos.z);
    float minPx = layerKind < 1.5 ? mix(1.85, 3.10, uGlowPass) : mix(1.25, 2.00, uGlowPass);
    gl_PointSize = clamp(projectedPx, minPx, mix(11.5, 22.0, uGlowPass));
    gl_Position = projectionMatrix * mvPos;

    // Luminous deep-sea color with subtle audio startle flash + far-distance clarity lift
    vec3 col = faunaColor * (1.0 + flashBoost * 0.35);
    float farClarityBoost = layerKind < 1.5 ? mix(1.04, 1.32, depthT) : mix(1.0, 1.12, depthT);
    col *= farClarityBoost;

    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    vec3 farCol = vec3(${PULSE_PARTICLE_TUNING.farTint.map(v => v.toFixed(3)).join(', ')}) * (lum * 1.45 + 0.12);
    col = mix(col, farCol, depthT * ${glslFloat(PULSE_PARTICLE_TUNING.farTintMix)});
    col *= mix(1.0, ${glslFloat(PULSE_PARTICLE_TUNING.distDarken)}, depthT);

    vColor = col;
    vReaction = d;
    vSoftness = softness;
}
`;

const PULSE_PARTICLES_FRAG = /* glsl */ `
precision highp float;

uniform float uGlowPass;

varying vec3 vColor;
varying float vAlpha;
varying float vReaction;
varying float vSoftness;

void main() {
    vec2 pt = gl_PointCoord - vec2(0.5);
    float r2 = dot(pt, pt);
    if (r2 > 0.25) discard;
    float t = 1.0 - r2 * 4.0;
    float t2 = t * t;

    if (uGlowPass > 0.5) {
        float halo = t2 * (0.62 + 0.38 * t);
        float alpha = min(${glslFloat(PULSE_PARTICLE_TUNING.glowAlphaCap)}, halo * vAlpha * 0.44);
        if (alpha < 0.0025) discard;
        vec3 glowCol = min(vColor, vec3(${glslFloat(PULSE_PARTICLE_TUNING.glowColorCap)}));
        gl_FragColor = vec4(glowCol, alpha);
        #include <colorspace_fragment>
        gl_FragColor.rgb = min(gl_FragColor.rgb, vec3(${glslFloat(PULSE_PARTICLE_TUNING.glowColorCap)}));
        return;
    }

    // Crisp bioluminescent core with gentle bokeh softening — pure FMA (zero EFU for standalone PICO 90Hz)
    float t4 = t2 * t2;
    float sharpCore = mix(t4 * t2, t4, vSoftness) * 0.72;
    float softRim = t2 * (0.65 + 0.35 * t) * 0.32;
    float alpha = min(0.92, (sharpCore + softRim) * vAlpha);
    if (alpha < 0.006) discard;

    vec3 outCol = min(
        vColor * (0.88 + vReaction * 0.12),
        vec3(${glslFloat(PULSE_PARTICLE_TUNING.coreColorCap)})
    );
    gl_FragColor = vec4(outCol, alpha);
    #include <colorspace_fragment>
    gl_FragColor.rgb = min(gl_FragColor.rgb, vec3(${glslFloat(PULSE_PARTICLE_TUNING.coreColorCap)}));
}
`;

// ============================================================================
// Geometry Builder: 8 Deep-Sea Plankton Colonies + 2,000 Marine Snow & Plankton
// ============================================================================

const buildPulseParticlesGeometry = (): THREE.BufferGeometry => {
    const T = PULSE_PARTICLE_TUNING;
    const colonyTotal = COLONY_PLAN.reduce((a, p) => a + p.points, 0);
    const moteTotal = T.moteCount;
    const totalPoints = colonyTotal + moteTotal;

    const positions = new Float32Array(totalPoints * 3);
    const bodies = new Float32Array(totalPoints * 3);
    const anchors = new Float32Array(totalPoints * 3);
    const scales = new Float32Array(totalPoints * 4);
    const waves = new Float32Array(totalPoints * 2);

    let ptr = 0;
    const writePoint = (
        px: number, py: number, pz: number,
        bx: number, by: number, bz: number,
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

        bodies[i3] = bx;
        bodies[i3 + 1] = by;
        bodies[i3 + 2] = bz;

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

    // 14-vertex Clione Sea Angel template (normalized to height H = 1.0): [x, y, z, sizeMul, partRole, mask]
    const SEA_ANGEL_PARTS: ReadonlyArray<[number, number, number, number, number, number]> = [
        // 5 translucent body cone & head horns (partRole = 0)
        [-0.06, 0.47, 0.01, 0.76, 0.0, 0.80],
        [0.06, 0.47, 0.01, 0.76, 0.0, 0.80],
        [0.0, 0.34, 0.0, 1.08, 0.0, 0.86],
        [0.0, -0.10, 0.0, 0.92, 0.0, 0.78],
        [0.0, -0.48, 0.0, 0.68, 0.0, 0.66],
        // 3 warm glowing amber-rose visceral heart core (partRole = 1)
        [0.0, 0.15, 0.018, 1.34, 1.0, 1.0],
        [-0.032, 0.06, -0.01, 1.12, 1.0, 0.94],
        [0.032, 0.07, -0.01, 1.12, 1.0, 0.94],
        // 6 paired lateral parapodia wings (3 left, 3 right, partRole = 2)
        [-0.14, 0.21, 0.02, 1.02, 2.0, 0.82],
        [-0.25, 0.24, -0.01, 0.96, 2.0, 0.76],
        [-0.34, 0.16, -0.03, 0.84, 2.0, 0.70],
        [0.14, 0.21, 0.02, 1.02, 2.0, 0.82],
        [0.25, 0.24, -0.01, 0.96, 2.0, 0.76],
        [0.34, 0.16, -0.03, 0.84, 2.0, 0.70],
    ];

    for (let ci = 0; ci < COLONY_PLAN.length; ci += 1) {
        const plan = COLONY_PLAN[ci]!;
        const R = plan.radius;
        const n = plan.points;
        const cPhase = seeded01(ci, 313) * TAU;
        const salt = 2000 + ci * 97;
        const rr = (i: number, k: number): number => seeded01(i, salt + k);

        if (plan.kind === 3) {
            // 4 Clione Sea Angel Flapping Blooms (14 vertices per angel)
            const angelCount = Math.floor(n / 14);
            for (let ai = 0; ai < angelCount; ai += 1) {
                const ct = rr(ai, 1) * 2 - 1;
                const st = Math.sqrt(Math.max(0, 1 - ct * ct));
                const ph = rr(ai, 2) * TAU;
                const rad = (0.18 + Math.pow(rr(ai, 3), 0.62) * 0.82) * R;
                const cx = rad * st * Math.cos(ph);
                const cy = rad * ct * 0.82;
                const cz = rad * st * Math.sin(ph);
                const angelH = 0.36 + rr(ai, 4) * 0.28; // 0.36m .. 0.64m
                const angelPhase = cPhase + rr(ai, 5) * TAU;

                for (let pi = 0; pi < 14; pi += 1) {
                    const part = SEA_ANGEL_PARTS[pi]!;
                    writePoint(
                        part[0] * angelH, part[1] * angelH, part[2] * angelH,
                        angelPhase, part[3], part[4],
                        cx, cy, cz,
                        R, 1, ci % 3, angelPhase,
                        ci, part[5],
                    );
                }
            }
        } else {
            // 4 Pulsing Ephyra Jelly Larvae Colonies (10 vertices per 8-lobed ephyra)
            const ephyraCount = Math.floor(n / 10);
            for (let ei = 0; ei < ephyraCount; ei += 1) {
                const ct = rr(ei, 1) * 2 - 1;
                const st = Math.sqrt(Math.max(0, 1 - ct * ct));
                const ph = rr(ei, 2) * TAU;
                const rad = (0.16 + Math.pow(rr(ei, 3), 0.60) * 0.84) * R;
                const cx = rad * st * Math.cos(ph);
                const cy = rad * ct * 0.86;
                const cz = rad * st * Math.sin(ph);
                const diam = 0.25 + rr(ei, 4) * 0.23; // 0.25m .. 0.48m
                const medusaPhase = cPhase + rr(ei, 5) * TAU;

                // 2 central manubrium / oral disc vertices (partRole = 0)
                writePoint(
                    0, 0.08 * diam, 0,
                    medusaPhase, 1.24, 0.0,
                    cx, cy, cz,
                    R, 1, ci % 3, medusaPhase,
                    ci, 0.96,
                );
                writePoint(
                    0, -0.05 * diam, 0,
                    medusaPhase, 1.04, 0.0,
                    cx, cy, cz,
                    R, 1, ci % 3, medusaPhase,
                    ci, 0.88,
                );
                // 8 star-lobe arm vertices (partRole = 1)
                for (let li = 0; li < 8; li += 1) {
                    const ang = (li / 8) * TAU;
                    const armR = (0.46 + (li & 1 ? 0.05 : -0.03)) * diam;
                    writePoint(
                        Math.cos(ang) * armR,
                        0.03 * diam,
                        Math.sin(ang) * armR,
                        medusaPhase, 0.88, 1.0,
                        cx, cy, cz,
                        R, 1, (ci + (li & 1)) % 3, medusaPhase,
                        ci, 0.82,
                    );
                }
            }
        }
    }

    // 2,000 Abyssal Marine Snow & Upwelling Plankton Spores (4.2m .. 48m multi-depth)
    for (let mi = 0; mi < moteTotal; mi += 1) {
        const u = radicalInverse(mi + 1, 2);
        const stratum = (mi + 0.5) / moteTotal;
        const rCyl = 4.2 + Math.pow(stratum, 0.72) * 43.8; // 4.2m .. 48.0m
        const y0 = -13.0 + u * 28.0;                       // -13.0m .. +15.0m
        const theta0 = (mi * goldenAngle) % TAU;
        const flowDir = mi % 3 === 0 ? -1 : 1;
        const riseSpeed = 0.16 + seeded01(mi, 613) * 0.28;
        const isPlankton = mi % 2 === 0 ? 1.0 : 0.0;
        const sizeMul = isPlankton > 0.5
            ? 0.92 + seeded01(mi, 719) * 0.65
            : 0.62 + seeded01(mi, 727) * 0.48;
        const ph = seeded01(mi, 907) * TAU;

        writePoint(
            0, 0, 0,
            ph, sizeMul, isPlankton,
            rCyl, y0, theta0,
            0.78,
            2,
            mi % 3,
            ph,
            flowDir,
            riseSpeed,
        );
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('aBody', new THREE.BufferAttribute(bodies, 3));
    geom.setAttribute('aAnchor', new THREE.BufferAttribute(anchors, 3));
    geom.setAttribute('aScale', new THREE.BufferAttribute(scales, 4));
    geom.setAttribute('aWave', new THREE.BufferAttribute(waves, 2));
    return geom;
};

const makeColonyUniformArrays = () => ({
    a: COLONY_PLAN.map(
        p => new THREE.Vector4(p.radius, p.life, p.offset, p.driftSpeed),
    ),
    b: COLONY_PLAN.map(
        p => new THREE.Vector4(p.gain, p.band, p.spin, p.kind),
    ),
    birth: COLONY_PLAN.flatMap(p =>
        p.births.map(b => new THREE.Vector4(b[0], b[1], b[2], b[3])),
    ),
});

// ============================================================================
// Stage & Lazy Mount Wrapper
// ============================================================================

const PulseParticlesStage: React.FC<SpatialLazyEnvLayerProps & { onIdle: () => void }> = ({
    active,
    envRef,
    onIdle,
}) => {
    const baseRef = useRef<THREE.Points>(null);
    const glowRef = useRef<THREE.Points>(null);
    const idleFiredRef = useRef(false);

    const dynRef = useRef({
        travelPhase: 0,
        flowSpeed: PULSE_PARTICLE_TUNING.flowBase as number,
        midSway: 0,
        trebleDetail: 0,
    });

    const particlesGeom = useMemo(() => buildPulseParticlesGeometry(), []);
    const colonyArrays = useMemo(() => makeColonyUniformArrays(), []);

    const rippleSrcUniform = useMemo(
        () =>
            Array.from(
                { length: SPATIAL_ENV_RIPPLE_COUNT },
                () => new THREE.Vector4(0, 0, 0, -100),
            ),
        [],
    );
    const rippleShapeUniform = useMemo(
        () =>
            Array.from(
                { length: SPATIAL_ENV_RIPPLE_COUNT },
                () => new THREE.Vector4(0, 1, 0.5, 3),
            ),
        [],
    );

    const makeUniforms = (isGlowPass: boolean) => ({
        uTime: { value: 0 },
        uTravelPhase: { value: 0 },
        uParticleWeight: { value: 0 },
        uCalmScale: { value: 1 },
        uGlowPass: { value: isGlowPass ? 1.0 : 0.0 },
        uMidSway: { value: 0 },
        uTrebleDetail: { value: 0 },
        uViewportHeight: { value: 1440 },
        uPrimaryColor: { value: new THREE.Color('#2d7c98') },
        uAccentColor: { value: new THREE.Color('#2ea6a0') },
        uSecondaryColor: { value: new THREE.Color('#5a589c') },
        uPartRippleSrc: { value: rippleSrcUniform },
        uPartRippleShape: { value: rippleShapeUniform },
        uColonyA: { value: colonyArrays.a },
        uColonyB: { value: colonyArrays.b },
        uColonyBirth: { value: colonyArrays.birth },
    });

    // eslint-disable-next-line react-hooks/exhaustive-deps
    const baseUniforms = useMemo(() => makeUniforms(false), [colonyArrays, rippleSrcUniform, rippleShapeUniform]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const glowUniforms = useMemo(() => makeUniforms(true), [colonyArrays, rippleSrcUniform, rippleShapeUniform]);

    const baseMat = useMemo(
        () =>
            new THREE.ShaderMaterial({
                vertexShader: PULSE_PARTICLES_VERT,
                fragmentShader: PULSE_PARTICLES_FRAG,
                uniforms: baseUniforms,
                transparent: true,
                blending: THREE.NormalBlending,
                depthWrite: false,
                depthTest: true,
                toneMapped: false,
            }),
        [baseUniforms],
    );

    const glowMat = useMemo(
        () =>
            new THREE.ShaderMaterial({
                vertexShader: PULSE_PARTICLES_VERT,
                fragmentShader: PULSE_PARTICLES_FRAG,
                uniforms: glowUniforms,
                transparent: true,
                blending: THREE.AdditiveBlending,
                depthWrite: false,
                depthTest: true,
                toneMapped: false,
            }),
        [glowUniforms],
    );

    useEffect(() => {
        if (active) idleFiredRef.current = false;
    }, [active]);

    useEffect(
        () => () => {
            particlesGeom.dispose();
            baseMat.dispose();
            glowMat.dispose();
        },
        [particlesGeom, baseMat, glowMat],
    );

    useFrame(() => {
        const env = envRef.current;
        const weight = env.weights.pulseParticles;

        if (!active && weight < 0.003) {
            if (!idleFiredRef.current) {
                idleFiredRef.current = true;
                onIdle();
            }
            return;
        }

        const dt = env.rawDt;
        const dyn = dynRef.current;
        const aud = env.audio;

        const trebleTarget = Math.min(0.65, aud.trebleSustained);
        const trebleNext = THREE.MathUtils.damp(dyn.trebleDetail, trebleTarget, 1.4, dt);
        dyn.trebleDetail += THREE.MathUtils.clamp(
            trebleNext - dyn.trebleDetail,
            -0.38 * dt,
            0.38 * dt,
        );
        dyn.midSway = THREE.MathUtils.damp(
            dyn.midSway,
            Math.min(0.75, aud.midSustained),
            1.1,
            dt,
        );

        const targetFlow = Math.min(
            PULSE_PARTICLE_TUNING.flowCap,
            PULSE_PARTICLE_TUNING.flowBase +
                Math.min(
                    PULSE_PARTICLE_TUNING.flowMusicMax,
                    aud.bassSustained * 0.08 + aud.midSustained * 0.06,
                ),
        );
        dyn.flowSpeed = THREE.MathUtils.damp(dyn.flowSpeed, targetFlow, 0.5, dt);
        if (env.timeStep > 0) {
            dyn.travelPhase += env.timeStep * dyn.flowSpeed;
        }

        for (let i = 0; i < SPATIAL_ENV_RIPPLE_COUNT; i += 1) {
            rippleSrcUniform[i]!.copy(env.partRippleSrc[i]!);
            rippleShapeUniform[i]!.copy(env.partRippleShape[i]!);
        }

        const syncPass = (u: typeof baseUniforms) => {
            u.uTime.value = env.uTime;
            u.uTravelPhase.value = dyn.travelPhase;
            u.uParticleWeight.value = weight;
            u.uCalmScale.value = env.calmScale;
            u.uMidSway.value = dyn.midSway;
            u.uTrebleDetail.value = dyn.trebleDetail;
            u.uViewportHeight.value = env.viewportHeight;
            u.uPrimaryColor.value.copy(env.colors.primary);
            u.uAccentColor.value.copy(env.colors.accent);
            u.uSecondaryColor.value.copy(env.colors.secondary);
        };
        syncPass(baseUniforms);
        syncPass(glowUniforms);

        const visible = weight > 0.002;
        if (baseRef.current) {
            baseRef.current.visible = visible;
            if (visible) baseRef.current.position.copy(env.anchorPos);
        }
        if (glowRef.current) {
            glowRef.current.visible = visible;
            if (visible) glowRef.current.position.copy(env.anchorPos);
        }
    });

    return (
        <group name="spatial-pulse-particles">
            <points
                ref={baseRef}
                geometry={particlesGeom}
                material={baseMat}
                renderOrder={-86}
                frustumCulled={false}
            />
            <points
                ref={glowRef}
                geometry={particlesGeom}
                material={glowMat}
                renderOrder={-85}
                frustumCulled={false}
            />
        </group>
    );
};

/** Lazy GPU mount/unmount wrapper: keeps GPU buffers & shaders only while pulse-particles is active or fading out. */
export const SpatialPulseParticles: React.FC<SpatialLazyEnvLayerProps> = props => {
    const [mounted, setMounted] = useState(props.active);
    useEffect(() => {
        if (props.active) setMounted(true);
    }, [props.active]);
    if (!mounted && !props.active) return null;
    return <PulseParticlesStage {...props} onIdle={() => setMounted(false)} />;
};
