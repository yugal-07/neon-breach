import * as THREE from 'three';
import { ELEMENTS, type ElementId, type WeaponId } from '../../constants';

/**
 * BLADE LAB v3 — rig data for the "ANIME IMPACT / ZANSHIN" blade slice.
 * Pose channel layout, keyframed action tables (combo 1/2/3, heavy, cast light,
 * channel, release, flinch), procedural textures, shaders and pooled VFX helpers.
 * No per-frame allocations: every pose lives in a Float32Array compiled at module load.
 */

// ----------------------------------------------------------------------------- palette shared with the rig

export interface Paint {
  color: number;
  shadowMix?: number;
  shadowDarken?: number;
  rim?: number;
  emissive?: readonly [number, number, number];
}

export const PAINT = {
  skin: { color: 0xd9a075, shadowMix: 0.44, shadowDarken: 0.76, rim: 0.11 },
  skinShade: { color: 0xb0784f, shadowMix: 0.44, shadowDarken: 0.74, rim: 0.06 },
  hair: { color: 0x16171d, shadowMix: 0.34, shadowDarken: 0.8, rim: 0.07 },
  hairSheen: { color: 0x2d3548, shadowMix: 0.32, shadowDarken: 0.82, rim: 0.16 },
  gi: { color: 0x22252e, shadowMix: 0.42, shadowDarken: 0.66, rim: 0.12 },
  giDark: { color: 0x14161d, shadowMix: 0.4, shadowDarken: 0.7, rim: 0.08 },
  gold: { color: 0xd2a03e, shadowMix: 0.46, shadowDarken: 0.66, rim: 0.18, emissive: [0.1, 0.06, 0.012] },
  goldBright: { color: 0xe8bd58, shadowMix: 0.44, shadowDarken: 0.68, rim: 0.2, emissive: [0.15, 0.09, 0.02] },
  lapel: { color: 0xe9dfc4, shadowMix: 0.46, shadowDarken: 0.72, rim: 0.08 },
  lapelShade: { color: 0xc2b491, shadowMix: 0.46, shadowDarken: 0.72, rim: 0.06 },
  shirt: { color: 0xf0eee6, shadowMix: 0.44, shadowDarken: 0.76, rim: 0.06 },
  rope: { color: 0x8f6131, shadowMix: 0.5, shadowDarken: 0.68, rim: 0.08 },
  ropeDark: { color: 0x69431e, shadowMix: 0.5, shadowDarken: 0.7, rim: 0.06 },
  tasset: { color: 0x7c562f, shadowMix: 0.5, shadowDarken: 0.68, rim: 0.06 },
  tassetCream: { color: 0xd8c9a6, shadowMix: 0.48, shadowDarken: 0.7, rim: 0.06 },
  trousers: { color: 0x1c1f27, shadowMix: 0.4, shadowDarken: 0.66, rim: 0.11 },
  boot: { color: 0x6e4726, shadowMix: 0.5, shadowDarken: 0.68, rim: 0.08 },
  bootDark: { color: 0x4a2e19, shadowMix: 0.5, shadowDarken: 0.7, rim: 0.06 },
  sole: { color: 0x2b2118, shadowMix: 0.45, shadowDarken: 0.72, rim: 0.05 },
  lace: { color: 0xc2a274, shadowMix: 0.46, shadowDarken: 0.72, rim: 0.08 },
  wrap: { color: 0xece5d4, shadowMix: 0.46, shadowDarken: 0.72, rim: 0.08 },
  glove: { color: 0x1b1d24, shadowMix: 0.36, shadowDarken: 0.76, rim: 0.1 },
  glovePlate: { color: 0x353a46, shadowMix: 0.36, shadowDarken: 0.74, rim: 0.16 },
  pauldron: { color: 0x3e4554, shadowMix: 0.36, shadowDarken: 0.72, rim: 0.16 },
  pauldronLit: { color: 0x7c8795, shadowMix: 0.34, shadowDarken: 0.74, rim: 0.22 },
  bead: { color: 0x6a4421, shadowMix: 0.46, shadowDarken: 0.72, rim: 0.14 },
  beadLight: { color: 0xa3753e, shadowMix: 0.46, shadowDarken: 0.72, rim: 0.16 },
  iris: { color: 0x7a4519, shadowMix: 0.4, shadowDarken: 0.74, rim: 0.1 },
  ink: { color: 0x1b1714, shadowMix: 0.3, shadowDarken: 0.85, rim: 0.02 },
  bolt: { color: 0x6fc8ff, shadowMix: 0.1, shadowDarken: 0.9, rim: 0.1, emissive: [0.16, 0.72, 1.55] },
  iron: { color: 0x3d4550, shadowMix: 0.34, shadowDarken: 0.76, rim: 0.14 },
  ironDark: { color: 0x1d1f26, shadowMix: 0.3, shadowDarken: 0.82, rim: 0.1 },
  brass: { color: 0xc8963e, shadowMix: 0.46, shadowDarken: 0.68, rim: 0.16, emissive: [0.14, 0.08, 0.02] },
  steel: { color: 0xcbd5d8, shadowMix: 0.36, shadowDarken: 0.72, rim: 0.22 },
  wood: { color: 0x8a562f, shadowMix: 0.48, shadowDarken: 0.72, rim: 0.08 },
  woodDark: { color: 0x5c3720, shadowMix: 0.5, shadowDarken: 0.7, rim: 0.06 },
  tealGlow: { color: 0x2f8585, shadowMix: 0.2, shadowDarken: 0.9, rim: 0.1, emissive: [0.3, 1.4, 2.0] },
  ember: { color: 0xc8402a, shadowMix: 0.2, shadowDarken: 0.9, rim: 0.1, emissive: [2.2, 0.8, 0.25] },
} as const satisfies Record<string, Paint>;

export type PaintKey = keyof typeof PAINT;

export const BOLT_GLOW: readonly [number, number, number] = [0.4, 1.05, 1.85];
export const BLADE_COL: readonly [number, number, number] = [0.38, 1.25, 2.25];
export const BLADE_HOT: readonly [number, number, number] = [0.85, 2.1, 3.2];
export const HURT_COL: readonly [number, number, number] = [2.8, 0.45, 0.3];
export const HURT_HOT: readonly [number, number, number] = [3.2, 1.2, 0.9];

export const HIP_Y = 0.94;
export const THIGH_LEN = 0.45;
export const SHOULDER_X = 0.215;
export const SHOULDER_Y = 0.42;
export const OUTLINE_THICKNESS = 0.0032;
export const CHARGE_TIME = 0.85;

export function matrix(
  x = 0,
  y = 0,
  z = 0,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1,
): THREE.Matrix4 {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(sx, sy, sz),
  );
}

export function bakePaint(source: THREE.BufferGeometry, paint: Paint): THREE.BufferGeometry {
  const g = source.index ? source.toNonIndexed() : source.clone();
  for (const name of Object.keys(g.attributes)) {
    if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
  }
  const n = g.attributes.position?.count ?? 0;
  const col = new THREE.Color(paint.color);
  const em = paint.emissive ?? [0, 0, 0];
  const aColor = new Float32Array(n * 3);
  const aEmissive = new Float32Array(n * 3);
  const aCel = new Float32Array(n * 3);
  const sm = paint.shadowMix ?? 0.45;
  const sd = paint.shadowDarken ?? 0.76;
  const rim = paint.rim ?? 0.08;
  for (let i = 0; i < n; i++) {
    const i3 = i * 3;
    aColor[i3] = col.r;
    aColor[i3 + 1] = col.g;
    aColor[i3 + 2] = col.b;
    aEmissive[i3] = em[0];
    aEmissive[i3 + 1] = em[1];
    aEmissive[i3 + 2] = em[2];
    aCel[i3] = sm;
    aCel[i3 + 1] = sd;
    aCel[i3 + 2] = rim;
  }
  g.setAttribute('aColor', new THREE.BufferAttribute(aColor, 3));
  g.setAttribute('aEmissive', new THREE.BufferAttribute(aEmissive, 3));
  g.setAttribute('aCel', new THREE.BufferAttribute(aCel, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  return g;
}

export interface AvatarUpdate {
  time: number;
  /** Player speed normalised by WALK_SPEED (0..1.4). */
  move: number;
  sprint: number;
  onGround: boolean;
  velY: number;
  aiming: number;
  charging: boolean;
  element: ElementId | null;
}

export type BladeV3Swing = 'hit1' | 'hit2' | 'hit3' | 'heavy';
export type BladeV3State = BladeV3Swing | 'castLight' | 'castCharge' | 'castRelease' | 'flinch';
export type StrikeKind = 'hit' | 'finisher' | 'heavy' | 'cast' | 'release' | 'hurt';

// ----------------------------------------------------------------------------- pose channels + keyframe compiler

export const CH = {
  bodyY: 0,
  bodyX: 1,
  bodyZ: 2,
  hipYaw: 3,
  hipPitch: 4,
  hipRoll: 5,
  spinePitch: 6,
  spineYaw: 7,
  spineRoll: 8,
  headPitch: 9,
  headYaw: 10,
  headRoll: 11,
  armRx: 12,
  armRy: 13,
  armRz: 14,
  foreRx: 15,
  foreRy: 16,
  foreRz: 17,
  wristRx: 18,
  wristRy: 19,
  wristRz: 20,
  armLx: 21,
  armLy: 22,
  armLz: 23,
  foreLx: 24,
  foreLy: 25,
  foreLz: 26,
  legLx: 27,
  legLy: 28,
  legLz: 29,
  shinLx: 30,
  legRx: 31,
  legRy: 32,
  legRz: 33,
  shinRx: 34,
} as const;

export const NCH = 35;
export const RIGHT_ARM_START = CH.armRx;
export const RIGHT_ARM_END = CH.armLx;

export type ChName = keyof typeof CH;
export type PoseSpec = Partial<Record<ChName, number>>;
export type Ease = 'lin' | 'smooth' | 'in' | 'out' | 'outQuint' | 'outBack' | 'hold';

export function ease(k: Ease, t: number): number {
  switch (k) {
    case 'lin':
      return t;
    case 'in':
      return t * t * t;
    case 'out':
      return 1 - (1 - t) * (1 - t) * (1 - t);
    case 'outQuint':
      return 1 - Math.pow(1 - t, 5);
    case 'outBack': {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
    }
    case 'hold':
      return t >= 1 ? 1 : 0;
    default:
      return t * t * (3 - 2 * t);
  }
}

export function toArr(spec: PoseSpec): Float32Array {
  const a = new Float32Array(NCH);
  for (const name of Object.keys(spec) as ChName[]) a[CH[name]] = spec[name] ?? 0;
  return a;
}

// ---- fx event descriptors

export type FxColor = 'blade' | 'element' | 'hurt';

export interface ArcEv {
  t: number;
  k: 'arc';
  pos: [number, number, number];
  rot: [number, number, number];
  center: number;
  span: number;
  radius: number;
  inner: number;
  reveal: number;
  life: number;
  color: FxColor;
  ink?: number;
  core?: number;
  bow?: number;
}
export interface StrikeEv {
  t: number;
  k: 'strike';
  kind: StrikeKind;
  power: number;
  pos?: [number, number, number];
  color?: FxColor;
}
export interface DustEv {
  t: number;
  k: 'dust';
  x: number;
  z: number;
  count: number;
  power: number;
}
export interface GlintEv {
  t: number;
  k: 'glint';
  dur: number;
}
export interface FocusEv {
  t: number;
  k: 'focus';
  dur: number;
  power: number;
  color: FxColor;
}
export interface PalmEv {
  t: number;
  k: 'palm';
  dur: number;
  power: number;
  color: FxColor;
}
export interface GRingEv {
  t: number;
  k: 'groundRing';
  dur: number;
  r0: number;
  r1: number;
  color: FxColor;
}
export interface TrailEv {
  t: number;
  k: 'trail';
  dur: number;
  mode: 'blade' | 'palm';
  color: FxColor;
}
export interface ShakeEv {
  t: number;
  k: 'shake';
  power: number;
}
export type FxEvent = ArcEv | StrikeEv | DustEv | GlintEv | FocusEv | PalmEv | GRingEv | TrailEv | ShakeEv;

export function fxColor(color: FxColor, element: ElementId | null): [number, number, number, number, number, number] {
  if (color === 'hurt') return [HURT_COL[0], HURT_COL[1], HURT_COL[2], HURT_HOT[0], HURT_HOT[1], HURT_HOT[2]];
  if (color === 'element' && element) {
    const g = ELEMENTS[element].glow;
    const m = Math.max(g[0], g[1], g[2], 0.001);
    const k = 1.05 / m;
    return [g[0] * k, g[1] * k, g[2] * k, g[0] * k * 1.85, g[1] * k * 1.85, g[2] * k * 1.85];
  }
  return [BLADE_COL[0], BLADE_COL[1], BLADE_COL[2], BLADE_HOT[0], BLADE_HOT[1], BLADE_HOT[2]];
}

// ----------------------------------------------------------------------------- poses
// Convention: hipPitch/spinePitch POSITIVE = lean forward (negated when written to the three groups);
// headPitch POSITIVE = tilt back / look up; limbs +rx = swing forward; +ry turns the chest left /
// sweeps a forward-pointing limb to -X; +rz abducts the right limb out (+X). Faces -Z, right = +X.

export const READY: PoseSpec = {
  bodyY: -0.085, bodyX: 0, bodyZ: 0, hipYaw: -0.38, hipPitch: 0.06, hipRoll: 0, spinePitch: 0.18,
  spineYaw: 0.2, spineRoll: 0.03, headPitch: -0.06, headYaw: 0.16, headRoll: 0, armRx: 0.26, armRy: 0.16,
  armRz: 0.5, foreRx: 0.5, foreRz: 0, wristRx: 0.52, wristRz: -0.12, armLx: 0.78, armLy: -0.26, armLz: -0.22,
  foreLx: 1.18, foreLz: 0.12, legLx: 0.34, legLy: 0.05, legLz: -0.14, shinLx: -0.42, legRx: -0.22, legRy: -0.1,
  legRz: 0.18, shinRx: -0.3,
};

export const H1_WIND: PoseSpec = {
  bodyY: -0.115, bodyX: -0.03, bodyZ: 0.05, hipYaw: -0.62, hipPitch: 0.06, hipRoll: -0.04, spinePitch: 0.1,
  spineYaw: -0.22, spineRoll: -0.08, headPitch: 0, headYaw: 0.6, headRoll: 0.04, armRx: -0.48, armRy: 0.34,
  armRz: 1.02, foreRx: 0.74, foreRz: 0, wristRx: 0.6, wristRz: -0.42, armLx: 0.78, armLy: -0.4, armLz: -0.2,
  foreLx: 1.28, foreLz: 0.12, legLx: 0.26, legLy: 0.05, legLz: -0.14, shinLx: -0.44, legRx: -0.34, legRy: -0.1,
  legRz: 0.24, shinRx: -0.48,
};

export const H1_HIT: PoseSpec = {
  bodyY: -0.125, bodyX: 0.04, bodyZ: -0.22, hipYaw: 0.36, hipPitch: 0.1, hipRoll: -0.06, spinePitch: 0.3,
  spineYaw: 0.48, spineRoll: 0.2, headPitch: 0.1, headYaw: -0.56, headRoll: -0.06, armRx: 1.82, armRy: 0.72,
  armRz: 0.02, foreRx: 0.18, foreRz: 0, wristRx: 0.62, wristRz: 0.1, armLx: -0.55, armLy: 0.3, armLz: -0.78,
  foreLx: 0.45, foreLz: 0.12, legLx: 0.58, legLy: 0.06, legLz: -0.1, shinLx: -0.72, legRx: -0.5, legRy: -0.12,
  legRz: 0.3, shinRx: -0.14,
};

export const H1_OVER: PoseSpec = {
  bodyY: -0.13, bodyX: 0.04, bodyZ: -0.24, hipYaw: 0.34, hipPitch: 0.09, hipRoll: -0.06, spinePitch: 0.34,
  spineYaw: 0.54, spineRoll: 0.19, headPitch: 0.05, headYaw: -0.62, headRoll: -0.06, armRx: 1.92, armRy: 0.82,
  armRz: -0.02, foreRx: 0.14, foreRz: 0, wristRx: 0.66, wristRz: 0.1, armLx: -0.66, armLy: 0.28, armLz: -0.72,
  foreLx: 0.4, foreLz: 0.12, legLx: 0.52, legLy: 0.06, legLz: -0.1, shinLx: -0.6, legRx: -0.46, legRy: -0.12,
  legRz: 0.28, shinRx: -0.16,
};

export const H1_SETTLE: PoseSpec = {
  bodyY: -0.12, bodyX: 0.04, bodyZ: -0.215, hipYaw: 0.34, hipPitch: 0.09, hipRoll: -0.06, spinePitch: 0.3,
  spineYaw: 0.5, spineRoll: 0.17, headPitch: 0.05, headYaw: -0.58, headRoll: -0.06, armRx: 1.86, armRy: 0.76,
  armRz: 0, foreRx: 0.17, foreRz: 0, wristRx: 0.63, wristRz: 0.1, armLx: -0.6, armLy: 0.28, armLz: -0.72,
  foreLx: 0.45, foreLz: 0.12, legLx: 0.52, legLy: 0.06, legLz: -0.1, shinLx: -0.6, legRx: -0.46, legRy: -0.12,
  legRz: 0.28, shinRx: -0.16,
};

export const H1_REC: PoseSpec = {
  bodyY: -0.085, bodyX: 0.01, bodyZ: -0.07, hipYaw: 0.05, hipPitch: 0.06, hipRoll: 0, spinePitch: 0.16,
  spineYaw: 0.14, spineRoll: 0.04, headPitch: -0.04, headYaw: -0.08, headRoll: 0, armRx: 1.15, armRy: 0.15,
  armRz: 0.45, foreRx: 0.75, foreRz: 0, wristRx: 0.6, wristRz: 0.05, armLx: 0.25, armLy: -0.1, armLz: -0.35,
  foreLx: 0.85, foreLz: 0.12, legLx: 0.4, legLy: 0.05, legLz: -0.11, shinLx: -0.46, legRx: -0.33, legRy: -0.1,
  legRz: 0.2, shinRx: -0.28,
};

export const H2_WIND: PoseSpec = {
  bodyY: -0.12, bodyX: -0.04, bodyZ: 0.03, hipYaw: 0.38, hipPitch: 0.05, hipRoll: 0.05, spinePitch: 0.1,
  spineYaw: 0.36, spineRoll: -0.1, headPitch: 0, headYaw: -0.66, headRoll: 0.06, armRx: 1.2, armRy: 1.4,
  armRz: 0.45, foreRx: 1.15, foreRz: 0, wristRx: 0.4, wristRz: 0.05, armLx: 0.75, armLy: -0.25, armLz: -0.25,
  foreLx: 1.2, foreLz: 0.1, legLx: -0.14, legLy: 0.05, legLz: -0.22, shinLx: -0.34, legRx: 0.32, legRy: -0.08,
  legRz: 0.14, shinRx: -0.44,
};

export const H2_HIT: PoseSpec = {
  bodyY: -0.13, bodyX: 0.05, bodyZ: -0.19, hipYaw: -0.5, hipPitch: 0.07, hipRoll: 0.06, spinePitch: 0.2,
  spineYaw: -0.58, spineRoll: -0.14, headPitch: 0.06, headYaw: 0.88, headRoll: 0.05, armRx: 1.4, armRy: 0.68,
  armRz: 0.42, foreRx: 0.1, foreRz: 0, wristRx: 0.2, wristRz: 0.15, armLx: 0.95, armLy: -0.5, armLz: -0.45,
  foreLx: 0.7, foreLz: 0.12, legLx: -0.38, legLy: 0.05, legLz: -0.26, shinLx: -0.3, legRx: 0.5, legRy: -0.1,
  legRz: 0.14, shinRx: -0.62,
};

export const H2_OVER: PoseSpec = {
  bodyY: -0.135, bodyX: 0.06, bodyZ: -0.21, hipYaw: -0.56, hipPitch: 0.07, hipRoll: 0.06, spinePitch: 0.18,
  spineYaw: -0.66, spineRoll: -0.14, headPitch: 0.02, headYaw: 0.96, headRoll: 0.05, armRx: 1.38, armRy: 0.52,
  armRz: 0.32, foreRx: 0.1, foreRz: 0, wristRx: 0.2, wristRz: 0.15, armLx: 1.05, armLy: -0.62, armLz: -0.45,
  foreLx: 0.62, foreLz: 0.12, legLx: -0.3, legLy: 0.05, legLz: -0.24, shinLx: -0.34, legRx: 0.44, legRy: -0.1,
  legRz: 0.12, shinRx: -0.56,
};

export const H2_SETTLE: PoseSpec = {
  bodyY: -0.13, bodyX: 0.06, bodyZ: -0.19, hipYaw: -0.56, hipPitch: 0.07, hipRoll: 0.06, spinePitch: 0.18,
  spineYaw: -0.6, spineRoll: -0.14, headPitch: 0.02, headYaw: 0.96, headRoll: 0.05, armRx: 1.38, armRy: 0.58,
  armRz: 0.38, foreRx: 0.1, foreRz: 0, wristRx: 0.2, wristRz: 0.15, armLx: 1.05, armLy: -0.62, armLz: -0.45,
  foreLx: 0.62, foreLz: 0.12, legLx: -0.3, legLy: 0.05, legLz: -0.24, shinLx: -0.34, legRx: 0.44, legRy: -0.1,
  legRz: 0.12, shinRx: -0.56,
};

export const H2_REC: PoseSpec = {
  bodyY: -0.09, bodyX: 0, bodyZ: -0.06, hipYaw: -0.15, hipPitch: 0.06, hipRoll: 0, spinePitch: 0.15,
  spineYaw: -0.1, spineRoll: 0.03, headPitch: -0.02, headYaw: 0.2, headRoll: 0, armRx: 1, armRy: 0.15,
  armRz: 0.6, foreRx: 0.7, foreRz: 0, wristRx: 0.65, wristRz: -0.12, armLx: 0.55, armLy: -0.2, armLz: -0.3,
  foreLx: 0.9, foreLz: 0.12, legLx: 0.05, legLy: 0.05, legLz: -0.2, shinLx: -0.34, legRx: 0.1, legRy: -0.1,
  legRz: 0.16, shinRx: -0.36,
};

export const H3_RAISE: PoseSpec = {
  bodyY: -0.13, bodyX: 0, bodyZ: 0.08, hipYaw: -0.28, hipPitch: -0.04, hipRoll: 0, spinePitch: -0.24,
  spineYaw: -0.12, spineRoll: 0, headPitch: 0.3, headYaw: 0.36, headRoll: 0, armRx: -2.85, armRy: 0.22,
  armRz: 0.25, foreRx: 0.25, foreRz: 0, wristRx: -0.05, wristRz: 0, armLx: 1.95, armLy: -0.55, armLz: -0.42,
  foreLx: 1.35, foreLz: 0.18, legLx: 0.36, legLy: 0.06, legLz: -0.16, shinLx: -0.56, legRx: -0.34, legRy: -0.1,
  legRz: 0.24, shinRx: -0.62,
};

export const H3_HOLD: PoseSpec = {
  bodyY: -0.165, bodyX: 0, bodyZ: 0.1, hipYaw: -0.34, hipPitch: -0.04, hipRoll: 0, spinePitch: -0.32,
  spineYaw: -0.16, spineRoll: 0, headPitch: 0.34, headYaw: 0.42, headRoll: 0, armRx: -2.98, armRy: 0.24,
  armRz: 0.27, foreRx: 0.34, foreRz: 0, wristRx: -0.1, wristRz: 0, armLx: 2.05, armLy: -0.58, armLz: -0.44,
  foreLx: 1.42, foreLz: 0.2, legLx: 0.4, legLy: 0.06, legLz: -0.17, shinLx: -0.64, legRx: -0.36, legRy: -0.1,
  legRz: 0.26, shinRx: -0.7,
};

export const H3_HIT: PoseSpec = {
  bodyY: -0.19, bodyX: 0.02, bodyZ: -0.3, hipYaw: 0.16, hipPitch: 0.08, hipRoll: -0.04, spinePitch: 0.55,
  spineYaw: 0.28, spineRoll: 0.12, headPitch: 0.42, headYaw: -0.36, headRoll: 0, armRx: 1.4, armRy: 0.32,
  armRz: 0.16, foreRx: 0.1, foreRz: 0, wristRx: 0.1, wristRz: 0.1, armLx: 0.9, armLy: 0.15, armLz: -0.35,
  foreLx: 0.4, foreLz: 0.12, legLx: 0.74, legLy: 0.05, legLz: -0.1, shinLx: -0.96, legRx: -0.56, legRy: -0.1,
  legRz: 0.28, shinRx: -0.16,
};

export const H3_SETTLE: PoseSpec = {
  bodyY: -0.2, bodyX: 0.02, bodyZ: -0.31, hipYaw: 0.16, hipPitch: 0.09, hipRoll: -0.04, spinePitch: 0.6,
  spineYaw: 0.24, spineRoll: 0.12, headPitch: 0.46, headYaw: -0.36, headRoll: 0, armRx: 1.36, armRy: 0.32,
  armRz: 0.16, foreRx: 0.1, foreRz: 0, wristRx: 0.12, wristRz: 0.1, armLx: 0.9, armLy: 0.15, armLz: -0.35,
  foreLx: 0.4, foreLz: 0.12, legLx: 0.74, legLy: 0.05, legLz: -0.1, shinLx: -0.96, legRx: -0.56, legRy: -0.1,
  legRz: 0.28, shinRx: -0.16,
};

export const H3_REC: PoseSpec = {
  bodyY: -0.11, bodyX: 0, bodyZ: -0.13, hipYaw: -0.12, hipPitch: 0.06, hipRoll: 0, spinePitch: 0.2,
  spineYaw: 0.1, spineRoll: 0.03, headPitch: 0.06, headYaw: 0.1, headRoll: 0, armRx: 0.65, armRy: 0.2,
  armRz: 0.55, foreRx: 0.9, foreRz: 0, wristRx: 0.6, wristRz: -0.12, armLx: 0.6, armLy: -0.15, armLz: -0.3,
  foreLx: 0.95, foreLz: 0.12, legLx: 0.48, legLy: 0.05, legLz: -0.12, shinLx: -0.56, legRx: -0.36, legRy: -0.1,
  legRz: 0.22, shinRx: -0.32,
};

export const HV_WIND: PoseSpec = {
  bodyY: -0.15, bodyX: 0.05, bodyZ: 0.07, hipYaw: -0.78, hipPitch: 0.08, hipRoll: -0.06, spinePitch: 0.14,
  spineYaw: -0.44, spineRoll: -0.12, headPitch: 0.02, headYaw: 1.02, headRoll: 0.06, armRx: -0.15, armRy: -0.3,
  armRz: 1, foreRx: 0.8, foreRz: 0, wristRx: 0.45, wristRz: -0.3, armLx: 0.98, armLy: 0.46, armLz: -0.2,
  foreLx: 0.88, foreLz: 0.1, legLx: 0.34, legLy: 0.06, legLz: -0.22, shinLx: -0.52, legRx: -0.34, legRy: -0.12,
  legRz: 0.32, shinRx: -0.58,
};

export const HV_HOLD: PoseSpec = {
  bodyY: -0.165, bodyX: 0.05, bodyZ: 0.07, hipYaw: -0.86, hipPitch: 0.08, hipRoll: -0.06, spinePitch: 0.14,
  spineYaw: -0.5, spineRoll: -0.12, headPitch: 0.02, headYaw: 1.12, headRoll: 0.06, armRx: -0.22, armRy: -0.34,
  armRz: 1.08, foreRx: 0.8, foreRz: 0, wristRx: 0.45, wristRz: -0.3, armLx: 1, armLy: 0.5, armLz: -0.18,
  foreLx: 0.92, foreLz: 0.1, legLx: 0.36, legLy: 0.06, legLz: -0.22, shinLx: -0.6, legRx: -0.36, legRy: -0.12,
  legRz: 0.32, shinRx: -0.64,
};

export const HV_HIT: PoseSpec = {
  bodyY: -0.17, bodyX: -0.06, bodyZ: -0.22, hipYaw: 0.68, hipPitch: 0.1, hipRoll: 0.08, spinePitch: 0.2,
  spineYaw: 0.58, spineRoll: 0.16, headPitch: 0.12, headYaw: -0.92, headRoll: -0.06, armRx: 1.45, armRy: -0.78,
  armRz: 0.32, foreRx: 0.1, foreRz: 0, wristRx: 0.14, wristRz: 0.25, armLx: -0.38, armLy: 0.42, armLz: -0.6,
  foreLx: 0.58, foreLz: 0.12, legLx: 0.46, legLy: 0.06, legLz: -0.3, shinLx: -0.66, legRx: -0.42, legRy: -0.14,
  legRz: 0.36, shinRx: -0.34,
};

export const HV_OVER: PoseSpec = {
  bodyY: -0.17, bodyX: -0.06, bodyZ: -0.24, hipYaw: 0.76, hipPitch: 0.1, hipRoll: 0.08, spinePitch: 0.2,
  spineYaw: 0.66, spineRoll: 0.19, headPitch: 0.14, headYaw: -1.02, headRoll: -0.06, armRx: 1.45, armRy: -0.9,
  armRz: 0.26, foreRx: 0.1, foreRz: 0, wristRx: 0.14, wristRz: 0.25, armLx: -0.5, armLy: 0.42, armLz: -0.6,
  foreLx: 0.58, foreLz: 0.12, legLx: 0.46, legLy: 0.06, legLz: -0.3, shinLx: -0.66, legRx: -0.42, legRy: -0.14,
  legRz: 0.36, shinRx: -0.34,
};

export const HV_SETTLE: PoseSpec = {
  bodyY: -0.18, bodyX: -0.06, bodyZ: -0.225, hipYaw: 0.7, hipPitch: 0.1, hipRoll: 0.08, spinePitch: 0.2,
  spineYaw: 0.6, spineRoll: 0.19, headPitch: 0.14, headYaw: -1.02, headRoll: -0.06, armRx: 1.45, armRy: -0.84,
  armRz: 0.26, foreRx: 0.1, foreRz: 0, wristRx: 0.14, wristRz: 0.25, armLx: -0.5, armLy: 0.42, armLz: -0.6,
  foreLx: 0.58, foreLz: 0.12, legLx: 0.46, legLy: 0.06, legLz: -0.3, shinLx: -0.66, legRx: -0.42, legRy: -0.14,
  legRz: 0.36, shinRx: -0.34,
};

export const HV_REC: PoseSpec = {
  bodyY: -0.11, bodyX: 0, bodyZ: -0.1, hipYaw: 0.15, hipPitch: 0.06, hipRoll: 0, spinePitch: 0.18,
  spineYaw: 0.2, spineRoll: 0.04, headPitch: 0, headYaw: -0.25, headRoll: 0, armRx: 0.9, armRy: 0.1,
  armRz: 0.55, foreRx: 0.8, foreRz: 0, wristRx: 0.6, wristRz: -0.12, armLx: 0.3, armLy: -0.05, armLz: -0.3,
  foreLx: 0.9, foreLz: 0.12, legLx: 0.4, legLy: 0.05, legLz: -0.2, shinLx: -0.48, legRx: -0.3, legRy: -0.1,
  legRz: 0.24, shinRx: -0.34,
};

export const CL_WIND: PoseSpec = {
  bodyY: -0.1, bodyX: -0.03, bodyZ: 0.04, hipYaw: 0.34, hipPitch: 0.05, hipRoll: 0, spinePitch: 0.08,
  spineYaw: 0.4, spineRoll: -0.06, headPitch: 0, headYaw: -0.64, headRoll: 0, armRx: 0.1, armRy: -0.35,
  armRz: 0.75, foreRx: 0.65, foreRz: 0, wristRx: 0.55, wristRz: -0.1, armLx: 0.72, armLy: -0.85, armLz: -0.18,
  foreLx: 1.75, foreLz: 0.2, legLx: 0.3, legLy: 0.05, legLz: -0.16, shinLx: -0.42, legRx: -0.26, legRy: -0.1,
  legRz: 0.22, shinRx: -0.46,
};

export const CL_HIT: PoseSpec = {
  bodyY: -0.15, bodyX: 0.04, bodyZ: -0.24, hipYaw: -0.36, hipPitch: 0.09, hipRoll: -0.05, spinePitch: 0.22,
  spineYaw: -0.5, spineRoll: 0.08, headPitch: 0.02, headYaw: 0.78, headRoll: 0.04, armRx: -0.5, armRy: -0.2,
  armRz: 0.75, foreRx: 0.5, foreRz: 0, wristRx: 0.65, wristRz: -0.1, armLx: 1.72, armLy: 0.58, armLz: 0.04,
  foreLx: 0, foreLz: 0, legLx: 0.58, legLy: 0.06, legLz: -0.12, shinLx: -0.74, legRx: -0.48, legRy: -0.12,
  legRz: 0.3, shinRx: -0.18,
};

export const CL_OVER: PoseSpec = {
  bodyY: -0.155, bodyX: 0.04, bodyZ: -0.26, hipYaw: -0.36, hipPitch: 0.09, hipRoll: -0.05, spinePitch: 0.25,
  spineYaw: -0.56, spineRoll: 0.08, headPitch: 0.02, headYaw: 0.78, headRoll: 0.04, armRx: -0.6, armRy: -0.24,
  armRz: 0.75, foreRx: 0.5, foreRz: 0, wristRx: 0.65, wristRz: -0.1, armLx: 1.78, armLy: 0.6, armLz: 0.04,
  foreLx: 0, foreLz: 0, legLx: 0.52, legLy: 0.06, legLz: -0.12, shinLx: -0.66, legRx: -0.44, legRy: -0.12,
  legRz: 0.28, shinRx: -0.2,
};

export const CL_SETTLE: PoseSpec = {
  bodyY: -0.15, bodyX: 0.04, bodyZ: -0.245, hipYaw: -0.36, hipPitch: 0.09, hipRoll: -0.05, spinePitch: 0.22,
  spineYaw: -0.51, spineRoll: 0.08, headPitch: 0.02, headYaw: 0.78, headRoll: 0.04, armRx: -0.6, armRy: -0.24,
  armRz: 0.75, foreRx: 0.5, foreRz: 0, wristRx: 0.65, wristRz: -0.1, armLx: 1.72, armLy: 0.56, armLz: 0.04,
  foreLx: 0, foreLz: 0, legLx: 0.52, legLy: 0.06, legLz: -0.12, shinLx: -0.66, legRx: -0.44, legRy: -0.12,
  legRz: 0.28, shinRx: -0.2,
};

export const CL_REC: PoseSpec = {
  bodyY: -0.095, bodyX: 0, bodyZ: -0.07, hipYaw: 0.05, hipPitch: 0.06, hipRoll: 0, spinePitch: 0.17,
  spineYaw: 0.12, spineRoll: 0.02, headPitch: 0, headYaw: -0.06, headRoll: 0, armRx: 0.2, armRy: 0.1,
  armRz: 0.55, foreRx: 0.7, foreRz: 0, wristRx: 0.55, wristRz: -0.12, armLx: 0.8, armLy: 0.1, armLz: -0.22,
  foreLx: 0.9, foreLz: 0.12, legLx: 0.4, legLy: 0.05, legLz: -0.13, shinLx: -0.44, legRx: -0.3, legRy: -0.1,
  legRz: 0.2, shinRx: -0.32,
};

export const CH_LO: PoseSpec = {
  bodyY: -0.11, bodyX: -0.02, bodyZ: 0.02, hipYaw: -0.38, hipPitch: 0.05, hipRoll: 0, spinePitch: 0.06,
  spineYaw: 0.05, spineRoll: 0.02, headPitch: 0.02, headYaw: 0.28, headRoll: 0, armRx: 0.05, armRy: -0.1,
  armRz: 0.78, foreRx: 0.65, foreRz: 0, wristRx: 0.6, wristRz: -0.15, armLx: 1.2, armLy: -0.18, armLz: -0.3,
  foreLx: 0.8, foreLz: 0.2, legLx: 0.32, legLy: 0.05, legLz: -0.22, shinLx: -0.46, legRx: -0.28, legRy: -0.1,
  legRz: 0.28, shinRx: -0.5,
};

export const CH_HI: PoseSpec = {
  bodyY: -0.21, bodyX: -0.03, bodyZ: 0.08, hipYaw: -0.6, hipPitch: 0.03, hipRoll: 0, spinePitch: -0.14,
  spineYaw: 0.16, spineRoll: 0.07, headPitch: 0.12, headYaw: 0.42, headRoll: 0.04, armRx: -0.6, armRy: -0.2,
  armRz: 0.9, foreRx: 0.85, foreRz: 0, wristRx: 0.55, wristRz: -0.25, armLx: 1.22, armLy: 0, armLz: -0.26,
  foreLx: 1.28, foreLz: 0.32, legLx: 0.42, legLy: 0.06, legLz: -0.3, shinLx: -0.64, legRx: -0.34, legRy: -0.12,
  legRz: 0.36, shinRx: -0.74,
};

export const CR_HIT: PoseSpec = {
  bodyY: -0.18, bodyX: 0.05, bodyZ: -0.29, hipYaw: -0.42, hipPitch: 0.1, hipRoll: -0.06, spinePitch: 0.24,
  spineYaw: -0.52, spineRoll: 0.1, headPitch: 0.32, headYaw: 0.86, headRoll: 0.05, armRx: -0.85, armRy: -0.25,
  armRz: 0.85, foreRx: 0.35, foreRz: 0, wristRx: 0.5, wristRz: -0.15, armLx: 1.8, armLy: 0.66, armLz: 0.06,
  foreLx: -0.04, foreLz: 0, legLx: 0.64, legLy: 0.06, legLz: -0.16, shinLx: -0.86, legRx: -0.52, legRy: -0.12,
  legRz: 0.3, shinRx: -0.12,
};

export const CR_OVER: PoseSpec = {
  bodyY: -0.185, bodyX: 0.05, bodyZ: -0.31, hipYaw: -0.42, hipPitch: 0.1, hipRoll: -0.06, spinePitch: 0.3,
  spineYaw: -0.58, spineRoll: 0.1, headPitch: 0.32, headYaw: 0.86, headRoll: 0.05, armRx: -0.95, armRy: -0.25,
  armRz: 0.85, foreRx: 0.35, foreRz: 0, wristRx: 0.5, wristRz: -0.15, armLx: 1.86, armLy: 0.68, armLz: 0.06,
  foreLx: -0.04, foreLz: 0, legLx: 0.6, legLy: 0.06, legLz: -0.16, shinLx: -0.8, legRx: -0.5, legRy: -0.12,
  legRz: 0.3, shinRx: -0.14,
};

export const CR_SETTLE: PoseSpec = {
  bodyY: -0.18, bodyX: 0.05, bodyZ: -0.29, hipYaw: -0.42, hipPitch: 0.1, hipRoll: -0.06, spinePitch: 0.27,
  spineYaw: -0.53, spineRoll: 0.1, headPitch: 0.32, headYaw: 0.86, headRoll: 0.05, armRx: -0.95, armRy: -0.25,
  armRz: 0.85, foreRx: 0.35, foreRz: 0, wristRx: 0.5, wristRz: -0.15, armLx: 1.78, armLy: 0.64, armLz: 0.06,
  foreLx: -0.04, foreLz: 0, legLx: 0.6, legLy: 0.06, legLz: -0.16, shinLx: -0.8, legRx: -0.5, legRy: -0.12,
  legRz: 0.3, shinRx: -0.14,
};

export const CR_REC: PoseSpec = {
  bodyY: -0.1, bodyX: 0, bodyZ: -0.08, hipYaw: 0.05, hipPitch: 0.06, hipRoll: 0, spinePitch: 0.16,
  spineYaw: 0.14, spineRoll: 0.02, headPitch: 0, headYaw: -0.06, headRoll: 0, armRx: 0.15, armRy: 0.1,
  armRz: 0.55, foreRx: 0.7, foreRz: 0, wristRx: 0.55, wristRz: -0.12, armLx: 0.8, armLy: 0.12, armLz: -0.22,
  foreLx: 0.9, foreLz: 0.12, legLx: 0.42, legLy: 0.05, legLz: -0.14, shinLx: -0.46, legRx: -0.3, legRy: -0.1,
  legRz: 0.22, shinRx: -0.32,
};

export const FL_HIT: PoseSpec = {
  bodyY: -0.09, bodyX: -0.02, bodyZ: 0.14, hipYaw: 0.14, hipPitch: -0.1, hipRoll: 0.05, spinePitch: -0.44,
  spineYaw: 0.18, spineRoll: 0.14, headPitch: 0.32, headYaw: 0.22, headRoll: 0.16, armRx: 0.8, armRy: 0.1,
  armRz: 0.98, foreRx: 1.25, foreRz: 0, wristRx: 1, wristRz: -0.2, armLx: 0.92, armLy: -0.15, armLz: -0.78,
  foreLx: 1, foreLz: 0.1, legLx: 0.16, legLy: 0.05, legLz: -0.16, shinLx: -0.52, legRx: -0.36, legRy: -0.1,
  legRz: 0.32, shinRx: -0.46,
};

export const FL_HOLD: PoseSpec = {
  bodyY: -0.09, bodyX: -0.02, bodyZ: 0.12, hipYaw: 0.14, hipPitch: -0.1, hipRoll: 0.05, spinePitch: -0.38,
  spineYaw: 0.18, spineRoll: 0.1, headPitch: 0.22, headYaw: 0.22, headRoll: 0.16, armRx: 0.72, armRy: 0.1,
  armRz: 0.98, foreRx: 1.25, foreRz: 0, wristRx: 1, wristRz: -0.2, armLx: 0.92, armLy: -0.15, armLz: -0.72,
  foreLx: 1, foreLz: 0.1, legLx: 0.16, legLy: 0.05, legLz: -0.16, shinLx: -0.52, legRx: -0.36, legRy: -0.1,
  legRz: 0.32, shinRx: -0.46,
};

export const FL_GUARD: PoseSpec = {
  bodyY: -0.16, bodyX: 0, bodyZ: 0.04, hipYaw: -0.15, hipPitch: 0.1, hipRoll: 0, spinePitch: 0.3,
  spineYaw: 0.1, spineRoll: -0.04, headPitch: 0.06, headYaw: 0.08, headRoll: 0, armRx: 0.58, armRy: 0.35,
  armRz: 0.42, foreRx: 1.38, foreRz: 0, wristRx: 0.95, wristRz: 0.15, armLx: 0.85, armLy: 0.32, armLz: -0.22,
  foreLx: 1.45, foreLz: 0.15, legLx: 0.34, legLy: 0.05, legLz: -0.2, shinLx: -0.62, legRx: -0.28, legRy: -0.1,
  legRz: 0.28, shinRx: -0.62,
};

export const FL_REC: PoseSpec = {
  bodyY: -0.1, bodyX: 0, bodyZ: 0.01, hipYaw: -0.26, hipPitch: 0.06, hipRoll: 0, spinePitch: 0.2,
  spineYaw: 0.14, spineRoll: 0.03, headPitch: -0.06, headYaw: 0.16, headRoll: 0, armRx: 0.42, armRy: 0.1,
  armRz: 0.5, foreRx: 0.95, foreRz: 0, wristRx: 0.6, wristRz: -0.12, armLx: 0.78, armLy: -0.1, armLz: -0.22,
  foreLx: 1.2, foreLz: 0.12, legLx: 0.32, legLy: 0.05, legLz: -0.16, shinLx: -0.46, legRx: -0.26, legRy: -0.1,
  legRz: 0.2, shinRx: -0.42,
};

// ----------------------------------------------------------------------------- action definitions

export interface CompiledKey {
  t: number;
  ease: Ease;
  pose: Float32Array;
}

export interface ActionDef {
  name: BladeV3State;
  duration: number;
  /** true = right-arm channels override even a gun's ready pose. */
  usesSword: boolean;
  keys: CompiledKey[];
  events: FxEvent[];
}

function compileKeys(keys: Array<{ t: number; ease?: Ease; pose: PoseSpec }>): CompiledKey[] {
  return keys.map((k) => ({ t: k.t, ease: k.ease ?? 'smooth', pose: toArr(k.pose) }));
}

export const ACT_HIT1: ActionDef = {
  name: 'hit1',
  duration: 0.42,
  usesSword: true,
  keys: compileKeys([
    { t: 0, ease: 'lin', pose: READY },
    { t: 0.06, ease: 'out', pose: H1_WIND },
    { t: 0.115, ease: 'in', pose: H1_HIT },
    { t: 0.14, ease: 'out', pose: H1_OVER },
    { t: 0.21, ease: 'smooth', pose: H1_SETTLE },
    { t: 0.31, ease: 'smooth', pose: H1_REC },
    { t: 0.42, ease: 'smooth', pose: READY },
  ]),
  events: [
    { t: 0.045, k: 'dust', x: 0.12, z: 0.14, count: 2, power: 0.5 },
    { t: 0.068, k: 'trail', dur: 0.085, mode: 'blade', color: 'blade' },
    {
      t: 0.075,
      k: 'arc',
      pos: [0.0, 1.0, -0.42],
      rot: [-0.14, -0.32, 0.22],
      center: 36,
      span: 150,
      radius: 1.38,
      inner: 0.8,
      reveal: 0.075,
      life: 0.3,
      color: 'blade',
      ink: 0.85,
      bow: 0.12,
    },
    { t: 0.095, k: 'dust', x: -0.08, z: -0.24, count: 3, power: 0.65 },
    { t: 0.115, k: 'strike', kind: 'hit', power: 0.55, pos: [0.42, 1.18, -1.62] },
    { t: 0.115, k: 'shake', power: 0.35 },
  ],
};

export const ACT_HIT2: ActionDef = {
  name: 'hit2',
  duration: 0.42,
  usesSword: true,
  keys: compileKeys([
    { t: 0, ease: 'lin', pose: READY },
    { t: 0.06, ease: 'out', pose: H2_WIND },
    { t: 0.12, ease: 'in', pose: H2_HIT },
    { t: 0.145, ease: 'out', pose: H2_OVER },
    { t: 0.215, ease: 'smooth', pose: H2_SETTLE },
    { t: 0.31, ease: 'smooth', pose: H2_REC },
    { t: 0.42, ease: 'smooth', pose: READY },
  ]),
  events: [
    { t: 0.045, k: 'dust', x: -0.1, z: -0.05, count: 2, power: 0.5 },
    { t: 0.072, k: 'trail', dur: 0.085, mode: 'blade', color: 'blade' },
    {
      t: 0.08,
      k: 'arc',
      pos: [0.05, 1.12, -0.35],
      rot: [-0.95, 0, 0.2],
      center: 118,
      span: -152,
      radius: 1.56,
      inner: 0.82,
      reveal: 0.08,
      life: 0.3,
      color: 'blade',
      ink: 0.85,
      bow: 0.1,
    },
    { t: 0.1, k: 'dust', x: 0.12, z: -0.22, count: 3, power: 0.6 },
    { t: 0.12, k: 'strike', kind: 'hit', power: 0.62, pos: [0.45, 1.12, -1.62] },
    { t: 0.12, k: 'shake', power: 0.4 },
  ],
};

export const ACT_HIT3: ActionDef = {
  name: 'hit3',
  duration: 0.74,
  usesSword: true,
  keys: compileKeys([
    { t: 0, ease: 'lin', pose: READY },
    { t: 0.15, ease: 'out', pose: H3_RAISE },
    { t: 0.27, ease: 'smooth', pose: H3_HOLD },
    { t: 0.34, ease: 'in', pose: H3_HIT },
    { t: 0.38, ease: 'out', pose: H3_SETTLE },
    { t: 0.49, ease: 'smooth', pose: H3_SETTLE },
    { t: 0.61, ease: 'smooth', pose: H3_REC },
    { t: 0.74, ease: 'smooth', pose: READY },
  ]),
  events: [
    { t: 0.22, k: 'glint', dur: 0.2 },
    { t: 0.2, k: 'dust', x: 0.08, z: 0.12, count: 2, power: 0.4 },
    { t: 0.285, k: 'trail', dur: 0.1, mode: 'blade', color: 'blade' },
    {
      t: 0.29,
      k: 'arc',
      pos: [0.0, 0.84, -0.4],
      rot: [0.26, 0.55, -0.22],
      center: 55,
      span: -188,
      radius: 1.68,
      inner: 0.84,
      reveal: 0.085,
      life: 0.38,
      color: 'blade',
      ink: 1.0,
      bow: 0.14,
    },
    { t: 0.305, k: 'dust', x: -0.14, z: -0.36, count: 5, power: 1.1 },
    { t: 0.34, k: 'strike', kind: 'finisher', power: 1.25, pos: [0.35, 0.95, -1.6] },
    { t: 0.34, k: 'focus', dur: 0.22, power: 1.0, color: 'blade' },
    { t: 0.345, k: 'groundRing', dur: 0.36, r0: 0.4, r1: 2.0, color: 'blade' },
    { t: 0.34, k: 'shake', power: 0.9 },
  ],
};

export const ACT_HEAVY: ActionDef = {
  name: 'heavy',
  duration: 0.92,
  usesSword: true,
  keys: compileKeys([
    { t: 0, ease: 'lin', pose: READY },
    { t: 0.18, ease: 'out', pose: HV_WIND },
    { t: 0.27, ease: 'smooth', pose: HV_HOLD },
    { t: 0.36, ease: 'in', pose: HV_HIT },
    { t: 0.4, ease: 'out', pose: HV_OVER },
    { t: 0.52, ease: 'smooth', pose: HV_SETTLE },
    { t: 0.72, ease: 'smooth', pose: HV_REC },
    { t: 0.92, ease: 'smooth', pose: READY },
  ]),
  events: [
    { t: 0.14, k: 'dust', x: 0.12, z: 0.1, count: 2, power: 0.5 },
    { t: 0.23, k: 'glint', dur: 0.18 },
    { t: 0.285, k: 'trail', dur: 0.12, mode: 'blade', color: 'blade' },
    {
      t: 0.295,
      k: 'arc',
      pos: [0.02, 1.08, -0.22],
      rot: [-1.26, 0, 0.12],
      center: 30,
      span: 236,
      radius: 1.82,
      inner: 0.85,
      reveal: 0.11,
      life: 0.44,
      color: 'blade',
      ink: 1.0,
      bow: 0.1,
    },
    { t: 0.32, k: 'dust', x: -0.1, z: -0.3, count: 5, power: 1.0 },
    { t: 0.37, k: 'strike', kind: 'heavy', power: 1.1, pos: [0.3, 1.15, -1.6] },
    { t: 0.37, k: 'focus', dur: 0.22, power: 0.9, color: 'blade' },
    { t: 0.375, k: 'groundRing', dur: 0.4, r0: 0.5, r1: 2.3, color: 'blade' },
    { t: 0.37, k: 'shake', power: 0.8 },
  ],
};

export const ACT_CAST_LIGHT: ActionDef = {
  name: 'castLight',
  duration: 0.46,
  usesSword: false,
  keys: compileKeys([
    { t: 0, ease: 'lin', pose: READY },
    { t: 0.08, ease: 'out', pose: CL_WIND },
    { t: 0.14, ease: 'in', pose: CL_HIT },
    { t: 0.17, ease: 'out', pose: CL_OVER },
    { t: 0.26, ease: 'smooth', pose: CL_SETTLE },
    { t: 0.36, ease: 'smooth', pose: CL_REC },
    { t: 0.46, ease: 'smooth', pose: READY },
  ]),
  events: [
    { t: 0.07, k: 'dust', x: -0.08, z: 0.08, count: 2, power: 0.4 },
    { t: 0.098, k: 'trail', dur: 0.09, mode: 'palm', color: 'element' },
    { t: 0.115, k: 'palm', dur: 0.24, power: 0.7, color: 'element' },
    {
      t: 0.115,
      k: 'arc',
      pos: [0.14, 1.18, -0.98],
      rot: [0.02, 0.8, 0.08],
      center: 0,
      span: 84,
      radius: 0.98,
      inner: 0.8,
      reveal: 0.055,
      life: 0.24,
      color: 'element',
      ink: 0.6,
      bow: 0.12,
    },
    { t: 0.13, k: 'dust', x: 0.1, z: -0.24, count: 3, power: 0.6 },
    { t: 0.14, k: 'strike', kind: 'cast', power: 0.6, pos: [0.4, 1.2, -1.58], color: 'element' },
    { t: 0.14, k: 'focus', dur: 0.16, power: 0.55, color: 'element' },
    { t: 0.14, k: 'shake', power: 0.35 },
  ],
};

export const ACT_CAST_RELEASE: ActionDef = {
  name: 'castRelease',
  duration: 0.58,
  usesSword: false,
  keys: compileKeys([
    { t: 0, ease: 'lin', pose: CH_HI },
    { t: 0.07, ease: 'in', pose: CR_HIT },
    { t: 0.1, ease: 'out', pose: CR_OVER },
    { t: 0.22, ease: 'smooth', pose: CR_SETTLE },
    { t: 0.4, ease: 'smooth', pose: CR_REC },
    { t: 0.58, ease: 'smooth', pose: READY },
  ]),
  events: [
    { t: 0.0, k: 'dust', x: 0.1, z: 0.1, count: 3, power: 0.7 },
    { t: 0.02, k: 'trail', dur: 0.12, mode: 'palm', color: 'element' },
    { t: 0.045, k: 'palm', dur: 0.32, power: 1.15, color: 'element' },
    {
      t: 0.045,
      k: 'arc',
      pos: [0.16, 1.2, -1.06],
      rot: [0.02, 0.8, 0.08],
      center: 0,
      span: 98,
      radius: 1.24,
      inner: 0.79,
      reveal: 0.06,
      life: 0.3,
      color: 'element',
      ink: 0.7,
      bow: 0.12,
    },
    { t: 0.065, k: 'strike', kind: 'release', power: 1.2, pos: [0.42, 1.22, -1.58], color: 'element' },
    { t: 0.065, k: 'focus', dur: 0.24, power: 1.0, color: 'element' },
    { t: 0.07, k: 'groundRing', dur: 0.42, r0: 0.5, r1: 2.4, color: 'element' },
    { t: 0.075, k: 'dust', x: -0.12, z: -0.32, count: 5, power: 1.1 },
    { t: 0.065, k: 'shake', power: 0.85 },
  ],
};

export const ACT_FLINCH: ActionDef = {
  name: 'flinch',
  duration: 0.52,
  usesSword: false,
  keys: compileKeys([
    { t: 0, ease: 'lin', pose: READY },
    { t: 0.045, ease: 'out', pose: FL_HIT },
    { t: 0.11, ease: 'smooth', pose: FL_HOLD },
    { t: 0.22, ease: 'smooth', pose: FL_GUARD },
    { t: 0.36, ease: 'smooth', pose: FL_REC },
    { t: 0.52, ease: 'smooth', pose: READY },
  ]),
  events: [
    { t: 0.015, k: 'focus', dur: 0.16, power: 0.65, color: 'hurt' },
    { t: 0.045, k: 'strike', kind: 'hurt', power: 0.5, pos: [0, 1.25, -0.2], color: 'hurt' },
    { t: 0.045, k: 'shake', power: 0.5 },
    { t: 0.08, k: 'dust', x: 0, z: 0.18, count: 3, power: 0.5 },
  ],
};

export const BLADE_V3_DURATION: Record<BladeV3State, number> = {
  hit1: ACT_HIT1.duration,
  hit2: ACT_HIT2.duration,
  hit3: ACT_HIT3.duration,
  heavy: ACT_HEAVY.duration,
  castLight: ACT_CAST_LIGHT.duration,
  castCharge: 1.25,
  castRelease: ACT_CAST_RELEASE.duration,
  flinch: ACT_FLINCH.duration,
};

export const READY_ARR = toArr(READY);
export const CH_LO_ARR = toArr(CH_LO);
export const CH_HI_ARR = toArr(CH_HI);

// ----------------------------------------------------------------------------- procedural textures

function makeTex(size: number, draw: (ctx: CanvasRenderingContext2D, s: number) => void): THREE.Texture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  draw(ctx, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function lcg(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Radial manga focus lines: a clear centre with thin hard-edged wedges streaking outward. */
function makeFocusTex(): THREE.Texture | null {
  return makeTex(256, (ctx, S) => {
    const c = S / 2;
    const rnd = lcg(0xf0c05);
    const n = 46;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + (rnd() - 0.5) * 0.1;
      const w = 0.006 + rnd() * 0.016;
      const r0 = c * (0.62 + rnd() * 0.16);
      const r1 = c * (1.02 + rnd() * 0.08);
      const alpha = 0.3 + rnd() * 0.55;
      ctx.fillStyle = `rgba(255,255,255,${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(c + Math.cos(a) * r0, c + Math.sin(a) * r0);
      ctx.lineTo(c + Math.cos(a - w) * r1, c + Math.sin(a - w) * r1);
      ctx.lineTo(c + Math.cos(a + w) * r1, c + Math.sin(a + w) * r1);
      ctx.closePath();
      ctx.fill();
    }
  });
}

/** Sharp impact star-burst: hot core, long rays, short diagonal rays. */
function makeBurstTex(): THREE.Texture | null {
  return makeTex(128, (ctx, S) => {
    const c = S / 2;
    const img = ctx.createImageData(S, S);
    const d = img.data;
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const dx = (x + 0.5 - c) / c;
        const dy = (y + 0.5 - c) / c;
        const r = Math.min(1, Math.hypot(dx, dy));
        const ang = Math.atan2(dy, dx);
        const core = Math.exp(-r * r * 26);
        const halo = Math.pow(1 - r, 3.4) * 0.42;
        const rays = Math.pow(Math.abs(Math.cos(ang * 2)), 30) * Math.pow(1 - r, 2.2);
        const fine = Math.pow(Math.abs(Math.sin(ang * 2)), 48) * Math.pow(1 - r, 3.0) * 0.7;
        const edge = 1 - Math.min(1, Math.max(0, (r - 0.86) / 0.14));
        const a = Math.min(1, (core + halo + rays + fine) * 1.25) * edge;
        const i = (y * S + x) * 4;
        d[i] = 255;
        d[i + 1] = 250;
        d[i + 2] = 240;
        d[i + 3] = Math.round(a * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
  });
}

/** 4-point blade glint. */
function makeGlintTex(): THREE.Texture | null {
  return makeTex(128, (ctx, S) => {
    const c = S / 2;
    const img = ctx.createImageData(S, S);
    const d = img.data;
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const dx = (x + 0.5 - c) / c;
        const dy = (y + 0.5 - c) / c;
        const r = Math.min(1, Math.hypot(dx, dy));
        const ang = Math.atan2(dy, dx);
        const core = Math.exp(-r * r * 46);
        const star = Math.pow(Math.abs(Math.cos(ang * 2)), 90) * Math.pow(1 - r, 1.6);
        const diag = Math.pow(Math.abs(Math.cos(ang * 2 + Math.PI / 2)), 160) * Math.pow(1 - r, 2.2) * 0.5;
        const a = Math.min(1, (core * 1.1 + star * 1.25 + diag) * (1 - r * 0.2));
        const i = (y * S + x) * 4;
        d[i] = 255;
        d[i + 1] = 252;
        d[i + 2] = 238;
        d[i + 3] = Math.round(Math.max(0, Math.min(1, a)) * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
  });
}

/** Soft energy ring. */
function makeRingTex(): THREE.Texture | null {
  return makeTex(128, (ctx, S) => {
    const c = S / 2;
    const g = ctx.createRadialGradient(c, c, 0, c, c, c);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.52, 'rgba(255,255,255,0)');
    g.addColorStop(0.68, 'rgba(255,255,255,0.95)');
    g.addColorStop(0.76, 'rgba(255,255,255,0.5)');
    g.addColorStop(0.88, 'rgba(255,255,255,0.1)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
  });
}

/** Soft ink-dust puff. */
function makePuffTex(): THREE.Texture | null {
  return makeTex(64, (ctx, S) => {
    const c = S / 2;
    const rnd = lcg(0x51a7);
    for (let i = 0; i < 9; i++) {
      const x = c + (rnd() - 0.5) * S * 0.42;
      const y = c + (rnd() - 0.5) * S * 0.42;
      const r = S * (0.14 + rnd() * 0.16);
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, 'rgba(255,255,255,0.5)');
      g.addColorStop(0.55, 'rgba(255,255,255,0.22)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, S, S);
    }
  });
}

export interface FxTextures {
  focus: THREE.Texture;
  burst: THREE.Texture;
  glint: THREE.Texture;
  ring: THREE.Texture;
  puff: THREE.Texture;
}

export function makeFxTextures(glowTex: THREE.Texture): FxTextures {
  return {
    focus: makeFocusTex() ?? glowTex,
    burst: makeBurstTex() ?? glowTex,
    glint: makeGlintTex() ?? glowTex,
    ring: makeRingTex() ?? glowTex,
    puff: makePuffTex() ?? glowTex,
  };
}

// ----------------------------------------------------------------------------- shaders (arc + trail + ring)

export const ARC_VERT = /* glsl */ `
  uniform float uCenter;
  uniform float uSpan;
  uniform float uRadius;
  uniform float uInner;
  uniform float uBow;
  varying vec2 vUv;
  void main() {
    float u = position.x;
    float v = position.y;
    vUv = vec2(u, v);
    float taper = pow(max(sin(u * 3.14159265), 0.0), 0.85);
    float inner = 1.0 - (1.0 - uInner) * taper;
    float r = mix(inner, 1.0, v) * uRadius;
    float ang = uCenter + (u - 0.5) * uSpan;
    vec3 p = vec3(cos(ang) * r, sin(ang) * r, 0.0);
    p.z += sin(u * 3.14159265) * uBow * r;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

export const ARC_FRAG = /* glsl */ `
  precision highp float;
  uniform vec3 uColor;
  uniform vec3 uColor2;
  uniform float uHead;
  uniform float uTail;
  uniform float uOpacity;
  uniform float uInk;
  uniform float uCore;
  uniform float uSeed;
  varying vec2 vUv;
  void main() {
    float u = vUv.x;
    float v = vUv.y;
    float live = smoothstep(uTail - 0.3, uTail + 0.05, u) * (1.0 - smoothstep(uHead - 0.025, uHead + 0.015, u));
    float tipGlow = exp(-pow((u - uHead) * 7.0, 2.0));
    float taper = sin(clamp(u, 0.0, 1.0) * 3.14159265);
    float body = smoothstep(0.08, 0.55, v) * (1.0 - smoothstep(0.86, 0.99, v));
    float core = exp(-pow((v - 0.86) / max(0.03, 0.11 * uCore), 2.0));
    float inkEdge = smoothstep(0.88, 1.0, v);
    float streak = 0.72 + 0.28 * sin(u * 120.0 + v * 9.0 + uSeed * 31.0) * sin(u * 37.0 - v * 5.0 + uSeed * 7.0);
    float env = 0.55 + 0.45 * taper;
    vec3 hot = (uColor * body * 1.15 + uColor2 * core * 1.25 + vec3(1.0, 0.97, 0.92) * core * 1.15) * streak * env;
    hot += uColor2 * tipGlow * body * 0.8;
    float aHot = clamp((body * 0.5 + core * 1.0 + tipGlow * 0.28 * body) * live * env, 0.0, 1.0) * uOpacity;
    float aInk = clamp(inkEdge * live * (0.55 + 0.45 * smoothstep(uHead - 0.35, uHead, u)) * uInk, 0.0, 1.0) * uOpacity;
    vec3 inkCol = vec3(0.012, 0.010, 0.014);
    float a = aHot + aInk * (1.0 - aHot);
    vec3 rgb = hot * aHot + inkCol * aInk * (1.0 - aHot);
    gl_FragColor = vec4(rgb, a);
  }
`;

export const TRAIL_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const TRAIL_FRAG = /* glsl */ `
  precision highp float;
  uniform vec3 uColor;
  uniform vec3 uColor2;
  uniform float uOpacity;
  varying vec2 vUv;
  void main() {
    float age = vUv.x;
    float v = vUv.y;
    float fade = pow(clamp(1.0 - age, 0.0, 1.0), 1.5);
    float body = smoothstep(0.15, 0.85, v);
    float core = smoothstep(0.72, 0.98, v);
    float streak = 0.72 + 0.28 * sin(v * 26.0 + age * 9.0);
    vec3 col = (uColor * body * 1.0 + uColor2 * core * 1.1 + vec3(1.0, 0.97, 0.92) * core * 0.75) * streak;
    float a = clamp(fade * (body * 0.5 + core * 0.85), 0.0, 1.0) * uOpacity;
    gl_FragColor = vec4(col, a);
  }
`;

export const RING_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const RING_FRAG = /* glsl */ `
  precision highp float;
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec2 vUv;
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    float band = smoothstep(0.78, 0.9, r) * (1.0 - smoothstep(0.94, 1.0, r));
    float inner = smoothstep(0.55, 0.92, r) * (1.0 - smoothstep(0.9, 0.98, r)) * 0.35;
    float a = (band + inner) * uOpacity;
    gl_FragColor = vec4(uColor * (1.0 + band), a);
  }
`;

// ----------------------------------------------------------------------------- pooled VFX primitives

export const ARC_SEG = 44;
export const ARC_BANDS = 4;
export const MAX_TRAIL = 26;
export const DUST_MAX = 6;
export const ARC_POOL = 3;
export const RING_POOL = 2;

export function buildArcGeometry(): THREE.BufferGeometry {
  const cols = ARC_SEG + 1;
  const rows = ARC_BANDS + 1;
  const pos = new Float32Array(cols * rows * 3);
  const uv = new Float32Array(cols * rows * 2);
  const idx: number[] = [];
  for (let i = 0; i < cols; i++) {
    const u = i / ARC_SEG;
    for (let j = 0; j < rows; j++) {
      const v = j / ARC_BANDS;
      const k = i * rows + j;
      pos[k * 3] = u;
      pos[k * 3 + 1] = v;
      pos[k * 3 + 2] = 0;
      uv[k * 2] = u;
      uv[k * 2 + 1] = v;
    }
  }
  for (let i = 0; i < ARC_SEG; i++) {
    for (let j = 0; j < ARC_BANDS; j++) {
      const a = i * rows + j;
      const b = (i + 1) * rows + j;
      const c = (i + 1) * rows + j + 1;
      const d = i * rows + j + 1;
      idx.push(a, b, d, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

export function buildTrailGeometry(): THREE.BufferGeometry {
  const pos = new Float32Array(MAX_TRAIL * 2 * 3);
  const uv = new Float32Array(MAX_TRAIL * 2 * 2);
  const idx: number[] = [];
  for (let i = 0; i < MAX_TRAIL; i++) {
    uv[i * 4] = i / (MAX_TRAIL - 1);
    uv[i * 4 + 1] = 0;
    uv[i * 4 + 2] = i / (MAX_TRAIL - 1);
    uv[i * 4 + 3] = 1;
    if (i < MAX_TRAIL - 1) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(pos, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('position', posAttr);
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.setDrawRange(0, 0);
  return g;
}

export class TimedSprite {
  readonly sprite: THREE.Sprite;
  readonly mat: THREE.SpriteMaterial;
  t = 0;
  life = 0;
  s0 = 1;
  s1 = 1;
  op = 1;
  rot0 = 0;
  spin = 0;
  active = false;

  constructor(map: THREE.Texture, additive = true, depthTest = false, renderOrder = 20) {
    this.mat = new THREE.SpriteMaterial({
      map,
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      depthTest,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.sprite = new THREE.Sprite(this.mat);
    this.sprite.visible = false;
    this.sprite.renderOrder = renderOrder;
    this.sprite.frustumCulled = false;
  }

  fire(life: number, s0: number, s1: number, op: number, r: number, g: number, b: number, spin = 0, rot0 = 0): void {
    this.t = 0;
    this.life = Math.max(0.01, life);
    this.s0 = s0;
    this.s1 = s1;
    this.op = op;
    this.spin = spin;
    this.rot0 = rot0;
    this.mat.color.setRGB(r, g, b);
    this.mat.opacity = op;
    this.mat.rotation = rot0;
    this.sprite.scale.setScalar(s0);
    this.sprite.visible = true;
    this.active = true;
  }

  update(dt: number): void {
    if (!this.active) return;
    this.t += dt;
    const k = this.t / this.life;
    if (k >= 1) {
      this.active = false;
      this.sprite.visible = false;
      return;
    }
    const e = 1 - (1 - k) * (1 - k);
    this.sprite.scale.setScalar(this.s0 + (this.s1 - this.s0) * e);
    this.mat.opacity = this.op * (1 - k) * (1 - k);
    this.mat.rotation = this.rot0 + this.spin * k;
  }

  hide(): void {
    this.active = false;
    this.sprite.visible = false;
    this.mat.opacity = 0;
  }
}

export interface DustSlot {
  sp: TimedSprite;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  s0: number;
  s1: number;
  t: number;
  active: boolean;
}

export interface ArcSlot {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  active: boolean;
  t: number;
  life: number;
  reveal: number;
  opacity: number;
  spin: number;
}

export interface RingSlot {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  active: boolean;
  t: number;
  life: number;
  r0: number;
  r1: number;
  opacity: number;
  spin: number;
}
