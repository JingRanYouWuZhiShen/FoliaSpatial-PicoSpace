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
// 「深海迷航」(Particle Subnautica) — Bioluminescent Particle Fish Schools (2 Draw Calls, Zero-Copy Shared VBO)
// Unified visually with SpatialPulseColossus, SpatialPulseShowpieces & SpatialPulseParticles:
// - 5 serene, well-spaced mid-to-far schools (168 fish x 18 sculpted anatomical points = 3,024 points total)
// - Staggered abyssal cruise lifecycle (~3–4 schools visible at once, gently coalescing from & dissolving into spores)
// - 18-point 3D bioluminescent anatomy per fish: glowing snout, paired golden/aqua eyes, warm amber-coral visceral
//   heart & photophore belly pearls, travelling-pulse neural spine, dorsal crest, rowing pectoral fins & forked V-tail
// - Dual-pass THREE.Points sharing one BufferGeometry:
//     Pass 1 (NormalBlending, renderOrder -86): Crisp bioluminescent anatomical cores & organs
//     Pass 2 (AdditiveBlending, renderOrder -85): Soft translucent bioluminescent membrane halo
// - Pure FMA fragment shader (zero textures, zero EFU), monotonic CPU swim/tail clocks, Leviathan parting
//   via uColossusRepel[3], and 9-slot spherical audio wave-packet startle.

const SCHOOL_COUNT = 5;
const POINTS_PER_FISH = 18;
const TAU = Math.PI * 2;

interface SchoolSpec {
    /** 0: Lanternfish Ribbon | 1: Peeper Bioluminescent Pod | 2: Glass Hatchetfish Prism Shoal */
    species: 0 | 1 | 2;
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
    /** Full cruise + abyssal rest cycle period (s) */
    lifePeriod: number;
    /** Initial normalized cycle phase in [0..1) so ~3-4 schools are calmly visible at start */
    initPhase: number;
}

const seeded01 = (i: number, salt: number): number => {
    let x = Math.imul(i + 1, 374761393) ^ Math.imul(salt + 1, 668265263);
    x = (x ^ (x >>> 13)) * 1274126177;
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
};

/**
 * 5 serene, well-separated deep-sea schools (168 fish total = 3,024 anatomical particles).
 * With staggered ~72% active cruise lifecycles, only ~3–4 schools (~100–125 fish) inhabit the
 * 360° abyss at any moment, keeping the water column spacious and uncrowded.
 */
const SCHOOL_SPECS: readonly SchoolSpec[] = [
    // School 0 — Lanternfish Bioluminescent Ribbon Stream (36 fish, mid-vista)
    {
        species: 0, count: 36, fishLenMin: 0.56, fishLenMax: 0.78,
        radX: 18.5, radZ: 23.5, elevY0: 2.0, yAmp: 2.8,
        delaySpan: 6.4, speed: 1.72, dirSign: 1, tubeR: 1.42, flatY: 0.84,
        phase0: 0.45, tiltYaw: 0.28, harmRatio: 0.16, bandSel: 0, gain: 0.96, breathAmp: 0.09,
        lifePeriod: 54.0, initPhase: 0.22,
    },
    // School 1 — Peeper Bioluminescent Pod (34 fish, cohesive breathing pod)
    {
        species: 1, count: 34, fishLenMin: 0.52, fishLenMax: 0.72,
        radX: 16.2, radZ: 19.8, elevY0: -1.8, yAmp: 2.3,
        delaySpan: 2.8, speed: 1.30, dirSign: -1, tubeR: 1.80, flatY: 0.90,
        phase0: 2.10, tiltYaw: 1.55, harmRatio: 0.19, bandSel: 1, gain: 1.08, breathAmp: 0.22,
        lifePeriod: 50.0, initPhase: 0.06,
    },
    // School 2 — Glass Hatchetfish Prism Shoal (32 fish, upper-vista banking echelon)
    {
        species: 2, count: 32, fishLenMin: 0.50, fishLenMax: 0.68,
        radX: 24.5, radZ: 28.5, elevY0: 5.6, yAmp: 3.4,
        delaySpan: 4.1, speed: 1.88, dirSign: 1, tubeR: 2.18, flatY: 0.36,
        phase0: 3.65, tiltYaw: 2.75, harmRatio: 0.28, bandSel: 2, gain: 1.12, breathAmp: 0.12,
        lifePeriod: 60.0, initPhase: 0.42,
    },
    // School 3 — Deep Lanternfish Counter-Current Stream (34 fish, lower-mid vista)
    {
        species: 0, count: 34, fishLenMin: 0.56, fishLenMax: 0.78,
        radX: 28.0, radZ: 24.0, elevY0: -3.4, yAmp: 3.0,
        delaySpan: 6.8, speed: 1.60, dirSign: -1, tubeR: 1.52, flatY: 0.86,
        phase0: 5.05, tiltYaw: 4.05, harmRatio: 0.17, bandSel: 0, gain: 0.92, breathAmp: 0.08,
        lifePeriod: 58.0, initPhase: 0.84,
    },
    // School 4 — Distant Abyssal Peeper Pod (32 fish, serene outer vista)
    {
        species: 1, count: 32, fishLenMin: 0.54, fishLenMax: 0.74,
        radX: 32.0, radZ: 27.5, elevY0: 3.2, yAmp: 2.9,
        delaySpan: 3.1, speed: 1.24, dirSign: 1, tubeR: 1.96, flatY: 0.92,
        phase0: 1.35, tiltYaw: 5.15, harmRatio: 0.18, bandSel: 1, gain: 1.02, breathAmp: 0.20,
        lifePeriod: 64.0, initPhase: 0.34,
    },
];

const TOTAL_FISH_COUNT = SCHOOL_SPECS.reduce((acc, s) => acc + s.count, 0);
const TOTAL_POINT_COUNT = TOTAL_FISH_COUNT * POINTS_PER_FISH;

/**
 * 18-point 3D sculpted bioluminescent fish template:
 * [lx, ly, u01 (0=snout..1=tail), pointSizeMul, partRole, haloWeight]
 * partRole:
 *   0 = Snout & central neural/lateral-line spine
 *   1 = Paired glowing golden/aqua eyes
 *   2 = Warm molten-amber / coral visceral heart & ventral photophore pearls
 *   3 = Dorsal fin crest & forked caudal V-tail flukes
 *   4 = Paired lateral pectoral hydrofoil wing-fins (rowing flutter)
 */
const FISH_ANATOMY_PARTS: ReadonlyArray<readonly [number, number, number, number, number, number]> = [
    // 1 Snout tip (partRole = 0)
    [0.000, +0.005, 0.00, 0.92, 0.0, 0.78],
    // 2 Paired bioluminescent eyes (partRole = 1)
    [+0.064, +0.048, 0.13, 1.28, 1.0, 0.96],
    [-0.064, +0.048, 0.13, 1.28, 1.0, 0.96],
    // 4 Central neural / lateral-line spine beads (partRole = 0)
    [0.000, +0.032, 0.24, 1.08, 0.0, 0.92],
    [0.000, +0.024, 0.40, 1.06, 0.0, 0.90],
    [0.000, +0.012, 0.57, 0.96, 0.0, 0.84],
    [0.000,  0.000, 0.73, 0.88, 0.0, 0.78],
    // 3 Warm visceral heart & ventral photophore core pearls (partRole = 2)
    [0.000, -0.058, 0.23, 1.16, 2.0, 1.12],
    [0.000, -0.078, 0.37, 1.22, 2.0, 1.18],
    [0.000, -0.055, 0.52, 0.98, 2.0, 0.96],
    // 2 Dorsal fin crest points (partRole = 3)
    [0.000, +0.155, 0.31, 0.88, 3.0, 1.04],
    [0.000, +0.130, 0.47, 0.82, 3.0, 0.98],
    // 2 Paired lateral pectoral hydrofoil wing-fins (partRole = 4)
    [+0.165, -0.028, 0.27, 0.94, 4.0, 1.06],
    [-0.165, -0.028, 0.27, 0.94, 4.0, 1.06],
    // 4 Forked caudal V-tail flukes (partRole = 3)
    [0.000, +0.092, 0.86, 0.86, 3.0, 0.92],
    [0.000, -0.088, 0.86, 0.86, 3.0, 0.92],
    [0.000, +0.185, 1.00, 0.80, 3.0, 0.96],
    [0.000, -0.175, 1.00, 0.80, 3.0, 0.96],
];

// ============================================================================
// Shaders: Dual-Pass Bioluminescent Particle Fish + Spore Emergence + EFU-Free Frag
// ============================================================================

const BIO_FISH_VERT = /* glsl */ `
#define SCHOOL_COUNT ${SCHOOL_COUNT}
#define RIPPLE_COUNT ${SPATIAL_ENV_RIPPLE_COUNT}
#define COLOSSUS_REPEL_SLOTS ${SPATIAL_COLOSSUS_REPEL_SLOTS}
#define TAU 6.2831853

// position: (lx, ly, u01 snout->tail)
attribute vec4 aPartMeta;   // (pointSizeMul, partRole, haloWeight, partSeed)
attribute vec4 aFishSchool; // (schoolIdx, rank01, fishLen, speciesId)
attribute vec4 aFishOffset; // (latX, latY, swimPhase0, indivSeed)

uniform float uTime;
uniform float uSwimClock;
uniform float uTailClock;
uniform float uWeight;
uniform float uCalmScale;
uniform float uGlowPass;
uniform float uViewportHeight;
uniform vec3 uAnchor;

uniform vec3 uBioCyan;
uniform vec3 uBioViolet;
uniform vec3 uBioEmerald;
uniform vec3 uBioAmber;
uniform vec3 uBioRose;
uniform vec3 uThemePrimary;
uniform vec3 uThemeAccent;
uniform vec3 uThemeSecondary;

uniform vec4 uSchoolOrbitA[SCHOOL_COUNT]; // (radX, radZ, elevY0, omega)
uniform vec4 uSchoolOrbitB[SCHOOL_COUNT]; // (phase0, delaySpan, yAmp, harmRatio)
uniform vec4 uSchoolOrbitC[SCHOOL_COUNT]; // (tiltYaw, bandSel, gain, breathAmp)
uniform vec2 uSchoolLife[SCHOOL_COUNT];   // (lifePeriod, lifeOffset)
uniform vec4 uColossusRepel[COLOSSUS_REPEL_SLOTS]; // (worldX, worldY, worldZ, radius)
uniform vec4 uPartRippleSrc[RIPPLE_COUNT];   // xyz: unitSphereDir, w: birthTime
uniform vec4 uPartRippleShape[RIPPLE_COUNT]; // x: strength, y: speed, z: width, w: wavenumber

varying vec3 vColor;
varying float vAlpha;
varying float vSoftness;
varying float vPulse;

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

void cullPoint() {
    gl_PointSize = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = vec3(0.0);
    vAlpha = 0.0;
    vSoftness = 0.0;
    vPulse = 0.0;
}

void main() {
    if (uWeight <= 0.003) {
        cullPoint();
        return;
    }

    int sIdx = int(aFishSchool.x + 0.5);
    float rank01 = aFishSchool.y;
    float fishLen = aFishSchool.z;
    float species = aFishSchool.w;

    // Staggered school cruise lifecycle (~72% active window, leader-to-tail organic emergence & dissolution)
    vec2 sLife = uSchoolLife[sIdx];
    float localCyc = fract((uTime + sLife.y) / max(sLife.x, 10.0) - rank01 * 0.045);
    float schoolFade = smoothstep(0.00, 0.11, localCyc) * (1.0 - smoothstep(0.62, 0.74, localCyc));
    if (schoolFade <= 0.003) {
        cullPoint();
        return;
    }

    float pointSizeMul = aPartMeta.x;
    float partRole = aPartMeta.y;
    float haloWeight = aPartMeta.z;
    float partSeed = aPartMeta.w;

    float latX = aFishOffset.x;
    float latY = aFishOffset.y;
    float swimPhase0 = aFishOffset.z;
    float indivSeed = aFishOffset.w;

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

    float bankAngle = clamp(dot(curv, right0) * 30.0, -0.76, 0.76);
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

    // Cross-section placement (with gentle pod breathing on music/startle)
    float breathWave = sin(uSwimClock * 1.10 + float(sIdx) * 1.37) * oC.w * 0.45;
    float tighten = 1.0 + breathWave - oC.w * 0.78 * smoothstep(0.08, 0.90, startle);
    float driftJit = 0.09 * sin(uSwimClock * 1.5 + swimPhase0);
    vec3 fishCenter = uAnchor + pCurr
                    + fRight * (latX * tighten + driftJit)
                    + fUp * (latY * tighten + 0.07 * cos(uSwimClock * 1.3 + swimPhase0));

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
    fishCenter += fwd * (smoothstep(0.08, 0.95, startle) * 0.28 * fishLen);

    // Species body aspect shaping, pectoral rowing flutter & Carangiform spinal bending
    float lx = position.x;
    float ly = position.y;
    float u = position.z;

    if (species > 1.5) {
        // Species 2: Glass Hatchetfish — taller diamond silhouette
        ly *= 1.30;
        lx *= 0.88;
    } else if (species > 0.5) {
        // Species 1: Peeper — rounder profile & prominent eye
        ly *= 1.18;
        lx *= 1.08;
        if (partRole > 0.5 && partRole < 1.5) {
            pointSizeMul *= 1.18;
        }
    }

    if (partRole > 3.5) {
        // Paired lateral pectoral hydrofoil wing-fins rowing gently
        float rowWave = sin(uTailClock * 4.6 + swimPhase0);
        ly += 0.048 * rowWave;
        lx *= (0.92 + 0.10 * cos(uTailClock * 4.6 + swimPhase0));
    }

    float tailAmp = (0.095 + 0.028 * indivSeed) * (1.0 + 0.48 * startle + 0.72 * parting);
    float spineBend = (0.015 + 0.985 * u * u) * tailAmp
                    * sin(uTailClock * (8.6 + 2.2 * indivSeed) - u * 4.6 + swimPhase0);

    vec3 worldPos = fishCenter
                  + fwd * ((0.35 - u) * fishLen)
                  + fRight * ((lx + spineBend) * fishLen)
                  + fUp * (ly * fishLen);

    // Soft bioluminescent spore coalescence & dissolution during school fade-in / fade-out
    float disperse = (1.0 - schoolFade) * (1.0 - schoolFade);
    if (disperse > 0.001) {
        vec3 dispDir = vec3(
            sin(partSeed * 19.13 + indivSeed * 7.7),
            cos(partSeed * 13.71 - indivSeed * 5.3),
            sin(partSeed * 23.37 + u * 4.1)
        );
        worldPos += dispDir * (disperse * 0.62);
        pointSizeMul *= (1.0 + disperse * 0.35);
    }

    float corridor = evalLyricCorridorClearance(worldPos - uAnchor, 0.94);
    float camDist = distance(worldPos, cameraPosition);
    float nearFade = smoothstep(2.2, 3.6, camDist);
    float farFade = 1.0 - smoothstep(64.0, 88.0, camDist);
    float depthT = smoothstep(16.0, 62.0, camDist);

    float life = nearFade * farFade * corridor * schoolFade * uWeight * uCalmScale;
    life *= mix(1.0, 0.82, depthT);

    if (life < 0.0035) {
        cullPoint();
        return;
    }

    vec4 mvPos = viewMatrix * vec4(worldPos, 1.0);
    if (mvPos.z >= -0.08) {
        cullPoint();
        return;
    }

    // Synchronized banking shimmer when turning school catches view angle
    vec3 toCam = cameraPosition - fishCenter;
    float toCamLen = length(toCam);
    vec3 viewDir = toCamLen > 1e-4 ? (toCam / toCamLen) : vec3(0.0, 0.0, 1.0);
    float flankAlign = abs(dot(fRight, viewDir));
    float turnIntensity = smoothstep(0.12, 0.65, abs(bankAngle));
    float silverFlash = turnIntensity * flankAlign * flankAlign * (species > 1.5 ? 0.55 : 0.34);
    float startleFlash = smoothstep(0.08, 0.85, startle) * 0.45 + parting * 0.42;

    // Unified 5-stop deep-sea bioluminescent palette harmonized with theme vibrantColors
    float neuralRun = 0.5 + 0.5 * sin(u * 8.5 - uTime * 3.4 + swimPhase0);
    vec3 bioCol;
    vec3 themeRef;
    float softness = 0.24;
    float roleAlpha = 0.82;

    if (species < 0.5) {
        // Species 0: Lanternfish Ribbon — Ghost-Cyan to Bioluminescent Violet + Molten-Amber photophores
        themeRef = uThemeAccent;
        if (partRole > 0.5 && partRole < 1.5) {
            bioCol = vec3(0.95, 0.84, 0.46); // warm golden lantern eye
            softness = 0.14;
            roleAlpha = 0.92;
        } else if (partRole > 1.5 && partRole < 2.5) {
            bioCol = mix(uBioAmber, uBioCyan, 0.32 + 0.24 * neuralRun); // glowing photophore belly core
            softness = 0.22;
            roleAlpha = 0.88;
        } else if (partRole > 2.5) {
            bioCol = mix(uBioCyan, uBioViolet, 0.45 + 0.35 * u); // translucent gossamer fins & V-tail
            softness = 0.38;
            roleAlpha = 0.72;
        } else {
            bioCol = mix(uBioCyan, uBioViolet, 0.22 + 0.48 * u); // neural spine
        }
    } else if (species < 1.5) {
        // Species 1: Peeper Pod — Deep Sea-Emerald & Ghost-Cyan + iconic Golden Peeper Eye + Amber-Rose heart
        themeRef = uThemePrimary;
        if (partRole > 0.5 && partRole < 1.5) {
            bioCol = vec3(0.96, 0.82, 0.36); // iconic Subnautica Peeper golden eye
            softness = 0.12;
            roleAlpha = 0.94;
        } else if (partRole > 1.5 && partRole < 2.5) {
            bioCol = mix(uBioAmber, uBioRose, 0.42); // warm visceral heart core (matches Clione Sea Angel)
            softness = 0.22;
            roleAlpha = 0.90;
        } else if (partRole > 2.5) {
            bioCol = mix(uBioEmerald, uBioCyan, 0.52); // emerald-aqua fin membrane
            softness = 0.36;
            roleAlpha = 0.74;
        } else {
            bioCol = mix(uBioEmerald, uBioCyan, 0.35 + 0.45 * (1.0 - u));
        }
    } else {
        // Species 2: Glass Hatchetfish — Bioluminescent Violet & Ghost-Cyan + Coral-Rose visceral core
        themeRef = uThemeSecondary;
        if (partRole > 0.5 && partRole < 1.5) {
            bioCol = vec3(0.86, 0.92, 0.58);
            softness = 0.14;
            roleAlpha = 0.90;
        } else if (partRole > 1.5 && partRole < 2.5) {
            bioCol = mix(uBioRose, uBioAmber, 0.35);
            softness = 0.24;
            roleAlpha = 0.88;
        } else if (partRole > 2.5) {
            bioCol = mix(uBioViolet, uBioCyan, 0.58);
            softness = 0.40;
            roleAlpha = 0.70;
        } else {
            bioCol = mix(uBioViolet, uBioCyan, 0.30 + 0.48 * neuralRun);
        }
    }

    vec3 col = mix(bioCol, themeRef, 0.22);
    float pulseBoost = clamp(0.18 * neuralRun + silverFlash + startleFlash, 0.0, 1.15);
    col = col * (0.96 + 0.26 * pulseBoost) + vec3(0.05, 0.09, 0.11) * silverFlash;
    col *= mix(1.02, 1.24, depthT);

    float glowAlpha = life * (0.28 * haloWeight + 0.32 * pulseBoost) * 0.82;
    float coreAlpha = life * min(0.92, roleAlpha + 0.18 * pulseBoost) * 0.86;
    vAlpha = uGlowPass > 0.5 ? glowAlpha : coreAlpha;

    if (vAlpha < 0.003) {
        cullPoint();
        return;
    }

    // Dual-4K Micro-OLED PPD-calibrated point size projection (matches SpatialPulseParticles & Colossus)
    float fishScale = mix(1.0, fishLen / 0.64, 0.65);
    float baseWorldSize = 0.044 * fishScale * pointSizeMul * (1.0 + 0.16 * pulseBoost);
    float glowExpand = mix(1.0, 2.45, uGlowPass);
    float distSizeFactor = mix(1.0, 1.42, depthT);
    float sizeWorld = baseWorldSize * glowExpand * distSizeFactor;

    float effVH = min(uViewportHeight, 1600.0) + max(0.0, uViewportHeight - 1600.0) * 0.25;
    float projectedPx = sizeWorld * effVH * projectionMatrix[1][1] * 0.5 / (-mvPos.z);
    float minPx = mix(1.85, 3.10, uGlowPass);
    float maxPx = mix(11.5, 22.0, uGlowPass);
    gl_PointSize = clamp(projectedPx, minPx, maxPx);
    gl_Position = projectionMatrix * mvPos;

    vColor = col;
    vSoftness = softness;
    vPulse = pulseBoost;
}
`;

// Pure FMA fragment shader: ZERO textures, ZERO EFU (no length, pow, exp, sqrt)
const BIO_FISH_FRAG = /* glsl */ `
precision highp float;

uniform float uGlowPass;

varying vec3 vColor;
varying float vAlpha;
varying float vSoftness;
varying float vPulse;

void main() {
    if (vAlpha <= 0.0025) discard;

    vec2 pt = gl_PointCoord - vec2(0.5);
    float r2 = dot(pt, pt);
    if (r2 > 0.25) discard;
    float t = 1.0 - r2 * 4.0;
    float t2 = t * t;

    if (uGlowPass > 0.5) {
        // Soft bioluminescent aura / fin-membrane halo pass (AdditiveBlending, renderOrder -85)
        float halo = t2 * (0.62 + 0.38 * t);
        float alpha = min(0.135, halo * vAlpha * 0.44);
        if (alpha < 0.0022) discard;

        vec3 glowCol = min(vColor * 0.90, vec3(0.58));
        gl_FragColor = vec4(glowCol, alpha);
        #include <colorspace_fragment>
        gl_FragColor.rgb = min(gl_FragColor.rgb, vec3(0.58));
        return;
    }

    // Crisp-yet-velvety bioluminescent anatomical core pass (NormalBlending, renderOrder -86)
    float t4 = t2 * t2;
    float sharpCore = mix(t4 * t2, t4, vSoftness) * 0.74;
    float softRim = t2 * (0.65 + 0.35 * t) * 0.32;
    float alpha = min(0.90, (sharpCore + softRim) * vAlpha);
    if (alpha < 0.005) discard;

    vec3 outCol = min(vColor * (0.90 + 0.16 * sharpCore + 0.12 * vPulse), vec3(0.72));
    gl_FragColor = vec4(outCol, alpha);
    #include <colorspace_fragment>
    gl_FragColor.rgb = min(gl_FragColor.rgb, vec3(0.72));
}
`;

// ============================================================================
// Geometry Builder: 168 Sculpted 18-Point Bioluminescent Fish = 3,024 Points
// ============================================================================

const buildBioFishSchoolsGeometry = (): THREE.BufferGeometry => {
    const positions = new Float32Array(TOTAL_POINT_COUNT * 3);
    const partMetas = new Float32Array(TOTAL_POINT_COUNT * 4);
    const fishSchools = new Float32Array(TOTAL_POINT_COUNT * 4);
    const fishOffsets = new Float32Array(TOTAL_POINT_COUNT * 4);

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

            const rank01 = Math.min(1, Math.max(0, (fi + rRank * 0.82) / spec.count));
            const fishLen = spec.fishLenMin + rLen * (spec.fishLenMax - spec.fishLenMin);

            // Taper slightly at front/back of ribbon/pod for natural school silhouette
            const taper = 0.52 + 0.48 * Math.sin(rank01 * Math.PI);
            let latX: number;
            let latY: number;
            if (spec.species === 2) {
                latX = (rRad * 2.0 - 1.0) * spec.tubeR * taper;
                latY = (rAng * 2.0 - 1.0) * spec.tubeR * spec.flatY * taper;
            } else {
                const rad = Math.sqrt(rRad) * spec.tubeR * taper;
                const ang = rAng * TAU;
                latX = Math.cos(ang) * rad;
                latY = Math.sin(ang) * rad * spec.flatY;
            }

            const swimPhase0 = rPhase * TAU;

            for (let pi = 0; pi < POINTS_PER_FISH; pi += 1) {
                const part = FISH_ANATOMY_PARTS[pi]!;
                const i3 = ptr * 3;
                const i4 = ptr * 4;

                positions[i3] = part[0];
                positions[i3 + 1] = part[1];
                positions[i3 + 2] = part[2];

                partMetas[i4] = part[3];
                partMetas[i4 + 1] = part[4];
                partMetas[i4 + 2] = part[5];
                partMetas[i4 + 3] = seeded01(ptr, 8831);

                fishSchools[i4] = si;
                fishSchools[i4 + 1] = rank01;
                fishSchools[i4 + 2] = fishLen;
                fishSchools[i4 + 3] = spec.species;

                fishOffsets[i4] = latX;
                fishOffsets[i4 + 1] = latY;
                fishOffsets[i4 + 2] = swimPhase0;
                fishOffsets[i4 + 3] = rSeed;

                ptr += 1;
            }
        }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('aPartMeta', new THREE.BufferAttribute(partMetas, 4));
    geom.setAttribute('aFishSchool', new THREE.BufferAttribute(fishSchools, 4));
    geom.setAttribute('aFishOffset', new THREE.BufferAttribute(fishOffsets, 4));
    return geom;
};

const makeSchoolOrbitUniforms = () => {
    const orbitA: THREE.Vector4[] = [];
    const orbitB: THREE.Vector4[] = [];
    const orbitC: THREE.Vector4[] = [];
    const life: THREE.Vector2[] = [];

    for (let i = 0; i < SCHOOL_SPECS.length; i += 1) {
        const s = SCHOOL_SPECS[i]!;
        const meanR = 0.5 * (s.radX + s.radZ);
        const omega = s.dirSign * (s.speed / Math.max(meanR, 2.0));
        orbitA.push(new THREE.Vector4(s.radX, s.radZ, s.elevY0, omega));
        orbitB.push(new THREE.Vector4(s.phase0, s.delaySpan, s.yAmp, s.harmRatio));
        orbitC.push(new THREE.Vector4(s.tiltYaw, s.bandSel, s.gain, s.breathAmp));
        life.push(new THREE.Vector2(s.lifePeriod, s.initPhase * s.lifePeriod));
    }

    return { orbitA, orbitB, orbitC, life };
};

// ============================================================================
// Stage & Lazy Mount Wrapper
// ============================================================================

const BioFishSchoolsStage: React.FC<SpatialLazyEnvLayerProps & { onIdle: () => void }> = ({
    active,
    envRef,
    onIdle,
}) => {
    const coreRef = useRef<THREE.Points>(null);
    const glowRef = useRef<THREE.Points>(null);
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

    const makeUniforms = (isGlowPass: boolean) => ({
        uTime: { value: 0 },
        uSwimClock: { value: 0 },
        uTailClock: { value: 0 },
        uWeight: { value: 0 },
        uCalmScale: { value: 1 },
        uGlowPass: { value: isGlowPass ? 1.0 : 0.0 },
        uViewportHeight: { value: 1440 },
        uAnchor: { value: new THREE.Vector3(0, 1.55, 0) },
        uBioCyan: { value: new THREE.Color('#4ec8e6') },
        uBioViolet: { value: new THREE.Color('#8b72de') },
        uBioEmerald: { value: new THREE.Color('#38c4a6') },
        uBioAmber: { value: new THREE.Color('#e0945e') },
        uBioRose: { value: new THREE.Color('#d86888') },
        uThemePrimary: { value: new THREE.Color('#4ec8e6') },
        uThemeAccent: { value: new THREE.Color('#8b72de') },
        uThemeSecondary: { value: new THREE.Color('#38c4a6') },
        uSchoolOrbitA: { value: orbitArrays.orbitA },
        uSchoolOrbitB: { value: orbitArrays.orbitB },
        uSchoolOrbitC: { value: orbitArrays.orbitC },
        uSchoolLife: { value: orbitArrays.life },
        uColossusRepel: { value: colossusRepelUniform },
        uPartRippleSrc: { value: rippleSrcUniform },
        uPartRippleShape: { value: rippleShapeUniform },
    });

    // eslint-disable-next-line react-hooks/exhaustive-deps
    const coreUniforms = useMemo(
        () => makeUniforms(false),
        [orbitArrays, colossusRepelUniform, rippleSrcUniform, rippleShapeUniform],
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const glowUniforms = useMemo(
        () => makeUniforms(true),
        [orbitArrays, colossusRepelUniform, rippleSrcUniform, rippleShapeUniform],
    );

    const coreMat = useMemo(
        () =>
            new THREE.ShaderMaterial({
                vertexShader: BIO_FISH_VERT,
                fragmentShader: BIO_FISH_FRAG,
                uniforms: coreUniforms,
                transparent: true,
                blending: THREE.NormalBlending,
                depthWrite: false,
                depthTest: true,
                toneMapped: false,
            }),
        [coreUniforms],
    );

    const glowMat = useMemo(
        () =>
            new THREE.ShaderMaterial({
                vertexShader: BIO_FISH_VERT,
                fragmentShader: BIO_FISH_FRAG,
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
            fishGeom.dispose();
            coreMat.dispose();
            glowMat.dispose();
        },
        [fishGeom, coreMat, glowMat],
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

        const targetSwimRate = 1.0 + Math.min(0.42, aud.bassSustained * 0.25 + aud.midSustained * 0.18);
        const targetTailRate = 1.0 + Math.min(0.50, aud.bassSustained * 0.28 + aud.trebleSustained * 0.24);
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

        const syncPass = (u: typeof coreUniforms): void => {
            u.uTime.value = env.uTime;
            u.uSwimClock.value = clk.swimClock;
            u.uTailClock.value = clk.tailClock;
            u.uWeight.value = weight;
            u.uCalmScale.value = env.calmScale;
            u.uViewportHeight.value = env.viewportHeight;
            u.uAnchor.value.copy(env.anchorPos);
            u.uThemePrimary.value.copy(env.vibrantColors.primary);
            u.uThemeAccent.value.copy(env.vibrantColors.accent);
            u.uThemeSecondary.value.copy(env.vibrantColors.secondary);
        };
        syncPass(coreUniforms);
        syncPass(glowUniforms);

        const visible = weight > 0.002;
        if (coreRef.current) coreRef.current.visible = visible;
        if (glowRef.current) glowRef.current.visible = visible;
    });

    return (
        <group name="spatial-bio-fish-schools">
            <points
                ref={coreRef}
                geometry={fishGeom}
                material={coreMat}
                renderOrder={-86}
                frustumCulled={false}
            />
            <points
                ref={glowRef}
                geometry={fishGeom}
                material={glowMat}
                renderOrder={-85}
                frustumCulled={false}
            />
        </group>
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
