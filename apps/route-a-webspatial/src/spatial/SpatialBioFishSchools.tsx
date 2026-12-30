import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import {
    GLSL_LYRIC_CORRIDOR_FN,
    SPATIAL_COLOSSUS_REPEL_SLOTS,
    SPATIAL_ENV_RIPPLE_COUNT,
    type SpatialLazyEnvLayerProps,
} from './spatialEnvTypes';

// src/spatial/SpatialBioFishSchools.tsx
// 「深海迷航」(Particle Subnautica) — 1 Draw Call GPU Instanced 3D Streamlined Micro-Fish Schools
// 1,600 fish across 13 schools and 4 deep-sea species (Lanternfish Ribbon, Peeper Bait-Ball,
// Glass Hatchetfish Flash Shoal, Curious Close-Escort Micro-Pod).
// Engineered for standalone PICO Space Pro (Dual-4K 90Hz Adreno TBDR, #000000 Micro-OLED):
// - Single InstancedBufferGeometry (12-vertex / 10-triangle 3D cross-hydrofoil + forked V-tail)
// - Zero per-frame buffer uploads, zero heap allocations in useFrame
// - Pure FMA fragment shader (zero textures, zero EFU length/pow/exp/sqrt)
// - Monotonic CPU swim/tail clocks (zero beat phase-jumps), Follow-the-Leader delayed orbits,
//   Leviathan parting via uColossusRepel[3], and 9-slot spherical audio wave-packet startle.

const SCHOOL_COUNT = 13;
const TOTAL_FISH_COUNT = 1600;
const TAU = Math.PI * 2;

interface SchoolSpec {
    species: 0 | 1 | 2 | 3;
    count: number;
    fishLenMin: number;
    fishLenMax: number;
    radX: number;
    radZ: number;
    elevY0: number;
    yAmp: number;
    delaySpan: number;
    speed: number;
    dirSign: 1 | -1;
    tubeR: number;
    flatY: number;
    phase0: number;
    tiltYaw: number;
    harmRatio: number;
    bandSel: 0 | 1 | 2;
    gain: number;
    breathAmp: number;
}

const seeded01 = (i: number, salt: number): number => {
    let x = Math.imul(i + 1, 374761393) ^ Math.imul(salt + 1, 668265263);
    x = (x ^ (x >>> 13)) * 1274126177;
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
};

/**
 * 13 schools across 4 species = 1,600 fish total:
 * - Species 0 (Lanternfish Ribbon Stream): 4 schools x 140 = 560
 * - Species 1 (Peeper Bait-Ball Pod): 3 schools (148 + 146 + 146) = 440
 * - Species 2 (Glass Hatchetfish Flash Shoal): 3 schools x 120 = 360
 * - Species 3 (Curious Close-Escort Micro-Pod): 3 schools x 80 = 240
 */
const SCHOOL_SPECS: readonly SchoolSpec[] = [
    // Species 0: Lanternfish Ribbon Stream (4 x 140 = 560)
    {
        species: 0, count: 140, fishLenMin: 0.34, fishLenMax: 0.48,
        radX: 16.5, radZ: 21.0, elevY0: 1.8, yAmp: 3.1,
        delaySpan: 7.8, speed: 1.95, dirSign: 1, tubeR: 1.15, flatY: 0.92,
        phase0: 0.35, tiltYaw: 0.25, harmRatio: 0.16, bandSel: 0, gain: 0.95, breathAmp: 0.08,
    },
    {
        species: 0, count: 140, fishLenMin: 0.34, fishLenMax: 0.48,
        radX: 24.0, radZ: 19.0, elevY0: -2.4, yAmp: 2.8,
        delaySpan: 8.9, speed: 1.78, dirSign: -1, tubeR: 1.32, flatY: 0.88,
        phase0: 2.15, tiltYaw: 1.40, harmRatio: 0.18, bandSel: 1, gain: 1.05, breathAmp: 0.08,
    },
    {
        species: 0, count: 140, fishLenMin: 0.34, fishLenMax: 0.48,
        radX: 31.5, radZ: 27.0, elevY0: 6.4, yAmp: 3.9,
        delaySpan: 9.8, speed: 2.15, dirSign: 1, tubeR: 1.42, flatY: 0.90,
        phase0: 3.95, tiltYaw: 2.55, harmRatio: 0.15, bandSel: 2, gain: 0.88, breathAmp: 0.07,
    },
    {
        species: 0, count: 140, fishLenMin: 0.34, fishLenMax: 0.48,
        radX: 21.0, radZ: 33.5, elevY0: -3.6, yAmp: 3.4,
        delaySpan: 8.4, speed: 1.65, dirSign: -1, tubeR: 1.08, flatY: 0.94,
        phase0: 5.20, tiltYaw: 4.10, harmRatio: 0.17, bandSel: 0, gain: 0.92, breathAmp: 0.08,
    },

    // Species 1: Peeper Bait-Ball Pod (148 + 146 + 146 = 440)
    {
        species: 1, count: 148, fishLenMin: 0.30, fishLenMax: 0.42,
        radX: 14.2, radZ: 17.5, elevY0: 0.8, yAmp: 2.4,
        delaySpan: 2.15, speed: 1.35, dirSign: 1, tubeR: 1.85, flatY: 0.95,
        phase0: 1.10, tiltYaw: 0.85, harmRatio: 0.19, bandSel: 0, gain: 1.18, breathAmp: 0.24,
    },
    {
        species: 1, count: 146, fishLenMin: 0.30, fishLenMax: 0.42,
        radX: 23.5, radZ: 20.5, elevY0: 5.2, yAmp: 3.2,
        delaySpan: 2.50, speed: 1.52, dirSign: -1, tubeR: 2.18, flatY: 0.92,
        phase0: 3.15, tiltYaw: 2.20, harmRatio: 0.21, bandSel: 1, gain: 1.12, breathAmp: 0.26,
    },
    {
        species: 1, count: 146, fishLenMin: 0.30, fishLenMax: 0.42,
        radX: 30.5, radZ: 26.0, elevY0: -2.6, yAmp: 2.9,
        delaySpan: 2.75, speed: 1.24, dirSign: 1, tubeR: 2.30, flatY: 0.96,
        phase0: 4.90, tiltYaw: 3.75, harmRatio: 0.18, bandSel: 2, gain: 1.08, breathAmp: 0.22,
    },

    // Species 2: Glass Hatchetfish Flash Shoal (3 x 120 = 360)
    {
        species: 2, count: 120, fishLenMin: 0.28, fishLenMax: 0.40,
        radX: 15.8, radZ: 22.5, elevY0: 3.6, yAmp: 3.6,
        delaySpan: 4.1, speed: 2.25, dirSign: -1, tubeR: 2.15, flatY: 0.30,
        phase0: 0.85, tiltYaw: 1.15, harmRatio: 0.32, bandSel: 2, gain: 1.22, breathAmp: 0.12,
    },
    {
        species: 2, count: 120, fishLenMin: 0.28, fishLenMax: 0.40,
        radX: 27.0, radZ: 22.0, elevY0: 8.8, yAmp: 4.2,
        delaySpan: 4.8, speed: 2.05, dirSign: 1, tubeR: 2.45, flatY: 0.28,
        phase0: 2.85, tiltYaw: 2.95, harmRatio: 0.34, bandSel: 1, gain: 1.15, breathAmp: 0.12,
    },
    {
        species: 2, count: 120, fishLenMin: 0.28, fishLenMax: 0.40,
        radX: 36.5, radZ: 29.0, elevY0: -1.4, yAmp: 3.5,
        delaySpan: 4.4, speed: 1.88, dirSign: -1, tubeR: 2.30, flatY: 0.32,
        phase0: 4.65, tiltYaw: 4.85, harmRatio: 0.30, bandSel: 0, gain: 1.05, breathAmp: 0.10,
    },

    // Species 3: Curious Close-Escort Micro-Pod (3 x 80 = 240)
    {
        species: 3, count: 80, fishLenMin: 0.18, fishLenMax: 0.26,
        radX: 4.8, radZ: 6.2, elevY0: 0.4, yAmp: 1.1,
        delaySpan: 2.8, speed: 1.12, dirSign: 1, tubeR: 0.82, flatY: 0.86,
        phase0: 1.65, tiltYaw: 0.55, harmRatio: 0.22, bandSel: 1, gain: 0.90, breathAmp: 0.14,
    },
    {
        species: 3, count: 80, fishLenMin: 0.18, fishLenMax: 0.26,
        radX: 7.4, radZ: 5.6, elevY0: 2.2, yAmp: 1.25,
        delaySpan: 3.3, speed: 1.28, dirSign: -1, tubeR: 0.98, flatY: 0.82,
        phase0: 3.70, tiltYaw: 2.45, harmRatio: 0.24, bandSel: 2, gain: 0.88, breathAmp: 0.14,
    },
    {
        species: 3, count: 80, fishLenMin: 0.18, fishLenMax: 0.26,
        radX: 8.4, radZ: 7.8, elevY0: -0.9, yAmp: 1.0,
        delaySpan: 3.0, speed: 1.02, dirSign: 1, tubeR: 1.10, flatY: 0.88,
        phase0: 5.55, tiltYaw: 4.35, harmRatio: 0.20, bandSel: 0, gain: 0.84, breathAmp: 0.15,
    },
];

// ============================================================================
// Shaders: 3D Streamlined Cross-Hydrofoil Fish + Banking Flash + EFU-Free Frag
// ============================================================================

const BIO_FISH_VERT = /* glsl */ `
#define SCHOOL_COUNT ${SCHOOL_COUNT}
#define RIPPLE_COUNT ${SPATIAL_ENV_RIPPLE_COUNT}
#define COLOSSUS_REPEL_SLOTS ${SPATIAL_COLOSSUS_REPEL_SLOTS}
#define TAU 6.2831853

// Per-vertex fish template: position = (lx, ly, u01 snout->tail)
attribute vec2 aFishUv;     // (u01, signedV in [-1..+1])
// Per-instance static attributes (0 per-frame uploads)
attribute vec4 aInstSchool; // (schoolIdx, rank01, fishLen, speciesId)
attribute vec4 aInstOffset; // (latX, latY, swimPhase0, indivSeed)

uniform float uTime;
uniform float uSwimClock;
uniform float uTailClock;
uniform float uWeight;
uniform float uCalmScale;
uniform vec3 uAnchor;
uniform vec4 uSchoolOrbitA[SCHOOL_COUNT]; // (radX, radZ, elevY0, omega)
uniform vec4 uSchoolOrbitB[SCHOOL_COUNT]; // (phase0, delaySpan, yAmp, harmRatio)
uniform vec4 uSchoolOrbitC[SCHOOL_COUNT]; // (tiltYaw, bandSel, gain, breathAmp)
uniform vec4 uColossusRepel[COLOSSUS_REPEL_SLOTS]; // (worldX, worldY, worldZ, radius)
uniform vec4 uPartRippleSrc[RIPPLE_COUNT];   // xyz: unitSphereDir, w: birthTime
uniform vec4 uPartRippleShape[RIPPLE_COUNT]; // x: strength, y: speed, z: width, w: wavenumber

varying vec2 vUv;
varying float vSpecies;
varying float vAlpha;
varying float vSilverFlash;
varying float vStartleFlash;
varying float vIndivSeed;

${GLSL_LYRIC_CORRIDOR_FN}

float evalParticlePacket(float r, float age, vec4 shape) {
    float dr = r - age * shape.y;
    float k = min(shape.w, 6.4);
    float packet = exp(-(dr * dr) / max(0.04, shape.z * shape.z)) * sin(dr * k);
    float env = smoothstep(0.0, 0.55, age) * (1.0 - smoothstep(2.7, 4.0, age)) * exp(-age * 0.45);
    return shape.x * packet * env * exp(-r * 0.34);
}

vec3 evalSchoolOrbit(vec4 oA, vec4 oB, vec4 oC, float t) {
    float radX = oA.x;
    float radZ = oA.y;
    float y0 = oA.z;
    float omega = oA.w;
    float th = oB.x + t * omega;
    float yAmp = oB.z;
    float h = oB.w;
    float tilt = oC.x;

    float rMod = 1.0 + h * sin(th * 2.0 + tilt) + h * 0.45 * cos(th * 3.0 - oB.x);
    float lx = cos(th) * radX * rMod + sin(th * 2.0 + tilt * 0.7) * radX * (h * 0.55);
    float lz = sin(th) * radZ * rMod - cos(th * 2.0 - tilt * 0.5) * radZ * (h * 0.45);
    float ly = y0 + yAmp * sin(th * 1.5 + tilt) + yAmp * 0.42 * cos(th * 2.5 - oB.x);

    float cy = cos(tilt);
    float sy = sin(tilt);
    return vec3(lx * cy - lz * sy, ly, lx * sy + lz * cy);
}

void cullVert() {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vUv = vec2(0.0);
    vSpecies = 0.0;
    vAlpha = 0.0;
    vSilverFlash = 0.0;
    vStartleFlash = 0.0;
    vIndivSeed = 0.0;
}

void main() {
    if (uWeight <= 0.003) {
        cullVert();
        return;
    }

    int sIdx = int(aInstSchool.x + 0.5);
    float rank01 = aInstSchool.y;
    float fishLen = aInstSchool.z;
    float species = aInstSchool.w;

    float latX = aInstOffset.x;
    float latY = aInstOffset.y;
    float swimPhase0 = aInstOffset.z;
    float indivSeed = aInstOffset.w;

    vec4 oA = uSchoolOrbitA[sIdx];
    vec4 oB = uSchoolOrbitB[sIdx];
    vec4 oC = uSchoolOrbitC[sIdx];

    // Follow-the-Leader delayed sampling along smooth 3D multi-harmonic Lissajous-current orbit
    float delaySpan = oB.y;
    float tFish = uSwimClock - rank01 * delaySpan + 0.15 * sin(uSwimClock * 0.85 + indivSeed * TAU);

    float dt = 0.22;
    vec3 pPrev = evalSchoolOrbit(oA, oB, oC, tFish - dt);
    vec3 pCurr = evalSchoolOrbit(oA, oB, oC, tFish);
    vec3 pNext = evalSchoolOrbit(oA, oB, oC, tFish + dt);

    vec3 vel = pNext - pPrev;
    float velLen = length(vel);
    vec3 fwd = velLen > 1e-4 ? (vel / velLen) : vec3(1.0, 0.0, 0.0);
    vec3 curv = pNext - 2.0 * pCurr + pPrev;

    vec3 upRef = abs(fwd.y) > 0.92 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 right0 = normalize(cross(fwd, upRef));
    vec3 up0 = cross(right0, fwd);

    float bankAngle = clamp(dot(curv, right0) * 32.0, -0.82, 0.82);
    float cb = cos(bankAngle);
    float sb = sin(bankAngle);
    vec3 fRight = right0 * cb + up0 * sb;
    vec3 fUp = -right0 * sb + up0 * cb;

    // Evaluate 9-slot spherical audio wave-packet startle at school position
    vec3 waveDir = normalize(pCurr + vec3(0.0, 1e-5, 0.0));
    float audioSwell = 0.0;
    for (int i = 0; i < RIPPLE_COUNT; i += 1) {
        vec4 src = uPartRippleSrc[i];
        vec4 shp = uPartRippleShape[i];
        float age = uTime - src.w;
        if (shp.x <= 0.001 || age < 0.0 || age > 4.6) continue;
        float bandSel = floor(float(i) / 3.0);
        float bw = abs(bandSel - oC.y) < 0.5 ? 1.0 : 0.34;
        audioSwell += evalParticlePacket(distance(waveDir, src.xyz) * 2.15, age, shp) * bw;
    }
    audioSwell *= oC.z;
    float startle = clamp(abs(audioSwell), 0.0, 1.35);

    // Cross-section placement (with bait-ball breathing inward/outward on music/startle)
    float breathWave = sin(uSwimClock * 1.15 + float(sIdx) * 1.37) * oC.w * 0.45;
    float tighten = 1.0 + breathWave - oC.w * 0.85 * smoothstep(0.08, 0.90, startle);
    float driftJit = 0.09 * sin(uSwimClock * 1.6 + swimPhase0);
    vec3 fishCenter = uAnchor + pCurr
                    + fRight * (latX * tighten + driftJit)
                    + fUp * (latY * tighten + 0.07 * cos(uSwimClock * 1.35 + swimPhase0));

    // Leviathan Parting (uColossusRepel[3]): smooth outward displacement, heading steer & tail boost
    vec3 repelPush = vec3(0.0);
    float parting = 0.0;
    for (int i = 0; i < COLOSSUS_REPEL_SLOTS; i += 1) {
        vec4 rep = uColossusRepel[i];
        if (rep.w <= 0.05) continue;
        vec3 diff = fishCenter - rep.xyz;
        float dist = length(diff);
        if (dist < rep.w && dist > 1e-4) {
            float tRep = 1.0 - dist / rep.w;
            float smoothRep = tRep * tRep * (3.0 - 2.0 * tRep);
            repelPush += (diff / dist) * (smoothRep * rep.w * 0.58);
            parting = max(parting, smoothRep);
        }
    }
    if (parting > 0.001) {
        fishCenter += repelPush;
        float pushLen = length(repelPush);
        if (pushLen > 1e-4) {
            fwd = normalize(fwd + (repelPush / pushLen) * (parting * 0.82));
            vec3 upR = abs(fwd.y) > 0.92 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
            right0 = normalize(cross(fwd, upR));
            up0 = cross(right0, fwd);
            fRight = right0 * cb + up0 * sb;
            fUp = -right0 * sb + up0 * cb;
        }
    }

    // Audio wave-packet startle forward dart
    fishCenter += fwd * (smoothstep(0.08, 0.95, startle) * 0.30 * fishLen);

    // Species body aspect shaping & continuous Carangiform spinal bending along u = position.z
    float lx = position.x;
    float ly = position.y;
    float u = position.z;

    if (species > 1.5 && species < 2.5) {
        // Species 2: Glass Hatchetfish — taller 1.32x diamond silhouette
        ly *= 1.32;
        lx *= 0.86;
    } else if (species > 0.5 && species < 1.5) {
        // Species 1: Peeper — rounder 1.15x profile
        ly *= 1.15;
        lx *= 1.12;
    }

    float tailAmp = (0.092 + 0.028 * indivSeed) * (1.0 + 0.52 * startle + 0.78 * parting);
    float spineBend = (u * u) * tailAmp * sin(uTailClock * (9.2 + 2.4 * indivSeed) - u * 4.5 + swimPhase0);

    vec3 worldPos = fishCenter
                  - fwd * (u * fishLen)
                  + fRight * ((lx + spineBend) * fishLen)
                  + fUp * (ly * fishLen);

    float corridor = evalLyricCorridorClearance(worldPos - uAnchor, 0.88);
    float camDist = distance(worldPos, cameraPosition);
    float nearFade = smoothstep(1.35, 2.45, camDist);
    float farFade = 1.0 - smoothstep(58.0, 82.0, camDist);
    float alpha = nearFade * farFade * corridor * uWeight * uCalmScale;

    if (alpha < 0.004) {
        cullVert();
        return;
    }

    // Synchronized banking silver-aqua flash wave when lateral flank catches view angle
    vec3 toCam = cameraPosition - fishCenter;
    float toCamLen = length(toCam);
    vec3 viewDir = toCamLen > 1e-4 ? (toCam / toCamLen) : vec3(0.0, 0.0, 1.0);
    float flankAlign = abs(dot(fRight, viewDir));
    float turnIntensity = smoothstep(0.10, 0.65, abs(bankAngle));
    float silverFlash = turnIntensity * flankAlign * flankAlign
                      * (species > 1.5 && species < 2.5 ? 1.25 : 0.78);

    vUv = aFishUv;
    vSpecies = species;
    vAlpha = alpha;
    vSilverFlash = silverFlash;
    vStartleFlash = smoothstep(0.08, 0.85, startle) * 0.65 + parting * 0.50;
    vIndivSeed = indivSeed;

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

// Pure FMA fragment shader: ZERO textures, ZERO EFU (no length, pow, exp, sqrt)
const BIO_FISH_FRAG = /* glsl */ `
precision highp float;

uniform vec3 uThemePrimary;
uniform vec3 uThemeAccent;
uniform vec3 uThemeSecondary;

varying vec2 vUv;
varying float vSpecies;
varying float vAlpha;
varying float vSilverFlash;
varying float vStartleFlash;
varying float vIndivSeed;

void main() {
    if (vAlpha <= 0.004) discard;

    float u = vUv.x;
    float v = vUv.y;
    float absV = abs(v);

    // Soft fin-edge alpha + translucent forked caudal tail
    float edgeFade = 1.0 - smoothstep(0.76, 1.02, absV);
    float tailSheer = mix(1.0, 0.58, smoothstep(0.70, 0.98, u));
    float snoutSoft = smoothstep(0.0, 0.05, u);

    // Glowing golden-cyan Peeper / Lantern eye around (0.16, 0.14) — pure FMA squared distance
    float isPeeper = step(0.5, vSpecies) * step(vSpecies, 1.5);
    float eu = (u - 0.16) * mix(14.0, 10.2, isPeeper);
    float ev = (v - 0.14) * mix(4.2, 3.0, isPeeper);
    float eyeT = max(0.0, 1.0 - (eu * eu + ev * ev));
    float eyeGlow = eyeT * eyeT;

    // Ventral photophore pearl chain (v < -0.26 && u in 0.22..0.70)
    float bellyMask = smoothstep(-0.22, -0.32, v) * (1.0 - smoothstep(-0.88, -0.98, v))
                    * smoothstep(0.20, 0.25, u) * (1.0 - smoothstep(0.67, 0.72, u));
    float pWave = 0.5 + 0.5 * sin(u * 40.0 + vIndivSeed * 6.2831853);
    float pWave2 = pWave * pWave;
    float photophores = bellyMask * pWave2 * pWave2;

    // Lateral line subtle bioluminescent stripe (near v == 0)
    float latT = max(0.0, 1.0 - absV * 3.8);
    float lateralStripe = latT * latT * smoothstep(0.14, 0.28, u) * (1.0 - smoothstep(0.72, 0.92, u));

    // Species bioluminescent palettes blended 20% with theme colors
    vec3 bodyCol;
    vec3 stripeCol;
    vec3 eyeCol;
    float baseOpacity = 0.84;

    if (vSpecies < 0.5) {
        // Species 0: Lanternfish Ribbon Stream — deep sapphire-cyan + turquoise photophores
        vec3 basePal = mix(vec3(0.12, 0.54, 0.82), vec3(0.18, 0.76, 0.88), 1.0 - u);
        bodyCol = mix(basePal, uThemeAccent, 0.20);
        stripeCol = vec3(0.32, 0.90, 0.94);
        eyeCol = vec3(0.92, 0.86, 0.46);
    } else if (vSpecies < 1.5) {
        // Species 1: Peeper Bait-Ball Pod — oceanic teal-indigo + iconic golden Peeper eye
        vec3 basePal = mix(vec3(0.16, 0.68, 0.80), vec3(0.24, 0.48, 0.86), u);
        bodyCol = mix(basePal, uThemePrimary, 0.20);
        stripeCol = vec3(0.38, 0.90, 0.84);
        eyeCol = vec3(0.96, 0.82, 0.34);
    } else if (vSpecies < 2.5) {
        // Species 2: Glass Hatchetfish Flash Shoal — translucent silver-aqua
        vec3 basePal = mix(vec3(0.42, 0.78, 0.88), vec3(0.54, 0.68, 0.92), u);
        bodyCol = mix(basePal, uThemeSecondary, 0.20);
        stripeCol = vec3(0.68, 0.92, 0.98);
        eyeCol = vec3(0.72, 0.94, 0.96);
        baseOpacity = 0.66;
    } else {
        // Species 3: Curious Close-Escort Micro-Pod — emerald-aqua bioluminescence
        vec3 basePal = mix(vec3(0.20, 0.80, 0.74), vec3(0.28, 0.64, 0.88), u);
        bodyCol = mix(basePal, uThemeAccent, 0.20);
        stripeCol = vec3(0.46, 0.94, 0.86);
        eyeCol = vec3(0.94, 0.84, 0.48);
        baseOpacity = 0.78;
    }

    // Dorsal shading (slightly deeper on back, luminous along belly/lateral line)
    float dorsalShade = 0.84 + 0.16 * (1.0 - smoothstep(0.0, 0.85, v));
    vec3 col = bodyCol * dorsalShade;
    col = mix(col, stripeCol, lateralStripe * 0.42);
    col += vec3(0.48, 0.92, 0.98) * (photophores * 0.46);
    col = mix(col, eyeCol, eyeGlow * 0.88);

    // Synchronized banking silver-aqua flash + audio/parting bioluminescent flash
    col += vec3(0.60, 0.90, 0.96) * (vSilverFlash * 0.48);
    col *= (1.0 + vStartleFlash * 0.32);

    float alpha = vAlpha * baseOpacity * tailSheer * (0.35 + 0.65 * edgeFade) * (0.45 + 0.55 * snoutSoft);
    alpha = min(0.92, alpha + eyeGlow * 0.22 + vSilverFlash * 0.18 + photophores * 0.14);
    if (alpha < 0.008) discard;

    gl_FragColor = vec4(col, alpha);
    #include <colorspace_fragment>
    gl_FragColor.rgb = min(gl_FragColor.rgb, vec3(0.72));
}
`;

// ============================================================================
// Geometry Builder: 12-Vertex / 10-Triangle 3D Cross-Hydrofoil + 1,600 Instances
// ============================================================================

const buildBioFishSchoolsGeometry = (): THREE.InstancedBufferGeometry => {
    // 12-vertex 3D cross-hydrofoil + forked V-tail template: (lx, ly, u01)
    const templatePos = new Float32Array([
        0.0, 0.0, 0.0,         // 0: snout
        0.0, +0.155, 0.20,     // 1: anterior dorsal
        0.0, -0.145, 0.20,     // 2: anterior ventral
        0.0, +0.215, 0.44,     // 3: mid dorsal crest
        0.0, -0.155, 0.46,     // 4: mid ventral keel
        0.0, 0.0, 0.74,        // 5: caudal peduncle
        0.0, +0.210, 1.00,     // 6: upper forked tail tip
        0.0, -0.200, 1.00,     // 7: lower forked tail tip
        0.0, 0.0, 0.87,        // 8: tail fork notch
        +0.135, -0.015, 0.28,  // 9: right pectoral hydrofoil
        -0.135, -0.015, 0.28,  // 10: left pectoral hydrofoil
        0.0, +0.045, 0.30,     // 11: dorsal spine ridge
    ]);

    const templateUv = new Float32Array([
        0.00, 0.0,    // 0
        0.20, +0.85,  // 1
        0.20, -0.85,  // 2
        0.44, +1.0,   // 3
        0.46, -1.0,   // 4
        0.74, 0.0,    // 5
        1.00, +1.0,   // 6
        1.00, -1.0,   // 7
        0.87, 0.0,    // 8
        0.28, +0.30,  // 9
        0.28, -0.30,  // 10
        0.30, +0.25,  // 11
    ]);

    // 10 triangles (30 indices)
    const indices = new Uint16Array([
        0, 1, 2,
        1, 3, 2,
        2, 3, 4,
        3, 5, 4,
        5, 6, 8,
        5, 8, 7,
        0, 9, 11,
        9, 5, 11,
        0, 11, 10,
        11, 5, 10,
    ]);

    const instSchool = new Float32Array(TOTAL_FISH_COUNT * 4);
    const instOffset = new Float32Array(TOTAL_FISH_COUNT * 4);

    let ptr = 0;
    for (let si = 0; si < SCHOOL_SPECS.length; si += 1) {
        const spec = SCHOOL_SPECS[si]!;
        const salt = 4100 + si * 131;

        for (let fi = 0; fi < spec.count; fi += 1) {
            const rRank = seeded01(fi, salt + 1);
            const rLen = seeded01(fi, salt + 2);
            const rRad = seeded01(fi, salt + 3);
            const rAng = seeded01(fi, salt + 4);
            const rPhase = seeded01(fi, salt + 5);
            const rSeed = seeded01(fi, salt + 6);

            // Smooth rank distribution along the ribbon/pod with subtle organic jitter
            const rank01 = Math.min(1, Math.max(0, (fi + rRank * 0.85) / spec.count));
            const fishLen = spec.fishLenMin + rLen * (spec.fishLenMax - spec.fishLenMin);

            // Cross-section distribution:
            // - Taper slightly at front/back of ribbon/pod for natural teardrop school silhouette
            const taper = 0.55 + 0.45 * Math.sin(rank01 * Math.PI);
            let latX: number;
            let latY: number;
            if (spec.species === 2) {
                // Glass Hatchetfish echelon sheet cross-section: wide latX, flatter latY
                latX = (rRad * 2.0 - 1.0) * spec.tubeR * taper;
                latY = (rAng * 2.0 - 1.0) * spec.tubeR * spec.flatY * taper;
            } else {
                const rad = Math.sqrt(rRad) * spec.tubeR * taper;
                const ang = rAng * TAU;
                latX = Math.cos(ang) * rad;
                latY = Math.sin(ang) * rad * spec.flatY;
            }

            const i4 = ptr * 4;
            instSchool[i4] = si;
            instSchool[i4 + 1] = rank01;
            instSchool[i4 + 2] = fishLen;
            instSchool[i4 + 3] = spec.species;

            instOffset[i4] = latX;
            instOffset[i4 + 1] = latY;
            instOffset[i4 + 2] = rPhase * TAU;
            instOffset[i4 + 3] = rSeed;
            ptr += 1;
        }
    }

    const geom = new THREE.InstancedBufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(templatePos, 3));
    geom.setAttribute('aFishUv', new THREE.BufferAttribute(templateUv, 2));
    geom.setIndex(new THREE.BufferAttribute(indices, 1));
    geom.setAttribute('aInstSchool', new THREE.InstancedBufferAttribute(instSchool, 4));
    geom.setAttribute('aInstOffset', new THREE.InstancedBufferAttribute(instOffset, 4));
    geom.instanceCount = ptr;
    return geom;
};

const makeSchoolOrbitUniforms = () => {
    const orbitA: THREE.Vector4[] = [];
    const orbitB: THREE.Vector4[] = [];
    const orbitC: THREE.Vector4[] = [];

    for (let i = 0; i < SCHOOL_SPECS.length; i += 1) {
        const s = SCHOOL_SPECS[i]!;
        const meanR = 0.5 * (s.radX + s.radZ);
        const omega = s.dirSign * (s.speed / Math.max(meanR, 2.0));
        orbitA.push(new THREE.Vector4(s.radX, s.radZ, s.elevY0, omega));
        orbitB.push(new THREE.Vector4(s.phase0, s.delaySpan, s.yAmp, s.harmRatio));
        orbitC.push(new THREE.Vector4(s.tiltYaw, s.bandSel, s.gain, s.breathAmp));
    }

    return { orbitA, orbitB, orbitC };
};

// ============================================================================
// Stage & Lazy Mount Wrapper
// ============================================================================

const BioFishSchoolsStage: React.FC<SpatialLazyEnvLayerProps & { onIdle: () => void }> = ({
    active,
    envRef,
    onIdle,
}) => {
    const meshRef = useRef<THREE.Mesh>(null);
    const idleFiredRef = useRef(false);

    // Monotonic CPU clocks (zero beat phase-jumps)
    const clockRef = useRef({
        swimClock: 0,
        tailClock: 0,
        swimRate: 1.0,
        tailRate: 1.0,
    });

    const fishGeom = useMemo(() => buildBioFishSchoolsGeometry(), []);
    const orbitArrays = useMemo(() => makeSchoolOrbitUniforms(), []);

    const colossusRepelUniform = useMemo(
        () =>
            Array.from(
                { length: SPATIAL_COLOSSUS_REPEL_SLOTS },
                () => new THREE.Vector4(0, 0, -999, 0),
            ),
        [],
    );
    const rippleSrcUniform = useMemo(
        () =>
            Array.from(
                { length: SPATIAL_ENV_RIPPLE_COUNT },
                () => new THREE.Vector4(0, 0, 1, -100),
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

    const uniforms = useMemo(
        () => ({
            uTime: { value: 0 },
            uSwimClock: { value: 0 },
            uTailClock: { value: 0 },
            uWeight: { value: 0 },
            uCalmScale: { value: 1 },
            uAnchor: { value: new THREE.Vector3(0, 1.55, 0) },
            uThemePrimary: { value: new THREE.Color('#2d7c98') },
            uThemeAccent: { value: new THREE.Color('#2ea6a0') },
            uThemeSecondary: { value: new THREE.Color('#5a589c') },
            uSchoolOrbitA: { value: orbitArrays.orbitA },
            uSchoolOrbitB: { value: orbitArrays.orbitB },
            uSchoolOrbitC: { value: orbitArrays.orbitC },
            uColossusRepel: { value: colossusRepelUniform },
            uPartRippleSrc: { value: rippleSrcUniform },
            uPartRippleShape: { value: rippleShapeUniform },
        }),
        [orbitArrays, colossusRepelUniform, rippleSrcUniform, rippleShapeUniform],
    );

    const fishMat = useMemo(
        () =>
            new THREE.ShaderMaterial({
                vertexShader: BIO_FISH_VERT,
                fragmentShader: BIO_FISH_FRAG,
                uniforms,
                transparent: true,
                blending: THREE.NormalBlending,
                depthWrite: false,
                depthTest: true,
                side: THREE.DoubleSide,
                toneMapped: false,
            }),
        [uniforms],
    );

    useEffect(() => {
        if (active) idleFiredRef.current = false;
    }, [active]);

    useEffect(
        () => () => {
            fishGeom.dispose();
            fishMat.dispose();
        },
        [fishGeom, fishMat],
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
        const clk = clockRef.current;
        const aud = env.audio;

        const targetSwimRate = 1.0 + Math.min(0.45, aud.bassSustained * 0.28 + aud.midSustained * 0.20);
        const targetTailRate = 1.0 + Math.min(0.55, aud.bassSustained * 0.30 + aud.trebleSustained * 0.28);
        clk.swimRate = THREE.MathUtils.damp(clk.swimRate, targetSwimRate, 1.8, dt);
        clk.tailRate = THREE.MathUtils.damp(clk.tailRate, targetTailRate, 2.4, dt);

        if (env.timeStep > 0) {
            clk.swimClock += env.timeStep * clk.swimRate;
            clk.tailClock += env.timeStep * clk.tailRate;
        }

        for (let i = 0; i < SPATIAL_COLOSSUS_REPEL_SLOTS; i += 1) {
            colossusRepelUniform[i]!.copy(env.colossusRepel[i]!);
        }
        for (let i = 0; i < SPATIAL_ENV_RIPPLE_COUNT; i += 1) {
            rippleSrcUniform[i]!.copy(env.partRippleSrc[i]!);
            rippleShapeUniform[i]!.copy(env.partRippleShape[i]!);
        }

        uniforms.uTime.value = env.uTime;
        uniforms.uSwimClock.value = clk.swimClock;
        uniforms.uTailClock.value = clk.tailClock;
        uniforms.uWeight.value = weight;
        uniforms.uCalmScale.value = env.calmScale;
        uniforms.uAnchor.value.copy(env.anchorPos);
        uniforms.uThemePrimary.value.copy(env.colors.primary);
        uniforms.uThemeAccent.value.copy(env.colors.accent);
        uniforms.uThemeSecondary.value.copy(env.colors.secondary);

        if (meshRef.current) {
            meshRef.current.visible = weight > 0.002;
        }
    });

    return (
        <mesh
            ref={meshRef}
            name="spatial-bio-fish-schools"
            geometry={fishGeom}
            material={fishMat}
            renderOrder={-85}
            frustumCulled={false}
        />
    );
};

/** Lazy GPU mount/unmount wrapper: keeps GPU buffers & shaders only while pulse-particles is active or fading out. */
export const SpatialBioFishSchools: React.FC<SpatialLazyEnvLayerProps> = props => {
    const [mounted, setMounted] = useState(props.active);
    useEffect(() => {
        if (props.active) setMounted(true);
    }, [props.active]);
    if (!mounted && !props.active) return null;
    return <BioFishSchoolsStage {...props} onIdle={() => setMounted(false)} />;
};
