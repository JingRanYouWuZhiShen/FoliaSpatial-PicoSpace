import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import {
    GLSL_LYRIC_CORRIDOR_FN,
    pushSpatialWakeEmitter,
    type SpatialLazyEnvLayerProps,
} from './spatialEnvTypes';

// src/spatial/SpatialPulseColossus.tsx
// Tier 1「深海迷航」(Particle Subnautica) — 7 Colossal Bioluminescent Deep-Sea Leviathans
// - 7,200 core particles + 1,800 strided mist particles (zero-copy shared VBOs) in 2 Draw Calls:
//     Pass 1 (renderOrder -88, NormalBlending): Crisp-yet-soft bioluminescent core / vein / organ pass
//     Pass 2 (renderOrder -87, AdditiveBlending): 1-in-4 strided translucent abyssal membrane / mist pass
// - 16-Station CPU-Smoothed Parallel-Transport Spine-on-Spline Constant-RAM Uniforms (`uSpinePos[16]`,
//   `uSpineRight[16]`, `uSpineUp[16]`) with damped hydrodynamic banking and analytical curve tangents.
// - Monotonic CPU-integrated biological phase clocks (`uSwimTime`, `uMidTime`, `uSonarPhase`) — zero beat snapping.
// - Zero-EFU algebraic fragment shader + Dual-4K Micro-OLED PPD viewport normalization for standalone PICO 90Hz.
// - 3 continuous 3D swimming trajectories (45% Encircle Orbit, 25% Ghost Pass-Through, 30% Abyssal Cruise).
// - Runs at useFrame priority -5 (after SpatialCloudCrystalEnvironment at -10, before SpatialBiolumWake at 0),
//   pushing frame-rate-independent 30Hz wake emission sockets into env.wakeBus.
// - Zero per-frame heap allocations; lazy GPU mount/unmount with full geometry/material disposal.

export const COLOSSUS_FORMATION_NAMES = [
    'ghost-leviathan',
    'ghost-manta',
    'humpback-whale',
    'abyssal-kraken',
    'emperor-jelly',
    'colossal-nautilus',
    'sea-dragon',
] as const;

export type ColossusFormationName = (typeof COLOSSUS_FORMATION_NAMES)[number];

const FORMATION_COUNT = COLOSSUS_FORMATION_NAMES.length; // 7
const COLOSSUS_PARTICLE_COUNT = 7200;
const MIST_STRIDE = 4;
const MIST_PARTICLE_COUNT = COLOSSUS_PARTICLE_COUNT / MIST_STRIDE; // 1800
const RAW_SPINE_STATIONS = 12;
const SPINE_STATION_COUNT = 16;
const ARC_LUT_SAMPLES = 512;

/** Canonical physical swimming spine length (meters) for each of the 7 leviathans */
const FORMATION_SPINE_LENGTHS: readonly number[] = [
    62.0, // 0: ghost-leviathan
    44.0, // 1: ghost-manta (48m wingspan)
    52.0, // 2: humpback-whale
    50.0, // 3: abyssal-kraken
    44.0, // 4: emperor-jelly
    38.0, // 5: colossal-nautilus
    56.0, // 6: sea-dragon
];

/** Base swimming cruise speeds (m/s) tuned to each species' monumental scale */
const FORMATION_BASE_SPEEDS: readonly number[] = [
    4.9, // 0: ghost-leviathan
    4.6, // 1: ghost-manta
    4.0, // 2: humpback-whale
    4.4, // 3: abyssal-kraken
    3.4, // 4: emperor-jelly
    3.6, // 5: colossal-nautilus
    5.1, // 6: sea-dragon
];

export const COLOSSUS_TUNING = {
    particleCount: COLOSSUS_PARTICLE_COUNT,
    spineStations: SPINE_STATION_COUNT,
    morphDurationSec: 7.5,
    timedEvolutionSec: 54.0,
    /** Ultra-close anti-clipping feather for Ghost Pass-Through comfort */
    nearFade: [0.48, 1.55] as const,
    /** Rich deep-sea visibility across 4m..85m, fading softly beyond 115m..168m */
    farHorizonFade: [115.0, 168.0] as const,
    /** Compact central lyric corridor protection */
    lyricCorridorStrength: 0.70,
    /** Dual-4K Micro-OLED comfortable luminous bioluminescence ceilings (post-colorspace sRGB) */
    coreColorCap: 0.72,
    coreAlphaCap: 0.86,
    mistColorCap: 0.55,
    mistAlphaCap: 0.16,
    themeMixWeight: 0.24,
} as const;

const TAU = Math.PI * 2;
const DEG2RAD = Math.PI / 180;

// ============================================================================
// Deterministic PRNG & Math Utilities
// ============================================================================

const mixHash32 = (h: number): number => {
    let x = (h >>> 0) ^ 0x9e3779b9;
    x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
    x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
    return (x ^ (x >>> 16)) >>> 0;
};

const makeSeededRng = (seed: number) => {
    let s = seed >>> 0;
    return (): number => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
};

const seeded01 = (i: number, salt: number): number => {
    let x = Math.imul(i + 1, 374761393) ^ Math.imul(salt + 1, 668265263);
    x = Math.imul(x ^ (x >>> 13), 1274126177);
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
};

const clamp = (v: number, lo: number, hi: number): number =>
    v < lo ? lo : v > hi ? hi : v;

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

const smoothstepJS = (e0: number, e1: number, x: number): number => {
    const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
};

const smootherstep01 = (t: number): number => {
    const c = clamp(t, 0, 1);
    return c * c * c * (c * (c * 6 - 15) + 10);
};

const glslFloat = (n: number): string => (Number.isInteger(n) ? `${n}.0` : `${n}`);

// ============================================================================
// Coherent Spatial Formation Cache & Shared Scratch Emitter
// Canonical spine coordinates:
//   pos.x = lateral right/left offset (m)
//   pos.y = dorsal/ventral vertical offset (m)
//   pos.z = normalized spine longitudinal parameter s in [0, 1] (0=head, 1=tail)
//   meta  = (sizeMul, colorRole in [0..4], animParam, mistWeight)
// ============================================================================

interface ColossusFormationBuffers {
    pos: Float32Array;  // 9600 * 3
    meta: Float32Array; // 9600 * 4
}

const FORMATION_CACHE: Array<ColossusFormationBuffers | null> = Array.from(
    { length: FORMATION_COUNT },
    () => null,
);

const scratchRawPos = new Float32Array(COLOSSUS_PARTICLE_COUNT * 3);
const scratchRawMeta = new Float32Array(COLOSSUS_PARTICLE_COUNT * 4);
const scratchSortKey = new Float32Array(COLOSSUS_PARTICLE_COUNT);
const scratchOrder = new Int32Array(COLOSSUS_PARTICLE_COUNT);
const SORT_BUCKET_COUNT = 1024;
const scratchBucketCounts = new Int32Array(SORT_BUCKET_COUNT);
const scratchBucketOffsets = new Int32Array(SORT_BUCKET_COUNT);

interface PointEmitter {
    emit: (
        lx: number,
        ly: number,
        s01: number,
        sizeMul: number,
        colorRole: number,
        animParam: number,
        mistWeight: number,
        sortKey?: number,
    ) => void;
    count: () => number;
}

const createScratchEmitter = (): PointEmitter => {
    let cursor = 0;
    return {
        emit: (lx, ly, s01, sizeMul, colorRole, animParam, mistWeight, sortKey) => {
            if (cursor >= COLOSSUS_PARTICLE_COUNT) return;
            const sClamped = clamp(s01, 0, 1);
            const i3 = cursor * 3;
            const i4 = cursor * 4;
            scratchRawPos[i3] = lx;
            scratchRawPos[i3 + 1] = ly;
            scratchRawPos[i3 + 2] = sClamped;
            scratchRawMeta[i4] = sizeMul;
            scratchRawMeta[i4 + 1] = clamp(colorRole, 0, 4);
            scratchRawMeta[i4 + 2] = animParam;
            scratchRawMeta[i4 + 3] = mistWeight;
            scratchSortKey[cursor] = sortKey !== undefined ? sortKey : sClamped;
            cursor += 1;
        },
        count: () => cursor,
    };
};

const finalizeSortedFormation = (filledCount: number): ColossusFormationBuffers => {
    for (let i = filledCount; i < COLOSSUS_PARTICLE_COUNT; i += 1) {
        const src = filledCount > 0 ? i % filledCount : 0;
        scratchRawPos[i * 3] = scratchRawPos[src * 3]!;
        scratchRawPos[i * 3 + 1] = scratchRawPos[src * 3 + 1]!;
        scratchRawPos[i * 3 + 2] = scratchRawPos[src * 3 + 2]!;
        scratchRawMeta[i * 4] = scratchRawMeta[src * 4]!;
        scratchRawMeta[i * 4 + 1] = scratchRawMeta[src * 4 + 1]!;
        scratchRawMeta[i * 4 + 2] = scratchRawMeta[src * 4 + 2]!;
        scratchRawMeta[i * 4 + 3] = scratchRawMeta[src * 4 + 3]!;
        scratchSortKey[i] = scratchSortKey[src]!;
    }

    // Zero-allocation O(N) 1024-bin counting sort on s01 in [0, 1]
    scratchBucketCounts.fill(0);
    for (let i = 0; i < COLOSSUS_PARTICLE_COUNT; i += 1) {
        const bin = Math.min(SORT_BUCKET_COUNT - 1, Math.max(0, (scratchSortKey[i]! * SORT_BUCKET_COUNT) | 0));
        scratchBucketCounts[bin] = scratchBucketCounts[bin]! + 1;
    }
    let prefix = 0;
    for (let b = 0; b < SORT_BUCKET_COUNT; b += 1) {
        scratchBucketOffsets[b] = prefix;
        prefix += scratchBucketCounts[b]!;
    }
    for (let i = 0; i < COLOSSUS_PARTICLE_COUNT; i += 1) {
        const bin = Math.min(SORT_BUCKET_COUNT - 1, Math.max(0, (scratchSortKey[i]! * SORT_BUCKET_COUNT) | 0));
        const rank = scratchBucketOffsets[bin]!;
        scratchBucketOffsets[bin] = rank + 1;
        scratchOrder[rank] = i;
    }

    // Interleave sortedRank into 4 uniform spatial strata so [0..MIST_PARTICLE_COUNT-1]
    // evenly subsamples the full creature head-to-tail while keeping exact 1:1 morph rank correspondence
    const pos = new Float32Array(COLOSSUS_PARTICLE_COUNT * 3);
    const meta = new Float32Array(COLOSSUS_PARTICLE_COUNT * 4);
    for (let sortedRank = 0; sortedRank < COLOSSUS_PARTICLE_COUNT; sortedRank += 1) {
        const srcIdx = scratchOrder[sortedRank]!;
        const outIdx = (sortedRank & 3) * MIST_PARTICLE_COUNT + (sortedRank >> 2);
        const o3 = outIdx * 3;
        const s3 = srcIdx * 3;
        pos[o3] = scratchRawPos[s3]!;
        pos[o3 + 1] = scratchRawPos[s3 + 1]!;
        pos[o3 + 2] = scratchRawPos[s3 + 2]!;

        const o4 = outIdx * 4;
        const s4 = srcIdx * 4;
        meta[o4] = scratchRawMeta[s4]!;
        meta[o4 + 1] = scratchRawMeta[s4 + 1]!;
        meta[o4 + 2] = scratchRawMeta[s4 + 2]!;
        meta[o4 + 3] = scratchRawMeta[s4 + 3]!;
    }
    return { pos, meta };
};

// ============================================================================
// 7 Sculpted Colossal Deep-Sea Leviathan Builders (9,600 pts each)
// Color roles:
//   0.0 = Abyssal Ghost-Cyan (#4ec8e6)
//   1.0 = Bioluminescent Violet (#8b72de)
//   2.0 = Deep Sea-Emerald (#38c4a6)
//   3.0 = Warm Molten Amber (#e0945e)
//   4.0 = Luminous Coral / Rose (#d86888)
// ============================================================================

/**
 * 0: ghost-leviathan (幽灵利维坦, spineLength = 62m)
 * - Wide crescent hammerhead cephalic crest (15m span) with 4 glowing amber eyes & mandibles (s in [0, 0.11])
 * - 26-segment translucent glowing outer membrane sheath (s in [0.08, 1.0])
 * - Paired undulating lateral ribbon-fins along torso (s in [0.12, 0.92])
 * - Inner triple-helix bioluminescent neural cord (s in [0.04, 0.96])
 */
const buildGhostLeviathan = (em: PointEmitter): void => {
    const rnd = makeSeededRng(20261201);

    // 1. Crescent hammerhead cephalic crest + mandibles + 4 amber eyes (1,128 pts)
    for (let i = 0; i < 790; i += 1) {
        const side = i % 2 === 0 ? 1 : -1;
        const u = Math.pow((Math.floor(i / 2) + rnd()) / 395, 0.85); // 0=center snout -> 1=horn tip
        const spanX = side * u * 7.5; // 15m full crescent span
        const sweepS = 0.008 + 0.095 * Math.pow(u, 1.45) + (rnd() - 0.5) * 0.012;
        const chordThick = (1.65 - 1.15 * u) * (0.4 + 0.6 * Math.sin(u * Math.PI));
        const th = rnd() * TAU;
        const lx = spanX + Math.cos(th) * 0.45 * (1.0 - 0.5 * u);
        const ly = Math.sin(th) * chordThick * 0.72 + 0.45 * Math.sin(u * Math.PI);
        const isEdge = Math.abs(Math.sin(th)) < 0.35 || u > 0.78;
        const colorRole = isEdge ? 0.08 + 0.25 * u : 0.65 + 0.55 * u;
        em.emit(lx, ly, sweepS, 0.76 + rnd() * 0.62, colorRole, 0.1 + 0.2 * u, isEdge ? 0.85 : 1.25);
    }
    // Mandibles / jaws (186 pts)
    for (let i = 0; i < 186; i += 1) {
        const side = i % 2 === 0 ? 1 : -1;
        const t = (Math.floor(i / 2) + rnd()) / 93;
        const lx = side * (1.85 * Math.sin(t * Math.PI * 0.85) + 0.35) + (rnd() - 0.5) * 0.25;
        const ly = -0.95 - 0.65 * Math.sin(t * Math.PI) + (rnd() - 0.5) * 0.25;
        const s = 0.004 + t * 0.075;
        em.emit(lx, ly, s, 0.78 + rnd() * 0.5, 0.15 + 0.35 * t, 0.05, 0.72);
    }
    // 4 glowing amber eyes (152 pts: 38 pts each, two pairs on cephalic crest)
    const eyeCoords: ReadonlyArray<readonly [number, number, number]> = [
        [-2.8, 0.75, 0.036],
        [2.8, 0.75, 0.036],
        [-4.9, 0.52, 0.064],
        [4.9, 0.52, 0.064],
    ];
    for (let e = 0; e < 4; e += 1) {
        const [ex, ey, es] = eyeCoords[e]!;
        for (let j = 0; j < 38; j += 1) {
            const u = rnd();
            const phi = rnd() * TAU;
            const ct = 1 - 2 * rnd();
            const st = Math.sqrt(Math.max(0, 1 - ct * ct));
            const rad = 0.42 * Math.pow(u, 0.45);
            em.emit(
                ex + Math.cos(phi) * st * rad,
                ey + ct * rad * 0.85,
                es + Math.sin(phi) * st * rad * 0.006,
                1.08 + rnd() * 0.55,
                3.15 + rnd() * 0.35,
                3.5, // glowing eye marker
                0.55,
            );
        }
    }

    // 2. 26-segment translucent glowing outer membrane sheath (3,150 pts, s in [0.08, 1.0])
    for (let i = 0; i < 3150; i += 1) {
        const s = 0.08 + 0.92 * ((i + rnd()) / 3150);
        const taper = Math.pow(Math.max(1.0 - (s - 0.08) / 0.92, 0.02), 0.74);
        const segPhase = (s - 0.08) * 26.0 * TAU;
        const ribBulge = 1.0 + 0.12 * Math.sin(segPhase);
        const isRibCrest = Math.sin(segPhase) > 0.78;
        const th = (i * 2.399963 + (rnd() - 0.5) * 0.25) % TAU;
        const shell = rnd() < 0.82 ? 0.94 + rnd() * 0.09 : 0.72 + rnd() * 0.22;
        const rX = (0.28 + 3.15 * taper) * ribBulge * shell;
        const rY = (0.24 + 2.65 * taper) * ribBulge * shell;
        const lx = Math.cos(th) * rX;
        const ly = Math.sin(th) * rY;
        const colorRole = isRibCrest ? 0.05 + 0.22 * s : 0.35 + 0.85 * Math.abs(Math.sin(th));
        const mistWeight = isRibCrest ? 0.82 : 1.38;
        em.emit(lx, ly, s, (isRibCrest ? 0.92 : 0.74) + rnd() * 0.65, colorRole, 0.3 + 0.4 * taper, mistWeight);
    }

    // 3. Paired undulating lateral ribbon-fins along torso (1,722 pts, s in [0.12, 0.94])
    for (let i = 0; i < 1722; i += 1) {
        const side = i % 2 === 0 ? 1 : -1;
        const s = 0.12 + 0.82 * ((Math.floor(i / 2) + rnd()) / 861);
        const envSpan = Math.sin(Math.PI * clamp((s - 0.12) / 0.82, 0, 1));
        const span01 = Math.pow(rnd(), 0.68); // denser toward outer luminous ribbon edge
        const bodyEdge = 0.28 + 3.0 * Math.pow(Math.max(1.0 - (s - 0.08) / 0.92, 0.02), 0.74);
        const finWidth = (1.1 + 4.4 * Math.pow(envSpan, 0.75)) * span01;
        const lx = side * (bodyEdge + finWidth);
        const ly = (rnd() - 0.5) * (0.28 + 0.35 * (1.0 - span01)) + 0.32 * Math.sin(s * 24.0 + span01 * 2.5);
        const colorRole = lerp(0.18, 1.35, span01);
        // animParam in [1.0, 2.0) signals lateral ribbon-fin flutter in vertex shader
        em.emit(lx, ly, s, 0.68 + 0.45 * span01 + rnd() * 0.45, colorRole, 1.0 + span01 * 0.98, 1.15 + 0.35 * span01);
    }

    // 4. Inner triple-helix bioluminescent neural cord (1,200 pts, s in [0.04, 0.96])
    for (let i = 0; i < 1200; i += 1) {
        const strand = i % 3;
        const s = 0.04 + 0.92 * ((Math.floor(i / 3) + rnd()) / 400);
        const taper = Math.pow(Math.max(1.0 - s, 0.04), 0.72);
        const helixR = (0.14 + 1.18 * taper) * (0.88 + 0.24 * rnd());
        const ang = s * 14.0 * TAU + (strand / 3) * TAU;
        const lx = Math.cos(ang) * helixR;
        const ly = Math.sin(ang) * helixR * 0.88;
        const colorRole = strand === 0 ? 0.02 : strand === 1 ? 2.05 : 3.05;
        // animParam in [2.0, 3.0) signals inner neural cord electric pulse wave
        em.emit(lx, ly, s, 0.88 + rnd() * 0.58, colorRole, 2.0 + s * 0.98, 0.68);
    }
};

/**
 * 1: ghost-manta (鬼蝠鳐利维坦, spineLength = 44m, 48m wingspan)
 * - Sweeping diamond pectoral wings (x in [-24m, +24m], s in [0.06, 0.62])
 * - Forward cephalic horn lobes (s in [0.0, 0.12])
 * - 5 pairs of glowing ventral gill slits & dorsal spine ridge
 * - Long trailing whip tail (s in [0.58, 1.0])
 */
const buildGhostManta = (em: PointEmitter): void => {
    const rnd = makeSeededRng(20261202);

    // 1. Sweeping diamond pectoral wings (3,900 pts, x in [-24m, +24m])
    for (let i = 0; i < 3900; i += 1) {
        const side = i % 2 === 0 ? 1 : -1;
        const u = Math.pow(rnd(), 0.64); // spanwise 0..1 (denser toward graceful sweeping wingtips)
        const absX = 1.6 + u * 22.4; // up to 24m each side -> 48m full wingspan
        const leadS = 0.06 + 0.27 * Math.pow(u, 1.12); // swept-back leading edge
        const trailS = 0.61 - 0.23 * Math.pow(u, 0.86) - 0.06 * Math.sin(u * Math.PI); // concave trailing edge
        const v = rnd(); // chordwise 0=leading edge -> 1=trailing edge
        const s = lerp(leadS, Math.max(leadS + 0.02, trailS), v);
        // Cambered hydrofoil thickness tapering toward wingtip & edges
        const foilThick = (1.55 * (1.0 - 0.82 * u)) * Math.sin(Math.PI * clamp(v, 0.02, 0.98));
        const surfaceSign = rnd() < 0.56 ? 1 : -1;
        const camber = 0.45 * (1.0 - u) * Math.sin(Math.PI * v);
        const ly = camber + surfaceSign * foilThick * (0.75 + 0.35 * rnd());
        const lx = side * absX;
        // Radiating bioluminescent fin-ray striations
        const rayBand = Math.abs(Math.sin(u * 28.0 + v * 5.0));
        const isEdgeOrRay = v < 0.07 || v > 0.92 || u > 0.86 || rayBand > 0.93;
        const colorRole = u > 0.78 ? lerp(0.15, 2.15, (u - 0.78) / 0.22) : isEdgeOrRay ? 0.08 : 0.55 + 0.75 * v;
        const mistWeight = isEdgeOrRay ? 0.82 : 1.24;
        em.emit(lx, ly, s, (isEdgeOrRay ? 0.88 : 0.72) + rnd() * 0.58, colorRole, u * 0.98, mistWeight);
    }

    // 2. Forward cephalic horn lobes + glowing mouth & eyes (560 pts, s in [0.0, 0.13])
    for (let i = 0; i < 470; i += 1) {
        const side = i % 2 === 0 ? 1 : -1;
        const t = (Math.floor(i / 2) + rnd()) / 235; // 0=tip -> 1=base
        const curl = Math.sin(t * Math.PI * 0.9);
        const lx = side * (2.35 + 1.35 * curl) + (rnd() - 0.5) * 0.48;
        const ly = -0.35 + 0.55 * Math.cos(t * Math.PI) + (rnd() - 0.5) * 0.45;
        const s = 0.004 + t * 0.115;
        em.emit(lx, ly, s, 0.78 + rnd() * 0.52, 0.12 + 0.45 * t, 0.05, 0.95);
    }
    // Eyes at base of cephalic horns (90 pts)
    for (let i = 0; i < 90; i += 1) {
        const side = i % 2 === 0 ? 1 : -1;
        const phi = rnd() * TAU;
        const rad = 0.38 * Math.sqrt(rnd());
        em.emit(
            side * 3.85 + Math.cos(phi) * rad * 0.5,
            0.22 + Math.sin(phi) * rad,
            0.095 + (rnd() - 0.5) * 0.01,
            1.05 + rnd() * 0.45,
            3.25,
            3.5,
            0.55,
        );
    }

    // 3. Central disc body, dorsal spine ridge & 5 pairs of glowing ventral gill slits (1,690 pts)
    for (let i = 0; i < 1240; i += 1) {
        const s = 0.05 + 0.56 * ((i + rnd()) / 1240);
        const normS = (s - 0.05) / 0.56;
        const bodyEnv = Math.sin(Math.PI * clamp(normS, 0.01, 0.99));
        const th = (i * 2.399963 + rnd() * 0.2) % TAU;
        const isDorsalRidge = Math.sin(th) > 0.86;
        const rX = 3.2 * Math.pow(bodyEnv, 0.65);
        const rY = (isDorsalRidge ? 2.45 : 1.75) * Math.pow(bodyEnv, 0.7);
        const lx = Math.cos(th) * rX * (0.9 + 0.14 * rnd());
        const ly = Math.sin(th) * rY * (0.9 + 0.14 * rnd());
        const colorRole = isDorsalRidge ? 2.05 : 0.45 + 0.65 * normS;
        em.emit(lx, ly, s, (isDorsalRidge ? 0.96 : 0.78) + rnd() * 0.55, colorRole, 0.06, isDorsalRidge ? 0.78 : 1.12);
    }
    // 5 pairs of glowing ventral gill slits (450 pts: 45 pts per slit)
    for (let g = 0; g < 5; g += 1) {
        const gillS = 0.16 + g * 0.052;
        for (let sideIdx = 0; sideIdx < 2; sideIdx += 1) {
            const side = sideIdx === 0 ? 1 : -1;
            for (let j = 0; j < 45; j += 1) {
                const u = (j + rnd()) / 45;
                const lx = side * lerp(1.05, 3.15 - g * 0.18, u);
                const ly = -1.35 + 0.18 * u + (rnd() - 0.5) * 0.14;
                const s = gillS + 0.008 * Math.sin(u * Math.PI);
                em.emit(lx, ly, s, 0.92 + rnd() * 0.45, 3.1 + 0.25 * (g / 4), 1.5 + g * 0.1, 0.62);
            }
        }
    }

    // 4. Long trailing whip tail (1,050 pts, s in [0.58, 1.0])
    for (let i = 0; i < 1050; i += 1) {
        const t = (i + rnd()) / 1050;
        const s = 0.58 + 0.42 * t;
        const rad = lerp(0.88, 0.08, Math.pow(t, 0.75)) * (0.65 + 0.5 * rnd());
        const th = rnd() * TAU;
        const lx = Math.cos(th) * rad;
        const ly = Math.sin(th) * rad - 0.15 * t;
        const colorRole = lerp(0.25, 2.25, t);
        em.emit(lx, ly, s, 0.68 + rnd() * 0.58, colorRole, 2.0 + t * 0.98, 0.95 + 0.35 * t);
    }
};

/**
 * 2: humpback-whale (深海座头巨鲸, spineLength = 52m)
 * - Broad arched rostrum & jaw with glowing tubercles (s in [0.0, 0.28])
 * - 18 glowing ventral throat pleats (腹褶, s in [0.05, 0.48])
 * - Torso with faint internal ribcage & warm glowing heart core (s in [0.22, 0.86])
 * - 18m scalloped wing-like pectoral flippers (s in [0.24, 0.56])
 * - 15.5m horizontal tail flukes (s in [0.84, 1.0])
 */
const buildHumpbackWhale = (em: PointEmitter): void => {
    const rnd = makeSeededRng(20261203);

    const whaleRadiusX = (s: number): number => {
        if (s < 0.28) return 4.65 * Math.pow(Math.sin(Math.PI * 0.5 * (s / 0.28)), 0.62);
        if (s < 0.86) return 4.65 * Math.pow(Math.max(1.0 - (s - 0.28) / 0.60, 0.04), 0.88);
        return 0.78 * Math.max(0.2, 1.0 - (s - 0.86) / 0.16);
    };
    const whaleRadiusY = (s: number): number => {
        if (s < 0.28) return 4.15 * Math.pow(Math.sin(Math.PI * 0.5 * (s / 0.28)), 0.68);
        if (s < 0.86) return 4.15 * Math.pow(Math.max(1.0 - (s - 0.28) / 0.59, 0.04), 0.92);
        return 0.65 * Math.max(0.18, 1.0 - (s - 0.86) / 0.16);
    };

    // 1. Broad arched rostrum, head, jaw & glowing tubercles (1,575 pts, s in [0.0, 0.28])
    for (let i = 0; i < 1310; i += 1) {
        const s = 0.004 + 0.276 * ((i + rnd()) / 1310);
        const rX = whaleRadiusX(s);
        const rY = whaleRadiusY(s);
        const th = (i * 2.399963 + rnd() * 0.22) % TAU;
        const shell = rnd() < 0.86 ? 0.95 + rnd() * 0.07 : 0.78 + rnd() * 0.16;
        const lx = Math.cos(th) * rX * shell;
        const ly = Math.sin(th) * rY * shell + 0.35 * Math.sin((s / 0.28) * Math.PI);
        const colorRole = Math.sin(th) > 0.15 ? 0.32 + 0.55 * s : 0.85 + 0.45 * s;
        em.emit(lx, ly, s, 0.76 + rnd() * 0.62, colorRole, 0.1 + s, 1.08);
    }
    // Glowing sensory tubercles along rostrum + warm eyes (265 pts)
    for (let i = 0; i < 265; i += 1) {
        if (i < 205) {
            const row = i % 3; // center ridge, left edge, right edge
            const t = (Math.floor(i / 3) + rnd()) / 69;
            const s = 0.015 + t * 0.22;
            const rX = whaleRadiusX(s);
            const rY = whaleRadiusY(s);
            const lx = row === 0 ? (rnd() - 0.5) * 0.4 : (row === 1 ? -1 : 1) * rX * 0.78;
            const ly = rY * (row === 0 ? 0.96 : 0.52) + 0.28;
            em.emit(lx, ly, s, 0.98 + rnd() * 0.45, 3.08 + rnd() * 0.3, 0.05, 0.62);
        } else {
            const side = i % 2 === 0 ? 1 : -1;
            const rad = 0.42 * Math.sqrt(rnd());
            const phi = rnd() * TAU;
            em.emit(
                side * 4.25 + Math.cos(phi) * rad * 0.3,
                -0.18 + Math.sin(phi) * rad,
                0.23 + (rnd() - 0.5) * 0.012,
                1.08 + rnd() * 0.4,
                3.28,
                3.5,
                0.55,
            );
        }
    }

    // 2. 18 glowing ventral throat pleats (腹褶, 1,125 pts, s in [0.05, 0.48])
    for (let i = 0; i < 1125; i += 1) {
        const pleatIdx = i % 18;
        const pleatFrac = (pleatIdx / 17) * 2 - 1; // -1..+1
        const t = (Math.floor(i / 18) + rnd()) / 63;
        const s = 0.05 + 0.43 * t;
        const rX = whaleRadiusX(s);
        const rY = whaleRadiusY(s);
        const ang = -Math.PI * 0.5 + pleatFrac * 1.18;
        const lx = Math.cos(ang) * rX * 1.02;
        const ly = Math.sin(ang) * rY * 1.02;
        const colorRole = 0.08 + 0.35 * Math.abs(pleatFrac);
        em.emit(lx, ly, s, 0.84 + rnd() * 0.44, colorRole, 0.5 + 0.35 * t, 0.76);
    }

    // 3. Torso + dorsal hump + internal ribcage + warm heart glow (1,950 pts, s in [0.22, 0.86])
    for (let i = 0; i < 1460; i += 1) {
        const s = 0.22 + 0.64 * ((i + rnd()) / 1460);
        const rX = whaleRadiusX(s);
        const rY = whaleRadiusY(s);
        const th = (i * 2.399963 + rnd() * 0.25) % TAU;
        const shell = rnd() < 0.84 ? 0.95 + rnd() * 0.07 : 0.72 + rnd() * 0.2;
        const dorsalHump = Math.sin(th) > 0.72 && s > 0.58 && s < 0.70
            ? 1.15 * Math.sin(((s - 0.58) / 0.12) * Math.PI)
            : 0;
        const lx = Math.cos(th) * rX * shell;
        const ly = Math.sin(th) * rY * shell + dorsalHump;
        const colorRole = Math.sin(th) > 0 ? 0.42 + 0.68 * s : 0.18 + 0.45 * s;
        em.emit(lx, ly, s, 0.76 + rnd() * 0.62, colorRole, 0.2 + s * 0.5, 1.12);
    }
    // Faint internal ribcage (265 pts)
    for (let i = 0; i < 265; i += 1) {
        const rib = i % 10;
        const s = 0.24 + rib * 0.036 + (rnd() - 0.5) * 0.006;
        const u = (Math.floor(i / 10) + rnd()) / 27;
        const ang = lerp(-0.55 * Math.PI, 1.55 * Math.PI, u);
        const rX = whaleRadiusX(s) * 0.68;
        const rY = whaleRadiusY(s) * 0.68;
        em.emit(Math.cos(ang) * rX, Math.sin(ang) * rY, s, 0.72 + rnd() * 0.4, 2.08, 0.3, 0.72);
    }
    // Warm glowing heart core (225 pts, s in [0.25, 0.33], animParam = 2.5)
    for (let i = 0; i < 225; i += 1) {
        const phi = rnd() * TAU;
        const ct = 1 - 2 * rnd();
        const st = Math.sqrt(Math.max(0, 1 - ct * ct));
        const rad = 1.65 * Math.pow(rnd(), 0.45);
        em.emit(
            Math.cos(phi) * st * rad,
            -0.35 + ct * rad * 0.9,
            0.29 + Math.sin(phi) * st * rad * 0.015,
            0.96 + rnd() * 0.52,
            3.55 + rnd() * 0.42,
            2.5, // warm whale heart bass beat marker
            0.85,
        );
    }

    // 4. 18m scalloped wing-like pectoral flippers (1,350 pts, s in [0.24, 0.58])
    for (let i = 0; i < 1350; i += 1) {
        const side = i % 2 === 0 ? 1 : -1;
        const u = Math.pow(rnd(), 0.72); // 0=shoulder -> 1=flipper tip
        const v = rnd(); // chord 0=leading edge -> 1=trailing edge
        const sweepBack = 0.24 + 0.26 * Math.pow(u, 1.08);
        const chord = (0.095 - 0.068 * u) * Math.sin(Math.PI * clamp(0.12 + 0.85 * u, 0.05, 0.98));
        const s = sweepBack + v * chord;
        const scallop = v < 0.14 ? 0.35 * Math.sin(u * 9.0 * TAU) : 0;
        const lx = side * (3.6 + u * 11.4 + scallop);
        const ly = -1.65 - 1.85 * Math.pow(u, 0.95) + (rnd() - 0.5) * 0.45 * (1.0 - 0.6 * u);
        const isEdge = v < 0.12 || v > 0.88 || u > 0.85;
        // animParam in [1.0, 2.0) signals pectoral wing banking stroke
        em.emit(lx, ly, s, (isEdge ? 0.92 : 0.76) + rnd() * 0.5, isEdge ? 0.08 : 0.65 + 0.4 * u, 1.0 + u * 0.98, 0.96);
    }

    // 5. 15.5m horizontal tail flukes (1,200 pts, s in [0.84, 1.0])
    for (let i = 0; i < 1200; i += 1) {
        const side = i % 2 === 0 ? 1 : -1;
        const u = Math.pow(rnd(), 0.7); // 0=peduncle -> 1=fluke tip (7.75m -> 15.5m span)
        const v = rnd();
        const leadS = 0.84 + 0.105 * Math.pow(u, 1.2);
        const trailS = 0.985 - 0.032 * Math.sin(u * Math.PI) + 0.015 * u;
        const s = lerp(leadS, Math.max(leadS + 0.015, trailS), v);
        const lx = side * (0.45 + u * 7.3); // 15.5m full span
        const thick = 0.48 * (1.0 - 0.75 * u) * Math.sin(Math.PI * clamp(v, 0.04, 0.96));
        const ly = (rnd() < 0.5 ? 1 : -1) * thick;
        const isEdge = v < 0.1 || v > 0.88 || u > 0.85;
        // animParam in [3.0, 4.0) signals +45° caudal fluke pitch lead
        em.emit(lx, ly, s, (isEdge ? 0.95 : 0.78) + rnd() * 0.5, isEdge ? 0.05 : 2.15 * u + 0.4, 3.0 + v * 0.95, 0.92);
    }
};

/**
 * 3: abyssal-kraken (深渊克拉肯巨乌贼, spineLength = 50m)
 * - Streamlined torpedo muscular mantle (s in [0.0, 0.36]) with arrowhead lateral fins
 * - Glowing inner mantle bioluminescent organ core & giant lantern eyes
 * - 8 suckered arms (s in [0.36, 0.88]) & 2 long feeding tentacle clubs (s in [0.36, 1.0])
 */
const buildAbyssalKraken = (em: PointEmitter): void => {
    const rnd = makeSeededRng(20261204);

    // 1. Streamlined torpedo muscular mantle + arrowhead lateral fins (1,950 pts, s in [0.0, 0.36])
    for (let i = 0; i < 1390; i += 1) {
        const s = 0.005 + 0.355 * ((i + rnd()) / 1390);
        const normS = s / 0.36;
        const rBase = 4.25 * Math.pow(Math.sin(Math.PI * clamp(0.06 + 0.88 * normS, 0.02, 0.98)), 0.72);
        const ringRib = 1.0 + 0.06 * Math.sin(normS * 16.0 * TAU);
        const th = (i * 2.399963 + rnd() * 0.2) % TAU;
        const shell = rnd() < 0.85 ? 0.95 + rnd() * 0.07 : 0.74 + rnd() * 0.2;
        const lx = Math.cos(th) * rBase * ringRib * shell;
        const ly = Math.sin(th) * rBase * 0.92 * ringRib * shell;
        const colorRole = normS < 0.25 ? 1.15 : 0.85 + 0.65 * Math.abs(Math.sin(th));
        em.emit(lx, ly, s, 0.78 + rnd() * 0.6, colorRole, 0.1 + normS * 0.6, 1.14);
    }
    // Arrowhead lateral fins near mantle apex (560 pts, s in [0.015, 0.19])
    for (let i = 0; i < 560; i += 1) {
        const side = i % 2 === 0 ? 1 : -1;
        const u = Math.pow(rnd(), 0.72);
        const v = rnd();
        const leadS = 0.018 + 0.115 * u;
        const trailS = 0.185 - 0.045 * u;
        const s = lerp(leadS, Math.max(leadS + 0.012, trailS), v);
        const lx = side * (1.2 + u * 7.2);
        const ly = (rnd() - 0.5) * 0.35 * (1.0 - 0.5 * u);
        // animParam in [2.0, 3.0) signals arrowhead mantle fin cuttlefish undulation
        em.emit(lx, ly, s, 0.76 + rnd() * 0.5, 1.25 + 0.45 * u, 2.0 + u * 0.98, 1.18);
    }

    // 2. Glowing inner mantle bioluminescent organ core + giant lantern eyes (900 pts)
    for (let i = 0; i < 690; i += 1) {
        const s = 0.08 + 0.25 * ((i + rnd()) / 690);
        const normS = (s - 0.08) / 0.25;
        const env = Math.sin(Math.PI * clamp(normS, 0.02, 0.98));
        const rad = 2.1 * env * Math.pow(rnd(), 0.5);
        const th = rnd() * TAU;
        const colorRole = rnd() < 0.55 ? 3.25 + rnd() * 0.55 : 4.0 - rnd() * 0.4;
        em.emit(Math.cos(th) * rad, Math.sin(th) * rad * 0.9, s, 0.92 + rnd() * 0.52, colorRole, 0.25, 0.88);
    }
    // Giant lantern eyes at head collar (210 pts: 105 each)
    for (let i = 0; i < 210; i += 1) {
        const side = i % 2 === 0 ? 1 : -1;
        const phi = rnd() * TAU;
        const ct = 1 - 2 * rnd();
        const st = Math.sqrt(Math.max(0, 1 - ct * ct));
        const rad = 0.88 * Math.pow(rnd(), 0.42);
        em.emit(
            side * 2.55 + Math.cos(phi) * st * rad * 0.7,
            0.25 + ct * rad,
            0.35 + Math.sin(phi) * st * rad * 0.01,
            1.1 + rnd() * 0.5,
            3.12 + rnd() * 0.25,
            3.5,
            0.55,
        );
    }

    // 3. 8 suckered arms (3,000 pts: 375 per arm, s in [0.36, 0.88])
    for (let arm = 0; arm < 8; arm += 1) {
        const baseAng = (arm / 8) * TAU + 0.22;
        const cA = Math.cos(baseAng);
        const sA = Math.sin(baseAng);
        for (let j = 0; j < 375; j += 1) {
            const t = (j + rnd()) / 375;
            const s = 0.36 + 0.52 * t;
            // Graceful natural radial flare tapering into trailing tips
            const radialOffset = 2.15 + 3.4 * Math.sin(t * Math.PI * 0.82) * (1.0 - 0.32 * t);
            const armRad = lerp(0.82, 0.14, Math.pow(t, 0.78));
            const isSucker = j % 7 === 0 && t > 0.08 && t < 0.92;
            const th = isSucker ? baseAng + Math.PI : rnd() * TAU;
            const offR = isSucker ? armRad * 1.08 : armRad * Math.sqrt(rnd());
            const lx = cA * radialOffset + Math.cos(th) * offR;
            const ly = sA * radialOffset + Math.sin(th) * offR;
            const colorRole = isSucker ? 3.15 : lerp(1.05, 0.18, t);
            // animParam in [10 + arm, 10 + arm + 0.98] packs per-arm ID (0..7) + longitudinal t
            em.emit(lx, ly, s, (isSucker ? 1.05 : 0.74) + rnd() * 0.45, colorRole, 10.0 + arm + t * 0.98, isSucker ? 0.6 : 1.04);
        }
    }

    // 4. 2 long feeding tentacle clubs (1,350 pts: 675 each, s in [0.36, 1.0])
    for (let sideIdx = 0; sideIdx < 2; sideIdx += 1) {
        const side = sideIdx === 0 ? 1 : -1;
        for (let j = 0; j < 675; j += 1) {
            const t = (j + rnd()) / 675;
            const s = 0.36 + 0.64 * t;
            const isClub = t > 0.84;
            const clubEnv = isClub ? Math.sin(((t - 0.84) / 0.16) * Math.PI) : 0;
            const stalkRad = lerp(0.55, 0.24, t) + 0.95 * clubEnv;
            const waveX = side * (1.75 + 2.6 * Math.sin(t * Math.PI * 0.9));
            const waveY = -0.85 - 1.2 * Math.sin(t * Math.PI);
            const th = rnd() * TAU;
            const r = stalkRad * (isClub ? (0.45 + 0.55 * rnd()) : Math.sqrt(rnd()));
            const lx = waveX + Math.cos(th) * r;
            const ly = waveY + Math.sin(th) * r * (isClub ? 0.55 : 1.0);
            const colorRole = isClub ? 3.35 : lerp(0.22, 2.15, t);
            // animParam in [60 + sideIdx, 60 + sideIdx + 0.98] packs feeding club ID (0..1) + longitudinal t
            em.emit(lx, ly, s, (isClub ? 0.98 : 0.72) + rnd() * 0.48, colorRole, 60.0 + sideIdx + t * 0.98, isClub ? 0.78 : 0.95);
        }
    }
};

/**
 * 4: emperor-jelly (海皇 / 热泉生态巨水母, spineLength = 44m)
 * - Double-layered 16-canal translucent ribbed bell (24m wide, s in [0.0, 0.28])
 * - Glowing internal ecosystem core cluster (s in [0.06, 0.22])
 * - 4 ruffled spiral oral arms (s in [0.16, 0.72])
 * - 32 30m trailing bioluminescent filaments (s in [0.24, 1.0])
 */
const buildEmperorJelly = (em: PointEmitter): void => {
    const rnd = makeSeededRng(20261205);

    // 1. Double-layered 16-canal translucent ribbed bell (2,550 pts, 24m wide, s in [0.0, 0.28])
    for (let i = 0; i < 2550; i += 1) {
        const isInner = i >= 1840;
        const u = Math.pow(rnd(), isInner ? 0.62 : 0.56); // 0=bell apex -> 1=bell rim
        const th = (i * 2.399963 + rnd() * 0.16) % TAU;
        const canalWave = Math.cos(16.0 * th);
        const isCanal = canalWave > 0.86;
        const scallop = 1.0 + 0.048 * Math.pow(u, 2.0) * canalWave;
        const bellR = (isInner ? 9.8 : 12.0) * Math.sin(u * Math.PI * 0.52) * scallop;
        const s = (isInner ? 0.055 : 0.005) + (isInner ? 0.21 : 0.275) * Math.pow(u, 1.55);
        const lx = Math.cos(th) * bellR;
        const ly = Math.sin(th) * bellR;
        const isRim = u > 0.91;
        const colorRole = isRim ? 2.15 : isCanal ? 0.06 : isInner ? 1.35 : 0.45 + 0.65 * u;
        const mistWeight = isCanal || isRim ? 0.82 : 1.36;
        // animParam in [0.0, 1.0) encodes radial bell rim factor u for asymmetric medusoid contraction
        em.emit(lx, ly, s, (isCanal || isRim ? 0.94 : 0.74) + rnd() * 0.58, colorRole, clamp(u, 0.01, 0.99), mistWeight);
    }

    // 2. Glowing internal hydrothermal-ecosystem core cluster (750 pts, s in [0.06, 0.22])
    for (let i = 0; i < 750; i += 1) {
        const lobe = i % 5;
        const lobeAng = (lobe / 5) * TAU;
        const cx = Math.cos(lobeAng) * 2.15;
        const cy = Math.sin(lobeAng) * 2.15;
        const phi = rnd() * TAU;
        const ct = 1 - 2 * rnd();
        const st = Math.sqrt(Math.max(0, 1 - ct * ct));
        const rad = 2.35 * Math.pow(rnd(), 0.5);
        const lx = cx + Math.cos(phi) * st * rad;
        const ly = cy + Math.sin(phi) * st * rad;
        const s = 0.14 + ct * 0.068;
        const colorRole = lobe % 2 === 0 ? 3.2 + rnd() * 0.5 : 4.0 - rnd() * 0.45;
        em.emit(lx, ly, s, 0.92 + rnd() * 0.56, colorRole, 3.0 + rad / 2.6, 0.92);
    }

    // 3. 4 ruffled spiral oral arms (1,648 pts: 412 each, s in [0.16, 0.74])
    for (let arm = 0; arm < 4; arm += 1) {
        const baseAng = (arm / 4) * TAU + 0.4;
        for (let j = 0; j < 412; j += 1) {
            const t = (j + rnd()) / 412;
            const s = 0.16 + 0.58 * t;
            const spiralAng = baseAng + t * 2.8;
            const rCenter = 1.85 + 2.1 * Math.sin(t * Math.PI * 0.85);
            // Ruffled ribbon frill edge
            const frill = (rnd() * 2 - 1) * (1.85 - 1.15 * t);
            const ripple = 0.65 * Math.sin(t * 28.0 + frill * 2.2);
            const lx = Math.cos(spiralAng) * (rCenter + ripple) - Math.sin(spiralAng) * frill;
            const ly = Math.sin(spiralAng) * (rCenter + ripple) + Math.cos(spiralAng) * frill;
            const colorRole = Math.abs(frill) > 0.9 ? 3.75 : lerp(1.15, 0.25, t);
            // animParam in [10 + arm, 10 + arm + 0.98] packs oral arm ID (0..3) + longitudinal t
            em.emit(lx, ly, s, 0.74 + rnd() * 0.54, colorRole, 10.0 + arm + t * 0.98, 1.18);
        }
    }

    // 4. 32 30m trailing bioluminescent filaments (2,252 pts, s in [0.24, 1.0])
    const filamentCount = 32;
    for (let i = 0; i < 2252; i += 1) {
        const fIdx = i % filamentCount;
        const t = (Math.floor(i / filamentCount) + rnd()) / (2252 / filamentCount);
        const s = 0.24 + 0.76 * t;
        const ang = (fIdx / filamentCount) * TAU + 0.08 * Math.sin(t * 6.0 + fIdx);
        const rRim = (fIdx % 2 === 0 ? 11.4 : 9.4) * (1.0 - 0.18 * t);
        const jitter = (rnd() - 0.5) * 0.28;
        const lx = Math.cos(ang) * rRim + jitter;
        const ly = Math.sin(ang) * rRim + jitter;
        const isBead = Math.sin(t * 26.0 + fIdx * 1.7) > 0.82;
        const colorRole = isBead ? 2.15 : lerp(0.12, 1.35, t);
        // animParam in [60 + fIdx, 60 + fIdx + 0.98] packs filament ID (0..31) + longitudinal t
        em.emit(lx, ly, s, (isBead ? 1.04 : 0.66) + rnd() * 0.44, colorRole, 60.0 + fIdx + clamp(t, 0, 1) * 0.98, isBead ? 0.65 : 1.08);
    }
};

/**
 * 5: colossal-nautilus (远古巨型鹦鹉螺, spineLength = 38m)
 * - True 1:1 metric coordinates (lx, ly, lz -> s = lz / 38.0) so shell, hood, eyes & tentacles unite seamlessly
 * - 2.65-turn involute ribbed Fibonacci spiral shell opening horizontally backward at (Y_ap = -4.23m, Z_ap = 11.22m)
 * - 22 curved internal nacreous septa chambers (animParam = 1.0 + chamberIdx / 22.0)
 * - Muscular living-chamber head collar, armored dorsal hood & lateral pinhole eyes anchored 2.6m inside aperture
 * - 36 trailing bioluminescent tentacles (14 inner oral cirri + 22 outer sensory tentacles) rooted inside collar
 */
const buildColossalNautilus = (em: PointEmitter): void => {
    const rnd = makeSeededRng(20261206);

    const spineLen = 38.0;
    const invSpine = 1.0 / spineLen;
    const maxTheta = 2.65 * TAU; // 2.65 involute logarithmic turns
    const growthB = 0.182;
    const r0 = 0.28;
    const Y0 = 1.4;
    const Z0 = 9.8;
    const alphaAp = 4.96; // ~284.2 deg: bottom-rear aperture facing almost purely horizontally backward (+Z)

    const evalSpiralFrame = (theta: number): [number, number, number, number, number] => {
        const alpha = alphaAp - (maxTheta - theta);
        const rad = r0 * Math.exp(growthB * theta);
        const cy = Y0 + Math.sin(alpha) * rad;
        const cz = Z0 + Math.cos(alpha) * rad;
        const tubeRY = rad * 0.54;
        const tubeRX = rad * 0.44;
        return [cy, cz, tubeRX, tubeRY, alpha];
    };

    const [apY, apZ, apRX, apRY] = evalSpiralFrame(maxTheta);

    // 1. 2.65-turn involute ribbed Fibonacci logarithmic spiral shell (3,100 pts)
    for (let i = 0; i < 3100; i += 1) {
        const u = Math.pow((i + rnd()) / 3100, 0.64);
        const theta = 0.35 + u * (maxTheta - 0.35);
        const [cy, cz, tubeRX, tubeRY, alpha] = evalSpiralFrame(theta);
        const ph = (i * 2.399963 + rnd() * 0.2) % TAU;
        const sinPhRaw = Math.sin(ph);
        // Involute whorl clasp: inner wall of outer whorls hugs the previous whorl seamlessly
        const sinPh = theta > TAU ? Math.max(-0.58, sinPhRaw) : sinPhRaw;
        const ribWave = Math.sin(theta * 15.0);
        const rib = 1.0 + 0.052 * ribWave;
        const isRib = ribWave > 0.80;
        const shell = rnd() < 0.86 ? 0.95 + rnd() * 0.06 : 0.80 + rnd() * 0.14;
        const radDirZ = Math.cos(alpha);
        const radDirY = Math.sin(alpha);
        const lx = Math.cos(ph) * tubeRX * rib * shell;
        const ly = cy + sinPh * tubeRY * radDirY * rib * shell;
        const lz = cz + sinPh * tubeRY * radDirZ * rib * shell;
        const isAperture = u > 0.955;
        const colorRole = isAperture ? 3.18 : isRib ? 0.08 : lerp(1.22, 3.08, u);
        em.emit(lx, ly, lz * invSpine, (isRib || isAperture ? 0.92 : 0.76) + rnd() * 0.55, colorRole, 0.2 + 0.5 * u, isRib ? 0.82 : 1.15);
    }

    // 2. 22 curved internal nacreous septa chambers (1,540 pts: 70 pts per chamber)
    const chamberCount = 22;
    for (let c = 0; c < chamberCount; c += 1) {
        const cFrac = c / (chamberCount - 1);
        const theta = lerp(1.05, maxTheta - 0.62, Math.pow(cFrac, 0.78));
        const [cy, cz, tubeRX, tubeRY, alpha] = evalSpiralFrame(theta);
        const radDirZ = Math.cos(alpha);
        const radDirY = Math.sin(alpha);
        const tanDirZ = -Math.sin(alpha);
        const tanDirY = Math.cos(alpha);
        for (let j = 0; j < 70; j += 1) {
            const rNorm = Math.sqrt(rnd());
            const ph = rnd() * TAU;
            const sinPh = theta > TAU ? Math.max(-0.56, Math.sin(ph)) : Math.sin(ph);
            // Concave nacreous septum dome bowing backward along spiral tangent
            const bow = -0.34 * tubeRY * (1.0 - rNorm * rNorm);
            const lx = Math.cos(ph) * rNorm * tubeRX * 0.92;
            const ly = cy + sinPh * rNorm * tubeRY * radDirY + bow * tanDirY;
            const lz = cz + sinPh * rNorm * tubeRY * radDirZ + bow * tanDirZ;
            const colorRole = lerp(0.05, 2.25, cFrac);
            // animParam in [1.0, 2.0) encodes chamberIdx 0..21 for sequential sonar cascade!
            em.emit(lx, ly, lz * invSpine, 0.86 + rnd() * 0.46, colorRole, 1.0 + (c / chamberCount) * 0.98, 0.76);
        }
    }

    // 3. Muscular living-chamber head collar, armored dorsal hood & lateral pinhole eyes (868 pts)
    // Spans continuously from 2.6m inside the shell aperture out to +4.2m collar around tentacle crown
    for (let i = 0; i < 748; i += 1) {
        const u = (i + rnd()) / 748;
        const lz = lerp(apZ - 2.6, apZ + 4.2, u);
        const taper = Math.pow(u, 0.75);
        const rx = lerp(apRX * 0.95, 1.68, taper);
        const ry = lerp(apRY * 0.92, 1.92, taper);
        const cyCollar = apY + 0.48 * u;
        const th = (i * 2.399963 + rnd() * 0.24) % TAU;
        const shell = rnd() < 0.82 ? 0.92 + rnd() * 0.10 : 0.58 + rnd() * 0.30;
        const isHood = Math.sin(th) > 0.12;
        const lx = Math.cos(th) * rx * shell;
        const ly = cyCollar + Math.sin(th) * ry * (isHood ? 0.96 : 0.86) * shell;
        const colorRole = isHood ? (3.25 + rnd() * 0.55) : (0.35 + 0.75 * u);
        em.emit(lx, ly, lz * invSpine, (isHood ? 0.88 : 0.78) + rnd() * 0.48, colorRole, 0.15, isHood ? 0.88 : 1.02);
    }
    // 2 Nautiloid pinhole eyes nestled at ocular notch of the shell aperture lip (120 pts: 60 each)
    for (let i = 0; i < 120; i += 1) {
        const side = i % 2 === 0 ? 1 : -1;
        const phi = rnd() * TAU;
        const ct = 1 - 2 * rnd();
        const st = Math.sqrt(Math.max(0, 1 - ct * ct));
        const rad = 0.58 * Math.pow(rnd(), 0.45);
        const eyeX = side * (apRX * 0.88) + Math.cos(phi) * st * rad * 0.45;
        const eyeY = (apY + 0.42) + ct * rad;
        const eyeZ = (apZ + 1.35) + Math.sin(phi) * st * rad * 0.65;
        em.emit(eyeX, eyeY, eyeZ * invSpine, 1.06 + rnd() * 0.45, 3.15, 3.5, 0.55);
    }

    // 4. 36 trailing bioluminescent tentacles (1,692 pts: 14 inner oral cirri + 22 outer long tentacles)
    // Every tentacle root (t = 0) starts at apZ + 1.6m (2.6m INSIDE the muscular head collar!)
    const tentCount = 36;
    for (let k = 0; k < tentCount; k += 1) {
        const isInner = k < 14;
        const ringIdx = isInner ? k : k - 14;
        const ringTotal = isInner ? 14 : 22;
        const baseAng = (ringIdx / ringTotal) * TAU + (isInner ? 0.23 : 0.0);
        const rRoot = isInner ? (0.58 + (k % 2) * 0.28) : (1.18 + (k % 2) * 0.32);
        const lzEnd = isInner ? 28.2 : (35.2 + (k % 3) * 1.1);
        for (let j = 0; j < 47; j += 1) {
            const t = (j + rnd()) / 47;
            const lz = lerp(apZ + 1.6, lzEnd, t);
            const flare = 1.0 + (isInner ? 0.45 : 0.78) * Math.sin(t * Math.PI * 0.82);
            const wakeRiseY = 1.75 * Math.pow(t, 1.18);
            const thick = lerp(0.28, 0.07, t);
            const lx = Math.cos(baseAng) * rRoot * flare + (rnd() - 0.5) * thick;
            const ly = (apY + 0.32) + Math.sin(baseAng) * rRoot * 0.88 * flare + wakeRiseY + (rnd() - 0.5) * thick;
            const colorRole = lerp(isInner ? 3.1 : 0.18, isInner ? 1.35 : 2.25, t);
            // animParam in [60 + k, 60 + k + 0.98] packs tentacle ID (0..35) + longitudinal t (0m at root t = 0)
            em.emit(lx, ly, lz * invSpine, 0.74 + rnd() * 0.48, colorRole, 60.0 + k + t * 0.98, 0.96);
        }
    }
};

/**
 * 6: sea-dragon (深渊海龙利维坦, spineLength = 56m)
 * - Crowned dragon head & horns (s in [0.0, 0.14])
 * - Muscular torso with warm molten-amber bioluminescent chest core pulsing on heavy bass
 * - Paired webbed pectoral forelimbs rowing in figure-8 strokes (s in [0.16, 0.38])
 * - Long segmented finned Anguilliform dragon tail (s in [0.35, 1.0])
 */
const buildSeaDragon = (em: PointEmitter): void => {
    const rnd = makeSeededRng(20261207);

    // 1. Crowned dragon head, snout, jaw & 4 sweeping horns (1,090 pts, s in [0.0, 0.14])
    for (let i = 0; i < 715; i += 1) {
        const s = 0.004 + 0.136 * ((i + rnd()) / 715);
        const normS = s / 0.14;
        const rX = 0.75 + 2.85 * Math.pow(normS, 0.65);
        const rY = 0.65 + 2.45 * Math.pow(normS, 0.7);
        const th = (i * 2.399963 + rnd() * 0.22) % TAU;
        const shell = rnd() < 0.85 ? 0.94 + rnd() * 0.08 : 0.74 + rnd() * 0.18;
        const lx = Math.cos(th) * rX * shell;
        const ly = Math.sin(th) * rY * shell + 0.35 * normS;
        const colorRole = Math.sin(th) > 0.3 ? 2.15 : 3.25;
        em.emit(lx, ly, s, 0.82 + rnd() * 0.58, colorRole, 0.1, 0.96);
    }
    // 4 sweeping backward-curved horns + molten-amber dragon eyes (375 pts)
    for (let i = 0; i < 270; i += 1) {
        const horn = i % 4;
        const side = horn % 2 === 0 ? 1 : -1;
        const isUpper = horn < 2;
        const t = (Math.floor(i / 4) + rnd()) / 68;
        const lx = side * (1.8 + t * (isUpper ? 4.4 : 3.2));
        const ly = (isUpper ? 1.85 : 0.65) + t * (isUpper ? 3.2 : 1.4) - 0.6 * t * t;
        const s = 0.055 + t * 0.105;
        const rad = lerp(0.55, 0.09, t);
        em.emit(lx + (rnd() - 0.5) * rad, ly + (rnd() - 0.5) * rad, s, 0.88 + rnd() * 0.45, 3.12 + 0.4 * t, 0.12, 0.74);
    }
    for (let i = 0; i < 105; i += 1) {
        const side = i % 2 === 0 ? 1 : -1;
        const phi = rnd() * TAU;
        const rad = 0.48 * Math.sqrt(rnd());
        em.emit(
            side * 2.35 + Math.cos(phi) * rad * 0.4,
            0.85 + Math.sin(phi) * rad,
            0.052 + (rnd() - 0.5) * 0.008,
            1.14 + rnd() * 0.45,
            3.12,
            3.5,
            0.52,
        );
    }

    // 2. Muscular torso + warm molten-amber bioluminescent chest core (1,910 pts, s in [0.12, 0.42])
    for (let i = 0; i < 1310; i += 1) {
        const s = 0.12 + 0.30 * ((i + rnd()) / 1310);
        const normS = (s - 0.12) / 0.30;
        const env = 0.75 + 0.35 * Math.sin(normS * Math.PI);
        const th = (i * 2.399963 + rnd() * 0.2) % TAU;
        const scaleRib = 1.0 + 0.08 * Math.sin(normS * 10.0 * TAU);
        const rX = 4.15 * env * scaleRib;
        const rY = 3.65 * env * scaleRib;
        const shell = rnd() < 0.84 ? 0.94 + rnd() * 0.08 : 0.76 + rnd() * 0.18;
        const lx = Math.cos(th) * rX * shell;
        const ly = Math.sin(th) * rY * shell;
        const isVentralGlow = Math.sin(th) < -0.35;
        const colorRole = isVentralGlow ? 3.25 : 2.08 + 0.45 * Math.abs(Math.cos(th));
        em.emit(lx, ly, s, 0.8 + rnd() * 0.6, colorRole, 0.25 + 0.3 * normS, 1.04);
    }
    // Warm molten-amber bioluminescent chest core furnace (600 pts, animParam in [3.0, 4.0))
    for (let i = 0; i < 600; i += 1) {
        const phi = rnd() * TAU;
        const ct = 1 - 2 * rnd();
        const st = Math.sqrt(Math.max(0, 1 - ct * ct));
        const rNorm = Math.pow(rnd(), 0.48);
        const lx = Math.cos(phi) * st * 2.55 * rNorm;
        const ly = -0.65 + ct * 2.15 * rNorm;
        const s = 0.24 + Math.sin(phi) * st * 0.078 * rNorm;
        const colorRole = lerp(3.05, 3.88, rNorm);
        em.emit(lx, ly, s, 1.02 + rnd() * 0.56, colorRole, 3.0 + rNorm * 0.45, 0.88);
    }

    // 3. Paired webbed pectoral forelimbs (1,425 pts, s in [0.16, 0.39], |x| up to 13.5m)
    for (let i = 0; i < 1425; i += 1) {
        const side = i % 2 === 0 ? 1 : -1;
        const u = Math.pow(rnd(), 0.72); // 0=shoulder -> 1=webbed claw tip
        const v = rnd(); // chord 0=leading arm bone -> 1=trailing webbing
        const leadS = 0.165 + 0.13 * Math.pow(u, 1.08);
        const trailS = leadS + (0.045 + 0.075 * Math.sin(u * Math.PI));
        const s = lerp(leadS, trailS, v);
        const fingerRay = Math.abs(Math.sin(v * 4.0 * Math.PI));
        const isBoneOrClaw = v < 0.12 || (u > 0.78 && fingerRay > 0.82);
        const lx = side * (3.6 + u * 9.9);
        const ly = -0.95 - 2.35 * Math.pow(u, 0.9) + (rnd() - 0.5) * 0.48 * (1.0 - 0.5 * u);
        const colorRole = isBoneOrClaw ? 3.15 : lerp(2.15, 0.18, v);
        // animParam in [1.0, 2.0) signals figure-8 pectoral forelimb rowing stroke
        em.emit(lx, ly, s, (isBoneOrClaw ? 0.94 : 0.74) + rnd() * 0.48, colorRole, 1.0 + u * 0.98, isBoneOrClaw ? 0.72 : 1.16);
    }

    // 4. Long segmented finned Anguilliform dragon tail (2,775 pts, s in [0.35, 1.0])
    for (let i = 0; i < 1840; i += 1) {
        const s = 0.35 + 0.65 * ((i + rnd()) / 1840);
        const tailT = (s - 0.35) / 0.65;
        const taper = Math.pow(Math.max(1.0 - tailT, 0.03), 0.84);
        const seg = 1.0 + 0.11 * Math.sin(tailT * 18.0 * TAU);
        const th = (i * 2.399963 + rnd() * 0.22) % TAU;
        const shell = rnd() < 0.85 ? 0.94 + rnd() * 0.08 : 0.72 + rnd() * 0.2;
        const rX = (0.24 + 3.1 * taper) * seg * shell;
        const rY = (0.22 + 2.75 * taper) * seg * shell;
        const colorRole = Math.sin(th) < -0.4 ? 3.2 : lerp(2.05, 0.22, tailT);
        em.emit(Math.cos(th) * rX, Math.sin(th) * rY, s, 0.78 + rnd() * 0.56, colorRole, 2.0 + tailT * 0.98, 1.04);
    }
    // Tall glowing dorsal spine sail & flared diamond caudal tail blade (935 pts)
    for (let i = 0; i < 935; i += 1) {
        const isBlade = i >= 635;
        if (!isBlade) {
            const t = (i + rnd()) / 635;
            const s = 0.18 + 0.74 * t;
            const sailH = (1.2 + 2.8 * Math.sin(t * Math.PI)) * rnd();
            const baseY = 2.6 * Math.pow(Math.max(1.0 - t * 0.85, 0.12), 0.75);
            const lx = (rnd() - 0.5) * 0.38;
            const ly = baseY + sailH;
            em.emit(lx, ly, s, 0.82 + rnd() * 0.48, lerp(3.25, 2.05, sailH / 4.0), 4.0 + t * 0.98, 1.15);
        } else {
            const t = (i - 635 + rnd()) / 300;
            const s = 0.86 + 0.14 * t;
            const env = Math.sin(t * Math.PI);
            const span = (rnd() * 2 - 1) * (0.4 + 4.4 * env);
            const lx = (rnd() - 0.5) * 0.32;
            const ly = span;
            em.emit(lx, ly, s, 0.86 + rnd() * 0.48, lerp(2.1, 3.2, Math.abs(span) / 4.8), 2.85 + 0.14 * t, 1.12);
        }
    }
};

const FORMATION_BUILDERS: ReadonlyArray<(em: PointEmitter) => void> = [
    buildGhostLeviathan,
    buildGhostManta,
    buildHumpbackWhale,
    buildAbyssalKraken,
    buildEmperorJelly,
    buildColossalNautilus,
    buildSeaDragon,
];

const getOrBuildFormation = (formIdx: number): ColossusFormationBuffers => {
    const safeIdx = ((formIdx % FORMATION_COUNT) + FORMATION_COUNT) % FORMATION_COUNT;
    const cached = FORMATION_CACHE[safeIdx];
    if (cached) return cached;

    const em = createScratchEmitter();
    FORMATION_BUILDERS[safeIdx]!(em);
    const built = finalizeSortedFormation(em.count());
    FORMATION_CACHE[safeIdx] = built;
    return built;
};

// ============================================================================
// 3 Continuous 3D Swimming Trajectory Modes (Zero-Allocation Arc-Length LUT)
//   0: ENCIRCLE_ORBIT (45%) — spiral-in -> 360°-480° helical orbit -> spiral-out
//   1: GHOST_PASSTHROUGH (25%) — sweeping 3D S-curve straight through viewer body
//   2: ABYSSAL_CRUISE (30%) — grand sweeping S-curve across oblique/upper abyss
// ============================================================================

const TRAJ_ENCIRCLE_ORBIT = 0;
const TRAJ_GHOST_PASSTHROUGH = 1;
const TRAJ_ABYSSAL_CRUISE = 2;

interface TrajectoryParams {
    mode: number;
    originX: number;
    originY: number;
    originZ: number;
    // Orbit params
    startAz: number;
    totalSweepRad: number;
    orbitRadius: number;
    outerRadius: number;
    dirSign: number;
    elevBase: number;
    elevAmp: number;
    elevPhase: number;
    // Pass-through & Cruise params
    fwdX: number;
    fwdY: number;
    fwdZ: number;
    rightX: number;
    rightY: number;
    rightZ: number;
    startDist: number;
    endDist: number;
    weaveAmpX: number;
    weaveAmpY: number;
    weavePhase: number;
    lateralOffset: number;
    verticalOffset: number;
    // Precomputed arc-length table for constant-speed, zero-stretch spine skinning
    totalArcLen: number;
    lutArc: Float32Array;
}

const evalRawTrajectoryU = (
    tr: TrajectoryParams,
    u: number,
    out: THREE.Vector3,
): void => {
    if (tr.mode === TRAJ_ENCIRCLE_ORBIT) {
        // Smooth spiral-in (u in [0, 0.22]) -> 360°-480° helical orbit -> spiral-out (u in [0.78, 1.0])
        const inEase = smoothstepJS(0.0, 0.22, u);
        const outEase = smoothstepJS(0.78, 1.0, u);
        const rIn = lerp(tr.outerRadius, tr.orbitRadius, inEase);
        const r = lerp(rIn, tr.outerRadius, outEase);
        const az = tr.startAz + tr.dirSign * tr.totalSweepRad * u;
        const yWave = tr.elevBase + tr.elevAmp * Math.sin(u * TAU * 1.15 + tr.elevPhase);
        // Gentle descent/ascent at entry and exit
        const endDrop = -4.0 * (1.0 - inEase) + 5.5 * outEase;
        out.set(
            tr.originX + Math.sin(az) * r,
            tr.originY + yWave + endDrop,
            tr.originZ - Math.cos(az) * r,
        );
        return;
    }

    if (tr.mode === TRAJ_GHOST_PASSTHROUGH) {
        // u = 0: far ahead (-fwd * startDist), u ~ 0.52: right through origin (camPos ±1.5m), u = 1: far behind (+fwd * endDist)
        const along = lerp(-tr.startDist, tr.endDist, u);
        // S-curve lateral weave that passes smoothly through 0 right at the viewer (u = 0.52)
        const sCurve = Math.sin((u - 0.52) * Math.PI * 1.85) * Math.sin(u * Math.PI);
        const vCurve = Math.sin((u - 0.52) * Math.PI * 1.4) * Math.sin(u * Math.PI);
        const lat = tr.weaveAmpX * sCurve;
        const vert = tr.weaveAmpY * vCurve;
        out.set(
            tr.originX + tr.fwdX * along + tr.rightX * lat,
            tr.originY + tr.fwdY * along + vert,
            tr.originZ + tr.fwdZ * along + tr.rightZ * lat,
        );
        return;
    }

    // TRAJ_ABYSSAL_CRUISE: Grand sweeping S-curve across oblique/upper abyssal vista
    const along = lerp(-tr.startDist, tr.endDist, u);
    const arcBow = Math.cos((u - 0.5) * Math.PI); // peaks at closest approach u = 0.5
    const lat = tr.lateralOffset + tr.weaveAmpX * Math.sin(u * Math.PI * 2.0 + tr.weavePhase) - 10.5 * (1.0 - arcBow);
    const vert = tr.verticalOffset + tr.weaveAmpY * Math.sin(u * Math.PI * 1.5 + tr.weavePhase);
    out.set(
        tr.originX + tr.fwdX * along + tr.rightX * lat,
        tr.originY + tr.fwdY * along + vert,
        tr.originZ + tr.fwdZ * along + tr.rightZ * lat,
    );
};

const rebuildTrajectoryArcLut = (
    tr: TrajectoryParams,
    pPrev: THREE.Vector3,
    pCurr: THREE.Vector3,
): void => {
    const lut = tr.lutArc;
    evalRawTrajectoryU(tr, 0, pPrev);
    lut[0] = 0;
    let acc = 0;
    const inv = 1 / (ARC_LUT_SAMPLES - 1);
    for (let i = 1; i < ARC_LUT_SAMPLES; i += 1) {
        evalRawTrajectoryU(tr, i * inv, pCurr);
        acc += pCurr.distanceTo(pPrev);
        lut[i] = acc;
        pPrev.copy(pCurr);
    }
    tr.totalArcLen = Math.max(10.0, acc);
};

/** Evaluate trajectory position & smooth analytical tangent directly in u-space (zero LUT slope corners) */
const evalTrajectoryPosAndTangent = (
    tr: TrajectoryParams,
    arcDist: number,
    outPos: THREE.Vector3,
    outTan: THREE.Vector3,
    pTmpA: THREE.Vector3,
    pTmpB: THREE.Vector3,
): void => {
    const total = tr.totalArcLen;
    if (arcDist <= 0) {
        evalRawTrajectoryU(tr, 0, outPos);
        evalRawTrajectoryU(tr, 0.0025, pTmpA);
        outTan.subVectors(pTmpA, outPos);
        if (outTan.lengthSq() < 1e-10) outTan.set(0, 0, -1);
        else outTan.normalize();
        outPos.addScaledVector(outTan, arcDist);
        return;
    }
    if (arcDist >= total) {
        evalRawTrajectoryU(tr, 1, outPos);
        evalRawTrajectoryU(tr, 0.9975, pTmpA);
        outTan.subVectors(outPos, pTmpA);
        if (outTan.lengthSq() < 1e-10) outTan.set(0, 0, -1);
        else outTan.normalize();
        outPos.addScaledVector(outTan, arcDist - total);
        return;
    }
    const lut = tr.lutArc;
    let lo = 0;
    let hi = ARC_LUT_SAMPLES - 1;
    while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (lut[mid]! <= arcDist) lo = mid;
        else hi = mid;
    }
    const d0 = lut[lo]!;
    const d1 = lut[hi]!;
    const frac = (arcDist - d0) / Math.max(1e-5, d1 - d0);
    const u = (lo + frac) / (ARC_LUT_SAMPLES - 1);
    evalRawTrajectoryU(tr, u, outPos);

    const du = 0.0025;
    evalRawTrajectoryU(tr, Math.max(0, u - du), pTmpA);
    evalRawTrajectoryU(tr, Math.min(1, u + du), pTmpB);
    outTan.subVectors(pTmpB, pTmpA);
    if (outTan.lengthSq() < 1e-10) outTan.set(0, 0, -1);
    else outTan.normalize();
};

// ============================================================================
// WebGL2 Shaders — 12-Station Spine-on-Spline Skinning + Species Biomechanics
// ============================================================================

const COLOSSUS_PARTICLE_VERT = /* glsl */ `
precision highp float;

attribute vec3 aPosFrom;
attribute vec4 aMetaFrom;
attribute vec3 aPosTo;
attribute vec4 aMetaTo;
attribute vec2 aSeed;

uniform float uTime;
uniform float uSwimTime;
uniform float uMidTime;
uniform float uSonarPhase;
uniform float uMorph;
uniform float uMorphReverse;
uniform float uFormFrom;
uniform float uFormTo;
uniform float uVortexSign;
uniform float uVisibility;
uniform float uViewportHeight;
uniform float uMistPass;
uniform float uBass;
uniform float uMid;
uniform float uTreble;
uniform vec3 uAnchor;

uniform vec3 uSpinePos[${SPINE_STATION_COUNT}];
uniform vec3 uSpineRight[${SPINE_STATION_COUNT}];
uniform vec3 uSpineUp[${SPINE_STATION_COUNT}];

uniform vec3 uBioCyan;
uniform vec3 uBioViolet;
uniform vec3 uBioEmerald;
uniform vec3 uBioAmber;
uniform vec3 uBioRose;

uniform vec3 uThemePrimary;
uniform vec3 uThemeAccent;
uniform vec3 uThemeSecondary;

varying vec3 vColor;
varying float vAlpha;
varying float vPulse;

${GLSL_LYRIC_CORRIDOR_FN}

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

vec3 safeNormalize(vec3 v, vec3 fallback) {
    float len = length(v);
    return len > 1e-5 ? (v / len) : fallback;
}

vec3 evalBioPalette(float role) {
    float r = clamp(role, 0.0, 4.0);
    if (r < 1.0) return mix(uBioCyan, uBioViolet, r);
    if (r < 2.0) return mix(uBioViolet, uBioEmerald, r - 1.0);
    if (r < 3.0) return mix(uBioEmerald, uBioAmber, r - 2.0);
    return mix(uBioAmber, uBioRose, r - 3.0);
}

void cullParticle() {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vAlpha = 0.0;
    vColor = vec3(0.0);
    vPulse = 0.0;
}

// Coherent per-tentacle multi-harmonic whip/ribbon sway derived ONLY from tentId (never seedY).
// Strictly 0.0 at tFrac = 0 so tentacle roots never detach from mantle, bell, or collar.
void evalTentacleSway(
    float tentId,
    float tFrac,
    float tSwim,
    float baseAmp,
    float baseFreq,
    float waveK,
    out vec2 swayXY,
    out float crest01
) {
    float h1 = fract(sin(tentId * 127.1 + 311.7) * 43758.5453);
    float h2 = fract(sin(tentId * 269.5 + 183.3) * 43758.5453);
    float h3 = fract(sin(tentId * 419.2 + 371.9) * 43758.5453);

    float freq1 = baseFreq * (0.74 + 0.54 * h1);
    float freq2 = freq1 * (1.65 + 0.38 * h2);
    float k1 = waveK * (0.76 + 0.50 * h2);
    float k2 = k1 * 1.72;
    float chir = h1 > 0.5 ? 1.0 : -1.0;
    float planeAng = h3 * TAU + 0.38 * sin(tSwim * (0.24 + 0.14 * h2) + h1 * TAU);
    float amp = baseAmp * (0.72 + 0.58 * h3);

    float t = clamp(tFrac, 0.0, 1.0);
    float t2 = t * t;
    float env1 = t * (0.24 + 0.76 * t2);
    float env2 = t2 * t;

    float ph1 = k1 * t - freq1 * tSwim + h1 * TAU;
    float ph2 = k2 * t - freq2 * tSwim + h2 * TAU;
    float wMain = sin(ph1) * env1 + 0.34 * sin(ph2) * env2;
    float wOrtho = chir * (0.62 * cos(ph1 * 0.94 + 0.55) * env1 + 0.28 * cos(ph2 - 0.4) * env2);

    float ca = cos(planeAng);
    float sa = sin(planeAng);
    swayXY = amp * vec2(ca * wMain - sa * wOrtho, sa * wMain + ca * wOrtho);
    crest01 = 0.5 + 0.5 * sin(ph1);
}

// Species-specific biomechanics in canonical spine space (lx, ly, s01)
// Uses monotonic CPU-integrated tSwim / tMid / sonarPhase so audio beats accelerate smoothly with zero phase jump.
void applySpeciesBiomechanics(
    inout vec3 p,
    vec4 meta,
    float formId,
    float tSwim,
    float tMid,
    float sonarPhase,
    float bass,
    float mid,
    float seedY,
    out float bioPulse
) {
    bioPulse = 0.0;
    float s = clamp(p.z, 0.0, 1.0);
    float anim = meta.z;
    int fId = int(floor(formId + 0.5));

    if (fId == 0) {
        // 0: Ghost Leviathan — Anguilliform 3D helical S-wave + crest counter-nod/roll + asymmetric ribbon-fin flutter
        const float omega = 2.65;
        float sPow = pow(max(s, 1e-5), 1.28);
        float dx = (0.45 + 3.6 * sPow) * sin(7.6 * s - omega * tSwim);
        float dy = (0.18 + 1.05 * sPow) * cos(5.8 * s - omega * tSwim * 0.85);
        // Subtle hammerhead crest counter-nod & roll (s < 0.12)
        if (s < 0.12) {
            float headMask = 1.0 - smoothstep(0.0, 0.12, s);
            float nod = sin(omega * tSwim * 0.85) * 0.42 * headMask;
            float rollAng = 0.075 * cos(omega * tSwim) * headMask;
            float cr = cos(rollAng);
            float sr = sin(rollAng);
            p.xy = vec2(p.x * cr - p.y * sr, p.x * sr + p.y * cr);
            p.y += nod;
        }
        p.x += dx;
        p.y += dy;
        // Asymmetric left/right lateral ribbon-fin flutter (anim in [1.0, 2.0))
        if (anim >= 1.0 && anim < 2.0) {
            float span01 = anim - 1.0;
            float sidePhase = p.x >= 0.0 ? 0.0 : 1.15;
            p.y += sin(14.0 * s - omega * tSwim * 1.45 + span01 * 3.1 + sidePhase) * (0.35 + 1.25 * span01);
        }
        // Electric head-to-tail neural pulse wave (anim in [2.0, 3.0))
        float wavePos = fract(tMid * 0.38);
        float dWave = abs(s - wavePos);
        dWave = min(dWave, 1.0 - dWave);
        float elec = exp(-dWave * dWave * 55.0);
        if (anim >= 2.0 && anim < 3.0) {
            bioPulse = 0.45 + 0.85 * elec + 0.35 * bass;
        } else if (anim >= 3.2) {
            bioPulse = 0.75 + 0.35 * bass; // amber eyes
        } else {
            bioPulse = 0.28 * elec;
        }
    } else if (fId == 1) {
        // 1: Ghost Manta — Rajiform wing wave + hydrofoil chordwise twist + torso counter-heave + cephalic curl + 3D whip tail
        const float omega = 2.15;
        float absXNorm = clamp(abs(p.x) / 24.0, 0.0, 1.0);
        float wingPow = pow(max(absXNorm, 1e-5), 1.32);
        float wingPhase = omega * tSwim - 3.2 * s - 2.1 * absXNorm;
        float wingWave = sin(wingPhase);
        float wingVel = cos(wingPhase);
        p.y += wingPow * 5.2 * wingWave;
        // Hydrofoil chordwise wing twist during flapping
        p.y -= wingPow * (s - 0.32) * 2.8 * wingVel;
        // Torso counter-heave opposite to wingbeat
        p.y -= 0.52 * (1.0 - wingPow) * sin(omega * tSwim);
        // Natural spanwise arc foreshortening as wings sweep up/down
        p.x *= (1.0 - 0.055 * wingPow * wingWave * wingWave);
        // Cephalic horn gentle curl (s < 0.13)
        if (s < 0.13 && anim < 1.0) {
            float hornT = 1.0 - smoothstep(0.0, 0.13, s);
            float sideSign = p.x >= 0.0 ? 1.0 : -1.0;
            float curlWave = sin(omega * tSwim * 0.75 + sideSign * 0.45);
            p.x -= sideSign * 0.38 * hornT * (0.5 + 0.5 * curlWave);
            p.y += 0.32 * hornT * cos(omega * tSwim * 0.75);
        }
        // Trailing 3D dual-harmonic whip-tail undulation (anim in [2.0, 3.0))
        if (anim >= 2.0 && anim < 3.0) {
            float tailT = clamp(anim - 2.0, 0.0, 1.0);
            float tailT2 = tailT * tailT;
            p.x += sin(8.5 * tailT - omega * tSwim * 1.2) * (0.35 + 2.45 * tailT2)
                 + sin(14.8 * tailT - omega * tSwim * 2.05) * (0.85 * tailT2 * tailT);
            p.y += cos(6.2 * tailT - omega * tSwim) * (0.25 + 1.15 * tailT)
                 + cos(11.4 * tailT - omega * tSwim * 1.72) * (0.55 * tailT2);
        }
        // Gill slit & wingtip bioluminescent shimmer
        if (anim >= 1.4 && anim < 2.0) {
            bioPulse = 0.45 + 0.55 * bass;
        } else {
            bioPulse = 0.35 * wingPow * (0.5 + 0.5 * wingWave) + 0.25 * mid;
        }
    } else if (fId == 2) {
        // 2: Humpback Whale — Cetacean posterior wave + rostrum counter-pitch + asymmetric flippers + supple fluke-tip flex
        const float omega = 1.95;
        float sPow = pow(max(s, 1e-5), 2.35);
        float phase = 4.2 * s - omega * tSwim;
        p.y += (0.20 + 4.2 * sPow) * sin(phase);
        // Subtle rostrum counter-pitch heave
        if (s < 0.32) {
            float headFrac = 1.0 - smoothstep(0.0, 0.32, s);
            p.y -= 0.65 * headFrac * sin(omega * tSwim + 0.35);
        }
        // +45 deg (0.7854 rad) caudal fluke pitch lead + supple outer fluke-tip spanwise flex lag (anim in [3.0, 4.0))
        if (anim >= 3.0 && anim < 4.0) {
            float chord01 = anim - 3.0;
            float flukeSpan = clamp(abs(p.x) / 7.75, 0.0, 1.0);
            float spanLag = flukeSpan * flukeSpan * 0.58;
            p.y += (chord01 - 0.35) * 1.45 * sin(phase + 0.7854 - spanLag);
            p.y -= flukeSpan * flukeSpan * 0.95 * cos(phase - spanLag * 0.6);
            bioPulse = 0.32 * (0.5 + 0.5 * sin(phase));
        }
        // Asymmetric left/right pectoral wing banking stroke + fore-aft sweep (anim in [1.0, 2.0))
        if (anim >= 1.0 && anim < 2.0) {
            float span01 = anim - 1.0;
            float sideLag = p.x >= 0.0 ? 0.0 : 0.48;
            float strokePhase = omega * tSwim * 0.55 - span01 * 1.3 + sideLag;
            float stroke = sin(strokePhase);
            float sweep = cos(strokePhase);
            p.y += span01 * 2.15 * stroke;
            p.z = clamp(p.z + span01 * 0.022 * sweep, 0.0, 1.0);
            p.x *= (1.0 - 0.045 * span01 * stroke * stroke);
        }
        // Warm internal heart beat on bass (anim ~ 2.5)
        if (anim >= 2.2 && anim < 2.8) {
            float beat = pow(max(0.5 + 0.5 * sin(tSwim * 3.6), 1e-5), 3.0);
            float scale = 1.0 + 0.14 * (beat + bass * 0.8);
            p.xy *= scale;
            bioPulse = 0.55 + 0.75 * bass + 0.35 * beat;
        }
    } else if (fId == 3) {
        // 3: Abyssal Kraken — Asymmetric jet squeeze + cuttlefish mantle fins + coherent per-arm/club whip sway
        float cycle = fract(tSwim * 0.28);
        // 0..0.32 fast muscular jet squeeze (jet = 1), 0.32..1.0 slow elastic intake (jet = 0)
        float jetIn = smoothstep(0.0, 0.14, cycle) * (1.0 - smoothstep(0.24, 0.52, cycle));
        if (anim < 1.0) {
            // Muscular mantle expands on intake, contracts sleekly on jet surge
            float radialScale = mix(1.16, 0.84, jetIn);
            p.xy *= radialScale;
            bioPulse = 0.25 + 0.65 * jetIn + 0.30 * bass;
        } else if (anim >= 2.0 && anim < 3.0) {
            // Arrowhead lateral mantle fin cuttlefish undulation
            float finU = clamp(anim - 2.0, 0.0, 1.0);
            float sidePhase = p.x >= 0.0 ? 0.0 : 0.95;
            float cuttle = sin(18.0 * s - tSwim * 4.2 + finU * 2.4 + sidePhase);
            p.y += cuttle * (0.28 + 1.25 * finU);
            p.xy *= mix(1.06, 0.92, jetIn);
            bioPulse = 0.28 + 0.42 * (0.5 + 0.5 * cuttle) + 0.25 * jetIn;
        } else if (anim >= 10.0) {
            // 8 suckered arms (10..17) & 2 feeding tentacle clubs (60..61): coherent per-tentacle multi-harmonic sway
            bool isClub = anim >= 60.0;
            float tentId = floor(anim);
            float tArm = clamp(fract(anim) / 0.98, 0.0, 1.0);
            float armHash = fract(sin(tentId * 127.1 + 19.7) * 43758.5453);
            float armJet = clamp(jetIn + 0.14 * sin(tSwim * 1.85 + armHash * TAU), 0.0, 1.0);
            float flareScale = mix(1.36 + 0.16 * armHash, 0.62 - 0.06 * armHash, armJet);
            float armFactor = mix(1.0, flareScale, smoothstep(0.0, 0.45, tArm));
            p.xy *= armFactor;
            vec2 swayXY;
            float crest01;
            float baseAmp = (isClub ? 3.8 : 2.35) * (1.18 - 0.32 * jetIn);
            evalTentacleSway(tentId, tArm, tSwim, baseAmp, isClub ? 2.55 : 2.95, isClub ? 8.8 : 7.6, swayXY, crest01);
            p.xy += swayXY;
            // Subtle longitudinal S-foreshortening under large whip excursions
            float swaySq = dot(swayXY, swayXY);
            p.z = clamp(p.z - 0.0022 * swaySq * tArm, 0.0, 1.0);
            bioPulse = 0.30 * jetIn + 0.32 * crest01 * smoothstep(0.2, 0.9, tArm) + 0.25 * smoothstep(0.65, 1.0, tArm);
        } else {
            bioPulse = 0.75 + 0.35 * bass; // lantern eyes (anim ~ 3.5)
        }
    } else if (fId == 4) {
        // 4: Emperor Jelly — Asymmetric medusoid bell + azimuthal rim wave + coherent per-oral-arm/filament sway
        float cycle = fract(tSwim * 0.31);
        // 0..0.34 fast muscular jet squeeze narrowing rim, 0.34..1.0 slow elastic recovery
        float squeeze = smoothstep(0.0, 0.16, cycle) * (1.0 - smoothstep(0.26, 0.62, cycle));
        if (anim < 1.0) {
            float rimU = anim;
            float azAng = atan(p.y, abs(p.x) + abs(p.y) < 1e-5 ? 1.0 : p.x);
            float azWave = sin(azAng * 4.0 - tSwim * 1.5) * 0.065 * rimU * rimU;
            float rScale = 1.0 - (0.28 * pow(max(rimU, 1e-5), 1.35)) * squeeze + azWave;
            p.xy *= rScale;
            p.z = clamp(p.z + 0.025 * squeeze * rimU + 0.008 * azWave, 0.0, 1.0);
            bioPulse = 0.25 + 0.58 * squeeze + 0.25 * mid;
        } else if (anim >= 10.0) {
            // 4 oral arms (10..13) & 32 trailing filaments (60..91)
            bool isFil = anim >= 60.0;
            float tentId = floor(anim);
            float filS = clamp(fract(anim) / 0.98, 0.0, 1.0);
            vec2 swayXY;
            float crest01;
            float baseAmp = (isFil ? 3.15 : 2.45) * (1.0 + 0.22 * squeeze);
            evalTentacleSway(tentId, filS, tSwim, baseAmp, isFil ? 2.15 : 2.45, isFil ? 8.4 : 7.2, swayXY, crest01);
            p.xy += swayXY;
            // Slight radial inward pull near rim during bell squeeze
            p.xy *= (1.0 - 0.16 * squeeze * (1.0 - filS));
            bioPulse = 0.22 + 0.45 * crest01;
        } else {
            // Internal hydrothermal ecosystem core (anim in [3.0, 4.0])
            float glow = 1.0 + 0.10 * squeeze + 0.10 * bass;
            p.xy *= glow;
            bioPulse = 0.55 + 0.65 * bass + 0.35 * squeeze;
        }
    } else if (fId == 5) {
        // 5: Colossal Nautilus — Unified pitch rock + 0->21 chamber sonar + coherent per-tentacle sway & hyponome flare
        float rock = sin(tSwim * 1.10) * 0.55;
        p.y += rock * (s - 0.30);
        if (anim >= 1.0 && anim < 2.0) {
            // Sequential 0 -> 21 chamber-by-chamber bioluminescent sonar cascade driven by bass
            float chamber01 = anim - 1.0;
            float sonarHead = sonarPhase;
            float dist = abs(chamber01 - sonarHead);
            dist = min(dist, 1.0 - dist);
            float sonar = exp(-dist * dist * 68.0);
            bioPulse = 0.25 + (0.95 + 0.45 * bass) * sonar;
        } else if (anim >= 60.0) {
            // 36 trailing inner/outer tentacles (60..95): strictly 0.0m displacement at root (tFrac = 0) inside collar!
            float tentId = floor(anim);
            bool isInner = tentId < 74.0;
            float tFrac = clamp(fract(anim) / 0.98, 0.0, 1.0);
            // Gentle hyponome jet-breathing flare around collar axis (0.0, -3.91)
            float jetBreath = 0.5 + 0.5 * sin(tSwim * 1.45 - tFrac * 2.2);
            float flareMul = 1.0 + (isInner ? 0.12 : 0.22) * (jetBreath - 0.35) * smoothstep(0.0, 0.45, tFrac);
            vec2 collarAxis = vec2(0.0, -3.91);
            p.xy = collarAxis + (p.xy - collarAxis) * flareMul;
            vec2 swayXY;
            float crest01;
            float baseAmp = isInner ? 1.45 : 2.65;
            evalTentacleSway(tentId, tFrac, tSwim, baseAmp, isInner ? 2.45 : 2.05, isInner ? 6.8 : 7.6, swayXY, crest01);
            p.xy += swayXY;
            bioPulse = 0.22 + 0.28 * crest01 + 0.25 * mid;
        } else {
            bioPulse = 0.22 * bass;
        }
    } else {
        // 6: Sea Dragon — Chest furnace bass pulse + alternating pectoral rowing + Anguilliform tail + dorsal sail ripple
        const float omega = 2.45;
        if (anim >= 3.0 && anim < 3.48) {
            // Warm molten-amber chest furnace pulsing strongly on heavy bass beats
            float pulseScale = 1.0 + 0.18 * bass + 0.06 * sin(tSwim * 3.2);
            p.xy *= pulseScale;
            bioPulse = 0.55 + 0.95 * bass;
        } else if (anim >= 1.0 && anim < 2.0) {
            // Alternating left/right webbed pectoral forelimbs rowing in figure-8 strokes
            float span01 = anim - 1.0;
            float sideLag = p.x >= 0.0 ? 0.0 : 0.72;
            float rowPhase = tSwim * 1.85 - span01 * 1.1 + sideLag;
            float sideSign = p.x >= 0.0 ? 1.0 : -1.0;
            p.y += sin(rowPhase) * 2.85 * span01;
            p.z = clamp(p.z + cos(rowPhase) * 0.026 * span01, 0.0, 1.0);
            p.x += sideSign * sin(rowPhase * 2.0) * 0.85 * span01;
            bioPulse = 0.25 + 0.35 * span01;
        } else if (anim >= 2.0 && anim < 3.0) {
            // Long segmented finned Anguilliform dragon tail
            float tailS = anim - 2.0;
            float sPow = pow(max(tailS, 1e-5), 1.32);
            p.x += (0.35 + 3.8 * sPow) * sin(7.2 * tailS - omega * tSwim);
            p.y += 0.45 * sPow * cos(5.0 * tailS - omega * tSwim * 0.85);
            bioPulse = 0.20 + 0.45 * tailS * bass;
        } else if (anim >= 3.48 && anim < 3.9) {
            bioPulse = 0.78 + 0.35 * bass; // molten dragon eyes
        } else if (anim >= 4.0) {
            // Dorsal spine sail riding the Anguilliform body wave + secondary ribbon ripple
            float sailT = clamp(fract(anim) / 0.98, 0.0, 1.0);
            float tailS = clamp((s - 0.35) / 0.65, 0.0, 1.0);
            float sPow = pow(max(tailS, 1e-5), 1.32);
            p.x += (0.35 + 3.8 * sPow) * sin(7.2 * tailS - omega * tSwim);
            p.y += 0.45 * sPow * cos(5.0 * tailS - omega * tSwim * 0.85);
            float ripple = sin(16.0 * sailT - omega * tSwim * 1.55);
            p.x += ripple * (0.42 + 0.95 * sailT);
            p.y += cos(12.0 * sailT - omega * tSwim * 1.35) * (0.18 + 0.32 * sailT);
            bioPulse = 0.26 + 0.38 * (0.5 + 0.5 * ripple) + 0.30 * bass;
        } else {
            // Subtle head/torso counter-sway
            p.x += 0.45 * sin(-omega * tSwim);
            bioPulse = 0.25 * bass;
        }
    }
}

// Fast 2-tap Constant-RAM lookup across 16 CPU-pre-smoothed orthonormal spine stations (zero sqrt / Catmull-Rom)
void evalSpineFrame(float s01, out vec3 center, out vec3 sRight, out vec3 sUp) {
    float f = clamp(s01, 0.0, 1.0) * ${glslFloat(SPINE_STATION_COUNT - 1)};
    int i0 = int(floor(f));
    int i1 = min(${SPINE_STATION_COUNT - 1}, i0 + 1);
    float lt = f - float(i0);
    center = mix(uSpinePos[i0], uSpinePos[i1], lt);
    sRight = mix(uSpineRight[i0], uSpineRight[i1], lt);
    sUp = mix(uSpineUp[i0], uSpineUp[i1], lt);
}

void main() {
    if (uVisibility <= 0.002) {
        cullParticle();
        return;
    }

    // 1. Evaluate species biomechanics in canonical spine space & blend during 7.5s vortex morph (ping-pong slots)
    bool rev = uMorphReverse > 0.5;
    vec3 srcPosAttr = rev ? aPosTo : aPosFrom;
    vec4 srcMetaAttr = rev ? aMetaTo : aMetaFrom;

    vec3 pFrom = srcPosAttr;
    float pulseFrom = 0.0;
    applySpeciesBiomechanics(pFrom, srcMetaAttr, uFormFrom, uSwimTime, uMidTime, uSonarPhase, uBass, uMid, aSeed.y, pulseFrom);

    vec3 pLocal = pFrom;
    vec4 meta = srcMetaAttr;
    float pulse = pulseFrom;
    float vortexMid = 0.0;

    if (uMorph > 0.0005) {
        vec3 dstPosAttr = rev ? aPosFrom : aPosTo;
        vec4 dstMetaAttr = rev ? aMetaFrom : aMetaTo;
        vec3 pTo = dstPosAttr;
        float pulseTo = 0.0;
        applySpeciesBiomechanics(pTo, dstMetaAttr, uFormTo, uSwimTime, uMidTime, uSonarPhase, uBass, uMid, aSeed.y, pulseTo);

        // Head-to-tail staggered vortex reorganization wave (0.24 + 0.72 = 0.96 -> full 0.3s C1 settle margin before uMorph=1)
        float delay = aSeed.x * 0.24;
        float localT = clamp((uMorph - delay) / 0.72, 0.0, 1.0);
        float ease = localT * localT * localT * (localT * (localT * 6.0 - 15.0) + 10.0);

        pLocal = mix(pFrom, pTo, ease);
        meta = mix(srcMetaAttr, dstMetaAttr, ease);
        pulse = mix(pulseFrom, pulseTo, ease);

        // C1-continuous sin^2(PI * localT) bell envelope: zero value AND zero velocity at both localT=0 and localT=1
        float sPi = sin(PI * localT);
        vortexMid = sPi * sPi;
        // Sweeping 3D curl-vortex spore river swirling around the live swimming spine (strictly 0 rad at endpoints!)
        float swirlAng = uVortexSign * vortexMid * (3.0 + 2.2 * aSeed.y + 1.6 * aSeed.x);
        float cs = cos(swirlAng);
        float sn = sin(swirlAng);
        vec2 rotXY = vec2(pLocal.x * cs - pLocal.y * sn, pLocal.x * sn + pLocal.y * cs);
        float radialLift = vortexMid * (2.6 + 4.6 * aSeed.y);
        vec2 outDir = length(rotXY) > 1e-4 ? normalize(rotXY) : vec2(cos(aSeed.y * TAU), sin(aSeed.y * TAU));
        pLocal.xy = rotXY + outDir * radialLift;
        pLocal.z = clamp(pLocal.z + vortexMid * 0.055 * sin(aSeed.y * TAU + uSwimTime * 1.4), 0.0, 1.0);
        pulse = max(pulse, vortexMid * 0.62);
    }

    // 2. 16-station CPU-smoothed Parallel-Transport Spine-on-Spline world skinning
    vec3 spineCenter;
    vec3 spineRight;
    vec3 spineUp;
    evalSpineFrame(pLocal.z, spineCenter, spineRight, spineUp);
    vec3 worldPos = spineCenter + spineRight * pLocal.x + spineUp * pLocal.y;

    // 3. Dual-Zone Pass-Through Comfort Mask & Distance Visibility
    float corridorClearance = evalLyricCorridorClearance(
        worldPos - uAnchor,
        ${glslFloat(COLOSSUS_TUNING.lyricCorridorStrength)}
    );

    float camDist = distance(worldPos, cameraPosition);
    // Ultra-close anti-clipping feather (0.48m..1.55m) for thrilling Ghost Pass-Through comfort
    float nearFade = smoothstep(
        ${glslFloat(COLOSSUS_TUNING.nearFade[0])},
        ${glslFloat(COLOSSUS_TUNING.nearFade[1])},
        camDist
    );
    // Rich deep-sea visibility across 4m..85m, far horizon fade at 115m..168m
    float farHorizonFade = 1.0 - smoothstep(
        ${glslFloat(COLOSSUS_TUNING.farHorizonFade[0])},
        ${glslFloat(COLOSSUS_TUNING.farHorizonFade[1])},
        camDist
    );
    float distAlpha = nearFade * farHorizonFade;

    float sizeMul = meta.x;
    float colorRole = meta.y;
    float mistWeight = meta.w;

    float twinkle = 0.88 + 0.12 * sin(uTime * (1.2 + aSeed.y * 1.45) + aSeed.y * 31.4159);
    float baseAlpha = uMistPass > 0.5
        ? (0.36 * mistWeight * (1.0 + 0.44 * clamp(pulse, 0.0, 1.2) + 0.25 * vortexMid))
        : (0.78 * twinkle + 0.22 * clamp(pulse, 0.0, 1.1));

    vAlpha = baseAlpha * distAlpha * corridorClearance * uVisibility;
    if (vAlpha < 0.0025) {
        cullParticle();
        return;
    }

    vec4 mvPos = viewMatrix * vec4(worldPos, 1.0);
    if (mvPos.z >= -0.18) {
        cullParticle();
        return;
    }

    // 4. Standalone PICO Dual-4K Micro-OLED PPD-calibrated world-to-pixel point projection + Pass-Through overdraw guard
    float coreWorldSize = 0.215 * sizeMul * (1.0 + 0.18 * clamp(pulse, 0.0, 1.1) + 0.10 * uTreble);
    float mistWorldSize = 0.88 * sizeMul * (0.72 + 0.42 * mistWeight) * (1.0 + 0.22 * vortexMid);
    float closeScale = mix(0.42, 1.0, smoothstep(1.0, 7.0, camDist));
    float sizeWorld = mix(coreWorldSize, mistWorldSize, uMistPass) * closeScale;

    float effVH = min(uViewportHeight, 1600.0) + max(0.0, uViewportHeight - 1600.0) * 0.25;
    float projectedPx = sizeWorld * effVH * projectionMatrix[1][1] * 0.5 / max(-mvPos.z, 0.25);
    gl_PointSize = clamp(projectedPx, mix(2.0, 3.8, uMistPass), mix(12.5, 25.0, uMistPass));
    gl_Position = projectionMatrix * mvPos;

    // 5. Deep-sea bioluminescent palette blended ~24% with env.vibrantColors + active pulse radiance
    vec3 bioCol = evalBioPalette(colorRole);

    float themePhase = (aSeed.x * 0.85 + colorRole * 0.27 + uTime * 0.018) * TAU;
    vec3 tw = max(vec3(0.0), 0.5 + 0.5 * cos(themePhase - vec3(0.0, 2.094, 4.188)));
    tw *= tw;
    tw /= max(tw.x + tw.y + tw.z, 0.001);
    vec3 themeCol = uThemePrimary * tw.x + uThemeAccent * tw.y + uThemeSecondary * tw.z;

    vec3 col = mix(bioCol, themeCol, ${glslFloat(COLOSSUS_TUNING.themeMixWeight)});
    float pBoost = clamp(pulse, 0.0, 1.2);
    col = col * (1.02 + 0.34 * pBoost) + vec3(0.04, 0.07, 0.09) * pBoost;

    vColor = col;
    vPulse = pBoost;
}
`;

const COLOSSUS_PARTICLE_FRAG = /* glsl */ `
precision highp float;

uniform float uMistPass;

varying vec3 vColor;
varying float vAlpha;
varying float vPulse;

void main() {
    vec2 pt = gl_PointCoord - vec2(0.5);
    float r2 = dot(pt, pt);
    if (r2 > 0.25) discard;
    float t = 1.0 - r2 * 4.0;
    float t2 = t * t;

    if (uMistPass > 0.5) {
        // Volumetric abyssal membrane / mist pass (AdditiveBlending, renderOrder -87) — pure FMA (zero EFU)
        float halo = t2 * (0.62 + 0.38 * t);
        float alpha = min(${glslFloat(COLOSSUS_TUNING.mistAlphaCap)}, halo * vAlpha);
        if (alpha < 0.0018) discard;

        gl_FragColor = vec4(vColor * 0.88, alpha);
        #include <colorspace_fragment>
        gl_FragColor.rgb = min(gl_FragColor.rgb, vec3(${glslFloat(COLOSSUS_TUNING.mistColorCap)}));
        return;
    }

    // Crisp-yet-soft bioluminescent core / vein / organ pass (NormalBlending, renderOrder -88) — pure FMA (zero EFU)
    float core = (t2 * t2) * 0.74 + t2 * 0.32;
    float alpha = min(${glslFloat(COLOSSUS_TUNING.coreAlphaCap)}, core * vAlpha);
    if (alpha < 0.004) discard;

    vec3 linearCol = vColor * (0.94 + 0.18 * core + 0.10 * vPulse);
    gl_FragColor = vec4(linearCol, alpha);
    #include <colorspace_fragment>
    gl_FragColor.rgb = min(gl_FragColor.rgb, vec3(${glslFloat(COLOSSUS_TUNING.coreColorCap)}));
}
`;

// ============================================================================
// Stage Component & Zero-Allocation Priority -5 Controller
// ============================================================================

interface ColossusDynamicState {
    fromForm: number;
    toForm: number;
    isMorphing: boolean;
    slotReversed: boolean;
    morphElapsed: number;
    morphProgress: number;
    vortexSign: number;

    liveSpineLength: number;
    headArcDist: number;
    traj: TrajectoryParams;
    bankSmooth: Float32Array;

    swimTime: number;
    midTime: number;
    sonarPhase: number;
    wakeTickAcc: number;
    prewarmCursor: number;

    lastSongSeq: number;
    autoMorphTimer: number;
    rngState: number;
    cycleOrder: number[];
    cycleCursor: number;

    bassSmooth: number;
    midSmooth: number;
    trebleSmooth: number;
}

const shuffleCycleInPlace = (arr: number[], nextRand01: () => number, avoidFirst: number): void => {
    for (let i = arr.length - 1; i > 0; i -= 1) {
        const j = Math.floor(nextRand01() * (i + 1));
        const tmp = arr[i]!;
        arr[i] = arr[j]!;
        arr[j] = tmp;
    }
    if (arr[0] === avoidFirst && arr.length > 1) {
        const tmp = arr[0]!;
        arr[0] = arr[1]!;
        arr[1] = tmp;
    }
};

/** Spawn next weighted swimming trajectory (45% Encircle Orbit / 25% Ghost Pass-Through / 30% Abyssal Cruise) */
const spawnNextTrajectory = (
    tr: TrajectoryParams,
    anchorPos: THREE.Vector3,
    camPos: THREE.Vector3,
    nextRand01: () => number,
    pPrev: THREE.Vector3,
    pCurr: THREE.Vector3,
    forceMode?: number,
): void => {
    const roll = nextRand01();
    const mode =
        forceMode !== undefined
            ? forceMode
            : roll < 0.45
                ? TRAJ_ENCIRCLE_ORBIT
                : roll < 0.70
                    ? TRAJ_GHOST_PASSTHROUGH
                    : TRAJ_ABYSSAL_CRUISE;

    tr.mode = mode;

    if (mode === TRAJ_ENCIRCLE_ORBIT) {
        tr.originX = anchorPos.x;
        tr.originY = anchorPos.y;
        tr.originZ = anchorPos.z;
        tr.startAz = (nextRand01() * 2 - 1) * Math.PI;
        tr.totalSweepRad = lerp(360, 480, nextRand01()) * DEG2RAD;
        tr.orbitRadius = lerp(16.5, 25.0, nextRand01());
        tr.outerRadius = 62.0;
        tr.dirSign = nextRand01() < 0.5 ? 1 : -1;
        tr.elevBase = lerp(2.5, 6.5, nextRand01());
        tr.elevAmp = lerp(3.5, 6.2, nextRand01()); // spans roughly -3m..+13m
        tr.elevPhase = nextRand01() * TAU;
    } else if (mode === TRAJ_GHOST_PASSTHROUGH) {
        // Aim directly through the viewer's body (camPos ±1.5m jitter)
        tr.originX = camPos.x + (nextRand01() * 2 - 1) * 1.5;
        tr.originY = camPos.y + (nextRand01() * 2 - 1) * 1.3;
        tr.originZ = camPos.z + (nextRand01() * 2 - 1) * 1.5;

        // Approach from ahead/oblique (±48° around -Z) and swim smoothly behind the viewer
        const approachAz = (nextRand01() * 2 - 1) * 48 * DEG2RAD;
        const pitch = lerp(-9, 11, nextRand01()) * DEG2RAD;
        const cp = Math.cos(pitch);
        // Forward swimming direction points FROM ahead (-Z) TOWARD behind (+Z)
        tr.fwdX = -Math.sin(approachAz) * cp;
        tr.fwdY = Math.sin(pitch);
        tr.fwdZ = Math.cos(approachAz) * cp;
        // Horizontal right perpendicular to fwd
        const rLen = Math.max(1e-5, Math.hypot(tr.fwdZ, tr.fwdX));
        tr.rightX = tr.fwdZ / rLen;
        tr.rightY = 0;
        tr.rightZ = -tr.fwdX / rLen;

        tr.startDist = lerp(56.0, 66.0, nextRand01());
        tr.endDist = 52.0;
        tr.weaveAmpX = lerp(4.5, 8.5, nextRand01()) * (nextRand01() < 0.5 ? 1 : -1);
        tr.weaveAmpY = lerp(2.2, 4.8, nextRand01()) * (nextRand01() < 0.5 ? 1 : -1);
        tr.weavePhase = 0;
        tr.lateralOffset = 0;
        tr.verticalOffset = 0;
    } else {
        // TRAJ_ABYSSAL_CRUISE: Grand sweeping S-curve across oblique/upper abyssal vista (28m..50m closest)
        tr.originX = anchorPos.x;
        tr.originY = anchorPos.y;
        tr.originZ = anchorPos.z;

        const side = nextRand01() < 0.5 ? 1 : -1;
        const cruiseAz = (nextRand01() * 2 - 1) * 55 * DEG2RAD;
        // Swim broadly across the vista tangent to cruiseAz
        tr.fwdX = Math.cos(cruiseAz) * side;
        tr.fwdY = lerp(-0.08, 0.12, nextRand01());
        tr.fwdZ = Math.sin(cruiseAz) * side;
        const fLen = Math.max(1e-5, Math.hypot(tr.fwdX, tr.fwdY, tr.fwdZ));
        tr.fwdX /= fLen;
        tr.fwdY /= fLen;
        tr.fwdZ /= fLen;

        // Outward normal pointing into the abyssal vista (-Z hemisphere bias)
        let rx = -tr.fwdZ;
        let rz = tr.fwdX;
        if (rz > 0) {
            rx = -rx;
            rz = -rz;
        }
        const rLen = Math.max(1e-5, Math.hypot(rx, rz));
        tr.rightX = rx / rLen;
        tr.rightY = 0;
        tr.rightZ = rz / rLen;

        tr.startDist = lerp(68.0, 80.0, nextRand01());
        tr.endDist = lerp(68.0, 80.0, nextRand01());
        tr.lateralOffset = lerp(28.0, 50.0, nextRand01());
        tr.verticalOffset = lerp(4.5, 17.5, nextRand01());
        tr.weaveAmpX = lerp(4.0, 8.0, nextRand01());
        tr.weaveAmpY = lerp(2.5, 5.5, nextRand01());
        tr.weavePhase = nextRand01() * TAU;
    }

    rebuildTrajectoryArcLut(tr, pPrev, pCurr);
};

const PulseColossusStage: React.FC<SpatialLazyEnvLayerProps & { onIdle: () => void }> = ({
    active,
    envRef,
    onIdle,
}) => {
    const groupRef = useRef<THREE.Group>(null);
    const corePointsRef = useRef<THREE.Points>(null);
    const mistPointsRef = useRef<THREE.Points>(null);
    const idleFiredRef = useRef(false);

    // Pre-allocated scratch math objects for zero-GC priority -5 useFrame
    const scratchRef = useRef({
        pAhead: new THREE.Vector3(),
        pBehind: new THREE.Vector3(),
        tanTmp: new THREE.Vector3(),
        rawPos: Array.from({ length: RAW_SPINE_STATIONS }, () => new THREE.Vector3(0, 8, -32)),
        rawRight: Array.from({ length: RAW_SPINE_STATIONS }, () => new THREE.Vector3(1, 0, 0)),
        rawUp: Array.from({ length: RAW_SPINE_STATIONS }, () => new THREE.Vector3(0, 1, 0)),
        tanArr: Array.from({ length: RAW_SPINE_STATIONS }, () => new THREE.Vector3(0, 0, -1)),
        curvVec: new THREE.Vector3(),
        worldUp: new THREE.Vector3(0, 1, 0),
        hintRight: new THREE.Vector3(),
        bankR: new THREE.Vector3(),
        bankU: new THREE.Vector3(),
        wakePos: new THREE.Vector3(),
        wakeVel: new THREE.Vector3(),
    });

    // Shared 16-station CPU-smoothed spine uniform arrays referenced by both Core (-88) and Mist (-87) passes
    const spineUniformArrays = useMemo(
        () => ({
            pos: Array.from({ length: SPINE_STATION_COUNT }, () => new THREE.Vector3(0, 8, -32)),
            right: Array.from({ length: SPINE_STATION_COUNT }, () => new THREE.Vector3(1, 0, 0)),
            up: Array.from({ length: SPINE_STATION_COUNT }, () => new THREE.Vector3(0, 1, 0)),
        }),
        [],
    );

    const initConfig = useMemo(() => {
        const env = envRef.current;
        const h0 = mixHash32(env.songHash);
        const initialForm = h0 % FORMATION_COUNT;

        const rng = makeSeededRng(h0 ^ 0x20261215);
        const order = Array.from({ length: FORMATION_COUNT }, (_, i) => i);
        shuffleCycleInPlace(order, rng, initialForm);

        const traj: TrajectoryParams = {
            mode: TRAJ_ENCIRCLE_ORBIT,
            originX: env.anchorPos.x,
            originY: env.anchorPos.y,
            originZ: env.anchorPos.z,
            startAz: -0.7,
            totalSweepRad: 400 * DEG2RAD,
            orbitRadius: 21.0,
            outerRadius: 62.0,
            dirSign: 1,
            elevBase: 4.5,
            elevAmp: 5.0,
            elevPhase: 0,
            fwdX: 0,
            fwdY: 0,
            fwdZ: 1,
            rightX: 1,
            rightY: 0,
            rightZ: 0,
            startDist: 62,
            endDist: 52,
            weaveAmpX: 6,
            weaveAmpY: 3,
            weavePhase: 0,
            lateralOffset: 34,
            verticalOffset: 9,
            totalArcLen: 220,
            lutArc: new Float32Array(ARC_LUT_SAMPLES),
        };

        const tmpA = new THREE.Vector3();
        const tmpB = new THREE.Vector3();
        // Start with an immediately awe-inspiring Encircle Orbit already entering the vista
        spawnNextTrajectory(traj, env.anchorPos, env.camPos, rng, tmpA, tmpB, TRAJ_ENCIRCLE_ORBIT);

        return {
            initialForm,
            songSeq: env.songSeq,
            rngSeed: (h0 ^ 0x9e3779b9) >>> 0,
            order,
            traj,
            initialHeadArc: Math.min(traj.totalArcLen * 0.24, 56.0),
        };
    }, [envRef]);

    const dynRef = useRef<ColossusDynamicState>({
        fromForm: initConfig.initialForm,
        toForm: initConfig.initialForm,
        isMorphing: false,
        slotReversed: false,
        morphElapsed: 0,
        morphProgress: 0,
        vortexSign: 1,

        liveSpineLength: FORMATION_SPINE_LENGTHS[initConfig.initialForm]!,
        headArcDist: initConfig.initialHeadArc,
        traj: initConfig.traj,
        bankSmooth: new Float32Array(RAW_SPINE_STATIONS),

        swimTime: 0,
        midTime: 0,
        sonarPhase: 0,
        wakeTickAcc: 0,
        prewarmCursor: 0,

        lastSongSeq: initConfig.songSeq,
        autoMorphTimer: 0,
        rngState: initConfig.rngSeed,
        cycleOrder: initConfig.order,
        cycleCursor: 0,

        bassSmooth: 0,
        midSmooth: 0,
        trebleSmooth: 0,
    });

    // Build shared 7,200-point Core geometry + zero-copy 1,800-point strided Mist geometry (same VBOs!)
    const { colossusGeom, mistGeom, posFromAttr, metaFromAttr, posToAttr, metaToAttr } = useMemo(() => {
        const initialBuffers = getOrBuildFormation(initConfig.initialForm);

        const posFromArr = new Float32Array(COLOSSUS_PARTICLE_COUNT * 3);
        const metaFromArr = new Float32Array(COLOSSUS_PARTICLE_COUNT * 4);
        const posToArr = new Float32Array(COLOSSUS_PARTICLE_COUNT * 3);
        const metaToArr = new Float32Array(COLOSSUS_PARTICLE_COUNT * 4);
        const seedArr = new Float32Array(COLOSSUS_PARTICLE_COUNT * 2);

        posFromArr.set(initialBuffers.pos);
        metaFromArr.set(initialBuffers.meta);
        posToArr.set(initialBuffers.pos);
        metaToArr.set(initialBuffers.meta);

        const denom = Math.max(1, COLOSSUS_PARTICLE_COUNT - 1);
        for (let outIdx = 0; outIdx < COLOSSUS_PARTICLE_COUNT; outIdx += 1) {
            const sortedRank =
                (outIdx % MIST_PARTICLE_COUNT) * MIST_STRIDE +
                Math.floor(outIdx / MIST_PARTICLE_COUNT);
            seedArr[outIdx * 2] = sortedRank / denom; // coherent head-to-tail index [0..1]
            seedArr[outIdx * 2 + 1] = seeded01(sortedRank, 7919); // deterministic per-particle random [0..1]
        }

        const pFrom = new THREE.BufferAttribute(posFromArr, 3);
        const mFrom = new THREE.BufferAttribute(metaFromArr, 4);
        const pTo = new THREE.BufferAttribute(posToArr, 3);
        const mTo = new THREE.BufferAttribute(metaToArr, 4);
        const sAttr = new THREE.BufferAttribute(seedArr, 2);

        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', pFrom);
        geom.setAttribute('aPosFrom', pFrom);
        geom.setAttribute('aMetaFrom', mFrom);
        geom.setAttribute('aPosTo', pTo);
        geom.setAttribute('aMetaTo', mTo);
        geom.setAttribute('aSeed', sAttr);

        // Zero-copy strided Mist geometry: shares exact same GPU VBOs, draws only stratum 0 (1,800 pts)
        const mGeom = new THREE.BufferGeometry();
        mGeom.setAttribute('position', pFrom);
        mGeom.setAttribute('aPosFrom', pFrom);
        mGeom.setAttribute('aMetaFrom', mFrom);
        mGeom.setAttribute('aPosTo', pTo);
        mGeom.setAttribute('aMetaTo', mTo);
        mGeom.setAttribute('aSeed', sAttr);
        mGeom.setDrawRange(0, MIST_PARTICLE_COUNT);

        return {
            colossusGeom: geom,
            mistGeom: mGeom,
            posFromAttr: pFrom,
            metaFromAttr: mFrom,
            posToAttr: pTo,
            metaToAttr: mTo,
        };
    }, [initConfig.initialForm]);

    const makeParticleUniforms = (isMistPass: boolean) => ({
        uTime: { value: 0 },
        uSwimTime: { value: 0 },
        uMidTime: { value: 0 },
        uSonarPhase: { value: 0 },
        uMorph: { value: 0 },
        uMorphReverse: { value: 0 },
        uFormFrom: { value: initConfig.initialForm },
        uFormTo: { value: initConfig.initialForm },
        uVortexSign: { value: 1 },
        uVisibility: { value: 0 },
        uViewportHeight: { value: 1440 },
        uMistPass: { value: isMistPass ? 1.0 : 0.0 },
        uBass: { value: 0 },
        uMid: { value: 0 },
        uTreble: { value: 0 },
        uAnchor: { value: new THREE.Vector3() },

        uSpinePos: { value: spineUniformArrays.pos },
        uSpineRight: { value: spineUniformArrays.right },
        uSpineUp: { value: spineUniformArrays.up },

        uBioCyan: { value: new THREE.Color('#4ec8e6') },
        uBioViolet: { value: new THREE.Color('#8b72de') },
        uBioEmerald: { value: new THREE.Color('#38c4a6') },
        uBioAmber: { value: new THREE.Color('#e0945e') },
        uBioRose: { value: new THREE.Color('#d86888') },

        uThemePrimary: { value: new THREE.Color('#4ec8e6') },
        uThemeAccent: { value: new THREE.Color('#8b72de') },
        uThemeSecondary: { value: new THREE.Color('#38c4a6') },
    });

    // eslint-disable-next-line react-hooks/exhaustive-deps
    const coreUniforms = useMemo(() => makeParticleUniforms(false), [spineUniformArrays]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const mistUniforms = useMemo(() => makeParticleUniforms(true), [spineUniformArrays]);

    const coreMat = useMemo(
        () =>
            new THREE.ShaderMaterial({
                vertexShader: COLOSSUS_PARTICLE_VERT,
                fragmentShader: COLOSSUS_PARTICLE_FRAG,
                uniforms: coreUniforms,
                transparent: true,
                blending: THREE.NormalBlending,
                depthWrite: false,
                depthTest: true,
                toneMapped: false,
            }),
        [coreUniforms],
    );

    const mistMat = useMemo(
        () =>
            new THREE.ShaderMaterial({
                vertexShader: COLOSSUS_PARTICLE_VERT,
                fragmentShader: COLOSSUS_PARTICLE_FRAG,
                uniforms: mistUniforms,
                transparent: true,
                blending: THREE.AdditiveBlending,
                depthWrite: false,
                depthTest: true,
                toneMapped: false,
            }),
        [mistUniforms],
    );

    useEffect(() => {
        if (active) idleFiredRef.current = false;
    }, [active]);

    useEffect(
        () => () => {
            colossusGeom.dispose();
            mistGeom.dispose();
            coreMat.dispose();
            mistMat.dispose();
        },
        [colossusGeom, mistGeom, coreMat, mistMat],
    );

    // Priority -5: runs AFTER SpatialCloudCrystalEnvironment (-10) and BEFORE SpatialBiolumWake (0)
    useFrame(() => {
        const env = envRef.current;
        const weight = env.weights.pulseParticles;

        if (!active && weight < 0.003) {
            env.colossusRepel[0]!.w = 0;
            env.colossusRepel[1]!.w = 0;
            env.colossusRepel[2]!.w = 0;
            if (!idleFiredRef.current) {
                idleFiredRef.current = true;
                onIdle();
            }
            return;
        }

        const dyn = dynRef.current;
        const sc = scratchRef.current;
        const dt = env.rawDt;
        const step = env.timeStep;

        // Staggered background pre-warm (1 species/frame over first 7 frames, <0.4ms each) so morphs never hitch
        if (dyn.prewarmCursor < FORMATION_COUNT) {
            getOrBuildFormation(dyn.prewarmCursor);
            dyn.prewarmCursor += 1;
        }

        const nextDynRand01 = (): number => {
            dyn.rngState = (dyn.rngState + 0x6d2b79f5) >>> 0;
            let t = Math.imul(dyn.rngState ^ (dyn.rngState >>> 15), 1 | dyn.rngState);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };

        const triggerVortexMorph = (targetForm: number): void => {
            if (dyn.isMorphing && dyn.morphProgress >= 0.45) {
                // Current destination slot on GPU becomes source in-place — zero extra copy or upload!
                dyn.slotReversed = !dyn.slotReversed;
                dyn.fromForm = dyn.toForm;
                dyn.morphElapsed = 0;
                dyn.morphProgress = 0;
            } else if (dyn.isMorphing) {
                dyn.morphElapsed = Math.min(dyn.morphElapsed, COLOSSUS_TUNING.morphDurationSec * 0.14);
                dyn.morphProgress = dyn.morphElapsed / COLOSSUS_TUNING.morphDurationSec;
            } else {
                dyn.morphElapsed = 0;
                dyn.morphProgress = 0;
            }

            const targetBuf = getOrBuildFormation(targetForm);
            const dstPosAttr = dyn.slotReversed ? posFromAttr : posToAttr;
            const dstMetaAttr = dyn.slotReversed ? metaFromAttr : metaToAttr;
            (dstPosAttr.array as Float32Array).set(targetBuf.pos);
            (dstMetaAttr.array as Float32Array).set(targetBuf.meta);
            dstPosAttr.needsUpdate = true;
            dstMetaAttr.needsUpdate = true;

            dyn.toForm = targetForm;
            dyn.isMorphing = true;
            dyn.vortexSign = dyn.vortexSign > 0 ? -1 : 1;
        };

        const currentActiveForm = dyn.isMorphing ? dyn.toForm : dyn.fromForm;

        // Trigger 1: Song Switch via env.songSeq
        if (env.songSeq !== dyn.lastSongSeq) {
            dyn.lastSongSeq = env.songSeq;
            dyn.autoMorphTimer = 0;

            const h = mixHash32(env.songHash);
            let nextForm = h % FORMATION_COUNT;
            if (nextForm === currentActiveForm) {
                nextForm =
                    (nextForm + 1 + (mixHash32(h ^ 0x85ebca6b) % (FORMATION_COUNT - 1))) %
                    FORMATION_COUNT;
            }
            triggerVortexMorph(nextForm);
        } else if (!env.isFrozen) {
            // Trigger 2: Timed Evolution every 54s through shuffled 7-species cycle
            dyn.autoMorphTimer += step > 0 ? step : dt;
            if (dyn.autoMorphTimer >= COLOSSUS_TUNING.timedEvolutionSec) {
                dyn.autoMorphTimer = 0;
                if (dyn.cycleCursor >= FORMATION_COUNT) {
                    shuffleCycleInPlace(dyn.cycleOrder, nextDynRand01, currentActiveForm);
                    dyn.cycleCursor = 0;
                }
                let nextForm = dyn.cycleOrder[dyn.cycleCursor]!;
                dyn.cycleCursor += 1;
                if (nextForm === currentActiveForm) {
                    nextForm = (currentActiveForm + 1) % FORMATION_COUNT;
                }
                triggerVortexMorph(nextForm);
            }
        }

        // Advance active 7.5s vortex reorganization morph
        if (dyn.isMorphing) {
            const morphDt = env.staticMode ? 0 : env.paused ? dt * 0.45 : dt;
            dyn.morphElapsed += morphDt;
            dyn.morphProgress = clamp(dyn.morphElapsed / COLOSSUS_TUNING.morphDurationSec, 0, 1);

            if (dyn.morphProgress >= 1.0) {
                // Flip ping-pong slot in-place: zero CPU array copy & zero GPU VBO upload at morph completion!
                dyn.slotReversed = !dyn.slotReversed;
                dyn.fromForm = dyn.toForm;
                dyn.isMorphing = false;
                dyn.morphElapsed = 0;
                dyn.morphProgress = 0;
            }
        }

        // Smoothly damp audio energy for monumental abyssal kinematics
        const aud = env.audio;
        const bassTarget = env.isFrozen
            ? 0
            : Math.min(1.15, aud.bassSustained * 0.85 + aud.bassTransient * 0.45);
        const midTarget = env.isFrozen
            ? 0
            : Math.min(1.0, aud.midSustained * 0.8 + aud.midTransient * 0.3);
        const trebleTarget = env.isFrozen ? 0 : Math.min(0.85, aud.trebleSustained * 0.75);

        dyn.bassSmooth = THREE.MathUtils.damp(dyn.bassSmooth, bassTarget, 2.6, dt);
        dyn.midSmooth = THREE.MathUtils.damp(dyn.midSmooth, midTarget, 2.0, dt);
        dyn.trebleSmooth = THREE.MathUtils.damp(dyn.trebleSmooth, trebleTarget, 1.8, dt);

        // Advance monotonic biological phase integrals (audio beats smoothly accelerate without phase jump)
        if (step > 0) {
            dyn.swimTime += step * (1.0 + 0.20 * dyn.bassSmooth);
            dyn.midTime += step * (1.0 + 0.35 * dyn.midSmooth);
            dyn.sonarPhase = (dyn.sonarPhase + step * (0.36 + 0.22 * dyn.bassSmooth)) % 1.0;
        }

        // Smoothly blend live spine length & swimming speed across morphs
        const morphEase = dyn.isMorphing ? smootherstep01(dyn.morphProgress) : 0;
        const fromLen = FORMATION_SPINE_LENGTHS[dyn.fromForm]!;
        const toLen = FORMATION_SPINE_LENGTHS[dyn.toForm]!;
        dyn.liveSpineLength = dyn.isMorphing ? lerp(fromLen, toLen, morphEase) : fromLen;

        const baseSpeed = dyn.isMorphing
            ? lerp(FORMATION_BASE_SPEEDS[dyn.fromForm]!, FORMATION_BASE_SPEEDS[dyn.toForm]!, morphEase)
            : FORMATION_BASE_SPEEDS[dyn.fromForm]!;
        const liveSpeed = clamp(baseSpeed * (1.0 + 0.22 * dyn.bassSmooth), 3.4, 5.4);

        // Advance leviathan head along active 3D trajectory path
        dyn.headArcDist += liveSpeed * step;

        const passEndArc = dyn.traj.totalArcLen + dyn.liveSpineLength + 8.0;
        if (dyn.headArcDist > passEndArc) {
            spawnNextTrajectory(
                dyn.traj,
                env.anchorPos,
                env.camPos,
                nextDynRand01,
                sc.pAhead,
                sc.pBehind,
            );
            dyn.headArcDist = 0.0;
            dyn.bankSmooth.fill(0);
        }

        // Pass entry/exit smooth visibility envelope
        const passFadeIn = smoothstepJS(0.0, 14.0, dyn.headArcDist);
        const passFadeOut = 1.0 - smoothstepJS(passEndArc - 18.0, passEndArc, dyn.headArcDist);
        const visibility = weight * env.calmScale * passFadeIn * passFadeOut;
        const isVisible = visibility > 0.002;

        if (groupRef.current) {
            groupRef.current.visible = isVisible;
        }

        if (!isVisible) {
            coreUniforms.uVisibility.value = 0;
            mistUniforms.uVisibility.value = 0;
            env.colossusRepel[0]!.w = 0;
            env.colossusRepel[1]!.w = 0;
            env.colossusRepel[2]!.w = 0;
            return;
        }

        // Sample 12 master spine stations with analytical u-space tangents (zero LUT slope corners)
        const rPos = sc.rawPos;
        const rRight = sc.rawRight;
        const rUp = sc.rawUp;
        const segLen = dyn.liveSpineLength / (RAW_SPINE_STATIONS - 1);

        for (let k = 0; k < RAW_SPINE_STATIONS; k += 1) {
            const dK = dyn.headArcDist - k * segLen;
            evalTrajectoryPosAndTangent(dyn.traj, dK, rPos[k]!, sc.tanArr[k]!, sc.pAhead, sc.pBehind);
        }

        // Publish live head/torso/tail repulsion spheres for fish-school parting
        env.colossusRepel[0]!.set(rPos[1]!.x, rPos[1]!.y, rPos[1]!.z, 13.5 * visibility);
        env.colossusRepel[1]!.set(rPos[5]!.x, rPos[5]!.y, rPos[5]!.z, 12.5 * visibility);
        env.colossusRepel[2]!.set(rPos[9]!.x, rPos[9]!.y, rPos[9]!.z, 10.5 * visibility);

        // Parallel Transport orthonormal frames (R_k, U_k) with gentle upright stabilization
        for (let k = 0; k < RAW_SPINE_STATIONS; k += 1) {
            const tK = sc.tanArr[k]!;
            const rK = rRight[k]!;
            const uK = rUp[k]!;

            // Upright horizon right vector: T x worldUp
            sc.hintRight.crossVectors(tK, sc.worldUp);
            if (sc.hintRight.lengthSq() < 1e-5) {
                sc.hintRight.set(1, 0, 0);
            } else {
                sc.hintRight.normalize();
            }

            if (k === 0) {
                rK.copy(sc.hintRight);
            } else {
                // Parallel transport previous right vector onto plane perpendicular to tK
                rK.copy(rRight[k - 1]!);
                rK.addScaledVector(tK, -rK.dot(tK));
                // Subtle horizon alignment prevents cumulative twist over 480° helices
                rK.addScaledVector(sc.hintRight, 0.14);
                if (rK.lengthSq() < 1e-6) {
                    rK.copy(sc.hintRight);
                } else {
                    rK.normalize();
                }
            }
            // Right-handed dorsal up: R x T
            uK.crossVectors(rK, tK).normalize();
        }

        // Apply temporally damped hydrodynamic banking roll proportional to local horizontal turn curvature
        for (let k = 0; k < RAW_SPINE_STATIONS; k += 1) {
            const tAhead = sc.tanArr[Math.max(0, k - 1)]!;
            const tBehind = sc.tanArr[Math.min(RAW_SPINE_STATIONS - 1, k + 1)]!;
            const spanStations = k === 0 || k === RAW_SPINE_STATIONS - 1 ? 1 : 2;
            sc.curvVec.subVectors(tAhead, tBehind);
            const rK = rRight[k]!;
            const uK = rUp[k]!;
            const latCurv = sc.curvVec.dot(rK) / Math.max(1.0, spanStations * segLen);
            const targetBank = clamp(latCurv * 6.2, -0.48, 0.48);
            const bankRad = THREE.MathUtils.damp(dyn.bankSmooth[k]!, targetBank, 4.5, dt);
            dyn.bankSmooth[k] = bankRad;

            const cb = Math.cos(bankRad);
            const sb = Math.sin(bankRad);
            sc.bankR.copy(rK).multiplyScalar(cb).addScaledVector(uK, -sb);
            sc.bankU.copy(rK).multiplyScalar(sb).addScaledVector(uK, cb);
            rK.copy(sc.bankR);
            uK.copy(sc.bankU);
        }

        // Resample 12 raw stations -> 16 pre-smoothed Catmull-Rom orthonormal Constant-RAM uniform stations
        const uPos = spineUniformArrays.pos;
        const uRight = spineUniformArrays.right;
        const uUp = spineUniformArrays.up;
        const rawMax = RAW_SPINE_STATIONS - 1;
        for (let i = 0; i < SPINE_STATION_COUNT; i += 1) {
            const f = (i / (SPINE_STATION_COUNT - 1)) * rawMax;
            const i0 = Math.min(rawMax, Math.floor(f));
            const i1 = Math.min(rawMax, i0 + 1);
            const im1 = Math.max(0, i0 - 1);
            const ip2 = Math.min(rawMax, i1 + 1);
            const lt = f - i0;
            const lt2 = lt * lt;
            const lt3 = lt2 * lt;

            const p0 = rPos[im1]!;
            const p1 = rPos[i0]!;
            const p2 = rPos[i1]!;
            const p3 = rPos[ip2]!;
            uPos[i]!.set(
                0.5 * (2 * p1.x + (-p0.x + p2.x) * lt + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * lt2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * lt3),
                0.5 * (2 * p1.y + (-p0.y + p2.y) * lt + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * lt2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * lt3),
                0.5 * (2 * p1.z + (-p0.z + p2.z) * lt + (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * lt2 + (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * lt3),
            );

            const outR = uRight[i]!.lerpVectors(rRight[i0]!, rRight[i1]!, lt);
            if (outR.lengthSq() < 1e-8) outR.set(1, 0, 0);
            else outR.normalize();

            const outU = uUp[i]!.lerpVectors(rUp[i0]!, rUp[i1]!, lt);
            outU.addScaledVector(outR, -outU.dot(outR));
            if (outU.lengthSq() < 1e-8) outU.set(0, 1, 0);
            else outU.normalize();
        }

        // Sync shared particle uniforms across Core (-88) & Mist (-87) passes
        const syncPass = (u: typeof coreUniforms): void => {
            u.uTime.value = env.uTime;
            u.uSwimTime.value = dyn.swimTime;
            u.uMidTime.value = dyn.midTime;
            u.uSonarPhase.value = dyn.sonarPhase;
            u.uMorph.value = dyn.isMorphing ? dyn.morphProgress : 0;
            u.uMorphReverse.value = dyn.slotReversed ? 1.0 : 0.0;
            u.uFormFrom.value = dyn.fromForm;
            u.uFormTo.value = dyn.toForm;
            u.uVortexSign.value = dyn.vortexSign;
            u.uVisibility.value = visibility;
            u.uViewportHeight.value = env.viewportHeight;
            u.uBass.value = dyn.bassSmooth;
            u.uMid.value = dyn.midSmooth;
            u.uTreble.value = dyn.trebleSmooth;
            u.uAnchor.value.copy(env.anchorPos);
            u.uThemePrimary.value.copy(env.vibrantColors.primary);
            u.uThemeAccent.value.copy(env.vibrantColors.accent);
            u.uThemeSecondary.value.copy(env.vibrantColors.secondary);
        };
        syncPass(coreUniforms);
        syncPass(mistUniforms);

        // Frame-rate-independent 30Hz wake socket emission into env.wakeBus (avoids 90Hz VBO churn on standalone PICO)
        dyn.wakeTickAcc += step * 30.0;
        if (visibility > 0.05 && !env.isFrozen && dyn.wakeTickAcc >= 1.0) {
            const ticks = Math.min(2, Math.floor(dyn.wakeTickAcc));
            dyn.wakeTickAcc -= Math.floor(dyn.wakeTickAcc);
            const activeSpecies = dyn.isMorphing && dyn.morphProgress > 0.5 ? dyn.toForm : dyn.fromForm;
            const bassBoost = dyn.bassSmooth > 0.45 ? 1 : 0;

            // Species-tuned wing span, wing station, dorsal offset, and bioluminescent color roles
            let wingSpan = 5.5;
            let wingStation = 4;
            let wingY = 0.0;
            let primaryRole = 0.1;
            let secondaryRole = 2.1;
            let accentRole = 3.15;

            if (activeSpecies === 0) {
                // ghost-leviathan
                wingSpan = 6.2;
                wingStation = 3;
                primaryRole = 0.08;
                secondaryRole = 1.15;
                accentRole = 2.08;
            } else if (activeSpecies === 1) {
                // ghost-manta (48m wingspan!)
                wingSpan = 22.5;
                wingStation = 4;
                primaryRole = 0.12;
                secondaryRole = 2.15;
                accentRole = 1.1;
            } else if (activeSpecies === 2) {
                // humpback-whale
                wingSpan = 13.8;
                wingStation = 4;
                wingY = -2.2;
                primaryRole = 0.18;
                secondaryRole = 2.05;
                accentRole = 3.45;
            } else if (activeSpecies === 3) {
                // abyssal-kraken
                wingSpan = 6.8;
                wingStation = 2;
                primaryRole = 1.18;
                secondaryRole = 0.2;
                accentRole = 3.25;
            } else if (activeSpecies === 4) {
                // emperor-jelly
                wingSpan = 10.8;
                wingStation = 3;
                primaryRole = 2.12;
                secondaryRole = 1.25;
                accentRole = 3.4;
            } else if (activeSpecies === 5) {
                // colossal-nautilus (wake emitted from lower aperture collar & hyponome jet)
                wingSpan = 2.1;
                wingStation = 4;
                wingY = -3.8;
                primaryRole = 0.15;
                secondaryRole = 3.1;
                accentRole = 2.15;
            } else {
                // sea-dragon
                wingSpan = 12.2;
                wingStation = 3;
                wingY = -1.8;
                primaryRole = 2.1;
                secondaryRole = 3.25;
                accentRole = 3.6;
            }

            // Socket 1: Tail tip / caudal fluke / tentacle club at raw station 11
            const tailP = rPos[11]!;
            const tailT = sc.tanArr[11]!;
            const tailR = rRight[11]!;
            const tailSweep = Math.sin(dyn.swimTime * 2.5) * 1.15;
            sc.wakeVel
                .copy(tailT)
                .multiplyScalar(-liveSpeed * 0.42)
                .addScaledVector(tailR, tailSweep);
            pushSpatialWakeEmitter(
                env,
                tailP.x,
                tailP.y,
                tailP.z,
                sc.wakeVel.x,
                sc.wakeVel.y,
                sc.wakeVel.z,
                1.65,
                primaryRole,
                1.4,
                (2 + bassBoost) * ticks,
            );

            // Socket 2: Right wing / pectoral fin tip at wingStation
            const wP = rPos[wingStation]!;
            const wR = rRight[wingStation]!;
            const wU = rUp[wingStation]!;
            const wT = sc.tanArr[wingStation]!;
            sc.wakePos.copy(wP).addScaledVector(wR, wingSpan).addScaledVector(wU, wingY);
            sc.wakeVel
                .copy(wT)
                .multiplyScalar(-liveSpeed * 0.36)
                .addScaledVector(wR, 0.55)
                .addScaledVector(wU, -0.25);
            pushSpatialWakeEmitter(
                env,
                sc.wakePos.x,
                sc.wakePos.y,
                sc.wakePos.z,
                sc.wakeVel.x,
                sc.wakeVel.y,
                sc.wakeVel.z,
                1.35,
                secondaryRole,
                1.1,
                (1 + bassBoost) * ticks,
            );

            // Socket 3: Left wing / pectoral fin tip at wingStation
            sc.wakePos.copy(wP).addScaledVector(wR, -wingSpan).addScaledVector(wU, wingY);
            sc.wakeVel
                .copy(wT)
                .multiplyScalar(-liveSpeed * 0.36)
                .addScaledVector(wR, -0.55)
                .addScaledVector(wU, -0.25);
            pushSpatialWakeEmitter(
                env,
                sc.wakePos.x,
                sc.wakePos.y,
                sc.wakePos.z,
                sc.wakeVel.x,
                sc.wakeVel.y,
                sc.wakeVel.z,
                1.35,
                secondaryRole,
                1.1,
                (1 + bassBoost) * ticks,
            );

            // Socket 4: Dorsal / mantle / core slipstream wake at raw station 6
            const dP = rPos[6]!;
            const dU = rUp[6]!;
            const dT = sc.tanArr[6]!;
            sc.wakePos.copy(dP).addScaledVector(dU, 2.4);
            sc.wakeVel
                .copy(dT)
                .multiplyScalar(-liveSpeed * 0.30)
                .addScaledVector(dU, 0.45);
            pushSpatialWakeEmitter(
                env,
                sc.wakePos.x,
                sc.wakePos.y,
                sc.wakePos.z,
                sc.wakeVel.x,
                sc.wakeVel.y,
                sc.wakeVel.z,
                1.25,
                accentRole,
                1.5,
                ticks,
            );

            // Socket 5: Secondary trailing filament / ribbon-fin wake at raw station 9
            const fP = rPos[9]!;
            const fR = rRight[9]!;
            const fU = rUp[9]!;
            const fT = sc.tanArr[9]!;
            const altSide = Math.sin(dyn.swimTime * 1.9) >= 0 ? 1 : -1;
            sc.wakePos
                .copy(fP)
                .addScaledVector(fR, altSide * Math.min(wingSpan * 0.42, 4.5))
                .addScaledVector(fU, -0.6);
            sc.wakeVel
                .copy(fT)
                .multiplyScalar(-liveSpeed * 0.34)
                .addScaledVector(fR, altSide * 0.42);
            pushSpatialWakeEmitter(
                env,
                sc.wakePos.x,
                sc.wakePos.y,
                sc.wakePos.z,
                sc.wakeVel.x,
                sc.wakeVel.y,
                sc.wakeVel.z,
                1.15,
                primaryRole,
                1.2,
                ticks,
            );
        }
    }, -5);

    return (
        <group ref={groupRef} name="spatial-pulse-colossus">
            <points
                ref={corePointsRef}
                geometry={colossusGeom}
                material={coreMat}
                renderOrder={-88}
                frustumCulled={false}
            />
            <points
                ref={mistPointsRef}
                geometry={mistGeom}
                material={mistMat}
                renderOrder={-87}
                frustumCulled={false}
            />
        </group>
    );
};

/**
 * Lazy GPU mount/unmount wrapper for Tier 1 Colossal Deep-Sea Leviathans.
 * Allocates GPU geometry & shaders only while `pulse-particles` is active or fading out.
 */
export const SpatialPulseColossus: React.FC<SpatialLazyEnvLayerProps> = props => {
    const [mounted, setMounted] = useState(props.active);
    useEffect(() => {
        if (props.active) setMounted(true);
    }, [props.active]);
    if (!mounted && !props.active) return null;
    return <PulseColossusStage {...props} onIdle={() => setMounted(false)} />;
};
