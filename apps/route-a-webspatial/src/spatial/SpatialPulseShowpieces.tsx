import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import {
    GLSL_LYRIC_CORRIDOR_FN,
    MICRO_OLED_COMFORT_LIMITS,
    SPATIAL_ENV_RIPPLE_COUNT,
    pushSpatialWakeEmitter,
    type SpatialEnvSharedState,
    type SpatialLazyEnvLayerProps,
} from './spatialEnvTypes';

// src/spatial/SpatialPulseShowpieces.tsx
// 「深海迷航」(Particle Subnautica) — Tier 2 中尺度巡游深海生物奇观层 (8,600 点, maxAlive = 3, 4 池化 THREE.Points):
// - 0: regal-oarfish (皇带鱼 / 丝带海龙, 18m, 2,400 点) — 8 站三维曲线脊柱 Uniform (uPathPos/Right/Up[8]) + Anguilliform 行波摆动 + 背鳍次级波浪 + 猩红珊瑚冠羽；
// - 1: ghost-ray-pair (幽灵鳐 / 果冻鳐双飞编队, 6.5m 领航 + 4.2m 伴飞, 2,200 点) — 钻石胸翼 + 发光腹侧神经脉 + 暖琥珀眼后器官 + 鞭尾 + Rajiform 展向/弦向双波振翼与转弯滚转；
// - 2: rainbow-comb-jelly (虹彩栉水母与海月水母三联群, 2.2m..3.8m, 2,000 点) — 8 列纵向栉板纤毛虹彩行波（随中高频音频提亮）+ 非对称伞盖搏动 + 飘曳触手；
// - 3: biolum-sea-turtle (深海荧光棱皮海龟, 5.2m, 2,000 点) — 7 脊荧光马赛克棱皮背甲 + 水下 8 字划水前鳍（俯仰扭转 + 前后扫掠 + 上下扑翼 + 身体滑行涌动）；
// - 运行于 useFrame(..., -5)，每帧通过 pushSpatialWakeEmitter 向 SpatialBiolumWake 注入 1~2 个尾迹释放口（尾尖/翼尖/鳍尖）。

export const SHOWPIECE_TUNING = {
    seed: 20260912,
    /** 最大同时在场中尺度深海生物数 */
    maxAlive: 3,
    /** 激活后首个生物出现延迟 (s) 与后续随机间隔 (s) */
    firstSpawnDelay: 1.0,
    spawnDelay: [5, 13] as const,
    /** 默认出生距离 / 越过锚点后的消隐距离 (m) */
    spawnDist: [30, 56] as const,
    despawnDist: [44, 68] as const,
    /** 巡航游动速度 (m/s) */
    speed: [1.35, 2.85] as const,
    /** 贴近观察者掠过偏移距离 (m) */
    sideOffset: [5.5, 19.0] as const,
    /** 路径 C1 连续侧向缓弯幅度 (m) */
    bendAmp: [3.2, 9.5] as const,
    /** 生物发光淡入 / 游远淡出时长 (s) */
    fadeIn: 4.6,
    fadeOut: 5.4,
    /** 近眼保护淡出 (m) 与正前方歌词视锥净空强度 */
    nearFade: [0.65, 2.1] as const,
    corridorStrength: 0.76,
    /** 低频与中高频音频平滑响应增益 */
    audioDamp: 1.8,
    audioGain: 0.22,
    /** 远景清晰度校准（保持深海远景生物发光清透无黑压暗） */
    distDim: [16.0, 68.0] as const,
    distAlphaMin: 0.80,
    distSizeMin: 1.38,
    farTint: [0.30, 0.72, 0.88] as const,
    farTintMix: 0.20,
    distDarken: 0.90,
    /** Micro-OLED 舒适全局强度与色彩/透明度上限 */
    intensity: 0.84,
    colorCap: 0.72,
    alphaCap: 0.62,
    /** 4 类中尺度深海生物配置 */
    types: [
        {
            name: 'regal-oarfish',
            scale: [0.88, 1.18] as const,
            spawnDist: [30, 52] as const,
            sideOffset: [6.0, 18.0] as const,
            speed: [1.85, 2.85] as const,
            alpha: 0.82,
            size: 0.088,
            maxPx: 44,
            soft: 1.42,
            core: 0.62,
        },
        {
            name: 'ghost-ray-pair',
            scale: [0.85, 1.18] as const,
            spawnDist: [28, 50] as const,
            sideOffset: [5.5, 17.5] as const,
            speed: [1.45, 2.35] as const,
            alpha: 0.78,
            size: 0.094,
            maxPx: 48,
            soft: 1.48,
            core: 0.46,
        },
        {
            name: 'rainbow-comb-jelly',
            scale: [0.85, 1.22] as const,
            spawnDist: [24, 46] as const,
            sideOffset: [5.5, 17.0] as const,
            speed: [0.95, 1.65] as const,
            alpha: 0.76,
            size: 0.086,
            maxPx: 42,
            soft: 1.45,
            core: 0.42,
        },
        {
            name: 'biolum-sea-turtle',
            scale: [0.88, 1.16] as const,
            spawnDist: [26, 48] as const,
            sideOffset: [5.5, 18.0] as const,
            speed: [1.35, 2.25] as const,
            alpha: 0.82,
            size: 0.084,
            maxPx: 40,
            soft: 1.40,
            core: 0.56,
        },
    ] as const,
    /** 各生物点数预算（2400 + 2200 + 2000 + 2000 = 8,600） */
    points: {
        oarfish: 2400,
        ghostRay: 2200,
        combJelly: 2000,
        seaTurtle: 2000,
    },
    /** 深海生物发光色板 [主生物荧光A, 次级脉络/鳍膜B, 暖核/冠羽高亮C] */
    palettes: [
        ['#2ca6c4', '#4d6fd4', '#e05a6d'], // 皇带鱼：银青躯干 + 幽蓝侧线 + 猩红冠羽
        ['#28b8c8', '#7858d6', '#e88a4c'], // 幽灵鳐：幽灵青 + 紫罗兰脉 + 暖琥珀眼斑
        ['#32c2b4', '#6b5ed4', '#d876a8'], // 栉水母：海月青 + 深海紫 + 虹彩粉
        ['#26b498', '#3a86c8', '#d8b454'], // 棱皮龟：翡翠青 + 沧澜蓝 + 暖金背脊
    ] as const,
    themeMix: MICRO_OLED_COMFORT_LIMITS.themeMixWeight * 0.45,
} as const;

const TYPE_COUNT = SHOWPIECE_TUNING.types.length;
const TYPE_OARFISH = 0;
const TYPE_GHOST_RAY = 1;
const TYPE_COMB_JELLY = 2;
const TYPE_SEA_TURTLE = 3;
const PATH_STATIONS = 8;

const _hslTmp = { h: 0, s: 0, l: 0 };

// ============================================================================
// Geometry Builders (Static Seeded Buffers, Zero Per-Frame CPU Vertex Work)
// ============================================================================

const makeRng = (seed: number) => {
    let s = seed >>> 0;
    return (): number => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
};

const gauss = (rnd: () => number): number => {
    const u1 = Math.max(1e-6, rnd());
    const u2 = rnd();
    const g = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(Math.PI * 2.0 * u2);
    return Math.max(-2.6, Math.min(2.6, g));
};

class GeoBuilder {
    pos: number[] = [];
    a: number[] = [];

    add(
        x: number,
        y: number,
        z: number,
        sizeMul: number,
        mix: number,
        phase: number,
        role: number,
    ): void {
        this.pos.push(x, y, z);
        this.a.push(sizeMul, mix, phase, role);
    }

    build(boundRadius = 32): THREE.BufferGeometry {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
        g.setAttribute('aA', new THREE.Float32BufferAttribute(this.a, 4));
        g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), boundRadius);
        return g;
    }
}

/**
 * 0. 皇带鱼 / 丝带海龙 (Regal Oarfish, 18m, 2,400 点):
 *    - position.x = s in [0, 1]（0 = 吻端，1 = 鞭状尾尖）
 *    - position.y = 背腹向偏移 (m)，position.z = 侧向半厚 (m)
 *    - role = 0.0: 银青扁带状躯干 + 发光侧线光点 + 双眼
 *    - role = 1.0: 通体起伏的猩红珊瑚背鳍膜
 *    - role = 2.0: 头部飘逸的 5 缕猩红珊瑚冠羽丝带
 */
const buildRegalOarfish = (rnd: () => number): THREE.BufferGeometry => {
    const b = new GeoBuilder();
    const total = SHOWPIECE_TUNING.points.oarfish;
    const crestCount = 360;
    const dorsalCount = 760;
    const bodyCount = total - crestCount - dorsalCount; // 1,280

    // 1) Silver-cyan ribbon body + glowing lateral line + eyes (role = 0.0)
    // Two bright eyes near snout
    b.add(0.022, 0.14, 0.16, 2.35, 0.0, 0.1, 0.0);
    b.add(0.022, 0.14, -0.16, 2.35, 0.0, 0.6, 0.0);

    const lateralLineCount = 240;
    for (let i = 0; i < lateralLineCount; i += 1) {
        const s = 0.03 + (i / lateralLineCount) * 0.94;
        const side = i & 1 ? 1 : -1;
        const width = (0.16 * Math.sin(Math.pow(s, 0.45) * Math.PI) + 0.025) * (1 - s * 0.72);
        b.add(s, 0.02 + gauss(rnd) * 0.018, side * width, 1.38 + rnd() * 0.36, s, rnd(), 0.0);
    }

    const skinCount = bodyCount - lateralLineCount - 2;
    for (let i = 0; i < skinCount; i += 1) {
        const s = Math.pow(rnd(), 0.92) * 0.995;
        // Ribbon height profile: streamlined head, tall mid-anterior ribbon, long tapering whip tail
        const headEnv = Math.min(1, s / 0.055);
        const tailEnv = Math.pow(Math.max(0.02, 1 - s), 0.78);
        const halfH = (0.48 * headEnv * tailEnv + 0.022);
        const halfW = (0.15 * headEnv * tailEnv + 0.015);
        const uY = rnd() * 2 - 1;
        const side = rnd() < 0.5 ? 1 : -1;
        const edgeThick = Math.sqrt(Math.max(0.05, 1 - uY * uY));
        const y = uY * halfH;
        const z = side * halfW * edgeThick * (0.72 + 0.28 * rnd());
        const sizeMul = (0.78 + rnd() * 0.56) * (0.55 + 0.45 * tailEnv);
        b.add(s, y, z, sizeMul, s, rnd(), 0.0);
    }

    // 2) Full-length undulating crimson-coral dorsal fin membrane (role = 1.0)
    for (let i = 0; i < dorsalCount; i += 1) {
        const s = 0.025 + ((i + rnd() * 0.75) / dorsalCount) * 0.935;
        const headEnv = Math.min(1, s / 0.055);
        const tailEnv = Math.pow(Math.max(0.02, 1 - s), 0.78);
        const dorsalBaseY = 0.46 * headEnv * tailEnv + 0.02;
        const finHeight = (0.52 * Math.sin(Math.pow(s, 0.55) * Math.PI) + 0.09) * (1 - s * 0.45);
        const hFrac = Math.pow(rnd(), 0.72);
        const y = dorsalBaseY + hFrac * finHeight;
        const z = gauss(rnd) * 0.028;
        const sizeMul = (0.85 + rnd() * 0.65) * (1.0 - 0.25 * hFrac);
        b.add(s, y, z, sizeMul, hFrac, rnd(), 1.0);
    }

    // 3) Flowing crimson-coral crown crest filaments on the head (role = 2.0)
    const plumeCount = 5;
    for (let i = 0; i < crestCount; i += 1) {
        const plume = i % plumeCount;
        const t = (Math.floor(i / plumeCount) + rnd() * 0.8) / (crestCount / plumeCount);
        const rootS = 0.014 + plume * 0.008;
        // Sweep backward along s and arch gracefully upward
        const s = Math.min(0.28, rootS + t * (0.10 + plume * 0.028));
        const archH = (0.48 + plume * 0.14) + Math.sin(t * Math.PI * 0.82) * (1.25 + plume * 0.24) + t * 0.45;
        const spreadZ = ((plume - 2) * 0.065) * (0.4 + t * 1.4) + gauss(rnd) * 0.03;
        const sizeMul = (1.15 - 0.45 * t) * (0.85 + rnd() * 0.45);
        b.add(s, archH, spreadZ, sizeMul, t, plume / plumeCount + rnd() * 0.18, 2.0);
    }

    return b.build(24);
};

/**
 * 1. 幽灵鳐 / 果冻鳐双飞编队 (Ghost Ray Pair, 6.5m 领航 + 4.2m 伴飞, 2,200 点):
 *    - 领航鳐 (role 0..3, 1,300 点) 位于 (0, 0, 0)，翼展 6.5m (halfSpan = 3.25m)
 *    - 伴飞鳐 (role 4..7, 900 点) 位于 (+3.6, -1.35, -3.4)，翼展 4.2m (halfSpan = 2.10m)
 *    - baseRole: 0 = 半透明钻石翼膜 | 1 = 发光青紫腹侧神经脉 | 2 = 暖红琥珀眼后器官 | 3 = 飘曳鞭尾
 */
const buildGhostRayPair = (rnd: () => number): THREE.BufferGeometry => {
    const b = new GeoBuilder();

    const addRay = (
        count: number,
        ox: number,
        oy: number,
        oz: number,
        halfSpan: number,
        roleOffset: number,
    ) => {
        const bodyLen = halfSpan * 0.88;
        const veinCount = Math.floor(count * 0.26);
        const organCount = Math.floor(count * 0.08);
        const tailCount = Math.floor(count * 0.14);
        const mantleCount = count - veinCount - organCount - tailCount;

        // Diamond pectoral wing outline z bounds for given normalized span u = |x| / halfSpan
        const wingZRange = (u: number): [number, number] => {
            // Swept-back manta/ghost-ray leading & trailing edges
            const zLead = bodyLen * (0.58 - 0.72 * Math.pow(u, 0.85));
            const zTrail = bodyLen * (-0.52 - 0.18 * u + 0.34 * Math.pow(u, 1.45));
            return [zTrail, zLead];
        };

        // 1) Translucent diamond pectoral wing mantle (baseRole = 0)
        for (let i = 0; i < mantleCount; i += 1) {
            const side = rnd() < 0.5 ? 1 : -1;
            const u = Math.pow(rnd(), 0.76); // [0..1] spanwise
            const x = side * u * halfSpan;
            const [zMin, zMax] = wingZRange(u);
            const chordT = rnd();
            const z = zMin + chordT * (zMax - zMin);
            const thickness = (0.24 * (1 - u * 0.82) * Math.sin(chordT * Math.PI) + 0.025);
            const y = gauss(rnd) * thickness * 0.55;
            const edgeGlow = Math.abs(chordT - 0.5) * 1.6 > 0.65 ? 1.18 : 0.88;
            b.add(ox + x, oy + y, oz + z, (0.85 + rnd() * 0.65) * edgeGlow, u, rnd(), roleOffset + 0.0);
        }

        // 2) Glowing cyan/violet branching ventral nerve veins (baseRole = 1)
        const branchCount = 6;
        for (let i = 0; i < veinCount; i += 1) {
            const side = i & 1 ? 1 : -1;
            const br = Math.floor(i / 2) % branchCount;
            const t = (Math.floor(i / (2 * branchCount)) + rnd() * 0.8) / (veinCount / (2 * branchCount));
            const u = 0.06 + t * 0.86;
            const [zMin, zMax] = wingZRange(u);
            const brFrac = (br + 0.5) / branchCount;
            const z = zMin + (0.14 + brFrac * 0.72) * (zMax - zMin) + Math.sin(t * 7.0 + br) * 0.06 * halfSpan;
            const x = side * u * halfSpan;
            const y = -0.05 * (1 - u * 0.7) + gauss(rnd) * 0.02;
            b.add(ox + x, oy + y, oz + z, 1.05 + rnd() * 0.42, t, rnd(), roleOffset + 1.0);
        }

        // 3) Subtle warm crimson-amber post-orbital organs & gill slits (baseRole = 2)
        for (let i = 0; i < organCount; i += 1) {
            const side = i & 1 ? 1 : -1;
            const isEye = i < organCount * 0.35;
            const x = side * (isEye ? 0.16 : 0.12 + rnd() * 0.12) * halfSpan + gauss(rnd) * 0.03 * halfSpan;
            const z = (isEye ? 0.32 : 0.10 - rnd() * 0.24) * bodyLen + gauss(rnd) * 0.03 * bodyLen;
            const y = (isEye ? 0.09 : -0.04) * halfSpan * 0.35 + gauss(rnd) * 0.02;
            b.add(ox + x, oy + y, oz + z, isEye ? 1.55 + rnd() * 0.4 : 1.05 + rnd() * 0.35, isEye ? 0.0 : 0.6, rnd(), roleOffset + 2.0);
        }

        // 4) Long trailing whip tail (baseRole = 3)
        const tailLen = halfSpan * 1.48;
        for (let i = 0; i < tailCount; i += 1) {
            const t = (i + rnd() * 0.7) / tailCount;
            const z = -bodyLen * 0.50 - t * tailLen;
            const r = (1 - t * 0.82) * 0.055 * halfSpan;
            const a = rnd() * Math.PI * 2;
            b.add(
                ox + Math.cos(a) * r,
                oy + Math.sin(a) * r,
                oz + z,
                (1.12 - 0.58 * t) * (0.85 + rnd() * 0.35),
                t,
                rnd(),
                roleOffset + 3.0,
            );
        }
    };

    const total = SHOWPIECE_TUNING.points.ghostRay;
    const leadPts = Math.floor(total * 0.59); // 1,298 pts
    const compPts = total - leadPts;          // 902 pts
    addRay(leadPts, 0, 0, 0, 3.25, 0.0);
    addRay(compPts, 3.6, -1.35, -3.4, 2.10, 4.0);

    return b.build(16);
};

/**
 * 2. 虹彩栉水母与海月水母三联群 (Rainbow Comb Jelly Trio, 2.2m..3.8m, 2,000 点):
 *    - Member 0 (role 0..2, 920 点): 主虹彩栉水母 (3.8m ovoid ctenophore) at (0, 0.3, 0)
 *    - Member 1 (role 4..6, 620 点): 伞状海月水母 (2.8m scalloped moon jelly) at (-3.2, -1.1, -1.8)
 *    - Member 2 (role 8..10, 460 点): 小型虹彩栉水母 (2.2m ovoid ctenophore) at (+2.8, +1.5, -2.2)
 *    - baseRole: 0 = 半透明伞盖/卵体 | 1 = 飘曳发光触手与口腕 | 2 = 8 列纵向虹彩栉板纤毛（或海月马蹄形发光性腺）
 */
const buildRainbowCombJellyTrio = (rnd: () => number): THREE.BufferGeometry => {
    const b = new GeoBuilder();
    const TAU = Math.PI * 2;

    const addCombJelly = (
        count: number,
        ox: number,
        oy: number,
        oz: number,
        height: number,
        roleOffset: number,
    ) => {
        const combCount = Math.floor(count * 0.38);
        const tentacleCount = Math.floor(count * 0.24);
        const bodyCount = count - combCount - tentacleCount;
        const radX = height * 0.34;
        const halfH = height * 0.5;

        // 1) Translucent ovoid body (baseRole = 0)
        for (let i = 0; i < bodyCount; i += 1) {
            const v = rnd() * Math.PI; // 0 apex .. PI oral
            const u = rnd() * TAU;
            const lobe = 1.0 + 0.08 * Math.cos(u * 8.0);
            const r = Math.sin(v) * radX * lobe * (0.86 + 0.14 * rnd());
            const y = Math.cos(v) * halfH;
            b.add(ox + Math.cos(u) * r, oy + y, oz + Math.sin(u) * r, 0.85 + rnd() * 0.60, v / Math.PI, rnd(), roleOffset + 0.0);
        }

        // 2) 8 longitudinal cilia comb-rows (baseRole = 2) -> rainbow iridescence in vertex shader!
        for (let i = 0; i < combCount; i += 1) {
            const row = i % 8;
            const t = (Math.floor(i / 8) + rnd() * 0.65) / (combCount / 8); // 0..1 apex to mouth
            const v = 0.12 + t * (Math.PI - 0.24);
            const u = (row / 8) * TAU + gauss(rnd) * 0.025;
            const r = Math.sin(v) * radX * 1.07;
            const y = Math.cos(v) * halfH;
            b.add(ox + Math.cos(u) * r, oy + y, oz + Math.sin(u) * r, 1.25 + rnd() * 0.35, t, row / 8, roleOffset + 2.0);
        }

        // 3) Trailing oral arms & gossamer tentacles (baseRole = 1)
        const strandCount = 6;
        for (let i = 0; i < tentacleCount; i += 1) {
            const st = i % strandCount;
            const t = (Math.floor(i / strandCount) + rnd() * 0.75) / (tentacleCount / strandCount);
            const u = (st / strandCount) * TAU + 0.3;
            const r0 = radX * 0.32 * (1 + t * 0.6);
            const y = -halfH * 0.85 - t * height * 1.15;
            b.add(
                ox + Math.cos(u) * r0 + gauss(rnd) * 0.05,
                oy + y,
                oz + Math.sin(u) * r0 + gauss(rnd) * 0.05,
                (1.05 - 0.55 * t) * (0.85 + rnd() * 0.35),
                t,
                st / strandCount + rnd() * 0.12,
                roleOffset + 1.0,
            );
        }
    };

    const addMoonJelly = (
        count: number,
        ox: number,
        oy: number,
        oz: number,
        diam: number,
        roleOffset: number,
    ) => {
        const gonadCount = Math.floor(count * 0.28);
        const tentacleCount = Math.floor(count * 0.32);
        const bellCount = count - gonadCount - tentacleCount;
        const R = diam * 0.5;

        // 1) Scalloped translucent umbrella dome (baseRole = 0)
        for (let i = 0; i < bellCount; i += 1) {
            const u = rnd() * TAU;
            const rho = Math.pow(rnd(), 0.55);
            const scallop = 1.0 + 0.07 * Math.sin(u * 8.0) * rho;
            const r = rho * R * scallop;
            const domeY = Math.sqrt(Math.max(0.02, 1.0 - rho * rho * 0.88)) * R * 0.58 - R * 0.12;
            b.add(ox + Math.cos(u) * r, oy + domeY + gauss(rnd) * 0.03, oz + Math.sin(u) * r, 0.90 + rnd() * 0.55, rho, rnd(), roleOffset + 0.0);
        }

        // 2) 4 glowing horseshoe gonads + bell rim iridescence (baseRole = 2)
        for (let i = 0; i < gonadCount; i += 1) {
            if (i < gonadCount * 0.55) {
                const lobe = i % 4;
                const baseA = (lobe / 4) * TAU;
                const arc = (rnd() - 0.5) * 1.05;
                const r = R * 0.36 + Math.cos(arc * 2.2) * R * 0.10;
                const a = baseA + arc * 0.55;
                b.add(ox + Math.cos(a) * r, oy + R * 0.18 + gauss(rnd) * 0.025, oz + Math.sin(a) * r, 1.28 + rnd() * 0.35, lobe * 0.25 + rnd() * 0.2, rnd(), roleOffset + 2.0);
            } else {
                const u = rnd() * TAU;
                const r = R * (0.96 + 0.06 * Math.sin(u * 8.0));
                b.add(ox + Math.cos(u) * r, oy - R * 0.06 + gauss(rnd) * 0.02, oz + Math.sin(u) * r, 1.10 + rnd() * 0.3, u / TAU, rnd(), roleOffset + 2.0);
            }
        }

        // 3) Frilly oral arms & marginal tentacles (baseRole = 1)
        const strandCount = 12;
        for (let i = 0; i < tentacleCount; i += 1) {
            const st = i % strandCount;
            const t = (Math.floor(i / strandCount) + rnd() * 0.8) / (tentacleCount / strandCount);
            const isOral = st < 4;
            const u = isOral ? (st / 4) * TAU + 0.4 : ((st - 4) / 8) * TAU;
            const r = isOral ? R * 0.22 * (1 + t * 0.5) : R * 0.92;
            const y = -R * 0.08 - t * diam * (isOral ? 1.18 : 0.92);
            b.add(ox + Math.cos(u) * r, oy + y, oz + Math.sin(u) * r, (1.0 - 0.48 * t) * (0.8 + rnd() * 0.4), t, st / strandCount, roleOffset + 1.0);
        }
    };

    addCombJelly(920, 0.0, 0.3, 0.0, 3.8, 0.0);
    addMoonJelly(620, -3.2, -1.1, -1.8, 2.8, 4.0);
    addCombJelly(460, 2.8, 1.5, -2.2, 2.2, 8.0);

    return b.build(14);
};

/**
 * 3. 深海荧光棱皮海龟 (Bioluminescent Leatherback Sea Turtle, 5.2m 翼展, 2,000 点):
 *    - 朝向 +Z
 *    - role = 0.0: 7 脊荧光马赛克棱皮背甲 (length ~ 3.2m, width ~ 2.1m, 920 点)
 *    - role = 1.0: 龟首（含暖金双眼）、颈部、尾尖与后舵鳍 (340 点)
 *    - role = 2.0: 宽大水翼前鳍（左右对称铰接于肩部 (±0.88, -0.08, +0.95)，翼展 5.2m, 740 点）
 */
const buildBiolumSeaTurtle = (rnd: () => number): THREE.BufferGeometry => {
    const b = new GeoBuilder();
    const total = SHOWPIECE_TUNING.points.seaTurtle;
    const carapaceCount = 920;
    const headRearCount = 340;
    const flipperCount = total - carapaceCount - headRearCount; // 740

    // 1) 7-Ridged Glowing Mosaic Leathery Carapace (role = 0.0)
    const ridgePts = 420;
    for (let i = 0; i < ridgePts; i += 1) {
        const ridgeIdx = (i % 7) - 3; // -3, -2, -1, 0, +1, +2, +3
        const t = (Math.floor(i / 7) + rnd() * 0.7) / (ridgePts / 7); // 0 front .. 1 tapered rear
        const z = 1.48 - t * 3.15;
        // Teardrop carapace width envelope
        const widthEnv = Math.sin(Math.pow(t, 0.62) * Math.PI) * 1.05;
        const latNorm = ridgeIdx / 3.0; // -1 .. +1
        const x = latNorm * widthEnv;
        const domeY = Math.sqrt(Math.max(0.04, 1.0 - latNorm * latNorm * 0.88)) * (0.58 * Math.sin(Math.pow(t, 0.72) * Math.PI) + 0.06);
        const ridgeLift = 0.075 * (1 - Math.abs(latNorm) * 0.25);
        b.add(x, domeY + ridgeLift, z, 1.28 + rnd() * 0.34, Math.abs(latNorm), rnd(), 0.0);
    }

    const mosaicPts = carapaceCount - ridgePts;
    for (let i = 0; i < mosaicPts; i += 1) {
        const t = Math.pow(rnd(), 0.92);
        const z = 1.44 - t * 3.08;
        const widthEnv = Math.sin(Math.pow(t, 0.62) * Math.PI) * 1.05;
        const latNorm = rnd() * 2 - 1;
        const x = latNorm * widthEnv;
        const domeY = Math.sqrt(Math.max(0.02, 1.0 - latNorm * latNorm * 0.90)) * (0.56 * Math.sin(Math.pow(t, 0.72) * Math.PI) + 0.05);
        // Subtle plastron (belly) points (~22%) for 3D underwater silhouette from below
        const isBelly = rnd() < 0.22;
        const y = isBelly ? -0.18 * (1 - latNorm * latNorm * 0.7) : domeY;
        b.add(x, y, z, 0.82 + rnd() * 0.52, t, rnd(), 0.0);
    }

    // 2) Sculpted head, eyes, neck, rear steering flippers & tail (role = 1.0)
    // Warm glowing eyes
    b.add(0.24, 0.14, 1.98, 2.25, 0.0, 0.15, 1.0);
    b.add(-0.24, 0.14, 1.98, 2.25, 0.0, 0.65, 1.0);

    const headPts = 140;
    for (let i = 0; i < headPts; i += 1) {
        const u = rnd() * Math.PI * 2;
        const v = Math.acos(2 * rnd() - 1);
        const r = Math.pow(rnd(), 0.45);
        const x = Math.sin(v) * Math.cos(u) * 0.28 * r;
        const y = Math.cos(v) * 0.20 * r + 0.06;
        const z = 1.82 + Math.sin(v) * Math.sin(u) * 0.44 * r;
        b.add(x, y, z, 0.90 + rnd() * 0.45, 0.15, rnd(), 1.0);
    }

    const rearPts = headRearCount - headPts - 2;
    for (let i = 0; i < rearPts; i += 1) {
        const side = i & 1 ? 1 : -1;
        const u = rnd(); // span
        const v = rnd(); // chord
        const x = side * (0.28 + u * 0.74);
        const z = -1.38 - u * 0.68 - (v - 0.5) * 0.38 * (1 - u * 0.45);
        const y = -0.06 - u * 0.06 + gauss(rnd) * 0.025;
        b.add(x, y, z, 0.86 + rnd() * 0.42, 0.75, rnd(), 1.0);
    }

    // 3) Wide Front Hydrofoil Flippers (wingspan ~ 5.2m, hinged at x = ±0.88, y = -0.08, z = +0.95, role = 2.0)
    for (let i = 0; i < flipperCount; i += 1) {
        const side = i & 1 ? 1 : -1;
        const u = Math.pow(rnd(), 0.78); // 0 shoulder .. 1 wingtip
        const span = 1.78; // 0.88 + 1.78 = 2.66m half-span -> 5.32m total wingspan
        const x = side * (0.84 + u * span);
        // Swept-back hydrofoil chord profile (broad near mid-wing, sleek tapered tip)
        const chord = 0.68 * Math.sin(Math.pow(u, 0.58) * Math.PI * 0.92 + 0.15) * (1 - u * 0.45) + 0.08;
        const sweepZ = 0.98 - Math.pow(u, 1.15) * 1.28;
        const cT = rnd() - 0.5;
        const z = sweepZ + cT * chord;
        const thickness = 0.075 * (1 - u * 0.72) * (1 - Math.abs(cT) * 1.4);
        const y = -0.08 + gauss(rnd) * Math.max(0.012, thickness);
        // Leading edge bioluminescent highlight
        const isEdge = cT > 0.35;
        b.add(x, y, z, isEdge ? 1.24 + rnd() * 0.32 : 0.86 + rnd() * 0.44, u, rnd(), 2.0);
    }

    return b.build(12);
};

// ============================================================================
// Shaders: 8-Station Oarfish Spine + Rajiform Rays + Rainbow Cilia Jellies + Figure-8 Sea Turtle
// ============================================================================

const SHOWPIECE_VERT = /* glsl */ `
#define RIPPLE_COUNT ${SPATIAL_ENV_RIPPLE_COUNT}
#define PATH_STATIONS ${PATH_STATIONS}

attribute vec4 aA; // x: sizeMul, y: colorMix, z: phase, w: role

uniform int uType;
uniform float uTime;       // per-creature age (s)
uniform float uCiliaPhase; // monotonic CPU-integrated cilia phase (zero audio-frequency phase jump)
uniform float uGlobalTime; // shared env.uTime for wave-packet age matching
uniform float uPhase0;
uniform float uScale;
uniform float uAlpha;      // fadeIn * fadeOut * weight * calmScale
uniform float uAssemble;   // 0..1 soft bioluminescent emergence
uniform float uBaseAlpha;
uniform float uSizeBase;
uniform float uMaxPx;
uniform float uCoreDefault;
uniform vec3 uColA;
uniform vec3 uColB;
uniform vec3 uColC;
uniform float uViewportH;
uniform float uAudio;
uniform float uTrebleMid;
uniform vec3 uAnchor;
uniform vec2 uNear;
uniform float uCorridor;
uniform vec4 uPartRippleSrc[RIPPLE_COUNT];
uniform vec4 uPartRippleShape[RIPPLE_COUNT];
// 8-station curved 3D path spine (anchor-relative) for Regal Oarfish
uniform vec3 uPathPos[PATH_STATIONS];
uniform vec3 uPathRight[PATH_STATIONS];
uniform vec3 uPathUp[PATH_STATIONS];

varying vec3 vColor;
varying float vAlpha;
varying float vCore;

${GLSL_LYRIC_CORRIDOR_FN}

float evalWaveShimmer(vec3 anchorRelDir) {
    float swell = 0.0;
    for (int i = 0; i < 6; i += 1) {
        vec4 src = uPartRippleSrc[i];
        vec4 shp = uPartRippleShape[i];
        float age = uGlobalTime - src.w;
        if (shp.x <= 0.001 || age < 0.0 || age > 4.5) continue;
        float r = distance(anchorRelDir, src.xyz) * 2.0;
        float dr = r - age * shp.y;
        float pkt = exp(-(dr * dr) / max(0.05, shp.z * shp.z)) * sin(dr * min(shp.w, 5.5));
        float env = smoothstep(0.0, 0.55, age) * (1.0 - smoothstep(2.7, 4.0, age)) * exp(-age * 0.45);
        swell += shp.x * pkt * env * exp(-r * 0.35);
    }
    return clamp(swell, -0.8, 0.8);
}

void cull() {
    gl_PointSize = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = vec3(0.0);
    vAlpha = 0.0;
    vCore = 0.0;
}

void main() {
    if (uAlpha <= 0.002) { cull(); return; }

    float sizeMul = aA.x;
    float cm = aA.y;
    float ph = aA.z;
    float role = aA.w;
    vec3 p = position;
    float bright = 1.0;
    vec3 col = mix(uColA, uColB, cm);
    float lifeA = 1.0;
    float coreW = uCoreDefault;

    if (uType == 0) {
        // ====================================================================
        // 0: Regal Oarfish (皇带鱼, 18m) — 8-Station Curved 3D Spine + Anguilliform Wave
        // ====================================================================
        float s = clamp(p.x, 0.0, 1.0);
        float fIdx = s * 7.0;
        int i0 = int(floor(fIdx));
        int i1 = min(i0 + 1, 7);
        int im1 = max(i0 - 1, 0);
        int ip2 = min(i1 + 1, 7);
        float frac = fIdx - float(i0);
        float frac2 = frac * frac;
        float frac3 = frac2 * frac;

        vec3 p0 = uPathPos[im1];
        vec3 p1 = uPathPos[i0];
        vec3 p2 = uPathPos[i1];
        vec3 p3 = uPathPos[ip2];
        vec3 spPos = 0.5 * (
            (2.0 * p1) +
            (-p0 + p2) * frac +
            (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * frac2 +
            (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * frac3
        );
        vec3 spRight = normalize(mix(uPathRight[i0], uPathRight[i1], frac) + vec3(1e-5, 0.0, 0.0));
        vec3 spUp = normalize(mix(uPathUp[i0], uPathUp[i1], frac) + vec3(0.0, 1e-5, 0.0));

        // Anguilliform travelling S-wave increasing cleanly from snout to whip tail
        float waveEnv = 0.10 + 0.90 * pow(max(s, 1e-5), 1.32);
        float angWave = sin(s * 14.5 - uTime * 4.2 + uPhase0) * 0.64 * waveEnv * uScale;
        float vertUndul = cos(s * 7.5 - uTime * 2.1 + uPhase0) * 0.14 * waveEnv * uScale;

        float localY = p.y * uScale + vertUndul;
        float localZ = p.z * uScale + angWave;

        if (role > 0.5 && role < 1.5) {
            // Undulating crimson-coral dorsal fin membrane with phase-lagged secondary wave
            float finRipple = sin(s * 22.0 - uTime * 6.4 + cm * 2.6 + uPhase0) * 0.24 * (0.3 + 0.7 * cm) * uScale;
            localZ += finRipple;
            col = mix(uColC, vec3(0.94, 0.42, 0.48), 0.38 + 0.28 * cm);
            bright = 0.88 + 0.26 * sin(s * 18.0 - uTime * 5.2);
            lifeA = 0.74 + 0.20 * (1.0 - cm);
            coreW = 0.44;
        } else if (role > 1.5) {
            // Flowing crimson-coral crown crest filaments trailing in the slipstream
            float crestFlutter = sin(cm * 6.5 - uTime * 4.8 + ph * 6.2831853) * 0.28 * cm * uScale;
            localZ += crestFlutter;
            localY += cos(cm * 5.0 - uTime * 3.6 + ph * 6.2831853) * 0.14 * cm * uScale;
            col = mix(uColC, vec3(0.96, 0.36, 0.42), 0.55);
            bright = 1.05 + 0.20 * sin(uTime * 3.2 - cm * 4.0);
            lifeA = 0.88 * (1.0 - 0.35 * cm);
            coreW = 0.58;
        } else {
            // Silver-cyan ribbon body + glowing lateral line
            float pulseRun = 0.5 + 0.5 * sin(s * 12.0 - uTime * 3.6 + uPhase0);
            col = mix(uColA, mix(uColB, vec3(0.76, 0.92, 0.98), 0.45), 0.25 + 0.45 * pulseRun);
            if (sizeMul > 2.0) {
                col = vec3(0.96, 0.86, 0.48); // glowing golden eye
                bright = 1.24;
            } else {
                bright = 0.86 + 0.28 * pulseRun;
            }
            lifeA = 0.84 * (1.0 - 0.18 * s);
            coreW = 0.62;
        }

        // Mesh sits at anchor origin with identity rotation/scale for Oarfish
        p = spPos + spRight * localZ + spUp * localY;
    } else if (uType == 1) {
        // ====================================================================
        // 1: Ghost Ray Pair (幽灵鳐 / 果冻鳐双飞编队) — Rajiform Spanwise & Chordwise Wing Wave
        // ====================================================================
        bool isCompanion = role >= 3.5;
        float baseRole = isCompanion ? (role - 4.0) : role;
        vec3 rayCenter = isCompanion ? vec3(3.6, -1.35, -3.4) : vec3(0.0);
        float halfSpan = isCompanion ? 2.10 : 3.25;
        float rayPhase = uPhase0 + (isCompanion ? 1.85 : 0.0);

        vec3 lp = p - rayCenter;
        float absX = abs(lp.x);
        float spanNorm = clamp(absX / max(halfSpan, 0.1), 0.0, 1.0);

        if (baseRole < 2.5) {
            // Authentic Rajiform wing wave: Δy(x, z, t) = |x|^1.32 * sin(ωt - kz*z - kx*|x|)
            float flapAmp = pow(max(spanNorm, 1e-5), 1.32) * (halfSpan * 0.34);
            float waveArg = uTime * 2.15 + rayPhase - lp.z * 0.56 - absX * 0.42;
            float dy = flapAmp * sin(waveArg);
            float dxCurl = -sign(lp.x) * abs(dy) * 0.13;
            lp.y += dy;
            lp.x += dxCurl;
            // Gentle body heave counter-phase to downstroke
            lp.y += -0.10 * sin(uTime * 2.15 + rayPhase);
        } else {
            // Whip tail undulating smoothly behind body
            float tailWaveX = sin(cm * 7.2 - uTime * 3.4 + rayPhase) * (0.36 * pow(max(cm, 1e-5), 1.3));
            float tailWaveY = cos(cm * 5.4 - uTime * 2.6 + rayPhase) * (0.22 * pow(max(cm, 1e-5), 1.2));
            lp.x += tailWaveX;
            lp.y += tailWaveY;
        }
        p = rayCenter + lp;

        if (baseRole < 0.5) {
            // Translucent cyan/violet ghost-ray mantle
            col = mix(uColA, uColB, 0.28 + 0.52 * cm);
            bright = 0.78 + 0.22 * sin(uTime * 1.8 - cm * 3.5 + rayPhase);
            lifeA = 0.62 + 0.24 * (1.0 - cm * 0.55);
            coreW = 0.34;
        } else if (baseRole < 1.5) {
            // Glowing cyan/violet ventral nerve veins
            float nervePulse = 0.5 + 0.5 * sin(cm * 10.0 - uTime * 4.2 + rayPhase);
            col = mix(vec3(0.36, 0.94, 0.96), uColB, 0.35 * (1.0 - nervePulse));
            bright = 0.96 + 0.30 * nervePulse;
            lifeA = 0.88;
            coreW = 0.66;
        } else if (baseRole < 2.5) {
            // Subtle warm crimson-amber post-orbital organs
            col = mix(uColC, vec3(0.96, 0.54, 0.32), 0.45);
            bright = 1.12;
            lifeA = 0.90;
            coreW = 0.64;
        } else {
            // Whip tail
            col = mix(uColA, uColB, cm);
            bright = 0.82;
            lifeA = 0.76 * (1.0 - 0.48 * cm);
            coreW = 0.48;
        }
    } else if (uType == 2) {
        // ====================================================================
        // 2: Rainbow Comb Jelly & Moon Jelly Trio (虹彩栉水母与海月水母群)
        // ====================================================================
        float memberIdx = floor(role / 4.0);
        float baseRole = role - memberIdx * 4.0;
        vec3 mCenter = memberIdx < 0.5
            ? vec3(0.0, 0.3, 0.0)
            : (memberIdx < 1.5 ? vec3(-3.2, -1.1, -1.8) : vec3(2.8, 1.5, -2.2));
        float mPhase = uPhase0 + memberIdx * 2.15;

        vec3 lp = p - mCenter;
        // Asymmetric bell pulsing (sharp propulsion contraction, graceful recovery)
        float pCycle = uTime * 1.45 + mPhase;
        float pulse = sin(pCycle) + 0.28 * sin(pCycle * 2.0 - 0.65);

        if (baseRole < 0.5 || baseRole > 1.5) {
            float radScale = 1.0 - 0.14 * pulse * (0.45 + 0.55 * cm);
            lp.xz *= radScale;
            lp.y *= 1.0 + 0.09 * pulse;
        } else {
            // Undulating trailing tentacles
            float lag = cm * 4.6;
            lp.x += sin(uTime * 1.75 - lag + ph * 6.2831853) * (0.34 * pow(max(cm, 1e-5), 1.15));
            lp.z += cos(uTime * 1.55 - lag + ph * 6.2831853) * (0.34 * pow(max(cm, 1e-5), 1.15));
        }
        // Upward propulsion bob synced to contraction
        lp.y += 0.24 * sin(pCycle - 0.85);
        p = mCenter + lp;

        if (baseRole > 1.5) {
            // 8 longitudinal cilia comb-rows: travelling rainbow iridescence driven by monotonic uCiliaPhase
            float ciliaWave = cm * 14.0 - uCiliaPhase + ph * 6.2831853;
            vec3 rainbow = 0.5 + 0.5 * cos(ciliaWave - vec3(0.0, 2.094, 4.188));
            // Softly clamp & blend so iridescence stays velvety and eye-safe (<= 0.72)
            col = min(mix(rainbow, vec3(0.45, 0.88, 0.95), 0.18) * (0.76 + 0.24 * uTrebleMid), vec3(0.72));
            bright = 1.02 + 0.26 * uTrebleMid;
            lifeA = 0.90;
            coreW = 0.66;
        } else if (baseRole < 0.5) {
            // Translucent ovoid/umbrella bell
            col = mix(uColA, uColB, 0.35 + 0.40 * cm);
            bright = 0.76 + 0.18 * max(0.0, pulse);
            lifeA = 0.56 + 0.20 * (1.0 - cm * 0.5);
            coreW = 0.28;
        } else {
            // Trailing gossamer tentacles
            col = mix(uColB, uColC, 0.30 + 0.45 * cm);
            bright = 0.80;
            lifeA = 0.68 * (1.0 - 0.45 * cm);
            coreW = 0.38;
        }
    } else {
        // ====================================================================
        // 3: Bioluminescent Leatherback Sea Turtle (深海荧光棱皮海龟, 5.2m)
        //    Authentic Figure-8 Underwater Rowing Stroke
        // ====================================================================
        float stroke = uTime * 1.85 + uPhase0;
        float bodySurgeZ = 0.18 * sin(stroke - 1.05);
        float bodyHeaveY = 0.09 * cos(stroke - 0.4);

        if (role > 1.5) {
            // Wide front hydrofoil flippers executing figure-8 rowing stroke
            float side = p.x >= 0.0 ? 1.0 : -1.0;
            vec3 shoulder = vec3(side * 0.84, -0.08, 0.95);
            vec3 rel = p - shoulder;
            float spanFrac = clamp(abs(rel.x) / 1.82, 0.0, 1.0);

            // Progressive spanwise flex: vertical flap + fore-aft sweep + hydrofoil pitch twist
            float flapAng = 0.66 * sin(stroke - spanFrac * 0.45) * (0.45 + 0.55 * spanFrac);
            float sweepAng = 0.32 * cos(stroke - spanFrac * 0.35);
            float twistAng = 0.42 * cos(stroke - 0.35) * spanFrac;

            // 1) Hydrofoil pitch twist around span axis X
            float cTw = cos(twistAng), sTw = sin(twistAng);
            float ty = rel.y * cTw - rel.z * sTw;
            float tz = rel.y * sTw + rel.z * cTw;
            rel.y = ty;
            rel.z = tz;

            // 2) Vertical rowing flap around Z axis
            float cFl = cos(flapAng * side), sFl = sin(flapAng * side);
            float fx = rel.x * cFl - rel.y * sFl;
            float fy = rel.x * sFl + rel.y * cFl;
            rel.x = fx;
            rel.y = fy;

            // 3) Fore-aft figure-8 sweep around Y axis
            float cSw = cos(sweepAng * side), sSw = sin(sweepAng * side);
            float sx = rel.x * cSw + rel.z * sSw;
            float sz = -rel.x * sSw + rel.z * cSw;
            rel.x = sx;
            rel.z = sz;

            p = shoulder + rel;
            col = mix(uColA, uColB, 0.25 + 0.55 * cm);
            bright = 0.88 + 0.22 * sin(stroke - cm * 2.5);
            lifeA = 0.82;
            coreW = 0.54;
        } else if (role < 0.5) {
            // 7-ridged glowing mosaic carapace
            float ridgeGlow = sizeMul > 1.2 ? 1.0 : 0.0;
            col = mix(uColA, uColC, ridgeGlow * 0.58 + (1.0 - cm) * 0.18);
            bright = ridgeGlow > 0.5 ? (1.04 + 0.18 * sin(uTime * 2.2 - p.z * 1.4)) : 0.78;
            lifeA = ridgeGlow > 0.5 ? 0.90 : 0.66;
            coreW = ridgeGlow > 0.5 ? 0.64 : 0.40;
        } else {
            // Head, eyes, rear steering flippers
            if (p.z < -1.0) {
                p.y += 0.08 * sin(stroke + 1.2) * clamp((-1.0 - p.z), 0.0, 1.0);
            }
            col = sizeMul > 2.0 ? vec3(0.96, 0.84, 0.44) : mix(uColB, uColA, 0.55);
            bright = sizeMul > 2.0 ? 1.22 : 0.86;
            lifeA = 0.84;
            coreW = 0.58;
        }
        p.z += bodySurgeZ;
        p.y += bodyHeaveY;
    }

    // Soft bioluminescent emergence/dissolution on spawn & fade-out
    float disperse = pow(max(clamp(1.0 - uAssemble, 0.0, 1.0), 1e-5), 1.65);
    if (disperse > 0.001) {
        vec3 dispDir = vec3(
            sin(ph * 19.13 + cm * 7.7),
            cos(ph * 13.71 - cm * 5.3),
            sin(ph * 23.37 + role * 3.1)
        );
        p += dispDir * (disperse * 1.85 * (0.5 + 0.6 * ph));
        sizeMul *= (1.0 + disperse * 0.45);
        coreW *= (1.0 - disperse * 0.72);
    }

    vec3 worldPos = (modelMatrix * vec4(p, 1.0)).xyz;
    vec3 aw = worldPos - uAnchor;
    float camDist = distance(worldPos, cameraPosition);
    float nearK = smoothstep(uNear.x, uNear.y, camDist);
    float corridor = evalLyricCorridorClearance(aw, uCorridor);

    float waveShimmer = 1.0 + 0.15 * evalWaveShimmer(normalize(aw + vec3(0.0, 1e-4, 0.0)));

    float depthT = smoothstep(
        ${SHOWPIECE_TUNING.distDim[0].toFixed(1)},
        ${SHOWPIECE_TUNING.distDim[1].toFixed(1)},
        camDist
    );
    vAlpha = uBaseAlpha * uAlpha * lifeA * nearK * corridor * uAudio * waveShimmer * min(bright, 1.28)
           * ${SHOWPIECE_TUNING.intensity.toFixed(3)}
           * mix(1.0, ${SHOWPIECE_TUNING.distAlphaMin.toFixed(3)}, depthT);
    if (vAlpha < 0.0025) { cull(); return; }

    vec4 mv = viewMatrix * vec4(worldPos, 1.0);
    if (mv.z >= -0.05) { cull(); return; }

    float sizeWorld = uSizeBase
                    * mix(1.0, uScale, 0.72)
                    * sizeMul
                    * mix(0.42, 1.0, nearK)
                    * mix(1.0, ${SHOWPIECE_TUNING.distSizeMin.toFixed(3)}, depthT);
    float effVH = min(uViewportH, 1600.0) + max(0.0, uViewportH - 1600.0) * 0.25;
    float px = sizeWorld * effVH * projectionMatrix[1][1] * 0.5 / (-mv.z);
    gl_PointSize = clamp(px, 1.6, min(uMaxPx, 28.0));
    gl_Position = projectionMatrix * mv;

    vec3 vc = col * min(bright * waveShimmer, 1.18);
    float lum = dot(vc, vec3(0.299, 0.587, 0.114));
    vec3 farCol = vec3(${SHOWPIECE_TUNING.farTint.map(v => v.toFixed(3)).join(', ')}) * (lum * 1.48 + 0.10);
    vc = mix(vc, farCol, depthT * ${SHOWPIECE_TUNING.farTintMix.toFixed(3)});
    vc *= mix(1.0, ${SHOWPIECE_TUNING.distDarken.toFixed(3)}, depthT);
    vColor = min(vc, vec3(${SHOWPIECE_TUNING.colorCap.toFixed(3)}));
    vCore = coreW;
}
`;

const SHOWPIECE_FRAG = /* glsl */ `
precision highp float;

varying vec3 vColor;
varying float vAlpha;
varying float vCore;

void main() {
    vec2 pt = gl_PointCoord - vec2(0.5);
    float r2 = dot(pt, pt);
    if (r2 > 0.25) discard;

    // Pure FMA polynomial falloff (zero sqrt / pow / exp for standalone Adreno 90Hz)
    float t = 1.0 - r2 * 4.0;
    float t2 = t * t;
    float soft = t * (0.55 + 0.45 * t);
    float core = (t2 * t2 * t2) * vCore;
    float a = vAlpha * (soft * 0.78 + core);
    if (a < 0.0025) discard;

    gl_FragColor = vec4(
        min(vColor, vec3(${SHOWPIECE_TUNING.colorCap.toFixed(3)})),
        min(a, ${SHOWPIECE_TUNING.alphaCap.toFixed(3)})
    );
    #include <colorspace_fragment>
    gl_FragColor.rgb = min(gl_FragColor.rgb, vec3(${SHOWPIECE_TUNING.colorCap.toFixed(3)}));
}
`;

// ============================================================================
// Spawner, Curved Path Evaluator & Wake Emitter (Zero Per-Frame Heap Allocations)
// ============================================================================

interface Slot {
    active: boolean;
    age: number;
    total: number;
    pathLen: number;
    uAim: number;
    bend: number;
    p0: THREE.Vector3;
    p1: THREE.Vector3;
    perp: THREE.Vector3;
    scale: number;
    phase0: number;
    ciliaPhase: number;
}

const _tmpA = new THREE.Vector3();
const _tmpB = new THREE.Vector3();
const _tmpC = new THREE.Vector3();
const _posNow = new THREE.Vector3();
const _posPrev = new THREE.Vector3();
const _posNext = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _vel = new THREE.Vector3();
const _socketLocal = new THREE.Vector3();
const _socketWorld = new THREE.Vector3();
const _camLocal = new THREE.Vector3();
const _rotMat = new THREE.Matrix4();
const _Y = new THREE.Vector3(0, 1, 0);
const _themeTmp = new THREE.Color();
const _softHighlight = new THREE.Color('#cce8f2');
const _freeTypes = [0, 0, 0, 0];
const _poolTypes = [0, 0, 0, 0];

const lerpR = (r: readonly [number, number], t: number): number => r[0] + (r[1] - r[0]) * t;

/** C1-smooth S-curve trajectory evaluator in anchor-relative space (supports u slightly outside [0, 1] for 18m spine). */
const evalCurvePoint = (sl: Slot, u: number, out: THREE.Vector3): THREE.Vector3 => {
    let bend: number;
    if (u <= sl.uAim) {
        bend = sl.bend * Math.sin((Math.PI * u) / Math.max(sl.uAim, 1e-3));
    } else {
        bend =
            -sl.bend *
            ((1 - sl.uAim) / Math.max(sl.uAim, 0.05)) *
            Math.sin((Math.PI * (u - sl.uAim)) / Math.max(1 - sl.uAim, 1e-3));
    }
    return out.lerpVectors(sl.p0, sl.p1, u).addScaledVector(sl.perp, bend);
};

const ShowpieceStage: React.FC<SpatialLazyEnvLayerProps & { onIdle: () => void }> = ({
    active,
    envRef,
    onIdle,
}) => {
    const T = SHOWPIECE_TUNING;
    const groupRef = useRef<THREE.Group>(null);
    const meshRefs = useRef<Array<THREE.Points | null>>([]);
    const idleFiredRef = useRef(false);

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

    const oarfishPathPos = useMemo(
        () => Array.from({ length: PATH_STATIONS }, () => new THREE.Vector3()),
        [],
    );
    const oarfishPathRight = useMemo(
        () => Array.from({ length: PATH_STATIONS }, () => new THREE.Vector3(1, 0, 0)),
        [],
    );
    const oarfishPathUp = useMemo(
        () => Array.from({ length: PATH_STATIONS }, () => new THREE.Vector3(0, 1, 0)),
        [],
    );

    const shared = useMemo(
        () => ({
            uGlobalTime: { value: 0 },
            uViewportH: { value: 1440 },
            uAudio: { value: 1 },
            uTrebleMid: { value: 0 },
            uAnchor: { value: new THREE.Vector3() },
            uNear: { value: new THREE.Vector2(T.nearFade[0], T.nearFade[1]) },
            uCorridor: { value: T.corridorStrength },
            uPartRippleSrc: { value: rippleSrcUniform },
            uPartRippleShape: { value: rippleShapeUniform },
            uPathPos: { value: oarfishPathPos },
            uPathRight: { value: oarfishPathRight },
            uPathUp: { value: oarfishPathUp },
        }),
        [T, rippleSrcUniform, rippleShapeUniform, oarfishPathPos, oarfishPathRight, oarfishPathUp],
    );

    const geoms = useMemo(() => {
        const rnd = makeRng(T.seed);
        return [
            buildRegalOarfish(rnd),
            buildGhostRayPair(rnd),
            buildRainbowCombJellyTrio(rnd),
            buildBiolumSeaTurtle(rnd),
        ];
    }, [T]);

    const mats = useMemo(
        () =>
            T.types.map(
                (tp, i) =>
                    new THREE.ShaderMaterial({
                        vertexShader: SHOWPIECE_VERT,
                        fragmentShader: SHOWPIECE_FRAG,
                        uniforms: {
                            uType: { value: i },
                            uTime: { value: 0 },
                            uCiliaPhase: { value: 0 },
                            uPhase0: { value: 0 },
                            uScale: { value: 1 },
                            uAlpha: { value: 0 },
                            uAssemble: { value: 0 },
                            uBaseAlpha: { value: tp.alpha },
                            uSizeBase: { value: tp.size },
                            uMaxPx: { value: tp.maxPx },
                            uSoft: { value: tp.soft },
                            uCoreDefault: { value: tp.core },
                            uColA: { value: new THREE.Color('#2ca6c4') },
                            uColB: { value: new THREE.Color('#4d6fd4') },
                            uColC: { value: new THREE.Color('#e05a6d') },
                            ...shared,
                        },
                        transparent: true,
                        blending: THREE.AdditiveBlending,
                        depthWrite: false,
                        depthTest: true,
                        toneMapped: false,
                    }),
            ),
        [T, shared],
    );

    useEffect(() => {
        if (active) idleFiredRef.current = false;
    }, [active]);

    useEffect(
        () => () => {
            geoms.forEach(g => g.dispose());
            mats.forEach(m => m.dispose());
        },
        [geoms, mats],
    );

    const slots = useMemo<Slot[]>(
        () =>
            Array.from({ length: TYPE_COUNT }, () => ({
                active: false,
                age: 0,
                total: 1,
                pathLen: 60,
                uAim: 0.5,
                bend: 0,
                p0: new THREE.Vector3(),
                p1: new THREE.Vector3(),
                perp: new THREE.Vector3(),
                scale: 1,
                phase0: 0,
                ciliaPhase: 0,
            })),
        [],
    );

    const st = useRef({
        clock: 0,
        nextSpawn: T.firstSpawnDelay as number,
        counter: 0,
        lastType: -1,
        bass: 0,
        trebleMid: 0,
        wakeTickAcc: 0,
    });

    const spawn = (
        clock: number,
        camLocal: THREE.Vector3,
        env: SpatialEnvSharedState,
    ): void => {
        const s = st.current;
        s.counter += 1;
        const rnd = makeRng((T.seed ^ Math.imul(s.counter, 0x9e3779b1)) >>> 0);

        let freeCount = 0;
        let poolCount = 0;
        for (let i = 0; i < TYPE_COUNT; i += 1) {
            if (!slots[i]!.active) {
                _freeTypes[freeCount] = i;
                freeCount += 1;
                if (i !== s.lastType) {
                    _poolTypes[poolCount] = i;
                    poolCount += 1;
                }
            }
        }
        if (freeCount === 0) return;
        const pickArr = poolCount > 0 ? _poolTypes : _freeTypes;
        const pickLen = poolCount > 0 ? poolCount : freeCount;
        const type = pickArr[Math.floor(rnd() * pickLen) % pickLen]!;
        s.lastType = type;

        const slot = slots[type]!;
        const tp = T.types[type]!;

        // Spawn on surrounding abyssal water column shell
        const dirY = (rnd() * 2 - 1) * 0.44;
        const az = rnd() * Math.PI * 2;
        const ring = Math.sqrt(Math.max(0, 1 - dirY * dirY));
        const dist0 = lerpR(tp.spawnDist, rnd());
        slot.p0.set(Math.cos(az) * ring * dist0, dirY * dist0, Math.sin(az) * ring * dist0);

        // Aim point: graceful close-to-mid pass around the viewer
        _tmpA.copy(camLocal);
        _tmpB.copy(_tmpA).sub(slot.p0).normalize();
        _tmpC.crossVectors(_tmpB, _Y);
        if (_tmpC.lengthSq() < 1e-4) _tmpC.set(1, 0, 0);
        _tmpC.normalize();
        const off = lerpR(tp.sideOffset, rnd());
        const roll = rnd() * Math.PI * 2;
        _tmpA.addScaledVector(_tmpC, Math.cos(roll) * off);
        _tmpA.y += Math.sin(roll) * off * 0.48 + (rnd() < 0.55 ? 1.4 : -1.0);

        _tmpB.copy(_tmpA).sub(slot.p0);
        const d0 = _tmpB.length();
        _tmpB.divideScalar(Math.max(d0, 1e-3));
        const d1 = lerpR(T.despawnDist, rnd());
        slot.p1.copy(_tmpA).addScaledVector(_tmpB, d1);

        const speed = lerpR(tp.speed, rnd());
        slot.pathLen = d0 + d1;
        slot.total = slot.pathLen / speed;
        slot.uAim = d0 / Math.max(slot.pathLen, 1e-3);
        slot.bend = lerpR(T.bendAmp, rnd()) * (rnd() < 0.5 ? -1 : 1);

        // Horizontal-biased S-curve normal so marine creatures weave gracefully across the water column
        _tmpC.crossVectors(_tmpB, _Y);
        if (_tmpC.lengthSq() < 1e-4) _tmpC.set(1, 0, 0);
        _tmpC.normalize();
        _tmpA.crossVectors(_tmpC, _tmpB).normalize();
        const bendTilt = (rnd() - 0.5) * 0.72;
        slot.perp
            .copy(_tmpC)
            .multiplyScalar(Math.cos(bendTilt))
            .addScaledVector(_tmpA, Math.sin(bendTilt));

        slot.age = 0;
        slot.active = true;
        slot.scale = lerpR(tp.scale, rnd());
        slot.phase0 = rnd() * Math.PI * 2;
        slot.ciliaPhase = 0;

        const mesh = meshRefs.current[type];
        if (mesh) {
            if (type === TYPE_OARFISH) {
                mesh.position.set(0, 0, 0);
                mesh.quaternion.identity();
                mesh.scale.setScalar(1);
            } else {
                mesh.scale.setScalar(slot.scale);
            }
        }

        // Species-specific bioluminescent palette softly harmonized with theme & Micro-OLED limits
        const pal = T.palettes[type]!;
        const u = mats[type]!.uniforms;

        _themeTmp.copy(env.colors.primary);
        (u.uColA!.value as THREE.Color).set(pal[0]).lerp(_themeTmp, T.themeMix);
        _themeTmp.copy(env.colors.secondary);
        (u.uColB!.value as THREE.Color).set(pal[1]).lerp(_themeTmp, T.themeMix);
        _themeTmp.copy(env.colors.accent);
        (u.uColC!.value as THREE.Color)
            .set(pal[2])
            .lerp(_themeTmp, T.themeMix * 0.42)
            .lerp(_softHighlight, 0.08);

        const [satMin, satMax] = MICRO_OLED_COMFORT_LIMITS.paletteSat;
        const [lightMin, lightMax] = MICRO_OLED_COMFORT_LIMITS.paletteLight;
        const colKeys = ['uColA', 'uColB', 'uColC'] as const;
        for (let ki = 0; ki < colKeys.length; ki += 1) {
            const c = u[colKeys[ki]!]!.value as THREE.Color;
            c.getHSL(_hslTmp);
            const maxL = ki === 2 ? 0.62 : Math.min(0.58, lightMax + 0.08);
            c.setHSL(
                _hslTmp.h,
                THREE.MathUtils.clamp(_hslTmp.s, satMin * 0.95, satMax + 0.16),
                THREE.MathUtils.clamp(_hslTmp.l, lightMin + 0.06, maxL),
            );
        }

        u.uPhase0!.value = slot.phase0;
        u.uScale!.value = slot.scale;
        u.uTime!.value = 0;
        u.uCiliaPhase!.value = 0;
        u.uAssemble!.value = 0;

        s.nextSpawn = clock + lerpR(T.spawnDelay, rnd());
    };

    // Priority -5 so wake sockets are pushed before SpatialBiolumWake consumes them at priority 0!
    useFrame(() => {
        const env = envRef.current;
        const weight = env.weights.pulseParticles;
        const s = st.current;
        const g = groupRef.current;

        if (!active && weight < 0.003) {
            if (!idleFiredRef.current) {
                idleFiredRef.current = true;
                for (let i = 0; i < TYPE_COUNT; i += 1) slots[i]!.active = false;
                onIdle();
            }
            return;
        }
        if (!g) return;

        const dt = env.rawDt;
        const step = env.timeStep;

        g.position.copy(env.anchorPos);
        shared.uAnchor.value.copy(env.anchorPos);
        shared.uViewportH.value = env.viewportHeight;
        shared.uGlobalTime.value = env.uTime;

        for (let i = 0; i < SPATIAL_ENV_RIPPLE_COUNT; i += 1) {
            rippleSrcUniform[i]!.copy(env.partRippleSrc[i]!);
            rippleShapeUniform[i]!.copy(env.partRippleShape[i]!);
        }

        const rawBass = env.isFrozen ? 0 : env.audio.bassSustained;
        const rawTM = env.isFrozen ? 0 : Math.min(1, env.audio.trebleSustained * 0.65 + env.audio.midSustained * 0.55);
        s.bass = THREE.MathUtils.damp(s.bass, Math.min(1, rawBass), T.audioDamp, dt);
        s.trebleMid = THREE.MathUtils.damp(s.trebleMid, rawTM, 2.2, dt);
        shared.uAudio.value = 1 + T.audioGain * s.bass;
        shared.uTrebleMid.value = s.trebleMid;

        if (step > 0) s.clock += step;

        if (active && step > 0) {
            let alive = 0;
            for (let i = 0; i < TYPE_COUNT; i += 1) {
                if (slots[i]!.active) alive += 1;
            }
            if (s.clock >= s.nextSpawn && alive < T.maxAlive) {
                _camLocal.copy(env.camPos).sub(env.anchorPos);
                spawn(s.clock, _camLocal, env);
            } else if (s.clock >= s.nextSpawn) {
                s.nextSpawn = s.clock + 1.5;
            }
        }

        const wc = weight * env.calmScale;
        const assembleInDur = T.fadeIn * 1.15;
        const assembleOutDur = T.fadeOut * 1.15;

        // Frame-rate-independent 30Hz wake emission gate (avoids 90Hz VBO churn on standalone PICO)
        s.wakeTickAcc += step * 30.0;
        const emitWakeTick = s.wakeTickAcc >= 1.0;
        if (emitWakeTick) {
            s.wakeTickAcc -= Math.floor(s.wakeTickAcc);
        }

        for (let i = 0; i < TYPE_COUNT; i += 1) {
            const sl = slots[i]!;
            const mesh = meshRefs.current[i];
            if (!mesh) continue;
            if (!sl.active) {
                mesh.visible = false;
                continue;
            }
            sl.age += step;
            sl.ciliaPhase += step * (4.8 + s.trebleMid * 1.6);
            if (sl.age >= sl.total) {
                sl.active = false;
                mesh.visible = false;
                continue;
            }

            const u = sl.age / sl.total;
            const rem = sl.total - sl.age;
            const fadeIn = THREE.MathUtils.smootherstep(sl.age, 0, T.fadeIn);
            const fadeOut = THREE.MathUtils.smootherstep(rem, 0, T.fadeOut);
            const assemble = Math.min(
                THREE.MathUtils.smootherstep(sl.age, 0, assembleInDur),
                THREE.MathUtils.smootherstep(rem, 0, assembleOutDur),
            );
            const alphaNow = fadeIn * fadeOut * wc;
            const emitWake = emitWakeTick && alphaNow > 0.14 && !env.isFrozen && step > 0;

            if (i === TYPE_OARFISH) {
                // Compute 8-station curved 3D path spine along the sweeping S-curve trajectory
                const bodyLen = 18.0 * sl.scale;
                const invPathLen = 1.0 / Math.max(sl.pathLen, 1.0);
                for (let k = 0; k < PATH_STATIONS; k += 1) {
                    const sFrac = k / (PATH_STATIONS - 1);
                    const uk = u - sFrac * bodyLen * invPathLen;
                    evalCurvePoint(sl, uk, oarfishPathPos[k]!);
                    evalCurvePoint(sl, uk - 0.005, _posPrev);
                    evalCurvePoint(sl, uk + 0.005, _posNext);
                    _fwd.subVectors(_posNext, _posPrev);
                    if (_fwd.lengthSq() < 1e-6) _fwd.set(0, 0, 1);
                    _fwd.normalize();
                    _right.crossVectors(_fwd, _Y);
                    if (_right.lengthSq() < 1e-4) _right.set(1, 0, 0);
                    _right.normalize();
                    _up.crossVectors(_right, _fwd).normalize();
                    oarfishPathRight[k]!.copy(_right);
                    oarfishPathUp[k]!.copy(_up);
                }

                if (emitWake) {
                    // Wake Socket 1: Whip tail tip
                    const tailPos = oarfishPathPos[PATH_STATIONS - 1]!;
                    const tailRight = oarfishPathRight[PATH_STATIONS - 1]!;
                    const swayTail = Math.sin(14.5 - sl.age * 4.2 + sl.phase0) * 0.64 * sl.scale;
                    _socketWorld
                        .copy(tailPos)
                        .addScaledVector(tailRight, swayTail)
                        .add(env.anchorPos);
                    pushSpatialWakeEmitter(
                        env,
                        _socketWorld.x,
                        _socketWorld.y,
                        _socketWorld.z,
                        0,
                        0.08,
                        0,
                        0.95,
                        0, // cyan
                        0.28,
                        2,
                    );
                    // Wake Socket 2: Crimson crown crest tip
                    const crestPos = oarfishPathPos[1]!;
                    const crestUp = oarfishPathUp[1]!;
                    _socketWorld
                        .copy(crestPos)
                        .addScaledVector(crestUp, 1.35 * sl.scale)
                        .add(env.anchorPos);
                    pushSpatialWakeEmitter(
                        env,
                        _socketWorld.x,
                        _socketWorld.y,
                        _socketWorld.z,
                        0,
                        0.06,
                        0,
                        0.75,
                        4, // rose
                        0.22,
                        1,
                    );
                }
            } else {
                // Evaluate curved position, instantaneous heading & banking roll
                evalCurvePoint(sl, u, _posNow);
                evalCurvePoint(sl, u - 0.006, _posPrev);
                evalCurvePoint(sl, u + 0.006, _posNext);
                mesh.position.copy(_posNow);

                _fwd.subVectors(_posNext, _posPrev);
                const fwdLen = _fwd.length();
                if (fwdLen > 1e-5) _fwd.divideScalar(fwdLen);
                else _fwd.set(0, 0, 1);

                // Approximate lateral curvature for smooth underwater banking
                _tmpA.subVectors(_posNext, _posNow);
                _tmpB.subVectors(_posNow, _posPrev);
                _tmpC.subVectors(_tmpA, _tmpB); // curvature acceleration vector

                _right.crossVectors(_Y, _fwd);
                if (_right.lengthSq() < 1e-4) _right.set(1, 0, 0);
                _right.normalize();
                _up.crossVectors(_fwd, _right).normalize();

                if (i === TYPE_COMB_JELLY) {
                    // Comb jellies drift upright with gentle pitch sway into the current
                    _up.set(0, 1, 0).addScaledVector(_fwd, 0.22).normalize();
                    _right.crossVectors(_up, _fwd);
                    if (_right.lengthSq() < 1e-4) _right.set(1, 0, 0);
                    _right.normalize();
                    _fwd.crossVectors(_right, _up).normalize();
                } else {
                    const bankAngle = THREE.MathUtils.clamp(_tmpC.dot(_right) * 18.0, -0.42, 0.42);
                    const cB = Math.cos(bankAngle);
                    const sB = Math.sin(bankAngle);
                    _tmpA.copy(_right).multiplyScalar(cB).addScaledVector(_up, sB);
                    _up.multiplyScalar(cB).addScaledVector(_right, -sB).normalize();
                    _right.copy(_tmpA).normalize();
                }

                // Basis matrix: local +X = _right, +Y = _up, +Z = _fwd
                _rotMat.makeBasis(_right, _up, _fwd);
                mesh.quaternion.setFromRotationMatrix(_rotMat);

                if (emitWake) {
                    // Slipstream velocity slightly opposing forward travel
                    _vel.copy(_fwd).multiplyScalar(-0.35);

                    if (i === TYPE_GHOST_RAY) {
                        // Left & right wingtip wake sockets of lead Ghost Ray (matching Rajiform flap)
                        const flapY = Math.sin(sl.age * 2.15 + sl.phase0 + 0.56 * 0.4 - 3.25 * 0.42) * (3.25 * 0.34);
                        for (let side = -1; side <= 1; side += 2) {
                            _socketLocal
                                .set(side * 3.15, flapY, -0.45)
                                .multiplyScalar(sl.scale)
                                .applyQuaternion(mesh.quaternion);
                            _socketWorld.copy(_posNow).add(_socketLocal).add(env.anchorPos);
                            pushSpatialWakeEmitter(
                                env,
                                _socketWorld.x,
                                _socketWorld.y,
                                _socketWorld.z,
                                _vel.x,
                                _vel.y + 0.05,
                                _vel.z,
                                0.92,
                                side < 0 ? 0 : 1, // cyan & violet
                                0.26,
                                2,
                            );
                        }
                    } else if (i === TYPE_COMB_JELLY) {
                        // Main comb jelly & moon jelly trailing tentacle tips
                        _socketLocal
                            .set(0, -3.2, 0)
                            .multiplyScalar(sl.scale)
                            .applyQuaternion(mesh.quaternion);
                        _socketWorld.copy(_posNow).add(_socketLocal).add(env.anchorPos);
                        pushSpatialWakeEmitter(
                            env,
                            _socketWorld.x,
                            _socketWorld.y,
                            _socketWorld.z,
                            _vel.x * 0.5,
                            0.10,
                            _vel.z * 0.5,
                            0.85,
                            1, // violet
                            0.30,
                            2,
                        );
                        _socketLocal
                            .set(-3.2, -3.1, -1.8)
                            .multiplyScalar(sl.scale)
                            .applyQuaternion(mesh.quaternion);
                        _socketWorld.copy(_posNow).add(_socketLocal).add(env.anchorPos);
                        pushSpatialWakeEmitter(
                            env,
                            _socketWorld.x,
                            _socketWorld.y,
                            _socketWorld.z,
                            _vel.x * 0.5,
                            0.10,
                            _vel.z * 0.5,
                            0.72,
                            2, // emerald
                            0.25,
                            1,
                        );
                    } else {
                        // Sea Turtle left & right front hydrofoil flipper tips (figure-8 stroke)
                        const stroke = sl.age * 1.85 + sl.phase0;
                        const tipY = Math.sin(stroke - 0.42) * 1.15;
                        const tipZ = -0.25 + Math.cos(stroke - 0.32) * 0.52;
                        for (let side = -1; side <= 1; side += 2) {
                            _socketLocal
                                .set(side * 2.55, tipY, tipZ)
                                .multiplyScalar(sl.scale)
                                .applyQuaternion(mesh.quaternion);
                            _socketWorld.copy(_posNow).add(_socketLocal).add(env.anchorPos);
                            pushSpatialWakeEmitter(
                                env,
                                _socketWorld.x,
                                _socketWorld.y,
                                _socketWorld.z,
                                _vel.x,
                                _vel.y + 0.04,
                                _vel.z,
                                0.84,
                                2, // emerald
                                0.24,
                                1,
                            );
                        }
                    }
                }
            }

            const mat = mats[i]!;
            mat.uniforms.uTime!.value = sl.age;
            mat.uniforms.uCiliaPhase!.value = sl.ciliaPhase;
            mat.uniforms.uAlpha!.value = alphaNow;
            mat.uniforms.uAssemble!.value = assemble;
            mesh.visible = wc > 0.002;
        }
    }, -5);

    return (
        <group ref={groupRef} name="spatial-pulse-showpieces">
            {geoms.map((geom, i) => (
                <points
                    key={T.types[i]!.name}
                    ref={(el: THREE.Points | null) => {
                        meshRefs.current[i] = el;
                        if (el && !slots[i]?.active) el.visible = false;
                    }}
                    geometry={geom}
                    material={mats[i]}
                    renderOrder={-84}
                    frustumCulled={false}
                />
            ))}
        </group>
    );
};

/** Lazy GPU mount/unmount wrapper: keeps GPU resources only while pulse-particles is active or crossfading out. */
export const SpatialPulseShowpieces: React.FC<SpatialLazyEnvLayerProps> = props => {
    const [mounted, setMounted] = useState(props.active);
    useEffect(() => {
        if (props.active) setMounted(true);
    }, [props.active]);
    if (!mounted && !props.active) return null;
    return <ShowpieceStage {...props} onIdle={() => setMounted(false)} />;
};
