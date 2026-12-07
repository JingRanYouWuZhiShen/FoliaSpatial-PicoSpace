import { useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { Text } from '@react-three/drei';
import * as THREE from 'three';
import { AudioTelemetry, TrackItem } from '@player-core';

interface CurvedPlaylistShelfProps {
  tracks: TrackItem[];
  activeTrackId: string;
  telemetry: AudioTelemetry;
  onSelectTrack: (track: TrackItem) => void;
}

const SHELF_RADIUS = 1.62; // 中场黄金交互半径 1.62m
const ANGLE_STEP = 0.44;   // 每张专辑间隔 ~25°，5张覆盖 ~100° 舒适弧面

/**
 * Mineradio 风格 180° 弧形 3D 空间唱片架
 * 防眩晕设计铁律：选碟时平滑旋转唱片架 Group，绝对不劫持用户头显相机！
 */
export function CurvedPlaylistShelf({
  tracks,
  activeTrackId,
  telemetry,
  onSelectTrack,
}: CurvedPlaylistShelfProps) {
  const shelfGroupRef = useRef<THREE.Group>(null);
  const vinylDiscRef = useRef<THREE.Group>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const activeIndex = Math.max(
    0,
    tracks.findIndex((t) => t.id === activeTrackId)
  );

  // 目标旋转角：将当前选中的专辑平滑旋转至用户正前方 (角度 0)
  const targetGroupRotationY = -activeIndex * ANGLE_STEP;

  useFrame((_, delta) => {
    if (shelfGroupRef.current) {
      shelfGroupRef.current.rotation.y = THREE.MathUtils.damp(
        shelfGroupRef.current.rotation.y,
        targetGroupRotationY,
        5.2,
        delta
      );
    }
    if (vinylDiscRef.current && telemetry.isPlaying) {
      vinylDiscRef.current.rotation.z -= delta * 1.4;
    }
  });

  return (
    <group position={[0, 1.08, 0]}>
      <group ref={shelfGroupRef}>
        {tracks.map((track, idx) => {
          const angle = idx * ANGLE_STEP;
          const isSelected = track.id === activeTrackId;
          const isHovered = track.id === hoveredId;

          // 选中或眼动注视 (Gaze Hover) 时沿径向朝用户微浮，提供空间深度反馈
          const radialOffset = isSelected ? -0.16 : isHovered ? -0.09 : 0;
          const r = SHELF_RADIUS + radialOffset;

          const x = Math.sin(angle) * r;
          const z = -Math.cos(angle) * r;

          return (
            <group
              key={track.id}
              position={[x, isSelected ? 0.06 : 0, z]}
              rotation={[0, -angle, 0]}
            >
              {/* 立体专辑封面玻璃卡片 (支持 Gaze Hover + Hand Pinch Click) */}
              <mesh
                onPointerOver={(e) => {
                  e.stopPropagation();
                  setHoveredId(track.id);
                }}
                onPointerOut={() => setHoveredId((prev) => (prev === track.id ? null : prev))}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectTrack(track);
                }}
              >
                <boxGeometry args={[0.46, 0.46, 0.028]} />
                <meshStandardMaterial
                  color={track.palette.primary}
                  emissive={isSelected || isHovered ? track.palette.glow : track.palette.accent}
                  emissiveIntensity={
                    isSelected ? 0.65 + telemetry.bassEnergy * 0.55 : isHovered ? 0.45 : 0.16
                  }
                  roughness={0.22}
                  metalness={0.35}
                />
              </mesh>

              {/* 选中态悬浮旋转黑胶唱片 (从封套上方微露旋转) */}
              {isSelected && (
                <group ref={vinylDiscRef} position={[0, 0.16, -0.02]}>
                  <mesh rotation={[Math.PI / 2, 0, 0]}>
                    <cylinderGeometry args={[0.2, 0.2, 0.008, 36]} />
                    <meshStandardMaterial
                      color="#0f172a"
                      roughness={0.3}
                      metalness={0.8}
                    />
                  </mesh>
                  <mesh>
                    <ringGeometry args={[0.06, 0.19, 36]} />
                    <meshBasicMaterial
                      color={track.palette.glow}
                      side={THREE.DoubleSide}
                      transparent
                      opacity={0.75}
                    />
                  </mesh>
                </group>
              )}

              {/* 专辑标题与艺术家 MSDF 3D 标签（留足双行标题间距避免重叠） */}
              <Text
                position={[0, -0.28, 0.02]}
                fontSize={0.04}
                maxWidth={0.54}
                lineHeight={1.25}
                textAlign="center"
                color={isSelected ? '#ffffff' : '#cbd5e1'}
                anchorX="center"
                anchorY="top"
              >
                {track.title}
              </Text>
              <Text
                position={[0, -0.405, 0.02]}
                fontSize={0.027}
                maxWidth={0.5}
                textAlign="center"
                color={track.palette.glow}
                anchorX="center"
                anchorY="top"
              >
                {track.artist}
              </Text>
            </group>
          );
        })}
      </group>
    </group>
  );
}
