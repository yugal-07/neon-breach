import * as THREE from 'three';
import type { ElementId, PowerSlot, QualitySettings } from './constants';
import { walkHeight } from './terrain';
import { EarthV1 } from './vfx/lab/earth-v1';
import { PhoenixFireLab } from './vfx/lab/fire-v1';
import { createWaterV2, type WaterV2 } from './vfx/lab/water-v2';
import { WindV3Fx } from './vfx/lab/wind-v3';

export interface KitCastFrame {
  /** Player feet on the ground. */
  origin: THREE.Vector3;
  /** Flat, normalized aim direction. */
  dir: THREE.Vector3;
  /** World aim point at ground level. */
  aim: THREE.Vector3;
  /** Target points (fire sigils/volleys, wind wells). */
  targets: THREE.Vector3[];
  /** 0..1 heavy charge from the hold timer. */
  charge: number;
  /** World-space casting hand (third person) for anchor hints. */
  hand: THREE.Vector3;
}

export interface KitPost {
  flash: number;
  tintR: number;
  tintG: number;
  tintB: number;
  zoomBlur: number;
  chroma: number;
  desat: number;
  speedLines: number;
  frost: number;
  heat: number;
  heatX: number;
  heatY: number;
  radial: number;
  impact: number;
  bloom: number;
  shake: number;
  fovKick: number;
  focusX: number;
  focusY: number;
  focusZ: number;
  focusValid: boolean;
  windActive: boolean;
}

const WIND_DUR = [0.95, 2.4, 3.6] as const;

const EMPTY_POST: KitPost = {
  flash: 0, tintR: 1, tintG: 1, tintB: 1, zoomBlur: 0, chroma: 0, desat: 0, speedLines: 0, frost: 0,
  heat: 0, heatX: 0.5, heatY: 0.5, radial: 0, impact: 0, bloom: 1, shake: 0, fovKick: 0,
  focusX: 0, focusY: 0, focusZ: 0, focusValid: false, windActive: false,
};

const _focus = new THREE.Vector3();

/**
 * Owns the four winning elemental attack kits (Frozen Moment, Vacuum Ink, Phoenix Dive,
 * Crustbreaker) and folds their post/trauma hints into one struct for the host.
 */
export class ElementKits {
  readonly water: WaterV2;
  readonly wind: WindV3Fx;
  readonly fire: PhoenixFireLab;
  readonly earth: EarthV1;

  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private tier = 2;
  private windSlot = -1;
  private windT = 0;

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.scene = scene;
    this.camera = camera;
    this.water = createWaterV2(scene, { groundAt: walkHeight, quality: 1 });
    this.wind = new WindV3Fx();
    scene.add(this.wind.group);
    this.fire = new PhoenixFireLab({ quality: 'high' });
    scene.add(this.fire.group);
    this.earth = new EarthV1({ camera, quality: 1 });
    scene.add(this.earth.group);
  }

  setQuality(q: QualitySettings): void {
    const tier = Math.max(0, Math.min(2, Math.round(q.vfx)));
    if (tier === this.tier) return;
    this.tier = tier;
    const scale = tier >= 2 ? 1 : tier >= 1 ? 0.6 : 0.35;
    this.earth.setQuality(scale);
    // Water/fire pools are sized at construction; rebuild them only when the tier changes.
    this.scene.remove(this.water.group);
    this.water.dispose();
    (this as { water: WaterV2 }).water = createWaterV2(this.scene, { groundAt: walkHeight, quality: scale });
    this.scene.remove(this.fire.group);
    this.fire.dispose();
    (this as { fire: PhoenixFireLab }).fire = new PhoenixFireLab({ quality: tier >= 1 ? 'high' : 'low' });
    this.scene.add(this.fire.group);
  }

  /** Hold-to-charge flourish (water orb swirl in front of the caster). */
  charge(element: ElementId, frame: KitCastFrame): void {
    if (element !== 'water') return;
    this.water.charge(frame.origin, frame.dir, frame.charge);
  }

  cast(element: ElementId, slot: PowerSlot, frame: KitCastFrame): void {
    const slotIndex = slot === 'light' ? 0 : slot === 'heavy' ? 1 : 2;
    if (element === 'water') {
      if (slot === 'light') this.water.light(frame.origin, frame.dir);
      else if (slot === 'heavy') this.water.heavy(frame.origin, frame.dir, frame.charge);
      else this.water.signature(frame.origin, frame.dir);
      return;
    }
    if (element === 'wind') {
      const origin = _focus.set(frame.origin.x, frame.origin.y + 1.3, frame.origin.z).clone();
      const target = frame.targets[0] ?? frame.aim;
      this.windSlot = slotIndex;
      this.windT = 0;
      this.wind.play(slotIndex, { origin, dir: frame.dir, target });
      return;
    }
    if (element === 'fire') {
      const origin = _focus.set(frame.origin.x, frame.origin.y, frame.origin.z).clone();
      const targets = frame.targets.length >= 3
        ? frame.targets.slice(0, 3)
        : [0, 1, 2].map((i) => {
            const t = (frame.targets[0] ?? frame.aim).clone();
            if (i === 0) return t;
            const side = new THREE.Vector3(-frame.dir.z, 0, frame.dir.x).multiplyScalar((i === 1 ? -1 : 1) * 2.4);
            return t.clone().add(side);
          });
      this.fire.setFrame(origin, frame.dir, targets);
      this.fire.trigger((slotIndex + 1) as 1 | 2 | 3, { charge: frame.charge });
      return;
    }
    if (element === 'earth') {
      const gy = walkHeight(frame.origin.x, frame.origin.z);
      this.earth.group.position.y = gy;
      const origin = _focus.set(frame.origin.x, 0, frame.origin.z).clone();
      this.earth.cast(slot, { origin, dir: frame.dir });
    }
  }

  update(dt: number, camera: THREE.PerspectiveCamera, post: KitPost): KitPost {
    post.flash = 0;
    post.tintR = 1;
    post.tintG = 1;
    post.tintB = 1;
    post.zoomBlur = 0;
    post.chroma = 0;
    post.desat = 0;
    post.speedLines = 0;
    post.frost = 0;
    post.heat = 0;
    post.heatX = 0.5;
    post.heatY = 0.5;
    post.radial = 0;
    post.impact = 0;
    post.bloom = 1;
    post.shake = 0;
    post.fovKick = 0;
    post.focusValid = false;

    const wp = this.water.update(dt, camera);
    if (this.tier >= 1) {
      post.flash = Math.max(post.flash, wp.flash);
      post.zoomBlur = Math.max(post.zoomBlur, wp.zoomBlur);
      post.chroma = Math.max(post.chroma, wp.chroma);
      post.desat = Math.max(post.desat, wp.desat);
      post.speedLines = Math.max(post.speedLines, wp.speedLines);
      post.frost = Math.max(post.frost, wp.frost);
      if (wp.flash > 0.01) {
        post.tintR *= 0.6 + wp.flashTint.r * 0.5;
        post.tintG *= 0.7 + wp.flashTint.g * 0.35;
        post.tintB *= 0.8 + wp.flashTint.b * 0.25;
      }
      if (wp.zoomBlur > 0.01 || wp.flash > 0.01 || wp.frost > 0.01) {
        post.focusValid = true;
        post.focusX = wp.focus.x;
        post.focusY = wp.focus.y;
        post.focusZ = wp.focus.z;
      }
    }
    post.shake = Math.max(post.shake, wp.shake);

    this.fire.update(dt, camera);
    if (this.tier >= 1) {
      const fp = this.fire.post;
      post.heat = Math.max(post.heat, fp.heat);
      post.heatX = fp.heatX;
      post.heatY = fp.heatY;
      post.chroma = Math.max(post.chroma, fp.chroma);
      post.radial = Math.max(post.radial, fp.radial);
      post.flash = Math.max(post.flash, fp.flash);
      post.zoomBlur = Math.max(post.zoomBlur, fp.zoom * 2.2);
      post.impact = Math.max(post.impact, fp.impact);
      if (fp.heat > 0.01 || fp.impact > 0.01 || fp.flash > 0.01) {
        post.focusValid = true;
        const f = this.fire.postFocus;
        post.focusX = f.x;
        post.focusY = f.y;
        post.focusZ = f.z;
      }
      post.shake = Math.max(post.shake, this.fire.trauma);
    }

    this.earth.update(dt);
    post.shake = Math.max(post.shake, this.earth.shake);

    if (this.windSlot >= 0) {
      this.windT += dt;
      if (this.windT > WIND_DUR[this.windSlot]!) {
        this.wind.stop();
        this.windSlot = -1;
      }
    }
    const windOn = this.windSlot >= 0;
    this.wind.update(dt, camera);
    if (windOn) {
      post.shake = Math.max(post.shake, this.wind.shake);
      post.fovKick = Math.max(post.fovKick, this.wind.fovKick);
    }
    post.windActive = windOn && this.tier >= 1;
    return post;
  }

  get windWantsPass(): boolean {
    return this.tier >= 1 && this.windSlot >= 0;
  }

  renderWind(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    this.wind.render(renderer, scene, camera);
  }

  dispose(): void {
    this.water.dispose();
    this.wind.group.removeFromParent();
    this.fire.dispose();
    this.earth.group.removeFromParent();
    this.earth.overlay.removeFromParent();
  }
}

export { EMPTY_POST };
