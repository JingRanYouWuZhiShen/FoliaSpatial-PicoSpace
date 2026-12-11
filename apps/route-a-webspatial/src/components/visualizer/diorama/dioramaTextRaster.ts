import * as THREE from 'three';

// src/components/visualizer/diorama/dioramaTextRaster.ts
// Canvas-rasterised lyric text for the diorama's 3D planes.
//
// WHY canvas and not an SDF text engine: CJK fonts build glyphs from OVERLAPPING stroke contours
// (unified by the fill winding rule). troika's GPU SDF generator mishandles those overlaps, drawing
// visible seams and translucent slabs inside every dense glyph - unfixable by resolution. The
// browser's own canvas text rasteriser is the same engine that renders the DOM subtitles: perfect
// shaping for every script, and it consumes the project's full CSS font STACK (theme font style,
// weight, the user's uploaded custom font, per-glyph fallback) via resolveThemeFontStack - so the 3D
// lyrics inherit the shared subtitle font settings exactly, with no single-font-file limitation.
//
// Each unit (CJK char / latin word) is rasterised TWICE into one shared layout geometry:
// - base: the plain glyph at full 128px em sharpness (white - tinted per-frame by material colour), and
// - glow: a half-resolution pure Gaussian halo (bilinearly upsampled with generateMipmaps=false for 8x
//   faster rasterisation & 75% lower VRAM/upload bandwidth while remaining visually indistinguishable).

export const DIORAMA_RASTER_FONT_PX = 128;
const DEFAULT_FONT_WEIGHT = 700;
// Vertical band around the middle baseline (covers ascenders/descenders across fonts).
const LINE_BAND_EM = 1.4;
// Padding for the glow spread (must contain the widest shadow blur below plus ink overshoot).
const GLOW_PAD_EM = 0.7;
// Plain line rasters (neighbour lines, no glow) need only a small ink-overshoot pad.
const PLAIN_PAD_EM = 0.2;
// Stay under the guaranteed-safe texture edge for long lines.
const MAX_CANVAS_PX = 4096;
// Inner shadow blur as a fraction of the em; cadenza's blur ladder scaled to the raster em.
const GLOW_BLUR_EM = 0.16;
// Half-resolution scale factor for pure Gaussian glow textures (band-limited low-frequency halo).
const GLOW_RASTER_SCALE = 0.5;
const MAX_UNIT_CACHE_ENTRIES = 320;

export const buildDioramaFontSpec = (fontStack: string, fontWeight = DEFAULT_FONT_WEIGHT): string =>
    `${fontWeight} ${DIORAMA_RASTER_FONT_PX}px ${fontStack}`;

let measureCtx: CanvasRenderingContext2D | null = null;
const getMeasureCtx = (): CanvasRenderingContext2D => {
    if (!measureCtx) {
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        measureCtx = canvas.getContext('2d')!;
    }
    return measureCtx;
};

/** Advance width in raster px of `text` under the diorama font spec (kerning included). */
export const measureDioramaText = (text: string, fontSpec: string): number => {
    const ctx = getMeasureCtx();
    ctx.font = fontSpec;
    return ctx.measureText(text).width;
};

const makeBaseTexture = (canvas: HTMLCanvasElement): THREE.CanvasTexture => {
    const texture = new THREE.CanvasTexture(canvas);
    texture.anisotropy = 2;
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
};

const makeGlowTexture = (canvas: HTMLCanvasElement): THREE.CanvasTexture => {
    const texture = new THREE.CanvasTexture(canvas);
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
};

// Bakes a pure Gaussian halo of the glyph off-canvas using a tight local shadow offset (keeping Skia's
// shadow surface compact) in 2 balanced passes at half resolution.
const drawGlowGlyph = (
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    blur: number,
    offscreenOffset: number,
) => {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = '#ffffff';
    const haloPass = (passBlur: number, alpha: number) => {
        ctx.shadowColor = `rgba(255,255,255,${alpha})`;
        ctx.shadowBlur = passBlur;
        ctx.shadowOffsetX = offscreenOffset;
        ctx.shadowOffsetY = 0;
        ctx.fillText(text, x - offscreenOffset, y);
    };
    haloPass(blur * 1.05, 0.72);
    haloPass(blur * 2.35, 0.42);
    ctx.restore();
};

export interface DioramaUnitRaster {
    baseTexture: THREE.CanvasTexture;
    glowTexture: THREE.CanvasTexture;
    /** Full logical canvas extent in raster px (the plane's intrinsic size before world scaling). */
    canvasWidthPx: number;
    canvasHeightPx: number;
    /** Typographic advance of the unit in raster px (for layout). */
    advancePx: number;
}

/** Rasterise one lyric unit (base at 1x crisp resolution + glow halo at 0.5x shared layout extent). */
export const rasterDioramaUnit = (text: string, fontSpec: string): DioramaUnitRaster => {
    const em = DIORAMA_RASTER_FONT_PX;
    const pad = Math.ceil(em * GLOW_PAD_EM);
    const advancePx = Math.max(1, Math.ceil(measureDioramaText(text, fontSpec)));
    const canvasWidthPx = advancePx + pad * 2;
    const canvasHeightPx = Math.ceil(em * LINE_BAND_EM) + pad * 2;
    const drawX = pad;
    const drawY = canvasHeightPx / 2;

    const baseCanvas = document.createElement('canvas');
    baseCanvas.width = canvasWidthPx;
    baseCanvas.height = canvasHeightPx;
    const baseCtx = baseCanvas.getContext('2d')!;
    baseCtx.font = fontSpec;
    baseCtx.textAlign = 'left';
    baseCtx.textBaseline = 'middle';
    baseCtx.fillStyle = '#ffffff';
    baseCtx.fillText(text, drawX, drawY);
    const baseTexture = makeBaseTexture(baseCanvas);

    const glowW = Math.max(2, Math.ceil(canvasWidthPx * GLOW_RASTER_SCALE));
    const glowH = Math.max(2, Math.ceil(canvasHeightPx * GLOW_RASTER_SCALE));
    const glowCanvas = document.createElement('canvas');
    glowCanvas.width = glowW;
    glowCanvas.height = glowH;
    const glowCtx = glowCanvas.getContext('2d')!;
    glowCtx.scale(GLOW_RASTER_SCALE, GLOW_RASTER_SCALE);
    glowCtx.font = fontSpec;
    glowCtx.textAlign = 'left';
    glowCtx.textBaseline = 'middle';
    const localOffscreen = canvasWidthPx + pad * 2 + 64;
    drawGlowGlyph(glowCtx, text, drawX, drawY, em * GLOW_BLUR_EM, localOffscreen);
    const glowTexture = makeGlowTexture(glowCanvas);

    return { baseTexture, glowTexture, canvasWidthPx, canvasHeightPx, advancePx };
};

interface CachedUnitRasterEntry {
    text: string;
    raster: DioramaUnitRaster;
    pins: number;
}

/**
 * Per-scene-instance LRU + pin-counted glyph raster cache:
 * - Eliminates synchronous main-thread Canvas2D shadow-blur + WebGL texImage2D stalls on lyric line cuts;
 * - Allows background frames to pre-warm upcoming lines (`globalIndex + 1..2`) ahead of the cut;
 * - Disposes all GPU CanvasTextures deterministically when DioramaScene unmounts or font changes.
 */
export class DioramaUnitRasterCache {
    private readonly entries = new Map<string, CachedUnitRasterEntry>();
    private readonly rasterToKey = new Map<DioramaUnitRaster, string>();
    private fontSpec = '';

    private ensureFont(fontSpec: string) {
        if (this.fontSpec === fontSpec) return;
        this.disposeAll();
        this.fontSpec = fontSpec;
    }

    has(text: string, fontSpec: string): boolean {
        if (this.fontSpec !== fontSpec) return false;
        return this.entries.has(text);
    }

    getOrCreate(text: string, fontSpec: string): DioramaUnitRaster {
        this.ensureFont(fontSpec);
        const existing = this.entries.get(text);
        if (existing) {
            // Refresh LRU order
            this.entries.delete(text);
            this.entries.set(text, existing);
            return existing.raster;
        }
        const raster = rasterDioramaUnit(text, fontSpec);
        const entry: CachedUnitRasterEntry = { text, raster, pins: 0 };
        this.entries.set(text, entry);
        this.rasterToKey.set(raster, text);
        this.evictIfNeeded();
        return raster;
    }

    /** Pre-warms a single glyph unit if missing. Returns true if rasterisation work was performed. */
    prewarmOne(text: string, fontSpec: string): boolean {
        this.ensureFont(fontSpec);
        if (this.entries.has(text)) return false;
        this.getOrCreate(text, fontSpec);
        return true;
    }

    retain(rasters: readonly DioramaUnitRaster[]) {
        for (let i = 0; i < rasters.length; i += 1) {
            const key = this.rasterToKey.get(rasters[i]);
            if (key !== undefined) {
                const entry = this.entries.get(key);
                if (entry) entry.pins += 1;
            }
        }
    }

    release(rasters: readonly DioramaUnitRaster[]) {
        for (let i = 0; i < rasters.length; i += 1) {
            const raster = rasters[i];
            const key = this.rasterToKey.get(raster);
            if (key !== undefined) {
                const entry = this.entries.get(key);
                if (entry) {
                    entry.pins = Math.max(0, entry.pins - 1);
                }
            }
        }
        this.evictIfNeeded();
    }

    private evictIfNeeded() {
        if (this.entries.size <= MAX_UNIT_CACHE_ENTRIES) return;
        for (const [key, entry] of this.entries) {
            if (this.entries.size <= MAX_UNIT_CACHE_ENTRIES) break;
            if (entry.pins > 0) continue;
            entry.raster.baseTexture.dispose();
            entry.raster.glowTexture.dispose();
            this.rasterToKey.delete(entry.raster);
            this.entries.delete(key);
        }
    }

    disposeAll() {
        this.entries.forEach((entry) => {
            entry.raster.baseTexture.dispose();
            entry.raster.glowTexture.dispose();
        });
        this.entries.clear();
        this.rasterToKey.clear();
    }
}

export interface DioramaLineRaster {
    texture: THREE.CanvasTexture;
    canvasWidthPx: number;
    canvasHeightPx: number;
    advancePx: number;
    /** px of one em in THIS raster (long lines shrink to fit the max canvas edge). */
    fontPx: number;
}

/** Rasterise a whole (neighbour) line as one plain white texture - no glow, small pad. */
export const rasterDioramaLine = (text: string, fontStack: string, fontWeight = DEFAULT_FONT_WEIGHT): DioramaLineRaster => {
    let fontPx = DIORAMA_RASTER_FONT_PX;
    let fontSpec = buildDioramaFontSpec(fontStack, fontWeight);
    let advancePx = Math.max(1, Math.ceil(measureDioramaText(text, fontSpec)));
    const pad = Math.ceil(fontPx * PLAIN_PAD_EM);
    if (advancePx + pad * 2 > MAX_CANVAS_PX) {
        const shrink = (MAX_CANVAS_PX - pad * 2) / advancePx;
        fontPx = Math.max(24, Math.floor(fontPx * shrink));
        fontSpec = `${fontWeight} ${fontPx}px ${fontStack}`;
        advancePx = Math.max(1, Math.ceil(measureDioramaText(text, fontSpec)));
    }
    const canvasWidthPx = advancePx + pad * 2;
    const canvasHeightPx = Math.ceil(fontPx * LINE_BAND_EM) + pad * 2;

    const canvas = document.createElement('canvas');
    canvas.width = canvasWidthPx;
    canvas.height = canvasHeightPx;
    const ctx = canvas.getContext('2d')!;
    ctx.font = fontSpec;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, pad, canvasHeightPx / 2);

    return { texture: makeBaseTexture(canvas), canvasWidthPx, canvasHeightPx, advancePx, fontPx };
};
