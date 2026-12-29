import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { resolveCircle } from './city';
import { createOutlineMaterial } from './cel';
import { WORLD } from './constants';
import { terrainHeight } from './terrain';
import { TAU } from './utils';

export type PickupKind = 'repair' | 'overdrive';

interface Pickup {
  group: THREE.Group;
  core: THREE.Mesh;
  seal: THREE.Mesh;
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

/** Medicine (moss/teal) and Fury (vermilion/gold) omamori charms dropped by destroyed yokai. */
export class Pickups {
  private items: Pickup[] = [];
  private readonly repairCore: THREE.MeshBasicMaterial;
  private readonly overCore: THREE.MeshBasicMaterial;
  private readonly repairRing: THREE.MeshBasicMaterial;
  private readonly overRing: THREE.MeshBasicMaterial;

  constructor(scene: THREE.Scene, glowTex: THREE.Texture) {
    const coreGeo = new RoundedBoxGeometry(0.24, 0.3, 0.08, 3, 0.022);
    const labelGeo = new RoundedBoxGeometry(0.15, 0.18, 0.012, 2, 0.004);
    const ringGeo = new THREE.TorusGeometry(0.32, 0.018, 6, 32);
    const sealGeo = new THREE.TorusGeometry(0.046, 0.007, 6, 18);
    const inkMat = createOutlineMaterial(0.006);
    const washiMat = new THREE.MeshBasicMaterial({ color: 0xefe4c8 });
    const cordMat = new THREE.MeshBasicMaterial({ color: 0x1a1714 });
    // Woodblock pigments pushed into HDR linear (> 1.0) so the bloom pass catches them at night:
    // Medicine = teal pouch + moss seal, Fury = vermilion pouch + gold seal.
    this.repairCore = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.12, 1.45, 1.4) });
    this.overCore = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(3.4, 0.6, 0.24) });
    this.repairRing = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.45, 1.65, 0.3) });
    this.overRing = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(2.4, 1.45, 0.36) });
    const loopGeo = new THREE.TorusGeometry(0.036, 0.008, 6, 14);
    const knotGeo = new THREE.SphereGeometry(0.02, 8, 6);
    const cordGeo = new THREE.CylinderGeometry(0.006, 0.006, 0.09, 6);
    const tuftGeo = new THREE.CylinderGeometry(0.02, 0.008, 0.075, 7);
    for (let i = 0; i < MAX_PICKUPS; i++) {
      const group = new THREE.Group();
      const core = new THREE.Mesh(coreGeo, this.repairCore);
      const coreInk = new THREE.Mesh(coreGeo, inkMat);
      coreInk.userData.inkOutline = true;
      core.add(coreInk);
      // Folded washi labels front and back, brushed seal ring, sumi cord loop + tassel.
      for (const z of [0.043, -0.043]) {
        const label = new THREE.Mesh(labelGeo, washiMat);
        label.position.z = z;
        core.add(label);
      }
      const seal = new THREE.Mesh(sealGeo, this.repairRing);
      seal.position.z = 0.052;
      core.add(seal);
      const loop = new THREE.Mesh(loopGeo, cordMat);
      loop.position.set(0, 0.185, 0);
      core.add(loop);
      const knot = new THREE.Mesh(knotGeo, cordMat);
      knot.position.set(0, 0.15, 0.045);
      core.add(knot);
      const cord = new THREE.Mesh(cordGeo, cordMat);
      cord.position.set(0, -0.2, 0);
      core.add(cord);
      const tuft = new THREE.Mesh(tuftGeo, cordMat);
      tuft.position.set(0, -0.275, 0);
      core.add(tuft);
      const ring = new THREE.Mesh(ringGeo, this.repairRing);
      const ring2 = new THREE.Mesh(ringGeo, this.repairRing);
      ring2.scale.setScalar(0.72);
      const spriteMat = new THREE.SpriteMaterial({
        map: glowTex,
        color: new THREE.Color().setRGB(0.14, 1.55, 1.46),
        transparent: true,
        opacity: 0.32,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(spriteMat);
      sprite.scale.setScalar(2.15);
      group.add(sprite, core, ring, ring2);
      group.visible = false;
      scene.add(group);
      this.items.push({
        group,
        core,
        seal,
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
    slot.seal.material = over ? this.overRing : this.repairRing;
    slot.ring.material = over ? this.overRing : this.repairRing;
    slot.ring2.material = over ? this.overRing : this.repairRing;
    if (over) slot.spriteMat.color.setRGB(3.4, 0.68, 0.28);
    else slot.spriteMat.color.setRGB(0.14, 1.55, 1.46);
    slot.core.scale.setScalar(over ? 1.15 : 1);
    slot.base.set(pos.x, Math.max(0, pos.y), pos.z);
    resolveCircle(slot.base, 0.7);
    const gy = terrainHeight(slot.base.x, slot.base.z);
    slot.base.y = gy;
    slot.vel.set((Math.random() - 0.5) * 2.2, 3.6, (Math.random() - 0.5) * 2.2);
    slot.group.position.set(slot.base.x, gy + 0.6, slot.base.z);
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
      const pgy = terrainHeight(p.group.position.x, p.group.position.z);
      const targetY = pgy + 1.0 + Math.sin(elapsed * 2.6 + p.phase) * 0.14;
      if (p.age < 0.55) {
        p.vel.y -= 12 * dt;
        p.group.position.x += p.vel.x * dt;
        p.group.position.z += p.vel.z * dt;
        p.group.position.y = Math.max(pgy + 0.35, p.group.position.y + p.vel.y * dt);
      } else {
        p.group.position.y += (targetY - p.group.position.y) * Math.min(1, dt * 6);
        // keep inside the city bounds
        const lim = WORLD.HALF - 0.8;
        p.group.position.x = Math.max(-lim, Math.min(lim, p.group.position.x));
        p.group.position.z = Math.max(-lim, Math.min(lim, p.group.position.z));
        // Magnet toward the player when close
        const px = playerFeet.x;
        const pz = playerFeet.z;
        const py = terrainHeight(px, pz) + playerFeet.y + 1.0;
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
      p.sprite.scale.setScalar(2.15 * pulse * (p.kind === 'overdrive' ? 1.16 : 1));
      p.spriteMat.opacity = 0.3 + 0.12 * pulse;
      // Blink when about to expire
      p.group.visible = p.life > 3.2 || Math.sin(elapsed * 22) > -0.2;
    }
  }
}
