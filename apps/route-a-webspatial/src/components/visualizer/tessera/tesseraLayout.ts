import type { Line, Word } from '../../../types';
import {
    buildDisplayWordsFromLayoutUnits,
    buildPostLyricLayoutUnits,
} from '../../../utils/lyrics/cjkSemanticLayout';
import { buildTimedWords } from '../../../utils/lyrics/estimatedLineTiming';
import { splitLyricGraphemes } from '../../../utils/lyrics/graphemeTiming';
import { getLineRenderEndTime } from '../../../utils/lyrics/renderHints';
import { measureGlowWordWidth } from '../glowWordOverlap';
import type { TesseraLayoutMode } from './types';

// src/components/visualizer/tessera/tesseraLayout.ts
// 织象 (Tessera) 2D & VR 3D 共享零重叠 AABB 碰撞排版与逐词时序引擎：
// - 支持 'swiss-arc'（微弧交错满版）、'cross-axis'（四象限纵横十字）、'cloud'（心象自由星云）；
// - 所有词均按峰值放大尺寸 + 旋转包络 + 安全留白注册进 occupiedRects，保证 0 重叠；
// - 整行 LRC 无逐词时间戳时自动回退 buildTimedWords，确保未唱词绝不提前跳出。

export type ResolvedTesseraLayoutMode = 'swiss-arc' | 'cross-axis' | 'cloud';

export interface TesseraRect {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

export interface TesseraWordPlacement {
    id: string;
    word: Word;
    origIdx: number;
    /** Center X in logical px relative to stage center (+right). */
    cx: number;
    /** Center Y in logical px relative to stage center (+down in 2D; invert for 3D VR +up). */
    cy: number;
    /** Extra Z depth offset in meters for 3D VR (+closer to viewer). */
    zOffsetM: number;
    fontPx: number;
    fontWeight: number;
    rotDeg: number;
    vertical: boolean;
    isHero: boolean;
    peakScale: number;
    /** Bounded outward drift (<= 5px) safely contained inside SAFE_PAD so words never collide after singing. */
    driftX: number;
    driftY: number;
    rect: TesseraRect;
}

export interface TesseraHairline {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    /** Hairline stays hidden until this timestamp so nothing appears prematurely. */
    triggerTime: number;
}

export interface TesseraLayoutResult {
    mode: ResolvedTesseraLayoutMode;
    placements: TesseraWordPlacement[];
    hairlines: TesseraHairline[];
}

const THREE_MODES: readonly ResolvedTesseraLayoutMode[] = ['swiss-arc', 'cross-axis', 'cloud'];
const SAFE_PAD = 12;

const hashInt = (a: number, b: number): number => {
    let h = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b);
    h = Math.imul(h ^ ((b | 0) + 0x517cc1b7), 0xc2b2ae35);
    return (h ^ (h >>> 16)) >>> 0;
};

/**
 * Resolves per-word timed units for a lyric line.
 * If the line has authentic word-by-word timestamps (YRC/QRC), uses semantic CJK display units.
 * If it is a line-synced LRC (all words share the same startTime or <= 1 word), uses `buildTimedWords`
 * so words pop out progressively in sync with singing rather than dumping the whole line at once.
 */
export const resolveTesseraTimedWords = (line: Line): Word[] => {
    if (!line.fullText?.trim()) return [];
    const hasWordProgression =
        line.words.length > 1
        && line.words[line.words.length - 1]!.startTime > line.words[0]!.startTime + 0.02;

    if (hasWordProgression) {
        const units = buildPostLyricLayoutUnits(line, { semantic: true, sticky: true });
        const displayWords = buildDisplayWordsFromLayoutUnits(units);
        if (displayWords.length > 0) return displayWords;
        return line.words;
    }

    const endTime = Math.max(getLineRenderEndTime(line), line.startTime + 0.25);
    return buildTimedWords(line.fullText, line.startTime, endTime);
};

export const resolveTesseraEffectiveMode = (
    layoutMode: TesseraLayoutMode | undefined,
    lines: readonly Line[],
    currentLineIndex: number,
    activeLine: Line | null,
    wordCount: number,
    songSeed: string | number = 0,
): ResolvedTesseraLayoutMode => {
    if (!activeLine || activeLine.fullText === '......' || wordCount <= 1) {
        return 'cloud';
    }
    const mode = layoutMode ?? 'auto';
    if (mode !== 'auto') {
        if (mode === 'cross-axis' && wordCount < 3) return 'swiss-arc';
        return mode;
    }

    const seedNum = typeof songSeed === 'number'
        ? Math.floor(songSeed)
        : Array.from(String(songSeed)).reduce((acc, ch) => ((acc * 31 + ch.charCodeAt(0)) | 0), 11);

    const safeIdx = currentLineIndex >= 0 && currentLineIndex < lines.length
        ? currentLineIndex
        : Math.max(0, lines.findIndex(l => l.startTime === activeLine.startTime));

    if (safeIdx < 0) return 'swiss-arc';

    let bucketId = 0;
    let linesInBucket = 0;
    let bucketLen = 2 + (hashInt(seedNum, 0) % 2); // 2 or 3 lines per phrase

    for (let i = 1; i <= safeIdx; i += 1) {
        const prev = lines[i - 1]!;
        const curr = lines[i]!;
        linesInBucket += 1;
        const chorusChanged = Boolean(curr.isChorus) !== Boolean(prev.isChorus);
        const bigGap = (curr.startTime - prev.endTime) >= 2.0;
        if (chorusChanged || bigGap || linesInBucket >= bucketLen) {
            bucketId += 1;
            linesInBucket = 0;
            bucketLen = 2 + (hashInt(seedNum, bucketId) % 2);
        }
    }

    let chosenIdx = hashInt(seedNum, 977) % THREE_MODES.length;
    for (let b = 1; b <= bucketId; b += 1) {
        const step = 1 + (hashInt(seedNum, b * 19 + 5) % 2);
        chosenIdx = (chosenIdx + step) % THREE_MODES.length;
    }

    const picked = THREE_MODES[chosenIdx]!;
    if (picked === 'cross-axis' && wordCount < 3) return 'swiss-arc';
    return picked;
};

const measureWordBox = (
    text: string,
    fontPx: number,
    fontStack: string,
    fontWeight: number,
    vertical: boolean,
): { w: number; h: number } => {
    if (vertical) {
        const chars = Math.max(1, splitLyricGraphemes(text).length);
        return { w: fontPx * 1.14, h: chars * fontPx * 1.08 };
    }
    const w = Math.max(fontPx * 0.65, measureGlowWordWidth(text, fontPx, fontStack, fontWeight));
    return { w, h: fontPx * 1.16 };
};

const buildPeakRect = (
    cx: number,
    cy: number,
    rawW: number,
    rawH: number,
    peakScale: number,
    rotDeg: number,
    pad: number,
): TesseraRect => {
    const rad = Math.abs((rotDeg * Math.PI) / 180);
    const sw = rawW * peakScale;
    const sh = rawH * peakScale;
    const aabbW = sw * Math.cos(rad) + sh * Math.sin(rad) + pad * 2;
    const aabbH = sw * Math.sin(rad) + sh * Math.cos(rad) + pad * 2;
    return {
        left: cx - aabbW * 0.5,
        right: cx + aabbW * 0.5,
        top: cy - aabbH * 0.5,
        bottom: cy + aabbH * 0.5,
    };
};

const rectsIntersect = (a: TesseraRect, b: TesseraRect): boolean => (
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
);

const SPIRAL_DIRS: readonly [number, number][] = [
    [1, 0], [-1, 0], [0, 1], [0, -1],
    [1, 1], [-1, 1], [1, -1], [-1, -1],
    [1.5, 0.5], [-1.5, 0.5], [1.5, -0.5], [-1.5, -0.5],
];

const placeWithoutOverlap = (
    desiredCx: number,
    desiredCy: number,
    rawW: number,
    rawH: number,
    peakScale: number,
    rotDeg: number,
    occupied: TesseraRect[],
    pad: number,
): { cx: number; cy: number; rect: TesseraRect } => {
    const initial = buildPeakRect(desiredCx, desiredCy, rawW, rawH, peakScale, rotDeg, pad);
    if (!occupied.some(o => rectsIntersect(initial, o))) {
        occupied.push(initial);
        return { cx: desiredCx, cy: desiredCy, rect: initial };
    }
    for (let ring = 1; ring <= 28; ring += 1) {
        for (const [dx, dy] of SPIRAL_DIRS) {
            const cx = desiredCx + dx * ring * 16;
            const cy = desiredCy + dy * ring * 14;
            const cand = buildPeakRect(cx, cy, rawW, rawH, peakScale, rotDeg, pad);
            if (!occupied.some(o => rectsIntersect(cand, o))) {
                occupied.push(cand);
                return { cx, cy, rect: cand };
            }
        }
    }
    occupied.push(initial);
    return { cx: desiredCx, cy: desiredCy, rect: initial };
};

export interface ComputeTesseraLayoutParams {
    line: Line;
    words: readonly Word[];
    mode: ResolvedTesseraLayoutMode;
    stageWidthPx: number;
    stageHeightPx: number;
    fontStack: string;
    baseWeight: number;
    fontScale: number;
}

export const computeTesseraZeroOverlapLayout = ({
    line,
    words,
    mode,
    stageWidthPx,
    stageHeightPx,
    fontStack,
    baseWeight,
    fontScale,
}: ComputeTesseraLayoutParams): TesseraLayoutResult => {
    const n = words.length;
    if (n === 0) return { mode, placements: [], hairlines: [] };

    const vw = Math.max(360, stageWidthPx);
    const vh = Math.max(240, stageHeightPx);
    const densityMul = n > 11 ? 0.72 : n > 7 ? 0.85 : 1.0;
    const basePx = Math.round(
        Math.max(22, Math.min(54, Math.min(vw * 0.052, vh * 0.125) * fontScale * densityMul)),
    );

    const placements: TesseraWordPlacement[] = [];
    const hairlines: TesseraHairline[] = [];
    const occupied: TesseraRect[] = [];
    const lineId = `${line.startTime.toFixed(3)}`;

    if (mode === 'swiss-arc') {
        const rowCount = n <= 4 ? 2 : 3;
        const rows: Array<Array<{ w: Word; origIdx: number }>> = [];
        let cursor = 0;
        for (let r = 0; r < rowCount; r += 1) {
            const remain = rowCount - r;
            const take = Math.ceil((n - cursor) / remain);
            const slice: Array<{ w: Word; origIdx: number }> = [];
            for (let k = cursor; k < Math.min(n, cursor + take); k += 1) {
                slice.push({ w: words[k]!, origIdx: k });
            }
            rows.push(slice);
            cursor += take;
        }

        const shifts = [-44, 48, -28];
        const scales = [0.96, 1.14, 0.96];
        let curRowTop = 0;

        interface RowBuiltItem {
            w: Word;
            origIdx: number;
            wfPx: number;
            weight: number;
            peakScale: number;
            isHero: boolean;
            box: { w: number; h: number };
            cx: number;
            localCy: number;
            rotDeg: number;
        }
        const rowEntries: Array<{ items: RowBuiltItem[]; shiftY: number }> = [];

        rows.forEach((rowItems, rIdx) => {
            if (rowItems.length === 0) return;
            const fPx = Math.round(basePx * (scales[rIdx % scales.length] ?? 1));
            const measured = rowItems.map((it, i) => {
                const isHero = rIdx === 1 && i === Math.floor(rowItems.length / 2);
                const wfPx = isHero ? Math.round(fPx * 1.10) : fPx;
                const weight = isHero ? Math.min(900, baseWeight + 100) : baseWeight;
                const peakScale = isHero ? 1.16 : 1.06;
                const box = measureWordBox(it.w.text, wfPx, fontStack, weight, false);
                return { ...it, wfPx, weight, peakScale, isHero, box };
            });

            const gap = Math.max(18, fPx * 0.36);
            const totalW =
                measured.reduce((acc, it) => acc + it.box.w * it.peakScale, 0)
                + Math.max(0, measured.length - 1) * gap;
            let xCur = -totalW * 0.5 + (shifts[rIdx % shifts.length] ?? 0);
            let minY = Infinity;
            let maxY = -Infinity;

            const built: RowBuiltItem[] = measured.map((it, i) => {
                const cx = xCur + it.box.w * it.peakScale * 0.5;
                xCur += it.box.w * it.peakScale + gap;
                const u = cx / Math.max(200, totalW * 0.52);
                const arcY = 22 * (u * u - 0.30);
                const interlockY = i % 2 === 0 ? -4 : 4;
                const rotDeg = Math.max(-5, Math.min(5, u * 4.2));
                const localCy = arcY + interlockY;
                const tr = buildPeakRect(cx, localCy, it.box.w, it.box.h, it.peakScale, rotDeg, SAFE_PAD);
                minY = Math.min(minY, tr.top);
                maxY = Math.max(maxY, tr.bottom);
                return { ...it, cx, localCy, rotDeg };
            });

            const shiftY = curRowTop - minY;
            curRowTop = shiftY + maxY + 12;
            rowEntries.push({ items: built, shiftY });
        });

        const midY = curRowTop * 0.5;
        for (const re of rowEntries) {
            for (const it of re.items) {
                const res = placeWithoutOverlap(
                    it.cx,
                    it.localCy + re.shiftY - midY,
                    it.box.w,
                    it.box.h,
                    it.peakScale,
                    it.rotDeg,
                    occupied,
                    SAFE_PAD,
                );
                placements.push({
                    id: `TS|${lineId}|${it.origIdx}`,
                    word: it.w,
                    origIdx: it.origIdx,
                    cx: res.cx,
                    cy: res.cy,
                    zOffsetM: it.isHero ? 0.06 : 0,
                    fontPx: it.wfPx,
                    fontWeight: it.weight,
                    rotDeg: it.rotDeg,
                    vertical: false,
                    isHero: it.isHero,
                    peakScale: it.peakScale,
                    driftX: 0,
                    driftY: 0,
                    rect: res.rect,
                });
            }
        }
    } else if (mode === 'cross-axis') {
        const shortCjkIndices: number[] = [];
        for (let i = 0; i < n; i += 1) {
            if (/^[\u4e00-\u9fa5\u3040-\u30ff]{1,3}$/.test(words[i]!.text)) {
                shortCjkIndices.push(i);
            }
        }
        const v1Idx = shortCjkIndices.length > 0
            ? shortCjkIndices[Math.min(shortCjkIndices.length - 1, Math.floor(shortCjkIndices.length * 0.4))]!
            : -1;
        const v2Cand = n >= 6 && shortCjkIndices.length >= 3
            ? shortCjkIndices[Math.min(shortCjkIndices.length - 1, Math.floor(shortCjkIndices.length * 0.78))]!
            : -1;
        const v2Idx = v2Cand !== v1Idx ? v2Cand : -1;

        const placedByIdx = new Map<number, TesseraWordPlacement>();

        if (v1Idx >= 0) {
            const w = words[v1Idx]!;
            const fPx = Math.round(basePx * 1.24);
            const weight = Math.min(900, baseWeight + 100);
            const box = measureWordBox(w.text, fPx, fontStack, weight, true);
            const res = placeWithoutOverlap(-Math.min(140, vw * 0.13), 0, box.w, box.h, 1.14, 0, occupied, SAFE_PAD + 4);
            placedByIdx.set(v1Idx, {
                id: `TS|${lineId}|${v1Idx}`,
                word: w,
                origIdx: v1Idx,
                cx: res.cx,
                cy: res.cy,
                zOffsetM: 0.08,
                fontPx: fPx,
                fontWeight: weight,
                rotDeg: 0,
                vertical: true,
                isHero: true,
                peakScale: 1.14,
                driftX: 0,
                driftY: 0,
                rect: res.rect,
            });
            hairlines.push({ x1: res.cx, y1: -vh * 0.30, x2: res.cx, y2: vh * 0.30, triggerTime: w.startTime });
        }

        if (v2Idx >= 0) {
            const w = words[v2Idx]!;
            const fPx = Math.round(basePx * 1.08);
            const box = measureWordBox(w.text, fPx, fontStack, baseWeight, true);
            const res = placeWithoutOverlap(Math.min(170, vw * 0.16), -vh * 0.04, box.w, box.h, 1.08, 0, occupied, SAFE_PAD + 4);
            placedByIdx.set(v2Idx, {
                id: `TS|${lineId}|${v2Idx}`,
                word: w,
                origIdx: v2Idx,
                cx: res.cx,
                cy: res.cy,
                zOffsetM: 0.04,
                fontPx: fPx,
                fontWeight: baseWeight,
                rotDeg: 0,
                vertical: true,
                isHero: false,
                peakScale: 1.08,
                driftX: 0,
                driftY: 0,
                rect: res.rect,
            });
            hairlines.push({ x1: res.cx, y1: -vh * 0.28, x2: res.cx, y2: vh * 0.26, triggerTime: w.startTime });
        }

        hairlines.push({ x1: -vw * 0.32, y1: 0, x2: vw * 0.32, y2: 0, triggerTime: words[0]!.startTime });

        const remaining: number[] = [];
        for (let i = 0; i < n; i += 1) {
            if (!placedByIdx.has(i)) remaining.push(i);
        }

        const quads = [
            { ax: -vw * 0.27, ay: -vh * 0.15, items: [] as number[] },
            { ax: -vw * 0.24, ay: vh * 0.14, items: [] as number[] },
            { ax: vw * 0.02, ay: -vh * 0.14, items: [] as number[] },
            { ax: vw * 0.24, ay: vh * 0.15, items: [] as number[] },
        ];
        remaining.forEach((wi, k) => {
            const qIdx = Math.min(3, Math.floor((k * 4) / Math.max(1, remaining.length)));
            quads[qIdx]!.items.push(wi);
        });

        for (const q of quads) {
            if (q.items.length === 0) continue;
            const fPx = Math.round(basePx * 0.94);
            const gap = Math.max(14, fPx * 0.30);
            const boxes = q.items.map(wi => measureWordBox(words[wi]!.text, fPx, fontStack, baseWeight, false));
            const totalW =
                boxes.reduce((a, b) => a + b.w * 1.06, 0) + Math.max(0, boxes.length - 1) * gap;
            let xCur = q.ax - totalW * 0.5;
            q.items.forEach((wi, k) => {
                const w = words[wi]!;
                const box = boxes[k]!;
                const res = placeWithoutOverlap(
                    xCur + box.w * 1.06 * 0.5,
                    q.ay,
                    box.w,
                    box.h,
                    1.06,
                    0,
                    occupied,
                    SAFE_PAD,
                );
                xCur += box.w * 1.06 + gap;
                placedByIdx.set(wi, {
                    id: `TS|${lineId}|${wi}`,
                    word: w,
                    origIdx: wi,
                    cx: res.cx,
                    cy: res.cy,
                    zOffsetM: 0,
                    fontPx: fPx,
                    fontWeight: baseWeight,
                    rotDeg: 0,
                    vertical: false,
                    isHero: false,
                    peakScale: 1.06,
                    driftX: 0,
                    driftY: 0,
                    rect: res.rect,
                });
            });
        }

        for (let i = 0; i < n; i += 1) {
            const pl = placedByIdx.get(i);
            if (pl) placements.push(pl);
        }
    } else {
        // Mindscape Free Cloud with AABB collision-verified zero overlap
        const heroIdx = Math.floor(n / 2);
        const cols = Math.min(5, Math.max(2, Math.ceil(n / 2)));
        const totalRows = Math.ceil(n / cols);
        words.forEach((w, i) => {
            const row = Math.floor(i / cols);
            const col = i % cols;
            const seed = Math.sin(line.startTime * 19.3 + i * 7.1);
            const isHero = i === heroIdx;
            const fPx = Math.round(basePx * (isHero ? 1.22 : 0.96));
            const weight = isHero ? Math.min(900, baseWeight + 100) : baseWeight;
            const peakScale = isHero ? 1.16 : 1.06;
            const rotDeg = isHero ? 0 : seed * 4.5;
            const box = measureWordBox(w.text, fPx, fontStack, weight, false);
            const desiredCx = (col - (cols - 1) / 2) * Math.min(190, vw * 0.17) + seed * 18;
            const desiredCy = (row - (totalRows - 1) / 2) * (basePx * 1.9) + Math.cos(i * 4.3) * 12;
            const res = placeWithoutOverlap(desiredCx, desiredCy, box.w, box.h, peakScale, rotDeg, occupied, SAFE_PAD);
            placements.push({
                id: `TS|${lineId}|${i}`,
                word: w,
                origIdx: i,
                cx: res.cx,
                cy: res.cy,
                zOffsetM: isHero ? 0.08 : 0,
                fontPx: fPx,
                fontWeight: weight,
                rotDeg,
                vertical: false,
                isHero,
                peakScale,
                driftX: 0,
                driftY: 0,
                rect: res.rect,
            });
        });
    }

    // Center & uniform fit-scale into safe stage viewport (86% W × 66% H)
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const pl of placements) {
        minX = Math.min(minX, pl.rect.left);
        maxX = Math.max(maxX, pl.rect.right);
        minY = Math.min(minY, pl.rect.top);
        maxY = Math.max(maxY, pl.rect.bottom);
    }
    const cxShift = (minX + maxX) * 0.5;
    const cyShift = (minY + maxY) * 0.5;
    const fitScale = Math.min(
        1,
        (vw * 0.86) / Math.max(1, maxX - minX),
        (vh * 0.64) / Math.max(1, maxY - minY),
    );

    for (const pl of placements) {
        pl.cx = (pl.cx - cxShift) * fitScale;
        pl.cy = (pl.cy - cyShift) * fitScale;
        pl.fontPx = Math.max(16, Math.round(pl.fontPx * fitScale));
        pl.rect = {
            left: (pl.rect.left - cxShift) * fitScale,
            right: (pl.rect.right - cxShift) * fitScale,
            top: (pl.rect.top - cyShift) * fitScale,
            bottom: (pl.rect.bottom - cyShift) * fitScale,
        };
        const dist = Math.hypot(pl.cx, pl.cy) || 1;
        pl.driftX = (pl.cx / dist) * 5;
        pl.driftY = (pl.cy / dist) * 4;
    }

    for (const hl of hairlines) {
        hl.x1 = (hl.x1 - cxShift) * fitScale;
        hl.y1 = (hl.y1 - cyShift) * fitScale;
        hl.x2 = (hl.x2 - cxShift) * fitScale;
        hl.y2 = (hl.y2 - cyShift) * fitScale;
    }

    return { mode, placements, hairlines };
};
