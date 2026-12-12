import { useRef } from 'react';

// src/spatial/useLineDeckTransition.ts
// A/B 双层「整句切句」叠化状态机（Classic / Partita 共用；Cadenza / Tilt 复用其曲线与常量）：
// - 等功率叠化：进场 opacity = sin(p·π/2)，退场 opacity = cos(p·π/2)（交叉点 ≈ 0.707，总亮度恒定，无「中段变暗」）；
// - 进场 +5cm 前推并回落到 0，退场后撤 -12cm；
// - 退场可在行末前 0.12s 提前启动（与下一句接力），seek 跳转（|Δt|>1.35s）仍硬切；
// - 隐藏歌词（!showText）时退场只淡出 0.2s，不增长模糊、不后撤、不放大；
// - 全部 per-frame 路径零分配（共用 pose 对象与引用对象）。

export const LINE_SEEK_JUMP_SEC = 1.35;
export const LINE_ENTRY_PUSH_M = 0.05;
export const LINE_EXIT_PUSH_M = -0.12;
export const LINE_HANDOFF_LEAD_SEC = 0.12;
/** 下一句起点与当前句渲染结束点的最大间隔；超过则视为有空档，不提前退场 */
export const LINE_HANDOFF_MAX_GAP_SEC = 0.25;
export const LINE_SOFT_EXIT_SEC = 0.2;
const HALF_PI = Math.PI * 0.5;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** 等功率进场系数：p∈[0,1] → sin(p·π/2) */
export const equalPowerIn = (p: number): number => Math.sin(clamp01(p) * HALF_PI);
/** 等功率退场系数：p∈[0,1] → cos(p·π/2) */
export const equalPowerOut = (p: number): number => Math.cos(clamp01(p) * HALF_PI);

export interface LineDeckLineLike {
    startTime: number;
}

/**
 * 计算「提前接力」时刻：下一句已知且与当前句衔接（间隔 ≤ 0.25s 或重叠）时，
 * 在 min(当前句渲染结束, 下一句起点) 前 0.12s 起退场；否则返回 Infinity（保持原行为）。
 */
export const resolveLineHandoffTime = (
    line: LineDeckLineLike | null | undefined,
    next: LineDeckLineLike | null | undefined,
    lineRenderEnd: number,
): number => {
    if (!line || !next) return Number.POSITIVE_INFINITY;
    if (!(next.startTime > line.startTime)) return Number.POSITIVE_INFINITY;
    if (next.startTime - lineRenderEnd > LINE_HANDOFF_MAX_GAP_SEC) return Number.POSITIVE_INFINITY;
    const switchAt = Math.min(lineRenderEnd, next.startTime);
    // 极短句：不早于进场完成（0.30s）之后
    return Math.max(switchAt - LINE_HANDOFF_LEAD_SEC, line.startTime + 0.30);
};

export interface LineDeckStageLike {
    lineKey: string;
    renderProfile: { lineTransitionMode?: string } | null;
}

export interface LineDeckState<T extends LineDeckStageLike> {
    mode: 'idle' | 'active' | 'exiting';
    stageData: T | null;
    entryAge: number;
    exitAge: number;
    exitDur: number;
    exitStartOpacity: number;
    exitStartScale: number;
    exitStartBlur: number;
    exitTargetScale: number;
    lastScale: number;
    /** 退场仅淡出（隐藏歌词） */
    exitSoft: boolean;
    /** 由提前接力触发的退场（下一句尚未写入） */
    earlyExit: boolean;
}

export interface LineDeckPose {
    scale: number;
    /** 相对舞台基准的 Z 偏移（米）：进场 +0.05→0，退场 0→-0.12 */
    z: number;
}

export interface NumberRef {
    current: number;
}

const createDeck = <T extends LineDeckStageLike>(): LineDeckState<T> => ({
    mode: 'idle',
    stageData: null,
    entryAge: 0,
    exitAge: 0,
    exitDur: 0.30,
    exitStartOpacity: 0,
    exitStartScale: 1,
    exitStartBlur: 0,
    exitTargetScale: 1.10,
    lastScale: 1,
    exitSoft: false,
    earlyExit: false,
});

const resolveMode = (stage: LineDeckStageLike | null): string =>
    stage?.renderProfile?.lineTransitionMode ?? 'normal';

export class LineDeckController<T extends LineDeckStageLike> {
    readonly decks: [LineDeckState<T>, LineDeckState<T>] = [createDeck<T>(), createDeck<T>()];
    readonly opacity: [NumberRef, NumberRef] = [{ current: 0 }, { current: 0 }];
    readonly blur: [NumberRef, NumberRef] = [{ current: 0 }, { current: 0 }];
    readonly pose: LineDeckPose = { scale: 1, z: 0 };
    activeIdx: 0 | 1 = 0;
    private prevTime: number | null = null;
    private handoffKey = '';
    private handoffAt = Number.POSITIVE_INFINITY;

    /** 渲染期调用：登记当前句的提前接力时刻（Infinity 表示不提前） */
    setHandoff(lineKey: string, at: number): void {
        this.handoffKey = lineKey;
        this.handoffAt = at;
    }

    /** 切句帧临近时放大预热预算，保证下一句贴图在切换前上传完毕 */
    prewarmBudgetMs(now: number): number {
        return Number.isFinite(this.handoffAt) && now >= this.handoffAt - 1.5 ? 2.6 : 1.35;
    }

    private beginExit(idx: 0 | 1, showText: boolean, early: boolean): boolean {
        const deck = this.decks[idx];
        const stage = deck.stageData;
        if (deck.mode !== 'active' || !stage || this.opacity[idx].current <= 0.03) return false;
        const transMode = resolveMode(stage);
        if (transMode === 'none') return false;
        const isFast = transMode === 'fast';
        const soft = !showText;
        deck.mode = 'exiting';
        deck.exitAge = 0;
        deck.exitSoft = soft;
        deck.earlyExit = early;
        deck.exitDur = soft ? LINE_SOFT_EXIT_SEC : (isFast ? 0.16 : 0.30);
        deck.exitStartOpacity = this.opacity[idx].current;
        deck.exitStartScale = deck.lastScale;
        deck.exitStartBlur = this.blur[idx].current;
        deck.exitTargetScale = soft ? deck.lastScale : (isFast ? 1.04 : 1.10);
        return true;
    }

    /**
     * 渲染阶段同步调用（在 JSX 之前）：让 A/B 层 props 立即拿到各自稳定的 stageData。
     * targetStage 为 null 表示当前无句（或隐藏歌词）。
     */
    sync(targetStage: T | null, showText: boolean): void {
        const curIdx = this.activeIdx;
        const cur = this.decks[curIdx];
        const nextKey = targetStage?.lineKey ?? '';
        const handedOff = cur.mode === 'exiting' && cur.earlyExit;
        const curKey = cur.mode === 'active' || handedOff ? (cur.stageData?.lineKey ?? '') : '';
        if (nextKey === curKey) return;

        let writeIdx: 0 | 1 = curIdx;
        if (handedOff) {
            // 已提前退场：保持其淡出，把新句写入另一层
            cur.earlyExit = false;
            writeIdx = (1 - curIdx) as 0 | 1;
            this.activeIdx = writeIdx;
        } else if (cur.mode === 'active' && cur.stageData) {
            if (this.beginExit(curIdx, showText, false)) {
                writeIdx = (1 - curIdx) as 0 | 1;
                this.activeIdx = writeIdx;
            } else if (resolveMode(cur.stageData) === 'none' && this.opacity[curIdx].current > 0.03) {
                cur.mode = 'idle';
                cur.stageData = null;
            }
        }

        const nextDeck = this.decks[writeIdx];
        const nextOp = this.opacity[writeIdx];
        const nextBlur = this.blur[writeIdx];
        nextDeck.earlyExit = false;
        nextDeck.exitSoft = false;
        if (targetStage) {
            const transMode = resolveMode(targetStage);
            nextDeck.mode = 'active';
            nextDeck.stageData = targetStage;
            nextDeck.entryAge = 0;
            nextDeck.lastScale = transMode === 'none' ? 1 : transMode === 'fast' ? 0.96 : 0.90;
            nextOp.current = transMode === 'none' ? 1 : transMode === 'fast' ? 0.35 : 0;
            nextBlur.current = transMode === 'none' ? 0 : transMode === 'fast' ? 4.0 : 8.5;
        } else {
            nextDeck.mode = 'idle';
            nextDeck.stageData = null;
            nextOp.current = 0;
            nextBlur.current = 0;
        }
    }

    /**
     * 每帧开头调用：返回是否 seek 跳转；处理 seek 硬切与提前接力退场。
     */
    beginFrame(now: number, paused: boolean, showText: boolean): boolean {
        const isSeekJump = this.prevTime !== null && Math.abs(now - this.prevTime) > LINE_SEEK_JUMP_SEC;
        this.prevTime = now;

        for (let i = 0; i < 2; i += 1) {
            const deck = this.decks[i];
            if (isSeekJump && deck.mode === 'exiting') {
                if (deck.earlyExit) {
                    // 提前退场中被 seek：该句仍是当前句，硬切回完整显示
                    deck.mode = 'active';
                    deck.earlyExit = false;
                    deck.entryAge = 10;
                } else {
                    deck.mode = 'idle';
                    deck.stageData = null;
                }
            }
        }

        if (!isSeekJump && !paused && showText && Number.isFinite(this.handoffAt) && now >= this.handoffAt) {
            const idx = this.activeIdx;
            const deck = this.decks[idx];
            if (deck.mode === 'active' && deck.stageData && deck.stageData.lineKey === this.handoffKey) {
                this.beginExit(idx, showText, true);
            }
        }
        return isSeekJump;
    }

    /**
     * 推进一层：返回该层是否可见；pose / opacity / blur 通过共享对象与引用写出（零分配）。
     */
    step(idx: 0 | 1, dt: number): boolean {
        const deck = this.decks[idx];
        const opRef = this.opacity[idx];
        const blurRef = this.blur[idx];
        const pose = this.pose;

        if (deck.mode === 'idle' || !deck.stageData || !deck.stageData.renderProfile) {
            opRef.current = 0;
            blurRef.current = 0;
            return false;
        }

        pose.scale = 1;
        pose.z = 0;

        if (deck.mode === 'exiting') {
            deck.exitAge += dt;
            const p = clamp01(deck.exitAge / Math.max(0.08, deck.exitDur));
            const ease = 1 - Math.pow(1 - p, 3);
            opRef.current = deck.exitStartOpacity * equalPowerOut(p);
            pose.scale = deck.exitStartScale + (deck.exitTargetScale - deck.exitStartScale) * ease;
            if (deck.exitSoft) {
                blurRef.current = deck.exitStartBlur;
                pose.z = 0;
            } else {
                blurRef.current = Math.max(deck.exitStartBlur, 8.5 * ease);
                pose.z = LINE_EXIT_PUSH_M * ease;
            }
            if (p >= 0.995 || opRef.current <= 0.004) {
                deck.mode = 'idle';
                deck.stageData = null;
                deck.earlyExit = false;
                opRef.current = 0;
                blurRef.current = 0;
                return false;
            }
            return true;
        }

        deck.entryAge += dt;
        const transMode = resolveMode(deck.stageData);
        if (transMode === 'none') {
            opRef.current = 1;
            blurRef.current = 0;
        } else if (transMode === 'fast') {
            const p = clamp01(deck.entryAge / 0.16);
            const ease = 1 - (1 - p) * (1 - p);
            opRef.current = 0.35 + 0.65 * equalPowerIn(p);
            pose.scale = 0.96 + 0.04 * ease;
            blurRef.current = 4.0 * (1 - ease);
            pose.z = LINE_ENTRY_PUSH_M * (1 - ease);
        } else {
            const p = clamp01(deck.entryAge / 0.30);
            const ease = 1 - Math.pow(1 - p, 3);
            opRef.current = equalPowerIn(p);
            pose.scale = 0.90 + 0.10 * ease;
            blurRef.current = 8.5 * (1 - ease);
            pose.z = LINE_ENTRY_PUSH_M * (1 - ease);
        }
        deck.lastScale = pose.scale;
        return true;
    }
}

export const useLineDeckTransition = <T extends LineDeckStageLike>(): LineDeckController<T> => {
    const ref = useRef<LineDeckController<T> | null>(null);
    if (ref.current === null) {
        ref.current = new LineDeckController<T>();
    }
    return ref.current;
};
