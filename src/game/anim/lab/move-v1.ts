import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createCelBatchMaterial, createOutlineMaterial } from '../../cel';
import { ELEMENTS, PLAYER, type ElementId, type QualitySettings, type WeaponId } from '../../constants';
import { clamp, damp, lerp } from '../../utils';
import type { AvatarUpdate } from '../../avatar';

/**
 * MOVE-V1 // "Ninja Sprint" — from-scratch procedural locomotion for the third-person avatar.
 *
 * The character geometry, paints, cel-batch material, outlines, weapon buckets, glow sprites
 * and public Avatar surface are inherited from src/game/avatar.ts unchanged (plus one rig
 * extension: the boot is split out of the shin into a real ankle joint so feet can roll
 * heel→flat→toe). Everything in the locomotion slice is new:
 *
 *  - Analytic 2-bone leg IK (hip + knee, roll + pitch) driving ankle targets in root space, so
 *    planted feet sit on the ground and move backward at the cycle's implied ground speed.
 *  - Speed-blended gait tables (walk → run → ninja sprint) with heel-strike/toe-off foot roll,
 *    delayed swing-foot sweep (heel recovery → knee drive → reach), pelvis yaw/roll, counter-
 *    rotating shoulders and a level, target-locked head.
 *  - Low coiled ninja idle (bladed stance, knees loaded, weapon low-ready, two-rate breathing).
 *  - Forward-leaning sprint with both arms streaming behind, head up, hair/sash dragged back.
 *  - Snappy turn response: the root yaw delta is measured every frame and turned into bank,
 *    torso lead, head lead, dragging/pivoting feet and spring-driven hair/sash whip.
 *  - Jump state machine from onGround/velY: launch stretch → knee-drive rise → apex tuck →
 *    reach-for-ground fall → impact-scaled landing crush with overshoot recovery.
 *  - Strafe shuffle with lateral foot planting, body bank into travel and counterbalance arms.
 *  - Spring-damper secondary motion for hair strands and sash tails driven by speed, bob,
 *    vertical velocity and turn rate.
 *
 * The class keeps the Avatar contract (constructor(glowTex), root, update, kick, cast,
 * setWeapon, setElement, setQuality, leftHandWorld, muzzleWorld, castOrigin, setVisible,
 * visible) so it can be dropped in place of Avatar. Two optional fields on the update struct
 * (`forward`, `strafe`) enable true lateral locomotion; without them `move` is treated as
 * forward speed, exactly like the current game call site.
 */

interface Paint {
  color: number;
  shadowMix?: number;
  shadowDarken?: number;
  rim?: number;
  emissive?: readonly [number, number, number];
}

const PAINT = {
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

type PaintKey = keyof typeof PAINT;

const BOLT_GLOW: readonly [number, number, number] = [0.4, 1.05, 1.85];

function matrix(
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

/** Bake a paint into per-vertex colour/emissive/cel attributes so parts merge into one batch. */
function bakePaint(source: THREE.BufferGeometry, paint: Paint): THREE.BufferGeometry {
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

class Bucket {
  private readonly geos: THREE.BufferGeometry[] = [];

  add(geo: THREE.BufferGeometry, key: PaintKey, m?: THREE.Matrix4): this {
    const g = bakePaint(geo, PAINT[key] as Paint);
    if (m) g.applyMatrix4(m);
    this.geos.push(g);
    geo.dispose();
    return this;
  }

  build(material: THREE.Material, outline: THREE.Material | null, outlines: THREE.Mesh[]): THREE.Mesh {
    const merged = this.geos.length === 1 ? this.geos[0]!.clone() : mergeGeometries(this.geos, false)!;
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(merged, material);
    mesh.frustumCulled = false;
    if (outline) {
      const hull = new THREE.Mesh(merged, outline);
      hull.userData.inkOutline = true;
      hull.frustumCulled = false;
      mesh.add(hull);
      outlines.push(hull);
    }
    return mesh;
  }
}

let whiteTex: THREE.DataTexture | null = null;
function avatarWhiteMap(): THREE.DataTexture {
  if (whiteTex) return whiteTex;
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  whiteTex = tex;
  return tex;
}

export type { AvatarUpdate };

/**
 * Optional locomotion channels layered on top of the game's AvatarUpdate. When omitted the
 * module behaves like the stock Avatar (move = forward speed). `forward` / `strafe` are signed
 * speeds normalised by WALK_SPEED (+strafe = right, -forward = backpedal) and let the avatar
 * plant feet sideways or backward instead of sliding in a forward run.
 */
export interface MoveUpdate extends AvatarUpdate {
  forward?: number;
  strafe?: number;
}

export interface MoveDebugState {
  phase: number;
  uL: number;
  uR: number;
  stanceL: boolean;
  stanceR: boolean;
  gaitStance: number;
  gaitStride: number;
  omega: number;
  moveOn: number;
  sprintW: number;
  runW: number;
  strafeW: number;
  airT: number;
  landT: number;
  landImpact: number;
  launchT: number;
  turnRate: number;
  bodyY: number;
  grounded: boolean;
}

const TAU = Math.PI * 2;
const OUTLINE_THICKNESS = 0.0032;
const HIP_Y = 0.94;
const HIP_JOINT_Y = HIP_Y - 0.015;
const HIP_HALF = 0.105;
const THIGH_LEN = 0.45;
const SHIN_LEN = 0.36;
const ANKLE_H = 0.115;
const BALL_Z = 0.15;
const HEEL_Z = 0.055;
const SHOULDER_X = 0.215;
const SHOULDER_Y = 0.42;
const LEG_MAX = (THIGH_LEN + SHIN_LEN) * 0.997;
const LEG_MIN = 0.16;

interface Gait {
  /** Ankle reach ahead of the hip at contact (m). */
  strideF: number;
  /** Ankle reach behind the hip at toe-off (m). */
  strideB: number;
  /** Fraction of the cycle a foot is planted. */
  stance: number;
  /** Angular frequency (rad/s) of the full 2-step cycle. */
  omega: number;
  hipDrop: number;
  lean: number;
  lift: number;
  bob: number;
  sway: number;
  pelvisYaw: number;
  twist: number;
  roll: number;
  strike: number;
  toeOff: number;
  rail: number;
}

const GAIT_WALK: Gait = {
  strideF: 0.34, strideB: 0.42, stance: 0.62, omega: 6.6, hipDrop: 0.092, lean: 0.18, lift: 0.085,
  bob: 0.012, sway: 0.03, pelvisYaw: 0.1, twist: 0.14, roll: 0.035, strike: 0.16, toeOff: 0.66, rail: 0.108,
};
const GAIT_RUN: Gait = {
  strideF: 0.45, strideB: 0.52, stance: 0.42, omega: 12.4, hipDrop: 0.13, lean: 0.4, lift: 0.21,
  bob: 0.035, sway: 0.022, pelvisYaw: 0.14, twist: 0.19, roll: 0.05, strike: 0.2, toeOff: 0.82, rail: 0.085,
};
const GAIT_SPRINT: Gait = {
  strideF: 0.5, strideB: 0.54, stance: 0.34, omega: 14.6, hipDrop: 0.145, lean: 0.62, lift: 0.32,
  bob: 0.045, sway: 0.015, pelvisYaw: 0.19, twist: 0.23, roll: 0.06, strike: 0.22, toeOff: 0.95, rail: 0.072,
};
const GAIT_STRAFE = {
  strideF: 0.3, strideB: 0.32, stance: 0.42, omega: 12.2, lift: 0.16, hipDrop: 0.11, rail: 0.11, railShift: 0.08,
};

/** Gait tables exposed so lab harnesses can time cycles exactly (T = 2π / omega). */
export const MOVE_V1_GAITS = { walk: GAIT_WALK, run: GAIT_RUN, sprint: GAIT_SPRINT, strafe: GAIT_STRAFE } as const;

const fract = (x: number): number => x - Math.floor(x);
const smooth01 = (t: number): number => {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
};
const smoother01 = (t: number): number => {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * c * (c * (c * 6 - 15) + 10);
};
const ramp = (a: number, b: number, x: number): number => smooth01((x - a) / (b - a));
const wrapPi = (a: number): number => {
  let v = a;
  while (v > Math.PI) v -= TAU;
  while (v < -Math.PI) v += TAU;
  return v;
};

export class MoveV1Avatar {
  readonly root = new THREE.Group();
  private readonly body = new THREE.Group();
  private readonly spine = new THREE.Group();
  private readonly head = new THREE.Group();
  private readonly hairTail = new THREE.Group();
  private readonly sash = new THREE.Group();
  private readonly armL = new THREE.Group();
  private readonly foreL = new THREE.Group();
  private readonly armR = new THREE.Group();
  private readonly foreR = new THREE.Group();
  private readonly legL = new THREE.Group();
  private readonly shinL = new THREE.Group();
  private readonly footL = new THREE.Group();
  private readonly legR = new THREE.Group();
  private readonly shinR = new THREE.Group();
  private readonly footR = new THREE.Group();
  private readonly outlineMeshes: THREE.Mesh[] = [];
  private readonly weapons = {} as Record<WeaponId, THREE.Mesh>;
  private readonly leftHand = new THREE.Object3D();
  private readonly muzzle = new THREE.Object3D();
  private readonly glow: THREE.Sprite;
  private readonly glowMat: THREE.SpriteMaterial;
  private readonly spark: THREE.Sprite;
  private readonly sparkMat: THREE.SpriteMaterial;
  private readonly batchMat: THREE.ShaderMaterial;
  private readonly outlineMat: THREE.ShaderMaterial;
  private readonly glowBase = new THREE.Color(1, 1, 1);

  // ---- locomotion state (all preallocated; update() allocates nothing)
  private phase = 0;
  private moveT = 0;
  private sprintT = 0;
  private aimT = 0;
  private airT = 0;
  private fwdT = 0;
  private strafeT = 0;
  private landT = 0;
  private landDur = 0.3;
  private landImpact = 0;
  private launchT = 0;
  private riseW = 0;
  private fallW = 0;
  private turnRate = 0;
  private prevYaw = 0;
  private yawInit = false;
  private prevOnGround = true;
  private prevVelY = 0;
  private lastOnGround = true;
  private kickAmt = 0;
  private castT = 0;
  private castBlend = 0;
  private chargeT = 0;
  private weapon: WeaponId = 'pulse';
  private element: ElementId | null = null;

  // spring channels: [x, vx] per channel (hair x/y/z, sash x/z)
  private readonly spr = new Float64Array(10);
  // scratch foot targets: [x, y, z, pitch, yaw, stance]
  private readonly footBufL = new Float32Array(6);
  private readonly footBufR = new Float32Array(6);
  private readonly footBufL2 = new Float32Array(6);
  private readonly footBufR2 = new Float32Array(6);
  private readonly gait: Gait = { ...GAIT_WALK };

  // diagnostics for impliedSpeed() / debugState()
  private dbgOmega = 0;
  private dbgStance = 0.5;
  private dbgStride = 0;
  private dbgMoveOn = 0;
  private dbgSprintW = 0;
  private dbgRunW = 0;
  private dbgStrafeW = 0;
  private dbgStrafeD = 1;
  private dbgStrafeScale = 1;
  private dbgFwdSign = 1;
  private dbgOmegaStrafe = GAIT_STRAFE.omega;
  private dbgStrideStrafe = GAIT_STRAFE.strideF + GAIT_STRAFE.strideB;
  private dbgStanceStrafe = GAIT_STRAFE.stance;

  constructor(glowTex: THREE.Texture) {
    this.batchMat = createCelBatchMaterial(avatarWhiteMap());
    this.outlineMat = createOutlineMaterial(OUTLINE_THICKNESS);

    // Euler orders: ZXY applies local twist (Y) → pitch (X) → roll (Z); legs pitch then roll.
    this.spine.rotation.order = 'ZXY';
    this.head.rotation.order = 'ZXY';
    this.hairTail.rotation.order = 'ZXY';
    this.sash.rotation.order = 'ZXY';
    this.armL.rotation.order = 'ZXY';
    this.armR.rotation.order = 'ZXY';
    this.foreL.rotation.order = 'ZXY';
    this.foreR.rotation.order = 'ZXY';
    this.legL.rotation.order = 'ZXY';
    this.legR.rotation.order = 'ZXY';
    this.footL.rotation.order = 'XZY';
    this.footR.rotation.order = 'XZY';

    // ---- root → pelvis/legs/torso
    this.root.add(this.body);
    const hipMesh = this.makeMesh(this.pelvisBucket(), false);
    this.body.add(hipMesh);
    hipMesh.position.set(0, HIP_Y + 0.02, 0);

    // swaying belt tabs / sash tails, pivoted at the belt line
    this.sash.position.set(0, HIP_Y + 0.02, 0);
    this.body.add(this.sash);
    this.sash.add(this.makeMesh(this.sashBucket(), false));

    // legs: hip → thigh → knee → shin → ankle (foot) — IK-driven from root-space ankle targets
    this.legL.position.set(-HIP_HALF, HIP_JOINT_Y, 0);
    this.legR.position.set(HIP_HALF, HIP_JOINT_Y, 0);
    this.body.add(this.legL, this.legR);
    this.legL.add(this.makeMesh(this.thighBucket()));
    this.legR.add(this.makeMesh(this.thighBucket()));
    this.shinL.position.set(0, -THIGH_LEN, 0);
    this.shinR.position.set(0, -THIGH_LEN, 0);
    this.legL.add(this.shinL);
    this.legR.add(this.shinR);
    this.shinL.add(this.makeMesh(this.shinBucket()));
    this.shinR.add(this.makeMesh(this.shinBucket()));
    this.footL.position.set(0, -SHIN_LEN, 0);
    this.footR.position.set(0, -SHIN_LEN, 0);
    this.shinL.add(this.footL);
    this.shinR.add(this.footR);
    this.footL.add(this.makeMesh(this.footBucket()));
    this.footR.add(this.makeMesh(this.footBucket()));

    // spine + torso + head
    this.spine.position.set(0, HIP_Y, 0);
    this.body.add(this.spine);
    this.spine.add(this.makeMesh(this.torsoBucket()));

    this.head.position.set(0, 0.6, 0);
    this.spine.add(this.head);
    this.head.add(this.makeMesh(this.headBucket()));

    // loose hair strands trailing behind the head (spring-swayed)
    this.hairTail.position.set(0, 0.15, 0.115);
    this.head.add(this.hairTail);
    this.hairTail.add(this.makeMesh(this.hairTailBucket(), false));

    // arms
    this.armL.position.set(-SHOULDER_X, SHOULDER_Y, 0);
    this.armR.position.set(SHOULDER_X, SHOULDER_Y, 0);
    this.spine.add(this.armL, this.armR);
    this.armL.add(this.makeMesh(this.upperArmBucket(-1)));
    this.armR.add(this.makeMesh(this.upperArmBucket(1)));
    this.foreL.position.set(0, -0.27, 0);
    this.foreR.position.set(0, -0.27, 0);
    this.armL.add(this.foreL);
    this.armR.add(this.foreR);
    this.foreL.add(this.makeMesh(this.forearmBucket(-1), false));
    this.foreR.add(this.makeMesh(this.forearmBucket(1), false));

    // hand + muzzle anchors (unchanged contract anchors)
    this.leftHand.position.set(0, -0.292, -0.02);
    this.foreL.add(this.leftHand);
    this.muzzle.position.set(0, -0.8, -0.02);
    this.foreR.add(this.muzzle);

    // weapons (one visible at a time)
    for (const id of ['pulse', 'breacher', 'rail', 'wakizashi'] as WeaponId[]) {
      const mesh = this.makeMesh(this.weaponBucket(id), false);
      mesh.position.set(0.01, -0.292, -0.03);
      mesh.visible = false;
      this.foreR.add(mesh);
      this.weapons[id] = mesh;
    }

    // elemental cast glow anchored to the left palm (also flickers as idle fist crackle)
    this.glowMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.glow = new THREE.Sprite(this.glowMat);
    this.glow.position.set(0, -0.325, -0.06);
    this.glow.scale.setScalar(0.42);
    this.glow.visible = false;
    this.foreL.add(this.glow);

    // idle lightning crackle around the right fist
    this.sparkMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: new THREE.Color(BOLT_GLOW[0], BOLT_GLOW[1], BOLT_GLOW[2]),
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.spark = new THREE.Sprite(this.sparkMat);
    this.spark.position.set(0, -0.325, -0.06);
    this.spark.scale.setScalar(0.24);
    this.foreR.add(this.spark);

    this.setWeapon('pulse');
    this.root.visible = false;
    this.resetMotion();
    this.applyMotion(0, { time: 0, move: 0, sprint: 0, onGround: true, velY: 0, aiming: 0, charging: false, element: null });
  }

  // ---- geometry builders (local pivots: limbs extend down -Y, character faces -Z, left = -X)

  private pelvisBucket(): Bucket {
    const b = new Bucket();
    // black baggy trouser seat
    b.add(new THREE.SphereGeometry(0.172, 8, 6), 'trousers', matrix(0, 0.01, 0, 0, 0, 0, 1.06, 0.72, 0.9));
    // gi hem over the hips
    b.add(new THREE.CylinderGeometry(0.192, 0.204, 0.085, 8), 'giDark', matrix(0, 0.0, 0, 0, 0, 0, 1, 1, 0.84));
    // brown rope belt: double wrap with a front knot and two hanging rope ends
    b.add(new THREE.TorusGeometry(0.178, 0.024, 5, 12), 'rope', matrix(0, 0.125, 0, Math.PI / 2, 0, 0, 1, 0.84, 1));
    b.add(new THREE.TorusGeometry(0.18, 0.02, 5, 12), 'ropeDark', matrix(0, 0.096, 0, Math.PI / 2, 0, 0, 1, 0.84, 1));
    b.add(new THREE.SphereGeometry(0.042, 6, 5), 'rope', matrix(0.055, 0.115, -0.155, 0, 0, 0, 1.1, 0.9, 0.8));
    b.add(new THREE.CylinderGeometry(0.016, 0.012, 0.16, 5), 'rope', matrix(0.085, 0.03, -0.158, 0.12, 0, -0.22));
    b.add(new THREE.CylinderGeometry(0.015, 0.011, 0.13, 5), 'ropeDark', matrix(0.02, 0.04, -0.162, 0.1, 0, 0.18));
    return b;
  }

  private sashBucket(): Bucket {
    const b = new Bucket();
    // cream back tail (left of spine)
    b.add(new THREE.BoxGeometry(0.088, 0.46, 0.024), 'lapel', matrix(-0.06, -0.14, 0.155, -0.14, 0, 0.06));
    b.add(new THREE.BoxGeometry(0.094, 0.038, 0.03), 'gold', matrix(-0.087, -0.355, 0.222, -0.14, 0, 0.06));
    // brown patterned back tail (right of spine)
    b.add(new THREE.BoxGeometry(0.078, 0.5, 0.024), 'tasset', matrix(0.066, -0.17, 0.16, -0.17, 0, -0.05));
    b.add(new THREE.BoxGeometry(0.07, 0.05, 0.03), 'tassetCream', matrix(0.093, -0.405, 0.242, -0.17, 0, -0.05));
    for (let i = 0; i < 3; i++) {
      b.add(
        new THREE.BoxGeometry(0.034, 0.034, 0.03),
        'gold',
        matrix(0.05 + i * 0.008, -0.06 - i * 0.1, 0.178 + i * 0.017, -0.17, 0, Math.PI / 4 - 0.05),
      );
    }
    // long patterned front-left tab hanging from the belt
    b.add(new THREE.BoxGeometry(0.082, 0.5, 0.024), 'tasset', matrix(-0.075, -0.19, -0.16, 0.1, 0, 0.07));
    b.add(new THREE.BoxGeometry(0.086, 0.04, 0.03), 'tassetCream', matrix(-0.105, -0.425, -0.19, 0.1, 0, 0.07));
    for (let i = 0; i < 3; i++) {
      b.add(
        new THREE.BoxGeometry(0.036, 0.036, 0.03),
        'gold',
        matrix(-0.055 - i * 0.009, -0.07 - i * 0.11, -0.178 - i * 0.012, 0.1, 0, Math.PI / 4 + 0.07),
      );
    }
    // side cream tab on the right hip
    b.add(new THREE.BoxGeometry(0.07, 0.42, 0.022), 'tassetCream', matrix(0.188, -0.15, 0.015, 0, 0, -0.14));
    b.add(new THREE.BoxGeometry(0.075, 0.036, 0.028), 'tasset', matrix(0.218, -0.345, 0.015, 0, 0, -0.14));
    return b;
  }

  private torsoBucket(): Bucket {
    const b = new Bucket();
    // black sleeveless gi: tapered chest with a slight forward pectoral mass
    b.add(new THREE.CylinderGeometry(0.228, 0.168, 0.38, 8), 'gi', matrix(0, 0.27, 0, 0, 0, 0, 1, 1, 0.8));
    b.add(new THREE.SphereGeometry(0.2, 8, 6), 'gi', matrix(0, 0.335, -0.012, 0, 0, 0, 1.1, 0.66, 0.72));
    // sleeveless armhole caps (tucked in so the bare shoulders stay visible)
    b.add(new THREE.SphereGeometry(0.074, 7, 5), 'gi', matrix(0.2, 0.428, 0, 0, 0, -0.2, 0.8, 0.88, 0.95));
    b.add(new THREE.SphereGeometry(0.074, 7, 5), 'gi', matrix(-0.2, 0.428, 0, 0, 0, 0.2, 0.8, 0.88, 0.95));

    // white undershirt draped in the open V neckline
    const shirtShape = new THREE.Shape();
    shirtShape.moveTo(-0.078, 0.085);
    shirtShape.lineTo(0.078, 0.085);
    shirtShape.lineTo(0, -0.07);
    shirtShape.closePath();
    b.add(new THREE.ShapeGeometry(shirtShape), 'shirt', matrix(0, 0.395, -0.17, -0.08, Math.PI, 0));

    // crossed cream sash lapels (kimono wrap): left shoulder → right waist over the top,
    // right shoulder tucked underneath at the sternum
    b.add(new THREE.BoxGeometry(0.058, 0.4, 0.03), 'lapel', matrix(-0.021, 0.305, -0.166, -0.11, 0, 0.592));
    b.add(new THREE.BoxGeometry(0.054, 0.28, 0.028), 'lapelShade', matrix(0.06, 0.355, -0.157, -0.11, 0, -0.559));
    // gold piping along the inner neckline edges of both lapels
    b.add(new THREE.BoxGeometry(0.015, 0.39, 0.014), 'gold', matrix(0.017, 0.305, -0.17, -0.11, 0, 0.592));
    b.add(new THREE.BoxGeometry(0.014, 0.27, 0.014), 'gold', matrix(0.025, 0.355, -0.161, -0.11, 0, -0.559));
    // bunched sash knot where the lapels meet the belt
    b.add(new THREE.SphereGeometry(0.05, 6, 5), 'lapel', matrix(0.055, 0.115, -0.152, 0, 0, 0, 1.2, 0.85, 0.7));

    // gold-trimmed standing collar + neck
    b.add(new THREE.CylinderGeometry(0.108, 0.15, 0.088, 8), 'giDark', matrix(0, 0.475, 0, 0, 0, 0, 1, 1, 0.85));
    b.add(new THREE.TorusGeometry(0.11, 0.014, 4, 10), 'gold', matrix(0, 0.516, 0, Math.PI / 2, 0, 0, 1, 0.85, 1));
    b.add(new THREE.CylinderGeometry(0.06, 0.068, 0.11, 7), 'skin', matrix(0, 0.545, 0));

    // gold dragon embroidery coiling over the left chest, laid on top of the lapel
    const frontZ = (x: number) => -0.188 + Math.abs(x) * 0.08;
    const dragon: Array<[number, number, number, number]> = [
      // x, y, radius, tilt
      [-0.134, 0.398, 0.024, 0.5], // head
      [-0.106, 0.373, 0.017, 0.2],
      [-0.084, 0.344, 0.016, 0.9],
      [-0.107, 0.314, 0.016, 0.4],
      [-0.117, 0.278, 0.015, 1.1],
      [-0.084, 0.252, 0.015, 0.2],
      [-0.056, 0.27, 0.014, 1.0],
      [-0.031, 0.242, 0.013, 0.4],
      [-0.023, 0.206, 0.012, 0.9],
      [-0.047, 0.178, 0.01, 0.5],
    ];
    for (const [x, y, r, tilt] of dragon) {
      b.add(
        new THREE.SphereGeometry(r, 6, 4),
        'goldBright',
        matrix(x, y, frontZ(x) - 0.006, 0, 0, tilt, 1, 1.15, 0.42),
      );
    }
    // dragon horns, snout and whisker spikes
    b.add(new THREE.BoxGeometry(0.034, 0.012, 0.012), 'gold', matrix(-0.155, 0.42, frontZ(-0.155) - 0.006, 0, 0, -0.75));
    b.add(new THREE.BoxGeometry(0.03, 0.011, 0.012), 'gold', matrix(-0.163, 0.398, frontZ(-0.163) - 0.006, 0, 0, -0.15));
    b.add(new THREE.BoxGeometry(0.012, 0.052, 0.012), 'gold', matrix(-0.108, 0.32, frontZ(-0.108) - 0.006, 0, 0, 0.5));
    b.add(new THREE.BoxGeometry(0.012, 0.052, 0.012), 'gold', matrix(-0.062, 0.294, frontZ(-0.062) - 0.006, 0, 0, -0.5));

    // gold trim down the spine + back emblem so the rear silhouette still reads
    b.add(new THREE.BoxGeometry(0.026, 0.3, 0.02), 'gold', matrix(0, 0.29, 0.176, 0.08, 0, 0));
    b.add(new THREE.BoxGeometry(0.075, 0.075, 0.024), 'gold', matrix(0, 0.365, 0.172, 0.08, 0, Math.PI / 4));
    b.add(new THREE.SphereGeometry(0.022, 6, 4), 'giDark', matrix(0, 0.365, 0.184, 0, 0, 0, 1, 1, 0.5));
    b.add(new THREE.BoxGeometry(0.19, 0.024, 0.02), 'giDark', matrix(0, 0.435, 0.156, 0.12, 0, 0));
    return b;
  }

  private headBucket(): Bucket {
    const b = new Bucket();
    // skull + jawline
    b.add(new THREE.SphereGeometry(0.132, 10, 8), 'skin', matrix(0, 0.11, 0, 0, 0, 0, 0.94, 1.04, 0.97));
    b.add(new THREE.SphereGeometry(0.095, 8, 6), 'skin', matrix(0, 0.05, -0.04, 0, 0, 0, 0.94, 0.86, 0.86));
    // ears
    b.add(new THREE.SphereGeometry(0.03, 6, 5), 'skin', matrix(0.124, 0.105, 0.01, 0, 0, 0, 0.42, 1, 0.75));
    b.add(new THREE.SphereGeometry(0.03, 6, 5), 'skin', matrix(-0.124, 0.105, 0.01, 0, 0, 0, 0.42, 1, 0.75));
    // sharp eyes: narrow white slits, amber iris, dark pupil
    for (const side of [-1, 1] as const) {
      const x = side * 0.052;
      b.add(new THREE.SphereGeometry(0.016, 6, 4), 'shirt', matrix(x, 0.118, -0.114, 0, 0, side * 0.16, 1.25, 0.4, 0.35));
      b.add(new THREE.SphereGeometry(0.0095, 6, 4), 'iris', matrix(x - side * 0.002, 0.117, -0.121, 0, 0, 0, 0.95, 1.0, 0.5));
      b.add(new THREE.SphereGeometry(0.0045, 5, 4), 'ink', matrix(x - side * 0.002, 0.117, -0.125));
      // sharp brows angled down toward the nose
      b.add(new THREE.BoxGeometry(0.062, 0.017, 0.018), 'hair', matrix(x, 0.147, -0.116, 0, side * 0.14, side * 0.3));
    }
    // nose + confident smirk (tilted mouth line with a lifted corner)
    b.add(new THREE.BoxGeometry(0.018, 0.042, 0.03), 'skin', matrix(0, 0.088, -0.123, 0.24, 0, 0));
    b.add(new THREE.BoxGeometry(0.026, 0.01, 0.014), 'skinShade', matrix(0, 0.07, -0.12));
    b.add(new THREE.BoxGeometry(0.042, 0.007, 0.012), 'ink', matrix(0.011, 0.041, -0.124, 0, 0, 0.12));
    b.add(new THREE.BoxGeometry(0.008, 0.016, 0.01), 'ink', matrix(0.031, 0.049, -0.12, 0, 0, 0.12));

    // black tousled hair: cap sits back from the face, spikes over the crown and brow
    b.add(new THREE.SphereGeometry(0.138, 9, 7), 'hair', matrix(0, 0.15, 0.035, 0, 0, 0, 0.99, 0.9, 1.0));
    // forehead fringe
    b.add(new THREE.ConeGeometry(0.05, 0.15, 5), 'hair', matrix(0.0, 0.205, -0.09, -1.75, 0, 0.05));
    b.add(new THREE.ConeGeometry(0.047, 0.14, 5), 'hair', matrix(0.068, 0.198, -0.078, -1.85, 0, -0.42));
    b.add(new THREE.ConeGeometry(0.047, 0.14, 5), 'hair', matrix(-0.068, 0.198, -0.078, -1.85, 0, 0.42));
    b.add(new THREE.ConeGeometry(0.045, 0.13, 5), 'hair', matrix(0.116, 0.168, -0.04, -1.7, 0, -0.75));
    b.add(new THREE.ConeGeometry(0.045, 0.13, 5), 'hair', matrix(-0.116, 0.168, -0.04, -1.7, 0, 0.75));
    // crown spikes (tousled, uneven directions)
    b.add(new THREE.ConeGeometry(0.058, 0.18, 5), 'hair', matrix(0.01, 0.26, 0.0, 0.18, 0, -0.16));
    b.add(new THREE.ConeGeometry(0.052, 0.16, 5), 'hair', matrix(-0.072, 0.25, 0.02, 0.12, 0, 0.46));
    b.add(new THREE.ConeGeometry(0.052, 0.16, 5), 'hair', matrix(0.078, 0.25, 0.025, -0.05, 0, -0.52));
    b.add(new THREE.ConeGeometry(0.05, 0.17, 5), 'hair', matrix(0.0, 0.24, 0.092, 0.62, 0, 0.08));
    b.add(new THREE.ConeGeometry(0.046, 0.15, 5), 'hair', matrix(-0.072, 0.22, 0.1, 0.56, 0, 0.52));
    b.add(new THREE.ConeGeometry(0.046, 0.15, 5), 'hair', matrix(0.072, 0.22, 0.1, 0.56, 0, -0.52));
    b.add(new THREE.ConeGeometry(0.044, 0.14, 5), 'hair', matrix(0.032, 0.252, -0.05, -0.4, 0, -0.28));
    // blue-black sheen strands on the crown
    b.add(new THREE.BoxGeometry(0.02, 0.095, 0.022), 'hairSheen', matrix(-0.036, 0.252, 0.012, 0.25, 0.3, 0.32));
    b.add(new THREE.BoxGeometry(0.018, 0.08, 0.02), 'hairSheen', matrix(0.05, 0.238, 0.05, 0.3, -0.3, -0.3));
    // sideburns and nape hair
    b.add(new THREE.BoxGeometry(0.02, 0.08, 0.04), 'hair', matrix(0.121, 0.112, -0.042, 0, 0, 0.08));
    b.add(new THREE.BoxGeometry(0.02, 0.08, 0.04), 'hair', matrix(-0.121, 0.112, -0.042, 0, 0, -0.08));
    b.add(new THREE.BoxGeometry(0.175, 0.1, 0.07), 'hair', matrix(0, 0.065, 0.11, 0, 0, 0));
    b.add(new THREE.ConeGeometry(0.04, 0.11, 5), 'hair', matrix(0.062, 0.03, 0.118, 2.85, 0, -0.15));
    b.add(new THREE.ConeGeometry(0.04, 0.11, 5), 'hair', matrix(-0.062, 0.03, 0.118, 2.85, 0, 0.15));
    b.add(new THREE.ConeGeometry(0.045, 0.13, 5), 'hair', matrix(0, 0.015, 0.128, 2.95, 0, 0.05));
    return b;
  }

  private hairTailBucket(): Bucket {
    const b = new Bucket();
    // loose strands trailing down and back from the nape (swayed by the hairTail group)
    b.add(new THREE.ConeGeometry(0.044, 0.3, 5), 'hair', matrix(0.0, -0.11, 0.06, 2.6, 0, 0));
    b.add(new THREE.ConeGeometry(0.036, 0.23, 5), 'hair', matrix(0.048, -0.08, 0.05, 2.5, 0, -0.26));
    b.add(new THREE.ConeGeometry(0.034, 0.21, 5), 'hair', matrix(-0.048, -0.07, 0.055, 2.56, 0, 0.24));
    b.add(new THREE.ConeGeometry(0.03, 0.16, 5), 'hairSheen', matrix(0.012, -0.05, 0.075, 2.45, 0, -0.08));
    return b;
  }

  private upperArmBucket(side: -1 | 1): Bucket {
    const b = new Bucket();
    // bare muscular arm: deltoid, bicep, elbow
    b.add(new THREE.SphereGeometry(0.088, 7, 5), 'skin', matrix(0, 0.01, 0, 0, 0, 0, 1.02, 0.9, 0.98));
    b.add(new THREE.CylinderGeometry(0.072, 0.058, 0.19, 7), 'skin', matrix(0, -0.1, 0));
    b.add(new THREE.SphereGeometry(0.066, 7, 5), 'skin', matrix(0, -0.095, -0.012, 0, 0, 0, 0.95, 1.14, 0.9));
    b.add(new THREE.SphereGeometry(0.054, 6, 5), 'skin', matrix(0, -0.2, 0));
    if (side === 1) {
      // white cloth band wrapped around the right bicep with trailing tails
      b.add(new THREE.CylinderGeometry(0.077, 0.073, 0.055, 8), 'wrap', matrix(0, -0.09, 0, 0, 0, 0.06));
      b.add(new THREE.BoxGeometry(0.022, 0.14, 0.014), 'wrap', matrix(0.022, -0.115, 0.085, 0.5, 0, 0.22));
      b.add(new THREE.BoxGeometry(0.02, 0.1, 0.012), 'lapelShade', matrix(-0.005, -0.11, 0.09, 0.68, 0, 0.34));
    } else {
      // layered left-shoulder pauldron with gold rim, top ridge and emblem
      b.add(new THREE.SphereGeometry(0.118, 8, 6), 'pauldron', matrix(-0.022, 0.042, 0, 0, 0, -0.12, 1.12, 0.78, 1.02));
      b.add(new THREE.SphereGeometry(0.108, 8, 5), 'giDark', matrix(-0.036, -0.022, 0, 0, 0, -0.16, 1.02, 0.52, 0.96));
      b.add(new THREE.TorusGeometry(0.102, 0.013, 4, 12), 'gold', matrix(-0.022, 0.008, 0, Math.PI / 2 + 0.08, 0, 0, 1.1, 0.95, 1));
      b.add(new THREE.BoxGeometry(0.024, 0.022, 0.17), 'pauldronLit', matrix(-0.044, 0.105, 0, 0, 0, -0.22));
      b.add(new THREE.SphereGeometry(0.026, 6, 4), 'gold', matrix(-0.086, 0.05, -0.055, 0, 0, 0, 1, 1, 0.6));
      b.add(new THREE.BoxGeometry(0.05, 0.014, 0.07), 'pauldronLit', matrix(-0.075, -0.055, 0, 0, 0, -0.45));
    }
    return b;
  }

  private forearmBucket(side: -1 | 1): Bucket {
    const b = new Bucket();
    // muscular forearm upper half, then white cloth wraps down to the wrist
    b.add(new THREE.CylinderGeometry(0.054, 0.05, 0.1, 7), 'skin', matrix(0, -0.05, 0));
    b.add(new THREE.SphereGeometry(0.058, 7, 5), 'skin', matrix(0, -0.048, -0.008, 0, 0, 0, 0.95, 1.12, 0.9));
    b.add(new THREE.CylinderGeometry(0.058, 0.055, 0.066, 8), 'wrap', matrix(0, -0.118, 0, 0, 0, 0.14));
    b.add(new THREE.CylinderGeometry(0.056, 0.053, 0.064, 8), 'lapelShade', matrix(0, -0.172, 0, 0, 0, -0.12));
    b.add(new THREE.CylinderGeometry(0.053, 0.049, 0.06, 8), 'wrap', matrix(0, -0.224, 0, 0, 0, 0.15));
    // dark fingerless glove: cuff, palm, knuckle plate, exposed fingertips
    b.add(new THREE.CylinderGeometry(0.053, 0.05, 0.036, 8), 'glove', matrix(0, -0.252, 0));
    b.add(new THREE.SphereGeometry(0.05, 8, 6), 'glove', matrix(0, -0.292, 0, 0, 0, 0, 0.86, 1.1, 0.82));
    b.add(new THREE.BoxGeometry(0.064, 0.03, 0.05), 'glovePlate', matrix(0, -0.316, -0.02));
    b.add(new THREE.BoxGeometry(0.017, 0.05, 0.03), 'skin', matrix(-0.022, -0.348, -0.014));
    b.add(new THREE.BoxGeometry(0.018, 0.054, 0.032), 'skin', matrix(0.0, -0.352, -0.016));
    b.add(new THREE.BoxGeometry(0.017, 0.05, 0.03), 'skin', matrix(0.022, -0.348, -0.014));
    b.add(new THREE.BoxGeometry(0.018, 0.042, 0.03), 'glove', matrix(-0.044, -0.305, -0.018, 0, 0, 0.3));
    if (side === -1) {
      // prayer-bead bracelet around the left wrist, with a small hanging bead
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const bx = Math.cos(a) * 0.058;
        const bz = Math.sin(a) * 0.056;
        b.add(new THREE.SphereGeometry(0.014, 5, 4), i % 2 === 0 ? 'bead' : 'beadLight', matrix(bx, -0.205, bz));
      }
      b.add(new THREE.SphereGeometry(0.016, 5, 4), 'beadLight', matrix(0.024, -0.238, -0.048));
      b.add(new THREE.CylinderGeometry(0.006, 0.006, 0.03, 4), 'ropeDark', matrix(0.022, -0.222, -0.045, 0.2, 0, 0.1));
    }
    // lightning-blue crackle woven around the fist and forearm
    const bolts: Array<[number, number, number, number, number, number]> = [
      // x, y, z, rz, rx, length
      [0.048, -0.3, -0.032, 0.5, 0.3, 0.12],
      [-0.048, -0.3, -0.036, -0.55, -0.2, 0.1],
      [0.022, -0.36, -0.046, 0.32, 0.5, 0.075],
      [-0.028, -0.345, -0.048, -0.42, 0.4, 0.07],
      [0.052, -0.17, -0.03, 0.9, 0.1, 0.08],
      [-0.052, -0.205, -0.03, -0.85, -0.1, 0.07],
    ];
    for (const [x, y, z, rz, rx, len] of bolts) {
      b.add(new THREE.BoxGeometry(0.012, len, 0.012), 'bolt', matrix(x, y, z, rx, 0, rz));
    }
    b.add(new THREE.SphereGeometry(0.016, 5, 4), 'bolt', matrix(side * 0.02, -0.325, -0.04, 0, 0, 0, 1.2, 0.8, 0.5));
    return b;
  }

  private thighBucket(): Bucket {
    const b = new Bucket();
    // baggy black martial-arts trouser leg
    b.add(
      new THREE.CylinderGeometry(0.132, 0.104, THIGH_LEN, 8),
      'trousers',
      matrix(0, -THIGH_LEN / 2, 0, 0, 0, 0, 1.02, 1, 0.98),
    );
    b.add(new THREE.SphereGeometry(0.126, 8, 5), 'trousers', matrix(0, -0.1, 0, 0, 0, 0, 1.06, 0.55, 1.04));
    b.add(new THREE.SphereGeometry(0.102, 7, 5), 'trousers', matrix(0, -THIGH_LEN + 0.02, 0, 0, 0, 0, 1.02, 0.82, 1.0));
    return b;
  }

  private shinBucket(): Bucket {
    const b = new Bucket();
    // trouser leg blousing over the top of the boot
    b.add(new THREE.CylinderGeometry(0.114, 0.088, 0.17, 8), 'trousers', matrix(0, -0.075, 0, 0, 0, 0, 1.02, 1, 0.98));
    b.add(new THREE.CylinderGeometry(0.1, 0.092, 0.05, 8), 'trousers', matrix(0, -0.165, 0, 0, 0, 0, 1.02, 1, 1.0));
    // brown combat boot shaft: cloth wrap, shaft, straps and laces (the foot below the ankle is a child group)
    b.add(new THREE.CylinderGeometry(0.088, 0.082, 0.048, 8), 'bootDark', matrix(0, -0.205, 0));
    b.add(new THREE.CylinderGeometry(0.08, 0.07, 0.19, 8), 'boot', matrix(0, -0.3, 0));
    b.add(new THREE.CylinderGeometry(0.083, 0.083, 0.02, 8), 'bootDark', matrix(0, -0.252, 0));
    b.add(new THREE.CylinderGeometry(0.075, 0.072, 0.02, 8), 'bootDark', matrix(0, -0.33, 0));
    for (let i = 0; i < 3; i++) {
      const y = -0.235 - i * 0.045;
      b.add(new THREE.BoxGeometry(0.05, 0.011, 0.012), 'lace', matrix(0, y, -0.074, 0, 0, 0.5));
      b.add(new THREE.BoxGeometry(0.05, 0.011, 0.012), 'lace', matrix(0, y, -0.074, 0, 0, -0.5));
    }
    // ankle cuff hides the joint gap when the foot rolls heel→toe
    b.add(new THREE.SphereGeometry(0.071, 7, 5), 'bootDark', matrix(0, -0.352, 0, 0, 0, 0, 1, 0.85, 1));
    return b;
  }

  /** Boot foot below the ankle joint (origin = ankle; sole bottom at -ANKLE_H, toe at -Z). */
  private footBucket(): Bucket {
    const b = new Bucket();
    b.add(new THREE.BoxGeometry(0.105, 0.075, 0.23), 'boot', matrix(0, -0.05, -0.05));
    b.add(new THREE.BoxGeometry(0.098, 0.066, 0.075), 'bootDark', matrix(0, -0.052, -0.152));
    b.add(new THREE.BoxGeometry(0.1, 0.05, 0.06), 'bootDark', matrix(0, -0.06, 0.055));
    b.add(new THREE.BoxGeometry(0.112, 0.03, 0.25), 'sole', matrix(0, -0.1, -0.055));
    return b;
  }

  private weaponBucket(id: WeaponId): Bucket {
    const b = new Bucket();
    // authored pointing down -Y from the grip at origin (matches the hanging/raised forearm)
    if (id === 'pulse') {
      b.add(new THREE.BoxGeometry(0.075, 0.4, 0.1), 'iron', matrix(0, -0.15, 0));
      b.add(new THREE.BoxGeometry(0.05, 0.27, 0.03), 'ironDark', matrix(0, -0.17, 0.062));
      b.add(new THREE.CylinderGeometry(0.022, 0.026, 0.24, 6), 'ironDark', matrix(0, -0.45, 0));
      b.add(new THREE.CylinderGeometry(0.045, 0.045, 0.05, 6), 'brass', matrix(0, -0.17, 0));
      b.add(new THREE.BoxGeometry(0.06, 0.17, 0.09), 'wood', matrix(0, 0.05, 0.02));
      b.add(new THREE.SphereGeometry(0.02, 6, 5), 'tealGlow', matrix(0, -0.25, -0.055));
    } else if (id === 'breacher') {
      b.add(new THREE.BoxGeometry(0.07, 0.3, 0.09), 'wood', matrix(0, -0.05, 0));
      b.add(new THREE.CylinderGeometry(0.036, 0.042, 0.44, 7), 'ironDark', matrix(0, -0.38, 0));
      b.add(new THREE.CylinderGeometry(0.047, 0.047, 0.05, 7), 'brass', matrix(0, -0.2, 0));
      b.add(new THREE.BoxGeometry(0.075, 0.04, 0.1), 'iron', matrix(0, -0.1, 0));
      b.add(new THREE.SphereGeometry(0.018, 6, 5), 'ember', matrix(0, -0.17, 0.05));
    } else if (id === 'rail') {
      b.add(new THREE.BoxGeometry(0.032, 0.92, 0.055), 'wood', matrix(0, -0.42, 0, 0, 0, 0.06));
      b.add(new THREE.BoxGeometry(0.05, 0.2, 0.065), 'bootDark', matrix(0, -0.04, 0));
      b.add(new THREE.BoxGeometry(0.008, 0.86, 0.01), 'steel', matrix(0, -0.42, 0.085));
      b.add(new THREE.BoxGeometry(0.056, 0.06, 0.062), 'brass', matrix(0, -0.3, 0));
    } else {
      b.add(new THREE.BoxGeometry(0.042, 0.18, 0.05), 'ironDark', matrix(0, -0.02, 0));
      b.add(new THREE.BoxGeometry(0.09, 0.022, 0.1), 'brass', matrix(0, -0.115, 0));
      b.add(new THREE.BoxGeometry(0.018, 0.62, 0.052), 'steel', matrix(0, -0.43, 0));
      b.add(new THREE.BoxGeometry(0.014, 0.54, 0.014), 'brass', matrix(0, -0.41, -0.03));
    }
    return b;
  }

  private makeMesh(bucket: Bucket, outline = true): THREE.Mesh {
    return bucket.build(this.batchMat, outline ? this.outlineMat : null, this.outlineMeshes);
  }

  // ---- public API

  setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  get visible(): boolean {
    return this.root.visible;
  }

  setWeapon(id: WeaponId): void {
    this.weapon = id;
    for (const key of Object.keys(this.weapons) as WeaponId[]) this.weapons[key].visible = key === id;
  }

  setElement(id: ElementId | null): void {
    this.element = id;
    if (id) {
      const g = ELEMENTS[id].glow;
      this.glowBase.setRGB(g[0], g[1], g[2]);
    }
  }

  /** Recoil / blade-swing kick, 0..1.5. */
  kick(strength = 1): void {
    this.kickAmt = Math.min(1.5, this.kickAmt + strength);
  }

  /** Start the one-handed cast pose. */
  cast(element: ElementId, duration = 0.3): void {
    this.element = element;
    const g = ELEMENTS[element].glow;
    this.glowBase.setRGB(g[0], g[1], g[2]);
    this.castT = Math.max(this.castT, duration);
  }

  /** Apply quality tier rules: ink outlines and shadow casting follow the profile. */
  setQuality(q: QualitySettings): void {
    for (const hull of this.outlineMeshes) hull.visible = q.outlines;
    const shadows = q.enemyShadows && q.shadow > 0;
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      if (m.userData.inkOutline) return;
      m.castShadow = shadows;
      m.receiveShadow = false;
    });
  }

  leftHandWorld(out: THREE.Vector3): THREE.Vector3 {
    return this.leftHand.getWorldPosition(out);
  }

  muzzleWorld(out: THREE.Vector3): THREE.Vector3 {
    return this.muzzle.getWorldPosition(out);
  }

  /** Chest-height ray anchor for elemental cast origins. */
  castOrigin(out: THREE.Vector3): THREE.Vector3 {
    return out.set(this.root.position.x, this.root.position.y + 1.24, this.root.position.z);
  }

  // ---- MOVE-V1 locomotion API (extra helpers beyond the Avatar contract)

  /** Lab helper: restart the gait cycle at left-foot contact without touching damped state. */
  resetPhase(): void {
    this.phase = 0;
  }

  /** Lab diagnostic: world-space heel and ball contact points of one boot (call after update). */
  footPointsWorld(side: -1 | 1, heel: THREE.Vector3, ball: THREE.Vector3): void {
    const foot = side < 0 ? this.footL : this.footR;
    this.root.updateMatrixWorld(true);
    heel.set(0, -ANKLE_H, HEEL_Z);
    ball.set(0, -ANKLE_H, -BALL_Z);
    foot.localToWorld(heel);
    foot.localToWorld(ball);
  }

  /** Restart every locomotion state value (deterministic lab capture / seek). */
  resetMotion(): void {
    this.phase = 0;
    this.moveT = 0;
    this.sprintT = 0;
    this.aimT = 0;
    this.airT = 0;
    this.fwdT = 0;
    this.strafeT = 0;
    this.landT = 0;
    this.landDur = 0.3;
    this.landImpact = 0;
    this.launchT = 0;
    this.riseW = 0;
    this.fallW = 0;
    this.turnRate = 0;
    this.prevYaw = this.root.rotation.y;
    this.yawInit = false;
    this.prevOnGround = true;
    this.prevVelY = 0;
    this.lastOnGround = true;
    this.kickAmt = 0;
    this.castT = 0;
    this.castBlend = 0;
    this.chargeT = 0;
    this.spr.fill(0);
    this.dbgOmega = 0;
    this.dbgStance = 0.5;
    this.dbgStride = 0;
    this.dbgMoveOn = 0;
    this.dbgSprintW = 0;
    this.dbgRunW = 0;
    this.dbgStrafeW = 0;
    this.dbgStrafeD = 1;
    this.dbgStrafeScale = 1;
    this.dbgFwdSign = 1;
    this.dbgOmegaStrafe = GAIT_STRAFE.omega;
    this.dbgStrideStrafe = GAIT_STRAFE.strideF + GAIT_STRAFE.strideB;
    this.dbgStanceStrafe = GAIT_STRAFE.stance;
  }

  /**
   * Ground velocity (m/s, local frame: +fwd = forward/-Z, +lat = right/+X) implied by the
   * current foot-planting cycle. Moving the root by this each frame keeps stance feet planted.
   */
  impliedSpeed(out: { fwd: number; lat: number }): void {
    if (this.airT > 0.35 || this.landT > 0) {
      out.fwd = 0;
      out.lat = 0;
      return;
    }
    const cycF = this.dbgOmega / (TAU * this.dbgStance);
    const cycS = this.dbgOmegaStrafe / (TAU * this.dbgStanceStrafe);
    out.fwd = this.dbgStride * cycF * this.dbgFwdSign * (1 - this.dbgStrafeW) * this.dbgMoveOn;
    out.lat = this.dbgStrideStrafe * cycS * this.dbgStrafeD * this.dbgStrafeW * this.dbgMoveOn;
  }

  /** Snapshot of the locomotion solver for lab diagnostics and foot-plant verification. */
  debugState(): MoveDebugState {
    const u = fract(this.phase / TAU);
    return {
      phase: this.phase,
      uL: u,
      uR: fract(u + 0.5),
      stanceL: u < this.dbgStance,
      stanceR: fract(u + 0.5) < this.dbgStance,
      gaitStance: this.dbgStance,
      gaitStride: this.dbgStride,
      omega: this.dbgOmega,
      moveOn: this.dbgMoveOn,
      sprintW: this.dbgSprintW,
      runW: this.dbgRunW,
      strafeW: this.dbgStrafeW,
      airT: this.airT,
      landT: this.landT,
      landImpact: this.landImpact,
      launchT: this.launchT,
      turnRate: this.turnRate,
      bodyY: this.body.position.y,
      grounded: this.lastOnGround,
    };
  }

  update(dt: number, s: AvatarUpdate): void {
    this.applyMotion(clamp(dt, 0, 0.05), s as MoveUpdate);
  }

  // ---- solver helpers

  private spring(idx: number, target: number, k: number, c: number, dt: number): number {
    if (dt <= 0) return this.spr[idx]!;
    const x = this.spr[idx]!;
    const v = this.spr[idx + 1]! + ((target - x) * k - this.spr[idx + 1]! * c) * dt;
    this.spr[idx] = x + v * dt;
    this.spr[idx + 1] = v;
    return this.spr[idx]!;
  }

  private landCurve(): number {
    if (this.landT <= 0 || this.landDur <= 0) return 0;
    const tau = 1 - this.landT / this.landDur;
    let c: number;
    if (tau < 0.12) c = 1 - Math.pow(1 - tau / 0.12, 3);
    else if (tau < 0.3) c = 1;
    else c = Math.pow(1 - smooth01((tau - 0.3) / 0.7), 1.35);
    return c * this.landImpact;
  }

  private blendGait(runB: number, spB: number): void {
    const g = this.gait;
    g.strideF = lerp(lerp(GAIT_WALK.strideF, GAIT_RUN.strideF, runB), GAIT_SPRINT.strideF, spB);
    g.strideB = lerp(lerp(GAIT_WALK.strideB, GAIT_RUN.strideB, runB), GAIT_SPRINT.strideB, spB);
    g.stance = lerp(lerp(GAIT_WALK.stance, GAIT_RUN.stance, runB), GAIT_SPRINT.stance, spB);
    g.omega = lerp(lerp(GAIT_WALK.omega, GAIT_RUN.omega, runB), GAIT_SPRINT.omega, spB);
    g.hipDrop = lerp(lerp(GAIT_WALK.hipDrop, GAIT_RUN.hipDrop, runB), GAIT_SPRINT.hipDrop, spB);
    g.lean = lerp(lerp(GAIT_WALK.lean, GAIT_RUN.lean, runB), GAIT_SPRINT.lean, spB);
    g.lift = lerp(lerp(GAIT_WALK.lift, GAIT_RUN.lift, runB), GAIT_SPRINT.lift, spB);
    g.bob = lerp(lerp(GAIT_WALK.bob, GAIT_RUN.bob, runB), GAIT_SPRINT.bob, spB);
    g.sway = lerp(lerp(GAIT_WALK.sway, GAIT_RUN.sway, runB), GAIT_SPRINT.sway, spB);
    g.pelvisYaw = lerp(lerp(GAIT_WALK.pelvisYaw, GAIT_RUN.pelvisYaw, runB), GAIT_SPRINT.pelvisYaw, spB);
    g.twist = lerp(lerp(GAIT_WALK.twist, GAIT_RUN.twist, runB), GAIT_SPRINT.twist, spB);
    g.roll = lerp(lerp(GAIT_WALK.roll, GAIT_RUN.roll, runB), GAIT_SPRINT.roll, spB);
    g.strike = lerp(lerp(GAIT_WALK.strike, GAIT_RUN.strike, runB), GAIT_SPRINT.strike, spB);
    g.toeOff = lerp(lerp(GAIT_WALK.toeOff, GAIT_RUN.toeOff, runB), GAIT_SPRINT.toeOff, spB);
    g.rail = lerp(lerp(GAIT_WALK.rail, GAIT_RUN.rail, runB), GAIT_SPRINT.rail, spB);
  }

  /**
   * Analytic 2-bone leg IK: places the ankle at (tx, ty, tz) in root space, rolling the leg
   * out to the target plane (Z), pitching thigh+knee in that plane (X), then counter-rotating
   * the ankle so the sole keeps the requested pitch/yaw in root space.
   */
  private solveLeg(
    leg: THREE.Group,
    shin: THREE.Group,
    foot: THREE.Group,
    side: -1 | 1,
    tx: number,
    ty: number,
    tz: number,
    footPitch: number,
    footYaw: number,
    bx: number,
    by: number,
    bz: number,
    pelvisYaw: number,
  ): void {
    const cs = Math.cos(pelvisYaw);
    const sn = Math.sin(pelvisYaw);
    const lx = side * HIP_HALF;
    const hx = bx + lx * cs;
    const hy = by + HIP_JOINT_Y;
    const hz = bz - lx * sn;
    const rx = tx - hx;
    const ry = ty - hy;
    const rz = tz - hz;
    // hip → ankle in pelvis-local space (Ry(-pelvisYaw))
    const dx = rx * cs - rz * sn;
    const dz = rx * sn + rz * cs;
    const dy = ry;
    const down = -dy;
    const roll = Math.atan2(dx, down > 1e-4 ? down : 1e-4);
    const a = Math.sqrt(dx * dx + dy * dy);
    const f = -dz;
    const dist = Math.sqrt(a * a + dz * dz);
    const D = clamp(dist, LEG_MIN, LEG_MAX);
    const alpha = Math.atan2(f, a);
    const cosKnee = clamp((THIGH_LEN * THIGH_LEN + SHIN_LEN * SHIN_LEN - D * D) / (2 * THIGH_LEN * SHIN_LEN), -1, 1);
    const knee = Math.PI - Math.acos(cosKnee);
    const cosG = clamp((THIGH_LEN * THIGH_LEN + D * D - SHIN_LEN * SHIN_LEN) / (2 * THIGH_LEN * D), -1, 1);
    const thighPitch = alpha + Math.acos(cosG);
    leg.rotation.x = thighPitch;
    leg.rotation.z = roll;
    shin.rotation.x = -knee;
    foot.rotation.x = footPitch - thighPitch + knee;
    foot.rotation.z = -roll;
    foot.rotation.y = footYaw;
  }

  /**
   * Forward/back gait foot target. Writes [x, y, z, pitch, yaw, stance] into `out`.
   * The planted contact point moves backward in root space at exactly the stride rate:
   * heel pivot during heel-strike roll → whole flat foot → ball pivot during toe-off,
   * so a root moving at impliedSpeed() keeps the boot glued to the ground.
   */
  private forwardFoot(out: Float32Array, u: number, side: -1 | 1, g: Gait, dir: number, backW: number): void {
    const pk = dir < 0 ? 0.55 : 1;
    const k = 1 - 0.22 * backW;
    const strideF = g.strideF * k;
    const strideB = g.strideB * k;
    const h = ANKLE_H;
    const zH = HEEL_Z;
    const zB = BALL_Z;
    const pToe = g.toeOff * pk;
    const pStrike = g.strike * pk;
    const yToe = h * Math.cos(pToe) + zB * Math.sin(pToe);
    const yStrike = h * Math.cos(pStrike) + zH * Math.sin(pStrike);
    // ankle z at the end of toe-off (ball pivot) and at the start of heel strike (heel pivot)
    const zToeEnd = strideB - zH - zB - (h * Math.sin(pToe) - zB * Math.cos(pToe));
    const zStrikeStart = -strideF - (-h * Math.sin(pStrike) + zH * Math.cos(pStrike));
    let x: number;
    let y: number;
    let z: number;
    let pitch: number;
    if (u < g.stance) {
      const sN = u / g.stance;
      const zHeel = -strideF + (strideF + strideB) * sN;
      if (sN < 0.22) {
        // heel-strike roll: heel planted, toes coming down
        const p = pStrike * (1 - smooth01(sN / 0.22));
        y = h * Math.cos(p) + zH * Math.sin(p);
        z = zHeel - (-h * Math.sin(p) + zH * Math.cos(p));
        pitch = p;
      } else if (sN < 0.56) {
        // flat foot
        y = h;
        z = zHeel - zH;
        pitch = 0;
      } else {
        // toe-off roll: ball planted, heel lifting over it
        const p = pToe * Math.pow(smooth01((sN - 0.56) / 0.44), 1.3);
        const zBall = zHeel - zH - zB;
        y = h * Math.cos(p) + zB * Math.sin(p);
        z = zBall - (h * Math.sin(p) - zB * Math.cos(p));
        pitch = -p;
      }
      x = side * g.rail;
      out[0] = x;
      out[1] = y;
      out[2] = z * dir;
      out[3] = pitch * dir;
      out[4] = side * 0.05 * dir;
      out[5] = 1;
    } else {
      const w = (u - g.stance) / (1 - g.stance);
      const ez = smoother01(w / 0.82);
      const arc = Math.sin(Math.PI * w);
      z = zToeEnd + (zStrikeStart - zToeEnd) * ez;
      y = lerp(yToe, yStrike, smooth01(w)) + g.lift * Math.pow(arc > 0 ? arc : 0, 0.9);
      let sp = lerp(-pToe, 0.04, smooth01(w / 0.55));
      sp = lerp(sp, pStrike, smooth01((w - 0.72) / 0.28));
      out[0] = side * g.rail;
      out[1] = y;
      out[2] = z * dir;
      out[3] = sp * dir;
      out[4] = side * 0.05 * dir;
      out[5] = 0;
    }
  }

  /** Lateral shuffle foot target (feet plant on the ground and travel opposite to the strafe). */
  private strafeFoot(out: Float32Array, u: number, side: -1 | 1, d: number, m: number): void {
    const scale = 0.85 + 0.25 * clamp(m, 0, 1.4);
    const strideF = GAIT_STRAFE.strideF * scale;
    const strideB = GAIT_STRAFE.strideB * scale;
    const stance = GAIT_STRAFE.stance;
    const rail = side * GAIT_STRAFE.rail + d * GAIT_STRAFE.railShift;
    const baseZ = side * 0.02;
    const yaw = d * 0.34 * (side === d ? 1 : 0.45);
    if (u < stance) {
      const sN = u / stance;
      out[0] = rail + d * (strideF - (strideF + strideB) * sN);
      out[1] = ANKLE_H;
      out[2] = baseZ;
      out[3] = 0;
      out[4] = yaw;
      out[5] = 1;
    } else {
      const w = (u - stance) / (1 - stance);
      out[0] = rail + d * (-strideB + (strideF + strideB) * smoother01(w));
      out[1] = ANKLE_H + GAIT_STRAFE.lift * Math.sin(Math.PI * w);
      out[2] = baseZ;
      out[3] = 0;
      out[4] = yaw;
      out[5] = 0;
    }
  }

  // ---- main locomotion solver (zero allocations)

  private applyMotion(step: number, st: MoveUpdate): void {
    const t = st.time;

    // ---------------- inputs
    const strafeIn = clamp(st.strafe ?? 0, -1.4, 1.4);
    let fwdIn: number;
    if (st.forward !== undefined) fwdIn = clamp(st.forward, -1.4, 1.4);
    else {
      const m = clamp(st.move, 0, 1.4);
      fwdIn = Math.sqrt(Math.max(0, m * m - strafeIn * strafeIn));
    }
    const speedIn = Math.min(1.45, Math.hypot(fwdIn, strafeIn));
    const sprintIn = clamp(st.sprint, 0, 1);
    const aimIn = clamp(st.aiming, 0, 1);

    // ---------------- damped state
    this.moveT = damp(this.moveT, speedIn, 14, step);
    this.sprintT = damp(this.sprintT, sprintIn, 9, step);
    this.aimT = damp(this.aimT, aimIn, 14, step);
    this.fwdT = damp(this.fwdT, fwdIn, 14, step);
    this.strafeT = damp(this.strafeT, strafeIn, 14, step);
    this.kickAmt = damp(this.kickAmt, 0, 11, step);
    this.castT = Math.max(0, this.castT - step);
    this.chargeT = damp(this.chargeT, st.charging ? 1 : 0, 14, step);
    this.castBlend = damp(this.castBlend, this.castT > 0 || st.charging ? 1 : 0, 18, step);

    // ---------------- jump / landing edges
    if (this.prevOnGround && !st.onGround && st.velY > 0.4) this.launchT = 1;
    if (!this.prevOnGround && st.onGround) {
      const impact = clamp(-this.prevVelY / 9.5, 0.18, 1.25);
      this.landImpact = impact;
      this.landDur = 0.2 + 0.17 * impact;
      this.landT = this.landDur;
      this.airT *= 0.25;
    }
    this.launchT = Math.max(0, this.launchT - step * 5.5);
    this.landT = Math.max(0, this.landT - step);
    this.airT = damp(this.airT, st.onGround ? 0 : 1, st.onGround ? 30 : 36, step);
    this.riseW = damp(this.riseW, clamp(st.velY / 3.2, 0, 1), 16, step);
    this.fallW = damp(this.fallW, clamp(-st.velY / 3.2, 0, 1), 16, step);
    this.prevOnGround = st.onGround;
    this.prevVelY = st.velY;
    this.lastOnGround = st.onGround;

    // ---------------- snappy turn: root yaw delta → turn rate
    const yaw = this.root.rotation.y;
    let turnTarget = 0;
    if (this.yawInit && step > 1e-4) {
      const dyaw = wrapPi(yaw - this.prevYaw);
      if (Math.abs(dyaw) < 1.0) turnTarget = clamp(dyaw / step, -16, 16);
    }
    this.prevYaw = yaw;
    this.yawInit = true;
    this.turnRate = damp(this.turnRate, turnTarget, 18, step);
    const turnK = clamp(this.turnRate, -12, 12);

    // ---------------- gait weights
    const speed = Math.min(1.45, Math.hypot(this.fwdT, this.strafeT));
    const moveOn = ramp(0.04, 0.34, speed);
    const runW = ramp(0.52, 0.92, speed);
    const strafeMag = Math.abs(this.strafeT);
    const strafeOn = ramp(0.1, 0.42, strafeMag) * ramp(0.1, 0.36, speed);
    const strafeW = strafeOn * clamp(strafeMag / Math.max(0.2, speed), 0, 1);
    const fwdW = 1 - strafeW;
    const sprintW = this.sprintT * ramp(0.7, 1.05, speed) * fwdW;
    const walkW = moveOn * (1 - runW) * (1 - sprintW) * fwdW;
    const runArmW = moveOn * runW * (1 - sprintW) * fwdW;
    const backW = ramp(0.15, 0.6, -this.fwdT / Math.max(0.2, speed));
    const dir = this.fwdT < -0.05 ? -1 : 1;
    const sd = this.strafeT >= 0 ? 1 : -1;
    this.blendGait(runW, sprintW);
    const g = this.gait;

    // ---------------- phase advance (frozen in air; stride-derived cadence removes stance slide)
    let omega = lerp(g.omega, GAIT_STRAFE.omega, strafeW);
    if (st.onGround && moveOn > 0.01) {
      const actual = speed * PLAYER.WALK_SPEED;
      const baseFwd = (g.strideF + g.strideB) * (1 - 0.22 * backW) * (omega / (TAU * g.stance));
      const strafeScale = 0.85 + 0.25 * clamp(strafeMag, 0, 1.4);
      const baseStrafe =
        (GAIT_STRAFE.strideF + GAIT_STRAFE.strideB) * strafeScale * (GAIT_STRAFE.omega / (TAU * GAIT_STRAFE.stance));
      const implied = lerp(baseFwd, baseStrafe, strafeW);
      omega *= clamp(actual / Math.max(0.05, implied), 1, 1.35);
      this.phase += step * omega;
      if (this.phase >= TAU) this.phase -= TAU;
    }
    this.dbgOmega = omega;
    this.dbgStance = lerp(g.stance, GAIT_STRAFE.stance, strafeW);
    this.dbgStride = (g.strideF + g.strideB) * (1 - 0.22 * backW);
    this.dbgMoveOn = moveOn;
    this.dbgSprintW = sprintW;
    this.dbgRunW = runW * (1 - sprintW);
    this.dbgStrafeW = strafeW;
    this.dbgStrafeD = sd;
    this.dbgStrafeScale = 0.85 + 0.25 * clamp(strafeMag, 0, 1.4);
    this.dbgStrideStrafe = (GAIT_STRAFE.strideF + GAIT_STRAFE.strideB) * this.dbgStrafeScale;
    this.dbgFwdSign = dir;

    // ---------------- IDLE base: low coiled ninja stance
    const breath = Math.sin(t * 1.42);
    const breathSlow = Math.sin(t * 0.52 + 1.1);
    let bodyX = breathSlow * 0.018;
    let bodyY = -0.19 - breath * 0.008;
    let bodyZ = Math.sin(t * 0.41) * 0.01;
    let pelvisYaw = -0.26 + Math.sin(t * 0.37) * 0.028;
    let spineLean = 0.32 + breath * 0.016 + Math.sin(t * 0.37) * 0.014;
    let spineTwist = 0.18 + Math.sin(t * 0.29 + 0.7) * 0.032;
    let spineRoll = 0.028 * Math.sin(t * 0.47 + 0.3);
    let headPitch = -0.18 + breath * 0.012 + Math.sin(t * 0.31) * 0.022;
    let headYaw = 0.06 + Math.sin(t * 0.33 + 1.3) * 0.065;
    let headRoll = 0.022 * Math.sin(t * 0.4);
    let fLx = -0.19;
    let fLy = ANKLE_H;
    let fLz = -0.19;
    let fLp = 0;
    let fLyaw = 0.22;
    let fRx = 0.2;
    let fRy = ANKLE_H;
    let fRz = 0.21;
    let fRp = 0;
    let fRyaw = -0.45;
    let lAx = 0.55 + breath * 0.03;
    let lAy = 0.35;
    let lAz = -0.1;
    let lFx = 1.35 + breath * 0.035;
    let lFz = 0;
    let rAx = 0.3 + breath * 0.02;
    let rAy = -0.05;
    let rAz = 0.1;
    let rFx = 0.75 + breath * 0.025;
    let rFz = 0.04;

    // ---------------- gait cycle blend
    const uL = fract(this.phase / TAU);
    const uR = fract(uL + 0.5);
    const twoU = uL * TAU;
    const c1 = Math.cos(twoU);
    const c2 = Math.cos(2 * twoU);
    if (moveOn > 0.001) {
      this.forwardFoot(this.footBufL, uL, -1, g, dir, backW);
      this.forwardFoot(this.footBufR, uR, 1, g, dir, backW);
      this.strafeFoot(this.footBufL2, uL, -1, sd, strafeMag);
      this.strafeFoot(this.footBufR2, uR, 1, sd, strafeMag);
      for (let i = 0; i < 5; i++) {
        this.footBufL[i] = lerp(this.footBufL[i]!, this.footBufL2[i]!, strafeW);
        this.footBufR[i] = lerp(this.footBufR[i]!, this.footBufR2[i]!, strafeW);
      }

      const leanMul = (1 - 0.8 * backW) * (1 - 0.25 * this.aimT);
      const fBodyX = -g.sway * c1;
      const fBodyY = -g.hipDrop * (1 - 0.3 * backW) - c2 * g.bob;
      const fPelvisYaw = -g.pelvisYaw * c1;
      const fSpineTwist = g.twist * c1;
      const fSpineLean = g.lean * leanMul + g.lean * 0.06 * c2 + backW * 0.06;
      const fSpineRoll = g.roll * c1;
      const fHeadPitch = -g.lean * 0.72 * leanMul + 0.025 * c2;
      const fHeadYaw = -(g.twist - g.pelvisYaw) * c1 * 0.85;
      const fHeadRoll = -g.roll * c1 * 0.8;

      const sm = clamp(strafeMag / 1.4, 0, 1);
      const sBodyX = sd * (0.04 + 0.035 * c1);
      const sBodyY = -(GAIT_STRAFE.hipDrop + 0.05 * sm) - c2 * 0.018;
      const sPelvisYaw = -sd * 0.14;
      const sSpineTwist = -sd * 0.27;
      const sSpineLean = 0.16 + 0.14 * sm;
      const sSpineRoll = -sd * (0.15 + 0.17 * sm);
      const sHeadPitch = -0.08;
      const sHeadYaw = sd * 0.31;
      const sHeadRoll = sd * (0.15 + 0.17 * sm) * 0.8;

      bodyX = lerp(bodyX, lerp(fBodyX, sBodyX, strafeW), moveOn);
      bodyY = lerp(bodyY, lerp(fBodyY, sBodyY, strafeW), moveOn);
      bodyZ = lerp(bodyZ, 0, moveOn);
      pelvisYaw = lerp(pelvisYaw, lerp(fPelvisYaw, sPelvisYaw, strafeW), moveOn);
      spineTwist = lerp(spineTwist, lerp(fSpineTwist, sSpineTwist, strafeW), moveOn);
      spineLean = lerp(spineLean, lerp(fSpineLean, sSpineLean, strafeW), moveOn);
      spineRoll = lerp(spineRoll, lerp(fSpineRoll, sSpineRoll, strafeW), moveOn);
      headPitch = lerp(headPitch, lerp(fHeadPitch, sHeadPitch, strafeW), moveOn);
      headYaw = lerp(headYaw, lerp(fHeadYaw, sHeadYaw, strafeW), moveOn);
      headRoll = lerp(headRoll, lerp(fHeadRoll, sHeadRoll, strafeW), moveOn);

      fLx = lerp(fLx, this.footBufL[0]!, moveOn);
      fLy = lerp(fLy, this.footBufL[1]!, moveOn);
      fLz = lerp(fLz, this.footBufL[2]!, moveOn);
      fLp = lerp(fLp, this.footBufL[3]!, moveOn);
      fLyaw = lerp(fLyaw, this.footBufL[4]!, moveOn);
      fRx = lerp(fRx, this.footBufR[0]!, moveOn);
      fRy = lerp(fRy, this.footBufR[1]!, moveOn);
      fRz = lerp(fRz, this.footBufR[2]!, moveOn);
      fRp = lerp(fRp, this.footBufR[3]!, moveOn);
      fRyaw = lerp(fRyaw, this.footBufR[4]!, moveOn);
    }

    // ---------------- arms: walk → run → sprint → strafe
    if (walkW > 0.001) {
      lAx = lerp(lAx, 0.05 - 0.46 * c1, walkW);
      lFx = lerp(lFx, 0.36 + 0.24 * Math.max(0, c1), walkW);
      lAz = lerp(lAz, -0.2, walkW);
      lAy = lerp(lAy, 0.1, walkW);
      rAx = lerp(rAx, 0.34 + 0.08 * c1, walkW);
      rFx = lerp(rFx, 0.94 + 0.04 * c1, walkW);
    }
    if (runArmW > 0.001) {
      lAx = lerp(lAx, 0.04 - 0.7 * c1, runArmW);
      lFx = lerp(lFx, 0.78 + 0.6 * Math.max(0, c1), runArmW);
      lAz = lerp(lAz, -0.22, runArmW);
      lAy = lerp(lAy, 0.12, runArmW);
      rAx = lerp(rAx, 0.3 + 0.2 * c1, runArmW);
      rFx = lerp(rFx, 0.92 - 0.12 * c1, runArmW);
      rAz = lerp(rAz, 0.18, runArmW);
    }
    if (sprintW > 0.001) {
      const flut = Math.sin(twoU + 0.7) * 0.07 + 0.05 * c2;
      lAx = lerp(lAx, -1.18 + flut - turnK * 0.018, sprintW);
      lAz = lerp(lAz, -0.34 - 0.05 * c1, sprintW);
      lAy = lerp(lAy, -0.25, sprintW);
      lFx = lerp(lFx, 0.28 + 0.08 * Math.sin(twoU + 1.9), sprintW);
      rAx = lerp(rAx, -1.12 + flut * 0.9 + turnK * 0.018, sprintW);
      rAz = lerp(rAz, 0.36 + 0.05 * c1, sprintW);
      rAy = lerp(rAy, 0.22, sprintW);
      rFx = lerp(rFx, 0.32 + 0.08 * Math.sin(twoU + 2.4), sprintW);
    }
    if (strafeW > 0.001) {
      const bobA = 0.07 * Math.sin(twoU * 2 + 0.5);
      const lIsLead = sd < 0;
      lAx = lerp(lAx, lIsLead ? 0.26 + bobA * 0.5 : -0.24 + bobA, strafeW);
      lAz = lerp(lAz, lIsLead ? -0.6 : -1.15, strafeW);
      lFx = lerp(lFx, lIsLead ? 0.8 : 0.34, strafeW);
      rAx = lerp(rAx, lIsLead ? -0.24 + bobA : 0.26 + bobA * 0.5, strafeW);
      rAz = lerp(rAz, lIsLead ? 1.15 : 0.6, strafeW);
      rFx = lerp(rFx, lIsLead ? 0.34 : 0.8, strafeW);
    }

    // ---------------- aim / cast overrides
    if (this.aimT > 0.001) {
      const a = this.aimT;
      rAx = lerp(rAx, 0.72, a);
      rAz = lerp(rAz, 0.1, a);
      rAy = lerp(rAy, -0.22, a);
      rFx = lerp(rFx, 1.22, a);
      rFz = lerp(rFz, 0, a);
      lAx = lerp(lAx, 0.86, a);
      lAz = lerp(lAz, 0.34, a);
      lAy = lerp(lAy, 0.42, a);
      lFx = lerp(lFx, 1.02, a);
      lFz = lerp(lFz, 0, a);
      spineTwist *= 1 - 0.75 * a;
      pelvisYaw *= 1 - 0.6 * a;
      spineLean *= 1 - 0.3 * a;
      headYaw *= 1 - 0.7 * a;
    }
    if (this.castBlend > 0.001) {
      const c = this.castBlend;
      const wob = Math.sin(t * 17) * 0.025 * this.chargeT * c;
      lAx = lerp(lAx, 1.22 + wob, c);
      lAz = lerp(lAz, -0.24, c);
      lAy = lerp(lAy, 0.08, c);
      lFx = lerp(lFx, 0.32 - wob, c);
      lFz = lerp(lFz, 0, c);
      spineTwist -= 0.16 * c;
      headYaw += 0.1 * c;
    }

    // ---------------- recoil / blade-swing kick
    rAx -= this.kickAmt * 0.09;
    rFx -= this.kickAmt * 0.14;
    spineLean -= this.kickAmt * 0.03;
    bodyZ += this.kickAmt * 0.015;
    headPitch += this.kickAmt * 0.02;

    // ---------------- air pose: launch stretch → rise knee-drive → apex tuck → fall reach
    const aW = this.airT;
    if (aW > 0.001) {
      let rw = this.riseW;
      let fw = this.fallW;
      const sum = rw + fw;
      if (sum > 1) {
        rw /= sum;
        fw /= sum;
      }
      const aw = Math.max(0, 1 - rw - fw);
      const lw = clamp(this.launchT * 1.15, 0, 1);
      let aBodyY = -0.03 * rw - 0.08 * aw - 0.04 * fw;
      let aPelvisYaw = -0.16 * rw - 0.08 * aw + 0.06 * fw;
      let aSpineLean = 0.34 * rw + 0.16 * aw + 0.05 * fw;
      let aSpineTwist = 0.16 * rw + 0.06 * aw - 0.06 * fw;
      let aHeadPitch = -0.26 * rw - 0.14 * aw - 0.02 * fw;
      let aHeadYaw = -0.02 * rw + 0.02 * aw + 0.02 * fw;
      let aFLx = -0.09 * rw - 0.1 * aw - 0.11 * fw;
      let aFLy = 0.34 * rw + 0.36 * aw + 0.04 * fw;
      let aFLz = -0.24 * rw - 0.1 * aw - 0.16 * fw;
      let aFLp = -0.35 * rw - 0.25 * aw + 0.2 * fw;
      let aFLyaw = 0.05 * rw + 0.1 * aw + 0.12 * fw;
      let aFRx = 0.09 * rw + 0.1 * aw + 0.12 * fw;
      let aFRy = 0.02 * rw + 0.32 * aw + 0.1 * fw;
      let aFRz = 0.28 * rw + 0.06 * aw + 0.12 * fw;
      let aFRp = -0.85 * rw - 0.3 * aw - 0.15 * fw;
      let aFRyaw = -0.05 * rw - 0.1 * aw - 0.15 * fw;
      let aLax = -1.32 * rw - 0.35 * aw + 0.1 * fw;
      let aLay = -0.15 * rw - 0.2 * aw - 0.25 * fw;
      let aLaz = -0.42 * rw - 1.2 * aw - 1.15 * fw;
      let aLfx = 0.28 * rw + 0.5 * aw + 0.55 * fw;
      let aRax = -1.22 * rw - 0.28 * aw + 0.05 * fw;
      let aRay = 0.18 * rw + 0.2 * aw + 0.25 * fw;
      let aRaz = 0.42 * rw + 1.15 * aw + 1.0 * fw;
      let aRfx = 0.3 * rw + 0.55 * aw + 0.65 * fw;
      if (lw > 0.001) {
        aBodyY = lerp(aBodyY, 0.02, lw);
        aPelvisYaw = lerp(aPelvisYaw, 0, lw);
        aSpineLean = lerp(aSpineLean, 0.3, lw);
        aSpineTwist = lerp(aSpineTwist, 0, lw);
        aHeadPitch = lerp(aHeadPitch, -0.22, lw);
        aHeadYaw = lerp(aHeadYaw, 0, lw);
        aFLx = lerp(aFLx, -0.07, lw);
        aFLy = lerp(aFLy, 0.03, lw);
        aFLz = lerp(aFLz, 0.1, lw);
        aFLp = lerp(aFLp, -0.75, lw);
        aFLyaw = lerp(aFLyaw, 0.05, lw);
        aFRx = lerp(aFRx, 0.07, lw);
        aFRy = lerp(aFRy, 0.06, lw);
        aFRz = lerp(aFRz, 0.14, lw);
        aFRp = lerp(aFRp, -0.7, lw);
        aFRyaw = lerp(aFRyaw, -0.05, lw);
        aLax = lerp(aLax, -1.45, lw);
        aLaz = lerp(aLaz, -0.3, lw);
        aLfx = lerp(aLfx, 0.22, lw);
        aRax = lerp(aRax, -1.35, lw);
        aRaz = lerp(aRaz, 0.32, lw);
        aRfx = lerp(aRfx, 0.3, lw);
      }
      bodyX = lerp(bodyX, 0, aW);
      bodyY = lerp(bodyY, aBodyY, aW);
      bodyZ = lerp(bodyZ, 0, aW);
      pelvisYaw = lerp(pelvisYaw, aPelvisYaw, aW);
      spineLean = lerp(spineLean, aSpineLean, aW);
      spineTwist = lerp(spineTwist, aSpineTwist, aW);
      spineRoll = lerp(spineRoll, 0, aW);
      headPitch = lerp(headPitch, aHeadPitch, aW);
      headYaw = lerp(headYaw, aHeadYaw, aW);
      headRoll = lerp(headRoll, 0, aW);
      fLx = lerp(fLx, aFLx, aW);
      fLy = lerp(fLy, aFLy, aW);
      fLz = lerp(fLz, aFLz, aW);
      fLp = lerp(fLp, aFLp, aW);
      fLyaw = lerp(fLyaw, aFLyaw, aW);
      fRx = lerp(fRx, aFRx, aW);
      fRy = lerp(fRy, aFRy, aW);
      fRz = lerp(fRz, aFRz, aW);
      fRp = lerp(fRp, aFRp, aW);
      fRyaw = lerp(fRyaw, aFRyaw, aW);
      lAx = lerp(lAx, aLax, aW);
      lAy = lerp(lAy, aLay, aW);
      lAz = lerp(lAz, aLaz, aW);
      lFx = lerp(lFx, aLfx, aW);
      rAx = lerp(rAx, aRax, aW);
      rAy = lerp(rAy, aRay, aW);
      rAz = lerp(rAz, aRaz, aW);
      rFx = lerp(rFx, aRfx, aW);
    }

    // ---------------- landing recovery: impact crush → overshoot back to stance
    const lw = clamp(this.landCurve(), 0, 1.15) * (1 - aW);
    if (lw > 0.001) {
      const lk = clamp(lw, 0, 1);
      bodyY = lerp(bodyY, -0.118 - 0.235 * lw, lk);
      bodyX = lerp(bodyX, 0, lk);
      bodyZ = lerp(bodyZ, 0.03 * lw, lk);
      pelvisYaw = lerp(pelvisYaw, -0.26, lk);
      spineLean = lerp(spineLean, 0.21 + 0.42 * lw, lk);
      spineTwist = lerp(spineTwist, 0.22, lk);
      spineRoll = lerp(spineRoll, 0.05, lk);
      headPitch = lerp(headPitch, -0.1 - 0.22 * lw, lk);
      headYaw = lerp(headYaw, 0.06, lk);
      headRoll = lerp(headRoll, 0, lk);
      fLx = lerp(fLx, -0.19, lk);
      fLy = lerp(fLy, ANKLE_H, lk);
      fLz = lerp(fLz, -0.17, lk);
      fLp = lerp(fLp, 0, lk);
      fLyaw = lerp(fLyaw, 0.26, lk);
      fRx = lerp(fRx, 0.2, lk);
      fRy = lerp(fRy, ANKLE_H, lk);
      fRz = lerp(fRz, 0.2, lk);
      fRp = lerp(fRp, 0, lk);
      fRyaw = lerp(fRyaw, -0.46, lk);
      lAx = lerp(lAx, -0.55 - 0.25 * lw, lk);
      lAz = lerp(lAz, -0.55 - 0.2 * lw, lk);
      lAy = lerp(lAy, -0.1, lk);
      lFx = lerp(lFx, 0.65, lk);
      rAx = lerp(rAx, -0.35 - 0.2 * lw, lk);
      rAz = lerp(rAz, 0.5, lk);
      rAy = lerp(rAy, 0.1, lk);
      rFx = lerp(rFx, 0.62, lk);
    }

    // ---------------- snappy turn: bank into the turn, torso + head lead, feet drag/pivot
    if (Math.abs(turnK) > 0.05) {
      const bank = clamp(turnK * 0.042, -0.42, 0.42) * (0.35 + 0.65 * moveOn) * (1 - aW * 0.5);
      spineRoll += bank;
      headRoll -= bank * 0.85;
      spineLean += Math.abs(turnK) * 0.012 * (1 - aW);
      spineTwist += clamp(turnK, -9, 9) * 0.05 * (0.4 + 0.6 * moveOn);
      headYaw += clamp(turnK, -9, 9) * 0.032;
      pelvisYaw -= clamp(turnK, -9, 9) * 0.02;
      const dragA = clamp(-turnK * 0.02, -0.18, 0.18);
      const cd = Math.cos(dragA);
      const sn = Math.sin(dragA);
      let tx = fLx * cd + fLz * sn;
      let tz = -fLx * sn + fLz * cd;
      fLx = tx;
      fLz = tz;
      fLyaw += dragA * 0.6;
      tx = fRx * cd + fRz * sn;
      tz = -fRx * sn + fRz * cd;
      fRx = tx;
      fRz = tz;
      fRyaw += dragA * 0.6;
      const snap = clamp((Math.abs(turnK) - 3.5) / 6, 0, 1) * (1 - aW);
      if (snap > 0.001) {
        if (turnK > 0) fLy = Math.max(fLy, ANKLE_H + 0.035 * snap);
        else fRy = Math.max(fRy, ANKLE_H + 0.035 * snap);
      }
    }

    // ---------------- weapon hand tilt: barrel streams behind in sprint, low carry otherwise
    this.weapons[this.weapon].rotation.x = -0.2 * sprintW;

    // ---------------- apply joints
    this.body.position.set(bodyX, bodyY, bodyZ);
    this.body.rotation.y = pelvisYaw;
    this.spine.position.y = HIP_Y + breath * 0.008 * (1 - moveOn * 0.5);
    // torso/head point up: a positive forward-lean angle is a NEGATIVE X rotation
    this.spine.rotation.x = -spineLean;
    this.spine.rotation.y = spineTwist;
    this.spine.rotation.z = spineRoll;
    this.head.rotation.x = -headPitch;
    this.head.rotation.y = headYaw;
    this.head.rotation.z = headRoll;
    this.armL.rotation.x = lAx;
    this.armL.rotation.y = lAy;
    this.armL.rotation.z = lAz;
    this.foreL.rotation.x = lFx;
    this.foreL.rotation.z = lFz;
    this.armR.rotation.x = rAx;
    this.armR.rotation.y = rAy;
    this.armR.rotation.z = rAz;
    this.foreR.rotation.x = rFx;
    this.foreR.rotation.z = rFz;
    this.solveLeg(this.legL, this.shinL, this.footL, -1, fLx, fLy, fLz, fLp, fLyaw, bodyX, bodyY, bodyZ, pelvisYaw);
    this.solveLeg(this.legR, this.shinR, this.footR, 1, fRx, fRy, fRz, fRp, fRyaw, bodyX, bodyY, bodyZ, pelvisYaw);

    // ---------------- secondary motion: hair strands + sash tails (spring-damper)
    const speedDrag = 0.08 + 0.42 * moveOn * (0.45 + 0.55 * Math.min(1, speed)) + 0.5 * sprintW;
    const hairTx =
      -speedDrag -
      spineLean * 0.15 +
      st.velY * 0.03 * (1 - moveOn * 0.5) +
      Math.sin(twoU * 2 + 0.9) * 0.05 * moveOn * (0.4 + 0.6 * sprintW) +
      Math.sin(t * 1.9) * 0.05 * (1 - moveOn);
    const hairTz =
      -turnK * 0.05 +
      Math.sin(t * 1.5 + 0.4) * 0.04 * (1 - moveOn) +
      Math.sin(twoU + 0.3) * 0.06 * moveOn * (0.3 + 0.7 * strafeW + 0.3 * runW);
    const hairTy = -turnK * 0.03;
    const sashTx =
      -speedDrag * 0.9 -
      0.06 +
      st.velY * 0.026 * (1 - moveOn * 0.4) +
      Math.sin(twoU * 2 + 2.1) * 0.06 * moveOn * (0.5 + 0.5 * sprintW) +
      Math.sin(t * 1.4) * 0.035 * (1 - moveOn);
    const sashTz =
      -turnK * 0.045 +
      Math.sin(t * 1.1 + 1.2) * 0.03 * (1 - moveOn) +
      Math.sin(twoU + 1.1) * 0.05 * moveOn;
    const hx = clamp(this.spring(0, hairTx, 130, 13, step), -1.5, 1.5);
    const hy = clamp(this.spring(2, hairTy, 110, 12, step), -1.0, 1.0);
    const hz = clamp(this.spring(4, hairTz, 120, 11, step), -1.2, 1.2);
    const sx = clamp(this.spring(6, sashTx, 95, 11, step), -1.4, 1.4);
    const sz = clamp(this.spring(8, sashTz, 85, 10, step), -1.2, 1.2);
    this.hairTail.rotation.set(hx, hy, hz);
    this.sash.rotation.set(sx, 0, sz);

    // ---------------- cast glow on the left palm, or faint lightning-blue idle crackle
    const casting = this.castBlend > 0.02 && this.element !== null;
    if (casting) {
      const pulse = 0.55 + 0.25 * Math.sin(t * 13);
      this.glowMat.color.copy(this.glowBase);
      this.glowMat.opacity = this.castBlend * (0.5 + pulse * 0.45);
      const scale = (0.34 + this.chargeT * 0.16 + this.castBlend * 0.1) * (0.9 + 0.1 * Math.sin(t * 17));
      this.glow.scale.setScalar(scale);
      this.glow.visible = true;
    } else {
      const flicker = 0.5 + 0.3 * Math.sin(t * 11) + 0.2 * Math.sin(t * 23 + 1.3);
      this.glowMat.color.setRGB(BOLT_GLOW[0], BOLT_GLOW[1], BOLT_GLOW[2]);
      this.glowMat.opacity = 0.16 + 0.14 * Math.max(0, flicker);
      this.glow.scale.setScalar(0.2 + 0.035 * Math.sin(t * 19));
      this.glow.visible = true;
    }
    const sparkFlicker = 0.55 + 0.3 * Math.sin(t * 12.5 + 0.9) + 0.2 * Math.sin(t * 21.5);
    this.sparkMat.opacity = 0.2 + 0.18 * Math.max(0, sparkFlicker);
    this.spark.scale.setScalar(0.22 + 0.04 * Math.sin(t * 17.5 + 0.4));
  }
}
