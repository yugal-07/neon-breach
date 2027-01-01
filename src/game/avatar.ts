import * as THREE from 'three';
import type { ElementId, QualitySettings, WeaponId } from './constants';
import { BladeV3Avatar } from './anim/lab/blade-v3';
import { GunAvatarV3, type GunV3Pulse } from './anim/lab/gun-v3';
import { LookV1 } from './anim/lab/look-v1';
import { MoveV1Avatar, type MoveUpdate } from './anim/lab/move-v1';

export interface AvatarUpdate {
  time: number;
  /** Player speed normalised by WALK_SPEED (0..1.4). */
  move: number;
  sprint: number;
  onGround: boolean;
  velY: number;
  aiming: number;
  charging: boolean;
  element: ElementId | null;
  /** Signed forward/strafe velocity (÷ WALK_SPEED) for planted-foot strafing. */
  forward?: number;
  strafe?: number;
}

const POSE_KEYS = ['body', 'spine', 'head', 'legL', 'shinL', 'legR', 'shinR'] as const;
const ARM_KEYS = ['armL', 'foreL', 'armR', 'foreR'] as const;

/**
 * One avatar, four layered winners:
 * - look-v1 "Bold Ink Hero" owns the rendered body, cel/ink materials, weapons and cast poses.
 * - move-v1 "Ninja Sprint" drives the hips and legs (planted-foot IK, sprint/idle/jump).
 * - gun-v3 "Impact Frame" drives the arms while aiming/reloading/firing and exposes an fx pulse.
 * - blade-v3 "Anime Impact" drives the arms and combat state while the wakizashi is out.
 */
export class Avatar {
  readonly root: THREE.Group;
  readonly weapons: Record<WeaponId, THREE.Mesh>;

  private readonly look: LookV1;
  private readonly move: MoveV1Avatar;
  private readonly gun: GunAvatarV3;
  private readonly blade: BladeV3Avatar;
  private readonly gunMount = new THREE.Group();
  private readonly bladeWristMount = new THREE.Group();
  private weapon: WeaponId = 'pulse';
  private gunKickT = 0;

  constructor(glowTex: THREE.Texture) {
    this.look = new LookV1(glowTex);
    this.move = new MoveV1Avatar(glowTex);
    this.gun = new GunAvatarV3(glowTex);
    this.blade = new BladeV3Avatar(glowTex);
    this.move.setVisible(false);
    this.gun.setVisible(false);
    this.blade.setVisible(false);
    this.root = this.look.root;
    this.weapons = this.look.weapons;
    this.look.detachWeapons();
    this.root.add(this.gunMount);
    this.gun.attachVisuals(this.root, this.gunMount);
    this.look.attachRightFore(this.bladeWristMount);
    this.blade.attachVisuals(this.root, this.bladeWristMount, this.look.leftFore);
  }

  get visible(): boolean {
    return this.look.visible;
  }

  setVisible(visible: boolean): void {
    this.look.setVisible(visible);
  }

  setWeapon(id: WeaponId): void {
    this.weapon = id;
    this.look.setWeapon(id);
    this.move.setWeapon(id);
    this.gun.setWeapon(id);
    if (id === 'wakizashi') this.gun.hideWeapon('wakizashi');
    this.blade.setWeapon(id);
  }

  setElement(id: ElementId | null): void {
    this.look.setElement(id);
    this.move.setElement(id);
    this.gun.setElement(id);
    this.blade.setElement(id);
  }

  setQuality(q: QualitySettings): void {
    this.look.setQuality(q);
    this.root.traverse((o) => {
      if (o.userData.fx && o.userData.fx !== 'body') {
        const m = o as THREE.Mesh;
        if (m.isMesh) m.castShadow = false;
      }
    });
    this.move.setQuality(q);
    this.gun.setQuality(q);
    this.blade.setQuality(q);
  }

  setViewport(heightPx: number): void {
    this.look.setViewport(heightPx);
  }

  kick(strength = 1): void {
    this.look.kick(strength);
    this.move.kick(strength);
    if (this.weapon === 'wakizashi') {
      this.blade.kick(strength);
    } else {
      this.gun.kick(strength);
      this.gunKickT = 0.35;
    }
  }

  cast(element: ElementId, duration = 0.3): void {
    this.look.cast(element, duration);
    this.move.cast(element, duration);
    this.gun.cast(element, duration);
    this.blade.cast(element, duration);
  }

  /** Start the per-weapon reload choreography (gun-v3). */
  reload(duration?: number): void {
    this.gun.reload(duration);
  }

  get isReloading(): boolean {
    return this.gun.isReloading;
  }

  /** Per-frame gun impact pulse for camera shake / FOV / flash (no post pass). */
  get fx(): GunV3Pulse {
    return this.gun.fx;
  }

  /** Blade hit reaction (hurtPlayer). */
  flinch(strength = 1): void {
    this.blade.flinch(strength);
  }

  /** Snap damped locomotion state after respawn / view toggle. */
  resetMotion(): void {
    this.move.resetMotion();
    this.gun.reset();
    this.blade.resetCombat();
  }

  leftHandWorld(out: THREE.Vector3): THREE.Vector3 {
    return this.look.leftHandWorld(out);
  }

  muzzleWorld(out: THREE.Vector3): THREE.Vector3 {
    return this.look.muzzleWorld(out);
  }

  castOrigin(out: THREE.Vector3): THREE.Vector3 {
    this.look.castOrigin(out);
    out.y -= 0.06;
    return out;
  }

  update(dt: number, s: AvatarUpdate): void {
    this.gunKickT = Math.max(0, this.gunKickT - dt);
    this.look.update(dt, s);
    this.move.update(dt, s as MoveUpdate);
    this.gun.update(dt, s);
    this.gun.syncVisualMount(this.gunMount);
    this.look.setImpact(this.gun.fx.impact);
    this.blade.update(dt, s);
    this.blade.syncVisualMount(this.bladeWristMount);
    const bladeDrive = this.weapon === 'wakizashi' || this.blade.hasAction;
    this.copyPose(this.move, this.look, POSE_KEYS);
    if (bladeDrive) this.copyPose(this.blade, this.look, POSE_KEYS);
    if (bladeDrive) {
      this.copyPose(this.blade, this.look, ARM_KEYS);
    } else if (s.aiming > 0.05 || this.gun.isReloading || this.gunKickT > 0) {
      this.copyPose(this.gun, this.look, ARM_KEYS);
    } else {
      this.copyPose(this.move, this.look, ARM_KEYS);
    }
  }

  private copyPose(src: object, dst: object, keys: readonly string[]): void {
    const a = src as Record<string, THREE.Object3D | undefined>;
    const b = dst as Record<string, THREE.Object3D | undefined>;
    for (const k of keys) {
      const from = a[k];
      const to = b[k];
      if (!from || !to) continue;
      to.position.copy(from.position);
      to.quaternion.copy(from.quaternion);
      to.scale.copy(from.scale);
    }
  }
}
