'use strict';

/**
 * Folia Spatial — On-Device PICO Space Node.js Web App & NetEase Backend Server
 *
 * Runs directly on PICO Space (PICO OS 6) inside an embedded Node.js 18 LTS runtime (`libnode.so`)
 * hosted by a lightweight Android Foreground Service on `127.0.0.1:15173`, serving:
 *   1. Full Folia Spatial PWA Web Application (`http://localhost:15173` — Chromium Secure Context
 *      in PICO Spatial Browser with native 1-click 360° WebXR `immersive-vr` / `immersive-ar` and PWA install).
 *   2. Unmodified, full-featured Folia NetEase Node.js worker backend (`@neteasecloudmusicapienhanced/api`
 *      via `sources/netease/main/neteaseBackend.cjs` + `neteaseApiWorker.cjs`) at `/api/netease/*`.
 *   3. QQ Music & Kugou word-by-word lyric & WebGL cover CORS proxy at `/api/lyric-proxy`.
 *   4. Headset `/sdcard/Music` & shared local lossless library sync at `/api/pico-apk/*`.
 */

require('./folia-no-icu-shim.cjs');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');

function parseArgs(argv) {
  const out = {};
  for (const arg of argv.slice(2)) {
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq > 2) {
      out[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else {
      out[arg.slice(2)] = 'true';
    }
  }
  return out;
}

const cliArgs = parseArgs(process.argv);
const PREFERRED_PORT = Number(cliArgs.port || process.env.FOLIA_PORT || 15173);
const LISTEN_HOST = cliArgs.host || process.env.FOLIA_HOST || '127.0.0.1';
const WEB_DIR = path.resolve(cliArgs['web-dir'] || process.env.FOLIA_WEB_DIR || path.join(__dirname, 'web'));
const DATA_DIR = path.resolve(cliArgs['data-dir'] || process.env.FOLIA_DATA_DIR || path.join(__dirname, '.folia-data'));
const SDCARD_MUSIC_DIR = cliArgs['sdcard-music-dir'] || process.env.FOLIA_SDCARD_MUSIC_DIR || '/storage/emulated/0/Music';

// CRITICAL ON ANDROID: Configure writable TMPDIR / HOME BEFORE requiring NetEase modules,
// because `@neteasecloudmusicapienhanced/api/util/request.js` calls `os.tmpdir()` at module-load time!
const TMP_DIR = path.join(DATA_DIR, 'tmp');
const SHARED_LIBRARY_DIR = path.join(DATA_DIR, 'shared_library');
fs.mkdirSync(TMP_DIR, { recursive: true });
fs.mkdirSync(SHARED_LIBRARY_DIR, { recursive: true });

try {
  process.chdir(DATA_DIR);
} catch (e) {
  console.warn('[FoliaPicoNode] chdir warning:', e);
}

process.env.FOLIA_TMP_DIR = TMP_DIR;
process.env.TMPDIR = TMP_DIR;
process.env.TMP = TMP_DIR;
process.env.TEMP = TMP_DIR;
process.env.HOME = DATA_DIR;

// Override os.tmpdir() directly because nodejs-mobile on Android ignores TMPDIR and defaults to read-only '/tmp'
os.tmpdir = () => TMP_DIR;
require('os').tmpdir = () => TMP_DIR;

console.log('[FoliaPicoNode] Booting on Node', process.version, process.arch, 'tmpdir=', os.tmpdir(), 'cwd=', process.cwd(), 'webDir=', WEB_DIR);

const { createNeteaseBackend } = require('./netease-main/neteaseBackend.cjs');

const NETEASE_PREFIX = '/api/netease';
const NON_OFFLINE_RETRY_COOLDOWN_MS = 5000;

const IGNORED_NETEASE_REQ_HEADERS = new Set([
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

const LYRIC_PROXY_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,OPTIONS,PATCH,DELETE,POST,PUT',
  'Access-Control-Allow-Headers': [
    'X-CSRF-Token',
    'X-Requested-With',
    'Accept',
    'Accept-Version',
    'Content-Length',
    'Content-MD5',
    'Content-Type',
    'Date',
    'X-Api-Version',
    'KG-Rec',
    'KG-RC',
    'KG-CLIENTTIMEMS',
    'mid',
    'x-router',
  ].join(', '),
};

const LYRIC_PROXY_IGNORED_HEADERS = new Set(['host', 'connection', 'content-length', 'origin', 'referer']);

const SUPPORTED_MEDIA_EXTENSIONS = new Set([
  'flac', 'wav', 'mp3', 'm4a', 'aac', 'ogg', 'opus', 'alac', 'aiff', 'webm',
  'lrc', 'tlrc', 'ttml', 'yrc', 'qrc', 'krc', 'vtt',
  'jpg', 'jpeg', 'png', 'webp',
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.webm': 'audio/webm',
  '.glb': 'model/gltf-binary',
  '.usdz': 'model/vnd.usdz+zip',
  '.lrc': 'text/plain; charset=utf-8',
  '.tlrc': 'text/plain; charset=utf-8',
  '.ttml': 'application/xml; charset=utf-8',
  '.yrc': 'text/plain; charset=utf-8',
  '.qrc': 'text/plain; charset=utf-8',
  '.krc': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

const ncmPackageRoot = path.join(__dirname, 'node_modules', '@neteasecloudmusicapienhanced', 'api');
const workerPath = path.join(__dirname, 'netease-main', 'neteaseApiWorker.cjs');

const neteaseBackend = createNeteaseBackend({
  workerPath,
  workerData: {
    ...(fs.existsSync(path.join(ncmPackageRoot, 'package.json')) ? { packageRoot: ncmPackageRoot } : {}),
    tmpDir: TMP_DIR,
  },
  broadcast: (_channel, status) => {
    console.log('[FoliaPicoNode] NetEase backend status:', JSON.stringify(status));
  },
  onUnhandledRejection: (reason) => {
    console.warn('[FoliaPicoNode] NetEase worker unhandled rejection:', reason);
  },
  onWorkerError: (error) => {
    console.error('[FoliaPicoNode] NetEase worker error:', error);
  },
});

neteaseBackend.preload();
void neteaseBackend.start('startup');

let lastNeteaseErrorRetryAt = 0;
let handoffSnapshotJson = null;

async function ensureNeteaseBackendPort() {
  let port = neteaseBackend.getPort();
  if (port) return { port, status: neteaseBackend.getStatus() };

  const status = neteaseBackend.getStatus();
  if (status.status === 'starting' || status.status === 'idle') {
    await neteaseBackend.start('request');
  } else if (status.status === 'error') {
    if (status.offline) {
      await neteaseBackend.start('needed');
    } else if (Date.now() - lastNeteaseErrorRetryAt >= NON_OFFLINE_RETRY_COOLDOWN_MS) {
      lastNeteaseErrorRetryAt = Date.now();
      await neteaseBackend.start('retry');
    }
  }

  port = neteaseBackend.getPort();
  return { port, status: neteaseBackend.getStatus() };
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  res.setHeader('Access-Control-Allow-Origin', origin || '*');
  if (origin) {
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Cookie, X-Requested-With, Range');
}

function sendJson(req, res, statusCode, payload) {
  setCorsHeaders(req, res);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function readRequestBodyBuffer(req, maxBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        reject(new Error(`Request body exceeded ${maxBytes} bytes`));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function handleNeteaseProxy(req, res, requestUrl) {
  if (req.method === 'OPTIONS') {
    setCorsHeaders(req, res);
    res.statusCode = 204;
    res.end();
    return;
  }

  const subPath = requestUrl.pathname.slice(NETEASE_PREFIX.length) || '/';

  if (subPath === '/__diagnostics') {
    const diag = await neteaseBackend.getDiagnostics();
    sendJson(req, res, 200, {
      ok: true,
      engine: 'nodejs-mobile',
      nodeVersion: process.version,
      arch: process.arch,
      tmpdir: os.tmpdir(),
      ...diag,
    });
    return;
  }

  const { port, status } = await ensureNeteaseBackendPort();
  if (!port) {
    sendJson(req, res, 502, {
      code: 502,
      msg: status.error || 'Local NetEase Node.js API backend is unavailable',
      status: status.status,
      offline: Boolean(status.offline),
    });
    return;
  }

  if (subPath === '/' && !requestUrl.search) {
    sendJson(req, res, 200, {
      code: 200,
      status: 'running',
      engine: 'nodejs',
      nodeVersion: process.version,
      workerPort: port,
    });
    return;
  }

  const forwardHeaders = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (!value || key.startsWith(':') || IGNORED_NETEASE_REQ_HEADERS.has(key.toLowerCase())) continue;
    forwardHeaders[key] = value;
  }

  const method = (req.method || 'GET').toUpperCase();
  const hasBody = method === 'POST' || method === 'PUT' || method === 'PATCH';
  let bodyBuf = null;
  if (hasBody) {
    bodyBuf = await readRequestBodyBuffer(req);
    forwardHeaders['content-length'] = String(bodyBuf.length);
  }

  await new Promise((resolve) => {
    const proxyReq = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: `${subPath}${requestUrl.search}`,
        method,
        headers: forwardHeaders,
      },
      (proxyRes) => {
        setCorsHeaders(req, res);
        res.statusCode = proxyRes.statusCode || 502;
        if (proxyRes.statusMessage) {
          res.statusMessage = proxyRes.statusMessage;
        }
        res.setHeader(
          'Content-Type',
          proxyRes.headers['content-type'] || 'application/json; charset=utf-8',
        );
        res.setHeader('Cache-Control', 'no-store');
        const setCookie = proxyRes.headers['set-cookie'];
        if (setCookie && setCookie.length > 0) {
          res.setHeader('Set-Cookie', setCookie);
        }
        proxyRes.pipe(res);
        proxyRes.on('end', resolve);
        proxyRes.on('error', () => resolve());
      },
    );

    proxyReq.on('error', (err) => {
      console.error('[FoliaPicoNode] NetEase upstream proxy error:', err);
      if (!res.headersSent) {
        sendJson(req, res, 502, {
          code: 502,
          msg: err instanceof Error ? err.message : String(err),
        });
      } else {
        res.end();
      }
      resolve();
    });

    if (bodyBuf && bodyBuf.length > 0) {
      proxyReq.write(bodyBuf);
    }
    proxyReq.end();
  });
}

function isAllowedLyricProxyHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    h === 'qq.com' ||
    h.endsWith('.qq.com') ||
    h === 'y.gtimg.cn' ||
    h === 'kugou.com' ||
    h.endsWith('.kugou.com') ||
    h === 'kgimg.com' ||
    h.endsWith('.kgimg.com')
  );
}

function setLyricCors(res) {
  for (const [k, v] of Object.entries(LYRIC_PROXY_CORS_HEADERS)) {
    res.setHeader(k, v);
  }
}

async function handleLyricProxy(req, res, requestUrl) {
  if (req.method === 'OPTIONS') {
    setLyricCors(res);
    res.statusCode = 200;
    res.end();
    return;
  }

  const targetUrlStr = requestUrl.searchParams.get('url');
  if (!targetUrlStr) {
    setLyricCors(res);
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Missing url parameter' }));
    return;
  }

  try {
    const targetUrl = new URL(targetUrlStr);
    if (!isAllowedLyricProxyHost(targetUrl.hostname)) {
      setLyricCors(res);
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'Forbidden: Domain not allowed' }));
      return;
    }

    const headers = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (!value || LYRIC_PROXY_IGNORED_HEADERS.has(key.toLowerCase())) continue;
      headers[key] = Array.isArray(value) ? value.join(', ') : value;
    }

    const method = (req.method || 'GET').toUpperCase();
    const hasBody = method === 'POST' || method === 'PUT' || method === 'PATCH';
    const body = hasBody ? await readRequestBodyBuffer(req) : undefined;

    const upstream = await fetch(targetUrl.toString(), {
      method,
      headers,
      body,
    });

    setLyricCors(res);
    res.statusCode = upstream.status;
    const contentType = upstream.headers.get('content-type');
    if (contentType) {
      res.setHeader('Content-Type', contentType);
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.end(buf);
  } catch (err) {
    console.error('[FoliaPicoNode] Lyric proxy error:', err);
    setLyricCors(res);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Proxy request failed', details: String(err) }));
  }
}

function sanitizeRelativeMediaPath(rel) {
  const normalized = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('\0')) return null;
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === '.' || p === '..')) return null;
  return parts.join('/');
}

function collectMediaFiles(baseDir, sourceTag, outList, maxFiles = 2000) {
  if (!baseDir || !fs.existsSync(baseDir)) return;
  const walk = (relDir) => {
    if (outList.length >= maxFiles) return;
    const absDir = relDir ? path.join(baseDir, relDir) : baseDir;
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (outList.length >= maxFiles) return;
      if (ent.name.startsWith('.')) continue;
      const childRel = relDir ? `${relDir}/${ent.name}` : ent.name;
      const childAbs = path.join(absDir, ent.name);
      try {
        const st = fs.statSync(childAbs);
        if (st.isDirectory()) {
          walk(childRel);
        } else if (st.isFile()) {
          const ext = path.extname(ent.name).slice(1).toLowerCase();
          if (SUPPORTED_MEDIA_EXTENSIONS.has(ext)) {
            outList.push({
              source: sourceTag,
              path: childRel,
              size: st.size,
              lastModified: Math.floor(st.mtimeMs),
            });
          }
        }
      } catch {
        // Ignore unreadable entries
      }
    }
  };
  walk('');
}

function streamFileWithRange(req, res, absPath, contentType, cacheControl) {
  let st;
  try {
    st = fs.statSync(absPath);
    if (!st.isFile()) return false;
  } catch {
    return false;
  }

  setCorsHeaders(req, res);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Accept-Ranges', 'bytes');
  if (cacheControl) {
    res.setHeader('Cache-Control', cacheControl);
  }

  const total = st.size;
  const rangeHeader = req.headers.range;
  if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader.trim())) {
    const [startStr, endStr] = rangeHeader.trim().slice(6).split('-');
    let start = startStr ? parseInt(startStr, 10) : 0;
    let end = endStr ? parseInt(endStr, 10) : total - 1;
    if (!startStr && endStr) {
      const suffixLen = parseInt(endStr, 10);
      start = Math.max(0, total - suffixLen);
      end = total - 1;
    }
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
      res.statusCode = 416;
      res.setHeader('Content-Range', `bytes */${total}`);
      res.end();
      return true;
    }
    end = Math.min(end, total - 1);
    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
    res.setHeader('Content-Length', String(end - start + 1));
    if (req.method === 'HEAD') {
      res.end();
      return true;
    }
    fs.createReadStream(absPath, { start, end }).pipe(res);
    return true;
  }

  res.statusCode = 200;
  res.setHeader('Content-Length', String(total));
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  fs.createReadStream(absPath).pipe(res);
  return true;
}

async function handlePicoApkApi(req, res, requestUrl) {
  if (req.method === 'OPTIONS') {
    setCorsHeaders(req, res);
    res.statusCode = 204;
    res.end();
    return;
  }

  const pathname = requestUrl.pathname;
  if (pathname === '/api/pico-apk/health') {
    sendJson(req, res, 200, {
      ok: true,
      app: 'folia-spatial-pico-apk',
      mode: 'pico-browser-webapp-nodejs',
      nodeVersion: process.version,
      netease: neteaseBackend.getStatus(),
    });
    return;
  }

  if (pathname === '/api/pico-apk/handoff') {
    if (req.method === 'POST' || req.method === 'PUT') {
      const buf = await readRequestBodyBuffer(req, 2 * 1024 * 1024);
      handoffSnapshotJson = buf.toString('utf8');
      sendJson(req, res, 200, { ok: true });
      return;
    }
    if (req.method === 'DELETE') {
      handoffSnapshotJson = null;
      sendJson(req, res, 200, { ok: true });
      return;
    }
    const consume = requestUrl.searchParams.get('consume') === '1';
    const current = handoffSnapshotJson;
    if (consume) handoffSnapshotJson = null;
    let payload = null;
    if (current) {
      try {
        payload = JSON.parse(current);
      } catch {
        payload = null;
      }
    }
    sendJson(req, res, 200, { ok: true, handoff: payload });
    return;
  }

  if (pathname === '/api/pico-apk/shared-files') {
    const files = [];
    collectMediaFiles(SHARED_LIBRARY_DIR, 'shared', files);
    collectMediaFiles(SDCARD_MUSIC_DIR, 'sdcard_music', files);
    sendJson(req, res, 200, { ok: true, files });
    return;
  }

  if (pathname === '/api/pico-apk/shared-file') {
    const relPath = sanitizeRelativeMediaPath(requestUrl.searchParams.get('path'));
    if (!relPath) {
      sendJson(req, res, 400, { ok: false, error: 'Invalid path' });
      return;
    }
    if (req.method === 'PUT' || req.method === 'POST') {
      const destAbs = path.resolve(SHARED_LIBRARY_DIR, ...relPath.split('/'));
      if (!destAbs.startsWith(path.resolve(SHARED_LIBRARY_DIR) + path.sep)) {
        sendJson(req, res, 403, { ok: false, error: 'Forbidden path' });
        return;
      }
      fs.mkdirSync(path.dirname(destAbs), { recursive: true });
      await new Promise((resolve, reject) => {
        const ws = fs.createWriteStream(destAbs);
        req.pipe(ws);
        ws.on('finish', resolve);
        ws.on('error', reject);
        req.on('error', reject);
      });
      sendJson(req, res, 200, { ok: true, path: relPath });
      return;
    }

    const source = requestUrl.searchParams.get('source') === 'sdcard_music' ? 'sdcard_music' : 'shared';
    const rootDir = path.resolve(source === 'sdcard_music' ? SDCARD_MUSIC_DIR : SHARED_LIBRARY_DIR);
    const targetAbs = path.resolve(rootDir, ...relPath.split('/'));
    if (!targetAbs.startsWith(rootDir + path.sep)) {
      sendJson(req, res, 403, { ok: false, error: 'Forbidden path' });
      return;
    }
    const ext = path.extname(targetAbs).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    if (!streamFileWithRange(req, res, targetAbs, mime, 'no-cache')) {
      sendJson(req, res, 404, { ok: false, error: 'File not found' });
    }
    return;
  }

  sendJson(req, res, 404, { ok: false, error: `Unknown endpoint: ${pathname}` });
}

function isNoCacheWebEntry(relPath) {
  const base = path.posix.basename(relPath);
  return (
    relPath === 'index.html' ||
    relPath === 'stage-client.html' ||
    relPath === 'mod-export.html' ||
    base === 'sw.js' ||
    base === 'registerSW.js' ||
    base === 'folia-cover-sw.js' ||
    base === 'runtime-config.js' ||
    base === 'manifest.webmanifest' ||
    /^workbox-[0-9a-f]+\.js$/i.test(base)
  );
}

function handleStaticWeb(req, res, requestUrl) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.end('Method Not Allowed');
    return;
  }

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(requestUrl.pathname || '/');
  } catch {
    decodedPath = '/';
  }

  const cleanRel = decodedPath.replace(/\\/g, '/').replace(/^\/+/, '') || 'index.html';
  const webRoot = path.resolve(WEB_DIR);
  const candidateAbs = path.resolve(webRoot, ...cleanRel.split('/'));

  if (candidateAbs === webRoot || candidateAbs.startsWith(webRoot + path.sep)) {
    const ext = path.extname(candidateAbs).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    const cacheCtrl = isNoCacheWebEntry(cleanRel)
      ? 'no-cache, no-store, must-revalidate'
      : cleanRel.startsWith('assets/')
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=300';

    if (streamFileWithRange(req, res, candidateAbs, mime, cacheCtrl)) {
      return;
    }
  }

  // SPA fallback only for extensionless client routes
  const hasFileExt = /\.[a-z0-9]{1,8}$/i.test(path.posix.basename(cleanRel));
  if (!hasFileExt) {
    const indexAbs = path.join(webRoot, 'index.html');
    if (
      streamFileWithRange(
        req,
        res,
        indexAbs,
        'text/html; charset=utf-8',
        'no-cache, no-store, must-revalidate',
      )
    ) {
      return;
    }
  }

  res.statusCode = 404;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.end('404 Not Found');
}

const httpServer = http.createServer(async (req, res) => {
  try {
    const requestUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = requestUrl.pathname;

    if (pathname === NETEASE_PREFIX || pathname.startsWith(`${NETEASE_PREFIX}/`)) {
      await handleNeteaseProxy(req, res, requestUrl);
      return;
    }
    if (pathname === '/api/lyric-proxy') {
      await handleLyricProxy(req, res, requestUrl);
      return;
    }
    if (pathname.startsWith('/api/pico-apk/')) {
      await handlePicoApkApi(req, res, requestUrl);
      return;
    }
    if (pathname.startsWith('/api/')) {
      sendJson(req, res, 404, { error: `API endpoint not mounted: ${pathname}` });
      return;
    }

    handleStaticWeb(req, res, requestUrl);
  } catch (err) {
    console.error('[FoliaPicoNode] Unhandled HTTP server error:', err);
    if (!res.headersSent) {
      sendJson(req, res, 500, { error: err instanceof Error ? err.message : String(err) });
    } else {
      res.end();
    }
  }
});

function listenWithPortFallback(port, attemptsLeft) {
  httpServer.once('error', (err) => {
    if (err && err.code === 'EADDRINUSE' && attemptsLeft > 0) {
      console.warn(`[FoliaPicoNode] Port ${port} in use, trying ${port + 1}...`);
      listenWithPortFallback(port + 1, attemptsLeft - 1);
    } else {
      console.error('[FoliaPicoNode] Fatal listen error:', err);
      process.exitCode = 1;
    }
  });

  httpServer.listen(port, LISTEN_HOST, () => {
    const addr = httpServer.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    // Write active port file so Android Kotlin Service knows the exact bound port immediately
    try {
      fs.writeFileSync(
        path.join(DATA_DIR, 'server_ready.json'),
        JSON.stringify({
          port: actualPort,
          baseUrl: `http://localhost:${actualPort}`,
          pid: process.pid,
          nodeVersion: process.version,
          startedAt: Date.now(),
        }),
        'utf8',
      );
    } catch (e) {
      console.warn('[FoliaPicoNode] Could not write server_ready.json:', e);
    }
    console.log(`[FoliaPicoNode] READY http://localhost:${actualPort} (bound ${LISTEN_HOST}:${actualPort})`);
  });
}

listenWithPortFallback(PREFERRED_PORT, 10);
