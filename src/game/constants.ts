export type QualityName = 'ultra' | 'high' | 'turbo';
export type PostMode = 'hdr' | 'ldr' | 'direct';
export type SkyDetail = 'full' | 'cheap';
export type TextureTier = 'desktop' | 'phone';

export interface QualitySettings {
  name: QualityName;
  label: string;
  dprCap: number;
  shadow: number;
  particleScale: number;
  beams: boolean;
  msaa: number;
  bloom: number;
  post: PostMode;
  enemyShadows: boolean;
  outlines: boolean;
  skyDetail: SkyDetail;
  grass: number;
  corpseCap: number;
  lampLights: number;
  /** Elemental VFX tier: 2 = full (flash frames, arcs, glyphs), 1 = reduced, 0 = minimal (phone turbo). */
  vfx: number;
}

/** Desktop profiles: ULTRA / HIGH visuals stay as designed. */
export const QUALITY: Record<QualityName, QualitySettings> = {
  ultra: {
    name: 'ultra',
    label: 'ULTRA',
    dprCap: 1.5,
    shadow: 1536,
    particleScale: 1.15,
    beams: true,
    msaa: 4,
    bloom: 1.0,
    post: 'hdr',
    enemyShadows: true,
    outlines: true,
    skyDetail: 'full',
    grass: 1,
    corpseCap: 9,
    lampLights: 4,
    vfx: 2,
  },
  high: {
    name: 'high',
    label: 'HIGH',
    dprCap: 1.25,
    shadow: 1024,
    particleScale: 0.9,
    beams: true,
    msaa: 4,
    bloom: 0.75,
    post: 'hdr',
    enemyShadows: true,
    outlines: true,
    skyDetail: 'full',
    grass: 1,
    corpseCap: 9,
    lampLights: 4,
    vfx: 2,
  },
  turbo: {
    name: 'turbo',
    label: 'TURBO',
    dprCap: 1,
    shadow: 512,
    particleScale: 0.55,
    beams: false,
    msaa: 0,
    bloom: 0,
    post: 'hdr',
    enemyShadows: true,
    outlines: true,
    skyDetail: 'full',
    grass: 1,
    corpseCap: 9,
    lampLights: 0,
    vfx: 1,
  },
};

/** Phone overlays layered on top of the base profile whenever touch mode is active. */
export const MOBILE_QUALITY_OVERLAY: Record<QualityName, Partial<QualitySettings>> = {
  ultra: {
    dprCap: 1.25,
    shadow: 1024,
    msaa: 0,
    bloom: 0.8,
    post: 'ldr',
    enemyShadows: true,
    outlines: true,
    skyDetail: 'full',
    grass: 0.8,
    corpseCap: 6,
    lampLights: 4,
    vfx: 2,
  },
  high: {
    dprCap: 1.1,
    shadow: 512,
    msaa: 0,
    bloom: 0.45,
    post: 'ldr',
    enemyShadows: false,
    outlines: true,
    skyDetail: 'cheap',
    grass: 0.5,
    corpseCap: 4,
    particleScale: 0.75,
    lampLights: 2,
    vfx: 1,
  },
  turbo: {
    dprCap: 0.9,
    shadow: 0,
    msaa: 0,
    bloom: 0,
    post: 'direct',
    enemyShadows: false,
    outlines: false,
    skyDetail: 'cheap',
    grass: 0.3,
    corpseCap: 4,
    particleScale: 0.5,
    beams: false,
    lampLights: 0,
    vfx: 0,
  },
};

/** Base + phone overlay (no mutation of the shared tables). */
export function effectiveQuality(name: QualityName, touchMode: boolean): QualitySettings {
  return touchMode ? { ...QUALITY[name], ...MOBILE_QUALITY_OVERLAY[name] } : QUALITY[name];
}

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

export type AmmoType = 'ink' | 'powder' | 'arrow';

/** Reserve ammo tuning per ammo type. Magazines start full; reserve is counted separately. */
export const AMMO: Record<AmmoType, { start: number; max: number; drop: number; label: string }> = {
  ink: { start: 128, max: 256, drop: 24, label: 'INK' },
  powder: { start: 24, max: 42, drop: 5, label: 'POWDER' },
  arrow: { start: 15, max: 30, drop: 4, label: 'ARROWS' },
};
export const AMMO_TYPES: AmmoType[] = ['ink', 'powder', 'arrow'];

/** Ammo drop chances per yokai kind, plus pity/blade/weight tuning. */
export const AMMO_DROP_CHANCE = {
  shambler: 0.35,
  crawler: 0.35,
  spitter: 0.55,
  bloater: 0.6,
  screamer: 0.55,
  brute: 1,
} as const;
export const AMMO_PITY_KILLS = 4;
export const AMMO_BLADE_BONUS = 0.2;
export const AMMO_WEIGHT_FLOOR = 0.1;
export const AMMO_PICKUP_LIFETIME = 30;
export const AMMO_PICKUP_BLINK = 5;
export const AMMO_PICKUP_CAP = 10;
export const AMMO_BUNDLE_BOSS = 2;

export const WAKIZASHI = {
  SWING_INTERVAL: 0.42,
  HIT_TIME: 0.12,
  RANGE: 2.4,
  ARC_DEG: 100,
  WIDE_ARC_DEG: 140,
  TARGETS: 3,
  COMBO_MULT: 1.5,
  COMBO_WINDOW: 1.25,
  HIT_STOP: 0.04,
  KICK: 0.12,
} as const;

export type WeaponId = 'pulse' | 'breacher' | 'rail' | 'wakizashi';

export interface WeaponDef {
  id: WeaponId;
  name: string;
  short: string;
  mode: string;
  kind: 'gun' | 'melee';
  ammoType: AmmoType | null;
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
    name: 'SUMI REPEATER',
    short: 'SUMI',
    mode: 'AUTO',
    kind: 'gun',
    ammoType: 'ink',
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
    name: 'TANEGASHIMA',
    short: 'TANE',
    mode: 'BREAK',
    kind: 'gun',
    ammoType: 'powder',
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
    name: 'HANKYŪ GREATBOW',
    short: 'HANKYŪ',
    mode: 'DRAW',
    kind: 'gun',
    ammoType: 'arrow',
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
  wakizashi: {
    id: 'wakizashi',
    name: 'WAKIZASHI',
    short: 'WAKI',
    mode: 'SLASH',
    kind: 'melee',
    ammoType: null,
    mag: 0,
    damage: 55,
    pellets: 1,
    critMult: 2,
    fireInterval: WAKIZASHI.SWING_INTERVAL,
    reloadTime: 1,
    range: WAKIZASHI.RANGE,
    hipSpread: 0,
    adsSpread: 0,
    moveSpread: 0,
    maxBloom: 0,
    adsFov: 78,
    recoilPitch: 0,
    recoilYaw: 0,
    auto: true,
    pierce: 0,
  },
};

export const WEAPON_ORDER: WeaponId[] = ['pulse', 'breacher', 'rail', 'wakizashi'];

export const WEAPON = {
  HIP_FOV: 78,
  SPRINT_FOV: 83,
  BASE_SENS: 0.0022,
} as const;

/** Touch-only input feel. Kept separate from mouse constants so desktop stays untouched. */
export const TOUCH = {
  /** Radians per CSS px at touch sensitivity 1.0, hip fire. ~150° per 700px swipe. */
  LOOK_BASE: 0.0035,
  LOOK_SENS_MIN: 0.3,
  LOOK_SENS_MAX: 2.5,
  ADS_SENS_DEFAULT: 0.7,
  ADS_SENS_MIN: 0.3,
  ADS_SENS_MAX: 1.5,
  DEADZONE: 0.12,
  SPRINT_FORWARD: 0.85,
  ASSIST_CONE_BODY: 0.06,
  ASSIST_CONE_CRIT: 0.03,
  ASSIST_STRENGTH: 0.35,
  ASSIST_RANGE: 38,
  BTN_SCALE_MIN: 0.85,
  BTN_SCALE_MAX: 1.25,
  BTN_OPACITY_MIN: 0.4,
  BTN_OPACITY_MAX: 1.0,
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
  bloater: number;
  screamer: number;
  brute: number;
  horde: number;
  shamblerHp: number;
  spitterHp: number;
  crawlerHp: number;
  bloaterHp: number;
  screamerHp: number;
  bruteHp: number;
  speedMul: number;
  dmgMul: number;
}

export const WAVES: WaveDef[] = [
  {
    name: 'LANTERNS WAKE',
    sub: 'THE YŌKAI STIR',
    shamblers: 9,
    spitters: 0,
    crawlers: 0,
    bloater: 0,
    screamer: 0,
    brute: 0,
    horde: 0,
    shamblerHp: 42,
    spitterHp: 120,
    crawlerHp: 46,
    bloaterHp: 72,
    screamerHp: 105,
    bruteHp: 900,
    speedMul: 1.0,
    dmgMul: 1.0,
  },
  {
    name: 'BROKEN SEALS',
    sub: 'SHADOWS ON THE ROAD',
    shamblers: 8,
    spitters: 2,
    crawlers: 2,
    bloater: 1,
    screamer: 0,
    brute: 0,
    horde: 4,
    shamblerHp: 46,
    spitterHp: 125,
    crawlerHp: 50,
    bloaterHp: 80,
    screamerHp: 110,
    bruteHp: 900,
    speedMul: 1.0,
    dmgMul: 1.0,
  },
  {
    name: 'NIGHT PARADE',
    sub: 'THE HYAKKI YAKŌ',
    shamblers: 10,
    spitters: 3,
    crawlers: 3,
    bloater: 1,
    screamer: 1,
    brute: 0,
    horde: 5,
    shamblerHp: 50,
    spitterHp: 140,
    crawlerHp: 54,
    bloaterHp: 90,
    screamerHp: 125,
    bruteHp: 900,
    speedMul: 1.07,
    dmgMul: 1.1,
  },
  {
    name: 'CROW STORM',
    sub: 'NOWHERE LEFT TO HIDE',
    shamblers: 11,
    spitters: 4,
    crawlers: 4,
    bloater: 2,
    screamer: 1,
    brute: 0,
    horde: 6,
    shamblerHp: 54,
    spitterHp: 160,
    crawlerHp: 58,
    bloaterHp: 100,
    screamerHp: 140,
    bruteHp: 900,
    speedMul: 1.14,
    dmgMul: 1.2,
  },
  {
    name: 'SHUTEN-ONI',
    sub: 'STRIKE THE HORNED CROWN',
    shamblers: 8,
    spitters: 2,
    crawlers: 3,
    bloater: 2,
    screamer: 1,
    brute: 1,
    horde: 5,
    shamblerHp: 56,
    spitterHp: 170,
    crawlerHp: 62,
    bloaterHp: 110,
    screamerHp: 155,
    bruteHp: 950,
    speedMul: 1.2,
    dmgMul: 1.25,
  },
];

/** District locations on the 4x4 city grid; index matches WAVES. */
export const DISTRICTS: DistrictDef[] = [
  { name: 'VERMILION BRIDGE', x: -17, z: 17, boss: false },
  { name: 'LANTERN MARKET', x: -51, z: -17, boss: false },
  { name: 'WINDMILL HEIGHTS', x: -51, z: -51, boss: false },
  { name: 'MOON PAGODA', x: 17, z: -51, boss: false },
  { name: 'GRAND TORII', x: 17, z: 17, boss: true },
];

const ENDLESS_NAMES = ['RED TIDE', 'NEW LANTERNS', 'INK HORIZON', 'DYING LANTERN', 'ENDLESS NIGHT'];

/** Campaign waves 1-5, then scaling procedural waves for Endless Siege. */
export function getWave(index: number, endless: boolean): WaveDef | undefined {
  if (index >= 0 && index < WAVES.length) return WAVES[index];
  if (!endless || index < WAVES.length) return undefined;
  const n = index - (WAVES.length - 1);
  const boss = (index + 1) % 5 === 0;
  const hpS = 1 + n * 0.16;
  return {
    name: ENDLESS_NAMES[(n - 1) % ENDLESS_NAMES.length]!,
    sub: boss ? 'SHUTEN-ONI RETURNS // ENDLESS SIEGE' : 'ENDLESS NIGHT // SURVIVE',
    shamblers: Math.min(16, 8 + Math.floor(n / 2)),
    spitters: Math.min(8, 2 + Math.floor(n / 2)),
    crawlers: Math.min(8, 2 + Math.floor((n + 1) / 3)),
    bloater: Math.min(4, 1 + Math.floor(n / 2)),
    screamer: Math.min(3, Math.floor(n / 2)),
    brute: boss ? 1 : 0,
    horde: Math.min(6, 4 + Math.floor(n / 3)),
    shamblerHp: Math.round(56 * hpS),
    spitterHp: Math.round(170 * hpS),
    crawlerHp: Math.round(62 * hpS),
    bloaterHp: Math.round(80 * hpS),
    screamerHp: Math.round(120 * hpS),
    bruteHp: Math.round(950 * Math.min(2.6, 1 + n * 0.22)),
    speedMul: Math.min(1.5, 1.2 + n * 0.03),
    dmgMul: Math.min(1.9, 1.25 + n * 0.05),
  };
}

export const SCORE = {
  shambler: 100,
  crawler: 175,
  spitter: 250,
  bloater: 150,
  screamer: 225,
  brute: 3000,
  waveBonus: 500,
  critKillMul: 2.0,
} as const;

export const COMBO_WINDOW = 4.6;
export const MAX_COMBO = 10;
export const BEST_KEY = 'neon-breach-best';
export const BEST_CAMPAIGN_KEY = 'neon-breach-best-campaign';
export const BEST_ENDLESS_KEY = 'neon-breach-best-endless';
export const PROGRESS_KEY = 'neon-breach-progress';
export const QUALITY_KEY = 'neon-breach-quality';
export const SENS_KEY = 'neon-breach-sens';
export const MUSIC_KEY = 'neon-breach-music';
export const SFX_KEY = 'neon-breach-sfx';
export const FOV_KEY = 'neon-breach-fov';
export const INVERT_KEY = 'neon-breach-inverty';
export const SHAKE_KEY = 'neon-breach-shake';
export const TOUCH_MODE_KEY = 'neon-breach-touch-mode';
export const TOUCH_SENS_KEY = 'neon-breach-touch-sens';
export const TOUCH_ADS_SENS_KEY = 'neon-breach-touch-ads-sens';
export const TOUCH_ASSIST_KEY = 'neon-breach-touch-assist';
export const ADS_TOGGLE_KEY = 'neon-breach-ads-toggle';
export const LEFT_FIRE_KEY = 'neon-breach-left-fire';
export const BTN_SCALE_KEY = 'neon-breach-btn-scale';
export const BTN_OPACITY_KEY = 'neon-breach-btn-opacity';
export const TOUCH_ONBOARDED_KEY = 'neon-breach-touch-onboarded';
export const VIEW_MODE_KEY = 'neon-breach-view-mode';

/** Save key for captured districts in the Elemental Duel mode. Do not reuse old save keys. */
export const ELEMENTAL_PROGRESS_KEY = 'neon-breach-elemental-progress';

/**
 * Elemental duel tuning (plan.md sections 3-5). Starting values only; change them here
 * after play tests and note why in the handoff log.
 */
export const DUEL = {
  PLAYER: {
    MAX_HP: 100,
    MAX_ENERGY: 100,
    ENERGY_REGEN: 12,
    ENERGY_DELAY: 1,
    MOVE_SPEED: 6,
    GUARD_MOVE_MUL: 0.38,
    JUMP_VELOCITY: 7.3,
    GRAVITY: 22,
    BODY_RADIUS: 0.42,
    HEIGHT: 1.8,
  },
  BLADE: {
    COMBO: [12, 12, 22] as const,
    SWING: 0.42,
    HIT_TIME: 0.14,
    COMBO_WINDOW: 1.25,
    RANGE: 2.6,
    ARC_DEG: 100,
    WIDE_ARC_DEG: 140,
    POSTURE: [10, 10, 18] as const,
  },
  GUARD: {
    ARC_DEG: 120,
    REDUCTION: 0.8,
    ENERGY_PER_DAMAGE: 1,
    ENERGY_BASE: 2,
    BREAK_STAGGER: 1,
  },
  PARRY: {
    WINDOW: 0.18,
    POSTURE: 35,
    ENERGY_COST: 4,
  },
  DODGE: {
    SPEED: DASH.SPEED,
    TIME: DASH.TIME,
    INVULN: DASH.INVULN,
    COOLDOWN: 1.5,
  },
  POSTURE: {
    KNEEL_TIME: 3,
    KNEEL_DAMAGE_MUL: 2,
    DECAY_DELAY: 2.5,
    DECAY_RATE: 10,
  },
  HIT: {
    STUN: 0.2,
  },
  CAST: {
    TIME: 0.55,
  },
  STATUS: {
    WET_TIME: 4,
    BURN_TIME: 3,
    BURN_DPS: 8,
    FREEZE_TIME: 1.2,
    SLOW_TIME: 2.5,
    SLOW_FACTOR: 0.55,
    STEAM_TIME: 2,
    FIRE_GROW: 1.5,
    FIRE_TIME: 2.5,
    FIRE_WIND_TIME: 1.5,
  },
  POWERS: {
    void: { element: 'void', name: 'VOID PULSE', move: 'PULSE', energy: 20, unlockDistrict: 0, damage: 6, push: 5 },
    water: { element: 'water', name: 'WATER LASH', move: 'LASH', energy: 25, unlockDistrict: 1, damage: 18, push: 1 },
    fire: { element: 'fire', name: 'FIRE BURST', move: 'BURST', energy: 35, unlockDistrict: 2, damage: 30, push: 2 },
    wind: { element: 'wind', name: 'WIND GALE', move: 'GALE', energy: 25, unlockDistrict: 3, damage: 8, push: 9 },
    earth: { element: 'earth', name: 'EARTH WALL', move: 'WALL', energy: 40, unlockDistrict: 4, damage: 0, push: 0, wallTime: 5 },
  },
  FAIR: {
    MIN_WINDUP: 0.5,
    HEAVY_MIN_WINDUP: 0.9,
    LIGHT_MIN: 15,
    LIGHT_MAX: 20,
    HEAVY_MIN: 35,
    HEAVY_MAX: 45,
    REACTION_MIN: 0.25,
    REACTION_MAX: 0.4,
    AIM_ERROR: 0.12,
  },
  GROWTH: {
    DAMAGE_PER_DISTRICT: 0.1,
    PAUSE_PER_DISTRICT: 0.08,
    PAUSE_FLOOR: 0.5,
    PHASE_SPEEDUP: 0.1,
  },
} as const;

// ------------------------------------------------------------------ elemental powers (plan.md)

export type ElementId = 'water' | 'wind' | 'fire' | 'earth';
export type PowerSlot = 'light' | 'heavy' | 'move';
export type StatusId = 'wet' | 'airborne' | 'burning' | 'frozen' | 'mud' | 'staggered';

export interface ElementPowerSpec {
  name: string;
  cost: number;
  damage: number;
  cooldown: number;
  range?: number;
  radius?: number;
  arcDeg?: number;
  speed?: number;
  duration?: number;
  freeze?: number;
  heal?: number;
  knockback?: number;
  lift?: number;
  gravity?: number;
  patchTime?: number;
  pillarHeight?: number;
}

export interface ElementSpec {
  id: ElementId;
  name: string;
  key: string;
  unlockDistrict: number;
  color: number;
  glow: [number, number, number];
  status: StatusId;
  statusTime: number;
  light: ElementPowerSpec;
  heavy: ElementPowerSpec;
  move: ElementPowerSpec;
}

/** Shared energy bar tuning (plan.md 2.2). */
export const ENERGY = {
  MAX: 100,
  REGEN: 8,
  REGEN_DELAY: 1,
  BLADE_RESTORE: 15,
  SWITCH_COOLDOWN: 1.5,
  HOLD_HEAVY: 0.35,
} as const;

export const ELEMENT_ORDER: ElementId[] = ['water', 'wind', 'fire', 'earth'];

/** Element numbers: light / heavy / movement (plan.md 2.3). */
export const ELEMENTS: Record<ElementId, ElementSpec> = {
  water: {
    id: 'water',
    name: 'WATER',
    key: '5',
    unlockDistrict: 0,
    color: 0x5cc8ff,
    glow: [0.25, 1.4, 2.6],
    status: 'wet',
    statusTime: 5,
    light: { name: 'WATER CRESCENT', cost: 8, damage: 32, cooldown: 0.45, range: 7.5, arcDeg: 80 },
    heavy: { name: 'SWIRLING ORB', cost: 35, damage: 55, cooldown: 5.5, range: 16, radius: 2.5, speed: 24, freeze: 2, heal: 10 },
    move: { name: 'TIDAL WAVE', cost: 24, damage: 50, cooldown: 4, range: 16, radius: 3, speed: 20 },
  },
  wind: {
    id: 'wind',
    name: 'WIND',
    key: '6',
    unlockDistrict: 1,
    color: 0xb8f5c8,
    glow: [0.5, 2.0, 1.1],
    status: 'airborne',
    statusTime: 1,
    light: { name: 'CYCLONE', cost: 14, damage: 30, cooldown: 2.2, range: 4.2, arcDeg: 360, knockback: 8 },
    heavy: { name: 'VORTEX ORB', cost: 32, damage: 55, cooldown: 5, range: 16, radius: 2.6, speed: 26 },
    move: { name: 'GALE CANNON', cost: 24, damage: 46, cooldown: 4, range: 22, radius: 1.5, speed: 42 },
  },
  fire: {
    id: 'fire',
    name: 'FIRE',
    key: '7',
    unlockDistrict: 2,
    color: 0xff8c3a,
    glow: [3.0, 0.85, 0.18],
    status: 'burning',
    statusTime: 4,
    light: { name: 'FLAME WHIP', cost: 8, damage: 36, cooldown: 0.45, range: 7, arcDeg: 65 },
    heavy: { name: 'HOVERING SUN', cost: 42, damage: 95, cooldown: 8, range: 16, radius: 4.2 },
    move: { name: 'FIRE RING', cost: 20, damage: 55, cooldown: 2.6, range: 18, radius: 1.25, speed: 24 },
  },
  earth: {
    id: 'earth',
    name: 'EARTH',
    key: '8',
    unlockDistrict: 3,
    color: 0xd9a441,
    glow: [2.1, 1.25, 0.28],
    status: 'staggered',
    statusTime: 1.2,
    light: { name: 'ROCK RING', cost: 14, damage: 36, cooldown: 1.9, range: 3.6, arcDeg: 360, knockback: 7 },
    heavy: { name: 'BOULDER LAUNCH', cost: 36, damage: 72, cooldown: 6, range: 20, radius: 2.4, speed: 27 },
    move: { name: 'EARTH SPIKE', cost: 24, damage: 60, cooldown: 4, range: 18, radius: 2.6 },
  },
};

/** Per-element VFX language: linear-HDR tints, flash spike count and ground glyph kind. */
export interface ElementVfxStyle {
  flash: [number, number, number];
  hot: [number, number, number];
  accent: [number, number, number];
  spikes: number;
  glyph: 'ripple' | 'vortex' | 'scorch' | 'fracture';
}

export const ELEMENT_VFX: Record<ElementId, ElementVfxStyle> = {
  water: { flash: [1.4, 2.6, 3.6], hot: [2.6, 3.0, 3.4], accent: [0.5, 1.8, 2.9], spikes: 4, glyph: 'ripple' },
  wind: { flash: [1.3, 3.2, 1.9], hot: [2.3, 3.2, 2.5], accent: [0.7, 2.5, 1.5], spikes: 3, glyph: 'vortex' },
  fire: { flash: [3.6, 1.3, 0.32], hot: [3.6, 2.5, 1.0], accent: [3.0, 0.85, 0.18], spikes: 8, glyph: 'scorch' },
  earth: { flash: [2.7, 1.55, 0.42], hot: [2.9, 2.1, 0.95], accent: [2.1, 1.1, 0.3], spikes: 6, glyph: 'fracture' },
};

/** Element status/combo numbers (plan.md 2.3, 2.4, 2.5). */
export const ELEMENT_RULES = {
  BURN_DPS: 8,
  FREEZE_RESIST: 6,
  BOSS_FREEZE_SCALE: 0.5,
  STEAM_DAMAGE: 25,
  MOLTEN_DPS: 12,
  MOLTEN_TIME: 4,
  MUD_SLOW: 0.5,
  BURN_SPREAD_MUL: 1.5,
  BURN_SPREAD_RADIUS: 4,
  SHATTER_MUL: 1.5,
  ICE_SLIDE_SPEED_MUL: 1,
  GLIDE_FALL_SPEED: 1.6,
} as const;

export const COMBOS = {
  wetWindHeavy: { source: 'wind', slot: 'heavy', result: 'freeze', removes: ['wet'], adds: ['frozen'], duration: 2.5 },
  burningWind: {
    source: 'wind',
    slot: 'any',
    result: 'burnSpread',
    burnMul: ELEMENT_RULES.BURN_SPREAD_MUL,
    spreadRadius: ELEMENT_RULES.BURN_SPREAD_RADIUS,
  },
  wetEarth: { source: 'earth', slot: 'any', result: 'mud', adds: ['mud'], duration: 4 },
  wetFire: { source: 'fire', slot: 'any', result: 'steam', removes: ['wet'], bonus: ELEMENT_RULES.STEAM_DAMAGE },
  earthPatchFire: { result: 'molten', dps: ELEMENT_RULES.MOLTEN_DPS, duration: ELEMENT_RULES.MOLTEN_TIME },
  frozenShatter: {
    sources: ['earth', 'blade'],
    result: 'shatter',
    removes: ['frozen'],
    damageMul: ELEMENT_RULES.SHATTER_MUL,
  },
} as const;

export const HDR = {
  cyan: [0.18, 1.9, 2.6] as [number, number, number],
  cyanSoft: [0.1, 0.85, 1.2] as [number, number, number],
  amber: [2.9, 1.0, 0.22] as [number, number, number],
  orange: [3.0, 0.75, 0.2] as [number, number, number],
  magenta: [2.3, 0.22, 1.3] as [number, number, number],
  red: [2.6, 0.25, 0.3] as [number, number, number],
  white: [1.3, 1.45, 1.6] as [number, number, number],
};
