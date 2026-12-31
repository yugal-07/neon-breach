import * as THREE from 'three';
import type { AudioEngine } from './audio';
import { createCelMaterial } from './cel';
import {
  addDynamicObstacle,
  isFree,
  raycastCity,
  removeDynamicObstacle,
} from './city';
import {
  COMBOS,
  ELEMENT_ORDER,
  ELEMENTS,
  WORLD,
  type ElementId,
  type PowerSlot,
  type QualitySettings,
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
import type { ElementHitOutcome, Enemy, EnemyManager } from './enemies';
import { LaserVfx } from './laserVfx';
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
  /** Optional feel hooks: screen flash, camera kick, brief hit-stop. */
  onScreenFlash?: (element: ElementId, strength: number) => void;
  onCameraKick?: (amount: number) => void;
  onHitStop?: (seconds: number) => void;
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

/** Camera kick on cast release, per element (heavy). */
const HEAVY_KICK: Record<ElementId, number> = { water: 0.24, wind: 0.28, fire: 0.36, earth: 0.4 };

/**
 * Elemental powers: casting, instant laser attacks, terrain patches, earth
 * pillar, and the left-hand view-model. All tuning comes from ELEMENTS /
 * ELEMENT_RULES / COMBOS in constants.ts.
 */
export class Powers {
  readonly state: PowerState;

  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly enemies: EnemyManager;
  private readonly effects: Effects;
  private readonly audio: AudioEngine;
  private readonly vfx: LaserVfx;

  private readonly fxColor: Record<ElementId, THREE.Color>;
  private readonly hdrColor: Record<ElementId, THREE.Color>;

  private readonly patches: PatchSlot[] = [];
  private readonly hits: Enemy[] = [];

  // Reused scratch vectors — nothing in update/cast allocates per frame.
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpC = new THREE.Vector3();
  private readonly tmpD = new THREE.Vector3();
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
  private vfxTier = 2;
  private castHits = 0;

  // hand cast motion smear (pooled afterimages)
  private readonly ghosts: THREE.Mesh[] = [];
  private readonly ghostMats: THREE.MeshBasicMaterial[] = [];
  private readonly ghostHist: THREE.Vector3[] = [];
  private smearT = 0;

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
    this.vfx = new LaserVfx(scene, glowTex);
    this.state = createPowerState(ELEMENT_ORDER);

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

    // pooled afterimage ghost orbs (camera-space, trailing the casting orb)
    for (let i = 0; i < 4; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: this.hdrColor.water,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        depthTest: false,
        blending: THREE.AdditiveBlending,
      });
      this.ownedMats.push(mat);
      const m = new THREE.Mesh(orbGeo, mat);
      m.position.copy(this.orbMesh.position);
      m.visible = false;
      m.frustumCulled = false;
      m.renderOrder = 19;
      this.handRoot.add(m);
      this.ghosts.push(m);
      this.ghostMats.push(mat);
      this.ghostHist.push(new THREE.Vector3());
    }

    this.snapPose();
    this.applyElementLook();
  }

  // ------------------------------------------------------------------ public API

  reset(unlocked: ElementId[]): void {
    Object.assign(this.state, createPowerState(ELEMENT_ORDER.filter((id) => unlocked.includes(id))));
    this.energyFlash = false;
    this.vfx.clear();
    this.clearPillar();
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
    this.smearT = 0;
    for (let i = 0; i < this.ghosts.length; i++) {
      this.ghosts[i]!.visible = false;
      this.ghostMats[i]!.opacity = 0;
    }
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

  /** Apply quality tier gating to the VFX pools and the hand smear. */
  setQuality(q: QualitySettings): void {
    this.vfxTier = Math.max(0, Math.min(2, Math.round(q.vfx)));
    this.vfx.setQuality(q);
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
    for (let i = 0; i < this.patches.length; i++) this.updatePatch(this.patches[i]!, step);
    if (this.pillarActive) {
      this.pillarT -= step;
      if (this.pillarT <= 0) this.clearPillar();
    }
    this.updateHand(step);
    this.vfx.update(step);
  }

  dispose(): void {
    this.vfx.dispose();
    this.clearPillar();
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
    this.castHits = 0;
    this.executeCast(id, slot, ctx);
    this.castFeedback(id, slot, ctx);
    return true;
  }

  /** Shared cast-side feel: hand flare, camera kick, screen flash and hit-stop. */
  private castFeedback(id: ElementId, slot: PowerSlot, ctx: PowerCastContext): void {
    const heavy = slot === 'heavy';
    const hand = this.handWorld(ctx.camera, this.tmpC);
    this.vfx.castPulse(id, hand, heavy);
    if (slot === 'move') {
      ctx.onCameraKick?.(0.12);
      ctx.onScreenFlash?.(id, 0.22);
      return;
    }
    if (heavy) {
      ctx.onCameraKick?.(HEAVY_KICK[id] + (this.castHits > 0 ? 0.06 : 0));
      ctx.onScreenFlash?.(id, this.castHits > 0 ? 0.62 : 0.42);
      if (this.castHits > 0) ctx.onHitStop?.(0.05);
    } else {
      ctx.onCameraKick?.(0.045 + (this.castHits > 0 ? 0.02 : 0));
      ctx.onScreenFlash?.(id, this.castHits > 0 ? 0.22 : 0.12);
    }
  }

  /** Extra punch when a hit resolves an elemental combo (freeze, shatter, steam, mud). */
  private comboBurst(outcome: ElementHitOutcome, x: number, y: number, z: number): void {
    if (outcome.added.includes('frozen')) {
      this.tmpC.set(x, y, z);
      this.vfx.impact('water', this.tmpC, { heavy: true, radius: 1.15 });
      this.vfx.shockwave('water', x, z, 2.8, true);
    } else if (outcome.removed.includes('frozen')) {
      this.tmpC.set(x, y, z);
      this.vfx.impact('earth', this.tmpC, { heavy: true, radius: 1.2 });
    } else if (outcome.added.includes('mud')) {
      this.vfx.groundGlyph('earth', x, z, 1.9, 1.1);
    } else if (outcome.removed.includes('wet') && outcome.bonus > 0) {
      // steam burst
      this.tmpC.set(x, y, z);
      this.effects.ring(this.tmpC, this.fxColor.wind, { from: 0.4, to: 3.2, life: 0.35, strength: 1.1 });
    }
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
        if (slot === 'light') this.windLaser(ctx);
        else this.windGale(ctx);
        break;
      case 'fire':
        if (slot === 'light') this.fireLaser(ctx);
        else this.fireWave(ctx);
        break;
      case 'earth':
        if (slot === 'light') this.earthLaser(ctx);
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
      this.vfx.trail('water', this.tmpA, this.tmpB, { heavy: false });
      this.vfx.shockwave('water', px, pz, 2.6, true);
      this.vfx.groundGlyph('water', px, pz, 2.0, 1.2);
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
      this.vfx.shockwave('wind', px, pz, 2.8, true);
      this.vfx.groundGlyph('wind', px, pz, 2.1, 1.2);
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
      this.tmpC.set(px + this.tmpDir.x * 1.6, gy + 0.35, pz + this.tmpDir.z * 1.6);
      this.vfx.trail('fire', this.tmpA, this.tmpC, { heavy: false });
      this.vfx.shockwave('fire', px, pz, 3.0, true);
      this.vfx.groundGlyph('fire', px, pz, 2.2, 1.25);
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
      this.vfx.shockwave('earth', this.aimX, this.aimZ, radius * 2.4, true);
      this.vfx.groundGlyph('earth', this.aimX, this.aimZ, radius * 2.0, 1.6);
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
      this.enemies.hitElement(e, spec.damage * ctx.damageMul, 'water', 'light');
      const gy = walkHeight(e.pos.x, e.pos.z);
      this.tmpC.set(e.pos.x, gy + e.hitBaseY + e.bodyY, e.pos.z);
      this.vfx.impact('water', this.tmpC, { heavy: false, radius: 0.85 });
    }
    const hitCount = this.hits.length;
    this.castHits = hitCount;
    this.hits.length = 0;

    // Hand-to-target whip streak (lower-left of view), clamped by city geometry.
    ctx.camera.getWorldDirection(this.tmpDir);
    const wall = raycastCity(ctx.camera.position, this.tmpDir, range);
    const end = this.tmpB.copy(ctx.camera.position).addScaledVector(this.tmpDir, wall ? wall.t : range);
    if (nearest) {
      const gy = walkHeight(nearest.pos.x, nearest.pos.z);
      end.set(nearest.pos.x, gy + nearest.hitBaseY + nearest.bodyY, nearest.pos.z);
    }
    const hand = this.handWorld(ctx.camera, this.tmpA);
    this.vfx.beam('water', hand, end, { heavy: false, width: 0.9 });
    if (hitCount === 0) this.vfx.impact('water', end, { heavy: false, radius: 0.6 });
    if (hitCount > 0) this.audio.elementImpact('water');
  }

  private waterFreezeWave(ctx: PowerCastContext): void {
    const spec = ELEMENTS.water.heavy;
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const range = spec.range ?? 8;
    this.hits.length = 0;
    this.enemies.queryCone(px, pz, ctx.yaw, range, spec.arcDeg ?? 80, this.hits);
    let hits = 0;
    for (let i = 0; i < this.hits.length; i++) {
      const e = this.hits[i]!;
      const outcome = this.enemies.hitElement(e, spec.damage * ctx.damageMul, 'water', 'heavy');
      if (outcome.hit) {
        hits++;
        const gy = walkHeight(e.pos.x, e.pos.z);
        this.tmpC.set(e.pos.x, gy + e.hitBaseY + e.bodyY, e.pos.z);
        this.vfx.impact('water', this.tmpC, { heavy: true });
        this.comboBurst(outcome, e.pos.x, gy + 1, e.pos.z);
      }
    }
    this.hits.length = 0;
    this.castHits = hits;
    if (hits > 0) ctx.onHeal(spec.heal ?? ELEMENTS.water.heavy.heal ?? 10);
    this.coneLaser(ctx, 'water', range, hits);
    const gx = px - Math.sin(ctx.yaw) * range * 0.5;
    const gz = pz - Math.cos(ctx.yaw) * range * 0.5;
    this.vfx.shockwave('water', gx, gz, 4.6, true);
    this.vfx.groundGlyph('water', gx, gz, 3.0, 1.35);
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
        const gy = walkHeight(e.pos.x, e.pos.z);
        this.tmpC.set(e.pos.x, gy + e.hitBaseY + e.bodyY, e.pos.z);
        this.vfx.impact('wind', this.tmpC, { heavy: true });
        this.comboBurst(outcome, e.pos.x, gy + 1, e.pos.z);
      }
    }
    this.hits.length = 0;
    this.castHits = hits;
    this.coneLaser(ctx, 'wind', range, hits);
    const gx = px - Math.sin(ctx.yaw) * range * 0.5;
    const gz = pz - Math.cos(ctx.yaw) * range * 0.5;
    this.vfx.shockwave('wind', gx, gz, 4.8, true);
    this.vfx.groundGlyph('wind', gx, gz, 3.1, 1.35);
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
      if (outcome.hit) {
        hits++;
        const gy = walkHeight(e.pos.x, e.pos.z);
        this.tmpC.set(e.pos.x, gy + e.hitBaseY + e.bodyY, e.pos.z);
        this.vfx.impact('fire', this.tmpC, { heavy: true });
        this.comboBurst(outcome, e.pos.x, gy + 1, e.pos.z);
      }
    }
    this.hits.length = 0;
    this.castHits = hits;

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

    this.coneLaser(ctx, 'fire', range, hits);
    const gx = px - Math.sin(ctx.yaw) * range * 0.5;
    const gz = pz - Math.cos(ctx.yaw) * range * 0.5;
    this.vfx.shockwave('fire', gx, gz, 5.0, true);
    this.vfx.groundGlyph('fire', gx, gz, 3.2, 1.4);
    if (hits > 0) this.audio.elementImpact('fire');
  }

  private handWorld(camera: THREE.PerspectiveCamera, out: THREE.Vector3): THREE.Vector3 {
    return out.set(-0.28, -0.24, -0.45).applyQuaternion(camera.quaternion).add(camera.position);
  }

  private coneLaser(ctx: PowerCastContext, element: ElementId, range: number, hits: number): void {
    ctx.camera.getWorldDirection(this.tmpDir);
    const wall = raycastCity(ctx.camera.position, this.tmpDir, range * 0.85);
    const end = this.tmpB.copy(ctx.camera.position).addScaledVector(this.tmpDir, wall ? wall.t : range * 0.85);
    const hand = this.handWorld(ctx.camera, this.tmpA);
    this.vfx.beam(element, hand, end, { heavy: true, width: 1.4 });
    if (hits === 0) this.vfx.impact(element, end, { heavy: true });
  }

  private windLaser(ctx: PowerCastContext): void {
    const spec = ELEMENTS.wind.light;
    const range = spec.range ?? 30;
    const origin = ctx.camera.position;
    const dir = ctx.camera.getWorldDirection(this.tmpDir);
    if (dir.lengthSq() < 1e-6) dir.set(-Math.sin(ctx.yaw), 0, -Math.cos(ctx.yaw)).normalize();
    const wall = raycastCity(origin, dir, range);
    const wallT = wall ? wall.t : range;
    const hit = this.enemies.raycast(origin, dir, wallT);
    const end = this.tmpB;
    if (hit) end.copy(hit.point);
    else if (wall) end.set(wall.x, wall.y, wall.z);
    else end.copy(origin).addScaledVector(dir, range);
    if (hit) this.enemies.hitElement(hit.enemy, spec.damage * ctx.damageMul, 'wind', 'light');
    this.castHits = hit ? 1 : 0;
    const hand = this.handWorld(ctx.camera, this.tmpA);
    this.vfx.beam('wind', hand, end, { heavy: false });
    this.vfx.impact('wind', end, { heavy: false, radius: hit ? 0.85 : wall ? 0.7 : 0.45 });
    if (hit || wall) this.audio.elementImpact('wind');
  }

  private fireLaser(ctx: PowerCastContext): void {
    const spec = ELEMENTS.fire.light;
    const range = spec.range ?? 40;
    const origin = ctx.camera.position;
    const dir = ctx.camera.getWorldDirection(this.tmpDir);
    if (dir.lengthSq() < 1e-6) dir.set(-Math.sin(ctx.yaw), 0, -Math.cos(ctx.yaw)).normalize();
    const wall = raycastCity(origin, dir, range);
    const wallT = wall ? wall.t : range;
    const hit = this.enemies.raycast(origin, dir, wallT);
    const end = this.tmpB;
    if (hit) end.copy(hit.point);
    else if (wall) end.set(wall.x, wall.y, wall.z);
    else end.copy(origin).addScaledVector(dir, range);
    const pad = spec.radius ?? 0.35;
    for (let i = 0; i < 4; i++) {
      this.tmpC.copy(origin).lerp(end, i / 3);
      this.ignitePatchesNear(this.tmpC.x, this.tmpC.y, this.tmpC.z, pad);
    }
    if (hit) this.enemies.hitElement(hit.enemy, spec.damage * ctx.damageMul, 'fire', 'light');
    this.castHits = hit ? 1 : 0;
    const hand = this.handWorld(ctx.camera, this.tmpA);
    this.vfx.beam('fire', hand, end, { heavy: false });
    this.vfx.impact('fire', end, { heavy: false, radius: hit ? 1.0 : wall ? 0.8 : 0.5 });
    if (hit || wall) this.audio.elementImpact('fire');
  }

  private earthLaser(ctx: PowerCastContext): void {
    const spec = ELEMENTS.earth.light;
    const range = spec.range ?? 18;
    const radius = spec.radius ?? 1.1;
    const origin = ctx.camera.position;
    const dir = ctx.camera.getWorldDirection(this.tmpDir);
    if (dir.lengthSq() < 1e-6) dir.set(-Math.sin(ctx.yaw), 0, -Math.cos(ctx.yaw)).normalize();
    const wall = raycastCity(origin, dir, range);
    const wallT = wall ? wall.t : range;
    const hit = this.enemies.raycast(origin, dir, wallT);
    const end = this.tmpB;
    if (hit) end.copy(hit.point);
    else if (wall) end.set(wall.x, wall.y, wall.z);
    else {
      end.copy(origin).addScaledVector(dir, range);
      const lim = WORLD.HALF - 0.5;
      end.x = clamp(end.x, -lim, lim);
      end.z = clamp(end.z, -lim, lim);
      end.y = walkHeight(end.x, end.z) + 0.08;
    }

    this.hits.length = 0;
    this.enemies.queryRadius(end.x, end.z, radius, this.hits, { fromX: ctx.playerPos.x, fromZ: ctx.playerPos.z });
    for (let i = 0; i < this.hits.length; i++) {
      const e = this.hits[i]!;
      this.enemies.hitElement(e, spec.damage * ctx.damageMul, 'earth', 'light');
    }
    this.castHits = this.hits.length;
    this.hits.length = 0;

    const hand = this.handWorld(ctx.camera, this.tmpA);
    this.vfx.beam('earth', hand, end, { heavy: false });
    this.vfx.impact('earth', end, { heavy: true, radius });
    this.vfx.shockwave('earth', end.x, end.z, radius * 2.4, true);
    this.audio.elementImpact('earth');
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
      const outcome = this.enemies.hitElement(e, spec.damage * ctx.damageMul, 'earth', 'heavy');
      const gyE = walkHeight(e.pos.x, e.pos.z);
      this.comboBurst(outcome, e.pos.x, gyE + 1, e.pos.z);
    }
    this.castHits = this.hits.length;
    this.hits.length = 0;

    const gy = walkHeight(tx, tz);
    const center = this.tmpA.set(tx, gy + 0.1, tz);
    const hand = this.handWorld(camera, this.tmpC);
    const target = this.tmpD.set(tx, gy + 0.3, tz);
    this.vfx.beam('earth', hand, target, { heavy: true, width: 1.4 });
    this.vfx.impact('earth', center, { heavy: true, radius: 1.8 });
    this.vfx.shockwave('earth', tx, tz, (spec.radius ?? 3) * 2.1, true);
    this.vfx.groundGlyph('earth', tx, tz, (spec.radius ?? 3) * 1.15, 1.9);
    this.audio.elementImpact('earth');

    this.placePatch(tx, tz, gy, spec.radius ?? 3, spec.patchTime ?? 5);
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
    const gy = walkHeight(p.x, p.z);
    this.tmpA.set(p.x, gy + 0.4, p.z);
    this.vfx.impact('fire', this.tmpA, { radius: 0.8 });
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
    this.smearT = 1;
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
    for (const m of this.ghostMats) m.color.copy(this.hdrColor[id]);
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

    // motion smear / afterimage trail behind the casting hand
    const gx = this.handRig.position.x + this.orbMesh.position.x;
    const gy = this.handRig.position.y + orbY;
    const gz = this.handRig.position.z + this.orbMesh.position.z;
    const gh = this.ghostHist;
    for (let i = gh.length - 1; i > 0; i--) gh[i]!.copy(gh[i - 1]!);
    gh[0]!.set(gx, gy, gz);
    if (this.smearT > 0) this.smearT = Math.max(0, this.smearT - dt * 3.4);
    const smearOn = this.vfxTier >= 1 && this.handVisible && this.smearT > 0.01;
    for (let i = 0; i < this.ghosts.length; i++) {
      const gm = this.ghosts[i]!;
      const mat = this.ghostMats[i]!;
      if (!smearOn) {
        gm.visible = false;
        mat.opacity = 0;
        continue;
      }
      const hist = gh[Math.min(gh.length - 1, i + 1)]!;
      gm.position.copy(hist);
      gm.scale.setScalar((1 + pulse * 0.5) * (1 + i * 0.42));
      mat.opacity = this.smearT * (0.5 - i * 0.11) * (0.55 + pulse * 0.45);
      gm.visible = true;
    }
  }
}
