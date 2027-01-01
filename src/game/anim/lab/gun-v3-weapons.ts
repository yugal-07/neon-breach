import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import type { WeaponId } from '../../constants';

/**
 * Impact Frame (GUN v3) — procedural third-person weapon models + the shared
 * paint/bucket helpers used by the variant avatar. Each weapon is merged into a
 * handful of cel-batch meshes (1–4 draw calls + outline hulls). Shapes are
 * authored in grip space: grip at origin, barrel / arrow toward -Z, +Y up.
 */

export interface Paint {
  color: number;
  shadowMix?: number;
  shadowDarken?: number;
  rim?: number;
  emissive?: readonly [number, number, number];
}

export const PAINT = {
  // ---- body (same reference brawler palette as avatar.ts)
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
  // ---- weapons
  lacquer: { color: 0x36567f, shadowMix: 0.36, shadowDarken: 0.74, rim: 0.16 },
  lacquerDark: { color: 0x24395c, shadowMix: 0.36, shadowDarken: 0.74, rim: 0.12 },
  iron: { color: 0x3d4550, shadowMix: 0.34, shadowDarken: 0.76, rim: 0.14 },
  ironDark: { color: 0x1d1f26, shadowMix: 0.3, shadowDarken: 0.82, rim: 0.1 },
  brass: { color: 0xc8963e, shadowMix: 0.46, shadowDarken: 0.68, rim: 0.16, emissive: [0.14, 0.08, 0.02] },
  steel: { color: 0xcbd5d8, shadowMix: 0.36, shadowDarken: 0.72, rim: 0.22 },
  wood: { color: 0x8a562f, shadowMix: 0.48, shadowDarken: 0.72, rim: 0.08 },
  woodDark: { color: 0x5c3720, shadowMix: 0.5, shadowDarken: 0.7, rim: 0.06 },
  verm: { color: 0xc8402a, shadowMix: 0.42, shadowDarken: 0.68, rim: 0.12 },
  cord: { color: 0x8f6131, shadowMix: 0.5, shadowDarken: 0.68, rim: 0.08 },
  cream: { color: 0xe9dfc4, shadowMix: 0.46, shadowDarken: 0.72, rim: 0.08 },
  paper: { color: 0xd8c9a6, shadowMix: 0.46, shadowDarken: 0.72, rim: 0.06 },
  ember: { color: 0xc8402a, shadowMix: 0.2, shadowDarken: 0.9, rim: 0.1, emissive: [2.2, 0.8, 0.25] },
  tealGlow: { color: 0x2f8585, shadowMix: 0.2, shadowDarken: 0.9, rim: 0.1, emissive: [0.3, 1.4, 2.0] },
  hdrGold: { color: 0xffd27a, shadowMix: 0.2, shadowDarken: 0.9, rim: 0.1, emissive: [1.55, 0.92, 0.22] },
  hdrTeal: { color: 0x7fd6ff, shadowMix: 0.1, shadowDarken: 0.9, rim: 0.1, emissive: [0.22, 1.35, 2.05] },
  hdrVerm: { color: 0xff7a4a, shadowMix: 0.2, shadowDarken: 0.9, rim: 0.1, emissive: [2.0, 0.5, 0.18] },
  hdrRed: { color: 0xff5a4a, shadowMix: 0.2, shadowDarken: 0.9, rim: 0.1, emissive: [2.1, 0.34, 0.26] },
  hdrWashi: { color: 0xf0e4c8, shadowMix: 0.4, shadowDarken: 0.8, rim: 0.08, emissive: [0.42, 0.36, 0.24] },
  inkShell: { color: 0x232733, shadowMix: 0.34, shadowDarken: 0.78, rim: 0.12 },
} as const satisfies Record<string, Paint>;

export type PaintKey = keyof typeof PAINT;

export function matrix(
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
export function bakePaint(source: THREE.BufferGeometry, paint: Paint): THREE.BufferGeometry {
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

export class Bucket {
  private readonly geos: THREE.BufferGeometry[] = [];

  add(geo: THREE.BufferGeometry, key: PaintKey, m?: THREE.Matrix4): this {
    const g = bakePaint(geo, PAINT[key] as Paint);
    if (m) g.applyMatrix4(m);
    this.geos.push(g);
    geo.dispose();
    return this;
  }

  /** Merge everything in the bucket into one geometry (no mesh created). */
  geometry(): THREE.BufferGeometry {
    const merged = this.geos.length === 1 ? this.geos[0]!.clone() : mergeGeometries(this.geos, false)!;
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    merged.computeBoundingSphere();
    return merged;
  }

  /** Build the merged cel mesh (+ optional ink outline hull) and add it to `parent`. */
  build(
    material: THREE.Material,
    outline: THREE.Material | null,
    hulls: THREE.Mesh[],
    parent?: THREE.Object3D,
  ): THREE.Mesh {
    const merged = this.geometry();
    const mesh = new THREE.Mesh(merged, material);
    mesh.frustumCulled = false;
    if (outline) {
      const hull = new THREE.Mesh(merged, outline);
      hull.userData.inkOutline = true;
      hull.frustumCulled = false;
      mesh.add(hull);
      hulls.push(hull);
    }
    if (parent) parent.add(mesh);
    return mesh;
  }
}

let whiteTex: THREE.DataTexture | null = null;
export function avatarWhiteMap(): THREE.DataTexture {
  if (whiteTex) return whiteTex;
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  whiteTex = tex;
  return tex;
}

/**
 * Extrude a side profile (shape x = -weaponZ, shape y = weaponY) centred on x = 0.
 * UVs dropped and normals welded so the bevelled silhouette shades smoothly.
 */
export function extrudeProfile(
  build: (s: THREE.Shape) => void,
  width: number,
  bevel: number,
  bevelSize: number,
  curveSegments = 6,
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  build(shape);
  const depth = Math.max(0.002, width - bevel * 2);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize,
    bevelSegments: 2,
    curveSegments,
    steps: 1,
  });
  geo.translate(0, 0, -depth / 2);
  geo.rotateY(Math.PI / 2);
  geo.deleteAttribute('uv');
  geo.deleteAttribute('normal');
  const welded = mergeVertices(geo, 1e-4);
  welded.computeVertexNormals();
  return welded;
}

const HALF_PI = Math.PI / 2;

// ------------------------------------------------------------------ weapon builds

export interface BowLimbSpec {
  upperBasePos: THREE.Vector3;
  upperMid: THREE.Vector3;
  upperTip: THREE.Vector3;
  lowerBasePos: THREE.Vector3;
  lowerMid: THREE.Vector3;
  lowerTip: THREE.Vector3;
  nockY: number;
  restZ: number;
  drawLen: number;
  arrowLen: number;
}

export interface WeaponBuild {
  id: WeaponId;
  root: THREE.Group;
  body: THREE.Mesh;
  ghostGeo: THREE.BufferGeometry;
  ghostExtra?: THREE.Mesh;
  muzzle: THREE.Vector3;
  anchors: Record<string, THREE.Vector3>;
  mag?: THREE.Mesh;
  bolt?: THREE.Mesh;
  barrel?: THREE.Group;
  barrelBase?: { rot: number };
  shell?: THREE.Mesh;
  upperBase?: THREE.Group;
  upperTip?: THREE.Group;
  lowerBase?: THREE.Group;
  lowerTip?: THREE.Group;
  string?: StringTube;
  arrow?: THREE.Mesh;
  bow?: BowLimbSpec;
}

/** Thin 3-sided prism tube for the animated bowstring (12 tris, 1 draw call). */
export class StringTube {
  readonly mesh: THREE.Mesh;
  private readonly pos: Float32Array;
  private readonly geo: THREE.BufferGeometry;

  constructor() {
    // 2 segments × 2 rings × 3 sides = 12 vertices, 12 triangles
    this.pos = new Float32Array(12 * 3);
    const col = new Float32Array(12 * 3);
    const idx: number[] = [];
    const cream = new THREE.Color(0xe9dfc4);
    const verm = new THREE.Color(0xd0452c);
    for (let i = 0; i < 12; i++) {
      const c = i < 3 || i >= 9 ? cream : verm;
      col[i * 3] = c.r;
      col[i * 3 + 1] = c.g;
      col[i * 3 + 2] = c.b;
    }
    for (let s = 0; s < 2; s++) {
      const a = s * 6;
      const b = a + 3;
      for (let k = 0; k < 3; k++) {
        const k2 = (k + 1) % 3;
        idx.push(a + k, a + k2, b + k, a + k2, b + k2, b + k);
      }
    }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.geo.setIndex(idx);
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, toneMapped: false, fog: false });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
  }

  update(tipU: THREE.Vector3, nock: THREE.Vector3, tipL: THREE.Vector3): void {
    this.segment(0, tipU, nock);
    this.segment(1, nock, tipL);
    this.geo.attributes.position.needsUpdate = true;
  }

  private segment(s: number, a: THREE.Vector3, b: THREE.Vector3): void {
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let dz = b.z - a.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len;
    dy /= len;
    dz /= len;
    // perpendicular basis
    let ux = dy;
    let uy = -dx;
    let uz = 0;
    const ul = Math.hypot(ux, uy, uz);
    if (ul < 0.05) {
      ux = 1;
      uy = 0;
      uz = 0;
    } else {
      ux /= ul;
      uy /= ul;
      uz /= ul;
    }
    const vx = dy * uz - dz * uy;
    const vy = dz * ux - dx * uz;
    const vz = dx * uy - dy * ux;
    const R = 0.0042;
    const base = s * 6;
    for (let k = 0; k < 3; k++) {
      const ang = (k / 3) * Math.PI * 2;
      const cx = Math.cos(ang) * R;
      const cy = Math.sin(ang) * R;
      const ox = ux * cx + vx * cy;
      const oy = uy * cx + vy * cy;
      const oz = uz * cx + vz * cy;
      const i0 = (base + k) * 3;
      const i1 = (base + 3 + k) * 3;
      this.pos[i0] = a.x + ox;
      this.pos[i0 + 1] = a.y + oy;
      this.pos[i0 + 2] = a.z + oz;
      this.pos[i1] = b.x + ox;
      this.pos[i1 + 1] = b.y + oy;
      this.pos[i1 + 2] = b.z + oz;
    }
  }
}

function limbSeg(b: Bucket, from: THREE.Vector3, to: THREE.Vector3, rA: number, rB: number, key: PaintKey): void {
  const dir = new THREE.Vector3().subVectors(to, from);
  const len = dir.length();
  const geo = new THREE.CylinderGeometry(rB, rA, len * 1.04, 8);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  const mid = new THREE.Vector3().addVectors(from, to).multiplyScalar(0.5);
  const m = new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1));
  b.add(geo, key, m);
}

function buildPulse(mat: THREE.Material, outline: THREE.Material | null, hulls: THREE.Mesh[]): WeaponBuild {
  const root = new THREE.Group();
  const b = new Bucket();
  // receiver + top cover + brass belly
  b.add(new RoundedBoxGeometry(0.082, 0.098, 0.34, 3, 0.014), 'lacquer', matrix(0, 0.03, -0.12));
  b.add(new RoundedBoxGeometry(0.066, 0.036, 0.3, 2, 0.01), 'ironDark', matrix(0, 0.088, -0.15));
  b.add(new RoundedBoxGeometry(0.086, 0.03, 0.12, 2, 0.01), 'brass', matrix(0, 0.014, -0.2));
  // stock with vermilion cord wraps, wood cheek rest and ink butt pad
  b.add(new RoundedBoxGeometry(0.062, 0.092, 0.2, 3, 0.016), 'lacquer', matrix(0, 0.012, 0.135));
  b.add(new RoundedBoxGeometry(0.068, 0.105, 0.026, 2, 0.01), 'ironDark', matrix(0, 0.0, 0.238));
  b.add(new RoundedBoxGeometry(0.05, 0.032, 0.15, 2, 0.01), 'wood', matrix(0, 0.07, 0.12));
  b.add(new RoundedBoxGeometry(0.018, 0.024, 0.08, 2, 0.007), 'ironDark', matrix(-0.034, 0.036, 0.088));
  for (const z of [0.068, 0.098, 0.128]) {
    b.add(new RoundedBoxGeometry(0.067, 0.098, 0.014, 2, 0.006), 'verm', matrix(0, 0.012, z));
  }
  // grip + trigger guard + trigger
  b.add(new RoundedBoxGeometry(0.052, 0.135, 0.078, 3, 0.016), 'ironDark', matrix(0, -0.078, 0.04, -0.3));
  b.add(new RoundedBoxGeometry(0.016, 0.014, 0.095, 2, 0.005), 'ironDark', matrix(0, -0.036, -0.035));
  b.add(new RoundedBoxGeometry(0.012, 0.045, 0.014, 2, 0.004), 'brass', matrix(0, -0.028, -0.025, 0.25));
  // handguard / shroud
  b.add(new RoundedBoxGeometry(0.074, 0.08, 0.28, 3, 0.016), 'lacquer', matrix(0, 0.035, -0.43));
  b.add(new RoundedBoxGeometry(0.08, 0.026, 0.16, 2, 0.008), 'brass', matrix(0, 0.08, -0.42));
  // barrel, lacquer brake collars and a teal HDR charge ring
  b.add(new THREE.CylinderGeometry(0.017, 0.017, 0.26, 10), 'iron', matrix(0, 0.04, -0.64, HALF_PI));
  b.add(new THREE.CylinderGeometry(0.031, 0.037, 0.08, 12), 'iron', matrix(0, 0.04, -0.765, HALF_PI));
  b.add(new THREE.CylinderGeometry(0.039, 0.039, 0.014, 12), 'verm', matrix(0, 0.04, -0.74, HALF_PI));
  b.add(new THREE.CylinderGeometry(0.024, 0.024, 0.012, 10), 'verm', matrix(0, 0.04, -0.807, HALF_PI));
  b.add(new THREE.CylinderGeometry(0.0195, 0.0195, 0.012, 10), 'tealGlow', matrix(0, 0.04, -0.6, HALF_PI));
  // under-barrel rail
  b.add(new RoundedBoxGeometry(0.04, 0.024, 0.2, 2, 0.008), 'ironDark', matrix(0, -0.012, -0.42));
  // HDR gold inlay strips, teal indicator, vermilion marker and washi label on the flanks
  b.add(new THREE.BoxGeometry(0.005, 0.012, 0.2), 'hdrGold', matrix(0.0385, 0.052, -0.43));
  b.add(new THREE.BoxGeometry(0.005, 0.012, 0.2), 'hdrGold', matrix(-0.0385, 0.052, -0.43));
  b.add(new THREE.BoxGeometry(0.004, 0.012, 0.06), 'hdrTeal', matrix(-0.0385, 0.032, -0.37));
  b.add(new THREE.BoxGeometry(0.004, 0.018, 0.05), 'verm', matrix(-0.042, 0.05, -0.015));
  b.add(new THREE.BoxGeometry(0.005, 0.01, 0.08), 'hdrWashi', matrix(-0.0325, 0.035, 0.178));
  b.add(new RoundedBoxGeometry(0.03, 0.014, 0.02, 2, 0.004), 'ironDark', matrix(0, 0.113, 0.012));
  // calligraphy brush slung on the left
  b.add(new THREE.CylinderGeometry(0.011, 0.013, 0.24, 6), 'wood', matrix(-0.06, 0.006, -0.26, HALF_PI));
  b.add(new THREE.CylinderGeometry(0.014, 0.014, 0.022, 6), 'hdrGold', matrix(-0.06, 0.006, -0.39, HALF_PI));
  b.add(new THREE.ConeGeometry(0.026, 0.1, 6), 'ironDark', matrix(-0.06, 0.006, -0.45, -HALF_PI));
  b.add(new RoundedBoxGeometry(0.026, 0.026, 0.032, 2, 0.007), 'verm', matrix(-0.06, 0.006, -0.16));
  b.add(new RoundedBoxGeometry(0.03, 0.014, 0.03, 2, 0.005), 'ironDark', matrix(-0.047, 0.014, -0.16));
  // inkwell canister on the left flank
  b.add(new THREE.CylinderGeometry(0.024, 0.026, 0.075, 8), 'ironDark', matrix(-0.056, 0.022, -0.09));
  b.add(new THREE.CylinderGeometry(0.0268, 0.0268, 0.008, 8), 'hdrTeal', matrix(-0.056, 0.036, -0.09));
  b.add(new THREE.CylinderGeometry(0.028, 0.028, 0.012, 8), 'brass', matrix(-0.056, 0.062, -0.09));
  b.add(new THREE.CylinderGeometry(0.012, 0.012, 0.014, 6), 'verm', matrix(-0.056, 0.072, -0.09));
  // hooded holo sight with a teal HDR dot
  b.add(new RoundedBoxGeometry(0.056, 0.016, 0.07, 2, 0.006), 'ironDark', matrix(0, 0.106, -0.25));
  b.add(new THREE.BoxGeometry(0.008, 0.05, 0.016), 'ironDark', matrix(0.032, 0.133, -0.25));
  b.add(new THREE.BoxGeometry(0.008, 0.05, 0.016), 'ironDark', matrix(-0.032, 0.133, -0.25));
  b.add(new THREE.BoxGeometry(0.072, 0.008, 0.016), 'ironDark', matrix(0, 0.16, -0.25));
  b.add(new THREE.BoxGeometry(0.04, 0.003, 0.018), 'hdrGold', matrix(0, 0.1655, -0.25));
  b.add(new THREE.BoxGeometry(0.003, 0.022, 0.018), 'hdrGold', matrix(0.0365, 0.133, -0.25));
  b.add(new THREE.BoxGeometry(0.003, 0.022, 0.018), 'hdrGold', matrix(-0.0365, 0.133, -0.25));
  b.add(new THREE.SphereGeometry(0.0075, 8, 6), 'hdrTeal', matrix(0, 0.132, -0.25));
  const body = b.build(mat, outline, hulls, root);
  const ghostGeo = body.geometry;

  // charging handle (left flank) — slides back on rack / every shot
  const bb = new Bucket();
  bb.add(new RoundedBoxGeometry(0.026, 0.022, 0.05, 2, 0.007), 'ironDark', matrix(0, 0, 0));
  bb.add(new THREE.SphereGeometry(0.011, 8, 6), 'hdrGold', matrix(-0.016, 0, 0));
  const bolt = bb.build(mat, null, hulls, root);
  bolt.position.set(-0.05, 0.075, -0.03);

  // detachable cell magazine
  const mb = new Bucket();
  mb.add(new RoundedBoxGeometry(0.054, 0.19, 0.088, 2, 0.014), 'ironDark', matrix(0, -0.076, 0));
  mb.add(new THREE.BoxGeometry(0.06, 0.012, 0.094), 'hdrGold', matrix(0, -0.049, 0));
  mb.add(new RoundedBoxGeometry(0.062, 0.022, 0.096, 2, 0.008), 'brass', matrix(0, -0.171, 0));
  mb.add(new THREE.BoxGeometry(0.004, 0.014, 0.045), 'hdrTeal', matrix(-0.03, -0.057, 0));
  mb.add(new THREE.BoxGeometry(0.004, 0.014, 0.045), 'hdrTeal', matrix(-0.03, -0.103, 0));
  const mag = mb.build(mat, outline, hulls, root);
  mag.position.set(0, -0.043, -0.135);
  mag.rotation.x = 0.12;

  return {
    id: 'pulse',
    root,
    body,
    ghostGeo,
    muzzle: new THREE.Vector3(0, 0.04, -0.85),
    anchors: {
      grip: new THREE.Vector3(0, -0.02, 0.03),
      support: new THREE.Vector3(0, -0.008, -0.41),
      mag: new THREE.Vector3(0, -0.12, -0.135),
      magWell: new THREE.Vector3(0, -0.05, -0.135),
      bolt: new THREE.Vector3(-0.065, 0.075, -0.035),
    },
    mag,
    bolt,
  };
}

function buildBreacher(mat: THREE.Material, outline: THREE.Material | null, hulls: THREE.Mesh[]): WeaponBuild {
  const root = new THREE.Group();
  const b = new Bucket();
  // sculpted lacquered stock with curved comb and brass butt plate
  b.add(
    extrudeProfile((s) => {
      s.moveTo(-0.272, 0.046);
      s.quadraticCurveTo(-0.228, 0.062, -0.19, 0.064);
      s.bezierCurveTo(-0.135, 0.064, -0.095, 0.055, -0.06, 0.043);
      s.quadraticCurveTo(-0.025, 0.034, 0.0, 0.036);
      s.lineTo(0.045, 0.032);
      s.lineTo(0.045, -0.018);
      s.bezierCurveTo(0.02, -0.021, -0.02, -0.024, -0.05, -0.032);
      s.bezierCurveTo(-0.09, -0.041, -0.15, -0.066, -0.2, -0.078);
      s.quadraticCurveTo(-0.24, -0.088, -0.272, -0.094);
      s.closePath();
    }, 0.058, 0.007, 0.006),
    'wood',
  );
  b.add(new RoundedBoxGeometry(0.062, 0.158, 0.016, 2, 0.007), 'brass', matrix(0, -0.024, 0.276));
  // pistol grip with brass cap and vermilion cord wrap
  b.add(new RoundedBoxGeometry(0.05, 0.15, 0.075, 3, 0.018), 'woodDark', matrix(0, -0.086, 0.078, -0.3));
  b.add(new RoundedBoxGeometry(0.056, 0.018, 0.082, 2, 0.008), 'brass', matrix(0, -0.152, 0.064, -0.3));
  b.add(new RoundedBoxGeometry(0.058, 0.034, 0.083, 2, 0.011), 'verm', matrix(0, -0.09, 0.084, -0.3));
  // trigger guard loop + trigger
  const guardGeo = new THREE.TorusGeometry(0.05, 0.0046, 5, 14, Math.PI);
  guardGeo.rotateZ(Math.PI);
  guardGeo.rotateY(HALF_PI);
  b.add(guardGeo, 'brass', matrix(0, -0.005, -0.058, 0, 0, 0, 1, 0.8, 1));
  b.add(new RoundedBoxGeometry(0.01, 0.032, 0.012, 2, 0.004), 'brass', matrix(0, -0.025, -0.062, -0.28));
  // vermilion cord wrap on the wrist
  b.add(new RoundedBoxGeometry(0.068, 0.066, 0.026, 2, 0.01), 'verm', matrix(0, 0.004, 0.022));
  // breech housing (static receiver) between stock and hinged barrel
  b.add(new RoundedBoxGeometry(0.064, 0.074, 0.17, 3, 0.012), 'iron', matrix(0, 0.045, -0.075));
  b.add(new RoundedBoxGeometry(0.068, 0.02, 0.05, 2, 0.006), 'brass', matrix(0, 0.083, -0.12));
  // brass matchlock on the left flank: plate, inset panel, screws, flash pan
  b.add(new RoundedBoxGeometry(0.012, 0.064, 0.17, 2, 0.006), 'brass', matrix(-0.03, 0.022, -0.095));
  b.add(new RoundedBoxGeometry(0.007, 0.044, 0.125, 2, 0.005), 'ironDark', matrix(-0.0365, 0.022, -0.098));
  for (const z of [-0.028, -0.162]) {
    b.add(new THREE.CylinderGeometry(0.0046, 0.0046, 0.01, 6), 'brass', matrix(-0.041, 0.048, z, 0, 0, HALF_PI));
  }
  b.add(new RoundedBoxGeometry(0.024, 0.014, 0.042, 2, 0.005), 'brass', matrix(-0.028, 0.056, -0.15));
  b.add(new RoundedBoxGeometry(0.01, 0.014, 0.02, 2, 0.004), 'ironDark', matrix(-0.038, 0.068, -0.172, 0.5));
  // serpentine (match holder) + burning cord + ember
  b.add(new THREE.CylinderGeometry(0.011, 0.011, 0.016, 8), 'brass', matrix(-0.043, 0.024, -0.07, 0, 0, HALF_PI));
  b.add(new RoundedBoxGeometry(0.008, 0.058, 0.008, 2, 0.003), 'iron', matrix(-0.048, 0.05, -0.086, 0.55));
  b.add(new RoundedBoxGeometry(0.008, 0.008, 0.056, 2, 0.003), 'iron', matrix(-0.048, 0.07, -0.126, 0.08));
  b.add(new RoundedBoxGeometry(0.012, 0.013, 0.022, 2, 0.004), 'brass', matrix(-0.046, 0.068, -0.152));
  b.add(new THREE.BoxGeometry(0.007, 0.034, 0.007), 'cord', matrix(-0.047, 0.074, -0.155, 0.12));
  b.add(new THREE.SphereGeometry(0.0075, 8, 6), 'ember', matrix(-0.047, 0.057, -0.155));
  // rear ghost-ring sight
  b.add(new RoundedBoxGeometry(0.03, 0.016, 0.055, 2, 0.005), 'ironDark', matrix(0, 0.094, -0.06));
  b.add(new RoundedBoxGeometry(0.011, 0.038, 0.016, 2, 0.004), 'brass', matrix(0, 0.11, -0.06));
  b.add(new THREE.TorusGeometry(0.02, 0.004, 6, 16), 'hdrGold', matrix(0, 0.143, -0.06));
  // washi marking strip with ink ticks and hanko, gold crest mon on both flanks
  b.add(new THREE.BoxGeometry(0.005, 0.03, 0.105), 'hdrWashi', matrix(-0.0325, 0.03, 0.14));
  for (const z of [0.108, 0.152]) {
    b.add(new THREE.BoxGeometry(0.0025, 0.013, 0.008), 'ironDark', matrix(-0.0353, 0.032, z));
  }
  b.add(new THREE.BoxGeometry(0.0025, 0.011, 0.011), 'verm', matrix(-0.0353, 0.029, 0.183));
  for (const x of [-0.0325, 0.0325]) {
    b.add(new THREE.CylinderGeometry(0.016, 0.016, 0.006, 14), 'hdrGold', matrix(x, -0.01, 0.148, 0, 0, HALF_PI));
    b.add(new THREE.CylinderGeometry(0.0065, 0.0065, 0.007, 10), 'ironDark', matrix(x * 1.04, -0.01, 0.148, 0, 0, HALF_PI));
  }
  const body = b.build(mat, outline, hulls, root);

  // hinged barrel + fore-end assembly, pivot at the front of the breech
  const pivot = new THREE.Vector3(0, 0.045, -0.15);
  const barrel = new THREE.Group();
  barrel.position.copy(pivot);
  root.add(barrel);
  const dy = -pivot.y;
  const dz = -pivot.z;
  const fb = new Bucket();
  fb.add(
    extrudeProfile((s) => {
      s.moveTo(0.03, 0.032);
      s.quadraticCurveTo(0.08, 0.043, 0.12, 0.047);
      s.lineTo(0.6, 0.049);
      s.quadraticCurveTo(0.655, 0.048, 0.675, 0.034);
      s.quadraticCurveTo(0.668, 0.012, 0.65, 0.008);
      s.lineTo(0.12, 0.005);
      s.quadraticCurveTo(0.06, -0.013, 0.03, -0.016);
      s.closePath();
    }, 0.05, 0.006, 0.005),
    'wood',
    matrix(0, dy, dz),
  );
  fb.add(new RoundedBoxGeometry(0.058, 0.056, 0.026, 2, 0.009), 'verm', matrix(0, 0.022 + dy, -0.465 + dz));
  fb.add(new RoundedBoxGeometry(0.058, 0.062, 0.05, 2, 0.012), 'brass', matrix(0, 0.027 + dy, -0.668 + dz));
  fb.add(new THREE.SphereGeometry(0.011, 8, 6), 'brass', matrix(0, 0.018 + dy, -0.694 + dz));
  for (const z of [-0.545, -0.615]) {
    fb.add(new THREE.CylinderGeometry(0.0105, 0.0105, 0.022, 8), 'brass', matrix(0, -0.01 + dy, z + dz, HALF_PI));
  }
  fb.add(new THREE.CylinderGeometry(0.0062, 0.0062, 0.46, 6), 'cord', matrix(0, -0.01 + dy, -0.47 + dz, HALF_PI));
  fb.add(new THREE.CylinderGeometry(0.008, 0.008, 0.032, 8), 'brass', matrix(0, -0.01 + dy, -0.71 + dz, HALF_PI));
  fb.add(new THREE.SphereGeometry(0.0086, 8, 6), 'brass', matrix(0, -0.01 + dy, -0.728 + dz));
  fb.add(new THREE.CylinderGeometry(0.0078, 0.0078, 0.022, 8), 'brass', matrix(0, -0.01 + dy, -0.238 + dz, HALF_PI));
  // barrel: octagonal breech, brass bands, round section, flared muzzle, crown, bore
  fb.add(new THREE.CylinderGeometry(0.024, 0.02, 0.36, 8, 1, false, Math.PI / 8), 'iron', matrix(0, 0.07 + dy, -0.34 + dz, HALF_PI));
  fb.add(new THREE.CylinderGeometry(0.025, 0.025, 0.028, 8, 1, false, Math.PI / 8), 'brass', matrix(0, 0.07 + dy, -0.52 + dz, HALF_PI));
  fb.add(new THREE.CylinderGeometry(0.019, 0.0155, 0.335, 10), 'iron', matrix(0, 0.07 + dy, -0.6975 + dz, HALF_PI));
  fb.add(new THREE.CylinderGeometry(0.0205, 0.0205, 0.02, 10), 'brass', matrix(0, 0.07 + dy, -0.7 + dz, HALF_PI));
  fb.add(new THREE.CylinderGeometry(0.0195, 0.0195, 0.018, 10), 'brass', matrix(0, 0.07 + dy, -0.842 + dz, HALF_PI));
  fb.add(new THREE.CylinderGeometry(0.016, 0.0245, 0.072, 10), 'iron', matrix(0, 0.07 + dy, -0.889 + dz, HALF_PI));
  fb.add(new THREE.CylinderGeometry(0.0265, 0.0265, 0.016, 10), 'brass', matrix(0, 0.07 + dy, -0.929 + dz, HALF_PI));
  fb.add(new THREE.CylinderGeometry(0.0145, 0.0145, 0.006, 8), 'ink', matrix(0, 0.07 + dy, -0.9385 + dz, HALF_PI));
  // front bead sight on a slender post
  fb.add(new RoundedBoxGeometry(0.018, 0.012, 0.034, 2, 0.004), 'brass', matrix(0, 0.088 + dy, -0.86 + dz));
  fb.add(new RoundedBoxGeometry(0.007, 0.052, 0.01, 2, 0.003), 'ironDark', matrix(0, 0.114 + dy, -0.86 + dz));
  fb.add(new THREE.SphereGeometry(0.0065, 8, 6), 'hdrGold', matrix(0, 0.146 + dy, -0.86 + dz));
  // brass hinge knuckle at the breech
  fb.add(new THREE.CylinderGeometry(0.012, 0.012, 0.07, 8), 'brass', matrix(0, -0.028 + dy, 0.012, 0, 0, HALF_PI));
  fb.build(mat, outline, hulls, barrel);

  // seated shell (hides when ejected)
  const sb = new Bucket();
  sb.add(new THREE.CylinderGeometry(0.017, 0.017, 0.06, 8), 'paper', matrix(0, 0, 0, HALF_PI));
  sb.add(new THREE.CylinderGeometry(0.018, 0.018, 0.022, 8), 'brass', matrix(0, 0, 0.04, HALF_PI));
  sb.add(new THREE.CylinderGeometry(0.0172, 0.0172, 0.012, 8), 'verm', matrix(0, 0, 0.014, HALF_PI));
  const shell = sb.build(mat, null, hulls, barrel);
  shell.position.set(0, 0.07 + dy, 0.045 + dz);

  return {
    id: 'breacher',
    root,
    body,
    ghostGeo: body.geometry,
    muzzle: new THREE.Vector3(0, 0.07, -0.945),
    anchors: {
      grip: new THREE.Vector3(0, -0.03, 0.05),
      support: new THREE.Vector3(0, 0.0, -0.4),
      lever: new THREE.Vector3(-0.055, 0.045, -0.09),
      breech: new THREE.Vector3(0, 0.09, -0.14),
      fore: new THREE.Vector3(0, 0.03, -0.42),
    },
    barrel,
    shell,
  };
}

function buildRail(mat: THREE.Material, outline: THREE.Material | null, hulls: THREE.Mesh[]): WeaponBuild {
  const root = new THREE.Group();
  const b = new Bucket();
  // lacquered riser with contoured grip waist
  b.add(
    extrudeProfile((s) => {
      s.moveTo(-0.045, 0.132);
      s.lineTo(0.062, 0.132);
      s.quadraticCurveTo(0.092, 0.06, 0.08, 0.0);
      s.quadraticCurveTo(0.092, -0.06, 0.062, -0.132);
      s.lineTo(-0.045, -0.132);
      s.quadraticCurveTo(-0.064, -0.05, -0.052, 0.0);
      s.quadraticCurveTo(-0.064, 0.05, -0.045, 0.132);
      s.closePath();
    }, 0.052, 0.006, 0.005),
    'lacquer',
  );
  // wrapped grip (dark cord) with gold bands, vermilion wraps and a gold crest disc
  b.add(new RoundedBoxGeometry(0.06, 0.128, 0.07, 2, 0.016), 'ironDark', matrix(0, 0, 0.008));
  for (const y of [0.062, -0.062]) {
    b.add(new RoundedBoxGeometry(0.062, 0.012, 0.076, 2, 0.005), 'hdrGold', matrix(0, y, 0.006));
  }
  for (const y of [0.08, -0.08]) {
    b.add(new RoundedBoxGeometry(0.06, 0.014, 0.074, 2, 0.005), 'verm', matrix(0, y, 0.004));
  }
  for (const x of [-0.031, 0.031]) {
    b.add(new THREE.CylinderGeometry(0.017, 0.017, 0.006, 14), 'hdrGold', matrix(x, 0, 0.006, 0, 0, HALF_PI));
    b.add(new THREE.CylinderGeometry(0.007, 0.007, 0.007, 10), 'ironDark', matrix(x * 1.05, 0, 0.006, 0, 0, HALF_PI));
  }
  // arrow shelf on the right flank and horn limb sockets
  b.add(new RoundedBoxGeometry(0.034, 0.012, 0.06, 2, 0.004), 'ironDark', matrix(0.028, 0.05, -0.03));
  b.add(new RoundedBoxGeometry(0.048, 0.032, 0.08, 2, 0.009), 'ironDark', matrix(0, 0.13, -0.012));
  b.add(new RoundedBoxGeometry(0.048, 0.032, 0.08, 2, 0.009), 'ironDark', matrix(0, -0.13, -0.012));
  const body = b.build(mat, outline, hulls, root);
  const ghostGeo = body.geometry;

  // --- upper limb (longer): base pivot at the top socket
  const upperBasePos = new THREE.Vector3(0, 0.14, -0.012);
  const upperMid = new THREE.Vector3(0, 0.30, -0.085);
  const upperTip = new THREE.Vector3(0, 0.30, -0.165);
  const upperBase = new THREE.Group();
  upperBase.position.copy(upperBasePos);
  root.add(upperBase);
  {
    const lb = new Bucket();
    limbSeg(lb, new THREE.Vector3(), upperMid, 0.022, 0.017, 'wood');
    lb.add(new THREE.SphereGeometry(0.021, 8, 6), 'wood', matrix(0, 0, 0));
    // cord bindings
    const d = upperMid.clone().normalize();
    limbSeg(lb, d.clone().multiplyScalar(0.05), d.clone().multiplyScalar(0.068), 0.0235, 0.0235, 'verm');
    limbSeg(lb, d.clone().multiplyScalar(0.2), d.clone().multiplyScalar(0.222), 0.021, 0.021, 'verm');
    lb.build(mat, outline, hulls, upperBase);
  }
  const upperTipG = new THREE.Group();
  upperTipG.position.copy(upperMid);
  upperBase.add(upperTipG);
  {
    const lb = new Bucket();
    limbSeg(lb, new THREE.Vector3(), upperTip, 0.017, 0.0095, 'wood');
    lb.add(new THREE.SphereGeometry(0.017, 8, 6), 'wood', matrix(0, 0, 0));
    lb.add(new THREE.SphereGeometry(0.012, 8, 6), 'hdrGold', matrix(0, upperTip.y, upperTip.z));
    const d = upperTip.clone().normalize();
    limbSeg(lb, d.clone().multiplyScalar(0.035), d.clone().multiplyScalar(0.05), 0.0185, 0.0185, 'verm');
    lb.build(mat, outline, hulls, upperTipG);
  }

  // --- lower limb (shorter)
  const lowerBasePos = new THREE.Vector3(0, -0.14, -0.012);
  const lowerMid = new THREE.Vector3(0, -0.21, -0.065);
  const lowerTip = new THREE.Vector3(0, -0.19, -0.115);
  const lowerBase = new THREE.Group();
  lowerBase.position.copy(lowerBasePos);
  root.add(lowerBase);
  {
    const lb = new Bucket();
    limbSeg(lb, new THREE.Vector3(), lowerMid, 0.021, 0.016, 'wood');
    lb.add(new THREE.SphereGeometry(0.02, 8, 6), 'wood', matrix(0, 0, 0));
    const d = lowerMid.clone().normalize();
    limbSeg(lb, d.clone().multiplyScalar(0.04), d.clone().multiplyScalar(0.056), 0.0225, 0.0225, 'verm');
    limbSeg(lb, d.clone().multiplyScalar(0.15), d.clone().multiplyScalar(0.168), 0.019, 0.019, 'verm');
    lb.build(mat, outline, hulls, lowerBase);
  }
  const lowerTipG = new THREE.Group();
  lowerTipG.position.copy(lowerMid);
  lowerBase.add(lowerTipG);
  {
    const lb = new Bucket();
    limbSeg(lb, new THREE.Vector3(), lowerTip, 0.016, 0.009, 'wood');
    lb.add(new THREE.SphereGeometry(0.016, 8, 6), 'wood', matrix(0, 0, 0));
    lb.add(new THREE.SphereGeometry(0.0115, 8, 6), 'hdrGold', matrix(0, lowerTip.y, lowerTip.z));
    lb.build(mat, outline, hulls, lowerTipG);
  }

  // string tube
  const string = new StringTube();
  root.add(string.mesh);

  return {
    id: 'rail',
    root,
    body,
    ghostGeo,
    muzzle: new THREE.Vector3(0, 0.04, -0.72),
    anchors: {
      grip: new THREE.Vector3(0, 0.0, 0.004),
      support: new THREE.Vector3(0, -0.02, 0.0),
    },
    upperBase,
    upperTip: upperTipG,
    lowerBase,
    lowerTip: lowerTipG,
    string,
    bow: {
      upperBasePos,
      upperMid,
      upperTip,
      lowerBasePos,
      lowerMid,
      lowerTip,
      nockY: 0.045,
      restZ: -0.17,
      drawLen: 0.5,
      arrowLen: 0.9,
    },
  };
}

function buildWakizashi(mat: THREE.Material, outline: THREE.Material | null, hulls: THREE.Mesh[]): WeaponBuild {
  const root = new THREE.Group();
  const b = new Bucket();
  b.add(new RoundedBoxGeometry(0.042, 0.18, 0.05, 2, 0.012), 'ironDark', matrix(0, -0.02, 0));
  b.add(new THREE.BoxGeometry(0.09, 0.022, 0.1), 'brass', matrix(0, -0.115, 0));
  b.add(new THREE.BoxGeometry(0.018, 0.62, 0.052), 'steel', matrix(0, -0.43, 0));
  b.add(new THREE.BoxGeometry(0.014, 0.54, 0.014), 'brass', matrix(0, -0.41, -0.03));
  const body = b.build(mat, outline, hulls, root);
  return {
    id: 'wakizashi',
    root,
    body,
    ghostGeo: body.geometry,
    muzzle: new THREE.Vector3(0, -0.75, 0),
    anchors: { grip: new THREE.Vector3(0, 0, 0), support: new THREE.Vector3(0, 0, 0) },
  };
}

/** Build the nocked/flying arrow (origin at nock, shaft toward -Z, length 0.9). */
export function buildArrow(mat: THREE.Material): THREE.Mesh {
  const b = new Bucket();
  b.add(new THREE.CylinderGeometry(0.0055, 0.0055, 0.88, 6), 'cream', matrix(0, 0, -0.44, HALF_PI));
  b.add(new THREE.ConeGeometry(0.015, 0.065, 6), 'iron', matrix(0, 0, -0.905, -HALF_PI));
  b.add(new THREE.CylinderGeometry(0.0076, 0.0076, 0.02, 6), 'brass', matrix(0, 0, -0.862, HALF_PI));
  b.add(new THREE.CylinderGeometry(0.0072, 0.0072, 0.016, 6), 'verm', matrix(0, 0, -0.04, HALF_PI));
  for (let i = 0; i < 3; i++) {
    const fin = new THREE.BoxGeometry(0.002, 0.04, 0.1);
    fin.translate(0, 0.022, 0);
    b.add(fin, 'hdrRed', matrix(0, 0, -0.092, 0, 0, (i / 3) * Math.PI * 2));
  }
  b.add(new THREE.SphereGeometry(0.0095, 6, 5), 'hdrGold', matrix(0, 0, 0));
  const mesh = b.build(mat, null, [], undefined);
  return mesh;
}

/** Build one of the three gun-slice weapons (or the blade fallback) as merged cel meshes. */
export function buildWeapon(
  id: WeaponId,
  mat: THREE.Material,
  outline: THREE.Material | null,
  hulls: THREE.Mesh[],
): WeaponBuild {
  if (id === 'pulse') return buildPulse(mat, outline, hulls);
  if (id === 'breacher') return buildBreacher(mat, outline, hulls);
  if (id === 'rail') return buildRail(mat, outline, hulls);
  return buildWakizashi(mat, outline, hulls);
}
