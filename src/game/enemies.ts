import * as THREE from 'three';
import type { AudioEngine } from './audio';
import { pointBlocked, resolveCircle, sampleFlow, segmentBlocked, segmentSteer, spawnPointAround, updateFlowField } from './city';
import { addInkOutline, createCelMaterial, createOutlineMaterial } from './cel';
import { WORLD } from './constants';
import type { Effects } from './effects';
import { clamp, damp, easeOutCubic, rand, randBell, raySphere, TAU } from './utils';

export type EnemyKind = 'shambler' | 'crawler' | 'spitter' | 'bloater' | 'screamer' | 'brute';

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
  accent: THREE.MeshBasicMaterial;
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
  glowMat: THREE.MeshBasicMaterial;
  glowBase: [number, number, number];
  sprite: THREE.Sprite;
  chargeSprite: THREE.Sprite;
  chargeMat: THREE.SpriteMaterial;
  fxColor: THREE.Color;
  flash: number;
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
  speedMul: number;
  dmgMul: number;
  enraged: boolean;
  stunnedTimer: number;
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
}

export interface EnemyHost {
  hurtPlayer(amount: number, from: THREE.Vector3): void;
  onKilled(e: Enemy, crit: boolean): void;
  shake(amount: number): void;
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
  private readonly dark: THREE.MeshStandardMaterial;
  private readonly pants: THREE.ShaderMaterial;
  private readonly bone: THREE.ShaderMaterial;
  private readonly gore: THREE.ShaderMaterial;
  private readonly fungus: THREE.ShaderMaterial;
  private readonly slime: THREE.ShaderMaterial;
  private readonly inkMat = createOutlineMaterial(0.0038);
  private readonly glowProto: THREE.MeshBasicMaterial;
  private readonly geo: Record<string, THREE.BufferGeometry>;
  private readonly projGeo: THREE.BufferGeometry;
  private readonly projSpriteProto: THREE.SpriteMaterial;

  // projectile
  private readonly proj: Projectile[] = [];
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpC = new THREE.Vector3();
  private readonly fanOrigin = new THREE.Vector3();
  private readonly fanDir = new THREE.Vector3();
  private readonly flashWarm = new THREE.Color(2.35, 1.2, 0.36);
  private readonly flashBlood = new THREE.Color(2.2, 0.38, 0.28);
  private readonly flashBlaze = new THREE.Color(2.65, 0.9, 0.28);
  private readonly goreBoltColor = new THREE.Color(2.2, 0.5, 0.25);
  private readonly bloodColor = new THREE.Color(0.75, 0.05, 0.04);
  private readonly sporeColor = new THREE.Color(0.55, 1.8, 0.42);
  private readonly sporeZones: Array<{ x: number; z: number; r: number; life: number; tick: number; puffT: number; color: THREE.Color }> = [];

  constructor(scene: THREE.Scene, effects: Effects, audio: AudioEngine, glowTex: THREE.Texture, host: EnemyHost) {
    this.scene = scene;
    this.effects = effects;
    this.audio = audio;
    this.glowTex = glowTex;
    this.host = host;

    // Matte cel bodies (see cel.ts): flat two-tone fill, teal-mixed shadows,
    // emerald rim, fine cross-hatch in shade. Shadow kept lifted (0.85+) so
    // the dark night sketch pass doesn't crush the zombies to silhouettes.
    const cel = (color: number, hatchStrength = 0.28, shadowDarken = 0.85) =>
      createCelMaterial({ baseColor: color, hatchStrength, hatchScale: 6, rimStrength: 0.55, shadowDarken });
    const glow = (r: number, g: number, b: number) => {
      const m = new THREE.MeshBasicMaterial({ toneMapped: false });
      m.color.setRGB(r, g, b);
      return m;
    };
    this.kinds = {
      shambler: {
        skin: cel(0xb7b6a6), // runner: pale grey corpse skin
        cloth: cel(0x66615a, 0.22), // grey-brown torn clothes
        accent: glow(1.25, 1.35, 0.72),
      },
      crawler: {
        skin: cel(0x9a9a8c), // stalker: grey-green
        cloth: cel(0x5c574f, 0.22), // grey-brown rags
        accent: glow(1.2, 1.32, 0.7),
      },
      spitter: {
        skin: cel(0xc2b79a), // clicker: bone/cream
        cloth: cel(0x5f594e, 0.22), // grey-brown torn cloth
        accent: glow(1.35, 1.05, 0.62), // muted gore
      },
      bloater: {
        skin: cel(0x8f8a5a), // bloater: olive-rot
        cloth: cel(0x564f43, 0.22), // grey-brown stained rags
        accent: glow(1.2, 1.42, 0.5),
      },
      screamer: {
        skin: cel(0xc4bca6), // shambler: cream/bone
        cloth: cel(0x625b50, 0.22), // grey-brown rags
        accent: glow(1.2, 1.38, 0.62),
      },
      brute: {
        skin: cel(0x6d3a30, 0.28, 0.98), // rat king: dark red-brown
        cloth: cel(0x453730, 0.22, 0.95), // dark grey-brown cloth
        accent: glow(1.55, 0.7, 0.36), // muted gore
      },
    };
    this.dark = new THREE.MeshStandardMaterial({ color: 0x1a1216, roughness: 0.92, metalness: 0, envMapIntensity: 0.2 });
    this.pants = cel(0x6f6259, 0.22);
    this.bone = cel(0xd6ccb0, 0.18);
    this.gore = cel(0x74332a, 0.5, 0.95);
    this.fungus = cel(0xd9bd68, 0.24);
    this.slime = cel(0x9fb33e, 0.3);
    this.glowProto = new THREE.MeshBasicMaterial({ toneMapped: false });

    const sph = (r: number, w = 12, h = 9) => new THREE.SphereGeometry(r, w, h);
    const cap = (r: number, len: number, w = 8) => new THREE.CapsuleGeometry(r, len, 4, w);
    const coneG = (r: number, h: number, seg = 6) => new THREE.ConeGeometry(r, h, seg);
    this.geo = {
      // organic shared base shapes (mostly scaled per mesh)
      ball: sph(1, 14, 10),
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
    };

    // projectile pool
    this.projGeo = new THREE.IcosahedronGeometry(1, 1);
    this.projSpriteProto = new THREE.SpriteMaterial({ map: glowTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    for (let i = 0; i < MAX_PROJECTILES; i++) {
      const mat = new THREE.MeshBasicMaterial({ toneMapped: false });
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
        fxColor: new THREE.Color(2.4, 0.82, 0.34),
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

  clear(): void {
    for (const e of this.enemies) {
      this.scene.remove(e.group);
      e.glowMat.dispose();
      (e.sprite.material as THREE.SpriteMaterial).dispose();
      e.chargeMat.dispose();
    }
    this.enemies.length = 0;
    this.sporeZones.length = 0;
    for (const p of this.proj) {
      p.active = false;
      p.mesh.visible = false;
      p.sprite.visible = false;
    }
  }

  /** Releases manager-lifetime shared materials/geometries (per-enemy assets are freed by clear()). */
  dispose(): void {
    this.clear();
    for (const k of Object.values(this.kinds)) {
      k.skin.dispose();
      k.cloth.dispose();
      k.accent.dispose();
    }
    this.dark.dispose();
    this.pants.dispose();
    this.bone.dispose();
    this.gore.dispose();
    this.fungus.dispose();
    this.slime.dispose();
    this.inkMat.dispose();
    this.glowProto.dispose();
    for (const g of Object.values(this.geo)) g.dispose();
    for (const p of this.proj) {
      p.mat.dispose();
      p.spriteMat.dispose();
    }
    this.projGeo.dispose();
    this.projSpriteProto.dispose();
  }

  // ------------------------------------------------------------------ spawning

  private pickSpawnPoint(kind: EnemyKind): THREE.Vector3 {
    const minR = kind === 'brute' ? 9.5 : 11.5;
    const maxR = kind === 'brute' ? 15 : 24;
    const p = spawnPointAround(this.playerPos.x, this.playerPos.z, minR, maxR, kind === 'brute' ? 1.15 : 0.85);
    return new THREE.Vector3(p.x, 0, p.z);
  }

  spawn(kind: EnemyKind, hp: number, speedMul: number, dmgMul: number, at?: THREE.Vector3): Enemy | null {
    if (this.enemies.length >= MAX_ENEMIES) return null;
    const pos = at ? new THREE.Vector3(at.x, 0, at.z) : this.pickSpawnPoint(kind);

    // Per-kind readability: zombie eye glow and death/blood fx colours.
    let glowRgb: [number, number, number];
    let fxRgb: [number, number, number];
    if (kind === 'shambler') {
      glowRgb = [1.25, 1.4, 0.75];
      fxRgb = [1.25, 1.38, 0.62];
    } else if (kind === 'crawler') {
      glowRgb = [1.25, 1.38, 0.72];
      fxRgb = [1.2, 1.35, 0.58];
    } else if (kind === 'spitter') {
      glowRgb = [1.35, 1.08, 0.64];
      fxRgb = [1.25, 1.35, 0.62];
    } else if (kind === 'bloater') {
      glowRgb = [1.2, 1.45, 0.52];
      fxRgb = [0.82, 1.62, 0.46];
    } else if (kind === 'screamer') {
      glowRgb = [1.22, 1.4, 0.66];
      fxRgb = [1.05, 1.45, 0.66];
    } else {
      glowRgb = [1.58, 0.74, 0.38];
      fxRgb = [1.6, 0.58, 0.32];
    }

    const fxColor = new THREE.Color(fxRgb[0], fxRgb[1], fxRgb[2]);
    const glowMat = this.glowProto.clone();
    glowMat.color.setRGB(glowRgb[0], glowRgb[1], glowRgb[2]);

    const group = new THREE.Group();
    group.position.copy(pos);
    this.scene.add(group);

    const spriteMat = new THREE.SpriteMaterial({
      map: this.glowTex,
      color: new THREE.Color(fxColor.r * 0.56, fxColor.g * 0.56, fxColor.b * 0.56),
      transparent: true,
      opacity: 0.36,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const sprite = new THREE.Sprite(spriteMat);
    group.add(sprite);

    const chargeMat = new THREE.SpriteMaterial({
      map: this.glowTex,
      color: new THREE.Color(fxColor.r * 0.95 + 0.06, fxColor.g * 0.95 + 0.06, fxColor.b * 0.95 + 0.06),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const chargeSprite = new THREE.Sprite(chargeMat);
    chargeSprite.visible = false;
    group.add(chargeSprite);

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
      glowMat,
      glowBase: glowRgb,
      sprite,
      chargeSprite,
      chargeMat,
      fxColor,
      flash: 0,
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
      phase: rand(0, TAU),
      speedMul,
      dmgMul,
      enraged: false,
      stunnedTimer: 0,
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
    };
    group.rotation.y = e.yaw;

    if (kind === 'crawler') this.buildCrawler(e);
    else
      this.buildZombie(
        e,
        kind === 'brute' ? 1.9 : kind === 'bloater' ? 1.5 : kind === 'screamer' ? 1.12 : kind === 'spitter' ? 1.05 : 1.0,
        kind,
      );

    this.enemies.push(e);

    // portal effect
    const portalPos = this.tmpA.set(pos.x, 0, pos.z);
    this.effects.portal(portalPos, fxColor, kind === 'brute');
    this.audio.spawnPortal();
    return e;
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

  private buildCrawler(e: Enemy): void {
    const g = e.group;
    const model = new THREE.Group();
    g.add(model);
    e.scaleRoot = model;
    e.modelScale = 1;
    e.hitBaseY = 0;
    e.bodyY = 0.46;
    e.bodyR = 0.54;
    e.critY = 0.42;
    e.critR = 0.27;
    e.critFwd = 0.47;
    e.radius = 0.54;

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
    const cWaist = put(model, 'ball', skin, 0, 0.485, -0.205, 0, 0, 0, 0.1, 0.115, 0.13);
    const cHaunch = put(model, 'ball', cloth, 0, 0.45, -0.285, -0.08, 0, 0, 0.155, 0.14, 0.155);
    const cShorts = put(model, 'ball', cloth, 0, 0.405, -0.36, 0, 0, 0, 0.142, 0.13, 0.135);
    // neck stub joining the lowered skull to the shoulders
    put(model, 'ball', skin, 0, 0.455, 0.295, 0.45, 0, 0, 0.095, 0.1, 0.12, false);

    // exposed ribs wrapping both flanks of the ribcage, with dark grooves between
    const ribRow: Array<[number, number, number]> = [
      [0.172, 0.487, 0.21],
      [0.195, 0.491, 0.135],
      [0.194, 0.498, 0.06],
      [0.173, 0.504, -0.012],
    ];
    for (const [x0, y0, z0] of ribRow) {
      put(model, 'ribBone', bone, -x0, y0, z0, 0.1, 0.25, 0.22, 1.05, 1.55, 1.05, false);
      put(model, 'ribBone', bone, x0, y0, z0, 0.1, -0.25, -0.22, 1.05, 1.55, 1.05, false);
    }
    for (const [x0, y0, z0] of [
      [0.185, 0.488, 0.172],
      [0.198, 0.494, 0.098],
      [0.185, 0.502, 0.024],
    ] as Array<[number, number, number]>) {
      put(model, 'ribBone', dark, -x0, y0, z0, 0.1, 0.25, 0.22, 0.6, 1.65, 0.6, false);
      put(model, 'ribBone', dark, x0, y0, z0, 0.1, -0.25, -0.22, 0.6, 1.65, 0.6, false);
    }
    // knobbly spine ridge of bone knobs along the arched back
    for (let i = 0; i < 8; i++) {
      const t = i / 7;
      const z = -0.32 + t * 0.5;
      const y = 0.59 + Math.sin(t * Math.PI) * 0.125 + t * t * 0.035;
      const off = i % 2 === 0 ? -1 : 1;
      put(
        model,
        'knob',
        bone,
        off * 0.018,
        y,
        z,
        -0.25 + t * 0.55,
        0,
        off * 0.18,
        1.0 + (i % 2) * 0.2,
        1.15 + ((i + 1) % 2) * 0.35,
        1.05 + (i % 2) * 0.15,
        false,
      );
    }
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
    put(head, 'ball', skin, 0, 0.075, 0.075, 0.1, 0, 0, 0.135, 0.15, 0.155);
    put(head, 'ball', skin, 0, 0, 0.145, 0.12, 0, 0, 0.118, 0.115, 0.125);
    put(head, 'ball', skin, 0, -0.045, 0.205, 0.2, 0, 0, 0.088, 0.042, 0.075);
    // deep dark sockets, no eyes
    put(head, 'ball', dark, -0.066, 0.04, 0.248, 0, 0, 0.14, 0.056, 0.062, 0.042, false);
    put(head, 'ball', dark, 0.066, 0.04, 0.248, 0, 0, -0.14, 0.056, 0.062, 0.042, false);
    // bony brow ridge, cheekbones and nasal hollow (skin-toned so they sculpt the skull)
    put(head, 'ball', skin, -0.064, 0.1, 0.242, 0.18, 0, -0.34, 0.08, 0.026, 0.044, false);
    put(head, 'ball', skin, 0.064, 0.1, 0.242, 0.18, 0, 0.34, 0.08, 0.026, 0.044, false);
    put(head, 'ball', skin, 0, 0.113, 0.246, 0, 0, 0, 0.034, 0.02, 0.032, false);
    put(head, 'ball', skin, -0.086, -0.002, 0.222, 0.1, 0, 0.34, 0.052, 0.032, 0.042, false);
    put(head, 'ball', skin, 0.086, -0.002, 0.222, 0.1, 0, -0.34, 0.052, 0.032, 0.042, false);
    put(head, 'ball', dark, 0, 0.006, 0.27, 0, 0, 0, 0.024, 0.032, 0.02, false);
    // deep maw cavity behind the jaw
    put(head, 'ball', dark, 0, -0.115, 0.236, 0, 0, 0, 0.074, 0.08, 0.036, false);
    // jagged upper teeth hanging into the maw
    for (let i = 0; i < 7; i++) {
      const t = i - 3;
      const a = Math.abs(t);
      put(
        head,
        'tooth',
        bone,
        t * 0.025,
        -0.032 + a * 0.0055,
        0.288 - a * 0.016,
        Math.PI + 0.12,
        0,
        0,
        0.86,
        a === 2 ? 2.15 : a === 3 ? 1.7 : 1.5,
        0.86,
        false,
      );
    }
    const jaw = new THREE.Group();
    jaw.position.set(0, -0.095, 0.13);
    jaw.rotation.x = 0.3;
    head.add(jaw);
    e.parts.jaw = jaw;
    put(jaw, 'ball', skin, 0, -0.022, 0.072, 0.12, 0, 0, 0.082, 0.038, 0.105);
    put(jaw, 'ball', gore, 0, 0.004, 0.085, 0, 0, 0.1, 0.03, 0.018, 0.06, false);
    for (let i = 0; i < 5; i++) {
      const t = i - 2;
      const a = Math.abs(t);
      put(
        jaw,
        'tooth',
        bone,
        t * 0.027,
        0.006 + a * 0.004,
        0.158 - a * 0.014,
        -0.1,
        0,
        0,
        0.82,
        a === 1 ? 1.95 : a === 2 ? 1.5 : 1.55,
        0.82,
        false,
      );
    }

    // long spindly front arms planted forward like a gorilla, big splayed clawed hands; short bent hind legs
    for (const side of [-1, 1]) {
      const front = new THREE.Group();
      front.position.set(side * 0.23, 0.5, 0.16);
      front.rotation.z = side * 0.15;
      model.add(front);
      put(front, 'ball', skin, side * 0.015, 0.015, 0, 0, 0, side * -0.15, 0.098, 0.105, 0.105, false);
      put(front, 'upperArm', skin, side * 0.045, -0.155, 0.035, -0.2, 0, side * 0.26, 0.95, 1.12, 0.95);
      put(front, 'ball', skin, side * 0.085, -0.33, 0.09, 0, 0, 0, 0.058, 0.056, 0.058, false);
      put(front, 'spike', bone, side * 0.085, -0.315, 0.05, -2.1, 0, side * 0.3, 0.28, 0.55, 0.28, false);
      const fore = new THREE.Group();
      fore.position.set(side * 0.085, -0.33, 0.09);
      fore.rotation.x = -1.19;
      front.add(fore);
      put(fore, 'foreArm', skin, 0, -0.19, 0, 0, 0, 0, 0.86, 1.36, 0.86);
      put(fore, 'ribBone', bone, side * 0.05, -0.25, 0, 0, 0, side * 0.08, 0.9, 1.45, 0.9, false);
      const hand = new THREE.Group();
      hand.position.set(0, -0.41, 0);
      hand.rotation.x = 1.19;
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
      hind.position.set(side * 0.19, 0.455, -0.285);
      hind.rotation.z = side * 0.06;
      model.add(hind);
      put(hind, 'ball', skin, side * 0.005, 0.01, 0, 0, 0, 0, 0.085, 0.095, 0.1, false);
      put(hind, 'thigh', skin, side * 0.045, -0.098, 0.015, -0.15, 0, side * 0.4, 0.86, 0.62, 0.86);
      const knee = new THREE.Group();
      knee.position.set(side * 0.085, -0.2, 0.03);
      hind.add(knee);
      put(knee, 'ball', skin, 0, 0, 0, 0, 0, 0, 0.058, 0.058, 0.058, false);
      put(knee, 'ball', bone, 0, 0.005, 0.042, 0, 0, 0, 0.03, 0.034, 0.028, false);
      put(knee, 'shin', skin, 0, -0.11, 0.0925, -0.71, 0, 0, 0.78, 0.72, 0.78);
      put(knee, 'ball', skin, 0, -0.22, 0.2, 0.1, 0, 0, 0.06, 0.032, 0.1);
      for (let i = 0; i < 3; i++) {
        const t = i - 1;
        put(knee, 'claw', bone, t * 0.034, -0.228, 0.29 + (i === 1 ? 0.015 : 0), Math.PI / 2 + 0.2, 0, 0, 0.72, 0.85, 0.72, false);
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

    e.sprite.scale.setScalar(2.6);
    e.sprite.position.set(0, 0.48, 0);
    e.chargeSprite.position.set(0, 0.48, 0.68);
    e.chargeSprite.scale.setScalar(1.05);

    // Ink outlines on the main masses only (limb outlines would swallow detail).
    addInkOutline(cBody, undefined, this.inkMat);
    addInkOutline(cBack, undefined, this.inkMat);
    addInkOutline(cWaist, undefined, this.inkMat);
    addInkOutline(cHaunch, undefined, this.inkMat);
    addInkOutline(cShorts, undefined, this.inkMat);
    addInkOutline(head, undefined, this.inkMat);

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
    const heavyArmLen = 1.37;
    const spitter = variant === 'spitter';
    const shambler = variant === 'shambler';
    const bloater = variant === 'bloater';
    const screamer = variant === 'screamer';
    const K = this.kinds[variant];
    const skin = K.skin;
    const cloth = K.cloth;
    const pants = this.pants;
    const dark = this.dark;
    const bone = this.bone;
    const gore = this.gore;
    const gm = e.glowMat;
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
    put(model, 'ball', shortsMat, 0, 0.94, 0, 0, 0, 0, bloater ? 0.4 : heavy ? 0.31 : 0.22, 0.17, bloater ? 0.3 : 0.19);
    const strips = bloater ? 6 : heavy ? 5 : 4;
    for (let i = 0; i < strips; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const back = i >= strips - 2;
      const sx = back
        ? i % 2 === 0 ? -0.08 : 0.09
        : bloater ? side * (0.27 + (i % 2) * 0.03) : side * (0.14 + (i % 2) * 0.02);
      const sz = back ? -0.15 : bloater ? side * 0.06 : i % 2 === 0 ? 0.12 : -0.1;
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
      put(torso, 'ball', skin, 0, 0.42, 0.04, 0, 0, 0, 0.5, 0.34, 0.34);
      put(torso, 'ball', skin, 0, 0.52, 0.1, 0.15, 0, 0, 0.4, 0.24, 0.29);
      put(torso, 'ball', skin, 0, 0.6, -0.12, -0.15, 0, 0, 0.48, 0.28, 0.32);
      put(torso, 'ball', skin, 0, 0.2, 0.05, 0, 0, 0, 0.35, 0.24, 0.27);
      // hunched trapezius between the shoulders
      put(torso, 'ball', skin, 0, 0.68, -0.03, -0.12, 0, 0, 0.28, 0.15, 0.2, false);
      // asymmetric fused skin/gore lumps off-center on back, shoulder and side
      put(torso, 'ball', skin, -0.35, 0.66, -0.23, 0.15, 0, 0.2, 0.2, 0.19, 0.18, false);
      put(torso, 'ball', skin, 0.36, 0.32, -0.1, -0.1, 0, -0.18, 0.19, 0.23, 0.21, false);
      put(torso, 'ball', gore, -0.17, 0.42, -0.3, -0.1, 0, 0.15, 0.17, 0.21, 0.12, false);
      put(torso, 'ball', gore, -0.42, 0.5, 0.02, 0, 0, 0.25, 0.11, 0.16, 0.14, false);
      // exposed skeletal ribcage wrapping across the chest and flanks
      for (let i = 0; i < 5; i++) {
        put(torso, 'ribBone', bone, -0.23, 0.56 - i * 0.06, 0.34, 0.12, 0.12, 0.58, 1.12, 2.5 - i * 0.18, 1.05, false);
        put(torso, 'ribBone', bone, 0.23, 0.565 - i * 0.06, 0.335, 0.12, -0.12, -0.58, 1.12, 2.5 - i * 0.18, 1.05, false);
      }
      for (let i = 0; i < 3; i++) {
        put(torso, 'ribBone', bone, -0.38, 0.49 - i * 0.075, 0.11, 0.1, 0.6, 0.9, 1.05, 1.8 - i * 0.14, 1.05, false);
        put(torso, 'ribBone', bone, 0.38, 0.48 - i * 0.075, 0.1, 0.1, -0.6, -0.9, 1.05, 1.8 - i * 0.14, 1.05, false);
      }
      // sternum + segmented abdominal muscles
      put(torso, 'ribBone', bone, 0, 0.47, 0.365, 0.06, 0, 0.02, 1.25, 2.5, 1.25, false);
      put(torso, 'ball', bone, 0, 0.6, 0.335, 0, 0, 0, 0.07, 0.05, 0.045, false);
      for (let i = 0; i < 3; i++) {
        for (const side of [-1, 1]) {
          put(torso, 'ball', skin, side * 0.072, 0.31 - i * 0.075, 0.285, 0, 0, side * 0.06, 0.068, 0.06, 0.052, false);
        }
      }
      // gore muscle patches on chest and belly
      put(torso, 'ball', gore, 0.24, 0.45, 0.3, 0, 0, -0.3, 0.14, 0.17, 0.055, false);
      put(torso, 'ball', gore, -0.09, 0.19, 0.3, 0, 0, 0.12, 0.15, 0.13, 0.05, false);
      put(torso, 'ball', gore, 0.33, 0.33, 0.22, 0, 0, 0.35, 0.08, 0.12, 0.06, false);
      // spine knobs down the back
      for (let i = 0; i < 5; i++) {
        const t = i / 4;
        put(torso, 'ball', bone, 0, 0.36 + t * 0.34, -(0.29 + Math.pow(t, 0.6) * 0.16), -0.2, 0, 0, 0.065, 0.07, 0.07, false);
      }
      put(torso, 'ball', boil, -0.2, 0.56, -0.39, 0, 0, 0, 0.032, 0.042, 0.028, false);
    } else if (spitter) {
      // gaunt ribbed chest under a torn open shirt, slight paunch, bile spilling down the front
      put(torso, 'ball', skin, 0, 0.27, 0.07, 0, 0, 0, 0.27, 0.26, 0.21);
      put(torso, 'ball', skin, 0, 0.52, 0.02, 0, 0, 0, 0.22, 0.21, 0.18);
      put(torso, 'ball', skin, 0, 0.63, 0.02, 0, 0, 0, 0.24, 0.11, 0.15);
      // exposed gore chest well with rib arcs poking through the open shirt
      put(torso, 'ball', gore, 0, 0.47, 0.13, 0.1, 0, 0, 0.135, 0.2, 0.07, false);
      for (let i = 0; i < 5; i++) {
        const ry = 0.375 + i * 0.052;
        const tilt = 1.08 - (i === 0 ? 0.1 : 0);
        put(torso, 'ribBone', bone, -0.085, ry, 0.195, 0.15, 0, tilt, 1.15, 1.22, 1.05, false);
        put(torso, 'ribBone', bone, 0.085, ry, 0.195, 0.15, 0, -tilt, 1.15, 1.22, 1.05, false);
      }
      // torn grey-green shirt: back shell, open front panels, ragged collar and hem
      put(torso, 'ball', cloth, 0, 0.46, -0.07, -0.08, 0, 0, 0.3, 0.26, 0.17);
      put(torso, 'ball', cloth, -0.2, 0.48, 0.05, 0.04, 0.32, 0.1, 0.115, 0.235, 0.17);
      put(torso, 'ball', cloth, 0.2, 0.48, 0.05, 0.04, -0.32, -0.1, 0.115, 0.235, 0.17);
      put(torso, 'ball', cloth, -0.17, 0.28, 0.11, 0.1, 0.35, 0.12, 0.115, 0.15, 0.12);
      put(torso, 'ball', cloth, -0.095, 0.6, 0.135, 0.3, 0, 0.5, 0.075, 0.1, 0.07, false);
      put(torso, 'ball', cloth, 0.1, 0.595, 0.13, 0.3, 0, -0.5, 0.075, 0.095, 0.07, false);
      put(torso, 'rag', cloth, -0.16, 0.33, 0.19, 0.12, 0, 0.15, 0.9, 0.75, 0.8, false);
      put(torso, 'rag', cloth, 0.17, 0.35, -0.15, -0.1, 0, -0.12, 0.85, 0.85, 0.8, false);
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
        put(torso, 'ball', this.fungus, side * 0.41, 0.25, 0.19, 0, 0, 0, 0.062, 0.058, 0.046, false);
      }
      // growths across the belly front: big fungal-tan boils, skin lumps, gore cysts and a few glowing pustules
      const bellyZ = (x: number, y: number) =>
        0.24 + 0.42 * Math.sqrt(Math.max(0.05, 1 - (x / 0.44) ** 2 - ((y - 0.12) / 0.4) ** 2));
      const bellyGrowths: Array<[number, number, number, THREE.Material]> = [
        [-0.14, 0.05, 0.095, this.fungus],
        [0.15, 0.17, 0.1, this.fungus],
        [0.02, 0.32, 0.072, this.fungus],
        [-0.25, 0.2, 0.06, gore],
        [0.28, 0.05, 0.054, this.fungus],
        [-0.05, -0.09, 0.072, this.fungus],
        [0.21, -0.12, 0.052, skin],
        [-0.27, -0.02, 0.046, boil],
        [0.07, 0.44, 0.046, skin],
        [-0.17, 0.4, 0.04, gore],
        [0.31, 0.22, 0.04, boil],
        [-0.33, 0.13, 0.036, skin],
        [0.09, -0.2, 0.04, boil],
        [-0.13, -0.17, 0.034, gore],
        [-0.3, 0.3, 0.036, this.fungus],
        [0.25, 0.33, 0.032, skin],
        [-0.22, 0.36, 0.026, boil],
        [0.16, 0.36, 0.026, gore],
        [0.34, -0.02, 0.03, this.fungus],
      ];
      for (const [gx, gy, gr, gmat] of bellyGrowths) {
        put(torso, 'ball', gmat, gx, gy, bellyZ(gx, gy) - gr * 0.15, 0, 0, 0, gr, gr * 0.92, gr * 0.68, false);
      }
      // pec and back growths
      put(torso, 'ball', this.fungus, -0.15, 0.53, 0.375, 0, 0, 0, 0.05, 0.046, 0.036, false);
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
        [-0.16, 0.56, 0.08, this.fungus],
        [0.17, 0.48, 0.07, gore],
        [0.02, 0.66, 0.055, boil],
        [0.22, 0.62, 0.045, this.fungus],
        [-0.24, 0.42, 0.06, boil],
        [-0.05, 0.38, 0.05, bone],
        [0.1, 0.3, 0.06, this.fungus],
        [-0.19, 0.26, 0.045, gore],
        [0.28, 0.2, 0.04, boil],
        [-0.3, 0.16, 0.04, this.fungus],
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
      put(torso, 'ball', skin, 0, 0.25, 0.02, 0, 0, 0, 0.155, 0.245, 0.13);
      put(torso, 'ball', skin, 0, 0.52, 0.03, 0, 0, 0, 0.225, 0.215, 0.165);
      // sloped trapezius muscles running from the neck out to the shoulders
      for (const side of [-1, 1]) {
        put(torso, 'ball', skin, side * 0.15, 0.685, -0.01, 0, 0, -side * 0.41, 0.13, 0.04, 0.075, false);
      }
      // neck tendons from behind the skull down to the breastbone
      for (const side of [-1, 1]) {
        put(torso, 'ribBone', skin, side * 0.036, 0.675, 0.14, -0.5, 0, -side * 0.25, 1.2, 1.35, 1.1, false);
      }
      put(torso, 'ball', gore, 0, 0.622, 0.155, 0, 0, 0, 0.05, 0.03, 0.032, false);
      // prominent clavicles out to both shoulders
      for (const side of [-1, 1]) {
        put(torso, 'ribBone', bone, side * 0.118, 0.616, 0.15, 0, side * 0.32, -side * 1.62, 1.05, 1.55, 1.05, false);
      }
      // sternum ridge with gore notches and a faint ember in the wound
      put(torso, 'ribBone', bone, 0, 0.5, 0.172, 0.12, 0, 0, 1.2, 1.5, 1.15, false);
      put(torso, 'ball', gore, -0.008, 0.562, 0.196, 0, 0, 0.2, 0.03, 0.022, 0.018, false);
      put(torso, 'ball', gore, 0.008, 0.5, 0.2, 0, 0, -0.15, 0.028, 0.026, 0.018, false);
      put(torso, 'ball', gore, 0, 0.44, 0.188, 0, 0, 0.1, 0.026, 0.03, 0.018, false);
      put(torso, 'ball', boil, 0, 0.5, 0.212, 0, 0, 0, 0.013, 0.02, 0.009, false);
      // ribcage: arcs fanning from the sternum across the chest and wrapping round the flanks
      const ribZ = [0.166, 0.166, 0.162, 0.152, 0.132];
      for (let i = 0; i < 5; i++) {
        for (const side of [-1, 1]) {
          put(torso, 'ribBone', bone, side * 0.078, 0.555 - i * 0.042, ribZ[i]!, 0, side * 0.22, -side * 1.62, 1.05, 1.3, 1.05, false);
          if (i < 4) {
            put(torso, 'ribBone', bone, side * 0.185, 0.53 - i * 0.048, 0.075, 0, side * 0.8, -side * 1.65, 1.05, 1.15, 1.05, false);
          }
        }
      }
      // gore sinew across the flanks
      for (const side of [-1, 1]) {
        put(torso, 'ball', gore, side * 0.13, 0.295 + side * 0.01, 0.084, 0.1, 0, -side * 0.32, 0.022, 0.085 + side * 0.012, 0.03, false);
        put(torso, 'ball', gore, side * 0.188, 0.4 - side * 0.015, 0.035, 0, 0, side * 0.2, 0.026, 0.07, 0.042, false);
      }
      // abdominal muscle blocks with a dark gore seam down the middle
      const abZ = [0.138, 0.123, 0.129];
      for (let r = 0; r < 3; r++) {
        for (const side of [-1, 1]) {
          put(torso, 'ball', skin, side * 0.051, 0.385 - r * 0.06, abZ[r]!, 0, 0, side * 0.08, 0.048, 0.038, 0.04, false);
        }
      }
      put(torso, 'ball', gore, 0, 0.33, 0.148, 0.06, 0, 0, 0.014, 0.15, 0.02, false);
      put(torso, 'ball', dark, 0, 0.215, 0.146, 0, 0, 0, 0.013, 0.018, 0.012, false);
    } else {
      // runner: emaciated torso in a torn short-sleeved shirt, ribs showing through an open chest tear
      put(torso, 'ball', skin, 0, 0.31, 0.01, 0, 0, 0, 0.175, 0.3, 0.13); // sunken belly
      put(torso, 'ball', skin, 0, 0.52, 0.02, 0, 0, 0, 0.205, 0.22, 0.135); // narrow gaunt chest
      put(torso, 'ball', cloth, 0, 0.45, -0.005, 0.05, 0, 0.08, 0.225, 0.3, 0.165); // torn shirt body
      // ragged shirt hem hanging in torn strips over the hips
      for (let i = 0; i < 4; i++) {
        const k = i - 1.5;
        put(torso, 'rag', cloth, k * 0.09, 0.17 - (i % 2) * 0.025, 0.12 - Math.abs(k) * 0.02, 0.12, 0, -k * 0.16, 0.5, 0.5 + ((i * 3) % 4) * 0.1, 0.72, false);
      }
      for (let i = 0; i < 3; i++) {
        put(torso, 'rag', cloth, (i - 1) * 0.09, 0.17, -0.125 + Math.abs(i - 1) * 0.02, -0.12, 0, -(i - 1) * 0.12, 0.55, 0.6 + (i % 2) * 0.24, 0.7, false);
      }
      // open V tear down the chest: dark cavity, exposed rib pairs and a gore strip
      put(torso, 'ball', dark, 0.005, 0.455, 0.145, 0.06, 0, 0.03, 0.07, 0.135, 0.04, false);
      for (let i = 0; i < 3; i++) {
        const y = 0.4 + i * 0.055;
        put(torso, 'ribBone', bone, 0.042, y, 0.17, 0.12, 0, -0.9, 0.68, 0.62 + (i % 2) * 0.14, 0.72, false);
        put(torso, 'ribBone', bone, -0.042, y - 0.008, 0.166, 0.12, 0, 0.9, 0.64, 0.58 + ((i + 1) % 2) * 0.14, 0.72, false);
      }
      put(torso, 'ball', gore, 0.01, 0.35, 0.15, 0, 0, 0.05, 0.034, 0.09, 0.028, false);
      // collarbone hints and torn collar flaps above the open shirt neck
      put(torso, 'ribBone', bone, -0.075, 0.612, 0.122, 0.32, 0.35, -1.32, 0.76, 0.72, 0.85, false);
      put(torso, 'ribBone', bone, 0.075, 0.608, 0.122, 0.32, -0.35, 1.32, 0.76, 0.72, 0.85, false);
      put(torso, 'rag', cloth, -0.095, 0.645, 0.06, 0.45, 0.25, 0.45, 0.6, 0.3, 0.75, false);
      put(torso, 'rag', cloth, 0.095, 0.64, 0.06, 0.45, -0.25, -0.45, 0.6, 0.3, 0.75, false);
      // shirt tear on the left flank: shallow rib hints + gore, spine knobs down the back
      put(torso, 'ball', dark, -0.175, 0.42, 0.075, 0.1, 0, 0.22, 0.035, 0.085, 0.045, false);
      for (let i = 0; i < 3; i++) {
        put(torso, 'ribBone', bone, -0.165, 0.36 + i * 0.06, 0.105, 0.2, 0, 0.95, 0.9, 0.9 + i * 0.05, 0.9, false);
      }
      put(torso, 'ball', gore, -0.17, 0.36, 0.115, 0, 0, 0.2, 0.045, 0.07, 0.03, false);
      for (let i = 0; i < 3; i++) {
        put(torso, 'ball', bone, 0, 0.33 + i * 0.12, -0.15, 0, 0, 0, 0.027, 0.032, 0.027, false);
      }
      put(torso, 'ball', boil, -0.21, 0.51, -0.085, 0, 0, 0, 0.02, 0.024, 0.018, false);
    }

    // shoulders (asymmetric organic deltoids)
    const shW = heavy ? 0.45 : bloater ? 0.34 : 0.27;
    const shY = 0.57;
    const shoulderDrop = shambler ? 0.035 : heavy ? 0.03 : bloater ? 0.02 : 0.015;
    const armLx = -(shW + (heavy ? 0.09 : bloater ? 0.05 : 0.03));
    const armRx = shW + (heavy ? 0.08 : bloater ? 0.05 : 0.03);
    const armLy = shY + 0.02;
    const armRy = shY - shoulderDrop;
    const deltoid = heavy ? 0.27 : bloater ? 0.14 : 0.09;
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
      put(torso, 'ball', this.fungus, armLx - 0.03, armLy + 0.12, 0.05, 0, 0, 0, 0.085, 0.075, 0.06, false);
      put(torso, 'ball', this.fungus, armRx + 0.04, armRy + 0.12, 0.03, 0, 0, 0, 0.095, 0.085, 0.065, false);
      put(torso, 'ball', gore, armLx + 0.02, armLy + 0.02, 0.12, 0, 0, 0, 0.05, 0.05, 0.04, false);
      put(torso, 'ball', boil, armRx + 0.1, armRy + 0.02, -0.02, 0, 0, 0, 0.045, 0.045, 0.035, false);
      put(torso, 'ball', boil, armLx - 0.09, armLy - 0.02, -0.02, 0, 0, 0, 0.04, 0.04, 0.035, false);
      put(torso, 'ball', this.fungus, -0.18, 0.7, -0.06, 0, 0, 0, 0.06, 0.055, 0.05, false);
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
      const longArm = heavy ? heavyArmLen : shambler || screamer ? 1.1 : bloater ? 0.84 : 1;
      if (screamer) handScale *= 1.18; // oversize clawed hands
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
        put(arm, 'ball', this.fungus, side * 0.08, -0.14, 0.03, 0, 0, 0, 0.06, 0.055, 0.045, false);
        put(arm, 'ball', this.fungus, -side * 0.075, -0.25, 0.02, 0, 0, 0, 0.05, 0.05, 0.04, false);
        put(arm, 'ball', boil, side * 0.02, -0.12, 0.085, 0, 0, 0, 0.035, 0.033, 0.026, false);
        put(arm, 'ball', gore, -side * 0.02, -0.32, 0.08, 0, 0, 0, 0.038, 0.036, 0.028, false);
        put(arm, 'ball', this.fungus, side * 0.03, -0.24, -0.075, 0, 0, 0, 0.055, 0.05, 0.04, false);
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
      for (let i = 0; i < fingerCount; i++) {
        const t = fingerCount === 4 ? (i - 1.5) / 1.65 : i - 1;
        const fg = new THREE.Group();
        fg.position.set(t * 0.052 * handScale, -0.065 * handScale, 0.012 * handScale);
        const spread = shambler || screamer ? 1.35 : 1;
        fg.rotation.set(0.38 + (i % 2) * 0.2, t * 0.25 * spread, -t * 0.18 * spread);
        hand.add(fg);
        const fs = handScale * (i === 1 ? 1.1 : 0.95);
        put(fg, 'finger', skin, 0, -0.055 * handScale, 0, 0, 0, 0, fs, handScale, fs, false);
        put(
          fg,
          'claw',
          bone,
          0,
          (heavy ? -0.165 : -0.135) * handScale,
          0,
          Math.PI,
          0,
          0,
          handScale * (heavy ? 0.74 : 1),
          handScale * (heavy ? (i === fingerCount - 1 ? 1.55 : 1.38) : i === fingerCount - 1 ? 1.15 : 0.95),
          handScale * (heavy ? 0.74 : 1),
          false,
        );
      }
      return fore;
    };

    const foreL = buildArm(armL, -1, shambler, heavy ? 2.6 : bloater ? 1.28 : spitter ? 0.85 : shambler ? 0.86 : 0.98, heavy ? 2.7 : bloater ? 1.25 : shambler ? 1.15 : 1);
    // runner: torn short sleeves on both upper arms (bare forearms)
    const foreR = buildArm(armR, 1, shambler, heavy ? 2.6 : bloater ? 1.24 : spitter ? 0.82 : shambler ? 0.84 : 0.95, heavy ? 2.7 : bloater ? 1.25 : shambler ? 1.15 : 1);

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
    head.position.set(0, heavy ? 0.72 : screamer ? 0.78 : bloater ? 0.58 : 0.7, heavy ? 0.11 : shambler ? 0.085 : bloater ? 0.1 : 0.03);
    if (bloater) head.scale.setScalar(0.82);
    if (screamer) head.scale.setScalar(0.9); // smaller skull on the tall lean frame
    torso.add(head);
    e.parts.head = head;
    if (bloater) {
      // short fat neck stub: tiny head sunk between the shoulder humps
      put(torso, 'ball', skin, 0, 0.58, 0.06, 0.15, 0, 0, 0.15, 0.11, 0.14, false);
    } else {
      put(torso, 'ball', skin, 0, screamer ? 0.69 : 0.64, 0.05, 0.35, 0, 0, 0.09, screamer ? 0.18 : 0.13, 0.09, false);
    }
    const hs = heavy ? 0.95 : 1;
    put(head, 'ball', skin, 0, 0.16, 0.07, 0.08, 0, 0.03, 0.19 * hs, 0.21 * hs, 0.2 * hs);
    put(head, 'ball', skin, 0, 0.235, 0.155, 0.2, 0, 0, 0.155 * hs, 0.035, 0.055);
    put(head, 'ball', skin, 0, 0.075, 0.16, 0.05, 0, 0, 0.13 * hs, 0.075, 0.13);
    // hollow eye sockets + eyes (rat king/bloater keep glow; runner gets dim milky eyes;
    // clicker and shambler faces are covered by fungal plates instead)
    if (!spitter && !screamer) {
      put(head, 'ball', dark, -0.078, 0.178, 0.212, 0, 0, 0.12, (shambler ? 0.074 : 0.065) * hs, shambler ? 0.064 : 0.05, shambler ? 0.042 : 0.035, false);
      put(head, 'ball', dark, 0.085, 0.163, 0.202, 0, 0, -0.15, (shambler ? 0.068 : 0.06) * hs, shambler ? 0.066 : 0.055, shambler ? 0.042 : 0.035, false);
      const eyeMat = shambler ? bone : gm;
      const eyeK = shambler ? 0.78 : 1; // runner: tiny milky eyes deep in the sockets
      put(head, 'ball', eyeMat, -0.075, 0.175, 0.238, 0, 0, 0, 0.03 * hs * eyeK, 0.022 * hs * eyeK, 0.018 * eyeK, false);
      put(head, 'ball', eyeMat, 0.086, 0.163, 0.228, 0, 0, 0, 0.021 * hs * eyeK, 0.016 * hs * eyeK, 0.014 * eyeK, false);
    }
    // nose cavity
    put(head, 'ball', dark, 0.005, 0.125, 0.255, 0, 0, 0, 0.022, 0.028, 0.022, false);
    // gaping mouth + upper teeth
    put(head, 'ball', dark, 0, 0.055, 0.205, -0.15, 0, 0, 0.105 * hs, shambler ? 0.095 : 0.06, 0.085, false);
    for (let i = 0; i < 4; i++) {
      if (i === 1 && !heavy) continue;
      put(head, 'tooth', bone, (i - 1.5) * 0.05 * hs, 0.072, 0.25, Math.PI + 0.1, 0, 0, hs, hs * (i === 0 ? 1.3 : 1), hs, false);
    }
    // hinged lower jaw with crooked teeth
    const jaw = new THREE.Group();
    jaw.position.set(0, 0.1, 0.02);
    head.add(jaw);
    e.parts.jaw = jaw;
    put(jaw, 'ball', skin, 0, -0.065, 0.14, 0.15, 0, 0.02, 0.125 * hs, 0.065, 0.12 * hs);
    put(jaw, 'ball', skin, 0, -0.115, 0.1, 0, 0, 0, 0.075 * hs, 0.05, 0.075, false);
    for (let i = 0; i < 3; i++) {
      if (i === 2 && !heavy) continue;
      put(jaw, 'tooth', bone, (i - 1) * 0.05 * hs, -0.035, 0.225, 0.12, 0, 0, hs, hs, hs, false);
    }
    if (!heavy) {
      put(jaw, 'ball', gore, 0.02, -0.015, 0.16, 0.2, 0, 0.1, 0.045, 0.025, 0.09, false);
    }
    if (shambler) {
      // runner: skull-like sunken cheeks and a heavier brow under the bald scalp
      put(head, 'ball', dark, -0.098, 0.105, 0.205, 0.12, 0, 0.35, 0.036, 0.058, 0.032, false);
      put(head, 'ball', dark, 0.1, 0.1, 0.198, 0.12, 0, -0.35, 0.032, 0.054, 0.03, false);
      put(head, 'ball', skin, 0, 0.238, 0.13, 0.18, 0, 0, 0.165, 0.042, 0.075, false);
      put(head, 'ball', skin, -0.095, 0.238, 0.14, 0.1, 0, 0.4, 0.075, 0.03, 0.06, false);
      put(head, 'ball', skin, 0.095, 0.234, 0.14, 0.1, 0, -0.4, 0.075, 0.03, 0.06, false);
    }

    if (spitter) {
      // gore throat under the bloom (the clicker no longer spits)
      put(head, 'ball', gore, 0, -0.2, 0.07, 0, 0, 0, 0.15, 0.22, 0.13, false);
      put(head, 'ball', skin, 0, -0.25, 0.06, 0, 0, 0, 0.18, 0.19, 0.15, false);
      // open maw: wide dark gullet, gore lips/jowls and full rows of teeth (no eyes/face)
      put(head, 'ball', dark, 0, 0.045, 0.2, -0.12, 0, 0, 0.12, 0.08, 0.085, false);
      put(head, 'ball', gore, 0, 0.104, 0.215, 0, 0, 0, 0.115, 0.022, 0.05, false);
      put(head, 'ball', gore, -0.145, 0.07, 0.14, 0, 0, 0.15, 0.05, 0.09, 0.065, false);
      put(head, 'ball', gore, 0.145, 0.07, 0.14, 0, 0, -0.15, 0.05, 0.09, 0.065, false);
      put(head, 'ribBone', gore, -0.15, 0.125, 0.18, 0.05, 0, 0.1, 1.55, 1.55, 1.55, false);
      put(head, 'ribBone', gore, 0.15, 0.125, 0.18, 0.05, 0, -0.1, 1.55, 1.55, 1.55, false);
      // extra upper teeth: canines + the missing front tooth
      put(head, 'tooth', bone, -0.09, 0.058, 0.245, Math.PI + 0.12, 0, -0.18, 1.2, 1.65, 1.15, false);
      put(head, 'tooth', bone, 0.09, 0.058, 0.245, Math.PI + 0.12, 0, 0.18, 1.2, 1.65, 1.15, false);
      put(head, 'tooth', bone, -0.025, 0.068, 0.262, Math.PI + 0.08, 0, 0, 1.05, 1.1, 1, false);
      // extra lower teeth + gore lower lip
      put(jaw, 'tooth', bone, 0.05, -0.035, 0.225, 0.12, 0, 0, 1, 1, 1, false);
      put(jaw, 'tooth', bone, -0.085, -0.04, 0.205, 0.16, 0, 0.15, 1.1, 1.4, 1.05, false);
      put(jaw, 'tooth', bone, 0.085, -0.04, 0.205, 0.16, 0, -0.15, 1.1, 1.4, 1.05, false);
      put(jaw, 'ball', gore, 0, -0.018, 0.205, 0, 0, 0, 0.115, 0.026, 0.06, false);
      put(jaw, 'ball', gore, -0.115, -0.04, 0.13, 0, 0.3, 0.2, 0.045, 0.085, 0.07, false);
      put(jaw, 'ball', gore, 0.115, -0.04, 0.13, 0, -0.3, -0.2, 0.045, 0.085, 0.07, false);
      const mouth = new THREE.Object3D();
      mouth.position.set(0, 0.02, 0.28);
      head.add(mouth);
      e.parts.muzzles.push(mouth);
    }

    // legs with torn trousers, bare shins/feet and clawed toes
    for (const side of [-1, 1]) {
      const hip = new THREE.Group();
      hip.position.set(side * (heavy ? 0.27 : bloater ? 0.24 : 0.155), 0.92, 0);
      if (heavy) hip.rotation.z = side * 0.1;
      model.add(hip);
      const legThick = heavy ? 1.72 : bloater ? 1.22 : shambler ? 0.84 : 0.85;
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
        put(knee, 'spike', bone, 0, 0.02, 0.07, 0.5, 0, 0.2, 0.55, 0.45, 0.55, false);
      }
      if (heavy) {
        put(hip, 'spike', bone, side * 0.1, -0.16, 0.06, 0.1, 0, -side * 0.95, 0.75, 0.9, 0.42, false);
        put(knee, 'ribBone', bone, side * 0.06, 0.02, -0.02, 0.2, 0, -side * 0.8, 1.7, 1.4, 1.6, false);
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
    const armLen = heavy ? heavyArmLen : screamer ? 1.1 : bloater ? 0.84 : 1;
    if (!shambler && !spitter && !screamer && !bloater) {
      put(torso, 'spike', bone, -0.09, 0.67, 0.0, -0.35, 0, -0.55, 0.3, 1.05, 0.3, false);
      put(torso, 'spike', bone, 0.09, 0.68, -0.02, -0.4, 0, 0.6, 0.26, 0.95, 0.26, false);
      for (const [fore, side] of [
        [foreL, -1],
        [foreR, 1],
      ] as Array<[THREE.Group, number]>) {
        put(fore, 'spike', bone, side * 0.06, -0.16 * armLen, 0.03, 0.35, 0, side * 0.55, 0.28, 1.05, 0.28, false);
        put(fore, 'spike', bone, side * -0.02, -0.25 * armLen, 0.04, -0.2, 0, side * -0.45, 0.22, 0.8, 0.22, false);
      }
    }

    if (spitter) {
      // brain/coral fungal bloom swallowing the whole head: two lumpy hemispheres (cream cores,
      // warm ochre rim lobes) over the cap base, split by a gore centre crease
      put(head, 'capDome', this.fungus, 0, 0.25, 0.045, 0.12, 0, 0, 0.3, 0.2, 0.28);
      put(head, 'ball', gore, 0, 0.16, 0.11, 0, 0, 0, 0.2, 0.04, 0.15, false);
      for (const side of [-1, 1]) {
        const o = side < 0 ? 0.012 : 0; // lopsided growth
        put(head, 'ball', this.fungus, side * 0.155, 0.3 + o, 0.06, 0, 0, side * 0.12, 0.155, 0.165, 0.15);
        put(head, 'ball', bone, side * 0.105, 0.28, 0.19, 0, 0, side * 0.1, 0.085, 0.115, 0.06, false);
        put(head, 'ball', this.fungus, side * 0.18, 0.41 + o, 0.15, 0, 0, 0, 0.09, 0.1, 0.08);
        put(head, 'ball', bone, side * 0.135, 0.47 + o, 0.055, 0, 0, 0, 0.095, 0.105, 0.085);
        put(head, 'ball', this.fungus, side * 0.255, 0.425 + o, 0.045, 0, 0, 0, 0.085, 0.09, 0.08);
        put(head, 'ball', this.fungus, side * 0.345, 0.32 + o, 0.03, 0, 0, 0, 0.08, 0.085, 0.08);
        put(head, 'ball', bone, side * 0.325, 0.215 + o, 0.07, 0, 0, 0, 0.07, 0.065, 0.072);
        put(head, 'ball', this.fungus, side * 0.235, 0.17 + o, 0.14, 0, 0, 0, 0.075, 0.065, 0.072);
        put(head, 'ball', bone, side * 0.135, 0.56 + o, 0.035, 0, 0, 0, 0.06, 0.07, 0.06);
        put(head, 'ball', this.fungus, side * 0.27, 0.27 + o, -0.07, 0, 0, 0, 0.085, 0.09, 0.075);
        put(head, 'ball', this.fungus, side * 0.115, 0.3 + o, -0.095, 0, 0, 0, 0.13, 0.15, 0.11);
        put(head, 'ball', bone, side * 0.17, 0.44 + o, -0.07, 0, 0, 0, 0.09, 0.1, 0.08);
      }
      // narrow gore folds splitting the hemispheres front and back + glowing nodules in the folds
      put(head, 'ball', gore, 0, 0.3, 0.195, 0, 0, 0, 0.014, 0.155, 0.06, false);
      put(head, 'ball', gore, 0, 0.3, 0.03, 0, 0, 0, 0.014, 0.16, 0.12, false);
      put(head, 'ball', boil, -0.1, 0.43, 0.185, 0, 0, 0, 0.028, 0.032, 0.024, false);
      put(head, 'ball', boil, 0.11, 0.42, 0.19, 0, 0, 0, 0.026, 0.03, 0.022, false);
      put(head, 'ball', boil, 0.02, 0.565, 0.095, 0, 0, 0, 0.026, 0.028, 0.024, false);
      put(head, 'ball', boil, -0.285, 0.34, 0.08, 0, 0, 0, 0.024, 0.026, 0.022, false);
      // bile strands streaming from the maw and drooping off the lower jaw
      put(jaw, 'drip', this.slime, -0.075, -0.15, 0.19, 0.12, 0, 0.1, 1.6, 2.1, 1.6, false);
      put(jaw, 'drip', this.slime, -0.015, -0.165, 0.215, 0.05, 0, -0.05, 1.85, 2.6, 1.85, false);
      put(jaw, 'drip', this.slime, 0.055, -0.15, 0.2, -0.08, 0, -0.08, 1.45, 1.8, 1.45, false);
      put(jaw, 'ribBone', this.slime, 0.095, -0.175, 0.17, 0.1, 0, -0.15, 1.1, 1.9, 1.1, false);
      put(jaw, 'drip', this.slime, 0.115, -0.235, 0.155, 0.05, 0, 0.2, 1.05, 1.6, 1.05, false);
      put(jaw, 'ball', this.slime, -0.015, -0.31, 0.2, 0, 0, 0, 0.036, 0.046, 0.036, false);
      put(jaw, 'ball', this.slime, 0.06, -0.225, 0.19, 0, 0, 0.1, 0.03, 0.04, 0.03, false);
      put(head, 'drip', this.slime, 0.02, -0.035, 0.262, 0.15, 0, 0, 1.4, 1.5, 1.4, false);
      put(head, 'ball', this.slime, 0.035, -0.115, 0.268, 0, 0, 0, 0.03, 0.04, 0.03, false);
      // prominent fungal pustules clustered on both shoulders and upper back
      for (const side of [-1, 1]) {
        const o = side < 0 ? 0.02 : 0;
        put(torso, 'ball', this.fungus, side * 0.325, 0.645 + o, 0.01, 0, 0, side * 0.2, 0.075, 0.07, 0.072, false);
        put(torso, 'ball', this.fungus, side * 0.39, 0.57 + o, 0.02, 0, 0, side * 0.35, 0.052, 0.055, 0.052, false);
        put(torso, 'ball', bone, side * 0.27, 0.665 + o, -0.05, 0, 0, 0, 0.052, 0.05, 0.055, false);
        put(torso, 'ball', bone, side * 0.28, 0.62 + o, -0.135, 0, 0, 0, 0.055, 0.058, 0.055, false);
        put(torso, 'ball', boil, side * 0.36, 0.59 + o, 0.075, 0, 0, 0, 0.036, 0.034, 0.032, false);
        put(torso, 'ball', boil, side * 0.3, 0.69 + o, 0.03, 0, 0, 0, 0.028, 0.026, 0.026, false);
        put(torso, 'ball', boil, side * 0.2, 0.665 + o, -0.16, 0, 0, 0, 0.03, 0.028, 0.028, false);
      }
      put(torso, 'ball', this.fungus, 0, 0.67, -0.12, 0, 0, 0, 0.065, 0.06, 0.06, false);
      put(torso, 'ball', bone, -0.06, 0.6, -0.185, 0, 0, 0, 0.05, 0.055, 0.045, false);
      put(torso, 'ball', this.fungus, 0.08, 0.57, -0.185, 0, 0, 0, 0.052, 0.05, 0.048, false);
      put(torso, 'ball', boil, 0.02, 0.61, -0.195, 0, 0, 0, 0.035, 0.033, 0.03, false);
      put(torso, 'ball', boil, -0.1, 0.555, -0.19, 0, 0, 0, 0.028, 0.027, 0.026, false);
      // bile beading off the shoulder growths
      put(torso, 'drip', this.slime, 0.3, 0.6, 0.09, 0.1, 0, 0.18, 1.1, 1.2, 1.1, false);
      put(torso, 'ball', this.slime, 0.285, 0.52, 0.13, 0, 0, 0, 0.04, 0.05, 0.032, false);
    } else if (screamer) {
      // raw skull face: sunken sockets with dim kind-glow eyes, gaping toothy maw
      put(head, 'ball', dark, -0.076, 0.176, 0.225, 0, 0, 0.12, 0.064, 0.05, 0.036, false);
      put(head, 'ball', dark, 0.083, 0.166, 0.216, 0, 0, -0.15, 0.06, 0.052, 0.036, false);
      put(head, 'ball', gm, -0.073, 0.173, 0.249, 0, 0, 0, 0.019, 0.015, 0.018, false);
      put(head, 'ball', gm, 0.081, 0.163, 0.24, 0, 0, 0, 0.017, 0.014, 0.018, false);
      // deep dark maw behind the teeth so the scream reads as a gaping void
      put(head, 'ball', dark, 0, 0.04, 0.16, -0.15, 0, 0, 0.082, 0.1, 0.075, false);
      // full rows of bared teeth in front of the maw (cream skull grin)
      for (let i = 0; i < 5; i++) {
        const t = i - 2;
        put(head, 'tooth', bone, t * 0.031, 0.071, 0.274 - Math.abs(t) * 0.004, Math.PI - 0.12, 0, 0, 1.2, t === 0 ? 1.05 : 0.98, 1.1, false);
        put(jaw, 'tooth', bone, t * 0.026, -0.03, 0.246 - Math.abs(t) * 0.005, 0.1, 0, 0, 1.1, t === 0 ? 1.0 : 0.9, 1, false);
      }
      // just two small bony spurs on the shoulders (no big fans)
      put(torso, 'spike', bone, -0.27, 0.665, -0.03, -0.25, 0.1, -0.35, 0.34, 0.62, 0.3, false);
      put(torso, 'spike', bone, 0.275, 0.66, -0.04, -0.3, -0.1, 0.42, 0.3, 0.56, 0.28, false);
    } else if (bloater) {
      // bald boil-studded head: heavy angry brow, neck rolls, sunken glowing eyes in deep dark sockets
      put(head, 'ball', skin, -0.082, 0.222, 0.215, 0, 0, -0.28, 0.075, 0.03, 0.042, false);
      put(head, 'ball', skin, 0.088, 0.212, 0.205, 0, 0, 0.28, 0.07, 0.028, 0.042, false);
      put(head, 'ball', skin, 0, -0.04, 0.03, 0, 0, 0, 0.15, 0.09, 0.14, false);
      put(head, 'ball', dark, -0.078, 0.175, 0.235, 0, 0, 0.1, 0.08, 0.054, 0.028, false);
      put(head, 'ball', dark, 0.086, 0.164, 0.232, 0, 0, -0.12, 0.074, 0.05, 0.026, false);
      put(head, 'ball', gm, -0.076, 0.177, 0.257, 0, 0, 0, 0.044, 0.028, 0.017, false);
      put(head, 'ball', gm, 0.086, 0.166, 0.25, 0, 0, 0, 0.036, 0.023, 0.015, false);
      // boil clusters over scalp, temples and jaw sides (+ a few bony nodules), face kept readable
      const headGrowths: Array<[number, number, number, number, number, THREE.Material]> = [
        [0.03, 0.34, 0.02, 0.062, 0.8, this.fungus],
        [-0.11, 0.31, 0.01, 0.045, 0.85, gore],
        [0.12, 0.285, -0.06, 0.05, 0.8, gore],
        [-0.05, 0.25, -0.13, 0.068, 0.75, this.fungus],
        [0.08, 0.2, -0.14, 0.05, 0.8, this.fungus],
        [-0.17, 0.245, 0.075, 0.042, 0.85, this.fungus],
        [0.168, 0.265, 0.06, 0.055, 0.8, this.fungus],
        [-0.145, 0.07, 0.155, 0.036, 0.85, gore],
        [0.148, 0.085, 0.15, 0.038, 0.85, this.fungus],
        [-0.08, 0.34, 0.05, 0.036, 0.85, bone],
      ];
      for (const [gx, gy, gz, gs, sq, gmat] of headGrowths) {
        put(head, 'ball', gmat, gx, gy, gz, 0, 0, 0, gs, gs * sq, gs * 0.8, false);
      }
      // slime pooled in the gaping maw
      put(head, 'ball', this.slime, 0, 0.02, 0.235, 0, 0, 0, 0.06, 0.03, 0.035, false);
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
        put(fore, 'ball', this.fungus, side * 0.065, -0.08, 0.02, 0, 0, 0, 0.05, 0.048, 0.038, false);
        put(fore, 'ball', this.fungus, -side * 0.06, -0.2, 0.03, 0, 0, 0, 0.045, 0.042, 0.034, false);
        put(fore, 'ball', boil, side * 0.01, -0.1, 0.07, 0, 0, 0, 0.032, 0.03, 0.024, false);
        put(fore, 'ball', gore, -side * 0.04, -0.22, 0.065, 0, 0, 0, 0.03, 0.03, 0.024, false);
        put(fore, 'drip', this.slime, side * 0.06, -0.34, 0.04, 0, 0, 0, 1.3, 0.85, 1.3, false);
        put(fore, 'drip', this.slime, -side * 0.04, -0.31, 0.02, 0, 0, 0, 1, 0.55, 1, false);
      }
    } else if (heavy) {
      // rat king: roaring skull head framed by a jagged bone crown and spiked shoulders
      head.scale.setScalar(1.16);
      put(torso, 'ball', skin, 0, 0.66, 0.04, 0.1, 0, 0, 0.16, 0.17, 0.15, false);
      // bony brow, cheekbones and forehead plates framing the glowing eyes
      put(head, 'ball', bone, 0, 0.315, 0.105, 0.3, 0, 0, 0.09, 0.04, 0.075, false);
      put(head, 'ball', bone, -0.08, 0.24, 0.2, 0.15, 0.1, -0.24, 0.1, 0.032, 0.06, false);
      put(head, 'ball', bone, 0.085, 0.233, 0.19, 0.15, -0.1, 0.22, 0.092, 0.03, 0.058, false);
      put(head, 'ball', bone, 0, 0.215, 0.225, 0.1, 0, 0.05, 0.035, 0.045, 0.045, false);
      put(head, 'ball', bone, -0.115, 0.112, 0.19, 0, 0.15, 0.22, 0.06, 0.036, 0.065, false);
      put(head, 'ball', bone, 0.118, 0.108, 0.185, 0, -0.15, -0.22, 0.058, 0.034, 0.062, false);
      put(head, 'ball', dark, 0.005, 0.125, 0.25, 0, 0, 0, 0.03, 0.036, 0.03, false);
      // gaping roaring maw with long fangs
      put(head, 'ball', dark, 0, 0.01, 0.13, 0.1, 0, 0, 0.132, 0.155, 0.1, false);
      for (let i = 0; i < 4; i++) {
        put(head, 'tooth', bone, (i - 1.5) * 0.045, 0.075, 0.268, Math.PI + 0.1, 0, 0, 1.3, 1.35, 1.3, false);
      }
      put(head, 'tooth', bone, -0.12, 0.045, 0.245, Math.PI + 0.16, 0, 0.14, 1.6, 2.3, 1.5, false);
      put(head, 'tooth', bone, 0.12, 0.045, 0.245, Math.PI + 0.16, 0, -0.14, 1.6, 2.3, 1.5, false);
      put(head, 'tooth', bone, -0.1, 0.06, 0.252, Math.PI + 0.12, 0, 0.06, 1.15, 1.25, 1.15, false);
      put(head, 'tooth', bone, 0.1, 0.06, 0.252, Math.PI + 0.12, 0, -0.06, 1.15, 1.25, 1.15, false);
      // broad lower jaw with fangs and tongue
      put(jaw, 'ball', skin, -0.08, -0.06, 0.115, 0, 0, 0.12, 0.075, 0.062, 0.105, false);
      put(jaw, 'ball', skin, 0.08, -0.06, 0.115, 0, 0, -0.12, 0.075, 0.062, 0.105, false);
      put(jaw, 'ball', bone, 0, -0.078, 0.2, 0.1, 0, 0, 0.105, 0.045, 0.075, false);
      put(jaw, 'ball', gore, 0, -0.025, 0.15, 0.25, 0, 0, 0.06, 0.028, 0.085, false);
      for (let i = 0; i < 4; i++) {
        put(jaw, 'tooth', bone, (i - 1.5) * 0.035, -0.045, 0.26, 0.12, 0, 0, 1.22, 1.25, 1.22, false);
      }
      put(jaw, 'tooth', bone, -0.098, -0.035, 0.238, 0.16, 0, 0.12, 1.45, 1.9, 1.35, false);
      put(jaw, 'tooth', bone, 0.098, -0.035, 0.238, 0.16, 0, -0.12, 1.45, 1.9, 1.35, false);
      // horns sprouting from the skull temples
      put(head, 'spike', bone, -0.14, 0.28, 0.03, -0.45, 0.1, 0.72, 0.68, 1.35, 0.42, false);
      put(head, 'spike', bone, 0.15, 0.27, 0.02, -0.48, -0.1, -0.78, 0.62, 1.2, 0.4, false);
      // jagged bone crown fanning tall and wide behind the skull
      put(torso, 'spike', bone, 0.03, 0.94, -0.2, -0.35, 0, 0.04, 1.05, 2.9, 0.62, false);
      put(torso, 'spike', bone, -0.22, 0.92, -0.12, -0.3, 0, 0.42, 0.9, 2.35, 0.54, false);
      put(torso, 'spike', bone, 0.24, 0.9, -0.13, -0.34, 0, -0.46, 0.88, 2.15, 0.52, false);
      put(torso, 'spike', bone, -0.38, 0.84, -0.14, -0.26, 0, 0.85, 0.98, 2.15, 0.58, false);
      put(torso, 'spike', bone, 0.41, 0.82, -0.14, -0.28, 0, -0.88, 0.9, 2.0, 0.54, false);
      put(torso, 'spike', bone, -0.5, 0.76, -0.16, -0.2, 0, 1.1, 0.8, 1.65, 0.48, false);
      put(torso, 'spike', bone, 0.5, 0.74, -0.17, -0.24, 0, -1.05, 0.72, 1.5, 0.44, false);
      // collar and upper-back mane sweeping back
      put(torso, 'spike', bone, -0.12, 0.76, -0.3, -0.9, 0, 0.3, 0.72, 1.75, 0.46, false);
      put(torso, 'spike', bone, 0.14, 0.74, -0.31, -1.0, 0, -0.35, 0.68, 1.6, 0.44, false);
      put(torso, 'spike', bone, -0.34, 0.68, -0.25, -0.85, 0, 0.6, 0.68, 1.5, 0.42, false);
      put(torso, 'spike', bone, 0.36, 0.66, -0.26, -0.9, 0, -0.62, 0.62, 1.35, 0.38, false);
      put(torso, 'spike', bone, 0.02, 0.54, -0.37, -1.05, 0, 0.05, 0.72, 1.35, 0.42, false);
      put(torso, 'spike', bone, -0.2, 0.48, -0.33, -0.95, 0, 0.45, 0.62, 1.15, 0.38, false);
      put(torso, 'spike', bone, 0.22, 0.5, -0.33, -0.98, 0, -0.48, 0.6, 1.12, 0.36, false);
      put(torso, 'spike', bone, 0, 0.34, -0.33, -1.15, 0, 0, 0.58, 1.0, 0.36, false);
      // shoulder spikes
      put(torso, 'spike', bone, armLx - 0.01, armLy + 0.14, -0.02, -0.22, 0, 0.5, 0.7, 1.3, 0.44, false);
      put(torso, 'spike', bone, armLx - 0.12, armLy + 0.03, 0.02, -0.15, 0, 0.92, 0.58, 1.0, 0.38, false);
      put(torso, 'spike', bone, armLx + 0.06, armLy + 0.07, 0.15, 0.2, 0, 0.55, 0.5, 0.85, 0.34, false);
      put(torso, 'spike', bone, armRx + 0.01, armRy + 0.18, -0.02, -0.25, 0, -0.5, 0.66, 1.2, 0.42, false);
      put(torso, 'spike', bone, armRx + 0.11, armRy + 0.06, 0.02, -0.18, 0, -0.95, 0.55, 0.92, 0.36, false);
      put(torso, 'spike', bone, armRx - 0.06, armRy + 0.1, 0.16, 0.15, 0, -0.6, 0.46, 0.78, 0.32, false);
      // asymmetric fused growth lumps and exposed sinew on shoulder, back and hip
      put(torso, 'ball', skin, armLx - 0.02, armLy + 0.06, -0.16, 0.15, 0, 0.2, 0.2, 0.18, 0.17, false);
      put(torso, 'ball', gore, armLx - 0.04, armLy + 0.02, 0.16, 0, 0, 0.25, 0.12, 0.15, 0.07, false);
      put(torso, 'ball', skin, armRx - 0.15, armRy + 0.08, -0.26, 0.15, 0, -0.15, 0.18, 0.2, 0.16, false);
      put(torso, 'ball', gore, armRx + 0.02, armRy + 0.04, 0.17, 0, 0, -0.25, 0.1, 0.13, 0.06, false);
      put(torso, 'ribBone', bone, armRx - 0.18, armRy + 0.1, -0.26, -0.5, -0.2, -0.6, 2.0, 1.5, 1.8, false);
      put(torso, 'ball', skin, -0.37, 0.14, -0.02, 0, 0, 0.15, 0.16, 0.19, 0.18, false);
      put(torso, 'spike', bone, -0.43, 0.18, 0.02, -0.1, 0, 1.15, 0.65, 0.85, 0.4, false);
      put(torso, 'ball', gore, -0.45, 0.08, 0.05, 0, 0, 0.15, 0.08, 0.1, 0.08, false);
      put(torso, 'ribBone', bone, -0.3, 0.14, 0.12, -0.1, 0.45, 0.75, 1.5, 1.25, 1.3, false);
      // bone spurs along the massive forearms
      for (const [fore, side] of [
        [foreL, -1],
        [foreR, 1],
      ] as Array<[THREE.Group, number]>) {
        put(fore, 'spike', bone, side * 0.13, -0.07 * armLen, -0.04, -0.5, 0, -side * 1.15, 0.8, 1.5, 0.48, false);
        put(fore, 'spike', bone, side * 0.14, -0.2 * armLen, -0.03, -0.4, 0, -side * 1.25, 0.7, 1.32, 0.44, false);
        put(fore, 'spike', bone, side * 0.11, -0.32 * armLen, -0.01, -0.25, 0, -side * 1.1, 0.6, 1.08, 0.38, false);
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
    }

    // hit spheres (base units * scale)
    e.bodyY = (bloater ? 1.06 : 1.08) * s;
    e.bodyR = (heavy ? 0.84 : screamer ? 0.68 : bloater ? 0.88 : 0.74) * s;
    e.critY = (heavy ? 1.86 : screamer ? 2.02 : bloater ? 1.68 : spitter ? 2.02 : shambler ? 1.92 : 1.95) * s;
    e.critR = (heavy ? 0.3 : spitter ? 0.34 : bloater ? 0.21 : shambler ? 0.29 : 0.27) * s;
    e.critFwd = (heavy ? 0.34 : bloater ? 0.2 : shambler ? 0.24 : 0.14) * s; // runner's skull leads the hunched torso
    e.radius = (heavy ? 1.0 : screamer ? 0.58 : bloater ? 0.72 : 0.62) * s;

    e.sprite.scale.setScalar(heavy ? 6.1 : bloater ? 4.4 : screamer ? 3.2 : 2.95);
    e.sprite.position.set(0, (heavy ? 1.38 : 1.3) * s, 0);

    // charge glow anchor: brute fist, spitter throat/mouth, others head
    const anchor = e.parts.muzzles[0] ?? head;
    e.chargeSprite.position.set(0, 0, 0);
    anchor.add(e.chargeSprite);
    e.chargeSprite.scale.setScalar(heavy ? 2.7 : 1.4);

    // Ink outlines on torso + head masses (limbs excluded to save draw calls).
    addInkOutline(torso, undefined, this.inkMat);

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
      const baseY = e.hitBaseY;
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

  damage(e: Enemy, amount: number, crit: boolean): boolean {
    if (e.state === 'dying' || e.state === 'spawning') return false;
    // Bloater fungal plates absorb body shots; crits (headshots) bypass the armor.
    if (e.kind === 'bloater' && !crit) amount *= 0.4;
    e.hp -= amount;
    e.flash = 1;
    if (e.kind === 'bloater') {
      // small green spore puff on every hit (visual only)
      this.effects.explode(this.tmpA.set(e.pos.x, 1.05 * e.modelScale, e.pos.z), 0.24, this.sporeColor, false);
    }
    // small knockback from the hit
    if (e.kind !== 'brute') {
      e.vel.x *= 0.86;
      e.vel.z *= 0.86;
    }
    if (e.hp <= 0) {
      this.kill(e, crit);
    }
    return true;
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
      if (!this.damage(e, damage, false)) continue;
      hits++;
      const kb = e.kind === 'brute' ? 2.2 : e.kind === 'bloater' ? 4.5 : 7.5;
      e.vel.x += nx * kb;
      e.vel.z += nz * kb;
      e.stunnedTimer = Math.max(e.stunnedTimer, e.kind === 'brute' ? 0.25 : 0.8);
      if (e.state === 'active' && e.kind !== 'brute') {
        e.chargeT = 0;
        e.telegraph = 0;
      }
    }
    return hits;
  }

  private kill(e: Enemy, crit: boolean): void {
    e.hp = 0;
    e.state = 'dying';
    e.dyingT = 0;
    e.chargeT = 0;
    e.slamT = 0;
    e.dashWindT = 0;
    e.dashT = 0;
    e.telegraph = 0;
    e.chargeSprite.visible = false;
    const isBrute = e.kind === 'brute';
    const isBloater = e.kind === 'bloater';
    const baseY = e.hitBaseY;
    const fxPos = this.tmpC.set(e.pos.x, baseY + (isBrute ? 2.2 : e.kind === 'crawler' ? 0.5 : 1.2), e.pos.z);
    // blood splat on the floor
    this.effects.ring(this.tmpB.set(e.pos.x, 0.06, e.pos.z), this.bloodColor, {
      from: 0.3,
      to: isBrute ? 3.4 : 1.7,
      life: isBrute ? 0.6 : 0.45,
      strength: 0.9,
    });
    if (isBrute) {
      this.effects.explode(fxPos, 2.4, e.fxColor, true);
      this.effects.shockwave(this.tmpA.set(e.pos.x, 0, e.pos.z), e.fxColor, 12);
      this.audio.kill(true);
      this.host.shake(1.1);
    } else if (isBloater) {
      // toxic rupture: the lingering spore cloud is handled by sporeZones in update()
      this.effects.explode(fxPos, 1.9, e.fxColor, false);
      this.effects.shockwave(this.tmpA.set(e.pos.x, 0, e.pos.z), e.fxColor, 4.5);
      this.audio.kill(false);
      this.host.shake(0.35);
      this.sporeZones.push({
        x: e.pos.x,
        z: e.pos.z,
        r: 3.5,
        life: 6,
        tick: 0,
        puffT: 0.35,
        color: e.fxColor.clone(),
      });
    } else {
      this.effects.explode(fxPos, e.kind === 'spitter' || e.kind === 'screamer' ? 1.25 : e.kind === 'crawler' ? 1.05 : 0.95, e.fxColor, false);
      this.audio.kill(false);
      if (e.kind === 'spitter') this.host.shake(0.25);
    }
    this.host.onKilled(e, crit);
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

    const px = playerFeet.x;
    const pz = playerFeet.z;
    const chestY = playerFeet.y + 1.15;
    this.flowTimer -= dt;
    if (this.flowTimer <= 0) {
      this.flowTimer = 0.2;
      updateFlowField(px, pz);
    }

    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i]!;
      e.flash = Math.max(0, e.flash - dt * 6.5);
      e.lungeT = Math.max(0, e.lungeT - dt * 4.5);
      e.armKick = Math.max(0, e.armKick - dt * 6);

      // ------------------------------------------------------------ dying
      if (e.state === 'dying') {
        e.dyingT += dt;
        const t = clamp(e.dyingT / 0.42, 0, 1);
        const k = 1 - t;
        e.scaleRoot.scale.set(e.modelScale * (1 + t * 0.18), e.modelScale * Math.max(0.02, k * k), e.modelScale * (1 + t * 0.18));
        e.scaleRoot.rotation.x += dt * 2.2;
        e.group.position.y = 0;
        const s = 1 - t;
        (e.sprite.material as THREE.SpriteMaterial).opacity = 0.36 * s;
        if (e.dyingT >= 0.42) {
          this.scene.remove(e.group);
          e.glowMat.dispose();
          (e.sprite.material as THREE.SpriteMaterial).dispose();
          e.chargeMat.dispose();
          this.enemies.splice(i, 1);
        }
        continue;
      }

      // ------------------------------------------------------------ spawning
      if (e.state === 'spawning') {
        e.stateT += dt;
        const t = clamp(e.stateT / 0.72, 0, 1);
        const k = easeOutCubic(t);
        const glowK = Math.min(2.0, 1 + (1 - k) * 1.4 + Math.sin(e.stateT * 30) * 0.25 * (1 - k));
        e.glowMat.color.setRGB(e.glowBase[0] * glowK, e.glowBase[1] * glowK, e.glowBase[2] * glowK);
        (e.sprite.material as THREE.SpriteMaterial).opacity = 0.25 + 0.55 * k;
        e.hitBaseY = 0;
        // ground-rise: claw up out of the floor
        e.group.position.set(e.pos.x, -1.9 * e.modelScale * (1 - k), e.pos.z);
        if (e.stateT >= 0.72) {
          e.state = 'active';
          e.stateT = 0;
          e.scaleRoot.scale.setScalar(e.modelScale);
          e.group.position.y = 0;
          e.scaleRoot.rotation.x = 0;
        }
        continue;
      }

      // ------------------------------------------------------------ active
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
          this.effects.ring(this.tmpA.set(e.pos.x, 1.9 * e.modelScale, e.pos.z), e.fxColor, {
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

      // ambient groans drifting out of the fog
      e.moanT -= dt;
      if (e.moanT <= 0) {
        e.moanT = rand(4.5, 11) * (e.kind === 'brute' ? 0.55 : e.kind === 'crawler' ? 0.8 : 1);
        if (dist < 34) {
          if (e.kind === 'bloater' || e.kind === 'screamer') this.audio.wheeze();
          else this.audio.moan(e.kind === 'brute' || (e.kind === 'spitter' && Math.random() < 0.25));
        }
      }

      const speedMul = e.speedMul * (e.enraged ? 1.35 : 1) * (e.phase2 ? 1.15 : 1);
      const blindWalker = e.kind === 'spitter' || e.kind === 'screamer';
      const sightRange = blindWalker ? 0 : e.kind === 'brute' ? 32 : e.kind === 'bloater' ? 20 : e.kind === 'crawler' ? 22 : 28;
      const seesPlayer = !blindWalker && dist < sightRange && !segmentBlocked(e.pos.x, e.pos.z, px, pz);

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
          e.group.position.set(e.pos.x, e.group.position.y, e.pos.z);
          e.group.rotation.y = e.yaw;
          e.telegraph = 0;
          e.chargeT = 0;
          e.slamT = 0;
          e.lungeT = 0;
          e.dashWindT = 0;
          e.dashT = 0;
          if (e.chargeSprite.visible) e.chargeSprite.visible = false;
          this.updateGlow(e, 1);
          continue;
        }
      }

      if (e.kind === 'crawler') {

        e.hitBaseY = 0;
        e.slamCd -= dt;
        e.attackCd -= dt;
        e.yaw = Math.atan2(dx, dz);
        // stalker: out of sight and not close enough to pounce — lurk low and slow
        const hasLOS = !segmentBlocked(e.pos.x, e.pos.z, px, pz);
        const stalking = !hasLOS && dist > 3.5;
        let vx = 0;
        let vz = 0;
        if (stalking) {
          e.chargeT = 0;
          e.slamT = 0;
          e.telegraph = 0;
          const sp = 5.4 * speedMul * 0.25;
          vx = (blocked ? stX : nx) * sp;
          vz = (blocked ? stZ : nz) * sp;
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
            const fx = this.tmpA.set(e.pos.x + nx * 0.6, 0.55, e.pos.z + nz * 0.6);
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
        e.group.position.set(e.pos.x, Math.sin(cyc * 2 + 0.5) * 0.022 * crawl + Math.sin(elapsed * 2.6 + e.phase) * 0.008 - (stalking ? 0.13 : 0) - e.telegraph * 0.04, e.pos.z);
        const roll = Math.sin(elapsed * 3.1 + e.phase) * 0.05 + sw * 0.15 * (0.35 + 0.65 * crawl) + (e.slamT > 0 || stalking ? 0 : e.strafeDir * 0.2);
        e.group.rotation.set(e.slamT > 0 ? -0.18 : stalking ? 0.08 : 0.02 + Math.sin(cyc * 2) * 0.025 * crawl, e.yaw + sw * 0.05 * crawl, roll);
        const pulse = 1 + e.lungeT * 0.2 + e.telegraph * 0.08;
        e.scaleRoot.scale.set(pulse, pulse * (stalking ? 0.9 : 1), pulse * (1 + e.lungeT * 0.16));
        // scuttle limbs: long arms alternate pulls with opposite hind leg; wind-up coils, lunge thrusts
        const windup = e.chargeT > 0 ? e.telegraph : 0;
        const lunge = e.slamT > 0 ? 1 : 0;
        const armSwing = sw * 0.42 * crawl;
        const armCoil = windup * 0.16 - lunge * 0.55;
        const legPounce = windup * 0.28 + lunge * 0.42;
        const legSwing = sw * 0.42 * crawl;
        if (e.parts.armL) {
          const ax = armSwing + armCoil;
          e.parts.armL.rotation.x = ax;
          e.parts.armL.rotation.z = -0.14 - windup * 0.16 + lunge * 0.05;
          const hand = e.parts.armL.userData.hand as THREE.Object3D | undefined;
          if (hand) hand.rotation.x = 1.19 - ax;
        }
        if (e.parts.armR) {
          const ax = -armSwing + armCoil;
          e.parts.armR.rotation.x = ax;
          e.parts.armR.rotation.z = 0.14 + windup * 0.16 - lunge * 0.05;
          const hand = e.parts.armR.userData.hand as THREE.Object3D | undefined;
          if (hand) hand.rotation.x = 1.19 - ax;
        }
        if (e.parts.legR) e.parts.legR.rotation.x = legSwing + legPounce;
        if (e.parts.legL) e.parts.legL.rotation.x = -legSwing + legPounce;
        if (e.parts.kneeR) e.parts.kneeR.rotation.x = -(legSwing + legPounce) * 0.92 - Math.max(0, -sw) * 0.34 * crawl * (1 - lunge);
        if (e.parts.kneeL) e.parts.kneeL.rotation.x = -(-legSwing + legPounce) * 0.92 - Math.max(0, sw) * 0.34 * crawl * (1 - lunge);
        // head hangs low and bobs with the scuttle, rears and gapes on wind-up and lunge
        if (e.parts.head) {
          e.parts.head.position.y = 0.395 + Math.sin(cyc * 2 + 0.8) * 0.016 * crawl + Math.sin(elapsed * 2.4 + e.phase) * 0.008 - windup * 0.03 + lunge * 0.02;
          e.parts.head.position.z = 0.345 + lunge * 0.03;
          e.parts.head.rotation.x = 0.1 + Math.sin(cyc * 2 + 0.6) * 0.08 * crawl + Math.sin(elapsed * 1.1 + e.phase) * 0.05 - windup * 0.28 - lunge * 0.2;
          e.parts.head.rotation.y = Math.sin(elapsed * 1.3 + e.phase) * 0.11;
          e.parts.head.rotation.z = Math.sin(elapsed * 1.9 + e.phase) * 0.08 - roll * 0.5;
        }
        if (e.parts.jaw) {
          const open = e.chargeT > 0 ? 0.3 + e.telegraph * 0.65 : e.slamT > 0 ? 0.8 : 0.3;
          e.parts.jaw.rotation.x = damp(e.parts.jaw.rotation.x, open, 14, dt);
        }
        if (e.chargeT > 0 || e.slamT > 0) {
          e.chargeSprite.visible = true;
          e.chargeMat.opacity = (0.45 + e.telegraph * 0.6) * 0.98;
          e.chargeSprite.scale.setScalar(1.0 + e.telegraph * 0.95);
        } else if (e.chargeSprite.visible) {
          e.chargeSprite.visible = false;
        }
        this.updateGlow(e, 1 + e.telegraph * 0.8);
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
      }
      const dashing = heavy && e.dashT > 0;
      if (dashing) {
        const dashSpeed = 16 * Math.max(0.85, e.speedMul) * (e.enraged ? 1.15 : 1);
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
          this.tmpA.set(e.pos.x - e.dashDirX * 0.6, 1.2 * e.modelScale, e.pos.z - e.dashDirZ * 0.6),
          e.fxColor,
          true,
        );
      }
      e.hitBaseY = 0;
      e.group.position.set(e.pos.x, 0, e.pos.z);

      // gait + parts
      const spd = Math.hypot(e.vel.x, e.vel.z);
      const gaitAmt = clamp(spd / (baseSpeed * speedMul), 0, 1);
      e.gait += dt * (heavy ? 2.1 + spd * 1.45 : bloater ? 2.6 + spd * 1.8 : 3.2 + spd * 2.4);
      const swing = Math.sin(e.gait) * (heavy ? 0.5 : 0.55) * gaitAmt;
      const legL = e.parts.legL!;
      const legR = e.parts.legR!;
      legL.rotation.x = swing * (shambler ? 0.9 : bloater ? 0.7 : heavy ? 1.1 : 1);
      legR.rotation.x = -swing * (shambler ? 1.15 : bloater ? 0.8 : heavy ? 1.1 : 1);
      e.parts.kneeL!.rotation.x = (heavy ? 0.14 : 0) + Math.max(0, -Math.sin(e.gait)) * (heavy ? 0.82 : shambler ? 0.95 : 0.7) * gaitAmt;
      e.parts.kneeR!.rotation.x =
        (heavy ? 0.14 : 0) + Math.max(0, Math.sin(e.gait)) * (heavy ? 0.82 : shambler ? 0.98 : 0.7) * gaitAmt;

      const breath = Math.sin(elapsed * 1.7 + e.phase) * 0.02;
      const bodyBob = Math.abs(Math.sin(e.gait)) * (heavy ? 0.095 : bloater ? 0.06 : shambler ? 0.075 : spitter ? 0.052 : 0.045) * gaitAmt;
      const model = e.scaleRoot;
      const dashCrouch = heavy && e.dashWindT > 0 ? clamp(1 - e.dashWindT / 0.6, 0, 1) : 0;
      model.position.y = bodyBob - dashCrouch * 0.22;
      model.rotation.x = charging
        ? e.slamT > 0
          ? -0.1
          : e.dashWindT > 0
            ? -0.24
            : -0.05
        : heavy
          ? Math.sin(e.gait * 2 + 0.6) * 0.05 * gaitAmt
          : shambler
            ? 0.08 * gaitAmt
            : 0;
      model.rotation.z = Math.sin(e.gait) * (shambler ? 0.085 : bloater ? 0.115 : spitter ? 0.06 : heavy ? 0.055 : 0.032) * gaitAmt;
      if (bloater) model.position.x = Math.sin(e.gait) * 0.06 * gaitAmt;
      if (e.parts.torso) {
        if (spitter) {
          // top-heavy bloom sways with the slow deliberate shamble
          e.parts.torso.rotation.z = Math.sin(e.gait) * 0.085 * gaitAmt + Math.sin(elapsed * 0.9 + e.phase) * 0.03;
          e.parts.torso.rotation.x = 0.16 + Math.sin(e.gait) * 0.035 * gaitAmt + breath * 0.8;
        } else if (bloater) {
          // waddle: belly mass lags the hip roll and jiggles with each step
          const jiggle = Math.sin(e.gait * 2 - 1.1) * gaitAmt;
          e.parts.torso.rotation.z = Math.sin(e.gait - 0.45) * 0.17 * gaitAmt + Math.sin(elapsed * 1.1 + e.phase) * 0.045;
          e.parts.torso.rotation.x = 0.16 + Math.sin(e.gait - 0.9) * 0.05 * gaitAmt - jiggle * 0.02;
          const pulse = 1 + Math.sin(e.gait * 2 - 0.6) * 0.035 * gaitAmt + breath * 1.2;
          e.parts.torso.scale.set(pulse, 1 + (pulse - 1) * 0.35, pulse * (1 + Math.sin(e.gait * 2 - 0.9) * 0.02 * gaitAmt));
        } else {
          e.parts.torso.rotation.z = Math.sin(e.gait) * (heavy ? 0.065 : shambler ? 0.07 : 0.05) * gaitAmt + Math.sin(elapsed * 0.9 + e.phase) * 0.015;
          if (shambler) e.parts.torso.rotation.y = -Math.sin(e.gait) * 0.14 * gaitAmt;
        }
        if (heavy) {
          // lurching stomp: shoulders roll and the chest heaves with each heavy step
          e.parts.torso.rotation.x = 0.22 + Math.sin(e.gait * 2 + 0.3) * 0.065 * gaitAmt + breath * 1.5;
          e.parts.torso.rotation.y = Math.sin(e.gait) * 0.09 * gaitAmt;
        }
      }
      if (screamer && e.parts.torso) {
        // tall shambling lurch: shoulders rock with the step, chest arches back through the scream wind-up
        const sway = Math.sin(e.gait) * gaitAmt;
        model.rotation.z = Math.sin(e.gait) * 0.06 * gaitAmt + Math.sin(elapsed * 0.9 + e.phase) * 0.02;
        e.parts.torso.rotation.x =
          0.07 + Math.sin(elapsed * 1.4 + e.phase) * 0.03 + Math.sin(e.gait * 2 + 0.6) * 0.025 * gaitAmt - e.telegraph * 0.22;
        e.parts.torso.rotation.y = sway * 0.09;
        e.parts.torso.rotation.z = Math.sin(e.gait) * 0.085 * gaitAmt + Math.sin(elapsed * 1.1 + e.phase) * 0.045;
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
        armL.rotation.x = 0.26 + sway * 0.1 + breath + float * 0.06 - fling * 0.28;
        armL.rotation.z = -0.74 - sway * 0.05 - float2 * 0.05 - fling * 0.42;
        armR.rotation.x = 0.26 - sway * 0.1 - e.armKick * 0.35 + breath * 0.6 + float * 0.06 - fling * 0.28;
        armR.rotation.z = 0.74 + sway * 0.05 + float2 * 0.05 + fling * 0.42;
        for (const [arm, side] of [
          [armL, -1],
          [armR, 1],
        ] as Array<[THREE.Object3D, number]>) {
          const fore = arm.userData.fore as THREE.Object3D | undefined;
          if (!fore) continue;
          fore.rotation.x = -0.45 + fling * 0.7 + breath * 0.5;
          fore.rotation.z = side * (0.42 + float * 0.07 + fling * 1.55);
        }
      } else if (shambler) {
        // runner: right arm raised high with spread claw, left arm lower and wide, both pumping with the stride
        armL.rotation.x = -0.92 + swing * 0.62 + breath;
        armL.rotation.z = -0.5 - swing * 0.15;
        armR.rotation.x = -1.68 - swing * 0.66 - e.armKick * 0.65 + breath * 0.6;
        armR.rotation.z = 0.22 + swing * 0.12;
      } else if (bloater) {
        // heavy waddle: arms held out from the sides, bent, swaying with the roll
        const roll = Math.sin(e.gait) * gaitAmt;
        const lag = Math.sin(e.gait - 0.7) * gaitAmt;
        armL.rotation.x = -0.34 + swing * 0.16 + breath - lag * 0.18;
        armL.rotation.z = -0.58 - roll * 0.1 - breath;
        armR.rotation.x = -0.48 - swing * 0.18 - e.armKick * 0.6 + breath * 0.6 + lag * 0.18;
        armR.rotation.z = 0.54 - roll * 0.1 + breath;
      } else if (heavy) {
        const roll = Math.sin(e.gait) * 0.07 * gaitAmt;
        armL.rotation.x = -0.5 - swing * 0.58 + breath;
        armL.rotation.z = -0.46 + roll;
        armR.rotation.x = -0.56 + swing * 0.58 - e.armKick * 0.55 + breath * 0.6;
        armR.rotation.z = 0.48 - roll;
      } else if (spitter) {
        // clicker: arms hang slightly wide with a slow sway, one hand dragged by the shamble
        const sway = Math.sin(elapsed * 0.9 + e.phase) * 0.04;
        armL.rotation.x = -0.14 + swing * 0.17 + breath + sway * 0.5;
        armL.rotation.z = -0.38 - sway;
        armR.rotation.x = -0.18 - swing * 0.15 - e.armKick * 0.55 + breath * 0.6 - sway * 0.5;
        armR.rotation.z = 0.4 + sway;
      } else {
        armL.rotation.x = -0.34 + swing * 0.22 + breath;
        armL.rotation.z = -0.28;
        armR.rotation.x = -0.38 - swing * 0.18 - e.armKick * 0.4 + breath * 0.6;
        armR.rotation.z = 0.3;
      }
      if (e.slamT > 0) {
        // raise the left arm high before the slam
        const k = clamp(1 - e.slamT / 0.55, 0, 1);
        armL.rotation.x = -0.1 - k * 2.4;
      }
      // head aims at the player; the blind clicker sweeps its head to listen instead
      const head = e.parts.head!;
      head.rotation.x =
        clamp(-Math.atan2(chestY - (bloater ? 1.68 : 1.95) * e.modelScale, dist), -0.5, 0.5) * 0.7 -
        (screamer ? e.telegraph * 0.7 : 0) +
        (shambler || bloater ? 0.08 : spitter ? 0.06 : 0) +
        (heavy ? Math.sin(e.gait * 2 + 0.2) * 0.05 * gaitAmt : 0);
      head.rotation.y =
        spitter && !seesPlayer ? Math.sin(elapsed * 1.25 + e.phase) * 0.82 : clamp(dyaw, -0.5, 0.5) * 0.5;
      head.rotation.z =
        Math.sin(elapsed * 1.4 + e.phase) * (heavy ? 0.05 : 0.09) +
        Math.sin(elapsed * 27 + e.phase * 3) * (Math.sin(elapsed * 0.8 + e.phase) > 0.86 ? 0.09 : 0.006);
      if (bloater) {
        // head bobs and rolls a beat behind the body waddle; keep the face more forward so
        // the glowing eyes and drool read instead of staring at the floor
        head.rotation.x = head.rotation.x * 0.55 - 0.02 + Math.sin(e.gait * 2 - 0.6) * 0.07 * gaitAmt;
        head.rotation.z += Math.sin(e.gait - 0.5) * 0.1 * gaitAmt;
      }
      if (e.parts.jaw) {
        const baseJaw = heavy ? 0.4 : spitter ? 0.4 : screamer ? 0.52 : shambler ? 0.72 : 0.42;
        e.parts.jaw.rotation.x =
          baseJaw +
          Math.sin(elapsed * (heavy ? 1.9 : 2.2) + e.phase) * (heavy ? 0.12 : 0.06) +
          (heavy ? e.telegraph * 0.5 + Math.sin(e.gait * 2) * 0.06 * gaitAmt : screamer ? e.telegraph * 0.62 : spitter ? e.telegraph * 0.45 : 0);
        if (bloater) e.parts.jaw.rotation.x += Math.sin(e.gait * 2 - 0.4) * 0.06 * gaitAmt;
      }
      if (screamer) {
        // skull thrown back and lolling; jaw unhinges wider as the scream winds up
        const t = e.telegraph;
        head.rotation.x += -0.06 - Math.sin(elapsed * 1.35 + e.phase) * 0.055 - t * 0.16;
        head.rotation.y += Math.sin(elapsed * 0.75 + e.phase) * 0.09;
        head.rotation.z += Math.sin(elapsed * 1.5 + e.phase * 1.3) * 0.07 + Math.sin(e.gait) * 0.05 * gaitAmt;
        if (e.parts.jaw) e.parts.jaw.rotation.x += t * 0.2 + Math.cos(elapsed * 1.9 + e.phase) * 0.035 * (1 - t);
      }

      // heavy footsteps
      if (heavy) {
        const stepIndex = Math.floor(e.gait / Math.PI);
        if (stepIndex !== e.lastStep) {
          e.lastStep = stepIndex;
          if (gaitAmt > 0.2 && dist < 18) {
            this.audio.land();
            this.host.shake(0.16 * (1 - dist / 22));
          }
        }
      }

      // ------------------------------------------------------------ attacks
      e.attackCd -= dt;
      e.shootCd -= dt;
      e.slamCd -= dt;
      e.dashCd -= dt;

      // melee swipe / grab
      const meleeRange = heavy ? 3.6 : shambler ? 1.9 : 2.2;
      if (dist < meleeRange && e.attackCd <= 0 && e.slamT <= 0) {
        e.attackCd = heavy ? 1.6 : spitter ? 1.3 : 1.15;
        e.armKick = 1;
        // clickers have a deadly grab; shamblers also hit hard up close
        const dmg = (heavy ? 18 : spitter ? 24 : screamer ? 18 : shambler ? 12 : bloater ? 15 : 12) * e.dmgMul;
        this.host.hurtPlayer(dmg, e.pos);
        if (shambler && Math.random() < 0.5) this.audio.screech();
        else this.audio.zap();
        this.effects.flash(
          this.tmpA.set(e.pos.x + nx * 1.0, 1.3 * e.modelScale, e.pos.z + nz * 1.0),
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
              const fxFloor = this.tmpA.set(e.pos.x, 0.15, e.pos.z);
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
            this.effects.explode(this.tmpA.set(e.pos.x, 1.1 * e.modelScale, e.pos.z), 0.55, this.sporeColor, false);
            this.effects.ring(this.tmpA.set(e.pos.x, 1.0, e.pos.z), e.fxColor, {
              from: 0.4,
              to: 4.5,
              life: 0.5,
              strength: 1.1,
              vertical: true,
              face: this.tmpB.set(px, 1.0, pz),
            });
          }
        } else if (e.shootCd <= 0 && e.slamT <= 0) {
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

      this.updateGlow(e, 1);
    }

    // lingering bloater spore clouds: visual puffs + damage tick every 0.5s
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
          this.tmpA.set(z.x + rand(-1, 1) * z.r * 0.45, 0.45 + rand(0, 0.4), z.z + rand(-1, 1) * z.r * 0.45),
          0.32,
          z.color,
          false,
        );
      }
      if (z.tick <= 0) {
        if (Math.hypot(playerFeet.x - z.x, playerFeet.z - z.z) <= z.r && playerFeet.y < 2.2) {
          this.host.hurtPlayer(3, this.tmpA.set(z.x, 0.4, z.z));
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

    this.updateProjectiles(dt, playerFeet);
  }

  private updateGlow(e: Enemy, mul: number): void {
    const k = Math.min(
      2.2,
      mul * (1 + e.flash * 2.0 + e.telegraph * 1.1 + (e.enraged ? 0.45 : 0)) * (0.92 + 0.08 * Math.sin(this.elapsed * 6 + e.phase)),
    );
    e.glowMat.color.setRGB(e.glowBase[0] * k, e.glowBase[1] * k, e.glowBase[2] * k);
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
      // floor / building / boundary hit
      if (m.y <= 0.1 || pointBlocked(m.x, m.y, m.z)) {
        this.effects.impact(m.y <= 0.1 ? this.tmpA.set(m.x, 0.08, m.z) : m, p.fxColor, false);
        p.active = false;
        p.mesh.visible = false;
        p.sprite.visible = false;
        continue;
      }
      // player hit (vertical capsule approximated by a box check)
      const hitR = 0.42 + p.size;
      const dx = m.x - px;
      const dz = m.z - pz;
      if (dx * dx + dz * dz < hitR * hitR && m.y > py + 0.05 && m.y < py + 1.85) {
        this.host.hurtPlayer(p.damage, m);
        this.effects.impact(m, p.fxColor, true);
        p.active = false;
        p.mesh.visible = false;
        p.sprite.visible = false;
      }
    }
  }
}
