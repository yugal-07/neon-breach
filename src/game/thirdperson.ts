import * as THREE from 'three';
import { clamp, damp, lerp } from './utils';

/**
 * Third-person chase camera for the campaign. The camera orbits the player's
 * shoulder along the same yaw/pitch the first-person view uses, so the crosshair
 * (camera forward) stays exactly where shots and casts aim. Wall/terrain queries
 * pull the camera in, and the pivot trails the player with a small spring lag.
 */
export const THIRD_PERSON = {
  /** Distance behind the player's shoulder. */
  DISTANCE: 3.5,
  MIN_DISTANCE: 0.3,
  /** Right-shoulder offset so the avatar never covers the crosshair. */
  SHOULDER: 0.62,
  /** Pivot height above the player's feet (upper chest). */
  PIVOT_HEIGHT: 1.42,
  /** Camera eye rise above the pivot. */
  EYE_RISE: 0.34,
  WALL_PAD: 0.3,
  GROUND_PAD: 0.32,
  PITCH_MIN: -1.15,
  PITCH_MAX: 1.25,
  /** FOV added on top of the first-person base while in third person. */
  FOV_ADD: 4,
  ADS_DISTANCE_MUL: 0.72,
  ADS_SHOULDER_MUL: 0.72,
  PIVOT_LAG: 16,
  PULL_IN: 26,
  PULL_OUT: 5,
} as const;

/** Returns a hit fraction (0..1) along the segment if geometry blocks it, else null. */
export type WallQuery = (from: THREE.Vector3, to: THREE.Vector3) => number | null;
export type GroundQuery = (x: number, z: number) => number;

export interface ChaseCameraInput {
  /** Player feet world position (y is the jump height above the ground). */
  x: number;
  y: number;
  z: number;
  groundY: number;
  yaw: number;
  pitch: number;
  /** 0 = hip, 1 = fully aiming down sights. */
  aim: number;
}

export class ChaseCamera {
  curFactor = 1;
  readonly position = new THREE.Vector3();
  readonly pivot = new THREE.Vector3();
  private snapped = true;
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly offset = new THREE.Vector3();
  private readonly desired = new THREE.Vector3();

  /** Re-centre the camera on the next update (view toggle, respawn). */
  snap(): void {
    this.snapped = true;
    this.curFactor = 1;
  }

  update(dt: number, input: ChaseCameraInput, camera: THREE.PerspectiveCamera, walls?: WallQuery, groundAt?: GroundQuery): void {
    const tp = THIRD_PERSON;
    const aim = clamp(input.aim, 0, 1);
    const yaw = input.yaw;
    const pitch = clamp(input.pitch, tp.PITCH_MIN, tp.PITCH_MAX);
    const cp = Math.cos(pitch);
    this.forward.set(-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp);
    this.right.set(Math.cos(yaw), 0, -Math.sin(yaw));

    const targetY = input.groundY + input.y + tp.PIVOT_HEIGHT;
    const snapped = this.snapped;
    this.snapped = false;
    if (snapped) {
      this.pivot.set(input.x, targetY, input.z);
    } else {
      const k = damp(0, 1, tp.PIVOT_LAG, Math.max(0, dt));
      this.pivot.x += (input.x - this.pivot.x) * k;
      this.pivot.y += (targetY - this.pivot.y) * k;
      this.pivot.z += (input.z - this.pivot.z) * k;
    }

    const dist = lerp(tp.DISTANCE, tp.DISTANCE * tp.ADS_DISTANCE_MUL, aim);
    const shoulder = lerp(tp.SHOULDER, tp.SHOULDER * tp.ADS_SHOULDER_MUL, aim);
    const eyeRise = tp.EYE_RISE + aim * 0.05;
    this.offset
      .set(0, 0, 0)
      .addScaledVector(this.right, shoulder)
      .addScaledVector(this.forward, -dist);
    this.offset.y += eyeRise;
    this.desired.copy(this.pivot).add(this.offset);

    let targetFactor = 1;
    if (walls) {
      const fraction = walls(this.pivot, this.desired);
      if (fraction !== null) {
        const len = this.offset.length();
        const allowed = Math.min(len, fraction * len - tp.WALL_PAD);
        targetFactor = clamp(allowed / Math.max(len, 0.0001), tp.MIN_DISTANCE / Math.max(len, 0.0001), 1);
      }
    }
    if (snapped) this.curFactor = targetFactor;
    else {
      const rate = targetFactor < this.curFactor ? tp.PULL_IN : tp.PULL_OUT;
      this.curFactor = damp(this.curFactor, targetFactor, rate, Math.max(0, dt));
    }
    this.curFactor = clamp(this.curFactor, 0.05, 1);

    this.position.copy(this.pivot).addScaledVector(this.offset, this.curFactor);
    if (groundAt) {
      const gy = groundAt(this.position.x, this.position.z) + tp.GROUND_PAD;
      if (this.position.y < gy) this.position.y = gy;
    }

    camera.position.copy(this.position);
    // Same yaw/pitch as first-person: the screen centre stays the exact aim ray.
    camera.rotation.set(pitch, yaw, 0, 'YXZ');
    camera.updateMatrixWorld();
  }
}

export interface WalkPose {
  /** Forward/back swing of the leading leg (radians, + = forward). */
  legSwing: number;
  /** Counter-swing for the free arm (radians). */
  armSwing: number;
  /** Vertical body bob (metres). */
  bob: number;
  /** Torso twist (radians). */
  twist: number;
  /** Forward torso lean (radians). */
  lean: number;
}

/** Pure walk/run cycle sampled at `phase` radians for a movement amount in 0..1.4. */
export function walkCycle(phase: number, amount: number, sprint: number, out?: WalkPose): WalkPose {
  const a = clamp(amount, 0, 1.4);
  const run = clamp(sprint, 0, 1);
  const stride = lerp(0.55, 0.92, run) * a;
  const s = Math.sin(phase);
  const pose = out ?? ({} as WalkPose);
  pose.legSwing = s * stride;
  pose.armSwing = -s * stride * 0.7;
  pose.bob = Math.abs(Math.cos(phase)) * 0.032 * a * (1 + run * 0.55);
  pose.twist = s * 0.1 * a;
  pose.lean = 0.06 * a + 0.1 * run * a;
  return pose;
}

export interface BreathPose {
  /** Chest rise (metres). */
  chest: number;
  /** Head nod (radians). */
  head: number;
}

/** Pure idle breathing sample. */
export function breathe(time: number, out?: BreathPose): BreathPose {
  const b = Math.sin(time * 1.7);
  const pose = out ?? ({} as BreathPose);
  pose.chest = b * 0.012;
  pose.head = b * 0.018 + Math.sin(time * 0.9) * 0.01;
  return pose;
}

/** Pure weapon-ready arm target: returns [upperRx, foreRx] for right arm (weapon hand). */
export function weaponArmPose(sprint: number, aim: number, kick: number): [number, number] {
  const sp = clamp(sprint, 0, 1);
  const am = clamp(aim, 0, 1);
  const k = clamp(kick, 0, 1.5);
  let upper = lerp(0.56, 0.28, sp);
  upper = lerp(upper, 0.72, am);
  upper -= k * 0.075;
  const fore = lerp(1.04, 0.62, sp) * (1 - am) + 1.24 * am;
  return [upper, fore - k * 0.12];
}

/** Pure cast arm target: returns [upperRx, foreRx] for the left (power) hand. */
export function castArmPose(cast: number, charge: number, time: number): [number, number] {
  const c = clamp(cast, 0, 1);
  const wobble = Math.sin(time * 17) * 0.025 * clamp(charge, 0, 1) * c;
  const upper = lerp(0.08, 1.22, c) + wobble;
  const fore = lerp(0.24, 0.32, c) - wobble;
  return [upper, fore];
}
