import * as THREE from 'three';
import { createCelBatchMaterial, createOutlineMaterial } from '../../cel';
import { ELEMENTS, type ElementId, type QualitySettings, type WeaponId } from '../../constants';
import { clamp, damp, easeOutBack, lerp, smoothstep } from '../../utils';
import { breathe, castArmPose, walkCycle, type BreathPose, type WalkPose } from '../../thirdperson';
import type { AvatarUpdate } from '../../avatar';
import { Bucket, avatarWhiteMap, buildArrow, buildWeapon, matrix, type WeaponBuild } from './gun-v3-weapons';
import {
  ImpactBurst,
  SmearTrail,
  TensionRing,
  createFlashTexture,
  createGhostMaterials,
  createSmokePool,
  createSmokeTexture,
  type GhostMats,
  type SmokePool,
} from './gun-v3-fx';

/**
 * GUN v3 — "IMPACT FRAME" (NEON-37)
 *
 * A from-scratch rewrite of the third-person gun slice for the brawler avatar.
 * Every shot is staged like a hand-drawn anime cut:
 *   1. impact frame  — the whole avatar flips to a white-hot silhouette for one
 *                      frame, then an ink-black silhouette with a gold rim, inside
 *                      a manga speed-line burst (1 draw, shader billboard);
 *   2. smear frames  — 2 ghost copies of the weapon + a brush-stroke muzzle trail
 *                      sampled from the recoil path;
 *   3. body rock-back — a 5-channel spring chain (pelvis slide, torso arch, chest
 *                      twist, gun climb, gun slide) with lagged follower springs on
 *                      head, hair and sash, and planted-foot leg compensation;
 *   4. follow-through — overshoot + settle, muzzle smoke, spinning shells, and a
 *                      brace-step when sustained auto fire walks the body back.
 * Reloads are hand-choreographed keyframe tracks: two-bone IK hands stay glued to
 * anchors on the weapon (Sumi Repeater mag swap + bolt rack, Tanegashima break
 * open / eject / shell / snap, Hankyū quiver reach / nock / trembling full draw).
 *
 * The public surface matches Avatar so it can be dropped in later; extra optional
 * hooks for the host are reload(), reset() and the `fx` pulse struct.
 */

const OUTLINE_THICKNESS = 0.0032;
const HIP_Y = 0.94;
const THIGH_LEN = 0.45;
const SHOULDER_X = 0.215;
const SHOULDER_Y = 0.42;
const ARM_L1 = 0.27;
const ARM_L2 = 0.3;
const BOLT_GLOW: readonly [number, number, number] = [0.4, 1.05, 1.85];
const WEAPON_IDS: WeaponId[] = ['pulse', 'breacher', 'rail', 'wakizashi'];
const HIST = 8;

// impulse-to-peak multipliers for the tuned springs (peak = mult * v0)
const M_ROCKZ = 32.5;
const M_PITCH = 29.7;
const M_YAW = 35.2;
const M_CLIMB = 37.7;
const M_SLIDE = 51.3;

interface GunTune {
  kickBase: number;
  rockZ: number;
  rockPitch: number;
  rockYaw: number;
  climb: number;
  slide: number;
  roll: number;
  drift: number;
  heat: number;
  burstSize: number;
  burstDur: number;
  smearDur: number;
  ghostAccent: number;
  burstTint: readonly [number, number, number];
  flashTint: readonly [number, number, number];
  flashScale: number;
  reload: number;
}

const TUNE: Record<WeaponId, GunTune> = {
  pulse: {
    kickBase: 0.75,
    rockZ: 0.24,
    rockPitch: 0.22,
    rockYaw: 0.12,
    climb: 0.3,
    slide: 0.34,
    roll: 0.5,
    drift: 0.011,
    heat: 0.19,
    burstSize: 1.25,
    burstDur: 0.1,
    smearDur: 0.07,
    ghostAccent: 0x6fe6ff,
    burstTint: [0.55, 1.5, 2.0],
    flashTint: [2.2, 1.7, 0.95],
    flashScale: 0.58,
    reload: 1.45,
  },
  breacher: {
    kickBase: 1.3,
    rockZ: 1.0,
    rockPitch: 1.0,
    rockYaw: 0.38,
    climb: 0.95,
    slide: 1.0,
    roll: 0.95,
    drift: 0.05,
    heat: 0.45,
    burstSize: 2.3,
    burstDur: 0.15,
    smearDur: 0.09,
    ghostAccent: 0xffb04a,
    burstTint: [2.0, 0.85, 0.35],
    flashTint: [2.7, 1.15, 0.45],
    flashScale: 1.4,
    reload: 1.9,
  },
  rail: {
    kickBase: 1.15,
    rockZ: 0.58,
    rockPitch: 0.66,
    rockYaw: 0.22,
    climb: 0.42,
    slide: 0.5,
    roll: 0.6,
    drift: 0.03,
    heat: 0.4,
    burstSize: 2.3,
    burstDur: 0.16,
    smearDur: 0.08,
    ghostAccent: 0xffe09a,
    burstTint: [2.0, 1.55, 0.7],
    flashTint: [2.1, 1.7, 1.0],
    flashScale: 0.95,
    reload: 1.75,
  },
  wakizashi: {
    kickBase: 0.9,
    rockZ: 0.3,
    rockPitch: 0.3,
    rockYaw: 0.3,
    climb: 0.5,
    slide: 0.4,
    roll: 0.6,
    drift: 0.02,
    heat: 0.2,
    burstSize: 1.2,
    burstDur: 0.08,
    smearDur: 0.08,
    ghostAccent: 0xbfe8ff,
    burstTint: [0.7, 1.5, 2.0],
    flashTint: [1.8, 1.8, 2.0],
    flashScale: 0.6,
    reload: 1,
  },
};

type TrackMode = 'gun' | 'barrel' | 'root' | 'nock' | 'quiver';
type TrackKey = readonly [number, TrackMode, number, number, number];

// Left-hand reload tracks (u 0..1), in gun-anchor space unless noted.
const PULSE_RELOAD_L: readonly TrackKey[] = [
  [0.0, 'gun', 0, -0.008, -0.41],
  [0.06, 'gun', 0, -0.008, -0.41],
  [0.14, 'gun', 0, -0.115, -0.135],
  [0.2, 'gun', 0, -0.21, -0.1],
  [0.3, 'root', -0.21, 1.0, -0.1],
  [0.4, 'root', -0.21, 1.0, -0.1],
  [0.5, 'gun', 0, -0.06, -0.135],
  [0.58, 'gun', 0, -0.042, -0.135],
  [0.64, 'gun', -0.065, 0.075, -0.035],
  [0.7, 'gun', -0.065, 0.075, 0.05],
  [0.77, 'gun', -0.065, 0.075, -0.035],
  [0.9, 'gun', 0, -0.008, -0.41],
  [1.0, 'gun', 0, -0.008, -0.41],
];

const BREACHER_RELOAD_L: readonly TrackKey[] = [
  [0.0, 'gun', 0, 0.0, -0.4],
  [0.06, 'gun', 0, 0.0, -0.4],
  [0.14, 'gun', -0.055, 0.045, -0.09],
  [0.2, 'gun', -0.055, 0.045, -0.09],
  [0.3, 'root', -0.21, 1.0, -0.1],
  [0.4, 'root', -0.21, 1.0, -0.1],
  [0.52, 'gun', 0, 0.088, -0.17],
  [0.58, 'gun', 0, 0.072, -0.15],
  [0.66, 'barrel', 0, 0.02, -0.42],
  [0.86, 'barrel', 0, 0.02, -0.42],
  [0.96, 'gun', 0, 0.0, -0.4],
  [1.0, 'gun', 0, 0.0, -0.4],
];

const RAIL_RELOAD_R: readonly TrackKey[] = [
  [0.0, 'nock', 0, 0, 0],
  [0.05, 'nock', 0, 0, 0],
  [0.16, 'quiver', 0, 0, 0],
  [0.28, 'quiver', 0, 0, 0],
  [0.54, 'nock', 0, 0, 0],
  [1.0, 'nock', 0, 0, 0],
];

const QUIVER_ANCHOR_SPINE = new THREE.Vector3(0.15, 0.47, 0.2);
const HIP_ANCHOR_ROOT = new THREE.Vector3(-0.21, 1.0, -0.1);
const RELEASE_POINT_ROOT = new THREE.Vector3(0.24, 1.45, 0.14);
const POLE_R_GUN = new THREE.Vector3(0.78, -0.72, 0.42).normalize();
const POLE_L_GUN = new THREE.Vector3(-0.78, -0.72, 0.36).normalize();
const POLE_L_BOW = new THREE.Vector3(-0.55, -0.95, 0.1).normalize();
const POLE_R_DRAW = new THREE.Vector3(0.78, 0.3, 0.62).normalize();
const POLE_R_QUIVER = new THREE.Vector3(0.85, 0.35, 0.4).normalize();

export interface GunV3Event {
  type: 'shot' | 'reload-start' | 'reload-beat' | 'reload-end' | 'weapon';
  weapon: WeaponId;
  strength?: number;
  big?: boolean;
  beat?: string;
}

export interface GunV3Options {
  onEvent?: (e: GunV3Event) => void;
  quality?: QualitySettings;
}

/** Read-only pulse the host can use for camera shake / FOV punch / flash overlays. */
export interface GunV3Pulse {
  shake: number;
  zoom: number;
  flash: number;
  impact: number;
}

export class GunAvatarV3 {
  readonly root = new THREE.Group();
  readonly fx: GunV3Pulse = { shake: 0, zoom: 0, flash: 0, impact: 0 };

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
  private readonly legR = new THREE.Group();
  private readonly shinR = new THREE.Group();
  private readonly leftHand = new THREE.Object3D();
  private readonly muzzleAnchor = new THREE.Object3D();
  private readonly quiver = new THREE.Group();
  private readonly outlineMeshes: THREE.Mesh[] = [];
  private readonly weapons = {} as Record<WeaponId, WeaponBuild>;
  private readonly ghosts = {} as Record<WeaponId, [THREE.Mesh, THREE.Mesh]>;
  private readonly arrowMesh: THREE.Mesh;
  private readonly batchMat: THREE.ShaderMaterial;
  private readonly outlineMat: THREE.ShaderMaterial;
  private readonly glow: THREE.Sprite;
  private readonly glowMat: THREE.SpriteMaterial;
  private readonly spark: THREE.Sprite;
  private readonly sparkMat: THREE.SpriteMaterial;
  private readonly glowBase = new THREE.Color(1, 1, 1);
  private readonly opts: GunV3Options;

  // FX
  private readonly burst: ImpactBurst;
  private readonly trail: SmearTrail;
  private readonly tension: TensionRing;
  private readonly flashSprite: THREE.Sprite;
  private readonly flashMat: THREE.SpriteMaterial;
  private readonly flashLight: THREE.PointLight;
  private readonly ghostMats: GhostMats;
  private readonly smoke: SmokePool;
  private readonly pulseShells: THREE.InstancedMesh;
  private readonly breacherShells: THREE.InstancedMesh;
  private readonly flyingMag: THREE.Mesh;
  private readonly handMag: THREE.Mesh;
  private readonly flyingShell: THREE.Mesh;
  private readonly handShell: THREE.Mesh;

  // inputs / phase
  private time = 0;
  private phase = 0;
  private moveT = 0;
  private sprintT = 0;
  private aimT = 0;
  private airT = 0;
  private castT = 0;
  private castBlend = 0;
  private chargeT = 0;
  private stanceT = 0;
  private weapon: WeaponId = 'pulse';
  private element: ElementId | null = null;
  private vfxTier = 2;
  private readonly walk: WalkPose = { legSwing: 0, armSwing: 0, bob: 0, twist: 0, lean: 0 };
  private readonly breath: BreathPose = { chest: 0, head: 0 };

  // recoil springs
  private sRockZ = 0;
  private vRockZ = 0;
  private sRockPitch = 0;
  private vRockPitch = 0;
  private sRockYaw = 0;
  private vRockYaw = 0;
  private sClimb = 0;
  private vClimb = 0;
  private sSlide = 0;
  private vSlide = 0;
  private sRoll = 0;
  private vRoll = 0;
  private sHead = 0;
  private vHead = 0;
  private sHair = 0;
  private vHair = 0;
  private sSash = 0;
  private vSash = 0;

  // burst / drift / steps
  private driftZ = 0;
  private stepT = -1;
  private stepCount = 0;
  private burstHeat = 0;
  private shotCount = 0;
  private lastSide = 1;

  // impact / fx timers
  private impactPending = false;
  private impactFrame = 2;
  private impactCooldown = 0;
  private burstAge = 99;
  private burstDur = 0.1;
  private burstStr = 0;
  private burstBig = true;
  private burstSize = 1.2;
  private burstTint = new THREE.Color(2, 0.85, 0.35);
  private smearAge = 99;
  private smearDur = 0.08;
  private smearStr = 0;
  private flashAge = 99;
  private flashDur = 0.07;
  private flashStr = 0;

  // weapon switch
  private switchT = 1;
  private switchFrom: WeaponId | null = null;

  // reload
  private reloading = false;
  private reloadT = 0;
  private reloadDur = 1;
  private reloadStage = 0;
  private reloadWeapon: WeaponId = 'pulse';

  // prop flight (mag / shell)
  private flyingMagT = -1;
  private readonly flyingMagPos = new THREE.Vector3();
  private readonly flyingMagQuat = new THREE.Quaternion();
  private readonly flyingMagVel = new THREE.Vector3();
  private readonly flyingMagSpin = new THREE.Vector3();
  private flyingShellT = -1;
  private readonly flyingShellPos = new THREE.Vector3();
  private readonly flyingShellQuat = new THREE.Quaternion();
  private readonly flyingShellVel = new THREE.Vector3();
  private readonly flyingShellSpin = new THREE.Vector3();

  // shells (instanced pools)
  private readonly shellPos = new Float32Array(12 * 3);
  private readonly shellVel = new Float32Array(12 * 3);
  private readonly shellRot = new Float32Array(12 * 3);
  private readonly shellRotV = new Float32Array(12 * 3);
  private readonly shellLife = new Float32Array(12);
  private readonly shellKind = new Uint8Array(12); // 1 = pulse, 2 = breacher
  private readonly shellCapPulse = 8;
  private shellsDirty = false;

  // bow
  private bowDraw = 0;
  private holdT = 0;
  private bowReleaseT = -1;
  private arrowNocked = true;
  private arrowFlyT = -1;
  private readonly arrowFlyPos = new THREE.Vector3();
  private readonly arrowFlyDir = new THREE.Vector3();
  private stringVib = 0;

  // last computed poses (root space)
  private readonly lastGunPos = new THREE.Vector3(0.15, 1.04, -0.26);
  private readonly lastGunQuat = new THREE.Quaternion();
  private readonly lastMuzzleRoot = new THREE.Vector3(0.15, 1.08, -1.1);
  private readonly lastNockRoot = new THREE.Vector3(0.1, 1.35, -0.4);
  private readonly lastQuiverRoot = new THREE.Vector3(0.15, 1.45, 0.2);
  private readonly ikL = new THREE.Vector3();
  private readonly ikR = new THREE.Vector3();
  private ikSnap = true;

  // history rings
  private readonly wHistPos = new Float32Array(HIST * 3);
  private readonly wHistQuat = new Float32Array(HIST * 4);
  private wHistHead = 0;
  private readonly mHist = new Float32Array(HIST * 3);
  private mHistHead = 0;

  // scratch (no per-frame allocation)
  private readonly vA = new THREE.Vector3();
  private readonly vB = new THREE.Vector3();
  private readonly vC = new THREE.Vector3();
  private readonly vD = new THREE.Vector3();
  private readonly vE = new THREE.Vector3();
  private readonly vF = new THREE.Vector3();
  private readonly vG = new THREE.Vector3();
  private readonly vH = new THREE.Vector3();
  private readonly vI = new THREE.Vector3();
  private readonly vJ = new THREE.Vector3();
  private readonly vK = new THREE.Vector3();
  private readonly qA = new THREE.Quaternion();
  private readonly qB = new THREE.Quaternion();
  private readonly qC = new THREE.Quaternion();
  private readonly qD = new THREE.Quaternion();
  private readonly qE = new THREE.Quaternion();
  private readonly eA = new THREE.Euler();
  private readonly mA = new THREE.Matrix4();
  private readonly cA = new THREE.Color();
  private readonly cB = new THREE.Color();
  private readonly spineOrigin = new THREE.Vector3();
  private readonly qSpine = new THREE.Quaternion();
  private readonly qSpineInv = new THREE.Quaternion();
  private readonly gunPos = new THREE.Vector3();
  private readonly gunQuat = new THREE.Quaternion();
  private readonly nockRoot = new THREE.Vector3();
  private readonly targetL = new THREE.Vector3();
  private readonly targetR = new THREE.Vector3();
  private readonly poleL = new THREE.Vector3();
  private readonly poleR = new THREE.Vector3();
  // IK scratch
  private readonly ikTo = new THREE.Vector3();
  private readonly ikDir = new THREE.Vector3();
  private readonly ikPerp = new THREE.Vector3();
  private readonly ikUpper = new THREE.Vector3();
  private readonly ikElbow = new THREE.Vector3();
  private readonly ikHand = new THREE.Vector3();
  private readonly ikFore = new THREE.Vector3();
  private readonly ikForeLocal = new THREE.Vector3();
  private readonly ikDown = new THREE.Vector3(0, -1, 0);
  private readonly ikUp = new THREE.Vector3(0, 1, 0);
  private readonly qArm = new THREE.Quaternion();
  private readonly qFore = new THREE.Quaternion();
  private readonly qTwist = new THREE.Quaternion();
  private readonly qArmInv = new THREE.Quaternion();
  private readonly scaleOne = new THREE.Vector3(1, 1, 1);
  private readonly zeroMat = new THREE.Matrix4().makeScale(0.0001, 0.0001, 0.0001);

  constructor(glowTex: THREE.Texture, opts: GunV3Options = {}) {
    this.opts = opts;
    this.batchMat = createCelBatchMaterial(avatarWhiteMap());
    // Patch an impact-frame silhouette switch into the shared cel-batch shader.
    this.batchMat.uniforms.uImpact = { value: 0 };
    this.batchMat.uniforms.uImpactColor = { value: new THREE.Color(1, 1, 1) };
    this.batchMat.uniforms.uImpactRim = { value: 0 };
    this.batchMat.fragmentShader = this.batchMat.fragmentShader
      .replace(
        'uniform sampler2D uMap;',
        'uniform sampler2D uMap;\n  uniform float uImpact;\n  uniform vec3 uImpactColor;\n  uniform float uImpactRim;',
      )
      .replace(
        'gl_FragColor = vec4(col, 1.0);',
        'col = mix(col, uImpactColor + uRimColor * fres * rimMask * uImpactRim, uImpact);\n    gl_FragColor = vec4(col, 1.0);',
      );
    this.batchMat.needsUpdate = true;
    this.outlineMat = createOutlineMaterial(OUTLINE_THICKNESS);

    // ---- root → pelvis / legs / torso (same brawler rig as avatar.ts)
    this.root.add(this.body);
    const hipMesh = this.makeMesh(this.pelvisBucket(), false);
    this.body.add(hipMesh);
    hipMesh.position.set(0, HIP_Y + 0.02, 0);

    this.sash.position.set(0, HIP_Y + 0.02, 0);
    this.body.add(this.sash);
    this.sash.add(this.makeMesh(this.sashBucket(), false));

    this.legL.position.set(-0.105, HIP_Y - 0.015, 0);
    this.legR.position.set(0.105, HIP_Y - 0.015, 0);
    this.body.add(this.legL, this.legR);
    this.legL.add(this.makeMesh(this.thighBucket()));
    this.legR.add(this.makeMesh(this.thighBucket()));
    this.shinL.position.set(0, -THIGH_LEN, 0);
    this.shinR.position.set(0, -THIGH_LEN, 0);
    this.legL.add(this.shinL);
    this.legR.add(this.shinR);
    this.shinL.add(this.makeMesh(this.shinBucket()));
    this.shinR.add(this.makeMesh(this.shinBucket()));

    this.spine.position.set(0, HIP_Y, 0);
    this.body.add(this.spine);
    this.spine.add(this.makeMesh(this.torsoBucket()));

    this.head.position.set(0, 0.6, 0);
    this.spine.add(this.head);
    this.head.add(this.makeMesh(this.headBucket()));

    this.hairTail.position.set(0, 0.15, 0.115);
    this.head.add(this.hairTail);
    this.hairTail.add(this.makeMesh(this.hairTailBucket(), false));

    this.armL.position.set(-SHOULDER_X, SHOULDER_Y, 0);
    this.armR.position.set(SHOULDER_X, SHOULDER_Y, 0);
    this.spine.add(this.armL, this.armR);
    this.armL.add(this.makeMesh(this.upperArmBucket(-1)));
    this.armR.add(this.makeMesh(this.upperArmBucket(1)));
    this.foreL.position.set(0, -ARM_L1, 0);
    this.foreR.position.set(0, -ARM_L1, 0);
    this.armL.add(this.foreL);
    this.armR.add(this.foreR);
    this.foreL.add(this.makeMesh(this.forearmBucket(-1), false));
    this.foreR.add(this.makeMesh(this.forearmBucket(1), false));

    this.leftHand.position.set(0, -0.292, -0.02);
    this.foreL.add(this.leftHand);

    // quiver slung across the back (bow only)
    this.buildQuiver();
    this.quiver.position.set(0.11, 0.27, 0.185);
    this.quiver.rotation.set(0.22, -0.28, -0.34);
    this.quiver.visible = false;
    this.spine.add(this.quiver);

    // ---- weapons + smear ghosts (children of spine; posed analytically each frame)
    this.ghostMats = createGhostMaterials();
    for (const id of WEAPON_IDS) {
      const build = buildWeapon(id, this.batchMat, this.outlineMat, this.outlineMeshes);
      build.root.visible = false;
      this.spine.add(build.root);
      this.weapons[id] = build;
      const gAcc = new THREE.Mesh(build.ghostGeo, this.ghostMats.accent);
      const gInk = new THREE.Mesh(build.ghostGeo, this.ghostMats.ink);
      gInk.frustumCulled = false;
      gAcc.frustumCulled = false;
      gInk.visible = false;
      gAcc.visible = false;
      gInk.renderOrder = 6;
      gAcc.renderOrder = 6;
      this.spine.add(gInk, gAcc);
      this.ghosts[id] = [gAcc, gInk];
    }
    this.arrowMesh = buildArrow(this.batchMat);
    this.arrowMesh.visible = false;
    this.arrowMesh.frustumCulled = false;
    this.root.add(this.arrowMesh);

    // ---- palm glow + fist crackle (kept from the brawler rig)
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

    // ---- FX kit
    this.burst = new ImpactBurst();
    this.root.add(this.burst.mesh);
    this.trail = new SmearTrail();
    this.root.add(this.trail.mesh);
    this.tension = new TensionRing();
    this.root.add(this.tension.mesh);

    this.flashMat = new THREE.SpriteMaterial({
      map: createFlashTexture(),
      color: new THREE.Color(2.3, 1.5, 0.7),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.flashSprite = new THREE.Sprite(this.flashMat);
    this.flashSprite.visible = false;
    this.flashSprite.renderOrder = 20;
    this.root.add(this.flashSprite);

    this.flashLight = new THREE.PointLight(0xffc070, 0, 7, 1.6);
    this.root.add(this.flashLight);

    const smokeTex = createSmokeTexture();
    this.smoke = createSmokePool(5, smokeTex);
    for (const sp of this.smoke.sprites) this.root.add(sp);

    // instanced shell pools (1 draw call per pool)
    this.pulseShells = this.makeShellPool(this.pulseShellGeo(), this.shellCapPulse);
    this.breacherShells = this.makeShellPool(this.breacherShellGeo(), 4);

    // flying / hand props (only visible during reloads)
    const pulseRig = this.weapons.pulse;
    this.flyingMag = new THREE.Mesh(pulseRig.mag!.geometry, this.batchMat);
    this.flyingMag.frustumCulled = false;
    this.flyingMag.visible = false;
    this.root.add(this.flyingMag);
    this.handMag = new THREE.Mesh(pulseRig.mag!.geometry, this.batchMat);
    this.handMag.frustumCulled = false;
    this.handMag.visible = false;
    this.root.add(this.handMag);

    const breacherRig = this.weapons.breacher;
    this.flyingShell = new THREE.Mesh(breacherRig.shell!.geometry, this.batchMat);
    this.flyingShell.frustumCulled = false;
    this.flyingShell.visible = false;
    this.root.add(this.flyingShell);
    this.handShell = new THREE.Mesh(breacherRig.shell!.geometry, this.batchMat);
    this.handShell.frustumCulled = false;
    this.handShell.visible = false;
    this.root.add(this.handShell);

    this.muzzleAnchor.name = 'muzzle';
    this.root.add(this.muzzleAnchor);

    if (opts.quality) this.setQuality(opts.quality);
    this.weapon = 'pulse';
    this.weapons.pulse.root.visible = true;
    this.ghostMats.accent.color.setHex(TUNE.pulse.ghostAccent);
    this.root.visible = false;
    this.applyPose(0, {
      time: 0,
      move: 0,
      sprint: 0,
      onGround: true,
      velY: 0,
      aiming: 0,
      charging: false,
      element: null,
    });
  }

  // ================================================================== geometry (same brawler)

  private pelvisBucket(): Bucket {
    const b = new Bucket();
    b.add(new THREE.SphereGeometry(0.172, 8, 6), 'trousers', matrix(0, 0.01, 0, 0, 0, 0, 1.06, 0.72, 0.9));
    b.add(new THREE.CylinderGeometry(0.192, 0.204, 0.085, 8), 'giDark', matrix(0, 0.0, 0, 0, 0, 0, 1, 1, 0.84));
    b.add(new THREE.TorusGeometry(0.178, 0.024, 5, 12), 'rope', matrix(0, 0.125, 0, Math.PI / 2, 0, 0, 1, 0.84, 1));
    b.add(new THREE.TorusGeometry(0.18, 0.02, 5, 12), 'ropeDark', matrix(0, 0.096, 0, Math.PI / 2, 0, 0, 1, 0.84, 1));
    b.add(new THREE.SphereGeometry(0.042, 6, 5), 'rope', matrix(0.055, 0.115, -0.155, 0, 0, 0, 1.1, 0.9, 0.8));
    b.add(new THREE.CylinderGeometry(0.016, 0.012, 0.16, 5), 'rope', matrix(0.085, 0.03, -0.158, 0.12, 0, -0.22));
    b.add(new THREE.CylinderGeometry(0.015, 0.011, 0.13, 5), 'ropeDark', matrix(0.02, 0.04, -0.162, 0.1, 0, 0.18));
    return b;
  }

  private sashBucket(): Bucket {
    const b = new Bucket();
    b.add(new THREE.BoxGeometry(0.088, 0.46, 0.024), 'lapel', matrix(-0.06, -0.14, 0.155, -0.14, 0, 0.06));
    b.add(new THREE.BoxGeometry(0.094, 0.038, 0.03), 'gold', matrix(-0.087, -0.355, 0.222, -0.14, 0, 0.06));
    b.add(new THREE.BoxGeometry(0.078, 0.5, 0.024), 'tasset', matrix(0.066, -0.17, 0.16, -0.17, 0, -0.05));
    b.add(new THREE.BoxGeometry(0.07, 0.05, 0.03), 'tassetCream', matrix(0.093, -0.405, 0.242, -0.17, 0, -0.05));
    for (let i = 0; i < 3; i++) {
      b.add(
        new THREE.BoxGeometry(0.034, 0.034, 0.03),
        'gold',
        matrix(0.05 + i * 0.008, -0.06 - i * 0.1, 0.178 + i * 0.017, -0.17, 0, Math.PI / 4 - 0.05),
      );
    }
    b.add(new THREE.BoxGeometry(0.082, 0.5, 0.024), 'tasset', matrix(-0.075, -0.19, -0.16, 0.1, 0, 0.07));
    b.add(new THREE.BoxGeometry(0.086, 0.04, 0.03), 'tassetCream', matrix(-0.105, -0.425, -0.19, 0.1, 0, 0.07));
    for (let i = 0; i < 3; i++) {
      b.add(
        new THREE.BoxGeometry(0.036, 0.036, 0.03),
        'gold',
        matrix(-0.055 - i * 0.009, -0.07 - i * 0.11, -0.178 - i * 0.012, 0.1, 0, Math.PI / 4 + 0.07),
      );
    }
    b.add(new THREE.BoxGeometry(0.07, 0.42, 0.022), 'tassetCream', matrix(0.188, -0.15, 0.015, 0, 0, -0.14));
    b.add(new THREE.BoxGeometry(0.075, 0.036, 0.028), 'tasset', matrix(0.218, -0.345, 0.015, 0, 0, -0.14));
    return b;
  }

  private torsoBucket(): Bucket {
    const b = new Bucket();
    b.add(new THREE.CylinderGeometry(0.228, 0.168, 0.38, 8), 'gi', matrix(0, 0.27, 0, 0, 0, 0, 1, 1, 0.8));
    b.add(new THREE.SphereGeometry(0.2, 8, 6), 'gi', matrix(0, 0.335, -0.012, 0, 0, 0, 1.1, 0.66, 0.72));
    b.add(new THREE.SphereGeometry(0.074, 7, 5), 'gi', matrix(0.2, 0.428, 0, 0, 0, -0.2, 0.8, 0.88, 0.95));
    b.add(new THREE.SphereGeometry(0.074, 7, 5), 'gi', matrix(-0.2, 0.428, 0, 0, 0, 0.2, 0.8, 0.88, 0.95));
    const shirtShape = new THREE.Shape();
    shirtShape.moveTo(-0.078, 0.085);
    shirtShape.lineTo(0.078, 0.085);
    shirtShape.lineTo(0, -0.07);
    shirtShape.closePath();
    b.add(new THREE.ShapeGeometry(shirtShape), 'shirt', matrix(0, 0.395, -0.17, -0.08, Math.PI, 0));
    b.add(new THREE.BoxGeometry(0.058, 0.4, 0.03), 'lapel', matrix(-0.021, 0.305, -0.166, -0.11, 0, 0.592));
    b.add(new THREE.BoxGeometry(0.054, 0.28, 0.028), 'lapelShade', matrix(0.06, 0.355, -0.157, -0.11, 0, -0.559));
    b.add(new THREE.BoxGeometry(0.015, 0.39, 0.014), 'gold', matrix(0.017, 0.305, -0.17, -0.11, 0, 0.592));
    b.add(new THREE.BoxGeometry(0.014, 0.27, 0.014), 'gold', matrix(0.025, 0.355, -0.161, -0.11, 0, -0.559));
    b.add(new THREE.SphereGeometry(0.05, 6, 5), 'lapel', matrix(0.055, 0.115, -0.152, 0, 0, 0, 1.2, 0.85, 0.7));
    b.add(new THREE.CylinderGeometry(0.108, 0.15, 0.088, 8), 'giDark', matrix(0, 0.475, 0, 0, 0, 0, 1, 1, 0.85));
    b.add(new THREE.TorusGeometry(0.11, 0.014, 4, 10), 'gold', matrix(0, 0.516, 0, Math.PI / 2, 0, 0, 1, 0.85, 1));
    b.add(new THREE.CylinderGeometry(0.06, 0.068, 0.11, 7), 'skin', matrix(0, 0.545, 0));
    const frontZ = (x: number) => -0.188 + Math.abs(x) * 0.08;
    const dragon: Array<[number, number, number, number]> = [
      [-0.134, 0.398, 0.024, 0.5],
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
      b.add(new THREE.SphereGeometry(r, 6, 4), 'goldBright', matrix(x, y, frontZ(x) - 0.006, 0, 0, tilt, 1, 1.15, 0.42));
    }
    b.add(new THREE.BoxGeometry(0.034, 0.012, 0.012), 'gold', matrix(-0.155, 0.42, frontZ(-0.155) - 0.006, 0, 0, -0.75));
    b.add(new THREE.BoxGeometry(0.03, 0.011, 0.012), 'gold', matrix(-0.163, 0.398, frontZ(-0.163) - 0.006, 0, 0, -0.15));
    b.add(new THREE.BoxGeometry(0.012, 0.052, 0.012), 'gold', matrix(-0.108, 0.32, frontZ(-0.108) - 0.006, 0, 0, 0.5));
    b.add(new THREE.BoxGeometry(0.012, 0.052, 0.012), 'gold', matrix(-0.062, 0.294, frontZ(-0.062) - 0.006, 0, 0, -0.5));
    b.add(new THREE.BoxGeometry(0.026, 0.3, 0.02), 'gold', matrix(0, 0.29, 0.176, 0.08, 0, 0));
    b.add(new THREE.BoxGeometry(0.075, 0.075, 0.024), 'gold', matrix(0, 0.365, 0.172, 0.08, 0, Math.PI / 4));
    b.add(new THREE.SphereGeometry(0.022, 6, 4), 'giDark', matrix(0, 0.365, 0.184, 0, 0, 0, 1, 1, 0.5));
    b.add(new THREE.BoxGeometry(0.19, 0.024, 0.02), 'giDark', matrix(0, 0.435, 0.156, 0.12, 0, 0));
    return b;
  }

  private headBucket(): Bucket {
    const b = new Bucket();
    b.add(new THREE.SphereGeometry(0.132, 10, 8), 'skin', matrix(0, 0.11, 0, 0, 0, 0, 0.94, 1.04, 0.97));
    b.add(new THREE.SphereGeometry(0.095, 8, 6), 'skin', matrix(0, 0.05, -0.04, 0, 0, 0, 0.94, 0.86, 0.86));
    b.add(new THREE.SphereGeometry(0.03, 6, 5), 'skin', matrix(0.124, 0.105, 0.01, 0, 0, 0, 0.42, 1, 0.75));
    b.add(new THREE.SphereGeometry(0.03, 6, 5), 'skin', matrix(-0.124, 0.105, 0.01, 0, 0, 0, 0.42, 1, 0.75));
    for (const side of [-1, 1] as const) {
      const x = side * 0.052;
      b.add(new THREE.SphereGeometry(0.016, 6, 4), 'shirt', matrix(x, 0.118, -0.114, 0, 0, side * 0.16, 1.25, 0.4, 0.35));
      b.add(new THREE.SphereGeometry(0.0095, 6, 4), 'iris', matrix(x - side * 0.002, 0.117, -0.121, 0, 0, 0, 0.95, 1.0, 0.5));
      b.add(new THREE.SphereGeometry(0.0045, 5, 4), 'ink', matrix(x - side * 0.002, 0.117, -0.125));
      b.add(new THREE.BoxGeometry(0.062, 0.017, 0.018), 'hair', matrix(x, 0.147, -0.116, 0, side * 0.14, side * 0.3));
    }
    b.add(new THREE.BoxGeometry(0.018, 0.042, 0.03), 'skin', matrix(0, 0.088, -0.123, 0.24, 0, 0));
    b.add(new THREE.BoxGeometry(0.026, 0.01, 0.014), 'skinShade', matrix(0, 0.07, -0.12));
    b.add(new THREE.BoxGeometry(0.042, 0.007, 0.012), 'ink', matrix(0.011, 0.041, -0.124, 0, 0, 0.12));
    b.add(new THREE.BoxGeometry(0.008, 0.016, 0.01), 'ink', matrix(0.031, 0.049, -0.12, 0, 0, 0.12));
    b.add(new THREE.SphereGeometry(0.138, 9, 7), 'hair', matrix(0, 0.15, 0.035, 0, 0, 0, 0.99, 0.9, 1.0));
    b.add(new THREE.ConeGeometry(0.05, 0.15, 5), 'hair', matrix(0.0, 0.205, -0.09, -1.75, 0, 0.05));
    b.add(new THREE.ConeGeometry(0.047, 0.14, 5), 'hair', matrix(0.068, 0.198, -0.078, -1.85, 0, -0.42));
    b.add(new THREE.ConeGeometry(0.047, 0.14, 5), 'hair', matrix(-0.068, 0.198, -0.078, -1.85, 0, 0.42));
    b.add(new THREE.ConeGeometry(0.045, 0.13, 5), 'hair', matrix(0.116, 0.168, -0.04, -1.7, 0, -0.75));
    b.add(new THREE.ConeGeometry(0.045, 0.13, 5), 'hair', matrix(-0.116, 0.168, -0.04, -1.7, 0, 0.75));
    b.add(new THREE.ConeGeometry(0.058, 0.18, 5), 'hair', matrix(0.01, 0.26, 0.0, 0.18, 0, -0.16));
    b.add(new THREE.ConeGeometry(0.052, 0.16, 5), 'hair', matrix(-0.072, 0.25, 0.02, 0.12, 0, 0.46));
    b.add(new THREE.ConeGeometry(0.052, 0.16, 5), 'hair', matrix(0.078, 0.25, 0.025, -0.05, 0, -0.52));
    b.add(new THREE.ConeGeometry(0.05, 0.17, 5), 'hair', matrix(0.0, 0.24, 0.092, 0.62, 0, 0.08));
    b.add(new THREE.ConeGeometry(0.046, 0.15, 5), 'hair', matrix(-0.072, 0.22, 0.1, 0.56, 0, 0.52));
    b.add(new THREE.ConeGeometry(0.046, 0.15, 5), 'hair', matrix(0.072, 0.22, 0.1, 0.56, 0, -0.52));
    b.add(new THREE.ConeGeometry(0.044, 0.14, 5), 'hair', matrix(0.032, 0.252, -0.05, -0.4, 0, -0.28));
    b.add(new THREE.BoxGeometry(0.02, 0.095, 0.022), 'hairSheen', matrix(-0.036, 0.252, 0.012, 0.25, 0.3, 0.32));
    b.add(new THREE.BoxGeometry(0.018, 0.08, 0.02), 'hairSheen', matrix(0.05, 0.238, 0.05, 0.3, -0.3, -0.3));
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
    b.add(new THREE.ConeGeometry(0.044, 0.3, 5), 'hair', matrix(0.0, -0.11, 0.06, 2.6, 0, 0));
    b.add(new THREE.ConeGeometry(0.036, 0.23, 5), 'hair', matrix(0.048, -0.08, 0.05, 2.5, 0, -0.26));
    b.add(new THREE.ConeGeometry(0.034, 0.21, 5), 'hair', matrix(-0.048, -0.07, 0.055, 2.56, 0, 0.24));
    b.add(new THREE.ConeGeometry(0.03, 0.16, 5), 'hairSheen', matrix(0.012, -0.05, 0.075, 2.45, 0, -0.08));
    return b;
  }

  private upperArmBucket(side: -1 | 1): Bucket {
    const b = new Bucket();
    b.add(new THREE.SphereGeometry(0.088, 7, 5), 'skin', matrix(0, 0.01, 0, 0, 0, 0, 1.02, 0.9, 0.98));
    b.add(new THREE.CylinderGeometry(0.072, 0.058, 0.19, 7), 'skin', matrix(0, -0.1, 0));
    b.add(new THREE.SphereGeometry(0.066, 7, 5), 'skin', matrix(0, -0.095, -0.012, 0, 0, 0, 0.95, 1.14, 0.9));
    b.add(new THREE.SphereGeometry(0.054, 6, 5), 'skin', matrix(0, -0.2, 0));
    if (side === 1) {
      b.add(new THREE.CylinderGeometry(0.077, 0.073, 0.055, 8), 'wrap', matrix(0, -0.09, 0, 0, 0, 0.06));
      b.add(new THREE.BoxGeometry(0.022, 0.14, 0.014), 'wrap', matrix(0.022, -0.115, 0.085, 0.5, 0, 0.22));
      b.add(new THREE.BoxGeometry(0.02, 0.1, 0.012), 'lapelShade', matrix(-0.005, -0.11, 0.09, 0.68, 0, 0.34));
    } else {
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
    b.add(new THREE.CylinderGeometry(0.054, 0.05, 0.1, 7), 'skin', matrix(0, -0.05, 0));
    b.add(new THREE.SphereGeometry(0.058, 7, 5), 'skin', matrix(0, -0.048, -0.008, 0, 0, 0, 0.95, 1.12, 0.9));
    b.add(new THREE.CylinderGeometry(0.058, 0.055, 0.066, 8), 'wrap', matrix(0, -0.118, 0, 0, 0, 0.14));
    b.add(new THREE.CylinderGeometry(0.056, 0.053, 0.064, 8), 'lapelShade', matrix(0, -0.172, 0, 0, 0, -0.12));
    b.add(new THREE.CylinderGeometry(0.053, 0.049, 0.06, 8), 'wrap', matrix(0, -0.224, 0, 0, 0, 0.15));
    b.add(new THREE.CylinderGeometry(0.053, 0.05, 0.036, 8), 'glove', matrix(0, -0.252, 0));
    b.add(new THREE.SphereGeometry(0.05, 8, 6), 'glove', matrix(0, -0.292, 0, 0, 0, 0, 0.86, 1.1, 0.82));
    b.add(new THREE.BoxGeometry(0.064, 0.03, 0.05), 'glovePlate', matrix(0, -0.316, -0.02));
    b.add(new THREE.BoxGeometry(0.017, 0.05, 0.03), 'skin', matrix(-0.022, -0.348, -0.014));
    b.add(new THREE.BoxGeometry(0.018, 0.054, 0.032), 'skin', matrix(0.0, -0.352, -0.016));
    b.add(new THREE.BoxGeometry(0.017, 0.05, 0.03), 'skin', matrix(0.022, -0.348, -0.014));
    b.add(new THREE.BoxGeometry(0.018, 0.042, 0.03), 'glove', matrix(-0.044, -0.305, -0.018, 0, 0, 0.3));
    if (side === -1) {
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const bx = Math.cos(a) * 0.058;
        const bz = Math.sin(a) * 0.056;
        b.add(new THREE.SphereGeometry(0.014, 5, 4), i % 2 === 0 ? 'bead' : 'beadLight', matrix(bx, -0.205, bz));
      }
      b.add(new THREE.SphereGeometry(0.016, 5, 4), 'beadLight', matrix(0.024, -0.238, -0.048));
      b.add(new THREE.CylinderGeometry(0.006, 0.006, 0.03, 4), 'ropeDark', matrix(0.022, -0.222, -0.045, 0.2, 0, 0.1));
    }
    const bolts: Array<[number, number, number, number, number, number]> = [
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
    b.add(new THREE.CylinderGeometry(0.132, 0.104, THIGH_LEN, 8), 'trousers', matrix(0, -THIGH_LEN / 2, 0, 0, 0, 0, 1.02, 1, 0.98));
    b.add(new THREE.SphereGeometry(0.126, 8, 5), 'trousers', matrix(0, -0.1, 0, 0, 0, 0, 1.06, 0.55, 1.04));
    b.add(new THREE.SphereGeometry(0.102, 7, 5), 'trousers', matrix(0, -THIGH_LEN + 0.02, 0, 0, 0, 0, 1.02, 0.82, 1.0));
    return b;
  }

  private shinBucket(): Bucket {
    const b = new Bucket();
    b.add(new THREE.CylinderGeometry(0.114, 0.088, 0.17, 8), 'trousers', matrix(0, -0.075, 0, 0, 0, 0, 1.02, 1, 0.98));
    b.add(new THREE.CylinderGeometry(0.1, 0.092, 0.05, 8), 'trousers', matrix(0, -0.165, 0, 0, 0, 0, 1.02, 1, 1.0));
    b.add(new THREE.CylinderGeometry(0.088, 0.082, 0.048, 8), 'bootDark', matrix(0, -0.205, 0));
    b.add(new THREE.CylinderGeometry(0.08, 0.07, 0.19, 8), 'boot', matrix(0, -0.3, 0));
    b.add(new THREE.CylinderGeometry(0.083, 0.083, 0.02, 8), 'bootDark', matrix(0, -0.252, 0));
    b.add(new THREE.CylinderGeometry(0.075, 0.072, 0.02, 8), 'bootDark', matrix(0, -0.33, 0));
    for (let i = 0; i < 3; i++) {
      const y = -0.235 - i * 0.045;
      b.add(new THREE.BoxGeometry(0.05, 0.011, 0.012), 'lace', matrix(0, y, -0.074, 0, 0, 0.5));
      b.add(new THREE.BoxGeometry(0.05, 0.011, 0.012), 'lace', matrix(0, y, -0.074, 0, 0, -0.5));
    }
    b.add(new THREE.BoxGeometry(0.105, 0.075, 0.23), 'boot', matrix(0, -0.41, -0.05));
    b.add(new THREE.BoxGeometry(0.098, 0.066, 0.075), 'bootDark', matrix(0, -0.412, -0.152));
    b.add(new THREE.BoxGeometry(0.1, 0.05, 0.06), 'bootDark', matrix(0, -0.42, 0.055));
    b.add(new THREE.BoxGeometry(0.112, 0.03, 0.25), 'sole', matrix(0, -0.46, -0.055));
    return b;
  }

  private buildQuiver(): void {
    const b = new Bucket();
    // lacquered back quiver with brass rim and three spare arrows
    b.add(new THREE.CylinderGeometry(0.058, 0.046, 0.42, 8), 'lacquerDark', matrix(0, 0, 0));
    b.add(new THREE.CylinderGeometry(0.062, 0.062, 0.022, 8), 'brass', matrix(0, 0.205, 0));
    b.add(new THREE.CylinderGeometry(0.06, 0.06, 0.02, 8), 'verm', matrix(0, 0.14, 0));
    b.add(new THREE.CylinderGeometry(0.052, 0.052, 0.018, 8), 'brass', matrix(0, -0.18, 0));
    b.add(new THREE.BoxGeometry(0.03, 0.44, 0.018), 'cord', matrix(0.03, 0.03, -0.052, 0.2, 0, 0.12));
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.4;
      const ax = Math.cos(a) * 0.026;
      const az = Math.sin(a) * 0.026;
      b.add(new THREE.CylinderGeometry(0.005, 0.005, 0.26, 5), 'cream', matrix(ax, 0.3, az));
      b.add(new THREE.BoxGeometry(0.002, 0.075, 0.026), 'hdrRed', matrix(ax, 0.39, az, 0, a, 0));
      b.add(new THREE.SphereGeometry(0.008, 5, 4), 'hdrGold', matrix(ax, 0.432, az));
    }
    b.build(this.batchMat, this.outlineMat, this.outlineMeshes, this.quiver);
  }

  private makeShellPool(geo: THREE.BufferGeometry, cap: number): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geo, this.batchMat, cap);
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < cap; i++) mesh.setMatrixAt(i, this.zeroMat);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.visible = false;
    this.root.add(mesh);
    return mesh;
  }

  private pulseShellGeo(): THREE.BufferGeometry {
    const b = new Bucket();
    b.add(new THREE.CylinderGeometry(0.012, 0.012, 0.072, 6), 'brass', matrix(0, 0, 0));
    b.add(new THREE.CylinderGeometry(0.0125, 0.0125, 0.02, 6), 'verm', matrix(0, 0.04, 0));
    b.add(new THREE.CylinderGeometry(0.0128, 0.0128, 0.008, 6), 'hdrGold', matrix(0, -0.03, 0));
    return b.geometry();
  }

  private breacherShellGeo(): THREE.BufferGeometry {
    const b = new Bucket();
    b.add(new THREE.CylinderGeometry(0.019, 0.019, 0.085, 8), 'paper', matrix(0, 0, 0));
    b.add(new THREE.CylinderGeometry(0.0205, 0.0205, 0.026, 8), 'brass', matrix(0, -0.04, 0));
    b.add(new THREE.CylinderGeometry(0.0195, 0.0195, 0.014, 8), 'verm', matrix(0, 0.03, 0));
    return b.geometry();
  }

  private makeMesh(bucket: Bucket, outline = true): THREE.Mesh {
    return bucket.build(this.batchMat, outline ? this.outlineMat : null, this.outlineMeshes);
  }

  // ================================================================== public API (Avatar contract)

  setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  get visible(): boolean {
    return this.root.visible;
  }

  /**
   * Composite mode: move the animated weapon rigs, smear ghosts and FX meshes onto a visible
   * host avatar. Weapon rigs go into `spineMount` (synced to this rig's spine each frame), the
   * root-space FX go straight into `hostRoot`.
   */
  attachVisuals(hostRoot: THREE.Group, spineMount: THREE.Group): void {
    for (const id of WEAPON_IDS) {
      spineMount.add(this.weapons[id].root);
      const gs = this.ghosts[id];
      spineMount.add(gs[0], gs[1]);
      gs[0].userData.fx = true;
      gs[1].userData.fx = true;
    }
    const fx: THREE.Object3D[] = [
      this.burst.mesh,
      this.trail.mesh,
      this.tension.mesh,
      this.flashSprite,
      this.flashLight,
      this.arrowMesh,
      this.flyingMag,
      this.handMag,
      this.flyingShell,
      this.handShell,
      this.pulseShells,
      this.breacherShells,
      ...this.smoke.sprites,
    ];
    for (const o of fx) {
      o.userData.fx = true;
      hostRoot.add(o);
    }
  }

  /** Hide one weapon rig (the blade rig renders the wakizashi in composite mode). */
  hideWeapon(id: WeaponId): void {
    this.weapons[id].root.visible = false;
  }

  /** Copy the spine transform the weapon rigs live under onto the external mount. */
  syncVisualMount(mount: THREE.Group): void {
    mount.position.copy(this.spine.position);
    mount.quaternion.copy(this.spine.quaternion);
    mount.scale.copy(this.spine.scale);
  }

  setWeapon(id: WeaponId): void {
    if (id === this.weapon) return;
    const prev = this.weapon;
    this.weapon = id;
    this.switchFrom = prev;
    this.switchT = 0;
    this.reloading = false;
    this.reloadT = 0;
    this.reloadStage = 0;
    this.bowDraw = 0;
    this.holdT = 0;
    this.bowReleaseT = -1;
    this.arrowNocked = true;
    this.arrowMesh.visible = false;
    this.quiver.visible = id === 'rail';
    for (const key of WEAPON_IDS) {
      if (key !== id) this.weapons[key].root.visible = false;
    }
    this.ghostMats.accent.color.setHex(TUNE[id].ghostAccent);
    this.emit('weapon', undefined, undefined, id);
  }

  setElement(id: ElementId | null): void {
    this.element = id;
    if (id) {
      const g = ELEMENTS[id].glow;
      this.glowBase.setRGB(g[0], g[1], g[2]);
    }
  }

  /** Recoil / firing hook. Called by the host on every shot (also drives the impact frame). */
  kick(strength = 1): void {
    const w = this.weapon;
    const tune = TUNE[w];
    const n = clamp(strength / tune.kickBase, 0.15, 2.4);
    const blade = w === 'wakizashi';

    // springs
    this.vRockZ += tune.rockZ * n * M_ROCKZ;
    this.vRockPitch += tune.rockPitch * n * M_PITCH;
    this.vRockYaw += tune.rockYaw * n * M_YAW * this.lastSide;
    this.vClimb += tune.climb * n * M_CLIMB;
    this.vSlide += tune.slide * n * M_SLIDE;
    this.vRoll += tune.roll * n * 26 * (this.lastSide > 0 ? 1 : -0.7);

    this.shotCount++;
    this.lastSide = -this.lastSide;
    this.burstHeat = Math.min(1, this.burstHeat + tune.heat * n);
    if (w === 'pulse') this.driftZ += tune.drift * n;
    else this.driftZ += tune.drift * n * 0.5;

    // impact frame: full silhouette flash for breacher/bow, rate-limited for auto fire (≤ 3 Hz)
    const big = !blade && (w !== 'pulse' || this.impactCooldown <= 0);
    if (big) {
      this.impactPending = true;
      this.impactFrame = 2;
      this.impactCooldown = w === 'pulse' ? 0.32 : 0.1;
    } else {
      this.impactFrame = 2;
    }
    this.burstAge = 0;
    this.smearAge = 0;
    this.flashAge = 0;
    this.burstBig = big;
    this.burstStr = n;
    this.burstDur = tune.burstDur * (big ? 1 : 0.72);
    this.burstSize = tune.burstSize * (0.82 + 0.22 * Math.min(n, 1.6)) * (big ? 1 : 0.62);
    this.burstTint.setRGB(tune.burstTint[0], tune.burstTint[1], tune.burstTint[2]);
    this.smearDur = tune.smearDur;
    this.smearStr = Math.min(1.3, n);
    this.flashDur = 0.07 + 0.03 * Math.min(n, 1.5);
    this.flashStr = Math.min(1.4, n);
    (this.flashMat.color as THREE.Color).setRGB(tune.flashTint[0], tune.flashTint[1], tune.flashTint[2]);
    this.flashLight.color.setHex(w === 'pulse' ? 0x9fe6ff : w === 'rail' ? 0xffe2a0 : 0xff8a4a);
    this.burst.fire(this.burstSize, this.burstTint, this.shotCount * 1.37 + 0.5, this.burstDur, w === 'pulse' ? 26 : 32);

    // FX pulse for host camera
    this.fx.shake = Math.max(this.fx.shake, 0.2 + 0.5 * n);
    this.fx.zoom = Math.max(this.fx.zoom, 0.25 + 0.45 * n);
    this.fx.flash = Math.max(this.fx.flash, big ? 1 : 0.45);

    // shells / smoke / bow release
    if (w === 'pulse') {
      this.ejectPulseShell();
      if (this.vfxTier >= 1) this.spawnSmoke(1, this.vA.copy(this.lastMuzzleRoot), 0.6);
    } else if (w === 'breacher') {
      this.spawnSmoke(3, this.vA.copy(this.lastMuzzleRoot), 1.1);
      this.spawnSmoke(1, this.vB.copy(this.lastMuzzleRoot), 0.7);
    } else if (w === 'rail') {
      this.releaseArrow();
    }
    // brace step when sustained auto fire has walked the body back
    if (w === 'pulse' && this.stepT < 0 && Math.abs(this.driftZ) > 0.03) {
      this.stepT = 0;
      this.stepCount++;
    }
    this.emit('shot', n, big);
  }

  /** Trigger the current weapon's reload choreography (optional host hook). */
  reload(duration?: number): void {
    if (this.weapon === 'wakizashi' || this.reloading) return;
    this.reloading = true;
    this.reloadT = 0;
    this.reloadWeapon = this.weapon;
    this.reloadDur = Math.max(0.35, duration ?? TUNE[this.weapon].reload);
    this.reloadStage = 0;
    this.impactFrame = 2;
    if (this.weapon === 'rail') {
      this.bowDraw = 0;
      this.holdT = 0;
      this.arrowNocked = false;
      this.bowReleaseT = -1;
      this.arrowMesh.visible = false;
    }
    this.emit('reload-start', undefined, undefined, this.weapon, 'start');
  }

  get isReloading(): boolean {
    return this.reloading;
  }

  /** Start the one-handed cast pose. */
  cast(element: ElementId, duration = 0.3): void {
    this.element = element;
    const g = ELEMENTS[element].glow;
    this.glowBase.setRGB(g[0], g[1], g[2]);
    this.castT = Math.max(this.castT, duration);
  }

  /** Apply quality tier rules: outlines, shadows and FX density follow the profile. */
  setQuality(q: QualitySettings): void {
    this.vfxTier = clamp(Math.round(q.vfx ?? 2), 0, 2);
    for (const hull of this.outlineMeshes) hull.visible = q.outlines;
    const shadows = q.enemyShadows && q.shadow > 0;
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      if (m.userData.inkOutline) return;
      if (m === this.burst.mesh || m === this.trail.mesh || m === this.tension.mesh) return;
      m.castShadow = shadows;
      m.receiveShadow = false;
    });
    if (this.vfxTier === 0) {
      this.burst.mesh.visible = false;
      this.trail.hide();
      this.tension.mesh.visible = false;
      this.flashLight.intensity = 0;
      for (const id of WEAPON_IDS) {
        this.ghosts[id][0].visible = false;
        this.ghosts[id][1].visible = false;
      }
    }
  }

  leftHandWorld(out: THREE.Vector3): THREE.Vector3 {
    return this.leftHand.getWorldPosition(out);
  }

  muzzleWorld(out: THREE.Vector3): THREE.Vector3 {
    return this.muzzleAnchor.getWorldPosition(out);
  }

  /** Chest-height ray anchor for elemental cast origins. */
  castOrigin(out: THREE.Vector3): THREE.Vector3 {
    return out.set(this.root.position.x, this.root.position.y + 1.24, this.root.position.z);
  }

  /** Active FX tier (2 full, 1 reduced, 0 minimal) after setQuality. */
  get qualityTier(): number {
    return this.vfxTier;
  }

  /** Reset all dynamic state (used by the lab's deterministic capture). */
  reset(): void {
    this.time = 0;
    this.phase = 0;
    this.moveT = 0;
    this.sprintT = 0;
    this.aimT = 0;
    this.airT = 0;
    this.castT = 0;
    this.castBlend = 0;
    this.chargeT = 0;
    this.stanceT = this.weapon === 'wakizashi' ? 0 : 1;
    this.sRockZ = this.vRockZ = 0;
    this.sRockPitch = this.vRockPitch = 0;
    this.sRockYaw = this.vRockYaw = 0;
    this.sClimb = this.vClimb = 0;
    this.sSlide = this.vSlide = 0;
    this.sRoll = this.vRoll = 0;
    this.sHead = this.vHead = 0;
    this.sHair = this.vHair = 0;
    this.sSash = this.vSash = 0;
    this.driftZ = 0;
    this.stepT = -1;
    this.stepCount = 0;
    this.burstHeat = 0;
    this.shotCount = 0;
    this.lastSide = 1;
    this.impactPending = false;
    this.impactFrame = 2;
    this.impactCooldown = 0;
    this.burstAge = this.smearAge = this.flashAge = 99;
    this.switchT = 1;
    this.switchFrom = null;
    this.reloading = false;
    this.reloadT = 0;
    this.reloadStage = 0;
    this.flyingMagT = -1;
    this.flyingShellT = -1;
    this.flyingMag.visible = false;
    this.handMag.visible = false;
    this.flyingShell.visible = false;
    this.handShell.visible = false;
    for (let i = 0; i < 12; i++) this.shellLife[i] = 0;
    for (let i = 0; i < 5; i++) {
      this.smoke.life[i] = 0;
      this.smoke.sprites[i]!.visible = false;
    }
    this.pulseShells.visible = false;
    this.breacherShells.visible = false;
    this.bowDraw = 0;
    this.holdT = 0;
    this.bowReleaseT = -1;
    this.arrowNocked = true;
    this.arrowFlyT = -1;
    this.stringVib = 0;
    this.arrowMesh.visible = false;
    this.ikSnap = true;
    this.fx.shake = this.fx.zoom = this.fx.flash = this.fx.impact = 0;
    const rig = this.weapons[this.weapon];
    rig.root.visible = true;
    if (rig.barrel) rig.barrel.rotation.x = 0;
    if (rig.shell) rig.shell.visible = true;
    if (rig.mag) {
      rig.mag.visible = true;
      rig.mag.position.y = -0.043;
    }
    if (rig.bolt) rig.bolt.position.z = -0.03;
    this.quiver.visible = this.weapon === 'rail';
    for (const id of WEAPON_IDS) {
      this.ghosts[id][0].visible = false;
      this.ghosts[id][1].visible = false;
      if (id !== this.weapon) this.weapons[id].root.visible = false;
    }
    this.burst.mesh.visible = false;
    this.trail.hide();
    this.tension.mesh.visible = false;
    this.flashSprite.visible = false;
    this.flashLight.intensity = 0;
    this.batchMat.uniforms.uImpact!.value = 0;
    this.emit('weapon', undefined, undefined, this.weapon);
  }

  // ================================================================== update

  update(dt: number, s: AvatarUpdate): void {
    const step = clamp(dt, 0, 0.05);
    this.time = s.time;

    this.moveT = damp(this.moveT, clamp(s.move, 0, 1.4), 12, step);
    this.sprintT = damp(this.sprintT, clamp(s.sprint, 0, 1), 10, step);
    this.aimT = damp(this.aimT, clamp(s.aiming, 0, 1), 14, step);
    this.airT = damp(this.airT, s.onGround ? 0 : 1, 12, step);
    this.castT = Math.max(0, this.castT - step);
    this.chargeT = damp(this.chargeT, s.charging ? 1 : 0, 14, step);
    const castTarget = this.castT > 0 || s.charging ? 1 : 0;
    this.castBlend = damp(this.castBlend, castTarget, 18, step);
    this.stanceT = damp(this.stanceT, this.weapon === 'wakizashi' ? 0 : 1, 10, step);

    if (this.switchT < 1) this.switchT = Math.min(1, this.switchT + step / 0.26);
    if (this.reloading) this.advanceReload(step);
    this.advanceBow(step);

    // impact frame staging: frame 0 = white-hot, frame 1 = ink silhouette, then normal
    this.impactCooldown = Math.max(0, this.impactCooldown - step);
    if (this.impactPending) {
      this.impactPending = false;
      this.impactFrame = 0;
    } else if (this.impactFrame < 2) {
      this.impactFrame += 1;
    }
    if (this.burstAge < 9) this.burstAge += step;
    if (this.smearAge < 9) this.smearAge += step;
    if (this.flashAge < 9) this.flashAge += step;

    this.stepSprings(step);

    if (this.stepT >= 0) {
      this.stepT += step;
      if (this.stepT > 0.17) this.stepT = -1;
    }
    this.driftZ = damp(this.driftZ, 0, 3.4, step);
    this.burstHeat = damp(this.burstHeat, 0, 1.7, step);
    this.fx.shake = damp(this.fx.shake, 0, 9, step);
    this.fx.zoom = damp(this.fx.zoom, 0, 10, step);
    this.fx.flash = damp(this.fx.flash, 0, 14, step);

    this.applyPose(step, s);
    this.applyFx(step, s);
  }

  private stepSprings(step: number): void {
    if (step <= 0) return;
    const sub = step > 1 / 110 ? Math.ceil(step / (1 / 110)) : 1;
    const h = step / sub;
    for (let i = 0; i < sub; i++) {
      this.vRockZ += (-225 * this.sRockZ - 13.5 * this.vRockZ) * h;
      this.sRockZ += this.vRockZ * h;
      this.vRockPitch += (-196 * this.sRockPitch - 12.6 * this.vRockPitch) * h;
      this.sRockPitch += this.vRockPitch * h;
      this.vRockYaw += (-225 * this.sRockYaw - 15 * this.vRockYaw) * h;
      this.sRockYaw += this.vRockYaw * h;
      this.vClimb += (-289 * this.sClimb - 15.3 * this.vClimb) * h;
      this.sClimb += this.vClimb * h;
      this.vSlide += (-400 * this.sSlide - 20 * this.vSlide) * h;
      this.sSlide += this.vSlide * h;
      this.vRoll += (-260 * this.sRoll - 15 * this.vRoll) * h;
      this.sRoll += this.vRoll * h;
      // follower springs (overlapping action)
      this.vHead += (-95 * (this.sHead - this.sRockPitch * 0.58) - 8.4 * this.vHead) * h;
      this.sHead += this.vHead * h;
      this.vHair += (-72 * (this.sHair - (this.sRockPitch * 0.95 + this.sRockZ * 0.32)) - 5.6 * this.vHair) * h;
      this.sHair += this.vHair * h;
      this.vSash += (-56 * (this.sSash - (this.sRockPitch * 0.8 + this.sRockZ * 0.4)) - 4.6 * this.vSash) * h;
      this.sSash += this.vSash * h;
    }
  }

  private advanceReload(step: number): void {
    this.reloadT += step;
    const u = Math.min(1, this.reloadT / this.reloadDur);
    const w = this.reloadWeapon;
    if (w === 'pulse') {
      if (this.reloadStage < 1 && u >= 0.16) {
        this.reloadStage = 1;
        this.ejectMag();
      }
      if (this.reloadStage < 2 && u >= 0.52) {
        this.reloadStage = 2;
        this.gunJolt(0.28);
        this.emit('reload-beat', undefined, undefined, w, 'mag-seat');
      }
      if (this.reloadStage < 3 && u >= 0.66) {
        this.reloadStage = 3;
        this.emit('reload-beat', undefined, undefined, w, 'bolt');
      }
      if (this.reloadStage < 4 && u >= 0.78) {
        this.reloadStage = 4;
        this.gunJolt(0.24);
        this.emit('reload-beat', undefined, undefined, w, 'bolt-release');
      }
    } else if (w === 'breacher') {
      if (this.reloadStage < 1 && u >= 0.2) {
        this.reloadStage = 1;
        this.ejectBreacherShell();
        this.emit('reload-beat', undefined, undefined, w, 'eject');
      }
      if (this.reloadStage < 2 && u >= 0.58) {
        this.reloadStage = 2;
        this.gunJolt(0.14);
        this.emit('reload-beat', undefined, undefined, w, 'shell');
      }
      if (this.reloadStage < 3 && u >= 0.76) {
        this.reloadStage = 3;
        this.gunJolt(0.46);
        this.spawnSmoke(1, this.vA.copy(this.lastMuzzleRoot), 0.6);
        this.emit('reload-beat', undefined, undefined, w, 'snap');
      }
    } else if (w === 'rail') {
      if (this.reloadStage < 1 && u >= 0.56) {
        this.reloadStage = 1;
        this.arrowNocked = true;
        this.emit('reload-beat', undefined, undefined, w, 'nock');
      }
    }
    if (this.reloadT >= this.reloadDur) {
      this.reloading = false;
      this.reloadStage = 0;
      if (w === 'rail') {
        this.bowDraw = Math.max(this.bowDraw, 0.86);
        this.holdT = 0.06;
      }
      this.emit('reload-end', undefined, undefined, w, 'done');
    }
  }

  private advanceBow(step: number): void {
    if (this.stringVib > 0) {
      this.stringVib += step;
      if (this.stringVib > 0.7) this.stringVib = 0;
    }
    if (this.weapon !== 'rail') {
      this.bowDraw = 0;
      this.holdT = 0;
      this.bowReleaseT = -1;
      return;
    }
    if (this.reloading) return;
    if (this.bowReleaseT >= 0) {
      this.bowReleaseT += step;
      if (this.bowReleaseT >= 0.24 && !this.arrowNocked) this.arrowNocked = true;
      if (this.bowReleaseT >= 0.34) this.bowReleaseT = -1;
      return;
    }
    if (this.arrowNocked) {
      this.bowDraw = Math.min(1, this.bowDraw + step * (2.3 + 1.5 * (1 - this.bowDraw)));
      if (this.bowDraw > 0.86) this.holdT = Math.min(4, this.holdT + step);
    } else {
      this.holdT = 0;
    }
  }

  private gunJolt(amount: number): void {
    this.vClimb += amount * 7 * M_CLIMB * 0.12;
    this.vSlide += amount * 10 * M_SLIDE * 0.12;
    this.vRockPitch += amount * 3 * M_PITCH * 0.1;
  }

  private trembleAmt(): number {
    const d = smoothstep(0.8, 1.0, this.bowDraw);
    return d * clamp(this.holdT * 1.9, 0, 1);
  }

  // ================================================================== pose

  private applyPose(step: number, s: AvatarUpdate): void {
    const t = s.time;
    const amp = clamp(this.moveT, 0, 1.2) * (1 - this.airT * 0.85);
    if (s.onGround && amp > 0.02) {
      this.phase += step * (4.6 + 6.2 * Math.min(this.moveT, 1.4) + this.sprintT * 2.4);
    }
    const walk = walkCycle(this.phase, amp, this.sprintT, this.walk);
    const br = breathe(t, this.breath);
    const isBow = this.weapon === 'rail';
    const isBlade = this.weapon === 'wakizashi';
    const gunStance = this.stanceT;

    const aiming = clamp(this.aimT, 0, 1);
    const braced = clamp(aiming + this.burstHeat * 0.5 + (this.reloading ? 0.5 : 0) + (isBow ? this.bowDraw * 0.7 : 0), 0, 1);
    const rockZ = clamp(this.sRockZ, -0.5, 1.6);
    const rockPitch = clamp(this.sRockPitch, -0.5, 1.6);
    const rockYaw = clamp(this.sRockYaw, -1, 1);
    const heat = this.burstHeat;
    const tr = isBow ? this.trembleAmt() : 0;

    // ---- body / spine / head
    const crouch = (0.055 + 0.035 * braced) * gunStance;
    const bodyY = walk.bob * (1 - this.airT) - crouch * 0.55 - Math.max(0, rockZ) * 0.03 + this.sHead * 0.004;
    const bodyZ = this.driftZ + rockZ * 0.135;
    this.body.position.set(0, bodyY, bodyZ);
    const pelvisYaw = -(0.12 + 0.1 * braced) * gunStance;
    this.body.rotation.set(0, pelvisYaw + rockYaw * 0.05, 0);

    const chestY = br.chest * 0.45 - crouch * 0.45;
    this.spine.position.set(0, HIP_Y + chestY, 0);
    const bladeYaw = -(0.26 + 0.14 * braced) * gunStance;
    const spineX =
      walk.lean * (1 - gunStance * 0.55) +
      rockPitch * 0.36 -
      heat * 0.035 * gunStance -
      braced * 0.035 * gunStance +
      (isBow ? this.bowDraw * 0.05 : 0) -
      (isBlade ? 0 : 0);
    const spineY = walk.twist * (1 - aiming * 0.7) + bladeYaw - rockYaw * 0.14 - this.castBlend * 0.16;
    const spineZ = Math.sin(this.phase) * 0.02 * amp + rockZ * 0.022 + (isBow ? tr * Math.sin(t * 31.7) * 0.008 : 0);
    this.spine.rotation.set(spineX, spineY, spineZ);

    this.head.rotation.set(
      -spineX * 0.5 + this.sHead * 0.95 + br.head - (isBow ? this.bowDraw * 0.05 : 0) + (isBow ? tr * Math.sin(t * 47.3) * 0.006 : 0),
      -spineY * 0.82 + (isBow ? -0.06 * this.bowDraw : 0),
      -spineZ * 0.6,
    );

    // spine frame for analytic root → spine-local conversion
    this.spineOrigin.set(0, bodyY + HIP_Y + chestY, bodyZ);
    this.qSpine.setFromEuler(this.eA.set(spineX, spineY, spineZ, 'XYZ'));
    this.qSpineInv.copy(this.qSpine).invert();

    // hair + sash: drag + recoil follower springs
    const drag = this.sprintT * 0.22 + Math.min(this.moveT, 1.2) * 0.15;
    this.hairTail.rotation.x =
      -0.04 - drag * 0.85 - this.airT * 0.12 + Math.sin(t * 2.3) * 0.055 + Math.sin(this.phase) * 0.07 * amp + this.sHair * 0.75;
    this.hairTail.rotation.z = Math.sin(t * 1.7 + 0.6) * 0.045 + Math.sin(this.phase * 0.5) * 0.08 * amp + this.sHair * 0.3;
    this.sash.rotation.x =
      -drag * 0.7 - this.airT * 0.18 + Math.sin(t * 1.6) * 0.03 + Math.sin(this.phase + 0.6) * 0.07 * amp + this.sSash * 0.7;
    this.sash.rotation.z = Math.sin(t * 1.25 + 1.2) * 0.025 + Math.sin(this.phase * 0.5) * 0.055 * amp + this.sSash * 0.28;

    // ---- legs: walk cycle blended with the braced gun stance
    const stride = Math.min(1, amp);
    const hipWalkL = walk.legSwing;
    const hipWalkR = -walk.legSwing;
    const kneeWalkL = -Math.max(0, Math.sin(this.phase + Math.PI * 0.5)) * 0.85 * stride;
    const kneeWalkR = -Math.max(0, Math.sin(this.phase - Math.PI * 0.5)) * 0.85 * stride;
    let stHipL = 0.27;
    let stKneeL = -0.34;
    let stHipR = -0.21;
    let stKneeR = -0.3;
    if (isBow) {
      stHipL = 0.19;
      stKneeL = -0.27;
      stHipR = -0.27 - this.bowDraw * 0.06;
      stKneeR = -0.35 - this.bowDraw * 0.1;
    }
    // planted-foot compensation for the rock-back
    stHipL -= rockZ * 0.2;
    stKneeL += rockZ * 0.08;
    stHipR -= rockZ * 0.26;
    stKneeR -= rockZ * 0.28;
    // auto-fire brace step on the trailing leg
    if (this.stepT >= 0) {
      const u = clamp(this.stepT / 0.17, 0, 1);
      const lift = Math.sin(u * Math.PI);
      stHipR -= lift * 0.3;
      stKneeR -= lift * 0.62;
      stHipL += lift * 0.05;
    }
    const blend = clamp((1 - stride * 0.85) * (1 - this.airT) * gunStance, 0, 1);
    let hipL = lerp(hipWalkL, stHipL, blend);
    let kneeL = lerp(kneeWalkL, stKneeL, blend);
    let hipR = lerp(hipWalkR, stHipR, blend);
    let kneeR = lerp(kneeWalkR, stKneeR, blend);
    const rising = clamp(s.velY / 6, -1, 1);
    const air = this.airT;
    hipL = lerp(hipL, 0.42 + rising * 0.18, air);
    hipR = lerp(hipR, -0.22 + rising * 0.12, air);
    kneeL = lerp(kneeL, -0.9 - Math.max(0, -rising) * 0.2, air);
    kneeR = lerp(kneeR, -0.6, air);
    this.legL.rotation.set(hipL, 0.1 + 0.15 * blend, -0.05 - 0.03 * blend);
    this.legR.rotation.set(hipR, -0.08 - 0.15 * blend - pelvisYaw, 0.07 + 0.035 * blend);
    this.shinL.rotation.x = kneeL;
    this.shinR.rotation.x = kneeR;

    // ---- weapon pose in root space
    const rig = this.weapons[this.weapon];
    let gx: number;
    let gy: number;
    let gz: number;
    let pitch: number;
    let yaw: number;
    let roll: number;
    const u = this.reloading && this.reloadWeapon === this.weapon ? Math.min(1, this.reloadT / this.reloadDur) : -1;

    if (isBow) {
      const draw = this.bowDraw;
      gx = -0.05 - draw * 0.02;
      gy = 1.345 - draw * 0.015;
      gz = -0.56 + draw * 0.035;
      pitch = -0.02 + draw * 0.04;
      yaw = 0.06;
      roll = 0.22 - draw * 0.05;
      // trembling bow tension
      if (tr > 0) {
        gx += (Math.sin(t * 41.3) * 0.6 + Math.sin(t * 67.1 + 1.3) * 0.4) * 0.0075 * tr;
        gy += (Math.sin(t * 37.7 + 0.7) * 0.6 + Math.sin(t * 59.3) * 0.4) * 0.0065 * tr;
        roll += (Math.sin(t * 29.1) * 0.6 + Math.sin(t * 71.3) * 0.4) * 0.02 * tr;
        pitch += Math.sin(t * 33.7 + 0.4) * 0.014 * tr;
      }
      // release follow-through
      if (this.bowReleaseT >= 0) {
        const r = this.bowReleaseT;
        const e = Math.exp(-r * 7) * Math.cos(r * 15);
        gx -= e * 0.03;
        gy += e * 0.018;
        pitch += e * 0.1;
        roll -= e * 0.06;
      }
      // reload dip toward the back quiver
      if (u >= 0) {
        const dip = smoothstep(0.02, 0.2, u) * (1 - smoothstep(0.36, 0.58, u));
        gx -= dip * 0.07;
        gy -= dip * 0.17;
        gz += dip * 0.06;
        roll += dip * 0.55;
        pitch += dip * 0.28;
      }
      // sprint carry (bow lowered across the body)
      const sp = clamp(this.sprintT * (1 - aiming * 0.7), 0, 1);
      gy -= sp * 0.1;
      gz += sp * 0.04;
      roll -= sp * 0.25;
    } else if (isBlade) {
      gx = 0.2 + this.sSlide * 0.03;
      gy = 1.02 + this.sClimb * 0.06;
      gz = -0.12 + this.sSlide * 0.05;
      pitch = 0.32 - this.sClimb * 0.75;
      yaw = 0.18 + this.sRockYaw * 0.25;
      roll = 0.2 + this.sRoll * 0.35;
      const sp = clamp(this.sprintT, 0, 1);
      gy -= sp * 0.06;
      pitch -= sp * 0.3;
    } else {
      gx = lerp(0.158, 0.096, aiming);
      gy = lerp(1.045, 1.262, aiming);
      gz = lerp(-0.268, -0.225, aiming);
      pitch = lerp(-0.06, -0.012, aiming);
      yaw = lerp(0.1, 0.045, aiming);
      roll = lerp(-0.1, -0.045, aiming);
      // sprint carry across the body, muzzle down-left
      const sp = clamp(this.sprintT * (1 - aiming * 0.75) * (1 - this.airT * 0.4), 0, 1);
      gx = lerp(gx, 0.172, sp);
      gy = lerp(gy, 0.99, sp);
      gz = lerp(gz, -0.235, sp);
      pitch = lerp(pitch, -0.34, sp);
      yaw = lerp(yaw, 0.56, sp);
      roll = lerp(roll, -0.36, sp);
      gy += walk.bob * 0.35 * (1 - aiming) + Math.sin(this.phase * 2) * 0.006 * amp * (1 - aiming);
      // air: gun tucked closer
      gy -= this.airT * 0.03;
      gz += this.airT * 0.03;

      // reload choreography offsets
      if (u >= 0) {
        if (this.reloadWeapon === 'pulse') {
          const cant = smoothstep(0, 0.12, u) * (1 - smoothstep(0.74, 0.92, u));
          pitch += cant * 0.15;
          roll += cant * 0.55;
          yaw += cant * 0.18;
          gx -= cant * 0.035;
          gy -= cant * 0.03;
          gz += cant * 0.02;
        } else {
          const tilt = smoothstep(0, 0.16, u) * (1 - smoothstep(0.82, 0.96, u));
          const open = smoothstep(0.14, 0.26, u) * (1 - smoothstep(0.7, 0.8, u));
          pitch += tilt * 0.5 + open * 0.22;
          roll += tilt * 0.34;
          yaw += tilt * 0.12;
          gy += tilt * 0.02 - open * 0.02;
          gx -= tilt * 0.02;
        }
      }
    }

    // recoil offsets from the spring chain
    const climb = this.sClimb + (this.weapon === 'pulse' ? heat * 0.045 : 0);
    gz += this.sSlide * 0.055;
    gy += this.sClimb * 0.04 + rockZ * 0.03;
    gx += this.sRoll * 0.022 * this.lastSide;
    pitch += climb * 0.52;
    yaw += this.sSlide * 0.1 + rockYaw * 0.07;
    roll += this.sRoll * 0.3 * this.lastSide;

    // weapon raise / lower transition
    if (this.switchT < 1) {
      const k = clamp((this.switchT - 0.34) / 0.66, 0, 1);
      const e = easeOutBack(k);
      const inv = 1 - e;
      gy -= inv * 0.44;
      gz += inv * 0.12;
      pitch -= inv * 0.95;
      roll += inv * 0.5;
      gx += inv * 0.05;
    }

    this.gunPos.set(gx, gy, gz);
    this.gunQuat.setFromEuler(this.eA.set(pitch, yaw, roll, 'XYZ'));

    // ---- weapon root transform (spine-local) + visibility
    for (const id of WEAPON_IDS) {
      if (id === this.weapon) continue;
      const other = this.weapons[id];
      if (id === this.switchFrom && this.switchT < 0.4) {
        const k = this.switchT / 0.4;
        other.root.visible = true;
        this.toSpine(this.vA, this.vB.copy(this.lastGunPos));
        other.root.position.copy(this.vA);
        other.root.position.y -= k * 0.5;
        other.root.quaternion.copy(this.qSpineInv).multiply(this.qB.copy(this.lastGunQuat)).multiply(this.qC.setFromEuler(this.eA.set(-k * 0.8, 0, k * 0.5)));
      } else {
        other.root.visible = false;
      }
    }
    rig.root.visible = this.switchT >= 0.34;
    this.toSpine(this.vA, this.gunPos);
    this.qD.copy(this.qSpineInv).multiply(this.gunQuat);
    rig.root.position.copy(this.vA);
    rig.root.quaternion.copy(this.qD);

    // ---- anchors in root space
    const bowSpec = rig.bow;
    if (isBow && bowSpec) {
      const nockZ = bowSpec.restZ + this.bowDraw * bowSpec.drawLen + this.stringVibOffset();
      this.vB.set(0, bowSpec.nockY, nockZ).applyQuaternion(this.gunQuat).add(this.gunPos);
      this.nockRoot.copy(this.vB);
    } else {
      this.nockRoot.copy(this.gunPos);
    }
    this.lastGunPos.copy(this.gunPos);
    this.lastGunQuat.copy(this.gunQuat);
    this.lastNockRoot.copy(this.nockRoot);
    // muzzle root position
    this.vC.copy(rig.muzzle).applyQuaternion(this.gunQuat).add(this.gunPos);
    if (isBow && this.arrowNocked) {
      // bow muzzle anchor sits at the arrow tip line
      this.vC.copy(rig.muzzle).applyQuaternion(this.gunQuat).add(this.gunPos);
    }
    this.lastMuzzleRoot.copy(this.vC);
    this.muzzleAnchor.position.copy(this.vC);

    // quiver anchor (spine-local point → root space)
    this.vD.copy(QUIVER_ANCHOR_SPINE).applyQuaternion(this.qSpine).add(this.spineOrigin);
    this.lastQuiverRoot.copy(this.vD);

    // ---- hand IK targets (root space)
    const castK = this.castBlend;
    const useCastL = !isBow && castK > 0.01;
    if (isBow) {
      // left hand holds the bow riser; right hand works the string / quiver
      this.targetL.copy(this.gunPos).add(this.vE.set(0, 0.0, 0.004).applyQuaternion(this.gunQuat));
      this.poleL.copy(POLE_L_BOW);
      this.poleR.copy(POLE_R_GUN).lerp(POLE_R_DRAW, clamp(this.bowDraw * 1.15 + (this.bowReleaseT >= 0 ? 1 : 0), 0, 1));
      if (u >= 0) {
        this.sampleTrack(this.targetR, RAIL_RELOAD_R, u, this.gunPos, this.gunQuat, 0);
        this.poleR.lerp(POLE_R_QUIVER, smoothstep(0.05, 0.16, u) * (1 - smoothstep(0.28, 0.44, u)));
      } else if (this.bowReleaseT >= 0) {
        const r = this.bowReleaseT;
        const k = smoothstep(0, 0.045, r) * (1 - smoothstep(0.13, 0.32, r));
        this.targetR.copy(this.nockRoot).lerp(RELEASE_POINT_ROOT, k);
      } else {
        this.targetR.copy(this.nockRoot);
        if (tr > 0) {
          this.targetR.x += (Math.sin(t * 43.1 + 0.6) * 0.6 + Math.sin(t * 71.7) * 0.4) * 0.0055 * tr;
          this.targetR.y += (Math.sin(t * 39.3) * 0.6 + Math.sin(t * 61.1 + 1.1) * 0.4) * 0.005 * tr;
        }
      }
    } else {
      this.poleR.copy(POLE_R_GUN);
      this.poleL.copy(POLE_L_GUN);
      // right hand grips the weapon
      this.targetR.copy(rig.anchors.grip!).applyQuaternion(this.gunQuat).add(this.gunPos);
      if (u >= 0) {
        if (this.reloadWeapon === 'pulse') {
          const barrelAng = 0;
          this.sampleTrack(this.targetL, PULSE_RELOAD_L, u, this.gunPos, this.gunQuat, barrelAng);
        } else {
          const barrelAng = this.barrelAngle(u);
          this.sampleTrack(this.targetL, BREACHER_RELOAD_L, u, this.gunPos, this.gunQuat, barrelAng);
        }
      } else {
        this.targetL.copy(rig.anchors.support!).applyQuaternion(this.gunQuat).add(this.gunPos);
      }
    }

    // damp IK targets (weighty hands, but tight enough to stay glued on the gun)
    if (this.ikSnap) {
      this.ikL.copy(this.targetL);
      this.ikR.copy(this.targetR);
      this.ikSnap = false;
    } else {
      const k = 1 - Math.exp(-42 * Math.max(step, 1 / 240));
      this.ikL.lerp(this.targetL, k);
      this.ikR.lerp(this.targetR, k);
    }

    // ---- weapon part animation (reload props, bolt, barrel, limbs, string)
    this.animateWeaponParts(u, t, tr, step);

    // ---- arms
    this.vF.copy(this.ikL);
    this.toSpine(this.vF, this.vF);
    this.toSpine(this.vG, this.vH.copy(this.ikL).add(this.poleL));
    this.vG.sub(this.vF).normalize();
    const wL = isBow ? 1 : 1 - castK;
    if (wL > 0.001) this.solveArmIK(this.armL, this.foreL, this.vF, this.vG, 0, wL);
    if (useCastL) {
      const [cUpper, cFore] = castArmPose(castK, s.charging ? 1 : 0, t);
      const idleUpper = 0.07 + walk.armSwing * 0.7 + this.airT * 0.35;
      const idleFore = 0.24 + Math.max(0, -walk.armSwing) * 0.4;
      this.qE.setFromEuler(this.eA.set(lerp(idleUpper, cUpper, castK), 0.08 * castK, lerp(-0.16, -0.24, castK), 'XYZ'));
      this.armL.quaternion.slerp(this.qE, castK);
      this.qE.setFromEuler(this.eA.set(lerp(idleFore, cFore, castK), 0, 0, 'XYZ'));
      this.foreL.quaternion.slerp(this.qE, castK);
    }
    this.vF.copy(this.ikR);
    this.toSpine(this.vF, this.vF);
    this.toSpine(this.vG, this.vH.copy(this.ikR).add(this.poleR));
    this.vG.sub(this.vF).normalize();
    this.solveArmIK(this.armR, this.foreR, this.vF, this.vG, 0, 1);

    // ---- history for smear ghosts + muzzle trail (spine-local weapon pose, root-local muzzle)
    this.wHistHead = (this.wHistHead + 1) % HIST;
    this.wHistPos[this.wHistHead * 3] = this.vA.x;
    this.wHistPos[this.wHistHead * 3 + 1] = this.vA.y;
    this.wHistPos[this.wHistHead * 3 + 2] = this.vA.z;
    this.wHistQuat[this.wHistHead * 4] = this.qD.x;
    this.wHistQuat[this.wHistHead * 4 + 1] = this.qD.y;
    this.wHistQuat[this.wHistHead * 4 + 2] = this.qD.z;
    this.wHistQuat[this.wHistHead * 4 + 3] = this.qD.w;
    this.mHistHead = (this.mHistHead + 1) % HIST;
    this.mHist[this.mHistHead * 3] = this.vC.x;
    this.mHist[this.mHistHead * 3 + 1] = this.vC.y;
    this.mHist[this.mHistHead * 3 + 2] = this.vC.z;

    // ---- palm glow + fist crackle (as base avatar)
    const casting = this.castBlend > 0.02 && this.element !== null;
    if (casting) {
      const pulse = 0.55 + 0.25 * Math.sin(t * 13);
      this.glowMat.color.copy(this.glowBase);
      this.glowMat.opacity = this.castBlend * (0.5 + pulse * 0.45);
      const sc = (0.34 + this.chargeT * 0.16 + this.castBlend * 0.1) * (0.9 + 0.1 * Math.sin(t * 17));
      this.glow.scale.setScalar(sc);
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

  private stringVibOffset(): number {
    if (this.stringVib <= 0) return 0;
    return Math.exp(-this.stringVib * 13) * Math.sin(this.stringVib * 88) * 0.05;
  }

  private barrelAngle(u: number): number {
    const open = smoothstep(0.14, 0.26, u) * (1 - smoothstep(0.7, 0.8, u));
    let ang = -0.64 * open;
    if (u > 0.78) ang += Math.exp(-(u - 0.78) * 26) * Math.sin((u - 0.78) * 62) * 0.08;
    return ang;
  }

  private animateWeaponParts(u: number, t: number, tr: number, step: number): void {
    const w = this.weapon;
    if (w === 'pulse') {
      const rig = this.weapons.pulse;
      const mag = rig.mag!;
      const bolt = rig.bolt!;
      let magY = -0.043;
      let magVis = true;
      let rack = 0;
      if (u >= 0) {
        if (u >= 0.1 && u < 0.16) magY = -0.043 - smoothstep(0.1, 0.16, u) * 0.06;
        if (u >= 0.16 && u < 0.52) magVis = false;
        rack = smoothstep(0.66, 0.72, u) * (1 - smoothstep(0.74, 0.8, u));
      }
      mag.visible = magVis;
      mag.position.set(0, magY, -0.135);
      mag.rotation.x = 0.12;
      const jiggle = clamp(this.sSlide, 0, 1.3) * 0.028;
      bolt.position.set(-0.05, 0.075, -0.03 + rack * 0.075 + jiggle);
      // fresh mag in the left hand / ejected mag in flight
      const showHand = u >= 0.28 && u < 0.52;
      this.handMag.visible = showHand;
      if (showHand) {
        this.handMag.position.copy(this.ikL).add(this.vA.set(0, -0.02, 0.02).applyQuaternion(this.gunQuat));
        this.handMag.quaternion.copy(this.gunQuat).multiply(this.qA.setFromEuler(this.eA.set(0.12, 0, 0, 'XYZ')));
      }
      if (this.flyingMagT >= 0) {
        this.flyingMagT += step;
        this.flyingMagPos.addScaledVector(this.flyingMagVel, step);
        this.flyingMagVel.y -= 9.8 * step;
        this.eA.set(this.flyingMagSpin.x * this.flyingMagT, this.flyingMagSpin.y * this.flyingMagT, this.flyingMagSpin.z * this.flyingMagT, 'XYZ');
        this.flyingMag.quaternion.copy(this.flyingMagQuat).multiply(this.qA.setFromEuler(this.eA));
        this.flyingMag.position.copy(this.flyingMagPos);
        if (this.flyingMagT > 1.1 || this.flyingMagPos.y < 0.02) {
          this.flyingMagT = -1;
          this.flyingMag.visible = false;
        }
      }
    } else if (w === 'breacher') {
      const rig = this.weapons.breacher;
      const barrel = rig.barrel!;
      const shell = rig.shell!;
      const ang = u >= 0 ? this.barrelAngle(u) : 0;
      barrel.rotation.x = ang;
      shell.visible = !(u >= 0.2 && u < 0.58);
      const showHand = u >= 0.4 && u < 0.58;
      this.handShell.visible = showHand;
      if (showHand) {
        this.handShell.position.copy(this.ikL).add(this.vA.set(0, 0.0, -0.03).applyQuaternion(this.gunQuat));
        this.handShell.quaternion.copy(this.gunQuat);
      }
      if (this.flyingShellT >= 0) {
        this.flyingShellT += step;
        this.flyingShellPos.addScaledVector(this.flyingShellVel, step);
        this.flyingShellVel.y -= 9.8 * step;
        this.eA.set(this.flyingShellSpin.x * this.flyingShellT, this.flyingShellSpin.y * this.flyingShellT, this.flyingShellSpin.z * this.flyingShellT, 'XYZ');
        this.flyingShell.quaternion.copy(this.flyingShellQuat).multiply(this.qA.setFromEuler(this.eA));
        this.flyingShell.position.copy(this.flyingShellPos);
        if (this.flyingShellT > 1.1 || this.flyingShellPos.y < 0.02) {
          this.flyingShellT = -1;
          this.flyingShell.visible = false;
        }
      }
    } else if (w === 'rail') {
      const rig = this.weapons.rail;
      const spec = rig.bow!;
      // limb flex from draw + tremble
      const draw = this.bowDraw;
      const jit = tr > 0 ? (Math.sin(t * 47.1) * 0.6 + Math.sin(t * 73.7 + 0.8) * 0.4) * 0.006 * tr : 0;
      const aU1 = draw * 0.085 + jit;
      const aU2 = draw * 0.17 + jit * 1.6;
      const aL1 = -(draw * 0.075 + jit * 0.8);
      const aL2 = -(draw * 0.16 + jit * 1.4);
      rig.upperBase!.rotation.x = aU1;
      rig.upperTip!.rotation.x = aU2;
      rig.lowerBase!.rotation.x = aL1;
      rig.lowerTip!.rotation.x = aL2;
      // limb tip positions in bow-local space
      this.rotX(this.vA.copy(spec.upperMid), aU1);
      this.rotX(this.vB.copy(spec.upperTip), aU1 + aU2).add(this.vA).add(spec.upperBasePos);
      this.rotX(this.vC.copy(spec.lowerMid), aL1);
      this.rotX(this.vD.copy(spec.lowerTip), aL1 + aL2).add(this.vC).add(spec.lowerBasePos);
      // nock point
      this.vE.set(0, spec.nockY, spec.restZ + draw * spec.drawLen + this.stringVibOffset());
      rig.string!.update(this.vB, this.vE, this.vD);
      // arrow transform (root-local; mesh is parented to root)
      if (this.arrowFlyT >= 0) {
        this.arrowFlyT += step;
        this.arrowFlyPos.addScaledVector(this.arrowFlyDir, 44 * step);
        this.arrowMesh.position.copy(this.arrowFlyPos);
        if (this.arrowFlyT > 0.24) {
          this.arrowFlyT = -1;
          this.arrowMesh.visible = false;
        }
      } else if (this.arrowNocked) {
        this.arrowMesh.visible = true;
        this.arrowMesh.position.copy(this.vE).applyQuaternion(this.gunQuat).add(this.gunPos);
        this.arrowMesh.quaternion.copy(this.gunQuat);
      } else if (u >= 0.28 && u < 0.56) {
        // arrow in the right hand on its way from the quiver to the string
        this.arrowMesh.visible = true;
        this.arrowMesh.position.copy(this.ikR).add(this.vA.set(0, 0.01, -0.05).applyQuaternion(this.gunQuat));
        this.arrowMesh.quaternion.copy(this.gunQuat);
      } else {
        this.arrowMesh.visible = false;
      }
    }
  }

  private rotX(v: THREE.Vector3, ang: number): THREE.Vector3 {
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const y = v.y * c - v.z * s;
    const z = v.y * s + v.z * c;
    v.y = y;
    v.z = z;
    return v;
  }

  private releaseArrow(): void {
    this.bowReleaseT = 0;
    this.arrowNocked = false;
    this.bowDraw = 0;
    this.holdT = 0;
    this.stringVib = 0.0001;
    this.arrowFlyT = 0;
    this.arrowFlyPos.copy(this.lastNockRoot);
    this.arrowFlyDir.set(0, 0.015, -1).normalize().applyQuaternion(this.lastGunQuat);
    this.arrowMesh.visible = true;
    this.arrowMesh.position.copy(this.arrowFlyPos);
    this.arrowMesh.quaternion.copy(this.lastGunQuat);
  }

  // ---- IK + tracks

  private toSpine(out: THREE.Vector3, vRoot: THREE.Vector3): THREE.Vector3 {
    return out.copy(vRoot).sub(this.spineOrigin).applyQuaternion(this.qSpineInv);
  }

  private solveArmIK(
    arm: THREE.Group,
    fore: THREE.Group,
    targetSpine: THREE.Vector3,
    poleSpine: THREE.Vector3,
    twist: number,
    weight: number,
  ): void {
    const to = this.ikTo.subVectors(targetSpine, arm.position);
    const dist = to.length();
    if (dist < 1e-4) return;
    const maxL = ARM_L1 + ARM_L2 - 0.006;
    const minL = Math.abs(ARM_L1 - ARM_L2) + 0.05;
    const L = clamp(dist, minL, maxL);
    this.ikDir.copy(to).multiplyScalar(1 / dist);
    const cosA = clamp((ARM_L1 * ARM_L1 + L * L - ARM_L2 * ARM_L2) / (2 * ARM_L1 * L), -1, 1);
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
    this.ikPerp.copy(poleSpine).addScaledVector(this.ikDir, -poleSpine.dot(this.ikDir));
    if (this.ikPerp.lengthSq() < 1e-6) this.ikPerp.set(0, -1, 0).addScaledVector(this.ikDir, this.ikDir.y);
    this.ikPerp.normalize();
    this.ikUpper.copy(this.ikDir).multiplyScalar(cosA).addScaledVector(this.ikPerp, sinA).normalize();
    this.ikElbow.copy(arm.position).addScaledVector(this.ikUpper, ARM_L1);
    this.ikHand.copy(arm.position).addScaledVector(this.ikDir, L);
    this.ikFore.copy(this.ikHand).sub(this.ikElbow).normalize();
    this.qArm.setFromUnitVectors(this.ikDown, this.ikUpper);
    this.qArmInv.copy(this.qArm).invert();
    this.ikForeLocal.copy(this.ikFore).applyQuaternion(this.qArmInv);
    this.qFore.setFromUnitVectors(this.ikDown, this.ikForeLocal);
    if (twist !== 0) {
      this.qTwist.setFromAxisAngle(this.ikUp, twist);
      this.qFore.multiply(this.qTwist);
    }
    if (weight < 0.999) {
      this.qArm.slerp(arm.quaternion, 1 - weight);
      this.qFore.slerp(fore.quaternion, 1 - weight);
    }
    arm.quaternion.copy(this.qArm);
    fore.quaternion.copy(this.qFore);
  }

  private resolveKey(
    out: THREE.Vector3,
    key: TrackKey,
    gunPos: THREE.Vector3,
    gunQuat: THREE.Quaternion,
    barrelAng: number,
  ): void {
    const mode = key[1];
    if (mode === 'gun') {
      out.set(key[2], key[3], key[4]).applyQuaternion(gunQuat).add(gunPos);
    } else if (mode === 'barrel') {
      const px = key[2];
      let py = key[3] - 0.045;
      let pz = key[4] + 0.15;
      const c = Math.cos(barrelAng);
      const sn = Math.sin(barrelAng);
      const ry = py * c - pz * sn;
      const rz = py * sn + pz * c;
      py = ry + 0.045;
      pz = rz - 0.15;
      out.set(px, py, pz).applyQuaternion(gunQuat).add(gunPos);
    } else if (mode === 'root') {
      out.set(key[2], key[3], key[4]);
    } else if (mode === 'nock') {
      out.copy(this.nockRoot);
    } else {
      out.copy(this.lastQuiverRoot);
    }
  }

  private sampleTrack(
    out: THREE.Vector3,
    keys: readonly TrackKey[],
    u: number,
    gunPos: THREE.Vector3,
    gunQuat: THREE.Quaternion,
    barrelAng: number,
  ): void {
    let i = 0;
    while (i < keys.length - 2 && u >= keys[i + 1]![0]) i++;
    const a = keys[i]!;
    const b = keys[i + 1]!;
    const span = Math.max(1e-5, b[0] - a[0]);
    let k = clamp((u - a[0]) / span, 0, 1);
    k = k * k * (3 - 2 * k);
    this.resolveKey(this.vI, a, gunPos, gunQuat, barrelAng);
    this.resolveKey(this.vJ, b, gunPos, gunQuat, barrelAng);
    out.lerpVectors(this.vI, this.vJ, k);
  }

  // ================================================================== FX

  private applyFx(step: number, s: AvatarUpdate): void {
    const t = s.time;
    const w = this.weapon;
    const tune = TUNE[w];
    const rig = this.weapons[w];

    // ---- avatar impact-frame silhouette
    const u = this.batchMat.uniforms;
    if (this.impactFrame === 0) {
      u.uImpact!.value = 1;
      (u.uImpactColor!.value as THREE.Color).setRGB(3.6, 3.2, 2.7);
      u.uImpactRim!.value = 0;
    } else if (this.impactFrame === 1) {
      u.uImpact!.value = 1;
      (u.uImpactColor!.value as THREE.Color).setRGB(0.012, 0.014, 0.026);
      u.uImpactRim!.value = 1.8;
    } else {
      u.uImpact!.value = 0;
    }
    this.fx.impact = this.impactFrame === 0 ? 1 : this.impactFrame === 1 ? 0.65 : 0;

    // ---- impact burst billboard
    if (this.vfxTier >= 1 && this.burstAge < this.burstDur) {
      const p = clamp(this.burstAge / this.burstDur, 0, 1);
      const pol = this.impactFrame === 0 && this.burstBig ? 0 : 1;
      const fade = 1 - p * p;
      const alpha = fade * Math.min(1, 0.6 + this.burstStr * 0.45) * (this.burstBig ? 1 : 0.75);
      this.burst.mesh.position.copy(this.lastMuzzleRoot);
      this.burst.update(p, pol, alpha);
    } else {
      this.burst.update(1, 1, 0);
    }

    // ---- muzzle flash sprite + light
    if (this.flashAge < this.flashDur) {
      const k = 1 - this.flashAge / this.flashDur;
      this.flashSprite.visible = true;
      this.flashSprite.position.copy(this.lastMuzzleRoot);
      this.flashMat.opacity = Math.min(1, k * k * (0.55 + 0.5 * this.flashStr));
      const sc = tune.flashScale * (0.55 + 0.55 * this.flashStr) * (0.45 + 0.7 * k);
      this.flashSprite.scale.setScalar(sc);
      this.flashLight.position.copy(this.lastMuzzleRoot);
      this.flashLight.intensity = this.vfxTier >= 1 ? 30 * k * k * Math.min(1.5, this.flashStr) : 0;
    } else {
      this.flashSprite.visible = false;
      this.flashLight.intensity = 0;
    }

    // ---- smear ghosts + brush trail
    const smearOn = this.smearAge < this.smearDur && this.vfxTier >= 1 && this.smearStr > 0.05;
    for (const id of WEAPON_IDS) {
      const gs = this.ghosts[id];
      if (id === w && smearOn) {
        const k = 1 - this.smearAge / this.smearDur;
        const lagFrames = Math.max(1, Math.round(1 / 60 / Math.max(step, 1 / 240)));
        const idx1 = ((this.wHistHead - lagFrames) % HIST + HIST) % HIST;
        const idx2 = ((this.wHistHead - lagFrames * 2) % HIST + HIST) % HIST;
        gs[0].visible = true;
        gs[0].position.set(this.wHistPos[idx1 * 3]!, this.wHistPos[idx1 * 3 + 1]!, this.wHistPos[idx1 * 3 + 2]!);
        gs[0].quaternion.set(this.wHistQuat[idx1 * 4]!, this.wHistQuat[idx1 * 4 + 1]!, this.wHistQuat[idx1 * 4 + 2]!, this.wHistQuat[idx1 * 4 + 3]!);
        gs[1].visible = this.vfxTier >= 2;
        gs[1].position.set(this.wHistPos[idx2 * 3]!, this.wHistPos[idx2 * 3 + 1]!, this.wHistPos[idx2 * 3 + 2]!);
        gs[1].quaternion.set(this.wHistQuat[idx2 * 4]!, this.wHistQuat[idx2 * 4 + 1]!, this.wHistQuat[idx2 * 4 + 2]!, this.wHistQuat[idx2 * 4 + 3]!);
        this.ghostMats.accent.opacity = 0.62 * k;
        this.ghostMats.ink.opacity = 0.82 * k;
      } else {
        gs[0].visible = false;
        gs[1].visible = false;
      }
    }
    if (smearOn) {
      const age01 = clamp(this.smearAge / this.smearDur, 0, 1);
      const width = (w === 'pulse' ? 0.05 : 0.085) * (0.7 + 0.5 * this.smearStr);
      this.cA.setRGB(tune.burstTint[0] * 1.25 + 0.6, tune.burstTint[1] * 1.25 + 0.5, tune.burstTint[2] * 1.25 + 0.4);
      this.cB.setRGB(tune.burstTint[0] * 0.6, tune.burstTint[1] * 0.6, tune.burstTint[2] * 0.6);
      this.trail.setColors(this.cA, this.cB);
      this.trail.update(this.mHist, HIST, this.mHistHead, age01, width, Math.min(1.2, this.smearStr));
    } else {
      this.trail.hide();
    }

    // ---- bow tension focus ring at the arrowhead
    if (w === 'rail' && this.vfxTier >= 1 && this.bowDraw > 0.55 && this.bowReleaseT < 0) {
      const trA = this.trembleAmt();
      const alpha = smoothstep(0.55, 0.95, this.bowDraw) * (0.42 + 0.3 * trA + 0.08 * Math.sin(t * 24));
      this.vA.set(0, 0.05, -0.84).applyQuaternion(this.lastGunQuat).add(this.lastGunPos);
      this.tension.mesh.position.copy(this.vA);
      this.tension.update(clamp(alpha, 0, 1), this.bowDraw, trA, t, 0.52 + 0.05 * Math.sin(t * 19));
    } else {
      this.tension.update(0, 0, 0, 0, 0.6);
    }

    // ---- shells (instanced pools)
    this.updateShells(step);

    // ---- smoke sprites
    const sm = this.smoke;
    let anySmoke = false;
    for (let i = 0; i < sm.sprites.length; i++) {
      if (sm.life[i]! <= 0) continue;
      anySmoke = true;
      sm.life[i]! -= step;
      const life = sm.life[i]!;
      if (life <= 0) {
        sm.sprites[i]!.visible = false;
        continue;
      }
      const p = 1 - life / sm.maxLife[i]!;
      const i3 = i * 3;
      sm.vel[i3 + 1]! += 0.55 * step;
      sm.vel[i3]! *= 1 - 1.6 * step;
      sm.vel[i3 + 2]! *= 1 - 1.6 * step;
      sm.sprites[i]!.position.x += sm.vel[i3]! * step;
      sm.sprites[i]!.position.y += sm.vel[i3 + 1]! * step;
      sm.sprites[i]!.position.z += sm.vel[i3 + 2]! * step;
      const sc = sm.size0[i]! * (0.55 + 1.25 * p);
      sm.sprites[i]!.scale.setScalar(sc);
      sm.mats[i]!.opacity = Math.sin(Math.min(1, p * 3.2) * Math.PI * 0.5) * (1 - p) * (1 - p) * 0.62;
      sm.mats[i]!.rotation = p * 1.4 + i;
    }
    void anySmoke;
    void t;
    void step;
  }

  private updateShells(step: number): void {
    let pIdx = 0;
    let bIdx = 0;
    for (let i = 0; i < 12; i++) {
      const kind = this.shellKind[i]!;
      if (kind === 0) continue;
      const i3 = i * 3;
      if (this.shellLife[i]! > 0) {
        this.shellLife[i]! -= step;
        this.shellVel[i3 + 1]! -= 9.8 * step;
        this.shellPos[i3]! += this.shellVel[i3]! * step;
        this.shellPos[i3 + 1]! += this.shellVel[i3 + 1]! * step;
        this.shellPos[i3 + 2]! += this.shellVel[i3 + 2]! * step;
        this.shellRot[i3]! += this.shellRotV[i3]! * step;
        this.shellRot[i3 + 1]! += this.shellRotV[i3 + 1]! * step;
        this.shellRot[i3 + 2]! += this.shellRotV[i3 + 2]! * step;
        if (this.shellPos[i3 + 1]! < 0.02) {
          this.shellPos[i3 + 1] = 0.02;
          this.shellVel[i3 + 1] = -this.shellVel[i3 + 1]! * 0.32;
          this.shellVel[i3]! *= 0.6;
          this.shellVel[i3 + 2]! *= 0.6;
          this.shellRotV[i3]! *= 0.5;
          this.shellRotV[i3 + 2]! *= 0.5;
        }
      }
      if (kind === 1) {
        const slot = pIdx++;
        if (this.shellLife[i]! > 0) {
          const fade = Math.min(1, this.shellLife[i]! * 3);
          this.eA.set(this.shellRot[i3]!, this.shellRot[i3 + 1]!, this.shellRot[i3 + 2]!, 'XYZ');
          this.qA.setFromEuler(this.eA);
          this.vA.set(this.shellPos[i3]!, this.shellPos[i3 + 1]!, this.shellPos[i3 + 2]!);
          this.scaleOne.set(fade, fade, fade);
          this.mA.compose(this.vA, this.qA, this.scaleOne);
          this.pulseShells.setMatrixAt(slot, this.mA);
        }
      } else {
        const slot = bIdx++;
        if (this.shellLife[i]! > 0) {
          const fade = Math.min(1, this.shellLife[i]! * 3);
          this.eA.set(this.shellRot[i3]!, this.shellRot[i3 + 1]!, this.shellRot[i3 + 2]!, 'XYZ');
          this.qA.setFromEuler(this.eA);
          this.vA.set(this.shellPos[i3]!, this.shellPos[i3 + 1]!, this.shellPos[i3 + 2]!);
          this.scaleOne.set(fade, fade, fade);
          this.mA.compose(this.vA, this.qA, this.scaleOne);
          this.breacherShells.setMatrixAt(slot, this.mA);
        }
      }
    }
    this.scaleOne.set(1, 1, 1);
    const pWas = this.pulseShells.userData.wasVisible === true;
    if (pIdx > 0 || pWas) {
      for (let s = pIdx; s < this.shellCapPulse; s++) this.pulseShells.setMatrixAt(s, this.zeroMat);
      this.pulseShells.instanceMatrix.needsUpdate = true;
      this.pulseShells.visible = pIdx > 0;
      this.pulseShells.userData.wasVisible = pIdx > 0;
    }
    const bWas = this.breacherShells.userData.wasVisible === true;
    if (bIdx > 0 || bWas) {
      for (let s = bIdx; s < 4; s++) this.breacherShells.setMatrixAt(s, this.zeroMat);
      this.breacherShells.instanceMatrix.needsUpdate = true;
      this.breacherShells.visible = bIdx > 0;
      this.breacherShells.userData.wasVisible = bIdx > 0;
    }
  }

  private spawnShell(kind: 1 | 2, pos: THREE.Vector3, vel: THREE.Vector3, spin: THREE.Vector3): void {
    const capPulse = this.shellCapPulse;
    const start = kind === 1 ? 0 : capPulse;
    const end = kind === 1 ? capPulse : 12;
    let slot = -1;
    let oldest = start;
    let oldestLife = 99;
    for (let i = start; i < end; i++) {
      if (this.shellLife[i]! <= 0) {
        slot = i;
        break;
      }
      if (this.shellLife[i]! < oldestLife) {
        oldestLife = this.shellLife[i]!;
        oldest = i;
      }
    }
    if (slot < 0) slot = oldest;
    this.shellKind[slot] = kind;
    this.shellLife[slot] = 1.5;
    const i3 = slot * 3;
    this.shellPos[i3] = pos.x;
    this.shellPos[i3 + 1] = pos.y;
    this.shellPos[i3 + 2] = pos.z;
    this.shellVel[i3] = vel.x;
    this.shellVel[i3 + 1] = vel.y;
    this.shellVel[i3 + 2] = vel.z;
    this.shellRot[i3] = this.shotCount * 0.7;
    this.shellRot[i3 + 1] = this.shotCount * 1.3;
    this.shellRot[i3 + 2] = this.shotCount * 0.4;
    this.shellRotV[i3] = spin.x;
    this.shellRotV[i3 + 1] = spin.y;
    this.shellRotV[i3 + 2] = spin.z;
  }

  private ejectPulseShell(): void {
    const side = this.lastSide;
    this.vA.copy(this.lastGunPos).add(this.vB.set(0.03 * side, 0.07, -0.12).applyQuaternion(this.lastGunQuat));
    this.vC.set(0.9 * side + 0.2, 1.5, 0.7).applyQuaternion(this.lastGunQuat);
    this.vD.set(9 * side, 3, 6);
    this.spawnShell(1, this.vA, this.vC, this.vD);
  }

  private ejectBreacherShell(): void {
    this.flyingShellT = 0;
    this.flyingShellPos.copy(this.lastGunPos).add(this.vA.set(0.02, 0.12, -0.08).applyQuaternion(this.lastGunQuat));
    this.flyingShellQuat.copy(this.lastGunQuat);
    this.flyingShellVel.set(0.55, 1.7, 0.95);
    this.flyingShellSpin.set(7, 2.5, 4.5);
    this.flyingShell.visible = true;
    this.spawnSmoke(2, this.flyingShellPos, 0.7);
  }

  private ejectMag(): void {
    const rig = this.weapons.pulse;
    this.flyingMagT = 0;
    this.flyingMagPos.copy(this.lastGunPos).add(this.vA.set(0, -0.11, -0.135).applyQuaternion(this.lastGunQuat));
    this.flyingMagQuat.copy(this.lastGunQuat).multiply(this.qA.setFromEuler(this.eA.set(0.12, 0, 0, 'XYZ')));
    this.flyingMagVel.set(0.62, 0.28, 0.55).applyQuaternion(this.lastGunQuat);
    this.flyingMagSpin.set(3.2, 1.1, 4.4);
    this.flyingMag.visible = true;
    if (rig.mag) rig.mag.visible = false;
  }

  private spawnSmoke(count: number, pos: THREE.Vector3, strength: number): void {
    if (this.vfxTier < 1) return;
    const n = this.vfxTier >= 2 ? count : Math.min(1, count);
    const sm = this.smoke;
    for (let c = 0; c < n; c++) {
      let slot = -1;
      let oldest = 0;
      let oldestLife = 99;
      for (let i = 0; i < sm.sprites.length; i++) {
        if (sm.life[i]! <= 0) {
          slot = i;
          break;
        }
        if (sm.life[i]! < oldestLife) {
          oldestLife = sm.life[i]!;
          oldest = i;
        }
      }
      if (slot < 0) slot = oldest;
      const i3 = slot * 3;
      sm.sprites[slot]!.position.set(pos.x, pos.y, pos.z);
      sm.vel[i3] = (c - (n - 1) * 0.5) * 0.5 + this.lastSide * 0.15 * c;
      sm.vel[i3 + 1] = 0.45 + c * 0.18;
      sm.vel[i3 + 2] = -0.55 - c * 0.25;
      sm.maxLife[slot] = 0.62 + c * 0.14;
      sm.life[slot] = sm.maxLife[slot]!;
      sm.size0[slot] = (0.24 + c * 0.08) * strength * (this.vfxTier >= 2 ? 1 : 0.8);
      sm.sprites[slot]!.visible = true;
      sm.sprites[slot]!.scale.setScalar(sm.size0[slot]! * 0.5);
      sm.mats[slot]!.opacity = 0.5;
    }
  }

  private emit(type: GunV3Event['type'], strength?: number, big?: boolean, weapon?: WeaponId, beat?: string): void {
    if (!this.opts.onEvent) return;
    const e: GunV3Event = { type, weapon: weapon ?? this.weapon };
    if (strength !== undefined) e.strength = strength;
    if (big !== undefined) e.big = big;
    if (beat !== undefined) e.beat = beat;
    this.opts.onEvent(e);
  }
}
