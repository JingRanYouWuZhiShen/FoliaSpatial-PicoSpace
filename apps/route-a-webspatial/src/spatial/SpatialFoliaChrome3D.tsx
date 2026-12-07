import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import type { MotionValue } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import type { SongResult, StageLoopMode, Theme, VisualizerMode } from '../types';
import { getVisualizerModeLabel, VISUALIZER_REGISTRY } from '../components/visualizer/registry';
import {
    getVisualizerBackgroundModeLabel,
    VISUALIZER_BACKGROUND_REGISTRY,
} from '../components/visualizer/backgrounds/registry';
import { resolveVisualizerBackgroundMode } from '../stores/visualizerSettingsPersistence';
import { useVisualizerSettingsStore } from '../stores/useVisualizerSettingsStore';
import { SpatialInteractiveMesh, type SpatialHitInfo } from './SpatialXrInputSystem';
import type { SpatialComfortMode, SpatialEnvironmentMode } from './usePicoSpatialStore';

// src/spatial/SpatialFoliaChrome3D.tsx
// 全景 WebXR 下的 Folia 原版风格底部播控套件：
// 左：NowPlayingToast 圆角胶囊（圆形封面 + 正在播放标签 + 歌名/歌手）
// 中：FloatingPlayerControls 圆角胶囊（主色圆形播放/暂停 + < 歌名 > + 进度条与等宽时间 + 循环 / 退出全景槽位）
// 右：PanelHandle 圆形按钮（展开/收起右侧 Folia 风格外观与队列面板）

const UI_FONT = 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
const MONO_FONT = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

const formatTime = (sec: number): string => {
    if (!Number.isFinite(sec) || sec <= 0) return '00:00';
    const total = Math.floor(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

const roundedRect = (
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
) => {
    const rad = Math.min(r, w * 0.5, h * 0.5);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
};

const truncateText = (
    ctx: CanvasRenderingContext2D,
    text: string,
    maxWidth: number,
): string => {
    if (!text) return '';
    if (ctx.measureText(text).width <= maxWidth) return text;
    let out = text;
    while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
        out = out.slice(0, -1);
    }
    return `${out}…`;
};

const contrastInkForHex = (color: string, fallback: string): string => {
    const hex = color.trim();
    const m = /^#([0-9a-f]{6})$/i.exec(hex);
    if (!m) return fallback;
    const n = parseInt(m[1], 16);
    const r = (n >> 16) & 255;
    const g = (n >> 8) & 255;
    const b = n & 255;
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance > 0.58 ? '#09090b' : '#ffffff';
};

// --- Vector Icon Helpers (Lucide Stroke Aesthetics) ---

const drawChevronLeft = (ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) => {
    const s = size * 0.5;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2.5, size * 0.14);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(cx + s * 0.4, cy - s * 0.78);
    ctx.lineTo(cx - s * 0.4, cy);
    ctx.lineTo(cx + s * 0.4, cy + s * 0.78);
    ctx.stroke();
    ctx.restore();
};

const drawChevronRight = (ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) => {
    const s = size * 0.5;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2.5, size * 0.14);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - s * 0.4, cy - s * 0.78);
    ctx.lineTo(cx + s * 0.4, cy);
    ctx.lineTo(cx - s * 0.4, cy + s * 0.78);
    ctx.stroke();
    ctx.restore();
};

const drawPlayIcon = (ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) => {
    const r = size * 0.48;
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.55, cy - r * 0.85);
    ctx.lineTo(cx + r * 0.92, cy);
    ctx.lineTo(cx - r * 0.55, cy + r * 0.85);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
};

const drawPauseIcon = (ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) => {
    const barW = size * 0.22;
    const barH = size * 0.76;
    const gap = size * 0.16;
    ctx.save();
    ctx.fillStyle = color;
    roundedRect(ctx, cx - gap * 0.5 - barW, cy - barH * 0.5, barW, barH, barW * 0.4);
    ctx.fill();
    roundedRect(ctx, cx + gap * 0.5, cy - barH * 0.5, barW, barH, barW * 0.4);
    ctx.fill();
    ctx.restore();
};

const drawRepeatIcon = (
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    size: number,
    color: string,
    isOne: boolean,
) => {
    const w = size * 0.84;
    const h = size * 0.56;
    const x0 = cx - w * 0.5;
    const y0 = cy - h * 0.5;
    const x1 = cx + w * 0.5;
    const y1 = cy + h * 0.5;
    const r = size * 0.14;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2.6, size * 0.11);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Top path -> right arrow
    ctx.beginPath();
    ctx.moveTo(x0, cy - r * 0.3);
    ctx.lineTo(x0, y0 + r);
    ctx.quadraticCurveTo(x0, y0, x0 + r, y0);
    ctx.lineTo(x1, y0);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x1 - r * 1.1, y0 - r * 0.95);
    ctx.lineTo(x1, y0);
    ctx.lineTo(x1 - r * 1.1, y0 + r * 0.95);
    ctx.stroke();

    // Bottom path -> left arrow
    ctx.beginPath();
    ctx.moveTo(x1, cy + r * 0.3);
    ctx.lineTo(x1, y1 - r);
    ctx.quadraticCurveTo(x1, y1, x1 - r, y1);
    ctx.lineTo(x0, y1);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x0 + r * 1.1, y1 - r * 0.95);
    ctx.lineTo(x0, y1);
    ctx.lineTo(x0 + r * 1.1, y1 + r * 0.95);
    ctx.stroke();

    if (isOne) {
        ctx.fillStyle = color;
        ctx.font = `700 ${Math.round(size * 0.38)}px ${UI_FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('1', cx, cy + 1);
    }
    ctx.restore();
};

const drawMinimize2Icon = (ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) => {
    const d = size * 0.36;
    const inner = size * 0.12;
    const arm = size * 0.2;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2.6, size * 0.11);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Top-right inward arrow
    ctx.beginPath();
    ctx.moveTo(cx + d, cy - d);
    ctx.lineTo(cx + inner, cy - inner);
    ctx.moveTo(cx + inner, cy - inner - arm);
    ctx.lineTo(cx + inner, cy - inner);
    ctx.lineTo(cx + inner + arm, cy - inner);
    ctx.stroke();

    // Bottom-left inward arrow
    ctx.beginPath();
    ctx.moveTo(cx - d, cy + d);
    ctx.lineTo(cx - inner, cy + inner);
    ctx.moveTo(cx - inner, cy + inner + arm);
    ctx.lineTo(cx - inner, cy + inner);
    ctx.lineTo(cx - inner - arm, cy + inner);
    ctx.stroke();
    ctx.restore();
};

const drawSettings2Icon = (ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) => {
    const halfW = size * 0.42;
    const rowOffset = size * 0.2;
    const knobR = size * 0.11;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(3, size * 0.1);
    ctx.lineCap = 'round';

    // Top slider
    ctx.beginPath();
    ctx.moveTo(cx - halfW, cy - rowOffset);
    ctx.lineTo(cx + halfW * 0.2, cy - rowOffset);
    ctx.moveTo(cx + halfW * 0.65, cy - rowOffset);
    ctx.lineTo(cx + halfW, cy - rowOffset);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + halfW * 0.42, cy - rowOffset, knobR, 0, Math.PI * 2);
    ctx.stroke();

    // Bottom slider
    ctx.beginPath();
    ctx.moveTo(cx - halfW, cy + rowOffset);
    ctx.lineTo(cx - halfW * 0.65, cy + rowOffset);
    ctx.moveTo(cx - halfW * 0.2, cy + rowOffset);
    ctx.lineTo(cx + halfW, cy + rowOffset);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx - halfW * 0.42, cy + rowOffset, knobR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
};

const drawCloseXIcon = (ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) => {
    const r = size * 0.34;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(3, size * 0.11);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - r, cy - r);
    ctx.lineTo(cx + r, cy + r);
    ctx.moveTo(cx + r, cy - r);
    ctx.lineTo(cx - r, cy + r);
    ctx.stroke();
    ctx.restore();
};

const drawMusicNoteIcon = (ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) => {
    const s = size * 0.45;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = Math.max(2.5, size * 0.1);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - s * 0.22, cy + s * 0.45);
    ctx.lineTo(cx - s * 0.22, cy - s * 0.48);
    ctx.lineTo(cx + s * 0.62, cy - s * 0.68);
    ctx.lineTo(cx + s * 0.62, cy + s * 0.25);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx - s * 0.42, cy + s * 0.48, s * 0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx + s * 0.42, cy + s * 0.28, s * 0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
};

const createHiDpiCanvasTexture = (width: number, height: number) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.anisotropy = 8;
    return { canvas, ctx, texture };
};

export interface SpatialFoliaChrome3DProps {
    theme: Theme;
    isDaylight: boolean;
    visualizerMode: VisualizerMode;
    songTitle?: string | null;
    songArtist?: string | null;
    coverUrl?: string | null;
    paused: boolean;
    currentTime: MotionValue<number>;
    duration: number;
    loopMode: StageLoopMode;
    preferredEnv: SpatialEnvironmentMode;
    comfortMode: SpatialComfortMode;
    queue: SongResult[];
    currentSongId: SongResult['id'] | null;
    onTogglePlay: () => void;
    onPrevTrack: () => void;
    onNextTrack: () => void;
    onSeekRatio: (ratio01: number) => void;
    onToggleLoop: () => void;
    onSetVisualizerMode: (mode: VisualizerMode) => void;
    onSelectEnv: (env: SpatialEnvironmentMode) => void;
    onSelectComfortMode: (mode: SpatialComfortMode) => void;
    onSelectSong: (song: SongResult) => void;
    onExitXr: () => void;
}

type CapsuleHoverId = 'play' | 'prev' | 'next' | 'seek' | 'loop' | 'exit' | null;
type PanelHoverId =
    | 'style-prev'
    | 'style-next'
    | 'bg-prev'
    | 'bg-next'
    | 'env-vr'
    | 'env-mr'
    | 'motion-glide'
    | 'motion-anchor'
    | 'queue-prev'
    | 'queue-next'
    | `track-${number}`
    | null;

const QUEUE_PAGE_SIZE = 5;

export const SpatialFoliaChrome3D: React.FC<SpatialFoliaChrome3DProps> = ({
    theme,
    isDaylight,
    visualizerMode,
    songTitle,
    songArtist,
    coverUrl,
    paused,
    currentTime,
    duration,
    loopMode,
    preferredEnv,
    comfortMode,
    queue,
    currentSongId,
    onTogglePlay,
    onPrevTrack,
    onNextTrack,
    onSeekRatio,
    onToggleLoop,
    onSetVisualizerMode,
    onSelectEnv,
    onSelectComfortMode,
    onSelectSong,
    onExitXr,
}) => {
    const { t } = useTranslation();
    const visualizerBackgroundMode = useVisualizerSettingsStore(s => s.visualizerBackgroundMode);
    const setVisualizerBackgroundMode = useVisualizerSettingsStore(s => s.handleSetVisualizerBackgroundMode);
    const resolvedBgMode = resolveVisualizerBackgroundMode(visualizerBackgroundMode, visualizerMode);

    const [panelOpen, setPanelOpen] = useState(false);
    const [queuePage, setQueuePage] = useState(0);
    const [toastHovered, setToastHovered] = useState(false);
    const [handleHovered, setHandleHovered] = useState(false);
    const [capsuleHover, setCapsuleHover] = useState<CapsuleHoverId>(null);
    const [panelHover, setPanelHover] = useState<PanelHoverId>(null);
    const [coverImg, setCoverImg] = useState<HTMLImageElement | null>(null);

    const totalQueuePages = Math.max(1, Math.ceil(queue.length / QUEUE_PAGE_SIZE));
    const safeQueuePage = Math.min(queuePage, totalQueuePages - 1);
    const visibleTracks = useMemo(
        () => queue.slice(safeQueuePage * QUEUE_PAGE_SIZE, (safeQueuePage + 1) * QUEUE_PAGE_SIZE),
        [queue, safeQueuePage],
    );

    // 异步载入专辑封面图（用于左侧 NowPlayingToast 圆形封面）
    useEffect(() => {
        if (!coverUrl) {
            setCoverImg(null);
            return undefined;
        }
        let cancelled = false;
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
            if (!cancelled) setCoverImg(img);
        };
        img.onerror = () => {
            if (!cancelled) setCoverImg(null);
        };
        img.src = coverUrl;
        return () => {
            cancelled = true;
        };
    }, [coverUrl]);

    // 1. 左侧 NowPlayingToast 纹理
    const toastTex = useMemo(() => createHiDpiCanvasTexture(720, 176), []);
    // 2. 中间 FloatingPlayerControls 胶囊纹理
    const capsuleTex = useMemo(() => createHiDpiCanvasTexture(1560, 236), []);
    // 3. 右侧 PanelHandle 圆形按钮纹理
    const handleTex = useMemo(() => createHiDpiCanvasTexture(192, 192), []);
    // 4. 展开的右侧 Folia 面板纹理
    const panelTex = useMemo(() => createHiDpiCanvasTexture(1080, 1320), []);

    useEffect(() => () => {
        toastTex.texture.dispose();
        capsuleTex.texture.dispose();
        handleTex.texture.dispose();
        panelTex.texture.dispose();
    }, [toastTex, capsuleTex, handleTex, panelTex]);

    // 样式 / 背景步进
    const stepVisualizerMode = (dir: -1 | 1) => {
        const idx = VISUALIZER_REGISTRY.findIndex(entry => entry.mode === visualizerMode);
        const nextIdx = ((idx < 0 ? 0 : idx) + dir + VISUALIZER_REGISTRY.length) % VISUALIZER_REGISTRY.length;
        onSetVisualizerMode(VISUALIZER_REGISTRY[nextIdx].mode);
    };

    const stepBackgroundMode = (dir: -1 | 1) => {
        const idx = VISUALIZER_BACKGROUND_REGISTRY.findIndex(entry => entry.mode === resolvedBgMode);
        const nextIdx = ((idx < 0 ? 0 : idx) + dir + VISUALIZER_BACKGROUND_REGISTRY.length) % VISUALIZER_BACKGROUND_REGISTRY.length;
        setVisualizerBackgroundMode(VISUALIZER_BACKGROUND_REGISTRY[nextIdx].mode);
    };

    // 绘制左侧 NowPlayingToast 圆角胶囊
    useEffect(() => {
        const ctx = toastTex.ctx;
        if (!ctx) return;
        const W = 720;
        const H = 176;
        ctx.clearRect(0, 0, W, H);

        roundedRect(ctx, 4, 4, W - 8, H - 8, (H - 8) * 0.5);
        ctx.fillStyle = isDaylight
            ? (toastHovered ? 'rgba(255, 255, 255, 0.72)' : 'rgba(255, 255, 255, 0.56)')
            : (toastHovered ? 'rgba(18, 18, 22, 0.70)' : 'rgba(10, 10, 13, 0.54)');
        ctx.fill();
        ctx.strokeStyle = isDaylight ? 'rgba(0, 0, 0, 0.10)' : 'rgba(255, 255, 255, 0.11)';
        ctx.lineWidth = 2;
        ctx.stroke();

        // 圆形封面（44px 等比放大至 132px）
        const cx = 88;
        const cy = 88;
        const r = 64;
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.clip();
        ctx.fillStyle = isDaylight ? '#e4e4e7' : '#27272a';
        ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
        if (coverImg) {
            ctx.drawImage(coverImg, cx - r, cy - r, r * 2, r * 2);
        } else {
            drawMusicNoteIcon(ctx, cx, cy, 48, isDaylight ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.35)');
        }
        ctx.restore();

        // 文本区：正在播放标签 / 歌名 / 歌手
        const textX = 176;
        const maxTextW = W - textX - 44;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';

        ctx.fillStyle = isDaylight ? 'rgba(0, 0, 0, 0.45)' : 'rgba(255, 255, 255, 0.45)';
        ctx.font = `600 22px ${UI_FONT}`;
        ctx.fillText(t('ui.stageTrackPillNow').toUpperCase(), textX, 48);

        ctx.fillStyle = isDaylight ? '#18181b' : '#ffffff';
        ctx.font = `700 34px ${UI_FONT}`;
        ctx.fillText(truncateText(ctx, songTitle || t('player.noTrack'), maxTextW), textX, 92);

        ctx.fillStyle = isDaylight ? 'rgba(0, 0, 0, 0.55)' : 'rgba(255, 255, 255, 0.52)';
        ctx.font = `500 26px ${UI_FONT}`;
        ctx.fillText(truncateText(ctx, songArtist || t('player.unknownArtist'), maxTextW), textX, 132);

        toastTex.texture.needsUpdate = true;
    }, [toastTex, isDaylight, toastHovered, coverImg, songTitle, songArtist, t]);

    // 绘制右侧 PanelHandle 圆形按钮
    useEffect(() => {
        const ctx = handleTex.ctx;
        if (!ctx) return;
        const S = 192;
        ctx.clearRect(0, 0, S, S);

        ctx.beginPath();
        ctx.arc(S * 0.5, S * 0.5, S * 0.46, 0, Math.PI * 2);
        if (panelOpen) {
            ctx.fillStyle = '#ffffff';
        } else if (isDaylight) {
            ctx.fillStyle = handleHovered ? 'rgba(255, 255, 255, 0.88)' : 'rgba(255, 255, 255, 0.72)';
        } else {
            ctx.fillStyle = handleHovered ? 'rgba(28, 28, 34, 0.76)' : 'rgba(10, 10, 13, 0.54)';
        }
        ctx.fill();

        if (!panelOpen) {
            ctx.strokeStyle = isDaylight ? 'rgba(0, 0, 0, 0.10)' : 'rgba(255, 255, 255, 0.11)';
            ctx.lineWidth = 2.5;
            ctx.stroke();
        }

        if (panelOpen) {
            drawCloseXIcon(ctx, S * 0.5, S * 0.5, 68, '#09090b');
        } else {
            drawSettings2Icon(ctx, S * 0.5, S * 0.5, 68, isDaylight ? '#18181b' : '#ffffff');
        }

        handleTex.texture.needsUpdate = true;
    }, [handleTex, panelOpen, isDaylight, handleHovered]);

    // 绘制中间 FloatingPlayerControls 胶囊（按进度量化刷新，避免 90Hz 冗余重绘）
    const lastCapsuleKeyRef = useRef('');
    const drawCapsule = (nowSec: number) => {
        const ctx = capsuleTex.ctx;
        if (!ctx) return;
        const W = 1560;
        const H = 236;
        const progress = duration > 0 ? clamp01(nowSec / duration) : 0;
        const primary = theme.primaryColor || '#ffffff';
        const playInk = contrastInkForHex(primary, isDaylight ? '#ffffff' : '#09090b');
        const mainText = isDaylight ? '#18181b' : '#ffffff';
        const mutedText = isDaylight ? 'rgba(0, 0, 0, 0.52)' : 'rgba(255, 255, 255, 0.52)';
        const subtleFill = isDaylight ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.12)';

        ctx.clearRect(0, 0, W, H);

        // 胶囊玻璃主体
        roundedRect(ctx, 4, 4, W - 8, H - 8, (H - 8) * 0.5);
        ctx.fillStyle = isDaylight ? 'rgba(255, 255, 255, 0.66)' : 'rgba(10, 10, 13, 0.58)';
        ctx.fill();
        ctx.strokeStyle = isDaylight ? 'rgba(0, 0, 0, 0.09)' : 'rgba(255, 255, 255, 0.09)';
        ctx.lineWidth = 2;
        ctx.stroke();

        // 1. 左侧主色圆形播放/暂停按钮
        const playCx = 118;
        const playCy = H * 0.5;
        const playR = capsuleHover === 'play' ? 76 : 72;
        ctx.beginPath();
        ctx.arc(playCx, playCy, playR, 0, Math.PI * 2);
        ctx.fillStyle = primary;
        ctx.fill();
        if (paused) {
            drawPlayIcon(ctx, playCx + 3, playCy, 56, playInk);
        } else {
            drawPauseIcon(ctx, playCx, playCy, 56, playInk);
        }

        // 2. 中上：< 歌名 >
        const titleY = 76;
        const prevCx = 278;
        const nextCx = 1236;
        if (capsuleHover === 'prev') {
            ctx.beginPath();
            ctx.arc(prevCx, titleY, 34, 0, Math.PI * 2);
            ctx.fillStyle = subtleFill;
            ctx.fill();
        }
        drawChevronLeft(ctx, prevCx, titleY, 34, capsuleHover === 'prev' ? mainText : mutedText);

        ctx.fillStyle = mainText;
        ctx.font = `700 36px ${UI_FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(truncateText(ctx, songTitle || t('player.noTrack'), 860), 757, titleY);

        if (capsuleHover === 'next') {
            ctx.beginPath();
            ctx.arc(nextCx, titleY, 34, 0, Math.PI * 2);
            ctx.fillStyle = subtleFill;
            ctx.fill();
        }
        drawChevronRight(ctx, nextCx, titleY, 34, capsuleHover === 'next' ? mainText : mutedText);

        // 3. 中下：等宽时间 + 细圆角进度条 + 等宽总时长
        const barY = 158;
        ctx.font = `500 24px ${MONO_FONT}`;
        ctx.fillStyle = mutedText;
        ctx.textAlign = 'right';
        ctx.fillText(formatTime(nowSec), 328, barY);

        const trackX = 350;
        const trackW = 814;
        const trackH = capsuleHover === 'seek' ? 16 : 12;
        roundedRect(ctx, trackX, barY - trackH * 0.5, trackW, trackH, trackH * 0.5);
        ctx.fillStyle = isDaylight ? 'rgba(0, 0, 0, 0.09)' : 'rgba(255, 255, 255, 0.14)';
        ctx.fill();

        const fillW = Math.max(trackH, trackW * progress);
        if (progress > 0.002) {
            roundedRect(ctx, trackX, barY - trackH * 0.5, fillW, trackH, trackH * 0.5);
            ctx.fillStyle = primary;
            ctx.fill();
        }
        if (capsuleHover === 'seek') {
            ctx.beginPath();
            ctx.arc(trackX + trackW * progress, barY, 13, 0, Math.PI * 2);
            ctx.fillStyle = mainText;
            ctx.fill();
        }

        ctx.textAlign = 'left';
        ctx.fillStyle = mutedText;
        ctx.fillText(formatTime(duration), 1186, barY);

        // 4. 右侧双圆形槽位：循环模式 & 退出全景
        const loopCx = 1352;
        const exitCx = 1456;
        const slotR = 44;

        // Loop slot
        if (capsuleHover === 'loop' || loopMode !== 'off') {
            ctx.beginPath();
            ctx.arc(loopCx, playCy, slotR, 0, Math.PI * 2);
            ctx.fillStyle = capsuleHover === 'loop'
                ? subtleFill
                : (isDaylight ? 'rgba(0,0,0,0.05)' : 'rgba(255,255,255,0.08)');
            ctx.fill();
        }
        drawRepeatIcon(
            ctx,
            loopCx,
            playCy,
            40,
            loopMode !== 'off' ? primary : (capsuleHover === 'loop' ? mainText : mutedText),
            loopMode === 'one',
        );

        // Exit panoramic slot
        if (capsuleHover === 'exit') {
            ctx.beginPath();
            ctx.arc(exitCx, playCy, slotR, 0, Math.PI * 2);
            ctx.fillStyle = subtleFill;
            ctx.fill();
        }
        drawMinimize2Icon(ctx, exitCx, playCy, 40, capsuleHover === 'exit' ? mainText : mutedText);

        capsuleTex.texture.needsUpdate = true;
    };

    useFrame(() => {
        const now = currentTime.get();
        const quantized = Math.floor(now * 4);
        const key = `${quantized}|${Math.floor(duration)}|${paused ? 1 : 0}|${loopMode}|${capsuleHover ?? ''}|${isDaylight ? 1 : 0}|${theme.primaryColor}|${songTitle ?? ''}`;
        if (key !== lastCapsuleKeyRef.current) {
            lastCapsuleKeyRef.current = key;
            drawCapsule(now);
        }
    });

    // 绘制展开的右侧 Folia 风格面板
    useEffect(() => {
        if (!panelOpen) return;
        const ctx = panelTex.ctx;
        if (!ctx) return;
        const W = 1080;
        const H = 1320;
        const primary = theme.primaryColor || '#ffffff';
        const mainText = isDaylight ? '#18181b' : '#ffffff';
        const mutedText = isDaylight ? 'rgba(0, 0, 0, 0.52)' : 'rgba(255, 255, 255, 0.52)';
        const chipBg = isDaylight ? 'rgba(0, 0, 0, 0.06)' : 'rgba(255, 255, 255, 0.07)';
        const chipHoverBg = isDaylight ? 'rgba(0, 0, 0, 0.12)' : 'rgba(255, 255, 255, 0.15)';
        const activeInk = contrastInkForHex(primary, isDaylight ? '#ffffff' : '#09090b');

        ctx.clearRect(0, 0, W, H);

        // 面板玻璃主体
        roundedRect(ctx, 4, 4, W - 8, H - 8, 48);
        ctx.fillStyle = isDaylight ? 'rgba(250, 250, 252, 0.88)' : 'rgba(12, 12, 16, 0.82)';
        ctx.fill();
        ctx.strokeStyle = isDaylight ? 'rgba(0, 0, 0, 0.09)' : 'rgba(255, 255, 255, 0.10)';
        ctx.lineWidth = 2;
        ctx.stroke();

        // 辅助绘制步进行（歌词样式 / 背景）
        const drawStepperRow = (
            y: number,
            caption: string,
            valueLabel: string,
            prevId: PanelHoverId,
            nextId: PanelHoverId,
        ) => {
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = mutedText;
            ctx.font = `500 30px ${UI_FONT}`;
            ctx.fillText(caption, 56, y);

            const boxX = 360;
            const boxW = 664;
            const boxH = 82;
            const boxY = y - boxH * 0.5;
            roundedRect(ctx, boxX, boxY, boxW, boxH, 24);
            ctx.fillStyle = chipBg;
            ctx.fill();

            if (panelHover === prevId) {
                roundedRect(ctx, boxX + 6, boxY + 6, 92, boxH - 12, 18);
                ctx.fillStyle = chipHoverBg;
                ctx.fill();
            }
            if (panelHover === nextId) {
                roundedRect(ctx, boxX + boxW - 98, boxY + 6, 92, boxH - 12, 18);
                ctx.fillStyle = chipHoverBg;
                ctx.fill();
            }

            drawChevronLeft(ctx, boxX + 52, y, 30, panelHover === prevId ? mainText : mutedText);
            drawChevronRight(ctx, boxX + boxW - 52, y, 30, panelHover === nextId ? mainText : mutedText);

            ctx.textAlign = 'center';
            ctx.fillStyle = mainText;
            ctx.font = `600 32px ${UI_FONT}`;
            ctx.fillText(truncateText(ctx, valueLabel, boxW - 220), boxX + boxW * 0.5, y);
        };

        // 辅助绘制分段切换行（空间环境 / 镜台运镜）
        const drawSegmentedRow = (
            y: number,
            caption: string,
            leftLabel: string,
            rightLabel: string,
            isLeftActive: boolean,
            leftId: PanelHoverId,
            rightId: PanelHoverId,
        ) => {
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = mutedText;
            ctx.font = `500 30px ${UI_FONT}`;
            ctx.fillText(caption, 56, y);

            const boxX = 520;
            const boxW = 504;
            const boxH = 78;
            const boxY = y - boxH * 0.5;
            roundedRect(ctx, boxX, boxY, boxW, boxH, 22);
            ctx.fillStyle = chipBg;
            ctx.fill();

            const halfW = (boxW - 12) * 0.5;
            // Left segment
            roundedRect(ctx, boxX + 6, boxY + 6, halfW, boxH - 12, 16);
            if (isLeftActive) {
                ctx.fillStyle = primary;
                ctx.fill();
            } else if (panelHover === leftId) {
                ctx.fillStyle = chipHoverBg;
                ctx.fill();
            }

            // Right segment
            roundedRect(ctx, boxX + 6 + halfW, boxY + 6, halfW, boxH - 12, 16);
            if (!isLeftActive) {
                ctx.fillStyle = primary;
                ctx.fill();
            } else if (panelHover === rightId) {
                ctx.fillStyle = chipHoverBg;
                ctx.fill();
            }

            ctx.textAlign = 'center';
            ctx.font = `600 30px ${UI_FONT}`;
            ctx.fillStyle = isLeftActive ? activeInk : mainText;
            ctx.fillText(leftLabel, boxX + 6 + halfW * 0.5, y);
            ctx.fillStyle = !isLeftActive ? activeInk : mainText;
            ctx.fillText(rightLabel, boxX + 6 + halfW * 1.5, y);
        };

        drawStepperRow(
            106,
            t('ui.animationMode'),
            getVisualizerModeLabel(visualizerMode, t),
            'style-prev',
            'style-next',
        );
        drawStepperRow(
            216,
            t('options.visualizerBackgroundMode'),
            getVisualizerBackgroundModeLabel(resolvedBgMode, t),
            'bg-prev',
            'bg-next',
        );
        drawSegmentedRow(
            326,
            t('options.spatialEnvironment'),
            t('options.spatialEnvVr'),
            t('options.spatialEnvMr'),
            preferredEnv === 'vr',
            'env-vr',
            'env-mr',
        );
        drawSegmentedRow(
            432,
            t('options.spatialCameraMotion'),
            t('options.spatialMotionFollow'),
            t('options.spatialMotionFixed'),
            comfortMode === 'glide',
            'motion-glide',
            'motion-anchor',
        );

        // 分割线
        ctx.strokeStyle = isDaylight ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.08)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(56, 512);
        ctx.lineTo(W - 56, 512);
        ctx.stroke();

        // 队列标题与翻页
        const queueHeaderY = 574;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = mainText;
        ctx.font = `600 32px ${UI_FONT}`;
        ctx.fillText(`${t('ui.queue')} (${queue.length})`, 56, queueHeaderY);

        if (totalQueuePages > 1) {
            ctx.textAlign = 'center';
            ctx.fillStyle = mutedText;
            ctx.font = `500 26px ${MONO_FONT}`;
            ctx.fillText(`${safeQueuePage + 1}/${totalQueuePages}`, 870, queueHeaderY);

            if (panelHover === 'queue-prev') {
                roundedRect(ctx, 740, queueHeaderY - 30, 64, 60, 16);
                ctx.fillStyle = chipHoverBg;
                ctx.fill();
            }
            drawChevronLeft(ctx, 772, queueHeaderY, 28, safeQueuePage > 0 ? mainText : mutedText);

            if (panelHover === 'queue-next') {
                roundedRect(ctx, 936, queueHeaderY - 30, 64, 60, 16);
                ctx.fillStyle = chipHoverBg;
                ctx.fill();
            }
            drawChevronRight(ctx, 968, queueHeaderY, 28, safeQueuePage < totalQueuePages - 1 ? mainText : mutedText);
        }

        // 队列歌曲条目（5 条）
        visibleTracks.forEach((song, idx) => {
            const rowY = 678 + idx * 116;
            const rowTop = rowY - 48;
            const isCurrent = song.id === currentSongId;
            const isHovered = panelHover === `track-${idx}`;

            roundedRect(ctx, 48, rowTop, W - 96, 96, 24);
            if (isCurrent) {
                ctx.fillStyle = isDaylight ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.11)';
                ctx.fill();
            } else if (isHovered) {
                ctx.fillStyle = chipBg;
                ctx.fill();
            }

            if (isCurrent) {
                ctx.beginPath();
                ctx.arc(88, rowY, 7, 0, Math.PI * 2);
                ctx.fillStyle = primary;
                ctx.fill();
            } else {
                ctx.textAlign = 'center';
                ctx.fillStyle = mutedText;
                ctx.font = `500 24px ${MONO_FONT}`;
                ctx.fillText(String(safeQueuePage * QUEUE_PAGE_SIZE + idx + 1).padStart(2, '0'), 88, rowY);
            }

            ctx.textAlign = 'left';
            ctx.fillStyle = isCurrent ? primary : mainText;
            ctx.font = `600 30px ${UI_FONT}`;
            ctx.fillText(truncateText(ctx, song.name, W - 210), 126, rowY - 14);

            const artistStr = Array.isArray(song.artists)
                ? song.artists.map(a => a.name).join(' / ')
                : '';
            ctx.fillStyle = mutedText;
            ctx.font = `400 24px ${UI_FONT}`;
            ctx.fillText(truncateText(ctx, artistStr || t('player.unknownArtist'), W - 210), 126, rowY + 22);
        });

        panelTex.texture.needsUpdate = true;
    }, [
        panelOpen,
        panelTex,
        theme.primaryColor,
        isDaylight,
        visualizerMode,
        resolvedBgMode,
        preferredEnv,
        comfortMode,
        panelHover,
        queue.length,
        totalQueuePages,
        safeQueuePage,
        visibleTracks,
        currentSongId,
        t,
    ]);

    const handleSeekClick = (hit?: SpatialHitInfo) => {
        if (!hit?.uv) return;
        onSeekRatio(clamp01(hit.uv.x));
    };

    // 坐标辅助：将像素区域映射到 3D 平面局部坐标
    const pxToLocal = (
        cx: number,
        cy: number,
        bw: number,
        bh: number,
        canvasW: number,
        canvasH: number,
        planeW: number,
        planeH: number,
    ): { pos: [number, number, number]; size: [number, number] } => ({
        pos: [
            (cx / canvasW - 0.5) * planeW,
            (0.5 - cy / canvasH) * planeH,
            0.004,
        ],
        size: [
            (bw / canvasW) * planeW,
            (bh / canvasH) * planeH,
        ],
    });

    const CAPSULE_W = 0.78;
    const CAPSULE_H = 0.118;
    const PANEL_W = 0.54;
    const PANEL_H = 0.66;

    const hitPlay = pxToLocal(118, 118, 160, 160, 1560, 236, CAPSULE_W, CAPSULE_H);
    const hitPrev = pxToLocal(278, 76, 90, 86, 1560, 236, CAPSULE_W, CAPSULE_H);
    const hitNext = pxToLocal(1236, 76, 90, 86, 1560, 236, CAPSULE_W, CAPSULE_H);
    const hitSeek = pxToLocal(350 + 814 * 0.5, 158, 814, 72, 1560, 236, CAPSULE_W, CAPSULE_H);
    const hitLoop = pxToLocal(1352, 118, 96, 110, 1560, 236, CAPSULE_W, CAPSULE_H);
    const hitExit = pxToLocal(1456, 118, 96, 110, 1560, 236, CAPSULE_W, CAPSULE_H);

    const hitStylePrev = pxToLocal(412, 106, 108, 84, 1080, 1320, PANEL_W, PANEL_H);
    const hitStyleNext = pxToLocal(972, 106, 108, 84, 1080, 1320, PANEL_W, PANEL_H);
    const hitBgPrev = pxToLocal(412, 216, 108, 84, 1080, 1320, PANEL_W, PANEL_H);
    const hitBgNext = pxToLocal(972, 216, 108, 84, 1080, 1320, PANEL_W, PANEL_H);
    const hitEnvVr = pxToLocal(649, 326, 246, 80, 1080, 1320, PANEL_W, PANEL_H);
    const hitEnvMr = pxToLocal(895, 326, 246, 80, 1080, 1320, PANEL_W, PANEL_H);
    const hitMotionGlide = pxToLocal(649, 432, 246, 80, 1080, 1320, PANEL_W, PANEL_H);
    const hitMotionAnchor = pxToLocal(895, 432, 246, 80, 1080, 1320, PANEL_W, PANEL_H);
    const hitQueuePrev = pxToLocal(772, 574, 76, 68, 1080, 1320, PANEL_W, PANEL_H);
    const hitQueueNext = pxToLocal(968, 574, 76, 68, 1080, 1320, PANEL_W, PANEL_H);

    return (
        <group position={[0, 1.02, -1.16]} rotation={[-0.227, 0, 0]} renderOrder={40}>
            {/* 左：NowPlayingToast 圆角胶囊 */}
            <group position={[-0.63, 0, 0.035]} rotation={[0, 0.14, 0]}>
                <SpatialInteractiveMesh
                    onSpatialClick={() => setPanelOpen(v => !v)}
                    onSpatialHoverChange={setToastHovered}
                >
                    <planeGeometry args={[0.36, 0.088]} />
                    <meshBasicMaterial map={toastTex.texture} transparent toneMapped={false} />
                </SpatialInteractiveMesh>
            </group>

            {/* 中：FloatingPlayerControls 主播控胶囊 */}
            <group position={[0, 0, 0]}>
                <mesh>
                    <planeGeometry args={[CAPSULE_W, CAPSULE_H]} />
                    <meshBasicMaterial map={capsuleTex.texture} transparent toneMapped={false} />
                </mesh>

                <SpatialInteractiveMesh
                    position={hitPlay.pos}
                    onSpatialClick={onTogglePlay}
                    onSpatialHoverChange={h => setCapsuleHover(h ? 'play' : prev => (prev === 'play' ? null : prev))}
                >
                    <planeGeometry args={hitPlay.size} />
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                </SpatialInteractiveMesh>

                <SpatialInteractiveMesh
                    position={hitPrev.pos}
                    onSpatialClick={onPrevTrack}
                    onSpatialHoverChange={h => setCapsuleHover(h ? 'prev' : prev => (prev === 'prev' ? null : prev))}
                >
                    <planeGeometry args={hitPrev.size} />
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                </SpatialInteractiveMesh>

                <SpatialInteractiveMesh
                    position={hitNext.pos}
                    onSpatialClick={onNextTrack}
                    onSpatialHoverChange={h => setCapsuleHover(h ? 'next' : prev => (prev === 'next' ? null : prev))}
                >
                    <planeGeometry args={hitNext.size} />
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                </SpatialInteractiveMesh>

                <SpatialInteractiveMesh
                    position={hitSeek.pos}
                    onSpatialClick={handleSeekClick}
                    onSpatialHoverChange={h => setCapsuleHover(h ? 'seek' : prev => (prev === 'seek' ? null : prev))}
                >
                    <planeGeometry args={hitSeek.size} />
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                </SpatialInteractiveMesh>

                <SpatialInteractiveMesh
                    position={hitLoop.pos}
                    onSpatialClick={onToggleLoop}
                    onSpatialHoverChange={h => setCapsuleHover(h ? 'loop' : prev => (prev === 'loop' ? null : prev))}
                >
                    <planeGeometry args={hitLoop.size} />
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                </SpatialInteractiveMesh>

                <SpatialInteractiveMesh
                    position={hitExit.pos}
                    onSpatialClick={onExitXr}
                    onSpatialHoverChange={h => setCapsuleHover(h ? 'exit' : prev => (prev === 'exit' ? null : prev))}
                >
                    <planeGeometry args={hitExit.size} />
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                </SpatialInteractiveMesh>
            </group>

            {/* 右：PanelHandle 圆形按钮 */}
            <group position={[0.48, 0, 0.015]} rotation={[0, -0.08, 0]}>
                <SpatialInteractiveMesh
                    onSpatialClick={() => setPanelOpen(v => !v)}
                    onSpatialHoverChange={setHandleHovered}
                >
                    <planeGeometry args={[0.088, 0.088]} />
                    <meshBasicMaterial map={handleTex.texture} transparent toneMapped={false} />
                </SpatialInteractiveMesh>
            </group>

            {/* 展开的右侧 Folia 风格面板 */}
            {panelOpen && (
                <group position={[0.46, 0.44, 0.04]} rotation={[0.16, -0.18, 0]}>
                    <mesh>
                        <planeGeometry args={[PANEL_W, PANEL_H]} />
                        <meshBasicMaterial map={panelTex.texture} transparent toneMapped={false} />
                    </mesh>

                    <SpatialInteractiveMesh
                        position={hitStylePrev.pos}
                        onSpatialClick={() => stepVisualizerMode(-1)}
                        onSpatialHoverChange={h => setPanelHover(h ? 'style-prev' : prev => (prev === 'style-prev' ? null : prev))}
                    >
                        <planeGeometry args={hitStylePrev.size} />
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>
                    <SpatialInteractiveMesh
                        position={hitStyleNext.pos}
                        onSpatialClick={() => stepVisualizerMode(1)}
                        onSpatialHoverChange={h => setPanelHover(h ? 'style-next' : prev => (prev === 'style-next' ? null : prev))}
                    >
                        <planeGeometry args={hitStyleNext.size} />
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>

                    <SpatialInteractiveMesh
                        position={hitBgPrev.pos}
                        onSpatialClick={() => stepBackgroundMode(-1)}
                        onSpatialHoverChange={h => setPanelHover(h ? 'bg-prev' : prev => (prev === 'bg-prev' ? null : prev))}
                    >
                        <planeGeometry args={hitBgPrev.size} />
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>
                    <SpatialInteractiveMesh
                        position={hitBgNext.pos}
                        onSpatialClick={() => stepBackgroundMode(1)}
                        onSpatialHoverChange={h => setPanelHover(h ? 'bg-next' : prev => (prev === 'bg-next' ? null : prev))}
                    >
                        <planeGeometry args={hitBgNext.size} />
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>

                    <SpatialInteractiveMesh
                        position={hitEnvVr.pos}
                        onSpatialClick={() => onSelectEnv('vr')}
                        onSpatialHoverChange={h => setPanelHover(h ? 'env-vr' : prev => (prev === 'env-vr' ? null : prev))}
                    >
                        <planeGeometry args={hitEnvVr.size} />
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>
                    <SpatialInteractiveMesh
                        position={hitEnvMr.pos}
                        onSpatialClick={() => onSelectEnv('mr')}
                        onSpatialHoverChange={h => setPanelHover(h ? 'env-mr' : prev => (prev === 'env-mr' ? null : prev))}
                    >
                        <planeGeometry args={hitEnvMr.size} />
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>

                    <SpatialInteractiveMesh
                        position={hitMotionGlide.pos}
                        onSpatialClick={() => onSelectComfortMode('glide')}
                        onSpatialHoverChange={h => setPanelHover(h ? 'motion-glide' : prev => (prev === 'motion-glide' ? null : prev))}
                    >
                        <planeGeometry args={hitMotionGlide.size} />
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>
                    <SpatialInteractiveMesh
                        position={hitMotionAnchor.pos}
                        onSpatialClick={() => onSelectComfortMode('anchor')}
                        onSpatialHoverChange={h => setPanelHover(h ? 'motion-anchor' : prev => (prev === 'motion-anchor' ? null : prev))}
                    >
                        <planeGeometry args={hitMotionAnchor.size} />
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>

                    {totalQueuePages > 1 && (
                        <>
                            <SpatialInteractiveMesh
                                position={hitQueuePrev.pos}
                                onSpatialClick={() => setQueuePage(p => Math.max(0, p - 1))}
                                onSpatialHoverChange={h => setPanelHover(h ? 'queue-prev' : prev => (prev === 'queue-prev' ? null : prev))}
                            >
                                <planeGeometry args={hitQueuePrev.size} />
                                <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                            </SpatialInteractiveMesh>
                            <SpatialInteractiveMesh
                                position={hitQueueNext.pos}
                                onSpatialClick={() => setQueuePage(p => Math.min(totalQueuePages - 1, p + 1))}
                                onSpatialHoverChange={h => setPanelHover(h ? 'queue-next' : prev => (prev === 'queue-next' ? null : prev))}
                            >
                                <planeGeometry args={hitQueueNext.size} />
                                <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                            </SpatialInteractiveMesh>
                        </>
                    )}

                    {visibleTracks.map((song, idx) => {
                        const hitTrack = pxToLocal(540, 678 + idx * 116, 984, 96, 1080, 1320, PANEL_W, PANEL_H);
                        const hoverKey: PanelHoverId = `track-${idx}`;
                        return (
                            <SpatialInteractiveMesh
                                key={song.id}
                                position={hitTrack.pos}
                                onSpatialClick={() => onSelectSong(song)}
                                onSpatialHoverChange={h => setPanelHover(h ? hoverKey : prev => (prev === hoverKey ? null : prev))}
                            >
                                <planeGeometry args={hitTrack.size} />
                                <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                            </SpatialInteractiveMesh>
                        );
                    })}
                </group>
            )}
        </group>
    );
};
