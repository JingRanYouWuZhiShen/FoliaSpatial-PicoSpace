import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import type { MotionValue } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import type { Line, SongResult, StageLoopMode, Theme, VisualizerMode } from '../types';
import { getVisualizerModeLabel, VISUALIZER_REGISTRY } from '../components/visualizer/registry';
import { useAudioSettingsStore } from '../stores/useAudioSettingsStore';
import {
    getSpatialVrBackgroundModeLabel,
    spatialChromeLivePose,
    usePicoSpatialStore,
} from './usePicoSpatialStore';
import { loadCorsSafeImage } from './spatialCoverLoader';
import { SpatialInteractiveMesh } from './SpatialXrInputSystem';

// src/spatial/SpatialFoliaChrome3D.tsx
// PICO Space Pro (PICO OS 6) 纯 VR 弧面空间播控套件：
// - 原始收起态：居中曲率胶囊 [ (圆形封面) 歌名/作者 [↩ 返回按钮] ] + 右侧常驻 [⌖ 重回视野中心] 圆钮 + 下方 ◎ 空间拖拽锚点
// - 注视 ◎：右侧浮出 ⤢（展开）/ —（收起），共享 850ms 悬停停留防抖与隐形连桥保活区
// - 展开态：左胶囊平滑左滑，展开 Folia 中部控制条（播放/暂停、< 歌名 >、进度条、循环、歌词时间轴）及右侧 [⚙ 调节] + [⌖ 重回视野中心] 双圆钮
// - 点击中部歌名 / 歌词时间轴：在中部控制条正上方展开弧面「快捷控制 / 歌词跳转」双标签菜单
// - 按住 ◎ 拖拽：沿以眼为中心的球面自由调整整条播控栏的水平/俯仰位置并自动本地记忆；短按脉冲引导 ⤢，双击一键回正

const UI_FONT = 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
const MONO_FONT = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

const R_CURVE = 1.15;
const BAR_DIST_VR = 0.98;
const INITIAL_BAR_YAW = 0;
const INITIAL_BAR_PITCH = -0.32;
const BAR_YAW_MIN = -0.85;
const BAR_YAW_MAX = 0.85;
const BAR_PITCH_MIN = -0.68;
const BAR_PITCH_MAX = 0.28;
const BAR_POSE_STORAGE_KEY = 'folia_pico_bar_pose_v1';
const GLASS_RIM_THICKNESS_M = 0.006; // 6mm 磨砂玻璃立体侧沿倒角厚度

const LEFT_PILL_W = 0.42;
const LEFT_PILL_H = 0.132;
const LEFT_PILL_CW = 840;
const LEFT_PILL_CH = 264;
const LEFT_PILL_COLLAPSED_S = -0.072;
const LEFT_PILL_EXPANDED_S = -0.66;

const CAPSULE_W = 0.84;
const CAPSULE_H = 0.156;
const CAPSULE_CW = 1680;
const CAPSULE_CH = 312;

const HANDLE_S = 0.515;
const RECENTER_COLLAPSED_S = 0.228;
const RECENTER_EXPANDED_S = 0.658;
const HANDLE_VISUAL_SIZE = 0.112;
const HANDLE_HIT_SIZE = 0.124;

const ORB_VISUAL_SIZE = 0.054;
const ORB_HIT_SIZE = 0.072;
const TOGGLE_OFFSET_X = 0.078;

const CENTER_MENU_W = 0.78;
const CENTER_MENU_H = 0.50;
const CENTER_MENU_CW = 1560;
const CENTER_MENU_CH = 1000;

const PANEL_W = 0.54;
const PANEL_H = 0.710;
const PANEL_CW = 1080;
const PANEL_CH = 1420;

// 连续滑块在各自同心圆弧卡片局部坐标系下的弧长区间 [sMin, sMax]
const SEEK_S_MIN = (376 / CAPSULE_CW - 0.5) * CAPSULE_W;
const SEEK_S_MAX = ((376 + 840) / CAPSULE_CW - 0.5) * CAPSULE_W;
const CM_VOL_S_MIN = (348 / CENTER_MENU_CW - 0.5) * CENTER_MENU_W;
const CM_VOL_S_MAX = ((348 + 1144) / CENTER_MENU_CW - 0.5) * CENTER_MENU_W;
const PANEL_VOL_S_MIN = (516 / PANEL_CW - 0.5) * PANEL_W;
const PANEL_VOL_S_MAX = ((516 + 508) / PANEL_CW - 0.5) * PANEL_W;

const QUEUE_PAGE_SIZE = 5;
const LYRICS_PAGE_SIZE = 5;

const _invParentMat = new THREE.Matrix4();
const _localOrigin = new THREE.Vector3();
const _localDir = new THREE.Vector3();
const _sphereHit = new THREE.Vector3();
const _invSliderMat = new THREE.Matrix4();
const _sliderLocalOrigin = new THREE.Vector3();
const _sliderLocalEnd = new THREE.Vector3();
const _sliderLocalDir = new THREE.Vector3();

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

const loadPersistedBarPose = (): { yaw: number; pitch: number } => {
    if (typeof window === 'undefined') {
        return { yaw: INITIAL_BAR_YAW, pitch: INITIAL_BAR_PITCH };
    }
    try {
        const raw = window.localStorage.getItem(BAR_POSE_STORAGE_KEY);
        if (!raw) return { yaw: INITIAL_BAR_YAW, pitch: INITIAL_BAR_PITCH };
        const parsed = JSON.parse(raw) as { yaw?: unknown; pitch?: unknown };
        if (typeof parsed.yaw === 'number' && Number.isFinite(parsed.yaw)
            && typeof parsed.pitch === 'number' && Number.isFinite(parsed.pitch)) {
            return {
                yaw: THREE.MathUtils.clamp(parsed.yaw, BAR_YAW_MIN, BAR_YAW_MAX),
                pitch: THREE.MathUtils.clamp(parsed.pitch, BAR_PITCH_MIN, BAR_PITCH_MAX),
            };
        }
    } catch {
        // Ignore storage read failure
    }
    return { yaw: INITIAL_BAR_YAW, pitch: INITIAL_BAR_PITCH };
};

const persistBarPose = (yaw: number, pitch: number): void => {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(
            BAR_POSE_STORAGE_KEY,
            JSON.stringify({
                yaw: Number(THREE.MathUtils.clamp(yaw, BAR_YAW_MIN, BAR_YAW_MAX).toFixed(4)),
                pitch: Number(THREE.MathUtils.clamp(pitch, BAR_PITCH_MIN, BAR_PITCH_MAX).toFixed(4)),
            }),
        );
    } catch {
        // Ignore storage quota / sandbox errors
    }
};

/**
 * 同心圆柱弧面滑块无界解析投影解算：
 * 拖拽一旦启动，不再依赖 raycaster.intersectObject 命中窄条网格，而是将世界射线变换至滑块所属卡片局部坐标系，
 * 与半径 R = 1.15m 的无限高同心圆柱面求正面交角 θ，映射为弧长 s ∈ [sMin, sMax] 得出归一化比例 ratio01。
 * 手腕或视线上下偏移 20cm 依然 100% 连续跟手不断连。
 */
export const projectRayToArcSliderRatio = (
    rayOriginWorld: THREE.Vector3,
    rayDirWorld: THREE.Vector3,
    sliderGroup: THREE.Object3D | null,
    sMin: number,
    sMax: number,
    radius = R_CURVE,
): number | null => {
    if (!sliderGroup || sMax <= sMin) return null;
    sliderGroup.updateMatrixWorld();
    _invSliderMat.copy(sliderGroup.matrixWorld).invert();
    _sliderLocalOrigin.copy(rayOriginWorld).applyMatrix4(_invSliderMat);
    _sliderLocalEnd.copy(rayOriginWorld).add(rayDirWorld).applyMatrix4(_invSliderMat);
    _sliderLocalDir.subVectors(_sliderLocalEnd, _sliderLocalOrigin);
    if (_sliderLocalDir.lengthSq() < 1e-10) return null;
    _sliderLocalDir.normalize();

    const ox = _sliderLocalOrigin.x;
    const uz = _sliderLocalOrigin.z - radius;
    const dx = _sliderLocalDir.x;
    const dz = _sliderLocalDir.z;

    const a = dx * dx + dz * dz;
    if (a < 1e-8) return null;
    const b = 2 * (ox * dx + uz * dz);
    const c = ox * ox + uz * uz - radius * radius;
    const disc = b * b - 4 * a * c;

    let hitX: number;
    let hitUz: number;
    if (disc >= 0) {
        const sqrtD = Math.sqrt(disc);
        const t1 = (-b - sqrtD) / (2 * a);
        const t2 = (-b + sqrtD) / (2 * a);
        const uz1 = uz + t1 * dz;
        const uz2 = uz + t2 * dz;
        // 取靠近观察者正面凹弧 (uz < 0, z ≈ 0) 的圆柱交点
        const t = uz2 <= uz1 ? t2 : t1;
        hitX = ox + t * dx;
        hitUz = uz + t * dz;
    } else {
        const tClosest = -b / (2 * a);
        hitX = ox + tClosest * dx;
        return hitX < 0 ? 0 : 1;
    }

    const theta = Math.atan2(hitX, -hitUz);
    const s = theta * radius;
    return clamp01((s - sMin) / (sMax - sMin));
};

const formatTime = (sec: number): string => {
    if (!Number.isFinite(sec) || sec <= 0) return '00:00';
    const total = Math.floor(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

const roundedRect = (
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
) => {
    const rad = Math.min(r, w * 0.5, h * 0.5);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
};

const truncateText = (
    ctx: CanvasRenderingContext2D,
    text: string,
    maxWidth: number,
): string => {
    if (!text) return '';
    if (ctx.measureText(text).width <= maxWidth) return text;
    let out = text;
    while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
        out = out.slice(0, -1);
    }
    return `${out}…`;
};

const contrastInkForHex = (color: string, fallback: string): string => {
    const hex = color.trim();
    const m = /^#([0-9a-f]{6})$/i.exec(hex);
    if (!m) return fallback;
    const n = parseInt(m[1], 16);
    const r = (n >> 16) & 255;
    const g = (n >> 8) & 255;
    const b = n & 255;
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance > 0.58 ? '#09090b' : '#ffffff';
};

const ensureBrightAccentOnDark = (color: string, fallback = '#38bdf8'): string => {
    const hex = color.trim();
    const m = /^#([0-9a-f]{6})$/i.exec(hex);
    if (!m) return fallback;
    const n = parseInt(m[1], 16);
    const r = (n >> 16) & 255;
    const g = (n >> 8) & 255;
    const b = n & 255;
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance >= 0.36 ? hex : fallback;
};

// --- Concentric Cylindrical Arc Geometry Helpers ---

const placeOnArc = (s: number, radius = R_CURVE) => {
    const theta = s / radius;
    return {
        x: Math.sin(theta) * radius,
        z: radius - Math.cos(theta) * radius,
        rotY: -theta,
    };
};

const buildCurvedCardGeometry = (
    arcWidth: number,
    height: number,
    radius = R_CURVE,
    segs = 28,
): THREE.BufferGeometry => {
    const geom = new THREE.PlaneGeometry(arcWidth, height, segs, 1);
    const pos = geom.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
        const s = pos.getX(i);
        const y = pos.getY(i);
        const theta = s / radius;
        pos.setXYZ(
            i,
            Math.sin(theta) * radius,
            y,
            radius - Math.cos(theta) * radius,
        );
    }
    pos.needsUpdate = true;
    geom.computeVertexNormals();
    return geom;
};

const buildCurvedPatchGeometry = (
    cxPx: number,
    cyPx: number,
    bwPx: number,
    bhPx: number,
    canvasW: number,
    canvasH: number,
    cardArcW: number,
    cardH: number,
    radius = R_CURVE,
    zOffset = 0.004,
    segs = 8,
): THREE.BufferGeometry => {
    const sMin = ((cxPx - bwPx * 0.5) / canvasW - 0.5) * cardArcW;
    const sMax = ((cxPx + bwPx * 0.5) / canvasW - 0.5) * cardArcW;
    const yMax = (0.5 - (cyPx - bhPx * 0.5) / canvasH) * cardH;
    const yMin = (0.5 - (cyPx + bhPx * 0.5) / canvasH) * cardH;
    const rOut = Math.max(0.1, radius - zOffset);

    const geom = new THREE.PlaneGeometry(1, 1, segs, 1);
    const pos = geom.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
        const u = pos.getX(i) + 0.5;
        const v = pos.getY(i) + 0.5;
        const s = sMin + u * (sMax - sMin);
        const y = yMin + v * (yMax - yMin);
        const theta = s / radius;
        pos.setXYZ(
            i,
            Math.sin(theta) * rOut,
            y,
            radius - Math.cos(theta) * rOut,
        );
    }
    pos.needsUpdate = true;
    geom.computeVertexNormals();
    return geom;
};

/**
 * 构建弧面卡片 6mm 磨砂玻璃立体侧沿倒角几何体（Extruded Bevel Rim）：
 * 贴合圆角矩形/胶囊轮廓沿同心圆柱法线向后挤出三道倒角折环，正面直视零遮挡，
 * 6DoF 歪头视差下呈现真实的玻璃实体厚度与晶莹切边高光，彻底摆脱“2D 贴纸感”。
 */
const buildCurvedGlassRimGeometry = (
    arcWidth: number,
    height: number,
    cornerRadiusPx: number,
    insetPx: number,
    canvasW: number,
    canvasH: number,
    thickness = GLASS_RIM_THICKNESS_M,
    radius = R_CURVE,
    cornerSegs = 10,
): THREE.BufferGeometry => {
    const pxToS = arcWidth / canvasW;
    const pxToY = height / canvasH;
    const halfW = Math.max(0.01, (canvasW * 0.5 - insetPx) * pxToS);
    const halfH = Math.max(0.01, (canvasH * 0.5 - insetPx) * pxToY);
    const cr = Math.min(halfW - 0.0005, halfH - 0.0005, cornerRadiusPx * Math.min(pxToS, pxToY));

    const contour: Array<{ s: number; y: number; ns: number; ny: number }> = [];
    const corners = [
        { cs: halfW - cr, cy: halfH - cr, startA: 0, endA: Math.PI * 0.5 },
        { cs: -(halfW - cr), cy: halfH - cr, startA: Math.PI * 0.5, endA: Math.PI },
        { cs: -(halfW - cr), cy: -(halfH - cr), startA: Math.PI, endA: Math.PI * 1.5 },
        { cs: halfW - cr, cy: -(halfH - cr), startA: Math.PI * 1.5, endA: Math.PI * 2 },
    ];
    for (const c of corners) {
        for (let i = 0; i <= cornerSegs; i++) {
            const a = c.startA + (c.endA - c.startA) * (i / cornerSegs);
            const ns = Math.cos(a);
            const ny = Math.sin(a);
            contour.push({
                s: c.cs + ns * cr,
                y: c.cy + ny * cr,
                ns,
                ny,
            });
        }
    }

    const rings = [
        { r: radius + 0.0003, expand: 0.0 },
        { r: radius + thickness * 0.32, expand: 0.0009 },
        { r: radius + thickness, expand: -0.0003 },
    ];

    const nPts = contour.length;
    const positions: number[] = [];
    const indices: number[] = [];

    for (let ri = 0; ri < rings.length; ri++) {
        const { r, expand } = rings[ri];
        for (let pi = 0; pi < nPts; pi++) {
            const pt = contour[pi];
            const s = pt.s + pt.ns * expand;
            const y = pt.y + pt.ny * expand;
            const theta = s / radius;
            positions.push(
                Math.sin(theta) * r,
                y,
                radius - Math.cos(theta) * r,
            );
        }
    }

    for (let ri = 0; ri < rings.length - 1; ri++) {
        const rowA = ri * nPts;
        const rowB = (ri + 1) * nPts;
        for (let pi = 0; pi < nPts; pi++) {
            const nextPi = (pi + 1) % nPts;
            const a0 = rowA + pi;
            const a1 = rowA + nextPi;
            const b0 = rowB + pi;
            const b1 = rowB + nextPi;
            indices.push(a0, b0, a1);
            indices.push(a1, b0, b1);
        }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setIndex(indices);
    geom.computeVertexNormals();
    return geom;
};

const buildDiscGlassRimGeometry = (
    outerDiameter: number,
    insetRatio = 0.92,
    thickness = 0.005,
    segs = 36,
): THREE.BufferGeometry => {
    const baseR = outerDiameter * 0.5 * insetRatio;
    const rings = [
        { z: -0.0003, r: baseR },
        { z: -thickness * 0.35, r: baseR + 0.0007 },
        { z: -thickness, r: baseR - 0.0003 },
    ];
    const positions: number[] = [];
    const indices: number[] = [];
    for (let ri = 0; ri < rings.length; ri++) {
        const { z, r } = rings[ri];
        for (let si = 0; si < segs; si++) {
            const a = (si / segs) * Math.PI * 2;
            positions.push(Math.cos(a) * r, Math.sin(a) * r, z);
        }
    }
    for (let ri = 0; ri < rings.length - 1; ri++) {
        const rowA = ri * segs;
        const rowB = (ri + 1) * segs;
        for (let si = 0; si < segs; si++) {
            const nextSi = (si + 1) % segs;
            indices.push(rowA + si, rowB + si, rowA + nextSi);
            indices.push(rowA + nextSi, rowB + si, rowB + nextSi);
        }
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setIndex(indices);
    geom.computeVertexNormals();
    return geom;
};

const createHiDpiCanvasTexture = (width: number, height: number) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.anisotropy = 4;
    return { canvas, ctx, texture };
};

// --- Vector Icon Helpers ---

const drawChevronLeft = (ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) => {
    const s = size * 0.5;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2.8, size * 0.14);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(cx + s * 0.4, cy - s * 0.78);
    ctx.lineTo(cx - s * 0.4, cy);
    ctx.lineTo(cx + s * 0.4, cy + s * 0.78);
    ctx.stroke();
    ctx.restore();
};

const drawChevronRight = (ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) => {
    const s = size * 0.5;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2.8, size * 0.14);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - s * 0.4, cy - s * 0.78);
    ctx.lineTo(cx + s * 0.4, cy);
    ctx.lineTo(cx - s * 0.4, cy + s * 0.78);
    ctx.stroke();
    ctx.restore();
};

const drawPlayIcon = (ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) => {
    const r = size * 0.48;
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.55, cy - r * 0.85);
    ctx.lineTo(cx + r * 0.92, cy);
    ctx.lineTo(cx - r * 0.55, cy + r * 0.85);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
};

const drawPauseIcon = (ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) => {
    const barW = size * 0.22;
    const barH = size * 0.76;
    const gap = size * 0.16;
    ctx.save();
    ctx.fillStyle = color;
    roundedRect(ctx, cx - gap * 0.5 - barW, cy - barH * 0.5, barW, barH, barW * 0.4);
    ctx.fill();
    roundedRect(ctx, cx + gap * 0.5, cy - barH * 0.5, barW, barH, barW * 0.4);
    ctx.fill();
    ctx.restore();
};

const drawReturnArrowIcon = (ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) => {
    const w = size * 0.66;
    const h = size * 0.56;
    const r = h * 0.44;
    const topY = cy - h * 0.34;
    const botY = cy + h * 0.42;
    const leftX = cx - w * 0.44;
    const rightX = cx + w * 0.44;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(3.6, size * 0.11);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // U-turn path from bottom-left -> right -> curve up -> top-left arrow
    ctx.beginPath();
    ctx.moveTo(leftX + w * 0.12, botY);
    ctx.lineTo(rightX - r, botY);
    ctx.arc(rightX - r, (topY + botY) * 0.5, (botY - topY) * 0.5, Math.PI * 0.5, -Math.PI * 0.5, true);
    ctx.lineTo(leftX, topY);
    ctx.stroke();

    const head = size * 0.22;
    ctx.beginPath();
    ctx.moveTo(leftX + head, topY - head * 0.8);
    ctx.lineTo(leftX, topY);
    ctx.lineTo(leftX + head, topY + head * 0.8);
    ctx.stroke();
    ctx.restore();
};

const drawRepeatIcon = (
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    size: number,
    color: string,
    isOne: boolean,
) => {
    const w = size * 0.84;
    const h = size * 0.56;
    const x0 = cx - w * 0.5;
    const y0 = cy - h * 0.5;
    const x1 = cx + w * 0.5;
    const y1 = cy + h * 0.5;
    const r = size * 0.14;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2.8, size * 0.11);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.beginPath();
    ctx.moveTo(x0, cy - r * 0.3);
    ctx.lineTo(x0, y0 + r);
    ctx.quadraticCurveTo(x0, y0, x0 + r, y0);
    ctx.lineTo(x1, y0);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x1 - r * 1.1, y0 - r * 0.95);
    ctx.lineTo(x1, y0);
    ctx.lineTo(x1 - r * 1.1, y0 + r * 0.95);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x1, cy + r * 0.3);
    ctx.lineTo(x1, y1 - r);
    ctx.quadraticCurveTo(x1, y1, x1 - r, y1);
    ctx.lineTo(x0, y1);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x0 + r * 1.1, y1 - r * 0.95);
    ctx.lineTo(x0, y1);
    ctx.lineTo(x0 + r * 1.1, y1 + r * 0.95);
    ctx.stroke();

    if (isOne) {
        ctx.fillStyle = color;
        ctx.font = `700 ${Math.round(size * 0.38)}px ${UI_FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('1', cx, cy + 1);
    }
    ctx.restore();
};

const drawChartBarIcon = (ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) => {
    const barW = size * 0.17;
    const gap = size * 0.14;
    const baseY = cy + size * 0.36;
    const heights = [size * 0.42, size * 0.74, size * 0.56];
    ctx.save();
    ctx.fillStyle = color;
    heights.forEach((bh, idx) => {
        const bx = cx + (idx - 1) * (barW + gap) - barW * 0.5;
        roundedRect(ctx, bx, baseY - bh, barW, bh, barW * 0.45);
        ctx.fill();
    });
    ctx.restore();
};

const drawExpandTrianglesIcon = (ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) => {
    const d = size * 0.36;
    const tri = size * 0.32;
    ctx.save();
    ctx.fillStyle = color;
    // Top-right outward triangle
    ctx.beginPath();
    ctx.moveTo(cx + d, cy - d);
    ctx.lineTo(cx + d - tri, cy - d);
    ctx.lineTo(cx + d, cy - d + tri);
    ctx.closePath();
    ctx.fill();
    // Bottom-left outward triangle
    ctx.beginPath();
    ctx.moveTo(cx - d, cy + d);
    ctx.lineTo(cx - d + tri, cy + d);
    ctx.lineTo(cx - d, cy + d - tri);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
};

const drawCollapseBarIcon = (ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) => {
    const w = size * 0.68;
    const h = Math.max(8, size * 0.15);
    ctx.save();
    ctx.fillStyle = color;
    roundedRect(ctx, cx - w * 0.5, cy - h * 0.5, w, h, h * 0.5);
    ctx.fill();
    ctx.restore();
};

const drawSettings2Icon = (ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) => {
    const halfW = size * 0.42;
    const rowOffset = size * 0.2;
    const knobR = size * 0.11;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(3, size * 0.1);
    ctx.lineCap = 'round';

    ctx.beginPath();
    ctx.moveTo(cx - halfW, cy - rowOffset);
    ctx.lineTo(cx + halfW * 0.2, cy - rowOffset);
    ctx.moveTo(cx + halfW * 0.65, cy - rowOffset);
    ctx.lineTo(cx + halfW, cy - rowOffset);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + halfW * 0.42, cy - rowOffset, knobR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx - halfW, cy + rowOffset);
    ctx.lineTo(cx - halfW * 0.65, cy + rowOffset);
    ctx.moveTo(cx - halfW * 0.2, cy + rowOffset);
    ctx.lineTo(cx + halfW, cy + rowOffset);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx - halfW * 0.42, cy + rowOffset, knobR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
};

const drawCloseXIcon = (ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) => {
    const r = size * 0.34;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(3.2, size * 0.11);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - r, cy - r);
    ctx.lineTo(cx + r, cy + r);
    ctx.moveTo(cx + r, cy - r);
    ctx.lineTo(cx - r, cy + r);
    ctx.stroke();
    ctx.restore();
};

const drawMusicNoteIcon = (ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) => {
    const s = size * 0.45;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = Math.max(2.5, size * 0.1);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - s * 0.22, cy + s * 0.45);
    ctx.lineTo(cx - s * 0.22, cy - s * 0.48);
    ctx.lineTo(cx + s * 0.62, cy - s * 0.68);
    ctx.lineTo(cx + s * 0.62, cy + s * 0.25);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx - s * 0.42, cy + s * 0.48, s * 0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx + s * 0.42, cy + s * 0.28, s * 0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
};

const drawRecenterTargetIcon = (
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    size: number,
    color: string,
) => {
    const ringR = size * 0.31;
    const tickInner = size * 0.19;
    const tickOuter = size * 0.46;
    const dotR = Math.max(2.6, size * 0.078);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = Math.max(3.0, size * 0.095);
    ctx.lineCap = 'round';

    // 同心准星外环
    ctx.beginPath();
    ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
    ctx.stroke();

    // 十字四向向心刻度线
    ctx.beginPath();
    ctx.moveTo(cx, cy - tickOuter);
    ctx.lineTo(cx, cy - tickInner);
    ctx.moveTo(cx, cy + tickInner);
    ctx.lineTo(cx, cy + tickOuter);
    ctx.moveTo(cx - tickOuter, cy);
    ctx.lineTo(cx - tickInner, cy);
    ctx.moveTo(cx + tickInner, cy);
    ctx.lineTo(cx + tickOuter, cy);
    ctx.stroke();

    // 视野靶心圆核
    ctx.beginPath();
    ctx.arc(cx, cy, dotR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
};

export interface SpatialFoliaChrome3DProps {
    theme: Theme;
    isDaylight: boolean;
    visualizerMode: VisualizerMode;
    songTitle?: string | null;
    songArtist?: string | null;
    coverUrl?: string | null;
    paused: boolean;
    currentTime: MotionValue<number>;
    duration: number;
    lines?: Line[];
    currentLineIndex?: number;
    loopMode: StageLoopMode;
    queue: SongResult[];
    currentSongId: SongResult['id'] | null;
    panelOpen?: boolean;
    onTogglePanel?: () => void;
    /** 手柄摇杆上下：返回 true 表示已被歌词/队列翻页消费，否则由舞台改音量。 */
    stepQueuePageRef?: React.MutableRefObject<((dir: -1 | 1) => boolean) | null>;
    /** 手柄 B / Y：逐级取消进度预览 / 收起中部菜单 / 收起右侧面板 / 切换展开态。 */
    secondaryBackRef?: React.MutableRefObject<(() => void) | null>;
    /** 手柄侧握键：与 ◎ 同一套球面拖拽。 */
    gripDragBarRef?: React.MutableRefObject<((origin: THREE.Vector3, dir: THREE.Vector3, phase: 'start' | 'move' | 'end' | 'cancel') => void) | null>;
    /** 触发重回视野中心时同步把控制栏局部偏移放回初始位置。 */
    recenterNonce?: number;
    onTogglePlay: () => void;
    onPrevTrack: () => void;
    onNextTrack: () => void;
    onSeekRatio: (ratio01: number) => void;
    onSeekTime?: (timeSec: number) => void;
    onToggleLoop: () => void;
    onSetVisualizerMode: (mode: VisualizerMode) => void;
    onRecenter?: () => void;
    onSelectSong: (song: SongResult) => void;
    onExitXr: () => void;
}

type LeftPillHoverId = 'body' | 'return' | null;
type CapsuleHoverId = 'play' | 'prev' | 'title' | 'next' | 'seek' | 'loop' | 'lyrics' | null;
type CenterMenuMode = 'closed' | 'quick' | 'lyrics';
type CenterMenuHoverId =
    | 'tab-quick'
    | 'tab-lyrics'
    | 'close'
    | 'vol-mute'
    | 'vol-slider'
    | 'tile-0'
    | 'tile-1'
    | 'tile-2'
    | 'tile-3'
    | 'tile-4'
    | 'tile-5'
    | 'lyrics-prev'
    | 'lyrics-now'
    | 'lyrics-next'
    | `lyric-${number}`
    | null;

type PanelHoverId =
    | 'style-prev'
    | 'style-next'
    | 'bg-prev'
    | 'bg-next'
    | 'next-line-hint'
    | 'recenter-view'
    | 'volume-mute'
    | 'volume-slider'
    | 'queue-prev'
    | 'queue-next'
    | `track-${number}`
    | null;

export const SpatialFoliaChrome3D: React.FC<SpatialFoliaChrome3DProps> = ({
    theme,
    isDaylight,
    visualizerMode,
    songTitle,
    songArtist,
    coverUrl,
    paused,
    currentTime,
    duration,
    lines = [],
    currentLineIndex = -1,
    loopMode,
    queue,
    currentSongId,
    panelOpen: panelOpenProp,
    onTogglePanel,
    stepQueuePageRef,
    secondaryBackRef,
    gripDragBarRef,
    recenterNonce = 0,
    onTogglePlay,
    onPrevTrack,
    onNextTrack,
    onSeekRatio,
    onSeekTime,
    onToggleLoop,
    onSetVisualizerMode,
    onRecenter,
    onSelectSong,
    onExitXr,
}) => {
    const { t } = useTranslation();
    const vrBackgroundMode = usePicoSpatialStore(s => s.vrBackgroundMode);
    const stepVrBackgroundMode = usePicoSpatialStore(s => s.stepVrBackgroundMode);
    const volume = useAudioSettingsStore(s => s.volume);
    const isMuted = useAudioSettingsStore(s => s.isMuted);
    const handleSetVolume = useAudioSettingsStore(s => s.handleSetVolume);
    const handleToggleMute = useAudioSettingsStore(s => s.handleToggleMute);
    const showNextLineHint = usePicoSpatialStore(s => s.showNextLineHint);
    const toggleNextLineHint = usePicoSpatialStore(s => s.toggleNextLineHint);

    const [isBarExpanded, setIsBarExpanded] = useState(true);
    const [orbHovered, setOrbHovered] = useState(false);
    const [toggleHovered, setToggleHovered] = useState(false);
    const [bridgeHovered, setBridgeHovered] = useState(false);
    const [showToggleBtn, setShowToggleBtn] = useState(false);
    const [orbWakeNonce, setOrbWakeNonce] = useState(0);
    const [isOrbDragging, setIsOrbDragging] = useState(false);
    const [isScrubbingSeek, setIsScrubbingSeek] = useState(false);

    const [centerMenuMode, setCenterMenuMode] = useState<CenterMenuMode>('closed');
    const [centerMenuHover, setCenterMenuHover] = useState<CenterMenuHoverId>(null);
    const [lyricsPage, setLyricsPage] = useState(0);

    const [internalPanelOpen, setInternalPanelOpen] = useState(false);
    const panelOpen = panelOpenProp ?? internalPanelOpen;

    const [queuePage, setQueuePage] = useState(0);
    const [leftPillHover, setLeftPillHover] = useState<LeftPillHoverId>(null);
    const [handleHovered, setHandleHovered] = useState(false);
    const [recenterHovered, setRecenterHovered] = useState(false);
    const [recenterPulseActive, setRecenterPulseActive] = useState(false);
    const [capsuleHover, setCapsuleHover] = useState<CapsuleHoverId>(null);
    const [panelHover, setPanelHover] = useState<PanelHoverId>(null);
    const [coverImg, setCoverImg] = useState<HTMLImageElement | null>(null);

    const barRootRef = useRef<THREE.Group>(null);
    const leftPillGroupRef = useRef<THREE.Group>(null);
    const centerGroupRef = useRef<THREE.Group>(null);
    const rightHandleGroupRef = useRef<THREE.Group>(null);
    const recenterBtnGroupRef = useRef<THREE.Group>(null);
    const orbAnchorGroupRef = useRef<THREE.Group>(null);
    const toggleBtnGroupRef = useRef<THREE.Group>(null);
    const centerMenuGroupRef = useRef<THREE.Group>(null);
    const panelGroupRef = useRef<THREE.Group>(null);

    const initialPose = useMemo(() => loadPersistedBarPose(), []);
    const barPoseTargetRef = useRef({ yaw: initialPose.yaw, pitch: initialPose.pitch });
    const barPoseCurrentRef = useRef({ yaw: initialPose.yaw, pitch: initialPose.pitch });
    const dragOffsetRef = useRef({ yaw: 0, pitch: 0 });
    const orbGestureRef = useRef({
        startYaw: initialPose.yaw,
        startPitch: initialPose.pitch,
        startMs: 0,
        maxDeltaRad: 0,
        isOrbMesh: false,
    });
    const lastOrbTapAtMsRef = useRef(0);
    const togglePulseUntilMsRef = useRef(0);
    const recenterPulseUntilMsRef = useRef(0);
    const recenterPulseTimerRef = useRef<number | null>(null);
    const scrubPreviewRatioRef = useRef<number | null>(null);
    const scrubCancelledRef = useRef(false);
    const expandProgressRef = useRef(1);
    const toggleHideTimerRef = useRef<number | null>(null);
    const lastMountedRecenterRef = useRef(recenterNonce);

    const flashRecenterPulse = () => {
        recenterPulseUntilMsRef.current = performance.now() + 460;
        setRecenterPulseActive(true);
        if (recenterPulseTimerRef.current !== null) {
            window.clearTimeout(recenterPulseTimerRef.current);
        }
        recenterPulseTimerRef.current = window.setTimeout(() => {
            setRecenterPulseActive(false);
            recenterPulseTimerRef.current = null;
        }, 460);
    };

    const triggerRecenter = () => {
        flashRecenterPulse();
        onRecenter?.();
    };

    useEffect(() => () => {
        if (recenterPulseTimerRef.current !== null) {
            window.clearTimeout(recenterPulseTimerRef.current);
            recenterPulseTimerRef.current = null;
        }
        spatialChromeLivePose.mounted = false;
        spatialChromeLivePose.centerMenuOpen = false;
    }, []);

    const setPanelOpenState = (next: boolean) => {
        if (next === panelOpen) return;
        if (onTogglePanel) {
            onTogglePanel();
        } else {
            setInternalPanelOpen(next);
        }
    };

    const togglePanel = () => {
        const next = !panelOpen;
        if (next) {
            setCenterMenuMode('closed');
        }
        setPanelOpenState(next);
    };

    const openCenterMenu = (mode: Exclude<CenterMenuMode, 'closed'>) => {
        if (centerMenuMode === mode) {
            setCenterMenuMode('closed');
            return;
        }
        if (panelOpen) {
            setPanelOpenState(false);
        }
        if (mode === 'lyrics' && currentLineIndex >= 0) {
            setLyricsPage(Math.floor(currentLineIndex / LYRICS_PAGE_SIZE));
        }
        setCenterMenuMode(mode);
    };

    const handleToggleBarExpand = () => {
        if (isBarExpanded) {
            setIsBarExpanded(false);
            setCenterMenuMode('closed');
            if (panelOpen) {
                setPanelOpenState(false);
            }
        } else {
            setIsBarExpanded(true);
        }
    };

    // ◎、连桥保活区与 ⤢/— 共享 850ms 悬停停留防抖，彻底消除两钮之间的悬停真空断层
    useEffect(() => {
        if (orbHovered || toggleHovered || bridgeHovered || isOrbDragging) {
            if (toggleHideTimerRef.current !== null) {
                window.clearTimeout(toggleHideTimerRef.current);
                toggleHideTimerRef.current = null;
            }
            setShowToggleBtn(true);
            return undefined;
        }
        if (orbWakeNonce > 0) {
            setShowToggleBtn(true);
        }
        const delayMs = orbWakeNonce > 0 && performance.now() < togglePulseUntilMsRef.current ? 1500 : 850;
        toggleHideTimerRef.current = window.setTimeout(() => {
            setShowToggleBtn(false);
            setBridgeHovered(false);
            toggleHideTimerRef.current = null;
        }, delayMs);
        return () => {
            if (toggleHideTimerRef.current !== null) {
                window.clearTimeout(toggleHideTimerRef.current);
                toggleHideTimerRef.current = null;
            }
        };
    }, [orbHovered, toggleHovered, bridgeHovered, isOrbDragging, orbWakeNonce]);

    // 外部（如手柄快捷键）打开右侧面板时，确保展开主控制条并关闭中部菜单
    useEffect(() => {
        if (panelOpen) {
            setIsBarExpanded(true);
            setCenterMenuMode('closed');
        }
    }, [panelOpen]);

    const totalQueuePages = Math.max(1, Math.ceil(queue.length / QUEUE_PAGE_SIZE));
    const safeQueuePage = Math.min(queuePage, totalQueuePages - 1);
    const visibleTracks = useMemo(
        () => queue.slice(safeQueuePage * QUEUE_PAGE_SIZE, (safeQueuePage + 1) * QUEUE_PAGE_SIZE),
        [queue, safeQueuePage],
    );

    const totalLyricsPages = Math.max(1, Math.ceil(lines.length / LYRICS_PAGE_SIZE));
    const safeLyricsPage = Math.min(lyricsPage, totalLyricsPages - 1);
    const visibleLyrics = useMemo(
        () => lines.slice(safeLyricsPage * LYRICS_PAGE_SIZE, (safeLyricsPage + 1) * LYRICS_PAGE_SIZE),
        [lines, safeLyricsPage],
    );

    useEffect(() => {
        if (!stepQueuePageRef) return undefined;
        stepQueuePageRef.current = (dir: -1 | 1) => {
            if (isBarExpanded && centerMenuMode === 'lyrics') {
                setLyricsPage(p => Math.min(totalLyricsPages - 1, Math.max(0, p + dir)));
                return true;
            }
            if (isBarExpanded && panelOpen) {
                setQueuePage(p => Math.min(totalQueuePages - 1, Math.max(0, p + dir)));
                return true;
            }
            return false;
        };
        return () => {
            stepQueuePageRef.current = null;
        };
    }, [stepQueuePageRef, totalQueuePages, totalLyricsPages, centerMenuMode, panelOpen, isBarExpanded]);

    // 手柄 B / Y：优先取消正在进行的进度条拖拽跳转 -> 收起中部菜单 -> 收起右侧面板 -> 切换底栏展开/收起
    useEffect(() => {
        if (!secondaryBackRef) return undefined;
        secondaryBackRef.current = () => {
            if (scrubPreviewRatioRef.current !== null) {
                scrubCancelledRef.current = true;
                scrubPreviewRatioRef.current = null;
                setIsScrubbingSeek(false);
                lastCapsuleKeyRef.current = '';
                return;
            }
            if (centerMenuMode !== 'closed') {
                setCenterMenuMode('closed');
                return;
            }
            if (panelOpen) {
                setPanelOpenState(false);
                return;
            }
            handleToggleBarExpand();
        };
        return () => {
            secondaryBackRef.current = null;
        };
    });

    // 显式向所有子 Mesh 下发 renderOrder（Three.js Group.renderOrder 不会自动继承给子 Mesh），确保近身控制条始终清晰叠于远端舞台巨幕前方
    useEffect(() => {
        const root = barRootRef.current;
        if (!root) return;
        root.traverse((obj) => {
            if ((obj as THREE.Mesh).isMesh && obj.renderOrder < 40) {
                obj.renderOrder = 40;
            }
        });
        centerMenuGroupRef.current?.traverse((obj) => {
            if ((obj as THREE.Mesh).isMesh) obj.renderOrder = 46;
        });
        panelGroupRef.current?.traverse((obj) => {
            if ((obj as THREE.Mesh).isMesh) obj.renderOrder = 46;
        });
    }, [isBarExpanded, showToggleBtn, centerMenuMode, panelOpen, visibleTracks.length, visibleLyrics.length]);

    // 触发重回视野中心（控制栏按钮 / 面板按钮 / 手柄摇杆按下）：控制栏局部偏移一键归零至默认姿态 (0, -0.32) 并同步写入本地持久化
    useEffect(() => {
        if (recenterNonce !== lastMountedRecenterRef.current) {
            lastMountedRecenterRef.current = recenterNonce;
            barPoseTargetRef.current.yaw = INITIAL_BAR_YAW;
            barPoseTargetRef.current.pitch = INITIAL_BAR_PITCH;
            persistBarPose(INITIAL_BAR_YAW, INITIAL_BAR_PITCH);
            flashRecenterPulse();
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [recenterNonce]);

    // 异步载入专辑封面图（自动走 CORS 安全代理，杜绝跨源污染导致 WebGL CanvasTexture 上传抛错）
    useEffect(() => {
        if (!coverUrl) {
            setCoverImg(null);
            return undefined;
        }
        return loadCorsSafeImage(coverUrl, (img) => {
            setCoverImg(img);
        });
    }, [coverUrl]);

    // 高清 Canvas 纹理
    const leftPillTex = useMemo(() => createHiDpiCanvasTexture(LEFT_PILL_CW, LEFT_PILL_CH), []);
    const capsuleTex = useMemo(() => createHiDpiCanvasTexture(CAPSULE_CW, CAPSULE_CH), []);
    const handleTex = useMemo(() => createHiDpiCanvasTexture(224, 224), []);
    const recenterTex = useMemo(() => createHiDpiCanvasTexture(224, 224), []);
    const orbTex = useMemo(() => createHiDpiCanvasTexture(192, 192), []);
    const toggleTex = useMemo(() => createHiDpiCanvasTexture(192, 192), []);
    const centerMenuTex = useMemo(() => createHiDpiCanvasTexture(CENTER_MENU_CW, CENTER_MENU_CH), []);
    const panelTex = useMemo(() => createHiDpiCanvasTexture(PANEL_CW, PANEL_CH), []);

    useEffect(() => () => {
        leftPillTex.texture.dispose();
        capsuleTex.texture.dispose();
        handleTex.texture.dispose();
        recenterTex.texture.dispose();
        orbTex.texture.dispose();
        toggleTex.texture.dispose();
        centerMenuTex.texture.dispose();
        panelTex.texture.dispose();
    }, [leftPillTex, capsuleTex, handleTex, recenterTex, orbTex, toggleTex, centerMenuTex, panelTex]);

    // 弧面卡片、6mm 磨砂玻璃立体侧沿倒角与防串扰重标定热区几何体（共享 R_CURVE = 1.15m 同心圆柱曲率）
    const curvedGeoms = useMemo(() => {
        const leftPillCard = buildCurvedCardGeometry(LEFT_PILL_W, LEFT_PILL_H, R_CURVE, 20);
        const leftPillRim = buildCurvedGlassRimGeometry(LEFT_PILL_W, LEFT_PILL_H, (LEFT_PILL_CH - 12) * 0.5, 6, LEFT_PILL_CW, LEFT_PILL_CH);
        const leftPillBodyHit = buildCurvedPatchGeometry(316, 132, 624, 240, LEFT_PILL_CW, LEFT_PILL_CH, LEFT_PILL_W, LEFT_PILL_H);
        const leftPillReturnHit = buildCurvedPatchGeometry(736, 132, 168, 224, LEFT_PILL_CW, LEFT_PILL_CH, LEFT_PILL_W, LEFT_PILL_H);

        const capsuleCard = buildCurvedCardGeometry(CAPSULE_W, CAPSULE_H, R_CURVE, 32);
        const capsuleRim = buildCurvedGlassRimGeometry(CAPSULE_W, CAPSULE_H, (CAPSULE_CH - 12) * 0.5, 6, CAPSULE_CW, CAPSULE_CH);
        // 中部胶囊上下排防串扰重标定：
        // 上排 (< / 歌名 / >) cy=88, bh=112 -> y∈[32, 144]；下排进度条 cy=244, bh=104 -> y∈[192, 296]
        // 上下两排之间安全死区达 48px (24mm ≈ 1.4°)，杜绝注视歌名时误跳进度
        const hitPlay = buildCurvedPatchGeometry(133, 156, 206, 256, CAPSULE_CW, CAPSULE_CH, CAPSULE_W, CAPSULE_H);
        const hitPrev = buildCurvedPatchGeometry(326, 88, 124, 112, CAPSULE_CW, CAPSULE_CH, CAPSULE_W, CAPSULE_H);
        const hitTitle = buildCurvedPatchGeometry(796, 88, 760, 112, CAPSULE_CW, CAPSULE_CH, CAPSULE_W, CAPSULE_H);
        const hitNext = buildCurvedPatchGeometry(1266, 88, 124, 112, CAPSULE_CW, CAPSULE_CH, CAPSULE_W, CAPSULE_H);
        const hitSeek = buildCurvedPatchGeometry(796, 244, 860, 104, CAPSULE_CW, CAPSULE_CH, CAPSULE_W, CAPSULE_H);
        const hitLoop = buildCurvedPatchGeometry(1422, 156, 124, 224, CAPSULE_CW, CAPSULE_CH, CAPSULE_W, CAPSULE_H);
        const hitLyrics = buildCurvedPatchGeometry(1574, 156, 124, 224, CAPSULE_CW, CAPSULE_CH, CAPSULE_W, CAPSULE_H);

        const centerMenuCard = buildCurvedCardGeometry(CENTER_MENU_W, CENTER_MENU_H, R_CURVE, 28);
        const centerMenuRim = buildCurvedGlassRimGeometry(CENTER_MENU_W, CENTER_MENU_H, 52, 6, CENTER_MENU_CW, CENTER_MENU_CH);
        const cmTabQuick = buildCurvedPatchGeometry(276, 86, 440, 108, CENTER_MENU_CW, CENTER_MENU_CH, CENTER_MENU_W, CENTER_MENU_H);
        const cmTabLyrics = buildCurvedPatchGeometry(744, 86, 440, 108, CENTER_MENU_CW, CENTER_MENU_CH, CENTER_MENU_W, CENTER_MENU_H);
        const cmClose = buildCurvedPatchGeometry(1468, 86, 128, 112, CENTER_MENU_CW, CENTER_MENU_CH, CENTER_MENU_W, CENTER_MENU_H);
        const cmVolMute = buildCurvedPatchGeometry(188, 232, 240, 108, CENTER_MENU_CW, CENTER_MENU_CH, CENTER_MENU_W, CENTER_MENU_H);
        const cmVolSlider = buildCurvedPatchGeometry(920, 232, 1144, 108, CENTER_MENU_CW, CENTER_MENU_CH, CENTER_MENU_W, CENTER_MENU_H);

        const cmTiles = Array.from({ length: 6 }, (_, i) => {
            const col = i % 3;
            const row = Math.floor(i / 3);
            const cx = 296 + col * 484;
            const cy = 486 + row * 276;
            return buildCurvedPatchGeometry(cx, cy, 452, 244, CENTER_MENU_CW, CENTER_MENU_CH, CENTER_MENU_W, CENTER_MENU_H);
        });

        const cmLyricsPrev = buildCurvedPatchGeometry(280, 914, 340, 108, CENTER_MENU_CW, CENTER_MENU_CH, CENTER_MENU_W, CENTER_MENU_H);
        const cmLyricsNow = buildCurvedPatchGeometry(780, 914, 340, 108, CENTER_MENU_CW, CENTER_MENU_CH, CENTER_MENU_W, CENTER_MENU_H);
        const cmLyricsNext = buildCurvedPatchGeometry(1280, 914, 340, 108, CENTER_MENU_CW, CENTER_MENU_CH, CENTER_MENU_W, CENTER_MENU_H);
        const cmLyricRows = Array.from({ length: LYRICS_PAGE_SIZE }, (_, idx) => (
            buildCurvedPatchGeometry(780, 248 + idx * 134, 1448, 118, CENTER_MENU_CW, CENTER_MENU_CH, CENTER_MENU_W, CENTER_MENU_H)
        ));

        const panelCard = buildCurvedCardGeometry(PANEL_W, PANEL_H, R_CURVE, 22);
        const panelRim = buildCurvedGlassRimGeometry(PANEL_W, PANEL_H, 48, 4, PANEL_CW, PANEL_CH);
        // 右侧弧面面板行高与防串扰重标定（纯 VR 版）：
        // 顶部 4 行核心控件热区高度统一为 96px (48mm)，行中心间距 114px (57mm)，行间保留 18px (9mm) 隔离缝。
        const hitStylePrev = buildCurvedPatchGeometry(522, 102, 324, 96, PANEL_CW, PANEL_CH, PANEL_W, PANEL_H);
        const hitStyleNext = buildCurvedPatchGeometry(862, 102, 324, 96, PANEL_CW, PANEL_CH, PANEL_W, PANEL_H);
        const hitBgPrev = buildCurvedPatchGeometry(522, 216, 324, 96, PANEL_CW, PANEL_CH, PANEL_W, PANEL_H);
        const hitBgNext = buildCurvedPatchGeometry(862, 216, 324, 96, PANEL_CW, PANEL_CH, PANEL_W, PANEL_H);
        const hitNextLineHint = buildCurvedPatchGeometry(772, 330, 508, 96, PANEL_CW, PANEL_CH, PANEL_W, PANEL_H);
        const hitPanelRecenter = buildCurvedPatchGeometry(772, 444, 508, 96, PANEL_CW, PANEL_CH, PANEL_W, PANEL_H);
        const hitVolumeMute = buildCurvedPatchGeometry(424, 556, 136, 88, PANEL_CW, PANEL_CH, PANEL_W, PANEL_H);
        const hitVolumeSlider = buildCurvedPatchGeometry(516 + 508 * 0.5, 556, 520, 88, PANEL_CW, PANEL_CH, PANEL_W, PANEL_H);
        const hitQueuePrev = buildCurvedPatchGeometry(768, 692, 112, 84, PANEL_CW, PANEL_CH, PANEL_W, PANEL_H);
        const hitQueueNext = buildCurvedPatchGeometry(972, 692, 112, 84, PANEL_CW, PANEL_CH, PANEL_W, PANEL_H);
        const hitTrackRows = Array.from({ length: QUEUE_PAGE_SIZE }, (_, idx) => (
            buildCurvedPatchGeometry(540, 796 + idx * 116, 984, 96, PANEL_CW, PANEL_CH, PANEL_W, PANEL_H)
        ));

        const handleRim = buildDiscGlassRimGeometry(HANDLE_VISUAL_SIZE, 0.92, 0.0055);
        const orbRim = buildDiscGlassRimGeometry(ORB_VISUAL_SIZE, 0.78, 0.0045);

        return {
            leftPillCard,
            leftPillRim,
            leftPillBodyHit,
            leftPillReturnHit,
            capsuleCard,
            capsuleRim,
            hitPlay,
            hitPrev,
            hitTitle,
            hitNext,
            hitSeek,
            hitLoop,
            hitLyrics,
            centerMenuCard,
            centerMenuRim,
            cmTabQuick,
            cmTabLyrics,
            cmClose,
            cmVolMute,
            cmVolSlider,
            cmTiles,
            cmLyricsPrev,
            cmLyricsNow,
            cmLyricsNext,
            cmLyricRows,
            panelCard,
            panelRim,
            hitStylePrev,
            hitStyleNext,
            hitBgPrev,
            hitBgNext,
            hitNextLineHint,
            hitPanelRecenter,
            hitVolumeMute,
            hitVolumeSlider,
            hitQueuePrev,
            hitQueueNext,
            hitTrackRows,
            handleRim,
            orbRim,
        };
    }, []);

    useEffect(() => () => {
        Object.values(curvedGeoms).forEach(item => {
            if (Array.isArray(item)) {
                item.forEach(g => g.dispose());
            } else {
                item.dispose();
            }
        });
    }, [curvedGeoms]);

    // 样式 / 背景步进
    const stepVisualizerMode = (dir: -1 | 1) => {
        const idx = VISUALIZER_REGISTRY.findIndex(entry => entry.mode === visualizerMode);
        const nextIdx = ((idx < 0 ? 0 : idx) + dir + VISUALIZER_REGISTRY.length) % VISUALIZER_REGISTRY.length;
        onSetVisualizerMode(VISUALIZER_REGISTRY[nextIdx].mode);
    };

    const stepBackgroundMode = (dir: -1 | 1) => {
        stepVrBackgroundMode(dir);
    };

    // ◎ 空间球面拖拽处理（兼容轻点脉冲唤醒 ⤢/—、双击 ◎ 一键归零、拖拽结束持久化至 localStorage）
    const runSphericalBarRayDrag = (
        origin: THREE.Vector3,
        dir: THREE.Vector3,
        phase: 'start' | 'move' | 'end' | 'cancel',
        isOrbMesh: boolean,
    ) => {
        const nowMs = performance.now();
        if (phase === 'cancel') {
            barPoseTargetRef.current.yaw = orbGestureRef.current.startYaw;
            barPoseTargetRef.current.pitch = orbGestureRef.current.startPitch;
            setIsOrbDragging(false);
            return;
        }
        if (phase === 'end') {
            setIsOrbDragging(false);
            const g = orbGestureRef.current;
            // 短按 ◎ (< 0.056 rad ≈ 3.2°)：兼容裸手双指捏合微颤与从容松手节奏；收起态直接展开播控栏，展开态脉冲唤醒右侧 —，460ms 内双击一键归零回正
            if (g.isOrbMesh && g.maxDeltaRad < 0.056 && nowMs - g.startMs < 820) {
                barPoseTargetRef.current.yaw = g.startYaw;
                barPoseTargetRef.current.pitch = g.startPitch;
                if (nowMs - lastOrbTapAtMsRef.current < 460) {
                    lastOrbTapAtMsRef.current = 0;
                    barPoseTargetRef.current.yaw = INITIAL_BAR_YAW;
                    barPoseTargetRef.current.pitch = INITIAL_BAR_PITCH;
                    persistBarPose(INITIAL_BAR_YAW, INITIAL_BAR_PITCH);
                } else {
                    lastOrbTapAtMsRef.current = nowMs;
                    if (!isBarExpanded) {
                        setIsBarExpanded(true);
                    }
                    togglePulseUntilMsRef.current = nowMs + 750;
                    setShowToggleBtn(true);
                    setOrbWakeNonce(n => n + 1);
                }
            } else if (g.maxDeltaRad >= 0.022) {
                persistBarPose(barPoseTargetRef.current.yaw, barPoseTargetRef.current.pitch);
            }
            return;
        }

        const parent = barRootRef.current?.parent;
        if (!parent) return;

        parent.updateMatrixWorld();
        _invParentMat.copy(parent.matrixWorld).invert();
        _localOrigin.copy(origin).applyMatrix4(_invParentMat);
        _localDir.copy(dir).transformDirection(_invParentMat).normalize();

        const activeDist = BAR_DIST_VR;
        const b = _localOrigin.dot(_localDir);
        const c = _localOrigin.lengthSq() - activeDist * activeDist;
        const disc = b * b - c;
        let tHit = activeDist;
        if (disc >= 0) {
            const sqrtD = Math.sqrt(disc);
            const t1 = -b + sqrtD;
            const t2 = -b - sqrtD;
            if (t1 > 0.1) tHit = t1;
            else if (t2 > 0.1) tHit = t2;
        }
        _sphereHit.copy(_localOrigin).addScaledVector(_localDir, tHit);
        const len = _sphereHit.length();
        if (len < 0.05) return;

        const rayYaw = Math.atan2(-_sphereHit.x, -_sphereHit.z);
        const rayPitch = Math.asin(THREE.MathUtils.clamp(_sphereHit.y / len, -1, 1));

        if (phase === 'start') {
            setIsOrbDragging(true);
            orbGestureRef.current = {
                startYaw: barPoseTargetRef.current.yaw,
                startPitch: barPoseTargetRef.current.pitch,
                startMs: nowMs,
                maxDeltaRad: 0,
                isOrbMesh,
            };
            dragOffsetRef.current.yaw = barPoseTargetRef.current.yaw - rayYaw;
            dragOffsetRef.current.pitch = barPoseTargetRef.current.pitch - rayPitch;
            return;
        }

        const nextYaw = THREE.MathUtils.clamp(
            rayYaw + dragOffsetRef.current.yaw,
            BAR_YAW_MIN,
            BAR_YAW_MAX,
        );
        const nextPitch = THREE.MathUtils.clamp(
            rayPitch + dragOffsetRef.current.pitch,
            BAR_PITCH_MIN,
            BAR_PITCH_MAX,
        );
        const deltaRad = Math.hypot(
            nextYaw - orbGestureRef.current.startYaw,
            nextPitch - orbGestureRef.current.startPitch,
        );
        if (deltaRad > orbGestureRef.current.maxDeltaRad) {
            orbGestureRef.current.maxDeltaRad = deltaRad;
        }
        // ◎ 球面锚点预留 0.022 rad (~1.26°) 起拖死区，防止单击扣扳机/双指捏合微颤把整条播控栏拽偏
        if (!isOrbMesh || orbGestureRef.current.maxDeltaRad >= 0.022) {
            barPoseTargetRef.current.yaw = nextYaw;
            barPoseTargetRef.current.pitch = nextPitch;
        }
    };

    const handleOrbRayDrag = (origin: THREE.Vector3, dir: THREE.Vector3, phase: 'start' | 'move' | 'end' | 'cancel') => {
        runSphericalBarRayDrag(origin, dir, phase, true);
    };

    // 手柄侧握键抓移：复用球面阻尼解算与本地持久化
    useEffect(() => {
        if (!gripDragBarRef) return undefined;
        gripDragBarRef.current = (origin, dir, phase) => {
            runSphericalBarRayDrag(origin, dir, phase, false);
        };
        return () => {
            gripDragBarRef.current = null;
        };
    });

    // 1. 绘制左侧 Track & Return 胶囊 [ (圆形封面) 歌名/作者 [↩] ]
    useEffect(() => {
        const ctx = leftPillTex.ctx;
        if (!ctx) return;
        const W = LEFT_PILL_CW;
        const H = LEFT_PILL_CH;
        const primary = theme.primaryColor || '#ffffff';
        const mainText = isDaylight ? '#18181b' : '#ffffff';
        const mutedText = isDaylight ? 'rgba(0, 0, 0, 0.56)' : 'rgba(255, 255, 255, 0.58)';

        ctx.clearRect(0, 0, W, H);

        roundedRect(ctx, 6, 6, W - 12, H - 12, (H - 12) * 0.5);
        ctx.fillStyle = isDaylight
            ? (leftPillHover === 'body' ? 'rgba(255, 255, 255, 0.80)' : 'rgba(255, 255, 255, 0.66)')
            : (leftPillHover === 'body' ? 'rgba(22, 22, 28, 0.78)' : 'rgba(10, 10, 14, 0.64)');
        ctx.fill();
        ctx.strokeStyle = isDaylight ? 'rgba(0, 0, 0, 0.11)' : 'rgba(255, 255, 255, 0.14)';
        ctx.lineWidth = 2.5;
        ctx.stroke();

        // 圆形专辑封面
        const cx = 112;
        const cy = H * 0.5;
        const r = 82;
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.clip();
        ctx.fillStyle = isDaylight ? '#e4e4e7' : '#27272a';
        ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
        if (coverImg) {
            ctx.drawImage(coverImg, cx - r, cy - r, r * 2, r * 2);
        } else {
            drawMusicNoteIcon(ctx, cx, cy, 62, isDaylight ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.40)');
        }
        ctx.restore();

        // 歌名 & 作者
        const textX = 216;
        const maxTextW = 414;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';

        ctx.fillStyle = mainText;
        ctx.font = `700 40px ${UI_FONT}`;
        ctx.fillText(truncateText(ctx, songTitle || t('player.noTrack'), maxTextW), textX, 104);

        ctx.fillStyle = mutedText;
        ctx.font = `500 30px ${UI_FONT}`;
        ctx.fillText(truncateText(ctx, songArtist || t('player.unknownArtist'), maxTextW), textX, 166);

        // 右侧 [↩ 返回按钮]（退出全景回到 2D）
        const retSize = 132;
        const retX = 736 - retSize * 0.5;
        const retY = cy - retSize * 0.5;
        roundedRect(ctx, retX, retY, retSize, retSize, 36);
        if (leftPillHover === 'return') {
            ctx.fillStyle = primary;
            ctx.fill();
            const ink = contrastInkForHex(primary, isDaylight ? '#ffffff' : '#09090b');
            drawReturnArrowIcon(ctx, 736, cy, 66, ink);
        } else {
            ctx.fillStyle = isDaylight ? 'rgba(0, 0, 0, 0.07)' : 'rgba(255, 255, 255, 0.10)';
            ctx.fill();
            ctx.strokeStyle = isDaylight ? 'rgba(0, 0, 0, 0.10)' : 'rgba(255, 255, 255, 0.16)';
            ctx.lineWidth = 2;
            ctx.stroke();
            drawReturnArrowIcon(ctx, 736, cy, 66, mainText);
        }

        leftPillTex.texture.needsUpdate = true;
    }, [leftPillTex, isDaylight, leftPillHover, coverImg, songTitle, songArtist, theme.primaryColor, t]);

    // 2. 绘制 ◎ 空间拖拽圆点
    useEffect(() => {
        const ctx = orbTex.ctx;
        if (!ctx) return;
        const S = 192;
        const c = S * 0.5;
        const primary = theme.primaryColor || '#ffffff';
        const active = orbHovered || isOrbDragging;
        ctx.clearRect(0, 0, S, S);

        // 外圈玻璃底
        ctx.beginPath();
        ctx.arc(c, c, 74, 0, Math.PI * 2);
        ctx.fillStyle = isDaylight
            ? (active ? 'rgba(255, 255, 255, 0.90)' : 'rgba(255, 255, 255, 0.62)')
            : (active ? 'rgba(28, 28, 36, 0.88)' : 'rgba(12, 12, 16, 0.56)');
        ctx.fill();

        // 外环线
        ctx.beginPath();
        ctx.arc(c, c, 72, 0, Math.PI * 2);
        ctx.strokeStyle = active
            ? primary
            : (isDaylight ? 'rgba(0, 0, 0, 0.24)' : 'rgba(255, 255, 255, 0.36)');
        ctx.lineWidth = active ? 8 : 6;
        ctx.stroke();

        // 内同心环（◎）
        ctx.beginPath();
        ctx.arc(c, c, active ? 32 : 28, 0, Math.PI * 2);
        ctx.strokeStyle = active
            ? primary
            : (isDaylight ? 'rgba(0, 0, 0, 0.55)' : 'rgba(255, 255, 255, 0.78)');
        ctx.lineWidth = 7;
        ctx.stroke();

        if (isOrbDragging) {
            ctx.beginPath();
            ctx.arc(c, c, 12, 0, Math.PI * 2);
            ctx.fillStyle = primary;
            ctx.fill();
        }

        orbTex.texture.needsUpdate = true;
    }, [orbTex, isDaylight, orbHovered, isOrbDragging, theme.primaryColor]);

    // 3. 绘制 ◎ 右侧浮出按钮（收起态 ⤢ 展开 / 展开态 — 收起）
    useEffect(() => {
        const ctx = toggleTex.ctx;
        if (!ctx) return;
        const S = 192;
        const c = S * 0.5;
        const primary = theme.primaryColor || '#ffffff';
        const mainInk = isDaylight ? '#18181b' : '#ffffff';
        ctx.clearRect(0, 0, S, S);

        ctx.beginPath();
        ctx.arc(c, c, 74, 0, Math.PI * 2);
        if (toggleHovered) {
            ctx.fillStyle = primary;
        } else if (isDaylight) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
        } else {
            ctx.fillStyle = 'rgba(18, 18, 24, 0.74)';
        }
        ctx.fill();

        if (!toggleHovered) {
            ctx.strokeStyle = isDaylight ? 'rgba(0, 0, 0, 0.16)' : 'rgba(255, 255, 255, 0.26)';
            ctx.lineWidth = 4;
            ctx.stroke();
        }

        const iconColor = toggleHovered
            ? contrastInkForHex(primary, isDaylight ? '#ffffff' : '#09090b')
            : mainInk;

        if (isBarExpanded) {
            drawCollapseBarIcon(ctx, c, c, 84, iconColor);
        } else {
            drawExpandTrianglesIcon(ctx, c, c, 86, iconColor);
        }

        toggleTex.texture.needsUpdate = true;
    }, [toggleTex, isDaylight, toggleHovered, isBarExpanded, theme.primaryColor]);

    // 4. 绘制右侧 PanelHandle 圆形按钮
    useEffect(() => {
        const ctx = handleTex.ctx;
        if (!ctx) return;
        const S = 224;
        ctx.clearRect(0, 0, S, S);

        ctx.beginPath();
        ctx.arc(S * 0.5, S * 0.5, S * 0.46, 0, Math.PI * 2);
        if (panelOpen) {
            ctx.fillStyle = '#ffffff';
        } else if (isDaylight) {
            ctx.fillStyle = handleHovered ? 'rgba(255, 255, 255, 0.90)' : 'rgba(255, 255, 255, 0.72)';
        } else {
            ctx.fillStyle = handleHovered ? 'rgba(30, 30, 38, 0.82)' : 'rgba(10, 10, 14, 0.62)';
        }
        ctx.fill();

        if (!panelOpen) {
            ctx.strokeStyle = isDaylight ? 'rgba(0, 0, 0, 0.11)' : 'rgba(255, 255, 255, 0.14)';
            ctx.lineWidth = 3;
            ctx.stroke();
        }

        if (panelOpen) {
            drawCloseXIcon(ctx, S * 0.5, S * 0.5, 80, '#09090b');
        } else {
            drawSettings2Icon(ctx, S * 0.5, S * 0.5, 80, isDaylight ? '#18181b' : '#ffffff');
        }

        handleTex.texture.needsUpdate = true;
    }, [handleTex, panelOpen, isDaylight, handleHovered]);

    // 4b. 绘制右侧「重回视野中心 (⌖)」云晶圆形按钮（展开态与收起态双态常驻）
    useEffect(() => {
        const ctx = recenterTex.ctx;
        if (!ctx) return;
        const S = 224;
        const c = S * 0.5;
        const primary = theme.primaryColor || '#38bdf8';
        const highlighted = recenterHovered || recenterPulseActive;
        ctx.clearRect(0, 0, S, S);

        ctx.beginPath();
        ctx.arc(c, c, S * 0.46, 0, Math.PI * 2);
        if (highlighted) {
            ctx.fillStyle = primary;
        } else if (isDaylight) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
        } else {
            ctx.fillStyle = 'rgba(10, 10, 14, 0.62)';
        }
        ctx.fill();

        if (!highlighted) {
            ctx.strokeStyle = isDaylight ? 'rgba(0, 0, 0, 0.12)' : 'rgba(255, 255, 255, 0.18)';
            ctx.lineWidth = 3;
            ctx.stroke();
        }

        const iconColor = highlighted
            ? contrastInkForHex(primary, isDaylight ? '#ffffff' : '#09090b')
            : (isDaylight ? '#18181b' : ensureBrightAccentOnDark(primary, '#38bdf8'));

        drawRecenterTargetIcon(ctx, c, c, 84, iconColor);

        recenterTex.texture.needsUpdate = true;
    }, [recenterTex, isDaylight, recenterHovered, recenterPulseActive, theme.primaryColor]);

    // 5. 绘制中间非 VR/MR 同款 Folia 控制条胶囊
    const lastCapsuleKeyRef = useRef('');
    const drawCapsule = (nowSec: number) => {
        const ctx = capsuleTex.ctx;
        if (!ctx) return;
        const W = CAPSULE_CW;
        const H = CAPSULE_CH;
        const progress = duration > 0 ? clamp01(nowSec / duration) : 0;
        const primary = theme.primaryColor || '#ffffff';
        const playInk = contrastInkForHex(primary, isDaylight ? '#ffffff' : '#09090b');
        const mainText = isDaylight ? '#18181b' : '#ffffff';
        const mutedText = isDaylight ? 'rgba(0, 0, 0, 0.54)' : 'rgba(255, 255, 255, 0.56)';
        const subtleFill = isDaylight ? 'rgba(0, 0, 0, 0.09)' : 'rgba(255, 255, 255, 0.14)';

        ctx.clearRect(0, 0, W, H);

        // 胶囊玻璃主体
        roundedRect(ctx, 6, 6, W - 12, H - 12, (H - 12) * 0.5);
        ctx.fillStyle = isDaylight ? 'rgba(255, 255, 255, 0.72)' : 'rgba(10, 10, 14, 0.64)';
        ctx.fill();
        ctx.strokeStyle = isDaylight ? 'rgba(0, 0, 0, 0.10)' : 'rgba(255, 255, 255, 0.12)';
        ctx.lineWidth = 2.5;
        ctx.stroke();

        // 1. 左侧主色圆形播放/暂停按钮
        const playCx = 136;
        const playCy = H * 0.5;
        const playR = capsuleHover === 'play' ? 96 : 90;
        ctx.beginPath();
        ctx.arc(playCx, playCy, playR, 0, Math.PI * 2);
        ctx.fillStyle = primary;
        ctx.fill();
        if (paused) {
            drawPlayIcon(ctx, playCx + 4, playCy, 70, playInk);
        } else {
            drawPauseIcon(ctx, playCx, playCy, 70, playInk);
        }

        // 2. 中上：<  歌名  >（歌名支持点击展开中部快捷/歌词菜单）
        const titleY = 98;
        const prevCx = 326;
        const nextCx = 1266;
        if (capsuleHover === 'prev') {
            ctx.beginPath();
            ctx.arc(prevCx, titleY, 44, 0, Math.PI * 2);
            ctx.fillStyle = subtleFill;
            ctx.fill();
        }
        drawChevronLeft(ctx, prevCx, titleY, 42, capsuleHover === 'prev' ? mainText : mutedText);

        // 歌名点击区高亮底
        if (capsuleHover === 'title' || centerMenuMode === 'quick') {
            roundedRect(ctx, 430, titleY - 40, 732, 80, 40);
            ctx.fillStyle = centerMenuMode === 'quick'
                ? (isDaylight ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.14)')
                : subtleFill;
            ctx.fill();
        }
        ctx.fillStyle = mainText;
        ctx.font = `700 42px ${UI_FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(truncateText(ctx, songTitle || t('player.noTrack'), 680), 796, titleY);

        if (capsuleHover === 'next') {
            ctx.beginPath();
            ctx.arc(nextCx, titleY, 44, 0, Math.PI * 2);
            ctx.fillStyle = subtleFill;
            ctx.fill();
        }
        drawChevronRight(ctx, nextCx, titleY, 42, capsuleHover === 'next' ? mainText : mutedText);

        // 3. 中下：等宽时间 + 可拖拽细圆角进度条（支持无爆音预览游标与高对比时间气泡）+ 等宽总时长
        const barY = 226;
        const previewRatio = scrubPreviewRatioRef.current;
        const isScrubbing = previewRatio !== null;
        const displaySec = isScrubbing ? previewRatio * duration : nowSec;

        ctx.font = `500 28px ${MONO_FONT}`;
        ctx.fillStyle = isScrubbing ? primary : mutedText;
        ctx.textAlign = 'right';
        ctx.fillText(formatTime(displaySec), 354, barY);

        const trackX = 376;
        const trackW = 840;
        const trackH = (capsuleHover === 'seek' || isScrubbing) ? 20 : 14;
        roundedRect(ctx, trackX, barY - trackH * 0.5, trackW, trackH, trackH * 0.5);
        ctx.fillStyle = isDaylight ? 'rgba(0, 0, 0, 0.10)' : 'rgba(255, 255, 255, 0.16)';
        ctx.fill();

        if (isScrubbing) {
            // 原播放位置保留半透明底轨参照，预览游标实时跟随射线平滑滑动，松手瞬间再提交单次音频跳转
            if (progress > 0.002) {
                const liveFillW = Math.max(trackH, trackW * progress);
                ctx.save();
                ctx.globalAlpha = 0.34;
                roundedRect(ctx, trackX, barY - trackH * 0.5, liveFillW, trackH, trackH * 0.5);
                ctx.fillStyle = primary;
                ctx.fill();
                ctx.restore();
            }
            const previewW = Math.max(trackH, trackW * previewRatio);
            if (previewRatio > 0.002) {
                roundedRect(ctx, trackX, barY - trackH * 0.5, previewW, trackH, trackH * 0.5);
                ctx.fillStyle = primary;
                ctx.fill();
            }
            const cursorX = trackX + trackW * previewRatio;
            ctx.beginPath();
            ctx.arc(cursorX, barY, 19, 0, Math.PI * 2);
            ctx.fillStyle = '#ffffff';
            ctx.fill();
            ctx.lineWidth = 4;
            ctx.strokeStyle = primary;
            ctx.stroke();

            // 高对比预览时间气泡（位于上排歌名与下排进度条之间的安全间隙内，零遮挡）
            const bubbleW = 136;
            const bubbleH = 40;
            const bubbleCx = THREE.MathUtils.clamp(cursorX, trackX + bubbleW * 0.5, trackX + trackW - bubbleW * 0.5);
            const bubbleY = barY - 46 - bubbleH * 0.5;
            roundedRect(ctx, bubbleCx - bubbleW * 0.5, bubbleY, bubbleW, bubbleH, 20);
            ctx.fillStyle = primary;
            ctx.fill();
            ctx.font = `700 24px ${MONO_FONT}`;
            ctx.fillStyle = playInk;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(formatTime(previewRatio * duration), bubbleCx, bubbleY + bubbleH * 0.5);
        } else {
            const fillW = Math.max(trackH, trackW * progress);
            if (progress > 0.002) {
                roundedRect(ctx, trackX, barY - trackH * 0.5, fillW, trackH, trackH * 0.5);
                ctx.fillStyle = primary;
                ctx.fill();
            }
            if (capsuleHover === 'seek') {
                ctx.beginPath();
                ctx.arc(trackX + trackW * progress, barY, 16, 0, Math.PI * 2);
                ctx.fillStyle = mainText;
                ctx.fill();
            }
        }

        ctx.font = `500 28px ${MONO_FONT}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = mutedText;
        ctx.fillText(formatTime(duration), 1238, barY);

        // 4. 右侧双圆形槽位：循环模式 (Repeat) + 歌词时间轴 (ChartBar)（非 VR/MR 原版一致）
        const loopCx = 1422;
        const lyricsCx = 1574;
        const slotR = 54;

        // Loop slot
        if (capsuleHover === 'loop' || loopMode !== 'off') {
            ctx.beginPath();
            ctx.arc(loopCx, playCy, slotR, 0, Math.PI * 2);
            ctx.fillStyle = capsuleHover === 'loop'
                ? subtleFill
                : (isDaylight ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.09)');
            ctx.fill();
        }
        drawRepeatIcon(
            ctx,
            loopCx,
            playCy,
            50,
            loopMode !== 'off' ? primary : (capsuleHover === 'loop' ? mainText : mutedText),
            loopMode === 'one',
        );

        // Lyrics timeline slot (ChartBar)
        const lyricsActive = centerMenuMode === 'lyrics';
        if (capsuleHover === 'lyrics' || lyricsActive) {
            ctx.beginPath();
            ctx.arc(lyricsCx, playCy, slotR, 0, Math.PI * 2);
            ctx.fillStyle = lyricsActive
                ? (isDaylight ? 'rgba(0,0,0,0.10)' : 'rgba(255,255,255,0.15)')
                : subtleFill;
            ctx.fill();
        }
        drawChartBarIcon(
            ctx,
            lyricsCx,
            playCy,
            50,
            lyricsActive ? primary : (capsuleHover === 'lyrics' ? mainText : mutedText),
        );

        capsuleTex.texture.needsUpdate = true;
    };

    // 6. 绘制中部展开的「快捷控制 / 歌词跳转」弧面菜单
    useEffect(() => {
        if (centerMenuMode === 'closed') return;
        const ctx = centerMenuTex.ctx;
        if (!ctx) return;
        const W = CENTER_MENU_CW;
        const H = CENTER_MENU_CH;
        const primary = theme.primaryColor || '#ffffff';
        const activeInk = contrastInkForHex(primary, isDaylight ? '#ffffff' : '#09090b');
        const mainText = isDaylight ? '#18181b' : '#ffffff';
        const mutedText = isDaylight ? 'rgba(0, 0, 0, 0.56)' : 'rgba(255, 255, 255, 0.58)';
        const chipBg = isDaylight ? 'rgba(0, 0, 0, 0.06)' : 'rgba(255, 255, 255, 0.08)';
        const chipHoverBg = isDaylight ? 'rgba(0, 0, 0, 0.13)' : 'rgba(255, 255, 255, 0.16)';

        ctx.clearRect(0, 0, W, H);

        // 玻璃面板主体
        roundedRect(ctx, 6, 6, W - 12, H - 12, 52);
        ctx.fillStyle = isDaylight ? 'rgba(250, 250, 252, 0.90)' : 'rgba(12, 12, 17, 0.86)';
        ctx.fill();
        ctx.strokeStyle = isDaylight ? 'rgba(0, 0, 0, 0.10)' : 'rgba(255, 255, 255, 0.13)';
        ctx.lineWidth = 2.5;
        ctx.stroke();

        // 顶部双标签栏 + 关闭按钮
        const drawTab = (x: number, w: number, label: string, active: boolean, hovered: boolean) => {
            roundedRect(ctx, x, 38, w, 96, 28);
            if (active) {
                ctx.fillStyle = primary;
                ctx.fill();
            } else if (hovered) {
                ctx.fillStyle = chipHoverBg;
                ctx.fill();
            } else {
                ctx.fillStyle = chipBg;
                ctx.fill();
            }
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.font = `700 34px ${UI_FONT}`;
            ctx.fillStyle = active ? activeInk : mainText;
            ctx.fillText(label, x + w * 0.5, 86);
        };

        drawTab(56, 440, '快捷控制', centerMenuMode === 'quick', centerMenuHover === 'tab-quick');
        drawTab(524, 440, `歌词跳转 (${lines.length})`, centerMenuMode === 'lyrics', centerMenuHover === 'tab-lyrics');

        // 关闭按钮
        roundedRect(ctx, 1408, 38, 120, 96, 28);
        ctx.fillStyle = centerMenuHover === 'close' ? chipHoverBg : chipBg;
        ctx.fill();
        drawCloseXIcon(ctx, 1468, 86, 44, mainText);

        // 分割线
        ctx.strokeStyle = isDaylight ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.10)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(56, 158);
        ctx.lineTo(W - 56, 158);
        ctx.stroke();

        if (centerMenuMode === 'quick') {
            // 音量行
            const volY = 232;
            const effectiveVol = isMuted ? 0 : clamp01(volume);
            roundedRect(ctx, 68, volY - 46, 240, 92, 26);
            ctx.fillStyle = isMuted ? primary : (centerMenuHover === 'vol-mute' ? chipHoverBg : chipBg);
            ctx.fill();
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.font = `700 32px ${MONO_FONT}`;
            ctx.fillStyle = isMuted ? activeInk : mainText;
            ctx.fillText(isMuted ? '静音' : `音量 ${Math.round(effectiveVol * 100)}%`, 188, volY);

            const trackX = 348;
            const trackW = 1144;
            const trackH = centerMenuHover === 'vol-slider' ? 24 : 18;
            roundedRect(ctx, trackX, volY - trackH * 0.5, trackW, trackH, trackH * 0.5);
            ctx.fillStyle = chipBg;
            ctx.fill();
            if (effectiveVol > 0.005) {
                roundedRect(ctx, trackX, volY - trackH * 0.5, Math.max(trackH, trackW * effectiveVol), trackH, trackH * 0.5);
                ctx.fillStyle = primary;
                ctx.fill();
            }
            ctx.beginPath();
            ctx.arc(trackX + trackW * effectiveVol, volY, centerMenuHover === 'vol-slider' ? 22 : 17, 0, Math.PI * 2);
            ctx.fillStyle = mainText;
            ctx.fill();

            // 2 × 3 快捷功能大瓷砖（遵循 PICO Space Pro 注视大按钮规范）
            const loopLabel = loopMode === 'one' ? '单曲循环' : (loopMode === 'all' ? '列表循环' : '循环关闭');
            const tiles = [
                { title: '循环模式', sub: loopLabel, active: loopMode !== 'off' },
                { title: '上一首', sub: '切回上一曲', active: false },
                { title: '下一首', sub: '切至下一曲', active: false },
                { title: '重回视野中心', sub: '舞台与控制栏回到眼前', active: false },
                { title: '歌词时间轴', sub: `${lines.length} 句歌词`, active: false },
                { title: '外观与队列', sub: '样式 · 背景 · 歌单', active: false },
            ];

            tiles.forEach((tile, i) => {
                const col = i % 3;
                const row = Math.floor(i / 3);
                const w = 452;
                const h = 244;
                const x = 70 + col * 484;
                const y = 364 + row * 276;
                const hovered = centerMenuHover === `tile-${i}`;

                roundedRect(ctx, x, y, w, h, 34);
                if (hovered) {
                    ctx.fillStyle = chipHoverBg;
                } else if (tile.active) {
                    ctx.fillStyle = isDaylight ? 'rgba(0, 0, 0, 0.09)' : 'rgba(255, 255, 255, 0.12)';
                } else {
                    ctx.fillStyle = chipBg;
                }
                ctx.fill();
                if (tile.active || hovered) {
                    ctx.strokeStyle = tile.active ? primary : (isDaylight ? 'rgba(0,0,0,0.16)' : 'rgba(255,255,255,0.22)');
                    ctx.lineWidth = 3;
                    ctx.stroke();
                }

                ctx.textAlign = 'left';
                ctx.textBaseline = 'middle';
                ctx.fillStyle = tile.active ? primary : mainText;
                ctx.font = `700 40px ${UI_FONT}`;
                ctx.fillText(tile.title, x + 40, y + 94);

                ctx.fillStyle = mutedText;
                ctx.font = `500 30px ${UI_FONT}`;
                ctx.fillText(truncateText(ctx, tile.sub, w - 80), x + 40, y + 162);
            });
        } else {
            // 歌词跳转时间轴（5 行大热区，点击任意一行精准 seek）
            if (lines.length === 0) {
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillStyle = mutedText;
                ctx.font = `600 36px ${UI_FONT}`;
                ctx.fillText('当前曲目暂无同步歌词', W * 0.5, 520);
            } else {
                visibleLyrics.forEach((line, idx) => {
                    const globalIdx = safeLyricsPage * LYRICS_PAGE_SIZE + idx;
                    const rowCy = 248 + idx * 134;
                    const isCurrent = globalIdx === currentLineIndex;
                    const isHovered = centerMenuHover === `lyric-${idx}`;

                    roundedRect(ctx, 56, rowCy - 56, W - 112, 112, 28);
                    if (isCurrent) {
                        ctx.fillStyle = isDaylight ? 'rgba(0, 0, 0, 0.09)' : 'rgba(255, 255, 255, 0.14)';
                        ctx.fill();
                        ctx.strokeStyle = primary;
                        ctx.lineWidth = 3;
                        ctx.stroke();
                    } else if (isHovered) {
                        ctx.fillStyle = chipHoverBg;
                        ctx.fill();
                    } else {
                        ctx.fillStyle = chipBg;
                        ctx.fill();
                    }

                    ctx.textAlign = 'left';
                    ctx.textBaseline = 'middle';
                    ctx.font = `600 28px ${MONO_FONT}`;
                    ctx.fillStyle = isCurrent ? primary : mutedText;
                    ctx.fillText(formatTime(line.startTime), 96, rowCy);

                    ctx.font = isCurrent ? `700 36px ${UI_FONT}` : `500 34px ${UI_FONT}`;
                    ctx.fillStyle = isCurrent ? primary : mainText;
                    ctx.fillText(truncateText(ctx, line.fullText || '…', W - 340), 232, rowCy);
                });
            }

            // 底部分页栏（上一页 / 定位当前 / 下一页）
            const drawFooterBtn = (cx: number, label: string, hovered: boolean, disabled = false) => {
                roundedRect(ctx, cx - 170, 864, 340, 100, 28);
                ctx.fillStyle = hovered && !disabled ? chipHoverBg : chipBg;
                ctx.fill();
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.font = `600 32px ${UI_FONT}`;
                ctx.fillStyle = disabled ? mutedText : mainText;
                ctx.fillText(label, cx, 914);
            };
            drawFooterBtn(280, '‹ 上一页', centerMenuHover === 'lyrics-prev', safeLyricsPage <= 0);
            drawFooterBtn(780, `定位当前 (${safeLyricsPage + 1}/${totalLyricsPages})`, centerMenuHover === 'lyrics-now', lines.length === 0);
            drawFooterBtn(1280, '下一页 ›', centerMenuHover === 'lyrics-next', safeLyricsPage >= totalLyricsPages - 1);
        }

        centerMenuTex.texture.needsUpdate = true;
    }, [
        centerMenuMode,
        centerMenuTex,
        centerMenuHover,
        theme.primaryColor,
        isDaylight,
        volume,
        isMuted,
        loopMode,
        lines.length,
        visibleLyrics,
        safeLyricsPage,
        totalLyricsPages,
        currentLineIndex,
    ]);

    // 7. 绘制右侧 Folia 外观与队列面板（与 96px 热区及 114px 行间距 1:1 严格对齐）
    useEffect(() => {
        if (!panelOpen) return;
        const ctx = panelTex.ctx;
        if (!ctx) return;
        const W = PANEL_CW;
        const H = PANEL_CH;
        const primary = theme.primaryColor || '#ffffff';
        const mainText = isDaylight ? '#18181b' : '#ffffff';
        const mutedText = isDaylight ? 'rgba(0, 0, 0, 0.52)' : 'rgba(255, 255, 255, 0.52)';
        const chipBg = isDaylight ? 'rgba(0, 0, 0, 0.06)' : 'rgba(255, 255, 255, 0.07)';
        const chipHoverBg = isDaylight ? 'rgba(0, 0, 0, 0.12)' : 'rgba(255, 255, 255, 0.15)';
        const activeInk = contrastInkForHex(primary, isDaylight ? '#ffffff' : '#09090b');

        ctx.clearRect(0, 0, W, H);

        roundedRect(ctx, 4, 4, W - 8, H - 8, 48);
        ctx.fillStyle = isDaylight ? 'rgba(250, 250, 252, 0.88)' : 'rgba(12, 12, 16, 0.84)';
        ctx.fill();
        ctx.strokeStyle = isDaylight ? 'rgba(0, 0, 0, 0.09)' : 'rgba(255, 255, 255, 0.11)';
        ctx.lineWidth = 2;
        ctx.stroke();

        const drawStepperRow = (
            y: number,
            caption: string,
            valueLabel: string,
            prevId: PanelHoverId,
            nextId: PanelHoverId,
            accentActive = false,
        ) => {
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = accentActive ? mainText : mutedText;
            ctx.font = `500 30px ${UI_FONT}`;
            ctx.fillText(caption, 56, y);

            const boxX = 360;
            const boxW = 664;
            const boxH = 88;
            const boxY = y - boxH * 0.5;
            roundedRect(ctx, boxX, boxY, boxW, boxH, 24);
            ctx.fillStyle = accentActive
                ? (isDaylight ? 'rgba(56, 189, 248, 0.14)' : 'rgba(56, 189, 248, 0.16)')
                : chipBg;
            ctx.fill();
            if (accentActive) {
                ctx.strokeStyle = primary;
                ctx.lineWidth = 2.2;
                ctx.stroke();
            }

            if (panelHover === prevId) {
                roundedRect(ctx, boxX + 6, boxY + 6, 96, boxH - 12, 18);
                ctx.fillStyle = chipHoverBg;
                ctx.fill();
            }
            if (panelHover === nextId) {
                roundedRect(ctx, boxX + boxW - 102, boxY + 6, 96, boxH - 12, 18);
                ctx.fillStyle = chipHoverBg;
                ctx.fill();
            }

            const accentFg = isDaylight ? primary : ensureBrightAccentOnDark(primary, '#38bdf8');
            drawChevronLeft(ctx, boxX + 54, y, 30, panelHover === prevId ? mainText : (accentActive ? accentFg : mutedText));
            drawChevronRight(ctx, boxX + boxW - 54, y, 30, panelHover === nextId ? mainText : (accentActive ? accentFg : mutedText));

            ctx.textAlign = 'center';
            ctx.fillStyle = accentActive ? accentFg : mainText;
            ctx.font = `600 32px ${UI_FONT}`;
            ctx.fillText(truncateText(ctx, valueLabel, boxW - 224), boxX + boxW * 0.5, y);
        };

        const drawRecenterActionRow = (
            y: number,
            caption: string,
            buttonLabel: string,
            hoverId: PanelHoverId,
        ) => {
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = mutedText;
            ctx.font = `500 30px ${UI_FONT}`;
            ctx.fillText(caption, 56, y);

            const boxX = 520;
            const boxW = 504;
            const boxH = 86;
            const boxY = y - boxH * 0.5;
            const isActive = panelHover === hoverId || recenterPulseActive;

            roundedRect(ctx, boxX, boxY, boxW, boxH, 22);
            ctx.fillStyle = isActive ? primary : chipBg;
            ctx.fill();

            if (!isActive) {
                ctx.strokeStyle = isDaylight ? 'rgba(0, 0, 0, 0.12)' : 'rgba(255, 255, 255, 0.16)';
                ctx.lineWidth = 2;
                ctx.stroke();
            }

            ctx.font = `600 30px ${UI_FONT}`;
            const labelText = truncateText(ctx, buttonLabel, boxW - 110);
            const textW = ctx.measureText(labelText).width;
            const iconSize = 36;
            const gap = 16;
            const totalW = iconSize + gap + textW;
            const startX = boxX + (boxW - totalW) * 0.5;
            const iconColor = isActive
                ? activeInk
                : (isDaylight ? mainText : ensureBrightAccentOnDark(primary, '#38bdf8'));

            drawRecenterTargetIcon(ctx, startX + iconSize * 0.5, y, iconSize, iconColor);

            ctx.textAlign = 'left';
            ctx.fillStyle = isActive ? activeInk : mainText;
            ctx.fillText(labelText, startX + iconSize + gap, y);
        };

        const drawToggleSwitchRow = (
            y: number,
            caption: string,
            enabled: boolean,
            hoverId: PanelHoverId,
        ) => {
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = mutedText;
            ctx.font = `500 30px ${UI_FONT}`;
            ctx.fillText(caption, 56, y);

            const boxX = 520;
            const boxW = 504;
            const boxH = 86;
            const boxY = y - boxH * 0.5;
            const isHovered = panelHover === hoverId;

            roundedRect(ctx, boxX, boxY, boxW, boxH, 22);
            ctx.fillStyle = enabled
                ? primary
                : (isHovered ? chipHoverBg : chipBg);
            ctx.fill();

            if (!enabled) {
                ctx.strokeStyle = isDaylight ? 'rgba(0, 0, 0, 0.12)' : 'rgba(255, 255, 255, 0.16)';
                ctx.lineWidth = 2;
                ctx.stroke();
            }

            const dotR = 9;
            const labelText = enabled ? '已开启' : '已关闭';
            ctx.font = `600 30px ${UI_FONT}`;
            const textW = ctx.measureText(labelText).width;
            const gap = 16;
            const totalW = dotR * 2 + gap + textW;
            const startX = boxX + (boxW - totalW) * 0.5;
            const fg = enabled ? activeInk : (isHovered ? mainText : mutedText);

            ctx.beginPath();
            ctx.arc(startX + dotR, y, dotR, 0, Math.PI * 2);
            if (enabled) {
                ctx.fillStyle = fg;
                ctx.fill();
            } else {
                ctx.strokeStyle = fg;
                ctx.lineWidth = 3;
                ctx.stroke();
            }

            ctx.textAlign = 'left';
            ctx.fillStyle = fg;
            ctx.fillText(labelText, startX + dotR * 2 + gap, y);
        };

        drawStepperRow(
            102,
            t('ui.animationMode'),
            getVisualizerModeLabel(visualizerMode, t),
            'style-prev',
            'style-next',
        );
        drawStepperRow(
            216,
            t('options.visualizerBackgroundMode', { defaultValue: '背景类型' }),
            getSpatialVrBackgroundModeLabel(vrBackgroundMode),
            'bg-prev',
            'bg-next',
        );
        drawToggleSwitchRow(
            330,
            '下一句提示',
            showNextLineHint,
            'next-line-hint',
        );
        drawRecenterActionRow(
            444,
            t('options.spatialViewLabel', { defaultValue: '空间视角' }),
            t('options.spatialRecenterView', { defaultValue: '重回视野中心' }),
            'recenter-view',
        );

        const volY = 556;
        const effectiveVol = isMuted ? 0 : clamp01(volume);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = mutedText;
        ctx.font = `500 30px ${UI_FONT}`;
        ctx.fillText(t('ui.volume', { defaultValue: '音量' }), 56, volY);

        const muteBtnX = 360;
        const muteBtnW = 128;
        const muteBtnH = 76;
        roundedRect(ctx, muteBtnX, volY - muteBtnH * 0.5, muteBtnW, muteBtnH, 20);
        ctx.fillStyle = isMuted ? primary : (panelHover === 'volume-mute' ? chipHoverBg : chipBg);
        ctx.fill();
        ctx.textAlign = 'center';
        ctx.font = `600 26px ${MONO_FONT}`;
        ctx.fillStyle = isMuted ? activeInk : mainText;
        ctx.fillText(isMuted ? 'MUTE' : `${Math.round(effectiveVol * 100)}%`, muteBtnX + muteBtnW * 0.5, volY);

        const volTrackX = 516;
        const volTrackW = 508;
        const volTrackH = panelHover === 'volume-slider' ? 20 : 14;
        roundedRect(ctx, volTrackX, volY - volTrackH * 0.5, volTrackW, volTrackH, volTrackH * 0.5);
        ctx.fillStyle = chipBg;
        ctx.fill();
        if (effectiveVol > 0.005) {
            roundedRect(ctx, volTrackX, volY - volTrackH * 0.5, Math.max(volTrackH, volTrackW * effectiveVol), volTrackH, volTrackH * 0.5);
            ctx.fillStyle = primary;
            ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(volTrackX + volTrackW * effectiveVol, volY, panelHover === 'volume-slider' ? 18 : 14, 0, Math.PI * 2);
        ctx.fillStyle = mainText;
        ctx.fill();

        ctx.strokeStyle = isDaylight ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 0.08)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(56, 632);
        ctx.lineTo(W - 56, 632);
        ctx.stroke();

        const queueHeaderY = 692;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = mainText;
        ctx.font = `600 32px ${UI_FONT}`;
        ctx.fillText(`${t('ui.playQueue', { defaultValue: '播放队列' })} (${queue.length})`, 56, queueHeaderY);

        if (totalQueuePages > 1) {
            ctx.textAlign = 'center';
            ctx.fillStyle = mutedText;
            ctx.font = `500 26px ${MONO_FONT}`;
            ctx.fillText(`${safeQueuePage + 1}/${totalQueuePages}`, 870, queueHeaderY);

            if (panelHover === 'queue-prev') {
                roundedRect(ctx, 736, queueHeaderY - 34, 72, 68, 18);
                ctx.fillStyle = chipHoverBg;
                ctx.fill();
            }
            drawChevronLeft(ctx, 772, queueHeaderY, 30, safeQueuePage > 0 ? mainText : mutedText);

            if (panelHover === 'queue-next') {
                roundedRect(ctx, 932, queueHeaderY - 34, 72, 68, 18);
                ctx.fillStyle = chipHoverBg;
                ctx.fill();
            }
            drawChevronRight(ctx, 968, queueHeaderY, 30, safeQueuePage < totalQueuePages - 1 ? mainText : mutedText);
        }

        visibleTracks.forEach((song, idx) => {
            const rowY = 796 + idx * 116;
            const rowTop = rowY - 48;
            const isCurrent = song.id === currentSongId;
            const isHovered = panelHover === `track-${idx}`;

            roundedRect(ctx, 48, rowTop, W - 96, 96, 24);
            if (isCurrent) {
                ctx.fillStyle = isDaylight ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.11)';
                ctx.fill();
            } else if (isHovered) {
                ctx.fillStyle = chipBg;
                ctx.fill();
            }

            if (isCurrent) {
                ctx.beginPath();
                ctx.arc(88, rowY, 7, 0, Math.PI * 2);
                ctx.fillStyle = primary;
                ctx.fill();
            } else {
                ctx.textAlign = 'center';
                ctx.fillStyle = mutedText;
                ctx.font = `500 24px ${MONO_FONT}`;
                ctx.fillText(String(safeQueuePage * QUEUE_PAGE_SIZE + idx + 1).padStart(2, '0'), 88, rowY);
            }

            ctx.textAlign = 'left';
            ctx.fillStyle = isCurrent ? primary : mainText;
            ctx.font = `600 30px ${UI_FONT}`;
            ctx.fillText(truncateText(ctx, song.name, W - 210), 126, rowY - 14);

            const artistStr = Array.isArray(song.artists)
                ? song.artists.map(a => a.name).join(' / ')
                : '';
            ctx.fillStyle = mutedText;
            ctx.font = `400 24px ${UI_FONT}`;
            ctx.fillText(truncateText(ctx, artistStr || t('player.unknownArtist'), W - 210), 126, rowY + 22);
        });

        panelTex.texture.needsUpdate = true;
    }, [
        panelOpen,
        panelTex,
        theme.primaryColor,
        isDaylight,
        visualizerMode,
        vrBackgroundMode,
        showNextLineHint,
        recenterPulseActive,
        volume,
        isMuted,
        panelHover,
        queue.length,
        totalQueuePages,
        safeQueuePage,
        visibleTracks,
        currentSongId,
        t,
    ]);

    // 90Hz 动画循环：球面位置阻尼 + 展开/收起双态弧面平滑滑动 + 脉冲微交互 + 进度条量化刷新
    useFrame((_state, delta) => {
        const dt = Math.min(Math.max(delta, 0.001), 0.1);
        const nowMs = performance.now();

        // 1. 球面拖拽位置阻尼（VR 0.98m 黄金视距）
        const poseAlpha = 1 - Math.exp(-16 * dt);
        barPoseCurrentRef.current.yaw += (barPoseTargetRef.current.yaw - barPoseCurrentRef.current.yaw) * poseAlpha;
        barPoseCurrentRef.current.pitch += (barPoseTargetRef.current.pitch - barPoseCurrentRef.current.pitch) * poseAlpha;

        if (barRootRef.current) {
            const { yaw, pitch } = barPoseCurrentRef.current;
            const horiz = Math.cos(pitch) * BAR_DIST_VR;
            barRootRef.current.position.set(
                -Math.sin(yaw) * horiz,
                Math.sin(pitch) * BAR_DIST_VR,
                -Math.cos(yaw) * horiz,
            );
            barRootRef.current.rotation.set(pitch * 0.85, yaw, 0, 'YXZ');
        }

        // 1b. 短按 ◎ 时的 ⤢/— 脉冲引导高亮微交互
        if (toggleBtnGroupRef.current) {
            const remain = togglePulseUntilMsRef.current - nowMs;
            if (remain > 0) {
                const phase01 = 1 - remain / 750;
                const bump = 1 + 0.24 * Math.sin(phase01 * Math.PI * 2) * (1 - phase01);
                toggleBtnGroupRef.current.scale.setScalar(bump);
            } else {
                toggleBtnGroupRef.current.scale.setScalar(1);
            }
        }

        // 2. 收起 ⇄ 展开弧面平滑滑动（收起态下左胶囊与右侧 [⌖ 重回视野中心] 圆钮对称收拢居中，双态常驻一键可达）
        const targetExpand = isBarExpanded ? 1 : 0;
        const prevP = expandProgressRef.current;
        const nextP = prevP + (targetExpand - prevP) * (1 - Math.exp(-11 * dt));
        expandProgressRef.current = Math.abs(targetExpand - nextP) < 0.002 ? targetExpand : nextP;
        const p = expandProgressRef.current;

        if (leftPillGroupRef.current) {
            const leftS = THREE.MathUtils.lerp(LEFT_PILL_COLLAPSED_S, LEFT_PILL_EXPANDED_S, p);
            const arc = placeOnArc(leftS);
            leftPillGroupRef.current.position.set(arc.x, 0, arc.z);
            leftPillGroupRef.current.rotation.set(0, arc.rotY, 0);
        }

        if (recenterBtnGroupRef.current) {
            const recenterS = THREE.MathUtils.lerp(RECENTER_COLLAPSED_S, RECENTER_EXPANDED_S, p);
            const recenterArc = placeOnArc(recenterS);
            recenterBtnGroupRef.current.position.set(recenterArc.x, 0, recenterArc.z);
            recenterBtnGroupRef.current.rotation.set(0, recenterArc.rotY, 0);

            const pulseRemain = recenterPulseUntilMsRef.current - nowMs;
            if (pulseRemain > 0) {
                const phase01 = 1 - pulseRemain / 460;
                const snapBounce = 1 + 0.18 * Math.sin(phase01 * Math.PI * 2) * (1 - phase01);
                recenterBtnGroupRef.current.scale.setScalar(snapBounce);
            } else {
                recenterBtnGroupRef.current.scale.setScalar(1);
            }
        }

        const showExpanded = p > 0.04;
        spatialChromeLivePose.yaw = barPoseCurrentRef.current.yaw;
        spatialChromeLivePose.pitch = barPoseCurrentRef.current.pitch;
        spatialChromeLivePose.expandProgress = p;
        spatialChromeLivePose.centerMenuOpen = showExpanded && centerMenuMode !== 'closed';
        spatialChromeLivePose.mounted = true;

        const scaleVal = 0.88 + 0.12 * p;
        if (centerGroupRef.current) {
            centerGroupRef.current.visible = showExpanded;
            centerGroupRef.current.scale.setScalar(scaleVal);
        }
        if (rightHandleGroupRef.current) {
            rightHandleGroupRef.current.visible = showExpanded;
            rightHandleGroupRef.current.scale.setScalar(scaleVal);
        }
        if (orbAnchorGroupRef.current) {
            orbAnchorGroupRef.current.position.y = -0.118 - 0.014 * p;
        }

        // 3. 中部胶囊进度条量化刷新（被动播放 2Hz 省显存带宽，主动拖拽预览游标实时刷新）
        if (showExpanded) {
            const now = currentTime.get();
            const quantized = Math.floor(now * 2);
            const scrubQuant = scrubPreviewRatioRef.current !== null
                ? Math.round(scrubPreviewRatioRef.current * 1000)
                : -1;
            const key = `${quantized}|${scrubQuant}|${Math.floor(duration)}|${paused ? 1 : 0}|${loopMode}|${capsuleHover ?? ''}|${isScrubbingSeek ? 1 : 0}|${centerMenuMode}|${isDaylight ? 1 : 0}|${theme.primaryColor}|${songTitle ?? ''}`;
            if (key !== lastCapsuleKeyRef.current) {
                lastCapsuleKeyRef.current = key;
                drawCapsule(now);
            }
        }
    });

    // 播放进度条：同心圆柱面无界拖拽 +「预览游标 → 松手提交 / B·Y 取消」防误跳机制
    const handleSeekRayDrag = (
        origin: THREE.Vector3,
        dir: THREE.Vector3,
        phase: 'start' | 'move' | 'end' | 'cancel',
    ) => {
        if (phase === 'cancel') {
            scrubCancelledRef.current = true;
            scrubPreviewRatioRef.current = null;
            setIsScrubbingSeek(false);
            lastCapsuleKeyRef.current = '';
            drawCapsule(currentTime.get());
            return;
        }
        if (phase === 'start') {
            scrubCancelledRef.current = false;
            const ratio = projectRayToArcSliderRatio(origin, dir, centerGroupRef.current, SEEK_S_MIN, SEEK_S_MAX);
            if (ratio !== null) {
                scrubPreviewRatioRef.current = ratio;
                setIsScrubbingSeek(true);
                lastCapsuleKeyRef.current = '';
                drawCapsule(currentTime.get());
            }
            return;
        }
        if (phase === 'move') {
            if (scrubCancelledRef.current) return;
            const ratio = projectRayToArcSliderRatio(origin, dir, centerGroupRef.current, SEEK_S_MIN, SEEK_S_MAX);
            if (ratio !== null) {
                scrubPreviewRatioRef.current = ratio;
                drawCapsule(currentTime.get());
            }
            return;
        }
        // phase === 'end'：松开瞬间一次性精准提交跳转，播放全程零爆音
        const finalRatio = scrubCancelledRef.current ? null : scrubPreviewRatioRef.current;
        scrubPreviewRatioRef.current = null;
        scrubCancelledRef.current = false;
        setIsScrubbingSeek(false);
        if (finalRatio !== null) {
            onSeekRatio(finalRatio);
        }
        lastCapsuleKeyRef.current = '';
        drawCapsule(currentTime.get());
    };

    // 中部快捷菜单音量条：同心圆柱面无界连续投影（边拖边听音量变化）
    const handleCenterMenuVolRayDrag = (
        origin: THREE.Vector3,
        dir: THREE.Vector3,
        phase: 'start' | 'move' | 'end' | 'cancel',
    ) => {
        if (phase !== 'start' && phase !== 'move') return;
        const ratio = projectRayToArcSliderRatio(origin, dir, centerMenuGroupRef.current, CM_VOL_S_MIN, CM_VOL_S_MAX);
        if (ratio !== null) {
            handleSetVolume(Math.round(ratio * 100) / 100);
        }
    };

    // 右侧弧面面板音量条：同心圆柱面无界连续投影（边拖边听音量变化）
    const handlePanelVolRayDrag = (
        origin: THREE.Vector3,
        dir: THREE.Vector3,
        phase: 'start' | 'move' | 'end' | 'cancel',
    ) => {
        if (phase !== 'start' && phase !== 'move') return;
        const ratio = projectRayToArcSliderRatio(origin, dir, panelGroupRef.current, PANEL_VOL_S_MIN, PANEL_VOL_S_MAX);
        if (ratio !== null) {
            handleSetVolume(Math.round(ratio * 100) / 100);
        }
    };

    const handleSeekToLyric = (timeSec: number) => {
        if (onSeekTime) {
            onSeekTime(Math.max(0, timeSec));
        } else if (duration > 0) {
            onSeekRatio(clamp01(timeSec / duration));
        }
    };

    const leftPillArcPos = useMemo(() => placeOnArc(LEFT_PILL_EXPANDED_S), []);
    const handleArcPos = useMemo(() => placeOnArc(HANDLE_S), []);
    const recenterArcPos = useMemo(() => placeOnArc(RECENTER_EXPANDED_S), []);
    const rimColor = isDaylight ? '#ffffff' : '#cbd5e1';
    const rimOpacity = isDaylight ? 0.36 : 0.22;
    const initDist = BAR_DIST_VR;
    const initHoriz = Math.cos(initialPose.pitch) * initDist;

    return (
        <group
            ref={barRootRef}
            position={[
                -Math.sin(initialPose.yaw) * initHoriz,
                Math.sin(initialPose.pitch) * initDist,
                -Math.cos(initialPose.yaw) * initHoriz,
            ]}
            rotation={[initialPose.pitch * 0.85, initialPose.yaw, 0, 'YXZ']}
            renderOrder={40}
        >
            {/* 1. 左侧曲率胶囊：[ (圆形封面) 歌名/作者 [↩ 返回按钮] ]，收起态居中、展开态沿弧左滑 */}
            <group
                ref={leftPillGroupRef}
                position={[leftPillArcPos.x, 0, leftPillArcPos.z]}
                rotation={[0, leftPillArcPos.rotY, 0]}
            >
                <mesh geometry={curvedGeoms.leftPillRim}>
                    <meshBasicMaterial color={rimColor} transparent opacity={rimOpacity} depthWrite={false} side={THREE.DoubleSide} />
                </mesh>
                <mesh geometry={curvedGeoms.leftPillCard}>
                    <meshBasicMaterial map={leftPillTex.texture} transparent toneMapped={false} />
                </mesh>

                <SpatialInteractiveMesh
                    geometry={curvedGeoms.leftPillBodyHit}
                    onSpatialClick={() => {
                        if (isBarExpanded) {
                            togglePanel();
                        } else {
                            setIsBarExpanded(true);
                        }
                    }}
                    onSpatialHoverChange={h => setLeftPillHover(h ? 'body' : prev => (prev === 'body' ? null : prev))}
                >
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                </SpatialInteractiveMesh>

                <SpatialInteractiveMesh
                    geometry={curvedGeoms.leftPillReturnHit}
                    onSpatialClick={onExitXr}
                    onSpatialHoverChange={h => setLeftPillHover(h ? 'return' : prev => (prev === 'return' ? null : prev))}
                >
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                </SpatialInteractiveMesh>
            </group>

            {/* 2. 中部非 VR/MR 同款 Folia 弧面控制条（展开态可见） */}
            <group ref={centerGroupRef} position={[0, 0, 0]} visible={true}>
                <mesh geometry={curvedGeoms.capsuleRim}>
                    <meshBasicMaterial color={rimColor} transparent opacity={rimOpacity} depthWrite={false} side={THREE.DoubleSide} />
                </mesh>
                <mesh geometry={curvedGeoms.capsuleCard}>
                    <meshBasicMaterial map={capsuleTex.texture} transparent toneMapped={false} />
                </mesh>

                <SpatialInteractiveMesh
                    geometry={curvedGeoms.hitPlay}
                    onSpatialClick={onTogglePlay}
                    onSpatialHoverChange={h => setCapsuleHover(h ? 'play' : prev => (prev === 'play' ? null : prev))}
                >
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                </SpatialInteractiveMesh>

                <SpatialInteractiveMesh
                    geometry={curvedGeoms.hitPrev}
                    onSpatialClick={onPrevTrack}
                    onSpatialHoverChange={h => setCapsuleHover(h ? 'prev' : prev => (prev === 'prev' ? null : prev))}
                >
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                </SpatialInteractiveMesh>

                <SpatialInteractiveMesh
                    geometry={curvedGeoms.hitTitle}
                    onSpatialClick={() => openCenterMenu('quick')}
                    onSpatialHoverChange={h => setCapsuleHover(h ? 'title' : prev => (prev === 'title' ? null : prev))}
                >
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                </SpatialInteractiveMesh>

                <SpatialInteractiveMesh
                    geometry={curvedGeoms.hitNext}
                    onSpatialClick={onNextTrack}
                    onSpatialHoverChange={h => setCapsuleHover(h ? 'next' : prev => (prev === 'next' ? null : prev))}
                >
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                </SpatialInteractiveMesh>

                <SpatialInteractiveMesh
                    geometry={curvedGeoms.hitSeek}
                    excludeGazeMagnet
                    onSpatialRayDrag={handleSeekRayDrag}
                    onSpatialHoverChange={h => setCapsuleHover(h ? 'seek' : prev => (prev === 'seek' ? null : prev))}
                >
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                </SpatialInteractiveMesh>

                <SpatialInteractiveMesh
                    geometry={curvedGeoms.hitLoop}
                    onSpatialClick={onToggleLoop}
                    onSpatialHoverChange={h => setCapsuleHover(h ? 'loop' : prev => (prev === 'loop' ? null : prev))}
                >
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                </SpatialInteractiveMesh>

                <SpatialInteractiveMesh
                    geometry={curvedGeoms.hitLyrics}
                    onSpatialClick={() => openCenterMenu('lyrics')}
                    onSpatialHoverChange={h => setCapsuleHover(h ? 'lyrics' : prev => (prev === 'lyrics' ? null : prev))}
                >
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                </SpatialInteractiveMesh>
            </group>

            {/* 3. 右侧 PanelHandle 圆形按钮（展开态沿弧排列于 s = +0.515m） */}
            <group
                ref={rightHandleGroupRef}
                position={[handleArcPos.x, 0, handleArcPos.z]}
                rotation={[0, handleArcPos.rotY, 0]}
                visible={true}
            >
                <mesh geometry={curvedGeoms.handleRim}>
                    <meshBasicMaterial color={rimColor} transparent opacity={rimOpacity} depthWrite={false} side={THREE.DoubleSide} />
                </mesh>
                <mesh>
                    <planeGeometry args={[HANDLE_VISUAL_SIZE, HANDLE_VISUAL_SIZE]} />
                    <meshBasicMaterial map={handleTex.texture} transparent toneMapped={false} />
                </mesh>
                <SpatialInteractiveMesh
                    position={[0, 0, 0.004]}
                    onSpatialClick={togglePanel}
                    onSpatialHoverChange={setHandleHovered}
                >
                    <planeGeometry args={[HANDLE_HIT_SIZE, HANDLE_HIT_SIZE]} />
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                </SpatialInteractiveMesh>
            </group>

            {/* 3b. 右侧常驻「重回视野中心 (⌖)」云晶圆钮（展开态 s = +0.658m，收起态沿弧滑至胶囊紧右侧 s = +0.228m） */}
            <group
                ref={recenterBtnGroupRef}
                position={[recenterArcPos.x, 0, recenterArcPos.z]}
                rotation={[0, recenterArcPos.rotY, 0]}
                visible={true}
            >
                <mesh geometry={curvedGeoms.handleRim}>
                    <meshBasicMaterial color={rimColor} transparent opacity={rimOpacity} depthWrite={false} side={THREE.DoubleSide} />
                </mesh>
                <mesh>
                    <planeGeometry args={[HANDLE_VISUAL_SIZE, HANDLE_VISUAL_SIZE]} />
                    <meshBasicMaterial map={recenterTex.texture} transparent toneMapped={false} />
                </mesh>
                <SpatialInteractiveMesh
                    position={[0, 0, 0.004]}
                    onSpatialClick={triggerRecenter}
                    onSpatialHoverChange={setRecenterHovered}
                >
                    <planeGeometry args={[HANDLE_HIT_SIZE, HANDLE_HIT_SIZE]} />
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                </SpatialInteractiveMesh>
            </group>

            {/* 4. 底部居中 ◎ 空间拖拽锚点 + 无缝连桥悬停保活区 + 注视浮出的 ⤢ / — 展开收起按钮 */}
            <group ref={orbAnchorGroupRef} position={[0, -0.118, 0.01]}>
                {/* ◎ 与 ⤢/— 共享隐形保活连桥（不抢准星焦点、不拦截点击，仅消除两钮间移视线的断层） */}
                {showToggleBtn && (
                    <SpatialInteractiveMesh
                        keepAliveOnly
                        excludeGazeMagnet
                        position={[TOGGLE_OFFSET_X * 0.5, 0, 0.001]}
                        onSpatialHoverChange={setBridgeHovered}
                    >
                        <planeGeometry args={[TOGGLE_OFFSET_X + ORB_HIT_SIZE + 0.024, ORB_HIT_SIZE + 0.020]} />
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>
                )}

                {/* ◎ 拖拽点（按住拖拽自由摆放控制栏；短按脉冲唤醒右侧 ⤢；双击一键归零回正） */}
                <mesh geometry={curvedGeoms.orbRim}>
                    <meshBasicMaterial color={rimColor} transparent opacity={rimOpacity} depthWrite={false} side={THREE.DoubleSide} />
                </mesh>
                <mesh>
                    <planeGeometry args={[ORB_VISUAL_SIZE, ORB_VISUAL_SIZE]} />
                    <meshBasicMaterial map={orbTex.texture} transparent toneMapped={false} />
                </mesh>
                <SpatialInteractiveMesh
                    position={[0, 0, 0.004]}
                    onSpatialRayDrag={handleOrbRayDrag}
                    onSpatialHoverChange={setOrbHovered}
                >
                    <planeGeometry args={[ORB_HIT_SIZE, ORB_HIT_SIZE]} />
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                </SpatialInteractiveMesh>

                {/* 右侧浮出的 ⤢（收起态）或 —（展开态） */}
                {showToggleBtn && (
                    <group ref={toggleBtnGroupRef} position={[TOGGLE_OFFSET_X, 0, 0.002]}>
                        <mesh geometry={curvedGeoms.orbRim}>
                            <meshBasicMaterial color={rimColor} transparent opacity={rimOpacity} depthWrite={false} side={THREE.DoubleSide} />
                        </mesh>
                        <mesh>
                            <planeGeometry args={[ORB_VISUAL_SIZE, ORB_VISUAL_SIZE]} />
                            <meshBasicMaterial map={toggleTex.texture} transparent toneMapped={false} />
                        </mesh>
                        <SpatialInteractiveMesh
                            position={[0, 0, 0.004]}
                            onSpatialClick={handleToggleBarExpand}
                            onSpatialHoverChange={setToggleHovered}
                        >
                            <planeGeometry args={[ORB_HIT_SIZE, ORB_HIT_SIZE]} />
                            <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                        </SpatialInteractiveMesh>
                    </group>
                )}
            </group>

            {/* 5. 展开的 3D 中部快捷与歌词菜单（点击歌名或歌词时间轴图标弹出） */}
            {isBarExpanded && centerMenuMode !== 'closed' && (
                <group ref={centerMenuGroupRef} position={[0, 0.375, 0.02]} rotation={[-0.06, 0, 0]}>
                    <mesh geometry={curvedGeoms.centerMenuRim}>
                        <meshBasicMaterial color={rimColor} transparent opacity={rimOpacity} depthWrite={false} side={THREE.DoubleSide} />
                    </mesh>
                    <mesh geometry={curvedGeoms.centerMenuCard}>
                        <meshBasicMaterial map={centerMenuTex.texture} transparent toneMapped={false} />
                    </mesh>

                    <SpatialInteractiveMesh
                        geometry={curvedGeoms.cmTabQuick}
                        onSpatialClick={() => setCenterMenuMode('quick')}
                        onSpatialHoverChange={h => setCenterMenuHover(h ? 'tab-quick' : prev => (prev === 'tab-quick' ? null : prev))}
                    >
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>

                    <SpatialInteractiveMesh
                        geometry={curvedGeoms.cmTabLyrics}
                        onSpatialClick={() => {
                            if (currentLineIndex >= 0) {
                                setLyricsPage(Math.floor(currentLineIndex / LYRICS_PAGE_SIZE));
                            }
                            setCenterMenuMode('lyrics');
                        }}
                        onSpatialHoverChange={h => setCenterMenuHover(h ? 'tab-lyrics' : prev => (prev === 'tab-lyrics' ? null : prev))}
                    >
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>

                    <SpatialInteractiveMesh
                        geometry={curvedGeoms.cmClose}
                        onSpatialClick={() => setCenterMenuMode('closed')}
                        onSpatialHoverChange={h => setCenterMenuHover(h ? 'close' : prev => (prev === 'close' ? null : prev))}
                    >
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>

                    {centerMenuMode === 'quick' ? (
                        <>
                            <SpatialInteractiveMesh
                                geometry={curvedGeoms.cmVolMute}
                                onSpatialClick={handleToggleMute}
                                onSpatialHoverChange={h => setCenterMenuHover(h ? 'vol-mute' : prev => (prev === 'vol-mute' ? null : prev))}
                            >
                                <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                            </SpatialInteractiveMesh>
                            <SpatialInteractiveMesh
                                geometry={curvedGeoms.cmVolSlider}
                                excludeGazeMagnet
                                onSpatialRayDrag={handleCenterMenuVolRayDrag}
                                onSpatialHoverChange={h => setCenterMenuHover(h ? 'vol-slider' : prev => (prev === 'vol-slider' ? null : prev))}
                            >
                                <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                            </SpatialInteractiveMesh>

                            {curvedGeoms.cmTiles.map((tileGeom, idx) => {
                                const hoverId = `tile-${idx}` as CenterMenuHoverId;
                                const handleTileClick = () => {
                                    if (idx === 0) onToggleLoop();
                                    else if (idx === 1) onPrevTrack();
                                    else if (idx === 2) onNextTrack();
                                    else if (idx === 3) {
                                        triggerRecenter();
                                        setCenterMenuMode('closed');
                                    } else if (idx === 4) {
                                        if (currentLineIndex >= 0) {
                                            setLyricsPage(Math.floor(currentLineIndex / LYRICS_PAGE_SIZE));
                                        }
                                        setCenterMenuMode('lyrics');
                                    } else if (idx === 5) {
                                        setCenterMenuMode('closed');
                                        setPanelOpenState(true);
                                    }
                                };
                                return (
                                    <SpatialInteractiveMesh
                                        key={`tile-${idx}`}
                                        geometry={tileGeom}
                                        onSpatialClick={handleTileClick}
                                        onSpatialHoverChange={h => setCenterMenuHover(h ? hoverId : prev => (prev === hoverId ? null : prev))}
                                    >
                                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                                    </SpatialInteractiveMesh>
                                );
                            })}
                        </>
                    ) : (
                        <>
                            {visibleLyrics.map((line, idx) => {
                                const hoverId: CenterMenuHoverId = `lyric-${idx}`;
                                return (
                                    <SpatialInteractiveMesh
                                        key={`${safeLyricsPage}-${idx}-${line.startTime}`}
                                        geometry={curvedGeoms.cmLyricRows[idx]}
                                        onSpatialClick={() => handleSeekToLyric(line.startTime)}
                                        onSpatialHoverChange={h => setCenterMenuHover(h ? hoverId : prev => (prev === hoverId ? null : prev))}
                                    >
                                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                                    </SpatialInteractiveMesh>
                                );
                            })}

                            <SpatialInteractiveMesh
                                geometry={curvedGeoms.cmLyricsPrev}
                                onSpatialClick={() => setLyricsPage(p => Math.max(0, p - 1))}
                                onSpatialHoverChange={h => setCenterMenuHover(h ? 'lyrics-prev' : prev => (prev === 'lyrics-prev' ? null : prev))}
                            >
                                <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                            </SpatialInteractiveMesh>
                            <SpatialInteractiveMesh
                                geometry={curvedGeoms.cmLyricsNow}
                                onSpatialClick={() => {
                                    if (currentLineIndex >= 0) {
                                        setLyricsPage(Math.floor(currentLineIndex / LYRICS_PAGE_SIZE));
                                    }
                                }}
                                onSpatialHoverChange={h => setCenterMenuHover(h ? 'lyrics-now' : prev => (prev === 'lyrics-now' ? null : prev))}
                            >
                                <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                            </SpatialInteractiveMesh>
                            <SpatialInteractiveMesh
                                geometry={curvedGeoms.cmLyricsNext}
                                onSpatialClick={() => setLyricsPage(p => Math.min(totalLyricsPages - 1, p + 1))}
                                onSpatialHoverChange={h => setCenterMenuHover(h ? 'lyrics-next' : prev => (prev === 'lyrics-next' ? null : prev))}
                            >
                                <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                            </SpatialInteractiveMesh>
                        </>
                    )}
                </group>
            )}

            {/* 6. 展开的右侧 Folia 外观与队列弧面面板 */}
            {isBarExpanded && panelOpen && (
                <group
                    ref={panelGroupRef}
                    position={[handleArcPos.x - 0.04, 0.508, handleArcPos.z + 0.03]}
                    rotation={[-0.04, handleArcPos.rotY, 0]}
                >
                    <mesh geometry={curvedGeoms.panelRim}>
                        <meshBasicMaterial color={rimColor} transparent opacity={rimOpacity} depthWrite={false} side={THREE.DoubleSide} />
                    </mesh>
                    <mesh geometry={curvedGeoms.panelCard}>
                        <meshBasicMaterial map={panelTex.texture} transparent toneMapped={false} />
                    </mesh>

                    <SpatialInteractiveMesh
                        geometry={curvedGeoms.hitStylePrev}
                        onSpatialClick={() => stepVisualizerMode(-1)}
                        onSpatialHoverChange={h => setPanelHover(h ? 'style-prev' : prev => (prev === 'style-prev' ? null : prev))}
                    >
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>
                    <SpatialInteractiveMesh
                        geometry={curvedGeoms.hitStyleNext}
                        onSpatialClick={() => stepVisualizerMode(1)}
                        onSpatialHoverChange={h => setPanelHover(h ? 'style-next' : prev => (prev === 'style-next' ? null : prev))}
                    >
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>

                    <SpatialInteractiveMesh
                        geometry={curvedGeoms.hitBgPrev}
                        onSpatialClick={() => stepBackgroundMode(-1)}
                        onSpatialHoverChange={h => setPanelHover(h ? 'bg-prev' : prev => (prev === 'bg-prev' ? null : prev))}
                    >
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>
                    <SpatialInteractiveMesh
                        geometry={curvedGeoms.hitBgNext}
                        onSpatialClick={() => stepBackgroundMode(1)}
                        onSpatialHoverChange={h => setPanelHover(h ? 'bg-next' : prev => (prev === 'bg-next' ? null : prev))}
                    >
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>

                    <SpatialInteractiveMesh
                        geometry={curvedGeoms.hitNextLineHint}
                        onSpatialClick={toggleNextLineHint}
                        onSpatialHoverChange={h => setPanelHover(h ? 'next-line-hint' : prev => (prev === 'next-line-hint' ? null : prev))}
                    >
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>

                    <SpatialInteractiveMesh
                        geometry={curvedGeoms.hitPanelRecenter}
                        onSpatialClick={triggerRecenter}
                        onSpatialHoverChange={h => setPanelHover(h ? 'recenter-view' : prev => (prev === 'recenter-view' ? null : prev))}
                    >
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>

                    <SpatialInteractiveMesh
                        geometry={curvedGeoms.hitVolumeMute}
                        onSpatialClick={handleToggleMute}
                        onSpatialHoverChange={h => setPanelHover(h ? 'volume-mute' : prev => (prev === 'volume-mute' ? null : prev))}
                    >
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>
                    <SpatialInteractiveMesh
                        geometry={curvedGeoms.hitVolumeSlider}
                        excludeGazeMagnet
                        onSpatialRayDrag={handlePanelVolRayDrag}
                        onSpatialHoverChange={h => setPanelHover(h ? 'volume-slider' : prev => (prev === 'volume-slider' ? null : prev))}
                    >
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                    </SpatialInteractiveMesh>

                    {totalQueuePages > 1 && (
                        <>
                            <SpatialInteractiveMesh
                                geometry={curvedGeoms.hitQueuePrev}
                                onSpatialClick={() => setQueuePage(p => Math.max(0, p - 1))}
                                onSpatialHoverChange={h => setPanelHover(h ? 'queue-prev' : prev => (prev === 'queue-prev' ? null : prev))}
                            >
                                <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                            </SpatialInteractiveMesh>
                            <SpatialInteractiveMesh
                                geometry={curvedGeoms.hitQueueNext}
                                onSpatialClick={() => setQueuePage(p => Math.min(totalQueuePages - 1, p + 1))}
                                onSpatialHoverChange={h => setPanelHover(h ? 'queue-next' : prev => (prev === 'queue-next' ? null : prev))}
                            >
                                <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                            </SpatialInteractiveMesh>
                        </>
                    )}

                    {visibleTracks.map((song, idx) => {
                        const hoverKey: PanelHoverId = `track-${idx}`;
                        return (
                            <SpatialInteractiveMesh
                                key={song.id}
                                geometry={curvedGeoms.hitTrackRows[idx]}
                                onSpatialClick={() => onSelectSong(song)}
                                onSpatialHoverChange={h => setPanelHover(h ? hoverKey : prev => (prev === hoverKey ? null : prev))}
                            >
                                <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                            </SpatialInteractiveMesh>
                        );
                    })}
                </group>
            )}
        </group>
    );
};