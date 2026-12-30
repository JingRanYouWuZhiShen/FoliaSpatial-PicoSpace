// src/spatial/picoOpfsPicker.ts
// PICO OS 6 (Android Chromium) / 跨浏览器无损音频与多格式逐字歌词 OPFS 持久化导入桥接层：
// 当运行环境不提供桌面专有的 window.showDirectoryPicker 时，或用户直接多选音频+歌词文件时，
// 将选中的 .flac/.wav/.mp3/.m4a/.ogg 与 .lrc/.ttml/.yrc/.qrc/.krc/.vtt/.png/.jpg 写入 OPFS 持久化目录，
// 并返回标准 FileSystemDirectoryHandle 交由 Folia 原生 localMusicService 扫描解析。

export const SPATIAL_OPFS_LIBRARY_FOLDER = 'Folia_Spatial_Library';

export const ACCEPTED_SPATIAL_IMPORT_EXTENSIONS =
    'audio/*,.flac,.wav,.mp3,.m4a,.aac,.ogg,.opus,.alac,.aiff,.lrc,.tlrc,.ttml,.yrc,.qrc,.krc,.vtt,.jpg,.jpeg,.png,.webp';

const LYRIC_EXT_REGEX = /\.(lrc|tlrc|ttml|yrc|qrc|krc|vtt)$/i;
const AUDIO_EXT_REGEX = /\.(flac|wav|mp3|m4a|aac|ogg|opus|alac|aiff|webm)$/i;

const sanitizeSegment = (segment: string): string =>
    segment.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').trim() || 'item';

async function writeBlobToOpfsFile(
    dirHandle: FileSystemDirectoryHandle,
    relativePath: string,
    data: Blob | ArrayBuffer | string,
): Promise<void> {
    const parts = relativePath
        .split('/')
        .map(p => p.trim())
        .filter(Boolean)
        .map(sanitizeSegment);
    if (parts.length === 0) return;

    let currentDir = dirHandle;
    for (let i = 0; i < parts.length - 1; i += 1) {
        currentDir = await currentDir.getDirectoryHandle(parts[i], { create: true });
    }
    const fileName = parts[parts.length - 1];
    const fileHandle = await currentDir.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(data);
    await writable.close();
}

/**
 * 将用户选中的一组本地音频/逐字歌词/封面文件写入 OPFS 持久化目录并返回该目录句柄。
 * 若用户仅导入了单个歌词文件 (.ttml/.yrc/.qrc/.krc/.lrc) 且提供了当前播放本地歌曲的文件名词干，
 * 会自动在同目录复制一份同名伴生歌词，确保立刻与当前曲目完成绑定。
 */
export async function writeFilesIntoOpfsFolder(
    files: readonly File[],
    options: {
        folderName?: string;
        activeLocalFileStem?: string | null;
    } = {},
): Promise<FileSystemDirectoryHandle> {
    if (typeof navigator === 'undefined' || typeof navigator.storage?.getDirectory !== 'function') {
        throw new Error('当前浏览器环境不支持 OPFS (Origin Private File System)，请通过 http://localhost:5173 安全上下文访问。');
    }

    const folderName = options.folderName || SPATIAL_OPFS_LIBRARY_FOLDER;
    const opfsRoot = await navigator.storage.getDirectory();
    const targetDir = await opfsRoot.getDirectoryHandle(folderName, { create: true });

    const audioFiles = files.filter(f => f.type.startsWith('audio/') || AUDIO_EXT_REGEX.test(f.name));
    const lyricFiles = files.filter(f => LYRIC_EXT_REGEX.test(f.name));

    const mirroredEntries: Array<{ relPath: string; blob: Blob }> = [];

    for (const file of files) {
        const rel = file.webkitRelativePath
            ? file.webkitRelativePath.split('/').slice(1).join('/') || file.name
            : file.name;
        await writeBlobToOpfsFile(targetDir, rel, file);
        mirroredEntries.push({ relPath: rel, blob: file });
    }

    // 快捷挂载伴生歌词：仅选了 1 个歌词文件且当前只有 1 首音频（或传入了当前播放本地歌曲词干）时，自动镜像同名歌词
    if (audioFiles.length === 0 && lyricFiles.length === 1 && options.activeLocalFileStem) {
        const lyricFile = lyricFiles[0];
        const extMatch = lyricFile.name.match(/\.[^.]+$/);
        const ext = extMatch ? extMatch[0] : '.lrc';
        const pairedName = `${options.activeLocalFileStem}${ext}`;
        if (pairedName.toLowerCase() !== lyricFile.name.toLowerCase()) {
            await writeBlobToOpfsFile(targetDir, pairedName, lyricFile);
            mirroredEntries.push({ relPath: pairedName, blob: lyricFile });
        }
    } else if (audioFiles.length === 1 && lyricFiles.length === 1) {
        const audioStem = audioFiles[0].name.replace(/\.[^.]+$/, '');
        const lyricStem = lyricFiles[0].name.replace(/\.[^.]+$/, '');
        if (audioStem.toLowerCase() !== lyricStem.toLowerCase()) {
            const extMatch = lyricFiles[0].name.match(/\.[^.]+$/);
            const ext = extMatch ? extMatch[0] : '.lrc';
            const pairedRel = `${audioStem}${ext}`;
            await writeBlobToOpfsFile(targetDir, pairedRel, lyricFiles[0]);
            mirroredEntries.push({ relPath: pairedRel, blob: lyricFiles[0] });
        }
    }

    // 异步镜像至 PICO 独立 APK 本机共享曲库，确保切换至 PICO 空间浏览器 360° VR 时曲目与歌词无缝共享
    void import('./picoApkBridge')
        .then(m => m.mirrorFilesToPicoSharedLibrary(mirroredEntries))
        .catch(() => {});

    return targetDir;
}

/**
 * 弹出跨端文件多选框（兼容 PICO OS 6 空间浏览器、Android Chromium 及桌面浏览器），
 * 将选中的文件写入 OPFS 持久化目录并返回 FileSystemDirectoryHandle；若用户取消则返回 null。
 */
export function pickFilesIntoOpfsFolder(
    folderName = SPATIAL_OPFS_LIBRARY_FOLDER,
    activeLocalFileStem?: string | null,
): Promise<FileSystemDirectoryHandle | null> {
    return new Promise((resolve, reject) => {
        if (typeof document === 'undefined') {
            resolve(null);
            return;
        }
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = true;
        input.accept = ACCEPTED_SPATIAL_IMPORT_EXTENSIONS;
        input.style.position = 'fixed';
        input.style.left = '-9999px';
        input.style.opacity = '0';
        document.body.appendChild(input);

        let settled = false;
        const cleanup = () => {
            window.removeEventListener('focus', handleWindowFocus);
            input.remove();
        };

        const handleWindowFocus = () => {
            window.setTimeout(() => {
                if (!settled && (!input.files || input.files.length === 0)) {
                    settled = true;
                    cleanup();
                    resolve(null);
                }
            }, 900);
        };

        input.addEventListener('change', () => {
            if (settled) return;
            settled = true;
            const picked = input.files ? Array.from(input.files) : [];
            cleanup();
            if (picked.length === 0) {
                resolve(null);
                return;
            }
            writeFilesIntoOpfsFolder(picked, { folderName, activeLocalFileStem })
                .then(resolve)
                .catch(reject);
        });

        input.addEventListener('cancel', () => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(null);
        });

        window.addEventListener('focus', handleWindowFocus);
        input.click();
    });
}

export { writeBlobToOpfsFile };
