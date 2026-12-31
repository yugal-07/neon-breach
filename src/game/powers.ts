import * as THREE from 'three';
import type { AudioEngine } from './audio';
import { createCelMaterial } from './cel';
import {
  addDynamicObstacle,
  isFree,
  raycastCity,
  removeDynamicObstacle,
  type CityRayHit,
} from './city';
import {
  COMBOS,
  ELEMENT_ORDER,
  ELEMENTS,
  WORLD,
  type ElementId,
  type ElementPowerSpec,
  type PowerSlot,
} from './constants';
import type { Effects } from './effects';
import {
  canCast,
  castPower,
  createPowerState,
  regenEnergy,
  switchElement,
  type PowerState,
} from './elements';
import type { Enemy, EnemyManager } from './enemies';
import { walkHeight } from './terrain';
import { clamp, damp } from './utils';

export interface PowerCastContext {
  now: number;
  camera: THREE.PerspectiveCamera;
  playerPos: THREE.Vector3;
  yaw: number;
  pitch: number;
  onGround: boolean;
  damageMul: number;
  cooldownMul: number;
  onHeal: (amount: number) => void;
  onSlide: (dirX: number, dirZ: number, speed: number, duration: number) => void;
  onJetDash: (dirX: number, dirZ: number, speed: number, duration: number) => void;
  onJump: (lift: number, glideDuration: number) => void;
}

type ProjectileElement = 'wind' | 'fire' | 'earth';

interface ProjSlot {
  active: boolean;
  kind: 'straight' | 'lob';
  element: ProjectileElement;
  slot: PowerSlot;
  mesh: THREE.Mesh;
  sprite: THREE.Sprite | null;
  dir: THREE.Vector3;
  vel: THREE.Vector3;
  speed: number;
  range: number;
  gravity: number;
  radius: number;
  damage: number;
  casterX: number;
  casterZ: number;
  age: number;
  maxAge: number;
  spin: number;
}

interface PatchSlot {
  active: boolean;
  molten: boolean;
  x: number;
  z: number;
  y: number;
  radius: number;
  life: number;
  moltenT: number;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
}

interface HandPose {
  x: number;
  y: number;
  z: number;
  rx: number;
  ry: number;
  rz: number;
  orbY: number;
}

const HAND_BASE = { x: -0.33, y: -0.30, z: -0.5 } as const;
const HAND_ORB_X = 0.004;
const HAND_ORB_Z = -0.128;
const HAND_GLOW_BASE = 0.15;
const MAX_PATCHES = 4;
const PATCH_IGNITE_HEIGHT = 2.6;

/** Idle hand pose per element (visual offsets only, in camera space). */
const HAND_POSES: Record<ElementId, HandPose> = {
  water: { x: 0, y: 0, z: 0, rx: -0.04, ry: 0.1, rz: 0.12, orbY: 0.058 },
  wind: { x: 0.012, y: 0.022, z: -0.01, rx: -0.13, ry: -0.1, rz: -0.05, orbY: 0.072 },
  fire: { x: -0.012, y: -0.012, z: -0.018, rx: 0.1, ry: 0.06, rz: -0.08, orbY: 0.048 },
  earth: { x: 0.004, y: -0.022, z: 0.004, rx: 0.16, ry: 0.02, rz: 0.02, orbY: 0.042 },
};

const CAST_DURATION: Record<PowerSlot, number> = { light: 0.24, heavy: 0.44, move: 0.3 };

/**
 * Elemental powers: casting, pooled projectiles/rock/patch/pillar, and the
 * left-hand view-model (plan.md 2.3, 2.4, 2.6). All tuning comes from
 * ELEMENTS / ELEMENT_RULES / COMBOS in constants.ts.
 */
export class Powers {
  readonly state: PowerState;

  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly enemies: EnemyManager;
  private readonly effects: Effects;
  private readonly audio: AudioEngine;

  private readonly fxColor: Record<ElementId, THREE.Color>;
  private readonly hdrColor: Record<ElementId, THREE.Color>;

  private readonly projectiles: ProjSlot[] = [];
  private readonly patches: PatchSlot[] = [];
  private readonly hits: Enemy[] = [];

  // Reused scratch vectors — nothing in update/cast allocates per frame.
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpC = new THREE.Vector3();
  private readonly tmpD = new THREE.Vector3();
  private readonly tmpE = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);

  // Earth pillar (one at a time)
  private readonly pillarMesh: THREE.Mesh;
  private pillarActive = false;
  private pillarObstacle = -1;
  private pillarT = 0;

  // Hand view-model
  private readonly handRoot = new THREE.Group();
  private readonly handRig = new THREE.Group();
  private readonly orbMesh: THREE.Mesh;
  private readonly glyphRing: THREE.Mesh;
  private readonly orbSprite: THREE.Sprite;
  private readonly orbMat: THREE.MeshBasicMaterial;
  private readonly spriteMat: THREE.SpriteMaterial;
  private handVisible = true;
  private handTime = 0;
  private castT = 0;
  private castDur = 0.24;
  private castKind: PowerSlot | null = null;
  private poseX = 0;
  private poseY = 0;
  private poseZ = 0;
  private poseRx = 0;
  private poseRy = 0;
  private poseRz = 0;
  private poseOrbY = 0.058;

  private energyFlash = false;
  private aimX = 0;
  private aimZ = 0;

  private readonly ownedGeos: THREE.BufferGeometry[] = [];
  private readonly ownedMats: THREE.Material[] = [];

  constructor(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    enemies: EnemyManager,
    effects: Effects,
    audio: AudioEngine,
    glowTex: THREE.Texture,
  ) {
    this.scene = scene;
    this.camera = camera;
    this.enemies = enemies;
    this.effects = effects;
    this.audio = audio;
    this.state = createPowerState(['water']);

    this.fxColor = {
      water: new THREE.Color(ELEMENTS.water.color),
      wind: new THREE.Color(ELEMENTS.wind.color),
      fire: new THREE.Color(ELEMENTS.fire.color),
      earth: new THREE.Color(ELEMENTS.earth.color),
    };
    const hdr = (id: ElementId): THREE.Color => {
      const g = ELEMENTS[id].glow;
      return new THREE.Color().setRGB(g[0], g[1], g[2]);
    };
    this.hdrColor = { water: hdr('water'), wind: hdr('wind'), fire: hdr('fire'), earth: hdr('earth') };

    // ---------------------------------------------------------------- projectile pools
    const bladeGeo = new THREE.ConeGeometry(0.12, 1.1, 6);
    const rockGeo = new THREE.IcosahedronGeometry(0.28, 0);
    this.ownedGeos.push(bladeGeo, rockGeo);
    const windMat = new THREE.MeshBasicMaterial({ color: this.hdrColor.wind });
    const fireMat = new THREE.MeshBasicMaterial({ color: this.hdrColor.fire });
    const rockMat = new THREE.MeshBasicMaterial({ color: this.hdrColor.earth });
    const windSprMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: this.hdrColor.wind,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const fireSprMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: this.hdrColor.fire,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.ownedMats.push(windMat, fireMat, rockMat, windSprMat, fireSprMat);

    for (const el of ['wind', 'fire', 'earth'] as const) {
      const count = el === 'earth' ? 8 : 6;
      const mat = el === 'wind' ? windMat : el === 'fire' ? fireMat : rockMat;
      const sprMat = el === 'wind' ? windSprMat : el === 'fire' ? fireSprMat : null;
      for (let i = 0; i < count; i++) {
        const mesh = new THREE.Mesh(el === 'earth' ? rockGeo : bladeGeo, mat);
        mesh.visible = false;
        mesh.frustumCulled = false;
        scene.add(mesh);
        let sprite: THREE.Sprite | null = null;
        if (sprMat) {
          sprite = new THREE.Sprite(sprMat);
          sprite.visible = false;
          sprite.renderOrder = 8;
          scene.add(sprite);
        }
        this.projectiles.push({
          active: false,
          kind: el === 'earth' ? 'lob' : 'straight',
          element: el,
          slot: 'light',
          mesh,
          sprite,
          dir: new THREE.Vector3(),
          vel: new THREE.Vector3(),
          speed: 0,
          range: 0,
          gravity: 0,
          radius: 0,
          damage: 0,
          casterX: 0,
          casterZ: 0,
          age: 0,
          maxAge: 0,
          spin: 0,
        });
      }
    }

    // ---------------------------------------------------------------- Earth terrain patches
    const patchGeo = new THREE.RingGeometry(0.35, 1, 48);
    patchGeo.rotateX(-Math.PI / 2);
    this.ownedGeos.push(patchGeo);
    for (let i = 0; i < MAX_PATCHES; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: this.hdrColor.earth,
        transparent: true,
        opacity: 0.45,
        depthWrite: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      });
      this.ownedMats.push(mat);
      const mesh = new THREE.Mesh(patchGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 2;
      scene.add(mesh);
      this.patches.push({
        active: false,
        molten: false,
        x: 0,
        z: 0,
        y: 0,
        radius: 1,
        life: 0,
        moltenT: 0,
        mesh,
        mat,
      });
    }

    // ---------------------------------------------------------------- Earth pillar
    const pillarGeo = new THREE.CylinderGeometry(0.72, 1, 1, 7, 1);
    const pillarMat = createCelMaterial({
      baseColor: 0x9a7a46,
      shadowMix: 0.5,
      shadowDarken: 0.72,
      rimStrength: 0.16,
    });
    this.ownedGeos.push(pillarGeo);
    this.ownedMats.push(pillarMat);
    this.pillarMesh = new THREE.Mesh(pillarGeo, pillarMat);
    this.pillarMesh.visible = false;
    this.pillarMesh.frustumCulled = false;
    scene.add(this.pillarMesh);

    // ---------------------------------------------------------------- left-hand view-model
    const sleeveMat = createCelMaterial({
      baseColor: 0x2b3648,
      shadowMix: 0.55,
      shadowDarken: 0.7,
      rimStrength: 0.18,
    });
    const skinMat = createCelMaterial({
      baseColor: 0xdccba6,
      shadowMix: 0.42,
      shadowDarken: 0.76,
      rimStrength: 0.12,
    });
    this.orbMat = new THREE.MeshBasicMaterial({ color: this.hdrColor.water });
    this.spriteMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: this.hdrColor.water,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });
    this.ownedMats.push(sleeveMat, skinMat, this.orbMat, this.spriteMat);

    const foreGeo = new THREE.CylinderGeometry(0.052, 0.085, 0.33, 7, 1);
    const palmGeo = new THREE.SphereGeometry(0.045, 8, 6);
    const fingersGeo = new THREE.BoxGeometry(0.066, 0.018, 0.06);
    const orbGeo = new THREE.SphereGeometry(0.032, 10, 8);
    const ringGeo = new THREE.TorusGeometry(0.05, 0.006, 5, 20);
    this.ownedGeos.push(foreGeo, palmGeo, fingersGeo, orbGeo, ringGeo);

    this.handRoot.position.set(HAND_BASE.x, HAND_BASE.y, HAND_BASE.z);
    camera.add(this.handRoot);
    this.handRoot.add(this.handRig);

    const fore = new THREE.Mesh(foreGeo, sleeveMat);
    const foreDir = new THREE.Vector3(0.2, 0.17, -0.2).normalize();
    fore.position.set(-0.1, -0.085, 0.1);
    fore.quaternion.setFromUnitVectors(this.up, foreDir);
    const palm = new THREE.Mesh(palmGeo, skinMat);
    palm.position.set(0, 0.004, -0.045);
    palm.scale.set(1, 0.58, 1.35);
    const fingers = new THREE.Mesh(fingersGeo, skinMat);
    fingers.position.set(0, -0.006, -0.112);
    fingers.rotation.x = -0.25;

    this.orbMesh = new THREE.Mesh(orbGeo, this.orbMat);
    this.orbMesh.position.set(HAND_ORB_X, 0.058, HAND_ORB_Z);
    this.glyphRing = new THREE.Mesh(ringGeo, this.orbMat);
    this.glyphRing.position.copy(this.orbMesh.position);
    this.glyphRing.rotation.set(0.55, 0, 0);
    this.orbSprite = new THREE.Sprite(this.spriteMat);
    this.orbSprite.position.copy(this.orbMesh.position);
    this.orbSprite.scale.setScalar(HAND_GLOW_BASE);
    this.orbSprite.renderOrder = 20;

    for (const o of [fore, palm, fingers, this.orbMesh, this.glyphRing, this.orbSprite]) {
      o.frustumCulled = false;
      this.handRig.add(o);
    }

    this.snapPose();
    this.applyElementLook();
  }

  // ------------------------------------------------------------------ public API

  reset(unlocked: ElementId[]): void {
    Object.assign(this.state, createPowerState(ELEMENT_ORDER.filter((id) => unlocked.includes(id))));
    this.energyFlash = false;
    this.clearPillar();
    for (const p of this.projectiles) this.retireProjectile(p);
    for (const p of this.patches) {
      p.active = false;
      p.molten = false;
      p.life = 0;
      p.moltenT = 0;
      p.mesh.visible = false;
    }
    this.castT = 0;
    this.castKind = null;
    this.handTime = 0;
    this.handRoot.scale.setScalar(1);
    this.orbMesh.scale.setScalar(1);
    this.glyphRing.scale.setScalar(1);
    this.orbSprite.scale.setScalar(HAND_GLOW_BASE);
    this.spriteMat.opacity = 0.72;
    this.snapPose();
    this.applyElementLook();
  }

  setUnlocked(unlocked: ElementId[]): void {
    const list = ELEMENT_ORDER.filter((id) => unlocked.includes(id));
    this.state.unlocked = list;
    if (!this.state.active || !list.includes(this.state.active)) {
      this.state.active = list[0] ?? null;
      this.snapPose();
    }
    this.applyElementLook();
  }

  setVisible(visible: boolean): void {
    this.handVisible = visible;
    this.applyElementLook();
  }

  selectElement(id: ElementId, now: number): boolean {
    if (!switchElement(this.state, id, now)) return false;
    this.applyElementLook();
    return true;
  }

  cycleElement(now: number): boolean {
    const list = this.state.unlocked;
    if (list.length === 0) return false;
    const idx = this.state.active ? list.indexOf(this.state.active) : -1;
    const next = list[(idx + 1) % list.length]!;
    return this.selectElement(next, now);
  }

  get activeElement(): ElementId | null {
    return this.state.active;
  }

  pressLight(ctx: PowerCastContext): boolean {
    return this.castSlot('light', ctx);
  }

  pressHeavy(ctx: PowerCastContext): boolean {
    return this.castSlot('heavy', ctx);
  }

  pressMove(ctx: PowerCastContext): boolean {
    return this.castSlot('move', ctx);
  }

  consumeEnergyFlash(): boolean {
    if (!this.energyFlash) return false;
    this.energyFlash = false;
    return true;
  }

  getCooldown(id: ElementId, slot: PowerSlot, now: number): number {
    return Math.max(0, this.state.readyAt[id][slot] - now);
  }

  update(dt: number, _camera: THREE.PerspectiveCamera, _playerPos: THREE.Vector3): void {
    regenEnergy(this.state, dt);
    const step = Math.max(0, dt);
    for (let i = 0; i < this.projectiles.length; i++) {
      const p = this.projectiles[i]!;
      if (p.active) this.updateProjectile(p, step);
    }
    for (let i = 0; i < this.patches.length; i++) this.updatePatch(this.patches[i]!, step);
    if (this.pillarActive) {
      this.pillarT -= step;
      if (this.pillarT <= 0) this.clearPillar();
    }
    this.updateHand(step);
  }

  dispose(): void {
    this.clearPillar();
    for (const p of this.projectiles) {
      this.retireProjectile(p);
      this.scene.remove(p.mesh);
      if (p.sprite) this.scene.remove(p.sprite);
    }
    for (const p of this.patches) {
      p.active = false;
      this.scene.remove(p.mesh);
    }
    this.scene.remove(this.pillarMesh);
    this.camera.remove(this.handRoot);
    for (const g of this.ownedGeos) g.dispose();
    for (const m of this.ownedMats) m.dispose();
    this.ownedGeos.length = 0;
    this.ownedMats.length = 0;
  }

  // ------------------------------------------------------------------ casting

  private castSlot(slot: PowerSlot, ctx: PowerCastContext): boolean {
    const id = this.state.active;
    if (!id) {
      this.audio.emptyClick();
      return false;
    }
    if (!canCast(this.state, id, slot, ctx.now)) return this.deny(id, slot);
    const spec = ELEMENTS[id][slot];

    if (id === 'earth' && slot === 'move') {
      this.flatForward(ctx, this.tmpDir);
      const range = spec.range ?? 3.2;
      const tx = ctx.playerPos.x + this.tmpDir.x * range;
      const tz = ctx.playerPos.z + this.tmpDir.z * range;
      if (this.pillarBlocked(ctx, tx, tz, spec.radius ?? 0.85)) {
        this.audio.emptyClick();
        return false;
      }
      this.aimX = tx;
      this.aimZ = tz;
    }

    if (!castPower(this.state, id, slot, ctx.now, ctx.cooldownMul)) return this.deny(id, slot);
    this.audio.elementCast(id, slot);
    this.startCastAnim(slot);
    this.executeCast(id, slot, ctx);
    return true;
  }

  private deny(id: ElementId, slot: PowerSlot): false {
    if (this.state.energy < ELEMENTS[id][slot].cost) this.energyFlash = true;
    this.audio.emptyClick();
    return false;
  }

  private executeCast(id: ElementId, slot: PowerSlot, ctx: PowerCastContext): void {
    if (slot === 'move') {
      this.castMove(id, ctx);
      return;
    }
    switch (id) {
      case 'water':
        if (slot === 'light') this.waterWhip(ctx);
        else this.waterFreezeWave(ctx);
        break;
      case 'wind':
        if (slot === 'light') this.spawnStraight('wind', 'light', ctx, ELEMENTS.wind.light);
        else this.windGale(ctx);
        break;
      case 'fire':
        if (slot === 'light') this.spawnStraight('fire', 'light', ctx, ELEMENTS.fire.light);
        else this.fireWave(ctx);
        break;
      case 'earth':
        if (slot === 'light') this.launchRock(ctx);
        else this.earthSpikes(ctx);
        break;
    }
  }

  private castMove(id: ElementId, ctx: PowerCastContext): void {
    const spec = ELEMENTS[id].move;
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const gy = walkHeight(px, pz);
    this.flatForward(ctx, this.tmpDir);
    if (id === 'water') {
      ctx.onSlide(this.tmpDir.x, this.tmpDir.z, spec.speed ?? 22, spec.duration ?? 0.32);
      this.tmpA.set(px, gy + 0.08, pz);
      this.tmpB.set(px + this.tmpDir.x * 1.4, gy + 0.25, pz + this.tmpDir.z * 1.4);
      this.effects.ring(this.tmpA, this.fxColor.water, { from: 0.35, to: 2.2, life: 0.32, strength: 1.1 });
      this.effects.burst(this.tmpB, this.fxColor.water, 18, {
        speed: 5.5,
        up: 0.25,
        life: 0.42,
        size: 0.13,
        gravity: 4,
        drag: 2.6,
        radius: 0.3,
      });
    } else if (id === 'wind') {
      ctx.onJump(spec.lift ?? 7.5, spec.duration ?? 2.5);
      this.tmpA.set(px, gy + 0.12, pz);
      this.tmpB.set(px, gy + 0.35, pz);
      this.effects.ring(this.tmpA, this.fxColor.wind, { from: 0.3, to: 2.4, life: 0.36, strength: 1.15 });
      this.effects.burst(this.tmpB, this.fxColor.wind, 20, {
        speed: 5.5,
        up: 1.1,
        life: 0.5,
        size: 0.13,
        gravity: -1.5,
        drag: 2.2,
        radius: 0.35,
      });
    } else if (id === 'fire') {
      ctx.onJetDash(this.tmpDir.x, this.tmpDir.z, spec.speed ?? 34, spec.duration ?? 0.22);
      this.tmpA.set(px, gy + 0.35, pz);
      this.tmpB.set(-this.tmpDir.x, 0.25, -this.tmpDir.z);
      this.effects.ring(this.tmpA, this.fxColor.fire, { from: 0.3, to: 2.2, life: 0.3, strength: 1.15 });
      this.effects.burst(this.tmpA, this.fxColor.fire, 24, {
        speed: 8,
        up: 0.3,
        life: 0.42,
        size: 0.15,
        gravity: -2,
        drag: 2.4,
        dir: this.tmpB,
        cone: 0.7,
        radius: 0.3,
      });
    } else {
      const radius = spec.radius ?? 0.85;
      const height = spec.pillarHeight ?? 2.4;
      this.clearPillar();
      const obstacle = addDynamicObstacle(this.aimX, this.aimZ, radius, height);
      const gyP = walkHeight(this.aimX, this.aimZ);
      this.pillarMesh.position.set(this.aimX, gyP + height / 2, this.aimZ);
      this.pillarMesh.scale.set(radius, height, radius);
      this.pillarMesh.visible = true;
      this.pillarActive = true;
      this.pillarObstacle = obstacle;
      this.pillarT = spec.duration ?? 5;
      this.tmpA.set(this.aimX, gyP + 0.08, this.aimZ);
      this.effects.ring(this.tmpA, this.fxColor.earth, {
        from: radius * 0.4,
        to: radius * 2.2,
        life: 0.4,
        strength: 1.25,
      });
      this.effects.burst(this.tmpA, this.fxColor.earth, 18, {
        speed: 4.2,
        up: 0.75,
        life: 0.5,
        size: 0.13,
        gravity: 10,
        drag: 2.5,
        radius: radius * 0.55,
      });
    }
  }

  private pillarBlocked(ctx: PowerCastContext, tx: number, tz: number, radius: number): boolean {
    if (!isFree(tx, tz, radius)) return true;
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const pr = radius + 0.5;
    const pdx = tx - px;
    const pdz = tz - pz;
    if (pdx * pdx + pdz * pdz <= pr * pr) return true;
    for (const e of this.enemies.enemies) {
      if (e.state !== 'active') continue;
      const dx = e.pos.x - tx;
      const dz = e.pos.z - tz;
      const rr = radius + e.radius + 0.35;
      if (dx * dx + dz * dz <= rr * rr) return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ element casts

  private waterWhip(ctx: PowerCastContext): void {
    const spec = ELEMENTS.water.light;
    const color = this.fxColor.water;
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const range = spec.range ?? 7;
    this.hits.length = 0;
    this.enemies.queryCone(px, pz, ctx.yaw, range, spec.arcDeg ?? 55, this.hits);

    let nearest: Enemy | null = null;
    let nearestD = Infinity;
    for (let i = 0; i < this.hits.length; i++) {
      const e = this.hits[i]!;
      const dx = e.pos.x - px;
      const dz = e.pos.z - pz;
      const d = dx * dx + dz * dz;
      if (d < nearestD) {
        nearestD = d;
        nearest = e;
      }
      const outcome = this.enemies.hitElement(e, spec.damage * ctx.damageMul, 'water', 'light');
      const gy = walkHeight(e.pos.x, e.pos.z);
      this.tmpC.set(e.pos.x, gy + e.hitBaseY + e.bodyY, e.pos.z);
      if (outcome.hit) {
        this.effects.burst(this.tmpC, color, 8, {
          speed: 4.5,
          up: 0.35,
          life: 0.32,
          size: 0.11,
          gravity: 8,
          drag: 2.8,
          radius: 0.14,
        });
      }
    }
    const hitCount = this.hits.length;
    this.hits.length = 0;

    // Hand-to-target whip streak (lower-left of view), clamped by city geometry.
    ctx.camera.getWorldDirection(this.tmpDir);
    const wall = raycastCity(ctx.camera.position, this.tmpDir, range);
    const end = this.tmpB.copy(ctx.camera.position).addScaledVector(this.tmpDir, wall ? wall.t : range);
    if (nearest) {
      const gy = walkHeight(nearest.pos.x, nearest.pos.z);
      end.set(nearest.pos.x, gy + nearest.hitBaseY + nearest.bodyY, nearest.pos.z);
    }
    const hand = this.tmpA.set(-0.28, -0.24, -0.45).applyQuaternion(ctx.camera.quaternion).add(ctx.camera.position);
    this.effects.tracer(hand, end, color, 0.085);
    this.effects.impact(end, color, hitCount > 0);
    if (hitCount > 0) this.audio.elementImpact('water');
  }

  private waterFreezeWave(ctx: PowerCastContext): void {
    const spec = ELEMENTS.water.heavy;
    const color = this.fxColor.water;
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const range = spec.range ?? 8;
    this.hits.length = 0;
    this.enemies.queryCone(px, pz, ctx.yaw, range, spec.arcDeg ?? 80, this.hits);
    let hits = 0;
    for (let i = 0; i < this.hits.length; i++) {
      const e = this.hits[i]!;
      const outcome = this.enemies.hitElement(e, spec.damage * ctx.damageMul, 'water', 'heavy');
      if (outcome.hit) hits++;
    }
    this.hits.length = 0;
    if (hits > 0) ctx.onHeal(spec.heal ?? ELEMENTS.water.heavy.heal ?? 10);
    this.coneWaveVisual(ctx, color, range, 'water');
    if (hits > 0) this.audio.elementImpact('water');
  }

  private windGale(ctx: PowerCastContext): void {
    const spec = ELEMENTS.wind.heavy;
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const range = spec.range ?? 8;
    const knock = spec.knockback ?? 10;
    this.hits.length = 0;
    this.enemies.queryCone(px, pz, ctx.yaw, range, spec.arcDeg ?? 100, this.hits);
    let hits = 0;
    for (let i = 0; i < this.hits.length; i++) {
      const e = this.hits[i]!;
      const outcome = this.enemies.hitElement(e, spec.damage * ctx.damageMul, 'wind', 'heavy');
      if (outcome.hit) {
        hits++;
        this.enemies.knockback(e, e.pos.x - px, e.pos.z - pz, knock);
      }
    }
    this.hits.length = 0;
    this.coneWaveVisual(ctx, this.fxColor.wind, range, 'wind');
    if (hits > 0) this.audio.elementImpact('wind');
  }

  private fireWave(ctx: PowerCastContext): void {
    const spec = ELEMENTS.fire.heavy;
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const range = spec.range ?? 10;
    const arcDeg = spec.arcDeg ?? 90;
    this.hits.length = 0;
    this.enemies.queryCone(px, pz, ctx.yaw, range, arcDeg, this.hits);
    let hits = 0;
    for (let i = 0; i < this.hits.length; i++) {
      const e = this.hits[i]!;
      const outcome = this.enemies.hitElement(e, spec.damage * ctx.damageMul, 'fire', 'heavy');
      if (outcome.hit) hits++;
    }
    this.hits.length = 0;

    // Ignite any Earth patch whose centre is inside the cone/range.
    const fx = -Math.sin(ctx.yaw);
    const fz = -Math.cos(ctx.yaw);
    const cosArc = Math.cos((arcDeg * Math.PI) / 360);
    for (const p of this.patches) {
      if (!p.active || p.molten) continue;
      const dx = p.x - px;
      const dz = p.z - pz;
      const d = Math.hypot(dx, dz);
      if (d - p.radius > range) continue;
      if (d > p.radius && (dx * fx + dz * fz) / d < cosArc) continue;
      this.ignitePatch(p);
    }

    this.coneWaveVisual(ctx, this.fxColor.fire, range, 'fire');
    if (hits > 0) this.audio.elementImpact('fire');
  }

  private coneWaveVisual(ctx: PowerCastContext, color: THREE.Color, range: number, style: ElementId): void {
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const gy = walkHeight(px, pz);
    const fx = -Math.sin(ctx.yaw);
    const fz = -Math.cos(ctx.yaw);
    const reach = style === 'wind' ? 0.55 : style === 'water' ? 0.5 : 0.65;
    const mid = this.tmpA.set(px + fx * range * 0.35, gy + 1.15, pz + fz * range * 0.35);
    const far = this.tmpB.set(px + fx * range, gy + 1.15, pz + fz * range);
    this.effects.ring(mid, color, {
      from: 0.35,
      to: range * reach,
      life: 0.42,
      strength: 1.15,
      vertical: true,
      face: far,
    });
    const ground = this.tmpC.set(px + fx * range * 0.3, gy + 0.08, pz + fz * range * 0.3);
    this.effects.ring(ground, color, {
      from: 0.4,
      to: range * (style === 'fire' ? 1.0 : 0.85),
      life: 0.46,
      strength: style === 'fire' ? 1.35 : 1.05,
    });
    this.tmpD.set(fx, style === 'fire' ? 0.18 : 0.1, fz).normalize();
    this.effects.burst(mid, color, style === 'fire' ? 34 : 24, {
      speed: style === 'fire' ? 10.5 : 8.5,
      up: style === 'wind' ? 0.5 : 0.3,
      life: style === 'fire' ? 0.55 : 0.45,
      size: style === 'fire' ? 0.17 : 0.14,
      gravity: style === 'wind' ? -1.5 : style === 'fire' ? -2 : 3,
      drag: 2.2,
      dir: this.tmpD,
      cone: style === 'fire' ? 0.5 : 0.42,
      radius: style === 'fire' ? 0.35 : 0.25,
    });
    this.effects.flash(mid, color, style === 'fire' ? 2.2 : 1.6, 0.16);
  }

  private spawnStraight(
    element: 'wind' | 'fire',
    slot: PowerSlot,
    ctx: PowerCastContext,
    spec: ElementPowerSpec,
  ): void {
    let p = this.projectiles.find((s) => s.element === element && !s.active);
    if (!p) {
      p = this.projectiles.find((s) => s.element === element);
      if (!p) return;
      this.retireProjectile(p);
    }
    ctx.camera.getWorldDirection(this.tmpDir);
    if (this.tmpDir.lengthSq() < 1e-6) this.tmpDir.set(-Math.sin(ctx.yaw), 0, -Math.cos(ctx.yaw));
    else this.tmpDir.normalize();
    const origin = this.tmpA.copy(ctx.camera.position).addScaledVector(this.tmpDir, 0.5);

    p.active = true;
    p.slot = slot;
    p.speed = spec.speed ?? (element === 'wind' ? 62 : 72);
    p.range = spec.range ?? 30;
    p.radius = spec.radius ?? 0.35;
    p.damage = spec.damage * ctx.damageMul;
    p.gravity = 0;
    p.dir.copy(this.tmpDir);
    p.vel.set(0, 0, 0);
    p.casterX = ctx.playerPos.x;
    p.casterZ = ctx.playerPos.z;
    p.age = 0;
    p.maxAge = 0;
    p.spin = 0;
    p.mesh.position.copy(origin);
    p.mesh.quaternion.setFromUnitVectors(this.up, this.tmpDir);
    if (element === 'wind') p.mesh.scale.set(0.75, 1.0, 0.75);
    else p.mesh.scale.set(1.25, 0.8, 1.25);
    p.mesh.visible = true;
    if (p.sprite) {
      p.sprite.position.copy(origin);
      p.sprite.scale.setScalar(element === 'wind' ? 0.5 : 0.62);
      p.sprite.visible = true;
    }
    this.effects.flash(origin, this.fxColor[element], element === 'fire' ? 1.25 : 0.9, 0.09);
  }

  private launchRock(ctx: PowerCastContext): void {
    const spec = ELEMENTS.earth.light;
    let p = this.projectiles.find((s) => s.element === 'earth' && !s.active);
    if (!p) {
      p = this.projectiles.find((s) => s.element === 'earth');
      if (!p) return;
      this.retireProjectile(p);
    }
    ctx.camera.getWorldDirection(this.tmpDir);
    if (this.tmpDir.lengthSq() < 1e-6) this.tmpDir.set(-Math.sin(ctx.yaw), 0, -Math.cos(ctx.yaw));
    else this.tmpDir.normalize();
    const origin = this.tmpA.copy(ctx.camera.position).addScaledVector(this.tmpDir, 0.6);

    p.active = true;
    p.slot = 'light';
    p.speed = spec.speed ?? 22;
    p.range = spec.range ?? 18;
    p.radius = spec.radius ?? 1.1;
    p.gravity = spec.gravity ?? 18;
    p.damage = spec.damage * ctx.damageMul;
    p.dir.copy(this.tmpDir);
    p.vel.copy(this.tmpDir).multiplyScalar(p.speed);
    p.casterX = ctx.playerPos.x;
    p.casterZ = ctx.playerPos.z;
    p.age = 0;
    p.maxAge = (p.range / p.speed) * 2;
    p.spin = 6;
    p.mesh.position.copy(origin);
    p.mesh.rotation.set(0, 0, 0);
    p.mesh.scale.setScalar(1);
    p.mesh.visible = true;
    if (p.sprite) p.sprite.visible = false;
    this.effects.flash(origin, this.fxColor.earth, 0.9, 0.09);
  }

  private earthSpikes(ctx: PowerCastContext): void {
    const spec = ELEMENTS.earth.heavy;
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const range = spec.range ?? 20;
    const camera = ctx.camera;
    camera.getWorldDirection(this.tmpDir);
    const hit = raycastCity(camera.position, this.tmpDir, range);
    let tx: number;
    let tz: number;
    if (hit) {
      tx = hit.x;
      tz = hit.z;
    } else {
      this.flatForward(ctx, this.tmpDir);
      tx = px + this.tmpDir.x * range;
      tz = pz + this.tmpDir.z * range;
    }
    const dx = tx - px;
    const dz = tz - pz;
    const dist = Math.hypot(dx, dz);
    if (dist > range) {
      tx = px + (dx / dist) * range;
      tz = pz + (dz / dist) * range;
    }
    const lim = WORLD.HALF - 0.5;
    tx = clamp(tx, -lim, lim);
    tz = clamp(tz, -lim, lim);

    this.hits.length = 0;
    this.enemies.queryRadius(tx, tz, spec.radius ?? 3, this.hits, { fromX: px, fromZ: pz });
    for (let i = 0; i < this.hits.length; i++) {
      const e = this.hits[i]!;
      this.enemies.hitElement(e, spec.damage * ctx.damageMul, 'earth', 'heavy');
    }
    this.hits.length = 0;

    const gy = walkHeight(tx, tz);
    const color = this.fxColor.earth;
    const center = this.tmpA.set(tx, gy + 0.1, tz);
    const burstPos = this.tmpB.set(tx, gy + 0.35, tz);
    const radius = spec.radius ?? 3;
    this.effects.ring(center, color, { from: radius * 0.2, to: radius * 1.35, life: 0.5, strength: 1.35 });
    this.effects.ring(center, color, { from: 0.3, to: radius * 0.75, life: 0.34, strength: 1.15 });
    this.effects.impact(burstPos, color, true);
    this.effects.burst(burstPos, color, 30, {
      speed: 8.5,
      up: 1.15,
      life: 0.62,
      size: 0.17,
      gravity: 16,
      drag: 2.2,
      radius: radius * 0.45,
    });
    this.effects.burst(burstPos, color, 12, {
      speed: 4.2,
      up: 0.8,
      life: 0.45,
      size: 0.11,
      gravity: 14,
      drag: 2.4,
      radius: radius * 0.5,
    });
    this.audio.elementImpact('earth');

    this.placePatch(tx, tz, gy, radius, spec.patchTime ?? 5);
  }

  // ------------------------------------------------------------------ Earth patches + molten

  private placePatch(x: number, z: number, y: number, radius: number, life: number): void {
    let slot = this.patches.find((p) => !p.active);
    if (!slot) {
      slot = this.patches[0]!;
      for (const p of this.patches) {
        if (Math.max(p.life, p.moltenT) < Math.max(slot.life, slot.moltenT)) slot = p;
      }
    }
    slot.active = true;
    slot.molten = false;
    slot.x = x;
    slot.z = z;
    slot.y = y;
    slot.radius = radius;
    slot.life = life;
    slot.moltenT = 0;
    slot.mesh.position.set(x, y + 0.06, z);
    slot.mesh.scale.set(radius, 1, radius);
    slot.mesh.visible = true;
    this.refreshPatchColor(slot);
  }

  private refreshPatchColor(p: PatchSlot): void {
    const molten = p.moltenT > 0;
    p.mat.color.copy(molten ? this.hdrColor.fire : this.hdrColor.earth);
    p.mat.opacity = molten ? 0.78 : 0.45;
  }

  private ignitePatch(p: PatchSlot): void {
    if (!p.active || p.molten) return;
    p.molten = true;
    p.moltenT = COMBOS.earthPatchFire.duration;
    this.refreshPatchColor(p);
    const color = this.fxColor.fire;
    const gy = walkHeight(p.x, p.z);
    this.tmpA.set(p.x, gy + 0.08, p.z);
    this.effects.ring(this.tmpA, color, { from: 0.4, to: p.radius * 1.25, life: 0.42, strength: 1.3 });
    this.tmpB.set(p.x, gy + 0.4, p.z);
    this.effects.burst(this.tmpB, color, 20, {
      speed: 5.5,
      up: 0.8,
      life: 0.55,
      size: 0.13,
      gravity: 6,
      drag: 2.4,
      radius: p.radius * 0.5,
    });
  }

  private ignitePatchesNear(x: number, y: number, z: number, pad: number): void {
    for (const p of this.patches) {
      if (!p.active || p.molten) continue;
      const dx = x - p.x;
      const dz = z - p.z;
      const rr = p.radius + pad;
      if (dx * dx + dz * dz > rr * rr) continue;
      if (y > p.y + PATCH_IGNITE_HEIGHT || y < p.y - 0.6) continue;
      this.ignitePatch(p);
    }
  }

  private updatePatch(p: PatchSlot, dt: number): void {
    if (!p.active) return;
    if (dt <= 0) return;
    if (p.life > 0) p.life = Math.max(0, p.life - dt);
    if (p.moltenT > 0) {
      const step = Math.min(dt, p.moltenT);
      this.hits.length = 0;
      this.enemies.queryRadius(p.x, p.z, p.radius, this.hits);
      const dmg = COMBOS.earthPatchFire.dps * step;
      for (let i = 0; i < this.hits.length; i++) {
        const e = this.hits[i]!;
        if (e.state !== 'active') continue;
        this.enemies.damage(e, dmg, false, 'fire', true);
      }
      this.hits.length = 0;
      p.moltenT -= step;
      if (p.moltenT <= 0) {
        p.moltenT = 0;
        this.refreshPatchColor(p);
      }
    }
    if (p.life <= 0 && p.moltenT <= 0) {
      p.active = false;
      p.mesh.visible = false;
      return;
    }
    const rem = Math.max(p.life, p.moltenT);
    const fade = Math.min(1, rem / 0.5);
    p.mat.opacity = (p.moltenT > 0 ? 0.78 : 0.45) * fade;
  }

  // ------------------------------------------------------------------ projectiles

  private updateProjectile(p: ProjSlot, dt: number): void {
    if (dt <= 0) return;
    if (p.kind === 'lob') this.updateLob(p, dt);
    else this.updateStraight(p, dt);
  }

  private updateStraight(p: ProjSlot, dt: number): void {
    const stepLen = Math.min(p.range, p.speed * dt);
    if (stepLen <= 0) {
      this.retireProjectile(p);
      return;
    }
    const prev = this.tmpA.copy(p.mesh.position);
    const dir = p.dir;
    const wall = raycastCity(prev, dir, stepLen);
    const wallT = wall ? wall.t : stepLen;
    const hit = this.enemies.raycast(prev, dir, wallT);
    const travel = hit ? hit.t : wallT;
    const end = this.tmpB.copy(prev).addScaledVector(dir, travel);

    if (p.element === 'fire') {
      this.tmpC.copy(prev).lerp(end, 0.5);
      this.ignitePatchesNear(this.tmpC.x, this.tmpC.y, this.tmpC.z, p.radius);
      this.ignitePatchesNear(end.x, end.y, end.z, p.radius);
    }
    if (hit) {
      this.hitProjectile(p, hit.enemy, hit.point, hit.crit);
      return;
    }
    if (wall) {
      end.set(wall.x, wall.y, wall.z);
      this.impactProjectileWorld(p, end);
      return;
    }
    p.mesh.position.copy(end);
    if (p.sprite) p.sprite.position.copy(end);
    p.range -= stepLen;
    if (p.range <= 1e-3) this.retireProjectile(p);
  }

  private hitProjectile(p: ProjSlot, e: Enemy, point: THREE.Vector3, crit: boolean): void {
    if (p.element === 'fire') this.ignitePatchesNear(point.x, point.y, point.z, p.radius);
    this.enemies.hitElement(e, p.damage, p.element, p.slot, { crit });
    const color = this.fxColor[p.element];
    this.effects.impact(point, color, p.element === 'fire');
    if (p.element === 'fire') {
      this.effects.burst(point, color, 14, {
        speed: 6,
        up: 0.5,
        life: 0.42,
        size: 0.14,
        gravity: 6,
        drag: 2.6,
        radius: 0.18,
      });
    } else {
      this.effects.burst(point, color, 8, {
        speed: 5.5,
        up: 0.3,
        life: 0.3,
        size: 0.1,
        gravity: 4,
        drag: 3,
        radius: 0.12,
      });
    }
    this.audio.elementImpact(p.element);
    this.retireProjectile(p);
  }

  private impactProjectileWorld(p: ProjSlot, point: THREE.Vector3): void {
    if (p.element === 'fire') this.ignitePatchesNear(point.x, point.y, point.z, p.radius);
    const color = this.fxColor[p.element];
    this.effects.impact(point, color, p.element === 'fire');
    if (p.element === 'fire') {
      this.effects.burst(point, color, 12, {
        speed: 5,
        up: 0.4,
        life: 0.38,
        size: 0.12,
        gravity: 7,
        drag: 2.8,
        radius: 0.12,
      });
    } else {
      this.effects.burst(point, color, 6, {
        speed: 4,
        up: 0.3,
        life: 0.26,
        size: 0.08,
        gravity: 5,
        drag: 3,
        radius: 0.08,
      });
    }
    this.audio.elementImpact(p.element);
    this.retireProjectile(p);
  }

  private updateLob(p: ProjSlot, dt: number): void {
    const prev = this.tmpA.copy(p.mesh.position);
    p.vel.y -= p.gravity * dt;
    const next = this.tmpB.copy(prev).addScaledVector(p.vel, dt);
    const delta = this.tmpC.subVectors(next, prev);
    const stepLen = delta.length();
    let wall: CityRayHit | null = null;
    let wallT = stepLen;
    if (stepLen > 1e-5) {
      delta.divideScalar(stepLen);
      wall = raycastCity(prev, delta, stepLen);
      if (wall) wallT = wall.t;
    }
    const hit = stepLen > 1e-5 ? this.enemies.raycast(prev, delta, wallT) : null;
    if (hit) {
      this.explodeRock(p, hit.point.x, hit.point.y, hit.point.z);
      return;
    }
    if (wall) {
      this.explodeRock(p, wall.x, wall.y, wall.z);
      return;
    }
    const gy = walkHeight(next.x, next.z);
    if (next.y <= gy + 0.12) {
      this.explodeRock(p, next.x, gy + 0.05, next.z);
      return;
    }
    p.mesh.position.copy(next);
    p.mesh.rotation.x += p.spin * dt;
    p.mesh.rotation.y += p.spin * 0.65 * dt;
    p.age += dt;
    if (p.age >= p.maxAge || Math.abs(next.x) > WORLD.HALF || Math.abs(next.z) > WORLD.HALF) {
      const lim = WORLD.HALF - 0.5;
      const x = clamp(next.x, -lim, lim);
      const z = clamp(next.z, -lim, lim);
      this.explodeRock(p, x, walkHeight(x, z) + 0.05, z);
    }
  }

  private explodeRock(p: ProjSlot, x: number, y: number, z: number): void {
    const spec = ELEMENTS.earth.light;
    const radius = spec.radius ?? 1.1;
    this.hits.length = 0;
    this.enemies.queryRadius(x, z, radius, this.hits, { fromX: p.casterX, fromZ: p.casterZ });
    for (let i = 0; i < this.hits.length; i++) {
      const e = this.hits[i]!;
      this.enemies.hitElement(e, p.damage, 'earth', 'light');
    }
    this.hits.length = 0;
    const color = this.fxColor.earth;
    const gy = walkHeight(x, z);
    const point = this.tmpD.set(x, Math.max(y, gy + 0.08), z);
    const ground = this.tmpE.set(x, gy + 0.06, z);
    this.effects.impact(point, color, true);
    this.effects.ring(ground, color, { from: radius * 0.3, to: radius * 1.5, life: 0.38, strength: 1.25 });
    this.effects.burst(point, color, 18, {
      speed: 7.5,
      up: 0.55,
      life: 0.5,
      size: 0.15,
      gravity: 12,
      drag: 2.4,
      radius: 0.25,
    });
    this.effects.burst(ground, color, 8, {
      speed: 4,
      up: 0.8,
      life: 0.4,
      size: 0.11,
      gravity: 10,
      drag: 2.5,
      radius: radius * 0.4,
    });
    this.audio.elementImpact('earth');
    this.retireProjectile(p);
  }

  private retireProjectile(p: ProjSlot): void {
    p.active = false;
    p.mesh.visible = false;
    if (p.sprite) p.sprite.visible = false;
  }

  // ------------------------------------------------------------------ pillar

  private clearPillar(): void {
    if (this.pillarActive && this.pillarObstacle >= 0) removeDynamicObstacle(this.pillarObstacle);
    this.pillarActive = false;
    this.pillarObstacle = -1;
    this.pillarT = 0;
    this.pillarMesh.visible = false;
  }

  // ------------------------------------------------------------------ hand view-model

  private flatForward(ctx: PowerCastContext, out: THREE.Vector3): void {
    ctx.camera.getWorldDirection(out);
    out.y = 0;
    const len = out.length();
    if (len > 1e-4) {
      out.x /= len;
      out.z /= len;
    } else {
      out.set(-Math.sin(ctx.yaw), 0, -Math.cos(ctx.yaw));
    }
  }

  private startCastAnim(slot: PowerSlot): void {
    this.castKind = slot;
    this.castDur = CAST_DURATION[slot];
    this.castT = this.castDur;
  }

  private snapPose(): void {
    const pose = HAND_POSES[this.state.active ?? 'water'];
    this.poseX = pose.x;
    this.poseY = pose.y;
    this.poseZ = pose.z;
    this.poseRx = pose.rx;
    this.poseRy = pose.ry;
    this.poseRz = pose.rz;
    this.poseOrbY = pose.orbY;
    this.handRig.position.set(pose.x, pose.y, pose.z);
    this.handRig.rotation.set(pose.rx, pose.ry, pose.rz);
    this.orbMesh.position.set(HAND_ORB_X, this.poseOrbY, HAND_ORB_Z);
    this.glyphRing.position.copy(this.orbMesh.position);
    this.glyphRing.rotation.set(0.55, 0, 0);
    this.orbSprite.position.copy(this.orbMesh.position);
  }

  private applyElementLook(): void {
    const id = this.state.active;
    this.handRoot.visible = this.handVisible && id !== null;
    if (!id) return;
    this.orbMat.color.copy(this.hdrColor[id]);
    this.spriteMat.color.copy(this.hdrColor[id]);
  }

  private updateHand(dt: number): void {
    this.handTime += dt;
    const id = this.state.active ?? 'water';
    const pose = HAND_POSES[id];
    this.poseX = damp(this.poseX, pose.x, 10, dt);
    this.poseY = damp(this.poseY, pose.y, 10, dt);
    this.poseZ = damp(this.poseZ, pose.z, 10, dt);
    this.poseRx = damp(this.poseRx, pose.rx, 10, dt);
    this.poseRy = damp(this.poseRy, pose.ry, 10, dt);
    this.poseRz = damp(this.poseRz, pose.rz, 10, dt);
    this.poseOrbY = damp(this.poseOrbY, pose.orbY, 10, dt);

    let dx = 0;
    let dy = 0;
    let dz = 0;
    let drx = 0;
    let dry = 0;
    let drz = 0;
    let pulse = 0;
    let scale = 1;
    if (this.castT > 0 && this.castKind) {
      this.castT = Math.max(0, this.castT - dt);
      const p = 1 - this.castT / this.castDur;
      if (this.castKind === 'light') {
        const e = Math.sin(Math.PI * p);
        dx = 0.015 * e;
        dy = 0.05 * e;
        dz = -0.11 * e;
        drx = -0.28 * e;
        dry = -0.06 * e;
        drz = 0.12 * e;
        pulse = 0.55 * e;
        scale = 1 + 0.03 * e;
      } else if (this.castKind === 'heavy') {
        const raise = Math.sin(Math.PI * Math.min(1, p / 0.56));
        const thrust = p < 0.28 ? 0 : Math.sin(Math.PI * ((p - 0.28) / 0.72));
        dx = -0.01 * raise + 0.015 * thrust;
        dy = 0.055 * raise + 0.065 * thrust;
        dz = 0.02 * raise - 0.17 * thrust;
        drx = -0.2 * raise - 0.42 * thrust;
        dry = 0.04 * raise - 0.1 * thrust;
        drz = -0.05 * raise + 0.16 * thrust;
        pulse = 0.4 * raise + 0.9 * thrust;
        scale = 1 + 0.045 * thrust;
      } else {
        const e = Math.sin(Math.PI * p);
        dx = -0.02 * e;
        dy = -0.075 * e;
        dz = 0.025 * e;
        drx = 0.22 * e;
        dry = 0.08 * e;
        drz = -0.25 * e;
        pulse = 0.45 * e;
        scale = 1 - 0.03 * e;
      }
      if (this.castT <= 0) this.castKind = null;
    }

    const bob = Math.sin(this.handTime * 1.7) * 0.005;
    const sway = Math.sin(this.handTime * 0.85) * 0.004;
    this.handRig.position.set(this.poseX + sway + dx, this.poseY + bob + dy, this.poseZ + dz);
    this.handRig.rotation.set(this.poseRx + drx, this.poseRy + dry, this.poseRz + drz);
    this.handRoot.scale.setScalar(scale);

    const orbY = this.poseOrbY + Math.sin(this.handTime * 2.1) * 0.006;
    this.orbMesh.position.set(HAND_ORB_X, orbY, HAND_ORB_Z);
    this.glyphRing.position.set(HAND_ORB_X, orbY, HAND_ORB_Z);
    this.orbSprite.position.set(HAND_ORB_X, orbY, HAND_ORB_Z);
    this.orbMesh.scale.setScalar(1 + pulse * 0.75);
    this.glyphRing.rotation.x = 0.55 + Math.sin(this.handTime * 1.3) * 0.2;
    this.glyphRing.rotation.y += dt * 1.1;
    this.glyphRing.rotation.z += dt * 0.45;
    this.glyphRing.scale.setScalar(1 + pulse * 0.35);
    this.orbSprite.scale.setScalar(HAND_GLOW_BASE * (1 + pulse * 1.2));
    this.spriteMat.opacity = 0.72 + pulse * 0.25;
  }
}
