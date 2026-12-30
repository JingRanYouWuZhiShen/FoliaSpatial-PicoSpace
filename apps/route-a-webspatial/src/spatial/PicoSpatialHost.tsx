import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import { buildLocalQueue } from '../services/playbackAdapters';
import { closeSettings } from '../stores/useSettingsModalStore';
import type { LocalSong, SongResult, StageLoopMode, VisualizerMode } from '../types';
import { SpatialXrTheatre } from './SpatialXrTheatre';
import {
    consumePicoXrHandoffIfPresent,
    launchTrue360VrFromApk,
    type PicoXrHandoffPayload,
    syncPicoSharedLibraryToOpfs,
} from './picoApkBridge';
import { useIsXrHeadsetBrowser } from './picoBrowserDetect';
import { usePicoSpatialStore } from './usePicoSpatialStore';
import { installXrTouchTapBridge } from './xrTouchTapBridge';

// src/spatial/PicoSpatialHost.tsx
// Folia 主应用与 PICO Space Pro (PICO OS 6) Route A WebXR 舞台及独立 APK 双模接力的唯一挂载点。
// 2D 窗口模式下零额外常驻 DOM，保持原版 Folia 界面 100% 纯净。

export interface PicoSpatialHostProps {
    visualizerProps: VisualizerSharedProps & { mode: VisualizerMode };
    isDaylight: boolean;
    loopMode: StageLoopMode;
    queue: SongResult[];
    currentSong: SongResult | null;
    localSongs: LocalSong[];
    onTogglePlay: () => void;
    onPrevTrack: () => void;
    onNextTrack: () => void;
    onSeekTime: (timeSec: number) => void;
    onToggleLoop: () => void;
    onPlaySong: (song: SongResult, queue?: SongResult[]) => Promise<void> | void;
    onNavigateToPlayer: () => void;
    onSetVisualizerMode: (mode: VisualizerMode) => void;
    onRefreshLocalSongs?: () => Promise<void> | void;
}

export const PicoSpatialHost: React.FC<PicoSpatialHostProps> = ({
    visualizerProps,
    isDaylight,
    loopMode,
    queue,
    currentSong,
    localSongs,
    onTogglePlay,
    onPrevTrack,
    onNextTrack,
    onSeekTime,
    onToggleLoop,
    onPlaySong,
    onNavigateToPlayer,
    onSetVisualizerMode,
    onRefreshLocalSongs,
}) => {
    const detectCapabilities = usePicoSpatialStore(s => s.detectCapabilities);
    const setOnBeforeEnterSpatial = usePicoSpatialStore(s => s.setOnBeforeEnterSpatial);
    const enterSpatialXr = usePicoSpatialStore(s => s.enterSpatialXr);
    const xrMode = usePicoSpatialStore(s => s.xrMode);
    const isXrBrowser = useIsXrHeadsetBrowser();

    const [handoffPrompt, setHandoffPrompt] = useState<PicoXrHandoffPayload | null>(null);
    const handoffInitRef = useRef(false);

    const latestStateRef = useRef({
        currentSong,
        localSongs,
        visualizerProps,
        onTogglePlay,
        onRefreshLocalSongs,
        onSetVisualizerMode,
        onPlaySong,
        onSeekTime,
    });
    latestStateRef.current = {
        currentSong,
        localSongs,
        visualizerProps,
        onTogglePlay,
        onRefreshLocalSongs,
        onSetVisualizerMode,
        onPlaySong,
        onSeekTime,
    };

    useEffect(() => {
        void detectCapabilities();
    }, [detectCapabilities]);

    useEffect(() => {
        if (!isXrBrowser) return undefined;
        return installXrTouchTapBridge();
    }, [isXrBrowser]);

    useEffect(() => {
        setOnBeforeEnterSpatial(() => {
            closeSettings();
            onNavigateToPlayer();
        });
        return () => setOnBeforeEnterSpatial(null);
    }, [onNavigateToPlayer, setOnBeforeEnterSpatial]);

    const handleLaunchPico360Vr = useCallback(() => {
        const snap = latestStateRef.current;
        void launchTrue360VrFromApk({
            currentSong: snap.currentSong,
            localSongs: snap.localSongs,
            currentTimeSec: snap.visualizerProps.currentTime.get(),
            paused: Boolean(snap.visualizerProps.paused),
            visualizerMode: snap.visualizerProps.mode,
            onPauseInShell: snap.onTogglePlay,
        });
    }, []);

    // 注册全局双模桥接句柄供原生 Compose 空间顶栏与设置页一键调用
    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        window.__foliaTriggerPicoXrHandoff = handleLaunchPico360Vr;
        window.__foliaSyncPicoSharedLibrary = (interactive = false) =>
            syncPicoSharedLibraryToOpfs({
                interactive,
                onRefreshLocalSongs: latestStateRef.current.onRefreshLocalSongs,
            });
        return () => {
            delete window.__foliaTriggerPicoXrHandoff;
            delete window.__foliaSyncPicoSharedLibrary;
        };
    }, [handleLaunchPico360Vr]);

    // 启动时自动检查是否来自 APK 一键全景接力 (?pico_handoff=1) 或增量同步本机共享曲库
    useEffect(() => {
        if (handoffInitRef.current) return;
        handoffInitRef.current = true;

        void (async () => {
            const url = typeof window !== 'undefined' ? new URL(window.location.href) : null;
            const isHandoffArrival = url?.searchParams.get('pico_handoff') === '1';

            const consumed = await consumePicoXrHandoffIfPresent({
                onRefreshLocalSongs: () => latestStateRef.current.onRefreshLocalSongs?.(),
                onSetVisualizerMode: (m) => latestStateRef.current.onSetVisualizerMode(m),
                onPlaySong: (s, q) => latestStateRef.current.onPlaySong(s, q),
                onSeekTime: (sec) => latestStateRef.current.onSeekTime(sec),
            });

            if (consumed || isHandoffArrival) {
                setHandoffPrompt(
                    consumed ?? {
                        songId: null,
                        songName: '',
                        songArtist: '',
                        currentTimeSec: 0,
                        visualizerMode: latestStateRef.current.visualizerProps.mode,
                        vrBackgroundMode: usePicoSpatialStore.getState().vrBackgroundMode,
                        wasPlaying: false,
                    },
                );
            } else {
                // 常规启动时静默增量同步头显共享曲库与 /sdcard/Music
                void syncPicoSharedLibraryToOpfs({
                    interactive: false,
                    onRefreshLocalSongs: () => latestStateRef.current.onRefreshLocalSongs?.(),
                });
            }
        })();
    }, []);

    // 进入 XR 后自动收起接力引导层
    useEffect(() => {
        if (xrMode !== 'none' && handoffPrompt) {
            setHandoffPrompt(null);
        }
    }, [xrMode, handoffPrompt]);

    const effectiveQueue = queue.length > 0 ? queue : buildLocalQueue(localSongs);

    return (
        <>
            <SpatialXrTheatre
                visualizerProps={visualizerProps}
                isDaylight={isDaylight}
                loopMode={loopMode}
                queue={effectiveQueue}
                currentSong={currentSong}
                onTogglePlay={onTogglePlay}
                onPrevTrack={onPrevTrack}
                onNextTrack={onNextTrack}
                onSeekTime={onSeekTime}
                onToggleLoop={onToggleLoop}
                onSelectSong={(song) => { void onPlaySong(song, effectiveQueue); }}
                onSetVisualizerMode={onSetVisualizerMode}
                onLaunchPico360Vr={handleLaunchPico360Vr}
            />

            {handoffPrompt && (
                <div
                    className="fixed inset-0 z-[1300] flex items-center justify-center bg-black/80 backdrop-blur-md"
                    onClick={() => {
                        setHandoffPrompt(null);
                        void enterSpatialXr();
                    }}
                >
                    <div
                        className="mx-6 max-w-md rounded-3xl border border-white/15 bg-zinc-900/90 p-7 text-center text-white shadow-2xl"
                        onClick={(e) => {
                            e.stopPropagation();
                            setHandoffPrompt(null);
                            void enterSpatialXr();
                        }}
                    >
                        <div className="mb-2 text-xs font-medium tracking-widest text-sky-400 uppercase">
                            Folia Spatial · PICO 360° WebXR
                        </div>
                        <div className="mb-2 text-xl font-semibold">
                            全景 3D 舞台已准备就绪
                        </div>
                        {handoffPrompt.songName ? (
                            <div className="mb-5 text-sm text-zinc-300">
                                {handoffPrompt.songName}
                                {handoffPrompt.songArtist ? ` — ${handoffPrompt.songArtist}` : ''}
                            </div>
                        ) : (
                            <div className="mb-5 text-sm text-zinc-400">
                                已连接头显本机安全上下文，支持双目 90Hz 全景歌词与眼手追踪
                            </div>
                        )}
                        <button
                            type="button"
                            className="w-full rounded-full bg-sky-500 px-6 py-3 text-sm font-semibold text-white transition hover:bg-sky-400 active:scale-[0.99]"
                            onClick={(e) => {
                                e.stopPropagation();
                                setHandoffPrompt(null);
                                void enterSpatialXr();
                            }}
                        >
                            轻点立即进入 360° 全景 VR 舞台
                        </button>
                        <button
                            type="button"
                            className="mt-3 w-full rounded-full px-4 py-2 text-xs text-zinc-400 transition hover:text-zinc-200"
                            onClick={(e) => {
                                e.stopPropagation();
                                setHandoffPrompt(null);
                            }}
                        >
                            先留在空间窗口浏览曲库
                        </button>
                    </div>
                </div>
            )}
        </>
    );
};
