import { DUEL } from '../constants';
import { clamp } from '../utils';

/**
 * Enemy decision-making (plan.md section 5 "Brain").
 * Pure logic: the brain only scores options from what the master can observe
 * (distance, line of sight, the player's visible action, own health/posture,
 * cooldowns). It never reads player input. A seeded random source adds variety.
 */
export type BrainOption = 'attack' | 'cast' | 'guard' | 'dodge' | 'flank' | 'retreat';

export const BRAIN_OPTIONS: readonly BrainOption[] = ['attack', 'cast', 'guard', 'dodge', 'flank', 'retreat'];

export type ObservablePlayerAction = 'idle' | 'moving' | 'attacking' | 'guarding' | 'casting' | 'staggered' | 'kneeling' | 'dead';

export interface BrainContext {
  /** Horizontal distance to the player in metres. */
  distance: number;
  /** Own health fraction 0-1. */
  hp01: number;
  /** Own posture fraction 0-1. */
  posture01: number;
  /** Player health fraction 0-1. */
  playerHp01: number;
  /** Player's visible action (animation state), never raw input. */
  playerAction: ObservablePlayerAction;
  /** True while the player is visibly winding up an attack. */
  playerWindup: boolean;
  /** True while the player's guard is visibly raised. */
  playerGuarding: boolean;
  lineOfSight: boolean;
  /** Remaining cooldown in seconds for each option; 0 = ready. */
  cooldowns: Record<BrainOption, number>;
  /** Current master phase (1-3). */
  phase: number;
  /** Moves the master can start right now. */
  hasAttack: boolean;
  hasCast: boolean;
  hasArea: boolean;
  hasCloser: boolean;
  /** Group limit gates: only one melee attack and one cast active at a time. */
  canMelee: boolean;
  canCast: boolean;
  /** Steam cloud hides the arena. */
  steam: boolean;
}

export interface ScoredOption {
  option: BrainOption;
  score: number;
}

export interface BrainDecision {
  option: BrainOption;
  scores: ScoredOption[];
}

/** Reaction delay in seconds, 0.25 to 0.4 (plan.md fair difficulty). */
export function reactionDelay(rng: () => number): number {
  return DUEL.FAIR.REACTION_MIN + clamp(rng(), 0, 1) * (DUEL.FAIR.REACTION_MAX - DUEL.FAIR.REACTION_MIN);
}

/** Aim error in radians, symmetric around zero. */
export function aimError(rng: () => number): number {
  return (clamp(rng(), 0, 1) * 2 - 1) * DUEL.FAIR.AIM_ERROR;
}

export function emptyCooldowns(): Record<BrainOption, number> {
  return { attack: 0, cast: 0, guard: 0, dodge: 0, flank: 0, retreat: 0 };
}

/** Score every option; blocked or impossible options get -1. */
export function scoreOptions(ctx: BrainContext, rng: () => number): ScoredOption[] {
  const scores: ScoredOption[] = [];
  const rand = (): number => clamp(rng(), 0, 1);
  const playerThreat = ctx.playerAction === 'attacking' || ctx.playerWindup;
  const playerOpen = ctx.playerAction === 'staggered' || ctx.playerAction === 'kneeling';
  const playerDown = ctx.playerAction === 'dead';
  const near = ctx.distance <= 5.5;
  const visibility = ctx.steam ? 0.6 : 1;

  for (const option of BRAIN_OPTIONS) {
    if (ctx.cooldowns[option] > 0 || playerDown) {
      scores.push({ option, score: -1 });
      continue;
    }
    let score = 0;
    switch (option) {
      case 'attack': {
        if (!ctx.hasAttack || !ctx.canMelee || !ctx.lineOfSight) {
          score = -1;
          break;
        }
        score = 28 + clamp((6.5 - ctx.distance) * 7, -12, 26);
        if (near) score += 10;
        if (playerOpen) score += 34;
        if (playerThreat && ctx.distance < 4.5) score -= 14;
        if (ctx.playerGuarding) score -= 14;
        score += ctx.phase >= 2 ? 6 : 0;
        score += rand() * 16;
        break;
      }
      case 'cast': {
        if (!ctx.hasCast || !ctx.canCast || !ctx.lineOfSight) {
          score = -1;
          break;
        }
        score = 26 + (ctx.distance > 6 ? 14 : -4) + (ctx.distance > 24 ? -10 : 0);
        if (ctx.playerGuarding) score += 4;
        if (playerOpen) score += 12;
        if (ctx.steam) score -= 12;
        score += ctx.phase >= 2 ? 5 : 0;
        score += rand() * 18;
        break;
      }
      case 'guard': {
        // Guard matters most when the player swings nearby or the master's posture is high.
        const threatened = playerThreat && ctx.distance < 5.5;
        score = threatened ? 46 : 8;
        if (threatened) score += ctx.posture01 * 22;
        if (ctx.playerAction === 'guarding') score -= 6;
        score += rand() * 12;
        break;
      }
      case 'dodge': {
        const threatened = playerThreat && ctx.distance < 6.5;
        score = threatened ? 50 : 7;
        if (ctx.posture01 > 0.6) score += 8;
        if (ctx.phase >= 2) score += 4;
        score += rand() * 16;
        break;
      }
      case 'flank': {
        if (!ctx.lineOfSight) {
          score = 22 + rand() * 14; // approach when out of sight
          break;
        }
        score = 20 + (ctx.distance > 4 ? 8 : 0);
        if (ctx.playerGuarding) score += 10;
        if (ctx.steam) score += 8;
        score += rand() * 14;
        break;
      }
      case 'retreat': {
        score = 8;
        if (ctx.hp01 < 0.35) score += 24;
        if (ctx.posture01 > 0.7) score += 22;
        if (ctx.distance < 3 && !playerThreat) score += 10;
        score += rand() * 12;
        break;
      }
    }
    scores.push({ option, score: score * (option === 'cast' || option === 'flank' ? visibility : 1) });
  }
  return scores;
}

/** Pick the highest-scoring ready option. Ties break with the random source. */
export function decide(ctx: BrainContext, rng: () => number): BrainDecision {
  const scores = scoreOptions(ctx, rng);
  let best: ScoredOption | null = null;
  for (const s of scores) {
    if (s.score < 0) continue;
    if (!best || s.score > best.score) best = s;
  }
  return { option: best?.option ?? 'flank', scores };
}

/** Small helper: true when the option is usable (score not blocked). */
export function isOptionReady(scores: ScoredOption[], option: BrainOption): boolean {
  const s = scores.find((x) => x.option === option);
  return !!s && s.score >= 0;
}

/**
 * Group limit: only one melee attack and one cast may be active at a time.
 * Shared by every master in a fight.
 */
export class AttackGate {
  private meleeOwner: string | null = null;
  private castOwner: string | null = null;

  get meleeActive(): boolean {
    return this.meleeOwner !== null;
  }
  get castActive(): boolean {
    return this.castOwner !== null;
  }
  get meleeOwnerId(): string | null {
    return this.meleeOwner;
  }
  get castOwnerId(): string | null {
    return this.castOwner;
  }

  tryMelee(id: string): boolean {
    if (this.meleeOwner !== null && this.meleeOwner !== id) return false;
    this.meleeOwner = id;
    return true;
  }

  tryCast(id: string): boolean {
    if (this.castOwner !== null && this.castOwner !== id) return false;
    this.castOwner = id;
    return true;
  }

  /** Release every slot held by `id` (after the move ends, on stagger, kneel or death). */
  release(id: string): void {
    if (this.meleeOwner === id) this.meleeOwner = null;
    if (this.castOwner === id) this.castOwner = null;
  }

  reset(): void {
    this.meleeOwner = null;
    this.castOwner = null;
  }
}

/** Format a short debug line for `?brain=1`. */
export function formatScores(decision: BrainDecision): string {
  const top = [...decision.scores]
    .sort((a, b) => b.score - a.score)
    .map((s) => `${s.option} ${s.score < 0 ? '--' : s.score.toFixed(0)}`)
    .join(' · ');
  return `${decision.option.toUpperCase()} | ${top}`;
}
