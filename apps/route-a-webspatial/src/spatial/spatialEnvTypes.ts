import type React from 'react';
import type * as THREE from 'three';

// src/spatial/spatialEnvTypes.ts
// Shared frame-state contract and Micro-OLED eye-comfort luminance guardrails
// for PICO Space Pro (PICO OS 6) 360° WebXR spatial background layers.

export const SPATIAL_ENV_RIPPLE_SLOTS_PER_BAND = 3;
export const SPATIAL_ENV_RIPPLE_BAND_COUNT = 3;
export const SPATIAL_ENV_RIPPLE_COUNT =
    SPATIAL_ENV_RIPPLE_BAND_COUNT * SPATIAL_ENV_RIPPLE_SLOTS_PER_BAND; // 9 live wave-packet slots

/** Maximum simultaneous per-frame bioluminescent wake emission sockets across all creatures */
export const SPATIAL_WAKE_MAX_EMITTERS = 24;

/** Live world-space colossal leviathan repulsion spheres (head, torso, tail) for fish-school parting */
export const SPATIAL_COLOSSUS_REPEL_SLOTS = 3;

export interface SpatialWakeEmitterSlot {
    /** World-space emission position (fin tip, tail fluke, tentacle tip, blowhole) */
    pos: THREE.Vector3;
    /** World-space initial slipstream drift velocity (m/s) */
    vel: THREE.Vector3;
    /** Base world size multiplier for shed spore puffs (0.5..2.8) */
    sizeMul: number;
    /** Bioluminescent color role in [0..4] (0=cyan, 1=violet, 2=emerald, 3=amber, 4=rose) */
    colorRole: number;
    /** Initial random scatter radius around socket (m) */
    spread: number;
    /** Number of spores to shed from this socket this frame (1..5) */
    count: number;
}

/**
 * Dual-4K Micro-OLED (#000000 pure black) eye-comfort luminance guardrails.
 * Enforced across all spatial VR backgrounds to preserve dark adaptation and lyric legibility.
 */
export const MICRO_OLED_COMFORT_LIMITS = {
    /** Large-area nebula/aurora veil per-channel RGB ceiling */
    veilColorCap: 0.48,
    /** Large-area veil alpha ceiling */
    veilAlphaCap: 0.34,
    /** Thin silk filament & particle bright core RGB ceiling */
    coreColorCap: 0.65,
    /** Soft halo / glow pass RGB ceiling */
    glowColorCap: 0.54,
    /** Soft halo / glow pass alpha ceiling */
    glowAlphaCap: 0.11,
    /** Theme palette HSL saturation clamp range */
    paletteSat: [0.28, 0.50] as const,
    /** Theme palette HSL lightness clamp range */
    paletteLight: [0.32, 0.50] as const,
    /** Maximum theme color blend weight against deep-space base palette */
    themeMixWeight: 0.26,
} as const;

/**
 * Shared GLSL helper snippet for central lyric corridor clearance
 * (|x| < 3.8m, |y - 0.15| < 2.55m, z in [-7.0m, -0.2m] in anchor-relative coordinates).
 */
export const GLSL_LYRIC_CORRIDOR_FN = /* glsl */ `
float evalLyricCorridorClearance(vec3 anchorRelPos, float strength) {
    float inFrontBox = (1.0 - smoothstep(2.5, 3.8, abs(anchorRelPos.x)))
                     * (1.0 - smoothstep(1.55, 2.55, abs(anchorRelPos.y - 0.15)))
                     * smoothstep(-7.0, -5.6, anchorRelPos.z)
                     * (1.0 - smoothstep(-1.1, -0.2, anchorRelPos.z));
    return 1.0 - inFrontBox * strength;
}
`;

export interface SpatialEnvSharedState {
    /** Monotonically advancing environment time (s), slowed on pause (0.22x), frozen in staticMode */
    uTime: number;
    /** Effective environment time step this frame (s) */
    timeStep: number;
    /** Clamped raw frame delta (s), always > 0 for smooth weight damping even when paused/static */
    rawDt: number;
    /** True when paused || staticMode (suppresses new audio/beat onset triggers) */
    isFrozen: boolean;
    paused: boolean;
    staticMode: boolean;
    /** Effective viewport pixel height (size.height * pixelRatio, >= 720) */
    viewportHeight: number;
    /** Damped focus-mode dimming factor (0.58 in 'still', 0.74 in 'lumiere', 1.0 otherwise) */
    calmScale: number;
    /** Incremented each time the playing song changes (triggers colossal formation morph) */
    songSeq: number;
    /** Deterministic unsigned 32-bit hash of the current song key */
    songHash: number;
    /** Smoothly damped [0..1] visibility weights per VR background mode */
    weights: {
        starry: number;
        auroraNebula: number;
        silkStrings: number;
        pulseParticles: number;
    };
    /** Room-locked spatial anchor origin (re-snaps only if camera walks > 6m away) */
    anchorPos: THREE.Vector3;
    /** Current frame world-space headset camera position */
    camPos: THREE.Vector3;
    /** Eye-comfort clamped deep-space theme colors (HSL S in [0.28, 0.50], L in [0.32, 0.50]) */
    colors: {
        primary: THREE.Color;
        accent: THREE.Color;
        secondary: THREE.Color;
    };
    /** Vibrant-but-safe theme colors for subtle star accents */
    vibrantColors: {
        primary: THREE.Color;
        accent: THREE.Color;
        secondary: THREE.Color;
    };
    /** Real-time tracked audio signals & onset flags (0/false when frozen) */
    audio: {
        rawPower: number;
        rawBass: number;
        rawMid: number;
        rawTreble: number;
        bassSustained: number;
        midSustained: number;
        trebleSustained: number;
        bassTransient: number;
        midTransient: number;
        trebleTransient: number;
        bassOnset: boolean;
        midOnset: boolean;
        trebleOnset: boolean;
        /** Monotonically incremented counter whenever a beat/downbeat or band onset fires */
        pulseSeq: number;
        /** Strength (0.15..1.45) of the latest pulseSeq trigger */
        pulseStrength: number;
        /** Band index (0=bass/downbeat, 1=mid/beat, 2=treble) of the latest pulseSeq trigger */
        pulseBand: 0 | 1 | 2;
    };
    /** 9-slot autonomous spherical wave-packet sources (xyz: unitSphereDir, w: birthTime) */
    partRippleSrc: THREE.Vector4[];
    /** 9-slot autonomous spherical wave-packet shapes (x: strength, y: speed, z: width, w: wavenumber) */
    partRippleShape: THREE.Vector4[];
    /** Per-frame zero-allocation bioluminescent wake emission bus (reset at priority -10, written at -5, consumed at 0) */
    wakeBus: {
        activeCount: number;
        slots: SpatialWakeEmitterSlot[];
    };
    /** Live world-space colossal leviathan repulsion spheres (head, torso, tail; xyz = worldPos, w = radius in meters, w <= 0 when inactive) */
    colossusRepel: THREE.Vector4[];
}

export const pushSpatialWakeEmitter = (
    env: SpatialEnvSharedState,
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    sizeMul: number,
    colorRole: number,
    spread: number,
    count: number,
): void => {
    if (env.isFrozen || count <= 0) return;
    const idx = env.wakeBus.activeCount;
    if (idx >= SPATIAL_WAKE_MAX_EMITTERS) return;
    const slot = env.wakeBus.slots[idx];
    if (!slot) return;
    slot.pos.set(x, y, z);
    slot.vel.set(vx, vy, vz);
    slot.sizeMul = sizeMul;
    slot.colorRole = colorRole;
    slot.spread = spread;
    slot.count = count;
    env.wakeBus.activeCount = idx + 1;
};

export interface SpatialLazyEnvLayerProps {
    /** True while this background mode is the selected vrBackgroundMode */
    active: boolean;
    /** Zero-allocation per-frame environment state updated at priority -10 */
    envRef: React.MutableRefObject<SpatialEnvSharedState>;
}
