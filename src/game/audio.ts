import type { ElementId, PowerSlot, WeaponId } from './constants';
import { ElementCuePlayer, type ElementAudioOpts, type ElementStage } from './elementAudio';
import type { EnemyKind } from './enemies';

/** Decay time-constant (s) of the rough live-voice estimate used to trim layers under load. */
const VOICE_TAU = 0.25;
/** Estimated live-node saturation point; above it secondary layers are skipped. */
const VOICE_CAP = 30;

/**
 * All sound is synthesized with WebAudio - no audio files to download.
 * Weapon, yokai and UI cues are short procedural bursts; the music bed layers
 * taiko pulse, koto/shamisen plucks, breathy shakuhachi swells and wind chimes.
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
  private suspended = false;
  private masterVolume = 0.7;
  private musicVolume = 0.5;
  private sfxVolume = 0.9;
  private muted = false;
  private voiceLoad = 0;
  private voiceLoadT = 0;
  private saturated = false;
  private readonly elementCues = new ElementCuePlayer();

  unlock(): void {
    if (this.suspended) return;
    if (this.ctx) {
      if (this.ctx.state !== 'running') void this.ctx.resume().catch(() => {});
      // A suspended context (e.g. after backgrounding) must not leave the music scheduler stopped.
      this.ensureMusicScheduler();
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

  /** Pause/hidden/fullscreen exit: stop the music interval and suspend the audio context. */
  suspend(): void {
    this.suspended = true;
    if (this.musicTimer !== null) {
      window.clearInterval(this.musicTimer);
      this.musicTimer = null;
    }
    this.voiceLoad = 0;
    this.saturated = false;
    if (this.ctx) {
      this.voiceLoadT = this.ctx.currentTime;
      void this.ctx.suspend().catch(() => {});
    }
  }

  /** Resume/unlock: wake the context and restart the music scheduler if music had already begun. */
  resume(): void {
    this.suspended = false;
    const ctx = this.ctx;
    if (!ctx) return;
    if (ctx.state !== 'running') void ctx.resume().catch(() => {});
    this.ensureMusicScheduler();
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

  private decayLoad(): number {
    const ctx = this.ctx;
    if (!ctx) return 0;
    const now = ctx.currentTime;
    if (now > this.voiceLoadT) {
      this.voiceLoad *= Math.exp(-(now - this.voiceLoadT) / VOICE_TAU);
      this.voiceLoadT = now;
    }
    return this.voiceLoad;
  }

  /** Rough count of recently created short-lived nodes, decayed exponentially. */
  private trackVoices(nodes: number): void {
    this.voiceLoad = this.decayLoad() + nodes;
  }

  /** True while many voices overlap; cues trim secondary layers instead of piling on nodes. */
  private isBusy(): boolean {
    const load = this.decayLoad();
    if (this.saturated) {
      if (load < VOICE_CAP * 0.35) this.saturated = false;
    } else if (load > VOICE_CAP) {
      this.saturated = true;
    }
    return this.saturated;
  }

  private noise(
    duration: number,
    gain: number,
    filterType: BiquadFilterType,
    freq: number,
    q: number,
    when = 0,
    attack = 0.002,
    dest?: AudioNode,
  ): AudioBufferSourceNode | null {
    const ctx = this.ctx;
    if (!ctx || this.suspended) return null;
    this.trackVoices(3);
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
    g.connect(dest ?? this.sfxBus);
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
    if (!ctx || this.suspended) return;
    this.trackVoices(2);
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

  /** Short koto/shamisen pluck: bright plectrum attack, quick decay, slight pitch settle. */
  private pluck(
    freq: number,
    when = 0,
    gain = 0.2,
    dur = 0.5,
    bright = 1,
    dest?: AudioNode,
    echo = false,
    lean = false,
  ): void {
    const ctx = this.ctx;
    if (!ctx || this.suspended) return;
    this.trackVoices(lean ? 3 : 5);
    const t = ctx.currentTime + when;
    const out = dest ?? this.sfxBus;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq * 1.012, t);
    osc.frequency.exponentialRampToValueAtTime(freq, t + 0.045);
    if (!lean) {
      const osc2 = ctx.createOscillator();
      osc2.type = 'sawtooth';
      osc2.frequency.setValueAtTime(freq * 2.004, t);
      osc2.frequency.exponentialRampToValueAtTime(freq * 2, t + dur * 0.5);
      const g2 = ctx.createGain();
      g2.gain.setValueAtTime(0.0001, t);
      g2.gain.linearRampToValueAtTime(gain * 0.14 * bright, t + 0.003);
      g2.gain.exponentialRampToValueAtTime(0.0001, t + Math.min(dur, 0.16));
      osc2.connect(g2);
      g2.connect(out);
      osc2.start(t);
      osc2.stop(t + Math.min(dur, 0.2) + 0.02);
    }
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2400 + bright * 2200, t);
    lp.frequency.exponentialRampToValueAtTime(620, t + dur);
    lp.Q.value = 1.1;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(lp);
    lp.connect(g);
    g.connect(out);
    if (echo && this.delaySend) g.connect(this.delaySend);
    osc.start(t);
    osc.stop(t + dur + 0.04);
    if (!lean) this.noise(0.018, gain * 0.35, 'highpass', 3200, 0.7, when, 0.001, out);
  }

  /** Taiko drum hit: pitched skin thump with a short stick crack. */
  private taiko(when = 0, gain = 0.22, pitch = 64, dest?: AudioNode): void {
    const ctx = this.ctx;
    if (!ctx || this.suspended) return;
    this.trackVoices(2);
    const t = ctx.currentTime + when;
    const out = dest ?? this.sfxBus;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(pitch * 2.15, t);
    osc.frequency.exponentialRampToValueAtTime(pitch * 0.76, t + 0.14);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
    osc.connect(g);
    g.connect(out);
    osc.start(t);
    osc.stop(t + 0.6);
    this.noise(0.11, gain * 0.5, 'lowpass', 240, 0.8, when, 0.003, out);
    this.noise(0.022, gain * 0.22, 'bandpass', 1500, 1.1, when, 0.001, out);
  }

  /** Temple bell / gong: inharmonic partials with a long exponential tail. */
  private gong(freq: number, when = 0, gain = 0.2, dur = 1.6, dest?: AudioNode): void {
    const ctx = this.ctx;
    if (!ctx || this.suspended) return;
    this.trackVoices(10);
    const t = ctx.currentTime + when;
    const out = dest ?? this.sfxBus;
    const partials: Array<[number, number, OscillatorType]> = [
      [1, 1, 'sine'],
      [1.49, 0.4, 'sine'],
      [2.03, 0.24, 'triangle'],
      [2.72, 0.14, 'sine'],
      [3.46, 0.08, 'sine'],
    ];
    for (const [mult, amp, type] of partials) {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(freq * mult, t);
      osc.frequency.exponentialRampToValueAtTime(freq * mult * 0.992, t + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gain * amp, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur * (1 - (mult - 1) * 0.09));
      osc.connect(g);
      g.connect(out);
      osc.start(t);
      osc.stop(t + dur + 0.05);
    }
    this.noise(0.05, gain * 0.3, 'bandpass', 1800, 1.5, when, 0.002, out);
  }

  /** Small wind chime: clean inharmonic partials with a bright decay. */
  private chime(freq: number, when = 0, gain = 0.07, dur = 0.9, dest?: AudioNode, echo = false): void {
    const ctx = this.ctx;
    if (!ctx || this.suspended) return;
    this.trackVoices(6);
    const t = ctx.currentTime + when;
    const out = dest ?? this.sfxBus;
    for (const [mult, amp] of [
      [1, 1],
      [2.76, 0.3],
      [5.4, 0.1],
    ] as Array<[number, number]>) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq * mult;
      osc.detune.value = (Math.random() - 0.5) * 14;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gain * amp, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur / (1 + (mult - 1) * 0.35));
      osc.connect(g);
      g.connect(out);
      if (echo && this.delaySend) g.connect(this.delaySend);
      osc.start(t);
      osc.stop(t + dur + 0.04);
    }
  }

  /** Breathy shakuhachi swell: airy flute tone with slow vibrato and breath noise. */
  private shakuhachi(freq: number, dur: number, gain: number, when = 0, dest?: AudioNode): void {
    const ctx = this.ctx;
    if (!ctx || this.suspended) return;
    this.trackVoices(8);
    const t = ctx.currentTime + when;
    const out = dest ?? this.sfxBus;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq * 0.985, t);
    osc.frequency.linearRampToValueAtTime(freq, t + dur * 0.25);
    osc.frequency.linearRampToValueAtTime(freq * 0.995, t + dur);
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 5.1;
    const lfoG = ctx.createGain();
    lfoG.gain.value = freq * 0.012;
    lfo.connect(lfoG);
    lfoG.connect(osc.frequency);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = Math.min(4200, freq * 4.5);
    lp.Q.value = 0.8;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + dur * 0.3);
    g.gain.linearRampToValueAtTime(gain * 0.82, t + dur * 0.7);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(lp);
    lp.connect(g);
    g.connect(out);
    osc.start(t);
    osc.stop(t + dur + 0.05);
    lfo.start(t);
    lfo.stop(t + dur + 0.05);
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = freq * 2.1;
    bp.Q.value = 2.4;
    const bg = ctx.createGain();
    bg.gain.setValueAtTime(0.0001, t);
    bg.gain.linearRampToValueAtTime(gain * 0.5, t + dur * 0.25);
    bg.gain.linearRampToValueAtTime(gain * 0.36, t + dur * 0.7);
    bg.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(bp);
    bp.connect(bg);
    bg.connect(out);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.05);
  }

  // ------------------------------------------------------------------ weapons

  shoot(kind: WeaponId = 'pulse'): void {
    if (!this.ctx) return;

    if (kind === 'breacher') {
      // Tanegashima: taiko thump under a black-powder noise burst.
      this.taiko(0, 0.52, 82);
      this.noise(0.24, 0.56, 'lowpass', 880, 0.5, 0, 0.002);
      this.noise(0.08, 0.4, 'bandpass', 1750, 0.7, 0, 0.001);
      this.tone('sine', 138, 36, 0.28, 0.5);
      this.noise(0.05, 0.24, 'highpass', 4200, 0.6, 0, 0.001);
      this.noise(0.42, 0.1, 'bandpass', 900, 0.6, 0.08, 0.06);
      return;
    }

    if (kind === 'rail') {
      // Hankyu: low bowstring twang, arrow release and a low gong wash.
      this.pluck(98, 0, 0.3, 0.24, 1.7);
      this.tone('triangle', 430, 170, 0.16, 0.16, 0, 0.003);
      this.noise(0.14, 0.24, 'highpass', 3600, 0.6);
      this.noise(0.36, 0.1, 'bandpass', 1450, 1.4, 0.01, 0.012);
      this.gong(196, 0.01, 0.14, 0.95);
      return;
    }

    // Sumi Repeater: shamisen pluck layered with a brush swish.
    // Under sustained fire the bright harmonic/tick and air tick are dropped to cap node churn.
    const lean = this.isBusy();
    this.pluck(196, 0, 0.26, 0.17, 1.6, undefined, false, lean);
    this.tone('sine', 135, 62, 0.09, 0.26);
    this.noise(0.09, 0.28, 'bandpass', 1500, 0.8, 0, 0.008);
    if (!lean) this.noise(0.035, 0.16, 'highpass', 3800, 0.6);
  }

  emptyClick(): void {
    // Dry woodblock clack when the chamber is empty.
    this.noise(0.024, 0.11, 'bandpass', 1900, 2.2);
    this.tone('triangle', 880, 720, 0.04, 0.07);
  }

  reload(part: string): void {
    if (!this.ctx) return;
    if (part === 'eject') {
      this.noise(0.06, 0.2, 'bandpass', 1900, 1.2);
      this.tone('triangle', 420, 260, 0.09, 0.12, 0.02);
    } else if (part === 'insert') {
      this.noise(0.05, 0.26, 'bandpass', 1100, 1.5);
      this.tone('triangle', 240, 170, 0.08, 0.13, 0.03);
      this.pluck(164.81, 0.02, 0.08, 0.12, 1.0);
    } else if (part === 'charge') {
      this.noise(0.05, 0.24, 'highpass', 2800, 0.7);
      this.noise(0.07, 0.18, 'bandpass', 1500, 1.2, 0.07);
    } else if (part === 'done') {
      this.chime(880, 0, 0.06, 0.24);
    }
  }

  // ------------------------------------------------------------------ combat

  hit(crit: boolean): void {
    if (!this.ctx) return;
    if (crit) {
      this.chime(1760, 0, 0.12, 0.26);
      this.pluck(1318.5, 0, 0.16, 0.15, 2.0);
      this.noise(0.04, 0.14, 'highpass', 5200, 0.5);
    } else {
      this.noise(0.045, 0.22, 'bandpass', 2300, 1.8);
      this.pluck(262, 0, 0.12, 0.09, 1.4, undefined, false, this.isBusy());
    }
  }

  kill(big: boolean): void {
    if (!this.ctx) return;
    if (big) {
      this.taiko(0, 0.58, 46);
      this.gong(73.42, 0.04, 0.28, 1.6);
      this.noise(1.2, 0.52, 'lowpass', 430, 0.4, 0, 0.006);
      this.noise(0.55, 0.34, 'bandpass', 760, 0.6, 0.01);
      this.noise(0.42, 0.18, 'highpass', 2400, 0.5, 0.05);
    } else {
      this.taiko(0, 0.34, 62);
      this.noise(0.38, 0.36, 'lowpass', 760, 0.6);
      this.noise(0.2, 0.24, 'bandpass', 1150, 1.1, 0.01);
      this.noise(0.28, 0.12, 'lowpass', 260, 0.5, 0.03, 0.01);
      this.pluck(110, 0.02, 0.1, 0.18, 0.8);
    }
  }

  enemyShoot(): void {
    if (!this.ctx) return;
    // Wet ink bolt: hiss and a downward bloop.
    const busy = this.isBusy();
    this.noise(0.16, 0.16, 'bandpass', 900, 1.8, 0, 0.004);
    this.tone('sine', 520, 190, 0.14, 0.16, 0, 0.005);
    this.tone('triangle', 380, 150, 0.12, 0.08, 0.015, 0.005);
    if (!busy) this.noise(0.22, 0.06, 'lowpass', 420, 0.7, 0.02, 0.01);
  }

  clicks(): void {
    if (!this.ctx) return;
    // Nure-onna rattle: 3-5 dry wooden ticks with tightening intervals.
    const count = 3 + Math.floor(Math.random() * 3);
    let when = 0;
    let gap = 0.16 + Math.random() * 0.05;
    for (let i = 0; i < count; i++) {
      const at = when + Math.random() * 0.012;
      this.noise(0.028, 0.22 - i * 0.02, 'bandpass', 2300 + Math.random() * 1400, 2.4, at, 0.001);
      this.tone('triangle', 1500 + Math.random() * 500, 1000, 0.03, 0.045, at, 0.001);
      when += gap;
      gap *= 0.68;
    }
  }

  echoPing(): void {
    if (!this.ctx) return;
    // Wind chime shimmer paired with the echolocation ring.
    this.chime(1180, 0, 0.07, 0.85);
    this.noise(0.18, 0.025, 'bandpass', 1300, 4, 0.005, 0.02);
  }

  zap(): void {
    if (!this.ctx) return;
    // Brush strike: ink slash whoosh with a low thud.
    this.noise(0.14, 0.32, 'bandpass', 900, 0.9, 0, 0.004);
    this.noise(0.08, 0.18, 'highpass', 2400, 0.8, 0.01);
    this.tone('sine', 140, 56, 0.12, 0.28, 0, 0.004);
    this.pluck(130, 0, 0.12, 0.12, 0.8);
  }

  /** Wakizashi swing: fast papery whoosh with a thin steel ring. */
  bladeSwing(): void {
    if (!this.ctx) return;
    this.noise(0.16, 0.26, 'bandpass', 2100, 0.9, 0, 0.012);
    this.noise(0.09, 0.13, 'highpass', 4200, 0.8, 0.01);
    this.tone('triangle', 520, 240, 0.12, 0.08, 0, 0.012);
  }

  /** Blade impact: wet cut with a bright ring on headshots. */
  bladeHit(crit: boolean): void {
    if (!this.ctx) return;
    this.noise(0.1, 0.3, 'bandpass', crit ? 2800 : 1900, 1.4, 0, 0.002);
    this.noise(0.16, 0.2, 'lowpass', 700, 0.7, 0, 0.004);
    this.tone('sine', crit ? 190 : 150, 62, 0.13, 0.22, 0, 0.003);
    if (crit) this.chime(1560, 0, 0.09, 0.3);
    else this.pluck(210, 0, 0.1, 0.1, 1.2);
  }

  /** Parry: bright steel clang with a short ring. */
  duelParry(): void {
    if (!this.ctx) return;
    this.chime(1660, 0, 0.22, 0.6);
    this.chime(2490, 0.012, 0.18, 0.4);
    this.noise(0.08, 0.24, 'highpass', 3200, 1.4, 0, 0.002);
  }

  /** Guard absorbs a hit: dull wooden thud with a low metal ring. */
  duelGuard(): void {
    if (!this.ctx) return;
    this.noise(0.12, 0.26, 'lowpass', 420, 0.9, 0, 0.002);
    this.tone('triangle', 190, 110, 0.14, 0.16, 0, 0.003);
  }

  /** Heavy-attack warning: rising low horn so the player knows to dodge. */
  duelHeavy(): void {
    if (!this.ctx) return;
    this.tone('sawtooth', 92, 150, 0.55, 0.16, 0, 0.08);
    this.tone('sine', 60, 44, 0.5, 0.22, 0, 0.06);
  }

  /** Area warning: pulsing low drum while the ground mark fills. */
  duelArea(): void {
    if (!this.ctx) return;
    this.tone('sine', 70, 52, 0.35, 0.2, 0, 0.02);
    this.noise(0.3, 0.08, 'lowpass', 240, 0.8, 0, 0.05);
  }

  /** Element cast release: airy whoosh with a pitched shimmer. */
  duelCast(): void {
    if (!this.ctx) return;
    this.noise(0.24, 0.2, 'bandpass', 1500, 1.2, 0, 0.01);
    this.tone('triangle', 420, 820, 0.2, 0.1, 0, 0.01);
  }

  /** Posture break: hardwood crack. */
  duelPosture(): void {
    if (!this.ctx) return;
    this.noise(0.09, 0.34, 'bandpass', 1300, 1.6, 0, 0.002);
    this.noise(0.22, 0.22, 'lowpass', 500, 0.8, 0.02);
    this.tone('triangle', 240, 70, 0.3, 0.22, 0, 0.004);
  }

  // ------------------------------------------------------------------ elements

  /** Elemental power cast: distinct per element; heavy is lower/longer, move is quick. */
  elementCast(element: ElementId, slot: PowerSlot): void {
    if (!this.ctx || this.suspended) return;
    const busy = this.isBusy();
    const heavy = slot === 'heavy';
    const move = slot === 'move';
    const len = move ? 0.55 : heavy ? 1.6 : 1;
    const gain = move ? 0.7 : heavy ? 1.35 : 0.9;
    switch (element) {
      case 'water':
        if (move) {
          // ice slide: bright hiss and quick rising shimmer
          this.noise(0.16 * len, 0.16 * gain, 'highpass', 2600, 1.2, 0, 0.012);
          this.tone('sine', 760, 1280, 0.15 * len, 0.08 * gain, 0, 0.008);
        } else {
          this.noise(0.18 * len, 0.2 * gain, 'bandpass', heavy ? 700 : 1300, 1.8, 0, 0.008);
          this.tone('sine', heavy ? 340 : 640, heavy ? 110 : 250, 0.2 * len, 0.16 * gain, 0, 0.004);
          if (!busy) this.noise(0.12 * len, 0.1 * gain, 'highpass', 3000, 1.0, 0.01, 0.006);
        }
        break;
      case 'wind':
        if (move) {
          // glide: quick airy puff
          this.noise(0.2 * len, 0.16 * gain, 'bandpass', 1800, 0.9, 0, 0.02);
          this.tone('triangle', 520, 880, 0.16 * len, 0.07 * gain, 0, 0.012);
        } else {
          this.noise(0.24 * len, 0.2 * gain, 'bandpass', heavy ? 750 : 2000, 1.1, 0, heavy ? 0.03 : 0.012);
          this.tone('triangle', heavy ? 260 : 720, heavy ? 85 : 1180, 0.22 * len, 0.1 * gain, 0, 0.012);
          if (!busy) this.noise(0.14 * len, 0.08 * gain, 'highpass', 3600, 0.8, 0.015, 0.012);
        }
        break;
      case 'fire':
        if (move) {
          // jet dash: short roaring burst
          this.noise(0.24 * len, 0.24 * gain, 'bandpass', 1200, 0.8, 0, 0.01);
          this.tone('sawtooth', 260, 110, 0.2 * len, 0.14 * gain, 0, 0.008);
        } else {
          this.noise(0.18 * len, 0.24 * gain, 'bandpass', heavy ? 620 : 1700, 0.9, 0, 0.006);
          this.tone('sawtooth', heavy ? 170 : 360, heavy ? 45 : 130, 0.2 * len, 0.18 * gain, 0, 0.005);
          if (!busy || heavy) {
            this.noise(0.06, 0.14 * gain, 'highpass', 3600, 1.4, 0.01, 0.002);
            this.noise(0.05, 0.12 * gain, 'highpass', 4400, 1.6, 0.07, 0.002);
          }
          if (heavy) this.taiko(0, 0.26, 52);
        }
        break;
      case 'earth':
        if (move) {
          // pillar rise: short ascending rumble
          this.tone('sine', 72, 145, 0.3 * len, 0.2 * gain, 0, 0.02);
          this.noise(0.28 * len, 0.16 * gain, 'lowpass', 240, 0.9, 0, 0.02);
          this.tone('triangle', 180, 320, 0.16 * len, 0.06 * gain, 0.04, 0.02);
        } else {
          this.noise(0.2 * len, 0.22 * gain, 'lowpass', heavy ? 180 : 320, 0.9, 0, 0.008);
          this.tone('sine', heavy ? 105 : 170, heavy ? 34 : 62, 0.22 * len, 0.22 * gain, 0, 0.005);
          if (heavy) {
            this.tone('sine', 58, 30, 0.5, 0.18, 0.02, 0.02);
            if (!busy) this.noise(0.08, 0.14, 'bandpass', 900, 1.5, 0.01, 0.002);
          } else if (!busy) {
            this.noise(0.05, 0.12, 'bandpass', 1100, 1.6, 0.01, 0.002);
          }
        }
        break;
    }
  }

  /** Attack-specific elemental one-shot: charge wind-up, cast, travel/loop or impact. */
  elementAttack(element: ElementId, slot: PowerSlot, stage: ElementStage, opts?: ElementAudioOpts): void {
    const ctx = this.ctx;
    if (!ctx || this.suspended) return;
    this.elementCues.play(
      {
        ctx,
        bus: this.sfxBus,
        noiseBuffer: this.noiseBuffer,
        busy: this.isBusy(),
        now: ctx.currentTime,
        track: (nodes) => this.trackVoices(nodes),
      },
      element,
      slot,
      stage,
      opts,
    );
  }

  /** Short elemental hit/impact tick. */
  elementImpact(element: ElementId): void {
    if (!this.ctx || this.suspended) return;
    const busy = this.isBusy();
    switch (element) {
      case 'water':
        this.noise(0.11, 0.2, 'lowpass', 950, 0.8, 0, 0.003);
        this.tone('sine', 320, 130, 0.1, 0.14, 0, 0.003);
        break;
      case 'wind':
        this.noise(0.07, 0.2, 'bandpass', 2500, 1.6, 0, 0.002);
        this.tone('triangle', 640, 280, 0.06, 0.09, 0, 0.002);
        break;
      case 'fire':
        this.noise(0.12, 0.22, 'highpass', 2100, 0.9, 0, 0.002);
        this.noise(0.1, 0.16, 'lowpass', 480, 0.8, 0, 0.003);
        if (!busy) this.noise(0.04, 0.08, 'bandpass', 3800, 1.8, 0.04, 0.001);
        break;
      case 'earth':
        this.noise(0.12, 0.22, 'lowpass', 360, 0.9, 0, 0.003);
        this.tone('triangle', 180, 58, 0.11, 0.16, 0, 0.003);
        if (!busy) this.noise(0.04, 0.08, 'bandpass', 1200, 1.6, 0.02, 0.001);
        break;
    }
  }

  /** Short two-note clink when reserve ammo is collected. */
  pickupAmmo(): void {
    if (!this.ctx) return;
    this.pluck(330, 0, 0.07, 0.22, 1.5);
    this.tone('triangle', 740, 980, 0.08, 0.1, 0.03, 0.004);
    this.noise(0.06, 0.08, 'bandpass', 2600, 2.0, 0.01);
  }

  screech(): void {
    if (!this.ctx) return;
    // Lantern yokai rattle: papery flutter and a hollow squeak.
    const p = 0.8 + Math.random() * 0.45;
    this.noise(0.24, 0.24, 'bandpass', 1150 * p, 1.3);
    this.noise(0.18, 0.18, 'bandpass', 2100 * p, 2.2, 0.01);
    this.tone('triangle', 520 * p, 240 * p, 0.24, 0.14, 0, 0.01);
    this.tone('sine', 110 * p, 52 * p, 0.28, 0.22, 0, 0.006);
  }

  hurt(): void {
    if (!this.ctx) return;
    this.noise(0.22, 0.3, 'lowpass', 520, 0.8);
    this.tone('sine', 140, 60, 0.22, 0.34);
    this.tone('triangle', 210, 90, 0.14, 0.1);
  }

  pickup(power = false): void {
    if (!this.ctx) return;
    if (power) {
      // Fury charm: bright ascending chimes over a koto pluck.
      this.pluck(440, 0, 0.1, 0.35, 1.6);
      this.chime(698.46, 0, 0.09, 0.7);
      this.chime(880, 0.055, 0.09, 0.8);
      this.chime(1396.91, 0.11, 0.09, 1.0);
      this.noise(0.25, 0.06, 'highpass', 3200, 1.2, 0.02, 0.08);
      return;
    }
    // Medicine charm: gentle two-note wind chime.
    this.pluck(440, 0, 0.07, 0.24, 1.4);
    this.chime(880, 0, 0.08, 0.6);
    this.chime(1174.66, 0.07, 0.07, 0.8);
  }

  dash(): void {
    if (!this.ctx) return;
    // Flurry of paper and wind.
    this.noise(0.2, 0.24, 'bandpass', 1100, 1.0, 0, 0.012);
    this.noise(0.12, 0.12, 'highpass', 2600, 0.8);
    this.tone('sine', 300, 760, 0.15, 0.08);
  }

  jump(): void {
    this.noise(0.12, 0.06, 'bandpass', 650, 0.8);
    this.tone('sine', 170, 240, 0.1, 0.04);
  }

  land(): void {
    // Soft taiko thump on packed earth.
    this.noise(0.16, 0.18, 'lowpass', 260, 0.7);
    this.tone('sine', 96, 48, 0.15, 0.18);
  }

  footstep(sprint: boolean): void {
    if (!this.ctx || this.isBusy()) return;
    this.noise(0.055, sprint ? 0.08 : 0.05, 'lowpass', 320 + Math.random() * 120, 0.9);
    this.tone('sine', 72, 46, 0.055, 0.04);
  }

  /** Quiet per-kind gait cue for yokai; oni stomps keep land() + host shake. */
  enemyStep(kind: EnemyKind): void {
    if (!this.ctx || (kind !== 'brute' && this.isBusy())) return;
    switch (kind) {
      case 'shambler':
        // lantern yokai: paper-and-wood rattle tick
        this.noise(0.045, 0.04, 'bandpass', 920 + Math.random() * 280, 1.4);
        this.tone('triangle', 150 + Math.random() * 30, 90, 0.05, 0.028);
        break;
      case 'spitter':
        // nure-onna: wet slithering shuffle
        this.noise(0.07, 0.038, 'bandpass', 620 + Math.random() * 240, 1.8);
        this.noise(0.03, 0.018, 'highpass', 2400 + Math.random() * 600, 0.8, 0.012);
        break;
      case 'bloater':
        // bake-danuki: soft belly-drum thud
        this.tone('sine', 74, 40, 0.12, 0.075);
        this.noise(0.09, 0.05, 'lowpass', 190 + Math.random() * 30, 0.8);
        this.noise(0.08, 0.022, 'bandpass', 420 + Math.random() * 120, 1.6, 0.015);
        break;
      case 'crawler':
        // tsuchigumo: rapid claw skitter
        this.noise(0.028, 0.035, 'bandpass', 1500 + Math.random() * 700, 2.4);
        this.noise(0.02, 0.018, 'lowpass', 300, 1.0, 0.006);
        break;
      case 'screamer':
        // karasu-tengu: dry wing flutter
        this.noise(0.075, 0.03, 'bandpass', 1150 + Math.random() * 450, 1.1);
        this.tone('triangle', 110, 78, 0.06, 0.016);
        break;
      case 'brute':
        this.land();
        break;
    }
  }

  spawnPortal(): void {
    if (!this.ctx) return;
    // Distant taiko roll, low pluck and a rising wind swell.
    this.taiko(0, 0.18, 58);
    this.taiko(0.17, 0.22, 54);
    this.pluck(73.42, 0.05, 0.18, 0.7, 0.6);
    this.noise(0.95, 0.2, 'bandpass', 520, 0.9, 0, 0.22);
    this.noise(0.7, 0.1, 'bandpass', 1100, 1.4, 0.05, 0.2);
  }

  uiClick(): void {
    if (this.suspended || !this.ctx || this.ctx.state !== 'running') return;
    // Woodblock clack.
    this.noise(0.02, 0.1, 'bandpass', 1800, 2.5);
    this.tone('triangle', 620, 520, 0.045, 0.085);
    this.tone('sine', 1040, 1040, 0.022, 0.025);
  }

  waveStart(): void {
    if (!this.ctx) return;
    // Shrine bell over a soft taiko lead-in.
    this.gong(146.83, 0, 0.24, 2.1);
    this.gong(220, 0.06, 0.13, 1.5);
    this.taiko(0, 0.22, 56);
    this.noise(1.0, 0.07, 'bandpass', 1400, 1.2, 0.05, 0.18);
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
    if (!ctx || this.suspended) return;
    this.trackVoices(8);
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
    // Tanuki drum and breath puffs: slow pulsed filtered noise over a low undertone.
    const dur = 1.6 + Math.random() * 0.9;
    const pulses = 3 + Math.floor(Math.random() * 3);
    const step = dur / pulses;
    this.taiko(0, 0.045, 68 + Math.random() * 12);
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
    if (!ctx || this.suspended || this.isBusy()) return;
    this.trackVoices(3);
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
    // Koto arpeggio climbing the hirajoshi scale, closed by a wind chime.
    const notes = [293.66, 329.63, 440, 587.33];
    notes.forEach((f, i) => this.pluck(f, i * 0.09, 0.13, 0.65, 1.5));
    this.pluck(146.83, 0, 0.11, 0.9, 0.8);
    this.chime(1174.66, 0.32, 0.06, 0.95);
  }

  end(win: boolean): void {
    if (!this.ctx) return;
    if (win) {
      const notes = [293.66, 329.63, 440, 587.33, 880];
      notes.forEach((f, i) => this.pluck(f, i * 0.13, 0.13, 0.95, 1.6));
      this.pluck(146.83, 0, 0.12, 1.4, 0.8);
      this.gong(146.83, 0, 0.17, 2.3);
      this.chime(1174.66, 0.55, 0.06, 1.5);
    } else {
      this.gong(73.42, 0, 0.26, 2.4);
      this.pluck(146.83, 0.1, 0.14, 1.2, 0.7);
      this.pluck(110, 0.55, 0.11, 1.3, 0.6);
      this.noise(1.8, 0.14, 'lowpass', 420, 0.5, 0.05, 0.2);
    }
  }

  // ------------------------------------------------------------------ music

  startMusic(): void {
    if (!this.ctx) return;
    if (this.musicStarted) {
      this.ensureMusicScheduler();
      return;
    }
    this.musicStarted = true;
    const ctx = this.ctx;

    // Long warm echo for koto notes and distant wind chimes.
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

    // Gentle D/A triangle drone with a slow filter sweep.
    const droneFilter = ctx.createBiquadFilter();
    droneFilter.type = 'lowpass';
    droneFilter.frequency.value = 210;
    droneFilter.Q.value = 0.9;
    const droneGain = ctx.createGain();
    droneGain.gain.value = 0.0001;
    droneGain.gain.linearRampToValueAtTime(0.075, ctx.currentTime + 6.0);
    droneFilter.connect(droneGain);
    droneGain.connect(this.musicBus);
    const droneNotes: Array<[number, number]> = [
      [73.42, 1],
      [110.0, 0.65],
    ];
    for (const [freq, amp] of droneNotes) {
      for (const detune of [-5, 5]) {
        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.value = freq;
        osc.detune.value = detune;
        const g = ctx.createGain();
        g.gain.value = amp * 0.4;
        osc.connect(g);
        g.connect(droneFilter);
        osc.start();
      }
    }
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.037;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 55;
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
    windGain.gain.linearRampToValueAtTime(0.04, ctx.currentTime + 5.0);
    wind.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(this.musicBus);
    wind.start();
    const windLfo = ctx.createOscillator();
    windLfo.frequency.value = 0.058;
    const windLfoGain = ctx.createGain();
    windLfoGain.gain.value = 190;
    windLfo.connect(windLfoGain);
    windLfoGain.connect(windFilter.frequency);
    windLfo.start();

    this.ensureMusicScheduler();
  }

  /** Start the 70 ms lookahead scheduler when music is active and the timer is stopped. */
  private ensureMusicScheduler(): void {
    const ctx = this.ctx;
    if (!ctx || this.suspended || !this.musicStarted || this.musicTimer !== null) return;
    this.nextStepTime = ctx.currentTime + 0.2;
    this.musicTimer = window.setInterval(() => this.scheduleMusic(), 70);
  }

  private scheduleMusic(): void {
    const ctx = this.ctx;
    if (!ctx || this.suspended || ctx.state !== 'running') return;
    // If the context was paused without suspend(), drop missed steps instead of bursting them.
    if (this.nextStepTime < ctx.currentTime) this.nextStepTime = ctx.currentTime + 0.2;
    const stepDur = 0.36;
    // D hirajoshi: D E F A Bb across three octaves.
    const kotoA: Array<number | null> = [
      293.66, null, 329.63, 440, null, null, 349.23, null,
      293.66, null, 329.63, null, 220, null, 174.61, null,
      293.66, null, 440, 466.16, null, null, 349.23, null,
      329.63, null, 293.66, null, 220, null, 146.83, null,
    ];
    const kotoB: Array<number | null> = [
      440, null, 466.16, null, 587.33, null, 466.16, null,
      349.23, null, 329.63, null, 293.66, null, null, 220,
      293.66, null, 329.63, null, 349.23, null, 466.16, null,
      440, null, 349.23, null, 329.63, null, 293.66, null,
    ];
    const taikoPattern = [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0];
    const shamisenPattern = [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0];
    const shamisenNotes = [146.83, 164.81, 174.61];

    // Schedule a little ahead of the audio clock.
    while (this.nextStepTime < ctx.currentTime + 0.22) {
      const t = this.nextStepTime;
      const s = this.step;
      const pos = s % 64;
      const bar = s % 16;
      const when = Math.max(0, t - ctx.currentTime);

      // Taiko pulse.
      if (taikoPattern[bar]) {
        const pitch = 58 + (Math.floor(s / 16) % 3) * 3;
        const gain = bar === 0 ? 0.13 : 0.095;
        this.taiko(when, gain, pitch, this.musicBus);
      }

      // Koto melody, alternating two 32-step phrases.
      const koto = pos < 32 ? kotoA[pos] : kotoB[pos - 32];
      if (koto) {
        this.pluck(koto, when, 0.085, 0.72, 1.4, this.musicBus, true);
      }

      // Sparse low shamisen plucks, dry.
      if (shamisenPattern[bar]) {
        const note = shamisenNotes[Math.floor(s / 16) % shamisenNotes.length];
        this.pluck(note, when, 0.1, 0.34, 1.2, this.musicBus, false);
      }

      // Breathy shakuhachi swells every 32 and 48 steps.
      if (pos === 8) this.shakuhachi(293.66, 3.0, 0.05, when, this.musicBus);
      else if (pos === 40) this.shakuhachi(220, 3.2, 0.05, when, this.musicBus);
      else if (s % 48 === 28) this.shakuhachi(329.63, 2.4, 0.04, when, this.musicBus);

      // Distant wind chimes with echo.
      if (pos === 14 && Math.random() < 0.5) this.chime(1174.66, when, 0.04, 1.2, this.musicBus, true);
      if (pos === 46 && Math.random() < 0.5) this.chime(1396.91, when, 0.035, 1.2, this.musicBus, true);

      // Low wind, distant gong, whispers and moans drifting in the mix.
      if (pos === 30 || pos === 58) {
        this.noise(2.6, 0.13, 'lowpass', 110, 0.6, when, 0.8, this.musicBus);
        this.tone('sine', 55, 36, 2.4, 0.075, when, 0.7, this.musicBus);
        if (pos === 58) this.gong(110, when, 0.05, 2.6, this.musicBus);
      }
      if ((pos === 15 || pos === 47) && Math.random() < 0.45) this.whisper();
      if (pos === 40 && Math.random() < 0.3) this.moan(Math.random() < 0.25);

      this.step++;
      this.nextStepTime += stepDur;
    }
  }
}
