import * as THREE from 'three';
import { lyricProxyWebUrl } from '../services/lyricProxy';
import { toSafeRemoteUrl } from '../utils/appPlaybackHelpers';
import { isCoverFetchedThroughProxy } from '../utils/coverUrl';

// src/spatial/spatialCoverLoader.ts
// PICO Space Pro (Micro-OLED) VR 空间封面安全加载、零黑边柔焦烘焙与「去白光」深空暗色相提取器：
// 1. 自动将无 CORS 头的在线音源封面（QQ / 酷狗等）路由至 Folia 同源 `/api/lyric-proxy`，并通过 1x1 像素探针校验 origin-clean，
//    100% 杜绝被跨源污染的 Image / Canvas 进入 Three.js `gl.texImage2D` 引发 WebGL2 SecurityError；
// 2. 剥离 `#f4f4f5` / `#f5f5f4` 等纯白或浅灰主题色中的致盲白光分量，仅保留深夜护眼色相；
// 3. 采用不透明画布多级双线性金字塔烘焙柔焦封面（彻底消除 12x12 小画布 ctx.filter 透明黑边出血），并软压纯白封面峰值。

const DEFAULT_MIDNIGHT_HUES = [
    '#1b2a4a',
    '#16243e',
    '#231f42',
    '#132b3a',
] as const;

let probeCanvas: HTMLCanvasElement | null = null;

/** 校验已完成加载的 HTMLImageElement 是否为 origin-clean（可安全用于 Canvas getImageData 与 WebGL texImage2D） */
export const isImageOriginClean = (img: HTMLImageElement): boolean => {
    if (typeof document === 'undefined') return false;
    if (!img.complete || (img.naturalWidth || img.width) <= 0) return false;
    try {
        if (!probeCanvas) {
            probeCanvas = document.createElement('canvas');
            probeCanvas.width = 1;
            probeCanvas.height = 1;
        }
        const ctx = probeCanvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return false;
        ctx.clearRect(0, 0, 1, 1);
        ctx.drawImage(img, 0, 0, 1, 1);
        ctx.getImageData(0, 0, 1, 1);
        return true;
    } catch {
        return false;
    }
};

/** 将原始封面 URL 规范化为 WebGL CORS 安全的请求地址列表（按优先级依次尝试） */
export const buildCorsSafeCoverCandidates = (rawUrl: string | null | undefined): string[] => {
    const trimmed = rawUrl?.trim() ?? '';
    if (!trimmed) return [];

    if (
        trimmed.startsWith('blob:')
        || trimmed.startsWith('data:')
        || trimmed.startsWith('/')
        || trimmed.startsWith('folia-cover:')
    ) {
        return [trimmed];
    }

    const safeUrl = toSafeRemoteUrl(trimmed)?.trim() || trimmed;
    const isDesktopElectron = typeof window !== 'undefined' && Boolean((window as Window & { electron?: unknown }).electron);
    const candidates: string[] = [];

    if (!isDesktopElectron && isCoverFetchedThroughProxy(safeUrl)) {
        candidates.push(lyricProxyWebUrl(safeUrl));
    }

    // HTTPS WebXR 会话下若仍为 http:// 外链，优先尝试升级 https:// 以免混合内容拦截
    if (
        typeof window !== 'undefined'
        && window.location?.protocol === 'https:'
        && safeUrl.startsWith('http://')
    ) {
        const upgraded = `https://${safeUrl.slice('http://'.length)}`;
        if (!candidates.includes(upgraded)) {
            candidates.push(upgraded);
        }
    }

    if (!candidates.includes(safeUrl)) {
        candidates.push(safeUrl);
    }

    if (!isDesktopElectron && /^https?:\/\//i.test(safeUrl)) {
        const proxied = lyricProxyWebUrl(safeUrl);
        if (!candidates.includes(proxied)) {
            candidates.push(proxied);
        }
    }

    return candidates;
};

/**
 * 异步加载 100% CORS 干净的 HTMLImageElement：
 * 绝不回退到无 crossOrigin 的污染加载，从根源避免 WebGL2 texImage2D 抛出 SecurityError。
 */
export const loadCorsSafeImage = (
    rawUrl: string | null | undefined,
    onDone: (img: HTMLImageElement | null) => void,
): (() => void) => {
    let cancelled = false;
    const candidates = buildCorsSafeCoverCandidates(rawUrl);
    if (candidates.length === 0) {
        onDone(null);
        return () => {
            cancelled = true;
        };
    }

    const tryCandidate = (index: number) => {
        if (cancelled) return;
        if (index >= candidates.length) {
            onDone(null);
            return;
        }

        const candidate = candidates[index];
        const isLocalScheme = candidate.startsWith('blob:') || candidate.startsWith('data:');
        const img = new Image();
        if (!isLocalScheme) {
            img.crossOrigin = 'anonymous';
        }
        img.decoding = 'async';

        img.onload = () => {
            if (cancelled) return;
            if (isImageOriginClean(img)) {
                onDone(img);
            } else {
                tryCandidate(index + 1);
            }
        };

        img.onerror = () => {
            if (cancelled) return;
            tryCandidate(index + 1);
        };

        img.src = candidate;
    };

    tryCandidate(0);
    return () => {
        cancelled = true;
    };
};

const _scratchColor = new THREE.Color();
const _hsl = { h: 0.61, s: 0.45, l: 0.28 };

/**
 * Micro-OLED 去白光深空色相提纯器：
 * Folia 默认暗色主题的 primaryColor/accentColor 为 `#f4f4f5`（近纯白文字色），日间底色为 `#f5f5f4`（珍珠白）。
 * 本函数彻底剥离低饱和高亮白光分量：
 * - 若输入为纯白 / 浅灰 / 纯黑（s < 0.13），自动映射为静谧午夜深蓝，绝不向 VR 天空注入白雾；
 * - 若输入具有明确色相，则保留真实色相并将明度统一归一化至暗调区间，交由着色器在 sRGB <= 4%~7% 护眼上限内微光着色。
 */
export const sanitizeDarkCosmosTint = (
    cssColor: string | null | undefined,
    fallbackHex: string = DEFAULT_MIDNIGHT_HUES[0],
    outColor?: THREE.Color,
): THREE.Color => {
    const out = outColor ?? new THREE.Color();
    let parsedOk = false;
    if (cssColor && cssColor.trim()) {
        try {
            _scratchColor.set(cssColor.trim());
            parsedOk = true;
        } catch {
            parsedOk = false;
        }
    }
    if (!parsedOk) {
        _scratchColor.set(fallbackHex);
    }

    _scratchColor.getHSL(_hsl, THREE.SRGBColorSpace);

    if (_hsl.s < 0.13) {
        // 无彩度白/灰（如 #f4f4f5）：剥离白光，回退为极静谧的深空冷蓝
        out.setHSL(0.615, 0.46, 0.26, THREE.SRGBColorSpace);
    } else {
        const cleanS = THREE.MathUtils.clamp(_hsl.s, 0.34, 0.76);
        const cleanL = THREE.MathUtils.clamp(_hsl.l, 0.24, 0.36);
        out.setHSL(_hsl.h, cleanS, cleanL, THREE.SRGBColorSpace);
    }
    return out;
};

export interface DarkCosmosCoverAssets {
    /** 无透明黑边、已压制纯白眩光的平滑柔焦封面贴图（供莫奈/通用暗色余韵使用） */
    softTexture: THREE.CanvasTexture;
    /** 中等细节去眩光封面贴图（供漫游暗调折光细纹/点阵采样） */
    crispTexture: THREE.CanvasTexture;
    /** 从封面四个空间象限提纯出的 4 组去白光深空暗色相（供隐现/通用微光呼吸使用） */
    darkPalette: [THREE.Color, THREE.Color, THREE.Color, THREE.Color];
}

const drawCenterCover = (
    ctx: CanvasRenderingContext2D,
    img: HTMLImageElement,
    dstW: number,
    dstH: number,
    overscan = 1.16,
) => {
    const srcW = Math.max(1, img.naturalWidth || img.width || dstW);
    const srcH = Math.max(1, img.naturalHeight || img.height || dstH);
    const scale = Math.max(dstW / srcW, dstH / srcH) * overscan;
    const drawW = srcW * scale;
    const drawH = srcH * scale;
    ctx.fillStyle = '#05070d';
    ctx.fillRect(0, 0, dstW, dstH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (dstW - drawW) * 0.5, (dstH - drawH) * 0.5, drawW, drawH);
};

/**
 * 在像素级软压封面的高亮度白斑（防止纯白/米白专辑封面在 VR 头显中产生亮块），
 * 同时从 20x20 降采样网格中提取 4 个空间象限的主导去白光色相。
 */
const extractPaletteAndDeGlarePixels = (
    canvas: HTMLCanvasElement,
): [THREE.Color, THREE.Color, THREE.Color, THREE.Color] => {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const fallbackPalette: [THREE.Color, THREE.Color, THREE.Color, THREE.Color] = [
        sanitizeDarkCosmosTint(DEFAULT_MIDNIGHT_HUES[0]),
        sanitizeDarkCosmosTint(DEFAULT_MIDNIGHT_HUES[1]),
        sanitizeDarkCosmosTint(DEFAULT_MIDNIGHT_HUES[2]),
        sanitizeDarkCosmosTint(DEFAULT_MIDNIGHT_HUES[3]),
    ];
    if (!ctx) return fallbackPalette;

    const w = canvas.width;
    const h = canvas.height;
    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData.data;

    const quadSums = [
        { r: 0, g: 0, b: 0, weight: 0 },
        { r: 0, g: 0, b: 0, weight: 0 },
        { r: 0, g: 0, b: 0, weight: 0 },
        { r: 0, g: 0, b: 0, weight: 0 },
    ];

    const halfW = w * 0.5;
    const halfH = h * 0.5;

    for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
            const idx = (y * w + x) * 4;
            let r = data[idx] / 255;
            let g = data[idx + 1] / 255;
            let b = data[idx + 2] / 255;

            const maxC = Math.max(r, g, b);
            const minC = Math.min(r, g, b);
            const chroma = maxC - minC;
            const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;

            // 有彩度的像素赋予更高取色权重，过滤封面留白底与黑边
            const weight = (0.08 + chroma * 1.8) * (1 - Math.abs(luma - 0.46));
            const qIdx = (y >= halfH ? 2 : 0) + (x >= halfW ? 1 : 0);
            quadSums[qIdx].r += r * weight;
            quadSums[qIdx].g += g * weight;
            quadSums[qIdx].b += b * weight;
            quadSums[qIdx].weight += weight;

            // 软膝去白光压制：压低高明度低饱和白块，保证画布 100% 不透明且绝无刺眼亮白区
            const desaturatedWhiteness = Math.max(0, luma - chroma * 0.85);
            if (desaturatedWhiteness > 0.32 || luma > 0.45) {
                const scale = (0.42 / (0.42 + luma * 0.95)) * (1 - desaturatedWhiteness * 0.42);
                r *= scale;
                g *= scale;
                b *= scale;
            }

            data[idx] = Math.round(THREE.MathUtils.clamp(r, 0, 1) * 255);
            data[idx + 1] = Math.round(THREE.MathUtils.clamp(g, 0, 1) * 255);
            data[idx + 2] = Math.round(THREE.MathUtils.clamp(b, 0, 1) * 255);
            data[idx + 3] = 255;
        }
    }

    ctx.putImageData(imgData, 0, 0);

    return quadSums.map((q, idx) => {
        if (q.weight <= 1e-4) {
            return sanitizeDarkCosmosTint(DEFAULT_MIDNIGHT_HUES[idx]);
        }
        _scratchColor.setRGB(q.r / q.weight, q.g / q.weight, q.b / q.weight, THREE.SRGBColorSpace);
        return sanitizeDarkCosmosTint(`#${_scratchColor.getHexString()}`, DEFAULT_MIDNIGHT_HUES[idx]);
    }) as [THREE.Color, THREE.Color, THREE.Color, THREE.Color];
};

const toCanvasTexture = (canvas: HTMLCanvasElement): THREE.CanvasTexture => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
};

/**
 * 从 CORS 干净的封面图像烘焙：
 * - 不使用小画布 `ctx.filter = 'blur(...)'`（杜绝 12x12 画布边界混入透明黑），纯靠不透明画布多级双线性金字塔缩放平滑融合；
 * - 自动压制纯白封面亮斑并输出 4 象限去白光深空色板。
 */
export const bakeDarkCosmosCoverAssets = (img: HTMLImageElement): DarkCosmosCoverAssets => {
    // 1. 中等细节去眩光贴图（192x192 -> 96x96 去白斑 -> 192x192）
    const crispBase = document.createElement('canvas');
    crispBase.width = 96;
    crispBase.height = 96;
    const crispBaseCtx = crispBase.getContext('2d')!;
    drawCenterCover(crispBaseCtx, img, 96, 96, 1.14);
    const darkPalette = extractPaletteAndDeGlarePixels(crispBase);

    const crispFinal = document.createElement('canvas');
    crispFinal.width = 192;
    crispFinal.height = 192;
    const crispFinalCtx = crispFinal.getContext('2d')!;
    crispFinalCtx.imageSmoothingEnabled = true;
    crispFinalCtx.imageSmoothingQuality = 'high';
    crispFinalCtx.drawImage(crispBase, 0, 0, 96, 96, 0, 0, 192, 192);

    // 2. 纯双线性不透明金字塔柔焦贴图（96 -> 36 -> 14 -> 7 -> 24 -> 96 -> 160，零透明黑边出血）
    const pyramidSizes = [36, 14, 7, 24, 96, 160];
    let prevCanvas: HTMLCanvasElement = crispBase;
    for (let i = 0; i < pyramidSizes.length; i += 1) {
        const sz = pyramidSizes[i];
        const stepCanvas = document.createElement('canvas');
        stepCanvas.width = sz;
        stepCanvas.height = sz;
        const stepCtx = stepCanvas.getContext('2d')!;
        stepCtx.imageSmoothingEnabled = true;
        stepCtx.imageSmoothingQuality = 'high';
        stepCtx.drawImage(prevCanvas, 0, 0, prevCanvas.width, prevCanvas.height, 0, 0, sz, sz);
        prevCanvas = stepCanvas;
    }

    return {
        softTexture: toCanvasTexture(prevCanvas),
        crispTexture: toCanvasTexture(crispFinal),
        darkPalette,
    };
};
