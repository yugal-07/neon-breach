import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import type { AudioEngine } from './audio';
import { ReloadTransaction, type AmmoSource } from './ammo';
import { WAKIZASHI, type WeaponDef } from './constants';
import { createCelMaterial, createOutlineMaterial, type CelOptions } from './cel';
import { clamp, damp, easeOutCubic, lerp, rand, smoothstep } from './utils';

export interface WeaponPose {
  ads: boolean;
  sprint: boolean;
  /** 0..1 horizontal movement amount, drives bob. */
  move: number;
  reloadMul?: number;
  /** Third-person view: keep the first-person view-model hidden while it still animates. */
  hidden?: boolean;
}

// Hip framing: enters from the lower-right corner instead of dominating the screen centre.
const HIP_POS = new THREE.Vector3(0.3, -0.26, -0.48);
const ADS_POS = new THREE.Vector3(0.0, -0.132, -0.3);
const SPRINT_POS = new THREE.Vector3(0.2, -0.285, -0.38);
const SPRINT_ROT = new THREE.Euler(0.24, 0.62, 0.16);
const RELOAD_INSERT = 0.5;
const RELOAD_CHARGE = 0.76;

// Hankyu (rail) framing: the tall bow sits to the RIGHT of screen like the guns (positive
// local x; set RAIL_SIDE = -1 to flip it to the left), yawed, rolled and scaled down so its
// limbs tuck into the lower-right corner instead of crossing screen centre. Values are
// authored for the right side; RAIL_MIRROR flips x, yaw and roll in one place.
const RAIL_SIDE = 1;
const RAIL_MIRROR = -RAIL_SIDE;
const RAIL_HIP_POS = new THREE.Vector3(-0.33 * RAIL_MIRROR, -0.35, -0.54);
const RAIL_HIP_ROT = new THREE.Euler(0.06, 0.18 * RAIL_MIRROR, 0.24 * RAIL_MIRROR);
const RAIL_HIP_SCALE = 0.72;
const RAIL_SPRINT_POS = new THREE.Vector3(-0.26 * RAIL_MIRROR, -0.34, -0.45);
const RAIL_SPRINT_ROT = new THREE.Euler(0.22, 0.3 * RAIL_MIRROR, 0.15 * RAIL_MIRROR);
// Raised loading pose offset from the hip framing (tilt/raise while the string draws).
const RAIL_LOAD_POS = new THREE.Vector3(0.09 * RAIL_MIRROR, 0.09, 0.03);
const RAIL_LOAD_ROT = new THREE.Euler(0.1, -0.12 * RAIL_MIRROR, 0.28 * RAIL_MIRROR);
// Bowstring / nock rig: the nock point rides from rest (limb-tip plane) back by RAIL_DRAW_BACK.
const RAIL_STRING_X = 0.016;
const RAIL_NOCK_Y = 0.045;
const RAIL_REST_Z = -0.6;
const RAIL_DRAW_BACK = 0.18;
const RAIL_UPPER_TIP = new THREE.Vector3(RAIL_STRING_X, 0.435, RAIL_REST_Z);
const RAIL_LOWER_TIP = new THREE.Vector3(RAIL_STRING_X, -0.228, RAIL_REST_Z);
const RAIL_SNAP = 0.07; // seconds for the string to snap from full draw to rest
const RAIL_VIB_FREQ = 58;
const RAIL_VIB_DECAY = 9;
const RAIL_VIB_AMP = 0.032;
const RAIL_FLY_DUR = 0.12; // launched arrow flight time before hiding
const RAIL_FLY_DIST = 3.0; // local z travelled downrange while flying
const RAIL_REDRAW_START = 0.16; // seconds after firing before the next arrow nocks
const RAIL_REDRAW_DUR = 0.3;

// Viewmodel key light (world space, as the cel shader expects): from the upper right and
// slightly behind, so the camera-facing flank shades into indigo ink, the top and bevels
// stay lit and the round barrel / octagonal breech pick up a crisp two-tone band. Kept
// separate from SHARED_LIGHT_DIR, which tracks the moon per frame.
const VM_LIGHT = new THREE.Vector3(0.35, 0.85, 0.45).normalize();
const VM_RIM_DIR = new THREE.Vector3(-0.55, 0.4, 0.73).normalize();
const VM_SHADOW = 0x243a5e;
const VM_RIM = 0xf6e2b6;
const UP = new THREE.Vector3(0, 1, 0);

/** Lit cel surface for viewmodel parts: fixed viewmodel light, indigo shade, warm paper rim. */
function vmCel(baseColor: number, opts: CelOptions = {}): THREE.ShaderMaterial {
  return createCelMaterial({
    baseColor,
    lightDir: VM_LIGHT,
    shadowColor: VM_SHADOW,
    shadowMix: 0.4,
    shadowDarken: 0.76,
    rimColor: VM_RIM,
    rimDir: VM_RIM_DIR,
    rimPower: 2.6,
    rimStrength: 0.22,
    ...opts,
  });
}

/** Unlit linear-RGB accent; values above 1.0 clear the bloom threshold. */
function hdrMat(r: number, g: number, b: number): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial();
  m.color.setRGB(r, g, b);
  return m;
}

/**
 * Extrude a side profile (shape x = -weaponZ, shape y = weaponY) centred on x = 0.
 * UVs are dropped and normals welded so the bevelled silhouette shades smoothly.
 */
function extrudeProfile(
  build: (s: THREE.Shape) => void,
  width: number,
  bevel: number,
  bevelSize: number,
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  build(shape);
  const depth = Math.max(0.002, width - bevel * 2);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize,
    bevelSegments: 3,
    curveSegments: 10,
    steps: 1,
  });
  geo.translate(0, 0, -depth / 2);
  geo.rotateY(Math.PI / 2); // shape x -> -z (toward the muzzle), extrusion -> x
  geo.deleteAttribute('uv');
  geo.deleteAttribute('normal');
  const welded = mergeVertices(geo, 1e-4);
  welded.computeVertexNormals();
  return welded;
}

/** Clean warm star-burst muzzle flash: bright core, soft halo and smooth tapered rays (no gaps). */
function createPaperFlashTexture(): THREE.CanvasTexture {
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  const data = img.data;
  const half = S / 2;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = (x + 0.5 - half) / half;
      const dy = (y + 0.5 - half) / half;
      const r = Math.min(1, Math.hypot(dx, dy));
      const ang = Math.atan2(dy, dx);
      const core = Math.exp(-r * r * 22);
      const halo = Math.pow(1 - r, 3.0) * 0.4;
      // 4 long cardinal rays + 4 shorter diagonal rays, tapering smoothly to zero at the edge.
      const rays = Math.pow(Math.abs(Math.cos(ang * 2)), 26) * Math.pow(1 - r, 2.5);
      const fine = Math.pow(Math.abs(Math.sin(ang * 2)), 44) * Math.pow(1 - r, 3.2) * 0.65;
      const a = (1 - Math.exp(-(core + halo + rays + fine) * 1.4)) * (1 - smoothstep(0.84, 1, r));
      const i = (y * S + x) * 4;
      data[i] = 255;
      data[i + 1] = 246;
      data[i + 2] = 226;
      data[i + 3] = Math.round(clamp(a, 0, 1) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Collapse a rigid subtree of static view-model meshes into one mesh per material.
 * Sprites/lights are re-parented to `root` with their baked transform; anything in
 * `keep` (animated groups/markers) is left untouched.
 */
function mergeStatic(root: THREE.Group, keep: ReadonlySet<THREE.Object3D> = new Set()): void {
  const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const meshes: THREE.Mesh[] = [];
  const walk = (obj: THREE.Object3D, parentMat: THREE.Matrix4): void => {
    for (const child of [...obj.children]) {
      if (keep.has(child)) continue;
      child.updateMatrix();
      const rel = new THREE.Matrix4().multiplyMatrices(parentMat, child.matrix);
      if ((child as THREE.Sprite).isSprite || (child as THREE.Light).isLight) {
        root.add(child);
        rel.decompose(child.position, child.quaternion, child.scale);
        continue;
      }
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        const mat = mesh.material as THREE.Material;
        const g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
        for (const name of Object.keys(g.attributes)) {
          if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
        }
        g.applyMatrix4(rel);
        const bag = buckets.get(mat);
        if (bag) bag.push(g);
        else buckets.set(mat, [g]);
        meshes.push(mesh);
        walk(mesh, rel);
      } else {
        walk(child, rel);
      }
    }
  };
  walk(root, new THREE.Matrix4());
  for (const mesh of meshes) mesh.removeFromParent();
  for (const [mat, list] of buckets) {
    const merged = list.length === 1 ? list[0]! : mergeGeometries(list, false)!;
    if (list.length !== 1) for (const g of list) g.dispose();
    const mesh = new THREE.Mesh(merged, mat);
    mesh.frustumCulled = false;
    root.add(mesh);
  }
}

/**
 * Procedural view-model weapon. Shared ammo/reload state and animation with a
 * distinct model and tuning per WeaponDef: Sumi Repeater (pulse), Tanegashima
 * matchlock (breacher) and Hankyu greatbow (rail).
 * Attached to the camera; +X right, +Y up, muzzle toward -Z. The camera views the
 * gun's -X flank, so locks, crests, markings and controls all sit on that side.
 */
export class Weapon {
  readonly group = new THREE.Group();
  readonly muzzle = new THREE.Object3D();
  readonly def: WeaponDef;
  private readonly mag = new THREE.Group();
  private magBaseY = 0;
  private magBaseZ = -0.12;
  private charging!: THREE.Object3D;
  private chargingBaseZ = 0;
  private flashScale = 1;
  private flash!: THREE.Sprite;
  private flashMat!: THREE.SpriteMaterial;
  private flashLight!: THREE.PointLight;
  private readonly audio: AudioEngine;
  private readonly ammoStore: AmmoSource;
  private readonly reloadTx = new ReloadTransaction();

  ammo: number;
  reloading = false;
  reloadT = 0;
  private reloadStage = 0;
  cooldown = 0;
  bloom = 0;
  triggerReleasedAt = 0;
  private swingActive = false;
  private swingT = 0;
  private swingDur: number = WAKIZASHI.SWING_INTERVAL;
  private swingIndex = 0;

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

  // Hankyu (rail) string / arrow animation state.
  private railStringUpper!: THREE.Mesh;
  private railStringLower!: THREE.Mesh;
  private railServing!: THREE.Mesh;
  private railDraw = 1; // 0 = string at rest, 1 = fully drawn
  private railNockZ = RAIL_REST_Z + RAIL_DRAW_BACK;
  private railFlyStartZ = RAIL_REST_Z + RAIL_DRAW_BACK;
  private railShotT = 10; // seconds since last shot; 10 = settled
  private railReloadDraw0 = 0; // string draw when the current reload began
  private readonly railDir = new THREE.Vector3();
  private readonly railNock = new THREE.Vector3();

  constructor(camera: THREE.PerspectiveCamera, glowTex: THREE.Texture, audio: AudioEngine, def: WeaponDef, ammoStore: AmmoSource) {
    this.audio = audio;
    this.def = def;
    this.ammoStore = ammoStore;
    this.ammo = def.mag;
    const g = this.group;
    if (def.id === 'rail') {
      g.position.copy(RAIL_HIP_POS);
      g.rotation.copy(RAIL_HIP_ROT);
      g.scale.setScalar(RAIL_HIP_SCALE);
    } else {
      g.position.copy(HIP_POS);
    }
    camera.add(g);

    // Shared viewmodel palette: lit cel surfaces for bodies/wood/metal, HDR unlit accents
    // (linear RGB > 1 so the bloom pass lifts gold, washi, teal lens and the match ember).
    const iron = vmCel(0x3d4550, { shadowMix: 0.3, shadowDarken: 0.8, rimStrength: 0.3, rimPower: 2.3 });
    const dark = vmCel(0x1d1f26, { shadowMix: 0.3, shadowDarken: 0.82, rimStrength: 0.32, rimPower: 2.2 });
    const wood = vmCel(0x8b5632, { shadowMix: 0.34, shadowDarken: 0.8 });
    const woodDark = vmCel(0x603a24, { shadowMix: 0.34, shadowDarken: 0.8 });
    const brass = vmCel(0xc8963e, {
      shadowColor: 0x4a3320,
      shadowMix: 0.5,
      shadowDarken: 0.64,
      rimColor: 0xfff0c8,
      rimStrength: 0.42,
      rimPower: 2.2,
      emissive: new THREE.Color().setRGB(1.5, 0.86, 0.24),
      emissiveStrength: 0.16,
    });
    const verm = vmCel(0xb8402a, {
      shadowColor: 0x3c1a1e,
      shadowMix: 0.45,
      shadowDarken: 0.7,
      emissive: new THREE.Color().setRGB(1.2, 0.2, 0.1),
      emissiveStrength: 0.12,
    });
    const cord = vmCel(0xd8c495, { shadowMix: 0.34, shadowDarken: 0.78 });
    const cream = vmCel(0xe6d8b6, { shadowMix: 0.32, shadowDarken: 0.8 });
    const hdrGold = hdrMat(1.75, 1.02, 0.3);
    const hdrWashi = hdrMat(1.24, 1.13, 0.9);
    const hdrTeal = hdrMat(0.3, 1.7, 2.0);
    const hdrEmber = hdrMat(2.9, 1.15, 0.38);
    const hdrRed = hdrMat(2.5, 0.66, 0.4);

    const mesh = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      x = 0,
      y = 0,
      z = 0,
      rx = 0,
      ry = 0,
      rz = 0,
    ): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, rz);
      return m;
    };
    const add = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      x = 0,
      y = 0,
      z = 0,
      rx = 0,
      ry = 0,
      rz = 0,
    ): THREE.Mesh => {
      const m = mesh(geo, mat, x, y, z, rx, ry, rz);
      g.add(m);
      return m;
    };
    // Selective sumi contours on the big masses (shared inverted-hull material).
    const inkMat = createOutlineMaterial(0.0038);
    const ink = <T extends THREE.Mesh>(m: T): T => {
      const o = new THREE.Mesh(m.geometry, inkMat);
      o.userData.inkOutline = true;
      m.add(o);
      return m;
    };
    const strut = (
      a: THREE.Vector3,
      b: THREE.Vector3,
      r: number,
      mat: THREE.Material,
      parent: THREE.Object3D = g,
      seg = 8,
    ): THREE.Mesh => {
      const dir = new THREE.Vector3().subVectors(b, a);
      const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, dir.length(), seg), mat);
      m.position.addVectors(a, b).multiplyScalar(0.5);
      m.quaternion.setFromUnitVectors(UP, dir.normalize());
      parent.add(m);
      return m;
    };
    const glowSprite = (color: THREE.Color, scale: number): THREE.Sprite => {
      const mat = new THREE.SpriteMaterial({
        map: glowTex,
        color,
        transparent: true,
        opacity: 0.8,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const s = new THREE.Sprite(mat);
      s.scale.setScalar(scale);
      return s;
    };

    if (def.kind === 'melee') {
      // Wakizashi: curved single-edged blade, iron guard, wrapped grip and vermilion cord, ink contours.
      const steel = vmCel(0xcbd5d8, { shadowColor: 0x2b3b56, shadowMix: 0.4, shadowDarken: 0.7, rimStrength: 0.4, rimPower: 2.1 });
      const steelEdge = vmCel(0xf2ead6, { shadowColor: 0x4a5a72, shadowMix: 0.32, shadowDarken: 0.75, rimStrength: 0.55, rimPower: 2.4 });
      const ironDark = vmCel(0x1d1f26, { shadowMix: 0.3, shadowDarken: 0.82, rimStrength: 0.32, rimPower: 2.2 });
      const blade = add(
        extrudeProfile((s) => {
          s.moveTo(0.025, 0.03);
          s.quadraticCurveTo(0.36, 0.075, 0.62, 0.094);
          s.quadraticCurveTo(0.73, 0.095, 0.8, 0.062); // upturned kissaki
          s.quadraticCurveTo(0.69, 0.014, 0.58, -0.016); // edge curve into tip
          s.quadraticCurveTo(0.34, -0.035, 0.025, -0.042);
          s.closePath();
        }, 0.014, 0.003, 0.002),
        steel,
        0,
        0.012,
        0,
      );
      ink(blade);
      // Bright cutting edge and a short gold hamon inlay near the guard.
      add(new THREE.BoxGeometry(0.01, 0.012, 0.55), steelEdge, 0, -0.018, -0.32, 0, 0, -0.035);
      add(new THREE.BoxGeometry(0.016, 0.009, 0.12), hdrGold, 0, 0.012, -0.09);
      // Iron guard (tsuba), brass collar (habaki) and pommel.
      const guard = add(new RoundedBoxGeometry(0.062, 0.15, 0.024, 3, 0.009), ironDark, 0, 0, -0.028);
      ink(guard);
      add(new RoundedBoxGeometry(0.024, 0.068, 0.056, 2, 0.006), brass, 0, 0.012, -0.065);
      // Wrapped grip: dark lacquer core with cream cord bands and vermilion end wrap.
      const grip = add(new RoundedBoxGeometry(0.042, 0.06, 0.19, 3, 0.014), dark, 0, -0.002, 0.088, 0.1, 0, 0);
      ink(grip);
      for (let i = 0; i < 6; i++) {
        const z = 0.006 + i * 0.032;
        const wrap = add(new RoundedBoxGeometry(0.047, 0.065, 0.014, 2, 0.004), i === 5 ? verm : cord, 0, -0.002 + z * 0.1, z, 0.1, 0, (i % 2 === 0 ? 1 : -1) * 0.16);
        wrap.scale.set(0.94, 1.0, 0.9);
      }
      add(new RoundedBoxGeometry(0.05, 0.068, 0.032, 2, 0.009), brass, 0, 0.012, 0.19);
      add(new THREE.SphereGeometry(0.018, 10, 8), hdrTeal, 0, 0.012, 0.208);
      const bladePos = new THREE.Vector3(0.34, -0.285, -0.5);
      g.position.copy(bladePos);
      g.rotation.set(0.34, 0.52, 0.22);
      mergeStatic(g);
      g.traverse((o) => {
        o.frustumCulled = false;
      });
      return;
    }

    const muzzlePos = new THREE.Vector3();
    const flashColor = new THREE.Color();
    let lightColor = 0xc8963e;
    let chargingHandle!: THREE.Mesh;
    let magBodySize: [number, number, number, number] = [0.054, 0.19, 0.088, 0.014];
    let magStripColor: THREE.Material = hdrGold;
    let magBaseColor: THREE.Material = brass;
    let magBodyColor: THREE.Material = dark;

    if (def.id === 'pulse') {
      // Sumi Repeater: indigo-lacquer receiver and stock with brass/gold trim and teal HDR
      // indicators, vermilion cord wraps, a calligraphy brush and inkwell canister on the
      // camera-facing left flank, and a hooded holo sight whose dot sits at (0, 0.132, -0.25).
      const body = vmCel(0x36567f, { shadowMix: 0.36, shadowDarken: 0.74 });
      ink(add(new RoundedBoxGeometry(0.082, 0.098, 0.34, 3, 0.014), body, 0, 0.03, -0.12));
      add(new RoundedBoxGeometry(0.066, 0.036, 0.3, 2, 0.01), dark, 0, 0.088, -0.15);
      add(new RoundedBoxGeometry(0.086, 0.03, 0.12, 2, 0.01), brass, 0, 0.014, -0.2);
      // Stock with vermilion cord wraps, wood cheek rest and ink butt pad
      ink(add(new RoundedBoxGeometry(0.062, 0.092, 0.2, 3, 0.016), body, 0, 0.012, 0.135));
      add(new RoundedBoxGeometry(0.068, 0.105, 0.026, 2, 0.01), dark, 0, 0.0, 0.238);
      add(new RoundedBoxGeometry(0.05, 0.032, 0.15, 2, 0.01), wood, 0, 0.07, 0.12);
      add(new RoundedBoxGeometry(0.018, 0.024, 0.08, 2, 0.007), dark, -0.034, 0.036, 0.088);
      for (const z of [0.068, 0.098, 0.128]) {
        add(new RoundedBoxGeometry(0.067, 0.098, 0.014, 2, 0.006), verm, 0, 0.012, z);
      }
      // Grip + trigger guard + trigger
      ink(add(new RoundedBoxGeometry(0.052, 0.135, 0.078, 3, 0.016), dark, 0, -0.078, 0.04, -0.3));
      add(new RoundedBoxGeometry(0.016, 0.014, 0.095, 2, 0.005), dark, 0, -0.036, -0.035);
      add(new RoundedBoxGeometry(0.012, 0.045, 0.014, 2, 0.004), brass, 0, -0.028, -0.025, 0.25);
      // Handguard / shroud
      ink(add(new RoundedBoxGeometry(0.074, 0.08, 0.28, 3, 0.016), body, 0, 0.035, -0.43));
      add(new RoundedBoxGeometry(0.08, 0.026, 0.16, 2, 0.008), brass, 0, 0.08, -0.42);
      // Barrel, lacquer brake collars and a teal HDR charge ring
      add(new THREE.CylinderGeometry(0.017, 0.017, 0.26, 12), iron, 0, 0.04, -0.64, Math.PI / 2);
      ink(add(new THREE.CylinderGeometry(0.031, 0.037, 0.08, 14), iron, 0, 0.04, -0.765, Math.PI / 2));
      add(new THREE.CylinderGeometry(0.039, 0.039, 0.014, 14), verm, 0, 0.04, -0.74, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.024, 0.024, 0.012, 12), verm, 0, 0.04, -0.807, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.0195, 0.0195, 0.012, 12), hdrTeal, 0, 0.04, -0.6, Math.PI / 2);
      // Under-barrel rail
      add(new RoundedBoxGeometry(0.04, 0.024, 0.2, 2, 0.008), dark, 0, -0.012, -0.42);
      // HDR gold inlay strips, teal indicator, vermilion marker and washi label on the flanks
      add(new THREE.BoxGeometry(0.005, 0.012, 0.2), hdrGold, 0.0385, 0.052, -0.43);
      add(new THREE.BoxGeometry(0.005, 0.012, 0.2), hdrGold, -0.0385, 0.052, -0.43);
      add(new THREE.BoxGeometry(0.004, 0.012, 0.06), hdrTeal, -0.0385, 0.032, -0.37);
      add(new THREE.BoxGeometry(0.004, 0.018, 0.05), verm, -0.042, 0.05, -0.015);
      add(new THREE.BoxGeometry(0.005, 0.01, 0.08), hdrWashi, -0.0325, 0.035, 0.178);
      add(new RoundedBoxGeometry(0.03, 0.014, 0.02, 2, 0.004), dark, 0, 0.113, 0.012);
      // Calligraphy brush slung on the left: wooden handle, gold ferrule, dark bristles, vermilion tie
      add(new THREE.CylinderGeometry(0.011, 0.013, 0.24, 8), wood, -0.06, 0.006, -0.26, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.014, 0.014, 0.022, 8), hdrGold, -0.06, 0.006, -0.39, Math.PI / 2);
      add(new THREE.ConeGeometry(0.026, 0.1, 8), dark, -0.06, 0.006, -0.45, -Math.PI / 2);
      add(new RoundedBoxGeometry(0.026, 0.026, 0.032, 2, 0.007), verm, -0.06, 0.006, -0.16);
      add(new RoundedBoxGeometry(0.03, 0.014, 0.03, 2, 0.005), dark, -0.047, 0.014, -0.16);
      // Inkwell canister on the left flank: ink body, teal gauge band, brass rim, vermilion cap
      add(new THREE.CylinderGeometry(0.024, 0.026, 0.075, 10), dark, -0.056, 0.022, -0.09);
      add(new THREE.CylinderGeometry(0.0268, 0.0268, 0.008, 10), hdrTeal, -0.056, 0.036, -0.09);
      add(new THREE.CylinderGeometry(0.028, 0.028, 0.012, 10), brass, -0.056, 0.062, -0.09);
      add(new THREE.CylinderGeometry(0.012, 0.012, 0.014, 8), verm, -0.056, 0.072, -0.09);
      // Hooded holo sight: base, two posts, top bar with gold trim, HDR teal dot at y = 0.132
      add(new RoundedBoxGeometry(0.056, 0.016, 0.07, 2, 0.006), dark, 0, 0.106, -0.25);
      add(new THREE.BoxGeometry(0.008, 0.05, 0.016), dark, 0.032, 0.133, -0.25);
      add(new THREE.BoxGeometry(0.008, 0.05, 0.016), dark, -0.032, 0.133, -0.25);
      add(new THREE.BoxGeometry(0.072, 0.008, 0.016), dark, 0, 0.16, -0.25);
      add(new THREE.BoxGeometry(0.04, 0.003, 0.018), hdrGold, 0, 0.1655, -0.25);
      add(new THREE.BoxGeometry(0.003, 0.022, 0.018), hdrGold, 0.0365, 0.133, -0.25);
      add(new THREE.BoxGeometry(0.003, 0.022, 0.018), hdrGold, -0.0365, 0.133, -0.25);
      const dot = add(new THREE.SphereGeometry(0.006, 10, 8), hdrTeal, 0, 0.132, -0.25);
      dot.renderOrder = 3;
      const halo = glowSprite(new THREE.Color().setRGB(0.35, 1.6, 2.2), 0.042);
      halo.position.set(0, 0, 0.002);
      dot.add(halo);
      // Charging handle on the camera-facing left side with a gold HDR knob
      chargingHandle = mesh(new RoundedBoxGeometry(0.026, 0.022, 0.05, 2, 0.007), dark, -0.05, 0.075, -0.03);
      chargingHandle.add(mesh(new THREE.SphereGeometry(0.009, 8, 6), hdrGold, -0.015, 0, 0));
      this.chargingBaseZ = -0.03;
      this.magBaseY = -0.043;
      this.magBaseZ = -0.135;
      this.mag.position.set(0, this.magBaseY, this.magBaseZ);
      magBodySize = [0.054, 0.19, 0.088, 0.014];
      magBodyColor = dark;
      magStripColor = hdrGold;
      magBaseColor = brass;
      muzzlePos.set(0, 0.04, -0.84);
      flashColor.setRGB(2.3, 1.5, 0.7); // HDR lantern gold-white
      lightColor = 0xc8963e;
      this.flashScale = 1.0;
    } else if (def.id === 'breacher') {
      // Tanegashima matchlock (hero): sculpted lacquered stock with curved comb and brass butt
      // plate, pistol grip, trigger guard loop, long fore-end with brass nose cap and ramrod,
      // octagonal-to-round barrel with three brass bands and a flared muzzle, brass matchlock
      // (serpentine + burning cord) on the camera-facing left flank, gold crest and washi strip,
      // ghost-ring rear sight and front bead both on the x = 0, y = 0.146 line.
      const butt = add(
        extrudeProfile((s) => {
          s.moveTo(-0.272, 0.046); // heel (z = +0.272)
          s.quadraticCurveTo(-0.228, 0.062, -0.19, 0.064); // comb / cheek rest
          s.bezierCurveTo(-0.135, 0.064, -0.095, 0.055, -0.06, 0.043); // comb into wrist
          s.quadraticCurveTo(-0.025, 0.034, 0.0, 0.036);
          s.lineTo(0.045, 0.032); // rear of fore-end join (z = -0.045)
          s.lineTo(0.045, -0.018);
          s.bezierCurveTo(0.02, -0.021, -0.02, -0.024, -0.05, -0.032); // concave under-wrist
          s.bezierCurveTo(-0.09, -0.041, -0.15, -0.066, -0.2, -0.078); // belly
          s.quadraticCurveTo(-0.24, -0.088, -0.272, -0.094); // toe
          s.closePath();
        }, 0.058, 0.007, 0.006),
        wood,
        0,
        0,
        0,
      );
      ink(butt);
      // Brass butt plate
      ink(add(new RoundedBoxGeometry(0.062, 0.158, 0.016, 3, 0.007), brass, 0, -0.024, 0.276));
      // Pistol grip with brass cap and vermilion cord wrap
      const grip = ink(add(new RoundedBoxGeometry(0.05, 0.15, 0.075, 3, 0.018), woodDark, 0, -0.086, 0.078, -0.3));
      grip.add(mesh(new RoundedBoxGeometry(0.056, 0.018, 0.082, 2, 0.008), brass, 0, -0.075, 0.002));
      grip.add(mesh(new RoundedBoxGeometry(0.058, 0.034, 0.083, 2, 0.011), verm, 0, -0.03, 0.001));
      // Trigger guard loop + trigger
      const guardGeo = new THREE.TorusGeometry(0.05, 0.0046, 6, 20, Math.PI);
      guardGeo.rotateZ(Math.PI);
      guardGeo.rotateY(Math.PI / 2);
      const guard = add(guardGeo, brass, 0, -0.005, -0.058);
      guard.scale.set(1, 0.8, 1);
      add(new RoundedBoxGeometry(0.01, 0.032, 0.012, 2, 0.004), brass, 0, -0.025, -0.062, -0.28);
      // Fore-end: long stock cradling the barrel, ending in a brass nose cap
      const fore = add(
        extrudeProfile((s) => {
          s.moveTo(0.03, 0.032); // rear (z = -0.03)
          s.quadraticCurveTo(0.08, 0.043, 0.12, 0.047);
          s.lineTo(0.6, 0.049);
          s.quadraticCurveTo(0.655, 0.048, 0.675, 0.034); // tip (z = -0.675)
          s.quadraticCurveTo(0.668, 0.012, 0.65, 0.008);
          s.lineTo(0.12, 0.005);
          s.quadraticCurveTo(0.06, -0.013, 0.03, -0.016);
          s.closePath();
        }, 0.05, 0.006, 0.005),
        wood,
        0,
        0,
        0,
      );
      ink(fore);
      // Vermilion cord wrap on the wrist and around the fore-end before the sleeve
      add(new RoundedBoxGeometry(0.068, 0.066, 0.026, 2, 0.01), verm, 0, 0.004, 0.022);
      add(new RoundedBoxGeometry(0.058, 0.056, 0.026, 2, 0.009), verm, 0, 0.022, -0.465);
      // Brass nose cap + finial at the fore-end tip
      ink(add(new RoundedBoxGeometry(0.058, 0.062, 0.05, 3, 0.012), brass, 0, 0.027, -0.668));
      add(new THREE.SphereGeometry(0.011, 10, 8), brass, 0, 0.018, -0.694);
      // Brass ramrod thimbles, wooden ramrod, brass tip and rear cap
      for (const z of [-0.545, -0.615]) {
        add(new THREE.CylinderGeometry(0.0105, 0.0105, 0.022, 10), brass, 0, -0.01, z, Math.PI / 2);
      }
      add(new THREE.CylinderGeometry(0.0062, 0.0062, 0.46, 10), cord, 0, -0.01, -0.47, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.008, 0.008, 0.032, 10), brass, 0, -0.01, -0.71, Math.PI / 2);
      add(new THREE.SphereGeometry(0.0086, 10, 8), brass, 0, -0.01, -0.728);
      add(new THREE.CylinderGeometry(0.0078, 0.0078, 0.022, 10), brass, 0, -0.01, -0.238, Math.PI / 2);
      // Sliding fore-grip (charging handle): lacquered sleeve with vermilion cord wraps and brass lips
      chargingHandle = mesh(new RoundedBoxGeometry(0.068, 0.066, 0.19, 3, 0.016), woodDark, 0, 0.028, -0.35);
      ink(chargingHandle);
      for (const z of [-0.06, 0, 0.06]) {
        chargingHandle.add(mesh(new RoundedBoxGeometry(0.072, 0.07, 0.014, 2, 0.006), verm, 0, 0, z));
      }
      for (const z of [-0.088, 0.088]) {
        chargingHandle.add(mesh(new RoundedBoxGeometry(0.072, 0.07, 0.016, 2, 0.006), brass, 0, 0, z));
      }
      this.chargingBaseZ = -0.35;
      // Barrel: octagonal breech (z -0.16..-0.52), three brass bands, tapered round section,
      // flared muzzle, brass crown and dark bore. Axis at y = 0.07, x = 0.
      ink(add(new THREE.CylinderGeometry(0.024, 0.02, 0.36, 8, 1, false, Math.PI / 8), iron, 0, 0.07, -0.34, Math.PI / 2));
      add(new THREE.CylinderGeometry(0.025, 0.025, 0.028, 8, 1, false, Math.PI / 8), brass, 0, 0.07, -0.52, Math.PI / 2);
      ink(add(new THREE.CylinderGeometry(0.019, 0.0155, 0.335, 14), iron, 0, 0.07, -0.6975, Math.PI / 2));
      add(new THREE.CylinderGeometry(0.0205, 0.0205, 0.02, 14), brass, 0, 0.07, -0.7, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.0195, 0.0195, 0.018, 14), brass, 0, 0.07, -0.842, Math.PI / 2);
      ink(add(new THREE.CylinderGeometry(0.016, 0.0245, 0.072, 14), iron, 0, 0.07, -0.889, Math.PI / 2));
      add(new THREE.CylinderGeometry(0.0265, 0.0265, 0.016, 14), brass, 0, 0.07, -0.929, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.0145, 0.0145, 0.006, 12), dark, 0, 0.07, -0.9385, Math.PI / 2);
      // Brass matchlock on the camera-facing left flank: plate, inset panel, screws, flash pan
      add(new RoundedBoxGeometry(0.012, 0.064, 0.17, 3, 0.006), brass, -0.028, 0.022, -0.095);
      add(new RoundedBoxGeometry(0.007, 0.044, 0.125, 2, 0.005), dark, -0.0345, 0.022, -0.098);
      for (const z of [-0.028, -0.162]) {
        add(new THREE.CylinderGeometry(0.0046, 0.0046, 0.01, 8), brass, -0.039, 0.048, z, 0, 0, Math.PI / 2);
      }
      add(new RoundedBoxGeometry(0.024, 0.014, 0.042, 2, 0.005), brass, -0.026, 0.056, -0.15);
      add(new RoundedBoxGeometry(0.01, 0.014, 0.02, 2, 0.004), dark, -0.036, 0.068, -0.172, 0.5);
      // Serpentine (match holder): pivot boss, two arms, jaws, burning match cord and HDR ember
      add(new THREE.CylinderGeometry(0.011, 0.011, 0.016, 12), brass, -0.041, 0.024, -0.07, 0, 0, Math.PI / 2);
      strut(new THREE.Vector3(-0.045, 0.026, -0.072), new THREE.Vector3(-0.047, 0.072, -0.102), 0.0052, iron);
      strut(new THREE.Vector3(-0.047, 0.072, -0.102), new THREE.Vector3(-0.045, 0.068, -0.148), 0.0048, iron);
      add(new RoundedBoxGeometry(0.012, 0.013, 0.022, 2, 0.004), brass, -0.045, 0.068, -0.152);
      strut(new THREE.Vector3(-0.046, 0.09, -0.157), new THREE.Vector3(-0.042, 0.058, -0.153), 0.0038, cord);
      add(new THREE.SphereGeometry(0.006, 10, 8), hdrEmber, -0.0415, 0.057, -0.1525);
      const emberGlow = glowSprite(new THREE.Color().setRGB(2.6, 0.95, 0.3), 0.045);
      emberGlow.position.set(-0.0415, 0.057, -0.1525);
      g.add(emberGlow);
      // Rear ghost-ring sight on the breech: ring centre stays at (0, 0.146, -0.20) for ADS
      add(new RoundedBoxGeometry(0.03, 0.016, 0.055, 2, 0.005), dark, 0, 0.096, -0.2);
      add(new RoundedBoxGeometry(0.011, 0.038, 0.016, 2, 0.004), brass, 0, 0.112, -0.2);
      add(new THREE.TorusGeometry(0.021, 0.0042, 8, 24), hdrGold, 0, 0.146, -0.2);
      // Front bead on a slender post over the third band: bead at (0, 0.146, -0.86)
      add(new RoundedBoxGeometry(0.018, 0.012, 0.034, 2, 0.004), brass, 0, 0.088, -0.86);
      add(new RoundedBoxGeometry(0.007, 0.052, 0.01, 2, 0.003), dark, 0, 0.114, -0.86);
      add(new THREE.SphereGeometry(0.0058, 10, 8), hdrGold, 0, 0.146, -0.86);
      // Washi marking strip with ink ticks and hanko, gold crest mon on both flanks
      add(new THREE.BoxGeometry(0.005, 0.03, 0.105), hdrWashi, -0.0305, 0.03, 0.14);
      for (const z of [0.108, 0.152]) {
        add(new THREE.BoxGeometry(0.0025, 0.013, 0.008), dark, -0.0333, 0.032, z);
      }
      add(new THREE.BoxGeometry(0.0025, 0.011, 0.011), verm, -0.0333, 0.029, 0.183);
      for (const x of [-0.0305, 0.0305]) {
        add(new THREE.CylinderGeometry(0.016, 0.016, 0.006, 18), hdrGold, x, -0.01, 0.148, 0, 0, Math.PI / 2);
        add(new THREE.CylinderGeometry(0.0065, 0.0065, 0.007, 12), dark, x * 1.04, -0.01, 0.148, 0, 0, Math.PI / 2);
      }
      // Ammo / match box (mag) tucked under the fore-end, drops out on reload
      this.magBaseY = 0.002;
      this.magBaseZ = -0.205;
      this.mag.position.set(0, this.magBaseY, this.magBaseZ);
      magBodySize = [0.056, 0.1, 0.085, 0.014];
      magBodyColor = woodDark;
      magStripColor = verm;
      magBaseColor = brass;
      muzzlePos.set(0, 0.07, -0.942);
      flashColor.setRGB(2.7, 1.15, 0.45); // HDR black-powder vermilion
      lightColor = 0xc8402a;
      this.flashScale = 1.45;
    } else {
      // Hankyu greatbow: asymmetric Japanese bow (long upper limb, short lower), lacquered
      // riser with wrapped grip and maki-e crest, segmented bamboo limbs with cord bindings,
      // cream string, nocked arrow (charging handle) and a quiver of three arrows (mag).
      const riser = add(
        extrudeProfile((s) => {
          s.moveTo(0.1, 0.108); // top rear (z = -0.10)
          s.lineTo(0.165, 0.108); // top front (z = -0.165)
          s.quadraticCurveTo(0.188, 0.06, 0.176, 0.0); // forward belly
          s.quadraticCurveTo(0.188, -0.06, 0.162, -0.108);
          s.lineTo(0.1, -0.108);
          s.quadraticCurveTo(0.08, -0.05, 0.086, 0.0); // back of grip
          s.quadraticCurveTo(0.08, 0.05, 0.1, 0.108);
          s.closePath();
        }, 0.054, 0.007, 0.006),
        wood,
        0,
        0,
        0,
      );
      ink(riser);
      // Wrapped grip (dark cord) with gold HDR bands, vermilion wraps and a gold crest disc
      add(new RoundedBoxGeometry(0.06, 0.125, 0.068, 3, 0.016), dark, 0, 0, -0.128);
      for (const y of [0.064, -0.064]) {
        add(new RoundedBoxGeometry(0.062, 0.012, 0.074, 2, 0.005), hdrGold, 0, y, -0.128);
      }
      for (const y of [0.082, -0.082]) {
        add(new RoundedBoxGeometry(0.06, 0.014, 0.072, 2, 0.005), verm, 0, y, -0.13);
      }
      add(new THREE.CylinderGeometry(0.016, 0.016, 0.006, 18), hdrGold, 0.031 * RAIL_MIRROR, 0, -0.128, 0, 0, Math.PI / 2);
      add(new THREE.CylinderGeometry(0.0065, 0.0065, 0.007, 12), dark, 0.032 * RAIL_MIRROR, 0, -0.128, 0, 0, Math.PI / 2);
      // Arrow shelf on the right flank and horn limb sockets above/below the riser
      add(new RoundedBoxGeometry(0.034, 0.012, 0.05, 2, 0.004), dark, 0.022, 0.036, -0.155);
      add(new RoundedBoxGeometry(0.044, 0.026, 0.068, 2, 0.009), dark, 0, 0.104, -0.155);
      add(new RoundedBoxGeometry(0.044, 0.026, 0.068, 2, 0.009), dark, 0, -0.104, -0.155);
      // Smooth tapered limbs built from overlapping tapered segments, joint spheres and cord bindings
      const limbR = (a: THREE.Vector3, b: THREE.Vector3, ra: number, rb: number, mat: THREE.Material): THREE.Mesh => {
        const dir = new THREE.Vector3().subVectors(b, a);
        const m = new THREE.Mesh(new THREE.CylinderGeometry(rb, ra, dir.length() * 1.03, 10), mat);
        m.position.addVectors(a, b).multiplyScalar(0.5);
        m.quaternion.setFromUnitVectors(UP, dir.normalize());
        g.add(m);
        return m;
      };
      const buildLimb = (pts: THREE.Vector3[], radii: number[]): void => {
        for (let i = 0; i < pts.length - 1; i++) {
          limbR(pts[i], pts[i + 1], radii[i], radii[i + 1], wood);
        }
        for (let i = 1; i < pts.length - 1; i++) {
          const p = pts[i];
          const r = radii[i];
          add(new THREE.SphereGeometry(r * 1.02, 10, 8), wood, p.x, p.y, p.z);
          if (i === 1 || i === 3) {
            const d = new THREE.Vector3().subVectors(pts[i + 1], pts[i - 1]).normalize();
            limbR(p.clone().addScaledVector(d, -0.012), p.clone().addScaledVector(d, 0.012), r * 1.18, r * 1.18, verm);
          }
        }
      };
      const upperPts = [
        new THREE.Vector3(0, 0.105, -0.155),
        new THREE.Vector3(0, 0.185, -0.195),
        new THREE.Vector3(0, 0.275, -0.265),
        new THREE.Vector3(0, 0.355, -0.36),
        new THREE.Vector3(0, 0.41, -0.475),
        new THREE.Vector3(0, 0.435, -0.6),
      ];
      const upperRadii = [0.022, 0.02, 0.0175, 0.015, 0.012, 0.009];
      const lowerPts = [
        new THREE.Vector3(0, -0.105, -0.155),
        new THREE.Vector3(0, -0.16, -0.2),
        new THREE.Vector3(0, -0.2, -0.29),
        new THREE.Vector3(0, -0.222, -0.395),
        new THREE.Vector3(0, -0.228, -0.5),
        new THREE.Vector3(0, -0.228, -0.6),
      ];
      const lowerRadii = [0.021, 0.019, 0.0165, 0.014, 0.0115, 0.0085];
      buildLimb(upperPts, upperRadii);
      buildLimb(lowerPts, lowerRadii);
      // HDR gold nock tips plus an animated cream string: two segments from the limb tips to
      // the moving nock point (collinear at rest, a visible V when drawn) and a vermilion
      // centre serving that rides the nock.
      add(new THREE.SphereGeometry(0.0125, 10, 8), hdrGold, 0, 0.435, RAIL_REST_Z);
      add(new THREE.SphereGeometry(0.012, 10, 8), hdrGold, 0, -0.228, RAIL_REST_Z);
      const stringGeo = new THREE.CylinderGeometry(0.0032, 0.0032, 1, 6);
      this.railStringUpper = add(stringGeo, cream);
      this.railStringLower = add(stringGeo, cream);
      this.railServing = add(new THREE.CylinderGeometry(0.0042, 0.0042, 0.06, 6), verm, RAIL_STRING_X, RAIL_NOCK_Y, RAIL_REST_Z);
      // Nocked arrow (charging handle): shaft spans local z -0.62..0, tip sits at group z -1.22
      const arrowGeo = new THREE.CylinderGeometry(0.0056, 0.0056, 0.62, 8);
      arrowGeo.rotateX(Math.PI / 2);
      arrowGeo.translate(0, 0, -0.31);
      chargingHandle = new THREE.Mesh(arrowGeo, cream);
      chargingHandle.position.set(0.03, 0.045, RAIL_REST_Z);
      const head = new THREE.Mesh(new THREE.ConeGeometry(0.014, 0.058, 6), iron);
      head.rotation.x = -Math.PI / 2;
      head.position.set(0, 0, -0.591);
      chargingHandle.add(head);
      const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.0074, 0.0074, 0.02, 8), brass);
      collar.rotation.x = Math.PI / 2;
      collar.position.set(0, 0, -0.552);
      chargingHandle.add(collar);
      for (let i = 0; i < 3; i++) {
        const finGeo = new THREE.BoxGeometry(0.0018, 0.036, 0.09);
        finGeo.translate(0, 0.02, 0);
        finGeo.rotateZ((i / 3) * Math.PI * 2);
        const fin = new THREE.Mesh(finGeo, hdrRed);
        fin.position.set(0, 0, -0.092);
        chargingHandle.add(fin);
      }
      const shaftWrap = new THREE.Mesh(new THREE.CylinderGeometry(0.0072, 0.0072, 0.014, 8), verm);
      shaftWrap.rotation.x = Math.PI / 2;
      shaftWrap.position.set(0, 0, -0.038);
      chargingHandle.add(shaftWrap);
      const nock = new THREE.Mesh(new THREE.SphereGeometry(0.0095, 8, 6), hdrGold);
      nock.position.set(0, 0, -0.004);
      chargingHandle.add(nock);
      this.chargingBaseZ = RAIL_REST_Z;
      // Quiver (mag) slung on the camera-facing side of the riser so the dip reads on reload
      this.magBaseY = -0.02;
      this.magBaseZ = -0.14;
      this.mag.position.set(0.05 * RAIL_MIRROR, this.magBaseY, this.magBaseZ);
      magBodySize = [0.048, 0.17, 0.07, 0.012];
      magBodyColor = woodDark;
      magStripColor = verm;
      magBaseColor = brass;
      muzzlePos.set(0.03, 0.045, -1.22);
      flashColor.setRGB(2.1, 1.7, 1.0); // HDR gold-white
      lightColor = 0xc8963e;
      this.flashScale = 0.9;
    }

    // Charging handle is animated as a rigid body: wrap it so its static parts merge per material.
    const chargingRoot = new THREE.Group();
    chargingRoot.position.copy(chargingHandle.position);
    chargingRoot.quaternion.copy(chargingHandle.quaternion);
    chargingHandle.position.set(0, 0, 0);
    chargingHandle.quaternion.identity();
    chargingRoot.add(chargingHandle);
    mergeStatic(chargingRoot);
    this.charging = chargingRoot;
    g.add(this.charging);

    // Magazine / quiver / match box (animated during reload)
    this.mag.rotation.x = 0.12;
    const magBody = new THREE.Mesh(
      new RoundedBoxGeometry(magBodySize[0], magBodySize[1], magBodySize[2], 3, magBodySize[3]),
      magBodyColor,
    );
    magBody.position.y = -magBodySize[1] * 0.4;
    ink(magBody);
    this.mag.add(magBody);
    const magStrip = new THREE.Mesh(
      new THREE.BoxGeometry(magBodySize[0] + 0.006, 0.012, magBodySize[2] + 0.006),
      magStripColor,
    );
    magStrip.position.set(0, -magBodySize[1] * 0.26, 0);
    this.mag.add(magStrip);
    const magBase = new THREE.Mesh(
      new RoundedBoxGeometry(magBodySize[0] + 0.008, 0.022, magBodySize[2] + 0.012, 2, 0.008),
      magBaseColor,
    );
    magBase.position.y = -magBodySize[1] * 0.9;
    this.mag.add(magBase);
    if (def.id === 'pulse') {
      // Teal HDR charge pips on the camera-facing side of the cell magazine
      for (const k of [0.3, 0.54]) {
        const pip = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.014, 0.045), hdrTeal);
        pip.position.set(-magBodySize[0] * 0.5 - 0.002, -magBodySize[1] * k, 0);
        this.mag.add(pip);
      }
    } else if (def.id === 'breacher') {
      // Match-cord coil and brass latch on the ammo box
      const coil = new THREE.Mesh(new THREE.TorusGeometry(0.019, 0.0042, 6, 16), cord);
      coil.position.set(-magBodySize[0] * 0.5 - 0.003, -magBodySize[1] * 0.42, 0);
      coil.rotation.y = Math.PI / 2;
      this.mag.add(coil);
      const coil2 = new THREE.Mesh(new THREE.TorusGeometry(0.011, 0.0036, 6, 14), cord);
      coil2.position.set(-magBodySize[0] * 0.5 - 0.004, -magBodySize[1] * 0.42, 0.002);
      coil2.rotation.y = Math.PI / 2;
      this.mag.add(coil2);
      const latch = new THREE.Mesh(new RoundedBoxGeometry(0.012, 0.018, 0.02, 2, 0.004), brass);
      latch.position.set(-magBodySize[0] * 0.5 - 0.003, 0.002, magBodySize[2] * 0.28);
      this.mag.add(latch);
    } else {
      // Quiver rim band + three arrows poking out with vermilion HDR fletching and gold nocks
      const rim = new THREE.Mesh(new RoundedBoxGeometry(magBodySize[0] + 0.008, 0.014, magBodySize[2] + 0.008, 2, 0.006), brass);
      rim.position.y = 0.016;
      this.mag.add(rim);
      for (let i = 0; i < 3; i++) {
        const ax = (i - 1) * 0.015;
        const az = i === 1 ? -0.014 : 0.012;
        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.115, 6), cream);
        shaft.position.set(ax, 0.062, az);
        this.mag.add(shaft);
        const feather = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.05, 0.012), hdrRed);
        feather.position.set(ax, 0.092, az);
        feather.rotation.y = i * 0.8;
        this.mag.add(feather);
        const bead = new THREE.Mesh(new THREE.SphereGeometry(0.0056, 8, 6), hdrGold);
        bead.position.set(ax, 0.121, az);
        this.mag.add(bead);
      }
    }
    g.add(this.mag);
    mergeStatic(this.mag);

    // Muzzle anchor + HDR additive flash
    this.muzzle.position.copy(muzzlePos);
    g.add(this.muzzle);
    this.flashMat = new THREE.SpriteMaterial({
      map: createPaperFlashTexture(),
      color: flashColor,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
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

    // Merge all static meshes by material; keep animated parts and effect objects separate.
    mergeStatic(
      g,
      new Set<THREE.Object3D>([
        this.charging,
        this.mag,
        this.muzzle,
        this.flash,
        this.flashLight,
        ...(def.id === 'rail' ? [this.railStringUpper, this.railStringLower, this.railServing] : []),
      ]),
    );
    g.traverse((o) => {
      o.frustumCulled = false;
    });
    if (def.id === 'rail') this.resetRail();
  }

  get isMelee(): boolean {
    return this.def.kind === 'melee';
  }

  get swinging(): boolean {
    return this.swingActive;
  }

  reset(): void {
    this.ammo = this.def.mag;
    this.reloadTx.cancel();
    this.reloading = false;
    this.reloadT = 0;
    this.reloadStage = 0;
    this.cooldown = 0;
    this.swingActive = false;
    this.swingT = 0;
    this.swingIndex = 0;
    this.bloom = 0;
    this.kick = 0;
    this.kickRoll = 0;
    this.flashT = 0;
    this.adsT = 0;
    this.sprintT = 0;
    this.lowerT = 0;
    this.reloadDur = this.def.reloadTime;
    this.swayX = this.swayY = this.swayTX = this.swayTY = 0;
    if (this.def.id === 'rail') this.resetRail();
  }

  /** Play the raise-from-holster animation after switching weapons. */
  raise(): void {
    this.lowerT = 1;
    this.adsT = 0;
    this.reloadTx.cancel();
    this.reloading = false;
    this.reloadT = 0;
    this.reloadStage = 0;
    this.swingActive = false;
    this.swingT = 0;
    this.swingIndex = 0;
    if (this.def.id === 'rail') this.resetRail();
    if (this.ammo === 0) this.startReload();
  }

  get reloadProgress(): number {
    return this.reloading ? clamp(this.reloadT / this.reloadDur, 0, 1) : 0;
  }

  /** 0 = hip fire, 1 = fully aiming down sights. */
  get adsAmount(): number {
    return this.adsT;
  }

  canFire(): boolean {
    if (this.isMelee) return !this.reloading && this.cooldown <= 0 && this.lowerT < 0.3;
    return !this.reloading && this.cooldown <= 0 && this.ammo > 0 && this.lowerT < 0.3;
  }

  canReload(): boolean {
    const type = this.def.ammoType;
    if (this.isMelee || !type) return false;
    return !this.reloading && this.ammo < this.def.mag && this.ammoStore.get(type) > 0;
  }

  /** Start a blade swing (0/1 diagonal slashes, 2 thrust) with its own cooldown. */
  startSwing(rateMul = 1, index = 0): boolean {
    if (!this.isMelee || !this.canFire()) return false;
    this.cooldown = this.def.fireInterval / Math.max(0.1, rateMul);
    this.swingDur = Math.max(0.16, this.cooldown);
    this.swingT = 0;
    this.swingIndex = index;
    this.swingActive = true;
    return true;
  }

  fire(rateMul = 1): boolean {
    if (this.isMelee || !this.canFire()) return false;
    this.ammo--;
    if (this.ammo === 0) this.startReload();
    this.cooldown = this.def.fireInterval / Math.max(0.1, rateMul);
    this.kick = Math.min(this.kick + (this.def.id === 'breacher' ? 1.5 : this.def.id === 'rail' ? 1.4 : 1), 2.6);
    this.kickRoll += rand(-0.5, 0.5);
    this.flashT = 1;
    this.flashMat.rotation = rand(0, Math.PI * 2);
    this.flash.scale.setScalar(rand(0.3, 0.42) * this.flashScale);
    this.flash.visible = true;
    if (this.def.id === 'rail') {
      this.railFlyStartZ = this.railNockZ;
      this.railShotT = 0;
    }
    this.audio.shoot(this.def.id);
    return true;
  }

  startReload(): boolean {
    const type = this.def.ammoType;
    if (this.isMelee || !type) return false;
    if (this.reloading || !this.reloadTx.start(type, this.def.mag, this.ammo, this.ammoStore)) return false;
    this.reloading = true;
    this.reloadT = 0;
    this.reloadStage = 1;
    if (this.def.id === 'rail') this.railReloadDraw0 = this.railDraw;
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
    if (this.isMelee) {
      this.lowerT = damp(this.lowerT, 0, 11, dt);
      if (this.swingActive) {
        this.swingT += dt;
        if (this.swingT >= this.swingDur) this.swingActive = false;
      }
      this.swayX = damp(this.swayX, this.swayTX, 14, dt);
      this.swayY = damp(this.swayY, this.swayTY, 14, dt);
      this.swayTX = damp(this.swayTX, 0, 11, dt);
      this.swayTY = damp(this.swayTY, 0, 11, dt);
      this.bobT += dt * (3.2 + pose.move * 7.5);
      const bobAmt = pose.move * (1 - this.lowerT);
      const bobX = Math.cos(this.bobT * 0.5) * 0.011 * bobAmt;
      const bobY = Math.abs(Math.sin(this.bobT * 0.5)) * 0.01 * bobAmt - 0.004 * Math.sin(this.bobT * 0.6);
      const k = this.swingActive ? clamp(this.swingT / this.swingDur, 0, 1) : -1;
      const e = k >= 0 ? Math.sin(Math.PI * k) : 0;
      let x = 0.34 + bobX + this.swayX * 0.5;
      let y = -0.285 + bobY - this.swayY * 0.35 - this.lowerT * 0.34;
      let z = -0.5 + this.lowerT * 0.05;
      let rx = 0.34 + this.swayY * 0.8 + this.lowerT * 0.55;
      let ry = 0.52 + this.swayX * 1.0 + this.lowerT * 0.18;
      let rz = 0.22 + this.swayX * 0.5 + this.lowerT * 0.2;
      if (k >= 0) {
        const dir = this.swingIndex % 2 === 0 ? 1 : -1;
        if (this.swingIndex % 3 === 2) {
          // third combo hit: straight thrust
          z -= e * 0.27;
          y += e * 0.05;
          rx -= e * 0.22;
          ry += e * 0.06;
        } else {
          // alternating diagonal slashes
          const arc = Math.sin(Math.PI * k) * (k < 0.5 ? 1.25 : 1);
          x += dir * (-0.13 + arc * 0.28);
          y += e * 0.09;
          rz += dir * (-0.6 + arc * 1.35);
          ry += dir * (-0.42 + arc * 0.92);
          rx += -0.35 + e * 0.75;
        }
      }
      this.group.position.set(x, y, z);
      this.group.rotation.set(rx, ry, rz);
      this.group.visible = !pose.hidden;
      return;
    }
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
        const done = this.reloadTx.complete(this.def.mag, this.ammo, this.ammoStore);
        this.ammo = done.ammo;
        this.audio.reload('done');
      }
    }

    // pose blending
    this.adsT = damp(this.adsT, pose.ads && !this.reloading && !pose.sprint && this.lowerT < 0.4 ? 1 : 0, 16, dt);
    this.sprintT = damp(this.sprintT, pose.sprint && !pose.ads ? 1 : 0, 10, dt);

    // Each optic's centre defines the ADS anchor so its sight lands dead-centre on screen.
    let adsY = ADS_POS.y;
    if (this.def.id === 'breacher') adsY = -0.146; // ghost ring centre (ring at local y = 0.146)
    else if (this.def.id === 'rail') adsY = -0.155; // scope tube centre
    const rail = this.def.id === 'rail';
    const hipPos = rail ? RAIL_HIP_POS : HIP_POS;
    let tx = lerp(hipPos.x, ADS_POS.x, this.adsT);
    let ty = lerp(hipPos.y, adsY, this.adsT);
    let tz = lerp(hipPos.z, ADS_POS.z, this.adsT);
    let rx = lerp(-this.kick * 0.055, -this.kick * 0.022, this.adsT);
    let ry = 0;
    let rz = this.kickRoll * 0.03 * (1 - this.adsT * 0.6);
    if (rail) {
      rx += RAIL_HIP_ROT.x * (1 - this.adsT);
      ry += RAIL_HIP_ROT.y * (1 - this.adsT);
      rz += RAIL_HIP_ROT.z * (1 - this.adsT);
    }

    const sprintPos = rail ? RAIL_SPRINT_POS : SPRINT_POS;
    const sprintRot = rail ? RAIL_SPRINT_ROT : SPRINT_ROT;
    tx = lerp(tx, sprintPos.x, this.sprintT);
    ty = lerp(ty, sprintPos.y, this.sprintT);
    tz = lerp(tz, sprintPos.z, this.sprintT);
    rx = lerp(rx, sprintRot.x, this.sprintT);
    ry = lerp(ry, sprintRot.y, this.sprintT);
    rz = lerp(rz, sprintRot.z, this.sprintT);

    if (rail) {
      // extra bow rock on top of the shared kick
      rx += this.kick * 0.12;
      rz += this.kick * 0.14;
    }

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
    let railLoad = 0;
    if (this.reloading) {
      const rp = clamp(this.reloadT / reloadTime, 0, 1);
      magDrop = clamp((rp - 0.08) / 0.24, 0, 1) * (1 - clamp((rp - 0.48) / 0.26, 0, 1));
      if (rail) {
        // (a) tilt/raise up and side, (c) snap back to the ready aim pose at the end
        railLoad = smoothstep(0, 0.2, rp) * (1 - smoothstep(0.76, 1, rp));
      } else {
        reloadTilt = Math.sin(Math.min(1, rp * 1.08) * Math.PI);
        const pullT = clamp((rp - 0.76) / 0.1, 0, 1);
        const snapT = clamp((rp - 0.86) / 0.07, 0, 1);
        chargePull = pullT * (1 - snapT);
      }
    }

    this.group.position.x =
      tx + bobX + this.swayX * 0.5 * swayScale + reloadTilt * 0.06 + railLoad * RAIL_LOAD_POS.x;
    this.group.position.y =
      ty + bobY + idle - this.swayY * 0.35 * swayScale - reloadTilt * 0.09 - this.lowerT * 0.34 + railLoad * RAIL_LOAD_POS.y;
    this.group.position.z = tz + this.lowerT * 0.05 + railLoad * RAIL_LOAD_POS.z;
    this.group.rotation.x =
      rx + this.swayY * 0.9 * swayScale + reloadTilt * -0.25 + this.lowerT * 0.55 + railLoad * RAIL_LOAD_ROT.x;
    this.group.rotation.y =
      ry + this.swayX * 1.1 * swayScale - reloadTilt * 0.12 + this.lowerT * 0.18 + railLoad * RAIL_LOAD_ROT.y;
    this.group.rotation.z =
      rz + this.swayX * 0.6 * swayScale + reloadTilt * 0.4 + this.lowerT * 0.2 + railLoad * RAIL_LOAD_ROT.z;

    // magazine + charging handle
    this.mag.position.y = this.magBaseY - magDrop * 0.26;
    this.mag.position.z = this.magBaseZ - magDrop * 0.04;
    this.mag.rotation.x = 0.12 + magDrop * 0.5;
    this.mag.visible = magDrop < 0.98;
    if (rail) {
      this.updateRail(dt);
    } else {
      this.charging.position.z = this.chargingBaseZ + chargePull * (this.def.id === 'breacher' ? 0.1 : 0.075);
    }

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
    if (rail) {
      this.group.visible = !pose.hidden && this.adsT < 0.55;
    } else if (pose.hidden) {
      this.group.visible = false;
    }
  }

  /** Settle the Hankyu into its drawn-and-nocked (or slack, if empty) resting pose. */
  private resetRail(): void {
    this.railShotT = 10;
    this.railDraw = this.ammo > 0 ? 1 : 0;
    this.railNockZ = RAIL_REST_Z + this.railDraw * RAIL_DRAW_BACK;
    this.railFlyStartZ = this.railNockZ;
    this.charging.visible = this.ammo > 0;
    this.charging.position.z = this.railNockZ;
    this.updateRailString(this.railNockZ);
    this.mag.position.y = this.magBaseY;
    this.mag.position.z = this.magBaseZ;
    this.mag.rotation.x = 0.12;
    this.mag.visible = true;
  }

  /** Hankyu string draw, nocked arrow, launch flight and post-shot redraw. */
  private updateRail(dt: number): void {
    this.railShotT = Math.min(10, this.railShotT + dt);
    const age = this.railShotT;
    let draw: number;
    let arrowVisible: boolean;
    let arrowZ: number;

    if (this.reloading) {
      const rp = clamp(this.reloadT / this.reloadDur, 0, 1);
      // let any drawn string down as the bow lifts, then draw the fresh arrow to the latch at 0.76
      const release = this.railReloadDraw0 * (1 - easeOutCubic(clamp(this.reloadT / RAIL_SNAP, 0, 1)));
      const pull = smoothstep(0.4, 0.76, rp);
      draw = Math.max(release, pull);
      arrowVisible = rp >= 0.3;
    } else if (this.ammo > 0) {
      // fired: snap to rest, then nock and redraw during the cooldown
      draw =
        age < RAIL_REDRAW_START
          ? 1 - easeOutCubic(clamp(age / RAIL_SNAP, 0, 1))
          : smoothstep(0, 1, clamp((age - RAIL_REDRAW_START) / RAIL_REDRAW_DUR, 0, 1));
      arrowVisible = age >= RAIL_REDRAW_START;
    } else {
      draw = 1 - easeOutCubic(clamp(age / RAIL_SNAP, 0, 1));
      arrowVisible = false;
    }

    // string vibration rings out after firing
    const vib = age < 1 ? Math.sin(age * RAIL_VIB_FREQ) * Math.exp(-age * RAIL_VIB_DECAY) * RAIL_VIB_AMP : 0;
    const nockZ = RAIL_REST_Z + draw * RAIL_DRAW_BACK + vib;
    this.railDraw = draw;
    this.railNockZ = nockZ;
    this.updateRailString(nockZ);

    // launched arrow flies downrange along -Z before hiding; otherwise it rides the nock
    if (age < RAIL_FLY_DUR) {
      arrowVisible = true;
      arrowZ = this.railFlyStartZ - RAIL_FLY_DIST * (age / RAIL_FLY_DUR);
    } else {
      arrowZ = nockZ;
    }
    this.charging.visible = arrowVisible;
    this.charging.position.z = arrowZ;
  }

  /** Stretch the two bowstring segments from the limb tips to the nock point. */
  private updateRailString(nockZ: number): void {
    this.railNock.set(RAIL_STRING_X, RAIL_NOCK_Y, nockZ);
    this.stretchString(this.railStringUpper, RAIL_UPPER_TIP, this.railNock);
    this.stretchString(this.railStringLower, RAIL_LOWER_TIP, this.railNock);
    this.railServing.position.z = nockZ;
  }

  private stretchString(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3): void {
    this.railDir.subVectors(b, a);
    const len = this.railDir.length();
    mesh.position.addVectors(a, b).multiplyScalar(0.5);
    mesh.quaternion.setFromUnitVectors(UP, this.railDir.multiplyScalar(1 / len));
    mesh.scale.set(1, len, 1);
  }
}
