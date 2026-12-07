import { useEffect, useState } from 'react';
import { AudioTelemetry } from '@player-core';

interface EmulatorDebugDrawerProps {
  telemetry: AudioTelemetry;
  statusMessage: string | null;
  onChangeAzimuth: (deg: number) => void;
  onClose: () => void;
}

export function EmulatorDebugDrawer({
  telemetry,
  statusMessage,
  onChangeAzimuth,
  onClose,
}: EmulatorDebugDrawerProps) {
  const [fps, setFps] = useState<number>(0);
  const [vrSupported, setVrSupported] = useState<string>('检测中...');
  const [arSupported, setArSupported] = useState<string>('检测中...');
  const [isStandalone, setIsStandalone] = useState<boolean>(false);

  useEffect(() => {
    setIsStandalone(window.matchMedia('(display-mode: standalone)').matches);

    let active = true;
    async function detectXR() {
      if (!('xr' in navigator) || !navigator.xr) {
        if (active) {
          setVrSupported('未暴露 (需 Secure Context)');
          setArSupported('未暴露 (需 Secure Context)');
        }
        return;
      }
      try {
        const vr = await navigator.xr.isSessionSupported('immersive-vr');
        if (active) setVrSupported(vr ? 'SUPPORTED ✅' : 'UNSUPPORTED');
      } catch {
        if (active) setVrSupported('ERROR');
      }
      try {
        const ar = await navigator.xr.isSessionSupported('immersive-ar');
        if (active) setArSupported(ar ? 'SUPPORTED ✅' : 'UNSUPPORTED');
      } catch {
        if (active) setArSupported('ERROR');
      }
    }
    void detectXR();

    let frames = 0;
    let last = performance.now();
    let raf = 0;
    const loop = (now: number) => {
      frames++;
      if (now - last >= 1000) {
        setFps(Math.round((frames * 1000) / (now - last)));
        frames = 0;
        last = now;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      active = false;
      cancelAnimationFrame(raf);
    };
  }, []);

  const isPicoUA = /Pico|PICO|WebSpatial/i.test(navigator.userAgent);

  return (
    <aside className="emulator-debug-drawer" enable-xr="">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <strong style={{ color: '#38bdf8', fontSize: '0.9rem' }}>
          🛠️ PICO OS 6 模拟器联调 HUD (Route A)
        </strong>
        <button className="pill-btn" style={{ padding: '2px 10px' }} onClick={onClose}>
          ✕
        </button>
      </div>

      {statusMessage && (
        <div
          style={{
            padding: '8px 10px',
            marginBottom: 10,
            borderRadius: 10,
            background: 'rgba(245, 158, 11, 0.16)',
            border: '1px solid rgba(245, 158, 11, 0.4)',
            color: '#fde68a',
          }}
        >
          {statusMessage}
        </div>
      )}

      <div className="debug-kv">
        <span>Origin / 安全上下文</span>
        <strong style={{ color: window.isSecureContext ? '#4ade80' : '#f87171' }}>
          {window.isSecureContext ? 'Secure ✅' : 'Insecure ❌ (请走 adb reverse)'}
        </strong>
      </div>
      <div className="debug-kv">
        <span>运行容器识别</span>
        <span>{isPicoUA ? 'PICO OS Runtime 🥽' : 'Desktop Browser 💻'}</span>
      </div>
      <div className="debug-kv">
        <span>WebSpatial 独立应用态</span>
        <span style={{ color: isStandalone ? '#4ade80' : '#94a3b8' }}>
          {isStandalone ? 'Standalone Spatial App ✅' : 'Browser Tab (可在地址栏升级)'}
        </span>
      </div>
      <div className="debug-kv">
        <span>WebXR 全景 VR (immersive-vr)</span>
        <span>{vrSupported}</span>
      </div>
      <div className="debug-kv">
        <span>WebXR 透视 MR (immersive-ar)</span>
        <span>{arSupported}</span>
      </div>
      <div className="debug-kv">
        <span>实时渲染帧率 (目标 90Hz)</span>
        <strong style={{ color: fps >= 85 ? '#4ade80' : fps >= 55 ? '#facc15' : '#f87171' }}>
          {fps} FPS
        </strong>
      </div>

      {/* 三频段 FFT 实时监控条 */}
      <div style={{ marginTop: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.74rem', color: '#94a3b8' }}>
          <span>Bass 低频脉冲 (20-140Hz)</span>
          <span>{Math.round(telemetry.bassEnergy * 100)}%</span>
        </div>
        <div className="meter-bar-track">
          <div className="meter-bar-fill" style={{ width: `${Math.round(telemetry.bassEnergy * 100)}%` }} />
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.74rem', color: '#94a3b8', marginTop: 6 }}>
          <span>Mid 人声能量 (140-2kHz)</span>
          <span>{Math.round(telemetry.midEnergy * 100)}%</span>
        </div>
        <div className="meter-bar-track">
          <div className="meter-bar-fill" style={{ width: `${Math.round(telemetry.midEnergy * 100)}%` }} />
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.74rem', color: '#94a3b8', marginTop: 6 }}>
          <span>Treble 星尘高频 (2k-16kHz)</span>
          <span>{Math.round(telemetry.trebleEnergy * 100)}%</span>
        </div>
        <div className="meter-bar-track">
          <div className="meter-bar-fill" style={{ width: `${Math.round(telemetry.trebleEnergy * 100)}%` }} />
        </div>
      </div>

      {/* HRTF 3D 声源方位角实时校准滑块 */}
      <div style={{ marginTop: 14, paddingTop: 10, borderTop: '1px solid rgba(148,163,184,0.16)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
          <span>HRTF 舞台声源方位角</span>
          <strong style={{ color: '#38bdf8' }}>{telemetry.sourceAzimuthDeg}°</strong>
        </div>
        <input
          type="range"
          min={-90}
          max={90}
          value={telemetry.sourceAzimuthDeg}
          disabled={telemetry.spatialMode !== 'hrtf-stage'}
          style={{ width: '100%' }}
          onChange={(e) => onChangeAzimuth(Number(e.target.value))}
        />
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.7rem', color: '#64748b' }}>
          <span>-90° 左耳</span>
          <span
            style={{ cursor: 'pointer', color: '#94a3b8' }}
            onClick={() => onChangeAzimuth(0)}
          >
            [重置 0° 正前舞台]
          </span>
          <span>+90° 右耳</span>
        </div>
      </div>

      <div style={{ marginTop: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <a
          href="/emulator-sandbox.html"
          target="_blank"
          rel="noreferrer"
          style={{ color: '#38bdf8', textDecoration: 'none', fontSize: '0.76rem' }}
        >
          ↗ 打开独立硬件探针页
        </a>
        <span style={{ color: '#64748b', fontSize: '0.72rem' }}>chrome://inspect 可远程断点</span>
      </div>
    </aside>
  );
}
