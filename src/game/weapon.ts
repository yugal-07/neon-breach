import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { AudioEngine } from './audio';
import { type WeaponDef } from './constants';
import { clamp, damp, lerp, rand, setColorHDR } from './utils';

export interface WeaponPose {
  ads: boolean;
  sprint: boolean;
  /** 0..1 horizontal movement amount, drives bob. */
  move: number;
  reloadMul?: number;
}

const HIP_POS = new THREE.Vector3(0.235, -0.2, -0.42);
const ADS_POS = new THREE.Vector3(0.0, -0.132, -0.3);
const SPRINT_POS = new THREE.Vector3(0.2, -0.285, -0.38);
const SPRINT_ROT = new THREE.Euler(0.24, 0.62, 0.16);
const RELOAD_INSERT = 0.5;
const RELOAD_CHARGE = 0.76;

/**
 * Procedural view-model weapon. Shared ammo/reload state and animation with a
 * distinct model and tuning per WeaponDef (pulse rifle, breacher, rail driver).
 * Attached to the camera; +X right, +Y up, muzzle toward -Z.
 */
export class Weapon {
  readonly group = new THREE.Group();
  readonly muzzle = new THREE.Object3D();
  readonly def: WeaponDef;
  private readonly mag = new THREE.Group();
  private magBaseY = 0;
  private charging!: THREE.Mesh;
  private chargingBaseZ = 0;
  private flashScale = 1;
  private readonly flash: THREE.Sprite;
  private readonly flashMat: THREE.SpriteMaterial;
  private readonly flashLight: THREE.PointLight;
  private readonly audio: AudioEngine;

  ammo: number;
  reloading = false;
  reloadT = 0;
  private reloadStage = 0;
  cooldown = 0;
  bloom = 0;
  triggerReleasedAt = 0;

  private adsT = 0;
  private sprintT = 0;
  private kick = 0;
  private kickRoll = 0;
  private flashT = 0;
  private swayX = 0;
  private swayY = 0;
  private swayTX = 0;
  private swayTY = 0;
  private reloadDur = 1;
  private bobT = 0;
  private lowerT = 0;

  constructor(camera: THREE.PerspectiveCamera, glowTex: THREE.Texture, audio: AudioEngine, def: WeaponDef) {
    this.audio = audio;
    this.def = def;
    this.ammo = def.mag;
    const g = this.group;
    g.position.copy(HIP_POS);
    camera.add(g);

    const pulse = def.id === 'pulse';
    const breacher = def.id === 'breacher';
    // Realistic firearm finishes: charcoal polymer, blued/black steel, walnut wood and
    // olive chassis, with small practical accents (tritium/amber indicators, brass, copper).
    // A same-colour emissive lift keeps the finishes readable through the sketch pass.
    const bodyColor = pulse ? 0x4b5055 : breacher ? 0x45494d : 0x4a4e41;
    const darkColor = pulse ? 0x202326 : breacher ? 0x1b1d1f : 0x1a1d1f;
    const accentColor = pulse ? 0x6d5b41 : breacher ? 0x565047 : 0x5b5241;
    const woodColor = 0x6b4a30;
    const body = new THREE.MeshStandardMaterial({
      color: bodyColor,
      emissive: bodyColor,
      emissiveIntensity: 0.9,
      metalness: pulse ? 0.24 : breacher ? 0.34 : 0.2,
      roughness: pulse ? 0.64 : breacher ? 0.5 : 0.72,
      envMapIntensity: 0.38,
    });
    const dark = new THREE.MeshStandardMaterial({
      color: darkColor,
      emissive: darkColor,
      emissiveIntensity: 0.85,
      metalness: 0.36,
      roughness: 0.5,
      envMapIntensity: 0.32,
    });
    const accent = new THREE.MeshStandardMaterial({
      color: accentColor,
      emissive: accentColor,
      emissiveIntensity: 0.75,
      metalness: 0.3,
      roughness: 0.62,
      envMapIntensity: 0.35,
    });
    const wood = new THREE.MeshStandardMaterial({
      color: woodColor,
      emissive: woodColor,
      emissiveIntensity: 0.8,
      metalness: 0.04,
      roughness: 0.84,
      envMapIntensity: 0.25,
    });
    // Flat accents use moderate linear values (no HDR clipping) mapped onto practical details.
    const accentA = new THREE.MeshBasicMaterial({ toneMapped: false });
    const accentB = new THREE.MeshBasicMaterial({ toneMapped: false });
    const accentDim = new THREE.MeshBasicMaterial({ toneMapped: false });
    if (pulse) {
      setColorHDR(accentA.color, 0.95, 0.9, 0.55); // tritium/amber sight glow
      setColorHDR(accentB.color, 1.15, 0.72, 0.28); // brass / copper hardware
      setColorHDR(accentDim.color, 0.36, 0.5, 0.58); // muted indicator strip
    } else if (breacher) {
      setColorHDR(accentA.color, 1.1, 0.82, 0.36); // brass bead / amber sight
      setColorHDR(accentB.color, 1.2, 0.74, 0.28); // shell collars / brass
      setColorHDR(accentDim.color, 0.42, 0.42, 0.4); // worn steel strip
    } else {
      setColorHDR(accentA.color, 0.55, 0.78, 0.92); // cold lens glint / indicator
      setColorHDR(accentB.color, 1.18, 0.68, 0.3); // copper coils
      setColorHDR(accentDim.color, 0.34, 0.42, 0.5); // slate markings
    }

    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, rz);
      g.add(m);
      return m;
    };

    const muzzlePos = new THREE.Vector3();
    let flashColor = new THREE.Color(1.15, 0.9, 0.5);
    let lightColor = 0xffcf7a;
    let chargingHandle!: THREE.Mesh;
    let magBodySize: [number, number, number, number] = [0.054, 0.19, 0.088, 0.014];
    let magStripColor: THREE.Material = accentA;
    let magBaseColor: THREE.Material = accent;

    if (def.id === 'pulse') {
      // Receiver + upper
      add(new RoundedBoxGeometry(0.082, 0.098, 0.34, 3, 0.014), body, 0, 0.03, -0.12);
      add(new RoundedBoxGeometry(0.066, 0.036, 0.3, 2, 0.01), dark, 0, 0.088, -0.15);
      add(new RoundedBoxGeometry(0.086, 0.03, 0.12, 2, 0.01), accent, 0, 0.014, -0.2);
      // Stock
      add(new RoundedBoxGeometry(0.062, 0.092, 0.2, 3, 0.016), body, 0, 0.012, 0.135);
      add(new RoundedBoxGeometry(0.068, 0.105, 0.026, 2, 0.01), dark, 0, 0.0, 0.238);
      add(new RoundedBoxGeometry(0.05, 0.032, 0.15, 2, 0.01), accent, 0, 0.07, 0.12);
      add(new RoundedBoxGeometry(0.018, 0.024, 0.1, 2, 0.007), dark, 0.036, 0.036, 0.11);
      // Grip + trigger
      add(new RoundedBoxGeometry(0.052, 0.135, 0.078, 3, 0.016), dark, 0, -0.078, 0.04, -0.3);
      add(new RoundedBoxGeometry(0.016, 0.014, 0.095, 2, 0.005), dark, 0, -0.036, -0.035);
      add(new RoundedBoxGeometry(0.012, 0.045, 0.014, 2, 0.004), accent, 0, -0.028, -0.025, 0.25);
      // Handguard / shroud
      add(new RoundedBoxGeometry(0.074, 0.08, 0.28, 3, 0.016), body, 0, 0.035, -0.43);
      add(new RoundedBoxGeometry(0.08, 0.026, 0.16, 2, 0.008), accent, 0, 0.08, -0.42);
      // Barrel + brake
      add(new THREE.CylinderGeometry(0.017, 0.017, 0.26, 12), dark, 0, 0.04, -0.64, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.031, 0.037, 0.08, 14), dark, 0, 0.04, -0.765, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.039, 0.039, 0.014, 14), accentB, 0, 0.04, -0.74, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.024, 0.024, 0.012, 12), accentB, 0, 0.04, -0.807, Math.PI / 2);
      // Under-barrel rail
      add(new RoundedBoxGeometry(0.04, 0.024, 0.2, 2, 0.008), dark, 0, -0.012, -0.42);
      // Side light strips
      add(new THREE.BoxGeometry(0.006, 0.014, 0.2), accentA, 0.0395, 0.05, -0.42);
      add(new THREE.BoxGeometry(0.006, 0.014, 0.2), accentA, -0.0395, 0.05, -0.42);
      add(new THREE.BoxGeometry(0.006, 0.01, 0.1), accentDim, 0.043, 0.035, 0.0);
      add(new THREE.BoxGeometry(0.006, 0.01, 0.1), accentDim, -0.043, 0.035, 0.0);
      add(new THREE.BoxGeometry(0.004, 0.022, 0.06), accentB, -0.042, 0.062, -0.06);
      // Holo sight
      add(new RoundedBoxGeometry(0.056, 0.016, 0.07, 2, 0.006), dark, 0, 0.108, -0.25);
      add(new THREE.BoxGeometry(0.008, 0.05, 0.016), dark, 0.032, 0.135, -0.25);
      add(new THREE.BoxGeometry(0.008, 0.05, 0.016), dark, -0.032, 0.135, -0.25);
      add(new THREE.BoxGeometry(0.072, 0.008, 0.016), dark, 0, 0.162, -0.25);
      const dot = add(new THREE.SphereGeometry(0.006, 8, 6), accentA, 0, 0.132, -0.25);
      dot.renderOrder = 3;
      add(new THREE.BoxGeometry(0.034, 0.018, 0.016), dark, 0, 0.086, 0.025);
      // Charging handle
      chargingHandle = new THREE.Mesh(new RoundedBoxGeometry(0.022, 0.016, 0.055, 2, 0.006), accent);
      chargingHandle.position.set(0.046, 0.075, -0.03);
      this.chargingBaseZ = -0.03;
      this.magBaseY = -0.043;
      this.mag.position.set(0, this.magBaseY, -0.135);
      muzzlePos.set(0, 0.04, -0.84);
    } else if (def.id === 'breacher') {
      // Chunky close-quarters shotgun
      add(new RoundedBoxGeometry(0.094, 0.108, 0.32, 3, 0.016), body, 0, 0.032, -0.12);
      add(new RoundedBoxGeometry(0.102, 0.03, 0.16, 2, 0.01), accent, 0, 0.094, -0.16);
      add(new RoundedBoxGeometry(0.07, 0.1, 0.18, 3, 0.018), wood, 0, 0.008, 0.14);
      add(new RoundedBoxGeometry(0.076, 0.115, 0.028, 2, 0.01), dark, 0, -0.006, 0.242);
      add(new RoundedBoxGeometry(0.056, 0.14, 0.082, 3, 0.017), dark, 0, -0.082, 0.045, -0.3);
      add(new RoundedBoxGeometry(0.018, 0.016, 0.1, 2, 0.005), dark, 0, -0.036, -0.035);
      add(new RoundedBoxGeometry(0.098, 0.086, 0.24, 3, 0.018), wood, 0, 0.034, -0.38);
      add(new RoundedBoxGeometry(0.05, 0.026, 0.15, 2, 0.008), accent, 0, 0.084, -0.36);
      // Twin barrels + ochre collars
      add(new THREE.CylinderGeometry(0.022, 0.022, 0.34, 12), dark, 0.027, 0.042, -0.62, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.022, 0.022, 0.34, 12), dark, -0.027, 0.042, -0.62, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.03, 0.03, 0.05, 12), accentB, 0.027, 0.042, -0.785, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.03, 0.03, 0.05, 12), accentB, -0.027, 0.042, -0.785, Math.PI / 2);
      // Shell tube + pump
      add(new THREE.CylinderGeometry(0.025, 0.025, 0.26, 10), accent, 0, -0.022, -0.49, Math.PI / 2);
      chargingHandle = new THREE.Mesh(new RoundedBoxGeometry(0.088, 0.06, 0.15, 3, 0.018), wood);
      chargingHandle.position.set(0, -0.022, -0.34);
      this.chargingBaseZ = -0.34;
      // Light strips + ammo readout
      add(new THREE.BoxGeometry(0.006, 0.016, 0.16), accentB, 0.051, 0.072, -0.38);
      add(new THREE.BoxGeometry(0.006, 0.016, 0.16), accentB, -0.051, 0.072, -0.38);
      add(new THREE.BoxGeometry(0.006, 0.01, 0.1), accentDim, 0.048, 0.035, 0.0);
      add(new THREE.BoxGeometry(0.006, 0.01, 0.1), accentDim, -0.048, 0.035, 0.0);
      add(new THREE.BoxGeometry(0.004, 0.026, 0.07), accentB, -0.0495, 0.062, -0.06);
      // Ghost ring sight
      add(new RoundedBoxGeometry(0.032, 0.018, 0.05, 2, 0.005), dark, 0, 0.113, -0.19);
      add(new THREE.TorusGeometry(0.021, 0.0045, 6, 18), accentA, 0, 0.146, -0.19);
      add(new THREE.BoxGeometry(0.04, 0.02, 0.018), dark, 0, 0.094, 0.03);
      this.magBaseY = -0.031;
      this.mag.position.set(0, this.magBaseY, -0.12);
      magBodySize = [0.066, 0.17, 0.1, 0.015];
      magStripColor = accentB;
      muzzlePos.set(0, 0.042, -0.86);
      flashColor.setRGB(1.1, 0.55, 0.2);
      lightColor = 0xff7a2a;
      this.flashScale = 1.45;
    } else {
      // Long rail driver with scope and coil rings
      add(new RoundedBoxGeometry(0.072, 0.09, 0.44, 3, 0.014), body, 0, 0.03, -0.1);
      add(new RoundedBoxGeometry(0.058, 0.032, 0.36, 2, 0.009), dark, 0, 0.086, -0.12);
      add(new RoundedBoxGeometry(0.055, 0.085, 0.22, 3, 0.015), body, 0, 0.015, 0.17);
      add(new RoundedBoxGeometry(0.06, 0.1, 0.025, 2, 0.01), dark, 0, 0.005, 0.29);
      add(new RoundedBoxGeometry(0.046, 0.03, 0.14, 2, 0.01), accent, 0, 0.0715, 0.16);
      add(new RoundedBoxGeometry(0.05, 0.13, 0.075, 3, 0.015), dark, 0, -0.075, 0.05, -0.32);
      add(new RoundedBoxGeometry(0.016, 0.014, 0.09, 2, 0.004), dark, 0, -0.036, -0.02);
      add(new RoundedBoxGeometry(0.062, 0.06, 0.3, 3, 0.014), body, 0, 0.032, -0.44);
      add(new RoundedBoxGeometry(0.026, 0.02, 0.16, 2, 0.006), accent, 0, 0.07, -0.44);
      // Long barrel + ochre coil rings
      add(new THREE.CylinderGeometry(0.015, 0.015, 0.62, 12), dark, 0, 0.034, -0.76, Math.PI / 2);
      for (const z of [-0.64, -0.74, -0.84, -0.94]) {
        add(new THREE.CylinderGeometry(0.032, 0.032, 0.022, 14), accentB, 0, 0.034, z, Math.PI / 2);
      }
      add(new THREE.CylinderGeometry(0.026, 0.032, 0.07, 12), dark, 0, 0.034, -1.02, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.02, 0.02, 0.01, 12), accentA, 0, 0.034, -1.058, Math.PI / 2);
      // Scope
      add(new THREE.CylinderGeometry(0.034, 0.034, 0.26, 14), dark, 0, 0.155, -0.16, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.04, 0.04, 0.035, 14), accent, 0, 0.155, -0.3, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.04, 0.04, 0.035, 14), accent, 0, 0.155, -0.02, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.028, 0.028, 0.008, 14), accentA, 0, 0.155, -0.32, Math.PI / 2);
      add(new RoundedBoxGeometry(0.02, 0.05, 0.04, 2, 0.006), dark, 0, 0.115, -0.24);
      add(new RoundedBoxGeometry(0.02, 0.05, 0.04, 2, 0.006), dark, 0, 0.115, -0.08);
      // Light strips + ammo readout
      add(new THREE.BoxGeometry(0.005, 0.012, 0.26), accentA, 0.033, 0.045, -0.44);
      add(new THREE.BoxGeometry(0.005, 0.012, 0.26), accentA, -0.033, 0.045, -0.44);
      add(new THREE.BoxGeometry(0.004, 0.02, 0.06), accentDim, -0.039, 0.062, -0.06);
      chargingHandle = new THREE.Mesh(new RoundedBoxGeometry(0.024, 0.018, 0.06, 2, 0.006), accentA);
      chargingHandle.position.set(0.042, 0.07, 0.02);
      this.chargingBaseZ = 0.02;
      this.magBaseY = -0.022;
      this.mag.position.set(0, this.magBaseY, -0.12);
      magBodySize = [0.05, 0.15, 0.085, 0.012];
      magStripColor = accentA;
      muzzlePos.set(0, 0.034, -1.08);
      flashColor.setRGB(0.55, 0.9, 1.3);
      lightColor = 0x7fefff;
      this.flashScale = 0.9;
    }

    this.charging = chargingHandle;
    g.add(this.charging);

    // Magazine (animated during reload)
    this.mag.rotation.x = 0.12;
    const magBody = new THREE.Mesh(new RoundedBoxGeometry(magBodySize[0], magBodySize[1], magBodySize[2], 3, magBodySize[3]), dark);
    magBody.position.y = -magBodySize[1] * 0.4;
    this.mag.add(magBody);
    const magStrip = new THREE.Mesh(new THREE.BoxGeometry(magBodySize[0] + 0.006, 0.012, 0.06), magStripColor);
    magStrip.position.set(0, -magBodySize[1] * 0.26, 0);
    this.mag.add(magStrip);
    const magBase = new THREE.Mesh(new RoundedBoxGeometry(magBodySize[0] + 0.008, 0.022, magBodySize[2] + 0.012, 2, 0.008), magBaseColor);
    magBase.position.y = -magBodySize[1] * 0.9;
    this.mag.add(magBase);
    g.add(this.mag);

    // Muzzle anchor + flash
    this.muzzle.position.copy(muzzlePos);
    g.add(this.muzzle);
    this.flashMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: flashColor,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      toneMapped: false,
    });
    this.flash = new THREE.Sprite(this.flashMat);
    this.flash.position.copy(this.muzzle.position);
    this.flash.scale.setScalar(0.01);
    this.flash.visible = false;
    g.add(this.flash);

    // Zero decay avoids near-field blow-out on the muzzle parts while keeping a local glow.
    this.flashLight = new THREE.PointLight(lightColor, 0, 8, 0);
    this.flashLight.position.copy(this.muzzle.position);
    g.add(this.flashLight);

    g.traverse((o) => {
      o.frustumCulled = false;
    });
  }

  reset(): void {
    this.ammo = this.def.mag;
    this.reloading = false;
    this.reloadT = 0;
    this.reloadStage = 0;
    this.cooldown = 0;
    this.bloom = 0;
    this.kick = 0;
    this.kickRoll = 0;
    this.flashT = 0;
    this.adsT = 0;
    this.sprintT = 0;
    this.lowerT = 0;
    this.reloadDur = this.def.reloadTime;
    this.swayX = this.swayY = this.swayTX = this.swayTY = 0;
  }

  /** Play the raise-from-holster animation after switching weapons. */
  raise(): void {
    this.lowerT = 1;
    this.adsT = 0;
    this.reloading = false;
    this.reloadT = 0;
    this.reloadStage = 0;
  }

  get reloadProgress(): number {
    return this.reloading ? clamp(this.reloadT / this.reloadDur, 0, 1) : 0;
  }

  /** 0 = hip fire, 1 = fully aiming down sights. */
  get adsAmount(): number {
    return this.adsT;
  }

  canFire(): boolean {
    return !this.reloading && this.cooldown <= 0 && this.ammo > 0 && this.lowerT < 0.3;
  }

  fire(rateMul = 1): boolean {
    if (!this.canFire()) return false;
    this.ammo--;
    this.cooldown = this.def.fireInterval / Math.max(0.1, rateMul);
    this.kick = Math.min(this.kick + (this.def.id === 'breacher' ? 1.5 : this.def.id === 'rail' ? 1.4 : 1), 2.6);
    this.kickRoll += rand(-0.5, 0.5);
    this.flashT = 1;
    this.flashMat.rotation = rand(0, Math.PI * 2);
    this.flash.scale.setScalar(rand(0.3, 0.42) * this.flashScale);
    this.flash.visible = true;
    this.audio.shoot(this.def.id);
    return true;
  }

  startReload(): boolean {
    if (this.reloading || this.ammo >= this.def.mag) return false;
    this.reloading = true;
    this.reloadT = 0;
    this.reloadStage = 1;
    this.audio.reload('eject');
    return true;
  }

  addSway(dx: number, dy: number): void {
    this.swayTX = clamp(this.swayTX - dx * 0.0006, -0.045, 0.045);
    this.swayTY = clamp(this.swayTY - dy * 0.0006, -0.04, 0.04);
  }

  muzzleWorld(out: THREE.Vector3): THREE.Vector3 {
    return this.muzzle.getWorldPosition(out);
  }

  update(dt: number, pose: WeaponPose): void {
    // timers
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.bloom = Math.max(0, this.bloom - dt * (this.def.id === 'pulse' ? 3.4 : 2.6));
    this.kick = damp(this.kick, 0, 13, dt);
    this.kickRoll = damp(this.kickRoll, 0, 9, dt);
    this.lowerT = damp(this.lowerT, 0, 11, dt);

    const reloadTime = this.def.reloadTime * (pose.reloadMul ?? 1);
    this.reloadDur = reloadTime;
    if (this.reloading) {
      this.reloadT += dt;
      if (this.reloadStage === 1 && this.reloadT >= reloadTime * 0.42) {
        this.audio.reload('insert');
        this.reloadStage = 2;
      }
      if (this.reloadStage === 2 && this.reloadT >= reloadTime * RELOAD_CHARGE) {
        this.audio.reload('charge');
        this.reloadStage = 3;
      }
      if (this.reloadT >= reloadTime) {
        this.reloading = false;
        this.reloadT = 0;
        this.ammo = this.def.mag;
        this.audio.reload('done');
      }
    }

    // pose blending
    this.adsT = damp(this.adsT, pose.ads && !this.reloading && !pose.sprint && this.lowerT < 0.4 ? 1 : 0, 16, dt);
    this.sprintT = damp(this.sprintT, pose.sprint && !pose.ads ? 1 : 0, 10, dt);

    // Each optic's centre defines the ADS anchor so its sight lands dead-centre on screen.
    let adsY = ADS_POS.y;
    if (this.def.id === 'breacher') adsY = -0.146; // ghost ring centre
    else if (this.def.id === 'rail') adsY = -0.155; // scope tube centre
    let tx = lerp(HIP_POS.x, ADS_POS.x, this.adsT);
    let ty = lerp(HIP_POS.y, adsY, this.adsT);
    let tz = lerp(HIP_POS.z, ADS_POS.z, this.adsT);
    let rx = lerp(-this.kick * 0.055, -this.kick * 0.022, this.adsT);
    let ry = 0;
    let rz = this.kickRoll * 0.03 * (1 - this.adsT * 0.6);

    tx = lerp(tx, SPRINT_POS.x, this.sprintT);
    ty = lerp(ty, SPRINT_POS.y, this.sprintT);
    tz = lerp(tz, SPRINT_POS.z, this.sprintT);
    rx = lerp(rx, SPRINT_ROT.x, this.sprintT);
    ry = lerp(ry, SPRINT_ROT.y, this.sprintT);
    rz = lerp(rz, SPRINT_ROT.z, this.sprintT);

    // recoil translation
    tz += this.kick * 0.036 * (1 - this.adsT * 0.45);

    // idle breathing + movement bob (collapsed to a rock-steady sight picture while aiming)
    this.bobT += dt * (3.2 + pose.move * 8.5 + this.sprintT * 2.5);
    const bobAmt = pose.move * (1 - this.adsT * 0.94) * (1 + this.sprintT * 0.45);
    const bobX = Math.cos(this.bobT * 0.5) * 0.012 * bobAmt;
    const bobY = Math.abs(Math.sin(this.bobT * 0.5)) * 0.011 * bobAmt - 0.004 * (1 - bobAmt) * Math.sin(this.bobT * 0.6);
    const idle = (1 - this.adsT) * 0.0035;

    // look sway
    this.swayX = damp(this.swayX, this.swayTX, 14, dt);
    this.swayY = damp(this.swayY, this.swayTY, 14, dt);
    this.swayTX = damp(this.swayTX, 0, 11, dt);
    this.swayTY = damp(this.swayTY, 0, 11, dt);
    const swayScale = 1 - this.adsT * 0.92;

    // reload animation
    let reloadTilt = 0;
    let magDrop = 0;
    let chargePull = 0;
    if (this.reloading) {
      const rp = clamp(this.reloadT / reloadTime, 0, 1);
      reloadTilt = Math.sin(Math.min(1, rp * 1.08) * Math.PI);
      magDrop = clamp((rp - 0.08) / 0.24, 0, 1) * (1 - clamp((rp - 0.48) / 0.26, 0, 1));
      const pullT = clamp((rp - 0.76) / 0.1, 0, 1);
      const snapT = clamp((rp - 0.86) / 0.07, 0, 1);
      chargePull = pullT * (1 - snapT);
    }

    this.group.position.x = tx + bobX + this.swayX * 0.5 * swayScale + reloadTilt * 0.06;
    this.group.position.y = ty + bobY + idle - this.swayY * 0.35 * swayScale - reloadTilt * 0.09 - this.lowerT * 0.34;
    this.group.position.z = tz + this.lowerT * 0.05;
    this.group.rotation.x = rx + this.swayY * 0.9 * swayScale + reloadTilt * -0.25 + this.lowerT * 0.55;
    this.group.rotation.y = ry + this.swayX * 1.1 * swayScale - reloadTilt * 0.12 + this.lowerT * 0.18;
    this.group.rotation.z = rz + this.swayX * 0.6 * swayScale + reloadTilt * 0.4 + this.lowerT * 0.2;

    // magazine + charging handle
    this.mag.position.y = this.magBaseY - magDrop * 0.26;
    this.mag.position.z = (this.def.id === 'pulse' ? -0.135 : -0.12) - magDrop * 0.04;
    this.mag.rotation.x = 0.12 + magDrop * 0.5;
    this.mag.visible = magDrop < 0.98;
    this.charging.position.z = this.chargingBaseZ + chargePull * (this.def.id === 'breacher' ? 0.1 : 0.075);

    // muzzle flash decay
    if (this.flashT > 0) {
      this.flashT = Math.max(0, this.flashT - dt * 22);
      this.flashMat.opacity = this.flashT;
      this.flash.scale.setScalar((0.18 + this.flashT * 0.28) * this.flashScale);
      this.flashLight.intensity = this.flashT * 1.4 * this.flashScale;
      if (this.flashT <= 0) {
        this.flash.visible = false;
        this.flashLight.intensity = 0;
      }
    }

    // The rail driver uses a full-screen scope overlay once aimed; tuck the viewmodel away.
    if (this.def.id === 'rail') {
      this.group.visible = this.adsT < 0.55;
    }
  }
}
