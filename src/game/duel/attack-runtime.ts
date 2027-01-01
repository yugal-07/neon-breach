import * as THREE from 'three';
import {
  effectiveQuality,
  QUALITY_KEY,
  type QualityName,
  type QualitySettings,
} from '../constants';
import { raycastCity } from '../city';
import { LaserVfx } from '../laserVfx';
import { walkHeight } from '../terrain';
import { createGlowTexture } from '../textures';
import { clamp } from '../utils';
import {
  duelAttack,
  duelAttackDamage,
  inCone,
  inRadial,
  inTunnel,
  type DuelAttackDef,
  type DuelAttackSlot,
  type ElementId,
} from './powers';

/**
 * Duel-side runtime for the elemental attack sets. Reuses the campaign's pooled
 * `LaserVfx` (QuadFxLayer / RibbonLayer) so the arena reads like the campaign:
 * the same wind cyclone, vortex orb + dome, gale tunnel, flame whip, hovering
 * sun, fire ring and generic beam/area signatures, with the delayed entities
 * (orb, sun, disc, rock) pooled per slot. No per-cast meshes or materials.
 */

export interface AttackTarget {
  id: string;
  x: number;
  z: number;
  radius: number;
  /** Body height in metres (hit point / projectile test height). */
  height: number;
}

export interface AttackCast {
  ownerId: string;
  side: 'player' | 'master';
  element: ElementId;
  slot: DuelAttackSlot;
  x: number;
  z: number;
  yaw: number;
  /** Unit horizontal direction the attack travels. */
  dirX: number;
  dirZ: number;
  /** Distance from the caster to the aimed point (clamped to the attack range). */
  aimDist: number;
  damageMul: number;
  height: number;
}

export type AttackCue = 'orb-blast' | 'sun-column' | 'sun-blast' | 'ring-shatter' | 'rock-impact' | 'spikes' | 'slide';

export interface AttackRuntimeHost {
  /** Living targets for the owner (masters + dummy for the player, the player for a master). */
  targets(ownerId: string): AttackTarget[];
  /** One target hit by an attack; the duel applies damage, status and hit feedback. */
  onHit(
    cast: AttackCast,
    def: DuelAttackDef,
    target: AttackTarget,
    damage: number,
    pushX: number,
    pushZ: number,
  ): void;
  /** Delayed cue (explosion, column, shatter) for audio / camera shake. */
  onCue?(cue: AttackCue, cast: AttackCast, def: DuelAttackDef, x: number, z: number): void;
}

type ShotShape = 'orb' | 'disc' | 'rock';

interface Shot {
  active: boolean;
  shape: ShotShape;
  cast: AttackCast | null;
  def: DuelAttackDef | null;
  x: number;
  y: number;
  z: number;
  dx: number;
  dz: number;
  vy: number;
  gravity: number;
  speed: number;
  range: number;
  radius: number;
  damage: number;
  travelled: number;
  trailT: number;
  hitIds: string[];
}

interface Sun {
  active: boolean;
  cast: AttackCast | null;
  def: DuelAttackDef | null;
  x: number;
  z: number;
  radius: number;
  damage: number;
  t: number;
  column: boolean;
}

/** Pooled shots per shape: one orb/rock per caster and a handful of rings is plenty. */
const MAX_SHOTS = 8;

function readQuality(): QualitySettings {
  let name: QualityName = 'high';
  try {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(QUALITY_KEY) : null;
    if (saved === 'ultra' || saved === 'high' || saved === 'turbo') name = saved;
  } catch {
    /* storage unavailable — default tier */
  }
  return effectiveQuality(name, false);
}

export class DuelAttackRuntime {
  private readonly host: AttackRuntimeHost;
  private readonly vfx: LaserVfx;
  private readonly glowTex: THREE.Texture;
  private readonly ownsGlowTex: boolean;
  private readonly shots: Shot[] = [];
  private readonly suns: Sun[] = [];
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpC = new THREE.Vector3();

  constructor(scene: THREE.Scene, host: AttackRuntimeHost, glowTex?: THREE.Texture) {
    this.host = host;
    this.ownsGlowTex = !glowTex;
    this.glowTex = glowTex ?? createGlowTexture();
    this.vfx = new LaserVfx(scene, this.glowTex);
    this.vfx.setQuality(readQuality());
    for (let i = 0; i < MAX_SHOTS; i++) {
      this.shots.push({
        active: false,
        shape: 'orb',
        cast: null,
        def: null,
        x: 0,
        y: 0,
        z: 0,
        dx: 0,
        dz: -1,
        vy: 0,
        gravity: 0,
        speed: 0,
        range: 0,
        radius: 0,
        damage: 0,
        travelled: 0,
        trailT: 0,
        hitIds: [],
      });
    }
    for (let i = 0; i < 4; i++) {
      this.suns.push({ active: false, cast: null, def: null, x: 0, z: 0, radius: 1, damage: 0, t: 0, column: false });
    }
  }

  /** Gate the pooled VFX density to the active quality tier (same tiers as the campaign). */
  setQuality(q: QualitySettings): void {
    this.vfx.setQuality(q);
  }

  clear(): void {
    for (const s of this.shots) {
      s.active = false;
      s.cast = null;
      s.def = null;
      s.hitIds.length = 0;
    }
    for (const sun of this.suns) {
      sun.active = false;
      sun.cast = null;
      sun.def = null;
    }
    this.vfx.clear();
  }

  dispose(): void {
    this.clear();
    this.vfx.dispose();
    if (this.ownsGlowTex) this.glowTex.dispose();
  }

  /** Fire one attack from the duel attack set. Returns false for void / unknown attacks. */
  cast(c: AttackCast): boolean {
    const def = duelAttack(c.element, c.slot);
    if (!def) return false;
    const gy = walkHeight(c.x, c.z);
    const dirLen = Math.hypot(c.dirX, c.dirZ);
    const dx = dirLen > 1e-6 ? c.dirX / dirLen : -Math.sin(c.yaw);
    const dz = dirLen > 1e-6 ? c.dirZ / dirLen : -Math.cos(c.yaw);
    const handX = c.x - Math.sin(c.yaw) * 0.45;
    const handY = gy + c.height * 0.62;
    const handZ = c.z - Math.cos(c.yaw) * 0.45;
    const damage = duelAttackDamage(def, c.side) * c.damageMul;
    this.vfx.castPulse(def.element, this.tmpA.set(handX, handY, handZ), def.heavy);

    switch (def.shape) {
      case 'cyclone':
        this.castCyclone(c, def, damage);
        break;
      case 'whip':
        this.castWhip(c, def, damage, dx, dz, handX, handY, handZ);
        break;
      case 'arc':
        this.castArc(c, def, damage, dx, dz, handX, handY, handZ);
        break;
      case 'tunnel':
        this.castTunnel(c, def, damage, dx, dz, gy);
        break;
      case 'orb':
        this.castOrb(c, def, damage, dx, dz, handX, handY, handZ);
        break;
      case 'sun':
        this.castSun(c, def, damage, dx, dz);
        break;
      case 'disc':
        this.castDisc(c, def, damage, dx, dz, gy);
        break;
      case 'rock':
        this.castRock(c, def, damage, dx, dz, handX, handY, handZ);
        break;
      case 'spikes':
        this.castSpikes(c, def, damage, dx, dz, handX, handY, handZ);
        break;
      case 'pillar':
        this.castPillar(c, def, damage, dx, dz);
        break;
      case 'slide':
        this.castSlide(c, def, dx, dz, gy);
        break;
    }
    return true;
  }

  update(dt: number, camera: THREE.PerspectiveCamera): void {
    const step = Math.max(0, dt);
    if (step > 0) {
      for (const s of this.shots) if (s.active) this.stepShot(s, step);
      for (const sun of this.suns) if (sun.active) this.stepSun(sun, step);
    }
    this.vfx.update(step, camera);
  }

  // ------------------------------------------------------------------ instant attacks

  private castCyclone(c: AttackCast, def: DuelAttackDef, damage: number): void {
    const gy = walkHeight(c.x, c.z);
    for (const t of this.host.targets(c.ownerId)) {
      if (!inRadial(c.x, c.z, def.range, t.x, t.z, t.radius)) continue;
      const pdx = t.x - c.x;
      const pdz = t.z - c.z;
      const pl = Math.hypot(pdx, pdz) || 1;
      this.host.onHit(c, def, t, damage, pdx / pl, pdz / pl);
    }
    this.vfx.windCyclone(c.x, gy, c.z, def.range);
  }

  private castWhip(
    c: AttackCast,
    def: DuelAttackDef,
    damage: number,
    dx: number,
    dz: number,
    handX: number,
    handY: number,
    handZ: number,
  ): void {
    let nearest: AttackTarget | null = null;
    let best = Infinity;
    for (const t of this.host.targets(c.ownerId)) {
      if (!inCone(c.x, c.z, dx, dz, def.range, def.arcDeg, t.x, t.z, t.radius)) continue;
      const d = Math.hypot(t.x - c.x, t.z - c.z);
      if (d < best) {
        best = d;
        nearest = t;
      }
      const pdx = t.x - c.x;
      const pdz = t.z - c.z;
      const pl = Math.hypot(pdx, pdz) || 1;
      this.host.onHit(c, def, t, damage, pdx / pl, pdz / pl);
    }
    let ex: number;
    let ey: number;
    let ez: number;
    if (nearest) {
      const gy = walkHeight(nearest.x, nearest.z);
      ex = nearest.x;
      ey = gy + Math.min(1.5, nearest.height * 0.55);
      ez = nearest.z;
    } else {
      const reach = this.wallDist(c.x, c.z, dx, dz, def.range * 0.8);
      ex = c.x + dx * reach;
      ez = c.z + dz * reach;
      ey = walkHeight(ex, ez) + 1.05;
    }
    this.vfx.fireWhip(handX, handY, handZ, ex, ey, ez);
  }

  private castArc(
    c: AttackCast,
    def: DuelAttackDef,
    damage: number,
    dx: number,
    dz: number,
    handX: number,
    handY: number,
    handZ: number,
  ): void {
    let nearest: AttackTarget | null = null;
    let best = Infinity;
    let hits = 0;
    for (const t of this.host.targets(c.ownerId)) {
      if (!inCone(c.x, c.z, dx, dz, def.range, def.arcDeg, t.x, t.z, t.radius)) continue;
      hits++;
      const d = Math.hypot(t.x - c.x, t.z - c.z);
      if (d < best) {
        best = d;
        nearest = t;
      }
      this.host.onHit(c, def, t, damage, dx, dz);
    }
    let ex: number;
    let ey: number;
    let ez: number;
    if (nearest) {
      ex = nearest.x;
      ey = walkHeight(nearest.x, nearest.z) + Math.min(1.5, nearest.height * 0.55);
      ez = nearest.z;
    } else {
      const reach = this.wallDist(c.x, c.z, dx, dz, def.range * 0.85);
      ex = c.x + dx * reach;
      ez = c.z + dz * reach;
      ey = walkHeight(ex, ez) + 1.0;
    }
    const from = this.tmpA.set(handX, handY, handZ);
    const to = this.tmpB.set(ex, ey, ez);
    this.vfx.beam('water', from, to, { heavy: def.heavy, width: def.heavy ? 1.4 : 0.9 });
    if (hits === 0) this.vfx.impact('water', to, { heavy: def.heavy, radius: def.heavy ? 1.2 : 0.6 });
    if (def.heavy) {
      const gx = c.x + dx * def.range * 0.5;
      const gz = c.z + dz * def.range * 0.5;
      this.vfx.shockwave('water', gx, gz, 4.6, true);
      this.vfx.groundGlyph('water', gx, gz, 3.0, 1.35);
    }
  }

  private castTunnel(c: AttackCast, def: DuelAttackDef, damage: number, dx: number, dz: number, gy: number): void {
    const reach = this.wallDist(c.x, c.z, dx, dz, def.range);
    for (const t of this.host.targets(c.ownerId)) {
      if (!inTunnel(c.x, c.z, dx, dz, reach, def.radius, t.x, t.z, t.radius)) continue;
      this.host.onHit(c, def, t, damage, dx, dz);
    }
    this.vfx.windTunnel(c.x, gy + c.height * 0.62, c.z, dx, 0, dz, reach, def.radius);
  }

  private castSpikes(
    c: AttackCast,
    def: DuelAttackDef,
    damage: number,
    dx: number,
    dz: number,
    handX: number,
    handY: number,
    handZ: number,
  ): void {
    const dist = clamp(c.aimDist, 1.2, def.range);
    const tx = c.x + dx * dist;
    const tz = c.z + dz * dist;
    for (const t of this.host.targets(c.ownerId)) {
      if (!inRadial(tx, tz, def.radius, t.x, t.z, t.radius)) continue;
      const pdx = t.x - tx;
      const pdz = t.z - tz;
      const pl = Math.hypot(pdx, pdz) || 1;
      this.host.onHit(c, def, t, damage, pdx / pl, pdz / pl);
    }
    const gy = walkHeight(tx, tz);
    const hand = this.tmpA.set(handX, handY, handZ);
    const target = this.tmpB.set(tx, gy + 0.3, tz);
    this.vfx.beam('earth', hand, target, { heavy: true, width: 1.4 });
    this.vfx.impact('earth', this.tmpC.set(tx, gy + 0.1, tz), { heavy: true, radius: 1.8 });
    this.vfx.shockwave('earth', tx, tz, def.radius * 2.1, true);
    this.vfx.groundGlyph('earth', tx, tz, def.radius * 1.15, 1.9);
    this.host.onCue?.('spikes', c, def, tx, tz);
  }

  private castPillar(c: AttackCast, def: DuelAttackDef, damage: number, dx: number, dz: number): void {
    const tx = c.x + dx * def.range;
    const tz = c.z + dz * def.range;
    for (const t of this.host.targets(c.ownerId)) {
      if (!inRadial(tx, tz, def.radius + 0.9, t.x, t.z, t.radius)) continue;
      const pdx = t.x - tx;
      const pdz = t.z - tz;
      const pl = Math.hypot(pdx, pdz) || 1;
      this.host.onHit(c, def, t, damage, pdx / pl, pdz / pl);
    }
    const gy = walkHeight(tx, tz);
    this.vfx.impact('earth', this.tmpA.set(tx, gy + 0.4, tz), { heavy: true, radius: 1.4 });
    this.vfx.shockwave('earth', tx, tz, def.radius * 3.2, true);
    this.vfx.groundGlyph('earth', tx, tz, def.radius * 2.4, 1.6);
  }

  private castSlide(c: AttackCast, def: DuelAttackDef, dx: number, dz: number, gy: number): void {
    const reach = def.speed * def.duration;
    const tx = c.x + dx * reach;
    const tz = c.z + dz * reach;
    const from = this.tmpA.set(c.x, gy + 0.2, c.z);
    const to = this.tmpB.set(tx, walkHeight(tx, tz) + 0.25, tz);
    this.vfx.trail('water', from, to, { heavy: false });
    this.vfx.shockwave('water', c.x, c.z, 2.6, true);
    this.vfx.groundGlyph('water', c.x, c.z, 2.0, 1.2);
    this.host.onCue?.('slide', c, def, tx, tz);
  }

  // ------------------------------------------------------------------ delayed attacks

  private castOrb(
    c: AttackCast,
    def: DuelAttackDef,
    damage: number,
    dx: number,
    dz: number,
    handX: number,
    handY: number,
    handZ: number,
  ): void {
    const s = this.takeShot();
    s.active = true;
    s.shape = 'orb';
    s.cast = c;
    s.def = def;
    s.x = handX + dx * 0.5;
    s.y = handY;
    s.z = handZ + dz * 0.5;
    s.dx = dx;
    s.dz = dz;
    s.vy = 0;
    s.gravity = 0;
    s.speed = def.speed;
    s.range = def.range;
    s.radius = def.radius;
    s.damage = damage;
    s.travelled = 0;
    s.trailT = 0;
    s.hitIds.length = 0;
    this.vfx.windOrbCharge(handX, handY, handZ, 0.5);
    this.vfx.windOrbLaunch(s.x, s.y, s.z, dx, 0, dz, def.speed, def.range / def.speed + 0.12, 0.35);
  }

  private castSun(c: AttackCast, def: DuelAttackDef, damage: number, dx: number, dz: number): void {
    const dist = clamp(c.aimDist, 1.5, def.range);
    const sx = c.x + dx * dist;
    const sz = c.z + dz * dist;
    const sun = this.takeSun();
    sun.active = true;
    sun.cast = c;
    sun.def = def;
    sun.x = sx;
    sun.z = sz;
    sun.radius = def.radius;
    sun.damage = damage;
    sun.t = 0;
    sun.column = false;
    this.vfx.fireSunHover(sx, sz, 0.35);
  }

  private castDisc(c: AttackCast, def: DuelAttackDef, damage: number, dx: number, dz: number, gy: number): void {
    const s = this.takeShot();
    s.active = true;
    s.shape = 'disc';
    s.cast = c;
    s.def = def;
    s.x = c.x + dx * 1.2;
    s.z = c.z + dz * 1.2;
    s.y = gy + 1.0;
    s.dx = dx;
    s.dz = dz;
    s.vy = 0;
    s.gravity = 0;
    s.speed = def.speed;
    s.range = def.range;
    s.radius = def.radius;
    s.damage = damage;
    s.travelled = 0;
    s.trailT = 0;
    s.hitIds.length = 0;
    this.vfx.fireRingLaunch(s.x, s.y, s.z, dx, dz, def.speed, def.range / def.speed + 0.15);
  }

  private castRock(
    c: AttackCast,
    def: DuelAttackDef,
    damage: number,
    dx: number,
    dz: number,
    handX: number,
    handY: number,
    handZ: number,
  ): void {
    const s = this.takeShot();
    s.active = true;
    s.shape = 'rock';
    s.cast = c;
    s.def = def;
    s.x = handX + dx * 0.4;
    s.y = handY;
    s.z = handZ + dz * 0.4;
    s.dx = dx;
    s.dz = dz;
    s.vy = 4;
    s.gravity = 18;
    s.speed = def.speed;
    s.range = def.range;
    s.radius = def.radius;
    s.damage = damage;
    s.travelled = 0;
    s.trailT = 0;
    s.hitIds.length = 0;
  }

  // ------------------------------------------------------------------ entity steps

  private stepShot(s: Shot, dt: number): void {
    const cast = s.cast;
    const def = s.def;
    if (!cast || !def) {
      s.active = false;
      return;
    }
    if (s.shape === 'orb') this.stepOrb(s, cast, def, dt);
    else if (s.shape === 'disc') this.stepDisc(s, cast, def, dt);
    else this.stepRock(s, cast, def, dt);
  }

  private stepOrb(s: Shot, cast: AttackCast, def: DuelAttackDef, dt: number): void {
    const stepDist = s.speed * dt;
    const wall = raycastCity(this.tmpA.set(s.x, s.y, s.z), this.tmpB.set(s.dx, 0, s.dz), stepDist + 0.3);
    s.x += s.dx * stepDist;
    s.y += s.vy * dt;
    s.z += s.dz * stepDist;
    s.travelled += stepDist;
    let hit: AttackTarget | null = null;
    for (const t of this.host.targets(cast.ownerId)) {
      const ty = walkHeight(t.x, t.z) + Math.min(1.6, t.height * 0.55);
      const rr = s.radius * 0.55 + t.radius;
      const hx = t.x - s.x;
      const hy = ty - s.y;
      const hz = t.z - s.z;
      if (hx * hx + hy * hy + hz * hz < rr * rr) {
        hit = t;
        break;
      }
    }
    s.trailT -= dt;
    if (s.trailT <= 0) {
      s.trailT = 0.03;
      this.vfx.windOrbTrail(s.x, s.y, s.z, s.dx, 0, s.dz);
    }
    if (wall || hit || s.travelled >= s.range) this.detonateOrb(s, cast, def);
  }

  private detonateOrb(s: Shot, cast: AttackCast, def: DuelAttackDef): void {
    s.active = false;
    const gy = walkHeight(s.x, s.z);
    for (const t of this.host.targets(cast.ownerId)) {
      if (!inRadial(s.x, s.z, def.radius, t.x, t.z, t.radius)) continue;
      const pdx = t.x - s.x;
      const pdz = t.z - s.z;
      const pl = Math.hypot(pdx, pdz) || 1;
      this.host.onHit(cast, def, t, s.damage, pdx / pl, pdz / pl);
    }
    this.vfx.windDome(s.x, Math.max(s.y, gy + 0.6), s.z, def.radius);
    this.host.onCue?.('orb-blast', cast, def, s.x, s.z);
  }

  private stepDisc(s: Shot, cast: AttackCast, def: DuelAttackDef, dt: number): void {
    const stepDist = s.speed * dt;
    s.y = walkHeight(s.x, s.z) + 1.0;
    const wall = raycastCity(this.tmpA.set(s.x, s.y, s.z), this.tmpB.set(s.dx, 0, s.dz), stepDist + 0.3);
    s.x += s.dx * stepDist;
    s.z += s.dz * stepDist;
    s.travelled += stepDist;
    for (const t of this.host.targets(cast.ownerId)) {
      if (s.hitIds.includes(t.id)) continue;
      if (!inRadial(s.x, s.z, s.radius, t.x, t.z, t.radius)) continue;
      s.hitIds.push(t.id);
      this.host.onHit(cast, def, t, s.damage, s.dx, s.dz);
    }
    s.trailT -= dt;
    if (s.trailT <= 0) {
      s.trailT = 0.025;
      this.vfx.fireRingTrail(s.x, s.y, s.z, s.dx, s.dz);
    }
    if (wall || s.travelled >= s.range) {
      s.active = false;
      this.vfx.fireRingShatter(s.x, s.z);
      this.host.onCue?.('ring-shatter', cast, def, s.x, s.z);
    }
  }

  private stepRock(s: Shot, cast: AttackCast, def: DuelAttackDef, dt: number): void {
    const stepDist = s.speed * dt;
    const gy = walkHeight(s.x, s.z);
    const from = this.tmpA.set(s.x, s.y, s.z);
    s.vy -= s.gravity * dt;
    s.x += s.dx * stepDist;
    s.z += s.dz * stepDist;
    s.y += s.vy * dt;
    s.travelled += stepDist;
    const to = this.tmpB.set(s.x, s.y, s.z);
    this.vfx.trail('earth', from, to, { heavy: true });
    let landed = false;
    for (const t of this.host.targets(cast.ownerId)) {
      if (s.hitIds.includes(t.id)) continue;
      if (!inRadial(s.x, s.z, s.radius, t.x, t.z, t.radius)) continue;
      s.hitIds.push(t.id);
      this.host.onHit(cast, def, t, s.damage, s.dx, s.dz);
      landed = true;
      break;
    }
    const wall = raycastCity(from, this.tmpC.set(s.dx, 0, s.dz), stepDist + 0.3);
    if (landed || wall || s.y <= gy + 0.25 || s.travelled >= s.range) {
      s.active = false;
      this.vfx.impact('earth', this.tmpC.set(s.x, Math.max(s.y, gy + 0.3), s.z), { heavy: false, radius: s.radius * 1.6 });
      this.vfx.shockwave('earth', s.x, s.z, s.radius * 2.2, false);
      this.host.onCue?.('rock-impact', cast, def, s.x, s.z);
    }
  }

  private stepSun(sun: Sun, dt: number): void {
    const cast = sun.cast;
    const def = sun.def;
    if (!cast || !def) {
      sun.active = false;
      return;
    }
    sun.t += dt;
    if (!sun.column && sun.t >= def.hover) {
      sun.column = true;
      this.vfx.fireColumn(sun.x, sun.z);
      this.host.onCue?.('sun-column', cast, def, sun.x, sun.z);
    }
    if (sun.t >= def.blast) {
      sun.active = false;
      for (const t of this.host.targets(cast.ownerId)) {
        if (!inRadial(sun.x, sun.z, sun.radius, t.x, t.z, t.radius)) continue;
        const pdx = t.x - sun.x;
        const pdz = t.z - sun.z;
        const pl = Math.hypot(pdx, pdz) || 1;
        this.host.onHit(cast, def, t, sun.damage, pdx / pl, pdz / pl);
      }
      this.vfx.fireExplosion(sun.x, sun.z, sun.radius);
      this.host.onCue?.('sun-blast', cast, def, sun.x, sun.z);
    }
  }

  // ------------------------------------------------------------------ helpers

  private takeShot(): Shot {
    for (const s of this.shots) if (!s.active) return s;
    // Reuse the oldest slot (prefer an orb over a ring/rock already in flight).
    const first = this.shots[0]!;
    first.active = false;
    first.hitIds.length = 0;
    return first;
  }

  private takeSun(): Sun {
    for (const sun of this.suns) if (!sun.active) return sun;
    const first = this.suns[0]!;
    first.active = false;
    return first;
  }

  /** Horizontal distance to the first wall along (x, z) + dir, clamped to `max`. */
  private wallDist(x: number, z: number, dx: number, dz: number, max: number): number {
    const gy = walkHeight(x, z);
    const hit = raycastCity(this.tmpA.set(x, gy + 1.0, z), this.tmpB.set(dx, 0, dz), max);
    return hit ? clamp(hit.t, 0.5, max) : max;
  }
}
