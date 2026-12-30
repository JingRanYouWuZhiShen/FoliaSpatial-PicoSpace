// src/spatial/picoApkBridge.ts
// PICO Space 独立运行 APK 双模桥接层：
// 1. 识别当前页面是运行在 APK 内嵌空间窗口 (window.PicoApkBridge) 还是 PICO 空间浏览器 (http://localhost:15173)。
// 2. 通过本机 127.0.0.1:15173 服务在 APK 空间窗口与 PICO 空间浏览器之间自动同步本地无损曲目/伴生逐字歌词（含头显 /sdcard/Music 目录）。
// 3. 一键保存当前播放曲目、进度、歌词样式与 VR 背景并唤起 PICO 空间引擎进入真 360° 双目 WebXR 全景舞台。

import { getLocalSongs } from '../services/db';
import { importDirectoryHandle } from '../services/localMusicService';
import { buildLocalQueue } from '../services/playbackAdapters';
import { setStatusMessage } from '../stores/useStatusMessageStore';
import type { LocalSong, SongResult, VisualizerMode } from '../types';
import { SPATIAL_OPFS_LIBRARY_FOLDER, writeBlobToOpfsFile } from './picoOpfsPicker';
import { type SpatialVrBackgroundMode, usePicoSpatialStore } from './usePicoSpatialStore';

export interface NativePicoApkBridge {
    isStandaloneApk: () => boolean;
    getLocalServerBaseUrl: () => string;
    hasMediaPermission?: () => boolean;
    requestMediaPermission?: () => void;
    openInPicoXrBrowser: (pathOrUrl?: string) => boolean;
}

export interface PicoXrHandoffPayload {
    songId: string | number | null;
    songName: string;
    songArtist: string;
    localFileName?: string | null;
    onlineSong?: SongResult | null;
    currentTimeSec: number;
    visualizerMode: VisualizerMode;
    vrBackgroundMode: SpatialVrBackgroundMode;
    wasPlaying: boolean;
    savedAtMs?: number;
}

interface SharedRemoteFileEntry {
    source: 'shared' | 'sdcard_music';
    path: string;
    size: number;
    lastModified: number;
}

declare global {
    interface Window {
        PicoApkBridge?: NativePicoApkBridge;
        __foliaTriggerPicoXrHandoff?: () => void;
        __foliaSyncPicoSharedLibrary?: (interactive?: boolean) => Promise<number>;
    }
}

const SHARED_SYNC_MANIFEST_KEY = 'folia_pico_shared_sync_manifest_v1';

let localEngineDetectedCache: boolean | null = null;
let syncInFlight: Promise<number> | null = null;

export const getNativePicoApkBridge = (): NativePicoApkBridge | null => {
    if (typeof window === 'undefined') return null;
    return window.PicoApkBridge ?? null;
};

export const isInsidePicoStandaloneApk = (): boolean => {
    const bridge = getNativePicoApkBridge();
    if (!bridge) return false;
    try {
        return Boolean(bridge.isStandaloneApk());
    } catch {
        return true;
    }
};

export const checkPicoLocalEngineActive = async (): Promise<boolean> => {
    if (isInsidePicoStandaloneApk()) {
        localEngineDetectedCache = true;
        return true;
    }
    if (localEngineDetectedCache !== null) {
        return localEngineDetectedCache;
    }
    if (typeof window === 'undefined') return false;
    const host = window.location.hostname;
    if (host !== 'localhost' && host !== '127.0.0.1') {
        localEngineDetectedCache = false;
        return false;
    }
    try {
        const res = await fetch('/api/pico-apk/health', { cache: 'no-store' });
        if (!res.ok) {
            localEngineDetectedCache = false;
            return false;
        }
        const data = (await res.json()) as { ok?: boolean; app?: string };
        localEngineDetectedCache = Boolean(data?.ok && data?.app === 'folia-spatial-pico-apk');
        return localEngineDetectedCache;
    } catch {
        localEngineDetectedCache = false;
        return false;
    }
};

/**
 * 将用户在 OPFS 导入选择器中挑中的音频/逐字歌词/封面镜像写入本机 APK 共享目录，
 * 以便从空间窗口一键切换至 PICO 空间浏览器真 360° VR 时无需二次导入。
 */
export const mirrorFilesToPicoSharedLibrary = async (
    files: ReadonlyArray<{ relPath: string; blob: Blob }>,
): Promise<void> => {
    if (files.length === 0) return;
    if (!(await checkPicoLocalEngineActive())) return;

    for (const item of files) {
        try {
            await fetch(`/api/pico-apk/shared-file?path=${encodeURIComponent(item.relPath)}`, {
                method: 'PUT',
                body: item.blob,
            });
        } catch (err) {
            console.warn('[PicoApkBridge] Mirroring shared file failed:', item.relPath, err);
        }
    }
};

const loadSyncManifest = (): Record<string, string> => {
    if (typeof window === 'undefined') return {};
    try {
        const raw = window.localStorage.getItem(SHARED_SYNC_MANIFEST_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === 'object') {
            return parsed as Record<string, string>;
        }
    } catch {
        // Ignore malformed cache
    }
    return {};
};

const saveSyncManifest = (manifest: Record<string, string>): void => {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(SHARED_SYNC_MANIFEST_KEY, JSON.stringify(manifest));
    } catch {
        // Ignore quota errors
    }
};

/**
 * 从本机 APK 引擎拉取共享曲库与头显 `/sdcard/Music` 中的新增曲目及伴生逐字歌词写入当前容器 OPFS 并刷新本地曲库。
 */
export const syncPicoSharedLibraryToOpfs = async (options: {
    interactive?: boolean;
    onRefreshLocalSongs?: () => Promise<void> | void;
} = {}): Promise<number> => {
    if (syncInFlight) return syncInFlight;

    const task = (async (): Promise<number> => {
        if (typeof navigator === 'undefined' || typeof navigator.storage?.getDirectory !== 'function') {
            return 0;
        }
        if (!(await checkPicoLocalEngineActive())) {
            return 0;
        }

        try {
            const res = await fetch('/api/pico-apk/shared-files', { cache: 'no-store' });
            if (!res.ok) return 0;
            const payload = (await res.json()) as { ok?: boolean; files?: SharedRemoteFileEntry[] };
            const remoteFiles = Array.isArray(payload?.files) ? payload.files : [];
            if (remoteFiles.length === 0) {
                if (options.interactive) {
                    setStatusMessage({ type: 'info', text: '头显共享曲库与 Music 目录暂无新音频文件' });
                }
                return 0;
            }

            const existingLocalSongs = await getLocalSongs();
            const manifest = loadSyncManifest();
            // If user cleared IndexedDB local songs, force full re-sync regardless of manifest
            const forceAll = existingLocalSongs.length === 0;

            const toDownload: SharedRemoteFileEntry[] = [];
            for (const entry of remoteFiles) {
                const key = `${entry.source}:${entry.path}`;
                const sig = `${entry.size}:${entry.lastModified}`;
                if (forceAll || manifest[key] !== sig) {
                    toDownload.push(entry);
                }
            }

            if (toDownload.length === 0) {
                if (options.interactive) {
                    setStatusMessage({
                        type: 'success',
                        text: `头显曲库已是最新（共 ${remoteFiles.length} 个媒体/歌词文件）`,
                    });
                }
                return 0;
            }

            if (options.interactive) {
                setStatusMessage({
                    type: 'info',
                    text: `正在同步头显本地曲库（${toDownload.length} 个文件）...`,
                });
            }

            const opfsRoot = await navigator.storage.getDirectory();
            const targetDir = await opfsRoot.getDirectoryHandle(SPATIAL_OPFS_LIBRARY_FOLDER, { create: true });

            let writtenCount = 0;
            for (const entry of toDownload) {
                const fileRes = await fetch(
                    `/api/pico-apk/shared-file?source=${encodeURIComponent(entry.source)}&path=${encodeURIComponent(entry.path)}`,
                );
                if (!fileRes.ok) continue;
                const blob = await fileRes.blob();
                const destRel = entry.source === 'sdcard_music' ? `PicoMusic/${entry.path}` : entry.path;
                await writeBlobToOpfsFile(targetDir, destRel, blob);
                manifest[`${entry.source}:${entry.path}`] = `${entry.size}:${entry.lastModified}`;
                writtenCount += 1;
            }

            if (writtenCount > 0) {
                saveSyncManifest(manifest);
                const imported = await importDirectoryHandle(targetDir);
                await options.onRefreshLocalSongs?.();
                if (options.interactive || imported.length > 0) {
                    setStatusMessage({
                        type: 'success',
                        text: `已同步头显本地曲库（${imported.length} 首曲目）`,
                    });
                }
                return imported.length;
            }
            return 0;
        } catch (err) {
            console.warn('[PicoApkBridge] Shared library sync error:', err);
            return 0;
        }
    })();

    syncInFlight = task.finally(() => {
        syncInFlight = null;
    });
    return syncInFlight;
};

/**
 * 从 APK 空间窗口保存播放状态快照并唤起 PICO 空间浏览器打开真 360° 全景舞台。
 */
export const launchTrue360VrFromApk = async (params: {
    currentSong: SongResult | null;
    localSongs: LocalSong[];
    currentTimeSec: number;
    paused: boolean;
    visualizerMode: VisualizerMode;
    onPauseInShell?: () => void;
}): Promise<boolean> => {
    const bridge = getNativePicoApkBridge();
    const { currentSong, localSongs, currentTimeSec, paused, visualizerMode, onPauseInShell } = params;

    if (!paused) {
        onPauseInShell?.();
    }

    let matchedLocalFileName: string | null = null;
    if (currentSong) {
        const localMatch = localSongs.find(
            ls => String(ls.id) === String(currentSong.id) || ls.title === currentSong.name,
        );
        if (localMatch) {
            matchedLocalFileName = localMatch.fileName;
        }
    }

    const handoffPayload: PicoXrHandoffPayload = {
        songId: currentSong?.id ?? null,
        songName: currentSong?.name ?? '',
        songArtist: currentSong?.artists?.map(a => a.name).filter(Boolean).join(' / ') ?? '',
        localFileName: matchedLocalFileName,
        onlineSong: matchedLocalFileName ? null : currentSong,
        currentTimeSec: Number.isFinite(currentTimeSec) ? Math.max(0, currentTimeSec) : 0,
        visualizerMode,
        vrBackgroundMode: usePicoSpatialStore.getState().vrBackgroundMode,
        wasPlaying: !paused,
    };

    try {
        await fetch('/api/pico-apk/handoff', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(handoffPayload),
        });
    } catch (err) {
        console.warn('[PicoApkBridge] Failed saving handoff snapshot:', err);
    }

    if (bridge) {
        return bridge.openInPicoXrBrowser('/?pico_handoff=1');
    }
    window.open('/?pico_handoff=1', '_blank', 'noopener');
    return true;
};

/**
 * 在 PICO 空间浏览器打开 `/?pico_handoff=1` 时拉取并应用来自 APK 窗口的曲目与舞台快照。
 */
export const consumePicoXrHandoffIfPresent = async (callbacks: {
    onRefreshLocalSongs?: () => Promise<void> | void;
    onSetVisualizerMode: (mode: VisualizerMode) => void;
    onPlaySong: (song: SongResult, queue?: SongResult[]) => Promise<void> | void;
    onSeekTime: (timeSec: number) => void;
}): Promise<PicoXrHandoffPayload | null> => {
    if (typeof window === 'undefined') return null;
    const url = new URL(window.location.href);
    if (url.searchParams.get('pico_handoff') !== '1') {
        return null;
    }

    // Remove query parameter so refreshing does not re-trigger the handoff overlay
    url.searchParams.delete('pico_handoff');
    window.history.replaceState({}, '', url.pathname + url.search + url.hash);

    // Ensure shared local files from APK or /sdcard/Music are synced into Browser OPFS first
    await syncPicoSharedLibraryToOpfs({
        interactive: false,
        onRefreshLocalSongs: callbacks.onRefreshLocalSongs,
    });

    try {
        const res = await fetch('/api/pico-apk/handoff', { cache: 'no-store' });
        if (!res.ok) return null;
        const body = (await res.json()) as { handoff?: PicoXrHandoffPayload | null };
        const handoff = body?.handoff ?? null;
        if (!handoff) return null;

        void fetch('/api/pico-apk/handoff', { method: 'DELETE' }).catch(() => {});

        if (handoff.vrBackgroundMode) {
            usePicoSpatialStore.getState().setVrBackgroundMode(handoff.vrBackgroundMode);
        }
        if (handoff.visualizerMode) {
            callbacks.onSetVisualizerMode(handoff.visualizerMode);
        }

        if (handoff.localFileName || handoff.songName) {
            const freshLocals = await getLocalSongs();
            const localQueue = buildLocalQueue(freshLocals);
            const matchedIdx = freshLocals.findIndex(
                ls =>
                    (handoff.localFileName && ls.fileName === handoff.localFileName)
                    || (handoff.songId != null && String(ls.id) === String(handoff.songId))
                    || (handoff.songName && ls.title === handoff.songName),
            );
            if (matchedIdx >= 0 && localQueue[matchedIdx]) {
                await callbacks.onPlaySong(localQueue[matchedIdx]!, localQueue);
                if (handoff.currentTimeSec > 0.3) {
                    window.setTimeout(() => callbacks.onSeekTime(handoff.currentTimeSec), 350);
                }
                return handoff;
            }
        }

        if (handoff.onlineSong) {
            await callbacks.onPlaySong(handoff.onlineSong, [handoff.onlineSong]);
            if (handoff.currentTimeSec > 0.3) {
                window.setTimeout(() => callbacks.onSeekTime(handoff.currentTimeSec), 450);
            }
        }

        return handoff;
    } catch (err) {
        console.warn('[PicoApkBridge] Failed consuming handoff snapshot:', err);
        return null;
    }
};
