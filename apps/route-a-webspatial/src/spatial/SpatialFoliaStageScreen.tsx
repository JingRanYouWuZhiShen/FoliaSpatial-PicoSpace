import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import type { VisualizerMode } from '../types';

// src/spatial/SpatialFoliaStageScreen.tsx
// 非 Diorama 模式下，将 Folia 原版播放页 [data-testid="player-visual-surface"] 的实时画面
// （含全部 Canvas/WebGL/Pixi 可视化与着色器背景）无缝投射至空间微曲巨幕；
// 对纯 DOM 排版歌词模式（classic / partita / tilt / cappella / claddagh / still）叠加原版排版歌词层。

const SCREEN_CANVAS_W = 1600;
const SCREEN_CANVAS_H = 900;
const SCREEN_RADIUS = 7.4;
const SCREEN_ARC_RAD = 0.52;
const SCREEN_HEIGHT = 2.15;
const SCREEN_SEGMENTS = 48;

const DOM_TEXT_MODES = new Set<VisualizerMode>([]);

const CENTERED_DOM_MODES = new Set<VisualizerMode>([]);

/** 沿父链（不触发 getComputedStyle 强制回流）快速累乘内联可见性与透明度，兼容样式过渡包裹层 */
const resolveElementInlineAlpha = (el: HTMLElement, stopAt: Element): number => {
    let alpha = 1;
    let cursor: HTMLElement | null = el;
    while (cursor && cursor !== stopAt) {
        const st = cursor.style;
        if (st.display === 'none' || st.visibility === 'hidden') return 0;
        if (st.opacity !== '') {
            const parsed = Number(st.opacity);
            if (Number.isFinite(parsed)) {
                if (parsed <= 0.002) return 0;
                alpha *= Math.min(1, parsed);
            }
        }
        cursor = cursor.parentElement;
    }
    return alpha;
};

const roundedRectPath = (
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
) => {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
};

const drawCoverFit = (
    ctx: CanvasRenderingContext2D,
    src: CanvasImageSource,
    srcW: number,
    srcH: number,
    dstW: number,
    dstH: number,
) => {
    if (srcW <= 0 || srcH <= 0) return;
    const srcRatio = srcW / srcH;
    const dstRatio = dstW / dstH;
    let drawW = dstW;
    let drawH = dstH;
    let offsetX = 0;
    let offsetY = 0;
    if (srcRatio > dstRatio) {
        drawW = dstH * srcRatio;
        offsetX = (dstW - drawW) * 0.5;
    } else {
        drawH = dstW / srcRatio;
        offsetY = (dstH - drawH) * 0.5;
    }
    ctx.drawImage(src, offsetX, offsetY, drawW, drawH);
};

const wrapLines = (
    ctx: CanvasRenderingContext2D,
    text: string,
    maxWidth: number,
    maxLines: number,
): string[] => {
    const trimmed = text.trim();
    if (!trimmed) return [];
    const result: string[] = [];
    let current = '';
    for (const ch of trimmed) {
        const candidate = current + ch;
        if (ctx.measureText(candidate).width > maxWidth && current.length > 0) {
            result.push(current);
            current = ch;
            if (result.length >= maxLines) break;
        } else {
            current = candidate;
        }
    }
    if (current && result.length < maxLines) {
        result.push(current);
    }
    return result;
};

/** 构建面向 +Z 观察者的微曲屏幕几何体（U 从左到右 0→1，避免 CylinderGeometry 内侧镜像） */
const buildCurvedScreenGeometry = (): THREE.BufferGeometry => {
    const geom = new THREE.BufferGeometry();
    const cols = SCREEN_SEGMENTS + 1;
    const positions = new Float32Array(cols * 2 * 3);
    const uvs = new Float32Array(cols * 2 * 2);
    const indices: number[] = [];

    const halfArc = SCREEN_ARC_RAD * 0.5;
    const halfH = SCREEN_HEIGHT * 0.5;

    for (let i = 0; i <= SCREEN_SEGMENTS; i += 1) {
        const u = i / SCREEN_SEGMENTS;
        const angle = -halfArc + u * SCREEN_ARC_RAD;
        const x = Math.sin(angle) * SCREEN_RADIUS;
        const z = SCREEN_RADIUS - Math.cos(angle) * SCREEN_RADIUS;

        const topIdx = i * 2;
        const botIdx = topIdx + 1;

        positions[topIdx * 3] = x;
        positions[topIdx * 3 + 1] = halfH;
        positions[topIdx * 3 + 2] = z;
        uvs[topIdx * 2] = u;
        uvs[topIdx * 2 + 1] = 1;

        positions[botIdx * 3] = x;
        positions[botIdx * 3 + 1] = -halfH;
        positions[botIdx * 3 + 2] = z;
        uvs[botIdx * 2] = u;
        uvs[botIdx * 2 + 1] = 0;

        if (i < SCREEN_SEGMENTS) {
            const nextTop = (i + 1) * 2;
            const nextBot = nextTop + 1;
            indices.push(topIdx, botIdx, nextTop);
            indices.push(nextTop, botIdx, nextBot);
        }
    }

    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geom.setIndex(indices);
    geom.computeVertexNormals();
    return geom;
};

interface SpatialFoliaStageScreenProps {
    visualizerProps: VisualizerSharedProps & { mode: VisualizerMode };
}

export const SpatialFoliaStageScreen: React.FC<SpatialFoliaStageScreenProps> = ({
    visualizerProps,
}) => {
    const geometry = useMemo(() => buildCurvedScreenGeometry(), []);

    const { canvas, ctx, texture } = useMemo(() => {
        const c = document.createElement('canvas');
        c.width = SCREEN_CANVAS_W;
        c.height = SCREEN_CANVAS_H;
        const context = c.getContext('2d');
        const tex = new THREE.CanvasTexture(c);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.generateMipmaps = false;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        return { canvas: c, ctx: context, texture: tex };
    }, []);

    const lastDrawMsRef = useRef(0);
    const lastCompositeKeyRef = useRef('');
    const cachedSurfaceRef = useRef<Element | null>(null);

    useEffect(() => () => {
        geometry.dispose();
        texture.dispose();
    }, [geometry, texture]);

    useFrame(() => {
        if (!ctx) return;
        const {
            mode,
            theme,
            isDaylight,
            lines,
            currentLineIndex,
            songTitle,
            songArtist,
            showText = true,
            lyricsFontScale = 1,
        } = visualizerProps;

        const nowMs = performance.now();
        const compositeKey = `${mode}|${currentLineIndex}|${showText ? 1 : 0}|${songTitle ?? ''}`;
        const keyChanged = compositeKey !== lastCompositeKeyRef.current;
        // 巨幕 1600x900 纹理合成限频至 ~30fps（切句/切模式帧立即重绘），消除 90Hz 下每帧 5.7MB 同步 texImage2D 带宽阻塞
        if (!keyChanged && nowMs - lastDrawMsRef.current < 32) {
            return;
        }
        lastDrawMsRef.current = nowMs;
        lastCompositeKeyRef.current = compositeKey;

        ctx.clearRect(0, 0, SCREEN_CANVAS_W, SCREEN_CANVAS_H);
        ctx.save();
        roundedRectPath(ctx, 2, 2, SCREEN_CANVAS_W - 4, SCREEN_CANVAS_H - 4, 36);
        ctx.clip();

        // 保持透明底（绝不填充 16:9 实心黑板或日间白板遮挡后方 360° 纯黑护眼星空）；
        // 仅在存在激活 MV <video> 或样式自带不透明画布（如町景/隐喻/雾笺雨窗）时由源图层自身绘制画面。
        let surface = cachedSurfaceRef.current;
        if (!surface || !surface.isConnected) {
            surface = document.querySelector('[data-testid="player-visual-surface"]');
            cachedSurfaceRef.current = surface;
        }
        if (surface) {
            const videos = surface.querySelectorAll('video');
            videos.forEach(video => {
                if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
                    const alpha = resolveElementInlineAlpha(video, surface!);
                    if (alpha <= 0.002) return;
                    const prevAlpha = ctx.globalAlpha;
                    ctx.globalAlpha = prevAlpha * alpha;
                    try {
                        drawCoverFit(ctx, video, video.videoWidth, video.videoHeight, SCREEN_CANVAS_W, SCREEN_CANVAS_H);
                    } catch {
                        // Ignore cross-origin video frames
                    }
                    ctx.globalAlpha = prevAlpha;
                }
            });

            const canvases = surface.querySelectorAll('canvas');
            canvases.forEach(srcCanvas => {
                if (srcCanvas.width <= 0 || srcCanvas.height <= 0) return;
                const alpha = resolveElementInlineAlpha(srcCanvas, surface!);
                if (alpha <= 0.002) return;
                const prevAlpha = ctx.globalAlpha;
                ctx.globalAlpha = prevAlpha * alpha;
                try {
                    drawCoverFit(ctx, srcCanvas, srcCanvas.width, srcCanvas.height, SCREEN_CANVAS_W, SCREEN_CANVAS_H);
                } catch {
                    // Ignore tainted canvases
                }
                ctx.globalAlpha = prevAlpha;
            });
        }

        // 纯 DOM 文本渲染模式：叠加 Folia 排版风格的实时歌词层
        if (showText && DOM_TEXT_MODES.has(mode)) {
            const centered = CENTERED_DOM_MODES.has(mode);
            const anchorX = centered ? SCREEN_CANVAS_W * 0.5 : 140;
            const maxWidth = centered ? SCREEN_CANVAS_W - 240 : SCREEN_CANVAS_W - 280;
            const fontFamily = theme.fontFamily || 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
            const textColor = isDaylight
                ? '#cbd5e1'
                : (theme.secondaryColor || theme.primaryColor || '#e4e4e7');
            const highlightColor = isDaylight
                ? '#f4f4f5'
                : (theme.primaryColor || theme.accentColor || '#f4f4f5');
            const scale = Math.min(1.25, Math.max(0.8, lyricsFontScale));

            ctx.textAlign = centered ? 'center' : 'left';
            ctx.textBaseline = 'middle';

            if (lines.length === 0) {
                ctx.fillStyle = textColor;
                ctx.globalAlpha = 0.92;
                ctx.font = `700 ${Math.round(58 * scale)}px ${fontFamily}`;
                ctx.fillText(songTitle || 'Folia', anchorX, SCREEN_CANVAS_H * 0.46, maxWidth);
                if (songArtist) {
                    ctx.globalAlpha = 0.55;
                    ctx.font = `500 ${Math.round(30 * scale)}px ${fontFamily}`;
                    ctx.fillText(songArtist, anchorX, SCREEN_CANVAS_H * 0.55, maxWidth);
                }
                ctx.globalAlpha = 1;
            } else {
                const safeIdx = Math.max(0, Math.min(lines.length - 1, currentLineIndex >= 0 ? currentLineIndex : 0));
                const activeLine = lines[safeIdx];
                const prevLine = safeIdx > 0 ? lines[safeIdx - 1] : null;
                const nextLine1 = safeIdx + 1 < lines.length ? lines[safeIdx + 1] : null;
                const nextLine2 = safeIdx + 2 < lines.length ? lines[safeIdx + 2] : null;

                // 上一句
                if (prevLine?.fullText) {
                    ctx.fillStyle = textColor;
                    ctx.globalAlpha = 0.34;
                    ctx.font = `600 ${Math.round(40 * scale)}px ${fontFamily}`;
                    ctx.fillText(prevLine.fullText, anchorX, 275, maxWidth);
                }

                // 当前主句
                const mainSize = Math.round(62 * scale);
                ctx.font = `700 ${mainSize}px ${fontFamily}`;
                const wrapped = wrapLines(ctx, activeLine?.fullText || '', maxWidth, 2);
                ctx.fillStyle = highlightColor;
                ctx.globalAlpha = 0.98;
                const mainStartY = wrapped.length > 1 ? 405 : 430;
                wrapped.forEach((seg, idx) => {
                    ctx.fillText(seg, anchorX, mainStartY + idx * Math.round(mainSize * 1.24), maxWidth);
                });

                // 翻译副句
                let afterMainY = mainStartY + wrapped.length * Math.round(mainSize * 1.18);
                if (activeLine?.translation) {
                    ctx.fillStyle = textColor;
                    ctx.globalAlpha = 0.68;
                    ctx.font = `500 ${Math.round(30 * scale)}px ${fontFamily}`;
                    ctx.fillText(activeLine.translation, anchorX, afterMainY + 14, maxWidth);
                    afterMainY += 56;
                }

                // 下一句 & 下下句
                if (nextLine1?.fullText) {
                    ctx.fillStyle = textColor;
                    ctx.globalAlpha = 0.42;
                    ctx.font = `600 ${Math.round(42 * scale)}px ${fontFamily}`;
                    ctx.fillText(nextLine1.fullText, anchorX, Math.max(595, afterMainY + 52), maxWidth);
                }
                if (nextLine2?.fullText) {
                    ctx.fillStyle = textColor;
                    ctx.globalAlpha = 0.22;
                    ctx.font = `600 ${Math.round(38 * scale)}px ${fontFamily}`;
                    ctx.fillText(nextLine2.fullText, anchorX, Math.max(680, afterMainY + 132), maxWidth);
                }
                ctx.globalAlpha = 1;
            }
            ctx.shadowColor = 'transparent';
            ctx.shadowBlur = 0;
        }

        ctx.restore();

        texture.needsUpdate = true;
    });

    return (
        <mesh position={[0, 0.07, -2.95]} geometry={geometry} renderOrder={5}>
            <meshBasicMaterial
                map={texture}
                transparent
                depthWrite={false}
                toneMapped={false}
            />
        </mesh>
    );
};
