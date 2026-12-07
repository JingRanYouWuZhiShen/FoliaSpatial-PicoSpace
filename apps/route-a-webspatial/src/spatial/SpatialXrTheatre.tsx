import React, { useEffect } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import type { SongResult, StageLoopMode, VisualizerMode } from '../types';
import { SpatialXrInputProvider } from './SpatialXrInputSystem';
import { SpatialDioramaStage } from './SpatialDioramaStage';
import { SpatialFoliaStageScreen } from './SpatialFoliaStageScreen';
import { SpatialFoliaChrome3D } from './SpatialFoliaChrome3D';
import {
    disableXrAnimationFrameRelay,
    enableXrAnimationFrameRelay,
    flushXrAnimationFrames,
} from './xrAnimationFrameRelay';
import { usePicoSpatialStore } from './usePicoSpatialStore';

// src/spatial/SpatialXrTheatre.tsx
// PICO Space Pro (PICO OS 6) Route A 全景 WebXR 舞台容器：
// 绑定 XRSession <-> WebGLRenderer，驱动 WebXR RAF 中继，
// 按当前 Folia 歌词模式渲染原版 3D 镜台 (Diorama) 或实时投射原版可视化画布，并挂载 Folia 风格 3D 播控条。

const XrSessionBridge: React.FC<{
    activeSession: XRSession | null;
    mrPassthrough: boolean;
    backgroundColor: string;
}> = ({ activeSession, mrPassthrough, backgroundColor }) => {
    const { gl } = useThree();

    useEffect(() => {
        if (mrPassthrough) {
            gl.setClearColor(0x000000, 0);
        } else {
            const color = new THREE.Color(backgroundColor || '#09090b');
            gl.setClearColor(color, 1);
        }
    }, [gl, mrPassthrough, backgroundColor]);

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
        if (!activeSession) return undefined;
        let cancelled = false;

        const attachSession = async () => {
            try {
                const rawCtx = gl.getContext() as WebGLRenderingContext & {
                    makeXRCompatible?: () => Promise<void>;
                };
                if (typeof rawCtx.makeXRCompatible === 'function') {
                    await rawCtx.makeXRCompatible();
                }
                if (cancelled) return;
                gl.xr.enabled = true;
                gl.xr.setReferenceSpaceType('local-floor');
                await gl.xr.setSession(activeSession);
            } catch (error) {
                console.error('[PicoSpatial] Failed to attach XRSession to WebGLRenderer:', error);
            }
        };

        void attachSession();
        return () => {
            cancelled = true;
        };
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
}) => {
    const xrMode = usePicoSpatialStore(s => s.xrMode);
    const activeSession = usePicoSpatialStore(s => s.activeSession);
    const preferredEnv = usePicoSpatialStore(s => s.preferredEnv);
    const mrPassthrough = usePicoSpatialStore(s => s.mrPassthrough);
    const comfortMode = usePicoSpatialStore(s => s.comfortMode);
    const setPreferredEnv = usePicoSpatialStore(s => s.setPreferredEnv);
    const setComfortMode = usePicoSpatialStore(s => s.setComfortMode);
    const exitSpatialXr = usePicoSpatialStore(s => s.exitSpatialXr);

    if (xrMode === 'none') return null;

    const isMrMode = xrMode === 'immersive-ar' || mrPassthrough;
    const theme = visualizerProps.theme;
    const accent = theme.primaryColor || theme.accentColor || '#ffffff';

    const handleSeekRatio = (ratio01: number) => {
        const dur = Math.max(0, visualizerProps.duration || 0);
        if (dur > 0) {
            onSeekTime(dur * Math.min(1, Math.max(0, ratio01)));
        }
    };

    return (
        <div
            className="fixed inset-0 z-[1200]"
            style={{
                background: isMrMode
                    ? 'transparent'
                    : (theme.backgroundColor || '#09090b'),
            }}
        >
            <Canvas
                camera={{ position: [0, 1.55, 0.25], fov: 65, near: 0.04, far: 90 }}
                gl={{ alpha: true, antialias: true, powerPreference: 'high-performance' }}
            >
                <XrSessionBridge
                    activeSession={activeSession}
                    mrPassthrough={isMrMode}
                    backgroundColor={theme.backgroundColor || '#09090b'}
                />

                <SpatialXrInputProvider accentColor={accent}>
                    {visualizerProps.mode === 'diorama' ? (
                        <SpatialDioramaStage
                            visualizerProps={visualizerProps}
                            comfortMode={comfortMode}
                            mrPassthrough={isMrMode}
                        />
                    ) : (
                        <SpatialFoliaStageScreen
                            visualizerProps={visualizerProps}
                            mrPassthrough={isMrMode}
                        />
                    )}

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
                        loopMode={loopMode}
                        preferredEnv={preferredEnv}
                        comfortMode={comfortMode}
                        queue={queue}
                        currentSongId={currentSong?.id ?? null}
                        onTogglePlay={onTogglePlay}
                        onPrevTrack={onPrevTrack}
                        onNextTrack={onNextTrack}
                        onSeekRatio={handleSeekRatio}
                        onToggleLoop={onToggleLoop}
                        onSetVisualizerMode={onSetVisualizerMode}
                        onSelectEnv={setPreferredEnv}
                        onSelectComfortMode={setComfortMode}
                        onSelectSong={onSelectSong}
                        onExitXr={() => { void exitSpatialXr(); }}
                    />
                </SpatialXrInputProvider>

                {xrMode === 'preview-3d' && (
                    <OrbitControls
                        target={[0, 1.48, -2.0]}
                        enablePan={false}
                        minDistance={0.15}
                        maxDistance={2.8}
                        maxPolarAngle={Math.PI * 0.72}
                    />
                )}
            </Canvas>
        </div>
    );
};
