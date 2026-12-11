import React, { useEffect } from 'react';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import { buildLocalQueue } from '../services/playbackAdapters';
import { closeSettings } from '../stores/useSettingsModalStore';
import type { LocalSong, SongResult, StageLoopMode, VisualizerMode } from '../types';
import { SpatialXrTheatre } from './SpatialXrTheatre';
import { useIsXrHeadsetBrowser } from './picoBrowserDetect';
import { usePicoSpatialStore } from './usePicoSpatialStore';
import { installXrTouchTapBridge } from './xrTouchTapBridge';

// src/spatial/PicoSpatialHost.tsx
// Folia 主应用与 PICO Space Pro (PICO OS 6) Route A WebXR 舞台的唯一挂载点。
// 2D 窗口模式下零额外 DOM，保持原版 Folia 界面 100% 纯净。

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
}) => {
    const detectCapabilities = usePicoSpatialStore(s => s.detectCapabilities);
    const setOnBeforeEnterSpatial = usePicoSpatialStore(s => s.setOnBeforeEnterSpatial);
    const isXrBrowser = useIsXrHeadsetBrowser();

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

    const effectiveQueue = queue.length > 0 ? queue : buildLocalQueue(localSongs);

    return (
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
        />
    );
};
