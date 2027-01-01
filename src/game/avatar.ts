import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createCelBatchMaterial, createOutlineMaterial } from './cel';
import { ELEMENTS, type ElementId, type QualitySettings, type WeaponId } from './constants';
import { clamp, damp, lerp } from './utils';
import { breathe, castArmPose, walkCycle, weaponArmPose, type BreathPose, type WalkPose } from './thirdperson';

/**
 * Third-person player avatar: the reference martial-arts brawler (spiky black hair with
 * loose trailing strands, black sleeveless gi with a gold dragon on the chest and a
 * gold-trimmed collar, crossed cream sash lapels over a white undershirt, layered
 * pauldron on the left shoulder, brown rope belt with hanging cloth tabs, white forearm
 * wraps with fingerless dark gloves and a prayer-bead bracelet on the left wrist,
 * lightning-blue crackle around both fists, baggy black trousers and brown lace-up
 * combat boots) built from merged low-poly primitives with the game's cel shader.
 * Every animated segment bakes its paint into vertex attributes so the whole character
 * draws through one cel-batch material (one lit draw per animated group) plus optional
 * shared ink outlines.
 */

interface Paint {
  color: number;
  shadowMix?: number;
  shadowDarken?: number;
  rim?: number;
  emissive?: readonly [number, number, number];
}

const PAINT = {
  skin: { color: 0xd9a075, shadowMix: 0.44, shadowDarken: 0.76, rim: 0.11 },
  skinShade: { color: 0xb0784f, shadowMix: 0.44, shadowDarken: 0.74, rim: 0.06 },
  hair: { color: 0x16171d, shadowMix: 0.34, shadowDarken: 0.8, rim: 0.07 },
  hairSheen: { color: 0x2d3548, shadowMix: 0.32, shadowDarken: 0.82, rim: 0.16 },
  gi: { color: 0x22252e, shadowMix: 0.42, shadowDarken: 0.66, rim: 0.12 },
  giDark: { color: 0x14161d, shadowMix: 0.4, shadowDarken: 0.7, rim: 0.08 },
  gold: { color: 0xd2a03e, shadowMix: 0.46, shadowDarken: 0.66, rim: 0.18, emissive: [0.1, 0.06, 0.012] },
  goldBright: { color: 0xe8bd58, shadowMix: 0.44, shadowDarken: 0.68, rim: 0.2, emissive: [0.15, 0.09, 0.02] },
  lapel: { color: 0xe9dfc4, shadowMix: 0.46, shadowDarken: 0.72, rim: 0.08 },
  lapelShade: { color: 0xc2b491, shadowMix: 0.46, shadowDarken: 0.72, rim: 0.06 },
  shirt: { color: 0xf0eee6, shadowMix: 0.44, shadowDarken: 0.76, rim: 0.06 },
  rope: { color: 0x8f6131, shadowMix: 0.5, shadowDarken: 0.68, rim: 0.08 },
  ropeDark: { color: 0x69431e, shadowMix: 0.5, shadowDarken: 0.7, rim: 0.06 },
  tasset: { color: 0x7c562f, shadowMix: 0.5, shadowDarken: 0.68, rim: 0.06 },
  tassetCream: { color: 0xd8c9a6, shadowMix: 0.48, shadowDarken: 0.7, rim: 0.06 },
  trousers: { color: 0x1c1f27, shadowMix: 0.4, shadowDarken: 0.66, rim: 0.11 },
  boot: { color: 0x6e4726, shadowMix: 0.5, shadowDarken: 0.68, rim: 0.08 },
  bootDark: { color: 0x4a2e19, shadowMix: 0.5, shadowDarken: 0.7, rim: 0.06 },
  sole: { color: 0x2b2118, shadowMix: 0.45, shadowDarken: 0.72, rim: 0.05 },
  lace: { color: 0xc2a274, shadowMix: 0.46, shadowDarken: 0.72, rim: 0.08 },
  wrap: { color: 0xece5d4, shadowMix: 0.46, shadowDarken: 0.72, rim: 0.08 },
  glove: { color: 0x1b1d24, shadowMix: 0.36, shadowDarken: 0.76, rim: 0.1 },
  glovePlate: { color: 0x353a46, shadowMix: 0.36, shadowDarken: 0.74, rim: 0.16 },
  pauldron: { color: 0x3e4554, shadowMix: 0.36, shadowDarken: 0.72, rim: 0.16 },
  pauldronLit: { color: 0x7c8795, shadowMix: 0.34, shadowDarken: 0.74, rim: 0.22 },
  bead: { color: 0x6a4421, shadowMix: 0.46, shadowDarken: 0.72, rim: 0.14 },
  beadLight: { color: 0xa3753e, shadowMix: 0.46, shadowDarken: 0.72, rim: 0.16 },
  iris: { color: 0x7a4519, shadowMix: 0.4, shadowDarken: 0.74, rim: 0.1 },
  ink: { color: 0x1b1714, shadowMix: 0.3, shadowDarken: 0.85, rim: 0.02 },
  bolt: { color: 0x6fc8ff, shadowMix: 0.1, shadowDarken: 0.9, rim: 0.1, emissive: [0.16, 0.72, 1.55] },
  iron: { color: 0x3d4550, shadowMix: 0.34, shadowDarken: 0.76, rim: 0.14 },
  ironDark: { color: 0x1d1f26, shadowMix: 0.3, shadowDarken: 0.82, rim: 0.1 },
  brass: { color: 0xc8963e, shadowMix: 0.46, shadowDarken: 0.68, rim: 0.16, emissive: [0.14, 0.08, 0.02] },
  steel: { color: 0xcbd5d8, shadowMix: 0.36, shadowDarken: 0.72, rim: 0.22 },
  wood: { color: 0x8a562f, shadowMix: 0.48, shadowDarken: 0.72, rim: 0.08 },
  woodDark: { color: 0x5c3720, shadowMix: 0.5, shadowDarken: 0.7, rim: 0.06 },
  tealGlow: { color: 0x2f8585, shadowMix: 0.2, shadowDarken: 0.9, rim: 0.1, emissive: [0.3, 1.4, 2.0] },
  ember: { color: 0xc8402a, shadowMix: 0.2, shadowDarken: 0.9, rim: 0.1, emissive: [2.2, 0.8, 0.25] },
} as const satisfies Record<string, Paint>;

type PaintKey = keyof typeof PAINT;

const BOLT_GLOW: readonly [number, number, number] = [0.4, 1.05, 1.85];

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
  private readonly hairTail = new THREE.Group();
  private readonly sash = new THREE.Group();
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
  private readonly spark: THREE.Sprite;
  private readonly sparkMat: THREE.SpriteMaterial;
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

    // swaying belt tabs / sash tails, pivoted at the belt line
    this.sash.position.set(0, HIP_Y + 0.02, 0);
    this.body.add(this.sash);
    this.sash.add(this.makeMesh(this.sashBucket(), false));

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

    // loose hair strands trailing behind the head (sway)
    this.hairTail.position.set(0, 0.15, 0.115);
    this.head.add(this.hairTail);
    this.hairTail.add(this.makeMesh(this.hairTailBucket(), false));

    // arms
    this.armL.position.set(-SHOULDER_X, SHOULDER_Y, 0);
    this.armR.position.set(SHOULDER_X, SHOULDER_Y, 0);
    this.spine.add(this.armL, this.armR);
    this.armL.add(this.makeMesh(this.upperArmBucket(-1)));
    this.armR.add(this.makeMesh(this.upperArmBucket(1)));
    this.foreL.position.set(0, -0.27, 0);
    this.foreR.position.set(0, -0.27, 0);
    this.armL.add(this.foreL);
    this.armR.add(this.foreR);
    this.foreL.add(this.makeMesh(this.forearmBucket(-1), false));
    this.foreR.add(this.makeMesh(this.forearmBucket(1), false));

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

    // elemental cast glow anchored to the left palm (also flickers as idle fist crackle)
    this.glowMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.glow = new THREE.Sprite(this.glowMat);
    this.glow.position.set(0, -0.325, -0.06);
    this.glow.scale.setScalar(0.42);
    this.glow.visible = false;
    this.foreL.add(this.glow);

    // idle lightning crackle around the right fist
    this.sparkMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: new THREE.Color(BOLT_GLOW[0], BOLT_GLOW[1], BOLT_GLOW[2]),
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.spark = new THREE.Sprite(this.sparkMat);
    this.spark.position.set(0, -0.325, -0.06);
    this.spark.scale.setScalar(0.24);
    this.foreR.add(this.spark);

    this.setWeapon('pulse');
    this.root.visible = false;
    this.applyPose(0, { time: 0, move: 0, sprint: 0, onGround: true, velY: 0, aiming: 0, charging: false, element: null });
  }

  // ---- geometry builders (local pivots: limbs extend down -Y, character faces -Z, left = -X)

  private pelvisBucket(): Bucket {
    const b = new Bucket();
    // black baggy trouser seat
    b.add(new THREE.SphereGeometry(0.172, 8, 6), 'trousers', matrix(0, 0.01, 0, 0, 0, 0, 1.06, 0.72, 0.9));
    // gi hem over the hips
    b.add(new THREE.CylinderGeometry(0.192, 0.204, 0.085, 8), 'giDark', matrix(0, 0.0, 0, 0, 0, 0, 1, 1, 0.84));
    // brown rope belt: double wrap with a front knot and two hanging rope ends
    b.add(new THREE.TorusGeometry(0.178, 0.024, 5, 12), 'rope', matrix(0, 0.125, 0, Math.PI / 2, 0, 0, 1, 0.84, 1));
    b.add(new THREE.TorusGeometry(0.18, 0.02, 5, 12), 'ropeDark', matrix(0, 0.096, 0, Math.PI / 2, 0, 0, 1, 0.84, 1));
    b.add(new THREE.SphereGeometry(0.042, 6, 5), 'rope', matrix(0.055, 0.115, -0.155, 0, 0, 0, 1.1, 0.9, 0.8));
    b.add(new THREE.CylinderGeometry(0.016, 0.012, 0.16, 5), 'rope', matrix(0.085, 0.03, -0.158, 0.12, 0, -0.22));
    b.add(new THREE.CylinderGeometry(0.015, 0.011, 0.13, 5), 'ropeDark', matrix(0.02, 0.04, -0.162, 0.1, 0, 0.18));
    return b;
  }

  private sashBucket(): Bucket {
    const b = new Bucket();
    // cream back tail (left of spine)
    b.add(new THREE.BoxGeometry(0.088, 0.46, 0.024), 'lapel', matrix(-0.06, -0.14, 0.155, -0.14, 0, 0.06));
    b.add(new THREE.BoxGeometry(0.094, 0.038, 0.03), 'gold', matrix(-0.087, -0.355, 0.222, -0.14, 0, 0.06));
    // brown patterned back tail (right of spine)
    b.add(new THREE.BoxGeometry(0.078, 0.5, 0.024), 'tasset', matrix(0.066, -0.17, 0.16, -0.17, 0, -0.05));
    b.add(new THREE.BoxGeometry(0.07, 0.05, 0.03), 'tassetCream', matrix(0.093, -0.405, 0.242, -0.17, 0, -0.05));
    for (let i = 0; i < 3; i++) {
      b.add(
        new THREE.BoxGeometry(0.034, 0.034, 0.03),
        'gold',
        matrix(0.05 + i * 0.008, -0.06 - i * 0.1, 0.178 + i * 0.017, -0.17, 0, Math.PI / 4 - 0.05),
      );
    }
    // long patterned front-left tab hanging from the belt
    b.add(new THREE.BoxGeometry(0.082, 0.5, 0.024), 'tasset', matrix(-0.075, -0.19, -0.16, 0.1, 0, 0.07));
    b.add(new THREE.BoxGeometry(0.086, 0.04, 0.03), 'tassetCream', matrix(-0.105, -0.425, -0.19, 0.1, 0, 0.07));
    for (let i = 0; i < 3; i++) {
      b.add(
        new THREE.BoxGeometry(0.036, 0.036, 0.03),
        'gold',
        matrix(-0.055 - i * 0.009, -0.07 - i * 0.11, -0.178 - i * 0.012, 0.1, 0, Math.PI / 4 + 0.07),
      );
    }
    // side cream tab on the right hip
    b.add(new THREE.BoxGeometry(0.07, 0.42, 0.022), 'tassetCream', matrix(0.188, -0.15, 0.015, 0, 0, -0.14));
    b.add(new THREE.BoxGeometry(0.075, 0.036, 0.028), 'tasset', matrix(0.218, -0.345, 0.015, 0, 0, -0.14));
    return b;
  }

  private torsoBucket(): Bucket {
    const b = new Bucket();
    // black sleeveless gi: tapered chest with a slight forward pectoral mass
    b.add(new THREE.CylinderGeometry(0.228, 0.168, 0.38, 8), 'gi', matrix(0, 0.27, 0, 0, 0, 0, 1, 1, 0.8));
    b.add(new THREE.SphereGeometry(0.2, 8, 6), 'gi', matrix(0, 0.335, -0.012, 0, 0, 0, 1.1, 0.66, 0.72));
    // sleeveless armhole caps (tucked in so the bare shoulders stay visible)
    b.add(new THREE.SphereGeometry(0.074, 7, 5), 'gi', matrix(0.2, 0.428, 0, 0, 0, -0.2, 0.8, 0.88, 0.95));
    b.add(new THREE.SphereGeometry(0.074, 7, 5), 'gi', matrix(-0.2, 0.428, 0, 0, 0, 0.2, 0.8, 0.88, 0.95));

    // white undershirt draped in the open V neckline
    const shirtShape = new THREE.Shape();
    shirtShape.moveTo(-0.078, 0.085);
    shirtShape.lineTo(0.078, 0.085);
    shirtShape.lineTo(0, -0.07);
    shirtShape.closePath();
    b.add(new THREE.ShapeGeometry(shirtShape), 'shirt', matrix(0, 0.395, -0.17, -0.08, Math.PI, 0));

    // crossed cream sash lapels (kimono wrap): left shoulder → right waist over the top,
    // right shoulder tucked underneath at the sternum
    b.add(new THREE.BoxGeometry(0.058, 0.4, 0.03), 'lapel', matrix(-0.021, 0.305, -0.166, -0.11, 0, 0.592));
    b.add(new THREE.BoxGeometry(0.054, 0.28, 0.028), 'lapelShade', matrix(0.06, 0.355, -0.157, -0.11, 0, -0.559));
    // gold piping along the inner neckline edges of both lapels
    b.add(new THREE.BoxGeometry(0.015, 0.39, 0.014), 'gold', matrix(0.017, 0.305, -0.17, -0.11, 0, 0.592));
    b.add(new THREE.BoxGeometry(0.014, 0.27, 0.014), 'gold', matrix(0.025, 0.355, -0.161, -0.11, 0, -0.559));
    // bunched sash knot where the lapels meet the belt
    b.add(new THREE.SphereGeometry(0.05, 6, 5), 'lapel', matrix(0.055, 0.115, -0.152, 0, 0, 0, 1.2, 0.85, 0.7));

    // gold-trimmed standing collar + neck
    b.add(new THREE.CylinderGeometry(0.108, 0.15, 0.088, 8), 'giDark', matrix(0, 0.475, 0, 0, 0, 0, 1, 1, 0.85));
    b.add(new THREE.TorusGeometry(0.11, 0.014, 4, 10), 'gold', matrix(0, 0.516, 0, Math.PI / 2, 0, 0, 1, 0.85, 1));
    b.add(new THREE.CylinderGeometry(0.06, 0.068, 0.11, 7), 'skin', matrix(0, 0.545, 0));

    // gold dragon embroidery coiling over the left chest, laid on top of the lapel
    const frontZ = (x: number) => -0.188 + Math.abs(x) * 0.08;
    const dragon: Array<[number, number, number, number]> = [
      // x, y, radius, tilt
      [-0.134, 0.398, 0.024, 0.5], // head
      [-0.106, 0.373, 0.017, 0.2],
      [-0.084, 0.344, 0.016, 0.9],
      [-0.107, 0.314, 0.016, 0.4],
      [-0.117, 0.278, 0.015, 1.1],
      [-0.084, 0.252, 0.015, 0.2],
      [-0.056, 0.27, 0.014, 1.0],
      [-0.031, 0.242, 0.013, 0.4],
      [-0.023, 0.206, 0.012, 0.9],
      [-0.047, 0.178, 0.01, 0.5],
    ];
    for (const [x, y, r, tilt] of dragon) {
      b.add(
        new THREE.SphereGeometry(r, 6, 4),
        'goldBright',
        matrix(x, y, frontZ(x) - 0.006, 0, 0, tilt, 1, 1.15, 0.42),
      );
    }
    // dragon horns, snout and whisker spikes
    b.add(new THREE.BoxGeometry(0.034, 0.012, 0.012), 'gold', matrix(-0.155, 0.42, frontZ(-0.155) - 0.006, 0, 0, -0.75));
    b.add(new THREE.BoxGeometry(0.03, 0.011, 0.012), 'gold', matrix(-0.163, 0.398, frontZ(-0.163) - 0.006, 0, 0, -0.15));
    b.add(new THREE.BoxGeometry(0.012, 0.052, 0.012), 'gold', matrix(-0.108, 0.32, frontZ(-0.108) - 0.006, 0, 0, 0.5));
    b.add(new THREE.BoxGeometry(0.012, 0.052, 0.012), 'gold', matrix(-0.062, 0.294, frontZ(-0.062) - 0.006, 0, 0, -0.5));

    // gold trim down the spine + back emblem so the rear silhouette still reads
    b.add(new THREE.BoxGeometry(0.026, 0.3, 0.02), 'gold', matrix(0, 0.29, 0.176, 0.08, 0, 0));
    b.add(new THREE.BoxGeometry(0.075, 0.075, 0.024), 'gold', matrix(0, 0.365, 0.172, 0.08, 0, Math.PI / 4));
    b.add(new THREE.SphereGeometry(0.022, 6, 4), 'giDark', matrix(0, 0.365, 0.184, 0, 0, 0, 1, 1, 0.5));
    b.add(new THREE.BoxGeometry(0.19, 0.024, 0.02), 'giDark', matrix(0, 0.435, 0.156, 0.12, 0, 0));
    return b;
  }

  private headBucket(): Bucket {
    const b = new Bucket();
    // skull + jawline
    b.add(new THREE.SphereGeometry(0.132, 10, 8), 'skin', matrix(0, 0.11, 0, 0, 0, 0, 0.94, 1.04, 0.97));
    b.add(new THREE.SphereGeometry(0.095, 8, 6), 'skin', matrix(0, 0.05, -0.04, 0, 0, 0, 0.94, 0.86, 0.86));
    // ears
    b.add(new THREE.SphereGeometry(0.03, 6, 5), 'skin', matrix(0.124, 0.105, 0.01, 0, 0, 0, 0.42, 1, 0.75));
    b.add(new THREE.SphereGeometry(0.03, 6, 5), 'skin', matrix(-0.124, 0.105, 0.01, 0, 0, 0, 0.42, 1, 0.75));
    // sharp eyes: narrow white slits, amber iris, dark pupil
    for (const side of [-1, 1] as const) {
      const x = side * 0.052;
      b.add(new THREE.SphereGeometry(0.016, 6, 4), 'shirt', matrix(x, 0.118, -0.114, 0, 0, side * 0.16, 1.25, 0.4, 0.35));
      b.add(new THREE.SphereGeometry(0.0095, 6, 4), 'iris', matrix(x - side * 0.002, 0.117, -0.121, 0, 0, 0, 0.95, 1.0, 0.5));
      b.add(new THREE.SphereGeometry(0.0045, 5, 4), 'ink', matrix(x - side * 0.002, 0.117, -0.125));
      // sharp brows angled down toward the nose
      b.add(new THREE.BoxGeometry(0.062, 0.017, 0.018), 'hair', matrix(x, 0.147, -0.116, 0, side * 0.14, side * 0.3));
    }
    // nose + confident smirk (tilted mouth line with a lifted corner)
    b.add(new THREE.BoxGeometry(0.018, 0.042, 0.03), 'skin', matrix(0, 0.088, -0.123, 0.24, 0, 0));
    b.add(new THREE.BoxGeometry(0.026, 0.01, 0.014), 'skinShade', matrix(0, 0.07, -0.12));
    b.add(new THREE.BoxGeometry(0.042, 0.007, 0.012), 'ink', matrix(0.011, 0.041, -0.124, 0, 0, 0.12));
    b.add(new THREE.BoxGeometry(0.008, 0.016, 0.01), 'ink', matrix(0.031, 0.049, -0.12, 0, 0, 0.12));

    // black tousled hair: cap sits back from the face, spikes over the crown and brow
    b.add(new THREE.SphereGeometry(0.138, 9, 7), 'hair', matrix(0, 0.15, 0.035, 0, 0, 0, 0.99, 0.9, 1.0));
    // forehead fringe
    b.add(new THREE.ConeGeometry(0.05, 0.15, 5), 'hair', matrix(0.0, 0.205, -0.09, -1.75, 0, 0.05));
    b.add(new THREE.ConeGeometry(0.047, 0.14, 5), 'hair', matrix(0.068, 0.198, -0.078, -1.85, 0, -0.42));
    b.add(new THREE.ConeGeometry(0.047, 0.14, 5), 'hair', matrix(-0.068, 0.198, -0.078, -1.85, 0, 0.42));
    b.add(new THREE.ConeGeometry(0.045, 0.13, 5), 'hair', matrix(0.116, 0.168, -0.04, -1.7, 0, -0.75));
    b.add(new THREE.ConeGeometry(0.045, 0.13, 5), 'hair', matrix(-0.116, 0.168, -0.04, -1.7, 0, 0.75));
    // crown spikes (tousled, uneven directions)
    b.add(new THREE.ConeGeometry(0.058, 0.18, 5), 'hair', matrix(0.01, 0.26, 0.0, 0.18, 0, -0.16));
    b.add(new THREE.ConeGeometry(0.052, 0.16, 5), 'hair', matrix(-0.072, 0.25, 0.02, 0.12, 0, 0.46));
    b.add(new THREE.ConeGeometry(0.052, 0.16, 5), 'hair', matrix(0.078, 0.25, 0.025, -0.05, 0, -0.52));
    b.add(new THREE.ConeGeometry(0.05, 0.17, 5), 'hair', matrix(0.0, 0.24, 0.092, 0.62, 0, 0.08));
    b.add(new THREE.ConeGeometry(0.046, 0.15, 5), 'hair', matrix(-0.072, 0.22, 0.1, 0.56, 0, 0.52));
    b.add(new THREE.ConeGeometry(0.046, 0.15, 5), 'hair', matrix(0.072, 0.22, 0.1, 0.56, 0, -0.52));
    b.add(new THREE.ConeGeometry(0.044, 0.14, 5), 'hair', matrix(0.032, 0.252, -0.05, -0.4, 0, -0.28));
    // blue-black sheen strands on the crown
    b.add(new THREE.BoxGeometry(0.02, 0.095, 0.022), 'hairSheen', matrix(-0.036, 0.252, 0.012, 0.25, 0.3, 0.32));
    b.add(new THREE.BoxGeometry(0.018, 0.08, 0.02), 'hairSheen', matrix(0.05, 0.238, 0.05, 0.3, -0.3, -0.3));
    // sideburns and nape hair
    b.add(new THREE.BoxGeometry(0.02, 0.08, 0.04), 'hair', matrix(0.121, 0.112, -0.042, 0, 0, 0.08));
    b.add(new THREE.BoxGeometry(0.02, 0.08, 0.04), 'hair', matrix(-0.121, 0.112, -0.042, 0, 0, -0.08));
    b.add(new THREE.BoxGeometry(0.175, 0.1, 0.07), 'hair', matrix(0, 0.065, 0.11, 0, 0, 0));
    b.add(new THREE.ConeGeometry(0.04, 0.11, 5), 'hair', matrix(0.062, 0.03, 0.118, 2.85, 0, -0.15));
    b.add(new THREE.ConeGeometry(0.04, 0.11, 5), 'hair', matrix(-0.062, 0.03, 0.118, 2.85, 0, 0.15));
    b.add(new THREE.ConeGeometry(0.045, 0.13, 5), 'hair', matrix(0, 0.015, 0.128, 2.95, 0, 0.05));
    return b;
  }

  private hairTailBucket(): Bucket {
    const b = new Bucket();
    // loose strands trailing down and back from the nape (swayed by the hairTail group)
    b.add(new THREE.ConeGeometry(0.044, 0.3, 5), 'hair', matrix(0.0, -0.11, 0.06, 2.6, 0, 0));
    b.add(new THREE.ConeGeometry(0.036, 0.23, 5), 'hair', matrix(0.048, -0.08, 0.05, 2.5, 0, -0.26));
    b.add(new THREE.ConeGeometry(0.034, 0.21, 5), 'hair', matrix(-0.048, -0.07, 0.055, 2.56, 0, 0.24));
    b.add(new THREE.ConeGeometry(0.03, 0.16, 5), 'hairSheen', matrix(0.012, -0.05, 0.075, 2.45, 0, -0.08));
    return b;
  }

  private upperArmBucket(side: -1 | 1): Bucket {
    const b = new Bucket();
    // bare muscular arm: deltoid, bicep, elbow
    b.add(new THREE.SphereGeometry(0.088, 7, 5), 'skin', matrix(0, 0.01, 0, 0, 0, 0, 1.02, 0.9, 0.98));
    b.add(new THREE.CylinderGeometry(0.072, 0.058, 0.19, 7), 'skin', matrix(0, -0.1, 0));
    b.add(new THREE.SphereGeometry(0.066, 7, 5), 'skin', matrix(0, -0.095, -0.012, 0, 0, 0, 0.95, 1.14, 0.9));
    b.add(new THREE.SphereGeometry(0.054, 6, 5), 'skin', matrix(0, -0.2, 0));
    if (side === 1) {
      // white cloth band wrapped around the right bicep with trailing tails
      b.add(new THREE.CylinderGeometry(0.077, 0.073, 0.055, 8), 'wrap', matrix(0, -0.09, 0, 0, 0, 0.06));
      b.add(new THREE.BoxGeometry(0.022, 0.14, 0.014), 'wrap', matrix(0.022, -0.115, 0.085, 0.5, 0, 0.22));
      b.add(new THREE.BoxGeometry(0.02, 0.1, 0.012), 'lapelShade', matrix(-0.005, -0.11, 0.09, 0.68, 0, 0.34));
    } else {
      // layered left-shoulder pauldron with gold rim, top ridge and emblem
      b.add(new THREE.SphereGeometry(0.118, 8, 6), 'pauldron', matrix(-0.022, 0.042, 0, 0, 0, -0.12, 1.12, 0.78, 1.02));
      b.add(new THREE.SphereGeometry(0.108, 8, 5), 'giDark', matrix(-0.036, -0.022, 0, 0, 0, -0.16, 1.02, 0.52, 0.96));
      b.add(new THREE.TorusGeometry(0.102, 0.013, 4, 12), 'gold', matrix(-0.022, 0.008, 0, Math.PI / 2 + 0.08, 0, 0, 1.1, 0.95, 1));
      b.add(new THREE.BoxGeometry(0.024, 0.022, 0.17), 'pauldronLit', matrix(-0.044, 0.105, 0, 0, 0, -0.22));
      b.add(new THREE.SphereGeometry(0.026, 6, 4), 'gold', matrix(-0.086, 0.05, -0.055, 0, 0, 0, 1, 1, 0.6));
      b.add(new THREE.BoxGeometry(0.05, 0.014, 0.07), 'pauldronLit', matrix(-0.075, -0.055, 0, 0, 0, -0.45));
    }
    return b;
  }

  private forearmBucket(side: -1 | 1): Bucket {
    const b = new Bucket();
    // muscular forearm upper half, then white cloth wraps down to the wrist
    b.add(new THREE.CylinderGeometry(0.054, 0.05, 0.1, 7), 'skin', matrix(0, -0.05, 0));
    b.add(new THREE.SphereGeometry(0.058, 7, 5), 'skin', matrix(0, -0.048, -0.008, 0, 0, 0, 0.95, 1.12, 0.9));
    b.add(new THREE.CylinderGeometry(0.058, 0.055, 0.066, 8), 'wrap', matrix(0, -0.118, 0, 0, 0, 0.14));
    b.add(new THREE.CylinderGeometry(0.056, 0.053, 0.064, 8), 'lapelShade', matrix(0, -0.172, 0, 0, 0, -0.12));
    b.add(new THREE.CylinderGeometry(0.053, 0.049, 0.06, 8), 'wrap', matrix(0, -0.224, 0, 0, 0, 0.15));
    // dark fingerless glove: cuff, palm, knuckle plate, exposed fingertips
    b.add(new THREE.CylinderGeometry(0.053, 0.05, 0.036, 8), 'glove', matrix(0, -0.252, 0));
    b.add(new THREE.SphereGeometry(0.05, 8, 6), 'glove', matrix(0, -0.292, 0, 0, 0, 0, 0.86, 1.1, 0.82));
    b.add(new THREE.BoxGeometry(0.064, 0.03, 0.05), 'glovePlate', matrix(0, -0.316, -0.02));
    b.add(new THREE.BoxGeometry(0.017, 0.05, 0.03), 'skin', matrix(-0.022, -0.348, -0.014));
    b.add(new THREE.BoxGeometry(0.018, 0.054, 0.032), 'skin', matrix(0.0, -0.352, -0.016));
    b.add(new THREE.BoxGeometry(0.017, 0.05, 0.03), 'skin', matrix(0.022, -0.348, -0.014));
    b.add(new THREE.BoxGeometry(0.018, 0.042, 0.03), 'glove', matrix(-0.044, -0.305, -0.018, 0, 0, 0.3));
    if (side === -1) {
      // prayer-bead bracelet around the left wrist, with a small hanging bead
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const bx = Math.cos(a) * 0.058;
        const bz = Math.sin(a) * 0.056;
        b.add(new THREE.SphereGeometry(0.014, 5, 4), i % 2 === 0 ? 'bead' : 'beadLight', matrix(bx, -0.205, bz));
      }
      b.add(new THREE.SphereGeometry(0.016, 5, 4), 'beadLight', matrix(0.024, -0.238, -0.048));
      b.add(new THREE.CylinderGeometry(0.006, 0.006, 0.03, 4), 'ropeDark', matrix(0.022, -0.222, -0.045, 0.2, 0, 0.1));
    }
    // lightning-blue crackle woven around the fist and forearm
    const bolts: Array<[number, number, number, number, number, number]> = [
      // x, y, z, rz, rx, length
      [0.048, -0.3, -0.032, 0.5, 0.3, 0.12],
      [-0.048, -0.3, -0.036, -0.55, -0.2, 0.1],
      [0.022, -0.36, -0.046, 0.32, 0.5, 0.075],
      [-0.028, -0.345, -0.048, -0.42, 0.4, 0.07],
      [0.052, -0.17, -0.03, 0.9, 0.1, 0.08],
      [-0.052, -0.205, -0.03, -0.85, -0.1, 0.07],
    ];
    for (const [x, y, z, rz, rx, len] of bolts) {
      b.add(new THREE.BoxGeometry(0.012, len, 0.012), 'bolt', matrix(x, y, z, rx, 0, rz));
    }
    b.add(new THREE.SphereGeometry(0.016, 5, 4), 'bolt', matrix(side * 0.02, -0.325, -0.04, 0, 0, 0, 1.2, 0.8, 0.5));
    return b;
  }

  private thighBucket(): Bucket {
    const b = new Bucket();
    // baggy black martial-arts trouser leg
    b.add(
      new THREE.CylinderGeometry(0.132, 0.104, THIGH_LEN, 8),
      'trousers',
      matrix(0, -THIGH_LEN / 2, 0, 0, 0, 0, 1.02, 1, 0.98),
    );
    b.add(new THREE.SphereGeometry(0.126, 8, 5), 'trousers', matrix(0, -0.1, 0, 0, 0, 0, 1.06, 0.55, 1.04));
    b.add(new THREE.SphereGeometry(0.102, 7, 5), 'trousers', matrix(0, -THIGH_LEN + 0.02, 0, 0, 0, 0, 1.02, 0.82, 1.0));
    return b;
  }

  private shinBucket(): Bucket {
    const b = new Bucket();
    // trouser leg blousing over the top of the boot
    b.add(new THREE.CylinderGeometry(0.114, 0.088, 0.17, 8), 'trousers', matrix(0, -0.075, 0, 0, 0, 0, 1.02, 1, 0.98));
    b.add(new THREE.CylinderGeometry(0.1, 0.092, 0.05, 8), 'trousers', matrix(0, -0.165, 0, 0, 0, 0, 1.02, 1, 1.0));
    // brown combat boot: cloth wrap, shaft, straps, laces, toe cap and sole
    b.add(new THREE.CylinderGeometry(0.088, 0.082, 0.048, 8), 'bootDark', matrix(0, -0.205, 0));
    b.add(new THREE.CylinderGeometry(0.08, 0.07, 0.19, 8), 'boot', matrix(0, -0.3, 0));
    b.add(new THREE.CylinderGeometry(0.083, 0.083, 0.02, 8), 'bootDark', matrix(0, -0.252, 0));
    b.add(new THREE.CylinderGeometry(0.075, 0.072, 0.02, 8), 'bootDark', matrix(0, -0.33, 0));
    for (let i = 0; i < 3; i++) {
      const y = -0.235 - i * 0.045;
      b.add(new THREE.BoxGeometry(0.05, 0.011, 0.012), 'lace', matrix(0, y, -0.074, 0, 0, 0.5));
      b.add(new THREE.BoxGeometry(0.05, 0.011, 0.012), 'lace', matrix(0, y, -0.074, 0, 0, -0.5));
    }
    b.add(new THREE.BoxGeometry(0.105, 0.075, 0.23), 'boot', matrix(0, -0.41, -0.05));
    b.add(new THREE.BoxGeometry(0.098, 0.066, 0.075), 'bootDark', matrix(0, -0.412, -0.152));
    b.add(new THREE.BoxGeometry(0.1, 0.05, 0.06), 'bootDark', matrix(0, -0.42, 0.055));
    b.add(new THREE.BoxGeometry(0.112, 0.03, 0.25), 'sole', matrix(0, -0.46, -0.055));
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

    // hair strands + belt tabs / sash tails trail back with speed and sway idly
    const drag = this.sprintT * 0.22 + Math.min(this.moveT, 1.2) * 0.15;
    this.hairTail.rotation.x =
      -0.04 - drag * 0.85 - this.airT * 0.12 + Math.sin(s.time * 2.3) * 0.055 + Math.sin(this.phase) * 0.07 * amp;
    this.hairTail.rotation.z = Math.sin(s.time * 1.7 + 0.6) * 0.045 + Math.sin(this.phase * 0.5) * 0.08 * amp;
    this.sash.rotation.x =
      -drag * 0.7 - this.airT * 0.18 + Math.sin(s.time * 1.6) * 0.03 + Math.sin(this.phase + 0.6) * 0.07 * amp;
    this.sash.rotation.z = Math.sin(s.time * 1.25 + 1.2) * 0.025 + Math.sin(this.phase * 0.5) * 0.055 * amp;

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

    // cast glow on the left palm, or a faint lightning-blue idle crackle when not casting
    const casting = this.castBlend > 0.02 && this.element !== null;
    if (casting) {
      const pulse = 0.55 + 0.25 * Math.sin(s.time * 13);
      this.glowMat.color.copy(this.glowBase);
      this.glowMat.opacity = this.castBlend * (0.5 + pulse * 0.45);
      const scale = (0.34 + this.chargeT * 0.16 + this.castBlend * 0.1) * (0.9 + 0.1 * Math.sin(s.time * 17));
      this.glow.scale.setScalar(scale);
      this.glow.visible = true;
    } else {
      const flicker = 0.5 + 0.3 * Math.sin(s.time * 11) + 0.2 * Math.sin(s.time * 23 + 1.3);
      this.glowMat.color.setRGB(BOLT_GLOW[0], BOLT_GLOW[1], BOLT_GLOW[2]);
      this.glowMat.opacity = 0.16 + 0.14 * Math.max(0, flicker);
      this.glow.scale.setScalar(0.2 + 0.035 * Math.sin(s.time * 19));
      this.glow.visible = true;
    }
    const sparkFlicker = 0.55 + 0.3 * Math.sin(s.time * 12.5 + 0.9) + 0.2 * Math.sin(s.time * 21.5);
    this.sparkMat.opacity = 0.2 + 0.18 * Math.max(0, sparkFlicker);
    this.spark.scale.setScalar(0.22 + 0.04 * Math.sin(s.time * 17.5 + 0.4));
  }
}
