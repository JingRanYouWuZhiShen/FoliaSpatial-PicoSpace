import React, { useCallback, useEffect } from 'react';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import { importDirectoryHandle } from '../services/localMusicService';
import { buildLocalQueue } from '../services/playbackAdapters';
import { setStatusMessage } from '../stores/useStatusMessageStore';
import type { LocalSong, LyricData, SongResult, UnifiedSong, VisualizerMode } from '../types';
import { generateAndImportSpatialDemoSong } from './picoDemoSongGenerator';
import { pickFilesIntoOpfsFolder } from './picoOpfsPicker';
import { PicoSpatialFloatingDock } from './PicoSpatialFloatingDock';
import { SpatialXrTheatre } from './SpatialXrTheatre';
import {
    type SpatialStageThemeId,
    usePicoSpatialStore,
} from './usePicoSpatialStore';

// src/spatial/PicoSpatialHost.tsx
// Folia 主应用与 PICO Space Pro (PICO OS 6) Route A 空间能力层的唯一聚合挂载点，
// 保持 src/App.tsx 极简干净（遵循 AGENTS.md 模块边界原则）。

export interface PicoSpatialHostProps {
    visualizerProps: VisualizerSharedProps & { mode: VisualizerMode };
    lyrics: LyricData | null;
    queue: SongResult[];
    currentSong: SongResult | null;
    localSongs: LocalSong[];
    onTogglePlay: () => void;
    onPrevTrack: () => void;
    onNextTrack: () => void;
    onSeekTime: (timeSec: number) => void;
    onPlaySong: (song: SongResult, queue?: SongResult[]) => Promise<void> | void;
    onNavigateToPlayer: () => void;
    onSetVisualizerMode: (mode: VisualizerMode) => void;
}

export const PicoSpatialHost: React.FC<PicoSpatialHostProps> = ({
    visualizerProps,
    lyrics,
    queue,
    currentSong,
    localSongs,
    onTogglePlay,
    onPrevTrack,
    onNextTrack,
    onSeekTime,
    onPlaySong,
    onNavigateToPlayer,
    onSetVisualizerMode,
}) => {
    const enterWebXr = usePicoSpatialStore(s => s.enterWebXr);
    const togglePreview3D = usePicoSpatialStore(s => s.togglePreview3D);
    const setSpatialTheme = usePicoSpatialStore(s => s.setSpatialTheme);
    const syncFromFoliaVisualizerMode = usePicoSpatialStore(s => s.syncFromFoliaVisualizerMode);
    const setStatusNote = usePicoSpatialStore(s => s.setStatusNote);

    useEffect(() => {
        syncFromFoliaVisualizerMode(visualizerProps.mode);
    }, [visualizerProps.mode, syncFromFoliaVisualizerMode]);

    const resolveActiveLocalStem = useCallback((): string | null => {
        const localId = (currentSong as UnifiedSong | null)?.localRef?.songId;
        if (!localId) return null;
        const found = localSongs.find(s => s.id === localId);
        if (!found?.fileName) return null;
        return found.fileName.replace(/\.[^.]+$/, '');
    }, [currentSong, localSongs]);

    const handleEnterXr = useCallback((mode: 'immersive-vr' | 'immersive-ar') => {
        onNavigateToPlayer();
        void enterWebXr(mode);
    }, [enterWebXr, onNavigateToPlayer]);

    const handleTogglePreview3D = useCallback(() => {
        onNavigateToPlayer();
        togglePreview3D();
    }, [onNavigateToPlayer, togglePreview3D]);

    const handleImportLocalLossless = useCallback(async () => {
        try {
            const activeStem = resolveActiveLocalStem();
            const opfsDir = await pickFilesIntoOpfsFolder(undefined, activeStem);
            if (!opfsDir) return;

            const imported = await importDirectoryHandle(opfsDir);
            if (imported.length > 0) {
                const unifiedQueue = buildLocalQueue(imported);
                const target = unifiedQueue[unifiedQueue.length - 1] ?? unifiedQueue[0];
                onNavigateToPlayer();
                await onPlaySong(target, unifiedQueue);
                const msg = `已导入并持久化 ${imported.length} 首本地无损曲目（含内嵌封面取色与多格式逐字歌词）`;
                setStatusMessage({ type: 'success', text: msg });
                setStatusNote(msg);
            } else {
                const msg = '已完成伴生歌词/封面写入并刷新本地曲库';
                setStatusMessage({ type: 'info', text: msg });
                setStatusNote(msg);
            }
        } catch (error) {
            const errText = `导入本地无损文件失败: ${(error as Error)?.message || String(error)}`;
            console.error('[PicoSpatial] Import local lossless failed:', error);
            setStatusMessage({ type: 'error', text: errText });
            setStatusNote(errText);
        }
    }, [resolveActiveLocalStem, onNavigateToPlayer, onPlaySong, setStatusNote]);

    const handleLoadSpatialDemoSong = useCallback(async () => {
        try {
            const demoSong = await generateAndImportSpatialDemoSong();
            if (!demoSong) return;
            const unifiedQueue = buildLocalQueue([demoSong]);
            onSetVisualizerMode('diorama');
            setSpatialTheme('diorama');
            onNavigateToPlayer();
            await onPlaySong(unifiedQueue[0], unifiedQueue);
            const msg = '已载入无损 WAV + 动态星云封面 + Apple Music 级逐字双语 TTML 空间演示曲！';
            setStatusMessage({ type: 'success', text: msg });
            setStatusNote(msg);
        } catch (error) {
            const errText = `空间演示曲生成失败: ${(error as Error)?.message || String(error)}`;
            console.error('[PicoSpatial] Demo song generation failed:', error);
            setStatusMessage({ type: 'error', text: errText });
            setStatusNote(errText);
        }
    }, [onNavigateToPlayer, onPlaySong, onSetVisualizerMode, setSpatialTheme, setStatusNote]);

    const handleSelectSpatialTheme = useCallback((themeId: SpatialStageThemeId, foliaMode: VisualizerMode) => {
        setSpatialTheme(themeId);
        onSetVisualizerMode(foliaMode);
    }, [onSetVisualizerMode, setSpatialTheme]);

    const effectiveQueue = queue.length > 0 ? queue : buildLocalQueue(localSongs);

    return (
        <>
            <PicoSpatialFloatingDock
                theme={visualizerProps.theme}
                lyrics={lyrics}
                visualizerMode={visualizerProps.mode}
                localSongCount={localSongs.length}
                onEnterXr={handleEnterXr}
                onTogglePreview3D={handleTogglePreview3D}
                onImportLocalLossless={handleImportLocalLossless}
                onLoadSpatialDemoSong={handleLoadSpatialDemoSong}
                onSelectSpatialTheme={handleSelectSpatialTheme}
            />

            <SpatialXrTheatre
                visualizerProps={visualizerProps}
                queue={effectiveQueue}
                currentSong={currentSong}
                onTogglePlay={onTogglePlay}
                onPrevTrack={onPrevTrack}
                onNextTrack={onNextTrack}
                onSeekTime={onSeekTime}
                onSelectSong={(song) => { void onPlaySong(song, effectiveQueue); }}
                onChangeFoliaVisualizerMode={onSetVisualizerMode}
            />
        </>
    );
};
