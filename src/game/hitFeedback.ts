import { ELEMENT_VFX, type ElementId, type PowerSlot } from './constants';

/**
 * Pure hit-feedback planning for elemental impacts on yokai: how much burst,
 * model pop, squash, hop/tumble, knockback, hit-stop and camera nudge each hit
 * earns. No Three.js/DOM here so the tuning stays SSR-testable; effects.ts and
 * enemies.ts consume these numbers.
 */

export type HitWeight = 'light' | 'heavy' | 'move' | 'tick';

export interface ElementHitPlan {
  weight: HitWeight;
  heavy: boolean;
  /** Scale applied to the impact burst and spark counts. */
  burst: number;
  /** Seconds the white-hot model pop takes to fade from 1 to 0. */
  flashTime: number;
  /** Group squash amplitude (fraction of body height) and its duration. */
  squash: number;
  squashTime: number;
  /** Upward visual hop speed (m/s) and lateral tumble rate (rad/s). */
  hop: number;
  tumble: number;
  tumbleTime: number;
  /** Knockback impulse (m/s) away from the caster; 0 = no gameplay displacement. */
  knock: number;
  /** Global hit-stop (s) and directional camera nudge strength. */
  hitStop: number;
  cameraNudge: number;
  /** Whether to splash a ground ring at the target's feet. */
  ring: boolean;
}

export interface HitBurstBudget {
  stars: number;
  slashes: number;
  bolts: number;
  rings: number;
  cores: number;
  sparks: number;
  sizeMul: number;
}

export interface KillBurstBudget {
  stars: number;
  slashes: number;
  rings: number;
  cores: number;
  debris: number;
  ash: number;
  poof: number;
  sizeMul: number;
  ringRadius: number;
}

export interface DebrisProfile {
  /** Primary debris pigment (linear HDR). */
  color: [number, number, number];
  /** Ash / mist / dust pigment. */
  ash: [number, number, number];
  speed: number;
  size: number;
  gravity: number;
  up: number;
  ashGravity: number;
  ashSize: number;
}

export const HIT_FEEDBACK = {
  HOP_GRAVITY: 16,
  /** Minimum seconds between two hit-stop/camera nudges so AoE hits stay readable. */
  NUDGE_GATE: 0.06,
  KILL_HIT_STOP: 0.05,
  KILL_CAMERA_NUDGE: 0.16,
} as const;

interface WeightStyle {
  burst: number;
  flashTime: number;
  squash: number;
  squashTime: number;
  hop: number;
  tumble: number;
  tumbleTime: number;
  knock: number;
  hitStop: number;
  cameraNudge: number;
  ring: boolean;
}

const WEIGHT_STYLE: Record<HitWeight, WeightStyle> = {
  light: {
    burst: 1.0,
    flashTime: 0.11,
    squash: 0.14,
    squashTime: 0.16,
    hop: 0.9,
    tumble: 1.5,
    tumbleTime: 0.2,
    knock: 0,
    hitStop: 0,
    cameraNudge: 0.02,
    ring: false,
  },
  heavy: {
    burst: 1.55,
    flashTime: 0.18,
    squash: 0.24,
    squashTime: 0.22,
    hop: 2.3,
    tumble: 3.4,
    tumbleTime: 0.34,
    knock: 1.6,
    hitStop: 0.045,
    cameraNudge: 0.1,
    ring: true,
  },
  move: {
    burst: 1.35,
    flashTime: 0.16,
    squash: 0.2,
    squashTime: 0.2,
    hop: 1.8,
    tumble: 2.6,
    tumbleTime: 0.28,
    knock: 1.2,
    hitStop: 0.03,
    cameraNudge: 0.075,
    ring: true,
  },
  tick: {
    burst: 0.4,
    flashTime: 0.08,
    squash: 0,
    squashTime: 0.01,
    hop: 0,
    tumble: 0,
    tumbleTime: 0.01,
    knock: 0,
    hitStop: 0,
    cameraNudge: 0,
    ring: false,
  },
};

/**
 * Plan the presentation feedback for one elemental hit.
 * Statuses/combos/knockback rules stay in elements.ts + EnemyManager; this only
 * scales the *feel*: boss hits (Shuten-oni) squash/tumble less and never knock.
 */
export function hitFeedbackPlan(
  slot: PowerSlot,
  opts: { silent?: boolean; crit?: boolean; combo?: boolean; boss?: boolean } = {},
): ElementHitPlan {
  const weight: HitWeight = opts.silent ? 'tick' : slot === 'heavy' ? 'heavy' : slot === 'move' ? 'move' : 'light';
  const base = WEIGHT_STYLE[weight];
  const crit = opts.crit === true;
  const combo = opts.combo === true;
  const boss = opts.boss === true;
  return {
    weight,
    heavy: weight === 'heavy' || weight === 'move',
    burst: base.burst * (crit ? 1.18 : 1) * (combo ? 1.12 : 1),
    flashTime: base.flashTime * (crit ? 1.12 : 1),
    squash: base.squash * (boss ? 0.5 : 1),
    squashTime: base.squashTime,
    hop: base.hop * (boss ? 0.3 : 1),
    tumble: base.tumble * (boss ? 0.4 : 1),
    tumbleTime: base.tumbleTime,
    knock: boss ? 0 : base.knock,
    hitStop: weight === 'tick' ? 0 : base.hitStop + (crit ? 0.01 : 0),
    cameraNudge: base.cameraNudge * (crit ? 1.15 : 1),
    ring: base.ring || combo,
  };
}

/** 0..1 squash envelope: instant compress, quick spring back (t is normalized 0..1). */
export function squashPulse(t: number): number {
  if (t <= 0) return 1;
  if (t >= 1) return 0;
  return Math.pow(1 - t, 1.6);
}

/** 0..1 tumble envelope: quick kick that settles back to zero. */
export function tumblePose(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 0;
  return Math.sin(Math.PI * t) * (1 - t * 0.35);
}

/** White-hot element tint added on top of the struck model for the hit pop. */
export function hitTint(element: ElementId): [number, number, number] {
  const f = ELEMENT_VFX[element].flash;
  const peak = Math.max(f[0], f[1], f[2], 1e-4);
  return [0.9 + (f[0] / peak) * 1.5, 0.9 + (f[1] / peak) * 1.5, 0.9 + (f[2] / peak) * 1.5];
}

function tierOf(vfxTier: number): number {
  return Math.max(0, Math.min(2, Math.round(vfxTier)));
}

/** Pooled impact-quad budget for one elemental hit, gated by the VFX quality tier. */
export function hitBurstBudget(weight: HitWeight, vfxTier: number, crit = false, combo = false): HitBurstBudget {
  const tier = tierOf(vfxTier);
  const juiced = crit || combo;
  if (weight === 'tick') {
    return {
      stars: tier >= 1 ? 1 : 0,
      slashes: 0,
      bolts: 0,
      rings: 0,
      cores: 0,
      sparks: tier >= 1 ? 2 : 1,
      sizeMul: 0.55,
    };
  }
  const heavy = weight === 'heavy' || weight === 'move';
  const stars = heavy ? (tier >= 1 ? 2 : 1) : 1;
  const slashes = heavy ? (tier >= 1 ? 1 : 0) : juiced && tier >= 2 ? 1 : 0;
  const bolts = tier >= 2 ? (heavy ? 2 : 0) + (crit ? 1 : 0) : 0;
  const rings = (heavy || juiced) && tier >= 1 ? 1 : 0;
  const cores = tier >= 2 && (heavy || crit) ? 1 : 0;
  const baseSparks = weight === 'heavy' ? 12 : weight === 'move' ? 10 : 5;
  const sparks = Math.max(1, Math.round(baseSparks * (tier >= 1 ? 1 : 0.5) * (crit ? 1.25 : 1)));
  const sizeMul =
    (weight === 'heavy' ? 1.5 : weight === 'move' ? 1.35 : 1.0) *
    (tier >= 1 ? 1 : 0.85) *
    (crit ? 1.12 : 1) *
    (combo ? 1.08 : 1);
  return { stars, slashes, bolts, rings, cores, sparks, sizeMul };
}

/** Kill-confirmation budget: bigger burst plus element debris, ash and a silhouette poof. */
export function killBurstBudget(vfxTier: number, boss = false): KillBurstBudget {
  const tier = tierOf(vfxTier);
  const scale = boss ? 1.9 : 1.15;
  return {
    stars: tier >= 2 ? 3 : tier >= 1 ? 2 : 1,
    slashes: tier >= 2 ? 2 : tier >= 1 ? 1 : 0,
    rings: tier >= 1 ? 2 : 1,
    cores: tier >= 2 ? 2 : 1,
    debris: tier >= 2 ? 14 : tier >= 1 ? 9 : 5,
    ash: tier >= 2 ? 8 : tier >= 1 ? 5 : 3,
    poof: tier >= 2 ? 9 : tier >= 1 ? 6 : 4,
    sizeMul: scale,
    ringRadius: 2.6 * scale,
  };
}

export const ELEMENT_DEBRIS: Record<ElementId, DebrisProfile> = {
  fire: {
    color: [2.2, 0.95, 0.25],
    ash: [0.12, 0.1, 0.09],
    speed: 6.5,
    size: 0.11,
    gravity: 10,
    up: 0.55,
    ashGravity: -1.4,
    ashSize: 0.14,
  },
  water: {
    color: [1.2, 2.3, 3.2],
    ash: [0.85, 0.95, 1.0],
    speed: 7.5,
    size: 0.11,
    gravity: 13,
    up: 0.6,
    ashGravity: 1.4,
    ashSize: 0.13,
  },
  wind: {
    color: [1.1, 2.4, 1.4],
    ash: [0.8, 1.0, 0.85],
    speed: 8.5,
    size: 0.09,
    gravity: 2.5,
    up: 0.75,
    ashGravity: -0.6,
    ashSize: 0.1,
  },
  earth: {
    color: [1.6, 1.05, 0.42],
    ash: [0.35, 0.28, 0.2],
    speed: 5.2,
    size: 0.13,
    gravity: 16,
    up: 0.45,
    ashGravity: 6.5,
    ashSize: 0.15,
  },
};
