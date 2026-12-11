import { Buffer } from 'buffer';
import { installGlobalVisualizerFrameRateLimiter } from './utils/frameRateLimiter';
import { installSpatialCanvasPreserveBuffer } from './spatial/spatialCanvasPreserveBuffer';
import { installXrAnimationFrameRelay } from './spatial/xrAnimationFrameRelay';
import { installConsoleLogCapture } from './utils/consoleLogBuffer';
import { installDebugModule } from './services/debug/debugModule';
import { installMemorySampleFeed } from './services/debug/memorySamples';
import { isPerfCheckSurface } from './utils/appSurface';
// import { installCoverSizeAudit } from './services/debug/coverSizeSamples';
// @ts-ignore
globalThis.Buffer = Buffer;

// PICO OS 6 自愈保护：若被外部代理/模拟器入口重写至非安全上下文 http://10.0.2.2:5173
// （会导致 Chromium 屏蔽 navigator.xr 与 OPFS），自动探测 adb reverse 下的 http://localhost:5173 并跳转解锁！
if (
    typeof window !== 'undefined'
    && window.location.protocol === 'http:'
    && window.location.hostname === '10.0.2.2'
    && !window.isSecureContext
) {
    const port = window.location.port || '5173';
    const targetLocalUrl = `http://localhost:${port}${window.location.pathname}${window.location.search}`;
    fetch(`http://localhost:${port}/icon.svg`, { mode: 'no-cors' })
        .then(() => {
            window.location.replace(targetLocalUrl);
        })
        .catch(() => {
            // 若尚未执行 scripts\pico-debug.cmd connect (adb reverse)，保留当前页
        });
}

// First, so the debug overlay's console tab has the startup lines too - they are where a failure
// to reach a library or restore a session shows up.
installConsoleLogCapture();
// Right after it, so the startup lines reach the runtime log file too and not only the in-memory
// buffer. Both no-op off Electron. See services/debug/debugModule.ts.
// Not in the performance check's window: the log pipe is the first-party windows' (the main process
// refuses it there), and the check writes its result through its own channel (electron/perfCheck.cjs).
if (!isPerfCheckSurface) {
    installDebugModule();
    installMemorySampleFeed();
}
// Cover size audit, left wired but switched off: it answered whether the provider CDNs honour the
// size in a cover URL - they do - and that is not a question worth re-asking every session. The
// collector and its panel are still in the tree, and `?probe=coverSizeAudit` still reaches them.
// To bring the tab back, uncomment this line and the four sites in DevDebugOverlay.tsx. It was dev
// only even then: a packaged build has nothing to do with the answer, so it should not pay the
// observer or the rows it retains.
// if (import.meta.env.DEV) installCoverSizeAudit();
installSpatialCanvasPreserveBuffer();
installXrAnimationFrameRelay();
installGlobalVisualizerFrameRateLimiter();

void import('./bootstrap');
// window.__foliaDev and the ?skipStartup / ?mockSong launch flags (src/dev/devLaunchFlags.ts).
if (import.meta.env.DEV) void import('./dev/devTools');
