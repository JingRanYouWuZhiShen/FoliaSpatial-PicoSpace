import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import {
    GLSL_LYRIC_CORRIDOR_FN,
    MICRO_OLED_COMFORT_LIMITS,
    type SpatialLazyEnvLayerProps,
} from './spatialEnvTypes';

// src/spatial/SpatialAuroraNebula.tsx
// "极光星云" (aurora-nebula) 360° WebXR background for PICO Space Pro (dual-4K Micro-OLED #000000).
// Strictly 2 Draw Calls:
//   Layer A (renderOrder -94): Volumetric Deep-Space Nebula Clouds (THREE.Points, 1,152 anisotropic cloud puffs)
//   Layer B (renderOrder -93): Overhead Silk Aurora Curtains (THREE.Mesh, 3 ribbons merged into 1 BufferGeometry)

const NEBULA_SEED = 20260819;
const NEBULA_PUFF_COUNT = 1152;

const AURORA_RIBBON_COUNT = 3;
const AURORA_ARC_SEGMENTS = 140;
const AURORA_VERT_SEGMENTS = 10;

const VEIL_COLOR_CAP = MICRO_OLED_COMFORT_LIMITS.veilColorCap; // 0.48
const THEME_MIX_MAX = MICRO_OLED_COMFORT_LIMITS.themeMixWeight; // 0.26
const PUFF_ALPHA_CAP = 0.055;
const CURTAIN_ALPHA_CAP = 0.24;
const VEIL_ALPHA_CAP = 0.32;

// Deterministic Mulberry32 PRNG
const makeRng = (seed: number) => {
    let s = seed >>> 0;
    return (): number => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
};

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

interface CloudBankSpec {
    /** Azimuth center in radians (0 = +X, PI/2 = +Z aft, -PI/2 = -Z front) */
    azCenter: number;
    /** Total angular sweep of the cloud bank spine (rad) */
    azSpan: number;
    /** Radial range [min, max] from anchor (m) within [18..62] */
    radiusRange: readonly [number, number];
    /** Elevation Y range [min, max] relative to anchor (m) within [-14..+26] */
    yRange: readonly [number, number];
    /** Spine vertical tilt across arc (m) */
    yTilt: number;
    /** Thickness of multi-lobe cloud cross-section [radial, vertical] (m) */
    spread: readonly [number, number];
    /** Dominant base palette index [0..3] */
    hueBase: number;
    /** Portion of puffs allocated to this bank */
    weight: number;
}

// 7 organic multi-lobe nebula cloud banks spanning 18m..62m and y in -14m..+26m,
// deliberately framing the periphery, zenith, and aft sky while keeping front -Z lyric window serene.
const CLOUD_BANKS: readonly CloudBankSpec[] = [
    // 0: Port Horizon Veil (left-front periphery sweeping to left-mid)
    { azCenter: -2.42, azSpan: 0.92, radiusRange: [23, 47], yRange: [-5.5, 13.5], yTilt: 5.0, spread: [6.5, 4.6], hueBase: 0.15, weight: 0.16 },
    // 1: Starboard Deep Drift (right-front periphery sweeping to right-mid)
    { azCenter: -0.72, azSpan: 0.94, radiusRange: [22, 49], yRange: [-6.0, 14.5], yTilt: -4.8, spread: [6.8, 4.8], hueBase: 1.05, weight: 0.16 },
    // 2: Zenith Crown Cloud (high forward-overhead canopy safely above the lyric reading window)
    { azCenter: -1.57, azSpan: 1.35, radiusRange: [25, 50], yRange: [13.5, 25.5], yTilt: 2.4, spread: [7.2, 4.2], hueBase: 2.0, weight: 0.14 },
    // 3: Port Aft Sanctuary (deep left-rear gaseous complex)
    { azCenter: 2.38, azSpan: 1.05, radiusRange: [20, 56], yRange: [-9.5, 18.0], yTilt: 6.2, spread: [7.8, 5.5], hueBase: 2.85, weight: 0.16 },
    // 4: Starboard Aft Nebula (deep right-rear molecular cloud)
    { azCenter: 0.78, azSpan: 1.05, radiusRange: [21, 58], yRange: [-8.5, 19.5], yTilt: -5.5, spread: [7.6, 5.4], hueBase: 1.65, weight: 0.15 },
    // 5: Aft Abyssal Spine (directly behind viewer +Z)
    { azCenter: 1.57, azSpan: 1.10, radiusRange: [27, 61], yRange: [-12.5, 16.5], yTilt: 3.5, spread: [8.4, 5.8], hueBase: 0.65, weight: 0.13 },
    // 6: Nadir Gossamer Bed (low below-horizon mist cradling left/right/aft lower space)
    { azCenter: 1.62, azSpan: 2.85, radiusRange: [18.5, 43], yRange: [-13.8, -6.2], yTilt: 1.2, spread: [6.0, 2.6], hueBase: 2.35, weight: 0.10 },
];

function buildNebulaCloudsGeometry(): THREE.BufferGeometry {
    const rnd = makeRng(NEBULA_SEED);
    const positions = new Float32Array(NEBULA_PUFF_COUNT * 3);
    const puffShape = new Float32Array(NEBULA_PUFF_COUNT * 4); // (worldSize, baseRot, aspect, baseOpacity)
    const puffMeta = new Float32Array(NEBULA_PUFF_COUNT * 4);  // (hueMix, themeRole, phase, billowSeed)

    // Precompute cumulative bank thresholds
    let totalW = 0;
    for (const b of CLOUD_BANKS) totalW += b.weight;

    for (let i = 0; i < NEBULA_PUFF_COUNT; i += 1) {
        // Deterministically pick bank proportionally
        const pick = (i / NEBULA_PUFF_COUNT) * totalW;
        let acc = 0;
        let bank = CLOUD_BANKS[0]!;
        for (let bIdx = 0; bIdx < CLOUD_BANKS.length; bIdx += 1) {
            const candidate = CLOUD_BANKS[bIdx]!;
            acc += candidate.weight;
            if (pick <= acc || bIdx === CLOUD_BANKS.length - 1) {
                bank = candidate;
                break;
            }
        }

        // 3 sub-lobes along each bank's spine so clouds form organic billowy complexes
        const lobeIdx = i % 3;
        const lobeCenterT = lobeIdx === 0 ? 0.24 : (lobeIdx === 1 ? 0.52 : 0.79);
        const gauss1 = (rnd() + rnd() + rnd()) / 3 - 0.5; // [-0.5, 0.5] bell-shaped
        const gauss2 = (rnd() + rnd() + rnd()) / 3 - 0.5;
        const gauss3 = (rnd() + rnd() + rnd()) / 3 - 0.5;

        const spineT = THREE.MathUtils.clamp(lobeCenterT + gauss1 * 0.78, 0.0, 1.0);
        const az = bank.azCenter + (spineT - 0.5) * bank.azSpan + gauss2 * 0.22;

        const baseR = lerp(bank.radiusRange[0], bank.radiusRange[1], 0.2 + 0.65 * rnd())
            + Math.sin(spineT * Math.PI * 2.0 + bank.hueBase) * 3.6
            + gauss2 * bank.spread[0] * 1.5;

        const midY = lerp(bank.yRange[0], bank.yRange[1], 0.5)
            + (spineT - 0.5) * bank.yTilt
            + Math.sin(spineT * Math.PI * 3.0 + lobeIdx * 1.7) * 2.4;
        let y = midY + gauss3 * (bank.yRange[1] - bank.yRange[0] + bank.spread[1]);
        y = THREE.MathUtils.clamp(y, -14.0, 26.0);

        const horizR = Math.max(11.0, baseR);
        let x = Math.cos(az) * horizR;
        let z = Math.sin(az) * horizR;

        // Bias away from the front -Z lyric reading sightline cone (z < 0, small |x|, mid y)
        if (z < -4.0 && Math.abs(x) < Math.abs(z) * 0.52 && y > -6.2 && y < 10.8) {
            const signX = x >= 0 ? 1 : -1;
            const push = Math.abs(z) * 0.54 - Math.abs(x) + 3.0 * rnd();
            x += signX * push;
            y += y >= 1.5 ? 3.5 : -2.2;
            y = THREE.MathUtils.clamp(y, -14.0, 26.0);
        }

        // Enforce 3D radial shell [18m..62m]
        const dist3D = Math.hypot(x, y, z);
        if (dist3D < 18.0 || dist3D > 62.0) {
            const targetDist = THREE.MathUtils.clamp(dist3D, 18.2, 61.8);
            const scale = targetDist / Math.max(dist3D, 0.001);
            x *= scale;
            y = THREE.MathUtils.clamp(y * scale, -14.0, 26.0);
            z *= scale;
        }

        const i3 = i * 3;
        positions[i3] = x;
        positions[i3 + 1] = y;
        positions[i3 + 2] = z;

        // Core spine puffs are larger & deeper; outer halo puffs are smaller & wispier
        const coreProximity = 1.0 - Math.min(1.0, Math.hypot(gauss1, gauss3) * 1.9);
        const worldSize = THREE.MathUtils.clamp(
            lerp(3.2, 8.5, 0.25 * rnd() + 0.75 * (0.35 + 0.65 * coreProximity) * (0.55 + 0.45 * rnd())),
            3.2,
            8.5,
        );
        // Align puff sweep angle subtly with horizon/bank flow + organic variance
        const baseRot = (az + Math.PI * 0.5 + (rnd() - 0.5) * 1.15) % (Math.PI * 2);
        const aspect = lerp(0.54, 0.92, rnd());
        const baseOpacity = lerp(0.026, 0.055, 0.35 * coreProximity + 0.65 * rnd());

        const i4 = i * 4;
        puffShape[i4] = worldSize;
        puffShape[i4 + 1] = baseRot;
        puffShape[i4 + 2] = aspect;
        puffShape[i4 + 3] = baseOpacity;

        const hueMix = (bank.hueBase + (spineT - 0.5) * 0.85 + (rnd() - 0.5) * 0.55 + 4.0) % 4.0;
        const themeRole = rnd();
        const phase = rnd();
        const billowSeed = rnd() * 12.566;

        puffMeta[i4] = hueMix;
        puffMeta[i4 + 1] = themeRole;
        puffMeta[i4 + 2] = phase;
        puffMeta[i4 + 3] = billowSeed;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('aPuffShape', new THREE.BufferAttribute(puffShape, 4));
    geom.setAttribute('aPuffMeta', new THREE.BufferAttribute(puffMeta, 4));
    return geom;
}

interface AuroraRibbonSpec {
    azStart: number;
    azEnd: number;
    rBase: number;
    rWaveAmp: number;
    foldAmp1: number;
    foldAmp2: number;
    foldPhase: number;
    yBaseMin: number;
    yBaseMax: number;
    curtainHeight: number;
    leanFactor: number;
}

// 3 sweeping overhead aurora curtains arching across radius 26m..44m, y base +6m..+19m, height 9m..14m
const AURORA_RIBBONS: readonly AuroraRibbonSpec[] = [
    // Ribbon 0: Sweeping Boreal Arch across upper port -> high forward zenith -> upper starboard
    {
        azStart: -2.72,
        azEnd: -0.38,
        rBase: 32.5,
        rWaveAmp: 4.2,
        foldAmp1: 3.4,
        foldAmp2: 1.6,
        foldPhase: 0.4,
        yBaseMin: 11.2,
        yBaseMax: 18.2,
        curtainHeight: 11.6,
        leanFactor: 0.24,
    },
    // Ribbon 1: Starboard-to-Aft Celestial Silk Veil
    {
        azStart: -0.58,
        azEnd: 2.02,
        rBase: 36.5,
        rWaveAmp: 4.8,
        foldAmp1: -3.8,
        foldAmp2: 1.9,
        foldPhase: 2.15,
        yBaseMin: 6.4,
        yBaseMax: 15.6,
        curtainHeight: 13.6,
        leanFactor: 0.22,
    },
    // Ribbon 2: High Port-to-Aft Cosmic Crown
    {
        azStart: 1.72,
        azEnd: 4.18,
        rBase: 31.0,
        rWaveAmp: 4.5,
        foldAmp1: 3.1,
        foldAmp2: -1.7,
        foldPhase: 4.1,
        yBaseMin: 8.8,
        yBaseMax: 18.6,
        curtainHeight: 9.8,
        leanFactor: 0.26,
    },
];

const evalRibbonSpineXZ = (spec: AuroraRibbonSpec, u: number, out: { x: number; z: number }): void => {
    const az = lerp(spec.azStart, spec.azEnd, u);
    const fold =
        spec.foldAmp1 * Math.sin(u * Math.PI * 2.0 + spec.foldPhase) +
        spec.foldAmp2 * Math.sin(u * Math.PI * 4.0 - spec.foldPhase * 0.7);
    const r = THREE.MathUtils.clamp(
        spec.rBase + spec.rWaveAmp * Math.sin(u * Math.PI + spec.foldPhase * 0.5) + fold,
        26.0,
        44.0,
    );
    out.x = Math.cos(az) * r;
    out.z = Math.sin(az) * r;
};

function buildAuroraCurtainsGeometry(): THREE.BufferGeometry {
    const cols = AURORA_ARC_SEGMENTS + 1;
    const rows = AURORA_VERT_SEGMENTS + 1;
    const vertsPerRibbon = cols * rows;
    const totalVerts = AURORA_RIBBON_COUNT * vertsPerRibbon;
    const trisPerRibbon = AURORA_ARC_SEGMENTS * AURORA_VERT_SEGMENTS * 2;
    const totalIndices = AURORA_RIBBON_COUNT * trisPerRibbon * 3;

    const positions = new Float32Array(totalVerts * 3);
    const curtainNormals = new Float32Array(totalVerts * 3);
    const curtainUvs = new Float32Array(totalVerts * 4); // (u, v, ribbonIdx, curtainHeight)
    const indices = new Uint16Array(totalIndices);

    const pPrev = { x: 0, z: 0 };
    const pCurr = { x: 0, z: 0 };
    const pNext = { x: 0, z: 0 };

    let vCursor = 0;
    let iCursor = 0;

    for (let rIdx = 0; rIdx < AURORA_RIBBON_COUNT; rIdx += 1) {
        const spec = AURORA_RIBBONS[rIdx]!;
        const baseVertexOffset = rIdx * vertsPerRibbon;

        for (let c = 0; c < cols; c += 1) {
            const u = c / AURORA_ARC_SEGMENTS;
            const uPrev = Math.max(0, (c - 1) / AURORA_ARC_SEGMENTS);
            const uNext = Math.min(1, (c + 1) / AURORA_ARC_SEGMENTS);

            evalRibbonSpineXZ(spec, u, pCurr);
            evalRibbonSpineXZ(spec, uPrev, pPrev);
            evalRibbonSpineXZ(spec, uNext, pNext);

            let tx = pNext.x - pPrev.x;
            let tz = pNext.z - pPrev.z;
            const tLen = Math.hypot(tx, tz) || 1;
            tx /= tLen;
            tz /= tLen;

            // Horizontal normal perpendicular to curtain tangent, oriented outward from origin
            let nx = -tz;
            let nz = tx;
            if (nx * pCurr.x + nz * pCurr.z < 0) {
                nx = -nx;
                nz = -nz;
            }

            const archProfile = Math.sin(u * Math.PI);
            const yBase = THREE.MathUtils.clamp(
                lerp(spec.yBaseMin, spec.yBaseMax, archProfile) +
                    1.15 * Math.sin(u * Math.PI * 3.0 + spec.foldPhase),
                6.0,
                19.0,
            );
            // Taper curtain height subtly near horizontal ends for organic drapery
            const localHeight = spec.curtainHeight * (0.72 + 0.28 * archProfile);

            for (let row = 0; row < rows; row += 1) {
                const v = row / AURORA_VERT_SEGMENTS; // 0 = lower luminous hem, 1 = upper mist crown
                const lean = v * localHeight * spec.leanFactor;

                const vx = pCurr.x + nx * lean;
                const vy = yBase + v * localHeight;
                const vz = pCurr.z + nz * lean;

                const v3 = vCursor * 3;
                positions[v3] = vx;
                positions[v3 + 1] = vy;
                positions[v3 + 2] = vz;

                curtainNormals[v3] = nx;
                curtainNormals[v3 + 1] = 0;
                curtainNormals[v3 + 2] = nz;

                const v4 = vCursor * 4;
                curtainUvs[v4] = u;
                curtainUvs[v4 + 1] = v;
                curtainUvs[v4 + 2] = rIdx;
                curtainUvs[v4 + 3] = localHeight;

                vCursor += 1;
            }
        }

        for (let c = 0; c < AURORA_ARC_SEGMENTS; c += 1) {
            for (let row = 0; row < AURORA_VERT_SEGMENTS; row += 1) {
                const a = baseVertexOffset + c * rows + row;
                const b = a + rows;
                const d = a + 1;
                const e = b + 1;

                indices[iCursor] = a;
                indices[iCursor + 1] = b;
                indices[iCursor + 2] = d;
                indices[iCursor + 3] = b;
                indices[iCursor + 4] = e;
                indices[iCursor + 5] = d;
                iCursor += 6;
            }
        }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('aCurtainNormal', new THREE.BufferAttribute(curtainNormals, 3));
    geom.setAttribute('aCurtainUv', new THREE.BufferAttribute(curtainUvs, 4));
    geom.setIndex(new THREE.BufferAttribute(indices, 1));
    return geom;
}

// ---------------------------------------------------------------------------------------------
// Layer A Shaders: Volumetric Deep-Space Nebula Clouds
// ---------------------------------------------------------------------------------------------
const NEBULA_CLOUD_VERT = /* glsl */ `
attribute vec4 aPuffShape; // (worldSize, baseRot, aspect, baseOpacity)
attribute vec4 aPuffMeta;  // (hueMix, themeRole, phase, billowSeed)

uniform float uTime;
uniform float uVisibility;
uniform float uViewportH;
uniform float uBassSwell;
uniform vec3 uAnchor;

uniform vec3 uBaseCol0; // #2b4865
uniform vec3 uBaseCol1; // #433560
uniform vec3 uBaseCol2; // #265359
uniform vec3 uBaseCol3; // #5c3f52

uniform vec3 uThemePrimary;
uniform vec3 uThemeSecondary;
uniform vec3 uThemeAccent;

varying vec3 vColor;
varying float vAlpha;
varying float vRot;
varying float vAspect;
varying float vBillowSeed;

${GLSL_LYRIC_CORRIDOR_FN}

vec3 sampleDeepSpacePalette(float h) {
    float t = mod(h, 4.0);
    if (t < 1.0) return mix(uBaseCol0, uBaseCol1, smoothstep(0.0, 1.0, t));
    if (t < 2.0) return mix(uBaseCol1, uBaseCol2, smoothstep(0.0, 1.0, t - 1.0));
    if (t < 3.0) return mix(uBaseCol2, uBaseCol3, smoothstep(0.0, 1.0, t - 2.0));
    return mix(uBaseCol3, uBaseCol0, smoothstep(0.0, 1.0, t - 3.0));
}

void cullPoint() {
    gl_PointSize = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = vec3(0.0);
    vAlpha = 0.0;
    vRot = 0.0;
    vAspect = 1.0;
    vBillowSeed = 0.0;
}

void main() {
    if (uVisibility <= 0.002) {
        cullPoint();
        return;
    }

    float worldSize = aPuffShape.x;
    float baseRot = aPuffShape.y;
    float aspect = aPuffShape.z;
    float baseOpacity = aPuffShape.w;

    float hueMix = aPuffMeta.x;
    float themeRole = aPuffMeta.y;
    float phase = aPuffMeta.z;
    float billowSeed = aPuffMeta.w;

    // Slow 3D curl-like gaseous drift around anchor-relative rest position
    vec3 p = position;
    float tDrift = uTime * 0.052 + phase * 6.2831853;
    vec3 curlDrift = vec3(
        sin(p.y * 0.085 + tDrift) * cos(p.z * 0.065 - tDrift * 0.7),
        sin(p.z * 0.075 + tDrift * 0.85) * cos(p.x * 0.07 + phase * 3.1),
        cos(p.x * 0.08 - tDrift * 0.9) * sin(p.y * 0.075 + tDrift * 0.6)
    ) * 1.15;
    p += curlDrift;

    vec3 worldPos = (modelMatrix * vec4(p, 1.0)).xyz;
    float camDist = distance(worldPos, cameraPosition);

    float nearFade = smoothstep(3.2, 4.6, camDist);
    float corridor = evalLyricCorridorClearance(worldPos - uAnchor, 0.92);
    float farDimT = smoothstep(20.0, 64.0, camDist);
    float farAlpha = mix(1.0, 0.44, farDimT);

    // Serene slow bass breathing
    float breath = 1.0 + uBassSwell * (0.12 + 0.08 * sin(uTime * 0.34 + phase * 6.2831853));

    float alpha = baseOpacity * uVisibility * nearFade * corridor * farAlpha * breath;
    alpha = min(alpha, ${PUFF_ALPHA_CAP.toFixed(3)});
    if (alpha < 0.0012) {
        cullPoint();
        return;
    }

    vec4 mvPos = viewMatrix * vec4(worldPos, 1.0);
    if (mvPos.z >= -0.15) {
        cullPoint();
        return;
    }

    float sizeDynamic = worldSize * (1.0 + 0.06 * uBassSwell) * mix(0.65, 1.0, nearFade);
    float px = sizeDynamic * uViewportH * projectionMatrix[1][1] * 0.5 / (-mvPos.z);
    gl_PointSize = clamp(px, 24.0, 112.0);
    gl_Position = projectionMatrix * mvPos;

    // Blend muted deep-space nebula palette with eye-comfort theme colors (<= 0.26 mix)
    vec3 baseCol = sampleDeepSpacePalette(hueMix + 0.12 * sin(uTime * 0.04 + phase * 6.2831853));
    vec3 themeCol = themeRole < 0.36
        ? uThemePrimary
        : (themeRole < 0.72 ? uThemeSecondary : uThemeAccent);
    float themeMix = ${THEME_MIX_MAX.toFixed(3)} * (0.45 + 0.55 * sin(phase * 3.14159265));
    vec3 col = mix(baseCol, themeCol, themeMix);

    // Subtle atmospheric depth cooling & dimming at far radii
    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    vec3 farSlate = vec3(0.045, 0.068, 0.105) * (lum * 1.45 + 0.35);
    col = mix(col, farSlate, farDimT * 0.38);
    col *= mix(1.0, 0.72, farDimT) * (0.94 + 0.12 * uBassSwell);

    vColor = min(col, vec3(${VEIL_COLOR_CAP.toFixed(3)}));
    vAlpha = alpha;
    vRot = baseRot + uTime * 0.016 * (phase - 0.5);
    vAspect = aspect;
    vBillowSeed = billowSeed;
}
`;

const NEBULA_CLOUD_FRAG = /* glsl */ `
uniform float uTime;

varying vec3 vColor;
varying float vAlpha;
varying float vRot;
varying float vAspect;
varying float vBillowSeed;

// Smooth 2-octave procedural gaseous billow modulation (zero high-frequency speckle)
float evalSoftBillow(vec2 p, float seed, float t) {
    float o1 = sin(p.x * 5.4 + seed + t * 0.07) * cos(p.y * 4.9 - seed * 1.27 - t * 0.05)
             + 0.65 * sin((p.x * 0.8 + p.y * 1.1) * 4.2 - t * 0.06 + seed * 0.73);
    float o2 = sin(p.x * 10.8 - p.y * 8.6 + seed * 2.13 + t * 0.11)
             * cos(p.y * 9.6 + p.x * 6.4 - seed * 1.61 - t * 0.08);
    float combined = o1 * 0.42 + o2 * 0.22; // smooth [-0.9, +0.9]
    return clamp(0.86 + 0.28 * combined, 0.54, 1.16);
}

void main() {
    vec2 centered = gl_PointCoord - vec2(0.5);
    float c = cos(vRot);
    float s = sin(vRot);
    vec2 rotUv = vec2(centered.x * c - centered.y * s, centered.x * s + centered.y * c);

    // Anisotropic elliptical cloud coordinates strictly inscribed inside [-0.5, 0.5] quad
    vec2 aniso = vec2(rotUv.x, rotUv.y / max(vAspect, 0.5));
    float r = length(aniso);
    if (r >= 0.5) discard;

    // Volumetric Gaussian-like soft falloff with 0 pinpoint core
    float radial = pow(clamp(1.0 - r * 2.0, 0.0, 1.0), 2.1);
    float billow = evalSoftBillow(rotUv, vBillowSeed, uTime);

    float alpha = clamp(vAlpha * radial * billow, 0.0, ${PUFF_ALPHA_CAP.toFixed(3)});
    alpha = min(alpha, ${VEIL_ALPHA_CAP.toFixed(3)});
    if (alpha < 0.001) discard;

    // Gentle internal cloud density gradient without any bright core hotspot
    vec3 col = vColor * (0.86 + 0.20 * radial * billow);
    gl_FragColor = vec4(min(col, vec3(${VEIL_COLOR_CAP.toFixed(3)})), alpha);
    #include <colorspace_fragment>
    gl_FragColor.rgb = min(gl_FragColor.rgb, vec3(${VEIL_COLOR_CAP.toFixed(3)}));
}
`;

// ---------------------------------------------------------------------------------------------
// Layer B Shaders: Overhead Silk Aurora Curtains
// ---------------------------------------------------------------------------------------------
const AURORA_CURTAIN_VERT = /* glsl */ `
attribute vec3 aCurtainNormal;
attribute vec4 aCurtainUv; // (u, v, ribbonIdx, curtainHeight)

uniform float uTime;
uniform float uVisibility;
uniform float uMidSwell;
uniform float uBassSwell;
uniform vec3 uAnchor;

varying vec2 vUv;
varying float vRibbonIdx;
varying float vSpatialFade;
varying float vDistDim;
varying float vFoldGlow;

${GLSL_LYRIC_CORRIDOR_FN}

void main() {
    float u = aCurtainUv.x;
    float v = aCurtainUv.y;
    float ribbonIdx = aCurtainUv.z;

    float rPhase = ribbonIdx * 2.0943951;
    float midAmp = 1.0 + 0.34 * uMidSwell;

    // Multi-harmonic slow magnetic curtain undulation along horizontal normal
    float w1 = sin(u * 9.424778 + uTime * 0.17 + rPhase) * 1.45;
    float w2 = cos(u * 18.849556 - uTime * 0.13 + rPhase * 1.65) * 0.74;
    float w3 = sin(u * 31.415926 + uTime * 0.24 - v * 1.35 + rPhase * 2.3) * 0.32;

    // Subtle vertical billow lean increasing toward the top crown of the curtain
    float verticalBillow = 0.56 + 0.76 * v * v;
    float lateralWave = (w1 + w2 + w3) * midAmp * verticalBillow;

    vec3 p = position + aCurtainNormal * lateralWave;
    // Gentle geomagnetic altitude undulation along the lower hem
    p.y += sin(u * 7.85398 + uTime * 0.14 + rPhase) * 0.48 * (1.0 - 0.35 * v);

    vec3 worldPos = (modelMatrix * vec4(p, 1.0)).xyz;
    float camDist = distance(worldPos, cameraPosition);

    float nearFade = smoothstep(3.2, 4.6, camDist);
    float corridor = evalLyricCorridorClearance(worldPos - uAnchor, 0.92);
    float farDimT = smoothstep(24.0, 56.0, camDist);

    vUv = vec2(u, v);
    vRibbonIdx = ribbonIdx;
    vSpatialFade = uVisibility * nearFade * corridor * mix(1.0, 0.62, farDimT);
    vDistDim = farDimT;
    vFoldGlow = 0.88 + 0.16 * sin(u * 12.56637 + uTime * 0.21 + rPhase) + 0.12 * (uMidSwell + 0.4 * uBassSwell);

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

const AURORA_CURTAIN_FRAG = /* glsl */ `
uniform float uTime;
uniform float uMidSwell;

uniform vec3 uAuroraTeal;   // #265359
uniform vec3 uAuroraBlue;   // #2b4865
uniform vec3 uAuroraViolet; // #433560
uniform vec3 uAuroraRose;   // #5c3f52

uniform vec3 uThemePrimary;
uniform vec3 uThemeSecondary;
uniform vec3 uThemeAccent;

varying vec2 vUv;
varying float vRibbonIdx;
varying float vSpatialFade;
varying float vDistDim;
varying float vFoldGlow;

void main() {
    if (vSpatialFade <= 0.0015) discard;

    float u = clamp(vUv.x, 0.0, 1.0);
    float v = clamp(vUv.y, 0.0, 1.0);
    float rPhase = vRibbonIdx * 2.17;

    // Smooth horizontal end tapers: pow(sin(PI * u), 0.85)
    float endTaper = pow(max(sin(3.14159265 * u), 0.0), 0.85);

    // Authentic vertical aurora altitude profile:
    // soft luminous lower hem (smoothstep(0.0, 0.18, v)) trailing upward into gossamer mist (pow(1.0 - v, 2.35))
    float lowerHem = smoothstep(0.0, 0.18, v);
    float upperMist = pow(clamp(1.0 - v, 0.0, 1.0), 2.35);
    float altitudeProfile = lowerHem * upperMist;

    // Silky vertical aurora ray striations: smooth multi-frequency sin interference slowly drifting with uTime
    float raySlant = u + v * 0.022 * sin(u * 6.2831853 + uTime * 0.09 + rPhase);
    float s1 = sin(raySlant * 42.0 + uTime * 0.23 + rPhase);
    float s2 = sin(raySlant * 76.0 - uTime * 0.17 + rPhase * 1.73);
    float s3 = sin(raySlant * 121.0 + uTime * 0.29 - v * 1.2 + rPhase * 2.41);
    float interference = s1 * 0.48 + s2 * 0.34 + s3 * 0.18;
    float striations = 0.58 + 0.42 * smoothstep(-0.88, 0.92, interference);

    // Vertical aurora spectral transition: serene oxygen-teal/slate-blue lower hem -> twilight violet/rose crown
    float lateralHue = 0.5 + 0.5 * sin(u * 5.2 + uTime * 0.06 + rPhase);
    vec3 lowerCol = mix(uAuroraTeal, uAuroraBlue, lateralHue * 0.65);
    vec3 crownCol = mix(uAuroraViolet, uAuroraRose, 0.35 + 0.5 * sin(u * 3.8 - uTime * 0.05 + rPhase));
    vec3 baseAurora = mix(lowerCol, crownCol, smoothstep(0.10, 0.72, v));

    // Blend gently with Micro-OLED comfort-clamped theme colors
    vec3 themeLower = mix(uThemePrimary, uThemeAccent, lateralHue);
    vec3 themeUpper = mix(uThemeSecondary, uThemePrimary, 0.35);
    vec3 themeCol = mix(themeLower, themeUpper, smoothstep(0.12, 0.75, v));
    vec3 col = mix(baseAurora, themeCol, ${THEME_MIX_MAX.toFixed(3)});

    // Subtle lower-hem luminosity accent (classic aurora emission band around v ~ 0.16)
    float hemBand = 1.0 + 0.18 * exp(-pow((v - 0.17) / 0.13, 2.0));
    col *= hemBand * vFoldGlow * mix(1.0, 0.78, vDistDim);

    float baseCurtainAlpha = 0.185 + 0.035 * uMidSwell;
    float alpha = baseCurtainAlpha * altitudeProfile * endTaper * striations * vSpatialFade;
    alpha = min(alpha, ${CURTAIN_ALPHA_CAP.toFixed(3)});
    alpha = min(alpha, ${VEIL_ALPHA_CAP.toFixed(3)});
    if (alpha < 0.0012) discard;

    gl_FragColor = vec4(min(col, vec3(${VEIL_COLOR_CAP.toFixed(3)})), alpha);
    #include <colorspace_fragment>
    gl_FragColor.rgb = min(gl_FragColor.rgb, vec3(${VEIL_COLOR_CAP.toFixed(3)}));
}
`;

// ---------------------------------------------------------------------------------------------
// Inner Stage (owns GPU resources only while active or fading out)
// ---------------------------------------------------------------------------------------------
const AuroraNebulaStage: React.FC<SpatialLazyEnvLayerProps & { onIdle: () => void }> = ({
    active,
    envRef,
    onIdle,
}) => {
    const groupRef = useRef<THREE.Group>(null);
    const st = useRef({
        bassSwell: 0,
        midSwell: 0,
    });

    const cloudGeom = useMemo(() => buildNebulaCloudsGeometry(), []);
    const curtainGeom = useMemo(() => buildAuroraCurtainsGeometry(), []);

    const sharedUniforms = useMemo(
        () => ({
            uTime: { value: 0 },
            uVisibility: { value: 0 },
            uViewportH: { value: 1440 },
            uBassSwell: { value: 0 },
            uMidSwell: { value: 0 },
            uAnchor: { value: new THREE.Vector3() },
            uThemePrimary: { value: new THREE.Color('#34586e') },
            uThemeSecondary: { value: new THREE.Color('#493a66') },
            uThemeAccent: { value: new THREE.Color('#2c5d63') },
        }),
        [],
    );

    const cloudMat = useMemo(
        () =>
            new THREE.ShaderMaterial({
                vertexShader: NEBULA_CLOUD_VERT,
                fragmentShader: NEBULA_CLOUD_FRAG,
                uniforms: {
                    ...sharedUniforms,
                    uBaseCol0: { value: new THREE.Color('#2b4865') },
                    uBaseCol1: { value: new THREE.Color('#433560') },
                    uBaseCol2: { value: new THREE.Color('#265359') },
                    uBaseCol3: { value: new THREE.Color('#5c3f52') },
                },
                transparent: true,
                blending: THREE.AdditiveBlending,
                depthWrite: false,
                depthTest: true,
                toneMapped: false,
            }),
        [sharedUniforms],
    );

    const curtainMat = useMemo(
        () =>
            new THREE.ShaderMaterial({
                vertexShader: AURORA_CURTAIN_VERT,
                fragmentShader: AURORA_CURTAIN_FRAG,
                uniforms: {
                    ...sharedUniforms,
                    uAuroraTeal: { value: new THREE.Color('#265359') },
                    uAuroraBlue: { value: new THREE.Color('#2b4865') },
                    uAuroraViolet: { value: new THREE.Color('#433560') },
                    uAuroraRose: { value: new THREE.Color('#5c3f52') },
                },
                transparent: true,
                blending: THREE.AdditiveBlending,
                side: THREE.DoubleSide,
                depthWrite: false,
                depthTest: true,
                toneMapped: false,
            }),
        [sharedUniforms],
    );

    useEffect(() => {
        if (groupRef.current) {
            groupRef.current.position.copy(envRef.current.anchorPos);
        }
        return () => {
            cloudGeom.dispose();
            curtainGeom.dispose();
            cloudMat.dispose();
            curtainMat.dispose();
        };
    }, [cloudGeom, curtainGeom, cloudMat, curtainMat, envRef]);

    useFrame(() => {
        const env = envRef.current;
        const weight = env.weights.auroraNebula;

        if (!active && weight < 0.003) {
            onIdle();
            return;
        }

        const g = groupRef.current;
        if (!g) return;

        const s = st.current;
        const targetBass = env.isFrozen ? 0 : env.audio.bassSustained;
        const targetMid = env.isFrozen ? 0 : env.audio.midSustained;
        s.bassSwell = THREE.MathUtils.damp(s.bassSwell, targetBass, 1.2, env.rawDt);
        s.midSwell = THREE.MathUtils.damp(s.midSwell, targetMid, 1.35, env.rawDt);

        const visibility = THREE.MathUtils.clamp(weight * env.calmScale, 0, 1);
        g.visible = visibility > 0.001;
        g.position.copy(env.anchorPos);

        sharedUniforms.uTime.value = env.uTime;
        sharedUniforms.uVisibility.value = visibility;
        sharedUniforms.uViewportH.value = env.viewportHeight;
        sharedUniforms.uBassSwell.value = s.bassSwell;
        sharedUniforms.uMidSwell.value = s.midSwell;
        sharedUniforms.uAnchor.value.copy(env.anchorPos);
        sharedUniforms.uThemePrimary.value.copy(env.colors.primary);
        sharedUniforms.uThemeSecondary.value.copy(env.colors.secondary);
        sharedUniforms.uThemeAccent.value.copy(env.colors.accent);
    });

    return (
        <group ref={groupRef} name="spatial-aurora-nebula">
            <points
                name="aurora-nebula-clouds"
                geometry={cloudGeom}
                material={cloudMat}
                renderOrder={-94}
                frustumCulled={false}
            />
            <mesh
                name="aurora-silk-curtains"
                geometry={curtainGeom}
                material={curtainMat}
                renderOrder={-93}
                frustumCulled={false}
            />
        </group>
    );
};

/** Lazy GPU mount wrapper: zero VRAM / zero draw calls when inactive and faded out. */
export const SpatialAuroraNebula: React.FC<SpatialLazyEnvLayerProps> = (props) => {
    const [mounted, setMounted] = useState(props.active);

    useEffect(() => {
        if (props.active) setMounted(true);
    }, [props.active]);

    if (!mounted) return null;
    return <AuroraNebulaStage {...props} onIdle={() => setMounted(false)} />;
};
