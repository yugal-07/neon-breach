import { DUEL } from '../constants';
import { clamp } from '../utils';
import {
  canCast,
  createStatus,
  isFrozen,
  stepStatus,
  statusMoveFactor,
  type DuelAttackSlot,
  type ElementId,
  type StatusState,
} from './powers';

/**
 * Shared combat state for the player and every master: health, energy, posture,
 * the current action and the blade combo. Pure logic (no DOM, no Three.js).
 *
 * Yaw convention matches the rest of the game: forward = (-sin(yaw), -cos(yaw)).
 */
export type ActionKind = 'idle' | 'attack' | 'dodge' | 'cast' | 'stagger' | 'kneel' | 'dead';

export interface FighterConfig {
  id: string;
  maxHp: number;
  maxPosture?: number;
  maxEnergy?: number;
  energyRegen?: number;
  energyDelay?: number;
  canKneel?: boolean;
  big?: boolean;
  /** Collision radius in metres. */
  radius?: number;
  /** Body height in metres (camera and hit checks use this). */
  height?: number;
}

export interface Fighter {
  id: string;
  x: number;
  z: number;
  y: number;
  vy: number;
  onGround: boolean;
  yaw: number;
  radius: number;
  height: number;
  hp: number;
  maxHp: number;
  energy: number;
  maxEnergy: number;
  energyRegen: number;
  energyDelay: number;
  energyDelayT: number;
  posture: number;
  maxPosture: number;
  postureIdle: number;
  canKneel: boolean;
  big: boolean;
  dead: boolean;
  guarding: boolean;
  guardAge: number;
  invuln: number;
  dodgeCd: number;
  dodgeT: number;
  dodgeDirX: number;
  dodgeDirZ: number;
  action: ActionKind;
  actionT: number;
  actionDur: number;
  attackIndex: number;
  attackHitT: number;
  attackHitDone: boolean;
  comboIndex: number;
  comboWindow: number;
  castElement: ElementId | null;
  /** Attack slot of the current elemental cast (`light` / `heavy` / `move`), if any. */
  castSlot: DuelAttackSlot | null;
  staggerT: number;
  kneelT: number;
  hitFlash: number;
  status: StatusState;
}

export function createFighter(cfg: FighterConfig): Fighter {
  return {
    id: cfg.id,
    x: 0,
    z: 0,
    y: 0,
    vy: 0,
    onGround: true,
    yaw: 0,
    radius: cfg.radius ?? DUEL.PLAYER.BODY_RADIUS,
    height: cfg.height ?? DUEL.PLAYER.HEIGHT,
    hp: cfg.maxHp,
    maxHp: cfg.maxHp,
    energy: cfg.maxEnergy ?? DUEL.PLAYER.MAX_ENERGY,
    maxEnergy: cfg.maxEnergy ?? DUEL.PLAYER.MAX_ENERGY,
    energyRegen: cfg.energyRegen ?? DUEL.PLAYER.ENERGY_REGEN,
    energyDelay: cfg.energyDelay ?? DUEL.PLAYER.ENERGY_DELAY,
    energyDelayT: 0,
    posture: 0,
    maxPosture: cfg.maxPosture ?? 100,
    postureIdle: 0,
    canKneel: cfg.canKneel ?? false,
    big: cfg.big ?? false,
    dead: false,
    guarding: false,
    guardAge: 0,
    invuln: 0,
    dodgeCd: 0,
    dodgeT: 0,
    dodgeDirX: 0,
    dodgeDirZ: 0,
    action: 'idle',
    actionT: 0,
    actionDur: 0,
    attackIndex: 0,
    attackHitT: 0,
    attackHitDone: true,
    comboIndex: -1,
    comboWindow: 0,
    castElement: null,
    castSlot: null,
    staggerT: 0,
    kneelT: 0,
    hitFlash: 0,
    status: createStatus(),
  };
}

export function resetFighter(f: Fighter, x: number, z: number, yaw: number): void {
  f.x = x;
  f.z = z;
  f.y = 0;
  f.vy = 0;
  f.onGround = true;
  f.yaw = yaw;
  f.hp = f.maxHp;
  f.energy = f.maxEnergy;
  f.energyDelayT = 0;
  f.posture = 0;
  f.postureIdle = 0;
  f.dead = false;
  f.guarding = false;
  f.guardAge = 0;
  f.invuln = 0;
  f.dodgeCd = 0;
  f.dodgeT = 0;
  f.action = 'idle';
  f.actionT = 0;
  f.actionDur = 0;
  f.attackHitT = 0;
  f.attackHitDone = true;
  f.comboIndex = -1;
  f.comboWindow = 0;
  f.castElement = null;
  f.castSlot = null;
  f.staggerT = 0;
  f.kneelT = 0;
  f.hitFlash = 0;
  f.status = createStatus();
}

/** True when the fighter can start a new action now. */
export function canAct(f: Fighter): boolean {
  if (f.dead) return false;
  if (f.action === 'attack' || f.action === 'dodge' || f.action === 'cast') return false;
  if (f.action === 'stagger' || f.action === 'kneel') return false;
  if (isFrozen(f.status)) return false;
  return true;
}

/** Angular difference in radians between the fighter's facing and a world point. */
export function yawToTarget(f: Fighter, x: number, z: number): number {
  return Math.atan2(-(x - f.x), -(z - f.z));
}

export function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** True when the world point is inside the fighter's guard arc. */
export function inGuardArc(f: Fighter, fromX: number, fromZ: number, arcDeg = DUEL.GUARD.ARC_DEG): boolean {
  const diff = angleDiff(yawToTarget(f, fromX, fromZ), f.yaw);
  return Math.abs(diff) <= (arcDeg * Math.PI) / 360;
}

export function startGuard(f: Fighter): boolean {
  if (f.dead || f.kneelT > 0 || f.action === 'stagger' || isFrozen(f.status)) return false;
  if (f.guarding) return true;
  f.guarding = true;
  f.guardAge = 0;
  return true;
}

export function endGuard(f: Fighter): void {
  f.guarding = false;
  f.guardAge = 0;
}

/** Start the next blade swing in the 3-hit combo. Returns false when busy. */
export function startAttack(f: Fighter): boolean {
  if (!canAct(f)) return false;
  const B = DUEL.BLADE;
  const idx = f.comboWindow > 0 && f.comboIndex >= 0 ? (f.comboIndex + 1) % 3 : 0;
  f.comboIndex = idx;
  f.comboWindow = B.COMBO_WINDOW;
  f.attackIndex = idx;
  f.action = 'attack';
  f.actionT = 0;
  f.actionDur = B.SWING;
  f.attackHitT = B.HIT_TIME;
  f.attackHitDone = false;
  f.guarding = false;
  f.guardAge = 0;
  return true;
}

export function attackDamage(index: number): number {
  const combo = DUEL.BLADE.COMBO;
  return combo[clamp(Math.floor(index), 0, combo.length - 1)]!;
}

/** Returns true once per swing when the hit frame arrives. */
export function takeAttackHit(f: Fighter): boolean {
  if (f.action !== 'attack' || f.attackHitDone || f.attackHitT > 0) return false;
  f.attackHitDone = true;
  return true;
}

/** Start an elemental cast. Energy is spent at the start of the wind-up. */
export function startCast(f: Fighter, element: ElementId): boolean {
  if (!canAct(f) || !canCast(element, f.energy)) return false;
  const def = DUEL.POWERS[element];
  f.energy -= def.energy;
  f.energyDelayT = f.energyDelay;
  f.action = 'cast';
  f.actionT = 0;
  f.actionDur = DUEL.CAST.TIME;
  f.castElement = element;
  f.castSlot = null;
  f.guarding = false;
  return true;
}

/**
 * Start one cast from the 3-per-element attack set (duel attack rules). The energy cost
 * and cast lock come from the attack definition; returns false when busy or short on energy.
 */
export function startAttackCast(
  f: Fighter,
  element: ElementId,
  slot: DuelAttackSlot,
  cost: number,
  duration: number,
): boolean {
  if (!canAct(f) || !(cost > 0 ? f.energy >= cost : true)) return false;
  f.energy = Math.max(0, f.energy - cost);
  f.energyDelayT = f.energyDelay;
  f.action = 'cast';
  f.actionT = 0;
  f.actionDur = duration;
  f.castElement = element;
  f.castSlot = slot;
  f.guarding = false;
  return true;
}

/** Start a dodge step in a world-space direction. Returns false when on cooldown or busy. */
export function startDodge(f: Fighter, dirX: number, dirZ: number): boolean {
  if (!canAct(f) || f.dodgeCd > 0) return false;
  const D = DUEL.DODGE;
  const len = Math.hypot(dirX, dirZ);
  f.dodgeDirX = len > 0.001 ? dirX / len : -Math.sin(f.yaw);
  f.dodgeDirZ = len > 0.001 ? dirZ / len : -Math.cos(f.yaw);
  f.dodgeCd = D.COOLDOWN;
  f.dodgeT = D.TIME;
  f.invuln = Math.max(f.invuln, D.INVULN);
  f.action = 'dodge';
  f.actionT = 0;
  f.actionDur = D.TIME;
  f.guarding = false;
  f.guardAge = 0;
  return true;
}

function die(f: Fighter): void {
  f.dead = true;
  f.hp = 0;
  f.action = 'dead';
  f.actionT = 0;
  f.actionDur = 0;
  f.guarding = false;
  f.dodgeT = 0;
}

/** Add posture; fills the bar -> kneel (masters) or stagger. */
export function addPosture(f: Fighter, amount: number): boolean {
  if (f.dead || f.kneelT > 0) return false;
  f.posture = Math.min(f.maxPosture, f.posture + amount);
  f.postureIdle = 0;
  if (f.posture >= f.maxPosture) {
    f.posture = f.maxPosture;
    if (f.canKneel) {
      f.kneelT = DUEL.POSTURE.KNEEL_TIME;
      f.action = 'kneel';
      f.actionT = 0;
      f.actionDur = DUEL.POSTURE.KNEEL_TIME;
      f.guarding = false;
    } else {
      f.staggerT = DUEL.GUARD.BREAK_STAGGER;
      f.action = 'stagger';
      f.actionT = 0;
      f.actionDur = DUEL.GUARD.BREAK_STAGGER;
      f.guarding = false;
    }
    f.attackHitDone = true;
    return true;
  }
  return false;
}

/** Damage only the health pool (burn ticks, void pulse). Returns the damage applied. */
export function applyDamage(f: Fighter, amount: number): number {
  if (f.dead || amount <= 0) return 0;
  const mult = f.kneelT > 0 ? DUEL.POSTURE.KNEEL_DAMAGE_MUL : 1;
  const dmg = amount * mult;
  f.hp = Math.max(0, f.hp - dmg);
  f.hitFlash = 0.16;
  if (f.hp <= 0) die(f);
  return dmg;
}

export interface BladeHitResult {
  outcome: 'miss' | 'hit' | 'immune';
  damage: number;
  postureAdded: number;
  postureBreak: boolean;
}

/** Apply one blade hit from `attacker` (the swing index picks 12/12/22) to `target`. */
export function applyBladeHit(attacker: Fighter, target: Fighter, index = 0): BladeHitResult {
  if (target.dead || attacker.dead) {
    return { outcome: 'immune', damage: 0, postureAdded: 0, postureBreak: false };
  }
  const B = DUEL.BLADE;
  const i = clamp(Math.floor(index), 0, 2);
  const base = attackDamage(i);
  const damage = applyDamage(target, base);
  // A kneeling target already takes double damage; posture does not build while kneeling.
  const postureAdded = target.kneelT > 0 ? 0 : B.POSTURE[i]!;
  const postureBreak = postureAdded > 0 ? addPosture(target, postureAdded) : false;
  return { outcome: 'hit', damage, postureAdded, postureBreak };
}

export type IncomingKind = 'light' | 'heavy';

export interface IncomingAttack {
  /** Damage before guard, posture or growth multipliers. */
  damage: number;
  kind: IncomingKind;
  /** World position of the attacker (for the front arc). */
  fromX: number;
  fromZ: number;
}

export type HitOutcome = 'immune' | 'dodged' | 'parried' | 'blocked' | 'guard-broken' | 'hit';

export interface HitResult {
  outcome: HitOutcome;
  /** Health damage after reductions (already applied to the defender). */
  damage: number;
  /** Energy spent by the defender (block or parry). */
  energyCost: number;
  /** Posture damage the attacker should take (parry only). */
  parryPosture: number;
  /** True when the hit filled the defender's posture bar. */
  postureBreak: boolean;
}

/**
 * Resolve an incoming attack against a defender and apply the result.
 * Heavy attacks cannot be guarded even from the front.
 */
export function resolveIncoming(defender: Fighter, attack: IncomingAttack): HitResult {
  const none = (outcome: HitOutcome, extra: Partial<HitResult> = {}): HitResult => ({
    outcome,
    damage: 0,
    energyCost: 0,
    parryPosture: 0,
    postureBreak: false,
    ...extra,
  });
  if (defender.dead) return none('immune');
  if (defender.invuln > 0 || defender.action === 'dodge') return none('dodged');

  const G = DUEL.GUARD;
  const front = inGuardArc(defender, attack.fromX, attack.fromZ, G.ARC_DEG);
  if (defender.guarding && front && defender.kneelT <= 0) {
    if (attack.kind !== 'heavy') {
      // Parry: guard started within the parry window before the hit.
      if (defender.guardAge <= DUEL.PARRY.WINDOW) {
        const cost = Math.min(defender.energy, DUEL.PARRY.ENERGY_COST);
        defender.energy -= cost;
        defender.energyDelayT = defender.energyDelay;
        return none('parried', { energyCost: cost, parryPosture: DUEL.PARRY.POSTURE });
      }
      const rawCost = G.ENERGY_BASE + attack.damage * G.ENERGY_PER_DAMAGE;
      if (defender.energy >= rawCost) {
        defender.energy -= rawCost;
        defender.energyDelayT = defender.energyDelay;
        const reduced = attack.damage * (1 - G.REDUCTION);
        const applied = applyDamage(defender, reduced);
        defender.postureIdle = 0;
        return none('blocked', { damage: applied, energyCost: rawCost });
      }
      // Guard break: the guard drops, half damage gets through and the defender staggers.
      const spent = defender.energy;
      defender.energy = 0;
      defender.energyDelayT = defender.energyDelay;
      defender.guarding = false;
      defender.guardAge = 0;
      const applied = applyDamage(defender, attack.damage * 0.5);
      if (!defender.dead) {
        defender.staggerT = Math.max(defender.staggerT, G.BREAK_STAGGER);
        defender.action = 'stagger';
        defender.actionT = 0;
        defender.actionDur = G.BREAK_STAGGER;
      }
      return none('guard-broken', { damage: applied, energyCost: spent });
    }
    // Heavy attack: cannot be blocked.
  }

  const applied = applyDamage(defender, attack.damage);
  if (!defender.dead) {
    defender.guarding = false;
    defender.guardAge = 0;
    defender.attackHitDone = true;
    defender.staggerT = Math.max(defender.staggerT, DUEL.HIT.STUN);
    defender.action = 'stagger';
    defender.actionT = 0;
    defender.actionDur = DUEL.HIT.STUN;
  }
  return none('hit', { damage: applied });
}

export interface StepEvents {
  burnDamage: number;
  died: boolean;
  frozen: boolean;
}

/** Advance timers, energy, status, posture decay and the current action by `dt` seconds. */
export function stepFighter(f: Fighter, dt: number): StepEvents {
  const events: StepEvents = { burnDamage: 0, died: false, frozen: false };
  if (f.dead) {
    f.actionT += dt;
    f.hitFlash = Math.max(0, f.hitFlash - dt);
    return events;
  }
  f.invuln = Math.max(0, f.invuln - dt);
  f.dodgeCd = Math.max(0, f.dodgeCd - dt);
  f.hitFlash = Math.max(0, f.hitFlash - dt);

  const status = stepStatus(f.status, dt);
  if (status.burnDamage > 0) {
    events.burnDamage = applyDamage(f, status.burnDamage);
    if (f.dead) {
      events.died = true;
      return events;
    }
  }
  events.frozen = f.status.freeze > 0;
  if (events.frozen && (f.action === 'attack' || f.action === 'cast' || f.action === 'dodge')) {
    f.action = 'idle';
    f.actionT = 0;
    f.actionDur = 0;
    f.attackHitDone = true;
    f.guarding = false;
  }

  // Energy: regen starts after the delay since the last spend.
  if (f.energyDelayT > 0) f.energyDelayT = Math.max(0, f.energyDelayT - dt);
  else if (f.energy < f.maxEnergy) f.energy = Math.min(f.maxEnergy, f.energy + f.energyRegen * dt);

  if (f.guarding) f.guardAge += dt;

  // Posture decays after a quiet spell. A kneeling fighter keeps a full bar until it stands up.
  if (f.kneelT <= 0) {
    f.postureIdle += dt;
    if (f.postureIdle >= DUEL.POSTURE.DECAY_DELAY && f.posture > 0) {
      f.posture = Math.max(0, f.posture - DUEL.POSTURE.DECAY_RATE * dt);
      if (f.posture <= 0) f.postureIdle = 0;
    }
  }

  if (f.comboWindow > 0 && f.action !== 'attack') {
    f.comboWindow = Math.max(0, f.comboWindow - dt);
    if (f.comboWindow <= 0) f.comboIndex = -1;
  }

  switch (f.action) {
    case 'attack': {
      f.actionT += dt;
      if (f.attackHitT > 0) f.attackHitT = Math.max(0, f.attackHitT - dt);
      if (f.actionT >= f.actionDur) {
        f.action = 'idle';
        f.actionT = 0;
        f.actionDur = 0;
      }
      break;
    }
    case 'cast': {
      f.actionT += dt;
      if (f.actionT >= f.actionDur) {
        f.action = 'idle';
        f.actionT = 0;
        f.actionDur = 0;
        f.castElement = null;
        f.castSlot = null;
      }
      break;
    }
    case 'dodge': {
      f.actionT += dt;
      f.dodgeT = Math.max(0, f.dodgeT - dt);
      if (f.dodgeT <= 0) {
        f.action = 'idle';
        f.actionT = 0;
        f.actionDur = 0;
      }
      break;
    }
    case 'stagger': {
      f.actionT += dt;
      f.staggerT = Math.max(0, f.staggerT - dt);
      if (f.staggerT <= 0) {
        f.action = 'idle';
        f.actionT = 0;
        f.actionDur = 0;
      }
      break;
    }
    case 'kneel': {
      f.actionT += dt;
      f.kneelT = Math.max(0, f.kneelT - dt);
      if (f.kneelT <= 0) {
        f.action = 'idle';
        f.actionT = 0;
        f.actionDur = 0;
        f.posture = 0;
        f.postureIdle = 0;
      }
      break;
    }
    default:
      break;
  }
  return events;
}

/** Current movement speed multiplier from status and guard. */
export function moveSpeedMultiplier(f: Fighter): number {
  let mul = statusMoveFactor(f.status);
  if (f.guarding) mul *= DUEL.PLAYER.GUARD_MOVE_MUL;
  if (f.action === 'attack' || f.action === 'cast') mul *= 0.35;
  if (f.action === 'kneel' || f.action === 'stagger') mul = 0;
  return mul;
}
