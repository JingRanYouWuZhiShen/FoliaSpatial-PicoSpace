import React, { useEffect, useState } from 'react';
import type { LyricData, Theme, VisualizerMode } from '../types';
import {
    SPATIAL_STAGE_THEMES,
    type SpatialStageThemeId,
    usePicoSpatialStore,
} from './usePicoSpatialStore';

// src/spatial/PicoSpatialFloatingDock.tsx
// PICO OS 6 WebSpatial 毛玻璃空间悬浮控制舱 + PICO Emulator 实时联调诊断面板。

export interface PicoSpatialFloatingDockProps {
    theme: Theme;
    lyrics: LyricData | null;
    visualizerMode: VisualizerMode;
    localSongCount: number;
    onEnterXr: (mode: 'immersive-vr' | 'immersive-ar') => void;
    onTogglePreview3D: () => void;
    onImportLocalLossless: () => Promise<void>;
    onLoadSpatialDemoSong: () => Promise<void>;
    onSelectSpatialTheme: (themeId: SpatialStageThemeId, foliaMode: VisualizerMode) => void;
}

export const PicoSpatialFloatingDock: React.FC<PicoSpatialFloatingDockProps> = ({
    theme,
    lyrics,
    visualizerMode,
    localSongCount,
    onEnterXr,
    onTogglePreview3D,
    onImportLocalLossless,
    onLoadSpatialDemoSong,
    onSelectSpatialTheme,
}) => {
    const xrMode = usePicoSpatialStore(s => s.xrMode);
    const spatialTheme = usePicoSpatialStore(s => s.spatialTheme);
    const comfortMode = usePicoSpatialStore(s => s.comfortMode);
    const debugHudOpen = usePicoSpatialStore(s => s.debugHudOpen);
    const dockExpanded = usePicoSpatialStore(s => s.dockExpanded);
    const statusNote = usePicoSpatialStore(s => s.statusNote);
    const capabilities = usePicoSpatialStore(s => s.capabilities);
    const detectCapabilities = usePicoSpatialStore(s => s.detectCapabilities);
    const toggleComfortMode = usePicoSpatialStore(s => s.toggleComfortMode);
    const setDebugHudOpen = usePicoSpatialStore(s => s.setDebugHudOpen);
    const setDockExpanded = usePicoSpatialStore(s => s.setDockExpanded);
    const setStatusNote = usePicoSpatialStore(s => s.setStatusNote);
    const exitSpatialStage = usePicoSpatialStore(s => s.exitSpatialStage);

    const [busyAction, setBusyAction] = useState<'import' | 'demo' | null>(null);
    const [fps, setFps] = useState<number>(0);

    useEffect(() => {
        void detectCapabilities();
    }, [detectCapabilities]);

    useEffect(() => {
        if (!debugHudOpen) return undefined;
        let frames = 0;
        let last = performance.now();
        let raf = 0;
        const tick = (now: number) => {
            frames += 1;
            if (now - last >= 1000) {
                setFps(Math.round((frames * 1000) / (now - last)));
                frames = 0;
                last = now;
            }
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [debugHudOpen]);

    const handleRunImport = async () => {
        if (busyAction) return;
        setBusyAction('import');
        try {
            await onImportLocalLossless();
        } finally {
            setBusyAction(null);
        }
    };

    const handleRunDemo = async () => {
        if (busyAction) return;
        setBusyAction('demo');
        try {
            await onLoadSpatialDemoSong();
        } finally {
            setBusyAction(null);
        }
    };

    const hasOpfs = typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function';
    const wordByWordActive = Boolean(
        lyrics?.isWordByWord || lyrics?.lines?.some(line => (line.words?.length ?? 0) > 1),
    );

    return (
        <div className="pico-spatial-dock-wrap">
            <div className="pico-spatial-capsule" enable-xr="">
                <button
                    type="button"
                    className="pico-spatial-badge"
                    onClick={() => setDockExpanded(!dockExpanded)}
                    title={dockExpanded ? '收起 PICO 空间悬浮舱' : '展开 PICO 空间悬浮舱'}
                >
                    <span
                        className="pico-spatial-dot"
                        style={{
                            background: theme.accentColor || '#38bdf8',
                            boxShadow: `0 0 10px ${theme.accentColor || '#38bdf8'}`,
                        }}
                    />
                    <span>Folia Spatial</span>
                    <span style={{ opacity: 0.65, fontSize: 11 }}>{dockExpanded ? '▴' : '▾'}</span>
                </button>

                {dockExpanded && (
                    <>
                        <button
                            type="button"
                            className={`pico-spatial-btn is-primary ${xrMode === 'immersive-vr' ? 'is-active' : ''}`}
                            onClick={() => onEnterXr('immersive-vr')}
                            title="进入 PICO OS 6 Full Space 360° 全景 VR 歌词剧场"
                        >
                            🌌 全景 VR 剧场
                        </button>

                        <button
                            type="button"
                            className={`pico-spatial-btn is-primary ${xrMode === 'immersive-ar' ? 'is-active' : ''}`}
                            onClick={() => onEnterXr('immersive-ar')}
                            title="进入 PICO Space Pro 混合现实透视空间歌词舞台"
                        >
                            🪟 MR 透视空间
                        </button>

                        <button
                            type="button"
                            className={`pico-spatial-btn ${xrMode === 'preview-3d' ? 'is-active' : ''}`}
                            onClick={onTogglePreview3D}
                            title="在当前桌面或共享空间窗口内预览并拖拽环视 360° 3D 舞台"
                        >
                            {xrMode === 'preview-3d' ? '✕ 关闭 3D 预览' : '🪐 3D 舞台预览'}
                        </button>

                        <button
                            type="button"
                            className="pico-spatial-btn"
                            disabled={busyAction !== null}
                            onClick={() => { void handleRunImport(); }}
                            title="导入本地无损音频 (.flac/.wav/.mp3/.m4a) 与多格式逐字歌词 (.ttml/.yrc/.qrc/.krc/.lrc)"
                        >
                            {busyAction === 'import' ? '⏳ 正在解析导入…' : '📂 导入无损+歌词'}
                        </button>

                        <button
                            type="button"
                            className="pico-spatial-btn"
                            disabled={busyAction !== null}
                            onClick={() => { void handleRunDemo(); }}
                            title="一键生成无损 WAV + 星云封面 + 逐字双语 TTML 演示曲并自动提取封面情绪主题"
                        >
                            {busyAction === 'demo' ? '⏳ 正在合成…' : '🎵 空间逐字演示曲'}
                        </button>

                        {xrMode !== 'none' && (
                            <button
                                type="button"
                                className="pico-spatial-btn is-danger"
                                onClick={() => { void exitSpatialStage(); }}
                            >
                                退出全景舞台
                            </button>
                        )}

                        <button
                            type="button"
                            className={`pico-spatial-btn ${debugHudOpen ? 'is-active' : ''}`}
                            onClick={() => setDebugHudOpen(!debugHudOpen)}
                            title="打开 PICO OS 6 模拟器与空间状态联调面板"
                        >
                            🛠️ 联调
                        </button>
                    </>
                )}
            </div>

            {debugHudOpen && (
                <aside className="pico-spatial-hud" enable-xr="">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                        <strong style={{ color: '#38bdf8', fontSize: 13 }}>
                            🥽 Folia Route A · PICO OS 6 空间联调 HUD
                        </strong>
                        <button
                            type="button"
                            className="pico-spatial-btn"
                            style={{ padding: '1px 8px' }}
                            onClick={() => setDebugHudOpen(false)}
                        >
                            ✕
                        </button>
                    </div>

                    {statusNote && (
                        <div
                            style={{
                                padding: '7px 10px',
                                marginBottom: 8,
                                borderRadius: 10,
                                background: 'rgba(245, 158, 11, 0.16)',
                                border: '1px solid rgba(245, 158, 11, 0.42)',
                                color: '#fde68a',
                                display: 'flex',
                                justifyContent: 'space-between',
                                gap: 8,
                            }}
                        >
                            <span>{statusNote}</span>
                            <button
                                type="button"
                                style={{ color: '#fde68a', cursor: 'pointer', background: 'none', border: 'none' }}
                                onClick={() => setStatusNote(null)}
                            >
                                ✕
                            </button>
                        </div>
                    )}

                    <div className="pico-hud-row">
                        <span>安全上下文 (WebXR / OPFS 解锁)</span>
                        <strong style={{ color: capabilities.isSecureContext ? '#4ade80' : '#f87171' }}>
                            {capabilities.isSecureContext ? 'Secure (localhost/HTTPS) ✅' : 'Insecure ❌ 需走 adb reverse'}
                        </strong>
                    </div>

                    <div className="pico-hud-row">
                        <span>WebXR 全景能力 (VR / MR)</span>
                        <span>
                            VR: <strong style={{ color: capabilities.vrSupported ? '#4ade80' : '#94a3b8' }}>
                                {capabilities.vrSupported ? 'OK' : 'Preview'}
                            </strong>
                            {' · '}
                            MR: <strong style={{ color: capabilities.arSupported ? '#4ade80' : '#94a3b8' }}>
                                {capabilities.arSupported ? 'OK' : 'Preview'}
                            </strong>
                        </span>
                    </div>

                    <div className="pico-hud-row">
                        <span>OPFS 无损持久化曲库</span>
                        <span style={{ color: hasOpfs ? '#4ade80' : '#f87171' }}>
                            {hasOpfs ? `就绪 ✅ (已载入 ${localSongCount} 首)` : '不可用 ❌'}
                        </span>
                    </div>

                    <div className="pico-hud-row">
                        <span>当前歌词时间轴精度</span>
                        <span style={{ color: wordByWordActive ? '#38bdf8' : '#cbd5e1' }}>
                            {lyrics?.lines?.length
                                ? `${lyrics.lines.length} 行 · ${wordByWordActive ? '逐字辉光/灵魂出窍已激活 ✨' : '行同步自动插值'}`
                                : '等待播放曲目'}
                        </span>
                    </div>

                    <div className="pico-hud-row">
                        <span>封面 OKLab 动态色板 ({theme.name})</span>
                        <span className="pico-swatch-group">
                            <span className="pico-swatch" style={{ background: theme.primaryColor }} title={`Primary: ${theme.primaryColor}`} />
                            <span className="pico-swatch" style={{ background: theme.accentColor }} title={`Accent: ${theme.accentColor}`} />
                            <span className="pico-swatch" style={{ background: theme.secondaryColor }} title={`Secondary: ${theme.secondaryColor}`} />
                            <span className="pico-swatch" style={{ background: theme.backgroundColor }} title={`Background: ${theme.backgroundColor}`} />
                        </span>
                    </div>

                    <div className="pico-hud-row">
                        <span>实时帧率 (PICO 目标 90Hz) · 当前样式</span>
                        <span>
                            <strong style={{ color: fps >= 85 ? '#4ade80' : fps >= 55 ? '#facc15' : '#cbd5e1' }}>
                                {fps} FPS
                            </strong>
                            {' · '}
                            <span style={{ color: '#94a3b8' }}>{String(visualizerMode)}</span>
                        </span>
                    </div>

                    <div style={{ marginTop: 10 }}>
                        <div style={{ color: '#94a3b8', marginBottom: 5 }}>
                            全景 3D 空间舞台主题 & 防眩晕模式：
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                            {SPATIAL_STAGE_THEMES.map(item => (
                                <button
                                    key={item.id}
                                    type="button"
                                    className={`pico-spatial-btn ${spatialTheme === item.id ? 'is-active' : ''}`}
                                    onClick={() => onSelectSpatialTheme(item.id, item.foliaMode)}
                                >
                                    {item.label}
                                </button>
                            ))}
                            <button
                                type="button"
                                className={`pico-spatial-btn ${comfortMode === 'glide' ? 'is-active' : ''}`}
                                onClick={toggleComfortMode}
                            >
                                {comfortMode === 'glide' ? '🌊 防眩晕反向流淌' : '⚓ 零位移定轴凝视'}
                            </button>
                        </div>
                    </div>
                </aside>
            )}
        </div>
    );
};
