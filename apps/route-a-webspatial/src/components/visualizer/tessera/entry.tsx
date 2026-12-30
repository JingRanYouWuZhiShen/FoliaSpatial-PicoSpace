import React from 'react';
import { cycleValue, QuickControlChip } from '../../shared/QuickControlChip';
import { defineVisualizer, type VisualizerQuickControlsProps } from '../definition';
import TesseraSettingsPanel from './TesseraSettingsPanel';
import { TESSERA_LAYOUT_MODES, type TesseraLayoutMode, type TesseraTuning } from './types';

const VisualizerTessera = React.lazy(() => import('./VisualizerTessera'));

// src/components/visualizer/tessera/entry.tsx
// 织象 (Tessera)：独立于原版「流光」与「心象」的 3 模式零重叠跳字歌词样式。

const MODE_LABEL_KEYS: Record<TesseraLayoutMode, string> = {
    auto: 'options.tesseraModeAuto',
    'swiss-arc': 'options.tesseraModeSwissArc',
    'cross-axis': 'options.tesseraModeCrossAxis',
    cloud: 'options.tesseraModeCloud',
};

export default defineVisualizer({
    mode: 'tessera',
    order: 36,
    labelKey: 'ui.visualizerTessera',
    labelFallback: 'Tessera',
    previewSeed: 'tessera',
    previewStartOffset: 0,
    // 织象：纵横交错字块图标
    glyph: (
        <>
            <path d="M5 8h7" />
            <path d="M12 5v14" opacity="0.65" />
            <path d="M12 16h7" />
            <path d="M5 15h4" opacity="0.45" />
        </>
    ),
    command: {
        title: 'Visualizer: Tessera',
        description: 'Switch to Tessera zero-overlap kinetic typography visualizer',
        keywords: ['tessera', '织象', '纵横十字', '微弧满版', '心象跳字', '切换到可视化：织象'],
    },
    usesWordSegmentation: true,
    render: props => <VisualizerTessera {...props} />,
    renderSettingsPanel: props => <TesseraSettingsPanel {...props} />,
    renderQuickControls: ({ tuning, onTuningChange, t }: VisualizerQuickControlsProps<TesseraTuning>) => {
        const current = tuning.layoutMode ?? 'auto';
        const label = t(MODE_LABEL_KEYS[current]);
        return (
            <QuickControlChip
                label={label}
                title={`${t('options.tesseraLayoutMode')}: ${label}`}
                onClick={() => onTuningChange({ layoutMode: cycleValue([...TESSERA_LAYOUT_MODES], current) })}
            />
        );
    },
});
