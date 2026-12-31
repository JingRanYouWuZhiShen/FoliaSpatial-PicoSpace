import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import {
  readSourcePackage,
  dependencyClosure,
  closureFiles,
} from '../apps/route-a-webspatial/dev/sources/dependencies.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const ROUTE_A_DIR = path.join(REPO_ROOT, 'apps', 'route-a-webspatial');
const ROUTE_B_DIR = path.join(REPO_ROOT, 'apps', 'route-b-pico-spatial');
const ASSETS_DIR = path.join(ROUTE_B_DIR, 'app', 'src', 'main', 'assets');
const LIBNODE_DIR = path.join(ROUTE_B_DIR, 'app', 'libnode');
const LOCAL_DEVTOOLS = process.env.DEVTOOLS || 'F:\\PicoSpacePro\\DevTools';
const DEVTOOLS_TEMP = fs.existsSync(LOCAL_DEVTOOLS)
  ? path.join(LOCAL_DEVTOOLS, 'temp')
  : os.tmpdir();

const requireFromRouteA = createRequire(path.join(ROUTE_A_DIR, 'package.json'));
const { zipSync } = requireFromRouteA('fflate');

const NODEJS_MOBILE_VERSION = '18.20.4';
const NODEJS_MOBILE_URL = `https://github.com/nodejs-mobile/nodejs-mobile/releases/download/v${NODEJS_MOBILE_VERSION}/nodejs-mobile-v${NODEJS_MOBILE_VERSION}-android.zip`;

function shouldSkipModuleFile(relPath) {
  const norm = relPath.replace(/\\/g, '/');
  const lower = norm.toLowerCase();
  const base = path.posix.basename(lower);

  if (
    lower.endsWith('.d.ts') ||
    lower.endsWith('.d.mts') ||
    lower.endsWith('.d.cts') ||
    lower.endsWith('.map') ||
    lower.endsWith('.md') ||
    lower.endsWith('.markdown') ||
    lower.endsWith('.ts') && !lower.endsWith('.json')
  ) {
    // Keep any runtime .ts only if non-declaration? No, pure JS runtime never requires .ts
    return true;
  }

  if (
    base === 'license' ||
    base === 'licence' ||
    base === 'license.txt' ||
    base === 'licence.txt' ||
    base === 'authors' ||
    base === 'contributors' ||
    base === '.npmignore' ||
    base === '.eslintrc' ||
    base === '.eslintrc.json' ||
    base === '.eslintrc.js' ||
    base === '.prettierrc' ||
    base === 'tsconfig.json' ||
    base === 'makefile'
  ) {
    return true;
  }

  if (
    norm.includes('@neteasecloudmusicapienhanced/api/public/') ||
    norm.includes('/.yarn/') ||
    norm.endsWith('pino-pretty/demo.png')
  ) {
    return true;
  }

  const segments = lower.split('/');
  const nonModuleSegments = segments.filter((s, idx) => s !== 'node_modules' && idx < segments.length - 1);
  if (
    nonModuleSegments.includes('test') ||
    nonModuleSegments.includes('tests') ||
    nonModuleSegments.includes('__tests__') ||
    nonModuleSegments.includes('docs') ||
    nonModuleSegments.includes('doc') ||
    nonModuleSegments.includes('example') ||
    nonModuleSegments.includes('examples') ||
    nonModuleSegments.includes('.github')
  ) {
    return true;
  }

  return false;
}

function walkDirectoryFiles(rootDir) {
  const results = [];
  const walk = (rel) => {
    const abs = rel ? path.join(rootDir, rel) : rootDir;
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      const childAbs = path.join(abs, ent.name);
      const st = fs.statSync(childAbs);
      if (st.isDirectory()) {
        walk(childRel);
      } else if (st.isFile()) {
        results.push({ zipPath: childRel.replace(/\\/g, '/'), absPath: childAbs });
      }
    }
  };
  walk('');
  return results.sort((a, b) => (a.zipPath < b.zipPath ? -1 : a.zipPath > b.zipPath ? 1 : 0));
}

function setNestedZipEntry(tree, zipPath, uint8Data) {
  const parts = zipPath.split('/').filter(Boolean);
  let cursor = tree;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const seg = parts[i];
    if (!cursor[seg]) cursor[seg] = {};
    cursor = cursor[seg];
  }
  cursor[parts[parts.length - 1]] = [uint8Data, { level: 9 }];
}

function ensureLibnodeExtracted() {
  const arm64So = path.join(LIBNODE_DIR, 'bin', 'arm64-v8a', 'libnode.so');
  const x64So = path.join(LIBNODE_DIR, 'bin', 'x86_64', 'libnode.so');
  const nodeHeader = path.join(LIBNODE_DIR, 'include', 'node', 'node.h');

  if (fs.existsSync(arm64So) && fs.existsSync(x64So) && fs.existsSync(nodeHeader)) {
    console.log('[pack-pico-node] libnode.so (arm64-v8a + x86_64) & headers already staged in app/libnode/');
    return;
  }

  const cacheDir = path.join(DEVTOOLS_TEMP, 'nm_check');
  fs.mkdirSync(cacheDir, { recursive: true });
  const zipFile = path.join(cacheDir, `nodejs-mobile-v${NODEJS_MOBILE_VERSION}-android.zip`);

  if (!fs.existsSync(zipFile)) {
    console.log(`[pack-pico-node] Downloading nodejs-mobile v${NODEJS_MOBILE_VERSION} to ${zipFile}...`);
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Invoke-WebRequest -Uri '${NODEJS_MOBILE_URL}' -OutFile '${zipFile}' -UseBasicParsing`,
      ],
      { stdio: 'inherit' },
    );
  }

  console.log(`[pack-pico-node] Extracting arm64-v8a/x86_64 libnode.so + headers into ${LIBNODE_DIR}...`);
  fs.mkdirSync(LIBNODE_DIR, { recursive: true });
  const psScript = `
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $z = [System.IO.Compression.ZipFile]::OpenRead('${zipFile.replace(/'/g, "''")}')
    $outRoot = '${LIBNODE_DIR.replace(/'/g, "''")}'
    foreach ($entry in $z.Entries) {
      $name = $entry.FullName
      if ($name -eq 'bin/arm64-v8a/libnode.so' -or $name -eq 'bin/x86_64/libnode.so' -or ($name.StartsWith('include/node/') -and -not $name.EndsWith('/'))) {
        $dest = Join-Path $outRoot ($name -replace '/', [System.IO.Path]::DirectorySeparatorChar)
        $parent = Split-Path -Parent $dest
        if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dest, $true)
      }
    }
    $z.Dispose()
  `;
  execFileSync('powershell.exe', ['-NoProfile', '-Command', psScript], { stdio: 'inherit' });
  console.log('[pack-pico-node] Staged libnode.so & headers.');
}

function buildNodejsProjectZip() {
  const neteaseSourceDir = path.join(ROUTE_A_DIR, 'sources', 'netease');
  const neteaseMainDir = path.join(neteaseSourceDir, 'main');
  const { specs } = readSourcePackage(neteaseSourceDir);
  const closure = dependencyClosure(['@neteasecloudmusicapienhanced/api'], specs, neteaseSourceDir);
  const allDepFiles = closureFiles(closure);

  const zipTree = {};
  const hash = crypto.createHash('sha256');
  let includedCount = 0;
  let skippedCount = 0;

  const addBufferEntry = (zipPath, buf) => {
    hash.update(zipPath);
    hash.update('\0');
    hash.update(crypto.createHash('sha256').update(buf).digest());
    setNestedZipEntry(zipTree, zipPath, new Uint8Array(buf));
    includedCount += 1;
  };

  // 1. Entry server script & no-ICU TextDecoder/Intl shim for Android nodejs-mobile
  const shimScriptPath = path.join(__dirname, 'folia-no-icu-shim.cjs');
  addBufferEntry('folia-no-icu-shim.cjs', fs.readFileSync(shimScriptPath));
  const serverScriptPath = path.join(__dirname, 'folia-pico-node-server.cjs');
  addBufferEntry('folia-pico-node-server.cjs', fs.readFileSync(serverScriptPath));

  // 2. Folia NetEase main/*.cjs worker & lifecycle pipeline
  for (const name of fs.readdirSync(neteaseMainDir).sort()) {
    if (!name.endsWith('.cjs')) continue;
    let buf = fs.readFileSync(path.join(neteaseMainDir, name));
    if (name === 'upstreamAddressOrder.cjs') {
      // Guard setDefaultAutoSelectFamilyAttemptTimeout for Node 18 compatibility safety
      const patched = buf
        .toString('utf8')
        .replace(
          'netModule.setDefaultAutoSelectFamilyAttemptTimeout(UPSTREAM_ATTEMPT_TIMEOUT_MS);',
          'if (typeof netModule.setDefaultAutoSelectFamilyAttemptTimeout === \'function\') netModule.setDefaultAutoSelectFamilyAttemptTimeout(UPSTREAM_ATTEMPT_TIMEOUT_MS);',
        );
      buf = Buffer.from(patched, 'utf8');
    } else if (name === 'neteaseApiWorker.cjs') {
      // CRITICAL ON ANDROID:
      // 1) Install no-ICU TextDecoder/Intl polyfill (`nodejs-mobile` is built with `--without-intl`).
      // 2) Override os.tmpdir() at the very first line of the worker thread using workerData.tmpDir.
      const workerTmpPrelude = [
        '\'use strict\';',
        'require(\'../folia-no-icu-shim.cjs\');',
        '{',
        '  const _fs = require(\'fs\');',
        '  const _os = require(\'os\');',
        '  const _nodeOs = require(\'node:os\');',
        '  const _wd = require(\'worker_threads\').workerData;',
        '  const _customTmp = (_wd && typeof _wd.tmpDir === \'string\' && _wd.tmpDir) || process.env.FOLIA_TMP_DIR || process.env.TMPDIR;',
        '  if (_customTmp) {',
        '    try { _fs.mkdirSync(_customTmp, { recursive: true }); } catch {}',
        '    _os.tmpdir = () => _customTmp;',
        '    _nodeOs.tmpdir = () => _customTmp;',
        '  }',
        '}',
        '',
      ].join('\n');
      buf = Buffer.from(workerTmpPrelude + buf.toString('utf8'), 'utf8');
    }
    addBufferEntry(`netease-main/${name}`, buf);
  }

  // 3. Full production dependency closure of @neteasecloudmusicapienhanced/api
  for (const file of allDepFiles) {
    if (shouldSkipModuleFile(file.archivePath)) {
      skippedCount += 1;
      continue;
    }
    let depBuf = fs.readFileSync(file.from);
    const normArch = file.archivePath.replace(/\\/g, '/');
    if (normArch.endsWith('path-to-regexp/dist/index.js')) {
      // nodejs-mobile V8 is built with --without-intl so \p{ID_Start} / \p{ID_Continue} throw SyntaxError
      const patchedPtr = depBuf
        .toString('utf8')
        .replace(
          'const ID_START = /^[$_\\p{ID_Start}]$/u;',
          'const ID_START = /^[$_A-Za-z\\u00a0-\\ud7ff\\uf900-\\ufdcf\\ufdf0-\\uffef]$/u;',
        )
        .replace(
          'const ID_CONTINUE = /^[$\\u200c\\u200d\\p{ID_Continue}]$/u;',
          'const ID_CONTINUE = /^[$\\u200c\\u200d0-9A-Za-z_\\u00a0-\\ud7ff\\uf900-\\ufdcf\\ufdf0-\\uffef]$/u;',
        )
        .replace(
          'const ID = /^[$_\\p{ID_Start}][$\\u200c\\u200d\\p{ID_Continue}]*$/u;',
          'const ID = /^[$_A-Za-z\\u00a0-\\ud7ff\\uf900-\\ufdcf\\ufdf0-\\uffef][$\\u200c\\u200d0-9A-Za-z_\\u00a0-\\ud7ff\\uf900-\\ufdcf\\ufdf0-\\uffef]*$/u;',
        );
      depBuf = Buffer.from(patchedPtr, 'utf8');
    } else if (normArch.endsWith('/string-width/index.js')) {
      // Replace Node 20 /v + \p{...} regexes in yargs CLI string-width helper with Node 18 no-ICU safe helper
      const safeStringWidth = [
        '\'use strict\';',
        'function stringWidth(str) {',
        '  const s = String(str ?? \'\').replace(/\\x1B\\[[0-9;]*[a-zA-Z]/g, \'\');',
        '  let w = 0;',
        '  for (const ch of s) { w += (ch.codePointAt(0) > 0xff ? 2 : 1); }',
        '  return w;',
        '}',
        'module.exports = stringWidth;',
        'module.exports.default = stringWidth;',
        '',
      ].join('\n');
      depBuf = Buffer.from(safeStringWidth, 'utf8');
    }
    addBufferEntry(file.archivePath, depBuf);
  }

  const fingerprint = hash.digest('hex').slice(0, 24);
  const metaBuf = Buffer.from(
    JSON.stringify({ fingerprint, nodeMobileTarget: NODEJS_MOBILE_VERSION, files: includedCount }, null, 2),
    'utf8',
  );
  setNestedZipEntry(zipTree, 'folia-bundle-meta.json', new Uint8Array(metaBuf));

  const zipped = zipSync(zipTree);
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  const outZip = path.join(ASSETS_DIR, 'nodejs-project.zip');
  const outSha = path.join(ASSETS_DIR, 'nodejs-project.sha256');
  fs.writeFileSync(outZip, Buffer.from(zipped));
  fs.writeFileSync(outSha, fingerprint, 'utf8');

  console.log(
    `[pack-pico-node] Built nodejs-project.zip: ${(zipped.byteLength / 1048576).toFixed(2)} MB ` +
      `(${includedCount} runtime files, ${skippedCount} non-runtime docs/types skipped, sha=${fingerprint})`,
  );
}

function buildWebDistZip() {
  const distDir = path.join(ROUTE_A_DIR, 'dist');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error(`Frontend dist/index.html not found at ${distDir}. Run npm run build in apps/route-a-webspatial first.`);
  }

  const files = walkDirectoryFiles(distDir);
  const zipTree = {};
  const hash = crypto.createHash('sha256');

  for (const f of files) {
    const buf = fs.readFileSync(f.absPath);
    hash.update(f.zipPath);
    hash.update('\0');
    hash.update(crypto.createHash('sha256').update(buf).digest());
    setNestedZipEntry(zipTree, f.zipPath, new Uint8Array(buf));
  }

  const fingerprint = hash.digest('hex').slice(0, 24);
  const zipped = zipSync(zipTree);
  fs.mkdirSync(ASSETS_DIR, { recursive: true });

  // Remove legacy uncompressed assets/web/ directory if present so APK does not carry duplicate assets
  const legacyWebDir = path.join(ASSETS_DIR, 'web');
  if (fs.existsSync(legacyWebDir)) {
    fs.rmSync(legacyWebDir, { recursive: true, force: true });
  }

  const outZip = path.join(ASSETS_DIR, 'web-dist.zip');
  const outSha = path.join(ASSETS_DIR, 'web-dist.sha256');
  fs.writeFileSync(outZip, Buffer.from(zipped));
  fs.writeFileSync(outSha, fingerprint, 'utf8');

  console.log(
    `[pack-pico-node] Built web-dist.zip: ${(zipped.byteLength / 1048576).toFixed(2)} MB ` +
      `(${files.length} web files, sha=${fingerprint})`,
  );
}

ensureLibnodeExtracted();
buildNodejsProjectZip();
buildWebDistZip();
