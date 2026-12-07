import { create } from 'zustand';
import type { VisualizerMode } from '../types';

// src/spatial/usePicoSpatialStore.ts
// PICO Space Pro (PICO OS 6) Route A 空间会话、防眩晕模式与全景 3D 主题状态仓库。

export type SpatialXrSessionMode = 'none' | 'immersive-vr' | 'immersive-ar' | 'preview-3d';
export type SpatialStageThemeId = 'diorama' | 'tilt' | 'lumiere' | 'pendolo' | 'cadenza';
export type SpatialComfortMode = 'glide' | 'anchor';

export const SPATIAL_STAGE_THEMES: ReadonlyArray<{
    id: SpatialStageThemeId;
    label: string;
    foliaMode: VisualizerMode;
}> = [
    { id: 'diorama', label: '镜台 Diorama', foliaMode: 'diorama' },
    { id: 'tilt', label: '倾诉 Tilt', foliaMode: 'tilt' },
    { id: 'lumiere', label: '绘光 Lumiere', foliaMode: 'lumiere' },
    { id: 'pendolo', label: '时计 Pendolo', foliaMode: 'pendolo' },
    { id: 'cadenza', label: '心象 Cadenza', foliaMode: 'cadenza' },
];

export const mapFoliaModeToSpatialTheme = (mode: VisualizerMode): SpatialStageThemeId | null => {
    switch (mode) {
        case 'diorama':
            return 'diorama';
        case 'tilt':
            return 'tilt';
        case 'lumiere':
            return 'lumiere';
        case 'pendolo':
            return 'pendolo';
        case 'cadenza':
        case 'fume':
        case 'partita':
            return 'cadenza';
        default:
            return null;
    }
};

interface PicoSpatialCapabilities {
    checked: boolean;
    isSecureContext: boolean;
    isPicoRuntime: boolean;
    isStandalone: boolean;
    vrSupported: boolean;
    arSupported: boolean;
}

interface PicoSpatialState {
    xrMode: SpatialXrSessionMode;
    activeSession: XRSession | null;
    spatialTheme: SpatialStageThemeId;
    comfortMode: SpatialComfortMode;
    mrPassthroughPreview: boolean;
    debugHudOpen: boolean;
    dockExpanded: boolean;
    statusNote: string | null;
    capabilities: PicoSpatialCapabilities;
    detectCapabilities: () => Promise<void>;
    setSpatialTheme: (theme: SpatialStageThemeId) => void;
    syncFromFoliaVisualizerMode: (mode: VisualizerMode) => void;
    toggleComfortMode: () => void;
    setMrPassthroughPreview: (enabled: boolean) => void;
    setDebugHudOpen: (open: boolean) => void;
    setDockExpanded: (expanded: boolean) => void;
    setStatusNote: (note: string | null) => void;
    enterWebXr: (mode: 'immersive-vr' | 'immersive-ar') => Promise<boolean>;
    togglePreview3D: () => void;
    exitSpatialStage: () => Promise<void>;
}

const hasPicoDebugParam = (): boolean => {
    if (typeof window === 'undefined') return false;
    try {
        return new URLSearchParams(window.location.search).has('pico_debug');
    } catch {
        return false;
    }
};

export const usePicoSpatialStore = create<PicoSpatialState>((set, get) => ({
    xrMode: 'none',
    activeSession: null,
    spatialTheme: 'diorama',
    comfortMode: 'glide',
    mrPassthroughPreview: false,
    debugHudOpen: hasPicoDebugParam(),
    dockExpanded: true,
    statusNote: null,
    capabilities: {
        checked: false,
        isSecureContext: typeof window !== 'undefined' ? Boolean(window.isSecureContext) : false,
        isPicoRuntime: typeof navigator !== 'undefined' ? /Pico|PICO|WebSpatial/i.test(navigator.userAgent) : false,
        isStandalone: typeof window !== 'undefined'
            ? Boolean(window.matchMedia?.('(display-mode: standalone)').matches)
            : false,
        vrSupported: false,
        arSupported: false,
    },

    detectCapabilities: async () => {
        if (typeof window === 'undefined') return;
        const isSecureContext = Boolean(window.isSecureContext);
        const isPicoRuntime = /Pico|PICO|WebSpatial/i.test(navigator.userAgent);
        const isStandalone = Boolean(window.matchMedia?.('(display-mode: standalone)').matches);
        let vrSupported = false;
        let arSupported = false;

        if ('xr' in navigator && navigator.xr) {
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
                isPicoRuntime,
                isStandalone,
                vrSupported,
                arSupported,
            },
        });
    },

    setSpatialTheme: (spatialTheme) => set({ spatialTheme }),

    syncFromFoliaVisualizerMode: (mode) => {
        const mapped = mapFoliaModeToSpatialTheme(mode);
        if (mapped && mapped !== get().spatialTheme) {
            set({ spatialTheme: mapped });
        }
    },

    toggleComfortMode: () => set(state => ({
        comfortMode: state.comfortMode === 'glide' ? 'anchor' : 'glide',
    })),

    setMrPassthroughPreview: (mrPassthroughPreview) => set({ mrPassthroughPreview }),
    setDebugHudOpen: (debugHudOpen) => set({ debugHudOpen }),
    setDockExpanded: (dockExpanded) => set({ dockExpanded }),
    setStatusNote: (statusNote) => set({ statusNote }),

    enterWebXr: async (targetMode) => {
        const current = get();
        if (current.activeSession) {
            try {
                await current.activeSession.end();
            } catch {
                // Ignore if already ended
            }
            set({ activeSession: null, xrMode: 'none' });
        }

        if (typeof navigator === 'undefined' || !('xr' in navigator) || !navigator.xr) {
            const msg = !window.isSecureContext
                ? '当前非安全上下文 (Insecure Context)，浏览器已屏蔽 WebXR。请运行 scripts\\pico-debug.cmd connect 通过 http://localhost:5173 访问，或先开启「3D 全景舞台预览」。'
                : '当前桌面浏览器未连接 WebXR 头显/模拟器，已为您切换至 360° 全景 3D 舞台交互预览模式。';
            set({
                xrMode: 'preview-3d',
                mrPassthroughPreview: targetMode === 'immersive-ar',
                statusNote: msg,
            });
            return false;
        }

        try {
            const supported = await navigator.xr.isSessionSupported(targetMode);
            if (!supported) {
                if (targetMode === 'immersive-ar') {
                    // Fallback: some emulator builds only expose immersive-vr; enter preview-3d passthrough or notify
                    const vrOk = await navigator.xr.isSessionSupported('immersive-vr').catch(() => false);
                    if (vrOk) {
                        const vrSession = await navigator.xr.requestSession('immersive-vr', {
                            optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'],
                        });
                        const onEnd = () => {
                            vrSession.removeEventListener('end', onEnd);
                            set({ activeSession: null, xrMode: 'none', mrPassthroughPreview: false });
                        };
                        vrSession.addEventListener('end', onEnd);
                        set({
                            activeSession: vrSession,
                            xrMode: 'immersive-ar',
                            mrPassthroughPreview: true,
                            statusNote: '当前模拟器未开启独立 AR 会话，已使用透明透视背景进入全景 XR 模式。',
                        });
                        return true;
                    }
                }
                set({
                    xrMode: 'preview-3d',
                    mrPassthroughPreview: targetMode === 'immersive-ar',
                    statusNote: `当前环境暂不支持 ${targetMode}，已为您开启桌面/窗口 360° 全景 3D 舞台预览（可拖拽鼠标环视）。`,
                });
                return false;
            }

            const session = await navigator.xr.requestSession(targetMode, {
                optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking', 'layers'],
            });
            const handleSessionEnd = () => {
                session.removeEventListener('end', handleSessionEnd);
                set({ activeSession: null, xrMode: 'none', mrPassthroughPreview: false });
            };
            session.addEventListener('end', handleSessionEnd);

            set({
                activeSession: session,
                xrMode: targetMode,
                mrPassthroughPreview: targetMode === 'immersive-ar',
                statusNote: null,
            });
            return true;
        } catch (error) {
            console.warn('[PicoSpatial] Failed to start WebXR session', error);
            set({
                xrMode: 'preview-3d',
                mrPassthroughPreview: targetMode === 'immersive-ar',
                statusNote: `WebXR 启动回退至 3D 窗口预览: ${(error as Error)?.message || String(error)}`,
            });
            return false;
        }
    },

    togglePreview3D: () => {
        const { xrMode, activeSession } = get();
        if (activeSession) {
            void activeSession.end().catch(() => undefined);
            set({ activeSession: null, xrMode: 'none', mrPassthroughPreview: false });
            return;
        }
        set({
            xrMode: xrMode === 'preview-3d' ? 'none' : 'preview-3d',
            statusNote: null,
        });
    },

    exitSpatialStage: async () => {
        const { activeSession } = get();
        if (activeSession) {
            try {
                await activeSession.end();
            } catch (error) {
                console.warn('[PicoSpatial] Error ending XR session', error);
            }
        }
        set({
            activeSession: null,
            xrMode: 'none',
            mrPassthroughPreview: false,
        });
    },
}));
