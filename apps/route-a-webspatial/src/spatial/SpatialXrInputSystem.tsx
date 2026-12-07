import React, { createContext, useContext, useEffect, useMemo, useRef } from 'react';
import { type ThreeElements, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';

// src/spatial/SpatialXrInputSystem.tsx
// PICO OS 6 眼动注视 (Eye Gaze) + 双指捏合 (Hand Pinch) + 6DoF 手柄射线交互系统，同时兼容桌面鼠标点击。

export interface SpatialTargetCallbacks {
    onClick?: () => void;
    onHoverChange?: (hovered: boolean) => void;
}

interface RegisteredTarget {
    id: string;
    object: THREE.Object3D;
    callbacks: SpatialTargetCallbacks;
}

interface SpatialInputRegistry {
    register: (id: string, object: THREE.Object3D, callbacks: SpatialTargetCallbacks) => void;
    unregister: (id: string) => void;
}

const SpatialInputContext = createContext<SpatialInputRegistry | null>(null);

let targetSeq = 0;

type SpatialInteractiveMeshProps = ThreeElements['mesh'] & {
    onSpatialClick?: () => void;
    onSpatialHoverChange?: (hovered: boolean) => void;
    children?: React.ReactNode;
};

/**
 * 空间可交互 Mesh：在桌面/共享空间模式下响应鼠标悬停与点击，
 * 在 WebXR Full Space 模式下自动接入眼动 Gaze / 手势射线投射与双指捏合 (select) 事件。
 */
export const SpatialInteractiveMesh: React.FC<SpatialInteractiveMeshProps> = ({
    onSpatialClick,
    onSpatialHoverChange,
    children,
    ...meshProps
}) => {
    const registry = useContext(SpatialInputContext);
    const meshRef = useRef<THREE.Mesh>(null);
    const idRef = useRef<string>(`spatial-target-${++targetSeq}`);
    const callbacksRef = useRef<SpatialTargetCallbacks>({
        onClick: onSpatialClick,
        onHoverChange: onSpatialHoverChange,
    });
    callbacksRef.current.onClick = onSpatialClick;
    callbacksRef.current.onHoverChange = onSpatialHoverChange;

    useEffect(() => {
        const mesh = meshRef.current;
        if (!registry || !mesh) return undefined;
        const id = idRef.current;
        registry.register(id, mesh, {
            onClick: () => callbacksRef.current.onClick?.(),
            onHoverChange: (hovered) => callbacksRef.current.onHoverChange?.(hovered),
        });
        return () => {
            registry.unregister(id);
        };
    }, [registry]);

    return (
        <mesh
            ref={meshRef}
            onPointerOver={(e) => {
                e.stopPropagation();
                onSpatialHoverChange?.(true);
            }}
            onPointerOut={(e) => {
                e.stopPropagation();
                onSpatialHoverChange?.(false);
            }}
            onClick={(e) => {
                e.stopPropagation();
                onSpatialClick?.();
            }}
            {...meshProps}
        >
            {children}
        </mesh>
    );
};

interface SpatialXrInputProviderProps {
    accentColor: string;
    children: React.ReactNode;
}

const _rayOrigin = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _rayQuat = new THREE.Quaternion();
const _reticleLook = new THREE.Vector3();
const _linePoints = new Float32Array(6);

export const SpatialXrInputProvider: React.FC<SpatialXrInputProviderProps> = ({
    accentColor,
    children,
}) => {
    const { gl } = useThree();
    const targetsRef = useRef<Map<string, RegisteredTarget>>(new Map());
    const hoveredIdRef = useRef<string | null>(null);
    const raycasterRef = useRef(new THREE.Raycaster());
    const reticleGroupRef = useRef<THREE.Group>(null);
    const reticleRingMatRef = useRef<THREE.MeshBasicMaterial>(null);

    const laserObj = useMemo(() => {
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(_linePoints, 3));
        const mat = new THREE.LineBasicMaterial({
            color: accentColor,
            transparent: true,
            opacity: 0.45,
            depthTest: false,
        });
        const line = new THREE.Line(geom, mat);
        line.visible = false;
        line.frustumCulled = false;
        return { line, geom, mat };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => () => {
        laserObj.geom.dispose();
        laserObj.mat.dispose();
    }, [laserObj]);

    const registry = useMemo<SpatialInputRegistry>(() => ({
        register: (id, object, callbacks) => {
            object.userData.__spatialTargetId = id;
            targetsRef.current.set(id, { id, object, callbacks });
        },
        unregister: (id) => {
            if (hoveredIdRef.current === id) {
                hoveredIdRef.current = null;
            }
            targetsRef.current.delete(id);
        },
    }), []);

    // WebXR select 事件（对应 PICO 双指捏合 Hand Pinch、手柄扳机 Trigger 与模拟器左键点击）
    useEffect(() => {
        const resolveSelectRay = (event: XRInputSourceEvent): boolean => {
            const frame = event.frame;
            const refSpace = gl.xr.getReferenceSpace();
            if (!frame || !refSpace) return false;
            const raySpace = event.inputSource.targetRaySpace;
            const pose = frame.getPose(raySpace, refSpace);
            if (!pose) return false;
            const { position, orientation } = pose.transform;
            _rayOrigin.set(position.x, position.y, position.z);
            _rayQuat.set(orientation.x, orientation.y, orientation.z, orientation.w);
            _rayDir.set(0, 0, -1).applyQuaternion(_rayQuat).normalize();
            return true;
        };

        const handleXrSelect = (event: XRInputSourceEvent) => {
            const objects: THREE.Object3D[] = [];
            targetsRef.current.forEach(entry => {
                if (entry.object.visible) objects.push(entry.object);
            });
            if (objects.length === 0) return;

            if (resolveSelectRay(event)) {
                const rc = raycasterRef.current;
                rc.near = 0.05;
                rc.far = 8.0;
                rc.ray.origin.copy(_rayOrigin);
                rc.ray.direction.copy(_rayDir);
                const hits = rc.intersectObjects(objects, true);
                if (hits.length > 0) {
                    let node: THREE.Object3D | null = hits[0].object;
                    while (node && !node.userData?.__spatialTargetId) {
                        node = node.parent;
                    }
                    const hitId = node?.userData?.__spatialTargetId as string | undefined;
                    if (hitId) {
                        targetsRef.current.get(hitId)?.callbacks.onClick?.();
                        return;
                    }
                }
            }

            // Fallback: 若事件瞬间射线与上一帧 Gaze 悬停目标一致，直接触发当前注视目标
            if (hoveredIdRef.current) {
                targetsRef.current.get(hoveredIdRef.current)?.callbacks.onClick?.();
            }
        };

        let boundSession: XRSession | null = null;
        const syncSessionListener = () => {
            const nextSession = gl.xr.getSession();
            if (boundSession === nextSession) return;
            if (boundSession) {
                boundSession.removeEventListener('select', handleXrSelect);
            }
            boundSession = nextSession;
            if (boundSession) {
                boundSession.addEventListener('select', handleXrSelect);
            }
        };

        syncSessionListener();
        gl.xr.addEventListener('sessionstart', syncSessionListener);
        gl.xr.addEventListener('sessionend', syncSessionListener);
        return () => {
            gl.xr.removeEventListener('sessionstart', syncSessionListener);
            gl.xr.removeEventListener('sessionend', syncSessionListener);
            if (boundSession) {
                boundSession.removeEventListener('select', handleXrSelect);
            }
        };
    }, [gl]);

    useFrame((state, _delta, xrFrame?: XRFrame) => {
        const isPresenting = state.gl.xr.isPresenting;
        const reticle = reticleGroupRef.current;

        if (!isPresenting || !xrFrame) {
            if (reticle) reticle.visible = false;
            laserObj.line.visible = false;
            return;
        }

        const session = state.gl.xr.getSession();
        const refSpace = state.gl.xr.getReferenceSpace();
        if (!session || !refSpace) return;

        // 优先取 tracked-pointer (手势射线/手柄)，其次取 gaze (眼动追踪)，最后回退头显正前视线
        let hasRay = false;
        let isTrackedPointer = false;
        for (const source of session.inputSources) {
            const pose = xrFrame.getPose(source.targetRaySpace, refSpace);
            if (!pose) continue;
            const { position, orientation } = pose.transform;
            _rayOrigin.set(position.x, position.y, position.z);
            _rayQuat.set(orientation.x, orientation.y, orientation.z, orientation.w);
            _rayDir.set(0, 0, -1).applyQuaternion(_rayQuat).normalize();
            hasRay = true;
            isTrackedPointer = source.targetRayMode === 'tracked-pointer';
            if (isTrackedPointer) break;
        }

        if (!hasRay) {
            state.camera.getWorldPosition(_rayOrigin);
            state.camera.getWorldQuaternion(_rayQuat);
            _rayDir.set(0, 0, -1).applyQuaternion(_rayQuat).normalize();
        }

        const objects: THREE.Object3D[] = [];
        targetsRef.current.forEach(entry => {
            if (entry.object.visible) objects.push(entry.object);
        });

        let nextHoveredId: string | null = null;
        let hitPoint: THREE.Vector3 | null = null;

        if (objects.length > 0) {
            const rc = raycasterRef.current;
            rc.near = 0.05;
            rc.far = 8.0;
            rc.ray.origin.copy(_rayOrigin);
            rc.ray.direction.copy(_rayDir);
            const hits = rc.intersectObjects(objects, true);
            if (hits.length > 0) {
                hitPoint = hits[0].point;
                let node: THREE.Object3D | null = hits[0].object;
                while (node && !node.userData?.__spatialTargetId) {
                    node = node.parent;
                }
                nextHoveredId = (node?.userData?.__spatialTargetId as string | undefined) ?? null;
            }
        }

        if (nextHoveredId !== hoveredIdRef.current) {
            if (hoveredIdRef.current) {
                targetsRef.current.get(hoveredIdRef.current)?.callbacks.onHoverChange?.(false);
            }
            if (nextHoveredId) {
                targetsRef.current.get(nextHoveredId)?.callbacks.onHoverChange?.(true);
            }
            hoveredIdRef.current = nextHoveredId;
        }

        // 绘制空间注视准星 (Reticle)：命中可交互控件时高亮吸附，平时极淡避免遮挡歌词
        if (reticle && reticleRingMatRef.current) {
            reticle.visible = true;
            if (hitPoint) {
                reticle.position.copy(hitPoint).addScaledVector(_rayDir, -0.008);
                reticle.scale.setScalar(1.35);
                reticleRingMatRef.current.opacity = 0.95;
                reticleRingMatRef.current.color.set(accentColor);
            } else {
                reticle.position.copy(_rayOrigin).addScaledVector(_rayDir, 1.8);
                reticle.scale.setScalar(0.7);
                reticleRingMatRef.current.opacity = 0.22;
                reticleRingMatRef.current.color.set('#e2e8f0');
            }
            state.camera.getWorldPosition(_reticleLook);
            reticle.lookAt(_reticleLook);
        }

        const showLaser = isTrackedPointer && Boolean(hitPoint);
        laserObj.line.visible = showLaser;
        if (showLaser && hitPoint) {
            _linePoints[0] = _rayOrigin.x;
            _linePoints[1] = _rayOrigin.y - 0.02;
            _linePoints[2] = _rayOrigin.z;
            _linePoints[3] = hitPoint.x;
            _linePoints[4] = hitPoint.y;
            _linePoints[5] = hitPoint.z;
            const posAttr = laserObj.geom.getAttribute('position') as THREE.BufferAttribute;
            posAttr.needsUpdate = true;
            laserObj.mat.color.set(accentColor);
        }
    });

    return (
        <SpatialInputContext.Provider value={registry}>
            {children}
            {/* 空间眼动/手柄注视准星 */}
            <group ref={reticleGroupRef} visible={false} renderOrder={999}>
                <mesh>
                    <ringGeometry args={[0.008, 0.015, 24]} />
                    <meshBasicMaterial
                        ref={reticleRingMatRef}
                        color={accentColor}
                        transparent
                        opacity={0.85}
                        depthTest={false}
                        depthWrite={false}
                        side={THREE.DoubleSide}
                    />
                </mesh>
            </group>
            {/* 手势/手柄命中空间按钮时的细微指示光束 */}
            <primitive object={laserObj.line} />
        </SpatialInputContext.Provider>
    );
};
