import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { MotionValue } from 'framer-motion';
import type { Line, SubtitleOverlayLayout, Theme } from '../types';
import { resolveThemeFontWeight, resolveThemeTranslationFontStack } from '../utils/fontStacks';
import { colorWithAlpha } from '../utils/colorMix';
import {
    SECONDARY_TRACK_FONT_WEIGHT_FALLBACK,
    SECONDARY_TRACK_OPACITY,
    SECONDARY_TRACK_SIZE_FACTOR,
} from '../utils/lyrics/subtitleTrackStyle';
import {
    resolveVisualizerSubtitleOverlayContent,
    type SubtitleOverlayRow,
} from '../components/visualizer/VisualizerSubtitleOverlay';
import { spatialChromeLivePose, usePicoSpatialStore } from './usePicoSpatialStore';
import {
    STAGE_PX_TO_METER,
    measureCanvasTextWidth,
    type RasterMultilineOptions,
    type SpatialMultilineRaster,
    type SpatialMultilineRowSpec,
    type SpatialTextRasterCache,
} from './spatialLyricRaster';

// src/spatial/SpatialSubtitleOverlay3D.tsx
// VR 3D 副字幕层：拆成两个独立动画元素 ——
//   1) 翻译/罗马音「字带」（紧贴歌词下方，anchor 顶部居中）
//   2) 下一句「预告」（字带下方，仅在当前句后半段/间奏出现，字号约 55%、透明度约 0.5）
// 每个元素使用 A/B 池化双 quad 交叉淡入淡出（旧的上漂淡出，新的从下方淡入），不逐帧分配对象。

export interface SpatialSubtitleOverlayAnchor {
    /** 字带「顶部中心」(left/right 对齐时为左/右边缘) 的世界位置，应紧贴舞台歌词块下沿 */
    position: [number, number, number];
    /** 字带最大宽度（米），默认约 1.8m */
    widthM?: number;
    align?: 'center' | 'left' | 'right';
    /** 可选：锚点下方可用的总高度（米）；空间紧张时缩小预告间距/字号而不是重叠 */
    maxHeightM?: number;
}

export interface SpatialSubtitleOverlay3DProps {
    showText: boolean;
    activeLine: Line | null;
    recentCompletedLine: Line | null;
    nextLines: Line[];
    theme: Theme;
    subtitleTheme?: Theme;
    lyricsFontScale?: number;
    subtitleFontScale?: number;
    subtitleOverlayOpacity?: number;
    subtitleOverlayBackground?: boolean;
    subtitleUpcomingLyricsBlur?: boolean;
    hideTranslationSubtitle?: boolean;
    subtitleOverlayLayout?: SubtitleOverlayLayout;
    rasterCache: SpatialTextRasterCache;
    /** 旧接口：mesh 中心位置；未提供 anchor 时用于推导 anchor（顶部 = y + 0.05） */
    position?: [number, number, number];
    anchor?: SpatialSubtitleOverlayAnchor;
    /** 提供时用于「后半句才显示预告」的时间门控；缺省则预告恒可见（受 showNextLineHint 控制） */
    currentTime?: MotionValue<number>;
}

// ---- 动画/布局常量 ----
const RIBBON_IN_S = 0.38;
const RIBBON_OUT_S = 0.28;
const RIBBON_LIFT_M = 0.006;
const PEEK_IN_S = 0.45;
const PEEK_OUT_S = 0.2;
const PEEK_IN_LIFT_M = 0.006;
const PEEK_OUT_LIFT_M = 0.004;
const PEEK_SHOW_PROGRESS = 0.55;
const PEEK_SCALE = 0.6;
const PEEK_OPACITY = 0.5;
const PEEK_GAP_M = 0.018;
const PEEK_GAP_TIGHT_M = 0.008;
const PEEK_MIN_SCALE = 0.4;
const DEFAULT_POSITION: [number, number, number] = [0, -0.23, -2.18];
const DEFAULT_TOP_OFFSET_M = 0.05;
const DEFAULT_MAX_WIDTH_PX = 860;
const RASTER_PAD_X = 34;
const RASTER_PAD_Y = 18;
const MESH_SCALE_PX = STAGE_PX_TO_METER * 0.92;

interface RasterParams {
    resolvedTheme: Theme;
    theme: Theme;
    lyricsFontScale: number;
    subtitleFontScale: number;
    subtitleOverlayBackground: boolean;
    subtitleUpcomingLyricsBlur: boolean;
    maxWidthPx: number;
}

const balanceMaxWidth = (specs: SpatialMultilineRowSpec[], maxWidthPx: number): number => {
    let widest = 0;
    for (const s of specs) {
        const w = measureCanvasTextWidth(s.text, s.fontSpec);
        if (w > widest) widest = w;
    }
    if (widest <= maxWidthPx) return maxWidthPx;
    if (widest > maxWidthPx * 2) return maxWidthPx;
    const pad = specs[0] ? specs[0].fontPx * 1.5 : 24;
    return Math.min(maxWidthPx, Math.ceil(widest * 0.55 + pad));
};

const buildRibbonRasterOptions = (rows: SubtitleOverlayRow[], p: RasterParams): RasterMultilineOptions | null => {
    if (rows.length === 0) return null;
    const fontStack = resolveThemeTranslationFontStack(p.resolvedTheme);
    const primaryWeight = resolveThemeFontWeight(p.resolvedTheme, 400);
    const secondaryWeight = resolveThemeFontWeight(p.resolvedTheme, SECONDARY_TRACK_FONT_WEIGHT_FALLBACK);
    const color = p.resolvedTheme.secondaryColor || p.theme.secondaryColor || '#cbd5e1';
    const baseTransPx = Math.max(15, Math.round(23 * p.lyricsFontScale * p.subtitleFontScale));
    const romanPx = Math.max(13, Math.round(baseTransPx * SECONDARY_TRACK_SIZE_FACTOR));

    const specs: SpatialMultilineRowSpec[] = rows.map((row, idx) => {
        if (row.source === 'romanization') {
            return {
                text: row.text,
                fontSpec: `${secondaryWeight} ${romanPx}px ${fontStack}`,
                fontPx: romanPx,
                lineHeightPx: Math.round(romanPx * 1.42),
                color,
                opacity: SECONDARY_TRACK_OPACITY,
                gapTopPx: idx === 0 ? 0 : 6,
            };
        }
        return {
            text: row.text,
            fontSpec: `${primaryWeight} ${baseTransPx}px ${fontStack}`,
            fontPx: baseTransPx,
            lineHeightPx: Math.round(baseTransPx * 1.42),
            color,
            opacity: 1,
            gapTopPx: idx === 0 ? 0 : 6,
        };
    });

    const maxWidthPx = balanceMaxWidth(specs, p.maxWidthPx);
    const bgColor = p.theme.backgroundColor || '#09090b';
    // 仅保留极柔的贴字渐变（alpha ≤ 0.35）
    const backdrop = p.subtitleOverlayBackground
        ? { center: colorWithAlpha(bgColor, 0.3), mid: colorWithAlpha(bgColor, 0.16) }
        : null;

    const key = [
        'SUBR',
        fontStack,
        color,
        bgColor,
        p.subtitleOverlayBackground ? '1' : '0',
        baseTransPx,
        maxWidthPx,
        specs.map(s => `${s.fontPx}:${s.opacity.toFixed(2)}:${s.text}`).join('||'),
    ].join('|');

    return { key, rows: specs, maxWidthPx, padX: RASTER_PAD_X, padY: RASTER_PAD_Y, backdropColorRgba: backdrop };
};

const buildPeekRasterOptions = (texts: string[], p: RasterParams): RasterMultilineOptions | null => {
    if (texts.length === 0) return null;
    const fontStack = resolveThemeTranslationFontStack(p.resolvedTheme);
    const primaryWeight = resolveThemeFontWeight(p.resolvedTheme, 400);
    const color = p.resolvedTheme.secondaryColor || p.theme.secondaryColor || '#cbd5e1';
    const px = Math.max(15, Math.round(23 * p.lyricsFontScale * p.subtitleFontScale));
    const specs: SpatialMultilineRowSpec[] = texts.slice(0, 2).map((text, idx) => ({
        text,
        fontSpec: `${primaryWeight} ${px}px ${fontStack}`,
        fontPx: px,
        lineHeightPx: Math.round(px * 1.38),
        color,
        opacity: 1,
        blurPx: p.subtitleUpcomingLyricsBlur ? 1.1 : 0,
        gapTopPx: idx === 0 ? 0 : 6,
    }));
    // 预告以 PEEK_SCALE 缩放显示，因此光栅可放宽到 maxWidth / scale
    const wide = Math.min(1400, Math.round(p.maxWidthPx / PEEK_SCALE));
    const maxWidthPx = balanceMaxWidth(specs, wide);
    const key = [
        'SUBP',
        fontStack,
        color,
        p.subtitleUpcomingLyricsBlur ? '1' : '0',
        px,
        maxWidthPx,
        specs.map(s => s.text).join('||'),
    ].join('|');
    return { key, rows: specs, maxWidthPx, padX: RASTER_PAD_X, padY: RASTER_PAD_Y, backdropColorRgba: null };
};

const splitRows = (
    raw: { rows: SubtitleOverlayRow[]; upcomingLines: Line[] },
    showNextLineHint: boolean,
): { ribbonRows: SubtitleOverlayRow[]; peekTexts: string[] } => {
    const ribbonRows = raw.rows.filter(r => r.source !== 'next');
    let peekTexts: string[] = [];
    if (showNextLineHint) {
        peekTexts = raw.rows.filter(r => r.source === 'next').map(r => r.text);
        if (peekTexts.length === 0 && raw.upcomingLines.length > 0) {
            peekTexts = [raw.upcomingLines[0].fullText];
        }
        peekTexts = peekTexts.filter(t => t && t.trim().length > 0);
    }
    return { ribbonRows, peekTexts };
};

// ---- A/B 池化淡入淡出元素 ----
interface FadeSlot {
    raster: SpatialMultilineRaster | null;
    level: number;
    leaving: boolean;
    frozenYTop: number;
    frozenScale: number;
    mesh: THREE.Mesh | null;
    mat: THREE.MeshBasicMaterial | null;
}

interface FadeLayout {
    yTop: number;
    scale: number;
}

interface FadeElementProps {
    raster: SpatialMultilineRaster | null;
    wantVisible: () => boolean;
    inS: number;
    outS: number;
    liftIn: number;
    liftOut: number;
    maxOpacity: number;
    anchor: SpatialSubtitleOverlayAnchor;
    layout: (raster: SpatialMultilineRaster | null, dt: number) => FadeLayout;
    onVisibleHeightChange?: (visibleH: number) => void;
}

const easeLevel = (v: number): number => v * v * (3 - 2 * v);

const resolveEffectiveMaxHeightM = (
    anchorY: number,
    anchorZ: number,
    baseMaxH: number | undefined,
): number => {
    let effectiveMaxH = baseMaxH !== undefined ? baseMaxH : Number.POSITIVE_INFINITY;
    if (spatialChromeLivePose.mounted) {
        const horizOverlap = 1 - THREE.MathUtils.smoothstep(Math.abs(spatialChromeLivePose.yaw), 0.50, 0.72);
        if (horizOverlap > 0.01) {
            const halfBarH = THREE.MathUtils.lerp(0.066, 0.078, spatialChromeLivePose.expandProgress);
            const barTopPitch = THREE.MathUtils.clamp(
                spatialChromeLivePose.pitch + Math.atan2(halfBarH, 0.98),
                -1.35,
                1.35,
            );
            const distZ = Math.max(0.5, Math.abs(anchorZ));
            const barSafeFloorY = Math.tan(barTopPitch) * distZ + 0.028;
            const chromeAvailH = anchorY - barSafeFloorY;
            const relaxedChromeH = chromeAvailH + ((1 - horizOverlap) / horizOverlap) * 0.18;
            effectiveMaxH = Math.min(effectiveMaxH, relaxedChromeH);
        }
    }
    return effectiveMaxH;
};

const FadeElement: React.FC<FadeElementProps> = props => {
    const propsRef = useRef(props);
    propsRef.current = props;
    const slotsRef = useRef<FadeSlot[]>([
        { raster: null, level: 0, leaving: false, frozenYTop: 0, frozenScale: 1, mesh: null, mat: null },
        { raster: null, level: 0, leaving: false, frozenYTop: 0, frozenScale: 1, mesh: null, mat: null },
    ]);
    const curRef = useRef(-1);

    useFrame((_state, rawDelta) => {
        const p = propsRef.current;
        const dt = Math.min(Math.max(rawDelta, 1 / 240), 0.05);
        const slots = slotsRef.current;
        const target = p.raster;
        const targetKey = target ? target.key : null;
        const curSlot = curRef.current >= 0 ? slots[curRef.current] : null;
        const curKey = curSlot?.raster ? curSlot.raster.key : null;

        if (curKey !== targetKey) {
            let nextIdx = -1;
            if (curSlot) {
                curSlot.leaving = true;
                nextIdx = 1 - curRef.current;
            }
            curRef.current = -1;
            if (target) {
                if (nextIdx < 0) {
                    nextIdx = !slots[0].raster ? 0 : !slots[1].raster ? 1 : slots[0].level <= slots[1].level ? 0 : 1;
                }
                const s = slots[nextIdx];
                s.raster = target;
                s.level = 0;
                s.leaving = false;
                curRef.current = nextIdx;
            }
        }

        const layout = p.layout(target, dt);
        const want = p.wantVisible();
        const a = p.anchor;
        const ax = a.position[0];
        const az = a.position[2];
        const align = a.align ?? 'center';
        let leavingVisibleH = 0;

        for (let i = 0; i < 2; i += 1) {
            const s = slots[i];
            if (s.raster && !s.leaving) {
                s.frozenYTop = layout.yTop;
                s.frozenScale = layout.scale;
            }
            const mesh = s.mesh;
            const mat = s.mat;
            if (!mesh || !mat) continue;
            if (!s.raster) {
                mesh.visible = false;
                continue;
            }
            const shown = !s.leaving && want;
            if (shown) s.level = Math.min(1, s.level + dt / p.inS);
            else s.level = Math.max(0, s.level - dt / p.outS);

            if (s.level <= 0.003 && !shown) {
                if (s.leaving) s.raster = null;
                mesh.visible = false;
                continue;
            }

            if (s.leaving && s.level > 0.10) {
                const slotVisibleH = s.raster.contentHeightPx * MESH_SCALE_PX * s.frozenScale;
                if (slotVisibleH > leavingVisibleH) {
                    leavingVisibleH = slotVisibleH;
                }
            }

            const e = easeLevel(s.level);
            const r = s.raster;
            if (!r) continue;
            const slotScale = s.leaving ? s.frozenScale : layout.scale;
            const slotYTop = s.leaving ? s.frozenYTop : layout.yTop;
            const sc = MESH_SCALE_PX * slotScale;
            const w = r.paddedWidthPx * sc;
            const h = r.paddedHeightPx * sc;
            const offY = shown ? -p.liftIn * (1 - e) : p.liftOut * (1 - e);
            const centerY = slotYTop + RASTER_PAD_Y * sc - h * 0.5 + offY;
            const centerX = align === 'left' ? ax + w * 0.5 : align === 'right' ? ax - w * 0.5 : ax;

            mesh.visible = true;
            if (mat.map !== r.texture) {
                mat.map = r.texture;
                mat.needsUpdate = true;
            }
            mat.opacity = e * Math.max(0, Math.min(1, p.maxOpacity));
            mesh.position.set(centerX, centerY, az);
            mesh.scale.set(w, h, 1);
        }

        p.onVisibleHeightChange?.(leavingVisibleH);
    });

    const setMesh = (idx: number) => (m: THREE.Mesh | null) => {
        slotsRef.current[idx].mesh = m;
    };
    const setMat = (idx: number) => (m: THREE.MeshBasicMaterial | null) => {
        slotsRef.current[idx].mat = m;
    };

    return (
        <>
            {[0, 1].map(idx => (
                <mesh key={idx} ref={setMesh(idx)} visible={false} raycast={() => null} renderOrder={5}>
                    <planeGeometry args={[1, 1]} />
                    <meshBasicMaterial
                        ref={setMat(idx)}
                        transparent
                        opacity={0}
                        depthWrite={false}
                        toneMapped={false}
                    />
                </mesh>
            ))}
        </>
    );
};

export const SpatialSubtitleOverlay3D: React.FC<SpatialSubtitleOverlay3DProps> = ({
    showText,
    activeLine,
    recentCompletedLine,
    nextLines,
    theme,
    subtitleTheme,
    lyricsFontScale = 1,
    subtitleFontScale = 1,
    subtitleOverlayOpacity,
    subtitleOverlayBackground = true,
    subtitleUpcomingLyricsBlur = true,
    hideTranslationSubtitle = false,
    subtitleOverlayLayout,
    rasterCache,
    position,
    anchor,
    currentTime,
}) => {
    const showNextLineHint = usePicoSpatialStore(s => s.showNextLineHint);
    const resolvedTheme = subtitleTheme ?? theme;
    const resolvedOpacity = Math.max(0, Math.min(1, subtitleOverlayOpacity ?? 0.6));

    const resolvedAnchor = useMemo<SpatialSubtitleOverlayAnchor>(() => {
        if (anchor) return anchor;
        const pos = position ?? DEFAULT_POSITION;
        return { position: [pos[0], pos[1] + DEFAULT_TOP_OFFSET_M, pos[2]], align: 'center' };
    }, [anchor, position]);

    const maxWidthPx = useMemo(() => {
        const w = resolvedAnchor.widthM;
        if (!w || !(w > 0)) return DEFAULT_MAX_WIDTH_PX;
        return Math.max(240, Math.min(1400, Math.round(w / MESH_SCALE_PX) - RASTER_PAD_X * 2));
    }, [resolvedAnchor.widthM]);

    const rasterParams = useMemo<RasterParams>(() => ({
        resolvedTheme,
        theme,
        lyricsFontScale,
        subtitleFontScale,
        subtitleOverlayBackground,
        subtitleUpcomingLyricsBlur,
        maxWidthPx,
    }), [resolvedTheme, theme, lyricsFontScale, subtitleFontScale, subtitleOverlayBackground, subtitleUpcomingLyricsBlur, maxWidthPx]);

    const { shouldRenderOverlay, ribbonRows, peekTexts } = useMemo(() => {
        const raw = resolveVisualizerSubtitleOverlayContent({
            showText,
            activeLine,
            recentCompletedLine,
            nextLines,
            hideTranslationSubtitle,
            subtitleOverlayLayout,
        });
        const split = splitRows(raw, showNextLineHint);
        return { shouldRenderOverlay: raw.shouldRenderOverlay, ...split };
    }, [showText, activeLine, recentCompletedLine, nextLines, hideTranslationSubtitle, subtitleOverlayLayout, showNextLineHint]);

    const ribbonRaster = useMemo<SpatialMultilineRaster | null>(() => {
        if (!shouldRenderOverlay) return null;
        const opts = buildRibbonRasterOptions(ribbonRows, rasterParams);
        return opts ? rasterCache.getMultiline(opts) : null;
    }, [shouldRenderOverlay, ribbonRows, rasterParams, rasterCache]);

    const peekRaster = useMemo<SpatialMultilineRaster | null>(() => {
        if (!shouldRenderOverlay) return null;
        const opts = buildPeekRasterOptions(peekTexts, rasterParams);
        return opts ? rasterCache.getMultiline(opts) : null;
    }, [shouldRenderOverlay, peekTexts, rasterParams, rasterCache]);

    // 预热下一句的翻译字带与下下句预告贴图，消除切句时的 Canvas 绘制卡顿
    useEffect(() => {
        if (!showText || nextLines.length === 0) return;
        const raw = resolveVisualizerSubtitleOverlayContent({
            showText,
            activeLine: nextLines[0],
            recentCompletedLine: activeLine,
            nextLines: nextLines.slice(1),
            hideTranslationSubtitle,
            subtitleOverlayLayout,
        });
        const { ribbonRows: fr, peekTexts: fp } = splitRows(raw, showNextLineHint);
        const ro = buildRibbonRasterOptions(fr, rasterParams);
        if (ro) rasterCache.enqueueMultilinePrewarm(ro);
        const po = buildPeekRasterOptions(fp, rasterParams);
        if (po) rasterCache.enqueueMultilinePrewarm(po);
    }, [showText, hideTranslationSubtitle, nextLines, activeLine, subtitleOverlayLayout, showNextLineHint, rasterParams, rasterCache]);

    // 每帧读取的最新输入（避免闭包过期，不触发重渲染）
    const liveRef = useRef({ activeLine, currentTime });
    liveRef.current = { activeLine, currentTime };
    const anchorYRef = useRef(resolvedAnchor.position[1]);
    anchorYRef.current = resolvedAnchor.position[1];
    const anchorZRef = useRef(resolvedAnchor.position[2]);
    anchorZRef.current = resolvedAnchor.position[2];
    const maxHeightRef = useRef<number | undefined>(resolvedAnchor.maxHeightM);
    maxHeightRef.current = resolvedAnchor.maxHeightM;
    const stackRef = useRef({
        ribbonH: 0,
        ribbonHSmooth: 0,
        leavingRibbonH: 0,
        ribbonFits: true,
        peekFits: true,
    });

    const onRibbonLeavingHeight = useRef((visibleH: number) => {
        stackRef.current.leavingRibbonH = visibleH;
    }).current;

    const ribbonWant = useRef(() => {
        if (spatialChromeLivePose.mounted && spatialChromeLivePose.centerMenuOpen) {
            return false;
        }
        if (!stackRef.current.ribbonFits) {
            return false;
        }
        return true;
    }).current;

    const peekWant = useRef(() => {
        if (spatialChromeLivePose.mounted && spatialChromeLivePose.centerMenuOpen) {
            return false;
        }
        if (!stackRef.current.peekFits) {
            return false;
        }
        const { activeLine: al, currentTime: ct } = liveRef.current;
        if (!ct) return true;
        if (!al) return true;
        const t = ct.get();
        const dur = al.endTime - al.startTime;
        if (t >= al.endTime || t < al.startTime) return true;
        if (!(dur > 0.05)) return true;
        return (t - al.startTime) / dur >= PEEK_SHOW_PROGRESS;
    }).current;

    const ribbonLayout = useRef((raster: SpatialMultilineRaster | null): FadeLayout => {
        const st = stackRef.current;
        const h = raster ? raster.contentHeightPx * MESH_SCALE_PX : 0;
        st.ribbonH = h;
        const effectiveMaxH = resolveEffectiveMaxHeightM(
            anchorYRef.current,
            anchorZRef.current,
            maxHeightRef.current,
        );
        st.ribbonFits = !(Number.isFinite(effectiveMaxH) && effectiveMaxH < Math.max(0.024, h * 0.65));
        return { yTop: anchorYRef.current, scale: 1 };
    }).current;

    const peekLayout = useRef((raster: SpatialMultilineRaster | null, dt: number): FadeLayout => {
        const st = stackRef.current;
        const targetRibbonH = Math.max(st.ribbonH, st.leavingRibbonH);
        st.ribbonHSmooth = THREE.MathUtils.damp(st.ribbonHSmooth, targetRibbonH, 10, dt);
        // 取平滑值、目标值与仍在退场字带高度的最大者，保证不会与字带重叠
        const ribbonH = Math.max(st.ribbonHSmooth, st.ribbonH, st.leavingRibbonH);
        let gap = ribbonH > 0.001 ? PEEK_GAP_M : 0;
        let scale = PEEK_SCALE;
        const effectiveMaxH = resolveEffectiveMaxHeightM(
            anchorYRef.current,
            anchorZRef.current,
            maxHeightRef.current,
        );
        let peekFits = true;
        if (Number.isFinite(effectiveMaxH)) {
            if (raster) {
                const fullPeekH = raster.contentHeightPx * MESH_SCALE_PX;
                if (ribbonH + gap + fullPeekH * scale > effectiveMaxH) {
                    if (gap > 0) {
                        gap = Math.max(PEEK_GAP_TIGHT_M, effectiveMaxH - ribbonH - fullPeekH * scale);
                    }
                    const avail = effectiveMaxH - ribbonH - gap;
                    if (avail < fullPeekH * PEEK_MIN_SCALE * 0.85) {
                        peekFits = false;
                    }
                    scale = Math.max(PEEK_MIN_SCALE, Math.min(PEEK_SCALE, avail / Math.max(0.001, fullPeekH)));
                }
            } else if (effectiveMaxH - ribbonH < 0.015) {
                peekFits = false;
            }
        }
        st.peekFits = peekFits;
        return { yTop: anchorYRef.current - ribbonH - gap, scale };
    }).current;

    return (
        <group raycast={() => null}>
            <FadeElement
                raster={ribbonRaster}
                wantVisible={ribbonWant}
                inS={RIBBON_IN_S}
                outS={RIBBON_OUT_S}
                liftIn={RIBBON_LIFT_M}
                liftOut={RIBBON_LIFT_M}
                maxOpacity={resolvedOpacity}
                anchor={resolvedAnchor}
                layout={ribbonLayout}
                onVisibleHeightChange={onRibbonLeavingHeight}
            />
            <FadeElement
                raster={peekRaster}
                wantVisible={peekWant}
                inS={PEEK_IN_S}
                outS={PEEK_OUT_S}
                liftIn={PEEK_IN_LIFT_M}
                liftOut={PEEK_OUT_LIFT_M}
                maxOpacity={resolvedOpacity * PEEK_OPACITY}
                anchor={resolvedAnchor}
                layout={peekLayout}
            />
        </group>
    );
};
