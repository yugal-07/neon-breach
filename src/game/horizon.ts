import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeRng, TAU } from './utils';
import { terrainHeight } from './terrain';

export interface HorizonHandle {
  update(dt: number, elapsed: number): void;
  setPalette(ink: THREE.Color, horizon: THREE.Color, gold: THREE.Color): void;
  dispose(): void;
}

// ------------------------------------------------------------------ small helpers

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

const ss = (e0: number, e1: number, x: number): number => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

function hash2(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function vnoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm(x: number, y: number, seed: number, oct: number): number {
  let amp = 0.5;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < oct; i++) {
    sum += amp * vnoise(x * freq, y * freq, seed + i * 101);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

const hex = (h: string): THREE.Color => new THREE.Color(h);

// Moon key-light direction matches the world's locked night sun offset.
const SUN_DIR = new THREE.Vector3(-0.413, 0.688, -0.596).normalize();

const PAL = {
  // mountains & ridges: moonlit indigo / blue-grey
  mossHillA: hex('#33465f'),
  mossHillB: hex('#293b54'),
  forestA: hex('#263650'),
  forestB: hex('#2e405c'),
  rockA: hex('#3f5172'),
  rockB: hex('#566a8c'),
  ochre: hex('#7f8cab'),
  tan: hex('#98a4c0'),
  washi: hex('#d9dfee'),
  ridge: [hex('#3a4a6c'), hex('#4b5c80'), hex('#62749a')],
  // mist: cool pale lavender-blue
  mistA: hex('#dfe4f2'),
  mistB: hex('#c8d2e8'),
  // village: dark silhouettes with muted warm thatch/vermilion/gold accents
  vStone: hex('#565b70'),
  vWood: hex('#272c3e'),
  vVermilion: hex('#6e2f2c'),
  vGold: hex('#c29a4c'),
  vBronze: hex('#9d844c'),
  vRoof: hex('#242d45'),
  vRoofAlt: hex('#303c57'),
  vThatch: hex('#7c6b55'),
  vThatchB: hex('#8b7860'),
  vTile: hex('#2b354b'),
  vTileB: hex('#36425b'),
  vRidgeThatch: hex('#514639'),
  vRidgeTile: hex('#1e2537'),
  vPlaster: hex('#8f96ae'),
  vTrunk: hex('#2e2a33'),
  vLeafLight: hex('#3c556b'),
  vLeafDark: hex('#223448'),
  vLeafWarm: hex('#516374'),
  vCedarA: hex('#263c4c'),
  vCedarB: hex('#30495a'),
  vCedarDark: hex('#1b2c3c'),
  vBambooCulm: hex('#5f6f72'),
  vBambooLeaf: hex('#3c5568'),
};

function shaded(base: THREE.Color, nx: number, ny: number, nz: number, amt = 0.34): THREE.Color {
  const len = Math.hypot(nx, ny, nz) || 1;
  const d = Math.max(0, (nx * SUN_DIR.x + ny * SUN_DIR.y + nz * SUN_DIR.z) / len);
  return base.clone().multiplyScalar(0.82 + amt * d);
}

// ------------------------------------------------------------------ mountain massif

interface MassifOpts {
  cx: number;
  cz: number;
  yaw: number;
  width: number;
  depth: number;
  height: number;
  seed: number;
  peaks: number;
  cols: number;
  rows: number;
  rounded: boolean;
  snowline: number;
}

const SKIRT = 1.16; // outer grid expansion; border ring stays at terrain height

function makeMassif(rng: () => number, o: MassifOpts): THREE.BufferGeometry {
  const { cx, cz, yaw, width, depth, height, seed, cols, rows, rounded, snowline } = o;
  const halfW = width * 0.5;
  const halfD = depth * 0.5;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const nv = (cols + 1) * (rows + 1);
  const pos = new Float32Array(nv * 3);
  const rawH = new Float32Array(nv);

  interface Peak {
    t: number;
    z: number;
    w: number;
    sx: number;
    sz: number;
  }
  const peaks: Peak[] = [];
  const nP = o.peaks;
  for (let i = 0; i < nP; i++) {
    const f = nP === 1 ? 0 : i / (nP - 1);
    const t = nP === 1 ? 0 : -0.42 + f * 0.84 + (rng() - 0.5) * 0.12;
    const z = (rng() - 0.5) * (rounded ? 0.2 : 0.34);
    let w = 0.78 + rng() * 0.22;
    if (nP > 1) w *= 1 - 0.16 * Math.abs(f - 0.5) * 2;
    peaks.push({
      t,
      z,
      w,
      sx: rounded ? 0.78 : 0.78 - 0.05 * nP,
      sz: rounded ? 0.72 : 0.64,
    });
  }

  let maxRaw = 0;
  let idx = 0;
  for (let j = 0; j <= rows; j++) {
    const lz = ((j / rows) * 2 - 1) * halfD * SKIRT;
    for (let i = 0; i <= cols; i++) {
      const lx = ((i / cols) * 2 - 1) * halfW * SKIRT;
      const wx = cx + lx * cosY - lz * sinY;
      const wz = cz + lx * sinY + lz * cosY;
      const u = lx / halfW;
      const v = lz / halfD;
      const r = Math.hypot(u, v);
      const ang = Math.atan2(v, u);
      const bn = 0.85 + 0.26 * fbm(Math.cos(ang) * 1.8 + seed * 0.17, Math.sin(ang) * 1.8 - seed * 0.11, seed + 3, 3);
      const mask = 1 - ss(0.58, 0.96, r / bn);

      let ridge = 0;
      for (const p of peaks) {
        const du = (u - p.t) / p.sx;
        const dv = (v - p.z) / p.sz;
        const g = p.w * Math.exp(-(du * du + dv * dv));
        ridge += g * g * g * g;
      }
      ridge = Math.pow(ridge, 0.36);
      const dome = 0.32 * Math.exp(-((u / 0.82) * (u / 0.82) + (v / 0.66) * (v / 0.66)));
      let raw = rounded ? ridge * 0.72 + dome * 0.42 : ridge * 0.86 + dome * 0.32;
      const gully = 1 - Math.abs(2 * fbm(u * 2.7 + 3.1, v * 2.7 - 1.7, seed + 11, 3) - 1);
      const detail = fbm(u * 5.4 + 0.7, v * 5.4 + 2.3, seed + 17, 4);
      const spurs = (gully - 0.55) * 0.34 + (detail - 0.5) * 0.28;
      raw *= 1 + spurs * (rounded ? 0.32 : 0.44);
      raw *= mask;
      if (raw < 0) raw = 0;
      rawH[idx] = raw;
      if (raw > maxRaw) maxRaw = raw;
      // Base sampled from the terrain, sunk 1.5 m so the skirt never floats.
      pos[idx * 3] = wx;
      pos[idx * 3 + 1] = terrainHeight(wx, wz) - 1.5;
      pos[idx * 3 + 2] = wz;
      idx++;
    }
  }
  if (maxRaw < 1e-4) maxRaw = 1e-4;
  const hNorm = new Float32Array(nv);
  for (let k = 0; k < nv; k++) {
    const h = rawH[k] / maxRaw;
    hNorm[k] = h;
    pos[k * 3 + 1] += h * height;
  }

  const indices: number[] = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const A = j * (cols + 1) + i;
      const B = A + 1;
      const C = A + cols + 1;
      const D = C + 1;
      indices.push(A, C, B, B, C, D);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setIndex(indices);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  const nrm = geo.getAttribute('normal') as THREE.BufferAttribute;

  const colors = new Float32Array(nv * 3);
  const tmp = new THREE.Color();
  const capStart = snowline / Math.max(1, height);
  for (let k = 0; k < nv; k++) {
    const wx = pos[k * 3];
    const wz = pos[k * 3 + 2];
    const h = hNorm[k];
    const ny = clamp01(nrm.getY(k));
    const slope = 1 - ny;
    const sun = clamp01(nrm.getX(k) * SUN_DIR.x + nrm.getY(k) * SUN_DIR.y + nrm.getZ(k) * SUN_DIR.z);
    const n1 = fbm(wx * 0.045 + 11.3, wz * 0.045 - 4.1, seed + 41, 3);
    const n2 = fbm(wx * 0.14 - 2.7, wz * 0.14 + 9.2, seed + 53, 2);

    // Woodblock strata: quantised height bands blended into the height ramp.
    const bands = rounded ? 5 : 8;
    const bandF = h * bands + n1 * 0.85 + n2 * 0.25;
    const hq = Math.min(1, Math.floor(bandF) / bands);
    const hmix = h * 0.58 + hq * 0.42;

    if (rounded) tmp.copy(PAL.mossHillA).lerp(PAL.mossHillB, clamp01(0.25 + n1 * 0.8));
    else tmp.copy(PAL.forestA).lerp(PAL.forestB, clamp01(0.2 + n1 * 0.85));

    const rockT = ss(0.14, 0.58, hmix + slope * 0.3 + (n1 - 0.5) * 0.18) * (rounded ? 0.34 : 0.95);
    tmp.lerp(PAL.rockA, rockT * 0.62);
    tmp.lerp(PAL.rockB, rockT * 0.38 * clamp01(n2 * 1.2));

    const warmT = clamp01((sun - 0.24) * 1.9) * ss(0.2, 0.7, hmix) * (rounded ? 0.42 : 0.8);
    tmp.lerp(PAL.tan, warmT * 0.58);
    tmp.lerp(PAL.ochre, warmT * 0.42);

    const ridgeWarm = ss(0.5, 0.92, h) * (rounded ? 0.15 : 0.35) * clamp01(0.4 + n2 * 0.8);
    tmp.lerp(PAL.ochre, ridgeWarm * 0.5);

    const strata = 0.93 + 0.08 * (Math.floor(bandF) & 1) + 0.04 * n2;
    tmp.multiplyScalar(strata * (0.88 + 0.16 * clamp01(h * 1.5)));

    const capT = ss(capStart - 0.045, capStart + 0.07, h + (n1 - 0.5) * 0.1) * (0.62 + 0.38 * clamp01(ny * 1.7));
    if (capT > 0) {
      tmp.lerp(PAL.washi, capT * 0.9);
      tmp.lerp(PAL.tan, capT * warmT * 0.25);
    }
    colors[k * 3] = tmp.r;
    colors[k * 3 + 1] = tmp.g;
    colors[k * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

// ------------------------------------------------------------------ far silhouette ridges

interface RidgeStripOpts {
  innerR: number;
  crestR: number;
  outerR: number;
  crestH: number;
  seed: number;
  color: THREE.Color;
  segs: number;
}

function makeRidgeStrip(o: RidgeStripOpts): THREE.BufferGeometry {
  const segs = o.segs;
  const nv = (segs + 1) * 3;
  const pos = new Float32Array(nv * 3);
  const col = new Float32Array(nv * 3);
  const idx: number[] = [];
  const radii = [o.innerR, o.crestR, o.outerR];
  const rowMul = [0.86, 1.07, 0.86];
  const tmp = new THREE.Color();
  for (let s = 0; s <= segs; s++) {
    const a = (s / segs) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    // Periodic noise on the circle => seamless 360 crest line.
    const n = fbm(ca * 2.1 + o.seed * 0.37, sa * 2.1 - o.seed * 0.21, o.seed, 4);
    const n2 = fbm(ca * 4.6 - o.seed * 0.13, sa * 4.6 + o.seed * 0.17, o.seed + 9, 3);
    const cragN = Math.max(0, fbm(ca * 1.1 + 7.3, sa * 1.1 - 2.4, o.seed + 23, 2) - 0.45) / 0.55;
    const f = Math.max(0.18, 0.4 + 0.86 * Math.pow(n, 1.2) + 0.22 * (n2 - 0.5) + cragN * cragN * 0.35);
    for (let r = 0; r < 3; r++) {
      const R = radii[r];
      const x = sa * R;
      const z = ca * R;
      const baseY = terrainHeight(x, z) - 8;
      const y = r === 1 ? baseY + o.crestH * f : baseY - 1.5 + o.crestH * f * (r === 0 ? 0.04 : 0.02);
      const vi = s * 3 + r;
      pos[vi * 3] = x;
      pos[vi * 3 + 1] = y;
      pos[vi * 3 + 2] = z;
      tmp.copy(o.color).multiplyScalar(rowMul[r] * (0.93 + 0.14 * n2));
      col[vi * 3] = tmp.r;
      col[vi * 3 + 1] = tmp.g;
      col[vi * 3 + 2] = tmp.b;
    }
    if (s < segs) {
      const aBase = s * 3;
      const bBase = (s + 1) * 3;
      for (let r = 0; r < 2; r++) {
        const A = aBase + r;
        const B = A + 1;
        const C = bBase + r;
        const D = C + 1;
        idx.push(A, B, C, C, B, D);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setIndex(idx);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

// ------------------------------------------------------------------ mist bands

interface MistSpec {
  innerR: number;
  outerR: number;
  baseY: number;
  speed: number;
  phase: number;
  opacity: number;
  seed: number;
}

const MIST_SPECS: MistSpec[] = [
  { innerR: 112, outerR: 160, baseY: 13, speed: 0.01, phase: 0.7, opacity: 0.42, seed: 311 },
  { innerR: 168, outerR: 232, baseY: 30, speed: -0.007, phase: 2.1, opacity: 0.38, seed: 523 },
  { innerR: 236, outerR: 312, baseY: 52, speed: 0.005, phase: 4.4, opacity: 0.34, seed: 787 },
];

function makeMistGeometry(o: MistSpec): THREE.BufferGeometry {
  const segs = 72;
  const bands = 4;
  const rowT = [0, 0.36, 0.68, 1];
  const nv = (segs + 1) * bands;
  const pos = new Float32Array(nv * 3);
  const col = new Float32Array(nv * 4);
  const idx: number[] = [];
  const tmp = new THREE.Color();
  for (let s = 0; s <= segs; s++) {
    const a = (s / segs) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const patchN = fbm(ca * 2.7 + o.seed * 0.31, sa * 2.7 - o.seed * 0.19, o.seed, 3);
    const patch = 0.2 + 0.8 * ss(0.28, 0.72, patchN);
    const n2 = fbm(ca * 6.1 + 4.2, sa * 6.1 - 1.9, o.seed + 7, 2);
    for (let r = 0; r < bands; r++) {
      const t = rowT[r];
      const R = o.innerR + (o.outerR - o.innerR) * t;
      const vi = s * bands + r;
      pos[vi * 3] = sa * R;
      pos[vi * 3 + 1] = 0;
      pos[vi * 3 + 2] = ca * R;
      const radial = Math.sin(Math.PI * Math.pow(t, 0.85));
      const alpha = clamp01(o.opacity * radial * patch * (0.72 + 0.4 * n2));
      tmp.copy(PAL.mistA).lerp(PAL.mistB, clamp01(0.2 + n2 * 0.8));
      col[vi * 4] = tmp.r;
      col[vi * 4 + 1] = tmp.g;
      col[vi * 4 + 2] = tmp.b;
      col[vi * 4 + 3] = alpha;
    }
    if (s < segs) {
      const aBase = s * bands;
      const bBase = (s + 1) * bands;
      for (let r = 0; r < bands - 1; r++) {
        const A = aBase + r;
        const B = bBase + r;
        const C = A + 1;
        const D = B + 1;
        idx.push(A, C, B, B, C, D);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setIndex(idx);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 4));
  return geo;
}

// ------------------------------------------------------------------ distant village geometry

type V3 = [number, number, number];

interface TriT {
  a: V3;
  b: V3;
  c: V3;
  cr: number;
  cg: number;
  cb: number;
}

function pushTri(out: TriT[], a: V3, b: V3, c: V3, col: THREE.Color, shade = 1): void {
  out.push({ a, b, c, cr: col.r * shade, cg: col.g * shade, cb: col.b * shade });
}

function pushTemplatePrism(
  out: TriT[],
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  rA: number,
  rB: number,
  sides: number,
  col: THREE.Color,
  shade = 1,
): void {
  for (let k = 0; k < sides; k++) {
    const a0 = (k / sides) * TAU;
    const a1 = ((k + 1) / sides) * TAU;
    const am = (a0 + a1) * 0.5;
    const c = shaded(col, Math.sin(am), 0.3, Math.cos(am), 0.34).multiplyScalar(shade);
    const A0: V3 = [ax + Math.sin(a0) * rA, ay, az + Math.cos(a0) * rA];
    const A1: V3 = [ax + Math.sin(a1) * rA, ay, az + Math.cos(a1) * rA];
    const B0: V3 = [bx + Math.sin(a0) * rB, by, bz + Math.cos(a0) * rB];
    const B1: V3 = [bx + Math.sin(a1) * rB, by, bz + Math.cos(a1) * rB];
    pushTri(out, A0, A1, B1, c);
    pushTri(out, A0, B1, B0, c);
  }
}

function pushPad(out: TriT[], cx: number, cy: number, cz: number, r: number, seed: number, colTop: THREE.Color, colBot: THREE.Color): void {
  const sides = 7;
  const ring: V3[] = [];
  for (let k = 0; k < sides; k++) {
    const a = (k / sides) * TAU;
    const rr = r * (0.76 + hash2(k, seed, 7) * 0.46);
    ring.push([cx + Math.sin(a) * rr, cy + (hash2(k, seed, 13) - 0.5) * r * 0.2, cz + Math.cos(a) * rr]);
  }
  const top: V3 = [cx, cy + r * 0.42, cz];
  const bot: V3 = [cx, cy - r * 0.24, cz];
  for (let k = 0; k < sides; k++) {
    const k2 = (k + 1) % sides;
    const cT = shaded(colTop, 0, 1, 0, 0.2).multiplyScalar(0.9 + hash2(k, seed, 29) * 0.28);
    const cB = shaded(colBot, 0, -1, 0, 0.2).multiplyScalar(0.9 + hash2(k, seed, 31) * 0.2);
    pushTri(out, ring[k], ring[k2], top, cT);
    pushTri(out, ring[k2], ring[k], bot, cB);
  }
}

function makeCloudPineTemplate(seed: number, pads: number): TriT[] {
  const out: TriT[] = [];
  pushTemplatePrism(out, 0, 0, 0, 0.3, 2.8, 0.1, 0.44, 0.34, 5, PAL.vTrunk);
  pushTemplatePrism(out, 0.3, 2.8, 0.1, -0.15, 5.4, 0.35, 0.34, 0.24, 5, PAL.vTrunk);
  pushTemplatePrism(out, -0.15, 5.4, 0.35, 0.25, 7.6, 0.1, 0.24, 0.12, 5, PAL.vTrunk);
  const spots: [number, number, number, number][] = [
    [1.4, 5.5, 0.1, 1.5],
    [-1.35, 6.0, 0.5, 1.5],
    [0.3, 6.7, -1.25, 1.3],
    [-0.95, 7.0, 0.9, 1.2],
    [1.1, 7.3, -0.65, 1.15],
    [-0.15, 8.0, 0.35, 1.1],
    [0.55, 8.7, -0.4, 0.9],
    [-0.3, 8.85, 0.6, 0.78],
  ];
  for (let i = 0; i < pads; i++) {
    const p = spots[i];
    const top = i % 2 === 0 ? PAL.vLeafLight : PAL.vLeafWarm;
    pushPad(out, p[0], p[1], p[2], p[3], seed + i * 17, top, PAL.vLeafDark);
  }
  return out;
}

function makeCedarTemplate(): TriT[] {
  const out: TriT[] = [];
  pushTemplatePrism(out, 0, 0, 0, 0.05, 5.0, 0, 0.42, 0.26, 4, PAL.vTrunk);
  pushTemplatePrism(out, 0.05, 5.0, 0, 0, 9.6, 0, 0.26, 0.12, 4, PAL.vTrunk);
  const tiers: [number, number, number][] = [
    [2.2, 2.9, 2.9],
    [4.3, 2.45, 2.7],
    [6.2, 1.95, 2.5],
    [7.9, 1.35, 2.5],
  ];
  for (let t = 0; t < tiers.length; t++) {
    const [ty, rBase, th] = tiers[t];
    const sides = 7;
    const baseCol = t % 2 === 0 ? PAL.vCedarA : PAL.vCedarB;
    const ring: V3[] = [];
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * TAU;
      const rr = rBase * (0.72 + hash2(k, t + 3, 19) * 0.52);
      ring.push([Math.sin(a) * rr, ty + (hash2(k, t + 5, 23) - 0.5) * 0.7, Math.cos(a) * rr]);
    }
    const apex: V3 = [0, ty + th, 0];
    const under: V3 = [0, ty - 0.15, 0];
    for (let k = 0; k < sides; k++) {
      const k2 = (k + 1) % sides;
      const am = ((k + 0.5) / sides) * TAU;
      const cSide = shaded(baseCol, Math.sin(am), 0.55, Math.cos(am), 0.42).multiplyScalar(0.92 + hash2(k, t, 37) * 0.18);
      pushTri(out, ring[k], ring[k2], apex, cSide);
      pushTri(out, ring[k2], ring[k], under, shaded(PAL.vCedarDark, 0, -1, 0, 0.2));
    }
  }
  return out;
}

function makeBambooTemplate(): TriT[] {
  const out: TriT[] = [];
  for (let s = 0; s < 5; s++) {
    const a = (s / 5) * TAU + 0.4;
    const br = 0.3 + hash2(s, 1, 41) * 0.6;
    const bx = Math.sin(a) * br;
    const bz = Math.cos(a) * br;
    const leanX = Math.sin(a) * (0.35 + hash2(s, 2, 41) * 0.55);
    const leanZ = Math.cos(a) * (0.35 + hash2(s, 3, 41) * 0.55);
    const topY = 9.2 + hash2(s, 4, 41) * 2.4;
    const my = topY * 0.5;
    const mx = bx + leanX * 0.5;
    const mz = bz + leanZ * 0.5;
    const tx = bx + leanX;
    const tz = bz + leanZ;
    pushTemplatePrism(out, bx, 0, bz, mx, my, mz, 0.12, 0.09, 3, PAL.vBambooCulm);
    pushTemplatePrism(out, mx, my, mz, tx, topY, tz, 0.09, 0.055, 3, PAL.vBambooCulm);
    for (let l = 0; l < 2; l++) {
      const la = (s * 1.7 + l * 1.9) % TAU;
      const dx = Math.sin(la) * 1.1;
      const dz = Math.cos(la) * 1.1;
      const px = Math.cos(la) * 0.5;
      const pz = -Math.sin(la) * 0.5;
      const c = shaded(PAL.vBambooLeaf, 0, 1, 0, 0.3).multiplyScalar(0.88 + hash2(s, l, 43) * 0.25);
      const p0: V3 = [tx, topY - 0.4, tz];
      const p1: V3 = [tx + dx * 0.5 + px, topY + 0.5, tz + dz * 0.5 + pz];
      const p2: V3 = [tx + dx, topY + 0.1, tz + dz];
      const p3: V3 = [tx + dx * 0.5 - px, topY + 0.55, tz + dz * 0.5 - pz];
      pushTri(out, p0, p1, p2, c);
      pushTri(out, p0, p2, p3, c);
    }
  }
  return out;
}

class Soup {
  private pos: number[] = [];
  private col: number[] = [];

  addTri(a: V3, b: V3, c: V3, col: THREE.Color, shade = 1): void {
    const r = col.r * shade;
    const g = col.g * shade;
    const bl = col.b * shade;
    this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    this.col.push(r, g, bl, r, g, bl, r, g, bl);
  }

  addQuad(a: V3, b: V3, c: V3, d: V3, col: THREE.Color, shade = 1): void {
    this.addTri(a, b, c, col, shade);
    this.addTri(a, c, d, col, shade);
  }

  addTemplate(tris: TriT[], ox: number, oy: number, oz: number, yaw: number, scale: number, bright: number): void {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const X = (p: V3): number => ox + (p[0] * c - p[2] * s) * scale;
    const Y = (p: V3): number => oy + p[1] * scale;
    const Z = (p: V3): number => oz + (p[0] * s + p[2] * c) * scale;
    for (const t of tris) {
      this.pos.push(
        X(t.a), Y(t.a), Z(t.a),
        X(t.b), Y(t.b), Z(t.b),
        X(t.c), Y(t.c), Z(t.c),
      );
      const r = t.cr * bright;
      const g = t.cg * bright;
      const bl = t.cb * bright;
      this.col.push(r, g, bl, r, g, bl, r, g, bl);
    }
  }

  build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    geo.computeVertexNormals();
    return geo;
  }
}

function addPrism(
  soup: Soup,
  ox: number,
  oy: number,
  oz: number,
  rB: number,
  rT: number,
  h: number,
  sides: number,
  rot: number,
  col: THREE.Color,
  shadeAmt = 0.34,
  capTop = false,
): void {
  for (let k = 0; k < sides; k++) {
    const a0 = rot + (k / sides) * TAU;
    const a1 = rot + ((k + 1) / sides) * TAU;
    const am = (a0 + a1) * 0.5;
    const c = shaded(col, Math.sin(am), 0.25, Math.cos(am), shadeAmt);
    const b0: V3 = [ox + Math.sin(a0) * rB, oy, oz + Math.cos(a0) * rB];
    const b1: V3 = [ox + Math.sin(a1) * rB, oy, oz + Math.cos(a1) * rB];
    const t0: V3 = [ox + Math.sin(a0) * rT, oy + h, oz + Math.cos(a0) * rT];
    const t1: V3 = [ox + Math.sin(a1) * rT, oy + h, oz + Math.cos(a1) * rT];
    soup.addQuad(b0, b1, t1, t0, c);
  }
  if (capTop) {
    const c = shaded(col, 0, 1, 0, shadeAmt);
    const center: V3 = [ox, oy + h, oz];
    for (let k = 0; k < sides; k++) {
      const a0 = rot + (k / sides) * TAU;
      const a1 = rot + ((k + 1) / sides) * TAU;
      const p0: V3 = [ox + Math.sin(a0) * rT, oy + h, oz + Math.cos(a0) * rT];
      const p1: V3 = [ox + Math.sin(a1) * rT, oy + h, oz + Math.cos(a1) * rT];
      soup.addTri(p0, p1, center, c);
    }
  }
}

function addHipRoof(
  soup: Soup,
  ox: number,
  oy: number,
  oz: number,
  eaveR: number,
  lift: number,
  roofH: number,
  scale: number,
): void {
  const sides = 8;
  const rTop = eaveR * 0.2;
  const yTop = oy + lift + roofH;
  const eave: V3[] = [];
  const top: V3[] = [];
  for (let k = 0; k < sides; k++) {
    const a = (k / sides) * TAU;
    const isCorner = k % 2 === 0;
    const r = isCorner ? eaveR : eaveR * 0.7;
    const y = oy + (isCorner ? lift : 0);
    eave.push([ox + Math.sin(a) * r, y, oz + Math.cos(a) * r]);
    const rt = isCorner ? rTop : rTop * 0.78;
    top.push([ox + Math.sin(a) * rt, yTop, oz + Math.cos(a) * rt]);
  }
  for (let k = 0; k < sides; k++) {
    const k2 = (k + 1) % sides;
    const a = ((k + 0.5) / sides) * TAU;
    const base = k % 2 === 0 ? PAL.vRoof : PAL.vRoofAlt;
    const c = shaded(base, Math.sin(a) * 0.7, 0.7, Math.cos(a) * 0.7, 0.42);
    soup.addQuad(eave[k], eave[k2], top[k2], top[k], c);
  }
  const cTop = shaded(PAL.vRoofAlt, 0, 1, 0, 0.15);
  const apex: V3 = [ox, yTop + 0.18 * scale, oz];
  for (let k = 0; k < sides; k++) {
    const k2 = (k + 1) % sides;
    soup.addTri(top[k], top[k2], apex, cTop);
  }
}

function addPagoda(soup: Soup, ox: number, oz: number, groundY: number, tiers: number, scale: number): void {
  const plinthR = 3.9 * scale;
  addPrism(soup, ox, groundY - 2.2, oz, plinthR * 1.08, plinthR, 2.7, 8, 0, PAL.vStone, 0.3, true);
  let y = groundY + 0.5 * scale;
  let w = 2.7 * scale;
  const bodyH = 2.15 * scale;
  for (let t = 0; t < tiers; t++) {
    const bodyCol = t % 2 === 0 ? PAL.vVermilion : PAL.vWood;
    addPrism(soup, ox, y, oz, w, w * 0.86, bodyH, 8, 0.39, bodyCol, 0.42);
    addPrism(soup, ox, y + bodyH * 0.76, oz, w * 1.08, w * 1.16, bodyH * 0.22, 8, 0.39, PAL.vGold, 0.46);
    const roofY = y + bodyH;
    const eaveR = w * 1.78;
    const lift = 0.5 * scale;
    const roofH = 1.2 * scale;
    addHipRoof(soup, ox, roofY, oz, eaveR, lift, roofH, scale);
    y = roofY + roofH * 0.58 + lift * 0.2;
    w *= 0.8;
  }
  // spire: rod, diminishing rings, needle jewel
  const spireH = 4.2 * scale;
  const baseY = y;
  addPrism(soup, ox, baseY - 0.3 * scale, oz, 0.14 * scale, 0.07 * scale, spireH, 4, 0.2, PAL.vBronze, 0.4);
  for (let r = 0; r < 5; r++) {
    const fy = baseY + (0.5 + r * 0.5) * scale;
    const rr = (0.55 - r * 0.075) * scale;
    addPrism(soup, ox, fy, oz, rr, rr * 0.55, 0.16 * scale, 6, 0, PAL.vBronze, 0.5);
  }
  addPrism(soup, ox, baseY + spireH * 0.72, oz, 0.1 * scale, 0, spireH * 0.34, 4, 0, PAL.vGold, 0.5);
}

function addFarmhouse(soup: Soup, cx: number, cz: number, yaw: number, rng: () => number): void {
  const gy = terrainHeight(cx, cz);
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const P = (lx: number, ly: number, lz: number): V3 => [cx + lx * c - lz * s, gy + ly, cz + lx * s + lz * c];
  const N = (nx: number, ny: number, nz: number): [number, number, number] => [nx * c - nz * s, ny, nx * s + nz * c];

  const hw = 2.2 + rng() * 1.25;
  const hd = 1.8 + rng() * 1.0;
  const wallH = 1.35 + rng() * 0.55;
  const roofH = 1.25 + rng() * 0.85;
  const ov = 0.55;
  const ex = hw + ov;
  const ez = hd + ov;
  const eaveY = wallH - 0.22;
  const ridgeY = wallH + roofH;
  const thatch = rng() < 0.68;
  const baseCol = thatch ? (rng() < 0.5 ? PAL.vThatch : PAL.vThatchB) : rng() < 0.5 ? PAL.vTile : PAL.vTileB;
  const wallCol = rng() < 0.35 ? PAL.vPlaster : PAL.vWood;
  const ridgeCol = thatch ? PAL.vRidgeThatch : PAL.vRidgeTile;

  // walls with a buried skirt so roofs never float on sloping terrain
  const yb = -1.6;
  const walls: [V3, V3, V3, V3, number, number, number][] = [
    [P(-hw, yb, hd), P(hw, yb, hd), P(hw, wallH, hd), P(-hw, wallH, hd), 0, 0, 1],
    [P(hw, yb, -hd), P(-hw, yb, -hd), P(-hw, wallH, -hd), P(hw, wallH, -hd), 0, 0, -1],
    [P(hw, yb, hd), P(hw, yb, -hd), P(hw, wallH, -hd), P(hw, wallH, hd), 1, 0, 0],
    [P(-hw, yb, -hd), P(-hw, yb, hd), P(-hw, wallH, hd), P(-hw, wallH, -hd), -1, 0, 0],
  ];
  for (const w of walls) {
    const n = N(w[4], w[5], w[6]);
    soup.addQuad(w[0], w[1], w[2], w[3], shaded(wallCol, n[0], n[1], n[2], 0.4));
  }

  const nPlus = N(0, ez, roofH);
  const cPlus = shaded(baseCol, nPlus[0], nPlus[1], nPlus[2], 0.38);
  const nMinus = N(0, ez, -roofH);
  const cMinus = shaded(baseCol, nMinus[0], nMinus[1], nMinus[2], 0.38);

  const hip = rng() < 0.35;
  if (!hip) {
    soup.addQuad(P(-ex, eaveY, ez), P(ex, eaveY, ez), P(ex, ridgeY, 0), P(-ex, ridgeY, 0), cPlus);
    soup.addQuad(P(ex, eaveY, -ez), P(-ex, eaveY, -ez), P(-ex, ridgeY, 0), P(ex, ridgeY, 0), cMinus);
    const nR = N(1, 0, 0);
    const nL = N(-1, 0, 0);
    soup.addTri(P(ex, eaveY, -ez), P(ex, eaveY, ez), P(ex, ridgeY, 0), shaded(wallCol, nR[0], nR[1], nR[2], 0.35));
    soup.addTri(P(-ex, eaveY, ez), P(-ex, eaveY, -ez), P(-ex, ridgeY, 0), shaded(wallCol, nL[0], nL[1], nL[2], 0.35));
  } else {
    const rx = hw * 0.42;
    soup.addQuad(P(-ex, eaveY, ez), P(ex, eaveY, ez), P(rx, ridgeY, 0), P(-rx, ridgeY, 0), cPlus);
    soup.addQuad(P(ex, eaveY, -ez), P(-ex, eaveY, -ez), P(-rx, ridgeY, 0), P(rx, ridgeY, 0), cMinus);
    const nR = N(1, 0.45, 0);
    const nL = N(-1, 0.45, 0);
    soup.addTri(P(ex, eaveY, ez), P(ex, eaveY, -ez), P(rx, ridgeY, 0), shaded(baseCol, nR[0], nR[1], nR[2], 0.4));
    soup.addTri(P(-ex, eaveY, -ez), P(-ex, eaveY, ez), P(-rx, ridgeY, 0), shaded(baseCol, nL[0], nL[1], nL[2], 0.4));
  }
  // ridge cap
  const rx = hip ? hw * 0.42 : ex;
  const rc = shaded(ridgeCol, 0, 1, 0, 0.25);
  soup.addQuad(P(-rx, ridgeY, 0.2), P(rx, ridgeY, 0.2), P(rx, ridgeY + 0.22, 0), P(-rx, ridgeY + 0.22, 0), rc);
  soup.addQuad(P(rx, ridgeY, -0.2), P(-rx, ridgeY, -0.2), P(-rx, ridgeY + 0.22, 0), P(rx, ridgeY + 0.22, 0), rc);
}

// ------------------------------------------------------------------ public factory

export function createHorizon(scene: THREE.Scene): HorizonHandle {
  const rng = makeRng(0x5eed1a7);
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const meshes: THREE.Mesh[] = [];

  const addMesh = (geo: THREE.BufferGeometry, mat: THREE.Material, renderOrder = 0): THREE.Mesh => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = renderOrder;
    scene.add(mesh);
    meshes.push(mesh);
    return mesh;
  };

  // -------- mountains: near foothills, mid massifs, far silhouette ridges (1 draw call)
  const mountainParts: THREE.BufferGeometry[] = [];

  const nearCount = 11;
  for (let i = 0; i < nearCount; i++) {
    const width = 26 + rng() * 19;
    const depth = width * (0.72 + rng() * 0.24);
    const halfFoot = 0.5 * SKIRT * Math.hypot(width, depth);
    const minR = 100 + halfFoot + 6;
    const radius = minR + rng() * Math.max(0, 150 - minR);
    const ang = (i / nearCount) * TAU + (rng() - 0.5) * 0.26;
    mountainParts.push(
      makeMassif(rng, {
        cx: Math.sin(ang) * radius,
        cz: Math.cos(ang) * radius,
        yaw: rng() * TAU,
        width,
        depth,
        height: 13 + rng() * 21,
        seed: 101 + i * 37,
        peaks: 2 + Math.floor(rng() * 2),
        cols: 18,
        rows: 14,
        rounded: true,
        snowline: 999,
      }),
    );
  }

  const midCount = 13;
  for (let i = 0; i < midCount; i++) {
    const width = 58 + rng() * 52;
    const depth = width * (0.66 + rng() * 0.3);
    const halfFoot = 0.5 * SKIRT * Math.hypot(width, depth);
    const minR = 100 + halfFoot + 6;
    const radius = minR + rng() * Math.max(0, 230 - minR);
    const ang = (i / midCount) * TAU + (rng() - 0.5) * 0.22;
    mountainParts.push(
      makeMassif(rng, {
        cx: Math.sin(ang) * radius,
        cz: Math.cos(ang) * radius,
        yaw: rng() * TAU,
        width,
        depth,
        height: 55 + rng() * 75,
        seed: 211 + i * 53,
        peaks: 2 + Math.floor(rng() * 3),
        cols: 26,
        rows: 18,
        rounded: false,
        snowline: 86 + rng() * 12,
      }),
    );
  }

  const ridgeStrips: RidgeStripOpts[] = [
    { innerR: 242, crestR: 268, outerR: 288, crestH: 88, seed: 811, color: PAL.ridge[0], segs: 96 },
    { innerR: 280, crestR: 308, outerR: 330, crestH: 108, seed: 907, color: PAL.ridge[1], segs: 96 },
    { innerR: 322, crestR: 350, outerR: 372, crestH: 128, seed: 1013, color: PAL.ridge[2], segs: 96 },
  ];
  for (const s of ridgeStrips) mountainParts.push(makeRidgeStrip(s));

  const mountainGeo = mergeGeometries(mountainParts, false);
  for (const g of mountainParts) g.dispose();
  if (!mountainGeo) throw new Error('horizon: failed to merge mountain geometry');
  const mountainMat = new THREE.MeshBasicMaterial({ vertexColors: true, fog: true });
  geometries.add(mountainGeo);
  materials.add(mountainMat);
  addMesh(mountainGeo, mountainMat);

  // -------- distant village: pagodas, hamlets, pines/cedars/bamboo (1 draw call)
  const soup = new Soup();

  // 1-2 tiered pagodas at radius 90-120, kept clear of the playable square.
  const pagodaDefs = [
    { ang: 0.38 + (rng() - 0.5) * 0.08, r: 93 + rng() * 9, tiers: 5, scale: 1.12 },
    { ang: 3.76 + (rng() - 0.5) * 0.08, r: 103 + rng() * 8, tiers: 3, scale: 0.98 },
  ];
  for (const p of pagodaDefs) {
    const px = Math.sin(p.ang) * p.r;
    const pz = Math.cos(p.ang) * p.r;
    addPagoda(soup, px, pz, terrainHeight(px, pz), p.tiers, p.scale);
  }

  // 4 hamlet clusters of farmhouses on the apron.
  const clusterAngles = [0.16, 1.62, 3.18, 4.74];
  const roofSpacing = 4.6;
  for (let ci = 0; ci < clusterAngles.length; ci++) {
    const ang = clusterAngles[ci] + (rng() - 0.5) * 0.1;
    const maxComp = Math.max(Math.abs(Math.sin(ang)), Math.abs(Math.cos(ang)));
    const minR = 70 / maxComp + 21 + 2;
    const radius = minR + rng() * Math.max(0, 112 - minR);
    const ccx = Math.sin(ang) * radius;
    const ccz = Math.cos(ang) * radius;
    const count = 18 + Math.floor(rng() * 5);
    const placed: [number, number][] = [];
    for (let n = 0; n < count; n++) {
      let lx = 0;
      let lz = 0;
      for (let attempt = 0; attempt < 80; attempt++) {
        const a = rng() * TAU;
        const rr = Math.sqrt(rng()) * 14.6;
        lx = Math.sin(a) * rr;
        lz = Math.cos(a) * rr;
        let good = true;
        for (const q of placed) {
          const dx = q[0] - lx;
          const dz = q[1] - lz;
          if (dx * dx + dz * dz < roofSpacing * roofSpacing) {
            good = false;
            break;
          }
        }
        if (good) break;
      }
      placed.push([lx, lz]);
      addFarmhouse(soup, ccx + lx, ccz + lz, rng() * TAU, rng);
    }
  }

  // 100 conifer / bamboo silhouettes on the apron ring.
  const pineA = makeCloudPineTemplate(0x11, 7);
  const pineB = makeCloudPineTemplate(0x2b, 8);
  const cedarT = makeCedarTemplate();
  const bambooT = makeBambooTemplate();
  const treeCount = 100;
  for (let i = 0; i < treeCount; i++) {
    const kind = i % 10;
    const tmpl = kind < 2 ? pineA : kind < 4 ? pineB : kind < 8 ? cedarT : bambooT;
    const canopyR = kind < 4 ? 5.2 : kind < 8 ? 4.8 : 3.4;
    const ang = (i / treeCount) * TAU + (rng() - 0.5) * 0.22;
    const maxComp = Math.max(Math.abs(Math.sin(ang)), Math.abs(Math.cos(ang)));
    const minR = (70 + canopyR + 1) / maxComp;
    let radius = 81 + rng() * 35;
    if (radius < minR) radius = minR + rng() * Math.max(0.1, 117 - minR);
    const wx = Math.sin(ang) * radius;
    const wz = Math.cos(ang) * radius;
    const scale = 0.82 + rng() * 0.46;
    const yaw = rng() * TAU;
    const bright = 0.85 + rng() * 0.27;
    soup.addTemplate(tmpl, wx, terrainHeight(wx, wz) - 0.4, wz, yaw, scale, bright);
  }

  const villageGeo = soup.build();
  const villageMat = new THREE.MeshBasicMaterial({ vertexColors: true, fog: true, side: THREE.DoubleSide });
  geometries.add(villageGeo);
  materials.add(villageMat);
  addMesh(villageGeo, villageMat);

  // -------- drifting mist bands between ridge layers (3 draw calls)
  const mistMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: true,
  });
  materials.add(mistMat);
  const groundRef = terrainHeight(0, 0);
  const mistLayers = MIST_SPECS.map((spec, idx) => {
    const geo = makeMistGeometry(spec);
    geometries.add(geo);
    const baseY = groundRef + spec.baseY;
    const mesh = addMesh(geo, mistMat, 20 + idx);
    mesh.position.y = baseY;
    return { mesh, spec, baseY };
  });

  // -------- material tinting
  const WHITE = new THREE.Color(1, 1, 1);
  const temp = new THREE.Color();
  const applyTint = (
    target: THREE.Color,
    a: THREE.Color,
    b: THREE.Color,
    c: THREE.Color,
    aWeight: number,
    targetLum: number,
    whiten: number,
  ): void => {
    target.copy(a).lerp(b, aWeight).lerp(c, 0.15);
    const lum = 0.2126 * target.r + 0.7152 * target.g + 0.0722 * target.b;
    target.multiplyScalar(Math.max(0.5, Math.min(2.2, targetLum / Math.max(0.12, lum))));
    target.lerp(WHITE, whiten);
    target.r = Math.min(1.35, Math.max(0.18, target.r));
    target.g = Math.min(1.35, Math.max(0.18, target.g));
    target.b = Math.min(1.35, Math.max(0.18, target.b));
  };

  return {
    update(_dt: number, elapsed: number): void {
      for (const layer of mistLayers) {
        layer.mesh.rotation.y = layer.spec.phase + elapsed * layer.spec.speed;
        layer.mesh.position.y = layer.baseY + Math.sin(elapsed * 0.07 + layer.spec.phase * 2.3) * 1.3;
      }
    },

    setPalette(ink: THREE.Color, horizon: THREE.Color, gold: THREE.Color): void {
      // Mountains/ridges: moonlit indigo-blue grey, slightly lifted for depth.
      applyTint(temp, horizon, ink, gold, 0.42, 0.94, 0.06);
      mountainMat.color.copy(temp);
      // Distant village: darker cool silhouettes, faint warm gold/vermilion survives in vertex colours.
      applyTint(temp, horizon, ink, gold, 0.68, 0.62, 0.02);
      villageMat.color.copy(temp);
      // Mist bands: cool pale lavender near-white.
      applyTint(temp, horizon, gold, WHITE, 0.16, 1.08, 0.4);
      mistMat.color.copy(temp);
    },

    dispose(): void {
      for (const mesh of meshes) scene.remove(mesh);
      meshes.length = 0;
      for (const g of geometries) g.dispose();
      geometries.clear();
      for (const m of materials) m.dispose();
      materials.clear();
    },
  };
}
