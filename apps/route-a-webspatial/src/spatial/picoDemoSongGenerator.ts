import type { LocalSong } from '../types';
import { importDirectoryHandle } from '../services/localMusicService';
import { writeBlobToOpfsFile } from './picoOpfsPicker';

// src/spatial/picoDemoSongGenerator.ts
// 一键在 OPFS 中合成并导入「无损 16-bit PCM WAV + 512px 动态星云专辑封面 + Apple Music 级逐字双语 .ttml 歌词」
// 供 PICO OS 6 模拟器 / 真机在尚未拷贝本地 FLAC 前即刻验收「封面 OKLab 动态取色 + 逐字辉光/灵魂出窍 + 全景 WebXR」。

export const SPATIAL_DEMO_FOLDER = 'Folia_Spatial_Demo';
const DEMO_TRACK_STEM = 'Folia Spatial Odyssey';

function encodeStereoWav16Bit(durationSec = 32, sampleRate = 22050): Blob {
    const numChannels = 2;
    const totalSamples = Math.floor(durationSec * sampleRate);
    const dataByteLength = totalSamples * numChannels * 2;
    const buffer = new ArrayBuffer(44 + dataByteLength);
    const view = new DataView(buffer);

    const writeAscii = (offset: number, str: string) => {
        for (let i = 0; i < str.length; i += 1) {
            view.setUint8(offset + i, str.charCodeAt(i));
        }
    };

    writeAscii(0, 'RIFF');
    view.setUint32(4, 36 + dataByteLength, true);
    writeAscii(8, 'WAVE');
    writeAscii(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * numChannels * 2, true);
    view.setUint16(32, numChannels * 2, true);
    view.setUint16(34, 16, true);
    writeAscii(36, 'data');
    view.setUint32(40, dataByteLength, true);

    // 温暖梦幻空间和弦进程 (Fmaj7 -> G6 -> Em7 -> Am9) + 105 BPM 柔和底鼓脉冲 + 晶莹泛音琶音
    const chords = [
        [174.61, 220.0, 261.63, 329.63],
        [196.0, 246.94, 293.66, 329.63],
        [164.81, 196.0, 246.94, 293.66],
        [220.0, 261.63, 329.63, 493.88],
    ];
    const arpNotes = [523.25, 659.25, 783.99, 987.77, 1046.5, 783.99, 659.25, 587.33];
    const beatPeriod = 60 / 105;
    const eighthPeriod = beatPeriod / 2;

    let ptr = 44;
    for (let i = 0; i < totalSamples; i += 1) {
        const t = i / sampleRate;
        const fadeOut = t > durationSec - 2.2 ? Math.max(0, (durationSec - t) / 2.2) : 1;
        const fadeIn = t < 0.6 ? t / 0.6 : 1;
        const masterEnv = fadeIn * fadeOut;

        // 1. 低频空间底鼓脉冲 (驱动 Bass 粒子涟漪)
        const beatPhase = (t % beatPeriod) / beatPeriod;
        const kickEnv = Math.exp(-beatPhase * 8.5);
        const kickFreq = 52 + 88 * Math.exp(-beatPhase * 18);
        const kick = Math.sin(2 * Math.PI * kickFreq * (t % beatPeriod)) * kickEnv * 0.36;

        // 2. 中频温暖立体声合成器铺底 (驱动 Mid 人声/辉光能量)
        const chordIdx = Math.floor(t / (beatPeriod * 4)) % chords.length;
        const chord = chords[chordIdx];
        let padL = 0;
        let padR = 0;
        for (let c = 0; c < chord.length; c += 1) {
            const f = chord[c];
            padL += Math.sin(2 * Math.PI * (f * 0.999) * t + c * 0.7) * 0.085;
            padR += Math.sin(2 * Math.PI * (f * 1.001) * t + c * 1.1) * 0.085;
        }

        // 3. 高频晶莹星尘琶音 (驱动 Treble 闪烁与逐字跃动)
        const stepIdx = Math.floor(t / eighthPeriod);
        const stepAge = t - stepIdx * eighthPeriod;
        const arpFreq = arpNotes[stepIdx % arpNotes.length];
        const arpEnv = Math.exp(-stepAge * 7.2);
        const pan = 0.5 + 0.38 * Math.sin(stepIdx * 0.9);
        const arp = (Math.sin(2 * Math.PI * arpFreq * t) + 0.35 * Math.sin(2 * Math.PI * arpFreq * 2 * t))
            * arpEnv
            * 0.14;

        const left = Math.max(-0.98, Math.min(0.98, (kick + padL + arp * (1 - pan * 0.5)) * masterEnv));
        const right = Math.max(-0.98, Math.min(0.98, (kick + padR + arp * (0.5 + pan * 0.5)) * masterEnv));

        view.setInt16(ptr, Math.round(left * 32767), true);
        view.setInt16(ptr + 2, Math.round(right * 32767), true);
        ptr += 4;
    }

    return new Blob([buffer], { type: 'audio/wav' });
}

async function generateVibrantCoverPng(): Promise<Blob> {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d')!;

    // 绘制高饱和度青蓝 × 琥珀流光 × 霓虹洋红星云封面，确保 OKLab k-means 提取出惊艳的 5 色空间主题！
    const bg = ctx.createLinearGradient(0, 0, 512, 512);
    bg.addColorStop(0, '#071330');
    bg.addColorStop(0.48, '#1e1b4b');
    bg.addColorStop(1, '#090d1f');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 512, 512);

    const orb1 = ctx.createRadialGradient(155, 165, 12, 155, 165, 210);
    orb1.addColorStop(0, '#22d3ee');
    orb1.addColorStop(0.55, 'rgba(56, 189, 248, 0.45)');
    orb1.addColorStop(1, 'rgba(56, 189, 248, 0)');
    ctx.fillStyle = orb1;
    ctx.fillRect(0, 0, 512, 512);

    const orb2 = ctx.createRadialGradient(365, 310, 18, 365, 310, 220);
    orb2.addColorStop(0, '#f472b6');
    orb2.addColorStop(0.5, 'rgba(217, 70, 239, 0.48)');
    orb2.addColorStop(1, 'rgba(217, 70, 239, 0)');
    ctx.fillStyle = orb2;
    ctx.fillRect(0, 0, 512, 512);

    const orb3 = ctx.createRadialGradient(260, 120, 10, 260, 120, 145);
    orb3.addColorStop(0, '#fbbf24');
    orb3.addColorStop(0.6, 'rgba(245, 158, 11, 0.35)');
    orb3.addColorStop(1, 'rgba(245, 158, 11, 0)');
    ctx.fillStyle = orb3;
    ctx.fillRect(0, 0, 512, 512);

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(256, 256, 148, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 44px "Inter", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('FOLIA SPATIAL', 256, 252);
    ctx.fillStyle = '#bae6fd';
    ctx.font = '500 22px "Inter", system-ui, sans-serif';
    ctx.fillText('PICO OS 6 · 3D DIORAMA', 256, 292);

    return await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => {
            if (blob) resolve(blob);
            else reject(new Error('Failed to encode cover PNG'));
        }, 'image/png');
    });
}

function buildSpatialDemoTtml(): string {
    const lines: Array<{
        start: number;
        end: number;
        chars: string[];
        translation: string;
        part: 'Verse' | 'Chorus';
    }> = [
        {
            start: 0.4,
            end: 5.2,
            chars: ['穿', '过', '双', '目', '微', '光', '的', '星', '海'],
            translation: 'Drifting across the stereo Micro-OLED starlight',
            part: 'Verse',
        },
        {
            start: 5.5,
            end: 10.6,
            chars: ['每', '一', '字', '在', '深', '空', '辉', '光', '盛', '开'],
            translation: 'Every word blooms with Cadenza halo & soul drift in deep space',
            part: 'Verse',
        },
        {
            start: 11.0,
            end: 16.2,
            chars: ['不', '必', '晃', '动', '镜', '头', '让', '走', '廊', '流', '来'],
            translation: 'Zero camera shake — the 3D Diorama corridor glides gently to you',
            part: 'Chorus',
        },
        {
            start: 16.6,
            end: 21.8,
            chars: ['封', '面', '流', '彩', '染', '亮', '三', '百', '六', '十', '度', '舞', '台'],
            translation: 'Cover OKLab mood palette paints the 360-degree sky sphere',
            part: 'Chorus',
        },
        {
            start: 22.2,
            end: 27.4,
            chars: ['眼', '波', '所', '至', '双', '指', '轻', '捏', '切', '换', '万', '象'],
            translation: 'Eye gaze & hand pinch to switch themes in Mixed Reality',
            part: 'Chorus',
        },
        {
            start: 27.8,
            end: 31.6,
            chars: ['辞', '曲', '新', '境', '置', '身', '音', '乐', '之', '中'],
            translation: 'Folia Spatial · Lyrics Reimagined for PICO Space Pro',
            part: 'Verse',
        },
    ];

    const fmt = (sec: number): string => {
        const m = Math.floor(sec / 60);
        const s = (sec % 60).toFixed(3).padStart(6, '0');
        return `${String(m).padStart(2, '0')}:${s}`;
    };

    const bodyParagraphs = lines.map((line, idx) => {
        const step = (line.end - line.start) / line.chars.length;
        const spans = line.chars.map((ch, cIdx) => {
            const b = line.start + cIdx * step;
            const e = line.start + (cIdx + 1) * step;
            return `<span begin="${fmt(b)}" end="${fmt(e)}">${ch}</span>`;
        }).join('');
        return `      <p begin="${fmt(line.start)}" end="${fmt(line.end)}" itunes:key="L${idx + 1}" itunes:song-part="${line.part}">${spans}<span ttm:role="x-translation" xml:lang="en">${line.translation}</span></p>`;
    }).join('\n');

    return `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml"
    xmlns:ttm="http://www.w3.org/ns/ttml#metadata"
    xmlns:itunes="http://music.apple.com/lyric-ttml-internal"
    itunes:timing="Word"
    xml:lang="zh-CN">
  <head>
    <metadata>
      <ttm:agent xml:id="v1" type="person"/>
    </metadata>
  </head>
  <body dur="00:32.000">
    <div begin="00:00.400" end="00:31.600">
${bodyParagraphs}
    </div>
  </body>
</tt>`;
}

export async function generateAndImportSpatialDemoSong(): Promise<LocalSong | null> {
    if (typeof navigator === 'undefined' || typeof navigator.storage?.getDirectory !== 'function') {
        throw new Error('当前非安全上下文无法访问 OPFS，请通过 http://localhost:5173 访问。');
    }

    const opfsRoot = await navigator.storage.getDirectory();
    const demoDir = await opfsRoot.getDirectoryHandle(SPATIAL_DEMO_FOLDER, { create: true });

    const [wavBlob, coverBlob] = await Promise.all([
        Promise.resolve(encodeStereoWav16Bit(32, 22050)),
        generateVibrantCoverPng(),
    ]);
    const ttmlContent = buildSpatialDemoTtml();

    await writeBlobToOpfsFile(demoDir, `${DEMO_TRACK_STEM}.wav`, wavBlob);
    await writeBlobToOpfsFile(demoDir, `${DEMO_TRACK_STEM}.ttml`, ttmlContent);
    await writeBlobToOpfsFile(demoDir, 'cover.png', coverBlob);

    const importedSongs = await importDirectoryHandle(demoDir);
    return importedSongs.find(s => s.fileName.includes(DEMO_TRACK_STEM)) ?? importedSongs[0] ?? null;
}
