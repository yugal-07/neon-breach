import * as THREE from 'three';
import { clamp, makeRng, TAU } from './utils';

/**
 * Leafy foliage builders for village + landmark trees and shrubs.
 * Each builder returns one indexed, vertex-coloured geometry (position /
 * normal / uv / color) that merges cleanly with the existing world geometry
 * bags. Leaves are individual shingled blades with a folded midrib and a
 * dark-to-lit gradient, so canopies read as foliage rather than smooth pads.
 */

type RGB = [number, number, number];
const lin = (hex: string): RGB => {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
};
const scaleC = (c: RGB, k: number, out: RGB): RGB => {
  out[0] = c[0] * k;
  out[1] = c[1] * k;
  out[2] = c[2] * k;
  return out;
};

const TRUNK = lin('#4A2E1C');
const TRUNK_LIGHT = lin('#6E4A2C');

interface LeafPalette {
  dark: RGB;
  mid: RGB;
  light: RGB;
  warm: RGB;
  warmChance: number;
}

const PINE_PALETTE: LeafPalette = {
  dark: lin('#24402E'),
  mid: lin('#3E623C'),
  light: lin('#7C9A52'),
  warm: lin('#9A7A3A'),
  warmChance: 0.03,
};
const BROAD_PALETTE: LeafPalette = {
  dark: lin('#2A4C34'),
  mid: lin('#4F7642'),
  light: lin('#8FA85A'),
  warm: lin('#B58A3C'),
  warmChance: 0.08,
};
const MAPLE_PALETTE: LeafPalette = {
  dark: lin('#5A3026'),
  mid: lin('#9A4E2C'),
  light: lin('#D0803A'),
  warm: lin('#E0A046'),
  warmChance: 0.35,
};

// Leaf template: x = width, y = length (base -> tip), z = blade depth (fold).
const LEAF_SHAPE: ReadonlyArray<readonly [number, number, number]> = [
  [0, -0.5, 0.0],
  [-0.34, -0.1, 0.06],
  [0, -0.08, -0.03],
  [0.34, -0.1, 0.06],
  [-0.25, 0.24, 0.05],
  [0, 0.26, -0.025],
  [0.25, 0.24, 0.05],
  [0, 0.6, 0.0],
];
const LEAF_TRIS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 2, 1],
  [0, 3, 2],
  [1, 2, 5],
  [1, 5, 4],
  [2, 3, 6],
  [2, 6, 5],
  [4, 5, 7],
  [5, 6, 7],
];
// Brightness gradient along the leaf (base -> tip) so blades catch the moon.
const LEAF_SHADE = [0.8, 0.96, 1.02, 1.06, 1.08, 1.1, 1.14, 1.2];

class TreeGeo {
  private pos: number[] = [];
  private nor: number[] = [];
  private col: number[] = [];
  private uv: number[] = [];
  private idx: number[] = [];
  private count = 0;
  private readonly dir = new THREE.Vector3();
  private readonly uAxis = new THREE.Vector3();
  private readonly vAxis = new THREE.Vector3();
  private readonly ref = new THREE.Vector3();
  private readonly xAxis = new THREE.Vector3();
  private readonly zAxis = new THREE.Vector3();
  private readonly out = new THREE.Vector3();
  private readonly tmp: RGB = [0, 0, 0];

  private vert(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    c: RGB,
    u: number,
    v: number,
  ): number {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.col.push(c[0], c[1], c[2]);
    this.uv.push(u, v);
    return this.count++;
  }

  cylinder(
    p0: readonly [number, number, number],
    p1: readonly [number, number, number],
    r0: number,
    r1: number,
    seg: number,
    c0: RGB,
    c1: RGB,
  ): void {
    const d = this.dir.set(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
    if (d.lengthSq() < 1e-8) return;
    d.normalize();
    this.ref.set(0, 1, 0);
    if (Math.abs(d.y) > 0.9) this.ref.set(1, 0, 0);
    const u = this.uAxis.crossVectors(d, this.ref).normalize();
    const v = this.vAxis.crossVectors(d, u).normalize();
    const base = this.count;
    for (let ring = 0; ring < 2; ring++) {
      const p = ring === 0 ? p0 : p1;
      const r = ring === 0 ? r0 : r1;
      const c = ring === 0 ? c0 : c1;
      for (let i = 0; i < seg; i++) {
        const a = (i / seg) * TAU;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const nx = u.x * ca + v.x * sa;
        const ny = u.y * ca + v.y * sa;
        const nz = u.z * ca + v.z * sa;
        this.vert(p[0] + nx * r, p[1] + ny * r, p[2] + nz * r, nx, ny, nz, c, i / seg, ring);
      }
    }
    for (let i = 0; i < seg; i++) {
      const i2 = (i + 1) % seg;
      const a0 = base + i;
      const a1 = base + i2;
      const b0 = base + seg + i;
      const b1 = base + seg + i2;
      this.idx.push(a0, b0, a1, a1, b0, b1);
    }
  }

  /** Low-poly irregular ellipsoid used as the dark inner foliage barrier inside a canopy clump. */
  core(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, dark: RGB, light: RGB, phase: number): void {
    const stacks = 4;
    const slices = 7;
    const base = this.count;
    const ringStart: number[] = [];
    const shade: RGB = [0, 0, 0];
    for (let iy = 0; iy <= stacks; iy++) {
      ringStart[iy] = this.count - base;
      const v = iy / stacks;
      const phi = v * Math.PI;
      const uy = Math.cos(phi);
      const sr = Math.sin(phi);
      const n = iy === 0 || iy === stacks ? 1 : slices;
      for (let ix = 0; ix < n; ix++) {
        const theta = (ix / slices) * TAU;
        const lump = 1 + 0.1 * Math.sin(3 * theta + phase) * sr + 0.075 * Math.sin(2 * phi + phase * 1.7);
        const ux = sr * Math.cos(theta) * lump;
        const uyL = uy * lump;
        const uz = sr * Math.sin(theta) * lump;
        const nx = ux / rx;
        const ny = uyL / ry;
        const nz = uz / rz;
        const nl = Math.hypot(nx, ny, nz) || 1;
        const t = clamp(0.45 + uy * 0.42 + (lump - 1) * 1.4, 0, 1);
        shade[0] = dark[0] + (light[0] - dark[0]) * t;
        shade[1] = dark[1] + (light[1] - dark[1]) * t;
        shade[2] = dark[2] + (light[2] - dark[2]) * t;
        this.vert(cx + ux * rx, cy + uyL * ry, cz + uz * rz, nx / nl, ny / nl, nz / nl, shade, n === 1 ? 0.5 : ix / slices, 1 - v);
      }
    }
    const top = base + ringStart[0]!;
    const first = base + ringStart[1]!;
    for (let ix = 0; ix < slices; ix++) {
      this.idx.push(top, first + ((ix + 1) % slices), first + ix);
    }
    for (let iy = 1; iy < stacks - 1; iy++) {
      const ra = base + ringStart[iy]!;
      const rb = base + ringStart[iy + 1]!;
      for (let ix = 0; ix < slices; ix++) {
        const i2 = (ix + 1) % slices;
        const a0 = ra + ix;
        const a1 = ra + i2;
        const b0 = rb + ix;
        const b1 = rb + i2;
        this.idx.push(a0, b0, a1, a1, b0, b1);
      }
    }
    const last = base + ringStart[stacks - 1]!;
    const bottom = base + ringStart[stacks]!;
    for (let ix = 0; ix < slices; ix++) {
      this.idx.push(bottom, last + ix, last + ((ix + 1) % slices));
    }
  }

  /** Shingled leaf blade. `dir` is the base→tip direction, `bladeNormal` the outward face. */
  leaf(center: THREE.Vector3, dir: THREE.Vector3, bladeNormal: THREE.Vector3, len: number, widthRatio: number, c: RGB): void {
    this.xAxis.crossVectors(dir, bladeNormal);
    if (this.xAxis.lengthSq() < 1e-5) this.xAxis.set(1, 0, 0);
    this.xAxis.normalize();
    this.zAxis.crossVectors(this.xAxis, dir).normalize();
    if (this.zAxis.dot(bladeNormal) < 0) {
      this.zAxis.negate();
      this.xAxis.negate();
    }
    // Slight tip droop along -normal so leaves curl instead of reading flat.
    const sx = len * widthRatio;
    const base = this.count;
    const shade = this.tmp;
    for (let i = 0; i < LEAF_SHAPE.length; i++) {
      const [px, py, pz] = LEAF_SHAPE[i]!;
      const droop = py > 0 ? -py * py * 0.22 : 0;
      const wx = center.x + this.xAxis.x * px * sx + dir.x * py * len + this.zAxis.x * (pz * len + droop * len);
      const wy = center.y + this.xAxis.y * px * sx + dir.y * py * len + this.zAxis.y * (pz * len + droop * len);
      const wz = center.z + this.xAxis.z * px * sx + dir.z * py * len + this.zAxis.z * (pz * len + droop * len);
      // Normal tilts across the blade half so the fold catches a shade edge.
      const nx = this.zAxis.x + this.xAxis.x * px * 0.35;
      const ny = this.zAxis.y + this.xAxis.y * px * 0.35;
      const nz = this.zAxis.z + this.xAxis.z * px * 0.35;
      const nl = Math.hypot(nx, ny, nz) || 1;
      scaleC(c, LEAF_SHADE[i]!, shade);
      this.vert(wx, wy, wz, nx / nl, ny / nl, nz / nl, shade, 0.5 + px * 0.5, py + 0.5);
    }
    for (let i = 0; i < LEAF_TRIS.length; i++) {
      const t = LEAF_TRIS[i]!;
      this.idx.push(base + t[0], base + t[1], base + t[2]);
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

const pickLeafColor = (rng: () => number, pal: LeafPalette, upness: number, out: RGB): RGB => {
  if (rng() < pal.warmChance) {
    scaleC(pal.warm, 0.82 + rng() * 0.34, out);
    return out;
  }
  const u = clamp(upness + (rng() - 0.5) * 0.36, 0, 1);
  let a: RGB;
  let b: RGB;
  let t: number;
  if (u < 0.38) {
    a = pal.dark;
    b = pal.mid;
    t = u / 0.38;
  } else {
    a = pal.mid;
    b = pal.light;
    t = (u - 0.38) / 0.62;
  }
  out[0] = a[0] + (b[0] - a[0]) * t;
  out[1] = a[1] + (b[1] - a[1]) * t;
  out[2] = a[2] + (b[2] - a[2]) * t;
  const k = 0.86 + rng() * 0.3;
  out[0] *= k;
  out[1] *= k;
  out[2] *= k;
  return out;
};

// Fractions along a shell-hugging twig where leaf sprays attach (0 = bough shoulder, 1 = twig tip).
const LEAF_NODE_T = [0.2, 0.46, 0.73, 1.0];

const _vD = new THREE.Vector3();
const _vU = new THREE.Vector3();
const _vV = new THREE.Vector3();
const _vS = new THREE.Vector3();
const _vM = new THREE.Vector3();
const _vT = new THREE.Vector3();
const _vTmp = new THREE.Vector3();
const _vBase = new THREE.Vector3();
const _vTan = new THREE.Vector3();
const _vRad = new THREE.Vector3();
const _vNorm = new THREE.Vector3();
const _vFan = new THREE.Vector3();
const _vDir = new THREE.Vector3();
const _leafCenter = new THREE.Vector3();
const _tmpColor: RGB = [0, 0, 0];

/** Sample position + local tangent at a fraction of the arclength along the 2-segment twig S→M→T. */
function sampleTwig(
  s: THREE.Vector3,
  m: THREE.Vector3,
  t: THREE.Vector3,
  frac: number,
  outPos: THREE.Vector3,
  outTan: THREE.Vector3,
): void {
  const l1 = s.distanceTo(m);
  const l2 = m.distanceTo(t);
  const d = frac * (l1 + l2);
  if (d <= l1 && l1 > 1e-6) {
    outPos.lerpVectors(s, m, d / l1);
    outTan.subVectors(m, s).normalize();
  } else {
    outPos.lerpVectors(m, t, l2 > 1e-6 ? clamp((d - l1) / l2, 0, 1) : 0);
    outTan.subVectors(t, m).normalize();
  }
}

function addFoliageClump(
  g: TreeGeo,
  rng: () => number,
  cx: number,
  cy: number,
  cz: number,
  rx: number,
  ry: number,
  rz: number,
  leafCount: number,
  leafLen: number,
  widthRatio: number,
  pal: LeafPalette,
  boughs = 6,
): void {
  const phase = rng() * TAU;
  const coreDark: RGB = scaleC(pal.dark, 0.6, [0, 0, 0]);
  const coreLight: RGB = scaleC(pal.mid, 0.62, [0, 0, 0]);

  // Dark inner foliage core: three overlapping lumpy ellipsoids block any line of sight
  // through the crown while staying well inside the outer leaf shell.
  g.core(cx, cy, cz, rx * 0.62, ry * 0.62, rz * 0.62, coreDark, coreLight, phase);
  const lobeAng = rng() * TAU;
  for (let j = 0; j < 2; j++) {
    const a = lobeAng + j * Math.PI;
    const ox = Math.cos(a) * rx * 0.2;
    const oy = (rng() - 0.5) * ry * 0.2;
    const oz = Math.sin(a) * rz * 0.2;
    g.core(cx + ox, cy + oy, cz + oz, rx * 0.47, ry * 0.47, rz * 0.47, coreDark, coreLight, phase + 1.9 + j * 1.7);
  }

  const twigR = clamp(((rx + rz) * 0.5) * 0.034, 0.02, 0.04);
  const twigsPerBough = 3;
  const totalNodes = boughs * twigsPerBough * LEAF_NODE_T.length;
  const leavesPerNode = Math.floor(leafCount / totalNodes);
  const extraLeaves = leafCount - leavesPerNode * totalNodes;
  let nodeIndex = 0;

  for (let b = 0; b < boughs; b++) {
    // Golden-spiral bough distribution covers the whole crown ellipsoid evenly.
    const gy = 1 - (2 * (b + 0.5)) / boughs;
    const gr = Math.sqrt(Math.max(0, 1 - gy * gy));
    const ga = b * 2.399963 + rng() * 0.7;
    _vD.set(gr * Math.cos(ga) + (rng() - 0.5) * 0.16, gy + (rng() - 0.5) * 0.16, gr * Math.sin(ga) + (rng() - 0.5) * 0.16).normalize();
    _vU.set(0, 1, 0);
    if (Math.abs(_vD.y) > 0.92) _vU.set(1, 0, 0);
    _vV.crossVectors(_vD, _vU).normalize();
    _vU.crossVectors(_vV, _vD).normalize();

    // Bough from the limb hub inside the core out to the shoulder where twigs fork.
    const rS = 0.69 + rng() * 0.06;
    _vS.set(cx + _vD.x * rx * rS, cy + _vD.y * ry * rS, cz + _vD.z * rz * rS);
    g.cylinder([cx, cy, cz], [_vS.x, _vS.y, _vS.z], twigR * 1.6, twigR * 1.05, 5, TRUNK, TRUNK_LIGHT);

    const baseAz = rng() * TAU;
    const spread = 0.62 + rng() * 0.3;
    for (let tw = 0; tw < twigsPerBough; tw++) {
      const az = baseAz + (tw * TAU) / twigsPerBough + (rng() - 0.5) * 0.35;
      const sp = spread + (rng() - 0.5) * 0.16;
      const ca = Math.cos(az);
      const sa = Math.sin(az);
      // Tip direction bends tangentially around the crown surface.
      _vTmp
        .set(
          _vD.x + (_vU.x * ca + _vV.x * sa) * sp + (rng() - 0.5) * 0.1,
          _vD.y + (_vU.y * ca + _vV.y * sa) * sp + (rng() - 0.5) * 0.1,
          _vD.z + (_vU.z * ca + _vV.z * sa) * sp + (rng() - 0.5) * 0.1,
        )
        .normalize();
      _vBase.set(_vD.x + _vTmp.x, _vD.y + _vTmp.y, _vD.z + _vTmp.z).normalize();
      const rM = 0.86 + rng() * 0.06;
      const rT = 0.97 + rng() * 0.09;
      _vM.set(cx + _vBase.x * rx * rM, cy + _vBase.y * ry * rM, cz + _vBase.z * rz * rM);
      _vT.set(cx + _vTmp.x * rx * rT, cy + _vTmp.y * ry * rT, cz + _vTmp.z * rz * rT);
      g.cylinder([_vS.x, _vS.y, _vS.z], [_vM.x, _vM.y, _vM.z], twigR, twigR * 0.62, 4, TRUNK, TRUNK_LIGHT);
      g.cylinder([_vM.x, _vM.y, _vM.z], [_vT.x, _vT.y, _vT.z], twigR * 0.62, twigR * 0.28, 4, TRUNK_LIGHT, TRUNK_LIGHT);

      for (let ni = 0; ni < LEAF_NODE_T.length; ni++) {
        sampleTwig(_vS, _vM, _vT, LEAF_NODE_T[ni]!, _vBase, _vTan);
        const nLeaves = leavesPerNode + (nodeIndex < extraLeaves ? 1 : 0);
        nodeIndex++;
        if (nLeaves <= 0) continue;

        // Radial direction in unit-sphere space (ellipsoid normalised out of the clump radii).
        _vRad.set((_vBase.x - cx) / rx, (_vBase.y - cy) / ry, (_vBase.z - cz) / rz).normalize();
        _vNorm.copy(_vRad);
        _vNorm.y += 0.24;
        _vNorm.x += (rng() - 0.5) * 0.3;
        _vNorm.y += (rng() - 0.5) * 0.2;
        _vNorm.z += (rng() - 0.5) * 0.3;
        _vNorm.normalize();

        // Spray fan opens around the twig tangent, lying roughly tangent to the crown.
        _vFan.copy(_vTan).addScaledVector(_vRad, 0.1);
        _vFan.addScaledVector(_vNorm, -_vFan.dot(_vNorm));
        if (_vFan.lengthSq() < 1e-4) _vFan.crossVectors(_vNorm, _vU);
        _vFan.normalize();

        const step = nLeaves === 2 ? 1.15 : nLeaves === 3 ? 0.86 : 0.7;
        const spin = (rng() - 0.5) * 0.45;
        const upness = clamp(0.55 + _vRad.y * 0.42, 0, 1);
        for (let k = 0; k < nLeaves; k++) {
          _vDir.copy(_vFan).applyAxisAngle(_vNorm, (k - (nLeaves - 1) * 0.5) * step + spin + (rng() - 0.5) * 0.24);
          const len = leafLen * (0.82 + rng() * 0.36);
          const w = widthRatio * (0.9 + rng() * 0.22);
          // Leaf template's base sits at -0.5·len from its centre; shift so the base is on the twig.
          _leafCenter.copy(_vBase).addScaledVector(_vDir, len * 0.5);
          g.leaf(_leafCenter, _vDir, _vNorm, len, w, pickLeafColor(rng, pal, upness, _tmpColor));
        }
      }
    }
  }
}

export type TreeKind = 'pine' | 'broad' | 'maple';

const trunkPoint = (
  x: number,
  y: number,
  z: number,
  h: number,
  lx: number,
  lz: number,
  frac: number,
  out: [number, number, number],
): [number, number, number] => {
  // Slight S-curve: lean grows faster near the crown.
  const f = frac * frac * 0.35 + frac * 0.65;
  out[0] = x + lx * f;
  out[1] = y + h * frac;
  out[2] = z + lz * f;
  return out;
};

/** Leafy tree: gnarly trunk + branches + shingled leaf clumps. Pine = layered cloud crown. */
export function buildTree(x: number, y: number, z: number, h: number, seed: number, kind: TreeKind = 'pine'): THREE.BufferGeometry {
  const rng = makeRng(seed * 7919 + 13);
  const g = new TreeGeo();
  const scale = h / 5;
  const leanAng = rng() * TAU;
  const leanMag = h * (0.07 + rng() * 0.07);
  const lx = Math.cos(leanAng) * leanMag;
  const lz = Math.sin(leanAng) * leanMag;
  const r0 = 0.045 * h + 0.035;
  const p0: [number, number, number] = [x, y, z];
  const p1: [number, number, number] = [0, 0, 0];
  const p2: [number, number, number] = [0, 0, 0];
  const p3: [number, number, number] = [0, 0, 0];
  trunkPoint(x, y, z, h, lx, lz, kind === 'pine' ? 0.36 : 0.42, p1);
  trunkPoint(x, y, z, h, lx, lz, kind === 'pine' ? 0.72 : 0.78, p2);
  trunkPoint(x, y, z, h, lx, lz, 0.96, p3);
  const trunkDark = scaleC(TRUNK, 0.9, [0, 0, 0] as RGB) as RGB;

  if (kind === 'pine') {
    const pts = [p0, p1, p2, p3];
    const radii = [r0, r0 * 0.72, r0 * 0.5, r0 * 0.3];
    for (let i = 0; i < pts.length - 1; i++) {
      g.cylinder(pts[i]!, pts[i + 1]!, radii[i]!, radii[i + 1]!, 7, i === 0 ? trunkDark : TRUNK, i === 0 ? TRUNK : TRUNK_LIGHT);
    }
    const pal = PINE_PALETTE;
    const clumps = seed % 3 === 0 ? 7 : 6;
    for (let k = 0; k < clumps; k++) {
      const t = k / (clumps - 1);
      const heightFrac = 0.46 + 0.5 * t;
      const ang = k * 2.399 + rng() * 1.1;
      const spread = h * 0.27 * (1 - t * 0.74) * (0.7 + rng() * 0.55);
      const bx = x + lx * heightFrac + Math.cos(ang) * spread;
      const by = y + h * heightFrac + (rng() - 0.5) * h * 0.06;
      const bz = z + lz * heightFrac + Math.sin(ang) * spread;
      // Branch from the trunk into the clump hub; the clump's boughs and twigs continue from there.
      const tr: [number, number, number] = [0, 0, 0];
      trunkPoint(x, y, z, h, lx, lz, clamp(heightFrac - 0.09, 0.2, 0.85), tr);
      const br = r0 * (0.3 - t * 0.14);
      g.cylinder(tr, [bx, by, bz], br, br * 0.45, 5, TRUNK, TRUNK_LIGHT);
      const cr = h * (0.2 - 0.055 * t) * (0.88 + rng() * 0.3);
      const leaves = 176 + Math.floor(rng() * 17);
      addFoliageClump(g, rng, bx, by, bz, cr * 1.1, cr * 0.62, cr, leaves, 0.32 * scale, 0.62, pal, 6);
    }
    // Crown tuft at the leader.
    const topR = h * 0.16 * (0.9 + rng() * 0.25);
    g.cylinder(p2, p3, r0 * 0.5, r0 * 0.26, 6, TRUNK, TRUNK_LIGHT);
    const topLeaves = 180 + Math.floor(rng() * 17);
    addFoliageClump(
      g,
      rng,
      p3[0],
      p3[1] + topR * 0.1,
      p3[2],
      topR * 1.05,
      topR * 0.72,
      topR,
      topLeaves,
      0.31 * scale,
      0.62,
      pal,
      6,
    );
    return g.build();
  }

  // Broadleaf / maple: forked trunk and a rounded crown of leaf clusters.
  const pal = kind === 'maple' ? MAPLE_PALETTE : BROAD_PALETTE;
  const widthRatio = kind === 'maple' ? 0.7 : 0.68;
  const fork: [number, number, number] = [p1[0], p1[1] - h * 0.04, p1[2]];
  g.cylinder(p0, fork, r0 * 0.95, r0 * 0.68, 7, trunkDark, TRUNK);
  const limbs = 4;
  const crownY = y + h * 0.7;
  for (let k = 0; k < limbs; k++) {
    const ang = (k / limbs) * TAU + rng() * 0.9;
    const t = k / (limbs - 1);
    const rad = h * (0.25 - 0.05 * t) * (0.8 + rng() * 0.35);
    const cx = p1[0] + Math.cos(ang) * rad;
    const cy = y + h * (0.56 + 0.28 * (k % 2 ? 0.7 : 1)) + rng() * h * 0.05;
    const cz = p1[2] + Math.sin(ang) * rad;
    const cr = h * (0.265 - 0.03 * t) * (0.85 + rng() * 0.3);
    const cyC = cy + cr * 0.35;
    g.cylinder(fork, [cx, cyC, cz], r0 * 0.42, r0 * 0.16, 5, TRUNK, TRUNK_LIGHT);
    const leaves = 178 + Math.floor(rng() * 23);
    addFoliageClump(g, rng, cx, cyC, cz, cr * 1.04, cr * 0.88, cr * 1.04, leaves, 0.33 * scale, widthRatio, pal, 7);
  }
  // Central crown lobe.
  const topR = h * 0.29;
  const topCy = crownY + h * 0.2;
  g.cylinder(p1, [p2[0], topCy, p2[2]], r0 * 0.55, r0 * 0.2, 6, TRUNK, TRUNK_LIGHT);
  const topLeaves = 188 + Math.floor(rng() * 21);
  addFoliageClump(g, rng, p2[0], topCy, p2[2], topR * 1.05, topR * 0.86, topR * 1.05, topLeaves, 0.34 * scale, widthRatio, pal, 7);
  // Two lower filler clusters to round out the silhouette, each on its own branch from the fork.
  for (let k = 0; k < 2; k++) {
    const ang = rng() * TAU;
    const cr = h * 0.22;
    const fx = p1[0] + Math.cos(ang) * h * 0.22;
    const fy = y + h * (0.48 + rng() * 0.08);
    const fz = p1[2] + Math.sin(ang) * h * 0.22;
    g.cylinder(fork, [fx, fy, fz], r0 * 0.3, r0 * 0.11, 5, TRUNK, TRUNK_LIGHT);
    const fillerLeaves = 140 + Math.floor(rng() * 21);
    addFoliageClump(g, rng, fx, fy, fz, cr, cr * 0.8, cr, fillerLeaves, 0.31 * scale, widthRatio, pal, 5);
  }
  return g.build();
}

/** Low leafy bush with no trunk. */
export function buildShrub(x: number, y: number, z: number, s: number, seed: number): THREE.BufferGeometry {
  const rng = makeRng(seed * 4421 + 7);
  const g = new TreeGeo();
  const pal = BROAD_PALETTE;
  const stemR = 0.05 * s;

  // Central crown clump on a short basal stem.
  const c0r = s * (0.4 + rng() * 0.05);
  const c0y = y + s * (0.36 + rng() * 0.04);
  g.cylinder([x, y, z], [x, c0y, z], stemR, stemR * 0.45, 5, TRUNK, TRUNK_LIGHT);
  const c0Leaves = 120 + Math.floor(rng() * 13);
  addFoliageClump(g, rng, x, c0y, z, c0r * 1.08, c0r * 0.74, c0r * 1.08, c0Leaves, 0.24 * s, 0.68, pal, 5);

  // Four low skirt clumps sitting on the ground around it so the bush is dense to the base.
  const sides = 4;
  for (let k = 0; k < sides; k++) {
    const ang = (k / sides) * TAU + 0.45 + (rng() - 0.5) * 0.7;
    const off = s * (0.27 + rng() * 0.1);
    const cx = x + Math.cos(ang) * off;
    const cz = z + Math.sin(ang) * off;
    const cr = s * (0.3 + rng() * 0.06);
    const ry = cr * 0.74;
    // Centre the clump low enough that the foliage core and downward sprays touch the ground.
    const cy = y + ry * 0.72;
    g.cylinder([x, y, z], [cx, cy, cz], stemR, stemR * 0.4, 5, TRUNK, TRUNK_LIGHT);
    const leaves = 100 + Math.floor(rng() * 15);
    addFoliageClump(g, rng, cx, cy, cz, cr * 1.08, ry, cr * 1.08, leaves, 0.23 * s, 0.68, pal, 4);
  }
  return g.build();
}

/** Deterministic species pick for village trees from their seed. */
export function villageTreeKind(seed: number): TreeKind {
  const m = seed % 7;
  if (m < 4) return 'pine';
  if (m < 6) return 'broad';
  return 'maple';
}
