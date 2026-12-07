import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { VisualizerSharedProps } from '../components/visualizer/definition';
import {
    buildDioramaFontSpec,
    DIORAMA_RASTER_FONT_PX,
    rasterDioramaLine,
} from '../components/visualizer/diorama/dioramaTextRaster';
import { DioramaActiveUnitPlanes } from '../components/visualizer/diorama/DioramaActiveUnitPlanes';
import {
    type DioramaUnitPlanes,
    updateDioramaActiveUnits,
} from '../components/visualizer/diorama/dioramaSceneFrame';
import {
    layoutDioramaActiveUnits,
    splitDioramaLyricUnits,
} from '../components/visualizer/diorama/dioramaSceneLayout';
import type { DampedThemeColors } from '../components/visualizer/diorama/dioramaSceneTypes';
import { buildLineGraphemeTimeline } from '../utils/lyrics/graphemeTiming';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../utils/fontStacks';
import type { SpatialStageThemeId } from './usePicoSpatialStore';

// src/spatial/SpatialMultiThemeStages.tsx
// 全景 WebXR 多主题 3D 空间舞台：
// 1. SpatialMoodEnvironment：360° 封面情绪流光天球 Shader + 防眩晕地平线声学参考环 + 全空间星尘粒子；
// 2. SpatialMultiThemeLyricStage：将 Folia 标志性的 Tilt (倾诉)、Lumiere (绘光)、Pendolo (时计)、Cadenza (心象)
//    升维为真 3D 立体空间排版舞台，复用 Folia 原生逐字栅格、心象叠加辉光与灵魂出窍漂移引擎。

const SKY_VERTEX_SHADER = `
varying vec3 vWorldDir;
void main() {
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SKY_FRAGMENT_SHADER = `
uniform float uTime;
uniform float uEnergy;
uniform vec3 uBgColor;
uniform vec3 uPrimaryColor;
uniform vec3 uAccentColor;
uniform vec3 uSecondaryColor;
varying vec3 vWorldDir;

void main() {
    vec3 d = normalize(vWorldDir);
    float horizon = 1.0 - abs(d.y);
    float wave1 = 0.5 + 0.5 * sin(d.x * 2.6 + d.z * 1.9 + uTime * 0.22);
    float wave2 = 0.5 + 0.5 * cos(d.z * 3.1 - d.y * 2.4 - uTime * 0.17);
    float aurora = pow(horizon, 1.8) * wave1 * (0.28 + uEnergy * 0.34);
    float crown = smoothstep(-0.2, 0.75, d.y) * wave2 * 0.22;

    vec3 col = uBgColor * 0.72;
    col = mix(col, uPrimaryColor * 0.48, aurora);
    col = mix(col, uAccentColor * 0.42, crown * (0.6 + uEnergy * 0.6));
    col += uSecondaryColor * pow(max(0.0, horizon), 4.0) * (0.08 + uEnergy * 0.14);
    gl_FragColor = vec4(col, 1.0);
}
`;

interface SpatialMoodEnvironmentProps {
    visualizerProps: VisualizerSharedProps;
    mrPassthrough: boolean;
}

const AMBIENT_STAR_COUNT = 900;
const EMPTY_KEYWORD_COLORS: ReadonlyMap<number, THREE.Color> = new Map();

export const SpatialMoodEnvironment: React.FC<SpatialMoodEnvironmentProps> = ({
    visualizerProps,
    mrPassthrough,
}) => {
    const { theme, audioPower, audioBands } = visualizerProps;
    const skyMatRef = useRef<THREE.ShaderMaterial>(null);
    const ringMatRef = useRef<THREE.MeshBasicMaterial>(null);
    const starsRef = useRef<THREE.Points>(null);
    const starsMatRef = useRef<THREE.PointsMaterial>(null);

    const uniforms = useMemo(() => ({
        uTime: { value: 0 },
        uEnergy: { value: 0 },
        uBgColor: { value: new THREE.Color(theme.backgroundColor) },
        uPrimaryColor: { value: new THREE.Color(theme.primaryColor) },
        uAccentColor: { value: new THREE.Color(theme.accentColor || theme.primaryColor) },
        uSecondaryColor: { value: new THREE.Color(theme.secondaryColor) },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }), []);

    const starPositions = useMemo(() => {
        const arr = new Float32Array(AMBIENT_STAR_COUNT * 3);
        for (let i = 0; i < AMBIENT_STAR_COUNT; i += 1) {
            const theta = (i * 2.399963) % (Math.PI * 2);
            const r = 3.5 + ((i * 17) % 100) * 0.14;
            const y = -0.8 + ((i * 31) % 100) * 0.095;
            arr[i * 3] = Math.cos(theta) * r;
            arr[i * 3 + 1] = y;
            arr[i * 3 + 2] = Math.sin(theta) * r;
        }
        return arr;
    }, []);

    const targetBg = useMemo(() => new THREE.Color(theme.backgroundColor), [theme.backgroundColor]);
    const targetPrimary = useMemo(() => new THREE.Color(theme.primaryColor), [theme.primaryColor]);
    const targetAccent = useMemo(
        () => new THREE.Color(theme.accentColor || theme.primaryColor),
        [theme.accentColor, theme.primaryColor],
    );
    const targetSecondary = useMemo(() => new THREE.Color(theme.secondaryColor), [theme.secondaryColor]);

    useFrame((state, delta) => {
        const k = 1 - Math.exp(-3.2 * delta);
        const bass = Math.min(1, audioBands.bass.get() / 255);
        const treble = Math.min(1, audioBands.treble.get() / 255);
        const power = Math.min(1, audioPower.get() / 255);

        if (skyMatRef.current) {
            skyMatRef.current.uniforms.uTime.value = state.clock.elapsedTime;
            skyMatRef.current.uniforms.uEnergy.value += (power - skyMatRef.current.uniforms.uEnergy.value) * 0.12;
            (skyMatRef.current.uniforms.uBgColor.value as THREE.Color).lerp(targetBg, k);
            (skyMatRef.current.uniforms.uPrimaryColor.value as THREE.Color).lerp(targetPrimary, k);
            (skyMatRef.current.uniforms.uAccentColor.value as THREE.Color).lerp(targetAccent, k);
            (skyMatRef.current.uniforms.uSecondaryColor.value as THREE.Color).lerp(targetSecondary, k);
        }

        if (ringMatRef.current) {
            ringMatRef.current.color.lerp(targetAccent, k);
            ringMatRef.current.opacity = 0.1 + bass * 0.16;
        }

        if (starsRef.current && starsMatRef.current) {
            starsRef.current.rotation.y += delta * (0.022 + bass * 0.06);
            starsMatRef.current.color.lerp(targetAccent, k);
            starsMatRef.current.size = 0.036 + treble * 0.025;
            starsMatRef.current.opacity = mrPassthrough ? 0.55 : 0.72;
        }
    });

    return (
        <group>
            {/* 全景 VR 模式下包裹 360° 封面色彩流光天球；MR 透视模式下隐藏露出真实房间 */}
            {!mrPassthrough && (
                <mesh renderOrder={-100}>
                    <sphereGeometry args={[38, 40, 28]} />
                    <shaderMaterial
                        ref={skyMatRef}
                        vertexShader={SKY_VERTEX_SHADER}
                        fragmentShader={SKY_FRAGMENT_SHADER}
                        uniforms={uniforms}
                        side={THREE.BackSide}
                        depthWrite={false}
                    />
                </mesh>
            )}

            {/* 地面防眩晕空间地平线声学参考环 */}
            <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.01, 0]}>
                <ringGeometry args={[1.35, 3.8, 72]} />
                <meshBasicMaterial
                    ref={ringMatRef}
                    color={theme.accentColor || theme.primaryColor}
                    transparent
                    opacity={0.12}
                    side={THREE.DoubleSide}
                    depthWrite={false}
                />
            </mesh>

            {/* 360° 环绕星尘微粒 */}
            <points ref={starsRef} frustumCulled={false}>
                <bufferGeometry>
                    <bufferAttribute attach="attributes-position" args={[starPositions, 3]} />
                </bufferGeometry>
                <pointsMaterial
                    ref={starsMatRef}
                    color={theme.accentColor || theme.primaryColor}
                    size={0.04}
                    sizeAttenuation
                    transparent
                    opacity={0.68}
                    blending={THREE.AdditiveBlending}
                    depthWrite={false}
                />
            </points>
        </group>
    );
};

interface SpatialMultiThemeLyricStageProps {
    themeId: Exclude<SpatialStageThemeId, 'diorama'>;
    visualizerProps: VisualizerSharedProps;
}

export const SpatialMultiThemeLyricStage: React.FC<SpatialMultiThemeLyricStageProps> = ({
    themeId,
    visualizerProps,
}) => {
    const {
        lines,
        currentLineIndex,
        currentTime,
        theme,
        audioPower,
        audioBands,
        lyricsFontScale = 1,
        songTitle,
        songArtist,
    } = visualizerProps;

    const activeIdx = useMemo(() => {
        if (currentLineIndex >= 0 && currentLineIndex < lines.length) return currentLineIndex;
        if (lines.length === 0) return -1;
        const now = currentTime.get();
        let last = 0;
        for (let i = 0; i < lines.length; i += 1) {
            if (lines[i].startTime <= now) last = i;
            else break;
        }
        return last;
    }, [lines, currentLineIndex, currentTime]);

    const activeLine = activeIdx >= 0 ? lines[activeIdx] ?? null : null;
    const fontStack = useMemo(() => resolveThemeFontStack(theme), [theme]);
    const fontWeight = resolveThemeFontWeight(theme, 700);
    const fontSpec = useMemo(() => buildDioramaFontSpec(fontStack, fontWeight), [fontStack, fontWeight]);

    const timeline = useMemo(
        () => (activeLine ? buildLineGraphemeTimeline(activeLine) : []),
        [activeLine],
    );
    const activeUnits = useMemo(
        () => splitDioramaLyricUnits(activeLine, timeline),
        [activeLine, timeline],
    );
    const activeUnitsRaster = useMemo(
        () => layoutDioramaActiveUnits(activeLine, activeUnits, fontSpec),
        [activeLine, activeUnits, fontSpec],
    );

    useEffect(() => {
        const current = activeUnitsRaster;
        return () => {
            current?.units.forEach(u => {
                u.raster.baseTexture.dispose();
                u.raster.glowTexture.dispose();
            });
        };
    }, [activeUnitsRaster]);

    // 邻近上下文歌词行栅格 (前后各 2 行) + 双语译文栅格
    const neighborRasters = useMemo(() => {
        const entries: Array<{
            offset: number;
            key: string;
            raster: ReturnType<typeof rasterDioramaLine>;
        }> = [];
        for (let offset = -2; offset <= 2; offset += 1) {
            if (offset === 0) continue;
            const idx = activeIdx + offset;
            const l = lines[idx];
            if (!l?.fullText) continue;
            entries.push({
                offset,
                key: `${idx}-${l.fullText}`,
                raster: rasterDioramaLine(l.fullText, fontStack, 500),
            });
        }
        return entries;
    }, [lines, activeIdx, fontStack]);

    useEffect(() => {
        const current = neighborRasters;
        return () => {
            current.forEach(item => item.raster.texture.dispose());
        };
    }, [neighborRasters]);

    const translationRaster = useMemo(() => {
        const sub = activeLine?.translation || activeLine?.romanization;
        if (!sub) return null;
        return rasterDioramaLine(sub, fontStack, 500);
    }, [activeLine, fontStack]);

    useEffect(() => {
        const current = translationRaster;
        return () => {
            current?.texture.dispose();
        };
    }, [translationRaster]);

    const fallbackBannerRaster = useMemo(() => {
        if (activeLine?.fullText) return null;
        const label = songTitle
            ? `${songTitle}${songArtist ? ` — ${songArtist}` : ''}`
            : 'Folia Spatial · 导入本地无损音频或选择歌曲即刻启幕';
        return rasterDioramaLine(label, fontStack, 700);
    }, [activeLine, songTitle, songArtist, fontStack]);

    useEffect(() => {
        const current = fallbackBannerRaster;
        return () => {
            current?.texture.dispose();
        };
    }, [fallbackBannerRaster]);

    const unitPlanesRef = useRef<DioramaUnitPlanes>({
        baseMats: [],
        glowMats: [],
        glowMeshes: [],
        soulMats: [],
        soulMeshes: [],
        unitGroups: [],
    });
    const lightValsRef = useRef<Float32Array | null>(null);
    const soulValsRef = useRef<Float32Array | null>(null);
    const prevKeyRef = useRef<string>('');
    const stageGroupRef = useRef<THREE.Group>(null);
    const clockGearOuterRef = useRef<THREE.Group>(null);
    const clockGearInnerRef = useRef<THREE.Group>(null);
    const lumiereBeamLeftRef = useRef<THREE.Mesh>(null);
    const lumiereBeamRightRef = useRef<THREE.Mesh>(null);

    const dampedColors = useMemo<DampedThemeColors>(() => ({
        primary: new THREE.Color(theme.primaryColor),
        accent: new THREE.Color(theme.accentColor || theme.primaryColor),
        secondary: new THREE.Color(theme.secondaryColor),
        bg: new THREE.Color(theme.backgroundColor),
    }), [theme.primaryColor, theme.accentColor, theme.secondaryColor, theme.backgroundColor]);

    const lineKey = `${activeIdx}:${activeUnits.length}:${activeLine?.fullText ?? ''}`;
    if (prevKeyRef.current !== lineKey) {
        prevKeyRef.current = lineKey;
        lightValsRef.current = new Float32Array(activeUnits.length);
        soulValsRef.current = new Float32Array(activeUnits.length);
        const planes = unitPlanesRef.current;
        planes.baseMats.length = activeUnits.length;
        planes.glowMats.length = activeUnits.length;
        planes.glowMeshes.length = activeUnits.length;
        planes.soulMats.length = activeUnits.length;
        planes.soulMeshes.length = activeUnits.length;
        planes.unitGroups.length = activeUnits.length;
    }

    useFrame((state, delta) => {
        const now = currentTime.get();
        const power = Math.min(1, audioPower.get() / 255);
        const bass = Math.min(1, audioBands.bass.get() / 255);
        const mid = Math.min(1, audioBands.mid.get() / 255);
        const breath = 0.92 + 0.08 * Math.sin(state.clock.elapsedTime * 2.0);

        if (activeUnits.length > 0) {
            updateDioramaActiveUnits({
                activeLineUnits: activeUnits,
                planes: unitPlanesRef.current,
                lightVals: lightValsRef.current,
                soulVals: soulValsRef.current,
                now,
                delta,
                life: 1.0,
                breath,
                powerEnv: power,
                damped: dampedColors,
                keywordUnitColors: EMPTY_KEYWORD_COLORS,
                glowIntensity: themeId === 'lumiere' || themeId === 'cadenza' ? 1.25 : 0.95,
                soulIntensity: themeId === 'cadenza' ? 1.15 : 0.65,
                soulActiveEnabled: themeId === 'cadenza',
                gradientIntensity: 0.9,
            });
        }

        if (stageGroupRef.current) {
            stageGroupRef.current.position.y = 1.72 + Math.sin(state.clock.elapsedTime * 1.4) * 0.02 + mid * 0.03;
        }

        if (clockGearOuterRef.current && clockGearInnerRef.current) {
            clockGearOuterRef.current.rotation.z -= delta * (0.14 + bass * 0.32);
            clockGearInnerRef.current.rotation.z += delta * (0.26 + mid * 0.4);
        }

        if (lumiereBeamLeftRef.current && lumiereBeamRightRef.current) {
            const t = state.clock.elapsedTime;
            lumiereBeamLeftRef.current.rotation.z = -0.26 + Math.sin(t * 0.7) * 0.14;
            lumiereBeamRightRef.current.rotation.z = 0.26 + Math.cos(t * 0.65) * 0.14;
        }
    });

    // 计算主歌词行的自适应空间缩放，保证长句不超出 3.2m 舒适视野宽度
    const activeFitScale = useMemo(() => {
        if (!activeUnitsRaster) return 0.35 * lyricsFontScale;
        const maxWidthMeters = 3.1;
        const rawW = Math.max(0.5, activeUnitsRaster.lineWidth);
        return Math.min(0.46, maxWidthMeters / rawW) * lyricsFontScale;
    }, [activeUnitsRaster, lyricsFontScale]);

    const stageRotation: [number, number, number] = themeId === 'tilt'
        ? [0.04, 0.24, -0.045]
        : [0.02, 0, 0];

    return (
        <group ref={stageGroupRef} position={[0, 1.72, -2.92]} rotation={stageRotation}>
            {/* 绘光 (Lumiere)：3D 舞台体积聚光灯束 */}
            {themeId === 'lumiere' && (
                <group position={[0, 1.4, -0.35]}>
                    <mesh ref={lumiereBeamLeftRef} position={[-1.15, 0, 0]}>
                        <coneGeometry args={[1.25, 3.6, 32, 1, true]} />
                        <meshBasicMaterial
                            color={theme.accentColor || theme.primaryColor}
                            transparent
                            opacity={0.11}
                            blending={THREE.AdditiveBlending}
                            side={THREE.DoubleSide}
                            depthWrite={false}
                        />
                    </mesh>
                    <mesh ref={lumiereBeamRightRef} position={[1.15, 0, 0]}>
                        <coneGeometry args={[1.25, 3.6, 32, 1, true]} />
                        <meshBasicMaterial
                            color={theme.primaryColor}
                            transparent
                            opacity={0.09}
                            blending={THREE.AdditiveBlending}
                            side={THREE.DoubleSide}
                            depthWrite={false}
                        />
                    </mesh>
                </group>
            )}

            {/* 时计 (Pendolo)：3D 空间星盘机械齿轮组 */}
            {themeId === 'pendolo' && (
                <group position={[0, 0, -0.45]}>
                    <group ref={clockGearOuterRef}>
                        <mesh>
                            <ringGeometry args={[1.38, 1.44, 64]} />
                            <meshBasicMaterial
                                color={theme.accentColor || theme.primaryColor}
                                transparent
                                opacity={0.34}
                                side={THREE.DoubleSide}
                                depthWrite={false}
                            />
                        </mesh>
                        {Array.from({ length: 24 }).map((_, idx) => {
                            const ang = (idx / 24) * Math.PI * 2;
                            return (
                                <mesh
                                    key={idx}
                                    position={[Math.cos(ang) * 1.5, Math.sin(ang) * 1.5, 0]}
                                    rotation={[0, 0, ang]}
                                >
                                    <planeGeometry args={[0.09, 0.022]} />
                                    <meshBasicMaterial
                                        color={idx % 6 === 0 ? theme.accentColor : theme.secondaryColor}
                                        transparent
                                        opacity={idx % 6 === 0 ? 0.78 : 0.36}
                                        depthWrite={false}
                                    />
                                </mesh>
                            );
                        })}
                    </group>
                    <group ref={clockGearInnerRef}>
                        <mesh>
                            <ringGeometry args={[0.88, 0.91, 48]} />
                            <meshBasicMaterial
                                color={theme.primaryColor}
                                transparent
                                opacity={0.25}
                                side={THREE.DoubleSide}
                                depthWrite={false}
                            />
                        </mesh>
                    </group>
                </group>
            )}

            {/* 倾诉 (Tilt)：建筑感斜透视装饰导轨线 */}
            {themeId === 'tilt' && (
                <group position={[0, 0, -0.18]}>
                    <mesh position={[0, 0.24, 0]}>
                        <planeGeometry args={[3.4, 0.006]} />
                        <meshBasicMaterial color={theme.accentColor} transparent opacity={0.35} depthWrite={false} />
                    </mesh>
                    <mesh position={[0, -0.34, 0]}>
                        <planeGeometry args={[3.4, 0.004]} />
                        <meshBasicMaterial color={theme.secondaryColor} transparent opacity={0.22} depthWrite={false} />
                    </mesh>
                </group>
            )}

            {/* 当前活跃逐字辉光 / 灵魂出窍 3D 歌词行 */}
            {activeUnitsRaster && (
                <group scale={activeFitScale} position={[0, 0.04, 0.16]}>
                    <DioramaActiveUnitPlanes
                        units={activeUnitsRaster.units}
                        planes={unitPlanesRef.current}
                        primaryColor={theme.primaryColor}
                        accentColor={theme.accentColor || theme.primaryColor}
                    />
                </group>
            )}

            {/* 空状态欢迎横幅 */}
            {!activeUnitsRaster && fallbackBannerRaster && (
                <mesh position={[0, 0.04, 0]}>
                    <planeGeometry
                        args={[
                            Math.min(3.2, (fallbackBannerRaster.canvasWidthPx / DIORAMA_RASTER_FONT_PX) * 0.16),
                            (fallbackBannerRaster.canvasHeightPx / DIORAMA_RASTER_FONT_PX) * 0.16,
                        ]}
                    />
                    <meshBasicMaterial
                        map={fallbackBannerRaster.texture}
                        color={theme.primaryColor}
                        transparent
                        opacity={0.88}
                        depthWrite={false}
                    />
                </mesh>
            )}

            {/* 双语翻译 / 罗马音副字幕层 */}
            {translationRaster && (
                <mesh position={[0, -0.21, 0.08]}>
                    <planeGeometry
                        args={[
                            Math.min(2.8, (translationRaster.canvasWidthPx / translationRaster.fontPx) * 0.11 * lyricsFontScale),
                            (translationRaster.canvasHeightPx / translationRaster.fontPx) * 0.11 * lyricsFontScale,
                        ]}
                    />
                    <meshBasicMaterial
                        map={translationRaster.texture}
                        color={theme.accentColor || theme.secondaryColor}
                        transparent
                        opacity={0.86}
                        depthWrite={false}
                    />
                </mesh>
            )}

            {/* 前后上下文景深歌词行（按主题呈现不同 3D 空间排布） */}
            {neighborRasters.map(({ offset, key, raster }) => {
                const absOff = Math.abs(offset);
                const worldPerPx = (0.125 * lyricsFontScale) / raster.fontPx;
                const w = Math.min(3.2, raster.canvasWidthPx * worldPerPx);
                const h = raster.canvasHeightPx * worldPerPx;

                let posX = 0;
                let posY = -offset * 0.34;
                let posZ = -absOff * 0.35;
                let rotY = 0;
                let rotZ = 0;

                if (themeId === 'tilt') {
                    posX = offset * 0.24;
                    posY = -offset * 0.32;
                    posZ = -absOff * 0.28;
                } else if (themeId === 'pendolo') {
                    const ang = -offset * 0.26;
                    posX = Math.sin(ang) * 0.42;
                    posY = -offset * 0.34;
                    rotZ = ang * 0.35;
                } else if (themeId === 'cadenza') {
                    const arcAng = offset * 0.22;
                    posX = Math.sin(arcAng) * 0.52;
                    posZ = -(1 - Math.cos(arcAng)) * 1.2 - absOff * 0.22;
                    rotY = -arcAng * 0.6;
                }

                return (
                    <mesh key={key} position={[posX, posY, posZ]} rotation={[0, rotY, rotZ]}>
                        <planeGeometry args={[w, h]} />
                        <meshBasicMaterial
                            map={raster.texture}
                            color={offset < 0 ? theme.primaryColor : theme.secondaryColor}
                            transparent
                            opacity={Math.max(0.16, 0.52 - absOff * 0.15)}
                            depthWrite={false}
                        />
                    </mesh>
                );
            })}
        </group>
    );
};
