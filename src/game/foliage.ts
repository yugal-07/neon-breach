import * as THREE from 'three';
import { getTextureTier } from './textures';
import { clamp, makeRng, TAU } from './utils';

/**
 * Leafy foliage builders for village + landmark trees and shrubs.
 * Each builder returns one indexed, vertex-coloured geometry (position /
 * normal / uv / color) that merges cleanly with the existing world geometry
 * bags. Trees are built from real branching wood: a flared trunk forks into
 * curved limbs, secondary branches and thin twigs, and small folded leaf
 * blades grow in rosettes along the twigs (no solid canopy balls).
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

const TRUNK_DARK = lin('#33200F');
const TRUNK = lin('#4A2E1C');
const TRUNK_LIGHT = lin('#7A5232');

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
  warmChance: 0.06,
};
const MAPLE_PALETTE: LeafPalette = {
  dark: lin('#5A3026'),
  mid: lin('#9A4E2C'),
  light: lin('#D0803A'),
  warm: lin('#E0A046'),
  warmChance: 0.35,
};

// Phone tier: 4-vertex folded kite (2 tris instead of 8), same take on the leaf blade.
const LOW_LEAF_SHAPE: ReadonlyArray<readonly [number, number, number]> = [
  [0, -0.5, 0.0],
  [-0.34, -0.08, 0.05],
  [0.34, -0.08, 0.05],
  [0, 0.6, 0.0],
];
const LOW_LEAF_TRIS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 2, 1],
  [1, 2, 3],
];
const LOW_LEAF_SHADE = [0.82, 0.98, 1.1, 1.2];

// Desktop tier: folded 5-vertex blade (4 tris instead of 8) keeps the crease and curl.
const MED_LEAF_SHAPE: ReadonlyArray<readonly [number, number, number]> = [
  [0, -0.5, 0.0],
  [-0.34, -0.08, 0.06],
  [0, -0.04, -0.03],
  [0.34, -0.08, 0.06],
  [0, 0.6, 0.0],
];
const MED_LEAF_TRIS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 2, 1],
  [0, 3, 2],
  [1, 2, 4],
  [2, 3, 4],
];
const MED_LEAF_SHADE = [0.8, 0.96, 1.02, 1.02, 1.22];

class TreeGeo {
  readonly low = getTextureTier() === 'phone';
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
    p0: THREE.Vector3,
    p1: THREE.Vector3,
    r0: number,
    r1: number,
    seg: number,
    c0: RGB,
    c1: RGB,
  ): void {
    const d = this.dir.subVectors(p1, p0);
    if (d.lengthSq() < 1e-8) return;
    d.normalize();
    // Phone tier caps at 4 rings; desktop caps at 5 (trunk/limb silhouettes stay round enough).
    seg = this.low ? Math.max(3, Math.min(seg, 4)) : Math.min(seg, 5);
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
        this.vert(p.x + nx * r, p.y + ny * r, p.z + nz * r, nx, ny, nz, c, i / seg, ring);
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
    const shape = this.low ? LOW_LEAF_SHAPE : MED_LEAF_SHAPE;
    const tris = this.low ? LOW_LEAF_TRIS : MED_LEAF_TRIS;
    const shades = this.low ? LOW_LEAF_SHADE : MED_LEAF_SHADE;
    for (let i = 0; i < shape.length; i++) {
      const [px, py, pz] = shape[i]!;
      const droop = py > 0 ? -py * py * 0.26 : 0;
      const wx = center.x + this.xAxis.x * px * sx + dir.x * py * len + this.zAxis.x * (pz * len + droop * len);
      const wy = center.y + this.xAxis.y * px * sx + dir.y * py * len + this.zAxis.y * (pz * len + droop * len);
      const wz = center.z + this.xAxis.z * px * sx + dir.z * py * len + this.zAxis.z * (pz * len + droop * len);
      // Normal tilts across the blade half so the fold catches a shade edge.
      const nx = this.zAxis.x + this.xAxis.x * px * 0.35;
      const ny = this.zAxis.y + this.xAxis.y * px * 0.35;
      const nz = this.zAxis.z + this.xAxis.z * px * 0.35;
      const nl = Math.hypot(nx, ny, nz) || 1;
      scaleC(c, shades[i]!, shade);
      this.vert(wx, wy, wz, nx / nl, ny / nl, nz / nl, shade, 0.5 + px * 0.5, py + 0.5);
    }
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i]!;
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

const _up = new THREE.Vector3(0, 1, 0);

/** Point + tangent at fraction t along the 2-segment curve start→mid→end. */
function sampleBent(
  start: THREE.Vector3,
  mid: THREE.Vector3,
  end: THREE.Vector3,
  t: number,
  outPos: THREE.Vector3,
  outTan: THREE.Vector3,
): void {
  if (t <= 0.5) {
    const k = clamp(t * 2, 0, 1);
    outPos.lerpVectors(start, mid, k);
    outTan.subVectors(mid, start).normalize();
  } else {
    const k = clamp((t - 0.5) * 2, 0, 1);
    outPos.lerpVectors(mid, end, k);
    outTan.subVectors(end, mid).normalize();
  }
}

/** Two-segment bent branch (start→mid→end) with taper and bark colour gradient. */
function addBentBranch(
  g: TreeGeo,
  start: THREE.Vector3,
  mid: THREE.Vector3,
  end: THREE.Vector3,
  r0: number,
  r1: number,
  seg: number,
): void {
  const rMid = r0 + (r1 - r0) * 0.5;
  const cMid: RGB = [0, 0, 0];
  for (let k = 0; k < 3; k++) cMid[k] = TRUNK[k]! + (TRUNK_LIGHT[k]! - TRUNK[k]!) * 0.5;
  g.cylinder(start, mid, r0, rMid, seg, TRUNK, cMid);
  g.cylinder(mid, end, rMid, r1, Math.max(3, seg - 1), cMid, TRUNK_LIGHT);
}

/** Rosette of small leaves radiating from a twig point around `axis`. */
function addRosette(
  g: TreeGeo,
  rng: () => number,
  center: THREE.Vector3,
  axis: THREE.Vector3,
  leafLen: number,
  widthRatio: number,
  pal: LeafPalette,
  count: number,
  spread = 1,
): void {
  const ax = axis.clone().normalize();
  const ref = Math.abs(ax.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : _up;
  const side = new THREE.Vector3().crossVectors(ax, ref).normalize();
  const side2 = new THREE.Vector3().crossVectors(ax, side).normalize();
  const spin = rng() * TAU;
  const col: RGB = [0, 0, 0];
  // Fewer, slightly larger leaves keep canopy coverage while cutting vertex work.
  const n = g.low ? Math.max(2, Math.ceil(count * 0.6)) : Math.max(3, Math.ceil(count * 0.72));
  for (let i = 0; i < n; i++) {
    const a = spin + (i / n) * TAU + (rng() - 0.5) * 0.6;
    const radial = new THREE.Vector3()
      .addScaledVector(side, Math.cos(a))
      .addScaledVector(side2, Math.sin(a));
    const dir = new THREE.Vector3()
      .addScaledVector(ax, 0.4 + rng() * 0.35)
      .addScaledVector(radial, (0.72 + rng() * 0.4) * spread)
      .add(new THREE.Vector3(0, -0.1 + rng() * 0.24, 0))
      .normalize();
    const nrm = new THREE.Vector3()
      .addScaledVector(radial, 0.5)
      .addScaledVector(ax, 0.35)
      .addScaledVector(_up, 0.6)
      .normalize();
    const len = leafLen * (0.78 + rng() * 0.48) * (g.low ? 1 : 1.08);
    const w = widthRatio * (0.82 + rng() * 0.36) * (g.low ? 1 : 1.06);
    const upness = clamp(0.52 + radial.y * 0.32 * spread + ax.y * 0.2, 0, 1);
    pickLeafColor(rng, pal, upness, col);
    const lc = center.clone().addScaledVector(dir, len * 0.42);
    g.leaf(lc, dir, nrm, len, w, col);
  }
}

interface GrowOpts {
  pal: LeafPalette;
  leafLen: number;
  widthRatio: number;
  maxDepth: number;
  tipLeaves: number;
  alongLeaves: number;
  alongRosettes: number;
}

/**
 * Recursive branch: draws a bent limb, then forks into child branches at the
 * end. Terminal depth carries leaf rosettes along its outer half and at the tip.
 */
function growBranch(
  g: TreeGeo,
  rng: () => number,
  start: THREE.Vector3,
  dir: THREE.Vector3,
  len: number,
  rad: number,
  depth: number,
  opts: GrowOpts,
): void {
  const end = start.clone().addScaledVector(dir, len);
  // Random perpendicular bend + gentle gravity droop.
  const side = new THREE.Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5);
  side.addScaledVector(dir, -side.dot(dir));
  if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
  side.normalize();
  const droop = (depth === 0 ? 0.05 : 0.1) * len * (0.4 + rng() * 0.8);
  const mid = start
    .clone()
    .lerp(end, 0.5)
    .addScaledVector(side, len * (rng() - 0.35) * 0.14)
    .addScaledVector(_up, -droop);
  const rEnd = rad * (depth >= opts.maxDepth ? 0.42 : 0.66);
  const seg = depth === 0 ? 5 : depth === 1 ? 4 : 3;
  addBentBranch(g, start, mid, end, rad, rEnd, seg);

  if (depth >= opts.maxDepth) {
    // Terminal twig: leaf rosettes along the outer half and a fuller tip bunch.
    addRosette(g, rng, end, dir, opts.leafLen, opts.widthRatio, opts.pal, opts.tipLeaves);
    const p = new THREE.Vector3();
    const tan = new THREE.Vector3();
    for (let i = 0; i < opts.alongRosettes; i++) {
      const t = 0.48 + (i / Math.max(1, opts.alongRosettes)) * 0.42;
      sampleBent(start, mid, end, t, p, tan);
      addRosette(g, rng, p, tan, opts.leafLen * 0.9, opts.widthRatio, opts.pal, opts.alongLeaves);
    }
    return;
  }

  // Fork into child branches with a little upward bend (phototropism).
  const children = depth === 0 ? 3 : 2 + (rng() < 0.45 ? 1 : 0);
  const baseAz = rng() * TAU;
  const ref = Math.abs(dir.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : _up;
  const u = new THREE.Vector3().crossVectors(dir, ref).normalize();
  const v = new THREE.Vector3().crossVectors(dir, u).normalize();
  for (let k = 0; k < children; k++) {
    const az = baseAz + (k / children) * TAU + (rng() - 0.5) * 0.5;
    const tilt = 0.42 + rng() * 0.42;
    const nd = dir
      .clone()
      .multiplyScalar(Math.cos(tilt))
      .addScaledVector(u, Math.cos(az) * Math.sin(tilt))
      .addScaledVector(v, Math.sin(az) * Math.sin(tilt));
    nd.y += 0.16 + rng() * 0.12;
    nd.normalize();
    const clen = len * (0.62 + rng() * 0.2);
    growBranch(g, rng, end, nd, clen, rEnd * 0.96, depth + 1, opts);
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
  out: THREE.Vector3,
): THREE.Vector3 => {
  // Slight S-curve: lean grows faster near the crown.
  const f = frac * frac * 0.35 + frac * 0.65;
  out.set(x + lx * f, y + h * frac, z + lz * f);
  return out;
};

/** Leafy tree: flared trunk, forking limbs and twigs, leaf rosettes (no canopy balls). Pine = whorled needle branches. */
export function buildTree(x: number, y: number, z: number, h: number, seed: number, kind: TreeKind = 'pine'): THREE.BufferGeometry {
  const rng = makeRng(seed * 7919 + 13);
  const g = new TreeGeo();
  const scale = h / 5;
  const leanAng = rng() * TAU;
  const leanMag = h * (0.06 + rng() * 0.07);
  const lx = Math.cos(leanAng) * leanMag;
  const lz = Math.sin(leanAng) * leanMag;
  const r0 = 0.045 * h + 0.035;
  const p0 = new THREE.Vector3(x, y, z);
  const p1 = new THREE.Vector3();
  const p2 = new THREE.Vector3();
  const p3 = new THREE.Vector3();
  trunkPoint(x, y, z, h, lx, lz, kind === 'pine' ? 0.36 : 0.42, p1);
  trunkPoint(x, y, z, h, lx, lz, kind === 'pine' ? 0.72 : 0.78, p2);
  trunkPoint(x, y, z, h, lx, lz, 0.96, p3);

  const low = g.low;
  const segMain = low ? 5 : 7;
  if (kind === 'pine') {
    // Straight tapered trunk with a root flare.
    const flare = new THREE.Vector3(x, y + h * 0.06, z);
    g.cylinder(p0, flare, r0 * 1.45, r0 * 1.02, segMain, TRUNK_DARK, TRUNK);
    const pts = [flare, p1, p2, p3];
    const radii = [r0, r0 * 0.74, r0 * 0.5, r0 * 0.24];
    for (let i = 0; i < pts.length - 1; i++) {
      g.cylinder(pts[i]!, pts[i + 1]!, radii[i]!, radii[i + 1]!, segMain, i === 0 ? TRUNK : TRUNK_LIGHT, TRUNK_LIGHT);
    }
    const pal = PINE_PALETTE;
    const needleLen = 0.3 * scale;
    const needleW = 0.13;
    const tiers = low ? 5 : 7;
    for (let k = 0; k < tiers; k++) {
      const t = k / (tiers - 1);
      const heightFrac = 0.36 + 0.58 * t;
      const trunkP = trunkPoint(x, y, z, h, lx, lz, heightFrac, new THREE.Vector3());
      const branches = k === tiers - 1 ? (low ? 2 : 3) : low ? 3 : 4 + (seed + k) % 2;
      const baseAz = k * 1.1 + rng() * 0.6;
      for (let b = 0; b < branches; b++) {
        const az = baseAz + (b / branches) * TAU + (rng() - 0.5) * 0.5;
        const blen = h * 0.31 * (1 - t * 0.78) * (0.78 + rng() * 0.5);
        const elev = -0.22 + rng() * 0.3 + t * 0.12;
        const dir = new THREE.Vector3(Math.cos(az) * Math.cos(elev), Math.sin(elev), Math.sin(az) * Math.cos(elev));
        const mid = trunkP.clone().addScaledVector(dir, blen * 0.52).addScaledVector(_up, -blen * 0.07);
        const end = trunkP
          .clone()
          .addScaledVector(dir, blen * 0.92)
          .addScaledVector(_up, blen * 0.04 + (rng() - 0.5) * 0.1 * blen);
        const br = r0 * (0.26 - 0.15 * t);
        addBentBranch(g, trunkP, mid, end, br, Math.max(0.012, br * 0.34), 5);
        // Needle sprays along the outer 70% of each branch, plus a tip bunch.
        const p = new THREE.Vector3();
        const tan = new THREE.Vector3();
        const nodes = low ? 3 : 4;
        for (let n = 0; n < nodes; n++) {
          sampleBent(trunkP, mid, end, 0.3 + (n / (nodes - 1)) * 0.7, p, tan);
          addRosette(g, rng, p, tan, needleLen * (1 - n * 0.06), needleW, pal, 7, 0.8);
        }
        // Two short side twiglets near the outer branch fill the spray.
        for (const s of [-1, 1]) {
          sampleBent(trunkP, mid, end, 0.62 + rng() * 0.16, p, tan);
          const tdir = new THREE.Vector3(tan.z * s, 0.1, -tan.x * s).normalize();
          const tstart = p.clone();
          const tmid = tstart.clone().addScaledVector(tdir, blen * 0.14);
          const tend = tmid.clone().addScaledVector(tdir, blen * 0.12).addScaledVector(_up, blen * 0.03);
          g.cylinder(tstart, tmid, br * 0.24, br * 0.15, 4, TRUNK, TRUNK_LIGHT);
          g.cylinder(tmid, tend, br * 0.15, 0.012, 3, TRUNK_LIGHT, TRUNK_LIGHT);
          addRosette(g, rng, tend, tdir, needleLen * 0.92, needleW, pal, 6, 0.85);
        }
      }
    }
    // Leader tuft at the very top.
    const topDir = p3.clone().sub(p2).normalize();
    addRosette(g, rng, p3, topDir, needleLen * 0.95, needleW, pal, 9, 0.85);
    addRosette(g, rng, p2.clone().lerp(p3, 0.45), topDir, needleLen * 0.9, needleW, pal, 6, 0.85);
    return g.build();
  }

  // Broadleaf / maple: flared trunk, central leader, and radiating curved limbs.
  const pal = kind === 'maple' ? MAPLE_PALETTE : BROAD_PALETTE;
  const widthRatio = kind === 'maple' ? 0.72 : 0.68;
  const leafLen = (kind === 'maple' ? 0.21 : 0.22) * scale;
  const flare = new THREE.Vector3(x, y + h * 0.07, z);
  const fork = trunkPoint(x, y, z, h, lx, lz, 0.4, new THREE.Vector3());
  const top = trunkPoint(x, y, z, h, lx, lz, 0.86, new THREE.Vector3());
  g.cylinder(p0, flare, r0 * 1.5, r0 * 1.08, segMain, TRUNK_DARK, TRUNK);
  g.cylinder(flare, fork, r0 * 1.08, r0 * 0.86, segMain, TRUNK, TRUNK);
  g.cylinder(fork, p2, r0 * 0.86, r0 * 0.58, segMain, TRUNK, TRUNK_LIGHT);
  g.cylinder(p2, top, r0 * 0.58, r0 * 0.28, low ? 4 : 6, TRUNK_LIGHT, TRUNK_LIGHT);

  const opts: GrowOpts = {
    pal,
    leafLen,
    widthRatio,
    maxDepth: 2,
    tipLeaves: 8,
    alongLeaves: 5,
    alongRosettes: 2,
  };

  const limbs = 5;
  for (let k = 0; k < limbs; k++) {
    const t = k / (limbs - 1);
    const hf = 0.42 + 0.4 * t;
    const start = trunkPoint(x, y, z, h, lx, lz, hf, new THREE.Vector3());
    const az = k * 2.399963 + rng() * 0.8 + leanAng;
    const fromVert = 0.95 - 0.32 * t + (rng() - 0.5) * 0.18; // lower limbs spread wider
    const dir = new THREE.Vector3(
      Math.cos(az) * Math.sin(fromVert),
      Math.cos(fromVert),
      Math.sin(az) * Math.sin(fromVert),
    ).normalize();
    const len = h * (0.3 - 0.05 * t) * (0.86 + rng() * 0.26);
    const rad = r0 * (0.44 - 0.14 * t);
    growBranch(g, rng, start, dir, len, rad, 0, opts);
  }
  // Central leader continues the trunk and tops the crown.
  const leadDir = new THREE.Vector3(lx * 1.2, h * 0.5, lz * 1.2).normalize();
  growBranch(g, rng, top, leadDir, h * 0.2, r0 * 0.22, 1, opts);
  // A couple of low fork shoots fill the underside of the crown.
  for (let k = 0; k < 2; k++) {
    const az = rng() * TAU;
    const dir = new THREE.Vector3(Math.cos(az) * 0.95, 0.3 + rng() * 0.2, Math.sin(az) * 0.95).normalize();
    growBranch(g, rng, fork, dir, h * (0.2 + rng() * 0.06), r0 * 0.3, 1, opts);
  }
  return g.build();
}

/** Low leafy bush: woody stems forking into twigs with leaf rosettes, no inner ball. */
export function buildShrub(x: number, y: number, z: number, s: number, seed: number): THREE.BufferGeometry {
  const rng = makeRng(seed * 4421 + 7);
  const g = new TreeGeo();
  const pal = BROAD_PALETTE;
  const opts: GrowOpts = {
    pal,
    leafLen: 0.18 * s,
    widthRatio: 0.7,
    maxDepth: 1,
    tipLeaves: 7,
    alongLeaves: 5,
    alongRosettes: 2,
  };
  const base = new THREE.Vector3(x, y, z);
  const stems = g.low ? 3 : 5;
  for (let k = 0; k < stems; k++) {
    const az = (k / stems) * TAU + rng() * 0.7;
    const fromVert = 0.55 + rng() * 0.35;
    const dir = new THREE.Vector3(Math.cos(az) * Math.sin(fromVert), Math.cos(fromVert), Math.sin(az) * Math.sin(fromVert)).normalize();
    const len = s * (0.34 + rng() * 0.16);
    growBranch(g, rng, base, dir, len, 0.035 * s, 0, opts);
  }
  // Crown shoot rising from the middle.
  growBranch(g, rng, base, new THREE.Vector3(0, 1, 0), s * 0.42, 0.04 * s, 0, opts);
  return g.build();
}

/** Deterministic species pick for village trees from their seed. */
export function villageTreeKind(seed: number): TreeKind {
  const m = seed % 7;
  if (m < 4) return 'pine';
  if (m < 6) return 'broad';
  return 'maple';
}
