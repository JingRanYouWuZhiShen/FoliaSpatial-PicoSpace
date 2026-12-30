import React, { useEffect } from 'react';
import { Crosshair, ExternalLink, FolderSync } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import {
    getNativePicoApkBridge,
    isInsidePicoStandaloneApk,
} from '../../../../spatial/picoApkBridge';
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
// 空间设置页：遵循 Folia 原版设置套件与 PICO Space Pro 交互规范，一键进入/退出纯净 VR 全景模式、
// 重回视野中心，并在独立运行 APK 双模环境下支持一键唤起 PICO 空间引擎进入真 360° WebXR 全景舞台。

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
    const inStandaloneApk = isInsidePicoStandaloneApk();

    const handleOpenPicoXrEngine = () => {
        if (typeof window !== 'undefined' && typeof window.__foliaTriggerPicoXrHandoff === 'function') {
            window.__foliaTriggerPicoXrHandoff();
            return;
        }
        getNativePicoApkBridge()?.openInPicoXrBrowser('/?pico_handoff=1');
    };

    const handleSyncHeadsetMusic = () => {
        const bridge = getNativePicoApkBridge();
        if (bridge?.hasMediaPermission && !bridge.hasMediaPermission() && bridge.requestMediaPermission) {
            bridge.requestMediaPermission();
            return;
        }
        void window.__foliaSyncPicoSharedLibrary?.(true);
    };

    return (
        <Group def={SPATIAL}>
            <Row option={O.session}>
                <div className="flex flex-wrap items-center gap-2">
                    {inStandaloneApk && !isXrReady && (
                        <Button
                            variant="primary"
                            icon={ExternalLink}
                            onClick={handleOpenPicoXrEngine}
                        >
                            PICO 真 360° 全景舞台
                        </Button>
                    )}
                    <Button
                        variant={inStandaloneApk && !isXrReady ? undefined : 'primary'}
                        onClick={() => { void toggleSpatialXr(); }}
                    >
                        {isActive
                            ? t('options.spatialExit')
                            : inStandaloneApk && !isXrReady
                                ? '窗口 3D 预览'
                                : t('options.spatialEnter')}
                    </Button>
                    {inStandaloneApk && (
                        <Button
                            icon={FolderSync}
                            onClick={handleSyncHeadsetMusic}
                        >
                            同步头显曲库
                        </Button>
                    )}
                </div>
            </Row>
            <Row option={O.recenter}>
                <Button icon={Crosshair} disabled={!isActive} onClick={recenterSpatialView}>
                    {t('options.spatialRecenterView')}
                </Button>
            </Row>
            <Row option={O.status}>
                <Value>
                    {isXrReady
                        ? t('options.spatialStatusReady')
                        : inStandaloneApk
                            ? '独立 APK 双模引擎 (127.0.0.1)'
                            : t('options.spatialStatusPreview')}
                </Value>
            </Row>
        </Group>
    );
};

export default SpatialPage;
