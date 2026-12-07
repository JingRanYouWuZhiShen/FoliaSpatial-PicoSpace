import React, { useEffect } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import type { SongResult, VisualizerMode } from '../types';
import { SpatialXrInputProvider } from './SpatialXrInputSystem';
import { SpatialDioramaStage } from './SpatialDioramaStage';
import {
    SpatialMoodEnvironment,
    SpatialMultiThemeLyricStage,
} from './SpatialMultiThemeStages';
import { SpatialXrHudAndShelf } from './SpatialXrHudAndShelf';
import {
    SPATIAL_STAGE_THEMES,
    type SpatialStageThemeId,
    usePicoSpatialStore,
} from './usePicoSpatialStore';

// src/spatial/SpatialXrTheatre.tsx
// Folia Route A (PICO OS 6) 全景 3D WebXR 舞台总容器：
// 绑定 XRSession <-> Three.js WebGLRenderer (gl.xr)，承载防眩晕 3D 镜台 (Diorama)、
// 多主题 3D 歌词舞台、360° 封面流光天球 / MR 真实房间透视、眼动+捏合近场全息操控台与侧翼弧形唱片架。

const XrSessionBridge: React.FC<{
    activeSession: XRSession | null;
    mrPassthrough: boolean;
}> = ({ activeSession, mrPassthrough }) => {
    const { gl } = useThree();

    useEffect(() => {
        if (mrPassthrough) {
            gl.setClearColor(0x000000, 0);
        } else {
            gl.setClearColor(0x050712, 1);
        }
    }, [gl, mrPassthrough]);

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

    return null;
};

export interface SpatialXrTheatreProps {
    visualizerProps: VisualizerSharedProps;
    queue: SongResult[];
    currentSong: SongResult | null;
    onTogglePlay: () => void;
    onPrevTrack: () => void;
    onNextTrack: () => void;
    onSeekTime: (timeSec: number) => void;
    onSelectSong: (song: SongResult) => void;
    onChangeFoliaVisualizerMode: (mode: VisualizerMode) => void;
}

export const SpatialXrTheatre: React.FC<SpatialXrTheatreProps> = ({
    visualizerProps,
    queue,
    currentSong,
    onTogglePlay,
    onPrevTrack,
    onNextTrack,
    onSeekTime,
    onSelectSong,
    onChangeFoliaVisualizerMode,
}) => {
    const xrMode = usePicoSpatialStore(s => s.xrMode);
    const activeSession = usePicoSpatialStore(s => s.activeSession);
    const spatialTheme = usePicoSpatialStore(s => s.spatialTheme);
    const comfortMode = usePicoSpatialStore(s => s.comfortMode);
    const mrPassthroughPreview = usePicoSpatialStore(s => s.mrPassthroughPreview);
    const setSpatialTheme = usePicoSpatialStore(s => s.setSpatialTheme);
    const toggleComfortMode = usePicoSpatialStore(s => s.toggleComfortMode);
    const exitSpatialStage = usePicoSpatialStore(s => s.exitSpatialStage);

    if (xrMode === 'none') return null;

    const isMrMode = xrMode === 'immersive-ar' || mrPassthroughPreview;
    const theme = visualizerProps.theme;
    const accent = theme.accentColor || theme.primaryColor || '#38bdf8';

    const handleSelectSpatialTheme = (nextTheme: SpatialStageThemeId) => {
        setSpatialTheme(nextTheme);
        const def = SPATIAL_STAGE_THEMES.find(item => item.id === nextTheme);
        if (def) {
            onChangeFoliaVisualizerMode(def.foliaMode);
        }
    };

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
                    ? 'radial-gradient(circle at 50% 40%, rgba(15, 23, 42, 0.28), rgba(2, 6, 23, 0.42))'
                    : theme.backgroundColor || '#050712',
                backdropFilter: isMrMode ? 'blur(2px)' : undefined,
            }}
        >
            <Canvas
                camera={{ position: [0, 1.55, 0.25], fov: 65, near: 0.04, far: 90 }}
                gl={{ alpha: true, antialias: true, powerPreference: 'high-performance' }}
            >
                <XrSessionBridge activeSession={activeSession} mrPassthrough={isMrMode} />

                <ambientLight intensity={0.78} />
                <pointLight position={[0, 2.6, -1.6]} intensity={2.4} color={accent} distance={14} />
                <pointLight position={[-2.2, 1.5, -1.2]} intensity={1.4} color={theme.primaryColor} distance={10} />

                <SpatialXrInputProvider accentColor={accent}>
                    {/* 1. 360° 封面流光天球 / MR 透明房间与地平线参考环 */}
                    <SpatialMoodEnvironment
                        visualizerProps={visualizerProps}
                        mrPassthrough={isMrMode}
                    />

                    {/* 2. 核心 3D 歌词舞台：原版 3D 镜台 (Diorama) 防眩晕反向走廊 vs 多主题 3D 空间排版 */}
                    {spatialTheme === 'diorama' ? (
                        <SpatialDioramaStage
                            visualizerProps={visualizerProps}
                            comfortMode={comfortMode}
                            mrPassthrough={isMrMode}
                        />
                    ) : (
                        <SpatialMultiThemeLyricStage
                            themeId={spatialTheme}
                            visualizerProps={visualizerProps}
                        />
                    )}

                    {/* 3. 近场 0.85m 眼手全息播控台 & 侧翼 1.78m 弧形 3D 队列唱片架 */}
                    <SpatialXrHudAndShelf
                        theme={theme}
                        songTitle={visualizerProps.songTitle}
                        songArtist={visualizerProps.songArtist}
                        paused={Boolean(visualizerProps.paused)}
                        currentTime={visualizerProps.currentTime}
                        duration={visualizerProps.duration || 0}
                        spatialTheme={spatialTheme}
                        comfortMode={comfortMode}
                        queue={queue}
                        currentSongId={currentSong?.id ?? null}
                        onTogglePlay={onTogglePlay}
                        onPrevTrack={onPrevTrack}
                        onNextTrack={onNextTrack}
                        onSeekRatio={handleSeekRatio}
                        onSelectSpatialTheme={handleSelectSpatialTheme}
                        onToggleComfortMode={toggleComfortMode}
                        onSelectSong={onSelectSong}
                        onExitXr={() => { void exitSpatialStage(); }}
                    />
                </SpatialXrInputProvider>

                {/* 桌面 / 共享空间 3D 预览模式下支持鼠标自由环视 360° 全景舞台 */}
                {xrMode === 'preview-3d' && (
                    <OrbitControls
                        target={[0, 1.55, -2.2]}
                        enablePan={false}
                        minDistance={0.15}
                        maxDistance={3.2}
                        maxPolarAngle={Math.PI * 0.75}
                    />
                )}
            </Canvas>
        </div>
    );
};
