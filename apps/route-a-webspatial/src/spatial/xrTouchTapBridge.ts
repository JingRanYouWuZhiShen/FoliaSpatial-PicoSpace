// src/spatial/xrTouchTapBridge.ts
// PICO OS 6 / Quest 等 Chromium XR 浏览器在 2D 空间窗口中扣下 6DoF 手柄扳机或眼手双指捏合时，
// 会将按压阶段映射为 pointerType="touch"。由于手腕扣扳机或双指捏合常伴随 10px~32px 的物理微颤，
// 一旦超出 Chromium Blink 内置的 8px GestureTap touch_slop，浏览器会静默丢弃合成 click 事件，
// 导致界面上的 <button> / [role="button"]「看得到悬停态却点不响」。
// 本桥接层仅在 XR 头显浏览器下启用：当原生 click 正常触发时零干预；仅在微颤导致原生 click 被吞没时精准补发单次点击。

const INTERACTIVE_SELECTOR = [
    'button',
    'a[href]',
    'summary',
    'label',
    '[role="button"]',
    '[role="link"]',
    '[role="checkbox"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="option"]',
    '[role="radio"]',
    '[role="switch"]',
].join(', ');

const EXCLUDED_SELECTOR = 'canvas, input[type="range"], [data-no-xr-tap-assist="true"]';

/** 允许手柄扣扳机 / 裸手捏合期间的最大抖动像素半径（兼容裸手射线捏合 2° 下沉偏移，且小于 PanelHandle 左滑 56px 阈值） */
const XR_TAP_MAX_DRIFT_PX = 48;
/** 允许松开位置相对按钮矩形外扩的容差边距 */
const XR_TAP_RECT_PADDING_PX = 30;
/** 普通点按最大时长（兼容裸手从容捏合松开节奏，且小于槽位长按自定义浮层 680ms 阈值） */
const XR_TAP_MAX_DURATION_MS = 640;
/** 等待原生合成 click 到达的宽限窗口（原生 touchend -> click 在同帧同步或数毫秒内完成） */
const NATIVE_CLICK_WAIT_MS = 28;

interface ActiveTapCandidate {
    pointerId: number;
    buttonEl: HTMLElement;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    startMs: number;
    maxDriftPx: number;
    aborted: boolean;
}

const isElementDisabled = (el: HTMLElement): boolean => (
    el.hasAttribute('disabled')
    || el.getAttribute('aria-disabled') === 'true'
);

const isPointNearRect = (x: number, y: number, rect: DOMRect, pad: number): boolean => (
    x >= rect.left - pad
    && x <= rect.right + pad
    && y >= rect.top - pad
    && y <= rect.bottom + pad
);

export const installXrTouchTapBridge = (): (() => void) => {
    if (typeof window === 'undefined') return () => {};

    let active: ActiveTapCandidate | null = null;
    let pendingTargetBtn: HTMLElement | null = null;
    let lastNativeClickAtMs = 0;
    let lastNativeClickTarget: EventTarget | null = null;
    let pendingTimer: number | null = null;

    const clearPendingTimer = () => {
        if (pendingTimer !== null) {
            window.clearTimeout(pendingTimer);
            pendingTimer = null;
        }
        pendingTargetBtn = null;
    };

    const onClickCapture = (ev: MouseEvent) => {
        if (!ev.isTrusted) return;
        lastNativeClickAtMs = performance.now();
        lastNativeClickTarget = ev.target;
        clearPendingTimer();
    };

    const onPointerDownCapture = (ev: PointerEvent) => {
        if (!ev.isPrimary) return;
        // 仅接管 XR 浏览器映射为 touch（或 pen）的扳机/捏合按压；纯桌面 mouse 已有原生宽容点击
        if (ev.pointerType === 'mouse' && ev.button !== 0) return;
        if (ev.pointerType === 'mouse') return;

        const targetNode = ev.target instanceof Element ? ev.target : null;
        if (!targetNode || targetNode.closest(EXCLUDED_SELECTOR)) {
            active = null;
            return;
        }

        const buttonEl = targetNode.closest(INTERACTIVE_SELECTOR) as HTMLElement | null;
        if (!buttonEl || isElementDisabled(buttonEl)) {
            active = null;
            return;
        }

        clearPendingTimer();
        active = {
            pointerId: ev.pointerId,
            buttonEl,
            startX: ev.clientX,
            startY: ev.clientY,
            lastX: ev.clientX,
            lastY: ev.clientY,
            startMs: performance.now(),
            maxDriftPx: 0,
            aborted: false,
        };
    };

    const onPointerMoveCapture = (ev: PointerEvent) => {
        if (!active || ev.pointerId !== active.pointerId) return;
        active.lastX = ev.clientX;
        active.lastY = ev.clientY;
        const drift = Math.hypot(ev.clientX - active.startX, ev.clientY - active.startY);
        if (drift > active.maxDriftPx) {
            active.maxDriftPx = drift;
        }
        if (drift > XR_TAP_MAX_DRIFT_PX) {
            active.aborted = true;
        }
    };

    const onPointerCancelCapture = (ev: PointerEvent) => {
        if (!active || ev.pointerId !== active.pointerId) return;
        active = null;
    };

    const isAncestorScroller = (scrollTarget: EventTarget | null, el: HTMLElement | null): boolean => {
        if (!el || !scrollTarget) return false;
        if (scrollTarget === window || scrollTarget === document) return true;
        return scrollTarget instanceof Node && scrollTarget.contains(el);
    };

    const onScrollCapture = (ev: Event) => {
        // 仅当目标按钮所在的父级滚动容器真正发生滚动时才作废点按；
        // 彻底避免后台自动滚动的同步歌词列表或无关区域滚动误杀当前手势点击！
        if (active && isAncestorScroller(ev.target, active.buttonEl)) {
            active.aborted = true;
        }
        if (pendingTargetBtn && isAncestorScroller(ev.target, pendingTargetBtn)) {
            clearPendingTimer();
        }
    };

    const onPointerUpCapture = (ev: PointerEvent) => {
        if (!active || ev.pointerId !== active.pointerId) return;
        const candidate = active;
        active = null;

        const nowMs = performance.now();
        const totalDrift = Math.max(
            candidate.maxDriftPx,
            Math.hypot(ev.clientX - candidate.startX, ev.clientY - candidate.startY),
        );
        const durationMs = nowMs - candidate.startMs;

        if (
            candidate.aborted
            || totalDrift > XR_TAP_MAX_DRIFT_PX
            || durationMs > XR_TAP_MAX_DURATION_MS
            || !candidate.buttonEl.isConnected
            || isElementDisabled(candidate.buttonEl)
        ) {
            return;
        }

        const rect = candidate.buttonEl.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        if (!isPointNearRect(ev.clientX, ev.clientY, rect, XR_TAP_RECT_PADDING_PX)) {
            return;
        }

        const upTimestamp = nowMs;
        const targetBtn = candidate.buttonEl;

        clearPendingTimer();
        pendingTargetBtn = targetBtn;
        pendingTimer = window.setTimeout(() => {
            pendingTimer = null;
            pendingTargetBtn = null;
            // 若浏览器原生 click 已经触发，绝不重复派发
            if (lastNativeClickAtMs >= candidate.startMs - 4) {
                return;
            }
            if (
                lastNativeClickTarget instanceof Node
                && targetBtn.contains(lastNativeClickTarget)
                && performance.now() - lastNativeClickAtMs < 140
            ) {
                return;
            }
            if (performance.now() - upTimestamp > 220) {
                return;
            }
            if (!targetBtn.isConnected || isElementDisabled(targetBtn)) {
                return;
            }
            targetBtn.click();
        }, NATIVE_CLICK_WAIT_MS);
    };

    window.addEventListener('click', onClickCapture, true);
    window.addEventListener('pointerdown', onPointerDownCapture, true);
    window.addEventListener('pointermove', onPointerMoveCapture, true);
    window.addEventListener('pointerup', onPointerUpCapture, true);
    window.addEventListener('pointercancel', onPointerCancelCapture, true);
    window.addEventListener('scroll', onScrollCapture, true);

    return () => {
        clearPendingTimer();
        window.removeEventListener('click', onClickCapture, true);
        window.removeEventListener('pointerdown', onPointerDownCapture, true);
        window.removeEventListener('pointermove', onPointerMoveCapture, true);
        window.removeEventListener('pointerup', onPointerUpCapture, true);
        window.removeEventListener('pointercancel', onPointerCancelCapture, true);
        window.removeEventListener('scroll', onScrollCapture, true);
    };
};
