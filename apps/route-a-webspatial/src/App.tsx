import { CSSProperties, useEffect, useMemo, useState } from 'react';
import {
  AudioTelemetry,
  DEMO_TRACK_CATALOG,
  fetchLiveWeatherAtmosphere,
  parseLyrics,
  sharedAudioEngine,
  TrackItem,
  WEATHER_PRESETS,
  WeatherAtmosphere,
  WeatherPresetId,
} from '@player-core';
import { CyberStageCanvas } from './stage3d/CyberStageCanvas';
import { SpatialControlDeck } from './components/SpatialControlDeck';
import { EmulatorDebugDrawer } from './components/EmulatorDebugDrawer';

const INITIAL_TELEMETRY: AudioTelemetry = {
  isPlaying: false,
  currentTime: 0,
  duration: DEMO_TRACK_CATALOG[0].duration,
  bassEnergy: 0,
  midEnergy: 0,
  trebleEnergy: 0,
  spatialMode: 'hrtf-stage',
  sourceAzimuthDeg: 0,
  weatherAmbientEnabled: false,
};

export function App() {
  const [tracks, setTracks] = useState<TrackItem[]>(DEMO_TRACK_CATALOG);
  const [activeTrack, setActiveTrack] = useState<TrackItem>(DEMO_TRACK_CATALOG[0]);
  const [telemetry, setTelemetry] = useState<AudioTelemetry>(INITIAL_TELEMETRY);
  const [weather, setWeather] = useState<WeatherAtmosphere>(WEATHER_PRESETS['cyber-night']);
  const [mrPassthrough, setMrPassthrough] = useState<boolean>(false);
  const [debugOpen, setDebugOpen] = useState<boolean>(() =>
    new URLSearchParams(window.location.search).has('pico_debug')
  );
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // 初始化音频引擎订阅
  useEffect(() => {
    sharedAudioEngine.loadTrack(DEMO_TRACK_CATALOG[0], false);
    return sharedAudioEngine.subscribe(setTelemetry);
  }, []);

  // 解析当前曲目的逐字/双语歌词
  const parsedLyrics = useMemo(
    () => parseLyrics(activeTrack.lrcContent, telemetry.duration || activeTrack.duration),
    [activeTrack.lrcContent, activeTrack.duration, telemetry.duration]
  );

  const handleSelectTrack = (track: TrackItem) => {
    setActiveTrack(track);
    sharedAudioEngine.loadTrack(track, true);
  };

  const handleStepTrack = (dir: -1 | 1) => {
    const idx = tracks.findIndex((t) => t.id === activeTrack.id);
    const nextIdx = (idx + dir + tracks.length) % tracks.length;
    handleSelectTrack(tracks[nextIdx]);
  };

  const handleSelectWeatherPreset = (presetId: WeatherPresetId) => {
    const next = WEATHER_PRESETS[presetId];
    setWeather(next);
    if (telemetry.weatherAmbientEnabled) {
      sharedAudioEngine.setWeatherAmbient(true, next.ambientSoundType);
    }
  };

  const handleSyncLiveWeather = async () => {
    try {
      setStatusMessage('正在从 Open-Meteo 同步实时气象数据...');
      const live = await fetchLiveWeatherAtmosphere();
      setWeather(live);
      if (telemetry.weatherAmbientEnabled) {
        sharedAudioEngine.setWeatherAmbient(true, live.ambientSoundType);
      }
      setStatusMessage(`已同步实时天气: ${live.description}`);
    } catch (err) {
      setStatusMessage(`实时天气拉取失败，保持本地预设 (${(err as Error).message})`);
    }
  };

  const handleToggleWeatherAmbient = () => {
    const nextEnabled = !telemetry.weatherAmbientEnabled;
    // 若当前在无白噪音的星夜模式开启环境音，默认赋予轻柔雨声氛围
    const soundType =
      weather.ambientSoundType === 'none' ? 'rain' : weather.ambientSoundType;
    sharedAudioEngine.setWeatherAmbient(nextEnabled, soundType);
  };

  const handleImportLocalFiles = async (fileList: FileList) => {
    const files = Array.from(fileList);
    const audioFiles = files.filter((f) => f.type.startsWith('audio/') || /\.(mp3|flac|wav|ogg|m4a)$/i.test(f.name));
    const lrcFile = files.find((f) => /\.lrc$/i.test(f.name));

    let importedLrc = '';
    if (lrcFile) {
      importedLrc = await lrcFile.text();
    }

    if (audioFiles.length === 0 && importedLrc) {
      // 仅导入了歌词文件：替换当前曲目的歌词时间轴
      const updated: TrackItem = { ...activeTrack, lrcContent: importedLrc };
      setTracks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      setActiveTrack(updated);
      setStatusMessage(`已为《${activeTrack.title}》挂载外部歌词 ${lrcFile?.name}`);
      return;
    }

    const newItems: TrackItem[] = audioFiles.map((file, i) => {
      const baseName = file.name.replace(/\.[^.]+$/, '');
      const url = URL.createObjectURL(file);
      return {
        id: `local-${Date.now()}-${i}`,
        title: baseName,
        artist: 'Local Hi-Fi Library',
        album: 'PICO Local Storage',
        bpm: 110,
        duration: 240,
        audioUrl: url,
        palette: {
          primary: '#22d3ee',
          accent: '#f472b6',
          glow: '#38bdf8',
          backgroundDeep: '#070b1d',
        },
        lrcContent:
          importedLrc ||
          `[00:00.00]🎵 正在播放本地音频: ${baseName} // Local Audio Stream\n[00:06.00]可同时选择同名 .lrc 文件导入逐字歌词时间轴 // Import .lrc anytime`,
      };
    });

    if (newItems.length > 0) {
      setTracks((prev) => [...prev, ...newItems]);
      handleSelectTrack(newItems[0]);
      setStatusMessage(`已成功导入 ${newItems.length} 首本地音频并上架至 3D 弧形唱片架！`);
    }
  };

  // 将当前曲目的 Folia 情绪色板同步到全局空间毛玻璃 CSS 变量
  const themeStyle = {
    '--theme-primary': activeTrack.palette.primary,
    '--theme-accent': activeTrack.palette.accent,
    '--theme-glow': activeTrack.palette.glow,
    '--theme-deep': activeTrack.palette.backgroundDeep,
  } as CSSProperties;

  return (
    <div
      className={`app-shell ${mrPassthrough ? 'mr-passthrough-preview' : ''}`}
      style={themeStyle}
    >
      {/* 顶部空间状态栏：品牌 + Mineradio 天气电台切换 + PICO 模拟器联调入口 */}
      <header className="spatial-topbar">
        <div className="spatial-glass-pill" enable-xr="">
          <span className="brand-dot" />
          <strong style={{ fontSize: '0.9rem' }}>CyberMusic Spatial</strong>
          <span style={{ fontSize: '0.75rem', color: '#94a3b8' }}>Route A · PICO OS 6</span>
        </div>

        <div className="spatial-glass-pill weather-pills" enable-xr="">
          {(Object.keys(WEATHER_PRESETS) as WeatherPresetId[]).map((pid) => {
            const preset = WEATHER_PRESETS[pid];
            return (
              <button
                key={pid}
                className={`pill-btn ${weather.id === pid ? 'active' : ''}`}
                onClick={() => handleSelectWeatherPreset(pid)}
                title={preset.description}
              >
                {preset.icon} {preset.label}
              </button>
            );
          })}
          <button className="pill-btn" onClick={handleSyncLiveWeather} title="从 Open-Meteo 同步所在地实时气象">
            📍 实时气象
          </button>
        </div>

        <div className="spatial-glass-pill" enable-xr="">
          <button
            className={`pill-btn ${debugOpen ? 'active' : ''}`}
            onClick={() => setDebugOpen((v) => !v)}
          >
            🛠️ PICO 联调面板
          </button>
        </div>
      </header>

      {/* PICO Emulator 实时联调抽屉 */}
      {debugOpen && (
        <EmulatorDebugDrawer
          telemetry={telemetry}
          statusMessage={statusMessage}
          onChangeAzimuth={(deg) => sharedAudioEngine.setSourceAzimuth(deg)}
          onClose={() => setDebugOpen(false)}
        />
      )}

      {/* 核心全景 3D WebXR 舞台 (银河/天气粒子 + Folia 3D 歌词墙 + Mineradio 180° 弧形唱片架 + 近场全息播控条) */}
      <CyberStageCanvas
        tracks={tracks}
        activeTrack={activeTrack}
        lyrics={parsedLyrics}
        telemetry={telemetry}
        weather={weather}
        mrPassthrough={mrPassthrough}
        onSelectTrack={handleSelectTrack}
        onTogglePlay={() => sharedAudioEngine.togglePlay()}
        onStepTrack={handleStepTrack}
      />

      {/* 近场 WebSpatial 毛玻璃主控台 */}
      <SpatialControlDeck
        activeTrack={activeTrack}
        telemetry={telemetry}
        mrPassthrough={mrPassthrough}
        onTogglePlay={() => sharedAudioEngine.togglePlay()}
        onStepTrack={handleStepTrack}
        onSeek={(sec) => sharedAudioEngine.seek(sec)}
        onChangeSpatialMode={(mode) => sharedAudioEngine.setSpatialMode(mode)}
        onToggleWeatherAmbient={handleToggleWeatherAmbient}
        onToggleMrPreview={() => setMrPassthrough((v) => !v)}
        onImportLocalFiles={handleImportLocalFiles}
        onXrError={(msg) => {
          setStatusMessage(msg);
          setDebugOpen(true);
        }}
      />
    </div>
  );
}
