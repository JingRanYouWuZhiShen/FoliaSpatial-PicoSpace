import { WeatherAtmosphere, WeatherPresetId } from './types';

export const WEATHER_PRESETS: Record<WeatherPresetId, WeatherAtmosphere> = {
  'cyber-night': {
    id: 'cyber-night',
    label: '赛博星夜',
    icon: '🌌',
    description: '晴朗深空 · 360° 轨道银河星尘随低频脉冲环绕',
    particleMode: 'orbit-galaxy',
    particleColor: '#7dd3fc',
    fogColor: '#050816',
    ambientSoundType: 'none',
  },
  'neon-rain': {
    id: 'neon-rain',
    label: '霓虹微雨',
    icon: '🌧️',
    description: '雨夜电台 · 空间立体细雨粒子 + 四周环绕白噪音雨声',
    particleMode: 'falling-rain',
    particleColor: '#38bdf8',
    fogColor: '#061224',
    ambientSoundType: 'rain',
  },
  'aurora-snow': {
    id: 'aurora-snow',
    label: '极光落雪',
    icon: '❄️',
    description: '静谧冬夜 · 极光紫青渐变天球 + 失重飘雪空间场',
    particleMode: 'drifting-snow',
    particleColor: '#e0f2fe',
    fogColor: '#090d24',
    ambientSoundType: 'wind',
  },
  'solar-breeze': {
    id: 'solar-breeze',
    label: '晴空流光',
    icon: '☀️',
    description: '暖阳微风 · 琥珀流光萤火粒子向上升腾',
    particleMode: 'rising-fireflies',
    particleColor: '#fcd34d',
    fogColor: '#171123',
    ambientSoundType: 'breeze',
  },
};

/**
 * Mineradio 同款 Open-Meteo 实时天气映射（免 API Key）
 * 根据 WMO Weather Code 自动匹配空间粒子与环境氛围；断网时优雅降级。
 */
export async function fetchLiveWeatherAtmosphere(
  latitude = 31.2304,
  longitude = 121.4737
): Promise<WeatherAtmosphere> {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current_weather=true`;
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Open-Meteo HTTP ${resp.status}`);
  }
  const data = await resp.json();
  const cw = data?.current_weather;
  const code: number = cw?.weathercode ?? 0;
  const temp: number | undefined = cw?.temperature;
  const isDay: boolean = cw?.is_day === 1;

  let presetId: WeatherPresetId = 'cyber-night';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 99)) {
    presetId = 'neon-rain';
  } else if (code >= 71 && code <= 77) {
    presetId = 'aurora-snow';
  } else if (isDay) {
    presetId = 'solar-breeze';
  } else {
    presetId = 'cyber-night';
  }

  return {
    ...WEATHER_PRESETS[presetId],
    temperatureC: temp,
    description: `实时气象同步 (${temp ?? '--'}°C, WMO#${code}) · ${WEATHER_PRESETS[presetId].description}`,
  };
}
