import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import type { MotionValue } from 'framer-motion';
import * as THREE from 'three';
import type { AudioBands } from '../types';

// src/spatial/SpatialPulseShowpieces.tsx
// pulse-particles VR background showpieces: DNA helix / UFO / nebula / galaxy / comet / gyroscope.
// Each type = ONE pooled THREE.Points (1 draw call), pooled ShaderMaterial, analytic shader animation.
// CPU per frame: only per-object position/alpha/time uniforms (no per-point work, no allocations).

export const SHOWPIECE_TUNING = {
    seed: 20260711,
    /** Max simultaneously alive objects (one per type). */
    maxAlive: 3,
    /** First object appears this many seconds after the effect becomes active. */
    firstSpawnDelay: 1.5,
    /** Random delay (s) between spawns. */
    spawnDelay: [9, 30] as const,
    /** Spawn distance from the anchor / despawn distance after passing (m). */
    spawnDist: [40, 70] as const,
    despawnDist: [60, 80] as const,
    /** Travel speed (m/s). */
    speed: [0.8, 2.6] as const,
    /** Probability an object is aimed THROUGH the viewer; otherwise passes aside at sideOffset (m). */
    throughChance: 0.25,
    throughJitter: 0.6,
    sideOffset: [8, 24] as const,
    /** Lateral S-curve amplitude (m), zero at start and at the aim point. */
    bendAmp: [0, 7] as const,
    /** Fade durations (s). */
    fadeIn: 6,
    fadeOut: 7,
    /** Camera proximity fade (m): fully faded below [0], full above [1]. */
    nearFade: [0.7, 2.4] as const,
    /** Lyric corridor clearance floor (1 = full clearance, 0 = ignore corridor). */
    corridorStrength: 0.92,
    /** Audio: smoothed bass swell (damp 1/s) and brightness gain. */
    audioDamp: 1.6,
    audioGain: 0.2,
    /** Deep-space depth: alpha x mix(1, distAlphaMin, smoothstep(distDim[0], distDim[1], dist)); size x mix(1, distSizeMin, ..) */
    distDim: [8, 42] as const,
    distAlphaMin: 0.25,
    distSizeMin: 0.72,
    /** Far colour -> cool dark desaturated tint (rgb), mix at full distance, extra darken */
    farTint: [0.30, 0.38, 0.52] as const,
    farTintMix: 0.6,
    distDarken: 0.55,
    /** Global intensity multiplier on base alpha (was 1.0) and colour overbright cap (max channel) */
    intensity: 0.68,
    colorCap: 0.74,
    /** Palette saturation multiplier / lightness multiplier applied after theme mix (1 = unchanged) */
    satMul: 0.8,
    lightMul: 0.9,
    /** Spin rate range (rad/s) per object. */
    spin: [0.06, 0.28] as const,
    /** Per-type scale range (multiplies nominal geometry), base alpha, base world point size (m), max px. */
    types: [
        { name: 'dna', scale: [0.65, 1.4], alpha: 0.85, size: 0.085, maxPx: 16, soft: 1.4, core: 0.9 },
        { name: 'ufo', scale: [0.5, 2.6], alpha: 0.8, size: 0.07, maxPx: 16, soft: 1.5, core: 0.8 },
        { name: 'nebula', scale: [0.7, 1.5], alpha: 0.075, size: 2.0, maxPx: 90, soft: 1.3, core: 0.0 },
        { name: 'galaxy', scale: [0.5, 1.4], alpha: 0.6, size: 0.1, maxPx: 14, soft: 1.5, core: 0.7 },
        { name: 'comet', scale: [0.5, 1.2], alpha: 0.7, size: 0.1, maxPx: 22, soft: 1.3, core: 0.8 },
        { name: 'gyro', scale: [0.5, 2.2], alpha: 0.8, size: 0.07, maxPx: 16, soft: 1.5, core: 0.8 },
    ],
    /** Point counts per type (sum <= 9000). */
    points: { dna: 1700, ufo: 2200, nebula: 900, galaxy: 1800, comet: 1100, gyro: 1300 },
    /** Muted dusty deep-space palettes [a, b, c(hot)] mixed with the theme (themeMix). */
    palettes: [
        ['#5f86a8', '#8a739c', '#b8c6d6'],
        ['#a89070', '#9a6a6a', '#d4c8b8'],
        ['#4f8a8c', '#5f7a9c', '#b4cccc'],
        ['#7c6a9e', '#4f6f9a', '#c0bcd8'],
        ['#a07482', '#a08066', '#d6c4c8'],
        ['#9c9070', '#4f8296', '#d0ccb8'],
    ] as const,
    themeMix: 0.12,
} as const;

const TYPE_COUNT = SHOWPIECE_TUNING.types.length;
const _hslTmp = { h: 0, s: 0, l: 0 };
const TYPE_DNA = 0;
const TYPE_UFO = 1;
const TYPE_NEBULA = 2;
const TYPE_GALAXY = 3;
const TYPE_COMET = 4;
const TYPE_GYRO = 5;

// ---------------------------------------------------------------------------------------------
// Geometry generators (run once). position = local pos, aA = (sizeMul, colorMix, phase, role)
// ---------------------------------------------------------------------------------------------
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

class GeoBuilder {
    pos: number[] = [];
    a: number[] = [];
    add(x: number, y: number, z: number, sizeMul: number, mix: number, phase: number, role: number): void {
        this.pos.push(x, y, z);
        this.a.push(sizeMul, mix, phase, role);
    }
    build(): THREE.BufferGeometry {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
        g.setAttribute('aA', new THREE.Float32BufferAttribute(this.a, 4));
        g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 30);
        return g;
    }
}

const gauss = (rnd: () => number): number => (rnd() + rnd() + rnd() - 1.5) * 0.8165;

const buildDna = (rnd: () => number): THREE.BufferGeometry => {
    const b = new GeoBuilder();
    const L = 10;
    const R = 0.95;
    const turns = 4.5;
    const rungCount = 26;
    const rungPts = 22;
    const strandPts = Math.floor((SHOWPIECE_TUNING.points.dna - rungCount * rungPts) / 2);
    for (let s = 0; s < 2; s += 1) {
        for (let i = 0; i < strandPts; i += 1) {
            const t = (i + rnd() * 0.5) / strandPts;
            const ang = t * turns * Math.PI * 2 + s * Math.PI;
            const bead = i % 18 === 0;
            const j = bead ? 0.0 : 0.035;
            b.add((t - 0.5) * L + gauss(rnd) * j, Math.cos(ang) * R + gauss(rnd) * j, Math.sin(ang) * R + gauss(rnd) * j,
                bead ? 2.4 : 0.9 + rnd() * 0.3, t, rnd(), s);
        }
    }
    for (let k = 0; k < rungCount; k += 1) {
        const t = (k + 0.5) / rungCount;
        const ang = t * turns * Math.PI * 2;
        const x = (t - 0.5) * L;
        for (let i = 0; i < rungPts; i += 1) {
            const f = (i + 0.5) / rungPts;
            const yy = Math.cos(ang) * R * (1 - 2 * f);
            const zz = Math.sin(ang) * R * (1 - 2 * f);
            b.add(x, yy, zz, 0.55, f, rnd(), 2);
        }
    }
    return b.build();
};

const buildUfo = (rnd: () => number): THREE.BufferGeometry => {
    const b = new GeoBuilder();
    const N = SHOWPIECE_TUNING.points.ufo;
    const rimLamps = 32;
    const hullN = Math.floor(N * 0.38);
    const domeN = Math.floor(N * 0.17);
    const rimN = 120;
    const beamN = N - hullN - domeN - rimN - rimLamps;
    // hull: lens-shaped saucer radius 3, half thickness 0.42
    for (let i = 0; i < hullN; i += 1) {
        const a = rnd() * Math.PI * 2;
        const rr = Math.sqrt(rnd()) * 3.0;
        const th = 0.42 * Math.pow(Math.max(0, 1 - (rr / 3.0) ** 2), 0.6);
        const side = rnd() < 0.5 ? -1 : 1;
        const bias = side < 0 ? 0.8 : 1.0;
        b.add(Math.cos(a) * rr, side * th * bias, Math.sin(a) * rr, 0.8 + rnd() * 0.4, rr / 3.0, rnd(), 0);
    }
    // dome: hemisphere radius 1.2 on top
    for (let i = 0; i < domeN; i += 1) {
        const a = rnd() * Math.PI * 2;
        const el = Math.min(Math.acos(1 - rnd()), Math.PI / 2 - 0.02); // polar angle, biased toward rim
        b.add(Math.cos(a) * Math.sin(el) * 1.25, 0.25 + Math.cos(el) * 0.95, Math.sin(a) * Math.sin(el) * 1.25, 0.85, 0.5, rnd(), 1);
    }
    // rim ring of small points + chasing lamps
    for (let i = 0; i < rimN; i += 1) {
        const a = (i / rimN) * Math.PI * 2;
        b.add(Math.cos(a) * 3.02, -0.02, Math.sin(a) * 3.02, 0.7, 0.2, a, 4);
    }
    for (let i = 0; i < rimLamps; i += 1) {
        const a = (i / rimLamps) * Math.PI * 2;
        b.add(Math.cos(a) * 2.85, -0.12, Math.sin(a) * 2.85, 2.2, 1.0, a, 2);
    }
    // tractor beam: unit direction on xz, phase = start along beam
    for (let i = 0; i < beamN; i += 1) {
        const a = rnd() * Math.PI * 2;
        const rr = Math.sqrt(rnd());
        b.add(Math.cos(a) * rr, 0, Math.sin(a) * rr, 0.9 + rnd() * 0.4, rr, rnd(), 3);
    }
    return b.build();
};

const buildNebula = (rnd: () => number): THREE.BufferGeometry => {
    const b = new GeoBuilder();
    const N = SHOWPIECE_TUNING.points.nebula;
    const blobs = 9;
    const centers: Array<[number, number, number, number, number]> = [];
    for (let k = 0; k < blobs; k += 1) {
        const a = (k / blobs) * Math.PI * 2 + rnd() * 0.6;
        const r = 1.0 + rnd() * 3.4;
        centers.push([Math.cos(a) * r, (rnd() - 0.5) * 2.2, Math.sin(a) * r, 1.2 + rnd() * 1.6, rnd()]);
    }
    for (let i = 0; i < N; i += 1) {
        const c = centers[i % blobs]!;
        const sz = c[3];
        b.add(c[0] + gauss(rnd) * sz, c[1] + gauss(rnd) * sz * 0.6, c[2] + gauss(rnd) * sz,
            0.5 + rnd() * 1.0, (c[4] + gauss(rnd) * 0.12 + 1) % 1, rnd(), 0);
    }
    return b.build();
};

const buildGalaxy = (rnd: () => number): THREE.BufferGeometry => {
    const b = new GeoBuilder();
    const N = SHOWPIECE_TUNING.points.galaxy;
    const bulge = Math.floor(N * 0.2);
    for (let i = 0; i < bulge; i += 1) {
        const r = Math.abs(gauss(rnd)) * 0.9;
        const u = rnd() * Math.PI * 2;
        const v = Math.acos(2 * rnd() - 1);
        b.add(r * Math.sin(v) * Math.cos(u), r * Math.cos(v) * 0.55, r * Math.sin(v) * Math.sin(u), 1.0 + rnd() * 0.6, 0.0, rnd(), 1);
    }
    const arms = 2;
    for (let i = bulge; i < N; i += 1) {
        const r = Math.pow(rnd(), 0.62) * 6.0 + 0.4;
        const arm = i % arms;
        const a = (arm / arms) * Math.PI * 2 + r * 0.85 + gauss(rnd) * (0.22 + 0.04 * r);
        const spread = gauss(rnd) * 0.18 * (0.5 + r * 0.2);
        b.add(Math.cos(a) * r + spread, gauss(rnd) * 0.12 * (1 + 0.1 * r), Math.sin(a) * r + spread * 0.5,
            0.7 + rnd() * 0.7, r / 6.4, rnd(), 0);
    }
    return b.build();
};

const buildComet = (rnd: () => number): THREE.BufferGeometry => {
    const b = new GeoBuilder();
    const N = SHOWPIECE_TUNING.points.comet;
    const head = 170;
    for (let i = 0; i < head; i += 1) {
        const r = Math.abs(gauss(rnd)) * 0.38;
        const u = rnd() * Math.PI * 2;
        const v = Math.acos(2 * rnd() - 1);
        b.add(r * Math.sin(v) * Math.cos(u), r * Math.cos(v), r * Math.sin(v) * Math.sin(u) + 0.2, 1.3 + rnd() * 0.9, 0, rnd(), 0);
    }
    for (let i = head; i < N; i += 1) {
        const a = rnd() * Math.PI * 2;
        const rr = Math.sqrt(rnd());
        b.add(Math.cos(a) * rr, Math.sin(a) * rr, 0, 0.7 + rnd() * 0.7, rr, rnd(), 1);
    }
    return b.build();
};

const buildGyro = (rnd: () => number): THREE.BufferGeometry => {
    const b = new GeoBuilder();
    const radii = [1.0, 1.5, 2.05];
    const ringN = 400;
    for (let r = 0; r < 3; r += 1) {
        for (let i = 0; i < ringN; i += 1) {
            const a = (i / ringN) * Math.PI * 2;
            const node = i % 25 === 0;
            const j = node ? 0 : 0.012;
            b.add(Math.cos(a) * radii[r]! + gauss(rnd) * j, Math.sin(a) * radii[r]! + gauss(rnd) * j, gauss(rnd) * j,
                node ? 2.6 : 0.85, r / 2, rnd(), r);
        }
    }
    const coreN = SHOWPIECE_TUNING.points.gyro - ringN * 3;
    for (let i = 0; i < coreN; i += 1) {
        const r = Math.abs(gauss(rnd)) * 0.32;
        const u = rnd() * Math.PI * 2;
        const v = Math.acos(2 * rnd() - 1);
        b.add(r * Math.sin(v) * Math.cos(u), r * Math.cos(v), r * Math.sin(v) * Math.sin(u), 1.2 + rnd(), 0.5, rnd(), 3);
    }
    return b.build();
};

// ---------------------------------------------------------------------------------------------
// Shaders
// ---------------------------------------------------------------------------------------------
const SHOWPIECE_VERT = /* glsl */ `
attribute vec4 aA; // sizeMul, colorMix, phase, role

uniform int uType;
uniform float uTime;      // object age (s), freezes with pause
uniform float uSpin;      // rad/s
uniform float uPhase0;
uniform float uScale;
uniform float uAlpha;     // per-object fade * weight * calm
uniform float uBaseAlpha;
uniform float uSizeBase;
uniform float uMaxPx;
uniform vec3 uColA;
uniform vec3 uColB;
uniform vec3 uColC;
uniform float uViewportH;
uniform float uAudio;
uniform vec3 uAnchor;
uniform vec2 uNear;
uniform float uCorridor;

varying vec3 vColor;
varying float vAlpha;

vec3 rotX(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(v.x, v.y * c - v.z * s, v.y * s + v.z * c); }
vec3 rotY(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); }
vec3 rotZ(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(v.x * c - v.y * s, v.x * s + v.y * c, v.z); }

void cull() {
    gl_PointSize = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = vec3(0.0);
    vAlpha = 0.0;
}

void main() {
    if (uAlpha <= 0.002) { cull(); return; }

    float sizeMul = aA.x;
    float cm = aA.y;
    float ph = aA.z;
    float role = aA.w;
    vec3 p = position;
    float ang = uSpin * uTime + uPhase0;
    float bright = 1.0;
    vec3 col = mix(uColA, uColB, cm);
    float lifeA = 1.0;

    if (uType == 0) {
        // DNA: rotate about its long (x) axis, gentle breathing of the radius
        float k = 1.0 + 0.05 * sin(p.x * 0.7 + uTime * 0.5);
        p.yz *= k;
        p = rotX(p, ang);
        if (role < 0.5) col = uColA;
        else if (role < 1.5) col = uColB;
        else { col = mix(mix(uColA, uColB, cm), uColC, 0.45); bright = 0.7; }
        if (role < 1.5) bright = 0.85 + 0.3 * sin(p.x * 0.9 - uTime * 0.7 + role * 3.14);
        if (sizeMul > 2.0) { col = mix(col, uColC, 0.5); bright = 1.25; }
    } else if (uType == 1) {
        if (role > 2.5 && role < 3.5) {
            // tractor beam cone flowing slowly downward
            float v = fract(ph + uTime * 0.045);
            float r = 0.5 + v * 1.9;
            p = vec3(p.x * r, -0.25 - v * 6.5, p.z * r);
            lifeA = smoothstep(0.0, 0.1, v) * pow(1.0 - v, 1.3) * 0.38;
            col = mix(uColC, uColA, v);
        } else if (role > 1.5 && role < 2.5) {
            // rim lamps chase around the rim
            float chase = 0.5 + 0.5 * cos(ph * 4.0 - uTime * 1.9);
            bright = 0.15 + 1.9 * chase * chase * chase;
            col = mix(uColB, uColC, chase);
        } else if (role > 3.5) {
            col = mix(uColB, uColC, 0.35);
            bright = 0.8;
        } else if (role > 0.5) {
            col = mix(uColA, uColC, 0.5);
            bright = 0.7;
        } else {
            col = mix(uColA, uColB, 0.35 + 0.3 * cm) * 0.8;
            bright = 0.7;
        }
        p.y += 0.12 * sin(uTime * 0.8);
        p = rotZ(rotX(p, 0.07 * sin(uTime * 0.6)), 0.06 * sin(uTime * 0.45 + 1.0));
    } else if (uType == 2) {
        float len = length(p.xz);
        p = rotY(p, ang * 1.0 / (0.7 + len * 0.14));
        p += 0.3 * vec3(sin(uTime * 0.21 + ph * 6.2831), sin(uTime * 0.17 + ph * 9.0), cos(uTime * 0.19 + ph * 3.0));
        float t3 = cm * 3.0;
        col = t3 < 1.0 ? mix(uColA, uColB, t3) : (t3 < 2.0 ? mix(uColB, uColC, t3 - 1.0) : mix(uColC, uColA, t3 - 2.0));
        bright = 0.7 + 0.6 * ph;
    } else if (uType == 3) {
        p = rotY(p, ang);
        if (role > 0.5) {
            col = mix(uColC, uColA, 0.25);
            bright = 1.2;
        } else {
            col = mix(mix(uColC, uColA, smoothstep(0.0, 0.25, cm)), uColB, smoothstep(0.25, 1.0, cm));
            bright = 0.8 + 0.4 * ph * (1.0 - cm * 0.5);
        }
    } else if (uType == 4) {
        if (role < 0.5) {
            col = mix(uColC, uColA, 0.2);
            bright = 1.35;
            p += 0.02 * vec3(sin(uTime * 0.7 + ph * 6.28), cos(uTime * 0.6 + ph * 9.0), 0.0);
        } else {
            float s = fract(ph + uTime * 0.055);
            float w = 0.12 + 0.62 * s;
            p = vec3(p.x * w + 1.4 * s * s, p.y * w, -0.2 - s * 14.0);
            lifeA = smoothstep(0.0, 0.05, s) * pow(1.0 - s, 1.5);
            col = mix(mix(uColC, uColA, smoothstep(0.0, 0.25, s)), uColB, smoothstep(0.2, 1.0, s));
            sizeMul *= (1.0 - 0.55 * s);
        }
    } else {
        float k = ang;
        if (role < 0.5) p = rotY(rotX(p, k * 0.9), k * 0.35);
        else if (role < 1.5) p = rotZ(rotY(rotX(p, 1.2), -k * 0.8), k * 0.3);
        else if (role < 2.5) p = rotX(rotZ(rotY(p, 0.9), k * 0.6), -k * 0.4);
        if (role < 2.5) {
            col = role < 0.5 ? uColA : (role < 1.5 ? uColB : mix(uColA, uColB, 0.5));
            if (sizeMul > 2.0) { col = mix(col, uColC, 0.55); bright = 1.3; }
        } else {
            col = mix(uColC, uColA, 0.3);
            bright = 1.1 + 0.2 * sin(uTime * 0.9 + ph * 6.28);
            sizeMul *= 1.0 + 0.08 * sin(uTime * 0.7);
        }
    }

    vec3 worldPos = (modelMatrix * vec4(p, 1.0)).xyz;
    vec3 aw = worldPos - uAnchor; // anchor-relative (same frame as the particles' lyric corridor)
    float camDist = distance(worldPos, cameraPosition);
    float nearK = smoothstep(uNear.x, uNear.y, camDist);

    float inFrontBox = (1.0 - smoothstep(2.5, 3.8, abs(aw.x)))
                     * (1.0 - smoothstep(1.55, 2.55, abs(aw.y - 0.15)))
                     * smoothstep(-7.0, -5.6, aw.z)
                     * (1.0 - smoothstep(-1.1, -0.2, aw.z));
    float corridor = 1.0 - inFrontBox * uCorridor;

    float depthT = smoothstep(${SHOWPIECE_TUNING.distDim[0].toFixed(1)}, ${SHOWPIECE_TUNING.distDim[1].toFixed(1)}, camDist);
    vAlpha = uBaseAlpha * uAlpha * lifeA * nearK * corridor * uAudio * min(bright, 1.4)
           * ${SHOWPIECE_TUNING.intensity.toFixed(3)} * mix(1.0, ${SHOWPIECE_TUNING.distAlphaMin.toFixed(3)}, depthT);
    if (vAlpha < 0.003) { cull(); return; }

    vec4 mv = viewMatrix * vec4(worldPos, 1.0);
    if (mv.z >= -0.05) { cull(); return; }

    float sizeWorld = uSizeBase * mix(1.0, uScale, 0.7) * sizeMul * mix(0.35, 1.0, nearK) * mix(1.0, ${SHOWPIECE_TUNING.distSizeMin.toFixed(3)}, depthT);
    float px = sizeWorld * uViewportH * projectionMatrix[1][1] * 0.5 / (-mv.z);
    gl_PointSize = clamp(px, 1.4, uMaxPx);
    gl_Position = projectionMatrix * mv;
    vec3 vc = col * min(bright, 1.2);
    float lum = dot(vc, vec3(0.299, 0.587, 0.114));
    vec3 farCol = vec3(${SHOWPIECE_TUNING.farTint.map((v) => v.toFixed(3)).join(', ')}) * (lum * 1.6 + 0.12);
    vc = mix(vc, farCol, depthT * ${SHOWPIECE_TUNING.farTintMix.toFixed(3)});
    vc *= mix(1.0, ${SHOWPIECE_TUNING.distDarken.toFixed(3)}, depthT);
    vColor = min(vc, vec3(${SHOWPIECE_TUNING.colorCap.toFixed(3)}));
}
`;

const SHOWPIECE_FRAG = /* glsl */ `
precision highp float;
uniform float uSoft;
uniform float uCore;
varying vec3 vColor;
varying float vAlpha;

void main() {
    vec2 pt = gl_PointCoord - vec2(0.5);
    float r = length(pt);
    if (r > 0.5) discard;
    float soft = pow(clamp(1.0 - r * 2.0, 0.0, 1.0), uSoft);
    float core = exp(-r * r * 26.0) * uCore;
    float a = min(0.95, vAlpha * (soft * 0.75 + core));
    if (a < 0.003) discard;
    gl_FragColor = vec4(min(vColor, vec3(${SHOWPIECE_TUNING.colorCap.toFixed(3)})), min(a, 0.6));
}
`;

// ---------------------------------------------------------------------------------------------
// Spawner state
// ---------------------------------------------------------------------------------------------
interface Slot {
    active: boolean;
    age: number;
    total: number;      // total travel time (s)
    uAim: number;       // path fraction of aim point
    bend: number;       // amplitude before aim
    p0: THREE.Vector3;
    p1: THREE.Vector3;
    perp: THREE.Vector3;
    scale: number;
}

const _tmpA = new THREE.Vector3();
const _tmpB = new THREE.Vector3();
const _tmpC = new THREE.Vector3();
const _tmpQ = new THREE.Quaternion();
const _X = new THREE.Vector3(1, 0, 0);
const _Y = new THREE.Vector3(0, 1, 0);
const _Z = new THREE.Vector3(0, 0, 1);
const _themeTmp = new THREE.Color();
const _white = new THREE.Color('#ffffff');

const lerpR = (r: readonly [number, number], t: number): number => r[0] + (r[1] - r[0]) * t;

export interface SpatialPulseShowpiecesProps {
    active: boolean;
    paused?: boolean;
    staticMode?: boolean;
    calmTarget?: number;
    audioPower?: MotionValue<number>;
    audioBands?: AudioBands;
    anchorRef: React.MutableRefObject<{ initialized: boolean; pos: THREE.Vector3 }>;
    colors: { primary: THREE.Color; accent: THREE.Color; secondary: THREE.Color };
}

const ShowpieceStage: React.FC<SpatialPulseShowpiecesProps & { onIdle: () => void }> = ({
    active, paused = false, staticMode = false, calmTarget = 1, audioPower, audioBands, anchorRef, colors, onIdle,
}) => {
    const T = SHOWPIECE_TUNING;
    const groupRef = useRef<THREE.Group>(null);
    const meshRefs = useRef<Array<THREE.Points | null>>([]);

    const shared = useMemo(() => ({
        uViewportH: { value: 1440 },
        uAudio: { value: 1 },
        uAnchor: { value: new THREE.Vector3() },
        uNear: { value: new THREE.Vector2(T.nearFade[0], T.nearFade[1]) },
        uCorridor: { value: T.corridorStrength },
    }), [T]);

    const geoms = useMemo(() => {
        const rnd = makeRng(T.seed);
        return [buildDna(rnd), buildUfo(rnd), buildNebula(rnd), buildGalaxy(rnd), buildComet(rnd), buildGyro(rnd)];
    }, [T]);

    const mats = useMemo(() => T.types.map((tp, i) => new THREE.ShaderMaterial({
        vertexShader: SHOWPIECE_VERT,
        fragmentShader: SHOWPIECE_FRAG,
        uniforms: {
            uType: { value: i },
            uTime: { value: 0 },
            uSpin: { value: 0.1 },
            uPhase0: { value: 0 },
            uScale: { value: 1 },
            uAlpha: { value: 0 },
            uBaseAlpha: { value: tp.alpha },
            uSizeBase: { value: tp.size },
            uMaxPx: { value: tp.maxPx },
            uSoft: { value: tp.soft },
            uCore: { value: tp.core },
            uColA: { value: new THREE.Color('#22d3ee') },
            uColB: { value: new THREE.Color('#e879f9') },
            uColC: { value: new THREE.Color('#ffffff') },
            ...shared,
        },
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: true,
        toneMapped: false,
    })), [T, shared]);

    useEffect(() => () => {
        geoms.forEach(g => g.dispose());
        mats.forEach(m => m.dispose());
    }, [geoms, mats]);

    const slots = useMemo<Slot[]>(() => Array.from({ length: TYPE_COUNT }, () => ({
        active: false, age: 0, total: 1, uAim: 0.5, bend: 0,
        p0: new THREE.Vector3(), p1: new THREE.Vector3(), perp: new THREE.Vector3(), scale: 1,
    })), []);

    const st = useRef({
        weight: 0,
        calm: 1,
        clock: 0,
        nextSpawn: T.firstSpawnDelay as number,
        counter: 0,
        lastType: -1,
        lastPalette: -1,
        bass: 0,
        wasActive: false,
    });

    const spawn = (clock: number, camLocal: THREE.Vector3, camY: number): void => {
        const s = st.current;
        s.counter += 1;
        const n = s.counter;
        const rnd = makeRng((T.seed ^ Math.imul(n, 0x9e3779b1)) >>> 0);

        // choose a free type, avoid the last one if possible
        const free: number[] = [];
        for (let i = 0; i < TYPE_COUNT; i += 1) if (!slots[i]!.active) free.push(i);
        if (free.length === 0) return;
        let pool = free.filter(i => i !== s.lastType);
        if (pool.length === 0) pool = free;
        const type = pool[Math.floor(rnd() * pool.length) % pool.length]!;
        s.lastType = type;
        const slot = slots[type]!;
        const tp = T.types[type]!;

        // start point
        const dirY = (rnd() * 2 - 1) * 0.55;
        const az = rnd() * Math.PI * 2;
        const ring = Math.sqrt(1 - dirY * dirY);
        const dist0 = lerpR(T.spawnDist, rnd());
        slot.p0.set(Math.cos(az) * ring * dist0, dirY * dist0, Math.sin(az) * ring * dist0);

        // aim
        const through = rnd() < T.throughChance;
        _tmpA.copy(camLocal);
        void camY;
        if (through) {
            _tmpA.x += (rnd() * 2 - 1) * T.throughJitter;
            _tmpA.y += (rnd() * 2 - 1) * T.throughJitter * 0.7;
            _tmpA.z += (rnd() * 2 - 1) * T.throughJitter;
        } else {
            _tmpB.copy(_tmpA).sub(slot.p0).normalize();
            _tmpC.crossVectors(_tmpB, _Y);
            if (_tmpC.lengthSq() < 1e-4) _tmpC.set(1, 0, 0);
            _tmpC.normalize();
            const off = lerpR(T.sideOffset, rnd());
            const roll = rnd() * Math.PI * 2;
            // offset vector in the plane perpendicular to the path (side or above/below)
            _tmpA.addScaledVector(_tmpC, Math.cos(roll) * off);
            _tmpA.y += Math.sin(roll) * off * 0.6 + (rnd() < 0.5 ? 1 : -0.2) * 2;
        }
        // path: p0 -> aim -> continue to despawn radius
        _tmpB.copy(_tmpA).sub(slot.p0);
        const d0 = _tmpB.length();
        _tmpB.divideScalar(Math.max(d0, 1e-3));
        const d1 = lerpR(T.despawnDist, rnd());
        slot.p1.copy(_tmpA).addScaledVector(_tmpB, d1);
        const speed = lerpR(T.speed, rnd());
        slot.total = (d0 + d1) / speed;
        slot.uAim = d0 / (d0 + d1);
        slot.bend = lerpR(T.bendAmp, rnd()) * (rnd() < 0.5 ? -1 : 1);
        _tmpC.crossVectors(_tmpB, _Y);
        if (_tmpC.lengthSq() < 1e-4) _tmpC.set(1, 0, 0);
        _tmpC.normalize();
        _tmpA.crossVectors(_tmpC, _tmpB).normalize(); // second perpendicular
        const bendRoll = rnd() * Math.PI * 2;
        slot.perp.copy(_tmpC).multiplyScalar(Math.cos(bendRoll)).addScaledVector(_tmpA, Math.sin(bendRoll));
        slot.age = 0;
        slot.active = true;
        slot.scale = lerpR(tp.scale as unknown as readonly [number, number], Math.pow(rnd(), 1.3));

        // orientation (path dir = _tmpB)
        const mesh = meshRefs.current[type];
        if (mesh) {
            if (type === TYPE_COMET) {
                _tmpQ.setFromUnitVectors(_Z, _tmpB);
            } else if (type === TYPE_DNA) {
                // long axis roughly perpendicular to the path so it reads as a helix
                _tmpC.crossVectors(_tmpB, _Y);
                if (_tmpC.lengthSq() < 1e-4) _tmpC.set(1, 0, 0);
                _tmpC.normalize().applyAxisAngle(_tmpB, rnd() * Math.PI);
                _tmpQ.setFromUnitVectors(_X, _tmpC);
            } else if (type === TYPE_GALAXY) {
                // disc normal tilted 35-70 deg from the line of sight
                _tmpC.crossVectors(_tmpB, _Y).normalize();
                _tmpA.copy(_tmpB).applyAxisAngle(_tmpC, ((35 + rnd() * 35) * Math.PI) / 180);
                _tmpA.applyAxisAngle(_tmpB, rnd() * Math.PI * 2);
                _tmpQ.setFromUnitVectors(_Y, _tmpA);
            } else if (type === TYPE_UFO) {
                _tmpA.set((rnd() - 0.5) * 0.25, 1, (rnd() - 0.5) * 0.25).normalize();
                _tmpQ.setFromUnitVectors(_Y, _tmpA);
            } else {
                _tmpA.set(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
                _tmpQ.setFromUnitVectors(_Y, _tmpA);
            }
            mesh.quaternion.copy(_tmpQ);
            mesh.scale.setScalar(slot.scale);
        }

        // colours: fixed vivid palette mixed with the theme
        let pi = Math.floor(rnd() * T.palettes.length);
        if (pi === s.lastPalette) pi = (pi + 1) % T.palettes.length;
        s.lastPalette = pi;
        const pal = T.palettes[pi]!;
        const u = mats[type]!.uniforms;
        const flip = rnd() < 0.5;
        _themeTmp.copy(colors.primary);
        (u.uColA!.value as THREE.Color).set(pal[flip ? 1 : 0]).lerp(_themeTmp, T.themeMix);
        _themeTmp.copy(colors.accent);
        (u.uColB!.value as THREE.Color).set(pal[flip ? 0 : 1]).lerp(_themeTmp, T.themeMix);
        _themeTmp.copy(colors.secondary);
        (u.uColC!.value as THREE.Color).set(pal[2]).lerp(_themeTmp, T.themeMix * 0.6).lerp(_white, 0.08);
        for (const k of ['uColA', 'uColB', 'uColC']) {
            const c = u[k]!.value as THREE.Color;
            c.getHSL(_hslTmp);
            c.setHSL(_hslTmp.h, Math.min(1, _hslTmp.s * T.satMul), _hslTmp.l * T.lightMul);
        }
        u.uSpin!.value = lerpR(T.spin, rnd()) * (rnd() < 0.5 ? -1 : 1);
        u.uPhase0!.value = rnd() * Math.PI * 2;
        u.uScale!.value = slot.scale;
        u.uTime!.value = 0;

        s.nextSpawn = clock + lerpR(T.spawnDelay, rnd());
    };

    useFrame((state, delta) => {
        const dt = Math.min(Math.max(delta, 0.001), 0.1);
        const s = st.current;
        const g = groupRef.current;
        s.weight = THREE.MathUtils.damp(s.weight, active ? 1 : 0, 4.0, dt);
        s.calm = THREE.MathUtils.damp(s.calm, calmTarget, 3.2, dt);

        if (!active && s.weight < 0.003) {
            for (const sl of slots) sl.active = false;
            onIdle();
            return;
        }
        if (!g) return;
        const frozen = paused || staticMode;
        const step = staticMode ? 0 : dt * (paused ? 0.22 : 1.0);

        const anchor = anchorRef.current.pos;
        g.position.copy(anchor);
        shared.uAnchor.value.copy(anchor);
        shared.uViewportH.value = Math.max(720, state.size.height * state.gl.getPixelRatio());

        // audio: heavily smoothed bass only (brightness swell, never motion)
        const rawBass = !frozen && audioBands ? audioBands.bass.get() / 255
            : (!frozen && audioPower ? audioPower.get() / 255 : 0);
        s.bass = THREE.MathUtils.damp(s.bass, Math.min(1, rawBass), T.audioDamp, dt);
        shared.uAudio.value = 1 + T.audioGain * s.bass;

        if (step > 0) s.clock += step;

        // spawner
        if (active && step > 0) {
            let alive = 0;
            for (const sl of slots) if (sl.active) alive += 1;
            if (s.clock >= s.nextSpawn && alive < T.maxAlive) {
                state.camera.getWorldPosition(_tmpA);
                _tmpA.sub(anchor);
                spawn(s.clock, _tmpA, 0);
            } else if (s.clock >= s.nextSpawn) {
                s.nextSpawn = s.clock + 2;
            }
        }

        const wc = s.weight * s.calm;
        for (let i = 0; i < TYPE_COUNT; i += 1) {
            const sl = slots[i]!;
            const mesh = meshRefs.current[i];
            if (!mesh) continue;
            if (!sl.active) { mesh.visible = false; continue; }
            sl.age += step;
            if (sl.age >= sl.total) { sl.active = false; mesh.visible = false; continue; }
            const u = sl.age / sl.total;
            // S-curve lateral bend: zero at start and at the aim point, C1 continuous
            let bend: number;
            if (u <= sl.uAim) bend = sl.bend * Math.sin((Math.PI * u) / Math.max(sl.uAim, 1e-3));
            else bend = -sl.bend * ((1 - sl.uAim) / Math.max(sl.uAim, 0.05)) * Math.sin((Math.PI * (u - sl.uAim)) / Math.max(1 - sl.uAim, 1e-3));
            mesh.position.lerpVectors(sl.p0, sl.p1, u).addScaledVector(sl.perp, bend);
            const fadeIn = THREE.MathUtils.smootherstep(sl.age, 0, T.fadeIn);
            const fadeOut = THREE.MathUtils.smootherstep(sl.total - sl.age, 0, T.fadeOut);
            const mat = mats[i]!;
            mat.uniforms.uTime!.value = sl.age;
            mat.uniforms.uAlpha!.value = fadeIn * fadeOut * wc;
            mesh.visible = true;
        }
    });

    return (
        <group ref={groupRef} name="spatial-pulse-showpieces">
            {geoms.map((geom, i) => (
                <points
                    key={T.types[i]!.name}
                    ref={(el: THREE.Points | null) => { meshRefs.current[i] = el; if (el) el.visible = false; }}
                    geometry={geom}
                    material={mats[i]}
                    renderOrder={-84}
                    frustumCulled={false}
                />
            ))}
        </group>
    );
};

/** Mount point: keeps GPU resources only while the pulse-particles background is active/fading. */
export const SpatialPulseShowpieces: React.FC<SpatialPulseShowpiecesProps> = props => {
    const [mounted, setMounted] = useState(props.active);
    useEffect(() => {
        if (props.active) setMounted(true);
    }, [props.active]);
    if (!mounted) return null;
    return <ShowpieceStage {...props} onIdle={() => setMounted(false)} />;
};
