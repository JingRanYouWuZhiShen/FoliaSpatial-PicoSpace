/**
 * 跨路线共享核心类型契约 (Route A: WebSpatial/WebXR <---> Route B: PICO Spatial SDK Kotlin)
 * 注意：此模块严禁引入 DOM / React / Three.js 依赖，确保路线 B 可直接复用或通过 JSBridge 对接。
 */

export type SpatialAudioMode = 'head-locked' | 'hrtf-stage';

export type WeatherPresetId = 'cyber-night' | 'neon-rain' | 'aurora-snow' | 'solar-breeze';

export interface ColorMoodPalette {
  primary: string;
  accent: string;
  glow: string;
  backgroundDeep: string;
}

export interface LyricWord {
  text: string;
  startTime: number;
  endTime: number;
}

export interface LyricLine {
  index: number;
  time: number;
  endTime: number;
  text: string;
  subText?: string;
  words: LyricWord[];
}

export interface TrackItem {
  id: string;
  title: string;
  artist: string;
  album: string;
  bpm: number;
  duration: number;
  /** 本地导入或网络流 URL；为空时使用内置 Web Audio 实时合成器音轨以便开箱联调 */
  audioUrl?: string;
  synthPreset?: 'nebula-pulse' | 'rainy-neon' | 'polar-crystal' | 'solar-horizon' | 'deep-cosmos';
  palette: ColorMoodPalette;
  lrcContent: string;
}

export interface AudioTelemetry {
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  /** 20Hz - 140Hz 低频能量 (0.0 ~ 1.0)，用于驱动银河粒子呼吸与黑胶底座脉动 */
  bassEnergy: number;
  /** 140Hz - 2000Hz 中频人声能量 (0.0 ~ 1.0)，用于驱动 Folia 3D 歌词微浮辉光 */
  midEnergy: number;
  /** 2000Hz - 16000Hz 高频空气感能量 (0.0 ~ 1.0)，用于驱动星尘闪烁 */
  trebleEnergy: number;
  spatialMode: SpatialAudioMode;
  /** HRTF 空间舞台主声源水平方位角 (-90° 左耳 ~ 0° 正前舞台 ~ +90° 右耳) */
  sourceAzimuthDeg: number;
  /** 天气环境白噪音开关 */
  weatherAmbientEnabled: boolean;
}

export interface WeatherAtmosphere {
  id: WeatherPresetId;
  label: string;
  icon: string;
  description: string;
  temperatureC?: number;
  particleMode: 'orbit-galaxy' | 'falling-rain' | 'drifting-snow' | 'rising-fireflies';
  particleColor: string;
  fogColor: string;
  ambientSoundType: 'none' | 'rain' | 'wind' | 'breeze';
}

/**
 * 预留给路线 B (PICO Spatial SDK Kotlin SpatialActivity + Media3 ExoPlayer) 的原生桥接接口
 */
export interface PicoNativeSpatialBridge {
  getPlatformVersion(): string;
  openVolumetricTurntable(trackId: string): Promise<boolean>;
  openFullSpaceStage(style: 'Mixed' | 'Full'): Promise<boolean>;
  onNativeAudioTelemetry(callback: (telemetry: AudioTelemetry) => void): () => void;
}
