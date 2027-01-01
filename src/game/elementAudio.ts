import type { ElementId, PowerSlot } from './constants';

/**
 * Procedural one-shots for the campaign elemental attacks (Wind / Fire / Water /
 * Earth), covering each attack's lifecycle: charge wind-up, cast, travel/loop and
 * impact. Kept self-contained so audio.ts only forwards a small synth env, and the
 * cue tables are pure data that tests can assert on.
 */
export type ElementStage = 'windup' | 'cast' | 'travel' | 'impact';

export interface ElementAudioOpts {
  /** 0..1 hold charge, scales gain slightly and keeps heavy attacks punchier. */
  charge?: number;
  /** Seconds to delay the cue (e.g. scheduled gale-cannon end burst). */
  delay?: number;
}

export interface NoiseLayer {
  kind: 'noise';
  when: number;
  duration: number;
  gain: number;
  filter: BiquadFilterType;
  freq: number;
  freqEnd: number;
  q: number;
  attack: number;
  optional?: boolean;
  tremolo?: { rate: number; depth: number };
}

export interface ToneLayer {
  kind: 'tone';
  when: number;
  duration: number;
  gain: number;
  osc: OscillatorType;
  freq: number;
  freqEnd: number;
  attack: number;
  optional?: boolean;
  vibrato?: { rate: number; depth: number };
}

export interface CrackleLayer {
  kind: 'crackle';
  when: number;
  duration: number;
  gain: number;
  filter: BiquadFilterType;
  freq: number;
  spread: number;
  q: number;
  count: number;
  optional?: boolean;
}

export type ElementLayer = NoiseLayer | ToneLayer | CrackleLayer;

/** Per-layer gain ceiling; combined with the SFX bus compressor this keeps the mix clip-free. */
export const MAX_CUE_GAIN = 0.34;

/** Minimum seconds between the same cue key firing again (rapid casts must not stack into noise). */
export const CUE_MIN_GAP: Record<ElementStage, number> = {
  windup: 0.25,
  cast: 0.06,
  travel: 0.1,
  impact: 0.05,
};

/** Gain multiplier from hold charge, kept in a narrow band relative to the legacy cast sounds. */
export function cueScale(charge = 0.35): number {
  const c = Math.max(0, Math.min(1, charge));
  return 0.85 + 0.3 * c;
}

/** True when ``key`` has not fired within ``minGap`` seconds; records the firing time. */
export function admitCue(log: Map<string, number>, key: string, now: number, minGap: number): boolean {
  const last = log.get(key);
  if (last !== undefined && now - last < minGap) return false;
  log.set(key, now);
  return true;
}

function noise(
  freq: number,
  freqEnd: number,
  duration: number,
  gain: number,
  opts: {
    filter?: BiquadFilterType;
    q?: number;
    when?: number;
    attack?: number;
    optional?: boolean;
    tremolo?: { rate: number; depth: number };
  } = {},
): NoiseLayer {
  return {
    kind: 'noise',
    when: opts.when ?? 0,
    duration,
    gain,
    filter: opts.filter ?? 'bandpass',
    freq,
    freqEnd,
    q: opts.q ?? 1,
    attack: opts.attack ?? 0.004,
    optional: opts.optional,
    tremolo: opts.tremolo,
  };
}

function tone(
  osc: OscillatorType,
  freq: number,
  freqEnd: number,
  duration: number,
  gain: number,
  opts: {
    when?: number;
    attack?: number;
    optional?: boolean;
    vibrato?: { rate: number; depth: number };
  } = {},
): ToneLayer {
  return {
    kind: 'tone',
    when: opts.when ?? 0,
    duration,
    gain,
    osc,
    freq,
    freqEnd,
    attack: opts.attack ?? 0.004,
    optional: opts.optional,
    vibrato: opts.vibrato,
  };
}

function crackle(
  count: number,
  duration: number,
  gain: number,
  freq: number,
  spread: number,
  opts: { when?: number; filter?: BiquadFilterType; q?: number; optional?: boolean } = {},
): CrackleLayer {
  return {
    kind: 'crackle',
    when: opts.when ?? 0,
    duration,
    gain,
    filter: opts.filter ?? 'bandpass',
    freq,
    spread,
    q: opts.q ?? 1.8,
    count,
    optional: opts.optional,
  };
}

function windCue(slot: PowerSlot, stage: ElementStage): ElementLayer[] {
  if (stage === 'windup') {
    // Rising airy sweep with a breathy high whistle.
    return [
      noise(260, 900, 1.0, 0.09, { attack: 0.18, tremolo: { rate: 7, depth: 0.35 } }),
      noise(1400, 2600, 0.9, 0.05, { q: 2.2, attack: 0.22, optional: true }),
      tone('triangle', 320, 620, 1.0, 0.05, { attack: 0.16, vibrato: { rate: 9, depth: 14 } }),
      tone('sine', 1200, 1900, 0.85, 0.03, { attack: 0.25, optional: true }),
    ];
  }
  if (stage === 'cast') {
    if (slot === 'light') {
      // Cyclone: coiling ground sweep whoosh.
      return [
        noise(420, 2400, 0.42, 0.2, { attack: 0.06, tremolo: { rate: 11, depth: 0.3 } }),
        noise(900, 3200, 0.3, 0.1, { q: 1.8, attack: 0.05, optional: true }),
        tone('triangle', 380, 1180, 0.34, 0.08, { attack: 0.05 }),
      ];
    }
    if (slot === 'heavy') {
      // Vortex orb launch: swirling band-pass sweep.
      return [
        noise(300, 1700, 0.36, 0.2, { attack: 0.03, tremolo: { rate: 13, depth: 0.25 } }),
        noise(1800, 3200, 0.24, 0.07, { q: 2.4, optional: true }),
        tone('triangle', 240, 780, 0.3, 0.1, { attack: 0.03, vibrato: { rate: 12, depth: 16 } }),
      ];
    }
    // Gale cannon launch: ringing whistle over a fast sweep.
    return [
      noise(620, 2600, 0.44, 0.2, { attack: 0.03 }),
      noise(2200, 3600, 0.36, 0.08, { q: 2.8, attack: 0.04, optional: true }),
      tone('sine', 1400, 2400, 0.36, 0.07, { attack: 0.04, vibrato: { rate: 14, depth: 60 } }),
      tone('triangle', 180, 420, 0.3, 0.09, { attack: 0.03 }),
    ];
  }
  if (stage === 'travel') {
    if (slot === 'move') {
      // Gale cannon: spiralling ring tunnel — whistling highs and a band-pass sweep.
      return [
        noise(700, 1900, 0.6, 0.13, { attack: 0.06, tremolo: { rate: 16, depth: 0.35 } }),
        tone('sine', 1700, 2300, 0.6, 0.07, { attack: 0.07, vibrato: { rate: 18, depth: 90 } }),
        tone('sine', 2300, 2900, 0.5, 0.045, { when: 0.05, attack: 0.08, optional: true, vibrato: { rate: 22, depth: 110 } }),
        noise(1500, 3400, 0.45, 0.05, { q: 3, when: 0.08, optional: true }),
      ];
    }
    if (slot === 'heavy') {
      // Vortex orb flight: pulsing airy loop.
      return [
        noise(500, 1500, 0.5, 0.12, { attack: 0.05, tremolo: { rate: 12, depth: 0.4 } }),
        tone('triangle', 420, 300, 0.45, 0.05, { attack: 0.05, vibrato: { rate: 10, depth: 18 }, optional: true }),
      ];
    }
    // Cyclone spinning sweep.
    return [
      noise(900, 2200, 0.5, 0.12, { attack: 0.06, tremolo: { rate: 10, depth: 0.35 } }),
      noise(2000, 800, 0.5, 0.06, { q: 1.6, when: 0.04, optional: true }),
    ];
  }
  if (slot === 'heavy') {
    // Wind dome burst.
    return [
      noise(1900, 320, 0.42, 0.28, { q: 0.8, attack: 0.008 }),
      noise(300, 120, 0.34, 0.18, { filter: 'lowpass', attack: 0.01 }),
      tone('sine', 150, 46, 0.34, 0.2, { attack: 0.006 }),
      noise(2600, 4200, 0.16, 0.08, { attack: 0.004, optional: true }),
    ];
  }
  if (slot === 'move') {
    // Gale tunnel end burst.
    return [
      noise(2200, 480, 0.34, 0.24, { q: 0.9, attack: 0.006 }),
      tone('sine', 180, 58, 0.28, 0.16, { attack: 0.005 }),
      tone('sine', 1900, 2600, 0.12, 0.05, { attack: 0.01, optional: true }),
    ];
  }
  // Cyclone light impact.
  return [
    noise(2500, 800, 0.22, 0.2, { q: 1.2, attack: 0.004 }),
    tone('triangle', 620, 240, 0.16, 0.1, { attack: 0.004 }),
    noise(3400, 2600, 0.1, 0.06, { filter: 'highpass', optional: true }),
  ];
}

function fireCue(slot: PowerSlot, stage: ElementStage): ElementLayer[] {
  if (stage === 'windup') {
    // Sizzling charge: crackling highs over a rising low hum.
    return [
      crackle(16, 1.0, 0.09, 3800, 1800, { q: 2, optional: true }),
      noise(2800, 4200, 0.9, 0.07, { filter: 'highpass', attack: 0.16, tremolo: { rate: 22, depth: 0.5 } }),
      noise(160, 420, 1.0, 0.1, { filter: 'lowpass', attack: 0.2 }),
      tone('sawtooth', 90, 150, 0.95, 0.06, { attack: 0.18 }),
    ];
  }
  if (stage === 'cast') {
    if (slot === 'light') {
      // Flame whip: rising whoosh with a bark of flame.
      return [
        noise(420, 2600, 0.34, 0.2, { attack: 0.05 }),
        noise(1600, 3600, 0.22, 0.08, { filter: 'highpass', attack: 0.04, optional: true }),
        tone('sawtooth', 190, 84, 0.3, 0.13, { attack: 0.04 }),
        crackle(6, 0.3, 0.09, 3600, 1600, { optional: true }),
      ];
    }
    if (slot === 'heavy') {
      // Hovering sun mark: crackling low roar.
      return [
        noise(320, 620, 0.4, 0.19, { filter: 'lowpass', attack: 0.04 }),
        tone('sawtooth', 160, 70, 0.34, 0.15, { attack: 0.03 }),
        noise(1500, 900, 0.25, 0.08, { attack: 0.03, optional: true }),
        crackle(8, 0.36, 0.1, 4000, 1600, { optional: true }),
      ];
    }
    // Fire ring launch: whirling disc ignition.
    return [
      noise(900, 2300, 0.32, 0.18, { attack: 0.03, tremolo: { rate: 13, depth: 0.3 } }),
      tone('sawtooth', 230, 96, 0.28, 0.13, { attack: 0.03 }),
      crackle(7, 0.3, 0.1, 4200, 1500, { optional: true }),
    ];
  }
  if (stage === 'travel') {
    if (slot === 'light') {
      // Whip arc sweep.
      return [
        noise(1500, 500, 0.4, 0.15, { attack: 0.05, tremolo: { rate: 9, depth: 0.3 } }),
        noise(500, 1100, 0.35, 0.1, { filter: 'lowpass', attack: 0.06 }),
        crackle(5, 0.35, 0.07, 3500, 1400, { optional: true }),
      ];
    }
    if (slot === 'heavy') {
      // Fire column drop.
      return [
        noise(260, 520, 0.5, 0.16, { filter: 'lowpass', attack: 0.07 }),
        noise(700, 1500, 0.45, 0.1, { attack: 0.08 }),
        tone('sawtooth', 120, 64, 0.45, 0.1, { attack: 0.08 }),
        crackle(9, 0.45, 0.08, 3800, 1800, { optional: true }),
      ];
    }
    // Fire ring spinning flight.
    return [
      noise(1200, 620, 0.46, 0.13, { attack: 0.05, tremolo: { rate: 18, depth: 0.4 } }),
      tone('sawtooth', 180, 120, 0.44, 0.07, { attack: 0.06, vibrato: { rate: 16, depth: 22 }, optional: true }),
    ];
  }
  if (slot === 'heavy') {
    // Hovering sun detonation: big low-end boom with a fireball crackle.
    return [
      noise(200, 70, 0.95, 0.32, { filter: 'lowpass', attack: 0.006 }),
      tone('sine', 96, 28, 0.8, 0.3, { attack: 0.005 }),
      noise(900, 260, 0.42, 0.2, { q: 0.7, attack: 0.008 }),
      noise(3200, 1200, 0.2, 0.12, { attack: 0.004 }),
      crackle(16, 0.6, 0.11, 3600, 2000, { when: 0.02, optional: true }),
    ];
  }
  if (slot === 'move') {
    // Fire ring shatter.
    return [
      noise(2200, 700, 0.26, 0.2, { attack: 0.004 }),
      noise(3800, 2400, 0.14, 0.1, { filter: 'highpass', attack: 0.003 }),
      tone('sawtooth', 200, 58, 0.24, 0.14, { attack: 0.004 }),
      crackle(8, 0.26, 0.1, 4200, 1800, { optional: true }),
    ];
  }
  // Flame whip impact.
  return [
    noise(2400, 800, 0.2, 0.2, { attack: 0.004 }),
    noise(420, 260, 0.22, 0.14, { filter: 'lowpass', attack: 0.006 }),
    tone('sawtooth', 180, 70, 0.18, 0.1, { attack: 0.004 }),
    crackle(6, 0.22, 0.1, 4000, 1500, { optional: true }),
  ];
}

function waterCue(slot: PowerSlot, stage: ElementStage): ElementLayer[] {
  if (stage === 'windup') {
    // Bubbly swirl charge.
    return [
      noise(480, 1100, 0.9, 0.09, { attack: 0.16, tremolo: { rate: 8, depth: 0.4 } }),
      tone('sine', 300, 520, 0.9, 0.06, { attack: 0.15, vibrato: { rate: 11, depth: 26 } }),
      noise(1600, 2600, 0.6, 0.04, { q: 2.4, when: 0.1, optional: true }),
      tone('sine', 620, 880, 0.3, 0.035, { when: 0.35, attack: 0.02, optional: true }),
    ];
  }
  if (stage === 'cast') {
    if (slot === 'light') {
      // Water crescent: splashy slash.
      return [
        noise(1100, 2500, 0.34, 0.18, { attack: 0.04 }),
        noise(3200, 4200, 0.16, 0.07, { filter: 'highpass', attack: 0.02, optional: true }),
        tone('sine', 480, 220, 0.28, 0.11, { attack: 0.03 }),
      ];
    }
    if (slot === 'heavy') {
      // Swirling orb: rushing bubbly swirl.
      return [
        noise(420, 1200, 0.4, 0.19, { attack: 0.05, tremolo: { rate: 9, depth: 0.35 } }),
        tone('sine', 260, 540, 0.36, 0.1, { attack: 0.05, vibrato: { rate: 10, depth: 24 } }),
        noise(1800, 3000, 0.22, 0.06, { q: 2, optional: true }),
      ];
    }
    // Tidal wave gather.
    return [
      noise(220, 900, 0.55, 0.22, { filter: 'lowpass', attack: 0.12 }),
      noise(800, 2200, 0.45, 0.13, { attack: 0.1 }),
      tone('sine', 150, 80, 0.42, 0.15, { attack: 0.08 }),
    ];
  }
  if (stage === 'travel') {
    if (slot === 'light') {
      return [noise(1400, 2600, 0.32, 0.11, { attack: 0.04, tremolo: { rate: 7, depth: 0.3 } })];
    }
    if (slot === 'heavy') {
      // Swirling orb flight.
      return [
        noise(600, 1500, 0.45, 0.12, { attack: 0.06, tremolo: { rate: 8, depth: 0.4 } }),
        tone('sine', 360, 480, 0.4, 0.045, { attack: 0.06, vibrato: { rate: 12, depth: 28 }, optional: true }),
      ];
    }
    // Tide rolling in.
    return [
      noise(280, 1100, 0.55, 0.14, { filter: 'lowpass', attack: 0.1 }),
      noise(1200, 2400, 0.4, 0.08, { attack: 0.08, optional: true }),
    ];
  }
  if (slot === 'heavy') {
    // Heavy wave crash.
    return [
      noise(700, 180, 0.6, 0.28, { filter: 'lowpass', attack: 0.006 }),
      noise(2400, 900, 0.34, 0.19, { attack: 0.005 }),
      tone('sine', 190, 56, 0.32, 0.18, { attack: 0.005 }),
      noise(3600, 2600, 0.16, 0.08, { filter: 'highpass', optional: true }),
    ];
  }
  if (slot === 'move') {
    // Tidal wave crash — biggest water hit.
    return [
      noise(520, 140, 0.85, 0.3, { filter: 'lowpass', attack: 0.008 }),
      noise(2800, 700, 0.5, 0.22, { attack: 0.006 }),
      tone('sine', 160, 46, 0.5, 0.2, { attack: 0.006 }),
      noise(4200, 3000, 0.2, 0.09, { filter: 'highpass', optional: true }),
    ];
  }
  // Water crescent splash impact.
  return [
    noise(2000, 700, 0.2, 0.19, { attack: 0.004 }),
    tone('sine', 340, 140, 0.16, 0.12, { attack: 0.004 }),
    noise(3600, 2800, 0.1, 0.07, { filter: 'highpass', optional: true }),
  ];
}

function earthCue(slot: PowerSlot, stage: ElementStage): ElementLayer[] {
  if (stage === 'windup') {
    // Grinding stone charge with a sub rumble.
    return [
      noise(150, 260, 0.9, 0.09, { filter: 'lowpass', attack: 0.18 }),
      noise(280, 420, 0.85, 0.06, { q: 2.6, attack: 0.15, tremolo: { rate: 9, depth: 0.5 } }),
      tone('sine', 54, 74, 0.85, 0.07, { attack: 0.16 }),
      crackle(8, 0.85, 0.05, 900, 500, { q: 2, optional: true }),
    ];
  }
  if (stage === 'cast') {
    if (slot === 'light') {
      // Rock ring: stone rumble + crack transient.
      return [
        noise(200, 320, 0.3, 0.18, { filter: 'lowpass', attack: 0.02 }),
        tone('sine', 100, 46, 0.26, 0.17, { attack: 0.02 }),
        noise(1100, 700, 0.12, 0.1, { q: 2, attack: 0.004 }),
      ];
    }
    if (slot === 'heavy') {
      // Boulder launch: grinding heave under a low thud.
      return [
        noise(170, 360, 0.38, 0.2, { filter: 'lowpass', attack: 0.03 }),
        noise(320, 520, 0.34, 0.09, { q: 2.4, attack: 0.05, tremolo: { rate: 8, depth: 0.4 } }),
        tone('sine', 78, 38, 0.34, 0.19, { attack: 0.015 }),
        crackle(7, 0.34, 0.07, 850, 450, { q: 2, optional: true }),
      ];
    }
    // Earth spike erupting.
    return [
      noise(140, 380, 0.36, 0.2, { filter: 'lowpass', attack: 0.04 }),
      noise(900, 1500, 0.14, 0.11, { q: 2.4, when: 0.06 }),
      tone('sine', 70, 140, 0.34, 0.17, { attack: 0.03 }),
    ];
  }
  if (stage === 'travel') {
    if (slot === 'light') {
      return [
        noise(240, 420, 0.4, 0.12, { filter: 'lowpass', attack: 0.06, tremolo: { rate: 12, depth: 0.3 } }),
        noise(700, 1100, 0.25, 0.05, { q: 2.4, optional: true }),
      ];
    }
    if (slot === 'heavy') {
      // Grinding boulder roll.
      return [
        noise(160, 300, 0.5, 0.13, { filter: 'lowpass', attack: 0.06 }),
        noise(300, 520, 0.5, 0.1, { q: 2.8, attack: 0.06, tremolo: { rate: 11, depth: 0.55 } }),
        tone('sine', 62, 48, 0.45, 0.08, { attack: 0.06, optional: true }),
      ];
    }
    // Spike tearing along the ground.
    return [
      noise(120, 340, 0.5, 0.13, { filter: 'lowpass', attack: 0.08 }),
      noise(260, 480, 0.42, 0.08, { q: 2.6, attack: 0.08, tremolo: { rate: 13, depth: 0.45 }, optional: true }),
    ];
  }
  if (slot === 'heavy') {
    // Thudding pillar burst.
    return [
      noise(130, 46, 0.42, 0.31, { filter: 'lowpass', attack: 0.005 }),
      tone('sine', 116, 34, 0.36, 0.28, { attack: 0.005 }),
      noise(1100, 500, 0.18, 0.16, { q: 1.6, attack: 0.003 }),
      crackle(10, 0.34, 0.1, 950, 600, { q: 2, optional: true }),
    ];
  }
  if (slot === 'move') {
    // Earth spike pillar burst with a sharp crack.
    return [
      noise(120, 44, 0.46, 0.3, { filter: 'lowpass', attack: 0.006 }),
      tone('sine', 104, 32, 0.4, 0.27, { attack: 0.006 }),
      noise(1300, 600, 0.16, 0.15, { q: 1.8, attack: 0.003 }),
      noise(2400, 1800, 0.09, 0.09, { filter: 'highpass', attack: 0.002, optional: true }),
      crackle(12, 0.36, 0.1, 1000, 700, { q: 2, optional: true }),
    ];
  }
  // Rock ring impact: crack/shatter transient over a low thud.
  return [
    noise(220, 110, 0.24, 0.22, { filter: 'lowpass', attack: 0.004 }),
    noise(1500, 700, 0.14, 0.16, { q: 2, attack: 0.003 }),
    tone('sine', 170, 52, 0.2, 0.16, { attack: 0.004 }),
    crackle(6, 0.2, 0.09, 1100, 700, { q: 2, optional: true }),
  ];
}

/** Pure cue table: layers for one element/slot/stage (no WebAudio nodes touched). */
export function cueLayers(element: ElementId, slot: PowerSlot, stage: ElementStage): ElementLayer[] {
  switch (element) {
    case 'wind':
      return windCue(slot, stage);
    case 'fire':
      return fireCue(slot, stage);
    case 'water':
      return waterCue(slot, stage);
    case 'earth':
      return earthCue(slot, stage);
  }
}

export interface ElementAudioEnv {
  ctx: AudioContext;
  bus: AudioNode;
  noiseBuffer: AudioBuffer;
  busy: boolean;
  now: number;
  track: (nodes: number) => void;
}

function renderNoise(env: ElementAudioEnv, layer: NoiseLayer, gain: number, t: number): void {
  const { ctx, bus, noiseBuffer } = env;
  env.track(3);
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer;
  src.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = layer.filter;
  filter.Q.value = layer.q;
  filter.frequency.setValueAtTime(Math.max(20, layer.freq), t);
  filter.frequency.exponentialRampToValueAtTime(Math.max(20, layer.freqEnd), t + layer.duration);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(gain, t + layer.attack);
  if (layer.tremolo) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = layer.tremolo.rate;
    const depth = ctx.createGain();
    depth.gain.value = gain * layer.tremolo.depth * 0.5;
    lfo.connect(depth);
    depth.connect(g.gain);
    lfo.start(t);
    lfo.stop(t + layer.duration + 0.03);
    env.track(2);
  }
  g.gain.exponentialRampToValueAtTime(0.0001, t + layer.duration);
  src.connect(filter);
  filter.connect(g);
  g.connect(bus);
  src.start(t, Math.random() * 0.5);
  src.stop(t + layer.duration + 0.03);
}

function renderTone(env: ElementAudioEnv, layer: ToneLayer, gain: number, t: number): void {
  const { ctx, bus } = env;
  env.track(2);
  const osc = ctx.createOscillator();
  osc.type = layer.osc;
  osc.frequency.setValueAtTime(Math.max(20, layer.freq), t);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, layer.freqEnd), t + layer.duration);
  if (layer.vibrato) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = layer.vibrato.rate;
    const depth = ctx.createGain();
    depth.gain.value = layer.vibrato.depth;
    lfo.connect(depth);
    depth.connect(osc.frequency);
    lfo.start(t);
    lfo.stop(t + layer.duration + 0.04);
    env.track(1);
  }
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(gain, t + layer.attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + layer.duration);
  osc.connect(g);
  g.connect(bus);
  osc.start(t);
  osc.stop(t + layer.duration + 0.04);
}

function renderCrackle(env: ElementAudioEnv, layer: CrackleLayer, gain: number, t0: number): void {
  const { ctx, bus, noiseBuffer } = env;
  env.track(layer.count + 2);
  const start = t0 + layer.when;
  const step = layer.duration / layer.count;
  for (let i = 0; i < layer.count; i++) {
    const t = start + i * step + Math.random() * step * 0.6;
    const tick = 0.012 + Math.random() * 0.016;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = layer.filter;
    filter.frequency.value = Math.max(60, layer.freq + (Math.random() * 2 - 1) * layer.spread);
    filter.Q.value = layer.q;
    const g = ctx.createGain();
    const amp = gain * (0.55 + Math.random() * 0.45);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(amp, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + tick);
    src.connect(filter);
    filter.connect(g);
    g.connect(bus);
    src.start(t, Math.random() * 0.5);
    src.stop(t + tick + 0.02);
  }
}

/** Render a cue's layers into the provided WebAudio env (drops optional layers under load). */
export function renderCue(env: ElementAudioEnv, layers: ElementLayer[], delay = 0, charge = 0.35): void {
  const t0 = env.ctx.currentTime + Math.max(0, delay);
  const scale = cueScale(charge);
  for (const layer of layers) {
    if (layer.optional && env.busy) continue;
    const gain = Math.min(MAX_CUE_GAIN, layer.gain * scale);
    if (layer.kind === 'noise') renderNoise(env, layer, gain, t0 + layer.when);
    else if (layer.kind === 'tone') renderTone(env, layer, gain, t0 + layer.when);
    else renderCrackle(env, layer, gain, t0);
  }
}

/** Per-attack elemental cue player with per-cue rate limiting. */
export class ElementCuePlayer {
  private readonly lastAt = new Map<string, number>();

  play(
    env: ElementAudioEnv,
    element: ElementId,
    slot: PowerSlot,
    stage: ElementStage,
    opts: ElementAudioOpts = {},
  ): boolean {
    if (!admitCue(this.lastAt, `${element}:${slot}:${stage}`, env.now, CUE_MIN_GAP[stage])) return false;
    renderCue(env, cueLayers(element, slot, stage), opts.delay ?? 0, opts.charge ?? 0.35);
    return true;
  }
}
