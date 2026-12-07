import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { AudioTelemetry, ColorMoodPalette, WeatherAtmosphere } from '@player-core';

interface AudioGalaxyParticlesProps {
  telemetry: AudioTelemetry;
  palette: ColorMoodPalette;
  weather: WeatherAtmosphere;
  mrPassthrough: boolean;
}

const PARTICLE_COUNT = 1600;

export function AudioGalaxyParticles({
  telemetry,
  palette,
  weather,
  mrPassthrough,
}: AudioGalaxyParticlesProps) {
  const pointsRef = useRef<THREE.Points>(null);
  const skyMatRef = useRef<THREE.MeshBasicMaterial>(null);

  const { basePositions, phases, speeds } = useMemo(() => {
    const pos = new Float32Array(PARTICLE_COUNT * 3);
    const ph = new Float32Array(PARTICLE_COUNT);
    const sp = new Float32Array(PARTICLE_COUNT);

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      // 360° 环形球壳分布 (半径 2.4m ~ 15m)，避开用户贴脸中心防止视觉干扰
      const theta = Math.random() * Math.PI * 2;
      const r = 2.4 + Math.random() * 12.6;
      const y = -1.5 + Math.random() * 9.5;

      pos[i * 3] = Math.cos(theta) * r;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = Math.sin(theta) * r;

      ph[i] = Math.random() * Math.PI * 2;
      sp[i] = 0.4 + Math.random() * 1.1;
    }

    return { basePositions: pos, phases: ph, speeds: sp };
  }, []);

  const livePositions = useMemo(() => new Float32Array(basePositions), [basePositions]);

  useFrame((state, delta) => {
    const pts = pointsRef.current;
    if (!pts) return;

    const t = state.clock.elapsedTime;
    const bass = telemetry.bassEnergy;
    const treble = telemetry.trebleEnergy;
    const geom = pts.geometry;
    const attr = geom.getAttribute('position') as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;

    if (weather.particleMode === 'orbit-galaxy') {
      // Mineradio 银河星环：绕用户缓慢公转 + 低频呼吸扩张
      pts.rotation.y += delta * (0.045 + bass * 0.16);
      const pulse = 1 + bass * 0.14;
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const ix = i * 3;
        arr[ix] = basePositions[ix] * pulse;
        arr[ix + 1] = basePositions[ix + 1] + Math.sin(t * speeds[i] + phases[i]) * 0.18;
        arr[ix + 2] = basePositions[ix + 2] * pulse;
      }
    } else if (weather.particleMode === 'falling-rain') {
      // 霓虹微雨：垂直空间落雨，低频加速雨势
      const fallStep = delta * (4.8 + bass * 3.5);
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const ix = i * 3;
        let nextY = arr[ix + 1] - fallStep * speeds[i];
        if (nextY < -1.5) nextY = 8.0;
        arr[ix] = basePositions[ix];
        arr[ix + 1] = nextY;
        arr[ix + 2] = basePositions[ix + 2];
      }
    } else if (weather.particleMode === 'drifting-snow') {
      // 极光落雪：轻柔正弦横向飘舞
      const snowStep = delta * (0.85 + bass * 0.6);
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const ix = i * 3;
        let nextY = arr[ix + 1] - snowStep * speeds[i];
        if (nextY < -1.5) nextY = 8.0;
        arr[ix] = basePositions[ix] + Math.sin(t * 0.8 + phases[i]) * 0.35;
        arr[ix + 1] = nextY;
        arr[ix + 2] = basePositions[ix + 2] + Math.cos(t * 0.7 + phases[i]) * 0.35;
      }
    } else {
      // 晴空流光：萤火粒子缓慢向上升腾
      const riseStep = delta * (0.7 + treble * 1.4);
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const ix = i * 3;
        let nextY = arr[ix + 1] + riseStep * speeds[i];
        if (nextY > 8.0) nextY = -1.4;
        arr[ix] = basePositions[ix] + Math.sin(t + phases[i]) * 0.22;
        arr[ix + 1] = nextY;
        arr[ix + 2] = basePositions[ix + 2];
      }
    }

    attr.needsUpdate = true;

    if (skyMatRef.current) {
      skyMatRef.current.color.lerp(new THREE.Color(palette.backgroundDeep), 0.05);
    }
  });

  return (
    <group>
      {/* 全景 VR 模式下渲染 Folia 情绪深空天球；MR 透视模式下隐藏天球露出真实房间 */}
      {!mrPassthrough && (
        <mesh>
          <sphereGeometry args={[32, 32, 24]} />
          <meshBasicMaterial ref={skyMatRef} color={palette.backgroundDeep} side={THREE.BackSide} />
        </mesh>
      )}

      {/* 地面空间声学网格环 (给用户在 3D 空间提供稳定地平线参考，进一步消除 VR 眩晕) */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.01, 0]}>
        <ringGeometry args={[1.2, 4.6, 64]} />
        <meshBasicMaterial
          color={palette.primary}
          transparent
          opacity={0.08 + telemetry.bassEnergy * 0.14}
          side={THREE.DoubleSide}
        />
      </mesh>

      {/* 360° 音频/天气响应粒子场 (单批次 Points + Additive Blending，稳锁双目 8K 90FPS) */}
      <points ref={pointsRef}>
        <bufferGeometry>
          <bufferAttribute
            attach="attributes-position"
            args={[livePositions, 3]}
            count={PARTICLE_COUNT}
            array={livePositions}
            itemSize={3}
          />
        </bufferGeometry>
        <pointsMaterial
          color={weather.particleColor}
          size={weather.particleMode === 'falling-rain' ? 0.045 : 0.065 + telemetry.trebleEnergy * 0.04}
          transparent
          opacity={0.78}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
          sizeAttenuation
        />
      </points>
    </group>
  );
}
