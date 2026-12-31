import {
  COMBOS,
  ELEMENT_ORDER,
  ELEMENT_RULES,
  ELEMENTS,
  ENERGY,
  type ElementId,
  type PowerSlot,
  type StatusId,
} from './constants';

export { COMBOS, ELEMENT_ORDER, ELEMENT_RULES, ELEMENTS, ENERGY };
export type { ElementId, PowerSlot, StatusId };

/** Live elemental statuses on one enemy. Timers are seconds; 0 = inactive. */
export interface Statuses {
  wet: number;
  airborne: number;
  burning: number;
  /** Damage per second while burning (base 8; 12 after a wind combo). */
  burnDps: number;
  /** Fractional burn damage carried between ticks. */
  burnAcc: number;
  frozen: number;
  /** Seconds of freeze immunity remaining after a freeze ends. */
  frozenResist: number;
  mud: number;
  staggered: number;
}

export function createStatuses(): Statuses {
  return {
    wet: 0,
    airborne: 0,
    burning: 0,
    burnDps: ELEMENT_RULES.BURN_DPS,
    burnAcc: 0,
    frozen: 0,
    frozenResist: 0,
    mud: 0,
    staggered: 0,
  };
}

export type HitSource = ElementId | 'blade' | 'gun';
export type HitSlot = PowerSlot | 'melee' | 'shot';

export interface HitResult {
  damageMul: number;
  bonus: number;
  added: StatusId[];
  removed: StatusId[];
}

export interface HitOptions {
  /** Shuten-oni: half freeze time, never knocked back. */
  boss?: boolean;
}

function addStatus(result: HitResult, id: StatusId, alreadyActive: boolean): void {
  if (!alreadyActive && !result.added.includes(id)) result.added.push(id);
}

function freezeFor(statuses: Statuses, seconds: number, opts: HitOptions, result: HitResult): void {
  if (statuses.frozenResist > 0 || statuses.frozen > 0) return;
  const dur = seconds * (opts.boss ? ELEMENT_RULES.BOSS_FREEZE_SCALE : 1);
  statuses.frozen = Math.max(statuses.frozen, dur);
  addStatus(result, 'frozen', false);
}

/**
 * Apply one elemental/blade/gun hit to an enemy's statuses and report how the
 * hit interacts with the combo table (plan.md 2.4).
 */
export function applyHit(
  statuses: Statuses,
  id: HitSource,
  slot: HitSlot = 'light',
  opts: HitOptions = {},
): HitResult {
  const result: HitResult = { damageMul: 1, bonus: 0, added: [], removed: [] };
  if (id === 'gun') return result;

  const hadWet = statuses.wet > 0;
  const hadBurning = statuses.burning > 0;
  const hadFrozen = statuses.frozen > 0;

  // Shatter: frozen + Earth or wakizashi.
  if (hadFrozen && (id === 'blade' || id === 'earth')) {
    statuses.frozen = 0;
    statuses.frozenResist = ELEMENT_RULES.FREEZE_RESIST;
    statuses.burnAcc = 0;
    result.damageMul *= COMBOS.frozenShatter.damageMul;
    result.removed.push('frozen');
  }

  // Blades only interact through Shatter; guns already returned above.
  if (id === 'blade') return result;

  switch (id) {
    case 'water': {
      if (hadBurning) {
        statuses.burning = 0;
        statuses.burnDps = ELEMENT_RULES.BURN_DPS;
        statuses.burnAcc = 0;
        result.removed.push('burning');
      }
      addStatus(result, 'wet', hadWet);
      statuses.wet = ELEMENTS.water.statusTime;
      if (slot === 'heavy') {
        const freeze = ELEMENTS.water.heavy.freeze ?? 0;
        if (freeze > 0) freezeFor(statuses, freeze, opts, result);
      }
      break;
    }
    case 'wind': {
      // Wet + Wind heavy = freeze (removes wet).
      if (hadWet && slot === 'heavy') {
        statuses.wet = 0;
        if (!result.removed.includes('wet')) result.removed.push('wet');
        freezeFor(statuses, COMBOS.wetWindHeavy.duration, opts, result);
      }
      // Burning + Wind = burn restarts at 1.5x and spreads (spread handled by caller).
      if (hadBurning) {
        statuses.burning = ELEMENTS.fire.statusTime;
        statuses.burnDps = ELEMENT_RULES.BURN_DPS * COMBOS.burningWind.burnMul;
        statuses.burnAcc = 0;
      }
      addStatus(result, 'airborne', statuses.airborne > 0);
      statuses.airborne = ELEMENTS.wind.statusTime;
      break;
    }
    case 'fire': {
      if (hadWet) {
        // Wet + Fire = steam burst, removes wet (new burning replaces it).
        statuses.wet = 0;
        if (!result.removed.includes('wet')) result.removed.push('wet');
        result.bonus += COMBOS.wetFire.bonus;
      }
      addStatus(result, 'burning', hadBurning && !result.removed.includes('burning'));
      statuses.burning = ELEMENTS.fire.statusTime;
      statuses.burnDps = ELEMENT_RULES.BURN_DPS;
      statuses.burnAcc = 0;
      break;
    }
    case 'earth': {
      // Wet + Earth = mud (wet stays; earth's stagger is added below).
      if (hadWet) {
        addStatus(result, 'mud', statuses.mud > 0);
        statuses.mud = COMBOS.wetEarth.duration;
      }
      addStatus(result, 'staggered', statuses.staggered > 0);
      statuses.staggered = ELEMENTS.earth.statusTime;
      break;
    }
  }
  return result;
}

/**
 * Advance status timers and return the burn damage accumulated this step.
 * After a freeze ends the target resists freezing for 6 s.
 */
export function tick(statuses: Statuses, dt: number): number {
  if (dt <= 0) return 0;
  statuses.wet = Math.max(0, statuses.wet - dt);
  statuses.airborne = Math.max(0, statuses.airborne - dt);
  statuses.mud = Math.max(0, statuses.mud - dt);
  statuses.staggered = Math.max(0, statuses.staggered - dt);

  if (statuses.frozen > 0) {
    statuses.frozen = Math.max(0, statuses.frozen - dt);
    if (statuses.frozen === 0) statuses.frozenResist = ELEMENT_RULES.FREEZE_RESIST;
  } else if (statuses.frozenResist > 0) {
    statuses.frozenResist = Math.max(0, statuses.frozenResist - dt);
  }

  let burnDamage = 0;
  if (statuses.burning > 0) {
    statuses.burning = Math.max(0, statuses.burning - dt);
    statuses.burnAcc += dt * statuses.burnDps;
    if (statuses.burnAcc >= 1) {
      burnDamage = Math.floor(statuses.burnAcc);
      statuses.burnAcc -= burnDamage;
    }
    if (statuses.burning === 0) {
      statuses.burnDps = ELEMENT_RULES.BURN_DPS;
      statuses.burnAcc = 0;
    }
  } else {
    statuses.burnDps = ELEMENT_RULES.BURN_DPS;
    statuses.burnAcc = 0;
  }
  return burnDamage;
}

/** Speed multiplier from freeze/mud (1 = normal). */
export function statusMoveFactor(statuses: Statuses): number {
  if (statuses.frozen > 0) return 0;
  if (statuses.mud > 0) return ELEMENT_RULES.MUD_SLOW;
  return 1;
}

export function isFrozen(statuses: Statuses): boolean {
  return statuses.frozen > 0;
}

export function isStaggered(statuses: Statuses): boolean {
  return statuses.staggered > 0;
}

/** Elements unlocked for a run from saved district progress (or all four in Endless). */
export function unlockedElements(clearedDistricts: number, endless = false): ElementId[] {
  if (endless) return [...ELEMENT_ORDER];
  const n = Math.max(0, Math.floor(clearedDistricts));
  return ELEMENT_ORDER.filter((id) => ELEMENTS[id].unlockDistrict <= n);
}

export interface PowerState {
  unlocked: ElementId[];
  active: ElementId | null;
  energy: number;
  /** Seconds until energy regeneration resumes after a spend. */
  regenDelay: number;
  switchReadyAt: number;
  readyAt: Record<ElementId, Record<PowerSlot, number>>;
}

const emptyReadyAt = (): Record<ElementId, Record<PowerSlot, number>> => ({
  water: { light: 0, heavy: 0, move: 0 },
  wind: { light: 0, heavy: 0, move: 0 },
  fire: { light: 0, heavy: 0, move: 0 },
  earth: { light: 0, heavy: 0, move: 0 },
});

export function createPowerState(unlocked: ElementId[] = ['water']): PowerState {
  const list = unlocked.filter((id) => ELEMENT_ORDER.includes(id));
  const unique = [...new Set(list)];
  return {
    unlocked: unique,
    active: unique[0] ?? null,
    energy: ENERGY.MAX,
    regenDelay: 0,
    switchReadyAt: 0,
    readyAt: emptyReadyAt(),
  };
}

/** Switch the active element. Enforces the unlock list and 1.5 s switch cooldown. */
export function switchElement(state: PowerState, id: ElementId, now: number): boolean {
  if (!state.unlocked.includes(id)) return false;
  if (state.active === id) return false;
  if (now < state.switchReadyAt) return false;
  state.active = id;
  state.switchReadyAt = now + ENERGY.SWITCH_COOLDOWN;
  return true;
}

/** True when the active element can start the given slot now. */
export function canCast(state: PowerState, id: ElementId, slot: PowerSlot, now: number): boolean {
  if (!state.unlocked.includes(id) || state.active !== id) return false;
  if (now < state.readyAt[id][slot]) return false;
  const def = ELEMENTS[id][slot];
  return state.energy >= def.cost;
}

/** Deduct energy and restart the 1 s regen delay. */
export function spendEnergy(state: PowerState, cost: number): boolean {
  if (!Number.isFinite(cost) || cost < 0) return false;
  if (state.energy < cost) return false;
  state.energy -= cost;
  state.regenDelay = ENERGY.REGEN_DELAY;
  return true;
}

/** Refill energy after its delay. Extra dt past the delay counts toward regen. */
export function regenEnergy(state: PowerState, dt: number): void {
  if (dt <= 0) return;
  let active = dt;
  if (state.regenDelay > 0) {
    const consumed = Math.min(state.regenDelay, active);
    state.regenDelay -= consumed;
    active -= consumed;
  }
  if (active > 0) state.energy = Math.min(ENERGY.MAX, state.energy + active * ENERGY.REGEN);
}

/** Restore energy from a blade hit or other source. */
export function restoreEnergy(state: PowerState, amount: number): void {
  if (!Number.isFinite(amount) || amount <= 0) return;
  state.energy = Math.min(ENERGY.MAX, state.energy + amount);
}

/** Validate, spend energy and start the slot cooldown in one call. */
export function castPower(
  state: PowerState,
  id: ElementId,
  slot: PowerSlot,
  now: number,
  cooldownMul = 1,
): boolean {
  if (!canCast(state, id, slot, now)) return false;
  const def = ELEMENTS[id][slot];
  if (!spendEnergy(state, def.cost)) return false;
  state.readyAt[id][slot] = now + def.cooldown / Math.max(0.1, cooldownMul);
  return true;
}
