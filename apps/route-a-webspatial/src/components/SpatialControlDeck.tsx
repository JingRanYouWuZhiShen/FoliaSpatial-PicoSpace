import { ChangeEvent, useRef } from 'react';
import { AudioTelemetry, SpatialAudioMode, TrackItem } from '@player-core';
import { picoXRStore } from '../stage3d/xrStore';

interface SpatialControlDeckProps {
  activeTrack: TrackItem;
  telemetry: AudioTelemetry;
  mrPassthrough: boolean;
  onTogglePlay: () => void;
  onStepTrack: (dir: -1 | 1) => void;
  onSeek: (sec: number) => void;
  onChangeSpatialMode: (mode: SpatialAudioMode) => void;
  onToggleWeatherAmbient: () => void;
  onToggleMrPreview: () => void;
  onImportLocalFiles: (files: FileList) => void;
  onXrError: (msg: string) => void;
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function SpatialControlDeck({
  activeTrack,
  telemetry,
  mrPassthrough,
  onTogglePlay,
  onStepTrack,
  onSeek,
  onChangeSpatialMode,
  onToggleWeatherAmbient,
  onToggleMrPreview,
  onImportLocalFiles,
  onXrError,
}: SpatialControlDeckProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleEnterVR = async () => {
    try {
      const existing = picoXRStore.getState().session;
      if (existing) {
        await existing.end();
        return;
      }
      await picoXRStore.enterVR();
    } catch (err) {
      onXrError(
        `无法开启全景 VR 会话: ${(err as Error).message}。若在 PICO Emulator 中测试，请确认已运行 .\\scripts\\pico-debug.cmd connect 并通过 http://localhost:5173 访问。`
      );
    }
  };

  const handleEnterMR = async () => {
    onToggleMrPreview();
    try {
      const existing = picoXRStore.getState().session;
      if (existing) {
        await existing.end();
        return;
      }
      if ('xr' in navigator && (await navigator.xr?.isSessionSupported('immersive-ar'))) {
        await picoXRStore.enterAR();
      }
    } catch (err) {
      onXrError(`MR 会话提示: ${(err as Error).message}（已为您切换至透明房间透视预览模式）`);
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      onImportLocalFiles(e.target.files);
      e.target.value = '';
    }
  };

  return (
    <footer className="spatial-control-deck" enable-xr="">
      <div className="deck-top-row">
        <div className="track-meta">
          <div className="track-title">{activeTrack.title}</div>
          <div className="track-sub">
            {activeTrack.artist} · {activeTrack.album}{' '}
            {activeTrack.audioUrl ? '· [本地无损流]' : '· [内置空间合成演示轨]'}
          </div>
        </div>

        <div className="transport-controls">
          <button className="pill-btn" onClick={() => onStepTrack(-1)} title="上一张 3D 专辑">
            ⏮
          </button>
          <button className="play-btn-main" onClick={onTogglePlay} title="播放 / 暂停">
            {telemetry.isPlaying ? '⏸' : '▶'}
          </button>
          <button className="pill-btn" onClick={() => onStepTrack(1)} title="下一张 3D 专辑">
            ⏭
          </button>
        </div>

        <div className="xr-launch-group">
          <button className="xr-btn" onClick={handleEnterVR}>
            🌌 进入全景 VR 剧场
          </button>
          <button className="xr-btn" onClick={handleEnterMR}>
            {mrPassthrough ? '🪟 退出透视背景' : '🪟 进入 MR 空间电台'}
          </button>
        </div>
      </div>

      <div className="deck-progress-row">
        <span className="time-code">{formatTime(telemetry.currentTime)}</span>
        <input
          className="progress-slider"
          type="range"
          min={0}
          max={Math.max(1, telemetry.duration)}
          step={0.1}
          value={telemetry.currentTime}
          onChange={(e) => onSeek(Number(e.target.value))}
        />
        <span className="time-code">{formatTime(telemetry.duration)}</span>
      </div>

      <div className="deck-bottom-row">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            className={`pill-btn ${telemetry.spatialMode === 'hrtf-stage' ? 'active' : ''}`}
            onClick={() =>
              onChangeSpatialMode(
                telemetry.spatialMode === 'hrtf-stage' ? 'head-locked' : 'hrtf-stage'
              )
            }
          >
            {telemetry.spatialMode === 'hrtf-stage'
              ? '🌐 HRTF 空间舞台声场'
              : '🎧 头锁 Hi-Fi 立体声'}
          </button>

          <button
            className={`pill-btn ${telemetry.weatherAmbientEnabled ? 'active' : ''}`}
            onClick={onToggleWeatherAmbient}
          >
            {telemetry.weatherAmbientEnabled ? '🔊 空间天气环境音: 开' : '🔇 空间天气环境音: 关'}
          </button>
        </div>

        <div>
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*,.lrc"
            multiple
            style={{ display: 'none' }}
            onChange={handleFileChange}
          />
          <button className="pill-btn" onClick={() => fileInputRef.current?.click()}>
            📂 导入本地音频 / .lrc 歌词
          </button>
        </div>
      </div>
    </footer>
  );
}
