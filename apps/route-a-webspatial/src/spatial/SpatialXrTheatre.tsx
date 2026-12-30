import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import { applyVisualizerTuning } from '../components/visualizer/tuningRegistry';
import type { SongResult, StageLoopMode, VisualizerMode } from '../types';
import { useAudioSettingsStore } from '../stores/useAudioSettingsStore';
import { SpatialXrInputProvider } from './SpatialXrInputSystem';
import { SpatialCloudCrystalEnvironment } from './SpatialCloudCrystalEnvironment';
import { SpatialDioramaStage } from './SpatialDioramaStage';
import { SpatialPendoloStage } from './SpatialPendoloStage';
import { SpatialTesseraStage } from './SpatialTesseraStage';
import { SpatialStillStage } from './SpatialStillStage';
import { SpatialTiltStage } from './SpatialTiltStage';
import { SpatialClassicStage } from './SpatialClassicStage';
import { SpatialPartitaStage } from './SpatialPartitaStage';
import { SpatialCladdaghStage } from './SpatialCladdaghStage';
import { SpatialMonetStage } from './SpatialMonetStage';
import { SpatialLumiereStage } from './SpatialLumiereStage';
import { SpatialCappellaStage } from './SpatialCappellaStage';
import { SpatialCadenzaStage } from './SpatialCadenzaStage';
import { SpatialHarmonyOverlay3D } from './SpatialHarmonyOverlay3D';
import { SpatialFoliaStageScreen } from './SpatialFoliaStageScreen';
import { SpatialFoliaChrome3D } from './SpatialFoliaChrome3D';
import { SPATIAL_XR_PRESENTER_FLAG } from './spatialCanvasPreserveBuffer';
import { isInsidePicoStandaloneApk } from './picoApkBridge';
import {
    disableXrAnimationFrameRelay,
    enableXrAnimationFrameRelay,
    flushXrAnimationFrames,
} from './xrAnimationFrameRelay';
import { usePicoSpatialStore } from './usePicoSpatialStore';

// src/spatial/SpatialXrTheatre.tsx
// PICO Space Pro (PICO OS 6 · Cloud Crystal) Route A 纯 VR 全景 WebXR 舞台容器：
// 绑定不透明 `immersive-vr` XRSession <-> WebGLRenderer (alpha: false)，驱动 WebXR RAF 中继，
// 承载 360° 云晶 VR 深空环境层、3D 镜台 (Diorama) / 3D 时计 (Pendolo) 或微曲巨幕，并挂载云晶 3D 播控套件。
// 空间定位策略：100% 世界空间锁定（零画面跟随漂移、零视野额外弹窗）+ 全俯仰/方位（支持仰头、半躺、平躺直视天花板）按需「重回视野中心」。

const _camPos = new THREE.Vector3();
const _camQuat = new THREE.Quaternion();
const _camForward = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _camUp = new THREE.Vector3();

const shortestAngleDelta = (fromRad: number, toRad: number): number => {
    let diff = (toRad - fromRad) % (Math.PI * 2);
    if (diff > Math.PI) diff -= Math.PI * 2;
    if (diff < -Math.PI) diff += Math.PI * 2;
    return diff;
};

/**
 * 从头显四元数解算零横滚（Roll = 0）的水平方位角 Yaw 与俯仰角 Pitch：
 * - 支持从 -60° 俯视一路仰头至 +92° 完全平躺直视天花板；
 * - 接近或略微越过 90° 天顶时平滑切换由头显水平右轴 (_camRight) 定向，彻底杜绝仰卧越过天顶瞬间的 180° 万向节翻转倒置。
 */
const sampleRollFreeViewAngles = (
    camQuat: THREE.Quaternion,
    fallbackYaw: number,
): { yaw: number; pitch: number } => {
    _camForward.set(0, 0, -1).applyQuaternion(camQuat).normalize();
    _camRight.set(1, 0, 0).applyQuaternion(camQuat).normalize();
    _camUp.set(0, 1, 0).applyQuaternion(camQuat).normalize();

    const horizLen = Math.hypot(_camForward.x, _camForward.z);
    const rightHorizLen = Math.hypot(_camRight.x, _camRight.z);
    const yawFromRight = rightHorizLen > 1e-4
        ? Math.atan2(-_camRight.z, _camRight.x)
        : fallbackYaw;

    let sampledYaw: number;
    if (_camUp.y < 0 || horizLen < 0.08) {
        sampledYaw = yawFromRight;
    } else if (horizLen < 0.24) {
        const t = (horizLen - 0.08) / (0.24 - 0.08);
        const yawFromFwd = Math.atan2(-_camForward.x, -_camForward.z);
        sampledYaw = yawFromRight + shortestAngleDelta(yawFromRight, yawFromFwd) * t;
    } else {
        sampledYaw = Math.atan2(-_camForward.x, -_camForward.z);
    }

    const fwdAlongYaw = -_camForward.x * Math.sin(sampledYaw) - _camForward.z * Math.cos(sampledYaw);
    const sampledPitch = THREE.MathUtils.clamp(
        Math.atan2(_camForward.y, fwdAlongYaw),
        -1.05, // -60° 俯视上限
        1.60,  // +91.7° 仰卧平躺看天花板上限
    );

    return { yaw: sampledYaw, pitch: sampledPitch };
};

/**
 * 空间世界锁定与全俯仰平滑回正锚定架（SpatialWorldAnchorRig）：
 * - 平时 100% 锁定在世界空间坐标中（零每帧相机平移/旋转跟随），保留完整 6DoF 头部运动视差；
 * - 触发「重回视野中心」时，完整对齐当帧头显的世界位置 XYZ + 水平方位 Yaw + 俯仰角 Pitch（保持 Roll = 0 画面水平不歪斜），
 *   无论是坐姿平视、靠背仰头看、还是平躺床上抬头看天花板，触发后整个舞台与控制条都会在 ~280ms 内丝滑飞回当前视野正中心。
 */
const SpatialWorldAnchorRig: React.FC<{
    recenterNonce: number;
    children: React.ReactNode;
}> = ({ recenterNonce, children }) => {
    const groupRef = useRef<THREE.Group>(null);
    const initializedRef = useRef(false);
    const wasPresentingRef = useRef(false);
    const lastRecenterNonceRef = useRef(recenterNonce);
    const recenteringRef = useRef(false);
    const currentPosRef = useRef(new THREE.Vector3(0, 1.55, 0));
    const goalPosRef = useRef(new THREE.Vector3(0, 1.55, 0));
    const currentYawRef = useRef(0);
    const goalYawRef = useRef(0);
    const currentPitchRef = useRef(0);
    const goalPitchRef = useRef(0);

    useFrame((state, delta) => {
        const group = groupRef.current;
        if (!group) return;

        const isPresenting = state.gl.xr.isPresenting;
        if (isPresenting !== wasPresentingRef.current) {
            wasPresentingRef.current = isPresenting;
            initializedRef.current = false;
            recenteringRef.current = false;
            if (!isPresenting) {
                state.camera.position.set(0, 1.55, 0.01);
                state.camera.rotation.set(0, 0, 0);
                state.camera.updateMatrixWorld();
            }
        }

        const dt = Math.min(Math.max(delta, 0.001), 0.1);
        const recenterRequested = recenterNonce !== lastRecenterNonceRef.current;
        if (recenterRequested) {
            lastRecenterNonceRef.current = recenterNonce;
        }

        if (!initializedRef.current || recenterRequested) {
            state.camera.getWorldPosition(_camPos);
            state.camera.getWorldQuaternion(_camQuat);
            const { yaw: sampledYaw, pitch: sampledPitch } = sampleRollFreeViewAngles(
                _camQuat,
                currentYawRef.current,
            );

            goalPosRef.current.copy(_camPos);
            goalYawRef.current = sampledYaw;
            goalPitchRef.current = sampledPitch;

            if (!initializedRef.current) {
                currentPosRef.current.copy(_camPos);
                currentYawRef.current = sampledYaw;
                currentPitchRef.current = sampledPitch;
                recenteringRef.current = false;
                initializedRef.current = true;
            } else {
                recenteringRef.current = true;
            }
        }

        if (recenteringRef.current) {
            const alpha = 1 - Math.exp(-14.0 * dt);
            currentPosRef.current.lerp(goalPosRef.current, alpha);
            const yawDiff = shortestAngleDelta(currentYawRef.current, goalYawRef.current);
            const pitchDiff = goalPitchRef.current - currentPitchRef.current;
            currentYawRef.current += yawDiff * alpha;
            currentPitchRef.current += pitchDiff * alpha;

            if (
                currentPosRef.current.distanceToSquared(goalPosRef.current) < 1e-6
                && Math.abs(shortestAngleDelta(currentYawRef.current, goalYawRef.current)) < 0.0008
                && Math.abs(goalPitchRef.current - currentPitchRef.current) < 0.0008
            ) {
                currentPosRef.current.copy(goalPosRef.current);
                currentYawRef.current = goalYawRef.current;
                currentPitchRef.current = goalPitchRef.current;
                recenteringRef.current = false;
            }
        }

        group.position.copy(currentPosRef.current);
        group.rotation.set(currentPitchRef.current, currentYawRef.current, 0, 'YXZ');
    });

    return (
        <group ref={groupRef} position={[0, 1.55, 0]}>
            {children}
        </group>
    );
};

const XrSessionBridge: React.FC<{
    activeSession: XRSession | null;
    backgroundColor: string;
}> = ({ activeSession, backgroundColor }) => {
    const gl = useThree(s => s.gl);
    const setFrameloop = useThree(s => s.setFrameloop);
    const setXrBridge = usePicoSpatialStore(s => s.setXrBridge);

    useEffect(() => {
        setXrBridge({ gl, setFrameloop });
        return () => {
            setXrBridge(null);
        };
    }, [gl, setFrameloop, setXrBridge]);

    useEffect(() => {
        const color = new THREE.Color(backgroundColor || '#09090b');
        gl.setClearColor(color, 1);
    }, [gl, backgroundColor]);

    useEffect(() => {
        const onStart = () => enableXrAnimationFrameRelay();
        const onEnd = () => disableXrAnimationFrameRelay();
        gl.xr.addEventListener('sessionstart', onStart);
        gl.xr.addEventListener('sessionend', onEnd);
        if (gl.xr.isPresenting) {
            enableXrAnimationFrameRelay();
        }
        return () => {
            gl.xr.removeEventListener('sessionstart', onStart);
            gl.xr.removeEventListener('sessionend', onEnd);
            disableXrAnimationFrameRelay();
        };
    }, [gl]);

    useEffect(() => {
        if (!activeSession) return;
        if (gl.xr.getSession() === activeSession) return;
        void usePicoSpatialStore.getState().attachSessionToBridge(activeSession);
    }, [gl, activeSession]);

    useFrame((state) => {
        if (state.gl.xr.isPresenting) {
            flushXrAnimationFrames(performance.now());
        }
    }, -100);

    return null;
};

export interface SpatialXrTheatreProps {
    visualizerProps: VisualizerSharedProps & { mode: VisualizerMode };
    isDaylight: boolean;
    loopMode: StageLoopMode;
    queue: SongResult[];
    currentSong: SongResult | null;
    onTogglePlay: () => void;
    onPrevTrack: () => void;
    onNextTrack: () => void;
    onSeekTime: (timeSec: number) => void;
    onToggleLoop: () => void;
    onSelectSong: (song: SongResult) => void;
    onSetVisualizerMode: (mode: VisualizerMode) => void;
    onLaunchPico360Vr?: () => void;
}

export const SpatialXrTheatre: React.FC<SpatialXrTheatreProps> = ({
    visualizerProps,
    isDaylight,
    loopMode,
    queue,
    currentSong,
    onTogglePlay,
    onPrevTrack,
    onNextTrack,
    onSeekTime,
    onToggleLoop,
    onSelectSong,
    onSetVisualizerMode,
    onLaunchPico360Vr,
}) => {
    const xrMode = usePicoSpatialStore(s => s.xrMode);
    const activeSession = usePicoSpatialStore(s => s.activeSession);
    const recenterNonce = usePicoSpatialStore(s => s.recenterNonce);
    const recenterSpatialView = usePicoSpatialStore(s => s.recenterSpatialView);
    const exitSpatialXr = usePicoSpatialStore(s => s.exitSpatialXr);

    const [panelOpen, setPanelOpen] = useState(false);
    const [isSpatialDragging, setIsSpatialDragging] = useState(false);
    const orbitControlsRef = useRef<{ enabled: boolean } | null>(null);
    const stepQueuePageRef = useRef<((dir: -1 | 1) => boolean) | null>(null);
    const secondaryBackRef = useRef<(() => void) | null>(null);
    const gripDragBarRef = useRef<((origin: THREE.Vector3, dir: THREE.Vector3, phase: 'start' | 'move' | 'end' | 'cancel') => void) | null>(null);

    useEffect(() => {
        if (xrMode === 'none') {
            setPanelOpen(false);
            setIsSpatialDragging(false);
            return undefined;
        }
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
            const target = e.target as HTMLElement | null;
            if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
                return;
            }
            if (e.key === 'r' || e.key === 'R') {
                e.preventDefault();
                recenterSpatialView();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [xrMode, recenterSpatialView]);

    const isActive = xrMode !== 'none';
    const tunedVisualizerProps = useMemo(
        () => ({
            ...applyVisualizerTuning(
                visualizerProps.mode,
                visualizerProps,
                visualizerProps.visualizerTunings,
            ),
            mode: visualizerProps.mode,
        }),
        [visualizerProps],
    );
    const theme = tunedVisualizerProps.theme;
    const accent = theme.primaryColor || theme.accentColor || '#38bdf8';
    // Micro-OLED 纯黑护眼底色：彻底隔绝日间主题白底 (#f5f5f4) 在进入/切换 VR 帧时的闪白致盲
    const containerBackground = '#000000';

    const handleSeekRatio = (ratio01: number) => {
        const dur = Math.max(0, visualizerProps.duration || 0);
        if (dur > 0) {
            onSeekTime(dur * Math.min(1, Math.max(0, ratio01)));
        }
    };

    return (
        <div
            data-spatial-xr-root="true"
            className="fixed inset-0"
            style={isActive ? {
                visibility: 'visible',
                opacity: 1,
                pointerEvents: 'auto',
                touchAction: 'none',
                zIndex: 1200,
                background: containerBackground,
            } : {
                visibility: 'hidden',
                opacity: 0,
                pointerEvents: 'none',
                zIndex: -1,
            }}
        >
            <Canvas
                style={{ touchAction: 'none' }}
                dpr={isActive ? [1, 1.5] : 0.2}
                frameloop={isActive ? 'always' : 'demand'}
                camera={{ position: [0, 1.55, 0.01], fov: 65, near: 0.05, far: 180 }}
                gl={{
                    alpha: false,
                    antialias: true,
                    powerPreference: 'high-performance',
                    [SPATIAL_XR_PRESENTER_FLAG]: true,
                } as unknown as THREE.WebGLRendererParameters}
            >
                <XrSessionBridge
                    activeSession={activeSession}
                    backgroundColor={containerBackground}
                />

                {isActive && (
                    <React.Suspense fallback={null}>
                        <SpatialCloudCrystalEnvironment
                            theme={theme}
                            isDaylight={isDaylight}
                            audioPower={visualizerProps.audioPower}
                            audioBands={visualizerProps.audioBands}
                            calmDim={visualizerProps.mode === 'still' || visualizerProps.mode === 'lumiere'}
                            visualizerMode={visualizerProps.mode}
                            paused={Boolean(visualizerProps.paused)}
                            staticMode={Boolean(visualizerProps.staticMode)}
                            songKey={
                                currentSong?.id != null
                                    ? String(currentSong.id)
                                    : `${visualizerProps.songTitle ?? ''}|${visualizerProps.seed ?? ''}`
                            }
                        />

                        <SpatialXrInputProvider
                            accentColor={accent}
                            onDragActiveChange={(dragging) => {
                                if (orbitControlsRef.current) {
                                    orbitControlsRef.current.enabled = !dragging;
                                }
                                setIsSpatialDragging(dragging);
                            }}
                            onPrimaryButtonPress={onTogglePlay}
                            onSecondaryButtonPress={() => {
                                if (secondaryBackRef.current) {
                                    secondaryBackRef.current();
                                } else {
                                    setPanelOpen(v => !v);
                                }
                            }}
                            onRecenterPress={recenterSpatialView}
                            onGripRayDrag={(origin, dir, phase) => {
                                gripDragBarRef.current?.(origin, dir, phase);
                            }}
                            onThumbstickStepX={(dir) => {
                                const dur = Math.max(0, visualizerProps.duration || 0);
                                if (dur > 0) {
                                    const nextSec = Math.min(dur, Math.max(0, visualizerProps.currentTime.get() + dir * 5));
                                    onSeekTime(nextSec);
                                }
                            }}
                            onThumbstickStepY={(dir) => {
                                if (stepQueuePageRef.current?.(dir)) {
                                    return;
                                }
                                const audioStore = useAudioSettingsStore.getState();
                                const nextVol = Math.min(1, Math.max(0, audioStore.volume - dir * 0.06));
                                audioStore.handleSetVolume(Math.round(nextVol * 100) / 100);
                            }}
                        >
                            {/* 世界空间锁定锚定架：支持全俯仰角（平视/仰头/半躺/平躺直视天花板）与水平方位同步平滑回正 */}
                            <SpatialWorldAnchorRig recenterNonce={recenterNonce}>
                                {tunedVisualizerProps.mode === 'diorama' ? (
                                    <SpatialDioramaStage
                                        visualizerProps={tunedVisualizerProps}
                                    />
                                ) : tunedVisualizerProps.mode === 'pendolo' ? (
                                    <SpatialPendoloStage
                                        visualizerProps={tunedVisualizerProps}
                                    />
                                ) : tunedVisualizerProps.mode === 'tessera' ? (
                                    <SpatialTesseraStage
                                        visualizerProps={tunedVisualizerProps}
                                    />
                                ) : tunedVisualizerProps.mode === 'still' ? (
                                    <SpatialStillStage
                                        visualizerProps={tunedVisualizerProps}
                                    />
                                ) : tunedVisualizerProps.mode === 'tilt' ? (
                                    <SpatialTiltStage
                                        visualizerProps={tunedVisualizerProps}
                                    />
                                ) : tunedVisualizerProps.mode === 'classic' ? (
                                    <SpatialClassicStage
                                        visualizerProps={tunedVisualizerProps}
                                    />
                                ) : tunedVisualizerProps.mode === 'partita' ? (
                                    <SpatialPartitaStage
                                        visualizerProps={tunedVisualizerProps}
                                    />
                                ) : tunedVisualizerProps.mode === 'claddagh' ? (
                                    <SpatialCladdaghStage
                                        visualizerProps={tunedVisualizerProps}
                                    />
                                ) : tunedVisualizerProps.mode === 'monet' ? (
                                    <SpatialMonetStage
                                        visualizerProps={tunedVisualizerProps}
                                    />
                                ) : tunedVisualizerProps.mode === 'lumiere' ? (
                                    <SpatialLumiereStage
                                        visualizerProps={tunedVisualizerProps}
                                    />
                                ) : tunedVisualizerProps.mode === 'cappella' ? (
                                    <SpatialCappellaStage
                                        visualizerProps={tunedVisualizerProps}
                                    />
                                ) : tunedVisualizerProps.mode === 'cadenza' ? (
                                    <SpatialCadenzaStage
                                        visualizerProps={tunedVisualizerProps}
                                    />
                                ) : (
                                    <SpatialFoliaStageScreen
                                        visualizerProps={tunedVisualizerProps}
                                    />
                                )}

                                <SpatialHarmonyOverlay3D
                                    currentTime={tunedVisualizerProps.currentTime}
                                    lines={tunedVisualizerProps.lines}
                                    showText={tunedVisualizerProps.showText ?? true}
                                    theme={theme}
                                    subtitleTheme={tunedVisualizerProps.subtitleTheme}
                                    hideTranslationSubtitle={tunedVisualizerProps.hideTranslationSubtitle}
                                    showSubtitleTranslation={tunedVisualizerProps.showSubtitleTranslation}
                                    subtitleContentMode={tunedVisualizerProps.subtitleContentMode}
                                    showHarmonySubtitle={tunedVisualizerProps.showHarmonySubtitle}
                                    harmonySubtitleBackground={tunedVisualizerProps.harmonySubtitleBackground}
                                    subtitleFontScale={tunedVisualizerProps.subtitleFontScale}
                                />

                                <SpatialFoliaChrome3D
                                    theme={theme}
                                    isDaylight={isDaylight}
                                    visualizerMode={visualizerProps.mode}
                                    songTitle={visualizerProps.songTitle}
                                    songArtist={visualizerProps.songArtist}
                                    coverUrl={visualizerProps.coverUrl}
                                    paused={Boolean(visualizerProps.paused)}
                                    currentTime={visualizerProps.currentTime}
                                    duration={visualizerProps.duration || 0}
                                    lines={visualizerProps.lines}
                                    currentLineIndex={visualizerProps.currentLineIndex}
                                    loopMode={loopMode}
                                    queue={queue}
                                    currentSongId={currentSong?.id ?? null}
                                    panelOpen={panelOpen}
                                    onTogglePanel={() => setPanelOpen(v => !v)}
                                    stepQueuePageRef={stepQueuePageRef}
                                    secondaryBackRef={secondaryBackRef}
                                    gripDragBarRef={gripDragBarRef}
                                    recenterNonce={recenterNonce}
                                    onTogglePlay={onTogglePlay}
                                    onPrevTrack={onPrevTrack}
                                    onNextTrack={onNextTrack}
                                    onSeekRatio={handleSeekRatio}
                                    onSeekTime={onSeekTime}
                                    onToggleLoop={onToggleLoop}
                                    onSetVisualizerMode={onSetVisualizerMode}
                                    onRecenter={recenterSpatialView}
                                    onSelectSong={onSelectSong}
                                    onExitXr={() => { void exitSpatialXr(); }}
                                />
                            </SpatialWorldAnchorRig>
                        </SpatialXrInputProvider>

                        {xrMode === 'preview-3d' && (
                            <OrbitControls
                                ref={orbitControlsRef as never}
                                enabled={!isSpatialDragging}
                                target={[0, 1.55, 0]}
                                enablePan={false}
                                enableZoom={false}
                                minDistance={0.01}
                                maxDistance={0.01}
                                rotateSpeed={-0.55}
                                minPolarAngle={Math.PI * 0.04}
                                maxPolarAngle={Math.PI * 0.96}
                            />
                        )}
                    </React.Suspense>
                )}
            </Canvas>

            {isActive && xrMode === 'preview-3d' && isInsidePicoStandaloneApk() && (
                <div className="fixed top-3 right-4 z-[1250] flex items-center gap-2">
                    {onLaunchPico360Vr && (
                        <button
                            type="button"
                            onClick={onLaunchPico360Vr}
                            className="rounded-full border border-sky-400/40 bg-sky-500/90 px-4 py-1.5 text-xs font-medium text-white shadow-lg backdrop-blur-md transition hover:bg-sky-400"
                        >
                            唤起 PICO 真 360° 全景舞台
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => { void exitSpatialXr(); }}
                        className="rounded-full border border-white/15 bg-zinc-900/85 px-3 py-1.5 text-xs text-zinc-200 shadow-lg backdrop-blur-md transition hover:bg-zinc-800"
                    >
                        退出 3D 预览
                    </button>
                </div>
            )}
        </div>
    );
};
