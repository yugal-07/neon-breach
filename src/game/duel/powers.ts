import { DUEL, ELEMENTS, type ElementId as CampaignElementId } from '../constants';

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

// ------------------------------------------------------------------ 3-per-element attack sets

/** Attack slots per element, matching the campaign's light / heavy / move buttons. */
export type DuelAttackSlot = 'light' | 'heavy' | 'move';

export const DUEL_ATTACK_SLOTS: readonly DuelAttackSlot[] = ['light', 'heavy', 'move'];

/**
 * Behaviour archetype each duel attack runs. Wind (`CYCLONE`, `VORTEX ORB`, `GALE CANNON`)
 * and fire (`FLAME WHIP`, `HOVERING SUN`, `FIRE RING`) mirror the campaign's signature
 * attacks. Water and earth fall back to the shared beam/area shapes for now — swap their
 * entry in `ATTACK_SHAPES` when their signatures land in `ELEMENTS` / `laserVfx.ts`.
 */
export type DuelAttackShape =
  | 'cyclone'
  | 'orb'
  | 'tunnel'
  | 'whip'
  | 'sun'
  | 'disc'
  | 'arc'
  | 'slide'
  | 'rock'
  | 'spikes'
  | 'pillar';

export interface DuelAttackDef {
  element: CampaignElementId;
  slot: DuelAttackSlot;
  /** Campaign attack name (`CYCLONE`, `VORTEX ORB`, ...). */
  name: string;
  shape: DuelAttackShape;
  /** Energy cost for the caster (campaign `ELEMENTS` cost). */
  energy: number;
  /** Campaign base damage; the duel scales it per side with `duelAttackDamage`. */
  damage: number;
  cooldown: number;
  range: number;
  radius: number;
  arcDeg: number;
  speed: number;
  knockback: number;
  /** Heavy attacks cannot be guarded, only dodged. */
  heavy: boolean;
  /** Master wind-up before the release frame (seconds). */
  windup: number;
  /** Fire sun: hover before the column drops, blast after the mark (seconds). */
  hover: number;
  blast: number;
  /** Time the caster is locked in the cast flourish (seconds). */
  castTime: number;
  /** Water ice-slide duration (seconds). */
  duration: number;
}

const ATTACK_SHAPES: Record<CampaignElementId, Record<DuelAttackSlot, DuelAttackShape>> = {
  wind: { light: 'cyclone', heavy: 'orb', move: 'tunnel' },
  fire: { light: 'whip', heavy: 'sun', move: 'disc' },
  water: { light: 'arc', heavy: 'arc', move: 'slide' },
  earth: { light: 'rock', heavy: 'spikes', move: 'pillar' },
};

/** Fair master wind-ups per slot (`DUEL.FAIR`). */
const ATTACK_WINDUP: Record<DuelAttackSlot, number> = {
  light: DUEL.FAIR.MIN_WINDUP,
  heavy: DUEL.FAIR.HEAVY_MIN_WINDUP,
  move: DUEL.FAIR.MIN_WINDUP + 0.1,
};

/** Player cast animation lock per slot (mirrors the campaign's per-slot cast motion). */
const ATTACK_CAST_TIME: Record<DuelAttackSlot, number> = { light: 0.24, heavy: 0.44, move: 0.3 };

/** Master-side damage per slot, inside the fair bands (light 15-20, heavy 35-45). */
export const MASTER_ATTACK_DAMAGE: Record<DuelAttackSlot, number> = { light: 16, heavy: 40, move: 18 };

/** Fire sun timings, matching the campaign's ORB_HOVER / ORB_BLAST. */
const SUN_HOVER = 0.85;
const SUN_BLAST = 1.0;

function buildAttack(element: CampaignElementId, slot: DuelAttackSlot): DuelAttackDef {
  const spec = ELEMENTS[element][slot];
  const shape = ATTACK_SHAPES[element][slot];
  const radial = shape === 'cyclone';
  return {
    element,
    slot,
    name: spec.name,
    shape,
    energy: spec.cost,
    damage: spec.damage,
    cooldown: spec.cooldown,
    range: spec.range ?? (shape === 'slide' ? 7 : shape === 'pillar' ? 3.2 : 6),
    radius: spec.radius ?? (radial ? (spec.range ?? 4.2) : 1.1),
    arcDeg: spec.arcDeg ?? (radial ? 360 : slot === 'heavy' ? 80 : 60),
    speed: spec.speed ?? 24,
    knockback: spec.knockback ?? (slot === 'heavy' ? 10 : 5),
    heavy: slot === 'heavy',
    windup: ATTACK_WINDUP[slot],
    hover: SUN_HOVER,
    blast: SUN_BLAST,
    castTime: ATTACK_CAST_TIME[slot],
    duration: spec.duration ?? 0.32,
  };
}

function buildAttackSet(element: CampaignElementId): Record<DuelAttackSlot, DuelAttackDef> {
  return {
    light: buildAttack(element, 'light'),
    heavy: buildAttack(element, 'heavy'),
    move: buildAttack(element, 'move'),
  };
}

/** The duel's 3-per-element attack sets (void has no elemental attack set). */
export const DUEL_ATTACKS: Record<ElementId, Record<DuelAttackSlot, DuelAttackDef> | null> = {
  void: null,
  water: buildAttackSet('water'),
  fire: buildAttackSet('fire'),
  wind: buildAttackSet('wind'),
  earth: buildAttackSet('earth'),
};

/** The three elemental attacks of `element` (null for void). */
export function duelAttackSet(element: ElementId): Record<DuelAttackSlot, DuelAttackDef> | null {
  return DUEL_ATTACKS[element] ?? null;
}

/** One attack definition, or null for void / unknown elements. */
export function duelAttack(element: ElementId, slot: DuelAttackSlot): DuelAttackDef | null {
  return DUEL_ATTACKS[element]?.[slot] ?? null;
}

/** Energy cost for one attack slot, or Infinity when the element has no attack set. */
export function attackEnergy(element: ElementId, slot: DuelAttackSlot): number {
  return DUEL_ATTACKS[element]?.[slot].energy ?? Infinity;
}

/** True when `energy` covers one attack slot. */
export function canCastAttack(element: ElementId, slot: DuelAttackSlot, energy: number): boolean {
  const def = DUEL_ATTACKS[element]?.[slot];
  return !!def && energy >= def.energy;
}

/** Damage an attack deals per side: the player uses campaign numbers, masters use fair bands. */
export function duelAttackDamage(def: DuelAttackDef, side: 'player' | 'master'): number {
  return side === 'master' ? MASTER_ATTACK_DAMAGE[def.slot] : def.damage;
}

// ------------------------------------------------------------------ attack hit regions (pure)

/** True when (tx, tz) with body radius `tr` overlaps the circle (cx, cz, radius). */
export function inRadial(cx: number, cz: number, radius: number, tx: number, tz: number, tr = 0): boolean {
  const rr = radius + tr;
  const dx = tx - cx;
  const dz = tz - cz;
  return dx * dx + dz * dz <= rr * rr;
}

/** True when (tx, tz) is inside a forward cone (`arcDeg` full width) from (cx, cz) along (dirX, dirZ). */
export function inCone(
  cx: number,
  cz: number,
  dirX: number,
  dirZ: number,
  range: number,
  arcDeg: number,
  tx: number,
  tz: number,
  tr = 0,
): boolean {
  const dx = tx - cx;
  const dz = tz - cz;
  const dist = Math.hypot(dx, dz);
  if (dist > range + tr) return false;
  const len = Math.hypot(dirX, dirZ);
  if (len < 1e-6) return false;
  if (dist < 1e-4) return true;
  const cos = (dx * dirX + dz * dirZ) / (dist * len);
  const ang = Math.acos(Math.max(-1, Math.min(1, cos)));
  const pad = Math.atan2(tr, Math.max(dist, 0.01));
  return ang <= (arcDeg * Math.PI) / 360 + pad;
}

/** Distance from a point to the ray (origin, dir, length `range`). */
export function rayDistance(
  ox: number,
  oz: number,
  dirX: number,
  dirZ: number,
  range: number,
  tx: number,
  tz: number,
): number {
  const len = Math.hypot(dirX, dirZ);
  if (len < 1e-6) return Math.hypot(tx - ox, tz - oz);
  const nx = dirX / len;
  const nz = dirZ / len;
  const t = Math.max(0, Math.min(range, (tx - ox) * nx + (tz - oz) * nz));
  return Math.hypot(tx - (ox + nx * t), tz - (oz + nz * t));
}

/** True when (tx, tz) overlaps the capsule traced by the ray (piercing tunnel attacks). */
export function inTunnel(
  ox: number,
  oz: number,
  dirX: number,
  dirZ: number,
  range: number,
  radius: number,
  tx: number,
  tz: number,
  tr = 0,
): boolean {
  return rayDistance(ox, oz, dirX, dirZ, range, tx, tz) <= radius + tr;
}
