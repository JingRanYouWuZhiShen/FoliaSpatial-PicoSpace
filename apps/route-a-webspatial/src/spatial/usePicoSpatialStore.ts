import { create } from 'zustand';
import type { WebGLRenderer } from 'three';
import type { VisualizerMode } from '../types';
import { markXrHeadsetBrowserConfirmed } from './picoBrowserDetect';
import { enableXrAnimationFrameRelay } from './xrAnimationFrameRelay';

/** 已完成原生纯 3D 空间化、进入 VR 期间无需在后台双开 2D <SceneHost> 的歌词模式集合 */
const NATIVE_SPATIAL_3D_MODES = new Set<VisualizerMode>([
    'diorama',
    'pendolo',
    'tessera',
    'still',
    'tilt',
    'classic',
    'partita',
    'claddagh',
    'monet',
    'lumiere',
    'cappella',
    'cadenza',
]);

export const isNativeSpatial3DMode = (mode: VisualizerMode): boolean => NATIVE_SPATIAL_3D_MODES.has(mode);

export type SpatialVrBackgroundMode =
    | 'starry'
    | 'aurora-nebula'
    | 'silk-strings'
    | 'pulse-particles'
    | 'void';

export const SPATIAL_VR_BACKGROUND_MODES: readonly SpatialVrBackgroundMode[] = [
    'starry',
    'aurora-nebula',
    'silk-strings',
    'pulse-particles',
    'void',
] as const;

export const DEFAULT_SPATIAL_VR_BACKGROUND_MODE: SpatialVrBackgroundMode = 'starry';

const isSpatialVrBackgroundMode = (value: unknown): value is SpatialVrBackgroundMode =>
    value === 'starry'
    || value === 'aurora-nebula'
    || value === 'silk-strings'
    || value === 'pulse-particles'
    || value === 'void';

export const getSpatialVrBackgroundModeLabel = (mode: SpatialVrBackgroundMode): string => {
    switch (mode) {
        case 'starry':
            return '寂静星空';
        case 'aurora-nebula':
            return '极光星云';
        case 'silk-strings':
            return '流光丝弦';
        case 'pulse-particles':
            return '深海迷航';
        case 'void':
            return '空';
    }
};

// src/spatial/usePicoSpatialStore.ts
// PICO Space Pro (PICO OS 6) Route A 纯净 VR (`immersive-vr`) WebXR 会话与空间偏好状态仓库。
// 专注于纯不透明 `immersive-vr` 360° 全景会话（不开启 `immersive-ar` 透视混合管线），
// 最大化释放双 4K Micro-OLED 与 Adreno GPU 帧率余量，并避免系统透视层手势仲裁冲突。

export type SpatialXrSessionMode = 'none' | 'immersive-vr' | 'preview-3d';

export interface XrRendererBridge {
    gl: WebGLRenderer;
    setFrameloop: (frameloop: 'always' | 'demand' | 'never') => void;
}

/**
 * 3D 播控栏实时姿态共享快照（由 SpatialFoliaChrome3D 在 useFrame 内零分配更新，
 * 供 SpatialSubtitleOverlay3D 实时计算到底栏顶沿的可用净高与上弹菜单让位，零 React 重渲染开销）。
 */
export interface SpatialChromeLivePose {
    yaw: number;
    pitch: number;
    expandProgress: number;
    centerMenuOpen: boolean;
    mounted: boolean;
}

export const spatialChromeLivePose: SpatialChromeLivePose = {
    yaw: 0,
    pitch: -0.32,
    expandProgress: 1,
    centerMenuOpen: false,
    mounted: false,
};

const XR_OPTIONAL_FEATURES: string[] = ['local-floor', 'bounded-floor', 'hand-tracking'];
const NEXT_LINE_HINT_STORAGE_KEY = 'folia_pico_next_line_hint_v1';
const VR_BACKGROUND_MODE_STORAGE_KEY = 'folia_pico_vr_bg_mode_v1';

const loadPersistedVrBackgroundMode = (): SpatialVrBackgroundMode => {
    if (typeof window === 'undefined') return DEFAULT_SPATIAL_VR_BACKGROUND_MODE;
    try {
        const raw = window.localStorage.getItem(VR_BACKGROUND_MODE_STORAGE_KEY);
        if (isSpatialVrBackgroundMode(raw)) {
            return raw;
        }
    } catch {
        // Ignore storage read error
    }
    return DEFAULT_SPATIAL_VR_BACKGROUND_MODE;
};

const persistVrBackgroundMode = (mode: SpatialVrBackgroundMode): void => {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(VR_BACKGROUND_MODE_STORAGE_KEY, mode);
    } catch {
        // Ignore storage write error
    }
};

const loadPersistedNextLineHint = (): boolean => {
    if (typeof window === 'undefined') return true;
    try {
        const raw = window.localStorage.getItem(NEXT_LINE_HINT_STORAGE_KEY);
        if (raw === '0' || raw === 'false') return false;
        if (raw === '1' || raw === 'true') return true;
    } catch {
        // Ignore storage read error
    }
    return true;
};

const persistNextLineHint = (enabled: boolean): void => {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(NEXT_LINE_HINT_STORAGE_KEY, enabled ? '1' : '0');
    } catch {
        // Ignore storage write error
    }
};

export interface PicoSpatialCapabilities {
    checked: boolean;
    isSecureContext: boolean;
    vrSupported: boolean;
}

interface PicoSpatialState {
    xrMode: SpatialXrSessionMode;
    activeSession: XRSession | null;
    xrBridge: XrRendererBridge | null;
    recenterNonce: number;
    showNextLineHint: boolean;
    vrBackgroundMode: SpatialVrBackgroundMode;
    capabilities: PicoSpatialCapabilities;
    onBeforeEnterSpatial: (() => void) | null;
    setOnBeforeEnterSpatial: (cb: (() => void) | null) => void;
    setXrBridge: (bridge: XrRendererBridge | null) => void;
    attachSessionToBridge: (session: XRSession) => Promise<boolean>;
    detectCapabilities: () => Promise<void>;
    recenterSpatialView: () => void;
    setShowNextLineHint: (enabled: boolean) => void;
    toggleNextLineHint: () => void;
    setVrBackgroundMode: (mode: SpatialVrBackgroundMode) => void;
    stepVrBackgroundMode: (dir: -1 | 1) => void;
    enterSpatialXr: () => Promise<boolean>;
    exitSpatialXr: () => Promise<void>;
    toggleSpatialXr: () => Promise<void>;
}

let sessionTransitionLock = 0;
const pendingSessionAttachments = new WeakMap<XRSession, Promise<boolean>>();

const withTimeout = <T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    return Promise.race([
        promise,
        new Promise<T>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error(`[PicoSpatial] ${label} timed out after ${timeoutMs}ms`)), timeoutMs);
        }),
    ]).finally(() => {
        if (timer !== null) clearTimeout(timer);
    });
};

/**
 * Three.js 0.185.1 的 WebXRManager.setSession 会仅凭 `'createProjectionLayer' in XRWebGLBinding.prototype`
 * 强制走 XRProjectionLayer + 4x MSAA DepthTexture 分支，在 PICO 浏览器 Adreno WebGL2 下极易抛错或卡死加载。
 * 在 setSession 期间临时隐藏 createProjectionLayer 并在 finally 还原，确保稳定走标准 XRWebGLLayer (baseLayer)。
 */
const withStandardWebGlBaseLayer = async <T>(fn: () => Promise<T>): Promise<T> => {
    const bindingProto = typeof XRWebGLBinding !== 'undefined' ? XRWebGLBinding.prototype : null;
    const desc = bindingProto ? Object.getOwnPropertyDescriptor(bindingProto, 'createProjectionLayer') : undefined;
    const temporarilyHidden = Boolean(bindingProto && desc?.configurable);
    if (temporarilyHidden && bindingProto) {
        delete (bindingProto as unknown as Record<string, unknown>).createProjectionLayer;
    }
    try {
        return await fn();
    } finally {
        if (temporarilyHidden && bindingProto && desc) {
            Object.defineProperty(bindingProto, 'createProjectionLayer', desc);
        }
    }
};

const resolveSupportedReferenceSpaceType = async (
    session: XRSession,
): Promise<'local-floor' | 'local' | 'viewer'> => {
    for (const candidate of ['local-floor', 'local'] as const) {
        try {
            await session.requestReferenceSpace(candidate);
            return candidate;
        } catch {
            // Try next fallback reference space
        }
    }
    return 'viewer';
};

const attachXrSessionCore = async (
    session: XRSession,
    bridge: XrRendererBridge,
): Promise<void> => {
    bridge.setFrameloop('always');
    enableXrAnimationFrameRelay();

    if (bridge.gl.xr.getSession() === session) {
        return;
    }

    const rawCtx = bridge.gl.getContext() as WebGLRenderingContext & {
        makeXRCompatible?: () => Promise<void>;
    };
    const attrs = bridge.gl.getContextAttributes?.();
    if (attrs?.xrCompatible !== true && typeof rawCtx.makeXRCompatible === 'function') {
        try {
            await withTimeout(rawCtx.makeXRCompatible(), 2000, 'makeXRCompatible');
        } catch (err) {
            console.warn('[PicoSpatial] makeXRCompatible warning:', err);
        }
    }

    const refSpaceType = await withTimeout(
        resolveSupportedReferenceSpaceType(session),
        2500,
        'requestReferenceSpace',
    );
    bridge.gl.xr.enabled = true;
    bridge.gl.xr.setReferenceSpaceType(refSpaceType);

    await withTimeout(
        withStandardWebGlBaseLayer(() => bridge.gl.xr.setSession(session)),
        5000,
        'gl.xr.setSession',
    );
};

const bindSessionLifecycle = (
    session: XRSession,
    set: (partial: Partial<PicoSpatialState>) => void,
    get: () => PicoSpatialState,
) => {
    const onEnd = () => {
        session.removeEventListener('end', onEnd);
        if (sessionTransitionLock > 0 || get().activeSession !== session) {
            return;
        }
        set({
            activeSession: null,
            xrMode: 'none',
        });
    };
    session.addEventListener('end', onEnd);
    set({
        activeSession: session,
        xrMode: 'immersive-vr',
    });
};

export const usePicoSpatialStore = create<PicoSpatialState>((set, get) => ({
    xrMode: 'none',
    activeSession: null,
    xrBridge: null,
    recenterNonce: 0,
    showNextLineHint: loadPersistedNextLineHint(),
    vrBackgroundMode: loadPersistedVrBackgroundMode(),
    capabilities: {
        checked: false,
        isSecureContext: typeof window !== 'undefined' ? Boolean(window.isSecureContext) : false,
        vrSupported: false,
    },
    onBeforeEnterSpatial: null,

    setOnBeforeEnterSpatial: (cb) => set({ onBeforeEnterSpatial: cb }),

    setXrBridge: (bridge) => set({ xrBridge: bridge }),

    recenterSpatialView: () => set(s => ({ recenterNonce: s.recenterNonce + 1 })),

    setShowNextLineHint: (enabled) => {
        persistNextLineHint(enabled);
        set({ showNextLineHint: enabled });
    },

    toggleNextLineHint: () => {
        const next = !get().showNextLineHint;
        persistNextLineHint(next);
        set({ showNextLineHint: next });
    },

    setVrBackgroundMode: (mode) => {
        if (!isSpatialVrBackgroundMode(mode)) return;
        persistVrBackgroundMode(mode);
        set({ vrBackgroundMode: mode });
    },

    stepVrBackgroundMode: (dir) => {
        const current = get().vrBackgroundMode;
        const idx = SPATIAL_VR_BACKGROUND_MODES.indexOf(current);
        const len = SPATIAL_VR_BACKGROUND_MODES.length;
        const nextIdx = ((idx < 0 ? 0 : idx) + dir + len) % len;
        const nextMode = SPATIAL_VR_BACKGROUND_MODES[nextIdx]!;
        persistVrBackgroundMode(nextMode);
        set({ vrBackgroundMode: nextMode });
    },

    attachSessionToBridge: async (session) => {
        const existing = pendingSessionAttachments.get(session);
        if (existing) return existing;

        const run = (async (): Promise<boolean> => {
            const bridge = get().xrBridge;
            if (!bridge) return false;
            if (get().activeSession !== session) return false;
            try {
                await attachXrSessionCore(session, bridge);
                return true;
            } catch (attachErr) {
                console.warn('[PicoSpatial] Failed to bind XRSession to WebGLRenderer, falling back to 3D preview:', attachErr);
                sessionTransitionLock += 1;
                try {
                    await session.end();
                } catch {
                    // Ignore if already ended
                } finally {
                    sessionTransitionLock -= 1;
                }
                if (get().activeSession === session) {
                    set({
                        activeSession: null,
                        xrMode: 'preview-3d',
                    });
                }
                return false;
            } finally {
                pendingSessionAttachments.delete(session);
            }
        })();

        pendingSessionAttachments.set(session, run);
        return run;
    },

    detectCapabilities: async () => {
        if (typeof window === 'undefined') return;
        const isSecureContext = Boolean(window.isSecureContext);
        let vrSupported = false;

        if (typeof navigator !== 'undefined' && 'xr' in navigator && navigator.xr) {
            try {
                vrSupported = await navigator.xr.isSessionSupported('immersive-vr');
            } catch {
                vrSupported = false;
            }
        }

        if (vrSupported) {
            markXrHeadsetBrowserConfirmed();
        }

        set({
            capabilities: {
                checked: true,
                isSecureContext,
                vrSupported,
            },
        });
    },

    enterSpatialXr: async () => {
        const state = get();
        if (state.activeSession && state.xrMode === 'immersive-vr') {
            state.onBeforeEnterSpatial?.();
            return true;
        }

        // 在进入前同步切换到播放页并关闭设置弹窗（不阻塞用户手势激活）
        state.onBeforeEnterSpatial?.();

        if (state.activeSession) {
            sessionTransitionLock += 1;
            try {
                await state.activeSession.end();
            } catch {
                // Ignore if already ended
            } finally {
                sessionTransitionLock -= 1;
            }
            set({ activeSession: null });
        }

        if (typeof navigator === 'undefined' || !('xr' in navigator) || !navigator.xr) {
            set({ xrMode: 'preview-3d' });
            return false;
        }

        const xr = navigator.xr;
        const caps = get().capabilities;
        if (caps.checked && !caps.vrSupported) {
            set({ xrMode: 'preview-3d' });
            return false;
        }

        try {
            const session = await xr.requestSession('immersive-vr', {
                optionalFeatures: XR_OPTIONAL_FEATURES,
            });
            bindSessionLifecycle(session, set, get);
            if (get().xrBridge) {
                return await get().attachSessionToBridge(session);
            }
            return true;
        } catch (error) {
            console.warn("[PicoSpatial] requestSession('immersive-vr') failed:", error);
            set({ activeSession: null, xrMode: 'preview-3d' });
            return false;
        }
    },

    exitSpatialXr: async () => {
        const { activeSession } = get();
        sessionTransitionLock += 1;
        try {
            if (activeSession) {
                try {
                    await activeSession.end();
                } catch (error) {
                    console.warn('[PicoSpatial] Error ending XR session:', error);
                }
            }
        } finally {
            sessionTransitionLock -= 1;
        }
        set({
            activeSession: null,
            xrMode: 'none',
        });
    },

    toggleSpatialXr: async () => {
        const current = get();
        if (current.xrMode !== 'none') {
            await current.exitSpatialXr();
        } else {
            await current.enterSpatialXr();
        }
    },
}));
