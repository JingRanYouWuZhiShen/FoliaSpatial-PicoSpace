import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Text } from '@react-three/drei';
import * as THREE from 'three';
import { AudioTelemetry, ColorMoodPalette, getActiveLyricState, LyricLine } from '@player-core';

interface SpatialLyricsWallProps {
  lines: LyricLine[];
  telemetry: AudioTelemetry;
  palette: ColorMoodPalette;
}

/**
 * Folia (Diorama 景深主题) 升维复刻：2.8m 远场 3D 悬浮逐字动态歌词舞台
 * 利用 MSDF 矢量文字 (troika-three-text) 在 PICO Space Pro 45 PPD Micro-OLED 上实现印刷级锐度
 */
export function SpatialLyricsWall({ lines, telemetry, palette }: SpatialLyricsWallProps) {
  const stageRef = useRef<THREE.Group>(null);

  const { activeIndex, lineProgress } = useMemo(
    () => getActiveLyricState(lines, telemetry.currentTime),
    [lines, telemetry.currentTime]
  );

  // 选取当前活跃行前后各 2 行构成 3D 景深歌词流
  const visibleSlice = useMemo(() => {
    const result: Array<{ line: LyricLine; relOffset: number }> = [];
    for (let offset = -2; offset <= 2; offset++) {
      const idx = activeIndex + offset;
      if (idx >= 0 && idx < lines.length) {
        result.push({ line: lines[idx], relOffset: offset });
      }
    }
    return result;
  }, [lines, activeIndex]);

  useFrame((state) => {
    if (!stageRef.current) return;
    // 随人声中频能量 (midEnergy) 产生细腻的空间呼吸感，高度抬升至 2.22m 彻底避开前景黑胶盘遮挡
    const breathe = Math.sin(state.clock.elapsedTime * 1.8) * 0.015 + telemetry.midEnergy * 0.035;
    stageRef.current.position.y = 2.22 + breathe;
  });

  return (
    <group ref={stageRef} position={[0, 2.22, -2.68]} rotation={[0.1, 0, 0]}>
      {visibleSlice.map(({ line, relOffset }) => {
        const isCurrent = relOffset === 0;
        const absOff = Math.abs(relOffset);

        // Folia Diorama Z-Depth 层次：当前句跃出至近景 (+0.32m)，上下文退入深空星雾
        const yPos = -relOffset * 0.24;
        const zPos = isCurrent ? 0.32 : -absOff * 0.22;
        const opacity = isCurrent ? 1.0 : Math.max(0.18, 0.56 - absOff * 0.18);
        const fontSize = isCurrent ? 0.135 : 0.082;

        return (
          <group key={line.index} position={[0, yPos, zPos]}>
            <Text
              fontSize={fontSize}
              maxWidth={3.4}
              textAlign="center"
              anchorX="center"
              anchorY="middle"
              color={isCurrent ? '#ffffff' : '#94a3b8'}
              fillOpacity={opacity}
              outlineWidth={isCurrent ? 0.004 : 0}
              outlineColor={palette.glow}
            >
              {line.text}
            </Text>

            {/* 双语副歌词翻译 + 逐字进度流光条 */}
            {isCurrent && (
              <group position={[0, -0.12, 0]}>
                {line.subText && (
                  <Text
                    fontSize={0.056}
                    maxWidth={3.0}
                    textAlign="center"
                    anchorX="center"
                    anchorY="middle"
                    color={palette.glow}
                    fillOpacity={0.9}
                  >
                    {line.subText}
                  </Text>
                )}

                {/* 卡拉 OK 实时行内演唱进度光带 */}
                <mesh position={[0, -0.065, 0]}>
                  <planeGeometry args={[1.6, 0.008]} />
                  <meshBasicMaterial color="#1e293b" transparent opacity={0.6} />
                </mesh>
                <mesh position={[-0.8 + 0.8 * lineProgress, -0.065, 0.002]}>
                  <planeGeometry args={[Math.max(0.02, 1.6 * lineProgress), 0.012]} />
                  <meshBasicMaterial color={palette.glow} />
                </mesh>
              </group>
            )}
          </group>
        );
      })}
    </group>
  );
}
