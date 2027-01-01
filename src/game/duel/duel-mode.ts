import * as THREE from 'three';
import { DASH, DUEL, ELEMENTS, type ElementId as AttackElement } from '../constants';
import { clamp, damp, makeRng } from '../utils';
import { walkHeight } from '../terrain';
import { raycastCity, resolveCircle, segmentBlocked } from '../city';
import type { Effects } from '../effects';
import type { AudioEngine } from '../audio';
import { FollowCamera, type LockTarget } from './follow-camera';
import { Rig, type RigPose } from './rig';
import {
  addPosture,
  angleDiff,
  applyBladeHit,
  applyDamage,
  createFighter,
  endGuard,
  moveSpeedMultiplier,
  resetFighter,
  resolveIncoming,
  startAttack,
  startAttackCast,
  startDodge,
  startGuard,
  stepFighter,
  takeAttackHit,
  yawToTarget,
  type ActionKind,
  type Fighter,
} from './fighter';
import {
  applyCast,
  createField,
  duelAttack,
  stepField,
  type DuelAttackDef,
  type DuelAttackSlot,
  type StatusState,
} from './powers';
import {
  DuelAttackRuntime,
  type AttackCast,
  type AttackCue,
  type AttackTarget,
} from './attack-runtime';
import {
  AttackGate,
  decide,
  emptyCooldowns,
  formatScores,
  reactionDelay,
  aimError,
  type BrainContext,
  type BrainDecision,
  type BrainOption,
  type ObservablePlayerAction,
} from './brain';
import {
  availableMoves,
  phaseForHp,
  phaseSpeedMul,
  growthDamageMul,
  growthPauseMul,
  getMaster,
  type MasterDef,
  type MasterMoveDef,
} from './masters';
import type { DuelCommand } from './commands';

/** Open test arena: a 21 m circle in a clear part of the city (checked with city.isFree). */
export const DUEL_ARENA = { x: 36, z: 3, radius: 10.5 } as const;

export interface DuelHost {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  effects: Effects;
  audio: AudioEngine;
  /** Optional shared glow texture for the pooled attack VFX (a local one is made when omitted). */
  glowTex?: THREE.Texture;
  brainDebug: boolean;
  notice(text: string, amber: boolean, duration: number): void;
  banner(kicker: string, title: string, sub: string, mode?: string): void;
  onPlayerHurt(amount: number): void;
  shake(amount: number): void;
}

interface AttackRuntime {
  move: MasterMoveDef;
  slot: 'melee' | 'cast';
  released: boolean;
  hitIdx: number;
  struck: boolean;
  targetX: number;
  targetZ: number;
  dashX: number;
  dashZ: number;
}

interface MasterUnit {
  def: MasterDef;
  fighter: Fighter;
  rig: Rig;
  phase: number;
  speedMul: number;
  damageMul: number;
  pauseMul: number;
  attack: AttackRuntime | null;
  moveCds: Record<string, number>;
  optionCds: Record<BrainOption, number>;
  decision: BrainDecision;
  nextDecisionT: number;
  guardT: number;
  flankT: number;
  flankDir: number;
  retreatT: number;
  wasHurt: boolean;
}

interface DummyUnit {
  fighter: Fighter;
  rig: Rig;
  respawnT: number;
}

interface Projectile {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  radius: number;
  damage: number;
  life: number;
  mesh: THREE.Mesh;
}

interface DuelEls {
  hud: HTMLElement | null;
  hp: HTMLElement | null;
  hpFill: HTMLElement | null;
  energyFill: HTMLElement | null;
  energyVal: HTMLElement | null;
  postureFill: HTMLElement | null;
  guardState: HTMLElement | null;
  foe: HTMLElement | null;
  foeName: HTMLElement | null;
  foeHp: HTMLElement | null;
  foeHpFill: HTMLElement | null;
  foePostureFill: HTMLElement | null;
  foePhase: HTMLElement | null;
  foeTag: HTMLElement | null;
  lock: HTMLElement | null;
  brain: HTMLElement | null;
  hint: HTMLElement | null;
}

function $(id: string): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.getElementById(id);
}

const ARENA_COLORS = {
  water: new THREE.Color(0x35b6d6),
  heavy: new THREE.Color(0xff3b2a),
  blade: new THREE.Color(0x9fd9e8),
  parry: new THREE.Color(0xffe8a8),
  posture: new THREE.Color(0xc8963e),
} as const;

/** Attack element colours for hit feedback (matches the campaign element tints). */
const ELEMENT_COLORS: Record<AttackElement, THREE.Color> = {
  water: new THREE.Color(ELEMENTS.water.color),
  wind: new THREE.Color(ELEMENTS.wind.color),
  fire: new THREE.Color(ELEMENTS.fire.color),
  earth: new THREE.Color(ELEMENTS.earth.color),
};

/** Element keys for the arena's light / heavy / move attack sets (5-8, like the campaign). */
const ELEMENT_KEYS: Record<string, AttackElement> = {
  Digit5: 'water',
  Digit6: 'wind',
  Digit7: 'fire',
  Digit8: 'earth',
};

const ARENA_ELEMENT_ORDER: readonly AttackElement[] = ['water', 'wind', 'fire', 'earth'];

/** Hold-C threshold before the cast becomes the heavy attack (campaign ENERGY.HOLD_HEAVY). */
const HOLD_HEAVY = 0.35;

function observablePlayerAction(p: Fighter, moving: boolean): ObservablePlayerAction {
  if (p.dead) return 'dead';
  if (p.kneelT > 0) return 'kneeling';
  if (p.action === 'stagger') return 'staggered';
  if (p.action === 'attack') return 'attacking';
  if (p.action === 'cast') return 'casting';
  if (p.guarding) return 'guarding';
  return moving ? 'moving' : 'idle';
}

/**
 * Arena duel: third-person player (blade, guard, parry, dodge) against a master
 * (brain + five attack types) and a still 4 m training dummy. Milestones 1-3 of plan.md.
 */
export class DuelMode {
  readonly followCam: FollowCamera;
  readonly player: Fighter;
  private readonly host: DuelHost;
  private readonly playerRig: Rig;
  private readonly dummy: DummyUnit;
  private readonly units: MasterUnit[] = [];
  private readonly gate = new AttackGate();
  private readonly rng = makeRng(0x5eed1);
  private readonly els: DuelEls;
  private readonly tmpV = new THREE.Vector3();
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly areaMarker = new THREE.Group();
  private readonly areaMat: THREE.MeshBasicMaterial;
  private readonly areaFillMat: THREE.MeshBasicMaterial;
  private readonly projectiles: Projectile[] = [];
  private readonly projectileMat: THREE.MeshBasicMaterial;
  private readonly color: THREE.Color;

  private readonly attacks: DuelAttackRuntime;
  private readonly field = createField();
  private readonly playerCds: Record<string, number> = {};
  private element: AttackElement = 'wind';
  private pendingCast: { element: AttackElement; slot: DuelAttackSlot } | null = null;
  private holdingC = false;
  private holdC = 0;
  private slideT = 0;
  private slideX = 0;
  private slideZ = 0;
  private onKeyDown: ((e: KeyboardEvent) => void) | null = null;
  private onKeyUp: ((e: KeyboardEvent) => void) | null = null;

  private pvx = 0;
  private pvz = 0;
  private playerSpeed = 0;
  private lockId: string | null = null;
  private deathT = 0;
  private deathShown = false;
  private victoryT = 0;
  private victoryShown = false;
  private attackQueued = false;
  private time = 0;
  private disposed = false;
  private lastBrainLine = '';

  constructor(host: DuelHost) {
    this.host = host;
    this.color = new THREE.Color(0x9fd9e8);
    this.els = {
      hud: $('duel-hud'),
      hp: $('duel-php'),
      hpFill: $('duel-php-fill'),
      energyFill: $('duel-energy-fill'),
      energyVal: $('duel-energy-val'),
      postureFill: $('duel-posture-fill'),
      guardState: $('duel-guard-state'),
      foe: $('duel-foe'),
      foeName: $('duel-foe-name'),
      foeHp: $('duel-foe-hp'),
      foeHpFill: $('duel-foe-hp-fill'),
      foePostureFill: $('duel-foe-posture-fill'),
      foePhase: $('duel-foe-phase'),
      foeTag: $('duel-foe-tag'),
      lock: $('duel-lock'),
      brain: $('duel-brain'),
      hint: $('duel-hint'),
    };

    // ---- player
    this.player = createFighter({ id: 'player', maxHp: DUEL.PLAYER.MAX_HP });
    this.playerRig = new Rig({
      kind: 'player',
      height: DUEL.PLAYER.HEIGHT,
      color: 0x2b3a4a,
      armor: 0x8a9aa8,
      accent: 0xc8402a,
      glow: 0x9fd9e8,
      weapon: 'blade',
    });
    this.playerRig.addTo(host.scene);

    // ---- 4 m still dummy (camera blocking test + posture/blade test target)
    this.dummy = {
      fighter: createFighter({
        id: 'dummy',
        maxHp: 500,
        maxPosture: 80,
        canKneel: true,
        radius: 0.9,
        height: 4,
        maxEnergy: 0,
      }),
      rig: new Rig({
        kind: 'dummy',
        height: 4,
        color: 0x4a463c,
        armor: 0x8c8676,
        accent: 0xc8963e,
        glow: 0xd8b56a,
        weapon: 'none',
      }),
      respawnT: 0,
    };
    this.dummy.rig.addTo(host.scene);

    // ---- arena marker for area attacks
    this.areaMat = new THREE.MeshBasicMaterial({
      color: 0xff3b2a,
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.areaFillMat = new THREE.MeshBasicMaterial({
      color: 0xff3b2a,
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.88, 1, 48), this.areaMat);
    ring.rotation.x = -Math.PI / 2;
    const fill = new THREE.Mesh(new THREE.CircleGeometry(0.88, 40), this.areaFillMat);
    fill.rotation.x = -Math.PI / 2;
    this.areaMarker.add(ring, fill);
    this.areaMarker.visible = false;
    host.scene.add(this.areaMarker);

    // ---- projectile pool (one element cast now: Tide Dart)
    this.projectileMat = new THREE.MeshBasicMaterial({ color: 0x35b6d6 });
    const orbGeo = new THREE.IcosahedronGeometry(0.3, 1);
    for (let i = 0; i < 8; i++) {
      const mesh = new THREE.Mesh(orbGeo, this.projectileMat);
      mesh.visible = false;
      host.scene.add(mesh);
      this.projectiles.push({
        active: false,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vz: 0,
        radius: 0.7,
        damage: 0,
        life: 0,
        mesh,
      });
    }

    // ---- duel attack runtime: same pooled LaserVfx signatures as the campaign
    this.attacks = new DuelAttackRuntime(
      host.scene,
      {
        targets: (ownerId) => this.attackTargets(ownerId),
        onHit: (cast, def, target, damage, pushX, pushZ) => this.onAttackHit(cast, def, target, damage, pushX, pushZ),
        onCue: (cue, cast, def, x, z) => this.onAttackCue(cue, cast, def, x, z),
      },
      host.glowTex,
    );
    this.bindCastKeys();

    // ---- Tide Keeper (Milestone 3 master)
    this.spawnMaster('tide-keeper', 0, 0, 0);

    this.followCam = new FollowCamera({ distance: 5, up: 2.4, shoulder: 0.9, fov: 58 });
    // Warm the DOM refs (also hides the FPS HUD through the body class).
    if (this.els.hud) {
      this.els.hud.classList.remove('hidden');
      this.els.hud.setAttribute('aria-hidden', 'false');
    }
    if (this.els.brain) this.els.brain.classList.toggle('hidden', !host.brainDebug);
    this.updateHint();
    this.resetFight();
  }

  private updateHint(): void {
    if (!this.els.hint) return;
    this.els.hint.textContent =
      `WASD MOVE · MOUSE LOOK · LMB ATTACK · RMB GUARD · SHIFT DODGE · SPACE JUMP · TAB LOCK · 5-8 ELEMENT (${this.element.toUpperCase()}) · C CAST (HOLD HEAVY) · V MOVE · ESC PAUSE`;
  }

  // ------------------------------------------------------------------ elemental attack input

  /** 5-8 pick the element, C taps light / holds heavy, V casts the move (same as the campaign). */
  private bindCastKeys(): void {
    if (typeof window === 'undefined') return;
    this.onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const picked = ELEMENT_KEYS[e.code];
      if (picked) {
        this.selectElement(picked);
        return;
      }
      if (e.code === 'KeyX') {
        const idx = ARENA_ELEMENT_ORDER.indexOf(this.element);
        this.selectElement(ARENA_ELEMENT_ORDER[(idx + 1) % ARENA_ELEMENT_ORDER.length]!);
        return;
      }
      if (e.code === 'KeyC') {
        this.holdingC = true;
        this.holdC = 0;
        return;
      }
      if (e.code === 'KeyV') {
        this.pendingCast = { element: this.element, slot: 'move' };
      }
    };
    this.onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'KeyC' && this.holdingC) {
        this.holdingC = false;
        this.pendingCast = { element: this.element, slot: this.holdC >= HOLD_HEAVY ? 'heavy' : 'light' };
      }
    };
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
  }

  private selectElement(element: AttackElement): void {
    if (this.element === element) return;
    this.element = element;
    const name = duelAttack(element, 'light')?.name ?? element.toUpperCase();
    this.host.notice(`${element.toUpperCase()} — ${name}`, false, 1.0);
    this.updateHint();
  }

  private spawnMaster(defId: string, offsetX: number, offsetZ: number, yaw: number): MasterUnit {
    const def = getMaster(defId);
    const f = createFighter({
      id: def.id,
      maxHp: def.hp,
      maxPosture: def.posture,
      maxEnergy: 0,
      canKneel: true,
      big: true,
      radius: def.radius,
      height: def.height,
    });
    const rig = new Rig({
      kind: 'master',
      height: def.height,
      color: def.color,
      armor: def.armor,
      accent: def.accent,
      glow: def.glow,
      weapon: 'staff',
      crown: def.id === 'ink-sovereign' ? 'sovereign' : 'horned',
      element: def.element,
    });
    rig.addTo(this.host.scene);
    const unit: MasterUnit = {
      def,
      fighter: f,
      rig,
      phase: 1,
      speedMul: 1,
      damageMul: 1,
      pauseMul: 1,
      attack: null,
      moveCds: {},
      optionCds: emptyCooldowns(),
      decision: { option: 'flank', scores: [] },
      nextDecisionT: 0.4,
      guardT: 0,
      flankT: 0,
      flankDir: 1,
      retreatT: 0,
      wasHurt: false,
    };
    void offsetX;
    void offsetZ;
    void yaw;
    this.units.push(unit);
    return unit;
  }

  /** Restart the arena fight in place (well under the 3 s retry rule). */
  resetFight(): void {
    const C = DUEL_ARENA;
    resetFighter(this.player, C.x, C.z + 4.2, 0);
    this.pvx = 0;
    this.pvz = 0;
    this.playerSpeed = 0;
    this.deathT = 0;
    this.deathShown = false;
    this.victoryT = 0;
    this.victoryShown = false;
    this.attackQueued = false;
    this.lockId = null;
    this.attacks.clear();
    this.pendingCast = null;
    this.holdingC = false;
    this.holdC = 0;
    this.slideT = 0;
    for (const k of Object.keys(this.playerCds)) this.playerCds[k] = 0;
    this.field.steam = 0;
    this.field.fire = 0;
    this.field.fireScale = 1;
    this.field.wall = 0;

    this.units.forEach((u, i) => {
      resetFighter(u.fighter, C.x + (i === 0 ? 0 : (i % 2 === 0 ? -3 : 3)), C.z - 4, Math.PI);
      u.phase = 1;
      u.speedMul = 1;
      u.damageMul = growthDamageMul(0);
      u.pauseMul = growthPauseMul(0);
      u.attack = null;
      u.moveCds = {};
      u.optionCds = emptyCooldowns();
      u.decision = { option: 'flank', scores: [] };
      u.nextDecisionT = 0.5;
      u.guardT = 0;
      u.flankT = 0;
      u.retreatT = 0;
      endGuard(u.fighter);
      u.rig.setTelegraph(0);
    });
    this.gate.reset();

    resetFighter(this.dummy.fighter, C.x - 4.5, C.z + 1.5, Math.PI * 0.5);
    this.dummy.respawnT = 0;

    for (const p of this.projectiles) {
      p.active = false;
      p.mesh.visible = false;
    }
    this.areaMarker.visible = false;
    this.followCam.snap(this.player.x, 0, this.player.z, 0, 0.24);
    this.followCam.update(0.016, this.camInput(), this.host.camera, (from, to) => this.wallFraction(from, to));
    this.updateHud();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (typeof window !== 'undefined') {
      if (this.onKeyDown) window.removeEventListener('keydown', this.onKeyDown);
      if (this.onKeyUp) window.removeEventListener('keyup', this.onKeyUp);
    }
    this.onKeyDown = null;
    this.onKeyUp = null;
    this.attacks.dispose();
    this.playerRig.dispose();
    this.dummy.rig.dispose();
    for (const u of this.units) u.rig.dispose();
    for (const p of this.projectiles) {
      this.host.scene.remove(p.mesh);
    }
    this.host.scene.remove(this.areaMarker);
    this.areaMat.dispose();
    this.areaFillMat.dispose();
    this.projectileMat.dispose();
    if (this.els.hud) {
      this.els.hud.classList.add('hidden');
      this.els.hud.setAttribute('aria-hidden', 'true');
    }
  }

  /** Position used by world culling and dread. */
  playerPos(): THREE.Vector3 {
    return this.tmpV.set(this.player.x, walkHeight(this.player.x, this.player.z) + this.player.y, this.player.z);
  }

  get playerDead(): boolean {
    return this.player.dead;
  }

  /** Name of the current lock target, or null. */
  get lockName(): string | null {
    const t = this.findLockTarget();
    if (!t) return null;
    return t.id === 'dummy' ? 'STONE DUMMY' : (this.units.find((u) => u.fighter.id === t.id)?.def.name ?? null);
  }

  // ------------------------------------------------------------------ update

  update(dt: number, cmd: DuelCommand): void {
    if (this.disposed) return;
    this.time += dt;

    // ---- death / victory timers (arena loops back in)
    if (this.player.dead) {
      if (!this.deathShown) {
        this.deathShown = true;
        this.deathT = 0;
        this.host.banner('YOU FELL', 'INK CLAIMS YOU', 'THE FIGHT RESTARTS', '');
        this.host.notice('DEFEATED — RETRYING', true, 1.2);
        this.host.audio.end(false);
      }
      this.deathT += dt;
      this.stepDuelTimers(dt);
      this.updateCamera(dt);
      this.updateRigs(dt);
      this.updateProjectiles(dt);
      this.updateHud();
      if (this.deathT >= 1.3) this.resetFight();
      return;
    }

    const allDead = this.units.every((u) => u.fighter.dead);
    if (allDead) {
      if (!this.victoryShown) {
        this.victoryShown = true;
        this.victoryT = 0;
        const def = this.units[0]?.def;
        this.host.banner('VICTORY', `${def?.name ?? 'MASTER'} FALLS`, def?.storyAfter ?? '', 'clear');
        this.host.notice('VICTORY', true, 2.2);
        this.host.audio.waveClear();
      }
      this.victoryT += dt;
    }

    // ---- player controls
    if (cmd.lockOn) this.cycleLock();
    if (!this.player.dead) this.followCam.look(cmd.lookYaw, cmd.lookPitch);
    this.stepDuelTimers(dt);
    this.updatePlayer(dt, cmd);
    this.updateCamera(dt);
    this.updateUnits(dt);
    this.updateDummy(dt);
    this.updateProjectiles(dt);
    this.updateRigs(dt);
    this.updateHud();

    // Arena test loop: after a win, reset after a short pause.
    if (allDead && this.victoryT >= 4) this.resetFight();
  }

  private camInput() {
    const lock = this.findLockTarget();
    return {
      playerX: this.player.x,
      playerY: walkHeight(this.player.x, this.player.z) + this.player.y,
      playerZ: this.player.z,
      playerHeight: this.player.height,
      lock,
      groundY: (x: number, z: number) => walkHeight(x, z),
    };
  }

  private updateCamera(dt: number): void {
    this.followCam.update(dt, this.camInput(), this.host.camera, (from, to) => this.wallFraction(from, to));
  }

  /** Returns hit fraction along the segment if a building/ground blocks the camera, else null. */
  private wallFraction(from: THREE.Vector3, to: THREE.Vector3): number | null {
    this.tmpA.subVectors(to, from);
    const len = this.tmpA.length();
    if (len < 0.01) return null;
    this.tmpA.divideScalar(len);
    const hit = raycastCity(from, this.tmpA, len);
    if (!hit) return null;
    return clamp(hit.t / len, 0, 1);
  }

  // ------------------------------------------------------------------ player

  private updatePlayer(dt: number, cmd: DuelCommand): void {
    const p = this.player;
    const cam = this.followCam;
    const sinY = Math.sin(cam.yaw);
    const cosY = Math.cos(cam.yaw);
    const fwd = clamp(cmd.moveZ, -1, 1);
    const strafe = clamp(cmd.moveX, -1, 1);
    let wx = -sinY * fwd + cosY * strafe;
    let wz = -cosY * fwd - sinY * strafe;
    const wl = Math.hypot(wx, wz);
    if (wl > 1) {
      wx /= wl;
      wz /= wl;
    }

    // Facing: lock target if any, else the camera direction.
    const lock = this.findLockTarget();
    const wantYaw = lock ? Math.atan2(-(lock.x - p.x), -(lock.z - p.z)) : cam.yaw;
    p.yaw += angleDiff(wantYaw, p.yaw) * Math.min(1, dt * 14);

    // Guard (hold).
    if (cmd.guard) startGuard(p);
    else if (p.guarding) endGuard(p);

    // Dodge: reuse DASH timing (i-frames + short step).
    if (cmd.dodge) {
      const dx = wl > 0.05 ? wx : -Math.sin(p.yaw);
      const dz = wl > 0.05 ? wz : -Math.cos(p.yaw);
      if (startDodge(p, dx, dz)) {
        this.host.audio.dash();
        this.host.effects.ring(
          this.tmpA.set(p.x, walkHeight(p.x, p.z) + 0.9, p.z),
          ARENA_COLORS.blade,
          { from: 0.3, to: 1.5, life: 0.24, strength: 0.9, vertical: true, face: this.tmpB.set(p.x - dx * 4, 1, p.z - dz * 4) },
        );
      }
    }

    // Jump.
    if (cmd.jump && p.onGround && p.action !== 'kneel' && p.action !== 'stagger') {
      p.vy = DUEL.PLAYER.JUMP_VELOCITY;
      p.onGround = false;
      this.host.audio.jump();
    }
    if (!p.onGround) {
      p.vy -= DUEL.PLAYER.GRAVITY * dt;
      p.y += p.vy * dt;
      if (p.y <= 0) {
        p.y = 0;
        p.vy = 0;
        p.onGround = true;
        this.host.audio.land();
      }
    }

    // Elemental attack input: cast the pending light / heavy / move from the element's set.
    if (this.pendingCast) {
      const req = this.pendingCast;
      this.pendingCast = null;
      this.tryPlayerCast(req.element, req.slot);
    }

    // Blade input: fire on press, or queue the next swing during a swing.
    if (cmd.attack) {
      if (!this.tryPlayerAttack()) this.attackQueued = true;
    }
    if (this.attackQueued && p.action !== 'attack' && this.tryPlayerAttack()) this.attackQueued = false;
    if (p.action !== 'attack') this.attackQueued = false;

    stepFighter(p, dt);
    if (takeAttackHit(p)) this.resolvePlayerBlade();

    // Movement velocity.
    if (this.slideT > 0) {
      // Water ice slide: keep the cast momentum, damping out over the slide window.
      this.slideT = Math.max(0, this.slideT - dt);
      this.pvx = this.slideX;
      this.pvz = this.slideZ;
    } else if (p.action === 'dodge') {
      this.pvx = p.dodgeDirX * DASH.SPEED;
      this.pvz = p.dodgeDirZ * DASH.SPEED;
    } else {
      const mul = moveSpeedMultiplier(p);
      const speed = DUEL.PLAYER.MOVE_SPEED * mul;
      const targetX = wx * speed;
      const targetZ = wz * speed;
      const accel = p.onGround ? 14 : 4;
      this.pvx = damp(this.pvx, targetX, accel, dt);
      this.pvz = damp(this.pvz, targetZ, accel, dt);
    }

    p.x += this.pvx * dt;
    p.z += this.pvz * dt;
    // Building / street obstacle collision (arena is clear, this keeps future districts safe).
    if (resolveCircle(this.tmpV.set(p.x, 0, p.z), p.radius)) {
      p.x = this.tmpV.x;
      p.z = this.tmpV.z;
    }
    this.clampArena(p);
    // Body separation: the master and dummy are heavy; the player cannot walk through them.
    for (const u of this.units) if (!u.fighter.dead) this.separatePlayer(p, u.fighter);
    if (!this.dummy.fighter.dead) this.separatePlayer(p, this.dummy.fighter);
    this.playerSpeed = Math.hypot(this.pvx, this.pvz);
  }

  private separatePlayer(p: Fighter, other: Fighter): void {
    const dx = p.x - other.x;
    const dz = p.z - other.z;
    const minD = p.radius + other.radius;
    const d2 = dx * dx + dz * dz;
    if (d2 >= minD * minD) return;
    const d = Math.sqrt(d2);
    const nx = d > 0.001 ? dx / d : -Math.sin(other.yaw);
    const nz = d > 0.001 ? dz / d : -Math.cos(other.yaw);
    const push = minD - d;
    p.x += nx * push;
    p.z += nz * push;
    // Keep the pushed player inside the arena.
    this.clampArena(p);
  }

  private tryPlayerAttack(): boolean {
    const p = this.player;
    if (p.action === 'attack') return false;
    if (!startAttack(p)) return false;
    this.host.audio.bladeSwing();
    return true;
  }

  private resolvePlayerBlade(): void {
    const p = this.player;
    const idx = p.attackIndex;
    const arc = (idx === 2 ? DUEL.BLADE.WIDE_ARC_DEG : DUEL.BLADE.ARC_DEG) * (Math.PI / 180);
    const gy = walkHeight(p.x, p.z);
    const hitY = gy + p.y + 1.15;
    const sideA = p.yaw - arc / 2;
    const sideB = p.yaw + arc / 2;
    const reach = DUEL.BLADE.RANGE;
    this.host.effects.tracer(
      this.tmpA.set(p.x - Math.sin(sideA) * reach * 0.7, hitY, p.z - Math.cos(sideA) * reach * 0.7),
      this.tmpB.set(p.x - Math.sin(sideB) * reach * 0.7, hitY, p.z - Math.cos(sideB) * reach * 0.7),
      ARENA_COLORS.blade,
      idx === 2 ? 0.09 : 0.06,
    );

    let anyHit = false;
    const targets: Array<{ fighter: Fighter; rig: Rig }> = [];
    for (const u of this.units) if (!u.fighter.dead) targets.push({ fighter: u.fighter, rig: u.rig });
    if (!this.dummy.fighter.dead) targets.push({ fighter: this.dummy.fighter, rig: this.dummy.rig });
    for (const t of targets) {
      const f = t.fighter;
      const dx = f.x - p.x;
      const dz = f.z - p.z;
      const dist = Math.hypot(dx, dz);
      if (dist > reach + f.radius * 0.55) continue;
      if (Math.abs(angleDiff(yawToTarget(p, f.x, f.z), p.yaw)) > arc / 2) continue;
      const res = applyBladeHit(p, f, idx);
      if (res.outcome !== 'hit') continue;
      anyHit = true;
      const hx = p.x + (dx / Math.max(dist, 0.001)) * Math.max(0.2, dist - f.radius * 0.6);
      const hz = p.z + (dz / Math.max(dist, 0.001)) * Math.max(0.2, dist - f.radius * 0.6);
      const point = this.tmpA.set(hx, hitY + 0.2, hz);
      this.host.effects.impact(point, res.postureBreak ? ARENA_COLORS.posture : ARENA_COLORS.blade, res.postureBreak);
      this.host.audio.bladeHit(res.postureBreak);
      this.host.shake(res.postureBreak ? 0.18 : 0.07);
      if (res.postureBreak) {
        this.host.audio.duelPosture();
        this.host.notice('POSTURE BROKEN', true, 1.2);
      }
      if (f.id === 'dummy' && f.dead) {
        this.dummy.respawnT = 2.5;
      }
      const unit = this.units.find((u) => u.fighter === f);
      if (unit) {
        unit.wasHurt = true;
        // Cancel current attack option cadence briefly so the master reacts to the hit.
        unit.nextDecisionT = Math.min(unit.nextDecisionT, 0.25);
        if (f.dead) this.onMasterDeath(unit);
      }
    }
    if (!anyHit) {
      // Whiff: still let nearby masters hear it.
      for (const u of this.units) {
        if (!u.fighter.dead && Math.hypot(u.fighter.x - p.x, u.fighter.z - p.z) < 14) {
          u.flankDir = Math.hypot(u.fighter.x - p.x, u.fighter.z - p.z) < 5 ? (Math.sin(this.time * 0.7) > 0 ? 1 : -1) : u.flankDir;
        }
      }
    }
  }

  // ------------------------------------------------------------------ masters

  private updateUnits(dt: number): void {
    for (const unit of this.units) {
      const f = unit.fighter;
      stepFighter(f, dt);
      if (f.dead) {
        this.cancelAttack(unit, false);
        endGuard(f);
        continue;
      }
      // Tick timers.
      for (const k of Object.keys(unit.moveCds)) unit.moveCds[k] = Math.max(0, (unit.moveCds[k] ?? 0) - dt);
      for (const k of Object.keys(unit.optionCds) as BrainOption[]) {
        unit.optionCds[k] = Math.max(0, unit.optionCds[k] - dt);
      }
      unit.nextDecisionT -= dt;
      if (unit.flankT > 0) unit.flankT -= dt;
      if (unit.retreatT > 0) unit.retreatT -= dt;
      if (unit.guardT > 0) {
        unit.guardT -= dt;
        if (unit.guardT <= 0) endGuard(f);
      }

      // Phases: a new attack and 10% faster at 60% and 30% health.
      const newPhase = phaseForHp(unit.def, f.hp, f.maxHp);
      if (newPhase > unit.phase) {
        unit.phase = newPhase;
        unit.speedMul = phaseSpeedMul(newPhase);
        this.host.audio.duelHeavy();
        this.host.notice(`${unit.def.name} — PHASE ${newPhase === 2 ? 'II' : 'III'}`, true, 1.6);
        this.host.effects.ring(this.tmpA.set(f.x, walkHeight(f.x, f.z) + 0.2, f.z), ARENA_COLORS.heavy, {
          from: 0.5,
          to: 4.5,
          life: 0.5,
          strength: 1.1,
        });
      }

      // Staggered, kneeling or frozen: drop any attack and guard.
      if (f.kneelT > 0 || f.action === 'stagger' || f.status.freeze > 0) {
        this.cancelAttack(unit, true);
        endGuard(f);
        unit.guardT = 0;
      }

      // Face the player (slow tracking during an attack wind-up so heavy hits can be dodged).
      const wantYaw = yawToTarget(f, this.player.x, this.player.z);
      const turnRate = unit.attack && f.actionT < unit.attack.move.windup ? 1.6 : 5.5;
      f.yaw += clamp(angleDiff(wantYaw, f.yaw), -turnRate * dt, turnRate * dt);

      if (unit.attack) {
        this.updateMasterAttack(unit, dt);
        continue;
      }
      if (f.action === 'attack' || f.action === 'cast') {
        // stepFighter finished the action without updateMasterAttack seeing the end.
        this.cancelAttack(unit, false);
        continue;
      }
      if (f.action === 'stagger' || f.action === 'kneel') continue;

      this.thinkMaster(unit, dt);
      this.moveMaster(unit, dt);
      if (f.action === 'dodge') {
        // Dodge step movement.
        const sp = DASH.SPEED * 0.55;
        f.x += f.dodgeDirX * sp * dt;
        f.z += f.dodgeDirZ * sp * dt;
        this.clampArena(f);
        resolveCircle(this.tmpV.set(f.x, 0, f.z), f.radius);
        f.x = this.tmpV.x;
        f.z = this.tmpV.z;
      }
    }
  }

  private brainContext(unit: MasterUnit): { ctx: BrainContext; distance: number } {
    const f = unit.fighter;
    const p = this.player;
    const dx = p.x - f.x;
    const dz = p.z - f.z;
    const distance = Math.hypot(dx, dz);
    const moves = availableMoves(unit.def, unit.phase);
    const cdOf = (kinds: MasterMoveDef['kind'][]): number => {
      const list = moves.filter((m) => kinds.includes(m.kind));
      if (list.length === 0) return Infinity;
      return Math.min(...list.map((m) => unit.moveCds[m.id] ?? 0));
    };
    const cooldowns = {
      attack: cdOf(['combo', 'heavy', 'closer']),
      cast: cdOf(['cast', 'area']),
      guard: unit.optionCds.guard,
      dodge: f.dodgeCd,
      flank: unit.optionCds.flank,
      retreat: unit.optionCds.retreat,
    };
    const los = !segmentBlocked(f.x, f.z, p.x, p.z, 0.2);
    const ctx: BrainContext = {
      distance,
      hp01: clamp(f.hp / f.maxHp, 0, 1),
      posture01: clamp(f.posture / f.maxPosture, 0, 1),
      playerHp01: clamp(p.hp / p.maxHp, 0, 1),
      playerAction: observablePlayerAction(p, this.playerSpeed > 0.6),
      playerWindup: p.action === 'attack' && p.actionT < DUEL.BLADE.HIT_TIME + 0.05,
      playerGuarding: p.guarding,
      lineOfSight: los,
      cooldowns,
      phase: unit.phase,
      hasAttack: moves.some((m) => m.kind === 'combo' || m.kind === 'heavy' || m.kind === 'closer'),
      hasCast: moves.some((m) => m.kind === 'cast' || m.kind === 'area'),
      hasArea: moves.some((m) => m.kind === 'area'),
      hasCloser: moves.some((m) => m.kind === 'closer'),
      canMelee: this.gate.meleeOwnerId === null || this.gate.meleeOwnerId === f.id,
      canCast: this.gate.castOwnerId === null || this.gate.castOwnerId === f.id,
      steam: false,
    };
    return { ctx, distance };
  }

  private thinkMaster(unit: MasterUnit, dt: number): void {
    const f = unit.fighter;
    if (unit.nextDecisionT > 0) return;
    const { ctx } = this.brainContext(unit);
    const decision = decide(ctx, this.rng);
    unit.decision = decision;
    unit.nextDecisionT = reactionDelay(this.rng);
    if (this.host.brainDebug) {
      const line = `${unit.def.name}: ${formatScores(decision)} | dist ${ctx.distance.toFixed(1)}m · P${unit.phase} · ${ctx.playerAction}`;
      if (line !== this.lastBrainLine) {
        this.lastBrainLine = line;
        if (this.els.brain) this.els.brain.textContent = line;
      }
    }
    const option = decision.option;
    if (option === 'attack' || option === 'cast') {
      if (this.tryStartMasterMove(unit, ctx, option === 'cast')) return;
      // Could not start (range or gate): approach or circle instead.
      unit.flankT = 0.6;
    } else if (option === 'guard') {
      if (ctx.distance < 6) {
        unit.guardT = 0.75 + this.rng() * 0.35;
        unit.optionCds.guard = 1.4;
        startGuard(f);
      }
    } else if (option === 'dodge') {
      const dx = f.x - this.player.x;
      const dz = f.z - this.player.z;
      const len = Math.hypot(dx, dz) || 1;
      // Side-step away from the player's facing a little.
      const side = this.rng() < 0.5 ? 1 : -1;
      const dirX = (dx / len) * 0.6 + (-dz / len) * side * 0.8;
      const dirZ = (dz / len) * 0.6 + (dx / len) * side * 0.8;
      if (startDodge(f, dirX, dirZ)) this.host.audio.dash();
    } else if (option === 'flank') {
      unit.flankT = 1.0 + this.rng() * 0.6;
      unit.flankDir = this.rng() < 0.5 ? 1 : -1;
      unit.optionCds.flank = 0.8;
      void dt;
    } else if (option === 'retreat') {
      unit.retreatT = 0.9 + this.rng() * 0.5;
      unit.optionCds.retreat = 2.4;
    }
  }

  private tryStartMasterMove(unit: MasterUnit, ctx: BrainContext, castSlot: boolean): boolean {
    const f = unit.fighter;
    const moves = availableMoves(unit.def, unit.phase).filter((m) => {
      if ((unit.moveCds[m.id] ?? 0) > 0) return false;
      const isCast = m.kind === 'cast' || m.kind === 'area';
      if (isCast !== castSlot) return false;
      if (m.kind === 'combo' || m.kind === 'heavy') return ctx.distance <= m.range * 0.95;
      if (m.kind === 'closer') return ctx.distance > 4.5 && ctx.distance <= (m.castRange ?? 14);
      if (m.kind === 'cast' || m.kind === 'area') return ctx.lineOfSight && ctx.distance <= (m.castRange ?? 20);
      return false;
    });
    if (moves.length === 0) return false;
    // Weighted pick: closer when far, combo when close, heavy and area mixed in.
    const weight = (m: MasterMoveDef): number => {
      switch (m.kind) {
        case 'combo':
          return ctx.distance < 5 ? 4 : 0.4;
        case 'heavy':
          return ctx.distance < 4.6 ? 2 : 0.2;
        case 'closer':
          return ctx.distance > 5 ? 2.4 : 0.1;
        case 'cast':
          return ctx.distance > 5 ? 2.4 : 0.5;
        case 'area':
          return ctx.distance > 4 && ctx.distance < 12 ? 1.6 : 0.15;
      }
    };
    let total = 0;
    for (const m of moves) total += weight(m);
    let pick = this.rng() * total;
    let chosen = moves[0]!;
    for (const m of moves) {
      pick -= weight(m);
      if (pick <= 0) {
        chosen = m;
        break;
      }
    }
    return this.startMasterMove(unit, chosen);
  }

  private startMasterMove(unit: MasterUnit, move: MasterMoveDef): boolean {
    const f = unit.fighter;
    const isCast = move.kind === 'cast' || move.kind === 'area';
    const ok = isCast ? this.gate.tryCast(f.id) : this.gate.tryMelee(f.id);
    if (!ok) return false;
    endGuard(f);
    unit.guardT = 0;
    let total = move.windup + 0.4;
    if (move.kind === 'combo') total = move.windup + (move.hits ?? 1) * (move.hitInterval ?? 0.5) + 0.45;
    else if (move.kind === 'heavy') total = move.windup + 0.5;
    else if (move.kind === 'cast') total = move.windup + 0.3;
    else if (move.kind === 'area') total = move.windup + 0.4;
    else if (move.kind === 'closer') total = move.windup + 0.8;

    f.action = move.kind === 'cast' || move.kind === 'area' ? 'cast' : 'attack';
    f.actionT = 0;
    f.actionDur = total;
    f.attackHitDone = false;

    const a: AttackRuntime = {
      move,
      slot: isCast ? 'cast' : 'melee',
      released: false,
      hitIdx: 0,
      struck: false,
      targetX: this.player.x,
      targetZ: this.player.z,
      dashX: 0,
      dashZ: 0,
    };
    if (move.kind === 'area' && !move.attack) {
      const r = move.radius ?? 4;
      // Ground mark at the player's current spot (with a little aim error).
      const err = aimError(this.rng) * 2;
      a.targetX = clamp(this.player.x + Math.cos(this.time) * err, DUEL_ARENA.x - DUEL_ARENA.radius + r, DUEL_ARENA.x + DUEL_ARENA.radius - r);
      a.targetZ = clamp(this.player.z + Math.sin(this.time) * err, DUEL_ARENA.z - DUEL_ARENA.radius + r, DUEL_ARENA.z + DUEL_ARENA.radius - r);
      this.areaMarker.position.set(a.targetX, walkHeight(a.targetX, a.targetZ) + 0.08, a.targetZ);
      this.areaMarker.scale.setScalar(r);
      this.areaMarker.visible = true;
      this.host.audio.duelArea();
    } else if (move.kind === 'cast' && !move.attack) {
      this.host.audio.duelCast();
    } else if (move.kind === 'heavy') {
      this.host.audio.duelHeavy();
    }
    unit.attack = a;
    return true;
  }

  private updateMasterAttack(unit: MasterUnit, _dt: number): void {
    const f = unit.fighter;
    const a = unit.attack;
    if (!a) return;
    const move = a.move;
    if (f.action !== 'attack' && f.action !== 'cast') {
      this.finishAttack(unit);
      return;
    }
    const t = f.actionT;
    const windup = move.windup;
    const isHeavy = !!move.heavy;

    // Visible wind-up telegraph: glow turns red and pulses for heavy/area attacks.
    if (t < windup) {
      if (isHeavy || move.kind === 'area') {
        unit.rig.setTelegraph(clamp(t / windup, 0, 1) * 0.85 + 0.15 * Math.sin(this.time * 24));
      }
      if (move.kind === 'area' && !move.attack) {
        const pulse = 0.5 + 0.35 * Math.sin(this.time * 16);
        this.areaMat.opacity = 0.45 + 0.3 * pulse;
        this.areaFillMat.opacity = 0.1 + 0.12 * pulse;
      }
      return;
    }

    // Release frame.
    if (!a.released) {
      a.released = true;
      unit.rig.setTelegraph(0);
      if (move.attack) this.castMasterAttack(unit, move.attack);
      if (move.kind === 'combo') {
        // Combo hits are handled below at each hit time.
      } else if (move.kind === 'heavy') {
        this.masterMeleeHit(unit, move);
        this.host.effects.shockwave(
          this.tmpA.set(f.x - Math.sin(f.yaw) * 2, walkHeight(f.x, f.z), f.z - Math.cos(f.yaw) * 2),
          ARENA_COLORS.water,
          4.5,
        );
        this.host.audio.land();
        this.host.audio.bladeHit(false);
      } else if (move.kind === 'cast' && !move.attack) {
        this.spawnProjectiles(unit, move);
      } else if (move.kind === 'area' && !move.attack) {
        this.detonateArea(unit, a);
      } else if (move.kind === 'closer') {
        const dx = this.player.x - f.x;
        const dz = this.player.z - f.z;
        const len = Math.hypot(dx, dz) || 1;
        a.dashX = dx / len;
        a.dashZ = dz / len;
        this.host.audio.dash();
      }
    }

    if (move.kind === 'combo') {
      const hits = move.hits ?? 1;
      const interval = move.hitInterval ?? 0.5;
      while (a.hitIdx < hits && t >= windup + a.hitIdx * interval) {
        a.hitIdx++;
        this.host.audio.bladeSwing();
        const reach = move.range;
        this.host.effects.tracer(
          this.tmpA.set(f.x - Math.sin(f.yaw) * 0.8, walkHeight(f.x, f.z) + 1.2, f.z - Math.cos(f.yaw) * 0.8),
          this.tmpB.set(f.x - Math.sin(f.yaw) * reach, walkHeight(f.x, f.z) + 1.0, f.z - Math.cos(f.yaw) * reach),
          ARENA_COLORS.water,
          0.09,
        );
        this.masterMeleeHit(unit, move);
      }
    } else if (move.kind === 'closer') {
      if (!a.struck && t < windup + 0.32) {
        const sp = (move.dashSpeed ?? 15) * unit.speedMul;
        f.x += a.dashX * sp * _dt;
        f.z += a.dashZ * sp * _dt;
        resolveCircle(this.tmpV.set(f.x, 0, f.z), f.radius);
        f.x = this.tmpV.x;
        f.z = this.tmpV.z;
        this.clampArena(f);
        const d = Math.hypot(this.player.x - f.x, this.player.z - f.z);
        if (d <= f.radius + this.player.radius + 0.4) {
          a.struck = true;
          this.masterMeleeHit(unit, move);
          this.host.audio.bladeHit(false);
        }
      } else if (!a.struck && t >= windup + 0.32) {
        a.struck = true;
        this.masterMeleeHit(unit, move);
        this.host.audio.bladeSwing();
      }
    }
  }

  private cancelAttack(unit: MasterUnit, interrupted: boolean): void {
    const a = unit.attack;
    if (!a) return;
    this.gate.release(unit.def.id);
    if (a.move.kind === 'area') this.areaMarker.visible = false;
    if (interrupted) unit.moveCds[a.move.id] = a.move.cooldown * unit.pauseMul * 0.5;
    unit.rig.setTelegraph(0);
    unit.attack = null;
  }

  private finishAttack(unit: MasterUnit): void {
    const a = unit.attack;
    if (a) {
      this.gate.release(unit.def.id);
      if (a.move.kind === 'area') this.areaMarker.visible = false;
      // Pauses between moves shorten as districts are captured.
      unit.moveCds[a.move.id] = a.move.cooldown * unit.pauseMul * unit.speedMul ** 0.35;
      unit.rig.setTelegraph(0);
    }
    unit.attack = null;
  }

  private masterMeleeHit(unit: MasterUnit, move: MasterMoveDef): void {
    const f = unit.fighter;
    const p = this.player;
    const dx = p.x - f.x;
    const dz = p.z - f.z;
    const dist = Math.hypot(dx, dz);
    const arc = ((move.arcDeg ?? 100) * Math.PI) / 180;
    if (dist > move.range + p.radius * 0.6) return;
    if (Math.abs(angleDiff(yawToTarget(f, p.x, p.z), f.yaw)) > arc / 2) return;
    this.applyIncomingToPlayer(unit, move, f.x, f.z);
  }

  private detonateArea(unit: MasterUnit, a: AttackRuntime): void {
    const move = a.move;
    const r = move.radius ?? 4;
    const cx = a.targetX;
    const cz = a.targetZ;
    this.areaMarker.visible = false;
    const p = this.player;
    const inside = Math.hypot(p.x - cx, p.z - cz) <= r + p.radius * 0.35;
    if (inside) this.applyIncomingToPlayer(unit, move, cx, cz);
    this.host.effects.shockwave(this.tmpA.set(cx, walkHeight(cx, cz), cz), ARENA_COLORS.water, r * 1.9);
    this.host.audio.land();
    this.host.audio.bladeHit(false);
    this.host.shake(0.2);
  }

  private applyIncomingToPlayer(unit: MasterUnit, move: MasterMoveDef, fromX: number, fromZ: number): void {
    this.resolvePlayerHit(unit, move.damage * unit.damageMul, !!move.heavy, fromX, fromZ);
  }

  /** Resolve one incoming hit on the player (melee, generic projectile, area or elemental attack). */
  private resolvePlayerHit(
    unit: MasterUnit | null,
    damage: number,
    heavy: boolean,
    fromX: number,
    fromZ: number,
    element?: AttackElement,
  ): void {
    const p = this.player;
    if (p.dead) return;
    const kind = heavy ? 'heavy' : 'light';
    const res = resolveIncoming(p, { damage, kind, fromX, fromZ });
    const hitPoint = this.tmpA.set(p.x, walkHeight(p.x, p.z) + p.y + 1.2, p.z);
    const color = element ? ELEMENT_COLORS[element] : heavy ? ARENA_COLORS.heavy : ARENA_COLORS.water;
    if (res.outcome === 'dodged') {
      this.host.notice('DODGE', false, 0.7);
      return;
    }
    if (res.outcome === 'parried') {
      this.host.audio.duelParry();
      this.host.effects.flash(hitPoint, ARENA_COLORS.parry, 1.8, 0.14);
      this.host.effects.impact(hitPoint, ARENA_COLORS.parry, true);
      this.host.shake(0.12);
      this.host.notice('PARRY', true, 0.9);
      const owner = unit ?? this.units.find((u) => !u.fighter.dead) ?? null;
      if (owner) {
        const broke = addPosture(owner.fighter, res.parryPosture);
        if (broke) {
          this.cancelAttack(owner, true);
          owner.rig.setTelegraph(0);
          endGuard(owner.fighter);
          this.host.audio.duelPosture();
          this.host.notice('POSTURE BROKEN', true, 1.4);
        }
      }
      return;
    }
    if (res.outcome === 'blocked') {
      this.host.audio.duelGuard();
      this.host.effects.flash(hitPoint, ARENA_COLORS.blade, 1.1, 0.1);
      this.host.shake(0.06);
      this.host.onPlayerHurt(res.damage);
      return;
    }
    if (res.outcome === 'guard-broken') {
      this.host.audio.duelPosture();
      this.host.effects.impact(hitPoint, color, true);
      this.host.notice('GUARD BROKEN', true, 1.2);
      this.host.onPlayerHurt(res.damage);
      this.host.shake(0.24);
      return;
    }
    if (res.outcome === 'hit') {
      this.host.audio.hurt();
      this.host.effects.impact(hitPoint, color, heavy);
      this.host.onPlayerHurt(res.damage);
      this.host.shake(heavy ? 0.34 : 0.16);
      if (element) this.applyElementStatus(element, p.status);
      if (p.dead) this.deathT = 0;
    }
  }

  /** Apply the duel's elemental status/combo rules to a fighter hit by an attack. */
  private applyElementStatus(element: AttackElement, status: StatusState): void {
    const res = applyCast(element, status, this.field);
    if (res.combo === 'freeze') this.host.notice('FROZEN', false, 0.9);
    else if (res.combo === 'slow') this.host.notice('SLOWED', false, 0.9);
    else if (res.combo === 'steam') this.host.notice('STEAM', false, 0.9);
    else if (res.combo === 'fire-grow') this.host.notice('FIRE GROWN', true, 0.9);
  }

  private spawnProjectiles(unit: MasterUnit, move: MasterMoveDef): void {
    const f = unit.fighter;
    const n = Math.max(1, Math.floor(move.hits ?? 1));
    const gy = walkHeight(f.x, f.z);
    const ox = f.x + -Math.sin(f.yaw) * 1.2;
    const oz = f.z + -Math.cos(f.yaw) * 1.2;
    const oy = gy + f.height * 0.6;
    const speed = move.projectileSpeed ?? 13;
    const range = move.projectileRange ?? 30;
    const baseAngle = yawToTarget(f, this.player.x, this.player.z) + aimError(this.rng);
    for (let i = 0; i < n; i++) {
      const slot = this.projectiles.find((p) => !p.active);
      if (!slot) break;
      const spread = (i - (n - 1) / 2) * 0.16;
      const ang = baseAngle + spread;
      const dx = -Math.sin(ang);
      const dz = -Math.cos(ang);
      slot.active = true;
      slot.x = ox;
      slot.y = oy;
      slot.z = oz;
      slot.vx = dx * speed;
      slot.vz = dz * speed;
      slot.radius = move.projectileRadius ?? 0.7;
      slot.damage = move.damage * unit.damageMul;
      slot.life = range / speed;
      slot.mesh.position.set(slot.x, slot.y, slot.z);
      slot.mesh.scale.setScalar((move.projectileRadius ?? 0.7) * 0.55);
      slot.mesh.visible = true;
    }
    this.host.audio.enemyShoot();
  }

  private updateProjectiles(dt: number): void {
    const p = this.player;
    for (const pr of this.projectiles) {
      if (!pr.active) continue;
      pr.life -= dt;
      pr.x += pr.vx * dt;
      pr.z += pr.vz * dt;
      pr.mesh.position.set(pr.x, pr.y, pr.z);
      const gy = walkHeight(pr.x, pr.z);
      if (pr.life <= 0 || Math.hypot(pr.x - DUEL_ARENA.x, pr.z - DUEL_ARENA.z) > DUEL_ARENA.radius + 1) {
        pr.active = false;
        pr.mesh.visible = false;
        continue;
      }
      if (!p.dead && p.y < 2 && Math.hypot(pr.x - p.x, pr.z - p.z) <= pr.radius + p.radius * 0.5) {
        // Projectile hits use the projectile as the attack origin.
        const res = resolveIncoming(p, { damage: pr.damage, kind: 'light', fromX: pr.x, fromZ: pr.z });
        if (res.outcome === 'parried') {
          this.host.audio.duelParry();
          this.host.effects.flash(this.tmpA.set(pr.x, pr.y, pr.z), ARENA_COLORS.parry, 1.6, 0.12);
          this.host.notice('PARRY', true, 0.8);
          // A parried projectile counts as posture damage to the nearest master.
          const owner = this.units.find((u) => !u.fighter.dead);
          if (owner) {
            const broke = addPosture(owner.fighter, res.parryPosture);
            if (broke) {
              this.cancelAttack(owner, true);
              owner.rig.setTelegraph(0);
              this.host.audio.duelPosture();
              this.host.notice('POSTURE BROKEN', true, 1.4);
            }
          }
        } else if (res.outcome === 'blocked') {
          this.host.audio.duelGuard();
          this.host.onPlayerHurt(res.damage);
        } else if (res.outcome === 'guard-broken') {
          this.host.audio.duelPosture();
          this.host.onPlayerHurt(res.damage);
          this.host.notice('GUARD BROKEN', true, 1.2);
        } else if (res.outcome === 'hit') {
          this.host.audio.hurt();
          this.host.onPlayerHurt(res.damage);
          this.host.effects.impact(this.tmpA.set(pr.x, pr.y, pr.z), ARENA_COLORS.water, false);
          this.host.shake(0.14);
        }
        pr.active = false;
        pr.mesh.visible = false;
        void gy;
        continue;
      }
      if (Math.abs(pr.y - (gy + 1.2)) > pr.radius * 2.2 && pr.life < 0) {
        pr.active = false;
        pr.mesh.visible = false;
      }
    }
  }

  private moveMaster(unit: MasterUnit, dt: number): void {
    const f = unit.fighter;
    const p = this.player;
    const dx = p.x - f.x;
    const dz = p.z - f.z;
    const dist = Math.hypot(dx, dz) || 1;
    const nx = dx / dist;
    const nz = dz / dist;
    let mx = 0;
    let mz = 0;
    const pref = unit.def.preferredRange;
    if (unit.retreatT > 0) {
      mx = -nx;
      mz = -nz;
    } else if (unit.flankT > 0) {
      // Circle around the player at the preferred range.
      const tx = -nz * unit.flankDir;
      const tz = nx * unit.flankDir;
      const radial = dist > pref + 1 ? 1 : dist < pref - 1 ? -1 : 0;
      mx = tx * 0.8 + nx * radial * 0.6;
      mz = tz * 0.8 + nz * radial * 0.6;
    } else if (dist > pref + 0.6) {
      mx = nx;
      mz = nz;
    } else if (dist < pref - 1.4) {
      mx = -nx;
      mz = -nz;
    } else {
      // Hold the range with a slow strafe.
      mx = -nz * unit.flankDir * 0.35;
      mz = nx * unit.flankDir * 0.35;
    }
    let speed = unit.def.moveSpeed * unit.speedMul;
    if (f.guarding) speed *= 0.35;
    if (f.action === 'attack' || f.action === 'cast') speed = 0;
    if (f.kneelT > 0 || f.action === 'stagger') speed = 0;
    // Frozen: cannot move.
    if (f.status.freeze > 0) speed = 0;
    if (speed > 0) {
      f.x += mx * speed * dt;
      f.z += mz * speed * dt;
      this.clampArena(f);
      resolveCircle(this.tmpV.set(f.x, 0, f.z), f.radius);
      f.x = this.tmpV.x;
      f.z = this.tmpV.z;
      // Do not walk into the player.
      const ddx = f.x - p.x;
      const ddz = f.z - p.z;
      const minD = f.radius + p.radius + 0.1;
      const d = Math.hypot(ddx, ddz);
      if (d < minD && d > 0.001) {
        f.x = p.x + (ddx / d) * minD;
        f.z = p.z + (ddz / d) * minD;
      }
    }
  }

  private onMasterDeath(unit: MasterUnit): void {
    this.cancelAttack(unit, false);
    endGuard(unit.fighter);
    unit.damageMul = growthDamageMul(0);
    this.host.audio.kill(true);
    const f = unit.fighter;
    this.host.effects.explode(this.tmpA.set(f.x, walkHeight(f.x, f.z) + f.height * 0.5, f.z), unit.def.height * 0.4, ARENA_COLORS.water, true);
    this.host.shake(0.4);
  }

  private updateDummy(dt: number): void {
    const d = this.dummy;
    stepFighter(d.fighter, dt);
    if (d.fighter.dead) {
      d.respawnT -= dt;
      if (d.respawnT <= 0) {
        const C = DUEL_ARENA;
        resetFighter(d.fighter, C.x - 4.5, C.z + 1.5, Math.PI * 0.5);
      }
    }
  }

  // ------------------------------------------------------------------ elemental attacks

  /** Per-frame duel timers: field effects, player cooldowns, hold charge, attack runtime. */
  private stepDuelTimers(dt: number): void {
    stepField(this.field, dt);
    for (const k of Object.keys(this.playerCds)) this.playerCds[k] = Math.max(0, (this.playerCds[k] ?? 0) - dt);
    if (this.holdingC) this.holdC = Math.min(1.5, this.holdC + dt);
    this.attacks.update(dt, this.host.camera);
  }

  /** Player cast from the active element's attack set (light / heavy / move). */
  private tryPlayerCast(element: AttackElement, slot: DuelAttackSlot): boolean {
    const p = this.player;
    const def = duelAttack(element, slot);
    if (!def) return false;
    const key = `${element}:${slot}`;
    if ((this.playerCds[key] ?? 0) > 0) {
      this.host.audio.emptyClick();
      this.host.notice('COOLDOWN', false, 0.6);
      return false;
    }
    if (!startAttackCast(p, element, slot, def.energy, def.castTime)) {
      this.host.audio.emptyClick();
      if (p.energy < def.energy) this.host.notice('NO ENERGY', false, 0.7);
      return false;
    }
    this.playerCds[key] = def.cooldown;
    this.host.audio.elementCast(element, slot);
    const cast = this.playerCastContext(def);
    this.attacks.cast(cast);
    if (def.shape === 'slide') {
      this.slideT = def.duration;
      this.slideX = cast.dirX * def.speed;
      this.slideZ = cast.dirZ * def.speed;
    }
    return true;
  }

  /** World cast context for the player: toward the lock target, else the facing direction. */
  private playerCastContext(def: DuelAttackDef): AttackCast {
    const p = this.player;
    const lock = this.findLockTarget();
    let dirX = -Math.sin(p.yaw);
    let dirZ = -Math.cos(p.yaw);
    let aimDist = Math.min(def.range, 10);
    if (lock) {
      const dx = lock.x - p.x;
      const dz = lock.z - p.z;
      const d = Math.hypot(dx, dz) || 1;
      dirX = dx / d;
      dirZ = dz / d;
      aimDist = d;
    }
    aimDist = Math.min(aimDist, def.range);
    if (def.shape === 'sun' || def.shape === 'spikes') {
      aimDist = Math.min(aimDist, this.arenaReach(p.x, p.z, dirX, dirZ, def.range));
    }
    return {
      ownerId: p.id,
      side: 'player',
      element: def.element,
      slot: def.slot,
      x: p.x,
      z: p.z,
      yaw: p.yaw,
      dirX,
      dirZ,
      aimDist,
      damageMul: 1,
      height: p.height,
    };
  }

  /** World cast context for a master: aimed at the player with the brain's aim error. */
  private masterCastContext(unit: MasterUnit, def: DuelAttackDef): AttackCast {
    const f = unit.fighter;
    const p = this.player;
    const dx = p.x - f.x;
    const dz = p.z - f.z;
    const d = Math.hypot(dx, dz) || 1;
    const err = aimError(this.rng);
    const cs = Math.cos(err);
    const sn = Math.sin(err);
    const dirX = (dx / d) * cs - (dz / d) * sn;
    const dirZ = (dx / d) * sn + (dz / d) * cs;
    const aimDist = Math.min(d, this.arenaReach(f.x, f.z, dirX, dirZ, def.range));
    return {
      ownerId: f.id,
      side: 'master',
      element: def.element,
      slot: def.slot,
      x: f.x,
      z: f.z,
      yaw: f.yaw,
      dirX,
      dirZ,
      aimDist,
      damageMul: unit.damageMul,
      height: f.height,
    };
  }

  private castMasterAttack(unit: MasterUnit, ref: NonNullable<MasterMoveDef['attack']>): void {
    const def = duelAttack(ref.element, ref.slot);
    if (!def) return;
    this.host.audio.elementCast(def.element, def.slot);
    this.attacks.cast(this.masterCastContext(unit, def));
  }

  /** Distance to the arena edge along a unit direction (keeps aim points inside the ring). */
  private arenaReach(x: number, z: number, dirX: number, dirZ: number, max: number): number {
    const C = DUEL_ARENA;
    const ox = x - C.x;
    const oz = z - C.z;
    const b = ox * dirX + oz * dirZ;
    const c = ox * ox + oz * oz - (C.radius - 0.4) ** 2;
    const disc = b * b - c;
    if (disc <= 0) return max;
    return Math.max(0.5, Math.min(max, -b + Math.sqrt(disc)));
  }

  /** Living targets for an attack owner: the player hits masters + dummy, a master hits the player. */
  private attackTargets(ownerId: string): AttackTarget[] {
    const out: AttackTarget[] = [];
    if (ownerId === 'player') {
      for (const u of this.units) {
        if (u.fighter.dead) continue;
        out.push({ id: u.fighter.id, x: u.fighter.x, z: u.fighter.z, radius: u.fighter.radius, height: u.fighter.height });
      }
      if (!this.dummy.fighter.dead) {
        const d = this.dummy.fighter;
        out.push({ id: d.id, x: d.x, z: d.z, radius: d.radius, height: d.height });
      }
    } else if (!this.player.dead) {
      const p = this.player;
      out.push({ id: p.id, x: p.x, z: p.z, radius: p.radius, height: p.height });
    }
    return out;
  }

  private targetFighter(id: string): Fighter | null {
    if (id === 'player') return this.player;
    if (id === 'dummy') return this.dummy.fighter;
    return this.units.find((u) => u.fighter.id === id)?.fighter ?? null;
  }

  /** One target hit by an attack: masters hit the player via the parry/guard rules, the player damages them. */
  private onAttackHit(
    cast: AttackCast,
    def: DuelAttackDef,
    target: AttackTarget,
    damage: number,
    pushX: number,
    pushZ: number,
  ): void {
    if (cast.side === 'master') {
      const unit = this.units.find((u) => u.fighter.id === cast.ownerId) ?? null;
      this.resolvePlayerHit(unit, damage, def.heavy, cast.x, cast.z, def.element);
      return;
    }
    if (cast.side !== 'player') return;
    const f = this.targetFighter(target.id);
    if (!f || f.dead) return;
    const applied = applyDamage(f, damage);
    addPosture(f, def.heavy ? 18 : 10);
    this.applyElementStatus(def.element, f.status);
    if (def.knockback > 0) this.knockTarget(f, pushX, pushZ, def.knockback * (def.heavy ? 0.11 : 0.07));
    const gy = walkHeight(f.x, f.z);
    const point = this.tmpA.set(f.x, gy + Math.min(1.6, f.height * 0.55), f.z);
    this.host.effects.impact(point, ELEMENT_COLORS[def.element], def.heavy);
    this.host.audio.bladeHit(def.heavy);
    this.host.shake(def.heavy ? 0.2 : 0.08);
    if (applied > 0) this.host.notice(`${def.name}  -${Math.round(applied)}`, false, 0.6);
    if (f.id === 'dummy' && f.dead) {
      this.dummy.respawnT = 2.5;
    }
    const unit = this.units.find((u) => u.fighter === f);
    if (unit) {
      unit.wasHurt = true;
      unit.nextDecisionT = Math.min(unit.nextDecisionT, 0.25);
      if (f.dead) this.onMasterDeath(unit);
    }
  }

  /** Push a fighter along a unit direction (direct nudge for masters, impulse for the player). */
  private knockTarget(f: Fighter, pushX: number, pushZ: number, amount: number): void {
    if (amount <= 0) return;
    const len = Math.hypot(pushX, pushZ);
    if (len < 1e-6) return;
    const nx = pushX / len;
    const nz = pushZ / len;
    if (f.id === 'player') {
      this.pvx += nx * amount * 9;
      this.pvz += nz * amount * 9;
      return;
    }
    f.x += nx * amount;
    f.z += nz * amount;
    this.clampArena(f);
  }

  /** Delayed cue from the attack runtime (explosions, columns, shatters) for audio and shake. */
  private onAttackCue(cue: AttackCue, cast: AttackCast, def: DuelAttackDef, x: number, z: number): void {
    const color = ELEMENT_COLORS[def.element];
    if (cue === 'sun-blast') {
      this.host.audio.elementImpact(def.element);
      this.host.effects.shockwave(this.tmpA.set(x, walkHeight(x, z), z), color, def.radius * 1.6);
      this.host.shake(0.3);
      if (cast.side === 'player') this.host.notice(def.name, true, 0.7);
    } else if (cue === 'sun-column' || cue === 'orb-blast' || cue === 'spikes') {
      this.host.audio.elementImpact(def.element);
      this.host.shake(def.heavy ? 0.22 : 0.12);
      if (cast.side === 'player' && def.heavy) this.host.notice(def.name, true, 0.7);
    } else if (cue === 'ring-shatter' || cue === 'rock-impact') {
      this.host.audio.elementImpact(def.element);
      this.host.shake(0.07);
    } else if (cue === 'slide') {
      this.host.audio.dash();
    }
  }

  // ------------------------------------------------------------------ targets / lock

  private findLockTarget(): LockTarget | null {
    if (!this.lockId) return null;
    const p = this.player;
    if (this.lockId === 'dummy') {
      const f = this.dummy.fighter;
      if (f.dead) return null;
      return { id: 'dummy', x: f.x, y: walkHeight(f.x, f.z) + f.y, z: f.z, height: f.height, radius: f.radius };
    }
    const u = this.units.find((x) => x.fighter.id === this.lockId);
    if (!u || u.fighter.dead) return null;
    const f = u.fighter;
    return { id: f.id, x: f.x, y: walkHeight(f.x, f.z) + f.y, z: f.z, height: f.height, radius: f.radius };
  }

  private cycleLock(): void {
    const alive: Array<{ id: string; x: number; z: number; name: string }> = [];
    for (const u of this.units) {
      if (!u.fighter.dead) alive.push({ id: u.fighter.id, x: u.fighter.x, z: u.fighter.z, name: u.def.name });
    }
    if (!this.dummy.fighter.dead) {
      alive.push({ id: 'dummy', x: this.dummy.fighter.x, z: this.dummy.fighter.z, name: 'STONE DUMMY' });
    }
    if (alive.length === 0) {
      this.lockId = null;
      return;
    }
    if (!this.lockId) {
      // Lock the nearest target.
      let best = alive[0]!;
      let bestD = Infinity;
      for (const t of alive) {
        const d = Math.hypot(t.x - this.player.x, t.z - this.player.z);
        if (d < bestD) {
          bestD = d;
          best = t;
        }
      }
      this.lockId = best.id;
      this.host.notice(`LOCK: ${best.name}`, false, 1.0);
      return;
    }
    const idx = alive.findIndex((t) => t.id === this.lockId);
    if (idx === -1) {
      this.lockId = alive[0]!.id;
      this.host.notice(`LOCK: ${alive[0]!.name}`, false, 1.0);
      return;
    }
    const next = alive[(idx + 1) % alive.length]!;
    if (next.id === this.lockId) {
      this.lockId = null;
      return;
    }
    this.lockId = next.id;
    this.host.notice(`LOCK: ${next.name}`, false, 1.0);
  }

  // ------------------------------------------------------------------ arena helpers

  private clampArena(f: Fighter): void {
    const C = DUEL_ARENA;
    const dx = f.x - C.x;
    const dz = f.z - C.z;
    const max = C.radius - f.radius;
    const d = Math.hypot(dx, dz);
    if (d > max && d > 0.001) {
      f.x = C.x + (dx / d) * max;
      f.z = C.z + (dz / d) * max;
    }
  }

  // ------------------------------------------------------------------ visuals

  private updateRigs(dt: number): void {
    const p = this.player;
    this.playerRig.update(dt, this.rigPose(p, 'idle', p.action, 0, 0, 1, this.playerSpeed / DUEL.PLAYER.MOVE_SPEED));
    for (const u of this.units) {
      const f = u.fighter;
      const windupFrac =
        u.attack && f.actionDur > 0 ? clamp(u.attack.move.windup / f.actionDur, 0.05, 0.95) : 0.45;
      this.updateUnitRig(u, dt, windupFrac);
    }
    const d = this.dummy.fighter;
    this.dummy.rig.update(dt, {
      ...this.rigPose(d, 'idle', d.action, d.actionT, d.actionDur, 1, 0),
      windup: 0.45,
    });
  }

  private updateUnitRig(unit: MasterUnit, dt: number, windup: number): void {
    const f = unit.fighter;
    const pose = this.rigPose(f, 'idle', f.action, f.actionT, f.actionDur, 1, 0);
    pose.windup = windup;
    unit.rig.update(dt, pose);
  }

  private rigPose(
    f: Fighter,
    element: 'idle',
    action: ActionKind,
    actionT: number,
    actionDur: number,
    speedMul: number,
    moving: number,
  ): RigPose {
    void element;
    void speedMul;
    const gy = walkHeight(f.x, f.z);
    return {
      x: f.x,
      y: gy + f.y,
      z: f.z,
      yaw: f.yaw,
      moving: f.action === 'idle' || f.action === 'attack' ? clamp(moving, 0, 1.2) : clamp(moving, 0, 1.2) * 0.5,
      action,
      actionT,
      actionDur,
      attackIndex: f.attackIndex,
      guarding: f.guarding,
      invuln: f.invuln > 0,
      dead: f.dead,
      time: this.time,
      windup: 0.45,
    };
  }

  // ------------------------------------------------------------------ HUD

  private setText(el: HTMLElement | null, text: string): void {
    if (el && el.textContent !== text) el.textContent = text;
  }

  private setWidth(el: HTMLElement | null, pct: number): void {
    if (!el) return;
    const v = `${clamp(pct, 0, 100).toFixed(1)}%`;
    if (el.style.width !== v) el.style.width = v;
  }

  private updateHud(): void {
    const el = this.els;
    const p = this.player;
    const hpPct = clamp(p.hp / p.maxHp, 0, 1) * 100;
    this.setText(el.hp, String(Math.max(0, Math.ceil(p.hp))));
    this.setWidth(el.hpFill, hpPct);
    const enPct = clamp(p.energy / p.maxEnergy, 0, 1) * 100;
    this.setWidth(el.energyFill, enPct);
    this.setText(el.energyVal, String(Math.floor(p.energy)));
    this.setWidth(el.postureFill, clamp(p.posture / p.maxPosture, 0, 1) * 100);
    const status = p.dead
      ? 'FALLEN'
      : p.action === 'stagger'
        ? 'STAGGERED'
        : p.guarding
          ? p.guardAge <= DUEL.PARRY.WINDOW
            ? 'PARRY'
            : 'GUARD'
          : p.invuln > 0
            ? 'DODGE'
            : p.dodgeCd > 0
              ? 'DODGE CD'
              : 'READY';
    this.setText(el.guardState, status);

    // Foe panel: primary (first living) master.
    const unit = this.units.find((u) => !u.fighter.dead) ?? this.units[0];
    if (el.foe && el.foeName && unit) {
      const f = unit.fighter;
      this.setText(el.foeName, unit.def.name);
      const ratio = clamp(f.hp / f.maxHp, 0, 1);
      this.setText(el.foeHp, `${Math.ceil(ratio * 100)}%`);
      this.setWidth(el.foeHpFill, ratio * 100);
      this.setWidth(el.foePostureFill, clamp(f.posture / f.maxPosture, 0, 1) * 100);
      this.setText(el.foePhase, f.dead ? 'DEFEATED' : `PHASE ${unit.phase}`);
      let tag = '';
      if (!f.dead) {
        if (f.kneelT > 0) tag = `KNEELING ${f.kneelT.toFixed(1)}s — DOUBLE DAMAGE`;
        else if (f.action === 'stagger') tag = 'STAGGERED';
        else if (unit.attack && f.actionT < unit.attack.move.windup && unit.attack.move.heavy) tag = 'HEAVY — DODGE!';
        else if (unit.attack && f.actionT < unit.attack.move.windup) tag = `${unit.attack.move.name}…`;
      }
      this.setText(el.foeTag, tag);
      el.foe.classList.toggle('heavy', tag.startsWith('HEAVY') || f.kneelT > 0);
    }

    const lockName = this.lockName;
    this.setText(el.lock, lockName ? `LOCK: ${lockName}` : 'LOCK: OFF');
    if (el.lock) el.lock.classList.toggle('hidden', !lockName);

    if (this.host.brainDebug && el.brain) {
      if (this.lastBrainLine) this.setText(el.brain, this.lastBrainLine);
    }
  }
}
