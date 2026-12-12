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
    resolveHoldSettle,
    resolveReadHeadTruck,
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
const VR_MAX_LINE_WIDTH_UNITS = 4.7;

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
const _poseNext = { x: 0, y: 0, z: 0 };
const _yAxis = new THREE.Vector3(0, 1, 0);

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
    const virtLeadPosRef = useRef(new THREE.Vector3(0, 0.6, 5.2));
    const virtPosRef = useRef(new THREE.Vector3(0, 0.6, 5.2));
    const virtLeadYawRef = useRef(0);
    const virtYawRef = useRef(0);
    const virtInitRef = useRef(false);

    const resolved = useMemo(() => resolveGlobal(seq, globalIndex), [seq, globalIndex]);
    const activeLine = resolved?.line ?? null;
    const timeline = useMemo(() => (activeLine ? buildLineGraphemeTimeline(activeLine) : []), [activeLine]);
    const rtl = useMemo(
        () => (activeLine ? resolveLyricTextDirection(activeLine.fullText) === 'rtl' : false),
        [activeLine],
    );
    const shotKind = useMemo(
        () => (resolved ? getDioramaShot(resolved.localIndex, resolved.segment.lines, resolved.segment.seed, motionParams.subMode) : 'hold'),
        [resolved, motionParams.subMode],
    );
    const placement = useMemo(
        () => getDioramaTextPlacement(resolved?.localIndex ?? 0, resolved?.segment.seed, motionParams.weaveScale),
        [resolved, motionParams.weaveScale],
    );
    const nextResolved = useMemo(() => resolveGlobal(seq, globalIndex + 1), [seq, globalIndex]);
    const nextShotKind = useMemo(
        () => (nextResolved ? getDioramaShot(nextResolved.localIndex, nextResolved.segment.lines, nextResolved.segment.seed, motionParams.subMode) : 'hold'),
        [nextResolved, motionParams.subMode],
    );
    const nextPlacement = useMemo(
        () => getDioramaTextPlacement(nextResolved?.localIndex ?? 0, nextResolved?.segment.seed, motionParams.weaveScale),
        [nextResolved, motionParams.weaveScale],
    );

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
        const visibleHalf = frameHalfWidth(DIORAMA_HERO_DISTANCE, 65, 1.1) * DIORAMA_SAFE_FRAME_FRACTION;
        const settle = activeLine ? resolveHoldSettle(now - getLineRenderEndTime(activeLine)) : 1;
        const truck = !isCalm
            ? resolveReadHeadTruck(rtl ? 1 - wordProgress : wordProgress, activeLineWidthRef.current, visibleHalf) * settle * VR_TRUCK_SCALE
            : 0;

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

        composePose(resolved, shotKind, placement, progress, wordProgress, truck, settle, _poseCur);
        let poseX = _poseCur.x;
        let poseY = _poseCur.y;
        let poseZ = _poseCur.z;
        const F = resolved.frame.forward;
        let targetYaw = Math.atan2(-F.x, -F.z);

        // 前瞻混合：下一句开始前 VR_LINE_LEAD_SEC 秒，镜头目标就开始平滑滑向下一句的起始机位，
        // 同时保护短句前 0.45s 不提前冲脸，换句时目标已平滑衔接、无停顿感。
        if (nextResolved && nextResolved.line && nextResolved.segment === resolved.segment) {
            const leadStart = activeLine
                ? Math.max(activeLine.startTime + 0.45, nextResolved.line.startTime - VR_LINE_LEAD_SEC)
                : nextResolved.line.startTime - VR_LINE_LEAD_SEC;
            const leadSpan = Math.max(0.25, nextResolved.line.startTime - leadStart);
            const lead = clamp01((now - leadStart) / leadSpan);
            if (lead > 0.001) {
                const e = lead * lead * (3 - 2 * lead);
                const nextTruck = !isCalm
                    ? resolveReadHeadTruck(0, activeLineWidthRef.current, visibleHalf) * VR_TRUCK_SCALE
                    : 0;
                composePose(nextResolved, nextShotKind, nextPlacement, 0, 0, nextTruck, 1, _poseNext);
                poseX += (_poseNext.x - poseX) * e;
                poseY += (_poseNext.y - poseY) * e;
                poseZ += (_poseNext.z - poseZ) * e;
                const nf = nextResolved.frame.forward;
                const nextYaw = Math.atan2(-nf.x, -nf.z);
                targetYaw += shortestAngleDelta(targetYaw, nextYaw) * e;
            }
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
            virtLeadPosRef.current.set(fx, fy, fz);
            virtPosRef.current.set(fx, fy, fz);
            const fyaw = flight.fromYaw + flight.yawDelta * e;
            virtLeadYawRef.current = fyaw;
            virtYawRef.current = fyaw;
            if (te >= 1) flight.flying = false;
        } else if (!virtInitRef.current || posGap > DIORAMA_SNAP_DISTANCE * 1.5) {
            virtLeadPosRef.current.set(poseX, poseY, poseZ);
            virtPosRef.current.set(poseX, poseY, poseZ);
            virtLeadYawRef.current = targetYaw;
            virtYawRef.current = targetYaw;
            virtInitRef.current = true;
        } else {
            const speedRatio = THREE.MathUtils.clamp(0.42 / Math.max(0.15, motionParams.smoothTime), 0.65, 1.35);
            const targetLambda = !isCalm ? 3.1 * speedRatio : 2.6;
            const posLambda = !isCalm ? 2.3 * speedRatio : 1.9;
            const yawLambda = !isCalm ? 2.0 * speedRatio : 1.7;

            virtLeadPosRef.current.set(
                THREE.MathUtils.damp(virtLeadPosRef.current.x, poseX, targetLambda, dt),
                THREE.MathUtils.damp(virtLeadPosRef.current.y, poseY, targetLambda, dt),
                THREE.MathUtils.damp(virtLeadPosRef.current.z, poseZ, targetLambda, dt),
            );
            virtPosRef.current.set(
                THREE.MathUtils.damp(virtPosRef.current.x, virtLeadPosRef.current.x, posLambda, dt),
                THREE.MathUtils.damp(virtPosRef.current.y, virtLeadPosRef.current.y, posLambda, dt),
                THREE.MathUtils.damp(virtPosRef.current.z, virtLeadPosRef.current.z, posLambda, dt),
            );

            const leadYawGoal = virtLeadYawRef.current + shortestAngleDelta(virtLeadYawRef.current, targetYaw);
            virtLeadYawRef.current = THREE.MathUtils.damp(virtLeadYawRef.current, leadYawGoal, targetLambda, dt);
            const yawGoal = virtYawRef.current + shortestAngleDelta(virtYawRef.current, virtLeadYawRef.current);
            virtYawRef.current = THREE.MathUtils.damp(virtYawRef.current, yawGoal, yawLambda, dt);
        }

        // 世界反向变换：仅绕垂直 Y 轴水平对齐（零 Roll / 零 Pitch），保证地平线 100% 稳固！
        const invYaw = -virtYawRef.current;
        rig.scale.setScalar(SPATIAL_SCALE);
        rig.rotation.set(0, invYaw, 0);

        _scaledCam.copy(virtPosRef.current).multiplyScalar(SPATIAL_SCALE).applyAxisAngle(_yAxis, invYaw);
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
                maxLineWidthUnits={VR_MAX_LINE_WIDTH_UNITS}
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
            rasterCache={rasterCache}
        />
        </>
    );
};
