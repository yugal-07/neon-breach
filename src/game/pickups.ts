import * as THREE from 'three';
import { resolveCircle } from './city';
import { WORLD } from './constants';
import { TAU } from './utils';

export type PickupKind = 'repair' | 'overdrive';

interface Pickup {
  group: THREE.Group;
  core: THREE.Mesh;
  ring: THREE.Mesh;
  ring2: THREE.Mesh;
  sprite: THREE.Sprite;
  spriteMat: THREE.SpriteMaterial;
  active: boolean;
  kind: PickupKind;
  life: number;
  phase: number;
  base: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
}

const MAX_PICKUPS = 6;
export const PICKUP_HEAL = 15;
export const PICKUP_LIFETIME = 18;

/** Repair nanite cores and overdrive power cores dropped by destroyed enemies. */
export class Pickups {
  private items: Pickup[] = [];
  private readonly repairCore: THREE.MeshBasicMaterial;
  private readonly overCore: THREE.MeshBasicMaterial;
  private readonly repairRing: THREE.MeshBasicMaterial;
  private readonly overRing: THREE.MeshBasicMaterial;

  constructor(scene: THREE.Scene, glowTex: THREE.Texture) {
    const coreGeo = new THREE.OctahedronGeometry(0.2, 0);
    const ringGeo = new THREE.TorusGeometry(0.33, 0.024, 8, 36);
    this.repairCore = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.repairCore.color.setRGB(0.32, 2.35, 0.85);
    this.overCore = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.overCore.color.setRGB(2.5, 1.4, 0.32);
    this.repairRing = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.repairRing.color.setRGB(0.75, 2.15, 0.55);
    this.overRing = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.overRing.color.setRGB(2.25, 0.55, 0.78);
    for (let i = 0; i < MAX_PICKUPS; i++) {
      const group = new THREE.Group();
      const core = new THREE.Mesh(coreGeo, this.repairCore);
      const ring = new THREE.Mesh(ringGeo, this.repairRing);
      const ring2 = new THREE.Mesh(ringGeo, this.repairRing);
      ring2.scale.setScalar(0.72);
      const spriteMat = new THREE.SpriteMaterial({
        map: glowTex,
        color: new THREE.Color(0.28, 1.75, 0.72),
        transparent: true,
        opacity: 0.55,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(spriteMat);
      sprite.scale.setScalar(1.7);
      group.add(sprite, core, ring, ring2);
      group.visible = false;
      scene.add(group);
      this.items.push({
        group,
        core,
        ring,
        ring2,
        sprite,
        spriteMat,
        active: false,
        kind: 'repair',
        life: 0,
        phase: i * 1.3,
        base: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
      });
    }
  }

  reset(): void {
    for (const p of this.items) {
      p.active = false;
      p.group.visible = false;
    }
  }

  forEachActive(cb: (x: number, z: number, kind: PickupKind) => void): void {
    for (const p of this.items) {
      if (p.active) cb(p.group.position.x, p.group.position.z, p.kind);
    }
  }

  hasActiveNear(x: number, z: number, radius: number): boolean {
    for (const p of this.items) {
      if (!p.active) continue;
      if (Math.hypot(p.group.position.x - x, p.group.position.z - z) <= radius) return true;
    }
    return false;
  }

  spawn(pos: THREE.Vector3, kind: PickupKind = 'repair'): void {
    const slot = this.items.find((p) => !p.active);
    if (!slot) return;
    slot.active = true;
    slot.kind = kind;
    slot.life = PICKUP_LIFETIME;
    slot.age = 0;
    const over = kind === 'overdrive';
    slot.core.material = over ? this.overCore : this.repairCore;
    slot.ring.material = over ? this.overRing : this.repairRing;
    slot.ring2.material = over ? this.overRing : this.repairRing;
    slot.spriteMat.color.setRGB(over ? 2.1 : 0.28, over ? 1.15 : 1.75, over ? 0.38 : 0.72);
    slot.core.scale.setScalar(over ? 1.15 : 1);
    slot.base.set(pos.x, Math.max(0, pos.y), pos.z);
    resolveCircle(slot.base, 0.7);
    slot.base.y = 0;
    slot.vel.set((Math.random() - 0.5) * 2.2, 3.6, (Math.random() - 0.5) * 2.2);
    slot.group.position.set(slot.base.x, 0.6, slot.base.z);
    slot.group.visible = true;
  }

  update(
    dt: number,
    elapsed: number,
    playerFeet: THREE.Vector3,
    onCollect: (kind: PickupKind) => void,
    magnetMul = 1,
  ): void {
    for (const p of this.items) {
      if (!p.active) continue;
      p.life -= dt;
      p.age += dt;
      if (p.life <= 0) {
        p.active = false;
        p.group.visible = false;
        continue;
      }

      // Short pop-out arc after dropping, then hover.
      const targetY = 1.0 + Math.sin(elapsed * 2.6 + p.phase) * 0.14;
      if (p.age < 0.55) {
        p.vel.y -= 12 * dt;
        p.group.position.x += p.vel.x * dt;
        p.group.position.z += p.vel.z * dt;
        p.group.position.y = Math.max(0.35, p.group.position.y + p.vel.y * dt);
      } else {
        p.group.position.y += (targetY - p.group.position.y) * Math.min(1, dt * 6);
        // keep inside the city bounds
        const lim = WORLD.HALF - 0.8;
        p.group.position.x = Math.max(-lim, Math.min(lim, p.group.position.x));
        p.group.position.z = Math.max(-lim, Math.min(lim, p.group.position.z));
        // Magnet toward the player when close
        const px = playerFeet.x;
        const py = playerFeet.y + 1.0;
        const pz = playerFeet.z;
        const dx = px - p.group.position.x;
        const dy = py - p.group.position.y;
        const dz = pz - p.group.position.z;
        const dist = Math.hypot(dx, dy, dz);
        if (dist < 1.25) {
          p.active = false;
          p.group.visible = false;
          onCollect(p.kind);
          continue;
        }
        const magnetR = 4.6 * magnetMul;
        if (dist < magnetR) {
          const pull = (1 - dist / magnetR) * 16 + 3;
          const k = Math.min(1, (pull * dt) / Math.max(dist, 0.001));
          p.group.position.x += dx * k;
          p.group.position.y += dy * k;
          p.group.position.z += dz * k;
        }
      }

      p.core.rotation.y = elapsed * 2.4 + p.phase;
      p.core.rotation.x = elapsed * 1.3;
      p.ring.rotation.set(Math.PI / 2 + Math.sin(elapsed * 1.7 + p.phase) * 0.5, elapsed * 1.8, 0);
      p.ring2.rotation.set(elapsed * -1.6, Math.PI / 2 + Math.cos(elapsed * 1.4 + p.phase) * 0.5, TAU * 0.1);
      const pulse = 1 + Math.sin(elapsed * 5 + p.phase) * 0.1;
      p.sprite.scale.setScalar(1.7 * pulse * (p.kind === 'overdrive' ? 1.2 : 1));
      // Blink when about to expire
      p.group.visible = p.life > 3.2 || Math.sin(elapsed * 22) > -0.2;
    }
  }
}
