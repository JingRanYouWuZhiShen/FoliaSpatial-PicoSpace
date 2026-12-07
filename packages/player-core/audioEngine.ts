import { AudioTelemetry, SpatialAudioMode, TrackItem } from './types';

type TelemetryListener = (telemetry: AudioTelemetry) => void;

const SYNTH_SCALES: Record<NonNullable<TrackItem['synthPreset']>, number[]> = {
  'nebula-pulse': [220, 261.63, 329.63, 392.0, 440, 523.25],
  'rainy-neon': [196.0, 233.08, 293.66, 349.23, 392.0, 466.16],
  'solar-horizon': [261.63, 329.63, 392.0, 493.88, 523.25, 659.25],
  'polar-crystal': [246.94, 293.66, 369.99, 440.0, 493.88, 587.33],
  'deep-cosmos': [164.81, 196.0, 246.94, 293.66, 329.63, 392.0],
};

/**
 * 路线 A 核心音频引擎：
 * 1. 支持真实本地/网络音频流 (<audio> MediaElementSource) 与零文件内置赛博合成器双轨无缝切换；
 * 2. 实时输出 256 点 FFT 频谱并聚合 Bass / Mid / Treble 三段归一化能量；
 * 3. 内置 Web Audio HRTF 3D 空间声场 (PannerNode)，支持与头锁立体声实时切换及方位角调试；
 * 4. 内置天气电台环境白噪音发生器（雨声/微风空间环绕）。
 */
export class CyberSpatialAudioEngine {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private masterGain: GainNode | null = null;
  private hrtfPanner: PannerNode | null = null;
  private dryGain: GainNode | null = null;
  private spatialGain: GainNode | null = null;

  private audioEl: HTMLAudioElement | null = null;
  private mediaSource: MediaElementAudioSourceNode | null = null;

  private ambientNode: AudioBufferSourceNode | null = null;
  private ambientFilter: BiquadFilterNode | null = null;
  private ambientGain: GainNode | null = null;

  private currentTrack: TrackItem | null = null;
  private isPlaying = false;
  private synthStartTime = 0;
  private synthPausedAt = 0;
  private synthTimer: number | null = null;
  private stepCounter = 0;
  private rafId: number | null = null;

  private spatialMode: SpatialAudioMode = 'hrtf-stage';
  private sourceAzimuthDeg = 0;
  private weatherAmbientEnabled = false;
  private ambientMode: 'none' | 'rain' | 'wind' | 'breeze' = 'none';

  private freqData = new Uint8Array(128);
  private listeners = new Set<TelemetryListener>();

  public subscribe(listener: TelemetryListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => this.listeners.delete(listener);
  }

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.85;

      this.dryGain = this.ctx.createGain();
      this.spatialGain = this.ctx.createGain();

      this.hrtfPanner = this.ctx.createPanner();
      this.hrtfPanner.panningModel = 'HRTF';
      this.hrtfPanner.distanceModel = 'inverse';
      this.hrtfPanner.refDistance = 1.8;
      this.hrtfPanner.maxDistance = 20;
      this.hrtfPanner.rolloffFactor = 0.8;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.82;
      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);

      // 双路路由：masterGain -> dryGain (头锁直通) & masterGain -> hrtfPanner -> spatialGain (3D HRTF 舞台)
      this.masterGain.connect(this.dryGain);
      this.dryGain.connect(this.analyser);

      this.masterGain.connect(this.hrtfPanner);
      this.hrtfPanner.connect(this.spatialGain);
      this.spatialGain.connect(this.analyser);

      this.analyser.connect(this.ctx.destination);

      this.applySpatialRouting();
      this.updatePannerPosition();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private applySpatialRouting(): void {
    if (!this.dryGain || !this.spatialGain || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.spatialMode === 'hrtf-stage') {
      this.dryGain.gain.setTargetAtTime(0.0, now, 0.04);
      this.spatialGain.gain.setTargetAtTime(1.0, now, 0.04);
    } else {
      this.dryGain.gain.setTargetAtTime(1.0, now, 0.04);
      this.spatialGain.gain.setTargetAtTime(0.0, now, 0.04);
    }
  }

  private updatePannerPosition(): void {
    if (!this.hrtfPanner || !this.ctx) return;
    const rad = (this.sourceAzimuthDeg * Math.PI) / 180;
    const radius = 2.4; // 距听众 2.4m 的空间舞台弧面
    const x = Math.sin(rad) * radius;
    const z = -Math.cos(rad) * radius;
    const now = this.ctx.currentTime;
    this.hrtfPanner.positionX.setTargetAtTime(x, now, 0.03);
    this.hrtfPanner.positionY.setTargetAtTime(0.15, now, 0.03);
    this.hrtfPanner.positionZ.setTargetAtTime(z, now, 0.03);
  }

  public loadTrack(track: TrackItem, autoPlay = false): void {
    const wasPlaying = this.isPlaying;
    this.pause();
    this.currentTrack = track;
    this.synthPausedAt = 0;
    this.stepCounter = 0;

    if (track.audioUrl) {
      this.ensureContext();
      if (!this.audioEl) {
        this.audioEl = new Audio();
        this.audioEl.crossOrigin = 'anonymous';
        this.audioEl.addEventListener('ended', () => {
          this.isPlaying = false;
          this.emit();
        });
      }
      this.audioEl.src = track.audioUrl;
      this.audioEl.currentTime = 0;
      if (!this.mediaSource && this.ctx && this.masterGain) {
        this.mediaSource = this.ctx.createMediaElementSource(this.audioEl);
        this.mediaSource.connect(this.masterGain);
      }
    } else if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.removeAttribute('src');
    }

    this.emit();
    if (autoPlay || wasPlaying) {
      void this.play();
    }
  }

  public async play(): Promise<void> {
    if (!this.currentTrack) return;
    const ctx = this.ensureContext();
    await ctx.resume();

    if (this.currentTrack.audioUrl && this.audioEl) {
      await this.audioEl.play();
    } else {
      this.synthStartTime = ctx.currentTime - this.synthPausedAt;
      this.startProceduralSynth();
    }

    this.isPlaying = true;
    this.syncAmbientNoise();
    this.startTelemetryLoop();
    this.emit();
  }

  public pause(): void {
    if (!this.isPlaying) return;
    this.isPlaying = false;

    if (this.currentTrack?.audioUrl && this.audioEl) {
      this.audioEl.pause();
    } else if (this.ctx) {
      this.synthPausedAt = this.getCurrentTime();
      this.stopProceduralSynth();
    }

    this.stopTelemetryLoop();
    this.emit();
  }

  public togglePlay(): void {
    if (this.isPlaying) {
      this.pause();
    } else {
      void this.play();
    }
  }

  public seek(timeSec: number): void {
    if (!this.currentTrack) return;
    const clamped = Math.max(0, Math.min(this.getDuration(), timeSec));
    if (this.currentTrack.audioUrl && this.audioEl) {
      this.audioEl.currentTime = clamped;
    } else if (this.ctx) {
      this.synthPausedAt = clamped;
      this.synthStartTime = this.ctx.currentTime - clamped;
    }
    this.emit();
  }

  public setSpatialMode(mode: SpatialAudioMode): void {
    this.spatialMode = mode;
    this.applySpatialRouting();
    this.emit();
  }

  public setSourceAzimuth(deg: number): void {
    this.sourceAzimuthDeg = Math.max(-120, Math.min(120, deg));
    this.updatePannerPosition();
    this.emit();
  }

  public setWeatherAmbient(enabled: boolean, mode: 'none' | 'rain' | 'wind' | 'breeze'): void {
    this.weatherAmbientEnabled = enabled;
    this.ambientMode = mode;
    if (enabled) {
      this.ensureContext();
    }
    this.syncAmbientNoise();
    this.emit();
  }

  private syncAmbientNoise(): void {
    if (!this.ctx) return;
    if (!this.weatherAmbientEnabled || this.ambientMode === 'none') {
      if (this.ambientGain) {
        this.ambientGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.15);
      }
      return;
    }

    if (!this.ambientNode) {
      // 生成 3 秒无缝循环粉红噪声模拟空间细雨/微风
      const bufferSize = this.ctx.sampleRate * 3;
      const noiseBuffer = this.ctx.createBuffer(2, bufferSize, this.ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const out = noiseBuffer.getChannelData(ch);
        let b0 = 0, b1 = 0, b2 = 0;
        for (let i = 0; i < bufferSize; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.99765 * b0 + white * 0.099046;
          b1 = 0.96300 * b1 + white * 0.2965164;
          b2 = 0.57000 * b2 + white * 1.0526913;
          out[i] = (b0 + b1 + b2 + white * 0.1848) * 0.05;
        }
      }
      this.ambientNode = this.ctx.createBufferSource();
      this.ambientNode.buffer = noiseBuffer;
      this.ambientNode.loop = true;

      this.ambientFilter = this.ctx.createBiquadFilter();
      this.ambientGain = this.ctx.createGain();
      this.ambientGain.gain.value = 0;

      this.ambientNode.connect(this.ambientFilter);
      this.ambientFilter.connect(this.ambientGain);
      this.ambientGain.connect(this.ctx.destination);
      this.ambientNode.start();
    }

    if (this.ambientFilter && this.ambientGain) {
      const now = this.ctx.currentTime;
      if (this.ambientMode === 'rain') {
        this.ambientFilter.type = 'bandpass';
        this.ambientFilter.frequency.setTargetAtTime(1100, now, 0.1);
        this.ambientFilter.Q.value = 0.7;
        this.ambientGain.gain.setTargetAtTime(0.32, now, 0.2);
      } else if (this.ambientMode === 'wind') {
        this.ambientFilter.type = 'lowpass';
        this.ambientFilter.frequency.setTargetAtTime(420, now, 0.1);
        this.ambientGain.gain.setTargetAtTime(0.28, now, 0.2);
      } else {
        this.ambientFilter.type = 'bandpass';
        this.ambientFilter.frequency.setTargetAtTime(680, now, 0.1);
        this.ambientGain.gain.setTargetAtTime(0.22, now, 0.2);
      }
    }
  }

  private startProceduralSynth(): void {
    this.stopProceduralSynth();
    if (!this.ctx || !this.masterGain || !this.currentTrack) return;

    const bpm = this.currentTrack.bpm || 108;
    const stepMs = (60 / bpm / 2) * 1000; // 八分音符步进
    const scale = SYNTH_SCALES[this.currentTrack.synthPreset || 'nebula-pulse'];

    const triggerStep = () => {
      if (!this.ctx || !this.masterGain || !this.isPlaying) return;
      const now = this.ctx.currentTime;
      const step = this.stepCounter++;

      // 1. 每两拍一次深沉电子底鼓 (驱动低频 FFT 粒子呼吸!)
      if (step % 2 === 0) {
        const kickOsc = this.ctx.createOscillator();
        const kickGain = this.ctx.createGain();
        kickOsc.type = 'sine';
        kickOsc.frequency.setValueAtTime(135, now);
        kickOsc.frequency.exponentialRampToValueAtTime(42, now + 0.16);
        kickGain.gain.setValueAtTime(0.55, now);
        kickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
        kickOsc.connect(kickGain);
        kickGain.connect(this.masterGain);
        kickOsc.start(now);
        kickOsc.stop(now + 0.25);
      }

      // 2. 赛博琶音与空间温暖合成器主音 (驱动中高频歌词律动)
      const noteFreq = scale[(step * 2 + Math.floor(step / 4)) % scale.length];
      const leadOsc = this.ctx.createOscillator();
      const leadFilter = this.ctx.createBiquadFilter();
      const leadGain = this.ctx.createGain();

      leadOsc.type = step % 4 === 0 ? 'triangle' : 'sine';
      leadOsc.frequency.setValueAtTime(noteFreq, now);

      leadFilter.type = 'lowpass';
      leadFilter.frequency.setValueAtTime(1800 + (step % 8) * 220, now);

      leadGain.gain.setValueAtTime(0.001, now);
      leadGain.gain.linearRampToValueAtTime(0.18, now + 0.03);
      leadGain.gain.exponentialRampToValueAtTime(0.001, now + 0.36);

      leadOsc.connect(leadFilter);
      leadFilter.connect(leadGain);
      leadGain.connect(this.masterGain);
      leadOsc.start(now);
      leadOsc.stop(now + 0.38);
    };

    triggerStep();
    this.synthTimer = window.setInterval(triggerStep, stepMs);
  }

  private stopProceduralSynth(): void {
    if (this.synthTimer !== null) {
      clearInterval(this.synthTimer);
      this.synthTimer = null;
    }
  }

  private getCurrentTime(): number {
    if (!this.currentTrack) return 0;
    if (this.currentTrack.audioUrl && this.audioEl) {
      return this.audioEl.currentTime || 0;
    }
    if (!this.ctx) return this.synthPausedAt;
    if (!this.isPlaying) return this.synthPausedAt;
    const elapsed = this.ctx.currentTime - this.synthStartTime;
    const dur = this.getDuration();
    if (elapsed >= dur) {
      // 内置演示曲自动无缝循环
      this.synthStartTime = this.ctx.currentTime;
      return 0;
    }
    return elapsed;
  }

  private getDuration(): number {
    if (this.currentTrack?.audioUrl && this.audioEl && Number.isFinite(this.audioEl.duration) && this.audioEl.duration > 0) {
      return this.audioEl.duration;
    }
    return this.currentTrack?.duration || 45;
  }

  private computeBandEnergies(): { bass: number; mid: number; treble: number } {
    if (!this.analyser || !this.isPlaying) {
      return { bass: 0, mid: 0, treble: 0 };
    }
    this.analyser.getByteFrequencyData(this.freqData);
    const avgRange = (start: number, end: number) => {
      let sum = 0;
      const count = Math.max(1, end - start);
      for (let i = start; i < end && i < this.freqData.length; i++) {
        sum += this.freqData[i];
      }
      return sum / count / 255;
    };
    return {
      bass: avgRange(0, 6),
      mid: avgRange(6, 36),
      treble: avgRange(36, 96),
    };
  }

  private getSnapshot(): AudioTelemetry {
    const bands = this.computeBandEnergies();
    return {
      isPlaying: this.isPlaying,
      currentTime: this.getCurrentTime(),
      duration: this.getDuration(),
      bassEnergy: bands.bass,
      midEnergy: bands.mid,
      trebleEnergy: bands.treble,
      spatialMode: this.spatialMode,
      sourceAzimuthDeg: this.sourceAzimuthDeg,
      weatherAmbientEnabled: this.weatherAmbientEnabled,
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snap));
  }

  private startTelemetryLoop(): void {
    this.stopTelemetryLoop();
    const tick = () => {
      this.emit();
      if (this.isPlaying) {
        this.rafId = requestAnimationFrame(tick);
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopTelemetryLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }
}

export const sharedAudioEngine = new CyberSpatialAudioEngine();
