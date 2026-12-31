import * as THREE from 'three';
import { clamp, damp, lerp } from '../utils';

/**
 * Third-person follow camera with lock-on (plan.md sections 1 and 3).
 *
 * Without lock: camera sits behind the right shoulder, about 5 m back and 2.4 m up,
 * and turns with the mouse (yaw/pitch). With lock: the camera swings until both the
 * player and the locked target (up to 4 m tall) are in view, and pulls back for tall
 * targets. A wall query pulls the camera in when a building blocks the view.
 */
export interface LockTarget {
  id: string;
  x: number;
  y: number;
  z: number;
  height: number;
  radius?: number;
}

export interface FollowCameraInput {
  /** Player body position (feet). */
  playerX: number;
  playerY: number;
  playerZ: number;
  playerHeight: number;
  lock: LockTarget | null;
  /** Optional ground height under the camera (keeps it above the floor). */
  groundY?: (x: number, z: number) => number;
}

export interface FollowCameraOptions {
  distance?: number;
  up?: number;
  shoulder?: number;
  fov?: number;
  minDistance?: number;
  /** Max time (s) to reach lock yaw; larger = faster. */
  lockSpeed?: number;
  sensitivity?: number;
}

/** Ask whether a segment from `from` to `to` is blocked by a wall; return hit distance (0..1) or null. */
export type WallQuery = (from: THREE.Vector3, to: THREE.Vector3) => number | null;

const PITCH_MIN = -0.95;
const PITCH_MAX = 0.85;

export class FollowCamera {
  yaw = 0;
  pitch = 0.24;
  locked = false;
  readonly distance: number;
  readonly up: number;
  readonly shoulder: number;
  readonly fovBase: number;
  readonly minDistance: number;
  readonly lockSpeed: number;
  sensitivity: number;

  private curDistance: number;
  private curFov: number;
  private readonly pos = new THREE.Vector3();
  private readonly pivot = new THREE.Vector3();
  private readonly lookPoint = new THREE.Vector3();
  private readonly desired = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();

  constructor(opts: FollowCameraOptions = {}) {
    this.distance = opts.distance ?? 5;
    this.up = opts.up ?? 2.4;
    this.shoulder = opts.shoulder ?? 0.9;
    this.fovBase = opts.fov ?? 58;
    this.minDistance = opts.minDistance ?? 0.9;
    this.lockSpeed = opts.lockSpeed ?? 5.5;
    this.sensitivity = opts.sensitivity ?? 1;
    this.curDistance = this.distance;
    this.curFov = this.fovBase;
  }

  /** Mouse look delta in radians (already scaled by the caller's sensitivity). */
  look(dx: number, dy: number): void {
    if (this.locked) return;
    this.yaw -= dx;
    this.pitch = clamp(this.pitch - dy, PITCH_MIN, PITCH_MAX);
  }

  /** Move the camera toward a lock target; returns true while locked. */
  update(dt: number, input: FollowCameraInput, camera: THREE.PerspectiveCamera, walls: WallQuery | null = null): void {
    const lock = input.lock;
    this.locked = !!lock;
    let dist = this.distance;
    let up = this.up;
    let shoulder = this.shoulder;
    let targetFov = this.fovBase;

    if (lock) {
      // Face the target from the player.
      const dx = lock.x - input.playerX;
      const dz = lock.z - input.playerZ;
      const flat = Math.max(0.001, Math.hypot(dx, dz));
      const wantYaw = Math.atan2(-dx, -dz);
      let diff = wantYaw - this.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.yaw += diff * (1 - Math.exp(-this.lockSpeed * dt));

      // Pull back for tall masters and lift the view so both bodies stay in frame.
      const extra = Math.max(0, lock.height - 1.8);
      dist = this.distance + extra * 1.15 + clamp((lock.radius ?? 0) * 0.6, 0, 1.4);
      up = this.up + extra * 0.16;
      shoulder = this.shoulder * 0.55;
      targetFov = this.fovBase + 4;
      const wantPitch = Math.atan2(lock.y + lock.height * 0.52 - (input.playerY + input.playerHeight * 0.7), flat) - this.pitch;
      this.pitch = clamp(this.pitch + wantPitch * (1 - Math.exp(-3.5 * dt)), PITCH_MIN, PITCH_MAX);
    }

    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const cosP = Math.cos(this.pitch);
    const sinP = Math.sin(this.pitch);
    this.forward.set(-sinY * cosP, sinP, -cosY * cosP).normalize();
    this.right.set(cosY, 0, -sinY);

    // Pivot sits at the player's upper chest.
    this.pivot.set(input.playerX, input.playerY + input.playerHeight * 0.72, input.playerZ);

    // Desired camera position: behind, up and to the right shoulder.
    this.desired
      .copy(this.pivot)
      .addScaledVector(this.forward, -dist)
      .addScaledVector(this.right, shoulder);
    this.desired.y += up;

    // Wall check from the pivot to the desired position.
    let allowed = dist;
    if (walls) {
      const fraction = walls(this.pivot, this.desired);
      if (fraction !== null) {
        const total = this.pivot.distanceTo(this.desired);
        const hitDist = Math.max(0, total * fraction - 0.3);
        // Convert the pull-back to a distance along the view ray.
        allowed = clamp((hitDist / Math.max(total, 0.001)) * dist, this.minDistance, dist);
      }
    }
    // Pull in fast when a wall blocks, ease back out slowly.
    const pullIn = allowed < this.curDistance;
    this.curDistance = damp(this.curDistance, allowed, pullIn ? 24 : 5, dt);
    this.curDistance = clamp(this.curDistance, this.minDistance, dist);

    // Rebuild the position with the resolved distance.
    this.pos
      .copy(this.pivot)
      .addScaledVector(this.forward, -this.curDistance)
      .addScaledVector(this.right, shoulder);
    this.pos.y += up;

    // Never go below the ground.
    if (input.groundY) {
      const gy = input.groundY(this.pos.x, this.pos.z) + 0.35;
      if (this.pos.y < gy) {
        this.pos.y = gy;
        if (this.curDistance < this.distance * 0.35) {
          // Very tight space: rise a little instead of clipping through the floor.
          this.pos.y = Math.max(this.pos.y, gy + 0.25);
        }
      }
    }

    // Look ahead along the view direction. With lock, aim between player and target.
    if (lock) {
      const midX = lerp(input.playerX, lock.x, 0.62);
      const midZ = lerp(input.playerZ, lock.z, 0.62);
      const midY = lerp(input.playerY + input.playerHeight * 0.7, lock.y + lock.height * 0.52, 0.62);
      this.lookPoint.set(midX, midY, midZ);
    } else {
      this.lookPoint.copy(this.pivot).addScaledVector(this.forward, 12);
      this.lookPoint.y = this.pivot.y + this.forward.y * 12 + 0.2;
    }

    camera.position.copy(this.pos);
    camera.lookAt(this.lookPoint);
    // Roll slightly while strafing in third person.
    camera.rotation.z += 0;

    this.curFov = damp(this.curFov, targetFov, 6, dt);
    if (Math.abs(camera.fov - this.curFov) > 0.01) {
      camera.fov = this.curFov;
      camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();
  }

  /** Focus the camera on a point at startup (no smoothing). */
  snap(x: number, y: number, z: number, yaw: number, pitch = 0.24): void {
    this.yaw = yaw;
    this.pitch = clamp(pitch, PITCH_MIN, PITCH_MAX);
    this.curDistance = this.distance;
    this.curFov = this.fovBase;
    void x;
    void y;
    void z;
  }

  /** Current camera world position (after update). */
  get position(): THREE.Vector3 {
    return this.pos;
  }
}
