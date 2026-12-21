import * as THREE from 'three';
import type { AudioEngine } from './audio';
import { pointBlocked, resolveCircle, sampleFlow, segmentBlocked, segmentSteer, spawnPointAround, updateFlowField } from './city';
import { WORLD } from './constants';
import type { Effects } from './effects';
import { clamp, damp, easeOutCubic, rand, randBell, raySphere, TAU } from './utils';

export type EnemyKind = 'shambler' | 'crawler' | 'spitter' | 'brute';

interface EnemyParts {
  core?: THREE.Mesh;
  torso?: THREE.Object3D;
  head?: THREE.Object3D;
  jaw?: THREE.Object3D;
  sac?: THREE.Mesh;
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
  skin: THREE.MeshStandardMaterial;
  cloth: THREE.MeshStandardMaterial;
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
  private readonly pants: THREE.MeshStandardMaterial;
  private readonly bone: THREE.MeshStandardMaterial;
  private readonly gore: THREE.MeshStandardMaterial;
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

  constructor(scene: THREE.Scene, effects: Effects, audio: AudioEngine, glowTex: THREE.Texture, host: EnemyHost) {
    this.scene = scene;
    this.effects = effects;
    this.audio = audio;
    this.glowTex = glowTex;
    this.host = host;

    // Per-kind coloured-pencil bodies: matte decaying flesh and tattered cloth with
    // a soft same-hue emissive anchor so the sketch pass gives flat colour fills.
    const paint = (color: number, emissiveIntensity: number, roughness = 0.86) =>
      new THREE.MeshStandardMaterial({
        color,
        metalness: 0.02,
        roughness,
        envMapIntensity: 0.25,
        emissive: color,
        emissiveIntensity,
      });
    const glow = (r: number, g: number, b: number) => {
      const m = new THREE.MeshBasicMaterial({ toneMapped: false });
      m.color.setRGB(r, g, b);
      return m;
    };
    this.kinds = {
      shambler: {
        skin: paint(0x93a86e, 0.52, 0.88), // sickly olive-grey corpse skin
        cloth: paint(0x4b7d84, 0.72, 0.96), // faded teal torn shirt
        accent: glow(1.4, 1.9, 0.55),
      },
      crawler: {
        skin: paint(0xa9c18a, 0.5, 0.88), // pale corpse green
        cloth: paint(0x724a6d, 0.72, 0.96), // ragged plum shorts
        accent: glow(1.5, 2.0, 0.6),
      },
      spitter: {
        skin: paint(0xbcc74a, 0.55, 0.84), // bile yellow-green
        cloth: paint(0x80587a, 0.72, 0.96), // torn plum rags
        accent: glow(0.8, 2.3, 0.6),
      },
      brute: {
        skin: paint(0xa04a32, 0.58, 0.84), // bruised red-brown
        cloth: paint(0x503c52, 0.72, 0.96), // dark torn cloth
        accent: glow(2.4, 0.9, 0.22),
      },
    };
    this.dark = new THREE.MeshStandardMaterial({ color: 0x1a1216, roughness: 0.92, metalness: 0, envMapIntensity: 0.2 });
    this.pants = new THREE.MeshStandardMaterial({
      color: 0x8a5f70,
      roughness: 0.95,
      metalness: 0,
      envMapIntensity: 0.22,
      emissive: 0x8a5f70,
      emissiveIntensity: 0.85,
    });
    this.bone = new THREE.MeshStandardMaterial({
      color: 0xd8cda8,
      roughness: 0.72,
      metalness: 0,
      envMapIntensity: 0.3,
      emissive: 0xd8cda8,
      emissiveIntensity: 0.4,
    });
    this.gore = new THREE.MeshStandardMaterial({
      color: 0x7a2620,
      roughness: 0.66,
      metalness: 0,
      envMapIntensity: 0.22,
      emissive: 0x7a2620,
      emissiveIntensity: 0.68,
    });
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

  spawn(kind: EnemyKind, hp: number, speedMul: number, dmgMul: number): Enemy | null {
    if (this.enemies.length >= MAX_ENEMIES) return null;
    const pos = this.pickSpawnPoint(kind);

    // Per-kind readability: zombie eye glow and death/blood fx colours.
    let glowRgb: [number, number, number];
    let fxRgb: [number, number, number];
    if (kind === 'shambler') {
      glowRgb = [1.6, 2.2, 0.5];
      fxRgb = [1.45, 1.85, 0.38];
    } else if (kind === 'crawler') {
      glowRgb = [1.75, 2.3, 0.55];
      fxRgb = [1.55, 1.95, 0.42];
    } else if (kind === 'spitter') {
      glowRgb = [0.95, 2.4, 0.65];
      fxRgb = [0.85, 2.0, 0.55];
    } else {
      glowRgb = [2.6, 1.2, 0.3];
      fxRgb = [2.2, 0.5, 0.25];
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
      shootCd: rand(1.2, 2.2),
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
    };
    group.rotation.y = e.yaw;

    if (kind === 'crawler') this.buildCrawler(e);
    else this.buildZombie(e, kind === 'brute' ? 1.9 : kind === 'spitter' ? 1.05 : 1.0, kind);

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
    e.bodyY = 0.45;
    e.bodyR = 0.56;
    e.critY = 0.5;
    e.critR = 0.3;
    e.critFwd = 0.42;
    e.radius = 0.56;

    const K = this.kinds.crawler;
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

    // low slung, ragged torso: ribcage + haunches with torn shorts
    put(model, 'ball', skin, 0, 0.44, 0.02, 0.12, 0, 0, 0.23, 0.18, 0.33);
    put(model, 'ball', cloth, 0, 0.45, -0.22, -0.08, 0, 0, 0.195, 0.15, 0.17);
    put(model, 'ball', pants, 0, 0.41, -0.31, 0, 0, 0, 0.17, 0.14, 0.16);

    // exposed ribs down both flanks
    for (let i = 0; i < 3; i++) {
      const z = 0.16 - i * 0.12;
      put(model, 'ribBone', bone, -0.228, 0.45 - i * 0.015, z, 0.15, 0.35, 0.95, 1, 1.1 + i * 0.16, 1, false);
      put(model, 'ribBone', bone, 0.228, 0.45 - i * 0.015, z, 0.15, -0.35, -0.95, 1, 1.1 + i * 0.16, 1, false);
    }
    // spine ridge knobs along the arched back
    for (let i = 0; i < 4; i++) {
      const t = i / 3;
      const z = -0.32 + t * 0.68;
      const y = 0.51 + Math.sin(t * Math.PI) * 0.06 - t * 0.03;
      put(model, 'ball', bone, 0, y, z, -0.2 + t * 0.5, 0, 0, 0.04, 0.032, 0.045, false);
    }
    // ragged cloth strips caught on the body
    put(model, 'rag', cloth, 0.07, 0.4, 0.1, 0.4, 0.35, 0.25, 0.8, 0.55, 0.8, false);
    put(model, 'rag', cloth, -0.05, 0.37, -0.17, -0.25, -0.4, 0.35, 0.7, 0.45, 0.8, false);
    put(model, 'rag', pants, 0.1, 0.35, -0.3, -0.2, 0.7, -0.3, 0.75, 0.5, 0.8, false);
    // raw wound + glowing infection sores
    put(model, 'ball', gore, -0.19, 0.39, -0.08, 0, 0, 0.3, 0.045, 0.065, 0.085, false);
    put(model, 'ball', boil, 0.16, 0.575, 0.1, 0, 0, 0, 0.028, 0.032, 0.028, false);
    put(model, 'ball', boil, -0.1, 0.58, -0.2, 0, 0, 0, 0.024, 0.028, 0.024, false);

    // sunken feral head at the front
    const head = new THREE.Group();
    head.position.set(0, 0.44, 0.34);
    model.add(head);
    e.parts.head = head;
    put(model, 'ball', skin, 0, 0.45, 0.32, 0.5, 0, 0, 0.1, 0.12, 0.12, false);
    put(head, 'ball', skin, 0, 0.01, 0.13, 0.1, 0, 0.02, 0.145, 0.14, 0.19);
    put(head, 'ball', skin, 0, 0.065, 0.24, 0.2, 0, 0, 0.125, 0.03, 0.04, false);
    // asymmetric dark sockets + small dim eyes
    put(head, 'ball', dark, -0.062, 0.035, 0.285, 0, 0, 0.1, 0.048, 0.038, 0.028, false);
    put(head, 'ball', dark, 0.066, 0.018, 0.278, 0, 0, -0.12, 0.045, 0.04, 0.028, false);
    put(head, 'ball', gm, -0.06, 0.035, 0.305, 0, 0, 0, 0.022, 0.016, 0.014, false);
    put(head, 'ball', gm, 0.065, 0.02, 0.298, 0, 0, 0, 0.016, 0.012, 0.012, false);
    // gaping maw + jagged teeth
    put(head, 'ball', dark, 0, -0.035, 0.27, -0.12, 0, 0, 0.085, 0.045, 0.07, false);
    for (let i = 0; i < 3; i++) {
      if (i === 1) continue;
      put(head, 'tooth', bone, (i - 1) * 0.052, -0.018, 0.315, Math.PI, 0, 0, 1, 1.05 + (i === 0 ? 0.15 : 0), 1, false);
    }
    const jaw = new THREE.Group();
    jaw.position.set(0, -0.04, 0.16);
    head.add(jaw);
    e.parts.jaw = jaw;
    put(jaw, 'ball', skin, 0, -0.055, 0.15, 0.12, 0, 0, 0.1, 0.048, 0.14);
    for (let i = 0; i < 3; i++) {
      if (i === 0) continue;
      put(jaw, 'tooth', bone, (i - 1) * 0.05, -0.03, 0.26, 0.1, 0, 0, 0.95, 0.95, 0.95, false);
    }
    put(jaw, 'ball', gore, 0.01, -0.005, 0.17, 0, 0, 0.1, 0.035, 0.02, 0.07, false);

    // clawed crawl limbs
    for (const side of [-1, 1]) {
      const front = new THREE.Group();
      front.position.set(side * 0.25, 0.45, 0.26);
      model.add(front);
      put(front, 'ball', skin, side * 0.02, 0.02, 0, 0, 0, side * -0.2, 0.095, 0.1, 0.1, false);
      put(front, 'upperArm', skin, side * 0.03, -0.12, 0.02, 0.35, 0, side * 0.2, 0.92, 1.05, 0.92);
      put(front, 'ball', skin, side * 0.06, -0.25, 0.08, 0, 0, 0, 0.06, 0.055, 0.06, false);
      const fore = new THREE.Group();
      fore.position.set(side * 0.06, -0.25, 0.08);
      fore.rotation.x = -1.15;
      front.add(fore);
      put(fore, 'foreArm', skin, 0, -0.16, 0, 0, 0, 0, 0.85, 1.18, 0.85);
      const hand = new THREE.Group();
      hand.position.set(0, -0.35, 0.02);
      fore.add(hand);
      put(hand, 'ball', skin, 0, 0, 0, 0, 0, 0, 0.06, 0.04, 0.07, false);
      for (let i = 0; i < 3; i++) {
        const t = i - 1;
        const fg = new THREE.Group();
        fg.position.set(t * 0.036, -0.005, 0.055);
        fg.rotation.set(0.15, t * 0.22, 0);
        hand.add(fg);
        put(fg, 'finger', skin, 0, 0, 0.055, Math.PI / 2, 0, 0, 0.9, 0.9, 0.9, false);
        put(fg, 'claw', bone, 0, 0, 0.13, Math.PI / 2, 0, 0, 0.9, 0.9, 0.9, false);
      }

      const hind = new THREE.Group();
      hind.position.set(side * 0.23, 0.43, -0.25);
      model.add(hind);
      put(hind, 'ball', skin, side * 0.01, 0.02, 0, 0, 0, 0, 0.095, 0.1, 0.1, false);
      put(hind, 'thigh', skin, side * 0.03, -0.1, -0.06, 0.62, 0, side * 0.25, 0.9, 1, 0.9);
      const knee = new THREE.Group();
      knee.position.set(side * 0.05, -0.29, -0.2);
      hind.add(knee);
      put(knee, 'ball', skin, 0, 0, 0, 0, 0, 0, 0.06, 0.06, 0.06, false);
      put(knee, 'shin', skin, 0, -0.046, 0.207, -1.35, 0, 0, 0.8, 1, 0.8);
      put(knee, 'ball', skin, 0, -0.1, 0.43, 0.1, 0, 0, 0.06, 0.035, 0.12);
      for (let i = 0; i < 2; i++) {
        put(knee, 'claw', bone, (i - 0.5) * 0.045, -0.11, 0.52, Math.PI / 2, 0, 0, 0.8, 0.8, 0.8, false);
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

    e.sprite.scale.setScalar(2.5);
    e.sprite.position.set(0, 0.45, 0);
    e.chargeSprite.position.set(0, 0.46, 0.62);
    e.chargeSprite.scale.setScalar(1.05);

    g.updateMatrixWorld(true);
  }

  private buildZombie(e: Enemy, s: number, variant: 'shambler' | 'spitter' | 'brute'): void {
    const g = e.group;
    const model = new THREE.Group();
    model.scale.setScalar(s);
    g.add(model);
    e.scaleRoot = model;
    e.modelScale = s;
    e.hitBaseY = 0;
    e.parts.muzzles = [];

    const heavy = variant === 'brute';
    const spitter = variant === 'spitter';
    const shambler = variant === 'shambler';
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
    put(model, 'ball', pants, 0, 0.94, 0, 0, 0, 0, heavy ? 0.27 : 0.22, 0.17, 0.19);
    const strips = heavy ? 5 : 4;
    for (let i = 0; i < strips; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const back = i >= strips - 2;
      const sx = back ? (i % 2 === 0 ? -0.08 : 0.09) : side * (0.14 + (i % 2) * 0.02);
      const sz = back ? -0.15 : i % 2 === 0 ? 0.12 : -0.1;
      put(
        model,
        'rag',
        i === 2 ? cloth : pants,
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

    // hunched torso group
    const hunch = heavy ? 0.22 : spitter ? 0.16 : 0.13;
    const torso = new THREE.Group();
    torso.position.set(0, 0.98, 0.01);
    torso.rotation.x = hunch;
    model.add(torso);
    e.parts.torso = torso;

    if (heavy) {
      // massive bare torso, hunched back, exposed ribs and bone spikes
      put(torso, 'ball', skin, 0, 0.42, 0.04, 0, 0, 0, 0.42, 0.32, 0.29);
      put(torso, 'ball', skin, 0, 0.5, 0.09, 0.15, 0, 0, 0.34, 0.23, 0.26);
      put(torso, 'ball', skin, 0, 0.6, -0.1, -0.15, 0, 0, 0.4, 0.27, 0.27);
      put(torso, 'ball', skin, 0, 0.2, 0.05, 0, 0, 0, 0.3, 0.22, 0.24);
      for (let i = 0; i < 4; i++) {
        put(torso, 'ribBone', bone, -0.275, 0.32 + i * 0.075, 0.16, 0.25, 0.1, 0.85 - i * 0.04, 1, 1 + i * 0.1, 1, false);
      }
      for (let i = 0; i < 2; i++) {
        put(torso, 'ribBone', bone, 0.29, 0.38 + i * 0.09, 0.12, 0.2, 0, -0.95, 1, 1.15, 1, false);
      }
      for (let i = 0; i < 5; i++) {
        const t = i / 4;
        put(torso, 'ball', bone, 0, 0.22 + t * 0.5, -0.255 - Math.sin(t * Math.PI) * 0.045, -0.2, 0, 0, 0.055, 0.06, 0.06, false);
      }
      put(torso, 'spike', bone, -0.3, 0.72, -0.12, -0.35, 0, -0.65, 1.05, 1.2, 1.05, false);
      put(torso, 'spike', bone, 0.2, 0.75, -0.18, -0.5, 0, 0.38, 0.85, 1, 0.85, false);
      put(torso, 'spike', bone, 0.37, 0.58, -0.16, -0.25, 0, 0.95, 0.75, 0.9, 0.75, false);
      put(torso, 'spike', bone, -0.12, 0.8, -0.16, -0.65, 0, -0.2, 0.65, 0.8, 0.65, false);
      put(torso, 'ball', gore, 0.31, 0.46, 0.18, 0, 0, 0.3, 0.07, 0.11, 0.05, false);
      put(torso, 'ball', boil, -0.2, 0.56, -0.34, 0, 0, 0, 0.032, 0.042, 0.028, false);
      put(torso, 'rag', cloth, 0.05, 0.48, 0.27, 0.1, 0.2, 1.15, 1.15, 1.05, 0.8, false);
    } else if (spitter) {
      // bloated belly, skinny upper chest, torn vest scraps
      put(torso, 'ball', skin, 0, 0.26, 0.09, 0, 0, 0, 0.32, 0.29, 0.27);
      put(torso, 'ball', skin, 0, 0.5, 0.04, 0, 0, 0, 0.23, 0.22, 0.19);
      put(torso, 'ball', skin, 0, 0.63, 0.02, 0, 0, 0, 0.25, 0.12, 0.16);
      put(torso, 'ball', cloth, -0.19, 0.49, 0.04, 0, 0.2, 0.08, 0.1, 0.2, 0.17);
      put(torso, 'ball', cloth, 0.19, 0.49, 0.04, 0, -0.2, -0.08, 0.1, 0.2, 0.17);
      put(torso, 'rag', cloth, -0.16, 0.34, 0.18, 0.12, 0, 0.15, 0.9, 0.8, 0.8, false);
      put(torso, 'rag', cloth, 0.16, 0.35, -0.14, -0.1, 0, -0.12, 0.8, 0.85, 0.8, false);
      put(torso, 'ball', boil, -0.31, 0.58, -0.06, 0, 0, 0, 0.026, 0.03, 0.026, false);
    } else {
      // gaunt torso under a torn shirt, ribs showing on one side
      put(torso, 'ball', skin, 0, 0.3, 0.02, 0, 0, 0, 0.23, 0.28, 0.17);
      put(torso, 'ball', skin, 0, 0.52, 0.03, 0, 0, 0, 0.26, 0.23, 0.18);
      put(torso, 'ball', cloth, 0, 0.48, 0, 0.05, 0, 0.1, 0.275, 0.25, 0.19);
      for (let i = 0; i < 3; i++) {
        const side = i - 1;
        put(torso, 'rag', cloth, side * 0.16, 0.28, 0.06 + (i % 2) * 0.11, 0.08, 0, -side * 0.12, 1, 0.75 + (i === 1 ? 0.25 : 0), 0.8, false);
      }
      for (let i = 0; i < 3; i++) {
        put(torso, 'ribBone', bone, 0.255, 0.36 + i * 0.075, 0.07, 0.2, 0, -0.9, 1, 1.05, 1, false);
      }
      put(torso, 'ball', gore, -0.25, 0.4, 0.1, 0, 0, 0.25, 0.06, 0.09, 0.045, false);
      put(torso, 'ball', boil, -0.255, 0.52, -0.1, 0, 0, 0, 0.03, 0.035, 0.025, false);
      for (let i = 0; i < 3; i++) {
        put(torso, 'ball', bone, 0, 0.33 + i * 0.12, -0.175, 0, 0, 0, 0.04, 0.045, 0.04, false);
      }
    }

    // shoulders (asymmetric organic deltoids)
    const shW = heavy ? 0.36 : 0.27;
    const shY = 0.57;
    const shoulderDrop = shambler ? 0.035 : heavy ? 0.03 : 0.015;
    const armLx = -(shW + (heavy ? 0.08 : 0.03));
    const armRx = shW + (heavy ? 0.07 : 0.03);
    const armLy = shY + 0.02;
    const armRy = shY - shoulderDrop;
    const deltoid = heavy ? 0.21 : 0.09;
    put(torso, 'ball', skin, armLx, armLy, 0, 0, 0, 0, deltoid, deltoid * 1.05, deltoid);
    put(torso, 'ball', skin, armRx, armRy, 0.01, 0, 0, 0, deltoid * (heavy ? 1.08 : 0.92), deltoid, deltoid);

    const armL = new THREE.Group();
    armL.position.set(armLx, armLy, 0);
    torso.add(armL);
    e.parts.armL = armL;
    const armR = new THREE.Group();
    armR.position.set(armRx, armRy, 0.01);
    torso.add(armR);
    e.parts.armR = armR;

    const buildArm = (arm: THREE.Group, side: number, sleeve: boolean, thick: number, handScale: number): THREE.Group => {
      const longArm = heavy ? 1.14 : 1;
      put(arm, 'upperArm', sleeve ? cloth : skin, 0, -0.2 * longArm, 0, 0.02, 0, side * (heavy ? 0.1 : 0.04), thick, longArm, thick);
      if (sleeve) {
        put(arm, 'rag', cloth, side * 0.02, -0.34 * longArm, 0.01, 0.1, 0.2, side * 0.15, 0.85, 0.45, 0.9, false);
      } else if (!heavy) {
        // ragged bandage/wrap around upper arm
        put(arm, 'rag', cloth, side * 0.015, -0.26, 0.01, 0.15, 0.25, side * 0.28, 0.8, 0.3, 0.85, false);
      }
      put(arm, 'ball', sleeve ? cloth : skin, 0, -0.42 * longArm, 0.01, 0, 0, 0, 0.075 * thick, 0.07 * thick, 0.075 * thick, false);
      const fore = new THREE.Group();
      fore.position.set(0, -0.42 * longArm, 0.01);
      fore.rotation.x = heavy ? -0.35 : -0.45;
      arm.add(fore);
      put(fore, 'foreArm', skin, 0, -0.16 * longArm, 0, 0, 0, 0, thick * 1.02, longArm, thick * 1.02);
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
        fg.rotation.set(0.38 + (i % 2) * 0.2, t * 0.25, -t * 0.18);
        hand.add(fg);
        const fs = handScale * (i === 1 ? 1.1 : 0.95);
        put(fg, 'finger', skin, 0, -0.055 * handScale, 0, 0, 0, 0, fs, handScale, fs, false);
        put(fg, 'claw', bone, 0, -0.135 * handScale, 0, Math.PI, 0, 0, handScale, handScale * (i === fingerCount - 1 ? 1.15 : 0.95), handScale, false);
      }
      return fore;
    };

    const foreL = buildArm(armL, -1, shambler, heavy ? 1.55 : spitter ? 0.85 : 0.98, heavy ? 2.1 : 1);
    const foreR = buildArm(armR, 1, false, heavy ? 1.55 : spitter ? 0.82 : 0.95, heavy ? 2.1 : 1);

    if (heavy) {
      // volley origins at each massive clawed hand
      for (const fore of [foreL, foreR]) {
        const mz = new THREE.Object3D();
        mz.position.set(0, -0.39, 0.08);
        fore.add(mz);
        e.parts.muzzles.push(mz);
      }
      // ragged cloth wrapped around one upper arm
      put(armR, 'rag', cloth, 0.02, -0.22, 0, 0.12, 0.3, 0.25, 1, 0.5, 0.9, false);
    }

    // neck + skull-like head
    const head = new THREE.Group();
    head.position.set(0, 0.7, 0.03);
    torso.add(head);
    e.parts.head = head;
    put(torso, 'ball', skin, 0, 0.64, 0.06, 0.35, 0, 0, 0.1, 0.13, 0.1, false);
    const hs = heavy ? 1.15 : 1;
    put(head, 'ball', skin, 0, 0.16, 0.07, 0.08, 0, 0.03, 0.19 * hs, 0.21 * hs, 0.2 * hs);
    put(head, 'ball', skin, 0, 0.235, 0.155, 0.2, 0, 0, 0.155 * hs, 0.035, 0.055);
    put(head, 'ball', skin, 0, 0.075, 0.16, 0.05, 0, 0, 0.13 * hs, 0.075, 0.13);
    // hollow eye sockets + small dim glowing eyes (asymmetric)
    put(head, 'ball', dark, -0.078, 0.175, 0.215, 0, 0, 0.12, 0.065 * hs, 0.05, 0.035, false);
    put(head, 'ball', dark, 0.085, 0.16, 0.205, 0, 0, -0.15, 0.06 * hs, 0.055, 0.035, false);
    put(head, 'ball', gm, -0.075, 0.175, 0.238, 0, 0, 0, 0.03 * hs, 0.022 * hs, 0.018, false);
    put(head, 'ball', gm, 0.086, 0.163, 0.228, 0, 0, 0, 0.021 * hs, 0.016 * hs, 0.014, false);
    // nose cavity
    put(head, 'ball', dark, 0.005, 0.125, 0.255, 0, 0, 0, 0.022, 0.028, 0.022, false);
    // gaping mouth + upper teeth
    put(head, 'ball', dark, 0, 0.055, 0.205, -0.15, 0, 0, 0.105 * hs, 0.06, 0.085, false);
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

    if (spitter) {
      // swollen glowing bile sac at the throat, with drips from the jaw
      put(head, 'ball', skin, 0, -0.2, 0.06, 0, 0, 0, 0.19, 0.23, 0.16, false);
      const sac = put(head, 'ball', gm, 0, -0.2, 0.15, 0, 0, 0, 0.185, 0.215, 0.17, false);
      sac.userData.baseScale = sac.scale.clone();
      e.parts.sac = sac;
      put(jaw, 'ball', gm, -0.035, -0.06, 0.24, 0, 0, 0.2, 0.018, 0.035, 0.018, false);
      put(jaw, 'ball', gm, 0.045, -0.075, 0.22, 0, 0, -0.15, 0.014, 0.03, 0.014, false);
      const mouth = new THREE.Object3D();
      mouth.position.set(0, 0.02, 0.28);
      head.add(mouth);
      e.parts.muzzles.push(mouth);
    }

    // legs with torn trousers, bare shins/feet and clawed toes
    for (const side of [-1, 1]) {
      const hip = new THREE.Group();
      hip.position.set(side * (heavy ? 0.2 : 0.155), 0.92, 0);
      model.add(hip);
      const legThick = heavy ? 1.65 : shambler ? 0.95 : 0.85;
      const longPant = side < 0;
      put(hip, 'thigh', pants, 0, -0.22, 0, 0, 0, side * -0.02, legThick, heavy ? 1.12 : 1, legThick);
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
      const shinMat = longPant && !heavy ? pants : skin;
      put(knee, 'shin', shinMat, 0, -0.2, 0, 0, 0, 0, legThick * 0.95, 1, legThick * 0.95);
      if (!longPant) {
        put(knee, 'rag', cloth, side * 0.02, -0.24, 0, 0.05, 0, side * 0.25, 0.75, 0.4, 0.9, false);
      }
      const shoe = !heavy && side > 0;
      put(knee, 'ball', shoe ? dark : skin, 0, -0.38, 0.06, 0.05, 0, 0, 0.075 * legThick, 0.052, 0.14 * legThick);
      if (!shoe) {
        for (let t = 0; t < 3; t++) {
          put(knee, 'ball', skin, (t - 1) * 0.035 * legThick, -0.395, 0.17 * legThick, 0, 0, 0, 0.024, 0.022, 0.045, false);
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

    // hit spheres (base units * scale)
    e.bodyY = 1.08 * s;
    e.bodyR = 0.74 * s;
    e.critY = 1.95 * s;
    e.critR = (heavy ? 0.3 : 0.27) * s;
    e.critFwd = 0.14 * s;
    e.radius = (heavy ? 0.95 : 0.62) * s;

    e.sprite.scale.setScalar(heavy ? 5.6 : 2.95);
    e.sprite.position.set(0, 1.3 * s, 0);

    // charge glow anchor: brute fist, spitter throat/mouth, shambler head
    const anchor = shambler ? head : e.parts.muzzles[0]!;
    e.chargeSprite.position.set(0, 0, 0);
    anchor.add(e.chargeSprite);
    e.chargeSprite.scale.setScalar(heavy ? 2.7 : 1.4);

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

  damage(e: Enemy, amount: number, crit: boolean): boolean {
    if (e.state === 'dying' || e.state === 'spawning') return false;
    e.hp -= amount;
    e.flash = 1;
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

  private kill(e: Enemy, crit: boolean): void {
    e.hp = 0;
    e.state = 'dying';
    e.dyingT = 0;
    e.chargeT = 0;
    e.slamT = 0;
    e.telegraph = 0;
    e.chargeSprite.visible = false;
    const isBrute = e.kind === 'brute';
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
    } else {
      this.effects.explode(fxPos, e.kind === 'spitter' ? 1.25 : e.kind === 'crawler' ? 1.05 : 0.95, e.fxColor, false);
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
      // ambient groans drifting out of the fog
      e.moanT -= dt;
      if (e.moanT <= 0) {
        e.moanT = rand(4.5, 11) * (e.kind === 'brute' ? 0.55 : e.kind === 'crawler' ? 0.8 : 1);
        if (dist < 34) this.audio.moan(e.kind === 'brute' || (e.kind === 'spitter' && Math.random() < 0.25));
      }
      const nx = dx / dist;
      const nz = dz / dist;
      const speedMul = e.speedMul * (e.enraged ? 1.35 : 1);
      const steer = segmentSteer(e.pos.x, e.pos.z, px, pz);
      const blocked = steer.blocked;
      let stX = steer.nx;
      let stZ = steer.nz;
      if (blocked) {
        if (sampleFlow(e.pos.x, e.pos.z, this.flowTmp)) {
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

      if (e.kind === 'crawler') {

        e.hitBaseY = 0;
        e.slamCd -= dt;
        e.attackCd -= dt;
        e.yaw = Math.atan2(dx, dz);
        let vx = 0;
        let vz = 0;
        if (e.slamT > 0) {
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
        e.group.position.set(e.pos.x, Math.sin(elapsed * 7 + e.phase) * 0.015, e.pos.z);
        const roll = Math.sin(elapsed * 3.1 + e.phase) * 0.15 + (e.slamT > 0 ? 0 : e.strafeDir * 0.24);
        e.group.rotation.set(e.slamT > 0 ? -0.18 : 0, e.yaw, roll);
        const pulse = 1 + e.lungeT * 0.2 + e.telegraph * 0.08;
        e.scaleRoot.scale.set(pulse, pulse, pulse * (1 + e.lungeT * 0.16));
        // scuttle limbs
        const crawl = clamp(Math.hypot(e.vel.x, e.vel.z) / (5.4 * Math.max(0.8, speedMul)), 0, 1);
        const cyc = elapsed * 11 + e.phase;
        const pounce = e.slamT > 0 ? 0.4 : 0;
        if (e.parts.armL) e.parts.armL.rotation.x = Math.sin(cyc) * 0.5 * crawl + pounce;
        if (e.parts.legR) e.parts.legR.rotation.x = Math.sin(cyc) * 0.5 * crawl + pounce;
        if (e.parts.armR) e.parts.armR.rotation.x = -Math.sin(cyc) * 0.5 * crawl + pounce;
        if (e.parts.legL) e.parts.legL.rotation.x = -Math.sin(cyc) * 0.5 * crawl + pounce;
        // head lolls, jaw gapes during pounce wind-up and lunge
        if (e.parts.head) {
          e.parts.head.rotation.x = 0.08 + Math.sin(cyc * 0.5) * 0.07 - e.telegraph * 0.22 - (e.slamT > 0 ? 0.16 : 0);
          e.parts.head.rotation.y = Math.sin(elapsed * 1.3 + e.phase) * 0.1;
          e.parts.head.rotation.z = Math.sin(elapsed * 1.9 + e.phase) * 0.09;
        }
        if (e.parts.jaw) {
          const open = e.chargeT > 0 ? 0.16 + e.telegraph * 0.7 : e.slamT > 0 ? 0.72 : 0.16;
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

      // ------------------------------------------------------------ walkers (shambler + spitter + brute)
      const heavy = e.kind === 'brute';
      const spitter = e.kind === 'spitter';
      const shambler = e.kind === 'shambler';
      const baseSpeed = heavy ? 1.75 : spitter ? 2.65 : 2.2;

      // enrage brute at low health
      if (heavy && !e.enraged && e.hp < e.maxHp * 0.35) {
        e.enraged = true;
        this.host.shake(0.5);
        this.audio.waveStart();
        this.audio.moan(true);
      }

      // face the player
      const targetYaw = Math.atan2(dx, dz);
      let dyaw = targetYaw - e.yaw;
      dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
      e.yaw += dyaw * Math.min(1, dt * (heavy ? 2.6 : spitter ? 5.5 : 4.5));
      e.group.rotation.y = e.yaw;

      // movement
      const keepFar = heavy ? 11.5 : spitter ? 11 : 0;
      const keepNear = heavy ? 5.2 : spitter ? 6.2 : 0;
      const charging = e.chargeT > 0 || e.slamT > 0;
      let fwd = dist > keepFar ? 1 : dist < keepNear ? -0.9 : 0;
      if (charging) fwd *= 0.25;
      const strafeWeight = heavy ? 0.35 : spitter ? 0.8 : 0.22;
      const wfwd = blocked ? Math.max(0.65, fwd) : fwd;
      const wStrafe = blocked ? 0.12 : strafeWeight;
      const vx = ((blocked ? stX : nx) * wfwd + -nz * e.strafeDir * wStrafe) * baseSpeed * speedMul;
      const vz = ((blocked ? stZ : nz) * wfwd + nx * e.strafeDir * wStrafe) * baseSpeed * speedMul;
      e.vel.x = damp(e.vel.x, vx, heavy ? 3.5 : 5, dt);
      e.vel.z = damp(e.vel.z, vz, heavy ? 3.5 : 5, dt);
      e.pos.x += e.vel.x * dt;
      e.pos.z += e.vel.z * dt;
      resolveCircle(e.pos, e.radius);
      e.hitBaseY = 0;
      e.group.position.set(e.pos.x, 0, e.pos.z);

      // gait + parts
      const spd = Math.hypot(e.vel.x, e.vel.z);
      const gaitAmt = clamp(spd / (baseSpeed * speedMul), 0, 1);
      e.gait += dt * (heavy ? 2.4 + spd * 1.7 : 3.2 + spd * 2.4);
      const swing = Math.sin(e.gait) * (heavy ? 0.42 : 0.55) * gaitAmt;
      const legL = e.parts.legL!;
      const legR = e.parts.legR!;
      legL.rotation.x = swing * (shambler ? 0.72 : 1);
      legR.rotation.x = -swing * (shambler ? 1.12 : 1);
      e.parts.kneeL!.rotation.x = Math.max(0, -Math.sin(e.gait)) * (heavy ? 0.5 : 0.7) * gaitAmt;
      e.parts.kneeR!.rotation.x = Math.max(0, Math.sin(e.gait)) * (heavy ? 0.5 : shambler ? 0.92 : 0.7) * gaitAmt;

      const breath = Math.sin(elapsed * 1.7 + e.phase) * 0.02;
      const bodyBob = Math.abs(Math.sin(e.gait)) * (heavy ? 0.07 : 0.045) * gaitAmt;
      const model = e.scaleRoot;
      model.position.y = bodyBob;
      model.rotation.x = charging ? (e.slamT > 0 ? -0.1 : -0.05) : 0;
      model.rotation.z = Math.sin(e.gait) * (shambler ? 0.055 : heavy ? 0.03 : 0.032) * gaitAmt;
      if (e.parts.torso) {
        e.parts.torso.rotation.z =
          Math.sin(e.gait) * (heavy ? 0.025 : shambler ? 0.07 : 0.05) * gaitAmt + Math.sin(elapsed * 0.9 + e.phase) * 0.015;
      }

      // arm poses: shamblers and brutes reach forward, spitters hang wide
      const armL = e.parts.armL!;
      const armR = e.parts.armR!;
      if (shambler) {
        armL.rotation.x = -0.55 + swing * 0.24 + breath;
        armL.rotation.z = -0.16;
        armR.rotation.x = -1.35 - swing * 0.3 - e.armKick * 0.65 + breath * 0.6;
        armR.rotation.z = 0.12;
      } else if (heavy) {
        armL.rotation.x = -0.62 + swing * 0.28 + breath;
        armL.rotation.z = -0.34;
        armR.rotation.x = -0.68 - swing * 0.3 - e.armKick * 0.55 + breath * 0.6;
        armR.rotation.z = 0.36;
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
      // head aims at the player; spitter tilts up while charging a spit
      const head = e.parts.head!;
      head.rotation.x =
        clamp(-Math.atan2(chestY - 1.95 * e.modelScale, dist), -0.5, 0.5) * 0.7 -
        (spitter ? e.telegraph * 0.5 : 0) +
        (shambler ? 0.08 : 0);
      head.rotation.y = clamp(dyaw, -0.5, 0.5) * 0.5;
      head.rotation.z =
        Math.sin(elapsed * 1.4 + e.phase) * (heavy ? 0.04 : 0.09) +
        Math.sin(elapsed * 27 + e.phase * 3) * (Math.sin(elapsed * 0.8 + e.phase) > 0.86 ? 0.09 : 0.006);
      if (e.parts.jaw) {
        const baseJaw = heavy ? 0.26 : spitter ? 0.34 : 0.42;
        e.parts.jaw.rotation.x =
          baseJaw + Math.sin(elapsed * 2.2 + e.phase) * 0.06 + (heavy ? e.telegraph * 0.5 : spitter ? e.telegraph * 0.45 : 0);
      }
      if (e.parts.sac) {
        const base = e.parts.sac.userData.baseScale as THREE.Vector3 | undefined;
        if (base) {
          const pulse = 1 + 0.07 * Math.sin(elapsed * 2.8 + e.phase) + (spitter ? e.telegraph * 0.3 : 0);
          e.parts.sac.scale.copy(base).multiplyScalar(pulse);
        }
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

      // melee swipe / grab
      const meleeRange = heavy ? 3.6 : shambler ? 1.9 : 2.2;
      if (dist < meleeRange && e.attackCd <= 0 && e.slamT <= 0) {
        e.attackCd = heavy ? 1.6 : 1.15;
        e.armKick = 1;
        const dmg = (heavy ? 18 : shambler ? 10 : 12) * e.dmgMul;
        this.host.hurtPlayer(dmg, e.pos);
        this.audio.zap();
        this.effects.flash(
          this.tmpA.set(e.pos.x + nx * 1.0, 1.3 * e.modelScale, e.pos.z + nz * 1.0),
          heavy ? this.flashBlaze : this.flashWarm,
          heavy ? 2.2 : 1.1,
          0.12,
        );
      }

      if (heavy) {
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
      } else if (spitter) {
        // --- spit glob from the throat sac
        if (e.chargeT > 0) {
          e.chargeT -= dt;
          e.telegraph = clamp(1 - e.chargeT / 0.36, 0, 1);
          if (e.chargeT <= 0) {
            e.telegraph = 0;
            e.armKick = 1;
            e.shootCd = rand(1.45, 2.25) / speedMul;
            const target = this.tmpC.set(px + this.playerVel.x * 0.2, chestY + rand(-0.15, 0.1), pz + this.playerVel.z * 0.2);
            this.fireBolt(e, e.parts.muzzles[0]!, target, 13, 10 * e.dmgMul, 0.032, 0.115);
          }
        } else if (e.shootCd <= 0 && e.slamT <= 0 && dist < 30 && !segmentBlocked(e.pos.x, e.pos.z, px, pz, 0.2)) {
          e.chargeT = 0.36;
        }
      }

      // charge glow sprite
      if (e.telegraph > 0.02) {
        e.chargeSprite.visible = true;
        e.chargeMat.opacity = e.telegraph * 0.98;
        const cs = (heavy ? 1.8 : spitter ? 1.15 : 0.9) * (0.5 + e.telegraph * 0.9);
        e.chargeSprite.scale.setScalar(cs);
      } else if (e.chargeSprite.visible) {
        e.chargeSprite.visible = false;
      }

      this.updateGlow(e, 1);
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
