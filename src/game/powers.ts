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
  /** How long the cast button was held before release (seconds). */
  holdT?: number;
  /** Third person: world-space casting hand, chest ray origin and crosshair-converging aim dir. */
  handPos?: THREE.Vector3;
  castOrigin?: THREE.Vector3;
  aimDir?: THREE.Vector3;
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

const ORB_HOVER: number = 0.85;
const ORB_BLAST: number = 1.0;

interface OrbAttack {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  dx: number;
  dy: number;
  dz: number;
  dist: number;
  range: number;
  radius: number;
  damage: number;
  charge: number;
  trailT: number;
  element: ElementId;
  onHeal?: (amount: number) => void;
  onCameraKick?: (amount: number) => void;
  onScreenFlash?: (element: ElementId, strength: number) => void;
  onHitStop?: (seconds: number) => void;
}

interface SunAttack {
  active: boolean;
  t: number;
  x: number;
  z: number;
  radius: number;
  damage: number;
  columnDone: boolean;
  onCameraKick?: (amount: number) => void;
  onScreenFlash?: (element: ElementId, strength: number) => void;
  onHitStop?: (seconds: number) => void;
}

interface RingAttack {
  active: boolean;
  x: number;
  y: number;
  z: number;
  dx: number;
  dz: number;
  speed: number;
  travelled: number;
  range: number;
  radius: number;
  damage: number;
  trailT: number;
  hitIds: number[];
  onCameraKick?: (amount: number) => void;
  onScreenFlash?: (element: ElementId, strength: number) => void;
}

interface WaveAttack {
  active: boolean;
  x: number;
  y: number;
  z: number;
  dx: number;
  dz: number;
  speed: number;
  travelled: number;
  range: number;
  radius: number;
  damage: number;
  trailT: number;
  hitIds: number[];
  onCameraKick?: (amount: number) => void;
  onScreenFlash?: (element: ElementId, strength: number) => void;
}

interface EarthRingAttack {
  active: boolean;
  t: number;
  x: number;
  z: number;
  radius: number;
  damage: number;
  knockback: number;
  onCameraKick?: (amount: number) => void;
  onScreenFlash?: (element: ElementId, strength: number) => void;
  onHitStop?: (seconds: number) => void;
}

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
  private vfxTier = 2;
  private castHits = 0;
  // Third-person anchors: the first-person hand view-model is hidden and casts originate
  // from the avatar's palm / chest instead of the orbit camera.
  private thirdPerson = false;
  private hasAnchor = false;
  private readonly anchorHand = new THREE.Vector3();
  private readonly anchorOrigin = new THREE.Vector3();
  private readonly anchorAim = new THREE.Vector3();

  // hand cast motion smear (pooled afterimages)
  private readonly ghosts: THREE.Mesh[] = [];
  private readonly ghostMats: THREE.MeshBasicMaterial[] = [];
  private readonly ghostHist: THREE.Vector3[] = [];
  private smearT = 0;

  // signature attack state (one projectile/entity per element at a time, reused)
  private readonly orb: OrbAttack = {
    active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, dx: 0, dy: 0, dz: -1,
    dist: 0, range: 16, radius: 2.6, damage: 0, charge: 0, trailT: 0, element: 'wind',
  };
  private readonly sun: SunAttack = {
    active: false, t: 0, x: 0, z: 0, radius: 4.2, damage: 0, columnDone: false,
  };
  private readonly ring: RingAttack = {
    active: false, x: 0, y: 0, z: 0, dx: 0, dz: -1, speed: 24, travelled: 0, range: 18,
    radius: 1.25, damage: 0, trailT: 0, hitIds: [],
  };
  private readonly wave: WaveAttack = {
    active: false, x: 0, y: 0, z: 0, dx: 0, dz: -1, speed: 20, travelled: 0, range: 16,
    radius: 3, damage: 0, trailT: 0, hitIds: [],
  };
  private readonly earthRing: EarthRingAttack = {
    active: false, t: 0, x: 0, z: 0, radius: 3.6, damage: 0, knockback: 7,
  };
  private holdActive = false;
  private holdT = 0;
  private holdEmit = 0;
  private holdPhase = 0;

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
    this.orb.active = false;
    this.orb.onHeal = undefined;
    this.sun.active = false;
    this.ring.active = false;
    this.ring.hitIds.length = 0;
    this.wave.active = false;
    this.wave.hitIds.length = 0;
    this.earthRing.active = false;
    this.holdActive = false;
    this.holdT = 0;
    this.holdEmit = 0;
    this.holdPhase = 0;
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

  /** Hide the first-person left-hand view-model while keeping world-space cast VFX active. */
  setThirdPerson(on: boolean): void {
    this.thirdPerson = on;
    this.applyElementLook();
  }

  /** Apply quality tier gating to the VFX pools and the hand smear. */
  setQuality(q: QualitySettings): void {
    this.vfxTier = Math.max(0, Math.min(2, Math.round(q.vfx)));
    this.vfx.setQuality(q);
  }

  /** Called by the input layer each frame with the power button hold state. */
  setHold(active: boolean, holdT: number): void {
    if (active && !this.holdActive) {
      const id = this.state.active;
      if (id) this.audio.elementAttack(id, 'heavy', 'windup');
    }
    this.holdActive = active;
    this.holdT = holdT;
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

  update(
    dt: number,
    camera: THREE.PerspectiveCamera,
    playerPos: THREE.Vector3,
    handAnchor?: THREE.Vector3,
    originAnchor?: THREE.Vector3,
    aimAnchor?: THREE.Vector3,
  ): void {
    regenEnergy(this.state, dt);
    const step = Math.max(0, dt);
    this.setAnchors(handAnchor, originAnchor, aimAnchor);
    for (let i = 0; i < this.patches.length; i++) this.updatePatch(this.patches[i]!, step);
    if (this.pillarActive) {
      this.pillarT -= step;
      if (this.pillarT <= 0) this.clearPillar();
    }
    this.updateAttacks(step, camera, playerPos);
    this.updateHand(step);
    this.vfx.update(step, camera);
  }

  /** Copy (or clear) the third-person cast anchors used for this frame's casts. */
  setAnchors(hand?: THREE.Vector3, origin?: THREE.Vector3, aim?: THREE.Vector3): void {
    this.hasAnchor = !!hand;
    if (hand) this.anchorHand.copy(hand);
    if (origin) this.anchorOrigin.copy(origin);
    else if (hand) this.anchorOrigin.copy(hand);
    if (aim) this.anchorAim.copy(aim);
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
    if (!castPower(this.state, id, slot, ctx.now, ctx.cooldownMul)) return this.deny(id, slot);
    this.syncCtxAnchors(ctx);
    this.audio.elementCast(id, slot);
    this.audio.elementAttack(id, slot, 'cast', { charge: clamp((ctx.holdT ?? 0.35) / 1.35, 0, 1) });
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
      ctx.onCameraKick?.(0.28);
      ctx.onScreenFlash?.(id, 0.36);
      if (this.castHits > 0) ctx.onHitStop?.(0.04);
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
      if (id === 'water') this.waterTidalWave(ctx);
      else if (id === 'wind') this.windGaleCannon(ctx);
      else if (id === 'fire') this.fireRing(ctx);
      else this.earthSpike(ctx);
      return;
    }
    switch (id) {
      case 'water':
        if (slot === 'light') this.waterCrescent(ctx);
        else this.waterSwirlOrb(ctx);
        break;
      case 'wind':
        if (slot === 'light') this.windCyclone(ctx);
        else this.windVortexOrb(ctx);
        break;
      case 'fire':
        if (slot === 'light') this.fireFlameWhip(ctx);
        else this.fireHoveringSun(ctx);
        break;
      case 'earth':
        if (slot === 'light') this.earthRockRing(ctx);
        else this.earthBoulderLaunch(ctx);
        break;
    }
  }

  // ------------------------------------------------------------------ element casts

  // ------------------------------------------------------------------ water attacks (reference set)

  /** Water 1 — Water Crescent: clean crescent water slash sweeping across the caster's front. */
  private waterCrescent(ctx: PowerCastContext): void {
    const spec = ELEMENTS.water.light;
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const gy = walkHeight(px, pz);
    const range = spec.range ?? 7.5;
    const dx = -Math.sin(ctx.yaw);
    const dz = -Math.cos(ctx.yaw);
    this.hits.length = 0;
    this.enemies.queryCone(px, pz, ctx.yaw, range, spec.arcDeg ?? 80, this.hits);
    let hits = 0;
    for (let i = 0; i < this.hits.length; i++) {
      const e = this.hits[i]!;
      const outcome = this.enemies.hitElement(e, spec.damage * ctx.damageMul, 'water', 'light');
      if (outcome.hit) {
        hits++;
        this.enemies.knockback(e, e.pos.x - px, e.pos.z - pz, 3.5);
        const gyE = walkHeight(e.pos.x, e.pos.z);
        this.tmpC.set(e.pos.x, gyE + e.hitBaseY + e.bodyY, e.pos.z);
        this.vfx.impact('water', this.tmpC, { heavy: false, radius: 0.95 });
        this.comboBurst(outcome, e.pos.x, gyE + 1, e.pos.z);
      }
    }
    this.hits.length = 0;
    this.castHits = hits;
    this.vfx.waterCrescent(px, gy, pz, dx, dz, range);
    this.audio.elementAttack('water', 'light', 'travel');
    if (hits > 0) {
      this.audio.elementImpact('water');
      this.audio.elementAttack('water', 'light', 'impact');
    }
  }

  /** Water 2 — Swirling Orb: held charge sphere launches forward and bursts in a foamy splash. */
  private waterSwirlOrb(ctx: PowerCastContext): void {
    const spec = ELEMENTS.water.heavy;
    const hold = clamp(ctx.holdT ?? 0.35, 0.35, 1.35);
    const charge = clamp((hold - 0.35) / 1.0, 0, 1);
    const dir = this.castDir(ctx, this.tmpDir);
    if (dir.lengthSq() < 1e-6) dir.set(-Math.sin(ctx.yaw), 0, -Math.cos(ctx.yaw)).normalize();
    const hand = this.handWorld(ctx.camera, this.tmpA);
    const ox = hand.x + dir.x * 0.35;
    const oy = hand.y + dir.y * 0.35;
    const oz = hand.z + dir.z * 0.35;
    const range = spec.range ?? 16;
    const speed = spec.speed ?? 24;
    const radius = (spec.radius ?? 2.5) + charge * 0.7;
    const damage = spec.damage * ctx.damageMul * (0.85 + 0.35 * charge);
    const o = this.orb;
    o.active = true;
    o.element = 'water';
    o.onHeal = ctx.onHeal;
    o.x = ox;
    o.y = oy;
    o.z = oz;
    o.dx = dir.x;
    o.dy = dir.y;
    o.dz = dir.z;
    o.vx = dir.x * speed;
    o.vy = dir.y * speed;
    o.vz = dir.z * speed;
    o.dist = 0;
    o.range = range;
    o.radius = radius;
    o.damage = damage;
    o.charge = charge;
    o.trailT = 0;
    o.onCameraKick = ctx.onCameraKick;
    o.onScreenFlash = ctx.onScreenFlash;
    o.onHitStop = ctx.onHitStop;
    this.vfx.waterOrbLaunch(ox, oy, oz, dir.x, dir.y, dir.z, speed, range / speed + 0.12, charge);
    this.audio.elementAttack('water', 'heavy', 'travel', { charge });
    this.castHits = 0;
  }

  /** Water 3 — Tidal Wave: wide rolling wave wall that surges down the lane and crashes. */
  private waterTidalWave(ctx: PowerCastContext): void {
    const spec = ELEMENTS.water.move;
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const gy = walkHeight(px, pz);
    const dir = this.tmpDir;
    this.castDir(ctx, dir);
    dir.y = 0;
    if (dir.lengthSq() < 1e-4) dir.set(-Math.sin(ctx.yaw), 0, -Math.cos(ctx.yaw));
    dir.normalize();
    const speed = spec.speed ?? 20;
    const range = spec.range ?? 16;
    const radius = spec.radius ?? 3;
    const w = this.wave;
    w.active = true;
    w.x = px + dir.x * 1.4;
    w.z = pz + dir.z * 1.4;
    w.y = gy + 1.0;
    w.dx = dir.x;
    w.dz = dir.z;
    w.speed = speed;
    w.travelled = 0;
    w.range = range;
    w.radius = radius;
    w.damage = spec.damage * ctx.damageMul;
    w.trailT = 0;
    w.hitIds.length = 0;
    w.onCameraKick = ctx.onCameraKick;
    w.onScreenFlash = ctx.onScreenFlash;
    this.vfx.tidalWaveLaunch(px, gy, pz, dir.x, dir.z, speed, range / speed + 0.25, radius);
    this.audio.elementAttack('water', 'move', 'travel');
    this.castHits = 0;
  }

  // ------------------------------------------------------------------ wind attacks (reference set)

  /** Wind 1 — Cyclone: coiling swirl wind-up + wide ground-hugging vortex sweep around the caster. */
  private windCyclone(ctx: PowerCastContext): void {
    const spec = ELEMENTS.wind.light;
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const gy = walkHeight(px, pz);
    const radius = spec.range ?? 4.2;
    this.hits.length = 0;
    this.enemies.queryRadius(px, pz, radius, this.hits, { fromX: px, fromZ: pz });
    let hits = 0;
    for (let i = 0; i < this.hits.length; i++) {
      const e = this.hits[i]!;
      const outcome = this.enemies.hitElement(e, spec.damage * ctx.damageMul, 'wind', 'light');
      if (outcome.hit) {
        hits++;
        this.enemies.knockback(e, e.pos.x - px, e.pos.z - pz, spec.knockback ?? 8);
        const gyE = walkHeight(e.pos.x, e.pos.z);
        this.tmpC.set(e.pos.x, gyE + e.hitBaseY + e.bodyY, e.pos.z);
        this.vfx.impact('wind', this.tmpC, { heavy: false, radius: 0.95 });
        this.comboBurst(outcome, e.pos.x, gyE + 1, e.pos.z);
      }
    }
    this.hits.length = 0;
    this.castHits = hits;
    this.vfx.windCyclone(px, gy, pz, radius);
    this.audio.elementAttack('wind', 'light', 'travel');
    if (hits > 0) {
      this.audio.elementImpact('wind');
      this.audio.elementAttack('wind', 'light', 'impact');
    }
  }

  /** Wind 2 — Vortex Orb: held charge sphere launches forward and detonates in a wind dome. */
  private windVortexOrb(ctx: PowerCastContext): void {
    const spec = ELEMENTS.wind.heavy;
    const hold = clamp(ctx.holdT ?? 0.35, 0.35, 1.35);
    const charge = clamp((hold - 0.35) / 1.0, 0, 1);
    const dir = this.castDir(ctx, this.tmpDir);
    if (dir.lengthSq() < 1e-6) dir.set(-Math.sin(ctx.yaw), 0, -Math.cos(ctx.yaw)).normalize();
    const hand = this.handWorld(ctx.camera, this.tmpA);
    const ox = hand.x + dir.x * 0.35;
    const oy = hand.y + dir.y * 0.35;
    const oz = hand.z + dir.z * 0.35;
    const range = spec.range ?? 16;
    const speed = spec.speed ?? 26;
    const radius = (spec.radius ?? 2.6) + charge * 0.9;
    const damage = spec.damage * ctx.damageMul * (0.85 + 0.35 * charge);
    const o = this.orb;
    o.active = true;
    o.element = 'wind';
    o.onHeal = undefined;
    o.x = ox;
    o.y = oy;
    o.z = oz;
    o.dx = dir.x;
    o.dy = dir.y;
    o.dz = dir.z;
    o.vx = dir.x * speed;
    o.vy = dir.y * speed;
    o.vz = dir.z * speed;
    o.dist = 0;
    o.range = range;
    o.radius = radius;
    o.damage = damage;
    o.charge = charge;
    o.trailT = 0;
    o.onCameraKick = ctx.onCameraKick;
    o.onScreenFlash = ctx.onScreenFlash;
    o.onHitStop = ctx.onHitStop;
    this.vfx.windOrbLaunch(ox, oy, oz, dir.x, dir.y, dir.z, speed, range / speed + 0.12, charge);
    this.audio.elementAttack('wind', 'heavy', 'travel', { charge });
    this.castHits = 0;
  }

  /** Wind 3 — Gale Cannon: spiral ring tunnel piercing push downrange with debris drag and end burst. */
  private windGaleCannon(ctx: PowerCastContext): void {
    const spec = ELEMENTS.wind.move;
    const origin = this.castRayOrigin(ctx, this.tmpB);
    const dir = this.castDir(ctx, this.tmpDir);
    if (dir.lengthSq() < 1e-6) dir.set(-Math.sin(ctx.yaw), 0, -Math.cos(ctx.yaw)).normalize();
    const range = spec.range ?? 22;
    const radius = spec.radius ?? 1.5;
    const wall = raycastCity(origin, dir, range);
    const endT = wall ? wall.t : range;
    let hits = 0;
    for (const e of this.enemies.enemies) {
      if (e.state !== 'active') continue;
      const ey = walkHeight(e.pos.x, e.pos.z) + e.hitBaseY + e.bodyY;
      const ex = e.pos.x - origin.x;
      const eyv = ey - origin.y;
      const ez = e.pos.z - origin.z;
      const t = clamp(ex * dir.x + eyv * dir.y + ez * dir.z, 0, endT);
      const cxp = origin.x + dir.x * t;
      const cyp = origin.y + dir.y * t;
      const czp = origin.z + dir.z * t;
      const dd = Math.hypot(e.pos.x - cxp, ey - cyp, e.pos.z - czp);
      if (dd > radius + e.radius) continue;
      const outcome = this.enemies.hitElement(e, spec.damage * ctx.damageMul, 'wind', 'move');
      if (outcome.hit) {
        hits++;
        this.enemies.knockback(e, dir.x, dir.z, 11);
        const gyE = walkHeight(e.pos.x, e.pos.z);
        this.tmpC.set(e.pos.x, gyE + e.hitBaseY + e.bodyY, e.pos.z);
        this.vfx.impact('wind', this.tmpC, { heavy: false, radius: 1.0 });
        this.comboBurst(outcome, e.pos.x, gyE + 1, e.pos.z);
      }
    }
    this.castHits = hits;
    this.vfx.windTunnel(origin.x, origin.y - 0.08, origin.z, dir.x, dir.y, dir.z, endT, radius);
    this.audio.elementAttack('wind', 'move', 'travel');
    if (hits > 0) {
      this.audio.elementImpact('wind');
      this.audio.elementAttack('wind', 'move', 'impact');
      ctx.onHitStop?.(0.04);
    }
  }

  // ------------------------------------------------------------------ fire attacks (reference set)

  /** Fire 1 — Flame Whip: thick flame plume arcs overhead and sweeps down through a close target. */
  private fireFlameWhip(ctx: PowerCastContext): void {
    const spec = ELEMENTS.fire.light;
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const range = spec.range ?? 7;
    this.hits.length = 0;
    this.enemies.queryCone(px, pz, ctx.yaw, range, spec.arcDeg ?? 65, this.hits);
    let hits = 0;
    let nearest: Enemy | null = null;
    let nearestD = Infinity;
    for (let i = 0; i < this.hits.length; i++) {
      const e = this.hits[i]!;
      const outcome = this.enemies.hitElement(e, spec.damage * ctx.damageMul, 'fire', 'light');
      if (outcome.hit) {
        hits++;
        const gy = walkHeight(e.pos.x, e.pos.z);
        this.tmpC.set(e.pos.x, gy + e.hitBaseY + e.bodyY, e.pos.z);
        this.vfx.impact('fire', this.tmpC, { heavy: false, radius: 1.0 });
        this.comboBurst(outcome, e.pos.x, gy + 1, e.pos.z);
        const d = (e.pos.x - px) * (e.pos.x - px) + (e.pos.z - pz) * (e.pos.z - pz);
        if (d < nearestD) {
          nearestD = d;
          nearest = e;
        }
      }
    }
    this.hits.length = 0;
    this.castHits = hits;
    const hand = this.handWorld(ctx.camera, this.tmpA);
    const dir = this.castDir(ctx, this.tmpDir);
    const origin = this.castRayOrigin(ctx, this.tmpB);
    let ex: number;
    let ey: number;
    let ez: number;
    if (nearest) {
      const gyE = walkHeight(nearest.pos.x, nearest.pos.z);
      ex = nearest.pos.x;
      ey = gyE + nearest.hitBaseY + nearest.bodyY;
      ez = nearest.pos.z;
    } else {
      const wall = raycastCity(origin, dir, range);
      if (wall) {
        ex = wall.x;
        ey = wall.y;
        ez = wall.z;
      } else {
        ex = origin.x + dir.x * range * 0.75;
        ey = origin.y + dir.y * range * 0.75 - 0.25;
        ez = origin.z + dir.z * range * 0.75;
      }
    }
    this.vfx.fireWhip(hand.x, hand.y, hand.z, ex, ey, ez);
    this.audio.elementAttack('fire', 'light', 'travel');
    if (hits > 0) {
      this.audio.elementImpact('fire');
      this.audio.elementAttack('fire', 'light', 'impact');
    }
  }

  /** Fire 2 — Hovering Sun: a sun orb marks the aim point, drops a fire column, then detonates. */
  private fireHoveringSun(ctx: PowerCastContext): void {
    const spec = ELEMENTS.fire.heavy;
    const range = spec.range ?? 16;
    const origin = this.castRayOrigin(ctx, this.tmpB);
    const dir = this.castDir(ctx, this.tmpDir);
    if (dir.lengthSq() < 1e-6) dir.set(-Math.sin(ctx.yaw), 0, -Math.cos(ctx.yaw)).normalize();
    const wall = raycastCity(origin, dir, range);
    const hitEnemy = this.enemies.raycast(origin, dir, wall ? wall.t : range);
    let tx: number;
    let tz: number;
    if (hitEnemy) {
      tx = hitEnemy.enemy.pos.x;
      tz = hitEnemy.enemy.pos.z;
    } else if (wall) {
      tx = wall.x;
      tz = wall.z;
    } else {
      tx = origin.x + dir.x * range;
      tz = origin.z + dir.z * range;
    }
    const lim = WORLD.HALF - 0.5;
    tx = clamp(tx, -lim, lim);
    tz = clamp(tz, -lim, lim);
    const hold = clamp(ctx.holdT ?? 0.5, 0.35, 1.6);
    const charge = clamp((hold - 0.35) / 1.0, 0, 1);
    const radius = (spec.radius ?? 4.2) + charge * 0.7;
    const damage = spec.damage * ctx.damageMul * (0.9 + 0.25 * charge);
    const su = this.sun;
    su.active = true;
    su.t = 0;
    su.x = tx;
    su.z = tz;
    su.radius = radius;
    su.damage = damage;
    su.columnDone = false;
    su.onCameraKick = ctx.onCameraKick;
    su.onScreenFlash = ctx.onScreenFlash;
    su.onHitStop = ctx.onHitStop;
    this.vfx.fireSunHover(tx, tz, charge);
    this.castHits = 0;
  }

  /** Fire 3 — Fire Ring: flat spinning fire disc projectile that hits along its path and shatters. */
  private fireRing(ctx: PowerCastContext): void {
    const spec = ELEMENTS.fire.move;
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const gy = walkHeight(px, pz);
    const dir = this.tmpDir;
    this.castDir(ctx, dir);
    dir.y = 0;
    if (dir.lengthSq() < 1e-4) dir.set(-Math.sin(ctx.yaw), 0, -Math.cos(ctx.yaw));
    dir.normalize();
    const speed = spec.speed ?? 24;
    const range = spec.range ?? 18;
    const r = this.ring;
    r.active = true;
    r.x = px + dir.x * 1.2;
    r.z = pz + dir.z * 1.2;
    r.y = gy + 1.0;
    r.dx = dir.x;
    r.dz = dir.z;
    r.speed = speed;
    r.travelled = 0;
    r.range = range;
    r.radius = spec.radius ?? 1.25;
    r.damage = spec.damage * ctx.damageMul;
    r.trailT = 0;
    r.hitIds.length = 0;
    r.onCameraKick = ctx.onCameraKick;
    r.onScreenFlash = ctx.onScreenFlash;
    this.vfx.fireRingLaunch(r.x, r.y, r.z, dir.x, dir.z, speed, range / speed + 0.15);
    this.audio.elementAttack('fire', 'move', 'travel');
    this.castHits = 0;
  }

  // ------------------------------------------------------------------ earth attacks (reference set)

  /** Earth 1 — Rock Ring: stomp gathers orbiting boulders, then blasts them outward. */
  private earthRockRing(ctx: PowerCastContext): void {
    const spec = ELEMENTS.earth.light;
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const gy = walkHeight(px, pz);
    const radius = spec.range ?? 3.6;
    const er = this.earthRing;
    er.active = true;
    er.t = 0;
    er.x = px;
    er.z = pz;
    er.radius = radius;
    er.damage = spec.damage * ctx.damageMul;
    er.knockback = spec.knockback ?? 7;
    er.onCameraKick = ctx.onCameraKick;
    er.onScreenFlash = ctx.onScreenFlash;
    er.onHitStop = ctx.onHitStop;
    this.vfx.earthRockRing(px, gy, pz, radius, 7);
    this.audio.elementAttack('earth', 'light', 'travel');
    this.castHits = 0;
  }

  /** Earth 2 — Boulder Launch: held boulder clump launches forward and explodes on impact. */
  private earthBoulderLaunch(ctx: PowerCastContext): void {
    const spec = ELEMENTS.earth.heavy;
    const hold = clamp(ctx.holdT ?? 0.35, 0.35, 1.35);
    const charge = clamp((hold - 0.35) / 1.0, 0, 1);
    const dir = this.castDir(ctx, this.tmpDir);
    if (dir.lengthSq() < 1e-6) dir.set(-Math.sin(ctx.yaw), 0, -Math.cos(ctx.yaw)).normalize();
    const hand = this.handWorld(ctx.camera, this.tmpA);
    const ox = hand.x + dir.x * 0.35;
    const oy = hand.y + dir.y * 0.35;
    const oz = hand.z + dir.z * 0.35;
    const range = spec.range ?? 20;
    const speed = spec.speed ?? 27;
    const radius = (spec.radius ?? 2.4) + charge * 0.6;
    const damage = spec.damage * ctx.damageMul * (0.85 + 0.35 * charge);
    const o = this.orb;
    o.active = true;
    o.element = 'earth';
    o.onHeal = undefined;
    o.x = ox;
    o.y = oy;
    o.z = oz;
    o.dx = dir.x;
    o.dy = dir.y;
    o.dz = dir.z;
    o.vx = dir.x * speed;
    o.vy = dir.y * speed;
    o.vz = dir.z * speed;
    o.dist = 0;
    o.range = range;
    o.radius = radius;
    o.damage = damage;
    o.charge = charge;
    o.trailT = 0;
    o.onCameraKick = ctx.onCameraKick;
    o.onScreenFlash = ctx.onScreenFlash;
    o.onHitStop = ctx.onHitStop;
    this.vfx.earthBoulderLaunch(ox, oy, oz, dir.x, dir.y, dir.z, speed, range / speed + 0.12);
    this.audio.elementAttack('earth', 'heavy', 'travel', { charge });
    this.castHits = 0;
  }

  /** Earth 3 — Earth Spike: jagged pillar erupts under the target, rocks blast outward. */
  private earthSpike(ctx: PowerCastContext): void {
    const spec = ELEMENTS.earth.move;
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const range = spec.range ?? 18;
    const radius = spec.radius ?? 2.6;
    this.castDir(ctx, this.tmpDir);
    const origin = this.castRayOrigin(ctx, this.tmpA);
    const wall = raycastCity(origin, this.tmpDir, range);
    let tx: number;
    let tz: number;
    if (wall) {
      tx = wall.x;
      tz = wall.z;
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
    this.enemies.queryRadius(tx, tz, radius, this.hits, { fromX: px, fromZ: pz });
    let hits = 0;
    for (let i = 0; i < this.hits.length; i++) {
      const e = this.hits[i]!;
      const outcome = this.enemies.hitElement(e, spec.damage * ctx.damageMul, 'earth', 'move');
      if (outcome.hit) {
        hits++;
        this.enemies.knockback(e, e.pos.x - tx, e.pos.z - tz, 8);
        const gyE = walkHeight(e.pos.x, e.pos.z);
        this.tmpC.set(e.pos.x, gyE + e.hitBaseY + e.bodyY, e.pos.z);
        this.vfx.impact('earth', this.tmpC, { heavy: true, radius: 1.0 });
        this.comboBurst(outcome, e.pos.x, gyE + 1, e.pos.z);
      }
    }
    this.hits.length = 0;
    this.castHits = hits;

    const gy = walkHeight(tx, tz);
    this.vfx.earthSpikeErupt(tx, tz, radius);
    this.placePatch(tx, tz, gy, radius * 0.9, 3.0);
    if (hits > 0) this.audio.elementImpact('earth');
    this.audio.elementAttack('earth', 'move', 'impact');
  }

  // ------------------------------------------------------------------ delayed attack updates

  private updateAttacks(dt: number, camera: THREE.PerspectiveCamera, playerPos: THREE.Vector3): void {
    // charging flourish while holding the cast button (all four elements charge their heavy)
    if (this.holdActive && this.holdT >= 0.12) {
      const id = this.state.active;
      if (id) {
        this.holdEmit -= dt;
        if (this.holdEmit <= 0) {
          this.holdEmit = 0.08;
          const charge = clamp(this.holdT / 1.15, 0, 1);
          if (id === 'earth') {
            this.holdPhase += 0.65;
            this.vfx.earthBoulderCharge(playerPos.x, playerPos.y + 0.95, playerPos.z, charge, this.holdPhase);
          } else {
            const hand = this.handWorld(camera, this.tmpA);
            if (id === 'wind') this.vfx.windOrbCharge(hand.x, hand.y, hand.z, charge);
            else if (id === 'fire') this.vfx.fireChargeOrb(hand.x, hand.y, hand.z, charge);
            else this.vfx.waterOrbCharge(hand.x, hand.y, hand.z, charge);
          }
        }
      }
    } else {
      this.holdEmit = 0;
    }

    if (this.orb.active) {
      const o = this.orb;
      if (dt > 0) {
        const speed = Math.hypot(o.vx, o.vy, o.vz);
        const move = speed * dt;
        this.tmpA.set(o.x, o.y, o.z);
        this.tmpB.set(o.dx, o.dy, o.dz);
        const wall = raycastCity(this.tmpA, this.tmpB, move + 0.25);
        o.x += o.vx * dt;
        o.y += o.vy * dt;
        o.z += o.vz * dt;
        o.dist += move;
        let hit = false;
        for (const e of this.enemies.enemies) {
          if (e.state !== 'active') continue;
          const gyE = walkHeight(e.pos.x, e.pos.z);
          const dx = e.pos.x - o.x;
          const dy = gyE + e.hitBaseY + e.bodyY - o.y;
          const dz = e.pos.z - o.z;
          const rr = o.radius * 0.55 + e.radius;
          if (dx * dx + dy * dy + dz * dz < rr * rr) {
            hit = true;
            break;
          }
        }
        o.trailT -= dt;
        if (o.trailT <= 0) {
          o.trailT = 0.03;
          if (o.element === 'water') this.vfx.waterOrbTrail(o.x, o.y, o.z, o.dx, o.dy, o.dz);
          else if (o.element === 'earth') this.vfx.earthBoulderTrail(o.x, o.y, o.z, o.dx, o.dy, o.dz);
          else this.vfx.windOrbTrail(o.x, o.y, o.z, o.dx, o.dy, o.dz);
        }
        if (wall || hit || o.dist >= o.range) this.detonateOrb(playerPos);
      }
    }

    if (this.sun.active) {
      const su = this.sun;
      su.t += dt;
      if (!su.columnDone && su.t >= ORB_HOVER) {
        su.columnDone = true;
        this.vfx.fireColumn(su.x, su.z);
        this.audio.elementImpact('fire');
        this.audio.elementAttack('fire', 'heavy', 'travel');
      }
      if (su.t >= ORB_BLAST) {
        su.active = false;
        this.hits.length = 0;
        this.enemies.queryRadius(su.x, su.z, su.radius, this.hits, { fromX: playerPos.x, fromZ: playerPos.z });
        let hits = 0;
        for (let i = 0; i < this.hits.length; i++) {
          const e = this.hits[i]!;
          const outcome = this.enemies.hitElement(e, su.damage, 'fire', 'heavy');
          if (outcome.hit) {
            hits++;
            this.enemies.knockback(e, e.pos.x - su.x, e.pos.z - su.z, 8);
            this.comboBurst(outcome, e.pos.x, walkHeight(e.pos.x, e.pos.z) + 1, e.pos.z);
          }
        }
        this.hits.length = 0;
        this.castHits = hits;
        this.vfx.fireExplosion(su.x, su.z, su.radius);
        su.onCameraKick?.(0.5);
        su.onScreenFlash?.('fire', 0.72);
        if (hits > 0) su.onHitStop?.(0.08);
        this.audio.elementImpact('fire');
        this.audio.elementAttack('fire', 'heavy', 'impact');
      }
    }

    if (this.ring.active) {
      const r = this.ring;
      if (dt > 0) {
        const stepDist = r.speed * dt;
        r.y = walkHeight(r.x, r.z) + 1.0;
        this.tmpA.set(r.x, r.y, r.z);
        this.tmpB.set(r.dx, 0, r.dz);
        const wall = raycastCity(this.tmpA, this.tmpB, stepDist + 0.3);
        r.x += r.dx * stepDist;
        r.z += r.dz * stepDist;
        r.travelled += stepDist;
        for (const e of this.enemies.enemies) {
          if (e.state !== 'active') continue;
          if (r.hitIds.includes(e.id)) continue;
          const dx = e.pos.x - r.x;
          const dz = e.pos.z - r.z;
          const rr = r.radius + e.radius;
          if (dx * dx + dz * dz > rr * rr) continue;
          const outcome = this.enemies.hitElement(e, r.damage, 'fire', 'move');
          r.hitIds.push(e.id);
          if (outcome.hit) {
            this.castHits++;
            this.enemies.knockback(e, dx, dz, 5);
            const gyE = walkHeight(e.pos.x, e.pos.z);
            this.tmpC.set(e.pos.x, gyE + e.hitBaseY + e.bodyY, e.pos.z);
            this.vfx.impact('fire', this.tmpC, { heavy: false, radius: 1.1 });
            this.comboBurst(outcome, e.pos.x, gyE + 1, e.pos.z);
          }
        }
        r.trailT -= dt;
        if (r.trailT <= 0) {
          r.trailT = 0.025;
          this.vfx.fireRingTrail(r.x, r.y, r.z, r.dx, r.dz);
        }
        if (wall || r.travelled >= r.range) {
          r.active = false;
          this.vfx.fireRingShatter(r.x, r.z);
          r.onCameraKick?.(0.18);
          this.audio.elementAttack('fire', 'move', 'impact');
          if (this.castHits > 0) this.audio.elementImpact('fire');
        }
      }
    }

    if (this.wave.active) {
      const w = this.wave;
      if (dt > 0) {
        const stepDist = w.speed * dt;
        w.y = walkHeight(w.x, w.z) + 1.0;
        this.tmpA.set(w.x, w.y, w.z);
        this.tmpB.set(w.dx, 0, w.dz);
        const wall = raycastCity(this.tmpA, this.tmpB, stepDist + 0.45);
        w.x += w.dx * stepDist;
        w.z += w.dz * stepDist;
        w.travelled += stepDist;
        for (const e of this.enemies.enemies) {
          if (e.state !== 'active') continue;
          if (w.hitIds.includes(e.id)) continue;
          const dx = e.pos.x - w.x;
          const dz = e.pos.z - w.z;
          const rr = w.radius + e.radius;
          if (dx * dx + dz * dz > rr * rr) continue;
          const outcome = this.enemies.hitElement(e, w.damage, 'water', 'move');
          w.hitIds.push(e.id);
          if (outcome.hit) {
            this.castHits++;
            this.enemies.knockback(e, w.dx, w.dz, 7);
            const gyE = walkHeight(e.pos.x, e.pos.z);
            this.tmpC.set(e.pos.x, gyE + e.hitBaseY + e.bodyY, e.pos.z);
            this.vfx.impact('water', this.tmpC, { heavy: false, radius: 1.2 });
            this.comboBurst(outcome, e.pos.x, gyE + 1, e.pos.z);
          }
        }
        w.trailT -= dt;
        if (w.trailT <= 0) {
          w.trailT = 0.035;
          this.vfx.tidalWaveTrail(w.x, w.y, w.z, w.dx, w.dz, w.radius);
        }
        if (wall || w.travelled >= w.range) {
          w.active = false;
          this.vfx.tidalWaveCrash(w.x, w.z, w.radius);
          w.onCameraKick?.(0.2);
          w.onScreenFlash?.('water', 0.22);
          this.audio.elementAttack('water', 'move', 'impact');
          if (this.castHits > 0) this.audio.elementImpact('water');
        }
      }
    }

    if (this.earthRing.active) {
      const er = this.earthRing;
      er.t += dt;
      if (er.t >= 0.42) {
        er.active = false;
        this.hits.length = 0;
        this.enemies.queryRadius(er.x, er.z, er.radius, this.hits, { fromX: er.x, fromZ: er.z });
        let hits = 0;
        for (let i = 0; i < this.hits.length; i++) {
          const e = this.hits[i]!;
          const outcome = this.enemies.hitElement(e, er.damage, 'earth', 'light');
          if (outcome.hit) {
            hits++;
            this.enemies.knockback(e, e.pos.x - er.x, e.pos.z - er.z, er.knockback);
            const gyE = walkHeight(e.pos.x, e.pos.z);
            this.tmpC.set(e.pos.x, gyE + e.hitBaseY + e.bodyY, e.pos.z);
            this.vfx.impact('earth', this.tmpC, { heavy: false, radius: 1.0 });
            this.comboBurst(outcome, e.pos.x, gyE + 1, e.pos.z);
          }
        }
        this.hits.length = 0;
        this.castHits = hits;
        const gyR = walkHeight(er.x, er.z);
        this.vfx.earthRockBurst(er.x, gyR, er.z, er.radius);
        er.onCameraKick?.(0.28);
        er.onScreenFlash?.('earth', 0.42);
        if (hits > 0) er.onHitStop?.(0.05);
        this.audio.elementImpact('earth');
        this.audio.elementAttack('earth', 'light', 'impact');
      }
    }
  }

  private detonateOrb(playerPos: THREE.Vector3): void {
    const o = this.orb;
    o.active = false;
    const r = o.radius;
    this.hits.length = 0;
    this.enemies.queryRadius(o.x, o.z, r, this.hits, { fromX: playerPos.x, fromZ: playerPos.z });
    let hits = 0;
    for (let i = 0; i < this.hits.length; i++) {
      const e = this.hits[i]!;
      const outcome = this.enemies.hitElement(e, o.damage, o.element, 'heavy');
      if (outcome.hit) {
        hits++;
        this.enemies.knockback(e, e.pos.x - o.x, e.pos.z - o.z, o.element === 'earth' ? 10 : 12);
        this.comboBurst(outcome, e.pos.x, walkHeight(e.pos.x, e.pos.z) + 1, e.pos.z);
      }
    }
    this.hits.length = 0;
    this.castHits = hits;
    if (o.element === 'water') {
      this.vfx.waterSplash(o.x, o.z, r);
      if (hits > 0) o.onHeal?.(ELEMENTS.water.heavy.heal ?? 10);
      o.onCameraKick?.(0.4);
      o.onScreenFlash?.('water', 0.52);
      if (hits > 0) o.onHitStop?.(0.06);
      this.audio.elementAttack('water', 'heavy', 'impact', { charge: o.charge });
    } else if (o.element === 'earth') {
      this.vfx.earthBoulderBurst(o.x, o.z, r);
      o.onCameraKick?.(0.46);
      o.onScreenFlash?.('earth', 0.6);
      if (hits > 0) o.onHitStop?.(0.08);
      this.audio.elementAttack('earth', 'heavy', 'impact', { charge: o.charge });
    } else {
      const gy = walkHeight(o.x, o.z);
      this.vfx.windDome(o.x, Math.max(o.y, gy + 0.6), o.z, r);
      o.onCameraKick?.(0.42);
      o.onScreenFlash?.('wind', 0.6);
      if (hits > 0) o.onHitStop?.(0.07);
      this.audio.elementAttack('wind', 'heavy', 'impact', { charge: o.charge });
    }
    this.audio.elementImpact(o.element);
  }

  private handWorld(camera: THREE.PerspectiveCamera, out: THREE.Vector3): THREE.Vector3 {
    if (this.hasAnchor) return out.copy(this.anchorHand);
    return out.set(-0.28, -0.24, -0.45).applyQuaternion(camera.quaternion).add(camera.position);
  }

  /** Aim direction for a cast: camera forward in first person, hand-to-crosshair in third. */
  private castDir(ctx: PowerCastContext, out: THREE.Vector3): THREE.Vector3 {
    if (ctx.aimDir) return out.copy(ctx.aimDir);
    if (this.hasAnchor) return out.copy(this.anchorAim);
    return ctx.camera.getWorldDirection(out);
  }

  /** Ray/emitter origin for a cast: the orbit camera in first person, the avatar chest in third. */
  private castRayOrigin(ctx: PowerCastContext, out: THREE.Vector3): THREE.Vector3 {
    if (ctx.castOrigin) return out.copy(ctx.castOrigin);
    if (this.hasAnchor) return out.copy(this.anchorOrigin);
    return out.copy(ctx.camera.position);
  }

  private syncCtxAnchors(ctx: PowerCastContext): void {
    if (!ctx.handPos) return;
    this.hasAnchor = true;
    this.anchorHand.copy(ctx.handPos);
    if (ctx.castOrigin) this.anchorOrigin.copy(ctx.castOrigin);
    else this.anchorOrigin.copy(ctx.handPos);
    if (ctx.aimDir) this.anchorAim.copy(ctx.aimDir);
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
    this.castDir(ctx, out);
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
    this.handRoot.visible = this.handVisible && !this.thirdPerson && id !== null;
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
    const smearOn = this.vfxTier >= 1 && this.handVisible && !this.thirdPerson && this.smearT > 0.01;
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
