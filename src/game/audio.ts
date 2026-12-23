import type { WeaponId } from './constants';
import type { EnemyKind } from './enemies';

/**
 * All sound is synthesized with WebAudio — no audio files to download.
 * Gunfire, impacts and UI ticks are short procedural bursts; the music bed is
 * a slow-motion synth pad, sub pulse and a sparse arpeggio.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfxBus!: GainNode;
  private musicBus!: GainNode;
  private noiseBuffer!: AudioBuffer;
  private delaySend: DelayNode | null = null;
  private musicTimer: number | null = null;
  private nextStepTime = 0;
  private step = 0;
  private musicStarted = false;
  private masterVolume = 0.7;
  private musicVolume = 0.5;
  private sfxVolume = 0.9;
  private muted = false;

  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const Ctor: typeof AudioContext | undefined =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    try {
      this.ctx = new Ctor();
    } catch {
      this.ctx = null;
      return;
    }
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.masterVolume;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -16;
    compressor.knee.value = 22;
    compressor.ratio.value = 5;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.18;
    this.master.connect(compressor);
    compressor.connect(ctx.destination);

    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = this.sfxVolume;
    this.sfxBus.connect(this.master);

    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = this.musicVolume;
    this.musicBus.connect(this.master);

    // One second of white noise, reused by every noise-based effect.
    const len = Math.floor(ctx.sampleRate * 1.2);
    this.noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  }

  setVolume(volume01: number): void {
    this.masterVolume = Math.max(0, Math.min(1, volume01));
    if (this.ctx && !this.muted) {
      this.master.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.03);
    }
  }

  setMusicVolume(volume01: number): void {
    this.musicVolume = Math.max(0, Math.min(1, volume01));
    if (this.ctx) this.musicBus.gain.setTargetAtTime(this.musicVolume, this.ctx.currentTime, 0.03);
  }

  setSfxVolume(volume01: number): void {
    this.sfxVolume = Math.max(0, Math.min(1, volume01));
    if (this.ctx) this.sfxBus.gain.setTargetAtTime(this.sfxVolume, this.ctx.currentTime, 0.03);
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : this.masterVolume, this.ctx.currentTime, 0.03);
    return this.muted;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  // ------------------------------------------------------------------ helpers

  private now(): number {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  private noise(duration: number, gain: number, filterType: BiquadFilterType, freq: number, q: number, when = 0, attack = 0.002): AudioBufferSourceNode | null {
    const ctx = this.ctx;
    if (!ctx) return null;
    const t = ctx.currentTime + when;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.sfxBus);
    src.start(t, Math.random() * 0.5);
    src.stop(t + duration + 0.03);
    return src;
  }

  private tone(
    type: OscillatorType,
    freqStart: number,
    freqEnd: number,
    duration: number,
    gain: number,
    when = 0,
    attack = 0.003,
    destination?: AudioNode,
  ): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + when;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freqStart), t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t + duration);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    osc.connect(g);
    g.connect(destination ?? this.sfxBus);
    osc.start(t);
    osc.stop(t + duration + 0.04);
  }

  // ------------------------------------------------------------------ weapons

  shoot(kind: WeaponId = 'pulse'): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;

    if (kind === 'breacher') {
      this.noise(0.22, 0.7, 'lowpass', 900, 0.5);
      this.noise(0.07, 0.5, 'bandpass', 1700, 0.7);
      this.tone('sine', 130, 34, 0.28, 0.75);
      this.tone('sawtooth', 76, 30, 0.16, 0.2);
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 4200;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.3, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.03);
      src.connect(hp);
      hp.connect(g);
      g.connect(this.sfxBus);
      src.start(t, Math.random() * 0.3);
      src.stop(t + 0.05);
      return;
    }

    if (kind === 'rail') {
      this.noise(0.16, 0.32, 'highpass', 3800, 0.6);
      this.noise(0.4, 0.16, 'bandpass', 1400, 1.4, 0.01, 0.01);
      this.tone('sawtooth', 2100, 240, 0.24, 0.2);
      this.tone('sine', 96, 34, 0.3, 0.6);
      this.tone('triangle', 620, 1600, 0.12, 0.1, 0.01);
      return;
    }

    // Body: filtered noise burst
    this.noise(0.11, 0.52, 'bandpass', 1250, 0.7);
    this.noise(0.045, 0.4, 'highpass', 3400, 0.5);
    this.noise(0.32, 0.12, 'lowpass', 380, 0.4, 0.01, 0.005);

    // Thump
    this.tone('sine', 150, 44, 0.15, 0.55);
    this.tone('square', 82, 42, 0.07, 0.12);

    // Sharp mechanical click layered on top
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 5200;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.22, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.022);
    src.connect(hp);
    hp.connect(g);
    g.connect(this.sfxBus);
    src.start(t, Math.random() * 0.3);
    src.stop(t + 0.04);
  }

  emptyClick(): void {
    this.tone('square', 1400, 800, 0.035, 0.09);
    this.noise(0.025, 0.12, 'highpass', 4000, 0.5);
  }

  reload(part: string): void {
    if (!this.ctx) return;
    if (part === 'eject') {
      this.noise(0.06, 0.24, 'bandpass', 1900, 1.2);
      this.tone('triangle', 420, 260, 0.09, 0.14, 0.02);
    } else if (part === 'insert') {
      this.noise(0.05, 0.3, 'bandpass', 1100, 1.5);
      this.tone('square', 240, 180, 0.07, 0.12, 0.03);
    } else if (part === 'charge') {
      this.noise(0.05, 0.28, 'highpass', 2800, 0.7);
      this.noise(0.07, 0.2, 'bandpass', 1500, 1.2, 0.07);
    } else if (part === 'done') {
      this.tone('sine', 880, 1320, 0.08, 0.1, 0, 0.01);
    }
  }

  // ------------------------------------------------------------------ combat

  hit(crit: boolean): void {
    if (!this.ctx) return;
    if (crit) {
      this.tone('sine', 1750, 2350, 0.07, 0.2);
      this.tone('triangle', 2600, 3000, 0.05, 0.1, 0.025);
      this.noise(0.04, 0.14, 'highpass', 5200, 0.5);
    } else {
      this.noise(0.045, 0.22, 'bandpass', 2600, 2.2);
      this.tone('square', 720, 560, 0.035, 0.06);
    }
  }

  kill(big: boolean): void {
    if (!this.ctx) return;
    if (big) {
      this.tone('sawtooth', 62, 30, 1.25, 0.3, 0, 0.1);
      this.tone('sine', 92, 26, 1.15, 0.85, 0, 0.02);
      this.tone('sawtooth', 190, 38, 0.85, 0.22, 0.04, 0.02);
      this.noise(1.25, 0.72, 'lowpass', 460, 0.4, 0, 0.006);
      this.noise(0.55, 0.42, 'bandpass', 720, 0.6);
      this.noise(0.5, 0.22, 'highpass', 2400, 0.5, 0.05);
    } else {
      this.noise(0.42, 0.46, 'lowpass', 780, 0.6);
      this.noise(0.2, 0.28, 'bandpass', 1150, 1.1, 0.01);
      this.noise(0.3, 0.14, 'lowpass', 260, 0.5, 0.03, 0.01);
      this.tone('sine', 96, 30, 0.38, 0.55);
      this.tone('sawtooth', 140, 40, 0.26, 0.12, 0.02);
    }
  }

  enemyShoot(): void {
    if (!this.ctx) return;
    this.tone('sine', 520, 180, 0.16, 0.2, 0, 0.005);
    this.tone('triangle', 380, 140, 0.12, 0.1, 0.015, 0.005);
    this.noise(0.13, 0.14, 'bandpass', 900, 1.8, 0, 0.004);
    this.noise(0.22, 0.06, 'lowpass', 420, 0.7, 0.02, 0.01);
  }

  clicks(): void {
    if (!this.ctx) return;
    // Echolocation: 3-5 filtered-noise ticks with tightening intervals.
    const count = 3 + Math.floor(Math.random() * 3);
    let when = 0;
    let gap = 0.16 + Math.random() * 0.05;
    for (let i = 0; i < count; i++) {
      const at = when + Math.random() * 0.012;
      this.noise(0.03, 0.26 - i * 0.02, 'bandpass', 2000 + Math.random() * 1500, 2.6, at, 0.001);
      this.noise(0.016, 0.12, 'highpass', 4300 + Math.random() * 800, 0.7, at, 0.001);
      when += gap;
      gap *= 0.68;
    }
  }

  echoPing(): void {
    if (!this.ctx) return;
    // Soft sonar ping paired with the echolocation ring.
    this.tone('sine', 1180, 860, 0.34, 0.12, 0, 0.01);
    this.tone('sine', 2360, 1720, 0.22, 0.04, 0, 0.01);
    this.noise(0.18, 0.03, 'bandpass', 1300, 4, 0.005, 0.02);
  }

  zap(): void {
    if (!this.ctx) return;
    this.noise(0.13, 0.34, 'lowpass', 780, 0.9);
    this.noise(0.1, 0.22, 'bandpass', 1400, 1.6, 0.01);
    this.tone('sine', 130, 50, 0.13, 0.34, 0, 0.004);
    this.tone('sawtooth', 88, 42, 0.09, 0.1);
  }

  screech(): void {
    if (!this.ctx) return;
    // Runner charge/grab scream: zap/waveStart building blocks with pitch jitter.
    const p = 0.8 + Math.random() * 0.45;
    this.noise(0.28, 0.3, 'lowpass', 900 * p, 0.9);
    this.noise(0.22, 0.24, 'bandpass', 1600 * p, 1.7, 0.01);
    this.tone('sawtooth', 420 * p, 150 * p, 0.32, 0.22, 0, 0.008);
    this.tone('sawtooth', 640 * p, 270 * p, 0.2, 0.1, 0.03, 0.012);
    this.tone('triangle', 280 * p, 760 * p, 0.18, 0.12, 0.02, 0.01);
    this.tone('sine', 110 * p, 46 * p, 0.3, 0.24, 0, 0.006);
  }

  hurt(): void {
    if (!this.ctx) return;
    this.noise(0.22, 0.32, 'lowpass', 520, 0.8);
    this.tone('sine', 130, 58, 0.24, 0.38);
    this.tone('sawtooth', 180, 80, 0.16, 0.12);
  }

  pickup(power = false): void {
    if (!this.ctx) return;
    if (power) {
      this.tone('triangle', 440, 660, 0.1, 0.16);
      this.tone('triangle', 660, 990, 0.1, 0.16, 0.06);
      this.tone('sine', 990, 1480, 0.18, 0.16, 0.12);
      this.noise(0.25, 0.08, 'highpass', 3200, 1.2, 0.02, 0.08);
      return;
    }
    this.tone('sine', 660, 990, 0.09, 0.16);
    this.tone('sine', 990, 1480, 0.12, 0.14, 0.07);
  }

  dash(): void {
    if (!this.ctx) return;
    this.noise(0.2, 0.26, 'bandpass', 1100, 1.1, 0, 0.01);
    this.noise(0.12, 0.14, 'highpass', 2800, 0.8);
    this.tone('sine', 320, 920, 0.16, 0.12);
  }

  jump(): void {
    this.noise(0.12, 0.07, 'bandpass', 600, 0.8);
    this.tone('sine', 180, 260, 0.1, 0.05);
  }

  land(): void {
    this.noise(0.16, 0.2, 'lowpass', 260, 0.7);
    this.tone('sine', 90, 46, 0.16, 0.2);
  }

  footstep(sprint: boolean): void {
    if (!this.ctx) return;
    this.noise(0.055, sprint ? 0.085 : 0.055, 'lowpass', 340 + Math.random() * 100, 0.9);
    this.tone('sine', 74, 48, 0.055, 0.045);
  }

  /** Quiet per-kind gait shuffle for infected; brute stomps keep land() + host shake. */
  enemyStep(kind: EnemyKind): void {
    if (!this.ctx) return;
    switch (kind) {
      case 'shambler':
        // runner: quick, light bare-foot tick
        this.noise(0.04, 0.045, 'bandpass', 820 + Math.random() * 260, 1.3);
        this.tone('triangle', 150 + Math.random() * 30, 90, 0.05, 0.03);
        break;
      case 'spitter':
        // clicker: dry scuttling shuffle
        this.noise(0.055, 0.04, 'bandpass', 620 + Math.random() * 240, 1.8);
        this.noise(0.03, 0.02, 'highpass', 2400 + Math.random() * 600, 0.8, 0.012);
        break;
      case 'bloater':
        // bloater: heavy wet drag and thud
        this.noise(0.15, 0.075, 'lowpass', 150 + Math.random() * 40, 0.8);
        this.noise(0.11, 0.03, 'bandpass', 330 + Math.random() * 130, 1.6, 0.015);
        this.tone('sine', 68, 36, 0.14, 0.085);
        break;
      case 'crawler':
        // stalker: rapid soft claw scuttle
        this.noise(0.028, 0.035, 'bandpass', 1500 + Math.random() * 700, 2.4);
        this.noise(0.02, 0.018, 'lowpass', 300, 1.0, 0.006);
        break;
      case 'screamer':
        // shambler: soft dry scrape
        this.noise(0.085, 0.032, 'bandpass', 1150 + Math.random() * 450, 1.1);
        this.tone('triangle', 110, 78, 0.07, 0.018);
        break;
      case 'brute':
        this.land();
        break;
    }
  }

  spawnPortal(): void {
    if (!this.ctx) return;
    this.tone('sawtooth', 80, 40, 0.95, 0.22, 0, 0.09);
    this.tone('sine', 60, 32, 1.0, 0.24, 0.04, 0.12);
    this.tone('triangle', 160, 78, 0.6, 0.05, 0.12, 0.12);
    this.noise(0.95, 0.26, 'lowpass', 320, 0.8, 0, 0.2);
    this.noise(0.7, 0.12, 'bandpass', 620, 1.6, 0.05, 0.2);
  }

  uiClick(): void {
    this.tone('triangle', 900, 1350, 0.06, 0.08);
  }

  waveStart(): void {
    if (!this.ctx) return;
    // Dissonant low alarm with a rising scrape.
    this.tone('sawtooth', 55, 41.2, 1.3, 0.2, 0, 0.08);
    this.tone('sawtooth', 82.4, 87.3, 1.1, 0.1, 0.05, 0.12);
    this.tone('sine', 43.65, 32.7, 1.5, 0.32, 0, 0.05);
    this.noise(1.1, 0.1, 'bandpass', 1900, 1.2, 0.05, 0.18);
  }

  heartbeat(intensity = 1): void {
    if (!this.ctx) return;
    const k = Math.max(0.2, Math.min(1, intensity));
    this.tone('sine', 66, 34, 0.16, 0.26 * k, 0, 0.012);
    this.noise(0.11, 0.12 * k, 'lowpass', 95, 0.7, 0, 0.008);
    this.tone('sine', 58, 30, 0.2, 0.19 * k, 0.17, 0.015);
    this.noise(0.12, 0.08 * k, 'lowpass', 80, 0.7, 0.17, 0.008);
  }

  moan(big = false): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + 0.01;
    const dur = big ? 1.5 + Math.random() * 0.5 : 0.8 + Math.random() * 0.8;
    const base = big ? 46 + Math.random() * 16 : 66 + Math.random() * 34;
    let dest: AudioNode = this.sfxBus;
    if (typeof ctx.createStereoPanner === 'function') {
      const pan = ctx.createStereoPanner();
      pan.pan.value = Math.random() * 1.5 - 0.75;
      pan.connect(this.sfxBus);
      dest = pan;
    }
    const osc = ctx.createOscillator();
    osc.type = big ? 'sawtooth' : 'triangle';
    osc.frequency.setValueAtTime(base * 1.3, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(25, base * 0.72), t + dur);
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 4.2 + Math.random() * 3.2;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = base * 0.1;
    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);
    const formant = ctx.createBiquadFilter();
    formant.type = 'bandpass';
    formant.Q.value = 3.2;
    formant.frequency.setValueAtTime(300 + Math.random() * 150, t);
    formant.frequency.linearRampToValueAtTime(560 + Math.random() * 180, t + dur * 0.55);
    formant.frequency.linearRampToValueAtTime(260, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(big ? 0.085 : 0.038, t + 0.16);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(formant);
    formant.connect(g);
    g.connect(dest);
    osc.start(t);
    osc.stop(t + dur + 0.08);
    lfo.start(t);
    lfo.stop(t + dur + 0.08);
    const breath = ctx.createBufferSource();
    breath.buffer = this.noiseBuffer;
    breath.loop = true;
    const bf = ctx.createBiquadFilter();
    bf.type = 'bandpass';
    bf.frequency.value = 360 + Math.random() * 240;
    bf.Q.value = 1.4;
    const bg = ctx.createGain();
    bg.gain.setValueAtTime(0.0001, t);
    bg.gain.linearRampToValueAtTime(big ? 0.035 : 0.018, t + 0.22);
    bg.gain.exponentialRampToValueAtTime(0.0001, t + dur * 0.9);
    breath.connect(bf);
    bf.connect(bg);
    bg.connect(dest);
    breath.start(t, Math.random() * 0.5);
    breath.stop(t + dur + 0.08);
  }

  wheeze(): void {
    if (!this.ctx) return;
    // Slow pulsed filtered noise for bloater/shambler moans, with a low undertone.
    const dur = 1.6 + Math.random() * 0.9;
    const pulses = 3 + Math.floor(Math.random() * 3);
    const step = dur / pulses;
    for (let i = 0; i < pulses; i++) {
      const when = i * step + Math.random() * 0.04;
      const freq = 420 + Math.random() * 260;
      this.noise(step * 0.85, i === pulses - 1 ? 0.028 : 0.045, 'bandpass', freq, 2, when, 0.14);
      this.noise(step * 0.6, 0.016, 'lowpass', 180, 1.1, when + 0.05, 0.12);
    }
    this.tone('triangle', 62 + Math.random() * 16, 34 + Math.random() * 8, dur, 0.035, 0, 0.25);
  }

  whisper(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + 0.01;
    const dur = 1.1 + Math.random() * 1.4;
    let dest: AudioNode = this.sfxBus;
    if (typeof ctx.createStereoPanner === 'function') {
      const pan = ctx.createStereoPanner();
      pan.pan.value = Math.random() * 1.7 - 0.85;
      pan.connect(this.sfxBus);
      dest = pan;
    }
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 6.5;
    bp.frequency.setValueAtTime(850 + Math.random() * 500, t);
    bp.frequency.linearRampToValueAtTime(1900 + Math.random() * 800, t + dur * 0.45);
    bp.frequency.linearRampToValueAtTime(1050 + Math.random() * 300, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.05, t + dur * 0.35);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(bp);
    bp.connect(g);
    g.connect(dest);
    src.start(t, Math.random() * 0.6);
    src.stop(t + dur + 0.06);
  }

  waveClear(): void {
    if (!this.ctx) return;
    const notes = [293.66, 440, 587.33, 880];
    notes.forEach((f, i) => this.tone('triangle', f, f, 0.34, 0.11, i * 0.085, 0.015));
    this.tone('sine', 146.8, 146.8, 0.8, 0.12, 0, 0.06);
  }

  end(win: boolean): void {
    if (!this.ctx) return;
    if (win) {
      const notes = [220, 329.63, 440, 659.25, 880];
      notes.forEach((f, i) => this.tone('triangle', f, f, 0.9, 0.12, i * 0.13, 0.03));
      this.tone('sine', 110, 110, 1.8, 0.2, 0, 0.1);
    } else {
      this.tone('sawtooth', 220, 55, 1.4, 0.16, 0, 0.03);
      this.tone('sine', 110, 38, 1.6, 0.3, 0, 0.03);
      this.noise(1.0, 0.18, 'lowpass', 500, 0.5, 0.05);
    }
  }

  // ------------------------------------------------------------------ music

  startMusic(): void {
    if (!this.ctx || this.musicStarted) return;
    this.musicStarted = true;
    const ctx = this.ctx;

    // Long cold echo for distant bells and voices.
    const delay = ctx.createDelay(1.4);
    delay.delayTime.value = 0.46;
    const fb = ctx.createGain();
    fb.gain.value = 0.42;
    const wet = ctx.createGain();
    wet.gain.value = 0.3;
    delay.connect(fb);
    fb.connect(delay);
    delay.connect(wet);
    wet.connect(this.musicBus);
    this.delaySend = delay;

    // Dissonant low drone cluster (F1/F#1 beat, A1, D2, F2 tritone).
    const droneFilter = ctx.createBiquadFilter();
    droneFilter.type = 'lowpass';
    droneFilter.frequency.value = 190;
    droneFilter.Q.value = 2.0;
    const droneGain = ctx.createGain();
    droneGain.gain.value = 0.0001;
    droneGain.gain.linearRampToValueAtTime(0.19, ctx.currentTime + 6.0);
    droneFilter.connect(droneGain);
    droneGain.connect(this.musicBus);
    const droneNotes = [36.71, 38.89, 55.0, 73.42, 87.31];
    droneNotes.forEach((freq, i) => {
      for (const detune of [-9, 9]) {
        const osc = ctx.createOscillator();
        osc.type = i < 2 ? 'sawtooth' : 'triangle';
        osc.frequency.value = freq;
        osc.detune.value = detune;
        const g = ctx.createGain();
        g.gain.value = i < 2 ? 0.2 : 0.11;
        osc.connect(g);
        g.connect(droneFilter);
        osc.start();
      }
    });

    // Slow filter sweep for movement.
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.037;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 70;
    lfo.connect(lfoGain);
    lfoGain.connect(droneFilter.frequency);
    lfo.start();

    // Breathing wind bed.
    const wind = ctx.createBufferSource();
    wind.buffer = this.noiseBuffer;
    wind.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 420;
    windFilter.Q.value = 0.7;
    const windGain = ctx.createGain();
    windGain.gain.value = 0.0001;
    windGain.gain.linearRampToValueAtTime(0.045, ctx.currentTime + 5.0);
    wind.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(this.musicBus);
    wind.start();
    const windLfo = ctx.createOscillator();
    windLfo.frequency.value = 0.058;
    const windLfoGain = ctx.createGain();
    windLfoGain.gain.value = 210;
    windLfo.connect(windLfoGain);
    windLfoGain.connect(windFilter.frequency);
    windLfo.start();

    // Sub pressure.
    const subGain = ctx.createGain();
    subGain.gain.value = 0.0001;
    subGain.gain.linearRampToValueAtTime(0.2, ctx.currentTime + 3.5);
    subGain.connect(this.musicBus);
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.value = 32.7;
    sub.connect(subGain);
    sub.start();

    this.nextStepTime = ctx.currentTime + 0.2;
    this.musicTimer = window.setInterval(() => this.scheduleMusic(), 70);
  }

  private scheduleMusic(): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const stepDur = 0.36;
    const thudPattern = [1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0];
    const bellPattern: Array<number | null> = [
      null, null, 587.33, null, null, null, null, null,
      null, 622.25, null, null, null, null, 466.16, null,
      null, null, null, null, 698.46, null, null, null,
      null, 554.37, null, null, null, null, null, 783.99,
    ];

    // Schedule a little ahead of the audio clock.
    while (this.nextStepTime < ctx.currentTime + 0.22) {
      const t = this.nextStepTime;
      const s = this.step;
      const pos = s % 64;
      const when = Math.max(0, t - ctx.currentTime);

      if (thudPattern[s % 16]) {
        const freq = 34 + (Math.floor(s / 16) % 3) * 2.4;
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq * 1.5, t);
        osc.frequency.exponentialRampToValueAtTime(freq, t + 0.5);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.16, t + 0.03);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.8);
        osc.connect(g);
        g.connect(this.musicBus);
        osc.start(t);
        osc.stop(t + 0.85);
        this.noise(0.4, 0.05, 'lowpass', 70, 0.6, when, 0.02);
      }

      const bell = bellPattern[s % 32] ?? null;
      if (bell) {
        const octave = Math.random() < 0.12 ? 0.5 : 1;
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = bell * octave;
        osc.detune.value = (Math.random() - 0.5) * 35;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.055, t + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 1.6);
        osc.connect(g);
        g.connect(this.musicBus);
        if (this.delaySend) g.connect(this.delaySend);
        osc.start(t);
        osc.stop(t + 1.7);
      }

      // Distant low growls, whispers and moans drifting in the mix.
      if (pos === 30 || pos === 58) {
        this.noise(2.6, 0.15, 'lowpass', 95, 0.6, when, 0.8);
        this.tone('sine', 41, 27, 2.4, 0.11, when, 0.7);
      }
      if ((pos === 15 || pos === 47) && Math.random() < 0.45) this.whisper();
      if (pos === 40 && Math.random() < 0.3) this.moan(Math.random() < 0.25);

      this.step++;
      this.nextStepTime += stepDur;
    }
  }
}
