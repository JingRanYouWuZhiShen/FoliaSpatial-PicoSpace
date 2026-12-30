import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { DEFAULT_CADENZA_TUNING, type CadenzaTuning, type Line } from '../types';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import { prepareActiveAndUpcoming, useVisualizerRuntime } from '../components/visualizer/runtime';
import {
    ACTIVE_PULSE_FREQUENCY,
    clamp,
    getClassicBodyMix,
    getClassicCharGlow,
    getClassicGlowEnvelope,
    getClassicLineEnvelope,
    getClassicPassedDrift,
    getWordProgress,
    getWordStatus,
    isCJK,
    mix,
    resolveLineRenderTiming,
    splitGraphemes,
} from '../components/visualizer/cadenza/cadenzaEnvelopes';
import { buildPreparedState } from '../components/visualizer/cadenza/cadenzaPreparedState';
import type {
    PreparedState,
    PreparedStateCacheContext,
    ResolvedLineRenderTiming,
    WordPlacement,
} from '../components/visualizer/cadenza/cadenzaTypes';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../utils/fontStacks';
import { getLineRenderEndTime } from '../utils/lyrics/renderHints';
import {
    STAGE_PX_TO_METER,
    SpatialTextRasterCache,
    createSpatialRippleRingTexture,
    createSpatialTextMaterial,
    type SpatialSingleLineRaster,
    type SpatialTextMaterialUniforms,
} from './spatialLyricRaster';
import { SpatialSubtitleOverlay3D } from './SpatialSubtitleOverlay3D';
import {
    LINE_ENTRY_PUSH_M,
    LINE_EXIT_PUSH_M,
    LINE_SOFT_EXIT_SEC,
    equalPowerIn,
    equalPowerOut,
} from './useLineDeckTransition';

// src/spatial/SpatialCadenzaStage.tsx
// 「心象 (cadenza)」原生 3D 空间词云舞台：
// - 直接复用 2D `buildPreparedState` (pretext 分词碰撞布局 + Hero 中心强调词权重) 与 `cadenzaEnvelopes`；
// - A/B 双缓冲对象池（每层 44 个预分配词块 + 8 个副歌涟漪环），完整保留切句时的离场放大散焦消融与新句预入场对焦；
// - 完整复刻 waiting 缩退旋转散焦 -> active 1.3x 高频呼吸脉冲 + Hero 词 +13cm 景深前跃 + 长单词逐字母流光扫掠 + 副歌扩散圆环 -> passed 5s 径向漂移余韵。

const VIRTUAL_VIEWPORT = { width: 1180, height: 780 } as const;
const STAGE_Z = -2.46;
const STAGE_FOCUS_Y_M = 0.27;
const SUBTITLE_ANCHOR = { position: [0, -0.30, -2.18] as [number, number, number] };
const CADENZA_PX_TO_METER = STAGE_PX_TO_METER * 0.96;
const MAX_SAFE_SPAN_X_PX = 1060;
const MAX_SAFE_SPAN_Y_PX = 350;

const MAX_WORDS_PER_DECK = 72;
const MAX_RIPPLES_PER_DECK = 12;
const WORD_POOL_GROW_STEP = 16;
const WORD_POOL_MIN_CAPACITY = 24;
const RIPPLE_SLOT_INDICES = Array.from({ length: MAX_RIPPLES_PER_DECK }, (_, i) => i);
const DECK_INDICES = [0, 1] as const;
const STATUS_ORDER = ['waiting', 'passed', 'active'] as const;

const easeOutCubic = (v: number): number => 1 - Math.pow(1 - clamp(v, 0, 1), 3);

const resolveCadenzaTuning = (tuning?: CadenzaTuning): CadenzaTuning => ({
    fontScale: clamp(tuning?.fontScale ?? DEFAULT_CADENZA_TUNING.fontScale, 0.7, 1.5),
    widthRatio: clamp(tuning?.widthRatio ?? DEFAULT_CADENZA_TUNING.widthRatio, 0.45, 1.0),
    glowIntensity: clamp(tuning?.glowIntensity ?? DEFAULT_CADENZA_TUNING.glowIntensity, 0, 2.0),
    beamIntensity: clamp(tuning?.beamIntensity ?? DEFAULT_CADENZA_TUNING.beamIntensity, 0, 2.0),
    motionAmount: clamp(tuning?.motionAmount ?? DEFAULT_CADENZA_TUNING.motionAmount, 0, 2.0),
    render: tuning?.render ?? DEFAULT_CADENZA_TUNING.render,
});

const getLineKey = (line: Line): string => [
    line.startTime.toFixed(4),
    line.endTime.toFixed(4),
    line.fullText,
    line.words.length,
].join('|');

interface SpatialAnimatedPlacementState {
    x: number;
    y: number;
    z: number;
    rotation: number;
    rotX: number;
    rotY: number;
    scale: number;
    bodyAlpha: number;
    blur: number;
    activeMix: number;
    glowAlpha: number;
}

interface CadenzaDeckItem {
    placement: WordPlacement;
    raster: SpatialSingleLineRaster;
    glyphs: string[];
    cjk: boolean;
    wordColor: THREE.Color;
}

interface CadenzaDeckRuntime {
    mode: 'idle' | 'active' | 'exiting';
    line: Line | null;
    lineKey: string;
    prepared: PreparedState | null;
    lineTiming: ResolvedLineRenderTiming | null;
    fitScale: number;
    items: CadenzaDeckItem[];
    placementsState: Map<string, SpatialAnimatedPlacementState>;
    lastLineOpacity: number;
    lastLineScale: number;
    lastLineBlur: number;
    exitElapsed: number;
    exitDuration: number;
    exitStartOpacity: number;
    exitStartScale: number;
    exitStartBlur: number;
    exitTargetScale: number;
    exitSoft: boolean;
    entryElapsed: number;
}

const createEmptyDeckRuntime = (): CadenzaDeckRuntime => ({
    mode: 'idle',
    line: null,
    lineKey: '',
    prepared: null,
    lineTiming: null,
    fitScale: 1,
    items: [],
    placementsState: new Map(),
    lastLineOpacity: 0,
    lastLineScale: 1,
    lastLineBlur: 0,
    exitElapsed: 0,
    exitDuration: 0.3,
    exitStartOpacity: 0,
    exitStartScale: 1,
    exitStartBlur: 0,
    exitTargetScale: 1.08,
    exitSoft: false,
    entryElapsed: 0,
});

const computeCloudFitScale = (prepared: PreparedState): number => {
    if (prepared.placements.length === 0) return 1;
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    for (const p of prepared.placements) {
        const activeMul = p.scale * 1.24;
        const halfW = (p.width * activeMul) * 0.5;
        const halfH = (p.height * activeMul) * 0.54;
        const cx = p.x + p.width * 0.5;
        const cy = p.y - p.height * 0.42;
        minX = Math.min(minX, cx - halfW);
        maxX = Math.max(maxX, cx + halfW);
        minY = Math.min(minY, cy - halfH);
        maxY = Math.max(maxY, cy + halfH);
    }

    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    return clamp(
        Math.min(1, MAX_SAFE_SPAN_X_PX / spanX, MAX_SAFE_SPAN_Y_PX / spanY),
        0.58,
        1,
    );
};

export interface SpatialCadenzaStageProps {
    visualizerProps: VisualizerSharedProps;
}

export const SpatialCadenzaStage: React.FC<SpatialCadenzaStageProps> = ({
    visualizerProps,
}) => {
    const {
        currentTime,
        currentLineIndex,
        lines,
        theme,
        subtitleTheme,
        audioPower,
        showText = true,
        cadenzaTuning,
        lyricsFontScale = 1,
        subtitleFontScale = 1,
        subtitleOverlayOpacity,
        subtitleOverlayBackground,
        subtitleUpcomingLyricsBlur,
        hideTranslationSubtitle = false,
        subtitleOverlayLayout,
        paused = false,
    } = visualizerProps;

    const { t } = useTranslation();
    const tuning = useMemo(() => resolveCadenzaTuning(cadenzaTuning), [cadenzaTuning]);

    const {
        activeLine,
        recentCompletedLine,
        upcomingLine,
        nextLines,
    } = useVisualizerRuntime({
        currentTime,
        currentLineIndex,
        lines,
        getLineEndTime: getLineRenderEndTime,
    });

    const rasterCache = useMemo(() => new SpatialTextRasterCache(280), []);
    const rippleTexture = useMemo(() => createSpatialRippleRingTexture(), []);
    const sharedPlaneGeom = useMemo(() => new THREE.PlaneGeometry(1, 1), []);

    // A/B 双层对象池材质与引用
    // 词槽惰性增长：容量只增不减（步长 16，上限 MAX_WORDS_PER_DECK），材质按槽位首次需要时只创建一次并跨句复用；空闲槽位 visible=false 无逐帧开销。
    const deckMaterialsRef = useRef<THREE.ShaderMaterial[][]>([[], []]);
    const deckMaterials = deckMaterialsRef.current;
    const [wordCapacity, setWordCapacity] = useState(WORD_POOL_MIN_CAPACITY);
    const deckRippleMaterials = useMemo(
        () => DECK_INDICES.map(() => RIPPLE_SLOT_INDICES.map(() => new THREE.MeshBasicMaterial({
            map: rippleTexture,
            transparent: true,
            opacity: 0,
            depthWrite: false,
            toneMapped: false,
            blending: THREE.AdditiveBlending,
        }))),
        [rippleTexture],
    );

    useEffect(() => () => {
        sharedPlaneGeom.dispose();
        deckMaterialsRef.current.forEach(list => list.forEach(m => m.dispose()));
        deckRippleMaterials.forEach(list => list.forEach(m => m.dispose()));
        rasterCache.disposeAll();
        rippleTexture.dispose();
    }, [sharedPlaneGeom, deckMaterials, deckRippleMaterials, rasterCache, rippleTexture]);

    const deckGroupRefs = useRef<Array<THREE.Group | null>>([null, null]);
    const wordMeshRefs = useRef<Array<Array<THREE.Mesh | null>>>([[], []]);
    const rippleMeshRefs = useRef<Array<Array<THREE.Mesh | null>>>([
        new Array(MAX_RIPPLES_PER_DECK).fill(null),
        new Array(MAX_RIPPLES_PER_DECK).fill(null),
    ]);

    // PreparedState 缓存（与 2D VisualizerCadenza 同构）
    const preparedStateCacheRef = useRef<Map<string, PreparedState>>(new Map());
    const preparedContextKeyRef = useRef<string>('');

    const effectiveFontScale = clamp(tuning.fontScale * lyricsFontScale, 0.65, 1.65);

    const preparedStateContext = useMemo<PreparedStateCacheContext>(() => ({
        showText,
        viewport: VIRTUAL_VIEWPORT,
        theme,
        tuning: {
            fontScale: effectiveFontScale,
            widthRatio: tuning.widthRatio,
        },
    }), [showText, theme, effectiveFontScale, tuning.widthRatio]);

    const preparedStateContextKey = useMemo(() => {
        const wordColorSig = (theme.wordColors ?? [])
            .map(entry => `${typeof entry?.word === 'string' ? entry.word : ''}:${typeof entry?.color === 'string' ? entry.color : ''}`)
            .join('||');
        return [
            showText ? '1' : '0',
            theme.fontStyle,
            theme.fontFamily ?? '',
            theme.fontFamilyStack?.join(',') ?? '',
            theme.fontWeight ?? 'auto',
            theme.animationIntensity,
            theme.accentColor,
            effectiveFontScale.toFixed(3),
            tuning.widthRatio.toFixed(3),
            wordColorSig,
        ].join('|');
    }, [
        showText,
        theme.fontStyle,
        theme.fontFamily,
        theme.fontFamilyStack,
        theme.fontWeight,
        theme.animationIntensity,
        theme.accentColor,
        theme.wordColors,
        effectiveFontScale,
        tuning.widthRatio,
    ]);

    if (preparedContextKeyRef.current !== preparedStateContextKey) {
        preparedStateCacheRef.current.clear();
        preparedContextKeyRef.current = preparedStateContextKey;
    }

    const getOrPrepareLine = useMemo(() => (line: Line | null | undefined): PreparedState | null => {
        if (!line || !showText) return null;
        const key = getLineKey(line);
        const cached = preparedStateCacheRef.current.get(key);
        if (cached) return cached;
        const built = buildPreparedState(line, preparedStateContext);
        if (built) {
            if (preparedStateCacheRef.current.size > 160) {
                const oldest = preparedStateCacheRef.current.keys().next().value;
                if (oldest !== undefined) preparedStateCacheRef.current.delete(oldest);
            }
            preparedStateCacheRef.current.set(key, built);
        }
        return built;
    }, [showText, preparedStateContext]);

    const activePreparedState = useMemo<PreparedState | null>(() => {
        if (!showText) return null;
        return prepareActiveAndUpcoming({
            activeLine,
            upcomingLine,
            prepareLine: getOrPrepareLine,
        });
    }, [showText, activeLine, upcomingLine, getOrPrepareLine]);

    // 按需扩容词槽（render 期同步增长，材质在此一次性补齐）
    {
        const needed = Math.min(MAX_WORDS_PER_DECK, Math.ceil((activePreparedState?.placements.length ?? 0) / WORD_POOL_GROW_STEP) * WORD_POOL_GROW_STEP);
        if (needed > wordCapacity) setWordCapacity(needed);
        for (const list of deckMaterials) {
            while (list.length < wordCapacity) list.push(createSpatialTextMaterial());
        }
    }
    const wordSlotIndices = useMemo(() => Array.from({ length: wordCapacity }, (_, i) => i), [wordCapacity]);

    // 后台空闲帧预热下一句词牌纹理
    useEffect(() => {
        if (!showText || !upcomingLine) return;
        const upcomingPrepared = getOrPrepareLine(upcomingLine);
        if (!upcomingPrepared) return;
        const padPx = Math.max(30, Math.ceil(upcomingPrepared.fontPx * 0.62));
        for (let i = 0; i < Math.min(MAX_WORDS_PER_DECK, upcomingPrepared.placements.length); i += 1) {
            const p = upcomingPrepared.placements[i];
            if (!p.text.trim()) continue;
            rasterCache.enqueueSingleLinePrewarm({
                text: p.text,
                fontSpec: upcomingPrepared.font,
                fontPx: upcomingPrepared.fontPx,
                padPx,
            });
        }
    }, [showText, upcomingLine, getOrPrepareLine, rasterCache]);

    const decksRef = useRef<[CadenzaDeckRuntime, CadenzaDeckRuntime]>([
        createEmptyDeckRuntime(),
        createEmptyDeckRuntime(),
    ]);
    const activeDeckIdxRef = useRef<0 | 1>(0);
    const prevTimeRef = useRef<number | null>(null);

    // 同步当前句至活跃层，并将上一句平滑转入离场层（保留离场膨胀散焦动画）
    useEffect(() => {
        const decks = decksRef.current;
        const curIdx = activeDeckIdxRef.current;
        const curDeck = decks[curIdx];
        const nextLineKey = activeLine && showText ? `${getLineKey(activeLine)}@@${preparedStateContextKey}` : '';

        if (curDeck.mode === 'active' && curDeck.lineKey === nextLineKey) {
            return;
        }

        // 若当前层正在显示有效句子，则翻转到另一层并让旧层优雅执行离场消融
        let targetIdx: 0 | 1 = curIdx;
        if (curDeck.mode === 'active' && curDeck.items.length > 0 && curDeck.lastLineOpacity > 0.025) {
            const isFastExit = curDeck.lineTiming?.renderHints?.lineTransitionMode === 'fast';
            curDeck.mode = 'exiting';
            curDeck.exitElapsed = 0;
            // 隐藏歌词时仅淡出 0.2s（无模糊增长、无后撤、无放大），与 2D 一致
            curDeck.exitSoft = !showText;
            curDeck.exitDuration = curDeck.exitSoft ? LINE_SOFT_EXIT_SEC : (isFastExit ? 0.16 : 0.30);
            curDeck.exitStartOpacity = curDeck.lastLineOpacity;
            curDeck.exitStartScale = curDeck.lastLineScale;
            curDeck.exitStartBlur = curDeck.lastLineBlur;
            curDeck.exitTargetScale = curDeck.exitSoft
                ? curDeck.lastLineScale
                : (isFastExit
                    ? Math.max(curDeck.lastLineScale * 1.03, 1.03)
                    : Math.max(curDeck.lastLineScale * 1.08, 1.08));

            targetIdx = (1 - curIdx) as 0 | 1;
            activeDeckIdxRef.current = targetIdx;
        }

        const nextDeck = decks[targetIdx];
        nextDeck.placementsState.clear();

        if (!showText || !activeLine || !activePreparedState) {
            nextDeck.mode = 'idle';
            nextDeck.line = null;
            nextDeck.lineKey = '';
            nextDeck.prepared = null;
            nextDeck.lineTiming = null;
            nextDeck.items = [];
            nextDeck.lastLineOpacity = 0;
            return;
        }

        const padPx = Math.max(30, Math.ceil(activePreparedState.fontPx * 0.62));
        const items: CadenzaDeckItem[] = [];
        const allPlacements = activePreparedState.placements;
        const sliceCount = Math.min(MAX_WORDS_PER_DECK, allPlacements.length);
        for (let i = 0; i < sliceCount; i += 1) {
            let p = allPlacements[i];
            if (i === sliceCount - 1 && allPlacements.length > sliceCount) {
                // 超出容量：尾部词并入最后一个槽位，文本不丢失
                p = { ...p, text: allPlacements.slice(i).map(x => x.text).join(' ') };
            }
            const raster = rasterCache.getSingleLine({
                text: p.text,
                fontSpec: activePreparedState.font,
                fontPx: activePreparedState.fontPx,
                padPx,
            });
            items.push({
                placement: p,
                raster,
                glyphs: splitGraphemes(p.text),
                cjk: isCJK(p.text),
                wordColor: new THREE.Color(p.color || theme.accentColor || '#ffffff'),
            });
        }

        nextDeck.mode = 'active';
        nextDeck.line = activeLine;
        nextDeck.lineKey = nextLineKey;
        nextDeck.prepared = activePreparedState;
        nextDeck.lineTiming = resolveLineRenderTiming(activeLine);
        nextDeck.fitScale = computeCloudFitScale(activePreparedState);
        nextDeck.items = items;
        nextDeck.lastLineOpacity = 0;
        nextDeck.entryElapsed = 0;
        nextDeck.exitSoft = false;
        nextDeck.lastLineScale = 0.92;
        nextDeck.lastLineBlur = 8.5;
    }, [showText, activeLine, activePreparedState, preparedStateContextKey, rasterCache, theme.accentColor]);

    // 无歌词间奏等待文案
    const waitingText = t('ui.waitingForMusic');
    const waitingRaster = useMemo(() => {
        if (!showText) return null;
        const fontPx = Math.round(32 * lyricsFontScale);
        const fontStack = resolveThemeFontStack(theme);
        const fontWeight = resolveThemeFontWeight(theme, 500);
        return rasterCache.getMultiline({
            key: `WAIT_CADENZA|${fontStack}|${fontWeight}|${fontPx}|${theme.secondaryColor}|${waitingText}`,
            rows: [{
                text: waitingText,
                fontSpec: `${fontWeight} ${fontPx}px ${fontStack}`,
                fontPx,
                lineHeightPx: Math.round(fontPx * 1.4),
                color: theme.secondaryColor || '#94a3b8',
                opacity: 0.52,
            }],
            maxWidthPx: 760,
        });
    }, [showText, lyricsFontScale, theme, waitingText, rasterCache]);

    const primaryColorObj = useMemo(
        () => new THREE.Color(theme.primaryColor || '#f8fafc'),
        [theme.primaryColor],
    );
    const whiteColorObj = useMemo(() => new THREE.Color('#ffffff'), []);
    const workBodyColor = useMemo(() => new THREE.Color(), []);
    const byStatusBuckets = useMemo(() => ({
        waiting: [] as CadenzaDeckItem[],
        passed: [] as CadenzaDeckItem[],
        active: [] as CadenzaDeckItem[],
    }), []);

    const waitingMeshRef = useRef<THREE.Mesh>(null);

    useFrame((state, rawDelta) => {
        rasterCache.pumpPrewarm(state.gl, 1.35);

        const dt = clamp(rawDelta, 1 / 240, 0.05);
        const time = currentTime.get();
        const prevTime = prevTimeRef.current;
        prevTimeRef.current = time;

        const isSeekJump = prevTime !== null && Math.abs(time - prevTime) > 1.35;
        const energy = paused ? 0 : clamp(audioPower.get() / 255, 0, 1);
        const motionEnergy = energy * tuning.motionAmount;
        const isChaotic = theme.animationIntensity === 'chaotic';

        const decks = decksRef.current;
        let anyVisibleDeck = false;

        for (const deckIdx of DECK_INDICES) {
            const deck = decks[deckIdx];
            const deckGroup = deckGroupRefs.current[deckIdx];
            const meshList = wordMeshRefs.current[deckIdx];
            const matList = deckMaterials[deckIdx];
            const rippleMeshes = rippleMeshRefs.current[deckIdx];
            const rippleMats = deckRippleMaterials[deckIdx];

            if (!deckGroup) continue;

            if (isSeekJump && deck.mode === 'exiting') {
                deck.mode = 'idle';
                deck.items = [];
                deck.placementsState.clear();
            }

            if ((!showText && deck.mode !== 'exiting') || deck.mode === 'idle' || !deck.line || !deck.prepared || !deck.lineTiming || deck.items.length === 0) {
                deckGroup.visible = false;
                for (let r = 0; r < MAX_RIPPLES_PER_DECK; r += 1) {
                    const rm = rippleMeshes[r];
                    if (rm) rm.visible = false;
                }
                continue;
            }

            let lineOpacity = 1;
            let lineScale = 1;
            let lineBlur = 0;
            let deckZOffsetM = 0;

            if (deck.mode === 'exiting') {
                deck.exitElapsed += dt;
                const linearP = clamp(deck.exitElapsed / Math.max(0.08, deck.exitDuration), 0, 1);
                const p = easeOutCubic(linearP);
                // 等功率退场：cos(p·π/2)
                lineOpacity = deck.exitStartOpacity * equalPowerOut(linearP);
                lineScale = mix(deck.exitStartScale, deck.exitTargetScale, p);
                if (deck.exitSoft) {
                    lineBlur = deck.exitStartBlur;
                    deckZOffsetM = 0;
                } else {
                    lineBlur = Math.max(deck.exitStartBlur, mix(0, 8.5, p));
                    deckZOffsetM = LINE_EXIT_PUSH_M * p;
                }

                if (linearP >= 0.995 || lineOpacity <= 0.005) {
                    deck.mode = 'idle';
                    deck.items = [];
                    deck.placementsState.clear();
                    deckGroup.visible = false;
                    for (let r = 0; r < MAX_RIPPLES_PER_DECK; r += 1) {
                        const rm = rippleMeshes[r];
                        if (rm) rm.visible = false;
                    }
                    continue;
                }
            } else {
                const env = getClassicLineEnvelope(time, deck.line, deck.lineTiming);
                lineOpacity = env.opacity;
                lineScale = env.scale;
                lineBlur = env.blur;
                // 进场：包络前段线性 → 等功率 sin；并带 +5cm 前推回落
                deck.entryElapsed += dt;
                const enterDur = Math.max(0.1, deck.lineTiming.transitionTiming.enterDuration);
                if (deck.entryElapsed < enterDur + 0.12 && deck.lineTiming.renderHints?.lineTransitionMode !== 'none') {
                    lineOpacity = equalPowerIn(lineOpacity);
                    const ep = clamp(deck.entryElapsed / enterDur, 0, 1);
                    deckZOffsetM = LINE_ENTRY_PUSH_M * (1 - easeOutCubic(ep));
                }
                deck.lastLineOpacity = lineOpacity;
                deck.lastLineScale = lineScale;
                deck.lastLineBlur = lineBlur;
            }

            if (lineOpacity <= 0.004) {
                deckGroup.visible = false;
                for (let r = 0; r < MAX_RIPPLES_PER_DECK; r += 1) {
                    const rm = rippleMeshes[r];
                    if (rm) rm.visible = false;
                }
                continue;
            }

            anyVisibleDeck = true;
            deckGroup.visible = true;

            const verticalLiftPx = paused ? 0 : Math.sin(time * 2.3) * (3 + motionEnergy * 8);
            const pxToM = CADENZA_PX_TO_METER * deck.fitScale;

            deckGroup.position.set(
                0,
                STAGE_FOCUS_Y_M - verticalLiftPx * pxToM,
                STAGE_Z + deckZOffsetM,
            );
            deckGroup.scale.setScalar(lineScale);

            const lineTiming = deck.lineTiming;
            const wordRevealMode = lineTiming.wordRevealMode;
            const isInstantWordReveal = wordRevealMode === 'instant';

            byStatusBuckets.waiting.length = 0;
            byStatusBuckets.passed.length = 0;
            byStatusBuckets.active.length = 0;

            for (let i = 0; i < deck.items.length; i += 1) {
                const item = deck.items[i];
                const st = deck.mode === 'exiting'
                    ? 'passed'
                    : getWordStatus(time, lineTiming, item.placement.word);
                byStatusBuckets[st].push(item);
            }

            const transformAlpha = 1 - Math.exp(-11 * dt);
            const visualAlpha = 1 - Math.exp(-14 * dt);
            const glowLerp = 1 - Math.exp(-16 * dt);
            const blurScale = 1 + energy * 0.22;

            let slotCursor = 0;
            let rippleCursor = 0;
            let placementIndex = -1;

            for (const status of STATUS_ORDER) {
                const bucket = byStatusBuckets[status];
                for (let b = 0; b < bucket.length; b += 1) {
                    const item = bucket[b];
                    const placement = item.placement;
                    placementIndex += 1;

                    const mesh = meshList[slotCursor];
                    const mat = matList[slotCursor];
                    slotCursor += 1;
                    if (!mesh || !mat) continue;

                    const progress = getWordProgress(time, wordRevealMode, placement.word);
                    const passedAlpha = isInstantWordReveal
                        ? 0
                        : isChaotic
                            ? 0.90
                            : 0.82;
                    const pulse = status === 'active' && !isInstantWordReveal && !paused
                        ? 1 + Math.sin(time * ACTIVE_PULSE_FREQUENCY + placement.word.startTime * 5) * 0.04 * tuning.motionAmount
                        : 1;
                    const passedDriftProgress = isInstantWordReveal ? 0 : getClassicPassedDrift(time, placement.word);

                    const targetScale = status === 'waiting'
                        ? (isInstantWordReveal ? placement.scale : Math.max(placement.scale * 0.5, 0.5))
                        : status === 'active'
                            ? (isInstantWordReveal ? placement.scale : placement.scale * 1.3 * pulse)
                            : placement.scale;

                    const targetRotation = status === 'waiting'
                        ? (isInstantWordReveal ? placement.rotate : placement.rotate + 20)
                        : status === 'passed'
                            ? (isInstantWordReveal ? placement.rotate : placement.rotate + placement.passedRotate * passedDriftProgress)
                            : placement.rotate;

                    const localFloatX = paused ? 0 : Math.sin(time * 1.2 + placementIndex * 0.6) * motionEnergy * 4;
                    const localFloatY = paused ? 0 : Math.cos(time * 1.5 + placementIndex * 0.4) * motionEnergy * 2.5;
                    const passedDriftX = status === 'passed' ? placement.passedDriftX * passedDriftProgress : 0;
                    const passedDriftY = status === 'passed' ? placement.passedDriftY * passedDriftProgress : 0;

                    const targetCenterX = placement.x + placement.width * 0.5 + localFloatX + passedDriftX
                        + (status === 'waiting' ? placement.entryOffsetX : 0);
                    const targetCenterY = placement.y - placement.height * 0.42 + localFloatY + passedDriftY
                        + (status === 'waiting' ? placement.entryOffsetY : 0);

                    const targetZ = status === 'waiting'
                        ? -0.18
                        : status === 'active'
                            ? (placement.emphasis > 1.05 ? 0.13 : 0.048)
                            : -0.042 - passedDriftProgress * 0.032;

                    const dirSign = targetCenterX >= 0 ? 1 : -1;
                    const targetRotX = status === 'waiting' && !isInstantWordReveal
                        ? (isChaotic ? 0.24 : 0.11)
                        : 0;
                    const targetRotY = status === 'waiting' && !isInstantWordReveal
                        ? -dirSign * (isChaotic ? 0.20 : 0.08)
                        : 0;

                    const targetBodyAlpha = status === 'waiting' ? 0 : status === 'active' ? 1 : passedAlpha;
                    const targetBlur = status === 'waiting' && !isInstantWordReveal ? 8.5 : 0;
                    const targetActiveMix = deck.mode === 'exiting'
                        ? 0
                        : getClassicBodyMix(time, lineTiming, placement.word);
                    const targetGlowAlpha = deck.mode === 'exiting'
                        ? 0
                        : getClassicGlowEnvelope(time, lineTiming, placement.word);

                    let st = deck.placementsState.get(placement.id);
                    if (!st) {
                        const initActive = isInstantWordReveal && time >= placement.word.startTime;
                        st = {
                            x: placement.x + placement.width * 0.5 + placement.entryOffsetX,
                            y: placement.y - placement.height * 0.42 + placement.entryOffsetY,
                            z: initActive ? targetZ : -0.22,
                            rotation: initActive ? targetRotation : targetRotation + 16,
                            rotX: initActive ? 0 : targetRotX * 1.25,
                            rotY: initActive ? 0 : targetRotY * 1.25,
                            scale: initActive ? targetScale : Math.max(placement.scale * 0.5, 0.5),
                            bodyAlpha: initActive ? targetBodyAlpha : 0,
                            blur: initActive ? targetBlur : 8.5,
                            activeMix: initActive ? targetActiveMix : 0,
                            glowAlpha: initActive ? targetGlowAlpha : 0,
                        };
                        deck.placementsState.set(placement.id, st);
                    }

                    if (deck.mode !== 'exiting') {
                        st.x = mix(st.x, targetCenterX, transformAlpha);
                        st.y = mix(st.y, targetCenterY, transformAlpha);
                        st.z = mix(st.z, targetZ, transformAlpha);
                        st.rotation = mix(st.rotation, targetRotation, transformAlpha);
                        st.rotX = mix(st.rotX, targetRotX, transformAlpha);
                        st.rotY = mix(st.rotY, targetRotY, transformAlpha);
                        st.scale = mix(st.scale, targetScale, transformAlpha);
                        st.bodyAlpha = mix(st.bodyAlpha, targetBodyAlpha, visualAlpha);
                        st.blur = mix(st.blur, targetBlur, visualAlpha);
                        st.activeMix = mix(st.activeMix, targetActiveMix, visualAlpha);
                        st.glowAlpha = mix(st.glowAlpha, targetGlowAlpha, glowLerp);
                    } else {
                        st.glowAlpha = mix(st.glowAlpha, 0, glowLerp);
                    }

                    const finalOpacity = clamp(st.bodyAlpha * lineOpacity, 0, 1);
                    const effectiveGlowEnv = clamp(st.glowAlpha, 0, 1) * tuning.glowIntensity * lineOpacity;

                    if (finalOpacity < 0.012 && effectiveGlowEnv < 0.012) {
                        mesh.visible = false;
                        continue;
                    }

                    const worldXM = st.x * pxToM;
                    const worldYM = -st.y * pxToM;
                    const worldZM = st.z;

                    mesh.visible = true;
                    mesh.position.set(worldXM, worldYM, worldZM);
                    mesh.rotation.set(
                        st.rotX,
                        st.rotY,
                        -THREE.MathUtils.degToRad(st.rotation),
                    );
                    mesh.scale.set(
                        item.raster.paddedWidthPx * pxToM * st.scale,
                        item.raster.paddedHeightPx * pxToM * st.scale,
                        1,
                    );
                    mesh.renderOrder = status === 'active'
                        ? (placement.emphasis > 1.05 ? 32 : 28)
                        : status === 'passed'
                            ? 22
                            : 18;

                    workBodyColor.copy(primaryColorObj).lerp(item.wordColor, clamp(st.activeMix, 0, 1));

                    // 计算多字母流光扫掠或单字整词光晕
                    const shouldSplitGlow = wordRevealMode === 'normal'
                        && !item.cjk
                        && item.glyphs.length > 1
                        && deck.mode !== 'exiting';

                    let glowStrength = 0;
                    let sweepCenterU = -1;
                    let sweepHalfWidthU = 0.25;
                    let coreStrength = 0;

                    if (shouldSplitGlow && effectiveGlowEnv > 0.004) {
                        const centers = item.raster.graphemeCenterU;
                        const totalWordGlyphs = Math.max(placement.wordGraphemeCount, item.glyphs.length);
                        let sumW = 0;
                        let weightedU = 0;
                        let peak = 0;

                        for (let g = 0; g < item.glyphs.length; g += 1) {
                            const absIdx = placement.fragmentStartInWord + g;
                            const cg = getClassicCharGlow(
                                time,
                                placement.word,
                                absIdx,
                                totalWordGlyphs,
                                placement.wordGraphemeTimings,
                            );
                            if (cg > 0.002) {
                                const u = centers[g] ?? ((g + 0.5) / item.glyphs.length);
                                sumW += cg;
                                weightedU += u * cg;
                                if (cg > peak) peak = cg;
                            }
                        }

                        if (sumW > 0.004) {
                            sweepCenterU = weightedU / sumW;
                            const stepU = centers.length > 1
                                ? Math.abs(centers[centers.length - 1] - centers[0]) / (centers.length - 1)
                                : 0.24;
                            sweepHalfWidthU = clamp(stepU * 2.35, 0.13, 0.44);
                            glowStrength = clamp(peak * effectiveGlowEnv * 1.18, 0, 1.45);
                            coreStrength = clamp(peak * 0.55, 0, 0.72);
                        }
                    } else if (effectiveGlowEnv > 0.004) {
                        const rawEnv = getClassicGlowEnvelope(time, lineTiming, placement.word);
                        glowStrength = clamp(rawEnv * effectiveGlowEnv * 1.12, 0, 1.45);
                        coreStrength = clamp(glowStrength * 0.45, 0, 0.68);
                        sweepCenterU = -1;
                    }

                    const u = mat.uniforms as SpatialTextMaterialUniforms;
                    u.uMap.value = item.raster.texture;
                    u.uTexSize.value.set(item.raster.paddedWidthPx, item.raster.paddedHeightPx);
                    u.uBodyColor.value.copy(workBodyColor);
                    u.uLitProgress.value = -1;
                    u.uOpacity.value = Math.max(finalOpacity, glowStrength > 0.02 ? 0.08 : 0);
                    u.uBlurPx.value = clamp(Math.max(st.blur, lineBlur * 0.85), 0, 8.5);
                    u.uGlowColor.value.copy(item.wordColor);
                    u.uGlowCoreColor.value.copy(whiteColorObj);
                    u.uGlowStrength.value = glowStrength;
                    u.uGlowRadiusPx.value = glowStrength > 0.004 ? 28 * blurScale : 0;
                    u.uCoreStrength.value = coreStrength;
                    u.uSweepCenterU.value = sweepCenterU;
                    u.uSweepHalfWidthU.value = sweepHalfWidthU;

                    // 副歌扩散圆环涟漪（复刻 2D canvas arc 涟漪）
                    if (
                        deck.mode === 'active'
                        && status === 'active'
                        && !placement.isInterlude
                        && deck.line.isChorus
                        && rippleCursor < MAX_RIPPLES_PER_DECK
                    ) {
                        const rippleMesh = rippleMeshes[rippleCursor];
                        const rippleMat = rippleMats[rippleCursor];
                        rippleCursor += 1;

                        const visualW = placement.width * st.scale;
                        const visualH = placement.height * st.scale * 1.08;
                        const diameterM = Math.max(visualW, visualH) * (0.55 + progress * 0.45) * 2.0 * pxToM;
                        const rippleOpacity = clamp(0.46 * (1 - progress) * st.bodyAlpha * lineOpacity, 0, 0.65);

                        if (rippleMesh && rippleMat && rippleOpacity > 0.01) {
                            rippleMesh.visible = true;
                            rippleMesh.position.set(worldXM, worldYM, worldZM - 0.006);
                            rippleMesh.scale.set(diameterM, diameterM, 1);
                            rippleMat.color.copy(item.wordColor);
                            rippleMat.opacity = rippleOpacity;
                        } else if (rippleMesh) {
                            rippleMesh.visible = false;
                        }
                    }
                }
            }

            // 隐藏剩余闲置槽位
            for (let s = slotCursor; s < meshList.length; s += 1) {
                const m = meshList[s];
                if (m) m.visible = false;
            }
            for (let r = rippleCursor; r < MAX_RIPPLES_PER_DECK; r += 1) {
                const rm = rippleMeshes[r];
                if (rm) rm.visible = false;
            }
        }

        if (waitingMeshRef.current) {
            waitingMeshRef.current.visible = Boolean(showText && !activeLine && !anyVisibleDeck && waitingRaster);
        }
    });

    return (
        <group name="spatial-cadenza-stage">
            {DECK_INDICES.map(deckIdx => (
                <group
                    key={`cadenza-deck-${deckIdx}`}
                    ref={el => { deckGroupRefs.current[deckIdx] = el; }}
                    position={[0, STAGE_FOCUS_Y_M, STAGE_Z]}
                    visible={false}
                >
                    {wordSlotIndices.map(slotIdx => (
                        <mesh
                            key={`cadenza-word-${deckIdx}-${slotIdx}`}
                            ref={el => { wordMeshRefs.current[deckIdx][slotIdx] = el; }}
                            geometry={sharedPlaneGeom}
                            material={deckMaterials[deckIdx][slotIdx]}
                            visible={false}
                            raycast={() => null}
                        />
                    ))}
                    {RIPPLE_SLOT_INDICES.map(rIdx => (
                        <mesh
                            key={`cadenza-ripple-${deckIdx}-${rIdx}`}
                            ref={el => { rippleMeshRefs.current[deckIdx][rIdx] = el; }}
                            geometry={sharedPlaneGeom}
                            material={deckRippleMaterials[deckIdx][rIdx]}
                            visible={false}
                            renderOrder={26}
                            raycast={() => null}
                        />
                    ))}
                </group>
            ))}

            {waitingRaster && (
                <mesh
                    ref={waitingMeshRef}
                    position={[0, STAGE_FOCUS_Y_M, STAGE_Z]}
                    scale={[
                        waitingRaster.paddedWidthPx * STAGE_PX_TO_METER,
                        waitingRaster.paddedHeightPx * STAGE_PX_TO_METER,
                        1,
                    ]}
                    visible={false}
                    raycast={() => null}
                >
                    <planeGeometry args={[1, 1]} />
                    <meshBasicMaterial
                        map={waitingRaster.texture}
                        transparent
                        depthWrite={false}
                        toneMapped={false}
                    />
                </mesh>
            )}

            <SpatialSubtitleOverlay3D
                showText={showText}
                activeLine={activeLine}
                recentCompletedLine={recentCompletedLine}
                nextLines={nextLines}
                theme={theme}
                subtitleTheme={subtitleTheme}
                lyricsFontScale={lyricsFontScale}
                subtitleFontScale={subtitleFontScale}
                subtitleOverlayOpacity={subtitleOverlayOpacity}
                subtitleOverlayBackground={subtitleOverlayBackground}
                subtitleUpcomingLyricsBlur={subtitleUpcomingLyricsBlur}
                hideTranslationSubtitle={hideTranslationSubtitle}
                subtitleOverlayLayout={subtitleOverlayLayout}
                rasterCache={rasterCache}
                currentTime={currentTime}
                anchor={SUBTITLE_ANCHOR}
            />
        </group>
    );
};
