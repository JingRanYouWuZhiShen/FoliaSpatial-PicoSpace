// src/spatial/xrAnimationFrameRelay.ts
// WebXR 沉浸会话期间，Chromium 会暂停 window.requestAnimationFrame，导致 Folia 的播放时钟、
// 音频频谱分析与 2D/WebGL 可视化画布停帧。
// 本模块自应用启动起轻量追踪所有 pending 的 RAF 回调；在进入 WebXR 会话瞬间将所有在途循环无缝迁移至
// WebXR useFrame 中同步 flush，退出会话时原样交还原生 RAF，杜绝任何已调度循环在进入 XR 时被冻结。

interface TrackedRafEntry {
    callback: FrameRequestCallback;
    nativeId: number | null;
}

let installed = false;
let relayEnabled = false;
let nextRelayId = 1_000_000;
let nativeRaf: typeof window.requestAnimationFrame | null = null;
let nativeCaf: typeof window.cancelAnimationFrame | null = null;

const pendingCallbacks = new Map<number, TrackedRafEntry>();

const scheduleNativeEntry = (id: number, entry: TrackedRafEntry): void => {
    if (!nativeRaf) return;
    entry.nativeId = nativeRaf((ts: number) => {
        const current = pendingCallbacks.get(id);
        if (!current) return;
        pendingCallbacks.delete(id);
        current.nativeId = null;
        current.callback(ts);
    });
};

export const installXrAnimationFrameRelay = (): void => {
    if (installed || typeof window === 'undefined') return;
    nativeRaf = window.requestAnimationFrame.bind(window);
    nativeCaf = window.cancelAnimationFrame.bind(window);
    installed = true;

    window.requestAnimationFrame = (callback: FrameRequestCallback): number => {
        const id = nextRelayId++;
        const entry: TrackedRafEntry = { callback, nativeId: null };
        pendingCallbacks.set(id, entry);
        if (!relayEnabled) {
            scheduleNativeEntry(id, entry);
        }
        return id;
    };

    window.cancelAnimationFrame = (id: number): void => {
        const entry = pendingCallbacks.get(id);
        if (entry) {
            pendingCallbacks.delete(id);
            if (entry.nativeId !== null) {
                nativeCaf?.(entry.nativeId);
                entry.nativeId = null;
            }
            return;
        }
        nativeCaf?.(id);
    };
};

export const enableXrAnimationFrameRelay = (): void => {
    installXrAnimationFrameRelay();
    if (relayEnabled || typeof window === 'undefined') return;
    relayEnabled = true;

    pendingCallbacks.forEach((entry) => {
        if (entry.nativeId !== null) {
            nativeCaf?.(entry.nativeId);
            entry.nativeId = null;
        }
    });
};

export const flushXrAnimationFrames = (nowMs: number): void => {
    if (!relayEnabled || pendingCallbacks.size === 0) return;

    const batch = Array.from(pendingCallbacks.entries());
    pendingCallbacks.clear();

    for (let i = 0; i < batch.length; i += 1) {
        const [, entry] = batch[i];
        try {
            entry.callback(nowMs);
        } catch (error) {
            console.error('[PicoSpatial] Error inside relayed animation frame:', error);
        }
    }
};

export const disableXrAnimationFrameRelay = (): void => {
    if (!relayEnabled || typeof window === 'undefined') return;
    relayEnabled = false;

    if (nativeRaf) {
        pendingCallbacks.forEach((entry, id) => {
            if (entry.nativeId === null) {
                scheduleNativeEntry(id, entry);
            }
        });
    } else {
        pendingCallbacks.clear();
    }
};
