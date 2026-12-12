import * as THREE from 'three';
import { layoutWithLines, prepareWithSegments } from '@chenglou/pretext';
import { splitLyricGraphemes } from '../utils/lyrics/graphemeTiming';
import { buildGlowBudgetGlslDefines } from './spatialGlowBudget';

// src/spatial/spatialLyricRaster.ts
// VR 3D 歌词无重影三通道文字光栅缓存、空闲帧分片预热队列与单次采样着色器：
// - R 通道：2.5x 原生锐利字形 Alpha（零模糊锯齿）；
// - G 通道：0.45x 离屏原生连续高斯模糊 Alpha（对应 ~8.5px 光学柔焦，平滑无重影）；
// - B 通道：0.35x 离屏原生连续双层高斯光晕 Alpha（对应 text-shadow 宽幅外发光，彻底消除多点采样鬼影）；
// - Fragment Shader 每像素仅需 1 次 texture2D 读取，配合空闲帧分片预热 + gl.initTexture 显存预上传实现切句零卡顿。

export const RASTER_DPI_SCALE = 2.5;
export const STAGE_PX_TO_METER = 0.00215;
const MAX_RASTER_CACHE_SIZE = 260;
const BLUR_SCRATCH_SCALE = 0.45;
const GLOW_SCRATCH_SCALE = 0.35;

export interface SpatialSingleLineRaster {
    key: string;
    texture: THREE.CanvasTexture;
    /** 包含外发光/虚化留白后的总逻辑宽高（px） */
    paddedWidthPx: number;
    paddedHeightPx: number;
    /** 纯文字内容逻辑宽高（px） */
    textWidthPx: number;
    textHeightPx: number;
    padPx: number;
    /** 每个字素在纹理水平 UV [0..1] 中的中心坐标，用于长单词逐字母流光扫掠 */
    graphemeCenterU: number[];
    gpuUploaded?: boolean;
}

export interface SpatialMultilineRowSpec {
    text: string;
    fontSpec: string;
    fontPx: number;
    lineHeightPx: number;
    color: string;
    opacity: number;
    blurPx?: number;
    gapTopPx?: number;
}

export interface SpatialMultilineRaster {
    key: string;
    texture: THREE.CanvasTexture;
    paddedWidthPx: number;
    paddedHeightPx: number;
    contentWidthPx: number;
    contentHeightPx: number;
    gpuUploaded?: boolean;
}

let sharedMeasureCanvas: HTMLCanvasElement | null = null;
let sharedBlurScratchCanvas: HTMLCanvasElement | null = null;
let sharedGlowScratchCanvas: HTMLCanvasElement | null = null;

const getMeasureCtx = (): CanvasRenderingContext2D | null => {
    if (typeof document === 'undefined') return null;
    if (!sharedMeasureCanvas) {
        sharedMeasureCanvas = document.createElement('canvas');
    }
    return sharedMeasureCanvas.getContext('2d');
};

const getBlurScratchCanvas = (w: number, h: number): HTMLCanvasElement => {
    if (!sharedBlurScratchCanvas) {
        sharedBlurScratchCanvas = document.createElement('canvas');
    }
    if (sharedBlurScratchCanvas.width < w) sharedBlurScratchCanvas.width = Math.ceil(w * 1.25);
    if (sharedBlurScratchCanvas.height < h) sharedBlurScratchCanvas.height = Math.ceil(h * 1.25);
    return sharedBlurScratchCanvas;
};

const getGlowScratchCanvas = (w: number, h: number): HTMLCanvasElement => {
    if (!sharedGlowScratchCanvas) {
        sharedGlowScratchCanvas = document.createElement('canvas');
    }
    if (sharedGlowScratchCanvas.width < w) sharedGlowScratchCanvas.width = Math.ceil(w * 1.25);
    if (sharedGlowScratchCanvas.height < h) sharedGlowScratchCanvas.height = Math.ceil(h * 1.25);
    return sharedGlowScratchCanvas;
};

export const measureCanvasTextWidth = (
    text: string,
    fontSpec: string,
    letterSpacingPx = 0,
): number => {
    if (!text) return 0;
    const ctx = getMeasureCtx();
    if (!ctx) return text.length * 24;
    ctx.font = fontSpec;
    const glyphs = splitLyricGraphemes(text);
    if (glyphs.length <= 1 || Math.abs(letterSpacingPx) < 0.01) {
        return ctx.measureText(text).width;
    }
    let total = 0;
    for (let i = 0; i < glyphs.length; i += 1) {
        total += ctx.measureText(glyphs[i]).width;
        if (i + 1 < glyphs.length) {
            total += letterSpacingPx;
        }
    }
    return Math.max(1, total);
};

export interface RasterSingleLineOptions {
    text: string;
    fontSpec: string;
    fontPx: number;
    letterSpacingPx?: number;
    /** 留白边距（逻辑 px），需容纳外发光与柔焦扩散半径 */
    padPx?: number;
}

export const buildSingleLineKey = (opts: RasterSingleLineOptions): string => {
    const padPx = opts.padPx ?? Math.max(30, Math.ceil(opts.fontPx * 0.64));
    const safeText = opts.text.length > 0 ? opts.text : '\u00A0';
    return `1L3C|${opts.fontSpec}|${opts.fontPx.toFixed(1)}|${(opts.letterSpacingPx ?? 0).toFixed(2)}|${padPx}|${safeText}`;
};

const drawGlyphRun = (
    ctx: CanvasRenderingContext2D,
    safeText: string,
    glyphs: string[],
    glyphWidths: number[],
    letterSpacingPx: number,
    padPx: number,
    midY: number,
) => {
    if (glyphs.length <= 1 || Math.abs(letterSpacingPx) < 0.01) {
        ctx.fillText(safeText, padPx, midY);
    } else {
        let cursor = padPx;
        for (let i = 0; i < glyphs.length; i += 1) {
            ctx.fillText(glyphs[i], cursor, midY);
            cursor += (glyphWidths[i] ?? 0) + letterSpacingPx;
        }
    }
};

const buildSingleLineRaster = (opts: RasterSingleLineOptions): SpatialSingleLineRaster => {
    const {
        text,
        fontSpec,
        fontPx,
        letterSpacingPx = 0,
    } = opts;
    const safeText = text.length > 0 ? text : '\u00A0';
    const padPx = opts.padPx ?? Math.max(30, Math.ceil(fontPx * 0.64));
    const key = buildSingleLineKey({ ...opts, padPx });

    const glyphs = splitLyricGraphemes(safeText);
    const mCtx = getMeasureCtx();
    if (mCtx) {
        mCtx.font = fontSpec;
    }

    const glyphWidths: number[] = [];
    let rawWidth = 0;
    for (let i = 0; i < glyphs.length; i += 1) {
        const w = mCtx ? mCtx.measureText(glyphs[i]).width : fontPx * 0.65;
        glyphWidths.push(w);
        rawWidth += w;
        if (i + 1 < glyphs.length) {
            rawWidth += letterSpacingPx;
        }
    }

    const isItalic = /\bitalic\b/i.test(fontSpec);
    const italicExtra = isItalic ? Math.ceil(fontPx * 0.18) : 0;
    const textWidthPx = Math.max(8, Math.ceil(rawWidth) + italicExtra);
    const textHeightPx = Math.max(12, Math.ceil(fontPx * 1.28));

    const paddedWidthPx = textWidthPx + padPx * 2;
    const paddedHeightPx = textHeightPx + padPx * 2;
    const midY = paddedHeightPx * 0.52;

    const graphemeCenterU: number[] = [];
    let uCursor = padPx;
    for (let i = 0; i < glyphs.length; i += 1) {
        const gw = glyphWidths[i] ?? 0;
        graphemeCenterU.push((uCursor + gw * 0.5) / paddedWidthPx);
        uCursor += gw + (i + 1 < glyphs.length ? letterSpacingPx : 0);
    }

    // 1. 低分辨率离屏绘制连续真高斯模糊通道 (G: ~8.5px 光学散焦)
    const blurW = Math.max(16, Math.ceil(paddedWidthPx * BLUR_SCRATCH_SCALE));
    const blurH = Math.max(16, Math.ceil(paddedHeightPx * BLUR_SCRATCH_SCALE));
    const blurCanvas = getBlurScratchCanvas(blurW, blurH);
    const bCtx = blurCanvas.getContext('2d')!;
    bCtx.save();
    bCtx.clearRect(0, 0, blurW + 4, blurH + 4);
    bCtx.scale(blurW / paddedWidthPx, blurH / paddedHeightPx);
    bCtx.font = fontSpec;
    bCtx.textBaseline = 'middle';
    bCtx.textAlign = 'left';
    bCtx.fillStyle = '#00ff00';
    const blurSigmaDev = Math.max(1.4, 8.2 * (blurW / paddedWidthPx));
    bCtx.filter = `blur(${blurSigmaDev.toFixed(2)}px)`;
    drawGlyphRun(bCtx, safeText, glyphs, glyphWidths, letterSpacingPx, padPx, midY);
    bCtx.filter = 'none';
    bCtx.restore();

    // 2. 低分辨率离屏绘制连续真高斯双层外发光通道 (B: 内层 ~12px + 外层 ~26px 柔和光晕)
    const glowW = Math.max(16, Math.ceil(paddedWidthPx * GLOW_SCRATCH_SCALE));
    const glowH = Math.max(16, Math.ceil(paddedHeightPx * GLOW_SCRATCH_SCALE));
    const glowCanvas = getGlowScratchCanvas(glowW, glowH);
    const gCtx = glowCanvas.getContext('2d')!;
    gCtx.save();
    gCtx.clearRect(0, 0, glowW + 4, glowH + 4);
    gCtx.scale(glowW / paddedWidthPx, glowH / paddedHeightPx);
    gCtx.font = fontSpec;
    gCtx.textBaseline = 'middle';
    gCtx.textAlign = 'left';
    gCtx.fillStyle = '#0000ff';
    const glowScale = glowW / paddedWidthPx;
    const innerGlowDev = Math.max(1.2, Math.min(fontPx * 0.20, 13.0) * glowScale);
    const outerGlowDev = Math.max(2.4, Math.min(fontPx * 0.44, 27.0) * glowScale);
    gCtx.globalAlpha = 0.62;
    gCtx.filter = `blur(${innerGlowDev.toFixed(2)}px)`;
    drawGlyphRun(gCtx, safeText, glyphs, glyphWidths, letterSpacingPx, padPx, midY);
    gCtx.globalAlpha = 0.85;
    gCtx.filter = `blur(${outerGlowDev.toFixed(2)}px)`;
    drawGlyphRun(gCtx, safeText, glyphs, glyphWidths, letterSpacingPx, padPx, midY);
    gCtx.filter = 'none';
    gCtx.globalAlpha = 1;
    gCtx.restore();

    // 3. 主 2.5x 画布：纯黑实底避免浏览器 Alpha 预乘量化损失，再用 'lighter' 无干扰叠加 B、G 与 2.5x 锐利 R 通道
    const canvasW = Math.min(4096, Math.max(32, Math.ceil(paddedWidthPx * RASTER_DPI_SCALE)));
    const canvasH = Math.min(2048, Math.max(32, Math.ceil(paddedHeightPx * RASTER_DPI_SCALE)));
    const canvas = document.createElement('canvas');
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, canvasW, canvasH);

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(glowCanvas, 0, 0, glowW, glowH, 0, 0, canvasW, canvasH);
    ctx.drawImage(blurCanvas, 0, 0, blurW, blurH, 0, 0, canvasW, canvasH);

    ctx.scale(canvasW / paddedWidthPx, canvasH / paddedHeightPx);
    ctx.font = fontSpec;
    ctx.fillStyle = '#ff0000';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    drawGlyphRun(ctx, safeText, glyphs, glyphWidths, letterSpacingPx, padPx, midY);
    ctx.restore();

    // 线性掩码纹理（NoColorSpace 避免 sRGB 2.2 伽马压暗文字抗锯齿边缘与光晕中灰阶）
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.NoColorSpace;
    texture.anisotropy = 2;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;

    return {
        key,
        texture,
        paddedWidthPx,
        paddedHeightPx,
        textWidthPx,
        textHeightPx,
        padPx,
        graphemeCenterU,
        gpuUploaded: false,
    };
};

export interface RasterMultilineOptions {
    key: string;
    rows: SpatialMultilineRowSpec[];
    maxWidthPx: number;
    padX?: number;
    padY?: number;
    backdropColorRgba?: { center: string; mid: string } | null;
}

export const buildMultilineRaster = (opts: RasterMultilineOptions): SpatialMultilineRaster => {
    const {
        key,
        rows,
        maxWidthPx,
        padX = 28,
        padY = 20,
        backdropColorRgba = null,
    } = opts;

    const measured = rows.map(row => {
        const prepared = prepareWithSegments(row.text || ' ', row.fontSpec);
        const layout = layoutWithLines(prepared, maxWidthPx, row.lineHeightPx);
        let widest = 0;
        for (const l of layout.lines) {
            if (l.width > widest) widest = l.width;
        }
        const rowH = Math.max(1, layout.lines.length) * row.lineHeightPx;
        return {
            row,
            lines: layout.lines,
            widest,
            rowH,
            gapTop: row.gapTopPx ?? 0,
        };
    });

    let contentWidthPx = 32;
    let contentHeightPx = 0;
    for (const item of measured) {
        if (item.widest > contentWidthPx) contentWidthPx = Math.ceil(item.widest);
        contentHeightPx += item.gapTop + item.rowH;
    }
    contentWidthPx = Math.min(maxWidthPx, contentWidthPx + 8);
    contentHeightPx = Math.max(24, Math.ceil(contentHeightPx));

    const paddedWidthPx = contentWidthPx + padX * 2;
    const paddedHeightPx = contentHeightPx + padY * 2;

    const canvasW = Math.min(4096, Math.max(64, Math.ceil(paddedWidthPx * RASTER_DPI_SCALE)));
    const canvasH = Math.min(2048, Math.max(32, Math.ceil(paddedHeightPx * RASTER_DPI_SCALE)));
    const scaleX = canvasW / paddedWidthPx;
    const scaleY = canvasH / paddedHeightPx;

    const canvas = document.createElement('canvas');
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext('2d')!;

    ctx.save();
    ctx.scale(scaleX, scaleY);

    if (backdropColorRgba) {
        ctx.save();
        const cx = paddedWidthPx * 0.5;
        const cy = paddedHeightPx * 0.5;
        ctx.translate(cx, cy);
        ctx.scale(1, paddedHeightPx / Math.max(1, paddedWidthPx));
        const r = paddedWidthPx * 0.5;
        const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
        grad.addColorStop(0, backdropColorRgba.center);
        grad.addColorStop(0.64, backdropColorRgba.mid);
        grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const centerX = paddedWidthPx * 0.5;
    let cursorY = padY;

    for (const item of measured) {
        cursorY += item.gapTop;
        ctx.font = item.row.fontSpec;
        ctx.fillStyle = item.row.color;
        ctx.globalAlpha = Math.max(0, Math.min(1, item.row.opacity));
        if (item.row.blurPx && item.row.blurPx > 0.1) {
            ctx.filter = `blur(${item.row.blurPx.toFixed(1)}px)`;
        } else {
            ctx.filter = 'none';
        }
        for (let i = 0; i < item.lines.length; i += 1) {
            const lineObj = item.lines[i];
            const midY = cursorY + i * item.row.lineHeightPx + item.row.lineHeightPx * 0.52;
            ctx.fillText(lineObj.text, centerX, midY);
        }
        ctx.filter = 'none';
        cursorY += item.rowH;
    }

    ctx.globalAlpha = 1;
    ctx.restore();

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 2;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;

    return {
        key,
        texture,
        paddedWidthPx,
        paddedHeightPx,
        contentWidthPx,
        contentHeightPx,
        gpuUploaded: false,
    };
};

type PrewarmJob =
    | { kind: 'single'; key: string; opts: RasterSingleLineOptions }
    | { kind: 'multi'; key: string; opts: RasterMultilineOptions };

export class SpatialTextRasterCache {
    private readonly singleMap = new Map<string, SpatialSingleLineRaster>();
    private readonly multiMap = new Map<string, SpatialMultilineRaster>();
    private readonly prewarmQueue: PrewarmJob[] = [];
    private readonly queuedKeys = new Set<string>();
    private readonly pendingGpuUpload: Array<SpatialSingleLineRaster | SpatialMultilineRaster> = [];
    private readonly limit: number;

    constructor(limit = MAX_RASTER_CACHE_SIZE) {
        this.limit = limit;
    }

    private trimSingle(): void {
        while (this.singleMap.size > this.limit) {
            const oldest = this.singleMap.keys().next().value;
            if (oldest === undefined) break;
            this.singleMap.get(oldest)?.texture.dispose();
            this.singleMap.delete(oldest);
        }
    }

    private trimMulti(): void {
        while (this.multiMap.size > 40) {
            const oldest = this.multiMap.keys().next().value;
            if (oldest === undefined) break;
            this.multiMap.get(oldest)?.texture.dispose();
            this.multiMap.delete(oldest);
        }
    }

    getSingleLine(opts: RasterSingleLineOptions): SpatialSingleLineRaster {
        const padPx = opts.padPx ?? Math.max(30, Math.ceil(opts.fontPx * 0.64));
        const normalizedOpts = { ...opts, padPx };
        const key = buildSingleLineKey(normalizedOpts);
        const hit = this.singleMap.get(key);
        if (hit) {
            this.singleMap.delete(key);
            this.singleMap.set(key, hit);
            return hit;
        }
        const created = buildSingleLineRaster(normalizedOpts);
        this.singleMap.set(key, created);
        this.pendingGpuUpload.push(created);
        this.trimSingle();
        return created;
    }

    getMultiline(opts: RasterMultilineOptions): SpatialMultilineRaster {
        const hit = this.multiMap.get(opts.key);
        if (hit) {
            this.multiMap.delete(opts.key);
            this.multiMap.set(opts.key, hit);
            return hit;
        }
        const created = buildMultilineRaster(opts);
        this.multiMap.set(opts.key, created);
        this.pendingGpuUpload.push(created);
        this.trimMulti();
        return created;
    }

    /** 将下一句词块/字素排入后台空闲帧分片预热队列（已缓存或已在队列中自动跳过） */
    enqueueSingleLinePrewarm(opts: RasterSingleLineOptions): void {
        const padPx = opts.padPx ?? Math.max(30, Math.ceil(opts.fontPx * 0.64));
        const normalizedOpts = { ...opts, padPx };
        const key = buildSingleLineKey(normalizedOpts);
        if (this.singleMap.has(key) || this.queuedKeys.has(key)) return;
        this.queuedKeys.add(key);
        this.prewarmQueue.push({ kind: 'single', key, opts: normalizedOpts });
    }

    enqueueMultilinePrewarm(opts: RasterMultilineOptions): void {
        if (this.multiMap.has(opts.key) || this.queuedKeys.has(opts.key)) return;
        this.queuedKeys.add(opts.key);
        this.prewarmQueue.push({ kind: 'multi', key: opts.key, opts });
    }

    /**
     * 在 useFrame 空闲预算内每帧最多光栅化并预上传 1~2 张贴图至 WebGL 显存 (gl.initTexture)，
     * 使真正切句那一帧达到 100% 缓存与显存双命中，消除切句同步 texImage2D 尖峰。
     */
    pumpPrewarm(gl: THREE.WebGLRenderer, budgetMs = 1.35): void {
        if (this.pendingGpuUpload.length === 0 && this.prewarmQueue.length === 0) {
            return;
        }
        const startMs = performance.now();
        let ops = 0;

        // 优先把已生成的贴图分摊预上传进 GPU 显存
        while (this.pendingGpuUpload.length > 0 && ops < 3) {
            const entry = this.pendingGpuUpload.shift()!;
            if (!entry.gpuUploaded) {
                entry.gpuUploaded = true;
                try {
                    gl.initTexture(entry.texture);
                } catch {
                    // Ignore if context lost
                }
                ops += 1;
            }
            if (performance.now() - startMs >= budgetMs) {
                return;
            }
        }

        // 在剩余帧预算内后台预绘 1~2 个下一句字牌并当场上传 GPU
        let builtCount = 0;
        while (this.prewarmQueue.length > 0 && builtCount < 2) {
            if (builtCount > 0 && performance.now() - startMs >= budgetMs) {
                break;
            }
            const job = this.prewarmQueue.shift()!;
            this.queuedKeys.delete(job.key);

            if (job.kind === 'single') {
                if (this.singleMap.has(job.key)) continue;
                const created = buildSingleLineRaster(job.opts);
                created.gpuUploaded = true;
                this.singleMap.set(job.key, created);
                this.trimSingle();
                try {
                    gl.initTexture(created.texture);
                } catch {
                    // Ignore
                }
                builtCount += 1;
            } else {
                if (this.multiMap.has(job.key)) continue;
                const created = buildMultilineRaster(job.opts);
                created.gpuUploaded = true;
                this.multiMap.set(job.key, created);
                this.trimMulti();
                try {
                    gl.initTexture(created.texture);
                } catch {
                    // Ignore
                }
                builtCount += 1;
            }
        }
    }

    disposeAll(): void {
        this.prewarmQueue.length = 0;
        this.queuedKeys.clear();
        this.pendingGpuUpload.length = 0;
        this.singleMap.forEach(item => item.texture.dispose());
        this.singleMap.clear();
        this.multiMap.forEach(item => item.texture.dispose());
        this.multiMap.clear();
    }
}

/** 创建副歌圆环涟漪软边贴图 */
export const createSpatialRippleRingTexture = (): THREE.CanvasTexture => {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const c = size * 0.5;
    const r = size * 0.44;
    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.filter = 'blur(2.2px)';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4.2;
    ctx.beginPath();
    ctx.arc(c, c, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    return tex;
};

/** 创建双层高斯软辉光导引线贴图（中心锐利亮芯 + 外围 10px 霓虹柔光羽化，供云阶 L 型引导线等使用） */
export const createSpatialSoftGlowBarTexture = (): THREE.CanvasTexture => {
    const w = 64;
    const h = 64;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, w, h);

    for (let y = 0; y < h; y += 1) {
        const ny = Math.abs((y + 0.5) / h - 0.5) * 2;
        const core = Math.exp(-Math.pow(ny / 0.13, 2.0));
        const halo = Math.exp(-Math.pow(ny / 0.52, 1.85)) * 0.52;
        const alpha = Math.min(1, core + halo * (1 - core * 0.65));
        if (alpha <= 0.004) continue;
        ctx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(4)})`;
        ctx.fillRect(0, y, w, 1);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    return tex;
};

// ============================================================================
// 单次采样无重影文字着色器（读取预烘焙 R=锐利 / G=真高斯柔焦 / B=真高斯外发光 通道）
// 支持整词内部从左至右渐进受光扫掠（uLitProgress >= -0.25 时启用，默认 -1 保持纯色兼容）
// ============================================================================

const SPATIAL_TEXT_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;
varying float vViewDist;

void main() {
    vUv = uv;
    vViewDist = length((modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SPATIAL_TEXT_FRAGMENT_SHADER = /* glsl */ `
precision highp float;
${buildGlowBudgetGlslDefines()}
varying vec2 vUv;
varying float vViewDist;

uniform sampler2D uMap;
uniform vec2 uTexSize;
uniform vec3 uBodyColor;
uniform vec3 uUnlitBodyColor;
uniform float uUnlitAlpha;
uniform float uLitProgress;
uniform float uLitSoftness;
uniform float uOpacity;
uniform float uBlurPx;
uniform vec3 uGlowColor;
uniform vec3 uGlowCoreColor;
uniform float uGlowStrength;
uniform float uGlowRadiusPx;
uniform float uGlyphHeightPx; // 0 = 未提供，回退参考字高
uniform float uCoreStrength;
uniform float uSweepCenterU;
uniform float uSweepHalfWidthU;

void main() {
    if (uOpacity <= 0.002) discard;

    // 每像素仅 1 次纹理采样：R = 2.5x 锐利字形, G = 8.2px 连续高斯柔焦, B = 宽幅连续高斯外发光
    vec3 mask = texture2D(uMap, vUv).rgb;

    float blurMix = clamp(uBlurPx / 8.5, 0.0, 1.0);
    float rawBodyAlpha = mix(mask.r, mask.g, blurMix);

    vec3 effectiveBodyColor = uBodyColor;
    float litMask = 1.0;
    float bodyAlphaFactor = 1.0;
    if (uLitProgress > -0.25) {
        float soft = max(0.015, uLitSoftness);
        litMask = 1.0 - smoothstep(uLitProgress - soft, uLitProgress + soft, vUv.x);
        effectiveBodyColor = mix(uUnlitBodyColor, uBodyColor, litMask);
        bodyAlphaFactor = mix(clamp(uUnlitAlpha, 0.0, 1.0), 1.0, litMask);
    }
    float bodyAlpha = rawBodyAlpha * bodyAlphaFactor;

    float haloAlpha = 0.0;
    vec3 haloRgb = uGlowColor;

    if (uGlowStrength > 0.004 && uGlowRadiusPx > 0.4) {
        float sweepMask = 1.0;
        if (uSweepCenterU >= 0.0) {
            float dU = abs(vUv.x - uSweepCenterU) / max(0.02, uSweepHalfWidthU);
            sweepMask = exp(-dU * dU * 1.45);
        } else if (uLitProgress > -0.25) {
            sweepMask = 0.18 + 0.82 * litMask;
        }

        // 半径按字高比例 + 观看距离归一化：远处略增、近处略减，使视觉发光尺寸稳定
        float glyphH = uGlyphHeightPx > 1.0 ? uGlyphHeightPx : GLOW_REF_GLYPH_H;
        float radiusProp = (uGlowRadiusPx / glyphH) * (GLOW_REF_GLYPH_H / GLOW_REF_RADIUS);
        float distNorm = clamp(vViewDist / GLOW_REF_DIST, GLOW_DIST_MIN, GLOW_DIST_MAX);
        float radiusScale = clamp(radiusProp * distNorm, 0.25, 1.35);
        float cappedStrength = min(uGlowStrength, GLOW_PEAK_CAP);
        float effGlow = cappedStrength * sweepMask * radiusScale;
        if (effGlow > 0.003) {
            // 利用 G (紧贴字缘柔光) 与 B (宽幅扩散柔光) 连续组合出内外双层光晕，100% 零离散重影
            float rawHalo = clamp(mask.b * GLOW_OUTER + mask.g * GLOW_INNER, 0.0, 1.0);
            float coreMix = clamp(mask.g * uCoreStrength, 0.0, 1.0);
            float haloLuma = dot(uGlowColor, vec3(0.299, 0.587, 0.114));
            coreMix *= 1.0 - 0.7 * smoothstep(GLOW_CORE_KNEE, 1.0, max(haloLuma, effGlow));
            haloRgb = mix(uGlowColor, uGlowCoreColor, coreMix);
            float a = rawHalo * effGlow;
            a = (1.0 - exp(-GLOW_SOFT_K * a)) / (1.0 - exp(-GLOW_SOFT_K));
            haloAlpha = clamp(a, 0.0, GLOW_ALPHA_MAX);
        }
    }

    float combinedA = bodyAlpha + haloAlpha * (1.0 - bodyAlpha);
    float outA = combinedA * uOpacity;
    if (outA < 0.003) discard;

    float bodyWeight = clamp(bodyAlpha / max(0.0001, combinedA), 0.0, 1.0);
    vec3 outRgb = mix(haloRgb, effectiveBodyColor, bodyWeight);

    gl_FragColor = vec4(outRgb, outA);
    #include <colorspace_fragment>
}
`;

export interface SpatialTextMaterialUniforms {
    [uniform: string]: THREE.IUniform<unknown>;
    uMap: THREE.IUniform<THREE.Texture | null>;
    uTexSize: THREE.IUniform<THREE.Vector2>;
    uBodyColor: THREE.IUniform<THREE.Color>;
    uUnlitBodyColor: THREE.IUniform<THREE.Color>;
    uUnlitAlpha: THREE.IUniform<number>;
    uLitProgress: THREE.IUniform<number>;
    uLitSoftness: THREE.IUniform<number>;
    uOpacity: THREE.IUniform<number>;
    uBlurPx: THREE.IUniform<number>;
    uGlowColor: THREE.IUniform<THREE.Color>;
    uGlowCoreColor: THREE.IUniform<THREE.Color>;
    uGlowStrength: THREE.IUniform<number>;
    uGlowRadiusPx: THREE.IUniform<number>;
    uGlyphHeightPx: THREE.IUniform<number>;
    uCoreStrength: THREE.IUniform<number>;
    uSweepCenterU: THREE.IUniform<number>;
    uSweepHalfWidthU: THREE.IUniform<number>;
}

export const createSpatialTextMaterial = (): THREE.ShaderMaterial => {
    const uniforms: SpatialTextMaterialUniforms = {
        uMap: { value: null },
        uTexSize: { value: new THREE.Vector2(256, 64) },
        uBodyColor: { value: new THREE.Color('#ffffff') },
        uUnlitBodyColor: { value: new THREE.Color('#94a3b8') },
        uUnlitAlpha: { value: 0.45 },
        uLitProgress: { value: -1 },
        uLitSoftness: { value: 0.06 },
        uOpacity: { value: 0 },
        uBlurPx: { value: 0 },
        uGlowColor: { value: new THREE.Color('#ffffff') },
        uGlowCoreColor: { value: new THREE.Color('#ffffff') },
        uGlowStrength: { value: 0 },
        uGlowRadiusPx: { value: 0 },
        uGlyphHeightPx: { value: 0 },
        uCoreStrength: { value: 0 },
        uSweepCenterU: { value: -1 },
        uSweepHalfWidthU: { value: 0.25 },
    };

    return new THREE.ShaderMaterial({
        vertexShader: SPATIAL_TEXT_VERTEX_SHADER,
        fragmentShader: SPATIAL_TEXT_FRAGMENT_SHADER,
        uniforms,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.DoubleSide,
        toneMapped: false,
    });
};
