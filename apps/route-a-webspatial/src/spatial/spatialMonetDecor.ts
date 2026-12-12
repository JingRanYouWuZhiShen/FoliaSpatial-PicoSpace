import * as THREE from 'three';
import { lucideIconPath2d } from '../components/visualizer/lucidePath2d';
import { loadLucideIcons, resolveLucideIconNode } from '../services/lucideIconResolver';

// src/spatial/spatialMonetDecor.ts
// VR port of 2D monet/MonetFloatingDecor.tsx: the theme's lyricsIcons (lucide) as pooled, textured sprites with
// 20–40s drift/rotation loops and opacity breathing. An empty icon list yields no slots (the stage then passes MONET_DEFAULT_DECOR_ICONS). The per-frame update
// writes only into existing objects (zero allocations).

export const MONET_DECOR_COUNT = 10;
/** VR-only fallback set used when a theme has no lyricsIcons, so the decor layer is always visible. */
export const MONET_DEFAULT_DECOR_ICONS: readonly string[] = [
    'Music', 'Star', 'Music2', 'Sparkles', 'Disc', 'Headphones', 'Mic', 'Moon', 'Music3', 'Cloud',
];
/** 2D px → VR metres at the decor plane (2D 1920px ≈ 3.1m wide). */
const DECOR_PX_TO_M = 0.0016;
/** Thin 1px strokes read much fainter at VR distance/resolution than on a flat screen. */
const DECOR_OPACITY_GAIN = 2.3;
const DECOR_FADE_IN_SEC = 2.2;

export interface MonetDecorSlot {
    id: number;
    /** Base position in VR metres (relative to the decor group). */
    baseX: number;
    baseY: number;
    sizeM: number;
    rotationDeg: number;
    duration: number;
    delay: number;
    opacity: number;
    iconName: string;
    reverse: boolean;
}

/** Same seeded layout as the 2D component; some slots stay empty, and no icons means no slots. */
export const buildMonetDecorSlots = (icons: readonly string[]): MonetDecorSlot[] =>
    Array.from({ length: MONET_DECOR_COUNT }, (_, i) => i)
        .filter(i => icons.length > 0 && ((i * 37 + 11) % 100) > 20)
        .map(i => {
            const xPct = ((i * 127 + 43) % 80) + 10;
            const yPct = ((i * 211 + 17) % 80) + 5;
            return {
                id: i,
                baseX: (xPct / 100 - 0.5) * 3.1,
                baseY: 0.9 - (yPct / 100) * 1.7,
                sizeM: (46 + ((i * 53) % 40)) * DECOR_PX_TO_M * 1.15,
                rotationDeg: (i * 97) % 360,
                duration: 20 + ((i * 71) % 20),
                delay: ((i * 41) % 80) / 10,
                opacity: 0.06 + ((i * 31) % 12) / 100,
                iconName: icons[i % icons.length]!,
                reverse: i % 2 === 0,
            };
        });

export const loadMonetDecorIcons = (names: readonly string[]): Promise<void> => loadLucideIcons(names);

/** White line-art icon on transparent (tinted by the material colour); null while the icon has not loaded. */
export const rasterMonetIconTexture = (name: string): THREE.CanvasTexture | null => {
    const node = resolveLucideIconNode(name);
    if (!node || typeof document === 'undefined') return null;
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const scale = (size * 0.9) / 24;
    ctx.translate(size * 0.05, size * 0.05);
    ctx.scale(scale, scale);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 0.55;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke(lucideIconPath2d(node));
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    return tex;
};

// framer-motion keyframes from 2D (px / deg / opacity factor), 5 stops per loop, eased per segment.
const KF_Y = [-40, 60, -20, 40, -40];
const KF_X = [15, -25, 10, -20, 15];
const KF_ROT = [0, 120, 60, 180, 0];
const KF_OP = [0.6, 1.2, 1, 1.3, 0.7];

const sampleKf = (kf: readonly number[], s: number, i: number): number => {
    const f = s - i;
    const e = f * f * (3 - 2 * f);
    const a = kf[i]!;
    return a + (kf[i + 1]! - a) * e;
};

/** Smooth ease-out (≈ cubic-bezier(.25,1,.5,1)) progress of an intro that starts at `delay` and lasts `dur`. */
export const monetIntroProgress = (age: number, delay: number, dur: number): number => {
    const p = (age - delay) / dur;
    if (p <= 0) return 0;
    if (p >= 1) return 1;
    const q = 1 - p;
    return 1 - q * q * q * q;
};

/** Writes one sprite's transform/opacity for time `t` seconds. `fadeAge` drives the 2.2s decor fade-in. */
export const updateMonetDecorSprite = (
    mesh: THREE.Mesh,
    mat: THREE.MeshBasicMaterial,
    slot: MonetDecorSlot,
    t: number,
    fadeAge: number,
    isStatic: boolean,
): void => {
    const fade = isStatic ? 1 : monetIntroProgress(fadeAge, 0, DECOR_FADE_IN_SEC);
    if (isStatic) {
        mesh.position.set(slot.baseX, slot.baseY, mesh.position.z);
        mesh.rotation.z = -THREE.MathUtils.degToRad(slot.rotationDeg);
        mat.opacity = slot.opacity * DECOR_OPACITY_GAIN * fade;
        return;
    }
    const lt = t - slot.delay;
    const u = lt > 0 ? (lt / slot.duration) % 1 : 0;
    const s = u * 4;
    const i = Math.min(3, Math.floor(s));
    const sgn = slot.reverse ? 1 : -1;
    const dx = sampleKf(KF_X, s, i) * sgn;
    const dy = sampleKf(KF_Y, s, i) * sgn;
    const rot = slot.rotationDeg + sampleKf(KF_ROT, s, i) * (slot.reverse ? -1 : 1);
    mesh.position.set(slot.baseX + dx * DECOR_PX_TO_M, slot.baseY - dy * DECOR_PX_TO_M, mesh.position.z);
    mesh.rotation.z = -THREE.MathUtils.degToRad(rot);
    mat.opacity = Math.min(0.5, slot.opacity * sampleKf(KF_OP, s, i) * DECOR_OPACITY_GAIN) * fade;
};
