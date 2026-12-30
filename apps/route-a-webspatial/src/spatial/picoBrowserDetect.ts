import { useSyncExternalStore } from 'react';

// src/spatial/picoBrowserDetect.ts
// 检测当前运行环境是否为 XR 头显浏览器（PICO OS 6 / WebSpatial / Quest 等），
// 兼容 PICO OS 6 空间浏览器默认开启「桌面版网站（X11; Linux x86_64）」时的 UA 伪装场景，
// 并支持在异步 navigator.xr.isSessionSupported 完成后响应式通知 UI 升级防抖与常显策略。

const XR_UA_RE = /Pico|PicoBrowser|A9210|A9410|PICO\s*4|WebSpatial|OculusBrowser|Quest|Wolvic|FirefoxReality|VisionOS/i;
const DESKTOP_SPOOF_MOBILE_RE = /Linux x86_64|Android/i;

let confirmedXrBrowser = false;
let syncDetectedCache: boolean | null = null;
let asyncProbeStarted = false;
const listeners = new Set<() => void>();

const notifyListeners = (): void => {
    listeners.forEach((listener) => {
        try {
            listener();
        } catch {
            // Ignore listener errors
        }
    });
};

export const markXrHeadsetBrowserConfirmed = (): void => {
    if (confirmedXrBrowser) return;
    confirmedXrBrowser = true;
    syncDetectedCache = true;
    notifyListeners();
};

const startAsyncWebXrProbe = (): void => {
    if (asyncProbeStarted || confirmedXrBrowser || typeof navigator === 'undefined') return;
    if (!('xr' in navigator) || !navigator.xr) return;
    asyncProbeStarted = true;
    const xr = navigator.xr;
    void xr.isSessionSupported('immersive-vr').catch(() => false).then((vrSupported) => {
        if (vrSupported) {
            markXrHeadsetBrowserConfirmed();
        }
    });
};

export const isXrHeadsetBrowser = (): boolean => {
    if (confirmedXrBrowser) return true;
    if (typeof window === 'undefined') return false;

    if (syncDetectedCache === null) {
        const hasWebSpatial = '__webspatialsdk__' in window;
        const hasPicoApkBridge = 'PicoApkBridge' in window && Boolean((window as { PicoApkBridge?: unknown }).PicoApkBridge);
        const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
        const matchesXrUa = XR_UA_RE.test(ua);
        // PICO OS 6 浏览器默认以「桌面版网站 (X11; Linux x86_64)」运行，UA 不含 Pico，
        // 但同时具备 WebXR API 与多点触控能力（桌面 PC Linux 鼠标环境 maxTouchPoints 为 0 或无 WebXR 头显特征）。
        const hasWebXr = typeof navigator !== 'undefined' && 'xr' in navigator && Boolean(navigator.xr);
        const maxTouchPoints = typeof navigator !== 'undefined' ? (navigator.maxTouchPoints ?? 0) : 0;
        const matchesDesktopSpoofedHeadset = hasWebXr && maxTouchPoints > 0 && DESKTOP_SPOOF_MOBILE_RE.test(ua);

        syncDetectedCache = hasWebSpatial || hasPicoApkBridge || matchesXrUa || matchesDesktopSpoofedHeadset;
        if (syncDetectedCache) {
            confirmedXrBrowser = true;
        }
    }

    if (!confirmedXrBrowser) {
        startAsyncWebXrProbe();
    }

    return confirmedXrBrowser || Boolean(syncDetectedCache);
};

const subscribeXrHeadsetBrowser = (listener: () => void): (() => void) => {
    listeners.add(listener);
    if (!confirmedXrBrowser) {
        startAsyncWebXrProbe();
    }
    return () => {
        listeners.delete(listener);
    };
};

const getServerSnapshot = (): boolean => false;

export const useIsXrHeadsetBrowser = (): boolean => (
    useSyncExternalStore(subscribeXrHeadsetBrowser, isXrHeadsetBrowser, getServerSnapshot)
);
