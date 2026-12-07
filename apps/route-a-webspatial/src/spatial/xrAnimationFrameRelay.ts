// src/spatial/xrAnimationFrameRelay.ts
// WebXR 沉浸会话期间，Chromium 会暂停 window.requestAnimationFrame，导致 Folia 的播放时钟、
// 音频频谱分析与 2D/WebGL 可视化画布停帧。
// 本模块仅在 gl.xr.isPresenting 为真期间接管 window.requestAnimationFrame，
// 并在 WebXR useFrame 中同步 flush，确保音频桥与全部 Folia 原版可视化在 VR/MR 中持续流畅运行。

let relayEnabled = false;
let nextRelayId = 1_000_000;
let nativeRaf: typeof window.requestAnimationFrame | null = null;
let nativeCaf: typeof window.cancelAnimationFrame | null = null;

const queuedCallbacks = new Map<number, FrameRequestCallback>();

export const enableXrAnimationFrameRelay = (): void => {
    if (relayEnabled || typeof window === 'undefined') return;
    nativeRaf = window.requestAnimationFrame.bind(window);
    nativeCaf = window.cancelAnimationFrame.bind(window);
    relayEnabled = true;

    window.requestAnimationFrame = (callback: FrameRequestCallback): number => {
        const id = nextRelayId++;
        queuedCallbacks.set(id, callback);
        return id;
    };

    window.cancelAnimationFrame = (id: number): void => {
        if (queuedCallbacks.delete(id)) {
            return;
        }
        nativeCaf?.(id);
    };
};

export const flushXrAnimationFrames = (nowMs: number): void => {
    if (!relayEnabled || queuedCallbacks.size === 0) return;

    const batch = Array.from(queuedCallbacks.entries());
    queuedCallbacks.clear();

    for (let i = 0; i < batch.length; i += 1) {
        const [, callback] = batch[i];
        try {
            callback(nowMs);
        } catch (error) {
            console.error('[PicoSpatial] Error inside relayed animation frame:', error);
        }
    }
};

export const disableXrAnimationFrameRelay = (): void => {
    if (!relayEnabled || typeof window === 'undefined') return;
    relayEnabled = false;

    const restoredRaf = nativeRaf;
    if (restoredRaf) {
        window.requestAnimationFrame = restoredRaf;
    }
    if (nativeCaf) {
        window.cancelAnimationFrame = nativeCaf;
    }

    if (queuedCallbacks.size > 0 && restoredRaf) {
        const pending = Array.from(queuedCallbacks.values());
        queuedCallbacks.clear();
        for (let i = 0; i < pending.length; i += 1) {
            restoredRaf(pending[i]);
        }
    } else {
        queuedCallbacks.clear();
    }
};
