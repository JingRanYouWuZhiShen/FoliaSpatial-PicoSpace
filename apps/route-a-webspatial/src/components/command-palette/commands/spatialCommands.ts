import { usePicoSpatialStore } from '../../../spatial/usePicoSpatialStore';
import { createSettingsCommand, createToggleCommand } from '../commandFactories';
import type { CommandPaletteCommand } from '../types';

// src/components/command-palette/commands/spatialCommands.ts
// PICO Space Pro (Route A) 纯 VR 全景 WebXR 命令集合。

export const spatialCommands: CommandPaletteCommand[] = [
    createSettingsCommand(
        'settings-spatial',
        'Spatial settings',
        'Open spatial settings',
        ['spatial', 'vr', 'xr', 'pico', '空间', '全景', '空间设置'],
        'options',
        'spatial',
    ),
    createToggleCommand(
        'spatial-toggle',
        'visualizer',
        'Panoramic mode',
        'Enter or leave VR panoramic mode',
        ['spatial', 'vr', 'xr', 'pico', '全景', '全景模式', '空间'],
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
            void usePicoSpatialStore.getState().enterSpatialXr();
        },
    ),
    createToggleCommand(
        'spatial-recenter',
        'visualizer',
        'Recenter spatial view',
        'Move stage and control bar back to the center of your view',
        ['recenter', 'center view', 'vr recenter', '重回视野中心', '视角回正', '视野中心'],
        () => {
            usePicoSpatialStore.getState().recenterSpatialView();
        },
        { isAvailable: () => usePicoSpatialStore.getState().xrMode !== 'none' },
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
