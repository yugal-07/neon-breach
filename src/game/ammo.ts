import {
  AMMO,
  AMMO_BLADE_BONUS,
  AMMO_BUNDLE_BOSS,
  AMMO_DROP_CHANCE,
  AMMO_PITY_KILLS,
  AMMO_TYPES,
  AMMO_WEIGHT_FLOOR,
  type AmmoType,
} from './constants';

export type AmmoKind = keyof typeof AMMO_DROP_CHANCE;

export interface AmmoDrop {
  type: AmmoType;
  bundles: number;
}

/** Narrow reserve interface injected into the weapon view-model. */
export interface AmmoSource {
  get(type: AmmoType): number;
  take(type: AmmoType, n: number): number;
}

const freshReserves = (): Record<AmmoType, number> => ({
  ink: AMMO.ink.start,
  powder: AMMO.powder.start,
  arrow: AMMO.arrow.start,
});

/** Rounds moved from reserve into a magazine on a completed reload. */
export function reloadRounds(mag: number, ammo: number, reserve: number): number {
  return Math.max(0, Math.min(Math.max(0, mag - ammo), Math.max(0, reserve)));
}

/** Tracks one magazine reload. Reserve is only taken on complete(); cancel() leaves it untouched. */
export class ReloadTransaction {
  private type: AmmoType | null = null;

  get active(): boolean {
    return this.type !== null;
  }

  start(type: AmmoType, mag: number, ammo: number, store: AmmoSource): boolean {
    if (this.type !== null || ammo >= mag || store.get(type) <= 0) return false;
    this.type = type;
    return true;
  }

  /** Switching weapons or resetting cancels; no reserve rounds are spent. */
  cancel(): void {
    this.type = null;
  }

  complete(mag: number, ammo: number, store: AmmoSource): { ammo: number; taken: number } {
    const type = this.type;
    this.type = null;
    if (!type) return { ammo, taken: 0 };
    const want = reloadRounds(mag, ammo, store.get(type));
    const taken = store.take(type, want);
    return { ammo: Math.min(mag, ammo + taken), taken };
  }
}

/** Reserve ammo for the three gun types. No Three.js or DOM dependency. */
export class AmmoStore {
  private reserves: Record<AmmoType, number> = freshReserves();

  reset(): void {
    this.reserves = freshReserves();
  }

  get(type: AmmoType): number {
    return this.reserves[type];
  }

  /** Add reserve ammo up to the cap. Returns the amount accepted. */
  add(type: AmmoType, n: number): number {
    if (!Number.isFinite(n) || n <= 0) return 0;
    const cur = this.reserves[type];
    const next = Math.min(AMMO[type].max, cur + Math.floor(n));
    this.reserves[type] = next;
    return next - cur;
  }

  /** Remove reserve ammo. Returns the amount actually taken. */
  take(type: AmmoType, n: number): number {
    if (!Number.isFinite(n) || n <= 0) return 0;
    const cur = this.reserves[type];
    const taken = Math.min(cur, Math.floor(n));
    this.reserves[type] = cur - taken;
    return taken;
  }

  /** Raise a reserve to at least n (clamped to the cap). Returns the amount added. */
  floor(type: AmmoType, n: number): number {
    if (!Number.isFinite(n)) return 0;
    const target = Math.max(0, Math.min(AMMO[type].max, Math.floor(n)));
    const cur = this.reserves[type];
    if (cur >= target) return 0;
    this.reserves[type] = target;
    return target - cur;
  }

  snapshot(): Record<AmmoType, number> {
    return { ...this.reserves };
  }
}

/**
 * Decide an ammo drop for one kill.
 * - Brutes always drop two bundles of every type.
 * - Pity forces a drop after four dry kills.
 * - Blade kills add 20 percentage points (capped at 100%).
 * - A normal drop picks one type weighted by how empty its reserve is, floor 0.1.
 */
export function rollAmmoDrop(
  kind: AmmoKind,
  reserves: Record<AmmoType, number>,
  killsSinceDrop: number,
  byBlade: boolean,
  rng: () => number = Math.random,
): AmmoDrop[] {
  if (kind === 'brute') {
    return AMMO_TYPES.map((type) => ({ type, bundles: AMMO_BUNDLE_BOSS }));
  }
  let chance: number = AMMO_DROP_CHANCE[kind] ?? 0;
  if (byBlade) chance += AMMO_BLADE_BONUS;
  if (killsSinceDrop >= AMMO_PITY_KILLS) chance = 1;
  chance = Math.min(1, Math.max(0, chance));
  if (rng() >= chance) return [];

  const weights = AMMO_TYPES.map((type) => Math.max(AMMO_WEIGHT_FLOOR, 1 - reserves[type] / AMMO[type].max));
  const total = weights.reduce((a, b) => a + b, 0);
  let roll = rng() * total;
  let picked: AmmoType = 'ink';
  for (let i = 0; i < AMMO_TYPES.length; i++) {
    roll -= weights[i]!;
    if (roll < 0) {
      picked = AMMO_TYPES[i]!;
      break;
    }
    picked = AMMO_TYPES[i]!;
  }
  return [{ type: picked, bundles: 1 }];
}
