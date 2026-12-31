import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { DEFAULT_PENDOLO_TUNING, type Line, type PendoloTuning } from '../types';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import { resolveSubtitleContentMode } from '../utils/lyrics/alternateText';
import {
    createPendoloClockworkMotionState,
    stepPendoloClockworkMotion,
} from '../components/visualizer/pendolo/pendoloClockworkMotion';
import {
    resolvePendoloChorusPresentation,
    resolvePendoloMotionProfile,
} from '../components/visualizer/pendolo/pendoloMotionProfile';
import { resolvePendoloFallbackAnchorIndex } from '../components/visualizer/pendolo/pendoloTimeline';
import { resolvePendoloWavePunch } from '../components/visualizer/pendolo/pendoloBeatFx';
import { BEAT_EFFECT_IDS, smartBeatActive } from '../services/beatFx/beatEffects';
import { getBeatEffectStrength, getBeatFxHeard } from '../services/beatFx/beatFxLive';
import {
    DRUM_HAT,
    DRUM_KICK,
    DRUM_SNARE,
    getDrumHits,
    type DrumHits,
} from '../services/analysis/drumHits';
import { useVisualizerSettingsStore } from '../stores/useVisualizerSettingsStore';
import { loadCorsSafeImage } from './spatialCoverLoader';
import {
    buildSpatialPendoloGeometrySet,
    buildSpatialPendoloPalette,
} from './spatialPendoloMeshes';
import {
    computeRowSweepNormU,
    createSpatialPendoloCardMaterial,
    SpatialPendoloCardCache,
    type SpatialPendoloCardMaterialUniforms,
    type SpatialPendoloCardRaster,
} from './spatialPendoloLyricRaster';

// src/spatial/SpatialPendoloStage.tsx
// VR 空间 3D 天文机械时计舞台（SpatialPendoloStage）：
// - 彻底摆脱 2D 扁平画布投影，在三维深空中悬浮构建完整的 360° 多轴多层立体星盘机械机芯：
//   包含天球子午倾斜星环、36 齿 3D 挤压主擒纵轮、180 细刻度浮凸时标章环、9 点钟 Y 型三辐细齿复合大轮、
//   10:30/7:30 镂空过渡轮、12:30 立体螺旋游丝与五角星摆轮、5:00 五圆孔传动轮与秒针双层擒纵轮，
//   以及春分月相焦点长轴、带自转虚线本轮的柳叶刀天文长针与曲目进度照准针；
// - 右翼（镜像时左翼）沿 3D 圆柱弧面排布逐句棘轮步进的空间悬浮歌词字牌，支持 90Hz GPU 逐字扫光与仿真鼓面三维轴向脉冲。

const TAU = Math.PI * 2;
const STAGE_DISTANCE_Z = -2.82;
const PX_TO_METER = 0.00235;
const MAX_LOGICAL_TEXT_W_PX = 520;
const SLOT_WINDOW_RADIUS = 6; // [-6 .. +6] 共 13 张预分配 3D 字牌槽位
const SLOT_INDICES = Array.from({ length: SLOT_WINDOW_RADIUS * 2 + 1 }, (_, i) => i - SLOT_WINDOW_RADIUS);
const VISIBLE_ARC_LIMIT_RAD = (88 * Math.PI) / 180;
const EDGE_FADE_ARC_RAD = (24 * Math.PI) / 180;
const INSTRUMENTAL_SECONDS_PER_STEP = 5;
const DRUM_MAX_SEEK_GAP_SEC = 0.25;

/** 构建中心柔和全息星云背光贴图（仅生成 1 次 256x256 径向渐变纹理） */
const createRadialGlowTexture = (): THREE.CanvasTexture => {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const half = size * 0.5;
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.42)');
    grad.addColorStop(0.32, 'rgba(255, 255, 255, 0.18)');
    grad.addColorStop(0.68, 'rgba(255, 255, 255, 0.04)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    return tex;
};

/** 构建冲击波圆环软边渐变纹理（仿真鼓面 3D 空间脉冲波） */
const createShockRingTexture = (): THREE.CanvasTexture => {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const half = size * 0.5;
    const grad = ctx.createRadialGradient(half, half, half * 0.35, half, half, half);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.0)');
    grad.addColorStop(0.55, 'rgba(255, 255, 255, 0.12)');
    grad.addColorStop(0.84, 'rgba(255, 255, 255, 0.55)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    return tex;
};

interface DrumReadCursor {
    key: string | null;
    time: number | null;
    next: number;
    list: DrumHits | null;
}

export interface SpatialPendoloStageProps {
    visualizerProps: VisualizerSharedProps;
}

export const SpatialPendoloStage: React.FC<SpatialPendoloStageProps> = ({
    visualizerProps,
}) => {
    const {
        currentTime,
        duration = 0,
        currentLineIndex,
        lines,
        theme,
        subtitleTheme,
        audioPower,
        audioBands,
        songTitle,
        songArtist,
        coverUrl,
        showText = true,
        showSubtitleTranslation = true,
        subtitleContentMode = 'translation',
        hideTranslationSubtitle = false,
        lyricsFontScale = 1,
        subtitleFontScale = 1,
        pendoloTuning = DEFAULT_PENDOLO_TUNING,
        paused = false,
    } = visualizerProps;

    const tuning: PendoloTuning = pendoloTuning ?? DEFAULT_PENDOLO_TUNING;
    const mirrored = tuning.mirrorLayout === true;
    const sideSign: 1 | -1 = mirrored ? -1 : 1;
    const hubView = tuning.hubView === true;

    const primaryColor = theme.primaryColor || '#f8fafc';
    const accentColor = theme.accentColor || '#7dd3fc';

    // 空间尺度解算：默认 arcRadius=0.42 对应主棘轮半径 0.82m（外天球星环直径 ~2.23m）
    const baseRadiusM = THREE.MathUtils.clamp(0.82 * (tuning.arcRadius / 0.42), 0.56, 1.08);
    const lyricRingRadiusM = baseRadiusM * 1.135;
    const depthMul = 0.55 + (tuning.parallaxDepth ?? 1) * 0.55;

    const motionProfile = useMemo(
        () => resolvePendoloMotionProfile(theme.animationIntensity),
        [theme.animationIntensity],
    );

    // 构建全套 3D 星盘与机械齿轮几何体
    const palette = useMemo(
        () => buildSpatialPendoloPalette(primaryColor, accentColor, tuning.showGearDecor),
        [primaryColor, accentColor, tuning.showGearDecor],
    );

    const geomSet = useMemo(
        () => buildSpatialPendoloGeometrySet(baseRadiusM, lyricRingRadiusM, depthMul, palette),
        [baseRadiusM, lyricRingRadiusM, depthMul, palette],
    );

    useEffect(() => () => {
        geomSet.dispose();
    }, [geomSet]);

    // 共享 3D 线框与半透盘面材质（4 分量线性 RGBA 顶点色驱动）
    const clockworkMat = useMemo(() => new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.DoubleSide,
        toneMapped: false,
    }), []);

    // 线条发光增亮叠加材质（当开启 enableLineGlow 或仿真鼓面刻度点亮时提供柔和加色辉光）
    const glowOverlayMat = useMemo(() => new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        depthTest: true,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        toneMapped: false,
    }), []);

    const jewelsFlareMat = useMemo(() => new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        depthTest: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        toneMapped: false,
    }), []);

    const radialGlowTex = useMemo(() => createRadialGlowTexture(), []);
    const shockRingTex = useMemo(() => createShockRingTexture(), []);

    useEffect(() => () => {
        clockworkMat.dispose();
        glowOverlayMat.dispose();
        jewelsFlareMat.dispose();
        radialGlowTex.dispose();
        shockRingTex.dispose();
    }, [clockworkMat, glowOverlayMat, jewelsFlareMat, radialGlowTex, shockRingTex]);

    // 表盘圆形专辑封面纹理加载（showCoverOnWatchFace，接入 CORS 安全代理加载器）
    const [coverTexture, setCoverTexture] = useState<THREE.Texture | null>(null);
    useEffect(() => {
        if (!tuning.showCoverOnWatchFace || !coverUrl) {
            setCoverTexture(null);
            return undefined;
        }
        let loadedTex: THREE.Texture | null = null;
        const cancelLoad = loadCorsSafeImage(coverUrl, (img) => {
            if (!img) {
                setCoverTexture(null);
                return;
            }
            const tex = new THREE.Texture(img);
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.generateMipmaps = false;
            tex.minFilter = THREE.LinearFilter;
            tex.magFilter = THREE.LinearFilter;
            tex.needsUpdate = true;
            loadedTex = tex;
            setCoverTexture(tex);
        });
        return () => {
            cancelLoad();
            if (loadedTex) {
                loadedTex.dispose();
            }
        };
    }, [coverUrl, tuning.showCoverOnWatchFace]);

    // 纯音乐节拍步进回退（无歌词时每 5 秒棘轮步进一格，保持机械运转生命力）
    const isInstrumental = lines.length === 0;
    const [instrumentalStep, setInstrumentalStep] = useState(0);
    const instrumentalStepRef = useRef(0);
    useEffect(() => {
        if (!isInstrumental) {
            instrumentalStepRef.current = 0;
            return undefined;
        }
        let raf = 0;
        const tick = () => {
            const step = Math.floor(Math.max(0, currentTime.get()) / INSTRUMENTAL_SECONDS_PER_STEP);
            if (step !== instrumentalStepRef.current) {
                instrumentalStepRef.current = step;
                setInstrumentalStep(step);
            }
            raf = window.requestAnimationFrame(tick);
        };
        raf = window.requestAnimationFrame(tick);
        return () => window.cancelAnimationFrame(raf);
    }, [isInstrumental, currentTime]);

    // 追踪当前锚定歌词索引（间奏时停在半格 +0.5，与 2D 版时计擒纵逻辑一致）
    const lastValidLineIndexRef = useRef(0);
    const hasObservedLineRef = useRef(false);
    if (currentLineIndex >= 0 && currentLineIndex < lines.length) {
        lastValidLineIndexRef.current = currentLineIndex;
        hasObservedLineRef.current = true;
    }

    const targetLineIndex = isInstrumental
        ? instrumentalStep
        : resolvePendoloFallbackAnchorIndex(
            lines,
            currentLineIndex,
            lastValidLineIndexRef.current,
            hasObservedLineRef.current,
            currentTime.get(),
        );

    // 歌词字牌光栅 LRU 缓存与 13 槽位独立 ShaderMaterial 池
    const cardCache = useMemo(() => new SpatialPendoloCardCache(), []);
    const slotMaterials = useMemo(
        () => SLOT_INDICES.map(() => createSpatialPendoloCardMaterial()),
        [],
    );

    useEffect(() => () => {
        cardCache.disposeAll();
        slotMaterials.forEach(m => m.dispose());
    }, [cardCache, slotMaterials]);

    const resolvedSubMode = useMemo(
        () => resolveSubtitleContentMode(subtitleContentMode, showSubtitleTranslation),
        [subtitleContentMode, showSubtitleTranslation],
    );

    const cardAlign = hubView ? 'center' : mirrored ? 'right' : 'left';

    // 纯音乐时的曲名虚拟行（用于在焦点轴末端展示悬浮曲名铭牌）
    const instrumentalTitleLine = useMemo<Line | null>(() => {
        if (!isInstrumental || !showText) return null;
        const title = songTitle?.trim();
        if (!title) return null;
        return {
            id: 'spatial-pendolo-instrumental-title',
            words: [],
            startTime: 0,
            endTime: 0,
            fullText: title,
            translation: songArtist ?? undefined,
        };
    }, [isInstrumental, showText, songTitle, songArtist]);

    // 预计算当前窗口 [-6..+6] 内可见句的光栅纹理与防重叠动态角间距
    const centerIndexInt = isInstrumental
        ? 0
        : Math.max(0, Math.min(lines.length - 1, Math.floor(targetLineIndex >= 0 ? targetLineIndex : 0)));

    const totalArcRad = (tuning.arcAngleDeg * Math.PI) / 180;
    const baseAngleStepRad = totalArcRad / 8;

    const preparedWindow = useMemo(() => {
        const emptyAngleMap = new Map<number, number>();
        if (!showText) {
            return { items: [], angleFromCenter: emptyAngleMap, centerRef: centerIndexInt };
        }
        if (isInstrumental) {
            if (!instrumentalTitleLine) {
                return { items: [], angleFromCenter: emptyAngleMap, centerRef: 0 };
            }
            const raster = cardCache.getOrCreate({
                line: instrumentalTitleLine,
                lineIndex: 0,
                theme,
                subtitleTheme,
                lyricsFontScale,
                subtitleFontScale,
                subtitleMode: 'translation',
                hideSubtitle: false,
                maxLogicalWidthPx: MAX_LOGICAL_TEXT_W_PX,
                align: cardAlign,
                isChorus: false,
            });
            emptyAngleMap.set(0, 0);
            return {
                items: [{
                    slotIdx: SLOT_WINDOW_RADIUS,
                    lineIndex: 0,
                    line: instrumentalTitleLine,
                    raster,
                    angleFromCenterRad: 0,
                    isActive: true,
                }],
                angleFromCenter: emptyAngleMap,
                centerRef: 0,
            };
        }

        const windowEntries: Array<{
            slotIdx: number;
            lineIndex: number;
            line: Line;
            raster: SpatialPendoloCardRaster;
        }> = [];

        SLOT_INDICES.forEach((relOffset, slotIdx) => {
            const idx = centerIndexInt + relOffset;
            if (idx < 0 || idx >= lines.length) return;
            const line = lines[idx];
            if (!line) return;
            const raster = cardCache.getOrCreate({
                line,
                lineIndex: idx,
                theme,
                subtitleTheme,
                lyricsFontScale,
                subtitleFontScale,
                subtitleMode: resolvedSubMode,
                hideSubtitle: hideTranslationSubtitle,
                maxLogicalWidthPx: MAX_LOGICAL_TEXT_W_PX,
                align: cardAlign,
                isChorus: Boolean(line.isChorus),
            });
            windowEntries.push({ slotIdx, lineIndex: idx, line, raster });
        });

        // 按每张字牌的真实三维世界高度自适应撑开角间距，杜绝多行长句与双语翻译上下重叠
        const heightByLine = new Map<number, number>();
        for (const entry of windowEntries) {
            heightByLine.set(
                entry.lineIndex,
                entry.raster.logicalHeightPx * PX_TO_METER * tuning.activeScale,
            );
        }

        const angleFromCenter = new Map<number, number>();
        angleFromCenter.set(centerIndexInt, 0);
        for (let idx = centerIndexInt + 1; idx <= centerIndexInt + SLOT_WINDOW_RADIUS + 1; idx += 1) {
            const prevH = heightByLine.get(idx - 1);
            const currH = heightByLine.get(idx);
            const step = prevH !== undefined && currH !== undefined
                ? Math.max(baseAngleStepRad, (prevH + currH + 0.048) / (2 * lyricRingRadiusM))
                : baseAngleStepRad;
            angleFromCenter.set(idx, (angleFromCenter.get(idx - 1) ?? 0) + step);
        }
        for (let idx = centerIndexInt - 1; idx >= centerIndexInt - SLOT_WINDOW_RADIUS - 1; idx -= 1) {
            const nextH = heightByLine.get(idx + 1);
            const currH = heightByLine.get(idx);
            const step = nextH !== undefined && currH !== undefined
                ? Math.max(baseAngleStepRad, (nextH + currH + 0.048) / (2 * lyricRingRadiusM))
                : baseAngleStepRad;
            angleFromCenter.set(idx, (angleFromCenter.get(idx + 1) ?? 0) - step);
        }

        const activeExact = Number.isInteger(targetLineIndex) ? targetLineIndex : -1;

        return {
            items: windowEntries.map(entry => ({
                ...entry,
                angleFromCenterRad:
                    angleFromCenter.get(entry.lineIndex)
                    ?? (entry.lineIndex - centerIndexInt) * baseAngleStepRad,
                isActive: entry.lineIndex === activeExact,
            })),
            angleFromCenter,
            centerRef: centerIndexInt,
        };
    }, [
        showText,
        isInstrumental,
        instrumentalTitleLine,
        centerIndexInt,
        lines,
        cardCache,
        theme,
        subtitleTheme,
        lyricsFontScale,
        subtitleFontScale,
        resolvedSubMode,
        hideTranslationSubtitle,
        cardAlign,
        tuning.activeScale,
        lyricRingRadiusM,
        baseAngleStepRad,
        targetLineIndex,
    ]);

    // ------------------------------------------------------------------------
    // Three.js 场景节点引用（useFrame 90Hz 直接写入矩阵与材质 Uniform，零 React 渲染开销）
    // ------------------------------------------------------------------------
    const rootAssemblyRef = useRef<THREE.Group>(null);
    const dialMirrorGroupRef = useRef<THREE.Group>(null);

    // 分层深度组引用（支持仿真鼓面 3D 轴向 Z 呼吸扩张）
    const layerL0CelestialRef = useRef<THREE.Group>(null);
    const armillaryARef = useRef<THREE.Mesh>(null);
    const armillaryBRef = useRef<THREE.Mesh>(null);
    const layerL1MainEscRef = useRef<THREE.Mesh>(null);
    const layerL2ChapterRef = useRef<THREE.Mesh>(null);
    const layerL3TrainRef = useRef<THREE.Group>(null);
    const layerL4UpperTrainRef = useRef<THREE.Group>(null);
    const layerL5HandsRef = useRef<THREE.Group>(null);

    // 独立旋转齿轮轴引用
    const centralSunRef = useRef<THREE.Mesh>(null);
    const leftGreatRef = useRef<THREE.Mesh>(null);
    const leftPinionRef = useRef<THREE.Mesh>(null);
    const upperLeftRef = useRef<THREE.Mesh>(null);
    const lowerLeftRef = useRef<THREE.Mesh>(null);
    const rightPlanetRef = useRef<THREE.Mesh>(null);

    const starBalanceWheelRef = useRef<THREE.Mesh>(null);
    const hairspringRef = useRef<THREE.Mesh>(null);
    const starEmblemRef = useRef<THREE.Mesh>(null);
    const transHoledRef = useRef<THREE.Mesh>(null);
    const idlerRef = useRef<THREE.Mesh>(null);
    const secondWheelRef = useRef<THREE.Mesh>(null);
    const secondSpokeRef = useRef<THREE.Mesh>(null);

    // 三根天文长指针与本轮引用
    const lancetGroupRef = useRef<THREE.Group>(null);
    const epicycleMeshRef = useRef<THREE.Mesh>(null);
    const alidadeGroupRef = useRef<THREE.Group>(null);

    // 背景星云、冲击波环与副歌字牌光晕引用
    const nebulaMatRef = useRef<THREE.MeshBasicMaterial>(null);
    const shockRingMeshRef = useRef<THREE.Mesh>(null);
    const shockRingMatRef = useRef<THREE.MeshBasicMaterial>(null);
    const chorusHaloMeshRef = useRef<THREE.Mesh>(null);
    const chorusHaloMatRef = useRef<THREE.MeshBasicMaterial>(null);

    // 13 槽位 3D 字牌组引用
    const slotGroupRefs = useRef<Array<THREE.Group | null>>(SLOT_INDICES.map(() => null));
    const slotMeshRefs = useRef<Array<THREE.Mesh | null>>(SLOT_INDICES.map(() => null));

    // 擒纵弹簧与机芯运动状态
    const springStateRef = useRef({
        pos: targetLineIndex,
        vel: 0,
        initialized: false,
    });
    const clockMotionRef = useRef(createPendoloClockworkMotionState());
    const drumCursorRef = useRef<DrumReadCursor>({ key: null, time: null, next: 0, list: null });
    const drumFxRef = useRef({
        axialPulse: 0,
        shockProgress: 1,
        shockStrength: 0,
        jewelFlare: 0,
        dialGlow: 0,
        tiltImpulseX: 0,
        tiltImpulseY: 0,
        tiltVelX: 0,
        tiltVelY: 0,
        swellAmp: 0,
        swellPhase: 0,
        shakeAmp: 0,
        shakePhase: 0,
        shakeDirX: 1,
        shakeDirY: 0,
        chorusEnv: 0,
        chorusTarget: 0,
        chorusScale: 1,
    });
    const dialCenterXCurrentRef = useRef<number | null>(null);
    const breathClockRef = useRef(0);

    // 同步插槽贴图与静态 Uniform
    const unsungColorObj = useMemo(() => new THREE.Color(primaryColor), [primaryColor]);
    const accentColorObj = useMemo(() => new THREE.Color(accentColor), [accentColor]);

    const slotAssignmentByIdx = useMemo(() => {
        const map = new Map<number, (typeof preparedWindow.items)[number]>();
        for (const item of preparedWindow.items) {
            map.set(item.slotIdx, item);
        }
        return map;
    }, [preparedWindow]);

    useFrame((_state, rawDelta) => {
        const dt = Math.min(Math.max(rawDelta, 1 / 240), 0.05);
        const nowSec = currentTime.get();
        if (!paused) {
            breathClockRef.current += dt;
        }

        // 90Hz 实时从播放时钟解析目标锚点行索引，消除跨帧 prop 滞后与句间半格停顿
        const liveTargetLineIndex = isInstrumental
            ? instrumentalStepRef.current
            : resolvePendoloFallbackAnchorIndex(
                lines,
                currentLineIndex,
                lastValidLineIndexRef.current,
                hasObservedLineRef.current,
                nowSec,
            );

        // 1. 擒纵棘轮二阶欠阻尼弹簧物理步进（切句瞬间清脆跳齿并带微回弹落锁）
        const sp = springStateRef.current;
        if (!sp.initialized || Math.abs(liveTargetLineIndex - sp.pos) > 12) {
            sp.pos = liveTargetLineIndex;
            sp.vel = 0;
            sp.initialized = true;
        } else {
            const snappiness = tuning.tickSnappiness;
            const stiffness = 180 * snappiness * motionProfile.escapementSpringMultiplier;
            const damping = (18 + 4 / Math.max(0.5, snappiness)) * motionProfile.escapementDampingMultiplier;
            const mass = 0.8;
            // 二阶半隐式积分（两步子步确保高刚度在 60/72/90Hz 下绝对稳定）
            const subDt = dt * 0.5;
            for (let s = 0; s < 2; s += 1) {
                const force = (liveTargetLineIndex - sp.pos) * stiffness - sp.vel * damping;
                sp.vel += (force / mass) * subDt;
                sp.pos += sp.vel * subDt;
            }
        }

        const escapementAngle = sp.pos * baseAngleStepRad;
        // 沿自适应行高角度表分段线性插值弹簧中心角，切句重排窗口时零角度跳变
        const evalWindowAngleAt = (linePos: number): number => {
            if (isInstrumental) return 0;
            const { angleFromCenter, centerRef } = preparedWindow;
            const i0 = Math.floor(linePos);
            const frac = linePos - i0;
            const a0 = angleFromCenter.get(i0) ?? (i0 - centerRef) * baseAngleStepRad;
            const a1 = angleFromCenter.get(i0 + 1) ?? (i0 + 1 - centerRef) * baseAngleStepRad;
            return a0 + (a1 - a0) * frac;
        };
        const springCenterAngleRad = evalWindowAngleAt(sp.pos);

        // 2. 摆轮游丝低音调制与秒针齿轮 1Hz 机械跳秒仿真
        const rawBass = audioBands?.bass ? audioBands.bass.get() : 0.16;
        const rawAudioPower = audioPower ? audioPower.get() : 0;
        const safePower = Number.isFinite(rawAudioPower) ? Math.min(1.5, Math.max(0, rawAudioPower)) : 0;

        const mech = stepPendoloClockworkMotion(
            clockMotionRef.current,
            dt,
            rawBass,
            paused,
            motionProfile,
            null,
        );

        // 3. 智能动感模式「仿真鼓面」三维空间脉冲（底鼓轴向 Z 扩张 + 空间光环，军鼓宝石闪光 + 陀螺微倾，镲片章环点亮）
        const fx = drumFxRef.current;
        const smartOn = smartBeatActive(useVisualizerSettingsStore.getState().smartBeat);
        const drumStrength = smartOn ? getBeatEffectStrength(BEAT_EFFECT_IDS.pendoloDrumhead) : 0;
        if (drumStrength > 0 && !paused) {
            const heard = getBeatFxHeard();
            const known = getDrumHits(heard.key);
            const hits = known && (known.until === undefined || heard.time === null || heard.time < known.until)
                ? known
                : null;
            if (hits && heard.time !== null) {
                const cur = drumCursorRef.current;
                const isSeek = cur.key !== heard.key
                    || cur.time === null
                    || heard.time < cur.time
                    || heard.time - cur.time > DRUM_MAX_SEEK_GAP_SEC;
                if (isSeek) {
                    let next = 0;
                    while (next < hits.times.length && hits.times[next] <= heard.time) next += 1;
                    cur.key = heard.key;
                    cur.time = heard.time;
                    cur.next = next;
                    cur.list = hits;
                } else {
                    if (cur.list !== hits) {
                        let next = 0;
                        while (next < hits.times.length && hits.times[next] <= (cur.time ?? heard.time)) next += 1;
                        cur.next = next;
                        cur.list = hits;
                    }
                    let kick = 0;
                    let snare = 0;
                    let hat = 0;
                    while (cur.next < hits.times.length && hits.times[cur.next] <= heard.time) {
                        const str = hits.strengths[cur.next];
                        const kind = hits.kinds[cur.next];
                        if (kind === DRUM_KICK) kick = Math.max(kick, str);
                        else if (kind === DRUM_SNARE) snare = Math.max(snare, str);
                        else if (kind === DRUM_HAT) hat = Math.max(hat, str);
                        cur.next += 1;
                    }
                    cur.time = heard.time;

                    const mainHit = Math.max(kick, snare);
                    if (mainHit > 0) {
                        const punch = resolvePendoloWavePunch(mainHit, drumStrength);
                        fx.jewelFlare = Math.max(fx.jewelFlare, punch);
                        fx.dialGlow = Math.max(fx.dialGlow, punch * 0.85);
                    }
                    if (kick > 0) {
                        const scaledKick = kick * drumStrength;
                        fx.axialPulse = Math.max(fx.axialPulse, Math.min(1.2, scaledKick));
                        // 整体呼吸膨胀（2D 为 3.5%，VR 降为约 1.6%）
                        if (scaledKick * 0.016 > fx.swellAmp) fx.swellPhase = 0;
                        fx.swellAmp = Math.max(fx.swellAmp, Math.min(1.2, scaledKick) * 0.016);
                        // 重底鼓：整体阻尼微位移抖动（≤1.2cm，短促）
                        if (kick >= 0.6) {
                            const shakeIn = Math.min(1, scaledKick);
                            if (shakeIn > fx.shakeAmp) {
                                const sa = nowSec * 53.1;
                                fx.shakeDirX = Math.cos(sa);
                                fx.shakeDirY = Math.sin(sa) * 0.6;
                                fx.shakePhase = 0;
                                fx.shakeAmp = shakeIn;
                            }
                        }
                        if (kick >= 0.35) {
                            fx.shockProgress = 0;
                            fx.shockStrength = Math.min(1, scaledKick);
                        }
                    }
                    if (snare >= 0.38 && snare > kick) {
                        const ang = (nowSec * 37.7) % TAU;
                        const imp = Math.min(0.036, snare * drumStrength * 0.032);
                        fx.tiltVelX += Math.sin(ang) * imp * 14;
                        fx.tiltVelY += Math.cos(ang) * imp * 14;
                    }
                    if (hat > 0) {
                        fx.dialGlow = Math.max(fx.dialGlow, Math.min(1, hat * drumStrength * 0.72));
                    }
                }
            }
        }

        // 衰减与陀螺弹簧恢复
        fx.axialPulse *= Math.exp(-dt * 9.5);
        fx.swellAmp *= Math.exp(-dt * 8.5);
        fx.swellPhase += dt * TAU * 6;
        fx.shakeAmp *= Math.exp(-dt * 15);
        fx.shakePhase += dt * TAU * 17;
        if (fx.swellAmp < 1e-4) fx.swellAmp = 0;
        if (fx.shakeAmp < 1e-3) fx.shakeAmp = 0;
        // 副歌进入/退出缓动（2D: 0.3–0.52s ease，从 0.96 缩放淡入）
        {
            const chorusRate = fx.chorusTarget > fx.chorusEnv ? 1 / 0.42 : 1 / 0.3;
            const stepE = dt * chorusRate;
            fx.chorusEnv = fx.chorusTarget > fx.chorusEnv
                ? Math.min(fx.chorusTarget, fx.chorusEnv + stepE)
                : Math.max(fx.chorusTarget, fx.chorusEnv - stepE);
            fx.chorusScale = fx.chorusEnv * fx.chorusEnv * (3 - 2 * fx.chorusEnv);
        }
        fx.chorusTarget = 0;
        fx.jewelFlare *= Math.exp(-dt * 11.0);
        fx.dialGlow *= Math.exp(-dt * 8.5);
        if (fx.shockProgress < 1) {
            fx.shockProgress = Math.min(1, fx.shockProgress + dt * 1.85);
        }
        const tiltStiff = 110;
        const tiltDamp = 13;
        fx.tiltVelX += (-fx.tiltImpulseX * tiltStiff - fx.tiltVelX * tiltDamp) * dt;
        fx.tiltVelY += (-fx.tiltImpulseY * tiltStiff - fx.tiltVelY * tiltDamp) * dt;
        fx.tiltImpulseX = THREE.MathUtils.clamp(fx.tiltImpulseX + fx.tiltVelX * dt, -0.042, 0.042);
        fx.tiltImpulseY = THREE.MathUtils.clamp(fx.tiltImpulseY + fx.tiltVelY * dt, -0.042, 0.042);

        // 4. 整座 3D 天文钟的空间坐标与立体姿态（无歌词时居中陈列，有歌词时与右/左弧形字牌黄金对称）
        const hasSideLyrics = showText && (!isInstrumental || Boolean(instrumentalTitleLine));
        const targetDialX = hasSideLyrics
            ? sideSign * (-0.54 + tuning.wheelCenterX * 1.08)
            : 0;
        if (dialCenterXCurrentRef.current === null) {
            dialCenterXCurrentRef.current = targetDialX;
        } else {
            dialCenterXCurrentRef.current = THREE.MathUtils.damp(
                dialCenterXCurrentRef.current,
                targetDialX,
                3.2,
                dt,
            );
        }
        const dialY = 0.27 + (0.5 - tuning.wheelCenterY) * 0.62;

        // 用户设定的倾斜角 + VR 空间自然雕塑透视角（正视即可清晰观赏 7 层悬空机芯纵深、立体挤压齿壁与贯通轴芯，零横滚保持绝对舒适）
        const userTiltRad = ((tuning.tiltDeg ?? 0) * Math.PI) / 180;
        const userAxisRad = ((tuning.tiltAxisDeg ?? 0) * Math.PI) / 180;
        const userPitch = hubView ? -0.78 : -Math.cos(userAxisRad) * userTiltRad * 0.55;
        const userYaw = hubView ? 0 : Math.sin(userAxisRad) * userTiltRad * 0.55;

        const allowAmbientFloat = theme.animationIntensity !== 'calm';
        const bc = breathClockRef.current;
        const breathPitch = allowAmbientFloat ? Math.sin(bc * 0.42) * 0.038 : 0;
        const breathYaw = allowAmbientFloat ? Math.cos(bc * 0.31) * 0.046 : 0;
        const naturalBasePitch = hubView ? 0 : -0.095;
        const naturalInwardYaw = hasSideLyrics && !hubView ? -sideSign * 0.045 : 0.14;

        if (rootAssemblyRef.current) {
            const floatY = allowAmbientFloat ? Math.sin(bc * 0.55) * 0.014 : 0;
            rootAssemblyRef.current.position.set(
                dialCenterXCurrentRef.current,
                dialY + floatY,
                STAGE_DISTANCE_Z + fx.axialPulse * 0.04,
            );
            if (fx.shakeAmp > 0) {
                const sh = fx.shakeAmp * Math.cos(fx.shakePhase) * 0.012;
                rootAssemblyRef.current.position.x += fx.shakeDirX * sh;
                rootAssemblyRef.current.position.y += fx.shakeDirY * sh;
            }
            const swell = fx.swellAmp * (0.65 + 0.35 * Math.cos(fx.swellPhase));
            rootAssemblyRef.current.scale.setScalar(1 + swell);
            rootAssemblyRef.current.rotation.set(
                naturalBasePitch + userPitch + breathPitch + fx.tiltImpulseX,
                naturalInwardYaw + userYaw + breathYaw + fx.tiltImpulseY,
                0,
                'YXZ',
            );
        }

        // 5. 驱动 7 层 Z 轴呼吸间距、三维浑天仪星环陀螺进动与 15+ 枚齿轮啮合旋转
        const zPulse = fx.axialPulse * 0.065;
        if (layerL0CelestialRef.current) {
            layerL0CelestialRef.current.position.z = -zPulse * 0.85;
            layerL0CelestialRef.current.rotation.z = mech.phase * 0.007 - escapementAngle * 0.10;
        }
        if (armillaryARef.current) {
            armillaryARef.current.rotation.set(
                0.32 + Math.sin(bc * 0.24) * 0.11,
                -0.24 + Math.cos(bc * 0.19) * 0.14,
                bc * 0.06 + escapementAngle * 0.18,
            );
        }
        if (armillaryBRef.current) {
            armillaryBRef.current.rotation.set(
                -0.28 + Math.cos(bc * 0.21) * 0.12,
                0.30 + Math.sin(bc * 0.17) * 0.13,
                -bc * 0.08 - escapementAngle * 0.22,
            );
        }
        if (layerL1MainEscRef.current) {
            layerL1MainEscRef.current.position.z = -zPulse * 0.45;
            layerL1MainEscRef.current.rotation.z = escapementAngle;
        }
        if (layerL2ChapterRef.current) {
            layerL2ChapterRef.current.position.z = -zPulse * 0.15;
        }
        if (layerL3TrainRef.current) {
            layerL3TrainRef.current.position.z = zPulse * 0.25;
        }
        if (layerL4UpperTrainRef.current) {
            layerL4UpperTrainRef.current.position.z = zPulse * 0.65;
        }
        if (layerL5HandsRef.current) {
            layerL5HandsRef.current.position.z = zPulse * 1.0;
        }

        // 各啮合齿轮角速度精确传动
        if (centralSunRef.current) {
            centralSunRef.current.rotation.z = -escapementAngle * 2.5;
        }
        if (leftGreatRef.current) {
            leftGreatRef.current.rotation.z = -escapementAngle * 0.56 - mech.phase * 0.042;
        }
        if (leftPinionRef.current) {
            leftPinionRef.current.rotation.z = escapementAngle * 1.12 + mech.phase * 0.084;
        }
        if (upperLeftRef.current) {
            upperLeftRef.current.rotation.z = escapementAngle * 0.94 + mech.phase * 0.071;
        }
        if (lowerLeftRef.current) {
            lowerLeftRef.current.rotation.z = escapementAngle * 0.85 + mech.phase * 0.064;
        }
        if (rightPlanetRef.current) {
            rightPlanetRef.current.rotation.z = escapementAngle * 1.8 - mech.phase * 0.048;
        }

        if (starBalanceWheelRef.current) {
            starBalanceWheelRef.current.rotation.z = mech.phase * 0.10;
        }
        if (hairspringRef.current) {
            hairspringRef.current.rotation.z = mech.bassOscillation * 0.65 + mech.phase * 0.032;
            const springScaleXY = 1 + mech.bass * 0.075;
            const springScaleZ = 1 + mech.bass * 0.34 + fx.axialPulse * 0.4;
            hairspringRef.current.scale.set(springScaleXY, springScaleXY, springScaleZ);
        }
        if (starEmblemRef.current) {
            starEmblemRef.current.rotation.z = -mech.bassOscillation * 0.32;
            const starPulse = 1 + mech.bass * 0.06 + fx.jewelFlare * 0.10;
            starEmblemRef.current.scale.setScalar(starPulse);
        }

        if (transHoledRef.current) {
            transHoledRef.current.rotation.z = -escapementAngle * 1.4 + mech.transBeatAngle;
        }
        if (idlerRef.current) {
            idlerRef.current.rotation.z = escapementAngle * 2.4 - mech.secondGearAngle * 0.45;
        }
        if (secondWheelRef.current) {
            secondWheelRef.current.rotation.z = -mech.secondGearAngle;
        }
        if (secondSpokeRef.current) {
            secondSpokeRef.current.rotation.z = mech.secondGearAngle;
        }

        // 三根天文长指针：柳叶刀长针（起始 ~11 点钟 122°，每 60s 顺时针巡天一圈）+ 自转虚线本轮 + 曲目总进度照准针
        const lancetAngle = 2.13 - nowSec * (TAU / 60);
        if (lancetGroupRef.current) {
            lancetGroupRef.current.rotation.z = lancetAngle;
        }
        if (epicycleMeshRef.current) {
            epicycleMeshRef.current.rotation.z = nowSec * 0.85 + mech.phase * 0.12;
        }
        const songRatio = duration > 0 ? THREE.MathUtils.clamp(nowSec / duration, 0, 1) : (nowSec % 180) / 180;
        if (alidadeGroupRef.current) {
            alidadeGroupRef.current.rotation.z = 4.19 - songRatio * TAU;
        }

        // 6. 辉光、宝石闪光与 3D 冲击波环透明度更新
        const baseLineGlow = tuning.enableLineGlow ? 0.26 + safePower * 0.12 : 0;
        glowOverlayMat.opacity = Math.min(0.85, baseLineGlow + fx.dialGlow * 0.52);
        jewelsFlareMat.opacity = Math.min(0.95, fx.jewelFlare * 0.88 + (tuning.enableLineGlow ? 0.14 : 0));

        if (nebulaMatRef.current) {
            nebulaMatRef.current.opacity = (tuning.showCenterGradient ?? true)
                ? 0.20 + safePower * 0.08 + fx.axialPulse * 0.12
                : 0;
        }
        if (shockRingMeshRef.current && shockRingMatRef.current) {
            const activeShock = fx.shockProgress < 0.999 && fx.shockStrength > 0.01;
            shockRingMeshRef.current.visible = activeShock;
            if (activeShock) {
                const s = (0.28 + fx.shockProgress * 1.45) * baseRadiusM * 2;
                shockRingMeshRef.current.scale.set(s, s, 1);
                shockRingMatRef.current.opacity = (1 - fx.shockProgress) * fx.shockStrength * 0.46;
            }
        }

        // 7. 更新 13 张 3D 弧形悬浮歌词字牌的空间姿态与 90Hz 逐字扫光 Uniform
        let focalChorusActive = false;
        let focalWorldX = 0;
        let focalWorldY = 0;
        let focalWorldZ = 0;
        let focalWorldW = 0.6;
        let focalWorldH = 0.2;
        let focalChorusOpacity = 0;

        for (let slotIdx = 0; slotIdx < SLOT_INDICES.length; slotIdx += 1) {
            const grp = slotGroupRefs.current[slotIdx];
            const mesh = slotMeshRefs.current[slotIdx];
            const mat = slotMaterials[slotIdx];
            if (!grp || !mesh || !mat) continue;

            const item = slotAssignmentByIdx.get(slotIdx);
            if (!item) {
                grp.visible = false;
                continue;
            }

            // 弹簧过渡角：直接按分段线性自适应角度差求得，重排窗口前后 100% 连续无顿挫
            const theta = isInstrumental ? item.angleFromCenterRad : (item.angleFromCenterRad - springCenterAngleRad);
            const absTheta = Math.abs(theta);
            if (absTheta >= VISIBLE_ARC_LIMIT_RAD) {
                grp.visible = false;
                continue;
            }

            const distLines = Math.abs(item.lineIndex - sp.pos);
            const cosDecay = Math.pow(Math.max(0, Math.cos(theta * 0.82)), 2.2);
            const distDecay = Math.max(0.14, 1 - distLines * 0.15);
            const edgeFade = Math.min(1, (VISIBLE_ARC_LIMIT_RAD - absTheta) / EDGE_FADE_ARC_RAD);
            const cardOpacity = THREE.MathUtils.clamp(cosDecay * distDecay * edgeFade, 0, 1);
            if (cardOpacity < 0.015) {
                grp.visible = false;
                continue;
            }

            grp.visible = true;
            const { raster, line } = item;
            const isActive = isInstrumental
                ? item.isActive
                : (Number.isInteger(liveTargetLineIndex) && item.lineIndex === liveTargetLineIndex);
            const cardScale = isActive
                ? tuning.activeScale
                : Math.max(0.72, 1 - distLines * 0.075);
            let chorusCardMul = 1;

            const chorusPres = resolvePendoloChorusPresentation(
                line.isChorus,
                isActive && !isInstrumental,
                motionProfile,
            );
            if (chorusPres.isActive) {
                fx.chorusTarget = 1;
                chorusCardMul = 1 + (chorusPres.haloScale - 1) * fx.chorusScale;
            }
            const worldW = raster.logicalWidthPx * PX_TO_METER * cardScale * chorusCardMul;
            const worldH = raster.logicalHeightPx * PX_TO_METER * cardScale * chorusCardMul;

            // 锚点沿 3D 擒纵外弧旋转，并在 Z 轴随圆弧向后弯曲，焦点句与春分焦点箭头同层并向前浮凸 +3.8cm
            const anchorX = sideSign * lyricRingRadiusM * Math.cos(theta);
            const anchorY = -lyricRingRadiusM * Math.sin(theta);
            const focalPopZ = isActive ? 0.038 * depthMul : Math.max(0, (1 - distLines) * 0.022 * depthMul);
            const arcDepthZ = 0.172 * depthMul - (1 - Math.cos(theta)) * 0.22 * depthMul + focalPopZ + zPulse * 1.1;

            grp.position.set(anchorX, anchorY, arcDepthZ);

            if (hubView) {
                // 轮心俯仰桌面视角下，歌词字牌立起面朝观察者
                grp.rotation.set(0.74, 0, 0, 'YXZ');
                mesh.position.set(0, worldH * 0.5, 0);
            } else {
                // 标准空间立体视角：随轮弧微扇形展开 0.35 倍角，同时沿 3D 圆柱面微内旋朝向观察者
                const fanRotZ = -sideSign * theta * 0.35;
                const cylYawY = -sideSign * (1 - Math.cos(theta)) * 0.18;
                grp.rotation.set(0, cylYawY, fanRotZ, 'YXZ');
                mesh.position.set(sideSign * (worldW * 0.5), 0, 0);
            }
            mesh.scale.set(worldW, worldH, 1);

            const u = mat.uniforms as SpatialPendoloCardMaterialUniforms;
            if (u.uMap.value !== raster.texture) {
                u.uMap.value = raster.texture;
            }
            u.uUnsungColor.value.copy(unsungColorObj);
            u.uAccentColor.value.copy(accentColorObj);
            u.uCardOpacity.value = cardOpacity;
            u.uIsFocal.value = isActive && !isInstrumental ? 1 : 0;
            u.uMainBottomNorm.value = raster.mainBottomNorm;
            u.uFeatherU.value = Math.min(0.045, Math.max(0.012, 12 / Math.max(120, raster.logicalWidthPx)));

            u.uChorusGlow.value = chorusPres.isActive ? chorusPres.glowMultiplier * fx.chorusScale * 0.8 : 0;
            u.uGlowTexel.value.set(3 / Math.max(64, raster.logicalWidthPx), 3 / Math.max(32, raster.logicalHeightPx));

            if (isActive && !isInstrumental) {
                const rows = raster.rows;
                const s0 = rows[0] ? computeRowSweepNormU(rows[0], raster.logicalWidthPx, nowSec, raster.lineEndTime) : 1;
                const s1 = rows[1] ? computeRowSweepNormU(rows[1], raster.logicalWidthPx, nowSec, raster.lineEndTime) : s0;
                const s2 = rows[2] ? computeRowSweepNormU(rows[2], raster.logicalWidthPx, nowSec, raster.lineEndTime) : s1;
                const s3 = rows[3] ? computeRowSweepNormU(rows[3], raster.logicalWidthPx, nowSec, raster.lineEndTime) : s2;
                u.uRowSweepU.value.set(s0, s1, s2, s3);
                u.uRowBotNorm.value.set(
                    rows[0]?.yBotNorm ?? 1,
                    rows[1]?.yBotNorm ?? 1,
                    rows[2]?.yBotNorm ?? 1,
                    rows[3]?.yBotNorm ?? 1,
                );

                if (chorusPres.isActive) {
                    focalChorusActive = true;
                    focalWorldX = anchorX + (hubView ? 0 : sideSign * worldW * 0.5);
                    focalWorldY = anchorY + (hubView ? worldH * 0.5 : 0);
                    focalWorldZ = arcDepthZ - 0.012;
                    const haloIn = 0.96 + 0.04 * fx.chorusScale;
                    focalWorldW = worldW * 1.32 * haloIn;
                    focalWorldH = worldH * 1.65 * haloIn;
                    focalChorusOpacity = chorusPres.haloOpacity * 0.42 * cardOpacity * fx.chorusScale;
                }
            }
        }

        if (chorusHaloMeshRef.current && chorusHaloMatRef.current) {
            chorusHaloMeshRef.current.visible = focalChorusActive;
            if (focalChorusActive) {
                chorusHaloMeshRef.current.position.set(focalWorldX, focalWorldY, focalWorldZ);
                chorusHaloMeshRef.current.scale.set(focalWorldW, focalWorldH, 1);
                chorusHaloMatRef.current.opacity = focalChorusOpacity;
            }
        }
    });

    const { anchors } = geomSet;
    const showGears = tuning.showGearDecor !== 'none';

    return (
        <group ref={rootAssemblyRef} position={[0, 0.22, STAGE_DISTANCE_Z]}>
            {/* L-Back: 中心柔和星云体积辉光底幕 */}
            <mesh position={[0, 0, -0.13 * depthMul]} raycast={() => null} renderOrder={1}>
                <planeGeometry args={[baseRadiusM * 3.1, baseRadiusM * 3.1]} />
                <meshBasicMaterial
                    ref={nebulaMatRef}
                    map={radialGlowTex}
                    color={accentColor}
                    transparent
                    opacity={0.22}
                    depthWrite={false}
                    blending={THREE.AdditiveBlending}
                    toneMapped={false}
                />
            </mesh>

            {/* 可选圆形表盘专辑封面浮雕圆盘 (showCoverOnWatchFace) */}
            {coverTexture && (
                <mesh position={[0, 0, -0.092 * depthMul]} raycast={() => null} renderOrder={2}>
                    <circleGeometry args={[baseRadiusM * 0.86, 72]} />
                    <meshBasicMaterial
                        map={coverTexture}
                        transparent
                        opacity={0.24}
                        depthWrite={false}
                        toneMapped={false}
                    />
                </mesh>
            )}

            {/* 仿真鼓面 3D 空间脉冲波环 */}
            <mesh
                ref={shockRingMeshRef}
                visible={false}
                position={[0, 0, 0.02 * depthMul]}
                raycast={() => null}
                renderOrder={3}
            >
                <planeGeometry args={[1, 1]} />
                <meshBasicMaterial
                    ref={shockRingMatRef}
                    map={shockRingTex}
                    color={accentColor}
                    transparent
                    opacity={0}
                    depthWrite={false}
                    blending={THREE.AdditiveBlending}
                    toneMapped={false}
                />
            </mesh>

            {/* 3D 星盘与多层机械机芯主体（镜像模式下整套机械对称翻转，封面与歌词独立保持正字向） */}
            {showGears && (
                <group ref={dialMirrorGroupRef} scale={[sideSign, 1, 1]}>
                    {/* Layer 0: 天球 60 刻度外环 + 三维陀螺进动浑天仪双星环 + 3D 星尘微粒 */}
                    <group ref={layerL0CelestialRef}>
                        <mesh
                            geometry={geomSet.celestialOuterGeom}
                            material={clockworkMat}
                            raycast={() => null}
                            renderOrder={4}
                        />
                        <mesh
                            ref={armillaryARef}
                            geometry={geomSet.armillaryRingAGeom}
                            material={clockworkMat}
                            raycast={() => null}
                            renderOrder={4}
                        />
                        <mesh
                            ref={armillaryBRef}
                            geometry={geomSet.armillaryRingBGeom}
                            material={clockworkMat}
                            raycast={() => null}
                            renderOrder={4}
                        />
                    </group>

                    {/* Layer 1: 主 36 齿 3D 挤压外框棘轮与 6 辐骨架 */}
                    <mesh
                        ref={layerL1MainEscRef}
                        geometry={geomSet.mainEscWheelGeom}
                        material={clockworkMat}
                        raycast={() => null}
                        renderOrder={5}
                    />

                    {/* Layer 2: 180 细刻度章环 + 12 浮凸矩形时标块 + 贯通机械立柱 */}
                    <mesh
                        ref={layerL2ChapterRef}
                        geometry={geomSet.chapterAndBaseGeom}
                        material={clockworkMat}
                        raycast={() => null}
                        renderOrder={6}
                    />
                    <mesh
                        geometry={geomSet.chapterAndBaseGeom}
                        material={glowOverlayMat}
                        raycast={() => null}
                        renderOrder={7}
                    />

                    {/* Layer 3: 中景左翼细齿复合传动轮系 & 中心 12 齿太阳轮 */}
                    <group ref={layerL3TrainRef}>
                        <mesh
                            ref={centralSunRef}
                            geometry={geomSet.centralSunGeom}
                            material={clockworkMat}
                            raycast={() => null}
                            renderOrder={8}
                        />
                        <mesh
                            ref={leftGreatRef}
                            position={[anchors.leftGreat.x, anchors.leftGreat.y, 0]}
                            geometry={geomSet.leftGreatWheelGeom}
                            material={clockworkMat}
                            raycast={() => null}
                            renderOrder={8}
                        />
                        <mesh
                            ref={leftPinionRef}
                            position={[anchors.leftGreat.x, anchors.leftGreat.y, 0]}
                            geometry={geomSet.leftCompoundPinionGeom}
                            material={clockworkMat}
                            raycast={() => null}
                            renderOrder={9}
                        />
                        <mesh
                            ref={upperLeftRef}
                            position={[anchors.upperLeft.x, anchors.upperLeft.y, 0]}
                            geometry={geomSet.upperLeftWheelGeom}
                            material={clockworkMat}
                            raycast={() => null}
                            renderOrder={9}
                        />
                        <mesh
                            ref={lowerLeftRef}
                            position={[anchors.lowerLeft.x, anchors.lowerLeft.y, 0]}
                            geometry={geomSet.lowerLeftWheelGeom}
                            material={clockworkMat}
                            raycast={() => null}
                            renderOrder={9}
                        />
                        <mesh
                            ref={rightPlanetRef}
                            position={[anchors.rightPlanet.x, anchors.rightPlanet.y, 0]}
                            geometry={geomSet.rightPlanetWheelGeom}
                            material={clockworkMat}
                            raycast={() => null}
                            renderOrder={7}
                        />
                    </group>

                    {/* Layer 4: 前景顶部五角星螺旋游丝摆轮 & 右下五孔传动与跳秒擒纵轮组 */}
                    <group ref={layerL4UpperTrainRef}>
                        <group position={[anchors.starBalance.x, anchors.starBalance.y, 0]}>
                            <mesh
                                ref={starBalanceWheelRef}
                                geometry={geomSet.starBalanceWheelGeom}
                                material={clockworkMat}
                                raycast={() => null}
                                renderOrder={10}
                            />
                            <mesh
                                ref={hairspringRef}
                                position={[0, 0, anchors.starBalance.z]}
                                geometry={geomSet.hairspring3DGeom}
                                material={clockworkMat}
                                raycast={() => null}
                                renderOrder={11}
                            />
                            <mesh
                                ref={starEmblemRef}
                                position={[0, 0, anchors.starBalance.z + 0.018 * Math.max(0.35, depthMul)]}
                                geometry={geomSet.starEmblem3DGeom}
                                material={clockworkMat}
                                raycast={() => null}
                                renderOrder={12}
                            />
                        </group>

                        <mesh
                            ref={transHoledRef}
                            position={[anchors.transHoled.x, anchors.transHoled.y, 0]}
                            geometry={geomSet.transHoledWheelGeom}
                            material={clockworkMat}
                            raycast={() => null}
                            renderOrder={10}
                        />
                        <mesh
                            ref={idlerRef}
                            position={[anchors.idlerGear.x, anchors.idlerGear.y, 0]}
                            geometry={geomSet.idlerWheelGeom}
                            material={clockworkMat}
                            raycast={() => null}
                            renderOrder={11}
                        />
                        <group position={[anchors.secondGear.x, anchors.secondGear.y, 0]}>
                            <mesh
                                ref={secondWheelRef}
                                geometry={geomSet.secondWheelGeom}
                                material={clockworkMat}
                                raycast={() => null}
                                renderOrder={11}
                            />
                            <mesh
                                ref={secondSpokeRef}
                                geometry={geomSet.secondSpokeGeom}
                                material={clockworkMat}
                                raycast={() => null}
                                renderOrder={12}
                            />
                        </group>
                    </group>

                    {/* Layer 5: 最前层天文三指针系统（春分月相焦点轴 + 带自转虚线本轮的柳叶刀秒针 + 曲目进度照准针） */}
                    <group ref={layerL5HandsRef}>
                        <mesh
                            geometry={geomSet.equinoxFocalAxisGeom}
                            material={clockworkMat}
                            raycast={() => null}
                            renderOrder={13}
                        />
                        <group ref={alidadeGroupRef}>
                            <mesh
                                geometry={geomSet.alidadeHandGeom}
                                material={clockworkMat}
                                raycast={() => null}
                                renderOrder={13}
                            />
                        </group>
                        <group ref={lancetGroupRef}>
                            <mesh
                                geometry={geomSet.lancetHandGeom}
                                material={clockworkMat}
                                raycast={() => null}
                                renderOrder={14}
                            />
                            <mesh
                                ref={epicycleMeshRef}
                                position={[baseRadiusM * 0.90, 0, 0]}
                                geometry={geomSet.epicycleOrbitGeom}
                                material={clockworkMat}
                                raycast={() => null}
                                renderOrder={15}
                            />
                        </group>
                        <mesh
                            geometry={geomSet.jewelsFlareGeom}
                            material={jewelsFlareMat}
                            raycast={() => null}
                            renderOrder={16}
                        />
                    </group>
                </group>
            )}

            {/* Layer 6: 副歌焦点句三维柔和背光晕 */}
            <mesh
                ref={chorusHaloMeshRef}
                visible={false}
                raycast={() => null}
                renderOrder={17}
            >
                <planeGeometry args={[1, 1]} />
                <meshBasicMaterial
                    ref={chorusHaloMatRef}
                    map={radialGlowTex}
                    color={accentColor}
                    transparent
                    opacity={0}
                    depthWrite={false}
                    blending={THREE.AdditiveBlending}
                    toneMapped={false}
                />
            </mesh>

            {/* Layer 6: 13 槽位三维弧形悬浮棘轮歌词字牌池 */}
            {SLOT_INDICES.map((relOffset, slotIdx) => (
                <group
                    key={`spatial-pendolo-slot-${relOffset}`}
                    ref={el => { slotGroupRefs.current[slotIdx] = el; }}
                    visible={false}
                >
                    <mesh
                        ref={el => { slotMeshRefs.current[slotIdx] = el; }}
                        material={slotMaterials[slotIdx]}
                        raycast={() => null}
                        renderOrder={18}
                    >
                        <planeGeometry args={[1, 1]} />
                    </mesh>
                </group>
            ))}
        </group>
    );
};
