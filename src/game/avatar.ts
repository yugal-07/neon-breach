import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createCelBatchMaterial, createOutlineMaterial } from './cel';
import { ELEMENTS, type ElementId, type QualitySettings, type WeaponId } from './constants';
import { clamp, damp, lerp } from './utils';
import { breathe, castArmPose, walkCycle, weaponArmPose, type BreathPose, type WalkPose } from './thirdperson';

/**
 * Third-person player avatar: the reference monk (bald head with blue arrow, red/orange
 * tunic, yellow wrap and baggy trousers, brown boots, staff across the back) built from
 * merged low-poly primitives with the game's cel shader. Every animated segment bakes
 * its paint into vertex attributes so the whole character draws through one cel-batch
 * material (one lit draw per animated group) plus optional shared ink outlines.
 */

interface Paint {
  color: number;
  shadowMix?: number;
  shadowDarken?: number;
  rim?: number;
  emissive?: readonly [number, number, number];
}

const PAINT = {
  skin: { color: 0xe2ac7c, shadowMix: 0.42, shadowDarken: 0.78, rim: 0.09 },
  tunic: { color: 0xd6502c, shadowMix: 0.5, shadowDarken: 0.7, rim: 0.11 },
  tunicDark: { color: 0x9a3220, shadowMix: 0.5, shadowDarken: 0.68, rim: 0.08 },
  wrap: { color: 0xf0c667, shadowMix: 0.46, shadowDarken: 0.74, rim: 0.08 },
  trousers: { color: 0xdca83c, shadowMix: 0.48, shadowDarken: 0.72, rim: 0.08 },
  boot: { color: 0x6d4327, shadowMix: 0.5, shadowDarken: 0.7, rim: 0.07 },
  bootDark: { color: 0x4d2f1d, shadowMix: 0.5, shadowDarken: 0.7, rim: 0.05 },
  wood: { color: 0x8a562f, shadowMix: 0.48, shadowDarken: 0.72, rim: 0.08 },
  woodDark: { color: 0x5c3720, shadowMix: 0.5, shadowDarken: 0.7, rim: 0.06 },
  arrow: { color: 0x2f74d8, shadowMix: 0.35, shadowDarken: 0.8, rim: 0.14, emissive: [0.02, 0.07, 0.16] },
  ink: { color: 0x1b1714, shadowMix: 0.3, shadowDarken: 0.85, rim: 0.02 },
  iron: { color: 0x3d4550, shadowMix: 0.34, shadowDarken: 0.76, rim: 0.14 },
  ironDark: { color: 0x1d1f26, shadowMix: 0.3, shadowDarken: 0.82, rim: 0.1 },
  brass: { color: 0xc8963e, shadowMix: 0.46, shadowDarken: 0.68, rim: 0.16, emissive: [0.14, 0.08, 0.02] },
  steel: { color: 0xcbd5d8, shadowMix: 0.36, shadowDarken: 0.72, rim: 0.22 },
  tealGlow: { color: 0x2f8585, shadowMix: 0.2, shadowDarken: 0.9, rim: 0.1, emissive: [0.3, 1.4, 2.0] },
  ember: { color: 0xc8402a, shadowMix: 0.2, shadowDarken: 0.9, rim: 0.1, emissive: [2.2, 0.8, 0.25] },
} as const satisfies Record<string, Paint>;

type PaintKey = keyof typeof PAINT;

function matrix(
  x = 0,
  y = 0,
  z = 0,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1,
): THREE.Matrix4 {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(sx, sy, sz),
  );
}

/** Bake a paint into per-vertex colour/emissive/cel attributes so parts merge into one batch. */
function bakePaint(source: THREE.BufferGeometry, paint: Paint): THREE.BufferGeometry {
  const g = source.index ? source.toNonIndexed() : source.clone();
  for (const name of Object.keys(g.attributes)) {
    if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
  }
  const n = g.attributes.position?.count ?? 0;
  const col = new THREE.Color(paint.color);
  const em = paint.emissive ?? [0, 0, 0];
  const aColor = new Float32Array(n * 3);
  const aEmissive = new Float32Array(n * 3);
  const aCel = new Float32Array(n * 3);
  const sm = paint.shadowMix ?? 0.45;
  const sd = paint.shadowDarken ?? 0.76;
  const rim = paint.rim ?? 0.08;
  for (let i = 0; i < n; i++) {
    const i3 = i * 3;
    aColor[i3] = col.r;
    aColor[i3 + 1] = col.g;
    aColor[i3 + 2] = col.b;
    aEmissive[i3] = em[0];
    aEmissive[i3 + 1] = em[1];
    aEmissive[i3 + 2] = em[2];
    aCel[i3] = sm;
    aCel[i3 + 1] = sd;
    aCel[i3 + 2] = rim;
  }
  g.setAttribute('aColor', new THREE.BufferAttribute(aColor, 3));
  g.setAttribute('aEmissive', new THREE.BufferAttribute(aEmissive, 3));
  g.setAttribute('aCel', new THREE.BufferAttribute(aCel, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  return g;
}

class Bucket {
  private readonly geos: THREE.BufferGeometry[] = [];

  add(geo: THREE.BufferGeometry, key: PaintKey, m?: THREE.Matrix4): this {
    const g = bakePaint(geo, PAINT[key] as Paint);
    if (m) g.applyMatrix4(m);
    this.geos.push(g);
    geo.dispose();
    return this;
  }

  build(material: THREE.Material, outline: THREE.Material | null, outlines: THREE.Mesh[]): THREE.Mesh {
    const merged = this.geos.length === 1 ? this.geos[0]!.clone() : mergeGeometries(this.geos, false)!;
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(merged, material);
    mesh.frustumCulled = false;
    if (outline) {
      const hull = new THREE.Mesh(merged, outline);
      hull.userData.inkOutline = true;
      hull.frustumCulled = false;
      mesh.add(hull);
      outlines.push(hull);
    }
    return mesh;
  }
}

let whiteTex: THREE.DataTexture | null = null;
function avatarWhiteMap(): THREE.DataTexture {
  if (whiteTex) return whiteTex;
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  whiteTex = tex;
  return tex;
}

export interface AvatarUpdate {
  time: number;
  /** Player speed normalised by WALK_SPEED (0..1.4). */
  move: number;
  sprint: number;
  onGround: boolean;
  velY: number;
  aiming: number;
  charging: boolean;
  element: ElementId | null;
}

const OUTLINE_THICKNESS = 0.0032;
const HIP_Y = 0.94;
const THIGH_LEN = 0.45;
const SHOULDER_X = 0.215;
const SHOULDER_Y = 0.42;

export class Avatar {
  readonly root = new THREE.Group();
  private readonly body = new THREE.Group();
  private readonly spine = new THREE.Group();
  private readonly head = new THREE.Group();
  private readonly armL = new THREE.Group();
  private readonly foreL = new THREE.Group();
  private readonly armR = new THREE.Group();
  private readonly foreR = new THREE.Group();
  private readonly legL = new THREE.Group();
  private readonly shinL = new THREE.Group();
  private readonly legR = new THREE.Group();
  private readonly shinR = new THREE.Group();
  private readonly outlineMeshes: THREE.Mesh[] = [];
  private readonly weapons = {} as Record<WeaponId, THREE.Mesh>;
  private readonly leftHand = new THREE.Object3D();
  private readonly muzzle = new THREE.Object3D();
  private readonly glow: THREE.Sprite;
  private readonly glowMat: THREE.SpriteMaterial;
  private readonly batchMat: THREE.ShaderMaterial;
  private readonly outlineMat: THREE.ShaderMaterial;
  private readonly glowBase = new THREE.Color(1, 1, 1);

  private phase = 0;
  private moveT = 0;
  private sprintT = 0;
  private aimT = 0;
  private airT = 0;
  private kickAmt = 0;
  private castT = 0;
  private castBlend = 0;
  private chargeT = 0;
  private weapon: WeaponId = 'pulse';
  private element: ElementId | null = null;
  private readonly walk: WalkPose = { legSwing: 0, armSwing: 0, bob: 0, twist: 0, lean: 0 };
  private readonly breath: BreathPose = { chest: 0, head: 0 };

  constructor(glowTex: THREE.Texture) {
    this.batchMat = createCelBatchMaterial(avatarWhiteMap());
    this.outlineMat = createOutlineMaterial(OUTLINE_THICKNESS);

    // ---- root → pelvis/legs/torso
    this.root.add(this.body);
    const hipMesh = this.makeMesh(this.pelvisBucket(), false);
    this.body.add(hipMesh);
    hipMesh.position.set(0, HIP_Y + 0.02, 0);

    // legs
    this.legL.position.set(-0.105, HIP_Y - 0.015, 0);
    this.legR.position.set(0.105, HIP_Y - 0.015, 0);
    this.body.add(this.legL, this.legR);
    this.legL.add(this.makeMesh(this.thighBucket()));
    this.legR.add(this.makeMesh(this.thighBucket()));
    this.shinL.position.set(0, -THIGH_LEN, 0);
    this.shinR.position.set(0, -THIGH_LEN, 0);
    this.legL.add(this.shinL);
    this.legR.add(this.shinR);
    this.shinL.add(this.makeMesh(this.shinBucket()));
    this.shinR.add(this.makeMesh(this.shinBucket()));

    // spine + torso + head
    this.spine.position.set(0, HIP_Y, 0);
    this.body.add(this.spine);
    this.spine.add(this.makeMesh(this.torsoBucket()));

    this.head.position.set(0, 0.6, 0);
    this.spine.add(this.head);
    this.head.add(this.makeMesh(this.headBucket()));

    // arms
    this.armL.position.set(-SHOULDER_X, SHOULDER_Y, 0);
    this.armR.position.set(SHOULDER_X, SHOULDER_Y, 0);
    this.spine.add(this.armL, this.armR);
    this.armL.add(this.makeMesh(this.upperArmBucket()));
    this.armR.add(this.makeMesh(this.upperArmBucket()));
    this.foreL.position.set(0, -0.27, 0);
    this.foreR.position.set(0, -0.27, 0);
    this.armL.add(this.foreL);
    this.armR.add(this.foreR);
    this.foreL.add(this.makeMesh(this.forearmBucket(), false));
    this.foreR.add(this.makeMesh(this.forearmBucket(), false));

    // hand + muzzle anchors
    this.leftHand.position.set(0, -0.292, -0.02);
    this.foreL.add(this.leftHand);
    this.muzzle.position.set(0, -0.8, -0.02);
    this.foreR.add(this.muzzle);

    // weapons (one visible at a time)
    for (const id of ['pulse', 'breacher', 'rail', 'wakizashi'] as WeaponId[]) {
      const mesh = this.makeMesh(this.weaponBucket(id), false);
      mesh.position.set(0.01, -0.292, -0.03);
      mesh.visible = false;
      this.foreR.add(mesh);
      this.weapons[id] = mesh;
    }

    // elemental cast glow anchored to the left palm
    this.glowMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.glow = new THREE.Sprite(this.glowMat);
    this.glow.position.set(0, -0.33, -0.09);
    this.glow.scale.setScalar(0.42);
    this.glow.visible = false;
    this.foreL.add(this.glow);

    this.setWeapon('pulse');
    this.root.visible = false;
    this.applyPose(0, { time: 0, move: 0, sprint: 0, onGround: true, velY: 0, aiming: 0, charging: false, element: null });
  }

  // ---- geometry builders (local pivots: limbs extend down -Y, character faces -Z)

  private pelvisBucket(): Bucket {
    const b = new Bucket();
    b.add(new THREE.SphereGeometry(0.17, 8, 6), 'trousers', matrix(0, 0.01, 0, 0, 0, 0, 1.05, 0.72, 0.85));
    b.add(new THREE.BoxGeometry(0.07, 0.2, 0.03), 'wrap', matrix(0.06, -0.06, 0.15, 0.25, 0, 0.18));
    b.add(new THREE.BoxGeometry(0.06, 0.16, 0.025), 'wrap', matrix(-0.05, -0.04, 0.15, 0.22, 0, -0.2));
    return b;
  }

  private torsoBucket(): Bucket {
    const b = new Bucket();
    // chest tunic
    b.add(new THREE.CylinderGeometry(0.213, 0.185, 0.4, 8), 'tunic', matrix(0, 0.28, 0, 0, 0, 0, 1, 1, 0.82));
    // draped shoulder cape mass
    b.add(new THREE.SphereGeometry(0.235, 8, 6), 'tunic', matrix(0, 0.425, 0, 0, 0, 0, 1.12, 0.5, 0.86));
    // shoulder trim
    b.add(new THREE.CylinderGeometry(0.196, 0.21, 0.07, 8), 'tunicDark', matrix(0, 0.47, 0, 0, 0, 0, 1, 1, 0.84));
    // yellow waist wrap and dark belt
    b.add(new THREE.CylinderGeometry(0.185, 0.196, 0.17, 8), 'wrap', matrix(0, 0.05, 0, 0, 0, 0, 1, 1, 0.84));
    b.add(new THREE.CylinderGeometry(0.199, 0.199, 0.045, 8), 'tunicDark', matrix(0, 0.128, 0, 0, 0, 0, 1, 1, 0.84));
    // collar + neck
    b.add(new THREE.CylinderGeometry(0.095, 0.155, 0.09, 8), 'tunicDark', matrix(0, 0.5, 0, 0, 0, 0, 1, 1, 0.85));
    b.add(new THREE.CylinderGeometry(0.06, 0.068, 0.11, 7), 'skin', matrix(0, 0.56, 0));
    // wooden staff slung diagonally across the back (+Z is behind)
    const staff = matrix(0.03, 0.27, 0.215, -0.06, 0, 0.62);
    b.add(new THREE.CylinderGeometry(0.032, 0.036, 1.62, 6), 'wood', staff);
    b.add(new THREE.CylinderGeometry(0.042, 0.042, 0.075, 6), 'woodDark', matrix(0.03, 0.27, 0.215, -0.06, 0, 0.62).multiply(matrix(0, 0.54, 0)));
    b.add(new THREE.CylinderGeometry(0.042, 0.042, 0.075, 6), 'woodDark', matrix(0.03, 0.27, 0.215, -0.06, 0, 0.62).multiply(matrix(0, -0.54, 0)));
    b.add(new THREE.SphereGeometry(0.045, 6, 5), 'woodDark', matrix(0.03, 0.27, 0.215, -0.06, 0, 0.62).multiply(matrix(0, 0.83, 0, 0, 0, 0, 1, 1, 1)));
    return b;
  }

  private headBucket(): Bucket {
    const b = new Bucket();
    // skull
    b.add(new THREE.SphereGeometry(0.135, 10, 8), 'skin', matrix(0, 0.11, 0, 0, 0, 0, 0.95, 1.04, 0.98));
    // ears
    b.add(new THREE.SphereGeometry(0.028, 6, 5), 'skin', matrix(0.126, 0.1, 0.005, 0, 0, 0, 0.5, 1, 0.8));
    b.add(new THREE.SphereGeometry(0.028, 6, 5), 'skin', matrix(-0.126, 0.1, 0.005, 0, 0, 0, 0.5, 1, 0.8));
    // eyes + brows
    b.add(new THREE.SphereGeometry(0.013, 6, 4), 'ink', matrix(0.05, 0.114, -0.122, 0, 0, 0, 1, 1.3, 0.35));
    b.add(new THREE.SphereGeometry(0.013, 6, 4), 'ink', matrix(-0.05, 0.114, -0.122, 0, 0, 0, 1, 1.3, 0.35));
    b.add(new THREE.BoxGeometry(0.048, 0.011, 0.014), 'ink', matrix(0.052, 0.15, -0.117, 0, 0.16, -0.14));
    b.add(new THREE.BoxGeometry(0.048, 0.011, 0.014), 'ink', matrix(-0.052, 0.15, -0.117, 0, -0.16, -0.14));
    // blue arrow tattoo: tail down the back of the skull, stripe over the crown, arrowhead on the brow
    b.add(new THREE.BoxGeometry(0.052, 0.19, 0.018), 'arrow', matrix(0, 0.115, 0.127, -0.06, 0, 0));
    b.add(new THREE.BoxGeometry(0.052, 0.018, 0.2), 'arrow', matrix(0, 0.247, 0.002, 0, 0, 0));
    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(0, -0.048);
    arrowShape.lineTo(0.05, 0.048);
    arrowShape.lineTo(-0.05, 0.048);
    arrowShape.closePath();
    const arrowGeo = new THREE.ShapeGeometry(arrowShape);
    arrowGeo.rotateY(Math.PI);
    b.add(arrowGeo, 'arrow', matrix(0, 0.188, -0.129, -0.12, 0, 0));
    // side stripes connecting crown to back
    b.add(new THREE.BoxGeometry(0.052, 0.055, 0.05), 'arrow', matrix(0, 0.216, 0.1, -0.55, 0, 0));
    return b;
  }

  private upperArmBucket(): Bucket {
    const b = new Bucket();
    b.add(new THREE.SphereGeometry(0.088, 7, 5), 'tunic', matrix(0, 0.005, 0, 0, 0, 0, 1, 0.78, 0.95));
    b.add(new THREE.CylinderGeometry(0.083, 0.074, 0.17, 7), 'tunic', matrix(0, -0.08, 0, 0, 0, 0, 1.04, 1, 0.94));
    b.add(new THREE.CylinderGeometry(0.052, 0.047, 0.15, 7), 'skin', matrix(0, -0.205, 0));
    return b;
  }

  private forearmBucket(): Bucket {
    const b = new Bucket();
    b.add(new THREE.CylinderGeometry(0.047, 0.042, 0.24, 7), 'skin', matrix(0, -0.13, 0));
    b.add(new THREE.CylinderGeometry(0.049, 0.047, 0.075, 7), 'boot', matrix(0, -0.222, 0));
    b.add(new THREE.SphereGeometry(0.052, 8, 6), 'skin', matrix(0, -0.292, 0, 0, 0, 0, 0.82, 1.12, 0.78));
    return b;
  }

  private thighBucket(): Bucket {
    const b = new Bucket();
    b.add(new THREE.CylinderGeometry(0.12, 0.102, THIGH_LEN, 7), 'trousers', matrix(0, -THIGH_LEN / 2, 0, 0, 0, 0, 1.03, 1, 0.95));
    return b;
  }

  private shinBucket(): Bucket {
    const b = new Bucket();
    b.add(new THREE.CylinderGeometry(0.105, 0.09, 0.15, 7), 'trousers', matrix(0, -0.06, 0, 0, 0, 0, 1.02, 1, 0.95));
    b.add(new THREE.CylinderGeometry(0.072, 0.06, 0.3, 7), 'boot', matrix(0, -0.28, 0));
    b.add(new THREE.CylinderGeometry(0.075, 0.073, 0.03, 7), 'bootDark', matrix(0, -0.2, 0));
    b.add(new THREE.CylinderGeometry(0.066, 0.064, 0.03, 7), 'bootDark', matrix(0, -0.33, 0));
    b.add(new THREE.BoxGeometry(0.1, 0.07, 0.21), 'boot', matrix(0, -0.455, -0.05));
    b.add(new THREE.BoxGeometry(0.1, 0.045, 0.06), 'bootDark', matrix(0, -0.465, -0.145));
    return b;
  }

  private weaponBucket(id: WeaponId): Bucket {
    const b = new Bucket();
    // authored pointing down -Y from the grip at origin (matches the hanging/raised forearm)
    if (id === 'pulse') {
      b.add(new THREE.BoxGeometry(0.075, 0.4, 0.1), 'iron', matrix(0, -0.15, 0));
      b.add(new THREE.BoxGeometry(0.05, 0.27, 0.03), 'ironDark', matrix(0, -0.17, 0.062));
      b.add(new THREE.CylinderGeometry(0.022, 0.026, 0.24, 6), 'ironDark', matrix(0, -0.45, 0));
      b.add(new THREE.CylinderGeometry(0.045, 0.045, 0.05, 6), 'brass', matrix(0, -0.17, 0));
      b.add(new THREE.BoxGeometry(0.06, 0.17, 0.09), 'wood', matrix(0, 0.05, 0.02));
      b.add(new THREE.SphereGeometry(0.02, 6, 5), 'tealGlow', matrix(0, -0.25, -0.055));
    } else if (id === 'breacher') {
      b.add(new THREE.BoxGeometry(0.07, 0.3, 0.09), 'wood', matrix(0, -0.05, 0));
      b.add(new THREE.CylinderGeometry(0.036, 0.042, 0.44, 7), 'ironDark', matrix(0, -0.38, 0));
      b.add(new THREE.CylinderGeometry(0.047, 0.047, 0.05, 7), 'brass', matrix(0, -0.2, 0));
      b.add(new THREE.BoxGeometry(0.075, 0.04, 0.1), 'iron', matrix(0, -0.1, 0));
      b.add(new THREE.SphereGeometry(0.018, 6, 5), 'ember', matrix(0, -0.17, 0.05));
    } else if (id === 'rail') {
      b.add(new THREE.BoxGeometry(0.032, 0.92, 0.055), 'wood', matrix(0, -0.42, 0, 0, 0, 0.06));
      b.add(new THREE.BoxGeometry(0.05, 0.2, 0.065), 'bootDark', matrix(0, -0.04, 0));
      b.add(new THREE.BoxGeometry(0.008, 0.86, 0.01), 'steel', matrix(0, -0.42, 0.085));
      b.add(new THREE.BoxGeometry(0.056, 0.06, 0.062), 'brass', matrix(0, -0.3, 0));
    } else {
      b.add(new THREE.BoxGeometry(0.042, 0.18, 0.05), 'ironDark', matrix(0, -0.02, 0));
      b.add(new THREE.BoxGeometry(0.09, 0.022, 0.1), 'brass', matrix(0, -0.115, 0));
      b.add(new THREE.BoxGeometry(0.018, 0.62, 0.052), 'steel', matrix(0, -0.43, 0));
      b.add(new THREE.BoxGeometry(0.014, 0.54, 0.014), 'brass', matrix(0, -0.41, -0.03));
    }
    return b;
  }

  private makeMesh(bucket: Bucket, outline = true): THREE.Mesh {
    return bucket.build(this.batchMat, outline ? this.outlineMat : null, this.outlineMeshes);
  }

  // ---- public API

  setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  get visible(): boolean {
    return this.root.visible;
  }

  setWeapon(id: WeaponId): void {
    this.weapon = id;
    for (const key of Object.keys(this.weapons) as WeaponId[]) this.weapons[key].visible = key === id;
  }

  setElement(id: ElementId | null): void {
    this.element = id;
    if (id) {
      const g = ELEMENTS[id].glow;
      this.glowBase.setRGB(g[0], g[1], g[2]);
      this.glowMat.color.copy(this.glowBase);
    }
  }

  /** Recoil / blade-swing kick, 0..1.5. */
  kick(strength = 1): void {
    this.kickAmt = Math.min(1.5, this.kickAmt + strength);
  }

  /** Start the one-handed cast pose. */
  cast(element: ElementId, duration = 0.3): void {
    this.element = element;
    const g = ELEMENTS[element].glow;
    this.glowBase.setRGB(g[0], g[1], g[2]);
    this.glowMat.color.copy(this.glowBase);
    this.castT = Math.max(this.castT, duration);
  }

  /** Apply quality tier rules: ink outlines and shadow casting follow the profile. */
  setQuality(q: QualitySettings): void {
    for (const hull of this.outlineMeshes) hull.visible = q.outlines;
    const shadows = q.enemyShadows && q.shadow > 0;
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      if (m.userData.inkOutline) return;
      m.castShadow = shadows;
      m.receiveShadow = false;
    });
  }

  leftHandWorld(out: THREE.Vector3): THREE.Vector3 {
    return this.leftHand.getWorldPosition(out);
  }

  muzzleWorld(out: THREE.Vector3): THREE.Vector3 {
    return this.muzzle.getWorldPosition(out);
  }

  /** Chest-height ray anchor for elemental cast origins. */
  castOrigin(out: THREE.Vector3): THREE.Vector3 {
    return out.set(this.root.position.x, this.root.position.y + 1.24, this.root.position.z);
  }

  update(dt: number, s: AvatarUpdate): void {
    this.applyPose(dt, s);
  }

  private applyPose(dt: number, s: AvatarUpdate): void {
    const step = Math.max(0, dt);
    const moving = clamp(s.move, 0, 1.4);
    this.moveT = damp(this.moveT, moving, 12, step);
    this.sprintT = damp(this.sprintT, clamp(s.sprint, 0, 1), 10, step);
    this.aimT = damp(this.aimT, clamp(s.aiming, 0, 1), 14, step);
    this.airT = damp(this.airT, s.onGround ? 0 : 1, 12, step);
    this.kickAmt = damp(this.kickAmt, 0, 11, step);
    this.castT = Math.max(0, this.castT - step);
    this.chargeT = damp(this.chargeT, s.charging ? 1 : 0, 14, step);
    const castTarget = this.castT > 0 || s.charging ? 1 : 0;
    this.castBlend = damp(this.castBlend, castTarget, 18, step);

    const amp = clamp(this.moveT, 0, 1.2) * (1 - this.airT * 0.85);
    if (s.onGround && amp > 0.02) {
      this.phase += step * (4.6 + 6.2 * Math.min(moving, 1.4) + this.sprintT * 2.4);
    }
    const walk = walkCycle(this.phase, amp, this.sprintT, this.walk);
    const br = breathe(s.time, this.breath);

    // body bob + breathing
    this.body.position.y = walk.bob * (1 - this.airT);
    this.spine.position.y = HIP_Y + br.chest * 0.45;
    this.spine.rotation.x = walk.lean + this.aimT * 0.035 - this.kickAmt * 0.028;
    this.spine.rotation.y = walk.twist * (1 - this.aimT * 0.7) - this.castBlend * 0.16;
    this.spine.rotation.z = Math.sin(this.phase) * 0.02 * amp;

    // head: stays level, looks where the aim goes
    this.head.rotation.x = -walk.lean * 0.55 - this.aimT * 0.03 + br.head;
    this.head.rotation.y = -this.spine.rotation.y * 0.6;

    // legs: walk/run swing; tuck in the air
    const stride = Math.min(1, amp);
    const hipL = walk.legSwing;
    const hipR = -walk.legSwing;
    const kneeL = -Math.max(0, Math.sin(this.phase + Math.PI * 0.5)) * 0.85 * stride;
    const kneeR = -Math.max(0, Math.sin(this.phase - Math.PI * 0.5)) * 0.85 * stride;
    const rising = clamp(s.velY / 6, -1, 1);
    const air = this.airT;
    this.legL.rotation.x = lerp(hipL, 0.42 + rising * 0.18, air);
    this.legR.rotation.x = lerp(hipR, -0.22 + rising * 0.12, air);
    this.shinL.rotation.x = lerp(kneeL, -0.9 - Math.max(0, -rising) * 0.2, air);
    this.shinR.rotation.x = lerp(kneeR, -0.6, air);

    // right arm: weapon hand, follows sprint / aim / recoil
    const [wUpper, wFore] = weaponArmPose(this.sprintT, this.aimT, this.kickAmt);
    this.armR.rotation.x = wUpper + walk.armSwing * 0.22 + air * 0.22;
    this.armR.rotation.z = 0.13;
    this.armR.rotation.y = -0.1;
    this.foreR.rotation.x = wFore;
    this.foreR.rotation.z = 0.05;

    // left arm: idle swing, raise into the cast / channel pose
    const [cUpper, cFore] = castArmPose(this.castBlend, s.charging ? 1 : 0, s.time);
    const idleUpper = 0.07 + walk.armSwing * 0.7 + air * 0.35;
    const idleFore = 0.24 + Math.max(0, -walk.armSwing) * 0.4;
    this.armL.rotation.x = lerp(idleUpper, cUpper, this.castBlend);
    this.armL.rotation.z = lerp(-0.16, -0.24, this.castBlend);
    this.armL.rotation.y = 0.08 * this.castBlend;
    this.foreL.rotation.x = lerp(idleFore, cFore, this.castBlend);
    this.foreL.rotation.z = 0;

    // cast glow on the palm
    const showGlow = this.castBlend > 0.02 && this.element !== null;
    this.glow.visible = showGlow;
    if (showGlow) {
      const pulse = 0.55 + 0.25 * Math.sin(s.time * 13);
      this.glowMat.opacity = this.castBlend * (0.5 + pulse * 0.45);
      const scale = (0.34 + this.chargeT * 0.16 + this.castBlend * 0.1) * (0.9 + 0.1 * Math.sin(s.time * 17));
      this.glow.scale.setScalar(scale);
    }
  }
}
