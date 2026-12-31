import { DUEL } from '../constants';

/**
 * Elemental powers and the status/combo rules. Pure logic: no DOM and no Three.js,
 * so the tests can drive it directly.
 */
export type ElementId = 'void' | 'water' | 'fire' | 'wind' | 'earth';

/** Slot order matches the `1`-`5` power keys. */
export const ELEMENT_ORDER: readonly ElementId[] = ['void', 'water', 'fire', 'wind', 'earth'];

export interface PowerDef {
  element: ElementId;
  name: string;
  move: string;
  energy: number;
  unlockDistrict: number;
  damage: number;
  push: number;
  wallTime?: number;
}

export const POWERS: Record<ElementId, PowerDef> = DUEL.POWERS as unknown as Record<ElementId, PowerDef>;

/** Energy cost for a power, or Infinity when the element is not unlocked yet. */
export function powerEnergy(element: ElementId): number {
  return POWERS[element]?.energy ?? Infinity;
}

/** True when `energy` covers the cost of the power. */
export function canCast(element: ElementId, energy: number): boolean {
  const def = POWERS[element];
  return !!def && energy >= def.energy;
}

/**
 * Elements unlocked after capturing `capturedDistricts` districts (0-4).
 * Void starts unlocked; Water, Fire, Wind and Earth unlock in order at districts 1-4.
 */
export function unlockedPowers(capturedDistricts: number): ElementId[] {
  const n = Math.max(0, Math.min(4, Math.floor(capturedDistricts)));
  return ELEMENT_ORDER.filter((el) => POWERS[el].unlockDistrict <= n);
}

/** Power for a pressed slot key (1-5); null if the slot is empty or locked. */
export function powerForSlot(slot: number, capturedDistricts: number): ElementId | null {
  if (slot < 1 || slot > ELEMENT_ORDER.length) return null;
  const el = ELEMENT_ORDER[slot - 1]!;
  return unlockedPowers(capturedDistricts).includes(el) ? el : null;
}

/** Short-lived elemental status on a fighter. All timers are in seconds. */
export interface StatusState {
  wet: number;
  burn: number;
  burnTick: number;
  freeze: number;
  slow: number;
  steam: number;
  /** How many times this fighter has been frozen (big masters slow instead after the first). */
  frozenCount: number;
}

export function createStatus(): StatusState {
  return { wet: 0, burn: 0, burnTick: 0, freeze: 0, slow: 0, steam: 0, frozenCount: 0 };
}

export type ComboKind = 'freeze' | 'slow' | 'fire-grow' | 'steam';

export interface CastOptions {
  /** Big masters are slowed instead of frozen after the first freeze. */
  big?: boolean;
  /** True when an active fire area is on the field (Wind grows it, Water makes steam). */
  fireActive?: boolean;
}

export interface CastResult {
  /** Damage dealt at once by the cast (not counting burn over time). */
  damage: number;
  /** Combo that triggered, or null. */
  combo: ComboKind | null;
  energySpent: number;
  /** True when the cast was body-blocked by a wall (Earth). */
  wallCreated: boolean;
  statusApplied: string[];
}

/**
 * Apply a cast to a target (or the field). Pure: mutates `target` and `field`
 * (field holds timers for steam/fire/earth wall) and returns what happened.
 *
 * Combo rules (plan.md section 4):
 * - Wet + Wind = frozen 1.2 s; big masters slow instead after the first freeze.
 * - Fire + Wind = the active fire area grows 50%.
 * - Water + Fire = steam cloud hides both sides for 2 s.
 */
export function applyCast(
  element: ElementId,
  target: StatusState,
  field: FieldState,
  opts: CastOptions = {},
): CastResult {
  const def = POWERS[element];
  const out: CastResult = {
    damage: def.damage,
    combo: null,
    energySpent: def.energy,
    wallCreated: false,
    statusApplied: [],
  };
  if (!def) return out;
  const S = DUEL.STATUS;

  if (element === 'void') {
    // Pulse stops a cast only when the target is still winding up; callers handle the interrupt.
    out.statusApplied.push('pushed');
    return out;
  }

  if (element === 'water') {
    if (field.fire > 0) {
      // Water + Fire = steam cloud.
      field.steam = S.STEAM_TIME;
      field.fire = 0;
      field.fireScale = 1;
      target.burn = 0;
      out.combo = 'steam';
      out.statusApplied.push('steam');
      out.damage = 0;
      return out;
    }
    target.wet = S.WET_TIME;
    out.statusApplied.push('wet');
    return out;
  }

  if (element === 'fire') {
    if (target.wet > 0) {
      // Water + Fire = steam cloud.
      target.wet = 0;
      field.steam = S.STEAM_TIME;
      out.combo = 'steam';
      out.statusApplied.push('steam');
      out.damage = 0;
      return out;
    }
    target.burn = S.BURN_TIME;
    target.burnTick = 0;
    field.fire = Math.max(field.fire, S.FIRE_TIME);
    field.fireScale = 1;
    out.statusApplied.push('burn');
    return out;
  }

  if (element === 'wind') {
    if (field.fire > 0) {
      // Fire + Wind = the fire area grows 50%.
      field.fireScale = S.FIRE_GROW;
      field.fire = Math.max(field.fire, S.FIRE_WIND_TIME);
      out.combo = 'fire-grow';
      out.statusApplied.push('fire-grow');
      return out;
    }
    if (target.wet > 0) {
      target.wet = 0;
      if (opts.big && target.frozenCount > 0) {
        target.slow = S.SLOW_TIME;
        out.combo = 'slow';
        out.statusApplied.push('slow');
      } else {
        target.freeze = S.FREEZE_TIME;
        target.frozenCount++;
        out.combo = 'freeze';
        out.statusApplied.push('freeze');
      }
      return out;
    }
    out.statusApplied.push('pushed');
    return out;
  }

  // earth
  field.wall = def.wallTime ?? S.WET_TIME;
  out.wallCreated = true;
  out.statusApplied.push('wall');
  return out;
}

/** Field effects that outlive a single cast (timers in seconds). */
export interface FieldState {
  steam: number;
  fire: number;
  fireScale: number;
  wall: number;
}

export function createField(): FieldState {
  return { steam: 0, fire: 0, fireScale: 1, wall: 0 };
}

export function stepField(field: FieldState, dt: number): void {
  field.steam = Math.max(0, field.steam - dt);
  field.fire = Math.max(0, field.fire - dt);
  if (field.fire <= 0) field.fireScale = 1;
  field.wall = Math.max(0, field.wall - dt);
}

/** Tick status timers and return the burn damage dealt this step. */
export function stepStatus(status: StatusState, dt: number): { burnDamage: number } {
  let burnDamage = 0;
  status.wet = Math.max(0, status.wet - dt);
  status.freeze = Math.max(0, status.freeze - dt);
  status.slow = Math.max(0, status.slow - dt);
  status.steam = Math.max(0, status.steam - dt);
  if (status.burn > 0) {
    const step = Math.min(status.burn, dt);
    status.burn -= step;
    status.burnTick += step * DUEL.STATUS.BURN_DPS;
    if (status.burnTick >= 1) {
      const whole = Math.floor(status.burnTick);
      burnDamage = whole;
      status.burnTick -= whole;
    }
  } else {
    status.burnTick = 0;
  }
  return { burnDamage };
}

/** Movement multiplier from freeze and slow (1 = normal). */
export function statusMoveFactor(status: StatusState): number {
  if (status.freeze > 0) return 0;
  if (status.slow > 0) return DUEL.STATUS.SLOW_FACTOR;
  return 1;
}

/** True when the fighter cannot act (frozen). */
export function isFrozen(status: StatusState): boolean {
  return status.freeze > 0;
}

/** Steam hides both sides: accuracy/scoring helpers use this to cut visibility. */
export function visibilityFactor(field: FieldState, target: StatusState): number {
  return field.steam > 0 || target.steam > 0 ? 0.4 : 1;
}
