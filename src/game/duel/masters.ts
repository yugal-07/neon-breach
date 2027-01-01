import { DUEL } from '../constants';
import {
  duelAttack,
  duelAttackDamage,
  type DuelAttackDef,
  type DuelAttackShape,
  type DuelAttackSlot,
  type ElementId,
} from './powers';

/**
 * Data for each big master (plan.md section 5). Tuning numbers live here or in
 * constants.ts `DUEL`. Nothing in this file touches the DOM or Three.js.
 */
export type MoveKind = 'combo' | 'heavy' | 'cast' | 'area' | 'closer';

export interface MasterMoveDef {
  id: string;
  name: string;
  kind: MoveKind;
  /** Visible wind-up before the first hit frame (seconds). */
  windup: number;
  /** Damage per hit. Heavy moves use 35-45, light moves 15-20. */
  damage: number;
  /** Number of hits (combo) or projectiles (cast). */
  hits?: number;
  /** Seconds between combo hits. */
  hitInterval?: number;
  /** Reach in metres for melee moves (combo, heavy, closer). */
  range: number;
  /** Horizontal arc in degrees for melee moves. */
  arcDeg?: number;
  /** Area radius in metres (area moves). */
  radius?: number;
  /** Max distance to start an area or cast move. */
  castRange?: number;
  projectileSpeed?: number;
  projectileRadius?: number;
  projectileRange?: number;
  dashSpeed?: number;
  cooldown: number;
  /** 1 = from the start, 2 = added at 60% health, 3 = added at 30% health. */
  unlockPhase: number;
  /** True for heavy attacks: cannot be blocked, must be dodged. */
  heavy?: boolean;
  /** Elemental attack from the duel's 3-per-element set (`light` / `heavy` / `move`). */
  attack?: { element: ElementId; slot: DuelAttackSlot };
}

export interface MasterDef {
  id: string;
  name: string;
  district: number;
  districtName: string;
  /** Body height in metres (plan table). */
  height: number;
  /** Collision radius in metres. */
  radius: number;
  hp: number;
  posture: number;
  style: string;
  element: ElementId;
  /** Number of masters that appear together in the district fight. */
  count: number;
  /** Move speed in metres per second (before phase and status multipliers). */
  moveSpeed: number;
  /** Distance the brain tries to hold from the player. */
  preferredRange: number;
  /** Body colours (hex): robe, armour, accent, element glow. */
  color: number;
  armor: number;
  accent: number;
  glow: number;
  /** Number of phases: 1, 2 or 3. Phase 2 starts at 60% health, phase 3 at 30%. */
  phases: number;
  moves: MasterMoveDef[];
  storyBefore: string;
  storyAfter: string;
  /** Extra note for group fights (which variant each twin/monk/guard uses). */
  roles?: string[];
}

/**
 * Which brain move kind each 3-per-element attack runs as:
 * radial/point area casts (`CYCLONE`, `HOVERING SUN`, `SPIKES`) telegraph as `area`,
 * line/cone/projectile casts as `cast`, and the water ice slide as a `closer` dash.
 */
const SIGNATURE_KIND: Record<DuelAttackShape, MoveKind> = {
  cyclone: 'area',
  orb: 'cast',
  tunnel: 'cast',
  whip: 'cast',
  sun: 'area',
  disc: 'cast',
  arc: 'cast',
  slide: 'closer',
  rock: 'cast',
  spikes: 'area',
  pillar: 'cast',
};

function signatureCastRange(atk: DuelAttackDef): number {
  switch (atk.shape) {
    case 'cyclone':
    case 'pillar':
      return atk.range + 1.5;
    case 'whip':
    case 'arc':
      return atk.range + 1;
    case 'slide':
      return 14;
    default:
      return atk.range;
  }
}

/** One move built from the campaign-style elemental attack set. */
function signatureMove(prefix: string, element: ElementId, slot: DuelAttackSlot): MasterMoveDef {
  const atk = duelAttack(element, slot);
  if (!atk) throw new Error(`no attack for ${element}:${slot}`);
  // The wide water freeze wave counts as an area cast so the water master keeps an area option.
  const kind: MoveKind = atk.shape === 'arc' && atk.heavy ? 'area' : SIGNATURE_KIND[atk.shape];
  const isDash = kind === 'closer';
  const cd = slot === 'heavy' ? atk.cooldown : slot === 'light' ? 4 : 6;
  return {
    id: `${prefix}-${slot}`,
    name: atk.name,
    kind,
    windup: atk.windup,
    damage: duelAttackDamage(atk, 'master'),
    hits: 1,
    range: isDash ? 4.2 : 0,
    arcDeg: isDash ? 100 : atk.arcDeg,
    radius: atk.radius,
    castRange: signatureCastRange(atk),
    dashSpeed: isDash ? atk.speed : undefined,
    cooldown: isDash ? Math.max(8, cd) : cd,
    unlockPhase: 1,
    heavy: atk.heavy,
    attack: { element, slot },
  };
}

/** Melee trio every master keeps alongside its elemental attack set. */
function meleeMoves(prefix: string, names: [string, string, string]): MasterMoveDef[] {
  return [
    {
      id: `${prefix}-combo`,
      name: names[0],
      kind: 'combo',
      windup: 0.55,
      damage: 16,
      hits: 2,
      hitInterval: 0.5,
      range: 4.2,
      arcDeg: 100,
      cooldown: 4.2,
      unlockPhase: 1,
    },
    {
      id: `${prefix}-heavy`,
      name: names[1],
      kind: 'heavy',
      windup: DUEL.FAIR.HEAVY_MIN_WINDUP + 0.05,
      damage: 40,
      range: 4.2,
      arcDeg: 90,
      cooldown: 9,
      unlockPhase: 1,
      heavy: true,
    },
    {
      id: `${prefix}-closer`,
      name: names[2],
      kind: 'closer',
      windup: 0.55,
      damage: 16,
      range: 4.2,
      arcDeg: 100,
      dashSpeed: 15,
      castRange: 14,
      cooldown: 8,
      unlockPhase: 1,
    },
  ];
}

/**
 * Elemental master moveset: melee trio + the same 3-per-element attack set the
 * campaign uses (light / heavy / move) with the duel-side fair wind-ups.
 */
function elementalMoves(prefix: string, element: ElementId, names: [string, string, string]): MasterMoveDef[] {
  return [
    ...meleeMoves(prefix, names),
    signatureMove(prefix, element, 'light'),
    signatureMove(prefix, element, 'heavy'),
    signatureMove(prefix, element, 'move'),
  ];
}

/** Tide Keeper adds two phase moves on top of the shared water set. */
function tideKeeperMoves(): MasterMoveDef[] {
  return [
    ...elementalMoves('tide', 'water', ['TIDE SWEEP', 'CRUSHING WAVE', 'UNDERTOW STEP']),
    {
      id: 'tide-rip',
      name: 'TWIN TIDE',
      kind: 'cast',
      windup: 0.65,
      damage: 15,
      hits: 2,
      projectileSpeed: 13,
      projectileRadius: 0.7,
      projectileRange: 34,
      castRange: 30,
      range: 0,
      cooldown: 7,
      unlockPhase: 2,
    },
    {
      id: 'tide-whirl',
      name: 'MAELSTROM',
      kind: 'combo',
      windup: 0.55,
      damage: 18,
      hits: 3,
      hitInterval: 0.42,
      range: 5,
      arcDeg: 140,
      cooldown: 6,
      unlockPhase: 3,
    },
  ];
}

/** Shared moveset for the void sovereign (no elemental set). */
function genericMoves(prefix: string, names: [string, string, string, string, string]): MasterMoveDef[] {
  return [
    ...meleeMoves(prefix, [names[0], names[1], names[4]]),
    {
      id: `${prefix}-cast`,
      name: names[2],
      kind: 'cast',
      windup: 0.6,
      damage: 16,
      hits: 1,
      projectileSpeed: 14,
      projectileRadius: 0.65,
      projectileRange: 32,
      castRange: 28,
      range: 0,
      cooldown: 5,
      unlockPhase: 1,
    },
    {
      id: `${prefix}-area`,
      name: names[3],
      kind: 'area',
      windup: 1.05,
      damage: 36,
      radius: 4.6,
      castRange: 15,
      range: 0,
      cooldown: 11,
      unlockPhase: 1,
      heavy: true,
    },
  ];
}

export const MASTERS: Record<string, MasterDef> = {
  'tide-keeper': {
    id: 'tide-keeper',
    name: 'TIDE KEEPER',
    district: 1,
    districtName: 'VERMILION BRIDGE',
    height: 2.8,
    radius: 1.1,
    hp: 600,
    posture: 100,
    style: 'Patient, long reach',
    element: 'water',
    count: 1,
    moveSpeed: 2.7,
    preferredRange: 4.0,
    color: 0x27405e,
    armor: 0x5e7f95,
    accent: 0xc8963e,
    glow: 0x35b6d6,
    phases: 3,
    moves: tideKeeperMoves(),
    storyBefore: 'The river keeps what it takes. Ask the Tide Keeper to give it back.',
    storyAfter: 'The tide bows. The bridge remembers its old name: Vermilion.',
  },
  'ember-twins': {
    id: 'ember-twins',
    name: 'EMBER TWINS',
    district: 2,
    districtName: 'LANTERN MARKET',
    height: 2.5,
    radius: 0.95,
    hp: 450,
    posture: 90,
    style: 'One rushes, one casts',
    element: 'fire',
    count: 2,
    moveSpeed: 3.1,
    preferredRange: 3.4,
    color: 0x7c2c1c,
    armor: 0xc8402a,
    accent: 0xc8963e,
    glow: 0xff7a2a,
    phases: 3,
    moves: elementalMoves('ember', 'fire', ['CINDER CUT', 'LANTERN CRUSH', 'FLASHPOINT']),
    storyBefore: 'Two lanterns still burn in the empty market. Both have names.',
    storyAfter: 'The twins lower their lanterns. The market light is warm again.',
    roles: ['rusher', 'caster'],
  },
  'gale-monks': {
    id: 'gale-monks',
    name: 'GALE MONKS',
    district: 3,
    districtName: 'WINDMILL HEIGHTS',
    height: 2.6,
    radius: 0.95,
    hp: 550,
    posture: 100,
    style: 'Circle and leap',
    element: 'wind',
    count: 2,
    moveSpeed: 3.3,
    preferredRange: 5.0,
    color: 0x2f5a52,
    armor: 0x8aa79a,
    accent: 0xe2cfA9,
    glow: 0x9fe3c2,
    phases: 3,
    moves: elementalMoves('gale', 'wind', ['WHIRL KICK', 'SKY BREAKER', 'PEARL LEAP']),
    storyBefore: 'The windmills turn without wind. The monks are already circling.',
    storyAfter: 'The monks land softly. The wind returns to the sails.',
    roles: ['inner', 'outer'],
  },
  'stone-guards': {
    id: 'stone-guards',
    name: 'STONE GUARDS',
    district: 4,
    districtName: 'MOON PAGODA',
    height: 3.0,
    radius: 1.15,
    hp: 500,
    posture: 110,
    style: 'Block, wall, smash',
    element: 'earth',
    count: 3,
    moveSpeed: 2.4,
    preferredRange: 3.8,
    color: 0x4a463c,
    armor: 0x8c8676,
    accent: 0xc8963e,
    glow: 0xd8b56a,
    phases: 3,
    moves: elementalMoves('stone', 'earth', ['SLAB SWEEP', 'MOON QUAKE', 'EARTH RUSH']),
    storyBefore: 'Three stone guards wake beneath the moon. They do not hurry.',
    storyAfter: 'The guards kneel and sleep. The pagoda stands quiet.',
    roles: ['shield', 'wall', 'smash'],
  },
  'ink-sovereign': {
    id: 'ink-sovereign',
    name: 'THE INK SOVEREIGN',
    district: 5,
    districtName: 'GRAND TORII',
    height: 4.0,
    radius: 1.5,
    hp: 1800,
    posture: 140,
    style: 'All elements, 3 phases',
    element: 'void',
    count: 1,
    moveSpeed: 2.8,
    preferredRange: 4.6,
    color: 0x1c1a26,
    armor: 0x3d3552,
    accent: 0xc8402a,
    glow: 0xb46cff,
    phases: 3,
    moves: [
      ...genericMoves('sovereign', ['INK SWEEP', 'CROWN BREAKER', 'VOID LANCE', 'SUMII STORM', 'SHADOW STEP']),
      {
        id: 'sovereign-flood',
        name: 'FIVE-COLOR FLOOD',
        kind: 'area',
        windup: 1.35,
        damage: 44,
        radius: 7,
        castRange: 20,
        range: 0,
        cooldown: 14,
        unlockPhase: 2,
        heavy: true,
      },
      {
        id: 'sovereign-tempest',
        name: 'INK TEMPEST',
        kind: 'cast',
        windup: 0.7,
        damage: 17,
        hits: 5,
        projectileSpeed: 12,
        projectileRadius: 0.85,
        projectileRange: 36,
        castRange: 32,
        range: 0,
        cooldown: 9,
        unlockPhase: 3,
      },
    ],
    storyBefore: 'The last gate is open. The Ink Sovereign has been waiting for a hand to hold the brush.',
    storyAfter: 'The ink drains back into the earth. Akane Province wakes in color.',
  },
};

export const MASTER_ORDER: readonly string[] = [
  'tide-keeper',
  'ember-twins',
  'gale-monks',
  'stone-guards',
  'ink-sovereign',
];

export function getMaster(id: string): MasterDef {
  const def = MASTERS[id];
  if (!def) throw new Error(`unknown master: ${id}`);
  return def;
}

/** Moves a master can use in its current phase (1-3). */
export function availableMoves(def: MasterDef, phase: number): MasterMoveDef[] {
  const p = Math.max(1, Math.min(def.phases, Math.floor(phase)));
  return def.moves.filter((m) => m.unlockPhase <= p);
}

/** Phase for a health value: 1, 2 at 60% health, 3 at 30% health. */
export function phaseForHp(def: MasterDef, hp: number, maxHp: number): number {
  const r = maxHp > 0 ? hp / maxHp : 0;
  if (def.phases >= 3 && r <= 0.3) return 3;
  if (def.phases >= 2 && r <= 0.6) return 2;
  return 1;
}

/** Speed multiplier from the current phase: +10% per extra phase. */
export function phaseSpeedMul(phase: number): number {
  return 1 + DUEL.GROWTH.PHASE_SPEEDUP * (Math.max(1, phase) - 1);
}

/** Damage multiplier from captured districts: +10% per district already captured. */
export function growthDamageMul(capturedDistricts: number): number {
  return 1 + DUEL.GROWTH.DAMAGE_PER_DISTRICT * Math.max(0, capturedDistricts);
}

/** Pause multiplier from captured districts: shorter pauses, never below the floor. */
export function growthPauseMul(capturedDistricts: number): number {
  const raw = 1 - DUEL.GROWTH.PAUSE_PER_DISTRICT * Math.max(0, capturedDistricts);
  return Math.max(DUEL.GROWTH.PAUSE_FLOOR, raw);
}
