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
    DIORAMA_SNAP_DISTANCE,
    type DioramaShotKind,
    type DioramaVec,
    frameHalfWidth,
    getDioramaShot,
    getDioramaTextPlacement,
    getFrame,
    resolveCameraDrift,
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
import { SpatialDioramaInlineSubtitles } from './SpatialDioramaInlineSubtitles';
import { buildLineGraphemeTimeline, type GraphemeTiming } from '../utils/lyrics/graphemeTiming';
import { getLineRenderEndTime } from '../utils/lyrics/renderHints';
import { resolveLyricTextDirection } from '../utils/lyrics/textDirection';

// src/spatial/SpatialDioramaStage.tsx
// Folia 原生 3D 镜台 (Diorama) 的 WebXR 全景防眩晕空间化宿主。
// 绝不劫持头显相机姿态，改用水平锁平（零横滚/零俯仰倾斜）的世界反向运镜组 (World-Inverse Rig)，
// 让原版 3D 点云走廊、心象辉光逐字栅格与灵魂出窍漂移副本平滑流淌至用户正前方 3.2m 黄金视距。
//
// 运镜（参考 2D 版 CameraRig，用户定稿）：
// - 永远只跟当前句读头：两级 SmoothDamp（target 2.2 / pos 1.55 / look 1.75）连续追随当前句
//   "唱到的位置 + 该行 placement + 镜头偏移 + 有界读头横摇"，没有"下一句 startTime 必须到位"的时间表。
// - 切句靠索引：currentLineIndex 在下一句 startTime 才变；变了之后相机才从旧机位平滑滑向新机位，
//   新句自然"由远及近"（接近 2D 的节奏）。所以唱完前相机不会提前离开当前句。
// - 句内运镜语言：12 种 shot（pushIn/orbit/track/...）+ 主题强度/推拉缩放；VR 下幅度 ×0.55，
//   并把机位后退夹到 ≥4.7，避免近眼消隐在句内吃掉当前句。
// - 长句：2D 同款有界读头横摇（resolveReadHeadTruck），横摇边界取 **VR 视场角**的安全画幅半宽，
//   只做"把唱到的字夹在画面内"的克制跟随，不做整句扫。
// - 切歌保留贝塞尔走廊飞行，飞行期间 warpRef 让点云隧道加速流动（切歌专属速度感）。
// - seek/回顶：位置差 > 34 直接吸附。

const SPATIAL_SCALE = 0.62; // 5.2 * 0.62 = 3.22m 黄金无辐辏冲突阅读距离
const PRUNE_MARGIN_BEHIND = 4;
const LOOP_RESTART_MAX_INDEX = 1;
const INSTRUMENTAL_FRAMES = 96;
const INSTRUMENTAL_SECONDS_PER_FRAME = 5;

// 2D CameraRig 的两级平滑系数，原样照搬（"接近 2D"的手感）。
const BASE_TARGET_LAMBDA = 2.2;
const BASE_POS_LAMBDA = 1.55;
const BASE_LOOK_LAMBDA = 1.75;
const ORIENT_FOLLOW_RATE = 2.1;
const VR_CAMERA_LIFT = DIORAMA_CAMERA_LIFT * 0.45;
// VR 舒适化：镜头幅度 ×0.55、机位后退下限 4.7（4.6 是当前句近眼消隐起点）、偏航限速 30°/s、
// 呼吸漂移 ×0.35（2D 的 driftScale 原样再压一点，避免 VR 里更显眼）。
const VR_SHOT_MOVE_SCALE = 0.55;
const VR_DRIFT_COMFORT = 0.35;
const VR_MIN_STATION_BACK = 4.7;
// 长句横摇边界：用 VR 视场角（SpatialXrTheatre 里 Canvas 的相机，也是 DioramaScene 取景用同一台）
// 的 92% 安全画幅，而不是 2D 版的 fov=55；横摇只把唱到的字夹在这个 VR 可见画幅内。
const VR_SAFE_FRAME_FRACTION = DIORAMA_SAFE_FRAME_FRACTION;
const VR_YAW_MAX_RATE = (30 * Math.PI) / 180; // rad/s
// 长句硬上限：即使跟摇也绝不允许单行宽过这个值（≈±48° @ hero，仍在视野内）。
const VR_MAX_LINE_WIDTH_UNITS = 11.5;
const VR_MIN_FRAME_DELTA = 1 / 240;
const VR_MAX_FRAME_DELTA = 0.05;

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

// 由"平滑后的机位 → 平滑后的构图点"求水平偏航（对应 2D 的 lookAt 的水平分量）。
const resolveYaw = (look: THREE.Vector3, pos: THREE.Vector3): number =>
    Math.atan2(-(look.x - pos.x), -(look.z - pos.z));

interface SpatialDioramaStageProps {
    visualizerProps: VisualizerSharedProps;
}

const _scaledCam = new THREE.Vector3();
const _yAxis = new THREE.Vector3(0, 1, 0);

interface VrFlightState {
    flying: boolean;
    pending: boolean;
    epoch: number;
    t: number;
    fromX: number;
    fromY: number;
    fromZ: number;
    bowX: number;
    bowY: number;
    bowZ: number;
    fromYaw: number;
    yawDelta: number;
}

const dampComponent = (current: number, target: number, lambda: number, dt: number): number =>
    THREE.MathUtils.damp(current, target, lambda, dt);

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
        hideTranslationSubtitle = false,
        subtitleOverlayLayout,
        subtitleContentMode,
    } = visualizerProps;

    const worldRigRef = useRef<THREE.Group>(null);
    const flightRef = useRef<VrFlightState>({
        flying: false, pending: false, epoch: 0, t: 0,
        fromX: 0, fromY: 0, fromZ: 0, bowX: 0, bowY: 0, bowZ: 0, fromYaw: 0, yawDelta: 0,
    });
    // 2D 同款两级平滑状态：lead 追目标，pos 追 lead；look 同理；yaw 由 look−pos 的方向限速跟随。
    const leadPosRef = useRef(new THREE.Vector3(0, 0.6, 9));
    const posRef = useRef(new THREE.Vector3(0, 0.6, 9));
    const leadLookRef = useRef(new THREE.Vector3(0, 0, -10));
    const lookRef = useRef(new THREE.Vector3(0, 0, -10));
    const yawRef = useRef(0);
    const posInitRef = useRef(false);
    const lastTimeRef = useRef(0);
    // DioramaScene 每帧写入当前行实测世界宽度：2D 有界读头横摇按它计算。
    const activeLineWidthRef = useRef(0);
    // 切歌飞行期间 0..1：只给画面看（点云隧道流量加成），不影响机位。
    const warpRef = useRef(0);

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

    // ── 当前行的结构：帧、placement、镜头类型、逐字时间轴（全部只随行变化，不逐帧） ─────────────────
    const linesEpoch = activeSeg.linesEpoch;
    const resolved = useMemo(
        () => resolveGlobal(seq, globalIndex),
        // seq 是可变引用；linesEpoch / 行数组变了必须重算（晚到的歌词会原地重建走廊）。
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [seq, globalIndex, linesEpoch, activeSeg.lines],
    );
    const activeLine = resolved?.line ?? null;
    const timeline = useMemo(() => (activeLine ? buildLineGraphemeTimeline(activeLine) : []), [activeLine]);
    const rtl = useMemo(
        () => (activeLine ? resolveLyricTextDirection(activeLine.fullText) === 'rtl' : false),
        [activeLine],
    );
    const shotKind = useMemo<DioramaShotKind>(
        () => (resolved
            ? getDioramaShot(resolved.localIndex, resolved.segment.lines, resolved.segment.seed, motionParams.subMode)
            : 'hold'),
        [resolved, motionParams.subMode],
    );
    const placement = useMemo(
        () => (resolved
            ? getDioramaTextPlacement(
                resolved.localIndex,
                resolved.segment.seed,
                motionParams.weaveScale,
                resolved.segment.lines,
            )
            : null),
        [resolved, motionParams.weaveScale],
    );

    useFrame((state, rawDelta) => {
        const rig = worldRigRef.current;
        if (!rig || !resolved || !placement) return;

        const dt = Math.min(Math.max(rawDelta, VR_MIN_FRAME_DELTA), VR_MAX_FRAME_DELTA);
        const now = currentTime.get();
        const frame = resolved.frame;
        const seedForLine = resolved.segment.seed;
        const renderEnd = activeLine ? getLineRenderEndTime(activeLine) : 0;
        const settle = activeLine ? resolveHoldSettle(now - renderEnd) : 1;
        // 与 2D 相同的句内进度 / 逐字进度。
        let progress = activeLine ? 1 : 0;
        if (activeLine) {
            const span = renderEnd - activeLine.startTime;
            progress = span > 0
                ? clamp01((now - activeLine.startTime) / span)
                : now >= activeLine.startTime ? 1 : 0;
        }
        const wordProgress = activeLine ? resolveWordProgress(activeLine, timeline, now) : 0;

        // VR 视场角下的安全半宽：横摇把唱到的字夹在 VR 实际可见画幅内（与文字 fit 用的是同一台相机）。
        const camera = state.camera as THREE.PerspectiveCamera;
        const aspect = camera.isPerspectiveCamera ? camera.aspect : 1;
        const fov = camera.isPerspectiveCamera ? camera.fov : 65;
        const visibleHalf = frameHalfWidth(DIORAMA_HERO_DISTANCE, fov, aspect) * VR_SAFE_FRAME_FRACTION;
        const trackWidth = activeLineWidthRef.current;
        const truck = activeLine
            ? resolveReadHeadTruck(
                rtl ? 1 - wordProgress : wordProgress,
                trackWidth,
                visibleHalf,
            ) * settle
            : 0;

        // 2D 同款镜头语言（VR 下幅度 ×0.55），以及有界的缓慢呼吸漂移。
        const shot = activeLine
            ? resolveShotOffset(shotKind, {
                progress,
                wordProgress,
                hero: DIORAMA_HERO_DISTANCE,
                lift: VR_CAMERA_LIFT,
                seed: seedForLine,
                lineIndex: resolved.localIndex,
                moveScale: motionParams.moveScale * settle * VR_SHOT_MOVE_SCALE,
            })
            : { right: 0, up: VR_CAMERA_LIFT, back: DIORAMA_HERO_DISTANCE };
        const drift = resolveCameraDrift(
            now,
            seedForLine,
            motionParams.driftScale * VR_DRIFT_COMFORT,
        );
        const back = Math.max(shot.back + drift.dist, VR_MIN_STATION_BACK);

        // 2D 同款构图：文字中心（含 placement + 横摇）→ 镜头偏移；look 取构图点。
        const headR = placement.offsetR + truck;
        const baseX = frame.position.x + frame.right.x * headR + frame.up.x * placement.offsetU;
        const baseY = frame.position.y + frame.right.y * headR + frame.up.y * placement.offsetU;
        const baseZ = frame.position.z + frame.right.z * headR + frame.up.z * placement.offsetU;
        const poseX = baseX
            + frame.right.x * (shot.right + drift.swayX)
            + frame.up.x * (shot.up + drift.swayY + drift.lift)
            - frame.forward.x * back;
        const poseY = baseY
            + frame.right.y * (shot.right + drift.swayX)
            + frame.up.y * (shot.up + drift.swayY + drift.lift)
            - frame.forward.y * back;
        const poseZ = baseZ
            + frame.right.z * (shot.right + drift.swayX)
            + frame.up.z * (shot.up + drift.swayY + drift.lift)
            - frame.forward.z * back;
        const lookOff = placement.lookR * settle;
        const lookX = baseX + frame.right.x * lookOff;
        const lookY = baseY + frame.right.y * lookOff;
        const lookZ = baseZ + frame.right.z * lookOff;

        // ── 两级平滑（2D 同款）───────────────────────────────────────────────────────────────────
        const speedRatio = THREE.MathUtils.clamp(0.42 / Math.max(0.15, motionParams.smoothTime), 0.65, 1.45);
        const targetLambda = BASE_TARGET_LAMBDA * speedRatio;
        const posLambda = BASE_POS_LAMBDA * speedRatio;
        const lookLambda = BASE_LOOK_LAMBDA * speedRatio;
        const timeJump = Math.abs(now - lastTimeRef.current) > 0.4;
        const flight = flightRef.current;
        const posGap = Math.hypot(
            poseX - posRef.current.x,
            poseY - posRef.current.y,
            poseZ - posRef.current.z,
        );
        // 切歌飞行要自己从旧机位飞过去：pending/flying 期间不能用吸附把起点直接搬到新场景。
        const snapping = !posInitRef.current
            || (!flight.pending && !flight.flying && (timeJump || posGap > DIORAMA_SNAP_DISTANCE));

        if (snapping) {
            leadPosRef.current.set(poseX, poseY, poseZ);
            posRef.current.set(poseX, poseY, poseZ);
            leadLookRef.current.set(lookX, lookY, lookZ);
            lookRef.current.set(lookX, lookY, lookZ);
            yawRef.current = resolveYaw(lookRef.current, posRef.current);
            posInitRef.current = true;
        } else {
            leadPosRef.current.set(
                dampComponent(leadPosRef.current.x, poseX, targetLambda, dt),
                dampComponent(leadPosRef.current.y, poseY, targetLambda, dt),
                dampComponent(leadPosRef.current.z, poseZ, targetLambda, dt),
            );
            posRef.current.set(
                dampComponent(posRef.current.x, leadPosRef.current.x, posLambda, dt),
                dampComponent(posRef.current.y, leadPosRef.current.y, posLambda, dt),
                dampComponent(posRef.current.z, leadPosRef.current.z, posLambda, dt),
            );
            leadLookRef.current.set(
                dampComponent(leadLookRef.current.x, lookX, targetLambda, dt),
                dampComponent(leadLookRef.current.y, lookY, targetLambda, dt),
                dampComponent(leadLookRef.current.z, lookZ, targetLambda, dt),
            );
            lookRef.current.set(
                dampComponent(lookRef.current.x, leadLookRef.current.x, lookLambda, dt),
                dampComponent(lookRef.current.y, leadLookRef.current.y, lookLambda, dt),
                dampComponent(lookRef.current.z, leadLookRef.current.z, lookLambda, dt),
            );
        }

        // ── 切歌 / 循环的走廊飞行（保留原贝塞尔弧线；切歌时 warpRef 让隧道加速流动） ─────────────
        let warp = 0;
        if (flight.pending && posInitRef.current) {
            flight.pending = false;
            flight.flying = true;
            flight.t = 0;
            flight.fromX = posRef.current.x;
            flight.fromY = posRef.current.y;
            flight.fromZ = posRef.current.z;
            const ctrl = bezierControl(
                { x: posRef.current.x, y: posRef.current.y, z: posRef.current.z },
                { x: poseX, y: poseY, z: poseZ },
                seedForLine,
                flight.epoch,
            );
            flight.bowX = ctrl.x - (posRef.current.x + poseX) * 0.5;
            flight.bowY = ctrl.y - (posRef.current.y + poseY) * 0.5;
            flight.bowZ = ctrl.z - (posRef.current.z + poseZ) * 0.5;
            flight.fromYaw = yawRef.current;
            flight.yawDelta = shortestAngleDelta(
                yawRef.current,
                resolveYaw(
                    new THREE.Vector3(lookX, lookY, lookZ),
                    new THREE.Vector3(poseX, poseY, poseZ),
                ),
            );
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
            posRef.current.set(
                a * flight.fromX + b * cx + c * poseX,
                a * flight.fromY + b * cy + c * poseY,
                a * flight.fromZ + b * cz + c * poseZ,
            );
            leadPosRef.current.copy(posRef.current);
            yawRef.current = flight.fromYaw + flight.yawDelta * e;
            warpRef.current = Math.sin(Math.PI * te);
            if (te >= 1) flight.flying = false;
        } else {
            // 偏航 = look − pos 的方向：2D 的 lookAt 水平分量，限速跟随（不做整句追字）。
            const yawGoal = resolveYaw(lookRef.current, posRef.current);
            const yawDelta = shortestAngleDelta(yawRef.current, yawGoal);
            const maxStep = VR_YAW_MAX_RATE * dt;
            const step = Math.min(
                Math.max(yawDelta * (1 - Math.exp(-ORIENT_FOLLOW_RATE * dt)), -maxStep),
                maxStep,
            );
            yawRef.current += step;
            warpRef.current = 0;
        }
        lastTimeRef.current = now;

        // 世界反向变换：仅绕垂直 Y 轴水平对齐（零 Roll / 零 Pitch），保证地平线 100% 稳固！
        const invYaw = -yawRef.current;
        rig.scale.setScalar(SPATIAL_SCALE);
        rig.rotation.set(0, invYaw, 0);
        _scaledCam.copy(posRef.current);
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
                warpRef={warpRef}
            />
            {showText && !isInstrumental && !hideTranslationSubtitle && (
                <SpatialDioramaInlineSubtitles
                    theme={theme}
                    subtitleTheme={subtitleTheme}
                    sequencer={seq}
                    globalIndex={globalIndex}
                    transitionOutgoingIndex={transitionOutgoing}
                    currentTime={currentTime}
                    weaveScale={motionParams.weaveScale}
                    effectiveLyricsFontScale={lyricsFontScale * 1.08}
                    subtitleFontScale={subtitleFontScale}
                    subtitleOverlayOpacity={subtitleOverlayOpacity}
                    hideTranslationSubtitle={hideTranslationSubtitle}
                    subtitleOverlayLayout={subtitleOverlayLayout}
                    subtitleContentMode={subtitleContentMode}
                    maxLineWidthUnits={VR_MAX_LINE_WIDTH_UNITS}
                />
            )}
        </group>
    );
};
