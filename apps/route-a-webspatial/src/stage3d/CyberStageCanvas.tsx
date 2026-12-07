import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { XR } from '@react-three/xr';
import { Text } from '@react-three/drei';
import { AudioTelemetry, LyricLine, TrackItem, WeatherAtmosphere } from '@player-core';
import { picoXRStore } from './xrStore';
import { AudioGalaxyParticles } from './AudioGalaxyParticles';
import { CurvedPlaylistShelf } from './CurvedPlaylistShelf';
import { SpatialLyricsWall } from './SpatialLyricsWall';

interface CyberStageCanvasProps {
  tracks: TrackItem[];
  activeTrack: TrackItem;
  lyrics: LyricLine[];
  telemetry: AudioTelemetry;
  weather: WeatherAtmosphere;
  mrPassthrough: boolean;
  onSelectTrack: (track: TrackItem) => void;
  onTogglePlay: () => void;
  onStepTrack: (dir: -1 | 1) => void;
}

/**
 * 近场 3D 全息播控条 (距离 0.82m, 俯角 -16°)：
 * 确保进入 Full Space WebXR 后无需退回 2D 页面，直接用眼动 Gaze + 捏合 Pinch 控制播放与退出！
 */
function NearFieldHologramDeck({
  activeTrack,
  telemetry,
  onTogglePlay,
  onStepTrack,
}: {
  activeTrack: TrackItem;
  telemetry: AudioTelemetry;
  onTogglePlay: () => void;
  onStepTrack: (dir: -1 | 1) => void;
}) {
  return (
    <group position={[0, 0.92, -0.82]} rotation={[-0.28, 0, 0]}>
      {/* 半透明空间底座 */}
      <mesh>
        <boxGeometry args={[0.92, 0.16, 0.016]} />
        <meshStandardMaterial
          color="#0f172a"
          emissive={activeTrack.palette.primary}
          emissiveIntensity={0.18}
          transparent
          opacity={0.78}
          roughness={0.2}
        />
      </mesh>

      {/* 上一首 */}
      <group position={[-0.22, 0, 0.014]}>
        <mesh onClick={() => onStepTrack(-1)}>
          <boxGeometry args={[0.11, 0.08, 0.012]} />
          <meshStandardMaterial color="#1e293b" />
        </mesh>
        <Text position={[0, 0, 0.01]} fontSize={0.032} color="#e2e8f0">
          ⏮ Prev
        </Text>
      </group>

      {/* 播放 / 暂停 */}
      <group position={[0, 0, 0.016]}>
        <mesh onClick={onTogglePlay}>
          <boxGeometry args={[0.18, 0.09, 0.016]} />
          <meshStandardMaterial
            color={activeTrack.palette.primary}
            emissive={activeTrack.palette.glow}
            emissiveIntensity={0.45}
          />
        </mesh>
        <Text position={[0, 0, 0.012]} fontSize={0.036} color="#ffffff">
          {telemetry.isPlaying ? '⏸ Pause' : '▶ Play'}
        </Text>
      </group>

      {/* 下一首 */}
      <group position={[0.19, 0, 0.014]}>
        <mesh onClick={() => onStepTrack(1)}>
          <boxGeometry args={[0.11, 0.08, 0.012]} />
          <meshStandardMaterial color="#1e293b" />
        </mesh>
        <Text position={[0, 0, 0.01]} fontSize={0.028} color="#e2e8f0">
          Next ⏭
        </Text>
      </group>

      {/* 退出全景 XR (在全景空间内直接注视捏合即可退回共享空间窗口) */}
      <group position={[0.33, 0, 0.014]}>
        <mesh onClick={() => void picoXRStore.getState().session?.end()}>
          <boxGeometry args={[0.11, 0.08, 0.012]} />
          <meshStandardMaterial color="#3f1d2e" />
        </mesh>
        <Text position={[0, 0, 0.01]} fontSize={0.026} color="#fda4af">
          Exit XR
        </Text>
      </group>
    </group>
  );
}

export function CyberStageCanvas({
  tracks,
  activeTrack,
  lyrics,
  telemetry,
  weather,
  mrPassthrough,
  onSelectTrack,
  onTogglePlay,
  onStepTrack,
}: CyberStageCanvasProps) {
  return (
    <div className="stage-canvas-layer">
      <Canvas
        gl={{ alpha: true, antialias: true, powerPreference: 'high-performance' }}
        camera={{ position: [0, 1.55, 0.35], fov: 65, near: 0.05, far: 80 }}
      >
        <XR store={picoXRStore}>
          {/* 空间舞台光效 */}
          <ambientLight intensity={0.65} />
          <pointLight
            position={[0, 2.6, -1.8]}
            intensity={2.2 + telemetry.bassEnergy * 2.4}
            color={activeTrack.palette.glow}
            distance={12}
          />
          <pointLight
            position={[-2.2, 1.5, -1.2]}
            intensity={1.4}
            color={activeTrack.palette.accent}
            distance={10}
          />

          {/* 1. 天球与 360° 音频/天气响应粒子场 */}
          <AudioGalaxyParticles
            telemetry={telemetry}
            palette={activeTrack.palette}
            weather={weather}
            mrPassthrough={mrPassthrough}
          />

          {/* 2. 远场 2.75m Folia Diorama 3D 悬浮动态歌词舞台 */}
          <SpatialLyricsWall
            lines={lyrics}
            telemetry={telemetry}
            palette={activeTrack.palette}
          />

          {/* 3. 中场 1.62m Mineradio 180° 弧形 3D 空间唱片架 */}
          <CurvedPlaylistShelf
            tracks={tracks}
            activeTrackId={activeTrack.id}
            telemetry={telemetry}
            onSelectTrack={onSelectTrack}
          />

          {/* 4. 近场 0.82m 空间全息播控条 (Full Space XR 内可直接眼手捏合控制) */}
          <NearFieldHologramDeck
            activeTrack={activeTrack}
            telemetry={telemetry}
            onTogglePlay={onTogglePlay}
            onStepTrack={onStepTrack}
          />

          {/* PC 桌面 / 共享空间模式下支持鼠标拖拽环视 360° 舞台 */}
          <OrbitControls
            target={[0, 1.5, -1.8]}
            enablePan={false}
            minDistance={0.2}
            maxDistance={2.8}
            maxPolarAngle={Math.PI * 0.72}
          />
        </XR>
      </Canvas>
    </div>
  );
}
