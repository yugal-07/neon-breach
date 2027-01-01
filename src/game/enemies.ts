import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { AudioEngine } from './audio';
import { pointBlocked, resolveCircle, sampleFlow, segmentBlocked, segmentSteer, spawnPointAround, updateFlowField } from './city';
import { addInkOutline, createCelBatchMaterial, createCelMaterial, createOutlineMaterial, createWashMaterial } from './cel';
import { ARENA, WAKIZASHI, WORLD, type QualitySettings } from './constants';
import {
  applyHit,
  COMBOS,
  createStatuses,
  ELEMENT_RULES,
  ELEMENTS,
  isFrozen,
  isStaggered,
  statusMoveFactor,
  tick,
  type ElementId,
  type PowerSlot,
  type StatusId,
  type Statuses,
} from './elements';
import { walkHeight } from './terrain';
import type { Effects } from './effects';
import {
  HIT_FEEDBACK,
  hitFeedbackPlan,
  hitTint,
  squashPulse,
  tumblePose,
} from './hitFeedback';
import { applyHorrorDetails as applyHorrorPass } from './horror';
import { createBloodTexture, createYokaiTextures } from './textures';
import { clamp, damp, easeOutCubic, rand, randBell, raySphere, TAU } from './utils';

export type EnemyKind = 'shambler' | 'crawler' | 'spitter' | 'bloater' | 'screamer' | 'brute';
export type DamageSource = 'gun' | 'blade' | 'shove' | ElementId;

export interface ElementHitOutcome {
  hit: boolean;
  damage: number;
  killed: boolean;
  damageMul: number;
  bonus: number;
  added: StatusId[];
  removed: StatusId[];
  spread: boolean;
}

/** Per-enemy animated horror props (boundary groups; merged rigid bits stay in shared batches). */
interface HorrorRig {
  tongue?: THREE.Object3D;
  danglingEye?: THREE.Object3D;
  legs?: THREE.Object3D[];
  mandibles?: THREE.Object3D[];
  hair?: THREE.Object3D;
  bellyGlow?: THREE.Object3D;
  wings?: THREE.Object3D[];
  flare?: THREE.Object3D[];
}

interface EnemyParts {
  core?: THREE.Mesh;
  torso?: THREE.Object3D;
  head?: THREE.Object3D;
  jaw?: THREE.Object3D;
  armL?: THREE.Object3D;
  armR?: THREE.Object3D;
  legL?: THREE.Object3D;
  legR?: THREE.Object3D;
  kneeL?: THREE.Object3D;
  kneeR?: THREE.Object3D;
  muzzles: THREE.Object3D[];
}

/** Per-kind coloured-pencil material set (shared for the manager's lifetime). */
interface KindMats {
  skin: THREE.ShaderMaterial;
  cloth: THREE.ShaderMaterial;
  accent: THREE.ShaderMaterial;
}

/** Per-material cel params baked into vertex attributes so one batch material draws them all. */
interface CelBake {
  base: [number, number, number];
  emissive: [number, number, number];
  cel: [number, number, number];
  cell: number;
}

// Yokai pattern atlas: 7 128px pattern canvases + one white cell, 2px edge padding per cell.
const ATLAS_ORDER = ['washi', 'cloth', 'scales', 'fur', 'feathers', 'oni', 'chitin'] as const;
const ATLAS_COLS = 4;
const ATLAS_ROWS = 2;
const ATLAS_CELL = 128;
const ATLAS_PAD = 2;
const ATLAS_STEP = ATLAS_CELL + ATLAS_PAD * 2;
const ATLAS_W = ATLAS_COLS * ATLAS_STEP;
const ATLAS_H = ATLAS_ROWS * ATLAS_STEP;
const ATLAS_WHITE_CELL = ATLAS_ORDER.length;

function buildYokaiAtlas(tex: Record<(typeof ATLAS_ORDER)[number], THREE.CanvasTexture>): {
  atlas: THREE.CanvasTexture;
  cells: Map<THREE.Texture, number>;
} {
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS_W;
  canvas.height = ATLAS_H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, ATLAS_W, ATLAS_H);
  const cells = new Map<THREE.Texture, number>();
  ATLAS_ORDER.forEach((name, i) => {
    const source = tex[name];
    cells.set(source, i);
    const img = source.image as CanvasImageSource;
    const x = (i % ATLAS_COLS) * ATLAS_STEP + ATLAS_PAD;
    // Cell rows are numbered bottom-up in UV space; canvas y grows down.
    const y = ATLAS_H - (Math.floor(i / ATLAS_COLS) + 1) * ATLAS_STEP + ATLAS_PAD;
    ctx.drawImage(img, x, y, ATLAS_CELL, ATLAS_CELL);
    // Replicate the border texels so linear filtering and mipmaps never bleed between cells.
    ctx.drawImage(img, 0, 0, ATLAS_CELL, 1, x, y - ATLAS_PAD, ATLAS_CELL, ATLAS_PAD);
    ctx.drawImage(img, 0, ATLAS_CELL - 1, ATLAS_CELL, 1, x, y + ATLAS_CELL, ATLAS_CELL, ATLAS_PAD);
    ctx.drawImage(img, 0, 0, 1, ATLAS_CELL, x - ATLAS_PAD, y, ATLAS_PAD, ATLAS_CELL);
    ctx.drawImage(img, ATLAS_CELL - 1, 0, 1, ATLAS_CELL, x + ATLAS_CELL, y, ATLAS_PAD, ATLAS_CELL);
    ctx.drawImage(img, 0, 0, 1, 1, x - ATLAS_PAD, y - ATLAS_PAD, ATLAS_PAD, ATLAS_PAD);
    ctx.drawImage(img, ATLAS_CELL - 1, 0, 1, 1, x + ATLAS_CELL, y - ATLAS_PAD, ATLAS_PAD, ATLAS_PAD);
    ctx.drawImage(img, 0, ATLAS_CELL - 1, 1, 1, x - ATLAS_PAD, y + ATLAS_CELL, ATLAS_PAD, ATLAS_PAD);
    ctx.drawImage(img, ATLAS_CELL - 1, ATLAS_CELL - 1, 1, 1, x + ATLAS_CELL, y + ATLAS_CELL, ATLAS_PAD, ATLAS_PAD);
  });
  const atlas = new THREE.CanvasTexture(canvas);
  atlas.colorSpace = THREE.NoColorSpace;
  atlas.wrapS = atlas.wrapT = THREE.ClampToEdgeWrapping;
  atlas.minFilter = THREE.LinearMipmapLinearFilter;
  atlas.magFilter = THREE.LinearFilter;
  atlas.anisotropy = 4;
  return { atlas, cells };
}

export interface Enemy {
  id: number;
  kind: EnemyKind;
  group: THREE.Group;
  scaleRoot: THREE.Object3D;
  modelScale: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  yaw: number;
  hp: number;
  maxHp: number;
  state: 'spawning' | 'active' | 'dying';
  stateT: number;
  dyingT: number;
  hitBaseY: number;
  bodyY: number;
  bodyR: number;
  critY: number;
  critR: number;
  critFwd: number;
  radius: number;
  parts: EnemyParts;
  chargeSprite: THREE.Sprite;
  chargeMat: THREE.SpriteMaterial;
  fxColor: THREE.Color;
  flash: number;
  /** Elemental hit pop: 0..1 additive emissive tint on the shared cel batch. */
  hitFlash: number;
  hitFlashDecay: number;
  hitTintR: number;
  hitTintG: number;
  hitTintB: number;
  /** Squash amplitude/duration/remaining for the struck body. */
  hitSquash: number;
  hitSquashTime: number;
  hitSquashT: number;
  /** Visual-only hop + tumble (never touches gameplay position). */
  hitHop: number;
  hitHopV: number;
  hitTumble: number;
  hitTumbleTime: number;
  hitTumbleT: number;
  /** Tumble rotations applied last frame, restored before the AI pose runs. */
  hitRollX: number;
  hitRollZ: number;
  /** Throttle for DoT tick impact FX. */
  hitTickT: number;
  telegraph: number;
  attackCd: number;
  shootCd: number;
  chargeT: number;
  slamCd: number;
  slamT: number;
  lungeT: number;
  armKick: number;
  strafeDir: number;
  strafeT: number;
  gait: number;
  lastStep: number;
  phase: number;
  /** Seeded signature flaw: 0 dead hanging arm, 1 oversize hand, 2 permanent head tilt, 3 hunch growth cluster, 4 limp leg. */
  flawKind: number;
  /** Flawed side: -1 = left, 1 = right. */
  flawSide: number;
  /** Permanent seeded head tilt in radians (small base; amplified for flawKind 2). */
  flawTilt: number;
  speedMul: number;
  dmgMul: number;
  enraged: boolean;
  stunnedTimer: number;
  statuses: Statuses;
  statusSprite?: THREE.Sprite;
  burnFxT: number;
  moanT: number;
  phase2: boolean;
  dashCd: number;
  dashWindT: number;
  dashT: number;
  dashDirX: number;
  dashDirZ: number;
  lastNoiseX: number;
  lastNoiseZ: number;
  noiseT: number;
  echoT: number;
  wanderX: number;
  wanderZ: number;
  wanderT: number;
  gaitRate: number;
  moveBlend: number;
  stareT: number;
  sawPlayer: boolean;
  grabT: number;
  fallDir: number;
  nextBleedT: number;
  bloodMesh?: THREE.Mesh;
  /** Slot in the per-kind InstancedMesh batches (see setupEnemyBatch). */
  batchSlot?: number;
  /** Hidden per-enemy transform proxies feeding the shared instanced parts. */
  batchRefs?: EnemyBatchRef[];
  /** Animated horror props added by the Phase 5 pass. */
  horror?: HorrorRig;
}

/** One shared instanced draw for a rigid enemy part (all live enemies of a kind share it). */
interface EnemyBatch {
  mesh: THREE.InstancedMesh;
  geometry: THREE.BufferGeometry;
  outline: boolean;
  baseCast: boolean;
}

interface EnemyBatchRef {
  proxy: THREE.Mesh;
  batch: EnemyBatch;
}

export interface EnemyHost {
  hurtPlayer(amount: number, from: THREE.Vector3): void;
  onKilled(e: Enemy, crit: boolean, byBlade: boolean): void;
  shake(amount: number): void;
  /** Optional impact-frame hook: game.ts wires this to its hit-stop timer. */
  hitStop?(seconds: number): void;
  /** Optional directional camera nudge toward the hit target (dir is normalized). */
  nudgeCamera?(dx: number, dz: number, strength: number): void;
}

interface Projectile {
  active: boolean;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  sprite: THREE.Sprite;
  spriteMat: THREE.SpriteMaterial;
  vel: THREE.Vector3;
  life: number;
  damage: number;
  size: number;
  fxColor: THREE.Color;
}

const MAX_PROJECTILES = 64;
const MAX_ENEMIES = 34;

/** Elemental damage sources (as opposed to gun/blade/shove). */
const isElementSource = (s: DamageSource): s is ElementId =>
  s === 'water' || s === 'wind' || s === 'fire' || s === 'earth';

/** Deterministic 0..1 hash for per-spawn variation (seeded from Enemy.phase). */
const hash01 = (x: number): number => {
  const v = Math.sin(x) * 43758.5453;
  return v - Math.floor(v);
};

/** Deterministic 0..1 hash for seeded face features (same spawn rebuilds identically). */
const faceHash = (phase: number, k: number): number => {
  const v = Math.sin(phase * 12.9898 + k * 78.233) * 43758.5453;
  return v - Math.floor(v);
};

/** Hunch growth cluster anchor (local to torso, or scaleRoot for crawler), mirrored by flawSide. */
const GROWTH_ANCHOR: Record<EnemyKind, [number, number, number]> = {
  shambler: [0.11, 0.63, -0.11],
  crawler: [0.08, 0.64, -0.2],
  spitter: [0.13, 0.63, -0.16],
  bloater: [0.16, 0.66, -0.28],
  screamer: [0.11, 0.64, -0.09],
  brute: [0.24, 0.72, -0.31],
};
export class EnemyManager {
  private readonly scene: THREE.Scene;
  private readonly effects: Effects;
  private readonly audio: AudioEngine;
  private readonly host: EnemyHost;
  private readonly glowTex: THREE.Texture;

  readonly enemies: Enemy[] = [];
  private nextId = 1;
  private playerPos = new THREE.Vector3(WORLD.SPAWN_X, 0, WORLD.SPAWN_Z);
  private playerVel = new THREE.Vector3();
  private elapsed = 0;
  private flowTimer = 0;
  private readonly flowTmp = { x: 0, z: 0 };

  // shared assets
  private readonly kinds: Record<EnemyKind, KindMats>;
  private readonly dark: THREE.ShaderMaterial;
  private readonly pants: THREE.ShaderMaterial;
  private readonly bone: THREE.ShaderMaterial;
  private readonly eye: THREE.ShaderMaterial;
  private readonly face: THREE.ShaderMaterial;
  private readonly gore: THREE.ShaderMaterial;
  private readonly fungus: THREE.ShaderMaterial;
  private readonly slime: THREE.ShaderMaterial;
  private readonly inkMat = createOutlineMaterial(0.0055);
  private readonly yokaiTex: ReturnType<typeof createYokaiTextures>;
  private readonly geo: Record<string, THREE.BufferGeometry>;
  private readonly projGeo: THREE.BufferGeometry;
  private readonly projSpriteProto: THREE.SpriteMaterial;
  private readonly statusMats: Record<StatusId, THREE.SpriteMaterial>;
  private readonly emberColor = new THREE.Color(1.0, 0.4, 0.08);
  private readonly bloodTex: THREE.Texture;
  private readonly bloodGeo: THREE.BufferGeometry;
  private readonly bloodMatProto: THREE.MeshBasicMaterial;
  private readonly horrorEye: THREE.MeshBasicMaterial;
  private readonly horrorRed: THREE.MeshBasicMaterial;
  private readonly horrorInk: THREE.MeshBasicMaterial;
  private readonly horrorTongue: THREE.MeshBasicMaterial;
  private readonly celBatchMat: THREE.ShaderMaterial;
  private readonly yokaiAtlas: THREE.CanvasTexture;
  private readonly bake = new Map<THREE.Material, CelBake>();

  // quality flags (setQuality); defaults match desktop quality so spawns before the first call are unchanged
  private enemyShadows = true;
  private outlines = true;
  private corpseCap = 9;
  /** Gate so AoE hits produce one readable hit-stop / camera nudge per beat. */
  private hitStopGate = 0;
  private readonly hitFlashTmp = new THREE.Color();

  // Per-kind instancing: every live enemy writes its rigid-part matrices into shared batches.
  private readonly enemyBatches = new Map<EnemyKind, Map<string, EnemyBatch>>();
  private readonly batchFreeSlots: Record<EnemyKind, number[]> = {
    shambler: Array.from({ length: MAX_ENEMIES }, (_, i) => MAX_ENEMIES - 1 - i),
    crawler: Array.from({ length: MAX_ENEMIES }, (_, i) => MAX_ENEMIES - 1 - i),
    spitter: Array.from({ length: MAX_ENEMIES }, (_, i) => MAX_ENEMIES - 1 - i),
    bloater: Array.from({ length: MAX_ENEMIES }, (_, i) => MAX_ENEMIES - 1 - i),
    screamer: Array.from({ length: MAX_ENEMIES }, (_, i) => MAX_ENEMIES - 1 - i),
    brute: Array.from({ length: MAX_ENEMIES }, (_, i) => MAX_ENEMIES - 1 - i),
  };
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);

  // projectile
  private readonly proj: Projectile[] = [];
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpC = new THREE.Vector3();
  private readonly fanOrigin = new THREE.Vector3();
  private readonly fanDir = new THREE.Vector3();
  // Flat woodblock pigments (linear RGB): gold, vermilion and ink instead of HDR glow.
  private readonly flashWarm = new THREE.Color(0.58, 0.31, 0.05);
  private readonly flashBlood = new THREE.Color(0.58, 0.05, 0.022);
  private readonly flashBlaze = new THREE.Color(0.66, 0.34, 0.07);
  private readonly goreBoltColor = new THREE.Color(0.58, 0.05, 0.022);
  private readonly bloodColor = new THREE.Color(0.32, 0.035, 0.02);
  private readonly sporeColor = new THREE.Color(0.05, 0.24, 0.2);
  private readonly sporeZones: Array<{ x: number; z: number; r: number; life: number; tick: number; puffT: number; color: THREE.Color }> = [];
  private readonly pendingBursts: Array<{ x: number; z: number; t: number }> = [];

  constructor(scene: THREE.Scene, effects: Effects, audio: AudioEngine, glowTex: THREE.Texture, host: EnemyHost) {
    this.scene = scene;
    this.effects = effects;
    this.audio = audio;
    this.glowTex = glowTex;
    this.host = host;

    // Woodblock yokai bodies: two-tone pigment fill with pattern maps (fibres, weave, scales, fur,
    // feathers, tattoos, chitin) and stronger indigo shade so the forms read in close-up.
    this.yokaiTex = createYokaiTextures();
    const T = this.yokaiTex;
    const cel = (
      color: number,
      map: THREE.Texture | null = null,
      shadowDarken = 0.8,
      opts: { emissive?: number; emissiveStrength?: number; rimStrength?: number } = {},
    ) =>
      createCelMaterial({
        baseColor: color,
        map,
        rimStrength: opts.rimStrength ?? 0.12,
        shadowDarken,
        shadowMix: 0.46,
        emissive: opts.emissive,
        emissiveStrength: opts.emissiveStrength,
      });
    this.kinds = {
      shambler: {
        skin: cel(0xe4d3a8, T.washi), // chochin-obake washi paper
        cloth: cel(0xb23a28, T.cloth), // vermilion torn lantern wrapper
        accent: cel(0xe0a23c, null, 0.9, { emissive: 0xffa030, emissiveStrength: 0.55, rimStrength: 0.05 }), // gold ember glow
      },
      crawler: {
        skin: cel(0x7a5636, T.chitin), // tsuchigumo earth-brown carapace
        cloth: cel(0x2a3f5c, T.cloth), // indigo webbing
        accent: cel(0xc8402a, null, 0.9, { emissive: 0xc8402a, emissiveStrength: 0.25, rimStrength: 0.05 }), // vermilion spider markings
      },
      spitter: {
        skin: cel(0xc9d2b4, T.scales), // nure-onna pale wet skin with serpent scales
        cloth: cel(0x1e3a4a, T.cloth), // dark wet hair
        accent: cel(0x2f8f85, T.scales, 0.9, { emissive: 0x2f8f85, emissiveStrength: 0.2, rimStrength: 0.05 }), // teal serpent scales
      },
      bloater: {
        skin: cel(0x8a5a36, T.fur), // bake-danuki warm fur
        cloth: cel(0x33404f, T.cloth), // sumi-indigo rags
        accent: cel(0xc8963e, null, 0.9, { emissive: 0xc8963e, emissiveStrength: 0.22, rimStrength: 0.05 }), // gold tanuki charms
      },
      screamer: {
        skin: cel(0x2b3140, T.feathers), // karasu-tengu dark feathers
        cloth: cel(0x7a2a20, T.cloth), // dark vermilion robe
        accent: cel(0xc8963e, null, 0.9, { emissive: 0xc8963e, emissiveStrength: 0.3, rimStrength: 0.05 }), // gold beak and talons
      },
      brute: {
        skin: cel(0xa63224, T.oni), // shuten-oni crimson skin with painted tattoos
        cloth: cel(0x2a2420, T.cloth), // sumi cloth
        accent: cel(0xc8963e, null, 0.9, { emissive: 0xc8963e, emissiveStrength: 0.3, rimStrength: 0.05 }), // gold oni ornaments
      },
    };
    this.dark = createWashMaterial({ baseColor: 0x1a1714 });
    this.pants = cel(0x2c4666, T.cloth);
    this.bone = cel(0xf1e6cc);
    this.eye = cel(0xc8963e, null, 0.95, { emissive: 0xffb347, emissiveStrength: 2.4, rimStrength: 0.05 });
    this.face = cel(0xe8d9bc, T.washi);
    this.gore = cel(0xc8402a, null, 0.92);
    this.fungus = cel(0xc8963e);
    this.slime = cel(0x2b5f5a, null, 0.9, { emissive: 0x1a4f48, emissiveStrength: 0.18, rimStrength: 0.05 });
    // Shared HDR eye/vein/tongue/ink materials for the horror pass (never per-enemy).
    this.horrorEye = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(3.4, 1.65, 0.38) });
    this.horrorRed = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(3.2, 0.28, 0.18) });
    this.horrorInk = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.025, 0.018, 0.014) });
    this.horrorTongue = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(1.8, 0.22, 0.28) });

    // One atlas + one vertex-attribute cel material replaces every yokai material at draw time,
    // so a merged boundary group costs one lit batch instead of one per paint.
    const atlas = buildYokaiAtlas(this.yokaiTex);
    this.yokaiAtlas = atlas.atlas;
    this.celBatchMat = createCelBatchMaterial(atlas.atlas);
    const addCelBake = (mat: THREE.ShaderMaterial): void => {
      const u = mat.uniforms;
      const mapTex = u.uMap?.value as THREE.Texture | undefined;
      this.bake.set(mat, {
        base: [u.uBaseColor.value.r, u.uBaseColor.value.g, u.uBaseColor.value.b],
        emissive: [u.uEmissive.value.r, u.uEmissive.value.g, u.uEmissive.value.b],
        cel: [u.uShadowMix.value, u.uShadowDarken.value, u.uRimStrength.value],
        cell: (mapTex && atlas.cells.get(mapTex)) ?? ATLAS_WHITE_CELL,
      });
    };
    const addBasicBake = (mat: THREE.MeshBasicMaterial): void => {
      // Unlit HDR horror accents: black base, full colour as emissive, no shading or rim.
      this.bake.set(mat, {
        base: [0, 0, 0],
        emissive: [mat.color.r, mat.color.g, mat.color.b],
        cel: [0, 0, 0],
        cell: ATLAS_WHITE_CELL,
      });
    };
    for (const k of Object.values(this.kinds)) {
      addCelBake(k.skin);
      addCelBake(k.cloth);
      addCelBake(k.accent);
    }
    addCelBake(this.dark);
    addCelBake(this.pants);
    addCelBake(this.bone);
    addCelBake(this.eye);
    addCelBake(this.face);
    addCelBake(this.gore);
    addCelBake(this.fungus);
    addCelBake(this.slime);
    addBasicBake(this.horrorEye);
    addBasicBake(this.horrorRed);
    addBasicBake(this.horrorInk);
    addBasicBake(this.horrorTongue);

    this.bloodTex = createBloodTexture();
    this.bloodGeo = new THREE.PlaneGeometry(1, 1);
    this.bloodGeo.rotateX(-Math.PI / 2);
    this.bloodMatProto = new THREE.MeshBasicMaterial({
      map: this.bloodTex,
      color: new THREE.Color(0xffffff),
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });

    const sph = (r: number, w = 12, h = 9) => new THREE.SphereGeometry(r, w, h);
    const cap = (r: number, len: number, w = 8) => new THREE.CapsuleGeometry(r, len, 3, w);
    const coneG = (r: number, h: number, seg = 6) => new THREE.ConeGeometry(r, h, seg);
    this.geo = {
      // organic shared base shapes (mostly scaled per mesh)
      ball: sph(1, 12, 8),
      upperArm: cap(0.07, 0.26, 8),
      foreArm: cap(0.056, 0.25, 8),
      finger: cap(0.021, 0.08, 6),
      claw: coneG(0.026, 0.1, 6),
      thigh: cap(0.1, 0.27, 8),
      shin: cap(0.072, 0.28, 8),
      tooth: coneG(0.022, 0.065, 5),
      ribBone: cap(0.019, 0.13, 5),
      spike: coneG(0.075, 0.34, 6),
      rag: new THREE.BoxGeometry(0.12, 0.3, 0.028),
      capDome: new THREE.SphereGeometry(1, 12, 8, 0, TAU, 0, Math.PI * 0.55),
      gill: coneG(0.05, 0.22, 5),
      drip: cap(0.018, 0.16, 6),
      knob: sph(0.04, 8, 6),
      legSeg: cap(0.028, 0.34, 6),
      cyl: new THREE.CylinderGeometry(1, 1, 1, 10),
      coil: new THREE.TorusGeometry(1, 0.2, 6, 14),
    };

    // projectile pool
    this.projGeo = new THREE.IcosahedronGeometry(1, 1);
    this.projSpriteProto = new THREE.SpriteMaterial({ map: glowTex, transparent: true, depthWrite: false });
    const statusMat = (color: number): THREE.SpriteMaterial =>
      new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color(color), transparent: true, opacity: 0.82, depthWrite: false });
    this.statusMats = {
      frozen: statusMat(0xaad8ff),
      burning: statusMat(0xff8c3a),
      mud: statusMat(0x8a5a36),
      wet: statusMat(0x5cc8ff),
      staggered: statusMat(0xd9a441),
      airborne: statusMat(0xb8f5c8),
    };
    for (let i = 0; i < MAX_PROJECTILES; i++) {
      const mat = new THREE.MeshBasicMaterial({});
      const mesh = new THREE.Mesh(this.projGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      const spriteMat = this.projSpriteProto.clone();
      const sprite = new THREE.Sprite(spriteMat);
      sprite.visible = false;
      this.scene.add(mesh);
      this.scene.add(sprite);
      this.proj.push({
        active: false,
        mesh,
        mat,
        sprite,
        spriteMat,
        vel: new THREE.Vector3(),
        life: 0,
        damage: 0,
        size: 0.12,
        fxColor: new THREE.Color(0.58, 0.31, 0.05),
      });
    }
  }

  get activeCount(): number {
    let n = 0;
    for (const e of this.enemies) if (e.state !== 'dying') n++;
    return n;
  }

  get brute(): Enemy | null {
    for (const e of this.enemies) if (e.kind === 'brute' && e.state !== 'dying') return e;
    return null;
  }

  /** Applies quality flags to live enemies and future spawns: outline hulls, enemy shadows and corpse cap. */
  setQuality(q: QualitySettings): void {
    this.enemyShadows = q.enemyShadows;
    this.outlines = q.outlines;
    this.corpseCap = Math.max(0, Math.floor(q.corpseCap));
    this.effects.setVfxTier(q.vfx);
    for (const e of this.enemies) this.applyEnemyQuality(e);
    this.trimCorpses(this.corpseCap);
  }

  private applyEnemyQuality(e: Enemy): void {
    e.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      // Batched proxies stay hidden; their shared InstancedMesh carries the quality flags.
      if (m.userData.batchedProxy) return;
      if (m.userData.outline || m.userData.inkOutline) {
        m.visible = this.outlines;
      } else {
        m.castShadow = m.userData.baseCastShadow === true && this.enemyShadows;
      }
    });
    if (e.batchRefs) {
      for (const ref of e.batchRefs) {
        const bm = ref.batch.mesh;
        if (ref.batch.outline) {
          bm.visible = this.outlines;
        } else {
          bm.visible = true;
          bm.castShadow = ref.batch.baseCast && this.enemyShadows;
        }
      }
    }
  }

  /**
   * Registers an enemy's merged rigid parts in the per-kind InstancedMesh batches. The original
   * meshes stay in the group as hidden transform proxies so all existing animation rotates them;
   * each frame syncEnemyBatches() copies their world matrices into the shared instances. Draw
   * calls then scale with enemy kinds, not with the number of enemies.
   */
  private setupEnemyBatch(e: Enemy, kind: EnemyKind): void {
    const slots = this.batchFreeSlots[kind];
    const slot = slots.pop();
    if (slot === undefined) return; // unbaked fallback (cannot happen while live < MAX_ENEMIES)
    e.batchSlot = slot;
    let byKind = this.enemyBatches.get(kind);
    if (!byKind) {
      byKind = new Map();
      this.enemyBatches.set(kind, byKind);
    }
    const refs: EnemyBatchRef[] = [];
    const visit = (parent: THREE.Object3D, path: string): void => {
      let groupIdx = 0;
      let meshIdx = 0;
      for (const child of parent.children) {
        const m = child as THREE.Mesh;
        if (m.isMesh) {
          const order = meshIdx++;
          if (m.userData.batchedProxy) continue;
          const mat = m.material as THREE.Material | undefined;
          if (!mat || Array.isArray(mat)) continue;
          const outline = m.userData.outline === true || m.userData.inkOutline === true;
          // Merged meshes carry a stable key from their source boundary group; unmerged direct
          // children use their group path, mesh order and material. Both stay identical across
          // spawns of a kind.
          const batchKey = m.userData.batchKey as string | undefined;
          const key = batchKey ? `K:${batchKey}` : `${path}|m${order}|${mat.uuid}|${outline ? 'o' : 'l'}`;
          let batch = byKind!.get(key);
          if (!batch) {
            const geometry = m.geometry.clone();
            const mesh = new THREE.InstancedMesh(geometry, mat, MAX_ENEMIES);
            mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
            for (let s = 0; s < MAX_ENEMIES; s++) mesh.setMatrixAt(s, this.zeroMatrix);
            mesh.instanceMatrix.needsUpdate = true;
            mesh.frustumCulled = false;
            mesh.castShadow = !outline && m.castShadow === true;
            mesh.receiveShadow = m.receiveShadow;
            // Additive hit-pop tint per instance (zero = untouched cel shading).
            mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_ENEMIES * 3), 3);
            batch = { mesh, geometry, outline, baseCast: m.castShadow === true };
            byKind!.set(key, batch);
            this.scene.add(mesh);
          }
          // Reuse the template geometry so the proxy transform and instanced draw stay in sync.
          m.geometry = batch.geometry;
          m.visible = false;
          m.castShadow = false;
          m.receiveShadow = false;
          m.userData.batchedProxy = true;
          refs.push({ proxy: m, batch });
        } else if (!(child as THREE.Sprite).isSprite && !(child as THREE.Points).isPoints) {
          visit(child, `${path}/${groupIdx}`);
          groupIdx++;
        }
      }
    };
    visit(e.group, '');
    e.batchRefs = refs;
  }

  /** Copies every live enemy's rigid-part world matrices into its shared batch instances. */
  private syncEnemyBatches(): void {
    // Slots are handed out low-first, so count = highest live slot + 1 avoids drawing empty copies.
    const topSlot = new Map<THREE.InstancedMesh, number>();
    for (const byKind of this.enemyBatches.values()) {
      for (const batch of byKind.values()) {
        if (batch.mesh.count !== 0) batch.mesh.count = 0;
      }
    }
    for (const e of this.enemies) {
      if (e.batchSlot === undefined || !e.batchRefs || e.batchRefs.length === 0) continue;
      e.group.updateMatrixWorld(true);
      const slot = e.batchSlot;
      const flash = e.hitFlash;
      this.hitFlashTmp.setRGB(e.hitTintR * flash, e.hitTintG * flash, e.hitTintB * flash);
      for (const ref of e.batchRefs) {
        const m = ref.batch.mesh;
        m.setMatrixAt(slot, ref.proxy.matrixWorld);
        if (!ref.batch.outline && m.instanceColor) m.setColorAt(slot, this.hitFlashTmp);
        const prev = topSlot.get(m);
        if (prev === undefined || slot > prev) topSlot.set(m, slot);
      }
    }
    for (const [m, top] of topSlot) {
      m.count = top + 1;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }

  /** Drops the oldest lingering corpses until at most `keep` remain. */
  private trimCorpses(keep: number): void {
    const dying = this.enemies.filter((o) => o.state === 'dying').sort((a, b) => b.dyingT - a.dyingT);
    while (dying.length > keep) this.removeEnemy(dying.shift()!);
  }

  private removeEnemy(e: Enemy): void {
    // Release the batch slot and collapse its instances so removed enemies draw nothing.
    if (e.batchSlot !== undefined && e.batchRefs) {
      for (const ref of e.batchRefs) {
        ref.batch.mesh.setMatrixAt(e.batchSlot, this.zeroMatrix);
        ref.batch.mesh.instanceMatrix.needsUpdate = true;
      }
      this.batchFreeSlots[e.kind].push(e.batchSlot);
      e.batchSlot = undefined;
      e.batchRefs = undefined;
    }
    this.scene.remove(e.group);
    const merged = e.group.userData.mergedGeos as THREE.BufferGeometry[] | undefined;
    if (merged) {
      for (const g of merged) g.dispose();
      e.group.userData.mergedGeos = undefined;
    }
    if (e.bloodMesh) {
      this.scene.remove(e.bloodMesh);
      (e.bloodMesh.material as THREE.Material).dispose();
      e.bloodMesh = undefined;
    }
    e.chargeMat.dispose();
    const idx = this.enemies.indexOf(e);
    if (idx >= 0) this.enemies.splice(idx, 1);
  }

  clear(): void {
    for (const e of [...this.enemies]) this.removeEnemy(e);
    this.enemies.length = 0;
    this.sporeZones.length = 0;
    this.pendingBursts.length = 0;
    for (const p of this.proj) {
      p.active = false;
      p.mesh.visible = false;
      p.sprite.visible = false;
    }
  }

  /** Releases manager-lifetime shared materials/geometries (per-enemy assets are freed by clear()). */
  dispose(): void {
    this.clear();
    for (const byKind of this.enemyBatches.values()) {
      for (const b of byKind.values()) {
        this.scene.remove(b.mesh);
        b.mesh.dispose();
        b.geometry.dispose();
      }
    }
    this.enemyBatches.clear();
    for (const k of Object.values(this.kinds)) {
      k.skin.dispose();
      k.cloth.dispose();
      k.accent.dispose();
    }
    this.dark.dispose();
    this.pants.dispose();
    this.bone.dispose();
    this.eye.dispose();
    this.face.dispose();
    this.gore.dispose();
    this.fungus.dispose();
    this.slime.dispose();
    this.horrorEye.dispose();
    this.horrorRed.dispose();
    this.horrorInk.dispose();
    this.horrorTongue.dispose();
    this.celBatchMat.dispose();
    this.yokaiAtlas.dispose();
    this.inkMat.dispose();
    for (const t of Object.values(this.yokaiTex)) t.dispose();
    for (const g of Object.values(this.geo)) g.dispose();
    for (const p of this.proj) {
      p.mat.dispose();
      p.spriteMat.dispose();
    }
    this.projGeo.dispose();
    this.projSpriteProto.dispose();
    for (const m of Object.values(this.statusMats)) m.dispose();
    this.bloodTex.dispose();
    this.bloodGeo.dispose();
    this.bloodMatProto.dispose();
  }

  // ------------------------------------------------------------------ spawning

  private pickSpawnPoint(kind: EnemyKind): THREE.Vector3 {
    const minR = kind === 'brute' ? 9.5 : 11.5;
    const maxR = kind === 'brute' ? 15 : 24;
    const p = spawnPointAround(this.playerPos.x, this.playerPos.z, minR, maxR, kind === 'brute' ? 1.15 : 0.85);
    return new THREE.Vector3(p.x, walkHeight(p.x, p.z), p.z);
  }

  spawn(kind: EnemyKind, hp: number, speedMul: number, dmgMul: number, at?: THREE.Vector3): Enemy | null {
    let live = 0;
    for (const e of this.enemies) if (e.state !== 'dying') live++;
    if (live >= MAX_ENEMIES) return null;
    const pos = at ? new THREE.Vector3(at.x, 0, at.z) : this.pickSpawnPoint(kind);
    if (at) pos.y = walkHeight(pos.x, pos.z);

    // Spawn/death effects read as yokai pigment (lantern gold, ink, vermilion, teal), never neon glow.
    const fxRgb: Record<EnemyKind, [number, number, number]> = {
      shambler: [0.58, 0.31, 0.05],
      crawler: [0.45, 0.12, 0.06],
      spitter: [0.05, 0.3, 0.27],
      bloater: [0.42, 0.24, 0.06],
      screamer: [0.1, 0.14, 0.32],
      brute: [0.58, 0.05, 0.022],
    };
    const fxColor = new THREE.Color(fxRgb[kind][0], fxRgb[kind][1], fxRgb[kind][2]);

    const group = new THREE.Group();
    group.position.copy(pos);
    this.scene.add(group);

    // Attack wind-up ember: faint dark red, never a green halo glued to the body.
    const chargeMat = new THREE.SpriteMaterial({
      map: this.glowTex,
      color: new THREE.Color(0xc8402a),
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const chargeSprite = new THREE.Sprite(chargeMat);
    chargeSprite.visible = false;
    group.add(chargeSprite);

    const statusSprite = new THREE.Sprite(this.statusMats.frozen);
    statusSprite.visible = false;
    group.add(statusSprite);

    // Seeded per-spawn variation: one signature flaw, tilt and side (no Math.random in builders).
    const phase = rand(0, TAU);
    const flawSeed = phase * 7.13;
    let flawKind = Math.floor(hash01(flawSeed) * 5);
    if (kind === 'crawler' && flawKind === 0) flawKind = 4; // dead arm would break the scuttle rig
    const flawSide = hash01(flawSeed + 1.37) < 0.5 ? -1 : 1;
    const tiltSign = hash01(flawSeed + 2.71) < 0.5 ? -1 : 1;
    const flawTilt =
      tiltSign *
      (flawKind === 2 ? 0.16 + hash01(flawSeed + 4.19) * 0.08 : 0.05 + hash01(flawSeed + 4.19) * 0.03);

    const e: Enemy = {
      id: this.nextId++,
      kind,
      group,
      scaleRoot: group,
      modelScale: 1,
      pos,
      vel: new THREE.Vector3(),
      yaw: Math.atan2(this.playerPos.x - pos.x, this.playerPos.z - pos.z),
      hp,
      maxHp: hp,
      state: 'spawning',
      stateT: 0,
      dyingT: 0,
      hitBaseY: 0,
      bodyY: 0,
      bodyR: 0.6,
      critY: 0,
      critR: 0.3,
      critFwd: 0,
      radius: 0.6,
      parts: { muzzles: [] },
      chargeSprite,
      chargeMat,
      fxColor,
      flash: 0,
      hitFlash: 0,
      hitFlashDecay: 9,
      hitTintR: 1.5,
      hitTintG: 1.5,
      hitTintB: 1.5,
      hitSquash: 0,
      hitSquashTime: 0,
      hitSquashT: 0,
      hitHop: 0,
      hitHopV: 0,
      hitTumble: 0,
      hitTumbleTime: 0,
      hitTumbleT: 0,
      hitRollX: 0,
      hitRollZ: 0,
      hitTickT: 0,
      telegraph: 0,
      attackCd: rand(0.4, 1.0),
      shootCd: kind === 'screamer' ? rand(4.5, 6.5) : rand(1.2, 2.2),
      chargeT: 0,
      slamCd: 2.5,
      slamT: 0,
      lungeT: 0,
      armKick: 0,
      strafeDir: Math.random() < 0.5 ? -1 : 1,
      strafeT: rand(1.4, 3.0),
      gait: rand(0, TAU),
      lastStep: 0,
      phase,
      flawKind,
      flawSide,
      flawTilt,
      speedMul,
      dmgMul,
      enraged: false,
      stunnedTimer: 0,
      statuses: createStatuses(),
      statusSprite,
      burnFxT: 0,
      moanT: rand(1.8, 6.5),
      phase2: false,
      dashCd: 0,
      dashWindT: 0,
      dashT: 0,
      dashDirX: 0,
      dashDirZ: 0,
      lastNoiseX: pos.x,
      lastNoiseZ: pos.z,
      noiseT: 0,
      echoT: rand(2.5, 4.5),
      wanderX: pos.x,
      wanderZ: pos.z,
      wanderT: 0,
      gaitRate: 0,
      moveBlend: 0,
      stareT: 0,
      sawPlayer: false,
      grabT: 0,
      fallDir: 1,
      nextBleedT: 0,
    };
    group.rotation.y = e.yaw;

    if (kind === 'crawler') this.buildCrawler(e);
    else
      this.buildZombie(
        e,
        kind === 'brute' ? 1.9 : kind === 'bloater' ? 1.5 : kind === 'screamer' ? 1.12 : kind === 'spitter' ? 1.05 : 1.0,
        kind,
      );
    this.applyHorrorDetails(e);
    this.applyVariation(e);
    this.mergeEnemyMeshes(e);
    this.setupEnemyBatch(e, kind);
    this.applyEnemyQuality(e);

    this.enemies.push(e);
    this.syncEnemyBatches();

    // portal effect
    const portalPos = this.tmpA.set(pos.x, walkHeight(pos.x, pos.z), pos.z);
    this.effects.portal(portalPos, fxColor, kind === 'brute');
    this.audio.spawnPortal();
    return e;
  }

  /** Phase 3: per-spawn seeded scale jitter + flaw visuals (pose flaws read flawKind/flawSide/flawTilt). */
  private applyVariation(e: Enemy): void {
    const seed = e.phase * 7.13;
    const jitter = 0.92 + hash01(seed + 5.23) * 0.16;
    // Scale via scaleRoot only: e.group stays unit scale for yaw/position.
    e.scaleRoot.scale.multiplyScalar(jitter);
    e.modelScale *= jitter;
    e.bodyY *= jitter;
    e.bodyR *= jitter;
    e.critY *= jitter;
    e.critR *= jitter;
    e.critFwd *= jitter;
    e.radius *= jitter;
    if (e.kind === 'crawler') {
      // Crawler ember sprite is parented to the unscaled group: scale it with the body.
      e.chargeSprite.position.multiplyScalar(jitter);
      e.chargeSprite.scale.multiplyScalar(jitter);
    }

    const side = e.flawSide;
    if (e.flawKind === 1) {
      // Walkers scale handScale inside buildArm; crawler scales its hand group here.
      if (e.kind === 'crawler') {
        const arm = side < 0 ? e.parts.armL : e.parts.armR;
        const hand = arm?.userData.hand as THREE.Object3D | undefined;
        if (hand) hand.scale.multiplyScalar(1.4);
      }
    } else if (e.flawKind === 3) {
      // Hunch growth cluster (3 meshes) on the flawed shoulder / upper back.
      const parent = e.parts.torso ?? e.scaleRoot;
      const [ax, ay, az] = GROWTH_ANCHOR[e.kind];
      const x = ax * side;
      const sc = 0.9 + hash01(seed + 8.1) * 0.25;
      const K = this.kinds[e.kind];
      this.mesh(parent, this.geo.spike!, this.bone, x, ay, az, -0.55, 0, side * 0.65, false).scale.set(0.7 * sc, 1.35 * sc, 0.5 * sc);
      this.mesh(parent, this.geo.ball!, this.fungus, x - side * 0.04, ay + 0.03, az - 0.03, 0, 0, 0, false).scale.set(0.085 * sc, 0.09 * sc, 0.075 * sc);
      this.mesh(parent, this.geo.knob!, K.accent, x + side * 0.06, ay - 0.02, az - 0.02, 0, 0, 0, false).scale.set(1.35 * sc, 1.2 * sc, 1.2 * sc);
    }
    e.group.updateMatrixWorld(true);
  }

  /**
   * Collapses lit meshes inside each animated/kept parent group into one mesh per material (+
   * shadow flags), baking transforms into merged geometry. Animated/anchored groups (head, jaw,
   * torso, arms, legs, hand/fore anchors, muzzles, scaleRoot) are boundaries: static sub-groups
   * (fingers, walker hands, crawler fore) are flattened into their nearest boundary, never across
   * animated groups. Outline hulls are merged separately and tagged `userData.outline` for quality
   * toggling. Merged geometries are per-spawn (seeded faces/growths vary) and disposed in removeEnemy().
   */
  private mergeEnemyMeshes(e: Enemy): void {
    const created: THREE.BufferGeometry[] = [];
    const boundary = new Set<THREE.Object3D>([e.group, e.scaleRoot]);
    const mark = (o: THREE.Object3D | null | undefined): void => {
      if (o) boundary.add(o);
    };
    mark(e.parts.core);
    mark(e.parts.torso);
    mark(e.parts.head);
    mark(e.parts.jaw);
    mark(e.parts.armL);
    mark(e.parts.armR);
    mark(e.parts.legL);
    mark(e.parts.legR);
    mark(e.parts.kneeL);
    mark(e.parts.kneeR);
    for (const mz of e.parts.muzzles) boundary.add(mz);
    e.group.traverse((o) => {
      if (o.userData.mergeBoundary) boundary.add(o);
      const hand = o.userData.hand as THREE.Object3D | undefined;
      if (hand?.isObject3D) boundary.add(hand);
      const fore = o.userData.fore as THREE.Object3D | undefined;
      if (fore?.isObject3D) boundary.add(fore);
    });
    e.group.updateMatrixWorld(true);
    // Stable path of a boundary group from the enemy root, ignoring mesh siblings (which are
    // appended by merging). Used to give merged parts a deterministic batch slot key.
    const boundaryPath = (b: THREE.Object3D): string => {
      let path = '';
      let cur: THREE.Object3D | null = b;
      while (cur && cur !== e.group) {
        const parent: THREE.Object3D | null = cur.parent;
        if (!parent) break;
        let idx = 0;
        for (const c of parent.children) {
          if (c === cur) break;
          if (!(c as THREE.Mesh).isMesh && !(c as THREE.Sprite).isSprite && !(c as THREE.Points).isPoints) idx++;
        }
        path = `/${idx}${path}`;
        cur = parent;
      }
      return path || 'root';
    };
    for (const b of [...boundary]) {
      if (b === e.group || (b as THREE.Sprite).isSprite || (b as THREE.Mesh).isMesh) continue;
      this.mergeRegion(b, boundary, created, boundaryPath(b));
    }
    if (created.length > 0) e.group.userData.mergedGeos = created;
    // Tag outline hulls and remember each lit mesh's authored castShadow so setQuality can restore it.
    e.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      if (m.userData.inkOutline || m.userData.outline) m.userData.outline = true;
      else m.userData.baseCastShadow = m.castShadow;
    });
    e.group.updateMatrixWorld(true);
  }

  /** Bakes one part's paint, emissive, cel params and atlas UVs into vertex attributes. */
  private bakeCelGeometry(g: THREE.BufferGeometry, info: CelBake): void {
    const n = g.attributes.position?.count ?? 0;
    const aColor = new Float32Array(n * 3);
    const aEmissive = new Float32Array(n * 3);
    const aCel = new Float32Array(n * 3);
    const [br, bg, bb] = info.base;
    const [er, eg, eb] = info.emissive;
    const [sm, sd, rs] = info.cel;
    const cell = info.cell;
    const uOff = ((cell % ATLAS_COLS) * ATLAS_STEP + ATLAS_PAD) / ATLAS_W;
    const vOff = (Math.floor(cell / ATLAS_COLS) * ATLAS_STEP + ATLAS_PAD) / ATLAS_H;
    const uScale = ATLAS_CELL / ATLAS_W;
    const vScale = ATLAS_CELL / ATLAS_H;
    let uv = g.attributes.uv as THREE.BufferAttribute | undefined;
    if (!uv) {
      uv = new THREE.BufferAttribute(new Float32Array(n * 2), 2);
      g.setAttribute('uv', uv);
    }
    for (let i = 0; i < n; i++) {
      const i3 = i * 3;
      aColor[i3] = br;
      aColor[i3 + 1] = bg;
      aColor[i3 + 2] = bb;
      aEmissive[i3] = er;
      aEmissive[i3 + 1] = eg;
      aEmissive[i3 + 2] = eb;
      aCel[i3] = sm;
      aCel[i3 + 1] = sd;
      aCel[i3 + 2] = rs;
      const u = clamp(uv.getX(i), 0, 1);
      const v = clamp(uv.getY(i), 0, 1);
      uv.setXY(i, uOff + u * uScale, vOff + v * vScale);
    }
    g.setAttribute('aColor', new THREE.BufferAttribute(aColor, 3));
    g.setAttribute('aEmissive', new THREE.BufferAttribute(aEmissive, 3));
    g.setAttribute('aCel', new THREE.BufferAttribute(aCel, 3));
    uv.needsUpdate = true;
  }

  private mergeRegion(root: THREE.Object3D, boundary: Set<THREE.Object3D>, created: THREE.BufferGeometry[], batchPrefix: string): void {
    interface OutlineItem {
      outline: THREE.Mesh;
      matrix: THREE.Matrix4;
      material: THREE.Material;
    }
    interface Entry {
      mesh: THREE.Mesh;
      material: THREE.Material;
      castShadow: boolean;
      receiveShadow: boolean;
      renderOrder: number;
      frustumCulled: boolean;
      matrix: THREE.Matrix4;
      outlines: OutlineItem[];
    }
    interface Bucket<T> {
      material: THREE.Material;
      list: T[];
    }
    const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const entries: Entry[] = [];
    const walk = (parent: THREE.Object3D): void => {
      for (const child of parent.children) {
        if (child === root || boundary.has(child)) continue;
        const m = child as THREE.Mesh;
        if (m.isMesh) {
          if (m.userData.inkOutline || m.userData.outline) continue;
          if (m.visible === false || (m as THREE.SkinnedMesh).isSkinnedMesh || m.morphTargetInfluences) continue;
          const geo = m.geometry;
          if (!geo || Array.isArray(m.material) || !m.material || Object.keys(geo.morphAttributes).length > 0 || !geo.index) continue;
          // Only merge when children are purely outline hulls; never drop an animated/toggled child mesh.
          const outlines: OutlineItem[] = [];
          let blocked = false;
          for (const c of m.children) {
            const cm = c as THREE.Mesh;
            if (cm.isMesh && (cm.userData.inkOutline || cm.userData.outline) && !Array.isArray(cm.material) && cm.material && cm.geometry.index) {
              outlines.push({
                outline: cm,
                matrix: new THREE.Matrix4().multiplyMatrices(inv, cm.matrixWorld),
                material: cm.material,
              });
            } else {
              blocked = true;
              break;
            }
          }
          if (blocked) continue;
          entries.push({
            mesh: m,
            material: m.material,
            castShadow: m.castShadow,
            receiveShadow: m.receiveShadow,
            renderOrder: m.renderOrder,
            frustumCulled: m.frustumCulled,
            matrix: new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld),
            outlines,
          });
          continue; // children of a mesh are only outline hulls
        }
        if ((child as THREE.Sprite).isSprite || (child as THREE.Points).isPoints) continue;
        walk(child);
      }
    };
    walk(root);
    if (entries.length === 0) return;

    let mergedAny = false;
    let litSeq = 0;
    let outlineSeq = 0;
    const consumed = new Set<Entry>();

    // Painted yokai parts all bake into one vertex-coloured cel material, so the whole boundary
    // group collapses to a single lit draw (one batch per animated group per kind).
    const unified: Entry[] = [];
    const remaining: Entry[] = [];
    for (const en of entries) {
      if (this.bake.has(en.material)) unified.push(en);
      else remaining.push(en);
    }
    if (unified.length > 0) {
      // Keep authored shadow casters separate from non-casters: merging them would make every
      // detail part cast and inflate the shadow pass. Most groups yield 1-2 draws.
      const castGroups: Entry[][] = [[], []];
      for (const en of unified) castGroups[en.castShadow ? 1 : 0]!.push(en);
      for (let c = 0; c < 2; c++) {
        const list = castGroups[c]!;
        if (list.length === 0) continue;
        const geos: THREE.BufferGeometry[] = [];
        for (const en of list) {
          const g = en.mesh.geometry.clone();
          g.applyMatrix4(en.matrix);
          this.bakeCelGeometry(g, this.bake.get(en.material)!);
          geos.push(g);
        }
        const mergedGeo = geos.length > 1 ? mergeGeometries(geos, false) : geos[0]!;
        if (mergedGeo) {
          if (geos.length > 1) for (const g of geos) g.dispose();
          const merged = new THREE.Mesh(mergedGeo, this.celBatchMat);
          merged.castShadow = c === 1;
          merged.receiveShadow = list.some((en) => en.receiveShadow);
          merged.renderOrder = list[0]!.renderOrder;
          merged.frustumCulled = list[0]!.frustumCulled;
          merged.userData.batchKey = `${batchPrefix}|u${c}`;
          root.add(merged);
          created.push(mergedGeo);
          for (const en of list) consumed.add(en);
        } else {
          // Fallback (attribute mismatch): keep each baked mesh as its own batch.
          for (let i = 0; i < list.length; i++) {
            const en = list[i]!;
            const g = geos[i]!;
            const m = new THREE.Mesh(g, this.celBatchMat);
            m.castShadow = c === 1;
            m.receiveShadow = en.receiveShadow;
            m.renderOrder = en.renderOrder;
            m.frustumCulled = en.frustumCulled;
            m.userData.batchKey = `${batchPrefix}|u${c}_${i}`;
            root.add(m);
            created.push(g);
            consumed.add(en);
          }
        }
        mergedAny = true;
      }
    }

    const litBuckets = new Map<string, Bucket<Entry>>();
    for (const en of remaining) {
      const key = `${en.material.uuid}|${en.castShadow ? 1 : 0}|${en.receiveShadow ? 1 : 0}|${en.renderOrder}|${en.frustumCulled ? 1 : 0}`;
      const b = litBuckets.get(key);
      if (b) b.list.push(en);
      else litBuckets.set(key, { material: en.material, list: [en] });
    }

    for (const b of litBuckets.values()) {
      if (b.list.length < 2) continue;
      const geos: THREE.BufferGeometry[] = [];
      for (const en of b.list) {
        const g = en.mesh.geometry.clone();
        g.applyMatrix4(en.matrix);
        geos.push(g);
      }
      const mergedGeo = mergeGeometries(geos, false);
      if (!mergedGeo) continue;
      for (const g of geos) g.dispose();
      const first = b.list[0]!;
      const merged = new THREE.Mesh(mergedGeo, first.material);
      merged.castShadow = first.castShadow;
      merged.receiveShadow = first.receiveShadow;
      merged.renderOrder = first.renderOrder;
      merged.frustumCulled = first.frustumCulled;
      merged.userData.batchKey = `${batchPrefix}|${first.material.uuid}|l${litSeq++}`;
      root.add(merged);
      created.push(mergedGeo);
      for (const en of b.list) consumed.add(en);
      mergedAny = true;
    }

    // Outline hulls carry the shared ink material: merge them per material under the same parent.
    const outlineItems: OutlineItem[] = [];
    for (const en of entries) for (const it of en.outlines) outlineItems.push(it);
    if (outlineItems.length > 0 && (mergedAny || outlineItems.length >= 2)) {
      const buckets = new Map<string, Bucket<OutlineItem>>();
      for (const it of outlineItems) {
        const b = buckets.get(it.material.uuid);
        if (b) b.list.push(it);
        else buckets.set(it.material.uuid, { material: it.material, list: [it] });
      }
      for (const b of buckets.values()) {
        const geos: THREE.BufferGeometry[] = [];
        for (const it of b.list) {
          const g = it.outline.geometry.clone();
          g.applyMatrix4(it.matrix);
          geos.push(g);
        }
        const mergedGeo = geos.length > 1 ? mergeGeometries(geos, false) : geos[0]!;
        if (mergedGeo) {
          const merged = new THREE.Mesh(mergedGeo, b.material);
          merged.castShadow = false;
          merged.receiveShadow = false;
          merged.userData.outline = true;
          merged.userData.inkOutline = true;
          merged.userData.batchKey = `${batchPrefix}|${b.material.uuid}|o${outlineSeq++}`;
          root.add(merged);
          created.push(mergedGeo);
          for (const it of b.list) it.outline.removeFromParent();
        } else {
          // Fallback (attribute mismatch): keep each outline hull as its own baked mesh.
          for (let i = 0; i < b.list.length; i++) {
            const it = b.list[i]!;
            const g = geos[i]!;
            const m = new THREE.Mesh(g, b.material);
            m.castShadow = false;
            m.receiveShadow = false;
            m.userData.outline = true;
            m.userData.inkOutline = true;
            m.userData.batchKey = `${batchPrefix}|${b.material.uuid}|o${outlineSeq++}`;
            root.add(m);
            created.push(g);
            it.outline.removeFromParent();
          }
        }
      }
    }

    for (const en of consumed) en.mesh.removeFromParent();

    // Drop emptied static transform groups (boundary/anchored/non-group objects always stay).
    const prune = (parent: THREE.Object3D): void => {
      for (const child of [...parent.children]) {
        if (boundary.has(child)) continue;
        const m = child as THREE.Mesh;
        if (m.isMesh || (child as THREE.Sprite).isSprite || (child as THREE.Points).isPoints) continue;
        if (!(child as THREE.Group).isGroup) continue;
        prune(child);
        if (child.children.length === 0) parent.remove(child);
      }
    };
    prune(root);
  }

  // ------------------------------------------------------------------ model builders

  private mesh(parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, cast = true): THREE.Mesh {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    m.castShadow = cast;
    parent.add(m);
    return m;
  }

  /** Ink-outline only the bulky spherical masses (torso/head/growths), not every tooth, boil and limb. */
  private addMassOutlines(root: THREE.Object3D): void {
    const targets: THREE.Mesh[] = [];
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || m.userData.inkOutline || m.geometry.type !== 'SphereGeometry') return;
      const sphere = m.geometry.boundingSphere ?? (m.geometry.computeBoundingSphere(), m.geometry.boundingSphere);
      const r = (sphere?.radius ?? 0) * Math.max(m.scale.x, m.scale.y, m.scale.z);
      if (r >= 0.15) targets.push(m);
    });
    for (const m of targets) addInkOutline(m, undefined, this.inkMat);
  }

  private buildCrawler(e: Enemy): void {
    const g = e.group;
    const model = new THREE.Group();
    g.add(model);
    e.scaleRoot = model;
    e.modelScale = 1;
    e.hitBaseY = 0;
    e.bodyY = 0.46;
    e.bodyR = 0.56;
    e.critY = 0.42;
    e.critR = 0.27;
    e.critFwd = 0.47;
    e.radius = 0.56;

    const K = this.kinds.crawler;
    const skin = K.skin;
    const cloth = K.cloth;
    const pants = this.pants;
    const dark = this.dark;
    const bone = this.bone;
    const gore = this.gore;
    const boil = K.accent;
    const geo = this.geo;
    const put = (
      parent: THREE.Object3D,
      key: string,
      mat: THREE.Material,
      x: number,
      y: number,
      z: number,
      rx = 0,
      ry = 0,
      rz = 0,
      sx = 1,
      sy = 1,
      sz = 1,
      cast = true,
    ): THREE.Mesh => {
      const m = this.mesh(parent, geo[key]!, mat, x, y, z, rx, ry, rz, cast);
      m.scale.set(sx, sy, sz);
      return m;
    };

    // hunched arched body: high shoulder hump + ribcage over a pinched waist, emaciated hips
    const cBody = put(model, 'ball', skin, 0, 0.5, 0.1, 0.28, 0, 0, 0.192, 0.18, 0.235);
    const cBack = put(model, 'ball', skin, 0, 0.575, -0.055, -0.2, 0, 0, 0.148, 0.15, 0.235);
    const cWaist = put(model, 'ball', skin, 0, 0.49, -0.2, 0, 0, 0, 0.078, 0.105, 0.125);
    const cHaunch = put(model, 'ball', cloth, 0, 0.45, -0.285, -0.08, 0, 0, 0.155, 0.14, 0.155);
    const cShorts = put(model, 'ball', cloth, 0, 0.405, -0.36, 0, 0, 0, 0.142, 0.13, 0.135);
    // neck stub joining the lowered skull to the shoulders
    put(model, 'ball', skin, 0, 0.455, 0.295, 0.45, 0, 0, 0.095, 0.1, 0.12, false);
    // knobby spine ridge running the whole arched back (gore/skin/bone mix so it reads body-horror, not bare bone)
    const spineKnobs: Array<[number, number, number, number, THREE.Material]> = [
      [0.665, 0.085, 1.25, -0.4, bone],
      [0.705, 0.015, 1.6, -0.15, gore],
      [0.718, -0.065, 1.72, 0.15, skin],
      [0.706, -0.145, 1.62, 0.45, bone],
      [0.668, -0.22, 1.48, 0.72, gore],
      [0.595, -0.295, 1.36, 0.7, skin],
      [0.545, -0.365, 1.2, 0.62, bone],
    ];
    for (const [ky, kz, ks, krx, kmat] of spineKnobs) {
      put(model, 'knob', kmat, 0, ky, kz, krx, 0, 0, ks * 1.05, ks * 1.05, ks * 1.55, false);
    }

    // lean haunches and swollen flank muscle under torn skin (flesh, not ribs)
    put(model, 'ball', skin, -0.145, 0.49, 0.08, 0, 0, 0.25, 0.075, 0.115, 0.14, false);
    put(model, 'ball', skin, 0.145, 0.49, 0.08, 0, 0, -0.25, 0.075, 0.115, 0.14, false);
    put(model, 'ball', gore, -0.13, 0.455, 0.06, 0, 0, 0.28, 0.05, 0.085, 0.09, false);
    put(model, 'ball', skin, 0, 0.6, -0.02, -0.15, 0, 0, 0.09, 0.09, 0.2, false);
    put(model, 'ball', gore, 0.02, 0.58, 0.02, 0, 0, 0.1, 0.055, 0.06, 0.11, false);
    // dark ragged shorts + torn strips hanging from the hips
    put(model, 'rag', dark, 0.15, 0.335, -0.31, 0.1, 0.2, -0.28, 0.5, 0.78, 0.85, false);
    put(model, 'rag', cloth, -0.145, 0.33, -0.315, 0.12, -0.25, 0.26, 0.54, 0.84, 0.85, false);
    put(model, 'rag', dark, 0.025, 0.315, -0.475, -0.3, 0.05, 0.04, 0.9, 0.86, 0.9, false);
    put(model, 'rag', pants, -0.075, 0.35, -0.42, -0.24, 0.65, 0.25, 0.46, 0.56, 0.85, false);
    put(model, 'rag', dark, 0.1, 0.34, -0.4, -0.2, -0.45, -0.22, 0.44, 0.62, 0.85, false);
    put(model, 'rag', cloth, -0.135, 0.38, -0.25, 0.02, -0.5, 0.22, 0.38, 0.46, 0.85, false);
    // raw flank wound + two small infection sores (minimal fungal growth)
    put(model, 'ball', gore, -0.175, 0.455, 0.04, 0, 0, 0.3, 0.036, 0.052, 0.068, false);
    put(model, 'ball', boil, 0.105, 0.645, -0.15, 0, 0, 0, 0.02, 0.024, 0.02, false);
    put(model, 'ball', boil, -0.172, 0.465, 0.12, 0, 0, 0, 0.016, 0.02, 0.016, false);

    // lowered skull: tall bare cranium, huge hollow black sockets under a bony brow, gaping toothed maw
    const head = new THREE.Group();
    head.position.set(0, 0.395, 0.345);
    model.add(head);
    e.parts.head = head;
    // permanent seeded head tilt on an inner group (pose code drives head rotation every frame)
    const skull = new THREE.Group();
    skull.rotation.set((faceHash(e.phase, 1) - 0.5) * 0.12, (faceHash(e.phase, 2) - 0.5) * 0.3, (faceHash(e.phase, 3) - 0.5) * 0.24);
    head.add(skull);
    const hT = (k: number) => faceHash(e.phase, 10 + k);
    put(skull, 'ball', skin, 0, 0.075, 0.075, 0.1, 0, 0, 0.135, 0.15, 0.155);
    put(skull, 'ball', skin, 0, 0, 0.145, 0.12, 0, 0, 0.118, 0.115, 0.125);
    put(skull, 'ball', skin, 0, -0.045, 0.205, 0.2, 0, 0, 0.088, 0.042, 0.075);
    // deep sunken black sockets with tiny milky dead pinprick eyes
    put(skull, 'ball', dark, -0.066, 0.04, 0.246, 0, 0, 0.14, 0.064, 0.072, 0.048, false);
    put(skull, 'ball', dark, 0.066, 0.04, 0.246, 0, 0, -0.14, 0.064, 0.072, 0.048, false);
    put(skull, 'ball', this.eye, -0.062, 0.038, 0.286, 0, 0, 0.14, 0.016, 0.013, 0.01, false);
    put(skull, 'ball', this.eye, 0.062, 0.038, 0.286, 0, 0, -0.14, 0.015, 0.012, 0.01, false);
    // fleshy lips framing the maw
    put(skull, 'ball', gore, 0, 0.012, 0.274, 0.08, 0, 0, 0.064, 0.018, 0.028, false);
    // bony brow ridge, cheekbones and nasal hollow (skin-toned so they sculpt the skull)
    put(skull, 'ball', skin, -0.064, 0.1, 0.242, 0.18, 0, -0.34, 0.08, 0.026, 0.044, false);
    put(skull, 'ball', skin, 0.064, 0.1, 0.242, 0.18, 0, 0.34, 0.08, 0.026, 0.044, false);
    put(skull, 'ball', skin, 0, 0.113, 0.246, 0, 0, 0, 0.034, 0.02, 0.032, false);
    put(skull, 'ball', skin, -0.086, -0.002, 0.222, 0.1, 0, 0.34, 0.052, 0.032, 0.042, false);
    put(skull, 'ball', skin, 0.086, -0.002, 0.222, 0.1, 0, -0.34, 0.052, 0.032, 0.042, false);
    // fleshy cheeks and jowl so the head reads as a face instead of a bare skull
    put(skull, 'ball', skin, -0.09, -0.03, 0.17, 0.1, 0, 0.22, 0.052, 0.06, 0.07, false);
    put(skull, 'ball', skin, 0.09, -0.03, 0.17, 0.1, 0, -0.22, 0.052, 0.06, 0.07, false);
    put(skull, 'ball', dark, 0, 0.006, 0.27, 0, 0, 0, 0.024, 0.032, 0.02, false);
    // deep gore-lined maw cavity with a black throat behind the jaw
    put(skull, 'ball', gore, 0, -0.112, 0.238, 0, 0, 0, 0.086, 0.084, 0.026, false);
    put(skull, 'ball', dark, 0, -0.115, 0.25, 0, 0, 0, 0.074, 0.08, 0.03, false);
    // jagged upper teeth hanging into the maw (uneven lengths, one seeded gap, one snaggle fang)
    for (let i = 0; i < 7; i++) {
      if (i === 1 + Math.floor(hT(0) * 6)) continue;
      const t = i - 3;
      const a = Math.abs(t);
      put(
        skull,
        'tooth',
        bone,
        t * 0.025 + (hT(i + 1) - 0.5) * 0.008,
        -0.032 + a * 0.0055 + (hT(i + 8) - 0.5) * 0.01,
        0.288 - a * 0.016,
        Math.PI + 0.12,
        0,
        (hT(i + 15) - 0.5) * 0.28,
        0.86,
        (a === 2 ? 2.15 : a === 3 ? 1.7 : 1.5) * (0.8 + hT(i + 22) * 0.55),
        0.86,
        false,
      );
    }
    const fangSide = hT(29) < 0.5 ? -1 : 1;
    put(
      skull,
      'tooth',
      bone,
      fangSide * 0.086,
      -0.028,
      0.266,
      Math.PI + 0.16,
      0,
      fangSide * 0.22,
      0.95,
      1.9 + hT(30) * 0.7,
      0.95,
      false,
    );
    const jaw = new THREE.Group();
    jaw.position.set((hT(54) - 0.5) * 0.05, -0.095 - hT(55) * 0.03, 0.13 + (hT(56) - 0.5) * 0.015);
    jaw.rotation.set(0.3, (hT(57) - 0.5) * 0.16, (hT(58) - 0.5) * 0.22);
    skull.add(jaw);
    e.parts.jaw = jaw;
    put(jaw, 'ball', skin, 0, -0.022, 0.072, 0.12, 0, 0, 0.082, 0.038, 0.105);
    put(jaw, 'ball', gore, 0, 0.004, 0.085, 0, 0, 0.1, 0.03, 0.018, 0.06, false);
    put(jaw, 'ball', gore, 0, -0.012, 0.148, 0.05, 0, 0, 0.058, 0.016, 0.028, false);
    put(jaw, 'ball', dark, 0, -0.006, 0.11, 0, 0, 0, 0.048, 0.022, 0.042, false);
    for (let i = 0; i < 5; i++) {
      const t = i - 2;
      const a = Math.abs(t);
      put(
        jaw,
        'tooth',
        bone,
        t * 0.027 + (hT(i + 31) - 0.5) * 0.007,
        0.006 + a * 0.004 + (hT(i + 36) - 0.5) * 0.008,
        0.158 - a * 0.014,
        -0.1,
        0,
        (hT(i + 41) - 0.5) * 0.25,
        0.82,
        (a === 1 ? 1.95 : a === 2 ? 1.5 : 1.55) * (0.75 + hT(i + 46) * 0.6),
        0.82,
        false,
      );
    }
    const jFang = hT(51) < 0.5 ? -1 : 1;
    put(jaw, 'tooth', bone, jFang * 0.078, 0.004, 0.148, -0.06, 0, jFang * 0.18, 0.9, 1.55 + hT(52) * 0.55, 0.9, false);

    // long spindly front arms planted forward like a gorilla (1.25x reach, oversize splayed clawed hands); short folded hind legs
    for (const side of [-1, 1]) {
      const front = new THREE.Group();
      front.position.set(side * 0.235, 0.61, 0.16);
      front.rotation.z = side * 0.15;
      model.add(front);
      put(front, 'ball', skin, side * 0.015, 0.015, 0, 0, 0, side * -0.15, 0.098, 0.105, 0.105, false);
      put(front, 'upperArm', skin, side * 0.05, -0.2, 0.045, -0.2, 0, side * 0.26, 1.4, 1.4, 1.4);
      put(front, 'ball', skin, side * 0.105, -0.4125, 0.1125, 0, 0, 0, 0.068, 0.066, 0.068, false);
      const fore = new THREE.Group();
      fore.position.set(side * 0.105, -0.4125, 0.1125);
      fore.rotation.x = -1.19;
      front.add(fore);
      put(fore, 'foreArm', skin, 0, -0.2375, 0, 0, 0, 0, 1.3, 1.72, 1.3);
      const hand = new THREE.Group();
      hand.position.set(0, -0.5125, 0);
      hand.rotation.x = 1.19;
      hand.scale.setScalar(1.25);
      fore.add(hand);
      front.userData.hand = hand;
      put(hand, 'ball', skin, 0, 0.012, 0.01, 0, 0, 0, 0.085, 0.038, 0.095, false);
      for (let i = 0; i < 4; i++) {
        const t = i - 1.5;
        const fg = new THREE.Group();
        fg.position.set(t * 0.038, 0.012, 0.075);
        fg.rotation.set(0.08, t * 0.34, 0);
        hand.add(fg);
        put(fg, 'finger', skin, 0, 0, 0.065, Math.PI / 2, 0, 0, 1.15, 1.35, 1.15, false);
        put(fg, 'claw', bone, 0, -0.004, 0.16, Math.PI / 2 + 0.18, 0, 0, 1.05, 1.45, 1.05, false);
      }
      const thumb = new THREE.Group();
      thumb.position.set(-side * 0.075, 0.008, 0.015);
      thumb.rotation.set(0.06, -side * 0.95, 0);
      hand.add(thumb);
      put(thumb, 'finger', skin, 0, 0, 0.05, Math.PI / 2, 0, 0, 1.0, 1.1, 1.0, false);
      put(thumb, 'claw', bone, 0, -0.004, 0.125, Math.PI / 2 + 0.18, 0, 0, 0.95, 1.25, 0.95, false);

      const hind = new THREE.Group();
      hind.position.set(side * 0.185, 0.46, -0.275);
      hind.rotation.z = side * 0.06;
      model.add(hind);
      put(hind, 'ball', skin, side * 0.005, 0.005, 0, 0, 0, 0, 0.08, 0.088, 0.092, false);
      put(hind, 'thigh', skin, side * 0.045, -0.075, 0.02, -0.22, 0, side * 0.42, 0.98, 0.5, 0.98);
      const knee = new THREE.Group();
      knee.position.set(side * 0.08, -0.15, 0.045);
      hind.add(knee);
      put(knee, 'ball', skin, 0, 0, 0, 0, 0, 0, 0.06, 0.06, 0.06, false);
      put(knee, 'ball', skin, 0, 0.005, 0.045, 0, 0, 0, 0.03, 0.032, 0.026, false);
      put(knee, 'shin', skin, 0, -0.095, 0.075, -0.95, 0, 0, 0.9, 0.86, 0.9);
      put(knee, 'ball', skin, 0, -0.275, 0.205, 0.1, 0, 0, 0.062, 0.032, 0.105);
      for (let i = 0; i < 3; i++) {
        const t = i - 1;
        put(knee, 'claw', bone, t * 0.034, -0.283, 0.3 + (i === 1 ? 0.015 : 0), Math.PI / 2 + 0.2, 0, 0, 0.72, 0.85, 0.72, false);
      }
      if (side < 0) {
        e.parts.armL = front;
        e.parts.legL = hind;
        e.parts.kneeL = knee;
      } else {
        e.parts.armR = front;
        e.parts.legR = hind;
        e.parts.kneeR = knee;
      }
    }

    e.chargeSprite.position.set(0, 0.48, 0.68);
    e.chargeSprite.scale.setScalar(1.05);

    // Tsuchigumo: swollen banded abdomen slung behind the hips, two extra pairs of spindly legs,
    // clustered pinprick eyes and hooked mandibles. Keeps the earth-brown carapace (no pale face swap).
    const cAbdomen = put(model, 'ball', skin, 0, 0.47, -0.54, -0.18, 0, 0, 0.22, 0.2, 0.25);
    put(model, 'ball', dark, 0, 0.52, -0.64, 0, 0, 0, 0.29, 0.22, 0.16, false);
    put(model, 'ball', boil, 0, 0.645, -0.56, -0.1, 0, 0, 0.1, 0.035, 0.13, false);
    put(model, 'ball', boil, 0, 0.56, -0.74, 0.25, 0, 0, 0.075, 0.06, 0.035, false);
    const up = new THREE.Vector3(0, 1, 0);
    for (const side of [-1, 1]) {
      for (let i = 0; i < 2; i++) {
        const hipP = new THREE.Vector3(side * (0.2 + i * 0.04), 0.54 - i * 0.04, -0.34 - i * 0.09);
        const kneeP = new THREE.Vector3(side * (0.5 + i * 0.14), 0.74 - i * 0.08, -0.42 - i * 0.14);
        const footP = new THREE.Vector3(side * (0.68 + i * 0.14), 0.03, -0.5 - i * 0.16);
        for (const [a, b, mat, th] of [
          [hipP, kneeP, dark, 1],
          [kneeP, footP, skin, 0.85],
        ] as Array<[THREE.Vector3, THREE.Vector3, THREE.Material, number]>) {
          const dir = new THREE.Vector3().subVectors(b, a);
          const len = dir.length();
          const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
          const seg = put(model, 'legSeg', mat, mid.x, mid.y, mid.z, 0, 0, 0, th, len / 0.396, th, false);
          seg.quaternion.setFromUnitVectors(up, dir.normalize());
        }
        put(model, 'knob', dark, kneeP.x, kneeP.y, kneeP.z, 0, 0, 0, 1.5, 1.5, 1.5, false);
        put(model, 'claw', bone, footP.x, footP.y, footP.z, Math.PI / 2, 0, side * 0.3, 0.8, 0.9, 0.8, false);
      }
      put(skull, 'ball', this.eye, side * 0.12, 0.085, 0.228, 0, 0, side * 0.2, 0.014, 0.011, 0.009, false);
      put(skull, 'ball', this.eye, side * 0.045, 0.105, 0.252, 0, 0, 0, 0.011, 0.009, 0.008, false);
      put(jaw, 'claw', bone, side * 0.062, -0.002, 0.15, Math.PI / 2 - 0.15, 0, -side * 0.35, 0.75, 1.15, 0.75, false);
    }

    // Ink outlines on the main body masses only (limbs/details stay clean to save draw calls).
    addInkOutline(cBody, undefined, this.inkMat);
    addInkOutline(cBack, undefined, this.inkMat);
    addInkOutline(cWaist, undefined, this.inkMat);
    addInkOutline(cHaunch, undefined, this.inkMat);
    addInkOutline(cShorts, undefined, this.inkMat);
    addInkOutline(cAbdomen, undefined, this.inkMat);
    this.addMassOutlines(head);

    g.updateMatrixWorld(true);
  }

  private buildZombie(e: Enemy, s: number, variant: 'shambler' | 'spitter' | 'brute' | 'bloater' | 'screamer'): void {
    if (variant === 'shambler') s *= 1.06; // runner: slightly taller; hit spheres/sprite scale with s
    const g = e.group;
    const model = new THREE.Group();
    model.scale.setScalar(s);
    g.add(model);
    e.scaleRoot = model;
    e.modelScale = s;
    e.hitBaseY = 0;
    e.parts.muzzles = [];

    const heavy = variant === 'brute';
    const heavyArmLen = 1.55;
    const spitter = variant === 'spitter';
    const shambler = variant === 'shambler';
    const bloater = variant === 'bloater';
    const screamer = variant === 'screamer';
    const K = this.kinds[variant];
    const fungus = spitter ? K.accent : this.fungus; // nure-onna gets a teal scaled hood instead of gold fungus
    const skin = K.skin;
    const cloth = K.cloth;
    const pants = this.pants;
    const dark = this.dark;
    const bone = this.bone;
    const gore = this.gore;
    const gm = this.eye;
    const boil = K.accent;
    const geo = this.geo;
    const put = (
      parent: THREE.Object3D,
      key: string,
      mat: THREE.Material,
      x: number,
      y: number,
      z: number,
      rx = 0,
      ry = 0,
      rz = 0,
      sx = 1,
      sy = 1,
      sz = 1,
      cast = true,
    ): THREE.Mesh => {
      const m = this.mesh(parent, geo[key]!, mat, x, y, z, rx, ry, rz, cast);
      m.scale.set(sx, sy, sz);
      return m;
    };

    // ragged hips + hanging waist strips
    const shortsMat = heavy ? cloth : pants;
    put(model, 'ball', shortsMat, 0, 0.94, 0, 0, 0, 0, heavy ? 0.33 : bloater ? 0.44 : 0.22, bloater ? 0.19 : 0.17, heavy ? 0.2 : bloater ? 0.34 : 0.19);
    const strips = bloater ? 6 : heavy ? 5 : 4;
    for (let i = 0; i < strips; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const back = i >= strips - 2;
      const sx = back
        ? i % 2 === 0 ? -0.08 : 0.09
        : bloater ? side * (0.31 + (i % 2) * 0.03) : side * (0.14 + (i % 2) * 0.02);
      const sz = back ? (bloater ? -0.17 : -0.15) : bloater ? side * 0.06 : i % 2 === 0 ? 0.12 : -0.1;
      put(
        model,
        'rag',
        i === 2 ? cloth : shortsMat,
        sx,
        0.79 + (i % 2) * 0.02,
        sz,
        back ? -0.18 : 0.08,
        i * 0.7,
        side * 0.16,
        0.85,
        0.65 + ((i * 3) % 4) * 0.12,
        0.9,
        false,
      );
    }
    if (heavy) {
      // tattered dark loincloth flaps hanging over the thighs
      const flaps: Array<[number, number, number, number, number, number, number, number]> = [
        [-0.17, 0.72, 0.12, 0.1, 0.2, 0.22, 1.35, 1.7],
        [0.18, 0.71, 0.13, -0.08, -0.2, -0.2, 1.3, 1.55],
        [0.01, 0.72, 0.16, 0.14, 0.1, 0.05, 1.4, 1.85],
        [0.06, 0.73, -0.15, -0.16, 0, -0.1, 1.45, 1.65],
        [-0.29, 0.75, 0.02, 0.05, 0.4, 0.25, 1.1, 1.35],
        [0.29, 0.75, 0.0, 0.04, -0.4, -0.25, 1.1, 1.25],
      ];
      for (const [x, y, z, rx, ry, rz, sx, sy] of flaps) {
        put(model, 'rag', cloth, x, y, z, rx, ry, rz, sx, sy, 0.95, false);
      }
    }

    // hunched torso group
    const hunch = heavy ? 0.22 : spitter ? 0.16 : screamer ? 0.07 : bloater ? 0.16 : shambler ? 0.25 : 0.13;
    const torso = new THREE.Group();
    torso.position.set(0, 0.98, 0.01);
    torso.rotation.x = hunch;
    model.add(torso);
    e.parts.torso = torso;

    if (heavy) {
      // colossal barrel chest and broad hunched back tapering to the waist
      put(torso, 'ball', skin, 0, 0.42, 0.04, 0, 0, 0, 0.58, 0.36, 0.37);
      put(torso, 'ball', skin, 0, 0.52, 0.1, 0.15, 0, 0, 0.48, 0.26, 0.32);
      put(torso, 'ball', skin, 0, 0.6, -0.12, -0.15, 0, 0, 0.55, 0.3, 0.35);
      put(torso, 'ball', skin, 0, 0.2, 0.05, 0, 0, 0, 0.4, 0.25, 0.29);
      // hunched trapezius between the shoulders
      put(torso, 'ball', skin, 0, 0.68, -0.03, -0.12, 0, 0, 0.32, 0.16, 0.22, false);
      // asymmetric fused skin/gore lumps off-center on back, shoulder and side
      put(torso, 'ball', skin, -0.44, 0.68, -0.3, 0.15, 0, 0.2, 0.22, 0.2, 0.19, false);
      put(torso, 'ball', skin, 0.49, 0.33, -0.13, -0.1, 0, -0.18, 0.2, 0.24, 0.22, false);
      put(torso, 'ball', gore, -0.2, 0.42, -0.37, -0.1, 0, 0.15, 0.19, 0.22, 0.13, false);
      put(torso, 'ball', gore, -0.5, 0.5, 0.03, 0, 0, 0.25, 0.12, 0.17, 0.15, false);
      // heavy chest and flank muscle under taut skin (contours, not bare ribs)
      for (let i = 0; i < 5; i++) {
        put(torso, 'ribBone', skin, -0.27, 0.57 - i * 0.062, 0.36, 0.12, 0.12, 0.58, 1.18, 2.65 - i * 0.18, 1.08, false);
        put(torso, 'ribBone', skin, 0.27, 0.575 - i * 0.062, 0.355, 0.12, -0.12, -0.58, 1.18, 2.65 - i * 0.18, 1.08, false);
      }
      for (let i = 0; i < 3; i++) {
        put(torso, 'ribBone', skin, -0.46, 0.49 - i * 0.075, 0.13, 0.1, 0.6, 0.9, 1.1, 1.95 - i * 0.14, 1.08, false);
        put(torso, 'ribBone', skin, 0.46, 0.48 - i * 0.075, 0.12, 0.1, -0.6, -0.9, 1.1, 1.95 - i * 0.14, 1.08, false);
      }
      // broad pectoral slabs covering the chest
      put(torso, 'ball', skin, -0.24, 0.51, 0.33, 0, 0, 0.14, 0.27, 0.21, 0.11, false);
      put(torso, 'ball', skin, 0.24, 0.52, 0.325, 0, 0, -0.14, 0.27, 0.21, 0.11, false);
      // sternum + segmented abdominal muscles
      put(torso, 'ribBone', gore, 0, 0.47, 0.415, 0.06, 0, 0.02, 1.3, 2.4, 1.05, false);
      put(torso, 'ball', skin, 0, 0.6, 0.375, 0, 0, 0, 0.08, 0.055, 0.05, false);
      for (let i = 0; i < 3; i++) {
        for (const side of [-1, 1]) {
          put(torso, 'ball', skin, side * 0.08, 0.31 - i * 0.075, 0.32, 0, 0, side * 0.06, 0.075, 0.065, 0.055, false);
        }
      }
      // exposed gore muscle patches on chest and belly
      put(torso, 'ball', gore, 0.28, 0.45, 0.435, 0, 0, -0.3, 0.15, 0.18, 0.035, false);
      put(torso, 'ball', gore, -0.1, 0.19, 0.335, 0, 0, 0.12, 0.16, 0.14, 0.055, false);
      put(torso, 'ball', gore, 0.37, 0.33, 0.25, 0, 0, 0.35, 0.09, 0.13, 0.065, false);
      // raw ribs tearing through the exposed muscle on the right chest and left belly
      put(torso, 'ribBone', bone, 0.24, 0.54, 0.45, 0.1, -0.16, -0.52, 1.0, 1.9, 1.0, false);
      put(torso, 'ribBone', gore, 0.26, 0.47, 0.452, 0.1, -0.16, -0.52, 1.0, 1.8, 1.0, false);
      put(torso, 'ribBone', bone, 0.28, 0.4, 0.41, 0.12, -0.24, -0.56, 1.0, 1.6, 1.0, false);
      put(torso, 'ribBone', gore, -0.13, 0.29, 0.388, 0.1, 0.2, 0.55, 0.95, 1.55, 0.95, false);
      put(torso, 'ribBone', bone, -0.16, 0.22, 0.373, 0.1, 0.28, 0.62, 0.9, 1.4, 0.9, false);
      // spine knobs down the back (raw swollen ridges, not bone)
      for (let i = 0; i < 5; i++) {
        const t = i / 4;
        put(torso, 'ball', i % 2 === 0 ? gore : skin, 0, 0.36 + t * 0.34, -(0.33 + Math.pow(t, 0.6) * 0.17), -0.2, 0, 0, 0.07, 0.075, 0.075, false);
      }
      put(torso, 'ball', boil, -0.24, 0.56, -0.43, 0, 0, 0, 0.034, 0.045, 0.03, false);
    } else if (spitter) {
      // gaunt narrow chest under a torn open shirt, slight paunch, bile spilling down the front
      put(torso, 'ball', skin, 0, 0.27, 0.07, 0, 0, 0, 0.27, 0.26, 0.21);
      put(torso, 'ball', skin, 0, 0.52, 0.02, 0, 0, 0, 0.19, 0.21, 0.17);
      put(torso, 'ball', skin, 0, 0.63, 0.02, 0, 0, 0, 0.2, 0.11, 0.145);
      // open shirt showing raw gore chest between torn flesh panels (no bare rib arcs)
      put(torso, 'ball', gore, 0, 0.47, 0.12, 0.1, 0, 0, 0.12, 0.2, 0.065, false);
      put(torso, 'ball', skin, -0.095, 0.465, 0.145, 0.12, 0, 0.22, 0.09, 0.17, 0.055, false);
      put(torso, 'ball', skin, 0.095, 0.465, 0.145, 0.12, 0, -0.22, 0.09, 0.17, 0.055, false);
      put(torso, 'ball', skin, 0, 0.39, 0.15, 0.08, 0, 0, 0.115, 0.1, 0.048, false);
      // torn grey-green shirt: back shell, open front panels, ragged collar and hem
      put(torso, 'ball', cloth, 0, 0.46, -0.07, -0.08, 0, 0, 0.27, 0.26, 0.16);
      put(torso, 'ball', cloth, -0.185, 0.48, 0.05, 0.04, 0.32, 0.1, 0.105, 0.23, 0.17);
      put(torso, 'ball', cloth, 0.185, 0.48, 0.05, 0.04, -0.32, -0.1, 0.105, 0.23, 0.17);
      put(torso, 'ball', cloth, -0.16, 0.28, 0.105, 0.1, 0.35, 0.12, 0.105, 0.15, 0.12);
      put(torso, 'ball', cloth, -0.085, 0.6, 0.13, 0.3, 0, 0.5, 0.068, 0.095, 0.068, false);
      put(torso, 'ball', cloth, 0.09, 0.595, 0.125, 0.3, 0, -0.5, 0.068, 0.09, 0.068, false);
      put(torso, 'rag', cloth, -0.148, 0.33, 0.185, 0.12, 0, 0.15, 0.9, 0.75, 0.8, false);
      put(torso, 'rag', cloth, 0.158, 0.35, -0.145, -0.1, 0, -0.12, 0.85, 0.85, 0.8, false);
      // bile splatter running over the right shoulder and down the chest/belly
      put(torso, 'ball', this.slime, 0.25, 0.625, 0.13, 0, 0, 0, 0.085, 0.06, 0.07, false);
      put(torso, 'ball', this.slime, 0.19, 0.49, 0.215, 0, 0, 0.28, 0.055, 0.11, 0.03, false);
      put(torso, 'ball', this.slime, 0.16, 0.32, 0.26, 0, 0, -0.18, 0.05, 0.12, 0.03, false);
      put(torso, 'ball', this.slime, 0.1, 0.59, 0.165, 0, 0, 0, 0.032, 0.042, 0.028, false);
      put(torso, 'ball', this.slime, 0.265, 0.53, 0.135, 0, 0, 0, 0.034, 0.05, 0.028, false);
      put(torso, 'drip', this.slime, 0.19, 0.4, 0.235, 0.08, 0, 0.1, 1.15, 1.7, 1.15, false);
      put(torso, 'drip', this.slime, 0.07, 0.37, 0.24, 0.05, 0, -0.08, 0.95, 1.8, 0.95, false);
    } else if (bloater) {
      // massively obese pear mass: sagging belly, wide hips/chest, rounded back hump
      put(torso, 'ball', skin, 0, 0.12, 0.24, 0.12, 0, 0, 0.44, 0.4, 0.42);
      put(torso, 'ball', skin, 0, 0.2, 0.04, 0, 0, 0, 0.42, 0.3, 0.33);
      put(torso, 'ball', skin, 0, 0.46, 0.02, 0, 0, 0, 0.36, 0.28, 0.28);
      put(torso, 'ball', skin, 0, 0.56, -0.16, -0.25, 0, 0, 0.34, 0.26, 0.26);
      put(torso, 'ball', skin, 0, 0.6, 0.04, 0, 0, 0, 0.27, 0.16, 0.2);
      // low sagging gut hanging forward almost to the ground (growths/drips layer over the upper belly unchanged)
      put(torso, 'ball', skin, 0, -0.06, 0.3, 0.18, 0, 0, 0.34, 0.31, 0.33);
      put(torso, 'ball', skin, 0, 0.0, 0.41, 0.25, 0, 0, 0.26, 0.24, 0.24);
      // heavy sagging pecs over the top of the belly
      put(torso, 'ball', skin, -0.15, 0.5, 0.275, 0, 0, 0.12, 0.16, 0.12, 0.1, false);
      put(torso, 'ball', skin, 0.15, 0.49, 0.275, 0, 0, -0.12, 0.16, 0.12, 0.1, false);
      // stained rags on the hips
      put(torso, 'rag', cloth, -0.35, 0.08, 0.18, 0.1, 0.2, 0.18, 1.1, 0.8, 0.9, false);
      put(torso, 'rag', cloth, 0.35, 0.06, 0.14, 0.1, 0.2, -0.16, 1.05, 0.75, 0.9, false);
      // pustules down the sides of the belly
      for (const side of [-1, 1]) {
        put(torso, 'ball', boil, side * 0.385, 0.08, 0.02, 0, 0, 0, 0.05, 0.05, 0.04, false);
        put(torso, 'ball', gore, side * 0.36, 0.3, -0.09, 0, 0, 0, 0.05, 0.048, 0.04, false);
        put(torso, 'ball', fungus, side * 0.41, 0.25, 0.19, 0, 0, 0, 0.062, 0.058, 0.046, false);
      }
      // growths across the belly front: big fungal-tan boils, skin lumps, gore cysts and a few glowing pustules
      const bellyZ = (x: number, y: number) =>
        0.24 + 0.42 * Math.sqrt(Math.max(0.05, 1 - (x / 0.44) ** 2 - ((y - 0.12) / 0.4) ** 2));
      const bellyGrowths: Array<[number, number, number, THREE.Material]> = [
        [-0.14, 0.05, 0.095, fungus],
        [0.15, 0.17, 0.1, fungus],
        [0.02, 0.32, 0.072, fungus],
        [-0.25, 0.2, 0.06, gore],
        [0.28, 0.05, 0.054, fungus],
        [-0.05, -0.09, 0.072, fungus],
        [0.21, -0.12, 0.052, skin],
        [-0.27, -0.02, 0.046, boil],
        [0.07, 0.44, 0.046, skin],
        [-0.17, 0.4, 0.04, gore],
        [0.31, 0.22, 0.04, boil],
        [-0.33, 0.13, 0.036, skin],
        [0.09, -0.2, 0.04, boil],
        [-0.13, -0.17, 0.034, gore],
        [-0.3, 0.3, 0.036, fungus],
        [0.25, 0.33, 0.032, skin],
        [-0.22, 0.36, 0.026, boil],
        [0.16, 0.36, 0.026, gore],
        [0.34, -0.02, 0.03, fungus],
      ];
      for (const [gx, gy, gr, gmat] of bellyGrowths) {
        put(torso, 'ball', gmat, gx, gy, bellyZ(gx, gy) - gr * 0.15, 0, 0, 0, gr, gr * 0.92, gr * 0.68, false);
      }
      // pec and back growths
      put(torso, 'ball', fungus, -0.15, 0.53, 0.375, 0, 0, 0, 0.05, 0.046, 0.036, false);
      put(torso, 'ball', boil, 0.17, 0.5, 0.365, 0, 0, 0, 0.036, 0.034, 0.028, false);
      put(torso, 'ball', gore, 0.02, 0.57, 0.285, 0, 0, 0, 0.028, 0.028, 0.022, false);
      const backZ = (x: number, y: number) => {
        let z = -0.1;
        const b1 = 1 - (x / 0.34) ** 2 - ((y - 0.56) / 0.26) ** 2;
        const b2 = 1 - (x / 0.42) ** 2 - ((y - 0.2) / 0.3) ** 2;
        const b3 = 1 - (x / 0.36) ** 2 - ((y - 0.46) / 0.28) ** 2;
        if (b1 > 0) z = Math.min(z, -0.16 - 0.26 * Math.sqrt(b1));
        if (b2 > 0) z = Math.min(z, 0.04 - 0.33 * Math.sqrt(b2));
        if (b3 > 0) z = Math.min(z, 0.02 - 0.28 * Math.sqrt(b3));
        return z;
      };
      const backGrowths: Array<[number, number, number, THREE.Material]> = [
        [-0.16, 0.56, 0.08, fungus],
        [0.17, 0.48, 0.07, gore],
        [0.02, 0.66, 0.055, boil],
        [0.22, 0.62, 0.045, fungus],
        [-0.24, 0.42, 0.06, boil],
        [-0.05, 0.38, 0.05, gore],
        [0.1, 0.3, 0.06, fungus],
        [-0.19, 0.26, 0.045, gore],
        [0.28, 0.2, 0.04, boil],
        [-0.3, 0.16, 0.04, fungus],
      ];
      for (const [gx, gy, gr, gmat] of backGrowths) {
        put(torso, 'ball', gmat, gx, gy, backZ(gx, gy) + gr * 0.15, 0, 0, 0, gr, gr * 0.9, gr * 0.68, false);
      }
      // slime drips hanging from the belly underside and smeared down the front
      for (let i = 0; i < 6; i++) {
        put(
          torso,
          'drip',
          this.slime,
          (i - 2.5) * 0.11,
          -0.27 - (i % 3) * 0.04,
          0.3 + (i % 2) * 0.1,
          0.06,
          0,
          0,
          1.1 + (i % 2) * 0.4,
          0.7 + (i % 3) * 0.4,
          1.1,
          false,
        );
      }
      put(torso, 'ball', this.slime, 0.03, -0.02, 0.64, 0, 0, 0, 0.07, 0.09, 0.025, false);
      put(torso, 'ball', this.slime, -0.02, -0.23, 0.545, 0, 0, 0, 0.04, 0.07, 0.03, false);
    } else if (screamer) {
      // tall lean skinless frame: bare muscle torso with exposed ribcage, sternum, abs and gore sinew
      put(torso, 'ball', skin, 0, 0.25, 0.02, 0, 0, 0, 0.135, 0.245, 0.12);
      put(torso, 'ball', skin, 0, 0.52, 0.03, 0, 0, 0, 0.2, 0.215, 0.15);
      // sloped trapezius muscles running from the neck out to the shoulders
      for (const side of [-1, 1]) {
        put(torso, 'ball', skin, side * 0.135, 0.685, -0.01, 0, 0, -side * 0.41, 0.12, 0.038, 0.07, false);
      }
      // thick neck cords and a broad fleshy chest (flesh stays dominant over the rib hints)
      for (const side of [-1, 1]) {
        put(torso, 'ball', skin, side * 0.042, 0.66, 0.105, -0.35, 0, -side * 0.2, 0.05, 0.11, 0.065, false);
      }
      put(torso, 'ball', gore, 0, 0.622, 0.155, 0, 0, 0, 0.05, 0.03, 0.032, false);
      // clavicle and chest muscle slab
      put(torso, 'ball', skin, -0.09, 0.6, 0.12, 0, 0, 0.18, 0.1, 0.042, 0.065, false);
      put(torso, 'ball', skin, 0.09, 0.6, 0.12, 0, 0, -0.18, 0.1, 0.042, 0.065, false);
      put(torso, 'ball', skin, 0, 0.52, 0.105, 0, 0, 0, 0.18, 0.145, 0.07, false);
      put(torso, 'ball', gore, -0.008, 0.562, 0.168, 0, 0, 0.2, 0.028, 0.022, 0.016, false);
      put(torso, 'ball', gore, 0.008, 0.5, 0.172, 0, 0, -0.15, 0.026, 0.026, 0.016, false);
      put(torso, 'ball', gore, 0, 0.44, 0.162, 0, 0, 0.1, 0.024, 0.03, 0.016, false);
      put(torso, 'ball', boil, 0, 0.5, 0.182, 0, 0, 0, 0.013, 0.02, 0.009, false);
      // swollen flank muscles under torn skin
      for (const side of [-1, 1]) {
        put(torso, 'ball', skin, side * 0.155, 0.47, 0.045, 0, 0, -side * 0.25, 0.065, 0.16, 0.09, false);
      }
      // gore sinew across the flanks
      for (const side of [-1, 1]) {
        put(torso, 'ball', gore, side * 0.115, 0.295 + side * 0.01, 0.08, 0.1, 0, -side * 0.32, 0.022, 0.085 + side * 0.012, 0.03, false);
        put(torso, 'ball', gore, side * 0.165, 0.4 - side * 0.015, 0.03, 0, 0, side * 0.2, 0.026, 0.07, 0.04, false);
      }
      // abdominal muscle blocks with a dark gore seam down the middle
      const abZ = [0.128, 0.115, 0.12];
      for (let r = 0; r < 3; r++) {
        for (const side of [-1, 1]) {
          put(torso, 'ball', skin, side * 0.046, 0.385 - r * 0.06, abZ[r]!, 0, 0, side * 0.08, 0.046, 0.038, 0.038, false);
        }
      }
      put(torso, 'ball', gore, 0, 0.33, 0.138, 0.06, 0, 0, 0.014, 0.15, 0.02, false);
      put(torso, 'ball', dark, 0, 0.215, 0.136, 0, 0, 0, 0.013, 0.018, 0.012, false);
      // exposed rib arcs splitting the chest flesh on both sides (gore + pale bone tips)
      for (const side of [-1, 1]) {
        for (let i = 0; i < 2; i++) {
          put(
            torso,
            'ribBone',
            i === 1 ? bone : gore,
            side * 0.092,
            0.552 - i * 0.098,
            i === 0 ? 0.158 : 0.148,
            0.08,
            side * 0.15,
            side * 0.52,
            0.85,
            i === 0 ? 1.45 : 1.25,
            0.85,
            false,
          );
        }
      }
      // sharp shoulder and upper-back spikes (asymmetric, gore/bone)
      put(torso, 'spike', gore, -0.28, 0.675, -0.02, -0.38, 0.1, 0.7, 0.36, 0.95, 0.32, false);
      put(torso, 'spike', bone, -0.16, 0.7, -0.06, -0.6, 0, 0.35, 0.28, 0.8, 0.26, false);
      put(torso, 'spike', gore, -0.34, 0.62, -0.04, -0.25, 0.1, 1.05, 0.28, 0.72, 0.25, false);
      put(torso, 'spike', gore, 0.28, 0.675, -0.03, -0.42, -0.1, -0.78, 0.32, 0.88, 0.29, false);
      put(torso, 'spike', bone, 0.15, 0.705, -0.07, -0.62, 0.1, -0.4, 0.26, 0.75, 0.24, false);
    } else {
      // runner: emaciated torso in a torn short-sleeved shirt, ribs showing through an open chest tear
      put(torso, 'ball', skin, 0, 0.31, 0.01, 0, 0, 0, 0.155, 0.3, 0.115); // sunken belly
      put(torso, 'ball', skin, 0, 0.52, 0.02, 0, 0, 0, 0.19, 0.22, 0.125); // narrow gaunt chest
      put(torso, 'ball', cloth, 0, 0.45, -0.005, 0.05, 0, 0.08, 0.21, 0.3, 0.155); // torn shirt body
      // ragged shirt hem hanging in torn strips over the hips
      for (let i = 0; i < 4; i++) {
        const k = i - 1.5;
        put(torso, 'rag', cloth, k * 0.085, 0.17 - (i % 2) * 0.025, 0.113 - Math.abs(k) * 0.02, 0.12, 0, -k * 0.16, 0.5, 0.5 + ((i * 3) % 4) * 0.1, 0.72, false);
      }
      for (let i = 0; i < 3; i++) {
        put(torso, 'rag', cloth, (i - 1) * 0.085, 0.17, -0.118 + Math.abs(i - 1) * 0.02, -0.12, 0, -(i - 1) * 0.12, 0.55, 0.6 + (i % 2) * 0.24, 0.7, false);
      }
      // chest: taut flesh under the torn shirt with a raw gore gash (no bare ribs)
      put(torso, 'ball', skin, 0, 0.47, 0.1, 0, 0, 0, 0.135, 0.17, 0.085, false);
      put(torso, 'ball', gore, 0.005, 0.455, 0.14, 0.06, 0, 0.03, 0.06, 0.13, 0.035, false);
      put(torso, 'ball', gore, 0.01, 0.36, 0.128, 0, 0, 0.05, 0.04, 0.09, 0.028, false);
      // torn collar flaps above the open shirt neck
      put(torso, 'rag', cloth, -0.085, 0.645, 0.055, 0.45, 0.25, 0.45, 0.56, 0.3, 0.75, false);
      put(torso, 'rag', cloth, 0.085, 0.64, 0.055, 0.45, -0.25, -0.45, 0.56, 0.3, 0.75, false);
      // shirt tear on the left flank: raw gore and a swollen back muscle
      put(torso, 'ball', gore, -0.16, 0.41, 0.085, 0.1, 0, 0.22, 0.05, 0.1, 0.035, false);
      put(torso, 'ball', skin, 0, 0.45, -0.11, -0.1, 0, 0, 0.13, 0.22, 0.08, false);
      put(torso, 'ball', boil, -0.195, 0.51, -0.08, 0, 0, 0, 0.02, 0.024, 0.018, false);
    }

    // shoulders (asymmetric organic deltoids; clicker's are narrow under the bloom, rat king's are colossal)
    const shW = heavy ? 0.54 : bloater ? 0.34 : spitter ? 0.23 : shambler ? 0.26 : 0.27;
    const shY = 0.57;
    const shoulderDrop = shambler ? 0.035 : heavy ? 0.03 : bloater ? 0.02 : 0.015;
    const armPad = heavy ? 0.09 : bloater ? 0.05 : spitter ? 0.015 : 0.03;
    const armLx = -(shW + armPad);
    const armRx = shW + (heavy ? 0.08 : bloater ? 0.05 : spitter ? 0.015 : 0.03);
    const armLy = shY + 0.02;
    const armRy = shY - shoulderDrop;
    const deltoid = heavy ? 0.3 : bloater ? 0.14 : shambler ? 0.085 : 0.09;
    const shoulderMat = shambler ? cloth : skin;
    put(torso, 'ball', shoulderMat, armLx, armLy, 0, 0, 0, 0, deltoid, deltoid * 1.05, deltoid);
    put(torso, 'ball', shoulderMat, armRx, armRy, 0.01, 0, 0, 0, deltoid * (heavy ? 1.08 : 0.92), deltoid, deltoid);
    if (bloater) {
      // fat shoulder humps with the arms sunk in, plus shoulder pustules
      put(torso, 'ball', skin, armLx, armLy + 0.05, -0.04, 0, 0, 0, 0.16, 0.13, 0.15, false);
      put(torso, 'ball', skin, armRx, armRy + 0.04, -0.04, 0, 0, 0, 0.15, 0.12, 0.14, false);
      put(torso, 'ball', boil, armLx - 0.05, armLy + 0.1, 0.04, 0, 0, 0, 0.055, 0.05, 0.045, false);
      put(torso, 'ball', gore, armRx + 0.06, armRy + 0.08, 0.05, 0, 0, 0, 0.05, 0.055, 0.04, false);
      put(torso, 'ball', boil, armRx - 0.02, armRy + 0.12, -0.06, 0, 0, 0, 0.04, 0.04, 0.035, false);
      // big clustered growths over the shoulder humps and neck base
      put(torso, 'ball', fungus, armLx - 0.03, armLy + 0.12, 0.05, 0, 0, 0, 0.085, 0.075, 0.06, false);
      put(torso, 'ball', fungus, armRx + 0.04, armRy + 0.12, 0.03, 0, 0, 0, 0.095, 0.085, 0.065, false);
      put(torso, 'ball', gore, armLx + 0.02, armLy + 0.02, 0.12, 0, 0, 0, 0.05, 0.05, 0.04, false);
      put(torso, 'ball', boil, armRx + 0.1, armRy + 0.02, -0.02, 0, 0, 0, 0.045, 0.045, 0.035, false);
      put(torso, 'ball', boil, armLx - 0.09, armLy - 0.02, -0.02, 0, 0, 0, 0.04, 0.04, 0.035, false);
      put(torso, 'ball', fungus, -0.18, 0.7, -0.06, 0, 0, 0, 0.06, 0.055, 0.05, false);
      put(torso, 'ball', boil, 0.17, 0.72, -0.02, 0, 0, 0, 0.045, 0.042, 0.036, false);
      put(torso, 'ball', gore, 0.02, 0.78, -0.16, 0, 0, 0, 0.05, 0.045, 0.04, false);
    }

    const armL = new THREE.Group();
    armL.position.set(armLx, armLy, 0);
    torso.add(armL);
    e.parts.armL = armL;
    const armR = new THREE.Group();
    armR.position.set(armRx, armRy, 0.01);
    torso.add(armR);
    e.parts.armR = armR;

    const buildArm = (arm: THREE.Group, side: number, sleeve: boolean, thick: number, handScale: number): THREE.Group => {
      const longArm = heavy ? heavyArmLen : shambler ? 1.16 : screamer ? 1.22 : bloater ? 0.84 : 1;
      if (screamer) handScale *= 1.18; // oversize clawed hands
      if (e.flawKind === 1 && e.flawSide === side) handScale *= 1.45; // signature flaw: swollen hand
      put(arm, 'upperArm', sleeve ? cloth : skin, 0, -0.2 * longArm, 0, 0.02, 0, side * (heavy ? 0.1 : bloater ? 0.16 : 0.04), thick, longArm, thick);
      if (sleeve) {
        put(arm, 'rag', cloth, side * 0.02, -0.34 * longArm, 0.01, 0.1, 0.2, side * 0.15, 0.85, 0.45, 0.9, false);
      } else if (!heavy && !screamer && !bloater) {
        // ragged bandage/wrap around upper arm
        put(arm, 'rag', cloth, side * 0.015, -0.26, 0.01, 0.15, 0.25, side * 0.28, 0.8, 0.3, 0.85, false);
      }
      if (screamer) {
        // bare sinewy arm: gore muscle strip down the bicep and a pale tendon by the elbow
        put(arm, 'ball', gore, side * -0.02, -0.24 * longArm, 0.055, 0.05, 0, side * 0.12, 0.04, 0.11, 0.03, false);
        put(arm, 'ribBone', skin, side * 0.035, -0.13 * longArm, 0.058, 0.2, 0, side * 0.35, 0.9, 1.1, 0.9, false);
      }
      if (bloater) {
        // arm pustules: bare flesh crowded with boiled growths
        put(arm, 'ball', boil, side * 0.05, -0.2, 0.07, 0, 0, 0, 0.045, 0.04, 0.03, false);
        put(arm, 'ball', gore, -side * 0.04, -0.3, 0.065, 0, 0, 0, 0.035, 0.035, 0.028, false);
        put(arm, 'ball', fungus, side * 0.08, -0.14, 0.03, 0, 0, 0, 0.06, 0.055, 0.045, false);
        put(arm, 'ball', fungus, -side * 0.075, -0.25, 0.02, 0, 0, 0, 0.05, 0.05, 0.04, false);
        put(arm, 'ball', boil, side * 0.02, -0.12, 0.085, 0, 0, 0, 0.035, 0.033, 0.026, false);
        put(arm, 'ball', gore, -side * 0.02, -0.32, 0.08, 0, 0, 0, 0.038, 0.036, 0.028, false);
        put(arm, 'ball', fungus, side * 0.03, -0.24, -0.075, 0, 0, 0, 0.055, 0.05, 0.04, false);
      }
      if (heavy) {
        // exposed gore muscle patches on the upper arm
        put(arm, 'ball', gore, side * 0.03, -0.22 * longArm, 0.15, 0, 0, 0.1, 0.13, 0.19, 0.065, false);
        put(arm, 'ball', gore, side * 0.11, -0.34 * longArm, 0.12, 0, 0, side * 0.3, 0.09, 0.13, 0.055, false);
      }
      put(arm, 'ball', sleeve ? cloth : skin, 0, -0.42 * longArm, 0.01, 0, 0, 0, 0.075 * thick, 0.07 * thick, 0.075 * thick, false);
      const fore = new THREE.Group();
      fore.position.set(0, -0.42 * longArm, 0.01);
      fore.rotation.x = heavy ? -0.35 : -0.45;
      fore.userData.mergeBoundary = true; // elbows are posed by animation; hands/fingers flatten into fore
      arm.add(fore);
      if (screamer) arm.userData.fore = fore; // walker pose bends the elbow into a raised claw
      put(fore, 'foreArm', skin, 0, -0.16 * longArm, 0, 0, 0, 0, thick * 1.02, longArm, thick * 1.02);
      if (screamer) {
        put(fore, 'ball', gore, side * -0.015, -0.17 * longArm, 0.045, 0.05, 0, side * 0.1, 0.035, 0.12, 0.025, false);
      }
      if (heavy) {
        // gore muscle patches on the forearm
        put(fore, 'ball', gore, side * -0.02, -0.16 * longArm, 0.125, 0, 0, 0, 0.11, 0.17, 0.06, false);
        put(fore, 'ball', gore, side * 0.04, -0.31 * longArm, 0.11, 0, 0, side * 0.2, 0.08, 0.12, 0.05, false);
      }
      if (sleeve) {
        put(fore, 'rag', cloth, side * 0.015, -0.06, 0.02, 0.2, 0.3, side * 0.35, 0.8, 0.38, 0.85, false);
      }
      const hand = new THREE.Group();
      hand.position.set(0, -0.35 * longArm, 0.03);
      fore.add(hand);
      put(hand, 'ball', skin, 0, 0, 0, 0, 0, 0, 0.07 * handScale, 0.085 * handScale, 0.045 * handScale, false);
      const fingerCount = heavy ? 4 : 3;
      const fLen = shambler ? 1.35 : screamer ? 1.1 : 1;
      const clawK = shambler ? 1.25 : screamer ? 1.15 : 1;
      for (let i = 0; i < fingerCount; i++) {
        const t = fingerCount === 4 ? (i - 1.5) / 1.65 : i - 1;
        const fg = new THREE.Group();
        fg.position.set(t * 0.052 * handScale, -0.065 * handScale, 0.012 * handScale);
        const spread = shambler || screamer ? 1.35 : 1;
        fg.rotation.set(0.38 + (i % 2) * 0.2, t * 0.25 * spread, -t * 0.18 * spread);
        hand.add(fg);
        const fs = handScale * (i === 1 ? 1.1 : 0.95);
        put(fg, 'finger', skin, 0, -(0.061 * fLen - 0.006) * handScale, 0, 0, 0, 0, fs, handScale * fLen, fs, false);
        put(
          fg,
          'claw',
          bone,
          0,
          (heavy ? -0.165 : -(0.122 * fLen + 0.013)) * handScale,
          0,
          Math.PI,
          0,
          0,
          handScale * (heavy ? 0.74 : 1),
          handScale * (heavy ? (i === fingerCount - 1 ? 1.55 : 1.38) : (i === fingerCount - 1 ? 1.15 : 0.95) * clawK),
          handScale * (heavy ? 0.74 : 1),
          false,
        );
      }
      return fore;
    };

    const foreL = buildArm(armL, -1, shambler, heavy ? 2.85 : bloater ? 1.32 : spitter ? 0.95 : shambler ? 0.93 : screamer ? 0.86 : 1.0, heavy ? 2.9 : bloater ? 1.25 : shambler ? 1.2 : 1);
    // runner: torn short sleeves on both upper arms (bare forearms)
    const foreR = buildArm(armR, 1, shambler, heavy ? 2.85 : bloater ? 1.28 : spitter ? 0.92 : shambler ? 0.91 : screamer ? 0.84 : 0.97, heavy ? 2.9 : bloater ? 1.25 : shambler ? 1.2 : 1);

    if (heavy) {
      // volley origins at each massive clawed hand
      for (const fore of [foreL, foreR]) {
        const mz = new THREE.Object3D();
        mz.position.set(0, -0.35 * heavyArmLen, 0.08);
        fore.add(mz);
        e.parts.muzzles.push(mz);
      }
      // ragged cloth straps wrapped around the right upper arm
      put(armR, 'rag', cloth, 0.0, -0.27 * heavyArmLen, 0.0, 0.1, 0.15, 0.12, 2.6, 0.5, 2.8, false);
      put(armR, 'rag', cloth, 0.0, -0.4 * heavyArmLen, 0.0, -0.08, -0.2, -0.1, 2.4, 0.45, 2.6, false);
    }

    // neck + skull-like head
    const head = new THREE.Group();
    head.position.set(0, heavy ? 0.72 : screamer ? 0.78 : bloater ? 0.56 : 0.7, heavy ? 0.11 : shambler ? 0.085 : bloater ? 0.1 : 0.03);
    if (bloater) head.scale.setScalar(0.78);
    if (screamer) head.scale.setScalar(0.9); // smaller skull on the tall lean frame
    if (spitter) head.scale.set(1.32, 1.05, 1.28); // fungal cap wider than the shoulders swallows the head
    torso.add(head);
    e.parts.head = head;
    // permanent seeded head tilt on an inner group (pose code drives head rotation every frame)
    const skull = new THREE.Group();
    skull.rotation.set((faceHash(e.phase, 4) - 0.5) * 0.14, (faceHash(e.phase, 5) - 0.5) * 0.32, (faceHash(e.phase, 6) - 0.5) * 0.26);
    head.add(skull);
    const hT = (k: number) => faceHash(e.phase, 20 + k);
    if (bloater) {
      // short fat neck stub: tiny head sunk between the shoulder humps
      put(torso, 'ball', skin, 0, 0.58, 0.06, 0.15, 0, 0, 0.15, 0.11, 0.14, false);
    } else {
      put(torso, 'ball', skin, 0, screamer ? 0.69 : 0.64, 0.05, 0.35, 0, 0, 0.09, screamer ? 0.18 : 0.13, 0.09, false);
    }
    const hs = heavy ? 0.95 : 1;
    put(skull, 'ball', skin, 0, 0.16, 0.07, 0.08, 0, 0.03, 0.19 * hs, 0.21 * hs, 0.2 * hs);
    put(skull, 'ball', skin, 0, 0.235, 0.155, 0.2, 0, 0, 0.155 * hs, 0.035, 0.055);
    put(skull, 'ball', skin, 0, 0.075, 0.16, 0.05, 0, 0, 0.13 * hs, 0.075, 0.13);
    // deep hollow black sockets + dead eyes: runner gets tiny milky pinpricks deep in the dark,
    // bloater keeps shrunken minimal eyes, rat king small readable eyes for crits;
    // clicker has no face and screamer is blind (its sockets are added below)
    if (!spitter && !screamer) {
      const sockK = shambler ? 1.14 : bloater ? 1.08 : heavy ? 1.02 : 1;
      const sockZ = (shambler ? 0.042 : 0.035) * 1.3;
      put(skull, 'ball', dark, -0.078, 0.178, 0.216, 0, 0, 0.12, (shambler ? 0.074 : 0.065) * hs * sockK, (shambler ? 0.064 : 0.05) * sockK, sockZ, false);
      put(skull, 'ball', dark, 0.085, 0.163, 0.206, 0, 0, -0.15, (shambler ? 0.068 : 0.06) * hs * sockK, (shambler ? 0.066 : 0.055) * sockK, sockZ, false);
      const eyeK = shambler ? 0.58 : bloater ? 0.55 : heavy ? 0.85 : 1;
      // eyeball sits at the dark socket face so only a tiny milky pinprick shows
      const eyeZL = 0.216 + sockZ - 0.008;
      const eyeZR = 0.206 + sockZ - 0.008;
      put(skull, 'ball', gm, -0.075, 0.175, eyeZL, 0, 0, 0, 0.03 * hs * eyeK, 0.022 * hs * eyeK, 0.016 * eyeK, false);
      put(skull, 'ball', gm, 0.086, 0.163, eyeZR, 0, 0, 0, 0.021 * hs * eyeK, 0.016 * hs * eyeK, 0.013 * eyeK, false);
    }
    // nose cavity
    put(skull, 'ball', dark, 0.005, 0.125, 0.255, 0, 0, 0, 0.022, 0.028, 0.022, false);
    // dark gore mouth interior: raw throat/cheek flesh behind a black gullet
    if (!spitter && !screamer && !heavy) {
      put(skull, 'ball', gore, 0, 0.05, 0.17, -0.1, 0, 0, 0.112 * hs, 0.07, 0.06, false);
    }
    if (!spitter && !screamer && !heavy) {
      put(skull, 'ball', dark, 0, 0.055, 0.19, -0.15, 0, 0, 0.102 * hs, shambler ? 0.095 : 0.06, 0.068, false);
    }
    // uneven upper teeth (runner & bloater; screamer, clicker and rat king supply their own rows)
    if (!spitter && !screamer && !heavy) {
      for (let i = 0; i < 5; i++) {
        const t = i - 2;
        const a = Math.abs(t);
        put(
          skull,
          'tooth',
          bone,
          t * 0.045 * hs + (hT(i + 1) - 0.5) * 0.012,
          0.072 + (hT(i + 8) - 0.5) * 0.01 - a * 0.004,
          0.25 - a * 0.008 + (hT(i + 15) - 0.5) * 0.006,
          Math.PI + 0.1 + (hT(i + 22) - 0.5) * 0.22,
          0,
          (hT(i + 29) - 0.5) * 0.3,
          hs,
          hs * (i === 0 ? 1.3 : 1) * (0.7 + hT(i + 36) * 0.8),
          hs,
          false,
        );
      }
      if (shambler) {
        // runner: extra crooked snaggle fang breaking the row
        const snag = hT(43) < 0.5 ? -1 : 1;
        put(skull, 'tooth', bone, snag * (0.09 + hT(44) * 0.02), 0.062, 0.23, Math.PI + 0.18, 0, snag * 0.22, 1.0, 1.5 + hT(45) * 0.75, 1.0, false);
      }
    }
    // hinged lower jaw, hung crooked and lower on one side
    const jaw = new THREE.Group();
    jaw.position.set((hT(46) - 0.5) * 0.06, 0.1 - 0.015 - hT(47) * 0.03, 0.02 + (hT(48) - 0.5) * 0.016);
    jaw.rotation.set(0.2, (hT(49) - 0.5) * 0.16, (hT(50) - 0.5) * 0.24);
    skull.add(jaw);
    e.parts.jaw = jaw;
    put(jaw, 'ball', skin, 0, -0.065, 0.14, 0.15, 0, 0.02, 0.125 * hs, 0.065, 0.12 * hs);
    put(jaw, 'ball', skin, 0, -0.115, 0.1, 0, 0, 0, 0.075 * hs, 0.05, 0.075, false);
    // dark gore throat inside the lower jaw
    put(jaw, 'ball', gore, 0, -0.02, 0.15, 0.15, 0, 0, 0.088 * hs, 0.032, 0.075, false);
    if (!spitter && !screamer && !heavy) {
      for (let i = 0; i < 4; i++) {
        if (i === 2 && !heavy) continue;
        put(
          jaw,
          'tooth',
          bone,
          (i - 1.5) * 0.05 * hs + (hT(i + 51) - 0.5) * 0.012,
          -0.035 + (hT(i + 58) - 0.5) * 0.008,
          0.225 - Math.abs(i - 1.5) * 0.008 + (hT(i + 65) - 0.5) * 0.008,
          0.12,
          0,
          (hT(i + 72) - 0.5) * 0.26,
          hs,
          hs * (0.75 + hT(i + 79) * 0.7),
          hs,
          false,
        );
      }
    }
    if (!heavy && !spitter && !screamer) {
      put(jaw, 'ball', gore, 0.02, -0.015, 0.17, 0.2, 0, 0.1, 0.045, 0.025, 0.09, false);
    }
    if (shambler) {
      // runner: gaunt bruised cheeks, heavy brow and lips under the bald scalp (flesh, not bone)
      put(skull, 'ball', gore, -0.098, 0.105, 0.205, 0.12, 0, 0.35, 0.036, 0.058, 0.032, false);
      put(skull, 'ball', gore, 0.1, 0.1, 0.198, 0.12, 0, -0.35, 0.032, 0.054, 0.03, false);
      put(skull, 'ball', skin, 0, 0.238, 0.13, 0.18, 0, 0, 0.165, 0.042, 0.075, false);
      put(skull, 'ball', skin, -0.095, 0.238, 0.14, 0.1, 0, 0.4, 0.075, 0.03, 0.06, false);
      put(skull, 'ball', skin, 0.095, 0.234, 0.14, 0.1, 0, -0.4, 0.075, 0.03, 0.06, false);
      put(skull, 'ball', gore, 0, 0.096, 0.235, 0.1, 0, 0, 0.095, 0.018, 0.042, false);
      put(jaw, 'ball', gore, 0, -0.04, 0.19, 0.1, 0, 0, 0.09, 0.016, 0.05, false);
    }

    if (spitter) {
      // gore throat under the bloom (the clicker no longer spits)
      put(skull, 'ball', gore, 0, -0.2, 0.07, 0, 0, 0, 0.15, 0.22, 0.13, false);
      put(skull, 'ball', skin, 0, -0.25, 0.06, 0, 0, 0, 0.18, 0.19, 0.15, false);
      // open maw under the cap edge: wide dark gullet, gore lips/jowls and uneven rows of teeth (no eyes/face)
      put(skull, 'ball', gore, 0, 0.062, 0.16, -0.1, 0, 0, 0.135, 0.085, 0.06, false);
      put(skull, 'ball', dark, 0, 0.048, 0.18, -0.12, 0, 0, 0.12, 0.08, 0.07, false);
      put(skull, 'ball', gore, 0, 0.112, 0.215, 0, 0, 0, 0.122, 0.026, 0.055, false);
      put(skull, 'ball', gore, -0.15, 0.07, 0.14, 0, 0, 0.15, 0.052, 0.092, 0.068, false);
      put(skull, 'ball', gore, 0.15, 0.07, 0.14, 0, 0, -0.15, 0.052, 0.092, 0.068, false);
      put(skull, 'ribBone', gore, -0.155, 0.125, 0.18, 0.05, 0, 0.1, 1.55, 1.55, 1.55, false);
      put(skull, 'ribBone', gore, 0.155, 0.125, 0.18, 0.05, 0, -0.1, 1.55, 1.55, 1.55, false);
      // uneven upper row: long canines, one seeded gap (missing front tooth), one crooked extra fang
      for (let i = 0; i < 5; i++) {
        if (i === 1 + Math.floor(hT(150) * 3)) continue;
        const t = i - 2;
        const a = Math.abs(t);
        put(
          skull,
          'tooth',
          bone,
          t * 0.038 + (hT(151 + i) - 0.5) * 0.01,
          0.072 + (hT(158 + i) - 0.5) * 0.01,
          0.252 - a * 0.008,
          Math.PI + 0.1 + (hT(165 + i) - 0.5) * 0.2,
          0,
          t * 0.14 + (hT(172 + i) - 0.5) * 0.2,
          1.05,
          (a === 2 ? 1.9 : 1.15) * (0.75 + hT(179 + i) * 0.6),
          1.05,
          false,
        );
      }
      put(skull, 'tooth', bone, -0.02, 0.062, 0.262, Math.PI + 0.1, 0, 0.16, 1.15, 1.75, 1.1, false);
      // uneven lower row + gore lip and jowls
      for (let i = 0; i < 5; i++) {
        const t = i - 2;
        const a = Math.abs(t);
        put(
          jaw,
          'tooth',
          bone,
          t * 0.034 + (hT(186 + i) - 0.5) * 0.009,
          -0.036 + (hT(193 + i) - 0.5) * 0.008,
          0.222 - a * 0.01,
          0.12 + (hT(200 + i) - 0.5) * 0.18,
          0,
          t * -0.12 + (hT(207 + i) - 0.5) * 0.2,
          1.02,
          (a === 2 ? 1.55 : 1.1) * (0.75 + hT(214 + i) * 0.6),
          1.02,
          false,
        );
      }
      put(jaw, 'ball', gore, 0, -0.018, 0.205, 0, 0, 0, 0.118, 0.028, 0.062, false);
      put(jaw, 'ball', gore, -0.115, -0.04, 0.13, 0, 0.3, 0.2, 0.045, 0.085, 0.07, false);
      put(jaw, 'ball', gore, 0.115, -0.04, 0.13, 0, -0.3, -0.2, 0.045, 0.085, 0.07, false);
      // cap overhang: gore hood rim above the maw + gill cones hanging under the wide cap edge
      put(skull, 'ball', gore, 0, 0.158, 0.215, 0.3, 0, 0, 0.21, 0.032, 0.075, false);
      put(skull, 'gill', fungus, -0.31, 0.13, 0.14, 0.15, 0, Math.PI - 0.22, 1.1, 0.85, 1.1, false);
      put(skull, 'gill', fungus, 0.31, 0.13, 0.14, 0.15, 0, Math.PI + 0.22, 1.1, 0.85, 1.1, false);
      const mouth = new THREE.Object3D();
      mouth.position.set(0, 0.02, 0.29);
      skull.add(mouth);
      e.parts.muzzles.push(mouth);
    }

    // legs with torn trousers, bare shins/feet and clawed toes
    for (const side of [-1, 1]) {
      const hip = new THREE.Group();
      hip.position.set(side * (heavy ? 0.3 : bloater ? 0.27 : 0.155), 0.92, 0);
      if (heavy) hip.rotation.z = side * 0.14;
      model.add(hip);
      const legThick = heavy ? 1.85 : bloater ? 1.32 : screamer ? 0.84 : shambler ? 0.92 : 0.95;
      const longPant = !shambler && side < 0;
      put(hip, 'thigh', heavy ? skin : pants, 0, -0.22, 0, 0, 0, side * -0.02, legThick, heavy ? 1.12 : bloater ? 0.94 : 1, legThick);
      if (heavy) {
        // dark ragged shorts cuff and torn hem over the top of each bare thigh
        put(hip, 'ball', cloth, 0, -0.05, 0.01, 0, 0, 0, 0.2, 0.13, 0.21, false);
        put(hip, 'rag', cloth, side * 0.04, -0.2, 0.1, 0.1, 0.2, side * 0.14, 1.5, 0.45, 0.95, false);
        put(hip, 'rag', cloth, -side * 0.03, -0.2, -0.1, -0.12, -0.2, -side * 0.12, 1.45, 0.42, 0.95, false);
      }
      if (!longPant) {
        put(hip, 'rag', cloth, side * 0.03, -0.4, 0.02, 0.12, 0, side * 0.12, 0.9, 0.45, 0.8, false);
      }
      const knee = new THREE.Group();
      knee.position.set(0, -0.45, 0);
      hip.add(knee);
      put(knee, 'ball', skin, 0, 0, 0.015, 0, 0, 0, 0.075 * legThick, 0.075, 0.075 * legThick, false);
      if (heavy && side > 0) {
        put(knee, 'spike', gore, 0, 0.02, 0.07, 0.5, 0, 0.2, 0.55, 0.45, 0.55, false);
      }
      if (heavy) {
        put(hip, 'spike', gore, side * 0.1, -0.16, 0.06, 0.1, 0, -side * 0.95, 0.75, 0.9, 0.42, false);
        put(knee, 'ribBone', gore, side * 0.06, 0.02, -0.02, 0.2, 0, -side * 0.8, 1.7, 1.4, 1.6, false);
      }
      const shinMat = longPant && !heavy ? pants : skin;
      put(knee, 'shin', shinMat, 0, -0.2, 0, 0, 0, 0, legThick * 0.95, bloater ? 0.88 : 1, legThick * 0.95);
      if (shambler) {
        // runner: torn dark trouser leg ending mid-shin over the bare shin
        put(knee, 'shin', pants, 0, -0.115, 0, 0, 0, 0, legThick * 1.03, 0.5, legThick * 1.03);
      }
      if (!longPant) {
        put(knee, 'rag', cloth, side * 0.02, -0.24, 0, 0.05, 0, side * 0.25, 0.75, 0.4, 0.9, false);
      }
      const shoe = !heavy && !shambler && side > 0;
      put(
        knee,
        'ball',
        shoe ? dark : skin,
        0,
        heavy ? -0.39 : -0.38,
        heavy ? 0.09 : 0.06,
        0.05,
        0,
        0,
        0.075 * legThick,
        heavy ? 0.07 : 0.052,
        (heavy ? 0.16 : 0.14) * legThick,
      );
      if (!shoe) {
        const toeCount = heavy ? 4 : 3;
        for (let t = 0; t < toeCount; t++) {
          const tx = t - (toeCount - 1) / 2;
          put(
            knee,
            'ball',
            skin,
            tx * 0.035 * legThick,
            heavy ? -0.4 : -0.395,
            0.17 * legThick,
            0,
            0,
            0,
            heavy ? 0.04 : 0.024,
            heavy ? 0.034 : 0.022,
            heavy ? 0.068 : 0.045,
            false,
          );
          if (heavy) {
            put(knee, 'claw', bone, tx * 0.036 * legThick, -0.405, 0.225 * legThick, Math.PI / 2 + 0.18, 0, 0, 0.85, 1.05, 0.85, false);
          }
        }
      }
      if (side < 0) {
        e.parts.legL = hip;
        e.parts.kneeL = knee;
      } else {
        e.parts.legR = hip;
        e.parts.kneeR = knee;
      }
    }

    // fungal tendrils at the neck and forearms (all variants except runner/clicker)
    const armLen = heavy ? heavyArmLen : screamer ? 1.22 : bloater ? 0.84 : 1;
    if (!shambler && !spitter && !screamer && !bloater) {
      put(torso, 'spike', gore, -0.09, 0.67, 0.0, -0.35, 0, -0.55, 0.3, 1.05, 0.3, false);
      put(torso, 'spike', gore, 0.09, 0.68, -0.02, -0.4, 0, 0.6, 0.26, 0.95, 0.26, false);
      for (const [fore, side] of [
        [foreL, -1],
        [foreR, 1],
      ] as Array<[THREE.Group, number]>) {
        put(fore, 'spike', gore, side * 0.06, -0.16 * armLen, 0.03, 0.35, 0, side * 0.55, 0.28, 1.05, 0.28, false);
        put(fore, 'spike', gore, side * -0.02, -0.25 * armLen, 0.04, -0.2, 0, side * -0.45, 0.22, 0.8, 0.22, false);
      }
    }

    if (spitter) {
      // brain/coral fungal bloom swallowing the whole head: two lumpy hemispheres (cream cores,
      // warm ochre rim lobes) over the cap base, split by a gore centre crease. The head group is
      // scaled wider than the shoulders so the overhanging cap swallows the face; maw hangs below.
      put(skull, 'capDome', fungus, 0, 0.25, 0.045, 0.12, 0, 0, 0.34, 0.22, 0.3);
      put(skull, 'ball', gore, 0, 0.16, 0.11, 0, 0, 0, 0.21, 0.045, 0.16, false);
      for (const side of [-1, 1]) {
        const o = side < 0 ? 0.012 : 0; // lopsided growth
        put(skull, 'ball', fungus, side * 0.155, 0.3 + o, 0.06, 0, 0, side * 0.12, 0.155, 0.165, 0.15);
        put(skull, 'ball', bone, side * 0.105, 0.28, 0.19, 0, 0, side * 0.1, 0.085, 0.115, 0.06, false);
        put(skull, 'ball', fungus, side * 0.18, 0.41 + o, 0.15, 0, 0, 0, 0.09, 0.1, 0.08);
        put(skull, 'ball', bone, side * 0.135, 0.47 + o, 0.055, 0, 0, 0, 0.095, 0.105, 0.085);
        put(skull, 'ball', fungus, side * 0.26, 0.425 + o, 0.045, 0, 0, 0, 0.09, 0.095, 0.08);
        put(skull, 'ball', fungus, side * 0.36, 0.32 + o, 0.03, 0, 0, 0, 0.085, 0.09, 0.08);
        put(skull, 'ball', bone, side * 0.345, 0.215 + o, 0.07, 0, 0, 0, 0.072, 0.07, 0.072);
        put(skull, 'ball', fungus, side * 0.24, 0.17 + o, 0.145, 0, 0, 0, 0.08, 0.068, 0.072);
        put(skull, 'ball', bone, side * 0.135, 0.56 + o, 0.035, 0, 0, 0, 0.06, 0.07, 0.06);
        put(skull, 'ball', fungus, side * 0.28, 0.27 + o, -0.07, 0, 0, 0, 0.085, 0.09, 0.075);
        put(skull, 'ball', fungus, side * 0.115, 0.3 + o, -0.095, 0, 0, 0, 0.13, 0.15, 0.11);
        put(skull, 'ball', bone, side * 0.17, 0.44 + o, -0.07, 0, 0, 0, 0.09, 0.1, 0.08);
      }
      // narrow gore folds splitting the hemispheres front and back + dull nodules in the folds
      put(skull, 'ball', gore, 0, 0.3, 0.195, 0, 0, 0, 0.014, 0.155, 0.06, false);
      put(skull, 'ball', gore, 0, 0.3, 0.03, 0, 0, 0, 0.014, 0.16, 0.12, false);
      put(skull, 'ball', boil, -0.1, 0.43, 0.185, 0, 0, 0, 0.028, 0.032, 0.024, false);
      put(skull, 'ball', boil, 0.11, 0.42, 0.19, 0, 0, 0, 0.026, 0.03, 0.022, false);
      put(skull, 'ball', boil, 0.02, 0.565, 0.095, 0, 0, 0, 0.026, 0.028, 0.024, false);
      put(skull, 'ball', boil, -0.285, 0.34, 0.08, 0, 0, 0, 0.024, 0.026, 0.022, false);
      // bile strands streaming from the maw and drooping off the lower jaw
      put(jaw, 'drip', this.slime, -0.075, -0.15, 0.19, 0.12, 0, 0.1, 1.6, 2.1, 1.6, false);
      put(jaw, 'drip', this.slime, -0.015, -0.165, 0.215, 0.05, 0, -0.05, 1.85, 2.6, 1.85, false);
      put(jaw, 'drip', this.slime, 0.055, -0.15, 0.2, -0.08, 0, -0.08, 1.45, 1.8, 1.45, false);
      put(jaw, 'ribBone', this.slime, 0.095, -0.175, 0.17, 0.1, 0, -0.15, 1.1, 1.9, 1.1, false);
      put(jaw, 'drip', this.slime, 0.115, -0.235, 0.155, 0.05, 0, 0.2, 1.05, 1.6, 1.05, false);
      put(jaw, 'ball', this.slime, -0.015, -0.31, 0.2, 0, 0, 0, 0.036, 0.046, 0.036, false);
      put(jaw, 'ball', this.slime, 0.06, -0.225, 0.19, 0, 0, 0.1, 0.03, 0.04, 0.03, false);
      put(skull, 'drip', this.slime, 0.02, -0.035, 0.262, 0.15, 0, 0, 1.4, 1.5, 1.4, false);
      put(skull, 'ball', this.slime, 0.035, -0.115, 0.268, 0, 0, 0, 0.03, 0.04, 0.03, false);
      // bile strands hanging from the overhanging cap rim
      put(skull, 'drip', this.slime, -0.27, 0.075, 0.19, 0.08, 0, 0.14, 1.25, 1.5, 1.25, false);
      put(skull, 'drip', this.slime, 0.26, 0.06, 0.185, 0.06, 0, -0.12, 1.15, 1.35, 1.15, false);
      // prominent fungal pustules clustered on both shoulders and upper back
      for (const side of [-1, 1]) {
        const o = side < 0 ? 0.02 : 0;
        put(torso, 'ball', fungus, side * 0.325, 0.645 + o, 0.01, 0, 0, side * 0.2, 0.075, 0.07, 0.072, false);
        put(torso, 'ball', fungus, side * 0.39, 0.57 + o, 0.02, 0, 0, side * 0.35, 0.052, 0.055, 0.052, false);
        put(torso, 'ball', skin, side * 0.27, 0.665 + o, -0.05, 0, 0, 0, 0.052, 0.05, 0.055, false);
        put(torso, 'ball', skin, side * 0.28, 0.62 + o, -0.135, 0, 0, 0, 0.055, 0.058, 0.055, false);
        put(torso, 'ball', boil, side * 0.36, 0.59 + o, 0.075, 0, 0, 0, 0.036, 0.034, 0.032, false);
        put(torso, 'ball', boil, side * 0.3, 0.69 + o, 0.03, 0, 0, 0, 0.028, 0.026, 0.026, false);
        put(torso, 'ball', boil, side * 0.2, 0.665 + o, -0.16, 0, 0, 0, 0.03, 0.028, 0.028, false);
      }
      put(torso, 'ball', fungus, 0, 0.67, -0.12, 0, 0, 0, 0.065, 0.06, 0.06, false);
      put(torso, 'ball', skin, -0.06, 0.6, -0.185, 0, 0, 0, 0.05, 0.055, 0.045, false);
      put(torso, 'ball', fungus, 0.08, 0.57, -0.185, 0, 0, 0, 0.052, 0.05, 0.048, false);
      put(torso, 'ball', boil, 0.02, 0.61, -0.195, 0, 0, 0, 0.035, 0.033, 0.03, false);
      put(torso, 'ball', boil, -0.1, 0.555, -0.19, 0, 0, 0, 0.028, 0.027, 0.026, false);
      // bile beading off the shoulder growths
      put(torso, 'drip', this.slime, 0.3, 0.6, 0.09, 0.1, 0, 0.18, 1.1, 1.2, 1.1, false);
      put(torso, 'ball', this.slime, 0.285, 0.52, 0.13, 0, 0, 0, 0.04, 0.05, 0.032, false);
      // Nure-onna: long dark wet hair spilling down the back and hanging beside the pale face
      put(skull, 'ball', cloth, 0, 0.08, -0.17, 0.12, 0, 0, 0.31, 0.4, 0.15, false);
      put(torso, 'ball', cloth, 0, 0.6, -0.17, 0.1, 0, 0, 0.25, 0.3, 0.11, false);
      for (const side of [-1, 1]) {
        put(skull, 'drip', cloth, side * 0.3, -0.08, -0.02, 0.1, 0, side * -0.16, 2.3, 2.4, 2.3, false);
        put(skull, 'drip', cloth, side * 0.25, -0.02, 0.12, 0.1, 0, side * -0.1, 1.7, 1.6, 1.7, false);
        put(skull, 'drip', cloth, side * 0.13, -0.06, -0.2, -0.12, 0, side * -0.06, 1.9, 2.8, 1.9, false);
      }
    } else if (screamer) {
      // blind skull face: hollow black sockets with no eyes, gaping void, full uneven bared teeth
      put(skull, 'ball', dark, -0.076, 0.176, 0.222, 0, 0, 0.12, 0.074, 0.064, 0.048, false);
      put(skull, 'ball', dark, 0.083, 0.166, 0.214, 0, 0, -0.15, 0.068, 0.066, 0.048, false);
      // deep gore-lined maw with a black throat behind the teeth so the scream reads as a void
      put(skull, 'ball', gore, 0, 0.04, 0.155, -0.15, 0, 0, 0.098, 0.118, 0.06, false);
      put(skull, 'ball', dark, 0, 0.04, 0.185, -0.15, 0, 0, 0.085, 0.105, 0.07, false);
      // full rows of bared uneven teeth in front of the maw (cream skull grin)
      for (let i = 0; i < 5; i++) {
        const t = i - 2;
        const a = Math.abs(t);
        put(
          skull,
          'tooth',
          bone,
          t * 0.031 + (hT(90 + i) - 0.5) * 0.009,
          0.071 + (hT(96 + i) - 0.5) * 0.008,
          0.274 - a * 0.004,
          Math.PI - 0.12 + (hT(102 + i) - 0.5) * 0.18,
          0,
          (hT(108 + i) - 0.5) * 0.28,
          1.2,
          (t === 0 ? 1.05 : 0.98) * (0.75 + hT(114 + i) * 0.75),
          1.1,
          false,
        );
        put(
          jaw,
          'tooth',
          bone,
          t * 0.026 + (hT(120 + i) - 0.5) * 0.008,
          -0.03 + (hT(126 + i) - 0.5) * 0.007,
          0.246 - a * 0.005,
          0.1,
          0,
          (hT(132 + i) - 0.5) * 0.26,
          1.1,
          (t === 0 ? 1.0 : 0.9) * (0.75 + hT(138 + i) * 0.65),
          1,
          false,
        );
      }
      // seeded snaggle fang breaking the upper row
      const snag = hT(144) < 0.5 ? -1 : 1;
      put(skull, 'tooth', bone, snag * 0.064, 0.06, 0.262, Math.PI - 0.05, 0, snag * 0.2, 1.35, 1.9 + hT(145) * 0.7, 1.25, false);
      // fleshy lips and swollen gums framing the bared teeth
      put(skull, 'ball', gore, 0, 0.09, 0.262, 0.08, 0, 0, 0.112, 0.02, 0.038, false);
      put(skull, 'ball', gore, -0.088, 0.055, 0.24, 0, 0, 0.3, 0.035, 0.06, 0.04, false);
      put(skull, 'ball', gore, 0.09, 0.052, 0.238, 0, 0, -0.3, 0.033, 0.058, 0.04, false);
      put(jaw, 'ball', gore, 0, -0.047, 0.222, 0.06, 0, 0, 0.095, 0.018, 0.038, false);
      // two small raw shoulder growths (no bone fans)
      put(torso, 'spike', gore, -0.27, 0.665, -0.03, -0.25, 0.1, -0.35, 0.34, 0.62, 0.3, false);
      put(torso, 'spike', gore, 0.275, 0.66, -0.04, -0.3, -0.1, 0.42, 0.3, 0.56, 0.28, false);
      // Karasu-tengu: long gold beak, vermilion brow mask and layered crow wings fanning off the shoulders
      put(skull, 'claw', boil, 0, 0.115, 0.225, Math.PI / 2 + 0.12, 0, 0, 2.1, 2.7, 2.1, false);
      put(skull, 'ball', cloth, 0, 0.228, 0.195, 0.3, 0, 0, 0.135, 0.034, 0.055, false);
      put(skull, 'ball', cloth, -0.082, 0.2, 0.208, 0.25, 0, 0.32, 0.06, 0.026, 0.04, false);
      put(skull, 'ball', cloth, 0.086, 0.196, 0.2, 0.25, 0, -0.32, 0.056, 0.024, 0.038, false);
      for (const side of [-1, 1]) {
        for (let i = 0; i < 4; i++) {
          const ang = 0.5 + i * 0.26;
          const len = 0.34 * (1.7 - i * 0.14);
          const rx = -0.3;
          const ry = side * 0.2;
          const rz = -side * ang;
          const bx = side * (0.27 + i * 0.03);
          const by = 0.62 - i * 0.06;
          const bz = -0.2 - i * 0.015;
          put(torso, 'spike', cloth, bx, by, bz, rx, ry, rz, 0.62, 1.7 - i * 0.14, 0.24, false);
          const tip = new THREE.Vector3(0, len * 0.82, 0).applyEuler(new THREE.Euler(rx, ry, rz));
          put(torso, 'ball', boil, bx + tip.x, by + tip.y, bz + tip.z, 0, 0, 0, 0.03, 0.045, 0.028, false);
        }
      }
    } else if (bloater) {
      // tiny head buried in fat: heavy overhanging brow, neck rolls, shrunken eyes in deep dark sockets
      put(skull, 'ball', skin, -0.085, 0.212, 0.232, 0, 0, -0.34, 0.088, 0.038, 0.052, false);
      put(skull, 'ball', skin, 0.088, 0.202, 0.226, 0, 0, 0.34, 0.084, 0.036, 0.05, false);
      put(skull, 'ball', skin, 0, -0.04, 0.03, 0, 0, 0, 0.15, 0.09, 0.14, false);
      // boil clusters over scalp, temples and jaw sides (+ a few bony nodules), face kept readable
      const headGrowths: Array<[number, number, number, number, number, THREE.Material]> = [
        [0.03, 0.34, 0.02, 0.062, 0.8, fungus],
        [-0.11, 0.31, 0.01, 0.045, 0.85, gore],
        [0.12, 0.285, -0.06, 0.05, 0.8, gore],
        [-0.05, 0.25, -0.13, 0.068, 0.75, fungus],
        [0.08, 0.2, -0.14, 0.05, 0.8, fungus],
        [-0.17, 0.245, 0.075, 0.042, 0.85, fungus],
        [0.168, 0.265, 0.06, 0.055, 0.8, fungus],
        [-0.145, 0.07, 0.155, 0.036, 0.85, gore],
        [0.148, 0.085, 0.15, 0.038, 0.85, fungus],
        [-0.08, 0.34, 0.05, 0.036, 0.85, fungus],
      ];
      for (const [gx, gy, gz, gs, sq, gmat] of headGrowths) {
        put(skull, 'ball', gmat, gx, gy, gz, 0, 0, 0, gs, gs * sq, gs * 0.8, false);
      }
      // slime pooled in the gaping maw + drool strung off the hung jaw
      put(skull, 'ball', this.slime, 0, 0.02, 0.235, 0, 0, 0, 0.065, 0.032, 0.038, false);
      put(jaw, 'drip', this.slime, -0.04, -0.11, 0.215, 0.05, 0, 0.12, 1.35, 1.7, 1.35, false);
      put(jaw, 'drip', this.slime, 0.045, -0.135, 0.2, -0.04, 0, -0.1, 1.05, 2.1, 1.05, false);
      // long slime strands running from the mouth down the chest and over the belly front
      const strand = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, th: number) => {
        const dy = y0 - y1;
        const dz = z1 - z0;
        const len = Math.hypot(dy, dz);
        put(torso, 'drip', this.slime, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, -Math.atan2(dz, dy), 0, 0, th, len / 0.196, th, false);
      };
      strand(-0.035, 0.6, 0.342, -0.038, 0.52, 0.335, 1.8);
      strand(-0.038, 0.52, 0.335, -0.04, 0.49, 0.405, 1.7);
      strand(-0.04, 0.49, 0.405, -0.043, 0.45, 0.49, 1.65);
      strand(-0.043, 0.45, 0.49, -0.046, 0.39, 0.57, 1.6);
      strand(-0.046, 0.39, 0.57, -0.05, 0.32, 0.625, 1.55);
      strand(-0.05, 0.32, 0.625, -0.052, 0.25, 0.662, 1.5);
      put(torso, 'ball', this.slime, -0.053, 0.23, 0.678, 0, 0, 0, 0.036, 0.058, 0.03, false);
      strand(0.03, 0.6, 0.342, 0.033, 0.52, 0.335, 1.6);
      strand(0.033, 0.52, 0.335, 0.036, 0.49, 0.41, 1.55);
      strand(0.036, 0.49, 0.41, 0.039, 0.45, 0.498, 1.5);
      strand(0.039, 0.45, 0.498, 0.042, 0.385, 0.58, 1.45);
      strand(0.042, 0.385, 0.58, 0.045, 0.33, 0.632, 1.4);
      put(torso, 'ball', this.slime, 0.045, 0.315, 0.638, 0, 0, 0, 0.03, 0.048, 0.026, false);
      // forearm pustules + slime drips
      for (const [fore, side] of [
        [foreL, -1],
        [foreR, 1],
      ] as Array<[THREE.Group, number]>) {
        put(fore, 'ball', boil, side * 0.05, -0.14, 0.055, 0, 0, 0, 0.04, 0.038, 0.03, false);
        put(fore, 'ball', gore, -side * 0.03, -0.26, 0.05, 0, 0, 0, 0.032, 0.032, 0.026, false);
        put(fore, 'ball', fungus, side * 0.065, -0.08, 0.02, 0, 0, 0, 0.05, 0.048, 0.038, false);
        put(fore, 'ball', fungus, -side * 0.06, -0.2, 0.03, 0, 0, 0, 0.045, 0.042, 0.034, false);
        put(fore, 'ball', boil, side * 0.01, -0.1, 0.07, 0, 0, 0, 0.032, 0.03, 0.024, false);
        put(fore, 'ball', gore, -side * 0.04, -0.22, 0.065, 0, 0, 0, 0.03, 0.03, 0.024, false);
        put(fore, 'drip', this.slime, side * 0.06, -0.34, 0.04, 0, 0, 0, 1.3, 0.85, 1.3, false);
        put(fore, 'drip', this.slime, -side * 0.04, -0.31, 0.02, 0, 0, 0, 1, 0.55, 1, false);
      }
      // Bake-danuki: rounded ears, dark eye mask and a fat banded tail curled up behind the belly
      for (const side of [-1, 1]) {
        put(skull, 'ball', skin, side * 0.135, 0.365, 0.02, 0, 0, side * -0.28, 0.062, 0.075, 0.05);
        put(skull, 'ball', dark, side * 0.138, 0.372, 0.042, 0, 0, side * -0.28, 0.036, 0.045, 0.028, false);
        put(skull, 'ball', dark, side * 0.092, 0.168, 0.232, 0, 0, side * 0.28, 0.108, 0.073, 0.03, false);
      }
      put(torso, 'ball', skin, 0, 0.12, -0.44, -0.25, 0, 0, 0.15, 0.16, 0.22);
      put(torso, 'ball', dark, 0, 0.2, -0.58, -0.35, 0, 0, 0.145, 0.13, 0.11, false);
      put(torso, 'ball', skin, 0, 0.27, -0.68, -0.4, 0, 0, 0.14, 0.125, 0.12, false);
      put(torso, 'ball', dark, 0, 0.34, -0.78, -0.45, 0, 0, 0.135, 0.115, 0.1, false);
      put(torso, 'ball', boil, 0, 0.4, -0.87, -0.5, 0, 0, 0.12, 0.11, 0.13, false);
    } else if (heavy) {
      // rat king: small crowded roaring skull head framed by a jagged bone crown and spiked shoulders
      head.scale.setScalar(1.16);
      put(torso, 'ball', skin, 0, 0.66, 0.04, 0.1, 0, 0, 0.16, 0.17, 0.15, false);
      // heavy flesh brow, cheekbones and forehead plates framing the eyes
      put(skull, 'ball', skin, 0, 0.315, 0.105, 0.3, 0, 0, 0.09, 0.04, 0.075, false);
      put(skull, 'ball', skin, -0.08, 0.24, 0.2, 0.15, 0.1, -0.24, 0.1, 0.032, 0.06, false);
      put(skull, 'ball', skin, 0.085, 0.233, 0.19, 0.15, -0.1, 0.22, 0.092, 0.03, 0.058, false);
      put(skull, 'ball', gore, 0, 0.215, 0.225, 0.1, 0, 0.05, 0.035, 0.045, 0.045, false);
      put(skull, 'ball', skin, -0.115, 0.112, 0.19, 0, 0.15, 0.22, 0.06, 0.036, 0.065, false);
      put(skull, 'ball', skin, 0.118, 0.108, 0.185, 0, -0.15, -0.22, 0.058, 0.034, 0.062, false);
      put(skull, 'ball', dark, 0.005, 0.125, 0.25, 0, 0, 0, 0.03, 0.036, 0.03, false);
      // gaping roaring maw: raw gore lining around a deep black gullet with long uneven fangs
      put(skull, 'ball', gore, 0, 0.015, 0.145, 0.1, 0, 0, 0.15, 0.17, 0.06, false);
      put(skull, 'ball', dark, 0, 0.01, 0.13, 0.1, 0, 0, 0.132, 0.155, 0.1, false);
      for (let i = 0; i < 4; i++) {
        const t = i - 1.5;
        put(
          skull,
          'tooth',
          bone,
          t * 0.045 + (hT(230 + i) - 0.5) * 0.01,
          0.075 + (hT(236 + i) - 0.5) * 0.01,
          0.268,
          Math.PI + 0.1 + (hT(242 + i) - 0.5) * 0.18,
          0,
          (hT(248 + i) - 0.5) * 0.26,
          1.3,
          1.35 * (0.75 + hT(254 + i) * 0.6),
          1.3,
          false,
        );
      }
      put(skull, 'tooth', bone, -0.12 + (hT(260) - 0.5) * 0.01, 0.045, 0.245, Math.PI + 0.16, 0, 0.14, 1.6, 2.3 + hT(261) * 0.5, 1.5, false);
      put(skull, 'tooth', bone, 0.12 + (hT(262) - 0.5) * 0.01, 0.045, 0.245, Math.PI + 0.16, 0, -0.14, 1.6, 2.3 + hT(263) * 0.5, 1.5, false);
      put(skull, 'tooth', bone, -0.1, 0.06, 0.252, Math.PI + 0.12, 0, 0.06, 1.15, 1.25 * (0.8 + hT(264) * 0.5), 1.15, false);
      put(skull, 'tooth', bone, 0.1, 0.06, 0.252, Math.PI + 0.12, 0, -0.06, 1.15, 1.25 * (0.8 + hT(265) * 0.5), 1.15, false);
      // asymmetric extra tusk jutting from one corner of the maw
      const tusk = hT(266) < 0.5 ? -1 : 1;
      put(skull, 'tooth', bone, tusk * 0.146, 0.082, 0.232, Math.PI + 0.2, 0, tusk * 0.26, 1.45, 1.9 + hT(267) * 0.8, 1.4, false);
      // broad lower jaw with fangs and tongue
      put(jaw, 'ball', skin, -0.08, -0.06, 0.115, 0, 0, 0.12, 0.075, 0.062, 0.105, false);
      put(jaw, 'ball', skin, 0.08, -0.06, 0.115, 0, 0, -0.12, 0.075, 0.062, 0.105, false);
      put(jaw, 'ball', skin, 0, -0.078, 0.2, 0.1, 0, 0, 0.105, 0.045, 0.075, false);
      put(jaw, 'ball', gore, 0, -0.025, 0.15, 0.25, 0, 0, 0.06, 0.028, 0.085, false);
      for (let i = 0; i < 4; i++) {
        const t = i - 1.5;
        put(
          jaw,
          'tooth',
          bone,
          t * 0.035 + (hT(270 + i) - 0.5) * 0.008,
          -0.045 + (hT(276 + i) - 0.5) * 0.008,
          0.26,
          0.12,
          0,
          (hT(282 + i) - 0.5) * 0.24,
          1.22,
          1.25 * (0.75 + hT(288 + i) * 0.6),
          1.22,
          false,
        );
      }
      put(jaw, 'tooth', bone, -0.098, -0.035, 0.238, 0.16, 0, 0.12, 1.45, 1.9 + hT(292) * 0.5, 1.35, false);
      put(jaw, 'tooth', bone, 0.098, -0.035, 0.238, 0.16, 0, -0.12, 1.45, 1.9 + hT(293) * 0.5, 1.35, false);
      // horns sprouting from the skull temples + a seeded third stub crowding the crown
      put(skull, 'spike', bone, -0.14, 0.28, 0.03, -0.45, 0.1, 0.72, 0.68, 1.35, 0.42, false);
      put(skull, 'spike', bone, 0.15, 0.27, 0.02, -0.48, -0.1, -0.78, 0.62, 1.2, 0.4, false);
      const hornSide = hT(294) < 0.5 ? -1 : 1;
      put(skull, 'spike', bone, hornSide * 0.085, 0.35, -0.03, -0.3, 0, hornSide * 0.34, 0.44, 0.85, 0.32, false);
      // jagged bone crown fanning tall and wide behind the skull
      put(torso, 'spike', bone, 0.03, 0.94, -0.2, -0.35, 0, 0.04, 1.05, 2.9, 0.62, false);
      put(torso, 'spike', bone, -0.22, 0.92, -0.12, -0.3, 0, 0.42, 0.9, 2.35, 0.54, false);
      put(torso, 'spike', bone, 0.24, 0.9, -0.13, -0.34, 0, -0.46, 0.88, 2.15, 0.52, false);
      put(torso, 'spike', bone, -0.38, 0.84, -0.14, -0.26, 0, 0.85, 0.98, 2.15, 0.58, false);
      put(torso, 'spike', bone, 0.41, 0.82, -0.14, -0.28, 0, -0.88, 0.9, 2.0, 0.54, false);
      put(torso, 'spike', bone, -0.5, 0.76, -0.16, -0.2, 0, 1.1, 0.8, 1.65, 0.48, false);
      put(torso, 'spike', bone, 0.5, 0.74, -0.17, -0.24, 0, -1.05, 0.72, 1.5, 0.44, false);
      // collar and upper-back mane of raw sinew sweeping back
      put(torso, 'spike', gore, -0.12, 0.76, -0.3, -0.9, 0, 0.3, 0.72, 1.75, 0.46, false);
      put(torso, 'spike', gore, 0.14, 0.74, -0.31, -1.0, 0, -0.35, 0.68, 1.6, 0.44, false);
      put(torso, 'spike', gore, -0.34, 0.68, -0.25, -0.85, 0, 0.6, 0.68, 1.5, 0.42, false);
      put(torso, 'spike', gore, 0.36, 0.66, -0.26, -0.9, 0, -0.62, 0.62, 1.35, 0.38, false);
      put(torso, 'spike', gore, 0.02, 0.54, -0.37, -1.05, 0, 0.05, 0.72, 1.35, 0.42, false);
      put(torso, 'spike', gore, -0.2, 0.48, -0.33, -0.95, 0, 0.45, 0.62, 1.15, 0.38, false);
      put(torso, 'spike', gore, 0.22, 0.5, -0.33, -0.98, 0, -0.48, 0.6, 1.12, 0.36, false);
      put(torso, 'spike', gore, 0, 0.34, -0.33, -1.15, 0, 0, 0.58, 1.0, 0.36, false);
      // shoulder growths
      put(torso, 'spike', gore, armLx - 0.01, armLy + 0.14, -0.02, -0.22, 0, 0.5, 0.7, 1.3, 0.44, false);
      put(torso, 'spike', gore, armLx - 0.12, armLy + 0.03, 0.02, -0.15, 0, 0.92, 0.58, 1.0, 0.38, false);
      put(torso, 'spike', gore, armLx + 0.06, armLy + 0.07, 0.15, 0.2, 0, 0.55, 0.5, 0.85, 0.34, false);
      put(torso, 'spike', gore, armRx + 0.01, armRy + 0.18, -0.02, -0.25, 0, -0.5, 0.66, 1.2, 0.42, false);
      put(torso, 'spike', gore, armRx + 0.11, armRy + 0.06, 0.02, -0.18, 0, -0.95, 0.55, 0.92, 0.36, false);
      put(torso, 'spike', gore, armRx - 0.06, armRy + 0.1, 0.16, 0.15, 0, -0.6, 0.46, 0.78, 0.32, false);
      // asymmetric fused growth lumps and exposed sinew on shoulder, back and hip
      put(torso, 'ball', skin, armLx - 0.02, armLy + 0.06, -0.16, 0.15, 0, 0.2, 0.2, 0.18, 0.17, false);
      put(torso, 'ball', gore, armLx - 0.04, armLy + 0.02, 0.16, 0, 0, 0.25, 0.12, 0.15, 0.07, false);
      put(torso, 'ball', skin, armRx - 0.15, armRy + 0.08, -0.26, 0.15, 0, -0.15, 0.18, 0.2, 0.16, false);
      put(torso, 'ball', gore, armRx + 0.02, armRy + 0.04, 0.17, 0, 0, -0.25, 0.1, 0.13, 0.06, false);
      put(torso, 'ribBone', gore, armRx - 0.18, armRy + 0.1, -0.26, -0.5, -0.2, -0.6, 2.0, 1.5, 1.8, false);
      put(torso, 'ball', skin, -0.37, 0.14, -0.02, 0, 0, 0.15, 0.16, 0.19, 0.18, false);
      put(torso, 'spike', gore, -0.43, 0.18, 0.02, -0.1, 0, 1.15, 0.65, 0.85, 0.4, false);
      put(torso, 'ball', gore, -0.45, 0.08, 0.05, 0, 0, 0.15, 0.08, 0.1, 0.08, false);
      put(torso, 'ribBone', gore, -0.3, 0.14, 0.12, -0.1, 0.45, 0.75, 1.5, 1.25, 1.3, false);
      // raw sinew spurs along the massive forearms
      for (const [fore, side] of [
        [foreL, -1],
        [foreR, 1],
      ] as Array<[THREE.Group, number]>) {
        put(fore, 'spike', gore, side * 0.13, -0.07 * armLen, -0.04, -0.5, 0, -side * 1.15, 0.8, 1.5, 0.48, false);
        put(fore, 'spike', gore, side * 0.14, -0.2 * armLen, -0.03, -0.4, 0, -side * 1.25, 0.7, 1.32, 0.44, false);
        put(fore, 'spike', gore, side * 0.11, -0.32 * armLen, -0.01, -0.25, 0, -side * 1.1, 0.6, 1.08, 0.38, false);
      }
      // Shuten-oni: huge gold prayer-bead necklace across the chest and a studded kanabo slung on the back
      for (let i = 0; i < 9; i++) {
        const t = i / 8;
        const bx = (t - 0.5) * 1.02;
        put(torso, 'ball', boil, bx, 0.62 - Math.sin(t * Math.PI) * 0.34, 0.44 - bx * bx * 0.24, 0, 0, 0, 0.062, 0.062, 0.062, false);
      }
      put(torso, 'cyl', dark, 0.12, 0.52, -0.62, 0, 0, 0.5, 0.085, 1.75, 0.085);
      put(torso, 'ball', boil, -0.3, 1.29, -0.62, 0, 0, 0, 0.1, 0.075, 0.1, false);
      for (let i = 0; i < 4; i++) {
        const t = -0.6 + i * 0.4;
        for (const side of [-1, 1]) {
          put(
            torso,
            'ball',
            boil,
            0.12 - 0.479 * t + side * 0.061,
            0.52 + 0.878 * t + side * 0.034,
            -0.7,
            0,
            0,
            0,
            0.038,
            0.038,
            0.03,
            false,
          );
        }
      }
    } else if (shambler) {
      // runner: no fungal growths — bald skull, clean shoulders; ragged torn shirt sleeve hems only
      for (const [arm, side] of [
        [armL, -1],
        [armR, 1],
      ] as Array<[THREE.Group, number]>) {
        put(arm, 'rag', cloth, side * 0.055, -0.26, 0.02, 0.12, 0.25, side * 0.55, 0.6, 0.46, 0.85, false);
        put(arm, 'rag', cloth, -side * 0.01, -0.31, -0.035, -0.1, 0.4, side * 0.2, 0.55, 0.36, 0.8, false);
      }
      // Chochin-obake: lacquered lantern caps top and bottom, vertical ribs, a gold ember in the maw and a hanging tassel
      put(skull, 'cyl', dark, 0, 0.378, 0.07, 0, 0, 0, 0.205, 0.04, 0.205);
      put(skull, 'cyl', dark, 0, -0.06, 0.07, 0, 0, 0, 0.185, 0.035, 0.185);
      put(skull, 'ball', boil, 0, 0.41, 0.07, 0, 0, 0, 0.045, 0.03, 0.045, false);
      for (const side of [-1, 1]) {
        put(skull, 'cyl', dark, side * 0.197, 0.16, 0.07, 0, 0, 0, 0.011, 0.4, 0.011, false);
        put(skull, 'cyl', dark, side * 0.14, 0.16, -0.055, 0, 0, 0, 0.011, 0.4, 0.011, false);
      }
      put(skull, 'ball', boil, 0, 0.035, 0.245, 0, 0, 0, 0.045, 0.036, 0.02, false);
      put(skull, 'cyl', boil, 0, -0.17, -0.02, 0, 0, 0, 0.01, 0.16, 0.01, false);
      put(skull, 'ball', boil, 0, -0.26, -0.02, 0, 0, 0, 0.03, 0.05, 0.03, false);
    }

    // Pale dead faces catching the light (lantern spirits and nure-onna only; other yokai keep species colour).
    if (!screamer && !bloater && !heavy) {
      head.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && m.material === skin) m.material = this.face;
      });
    }

    // hit spheres (base units * scale)
    e.bodyY = (bloater ? 1.06 : 1.08) * s;
    e.bodyR = (heavy ? 0.9 : screamer ? 0.68 : bloater ? 0.92 : 0.74) * s;
    // crit sphere synced to the rebuilt head positions/scales (face centre per kind)
    e.critY = (heavy ? 1.86 : screamer ? 1.94 : bloater ? 1.66 : spitter ? 1.86 : shambler ? 1.8 : 1.95) * s;
    e.critR = (heavy ? 0.34 : spitter ? 0.44 : bloater ? 0.24 : shambler ? 0.31 : 0.28) * s;
    e.critFwd = (heavy ? 0.44 : bloater ? 0.32 : shambler ? 0.42 : spitter ? 0.34 : screamer ? 0.3 : 0.14) * s;
    e.radius = (heavy ? 1.05 : screamer ? 0.58 : bloater ? 0.78 : 0.62) * s;

    // charge glow anchor: brute fist, spitter throat/mouth, others head
    const anchor = e.parts.muzzles[0] ?? head;
    e.chargeSprite.position.set(0, 0, 0);
    anchor.add(e.chargeSprite);
    e.chargeSprite.scale.setScalar(heavy ? 2.7 : 1.4);

    // Ink outlines on the main masses only (limbs excluded to save draw calls).
    this.addMassOutlines(torso);

    // Update matrix so muzzle world positions are valid right away.
    g.updateMatrixWorld(true);
  }

  // ------------------------------------------------------------------ combat API

  raycast(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number, exclude?: Set<Enemy>): { enemy: Enemy; t: number; crit: boolean; point: THREE.Vector3 } | null {
    let bestT = maxDist;
    let bestEnemy: Enemy | null = null;
    let bestCrit = false;
    for (const e of this.enemies) {
      if (e.state === 'dying' || e.state === 'spawning') continue;
      if (exclude && exclude.has(e)) continue;
      const baseY = e.hitBaseY + walkHeight(e.pos.x, e.pos.z);
      const body = this.tmpA.set(e.pos.x, baseY + e.bodyY, e.pos.z);
      const tb = raySphere(origin, dir, body, e.bodyR);
      const crit = this.tmpB.set(
        e.pos.x + Math.sin(e.yaw) * e.critFwd,
        baseY + e.critY,
        e.pos.z + Math.cos(e.yaw) * e.critFwd,
      );
      const tc = raySphere(origin, dir, crit, e.critR);
      let t = -1;
      let isCrit = false;
      if (tc > 0 && (tb < 0 || tc <= tb + 0.9)) {
        t = tc;
        isCrit = true;
      } else if (tb > 0) {
        t = tb;
      }
      if (t > 0 && t < bestT) {
        bestT = t;
        bestEnemy = e;
        bestCrit = isCrit;
      }
    }
    if (!bestEnemy) return null;
    const point = new THREE.Vector3().copy(origin).addScaledVector(dir, bestT);
    return { enemy: bestEnemy, t: bestT, crit: bestCrit, point };
  }

  /** Broadcast a noise source; blind clickers and shamblers navigate toward it. */
  hearNoise(x: number, z: number, radius: number): void {
    const r2 = radius * radius;
    for (const e of this.enemies) {
      if (e.state === 'dying') continue;
      const dx = e.pos.x - x;
      const dz = e.pos.z - z;
      if (dx * dx + dz * dz <= r2) {
        e.lastNoiseX = x;
        e.lastNoiseZ = z;
        e.noiseT = 6;
      }
    }
  }

  damage(e: Enemy, amount: number, crit: boolean, source: DamageSource = 'gun', silent = false): boolean {
    if (e.state === 'dying' || e.state === 'spawning') return false;
    // Bloater fungal plates absorb body shots; crits (headshots) bypass the armor.
    if (e.kind === 'bloater' && !crit) amount *= 0.4;
    e.hp -= amount;
    if (!silent) {
      e.flash = 1;
      // red blood spray on every hit (and a sickly puff for the bloater)
      const hitY = e.hitBaseY + walkHeight(e.pos.x, e.pos.z) + (crit ? e.critY : e.bodyY);
      this.effects.burst(this.tmpA.set(e.pos.x, hitY, e.pos.z), this.bloodColor, crit ? 14 : 8, {
        speed: crit ? 4.2 : 3.0,
        up: 0.45,
        life: 0.5,
        size: 0.095,
        gravity: 12,
        drag: 2.4,
        radius: 0.12,
      });
      if (e.kind === 'bloater') {
        // small sickly spore puff on every hit (visual only)
        this.effects.explode(this.tmpA.set(e.pos.x, walkHeight(e.pos.x, e.pos.z) + 1.05 * e.modelScale, e.pos.z), 0.24, this.sporeColor, false);
      }
      // small knockback from the hit
      if (e.kind !== 'brute') {
        e.vel.x *= 0.86;
        e.vel.z *= 0.86;
      }
    } else if (isElementSource(source) && e.hp > 0) {
      // Silent elemental damage (burn / molten ticks): light pop, no squash or knockback.
      this.applyElementTick(e, source);
    }
    if (e.hp <= 0) {
      this.kill(e, crit, source);
    }
    return true;
  }

  /** Apply one elemental power hit: statuses/combo bonus, damage, and burning-wind spread. */
  hitElement(
    e: Enemy,
    amount: number,
    element: ElementId,
    slot: PowerSlot,
    opts: { crit?: boolean; silent?: boolean } = {},
  ): ElementHitOutcome {
    const wasBurning = e.statuses.burning > 0;
    const result = applyHit(e.statuses, element, slot, { boss: e.kind === 'brute' });
    const total = (amount + result.bonus) * result.damageMul;
    const hit = this.damage(e, total, opts.crit ?? false, element, opts.silent ?? false);
    const spread = element === 'wind' && wasBurning;
    if (spread) {
      const radius = COMBOS.burningWind.spreadRadius;
      for (const o of this.enemies) {
        if (o === e || o.state !== 'active') continue;
        if (Math.hypot(o.pos.x - e.pos.x, o.pos.z - e.pos.z) > radius) continue;
        o.statuses.wet = 0;
        o.statuses.burning = ELEMENTS.fire.statusTime;
        o.statuses.burnDps = ELEMENT_RULES.BURN_DPS * COMBOS.burningWind.burnMul;
        o.statuses.burnAcc = 0;
      }
      const gy = walkHeight(e.pos.x, e.pos.z);
      this.effects.burst(this.tmpA.set(e.pos.x, gy + 1.0, e.pos.z), this.emberColor, 10, {
        speed: 3.2,
        up: 0.6,
        life: 0.45,
        size: 0.08,
        gravity: -1.5,
        drag: 2,
        radius: 0.4,
      });
      this.effects.ring(this.tmpB.set(e.pos.x, gy + 0.08, e.pos.z), this.emberColor, {
        from: 0.3,
        to: radius,
        life: 0.35,
        strength: 0.8,
      });
    }
    if (hit && !opts.silent && e.state === 'active') {
      const combo = result.added.length > 0 || result.removed.length > 0 || result.bonus > 0;
      this.applyElementHitFeedback(e, element, slot, { crit: opts.crit, combo });
    }
    return {
      hit,
      damage: total,
      killed: e.state === 'dying',
      damageMul: result.damageMul,
      bonus: result.bonus,
      added: result.added,
      removed: result.removed,
      spread,
    };
  }

  /** Active enemies inside a forward horizontal cone, respecting wall/pillar cover. */
  queryCone(px: number, pz: number, yaw: number, range: number, arcDeg: number, out: Enemy[]): Enemy[] {
    out.length = 0;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const cosArc = Math.cos((arcDeg * Math.PI) / 360);
    for (const e of this.enemies) {
      if (e.state !== 'active') continue;
      const dx = e.pos.x - px;
      const dz = e.pos.z - pz;
      const d = Math.hypot(dx, dz);
      if (d > range + e.radius) continue;
      if (d > 0.001) {
        const dot = (dx * fx + dz * fz) / d;
        if (dot < cosArc) continue;
      }
      if (segmentBlocked(px, pz, e.pos.x, e.pos.z, 0.2)) continue;
      out.push(e);
    }
    return out;
  }

  /** Active enemies within a 2D radius, optionally requiring clear line of sight from a point. */
  queryRadius(x: number, z: number, radius: number, out: Enemy[], opts?: { fromX?: number; fromZ?: number }): Enemy[] {
    out.length = 0;
    const fromX = opts?.fromX;
    const fromZ = opts?.fromZ;
    const hasFrom = fromX !== undefined && fromZ !== undefined;
    for (const e of this.enemies) {
      if (e.state !== 'active') continue;
      const dx = e.pos.x - x;
      const dz = e.pos.z - z;
      const rr = radius + e.radius;
      if (dx * dx + dz * dz > rr * rr) continue;
      if (hasFrom && segmentBlocked(fromX, fromZ, e.pos.x, e.pos.z, 0.2)) continue;
      out.push(e);
    }
    return out;
  }

  /** Impulse knockback away from a point/direction. Shuten-oni is immovable. */
  knockback(e: Enemy, dx: number, dz: number, force: number): void {
    if (e.state !== 'active' || e.kind === 'brute') return;
    const len = Math.hypot(dx, dz);
    if (len < 1e-6 || force <= 0) return;
    e.vel.x += (dx / len) * force;
    e.vel.z += (dz / len) * force;
  }

  /**
   * Presentation feedback for one elemental hit: pooled element burst at the
   * impact point, white-hot model pop, squash, visual hop/tumble, a small
   * knock nudge and a throttled hit-stop + directional camera nudge.
   * Statuses, freeze resistance and burn spread stay untouched.
   */
  private applyElementHitFeedback(
    e: Enemy,
    element: ElementId,
    slot: PowerSlot,
    opts: { crit?: boolean; combo?: boolean } = {},
  ): void {
    const plan = hitFeedbackPlan(slot, {
      crit: opts.crit,
      combo: opts.combo,
      boss: e.kind === 'brute',
    });
    const tint = hitTint(element);
    e.hitFlash = 1;
    e.hitFlashDecay = 1 / Math.max(0.04, plan.flashTime);
    e.hitTintR = tint[0];
    e.hitTintG = tint[1];
    e.hitTintB = tint[2];
    if (plan.squash > 0) {
      e.hitSquash = plan.squash;
      e.hitSquashTime = plan.squashTime;
      e.hitSquashT = plan.squashTime;
    }
    if (plan.hop > 0) {
      e.hitHopV = Math.max(e.hitHopV, plan.hop);
      e.hitTumble = plan.tumble * (Math.random() < 0.5 ? -1 : 1);
      e.hitTumbleTime = plan.tumbleTime;
      e.hitTumbleT = plan.tumbleTime;
    }
    const dx = e.pos.x - this.playerPos.x;
    const dz = e.pos.z - this.playerPos.z;
    const len = Math.hypot(dx, dz) || 1;
    const nx = dx / len;
    const nz = dz / len;
    const gy = walkHeight(e.pos.x, e.pos.z);
    const hitY = e.hitBaseY + gy + e.bodyY + rand(-0.12, 0.12) * e.bodyR;
    const at = this.tmpA.set(e.pos.x + nx * e.bodyR * 0.35, hitY, e.pos.z + nz * e.bodyR * 0.35);
    this.effects.elementHit(at, element, { weight: plan.weight, crit: opts.crit, combo: opts.combo });
    if (plan.knock > 0 && !isFrozen(e.statuses)) this.knockback(e, nx, nz, plan.knock);
    this.pushImpactFrame(nx, nz, plan.hitStop, plan.cameraNudge);
  }

  /** Lightweight element-tinted tick feedback for silent DoT damage. */
  private applyElementTick(e: Enemy, element: ElementId): void {
    if (e.state !== 'active') return;
    const tint = hitTint(element);
    e.hitFlash = Math.max(e.hitFlash, 0.45);
    e.hitFlashDecay = 1 / 0.09;
    e.hitTintR = tint[0];
    e.hitTintG = tint[1];
    e.hitTintB = tint[2];
    if (e.hitTickT > 0) return;
    e.hitTickT = 0.22;
    const gy = walkHeight(e.pos.x, e.pos.z);
    this.effects.elementTick(this.tmpA.set(e.pos.x, gy + e.hitBaseY + e.bodyY + e.bodyR * 0.4, e.pos.z), element);
  }

  /** Throttled hit-stop + directional camera nudge toward the struck target. */
  private pushImpactFrame(nx: number, nz: number, hitStop: number, nudge: number): void {
    if (this.hitStopGate > 0) return;
    if (hitStop <= 0 && nudge <= 0) return;
    this.hitStopGate = HIT_FEEDBACK.NUDGE_GATE;
    if (hitStop > 0) {
      if (this.host.hitStop) this.host.hitStop(hitStop);
      else this.host.shake(hitStop * 1.1);
    }
    if (nudge > 0) {
      if (this.host.nudgeCamera) this.host.nudgeCamera(nx, nz, nudge);
      else this.host.shake(nudge * 0.5);
    }
  }

  private updateStatusVisual(e: Enemy, elapsed: number): void {
    const sprite = e.statusSprite;
    if (!sprite) return;
    const s = e.statuses;
    const st: StatusId | null =
      s.frozen > 0
        ? 'frozen'
        : s.burning > 0
          ? 'burning'
          : s.mud > 0
            ? 'mud'
            : s.wet > 0
              ? 'wet'
              : s.staggered > 0
                ? 'staggered'
                : s.airborne > 0
                  ? 'airborne'
                  : null;
    if (!st || e.state !== 'active') {
      if (sprite.visible) sprite.visible = false;
      return;
    }
    sprite.visible = true;
    const mat = this.statusMats[st];
    if (sprite.material !== mat) sprite.material = mat;
    sprite.position.set(0, e.bodyY + e.bodyR + 0.45 * e.modelScale, 0);
    const pulse = 1 + Math.sin(elapsed * (st === 'burning' ? 9 : 5) + e.phase) * 0.12;
    sprite.scale.setScalar((e.kind === 'brute' ? 2.1 : 1.15) * pulse * Math.max(0.85, e.modelScale));
  }

  /** Player melee shove: wide arc in front, light damage, knockback and stagger. */
  meleeShove(px: number, pz: number, yaw: number, range = 2.2, arcDeg = 120, damage = 15): number {
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const cosArc = Math.cos((arcDeg * Math.PI) / 360);
    let hits = 0;
    for (const e of this.enemies) {
      if (e.state !== 'active') continue;
      const dx = e.pos.x - px;
      const dz = e.pos.z - pz;
      const d = Math.hypot(dx, dz);
      if (d > range + e.radius) continue;
      if (d > 0.001) {
        const dot = (dx * fx + dz * fz) / d;
        if (dot < cosArc) continue;
      }
      const nx = d > 0.001 ? dx / d : fx;
      const nz = d > 0.001 ? dz / d : fz;
      if (!this.damage(e, damage, false, 'shove')) continue;
      hits++;
      const kb = e.kind === 'brute' ? 2.2 : e.kind === 'bloater' ? 4.5 : 7.5;
      e.vel.x += nx * kb;
      e.vel.z += nz * kb;
      e.stunnedTimer = Math.max(e.stunnedTimer, e.kind === 'brute' ? 0.25 : 0.8);
      if (e.state === 'active' && e.kind !== 'brute') {
        e.chargeT = 0;
        e.telegraph = 0;
        e.grabT = 0;
        e.stareT = 0;
      }
    }
    return hits;
  }

  /**
   * Wakizashi slash: up to three reachable yokai inside a forward arc, no hits through walls.
   * A crosshair on the crit sphere doubles damage. Returns hit points for impact effects.
   */
  meleeSlash(
    px: number,
    pz: number,
    yaw: number,
    pitch: number,
    opts: { range?: number; arcDeg?: number; maxTargets?: number; damage?: number } = {},
  ): { hits: number; crits: number; kills: number; points: THREE.Vector3[] } {
    const range = opts.range ?? WAKIZASHI.RANGE;
    const arcDeg = opts.arcDeg ?? WAKIZASHI.ARC_DEG;
    const maxTargets = opts.maxTargets ?? WAKIZASHI.TARGETS;
    const baseDamage = opts.damage ?? 55;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const cosArc = Math.cos((arcDeg * Math.PI) / 360);
    const gy = walkHeight(px, pz);
    const eyeY = gy + ARENA.EYE_HEIGHT;
    const cp = Math.cos(pitch);
    const lookX = -Math.sin(yaw) * cp;
    const lookY = Math.sin(pitch);
    const lookZ = -Math.cos(yaw) * cp;
    const origin = new THREE.Vector3(px, eyeY, pz);
    const look = new THREE.Vector3(lookX, lookY, lookZ);
    const candidates: Array<{ e: Enemy; d: number }> = [];
    for (const e of this.enemies) {
      if (e.state !== 'active') continue;
      const dx = e.pos.x - px;
      const dz = e.pos.z - pz;
      const d = Math.hypot(dx, dz);
      if (d > range + e.radius) continue;
      if (d > 0.001) {
        const dot = (dx * fx + dz * fz) / d;
        if (dot < cosArc) continue;
      }
      if (segmentBlocked(px, pz, e.pos.x, e.pos.z, 0.2)) continue;
      candidates.push({ e, d });
    }
    candidates.sort((a, b) => a.d - b.d);
    const points: THREE.Vector3[] = [];
    let hits = 0;
    let crits = 0;
    let kills = 0;
    for (let i = 0; i < candidates.length && i < maxTargets; i++) {
      const e = candidates[i]!.e;
      const baseY = e.hitBaseY + walkHeight(e.pos.x, e.pos.z);
      const critPoint = new THREE.Vector3(
        e.pos.x + Math.sin(e.yaw) * e.critFwd,
        baseY + e.critY,
        e.pos.z + Math.cos(e.yaw) * e.critFwd,
      );
      const crit = raySphere(origin, look, critPoint, e.critR) > 0;
      const shatter = applyHit(e.statuses, 'blade', 'melee', { boss: e.kind === 'brute' });
      const dmg = baseDamage * (crit ? 2 : 1) * shatter.damageMul;
      if (!this.damage(e, dmg, crit, 'blade')) continue;
      hits++;
      if (crit) crits++;
      if (e.state === 'dying') kills++;
      const py = e.hitBaseY + walkHeight(e.pos.x, e.pos.z) + (crit ? e.critY : e.bodyY);
      points.push(new THREE.Vector3(e.pos.x, py, e.pos.z));
    }
    return { hits, crits, kills, points };
  }

  private applyHorrorDetails(e: Enemy): void {
    const K = this.kinds[e.kind];
    applyHorrorPass(
      {
        geo: this.geo,
        face: this.face,
        dark: this.dark,
        bone: this.bone,
        gore: this.gore,
        slime: this.slime,
        cloth: K.cloth,
        skin: K.skin,
        accent: K.accent,
        eye: this.eye,
        horrorEye: this.horrorEye,
        horrorRed: this.horrorRed,
        horrorInk: this.horrorInk,
        horrorTongue: this.horrorTongue,
      },
      e,
    );
  }

  /** Largest diameter of the blood pool left under a given corpse kind. */
  private bloodPoolScale(kind: EnemyKind): number {
    return kind === 'brute' ? 5.4 : kind === 'bloater' ? 4.4 : kind === 'crawler' ? 2.4 : kind === 'screamer' ? 2.9 : 2.9;
  }

  private kill(e: Enemy, crit: boolean, source: DamageSource = 'gun'): void {
    // cap lingering corpses (setQuality-tunable) so big waves don't pile up hundreds of meshes
    const cap = Math.max(0, Math.floor(this.corpseCap));
    this.trimCorpses(Math.max(0, cap - 1));

    e.hp = 0;
    e.state = 'dying';
    e.dyingT = 0;
    e.chargeT = 0;
    e.slamT = 0;
    e.dashWindT = 0;
    e.dashT = 0;
    e.grabT = 0;
    e.stareT = 0;
    e.telegraph = 0;
    e.chargeSprite.visible = false;
    if (e.statusSprite) e.statusSprite.visible = false;
    // topple: most fall face-forward, headshots kick them onto their back
    e.fallDir = crit ? -1 : 1;
    if (!crit && Math.random() < 0.3) e.fallDir = -1;
    e.nextBleedT = 0.15;
    // clear any walk/lunge pose so the fall pivots cleanly from the feet
    e.scaleRoot.scale.setScalar(e.modelScale);
    e.scaleRoot.rotation.set(0, 0, 0);
    e.scaleRoot.position.set(0, 0, 0);
    // drop any in-flight hit squash/hop/tumble so the topple starts clean
    e.hitSquash = 0;
    e.hitSquashTime = 0;
    e.hitSquashT = 0;
    e.hitHop = 0;
    e.hitHopV = 0;
    e.hitTumble = 0;
    e.hitTumbleTime = 0;
    e.hitTumbleT = 0;
    e.hitRollX = 0;
    e.hitRollZ = 0;
    e.group.scale.set(1, 1, 1);
    const gyD0 = walkHeight(e.pos.x, e.pos.z);
    e.group.rotation.set(0, e.yaw, 0);
    e.group.position.set(e.pos.x, gyD0, e.pos.z);

    const isBrute = e.kind === 'brute';
    const isBloater = e.kind === 'bloater';
    const baseY = e.hitBaseY + gyD0;
    const fxPos = this.tmpC.set(e.pos.x, baseY + (isBrute ? 2.2 : e.kind === 'crawler' ? 0.5 : 1.2), e.pos.z);
    // blood splat on the floor
    this.effects.ring(this.tmpB.set(e.pos.x, gyD0 + 0.06, e.pos.z), this.bloodColor, {
      from: 0.3,
      to: isBrute ? 3.4 : 1.7,
      life: isBrute ? 0.6 : 0.45,
      strength: 0.9,
    });
    // persistent crimson pool under the corpse, grown over the next few seconds
    const pool = new THREE.Mesh(this.bloodGeo, this.bloodMatProto.clone());
    pool.position.set(e.pos.x, gyD0 + 0.058, e.pos.z);
    pool.rotation.y = rand(0, TAU);
    pool.scale.setScalar(this.bloodPoolScale(e.kind) * 0.22);
    pool.renderOrder = 2;
    this.scene.add(pool);
    e.bloodMesh = pool;
    // initial arterial spray plus a black ink-splatter collapse.
    this.effects.burst(fxPos, this.bloodColor, isBrute ? 34 : 18, {
      speed: isBrute ? 7.5 : 5.0,
      up: 0.35,
      life: 0.85,
      size: isBrute ? 0.16 : 0.11,
      gravity: 12,
      drag: 2.2,
      radius: 0.2,
    });
    this.effects.inkBurst(fxPos, isBrute ? 26 : 14, isBrute ? 0.15 : 0.1);
    if (isBrute) {
      this.effects.explode(fxPos, 2.4, e.fxColor, true);
      this.effects.shockwave(this.tmpA.set(e.pos.x, gyD0, e.pos.z), e.fxColor, 12);
      this.audio.kill(true);
      this.host.shake(1.1);
    } else if (isBloater) {
      // delayed toxic rupture: corpse swells for 0.9s, giving the player a moment to back away.
      this.audio.kill(false);
      this.pendingBursts.push({ x: e.pos.x, z: e.pos.z, t: 0.9 });
    } else {
      this.effects.explode(fxPos, e.kind === 'spitter' || e.kind === 'screamer' ? 1.25 : e.kind === 'crawler' ? 1.05 : 0.95, e.fxColor, false);
      this.audio.kill(false);
      if (e.kind === 'spitter') this.host.shake(0.25);
    }
    if (isElementSource(source)) {
      // Elemental kill confirmation: bigger burst, element debris/ash and a silhouette poof.
      const tintK = hitTint(source);
      e.hitFlash = 1;
      e.hitFlashDecay = 1 / 0.16;
      e.hitTintR = tintK[0];
      e.hitTintG = tintK[1];
      e.hitTintB = tintK[2];
      this.effects.elementKill(fxPos, source, { boss: isBrute, crit });
      const kdx = e.pos.x - this.playerPos.x;
      const kdz = e.pos.z - this.playerPos.z;
      const klen = Math.hypot(kdx, kdz) || 1;
      this.pushImpactFrame(kdx / klen, kdz / klen, HIT_FEEDBACK.KILL_HIT_STOP, HIT_FEEDBACK.KILL_CAMERA_NUDGE);
      if (!isBrute) this.host.shake(0.3);
    }
    this.host.onKilled(e, crit, source === 'blade');
    if (cap <= 0) this.removeEnemy(e);
  }

  private spawnProjectile(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    speed: number,
    damage: number,
    fxColor: THREE.Color,
    size: number,
    spriteScale: number,
  ): void {
    const slot = this.proj.find((p) => !p.active);
    if (!slot) return;
    slot.active = true;
    slot.life = 3.6;
    slot.damage = damage;
    slot.size = size;
    slot.fxColor.copy(fxColor);
    slot.vel.copy(dir).multiplyScalar(speed);
    slot.mesh.position.copy(origin);
    slot.mesh.scale.setScalar(size);
    slot.mat.color.setRGB(fxColor.r + 0.1, fxColor.g + 0.1, fxColor.b + 0.1);
    slot.mesh.visible = true;
    slot.sprite.position.copy(origin);
    slot.sprite.scale.setScalar(spriteScale);
    slot.spriteMat.color.setRGB(fxColor.r, fxColor.g, fxColor.b);
    slot.spriteMat.opacity = 0.95;
    slot.sprite.visible = true;
  }

  private fireBolt(e: Enemy, muzzle: THREE.Object3D, target: THREE.Vector3, speed: number, damage: number, spread: number, size: number): void {
    const origin = muzzle.getWorldPosition(this.tmpA);
    const dir = this.tmpB.copy(target).sub(origin);
    const len = dir.length() || 1;
    dir.divideScalar(len);
    dir.x += randBell() * spread;
    dir.y += randBell() * spread * 0.7;
    dir.z += randBell() * spread;
    dir.normalize();
    this.spawnProjectile(origin, dir, speed, damage, e.fxColor, size, size * 9.5);
    this.effects.flash(origin, this.flashWarm, 0.9, 0.07);
    this.audio.enemyShoot();
  }

  // ------------------------------------------------------------------ update

  update(dt: number, elapsed: number, playerFeet: THREE.Vector3, playerVel: THREE.Vector3): void {
    this.elapsed = elapsed;
    this.playerPos.copy(playerFeet);
    this.playerVel.copy(playerVel);
    if (this.hitStopGate > 0) this.hitStopGate = Math.max(0, this.hitStopGate - dt);

    const px = playerFeet.x;
    const pz = playerFeet.z;
    const playerGroundY = walkHeight(px, pz);
    const chestY = playerGroundY + playerFeet.y + 1.15;
    // critically-damped joint easing so pose transitions and gait speed changes never pop
    const setR = (o: THREE.Object3D | undefined | null, axis: 'x' | 'y' | 'z', target: number, rate = 18): void => {
      if (!o) return;
      o.rotation[axis] = damp(o.rotation[axis], target, rate, dt);
    };
    this.flowTimer -= dt;
    if (this.flowTimer <= 0) {
      this.flowTimer = 0.2;
      updateFlowField(px, pz);
    }

    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i]!;
      e.flash = Math.max(0, e.flash - dt * 6.5);
      if (e.hitFlash > 0) e.hitFlash = Math.max(0, e.hitFlash - dt * e.hitFlashDecay);
      if (e.hitTickT > 0) e.hitTickT = Math.max(0, e.hitTickT - dt);
      this.restoreHitPose(e);
      e.lungeT = Math.max(0, e.lungeT - dt * 4.5);
      e.armKick = Math.max(0, e.armKick - dt * 6);

      // ------------------------------------------------------------ dying
      if (e.state === 'dying') {
        if (e.statusSprite?.visible) e.statusSprite.visible = false;
        const gyD = walkHeight(e.pos.x, e.pos.z);
        e.dyingT += dt;
        if (e.kind === 'bloater' && e.horror?.bellyGlow) {
          const swell = 1 + Math.min(1, e.dyingT / 0.9) * 1.6 + Math.sin(e.dyingT * 38) * 0.14;
          e.horror.bellyGlow.scale.setScalar(swell);
        }
        const FALL = 0.9;
        const LINGER = e.kind === 'brute' ? 16 : 11;
        const SINK = 1.5;
        const pool = e.bloodMesh;
        const poolMat = pool ? (pool.material as THREE.MeshBasicMaterial) : null;
        const crawling = e.kind === 'crawler';
        const restY = crawling ? 0.1 : e.kind === 'brute' ? 0.35 : e.kind === 'bloater' ? 0.3 : 0.16;
        if (e.dyingT < FALL) {
          // smooth topple with a small settle bounce at the end
          const t = clamp(e.dyingT / FALL, 0, 1);
          const ease = easeOutCubic(t);
          const bounce = t > 0.72 ? Math.sin(((t - 0.72) / 0.28) * Math.PI) * 0.045 : 0;
          if (crawling) e.group.rotation.set(0, e.yaw, e.fallDir * (Math.PI / 2) * (ease + bounce));
          else e.group.rotation.set(e.fallDir * (Math.PI / 2) * (ease + bounce), e.yaw, 0);
          e.group.position.y = gyD + restY * ease;
          if (pool) pool.scale.setScalar(this.bloodPoolScale(e.kind) * (0.22 + 0.18 * ease));
        } else if (e.dyingT < LINGER) {
          // hold the final lying pose even if a long frame skipped the fall,
          // plus one brief deterministic post-fall twitch seeded by e.phase
          const tw = e.dyingT - FALL;
          const TWITCH = 0.5;
          const twEnv = tw < TWITCH ? Math.min(1, tw / 0.05) * (1 - tw / TWITCH) ** 2 : 0;
          const jx = Math.sin(tw * 38 + e.phase * 3.1) * 0.07 * twEnv;
          const jz = Math.cos(tw * 53 + e.phase * 5.3) * 0.09 * twEnv;
          const lift = Math.max(0, Math.sin(tw * 47 + e.phase * 7.7)) * 0.04 * twEnv;
          e.group.position.y = gyD + restY + lift;
          if (crawling) e.group.rotation.set(jx, e.yaw, e.fallDir * (Math.PI / 2) + jz);
          else e.group.rotation.set(e.fallDir * (Math.PI / 2) + jx, e.yaw, jz);
          // lie on the deck while the crimson pool spreads and drips
          const grow = easeOutCubic(clamp((e.dyingT - FALL) / 3.4, 0, 1));
          if (pool) pool.scale.setScalar(this.bloodPoolScale(e.kind) * (0.4 + 0.6 * grow));
          e.nextBleedT -= dt;
          if (e.nextBleedT <= 0 && e.dyingT < LINGER - 1.0) {
            e.nextBleedT = rand(0.22, 0.5);
            const wx = e.pos.x + rand(-0.35, 0.35) * e.radius;
            const wz = e.pos.z + rand(-0.35, 0.35) * e.radius;
            this.effects.burst(this.tmpA.set(wx, gyD + rand(0.08, 0.28), wz), this.bloodColor, e.kind === 'brute' ? 5 : 3, {
              speed: 1.0,
              up: 0.15,
              life: 0.65,
              size: 0.075,
              gravity: 5,
              drag: 2.4,
              radius: 0.1,
            });
          }
        } else if (e.dyingT < LINGER + SINK) {
          // sink into the deck and fade the pool
          const t = clamp((e.dyingT - LINGER) / SINK, 0, 1);
          e.group.position.y = gyD + restY - (restY + 1.7) * t * t;
          if (poolMat) poolMat.opacity = 0.96 * (1 - t);
        } else {
          this.removeEnemy(e);
        }
        continue;
      }

      // ------------------------------------------------------------ spawning
      if (e.state === 'spawning') {
        if (e.statusSprite?.visible) e.statusSprite.visible = false;
        e.stateT += dt;
        const t = clamp(e.stateT / 0.72, 0, 1);
        const k = easeOutCubic(t);
        e.hitBaseY = 0;
        const gyS = walkHeight(e.pos.x, e.pos.z);
        // ground-rise: claw up out of the floor
        e.group.position.set(e.pos.x, gyS - 1.9 * e.modelScale * (1 - k), e.pos.z);
        if (e.stateT >= 0.72) {
          e.state = 'active';
          e.stateT = 0;
          e.scaleRoot.scale.setScalar(e.modelScale);
          e.group.position.y = gyS;
          e.scaleRoot.rotation.x = 0;
        }
        continue;
      }

      // ------------------------------------------------------------ active
      // Elemental statuses tick even while frozen/staggered; burn ticks deal silent damage.
      const burnDamage = tick(e.statuses, dt);
      if (burnDamage > 0) {
        this.damage(e, burnDamage, false, 'fire', true);
        if (e.state !== 'active') {
          this.updateStatusVisual(e, elapsed);
          continue;
        }
      }
      if (e.statuses.burning > 0) {
        e.burnFxT -= dt;
        if (e.burnFxT <= 0) {
          e.burnFxT = 0.2;
          const gyB = walkHeight(e.pos.x, e.pos.z);
          this.effects.burst(
            this.tmpA.set(e.pos.x + rand(-0.2, 0.2) * e.radius, gyB + e.bodyY + rand(-0.3, 0.4) * e.bodyR, e.pos.z + rand(-0.2, 0.2) * e.radius),
            this.emberColor,
            3,
            { speed: 1.4, up: 0.7, life: 0.35, size: 0.06, gravity: -1.5, drag: 1.5, radius: 0.08 },
          );
        }
      }
      this.updateStatusVisual(e, elapsed);

      const dx = px - e.pos.x;
      const dz = pz - e.pos.z;
      const dist = Math.hypot(dx, dz) || 0.0001;
      const nx = dx / dist;
      const nz = dz / dist;
      e.noiseT = Math.max(0, e.noiseT - dt);

      // clicker echolocation: periodic pulse reveals the player if within 20m
      if (e.kind === 'spitter') {
        e.echoT -= dt;
        if (e.echoT <= 0) {
          e.echoT = rand(2.5, 4.5);
          this.effects.ring(this.tmpA.set(e.pos.x, walkHeight(e.pos.x, e.pos.z) + 1.9 * e.modelScale, e.pos.z), e.fxColor, {
            from: 0.35,
            to: 20,
            life: 1.1,
            strength: 0.65,
          });
          this.audio.clicks();
          this.audio.echoPing();
          if (dist <= 20) {
            e.lastNoiseX = px;
            e.lastNoiseZ = pz;
            e.noiseT = 6;
          }
        }
      }

      // sparse ambient groans drifting out of the fog (no constant loop)
      e.moanT -= dt;
      if (e.moanT <= 0) {
        const near = dist < 10;
        e.moanT = (near ? rand(3.6, 7.5) : rand(12, 26)) * (e.kind === 'brute' ? 0.55 : e.kind === 'crawler' ? 0.8 : 1);
        if (dist < 26) {
          if (dist < 7 && (e.kind === 'spitter' || e.kind === 'crawler')) this.audio.whisper();
          else if (e.kind === 'bloater' || e.kind === 'screamer') this.audio.wheeze();
          else this.audio.moan(e.kind === 'brute' || (e.kind === 'spitter' && Math.random() < 0.25));
          if (near && e.kind === 'crawler' && Math.random() < 0.35) this.audio.screech();
        }
      }

      const speedMul =
        e.speedMul * (e.enraged ? 1.35 : 1) * (e.phase2 ? 1.15 : 1) * statusMoveFactor(e.statuses);
      const blindWalker = e.kind === 'spitter' || e.kind === 'screamer';
      const sightRange = blindWalker ? 0 : e.kind === 'brute' ? 32 : e.kind === 'bloater' ? 20 : e.kind === 'crawler' ? 22 : 28;
      const seesPlayer = !blindWalker && dist < sightRange && !segmentBlocked(e.pos.x, e.pos.z, px, pz);

      // freeze-stare: non-blind kinds lock up and aim at the player the moment they spot them
      const wasSeeing = e.sawPlayer;
      e.sawPlayer = seesPlayer;
      if (e.stareT > 0) e.stareT = Math.max(0, e.stareT - dt);
      if (
        !blindWalker &&
        seesPlayer &&
        !wasSeeing &&
        e.stunnedTimer <= 0 &&
        e.chargeT <= 0 &&
        e.slamT <= 0 &&
        e.dashWindT <= 0 &&
        e.dashT <= 0 &&
        e.grabT <= 0
      ) {
        e.stareT = 0.5 + Math.abs(Math.sin(e.phase * 5.1 + e.id * 0.7)) * 0.45;
      }

      // blind clickers/shamblers hunt fresh noise, then wander quietly until another sound
      let moveTx = px;
      let moveTz = pz;
      let blindWandering = false;
      if (blindWalker) {
        if (e.noiseT > 0) {
          moveTx = e.lastNoiseX;
          moveTz = e.lastNoiseZ;
        } else if (seesPlayer) {
          moveTx = px;
          moveTz = pz;
        } else {
          e.wanderT -= dt;
          if (e.wanderT <= 0 || Math.hypot(e.wanderX - e.pos.x, e.wanderZ - e.pos.z) < 1.2) {
            const p = spawnPointAround(e.pos.x, e.pos.z, 6, 12, 0.7);
            e.wanderX = p.x;
            e.wanderZ = p.z;
            e.wanderT = rand(4, 7);
          }
          moveTx = e.wanderX;
          moveTz = e.wanderZ;
          blindWandering = true;
        }
      }

      const steer = segmentSteer(e.pos.x, e.pos.z, moveTx, moveTz);
      const blocked = steer.blocked;
      let stX = steer.nx;
      let stZ = steer.nz;
      if (blocked) {
        if (!blindWalker && sampleFlow(e.pos.x, e.pos.z, this.flowTmp)) {
          stX = this.flowTmp.x;
          stZ = this.flowTmp.z;
        }
        if (e.strafeT < 1.1) e.strafeT = 1.1;
      }

      e.strafeT -= dt;
      if (e.strafeT <= 0) {
        e.strafeT = rand(1.6, 3.4);
        e.strafeDir = Math.random() < 0.5 ? -1 : 1;
      }

      // frozen / staggered: stop movement and attacks (frozen interrupts even a brute slam).
      if (isFrozen(e.statuses) || isStaggered(e.statuses)) {
        e.vel.x = damp(e.vel.x, 0, 6, dt);
        e.vel.z = damp(e.vel.z, 0, 6, dt);
        e.pos.x += e.vel.x * dt;
        e.pos.z += e.vel.z * dt;
        resolveCircle(e.pos, e.radius);
        e.group.position.set(e.pos.x, walkHeight(e.pos.x, e.pos.z), e.pos.z);
        e.group.rotation.y = e.yaw;
        e.telegraph = 0;
        e.chargeT = 0;
        e.slamT = 0;
        e.lungeT = 0;
        e.grabT = 0;
        e.stareT = 0;
        e.dashWindT = 0;
        e.dashT = 0;
        if (e.chargeSprite.visible) e.chargeSprite.visible = false;
        continue;
      }

      // staggered by the player's shove: slide back and skip AI until recovered.
      // A Brute mid-slam is not interrupted.
      if (e.stunnedTimer > 0) {
        e.stunnedTimer = Math.max(0, e.stunnedTimer - dt);
        if (!(e.kind === 'brute' && e.slamT > 0)) {
          e.vel.x = damp(e.vel.x, 0, 2.6, dt);
          e.vel.z = damp(e.vel.z, 0, 2.6, dt);
          e.pos.x += e.vel.x * dt;
          e.pos.z += e.vel.z * dt;
          resolveCircle(e.pos, e.radius);
          e.group.position.set(e.pos.x, walkHeight(e.pos.x, e.pos.z), e.pos.z);
          e.group.rotation.y = e.yaw;
          e.telegraph = 0;
          e.chargeT = 0;
          e.slamT = 0;
          e.lungeT = 0;
          e.grabT = 0;
          e.stareT = 0;
          e.dashWindT = 0;
          e.dashT = 0;
          if (e.chargeSprite.visible) e.chargeSprite.visible = false;
          continue;
        }
      }

      if (e.kind === 'crawler') {

        e.hitBaseY = 0;
        e.slamCd -= dt;
        e.attackCd -= dt;
        const targetYaw = Math.atan2(dx, dz);
        let tyaw = targetYaw - e.yaw;
        tyaw = Math.atan2(Math.sin(tyaw), Math.cos(tyaw));
        e.yaw += tyaw * Math.min(1, dt * 6);
        e.group.rotation.y = e.yaw;
        // stalker: out of sight and not close enough to pounce — lurk low and slow
        const hasLOS = !segmentBlocked(e.pos.x, e.pos.z, px, pz);
        const stalking = !hasLOS && dist > 3.5;
        // freeze-stare: spotted the player — lock up and aim before resuming the hunt
        const staring = seesPlayer && e.stareT > 0 && e.slamT <= 0 && e.chargeT <= 0;
        let vx = 0;
        let vz = 0;
        if (stalking) {
          e.chargeT = 0;
          e.slamT = 0;
          e.telegraph = 0;
          const sp = 5.4 * speedMul * 0.25;
          vx = (blocked ? stX : nx) * sp;
          vz = (blocked ? stZ : nz) * sp;
        } else if (staring) {
          e.telegraph = 0;
        } else if (e.slamT > 0) {
          // committed lunge
          e.slamT -= dt;
          const lungeSpeed = 13.5 * Math.max(0.8, speedMul);
          vx = nx * lungeSpeed;
          vz = nz * lungeSpeed;
          e.telegraph = 1;
          if (dist < 1.95 && playerFeet.y < 2.2 && e.attackCd <= 0) {
            e.attackCd = 0.6;
            this.host.hurtPlayer(15 * e.dmgMul, e.pos);
            this.audio.zap();
            const fx = this.tmpA.set(e.pos.x + nx * 0.6, walkHeight(e.pos.x, e.pos.z) + 0.55, e.pos.z + nz * 0.6);
            this.effects.flash(fx, this.flashBlood, 1.3, 0.12);
            e.vel.x = -nx * 6;
            e.vel.z = -nz * 6;
            e.slamT = 0;
          }
          if (e.slamT <= 0) {
            e.telegraph = 0;
            e.slamCd = rand(1.7, 2.6) / Math.max(0.8, speedMul);
          }
        } else if (e.chargeT > 0) {
          // wind-up telegraph
          e.chargeT -= dt;
          e.telegraph = clamp(1 - e.chargeT / 0.42, 0, 1);
          vx = nx * 2.0;
          vz = nz * 2.0;
          if (e.chargeT <= 0) {
            e.telegraph = 0;
            e.slamT = 0.34;
            e.lungeT = 1;
            this.audio.enemyShoot();
          }
        } else {
          // orbit at mid range
          const want = 5.0;
          const approach = dist > want + 1.2 ? 0.9 : dist < want - 1.2 ? -0.7 : 0.08;
          const sp = 5.4 * speedMul;
          vx = (blocked ? stX : nx * approach + -nz * e.strafeDir * 0.95) * sp;
          vz = (blocked ? stZ : nz * approach + nx * e.strafeDir * 0.95) * sp;
          if (e.slamCd <= 0 && dist < 9.5 && dist > 1.2 && !blocked) e.chargeT = 0.42;
        }
        const accel = e.slamT > 0 ? 18 : 4.5;
        e.vel.x = damp(e.vel.x, vx, accel, dt);
        e.vel.z = damp(e.vel.z, vz, accel, dt);
        e.pos.x += e.vel.x * dt;
        e.pos.z += e.vel.z * dt;
        resolveCircle(e.pos, e.radius);
        const crawl = clamp(Math.hypot(e.vel.x, e.vel.z) / (5.4 * Math.max(0.8, speedMul)), 0, 1);
        const cyc = elapsed * 11 + e.phase;
        const sw = Math.sin(cyc);
        e.group.position.set(e.pos.x, walkHeight(e.pos.x, e.pos.z) + Math.sin(cyc * 2 + 0.5) * 0.022 * crawl + Math.sin(elapsed * 2.6 + e.phase) * 0.008 - (stalking ? 0.13 : 0) - e.telegraph * 0.04, e.pos.z);
        const roll = Math.sin(elapsed * 3.1 + e.phase) * 0.05 + sw * 0.15 * (0.35 + 0.65 * crawl) + (e.slamT > 0 || stalking || staring ? 0 : e.strafeDir * 0.2);
        setR(e.group, 'x', (e.slamT > 0 ? -0.18 : stalking ? 0.08 : 0.02 + Math.sin(cyc * 2) * 0.025 * crawl) - e.flash * 0.12, 10);
        setR(e.group, 'y', e.yaw + sw * 0.05 * crawl, 14);
        setR(e.group, 'z', roll, 10);
        const pulse = 1 + e.lungeT * 0.2 + e.telegraph * 0.08;
        const baseScale = e.modelScale;
        e.scaleRoot.scale.set(baseScale * pulse, baseScale * pulse * (stalking ? 0.9 : 1), baseScale * pulse * (1 + e.lungeT * 0.16));
        // scuttle limbs: long arms alternate pulls with opposite hind leg; wind-up coils, lunge thrusts
        const windup = e.chargeT > 0 ? e.telegraph : 0;
        const lunge = e.slamT > 0 ? 1 : 0;
        const armSwing = sw * 0.42 * crawl;
        const armCoil = windup * 0.16 - lunge * 0.55;
        const legPounce = windup * 0.28 + lunge * 0.42;
        const legSwing = sw * 0.42 * crawl;
        // soft scuttle footsteps on each half-phase, only while actually crawling nearby
        const crawlStep = Math.floor(cyc / Math.PI);
        if (crawlStep !== e.lastStep) {
          e.lastStep = crawlStep;
          if (crawl > 0.25 && dist < 14) this.audio.enemyStep('crawler');
        }
        if (e.parts.armL) {
          const ax = armSwing + armCoil;
          setR(e.parts.armL, 'x', ax, 16);
          setR(e.parts.armL, 'z', -0.14 - windup * 0.16 + lunge * 0.05, 14);
          const hand = e.parts.armL.userData.hand as THREE.Object3D | undefined;
          if (hand) setR(hand, 'x', 1.19 - ax, 16);
        }
        if (e.parts.armR) {
          const ax = -armSwing + armCoil;
          setR(e.parts.armR, 'x', ax, 16);
          setR(e.parts.armR, 'z', 0.14 + windup * 0.16 - lunge * 0.05, 14);
          const hand = e.parts.armR.userData.hand as THREE.Object3D | undefined;
          if (hand) setR(hand, 'x', 1.19 - ax, 16);
        }
        const limping = e.flawKind === 4;
        const badL = limping && e.flawSide < 0;
        const badR = limping && e.flawSide > 0;
        const legSwingR = legSwing * (badR ? 0.4 : 1);
        const legSwingL = -legSwing * (badL ? 0.4 : 1);
        const swLag = Math.sin(cyc - 0.55);
        setR(e.parts.legR, 'x', legSwingR + legPounce, 16);
        setR(e.parts.legL, 'x', legSwingL + legPounce, 16);
        setR(e.parts.kneeR, 'x', -(legSwingR + legPounce) * 0.92 - Math.max(0, badR ? -swLag : -sw) * 0.34 * crawl * (1 - lunge) * (badR ? 0.5 : 1), 16);
        setR(e.parts.kneeL, 'x', -(legSwingL + legPounce) * 0.92 - Math.max(0, badL ? swLag : sw) * 0.34 * crawl * (1 - lunge) * (badL ? 0.5 : 1), 16);
        // head hangs low and bobs with the scuttle, rears and gapes on wind-up and lunge
        if (e.parts.head) {
          e.parts.head.position.y = damp(
            e.parts.head.position.y,
            0.395 + Math.sin(cyc * 2 + 0.8) * 0.016 * crawl + Math.sin(elapsed * 2.4 + e.phase) * 0.008 - windup * 0.03 + lunge * 0.02,
            12,
            dt,
          );
          e.parts.head.position.z = damp(e.parts.head.position.z, 0.345 + lunge * 0.03, 12, dt);
          setR(e.parts.head, 'x', 0.1 + Math.sin(cyc * 2 + 0.6) * 0.08 * crawl + Math.sin(elapsed * 1.1 + e.phase) * 0.05 - windup * 0.28 - lunge * 0.2, 12);
          setR(e.parts.head, 'y', (staring ? clamp(tyaw, -0.5, 0.5) * 0.9 : Math.sin(elapsed * 1.3 + e.phase) * 0.11) + e.flawTilt * 0.35, 10);
          setR(e.parts.head, 'z', Math.sin(elapsed * 1.9 + e.phase) * 0.08 - roll * 0.5 + e.flawTilt, 12);
        }
        if (e.parts.jaw) {
          const open = e.chargeT > 0 ? 0.3 + e.telegraph * 0.65 : e.slamT > 0 ? 0.8 : 0.3;
          e.parts.jaw.rotation.x = damp(e.parts.jaw.rotation.x, open, 14, dt);
        }
        if (e.horror?.legs) {
          for (let li = 0; li < e.horror.legs.length; li++) {
            const leg = e.horror.legs[li]!;
            const side = li === 0 ? -1 : 1;
            leg.rotation.x = Math.sin(cyc * 1.35 + li * Math.PI) * 0.36 * crawl + Math.sin(elapsed * 26 + e.phase + li * 1.7) * 0.07;
            leg.rotation.z = Math.sin(cyc * 0.8 + li * 2.1) * 0.11 + side * 0.02;
          }
        }
        if (e.chargeT > 0 || e.slamT > 0) {
          e.chargeSprite.visible = true;
          e.chargeMat.opacity = (0.45 + e.telegraph * 0.6) * 0.98;
          e.chargeSprite.scale.setScalar((1.0 + e.telegraph * 0.95) * e.modelScale);
        } else if (e.chargeSprite.visible) {
          e.chargeSprite.visible = false;
        }
        continue;
      }

      // ------------------------------------------------------------ walkers (shambler + spitter + bloater + screamer + brute)
      const heavy = e.kind === 'brute';
      const spitter = e.kind === 'spitter';
      const shambler = e.kind === 'shambler';
      const bloater = e.kind === 'bloater';
      const screamer = e.kind === 'screamer';
      const baseSpeed = heavy ? 1.75 : spitter ? 2.9 : screamer ? 2.0 : bloater ? 1.85 : 3.05;

      // rat king phase 2 at 66% HP: roar, summon runners, and unlock the charge
      if (heavy && !e.phase2 && e.hp < e.maxHp * 0.66) {
        e.phase2 = true;
        e.dashCd = 1.4;
        this.host.shake(0.65);
        this.audio.moan(true);
        this.effects.shockwave(this.tmpA.set(e.pos.x, 0, e.pos.z), e.fxColor, 8);
        const runnerHp = Math.max(28, Math.round(e.maxHp * 0.06));
        for (let k = 0; k < 2; k++) {
          const p = spawnPointAround(e.pos.x, e.pos.z, 1.8, 3.6, 0.85);
          this.spawn('shambler', runnerHp, e.speedMul, e.dmgMul, new THREE.Vector3(p.x, 0, p.z));
        }
      }

      // enrage brute at low health
      if (heavy && !e.enraged && e.hp < e.maxHp * 0.35) {
        e.enraged = true;
        this.host.shake(0.5);
        this.audio.waveStart();
        this.audio.moan(true);
      }

      // face the player (blind variants face where they are heading instead)
      const targetDx = moveTx - e.pos.x;
      const targetDz = moveTz - e.pos.z;
      const targetDist = Math.hypot(targetDx, targetDz) || 0.0001;
      const targetNx = targetDx / targetDist;
      const targetNz = targetDz / targetDist;
      const targetYaw =
        blindWalker && (e.noiseT > 0 || blindWandering) && targetDist > 0.25
          ? Math.atan2(targetDx, targetDz)
          : Math.atan2(dx, dz);
      let dyaw = targetYaw - e.yaw;
      dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
      e.yaw += dyaw * Math.min(1, dt * (heavy ? 2.6 : spitter ? 5.5 : 4.5));
      e.group.rotation.y = e.yaw;
      const staring = !blindWalker && e.stareT > 0;
      // torso lags and counter-twists slightly against fast turns
      const counterYaw = clamp(-dyaw * (heavy ? 2.6 : spitter ? 5.5 : 4.5) * 0.05, -0.16, 0.16);

      // movement
      const charging = e.chargeT > 0 || e.slamT > 0 || e.dashWindT > 0 || e.dashT > 0;
      let vx = 0;
      let vz = 0;
      if (blindWalker) {
        const stop = blindWandering ? 0.2 : 0.8;
        const speed = baseSpeed * speedMul * (blindWandering ? 0.45 : 1) * (charging ? 0.25 : 1);
        if (targetDist > stop) {
          vx = (blocked ? stX : targetNx) * speed;
          vz = (blocked ? stZ : targetNz) * speed;
        }
      } else {
        const keepFar = heavy ? 11.5 : 0;
        const keepNear = heavy ? 5.2 : 0;
        let fwd = dist > keepFar ? 1 : dist < keepNear ? -0.9 : 0;
        if (charging) fwd *= 0.25;
        const strafeWeight = heavy ? 0.35 : 0.22;
        const wfwd = blocked ? Math.max(0.65, fwd) : fwd;
        const wStrafe = blocked ? 0.12 : strafeWeight;
        vx = ((blocked ? stX : nx) * wfwd + -nz * e.strafeDir * wStrafe) * baseSpeed * speedMul;
        vz = ((blocked ? stZ : nz) * wfwd + nx * e.strafeDir * wStrafe) * baseSpeed * speedMul;
        if (staring) {
          // freeze-stare: stand still while the head locks on
          vx = 0;
          vz = 0;
        }
      }
      const dashing = heavy && e.dashT > 0;
      if (dashing) {
        const dashSpeed = 16 * Math.max(0.85, e.speedMul) * (e.enraged ? 1.15 : 1) * statusMoveFactor(e.statuses);
        vx = e.dashDirX * dashSpeed;
        vz = e.dashDirZ * dashSpeed;
      }
      e.vel.x = damp(e.vel.x, vx, dashing ? 26 : heavy ? 3.5 : 5, dt);
      e.vel.z = damp(e.vel.z, vz, dashing ? 26 : heavy ? 3.5 : 5, dt);
      e.pos.x += e.vel.x * dt;
      e.pos.z += e.vel.z * dt;
      const hitWall = resolveCircle(e.pos, e.radius);
      if (dashing && hitWall) {
        e.dashT = 0;
        e.telegraph = 0;
        e.dashCd = rand(4.2, 6.0) / Math.max(0.85, e.speedMul);
        this.host.shake(0.5);
        this.effects.impact(
          this.tmpA.set(e.pos.x - e.dashDirX * 0.6, walkHeight(e.pos.x, e.pos.z) + 1.2 * e.modelScale, e.pos.z - e.dashDirZ * 0.6),
          e.fxColor,
          true,
        );
      }
      e.hitBaseY = 0;
      const gyW = walkHeight(e.pos.x, e.pos.z);
      e.group.position.set(e.pos.x, gyW, e.pos.z);

      // gait + parts: smooth speed blend and gait rate so stride never snaps
      const spd = Math.hypot(e.vel.x, e.vel.z);
      const rawGait = clamp(spd / (baseSpeed * speedMul), 0, 1);
      e.moveBlend = damp(e.moveBlend, rawGait, 9, dt);
      const gaitAmt = e.moveBlend;
      const targetRate = heavy ? 2.1 + spd * 1.45 : bloater ? 2.6 + spd * 1.8 : 3.2 + spd * 2.4;
      e.gaitRate = damp(e.gaitRate, targetRate, 4, dt);
      e.gait += dt * e.gaitRate;
      const swing = Math.sin(e.gait) * (heavy ? 0.5 : 0.55) * gaitAmt;
      const limpSide = e.flawKind === 4 ? (e.flawSide < 0 ? -1 : 1) : 0;
      const badL = limpSide < 0;
      const badR = limpSide > 0;
      const limpRoll = -limpSide * 0.048 * gaitAmt;
      const legL = e.parts.legL!;
      const legR = e.parts.legR!;
      const swingL = swing * (shambler ? 0.9 : bloater ? 0.7 : heavy ? 1.1 : 1);
      const swingR = -swing * (shambler ? 1.15 : bloater ? 0.8 : heavy ? 1.1 : 1);
      setR(legL, 'x', badL ? swingL * 0.4 : swingL, 16);
      setR(legR, 'x', badR ? swingR * 0.4 : swingR, 16);
      const kneeAmpL = heavy ? 0.82 : shambler ? 0.95 : 0.7;
      const kneeAmpR = heavy ? 0.82 : shambler ? 0.98 : 0.7;
      const liftL = Math.max(0, -Math.sin(e.gait - (badL ? 0.55 : 0))) * kneeAmpL * gaitAmt * (badL ? 0.5 : 1);
      const liftR = Math.max(0, Math.sin(e.gait - (badR ? 0.55 : 0))) * kneeAmpR * gaitAmt * (badR ? 0.5 : 1);
      setR(e.parts.kneeL, 'x', (heavy ? 0.14 : 0) + liftL, 16);
      setR(e.parts.kneeR, 'x', (heavy ? 0.14 : 0) + liftR, 16);

      const breath = Math.sin(elapsed * 1.7 + e.phase) * 0.02;
      const bodyBob = Math.abs(Math.sin(e.gait)) * (heavy ? 0.095 : bloater ? 0.06 : shambler ? 0.075 : spitter ? 0.052 : 0.045) * gaitAmt;
      const model = e.scaleRoot;
      const dashCrouch = heavy && e.dashWindT > 0 ? clamp(1 - e.dashWindT / 0.6, 0, 1) : 0;
      const lurch = Math.pow(Math.abs(Math.sin(e.gait * 0.5 + e.phase * 0.7)), 5) * 0.055 * gaitAmt;
      model.position.y = damp(model.position.y, bodyBob - dashCrouch * 0.22 + lurch, 14, dt);
      setR(
        model,
        'x',
        (charging
          ? e.slamT > 0
            ? -0.1
            : e.dashWindT > 0
              ? -0.24
              : -0.05
          : heavy
            ? Math.sin(e.gait * 2 + 0.6) * 0.05 * gaitAmt
            : shambler
              ? 0.08 * gaitAmt
              : 0) - e.flash * (heavy ? 0.07 : 0.17),
        12,
      );
      setR(model, 'z', Math.sin(e.gait) * (shambler ? 0.085 : bloater ? 0.115 : spitter ? 0.06 : heavy ? 0.055 : 0.032) * gaitAmt + limpRoll, 12);
      if (bloater) model.position.x = damp(model.position.x, Math.sin(e.gait) * 0.06 * gaitAmt, 12, dt);
      if (e.parts.torso) {
        const torso = e.parts.torso;
        if (spitter) {
          // top-heavy bloom sways with the slow deliberate shamble
          setR(torso, 'z', Math.sin(e.gait) * 0.085 * gaitAmt + Math.sin(elapsed * 0.9 + e.phase) * 0.03, 12);
          setR(torso, 'x', 0.16 + Math.sin(e.gait) * 0.035 * gaitAmt + breath * 0.8, 12);
          setR(torso, 'y', counterYaw, 8);
        } else if (bloater) {
          // waddle: belly mass lags the hip roll and jiggles with each step
          const jiggle = Math.sin(e.gait * 2 - 1.1) * gaitAmt;
          setR(torso, 'z', Math.sin(e.gait - 0.45) * 0.17 * gaitAmt + Math.sin(elapsed * 1.1 + e.phase) * 0.045, 10);
          setR(torso, 'x', 0.16 + Math.sin(e.gait - 0.9) * 0.05 * gaitAmt - jiggle * 0.02, 10);
          setR(torso, 'y', counterYaw, 8);
          const pulse = 1 + Math.sin(e.gait * 2 - 0.6) * 0.035 * gaitAmt + breath * 1.2;
          torso.scale.set(pulse, 1 + (pulse - 1) * 0.35, pulse * (1 + Math.sin(e.gait * 2 - 0.9) * 0.02 * gaitAmt));
        } else {
          setR(torso, 'z', Math.sin(e.gait) * (heavy ? 0.065 : shambler ? 0.07 : 0.05) * gaitAmt + Math.sin(elapsed * 0.9 + e.phase) * 0.015, 12);
          if (shambler) setR(torso, 'y', -Math.sin(e.gait) * 0.14 * gaitAmt + counterYaw, 12);
          else if (!screamer && !heavy) setR(torso, 'y', counterYaw, 8);
        }
        if (heavy) {
          // lurching stomp: shoulders roll and the chest heaves with each heavy step
          setR(torso, 'x', 0.22 + Math.sin(e.gait * 2 + 0.3) * 0.065 * gaitAmt + breath * 1.5, 10);
          setR(torso, 'y', Math.sin(e.gait) * 0.09 * gaitAmt + counterYaw, 10);
        }
      }
      if (screamer && e.parts.torso) {
        // tall shambling lurch: shoulders rock with the step, chest arches back through the scream wind-up
        const sway = Math.sin(e.gait) * gaitAmt;
        setR(model, 'z', Math.sin(e.gait) * 0.06 * gaitAmt + Math.sin(elapsed * 0.9 + e.phase) * 0.02 + limpRoll, 12);
        setR(
          e.parts.torso,
          'x',
          0.07 + Math.sin(elapsed * 1.4 + e.phase) * 0.03 + Math.sin(e.gait * 2 + 0.6) * 0.025 * gaitAmt - e.telegraph * 0.22,
          12,
        );
        setR(e.parts.torso, 'y', sway * 0.09 + counterYaw, 12);
        setR(e.parts.torso, 'z', Math.sin(e.gait) * 0.085 * gaitAmt + Math.sin(elapsed * 1.1 + e.phase) * 0.045, 12);
      }

      // arm poses: shamblers and brutes reach forward, spitters hang wide, screamers spread wide
      const armL = e.parts.armL!;
      const armR = e.parts.armR!;
      if (screamer) {
        const fling = e.telegraph;
        const sway = Math.sin(e.gait) * gaitAmt;
        const float = Math.sin(elapsed * 1.6 + e.phase);
        const float2 = Math.sin(elapsed * 1.13 + e.phase * 1.7);
        // arms spread wide with bent elbows and floating claws; flung higher and wider during the scream
        setR(armL, 'x', 0.26 + sway * 0.1 + breath + float * 0.06 - fling * 0.28, 14);
        setR(armL, 'z', -0.74 - sway * 0.05 - float2 * 0.05 - fling * 0.42, 14);
        setR(armR, 'x', 0.26 - sway * 0.1 - e.armKick * 0.35 + breath * 0.6 + float * 0.06 - fling * 0.28, 14);
        setR(armR, 'z', 0.74 + sway * 0.05 + float2 * 0.05 + fling * 0.42, 14);
        for (const [arm, side] of [
          [armL, -1],
          [armR, 1],
        ] as Array<[THREE.Object3D, number]>) {
          const fore = arm.userData.fore as THREE.Object3D | undefined;
          if (!fore) continue;
          setR(fore, 'x', -0.45 + fling * 0.7 + breath * 0.5, 14);
          setR(fore, 'z', side * (0.42 + float * 0.07 + fling * 1.55), 14);
        }
      } else if (shambler) {
        // runner: right arm raised high with spread claw, left arm lower and wide, both pumping with the stride
        setR(armL, 'x', -0.92 + swing * 0.62 + breath, 16);
        setR(armL, 'z', -0.5 - swing * 0.15, 14);
        setR(armR, 'x', -1.68 - swing * 0.66 - e.armKick * 0.65 + breath * 0.6, 16);
        setR(armR, 'z', 0.22 + swing * 0.12, 14);
      } else if (bloater) {
        // heavy waddle: arms held out from the sides, bent, swaying with the roll
        const roll = Math.sin(e.gait) * gaitAmt;
        const lag = Math.sin(e.gait - 0.7) * gaitAmt;
        setR(armL, 'x', -0.34 + swing * 0.16 + breath - lag * 0.18, 14);
        setR(armL, 'z', -0.58 - roll * 0.1 - breath, 14);
        setR(armR, 'x', -0.48 - swing * 0.18 - e.armKick * 0.6 + breath * 0.6 + lag * 0.18, 14);
        setR(armR, 'z', 0.54 - roll * 0.1 + breath, 14);
      } else if (heavy) {
        const roll = Math.sin(e.gait) * 0.07 * gaitAmt;
        setR(armL, 'x', -0.5 - swing * 0.58 + breath, 12);
        setR(armL, 'z', -0.46 + roll, 12);
        setR(armR, 'x', -0.56 + swing * 0.58 - e.armKick * 0.55 + breath * 0.6, 12);
        setR(armR, 'z', 0.48 - roll, 12);
      } else if (spitter) {
        // clicker: arms hang slightly wide with a slow sway, one hand dragged by the shamble
        const sway = Math.sin(elapsed * 0.9 + e.phase) * 0.04;
        setR(armL, 'x', -0.14 + swing * 0.17 + breath + sway * 0.5, 14);
        setR(armL, 'z', -0.38 - sway, 14);
        setR(armR, 'x', -0.18 - swing * 0.15 - e.armKick * 0.55 + breath * 0.6 - sway * 0.5, 14);
        setR(armR, 'z', 0.4 + sway, 14);
      } else {
        setR(armL, 'x', -0.34 + swing * 0.22 + breath, 14);
        setR(armL, 'z', -0.28, 14);
        setR(armR, 'x', -0.38 - swing * 0.18 - e.armKick * 0.4 + breath * 0.6, 14);
        setR(armR, 'z', 0.3, 14);
      }
      if (e.flawKind === 0) {
        // dead arm flaw: one arm hangs limp while the other keeps animating
        const deadArm = e.flawSide < 0 ? armL : armR;
        const deadSide = e.flawSide < 0 ? -1 : 1;
        setR(deadArm, 'x', 0.16 + breath * 0.5, 12);
        setR(deadArm, 'z', deadSide * 0.12, 12);
        const fore = deadArm.userData.fore as THREE.Object3D | undefined;
        if (fore) {
          setR(fore, 'x', -0.12, 10);
          setR(fore, 'z', deadSide * 0.08, 10);
        }
      }
      if (e.slamT > 0) {
        // raise the left arm high before the slam
        const k = clamp(1 - e.slamT / 0.55, 0, 1);
        setR(armL, 'x', -0.1 - k * 2.4, 20);
      }
      if (e.grabT > 0) {
        // two-arm grab wind-up: both arms rise overhead/forward as the ember builds
        const raise = easeOutCubic(clamp(1 - e.grabT / 0.35, 0, 1));
        setR(armL, 'x', -0.25 - raise * 2.15, 20);
        setR(armL, 'z', -0.32 - raise * 0.2, 16);
        setR(armR, 'x', -0.25 - raise * 2.15, 20);
        setR(armR, 'z', 0.32 + raise * 0.2, 16);
        for (const [arm, side] of [
          [armL, -1],
          [armR, 1],
        ] as Array<[THREE.Object3D, number]>) {
          const fore = arm.userData.fore as THREE.Object3D | undefined;
          if (!fore) continue;
          setR(fore, 'x', -0.35 - raise * 0.3, 16);
          setR(fore, 'z', side * (0.35 - raise * 0.2), 16);
        }
      }
      // head aims at the player; the blind clicker sweeps its head to listen instead
      const head = e.parts.head!;
      let headX =
        clamp(-Math.atan2(chestY - walkHeight(e.pos.x, e.pos.z) - (bloater ? 1.68 : 1.95) * e.modelScale, dist), -0.5, 0.5) * 0.7 -
        (screamer ? e.telegraph * 0.7 : 0) +
        (shambler || bloater ? 0.08 : spitter ? 0.06 : 0) +
        (heavy ? Math.sin(e.gait * 2 + 0.2) * 0.05 * gaitAmt : 0);
      let headY = spitter && !seesPlayer ? Math.sin(elapsed * 1.25 + e.phase) * 0.82 : clamp(dyaw, -0.6, 0.6) * (staring ? 0.9 : 0.5);
      let headZ =
        Math.sin(elapsed * 1.4 + e.phase) * (heavy ? 0.05 : 0.09) +
        Math.sin(elapsed * 27 + e.phase * 3) * (Math.sin(elapsed * 0.8 + e.phase) > 0.86 ? 0.09 : 0.006);
      if (bloater) {
        // head bobs and rolls a beat behind the body waddle; keep the face more forward
        headX = headX * 0.55 - 0.02 + Math.sin(e.gait * 2 - 0.6) * 0.07 * gaitAmt;
        headZ += Math.sin(e.gait - 0.5) * 0.1 * gaitAmt;
      }
      if (screamer) {
        // skull thrown back and lolling
        const t = e.telegraph;
        headX += -0.06 - Math.sin(elapsed * 1.35 + e.phase) * 0.055 - t * 0.16;
        headY += Math.sin(elapsed * 0.75 + e.phase) * 0.09;
        headZ += Math.sin(elapsed * 1.5 + e.phase * 1.3) * 0.07 + Math.sin(e.gait) * 0.05 * gaitAmt;
      }
      setR(head, 'x', headX, 10);
      setR(head, 'y', headY + e.flawTilt * 0.35, 10);
      setR(head, 'z', headZ + e.flawTilt, 10);
      if (e.parts.jaw) {
        const baseJaw = heavy ? 0.4 : spitter ? 0.4 : screamer ? 0.52 : shambler ? 0.72 : 0.42;
        let jawX =
          baseJaw +
          Math.sin(elapsed * (heavy ? 1.9 : 2.2) + e.phase) * (heavy ? 0.12 : 0.06) +
          (heavy ? e.telegraph * 0.5 + Math.sin(e.gait * 2) * 0.06 * gaitAmt : screamer ? e.telegraph * 0.62 : spitter ? e.telegraph * 0.45 : 0);
        if (bloater) jawX += Math.sin(e.gait * 2 - 0.4) * 0.06 * gaitAmt;
        if (screamer) jawX += e.telegraph * 0.2 + Math.cos(elapsed * 1.9 + e.phase) * 0.035 * (1 - e.telegraph);
        setR(e.parts.jaw, 'x', jawX, 12);
      }

      const rig = e.horror;
      if (rig?.tongue) {
        rig.tongue.rotation.x = 0.24 + Math.sin(elapsed * 2.4 + e.phase) * 0.26;
        rig.tongue.rotation.z = Math.sin(elapsed * 1.7 + e.phase) * 0.32;
      }
      if (rig?.danglingEye) {
        rig.danglingEye.rotation.z = Math.sin(elapsed * 2.1 + e.phase) * 0.48;
        rig.danglingEye.rotation.x = Math.sin(elapsed * 1.3 + e.phase) * 0.22;
      }
      if (rig?.hair) {
        rig.hair.rotation.z = Math.sin(elapsed * 1.2 + e.phase) * 0.07;
        rig.hair.rotation.x = 0.04 + Math.sin(elapsed * 1.7 + e.phase) * 0.06 + e.telegraph * 0.12;
      }
      if (rig?.bellyGlow) {
        const hurt = 1 - clamp(e.hp / e.maxHp, 0, 1);
        rig.bellyGlow.scale.setScalar(1 + Math.sin(elapsed * 4.5 + e.phase) * 0.12 + hurt * 0.28);
      }
      if (rig?.wings) {
        for (let wi = 0; wi < rig.wings.length; wi++) {
          const w = rig.wings[wi]!;
          const side = wi === 0 ? -1 : 1;
          w.rotation.z = side * (0.06 + Math.sin(elapsed * 2.2 + e.phase) * 0.09 + e.telegraph * 0.18);
          w.rotation.x = Math.sin(elapsed * 1.6 + e.phase) * 0.06;
        }
      }
      if (rig?.flare) {
        const hurt = 1 - clamp(e.hp / e.maxHp, 0, 1);
        const fs = 0.72 + hurt * 0.55 + Math.sin(elapsed * 5 + e.phase) * 0.05 + (e.enraged ? 0.14 : 0);
        for (const r of rig.flare) r.scale.setScalar(fs);
      }

      // footsteps: brute stomp keeps land()+shake; other kinds get soft per-kind shuffles
      const stepIndex = Math.floor(e.gait / Math.PI);
      if (stepIndex !== e.lastStep) {
        e.lastStep = stepIndex;
        if (heavy) {
          if (gaitAmt > 0.2 && dist < 18) {
            this.audio.land();
            this.host.shake(0.16 * (1 - dist / 22));
          }
        } else if (gaitAmt > 0.25 && dist < 15) {
          this.audio.enemyStep(e.kind);
        }
      }

      // ------------------------------------------------------------ attacks
      e.attackCd -= dt;
      e.shootCd -= dt;
      e.slamCd -= dt;
      e.dashCd -= dt;

      // melee swipe / grab
      const meleeRange = heavy ? 3.6 : shambler ? 1.9 : 2.2;
      const dmgBase = heavy ? 18 : spitter ? 24 : screamer ? 18 : shambler ? 12 : bloater ? 15 : 12;
      const grabber = shambler || screamer;
      const inMelee = dist < meleeRange && e.attackCd <= 0 && e.slamT <= 0;
      if (grabber) {
        if (e.grabT > 0) {
          // 0.35s two-arm raise wind-up: damage only lands if the player is still in reach and in front
          e.grabT = Math.max(0, e.grabT - dt);
          e.telegraph = clamp(1 - e.grabT / 0.35, 0, 1);
          if (e.grabT <= 0) {
            const facing = nx * Math.sin(e.yaw) + nz * Math.cos(e.yaw);
            if (dist < meleeRange * 1.15 && facing > 0.3) {
              e.attackCd = 1.15;
              e.armKick = 1;
              this.host.hurtPlayer(dmgBase * e.dmgMul, e.pos);
              if (shambler) this.audio.screech();
              else this.audio.zap();
              this.effects.flash(
                this.tmpA.set(e.pos.x + nx * 1.0, walkHeight(e.pos.x, e.pos.z) + 1.3 * e.modelScale, e.pos.z + nz * 1.0),
                this.flashWarm,
                1.1,
                0.12,
              );
            } else {
              // whiffed: player slipped out of reach or behind the grab, brief recovery
              e.attackCd = 0.45;
              e.armKick = 0.35;
            }
            e.telegraph = 0;
          }
        } else if (inMelee && !(screamer && (e.chargeT > 0 || e.telegraph > 0.02))) {
          // begin the wind-up instead of hurting immediately
          e.grabT = 0.35;
          e.telegraph = 0;
          e.armKick = 0.7;
        }
      } else if (inMelee) {
        e.attackCd = heavy ? 1.6 : spitter ? 1.3 : 1.15;
        e.armKick = 1;
        // clickers have a deadly grab; the rest hit hard up close
        this.host.hurtPlayer(dmgBase * e.dmgMul, e.pos);
        if (shambler) this.audio.screech();
        else this.audio.zap();
        this.effects.flash(
          this.tmpA.set(e.pos.x + nx * 1.0, walkHeight(e.pos.x, e.pos.z) + 1.3 * e.modelScale, e.pos.z + nz * 1.0),
          heavy ? this.flashBlaze : spitter ? this.flashBlood : this.flashWarm,
          heavy ? 2.2 : spitter ? 1.5 : 1.1,
          0.12,
        );
      }

      if (heavy) {
        // hitting another infected mid-charge stops the dash with a jolt
        if (e.dashT > 0) {
          for (const o of this.enemies) {
            if (o === e || o.state === 'dying') continue;
            if (Math.hypot(o.pos.x - e.pos.x, o.pos.z - e.pos.z) < e.radius + o.radius + 0.1) {
              e.dashT = 0;
              e.telegraph = 0;
              e.dashCd = rand(4.2, 6.0) / Math.max(0.85, e.speedMul);
              this.host.shake(0.55);
              o.vel.x += e.dashDirX * 4;
              o.vel.z += e.dashDirZ * 4;
              break;
            }
          }
        }

        // --- phase 2 charge: 0.6s crouch telegraph, then dash at a snapshot of the player
        if (e.dashT > 0) {
          e.dashT -= dt;
          if (e.dashT <= 0) {
            e.dashT = 0;
            e.telegraph = 0;
          } else {
            e.telegraph = 1;
          }
        } else if (e.dashWindT > 0) {
          e.dashWindT -= dt;
          e.telegraph = clamp(1 - e.dashWindT / 0.6, 0, 1);
          if (e.dashWindT <= 0) {
            e.dashWindT = 0;
            const ddx = px - e.pos.x;
            const ddz = pz - e.pos.z;
            const dl = Math.hypot(ddx, ddz) || 1;
            e.dashDirX = ddx / dl;
            e.dashDirZ = ddz / dl;
            e.dashT = 0.62;
            e.telegraph = 1;
            e.armKick = 1;
            e.dashCd = rand(4.2, 6.0) / Math.max(0.85, e.speedMul);
            this.audio.enemyShoot();
          }
        } else if (
          e.phase2 &&
          e.dashCd <= 0 &&
          e.slamT <= 0 &&
          e.chargeT <= 0 &&
          dist > 4.0 &&
          dist < 26 &&
          !segmentBlocked(e.pos.x, e.pos.z, px, pz, 0.2)
        ) {
          e.dashWindT = 0.6;
          e.dashCd = Math.max(e.dashCd, 1.0);
          e.telegraph = 0;
        }

        if (e.dashT <= 0 && e.dashWindT <= 0) {
          // --- boss slam
          if (e.slamT > 0) {
            e.slamT -= dt;
            e.telegraph = clamp(1 - e.slamT / 0.55, 0, 1);
            if (e.slamT <= 0) {
              e.telegraph = 0;
              e.slamCd = 3.4;
              e.armKick = 1;
              const fxFloor = this.tmpA.set(e.pos.x, walkHeight(e.pos.x, e.pos.z) + 0.15, e.pos.z);
              this.effects.shockwave(fxFloor, e.fxColor, 9.5);
              this.audio.kill(true);
              this.host.shake(0.85);
              if (dist < 7.2 && playerFeet.y < 0.9) {
                this.host.hurtPlayer(24 * e.dmgMul, e.pos);
              }
            }
          } else if (e.slamCd <= 0 && dist < 5.0 && e.chargeT <= 0) {
            e.slamT = 0.55;
          }

          // --- fan volley
          if (e.chargeT > 0) {
            e.chargeT -= dt;
            e.telegraph = clamp(1 - e.chargeT / 0.5, 0, 1);
            if (e.chargeT <= 0) {
              e.telegraph = 0;
              e.armKick = 1;
              e.shootCd = rand(2.4, 3.1) / speedMul;
              const target = this.tmpC.set(px + this.playerVel.x * 0.18, chestY, pz + this.playerVel.z * 0.18);
              const muzzles = e.parts.muzzles;
              const shoulderL = muzzles[0]!;
              const shoulderR = muzzles[1]!;
              const base = shoulderL.getWorldPosition(this.tmpA);
              const baseDir = this.tmpB.copy(target).sub(base).normalize();
              const fan = 5;
              for (let k = 0; k < fan; k++) {
                const ang = (k - (fan - 1) / 2) * 0.115;
                const cs = Math.cos(ang);
                const sn = Math.sin(ang);
                // rotate around Y
                const dir = this.fanDir.set(baseDir.x * cs - baseDir.z * sn, baseDir.y, baseDir.x * sn + baseDir.z * cs);
                const mz = k % 2 === 0 ? shoulderL : shoulderR;
                const origin = mz.getWorldPosition(this.fanOrigin);
                dir.x += randBell() * 0.012;
                dir.normalize();
                this.spawnProjectile(origin, dir, 13.5, 13 * e.dmgMul, this.goreBoltColor, 0.16, 1.75);
              }
              this.effects.flash(base, this.flashBlaze, 2.4, 0.12);
              this.audio.enemyShoot();
            }
          } else if (e.shootCd <= 0 && e.slamT <= 0 && !segmentBlocked(e.pos.x, e.pos.z, px, pz, 0.2)) {
            e.chargeT = 0.5;
          }
        }
      } else if (screamer) {
        // --- piercing scream: wind-up telegraph, then pulls nearby infected to the noise
        if (e.chargeT > 0) {
          e.chargeT -= dt;
          e.telegraph = clamp(1 - e.chargeT / 0.9, 0, 1);
          if (e.chargeT <= 0) {
            e.telegraph = 0;
            e.armKick = 1;
            e.shootCd = rand(5.0, 7.0) / Math.max(0.8, speedMul);
            this.hearNoise(e.pos.x, e.pos.z, 28);
            const gys = walkHeight(e.pos.x, e.pos.z);
            this.effects.explode(this.tmpA.set(e.pos.x, gys + 1.1 * e.modelScale, e.pos.z), 0.55, this.sporeColor, false);
            this.effects.ring(this.tmpA.set(e.pos.x, gys + 1.0, e.pos.z), e.fxColor, {
              from: 0.4,
              to: 4.5,
              life: 0.5,
              strength: 1.1,
              vertical: true,
              face: this.tmpB.set(px, playerGroundY + 1.0, pz),
            });
          }
        } else if (e.grabT <= 0 && e.shootCd <= 0 && e.slamT <= 0) {
          e.chargeT = 0.9;
          e.telegraph = 0;
          this.audio.waveStart();
        }
      }

      // charge glow sprite
      if (e.telegraph > 0.02) {
        e.chargeSprite.visible = true;
        e.chargeMat.opacity = e.telegraph * 0.98;
        const cs = (heavy ? 1.8 : spitter ? 1.15 : screamer ? 1.3 : bloater ? 1.2 : 0.9) * (0.5 + e.telegraph * 0.9);
        e.chargeSprite.scale.setScalar(cs);
      } else if (e.chargeSprite.visible) {
        e.chargeSprite.visible = false;
      }
    }

    // delayed bloater rupture wind-ups, then lingering spore clouds with damage ticks.
    for (let i = this.pendingBursts.length - 1; i >= 0; i--) {
      const b = this.pendingBursts[i]!;
      b.t -= dt;
      if (b.t > 0) continue;
      this.pendingBursts.splice(i, 1);
      const gy = walkHeight(b.x, b.z);
      this.effects.explode(this.tmpA.set(b.x, gy + 1.1, b.z), 1.9, this.sporeColor, false);
      this.effects.shockwave(this.tmpB.set(b.x, gy, b.z), this.sporeColor, 4.5);
      this.host.shake(0.35);
      this.sporeZones.push({
        x: b.x,
        z: b.z,
        r: 3.5,
        life: 6,
        tick: 0.15,
        puffT: 0.1,
        color: this.sporeColor.clone(),
      });
    }
    for (let i = this.sporeZones.length - 1; i >= 0; i--) {
      const z = this.sporeZones[i]!;
      z.life -= dt;
      if (z.life <= 0) {
        this.sporeZones.splice(i, 1);
        continue;
      }
      z.tick -= dt;
      z.puffT -= dt;
      if (z.puffT <= 0) {
        z.puffT = 0.8;
        this.effects.explode(
          this.tmpA.set(z.x + rand(-1, 1) * z.r * 0.45, walkHeight(z.x, z.z) + 0.45 + rand(0, 0.4), z.z + rand(-1, 1) * z.r * 0.45),
          0.32,
          z.color,
          false,
        );
      }
      if (z.tick <= 0) {
        if (Math.hypot(playerFeet.x - z.x, playerFeet.z - z.z) <= z.r && playerFeet.y < 2.2) {
          this.host.hurtPlayer(3, this.tmpA.set(z.x, walkHeight(z.x, z.z) + 0.4, z.z));
        }
        z.tick = 0.5;
      }
    }

    // separation between active enemies
    for (let i = 0; i < this.enemies.length; i++) {
      const a = this.enemies[i]!;
      if (a.state !== 'active') continue;
      for (let j = i + 1; j < this.enemies.length; j++) {
        const b = this.enemies[j]!;
        if (b.state !== 'active') continue;
        const dx = b.pos.x - a.pos.x;
        const dz = b.pos.z - a.pos.z;
        const d = Math.hypot(dx, dz);
        const minD = a.radius + b.radius;
        if (d > 0.001 && d < minD) {
          const push = (minD - d) * 0.5;
          const ux = dx / d;
          const uz = dz / d;
          const aFix = a.kind === 'brute' ? 0 : b.kind === 'brute' ? 1 : 0.5;
          const bFix = b.kind === 'brute' ? 0 : a.kind === 'brute' ? 1 : 0.5;
          a.pos.x -= ux * push * 2 * aFix;
          a.pos.z -= uz * push * 2 * aFix;
          b.pos.x += ux * push * 2 * bFix;
          b.pos.z += uz * push * 2 * bFix;
        }
      }
    }

    for (const e of this.enemies) {
      if (e.state === 'active') resolveCircle(e.pos, e.radius);
    }

    this.applyHitPoses(dt);
    this.syncEnemyBatches();
    this.updateProjectiles(dt, playerFeet);
  }

  /** Undo last frame's visual tumble rotations so the AI pose starts clean. */
  private restoreHitPose(e: Enemy): void {
    if (e.hitRollX !== 0) {
      e.group.rotation.x -= e.hitRollX;
      e.hitRollX = 0;
    }
    if (e.hitRollZ !== 0) {
      e.group.rotation.z -= e.hitRollZ;
      e.hitRollZ = 0;
    }
  }

  /** Applies decaying squash, hop and tumble visuals to live enemies (never gameplay position). */
  private applyHitPoses(dt: number): void {
    for (const e of this.enemies) {
      if (e.state !== 'active') {
        if (e.group.scale.x !== 1 || e.group.scale.y !== 1 || e.group.scale.z !== 1) e.group.scale.set(1, 1, 1);
        continue;
      }
      if (e.hitSquashT > 0 && e.hitSquashTime > 0) {
        e.hitSquashT = Math.max(0, e.hitSquashT - dt);
        const s = squashPulse(1 - e.hitSquashT / e.hitSquashTime) * e.hitSquash;
        e.group.scale.set(1 + s * 0.5, 1 - s, 1 + s * 0.5);
        if (e.hitSquashT <= 0) e.group.scale.set(1, 1, 1);
      }
      if (e.hitHop > 0 || e.hitHopV > 0) {
        e.hitHopV -= HIT_FEEDBACK.HOP_GRAVITY * dt;
        e.hitHop += e.hitHopV * dt;
        if (e.hitHop <= 0) {
          e.hitHop = 0;
          e.hitHopV = 0;
        } else {
          e.group.position.y += e.hitHop;
        }
      }
      if (e.hitTumbleT > 0 && e.hitTumbleTime > 0) {
        e.hitTumbleT = Math.max(0, e.hitTumbleT - dt);
        const ang = tumblePose(1 - e.hitTumbleT / e.hitTumbleTime) * e.hitTumble;
        const rx = -ang;
        const rz = ang * 0.35;
        e.group.rotation.x += rx;
        e.group.rotation.z += rz;
        e.hitRollX = rx;
        e.hitRollZ = rz;
      }
    }
  }

  private updateProjectiles(dt: number, playerFeet: THREE.Vector3): void {
    const px = playerFeet.x;
    const py = playerFeet.y;
    const pz = playerFeet.z;
    for (const p of this.proj) {
      if (!p.active) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        p.mesh.visible = false;
        p.sprite.visible = false;
        continue;
      }
      const m = p.mesh.position;
      m.x += p.vel.x * dt;
      m.y += p.vel.y * dt;
      m.z += p.vel.z * dt;
      p.sprite.position.copy(m);
      // floor / building / boundary hit (terrain height at projectile)
      const mgy = walkHeight(m.x, m.z);
      if (m.y <= mgy + 0.1 || pointBlocked(m.x, m.y, m.z)) {
        this.effects.impact(m.y <= mgy + 0.1 ? this.tmpA.set(m.x, mgy + 0.08, m.z) : m, p.fxColor, false);
        p.active = false;
        p.mesh.visible = false;
        p.sprite.visible = false;
        continue;
      }
      // player hit (vertical capsule approximated by a box check)
      const hitR = 0.42 + p.size;
      const dx = m.x - px;
      const dz = m.z - pz;
      const pgy = walkHeight(px, pz) + py;
      if (dx * dx + dz * dz < hitR * hitR && m.y > pgy + 0.05 && m.y < pgy + 1.85) {
        this.host.hurtPlayer(p.damage, m);
        this.effects.impact(m, p.fxColor, true);
        p.active = false;
        p.mesh.visible = false;
        p.sprite.visible = false;
      }
    }
  }
}
