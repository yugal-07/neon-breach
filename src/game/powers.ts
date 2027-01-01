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
import { ElementKits, EMPTY_POST, type KitCastFrame, type KitPost } from './elementKits';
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

interface Beat {
  active: boolean;
  t: number;
  element: ElementId;
  slot: PowerSlot;
  mode: 'cone' | 'radius';
  x: number;
  z: number;
  yaw: number;
  radius: number;
  arcDeg: number;
  damage: number;
  knockback: number;
  hitStop: number;
  kick: number;
  flash: number;
  heavy: boolean;
  charge: number;
  impact: boolean;
  onKick?: (amount: number) => void;
  onFlash?: (element: ElementId, strength: number) => void;
  onHitStop?: (seconds: number) => void;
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
  readonly kits: ElementKits;
  readonly kitPost: KitPost = { ...EMPTY_POST };
  private readonly beats: Beat[] = [];
  private readonly beatCursor = { i: 0 };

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
    this.kits = new ElementKits(scene, camera);
    for (let i = 0; i < 24; i++) {
      this.beats.push({
        active: false, t: 0, element: 'water', slot: 'light', mode: 'radius', x: 0, z: 0, yaw: 0,
        radius: 2, arcDeg: 60, damage: 0, knockback: 0, hitStop: 0, kick: 0, flash: 0, heavy: false,
        charge: 0, impact: true,
      });
    }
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
    for (const b of this.beats) b.active = false;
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
    this.kits?.setQuality(q);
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
    this.updateBeats(step, playerPos);
    this.updateHand(step);
    this.vfx.update(step, camera);
    this.kits.update(step, camera, this.kitPost);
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
    this.kits.dispose();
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

  // ------------------------------------------------------------------ elemental kits (lab winners)

  private kitFrame(ctx: PowerCastContext, charge: number, dir: THREE.Vector3, aim: THREE.Vector3, targets: THREE.Vector3[]): KitCastFrame {
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const gy = walkHeight(px, pz);
    const hand = this.handWorld(ctx.camera, this.tmpA);
    return {
      origin: new THREE.Vector3(px, gy, pz),
      dir: dir.clone(),
      aim: aim.clone(),
      targets,
      charge,
      hand: ctx.handPos ? ctx.handPos.clone() : new THREE.Vector3(hand.x, hand.y, hand.z),
    };
  }

  private aimDirOf(ctx: PowerCastContext): THREE.Vector3 {
    const dir = new THREE.Vector3();
    if (ctx.aimDir) dir.copy(ctx.aimDir);
    else ctx.camera.getWorldDirection(dir);
    dir.y = 0;
    if (dir.lengthSq() < 1e-4) dir.set(-Math.sin(ctx.yaw), 0, -Math.cos(ctx.yaw));
    dir.normalize();
    return dir;
  }

  private aimPoint(ctx: PowerCastContext, dir: THREE.Vector3, range: number): THREE.Vector3 {
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    let tx = px + dir.x * range;
    let tz = pz + dir.z * range;
    const camDir = ctx.camera.getWorldDirection(this.tmpB);
    const wall = raycastCity(ctx.camera.position, camDir, range);
    if (wall) {
      tx = wall.x;
      tz = wall.z;
    } else {
      const hit = this.enemies.raycast(ctx.camera.position, camDir, range);
      if (hit) {
        tx = hit.enemy.pos.x;
        tz = hit.enemy.pos.z;
      }
    }
    const lim = WORLD.HALF - 0.5;
    tx = clamp(tx, -lim, lim);
    tz = clamp(tz, -lim, lim);
    return new THREE.Vector3(tx, walkHeight(tx, tz), tz);
  }

  private targetPoints(ctx: PowerCastContext, dir: THREE.Vector3, aim: THREE.Vector3, range: number, maxN: number): THREE.Vector3[] {
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const found: { d: number; p: THREE.Vector3 }[] = [];
    for (const e of this.enemies.enemies) {
      if (e.state !== 'active') continue;
      const dx = e.pos.x - px;
      const dz = e.pos.z - pz;
      const along = dx * dir.x + dz * dir.z;
      if (along < 0 || along > range) continue;
      const lateral = Math.abs(dx * dir.z - dz * dir.x);
      if (lateral > 6) continue;
      found.push({ d: along + lateral * 0.5, p: new THREE.Vector3(e.pos.x, walkHeight(e.pos.x, e.pos.z), e.pos.z) });
    }
    found.sort((a, b) => a.d - b.d);
    const out: THREE.Vector3[] = [];
    for (let i = 0; i < found.length && out.length < maxN; i++) out.push(found[i]!.p);
    const side = new THREE.Vector3(-dir.z, 0, dir.x);
    while (out.length < maxN) {
      const k = out.length - (found.length > 0 ? found.length : 0);
      const base = aim.clone();
      if (k > 0) base.addScaledVector(side, (k % 2 === 1 ? -1 : 1) * 2.4);
      out.push(base);
    }
    return out;
  }

  private queueBeat(ctx: PowerCastContext, b: Partial<Beat> & { t: number; element: ElementId; slot: PowerSlot; mode: 'cone' | 'radius'; x: number; z: number; radius: number; damage: number }): void {
    let slot: Beat | undefined;
    for (const c of this.beats) if (!c.active) { slot = c; break; }
    if (!slot) {
      slot = this.beats[this.beatCursor.i % this.beats.length]!;
      this.beatCursor.i++;
    }
    slot.active = true;
    slot.t = b.t;
    slot.element = b.element;
    slot.slot = b.slot;
    slot.mode = b.mode;
    slot.x = b.x;
    slot.z = b.z;
    slot.yaw = b.yaw ?? ctx.yaw;
    slot.radius = b.radius;
    slot.arcDeg = b.arcDeg ?? 60;
    slot.damage = b.damage;
    slot.knockback = b.knockback ?? 0;
    slot.hitStop = b.hitStop ?? 0;
    slot.kick = b.kick ?? 0;
    slot.flash = b.flash ?? 0;
    slot.heavy = b.heavy ?? false;
    slot.charge = b.charge ?? 0;
    slot.impact = b.impact ?? false;
    slot.onKick = ctx.onCameraKick;
    slot.onFlash = ctx.onScreenFlash;
    slot.onHitStop = ctx.onHitStop;
  }

  private updateBeats(dt: number, playerPos: THREE.Vector3): void {
    if (dt > 0) for (const b of this.beats) if (b.active) b.t -= dt;
    for (const b of this.beats) {
      if (!b.active || b.t > 0) continue;
      b.active = false;
      this.fireBeat(b, playerPos);
    }
  }

  private fireBeat(b: Beat, playerPos: THREE.Vector3): void {
    this.hits.length = 0;
    if (b.mode === 'cone') this.enemies.queryCone(b.x, b.z, b.yaw, b.radius, b.arcDeg, this.hits);
    else this.enemies.queryRadius(b.x, b.z, b.radius, this.hits, { fromX: playerPos.x, fromZ: playerPos.z });
    let hits = 0;
    for (let i = 0; i < this.hits.length; i++) {
      const e = this.hits[i]!;
      const outcome = this.enemies.hitElement(e, b.damage, b.element, b.slot);
      if (outcome.hit) {
        hits++;
        if (b.knockback > 0) this.enemies.knockback(e, e.pos.x - b.x, e.pos.z - b.z, b.knockback);
        const gyE = walkHeight(e.pos.x, e.pos.z);
        this.tmpC.set(e.pos.x, gyE + e.hitBaseY + e.bodyY, e.pos.z);
        if (b.impact) this.vfx.impact(b.element, this.tmpC, { heavy: b.heavy, radius: 1.0 });
        this.comboBurst(outcome, e.pos.x, gyE + 1, e.pos.z);
      }
    }
    this.hits.length = 0;
    if (hits > 0) {
      this.castHits = hits;
      this.audio.elementImpact(b.element);
    }
    if (b.flash > 0) b.onFlash?.(b.element, b.flash);
    if (b.kick > 0) b.onKick?.(b.kick);
    if (hits > 0 && b.hitStop > 0) b.onHitStop?.(b.hitStop);
    this.audio.elementAttack(b.element, b.slot, 'impact', { charge: b.charge });
  }

  // ------------------------------------------------------------------ water attacks (Frozen Moment)

  /** Water 1 — Frost Fang: crescent ice slash that freezes then shatters. */
  private waterCrescent(ctx: PowerCastContext): void {
    const spec = ELEMENTS.water.light;
    const dir = this.aimDirOf(ctx);
    const range = spec.range ?? 7.5;
    const aim = this.aimPoint(ctx, dir, range);
    this.kits.cast('water', 'light', this.kitFrame(ctx, 0, dir, aim, [aim]));
    this.audio.elementAttack('water', 'light', 'travel');
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const dmg = spec.damage * ctx.damageMul;
    this.queueBeat(ctx, { t: 0.24, element: 'water', slot: 'light', mode: 'cone', x: px, z: pz, radius: range, arcDeg: spec.arcDeg ?? 80, damage: dmg * 0.55, knockback: 2, impact: true });
    this.queueBeat(ctx, { t: 0.56, element: 'water', slot: 'light', mode: 'cone', x: px, z: pz, radius: range, arcDeg: spec.arcDeg ?? 80, damage: dmg * 0.45, knockback: 4, heavy: true, flash: 0.14, kick: 0.08, hitStop: 0.03 });
    this.castHits = 0;
  }

  /** Water 2 — Glacier Lotus: held swirl freezes into a crystal lotus and shatters. */
  private waterSwirlOrb(ctx: PowerCastContext): void {
    const spec = ELEMENTS.water.heavy;
    const hold = clamp(ctx.holdT ?? 0.35, 0.35, 1.35);
    const charge = clamp((hold - 0.35) / 1.0, 0, 1);
    const dir = this.aimDirOf(ctx);
    const range = spec.range ?? 16;
    const aim = this.aimPoint(ctx, dir, Math.min(range, 14));
    this.kits.cast('water', 'heavy', this.kitFrame(ctx, charge, dir, aim, [aim]));
    this.audio.elementAttack('water', 'heavy', 'travel', { charge });
    const radius = (spec.radius ?? 2.5) + charge * 0.6;
    const dmg = spec.damage * ctx.damageMul * (0.85 + 0.35 * charge);
    this.queueBeat(ctx, { t: 0.28, element: 'water', slot: 'heavy', mode: 'radius', x: aim.x, z: aim.z, radius: radius * 0.7, damage: dmg * 0.35, knockback: 2, charge, heavy: true, impact: true });
    this.queueBeat(ctx, { t: 1.06, element: 'water', slot: 'heavy', mode: 'radius', x: aim.x, z: aim.z, radius, damage: dmg * 0.65, knockback: 5, charge, heavy: true, impact: true, flash: 0.42, kick: 0.32, hitStop: 0.06 });
    this.castHits = 0;
  }

  /** Water 3 — Stillwater Requiem: stillwater clock freezes the field and shatters. */
  private waterTidalWave(ctx: PowerCastContext): void {
    const spec = ELEMENTS.water.move;
    const dir = this.aimDirOf(ctx);
    const range = spec.range ?? 16;
    const aim = this.aimPoint(ctx, dir, Math.min(range, 14));
    this.kits.cast('water', 'move', this.kitFrame(ctx, 0, dir, aim, [aim]));
    this.audio.elementAttack('water', 'move', 'travel');
    const radius = Math.max(spec.radius ?? 3, 3.4);
    this.queueBeat(ctx, { t: 1.95, element: 'water', slot: 'move', mode: 'radius', x: aim.x, z: aim.z, radius, damage: spec.damage * ctx.damageMul, knockback: 7, heavy: true, impact: true, flash: 0.5, kick: 0.4, hitStop: 0.07 });
    this.castHits = 0;
  }

  // ------------------------------------------------------------------ wind attacks (Vacuum Ink)

  /** Wind 1 — Air Bite: a vacuum pinch snaps closed in a 4.2m burst around the caster. */
  private windCyclone(ctx: PowerCastContext): void {
    const spec = ELEMENTS.wind.light;
    const dir = this.aimDirOf(ctx);
    const range = spec.range ?? 4.2;
    const aim = this.aimPoint(ctx, dir, range);
    const targets = this.targetPoints(ctx, dir, aim, range, 1);
    this.kits.cast('wind', 'light', this.kitFrame(ctx, 0, dir, aim, targets));
    this.audio.elementAttack('wind', 'light', 'travel');
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    this.queueBeat(ctx, { t: 0.26, element: 'wind', slot: 'light', mode: 'radius', x: px, z: pz, radius: range, damage: spec.damage * ctx.damageMul, knockback: spec.knockback ?? 8, heavy: true, impact: true, flash: 0.2, kick: 0.14, hitStop: 0.04 });
    this.castHits = 0;
  }

  /** Wind 2 — Collapse Well: held vacuum well collapses and snaps. */
  private windVortexOrb(ctx: PowerCastContext): void {
    const spec = ELEMENTS.wind.heavy;
    const hold = clamp(ctx.holdT ?? 0.35, 0.35, 1.35);
    const charge = clamp((hold - 0.35) / 1.0, 0, 1);
    const dir = this.aimDirOf(ctx);
    const range = spec.range ?? 16;
    const aim = this.aimPoint(ctx, dir, Math.min(range, 14));
    const targets = this.targetPoints(ctx, dir, aim, range, 1);
    this.kits.cast('wind', 'heavy', this.kitFrame(ctx, charge, dir, aim, targets));
    this.audio.elementAttack('wind', 'heavy', 'travel', { charge });
    const radius = (spec.radius ?? 2.6) + charge * 0.6;
    this.queueBeat(ctx, { t: 1.2, element: 'wind', slot: 'heavy', mode: 'radius', x: aim.x, z: aim.z, radius, damage: spec.damage * ctx.damageMul * (0.85 + 0.35 * charge), knockback: 10, heavy: true, charge, impact: true, flash: 0.36, kick: 0.28, hitStop: 0.06 });
    this.castHits = 0;
  }

  /** Wind 3 — Vacuum Collapse: 19m vacuum column tears downrange and bursts. */
  private windGaleCannon(ctx: PowerCastContext): void {
    const spec = ELEMENTS.wind.move;
    const dir = this.aimDirOf(ctx);
    const range = spec.range ?? 22;
    const aim = this.aimPoint(ctx, dir, Math.min(range, 15));
    const targets = this.targetPoints(ctx, dir, aim, range, 1);
    this.kits.cast('wind', 'move', this.kitFrame(ctx, 0, dir, aim, targets));
    this.audio.elementAttack('wind', 'move', 'travel');
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const cx = px + dir.x * 12;
    const cz = pz + dir.z * 12;
    this.queueBeat(ctx, { t: 1.24, element: 'wind', slot: 'move', mode: 'radius', x: cx, z: cz, radius: 3.6, damage: spec.damage * ctx.damageMul, knockback: 11, heavy: true, impact: true, flash: 0.34, kick: 0.3, hitStop: 0.05 });
    this.castHits = 0;
  }

  // ------------------------------------------------------------------ fire attacks (Phoenix Dive)

  /** Fire 1 — Talon Cinder: three fire talon rakes arc out across the front. */
  private fireFlameWhip(ctx: PowerCastContext): void {
    const spec = ELEMENTS.fire.light;
    const dir = this.aimDirOf(ctx);
    const range = spec.range ?? 7;
    const aim = this.aimPoint(ctx, dir, Math.min(range, 6));
    const targets = this.targetPoints(ctx, dir, aim, range, 3);
    this.kits.cast('fire', 'light', this.kitFrame(ctx, 0, dir, aim, targets));
    this.audio.elementAttack('fire', 'light', 'travel');
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    this.queueBeat(ctx, { t: 0.4, element: 'fire', slot: 'light', mode: 'cone', x: px, z: pz, radius: range, arcDeg: spec.arcDeg ?? 65, damage: spec.damage * ctx.damageMul, knockback: 3, impact: true, flash: 0.12, kick: 0.06 });
    this.castHits = 0;
  }

  /** Fire 2 — Sunrise Barrage: hovering sun fires 2-4 feather volleys then bursts. */
  private fireHoveringSun(ctx: PowerCastContext): void {
    const spec = ELEMENTS.fire.heavy;
    const hold = clamp(ctx.holdT ?? 0.35, 0.35, 1.35);
    const charge = clamp((hold - 0.35) / 1.0, 0, 1);
    const dir = this.aimDirOf(ctx);
    const range = spec.range ?? 16;
    const aim = this.aimPoint(ctx, dir, Math.min(range, 13));
    const targets = this.targetPoints(ctx, dir, aim, range, 3);
    this.kits.cast('fire', 'heavy', this.kitFrame(ctx, charge, dir, aim, targets));
    this.audio.elementAttack('fire', 'heavy', 'travel', { charge });
    const volleys = 2 + Math.round(charge * 2);
    const total = spec.damage * ctx.damageMul * (0.85 + 0.35 * charge);
    const radius = (spec.radius ?? 4.2) * 0.62;
    for (let i = 0; i < volleys; i++) {
      const tgt = targets[Math.min(i, targets.length - 1)] ?? aim;
      this.queueBeat(ctx, {
        t: 0.55 + i * 0.4, element: 'fire', slot: 'heavy', mode: 'radius', x: tgt.x, z: tgt.z,
        radius, damage: total / volleys, knockback: i === volleys - 1 ? 6 : 2, heavy: i === volleys - 1,
        charge, impact: true, flash: i === volleys - 1 ? 0.32 : 0.1, kick: i === volleys - 1 ? 0.2 : 0.03,
        hitStop: i === volleys - 1 ? 0.04 : 0,
      });
    }
    this.castHits = 0;
  }

  /** Fire 3 — Phoenix Dive / Rebirth Nova: slow-mo dive into a posterised impact and rebirth. */
  private fireRing(ctx: PowerCastContext): void {
    const spec = ELEMENTS.fire.move;
    const dir = this.aimDirOf(ctx);
    const range = spec.range ?? 18;
    const aim = this.aimPoint(ctx, dir, Math.min(range, 12));
    const targets = this.targetPoints(ctx, dir, aim, range, 3);
    this.kits.cast('fire', 'move', this.kitFrame(ctx, 0, dir, aim, targets));
    this.audio.elementAttack('fire', 'move', 'travel');
    this.queueBeat(ctx, { t: 1.9, element: 'fire', slot: 'move', mode: 'radius', x: aim.x, z: aim.z, radius: spec.radius ?? 4.2, damage: spec.damage * ctx.damageMul, knockback: 8, heavy: true, impact: true, flash: 0.6, kick: 0.5, hitStop: 0.09 });
    this.castHits = 0;
  }

  // ------------------------------------------------------------------ earth attacks (Crustbreaker)

  /** Earth 1 — Crustbreaker light: stomp fists march out around the caster. */
  private earthRockRing(ctx: PowerCastContext): void {
    const spec = ELEMENTS.earth.light;
    const dir = this.aimDirOf(ctx);
    const range = spec.range ?? 3.6;
    const aim = this.aimPoint(ctx, dir, range);
    this.kits.cast('earth', 'light', this.kitFrame(ctx, 0, dir, aim, [aim]));
    this.audio.elementAttack('earth', 'light', 'travel');
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const dmg = spec.damage * ctx.damageMul;
    this.queueBeat(ctx, { t: 0.16, element: 'earth', slot: 'light', mode: 'radius', x: px, z: pz, radius: range, damage: dmg * 0.5, knockback: 3, impact: true });
    this.queueBeat(ctx, { t: 0.4, element: 'earth', slot: 'light', mode: 'radius', x: px, z: pz, radius: range, damage: dmg * 0.5, knockback: spec.knockback ?? 7, heavy: true, impact: true, flash: 0.18, kick: 0.1, hitStop: 0.03 });
    this.castHits = 0;
  }

  /** Earth 2 — Crustbreaker heavy: four colossal fists piston out along the aim line. */
  private earthBoulderLaunch(ctx: PowerCastContext): void {
    const spec = ELEMENTS.earth.heavy;
    const hold = clamp(ctx.holdT ?? 0.35, 0.35, 1.35);
    const charge = clamp((hold - 0.35) / 1.0, 0, 1);
    const dir = this.aimDirOf(ctx);
    const range = spec.range ?? 20;
    const aim = this.aimPoint(ctx, dir, Math.min(range, 16));
    this.kits.cast('earth', 'heavy', this.kitFrame(ctx, charge, dir, aim, [aim]));
    this.audio.elementAttack('earth', 'heavy', 'travel', { charge });
    const px = ctx.playerPos.x;
    const pz = ctx.playerPos.z;
    const stops = [4.2, 8.6, 13.0, 17.6];
    const total = spec.damage * ctx.damageMul * (0.85 + 0.35 * charge);
    for (let i = 0; i < stops.length; i++) {
      const d = stops[i]!;
      const bx = px + dir.x * d;
      const bz = pz + dir.z * d;
      this.queueBeat(ctx, {
        t: 0.86 + i * 0.12, element: 'earth', slot: 'heavy', mode: 'radius', x: bx, z: bz,
        radius: 2.4, damage: total / stops.length, knockback: 6, heavy: i === stops.length - 1,
        charge, impact: true, flash: i === stops.length - 1 ? 0.34 : 0.08,
        kick: i === stops.length - 1 ? 0.3 : 0.04, hitStop: i === stops.length - 1 ? 0.06 : 0,
      });
    }
    this.castHits = 0;
  }

  /** Earth 3 — Titan's Crown: eight fingers and a central fist erupt around the aim point. */
  private earthSpike(ctx: PowerCastContext): void {
    const spec = ELEMENTS.earth.move;
    const dir = this.aimDirOf(ctx);
    const range = spec.range ?? 18;
    const aim = this.aimPoint(ctx, dir, Math.min(range, 10));
    this.kits.cast('earth', 'move', this.kitFrame(ctx, 0, dir, aim, [aim]));
    this.audio.elementAttack('earth', 'move', 'travel');
    const cx = ctx.playerPos.x + dir.x * 3.4;
    const cz = ctx.playerPos.z + dir.z * 3.4;
    this.queueBeat(ctx, { t: 1.16, element: 'earth', slot: 'move', mode: 'radius', x: cx, z: cz, radius: Math.max(spec.radius ?? 2.6, 6.0), damage: spec.damage * ctx.damageMul, knockback: 9, heavy: true, impact: true, flash: 0.42, kick: 0.4, hitStop: 0.07 });
    this.placePatch(aim.x, aim.z, aim.y, 2.4, 2.5);
    this.castHits = 0;
  }

  // ------------------------------------------------------------------ delayed attack updates

  private updateAttacks(dt: number, camera: THREE.PerspectiveCamera, playerPos: THREE.Vector3): void {
    // hold-to-charge flourish (water orb swirl in front of the caster)
    if (this.holdActive && this.holdT >= 0.12 && this.state.active === 'water') {
      this.holdEmit -= dt;
      if (this.holdEmit <= 0) {
        this.holdEmit = 0.08;
        const charge = clamp(this.holdT / 1.15, 0, 1);
        const gy = walkHeight(playerPos.x, playerPos.z);
        const dir = camera.getWorldDirection(new THREE.Vector3());
        dir.y = 0;
        if (dir.lengthSq() < 1e-4) dir.set(0, 0, -1);
        dir.normalize();
        this.kits.charge('water', {
          origin: new THREE.Vector3(playerPos.x, gy, playerPos.z),
          dir, aim: new THREE.Vector3(playerPos.x, gy, playerPos.z), targets: [], charge,
          hand: new THREE.Vector3(playerPos.x, gy + 1.3, playerPos.z),
        });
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
