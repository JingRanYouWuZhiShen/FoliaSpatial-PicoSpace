import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import {
    DEFAULT_LUMIERE_TUNING,
    type Line,
    type LumiereTuning,
} from '../types';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import { useVisualizerRuntime } from '../components/visualizer/runtime';
import { compileLumiereProgram } from '../components/visualizer/lumiere/lumiereProgram';
import { profileOf } from '../components/visualizer/lumiere/catalog';
import {
    CHAMPAGNE,
    WHITE,
    mixRgb,
    rgbOf,
    type Rgb,
} from '../components/visualizer/lumiere/color';
import { createRng } from '../components/visualizer/lumiere/lumiereRandom';
import {
    MAX_BEAMS,
    compressLight,
    lightAt,
    resolveBeams,
    type LightRig,
    type ResolvedBeam,
} from '../components/visualizer/lumiere/light/rig';
import { protractorHalo } from '../components/visualizer/lumiere/lineart/recipes';
import {
    segmentWords,
    wordJags,
    wordScales,
    type WordSpan,
} from '../components/visualizer/lumiere/text/wordStyle';
import type { WindowTypography } from '../components/visualizer/lumiere/text/windowTypes';
import { buildWordColorRanges } from '../components/visualizer/wordColoring';
import {
    buildLineGraphemeTimeline,
    splitLyricGraphemes,
    type GraphemeTiming,
} from '../utils/lyrics/graphemeTiming';
import { getLineRenderEndTime } from '../utils/lyrics/renderHints';
import {
    resolveThemeFontStack,
    resolveThemeFontWeight,
} from '../utils/fontStacks';
import { usePicoSpatialStore } from './usePicoSpatialStore';
import {
    STAGE_PX_TO_METER,
    SpatialTextRasterCache,
    createSpatialTextMaterial,
    type SpatialSingleLineRaster,
    type SpatialTextMaterialUniforms,
} from './spatialLyricRaster';
import { SpatialSubtitleOverlay3D } from './SpatialSubtitleOverlay3D';

// src/spatial/SpatialLumiereStage.tsx
// 「绘光 (lumiere)」原生 3D 空间舞台（自然发散丁达尔顶光 + 2D 原味「字素漂浮聚拢成词」+ 软膝控光零重影）：
// - 自然发散体积光幕：摒弃生硬直线锥边，采用双高斯角向弥散包络（核光束 + 宽角发散柔雾扇）与极坐标射线微纹理，
//   呈现如同真实天井顶光穿过薄雾自然向外发散漫射的光学质感；
// - 2D 原味「漂浮 -> 聚拢成词 -> 点亮 -> 松动漂散」全生命周期：
//   接入 wordStyle.ts 分词（segmentWords / wordScales / wordJags），未唱字素先在三维空气中自由散落漂浮，
//   临近开唱时沿各自的三次贝塞尔弧线（S 形/旋弧）飞行聚拢、按语义词块高低大小错落拼合成词，
//   唱过之后随上升气流缓慢松动漂离消融，并由主唱句 3D 净空保护锥确保 100% 零字叠字重影。

const STAGE_ASPECT = 1.72;
const STAGE_H_M = 1.66;
const STAGE_CENTER_Y = 0.22;
const SUBTITLE_ANCHOR = { position: [0, -0.30, -2.18] as [number, number, number] };

const Z_VIEWFINDER = -2.10;
const Z_HERO_LYRIC = -2.26;
const Z_FLOATING_SCATTER = -2.44;
const Z_LIGHT_CURTAIN = -2.62;
const Z_PROTRACTOR = -3.02;

const MAX_GLYPH_POOL = 128;
const ECHO_POOL = 6;
const ECHO_LIFE_SEC = 6;
const GLYPH_POOL_INDICES = Array.from({ length: MAX_GLYPH_POOL + ECHO_POOL }, (_, i) => i);
// 逐字四角星闪：固定池，无每帧分配
const STAR_FLASH_POOL = 32;
const STAR_FLASH_INDICES = Array.from({ length: STAR_FLASH_POOL }, (_, i) => i);
const STAR_FLASH_MAX_ALPHA = 0.5;
const MOTE_COUNT = 160;
const TRAIL_SEGMENTS = 36;
const SINGLE_ROW_MIN_FIT = 0.80;

const heightUnitToWorldX = (hx: number): number => (hx - STAGE_ASPECT * 0.5) * STAGE_H_M;
const heightUnitToWorldY = (hy: number): number => STAGE_CENTER_Y + (0.52 - hy) * STAGE_H_M;
const worldToHeightUnitX = (xM: number): number => xM / STAGE_H_M + STAGE_ASPECT * 0.5;
const worldToHeightUnitY = (yM: number): number => 0.52 - (yM - STAGE_CENTER_Y) / STAGE_H_M;

const easeInOutCubic = (v: number): number => {
    const t = Math.min(1, Math.max(0, v));
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
};

// ============================================================================
// 1. 自然宽角发散丁达尔 3D 体积光幕着色器（双高斯弥散无硬边 + 极坐标自然发散光丝 + 软膝控光）
// ============================================================================

const VOLUMETRIC_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const VOLUMETRIC_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;

#define MAX_BEAMS ${MAX_BEAMS}

uniform vec4 uBeamA[MAX_BEAMS]; // ox, oy, dx, dy
uniform vec4 uBeamB[MAX_BEAMS]; // halfWidth, tanSpread, softness, length
uniform vec4 uBeamC[MAX_BEAMS]; // intensity, streaks, streakFreq, streakPhase
uniform vec4 uBeamD[MAX_BEAMS]; // r, g, b, core
uniform vec4 uBeamE[MAX_BEAMS]; // goboPattern, goboFreq, goboDuty, goboPhase
uniform vec4 uBeamF[MAX_BEAMS]; // spectrum, reach, 0, 0
uniform vec4 uFrame;            // aspect, time, beamCount, fogOctaves
uniform vec4 uFog;              // density, tyndallBase, driftX, driftY
uniform vec3 uLightColor;
uniform vec4 uGlare;            // hx, hy, radius, intensity
uniform vec4 uShield;           // 主唱句护盾中心与半轴: hx, hy, rx, ry
uniform float uShieldStrength;  // 阅读区压暗比例
uniform float uSoftKnee;        // 软膝防过曝系数

float hash11(float x) {
    float p = fract(x * 0.1031);
    p *= p + 33.33;
    p *= p + p;
    return fract(p);
}

float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

float valueNoise1(float x) {
    float i = floor(x);
    float f = x - i;
    float u = f * f * (3.0 - 2.0 * f);
    return mix(hash11(i), hash11(i + 1.0), u);
}

float valueNoise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = p - i;
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash12(i);
    float b = hash12(i + vec2(1.0, 0.0));
    float c = hash12(i + vec2(0.0, 1.0));
    float d = hash12(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p, float octaves) {
    float sum = 0.0;
    float amp = 0.5;
    float norm = 0.0;
    mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
    for (int i = 0; i < 5; i++) {
        if (float(i) >= octaves) break;
        sum += amp * valueNoise2(p);
        norm += amp;
        p = rot * p * 2.03 + vec2(17.1, 9.2);
        amp *= 0.5;
    }
    return sum / max(norm, 1e-4);
}

float sampleTyndallSmoke(vec2 p, float t) {
    vec2 q = (p - uFog.zw * t) * 2.15;
    vec2 warp = vec2(
        fbm(q + vec2(0.0, t * 0.055), 2.0),
        fbm(q + vec2(5.2, 1.3) - vec2(t * 0.045, 0.0), 2.0)
    );
    float n = fbm(q + (warp - 0.5) * 1.65, uFrame.w);
    return smoothstep(0.20, 0.86, n);
}

float band(float x, float duty) {
    float f = fract(x);
    return min(1.0, 1.0 - smoothstep(duty - 0.07, duty + 0.07, f) + smoothstep(0.93, 1.0, f));
}

float goboMask(vec4 E, float u, float v) {
    if (E.x < 0.5) return 1.0;
    float pat = 1.0;
    if (E.x < 1.5) pat = band(u * E.y * 0.5 + E.w, E.z);
    else if (E.x < 2.5) pat = smoothstep(E.z * 0.5, E.z * 0.5 + 0.09, abs(u));
    else if (E.x < 3.5) pat = band(u * E.y * 0.5 + v * E.y * 0.8 + E.w, E.z) * band(u * E.y * 0.5 - v * E.y * 0.8 - E.w, E.z);
    else pat = smoothstep(E.z - 0.14, E.z + 0.14, valueNoise2(vec2(u * E.y, v * E.y * 0.6 + E.w)));
    return 0.18 + 0.82 * pat;
}

vec3 rainbowTint(float u) {
    return 0.5 + 0.5 * cos(6.28318 * (clamp(u * 0.45 + 0.5, 0.0, 1.0) * 0.72 + vec3(0.0, 0.33, 0.67)));
}

// 自然发散光束评估：双高斯横向弥散包络（无直线切边）+ 极坐标发散柔光丝
vec2 evalNaturalDispersedBeam(vec4 A, vec4 B, vec4 C, float coreAmt, vec4 E, float reach, vec2 p) {
    vec2 d = p - A.xy;
    float along = dot(d, A.zw);
    if (along <= -0.04) return vec2(0.0);
    float safeAlong = max(0.0, along);
    float signedPerp = d.x * -A.w + d.y * A.z;

    // 放大发散张角，使窄顶光在 3D 空间中自然向外呈扇形柔和漫射，而非生硬激光直筒
    float rawSpread = B.y;
    float naturalSpread = rawSpread >= 0.0
        ? max(rawSpread * 1.85, 0.28)
        : rawSpread * 1.35;
    float baseHalf = max(B.x, 0.042);
    float halfW = abs(baseHalf + safeAlong * naturalSpread) + 1e-4;
    float s = abs(signedPerp) / halfW;
    if (s > 2.65) return vec2(0.0);

    // 双高斯横向自然消散曲线（中心温润聚光 + 外围宽角漫散光雾，彻底消除锥面折痕硬边）
    float softFactor = mix(1.85, 0.92, clamp(B.z, 0.0, 1.0));
    float innerBell = exp(-s * s * softFactor * 1.45);
    float outerDispersion = exp(-s * s * softFactor * 0.38) * 0.44;
    float radialProfile = innerBell * (0.65 + 0.35 * coreAmt) + outerDispersion;

    // 极坐标放射状柔和丁达尔光丝（从光源点呈扇形自然发散，拒绝平行条形码感）
    float rayAngle = atan(signedPerp, safeAlong + 0.14);
    float ray1 = valueNoise1(rayAngle * (5.5 + C.z * 0.38) + C.w);
    float ray2 = valueNoise1(rayAngle * (13.0 + C.z * 0.62) - C.w * 0.72);
    float rayPattern = ray1 * 0.65 + ray2 * 0.35;
    float streakMod = mix(1.0, 0.62 + 0.68 * rayPattern, clamp(C.y, 0.0, 1.0) * 0.58);

    float signedS = (signedPerp / halfW);
    // 纵向随距离平方反比与指数混合衰减，向下自然散入空气
    float falloff = exp(-safeAlong / max(B.w * 1.18, 0.12)) / (1.0 + safeAlong * 0.65);
    float gobo = goboMask(E, signedS, safeAlong);
    float reachMask = reach > 0.0 ? (1.0 - smoothstep(reach - max(0.08, halfW * 2.2), reach, safeAlong)) : 1.0;
    float startMask = smoothstep(-0.03, baseHalf * 2.4 + 0.04, along);

    return vec2(radialProfile * streakMod * falloff * gobo * reachMask * startMask * C.x, signedS);
}

void main() {
    float aspect = uFrame.x;
    vec2 p = vec2(
        (vUv.x - 0.5) * aspect * 1.46 + aspect * 0.5,
        (1.0 - vUv.y - 0.5) * 1.46 + 0.48
    );

    float edgeFeatherX = smoothstep(0.0, 0.22, vUv.x) * smoothstep(1.0, 0.78, vUv.x);
    float edgeFeatherY = smoothstep(0.0, 0.24, vUv.y) * smoothstep(1.0, 0.95, vUv.y);
    float curtainMask = edgeFeatherX * edgeFeatherY;
    if (curtainMask <= 0.002) discard;

    float smoke = sampleTyndallSmoke(p, uFrame.y);
    float tyndall = mix(uFog.y + 0.10, 1.0, clamp(smoke * uFog.x, 0.0, 1.0));

    vec3 accum = vec3(0.0);
    for (int i = 0; i < MAX_BEAMS; i++) {
        if (float(i) >= uFrame.z) break;
        vec2 bm = evalNaturalDispersedBeam(uBeamA[i], uBeamB[i], uBeamC[i], uBeamD[i].w, uBeamE[i], uBeamF[i].y, p);
        if (bm.x > 0.0004) {
            vec3 bCol = uBeamD[i].rgb;
            if (uBeamF[i].x > 0.01) {
                bCol = mix(bCol, bCol * rainbowTint(bm.y), uBeamF[i].x);
            }
            accum += bCol * (bm.x * (0.42 + 0.58 * tyndall));
        }
    }

    // 源头大范围柔和大气漫射光雾（使光束源头自然化开，像真实天窗散射光）
    if (uGlare.w > 0.005) {
        vec2 gdCore = (p - uGlare.xy) / max(uGlare.z * 1.45, 0.10);
        vec2 gdWide = (p - uGlare.xy) / max(uGlare.z * 3.4, 0.30);
        float gHalo = exp(-dot(gdCore, gdCore) * 1.15) * 0.30 + exp(-dot(gdWide, gdWide) * 0.85) * 0.16;
        accum += uLightColor * (gHalo * min(uGlare.w, 0.90) * (0.75 + 0.25 * tyndall));
    }

    // 阅读核心区光幕柔压护盾：正唱主句背后自动柔压光芯亮度，保证文字锐利不刺眼
    if (uShieldStrength > 0.01 && uShield.z > 0.02) {
        vec2 sd = (p - uShield.xy) / uShield.zw;
        float shieldMask = 1.0 - smoothstep(0.42, 1.35, length(sd));
        accum *= (1.0 - shieldMask * uShieldStrength);
    }

    float peak = max(accum.r, max(accum.g, accum.b));
    vec3 toned = accum / (1.0 + peak * uSoftKnee);
    toned *= curtainMask;

    float outA = clamp(max(toned.r, max(toned.g, toned.b)) * 0.90, 0.0, 0.80);
    if (outA <= 0.002) discard;

    gl_FragColor = vec4(toned, outA);
}
`;

const createFourPointStarTexture = (): THREE.CanvasTexture => {
    const size = 128;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d')!;
    const mid = size * 0.5;
    ctx.clearRect(0, 0, size, size);

    const core = ctx.createRadialGradient(mid, mid, 0, mid, mid, size * 0.22);
    core.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
    core.addColorStop(0.4, 'rgba(255, 240, 205, 0.32)');
    core.addColorStop(1, 'rgba(255, 240, 205, 0)');
    ctx.fillStyle = core;
    ctx.fillRect(0, 0, size, size);

    const drawNeedle = (horizontal: boolean) => {
        ctx.save();
        ctx.translate(mid, mid);
        if (!horizontal) ctx.rotate(Math.PI * 0.5);
        ctx.scale(1, 0.07);
        const g = ctx.createRadialGradient(0, 0, 0, 0, 0, mid * 0.95);
        g.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
        g.addColorStop(0.35, 'rgba(255, 236, 195, 0.48)');
        g.addColorStop(1, 'rgba(255, 236, 195, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, mid * 0.95, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
    };
    drawNeedle(true);
    drawNeedle(false);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = false;
    return tex;
};

const createSoftMoteTexture = (): THREE.CanvasTexture => {
    const size = 64;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d')!;
    const mid = size * 0.5;
    const g = ctx.createRadialGradient(mid, mid, 0, mid, mid, mid);
    g.addColorStop(0, 'rgba(255, 255, 255, 1)');
    g.addColorStop(0.42, 'rgba(255, 245, 220, 0.45)');
    g.addColorStop(1, 'rgba(255, 245, 220, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = false;
    return tex;
};

const buildViewfinderGeometry = (): THREE.BufferGeometry => {
    const halfW = 1.24;
    const halfH = 0.64;
    const arm = 0.095;
    const pts: number[] = [];
    const pushSeg = (x1: number, y1: number, x2: number, y2: number) => {
        pts.push(x1, y1, 0, x2, y2, 0);
    };

    const corners: Array<[number, number, number, number]> = [
        [-halfW, halfH, 1, -1],
        [halfW, halfH, -1, -1],
        [halfW, -halfH, -1, 1],
        [-halfW, -halfH, 1, 1],
    ];
    corners.forEach(([cx, cy, sx, sy]) => {
        pushSeg(cx, cy + sy * arm, cx, cy);
        pushSeg(cx, cy, cx + sx * arm, cy);
    });

    const markR = 0.020;
    const crossArm = 0.034;
    for (const sideX of [-halfW, halfW]) {
        pushSeg(sideX - crossArm, 0, sideX + crossArm, 0);
        pushSeg(sideX, -crossArm, sideX, crossArm);
        const segs = 20;
        for (let i = 0; i < segs; i += 1) {
            const a0 = (i / segs) * Math.PI * 2;
            const a1 = ((i + 1) / segs) * Math.PI * 2;
            pushSeg(
                sideX + Math.cos(a0) * markR,
                Math.sin(a0) * markR,
                sideX + Math.cos(a1) * markR,
                Math.sin(a1) * markR,
            );
        }
    }

    for (const dir of [-1, 1]) {
        for (let k = 0; k < 9; k += 1) {
            const x = dir * (0.42 + k * 0.032);
            pushSeg(x, halfH, x, halfH - 0.014);
        }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    return geom;
};

const buildProtractorHaloGeometry = (): { geom: THREE.BufferGeometry; nodeCoords: Array<[number, number]> } => {
    const spec = protractorHalo({
        cx: STAGE_ASPECT * 0.5,
        cy: 0.02,
        radius: 0.36,
        alpha: 0.65,
        spokeStep: Math.PI / 14,
    });
    const pts: number[] = [];
    spec.paths.forEach((path) => {
        for (let i = 1; i < path.points.length; i += 1) {
            if (path.dash && i % 2 === 0) continue;
            const [ax, ay] = path.points[i - 1];
            const [bx, by] = path.points[i];
            pts.push(
                heightUnitToWorldX(ax),
                heightUnitToWorldY(ay),
                0,
                heightUnitToWorldX(bx),
                heightUnitToWorldY(by),
                0,
            );
        }
    });
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const nodeCoords = spec.nodes.map(
        n => [heightUnitToWorldX(n.at[0]), heightUnitToWorldY(n.at[1])] as [number, number],
    );
    return { geom, nodeCoords };
};

// ============================================================================
// 2. 中英混合智能语义运动单元（LumiereMotionToken）与 Pretext 零重叠双行排版引擎
// - 英文/拉丁/数字词：整词（含粘性标点如 Don't / world,）原子化为单个 3D 字牌，保留原生 Kerning，绝不拆成单字母，
//   词内通过 graphemeCenterU + uLitProgress 实现从左到右的丝滑逐字母受光扫掠；
// - 中日韩（CJK）：保持单字为运动字牌，共享所属语义词的 wordScale 与 wordJag 错落；
// - 超宽句（单行缩至 0.80x 仍放不下）按词边界均衡折为上下 2 行，并将 fitScale 严格同步至坐标与 mesh.scale，100% 零重叠。
// ============================================================================

const CJK_SCRIPT_RE = /[\u2E80-\u9FFF\u3040-\u30FF\uAC00-\uD7AF\uF900-\uFAFF]/u;
const OPENING_PUNCT_RE = /^[([{（【《「『〈〔［“‘"']+$/u;

interface RawTokenSlice {
    text: string;
    gStart: number;
    gEnd: number;
    charStartOffset: number;
    charEndOffset: number;
    wordIndex: number;
    isWholeWord: boolean;
    hasSpaceBefore: boolean;
}

/** 将一行歌词按 segmentWords 切分为「英文整词原子 / CJK 单字」语义运动切片，并粘连紧邻标点 */
const buildMotionTokenSlices = (
    fullText: string,
    fullGraphemes: string[],
    words: WordSpan[],
): RawTokenSlice[] => {
    const graphemeCodeOffsets: number[] = [];
    let codeCursor = 0;
    for (let i = 0; i < fullGraphemes.length; i += 1) {
        graphemeCodeOffsets.push(codeCursor);
        codeCursor += fullGraphemes[i].length;
    }
    graphemeCodeOffsets.push(codeCursor);

    interface AtomicGroup {
        gStart: number;
        gEnd: number;
        wordIndex: number;
        isCjk: boolean;
        hasSpaceBefore: boolean;
    }

    const groups: AtomicGroup[] = [];
    let pendingSpace = false;
    let pendingOpenStart: number | null = null;
    let pendingOpenWordIdx = 0;

    for (let wi = 0; wi < words.length; wi += 1) {
        const w = words[wi];
        if (w.end <= w.start) continue;
        const rawSeg = fullGraphemes.slice(w.start, w.end).join('');

        if (rawSeg.trim().length === 0) {
            if (pendingOpenStart !== null) {
                groups.push({
                    gStart: pendingOpenStart,
                    gEnd: w.start,
                    wordIndex: pendingOpenWordIdx,
                    isCjk: false,
                    hasSpaceBefore: pendingSpace,
                });
                pendingOpenStart = null;
            }
            pendingSpace = true;
            continue;
        }

        const isPunct = w.blank;
        if (isPunct && OPENING_PUNCT_RE.test(rawSeg)) {
            if (pendingOpenStart === null) {
                pendingOpenStart = w.start;
                pendingOpenWordIdx = wi;
            }
            continue;
        }

        if (isPunct && pendingOpenStart === null && groups.length > 0 && !pendingSpace) {
            // 紧贴前词的尾随标点（如 Don't 拆分残片、逗号、句号、感叹号）：若前词是英文整词则直接并入整词，若前词是 CJK 也随最末字粘连防孤行
            const prev = groups[groups.length - 1];
            if (!prev.isCjk || rawSeg.length <= 2) {
                prev.gEnd = w.end;
                continue;
            }
        }

        const effStart = pendingOpenStart !== null ? pendingOpenStart : w.start;
        pendingOpenStart = null;
        const mergedText = fullGraphemes.slice(effStart, w.end).join('');
        const hasCjk = CJK_SCRIPT_RE.test(mergedText);

        groups.push({
            gStart: effStart,
            gEnd: w.end,
            wordIndex: wi,
            isCjk: hasCjk,
            hasSpaceBefore: pendingSpace,
        });
        pendingSpace = false;
    }

    if (pendingOpenStart !== null) {
        groups.push({
            gStart: pendingOpenStart,
            gEnd: fullGraphemes.length,
            wordIndex: pendingOpenWordIdx,
            isCjk: false,
            hasSpaceBefore: pendingSpace,
        });
    }

    const slices: RawTokenSlice[] = [];
    for (const grp of groups) {
        if (!grp.isCjk) {
            // 英文 / 拉丁 / 数字词：整词保持单个不可拆分 Token（若单个极端超长无空格串 > 22 字符则按 14 字符安全分段）
            const spanLen = grp.gEnd - grp.gStart;
            if (spanLen <= 22) {
                slices.push({
                    text: fullGraphemes.slice(grp.gStart, grp.gEnd).join(''),
                    gStart: grp.gStart,
                    gEnd: grp.gEnd,
                    charStartOffset: graphemeCodeOffsets[grp.gStart] ?? 0,
                    charEndOffset: graphemeCodeOffsets[grp.gEnd] ?? fullText.length,
                    wordIndex: grp.wordIndex,
                    isWholeWord: true,
                    hasSpaceBefore: grp.hasSpaceBefore,
                });
            } else {
                for (let s = grp.gStart; s < grp.gEnd; s += 14) {
                    const e = Math.min(grp.gEnd, s + 14);
                    slices.push({
                        text: fullGraphemes.slice(s, e).join(''),
                        gStart: s,
                        gEnd: e,
                        charStartOffset: graphemeCodeOffsets[s] ?? 0,
                        charEndOffset: graphemeCodeOffsets[e] ?? fullText.length,
                        wordIndex: grp.wordIndex,
                        isWholeWord: true,
                        hasSpaceBefore: s === grp.gStart ? grp.hasSpaceBefore : false,
                    });
                }
            }
        } else {
            // CJK 词：每个汉字为一个独立运动字牌，若词尾粘了标点（如「光，」）则标点附着在末字或独立成窄牌
            for (let gi = grp.gStart; gi < grp.gEnd; gi += 1) {
                const ch = fullGraphemes[gi];
                if (ch.trim().length === 0) continue;
                slices.push({
                    text: ch,
                    gStart: gi,
                    gEnd: gi + 1,
                    charStartOffset: graphemeCodeOffsets[gi] ?? 0,
                    charEndOffset: graphemeCodeOffsets[gi + 1] ?? fullText.length,
                    wordIndex: grp.wordIndex,
                    isWholeWord: false,
                    hasSpaceBefore: gi === grp.gStart ? grp.hasSpaceBefore : false,
                });
            }
        }
    }

    return slices;
};

interface PreparedLumiereToken {
    text: string;
    graphemeCount: number;
    isWholeWord: boolean;
    hasSpaceBefore: boolean;
    wordIndex: number;
    wordScale: number;
    wordJagM: number;
    startTime: number;
    endTime: number;
    subTimings: GraphemeTiming[];
    keywordColor: string | null;
    rasterHero: SpatialSingleLineRaster;
    rasterNeighbor: SpatialSingleLineRaster;
    scatterX: number;
    scatterY: number;
    scatterZ: number;
    scatterRot: number;
    c1X: number;
    c1Y: number;
    c2X: number;
    c2Y: number;
    flightDelay: number;
    flightDuration: number;
    flightSpin: number;
    floatPhase: number;
    driftDx: number;
    driftDy: number;
    driftDz: number;
    driftSpin: number;
}

interface LumiereBlockLayout {
    offsetsX: number[];
    offsetsY: number[];
    fitScale: number;
    spanWidthM: number;
    spanHeightM: number;
    rowCount: number;
}

interface PreparedLumiereLine {
    index: number;
    line: Line;
    endTime: number;
    hasMultiLetterLatin: boolean;
    tokens: PreparedLumiereToken[];
    heroHorizLayout: LumiereBlockLayout;
    heroVertLayout: LumiereBlockLayout;
    neighborLayout: LumiereBlockLayout;
    crossedUpperSlot: { dxM: number; dyM: number; rotZ: number };
    crossedLowerSlot: { dxM: number; dyM: number; rotZ: number };
    lastRenderedVertical: boolean;
}

/** 横排零重叠单行/均衡双行排版器（严格输出配套 fitScale 供渲染帧同步缩放 mesh.scale） */
const buildHorizontalTokenLayout = (
    tokens: PreparedLumiereToken[],
    isHero: boolean,
    fontPx: number,
    maxSpanM: number,
): LumiereBlockLayout => {
    if (tokens.length === 0) {
        return { offsetsX: [], offsetsY: [], fitScale: 1, spanWidthM: 0, spanHeightM: 0.14, rowCount: 1 };
    }

    // 预留 1.055 倍的正唱呼吸膨胀余量，确保词块在峰值脉冲时也绝不相碰
    const pulseGuard = isHero ? 1.055 : 1.02;
    const widthsM = tokens.map((tk) => {
        const r = isHero ? tk.rasterHero : tk.rasterNeighbor;
        const s = isHero ? tk.wordScale : (0.86 + (tk.wordScale - 1) * 0.45);
        return Math.max(0.016, r.textWidthPx * STAGE_PX_TO_METER * s * pulseGuard);
    });

    const gapBeforeM = tokens.map((tk, idx) => {
        if (idx === 0) return 0;
        const prev = tokens[idx - 1];
        const sPrev = isHero ? prev.wordScale : (0.86 + (prev.wordScale - 1) * 0.45);
        const sCurr = isHero ? tk.wordScale : (0.86 + (tk.wordScale - 1) * 0.45);
        const meanS = 0.5 * (sPrev + sCurr);

        if (tk.hasSpaceBefore) {
            // 英文词间标准空格宽度 + 重点词放大呼吸保护
            return Math.max(0.36, 0.34 * meanS) * fontPx * STAGE_PX_TO_METER;
        }
        if (prev.isWholeWord !== tk.isWholeWord) {
            // 中英无空格交界处留出自然视觉间隙
            return 0.20 * meanS * fontPx * STAGE_PX_TO_METER;
        }
        if (prev.wordIndex !== tk.wordIndex) {
            // CJK 相邻不同语义词微呼吸间隙
            return 0.13 * meanS * fontPx * STAGE_PX_TO_METER;
        }
        // CJK 同一词内部紧凑连贯字距
        return 0.045 * meanS * fontPx * STAGE_PX_TO_METER;
    });

    const measureRangeWidth = (start: number, end: number): number => {
        let sum = 0;
        for (let i = start; i < end; i += 1) {
            sum += widthsM[i] + (i > start ? gapBeforeM[i] : 0);
        }
        return sum;
    };

    const singleWidth = measureRangeWidth(0, tokens.length);
    const rowRanges: Array<[number, number]> = [];

    if (tokens.length >= 2 && singleWidth * SINGLE_ROW_MIN_FIT > maxSpanM) {
        // 对齐 2D lineWrap.ts：以 Token 为不可拆原子（英文绝不词中断行），寻找最均衡的双行切分点
        let bestSplit = 1;
        let bestMaxRowW = Number.POSITIVE_INFINITY;
        for (let split = 1; split < tokens.length; split += 1) {
            const w0 = measureRangeWidth(0, split);
            const w1 = measureRangeWidth(split, tokens.length);
            const worst = Math.max(w0, w1);
            if (worst < bestMaxRowW) {
                bestMaxRowW = worst;
                bestSplit = split;
            }
        }
        rowRanges.push([0, bestSplit], [bestSplit, tokens.length]);
    } else {
        rowRanges.push([0, tokens.length]);
    }

    const rowWidths = rowRanges.map(([s, e]) => measureRangeWidth(s, e));
    const maxRowW = Math.max(...rowWidths, 1e-4);
    const fitScale = maxRowW > maxSpanM ? (maxSpanM / maxRowW) : 1.0;

    const rowCount = rowRanges.length;
    const rowPitchM = 1.60 * fontPx * STAGE_PX_TO_METER * fitScale;
    const jagDamp = rowCount > 1 ? 0.42 : (isHero ? 0.72 : 0.38);

    const offsetsX = new Array<number>(tokens.length).fill(0);
    const offsetsY = new Array<number>(tokens.length).fill(0);

    rowRanges.forEach(([s, e], rIdx) => {
        const scaledRowW = rowWidths[rIdx] * fitScale;
        const rowCenterY = ((rowCount - 1) * 0.5 - rIdx) * rowPitchM;
        let cursor = -scaledRowW * 0.5;
        for (let i = s; i < e; i += 1) {
            if (i > s) {
                cursor += gapBeforeM[i] * fitScale;
            }
            const w = widthsM[i] * fitScale;
            offsetsX[i] = cursor + w * 0.5;
            offsetsY[i] = rowCenterY + tokens[i].wordJagM * jagDamp * fitScale;
            cursor += w;
        }
    });

    const spanWidthM = maxRowW * fitScale;
    const spanHeightM = (rowCount - 1) * rowPitchM + fontPx * 1.35 * STAGE_PX_TO_METER * fitScale;

    return {
        offsetsX,
        offsetsY,
        fitScale,
        spanWidthM,
        spanHeightM,
        rowCount,
    };
};

/** 纯 CJK 竖排零重叠单列/右起双列排版器（含多字母英文词的句子会自动走横排双行保护） */
const buildVerticalCjkLayout = (
    tokens: PreparedLumiereToken[],
    fontPx: number,
    maxColSpanM: number,
): LumiereBlockLayout => {
    if (tokens.length === 0) {
        return { offsetsX: [], offsetsY: [], fitScale: 1, spanWidthM: 0.14, spanHeightM: 0, rowCount: 1 };
    }

    const heightsM = tokens.map(tk => fontPx * tk.wordScale * 1.12 * STAGE_PX_TO_METER);
    const gapBeforeY = tokens.map((tk, idx) => {
        if (idx === 0) return 0;
        const prev = tokens[idx - 1];
        const meanS = 0.5 * (prev.wordScale + tk.wordScale);
        return (prev.wordIndex !== tk.wordIndex ? 0.15 : 0.05) * meanS * fontPx * STAGE_PX_TO_METER;
    });

    const measureColH = (start: number, end: number): number => {
        let sum = 0;
        for (let i = start; i < end; i += 1) {
            sum += heightsM[i] + (i > start ? gapBeforeY[i] : 0);
        }
        return sum;
    };

    const singleH = measureColH(0, tokens.length);
    const colRanges: Array<[number, number]> = [];
    if (tokens.length >= 4 && singleH * SINGLE_ROW_MIN_FIT > maxColSpanM) {
        let bestSplit = Math.ceil(tokens.length * 0.5);
        let bestMaxH = Number.POSITIVE_INFINITY;
        for (let split = 1; split < tokens.length; split += 1) {
            const worst = Math.max(measureColH(0, split), measureColH(split, tokens.length));
            if (worst < bestMaxH) {
                bestMaxH = worst;
                bestSplit = split;
            }
        }
        colRanges.push([0, bestSplit], [bestSplit, tokens.length]);
    } else {
        colRanges.push([0, tokens.length]);
    }

    const colHeights = colRanges.map(([s, e]) => measureColH(s, e));
    const maxColH = Math.max(...colHeights, 1e-4);
    const fitScale = maxColH > maxColSpanM ? (maxColSpanM / maxColH) : 1.0;

    const colCount = colRanges.length;
    const colPitchM = 1.66 * fontPx * STAGE_PX_TO_METER * fitScale;
    const offsetsX = new Array<number>(tokens.length).fill(0);
    const offsetsY = new Array<number>(tokens.length).fill(0);

    // 竖排右起：第 0 列在右侧 (+colPitch/2)，第 1 列在左侧 (-colPitch/2)
    colRanges.forEach(([s, e], cIdx) => {
        const scaledColH = colHeights[cIdx] * fitScale;
        const colCenterX = ((colCount - 1) * 0.5 - cIdx) * colPitchM;
        let cursorTop = scaledColH * 0.5;
        for (let i = s; i < e; i += 1) {
            if (i > s) {
                cursorTop -= gapBeforeY[i] * fitScale;
            }
            const h = heightsM[i] * fitScale;
            offsetsX[i] = colCenterX + tokens[i].wordJagM * 0.55 * fitScale;
            offsetsY[i] = cursorTop - h * 0.5;
            cursorTop -= h;
        }
    });

    return {
        offsetsX,
        offsetsY,
        fitScale,
        spanWidthM: (colCount - 1) * colPitchM + fontPx * 1.35 * STAGE_PX_TO_METER * fitScale,
        spanHeightM: maxColH * fitScale,
        rowCount: colCount,
    };
};

/** 计算整词内部在当前播放时刻的 UV 水平受光前沿坐标 [0..1.08] */
const resolveWholeWordLitProgressU = (
    token: PreparedLumiereToken,
    raster: SpatialSingleLineRaster,
    songSec: number,
): { litEdgeU: number; activeCharFracU: number } => {
    const padRatio = raster.padPx / Math.max(1, raster.paddedWidthPx);
    if (songSec <= token.startTime) {
        return { litEdgeU: Math.max(0, padRatio - 0.03), activeCharFracU: padRatio };
    }
    if (songSec >= token.endTime) {
        return { litEdgeU: 1.08, activeCharFracU: 1 - padRatio };
    }

    const centers = raster.graphemeCenterU;
    const timings = token.subTimings;
    const count = Math.min(centers.length, timings.length);
    if (count <= 1) {
        const p = (songSec - token.startTime) / Math.max(0.05, token.endTime - token.startTime);
        const u = padRatio + (1 - padRatio * 2) * THREE.MathUtils.clamp(p, 0, 1);
        return { litEdgeU: u, activeCharFracU: u };
    }

    for (let i = 0; i < count; i += 1) {
        const gt = timings[i];
        const cStart = Math.max(token.startTime, gt.startTime);
        const cEnd = Math.max(cStart + 0.004, gt.endTime);
        const leftEdge = i === 0 ? padRatio : (centers[i - 1] + centers[i]) * 0.5;
        const rightEdge = i + 1 < count ? (centers[i] + centers[i + 1]) * 0.5 : (1 - padRatio);

        if (songSec < cStart) {
            return { litEdgeU: leftEdge, activeCharFracU: centers[i] };
        }
        if (songSec <= cEnd) {
            const p = (songSec - cStart) / (cEnd - cStart);
            const u = leftEdge + (rightEdge - leftEdge) * p;
            return { litEdgeU: u, activeCharFracU: u };
        }
    }

    return { litEdgeU: 1.08, activeCharFracU: 1 - padRatio };
};

/** 计算 Token 从散落漂浮起点 (sx, sy, sz) 沿三次贝塞尔弧线聚拢到成词目标点 (tx, ty, tz) 的三维位置 */
const evalCubicGather3D = (
    sx: number,
    sy: number,
    sz: number,
    tx: number,
    ty: number,
    tz: number,
    c1x: number,
    c1y: number,
    c2x: number,
    c2y: number,
    progress01: number,
): { x: number; y: number; z: number } => {
    const s = easeInOutCubic(progress01);
    const u = 1 - s;
    const b0 = u * u * u;
    const b1 = 3 * u * u * s;
    const b2 = 3 * u * s * s;
    const b3 = s * s * s;
    return {
        x: b0 * sx + b1 * (sx + c1x) + b2 * (tx + c2x) + b3 * tx,
        y: b0 * sy + b1 * (sy + c1y) + b2 * (ty + c2y) + b3 * ty,
        z: sx === tx && sy === ty ? tz : (sz + (tz - sz) * s),
    };
};

const _dummyMote = new THREE.Object3D();
const _moteColor = new THREE.Color();
const _litBodyCol = new THREE.Color();
const _unlitBodyCol = new THREE.Color();
const _glowTintCol = new THREE.Color();
const _kwCol = new THREE.Color();
const _starWhite = new THREE.Color(1, 1, 1);

export interface SpatialLumiereStageProps {
    visualizerProps: VisualizerSharedProps;
}

export const SpatialLumiereStage: React.FC<SpatialLumiereStageProps> = ({
    visualizerProps,
}) => {
    const {
        currentTime,
        currentLineIndex,
        lines,
        duration,
        seed = 'lumiere',
        theme,
        subtitleTheme,
        audioBands,
        showText = true,
        lyricsFontScale = 1,
        subtitleFontScale = 1,
        subtitleOverlayOpacity,
        subtitleOverlayBackground,
        subtitleUpcomingLyricsBlur,
        hideTranslationSubtitle = false,
        subtitleOverlayLayout,
        staticMode = false,
        paused = false,
        lumiereTuning: rawTuning,
    } = visualizerProps;

    const tuning: LumiereTuning = rawTuning ?? DEFAULT_LUMIERE_TUNING;
    const {
        activeLine,
        recentCompletedLine,
        nextLines,
    } = useVisualizerRuntime({
        currentTime,
        currentLineIndex,
        lines,
        getLineEndTime: getLineRenderEndTime,
    });

    const seamlessOn = tuning.seamlessTransitions ?? true;
    const program = useMemo(
        () => compileLumiereProgram(lines, seed, {}, { duration, seamless: seamlessOn }),
        [lines, seed, duration, seamlessOn],
    );

    const allShots = useMemo(() => {
        const list: Array<{
            kind: string;
            startTime: number;
            endTime: number;
            typography: WindowTypography;
            rig: LightRig;
        }> = [];
        const rng = createRng(`${String(seed)}:spatial-rig`);
        program.paragraphs.forEach((p) => {
            p.shots.forEach((s) => {
                const prof = profileOf(s.kind);
                const builtRig = prof.light({
                    aspect: STAGE_ASPECT,
                    random: rng,
                });
                list.push({
                    kind: s.kind,
                    startTime: s.startTime,
                    endTime: s.endTime,
                    typography: prof.typography,
                    rig: builtRig,
                });
            });
        });
        if (list.length === 0) {
            const fallbackProf = profileOf('zenith-shaft');
            list.push({
                kind: 'zenith-shaft',
                startTime: 0,
                endTime: 9999,
                typography: fallbackProf.typography,
                rig: fallbackProf.light({
                    aspect: STAGE_ASPECT,
                    random: createRng(String(seed)),
                }),
            });
        }
        return list;
    }, [program, seed]);

    const rasterCache = useMemo(() => new SpatialTextRasterCache(360), []);
    const sharedPlaneGeom = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
    const starTex = useMemo(() => createFourPointStarTexture(), []);
    const moteTex = useMemo(() => createSoftMoteTexture(), []);
    const viewfinderGeom = useMemo(() => buildViewfinderGeometry(), []);
    const protractorData = useMemo(() => buildProtractorHaloGeometry(), []);

    const fontStack = useMemo(() => resolveThemeFontStack(theme), [theme]);
    const fontWeight = useMemo(() => resolveThemeFontWeight(theme, 500), [theme]);
    const scaleFactor = Math.min(1.30, Math.max(0.78, lyricsFontScale));
    const heroFontPx = Math.round(50 * scaleFactor);
    const neighborFontPx = Math.round(28 * scaleFactor);

    const glyphMeshRefs = useRef<Array<THREE.Mesh | null>>(GLYPH_POOL_INDICES.map(() => null));
    const glyphMaterials = useMemo(
        () => GLYPH_POOL_INDICES.map(() => createSpatialTextMaterial()),
        [],
    );

    const volumetricUniforms = useMemo(() => ({
        uBeamA: { value: Array.from({ length: MAX_BEAMS }, () => new THREE.Vector4()) },
        uBeamB: { value: Array.from({ length: MAX_BEAMS }, () => new THREE.Vector4()) },
        uBeamC: { value: Array.from({ length: MAX_BEAMS }, () => new THREE.Vector4()) },
        uBeamD: { value: Array.from({ length: MAX_BEAMS }, () => new THREE.Vector4()) },
        uBeamE: { value: Array.from({ length: MAX_BEAMS }, () => new THREE.Vector4()) },
        uBeamF: { value: Array.from({ length: MAX_BEAMS }, () => new THREE.Vector4()) },
        uFrame: { value: new THREE.Vector4(STAGE_ASPECT, 0, 0, 4) },
        uFog: { value: new THREE.Vector4(1, 0.14, 0.008, -0.04) },
        uLightColor: { value: new THREE.Color('#ffdc9e') },
        uGlare: { value: new THREE.Vector4(STAGE_ASPECT * 0.5, 0.0, 0.16, 0.65) },
        uShield: { value: new THREE.Vector4(STAGE_ASPECT * 0.5, 0.52, 0.45, 0.12) },
        uShieldStrength: { value: 0.36 },
        uSoftKnee: { value: 0.85 },
    }), []);

    const volumetricMat = useMemo(() => new THREE.ShaderMaterial({
        vertexShader: VOLUMETRIC_VERT,
        fragmentShader: VOLUMETRIC_FRAG,
        uniforms: volumetricUniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        toneMapped: false,
    }), [volumetricUniforms]);

    const volumetricPlaneGeom = useMemo(
        () => new THREE.PlaneGeometry(STAGE_H_M * STAGE_ASPECT * 1.54, STAGE_H_M * 1.54),
        [],
    );

    const motesSeeds = useMemo(() => {
        const rng = createRng(`${String(seed)}:motes-3d`);
        return Array.from({ length: MOTE_COUNT }, () => ({
            x0: (rng() - 0.5) * 2.55,
            y0: (rng() - 0.5) * 1.58 + STAGE_CENTER_Y,
            z0: -1.94 - rng() * 0.96,
            size: 0.009 + rng() * 0.017,
            speedY: 0.025 + rng() * 0.045,
            swirlAmp: 0.03 + rng() * 0.05,
            swirlFreq: 0.35 + rng() * 0.45,
            phase: rng() * Math.PI * 2,
        }));
    }, [seed]);
    const motesInstancedRef = useRef<THREE.InstancedMesh>(null);
    const motesMat = useMemo(() => new THREE.MeshBasicMaterial({
        map: moteTex,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
    }), [moteTex]);

    const trailPositions = useMemo(() => new Float32Array((TRAIL_SEGMENTS + 1) * 3), []);
    const trailColors = useMemo(() => new Float32Array((TRAIL_SEGMENTS + 1) * 3), []);
    const trailGeom = useMemo(() => {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(trailPositions, 3));
        g.setAttribute('color', new THREE.BufferAttribute(trailColors, 3));
        return g;
    }, [trailPositions, trailColors]);
    const trailMat = useMemo(() => new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
    }), []);
    const trailLineObj = useMemo(() => {
        const line = new THREE.Line(trailGeom, trailMat);
        line.renderOrder = 30;
        return line;
    }, [trailGeom, trailMat]);

    const viewfinderMat = useMemo(() => new THREE.LineBasicMaterial({
        color: '#f5d79c',
        transparent: true,
        opacity: 0.38,
        depthWrite: false,
    }), []);
    const viewfinderLinesObj = useMemo(() => {
        const segs = new THREE.LineSegments(viewfinderGeom, viewfinderMat);
        segs.position.set(0, STAGE_CENTER_Y + 0.02, Z_VIEWFINDER);
        segs.renderOrder = 46;
        return segs;
    }, [viewfinderGeom, viewfinderMat]);

    const protractorMat = useMemo(() => new THREE.LineBasicMaterial({
        color: '#f5d79c',
        transparent: true,
        opacity: 0.32,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
    }), []);
    const protractorLinesObj = useMemo(() => {
        const segs = new THREE.LineSegments(protractorData.geom, protractorMat);
        segs.position.set(0, 0, Z_PROTRACTOR);
        segs.renderOrder = 10;
        return segs;
    }, [protractorData.geom, protractorMat]);

    const starFlashMeshRefs = useRef<Array<THREE.Mesh | null>>([]);
    const starFlashMatRefs = useRef<Array<THREE.MeshBasicMaterial | null>>([]);
    const sparkleRef = useRef<THREE.Mesh>(null);
    const sparkleMatRef = useRef<THREE.MeshBasicMaterial>(null);
    const spotRef = useRef<THREE.Mesh>(null);
    const spotMatRef = useRef<THREE.MeshBasicMaterial>(null);
    const spotPosRef = useRef<{ x: number; y: number; initialized: boolean }>({
        x: 0,
        y: STAGE_CENTER_Y,
        initialized: false,
    });

    useEffect(() => () => {
        rasterCache.disposeAll();
        sharedPlaneGeom.dispose();
        starTex.dispose();
        moteTex.dispose();
        viewfinderGeom.dispose();
        viewfinderMat.dispose();
        protractorData.geom.dispose();
        protractorMat.dispose();
        volumetricPlaneGeom.dispose();
        volumetricMat.dispose();
        motesMat.dispose();
        trailGeom.dispose();
        trailMat.dispose();
        glyphMaterials.forEach(m => m.dispose());
    }, [
        rasterCache,
        sharedPlaneGeom,
        starTex,
        moteTex,
        viewfinderGeom,
        viewfinderMat,
        protractorData.geom,
        protractorMat,
        volumetricPlaneGeom,
        volumetricMat,
        motesMat,
        trailGeom,
        trailMat,
        glyphMaterials,
    ]);

    // 3. 构建每行的中英混合语义运动单元（英文整词原子 / CJK 单字）、双行零重叠排版及漂浮聚词轨迹
    const preparedCacheRef = useRef<Map<string, PreparedLumiereLine>>(new Map());
    useEffect(() => {
        preparedCacheRef.current.clear();
    }, [lines, heroFontPx, neighborFontPx, fontStack, fontWeight, tuning.keywordColors, theme.wordColors, seed]);

    const getPreparedLine = (lineIdx: number): PreparedLumiereLine | null => {
        if (lineIdx < 0 || lineIdx >= lines.length) return null;
        const line = lines[lineIdx];
        const rawText = line.fullText?.trim();
        if (!rawText) return null;

        const segKey = line.wordSegments
            ? line.wordSegments.map(s => s.length).join(',')
            : (line.autoWordSegments ? `a${line.autoWordSegments.map(s => s.length).join(',')}` : '');
        const cacheKey = `V3_TOK|${lineIdx}|${heroFontPx}|${segKey}|${rawText}`;
        const hit = preparedCacheRef.current.get(cacheKey);
        if (hit) return hit;

        const fullGraphemes = splitLyricGraphemes(line.fullText);
        const words = segmentWords(line);
        const wordSeed = `${String(seed)}:${lineIdx}:${line.fullText}`;
        const rawWordScales = wordScales(words, wordSeed);
        // 保留 2D 词级大小节奏（虚词小、重点实词大），适度收敛极值确保 VR 舒适阅读
        const clampedWordScales = rawWordScales.map(s => THREE.MathUtils.clamp(0.76 + (s - 1.0) * 0.54, 0.70, 1.30));
        const rawWordJags = wordJags(words, rawWordScales, wordSeed);

        const timeline = buildLineGraphemeTimeline(line);
        const colorRanges = tuning.keywordColors
            ? buildWordColorRanges(line.fullText, theme.wordColors)
            : [];

        const heroFontSpec = `${fontWeight} ${heroFontPx}px ${fontStack}`;
        const neighborFontSpec = `${fontWeight} ${neighborFontPx}px ${fontStack}`;
        const rng = createRng(`${String(seed)}:line-gather:${lineIdx}`);

        const wordClusterCenters = words.map(() => {
            const ang = rng() * Math.PI * 2;
            const rad = 0.20 + rng() * 0.34;
            return {
                cx: Math.cos(ang) * rad * 1.22,
                cy: Math.sin(ang) * rad * 0.76,
                cz: (rng() - 0.5) * 0.20,
                baseDelay: rng() * 0.22,
            };
        });

        const tokenSlices = buildMotionTokenSlices(line.fullText, fullGraphemes, words).slice(0, MAX_GLYPH_POOL - 8);
        const lineEndFallback = Math.max(line.startTime + 0.28, getLineRenderEndTime(line));
        const tokens: PreparedLumiereToken[] = [];
        let hasMultiLetterLatin = false;

        for (let ti = 0; ti < tokenSlices.length; ti += 1) {
            const sl = tokenSlices[ti];
            const gCount = Math.max(1, sl.gEnd - sl.gStart);
            if (sl.isWholeWord && gCount > 1) {
                hasMultiLetterLatin = true;
            }

            const wIdx = Math.max(0, Math.min(words.length - 1, sl.wordIndex));
            const wScale = clampedWordScales[wIdx] ?? 1;
            const wJagM = (rawWordJags[wIdx] ?? 0) * heroFontPx * STAGE_PX_TO_METER * 0.52;
            const cluster = wordClusterCenters[wIdx] ?? { cx: 0, cy: 0, cz: 0, baseDelay: 0 };

            let kwCol: string | null = null;
            for (let r = 0; r < colorRanges.length; r += 1) {
                if (sl.charStartOffset < colorRanges[r].endOffset && sl.charEndOffset > colorRanges[r].startOffset) {
                    kwCol = colorRanges[r].color;
                    break;
                }
            }

            const subTimings = timeline.slice(sl.gStart, sl.gEnd);
            const firstT = subTimings[0];
            const lastT = subTimings[subTimings.length - 1];
            const startTime = firstT?.startTime ?? line.startTime;
            const endTime = Math.max(startTime + 0.06, lastT?.endTime ?? lineEndFallback);

            const rasterHero = rasterCache.getSingleLine({
                text: sl.text,
                fontSpec: heroFontSpec,
                fontPx: heroFontPx,
            });
            const rasterNeighbor = rasterCache.getSingleLine({
                text: sl.text,
                fontSpec: neighborFontSpec,
                fontPx: neighborFontPx,
            });

            const localScatterAng = rng() * Math.PI * 2;
            const localScatterDist = sl.isWholeWord ? (0.04 + rng() * 0.14) : (0.09 + rng() * 0.22);
            const scatterX = cluster.cx + Math.cos(localScatterAng) * localScatterDist;
            const scatterY = cluster.cy + Math.sin(localScatterAng) * localScatterDist;
            const scatterZ = cluster.cz + (rng() - 0.5) * 0.14;
            const scatterRot = (rng() - 0.5) * (sl.isWholeWord ? 0.48 : 0.85);

            const a1 = rng() * Math.PI * 2;
            const a2 = a1 + Math.PI * (rng() < 0.5 ? 0.5 : 1.5) + (rng() - 0.5) * 0.8;
            const m1 = 0.14 + rng() * 0.24;
            const m2 = 0.08 + rng() * 0.18;
            const duration = 0.48 + rng() * 0.34;
            const delay = Math.min(1 - duration, cluster.baseDelay + rng() * 0.18);

            const upDriftAngle = Math.PI * 0.5 + (rng() - 0.5) * 1.55;
            const driftSpeed = 0.052 + rng() * 0.062;

            tokens.push({
                text: sl.text,
                graphemeCount: gCount,
                isWholeWord: sl.isWholeWord,
                hasSpaceBefore: sl.hasSpaceBefore,
                wordIndex: wIdx,
                wordScale: wScale,
                wordJagM: wJagM,
                startTime,
                endTime,
                subTimings,
                keywordColor: kwCol,
                rasterHero,
                rasterNeighbor,
                scatterX,
                scatterY,
                scatterZ,
                scatterRot,
                c1X: Math.cos(a1) * m1,
                c1Y: Math.sin(a1) * m1,
                c2X: Math.cos(a2) * m2,
                c2Y: Math.sin(a2) * m2,
                flightDelay: delay,
                flightDuration: duration,
                flightSpin: (rng() - 0.5) * (sl.isWholeWord ? 0.88 : 1.45),
                floatPhase: rng() * Math.PI * 2,
                driftDx: Math.cos(upDriftAngle) * driftSpeed,
                driftDy: Math.sin(upDriftAngle) * driftSpeed,
                driftDz: (rng() - 0.5) * 0.04,
                driftSpin: (rng() - 0.5) * (sl.isWholeWord ? 0.38 : 0.65),
            });
        }

        const heroHorizLayout = buildHorizontalTokenLayout(tokens, true, heroFontPx, 2.16);
        const neighborLayout = buildHorizontalTokenLayout(tokens, false, neighborFontPx, 1.44);
        // 含多字母英文词时，竖排镜头自动保持水平双行/错落整词排布，绝不将英文单词竖压叠字
        const heroVertLayout = hasMultiLetterLatin
            ? heroHorizLayout
            : buildVerticalCjkLayout(tokens, heroFontPx, 0.96);

        const upSide = rng() < 0.5 ? -1 : 1;
        const crossedUpperSlot = {
            dxM: upSide * (0.42 + rng() * 0.28),
            dyM: 0.33 + rng() * 0.12,
            rotZ: (rng() - 0.5) * 0.15,
        };
        const crossedLowerSlot = {
            dxM: -upSide * (0.38 + rng() * 0.26),
            dyM: -(0.32 + rng() * 0.11),
            rotZ: (rng() - 0.5) * 0.13,
        };

        const built: PreparedLumiereLine = {
            index: lineIdx,
            line,
            endTime: Math.max(line.startTime + 0.3, getLineRenderEndTime(line)),
            hasMultiLetterLatin,
            tokens,
            heroHorizLayout,
            heroVertLayout,
            neighborLayout,
            crossedUpperSlot,
            crossedLowerSlot,
            lastRenderedVertical: false,
        };
        preparedCacheRef.current.set(cacheKey, built);
        return built;
    };

    // 空闲帧预热后续两句的整词/单字 Token 贴图（与真实渲染粒度 100% 同构）
    useEffect(() => {
        const baseIdx = Math.max(0, currentLineIndex);
        const heroFontSpec = `${fontWeight} ${heroFontPx}px ${fontStack}`;
        const neighborFontSpec = `${fontWeight} ${neighborFontPx}px ${fontStack}`;
        for (let step = 1; step <= 2; step += 1) {
            const futureLine = lines[baseIdx + step];
            if (!futureLine?.fullText?.trim()) continue;
            const fg = splitLyricGraphemes(futureLine.fullText);
            const wds = segmentWords(futureLine);
            const slices = buildMotionTokenSlices(futureLine.fullText, fg, wds).slice(0, MAX_GLYPH_POOL - 8);
            slices.forEach((sl) => {
                if (!sl.text.trim()) return;
                rasterCache.enqueueSingleLinePrewarm({
                    text: sl.text,
                    fontSpec: heroFontSpec,
                    fontPx: heroFontPx,
                });
                rasterCache.enqueueSingleLinePrewarm({
                    text: sl.text,
                    fontSpec: neighborFontSpec,
                    fontPx: neighborFontPx,
                });
            });
        }
    }, [currentLineIndex, lines, fontStack, fontWeight, heroFontPx, neighborFontPx, rasterCache]);

    const lastLineSwitchRef = useRef<{ index: number; enteredAtSec: number; fromX: number; fromY: number }>({
        index: -1,
        enteredAtSec: -10,
        fromX: 0.42,
        fromY: -0.28,
    });
    const smoothedBassRef = useRef(0);
    const animClockRef = useRef(0);

    // 4. 单一 90Hz 渲染循环
    useFrame((state, delta) => {
        const dt = Math.min(Math.max(delta, 0.001), 0.08);
        rasterCache.pumpPrewarm(state.gl, 1.25);

        const songSec = currentTime.get();
        if (!paused && !staticMode) {
            animClockRef.current += dt;
        }
        const tClock = animClockRef.current;

        const themeMix = Math.min(1, Math.max(0, tuning.themeColorMix ?? 0.35));
        const themePrimRgb = rgbOf(theme.primaryColor || '#ffdc9e', CHAMPAGNE);
        const lightRgb: Rgb = mixRgb(CHAMPAGNE, themePrimRgb, themeMix * 0.65);
        const litRgb: Rgb = mixRgb(WHITE, lightRgb, 0.24);
        const unlitRgb: Rgb = mixRgb([0.52, 0.50, 0.48], lightRgb, 0.28);

        _litBodyCol.setRGB(litRgb[0], litRgb[1], litRgb[2]);
        _unlitBodyCol.setRGB(unlitRgb[0], unlitRgb[1], unlitRgb[2]);
        _glowTintCol.setRGB(lightRgb[0], lightRgb[1], lightRgb[2]);

        const rawBass = audioBands ? Math.min(1, Math.max(0, audioBands.bass.get() / 255)) : 0;
        const audioResp = Math.min(2, Math.max(0, tuning.audioResponse ?? 1));
        smoothedBassRef.current = THREE.MathUtils.damp(
            smoothedBassRef.current,
            Math.min(1.0, rawBass * audioResp * 0.72),
            6.5,
            dt,
        );

        let activeShotIdx = 0;
        for (let i = 0; i < allShots.length; i += 1) {
            if (songSec >= allShots[i].startTime) activeShotIdx = i;
            else break;
        }
        const curShot = allShots[activeShotIdx];
        const prevShot = activeShotIdx > 0 ? allShots[activeShotIdx - 1] : null;
        const handoffSpan = 0.95;
        const sinceShotStart = Math.max(0, songSec - curShot.startTime);
        const handoffMix = prevShot && sinceShotStart < handoffSpan
            ? THREE.MathUtils.smoothstep(sinceShotStart / handoffSpan, 0, 1)
            : 1.0;

        const baseLightGain = Math.min(1.40, Math.max(0.25, tuning.lightIntensity ?? 1)) * (tuning.textOnly ? 0 : 0.84);
        const activeBeams: ResolvedBeam[] = [];

        if (!tuning.textOnly) {
            const curBeams = resolveBeams(curShot.rig, songSec, STAGE_ASPECT, {
                intensity: baseLightGain * handoffMix,
                bass: smoothedBassRef.current,
                color: lightRgb,
                local: sinceShotStart,
            });
            activeBeams.push(...curBeams);

            if (prevShot && handoffMix < 0.995 && activeBeams.length < MAX_BEAMS) {
                const prevBeams = resolveBeams(prevShot.rig, songSec, STAGE_ASPECT, {
                    intensity: baseLightGain * (1 - handoffMix),
                    bass: smoothedBassRef.current,
                    color: lightRgb,
                });
                for (let i = 0; i < prevBeams.length && activeBeams.length < MAX_BEAMS; i += 1) {
                    activeBeams.push(prevBeams[i]);
                }
            }
        }

        // 与 Shader 同步放宽 CPU 光束发散张角，使宽角发散光雾扫到的两侧字素与浮尘也能自然受光渐亮
        const dispersedCpuBeams: ResolvedBeam[] = activeBeams.map(b => ({
            ...b,
            halfWidth: Math.max(b.halfWidth, 0.042),
            tanSpread: b.tanSpread >= 0 ? Math.max(b.tanSpread * 1.85, 0.28) : b.tanSpread * 1.35,
            softness: Math.max(b.softness, 0.72),
        }));

        for (let i = 0; i < MAX_BEAMS; i += 1) {
            const b = activeBeams[i];
            if (b) {
                volumetricUniforms.uBeamA.value[i].set(b.ox, b.oy, b.dx, b.dy);
                volumetricUniforms.uBeamB.value[i].set(b.halfWidth, b.tanSpread, b.softness, b.length);
                volumetricUniforms.uBeamC.value[i].set(b.intensity, b.streaks, b.streakFreq, b.streakPhase);
                volumetricUniforms.uBeamD.value[i].set(b.r, b.g, b.b, b.core);
                volumetricUniforms.uBeamE.value[i].set(b.goboPattern, b.goboFreq, b.goboDuty, b.goboPhase);
                volumetricUniforms.uBeamF.value[i].set(b.spectrum, b.reach, 0, 0);
            } else {
                volumetricUniforms.uBeamC.value[i].set(0, 0, 0, 0);
            }
        }
        volumetricUniforms.uFrame.value.set(
            STAGE_ASPECT,
            tClock,
            activeBeams.length,
            Math.min(4, Math.max(2, tuning.fogOctaves ?? 4)),
        );
        volumetricUniforms.uFog.value.set(
            Math.min(1.6, Math.max(0, tuning.fogDensity ?? 1)),
            0.16,
            curShot.rig.fog.driftX,
            curShot.rig.fog.driftY,
        );
        volumetricUniforms.uLightColor.value.copy(_glowTintCol);
        if (curShot.rig.glare && !tuning.textOnly) {
            volumetricUniforms.uGlare.value.set(
                curShot.rig.glare.x * STAGE_ASPECT,
                curShot.rig.glare.y,
                curShot.rig.glare.radius,
                curShot.rig.glare.intensity * baseLightGain * 0.68,
            );
        } else {
            volumetricUniforms.uGlare.value.set(STAGE_ASPECT * 0.5, 0, 0.14, 0);
        }

        viewfinderLinesObj.visible = Boolean(tuning.overlayFrame) && showText;
        viewfinderMat.color.copy(_glowTintCol);
        protractorLinesObj.visible = Boolean(tuning.lineArt) && !tuning.textOnly;
        protractorMat.color.copy(_glowTintCol);
        const topBeamLight = dispersedCpuBeams.length > 0
            ? compressLight(lightAt(dispersedCpuBeams, STAGE_ASPECT * 0.5, 0.16))
            : 0.25;
        protractorMat.opacity = THREE.MathUtils.clamp(0.16 + topBeamLight * 0.30, 0.12, 0.44);

        // 更新三维丁达尔上升微尘
        if (motesInstancedRef.current) {
            const moteGain = tuning.textOnly ? 0 : Math.min(1.6, Math.max(0, tuning.moteAmount ?? 1));
            motesInstancedRef.current.visible = moteGain > 0.02;
            if (moteGain > 0.02) {
                const activeCount = Math.min(MOTE_COUNT, Math.max(16, Math.round(MOTE_COUNT * Math.min(1, moteGain))));
                motesInstancedRef.current.count = activeCount;
                for (let i = 0; i < activeCount; i += 1) {
                    const m = motesSeeds[i];
                    const wrapY = (((m.y0 - (STAGE_CENTER_Y - 0.78) + tClock * m.speedY) % 1.56) + 1.56) % 1.56
                        + (STAGE_CENTER_Y - 0.78);
                    const wx = m.x0 + Math.sin(tClock * m.swirlFreq + m.phase) * m.swirlAmp;
                    const wz = m.z0 + Math.cos(tClock * m.swirlFreq * 0.8 + m.phase) * 0.04;

                    const hx = worldToHeightUnitX(wx);
                    const hy = worldToHeightUnitY(wrapY);
                    const lit = dispersedCpuBeams.length > 0 ? compressLight(lightAt(dispersedCpuBeams, hx, hy)) : 0;
                    const twinkle = 0.65 + 0.35 * Math.sin(tClock * 2.4 + m.phase * 3.1);
                    const brightness = (0.04 + lit * 0.86) * twinkle * Math.min(1.15, moteGain);

                    const s = brightness > 0.025 ? m.size * (0.7 + lit * 0.65) : 0.0001;
                    _dummyMote.position.set(wx, wrapY, wz);
                    _dummyMote.scale.setScalar(s);
                    _dummyMote.updateMatrix();
                    motesInstancedRef.current.setMatrixAt(i, _dummyMote.matrix);

                    _moteColor.copy(_glowTintCol).multiplyScalar(Math.min(1.0, brightness));
                    motesInstancedRef.current.setColorAt(i, _moteColor);
                }
                motesInstancedRef.current.instanceMatrix.needsUpdate = true;
                if (motesInstancedRef.current.instanceColor) {
                    motesInstancedRef.current.instanceColor.needsUpdate = true;
                }
            }
        }

        // --------------------------------------------------------------------
        // 更新中央 3D 刻字窗口池：「散落漂浮 -> 旋飞聚拢成词 -> 受光点亮 -> 唱后松动上升」
        // --------------------------------------------------------------------
        let poolCursor = 0;
        let starCursor = 0;
        const starEnabled = !paused && !staticMode;
        let sparkleTarget: { x: number; y: number; z: number; alpha: number; color: THREE.Color } | null = null;
        let spotGoalX = 0;
        let spotGoalY = STAGE_CENTER_Y;
        let spotWeightSum = 0;

        const safeIdx = currentLineIndex >= 0
            ? Math.min(lines.length - 1, currentLineIndex)
            : (lines.length > 0 ? 0 : -1);

        const heroPrep = showText && safeIdx >= 0 ? getPreparedLine(safeIdx) : null;
        const prevPrep = showText && safeIdx > 0 ? getPreparedLine(safeIdx - 1) : null;
        const showUpcoming = showText && (tuning.windowNeighbors ?? 2) >= 2;
        const nextPrep = showUpcoming && safeIdx >= 0 && safeIdx + 1 < lines.length
            ? getPreparedLine(safeIdx + 1)
            : null;

        const curTypography: WindowTypography = curShot.typography;
        const heroUseVertical = Boolean(heroPrep && curTypography === 'vertical' && !heroPrep.hasMultiLetterLatin);
        if (heroPrep) {
            heroPrep.lastRenderedVertical = heroUseVertical;
        }
        const heroLayout = heroPrep
            ? (heroUseVertical ? heroPrep.heroVertLayout : heroPrep.heroHorizLayout)
            : null;

        if (heroPrep && lastLineSwitchRef.current.index !== heroPrep.index) {
            const originX = heroUseVertical
                ? -0.34
                : (curTypography === 'crossed' ? heroPrep.crossedLowerSlot.dxM : 0.24);
            const originY = heroUseVertical
                ? STAGE_CENTER_Y - 0.06
                : (curTypography === 'crossed' ? STAGE_CENTER_Y + heroPrep.crossedLowerSlot.dyM : STAGE_CENTER_Y - 0.26);
            lastLineSwitchRef.current = {
                index: heroPrep.index,
                enteredAtSec: songSec,
                fromX: originX,
                fromY: originY,
            };
        }

        const slideElapsed = heroPrep ? Math.max(0, songSec - lastLineSwitchRef.current.enteredAtSec) : 99;
        const gatherWindowSec = 1.15;
        const lineGatherPhase = THREE.MathUtils.clamp(slideElapsed / gatherWindowSec, 0, 1);

        let clearanceHalfW = 0.85;
        let clearanceHalfH = 0.15;
        if (heroLayout) {
            clearanceHalfW = Math.max(0.18, heroLayout.spanWidthM * 0.5 + 0.13);
            clearanceHalfH = Math.max(0.14, heroLayout.spanHeightM * 0.5 + 0.09);
        }
        volumetricUniforms.uShield.value.set(
            STAGE_ASPECT * 0.5,
            0.52,
            Math.max(0.12, clearanceHalfW / STAGE_H_M),
            Math.max(0.08, clearanceHalfH / STAGE_H_M),
        );
        volumetricUniforms.uShieldStrength.value = heroPrep ? 0.36 : 0.0;

        const decayGain = THREE.MathUtils.clamp(tuning.decay ?? 1.0, 0, 2.0);
        const heroPassedDim = heroPrep && songSec > heroPrep.endTime
            ? THREE.MathUtils.lerp(1, 0.75, THREE.MathUtils.clamp((songSec - heroPrep.endTime) / 2.5, 0, 1))
            : 1;

        // 1) 中央当前句：整词/单字 Token 零重叠双行落位 + 整词内逐字母受光流淌
        if (heroPrep && heroLayout) {
            const unlitBaseAlpha = THREE.MathUtils.clamp(tuning.unlitOpacity ?? 0.24, 0.06, 0.58);
            const textBloomGain = THREE.MathUtils.clamp(tuning.textBloom ?? 1.0, 0, 1.5);
            const slotOriginX = lastLineSwitchRef.current.fromX;
            const slotOriginY = lastLineSwitchRef.current.fromY;
            const fitScale = heroLayout.fitScale;

            for (let ti = 0; ti < heroPrep.tokens.length && poolCursor < MAX_GLYPH_POOL; ti += 1) {
                const tk = heroPrep.tokens[ti];
                if (tk.text.trim().length === 0) continue;

                const mesh = glyphMeshRefs.current[poolCursor];
                const mat = glyphMaterials[poolCursor];
                poolCursor += 1;
                if (!mesh || !mat) continue;

                const wordTargetX = heroLayout.offsetsX[ti] ?? 0;
                const wordTargetY = STAGE_CENTER_Y + (heroLayout.offsetsY[ti] ?? 0);

                const airBobX = !staticMode ? Math.sin(tClock * 0.92 + tk.floatPhase) * 0.011 : 0;
                const airBobY = !staticMode ? Math.cos(tClock * 1.14 + tk.floatPhase * 1.7) * 0.011 : 0;
                const startX = slotOriginX * 0.72 + tk.scatterX + airBobX * 1.8;
                const startY = slotOriginY + tk.scatterY + airBobY * 1.8;
                const startZ = Z_FLOATING_SCATTER + tk.scatterZ;

                const charFlightT = staticMode
                    ? 1.0
                    : THREE.MathUtils.clamp((lineGatherPhase - tk.flightDelay) / Math.max(0.2, tk.flightDuration), 0, 1);

                const singSpan = Math.max(0.08, tk.endTime - tk.startTime);
                const singProg = THREE.MathUtils.clamp((songSec - tk.startTime) / singSpan, 0, 1);

                const pos3D = evalCubicGather3D(
                    startX,
                    startY,
                    startZ,
                    wordTargetX,
                    wordTargetY,
                    Z_HERO_LYRIC,
                    tk.c1X,
                    tk.c1Y,
                    tk.c2X,
                    tk.c2Y,
                    charFlightT,
                );

                // 对整词以词结束/词中后段起算微松动，避免长英文词还未唱完就提前上漂
                const loosenBaseTime = tk.isWholeWord
                    ? THREE.MathUtils.lerp(tk.startTime, tk.endTime, 0.72) + 0.75
                    : tk.startTime + 0.85;
                const postLitAge = Math.max(0, songSec - loosenBaseTime);
                const gentleLoosen = !staticMode && postLitAge > 0
                    ? Math.min(0.055, Math.pow(postLitAge, 1.35) * 0.085 * decayGain)
                    : 0;

                const gx = pos3D.x + airBobX * 0.45 + tk.driftDx * gentleLoosen;
                const gy = pos3D.y + airBobY * 0.45 + tk.driftDy * gentleLoosen;

                const hx = worldToHeightUnitX(gx);
                const hy = worldToHeightUnitY(gy);
                const beamIllum = dispersedCpuBeams.length > 0
                    ? compressLight(lightAt(dispersedCpuBeams, hx, hy))
                    : 0.55;

                const flyingArc = Math.sin(Math.PI * easeInOutCubic(charFlightT));
                const litAmount = THREE.MathUtils.clamp(
                    singProg * (0.58 + 0.42 * beamIllum)
                    + (1 - singProg) * (beamIllum * 0.16 + flyingArc * 0.18),
                    0,
                    1,
                );

                const gz = pos3D.z + litAmount * 0.042;
                const flightScaleMod = 1.0 - 0.16 * flyingArc;
                const singPulse = 1.0 + Math.sin(singProg * Math.PI) * 0.045;
                // 关键修复：将排版 fitScale 严格乘入 mesh.scale，与 offsetsX/Y 保持 1:1 几何闭环，100% 零重叠！
                const totalTokenScale = tk.wordScale * fitScale * flightScaleMod * singPulse;

                const wM = tk.rasterHero.paddedWidthPx * STAGE_PX_TO_METER * totalTokenScale;
                const hM = tk.rasterHero.paddedHeightPx * STAGE_PX_TO_METER * totalTokenScale;

                const rotZ = (1 - easeInOutCubic(charFlightT)) * tk.scatterRot
                    + flyingArc * tk.flightSpin * 0.35
                    + gentleLoosen * tk.driftSpin;

                mesh.visible = true;
                mesh.renderOrder = 40;
                mesh.position.set(gx, gy, gz);
                mesh.rotation.set(0, 0, rotZ);
                mesh.scale.set(wM, hM, 1);

                const u = mat.uniforms as SpatialTextMaterialUniforms;
                u.uMap.value = tk.rasterHero.texture;
                u.uTexSize.value.set(tk.rasterHero.paddedWidthPx, tk.rasterHero.paddedHeightPx);

                const gatherFadeIn = THREE.MathUtils.smoothstep(charFlightT, 0.0, 0.32);
                const useWordInternalSweep = tk.isWholeWord && tk.graphemeCount > 1;
                let activeCharFracU = 0.5;

                if (useWordInternalSweep) {
                    const sweep = resolveWholeWordLitProgressU(tk, tk.rasterHero, songSec);
                    activeCharFracU = sweep.activeCharFracU;
                    if (tk.keywordColor) {
                        try {
                            _kwCol.set(tk.keywordColor);
                        } catch {
                            _kwCol.copy(_litBodyCol);
                        }
                        u.uBodyColor.value.copy(_kwCol);
                        u.uGlowColor.value.copy(_kwCol);
                    } else {
                        u.uBodyColor.value.copy(_litBodyCol);
                        u.uGlowColor.value.copy(_glowTintCol);
                    }
                    u.uUnlitBodyColor.value.copy(_unlitBodyCol);
                    const unlitFloor = THREE.MathUtils.clamp(unlitBaseAlpha + beamIllum * 0.14 + flyingArc * 0.16, 0.14, 0.72);
                    u.uUnlitAlpha.value = unlitFloor;
                    u.uLitProgress.value = sweep.litEdgeU;
                    u.uLitSoftness.value = Math.max(0.038, 0.42 / Math.max(2, tk.graphemeCount));
                    u.uOpacity.value = 0.99 * (0.28 + 0.72 * gatherFadeIn) * heroPassedDim;
                } else {
                    if (tk.keywordColor) {
                        try {
                            _kwCol.set(tk.keywordColor);
                        } catch {
                            _kwCol.copy(_litBodyCol);
                        }
                        u.uBodyColor.value.copy(_unlitBodyCol).lerp(_kwCol, litAmount);
                        u.uGlowColor.value.copy(_kwCol);
                    } else {
                        u.uBodyColor.value.copy(_unlitBodyCol).lerp(_litBodyCol, litAmount);
                        u.uGlowColor.value.copy(_glowTintCol);
                    }
                    u.uLitProgress.value = -1;
                    u.uOpacity.value = THREE.MathUtils.lerp(unlitBaseAlpha, 0.99, litAmount) * (0.28 + 0.72 * gatherFadeIn) * heroPassedDim;
                }

                u.uGlowCoreColor.value.set('#ffffff');
                u.uBlurPx.value = (1 - easeInOutCubic(charFlightT)) * 2.2;
                const activeGlowEnv = useWordInternalSweep
                    ? (songSec >= tk.startTime - 0.02 ? THREE.MathUtils.clamp(0.45 + 0.55 * singProg, 0, 1) : flyingArc * 0.25)
                    : litAmount;
                u.uGlowStrength.value = activeGlowEnv * (0.18 + 0.20 * beamIllum) * textBloomGain;
                u.uGlowRadiusPx.value = 17.0;
                u.uCoreStrength.value = 0.28 * activeGlowEnv;
                u.uSweepCenterU.value = -1;

                // 追字柔光斑权重采样（对齐 2D lyricWindow.ts SPOT_WINDOW 平滑跟随）
                const spotDistT = songSec < tk.startTime
                    ? Math.max(0, 1 - (tk.startTime - songSec) / 0.35)
                    : (songSec <= tk.endTime ? 1.2 : Math.max(0, 1 - (songSec - tk.endTime) / 0.45));
                if (spotDistT > 0.01) {
                    const localCharShift = useWordInternalSweep ? (activeCharFracU - 0.5) * wM : 0;
                    spotGoalX += (wordTargetX + localCharShift) * spotDistT;
                    spotGoalY += wordTargetY * spotDistT;
                    spotWeightSum += spotDistT;
                }

                // 逐字四角星闪（对齐 2D flashEnvelope：smoothstep 起 0.15s，之后指数衰减）
                if (starEnabled && starCursor < STAR_FLASH_POOL && charFlightT > 0.7 && songSec > tk.startTime) {
                    let fStart = tk.startTime;
                    let fAttack = 0.15;
                    let fDecay = 0.45;
                    let fracX = 0;
                    if (useWordInternalSweep) {
                        const n = Math.max(2, tk.graphemeCount);
                        const per = singSpan / n;
                        const idx = Math.min(n - 1, Math.floor(singProg * n));
                        fStart = tk.startTime + idx * per;
                        fAttack = Math.min(0.15, Math.max(0.04, per * 0.4));
                        fDecay = Math.min(0.45, Math.max(0.12, per * 1.2));
                        fracX = (activeCharFracU - 0.5) * wM;
                    }
                    const fAge = songSec - fStart;
                    const fl = fAge <= 0 ? 0 : fAge < fAttack
                        ? (fAge / fAttack) * (fAge / fAttack) * (3 - 2 * (fAge / fAttack))
                        : Math.exp(-(fAge - fAttack) / fDecay);
                    const sMesh = starFlashMeshRefs.current[starCursor];
                    const sMat = starFlashMatRefs.current[starCursor];
                    const sAlpha = Math.min(STAR_FLASH_MAX_ALPHA, fl * 0.42) * gatherFadeIn;
                    if (sMesh && sMat && sAlpha > 0.01) {
                        const glyphH = tk.rasterHero.textHeightPx * STAGE_PX_TO_METER * tk.wordScale * fitScale;
                        const sSize = Math.min(0.11, Math.max(0.02, glyphH * 0.85)) * (0.8 + 0.5 * fl);
                        const ph = tk.floatPhase;
                        sMesh.visible = true;
                        sMesh.position.set(
                            gx + fracX + Math.sin(ph * 2.3) * glyphH * 0.22,
                            gy + glyphH * (0.22 + 0.12 * Math.cos(ph * 1.7)),
                            gz + 0.014,
                        );
                        sMesh.rotation.z = ph * 0.5 + (1 - fl) * 0.5;
                        sMesh.scale.set(sSize, sSize, 1);
                        sMat.color.copy(tk.keywordColor ? _kwCol : _glowTintCol).lerp(_starWhite, 0.22);
                        sMat.opacity = sAlpha;
                        starCursor += 1;
                    }
                }

                const isCurrentlySinging = songSec >= tk.startTime - 0.02 && songSec <= tk.endTime + 0.18;
                if (charFlightT > 0.7 && isCurrentlySinging) {
                    const env = useWordInternalSweep
                        ? Math.sin(THREE.MathUtils.clamp((songSec - tk.startTime + 0.02) / Math.max(0.24, singSpan + 0.16), 0, 1) * Math.PI)
                        : Math.sin(THREE.MathUtils.clamp((songSec - tk.startTime + 0.02) / 0.38, 0, 1) * Math.PI);
                    if (env > 0.05 && (!sparkleTarget || env > sparkleTarget.alpha)) {
                        const charRelX = useWordInternalSweep
                            ? (activeCharFracU - 0.5) * wM
                            : (tk.rasterHero.textWidthPx * STAGE_PX_TO_METER * tk.wordScale * fitScale) * 0.32;
                        sparkleTarget = {
                            x: gx + charRelX,
                            y: gy + (tk.rasterHero.textHeightPx * STAGE_PX_TO_METER * tk.wordScale * fitScale) * 0.30,
                            z: gz + 0.008,
                            alpha: env * 0.86,
                            color: tk.keywordColor ? _kwCol.clone() : _glowTintCol.clone(),
                        };
                    }
                }
            }
        }

        for (let si = starCursor; si < STAR_FLASH_POOL; si += 1) {
            const sm = starFlashMeshRefs.current[si];
            if (sm && sm.visible) sm.visible = false;
        }

        // 更新追字暖金柔光雾斑 (spot)
        if (spotRef.current && spotMatRef.current) {
            if (heroPrep && heroLayout && !tuning.textOnly && spotWeightSum > 0.02) {
                const targetX = spotGoalX / spotWeightSum;
                const targetY = spotGoalY / spotWeightSum;
                if (!spotPosRef.current.initialized) {
                    spotPosRef.current.x = targetX;
                    spotPosRef.current.y = targetY;
                    spotPosRef.current.initialized = true;
                } else {
                    spotPosRef.current.x = THREE.MathUtils.damp(spotPosRef.current.x, targetX, 7.5, dt);
                    spotPosRef.current.y = THREE.MathUtils.damp(spotPosRef.current.y, targetY, 7.5, dt);
                }
                const firstStart = heroPrep.tokens[0]?.startTime ?? heroPrep.line.startTime;
                const spotFadeIn = THREE.MathUtils.smoothstep(songSec, firstStart - 0.35, firstStart + 0.05);
                const spotFadeOut = 1 - THREE.MathUtils.smoothstep(songSec, heroPrep.endTime, heroPrep.endTime + 0.65);
                const spotAlpha = 0.095 * spotFadeIn * spotFadeOut;
                spotRef.current.visible = spotAlpha > 0.004;
                spotRef.current.position.set(spotPosRef.current.x, spotPosRef.current.y, Z_HERO_LYRIC - 0.012);
                const baseSpotS = 0.34 * heroLayout.fitScale;
                spotRef.current.scale.set(
                    heroUseVertical ? baseSpotS : baseSpotS * 1.65,
                    heroUseVertical ? baseSpotS * 1.65 : baseSpotS,
                    1,
                );
                spotMatRef.current.color.copy(_glowTintCol);
                spotMatRef.current.opacity = spotAlpha;
            } else {
                spotRef.current.visible = false;
                spotPosRef.current.initialized = false;
            }
        }

        // 主唱句 3D 净空保护锥：杜绝任何漂浮词块或飞行细丝叠在已聚拢主句正后方造成视觉重影
        const evalClearanceFactor = (wx: number, wy: number): number => {
            if (!heroPrep) return 1.0;
            const nx = Math.abs(wx) / Math.max(0.1, clearanceHalfW);
            const ny = Math.abs(wy - STAGE_CENTER_Y) / Math.max(0.08, clearanceHalfH);
            const boxDist = Math.max(nx, ny);
            return THREE.MathUtils.smoothstep(boxDist, 0.86, 1.24);
        };

        // 2) 待唱下一句（漂浮散落预聚拢态，严格应用 neighborLayout.fitScale 防止待唱词重叠）
        if (nextPrep) {
            const timeUntilNext = Math.max(0, nextPrep.line.startTime - songSec);
            const preGather = staticMode ? 0.6 : (1 - THREE.MathUtils.clamp(timeUntilNext / 3.2, 0, 1)) * 0.55;
            const slotAnchorX = curTypography === 'vertical' && !nextPrep.hasMultiLetterLatin
                ? -0.46
                : (curTypography === 'crossed' ? nextPrep.crossedLowerSlot.dxM : 0.26);
            const slotAnchorY = STAGE_CENTER_Y + (curTypography === 'vertical' && !nextPrep.hasMultiLetterLatin
                ? -0.06
                : (curTypography === 'crossed' ? nextPrep.crossedLowerSlot.dyM : -0.34));
            const nLayout = nextPrep.neighborLayout;

            for (let ti = 0; ti < nextPrep.tokens.length && poolCursor < MAX_GLYPH_POOL; ti += 1) {
                const tk = nextPrep.tokens[ti];
                if (tk.text.trim().length === 0) continue;

                const wordSlotX = slotAnchorX + (nLayout.offsetsX[ti] ?? 0);
                const wordSlotY = slotAnchorY + (nLayout.offsetsY[ti] ?? 0);
                const floatX = !staticMode ? Math.sin(tClock * 0.88 + tk.floatPhase) * 0.018 : 0;
                const floatY = !staticMode ? Math.cos(tClock * 1.06 + tk.floatPhase * 1.5) * 0.018 : 0;

                const scatterAmt = 1 - preGather;
                const wx = wordSlotX + tk.scatterX * 0.85 * scatterAmt + floatX;
                const wy = wordSlotY + tk.scatterY * 0.85 * scatterAmt + floatY;
                const wz = Z_FLOATING_SCATTER + tk.scatterZ * scatterAmt;

                const clearance = evalClearanceFactor(wx, wy);
                const hx = worldToHeightUnitX(wx);
                const hy = worldToHeightUnitY(wy);
                const beamLit = dispersedCpuBeams.length > 0 ? compressLight(lightAt(dispersedCpuBeams, hx, hy)) : 0.2;

                const finalOp = (0.14 + 0.22 * beamLit) * clearance;
                if (finalOp <= 0.008) continue;

                const mesh = glyphMeshRefs.current[poolCursor];
                const mat = glyphMaterials[poolCursor];
                poolCursor += 1;
                if (!mesh || !mat) continue;

                const nScale = (0.86 + (tk.wordScale - 1) * 0.45) * nLayout.fitScale;
                const wM = tk.rasterNeighbor.paddedWidthPx * STAGE_PX_TO_METER * nScale;
                const hM = tk.rasterNeighbor.paddedHeightPx * STAGE_PX_TO_METER * nScale;

                mesh.visible = true;
                mesh.renderOrder = 30;
                mesh.position.set(wx, wy, wz);
                mesh.rotation.set(0, 0, tk.scatterRot * 0.65 * scatterAmt);
                mesh.scale.set(wM, hM, 1);

                const u = mat.uniforms as SpatialTextMaterialUniforms;
                u.uMap.value = tk.rasterNeighbor.texture;
                u.uTexSize.value.set(tk.rasterNeighbor.paddedWidthPx, tk.rasterNeighbor.paddedHeightPx);
                u.uBodyColor.value.copy(_unlitBodyCol).lerp(_glowTintCol, 0.32 + beamLit * 0.35);
                u.uLitProgress.value = -1;
                u.uGlowColor.value.copy(_glowTintCol);
                u.uGlowCoreColor.value.copy(_glowTintCol);
                u.uOpacity.value = finalOp;
                u.uBlurPx.value = 1.6 * scatterAmt + 0.6;
                u.uGlowStrength.value = 0.08 * beamLit;
                u.uGlowRadiusPx.value = 12.0;
                u.uCoreStrength.value = 0;
                u.uSweepCenterU.value = -1;
            }
        }

        // 3) 已唱上一句（从实际最后落点无缝退场 -> 随上升烟尘漂浮散开消融，全程乘入 fitScale）
        if (prevPrep) {
            const ageSinceEnd = Math.max(0, songSec - prevPrep.endTime);
            const fadeOut = Math.max(0, 1 - ageSinceEnd / 3.5);
            if (fadeOut > 0.015) {
                const slotAnchorX = curTypography === 'vertical' && !prevPrep.hasMultiLetterLatin
                    ? 0.46
                    : (curTypography === 'crossed' ? prevPrep.crossedUpperSlot.dxM : -0.26);
                const slotAnchorY = STAGE_CENTER_Y + (curTypography === 'vertical' && !prevPrep.hasMultiLetterLatin
                    ? 0.05
                    : (curTypography === 'crossed' ? prevPrep.crossedUpperSlot.dyM : 0.34));
                const rotBase = curTypography === 'crossed' ? prevPrep.crossedUpperSlot.rotZ : 0;
                const cosR = Math.cos(rotBase);
                const sinR = Math.sin(rotBase);

                const retreatT = easeInOutCubic(THREE.MathUtils.clamp(slideElapsed / 0.95, 0, 1));
                const startHeroLayout = prevPrep.lastRenderedVertical
                    ? prevPrep.heroVertLayout
                    : prevPrep.heroHorizLayout;
                const endNeighborLayout = prevPrep.neighborLayout;

                for (let ti = 0; ti < prevPrep.tokens.length && poolCursor < MAX_GLYPH_POOL; ti += 1) {
                    const tk = prevPrep.tokens[ti];
                    if (tk.text.trim().length === 0) continue;

                    const lx = endNeighborLayout.offsetsX[ti] ?? 0;
                    const ly = endNeighborLayout.offsetsY[ti] ?? 0;
                    const slotWx = slotAnchorX + lx * cosR - ly * sinR;
                    const slotWy = slotAnchorY + lx * sinR + ly * cosR;

                    const centerStartWx = startHeroLayout.offsetsX[ti] ?? 0;
                    const centerStartWy = STAGE_CENTER_Y + (startHeroLayout.offsetsY[ti] ?? 0);

                    const dissolveTime = ageSinceEnd + retreatT * 0.65;
                    const driftFactor = Math.min(3.2, Math.pow(dissolveTime, 1.35) * 1.45 * decayGain);
                    const wx = THREE.MathUtils.lerp(centerStartWx, slotWx, retreatT) + tk.driftDx * driftFactor;
                    const wy = THREE.MathUtils.lerp(centerStartWy, slotWy, retreatT) + tk.driftDy * driftFactor;
                    const wz = THREE.MathUtils.lerp(Z_HERO_LYRIC, Z_FLOATING_SCATTER - 0.06, retreatT) + tk.driftDz * driftFactor;

                    const clearance = evalClearanceFactor(wx, wy);
                    const hx = worldToHeightUnitX(wx);
                    const hy = worldToHeightUnitY(wy);
                    const beamLit = dispersedCpuBeams.length > 0 ? compressLight(lightAt(dispersedCpuBeams, hx, hy)) : 0.2;

                    const finalOp = (0.18 + 0.26 * beamLit) * fadeOut * clearance;
                    if (finalOp <= 0.008) continue;

                    const mesh = glyphMeshRefs.current[poolCursor];
                    const mat = glyphMaterials[poolCursor];
                    poolCursor += 1;
                    if (!mesh || !mat) continue;

                    const blendedFit = THREE.MathUtils.lerp(startHeroLayout.fitScale, endNeighborLayout.fitScale, retreatT);
                    const nScale = (0.86 + (tk.wordScale - 1) * 0.45) * blendedFit * Math.max(0.72, 1 - driftFactor * 0.08);
                    const wM = tk.rasterNeighbor.paddedWidthPx * STAGE_PX_TO_METER * nScale;
                    const hM = tk.rasterNeighbor.paddedHeightPx * STAGE_PX_TO_METER * nScale;

                    mesh.visible = true;
                    mesh.renderOrder = 30;
                    mesh.position.set(wx, wy, wz);
                    mesh.rotation.set(0, 0, rotBase + tk.driftSpin * driftFactor * 0.42);
                    mesh.scale.set(wM, hM, 1);

                    const u = mat.uniforms as SpatialTextMaterialUniforms;
                    u.uMap.value = tk.rasterNeighbor.texture;
                    u.uTexSize.value.set(tk.rasterNeighbor.paddedWidthPx, tk.rasterNeighbor.paddedHeightPx);
                    u.uBodyColor.value.copy(_unlitBodyCol).lerp(_glowTintCol, 0.35 + beamLit * 0.35);
                    u.uLitProgress.value = -1;
                    u.uGlowColor.value.copy(_glowTintCol);
                    u.uGlowCoreColor.value.copy(_glowTintCol);
                    u.uOpacity.value = finalOp;
                    u.uBlurPx.value = Math.min(4.8, 1.0 + driftFactor * 1.15);
                    u.uGlowStrength.value = 0.08 * beamLit;
                    u.uGlowRadiusPx.value = 12.0;
                    u.uCoreStrength.value = 0;
                    u.uSweepCenterU.value = -1;
                }
            }
        }

        for (let i = poolCursor; i < MAX_GLYPH_POOL; i += 1) {
            const mesh = glyphMeshRefs.current[i];
            if (mesh && mesh.visible) {
                mesh.visible = false;
            }
        }

        // 4) 单丝贝塞尔聚词引导金线
        const trailsAllowed = Boolean(tuning.trails) && !tuning.hideTrails && showText && Boolean(heroPrep);
        const trailDuration = 1.02;
        if (trailsAllowed && slideElapsed >= 0 && slideElapsed < trailDuration) {
            const p0x = lastLineSwitchRef.current.fromX;
            const p0y = lastLineSwitchRef.current.fromY;
            const p3x = heroLayout && !heroUseVertical ? heroLayout.spanWidthM * 0.20 : 0.06;
            const p3y = STAGE_CENTER_Y + 0.03;
            const c1x = p0x * 1.2 + 0.16;
            const c1y = p0y + (p3y - p0y) * 0.25 - 0.12;
            const c2x = p3x + 0.22;
            const c2y = p3y + 0.14;

            const headT = THREE.MathUtils.clamp(slideElapsed / 0.72, 0, 1);
            const tailT = THREE.MathUtils.clamp((slideElapsed - 0.24) / 0.78, 0, 1);
            const fadeEnv = 1 - THREE.MathUtils.smoothstep(slideElapsed, 0.74, trailDuration);

            for (let s = 0; s <= TRAIL_SEGMENTS; s += 1) {
                const frac = s / TRAIL_SEGMENTS;
                const bt = THREE.MathUtils.lerp(tailT, headT, frac);
                const u = 1 - bt;
                const b0 = u * u * u;
                const b1 = 3 * u * u * bt;
                const b2 = 3 * u * bt * bt;
                const b3 = bt * bt * bt;

                const x = b0 * p0x + b1 * c1x + b2 * c2x + b3 * p3x;
                const y = b0 * p0y + b1 * c1y + b2 * c2y + b3 * p3y;
                const z = THREE.MathUtils.lerp(Z_FLOATING_SCATTER, Z_HERO_LYRIC - 0.04, bt);

                trailPositions[s * 3] = x;
                trailPositions[s * 3 + 1] = y;
                trailPositions[s * 3 + 2] = z;

                const clearMask = evalClearanceFactor(x, y);
                const segIntensity = Math.pow(frac, 1.6) * Math.sin(frac * Math.PI) * 1.25 * fadeEnv * clearMask;
                trailColors[s * 3] = lightRgb[0] * segIntensity;
                trailColors[s * 3 + 1] = lightRgb[1] * segIntensity;
                trailColors[s * 3 + 2] = lightRgb[2] * segIntensity;
            }
            trailGeom.attributes.position.needsUpdate = true;
            trailGeom.attributes.color.needsUpdate = true;
            trailMat.opacity = 0.68;
            trailLineObj.visible = true;
        } else {
            trailLineObj.visible = false;
        }

        if (sparkleRef.current && sparkleMatRef.current) {
            if (sparkleTarget && sparkleTarget.alpha > 0.02) {
                sparkleRef.current.visible = true;
                sparkleRef.current.position.set(sparkleTarget.x, sparkleTarget.y, sparkleTarget.z);
                const sSize = 0.064 * (0.75 + sparkleTarget.alpha * 0.45);
                sparkleRef.current.scale.set(sSize, sSize, 1);
                sparkleMatRef.current.color.copy(sparkleTarget.color);
                sparkleMatRef.current.opacity = sparkleTarget.alpha;
            } else {
                sparkleRef.current.visible = false;
            }
        }
    });

    return (
        <group name="spatial-lumiere-stage">
            <primitive object={protractorLinesObj} />
            {Boolean(tuning.lineArt) && !tuning.textOnly && (
                <group position={[0, 0, Z_PROTRACTOR + 0.005]}>
                    {protractorData.nodeCoords.map(([nx, ny], idx) => (
                        <mesh key={idx} position={[nx, ny, 0]} scale={[0.034, 0.034, 1]} renderOrder={11}>
                            <planeGeometry args={[1, 1]} />
                            <meshBasicMaterial
                                map={starTex}
                                color="#f5d79c"
                                transparent
                                opacity={0.44}
                                depthWrite={false}
                                blending={THREE.AdditiveBlending}
                                toneMapped={false}
                            />
                        </mesh>
                    ))}
                </group>
            )}

            <mesh
                position={[0, STAGE_CENTER_Y + 0.04, Z_LIGHT_CURTAIN]}
                geometry={volumetricPlaneGeom}
                material={volumetricMat}
                renderOrder={20}
            />
            <instancedMesh
                ref={motesInstancedRef}
                args={[sharedPlaneGeom, motesMat, MOTE_COUNT]}
                renderOrder={22}
                frustumCulled={false}
            />

            <primitive object={trailLineObj} />

            <mesh
                ref={spotRef}
                geometry={sharedPlaneGeom}
                visible={false}
                renderOrder={36}
                raycast={() => null}
            >
                <meshBasicMaterial
                    ref={spotMatRef}
                    map={moteTex}
                    transparent
                    opacity={0}
                    depthWrite={false}
                    blending={THREE.AdditiveBlending}
                    toneMapped={false}
                />
            </mesh>

            {GLYPH_POOL_INDICES.map(slotIdx => (
                <mesh
                    key={slotIdx}
                    ref={(el) => { glyphMeshRefs.current[slotIdx] = el; }}
                    geometry={sharedPlaneGeom}
                    material={glyphMaterials[slotIdx]}
                    visible={false}
                />
            ))}

            {STAR_FLASH_INDICES.map(i => (
                <mesh
                    key={`starflash-${i}`}
                    ref={(el) => { starFlashMeshRefs.current[i] = el; }}
                    geometry={sharedPlaneGeom}
                    visible={false}
                    renderOrder={43}
                    raycast={() => null}
                >
                    <meshBasicMaterial
                        ref={(el) => { starFlashMatRefs.current[i] = el; }}
                        map={starTex}
                        transparent
                        opacity={0}
                        depthWrite={false}
                        blending={THREE.AdditiveBlending}
                        toneMapped={false}
                    />
                </mesh>
            ))}

            <mesh
                ref={sparkleRef}
                geometry={sharedPlaneGeom}
                visible={false}
                renderOrder={44}
            >
                <meshBasicMaterial
                    ref={sparkleMatRef}
                    map={starTex}
                    transparent
                    opacity={0}
                    depthWrite={false}
                    blending={THREE.AdditiveBlending}
                    toneMapped={false}
                />
            </mesh>

            <primitive object={viewfinderLinesObj} />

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
