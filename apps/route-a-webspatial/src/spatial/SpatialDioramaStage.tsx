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
    type DioramaVec,
    frameHalfWidth,
    getDioramaShot,
    getDioramaTextPlacement,
    getFrame,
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
import { pickTransitionOffset, TRANSITION_DURATION } from '../components/visualizer/diorama/dioramaTransition';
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
const _yAxis = new THREE.Vector3(0, 1, 0);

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
    } = visualizerProps;

    const worldRigRef = useRef<THREE.Group>(null);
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

        const frame = resolved.frame;
        const R = frame.right;
        const U = frame.up;
        const F = frame.forward;
        const settle = activeLine ? resolveHoldSettle(now - getLineRenderEndTime(activeLine)) : 1;

        const visibleHalf = frameHalfWidth(DIORAMA_HERO_DISTANCE, 65, 1.1) * DIORAMA_SAFE_FRAME_FRACTION;
        const isCalm = theme.animationIntensity === 'calm';
        const truck = !isCalm
            ? resolveReadHeadTruck(rtl ? 1 - wordProgress : wordProgress, activeLineWidthRef.current, visibleHalf) * settle * 0.65
            : 0;

        const headR = placement.offsetR + truck;
        const headU = placement.offsetU;
        const baseX = frame.position.x + R.x * headR + U.x * headU;
        const baseY = frame.position.y + R.y * headR + U.y * headU;
        const baseZ = frame.position.z + R.z * headR + U.z * headU;

        const shot = !isCalm
            ? resolveShotOffset(shotKind, {
                progress,
                wordProgress,
                hero: DIORAMA_HERO_DISTANCE,
                lift: DIORAMA_CAMERA_LIFT * 0.45,
                seed: resolved.segment.seed,
                lineIndex: resolved.localIndex,
                // 在 XR 空间压低侧摆幅度，保留深空纵深流淌感，杜绝前庭眩晕
                moveScale: motionParams.moveScale * settle * 0.35,
            })
            : { right: 0, up: DIORAMA_CAMERA_LIFT * 0.25, back: DIORAMA_HERO_DISTANCE };

        const poseX = baseX + R.x * shot.right + U.x * shot.up - F.x * shot.back;
        const poseY = baseY + R.y * shot.right + U.y * shot.up - F.y * shot.back;
        const poseZ = baseZ + R.z * shot.right + U.z * shot.up - F.z * shot.back;

        const targetYaw = Math.atan2(-F.x, -F.z);
        const posGap = Math.hypot(
            poseX - virtPosRef.current.x,
            poseY - virtPosRef.current.y,
            poseZ - virtPosRef.current.z,
        );

        if (!virtInitRef.current || posGap > DIORAMA_SNAP_DISTANCE * 1.5) {
            virtLeadPosRef.current.set(poseX, poseY, poseZ);
            virtPosRef.current.set(poseX, poseY, poseZ);
            virtLeadYawRef.current = targetYaw;
            virtYawRef.current = targetYaw;
            virtInitRef.current = true;
        } else {
            const speedRatio = THREE.MathUtils.clamp(0.42 / Math.max(0.15, motionParams.smoothTime), 0.65, 1.35);
            const targetLambda = !isCalm ? 2.05 * speedRatio : 2.35;
            const posLambda = !isCalm ? 1.38 * speedRatio : 1.72;
            const yawLambda = !isCalm ? 1.28 * speedRatio : 1.58;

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
            />
        </group>
    );
};
