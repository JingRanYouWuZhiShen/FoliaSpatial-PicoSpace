import React from 'react';
import { Group, Row, Segmented, type SettingsGroupDef } from '../../modal/settings/kit';
import type { VisualizerSettingsPanelProps } from '../definition';
import { percent, SliderRow, times } from '../panelRows';
import LyricRenderQualityRows from '../renderQuality/LyricRenderQualityRows';
import { DEFAULT_TESSERA_TUNING, type TesseraTuning } from './types';

// src/components/visualizer/tessera/TesseraSettingsPanel.tsx
// 织象 (Tessera) 独立设置面板。

const TESSERA_GROUP: SettingsGroupDef = { id: 'vis-tessera', titleKey: 'options.tesseraSettings' };
const TESSERA_RENDER_GROUP: SettingsGroupDef = { id: 'vis-tessera-render', titleKey: 'options.lyricRenderSection' };

const TesseraSettingsPanel: React.FC<VisualizerSettingsPanelProps<TesseraTuning>> = ({
    t,
    tuning,
    onTuningChange,
    onSliderPointerDown,
    onSliderCommit,
}) => {
    const resolved = tuning ?? DEFAULT_TESSERA_TUNING;
    const render = resolved.render ?? DEFAULT_TESSERA_TUNING.render!;
    const drag = { onDragStart: onSliderPointerDown, onDragEnd: onSliderCommit };

    return (
        <>
            <Group def={TESSERA_GROUP}>
                <Row label={t('options.tesseraLayoutMode')}>
                    <Segmented
                        value={resolved.layoutMode}
                        options={[
                            { value: 'auto', label: t('options.tesseraModeAuto') },
                            { value: 'swiss-arc', label: t('options.tesseraModeSwissArc') },
                            { value: 'cross-axis', label: t('options.tesseraModeCrossAxis') },
                            { value: 'cloud', label: t('options.tesseraModeCloud') },
                        ]}
                        onChange={(next) => onTuningChange({ layoutMode: next })}
                    />
                </Row>
                <SliderRow
                    {...drag}
                    label={t('options.tesseraFontScale')}
                    value={resolved.fontScale}
                    min={0.7}
                    max={1.4}
                    step={0.05}
                    format={percent}
                    onChange={(value) => onTuningChange({ fontScale: value })}
                />
                <SliderRow
                    {...drag}
                    label={t('options.tesseraGlowIntensity')}
                    value={resolved.glowIntensity}
                    min={0}
                    max={2}
                    step={0.05}
                    format={times}
                    onChange={(value) => onTuningChange({ glowIntensity: value })}
                />
                <SliderRow
                    {...drag}
                    label={t('options.tesseraMotionAmount')}
                    value={resolved.motionAmount}
                    min={0}
                    max={2}
                    step={0.05}
                    format={times}
                    onChange={(value) => onTuningChange({ motionAmount: value })}
                />
            </Group>
            <Group def={TESSERA_RENDER_GROUP}>
                <LyricRenderQualityRows
                    value={render}
                    onChange={(patch) => onTuningChange({ render: { ...render, ...patch } })}
                />
            </Group>
        </>
    );
};

export default TesseraSettingsPanel;
