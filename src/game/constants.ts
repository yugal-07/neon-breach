export type QualityName = 'ultra' | 'high' | 'turbo';

export interface QualitySettings {
  name: QualityName;
  label: string;
  dprCap: number;
  shadow: number;
  reflW: number;
  reflH: number;
  particleScale: number;
  dust: boolean;
  beams: boolean;
}

export const QUALITY: Record<QualityName, QualitySettings> = {
  ultra: {
    name: 'ultra',
    label: 'ULTRA',
    dprCap: 1.5,
    shadow: 1536,
    reflW: 512,
    reflH: 384,
    particleScale: 1.15,
    dust: true,
    beams: true,
  },
  high: {
    name: 'high',
    label: 'HIGH',
    dprCap: 1.25,
    shadow: 1024,
    reflW: 384,
    reflH: 288,
    particleScale: 0.9,
    dust: true,
    beams: true,
  },
  turbo: {
    name: 'turbo',
    label: 'TURBO',
    dprCap: 1,
    shadow: 512,
    reflW: 192,
    reflH: 144,
    particleScale: 0.55,
    dust: false,
    beams: false,
  },
};

export const ARENA = {
  EYE_HEIGHT: 1.72,
  PLAYER_RADIUS: 0.42,
  PLAYER_HEIGHT: 1.82,
} as const;

/** Open city bounds and player spawn. */
export const WORLD = {
  HALF: 68,
  SPAWN_X: 0,
  SPAWN_Z: 34,
  SPAWN_YAW: 0,
} as const;

export type BeaconState = 'locked' | 'available' | 'active' | 'cleared';

export interface DistrictDef {
  name: string;
  x: number;
  z: number;
  boss: boolean;
}

export type WeaponId = 'pulse' | 'breacher' | 'rail';

export interface WeaponDef {
  id: WeaponId;
  name: string;
  short: string;
  mode: string;
  mag: number;
  damage: number;
  pellets: number;
  critMult: number;
  fireInterval: number;
  reloadTime: number;
  range: number;
  hipSpread: number;
  adsSpread: number;
  moveSpread: number;
  maxBloom: number;
  adsFov: number;
  recoilPitch: number;
  recoilYaw: number;
  auto: boolean;
  pierce: number;
}

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  pulse: {
    id: 'pulse',
    name: 'VK-7 PULSE RIFLE',
    short: 'VK-7',
    mode: 'AUTO',
    mag: 32,
    damage: 26,
    pellets: 1,
    critMult: 2,
    fireInterval: 0.094,
    reloadTime: 1.45,
    range: 130,
    hipSpread: 0.0065,
    adsSpread: 0.0011,
    moveSpread: 0.0075,
    maxBloom: 0.02,
    adsFov: 54,
    recoilPitch: 0.009,
    recoilYaw: 0.0058,
    auto: true,
    pierce: 0,
  },
  breacher: {
    id: 'breacher',
    name: 'BR-12 BREACHER',
    short: 'BR-12',
    mode: 'PUMP',
    mag: 6,
    damage: 13,
    pellets: 8,
    critMult: 1.5,
    fireInterval: 0.66,
    reloadTime: 1.9,
    range: 46,
    hipSpread: 0.052,
    adsSpread: 0.032,
    moveSpread: 0.014,
    maxBloom: 0.03,
    adsFov: 64,
    recoilPitch: 0.038,
    recoilYaw: 0.016,
    auto: false,
    pierce: 0,
  },
  rail: {
    id: 'rail',
    name: 'LR-9 RAIL DRIVER',
    short: 'LR-9',
    mode: 'CHARGE',
    mag: 5,
    damage: 150,
    pellets: 1,
    critMult: 2.2,
    fireInterval: 0.8,
    reloadTime: 1.75,
    range: 200,
    hipSpread: 0.022,
    adsSpread: 0.0004,
    moveSpread: 0.018,
    maxBloom: 0.03,
    adsFov: 34,
    recoilPitch: 0.05,
    recoilYaw: 0.012,
    auto: false,
    pierce: 3,
  },
};

export const WEAPON_ORDER: WeaponId[] = ['pulse', 'breacher', 'rail'];

export const WEAPON = {
  HIP_FOV: 78,
  SPRINT_FOV: 83,
  BASE_SENS: 0.0022,
} as const;

export const DASH = {
  COOLDOWN: 1.5,
  SPEED: 22,
  TIME: 0.17,
  INVULN: 0.24,
} as const;

export const OVERDRIVE = {
  DURATION: 8,
  DAMAGE_MUL: 1.35,
  RATE_MUL: 1.5,
} as const;

export const PLAYER = {
  MAX_HP: 100,
  WALK_SPEED: 6.5,
  SPRINT_SPEED: 9.6,
  ADS_SPEED: 4.2,
  JUMP_VELOCITY: 7.3,
  GRAVITY: 22,
  REGEN_DELAY: 4.5,
  REGEN_RATE: 10,
} as const;

export interface WaveDef {
  name: string;
  sub: string;
  shamblers: number;
  spitters: number;
  crawlers: number;
  brute: number;
  shamblerHp: number;
  spitterHp: number;
  crawlerHp: number;
  bruteHp: number;
  speedMul: number;
  dmgMul: number;
}

export const WAVES: WaveDef[] = [
  {
    name: 'OUTBREAK',
    sub: 'PURGE THE INFECTED',
    shamblers: 9,
    spitters: 0,
    crawlers: 0,
    brute: 0,
    shamblerHp: 42,
    spitterHp: 120,
    crawlerHp: 46,
    bruteHp: 900,
    speedMul: 1.0,
    dmgMul: 1.0,
  },
  {
    name: 'CONTAINMENT LOST',
    sub: 'CRAWLERS IN THE STREETS',
    shamblers: 8,
    spitters: 2,
    crawlers: 2,
    brute: 0,
    shamblerHp: 46,
    spitterHp: 125,
    crawlerHp: 50,
    bruteHp: 900,
    speedMul: 1.0,
    dmgMul: 1.0,
  },
  {
    name: 'DEAD STREETS',
    sub: 'THE HORDE THICKENS',
    shamblers: 10,
    spitters: 3,
    crawlers: 3,
    brute: 0,
    shamblerHp: 50,
    spitterHp: 140,
    crawlerHp: 54,
    bruteHp: 900,
    speedMul: 1.07,
    dmgMul: 1.1,
  },
  {
    name: 'NO QUARTER',
    sub: 'FULL OUTBREAK',
    shamblers: 11,
    spitters: 4,
    crawlers: 4,
    brute: 0,
    shamblerHp: 54,
    spitterHp: 160,
    crawlerHp: 58,
    bruteHp: 900,
    speedMul: 1.14,
    dmgMul: 1.2,
  },
  {
    name: 'THE BRUTE',
    sub: 'AIM FOR THE HEAD',
    shamblers: 8,
    spitters: 2,
    crawlers: 3,
    brute: 1,
    shamblerHp: 56,
    spitterHp: 170,
    crawlerHp: 62,
    bruteHp: 950,
    speedMul: 1.2,
    dmgMul: 1.25,
  },
];

/** District locations on the 4x4 city grid; index matches WAVES. */
export const DISTRICTS: DistrictDef[] = [
  { name: 'NEON QUARTER', x: -17, z: 17, boss: false },
  { name: 'STATIC MARKET', x: -51, z: -17, boss: false },
  { name: 'HELIX YARDS', x: -51, z: -51, boss: false },
  { name: 'GHOST TOWER', x: 17, z: -51, boss: false },
  { name: 'GROUND ZERO', x: 17, z: 17, boss: true },
];

const ENDLESS_NAMES = ['RISING TIDE', 'FRESH GRAVES', 'DEAD HORIZON', 'LAST LIGHT', 'TOTAL BREACH'];

/** Campaign waves 1-5, then scaling procedural waves for Endless Siege. */
export function getWave(index: number, endless: boolean): WaveDef | undefined {
  if (index >= 0 && index < WAVES.length) return WAVES[index];
  if (!endless || index < WAVES.length) return undefined;
  const n = index - (WAVES.length - 1);
  const boss = (index + 1) % 5 === 0;
  const hpS = 1 + n * 0.16;
  return {
    name: ENDLESS_NAMES[(n - 1) % ENDLESS_NAMES.length]!,
    sub: boss ? 'THE BRUTE RETURNS // ENDLESS SIEGE' : 'ENDLESS SIEGE // SURVIVE',
    shamblers: Math.min(16, 8 + Math.floor(n / 2)),
    spitters: Math.min(8, 2 + Math.floor(n / 2)),
    crawlers: Math.min(8, 2 + Math.floor((n + 1) / 3)),
    brute: boss ? 1 : 0,
    shamblerHp: Math.round(56 * hpS),
    spitterHp: Math.round(170 * hpS),
    crawlerHp: Math.round(62 * hpS),
    bruteHp: Math.round(950 * Math.min(2.6, 1 + n * 0.22)),
    speedMul: Math.min(1.5, 1.2 + n * 0.03),
    dmgMul: Math.min(1.9, 1.25 + n * 0.05),
  };
}

export const SCORE = {
  shambler: 100,
  crawler: 175,
  spitter: 250,
  brute: 3000,
  waveBonus: 500,
  critKillMul: 2.0,
} as const;

export const COMBO_WINDOW = 4.6;
export const MAX_COMBO = 10;
export const BEST_KEY = 'neon-breach-best';
export const QUALITY_KEY = 'neon-breach-quality';
export const SENS_KEY = 'neon-breach-sens';
export const VOL_KEY = 'neon-breach-vol';

export const HDR = {
  cyan: [0.18, 1.9, 2.6] as [number, number, number],
  cyanSoft: [0.1, 0.85, 1.2] as [number, number, number],
  amber: [2.9, 1.0, 0.22] as [number, number, number],
  orange: [3.0, 0.75, 0.2] as [number, number, number],
  magenta: [2.3, 0.22, 1.3] as [number, number, number],
  red: [2.6, 0.25, 0.3] as [number, number, number],
  white: [1.3, 1.45, 1.6] as [number, number, number],
};
