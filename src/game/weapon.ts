import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { AudioEngine } from './audio';
import { type WeaponDef } from './constants';
import { createOutlineMaterial } from './cel';
import { clamp, damp, lerp, rand } from './utils';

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

/** Paper starburst muzzle flash: ragged washi petals with dry-brush gaps (tinted per weapon). */
function createPaperFlashTexture(): THREE.CanvasTexture {
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const c = S / 2;
  ctx.clearRect(0, 0, S, S);
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + (i % 2) * 0.14;
    const len = S * (i % 2 === 0 ? 0.47 : 0.32);
    const w = S * (i % 3 === 0 ? 0.065 : 0.042);
    ctx.save();
    ctx.translate(c, c);
    ctx.rotate(a);
    const grad = ctx.createLinearGradient(0, 0, len, 0);
    grad.addColorStop(0, 'rgba(255,250,238,1)');
    grad.addColorStop(0.55, 'rgba(255,242,212,0.8)');
    grad.addColorStop(1, 'rgba(255,236,196,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(S * 0.05, 0);
    ctx.lineTo(len * 0.45, -w);
    ctx.lineTo(len, 0);
    ctx.lineTo(len * 0.45, w);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  ctx.fillStyle = 'rgba(255,252,242,0.95)';
  ctx.beginPath();
  ctx.arc(c, c, S * 0.11, 0, Math.PI * 2);
  ctx.fill();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Procedural view-model weapon. Shared ammo/reload state and animation with a
 * distinct model and tuning per WeaponDef: Sumi Repeater (pulse), Tanegashima
 * matchlock (breacher) and Hankyu greatbow (rail).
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
    // Woodblock weapon finishes: flat ink, indigo, wood and washi pigments with
    // gold / vermilion / teal accents (no PBR, no HDR).
    const bodyColor = pulse ? 0x2c4666 : breacher ? 0x3a4047 : 0x31545a;
    const darkColor = 0x1a1714;
    const accentColor = pulse ? 0x9a7a4f : breacher ? 0x8a6a42 : 0x9a7a4f;
    const woodColor = 0x7a4d2c;
    const body = new THREE.MeshBasicMaterial({ color: bodyColor });
    const dark = new THREE.MeshBasicMaterial({ color: darkColor });
    const accent = new THREE.MeshBasicMaterial({ color: accentColor });
    const wood = new THREE.MeshBasicMaterial({ color: woodColor });
    const accentA = new THREE.MeshBasicMaterial();
    const accentB = new THREE.MeshBasicMaterial();
    const accentDim = new THREE.MeshBasicMaterial();
    if (pulse) {
      accentA.color.set(0xc8963e); // gold sight strips
      accentB.color.set(0xc8402a); // vermilion brake rings
      accentDim.color.set(0x2f8585); // teal indicator strip
    } else if (breacher) {
      accentA.color.set(0xc8963e); // gold ghost ring / bead
      accentB.color.set(0xc8402a); // vermilion shell collars
      accentDim.color.set(0xcbb58c); // aged washi marking strip
    } else {
      accentA.color.set(0x2f8585); // teal lens / light strips
      accentB.color.set(0xc8963e); // gold coil rings
      accentDim.color.set(0xcbb58c); // aged washi markings
    }

    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, rz);
      g.add(m);
      return m;
    };

    const muzzlePos = new THREE.Vector3();
    let flashColor = new THREE.Color(0xc8963e);
    let lightColor = 0xc8963e;
    let chargingHandle!: THREE.Mesh;
    let magBodySize: [number, number, number, number] = [0.054, 0.19, 0.088, 0.014];
    let magStripColor: THREE.Material = accentA;
    let magBaseColor: THREE.Material = accent;

    if (def.id === 'pulse') {
      // Sumi Repeater: lacquered ink-rifle body, washi brush slung on the left, inkwell canister on the right.
      add(new RoundedBoxGeometry(0.082, 0.098, 0.34, 3, 0.014), body, 0, 0.03, -0.12);
      add(new RoundedBoxGeometry(0.066, 0.036, 0.3, 2, 0.01), dark, 0, 0.088, -0.15);
      add(new RoundedBoxGeometry(0.086, 0.03, 0.12, 2, 0.01), accent, 0, 0.014, -0.2);
      // Stock with vermilion cord wrap
      add(new RoundedBoxGeometry(0.062, 0.092, 0.2, 3, 0.016), body, 0, 0.012, 0.135);
      add(new RoundedBoxGeometry(0.068, 0.105, 0.026, 2, 0.01), dark, 0, 0.0, 0.238);
      add(new RoundedBoxGeometry(0.05, 0.032, 0.15, 2, 0.01), accent, 0, 0.07, 0.12);
      add(new RoundedBoxGeometry(0.018, 0.024, 0.1, 2, 0.007), dark, 0.036, 0.036, 0.11);
      for (const z of [0.075, 0.105, 0.135]) {
        add(new RoundedBoxGeometry(0.068, 0.098, 0.014, 2, 0.006), accentB, 0, 0.012, z);
      }
      // Grip + trigger
      add(new RoundedBoxGeometry(0.052, 0.135, 0.078, 3, 0.016), dark, 0, -0.078, 0.04, -0.3);
      add(new RoundedBoxGeometry(0.016, 0.014, 0.095, 2, 0.005), dark, 0, -0.036, -0.035);
      add(new RoundedBoxGeometry(0.012, 0.045, 0.014, 2, 0.004), accent, 0, -0.028, -0.025, 0.25);
      // Handguard / shroud
      add(new RoundedBoxGeometry(0.074, 0.08, 0.28, 3, 0.016), body, 0, 0.035, -0.43);
      add(new RoundedBoxGeometry(0.08, 0.026, 0.16, 2, 0.008), accent, 0, 0.08, -0.42);
      // Barrel + lacquer brake collars
      add(new THREE.CylinderGeometry(0.017, 0.017, 0.26, 12), dark, 0, 0.04, -0.64, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.031, 0.037, 0.08, 14), dark, 0, 0.04, -0.765, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.039, 0.039, 0.014, 14), accentB, 0, 0.04, -0.74, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.024, 0.024, 0.012, 12), accentB, 0, 0.04, -0.807, Math.PI / 2);
      // Under-barrel rail
      add(new RoundedBoxGeometry(0.04, 0.024, 0.2, 2, 0.008), dark, 0, -0.012, -0.42);
      // Side gold strips + washi marking strips
      add(new THREE.BoxGeometry(0.006, 0.014, 0.2), accentA, 0.0395, 0.05, -0.42);
      add(new THREE.BoxGeometry(0.006, 0.014, 0.2), accentA, -0.0395, 0.05, -0.42);
      add(new THREE.BoxGeometry(0.006, 0.01, 0.1), accentDim, 0.043, 0.035, 0.0);
      add(new THREE.BoxGeometry(0.006, 0.01, 0.1), accentDim, -0.043, 0.035, 0.0);
      add(new THREE.BoxGeometry(0.004, 0.022, 0.06), accentB, -0.042, 0.062, -0.06);
      // Calligraphy brush slung on the left: wooden handle, gold ferrule, dark bristle tuft
      add(new THREE.CylinderGeometry(0.011, 0.013, 0.24, 8), wood, -0.056, 0.012, -0.22, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.014, 0.014, 0.022, 8), accentA, -0.056, 0.012, -0.345, Math.PI / 2);
      add(new THREE.ConeGeometry(0.026, 0.1, 8), dark, -0.056, 0.012, -0.405, -Math.PI / 2);
      add(new THREE.BoxGeometry(0.014, 0.022, 0.04), accentB, -0.049, 0.012, -0.075);
      // Inkwell canister on the right receiver side with a gold rim
      add(new THREE.CylinderGeometry(0.024, 0.026, 0.075, 10), dark, 0.055, 0.018, -0.13);
      add(new THREE.CylinderGeometry(0.028, 0.028, 0.012, 10), accentA, 0.055, 0.058, -0.13);
      add(new THREE.CylinderGeometry(0.012, 0.012, 0.014, 8), accentB, 0.055, 0.068, -0.13);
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
      // Tanegashima matchlock: long single barrel, wooden stock and fore-end, brass fittings,
      // matchlock lock plate with serpentine hammer on the right, ramrod underneath.
      add(new RoundedBoxGeometry(0.078, 0.095, 0.4, 3, 0.018), wood, 0, 0.012, 0.04);
      add(new RoundedBoxGeometry(0.084, 0.108, 0.026, 2, 0.01), dark, 0, 0.0, 0.252);
      add(new RoundedBoxGeometry(0.082, 0.1, 0.014, 2, 0.006), accentB, 0, 0.01, 0.15);
      add(new RoundedBoxGeometry(0.056, 0.13, 0.08, 3, 0.016), wood, 0, -0.072, 0.075, -0.3);
      add(new RoundedBoxGeometry(0.018, 0.016, 0.1, 2, 0.005), dark, 0, -0.038, -0.03);
      add(new RoundedBoxGeometry(0.012, 0.045, 0.014, 2, 0.004), accent, 0, -0.03, -0.02, 0.25);
      // Fore-end under the barrel + brass nose cap
      add(new RoundedBoxGeometry(0.072, 0.062, 0.38, 3, 0.016), wood, 0, 0.018, -0.36);
      add(new RoundedBoxGeometry(0.078, 0.068, 0.026, 2, 0.008), accent, 0, 0.018, -0.55);
      // Single long barrel with flared muzzle and brass bands
      add(new THREE.CylinderGeometry(0.021, 0.023, 0.56, 12), dark, 0, 0.042, -0.62, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.023, 0.036, 0.075, 12), dark, 0, 0.042, -0.875, Math.PI / 2);
      for (const z of [-0.64, -0.8]) {
        add(new THREE.CylinderGeometry(0.028, 0.028, 0.022, 12), accent, 0, 0.042, z, Math.PI / 2);
      }
      // Ramrod under the fore-end
      add(new THREE.CylinderGeometry(0.007, 0.007, 0.46, 8), wood, 0, -0.018, -0.6, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.009, 0.009, 0.03, 8), dark, 0, -0.018, -0.82, Math.PI / 2);
      // Matchlock lock plate, brass pan and serpentine hammer on the right side
      add(new RoundedBoxGeometry(0.014, 0.06, 0.15, 2, 0.006), dark, 0.044, 0.032, -0.06);
      add(new RoundedBoxGeometry(0.022, 0.014, 0.036, 2, 0.004), accent, 0.052, 0.058, -0.115);
      add(new RoundedBoxGeometry(0.012, 0.09, 0.02, 2, 0.004), dark, 0.056, 0.086, -0.025, 0.25, 0, -0.35);
      add(new RoundedBoxGeometry(0.014, 0.03, 0.014, 2, 0.004), accentB, 0.062, 0.126, -0.018, 0.25, 0, -0.35);
      // Sliding wooden pump grip with vermilion cord binding
      chargingHandle = new THREE.Mesh(new RoundedBoxGeometry(0.088, 0.06, 0.15, 3, 0.018), wood);
      chargingHandle.position.set(0, -0.022, -0.34);
      const pumpBand = new THREE.Mesh(new RoundedBoxGeometry(0.092, 0.016, 0.09, 2, 0.005), accentB);
      chargingHandle.add(pumpBand);
      this.chargingBaseZ = -0.34;
      // Washi marking strips along the stock
      add(new THREE.BoxGeometry(0.005, 0.012, 0.12), accentDim, 0.041, 0.032, 0.08);
      add(new THREE.BoxGeometry(0.005, 0.012, 0.12), accentDim, -0.041, 0.032, 0.08);
      // Sight rail + ghost ring sight (ring centre stays at y = 0.146 for ADS)
      add(new RoundedBoxGeometry(0.03, 0.032, 0.24, 2, 0.008), dark, 0, 0.086, -0.2);
      add(new RoundedBoxGeometry(0.032, 0.018, 0.05, 2, 0.005), dark, 0, 0.113, -0.19);
      add(new THREE.TorusGeometry(0.021, 0.0045, 6, 18), accentA, 0, 0.146, -0.19);
      add(new THREE.BoxGeometry(0.04, 0.02, 0.018), dark, 0, 0.094, 0.03);
      this.magBaseY = -0.031;
      this.mag.position.set(0, this.magBaseY, -0.12);
      magBodySize = [0.066, 0.17, 0.1, 0.015];
      magStripColor = accentB;
      muzzlePos.set(0, 0.042, -0.86);
      flashColor.set(0xc8402a);
      lightColor = 0xc8402a;
      this.flashScale = 1.45;
    } else {
      // Hankyu greatbow: wooden riser and grip wrap, tall limbs in the YZ plane, cream bowstring,
      // and a nocked arrow riding above a quiver on the side.
      const stringMat = new THREE.MeshBasicMaterial({ color: 0xe8dcc0 });
      const arrowMat = new THREE.MeshBasicMaterial({ color: 0xd9c9a3 });
      const fletchMat = new THREE.MeshBasicMaterial({ color: 0xc8402a });
      // Riser + dark grip wrap + gold cord wraps
      add(new RoundedBoxGeometry(0.06, 0.13, 0.16, 3, 0.016), wood, 0, 0.015, -0.1);
      add(new RoundedBoxGeometry(0.064, 0.1, 0.055, 2, 0.012), dark, 0, 0.015, -0.075);
      add(new RoundedBoxGeometry(0.066, 0.12, 0.016, 2, 0.005), accentB, 0, 0.015, -0.17);
      add(new RoundedBoxGeometry(0.066, 0.12, 0.016, 2, 0.005), accentB, 0, 0.015, -0.035);
      add(new THREE.BoxGeometry(0.004, 0.03, 0.06), accentDim, 0.032, 0.04, -0.11);
      // Bow limbs: upper and lower sweeps built from wood cylinders oriented between control points
      const limb = (a: THREE.Vector3, b: THREE.Vector3, r: number) => {
        const dir = new THREE.Vector3().subVectors(b, a);
        const len = dir.length();
        const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 0.92, len, 8), wood);
        m.position.addVectors(a, b).multiplyScalar(0.5);
        m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
        g.add(m);
        return m;
      };
      const upper = [
        new THREE.Vector3(0, 0.1, -0.16),
        new THREE.Vector3(0, 0.22, -0.26),
        new THREE.Vector3(0, 0.28, -0.42),
        new THREE.Vector3(0, 0.27, -0.6),
      ];
      const lower = [
        new THREE.Vector3(0, -0.08, -0.16),
        new THREE.Vector3(0, -0.2, -0.26),
        new THREE.Vector3(0, -0.26, -0.42),
        new THREE.Vector3(0, -0.25, -0.6),
      ];
      for (let i = 0; i < 3; i++) {
        limb(upper[i], upper[i + 1], 0.019 - i * 0.004);
        limb(lower[i], lower[i + 1], 0.019 - i * 0.004);
      }
      // Gold nock tips + cream string
      add(new THREE.SphereGeometry(0.016, 8, 6), accentB, 0, 0.27, -0.6);
      add(new THREE.SphereGeometry(0.016, 8, 6), accentB, 0, -0.25, -0.6);
      add(new THREE.CylinderGeometry(0.004, 0.004, 0.52, 6), stringMat, 0, 0.01, -0.6);
      // Nocked arrow: shaft spans local z -0.62..0, tip sits at group z -1.22
      const arrowGeo = new THREE.CylinderGeometry(0.006, 0.006, 0.62, 8);
      arrowGeo.rotateX(Math.PI / 2);
      arrowGeo.translate(0, 0, -0.31);
      chargingHandle = new THREE.Mesh(arrowGeo, arrowMat);
      chargingHandle.position.set(0.03, 0.045, -0.6);
      const head = new THREE.Mesh(new THREE.ConeGeometry(0.014, 0.055, 6), dark);
      head.rotation.x = -Math.PI / 2;
      head.position.set(0, 0, -0.5925);
      chargingHandle.add(head);
      for (let i = 0; i < 3; i++) {
        const finGeo = new THREE.BoxGeometry(0.0015, 0.032, 0.085);
        finGeo.translate(0, 0.018, 0);
        finGeo.rotateZ((i / 3) * Math.PI * 2);
        const fin = new THREE.Mesh(finGeo, fletchMat);
        fin.position.set(0, 0, -0.1);
        chargingHandle.add(fin);
      }
      const nock = new THREE.Mesh(new THREE.SphereGeometry(0.009, 6, 5), accentB);
      nock.position.set(0, 0, -0.005);
      chargingHandle.add(nock);
      this.chargingBaseZ = -0.6;
      this.magBaseY = -0.022;
      this.mag.position.set(0, this.magBaseY, -0.12);
      magBodySize = [0.055, 0.17, 0.085, 0.012];
      magStripColor = accentB;
      magBaseColor = accent;
      muzzlePos.set(0.03, 0.045, -1.22);
      flashColor.set(0xc8963e);
      lightColor = 0xc8963e;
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
    if (def.id === 'rail') {
      // Arrows poking out of the quiver with cream/vermilion fletching above the rim
      const quiverCream = new THREE.MeshBasicMaterial({ color: 0xe8dcc0 });
      const quiverFletch = new THREE.MeshBasicMaterial({ color: 0xc8402a });
      for (let i = 0; i < 3; i++) {
        const ax = (i - 1) * 0.018;
        const az = i === 1 ? -0.012 : 0.012;
        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.1, 6), quiverCream);
        shaft.position.set(ax, 0.06, az);
        this.mag.add(shaft);
        const feather = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.045, 0.012), i === 1 ? quiverFletch : quiverCream);
        feather.position.set(ax, 0.095, az);
        feather.rotation.y = i * 0.7;
        this.mag.add(feather);
      }
    }
    g.add(this.mag);

    // Selective sumi contours on the big masses (receiver, stock, wood, barrels, mag).
    const ink = createOutlineMaterial(0.0042);
    const outline = (root: THREE.Object3D) => {
      for (const child of [...root.children]) {
        const m = child as THREE.Mesh;
        if (!m.isMesh || (m.material !== body && m.material !== wood && m.material !== dark)) continue;
        m.geometry.computeBoundingSphere();
        if ((m.geometry.boundingSphere?.radius ?? 0) < 0.085) continue;
        const o = new THREE.Mesh(m.geometry, ink);
        o.userData.inkOutline = true;
        m.add(o);
      }
    };
    outline(g);
    outline(this.mag);

    // Muzzle anchor + flash
    this.muzzle.position.copy(muzzlePos);
    g.add(this.muzzle);
    this.flashMat = new THREE.SpriteMaterial({
      map: createPaperFlashTexture(),
      color: flashColor,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      depthTest: true,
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
      this.flashLight.intensity = this.flashT * 0.9 * this.flashScale;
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
