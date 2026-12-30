import { normalizeLyricRenderOverride } from '../../../utils/lyricRenderQuality';
import {
    defineVisualizerTuning,
    modChoice,
    modNumber,
    numberWithin,
    type StoredTuningFields,
} from '../tuningDefinition';
import {
    DEFAULT_TESSERA_TUNING,
    TESSERA_LAYOUT_MODES,
    type TesseraLayoutMode,
    type TesseraTuning,
} from './types';

// src/components/visualizer/tessera/tuning.ts
// 织象 (Tessera) 独立参数定义与持久化配置。

declare module '../tuningDefinition' {
    interface VisualizerTuningSettings
        extends StoredTuningFields<
            'tesseraTuning',
            'handleSetTesseraTuning',
            'handleResetTesseraTuning',
            TesseraTuning
        > {}
}

const VALID_MODES = new Set<string>(TESSERA_LAYOUT_MODES);
const resolveLayoutMode = (value: unknown, fallback: TesseraLayoutMode): TesseraLayoutMode => (
    typeof value === 'string' && VALID_MODES.has(value)
        ? (value as TesseraLayoutMode)
        : fallback
);

const resolve = (values: Partial<TesseraTuning>, base: TesseraTuning): TesseraTuning => ({
    render:
        values.render === undefined
            ? base.render ?? DEFAULT_TESSERA_TUNING.render
            : normalizeLyricRenderOverride(values.render),
    layoutMode: resolveLayoutMode(values.layoutMode, base.layoutMode ?? DEFAULT_TESSERA_TUNING.layoutMode),
    fontScale: numberWithin(values.fontScale, base.fontScale ?? DEFAULT_TESSERA_TUNING.fontScale, 0.7, 1.4),
    glowIntensity: numberWithin(values.glowIntensity, base.glowIntensity ?? DEFAULT_TESSERA_TUNING.glowIntensity, 0, 2.0),
    motionAmount: numberWithin(values.motionAmount, base.motionAmount ?? DEFAULT_TESSERA_TUNING.motionAmount, 0, 2.0),
});

export default defineVisualizerTuning<TesseraTuning>({
    mode: 'tessera',
    defaults: DEFAULT_TESSERA_TUNING,
    modKeys: {
        layoutMode: modChoice(TESSERA_LAYOUT_MODES),
        fontScale: modNumber(0.7, 1.4),
        glowIntensity: modNumber(0, 2.0),
        motionAmount: modNumber(0, 2.0),
    },
    settingsKey: 'tesseraTuning',
    settingsSetterKey: 'handleSetTesseraTuning',
    settingsResetterKey: 'handleResetTesseraTuning',
    storage: {
        key: 'tessera_tuning',
        read: (stored: Partial<TesseraTuning>) => resolve(stored, DEFAULT_TESSERA_TUNING),
        merge: (held, patch) => resolve(patch, held),
        resetNotice: 'notifications.tesseraReset',
    },
});
