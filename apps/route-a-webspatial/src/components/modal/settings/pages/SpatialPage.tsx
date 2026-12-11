import React, { useEffect } from 'react';
import { Crosshair } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { usePicoSpatialStore } from '../../../../spatial/usePicoSpatialStore';
import {
    Button,
    Group,
    Row,
    Value,
    option,
    type SettingsGroupDef,
    type SettingsOptionDef,
} from '../kit';

// src/components/modal/settings/pages/SpatialPage.tsx
// 空间设置页：遵循 Folia 原版设置套件与 PICO Space Pro 交互规范，一键进入/退出纯净 VR 全景模式与重回视野中心。

const SPATIAL: SettingsGroupDef = { id: 'spatialMode', titleKey: 'options.spatialSection' };

const O = {
    session: option(SPATIAL, 'spatialPanoramic', 'options.spatialPanoramic'),
    recenter: option(SPATIAL, 'spatialViewLabel', 'options.spatialViewLabel'),
    status: option(SPATIAL, 'spatialRuntimeStatus', 'options.spatialRuntimeStatus'),
};

export const OPTIONS: SettingsOptionDef[] = Object.values(O);

const SpatialPage: React.FC = () => {
    const { t } = useTranslation();
    const {
        xrMode,
        capabilities,
        detectCapabilities,
        recenterSpatialView,
        toggleSpatialXr,
    } = usePicoSpatialStore(useShallow(state => ({
        xrMode: state.xrMode,
        capabilities: state.capabilities,
        detectCapabilities: state.detectCapabilities,
        recenterSpatialView: state.recenterSpatialView,
        toggleSpatialXr: state.toggleSpatialXr,
    })));

    useEffect(() => {
        if (!capabilities.checked) {
            void detectCapabilities();
        }
    }, [capabilities.checked, detectCapabilities]);

    const isActive = xrMode !== 'none';
    const isXrReady = capabilities.vrSupported;

    return (
        <Group def={SPATIAL}>
            <Row option={O.session}>
                <Button variant="primary" onClick={() => { void toggleSpatialXr(); }}>
                    {isActive ? t('options.spatialExit') : t('options.spatialEnter')}
                </Button>
            </Row>
            <Row option={O.recenter}>
                <Button icon={Crosshair} disabled={!isActive} onClick={recenterSpatialView}>
                    {t('options.spatialRecenterView')}
                </Button>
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
