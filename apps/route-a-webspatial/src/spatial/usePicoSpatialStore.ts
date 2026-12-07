import { create } from 'zustand';

// src/spatial/usePicoSpatialStore.ts
// PICO Space Pro (PICO OS 6) Route A WebXR 会话与空间偏好状态仓库。

export type SpatialXrSessionMode = 'none' | 'immersive-vr' | 'immersive-ar' | 'preview-3d';
export type SpatialEnvironmentMode = 'vr' | 'mr';
export type SpatialComfortMode = 'glide' | 'anchor';

const ENV_STORAGE_KEY = 'folia_pico_spatial_env';
const MOTION_STORAGE_KEY = 'folia_pico_diorama_motion';

const readStoredEnv = (): SpatialEnvironmentMode => {
    if (typeof window === 'undefined') return 'vr';
    try {
        const raw = window.localStorage.getItem(ENV_STORAGE_KEY);
        return raw === 'mr' ? 'mr' : 'vr';
    } catch {
        return 'vr';
    }
};

const writeStoredEnv = (env: SpatialEnvironmentMode): void => {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(ENV_STORAGE_KEY, env);
    } catch {
        // Ignore storage errors
    }
};

const readStoredMotion = (): SpatialComfortMode => {
    if (typeof window === 'undefined') return 'glide';
    try {
        const raw = window.localStorage.getItem(MOTION_STORAGE_KEY);
        return raw === 'anchor' ? 'anchor' : 'glide';
    } catch {
        return 'glide';
    }
};

const writeStoredMotion = (mode: SpatialComfortMode): void => {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(MOTION_STORAGE_KEY, mode);
    } catch {
        // Ignore storage errors
    }
};

export interface PicoSpatialCapabilities {
    checked: boolean;
    isSecureContext: boolean;
    vrSupported: boolean;
    arSupported: boolean;
}

interface PicoSpatialState {
    xrMode: SpatialXrSessionMode;
    activeSession: XRSession | null;
    preferredEnv: SpatialEnvironmentMode;
    mrPassthrough: boolean;
    comfortMode: SpatialComfortMode;
    capabilities: PicoSpatialCapabilities;
    onBeforeEnterSpatial: (() => void) | null;
    setOnBeforeEnterSpatial: (cb: (() => void) | null) => void;
    detectCapabilities: () => Promise<void>;
    setPreferredEnv: (env: SpatialEnvironmentMode) => void;
    setComfortMode: (mode: SpatialComfortMode) => void;
    enterSpatialXr: (envOverride?: SpatialEnvironmentMode) => Promise<boolean>;
    exitSpatialXr: () => Promise<void>;
    toggleSpatialXr: () => Promise<void>;
}

const bindSessionLifecycle = (
    session: XRSession,
    xrMode: 'immersive-vr' | 'immersive-ar',
    mrPassthrough: boolean,
    set: (partial: Partial<PicoSpatialState>) => void,
) => {
    const onEnd = () => {
        session.removeEventListener('end', onEnd);
        set({
            activeSession: null,
            xrMode: 'none',
            mrPassthrough: false,
        });
    };
    session.addEventListener('end', onEnd);
    set({
        activeSession: session,
        xrMode,
        mrPassthrough,
    });
};

export const usePicoSpatialStore = create<PicoSpatialState>((set, get) => ({
    xrMode: 'none',
    activeSession: null,
    preferredEnv: readStoredEnv(),
    mrPassthrough: false,
    comfortMode: readStoredMotion(),
    capabilities: {
        checked: false,
        isSecureContext: typeof window !== 'undefined' ? Boolean(window.isSecureContext) : false,
        vrSupported: false,
        arSupported: false,
    },
    onBeforeEnterSpatial: null,

    setOnBeforeEnterSpatial: (cb) => set({ onBeforeEnterSpatial: cb }),

    detectCapabilities: async () => {
        if (typeof window === 'undefined') return;
        const isSecureContext = Boolean(window.isSecureContext);
        let vrSupported = false;
        let arSupported = false;

        if (typeof navigator !== 'undefined' && 'xr' in navigator && navigator.xr) {
            try {
                vrSupported = await navigator.xr.isSessionSupported('immersive-vr');
            } catch {
                vrSupported = false;
            }
            try {
                arSupported = await navigator.xr.isSessionSupported('immersive-ar');
            } catch {
                arSupported = false;
            }
        }

        set({
            capabilities: {
                checked: true,
                isSecureContext,
                vrSupported,
                arSupported,
            },
        });
    },

    setPreferredEnv: (env) => {
        writeStoredEnv(env);
        const { xrMode } = get();
        if (xrMode !== 'none') {
            set({ preferredEnv: env, mrPassthrough: env === 'mr' });
        } else {
            set({ preferredEnv: env });
        }
    },

    setComfortMode: (mode) => {
        writeStoredMotion(mode);
        set({ comfortMode: mode });
    },

    enterSpatialXr: async (envOverride) => {
        const state = get();
        const env: SpatialEnvironmentMode = envOverride ?? state.preferredEnv;
        if (envOverride && envOverride !== state.preferredEnv) {
            writeStoredEnv(envOverride);
            set({ preferredEnv: envOverride });
        }

        const wantMr = env === 'mr';
        const targetMode: 'immersive-vr' | 'immersive-ar' = wantMr ? 'immersive-ar' : 'immersive-vr';

        // 在进入前同步切换到播放页并关闭设置弹窗（不阻塞用户手势激活）
        state.onBeforeEnterSpatial?.();

        if (state.activeSession) {
            try {
                await state.activeSession.end();
            } catch {
                // Ignore if already ended
            }
            set({ activeSession: null, xrMode: 'none', mrPassthrough: false });
        }

        if (typeof navigator === 'undefined' || !('xr' in navigator) || !navigator.xr) {
            set({ xrMode: 'preview-3d', mrPassthrough: wantMr });
            return false;
        }

        const xr = navigator.xr;
        const caps = get().capabilities;

        // 优先使用已探测的能力缓存，避免在 requestSession 前引入异步 await 导致手势激活失效
        let requestMode: 'immersive-vr' | 'immersive-ar' | null = null;
        if (caps.checked) {
            if (targetMode === 'immersive-ar') {
                if (caps.arSupported) requestMode = 'immersive-ar';
                else if (caps.vrSupported) requestMode = 'immersive-vr';
            } else if (caps.vrSupported) {
                requestMode = 'immersive-vr';
            } else if (caps.arSupported) {
                requestMode = 'immersive-ar';
            }
        } else {
            requestMode = targetMode;
        }

        if (!requestMode) {
            set({ xrMode: 'preview-3d', mrPassthrough: wantMr });
            return false;
        }

        try {
            const session = await xr.requestSession(requestMode, {
                optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking', 'layers'],
            });
            bindSessionLifecycle(session, wantMr ? 'immersive-ar' : 'immersive-vr', wantMr, set);
            return true;
        } catch (error) {
            if (requestMode === 'immersive-ar') {
                try {
                    const fallbackSession = await xr.requestSession('immersive-vr', {
                        optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking', 'layers'],
                    });
                    bindSessionLifecycle(fallbackSession, 'immersive-ar', true, set);
                    return true;
                } catch {
                    // Fall through to preview-3d
                }
            }
            console.warn('[PicoSpatial] WebXR session fallback to 3D preview:', error);
            set({ xrMode: 'preview-3d', mrPassthrough: wantMr });
            return false;
        }
    },

    exitSpatialXr: async () => {
        const { activeSession } = get();
        if (activeSession) {
            try {
                await activeSession.end();
            } catch (error) {
                console.warn('[PicoSpatial] Error ending XR session:', error);
            }
        }
        set({
            activeSession: null,
            xrMode: 'none',
            mrPassthrough: false,
        });
    },

    toggleSpatialXr: async () => {
        if (get().xrMode !== 'none') {
            await get().exitSpatialXr();
        } else {
            await get().enterSpatialXr();
        }
    },
}));
