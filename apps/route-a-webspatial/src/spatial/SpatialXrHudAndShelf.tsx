import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import type { MotionValue } from 'framer-motion';
import * as THREE from 'three';
import type { SongResult, Theme } from '../types';
import { getSongArtistLabel, getSongCoverUrl } from '../services/onlineMusic/songMetadata';
import { SpatialInteractiveMesh } from './SpatialXrInputSystem';
import {
    SPATIAL_STAGE_THEMES,
    type SpatialComfortMode,
    type SpatialStageThemeId,
} from './usePicoSpatialStore';

// src/spatial/SpatialXrHudAndShelf.tsx
// 全景 WebXR 内部近场 0.85m 眼动+捏合 (Gaze + Pinch) 全息播控台 & 左右侧翼弧形 3D 队列选歌架。
// 所有文字使用离线 Canvas2D 高清纹理生成，彻底摆脱外部网络字体依赖，完美支持中日英与图标。

function createLabelTexture(
    text: string,
    options: {
        widthPx?: number;
        heightPx?: number;
        fontPx?: number;
        color?: string;
        weight?: number;
    } = {},
): THREE.CanvasTexture {
    const widthPx = options.widthPx ?? 512;
    const heightPx = options.heightPx ?? 96;
    const fontPx = options.fontPx ?? 42;
    const color = options.color ?? '#ffffff';
    const weight = options.weight ?? 600;

    const canvas = document.createElement('canvas');
    canvas.width = widthPx;
    canvas.height = heightPx;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, widthPx, heightPx);
    ctx.font = `${weight} ${fontPx}px "Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif`;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const maxTextWidth = widthPx - 28;
    let display = text;
    if (ctx.measureText(display).width > maxTextWidth) {
        while (display.length > 2 && ctx.measureText(`${display}…`).width > maxTextWidth) {
            display = display.slice(0, -1);
        }
        display = `${display}…`;
    }
    ctx.fillText(display, widthPx / 2, heightPx / 2);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
}

const useCanvasLabel = (
    text: string,
    widthPx = 512,
    heightPx = 96,
    fontPx = 40,
    color = '#f8fafc',
    weight = 600,
): THREE.CanvasTexture => {
    const tex = useMemo(
        () => createLabelTexture(text, { widthPx, heightPx, fontPx, color, weight }),
        [text, widthPx, heightPx, fontPx, color, weight],
    );
    useEffect(() => () => tex.dispose(), [tex]);
    return tex;
};

interface SpatialButton3DProps {
    position: [number, number, number];
    size: [number, number, number];
    label: string;
    active?: boolean;
    danger?: boolean;
    accentColor: string;
    onClick: () => void;
    fontPx?: number;
    widthPx?: number;
}

const SpatialButton3D: React.FC<SpatialButton3DProps> = ({
    position,
    size,
    label,
    active = false,
    danger = false,
    accentColor,
    onClick,
    fontPx = 38,
    widthPx = 360,
}) => {
    const [hovered, setHovered] = useState(false);
    const labelTex = useCanvasLabel(
        label,
        widthPx,
        96,
        fontPx,
        danger ? '#fecdd3' : active || hovered ? '#ffffff' : '#e2e8f0',
        active ? 700 : 600,
    );

    const baseColor = danger
        ? hovered ? '#881337' : '#4c0519'
        : active
            ? accentColor
            : hovered
                ? '#334155'
                : '#1e293b';

    return (
        <group position={[position[0], position[1], position[2] + (hovered ? 0.012 : 0)]}>
            <SpatialInteractiveMesh
                onSpatialClick={onClick}
                onSpatialHoverChange={setHovered}
            >
                <boxGeometry args={size} />
                <meshStandardMaterial
                    color={baseColor}
                    emissive={active || hovered ? (danger ? '#fb7185' : accentColor) : '#000000'}
                    emissiveIntensity={active ? 0.52 : hovered ? 0.36 : 0}
                    roughness={0.28}
                    metalness={0.2}
                    transparent
                    opacity={0.92}
                />
            </SpatialInteractiveMesh>
            <mesh position={[0, 0, size[2] / 2 + 0.002]}>
                <planeGeometry args={[size[0] * 0.94, size[1] * 0.76]} />
                <meshBasicMaterial map={labelTex} transparent depthWrite={false} />
            </mesh>
        </group>
    );
};

interface QueueAlbumCard3DProps {
    song: SongResult;
    angle: number;
    radius: number;
    isCurrent: boolean;
    accentColor: string;
    primaryColor: string;
    onSelect: () => void;
}

const QueueAlbumCard3D: React.FC<QueueAlbumCard3DProps> = ({
    song,
    angle,
    radius,
    isCurrent,
    accentColor,
    primaryColor,
    onSelect,
}) => {
    const [hovered, setHovered] = useState(false);
    const [coverTex, setCoverTex] = useState<THREE.Texture | null>(null);

    const coverUrl = getSongCoverUrl(song) || null;
    useEffect(() => {
        if (!coverUrl) {
            setCoverTex(null);
            return undefined;
        }
        let cancelled = false;
        const loader = new THREE.TextureLoader();
        loader.setCrossOrigin('anonymous');
        loader.load(
            coverUrl,
            (loaded) => {
                if (cancelled) {
                    loaded.dispose();
                    return;
                }
                loaded.colorSpace = THREE.SRGBColorSpace;
                setCoverTex(loaded);
            },
            undefined,
            () => {
                if (!cancelled) setCoverTex(null);
            },
        );
        return () => {
            cancelled = true;
        };
    }, [coverUrl]);

    useEffect(() => () => {
        coverTex?.dispose();
    }, [coverTex]);

    const artistText = getSongArtistLabel(song);
    const titleTex = useCanvasLabel(song.name || 'Untitled', 420, 72, 34, isCurrent ? '#ffffff' : '#cbd5e1', 700);
    const artistTex = useCanvasLabel(artistText || 'Local Hi-Fi', 420, 64, 26, accentColor, 500);

    const r = radius + (isCurrent ? -0.14 : hovered ? -0.09 : 0);
    const x = Math.sin(angle) * r;
    const z = -Math.cos(angle) * r;

    return (
        <group position={[x, isCurrent ? 0.05 : 0, z]} rotation={[0, -angle, 0]}>
            <SpatialInteractiveMesh
                onSpatialClick={onSelect}
                onSpatialHoverChange={setHovered}
            >
                <boxGeometry args={[0.36, 0.36, 0.022]} />
                <meshStandardMaterial
                    color={coverTex ? '#ffffff' : primaryColor}
                    map={coverTex}
                    emissive={isCurrent || hovered ? accentColor : '#0f172a'}
                    emissiveIntensity={isCurrent ? 0.38 : hovered ? 0.28 : 0.08}
                    roughness={0.26}
                    metalness={0.25}
                />
            </SpatialInteractiveMesh>

            <mesh position={[0, -0.23, 0.015]}>
                <planeGeometry args={[0.42, 0.072]} />
                <meshBasicMaterial map={titleTex} transparent depthWrite={false} />
            </mesh>
            <mesh position={[0, -0.295, 0.015]}>
                <planeGeometry args={[0.4, 0.058]} />
                <meshBasicMaterial map={artistTex} transparent depthWrite={false} />
            </mesh>
        </group>
    );
};

export interface SpatialXrHudAndShelfProps {
    theme: Theme;
    songTitle?: string | null;
    songArtist?: string | null;
    paused: boolean;
    currentTime: MotionValue<number>;
    duration: number;
    spatialTheme: SpatialStageThemeId;
    comfortMode: SpatialComfortMode;
    queue: SongResult[];
    currentSongId?: string | number | null;
    onTogglePlay: () => void;
    onPrevTrack: () => void;
    onNextTrack: () => void;
    onSeekRatio: (ratio01: number) => void;
    onSelectSpatialTheme: (themeId: SpatialStageThemeId) => void;
    onToggleComfortMode: () => void;
    onSelectSong: (song: SongResult) => void;
    onExitXr: () => void;
}

export const SpatialXrHudAndShelf: React.FC<SpatialXrHudAndShelfProps> = ({
    theme,
    songTitle,
    songArtist,
    paused,
    currentTime,
    duration,
    spatialTheme,
    comfortMode,
    queue,
    currentSongId,
    onTogglePlay,
    onPrevTrack,
    onNextTrack,
    onSeekRatio,
    onSelectSpatialTheme,
    onToggleComfortMode,
    onSelectSong,
    onExitXr,
}) => {
    const accent = theme.accentColor || theme.primaryColor || '#38bdf8';
    const progressFillRef = useRef<THREE.Mesh>(null);

    const headerLabel = songTitle
        ? `${songTitle}${songArtist ? ` · ${songArtist}` : ''}`
        : 'Folia Spatial · PICO Space Pro 全景剧场';
    const headerTex = useCanvasLabel(headerLabel, 860, 84, 34, '#f8fafc', 700);

    useFrame(() => {
        const fill = progressFillRef.current;
        if (!fill) return;
        const dur = Math.max(1, duration || 1);
        const ratio = Math.min(1, Math.max(0.01, currentTime.get() / dur));
        fill.scale.x = ratio;
        fill.position.x = -0.44 + 0.44 * ratio;
    });

    // 取当前播放歌曲附近的最多 8 首歌曲，对称分布在左右两侧弧形架 (-72°~-30° & +30°~+72°)，绝不遮挡正前歌词舞台！
    const shelfEntries = useMemo(() => {
        if (!queue || queue.length === 0) return [];
        const currentIdx = Math.max(0, queue.findIndex(s => String(s.id) === String(currentSongId)));
        const windowSongs: SongResult[] = [];
        const count = Math.min(8, queue.length);
        const start = Math.max(0, Math.min(currentIdx - Math.floor(count / 2), queue.length - count));
        for (let i = 0; i < count; i += 1) {
            windowSongs.push(queue[start + i]);
        }
        const wingAngles = [-1.18, -0.92, -0.66, -0.42, 0.42, 0.66, 0.92, 1.18];
        return windowSongs.map((song, i) => ({
            song,
            angle: wingAngles[i] ?? (i - 3.5) * 0.28,
        }));
    }, [queue, currentSongId]);

    return (
        <group>
            {/* 1. 近场 0.85m 黄金操控角 (-18°) 空间全息播控台 */}
            <group position={[0, 0.94, -0.85]} rotation={[-0.31, 0, 0]}>
                {/* 半透明空间毛玻璃主基板 */}
                <mesh position={[0, 0, 0]}>
                    <boxGeometry args={[1.08, 0.34, 0.016]} />
                    <meshStandardMaterial
                        color="#090d1c"
                        emissive={theme.primaryColor}
                        emissiveIntensity={0.12}
                        roughness={0.22}
                        metalness={0.18}
                        transparent
                        opacity={0.84}
                    />
                </mesh>

                {/* 顶部曲目名称 */}
                <mesh position={[0, 0.125, 0.011]}>
                    <planeGeometry args={[0.96, 0.056]} />
                    <meshBasicMaterial map={headerTex} transparent depthWrite={false} />
                </mesh>

                {/* 可点击跳转的 3D 进度光带 (3 段热区快速跳转 20% / 50% / 80%) */}
                <group position={[0, 0.072, 0.011]}>
                    <mesh>
                        <planeGeometry args={[0.88, 0.012]} />
                        <meshBasicMaterial color="#1e293b" transparent opacity={0.85} />
                    </mesh>
                    <mesh ref={progressFillRef} position={[-0.43, 0, 0.002]}>
                        <planeGeometry args={[0.88, 0.016]} />
                        <meshBasicMaterial color={accent} />
                    </mesh>
                    {[-0.3, 0, 0.3].map((xOff, idx) => (
                        <SpatialInteractiveMesh
                            key={idx}
                            position={[xOff, 0, 0.003]}
                            onSpatialClick={() => onSeekRatio(0.2 + idx * 0.3)}
                        >
                            <planeGeometry args={[0.28, 0.032]} />
                            <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                        </SpatialInteractiveMesh>
                    ))}
                </group>

                {/* 中排：主播放控制 + 防眩晕运镜切换 + 退出全景 XR */}
                <SpatialButton3D
                    position={[-0.38, 0.005, 0.014]}
                    size={[0.14, 0.072, 0.014]}
                    label="⏮ 上一首"
                    accentColor={accent}
                    onClick={onPrevTrack}
                    fontPx={32}
                />
                <SpatialButton3D
                    position={[-0.19, 0.005, 0.016]}
                    size={[0.19, 0.078, 0.016]}
                    label={paused ? '▶ 播放' : '⏸ 暂停'}
                    active={!paused}
                    accentColor={accent}
                    onClick={onTogglePlay}
                    fontPx={36}
                />
                <SpatialButton3D
                    position={[0.0, 0.005, 0.014]}
                    size={[0.14, 0.072, 0.014]}
                    label="下一首 ⏭"
                    accentColor={accent}
                    onClick={onNextTrack}
                    fontPx={32}
                />
                <SpatialButton3D
                    position={[0.2, 0.005, 0.014]}
                    size={[0.21, 0.072, 0.014]}
                    label={comfortMode === 'glide' ? '🌊 反向流淌' : '⚓ 零移定轴'}
                    active={comfortMode === 'glide'}
                    accentColor={accent}
                    onClick={onToggleComfortMode}
                    fontPx={30}
                />
                <SpatialButton3D
                    position={[0.41, 0.005, 0.014]}
                    size={[0.16, 0.072, 0.014]}
                    label="退出 XR"
                    danger
                    accentColor={accent}
                    onClick={onExitXr}
                    fontPx={32}
                />

                {/* 底排：Folia 5 大全景 3D 空间歌词主题一键切换 */}
                {SPATIAL_STAGE_THEMES.map((item, idx) => {
                    const x = -0.39 + idx * 0.195;
                    return (
                        <SpatialButton3D
                            key={item.id}
                            position={[x, -0.098, 0.014]}
                            size={[0.18, 0.064, 0.012]}
                            label={item.label}
                            active={spatialTheme === item.id}
                            accentColor={accent}
                            onClick={() => onSelectSpatialTheme(item.id)}
                            fontPx={28}
                            widthPx={320}
                        />
                    );
                })}
            </group>

            {/* 2. 中场 1.78m 左右侧翼弧形 3D 播放队列架 (眼动注视微浮 + 双指捏合切歌) */}
            {shelfEntries.length > 0 && (
                <group position={[0, 1.18, 0]}>
                    {shelfEntries.map(({ song, angle }) => (
                        <QueueAlbumCard3D
                            key={String(song.id)}
                            song={song}
                            angle={angle}
                            radius={1.78}
                            isCurrent={String(song.id) === String(currentSongId)}
                            accentColor={accent}
                            primaryColor={theme.primaryColor}
                            onSelect={() => onSelectSong(song)}
                        />
                    ))}
                </group>
            )}
        </group>
    );
};
