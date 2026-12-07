import { TrackItem } from './types';

/**
 * 内置 5 张空间演示专辑（开箱即可在 180° 弧形 3D 唱片架与 3D 歌词舞台测试，无需外部版权音频文件）
 * 同时支持用户随时从头显或本地磁盘导入真实 MP3 / FLAC / WAV + LRC。
 */
export const DEMO_TRACK_CATALOG: TrackItem[] = [
  {
    id: 'swan-horizon',
    title: 'Swan Horizon (天鹅座视界)',
    artist: 'PICO Spatial Ensemble',
    album: 'OS 6 Odyssey',
    bpm: 108,
    duration: 48,
    synthPreset: 'nebula-pulse',
    palette: {
      primary: '#38bdf8',
      accent: '#a855f7',
      glow: '#22d3ee',
      backgroundDeep: '#050816',
    },
    lrcContent: `
[00:00.00]✦ Swan Horizon · 空间声场校准中 ✦ // Gaze & Pinch Ready
[00:04.20]穿过双目八千像素的微光星海 // Drifting across the Micro-OLED starlight
[00:09.50]每一行歌词在两米八的深空悬浮盛开 // Lyrics blooming in deep spatial parallax
[00:15.00]伸出指尖 轻捏一段流动的银河节拍 // Reach out and pinch a flowing galaxy beat
[00:21.20]不必移动镜头 让星环与唱片为你旋来 // Zero camera shake, the shelf orbits around you
[00:27.50]转过头 听主唱依然伫立在正前舞台 // Turn your head, HRTF anchors the stage ahead
[00:34.00]虚实交融的房间 今夜只为音乐敞开 // Mixed reality room opens tonight for pure sound
[00:41.00]✦ CyberMusicPlayer · Route A Prototype ✦ // WebSpatial × WebXR
`,
  },
  {
    id: 'neon-rain-fm',
    title: 'Midnight Rain FM (午夜霓虹雨电台)',
    artist: 'MineRadio Tribute',
    album: 'Weather Frequencies Vol.1',
    bpm: 92,
    duration: 44,
    synthPreset: 'rainy-neon',
    palette: {
      primary: '#60a5fa',
      accent: '#f472b6',
      glow: '#818cf8',
      backgroundDeep: '#061024',
    },
    lrcContent: `
[00:00.00]🌧️ 正在接入午夜天气电台 98.6 MHz // Open-Meteo Spatial Weather Radio
[00:05.00]窗外雨滴落在真实与虚拟交界的桌面 // Raindrops falling across your passthrough desk
[00:11.00]弧形歌单架亮起温暖的霓虹色光线 // Curved 3D vinyl shelf glows in warm neon
[00:17.50]低频像潮汐 推开三百六十度星尘涟漪 // Bass waves ripple through 360-degree particles
[00:24.00]把喧嚣留在屏幕之外 把呼吸交给夜晚 // Leave the flat screen behind, breathe in space
[00:31.50]每一帧九十赫兹的丝滑 都与心跳同频 // Silky 90Hz motion locked to your heartbeat
[00:38.50]🌧️ 晚安 空间旅人 // Goodnight, Spatial Traveler
`,
  },
  {
    id: 'folia-diorama',
    title: 'Diorama of Light (流光立体书)',
    artist: 'Folia Labs',
    album: 'Luminous Typography',
    bpm: 120,
    duration: 46,
    synthPreset: 'solar-horizon',
    palette: {
      primary: '#f59e0b',
      accent: '#ec4899',
      glow: '#fbbf24',
      backgroundDeep: '#160c1f',
    },
    lrcContent: `
[00:00.00]✨ Folia Diorama · 3D 景深排版引擎已激活 // MSDF Vector Typography
[00:04.50]文字不再被囚禁在扁平的矩形玻璃框 // Words are freed from flat rectangular frames
[00:10.00]唱到的瞬间 带着弹簧的呼吸跃向眼眸 // Leaping forward with spring physics on every beat
[00:16.20]未唱的诗句 在远方星雾里静静等候 // Future verses wait softly in distant nebula mist
[00:22.80]封面提取的琥珀流光 染亮整片天球 // Album palette paints the entire sky sphere
[00:29.50]注视你喜爱的黑胶 双指轻捏即刻奏响 // Gaze at a vinyl card, pinch to play right away
[00:37.00]✨ 让音乐不仅能听见 更能置身其中 // Step inside your music
`,
  },
  {
    id: 'aurora-chamber',
    title: 'Polar Glass Chamber (极光琉璃室)',
    artist: 'Nordic Spatial',
    album: 'Cloud Crystal UI',
    bpm: 84,
    duration: 45,
    synthPreset: 'polar-crystal',
    palette: {
      primary: '#2dd4bf',
      accent: '#38bdf8',
      glow: '#5eead4',
      backgroundDeep: '#04171c',
    },
    lrcContent: `
[00:00.00]❄️ 极光琉璃态 · Cloud Crystal Material // PICO OS 6 Spatial Design
[00:05.50]半透明毛玻璃面板 悬浮在触手可及的前方 // Frosted spatial glass floating within arm's reach
[00:12.00]极光雪花在四周失重飘落 悄无声息 // Weightless aurora snowflakes drifting all around
[00:19.00]切换至透视模式 让极光洒满你的书房 // Switch to MR mode and fill your room with aurora
[00:26.50]纯净高频泛音 在空间混响中晶莹回荡 // Crystalline overtones echoing in spatial reverb
[00:35.00]❄️ 静享此刻无界空间 // Boundless serenity
`,
  },
  {
    id: 'cyber-overdrive',
    title: 'Luna Co-Processor (月球协奏曲)',
    artist: 'Project Swan',
    album: 'Dual-Chip Architecture',
    bpm: 128,
    duration: 44,
    synthPreset: 'deep-cosmos',
    palette: {
      primary: '#c084fc',
      accent: '#22d3ee',
      glow: '#e879f9',
      backgroundDeep: '#0d061d',
    },
    lrcContent: `
[00:00.00]⚡ 128 BPM · 全频段 FFT 粒子推进测试 // High-Energy Bass Reactivity Test
[00:04.00]脉冲低音点燃星环 每一颗粒子都在跳跃 // Sub-bass ignites the ring, every particle dances
[00:09.50]眼动锁定焦点 边缘算力留给核心视界 // Eye-tracked foveation keeps 90Hz rock solid
[00:15.50]从路线 A 的敏捷原型 迈向原生空间未来 // From Route A WebXR to Route B Native Spatial
[00:22.00]随时打下版本快照 每一步探索皆可回溯 // Git snapshot ready, fearless experimentation
[00:29.50]戴上头显 全景三维音乐剧场即刻启幕 // Put on the visor, the 3D music theatre begins
[00:36.50]⚡ CyberMusicPlayer Ready for PICO Emulator // Test Complete
`,
  },
];
