import { LyricLine, LyricWord } from './types';

const LINE_TIME_REGEX = /\[(\d{2}):(\d{2})(?:\.(\d{2,3}))?\]/g;
const WORD_TIME_REGEX = /<(\d{2}):(\d{2})(?:\.(\d{2,3}))?>([^<]+)/g;

function toSeconds(min: string, sec: string, frac?: string): number {
  const m = parseInt(min, 10);
  const s = parseInt(sec, 10);
  const ms = frac ? parseInt(frac.padEnd(3, '0').slice(0, 3), 10) : 0;
  return m * 60 + s + ms / 1000;
}

/**
 * 解析标准 LRC 与逐字增强 LRC (<mm:ss.xx>字)，当只有行时间戳时自动按字符均匀插值生成逐字卡拉 OK 时间轴
 */
export function parseLyrics(lrcContent: string, totalDuration = 180): LyricLine[] {
  const rawLines = lrcContent
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const parsed: Array<{ time: number; rawBody: string }> = [];

  for (const line of rawLines) {
    LINE_TIME_REGEX.lastIndex = 0;
    const matches = [...line.matchAll(LINE_TIME_REGEX)];
    if (matches.length === 0) continue;

    const rawBody = line.replace(LINE_TIME_REGEX, '').trim();
    if (!rawBody) continue;

    for (const m of matches) {
      parsed.push({
        time: toSeconds(m[1], m[2], m[3]),
        rawBody,
      });
    }
  }

  parsed.sort((a, b) => a.time - b.time);

  return parsed.map((item, idx) => {
    const nextTime = idx < parsed.length - 1 ? parsed[idx + 1].time : Math.max(totalDuration, item.time + 5);
    const lineDuration = Math.max(0.8, nextTime - item.time);

    // 支持用 " // " 分隔主歌词与副语种翻译 (Folia 双语排版风格)
    const [mainPart, subText] = item.rawBody.split(/\s+\/\/\s+/);

    WORD_TIME_REGEX.lastIndex = 0;
    const wordMatches = [...mainPart.matchAll(WORD_TIME_REGEX)];
    let words: LyricWord[] = [];
    let cleanText = mainPart;

    if (wordMatches.length > 0) {
      cleanText = wordMatches.map((wm) => wm[4]).join('');
      words = wordMatches.map((wm, wIdx) => {
        const start = toSeconds(wm[1], wm[2], wm[3]);
        const end =
          wIdx < wordMatches.length - 1
            ? toSeconds(wordMatches[wIdx + 1][1], wordMatches[wIdx + 1][2], wordMatches[wIdx + 1][3])
            : nextTime;
        return { text: wm[4], startTime: start, endTime: Math.max(start + 0.1, end) };
      });
    } else {
      const tokens = mainPart.includes(' ') ? mainPart.split(/(\s+)/).filter(Boolean) : [...mainPart];
      const step = (lineDuration * 0.88) / Math.max(1, tokens.length);
      words = tokens.map((tok, tIdx) => ({
        text: tok,
        startTime: item.time + tIdx * step,
        endTime: item.time + (tIdx + 1) * step,
      }));
    }

    return {
      index: idx,
      time: item.time,
      endTime: nextTime,
      text: cleanText,
      subText,
      words,
    };
  });
}

/**
 * 计算当前时刻活跃歌词行索引及行内逐字进度 (0.0 ~ 1.0)
 */
export function getActiveLyricState(lines: LyricLine[], currentTime: number): {
  activeIndex: number;
  lineProgress: number;
} {
  if (lines.length === 0) return { activeIndex: -1, lineProgress: 0 };

  let activeIndex = 0;
  for (let i = 0; i < lines.length; i++) {
    if (currentTime >= lines[i].time) {
      activeIndex = i;
    } else {
      break;
    }
  }

  const line = lines[activeIndex];
  const span = Math.max(0.2, line.endTime - line.time);
  const lineProgress = Math.min(1, Math.max(0, (currentTime - line.time) / span));
  return { activeIndex, lineProgress };
}
