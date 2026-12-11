// src/spatial/spatialCanvasPreserveBuffer.ts
// 非 WebXR 展示画布的 2D 可视化 WebGL 上下文强制开启 preserveDrawingBuffer: true，
// 避免歌曲暂停/结束或重播后 RAF 执行顺序反转导致 SpatialFoliaStageScreen 读取到已清空的空帧。

export const SPATIAL_XR_PRESENTER_FLAG = '__spatialXrPresenter';

let installed = false;

export const installSpatialCanvasPreserveBuffer = (): void => {
    if (installed || typeof HTMLCanvasElement === 'undefined') return;
    installed = true;

    const proto = HTMLCanvasElement.prototype;
    const originalGetContext = proto.getContext as unknown as (
        this: HTMLCanvasElement,
        contextId: string,
        options?: unknown,
    ) => RenderingContext | null;

    const patchedGetContext = function (
        this: HTMLCanvasElement,
        contextId: string,
        options?: unknown,
    ): RenderingContext | null {
        if (contextId === 'webgl' || contextId === 'webgl2' || contextId === 'experimental-webgl') {
            const optsObj = options && typeof options === 'object'
                ? (options as Record<string, unknown>)
                : null;
            const hasPresenterFlag = Boolean(optsObj && SPATIAL_XR_PRESENTER_FLAG in optsObj);
            const isXrCompatible = Boolean(optsObj && (optsObj as WebGLContextAttributes).xrCompatible === true);
            const inXrRoot = Boolean(typeof this.closest === 'function' && this.closest('[data-spatial-xr-root="true"]'));

            if (hasPresenterFlag || isXrCompatible || inXrRoot) {
                const cleanOpts: Record<string, unknown> | undefined = optsObj
                    ? { ...optsObj }
                    : undefined;
                if (cleanOpts && hasPresenterFlag) {
                    delete cleanOpts[SPATIAL_XR_PRESENTER_FLAG];
                }
                const xrOpts: Record<string, unknown> = {
                    ...(cleanOpts ?? {}),
                    xrCompatible: true,
                };
                return originalGetContext.call(this, contextId, xrOpts)
                    ?? originalGetContext.call(this, contextId, cleanOpts ?? options);
            }

            const nextOpts: WebGLContextAttributes = {
                ...(optsObj as WebGLContextAttributes | null ?? {}),
                preserveDrawingBuffer: true,
            };
            return originalGetContext.call(this, contextId, nextOpts);
        }

        return originalGetContext.call(this, contextId, options);
    };

    proto.getContext = patchedGetContext as typeof proto.getContext;
};
