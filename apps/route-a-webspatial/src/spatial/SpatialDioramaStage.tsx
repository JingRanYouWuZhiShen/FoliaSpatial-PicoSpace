import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { DEFAULT_DIORAMA_TUNING, type DioramaTuning, type Line, type Theme } from '../types';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import { isInterludeLine } from '../utils/lyrics/parserCore';
import DioramaScene from '../components/visualizer/diorama/DioramaScene';
import {
    DIORAMA_CAMERA_LIFT,
    DIORAMA_HERO_DISTANCE,
    DIORAMA_SAFE_FRAME_FRACTION,
    DIORAMA_DIST_AMP,
    DIORAMA_LIFT_AMP,
    DIORAMA_SNAP_DISTANCE,
    DIORAMA_SWAY_AMP,
    type DioramaVec,
    frameHalfWidth,
    getDioramaShot,
    getDioramaTextPlacement,
    getFrame,
    hashSeed,
    resolveDioramaMotionParams,
    resolveShotOffset,
} from '../components/visualizer/diorama/cameraPath';
import {
    activeSegment,
    appendSegment,
    createSequencerState,
    pruneSegments,
    resolveGlobal,
    updateActiveSegmentLines,
} from '../components/visualizer/diorama/dioramaSequencer';
import {
    bezierControl,
    pickTransitionOffset,
    TRANSITION_DURATION,
    transitionEase,
} from '../components/visualizer/diorama/dioramaTransition';
import { useVisualizerRuntime } from '../components/visualizer/runtime';
import { SpatialTextRasterCache } from './spatialLyricRaster';
import { SpatialSubtitleOverlay3D } from './SpatialSubtitleOverlay3D';
import { buildLineGraphemeTimeline, type GraphemeTiming } from '../utils/lyrics/graphemeTiming';
import { getLineRenderEndTime } from '../utils/lyrics/renderHints';
import { resolveLyricTextDirection } from '../utils/lyrics/textDirection';

// src/spatial/SpatialDioramaStage.tsx
// Folia 原生 3D 镜台 (Diorama) 的 WebXR 全景防眩晕空间化宿主：
// 绝不劫持头显相机姿态，改用水平锁平（零横滚/零俯仰倾斜）的世界反向运镜组 (World-Inverse Rig)，
// 让原版 3D 点云走廊、心象辉光逐字栅格与灵魂出窍漂移副本平滑流淌至用户正前方 3.2m 黄金视距。

const SPATIAL_SCALE = 0.62; // 5.2 * 0.62 = 3.22m 黄金无辐辏冲突阅读距离
const PRUNE_MARGIN_BEHIND = 4;
const LOOP_RESTART_MAX_INDEX = 1;
const INSTRUMENTAL_FRAMES = 96;
const INSTRUMENTAL_SECONDS_PER_FRAME = 5;
// VR comfort: idle drift is scaled down; shot/truck amplitudes are raised modestly (was 0.35 / 0.65).
const VR_DRIFT_COMFORT = 0.35;
const VR_SHOT_MOVE_SCALE = 0.55;
const VR_TRUCK_SCALE = 0.8;
// 轻微运镜 / 前瞻换句：句内缓慢推近 4%，下一句开始前 0.95s 镜头目标提前滑向下一句机位。
const VR_PUSH_IN_FRACTION = 0.04;
const VR_LINE_LEAD_SEC = 0.95;
// 长句不让人左右摇头：活动行世界宽度上限（场景单位；×0.62 ≈ 2.9m，3.2m 视距下约 ±25° 视角内）。
const VR_MAX_LINE_WIDTH_UNITS = 6.4;
// 仅当行宽超过舒适宽度的 1.8 倍才缩放；其余长句交给镜头横摇跟读。
const VR_LINE_SHRINK_FACTOR = 1.8;
// 连续路径跟随：位置 smoothDamp（带速度）、偏航限速、横摇（读头）参数。
const VR_POS_SMOOTH_SEC = 0.25;
const VR_POS_MAX_SPEED = 4; // 场景单位/s（×0.62 ≈ 2.5m/s 上限，防晕动）
const VR_YAW_SMOOTH_SEC = 0.4;
const VR_YAW_MAX_RATE = (12 * Math.PI) / 180; // rad/s
const VR_MIN_SEG_SEC = 0.2;
const VR_PAN_LOOKAHEAD_SEC = 0.35;
const VR_PAN_DEADZONE = 0.3; // 场景单位
const VR_PAN_SMOOTH_SEC = 0.3;
const VR_PAN_MAX_SPEED = 1.45; // 场景单位/s（≈0.9 m/s）
const VR_PAN_MAX_ACCEL = 3.2; // 场景单位/s²

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

const buildInstrumentalPhantomLines = (): Line[] => {
    const result: Line[] = [];
    for (let i = 0; i < INSTRUMENTAL_FRAMES; i += 1) {
        const block = Math.floor(i / 4);
        const isChorus = block % 3 === 2;
        result.push({
            words: [],
            startTime: i * INSTRUMENTAL_SECONDS_PER_FRAME,
            endTime: (i + 1) * INSTRUMENTAL_SECONDS_PER_FRAME,
            fullText: '',
            blockIndex: block,
            songPart: isChorus ? 'chorus' : 'verse',
            isChorus,
        });
    }
    return result;
};

const resolveWordProgress = (line: Line, timeline: GraphemeTiming[], now: number): number => {
    if (timeline.length === 0) return 0;
    const renderEndTime = getLineRenderEndTime(line);
    if (now >= renderEndTime) return 1;
    if (now <= line.startTime) return 0;
    let revealed = 0;
    for (let i = 0; i < timeline.length; i += 1) {
        const timing = timeline[i];
        if (now >= timing.endTime) {
            revealed = i + 1;
        } else if (now >= timing.startTime) {
            const span = Math.max(timing.endTime - timing.startTime, 0.001);
            revealed = i + clamp01((now - timing.startTime) / span);
            break;
        } else {
            break;
        }
    }
    return revealed / timeline.length;
};

const shortestAngleDelta = (fromRad: number, toRad: number): number => {
    let diff = (toRad - fromRad) % (Math.PI * 2);
    if (diff > Math.PI) diff -= Math.PI * 2;
    if (diff < -Math.PI) diff += Math.PI * 2;
    return diff;
};

interface SpatialDioramaStageProps {
    visualizerProps: VisualizerSharedProps;
}

const _scaledCam = new THREE.Vector3();
const _poseCur = { x: 0, y: 0, z: 0 };
const _yAxis = new THREE.Vector3(0, 1, 0);
const _anc = [
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
];
const _sd = { x: 0, v: 0 };

// Unity 风格 SmoothDamp（带 maxSpeed），结果写入模块级 _sd，无逐帧分配。
const damp1 = (cur: number, target: number, vel: number, smoothTime: number, maxSpeed: number, dt: number): void => {
    const st = Math.max(0.0001, smoothTime);
    const omega = 2 / st;
    const x = omega * dt;
    const ex = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const maxChange = maxSpeed * st;
    const change = Math.min(Math.max(cur - target, -maxChange), maxChange);
    const tgt = cur - change;
    const temp = (vel + omega * change) * dt;
    let nv = (vel - omega * temp) * ex;
    let out = tgt + (change + temp) * ex;
    if ((target - cur > 0) === (out > target)) {
        out = target;
        nv = 0;
    }
    _sd.x = out;
    _sd.v = nv;
};

const deadZone = (x: number, d: number): number => (x > d ? x - d : x < -d ? x + d : 0);

interface RingItem {
    res: NonNullable<ReturnType<typeof resolveGlobal>>;
    kind: ReturnType<typeof getDioramaShot>;
    place: ReturnType<typeof getDioramaTextPlacement>;
    yaw: number;
    t: number;
    rtl: boolean;
}

interface VrFlightState {
    flying: boolean;
    pending: boolean;
    epoch: number;
    t: number;
    fromX: number;
    fromY: number;
    fromZ: number;
    // control point = live midpoint + this fixed bow offset (keeps the arc tracking a moving target)
    bowX: number;
    bowY: number;
    bowZ: number;
    fromYaw: number;
    yawDelta: number;
}

export const SpatialDioramaStage: React.FC<SpatialDioramaStageProps> = ({
    visualizerProps,
}) => {
    const {
        currentTime,
        currentLineIndex,
        lines,
        theme,
        audioPower,
        audioBands,
        showText = true,
        lyricsFontScale = 1,
        seed,
        dioramaTuning,
        subtitleTheme,
        subtitleFontScale = 1,
        subtitleOverlayOpacity,
        subtitleOverlayBackground,
        subtitleUpcomingLyricsBlur,
        hideTranslationSubtitle = false,
        subtitleOverlayLayout,
    } = visualizerProps;

    const worldRigRef = useRef<THREE.Group>(null);
    const flightRef = useRef<VrFlightState>({
        flying: false, pending: false, epoch: 0, t: 0,
        fromX: 0, fromY: 0, fromZ: 0, bowX: 0, bowY: 0, bowZ: 0, fromYaw: 0, yawDelta: 0,
    });
    const driftPhaseRef = useRef<{ seed: string | number | undefined; ph: number }>({ seed: undefined, ph: 0 });
    const rasterCache = useMemo(() => new SpatialTextRasterCache(60), []);
    useEffect(() => () => rasterCache.disposeAll(), [rasterCache]);
    const { activeLine: subtitleActiveLine, recentCompletedLine, nextLines } = useVisualizerRuntime({
        currentTime,
        currentLineIndex,
        lines,
        getLineEndTime: getLineRenderEndTime,
    });
    const activeLineWidthRef = useRef(0);

    const tuning: DioramaTuning = dioramaTuning ?? DEFAULT_DIORAMA_TUNING;
    const motionParams = useMemo(
        () => resolveDioramaMotionParams(
            tuning,
            theme.animationIntensity as Theme['animationIntensity'],
        ),
        [tuning, theme.animationIntensity],
    );

    const isInstrumental = lines.length === 0;
    const phantomLines = useMemo(() => buildInstrumentalPhantomLines(), [seed]);
    const effectiveLines = isInstrumental ? phantomLines : lines;

    const instrumentalIndexRef = useRef(0);
    const [instrumentalIndex, setInstrumentalIndex] = useState(0);
    useEffect(() => {
        if (!isInstrumental) return undefined;
        instrumentalIndexRef.current = 0;
        setInstrumentalIndex(0);
        let raf = 0;
        const tick = () => {
            const t = currentTime.get();
            const idx = Math.min(
                Math.max(Math.floor(t / INSTRUMENTAL_SECONDS_PER_FRAME), 0),
                INSTRUMENTAL_FRAMES - 1,
            );
            if (idx !== instrumentalIndexRef.current) {
                instrumentalIndexRef.current = idx;
                setInstrumentalIndex(idx);
            }
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [isInstrumental, seed, currentTime]);

    const onInterlude = !isInstrumental
        && currentLineIndex >= 0
        && Boolean(lines[currentLineIndex])
        && isInterludeLine(lines[currentLineIndex]);
    const effectiveLineIndex = isInstrumental ? instrumentalIndex : onInterlude ? -1 : currentLineIndex;

    const seqRef = useRef(createSequencerState());
    const lastLocalIndexRef = useRef(0);
    const lastObservedTimeRef = useRef(0);
    const lastActiveKeyRef = useRef<string | null>(null);
    const transitionEpochRef = useRef(0);
    const [transitionOutgoing, setTransitionOutgoing] = useState<number | null>(null);

    const seq = seqRef.current;
    const outgoingSeg = activeSegment(seq);
    const outgoingLocal = outgoingSeg
        ? Math.min(Math.max(lastLocalIndexRef.current, 0), outgoingSeg.span - 1)
        : 0;
    const outgoingGlobal = outgoingSeg ? outgoingSeg.globalStart + outgoingLocal : 0;

    const effectiveSeed = seed ?? 'spatial-diorama';
    const isNewSong = !outgoingSeg || outgoingSeg.seed !== effectiveSeed;
    const lyricsChanged = !isNewSong && Boolean(outgoingSeg) && outgoingSeg.lines !== effectiveLines;
    const nowSec = currentTime.get();
    const rewoundToStart = !isNewSong
        && Boolean(outgoingSeg)
        && nowSec < 0.8
        && lastObservedTimeRef.current > 1.5
        && lastLocalIndexRef.current > 0;
    lastObservedTimeRef.current = nowSec;
    const isLoopRestart = Boolean(outgoingSeg)
        && !isNewSong
        && (
            rewoundToStart
            || (
                effectiveLineIndex >= 0
                && effectiveLineIndex <= LOOP_RESTART_MAX_INDEX
                && lastLocalIndexRef.current > effectiveLineIndex
            )
        );

    if (isNewSong) {
        let placementOrigin: DioramaVec = { x: 0, y: 0, z: 0 };
        if (outgoingSeg) {
            const anchor = getFrame(outgoingSeg.frames, outgoingLocal).position;
            const off = pickTransitionOffset(effectiveSeed, transitionEpochRef.current + 1);
            placementOrigin = { x: anchor.x + off.x, y: anchor.y + off.y, z: anchor.z + off.z };
        }
        appendSegment(seq, { seed: effectiveSeed, lines: effectiveLines, round: 0, placementOrigin });
    } else if (lyricsChanged) {
        updateActiveSegmentLines(seq, effectiveLines);
    }

    const activeSeg = activeSegment(seq)!;
    const keyChanged = activeSeg.key !== lastActiveKeyRef.current;
    const hadPrevious = lastActiveKeyRef.current !== null;
    if (keyChanged) {
        lastActiveKeyRef.current = activeSeg.key;
        lastLocalIndexRef.current = 0;
    }
    if (isLoopRestart) {
        lastLocalIndexRef.current = 0;
    }
    // A genuinely new song flies (loop restart / seek keep the snap).
    if (keyChanged && hadPrevious && isNewSong) {
        flightRef.current.pending = true;
        flightRef.current.epoch += 1;
    }

    const startingTransition = (keyChanged && hadPrevious) || isLoopRestart;
    if (startingTransition) {
        transitionEpochRef.current += 1;
        setTransitionOutgoing(outgoingGlobal);
    }
    if (effectiveLineIndex >= 0) {
        lastLocalIndexRef.current = effectiveLineIndex;
    }

    const rawLocalIndex = effectiveLineIndex >= 0 ? effectiveLineIndex : lastLocalIndexRef.current;
    const localPositionIndex = Math.min(Math.max(rawLocalIndex, 0), Math.max(activeSeg.span - 1, 0));
    const globalIndex = activeSeg.globalStart + localPositionIndex;

    const activeOutgoing = startingTransition ? outgoingGlobal : transitionOutgoing;
    const pruneFrom = activeOutgoing != null ? Math.min(globalIndex, activeOutgoing) : globalIndex;
    pruneSegments(seq, pruneFrom - PRUNE_MARGIN_BEHIND);

    useEffect(() => {
        if (transitionOutgoing == null) return undefined;
        const id = window.setTimeout(() => setTransitionOutgoing(null), TRANSITION_DURATION * 1000);
        return () => window.clearTimeout(id);
    }, [transitionOutgoing]);

    // 反向世界运镜平滑状态（双级低阻尼 THREE.MathUtils.damp，90Hz/120Hz 帧率无关，彻底消除切句急停急起）
    const virtPosRef = useRef(new THREE.Vector3(0, 0.6, 5.2));
    const virtVelRef = useRef(new THREE.Vector3(0, 0, 0));
    const virtYawRef = useRef(0);
    const yawVelRef = useRef(0);
    const panRef = useRef({ lat: 0, vel: 0 });
    const virtInitRef = useRef(false);

    const resolved = useMemo(() => resolveGlobal(seq, globalIndex), [seq, globalIndex]);
    const activeLine = resolved?.line ?? null;
    const timeline = useMemo(() => (activeLine ? buildLineGraphemeTimeline(activeLine) : []), [activeLine]);
    const rtl = useMemo(
        () => (activeLine ? resolveLyricTextDirection(activeLine.fullText) === 'rtl' : false),
        [activeLine],
    );
    // 路径锚点环：[上一句, 当前句, 下一句, 下下句]（同一段内，缺失为 null）。
    const ring = useMemo(() => {
        const out: (RingItem | null)[] = [null, null, null, null];
        for (let k = -1; k <= 2; k += 1) {
            const r = k === 0 ? resolved : resolveGlobal(seq, globalIndex + k);
            if (!r || !r.line || !resolved || r.segment !== resolved.segment) continue;
            const f = r.frame.forward;
            out[k + 1] = {
                res: r,
                kind: getDioramaShot(r.localIndex, r.segment.lines, r.segment.seed, motionParams.subMode),
                place: getDioramaTextPlacement(r.localIndex, r.segment.seed, motionParams.weaveScale),
                yaw: Math.atan2(-f.x, -f.z),
                t: r.line.startTime,
                rtl: resolveLyricTextDirection(r.line.fullText) === 'rtl',
            };
        }
        return out;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [seq, globalIndex, resolved, activeSeg.lines, motionParams.subMode, motionParams.weaveScale]);

    useFrame((_state, rawDelta) => {
        const rig = worldRigRef.current;
        if (!rig || !resolved) return;

        const dt = Math.min(Math.max(rawDelta, 1 / 240), 0.05);
        const now = currentTime.get();
        const wordProgress = activeLine ? resolveWordProgress(activeLine, timeline, now) : 0;
        let progress = activeLine ? 1 : 0;
        if (activeLine) {
            const renderEndTime = getLineRenderEndTime(activeLine);
            const span = renderEndTime - activeLine.startTime;
            progress = span > 0 ? clamp01((now - activeLine.startTime) / span) : now >= activeLine.startTime ? 1 : 0;
        }

        const isCalm = theme.animationIntensity === 'calm';

        // Idle drift (resolveCameraDrift formula inlined: zero allocations), comfort-scaled, off in calm.
        const dseed = resolved.segment.seed;
        const dp = driftPhaseRef.current;
        if (dp.seed !== dseed) {
            dp.seed = dseed;
            dp.ph = hashSeed(dseed) * 0.017;
        }
        const ph = dp.ph;
        const driftAmt = isCalm ? 0 : motionParams.driftScale * VR_DRIFT_COMFORT;
        const driftRight = (Math.sin(now * 0.11 + ph) * 0.6 + Math.sin(now * 0.047 + ph * 1.7) * 0.4) * DIORAMA_SWAY_AMP * driftAmt;
        const driftUp = Math.sin(now * 0.09 + ph * 0.7) * DIORAMA_SWAY_AMP * 0.5 * driftAmt
            + (Math.sin(now * 0.13 + ph * 1.3) * 0.6 + Math.sin(now * 0.061 + ph * 2.1) * 0.4) * DIORAMA_LIFT_AMP * driftAmt;
        const driftBack = Math.sin(now * 0.05 + ph * 1.1) * DIORAMA_DIST_AMP * driftAmt;

        const composePose = (
            res: NonNullable<typeof resolved>,
            kind: ReturnType<typeof getDioramaShot>,
            place: ReturnType<typeof getDioramaTextPlacement>,
            prog: number,
            wProg: number,
            truckR: number,
            st: number,
            out: { x: number; y: number; z: number },
        ) => {
            const fr = res.frame;
            const Rr = fr.right;
            const Ur = fr.up;
            const Fr = fr.forward;
            const hR = place.offsetR + truckR;
            const hU = place.offsetU;
            const bx = fr.position.x + Rr.x * hR + Ur.x * hU;
            const by = fr.position.y + Rr.y * hR + Ur.y * hU;
            const bz = fr.position.z + Rr.z * hR + Ur.z * hU;
            const sh = !isCalm
                ? resolveShotOffset(kind, {
                    progress: prog,
                    wordProgress: wProg,
                    hero: DIORAMA_HERO_DISTANCE,
                    lift: DIORAMA_CAMERA_LIFT * 0.45,
                    seed: res.segment.seed,
                    lineIndex: res.localIndex,
                    // 在 XR 空间压低侧摆幅度，保留深空纵深流淌感，杜绝前庭眩晕
                    moveScale: motionParams.moveScale * st * VR_SHOT_MOVE_SCALE,
                })
                : { right: 0, up: DIORAMA_CAMERA_LIFT * 0.25, back: DIORAMA_HERO_DISTANCE };
            // 轻微运镜：整句唱段内缓慢推近（句末最多推近约 4%），换句时由前瞻混合平滑拉回，没有停顿。
            const pushIn = isCalm ? 0 : DIORAMA_HERO_DISTANCE * VR_PUSH_IN_FRACTION * (prog * prog * (3 - 2 * prog)) * st;
            const oR = sh.right + driftRight * st;
            const oU = sh.up + driftUp * st;
            const oB = sh.back + driftBack * st - pushIn;
            out.x = bx + Rr.x * oR + Ur.x * oU - Fr.x * oB;
            out.y = by + Rr.y * oR + Ur.y * oU - Fr.y * oB;
            out.z = bz + Rr.z * oR + Ur.z * oU - Fr.z * oB;
        };

        // ── (A) 时间驱动的连续路径：按各句 startTime 对逐句锚点做三次 Hermite（Catmull-Rom 风格、
        // 非均匀时间切线）插值，精确在 startTime 抵达该句机位，速度跨句 C1 连续，不停顿。 ──
        const c1 = ring[1] ?? { res: resolved, kind: 'hold' as ReturnType<typeof getDioramaShot>, place: getDioramaTextPlacement(resolved.localIndex, resolved.segment.seed, motionParams.weaveScale), yaw: 0, t: 0, rtl };
        const c0 = ring[0];
        const c2 = ring[2];
        const c3 = ring[3];
        composePose(c1.res, c1.kind, c1.place, 0, 0, 0, 1, _anc[1]);
        const P1 = _anc[1];
        let poseX = P1.x;
        let poseY = P1.y;
        let poseZ = P1.z;
        const F = resolved.frame.forward;
        let targetYaw = Math.atan2(-F.x, -F.z);
        let tNext = Infinity;
        if (c2) {
            composePose(c2.res, c2.kind, c2.place, 0, 0, 0, 1, _anc[2]);
            const P2 = _anc[2];
            const t1 = c1.t;
            tNext = Math.max(c2.t, t1 + VR_MIN_SEG_SEC);
            const h = tNext - t1;
            const u = clamp01((now - t1) / h);
            const u2 = u * u;
            const u3 = u2 * u;
            const h00 = 2 * u3 - 3 * u2 + 1;
            const h10 = (u3 - 2 * u2 + u) * h;
            const h01 = -2 * u3 + 3 * u2;
            const h11 = (u3 - u2) * h;
            // 端点切线（单位：场景单位/秒）：非均匀时间中心差分，缺邻居则退化为单边差分。
            const tPrev = c0 ? Math.min(c0.t, t1 - VR_MIN_SEG_SEC) : t1 - h;
            if (c0) composePose(c0.res, c0.kind, c0.place, 0, 0, 0, 1, _anc[0]);
            const P0 = c0 ? _anc[0] : P1;
            const dt01 = c0 ? Math.max(tNext - tPrev, VR_MIN_SEG_SEC) : h;
            const tAfter = c3 ? Math.max(c3.t, tNext + VR_MIN_SEG_SEC) : tNext + h;
            if (c3) composePose(c3.res, c3.kind, c3.place, 0, 0, 0, 1, _anc[3]);
            const P3 = c3 ? _anc[3] : P2;
            const dt12 = c3 ? Math.max(tAfter - t1, VR_MIN_SEG_SEC) : h;
            const m1x = c0 ? (P2.x - P0.x) / dt01 : (P2.x - P1.x) / h;
            const m1y = c0 ? (P2.y - P0.y) / dt01 : (P2.y - P1.y) / h;
            const m1z = c0 ? (P2.z - P0.z) / dt01 : (P2.z - P1.z) / h;
            const m2x = c3 ? (P3.x - P1.x) / dt12 : (P2.x - P1.x) / h;
            const m2y = c3 ? (P3.y - P1.y) / dt12 : (P2.y - P1.y) / h;
            const m2z = c3 ? (P3.z - P1.z) / dt12 : (P2.z - P1.z) / h;
            poseX = h00 * P1.x + h10 * m1x + h01 * P2.x + h11 * m2x;
            poseY = h00 * P1.y + h10 * m1y + h01 * P2.y + h11 * m2y;
            poseZ = h00 * P1.z + h10 * m1z + h01 * P2.z + h11 * m2z;
            // 偏航同样 Hermite（展开到连续角度）。
            const y1 = c1.yaw;
            const y2 = y1 + shortestAngleDelta(y1, c2.yaw);
            const y0 = c0 ? y1 + shortestAngleDelta(y1, c0.yaw) : y1;
            const y3 = c3 ? y2 + shortestAngleDelta(y2, c3.yaw) : y2;
            const my1 = c0 ? (y2 - y0) / dt01 : (y2 - y1) / h;
            const my2 = c3 ? (y3 - y1) / dt12 : (y2 - y1) / h;
            targetYaw = h00 * y1 + h10 * my1 + h01 * y2 + h11 * my2;
        }

        // 叠加层：句内运镜（shot offset / 推近）相对锚点的增量，在下一句前 VR_LINE_LEAD_SEC 内淡出，
        // 新句从 0 起步，所以换句速度连续、没有硬停。漂移已含在锚点内。
        composePose(resolved, c1.kind, c1.place, progress, wordProgress, 0, 1, _poseCur);
        const deltaFade = tNext === Infinity ? 1 : 1 - THREE.MathUtils.smoothstep(now, tNext - VR_LINE_LEAD_SEC, tNext);
        poseX += (_poseCur.x - P1.x) * deltaFade;
        poseY += (_poseCur.y - P1.y) * deltaFade;
        poseZ += (_poseCur.z - P1.z) * deltaFade;

        // ── (B) 长句读头横摇：目标 = 即将唱到（+0.35s）字的横向位置 − 死区，smoothDamp 携带速度 + 加速度限制。
        // 在最后一个字之后，目标平滑过渡到下一句起始字的位置（按字符密度估算宽度），避免换句时摇头回弹。 ──
        const pan = panRef.current;
        let latTarget = 0;
        const lineW = activeLineWidthRef.current;
        if (!isCalm && activeLine && lineW > 0.01 && timeline.length > 0) {
            const wpLook = resolveWordProgress(activeLine, timeline, now + VR_PAN_LOOKAHEAD_SEC);
            const xw = (rtl ? 0.5 - wpLook : wpLook - 0.5) * lineW;
            latTarget = deadZone(xw, VR_PAN_DEADZONE);
            if (c2 && Number.isFinite(tNext)) {
                const blendStart = Math.min(getLineRenderEndTime(activeLine), tNext - VR_LINE_LEAD_SEC);
                const e = THREE.MathUtils.smoothstep(now, blendStart, tNext);
                if (e > 0) {
                    const perChar = lineW / Math.max(1, activeLine.fullText.length);
                    const nextW = Math.min((c2.res.line?.fullText.length ?? 0) * perChar, VR_MAX_LINE_WIDTH_UNITS * VR_LINE_SHRINK_FACTOR);
                    const nextStart = deadZone((c2.rtl ? 0.5 : -0.5) * nextW, VR_PAN_DEADZONE);
                    latTarget += (nextStart - latTarget) * e;
                }
            }
            const halfW = lineW * 0.5;
            latTarget = Math.min(Math.max(latTarget, -halfW), halfW);
        }
        {
            damp1(pan.lat, latTarget, pan.vel, VR_PAN_SMOOTH_SEC, VR_PAN_MAX_SPEED, dt);
            const maxDv = VR_PAN_MAX_ACCEL * dt;
            const nv = pan.vel + Math.min(Math.max(_sd.v - pan.vel, -maxDv), maxDv);
            pan.lat = Math.min(Math.max(pan.lat + (pan.vel + nv) * 0.5 * dt, -VR_MAX_LINE_WIDTH_UNITS * VR_LINE_SHRINK_FACTOR), VR_MAX_LINE_WIDTH_UNITS * VR_LINE_SHRINK_FACTOR);
            pan.vel = Math.min(Math.max(nv, -VR_PAN_MAX_SPEED), VR_PAN_MAX_SPEED);
        }

        const posGap = Math.hypot(
            poseX - virtPosRef.current.x,
            poseY - virtPosRef.current.y,
            poseZ - virtPosRef.current.z,
        );

        // ── New-song flight: quadratic bezier from the previous pose to the new corridor, eased, with the
        // yaw eased alongside. Horizon stays locked (no bank/roll at all, vs. 2D's 0.025 bank). ──
        const flight = flightRef.current;
        if (flight.pending && virtInitRef.current) {
            flight.pending = false;
            flight.flying = true;
            flight.t = 0;
            const vp = virtPosRef.current;
            flight.fromX = vp.x; flight.fromY = vp.y; flight.fromZ = vp.z;
            const ctrl = bezierControl(
                { x: vp.x, y: vp.y, z: vp.z },
                { x: poseX, y: poseY, z: poseZ },
                resolved.segment.seed,
                flight.epoch,
            );
            flight.bowX = ctrl.x - (vp.x + poseX) * 0.5;
            flight.bowY = ctrl.y - (vp.y + poseY) * 0.5;
            flight.bowZ = ctrl.z - (vp.z + poseZ) * 0.5;
            flight.fromYaw = virtYawRef.current;
            flight.yawDelta = shortestAngleDelta(virtYawRef.current, targetYaw);
        } else if (flight.pending) {
            flight.pending = false;
        }

        if (flight.flying) {
            flight.t += dt / TRANSITION_DURATION;
            const te = Math.min(flight.t, 1);
            const e = transitionEase(te);
            const mt = 1 - e;
            const a = mt * mt;
            const b = 2 * mt * e;
            const c = e * e;
            const cx = (flight.fromX + poseX) * 0.5 + flight.bowX;
            const cy = (flight.fromY + poseY) * 0.5 + flight.bowY;
            const cz = (flight.fromZ + poseZ) * 0.5 + flight.bowZ;
            const fx = a * flight.fromX + b * cx + c * poseX;
            const fy = a * flight.fromY + b * cy + c * poseY;
            const fz = a * flight.fromZ + b * cz + c * poseZ;
            virtPosRef.current.set(fx, fy, fz);
            virtVelRef.current.set(0, 0, 0);
            yawVelRef.current = 0;
            const fyaw = flight.fromYaw + flight.yawDelta * e;
            virtYawRef.current = fyaw;
            if (te >= 1) flight.flying = false;
        } else if (!virtInitRef.current || posGap > DIORAMA_SNAP_DISTANCE * 1.5) {
            virtPosRef.current.set(poseX, poseY, poseZ);
            virtVelRef.current.set(0, 0, 0);
            virtYawRef.current = targetYaw;
            yawVelRef.current = 0;
            pan.lat = 0;
            pan.vel = 0;
            virtInitRef.current = true;
        } else {
            // 带速度的 smoothDamp：从已有速度出发，没有“从零起步”的滞后。
            const vp = virtPosRef.current;
            const vv = virtVelRef.current;
            damp1(vp.x, poseX, vv.x, VR_POS_SMOOTH_SEC, VR_POS_MAX_SPEED, dt);
            vp.x = _sd.x; vv.x = _sd.v;
            damp1(vp.y, poseY, vv.y, VR_POS_SMOOTH_SEC, VR_POS_MAX_SPEED, dt);
            vp.y = _sd.x; vv.y = _sd.v;
            damp1(vp.z, poseZ, vv.z, VR_POS_SMOOTH_SEC, VR_POS_MAX_SPEED, dt);
            vp.z = _sd.x; vv.z = _sd.v;

            const yawGoal = virtYawRef.current + shortestAngleDelta(virtYawRef.current, targetYaw);
            damp1(virtYawRef.current, yawGoal, yawVelRef.current, VR_YAW_SMOOTH_SEC, VR_YAW_MAX_RATE, dt);
            virtYawRef.current = _sd.x;
            yawVelRef.current = _sd.v;
        }

        // 世界反向变换：仅绕垂直 Y 轴水平对齐（零 Roll / 零 Pitch），保证地平线 100% 稳固！
        const invYaw = -virtYawRef.current;
        rig.scale.setScalar(SPATIAL_SCALE);
        rig.rotation.set(0, invYaw, 0);

        // 横摇偏移沿平滑后的相机右轴（水平，零俯仰/横滚）叠加在路径位置之后，避免二次滞后。
        const vy = virtYawRef.current;
        _scaledCam.copy(virtPosRef.current);
        _scaledCam.x += Math.cos(vy) * pan.lat;
        _scaledCam.z -= Math.sin(vy) * pan.lat;
        _scaledCam.multiplyScalar(SPATIAL_SCALE).applyAxisAngle(_yAxis, invYaw);
        rig.position.set(
            -_scaledCam.x,
            0.12 - _scaledCam.y,
            -_scaledCam.z,
        );
    });

    const glowEnabled = tuning.glowEnabled ?? DEFAULT_DIORAMA_TUNING.glowEnabled;
    const soulEnabled = tuning.soulEnabled ?? DEFAULT_DIORAMA_TUNING.soulEnabled;
    const gradientEnabled = tuning.gradientEnabled ?? DEFAULT_DIORAMA_TUNING.gradientEnabled;

    return (
        <>
        <group ref={worldRigRef}>
            <DioramaScene
                theme={theme}
                sequencer={seq}
                globalIndex={globalIndex}
                transitionOutgoingIndex={transitionOutgoing}
                currentTime={currentTime}
                activeLineWidthRef={activeLineWidthRef}
                audioPower={audioPower}
                audioBands={audioBands}
                motion={motionParams}
                showLyrics={showText}
                geometryVisibility={tuning.geometryVisibility ?? DEFAULT_DIORAMA_TUNING.geometryVisibility}
                particleDensity={tuning.particleDensity ?? DEFAULT_DIORAMA_TUNING.particleDensity}
                particleScale={tuning.particleScale ?? DEFAULT_DIORAMA_TUNING.particleScale}
                particleGlowEnabled={tuning.particleGlowEnabled ?? DEFAULT_DIORAMA_TUNING.particleGlowEnabled}
                particleGlowIntensity={tuning.particleGlowIntensity ?? DEFAULT_DIORAMA_TUNING.particleGlowIntensity}
                showParticles={tuning.showParticles ?? true}
                backgroundParticleCircumference={
                    tuning.backgroundParticleCircumference ?? DEFAULT_DIORAMA_TUNING.backgroundParticleCircumference
                }
                backgroundParticleRadial={
                    tuning.backgroundParticleRadial ?? DEFAULT_DIORAMA_TUNING.backgroundParticleRadial
                }
                lyricsFontScale={lyricsFontScale * 1.08}
                glowIntensity={glowEnabled ? (tuning.glowIntensity ?? DEFAULT_DIORAMA_TUNING.glowIntensity) : 0}
                soulIntensity={soulEnabled ? (tuning.soulIntensity ?? DEFAULT_DIORAMA_TUNING.soulIntensity) : 0}
                soulActiveEnabled={soulEnabled && (tuning.soulActiveEnabled ?? DEFAULT_DIORAMA_TUNING.soulActiveEnabled)}
                gradientIntensity={gradientEnabled ? (tuning.gradientIntensity ?? DEFAULT_DIORAMA_TUNING.gradientIntensity) : 0}
                keywordColoringEnabled={tuning.keywordColoringEnabled ?? DEFAULT_DIORAMA_TUNING.keywordColoringEnabled}
                disableSceneFog
                maxLineWidthUnits={VR_MAX_LINE_WIDTH_UNITS * VR_LINE_SHRINK_FACTOR}
            />
        </group>
        <SpatialSubtitleOverlay3D
            showText={showText}
            activeLine={subtitleActiveLine}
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
            currentTime={currentTime}
            rasterCache={rasterCache}
        />
        </>
    );
};
