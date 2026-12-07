import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import {
    usePicoSpatialStore,
    type SpatialComfortMode,
    type SpatialEnvironmentMode,
} from '../../../../spatial/usePicoSpatialStore';
import {
    Button,
    Group,
    Row,
    Segmented,
    Value,
    option,
    type SettingsGroupDef,
    type SettingsOptionDef,
} from '../kit';

// src/components/modal/settings/pages/SpatialPage.tsx
// 空间设置页：遵循 Folia 原版设置套件风格，提供全景模式开关、VR/MR 环境切换与 3D 镜台运镜选项。

const SPATIAL: SettingsGroupDef = { id: 'spatialMode', titleKey: 'options.spatialSection' };

const O = {
    session: option(SPATIAL, 'spatialPanoramic', 'options.spatialPanoramic'),
    env: option(SPATIAL, 'spatialEnvironment', 'options.spatialEnvironment'),
    motion: option(SPATIAL, 'spatialCameraMotion', 'options.spatialCameraMotion'),
    status: option(SPATIAL, 'spatialRuntimeStatus', 'options.spatialRuntimeStatus'),
};

export const OPTIONS: SettingsOptionDef[] = Object.values(O);

const SpatialPage: React.FC = () => {
    const { t } = useTranslation();
    const {
        xrMode,
        preferredEnv,
        comfortMode,
        capabilities,
        detectCapabilities,
        setPreferredEnv,
        setComfortMode,
        toggleSpatialXr,
    } = usePicoSpatialStore(useShallow(state => ({
        xrMode: state.xrMode,
        preferredEnv: state.preferredEnv,
        comfortMode: state.comfortMode,
        capabilities: state.capabilities,
        detectCapabilities: state.detectCapabilities,
        setPreferredEnv: state.setPreferredEnv,
        setComfortMode: state.setComfortMode,
        toggleSpatialXr: state.toggleSpatialXr,
    })));

    useEffect(() => {
        if (!capabilities.checked) {
            void detectCapabilities();
        }
    }, [capabilities.checked, detectCapabilities]);

    const isActive = xrMode !== 'none';
    const isXrReady = capabilities.vrSupported || capabilities.arSupported;

    return (
        <Group def={SPATIAL}>
            <Row option={O.session}>
                <Button variant="primary" onClick={() => { void toggleSpatialXr(); }}>
                    {isActive ? t('options.spatialExit') : t('options.spatialEnter')}
                </Button>
            </Row>
            <Row option={O.env}>
                <Segmented<SpatialEnvironmentMode>
                    value={preferredEnv}
                    options={[
                        { value: 'vr', label: t('options.spatialEnvVr') },
                        { value: 'mr', label: t('options.spatialEnvMr') },
                    ]}
                    onChange={setPreferredEnv}
                />
            </Row>
            <Row option={O.motion}>
                <Segmented<SpatialComfortMode>
                    value={comfortMode}
                    options={[
                        { value: 'glide', label: t('options.spatialMotionFollow') },
                        { value: 'anchor', label: t('options.spatialMotionFixed') },
                    ]}
                    onChange={setComfortMode}
                />
            </Row>
            <Row option={O.status}>
                <Value>
                    {isXrReady ? t('options.spatialStatusReady') : t('options.spatialStatusPreview')}
                </Value>
            </Row>
        </Group>
    );
};

export default SpatialPage;
