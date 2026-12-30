import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import {
    GLSL_LYRIC_CORRIDOR_FN,
    MICRO_OLED_COMFORT_LIMITS,
    type SpatialLazyEnvLayerProps,
} from './spatialEnvTypes';

// src/spatial/SpatialSilkStrings.tsx
// "流光丝弦" (silk-strings) 360° WebXR background for PICO Space Pro (dual-4K Micro-OLED #000000).
// Strictly 2 Draw Calls:
//   Layer A (renderOrder -92): Long-Arc Multi-Strand Silk Bundles (THREE.Mesh, 10 bundles x 6 strands = 60 strands,
//                              84 segments/strand -> 10,200 vertices in 1 merged billboarded quad-ribbon BufferGeometry)
//   Layer B (renderOrder -91): Gossamer Harmonic Stardust (THREE.Points, 520 rosin stardust motes)

const SILK_SEED = 20260827;
const BUNDLE_COUNT = 10;
const STRANDS_PER_BUNDLE = 6;
const SEGMENTS_PER_STRAND = 84;
const STATIONS_PER_STRAND = SEGMENTS_PER_STRAND + 1; // 85
const PLUCK_SLOT_COUNT = 6;
const STARDUST_COUNT = 520; // 52 motes per bundle mid-span

const CORE_COLOR_CAP = MICRO_OLED_COMFORT_LIMITS.coreColorCap; // 0.65
const THEME_MIX_MAX = MICRO_OLED_COMFORT_LIMITS.themeMixWeight; // 0.26
const SILK_ALPHA_CAP = 0.45;
const STARDUST_ALPHA_CAP = 0.34;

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

interface SilkBundleSpec {
    p0: readonly [number, number, number];
    p1: readonly [number, number, number];
    /** 3D catenary / bow-arch sag vector peaking at u = 0.5 */
    arch: readonly [number, number, number];
    /** Base ribbon half-width in meters (inner core is ~25% of this, outer gossamer halo fills [-1, 1]) */
    halfWidth: number;
    /** Base palette index [0..3] */
    hueBase: number;
}

// 10 graceful spatial filament bundles spanning 25m..45m (within 24m..48m) at distances 12.6m..31.0m (within 9m..34m),
// framing left/right wings, upper canopy, lower cradles, aft bridge, and deep oblique vistas while clearing the -Z lyric corridor.
const BUNDLE_SPECS: readonly SilkBundleSpec[] = [
    // 0: Port Wing Sweeping Arch (~35.1m)
    { p0: [-11.5, -2.6, -18.5], p1: [-13.2, 4.4, 15.0], arch: [-2.6, -2.4, 0.0], halfWidth: 0.092, hueBase: 0.1 },
    // 1: Starboard Wing Sweeping Arch (~35.1m)
    { p0: [11.8, 3.6, -18.2], p1: [13.0, -3.0, 15.5], arch: [2.6, -2.2, 0.0], halfWidth: 0.092, hueBase: 1.1 },
    // 2: Upper Forward Canopy Bow (~40.1m)
    { p0: [-19.5, 9.6, -16.2], p1: [19.2, 11.0, -12.8], arch: [0.0, 3.4, -3.2], halfWidth: 0.102, hueBase: 2.0 },
    // 3: Port Deep Oblique Vista (~39.2m)
    { p0: [-8.4, 6.4, -23.5], p1: [-22.0, -4.8, 10.2], arch: [-3.4, -1.8, -2.2], halfWidth: 0.098, hueBase: 2.8 },
    // 4: Starboard Deep Oblique Vista (~39.3m)
    { p0: [8.6, -4.6, -23.2], p1: [22.4, 6.6, 10.6], arch: [3.4, -1.6, -2.2], halfWidth: 0.098, hueBase: 1.6 },
    // 5: Zenith Celestial Harp Span (~44.8m)
    { p0: [-14.2, 14.8, -15.8], p1: [13.6, 14.0, 18.2], arch: [1.4, 2.6, 0.0], halfWidth: 0.106, hueBase: 0.6 },
    // 6: Port Near-Mid Lower Silk Cradle (~25.1m)
    { p0: [-8.6, -4.6, -12.4], p1: [-13.2, -3.0, 11.6], arch: [-1.8, -1.5, 0.0], halfWidth: 0.078, hueBase: 3.3 },
    // 7: Starboard Near-Mid Lower Silk Cradle (~25.1m)
    { p0: [8.8, -4.4, -12.2], p1: [13.5, -2.8, 11.8], arch: [1.8, -1.5, 0.0], halfWidth: 0.078, hueBase: 2.3 },
    // 8: Aft Sanctuary Horizon Bridge (~40.9m)
    { p0: [-20.0, 2.4, 16.2], p1: [19.8, 4.4, 18.0], arch: [0.0, -2.8, 3.2], halfWidth: 0.100, hueBase: 0.9 },
    // 9: Deep Forward-High Horizon Bow (~42.3m)
    { p0: [-20.5, 7.4, -22.0], p1: [20.5, 8.5, -21.2], arch: [0.0, 3.2, -3.6], halfWidth: 0.108, hueBase: 1.85 },
];

// Band-to-bundle routing pools so bass, mid, and treble plucks dance across fitting spatial elevations
const BAND_BUNDLES: readonly (readonly number[])[] = [
    [0, 1, 8, 5, 9], // 0 = bass / downbeat: sweeping wings, aft bridge & grand overhead spans
    [0, 1, 2, 3, 4], // 1 = mid / melody: lateral wings, upper bow & oblique vistas
    [6, 7, 2, 5, 3, 4], // 2 = treble: intimate near-mid cradles & high canopy strings
];

const CATENARY_K = 1.15;
const CATENARY_DENOM = Math.cosh(CATENARY_K) - 1.0;

/** Normalized catenary arch profile: 0 at u=0 and u=1, peaking smoothly at 1.0 at u=0.5 */
const evalCatenaryArch = (u: number): number =>
    (Math.cosh(CATENARY_K) - Math.cosh((2.0 * u - 1.0) * CATENARY_K)) / CATENARY_DENOM;

const evalBundlePoint = (spec: SilkBundleSpec, u: number, out: THREE.Vector3): THREE.Vector3 => {
    const c = evalCatenaryArch(u);
    return out.set(
        lerp(spec.p0[0], spec.p1[0], u) + spec.arch[0] * c,
        lerp(spec.p0[1], spec.p1[1], u) + spec.arch[1] * c,
        lerp(spec.p0[2], spec.p1[2], u) + spec.arch[2] * c,
    );
};

interface BuiltSilkGeometries {
    silkGeom: THREE.BufferGeometry;
    stardustGeom: THREE.BufferGeometry;
}

function buildSilkAndStardustGeometries(): BuiltSilkGeometries {
    const rnd = makeRng(SILK_SEED);

    const totalStrands = BUNDLE_COUNT * STRANDS_PER_BUNDLE; // 60
    const vertsPerStrand = STATIONS_PER_STRAND * 2; // 170
    const totalVerts = totalStrands * vertsPerStrand; // 10,200
    const trisPerStrand = SEGMENTS_PER_STRAND * 2; // 168
    const totalIndices = totalStrands * trisPerStrand * 3; // 30,240

    const positions = new Float32Array(totalVerts * 3);
    const tangents = new Float32Array(totalVerts * 3);
    const normals1 = new Float32Array(totalVerts * 3);
    const normals2 = new Float32Array(totalVerts * 3);
    const silkCoords = new Float32Array(totalVerts * 4); // (u, side, bundleIdx, strandIdx)
    const silkMeta = new Float32Array(totalVerts * 4);   // (arcLen, halfWidth, bundlePhase, strandPhase)
    const indices = new Uint16Array(totalIndices);

    const stationPts = Array.from({ length: STATIONS_PER_STRAND }, () => new THREE.Vector3());
    const stationT = Array.from({ length: STATIONS_PER_STRAND }, () => new THREE.Vector3());
    const stationN1 = Array.from({ length: STATIONS_PER_STRAND }, () => new THREE.Vector3());
    const stationN2 = Array.from({ length: STATIONS_PER_STRAND }, () => new THREE.Vector3());

    const tmpA = new THREE.Vector3();
    const tmpB = new THREE.Vector3();
    const upHint = new THREE.Vector3(0, 1, 0);
    const altHint = new THREE.Vector3(1, 0, 0);

    // Stardust buffers
    const dustPositions = new Float32Array(STARDUST_COUNT * 3);
    const dustMeta = new Float32Array(STARDUST_COUNT * 4); // (bundleIdx, uAlong, worldSize, phase)
    const motesPerBundle = Math.floor(STARDUST_COUNT / BUNDLE_COUNT); // 52

    let vCursor = 0;
    let iCursor = 0;
    let dustCursor = 0;

    for (let bIdx = 0; bIdx < BUNDLE_COUNT; bIdx += 1) {
        const spec = BUNDLE_SPECS[bIdx]!;
        const bundlePhase = rnd() * Math.PI * 2.0;

        // 1. Sample 3D catenary centerline stations and compute total arc length
        let arcLen = 0;
        for (let s = 0; s < STATIONS_PER_STRAND; s += 1) {
            const u = s / SEGMENTS_PER_STRAND;
            evalBundlePoint(spec, u, stationPts[s]!);
            if (s > 0) {
                arcLen += stationPts[s]!.distanceTo(stationPts[s - 1]!);
            }
        }

        // 2. Build smooth parallel-transport orthonormal frame (T, N1, N2) along the bundle curve
        for (let s = 0; s < STATIONS_PER_STRAND; s += 1) {
            const prev = stationPts[Math.max(0, s - 1)]!;
            const next = stationPts[Math.min(SEGMENTS_PER_STRAND, s + 1)]!;
            const T = stationT[s]!;
            T.subVectors(next, prev).normalize();

            const N1 = stationN1[s]!;
            const N2 = stationN2[s]!;
            if (s === 0) {
                const ref = Math.abs(T.dot(upHint)) < 0.92 ? upHint : altHint;
                N1.crossVectors(ref, T).normalize();
                N2.crossVectors(T, N1).normalize();
            } else {
                // Parallel transport previous N1 onto plane perpendicular to current T
                N1.copy(stationN1[s - 1]!);
                N1.addScaledVector(T, -N1.dot(T));
                if (N1.lengthSq() < 1e-6) {
                    N1.crossVectors(upHint, T);
                }
                N1.normalize();
                N2.crossVectors(T, N1).normalize();
            }
        }

        // 3. Emit 6 sub-strands for this bundle
        for (let stIdx = 0; stIdx < STRANDS_PER_BUNDLE; stIdx += 1) {
            const strandBaseVert = vCursor;
            const strandPhase = (stIdx / STRANDS_PER_BUNDLE) * Math.PI * 2.0 + (rnd() - 0.5) * 0.42;
            const subHalfWidth = spec.halfWidth * lerp(0.76, 1.16, rnd());

            for (let s = 0; s < STATIONS_PER_STRAND; s += 1) {
                const u = s / SEGMENTS_PER_STRAND;
                const pt = stationPts[s]!;
                const T = stationT[s]!;
                const N1 = stationN1[s]!;
                const N2 = stationN2[s]!;

                for (let sideIdx = 0; sideIdx < 2; sideIdx += 1) {
                    const side = sideIdx === 0 ? -1.0 : 1.0;

                    const v3 = vCursor * 3;
                    positions[v3] = pt.x;
                    positions[v3 + 1] = pt.y;
                    positions[v3 + 2] = pt.z;

                    tangents[v3] = T.x;
                    tangents[v3 + 1] = T.y;
                    tangents[v3 + 2] = T.z;

                    normals1[v3] = N1.x;
                    normals1[v3 + 1] = N1.y;
                    normals1[v3 + 2] = N1.z;

                    normals2[v3] = N2.x;
                    normals2[v3 + 1] = N2.y;
                    normals2[v3 + 2] = N2.z;

                    const v4 = vCursor * 4;
                    silkCoords[v4] = u;
                    silkCoords[v4 + 1] = side;
                    silkCoords[v4 + 2] = bIdx;
                    silkCoords[v4 + 3] = stIdx;

                    silkMeta[v4] = arcLen;
                    silkMeta[v4 + 1] = subHalfWidth;
                    silkMeta[v4 + 2] = bundlePhase;
                    silkMeta[v4 + 3] = strandPhase;

                    vCursor += 1;
                }
            }

            for (let s = 0; s < SEGMENTS_PER_STRAND; s += 1) {
                const a = strandBaseVert + s * 2;
                const b = a + 1;
                const c = a + 2;
                const d = a + 3;

                indices[iCursor] = a;
                indices[iCursor + 1] = c;
                indices[iCursor + 2] = b;
                indices[iCursor + 3] = b;
                indices[iCursor + 4] = c;
                indices[iCursor + 5] = d;
                iCursor += 6;
            }
        }

        // 4. Seed gossamer harmonic stardust motes floating around the mid-span of this bundle
        const countForThisBundle =
            bIdx === BUNDLE_COUNT - 1 ? STARDUST_COUNT - dustCursor : motesPerBundle;
        for (let m = 0; m < countForThisBundle; m += 1) {
            // Bell-shaped distribution centered around the bundle mid-span [0.14..0.86]
            const bellU = (rnd() + rnd()) * 0.5; // [0..1] peaked at 0.5
            const uAlong = lerp(0.14, 0.86, bellU);
            const stFloat = uAlong * SEGMENTS_PER_STRAND;
            const stFloor = Math.min(SEGMENTS_PER_STRAND, Math.floor(stFloat));
            const N1 = stationN1[stFloor]!;
            const N2 = stationN2[stFloor]!;

            evalBundlePoint(spec, uAlong, tmpA);

            const radial = lerp(0.32, 2.75, Math.pow(rnd(), 0.78));
            const theta = rnd() * Math.PI * 2.0;
            tmpB.copy(tmpA)
                .addScaledVector(N1, Math.cos(theta) * radial)
                .addScaledVector(N2, Math.sin(theta) * radial * 0.85);

            const d3 = dustCursor * 3;
            dustPositions[d3] = tmpB.x;
            dustPositions[d3 + 1] = tmpB.y;
            dustPositions[d3 + 2] = tmpB.z;

            const d4 = dustCursor * 4;
            dustMeta[d4] = bIdx;
            dustMeta[d4 + 1] = uAlong;
            dustMeta[d4 + 2] = lerp(0.068, 0.215, Math.pow(rnd(), 1.35)); // fine soft-focus rosin mote worldSize
            dustMeta[d4 + 3] = rnd();

            dustCursor += 1;
        }
    }

    const silkGeom = new THREE.BufferGeometry();
    silkGeom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    silkGeom.setAttribute('aSilkTangent', new THREE.BufferAttribute(tangents, 3));
    silkGeom.setAttribute('aSilkN1', new THREE.BufferAttribute(normals1, 3));
    silkGeom.setAttribute('aSilkN2', new THREE.BufferAttribute(normals2, 3));
    silkGeom.setAttribute('aSilkCoord', new THREE.BufferAttribute(silkCoords, 4));
    silkGeom.setAttribute('aSilkMeta', new THREE.BufferAttribute(silkMeta, 4));
    silkGeom.setIndex(new THREE.BufferAttribute(indices, 1));

    const stardustGeom = new THREE.BufferGeometry();
    stardustGeom.setAttribute('position', new THREE.BufferAttribute(dustPositions, 3));
    stardustGeom.setAttribute('aMoteMeta', new THREE.BufferAttribute(dustMeta, 4));

    return { silkGeom, stardustGeom };
}

// ---------------------------------------------------------------------------------------------
// Layer A Shaders: Camera-Facing Multi-Strand Silk Ribbon Bundles
// ---------------------------------------------------------------------------------------------
const SILK_STRINGS_VERT = /* glsl */ `
attribute vec3 aSilkTangent;
attribute vec3 aSilkN1;
attribute vec3 aSilkN2;
attribute vec4 aSilkCoord; // (u, side, bundleIdx, strandIdx)
attribute vec4 aSilkMeta;  // (arcLen, halfWidth, bundlePhase, strandPhase)

uniform float uTime;
uniform float uVisibility;
uniform float uViewportH;
uniform float uBassSwell;
uniform float uMidSwell;
uniform float uTrebleSwell;
uniform vec3 uAnchor;
uniform vec4 uPlucks[${PLUCK_SLOT_COUNT}]; // (bundleIndex, birthTime, strength, travelDir)

uniform vec3 uSilkCol0; // #5c849e cool moonlit cyan-slate
uniform vec3 uSilkCol1; // #8676a3 soft twilight amethyst
uniform vec3 uSilkCol2; // #9c8a76 warm champagne silk
uniform vec3 uSilkCol3; // #568a88 gossamer jade-teal

uniform vec3 uThemePrimary;
uniform vec3 uThemeSecondary;
uniform vec3 uThemeAccent;

varying float vRibbonU;
varying float vRibbonV;
varying float vAlpha;
varying float vPluckGlow;
varying vec3 vColor;

${GLSL_LYRIC_CORRIDOR_FN}

const float PI_VAL = 3.14159265;

vec3 sampleSilkPalette(float h) {
    float t = mod(h, 4.0);
    if (t < 1.0) return mix(uSilkCol0, uSilkCol1, smoothstep(0.0, 1.0, t));
    if (t < 2.0) return mix(uSilkCol1, uSilkCol2, smoothstep(0.0, 1.0, t - 1.0));
    if (t < 3.0) return mix(uSilkCol2, uSilkCol3, smoothstep(0.0, 1.0, t - 2.0));
    return mix(uSilkCol3, uSilkCol0, smoothstep(0.0, 1.0, t - 3.0));
}

// Evaluates transverse displacement (along N1, N2) and accumulates traveling harmonic pluck glow
vec3 evalSilkTransverse(
    float u,
    float bundleIdx,
    float strandIdx,
    float bundlePhase,
    float strandPhase
) {
    float envPin = sin(PI_VAL * clamp(u, 0.0, 1.0));
    float fanEnv = pow(max(envPin, 0.0), 0.68);

    // 1. Living bow-hair sub-strand fanning & gentle helical weave across the 6 filaments
    float twistDir = mod(bundleIdx, 2.0) > 0.5 ? 1.0 : -1.0;
    float weaveAngle = strandPhase
        + u * (3.1 + 0.35 * mod(bundleIdx, 3.0)) * twistDir
        + uTime * 0.075 * twistDir;
    float fanBreath = 0.5 + 0.5 * sin(uTime * 0.21 + bundlePhase + u * 2.3);
    float fanRadius = (0.15 + 0.23 * fanBreath + 0.07 * uMidSwell) * fanEnv;
    vec2 fanDisp = vec2(cos(weaveAngle), sin(weaveAngle) * 0.72) * fanRadius;

    // 2. Continuous supple standing-wave sway: fundamental + 2nd + 3rd harmonics + micro-phase
    float w1 = 0.33 + 0.024 * mod(bundleIdx, 4.0) + strandIdx * 0.006;
    float w2 = 0.59 + 0.032 * mod(bundleIdx, 3.0) + strandIdx * 0.009;
    float w3 = 0.91 + 0.038 * mod(bundleIdx, 5.0) - strandIdx * 0.007;
    float microPh = strandPhase * 0.42;
    float swayAmp = 0.48 + 0.20 * uBassSwell + 0.16 * uMidSwell;

    float h1x = sin(PI_VAL * u) * cos(w1 * uTime + bundlePhase + microPh * 0.45);
    float h2x = 0.34 * sin(2.0 * PI_VAL * u) * cos(w2 * uTime + bundlePhase * 1.37 + microPh * 0.82);
    float h3x = 0.15 * sin(3.0 * PI_VAL * u) * sin(w3 * uTime + bundlePhase * 2.11 + microPh * 1.15);

    float h1y = sin(PI_VAL * u) * sin(w1 * 0.87 * uTime + bundlePhase * 1.21 + microPh * 0.52);
    float h2y = 0.30 * sin(2.0 * PI_VAL * u) * sin(w2 * 0.93 * uTime + bundlePhase * 1.83 + microPh * 0.91);
    float h3y = 0.13 * sin(3.0 * PI_VAL * u) * cos(w3 * 0.89 * uTime + bundlePhase * 2.47 + microPh * 1.28);

    vec2 swayDisp = vec2(h1x + h2x + h3x, (h1y + h2y + h3y) * 0.78) * swayAmp;

    // 3. Harmonic plucking from 6-slot ring buffer: damped transverse oscillation + gliding wave packet
    vec2 pluckDisp = vec2(0.0);
    float glowAcc = 0.0;

    for (int i = 0; i < ${PLUCK_SLOT_COUNT}; i++) {
        vec4 pk = uPlucks[i];
        if (abs(pk.x - bundleIdx) < 0.25) {
            float age = uTime - pk.y;
            if (age >= 0.0 && age < 4.5) {
                float attack = smoothstep(0.0, 0.06, age);
                float decay = exp(-age * 1.06);
                float amp = pk.z * attack * decay;

                float vib1 = sin(PI_VAL * u) * sin(age * 6.6 + microPh * 0.48);
                float vib2 = 0.38 * sin(2.0 * PI_VAL * u) * sin(age * 12.8 + microPh * 0.85 + 0.55);
                float vib3 = 0.17 * sin(3.0 * PI_VAL * u) * sin(age * 18.9 + microPh * 1.18 + 1.10);

                float polAng = bundlePhase * 0.65 + pk.w * 0.7;
                vec2 polDir = vec2(cos(polAng), sin(polAng));
                pluckDisp += polDir * ((vib1 + vib2 + vib3) * 0.34 * amp);

                // Silky harmonic wave packet gliding smoothly from one end of the bundle to the other
                float speed = 0.35;
                float front = pk.w >= 0.0 ? (age * speed - 0.05) : (1.05 - age * speed);
                float du = u - front;
                float packet = exp(-du * du * 26.0) * attack * (1.0 - smoothstep(2.7, 3.9, age)) * pk.z;
                pluckDisp += vec2(-polDir.y, polDir.x) * (packet * 0.13 * sin(du * 21.0) * envPin);
                glowAcc += packet;
            }
        }
    }

    vec2 totalDisp = fanDisp + swayDisp + pluckDisp;
    return vec3(totalDisp, min(glowAcc, 1.35));
}

void main() {
    if (uVisibility <= 0.002) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        vRibbonU = 0.0;
        vRibbonV = 0.0;
        vAlpha = 0.0;
        vPluckGlow = 0.0;
        vColor = vec3(0.0);
        return;
    }

    float u = aSilkCoord.x;
    float side = aSilkCoord.y;
    float bundleIdx = aSilkCoord.z;
    float strandIdx = aSilkCoord.w;

    float arcLen = aSilkMeta.x;
    float halfWidth = aSilkMeta.y;
    float bundlePhase = aSilkMeta.z;
    float strandPhase = aSilkMeta.w;

    vec3 evalCurr = evalSilkTransverse(u, bundleIdx, strandIdx, bundlePhase, strandPhase);
    float uPrev = max(0.0, u - 0.008);
    float uNext = min(1.0, u + 0.008);
    vec2 dispPrev = evalSilkTransverse(uPrev, bundleIdx, strandIdx, bundlePhase, strandPhase).xy;
    vec2 dispNext = evalSilkTransverse(uNext, bundleIdx, strandIdx, bundlePhase, strandPhase).xy;
    vec2 dDispDu = (dispNext - dispPrev) / max(uNext - uPrev, 0.004);

    vec3 localCenter = position + aSilkN1 * evalCurr.x + aSilkN2 * evalCurr.y;
    vec3 localTangent = normalize(aSilkTangent * arcLen + aSilkN1 * dDispDu.x + aSilkN2 * dDispDu.y);

    vec3 worldCenter = (modelMatrix * vec4(localCenter, 1.0)).xyz;
    vec3 worldTangent = normalize(mat3(modelMatrix) * localTangent);

    vec3 toCam = cameraPosition - worldCenter;
    float camDist = max(length(toCam), 0.001);
    vec3 viewDir = toCam / camDist;

    // Camera-facing billboard ribbon cross-axis: cross(normalize(worldTangent), normalize(cameraPosition - worldPos))
    vec3 crossVec = cross(worldTangent, viewDir);
    float crossLen = length(crossVec);
    vec3 fallbackAxis = normalize(mat3(modelMatrix) * aSilkN1);
    vec3 ribbonRight = crossLen > 0.001 ? (crossVec / crossLen) : fallbackAxis;

    // Analytical sub-pixel antialiasing floor: keep quad >= ~4px wide at far distances with energy conservation
    float focalY = max(uViewportH * projectionMatrix[1][1] * 0.5, 360.0);
    float minWorldHalfW = 2.05 * camDist / focalY;
    float naturalHalfW = halfWidth * (0.48 + 0.52 * sin(PI_VAL * clamp(u, 0.0, 1.0))) * (1.0 + 0.14 * evalCurr.z);
    float effHalfW = max(naturalHalfW, minWorldHalfW);
    float aaEnergyScale = clamp(naturalHalfW / max(effHalfW, 0.0001), 0.36, 1.0);

    vec3 finalWorldPos = worldCenter + ribbonRight * (side * effHalfW);

    float nearFade = smoothstep(3.2, 4.6, camDist);
    float corridor = evalLyricCorridorClearance(worldCenter - uAnchor, 0.92);
    float farDimT = smoothstep(14.0, 38.0, camDist);
    float farAlpha = mix(1.0, 0.52, farDimT);

    float strandVariation = 0.78 + 0.22 * sin(strandPhase * 1.7 + u * 4.5 + uTime * 0.35);
    float audioLift = 1.0 + 0.14 * uMidSwell + 0.12 * uTrebleSwell + 0.34 * evalCurr.z;

    vRibbonU = u;
    vRibbonV = side;
    vPluckGlow = evalCurr.z;
    vAlpha = uVisibility * nearFade * corridor * farAlpha * aaEnergyScale * strandVariation * audioLift;

    // Silky harmonic color palette blended softly with comfort-clamped theme colors
    float hueCoord = bundleIdx * 0.67 + strandIdx * 0.18 + u * 0.55 + 0.08 * sin(uTime * 0.08 + bundlePhase);
    vec3 baseCol = sampleSilkPalette(hueCoord);
    vec3 themeCol = mod(bundleIdx + strandIdx, 3.0) < 1.0
        ? uThemePrimary
        : (mod(bundleIdx + strandIdx, 3.0) < 2.0 ? uThemeAccent : uThemeSecondary);
    vec3 col = mix(baseCol, themeCol, ${THEME_MIX_MAX.toFixed(3)});

    // Soft pearl-warmth lift along gliding harmonic wave packet (strictly capped by Micro-OLED core ceiling)
    vec3 harmonicHighlight = mix(col * 1.32, mix(uSilkCol2, uThemeAccent, 0.35) * 1.28, 0.5);
    col = mix(col, harmonicHighlight, clamp(evalCurr.z * 0.65, 0.0, 0.75));
    col *= mix(1.0, 0.76, farDimT);

    vColor = min(col, vec3(${CORE_COLOR_CAP.toFixed(3)}));
    gl_Position = projectionMatrix * viewMatrix * vec4(finalWorldPos, 1.0);
}
`;

const SILK_STRINGS_FRAG = /* glsl */ `
varying float vRibbonU;
varying float vRibbonV;
varying float vAlpha;
varying float vPluckGlow;
varying vec3 vColor;

void main() {
    if (vAlpha <= 0.002) discard;

    float u = clamp(vRibbonU, 0.0, 1.0);
    float v = clamp(vRibbonV, -1.0, 1.0);

    // Smooth longitudinal end-taper so both ends vanish into pure #000000 darkness with zero hard tips
    float endTaper = pow(max(sin(3.14159265 * u), 0.0), 0.8);

    // Antialiased silk cross-section: fine inner core + wide gossamer outer glow + smooth quad-edge feather
    float core = exp(-v * v * 14.0) * 0.55;
    float halo = exp(-v * v * 2.6) * 0.22;
    float edgeFeather = 1.0 - smoothstep(0.82, 1.0, abs(v));
    float profile = (core + halo) * edgeFeather;

    float alpha = min(vAlpha * profile * endTaper * 0.68, ${SILK_ALPHA_CAP.toFixed(3)});
    if (alpha < 0.0015) discard;

    // Subtle luminous core-to-halo sheen across the filament thickness
    float coreRatio = clamp(core / max(core + halo, 0.001), 0.0, 1.0);
    vec3 col = vColor * (0.82 + 0.24 * coreRatio + 0.14 * vPluckGlow * coreRatio);

    gl_FragColor = vec4(min(col, vec3(${CORE_COLOR_CAP.toFixed(3)})), alpha);
    #include <colorspace_fragment>
    gl_FragColor.rgb = min(gl_FragColor.rgb, vec3(${CORE_COLOR_CAP.toFixed(3)}));
}
`;

// ---------------------------------------------------------------------------------------------
// Layer B Shaders: Gossamer Harmonic Stardust (Rosin Motes)
// ---------------------------------------------------------------------------------------------
const SILK_STARDUST_VERT = /* glsl */ `
attribute vec4 aMoteMeta; // (bundleIdx, uAlong, worldSize, phase)

uniform float uTime;
uniform float uVisibility;
uniform float uViewportH;
uniform float uTrebleSwell;
uniform float uMidSwell;
uniform vec3 uAnchor;
uniform vec4 uPlucks[${PLUCK_SLOT_COUNT}];

uniform vec3 uSilkCol0;
uniform vec3 uSilkCol1;
uniform vec3 uSilkCol2;
uniform vec3 uThemePrimary;
uniform vec3 uThemeAccent;

varying vec3 vColor;
varying float vAlpha;

${GLSL_LYRIC_CORRIDOR_FN}

void cullMote() {
    gl_PointSize = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = vec3(0.0);
    vAlpha = 0.0;
}

void main() {
    if (uVisibility <= 0.002) {
        cullMote();
        return;
    }

    float bundleIdx = aMoteMeta.x;
    float uAlong = aMoteMeta.y;
    float worldSize = aMoteMeta.z;
    float phase = aMoteMeta.w;

    // Gentle 3D rosin curl drift around the filament mid-spans
    vec3 p = position;
    float t = uTime * 0.11 + phase * 6.2831853;
    vec3 curl = vec3(
        sin(t + p.y * 0.24) * cos(t * 0.73 - p.z * 0.18),
        sin(t * 0.84 + p.z * 0.21) * cos(t * 0.61 + p.x * 0.19),
        cos(t * 0.79 - p.x * 0.22) * sin(t * 0.67 + p.y * 0.20)
    ) * (0.55 + 0.42 * phase);
    p += curl;

    // Nearby harmonic pluck shimmer as wave packets glide past uAlong on the parent bundle
    float pluckSparkle = 0.0;
    for (int i = 0; i < ${PLUCK_SLOT_COUNT}; i++) {
        vec4 pk = uPlucks[i];
        if (abs(pk.x - bundleIdx) < 0.25) {
            float age = uTime - pk.y;
            if (age >= 0.0 && age < 4.4) {
                float front = pk.w >= 0.0 ? (age * 0.35 - 0.05) : (1.05 - age * 0.35);
                float du = uAlong - front;
                float passWave = exp(-du * du * 14.0) * smoothstep(0.0, 0.10, age) * exp(-age * 0.62);
                pluckSparkle += passWave * pk.z;
            }
        }
    }
    pluckSparkle = min(pluckSparkle, 1.25);

    vec3 worldPos = (modelMatrix * vec4(p, 1.0)).xyz;
    float camDist = distance(worldPos, cameraPosition);

    float nearFade = smoothstep(3.2, 4.6, camDist);
    float corridor = evalLyricCorridorClearance(worldPos - uAnchor, 0.92);
    float farDimT = smoothstep(12.0, 38.0, camDist);

    // Slow gentle shimmer modulated by trebleSustained and passing bundle plucks
    float shimmer = 0.58 + 0.42 * sin(uTime * (0.75 + 0.65 * phase) + phase * 12.56637);
    float trebleLift = 1.0 + uTrebleSwell * (0.35 + 0.25 * shimmer) + 0.12 * uMidSwell;
    float baseAlpha = (0.12 + 0.13 * shimmer + 0.15 * pluckSparkle) * trebleLift;

    float alpha = baseAlpha * uVisibility * nearFade * corridor * mix(1.0, 0.38, farDimT);
    alpha = min(alpha, ${STARDUST_ALPHA_CAP.toFixed(3)});
    if (alpha < 0.002) {
        cullMote();
        return;
    }

    vec4 mvPos = viewMatrix * vec4(worldPos, 1.0);
    if (mvPos.z >= -0.15) {
        cullMote();
        return;
    }

    float dynSize = worldSize * (1.0 + 0.18 * uTrebleSwell + 0.24 * pluckSparkle);
    float px = dynSize * uViewportH * projectionMatrix[1][1] * 0.5 / (-mvPos.z);
    gl_PointSize = clamp(px, 2.4, 15.5);
    gl_Position = projectionMatrix * mvPos;

    vec3 dustBase = phase < 0.45
        ? mix(uSilkCol0, uSilkCol2, phase * 2.0)
        : mix(uSilkCol2, uSilkCol1, (phase - 0.45) * 1.8);
    vec3 themeTint = mix(uThemePrimary, uThemeAccent, phase);
    vec3 col = mix(dustBase, themeTint, ${THEME_MIX_MAX.toFixed(3)});
    col *= (0.86 + 0.24 * pluckSparkle + 0.14 * uTrebleSwell) * mix(1.0, 0.72, farDimT);

    vColor = min(col, vec3(${CORE_COLOR_CAP.toFixed(3)}));
    vAlpha = alpha;
}
`;

const SILK_STARDUST_FRAG = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;

void main() {
    vec2 pt = gl_PointCoord - vec2(0.5);
    float r = length(pt);
    if (r >= 0.5) discard;

    // Soft-focus rosin bokeh profile: wide velvety halo + gentle center
    float softHalo = pow(clamp(1.0 - r * 2.0, 0.0, 1.0), 1.85);
    float silkyCenter = exp(-r * r * 20.0) * 0.38;
    float alpha = min(vAlpha * (softHalo * 0.68 + silkyCenter), ${STARDUST_ALPHA_CAP.toFixed(3)});
    alpha = min(alpha, ${SILK_ALPHA_CAP.toFixed(3)});
    if (alpha < 0.0018) discard;

    gl_FragColor = vec4(min(vColor, vec3(${CORE_COLOR_CAP.toFixed(3)})), alpha);
    #include <colorspace_fragment>
    gl_FragColor.rgb = min(gl_FragColor.rgb, vec3(${CORE_COLOR_CAP.toFixed(3)}));
}
`;

// ---------------------------------------------------------------------------------------------
// Inner Stage (owns GPU resources only while active or fading out)
// ---------------------------------------------------------------------------------------------
const SilkStringsStage: React.FC<SpatialLazyEnvLayerProps & { onIdle: () => void }> = ({
    active,
    envRef,
    onIdle,
}) => {
    const groupRef = useRef<THREE.Group>(null);

    const st = useRef({
        bassSwell: 0,
        midSwell: 0,
        trebleSwell: 0,
        lastPulseSeq: envRef.current.audio.pulseSeq,
        pluckCursor: 0,
        bandRoundRobin: 0,
        lastPluckedBundle: -1,
    });

    const { silkGeom, stardustGeom } = useMemo(() => buildSilkAndStardustGeometries(), []);

    const sharedUniforms = useMemo(
        () => ({
            uTime: { value: 0 },
            uVisibility: { value: 0 },
            uViewportH: { value: 1440 },
            uBassSwell: { value: 0 },
            uMidSwell: { value: 0 },
            uTrebleSwell: { value: 0 },
            uAnchor: { value: new THREE.Vector3() },
            uPlucks: {
                value: Array.from(
                    { length: PLUCK_SLOT_COUNT },
                    () => new THREE.Vector4(-1, -100, 0, 1),
                ),
            },
            uSilkCol0: { value: new THREE.Color('#5c849e') },
            uSilkCol1: { value: new THREE.Color('#8676a3') },
            uSilkCol2: { value: new THREE.Color('#9c8a76') },
            uSilkCol3: { value: new THREE.Color('#568a88') },
            uThemePrimary: { value: new THREE.Color('#4a728a') },
            uThemeSecondary: { value: new THREE.Color('#6a5a86') },
            uThemeAccent: { value: new THREE.Color('#4e7c7b') },
        }),
        [],
    );

    const silkMat = useMemo(
        () =>
            new THREE.ShaderMaterial({
                vertexShader: SILK_STRINGS_VERT,
                fragmentShader: SILK_STRINGS_FRAG,
                uniforms: sharedUniforms,
                transparent: true,
                blending: THREE.AdditiveBlending,
                side: THREE.DoubleSide,
                depthWrite: false,
                depthTest: true,
                toneMapped: false,
            }),
        [sharedUniforms],
    );

    const stardustMat = useMemo(
        () =>
            new THREE.ShaderMaterial({
                vertexShader: SILK_STARDUST_VERT,
                fragmentShader: SILK_STARDUST_FRAG,
                uniforms: sharedUniforms,
                transparent: true,
                blending: THREE.AdditiveBlending,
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
            silkGeom.dispose();
            stardustGeom.dispose();
            silkMat.dispose();
            stardustMat.dispose();
        };
    }, [silkGeom, stardustGeom, silkMat, stardustMat, envRef]);

    useFrame(() => {
        const env = envRef.current;
        const weight = env.weights.silkStrings;

        if (!active && weight < 0.003) {
            onIdle();
            return;
        }

        const g = groupRef.current;
        if (!g) return;

        const s = st.current;
        const frozen = env.isFrozen;
        s.bassSwell = THREE.MathUtils.damp(s.bassSwell, frozen ? 0 : env.audio.bassSustained, 1.4, env.rawDt);
        s.midSwell = THREE.MathUtils.damp(s.midSwell, frozen ? 0 : env.audio.midSustained, 1.8, env.rawDt);
        s.trebleSwell = THREE.MathUtils.damp(s.trebleSwell, frozen ? 0 : env.audio.trebleSustained, 2.2, env.rawDt);

        // Track pulseSeq advances and write into 6-slot pluck ring buffer with zero heap allocations
        if (env.audio.pulseSeq !== s.lastPulseSeq) {
            s.lastPulseSeq = env.audio.pulseSeq;
            if (!frozen && weight > 0.01) {
                const bandPool = BAND_BUNDLES[env.audio.pulseBand] ?? BAND_BUNDLES[1]!;
                s.bandRoundRobin = (s.bandRoundRobin + 1) % 9973;
                let candidate = bandPool[s.bandRoundRobin % bandPool.length]!;
                if (candidate === s.lastPluckedBundle && bandPool.length > 1) {
                    candidate = bandPool[(s.bandRoundRobin + 1) % bandPool.length]!;
                }
                s.lastPluckedBundle = candidate;

                const strength = THREE.MathUtils.clamp(env.audio.pulseStrength, 0.20, 1.25);
                const travelDir = (s.bandRoundRobin & 1) === 0 ? 1.0 : -1.0;

                const slot = sharedUniforms.uPlucks.value[s.pluckCursor]!;
                slot.set(candidate, env.uTime, strength, travelDir);
                s.pluckCursor = (s.pluckCursor + 1) % PLUCK_SLOT_COUNT;
            }
        }

        const visibility = THREE.MathUtils.clamp(weight * env.calmScale, 0, 1);
        g.visible = visibility > 0.001;
        g.position.copy(env.anchorPos);

        sharedUniforms.uTime.value = env.uTime;
        sharedUniforms.uVisibility.value = visibility;
        sharedUniforms.uViewportH.value = env.viewportHeight;
        sharedUniforms.uBassSwell.value = s.bassSwell;
        sharedUniforms.uMidSwell.value = s.midSwell;
        sharedUniforms.uTrebleSwell.value = s.trebleSwell;
        sharedUniforms.uAnchor.value.copy(env.anchorPos);
        sharedUniforms.uThemePrimary.value.copy(env.colors.primary);
        sharedUniforms.uThemeSecondary.value.copy(env.colors.secondary);
        sharedUniforms.uThemeAccent.value.copy(env.colors.accent);
    });

    return (
        <group ref={groupRef} name="spatial-silk-strings">
            <mesh
                name="silk-string-bundles"
                geometry={silkGeom}
                material={silkMat}
                renderOrder={-92}
                frustumCulled={false}
            />
            <points
                name="silk-harmonic-stardust"
                geometry={stardustGeom}
                material={stardustMat}
                renderOrder={-91}
                frustumCulled={false}
            />
        </group>
    );
};

/** Lazy GPU mount wrapper: zero VRAM / zero draw calls when inactive and faded out. */
export const SpatialSilkStrings: React.FC<SpatialLazyEnvLayerProps> = (props) => {
    const [mounted, setMounted] = useState(props.active);

    useEffect(() => {
        if (props.active) setMounted(true);
    }, [props.active]);

    if (!mounted) return null;
    return <SilkStringsStage {...props} onIdle={() => setMounted(false)} />;
};
