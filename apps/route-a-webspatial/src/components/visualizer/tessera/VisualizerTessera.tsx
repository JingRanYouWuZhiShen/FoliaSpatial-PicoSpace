import React, { useEffect, useMemo, useRef, useState } from 'react';
import { colorWithAlpha, mixColors } from '../../../utils/colorMix';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../../../utils/fontStacks';
import { resolveLyricPixelRatio } from '../../../utils/lyricRenderQuality';
import { getLineRenderEndTime } from '../../../utils/lyrics/renderHints';
import type { VisualizerSharedProps } from '../definition';
import { useLyricRenderQuality } from '../renderQuality/useLyricRenderQuality';
import { useVisualizerRuntime } from '../runtime';
import { resolveSubtitleFontSizes } from '../subtitleFontSizes';
import VisualizerShell from '../VisualizerShell';
import VisualizerSubtitleOverlay from '../VisualizerSubtitleOverlay';
import { resolveWordColor } from '../wordColoring';
import {
    computeTesseraZeroOverlapLayout,
    resolveTesseraEffectiveMode,
    resolveTesseraTimedWords,
} from './tesseraLayout';
import tesseraTuning from './tuning';

// src/components/visualizer/tessera/VisualizerTessera.tsx
// 织象 (Tessera) 2D 混合渲染器（心象光学质感 + 零提前浮现 + 跳字无扫光 + AABB 零重叠 3 模式轮换）。

interface WordAnimState {
    alpha: number;
    scale: number;
    blur: number;
    drift: number;
    activeMix: number;
}

const resolveWordGlowEnvelope = (time: number, start: number, end: number, lineEnd: number): number => {
    if (time < start) return 0;
    const rise = Math.max(0.06, (end - start) * 0.28);
    if (time <= start + rise) {
        const p = (time - start) / rise;
        return 1 - Math.pow(1 - p, 3);
    }
    if (time <= end) return 1.0;
    const tail = Math.max(0.45, Math.min(0.95, lineEnd - end + 0.35));
    const rem = 1 - Math.min(1, (time - end) / tail);
    return rem * rem;
};

const VisualizerTessera: React.FC<VisualizerSharedProps> = (props) => {
    const {
        currentTime,
        currentLineIndex,
        lines,
        theme,
        subtitleTheme,
        audioPower,
        audioBands,
        showText = true,
        lyricsFontScale = 1,
        subtitleFontScale = 1,
        subtitleOverlayOpacity,
        subtitleOverlayBackground,
        subtitleUpcomingLyricsBlur,
        isPlayerChromeHidden = false,
        hideTranslationSubtitle = false,
        subtitleOverlayLayout,
        isPreviewMode = false,
        paused = false,
        staticMode = false,
        seed,
        visualizerTunings,
    } = props;

    const tuning = tesseraTuning.read(visualizerTunings);
    const renderQuality = useLyricRenderQuality(tuning.render);
    const renderScaleRef = useRef(isPreviewMode ? 1 : renderQuality.scale);
    useEffect(() => {
        renderScaleRef.current = isPreviewMode ? 1 : renderQuality.scale;
    }, [isPreviewMode, renderQuality.scale]);

    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const lineLayerRef = useRef<HTMLDivElement>(null);
    const wordElMapRef = useRef<Map<string, { wrap: HTMLDivElement; inner: HTMLDivElement }>>(new Map());
    const animStateRef = useRef<Map<string, WordAnimState>>(new Map());

    const [viewport, setViewport] = useState({
        width: typeof window !== 'undefined' ? window.innerWidth : 1200,
        height: typeof window !== 'undefined' ? window.innerHeight : 760,
    });

    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;
        const sync = () => {
            const w = Math.round(el.clientWidth);
            const h = Math.round(el.clientHeight);
            if (w > 0 && h > 0) {
                setViewport(prev => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
            }
        };
        sync();
        const ro = new ResizeObserver(sync);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    const {
        activeLine,
        recentCompletedLine,
        nextLines,
    } = useVisualizerRuntime({
        currentTime,
        currentLineIndex,
        lines,
        getLineEndTime: getLineRenderEndTime,
    });

    const fontStack = useMemo(() => resolveThemeFontStack(theme), [theme]);
    const fontWeight = useMemo(() => resolveThemeFontWeight(theme, 700), [theme]);
    const { translationFontSize, upcomingFontSize } = resolveSubtitleFontSizes(lyricsFontScale);

    const timedWords = useMemo(
        () => (activeLine ? resolveTesseraTimedWords(activeLine) : []),
        [activeLine],
    );

    const effectiveMode = useMemo(
        () => resolveTesseraEffectiveMode(
            tuning.layoutMode,
            lines,
            currentLineIndex,
            activeLine,
            timedWords.length,
            seed ?? 0,
        ),
        [tuning.layoutMode, lines, currentLineIndex, activeLine, timedWords.length, seed],
    );

    const layout = useMemo(() => {
        if (!activeLine || timedWords.length === 0) return null;
        return computeTesseraZeroOverlapLayout({
            line: activeLine,
            words: timedWords,
            mode: effectiveMode,
            stageWidthPx: viewport.width,
            stageHeightPx: viewport.height,
            fontStack,
            baseWeight: fontWeight,
            fontScale: lyricsFontScale * tuning.fontScale,
        });
    }, [activeLine, timedWords, effectiveMode, viewport.width, viewport.height, fontStack, fontWeight, lyricsFontScale, tuning.fontScale]);

    // Reset per-word animation state when line changes
    useEffect(() => {
        animStateRef.current.clear();
    }, [activeLine?.startTime, effectiveMode]);

    // Main 60/90/120Hz zero-allocation RAF loop
    useEffect(() => {
        let rafId = 0;
        let lastMs = performance.now();

        const draw = (nowMs: number) => {
            rafId = window.requestAnimationFrame(draw);
            const dt = Math.min(0.05, Math.max(1 / 240, (nowMs - lastMs) / 1000));
            lastMs = nowMs;

            const canvas = canvasRef.current;
            const lineLayer = lineLayerRef.current;
            const vw = Math.max(1, viewport.width);
            const vh = Math.max(1, viewport.height);

            if (canvas) {
                const dpr = resolveLyricPixelRatio(Math.min(window.devicePixelRatio || 1, 2), renderScaleRef.current);
                const cw = Math.max(1, Math.round(vw * dpr));
                const ch = Math.max(1, Math.round(vh * dpr));
                if (canvas.width !== cw || canvas.height !== ch) {
                    canvas.width = cw;
                    canvas.height = ch;
                }
                const ctx = canvas.getContext('2d');
                if (ctx) {
                    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
                    ctx.clearRect(0, 0, vw, vh);

                    if (!showText || !activeLine || !layout) {
                        if (lineLayer) lineLayer.style.opacity = '0';
                        return;
                    }

                    const time = currentTime.get();
                    const lineEndTime = getLineRenderEndTime(activeLine);
                    const exitDur = 0.24;
                    let lineOpacity = 1;
                    let lineScale = 1;
                    let lineBlur = 0;
                    if (!staticMode && time > lineEndTime) {
                        const ep = Math.min(1, (time - lineEndTime) / exitDur);
                        lineOpacity = 1 - ep;
                        lineScale = 1 + ep * 0.08;
                        lineBlur = ep * 14;
                    }

                    if (lineLayer) {
                        lineLayer.style.opacity = lineOpacity.toFixed(3);
                        lineLayer.style.transform = `scale(${lineScale.toFixed(4)})`;
                        lineLayer.style.filter = lineBlur > 0.2 ? `blur(${lineBlur.toFixed(1)}px)` : 'none';
                    }

                    const energy = Math.min(1, Math.max(0, (audioPower.get() || 0) / 255));
                    const motionMul = tuning.motionAmount;
                    const breathY = paused || staticMode ? 0 : Math.sin(time * 2.1) * (3 + energy * 6) * motionMul;
                    const cxStage = vw * 0.5;
                    const cyStage = vh * 0.44 + breathY;
                    const accentBase = theme.accentColor || '#74d8ff';
                    const primaryBase = theme.primaryColor || '#f1f5f9';

                    // Cross-axis hairlines grow ONLY once their anchored word begins singing
                    for (const hl of layout.hairlines) {
                        if (!staticMode && time < hl.triggerTime) continue;
                        const grow = staticMode ? 1 : Math.min(1, (time - hl.triggerTime) / 0.28);
                        const ease = 1 - Math.pow(1 - grow, 3);
                        const mx = (hl.x1 + hl.x2) * 0.5;
                        const my = (hl.y1 + hl.y2) * 0.5;
                        ctx.save();
                        ctx.strokeStyle = colorWithAlpha(accentBase, 0.20 * ease * lineOpacity);
                        ctx.lineWidth = 1.2;
                        ctx.beginPath();
                        ctx.moveTo(cxStage + mx + (hl.x1 - mx) * ease, cyStage + my + (hl.y1 - my) * ease);
                        ctx.lineTo(cxStage + mx + (hl.x2 - mx) * ease, cyStage + my + (hl.y2 - my) * ease);
                        ctx.stroke();
                        ctx.restore();
                    }

                    const alphaLerp = 1 - Math.exp(-26 * dt);
                    const geomLerp = 1 - Math.exp(-16 * dt);
                    const driftLerp = 1 - Math.exp(-4.5 * dt);

                    for (const pl of layout.placements) {
                        const refs = wordElMapRef.current.get(pl.id);
                        if (!refs) continue;

                        let st = animStateRef.current.get(pl.id);
                        if (!st) {
                            st = { alpha: 0, scale: 0.72, blur: 8, drift: 0, activeMix: 0 };
                            animStateRef.current.set(pl.id, st);
                        }

                        const w = pl.word;
                        // STRICT ZERO-LOOKAHEAD: un-sung words stay 100% hidden until exact w.startTime!
                        if (!staticMode && time < w.startTime) {
                            st.alpha = 0;
                            st.scale = 0.72;
                            st.blur = 8;
                            st.drift = 0;
                            st.activeMix = 0;
                            refs.wrap.style.opacity = '0';
                            continue;
                        }

                        const isActive = staticMode ? true : time <= w.endTime;
                        const isPassed = !staticMode && time > w.endTime;
                        const wordProg = isPassed
                            ? 1
                            : Math.min(1, Math.max(0, (time - w.startTime) / Math.max(0.01, w.endTime - w.startTime)));
                        const pulse = isActive && !paused && !staticMode
                            ? 1 + Math.sin(time * 10 + w.startTime * 5) * 0.025 * motionMul
                            : 1;

                        const targetScale = isActive ? pl.peakScale * pulse : 1.0;
                        const targetAlpha = isActive ? 1.0 : 0.86;
                        const targetDrift = isPassed ? Math.min(1, (time - w.endTime) / 4.2) : 0;
                        const targetActiveMix = isActive ? 1.0 : Math.max(0, 1 - (time - w.endTime) / 0.75);

                        if (staticMode) {
                            st.alpha = 1;
                            st.scale = 1;
                            st.blur = 0;
                            st.drift = 0;
                            st.activeMix = 0.7;
                        } else {
                            st.alpha += (targetAlpha - st.alpha) * alphaLerp;
                            st.scale += (targetScale - st.scale) * geomLerp;
                            st.blur += (0 - st.blur) * alphaLerp;
                            st.drift += (targetDrift - st.drift) * driftLerp;
                            st.activeMix += (targetActiveMix - st.activeMix) * alphaLerp;
                        }

                        const x = cxStage + pl.cx + pl.driftX * st.drift * motionMul;
                        const y = cyStage + pl.cy + pl.driftY * st.drift * motionMul;
                        const wordAccent = resolveWordColor(w.text, theme.wordColors, accentBase);

                        // Chorus expanding ripple ring on active words
                        if (isActive && activeLine.isChorus && !staticMode) {
                            const rRad = pl.fontPx * (0.9 + wordProg * 0.65);
                            ctx.save();
                            ctx.strokeStyle = colorWithAlpha(wordAccent, 0.40 * (1 - wordProg) * lineOpacity);
                            ctx.lineWidth = 1.25;
                            ctx.beginPath();
                            ctx.arc(x, y, rRad, 0, Math.PI * 2);
                            ctx.stroke();
                            ctx.restore();
                        }

                        // Whole-word clean Mindscape glow bloom (ZERO karaoke sweep!)
                        const glowEnv = staticMode
                            ? 0.55
                            : resolveWordGlowEnvelope(time, w.startTime, w.endTime, lineEndTime) * tuning.glowIntensity;
                        const shadowStr = glowEnv > 0.02
                            ? `0 0 18px ${colorWithAlpha(wordAccent, Math.min(0.95, 0.76 * glowEnv))}, 0 0 40px ${colorWithAlpha(wordAccent, Math.min(0.85, 0.52 * glowEnv))}`
                            : 'none';

                        refs.wrap.style.opacity = st.alpha.toFixed(3);
                        refs.wrap.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -50%) rotate(${pl.rotDeg.toFixed(2)}deg) scale(${st.scale.toFixed(4)})`;
                        refs.wrap.style.filter = st.blur > 0.15 ? `blur(${st.blur.toFixed(2)}px)` : 'none';
                        refs.inner.style.color = mixColors(primaryBase, wordAccent, st.activeMix);
                        refs.inner.style.textShadow = shadowStr;
                    }
                }
            }
        };

        rafId = window.requestAnimationFrame(draw);
        return () => window.cancelAnimationFrame(rafId);
    }, [activeLine, audioPower, currentTime, layout, paused, showText, staticMode, theme, tuning.glowIntensity, tuning.motionAmount, viewport.height, viewport.width]);

    return (
        <VisualizerShell
            ref={containerRef}
            theme={theme}
            audioPower={audioPower}
            audioBands={audioBands}
            sharedProps={props}
            className="visualizer-tessera"
        >
            <canvas
                ref={canvasRef}
                className="absolute inset-0 w-full h-full pointer-events-none z-10"
            />
            <div
                ref={lineLayerRef}
                className="absolute inset-0 z-20 pointer-events-none overflow-hidden origin-center"
            >
                {layout?.placements.map((pl) => (
                    <div
                        key={pl.id}
                        ref={(el) => {
                            if (!el) {
                                wordElMapRef.current.delete(pl.id);
                            } else {
                                const inner = el.firstElementChild as HTMLDivElement | null;
                                if (inner) wordElMapRef.current.set(pl.id, { wrap: el, inner });
                            }
                        }}
                        className="absolute left-0 top-0 whitespace-pre leading-none will-change-transform"
                        style={{ opacity: 0, transformOrigin: '0 0' }}
                    >
                        <div
                            className="inline-block leading-none whitespace-pre"
                            style={{
                                fontFamily: fontStack,
                                fontSize: `${pl.fontPx}px`,
                                fontWeight: pl.fontWeight,
                                writingMode: pl.vertical ? 'vertical-rl' : undefined,
                                textOrientation: pl.vertical ? 'upright' : undefined,
                                letterSpacing: pl.vertical ? '0.06em' : undefined,
                            }}
                        >
                            {pl.word.text}
                        </div>
                    </div>
                ))}
            </div>

            <VisualizerSubtitleOverlay
                showText={showText}
                activeLine={activeLine}
                recentCompletedLine={recentCompletedLine}
                nextLines={nextLines}
                theme={theme}
                subtitleTheme={subtitleTheme}
                translationFontSize={translationFontSize}
                upcomingFontSize={upcomingFontSize}
                subtitleFontScale={subtitleFontScale}
                subtitleOverlayOpacity={subtitleOverlayOpacity}
                subtitleOverlayBackground={subtitleOverlayBackground}
                subtitleUpcomingLyricsBlur={subtitleUpcomingLyricsBlur}
                isPlayerChromeHidden={isPlayerChromeHidden}
                hideTranslationSubtitle={hideTranslationSubtitle}
                subtitleOverlayLayout={subtitleOverlayLayout}
            />
        </VisualizerShell>
    );
};

export default VisualizerTessera;
