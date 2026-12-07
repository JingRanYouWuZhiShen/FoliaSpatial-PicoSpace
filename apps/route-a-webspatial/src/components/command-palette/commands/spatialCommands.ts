import { usePicoSpatialStore } from '../../../spatial/usePicoSpatialStore';
import { createSettingsCommand, createToggleCommand } from '../commandFactories';
import type { CommandPaletteCommand } from '../types';

// src/components/command-palette/commands/spatialCommands.ts
// PICO Space Pro (Route A) 空间/全景 WebXR 命令集合。

export const spatialCommands: CommandPaletteCommand[] = [
    createSettingsCommand(
        'settings-spatial',
        'Spatial settings',
        'Open spatial settings',
        ['spatial', 'vr', 'mr', 'xr', 'pico', '空间', '全景', '空间设置'],
        'options',
        'spatial',
    ),
    createToggleCommand(
        'spatial-toggle',
        'visualizer',
        'Panoramic mode',
        'Enter or leave panoramic mode',
        ['spatial', 'vr', 'mr', 'xr', 'pico', '全景', '全景模式', '空间'],
        () => {
            void usePicoSpatialStore.getState().toggleSpatialXr();
        },
    ),
    createToggleCommand(
        'spatial-enter-vr',
        'visualizer',
        'Panoramic: VR',
        'Enter VR panoramic mode',
        ['vr', 'spatial vr', '全景 vr'],
        () => {
            const store = usePicoSpatialStore.getState();
            store.setPreferredEnv('vr');
            void store.enterSpatialXr('vr');
        },
    ),
    createToggleCommand(
        'spatial-enter-mr',
        'visualizer',
        'Panoramic: MR',
        'Enter MR passthrough mode',
        ['mr', 'ar', 'passthrough', '透视', '全景 mr'],
        () => {
            const store = usePicoSpatialStore.getState();
            store.setPreferredEnv('mr');
            void store.enterSpatialXr('mr');
        },
    ),
    createToggleCommand(
        'spatial-exit',
        'visualizer',
        'Leave panoramic mode',
        'Return to window view',
        ['exit vr', 'exit xr', '退出全景'],
        () => {
            void usePicoSpatialStore.getState().exitSpatialXr();
        },
        { isAvailable: () => usePicoSpatialStore.getState().xrMode !== 'none' },
    ),
];
