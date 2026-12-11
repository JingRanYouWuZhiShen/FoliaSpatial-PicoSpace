import { createRequire } from 'node:module';

// dev/netease/neteaseWebApiPlugin.mjs
// 网页版 / PICO 浏览器（Route A）二阶段网易云音乐同源 API 插件：
// 复用 Folia 原生 sources/netease/main/neteaseBackend.cjs（纯 Node worker_threads，零 Electron 依赖）
// 在本机 127.0.0.1 独立工作线程中拉起 @neteasecloudmusicapienhanced/api，
// 并经当前 Vite dev / preview 服务器（含局域网 HTTPS :5174）在同源路径 `/api/netease/*` 透明代理转发。

const require = createRequire(import.meta.url);
const { createNeteaseBackend } = require('../../sources/netease/main/neteaseBackend.cjs');

const PREFIX = '/api/netease';
const IGNORED_REQUEST_HEADERS = new Set([
    'host',
    'connection',
    'content-length',
    'origin',
    'referer',
    'x-forwarded-for',
    'x-real-ip',
    'x-forwarded-host',
    'x-forwarded-proto',
]);
const NON_OFFLINE_RETRY_COOLDOWN_MS = 5000;

function setCorsHeaders(req, res) {
    const origin = req.headers.origin;
    res.setHeader('Access-Control-Allow-Origin', origin || '*');
    if (origin) {
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Cookie, X-Requested-With');
}

function sendJson(req, res, statusCode, payload) {
    setCorsHeaders(req, res);
    res.statusCode = statusCode;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(payload));
}

function readRequestBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        req.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))));
        req.on('error', reject);
    });
}

function attachNeteaseMiddleware(server) {
    const backend = createNeteaseBackend({
        broadcast: () => {},
        onUnhandledRejection: (reason) => {
            console.warn('[NeteaseWebApi] worker unhandled rejection:', reason);
        },
        onWorkerError: (error) => {
            console.error('[NeteaseWebApi] worker error:', error);
        },
    });

    backend.preload();
    void backend.start('startup');

    server.httpServer?.once('close', () => {
        void backend.stop();
    });

    let lastErrorRetryAt = 0;

    async function ensureBackendPort() {
        let port = backend.getPort();
        if (port) return { port, status: backend.getStatus() };

        const status = backend.getStatus();
        if (status.status === 'starting' || status.status === 'idle') {
            await backend.start('request');
        } else if (status.status === 'error') {
            if (status.offline) {
                await backend.start('needed');
            } else if (Date.now() - lastErrorRetryAt >= NON_OFFLINE_RETRY_COOLDOWN_MS) {
                lastErrorRetryAt = Date.now();
                await backend.start('retry');
            }
        }

        port = backend.getPort();
        return { port, status: backend.getStatus() };
    }

    server.middlewares.use(async (req, res, next) => {
        const requestUrl = new URL(req.url ?? '/', 'http://localhost');
        if (requestUrl.pathname !== PREFIX && !requestUrl.pathname.startsWith(`${PREFIX}/`)) {
            next();
            return;
        }

        if (req.method === 'OPTIONS') {
            setCorsHeaders(req, res);
            res.statusCode = 204;
            res.end();
            return;
        }

        const { port, status } = await ensureBackendPort();
        if (!port) {
            sendJson(req, res, 502, {
                code: 502,
                msg: status.error || 'Local NetEase API backend is unavailable',
                status: status.status,
            });
            return;
        }

        const subPath = requestUrl.pathname.slice(PREFIX.length) || '/';
        if (subPath === '/' && !requestUrl.search) {
            sendJson(req, res, 200, { code: 200, status: 'running' });
            return;
        }

        try {
            const targetUrl = `http://127.0.0.1:${port}${subPath}${requestUrl.search}`;
            const headers = new Headers();
            for (const [key, value] of Object.entries(req.headers)) {
                if (!value || key.startsWith(':') || IGNORED_REQUEST_HEADERS.has(key.toLowerCase())) continue;
                headers.set(key, Array.isArray(value) ? value.join(', ') : value);
            }

            const hasBody = ['POST', 'PUT', 'PATCH'].includes((req.method ?? 'GET').toUpperCase());
            const upstream = await fetch(targetUrl, {
                method: req.method ?? 'GET',
                headers,
                body: hasBody ? await readRequestBody(req) : undefined,
                redirect: 'manual',
            });

            setCorsHeaders(req, res);
            res.statusCode = upstream.status;
            res.statusMessage = upstream.statusText;

            const contentType = upstream.headers.get('content-type');
            res.setHeader('Content-Type', contentType || 'application/json; charset=utf-8');

            if (typeof upstream.headers.getSetCookie === 'function') {
                const cookies = upstream.headers.getSetCookie();
                if (cookies.length > 0) {
                    res.setHeader('Set-Cookie', cookies);
                }
            }

            const body = Buffer.from(await upstream.arrayBuffer());
            res.end(body);
        } catch (error) {
            console.error('[NeteaseWebApi] proxy request failed:', error);
            sendJson(req, res, 502, {
                code: 502,
                msg: error instanceof Error ? error.message : String(error),
            });
        }
    });
}

export function neteaseWebApiPlugin() {
    return {
        name: 'folia-netease-web-api',
        configureServer(server) {
            attachNeteaseMiddleware(server);
        },
        configurePreviewServer(server) {
            attachNeteaseMiddleware(server);
        },
    };
}

export default neteaseWebApiPlugin;
