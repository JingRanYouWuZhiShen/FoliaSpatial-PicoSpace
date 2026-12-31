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
// Redesigned as multi-layered 3D Gossamer Silk Wave Ribbons (飘逸丝绸波浪带):
// Strictly 3 Draw Calls, zero per-frame JS heap allocations, 100% GPU analytical 3D ribbon manifold:
//   Layer A (renderOrder -93): Translucent Silk Chiffon Veil (THREE.Mesh, 7 undulating S-curve silk membranes)
//   Layer B (renderOrder -92): Woven Gossamer Silk Threads (THREE.Mesh, 7 ribbons x 24 parallel threads = 168 threads,
//                              120 segments/thread -> 40,656 vertices in 1 merged billboarded BufferGeometry)
//   Layer C (renderOrder -91): Wave-Riding Harmonic Silk Stardust (THREE.Points, 980 floating micro-sparks & bokeh motes)

const SILK_SEED = 20261231;
const RIBBON_COUNT = 7;
const THREADS_PER_RIBBON = 24;
const THREAD_SEGMENTS = 120;
const THREAD_STATIONS = THREAD_SEGMENTS + 1; // 121

const VEIL_U_SEGMENTS = 104;
const VEIL_V_SEGMENTS = 10;
const VEIL_U_STATIONS = VEIL_U_SEGMENTS + 1; // 105
const VEIL_V_STATIONS = VEIL_V_SEGMENTS + 1; // 11

const PLUCK_SLOT_COUNT = 8;
const STARDUST_COUNT = 980; // 140 motes per silk wave ribbon

const CORE_COLOR_CAP = MICRO_OLED_COMFORT_LIMITS.coreColorCap; // 0.65
const VEIL_COLOR_CAP = MICRO_OLED_COMFORT_LIMITS.veilColorCap; // 0.48
const THEME_MIX_MAX = MICRO_OLED_COMFORT_LIMITS.themeMixWeight; // 0.26
const THREAD_ALPHA_CAP = 0.62;
const VEIL_ALPHA_CAP = 0.082;
const STARDUST_ALPHA_CAP = 0.46;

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

interface SilkRibbonSpec {
    /** 4-point 3D Cubic Bezier spine forming an organic spatial S-wave ribbon */
    p0: readonly [number, number, number];
    p1: readonly [number, number, number];
    p2: readonly [number, number, number];
    p3: readonly [number, number, number];
    /** Half-width of the woven 24-thread silk wave sheet in meters */
    sheetHalfWidth: number;
    /** Individual thread half-width in meters */
    threadHalfWidth: number;
    /** Base palette hue coordinate [0..4) */
    hueBase: number;
}

// 7 embracing 360° 3D S-curve silk wave ribbons spanning mid-far forward vista, wings, canopy, and aft sanctuary.
// Forward ribbons sit comfortably at z = -12m..-26m behind the 3D lyrics stage (z = -2.5m..-6m), while the central
// lyric reading sightline cone automatically softens background brightness to preserve crisp lyric legibility.
const RIBBON_SPECS: readonly SilkRibbonSpec[] = [
    // 0: Mid-Far Front-Upper Flowing S-Ribbon (sweeps gracefully from left-mid up across upper-front to right-far)
    {
        p0: [-19.5, -1.6, -11.2],
        p1: [-7.2, 6.6, -16.8],
        p2: [6.4, 1.5, -19.4],
        p3: [20.2, 7.4, -13.2],
        sheetHalfWidth: 2.25,
        threadHalfWidth: 0.044,
        hueBase: 0.08,
    },
    // 1: Mid-Far Front-Lower Counter-Swooping S-Ribbon (interlocks with Ribbon 0 across lower-mid front horizon)
    {
        p0: [19.2, 3.4, -11.0],
        p1: [6.8, -5.0, -15.8],
        p2: [-6.6, -1.5, -18.4],
        p3: [-19.8, -5.2, -12.4],
        sheetHalfWidth: 2.12,
        threadHalfWidth: 0.042,
        hueBase: 1.12,
    },
    // 2: Deep Panoramic Horizon Serpentine Wave (wide undulating backdrop across z = -17m..-26m)
    {
        p0: [-25.5, 2.8, -16.5],
        p1: [-8.8, -3.2, -25.4],
        p2: [9.2, 4.4, -25.8],
        p3: [25.5, -1.6, -17.0],
        sheetHalfWidth: 2.75,
        threadHalfWidth: 0.048,
        hueBase: 2.08,
    },
    // 3: Port Wing Embracing Silk Stream (left 360° wing flowing from aft-left into front-left vista)
    {
        p0: [-13.4, -3.4, 16.5],
        p1: [-17.8, 4.8, 5.2],
        p2: [-15.8, -3.6, -5.6],
        p3: [-11.2, 4.0, -15.6],
        sheetHalfWidth: 2.18,
        threadHalfWidth: 0.043,
        hueBase: 2.95,
    },
    // 4: Starboard Wing Embracing Silk Stream (right 360° wing flowing from front-right into aft-right vista)
    {
        p0: [11.4, -3.0, -15.4],
        p1: [16.2, 4.6, -5.2],
        p2: [17.8, -3.5, 5.4],
        p3: [13.4, 3.8, 16.5],
        sheetHalfWidth: 2.18,
        threadHalfWidth: 0.043,
        hueBase: 0.64,
    },
    // 5: Zenith Celestial Silk Canopy (high overhead S-veil arching across the upper dome)
    {
        p0: [-18.2, 8.2, -14.2],
        p1: [-5.8, 14.0, -3.6],
        p2: [6.4, 9.4, 5.6],
        p3: [18.4, 13.2, 14.8],
        sheetHalfWidth: 2.55,
        threadHalfWidth: 0.047,
        hueBase: 1.66,
    },
    // 6: Aft Sanctuary Horizon Silk Wave (rear +Z sweeping S-ribbon completing 360° surround)
    {
        p0: [22.4, -2.4, 14.4],
        p1: [7.4, 5.4, 22.4],
        p2: [-7.6, -3.4, 22.4],
        p3: [-22.4, 3.8, 14.4],
        sheetHalfWidth: 2.45,
        threadHalfWidth: 0.046,
        hueBase: 3.38,
    },
];

// Band-to-ribbon routing pools so bass, mid, and treble pulses sweep fitting spatial silk waves
const BAND_RIBBONS: readonly (readonly number[])[] = [
    [0, 1, 2, 5, 6], // 0 = bass / downbeat: grand front S-waves, deep horizon, zenith canopy & aft wave
    [0, 1, 3, 4, 2], // 1 = mid / melody: front S-waves & left/right embracing streams
    [0, 1, 3, 4, 5], // 2 = treble: upper/lower front waves, lateral wings & high canopy
];

const evalCubicBezierPoint = (
    spec: SilkRibbonSpec,
    u: number,
    out: THREE.Vector3,
): THREE.Vector3 => {
    const inv = 1.0 - u;
    const inv2 = inv * inv;
    const u2 = u * u;
    const b0 = inv2 * inv;
    const b1 = 3.0 * inv2 * u;
    const b2 = 3.0 * inv * u2;
    const b3 = u2 * u;
    return out.set(
        b0 * spec.p0[0] + b1 * spec.p1[0] + b2 * spec.p2[0] + b3 * spec.p3[0],
        b0 * spec.p0[1] + b1 * spec.p1[1] + b2 * spec.p2[1] + b3 * spec.p3[1],
        b0 * spec.p0[2] + b1 * spec.p1[2] + b2 * spec.p2[2] + b3 * spec.p3[2],
    );
};

interface SampledSpineFrame {
    pts: THREE.Vector3[];
    tangents: THREE.Vector3[];
    n1: THREE.Vector3[];
    n2: THREE.Vector3[];
    arcLen: number;
}

function sampleRibbonSpineFrame(spec: SilkRibbonSpec, stationCount: number): SampledSpineFrame {
    const segCount = stationCount - 1;
    const pts = Array.from({ length: stationCount }, () => new THREE.Vector3());
    const tangents = Array.from({ length: stationCount }, () => new THREE.Vector3());
    const n1 = Array.from({ length: stationCount }, () => new THREE.Vector3());
    const n2 = Array.from({ length: stationCount }, () => new THREE.Vector3());

    const upHint = new THREE.Vector3(0, 1, 0);
    const altHint = new THREE.Vector3(1, 0, 0);

    let arcLen = 0;
    for (let i = 0; i < stationCount; i += 1) {
        const u = i / segCount;
        evalCubicBezierPoint(spec, u, pts[i]!);
        if (i > 0) {
            arcLen += pts[i]!.distanceTo(pts[i - 1]!);
        }
    }

    for (let i = 0; i < stationCount; i += 1) {
        const prev = pts[Math.max(0, i - 1)]!;
        const next = pts[Math.min(segCount, i + 1)]!;
        const T = tangents[i]!;
        T.subVectors(next, prev).normalize();

        const N1 = n1[i]!;
        const N2 = n2[i]!;
        if (i === 0) {
            const ref = Math.abs(T.dot(upHint)) < 0.92 ? upHint : altHint;
            N1.crossVectors(ref, T).normalize();
            N2.crossVectors(T, N1).normalize();
        } else {
            N1.copy(n1[i - 1]!);
            N1.addScaledVector(T, -N1.dot(T));
            if (N1.lengthSq() < 1e-6) {
                N1.crossVectors(upHint, T);
            }
            N1.normalize();
            N2.crossVectors(T, N1).normalize();
        }
    }

    return { pts, tangents, n1, n2, arcLen };
}

interface BuiltSilkWaveGeometries {
    veilGeom: THREE.BufferGeometry;
    threadGeom: THREE.BufferGeometry;
    stardustGeom: THREE.BufferGeometry;
}

function buildSilkWaveGeometries(): BuiltSilkWaveGeometries {
    const rnd = makeRng(SILK_SEED);

    // --- 1. Thread Buffer Allocations (7 ribbons x 24 threads x 121 stations x 2 sides = 40,656 verts) ---
    const totalThreads = RIBBON_COUNT * THREADS_PER_RIBBON; // 168
    const vertsPerThread = THREAD_STATIONS * 2; // 242
    const totalThreadVerts = totalThreads * vertsPerThread; // 40,656
    const totalThreadIndices = totalThreads * THREAD_SEGMENTS * 6; // 120,960

    const tPositions = new Float32Array(totalThreadVerts * 3);
    const tTangents = new Float32Array(totalThreadVerts * 3);
    const tNormals1 = new Float32Array(totalThreadVerts * 3);
    const tNormals2 = new Float32Array(totalThreadVerts * 3);
    const tCoords = new Float32Array(totalThreadVerts * 4); // (u, lateralS, quadSide, ribbonIdx)
    const tMeta = new Float32Array(totalThreadVerts * 4);   // (sheetHalfWidth, threadHalfWidth, ribbonPhase, threadSeed)
    const tIndices = new Uint32Array(totalThreadIndices);

    // --- 2. Chiffon Veil Buffer Allocations (7 ribbons x 105 x 11 = 8,085 verts) ---
    const vertsPerVeil = VEIL_U_STATIONS * VEIL_V_STATIONS; // 1,155
    const totalVeilVerts = RIBBON_COUNT * vertsPerVeil; // 8,085
    const totalVeilIndices = RIBBON_COUNT * VEIL_U_SEGMENTS * VEIL_V_SEGMENTS * 6; // 43,680

    const vPositions = new Float32Array(totalVeilVerts * 3);
    const vTangents = new Float32Array(totalVeilVerts * 3);
    const vNormals1 = new Float32Array(totalVeilVerts * 3);
    const vNormals2 = new Float32Array(totalVeilVerts * 3);
    const vCoords = new Float32Array(totalVeilVerts * 4); // (u, lateralS, hueBase, ribbonIdx)
    const vMeta = new Float32Array(totalVeilVerts * 4);   // (sheetHalfWidth, arcLen, ribbonPhase, 0)
    const vIndices = new Uint16Array(totalVeilIndices);

    // --- 3. Wave-Riding Stardust Allocations (980 motes) ---
    const dPositions = new Float32Array(STARDUST_COUNT * 3);
    const dNormals1 = new Float32Array(STARDUST_COUNT * 3);
    const dNormals2 = new Float32Array(STARDUST_COUNT * 3);
    const dCoords = new Float32Array(STARDUST_COUNT * 4); // (uAlong, lateralS, normalLift, ribbonIdx)
    const dMeta = new Float32Array(STARDUST_COUNT * 4);   // (sheetHalfWidth, worldSize, ribbonPhase, moteSeed)

    const motesPerRibbon = Math.floor(STARDUST_COUNT / RIBBON_COUNT); // 140

    let tvCursor = 0;
    let tiCursor = 0;
    let vvCursor = 0;
    let viCursor = 0;
    let dCursor = 0;

    for (let rIdx = 0; rIdx < RIBBON_COUNT; rIdx += 1) {
        const spec = RIBBON_SPECS[rIdx]!;
        const ribbonPhase = (rIdx * 1.47 + rnd() * 0.65) % (Math.PI * 2.0);

        const threadFrame = sampleRibbonSpineFrame(spec, THREAD_STATIONS);
        const veilFrame = sampleRibbonSpineFrame(spec, VEIL_U_STATIONS);

        // A. Emit continuous translucent silk chiffon veil grid
        const veilBaseVert = vvCursor;
        for (let iu = 0; iu < VEIL_U_STATIONS; iu += 1) {
            const u = iu / VEIL_U_SEGMENTS;
            const pt = veilFrame.pts[iu]!;
            const T = veilFrame.tangents[iu]!;
            const N1 = veilFrame.n1[iu]!;
            const N2 = veilFrame.n2[iu]!;

            for (let iv = 0; iv < VEIL_V_STATIONS; iv += 1) {
                const lateralS = (iv / VEIL_V_SEGMENTS) * 2.0 - 1.0;

                const c3 = vvCursor * 3;
                vPositions[c3] = pt.x;
                vPositions[c3 + 1] = pt.y;
                vPositions[c3 + 2] = pt.z;

                vTangents[c3] = T.x;
                vTangents[c3 + 1] = T.y;
                vTangents[c3 + 2] = T.z;

                vNormals1[c3] = N1.x;
                vNormals1[c3 + 1] = N1.y;
                vNormals1[c3 + 2] = N1.z;

                vNormals2[c3] = N2.x;
                vNormals2[c3 + 1] = N2.y;
                vNormals2[c3 + 2] = N2.z;

                const c4 = vvCursor * 4;
                vCoords[c4] = u;
                vCoords[c4 + 1] = lateralS;
                vCoords[c4 + 2] = spec.hueBase;
                vCoords[c4 + 3] = rIdx;

                vMeta[c4] = spec.sheetHalfWidth;
                vMeta[c4 + 1] = veilFrame.arcLen;
                vMeta[c4 + 2] = ribbonPhase;
                vMeta[c4 + 3] = 0;

                vvCursor += 1;
            }
        }

        for (let iu = 0; iu < VEIL_U_SEGMENTS; iu += 1) {
            for (let iv = 0; iv < VEIL_V_SEGMENTS; iv += 1) {
                const a = veilBaseVert + iu * VEIL_V_STATIONS + iv;
                const b = a + 1;
                const c = a + VEIL_V_STATIONS;
                const d = c + 1;

                vIndices[viCursor] = a;
                vIndices[viCursor + 1] = c;
                vIndices[viCursor + 2] = b;
                vIndices[viCursor + 3] = b;
                vIndices[viCursor + 4] = c;
                vIndices[viCursor + 5] = d;
                viCursor += 6;
            }
        }

        // B. Emit 24 parallel woven gossamer silk threads across the ribbon sheet [-1..+1]
        for (let thIdx = 0; thIdx < THREADS_PER_RIBBON; thIdx += 1) {
            const threadBaseVert = tvCursor;
            const baseS = (thIdx / (THREADS_PER_RIBBON - 1)) * 2.0 - 1.0;
            // Subtle organic silk-loom spacing nuance while preserving clean parallel comb order
            const jitterS =
                thIdx === 0 || thIdx === THREADS_PER_RIBBON - 1
                    ? 0.0
                    : (rnd() - 0.5) * (0.55 / THREADS_PER_RIBBON);
            const lateralS = THREE.MathUtils.clamp(baseS + jitterS, -1.0, 1.0);

            // Outer border hems & every 4th primary warp filament are slightly more prominent
            const isEdgeHem = thIdx === 0 || thIdx === THREADS_PER_RIBBON - 1;
            const isPrimaryWarp = thIdx % 4 === 0;
            const widthScale = isEdgeHem
                ? 1.28
                : isPrimaryWarp
                    ? lerp(1.06, 1.18, rnd())
                    : lerp(0.72, 0.94, rnd());
            const subThreadHalfW = spec.threadHalfWidth * widthScale;
            const threadSeed = rnd();

            for (let s = 0; s < THREAD_STATIONS; s += 1) {
                const u = s / THREAD_SEGMENTS;
                const pt = threadFrame.pts[s]!;
                const T = threadFrame.tangents[s]!;
                const N1 = threadFrame.n1[s]!;
                const N2 = threadFrame.n2[s]!;

                for (let sideIdx = 0; sideIdx < 2; sideIdx += 1) {
                    const side = sideIdx === 0 ? -1.0 : 1.0;

                    const c3 = tvCursor * 3;
                    tPositions[c3] = pt.x;
                    tPositions[c3 + 1] = pt.y;
                    tPositions[c3 + 2] = pt.z;

                    tTangents[c3] = T.x;
                    tTangents[c3 + 1] = T.y;
                    tTangents[c3 + 2] = T.z;

                    tNormals1[c3] = N1.x;
                    tNormals1[c3 + 1] = N1.y;
                    tNormals1[c3 + 2] = N1.z;

                    tNormals2[c3] = N2.x;
                    tNormals2[c3 + 1] = N2.y;
                    tNormals2[c3 + 2] = N2.z;

                    const c4 = tvCursor * 4;
                    tCoords[c4] = u;
                    tCoords[c4 + 1] = lateralS;
                    tCoords[c4 + 2] = side;
                    tCoords[c4 + 3] = rIdx;

                    tMeta[c4] = spec.sheetHalfWidth;
                    tMeta[c4 + 1] = subThreadHalfW;
                    tMeta[c4 + 2] = ribbonPhase;
                    tMeta[c4 + 3] = threadSeed;

                    tvCursor += 1;
                }
            }

            for (let s = 0; s < THREAD_SEGMENTS; s += 1) {
                const a = threadBaseVert + s * 2;
                const b = a + 1;
                const c = a + 2;
                const d = a + 3;

                tIndices[tiCursor] = a;
                tIndices[tiCursor + 1] = c;
                tIndices[tiCursor + 2] = b;
                tIndices[tiCursor + 3] = b;
                tIndices[tiCursor + 4] = c;
                tIndices[tiCursor + 5] = d;
                tiCursor += 6;
            }
        }

        // C. Seed wave-riding harmonic floating stardust & fine micro-sparks around the silk wave crests
        const moteCount =
            rIdx === RIBBON_COUNT - 1 ? STARDUST_COUNT - dCursor : motesPerRibbon;
        for (let m = 0; m < moteCount; m += 1) {
            const bellU = (rnd() + rnd()) * 0.5;
            const uAlong = lerp(0.08, 0.92, bellU);
            const stIdx = Math.min(THREAD_SEGMENTS, Math.round(uAlong * THREAD_SEGMENTS));
            const pt = threadFrame.pts[stIdx]!;
            const N1 = threadFrame.n1[stIdx]!;
            const N2 = threadFrame.n2[stIdx]!;

            const lateralS = (rnd() * 2.0 - 1.0) * 1.28;
            const normalLift = (rnd() - 0.5) * 2.15;

            const c3 = dCursor * 3;
            dPositions[c3] = pt.x;
            dPositions[c3 + 1] = pt.y;
            dPositions[c3 + 2] = pt.z;

            dNormals1[c3] = N1.x;
            dNormals1[c3 + 1] = N1.y;
            dNormals1[c3 + 2] = N1.z;

            dNormals2[c3] = N2.x;
            dNormals2[c3 + 1] = N2.y;
            dNormals2[c3 + 2] = N2.z;

            // 70% crisp luminous silk micro-sparks, 30% velvety soft-focus bokeh orbs
            const isBokeh = rnd() > 0.70;
            const worldSize = isBokeh
                ? lerp(0.125, 0.255, rnd())
                : lerp(0.046, 0.105, Math.pow(rnd(), 1.2));

            const c4 = dCursor * 4;
            dCoords[c4] = uAlong;
            dCoords[c4 + 1] = lateralS;
            dCoords[c4 + 2] = normalLift;
            dCoords[c4 + 3] = rIdx;

            dMeta[c4] = spec.sheetHalfWidth;
            dMeta[c4 + 1] = worldSize;
            dMeta[c4 + 2] = ribbonPhase;
            dMeta[c4 + 3] = rnd();

            dCursor += 1;
        }
    }

    const veilGeom = new THREE.BufferGeometry();
    veilGeom.setAttribute('position', new THREE.BufferAttribute(vPositions, 3));
    veilGeom.setAttribute('aSilkTangent', new THREE.BufferAttribute(vTangents, 3));
    veilGeom.setAttribute('aSilkN1', new THREE.BufferAttribute(vNormals1, 3));
    veilGeom.setAttribute('aSilkN2', new THREE.BufferAttribute(vNormals2, 3));
    veilGeom.setAttribute('aSilkCoord', new THREE.BufferAttribute(vCoords, 4));
    veilGeom.setAttribute('aSilkMeta', new THREE.BufferAttribute(vMeta, 4));
    veilGeom.setIndex(new THREE.BufferAttribute(vIndices, 1));

    const threadGeom = new THREE.BufferGeometry();
    threadGeom.setAttribute('position', new THREE.BufferAttribute(tPositions, 3));
    threadGeom.setAttribute('aSilkTangent', new THREE.BufferAttribute(tTangents, 3));
    threadGeom.setAttribute('aSilkN1', new THREE.BufferAttribute(tNormals1, 3));
    threadGeom.setAttribute('aSilkN2', new THREE.BufferAttribute(tNormals2, 3));
    threadGeom.setAttribute('aSilkCoord', new THREE.BufferAttribute(tCoords, 4));
    threadGeom.setAttribute('aSilkMeta', new THREE.BufferAttribute(tMeta, 4));
    threadGeom.setIndex(new THREE.BufferAttribute(tIndices, 1));

    const stardustGeom = new THREE.BufferGeometry();
    stardustGeom.setAttribute('position', new THREE.BufferAttribute(dPositions, 3));
    stardustGeom.setAttribute('aSilkN1', new THREE.BufferAttribute(dNormals1, 3));
    stardustGeom.setAttribute('aSilkN2', new THREE.BufferAttribute(dNormals2, 3));
    stardustGeom.setAttribute('aMoteCoord', new THREE.BufferAttribute(dCoords, 4));
    stardustGeom.setAttribute('aMoteMeta', new THREE.BufferAttribute(dMeta, 4));

    return { veilGeom, threadGeom, stardustGeom };
}

// ---------------------------------------------------------------------------------------------
// Shared Analytical 3D Silk Wave Manifold GLSL (keeps Veil, 168 Threads, and Stardust 100% locked)
// ---------------------------------------------------------------------------------------------
const GLSL_SILK_WAVE_MANIFOLD = /* glsl */ `
const float PI_VAL = 3.14159265;

vec3 sampleSilkPalette(float h, vec3 c0, vec3 c1, vec3 c2, vec3 c3) {
    float t = mod(h, 4.0);
    if (t < 1.0) return mix(c0, c1, smoothstep(0.0, 1.0, t));
    if (t < 2.0) return mix(c1, c2, smoothstep(0.0, 1.0, t - 1.0));
    if (t < 3.0) return mix(c2, c3, smoothstep(0.0, 1.0, t - 2.0));
    return mix(c3, c0, smoothstep(0.0, 1.0, t - 3.0));
}

// Softly attenuates mid/far silk brightness directly behind the central -Z lyric reading sightline
// without punching an abrupt hole, preserving 100% lyric contrast while keeping mid-far silk visible.
float evalLyricSightlineSoftener(vec3 anchorRelPos, float minFactor) {
    if (anchorRelPos.z >= -1.5) return 1.0;
    float invZ = 1.0 / max(-anchorRelPos.z, 1.5);
    float tanX = abs(anchorRelPos.x) * invZ;
    float tanY = abs(anchorRelPos.y - 0.16) * invZ;
    float inSightBox = (1.0 - smoothstep(0.30, 0.68, tanX))
                     * (1.0 - smoothstep(0.16, 0.42, tanY));
    return mix(1.0, minFactor, inSightBox);
}

struct SilkWaveSample {
    vec3 offset;
    vec3 sheetNormal;
    float sheenFlow;
    float pluckGlow;
};

SilkWaveSample evalSilkWaveManifold(
    float u,
    float lateralS,
    float ribbonIdx,
    float sheetHalfWidth,
    float ribbonPhase,
    vec3 n1,
    vec3 n2
) {
    float uClamped = clamp(u, 0.0, 1.0);
    float sinU = max(sin(PI_VAL * uClamped), 0.0);
    float pinEnv = pow(sinU, 0.52);

    // 1. Multi-harmonic traveling 3D S-wave undulation along the ribbon spine
    float flowDir = mod(ribbonIdx, 2.0) < 0.5 ? 1.0 : -1.0;
    float tFlow = uTime * flowDir;

    float w1A = sin(uClamped * 5.6 - tFlow * 0.48 + ribbonPhase);
    float w2A = 0.42 * sin(uClamped * 11.2 - tFlow * 0.82 + ribbonPhase * 1.73);
    float w1B = cos(uClamped * 4.7 - tFlow * 0.41 + ribbonPhase * 1.29);
    float w2B = 0.36 * sin(uClamped * 9.4 + tFlow * 0.64 + ribbonPhase * 2.17);

    float spineAmp = (1.08 + 0.46 * uBassSwell + 0.32 * uMidSwell) * (0.28 + 0.72 * pinEnv);
    vec2 spineDisp = vec2(w1A + w2A, (w1B + w2B) * 0.82) * spineAmp;

    // 2. Smooth 3D ribbon twist & banking -> creates authentic optical caustic silk folds!
    float twistAngle = ribbonPhase * 0.75
        + (uClamped - 0.5) * 3.15 * flowDir
        + 1.08 * sin(uClamped * 4.1 - tFlow * 0.33 + ribbonPhase * 0.9)
        + 0.30 * uMidSwell * sin(uClamped * 6.8 - tFlow * 0.66);

    float ct = cos(twistAngle);
    float st = sin(twistAngle);
    vec3 latAxis = n1 * ct + n2 * st;
    vec3 normAxis = -n1 * st + n2 * ct;

    // 3. Breathing ribbon sheet width & transverse wind-in-silk flutter across [-1..+1]
    float widthTaper = 0.30 + 0.78 * pow(sinU, 0.58);
    float widthBreath = 0.84 + 0.22 * sin(uClamped * 4.8 - tFlow * 0.36 + ribbonPhase * 1.4) + 0.14 * uBassSwell;
    float latDist = lateralS * sheetHalfWidth * widthTaper * widthBreath;

    float flutterWave = sin(lateralS * 3.4 + uClamped * 7.8 - tFlow * 0.96 + ribbonPhase)
        + 0.42 * cos(lateralS * 5.8 - uClamped * 11.4 + tFlow * 1.22 + ribbonPhase * 0.6);
    float hemFlex = 0.42 + 0.58 * min(abs(lateralS), 1.25);
    float flutterAmp = (0.22 + 0.18 * uMidSwell + 0.14 * uTrebleSwell) * hemFlex * (0.35 + 0.65 * pinEnv);
    float normalDisp = flutterWave * flutterAmp;

    // 4. Continuous autonomous flowing light sheen (流光高光扫掠)
    float absS = abs(lateralS);
    float sweepCoord1 = fract(uClamped * 1.15 - uTime * 0.135 * flowDir + ribbonPhase * 0.159 - absS * 0.075);
    float sweepBell1 = exp(-pow((sweepCoord1 - 0.5) * 4.6, 2.0));
    float sweepCoord2 = fract(uClamped * 1.85 - uTime * 0.21 * flowDir + ribbonPhase * 0.371 + 0.43 - absS * 0.055);
    float sweepBell2 = exp(-pow((sweepCoord2 - 0.5) * 5.8, 2.0)) * 0.65;
    float sheenFlow = clamp(sweepBell1 + sweepBell2, 0.0, 1.25);

    // 5. Beat-triggered V-chevron harmonic wave packets gliding across all 24 parallel threads
    float pluckGlow = 0.0;
    float pluckLift = 0.0;
    for (int i = 0; i < ${PLUCK_SLOT_COUNT}; i++) {
        vec4 pk = uPlucks[i];
        if (abs(pk.x - ribbonIdx) < 0.25) {
            float age = uTime - pk.y;
            if (age >= 0.0 && age < 4.2) {
                float attack = smoothstep(0.0, 0.055, age);
                float fade = 1.0 - smoothstep(2.6, 4.1, age);
                float speed = 0.44;
                // Subtle V-chevron lag from ribbon spine out to the silk hems
                float chevronLag = absS * 0.065;
                float front = pk.w >= 0.0
                    ? (age * speed - 0.06 - chevronLag)
                    : (1.06 - age * speed + chevronLag);
                float du = uClamped - front;
                float packet = exp(-du * du * 24.0) * attack * fade * pk.z;
                pluckGlow += packet;
                pluckLift += packet * (0.26 * sin(du * 19.0) + 0.16) * pinEnv;
            }
        }
    }
    pluckGlow = min(pluckGlow, 1.45);

    vec3 totalOffset = n1 * spineDisp.x
        + n2 * spineDisp.y
        + latAxis * latDist
        + normAxis * (normalDisp + pluckLift);

    return SilkWaveSample(totalOffset, normalize(normAxis), sheenFlow, pluckGlow);
}
`;

// ---------------------------------------------------------------------------------------------
// Layer A Shaders: Translucent Silk Chiffon Veil (soft cohesive silk membrane between threads)
// ---------------------------------------------------------------------------------------------
const SILK_VEIL_VERT = /* glsl */ `
attribute vec3 aSilkTangent;
attribute vec3 aSilkN1;
attribute vec3 aSilkN2;
attribute vec4 aSilkCoord; // (u, lateralS, hueBase, ribbonIdx)
attribute vec4 aSilkMeta;  // (sheetHalfWidth, arcLen, ribbonPhase, 0)

uniform float uTime;
uniform float uVisibility;
uniform float uBassSwell;
uniform float uMidSwell;
uniform float uTrebleSwell;
uniform vec3 uAnchor;
uniform vec4 uPlucks[${PLUCK_SLOT_COUNT}];

uniform vec3 uSilkCol0;
uniform vec3 uSilkCol1;
uniform vec3 uSilkCol2;
uniform vec3 uSilkCol3;
uniform vec3 uThemePrimary;
uniform vec3 uThemeSecondary;
uniform vec3 uThemeAccent;

varying float vU;
varying float vLateralS;
varying float vAlpha;
varying vec3 vColor;

${GLSL_LYRIC_CORRIDOR_FN}
${GLSL_SILK_WAVE_MANIFOLD}

void main() {
    if (uVisibility <= 0.002) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        vU = 0.0;
        vLateralS = 0.0;
        vAlpha = 0.0;
        vColor = vec3(0.0);
        return;
    }

    float u = aSilkCoord.x;
    float lateralS = aSilkCoord.y;
    float hueBase = aSilkCoord.z;
    float ribbonIdx = aSilkCoord.w;

    float sheetHalfWidth = aSilkMeta.x;
    float ribbonPhase = aSilkMeta.z;

    SilkWaveSample smp = evalSilkWaveManifold(
        u,
        lateralS,
        ribbonIdx,
        sheetHalfWidth,
        ribbonPhase,
        aSilkN1,
        aSilkN2
    );

    vec3 localPos = position + smp.offset;
    vec3 worldPos = (modelMatrix * vec4(localPos, 1.0)).xyz;
    vec3 worldNorm = normalize(mat3(modelMatrix) * smp.sheetNormal);

    vec3 toCam = cameraPosition - worldPos;
    float camDist = max(length(toCam), 0.001);
    vec3 viewDir = toCam / camDist;

    // Grazing-angle silky Fresnel sheen so twisted ribbon folds glow like real translucent organza/chiffon
    float ndotv = abs(dot(worldNorm, viewDir));
    float fresnelSilk = mix(1.42, 0.58, pow(ndotv, 0.65));

    float nearFade = smoothstep(3.5, 5.5, camDist);
    float farFade = mix(1.0, 0.55, smoothstep(14.0, 36.0, camDist));
    vec3 anchorRel = worldPos - uAnchor;
    float corridor = evalLyricCorridorClearance(anchorRel, 0.94);
    float sightSoft = evalLyricSightlineSoftener(anchorRel, 0.28);

    float audioLift = 1.0 + 0.18 * uBassSwell + 0.16 * uMidSwell + 0.45 * smp.pluckGlow + 0.22 * smp.sheenFlow;

    float hueCoord = hueBase + u * 0.92 + lateralS * 0.28 + 0.14 * sin(uTime * 0.12 + ribbonPhase);
    vec3 baseCol = sampleSilkPalette(hueCoord, uSilkCol0, uSilkCol1, uSilkCol2, uSilkCol3);
    vec3 themeTint = mix(uThemePrimary, uThemeAccent, 0.5 + 0.5 * lateralS);
    vec3 col = mix(baseCol, themeTint, ${THEME_MIX_MAX.toFixed(3)});
    col = mix(col, mix(uSilkCol2, uThemeSecondary, 0.30) * 1.18, clamp(smp.sheenFlow * 0.28 + smp.pluckGlow * 0.42, 0.0, 0.68));

    vU = u;
    vLateralS = lateralS;
    vAlpha = uVisibility * nearFade * farFade * corridor * sightSoft * fresnelSilk * audioLift;
    vColor = min(col, vec3(${VEIL_COLOR_CAP.toFixed(3)}));

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

const SILK_VEIL_FRAG = /* glsl */ `
varying float vU;
varying float vLateralS;
varying float vAlpha;
varying vec3 vColor;

void main() {
    if (vAlpha <= 0.002) discard;

    float endTaper = pow(max(sin(3.14159265 * clamp(vU, 0.0, 1.0)), 0.0), 0.85);
    // Softly feather lateral hems while keeping subtle luminous edge density
    float absS = clamp(abs(vLateralS), 0.0, 1.0);
    float lateralProfile = (0.62 + 0.38 * smoothstep(0.15, 0.82, absS)) * (1.0 - smoothstep(0.86, 1.0, absS));

    float alpha = min(vAlpha * endTaper * lateralProfile * 0.048, ${VEIL_ALPHA_CAP.toFixed(3)});
    if (alpha < 0.0012) discard;

    gl_FragColor = vec4(min(vColor, vec3(${VEIL_COLOR_CAP.toFixed(3)})), alpha);
    #include <colorspace_fragment>
    gl_FragColor.rgb = min(gl_FragColor.rgb, vec3(${VEIL_COLOR_CAP.toFixed(3)}));
}
`;

// ---------------------------------------------------------------------------------------------
// Layer B Shaders: 168 Woven Parallel Gossamer Silk Threads (Camera-Billboarded Antialiased Ribbons)
// ---------------------------------------------------------------------------------------------
const SILK_THREADS_VERT = /* glsl */ `
attribute vec3 aSilkTangent;
attribute vec3 aSilkN1;
attribute vec3 aSilkN2;
attribute vec4 aSilkCoord; // (u, lateralS, quadSide, ribbonIdx)
attribute vec4 aSilkMeta;  // (sheetHalfWidth, threadHalfWidth, ribbonPhase, threadSeed)

uniform float uTime;
uniform float uVisibility;
uniform float uViewportH;
uniform float uBassSwell;
uniform float uMidSwell;
uniform float uTrebleSwell;
uniform vec3 uAnchor;
uniform vec4 uPlucks[${PLUCK_SLOT_COUNT}];

uniform vec3 uSilkCol0;
uniform vec3 uSilkCol1;
uniform vec3 uSilkCol2;
uniform vec3 uSilkCol3;
uniform vec3 uThemePrimary;
uniform vec3 uThemeSecondary;
uniform vec3 uThemeAccent;

varying float vRibbonU;
varying float vQuadV;
varying float vAlpha;
varying float vHighlight;
varying vec3 vColor;

${GLSL_LYRIC_CORRIDOR_FN}
${GLSL_SILK_WAVE_MANIFOLD}

void main() {
    if (uVisibility <= 0.002) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        vRibbonU = 0.0;
        vQuadV = 0.0;
        vAlpha = 0.0;
        vHighlight = 0.0;
        vColor = vec3(0.0);
        return;
    }

    float u = aSilkCoord.x;
    float lateralS = aSilkCoord.y;
    float quadSide = aSilkCoord.z;
    float ribbonIdx = aSilkCoord.w;

    float sheetHalfWidth = aSilkMeta.x;
    float threadHalfWidth = aSilkMeta.y;
    float ribbonPhase = aSilkMeta.z;
    float threadSeed = aSilkMeta.w;

    SilkWaveSample smp = evalSilkWaveManifold(
        u,
        lateralS,
        ribbonIdx,
        sheetHalfWidth,
        ribbonPhase,
        aSilkN1,
        aSilkN2
    );

    // Finite-difference deformed thread tangent for accurate camera-facing billboard cross-axis & Kajiya-Kay sheen
    float du = 0.007;
    float uPrev = max(0.0, u - du);
    float uNext = min(1.0, u + du);
    vec3 offPrev = evalSilkWaveManifold(uPrev, lateralS, ribbonIdx, sheetHalfWidth, ribbonPhase, aSilkN1, aSilkN2).offset;
    vec3 offNext = evalSilkWaveManifold(uNext, lateralS, ribbonIdx, sheetHalfWidth, ribbonPhase, aSilkN1, aSilkN2).offset;

    // Approximate spine chord step from base tangent (average ribbon arc length ~36m)
    vec3 dPosDu = aSilkTangent * 36.0 + (offNext - offPrev) / max(uNext - uPrev, 0.004);
    vec3 localCenter = position + smp.offset;
    vec3 localTangent = normalize(dPosDu);

    vec3 worldCenter = (modelMatrix * vec4(localCenter, 1.0)).xyz;
    vec3 worldTangent = normalize(mat3(modelMatrix) * localTangent);
    vec3 worldSheetNormal = normalize(mat3(modelMatrix) * smp.sheetNormal);

    vec3 toCam = cameraPosition - worldCenter;
    float camDist = max(length(toCam), 0.001);
    vec3 viewDir = toCam / camDist;

    vec3 crossVec = cross(worldTangent, viewDir);
    float crossLen = length(crossVec);
    vec3 fallbackAxis = normalize(mat3(modelMatrix) * aSilkN1);
    vec3 ribbonRight = crossLen > 0.001 ? (crossVec / crossLen) : fallbackAxis;

    // Sub-pixel analytical AA floor: keep fine silk thread >= ~3.4px across dual-4K Micro-OLED with energy conservation
    float focalY = max(uViewportH * projectionMatrix[1][1] * 0.5, 360.0);
    float minWorldHalfW = 1.72 * camDist / focalY;
    float naturalHalfW = threadHalfWidth
        * (0.45 + 0.55 * sin(PI_VAL * clamp(u, 0.0, 1.0)))
        * (1.0 + 0.16 * smp.sheenFlow + 0.24 * smp.pluckGlow);
    float effHalfW = max(naturalHalfW, minWorldHalfW);
    float aaEnergyScale = clamp(naturalHalfW / max(effHalfW, 0.0001), 0.44, 1.0);

    vec3 finalWorldPos = worldCenter + ribbonRight * (quadSide * effHalfW);

    // Kajiya-Kay anisotropic silk fiber sheen + caustic edge-fold accumulation balance
    float sinTV = sqrt(max(0.0, 1.0 - pow(dot(worldTangent, viewDir), 2.0)));
    float kajiyaSheen = pow(sinTV, 2.2);
    float sheetNdotV = abs(dot(worldSheetNormal, viewDir));
    // Gently moderate individual thread alpha when 24 threads overlap edge-on at a caustic fold so the fold glows silkily without clipping
    float causticBalance = mix(0.48, 1.0, smoothstep(0.0, 0.48, sheetNdotV));

    float nearFade = smoothstep(3.2, 4.8, camDist);
    float farDimT = smoothstep(14.0, 38.0, camDist);
    float farAlpha = mix(1.0, 0.62, farDimT);

    vec3 anchorRel = worldCenter - uAnchor;
    float corridor = evalLyricCorridorClearance(anchorRel, 0.94);
    float sightSoft = evalLyricSightlineSoftener(anchorRel, 0.36);

    // Delicate per-thread shimmer & hem accentuation
    float hemAccent = 0.86 + 0.24 * smoothstep(0.55, 1.0, abs(lateralS));
    float threadShimmer = 0.82 + 0.18 * sin(threadSeed * 19.4 + u * 6.2 - uTime * 0.65);
    float highlight = clamp(0.42 * smp.sheenFlow + 0.78 * smp.pluckGlow + 0.24 * kajiyaSheen, 0.0, 1.45);
    float audioLift = 1.0 + 0.16 * uMidSwell + 0.16 * uTrebleSwell + 0.36 * highlight;

    vRibbonU = u;
    vQuadV = quadSide;
    vHighlight = highlight;
    vAlpha = uVisibility
        * nearFade
        * farAlpha
        * corridor
        * sightSoft
        * aaEnergyScale
        * causticBalance
        * hemAccent
        * threadShimmer
        * audioLift;

    // Luminous two-tone iridescent silk gradient across both u (length) and lateralS (width)
    float hueBase = ribbonIdx * 0.62 + u * 0.95 + lateralS * 0.38 + 0.12 * sin(uTime * 0.11 + ribbonPhase);
    vec3 baseCol = sampleSilkPalette(hueBase, uSilkCol0, uSilkCol1, uSilkCol2, uSilkCol3);
    vec3 themeCol = lateralS < -0.25
        ? uThemePrimary
        : (lateralS > 0.25 ? uThemeAccent : uThemeSecondary);
    vec3 col = mix(baseCol, themeCol, ${THEME_MIX_MAX.toFixed(3)});

    // Translucent pearlescent highlight along gliding light sweeps & beat chevron pulses
    vec3 pearlSheen = mix(uSilkCol2, mix(vec3(0.72, 0.78, 0.86), uThemeAccent, 0.32), 0.48) * 1.16;
    col = mix(col, pearlSheen, clamp(highlight * 0.52, 0.0, 0.72));
    col *= (0.86 + 0.22 * kajiyaSheen) * mix(1.0, 0.82, farDimT);

    vColor = min(col, vec3(${CORE_COLOR_CAP.toFixed(3)}));
    gl_Position = projectionMatrix * viewMatrix * vec4(finalWorldPos, 1.0);
}
`;

const SILK_THREADS_FRAG = /* glsl */ `
varying float vRibbonU;
varying float vQuadV;
varying float vAlpha;
varying float vHighlight;
varying vec3 vColor;

void main() {
    if (vAlpha <= 0.002) discard;

    float u = clamp(vRibbonU, 0.0, 1.0);
    float v = clamp(vQuadV, -1.0, 1.0);

    // Smooth longitudinal end-taper into pure #000000 Micro-OLED black
    float endTaper = pow(max(sin(3.14159265 * u), 0.0), 0.72);

    // Crisp luminous silk filament core + translucent gossamer halo
    float core = exp(-v * v * 15.5) * 0.84;
    float halo = exp(-v * v * 3.0) * 0.28;
    float edgeFeather = 1.0 - smoothstep(0.80, 1.0, abs(v));
    float profile = (core + halo) * edgeFeather;

    float alpha = min(vAlpha * profile * endTaper * 0.84, ${THREAD_ALPHA_CAP.toFixed(3)});
    if (alpha < 0.0015) discard;

    float coreRatio = clamp(core / max(core + halo, 0.001), 0.0, 1.0);
    vec3 col = vColor * (0.86 + 0.24 * coreRatio + 0.16 * vHighlight * coreRatio);

    gl_FragColor = vec4(min(col, vec3(${CORE_COLOR_CAP.toFixed(3)})), alpha);
    #include <colorspace_fragment>
    gl_FragColor.rgb = min(gl_FragColor.rgb, vec3(${CORE_COLOR_CAP.toFixed(3)}));
}
`;

// ---------------------------------------------------------------------------------------------
// Layer C Shaders: Wave-Riding Harmonic Silk Stardust (Micro-Sparks & Soft Bokeh Floating Dust)
// ---------------------------------------------------------------------------------------------
const SILK_STARDUST_VERT = /* glsl */ `
attribute vec3 aSilkN1;
attribute vec3 aSilkN2;
attribute vec4 aMoteCoord; // (uAlong, lateralS, normalLift, ribbonIdx)
attribute vec4 aMoteMeta;  // (sheetHalfWidth, worldSize, ribbonPhase, moteSeed)

uniform float uTime;
uniform float uVisibility;
uniform float uViewportH;
uniform float uBassSwell;
uniform float uMidSwell;
uniform float uTrebleSwell;
uniform vec3 uAnchor;
uniform vec4 uPlucks[${PLUCK_SLOT_COUNT}];

uniform vec3 uSilkCol0;
uniform vec3 uSilkCol1;
uniform vec3 uSilkCol2;
uniform vec3 uSilkCol3;
uniform vec3 uThemePrimary;
uniform vec3 uThemeAccent;

varying vec3 vColor;
varying float vAlpha;
varying float vSoftness;

${GLSL_LYRIC_CORRIDOR_FN}
${GLSL_SILK_WAVE_MANIFOLD}

void cullMote() {
    gl_PointSize = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = vec3(0.0);
    vAlpha = 0.0;
    vSoftness = 0.0;
}

void main() {
    if (uVisibility <= 0.002) {
        cullMote();
        return;
    }

    float uAlong = aMoteCoord.x;
    float lateralS = aMoteCoord.y;
    float normalLift = aMoteCoord.z;
    float ribbonIdx = aMoteCoord.w;

    float sheetHalfWidth = aMoteMeta.x;
    float worldSize = aMoteMeta.y;
    float ribbonPhase = aMoteMeta.z;
    float moteSeed = aMoteMeta.w;

    // Evaluate live silk wave position so stardust genuinely rides and rises off the undulating silk crests
    SilkWaveSample smp = evalSilkWaveManifold(
        uAlong,
        clamp(lateralS, -1.15, 1.15),
        ribbonIdx,
        sheetHalfWidth,
        ribbonPhase,
        aSilkN1,
        aSilkN2
    );

    float t = uTime * (0.16 + 0.08 * moteSeed) + moteSeed * 6.2831853;
    vec3 curlDrift = vec3(
        sin(t + position.y * 0.22) * cos(t * 0.71 - position.z * 0.17),
        sin(t * 0.86 + position.z * 0.19) * cos(t * 0.63 + position.x * 0.18),
        cos(t * 0.77 - position.x * 0.21) * sin(t * 0.69 + position.y * 0.19)
    ) * (0.45 + 0.55 * moteSeed);

    // Beat pulse & light sweep gently waft motes away from the silk crest
    float crestLift = normalLift * (0.68 + 0.36 * smp.pluckGlow + 0.18 * uTrebleSwell);
    vec3 localPos = position + smp.offset + smp.sheetNormal * crestLift + curlDrift;

    vec3 worldPos = (modelMatrix * vec4(localPos, 1.0)).xyz;
    float camDist = distance(worldPos, cameraPosition);

    float nearFade = smoothstep(3.2, 4.8, camDist);
    float farDimT = smoothstep(13.0, 38.0, camDist);
    vec3 anchorRel = worldPos - uAnchor;
    float corridor = evalLyricCorridorClearance(anchorRel, 0.94);
    float sightSoft = evalLyricSightlineSoftener(anchorRel, 0.32);

    float twinkle = 0.54 + 0.46 * sin(uTime * (0.95 + 1.15 * moteSeed) + moteSeed * 18.8495);
    float energy = 0.18 + 0.18 * twinkle + 0.26 * smp.pluckGlow + 0.14 * smp.sheenFlow;
    float trebleBoost = 1.0 + uTrebleSwell * (0.42 + 0.28 * twinkle) + 0.16 * uMidSwell;

    float alpha = energy * trebleBoost * uVisibility * nearFade * corridor * sightSoft * mix(1.0, 0.44, farDimT);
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

    float dynSize = worldSize * (1.0 + 0.22 * uTrebleSwell + 0.30 * smp.pluckGlow);
    float px = dynSize * uViewportH * projectionMatrix[1][1] * 0.5 / (-mvPos.z);
    gl_PointSize = clamp(px, 2.2, 16.5);
    gl_Position = projectionMatrix * mvPos;

    float hueCoord = ribbonIdx * 0.62 + uAlong * 0.95 + moteSeed * 1.15;
    vec3 dustBase = sampleSilkPalette(hueCoord, uSilkCol0, uSilkCol1, uSilkCol2, uSilkCol3);
    vec3 themeTint = mix(uThemePrimary, uThemeAccent, moteSeed);
    vec3 col = mix(dustBase, themeTint, ${THEME_MIX_MAX.toFixed(3)});
    col *= (0.92 + 0.28 * smp.pluckGlow + 0.18 * uTrebleSwell) * mix(1.0, 0.78, farDimT);

    vColor = min(col, vec3(${CORE_COLOR_CAP.toFixed(3)}));
    vAlpha = alpha;
    vSoftness = smoothstep(0.11, 0.22, worldSize);
}
`;

const SILK_STARDUST_FRAG = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
varying float vSoftness;

void main() {
    vec2 pt = gl_PointCoord - vec2(0.5);
    float r = length(pt);
    if (r >= 0.5) discard;

    // Dual-character dust profile: crisp diamond-round micro-sparks (vSoftness~0) & velvety bokeh orbs (vSoftness~1)
    float bokehHalo = pow(clamp(1.0 - r * 2.0, 0.0, 1.0), 1.75);
    float sparkCore = exp(-r * r * 26.0);
    float profile = mix(sparkCore * 0.85 + bokehHalo * 0.35, bokehHalo * 0.72 + sparkCore * 0.28, vSoftness);

    float alpha = min(vAlpha * profile, ${STARDUST_ALPHA_CAP.toFixed(3)});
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
        lastPluckedRibbon: -1,
    });

    const { veilGeom, threadGeom, stardustGeom } = useMemo(() => buildSilkWaveGeometries(), []);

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
            // Luminous translucent Micro-OLED safe silk palette (Moonlit Aqua, Iris Violet, Rose Champagne, Celadon Jade)
            uSilkCol0: { value: new THREE.Color('#4cc2e4') },
            uSilkCol1: { value: new THREE.Color('#9a84ea') },
            uSilkCol2: { value: new THREE.Color('#df96ba') },
            uSilkCol3: { value: new THREE.Color('#56d2b6') },
            uThemePrimary: { value: new THREE.Color('#4f7898') },
            uThemeSecondary: { value: new THREE.Color('#746296') },
            uThemeAccent: { value: new THREE.Color('#528c8a') },
        }),
        [],
    );

    const veilMat = useMemo(
        () =>
            new THREE.ShaderMaterial({
                vertexShader: SILK_VEIL_VERT,
                fragmentShader: SILK_VEIL_FRAG,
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

    const threadMat = useMemo(
        () =>
            new THREE.ShaderMaterial({
                vertexShader: SILK_THREADS_VERT,
                fragmentShader: SILK_THREADS_FRAG,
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
            veilGeom.dispose();
            threadGeom.dispose();
            stardustGeom.dispose();
            veilMat.dispose();
            threadMat.dispose();
            stardustMat.dispose();
        };
    }, [veilGeom, threadGeom, stardustGeom, veilMat, threadMat, stardustMat, envRef]);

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
        s.bassSwell = THREE.MathUtils.damp(s.bassSwell, frozen ? 0 : env.audio.bassSustained, 1.5, env.rawDt);
        s.midSwell = THREE.MathUtils.damp(s.midSwell, frozen ? 0 : env.audio.midSustained, 1.9, env.rawDt);
        s.trebleSwell = THREE.MathUtils.damp(s.trebleSwell, frozen ? 0 : env.audio.trebleSustained, 2.3, env.rawDt);

        // Track beat/band onset pulses and write into 8-slot chevron wave ring buffer (zero heap allocations)
        if (env.audio.pulseSeq !== s.lastPulseSeq) {
            s.lastPulseSeq = env.audio.pulseSeq;
            if (!frozen && weight > 0.01) {
                const bandPool = BAND_RIBBONS[env.audio.pulseBand] ?? BAND_RIBBONS[1]!;
                s.bandRoundRobin = (s.bandRoundRobin + 1) % 9973;
                let primaryRibbon = bandPool[s.bandRoundRobin % bandPool.length]!;
                if (primaryRibbon === s.lastPluckedRibbon && bandPool.length > 1) {
                    primaryRibbon = bandPool[(s.bandRoundRobin + 1) % bandPool.length]!;
                }
                s.lastPluckedRibbon = primaryRibbon;

                const strength = THREE.MathUtils.clamp(env.audio.pulseStrength, 0.24, 1.30);
                const travelDir = (s.bandRoundRobin & 1) === 0 ? 1.0 : -1.0;

                const slotA = sharedUniforms.uPlucks.value[s.pluckCursor]!;
                slotA.set(primaryRibbon, env.uTime, strength, travelDir);
                s.pluckCursor = (s.pluckCursor + 1) % PLUCK_SLOT_COUNT;

                // Strong downbeats fan out a counter-flowing companion wave on a complementary silk ribbon
                if (env.audio.pulseBand === 0 && strength > 0.72 && bandPool.length > 2) {
                    const companionRibbon = bandPool[(s.bandRoundRobin + 2) % bandPool.length]!;
                    if (companionRibbon !== primaryRibbon) {
                        const slotB = sharedUniforms.uPlucks.value[s.pluckCursor]!;
                        slotB.set(companionRibbon, env.uTime, strength * 0.82, -travelDir);
                        s.pluckCursor = (s.pluckCursor + 1) % PLUCK_SLOT_COUNT;
                    }
                }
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
                name="silk-wave-chiffon-veil"
                geometry={veilGeom}
                material={veilMat}
                renderOrder={-93}
                frustumCulled={false}
            />
            <mesh
                name="silk-wave-woven-threads"
                geometry={threadGeom}
                material={threadMat}
                renderOrder={-92}
                frustumCulled={false}
            />
            <points
                name="silk-wave-harmonic-stardust"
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
