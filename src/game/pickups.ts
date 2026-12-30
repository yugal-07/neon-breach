import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { resolveCircle } from './city';
import { createOutlineMaterial } from './cel';
import { AMMO_PICKUP_BLINK, AMMO_PICKUP_CAP, AMMO_PICKUP_LIFETIME, WORLD } from './constants';
import { walkHeight } from './terrain';
import { TAU } from './utils';

export type PickupKind = 'repair' | 'overdrive' | 'ammo-ink' | 'ammo-powder' | 'ammo-arrow';
export type AmmoPickupKind = 'ammo-ink' | 'ammo-powder' | 'ammo-arrow';

interface Pickup {
  group: THREE.Group;
  spin: THREE.Object3D;
  ring: THREE.Mesh;
  ring2: THREE.Mesh;
  sprite: THREE.Sprite;
  spriteMat: THREE.SpriteMaterial;
  active: boolean;
  kind: PickupKind;
  life: number;
  maxLife: number;
  phase: number;
  base: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  scale: number;
}

const MAX_CHARMS = 6;
export const PICKUP_HEAL = 15;
export const PICKUP_LIFETIME = 18;

const isAmmoKind = (kind: PickupKind): kind is AmmoPickupKind => kind.startsWith('ammo-');

/** Medicine/Fury omamori charms plus a separate 10-slot pool of ammo drops. */
export class Pickups {
  private charms: Pickup[] = [];
  private ammo: Pickup[] = [];
  private readonly repairCore: THREE.MeshBasicMaterial;
  private readonly overCore: THREE.MeshBasicMaterial;
  private readonly repairRing: THREE.MeshBasicMaterial;
  private readonly overRing: THREE.MeshBasicMaterial;
  private readonly ammoRing: Record<AmmoPickupKind, THREE.MeshBasicMaterial>;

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

    const makeBase = (phase: number): { group: Pickup['group']; ring: Pickup['ring']; ring2: Pickup['ring2']; sprite: Pickup['sprite']; spriteMat: THREE.SpriteMaterial } => {
      const group = new THREE.Group();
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
      group.add(ring, ring2, sprite);
      scene.add(group);
      group.visible = false;
      return { group, ring, ring2, sprite, spriteMat };
    };

    for (let i = 0; i < MAX_CHARMS; i++) {
      const base = makeBase(i * 1.3);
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
      base.group.add(core);
      this.charms.push({
        ...base,
        spin: core,
        active: false,
        kind: 'repair',
        life: 0,
        maxLife: PICKUP_LIFETIME,
        phase: i * 1.3,
        base: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        scale: 1,
      });
    }

    // Ammo drops: distinct silhouette and colour per type. Ink = squat bottle, powder = tied pouch,
    // arrows = bound quiver bundle with red fletching. Two meshes draw for each visible drop.
    const inkBody = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.1, 1.05, 1.25) });
    const inkCap = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(2.2, 1.2, 0.35) });
    const powderBody = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(2.5, 0.72, 0.2) });
    const powderTie = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(1.8, 1.5, 0.85) });
    const arrowBody = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(1.55, 1.35, 0.95) });
    const arrowFletch = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(2.5, 0.5, 0.3) });
    this.ammoRing = {
      'ammo-ink': new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.28, 1.55, 2.0) }),
      'ammo-powder': new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(2.3, 1.25, 0.32) }),
      'ammo-arrow': new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(2.3, 0.55, 0.35) }),
    };
    const inkBottleGeo = new THREE.CylinderGeometry(0.085, 0.105, 0.22, 12);
    const inkNeckGeo = new THREE.CylinderGeometry(0.045, 0.055, 0.075, 10);
    const pouchGeo = new THREE.SphereGeometry(0.135, 12, 9);
    const pouchTieGeo = new THREE.CylinderGeometry(0.035, 0.06, 0.085, 8);
    const arrowShaftGeo = new THREE.CylinderGeometry(0.028, 0.032, 0.36, 8);
    const arrowFeatherGeo = new THREE.BoxGeometry(0.1, 0.12, 0.045);

    for (let i = 0; i < AMMO_PICKUP_CAP; i++) {
      const base = makeBase(i * 1.3 + 0.5);
      const variants: Partial<Record<AmmoPickupKind, THREE.Group>> = {};

      const ink = new THREE.Group();
      const bottle = new THREE.Mesh(inkBottleGeo, inkBody);
      const inkCapMesh = new THREE.Mesh(inkNeckGeo, inkCap);
      inkCapMesh.position.y = 0.145;
      ink.add(bottle, inkCapMesh);
      variants['ammo-ink'] = ink;

      const powder = new THREE.Group();
      const pouch = new THREE.Mesh(pouchGeo, powderBody);
      pouch.scale.set(0.95, 1.1, 0.9);
      const tie = new THREE.Mesh(pouchTieGeo, powderTie);
      tie.position.y = 0.155;
      powder.add(pouch, tie);
      variants['ammo-powder'] = powder;

      const arrow = new THREE.Group();
      const bundle = new THREE.Mesh(arrowShaftGeo, arrowBody);
      const feather = new THREE.Mesh(arrowFeatherGeo, arrowFletch);
      feather.position.set(0.025, 0.14, 0);
      feather.rotation.z = -0.28;
      arrow.add(bundle, feather);
      variants['ammo-arrow'] = arrow;

      for (const v of Object.values(variants)) if (v) base.group.add(v);
      this.ammo.push({
        ...base,
        spin: ink,
        active: false,
        kind: 'ammo-ink',
        life: 0,
        maxLife: AMMO_PICKUP_LIFETIME,
        phase: i * 1.3 + 0.5,
        base: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        scale: 1,
      });
      // Keep the variant lookup on the item without an extra map per frame.
      (this.ammo[i] as Pickup & { variants?: Partial<Record<AmmoPickupKind, THREE.Group>> }).variants = variants;
    }
  }

  private all(): Pickup[] {
    return this.charms.concat(this.ammo);
  }

  reset(): void {
    for (const p of this.all()) {
      p.active = false;
      p.group.visible = false;
    }
  }

  forEachActive(cb: (x: number, z: number, kind: PickupKind) => void): void {
    for (const p of this.all()) {
      if (p.active) cb(p.group.position.x, p.group.position.z, p.kind);
    }
  }

  hasActiveNear(x: number, z: number, radius: number): boolean {
    for (const p of this.all()) {
      if (!p.active) continue;
      if (Math.hypot(p.group.position.x - x, p.group.position.z - z) <= radius) return true;
    }
    return false;
  }

  spawn(pos: THREE.Vector3, kind: PickupKind = 'repair'): void {
    const ammo = isAmmoKind(kind);
    const pool = ammo ? this.ammo : this.charms;
    let slot = pool.find((p) => !p.active);
    if (!slot) {
      if (!ammo) return;
      // Ammo pool is full: replace the oldest drop.
      slot = pool.reduce((oldest, p) => (p.age > oldest.age ? p : oldest), pool[0]!);
    }
    slot.active = true;
    slot.kind = kind;
    slot.maxLife = ammo ? AMMO_PICKUP_LIFETIME : PICKUP_LIFETIME;
    slot.life = slot.maxLife;
    slot.age = 0;
    if (ammo) {
      const variants = (slot as Pickup & { variants?: Partial<Record<AmmoPickupKind, THREE.Group>> }).variants;
      if (variants) {
        for (const [k, v] of Object.entries(variants)) if (v) v.visible = k === kind;
        slot.spin = variants[kind] ?? slot.spin;
      }
      slot.ring.material = this.ammoRing[kind as AmmoPickupKind];
      slot.ring2.material = this.ammoRing[kind as AmmoPickupKind];
      slot.scale = 1;
      const glow =
        kind === 'ammo-ink'
          ? [0.14, 1.5, 3.0]
          : kind === 'ammo-powder'
            ? [3.2, 1.0, 0.3]
            : [2.6, 0.72, 0.4];
      slot.spriteMat.color.setRGB(glow[0]!, glow[1]!, glow[2]!);
    } else {
      const over = kind === 'overdrive';
      const core = slot.spin as THREE.Mesh;
      core.material = over ? this.overCore : this.repairCore;
      const seal = core.children.find((c) => (c as THREE.Mesh).geometry instanceof THREE.TorusGeometry && (c as THREE.Mesh).geometry !== (slot.ring as THREE.Mesh).geometry);
      if (seal) (seal as THREE.Mesh).material = over ? this.overRing : this.repairRing;
      slot.ring.material = over ? this.overRing : this.repairRing;
      slot.ring2.material = over ? this.overRing : this.repairRing;
      if (over) slot.spriteMat.color.setRGB(3.4, 0.68, 0.28);
      else slot.spriteMat.color.setRGB(0.14, 1.55, 1.46);
      slot.scale = over ? 1.15 : 1;
      core.scale.setScalar(slot.scale);
    }
    slot.spin.visible = true;
    slot.base.set(pos.x, Math.max(0, pos.y), pos.z);
    resolveCircle(slot.base, 0.7);
    const gy = walkHeight(slot.base.x, slot.base.z);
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
    canCollect?: (kind: PickupKind) => boolean,
  ): void {
    const px = playerFeet.x;
    const pz = playerFeet.z;
    const py = walkHeight(px, pz) + playerFeet.y + 1.0;
    for (const p of this.all()) {
      if (!p.active) continue;
      p.life -= dt;
      p.age += dt;
      if (p.life <= 0) {
        p.active = false;
        p.group.visible = false;
        continue;
      }
      const collectible = !canCollect || canCollect(p.kind);

      // Short pop-out arc after dropping, then hover.
      const pgy = walkHeight(p.group.position.x, p.group.position.z);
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
        if (collectible) {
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
      }

      p.spin.rotation.y = elapsed * 2.4 + p.phase;
      p.spin.rotation.x = isAmmoKind(p.kind) ? Math.sin(elapsed * 1.4 + p.phase) * 0.15 : elapsed * 1.3;
      p.ring.rotation.set(Math.PI / 2 + Math.sin(elapsed * 1.7 + p.phase) * 0.5, elapsed * 1.8, 0);
      p.ring2.rotation.set(elapsed * -1.6, Math.PI / 2 + Math.cos(elapsed * 1.4 + p.phase) * 0.5, TAU * 0.1);
      const pulse = 1 + Math.sin(elapsed * 5 + p.phase) * 0.1;
      p.sprite.scale.setScalar(2.15 * pulse * (p.kind === 'overdrive' ? 1.16 : isAmmoKind(p.kind) ? 0.86 : 1));
      p.spriteMat.opacity = 0.3 + 0.12 * pulse;
      // Blink when about to expire: ammo for its last 5 seconds, charms for their last ~3.
      const blink = isAmmoKind(p.kind) ? AMMO_PICKUP_BLINK : 3.2;
      p.group.visible = p.life > blink || Math.sin(elapsed * 22) > -0.2;
    }
  }
}
