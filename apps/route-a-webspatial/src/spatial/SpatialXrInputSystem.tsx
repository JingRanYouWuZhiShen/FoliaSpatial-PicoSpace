import React, { createContext, useContext, useEffect, useMemo, useRef } from 'react';
import { type ThreeElements, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { isXrHeadsetBrowser } from './picoBrowserDetect';

// src/spatial/SpatialXrInputSystem.tsx
// PICO Space Pro (PICO OS 6 · Cloud Crystal) 官方多模态空间交互引擎：
// 1. 眼手协同（Look & Pinch）：
//    - 针对 W3C `transient-pointer` / `gaze` 在 `selectstart`（捏合起始瞬间）锁定眼动注视目标与触觉按压态，
//      彻底解决松开手指 (`select`) 时视线微移或瞬态射线销毁导致 VR/MR 等按钮点击丢失的问题；
//    - 1.5° 眼动微磁吸容差，非注视交互区时自动隐藏准星，保持歌词舞台零干扰纯净视野；
// 2. 自然手势（Bare Hand Tracking）：
//    - 彻底移除闲置手腕射线抢占眼动焦点的问题，不从裸手发射突兀激光线；
//    - 新增近场食指直触（Direct Finger Poke < 22mm 触发点击与滑动，140mm 内浮现云晶感应涟漪光环）与远场双指捏合兜底；
// 3. 双 6DoF 空间手柄（PICO Space Pro Controllers）：
//    - 云晶渐变体积光束（两端柔化消隐，告别 1px 锯齿细线）+ 双层高光准星 + WebXR 线性马达微振反馈；
//    - 扳机键点击/拖拽、侧握键（Grip）任意位置抓移播控栏、A/X 键播放暂停、B/Y 键返回/开关面板、摇杆按下重置视角、摇杆方向快进/调音/翻页；
// 4. 桌面与 2D 浏览器 3D 预览：所有交互热区拦截 `pointerdown` 冒泡，杜绝 `OrbitControls` 抢占按钮点击。

export interface SpatialHitInfo {
    point: THREE.Vector3;
    uv?: THREE.Vector2;
    object: THREE.Object3D;
}

export interface SpatialTargetCallbacks {
    onClick?: (hit?: SpatialHitInfo) => void;
    onDrag?: (hit: SpatialHitInfo) => void;
    onRayDrag?: (rayOriginWorld: THREE.Vector3, rayDirWorld: THREE.Vector3, phase: 'start' | 'move' | 'end' | 'cancel') => void;
    onHoverChange?: (hovered: boolean) => void;
    onPressChange?: (pressed: boolean) => void;
}

interface TargetRegistrationOptions {
    excludeGazeMagnet?: boolean;
    keepAliveOnly?: boolean;
}

interface RegisteredTarget {
    id: string;
    object: THREE.Object3D;
    callbacks: SpatialTargetCallbacks;
    excludeGazeMagnet: boolean;
    keepAliveOnly: boolean;
}

interface SpatialInputRegistry {
    register: (
        id: string,
        object: THREE.Object3D,
        callbacks: SpatialTargetCallbacks,
        options?: TargetRegistrationOptions,
    ) => void;
    unregister: (id: string) => void;
    setPointerDragging: (dragging: boolean) => void;
}

const SpatialInputContext = createContext<SpatialInputRegistry | null>(null);

let targetSeq = 0;
const CLICK_SLOP_PX = 14;
const XR_BROWSER_CLICK_SLOP_PX = 36;

const resolvePointerSlopPx = (pointerType?: string): number => (
    pointerType === 'touch' || isXrHeadsetBrowser() ? XR_BROWSER_CLICK_SLOP_PX : CLICK_SLOP_PX
);

type SpatialInteractiveMeshProps = ThreeElements['mesh'] & {
    onSpatialClick?: (hit?: SpatialHitInfo) => void;
    onSpatialDrag?: (hit: SpatialHitInfo) => void;
    onSpatialRayDrag?: (rayOriginWorld: THREE.Vector3, rayDirWorld: THREE.Vector3, phase: 'start' | 'move' | 'end' | 'cancel') => void;
    onSpatialHoverChange?: (hovered: boolean) => void;
    onSpatialPressChange?: (pressed: boolean) => void;
    /** 连续滑块等控件显式排除眼动磁吸，防止注视相邻按钮时误吸至进度条/音量条 */
    excludeGazeMagnet?: boolean;
    /** 仅用于悬停保活的隐形连桥热区：不抢占准星焦点、不参与磁吸、不拦截点击 */
    keepAliveOnly?: boolean;
    children?: React.ReactNode;
};

/**
 * 空间可交互 Mesh：
 * - 桌面 / 2D 预览模式下拦截 pointerdown 防止 OrbitControls 抢走点击，支持完整 hover / press / click / drag；
 * - WebXR 模式下自动接入 PICO Space Pro 眼动注视+捏合、近场食指直触及双 6DoF 手柄射线。
 */
export const SpatialInteractiveMesh: React.FC<SpatialInteractiveMeshProps> = ({
    onSpatialClick,
    onSpatialDrag,
    onSpatialRayDrag,
    onSpatialHoverChange,
    onSpatialPressChange,
    excludeGazeMagnet = false,
    keepAliveOnly = false,
    children,
    ...meshProps
}) => {
    const registry = useContext(SpatialInputContext);
    const meshRef = useRef<THREE.Mesh>(null);
    const idRef = useRef<string>(`spatial-target-${++targetSeq}`);
    const activePointerIdRef = useRef<number | null>(null);
    const draggingPointerIdRef = useRef<number | null>(null);
    const dragStartDirRef = useRef<THREE.Vector3 | null>(null);
    const pointerDownHitRef = useRef<SpatialHitInfo | null>(null);
    const movedAsDragRef = useRef(false);
    const pointerDownXYRef = useRef<{ x: number; y: number } | null>(null);
    const lastRayOriginRef = useRef(new THREE.Vector3());
    const lastRayDirRef = useRef(new THREE.Vector3(0, 0, -1));
    const windowCleanupRef = useRef<(() => void) | null>(null);
    const suppressNativeClickUntilRef = useRef(0);

    const callbacksRef = useRef<SpatialTargetCallbacks>({
        onClick: onSpatialClick,
        onDrag: onSpatialDrag,
        onRayDrag: onSpatialRayDrag,
        onHoverChange: onSpatialHoverChange,
        onPressChange: onSpatialPressChange,
    });
    callbacksRef.current.onClick = onSpatialClick;
    callbacksRef.current.onDrag = onSpatialDrag;
    callbacksRef.current.onRayDrag = onSpatialRayDrag;
    callbacksRef.current.onHoverChange = onSpatialHoverChange;
    callbacksRef.current.onPressChange = onSpatialPressChange;

    const hasClick = Boolean(onSpatialClick);
    const hasDrag = Boolean(onSpatialDrag);
    const hasRayDrag = Boolean(onSpatialRayDrag);
    const hasHover = Boolean(onSpatialHoverChange);
    const hasPress = Boolean(onSpatialPressChange);

    useEffect(() => () => {
        windowCleanupRef.current?.();
        windowCleanupRef.current = null;
    }, []);

    useEffect(() => {
        const mesh = meshRef.current;
        if (!registry || !mesh) return undefined;
        const id = idRef.current;
        // 仅当对应交互回调实际传入时才注册函数引用，防止普通点击按钮因 onDrag/onRayDrag 恒为非空包装函数而被误判为拖拽控件吞掉点击
        registry.register(
            id,
            mesh,
            {
                onClick: hasClick ? (hit) => callbacksRef.current.onClick?.(hit) : undefined,
                onDrag: hasDrag ? (hit) => callbacksRef.current.onDrag?.(hit) : undefined,
                onRayDrag: hasRayDrag ? (o, d, phase) => callbacksRef.current.onRayDrag?.(o, d, phase) : undefined,
                onHoverChange: hasHover ? (hovered) => callbacksRef.current.onHoverChange?.(hovered) : undefined,
                onPressChange: hasPress ? (pressed) => callbacksRef.current.onPressChange?.(pressed) : undefined,
            },
            { excludeGazeMagnet, keepAliveOnly },
        );
        return () => {
            registry.unregister(id);
        };
    }, [registry, hasClick, hasDrag, hasRayDrag, hasHover, hasPress, excludeGazeMagnet, keepAliveOnly]);

    return (
        <mesh
            ref={meshRef}
            onPointerOver={(e) => {
                if (!keepAliveOnly) {
                    e.stopPropagation();
                }
                onSpatialHoverChange?.(true);
            }}
            onPointerOut={(e) => {
                if (!keepAliveOnly) {
                    e.stopPropagation();
                }
                // PICO 浏览器悬停时派发 pointerType="mouse"，扣扳机/捏合瞬间切换为 pointerType="touch" 并先补发 mouse 的 pointerout；
                // 按压尚未释放期间绝不可在此清空 activePointerIdRef，否则随后的 pointerup 会因 pointerId 失配直接丢弃点击！
                if (draggingPointerIdRef.current === null && activePointerIdRef.current === null) {
                    onSpatialHoverChange?.(false);
                }
            }}
            onPointerDown={(e) => {
                if (keepAliveOnly) return;
                const isDraggable = Boolean(onSpatialDrag || onSpatialRayDrag);
                const isClickable = Boolean(onSpatialClick);
                if (!isDraggable && !isClickable) return;
                e.stopPropagation();

                windowCleanupRef.current?.();
                activePointerIdRef.current = e.pointerId;
                dragStartDirRef.current = e.ray.direction.clone();
                lastRayOriginRef.current.copy(e.ray.origin);
                lastRayDirRef.current.copy(e.ray.direction);
                pointerDownXYRef.current = { x: e.nativeEvent.clientX, y: e.nativeEvent.clientY };
                movedAsDragRef.current = false;
                pointerDownHitRef.current = {
                    point: e.point.clone(),
                    uv: e.uv ? e.uv.clone() : undefined,
                    object: e.object,
                };
                onSpatialPressChange?.(true);

                // 锁定当前指针并同步冻结 OrbitControls，防止点击瞬间相机旋转或射线滑出网格边缘导致 pointerup 脱靶
                registry?.setPointerDragging(true);
                try {
                    (e.nativeEvent.target as Element | null)?.setPointerCapture?.(e.pointerId);
                } catch {
                    // Ignore capture errors on synthetic pointer events
                }

                if (isDraggable) {
                    draggingPointerIdRef.current = e.pointerId;
                    if (pointerDownHitRef.current) {
                        onSpatialDrag?.(pointerDownHitRef.current);
                    }
                    onSpatialRayDrag?.(e.ray.origin.clone(), e.ray.direction.clone(), 'start');
                }

                const capturedId = e.pointerId;
                const finishFromWindow = (ev: PointerEvent, cancelled: boolean) => {
                    if (ev.pointerId !== capturedId || activePointerIdRef.current !== capturedId) return;
                    windowCleanupRef.current?.();
                    windowCleanupRef.current = null;

                    const wasDragging = draggingPointerIdRef.current === capturedId;
                    const downXY = pointerDownXYRef.current;
                    const slop = resolvePointerSlopPx(ev.pointerType);
                    const distPx = downXY ? Math.hypot(ev.clientX - downXY.x, ev.clientY - downXY.y) : 0;
                    const moved = movedAsDragRef.current || distPx > slop;
                    const savedHit = pointerDownHitRef.current;

                    activePointerIdRef.current = null;
                    draggingPointerIdRef.current = null;
                    dragStartDirRef.current = null;
                    pointerDownHitRef.current = null;
                    pointerDownXYRef.current = null;
                    movedAsDragRef.current = false;

                    callbacksRef.current.onPressChange?.(false);
                    callbacksRef.current.onHoverChange?.(false);
                    registry?.setPointerDragging(false);

                    if (wasDragging) {
                        callbacksRef.current.onRayDrag?.(
                            lastRayOriginRef.current.clone(),
                            lastRayDirRef.current.clone(),
                            cancelled ? 'cancel' : 'end',
                        );
                    }
                    if (!cancelled && !moved && callbacksRef.current.onClick) {
                        suppressNativeClickUntilRef.current = performance.now() + 340;
                        callbacksRef.current.onClick(savedHit ?? {
                            point: new THREE.Vector3(),
                            object: meshRef.current!,
                        });
                    } else if (moved) {
                        suppressNativeClickUntilRef.current = performance.now() + 340;
                    }
                };

                const onWinUp = (ev: PointerEvent) => finishFromWindow(ev, false);
                const onWinCancel = (ev: PointerEvent) => finishFromWindow(ev, true);
                window.addEventListener('pointerup', onWinUp, true);
                window.addEventListener('pointercancel', onWinCancel, true);
                windowCleanupRef.current = () => {
                    window.removeEventListener('pointerup', onWinUp, true);
                    window.removeEventListener('pointercancel', onWinCancel, true);
                };
            }}
            onPointerMove={(e) => {
                if (activePointerIdRef.current !== e.pointerId) return;
                lastRayOriginRef.current.copy(e.ray.origin);
                lastRayDirRef.current.copy(e.ray.direction);
                const downXY = pointerDownXYRef.current;
                const slop = resolvePointerSlopPx(e.nativeEvent.pointerType);
                if (downXY && Math.hypot(e.nativeEvent.clientX - downXY.x, e.nativeEvent.clientY - downXY.y) > slop) {
                    movedAsDragRef.current = true;
                }
                if ((!onSpatialDrag && !onSpatialRayDrag) || draggingPointerIdRef.current !== e.pointerId) return;
                e.stopPropagation();
                onSpatialDrag?.({
                    point: e.point.clone(),
                    uv: e.uv ? e.uv.clone() : undefined,
                    object: e.object,
                });
                onSpatialRayDrag?.(e.ray.origin.clone(), e.ray.direction.clone(), 'move');
            }}
            onPointerUp={(e) => {
                if (activePointerIdRef.current !== e.pointerId) return;
                e.stopPropagation();
                windowCleanupRef.current?.();
                windowCleanupRef.current = null;

                const wasDragging = draggingPointerIdRef.current === e.pointerId;
                const downXY = pointerDownXYRef.current;
                const slop = resolvePointerSlopPx(e.nativeEvent.pointerType);
                const moved = movedAsDragRef.current || Boolean(
                    downXY && Math.hypot(e.nativeEvent.clientX - downXY.x, e.nativeEvent.clientY - downXY.y) > slop,
                );
                const savedHit = pointerDownHitRef.current;

                activePointerIdRef.current = null;
                draggingPointerIdRef.current = null;
                dragStartDirRef.current = null;
                pointerDownHitRef.current = null;
                pointerDownXYRef.current = null;
                movedAsDragRef.current = false;

                onSpatialPressChange?.(false);
                registry?.setPointerDragging(false);
                try {
                    (e.nativeEvent.target as Element | null)?.releasePointerCapture?.(e.pointerId);
                } catch {
                    // Ignore release capture errors
                }

                if (wasDragging) {
                    onSpatialRayDrag?.(e.ray.origin.clone(), e.ray.direction.clone(), 'end');
                }

                // 若未发生拖拽位移且存在点击回调，立即在 pointerup 触发并抑制紧随其后的合成 onClick，确保 VR 浏览器/触屏一触即应
                if (!moved && onSpatialClick) {
                    suppressNativeClickUntilRef.current = performance.now() + 340;
                    onSpatialClick({
                        point: e.point ? e.point.clone() : (savedHit?.point ?? new THREE.Vector3()),
                        uv: e.uv ? e.uv.clone() : savedHit?.uv,
                        object: e.object ?? savedHit?.object ?? meshRef.current!,
                    });
                } else if (moved) {
                    suppressNativeClickUntilRef.current = performance.now() + 340;
                }
            }}
            onPointerCancel={(e) => {
                if (activePointerIdRef.current !== e.pointerId) return;
                windowCleanupRef.current?.();
                windowCleanupRef.current = null;

                const wasDragging = draggingPointerIdRef.current === e.pointerId;
                activePointerIdRef.current = null;
                draggingPointerIdRef.current = null;
                dragStartDirRef.current = null;
                pointerDownHitRef.current = null;
                pointerDownXYRef.current = null;
                movedAsDragRef.current = false;
                onSpatialPressChange?.(false);
                registry?.setPointerDragging(false);
                if (wasDragging) {
                    onSpatialRayDrag?.(e.ray.origin.clone(), e.ray.direction.clone(), 'cancel');
                }
            }}
            onClick={(e) => {
                if (keepAliveOnly) return;
                e.stopPropagation();
                if (performance.now() < suppressNativeClickUntilRef.current) {
                    return;
                }
                onSpatialClick?.({
                    point: e.point.clone(),
                    uv: e.uv ? e.uv.clone() : undefined,
                    object: e.object,
                });
            }}
            {...meshProps}
        >
            {children}
        </mesh>
    );
};

export interface SpatialXrInputProviderProps {
    accentColor: string;
    onInteractionStateChange?: (active: boolean) => void;
    onDragActiveChange?: (dragging: boolean) => void;
    onThumbstickStepX?: (dir: -1 | 1) => void;
    onThumbstickStepY?: (dir: -1 | 1) => void;
    onPrimaryButtonPress?: () => void;
    onSecondaryButtonPress?: () => void;
    onRecenterPress?: () => void;
    onGripRayDrag?: (rayOriginWorld: THREE.Vector3, rayDirWorld: THREE.Vector3, phase: 'start' | 'move' | 'end' | 'cancel') => void;
    children: React.ReactNode;
}

const BEAM_VERTEX_SHADER = /* glsl */ `
varying float vT;
void main() {
    // CylinderGeometry 默认 Y 范围 [-0.5, 0.5] -> 归一化为沿射线 [0.0(手柄端), 1.0(命中端)]
    vT = clamp(position.y + 0.5, 0.0, 1.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const BEAM_FRAGMENT_SHADER = /* glsl */ `
precision mediump float;
varying float vT;
uniform vec3 uColor;
uniform float uOpacity;
uniform float uHitWeight;

void main() {
    // PICO OS 6 Cloud Crystal 渐变光束：近手柄口 0..8% 平滑渐显，中段晶莹透亮，未命中时远端自然消散，命中时聚焦亮斑
    float fadeIn = smoothstep(0.0, 0.10, vT);
    float fadeOutMiss = 1.0 - smoothstep(0.32, 1.0, vT);
    float fadeOutHit = mix(0.62, 1.0, smoothstep(0.55, 0.98, vT)) * (1.0 - smoothstep(0.985, 1.0, vT));
    float profile = fadeIn * mix(fadeOutMiss, fadeOutHit, uHitWeight);
    vec3 beamCol = mix(vec3(0.95, 0.98, 1.0), uColor, 0.35 + 0.40 * vT * uHitWeight);
    gl_FragColor = vec4(beamCol, profile * uOpacity);
}
`;

const _rayOrigin = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _rayQuat = new THREE.Quaternion();
const _gazeOrigin = new THREE.Vector3();
const _gazeDir = new THREE.Vector3();
const _gazeQuat = new THREE.Quaternion();
const _gripOrigin = new THREE.Vector3();
const _gripDir = new THREE.Vector3();
const _gripQuat = new THREE.Quaternion();
const _reticleLook = new THREE.Vector3();
const _indexPos = new THREE.Vector3();
const _thumbPos = new THREE.Vector3();
const _pokeDir = new THREE.Vector3();
const _pokeOrigin = new THREE.Vector3();
const _box = new THREE.Box3();
const _boxCenter = new THREE.Vector3();
const _boxSize = new THREE.Vector3();
const _raySample = new THREE.Vector3();
const _spinePt = new THREE.Vector3();
const _bestMagnetPt = new THREE.Vector3();
const _centerUv = new THREE.Vector2(0.5, 0.5);
const _toCenter = new THREE.Vector3();
const _beamMid = new THREE.Vector3();
const _upVec = new THREE.Vector3(0, 1, 0);
const _beamQuat = new THREE.Quaternion();
const _rawStartSourceDir = new THREE.Vector3(0, 0, -1);
const _handPinchMid = new THREE.Vector3();
const _handDelta = new THREE.Vector3();
const _dragDeltaQuat = new THREE.Quaternion();
const HAND_DRAG_VIRTUAL_ARM_M = 0.48;

const PINCH_ENGAGE_MIN_M = 0.024;    // 24mm 骨节中心最小捏合触发距（兼容指腹自然轻捏 19~23mm 中心距）
const PINCH_SURFACE_GAP_ENGAGE_M = 0.0075; // 基于 XRJointPose 指尖半径之和的表面贴合余量
const PINCH_HYSTERESIS_M = 0.012;    // 12mm 松开滞回余量（~36-38mm 解锁）
const POKE_BACKOFF_M = 0.12;
const POKE_NEAR_EXCLUSION_M = 0.036; // 3.6cm 近场直触互斥圈：防直触双击同时消除近距离伸手捏合死区
const POKE_HALO_M = 0.085;           // 8.5cm 内渐显近场感应光晕
const POKE_DIRECT_ZONE_M = 0.035;    // < 3.5cm 浮现高对比云晶触控双层涟漪光环
const POKE_ENGAGE_M = 0.024;         // 24mm 正向穿入触发直触
const POKE_RELEASE_M = 0.042;        // 42mm 退离滞回解锁，彻底杜绝慢速抽手回穿二次翻转

// 眼动追踪双阈值粘性滞回锁 + 340ms 捏合准备期回溯窗口
const GAZE_ENGAGE_RAD = 0.028;       // 1.60° 新目标捕获磁吸角
const GAZE_RETAIN_RAD = 0.038;       // 2.18° 当前已悬停目标保持角
const PRE_PINCH_BUFFER_MS = 340;
const CONTROLLER_HOVER_GRACE_MS = 260;
const CONTROLLER_DORMANT_TIMEOUT_MS = 1400;
const JOINT_PINCH_LOST_GRACE_MS = 180;

// 6DoF 手柄扳机初段防下沉阻尼参数
const TRIGGER_DAMP_START = 0.12;
const TRIGGER_DAMP_END = 0.55;
const TRIGGER_DAMP_RELEASE = 0.08;
const TRIGGER_DAMP_FACTOR = 0.18;
const TRIGGER_UNFREEZE_DRAG_RAD = 0.0262; // ~1.5°

const THUMBSTICK_THRESHOLD = 0.55;
const THUMBSTICK_NEUTRAL = 0.24;
const THUMBSTICK_REPEAT_MS = 220;

interface ControllerFilterState {
    initialized: boolean;
    origin: THREE.Vector3;
    dir: THREE.Vector3;
    anchorDir: THREE.Vector3;
    dampingActive: boolean;
    unfreezeForDrag: boolean;
}

interface HandPokeTrackState {
    prevSignedDist: number;
    prevTimeMs: number;
    nearFieldAtMs: number;
    lastSeenMs: number;
    lastIndexPos: THREE.Vector3;
    lastOrigin: THREE.Vector3;
    lastDir: THREE.Vector3;
}

interface GazeBufferSample {
    timeMs: number;
    id: string;
    hitInfo: SpatialHitInfo;
}

const isObjectTreeVisible = (obj: THREE.Object3D): boolean => {
    let cur: THREE.Object3D | null = obj;
    while (cur) {
        if (!cur.visible) return false;
        cur = cur.parent;
    }
    return true;
};

const HAND_OR_GAZE_PROFILE_RE = /hand|pinch|transient|gaze|eye/i;

const isPhysicalController = (source: XRInputSource): boolean => {
    if (source.targetRayMode !== 'tracked-pointer' || Boolean(source.hand)) return false;
    if (source.profiles?.some(profile => HAND_OR_GAZE_PROFILE_RE.test(profile))) return false;
    return true;
};

const isBareHand = (source: XRInputSource): boolean => Boolean(source.hand);

const pulseControllerHaptics = (source: XRInputSource | null | undefined, intensity: number, durationMs: number): void => {
    if (!source || !isPhysicalController(source)) return;
    const gp = source.gamepad as (Gamepad & {
        hapticActuators?: Array<{ pulse?: (value: number, duration: number) => Promise<boolean> | void }>;
        vibrationActuator?: {
            playEffect?: (type: string, params: { duration: number; strongMagnitude: number; weakMagnitude: number }) => Promise<unknown> | void;
        };
    }) | null;
    if (!gp) return;
    try {
        const actuator = gp.hapticActuators?.[0];
        if (actuator && typeof actuator.pulse === 'function') {
            void actuator.pulse(intensity, durationMs);
            return;
        }
        if (gp.vibrationActuator && typeof gp.vibrationActuator.playEffect === 'function') {
            void gp.vibrationActuator.playEffect('dual-rumble', {
                duration: durationMs,
                strongMagnitude: intensity * 0.6,
                weakMagnitude: intensity,
            });
        }
    } catch {
        // Ignore unsupported haptic APIs
    }
};

interface RayHitResult {
    id: string;
    hitInfo: SpatialHitInfo;
}

export const SpatialXrInputProvider: React.FC<SpatialXrInputProviderProps> = ({
    accentColor,
    onInteractionStateChange,
    onDragActiveChange,
    onThumbstickStepX,
    onThumbstickStepY,
    onPrimaryButtonPress,
    onSecondaryButtonPress,
    onRecenterPress,
    onGripRayDrag,
    children,
}) => {
    const { gl, camera } = useThree();
    const targetsRef = useRef<Map<string, RegisteredTarget>>(new Map());
    const hoveredIdRef = useRef<string | null>(null);
    const lastHoveredHitRef = useRef<SpatialHitInfo | undefined>(undefined);
    const keepAliveHoverSetRef = useRef<Set<string>>(new Set());
    const gazeBufferRef = useRef<GazeBufferSample[]>([]);
    const raycasterRef = useRef(new THREE.Raycaster());

    // 云晶双层准星（外折射环 + 内晶核圆点）与近场直触感应涟漪环
    const reticleGroupRef = useRef<THREE.Group>(null);
    const reticleOuterMatRef = useRef<THREE.MeshBasicMaterial>(null);
    const reticleInnerMatRef = useRef<THREE.MeshBasicMaterial>(null);
    const pokeHaloGroupRef = useRef<THREE.Group>(null);
    const pokeHaloMatRef = useRef<THREE.MeshBasicMaterial>(null);
    const pokeHaloInnerMatRef = useRef<THREE.MeshBasicMaterial>(null);
    const controllerTipRef = useRef<THREE.Mesh>(null);

    const activeControllerHandRef = useRef<XRHandedness>('right');
    const lastActiveControllerRef = useRef<XRInputSource | null>(null);
    const prevControllerDirRef = useRef<Map<XRHandedness, THREE.Vector3>>(new Map());
    const controllerFilterRef = useRef<Map<XRHandedness, ControllerFilterState>>(new Map());
    const handPokeStateRef = useRef<Map<XRHandedness, HandPokeTrackState>>(new Map());

    // selectstart 意图锁（关键：修复眼追+捏合在松手瞬间脱靶导致按钮无效）
    const activeSelectSourceRef = useRef<XRInputSource | null>(null);
    const activeSelectStartedAtMsRef = useRef(0);
    const dragUseGazeFallbackRef = useRef(false);
    const dragBaseRayDirRef = useRef(new THREE.Vector3(0, 0, -1));
    const dragStartSourceDirRef = useRef(new THREE.Vector3(0, 0, -1));
    const dragHasStartSourceDirRef = useRef(false);
    const dragStartHandPosRef = useRef(new THREE.Vector3());
    const dragHasStartHandPosRef = useRef(false);
    const dragHandednessRef = useRef<XRHandedness | null>(null);
    const lastDragOriginRef = useRef(new THREE.Vector3());
    const lastDragDirRef = useRef(new THREE.Vector3(0, 0, -1));
    const pressedTargetIdRef = useRef<string | null>(null);
    const pressedHitInfoRef = useRef<SpatialHitInfo | undefined>(undefined);
    const pressedAtMsRef = useRef(0);
    const selectStartRayDirRef = useRef(new THREE.Vector3());
    const draggingTargetIdRef = useRef<string | null>(null);

    // 裸手关节捏合 & 近场食指直触状态
    const jointPinchingHandRef = useRef<XRHandedness | null>(null);
    const jointPinchLastSeenMsRef = useRef(0);
    const jointPinchEngageDistRef = useRef(PINCH_ENGAGE_MIN_M);
    const jointDraggingTargetIdRef = useRef<string | null>(null);
    const pokeActiveHandRef = useRef<XRHandedness | null>(null);
    const pokeTargetIdRef = useRef<string | null>(null);
    const pokeDraggingRef = useRef(false);
    const lastPokeAtRef = useRef(0);
    const lastNativeSelectAtRef = useRef(0);
    // 仅记录非物理手柄（眼手 transient-pointer / 裸手）的最近一次原生 select 时间：
    // 防止用户先扣过一次手柄扳机后放下手柄改用裸手捏合时，关节捏合兜底被永久锁死！
    const lastNativeHandSelectAtRef = useRef(0);
    const jointPinchStartedAtRef = useRef(0);
    const jointPendingClickIdRef = useRef<string | null>(null);

    // 实时 XR 头部注视姿态缓存与手柄悬停/扳机边沿兜底状态
    const lastHeadOriginRef = useRef(new THREE.Vector3(0, 1.55, 0));
    const lastHeadDirRef = useRef(new THREE.Vector3(0, 0, -1));
    const lastHeadPoseAtMsRef = useRef(0);
    const lastControllerHoverRef = useRef<{ hand: XRHandedness; timeMs: number; hit: RayHitResult } | null>(null);
    const lastControllerActiveAtMsRef = useRef(0);
    const prevTriggerPressedMapRef = useRef<Map<XRHandedness, boolean>>(new Map());
    const gpTriggerLockedTargetRef = useRef<{ hand: XRHandedness; id: string; hitInfo: SpatialHitInfo; startMs: number; startDir: THREE.Vector3; isDrag: boolean } | null>(null);
    const recentSelectEndPressRef = useRef<{ id: string; hitInfo?: SpatialHitInfo; pressedAtMs: number; endedAtMs: number; wasDragging: boolean } | null>(null);
    const syncSessionListenerRef = useRef<(() => void) | null>(null);

    // 手柄按键边沿检测状态
    const lastStickXAtRef = useRef(0);
    const lastStickYAtRef = useRef(0);
    const prevPrimaryPressedRef = useRef(false);
    const prevSecondaryPressedRef = useRef(false);
    const prevRecenterPressedRef = useRef(false);
    const gripDraggingHandRef = useRef<XRHandedness | null>(null);
    const lastInteractionActiveRef = useRef(false);
    const reticleScaleCurrentRef = useRef(1);

    const callbacksRef = useRef({
        onInteractionStateChange,
        onDragActiveChange,
        onThumbstickStepX,
        onThumbstickStepY,
        onPrimaryButtonPress,
        onSecondaryButtonPress,
        onRecenterPress,
        onGripRayDrag,
    });
    callbacksRef.current = {
        onInteractionStateChange,
        onDragActiveChange,
        onThumbstickStepX,
        onThumbstickStepY,
        onPrimaryButtonPress,
        onSecondaryButtonPress,
        onRecenterPress,
        onGripRayDrag,
    };

    // PICO OS 6 Cloud Crystal 体积渐变射线材质与网格
    const beamObj = useMemo(() => {
        const geom = new THREE.CylinderGeometry(0.0013, 0.0026, 1, 10, 16, true);
        const uniforms = {
            uColor: { value: new THREE.Color(accentColor) },
            uOpacity: { value: 0.72 },
            uHitWeight: { value: 0 },
        };
        const mat = new THREE.ShaderMaterial({
            vertexShader: BEAM_VERTEX_SHADER,
            fragmentShader: BEAM_FRAGMENT_SHADER,
            uniforms,
            transparent: true,
            depthTest: false,
            depthWrite: false,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
            toneMapped: false,
        });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.visible = false;
        mesh.frustumCulled = false;
        mesh.renderOrder = 995;
        return { mesh, geom, mat, uniforms };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => () => {
        beamObj.geom.dispose();
        beamObj.mat.dispose();
    }, [beamObj]);

    const setPressedTarget = (nextId: string | null, hit?: SpatialHitInfo) => {
        if (pressedTargetIdRef.current && pressedTargetIdRef.current !== nextId) {
            targetsRef.current.get(pressedTargetIdRef.current)?.callbacks.onPressChange?.(false);
        }
        pressedTargetIdRef.current = nextId;
        pressedHitInfoRef.current = hit;
        if (nextId) {
            pressedAtMsRef.current = performance.now();
            targetsRef.current.get(nextId)?.callbacks.onPressChange?.(true);
        }
    };

    const visibleObjectsScratchRef = useRef<THREE.Object3D[]>([]);
    const keepAliveObjectsScratchRef = useRef<THREE.Object3D[]>([]);

    const collectVisibleObjects = (): THREE.Object3D[] => {
        const objects = visibleObjectsScratchRef.current;
        objects.length = 0;
        targetsRef.current.forEach(entry => {
            if (!entry.keepAliveOnly && isObjectTreeVisible(entry.object)) {
                objects.push(entry.object);
            }
        });
        return objects;
    };

    const collectKeepAliveObjects = (): THREE.Object3D[] => {
        const objects = keepAliveObjectsScratchRef.current;
        objects.length = 0;
        targetsRef.current.forEach(entry => {
            if (entry.keepAliveOnly && isObjectTreeVisible(entry.object)) {
                objects.push(entry.object);
            }
        });
        return objects;
    };

    const computeFastObjectWorldBox = (object: THREE.Object3D, outBox: THREE.Box3): boolean => {
        const mesh = object as THREE.Mesh;
        if (mesh.isMesh && mesh.geometry) {
            if (!mesh.geometry.boundingBox) {
                mesh.geometry.computeBoundingBox();
            }
            if (mesh.geometry.boundingBox && !mesh.geometry.boundingBox.isEmpty()) {
                outBox.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
                return true;
            }
        }
        outBox.setFromObject(object);
        return !outBox.isEmpty();
    };

    const isEligibleForGazeMagnet = (entry: RegisteredTarget): boolean => {
        if (entry.keepAliveOnly || entry.excludeGazeMagnet) return false;
        // 彻底排除连续滑块参与眼动磁吸（即便滑块同时注册了 onClick 也绝不磁吸，杜绝看歌名误跳进度）
        if (entry.callbacks.onDrag) return false;
        if (!entry.callbacks.onClick && !entry.callbacks.onRayDrag) return false;
        return isObjectTreeVisible(entry.object);
    };

    const computeMedialSpineAngle = (
        origin: THREE.Vector3,
        dir: THREE.Vector3,
        object: THREE.Object3D,
        outPoint: THREE.Vector3,
    ): number => {
        if (!computeFastObjectWorldBox(object, _box)) return Number.POSITIVE_INFINITY;
        _box.getCenter(_boxCenter);
        _box.getSize(_boxSize);
        const dist = origin.distanceTo(_boxCenter);
        if (dist < 0.15 || dist > 2.6) return Number.POSITIVE_INFINITY;

        // 提取控件包围盒中轴脊线（圆形/方形坍缩为中心点，长胶囊/长行坍缩为水平中心线段，使全宽享有同等纵向防抖角）
        const rCore = 0.5 * Math.min(_boxSize.x, _boxSize.y);
        const halfX = Math.max(0, _boxSize.x * 0.5 - rCore);
        const halfY = Math.max(0, _boxSize.y * 0.5 - rCore);
        const halfZ = Math.max(0, _boxSize.z * 0.5 - rCore);

        _raySample.copy(origin).addScaledVector(dir, dist);
        outPoint.set(
            THREE.MathUtils.clamp(_raySample.x, _boxCenter.x - halfX, _boxCenter.x + halfX),
            THREE.MathUtils.clamp(_raySample.y, _boxCenter.y - halfY, _boxCenter.y + halfY),
            THREE.MathUtils.clamp(_raySample.z, _boxCenter.z - halfZ, _boxCenter.z + halfZ),
        );

        _toCenter.copy(outPoint).sub(origin);
        const spineDist = _toCenter.length();
        if (spineDist < 0.1) return Number.POSITIVE_INFINITY;
        _toCenter.divideScalar(spineDist);
        return dir.angleTo(_toCenter);
    };

    const hitTestRay = (
        origin: THREE.Vector3,
        dir: THREE.Vector3,
        objects: THREE.Object3D[],
        allowGazeMagnet = false,
        retainHoveredId: string | null = hoveredIdRef.current,
    ): RayHitResult | null => {
        if (objects.length === 0) return null;
        const rc = raycasterRef.current;
        rc.near = 0.03;
        rc.far = 8.0;
        rc.ray.origin.copy(origin);
        rc.ray.direction.copy(dir);
        const hits = rc.intersectObjects(objects, true);
        if (hits.length > 0) {
            const topHit = hits[0];
            let node: THREE.Object3D | null = topHit.object;
            while (node && !node.userData?.__spatialTargetId) {
                node = node.parent;
            }
            const hitId = node?.userData?.__spatialTargetId as string | undefined;
            if (hitId) {
                return {
                    id: hitId,
                    hitInfo: {
                        point: topHit.point.clone(),
                        uv: topHit.uv ? topHit.uv.clone() : undefined,
                        object: topHit.object,
                    },
                };
            }
        }

        // PICO 眼动注视双阈值粘性滞回微磁吸（进入 1.38° / 退出 1.89°）
        if (allowGazeMagnet) {
            // 1. 优先检查当前已悬停目标是否仍在保持角 GAZE_RETAIN_RAD (1.89°) 内，彻底消除交界处焦点横跳
            if (retainHoveredId) {
                const retainedEntry = targetsRef.current.get(retainHoveredId);
                if (retainedEntry && isEligibleForGazeMagnet(retainedEntry)) {
                    const angleRetain = computeMedialSpineAngle(origin, dir, retainedEntry.object, _spinePt);
                    if (angleRetain < GAZE_RETAIN_RAD) {
                        return {
                            id: retainedEntry.id,
                            hitInfo: {
                                point: _spinePt.clone(),
                                uv: _centerUv,
                                object: retainedEntry.object,
                            },
                        };
                    }
                }
            }

            // 2. 当前目标已脱离保持角（或无当前目标），以捕获角 GAZE_ENGAGE_RAD (1.38°) 搜寻新目标（零循环内对象分配）
            let bestId: string | null = null;
            let bestAngle = GAZE_ENGAGE_RAD;
            let bestObj: THREE.Object3D | null = null;

            targetsRef.current.forEach((entry) => {
                if (!isEligibleForGazeMagnet(entry)) return;
                const angle = computeMedialSpineAngle(origin, dir, entry.object, _spinePt);
                if (angle < bestAngle) {
                    bestAngle = angle;
                    bestId = entry.id;
                    _bestMagnetPt.copy(_spinePt);
                    bestObj = entry.object;
                }
            });

            if (bestId && bestObj) {
                return {
                    id: bestId,
                    hitInfo: {
                        point: _bestMagnetPt.clone(),
                        uv: _centerUv,
                        object: bestObj,
                    },
                };
            }
        }

        return null;
    };

    const resolvePrePinchBufferedHit = (nowMs: number): RayHitResult | null => {
        const buf = gazeBufferRef.current;
        if (buf.length === 0) return null;
        const stats = new Map<string, { count: number; latestMs: number; hitInfo: SpatialHitInfo }>();
        for (let i = buf.length - 1; i >= 0; i--) {
            const sample = buf[i];
            if (nowMs - sample.timeMs > PRE_PINCH_BUFFER_MS) break;
            const entry = targetsRef.current.get(sample.id);
            if (!entry || entry.keepAliveOnly || !isObjectTreeVisible(entry.object)) continue;
            const prev = stats.get(sample.id);
            if (prev) {
                prev.count += 1;
            } else {
                stats.set(sample.id, {
                    count: 1,
                    latestMs: sample.timeMs,
                    hitInfo: sample.hitInfo,
                });
            }
        }
        let winnerId: string | null = null;
        let winnerCount = 0;
        let winnerLatestMs = -1;
        let winnerHit: SpatialHitInfo | null = null;
        stats.forEach((val, id) => {
            if (val.count > winnerCount || (val.count === winnerCount && val.latestMs > winnerLatestMs)) {
                winnerId = id;
                winnerCount = val.count;
                winnerLatestMs = val.latestMs;
                winnerHit = val.hitInfo;
            }
        });
        return winnerId && winnerHit ? { id: winnerId, hitInfo: winnerHit } : null;
    };

    const isHandInNearFieldExclusion = (handedness: XRHandedness | undefined, nowMs: number): boolean => {
        if (handedness === 'left' || handedness === 'right') {
            const st = handPokeStateRef.current.get(handedness);
            if (st && nowMs - st.nearFieldAtMs < 85) return true;
        }
        return false;
    };

    const readPoseRay = (
        frame: XRFrame,
        space: XRSpace | null | undefined,
        refSpace: XRReferenceSpace,
        outOrigin: THREE.Vector3,
        outDir: THREE.Vector3,
        outQuat: THREE.Quaternion,
    ): boolean => {
        if (!space) return false;
        let pose: XRPose | undefined;
        try {
            pose = frame.getPose(space, refSpace);
        } catch {
            return false;
        }
        if (!pose) return false;
        const { position, orientation } = pose.transform;
        outOrigin.set(position.x, position.y, position.z);
        outQuat.set(orientation.x, orientation.y, orientation.z, orientation.w);
        outDir.set(0, 0, -1).applyQuaternion(outQuat).normalize();
        return true;
    };

    const readHandPinchMidpoint = (
        frame: XRFrame,
        refSpace: XRReferenceSpace,
        session: XRSession | null,
        preferredHand: XRHandedness | null | undefined,
        outPos: THREE.Vector3,
    ): boolean => {
        if (!session || typeof frame.getJointPose !== 'function') return false;
        let fallbackHandSrc: XRInputSource | null = null;
        let targetSrc: XRInputSource | null = null;
        for (const src of session.inputSources) {
            if (!isBareHand(src) || !src.hand) continue;
            if (preferredHand && preferredHand !== 'none' && src.handedness === preferredHand) {
                targetSrc = src;
                break;
            }
            if (!fallbackHandSrc) fallbackHandSrc = src;
        }
        const chosen = targetSrc ?? fallbackHandSrc;
        if (!chosen?.hand) return false;
        const indexSpace = chosen.hand.get('index-finger-tip');
        const thumbSpace = chosen.hand.get('thumb-tip');
        if (!indexSpace || !thumbSpace) return false;
        let indexPose: XRJointPose | null | undefined;
        let thumbPose: XRJointPose | null | undefined;
        try {
            indexPose = frame.getJointPose(indexSpace, refSpace);
            thumbPose = frame.getJointPose(thumbSpace, refSpace);
        } catch {
            return false;
        }
        if (!indexPose || !thumbPose) return false;
        const ip = indexPose.transform.position;
        const tp = thumbPose.transform.position;
        outPos.set((ip.x + tp.x) * 0.5, (ip.y + tp.y) * 0.5, (ip.z + tp.z) * 0.5);
        return true;
    };

    const registry = useMemo<SpatialInputRegistry>(() => ({
        register: (id, object, callbacks, options) => {
            object.userData.__spatialTargetId = id;
            targetsRef.current.set(id, {
                id,
                object,
                callbacks,
                excludeGazeMagnet: Boolean(options?.excludeGazeMagnet),
                keepAliveOnly: Boolean(options?.keepAliveOnly),
            });
        },
        unregister: (id) => {
            keepAliveHoverSetRef.current.delete(id);
            if (hoveredIdRef.current === id) {
                hoveredIdRef.current = null;
                lastHoveredHitRef.current = undefined;
            }
            if (pressedTargetIdRef.current === id) {
                pressedTargetIdRef.current = null;
                pressedHitInfoRef.current = undefined;
            }
            if (draggingTargetIdRef.current === id) {
                draggingTargetIdRef.current = null;
                callbacksRef.current.onDragActiveChange?.(false);
            }
            if (jointDraggingTargetIdRef.current === id) {
                jointDraggingTargetIdRef.current = null;
                callbacksRef.current.onDragActiveChange?.(false);
            }
            if (pokeTargetIdRef.current === id) {
                pokeTargetIdRef.current = null;
                if (pokeDraggingRef.current) {
                    pokeDraggingRef.current = false;
                    callbacksRef.current.onDragActiveChange?.(false);
                }
            }
            targetsRef.current.delete(id);
        },
        setPointerDragging: (dragging: boolean) => {
            callbacksRef.current.onDragActiveChange?.(dragging);
        },
    }), []);

    // WebXR selectstart / select / selectend 事件：
    // 核心兼容 PICO Space Pro 眼手协同 (`transient-pointer`)、眼动 (`gaze`)、裸手捏合与双 6DoF 手柄扳机
    useEffect(() => {
        const readLiveHeadRay = (outOrigin: THREE.Vector3, outDir: THREE.Vector3) => {
            if (performance.now() - lastHeadPoseAtMsRef.current < 250) {
                outOrigin.copy(lastHeadOriginRef.current);
                outDir.copy(lastHeadDirRef.current);
                return;
            }
            const activeCam = gl.xr.isPresenting ? gl.xr.getCamera() : camera;
            activeCam.updateMatrixWorld();
            activeCam.getWorldPosition(outOrigin);
            activeCam.getWorldQuaternion(_gazeQuat);
            outDir.set(0, 0, -1).applyQuaternion(_gazeQuat).normalize();
        };

        const resolveEventHit = (
            event: XRInputSourceEvent,
            outRayOrigin: THREE.Vector3,
            outRayDir: THREE.Vector3,
        ): { hit: RayHitResult | null; usedGazeFallback: boolean } => {
            const nowMs = performance.now();
            const frame = event.frame;
            const refSpace = gl.xr.getReferenceSpace();
            const objects = collectVisibleObjects();
            if (objects.length === 0) return { hit: null, usedGazeFallback: false };

            const isController = isPhysicalController(event.inputSource);
            const isHandSource = isBareHand(event.inputSource);
            const useMagnet = !isController;

            // 物理手柄与系统眼手 transient-pointer/gaze 直接优先求交其 targetRaySpace；
            // 裸手 XRHand 的 targetRaySpace 为隐藏手腕射线，须优先对齐用户可见的眼动/头部准星焦点，仅在视线未命中时兜底手腕射线！
            if (!isHandSource && frame && refSpace && readPoseRay(frame, event.inputSource.targetRaySpace, refSpace, _rayOrigin, _rayDir, _rayQuat)) {
                // 物理手柄若正处于扳机初段防下沉阻尼态，采用稳定后的射线方向求交，确保准星所指即所得
                if (isController) {
                    const st = controllerFilterRef.current.get(event.inputSource.handedness);
                    if (st && st.initialized && st.dampingActive && !st.unfreezeForDrag) {
                        _rayDir.copy(st.dir);
                    }
                }
                outRayOrigin.copy(_rayOrigin);
                outRayDir.copy(_rayDir);
                const directHit = hitTestRay(_rayOrigin, _rayDir, objects, useMagnet);
                if (directHit) return { hit: directHit, usedGazeFallback: false };
            }

            // 物理手柄在扣到底瞬间若因食指发力导致轻微出界，回溯 260ms 内该手柄刚锁定的悬停目标
            if (isController) {
                const recentCtrl = lastControllerHoverRef.current;
                if (
                    recentCtrl
                    && recentCtrl.hand === event.inputSource.handedness
                    && nowMs - recentCtrl.timeMs <= CONTROLLER_HOVER_GRACE_MS
                ) {
                    const entry = targetsRef.current.get(recentCtrl.hit.id);
                    if (entry && !entry.keepAliveOnly && isObjectTreeVisible(entry.object)) {
                        return { hit: recentCtrl.hit, usedGazeFallback: false };
                    }
                }
            }

            // 裸手在胸前/腿侧自然捏合（Look & Pinch）或瞬态指针微偏时，对齐眼动/头部注视射线与准星缓冲
            if (!isController) {
                const session = gl.xr.getSession();
                if (frame && refSpace && session) {
                    for (const src of session.inputSources) {
                        if (src.targetRayMode === 'transient-pointer' || src.targetRayMode === 'gaze') {
                            if (readPoseRay(frame, src.targetRaySpace, refSpace, _gazeOrigin, _gazeDir, _gazeQuat)) {
                                const gazeHit = hitTestRay(_gazeOrigin, _gazeDir, objects, true);
                                if (gazeHit) {
                                    outRayOrigin.copy(_gazeOrigin);
                                    outRayDir.copy(_gazeDir);
                                    return { hit: gazeHit, usedGazeFallback: true };
                                }
                            }
                        }
                    }
                }
                readLiveHeadRay(_gazeOrigin, _gazeDir);
                const camGazeHit = hitTestRay(_gazeOrigin, _gazeDir, objects, true);
                if (camGazeHit) {
                    outRayOrigin.copy(_gazeOrigin);
                    outRayDir.copy(_gazeDir);
                    return { hit: camGazeHit, usedGazeFallback: true };
                }

                // 340ms 捏合准备期注视回溯缓冲：解决捏下瞬间眨眼或抬手微震恰好落空的问题
                const bufferedHit = resolvePrePinchBufferedHit(nowMs);
                if (bufferedHit) {
                    outRayOrigin.copy(_gazeOrigin);
                    outRayDir.copy(_gazeDir);
                    return { hit: bufferedHit, usedGazeFallback: true };
                }

                if (hoveredIdRef.current && lastHoveredHitRef.current) {
                    const hovEntry = targetsRef.current.get(hoveredIdRef.current);
                    if (hovEntry && !hovEntry.keepAliveOnly && isObjectTreeVisible(hovEntry.object)) {
                        return {
                            hit: { id: hoveredIdRef.current, hitInfo: lastHoveredHitRef.current },
                            usedGazeFallback: true,
                        };
                    }
                }

                // 余光看歌词、抬手直指按钮捏合兜底：当眼动/头部视线未命中任何控件时，回退检测裸手 targetRaySpace
                if (isHandSource && frame && refSpace && readPoseRay(frame, event.inputSource.targetRaySpace, refSpace, _rayOrigin, _rayDir, _rayQuat)) {
                    const handDirectHit = hitTestRay(_rayOrigin, _rayDir, objects, true);
                    if (handDirectHit) {
                        outRayOrigin.copy(_rayOrigin);
                        outRayDir.copy(_rayDir);
                        return { hit: handDirectHit, usedGazeFallback: false };
                    }
                }
            }
            return { hit: null, usedGazeFallback: false };
        };

        const shouldSuppressFarFieldForNearPoke = (source: XRInputSource, nowMs: number): boolean => {
            if (isPhysicalController(source)) return false;
            if (pokeActiveHandRef.current !== null || nowMs - lastPokeAtRef.current < 180) {
                return true;
            }
            if (isHandInNearFieldExclusion(source.handedness, nowMs)) {
                return true;
            }
            // transient-pointer 在部分固件中 handedness 为 'none'，若任一手食指已深入 15cm 近场感应圈则让位给直触
            if (source.handedness === 'none') {
                if (isHandInNearFieldExclusion('left', nowMs) || isHandInNearFieldExclusion('right', nowMs)) {
                    return true;
                }
            }
            return false;
        };

        const handleSelectStart = (event: XRInputSourceEvent) => {
            const nowMs = performance.now();
            const isCtrl = isPhysicalController(event.inputSource);
            lastNativeSelectAtRef.current = nowMs;
            recentSelectEndPressRef.current = null;
            let rescuedJointLock: { id: string; hitInfo?: SpatialHitInfo; startMs: number; isDrag: boolean } | null = null;
            if (!isCtrl) {
                lastNativeHandSelectAtRef.current = nowMs;
                if (jointPinchingHandRef.current !== null || jointDraggingTargetIdRef.current !== null) {
                    const prevJointDragId = jointDraggingTargetIdRef.current;
                    const prevJointClickId = jointPendingClickIdRef.current;
                    const lockedId = prevJointDragId ?? prevJointClickId;
                    if (lockedId) {
                        rescuedJointLock = {
                            id: lockedId,
                            hitInfo: pressedHitInfoRef.current,
                            startMs: jointPinchStartedAtRef.current,
                            isDrag: Boolean(prevJointDragId),
                        };
                    }
                    jointPinchingHandRef.current = null;
                    jointPendingClickIdRef.current = null;
                    jointDraggingTargetIdRef.current = null;
                } else {
                    jointPendingClickIdRef.current = null;
                }
            }
            // 若模拟扳机在 0.65 行程已提前锁定目标，在原生 selectstart (0.80+) 到达时无缝继承该锁定，
            // 防止扣扳机后半段手腕微沉脱靶后把原本锁好的目标清空！
            let rescuedGpLock: { id: string; hitInfo: SpatialHitInfo; startMs: number; isDrag: boolean } | null = null;
            if (isCtrl) {
                lastControllerActiveAtMsRef.current = nowMs;
                if (gpTriggerLockedTargetRef.current?.hand === event.inputSource.handedness) {
                    rescuedGpLock = gpTriggerLockedTargetRef.current;
                    gpTriggerLockedTargetRef.current = null;
                }
            }

            // 近场与远场严格互斥：手在面板前 3.6cm 直触区内时，屏蔽远场双指捏合误触发
            if (shouldSuppressFarFieldForNearPoke(event.inputSource, nowMs)) {
                if (rescuedJointLock?.isDrag) {
                    targetsRef.current.get(rescuedJointLock.id)?.callbacks.onRayDrag?.(
                        lastDragOriginRef.current.clone(),
                        lastDragDirRef.current.clone(),
                        'cancel',
                    );
                    callbacksRef.current.onDragActiveChange?.(false);
                }
                return;
            }

            activeSelectSourceRef.current = event.inputSource;
            activeSelectStartedAtMsRef.current = nowMs;
            if (isCtrl) {
                activeControllerHandRef.current = event.inputSource.handedness;
                lastActiveControllerRef.current = event.inputSource;
            }

            const refSpace = gl.xr.getReferenceSpace();
            let hasStartRay = false;
            if (event.frame && refSpace) {
                hasStartRay = readPoseRay(
                    event.frame,
                    event.inputSource.targetRaySpace,
                    refSpace,
                    _rayOrigin,
                    _rayDir,
                    _rayQuat,
                );
                if (hasStartRay && isCtrl) {
                    const st = controllerFilterRef.current.get(event.inputSource.handedness);
                    if (st && st.initialized && st.dampingActive && !st.unfreezeForDrag) {
                        _rayDir.copy(st.dir);
                    }
                }
                if (hasStartRay) {
                    _rawStartSourceDir.copy(_rayDir);
                }
            }
            if (!hasStartRay) {
                readLiveHeadRay(_rayOrigin, _rayDir);
            }

            const resolvedOrigin = _rayOrigin.clone();
            const resolvedDir = _rayDir.clone();
            let { hit, usedGazeFallback } = resolveEventHit(event, resolvedOrigin, resolvedDir);
            if (!hit && rescuedGpLock && nowMs - rescuedGpLock.startMs <= 650) {
                const rescuedEntry = targetsRef.current.get(rescuedGpLock.id);
                if (rescuedEntry && !rescuedEntry.keepAliveOnly && isObjectTreeVisible(rescuedEntry.object)) {
                    hit = { id: rescuedGpLock.id, hitInfo: rescuedGpLock.hitInfo };
                    usedGazeFallback = false;
                }
            }
            if (!hit && rescuedJointLock && nowMs - rescuedJointLock.startMs <= 450) {
                const rescuedEntry = targetsRef.current.get(rescuedJointLock.id);
                if (rescuedEntry && !rescuedEntry.keepAliveOnly && isObjectTreeVisible(rescuedEntry.object)) {
                    hit = {
                        id: rescuedJointLock.id,
                        hitInfo: rescuedJointLock.hitInfo ?? {
                            point: new THREE.Vector3(),
                            object: rescuedEntry.object,
                        },
                    };
                    usedGazeFallback = true;
                }
            }
            if (rescuedJointLock?.isDrag && hit?.id !== rescuedJointLock.id) {
                targetsRef.current.get(rescuedJointLock.id)?.callbacks.onRayDrag?.(resolvedOrigin, resolvedDir, 'end');
                callbacksRef.current.onDragActiveChange?.(false);
            }
            dragUseGazeFallbackRef.current = usedGazeFallback;
            selectStartRayDirRef.current.copy(resolvedDir);
            lastDragOriginRef.current.copy(resolvedOrigin);
            lastDragDirRef.current.copy(resolvedDir);

            if (!hit) {
                setPressedTarget(null);
                return;
            }

            // 同步更新悬停高亮与按压态（对 transient-pointer 眼追捏合尤为关键）
            if (hoveredIdRef.current !== hit.id) {
                if (hoveredIdRef.current) {
                    targetsRef.current.get(hoveredIdRef.current)?.callbacks.onHoverChange?.(false);
                }
                targetsRef.current.get(hit.id)?.callbacks.onHoverChange?.(true);
                hoveredIdRef.current = hit.id;
            }
            lastHoveredHitRef.current = hit.hitInfo;
            setPressedTarget(hit.id, hit.hitInfo);
            if (!rescuedGpLock && !rescuedJointLock) {
                pulseControllerHaptics(event.inputSource, 0.22, 16);
            }

            const target = targetsRef.current.get(hit.id);
            if (target?.callbacks.onDrag || target?.callbacks.onRayDrag) {
                draggingTargetIdRef.current = hit.id;
                const alreadyStartedDrag = Boolean(
                    (rescuedGpLock?.isDrag && rescuedGpLock.id === hit.id)
                    || (rescuedJointLock?.isDrag && rescuedJointLock.id === hit.id),
                );
                if (!alreadyStartedDrag) {
                    dragBaseRayDirRef.current.copy(resolvedDir);
                    dragHandednessRef.current = event.inputSource.handedness;
                    dragHasStartSourceDirRef.current = hasStartRay && !isBareHand(event.inputSource);
                    if (dragHasStartSourceDirRef.current) {
                        dragStartSourceDirRef.current.copy(_rawStartSourceDir);
                    }
                    if (!isCtrl && event.frame && refSpace) {
                        dragHasStartHandPosRef.current = readHandPinchMidpoint(
                            event.frame,
                            refSpace,
                            gl.xr.getSession(),
                            event.inputSource.handedness,
                            dragStartHandPosRef.current,
                        );
                    } else {
                        dragHasStartHandPosRef.current = false;
                    }
                    callbacksRef.current.onDragActiveChange?.(true);
                    target.callbacks.onDrag?.(hit.hitInfo);
                    target.callbacks.onRayDrag?.(resolvedOrigin, resolvedDir, 'start');
                }
            }
        };

        const handleSelect = (event: XRInputSourceEvent) => {
            const now = performance.now();
            const isController = isPhysicalController(event.inputSource);
            lastNativeSelectAtRef.current = now;
            if (!isController) {
                lastNativeHandSelectAtRef.current = now;
            } else {
                lastControllerActiveAtMsRef.current = now;
            }
            if (isController && gpTriggerLockedTargetRef.current?.hand === event.inputSource.handedness) {
                gpTriggerLockedTargetRef.current = null;
            }
            if (shouldSuppressFarFieldForNearPoke(event.inputSource, now)) {
                return;
            }

            const recentEnded = recentSelectEndPressRef.current;
            recentSelectEndPressRef.current = null;
            const canRecoverFromEnded = Boolean(
                !pressedTargetIdRef.current
                && recentEnded
                && !recentEnded.wasDragging
                && now - recentEnded.endedAtMs <= 90,
            );
            const lockedId = pressedTargetIdRef.current ?? (canRecoverFromEnded ? recentEnded!.id : null);
            const lockedHit = pressedTargetIdRef.current ? pressedHitInfoRef.current : (canRecoverFromEnded ? recentEnded!.hitInfo : undefined);
            const pressStartMs = pressedTargetIdRef.current ? pressedAtMsRef.current : (canRecoverFromEnded ? recentEnded!.pressedAtMs : now);
            const pressAgeMs = now - pressStartMs;

            if (draggingTargetIdRef.current) {
                // 若控件同时支持拖拽与点击（如窗口握把点击），且捏合/扣扳机期间几乎未移动，则触发点击
                const dragTarget = targetsRef.current.get(draggingTargetIdRef.current);
                if (dragTarget?.callbacks.onClick && !dragTarget.callbacks.onDrag) {
                    const refSpace = gl.xr.getReferenceSpace();
                    let movedRad = 0;
                    if (event.frame && refSpace && readPoseRay(event.frame, event.inputSource.targetRaySpace, refSpace, _rayOrigin, _rayDir, _rayQuat)) {
                        movedRad = _rayDir.angleTo(selectStartRayDirRef.current);
                    }
                    if (movedRad < 0.042 && pressAgeMs < 600) {
                        pulseControllerHaptics(event.inputSource, 0.32, 20);
                        dragTarget.callbacks.onClick(lockedHit);
                    }
                }
                return;
            }

            const tmpO = _rayOrigin.clone();
            const tmpD = _rayDir.clone();
            const { hit: liveHit } = resolveEventHit(event, tmpO, tmpD);

            if (lockedId && targetsRef.current.has(lockedId)) {
                if (liveHit?.id === lockedId) {
                    pulseControllerHaptics(event.inputSource, 0.32, 22);
                    targetsRef.current.get(lockedId)?.callbacks.onClick?.(liveHit.hitInfo);
                    return;
                }
                // 眼手协同 (`transient-pointer` / `gaze` / 裸手)：信任 `selectstart` 捏合瞬间的注视锁定目标！
                // 物理手柄：若扣下扳机至松开手腕微抖 < 6.5° (0.114 rad) 或事件帧无法读取射线，同样保留点击。
                let controllerMinorJitter = true;
                if (isController) {
                    const refSpace = gl.xr.getReferenceSpace();
                    if (event.frame && refSpace && readPoseRay(event.frame, event.inputSource.targetRaySpace, refSpace, _rayOrigin, _rayDir, _rayQuat)) {
                        controllerMinorJitter = _rayDir.angleTo(selectStartRayDirRef.current) < 0.114;
                    }
                }
                if ((!isController || controllerMinorJitter) && pressAgeMs < 1800) {
                    pulseControllerHaptics(event.inputSource, 0.32, 22);
                    targetsRef.current.get(lockedId)?.callbacks.onClick?.(lockedHit);
                    return;
                }
            }

            if (liveHit) {
                pulseControllerHaptics(event.inputSource, 0.32, 22);
                targetsRef.current.get(liveHit.id)?.callbacks.onClick?.(liveHit.hitInfo);
            }
        };

        const handleSelectEnd = () => {
            const prevDragId = draggingTargetIdRef.current;
            if (pressedTargetIdRef.current) {
                recentSelectEndPressRef.current = {
                    id: pressedTargetIdRef.current,
                    hitInfo: pressedHitInfoRef.current,
                    pressedAtMs: pressedAtMsRef.current,
                    endedAtMs: performance.now(),
                    wasDragging: Boolean(prevDragId),
                };
            }
            draggingTargetIdRef.current = null;
            activeSelectSourceRef.current = null;
            dragUseGazeFallbackRef.current = false;
            setPressedTarget(null);
            if (prevDragId) {
                targetsRef.current.get(prevDragId)?.callbacks.onRayDrag?.(
                    lastDragOriginRef.current.clone(),
                    lastDragDirRef.current.clone(),
                    'end',
                );
                callbacksRef.current.onDragActiveChange?.(false);
            }
        };

        const handleInputSourcesChange = (event: XRInputSourcesChangeEvent) => {
            if (activeSelectSourceRef.current && event.removed.includes(activeSelectSourceRef.current)) {
                handleSelectEnd();
            }
        };

        let boundSession: XRSession | null = null;
        const syncSessionListener = () => {
            const nextSession = gl.xr.getSession();
            if (boundSession === nextSession) return;
            if (boundSession) {
                boundSession.removeEventListener('selectstart', handleSelectStart);
                boundSession.removeEventListener('select', handleSelect);
                boundSession.removeEventListener('selectend', handleSelectEnd);
                boundSession.removeEventListener('inputsourceschange', handleInputSourcesChange);
            }
            boundSession = nextSession;
            lastNativeHandSelectAtRef.current = 0;
            jointPinchingHandRef.current = null;
            jointPendingClickIdRef.current = null;
            gpTriggerLockedTargetRef.current = null;
            prevTriggerPressedMapRef.current.clear();
            gazeBufferRef.current.length = 0;
            if (draggingTargetIdRef.current || jointDraggingTargetIdRef.current) {
                draggingTargetIdRef.current = null;
                jointDraggingTargetIdRef.current = null;
                callbacksRef.current.onDragActiveChange?.(false);
            }
            setPressedTarget(null);
            activeSelectSourceRef.current = null;
            if (boundSession) {
                boundSession.addEventListener('selectstart', handleSelectStart);
                boundSession.addEventListener('select', handleSelect);
                boundSession.addEventListener('selectend', handleSelectEnd);
                boundSession.addEventListener('inputsourceschange', handleInputSourcesChange);
            }
        };

        syncSessionListenerRef.current = syncSessionListener;
        syncSessionListener();
        gl.xr.addEventListener('sessionstart', syncSessionListener);
        gl.xr.addEventListener('sessionend', syncSessionListener);
        return () => {
            syncSessionListenerRef.current = null;
            gl.xr.removeEventListener('sessionstart', syncSessionListener);
            gl.xr.removeEventListener('sessionend', syncSessionListener);
            if (boundSession) {
                boundSession.removeEventListener('selectstart', handleSelectStart);
                boundSession.removeEventListener('select', handleSelect);
                boundSession.removeEventListener('selectend', handleSelectEnd);
                boundSession.removeEventListener('inputsourceschange', handleInputSourcesChange);
            }
        };
    }, [gl, camera]);

    useFrame((state, delta, xrFrame?: XRFrame) => {
        const isPresenting = state.gl.xr.isPresenting;
        const reticle = reticleGroupRef.current;
        const pokeHalo = pokeHaloGroupRef.current;
        const ctrlTip = controllerTipRef.current;

        if (!isPresenting || !xrFrame) {
            if (reticle) reticle.visible = false;
            if (pokeHalo) pokeHalo.visible = false;
            if (ctrlTip) ctrlTip.visible = false;
            beamObj.mesh.visible = false;
            if (gripDraggingHandRef.current !== null) {
                gripDraggingHandRef.current = null;
                callbacksRef.current.onGripRayDrag?.(_gripOrigin, _gripDir, 'end');
                callbacksRef.current.onDragActiveChange?.(false);
            }
            if (lastInteractionActiveRef.current) {
                lastInteractionActiveRef.current = false;
                callbacksRef.current.onInteractionStateChange?.(false);
            }
            return;
        }

        syncSessionListenerRef.current?.();
        const session = state.gl.xr.getSession();
        const refSpace = state.gl.xr.getReferenceSpace();
        if (!session || !refSpace) return;

        const dt = Math.min(Math.max(delta, 0.001), 0.1);
        const nowMs = performance.now();
        state.camera.getWorldPosition(lastHeadOriginRef.current);
        state.camera.getWorldQuaternion(_gazeQuat);
        lastHeadDirRef.current.set(0, 0, -1).applyQuaternion(_gazeQuat).normalize();
        lastHeadPoseAtMsRef.current = nowMs;
        const objects = collectVisibleObjects();

        // 1. 扫描当前全部输入源：双 6DoF 手柄 / 裸手 XRHand / 眼动 transient-pointer 或 gaze
        const controllers: XRInputSource[] = [];
        const hands: XRInputSource[] = [];
        let explicitGazeSource: XRInputSource | null = null;
        let anyPrimaryPressed = false;
        let anySecondaryPressed = false;
        let anyRecenterPressed = false;
        let activeGripController: XRInputSource | null = null;
        let maxAbsAxisX = 0;
        let maxAbsAxisY = 0;

        let activeSelectStillPresent = false;
        for (const source of session.inputSources) {
            if (source === activeSelectSourceRef.current) {
                activeSelectStillPresent = true;
            }
            if (isPhysicalController(source)) {
                controllers.push(source);
                const gp = source.gamepad;
                if (gp) {
                    const axisX = gp.axes.length >= 4 ? gp.axes[2] : (gp.axes[0] ?? 0);
                    const axisY = gp.axes.length >= 4 ? gp.axes[3] : (gp.axes[1] ?? 0);
                    maxAbsAxisX = Math.max(maxAbsAxisX, Math.abs(axisX));
                    maxAbsAxisY = Math.max(maxAbsAxisY, Math.abs(axisY));
                    if (Math.abs(axisX) > THUMBSTICK_THRESHOLD && nowMs - lastStickXAtRef.current >= THUMBSTICK_REPEAT_MS) {
                        lastStickXAtRef.current = nowMs;
                        activeControllerHandRef.current = source.handedness;
                        lastActiveControllerRef.current = source;
                        pulseControllerHaptics(source, 0.10, 10);
                        callbacksRef.current.onThumbstickStepX?.(axisX > 0 ? 1 : -1);
                    }
                    if (Math.abs(axisY) > THUMBSTICK_THRESHOLD && nowMs - lastStickYAtRef.current >= THUMBSTICK_REPEAT_MS) {
                        lastStickYAtRef.current = nowMs;
                        activeControllerHandRef.current = source.handedness;
                        lastActiveControllerRef.current = source;
                        pulseControllerHaptics(source, 0.10, 10);
                        callbacksRef.current.onThumbstickStepY?.(axisY > 0 ? 1 : -1);
                    }
                    // Squeeze / Grip (buttons[1]): PICO Space Pro 快捷抓移空间播控栏
                    if (gp.buttons[1]?.pressed) {
                        if (!activeGripController || source.handedness === gripDraggingHandRef.current) {
                            activeGripController = source;
                        }
                    }
                    // Thumbstick Click (buttons[3]): 重置视角居中
                    if (gp.buttons[3]?.pressed) {
                        anyRecenterPressed = true;
                        activeControllerHandRef.current = source.handedness;
                        lastActiveControllerRef.current = source;
                    }
                    // A / X 主键 (buttons[4]): 快捷播放 / 暂停
                    if (gp.buttons[4]?.pressed) {
                        anyPrimaryPressed = true;
                        activeControllerHandRef.current = source.handedness;
                        lastActiveControllerRef.current = source;
                    }
                    // B / Y 副键 (buttons[5]): PICO OS 6 返回 / 收起弹窗或展开面板
                    if (gp.buttons[5]?.pressed) {
                        anySecondaryPressed = true;
                        activeControllerHandRef.current = source.handedness;
                        lastActiveControllerRef.current = source;
                    }
                }
            } else if (isBareHand(source)) {
                hands.push(source);
            } else if (source.targetRayMode === 'transient-pointer' || source.targetRayMode === 'gaze') {
                explicitGazeSource = source;
            }
        }

        // 自愈清理：若 transient-pointer / 裸手输入源在捏合中途丢失追踪或被系统手势拦截而未派发 selectend，立即释放锁防止后续手势失灵
        if (activeSelectSourceRef.current !== null) {
            const staleNonDragTransient = (
                !isPhysicalController(activeSelectSourceRef.current)
                && !draggingTargetIdRef.current
                && nowMs - activeSelectStartedAtMsRef.current > 3200
            );
            if (!activeSelectStillPresent || staleNonDragTransient) {
                const prevDragId = draggingTargetIdRef.current;
                draggingTargetIdRef.current = null;
                activeSelectSourceRef.current = null;
                dragUseGazeFallbackRef.current = false;
                setPressedTarget(null);
                if (prevDragId) {
                    targetsRef.current.get(prevDragId)?.callbacks.onRayDrag?.(
                        lastDragOriginRef.current.clone(),
                        lastDragDirRef.current.clone(),
                        'end',
                    );
                    callbacksRef.current.onDragActiveChange?.(false);
                }
            }
        }

        // 摇杆回中后立即清零冷却计时，使快速连续点拨摇杆零延迟响应，同时按住不放保持 220ms 均匀连发
        if (maxAbsAxisX < THUMBSTICK_NEUTRAL) {
            lastStickXAtRef.current = 0;
        }
        if (maxAbsAxisY < THUMBSTICK_NEUTRAL) {
            lastStickYAtRef.current = 0;
        }

        if (anyPrimaryPressed && !prevPrimaryPressedRef.current) {
            pulseControllerHaptics(lastActiveControllerRef.current, 0.25, 18);
            callbacksRef.current.onPrimaryButtonPress?.();
        }
        prevPrimaryPressedRef.current = anyPrimaryPressed;

        if (anySecondaryPressed && !prevSecondaryPressedRef.current) {
            pulseControllerHaptics(lastActiveControllerRef.current, 0.22, 16);
            callbacksRef.current.onSecondaryButtonPress?.();
        }
        prevSecondaryPressedRef.current = anySecondaryPressed;

        if (anyRecenterPressed && !prevRecenterPressedRef.current) {
            pulseControllerHaptics(lastActiveControllerRef.current, 0.30, 22);
            callbacksRef.current.onRecenterPress?.();
        }
        prevRecenterPressedRef.current = anyRecenterPressed;

        // 1b. 手柄侧握键（Grip）快速抓移整条空间播控栏
        if (activeGripController && callbacksRef.current.onGripRayDrag) {
            if (readPoseRay(xrFrame, activeGripController.targetRaySpace, refSpace, _gripOrigin, _gripDir, _gripQuat)) {
                activeControllerHandRef.current = activeGripController.handedness;
                lastActiveControllerRef.current = activeGripController;
                if (gripDraggingHandRef.current === null) {
                    gripDraggingHandRef.current = activeGripController.handedness;
                    pulseControllerHaptics(activeGripController, 0.26, 18);
                    callbacksRef.current.onDragActiveChange?.(true);
                    callbacksRef.current.onGripRayDrag(_gripOrigin.clone(), _gripDir.clone(), 'start');
                } else {
                    callbacksRef.current.onGripRayDrag(_gripOrigin.clone(), _gripDir.clone(), 'move');
                }
            }
        } else if (gripDraggingHandRef.current !== null) {
            gripDraggingHandRef.current = null;
            callbacksRef.current.onGripRayDrag?.(_gripOrigin.clone(), _gripDir.clone(), 'end');
            callbacksRef.current.onDragActiveChange?.(false);
        }

        // 2. 持续拖拽更新（扳机或捏合按住拖动进度条 / 音量条 / 窗口球面握把）
        const activeDragId = draggingTargetIdRef.current ?? jointDraggingTargetIdRef.current;
        if (activeDragId) {
            const dragEntry = targetsRef.current.get(activeDragId);
            if (dragEntry && isObjectTreeVisible(dragEntry.object)) {
                let dragRayValid = false;
                const selSrc = activeSelectSourceRef.current;
                const isCtrlDrag = Boolean(selSrc && isPhysicalController(selSrc));
                const isTransientDrag = Boolean(selSrc && selSrc.targetRayMode === 'transient-pointer');

                if (isCtrlDrag && selSrc) {
                    dragRayValid = readPoseRay(xrFrame, selSrc.targetRaySpace, refSpace, _rayOrigin, _rayDir, _rayQuat);
                } else if (isTransientDrag && selSrc) {
                    if (readPoseRay(xrFrame, selSrc.targetRaySpace, refSpace, _rayOrigin, _rayDir, _rayQuat)) {
                        if (dragUseGazeFallbackRef.current && dragHasStartSourceDirRef.current) {
                            _dragDeltaQuat.setFromUnitVectors(dragStartSourceDirRef.current, _rayDir);
                            _rayDir.copy(dragBaseRayDirRef.current).applyQuaternion(_dragDeltaQuat).normalize();
                            _rayOrigin.copy(lastHeadOriginRef.current);
                        }
                        dragRayValid = true;
                    }
                } else if (selSrc && !dragUseGazeFallbackRef.current && jointDraggingTargetIdRef.current === null) {
                    // 余光看歌词、裸手射线直指滑块捏合拖拽：直接跟随裸手射线
                    dragRayValid = readPoseRay(xrFrame, selSrc.targetRaySpace, refSpace, _rayOrigin, _rayDir, _rayQuat);
                }

                // 眼手协同（Look & Pinch）裸手位移耦合：注视滑块/◎捏合后，无需晃头，直接左右/上下平移捏合的手即可丝滑拖动！
                if (!dragRayValid && !isCtrlDrag) {
                    const preferredHand = jointPinchingHandRef.current ?? dragHandednessRef.current;
                    if (!dragHasStartHandPosRef.current) {
                        if (readHandPinchMidpoint(xrFrame, refSpace, session, preferredHand, dragStartHandPosRef.current)) {
                            dragHasStartHandPosRef.current = true;
                            _rayOrigin.copy(lastHeadOriginRef.current);
                            _rayDir.copy(dragBaseRayDirRef.current);
                            dragRayValid = true;
                        }
                    } else if (readHandPinchMidpoint(xrFrame, refSpace, session, preferredHand, _handPinchMid)) {
                        _handDelta.subVectors(_handPinchMid, dragStartHandPosRef.current);
                        const along = _handDelta.dot(dragBaseRayDirRef.current);
                        _handDelta.addScaledVector(dragBaseRayDirRef.current, -along);
                        _rayOrigin.copy(lastHeadOriginRef.current);
                        _rayDir
                            .copy(dragBaseRayDirRef.current)
                            .addScaledVector(_handDelta, 1.0 / HAND_DRAG_VIRTUAL_ARM_M)
                            .normalize();
                        dragRayValid = true;
                    }
                }

                if (!dragRayValid && explicitGazeSource) {
                    dragRayValid = readPoseRay(
                        xrFrame,
                        explicitGazeSource.targetRaySpace,
                        refSpace,
                        _rayOrigin,
                        _rayDir,
                        _rayQuat,
                    );
                }
                if (!dragRayValid) {
                    state.camera.getWorldPosition(_rayOrigin);
                    state.camera.getWorldQuaternion(_rayQuat);
                    _rayDir.set(0, 0, -1).applyQuaternion(_rayQuat).normalize();
                    dragRayValid = true;
                }
                if (dragRayValid) {
                    lastDragOriginRef.current.copy(_rayOrigin);
                    lastDragDirRef.current.copy(_rayDir);
                    dragEntry.callbacks.onRayDrag?.(_rayOrigin.clone(), _rayDir.clone(), 'move');
                    if (dragEntry.callbacks.onDrag) {
                        const rc = raycasterRef.current;
                        rc.near = 0.03;
                        rc.far = 8.0;
                        rc.ray.origin.copy(_rayOrigin);
                        rc.ray.direction.copy(_rayDir);
                        const dragHits = rc.intersectObject(dragEntry.object, true);
                        if (dragHits.length > 0) {
                            const top = dragHits[0];
                            dragEntry.callbacks.onDrag({
                                point: top.point.clone(),
                                uv: top.uv ? top.uv.clone() : undefined,
                                object: top.object,
                            });
                        }
                    }
                }
            }
        }

        // 3. 近场自然手势：食指指尖直触（Direct Finger Poke）正向门控与 42mm 退离滞回
        let nearestPokeAbsDist = Number.POSITIVE_INFINITY;
        let nearestPokeSignedDist = Number.POSITIVE_INFINITY;
        let nearestPokeHit: RayHitResult | null = null;
        let nearestPokeHand: XRHandedness | null = null;
        let nearestPokeDirVec = _pokeDir;
        let anyHandInNearField = false;
        const activeHandSignedDist = new Map<XRHandedness, number>();

        if (hands.length > 0 && typeof xrFrame.getJointPose === 'function') {
            state.camera.getWorldPosition(_gazeOrigin);
            for (const handSrc of hands) {
                const hand = handSrc.hand;
                if (!hand) continue;
                const handedness = handSrc.handedness;

                // 食指直触探测
                const indexTip = hand.get('index-finger-tip');
                if (!indexTip) continue;
                const tipPose = xrFrame.getJointPose(indexTip, refSpace);
                if (!tipPose) continue;
                const p = tipPose.transform.position;
                _indexPos.set(p.x, p.y, p.z);

                _pokeDir.copy(_indexPos).sub(_gazeOrigin);
                if (_pokeDir.lengthSq() < 0.001) continue;
                _pokeDir.normalize();
                _pokeOrigin.copy(_indexPos).addScaledVector(_pokeDir, -POKE_BACKOFF_M);

                let track = handPokeStateRef.current.get(handedness);
                if (!track) {
                    track = {
                        prevSignedDist: Number.POSITIVE_INFINITY,
                        prevTimeMs: 0,
                        nearFieldAtMs: 0,
                        lastSeenMs: nowMs,
                        lastIndexPos: _indexPos.clone(),
                        lastOrigin: _pokeOrigin.clone(),
                        lastDir: _pokeDir.clone(),
                    };
                    handPokeStateRef.current.set(handedness, track);
                } else {
                    track.lastSeenMs = nowMs;
                    track.lastIndexPos.copy(_indexPos);
                    track.lastOrigin.copy(_pokeOrigin);
                    track.lastDir.copy(_pokeDir);
                }

                const rc = raycasterRef.current;
                rc.near = 0.0;
                rc.far = POKE_NEAR_EXCLUSION_M + POKE_BACKOFF_M + 0.04;
                rc.ray.origin.copy(_pokeOrigin);
                rc.ray.direction.copy(_pokeDir);
                const hits = rc.intersectObjects(objects, true);
                if (hits.length === 0) {
                    // 指尖在控件外侧自由空间移动（且非刚穿入面板背面的抽手态）时刷新正向预备距，
                    // 确保手指从控件侧边/下方斜向切入 <= 24mm 直触区时首帧即可精准触发！
                    const recentlyBehindPanel = (nowMs - track.prevTimeMs < 260) && track.prevSignedDist < -0.012;
                    if (!recentlyBehindPanel) {
                        track.prevSignedDist = Math.max(track.prevSignedDist, POKE_RELEASE_M);
                        track.prevTimeMs = nowMs;
                    }
                    continue;
                }

                const top = hits[0];
                // 有符号面距离：> 0 为面板正前方，<= 0 为触达或穿入面板背面
                const signedDist = top.distance - POKE_BACKOFF_M;
                if (signedDist < -0.105) continue;

                let node: THREE.Object3D | null = top.object;
                while (node && !node.userData?.__spatialTargetId) {
                    node = node.parent;
                }
                const hitId = node?.userData?.__spatialTargetId as string | undefined;
                if (!hitId) continue;

                activeHandSignedDist.set(handedness, signedDist);
                if (signedDist < POKE_NEAR_EXCLUSION_M) {
                    track.nearFieldAtMs = nowMs;
                    anyHandInNearField = true;
                }

                const hitResult: RayHitResult = {
                    id: hitId,
                    hitInfo: {
                        point: top.point.clone(),
                        uv: top.uv ? top.uv.clone() : undefined,
                        object: top.object,
                    },
                };

                const absDist = Math.abs(signedDist);
                if (absDist < nearestPokeAbsDist) {
                    nearestPokeAbsDist = absDist;
                    nearestPokeSignedDist = signedDist;
                    nearestPokeHand = handedness;
                    nearestPokeHit = hitResult;
                    nearestPokeDirVec = track.lastDir;
                }

                // 正向法线速度门控：仅当上一帧明确位于 POKE_ENGAGE_M 外侧、本帧由外向内正向穿入时才触发点击/拖拽！
                // 彻底根除指尖戳穿面板后再慢速往回抽手（signedDist 由负变正）导致的二次误触发。
                const hasFreshPrev = nowMs - track.prevTimeMs < 160;
                const approachedForward = hasFreshPrev
                    && track.prevSignedDist > POKE_ENGAGE_M
                    && signedDist <= POKE_ENGAGE_M
                    && signedDist >= -0.032;

                track.prevSignedDist = signedDist;
                track.prevTimeMs = nowMs;

                if (pokeActiveHandRef.current === null && approachedForward && nowMs - lastPokeAtRef.current > 180) {
                    pokeActiveHandRef.current = handedness;
                    pokeTargetIdRef.current = hitId;
                    lastPokeAtRef.current = nowMs;
                    const target = targetsRef.current.get(hitId);
                    target?.callbacks.onPressChange?.(true);
                    if (target?.callbacks.onDrag || target?.callbacks.onRayDrag) {
                        pokeDraggingRef.current = true;
                        callbacksRef.current.onDragActiveChange?.(true);
                        target.callbacks.onDrag?.(hitResult.hitInfo);
                        target.callbacks.onRayDrag?.(track.lastOrigin.clone(), track.lastDir.clone(), 'start');
                    } else {
                        target?.callbacks.onClick?.(hitResult.hitInfo);
                    }
                }
            }
        }

        // 近场直触持续拖拽与 42mm 退离滞回解锁
        if (pokeActiveHandRef.current !== null) {
            const lockedHand = pokeActiveHandRef.current;
            const lockedTrack = handPokeStateRef.current.get(lockedHand);
            const lockedTarget = pokeTargetIdRef.current ? targetsRef.current.get(pokeTargetIdRef.current) : undefined;
            const currentSigned = activeHandSignedDist.get(lockedHand);

            // 若当前直触目标是滑块或球面锚点，即使手指上下滑出窄条网格也持续投影解算，直到退离面板 > 42mm
            if (pokeDraggingRef.current && lockedTarget && lockedTrack && nowMs - lockedTrack.lastSeenMs < 120) {
                if (nearestPokeHand === lockedHand && nearestPokeHit?.id === pokeTargetIdRef.current) {
                    lockedTarget.callbacks.onDrag?.(nearestPokeHit.hitInfo);
                }
                lockedTarget.callbacks.onRayDrag?.(
                    lockedTrack.lastOrigin.clone(),
                    lockedTrack.lastDir.clone(),
                    'move',
                );
            }

            let shouldReleasePoke = false;
            if (currentSigned !== undefined) {
                shouldReleasePoke = currentSigned > POKE_RELEASE_M;
            } else if (!lockedTrack || nowMs - lockedTrack.lastSeenMs > 220) {
                shouldReleasePoke = true;
            } else if (lockedTarget && isObjectTreeVisible(lockedTarget.object)) {
                if (computeFastObjectWorldBox(lockedTarget.object, _box) && _box.distanceToPoint(lockedTrack.lastIndexPos) > POKE_RELEASE_M) {
                    shouldReleasePoke = true;
                }
            } else {
                shouldReleasePoke = true;
            }

            if (shouldReleasePoke) {
                if (lockedTarget) {
                    lockedTarget.callbacks.onPressChange?.(false);
                    if (pokeDraggingRef.current && lockedTrack) {
                        lockedTarget.callbacks.onRayDrag?.(
                            lockedTrack.lastOrigin.clone(),
                            lockedTrack.lastDir.clone(),
                            'end',
                        );
                        callbacksRef.current.onDragActiveChange?.(false);
                    }
                }
                pokeActiveHandRef.current = null;
                pokeTargetIdRef.current = null;
                pokeDraggingRef.current = false;
            }
        }

        // 绘制云晶近场直触感应涟漪光环（< 3.5cm 直触区浮现高对比双层涟漪光环）
        if (pokeHalo && pokeHaloMatRef.current) {
            const haloDist = Math.max(0, nearestPokeSignedDist);
            if (nearestPokeHit && nearestPokeSignedDist > -0.045 && haloDist < POKE_HALO_M) {
                const proximity = 1 - THREE.MathUtils.clamp(haloDist / POKE_HALO_M, 0, 1);
                const inDirectTouchZone = haloDist <= POKE_DIRECT_ZONE_M || pokeActiveHandRef.current !== null;
                const directBoost = inDirectTouchZone
                    ? 1 - THREE.MathUtils.clamp(haloDist / POKE_DIRECT_ZONE_M, 0, 1)
                    : 0;
                pokeHalo.visible = true;
                pokeHalo.position.copy(nearestPokeHit.hitInfo.point).addScaledVector(nearestPokeDirVec, -0.006);
                state.camera.getWorldPosition(_reticleLook);
                pokeHalo.lookAt(_reticleLook);
                pokeHalo.scale.setScalar(1.38 - proximity * 0.52);
                pokeHaloMatRef.current.opacity = inDirectTouchZone
                    ? 0.55 + directBoost * 0.42
                    : 0.16 + proximity * 0.32;
                pokeHaloMatRef.current.color.set(pokeActiveHandRef.current ? accentColor : '#f8fafc');
                if (pokeHaloInnerMatRef.current) {
                    pokeHaloInnerMatRef.current.opacity = inDirectTouchZone ? 0.42 + directBoost * 0.52 : 0.0;
                    pokeHaloInnerMatRef.current.color.set(accentColor);
                }
            } else {
                pokeHalo.visible = false;
            }
        }

        // 4. 主焦点与射线选择：
        // - 始终后台刷新眼动/头部注视环形缓冲（gazeBufferRef），确保放下手柄切眼手捏合时 0ms 冷启动；
        // - 有物理 6DoF 手柄且处于活跃握持态时：扳机初段 (0.12..0.55) 强阻尼防下沉 + 云晶体积光束 + 双柄智能抢占；
        // - 无物理手柄或手柄静置桌面（>1.6s 零位移零按键且存在裸手/眼追输入源）：自动让位给近场直触 / 眼手注视 / 裸手射线！
        let hasExplicitGaze = false;
        const gazeCandidate = (
            activeSelectSourceRef.current
            && (activeSelectSourceRef.current.targetRayMode === 'transient-pointer'
                || activeSelectSourceRef.current.targetRayMode === 'gaze')
        )
            ? activeSelectSourceRef.current
            : explicitGazeSource;

        if (gazeCandidate) {
            hasExplicitGaze = readPoseRay(
                xrFrame,
                gazeCandidate.targetRaySpace,
                refSpace,
                _gazeOrigin,
                _gazeDir,
                _gazeQuat,
            );
        }
        if (!hasExplicitGaze) {
            state.camera.getWorldPosition(_gazeOrigin);
            state.camera.getWorldQuaternion(_gazeQuat);
            _gazeDir.set(0, 0, -1).applyQuaternion(_gazeQuat).normalize();
        }
        const liveGazeHit = hitTestRay(_gazeOrigin, _gazeDir, objects, true, hoveredIdRef.current);
        {
            const buf = gazeBufferRef.current;
            while (buf.length > 0 && nowMs - buf[0].timeMs > PRE_PINCH_BUFFER_MS) {
                buf.shift();
            }
            if (liveGazeHit) {
                buf.push({
                    timeMs: nowMs,
                    id: liveGazeHit.id,
                    hitInfo: liveGazeHit.hitInfo,
                });
                if (buf.length > 32) {
                    buf.shift();
                }
            }
        }

        let chosenHit: RayHitResult | null = null;
        let showControllerBeam = false;
        let chosenOrigin = _gazeOrigin;
        let chosenDir = _gazeDir;
        let activeControllerSource: XRInputSource | null = null;
        let controllerTookFocus = false;

        if (maxAbsAxisX > 0.16 || maxAbsAxisY > 0.16 || anyPrimaryPressed || anySecondaryPressed || anyRecenterPressed || activeGripController) {
            lastControllerActiveAtMsRef.current = nowMs;
        }

        if (controllers.length > 0) {
            type ControllerEval = {
                source: XRInputSource;
                origin: THREE.Vector3;
                dir: THREE.Vector3;
                hit: RayHitResult | null;
                moved: number;
            };
            const evals: ControllerEval[] = [];
            for (const ctrl of controllers) {
                const rawO = new THREE.Vector3();
                const rawD = new THREE.Vector3();
                if (!readPoseRay(xrFrame, ctrl.targetRaySpace, refSpace, rawO, rawD, _rayQuat)) continue;

                const btns = ctrl.gamepad?.buttons;
                if (btns) {
                    for (let bi = 0; bi < btns.length; bi++) {
                        const b = btns[bi];
                        if (b && (b.pressed || (b.value ?? 0) > 0.08)) {
                            lastControllerActiveAtMsRef.current = nowMs;
                            break;
                        }
                    }
                }

                // 扳机初段射线阻尼稳定（Trigger Pre-Pull Stabilization）：
                // 行程进入 [0.12, 0.55) 时将方向低通系数收紧至 0.18 倍，冻结扣扳机瞬间的手腕下沉偏移；
                // 行程回落 < 0.08 或进入大角度拖拽 (> 1.5°) 后立即恢复 1:1 零延迟跟手。
                let filt = controllerFilterRef.current.get(ctrl.handedness);
                if (!filt) {
                    filt = {
                        initialized: true,
                        origin: rawO.clone(),
                        dir: rawD.clone(),
                        anchorDir: rawD.clone(),
                        dampingActive: false,
                        unfreezeForDrag: false,
                    };
                    controllerFilterRef.current.set(ctrl.handedness, filt);
                } else {
                    filt.origin.copy(rawO);
                    const btn0 = ctrl.gamepad?.buttons[0];
                    const triggerVal = btn0 ? (btn0.value ?? (btn0.pressed ? 1 : 0)) : 0;

                    if (triggerVal < TRIGGER_DAMP_RELEASE) {
                        filt.dampingActive = false;
                        filt.unfreezeForDrag = false;
                        filt.dir.copy(rawD);
                        filt.anchorDir.copy(rawD);
                    } else if (filt.unfreezeForDrag) {
                        filt.dir.copy(rawD);
                    } else if (triggerVal >= TRIGGER_DAMP_START) {
                        if (!filt.dampingActive) {
                            filt.dampingActive = true;
                            filt.anchorDir.copy(filt.dir);
                        }
                        if (
                            draggingTargetIdRef.current !== null
                            && rawD.angleTo(filt.anchorDir) > TRIGGER_UNFREEZE_DRAG_RAD
                        ) {
                            filt.unfreezeForDrag = true;
                            filt.dir.copy(rawD);
                        } else if (triggerVal < TRIGGER_DAMP_END || draggingTargetIdRef.current === null) {
                            const baseAlpha = 1 - Math.exp(-38 * dt);
                            const dampedAlpha = baseAlpha * TRIGGER_DAMP_FACTOR;
                            filt.dir.lerp(rawD, dampedAlpha).normalize();
                        } else {
                            filt.dir.copy(rawD);
                        }
                    } else {
                        filt.dir.copy(rawD);
                    }
                }

                const o = filt.origin.clone();
                const d = filt.dir.clone();
                const prev = prevControllerDirRef.current.get(ctrl.handedness);
                const moved = prev ? rawD.angleTo(prev) : 0;
                if (!prev) {
                    prevControllerDirRef.current.set(ctrl.handedness, rawD.clone());
                } else {
                    prev.copy(rawD);
                }
                // 裸手追踪活跃时提高闲置手柄唤醒角阈值 (1.03° vs 0.25°)，杜绝桌面/挂绳手柄 IMU 微颤间歇抢走手势焦点
                const wakeMoveThreshold = hands.length > 0 ? 0.018 : 0.0045;
                if (moved > wakeMoveThreshold) {
                    lastControllerActiveAtMsRef.current = nowMs;
                }
                const hit = hitTestRay(o, d, objects, false);
                evals.push({ source: ctrl, origin: o, dir: d, hit, moved });
            }

            if (evals.length > 0) {
                let best = evals.find(e => e.source.handedness === activeControllerHandRef.current) ?? evals[0];
                const hitting = evals.filter(e => e.hit !== null);
                if (hitting.length === 1) {
                    best = hitting[0];
                    activeControllerHandRef.current = best.source.handedness;
                } else if (hitting.length > 1) {
                    const preferredHit = hitting.find(e => e.source.handedness === activeControllerHandRef.current);
                    best = preferredHit ?? hitting[0];
                } else if (evals.length > 1) {
                    const other = evals.find(e => e !== best);
                    if (other && other.moved > 0.025 && other.moved > best.moved * 1.8) {
                        best = other;
                        activeControllerHandRef.current = best.source.handedness;
                    }
                }

                if (best.hit) {
                    lastControllerHoverRef.current = {
                        hand: best.source.handedness,
                        timeMs: nowMs,
                        hit: best.hit,
                    };
                }

                const hasAlternativeHandOrGaze = hands.length > 0 || explicitGazeSource !== null;
                const controllerPressedNow = (
                    gpTriggerLockedTargetRef.current !== null
                    || (activeSelectSourceRef.current !== null && isPhysicalController(activeSelectSourceRef.current))
                    || gripDraggingHandRef.current !== null
                );
                const handActivelyGesturing = (
                    pokeActiveHandRef.current !== null
                    || anyHandInNearField
                    || jointPinchingHandRef.current !== null
                    || (activeSelectSourceRef.current !== null && !isPhysicalController(activeSelectSourceRef.current))
                );
                const controllerActiveRecently = (
                    !hasAlternativeHandOrGaze
                    || controllerPressedNow
                    || (!handActivelyGesturing && nowMs - lastControllerActiveAtMsRef.current <= CONTROLLER_DORMANT_TIMEOUT_MS)
                );

                if (controllerActiveRecently) {
                    controllerTookFocus = true;
                    activeControllerSource = best.source;
                    lastActiveControllerRef.current = best.source;
                    chosenOrigin = _rayOrigin.copy(best.origin);
                    chosenDir = _rayDir.copy(best.dir);
                    chosenHit = best.hit;
                    showControllerBeam = true;
                }

                // 物理手柄 Gamepad buttons[0]（主扳机键）帧级边沿兜底：
                // 当部分头显固件或跨进程 WebXR 层未能及时派发 XRSession selectstart/select 事件时，直接由扳机键状态完成锁定、拖拽与点击！
                for (const evCtrl of evals) {
                    const h = evCtrl.source.handedness;
                    const btn0 = evCtrl.source.gamepad?.buttons[0];
                    const trigPressed = Boolean(btn0 && (btn0.pressed || (btn0.value ?? 0) > 0.65));
                    const wasTrigPressed = prevTriggerPressedMapRef.current.get(h) ?? false;
                    prevTriggerPressedMapRef.current.set(h, trigPressed);

                    const nativeBusy = activeSelectSourceRef.current !== null || nowMs - lastNativeSelectAtRef.current < 130;
                    if (trigPressed && !wasTrigPressed && !nativeBusy && gpTriggerLockedTargetRef.current === null) {
                        lastControllerActiveAtMsRef.current = nowMs;
                        const hitForTrig = evCtrl.hit ?? (
                            lastControllerHoverRef.current
                            && lastControllerHoverRef.current.hand === h
                            && nowMs - lastControllerHoverRef.current.timeMs <= CONTROLLER_HOVER_GRACE_MS
                                ? lastControllerHoverRef.current.hit
                                : null
                        );
                        if (hitForTrig) {
                            const tgt = targetsRef.current.get(hitForTrig.id);
                            const isDragTgt = Boolean(tgt?.callbacks.onDrag || tgt?.callbacks.onRayDrag);
                            gpTriggerLockedTargetRef.current = {
                                hand: h,
                                id: hitForTrig.id,
                                hitInfo: hitForTrig.hitInfo,
                                startMs: nowMs,
                                startDir: evCtrl.dir.clone(),
                                isDrag: isDragTgt,
                            };
                            setPressedTarget(hitForTrig.id, hitForTrig.hitInfo);
                            pulseControllerHaptics(evCtrl.source, 0.22, 16);
                            if (isDragTgt && tgt) {
                                callbacksRef.current.onDragActiveChange?.(true);
                                tgt.callbacks.onDrag?.(hitForTrig.hitInfo);
                                tgt.callbacks.onRayDrag?.(evCtrl.origin.clone(), evCtrl.dir.clone(), 'start');
                            }
                        }
                    } else if (trigPressed && gpTriggerLockedTargetRef.current?.hand === h && gpTriggerLockedTargetRef.current.isDrag) {
                        const locked = gpTriggerLockedTargetRef.current;
                        const tgt = targetsRef.current.get(locked.id);
                        if (tgt) {
                            tgt.callbacks.onRayDrag?.(evCtrl.origin.clone(), evCtrl.dir.clone(), 'move');
                            if (evCtrl.hit?.id === locked.id) {
                                tgt.callbacks.onDrag?.(evCtrl.hit.hitInfo);
                            }
                        }
                    } else if (!trigPressed && wasTrigPressed && gpTriggerLockedTargetRef.current?.hand === h) {
                        const locked = gpTriggerLockedTargetRef.current;
                        gpTriggerLockedTargetRef.current = null;
                        setPressedTarget(null);
                        if (!nativeBusy) {
                            const tgt = targetsRef.current.get(locked.id);
                            if (locked.isDrag) {
                                tgt?.callbacks.onRayDrag?.(evCtrl.origin.clone(), evCtrl.dir.clone(), 'end');
                                callbacksRef.current.onDragActiveChange?.(false);
                                if (tgt?.callbacks.onClick && !tgt.callbacks.onDrag && evCtrl.dir.angleTo(locked.startDir) < 0.042 && nowMs - locked.startMs < 600) {
                                    pulseControllerHaptics(evCtrl.source, 0.32, 20);
                                    tgt.callbacks.onClick(locked.hitInfo);
                                }
                            } else if (tgt?.callbacks.onClick) {
                                const stillNear = evCtrl.hit?.id === locked.id || evCtrl.dir.angleTo(locked.startDir) < 0.114;
                                if (stillNear && nowMs - locked.startMs < 1800) {
                                    pulseControllerHaptics(evCtrl.source, 0.32, 22);
                                    tgt.callbacks.onClick(evCtrl.hit?.id === locked.id ? evCtrl.hit.hitInfo : locked.hitInfo);
                                }
                            }
                        } else if (locked.isDrag) {
                            callbacksRef.current.onDragActiveChange?.(false);
                        }
                    }
                }
            }
        }

        if (!controllerTookFocus) {
            if (nearestPokeHit && nearestPokeSignedDist > -0.045 && nearestPokeSignedDist < POKE_HALO_M * 0.78) {
                chosenHit = nearestPokeHit;
                chosenOrigin = _pokeOrigin;
                chosenDir = nearestPokeDirVec;
            } else {
                chosenOrigin = _gazeOrigin;
                chosenDir = _gazeDir;
                chosenHit = liveGazeHit;

                // 若眼动/头部注视未命中控件，回退检测裸手射线（支持余光看歌词、抬手用裸手射线直指按钮捏合）
                if (!chosenHit && hands.length > 0) {
                    for (const handSrc of hands) {
                        if (readPoseRay(xrFrame, handSrc.targetRaySpace, refSpace, _rayOrigin, _rayDir, _rayQuat)) {
                            const handRayHit = hitTestRay(_rayOrigin, _rayDir, objects, true, hoveredIdRef.current);
                            if (handRayHit) {
                                chosenOrigin = _rayOrigin;
                                chosenDir = _rayDir;
                                chosenHit = handRayHit;
                                break;
                            }
                        }
                    }
                }
            }
        }

        // 4b. 隐形悬停保活连桥检测（不抢焦点、不吸准星，仅刷新 ◎ 与 ⤢/— 之间的悬停保活计时器）
        let anyKeepAliveHovered = false;
        const keepAliveObjects = collectKeepAliveObjects();
        if (keepAliveObjects.length > 0 || keepAliveHoverSetRef.current.size > 0) {
            const nextSet = new Set<string>();
            if (keepAliveObjects.length > 0) {
                const rc = raycasterRef.current;
                rc.near = 0.02;
                rc.far = 4.0;
                rc.ray.origin.copy(chosenOrigin);
                rc.ray.direction.copy(chosenDir);
                const kaHits = rc.intersectObjects(keepAliveObjects, true);
                for (const h of kaHits) {
                    let node: THREE.Object3D | null = h.object;
                    while (node && !node.userData?.__spatialTargetId) {
                        node = node.parent;
                    }
                    const kaId = node?.userData?.__spatialTargetId as string | undefined;
                    if (kaId) {
                        nextSet.add(kaId);
                        anyKeepAliveHovered = true;
                    }
                }
            }
            keepAliveHoverSetRef.current.forEach((prevId) => {
                if (!nextSet.has(prevId)) {
                    targetsRef.current.get(prevId)?.callbacks.onHoverChange?.(false);
                }
            });
            nextSet.forEach((id) => {
                if (!keepAliveHoverSetRef.current.has(id)) {
                    targetsRef.current.get(id)?.callbacks.onHoverChange?.(true);
                }
            });
            keepAliveHoverSetRef.current = nextSet;
        }

        // 5. 更新悬停状态、微振反馈与防抖跟随锁
        const nextHoveredId = chosenHit?.id ?? null;
        const hitPoint = chosenHit?.hitInfo.point ?? null;
        lastHoveredHitRef.current = chosenHit?.hitInfo;

        if (nextHoveredId !== hoveredIdRef.current) {
            if (hoveredIdRef.current) {
                targetsRef.current.get(hoveredIdRef.current)?.callbacks.onHoverChange?.(false);
            }
            if (nextHoveredId) {
                targetsRef.current.get(nextHoveredId)?.callbacks.onHoverChange?.(true);
                if (activeControllerSource) {
                    pulseControllerHaptics(activeControllerSource, 0.09, 10);
                }
            }
            hoveredIdRef.current = nextHoveredId;
        }

        const interactionActive = Boolean(
            nextHoveredId
            || anyKeepAliveHovered
            || anyHandInNearField
            || draggingTargetIdRef.current
            || jointDraggingTargetIdRef.current
            || gpTriggerLockedTargetRef.current?.isDrag
            || pokeActiveHandRef.current
            || gripDraggingHandRef.current,
        );
        if (interactionActive !== lastInteractionActiveRef.current) {
            lastInteractionActiveRef.current = interactionActive;
            callbacksRef.current.onInteractionStateChange?.(interactionActive);
        }

        // 6. 远场裸手双指捏合兜底：
        // - 将「已激活捏合的松开/丢追踪解锁」与「新捏合起始门控」完全解耦，彻底杜绝单手移出视野、关节短暂丢追踪或原生事件交叠导致捏合状态机死锁；
        // - 结合 XRJointPose 指尖半径自适应计算触发阈值（≥24mm），消除 18mm 骨节中心死阈值导致自然轻捏偶发不响应的问题。
        let isAnyPinchOrPressActive = Boolean(
            pressedTargetIdRef.current
            || draggingTargetIdRef.current
            || gpTriggerLockedTargetRef.current
            || pokeActiveHandRef.current,
        );

        const releaseActiveJointPinch = (allowPendingClick: boolean) => {
            jointPinchingHandRef.current = null;
            const pendingId = jointPendingClickIdRef.current;
            const pendingHit = pressedHitInfoRef.current;
            jointPendingClickIdRef.current = null;
            if (!activeSelectSourceRef.current) {
                setPressedTarget(null);
            }
            if (
                allowPendingClick
                && pendingId
                && lastNativeHandSelectAtRef.current < jointPinchStartedAtRef.current - 12
            ) {
                targetsRef.current.get(pendingId)?.callbacks.onClick?.(pendingHit);
            }
            const prevJointDragId = jointDraggingTargetIdRef.current;
            jointDraggingTargetIdRef.current = null;
            if (prevJointDragId) {
                targetsRef.current.get(prevJointDragId)?.callbacks.onRayDrag?.(
                    lastDragOriginRef.current.clone(),
                    lastDragDirRef.current.clone(),
                    'end',
                );
                if (!draggingTargetIdRef.current) {
                    callbacksRef.current.onDragActiveChange?.(false);
                }
            }
        };

        // 6a. 优先维护或解锁已处于捏合态的手（绝不受原生 select 冷却期或另一只手在场阻塞）
        if (jointPinchingHandRef.current !== null) {
            const activeHand = jointPinchingHandRef.current;
            if (
                activeSelectSourceRef.current !== null
                || pokeActiveHandRef.current !== null
                || isHandInNearFieldExclusion(activeHand, nowMs)
            ) {
                releaseActiveJointPinch(false);
            } else {
                let activeHandTracked = false;
                let activeHandDist = 0;
                if (hands.length > 0 && typeof xrFrame.getJointPose === 'function') {
                    for (const handSrc of hands) {
                        if (handSrc.handedness !== activeHand || !handSrc.hand) continue;
                        const indexSpace = handSrc.hand.get('index-finger-tip');
                        const thumbSpace = handSrc.hand.get('thumb-tip');
                        if (!indexSpace || !thumbSpace) break;
                        const indexPose = xrFrame.getJointPose(indexSpace, refSpace);
                        const thumbPose = xrFrame.getJointPose(thumbSpace, refSpace);
                        if (!indexPose || !thumbPose) break;
                        const ip = indexPose.transform.position;
                        const tp = thumbPose.transform.position;
                        _indexPos.set(ip.x, ip.y, ip.z);
                        _thumbPos.set(tp.x, tp.y, tp.z);
                        activeHandDist = _indexPos.distanceTo(_thumbPos);
                        activeHandTracked = true;
                        break;
                    }
                }

                if (activeHandTracked) {
                    jointPinchLastSeenMsRef.current = nowMs;
                    isAnyPinchOrPressActive = true;
                    const releaseDist = Math.max(0.036, jointPinchEngageDistRef.current + PINCH_HYSTERESIS_M);
                    if (activeHandDist > releaseDist) {
                        releaseActiveJointPinch(true);
                    }
                } else if (nowMs - jointPinchLastSeenMsRef.current > JOINT_PINCH_LOST_GRACE_MS) {
                    // 该手移出视野或关节丢追踪超过 180ms：自动安全解锁（若点击已锁定且手势短暂，补完点击；若为拖拽则干净收尾）
                    const shortTapBeforeLoss = nowMs - jointPinchStartedAtRef.current < 520;
                    releaseActiveJointPinch(shortTapBeforeLoss);
                } else {
                    isAnyPinchOrPressActive = true;
                }
            }
        }

        // 6b. 检测新一次裸手捏合起始
        if (
            jointPinchingHandRef.current === null
            && hands.length > 0
            && typeof xrFrame.getJointPose === 'function'
            && !activeSelectSourceRef.current
            && !pokeActiveHandRef.current
            && nowMs - lastNativeHandSelectAtRef.current > 190
            && nowMs - lastPokeAtRef.current > 150
        ) {
            for (const handSrc of hands) {
                if (isHandInNearFieldExclusion(handSrc.handedness, nowMs)) {
                    continue;
                }

                const hand = handSrc.hand;
                if (!hand) continue;
                const indexSpace = hand.get('index-finger-tip');
                const thumbSpace = hand.get('thumb-tip');
                if (!indexSpace || !thumbSpace) continue;
                const indexPose = xrFrame.getJointPose(indexSpace, refSpace);
                const thumbPose = xrFrame.getJointPose(thumbSpace, refSpace);
                if (!indexPose || !thumbPose) continue;
                const ip = indexPose.transform.position;
                const tp = thumbPose.transform.position;
                _indexPos.set(ip.x, ip.y, ip.z);
                _thumbPos.set(tp.x, tp.y, tp.z);
                const dist = _indexPos.distanceTo(_thumbPos);
                const sumRadii = Math.min(0.022, Math.max(0, (indexPose.radius ?? 0) + (thumbPose.radius ?? 0)));
                const engageDist = Math.max(PINCH_ENGAGE_MIN_M, sumRadii + PINCH_SURFACE_GAP_ENGAGE_M);

                if (dist < engageDist) {
                    jointPinchingHandRef.current = handSrc.handedness;
                    jointPinchLastSeenMsRef.current = nowMs;
                    jointPinchEngageDistRef.current = engageDist;
                    jointPinchStartedAtRef.current = nowMs;
                    jointPendingClickIdRef.current = null;
                    isAnyPinchOrPressActive = true;

                    const targetHit = (hoveredIdRef.current && lastHoveredHitRef.current)
                        ? { id: hoveredIdRef.current, hitInfo: lastHoveredHitRef.current }
                        : resolvePrePinchBufferedHit(nowMs);

                    if (targetHit) {
                        const target = targetsRef.current.get(targetHit.id);
                        setPressedTarget(targetHit.id, targetHit.hitInfo);
                        if (target?.callbacks.onDrag || target?.callbacks.onRayDrag) {
                            jointDraggingTargetIdRef.current = targetHit.id;
                            dragBaseRayDirRef.current.copy(chosenDir);
                            lastDragOriginRef.current.copy(chosenOrigin);
                            lastDragDirRef.current.copy(chosenDir);
                            dragHandednessRef.current = handSrc.handedness;
                            dragHasStartSourceDirRef.current = false;
                            dragStartHandPosRef.current.copy(_indexPos).add(_thumbPos).multiplyScalar(0.5);
                            dragHasStartHandPosRef.current = true;
                            callbacksRef.current.onDragActiveChange?.(true);
                            if (target.callbacks.onDrag) {
                                target.callbacks.onDrag(targetHit.hitInfo);
                            }
                            target.callbacks.onRayDrag?.(chosenOrigin.clone(), chosenDir.clone(), 'start');
                        } else {
                            // 松开时再点击：若期间系统派发了原生眼手 select，则交给原生事件，避免同一次捏合触发两次
                            jointPendingClickIdRef.current = targetHit.id;
                        }
                    }
                    break;
                }
            }
        }

        // 7. 渲染 PICO OS 6 Cloud Crystal 准星与手柄体积光束
        if (reticle && reticleOuterMatRef.current && reticleInnerMatRef.current) {
            // 眼手模式下：仅在命中交互控件时浮现云晶微光焦点，看歌词时完全隐藏准星以契合 PICO Space Pro 纯净视野规范
            const shouldShowReticle = Boolean(hitPoint) || showControllerBeam;
            reticle.visible = shouldShowReticle;

            if (shouldShowReticle) {
                if (hitPoint) {
                    reticle.position.copy(hitPoint).addScaledVector(chosenDir, -0.007);
                } else {
                    reticle.position.copy(chosenOrigin).addScaledVector(chosenDir, 1.85);
                }
                const targetScale = hitPoint
                    ? (isAnyPinchOrPressActive ? 0.82 : 1.24)
                    : 0.65;
                reticleScaleCurrentRef.current += (targetScale - reticleScaleCurrentRef.current) * (1 - Math.exp(-18 * dt));
                reticle.scale.setScalar(reticleScaleCurrentRef.current);

                reticleOuterMatRef.current.color.set(hitPoint ? accentColor : '#e2e8f0');
                reticleOuterMatRef.current.opacity = hitPoint ? (isAnyPinchOrPressActive ? 0.98 : 0.78) : 0.24;
                reticleInnerMatRef.current.color.set('#ffffff');
                reticleInnerMatRef.current.opacity = hitPoint ? 0.96 : 0.36;

                state.camera.getWorldPosition(_reticleLook);
                reticle.lookAt(_reticleLook);
            }
        }

        beamObj.mesh.visible = showControllerBeam;
        if (ctrlTip) ctrlTip.visible = showControllerBeam;
        if (showControllerBeam) {
            const beamLen = hitPoint ? Math.max(0.08, chosenOrigin.distanceTo(hitPoint)) : 2.1;
            _beamMid.copy(chosenOrigin).addScaledVector(chosenDir, beamLen * 0.5);
            _beamQuat.setFromUnitVectors(_upVec, chosenDir);

            beamObj.mesh.position.copy(_beamMid);
            beamObj.mesh.quaternion.copy(_beamQuat);
            beamObj.mesh.scale.set(1, beamLen, 1);

            beamObj.uniforms.uColor.value.set(hitPoint ? accentColor : '#cbd5e1');
            beamObj.uniforms.uHitWeight.value = hitPoint ? 1.0 : 0.0;
            beamObj.uniforms.uOpacity.value = hitPoint ? (isAnyPinchOrPressActive ? 0.92 : 0.72) : 0.34;

            if (ctrlTip) {
                ctrlTip.position.copy(chosenOrigin).addScaledVector(chosenDir, -0.028);
                ctrlTip.quaternion.copy(_beamQuat);
            }
        }
    });

    return (
        <SpatialInputContext.Provider value={registry}>
            {children}

            {/* PICO OS 6 Cloud Crystal 双层高光准星 */}
            <group ref={reticleGroupRef} visible={false} renderOrder={999}>
                <mesh>
                    <ringGeometry args={[0.009, 0.0155, 32]} />
                    <meshBasicMaterial
                        ref={reticleOuterMatRef}
                        color={accentColor}
                        transparent
                        opacity={0.82}
                        depthTest={false}
                        depthWrite={false}
                        side={THREE.DoubleSide}
                    />
                </mesh>
                <mesh position={[0, 0, 0.0005]}>
                    <circleGeometry args={[0.0052, 24]} />
                    <meshBasicMaterial
                        ref={reticleInnerMatRef}
                        color="#ffffff"
                        transparent
                        opacity={0.95}
                        depthTest={false}
                        depthWrite={false}
                        side={THREE.DoubleSide}
                    />
                </mesh>
            </group>

            {/* 近场自然手势食指直触云晶双层涟漪光环（< 3.5cm 浮现内圈触达涟漪） */}
            <group ref={pokeHaloGroupRef} visible={false} renderOrder={998}>
                <mesh>
                    <ringGeometry args={[0.014, 0.021, 32]} />
                    <meshBasicMaterial
                        ref={pokeHaloMatRef}
                        color="#f8fafc"
                        transparent
                        opacity={0.6}
                        depthTest={false}
                        depthWrite={false}
                        side={THREE.DoubleSide}
                    />
                </mesh>
                <mesh position={[0, 0, 0.0004]}>
                    <ringGeometry args={[0.0055, 0.0095, 24]} />
                    <meshBasicMaterial
                        ref={pokeHaloInnerMatRef}
                        color={accentColor}
                        transparent
                        opacity={0}
                        depthTest={false}
                        depthWrite={false}
                        side={THREE.DoubleSide}
                    />
                </mesh>
            </group>

            {/* PICO Space Pro 手柄前端握柄指示胶囊与云晶渐变体积光束 */}
            <mesh ref={controllerTipRef} visible={false} renderOrder={994} frustumCulled={false}>
                <capsuleGeometry args={[0.0085, 0.052, 6, 12]} />
                <meshBasicMaterial color="#1e293b" transparent opacity={0.82} depthTest={false} />
            </mesh>
            <primitive object={beamObj.mesh} />
        </SpatialInputContext.Provider>
    );
};
