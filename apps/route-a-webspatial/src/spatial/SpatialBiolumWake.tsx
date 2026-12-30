import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import {
    GLSL_LYRIC_CORRIDOR_FN,
    type SpatialLazyEnvLayerProps,
} from './spatialEnvTypes';

// src/spatial/SpatialBiolumWake.tsx
// Tier 4 of "深海迷航" (pulse-particles) 360° WebXR background:
// Zero-GC 4,200-particle ring-buffer dissolving bioluminescent wake trail pool.
// Strictly 1 Draw Call (THREE.Points, renderOrder = -86), anchored at world origin (0, 0, 0)
// so detached bioluminescent spores remain suspended in the water column where creatures swam past.

const WAKE_CAPACITY = 4200;
const WAKE_SEED = 20261215;
const WAKE_SRGB_CAP = 0.64;
const WAKE_ALPHA_CAP = 0.36;

interface WakePoolResources {
    geometry: THREE.BufferGeometry;
    posAttr: THREE.BufferAttribute;
    velAttr: THREE.BufferAttribute;
    metaAttr: THREE.BufferAttribute;
    posArr: Float32Array;
    velArr: Float32Array;
    metaArr: Float32Array;
}

const seeded01 = (i: number, salt: number): number => {
    let x = Math.imul(i + 1, 374761393) ^ Math.imul(salt + 1, 668265263);
    x = (x ^ (x >>> 13)) * 1274126177;
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
};

function buildWakePoolResources(): WakePoolResources {
    const posArr = new Float32Array(WAKE_CAPACITY * 3);
    const velArr = new Float32Array(WAKE_CAPACITY * 3);
    const metaArr = new Float32Array(WAKE_CAPACITY * 4);
    const seedArr = new Float32Array(WAKE_CAPACITY);

    for (let i = 0; i < WAKE_CAPACITY; i += 1) {
        const m4 = i * 4;
        metaArr[m4] = -1000.0; // birthTime (culled until emitted)
        metaArr[m4 + 1] = 1.0; // lifeDuration
        metaArr[m4 + 2] = 0.2; // baseSize
        metaArr[m4 + 3] = 0.0; // colorRole
        seedArr[i] = seeded01(i, WAKE_SEED);
    }

    const posAttr = new THREE.BufferAttribute(posArr, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const velAttr = new THREE.BufferAttribute(velArr, 3);
    velAttr.setUsage(THREE.DynamicDrawUsage);
    const metaAttr = new THREE.BufferAttribute(metaArr, 4);
    metaAttr.setUsage(THREE.DynamicDrawUsage);
    const seedAttr = new THREE.BufferAttribute(seedArr, 1);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', posAttr);
    geometry.setAttribute('aWakeVel', velAttr);
    geometry.setAttribute('aWakeMeta', metaAttr);
    geometry.setAttribute('aWakeSeed', seedAttr);

    return {
        geometry,
        posAttr,
        velAttr,
        metaAttr,
        posArr,
        velArr,
        metaArr,
    };
}

const markRingUpload = (
    attr: THREE.BufferAttribute,
    startIndex: number,
    writtenCount: number,
): void => {
    const itemSize = attr.itemSize;
    attr.clearUpdateRanges();
    if (writtenCount >= WAKE_CAPACITY) {
        attr.addUpdateRange(0, WAKE_CAPACITY * itemSize);
    } else {
        const firstSpan = Math.min(writtenCount, WAKE_CAPACITY - startIndex);
        attr.addUpdateRange(startIndex * itemSize, firstSpan * itemSize);
        const wrappedSpan = writtenCount - firstSpan;
        if (wrappedSpan > 0) {
            attr.addUpdateRange(0, wrappedSpan * itemSize);
        }
    }
    attr.needsUpdate = true;
};

const WAKE_VERT = /* glsl */ `
attribute vec3 aWakeVel;
attribute vec4 aWakeMeta; // (birthTime, lifeDuration, baseSize, colorRole)
attribute float aWakeSeed;

uniform float uTime;
uniform float uVisibility;
uniform float uViewportH;
uniform vec3 uAnchor;
uniform vec3 uThemePrimary;
uniform vec3 uThemeSecondary;
uniform vec3 uThemeAccent;
uniform vec3 uBioCyan;
uniform vec3 uBioViolet;
uniform vec3 uBioEmerald;
uniform vec3 uBioAmber;
uniform vec3 uBioRose;

varying vec3 vColor;
varying float vAlpha;
varying float vCore;

${GLSL_LYRIC_CORRIDOR_FN}

void cullPoint() {
    vColor = vec3(0.0);
    vAlpha = 0.0;
    vCore = 0.0;
    gl_PointSize = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}

// 3D multi-frequency underwater curl-eddy turbulence (divergence-free trigonometric stream field)
vec3 curlEddy3D(vec3 p, float age, float seed) {
    float ph = seed * 6.2831853;
    float t1 = age * 0.48 + ph;
    float t2 = age * 0.86 - ph * 1.37;
    vec3 q = p + vec3(sin(t1 * 0.72), cos(t1 * 0.61), sin(t2 * 0.54)) * 0.42;

    float cx = cos(q.y * 1.35 + t1) * sin(q.z * 1.15 - t2)
             - sin(q.z * 1.95 + t2 * 0.80) * 0.52;
    float cy = cos(q.z * 1.25 - t1 * 0.90) * sin(q.x * 1.30 + t2)
             - sin(q.x * 1.85 - t1 * 0.70) * 0.48;
    float cz = cos(q.x * 1.40 + t2 * 0.85) * sin(q.y * 1.20 + t1)
             - sin(q.y * 1.90 + t2 * 0.60) * 0.52;
    return vec3(cx, cy, cz) * 0.54;
}

vec3 evalBioPalette(float role) {
    float r = clamp(role, 0.0, 4.0);
    if (r < 1.0) return mix(uBioCyan, uBioViolet, r);
    if (r < 2.0) return mix(uBioViolet, uBioEmerald, r - 1.0);
    if (r < 3.0) return mix(uBioEmerald, uBioAmber, r - 2.0);
    return mix(uBioAmber, uBioRose, r - 3.0);
}

void main() {
    float birthTime = aWakeMeta.x;
    float lifeDuration = aWakeMeta.y;
    float baseSize = aWakeMeta.z;
    float colorRole = aWakeMeta.w;

    float age = uTime - birthTime;
    if (age < 0.0 || age >= lifeDuration || uVisibility <= 0.002) {
        cullPoint();
        return;
    }

    float t01 = clamp(age / max(lifeDuration, 0.1), 0.0, 1.0);

    // Decelerating slipstream drag + 3D underwater curl-eddy turbulence + gentle upward thermal buoyancy
    vec3 worldPos = position
        + aWakeVel * ((1.0 - exp(-age * 0.90)) * 1.10)
        + curlEddy3D(position * 0.20, age, aWakeSeed) * (0.38 + 1.75 * t01)
        + vec3(0.0, age * 0.075, 0.0);

    vec4 mvPos = modelViewMatrix * vec4(worldPos, 1.0);
    if (mvPos.z >= -0.15) {
        cullPoint();
        return;
    }

    float camDist = length(mvPos.xyz);
    float nearFade = smoothstep(0.55, 1.50, camDist);
    if (nearFade <= 0.002) {
        cullPoint();
        return;
    }

    float farFade = 1.0 - smoothstep(46.0, 74.0, camDist);
    float corridor = evalLyricCorridorClearance(worldPos - uAnchor, 0.78);
    float lifeAlpha = smoothstep(0.0, 0.06, t01) * pow(max(1.0 - t01, 1e-5), 1.85);
    float alpha = min(lifeAlpha * uVisibility * corridor * nearFade * farFade * 0.44, ${WAKE_ALPHA_CAP.toFixed(2)});
    if (alpha <= 0.0015) {
        cullPoint();
        return;
    }

    // Spore puff expansion & softening over lifetime (Dual-4K Micro-OLED PPD calibrated)
    float worldSize = baseSize * (0.85 + 1.45 * t01);
    float effVH = min(uViewportH, 1600.0) + max(0.0, uViewportH - 1600.0) * 0.25;
    float px = worldSize * effVH * projectionMatrix[1][1] * 0.5 / max(-mvPos.z, 0.25);
    gl_PointSize = clamp(px, 2.0, 24.0);
    gl_Position = projectionMatrix * mvPos;

    // 5-stop bioluminescent palette blended 22% with vibrant theme colors, cooling toward deep abyssal indigo
    vec3 bioCol = evalBioPalette(colorRole);
    float themePick = fract(aWakeSeed * 3.17 + colorRole * 0.23);
    vec3 themeCol = themePick < 0.34
        ? uThemePrimary
        : (themePick < 0.67 ? uThemeAccent : uThemeSecondary);
    vec3 birthCol = mix(bioCol, themeCol, 0.22);
    vec3 abyssIndigo = vec3(0.055, 0.13, 0.26);
    vec3 cooledCol = mix(birthCol, abyssIndigo, smoothstep(0.06, 1.0, t01));

    vColor = cooledCol;
    vAlpha = alpha;
    vCore = (1.0 - smoothstep(0.0, 0.65, t01)) * 0.45;
}
`;

const WAKE_FRAG = /* glsl */ `
precision highp float;

varying vec3 vColor;
varying float vAlpha;
varying float vCore;

void main() {
    if (vAlpha <= 0.0015) discard;

    vec2 p = gl_PointCoord - vec2(0.5);
    float r2 = dot(p, p);
    if (r2 >= 0.25) discard;

    // Born as a crisp bioluminescent spark, melting into a soft velvety spore cloud — pure FMA (zero EFU)
    float t = 1.0 - r2 * 4.0;
    float t2 = t * t;
    float halo = t2 * (0.62 + 0.38 * t);
    float spark = t2 * t2 * t2;
    float shape = halo * (0.76 + 0.24 * (1.0 - vCore)) + spark * vCore * 1.45;

    float a = min(vAlpha * shape, ${WAKE_ALPHA_CAP.toFixed(2)});
    if (a <= 0.0012) discard;

    vec3 sparkTint = mix(vColor, vec3(0.84, 0.95, 1.0), 0.32);
    vec3 col = vColor * (0.84 + 0.30 * halo) + sparkTint * spark * vCore * 0.85;

    gl_FragColor = vec4(col, a);
    #include <colorspace_fragment>
    gl_FragColor.rgb = min(gl_FragColor.rgb, vec3(${WAKE_SRGB_CAP.toFixed(2)}));
}
`;

interface WakeRingState {
    cursor: number;
    rng: number;
}

const nextWakeRnd = (rs: WakeRingState): number => {
    const s = (rs.rng + 0x6d2b79f5) >>> 0;
    rs.rng = s;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

interface BiolumWakeStageProps extends SpatialLazyEnvLayerProps {
    onIdle: () => void;
}

const BiolumWakeStage: React.FC<BiolumWakeStageProps> = ({ active, envRef, onIdle }) => {
    const pointsRef = useRef<THREE.Points>(null);

    const pool = useMemo(() => buildWakePoolResources(), []);

    const uniforms = useMemo(
        () => ({
            uTime: { value: envRef.current.uTime },
            uVisibility: { value: envRef.current.weights.pulseParticles * envRef.current.calmScale },
            uViewportH: { value: envRef.current.viewportHeight },
            uAnchor: { value: envRef.current.anchorPos.clone() },
            uThemePrimary: { value: envRef.current.vibrantColors.primary.clone() },
            uThemeSecondary: { value: envRef.current.vibrantColors.secondary.clone() },
            uThemeAccent: { value: envRef.current.vibrantColors.accent.clone() },
            uBioCyan: { value: new THREE.Color('#52b8d8') },
            uBioViolet: { value: new THREE.Color('#8d72d6') },
            uBioEmerald: { value: new THREE.Color('#3fb89e') },
            uBioAmber: { value: new THREE.Color('#d68866') },
            uBioRose: { value: new THREE.Color('#d46a84') },
        }),
        [envRef],
    );

    const material = useMemo(
        () =>
            new THREE.ShaderMaterial({
                vertexShader: WAKE_VERT,
                fragmentShader: WAKE_FRAG,
                uniforms,
                transparent: true,
                blending: THREE.AdditiveBlending,
                depthWrite: false,
                depthTest: true,
                toneMapped: false,
            }),
        [uniforms],
    );

    const ringStateRef = useRef<WakeRingState>({
        cursor: 0,
        rng: 0x9e3779b9 >>> 0,
    });

    useEffect(
        () => () => {
            pool.geometry.dispose();
            material.dispose();
        },
        [pool, material],
    );

    // Default priority 0: runs strictly AFTER priority -10 (host reset) and -5 (creature wake producers).
    useFrame(() => {
        const env = envRef.current;
        const weight = env.weights.pulseParticles;

        if (!active && weight < 0.003) {
            onIdle();
            return;
        }

        const pts = pointsRef.current;
        if (!pts) return;

        const visibility = THREE.MathUtils.clamp(weight * env.calmScale, 0, 1);
        pts.visible = visibility > 0.001;

        uniforms.uTime.value = env.uTime;
        uniforms.uVisibility.value = visibility;
        uniforms.uViewportH.value = env.viewportHeight;
        uniforms.uAnchor.value.copy(env.anchorPos);
        uniforms.uThemePrimary.value.copy(env.vibrantColors.primary);
        uniforms.uThemeSecondary.value.copy(env.vibrantColors.secondary);
        uniforms.uThemeAccent.value.copy(env.vibrantColors.accent);

        const activeCount = env.wakeBus.activeCount;
        if (env.isFrozen || weight <= 0.01 || activeCount <= 0) {
            return;
        }

        const rs = ringStateRef.current;
        const { posArr, velArr, metaArr, posAttr, velAttr, metaAttr } = pool;
        const slots = env.wakeBus.slots;
        const now = env.uTime;

        const startCursor = rs.cursor;
        let emittedCount = 0;

        for (let i = 0; i < activeCount; i += 1) {
            const slot = slots[i];
            if (!slot) continue;
            const spawnCount = Math.min(Math.max(0, Math.floor(slot.count)), 16);
            if (spawnCount <= 0) continue;

            const sx = slot.pos.x;
            const sy = slot.pos.y;
            const sz = slot.pos.z;
            const vx = slot.vel.x;
            const vy = slot.vel.y;
            const vz = slot.vel.z;
            const spread = Math.max(0, slot.spread);
            const sizeMul = THREE.MathUtils.clamp(slot.sizeMul, 0.35, 3.2);
            const colorRole = THREE.MathUtils.clamp(slot.colorRole, 0, 4);

            for (let k = 0; k < spawnCount; k += 1) {
                const idx = rs.cursor;
                rs.cursor = (idx + 1) % WAKE_CAPACITY;

                // Uniform random offset inside a sphere of radius `spread`
                const u = nextWakeRnd(rs) * 2.0 - 1.0;
                const theta = nextWakeRnd(rs) * Math.PI * 2.0;
                const sinPhi = Math.sqrt(Math.max(0, 1.0 - u * u));
                const rScale = spread * Math.cbrt(nextWakeRnd(rs));

                const i3 = idx * 3;
                posArr[i3] = sx + sinPhi * Math.cos(theta) * rScale;
                posArr[i3 + 1] = sy + u * rScale;
                posArr[i3 + 2] = sz + sinPhi * Math.sin(theta) * rScale;

                const velScale = 0.20 + nextWakeRnd(rs) * 0.18;
                velArr[i3] = vx * velScale + (nextWakeRnd(rs) - 0.5) * 0.24;
                velArr[i3 + 1] = vy * velScale + (nextWakeRnd(rs) - 0.5) * 0.18;
                velArr[i3 + 2] = vz * velScale + (nextWakeRnd(rs) - 0.5) * 0.24;

                const i4 = idx * 4;
                metaArr[i4] = now;
                metaArr[i4 + 1] = 4.6 + nextWakeRnd(rs) * 3.8; // 4.6s..8.4s
                metaArr[i4 + 2] = (0.14 + nextWakeRnd(rs) * 0.24) * sizeMul;
                metaArr[i4 + 3] = colorRole;

                emittedCount += 1;
            }
        }

        if (emittedCount > 0) {
            markRingUpload(posAttr, startCursor, emittedCount);
            markRingUpload(velAttr, startCursor, emittedCount);
            markRingUpload(metaAttr, startCursor, emittedCount);
        }
    });

    return (
        <points
            ref={pointsRef}
            name="spatial-biolum-wake"
            geometry={pool.geometry}
            material={material}
            renderOrder={-86}
            frustumCulled={false}
        />
    );
};

/** Lazy GPU mount wrapper: zero VRAM / zero draw calls when inactive and faded out. */
export const SpatialBiolumWake: React.FC<SpatialLazyEnvLayerProps> = (props) => {
    const [mounted, setMounted] = useState(props.active);

    useEffect(() => {
        if (props.active) setMounted(true);
    }, [props.active]);

    if (!mounted) return null;
    return <BiolumWakeStage {...props} onIdle={() => setMounted(false)} />;
};
