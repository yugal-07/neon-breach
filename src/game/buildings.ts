import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BUILDINGS, type BuildingStyle, type CityBuilding } from './city';
import { createFacadeTextures } from './textures';
import { clamp, makeRng } from './utils';

export interface BuildingsHandle {
  dispose(): void;
}

type RGB = readonly [number, number, number];
type Side = 'pz' | 'nz' | 'px' | 'nx';

const STYLES: BuildingStyle[] = ['tower', 'office', 'apartment', 'industrial', 'shop', 'deco', 'civic', 'loft'];

// Muted coloured-pencil palette in linear RGB (lifted so trims read in the sketch pass).
const INK: RGB = [0.055, 0.06, 0.075];
const GLASS: RGB = [0.14, 0.24, 0.34];
const ROOF: RGB = [0.12, 0.13, 0.155];
const ROOF_WARM: RGB = [0.28, 0.21, 0.16];
const METAL: RGB = [0.32, 0.36, 0.42];
const METAL_DARK: RGB = [0.19, 0.21, 0.25];
const STONE: RGB = [0.52, 0.5, 0.46];
const CREAM: RGB = [0.9, 0.8, 0.62];
const RUST: RGB = [0.78, 0.34, 0.18];
const TEAL: RGB = [0.24, 0.62, 0.66];
const OCHRE: RGB = [0.86, 0.58, 0.22];
const BLUE: RGB = [0.26, 0.42, 0.72];
const OLIVE: RGB = [0.42, 0.48, 0.24];
const ROSE: RGB = [0.78, 0.34, 0.42];
const BRICK_DARK: RGB = [0.46, 0.22, 0.17];
// Abandoned-city decay palette: moss, dark voids, weathered wood, glass shards.
const MOSS: RGB = [0.42, 0.7, 0.26];
const MOSS_DARK: RGB = [0.22, 0.38, 0.16];
const MOSS_LIGHT: RGB = [0.64, 0.82, 0.38];
const VOID: RGB = [0.018, 0.024, 0.036];
const WOOD: RGB = [0.64, 0.44, 0.25];
const WOOD_DARK: RGB = [0.36, 0.24, 0.15];
const SHARD: RGB = [0.65, 0.9, 1.15];

// HDR muted pencil accents for small glowing details (signs, beacons, under-canopy strips).
const GLOW_CREAM: RGB = [1.35, 1.12, 0.66];
const GLOW_OCHRE: RGB = [1.35, 0.88, 0.36];
const GLOW_TEAL: RGB = [0.3, 0.95, 0.9];
const GLOW_ROSE: RGB = [1.2, 0.52, 0.56];
const GLOW_BLUE: RGB = [0.4, 0.68, 1.22];
const GLOWS: RGB[] = [GLOW_CREAM, GLOW_OCHRE, GLOW_TEAL, GLOW_ROSE, GLOW_BLUE];
// Bright sky-blue glazing (HDR, accent mesh) so big panes sketch as blue pencil marks.
const GLOW_GLASS: RGB = [0.36, 0.86, 1.12];
// Physically-scaled wall swatch tiles (textures have no windows; ~2.5 m per tile).
const WALL_TILE = 2.5;

const TRIMS: Record<BuildingStyle, RGB[]> = {
  tower: [STONE, TEAL, BLUE, CREAM],
  office: [STONE, CREAM, BLUE, METAL],
  apartment: [CREAM, RUST, OCHRE, STONE],
  industrial: [RUST, METAL, OLIVE, STONE],
  shop: [OCHRE, TEAL, ROSE, CREAM],
  deco: [CREAM, OCHRE, TEAL, STONE],
  civic: [CREAM, STONE, OCHRE, TEAL],
  loft: [RUST, STONE, OLIVE, OCHRE],
};

const TINTS: Record<BuildingStyle, RGB> = {
  tower: [0.92, 0.97, 1.06],
  office: [0.97, 0.99, 1.04],
  apartment: [1.04, 0.97, 0.88],
  industrial: [1.02, 0.95, 0.87],
  shop: [1.06, 0.93, 0.85],
  deco: [1.0, 0.97, 0.92],
  civic: [1.04, 1.0, 0.93],
  loft: [1.04, 0.9, 0.8],
};

// Wall swatches carry only material linework now, so keep walls dim (paper + ink lines)
// and let the sparse bright window/trim geometry carry the colour-pencil contrast.
const STYLE_MATERIAL: Record<
  BuildingStyle,
  { color: number; roughness: number; metalness: number; emissive: number }
> = {
  tower: { color: 0xb2bac9, roughness: 0.42, metalness: 0.3, emissive: 1.35 },
  office: { color: 0xb6bbc7, roughness: 0.46, metalness: 0.26, emissive: 1.35 },
  apartment: { color: 0xbdb6aa, roughness: 0.72, metalness: 0.08, emissive: 1.25 },
  industrial: { color: 0xbbb4a8, roughness: 0.78, metalness: 0.1, emissive: 1.3 },
  shop: { color: 0xc1b6a8, roughness: 0.66, metalness: 0.1, emissive: 1.3 },
  deco: { color: 0xbdb8ac, roughness: 0.56, metalness: 0.2, emissive: 1.3 },
  civic: { color: 0xbdb8ac, roughness: 0.66, metalness: 0.1, emissive: 1.3 },
  loft: { color: 0xbcae9f, roughness: 0.8, metalness: 0.08, emissive: 1.3 },
};

const PERP: Record<Side, [Side, Side]> = {
  pz: ['px', 'nx'],
  nz: ['px', 'nx'],
  px: ['pz', 'nz'],
  nx: ['pz', 'nz'],
};

const OPP: Record<Side, Side> = {
  pz: 'nz',
  nz: 'pz',
  px: 'nx',
  nx: 'px',
};

interface Frame {
  angle: number;
  ox: number;
  oz: number;
  span: number;
}

interface BuildCtx {
  b: CityBuilding;
  rng: () => number;
  variant: number;
  floors: number;
  baysW: number;
  baysD: number;
  fh: number;
  front: Side;
  trim: RGB;
  trim2: RGB;
  roofC: RGB;
  glow: RGB;
  landmark: boolean;
  wallTint: RGB;
  detail: THREE.BufferGeometry[];
  accent: THREE.BufferGeometry[];
  walls: THREE.BufferGeometry[];
}

/** Front-local frame: local x runs along the wall, y is up, z is outward from the wall plane. */
function frameOf(cx: number, cz: number, w: number, d: number, side: Side): Frame {
  switch (side) {
    case 'pz':
      return { angle: 0, ox: cx, oz: cz + d / 2, span: w };
    case 'nz':
      return { angle: Math.PI, ox: cx, oz: cz - d / 2, span: w };
    case 'px':
      return { angle: Math.PI / 2, ox: cx + w / 2, oz: cz, span: d };
    default:
      return { angle: -Math.PI / 2, ox: cx - w / 2, oz: cz, span: d };
  }
}

function paint(g: THREE.BufferGeometry, c: RGB): THREE.BufferGeometry {
  const count = g.attributes.position!.count;
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    arr[i * 3] = c[0];
    arr[i * 3 + 1] = c[1];
    arr[i * 3 + 2] = c[2];
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function addBox(
  ctx: BuildCtx,
  w: number,
  h: number,
  d: number,
  lx: number,
  y: number,
  lz: number,
  color: RGB,
  ry = 0,
  bucket: THREE.BufferGeometry[] = ctx.detail,
): void {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(ctx.b.x + lx, y, ctx.b.z + lz);
  bucket.push(paint(g, color));
}

function addBoxC(
  ctx: BuildCtx,
  cx: number,
  cz: number,
  w: number,
  h: number,
  d: number,
  lx: number,
  y: number,
  lz: number,
  color: RGB,
  ry = 0,
): void {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(cx + lx, y, cz + lz);
  ctx.detail.push(paint(g, color));
}

function addFGeo(
  ctx: BuildCtx,
  frame: Frame,
  g: THREE.BufferGeometry,
  lx: number,
  y: number,
  lz: number,
  color: RGB,
  bucket: THREE.BufferGeometry[] = ctx.detail,
): void {
  g.translate(lx, y, lz);
  g.rotateY(frame.angle);
  g.translate(frame.ox, 0, frame.oz);
  bucket.push(paint(g, color));
}

function addFBox(
  ctx: BuildCtx,
  frame: Frame,
  w: number,
  h: number,
  d: number,
  lx: number,
  y: number,
  lz: number,
  color: RGB,
  tiltX = 0,
  bucket: THREE.BufferGeometry[] = ctx.detail,
): void {
  const g = new THREE.BoxGeometry(w, h, d);
  if (tiltX) g.rotateX(tiltX);
  addFGeo(ctx, frame, g, lx, y, lz, color, bucket);
}

function addFGlowBox(
  ctx: BuildCtx,
  frame: Frame,
  w: number,
  h: number,
  d: number,
  lx: number,
  y: number,
  lz: number,
  color: RGB,
): void {
  addFBox(ctx, frame, w, h, d, lx, y, lz, color, 0, ctx.accent);
}

function addCylC(
  ctx: BuildCtx,
  cx: number,
  cz: number,
  rTop: number,
  rBot: number,
  h: number,
  lx: number,
  y: number,
  lz: number,
  color: RGB,
  seg = 10,
): void {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, seg);
  g.translate(cx + lx, y, cz + lz);
  ctx.detail.push(paint(g, color));
}

function addBall(
  ctx: BuildCtx,
  r: number,
  lx: number,
  y: number,
  lz: number,
  color: RGB,
  bucket: THREE.BufferGeometry[] = ctx.detail,
): void {
  const g = new THREE.SphereGeometry(r, 10, 7);
  g.translate(ctx.b.x + lx, y, ctx.b.z + lz);
  bucket.push(paint(g, color));
}

function addGlowSphere(ctx: BuildCtx, r: number, lx: number, y: number, lz: number, color: RGB): void {
  addBall(ctx, r, lx, y, lz, color, ctx.accent);
}

function addDomeC(ctx: BuildCtx, cx: number, cz: number, r: number, y: number, color: RGB, squashY = 0.82): void {
  const g = new THREE.SphereGeometry(r, 14, 7, 0, Math.PI * 2, 0, Math.PI / 2);
  g.scale(1, squashY, 1);
  g.translate(cx, y, cz);
  ctx.detail.push(paint(g, color));
}

/** Triangular prism (cross-section A=(ax,0), B=(bx,0), C=(tx,rise), extruded along z). */
function triPrismGeo(ax: number, bx: number, tx: number, rise: number, depth: number): THREE.BufferGeometry {
  const hz = depth / 2;
  const A0 = [ax, 0, -hz];
  const B0 = [bx, 0, -hz];
  const C0 = [tx, rise, -hz];
  const A1 = [ax, 0, hz];
  const B1 = [bx, 0, hz];
  const C1 = [tx, rise, hz];
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const tri = (p0: number[], p1: number[], p2: number[]) => {
    const ux = p1[0]! - p0[0]!;
    const uy = p1[1]! - p0[1]!;
    const uz = p1[2]! - p0[2]!;
    const vx = p2[0]! - p0[0]!;
    const vy = p2[1]! - p0[1]!;
    const vz = p2[2]! - p0[2]!;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    const base = pos.length / 3;
    pos.push(p0[0]!, p0[1]!, p0[2]!, p1[0]!, p1[1]!, p1[2]!, p2[0]!, p2[1]!, p2[2]!);
    for (let k = 0; k < 3; k++) {
      nor.push(nx, ny, nz);
      uv.push(k === 0 ? 0 : k === 1 ? 1 : 0.5, k === 0 ? 0 : 1);
    }
    idx.push(base, base + 1, base + 2);
  };
  const quad = (p0: number[], p1: number[], p2: number[], p3: number[]) => {
    tri(p0, p1, p2);
    tri(p0, p2, p3);
  };
  tri(A1, B1, C1); // front cap (+z)
  tri(A0, C0, B0); // back cap (-z)
  quad(A0, B0, B1, A1); // bottom (-y)
  quad(B0, C0, C1, B1); // right slope
  quad(C0, A0, A1, C1); // left slope
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
  g.setIndex(idx);
  return g;
}

/**
 * Facade walls only (no roof/floor caps). Walls sample the seamless per-style
 * wall-material swatch at a fixed ~2.5 m physical scale (u = faceWidth / 2.5,
 * v = faceHeight / 2.5) with per-building tint. Dresses the tier with 3D string
 * courses, corner quoins and downpipes; windows are added sparsely per style.
 */
function addTier(
  ctx: BuildCtx,
  o: {
    w: number;
    d: number;
    y0: number;
    h: number;
    floors: number;
    lx?: number;
    lz?: number;
    bands?: boolean;
    quoins?: boolean;
    pipes?: boolean;
  },
): void {
  const lx = o.lx ?? 0;
  const lz = o.lz ?? 0;
  const cx = ctx.b.x + lx;
  const cz = ctx.b.z + lz;
  const hx = o.w / 2;
  const hz = o.d / 2;
  const y0 = o.y0;
  const y1 = o.y0 + o.h;
  const fl = Math.max(1, o.floors);
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const t = ctx.wallTint;
  const vMax = o.h / WALL_TILE;
  const quad = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    tx: number,
    ty: number,
    tz: number,
    dx: number,
    dy: number,
    dz: number,
    nx: number,
    ny: number,
    nz: number,
    uMax: number,
  ) => {
    const base = pos.length / 3;
    pos.push(ax, ay, az, bx, by, bz, tx, ty, tz, dx, dy, dz);
    for (let k = 0; k < 4; k++) {
      nor.push(nx, ny, nz);
      col.push(t[0], t[1], t[2]);
    }
    uv.push(0, 0, uMax, 0, uMax, vMax, 0, vMax);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  // ±X faces span depth (d) horizontally; ±Z faces span width (w).
  const uD = o.d / WALL_TILE;
  const uW = o.w / WALL_TILE;
  quad(cx + hx, y0, cz + hz, cx + hx, y0, cz - hz, cx + hx, y1, cz - hz, cx + hx, y1, cz + hz, 1, 0, 0, uD);
  quad(cx - hx, y0, cz - hz, cx - hx, y0, cz + hz, cx - hx, y1, cz + hz, cx - hx, y1, cz - hz, -1, 0, 0, uD);
  quad(cx - hx, y0, cz + hz, cx + hx, y0, cz + hz, cx + hx, y1, cz + hz, cx - hx, y1, cz + hz, 0, 0, 1, uW);
  quad(cx + hx, y0, cz - hz, cx - hx, y0, cz - hz, cx - hx, y1, cz - hz, cx + hx, y1, cz - hz, 0, 0, -1, uW);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3));
  g.setIndex(idx);
  ctx.walls.push(g);

  const fh = ctx.fh;

  // String courses every 1-2 floors, thin strips wrapping all four sides.
  if (o.bands !== false && fl > 1) {
    const step = fl <= 4 ? 1 : 2;
    for (let f = step; f < fl; f += step) {
      addBoxC(ctx, cx, cz, o.w + 0.12, 0.08, o.d + 0.12, 0, y0 + f * fh, 0, ctx.trim2);
    }
  }

  // Corner pilasters / quoins.
  const qh = o.h - 0.3;
  if (o.quoins !== false && qh > 0.6) {
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        addBoxC(ctx, cx, cz, 0.18, qh, 0.18, sx * (hx - 0.03), y0 + 0.15 + qh / 2, sz * (hz - 0.03), ctx.trim);
      }
    }
  }

  // Downpipes + brackets on the back and one perpendicular side.
  const ph = o.h - 0.55;
  if (o.pipes !== false && ph > 1.2) {
    const nb = Math.max(1, Math.round(ph / (fh * 2)));
    const backSide = OPP[ctx.front];
    const bf = frameOf(cx, cz, o.w, o.d, backSide);
    const blx = (ctx.variant & 1 ? 1 : -1) * (bf.span / 2 - 0.32);
    addFBox(ctx, bf, 0.1, ph, 0.1, blx, y0 + 0.275 + ph / 2, 0.055, METAL_DARK);
    for (let k = 1; k <= nb; k++) {
      addFBox(ctx, bf, 0.19, 0.07, 0.16, blx, y0 + 0.275 + (ph * k) / (nb + 1), 0.06, ctx.trim2);
    }
    const sidePipe = PERP[ctx.front][ctx.variant & 1]!;
    const pf = frameOf(cx, cz, o.w, o.d, sidePipe);
    const plx = (ctx.variant & 1 ? -1 : 1) * (pf.span / 2 - 0.45);
    addFBox(ctx, pf, 0.09, ph, 0.09, plx, y0 + 0.275 + ph / 2, 0.05, METAL_DARK);
    for (let k = 1; k <= nb; k++) {
      addFBox(ctx, pf, 0.17, 0.06, 0.15, plx, y0 + 0.275 + (ph * k) / (nb + 1), 0.055, ctx.trim2);
    }
  }
}

function addRoofSlab(ctx: BuildCtx, cx: number, cz: number, w: number, d: number, y: number, color: RGB): void {
  addBoxC(ctx, cx, cz, w, 0.14, d, 0, y - 0.05, 0, color);
}

function addPlinth(ctx: BuildCtx, h: number, out: number, color: RGB): void {
  addBox(ctx, ctx.b.w + out * 2, h, ctx.b.d + out * 2, 0, h / 2, 0, color);
}

function addDoor(ctx: BuildCtx, frame: Frame, lx: number, w: number, h: number, color: RGB = GLASS, out = 0.1): void {
  const decay = hash01(ctx.variant * 0.61 + lx * 2.71, h * 1.3 + ctx.b.x * 0.19, ctx.b.z * 0.29 + 2.4);
  // Ink reveal + coloured jamb/lintel trim always frame the entrance.
  addFBox(ctx, frame, w + 0.28, h + 0.2, 0.09, lx, h / 2 + 0.04, out - 0.04, INK);
  addFBox(ctx, frame, w + 0.36, 0.12, 0.16, lx, h + 0.1, out + 0.01, ctx.trim);
  addFBox(ctx, frame, 0.11, h, 0.14, lx - w / 2 - 0.09, h / 2 + 0.01, out - 0.01, ctx.trim2);
  addFBox(ctx, frame, 0.11, h, 0.14, lx + w / 2 + 0.09, h / 2 + 0.01, out - 0.01, ctx.trim2);

  if (decay < 0.42) {
    // intact glazed upper leaf + painted kick panel + handle
    addFBox(ctx, frame, w, h, 0.08, lx, h / 2 + 0.02, out, INK);
    addFBox(ctx, frame, w - 0.18, h * 0.56, 0.06, lx, h * 0.65, out + 0.055, GLOW_GLASS, 0, ctx.accent);
    addFBox(ctx, frame, w - 0.18, h * 0.3, 0.07, lx, h * 0.19, out + 0.05, color === GLASS ? ctx.trim2 : color);
    addFBox(ctx, frame, w - 0.16, 0.07, 0.05, lx, h * 0.34, out + 0.09, INK);
    addFBox(ctx, frame, 0.055, h * 0.56, 0.05, lx, h * 0.65, out + 0.09, INK);
    addFBox(ctx, frame, 0.06, 0.22, 0.08, lx + w * 0.28, h * 0.46, out + 0.09, METAL);
    return;
  }

  // Dark broken doorway cavity.
  addFBox(ctx, frame, w, h, 0.06, lx, h / 2 + 0.02, out - 0.015, VOID);
  if (decay < 0.66) {
    // Battered leaf hanging ajar on one hinge, with a few transom shards left in the frame.
    const side = decay < 0.54 ? 1 : -1;
    const ang = (0.45 + hash01(lx, h, ctx.variant) * 0.55) * side;
    const g = new THREE.BoxGeometry(w * 0.9, h * 0.94, 0.055);
    g.translate(-w * 0.45, 0, 0);
    g.rotateY(ang);
    addFGeo(ctx, frame, g, lx + side * w * 0.48, h * 0.49, out + 0.02, WOOD_DARK);
    addGlassShards(ctx, frame, lx, h * 0.74, w * 0.7, h * 0.26, lx * 3.1 + 7.3 + ctx.variant, 2);
  } else if (decay < 0.86) {
    // Boarded-up doorway with crooked planks.
    addBoardPlanks(ctx, frame, lx, h * 0.52, w * 1.04, h * 0.86, lx * 5.7 + ctx.variant * 3.1, 3);
  } else {
    // Blown-out doorway: the broken leaf lies across the threshold.
    const g = new THREE.BoxGeometry(w * 0.88, 0.06, h * 0.72);
    g.rotateZ(0.13 * (hash01(lx, h, 9) < 0.5 ? -1 : 1));
    addFGeo(ctx, frame, g, lx + (hash01(lx, 3.1) - 0.5) * 0.35, 0.05, out + 0.55, WOOD_DARK);
    addGlassShards(ctx, frame, lx, h * 0.7, w * 0.8, h * 0.3, lx * 4.1 + 2.9 + ctx.variant, 2);
  }
}

/** Bay centre x along a face frame. */
function bayLx(frame: Frame, bays: number, bay: number): number {
  return -frame.span / 2 + ((bay + 0.5) * frame.span) / bays;
}

/** Deterministic shuffled sample without replacement. */
function pickSome<T>(rng: () => number, items: readonly T[], count: number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = a[i]!;
    a[i] = a[j]!;
    a[j] = tmp;
  }
  return a.slice(0, Math.max(0, Math.min(count, a.length)));
}

/** Deterministic pseudo-random 0..1 from window coordinates (does not perturb the layout rng). */
function hash01(a: number, b: number, c = 0): number {
  const s = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
  return s - Math.floor(s);
}

function windowDecay(ctx: BuildCtx, lx: number, cy: number): number {
  return hash01(ctx.variant * 0.73 + lx * 1.91, cy * 2.13 + ctx.b.x * 0.17, ctx.b.z * 0.23 + 4.2 + ctx.b.w);
}

/** Flat polygon in the wall's local XY plane, forced counter-clockwise so its front face is visible. */
function polyGeo(points: Array<[number, number]>): THREE.BufferGeometry {
  const pts = points.slice();
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    area += a[0] * b[1] - b[0] * a[1];
  }
  if (area < 0) pts.reverse();
  const shape = new THREE.Shape();
  shape.moveTo(pts[0]![0], pts[0]![1]);
  for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i]![0], pts[i]![1]);
  shape.closePath();
  return new THREE.ShapeGeometry(shape);
}

/** Jagged remnants of broken glass along a pane's edges (bright accent shards). */
function addGlassShards(ctx: BuildCtx, frame: Frame, lx: number, cy: number, w: number, h: number, seed: number, max = 3): void {
  const n = Math.min(max, 2 + Math.floor(hash01(seed, 3.1, 7.7) * Math.max(1, max - 1)));
  for (let i = 0; i < n; i++) {
    const sw = w * (0.16 + hash01(seed + i * 4.3, 1.7, 2.9) * 0.26);
    const sh = h * (0.28 + hash01(seed + i * 7.1, 5.3, 8.1) * 0.48);
    const side = hash01(seed + i * 2.9, 9.1, 3.3) < 0.5 ? -1 : 1;
    const top = hash01(seed + i * 6.7, 4.7, 1.3) < 0.58;
    const g = polyGeo([
      [-sw / 2, 0],
      [sw / 2, 0],
      [(hash01(seed + i * 5.5, 2.2, 6.6) - 0.5) * sw * 0.9, top ? -sh : sh],
    ]);
    const px = lx + side * (w / 2 - sw / 2 - 0.02 * w);
    const py = cy + (top ? h / 2 - 0.02 * h : -h / 2 + 0.02 * h);
    addFGeo(ctx, frame, g, px, py, 0.148, SHARD, ctx.accent);
  }
}

/** A large surviving piece of shattered glass with a jagged broken edge. */
function addBrokenGlassPane(ctx: BuildCtx, frame: Frame, lx: number, cy: number, w: number, h: number, seed: number, cover: number): void {
  const vertical = hash01(seed, 8.1, 3.7) < 0.5;
  const fromStart = hash01(seed, 2.3, 9.4) < 0.5;
  const pts: Array<[number, number]> = [];
  const n = 4;
  if (vertical) {
    const xEdge = fromStart ? -w / 2 : w / 2;
    const xInner = fromStart ? xEdge + w * cover : xEdge - w * cover;
    pts.push([xEdge, -h / 2]);
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const jag = (hash01(seed + i * 3.3, 1.9, 4.4) - 0.5) * w * 0.16;
      pts.push([xInner + jag, -h / 2 + t * h]);
    }
    pts.push([xEdge, h / 2]);
  } else {
    const yEdge = fromStart ? -h / 2 : h / 2;
    const yInner = fromStart ? yEdge + h * cover : yEdge - h * cover;
    pts.push([-w / 2, yEdge]);
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const jag = (hash01(seed + i * 4.1, 3.7, 6.2) - 0.5) * h * 0.16;
      pts.push([-w / 2 + t * w, yInner + jag]);
    }
    pts.push([w / 2, yEdge]);
  }
  const g = polyGeo(pts);
  addFGeo(ctx, frame, g, lx, cy, 0.144, SHARD, ctx.accent);
}

/** Crooked boarded-up planks nailed across a window or doorway. */
function addBoardPlanks(ctx: BuildCtx, frame: Frame, lx: number, cy: number, w: number, h: number, seed: number, rows = 2): void {
  const sections = w > 2.4 ? Math.max(1, Math.round(w / 2.2)) : 1;
  for (let sec = 0; sec < sections; sec++) {
    const sx = sections === 1 ? lx : lx - w / 2 + ((sec + 0.5) * w) / sections;
    const sw = sections === 1 ? Math.min(w, 1.9) : Math.min((w / sections) * 1.05, 1.9);
    for (let i = 0; i < rows; i++) {
      const r = hash01(seed + sec * 11.3 + i * 3.1, 6.3, 1.9);
      const r2 = hash01(seed + sec * 7.7 + i * 5.7, 2.1, 7.3);
      if (r2 < 0.16) continue;
      const g = new THREE.BoxGeometry(sw * (0.94 + r * 0.18), 0.075 + r2 * 0.035, 0.04);
      g.rotateZ((r - 0.5) * 0.4);
      const by = cy + (rows === 1 ? 0 : (i - (rows - 1) / 2) * h * 0.46) + (r2 - 0.5) * 0.04;
      addFGeo(ctx, frame, g, sx + (r2 - 0.5) * sw * 0.06, by, 0.178, i % 2 === 0 ? WOOD : WOOD_DARK);
    }
  }
}

/** Replaces bright glazing: intact glass, or a dark hollow with shattered panes / boards. */
function addAbandonedGlazing(ctx: BuildCtx, frame: Frame, lx: number, cy: number, w: number, h: number, glassColor: RGB, decay: number, seed: number): void {
  if (decay < 0.4) {
    addFBox(ctx, frame, w, h, 0.06, lx, cy, 0.1, glassColor, 0, ctx.accent);
    return;
  }
  addFBox(ctx, frame, w, h, 0.045, lx, cy, 0.082, VOID);
  if (decay < 0.84) {
    const cover = decay < 0.58 ? 0.46 + hash01(seed, 7.1, 2.2) * 0.2 : 0.2 + hash01(seed, 5.3, 8.4) * 0.14;
    addBrokenGlassPane(ctx, frame, lx, cy, w, h, seed + 3.7, cover);
    addGlassShards(ctx, frame, lx, cy, w, h, seed + 13.1, decay < 0.58 ? 3 : 2);
  }
  if (decay >= 0.58 && decay < 0.86) addBoardPlanks(ctx, frame, lx, cy, w, h, seed + 17.3, 2);
}

/**
 * Multi-pane window: coloured casing, dark ink frame, bright HDR glazed panel
 * (accent mesh), ink mullions, stone sill + trim lintel. Protrudes < 0.2 m.
 */
function addPaneWindow(
  ctx: BuildCtx,
  frame: Frame,
  lx: number,
  cy: number,
  w: number,
  h: number,
  cols: number,
  rows: number,
  casing: RGB,
  glassColor: RGB = GLOW_GLASS,
): void {
  addFBox(ctx, frame, w + 0.34, h + 0.34, 0.08, lx, cy, -0.005, casing);
  addFBox(ctx, frame, w + 0.2, h + 0.2, 0.11, lx, cy, 0.045, INK);
  const decay = windowDecay(ctx, lx, cy);
  addAbandonedGlazing(ctx, frame, lx, cy, w, h, glassColor, decay, lx * 3.3 + cy * 5.1 + ctx.variant * 1.7);
  for (let c = 1; c < cols; c++) {
    addFBox(ctx, frame, 0.055, h, 0.05, lx - w / 2 + (c / cols) * w, cy, 0.135, INK);
  }
  for (let r = 1; r < rows; r++) {
    addFBox(ctx, frame, w, 0.055, 0.05, lx, cy - h / 2 + (r / rows) * h, 0.135, INK);
  }
  addFBox(ctx, frame, w + 0.42, 0.1, 0.15, lx, cy - h / 2 - 0.16, 0.06, STONE);
  addFBox(ctx, frame, w + 0.38, 0.11, 0.13, lx, cy + h / 2 + 0.17, 0.05, ctx.trim);
}

/** Horizontal ribbon window band: casing, ink frame, bright glass, ink mullions, sill + lintel. */
function addRibbonWindow(
  ctx: BuildCtx,
  frame: Frame,
  lx: number,
  cy: number,
  w: number,
  h: number,
  casing: RGB,
  glassColor: RGB = GLOW_GLASS,
): void {
  const panes = Math.max(2, Math.round(w / 0.72));
  addFBox(ctx, frame, w + 0.36, h + 0.28, 0.08, lx, cy, -0.005, casing);
  addFBox(ctx, frame, w + 0.2, h + 0.16, 0.11, lx, cy, 0.045, INK);
  const decay = windowDecay(ctx, lx, cy);
  addAbandonedGlazing(ctx, frame, lx, cy, w, h, glassColor, decay, lx * 2.9 + cy * 4.3 + ctx.variant * 2.3);
  for (let c = 1; c < panes; c++) {
    addFBox(ctx, frame, 0.06, h, 0.05, lx - w / 2 + (c / panes) * w, cy, 0.135, INK);
  }
  addFBox(ctx, frame, w + 0.46, 0.1, 0.16, lx, cy - h / 2 - 0.16, 0.06, STONE);
  addFBox(ctx, frame, w + 0.44, 0.12, 0.15, lx, cy + h / 2 + 0.16, 0.05, ctx.trim);
}

/** Tall vertical glazed strip column with ink frame, floor-line mullions, sill + cap. */
function addWindowStrip(
  ctx: BuildCtx,
  frame: Frame,
  lx: number,
  w: number,
  y0: number,
  y1: number,
  fh: number,
  casing: RGB,
  glassColor: RGB = GLOW_GLASS,
): void {
  const h = y1 - y0;
  if (h < 0.7) return;
  const cy = (y0 + y1) / 2;
  addFBox(ctx, frame, w + 0.36, h + 0.16, 0.08, lx, cy, 0.0, casing);
  addFBox(ctx, frame, w + 0.2, h + 0.1, 0.11, lx, cy, 0.045, INK);
  const decay = windowDecay(ctx, lx, cy);
  addAbandonedGlazing(ctx, frame, lx, cy, w, h, glassColor, decay, lx * 3.7 + cy * 1.9 + ctx.variant * 2.9);
  const first = Math.ceil((y0 + 0.35) / fh);
  const last = Math.floor((y1 - 0.35) / fh);
  for (let k = first; k <= last; k++) {
    addFBox(ctx, frame, w + 0.04, 0.07, 0.05, lx, k * fh, 0.135, INK);
  }
  if (h > 2.2) addFBox(ctx, frame, 0.05, h, 0.05, lx, cy, 0.135, INK);
  addFBox(ctx, frame, w + 0.46, 0.1, 0.16, lx, y0 - 0.11, 0.06, STONE);
  addFBox(ctx, frame, w + 0.42, 0.12, 0.15, lx, y1 + 0.13, 0.05, ctx.trim);
}

/** Tall arched window: casing + ink surround, bright rect + arch glazing, ink mullions, sill, keystone. */
function addArchedWindow(
  ctx: BuildCtx,
  frame: Frame,
  lx: number,
  bottom: number,
  w: number,
  h: number,
  casing: RGB,
  glassColor: RGB = GLOW_GLASS,
): void {
  const r = w / 2;
  const rectH = Math.max(0.6, h - r);
  const springY = bottom + rectH;
  const midRectY = bottom + rectH / 2;
  // rect part: casing, ink frame, bright glazing
  addFBox(ctx, frame, w + 0.4, rectH + 0.08, 0.08, lx, midRectY, 0.0, casing);
  addFBox(ctx, frame, w + 0.2, rectH + 0.04, 0.11, lx, midRectY + 0.02, 0.045, INK);
  const decay = windowDecay(ctx, lx, midRectY);
  const seed = lx * 3.1 + midRectY * 4.7 + ctx.variant * 2.1;
  addAbandonedGlazing(ctx, frame, lx, midRectY, w, rectH, glassColor, decay, seed);
  // arch part: layered half-discs (casing behind, ink frame, glass or dark hollow in front)
  addArchHood(ctx, frame, lx, springY, r + 0.2, casing, 0.07, 0.0);
  addArchHood(ctx, frame, lx, springY, r + 0.1, INK, 0.11, 0.055);
  const arch = new THREE.CylinderGeometry(r, r, 0.06, 12, 1, false, -Math.PI / 2, Math.PI);
  arch.rotateX(-Math.PI / 2);
  if (decay < 0.4) {
    addFGeo(ctx, frame, arch, lx, springY, 0.1, glassColor, ctx.accent);
  } else {
    addFGeo(ctx, frame, arch, lx, springY, 0.1, VOID);
    if (decay < 0.8) addGlassShards(ctx, frame, lx, springY + r * 0.55, w * 0.8, r * 0.9, seed + 9.3, 2);
  }
  if (decay >= 0.58 && decay < 0.86) addBoardPlanks(ctx, frame, lx, midRectY + rectH * 0.2, w * 1.05, rectH * 0.75 + r * 0.5, seed + 27.1, 2);
  // ink mullions over rect + fanlight bars over arch
  const cols = w > 1.0 ? 3 : 2;
  for (let c = 1; c < cols; c++) {
    addFBox(ctx, frame, 0.055, rectH, 0.05, lx - w / 2 + (c / cols) * w, midRectY, 0.135, INK);
  }
  addFBox(ctx, frame, w, 0.07, 0.05, lx, springY, 0.135, INK);
  addFBox(ctx, frame, 0.055, r, 0.05, lx, springY + r / 2, 0.135, INK);
  for (const sx of [-1, 1]) {
    const bar = new THREE.BoxGeometry(0.05, r * 0.92, 0.05);
    bar.rotateZ(sx * 0.62);
    addFGeo(ctx, frame, bar, lx + sx * r * 0.34, springY + r * 0.32, 0.135, INK);
  }
  // stone sill + keystone
  addFBox(ctx, frame, w + 0.46, 0.12, 0.16, lx, bottom - 0.1, 0.06, STONE);
  addFBox(ctx, frame, 0.22, 0.28, 0.14, lx, springY + r + 0.1, 0.06, ctx.trim);
}

/** Small protruding louvered vent. */
function addLouver(ctx: BuildCtx, frame: Frame, lx: number, y: number, w = 0.72, h = 0.44): void {
  addFBox(ctx, frame, w, h, 0.08, lx, y, 0.05, METAL_DARK);
  for (let k = 0; k < 3; k++) {
    addFBox(ctx, frame, w * 0.86, 0.045, 0.05, lx, y - h * 0.28 + (k * h * 0.52) / 2, 0.1, METAL);
  }
  addFBox(ctx, frame, w + 0.14, 0.08, 0.13, lx, y + h / 2 + 0.05, 0.055, ctx.trim2);
}

/** Row of thin vertical fins/pilasters on one face. */
function addFaceFins(
  ctx: BuildCtx,
  frame: Frame,
  y0: number,
  y1: number,
  count: number,
  color: RGB,
  w = 0.12,
  depth = 0.12,
): void {
  const h = y1 - y0;
  if (h < 0.4 || count < 1) return;
  for (let k = 0; k < count; k++) {
    const lx = count === 1 ? 0 : -frame.span * 0.36 + (k / (count - 1)) * frame.span * 0.72;
    addFBox(ctx, frame, w, h, depth, lx, (y0 + y1) / 2, depth / 2 - 0.01, color);
  }
}

/** Square pilaster with base + capital blocks. */
function addPilaster(ctx: BuildCtx, frame: Frame, lx: number, y0: number, y1: number, w: number, color: RGB, depth = 0.14): void {
  const h = y1 - y0;
  if (h < 0.6) return;
  addFBox(ctx, frame, w, h, depth, lx, (y0 + y1) / 2, depth / 2 - 0.01, color);
  addFBox(ctx, frame, w + 0.1, 0.14, depth + 0.07, lx, y0 + 0.07, depth / 2 + 0.01, ctx.trim2);
  addFBox(ctx, frame, w + 0.12, 0.15, depth + 0.08, lx, y1 - 0.075, depth / 2 + 0.01, ctx.trim2);
}

/** Half-round arch hood (window/arch surround) standing on a face. */
function addArchHood(
  ctx: BuildCtx,
  frame: Frame,
  lx: number,
  y: number,
  r: number,
  color: RGB,
  depth = 0.14,
  lz = 0.04,
): void {
  const g = new THREE.CylinderGeometry(r, r, depth, 10, 1, false, -Math.PI / 2, Math.PI);
  g.rotateX(-Math.PI / 2);
  addFGeo(ctx, frame, g, lx, y, lz, color);
}

// ------------------------------------------------------------------ style builders

function buildTower(ctx: BuildCtx): void {
  const { b, rng, variant, fh, floors, baysW, baysD, trim, trim2 } = ctx;
  const hx = b.w / 2;
  const hz = b.d / 2;
  const m = Math.min(hx, hz);

  // Setback shaft tiers with proportional floors/bays.
  const splits: number[] = [];
  if (floors >= 8) {
    const a = Math.round(floors * 0.5);
    const c = Math.max(1, Math.round(floors * 0.2));
    const mid = floors - a - c;
    if (mid >= 1) splits.push(a, mid, c);
    else splits.push(a, floors - a);
  } else if (floors >= 5) {
    const a = Math.round(floors * 0.62);
    splits.push(a, floors - a);
  } else {
    splits.push(floors);
  }

  addPlinth(ctx, 0.5, 0.08, STONE);
  const insetStep = clamp(m * (0.1 + rng() * 0.04), 0.26, 0.66);
  let w = b.w;
  let d = b.d;
  let y = 0;
  const tiers: Array<{ w: number; d: number; y0: number; y1: number; floors: number }> = [];
  for (let i = 0; i < splits.length; i++) {
    const f = splits[i]!;
    const hT = f * fh;
    tiers.push({ w, d, y0: y, y1: y + hT, floors: f });
    addTier(ctx, { w, d, y0: y, h: hT, floors: f });
    // Vertical mullion/fin strips on all four faces of each tier.
    for (const side of ['pz', 'nz', 'px', 'nx'] as const) {
      const fr = frameOf(b.x, b.z, w, d, side);
      addFaceFins(ctx, fr, y + 0.25, y + hT - 0.2, 2, i % 2 === 0 ? trim2 : trim, 0.11, 0.13);
    }
    y += hT;
    if (i < splits.length - 1) {
      addBox(ctx, w + 0.14, 0.14, d + 0.14, 0, y, 0, ctx.roofC);
      w -= insetStep * 2;
      d -= insetStep * 2;
    }
  }

  // Sparse glazing: one narrow vertical window column on the front (clamped into
  // each setback tier) + one on a side + a short slot on the upper shaft; the
  // rest of the tower is blank wall, fins, string courses and crown details.
  const frontBays = ctx.front === 'pz' || ctx.front === 'nz' ? baysW : baysD;
  const colBay = variant % Math.max(1, frontBays);
  const colLx0 = bayLx(frameOf(b.x, b.z, b.w, b.d, ctx.front), frontBays, colBay);
  for (let i = 0; i < tiers.length; i++) {
    const t = tiers[i]!;
    const tf = frameOf(b.x, b.z, t.w, t.d, ctx.front);
    const hw = (ctx.front === 'pz' || ctx.front === 'nz' ? t.w : t.d) / 2 - 0.62;
    const y0 = i === 0 ? 3.1 : t.y0 + 0.32;
    const y1 = t.y1 - 0.35;
    if (y1 - y0 > 0.9) addWindowStrip(ctx, tf, clamp(colLx0, -hw, hw), 0.66, y0, y1, fh, i % 2 === 0 ? trim2 : trim);
  }
  {
    const t = tiers[0]!;
    const sf = frameOf(b.x, b.z, t.w, t.d, PERP[ctx.front][variant & 1]!);
    addWindowStrip(ctx, sf, ((variant % 3) - 1) * 0.14 * sf.span, 0.62, 0.85, t.y1 - 0.35, fh, trim2);
  }
  if (ctx.landmark) {
    const t = tiers[tiers.length - 1]!;
    const sf = frameOf(b.x, b.z, t.w, t.d, PERP[ctx.front][(variant + 1) & 1]!);
    const y0 = t.y0 + 0.38;
    const y1 = t.y1 - 0.35;
    if (y1 - y0 > 0.9) addWindowStrip(ctx, sf, ((variant % 2) - 0.5) * 0.2 * sf.span, 0.5, y0, y1, fh, trim);
  }
  const topTierH = splits[splits.length - 1]! * fh;
  const topTierY = b.h - topTierH;
  // Corner light strips on the top tier (all four sides).
  const clH = Math.min(1.8, topTierH * 0.55);
  if (clH > 0.4) {
    for (const side of ['pz', 'nz', 'px', 'nx'] as const) {
      const fr = frameOf(b.x, b.z, w, d, side);
      for (const k of [-1, 1]) {
        addFGlowBox(ctx, fr, 0.09, clH, 0.07, k * (fr.span / 2 - 0.3), topTierY + clH / 2 + 0.2, 0.05, ctx.glow);
      }
    }
  }
  const baseTierH = splits[0]! * fh;

  // Corner pilasters on the main shaft.
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addBox(ctx, 0.24, baseTierH - 0.4, 0.24, sx * (hx - 0.05), (baseTierH + 0.4) / 2, sz * (hz - 0.05), trim);
    }
  }

  // Crown parapet + corner finials.
  addRoofSlab(ctx, b.x, b.z, w, d, b.h, ctx.roofC);
  addBox(ctx, w + 0.28, 0.22, d + 0.28, 0, b.h + 0.11, 0, trim);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addBox(ctx, 0.2, 0.62, 0.2, sx * (w / 2 - 0.12), b.h + 0.53, sz * (d / 2 - 0.12), trim2);
    }
  }

  // Spire / antenna by variant.
  const roofY = b.h + 0.22;
  const ped = Math.min(w, d) * 0.34;
  addBox(ctx, ped, 0.5, ped, 0, roofY + 0.25, 0, trim2);
  const baseY = roofY + 0.5;
  const kind = variant % 3;
  if (kind === 0) {
    const sh = clamp(2.4 + b.h * 0.1, 2.6, 6.2);
    addCylC(ctx, b.x, b.z, 0.05, 0.2, sh, 0, baseY + sh / 2, 0, METAL, 4);
    addGlowSphere(ctx, 0.15, 0, baseY + sh + 0.1, 0, ctx.glow);
  } else if (kind === 1) {
    const mh = clamp(2.0 + b.h * 0.08, 2.0, 4.6);
    addBox(ctx, 0.24, mh, 0.24, 0, baseY + mh / 2, 0, METAL);
    addBox(ctx, 1.0, 0.08, 0.08, 0, baseY + mh * 0.72, 0, METAL);
    addBox(ctx, 0.62, 0.07, 0.07, 0, baseY + mh * 0.55, 0, METAL);
    addGlowSphere(ctx, 0.15, 0, baseY + mh + 0.12, 0, ctx.glow);
  } else {
    const mh1 = clamp(2.2 + b.h * 0.07, 2.2, 4.6);
    const mh2 = mh1 * 0.72;
    const off = ped * 0.3;
    for (const [sx, mh] of [
      [-1, mh1],
      [1, mh2],
    ] as const) {
      addCylC(ctx, b.x, b.z, 0.05, 0.09, mh, sx * off, baseY + mh / 2, 0, METAL, 6);
      addBox(ctx, 0.5, 0.06, 0.06, sx * off, baseY + mh * 0.7, 0, METAL);
    }
    addGlowSphere(ctx, 0.14, -off, baseY + mh1 + 0.08, 0, ctx.glow);
  }

  // Entrance canopy + door + under-canopy light strip.
  const ff = frameOf(b.x, b.z, b.w, b.d, ctx.front);
  const doorH = clamp(fh - 0.5, 1.95, 2.45);
  addDoor(ctx, ff, 0, 1.15, doorH);
  const cw = Math.min(2.5, ff.span * 0.62);
  const cy = Math.max(doorH + 0.42, 2.75);
  addFBox(ctx, ff, cw, 0.16, 0.42, 0, cy, 0.18, trim2);
  for (const sx of [-1, 1]) {
    addFBox(ctx, ff, 0.07, cy - 0.08, 0.07, sx * (cw / 2 - 0.14), (cy - 0.08) / 2, 0.31, METAL);
  }
  addFGlowBox(ctx, ff, cw * 0.78, 0.06, 0.08, 0, cy - 0.115, 0.18, ctx.glow);
}

function buildOffice(ctx: BuildCtx): void {
  const { b, rng, variant, fh, floors, baysW, baysD, trim, trim2, roofC } = ctx;
  const hx = b.w / 2;
  const hz = b.d / 2;
  const ff = frameOf(b.x, b.z, b.w, b.d, ctx.front);
  const span = ff.span;

  addPlinth(ctx, 0.5, 0.08, STONE);

  let tw = b.w;
  let td = b.d;
  let topCX = b.x;
  let topCZ = b.z;
  const mainFloors =
    floors >= 6 ? Math.min(floors - 1, Math.max(2, Math.round(floors * (0.76 + rng() * 0.08)))) : floors;
  const topFloors = floors - mainFloors;
  const mainY1 = mainFloors * fh;
  addTier(ctx, { w: b.w, d: b.d, y0: 0, h: mainY1, floors: mainFloors });
  // Vertical piers on the side/back faces; the front stays clean for the entrance + ribbons.
  const perp = PERP[ctx.front];
  for (const face of [perp[0], perp[1], OPP[ctx.front]] as const) {
    addFaceFins(ctx, frameOf(b.x, b.z, b.w, b.d, face), 0.55, mainY1 - 0.15, 2, trim, 0.16, 0.11);
  }
  if (topFloors > 0) {
    addBox(ctx, b.w + 0.16, 0.16, b.d + 0.16, 0, mainY1, 0, trim);
    const inset = clamp(Math.min(hx, hz) * 0.16, 0.45, 0.95);
    tw = b.w - inset * 2;
    td = b.d - inset * 2;
    const shiftX = (rng() < 0.5 ? -1 : 1) * inset * 0.2;
    const shiftZ = (rng() < 0.5 ? -1 : 1) * inset * 0.2;
    topCX = b.x + shiftX;
    topCZ = b.z + shiftZ;
    addTier(ctx, { w: tw, d: td, lx: shiftX, lz: shiftZ, y0: mainY1, h: b.h - mainY1, floors: topFloors });
    for (const face of [perp[0], perp[1], OPP[ctx.front]] as const) {
      addFaceFins(ctx, frameOf(topCX, topCZ, tw, td, face), mainY1 + 0.3, b.h - 0.3, 2, trim2, 0.13, 0.1);
    }
    // Low parapet along the main terrace edge.
    const py = mainY1 + 0.23;
    addBox(ctx, b.w, 0.3, 0.1, 0, py, b.d / 2 - 0.15, trim2);
    addBox(ctx, b.w, 0.3, 0.1, 0, py, -b.d / 2 + 0.15, trim2);
    addBox(ctx, 0.1, 0.3, b.d - 0.3, b.w / 2 - 0.15, py, 0, trim2);
    addBox(ctx, 0.1, 0.3, b.d - 0.3, -b.w / 2 + 0.15, py, 0, trim2);
  }

  // Sparse glazing: 1–2 horizontal ribbon bands on selected front upper floors
  // (spanning 1–2 bays) + one short band on the set-back top tier. Most of the
  // shaft stays blank wall with string courses, parapets and side piers.
  const ribbonH = clamp(fh * 0.34, 0.92, 1.2);
  const baysOf = (side: Side): number => (side === 'pz' || side === 'nz' ? baysW : baysD);
  const addBand = (frame: Frame, side: Side, floor: number, yBase: number, maxBays: number, glass: RGB) => {
    const nb = baysOf(side);
    const n = Math.min(nb, 1 + Math.floor(rng() * maxBays));
    const start = Math.floor(rng() * (nb - n + 1));
    const bayW = frame.span / nb;
    const lx = -frame.span / 2 + (start + n / 2) * bayW;
    addRibbonWindow(ctx, frame, lx, yBase + floor * fh + fh * 0.56, n * bayW * 0.8, ribbonH, trim2, glass);
  };
  const frontBays = baysOf(ctx.front);
  const upperFloors: number[] = [];
  for (let f = 1; f < mainFloors; f++) upperFloors.push(f);
  if (upperFloors.length) {
    // one lower band + (when tall enough) one upper band, skipping floors between
    const mid = Math.max(1, Math.floor(upperFloors.length / 2));
    const lo = upperFloors.slice(0, mid);
    const hi = upperFloors.slice(mid);
    addBand(ff, ctx.front, lo[Math.floor(rng() * lo.length)]!, 0, 2, rng() < 0.3 ? GLOW_OCHRE : GLOW_GLASS);
    if (hi.length) {
      addBand(ff, ctx.front, hi[Math.floor(rng() * hi.length)]!, 0, 2, rng() < 0.3 ? GLOW_OCHRE : GLOW_GLASS);
    }
  }
  if (topFloors > 0) {
    const tf = frameOf(topCX, topCZ, tw, td, ctx.front);
    const topBaysFront = Math.max(1, Math.round(frontBays * (tw / b.w)));
    const n = Math.min(topBaysFront, 1 + Math.floor(rng() * 2));
    const start = Math.floor(rng() * (topBaysFront - n + 1));
    const bayW = tf.span / topBaysFront;
    const lx = -tf.span / 2 + (start + n / 2) * bayW;
    const floor = Math.floor(rng() * topFloors);
    addRibbonWindow(
      ctx,
      tf,
      lx,
      mainY1 + floor * fh + fh * 0.56,
      n * bayW * 0.8,
      ribbonH,
      trim2,
      rng() < 0.35 ? GLOW_OCHRE : GLOW_GLASS,
    );
  }

  addRoofSlab(ctx, topCX, topCZ, tw, td, b.h, roofC);

  // Ribbed parapet ring + cap strips.
  const parH = 0.42;
  const py = b.h + parH / 2;
  addBoxC(ctx, topCX, topCZ, tw, parH, 0.16, 0, py, td / 2 - 0.08, trim);
  addBoxC(ctx, topCX, topCZ, tw, parH, 0.16, 0, py, -td / 2 + 0.08, trim);
  addBoxC(ctx, topCX, topCZ, 0.16, parH, td - 0.3, tw / 2 - 0.08, py, 0, trim);
  addBoxC(ctx, topCX, topCZ, 0.16, parH, td - 0.3, -tw / 2 + 0.08, py, 0, trim);
  const capY = b.h + parH + 0.045;
  addBoxC(ctx, topCX, topCZ, tw + 0.14, 0.09, 0.24, 0, capY, td / 2 - 0.08, trim);
  addBoxC(ctx, topCX, topCZ, tw + 0.14, 0.09, 0.24, 0, capY, -td / 2 + 0.08, trim);
  addBoxC(ctx, topCX, topCZ, 0.24, 0.09, td - 0.3, tw / 2 - 0.08, capY, 0, trim);
  addBoxC(ctx, topCX, topCZ, 0.24, 0.09, td - 0.3, -tw / 2 + 0.08, capY, 0, trim);
  const ribCount = clamp(Math.round(tw / 0.9), 3, 7);
  for (const sz of [-1, 1]) {
    for (let i = 0; i < ribCount; i++) {
      const lx = -tw / 2 + 0.2 + (i / (ribCount - 1)) * (tw - 0.4);
      addBoxC(ctx, topCX, topCZ, 0.09, parH * 0.92, 0.1, lx, b.h + parH / 2 + 0.02, sz * (td / 2 - 0.02), trim2);
    }
  }

  // Mechanical penthouse.
  const roofTop = b.h + 0.02;
  const phW = Math.min(2.2, tw * 0.42);
  const phD = Math.min(1.5, td * 0.36);
  const phH = clamp(fh * 0.55, 0.85, 1.5);
  const sideSign = rng() < 0.5 ? -1 : 1;
  const phX = topCX + sideSign * tw * 0.16;
  const phZ = topCZ - td * 0.1;
  addBoxC(ctx, phX, phZ, phW, phH, phD, 0, roofTop + phH / 2, 0, trim2);
  addBoxC(ctx, phX, phZ, phW + 0.16, 0.12, phD + 0.16, 0, roofTop + phH + 0.04, 0, trim);
  addBoxC(ctx, phX, phZ, phW * 0.62, phH * 0.5, 0.06, 0, roofTop + phH * 0.52, phD / 2 + 0.02, GLASS);

  // Rooftop AC units + vent pipe.
  const acCount = 2 + (variant % 2);
  for (let i = 0; i < acCount; i++) {
    const aw = 0.55 + rng() * 0.25;
    const ah = 0.36 + rng() * 0.14;
    const ad = 0.45 + rng() * 0.2;
    const ax = topCX - sideSign * (tw * 0.12 + i * 0.35);
    const az = topCZ + (i % 2 === 0 ? 1 : -1) * td * (0.14 + rng() * 0.08);
    const clx = clamp(ax, topCX - tw / 2 + 0.5, topCX + tw / 2 - 0.5);
    const clz = clamp(az, topCZ - td / 2 + 0.45, topCZ + td / 2 - 0.45);
    addBoxC(ctx, clx, clz, aw, ah, ad, 0, roofTop + ah / 2, 0, METAL);
    addCylC(ctx, clx, clz, 0.16, 0.16, 0.05, 0, roofTop + ah + 0.02, 0, GLASS, 8);
  }
  const vx = clamp(topCX + sideSign * tw * 0.3, topCX - tw / 2 + 0.4, topCX + tw / 2 - 0.4);
  addCylC(ctx, vx, topCZ + td * 0.25, 0.06, 0.06, 0.55, 0, roofTop + 0.275, 0, METAL, 6);

  // Entrance awning + door.
  const doorH = clamp(fh - 0.55, 1.95, 2.4);
  addDoor(ctx, ff, 0, 1.2, doorH);
  const awW = Math.min(2.7, span * 0.56);
  const awY = Math.max(doorH + 0.45, 2.7);
  addFBox(ctx, ff, awW, 0.13, 0.42, 0, awY, 0.19, trim2);
  addFBox(ctx, ff, awW * 0.84, 0.06, 0.3, 0, awY + 0.09, 0.17, trim);
  for (const sx of [-1, 1]) {
    addFBox(ctx, ff, 0.06, awY - 0.07, 0.06, sx * (awW / 2 - 0.15), (awY - 0.07) / 2, 0.33, METAL);
  }
  addFGlowBox(ctx, ff, awW * 0.72, 0.05, 0.06, 0, awY - 0.1, 0.2, ctx.glow);
}

function buildApartment(ctx: BuildCtx): void {
  const { b, rng, variant, fh, floors, baysW, baysD, trim, trim2, roofC } = ctx;
  const hx = b.w / 2;
  const hz = b.d / 2;
  addTier(ctx, { w: b.w, d: b.d, y0: 0, h: b.h, floors });
  addPlinth(ctx, 0.45, 0.08, STONE);
  addBox(ctx, b.w + 0.26, 0.2, b.d + 0.26, 0, b.h - 0.1, 0, trim);
  addBox(ctx, b.w + 0.12, 0.12, b.d + 0.12, 0, b.h - 0.3, 0, trim2);

  // Sparse apartment windows: 1–2 chosen front bays, skipping some floors, with
  // shutters + occasional planter under the real windows only.
  const ff = frameOf(b.x, b.z, b.w, b.d, ctx.front);
  const frontBays = ctx.front === 'pz' || ctx.front === 'nz' ? baysW : baysD;
  const bayW = ff.span / frontBays;
  const winW = clamp(bayW * 0.42, 0.72, 1.02);
  const winH = clamp(fh * 0.42, 1.05, 1.4);
  const winFrac = 0.56;
  const nFrontBays = frontBays >= 2 && rng() < 0.45 ? 2 : 1;
  const frontPick = pickSome(rng, Array.from({ length: frontBays }, (_, k) => k), nFrontBays);
  const placed: Array<{ bay: number; floor: number; lx: number }> = [];
  outer: for (let f = 1; f < floors; f++) {
    for (const bay of frontPick) {
      if (placed.length >= 4) break outer;
      if (f > 1 && rng() < 0.38) continue;
      const lx = bayLx(ff, frontBays, bay);
      const cy = f * fh + fh * winFrac;
      addPaneWindow(ctx, ff, lx, cy, winW, winH, 2, 2, trim2, rng() < 0.35 ? GLOW_OCHRE : GLOW_GLASS);
      for (const k of [-1, 1]) {
        addFBox(ctx, ff, 0.13, winH * 1.02, 0.07, lx + k * (winW / 2 + 0.24), cy, 0.03, trim);
      }
      placed.push({ bay, floor: f, lx });
    }
  }
  // Planter boxes under real floor-1 windows (1–2 max).
  for (const p of placed.filter((q) => q.floor === 1).slice(0, 2)) {
    if (rng() < 0.25) continue;
    const py = fh + fh * winFrac - winH / 2 - 0.36;
    const pbW = Math.min(winW + 0.25, 1.15);
    addFBox(ctx, ff, pbW, 0.2, 0.22, p.lx, py, 0.11, RUST);
    addFBox(ctx, ff, pbW * 0.86, 0.14, 0.16, p.lx, py + 0.17, 0.11, OLIVE);
    addFBox(ctx, ff, pbW * 0.5, 0.1, 0.14, p.lx + pbW * 0.12, py + 0.27, 0.11, ROSE);
  }

  // One or two windows on a single side wall.
  {
    const side = PERP[ctx.front][rng() < 0.5 ? 0 : 1]!;
    const sf = frameOf(b.x, b.z, b.w, b.d, side);
    const sBays = side === 'pz' || side === 'nz' ? baysW : baysD;
    const sBayW = sf.span / sBays;
    const sBay = pickSome(rng, Array.from({ length: sBays }, (_, k) => k), 1)[0]!;
    const sLx = bayLx(sf, sBays, sBay);
    const sW = clamp(sBayW * 0.4, 0.7, 0.98);
    const sH = clamp(fh * 0.4, 1.0, 1.35);
    const sFloors = pickSome(
      rng,
      Array.from({ length: Math.max(0, floors - 1) }, (_, k) => k + 1),
      floors >= 4 && rng() < 0.5 ? 2 : 1,
    );
    for (const f of sFloors) {
      addPaneWindow(ctx, sf, sLx, f * fh + fh * winFrac, sW, sH, 2, 2, trim2, rng() < 0.3 ? GLOW_OCHRE : GLOW_GLASS);
    }
  }

  // Front entrance: door on a ground-floor bay without a floor-1 window above,
  // stone stoop, small flat canopy, brackets and an under-canopy light strip.
  const doorW = 1.0;
  const doorH = clamp(fh - 0.7, 1.95, 2.3);
  const freeBays = Array.from({ length: frontBays }, (_, k) => k).filter(
    (bay) => !placed.some((p) => p.floor === 1 && p.bay === bay),
  );
  const doorBay = freeBays.length ? freeBays[Math.floor(rng() * freeBays.length)]! : 0;
  const doorLx = bayLx(ff, frontBays, doorBay);
  addDoor(ctx, ff, doorLx, doorW, doorH);
  addFBox(ctx, ff, doorW + 0.5, 0.16, 0.34, doorLx, 0.08, 0.17, STONE);
  const canopyW = doorW + 0.7;
  const canopyY = doorH + 0.36;
  addFBox(ctx, ff, canopyW, 0.1, 0.32, doorLx, canopyY, 0.16, trim);
  for (const sx of [-1, 1]) {
    addFBox(ctx, ff, 0.06, 0.06, 0.28, doorLx + sx * (canopyW / 2 - 0.12), canopyY - 0.07, 0.14, trim2);
  }
  addFGlowBox(ctx, ff, canopyW * 0.6, 0.05, 0.06, doorLx, canopyY - 0.075, 0.2, ctx.glow);

  const gabled = variant % 2 === 0;
  const longX = b.w >= b.d;
  const longLen = longX ? b.w : b.d;
  const shortLen = longX ? b.d : b.w;
  const shortHalf = shortLen / 2;
  let rise = 0;
  let sidePick = 1;

  if (gabled) {
    rise = clamp(shortHalf * 0.42, 0.7, 1.45);
    sidePick = rng() < 0.5 ? -1 : 1;
    const g = triPrismGeo(-shortHalf, shortHalf, 0, rise, longLen + 0.24);
    if (longX) g.rotateY(Math.PI / 2);
    g.translate(b.x, b.h, b.z);
    ctx.detail.push(paint(g, roofC));
    if (longX) addBox(ctx, b.w + 0.26, 0.1, 0.2, 0, b.h + rise + 0.03, 0, INK);
    else addBox(ctx, 0.2, 0.1, b.d + 0.26, 0, b.h + rise + 0.03, 0, INK);
    // Chimney on the opposite end from the tank.
    const chAlong = sidePick * longLen * 0.26;
    const chAcross = -sidePick * shortLen * 0.14;
    const chLx = longX ? chAlong : chAcross;
    const chLz = longX ? chAcross : chAlong;
    const chH = 0.85 + rng() * 0.3;
    const chBase = b.h + rise * 0.42;
    addBox(ctx, 0.34, chH, 0.34, chLx, chBase + chH / 2, chLz, BRICK_DARK);
    addBox(ctx, 0.44, 0.08, 0.44, chLx, chBase + chH + 0.04, chLz, STONE);
    // Attic window on a gable end.
    const gSide: Side = longX ? (rng() < 0.5 ? 'px' : 'nx') : rng() < 0.5 ? 'pz' : 'nz';
    const gf = frameOf(b.x, b.z, b.w, b.d, gSide);
    addPaneWindow(ctx, gf, 0, b.h + rise * 0.4, 0.46, 0.48, 2, 1, trim2, GLOW_GLASS);
  } else {
    addRoofSlab(ctx, b.x, b.z, b.w, b.d, b.h, roofC);
    addBox(ctx, b.w - 0.1, 0.32, 0.16, 0, b.h + 0.18, b.d / 2 - 0.1, trim);
    addBox(ctx, b.w - 0.1, 0.32, 0.16, 0, b.h + 0.18, -b.d / 2 + 0.1, trim);
    addBox(ctx, 0.16, 0.32, b.d - 0.36, b.w / 2 - 0.1, b.h + 0.18, 0, trim);
    addBox(ctx, 0.16, 0.32, b.d - 0.36, -b.w / 2 + 0.1, b.h + 0.18, 0, trim);
    const skSide = rng() < 0.5 ? -1 : 1;
    addBox(
      ctx,
      Math.min(0.85, b.w * 0.2),
      0.12,
      Math.min(0.65, b.d * 0.2),
      skSide * b.w * 0.2,
      b.h + 0.08,
      -skSide * b.d * 0.16,
      GLASS,
    );
  }

  // Rooftop water tank or stair bulkhead.
  const tankSide = -sidePick;
  if (variant % 3 !== 0 || gabled) {
    const tR = clamp(Math.min(hx, hz) * 0.24, 0.36, 0.6);
    const lx = gabled ? tankSide * (longX ? b.w * 0.2 : 0) : tankSide * Math.max(0, hx - tR - 0.2);
    const lz = gabled
      ? longX
        ? 0
        : tankSide * b.d * 0.2
      : (rng() < 0.5 ? -1 : 1) * Math.max(0, hz - tR - 0.2);
    const baseY = gabled ? b.h + rise - 0.12 : b.h + 0.02;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        addBox(ctx, 0.08, 0.64, 0.08, lx + sx * tR * 0.6, baseY + 0.32, lz + sz * tR * 0.6, INK);
      }
    }
    addBox(ctx, tR * 2 + 0.16, 0.1, tR * 2 + 0.16, lx, baseY + 0.64, lz, trim2);
    const tankH = 1.0 + rng() * 0.25;
    addCylC(
      ctx,
      b.x,
      b.z,
      tR,
      tR,
      tankH,
      lx,
      baseY + 0.69 + tankH / 2,
      lz,
      variant % 2 === 0 ? ROOF_WARM : RUST,
      12,
    );
    addCylC(ctx, b.x, b.z, 0.04, tR * 1.12, 0.4, lx, baseY + 0.69 + tankH + 0.2, lz, ROOF, 12);
  } else {
    const bw2 = Math.min(1.5, b.w * 0.34);
    const bd2 = Math.min(1.3, b.d * 0.3);
    const bh2 = 1.4;
    const sxb = tankSide * Math.max(0, hx - bw2 / 2 - 0.35);
    const szb = (rng() < 0.5 ? -1 : 1) * Math.max(0, hz - bd2 / 2 - 0.35);
    const y0 = b.h + 0.02;
    addBox(ctx, bw2, bh2, bd2, sxb, y0 + bh2 / 2, szb, trim2);
    addBox(ctx, bw2 + 0.16, 0.12, bd2 + 0.16, sxb, y0 + bh2 + 0.04, szb, trim);
    addBox(ctx, 0.45, 0.95, 0.06, sxb, y0 + 0.48, szb + bd2 / 2 + 0.02, GLASS);
  }

  // Balconies only on floors that actually have a front window.
  if (placed.length) {
    const addBalcony = (bay: number, bayFloors: number[]) => {
      const lx = bayLx(ff, frontBays, bay);
      const bw = Math.min(bayW * 0.72, 1.5);
      for (const f of bayFloors) {
        const yb = f * fh + 0.03;
        addFBox(ctx, ff, bw, 0.1, 0.42, lx, yb, 0.19, trim);
        addFBox(ctx, ff, bw, 0.055, 0.055, lx, yb + 0.74, 0.36, INK);
        for (const k of [-1, 1]) {
          addFBox(ctx, ff, 0.045, 0.7, 0.045, lx + k * (bw / 2 - 0.05), yb + 0.38, 0.36, INK);
        }
        const bars = Math.max(2, Math.round(bw / 0.32));
        for (let bb = 1; bb < bars; bb++) {
          addFBox(ctx, ff, 0.03, 0.64, 0.03, lx - bw / 2 + (bb / bars) * bw, yb + 0.37, 0.36, INK);
        }
      }
    };
    for (const bay of frontPick) {
      const fl = placed.filter((p) => p.bay === bay).map((p) => p.floor);
      if (fl.length && rng() < 0.82) addBalcony(bay, fl);
    }
  }
}

function buildIndustrial(ctx: BuildCtx): void {
  const { b, rng, variant, fh, floors, baysW, baysD, trim, trim2, roofC } = ctx;
  const ff = frameOf(b.x, b.z, b.w, b.d, ctx.front);
  const span = ff.span;
  addTier(ctx, { w: b.w, d: b.d, y0: 0, h: b.h, floors });
  addPlinth(ctx, 0.5, 0.08, STONE);
  addBox(ctx, b.w + 0.2, 0.18, b.d + 0.2, 0, b.h - 0.09, 0, trim2);

  const longX = b.w >= b.d;
  const longLen = longX ? b.w : b.d;
  const shortLen = longX ? b.d : b.w;
  const shortHalf = shortLen / 2;
  const saw = variant % 2 === 1;
  const rise = clamp(shortLen * 0.22, 0.7, 1.35);

  if (!saw) {
    const g = triPrismGeo(-shortHalf, shortHalf, 0, rise, longLen + 0.26);
    if (longX) g.rotateY(Math.PI / 2);
    g.translate(b.x, b.h, b.z);
    ctx.detail.push(paint(g, roofC));
    // Ridge vent.
    if (longX) {
      addBox(ctx, longLen * 0.6, 0.22, 0.34, 0, b.h + rise + 0.08, 0, METAL);
      addBox(ctx, longLen * 0.66, 0.08, 0.44, 0, b.h + rise + 0.21, 0, trim2);
    } else {
      addBox(ctx, 0.34, 0.22, longLen * 0.6, 0, b.h + rise + 0.08, 0, METAL);
      addBox(ctx, 0.44, 0.08, longLen * 0.66, 0, b.h + rise + 0.21, 0, trim2);
    }
    // Chimneys or vent stacks on the slopes.
    for (let i = 0; i < 2; i++) {
      const along = (i === 0 ? -1 : 1) * longLen * 0.26;
      const across = (i === 0 ? 1 : -1) * shortLen * 0.13;
      const lx = longX ? along : across;
      const lz = longX ? across : along;
      const baseH = b.h + rise * 0.5;
      if (variant % 4 < 2) {
        const chH = 0.85 + rng() * 0.45;
        addBox(ctx, 0.36, chH, 0.36, lx, baseH + chH / 2, lz, i === 0 ? BRICK_DARK : METAL);
        addBox(ctx, 0.46, 0.08, 0.46, lx, baseH + chH + 0.04, lz, trim2);
      } else {
        addCylC(ctx, b.x, b.z, 0.1, 0.1, 0.62, lx, baseH + 0.25, lz, METAL, 8);
        addCylC(ctx, b.x, b.z, 0.02, 0.19, 0.2, lx, baseH + 0.64, lz, METAL, 8);
      }
    }
  } else {
    // Sawtooth roof with bright glazed north-light faces + ink mullions.
    const teeth = clamp(Math.round(longLen / 2.2), 2, 4);
    const tw = longLen / teeth;
    const toothRise = rise + 0.15;
    for (let i = 0; i < teeth; i++) {
      const g = triPrismGeo(0, tw, 0, toothRise, shortLen + 0.24);
      if (longX) {
        const x0 = -longLen / 2 + i * tw;
        g.translate(b.x + x0, b.h, b.z);
        ctx.detail.push(paint(g, roofC));
        addBox(ctx, 0.08, toothRise * 0.74, shortLen * 0.84, x0 - 0.03, b.h + toothRise * 0.42, 0, GLOW_GLASS, 0, ctx.accent);
        addBox(ctx, 0.07, 0.07, shortLen * 0.84, x0 - 0.1, b.h + toothRise * 0.42, 0, METAL_DARK);
        for (const m of [-0.27, 0.27]) {
          addBox(ctx, 0.07, toothRise * 0.76, 0.08, x0 - 0.1, b.h + toothRise * 0.42, m * shortLen, METAL_DARK);
        }
      } else {
        g.rotateY(Math.PI / 2);
        const z0 = longLen / 2 - i * tw;
        g.translate(b.x, b.h, b.z + z0);
        ctx.detail.push(paint(g, roofC));
        addBox(ctx, shortLen * 0.84, toothRise * 0.74, 0.08, 0, b.h + toothRise * 0.42, z0 + 0.03, GLOW_GLASS, 0, ctx.accent);
        addBox(ctx, shortLen * 0.84, 0.07, 0.07, 0, b.h + toothRise * 0.42, z0 + 0.1, METAL_DARK);
        for (const m of [-0.27, 0.27]) {
          addBox(ctx, 0.08, toothRise * 0.76, 0.07, m * shortLen, b.h + toothRise * 0.42, z0 + 0.1, METAL_DARK);
        }
      }
    }
    for (const i of [0, teeth - 1]) {
      if (longX) {
        const ventX = -longLen / 2 + (i + 0.5) * tw;
        addCylC(ctx, b.x, b.z, 0.08, 0.08, 0.55, ventX, b.h + rise * 0.62, 0, METAL, 6);
      } else {
        const ventZ = longLen / 2 - (i + 0.5) * tw;
        addCylC(ctx, b.x, b.z, 0.08, 0.08, 0.55, 0, b.h + rise * 0.62, ventZ, METAL, 6);
      }
    }
  }

  // Roof chimney / vent stack, present on both roof types.
  {
    const sx = (variant & 1 ? 1 : -1) * (longX ? longLen * 0.3 : shortLen * 0.2);
    const sz = (variant & 1 ? -1 : 1) * (longX ? shortLen * 0.2 : longLen * 0.3);
    const chBase = b.h + (saw ? (rise + 0.15) * 0.55 : rise * 0.42);
    const chH = 0.95 + rng() * 0.35;
    addBox(ctx, 0.44, chH, 0.44, sx, chBase + chH / 2, sz, BRICK_DARK);
    addBox(ctx, 0.56, 0.1, 0.56, sx, chBase + chH + 0.05, sz, trim2);
  }

  // Sparse high factory windows: mostly blank brick walls, with one big multi-pane
  // window on the front, one on a side and sometimes one on the back (2–3 total).
  const bigWinH = clamp(fh * 0.56, 1.35, 1.7);
  const bigWinW = clamp(fh * 0.5, 1.2, 1.55);
  const frontLx = clamp(span * 0.2, bigWinW / 2 + 0.55, span / 2 - bigWinW / 2 - 0.7);
  const frontCy = clamp(fh * 1.46, bigWinH / 2 + 2.7, b.h - bigWinH / 2 - 0.55);
  addPaneWindow(ctx, ff, frontLx, frontCy, bigWinW, bigWinH, 3, 2, trim2, variant % 3 === 0 ? GLOW_OCHRE : GLOW_GLASS);

  const side = PERP[ctx.front][variant & 1]!;
  const svcSide = PERP[ctx.front][(variant + 1) & 1]!;
  const sideWinCy = clamp(fh * 1.42, bigWinH / 2 + 1.9, b.h - bigWinH / 2 - 0.55);
  {
    const sf = frameOf(b.x, b.z, b.w, b.d, side);
    const sBays = side === 'pz' || side === 'nz' ? baysW : baysD;
    const sBay = sBays >= 3 ? 1 : variant % sBays;
    const sLx = clamp(
      bayLx(sf, sBays, sBay),
      -sf.span / 2 + bigWinW / 2 + 0.65,
      sf.span / 2 - bigWinW / 2 - 0.65,
    );
    addPaneWindow(ctx, sf, sLx, sideWinCy, Math.min(bigWinW, (sf.span / sBays) * 0.8), bigWinH, 3, 2, trim2, GLOW_GLASS);
  }
  if (variant % 2 === 0) {
    const back = OPP[ctx.front];
    const bf = frameOf(b.x, b.z, b.w, b.d, back);
    const bBays = back === 'pz' || back === 'nz' ? baysW : baysD;
    const bBay = bBays >= 3 ? 1 : (variant >> 1) % bBays;
    const bLx = clamp(
      bayLx(bf, bBays, bBay),
      -bf.span / 2 + bigWinW / 2 + 0.65,
      bf.span / 2 - bigWinW / 2 - 0.65,
    );
    addPaneWindow(ctx, bf, bLx, sideWinCy, Math.min(bigWinW, (bf.span / bBays) * 0.8), bigWinH, 3, 2, trim2, GLOW_GLASS);
  }

  // Loading bay: roll-up door (left of centre), slats, awning, hazard strip.
  const doorW = clamp(span * 0.3, 1.4, 2.0);
  const doorH = clamp(fh * 0.82, 1.9, 2.45);
  const doorLx = -clamp(span * 0.18, 1.0, 1.55);
  addDoor(ctx, ff, doorLx, doorW, doorH);
  for (let k = 0; k < 3; k++) {
    const sy = doorH * (0.28 + k * 0.24);
    if (sy < doorH - 0.12) addFBox(ctx, ff, doorW * 0.9, 0.05, 0.06, doorLx, sy, 0.21, METAL);
  }
  const awY = Math.min(doorH + 0.5, b.h - 0.25);
  const awW = Math.min(doorW + 1.0, span * 0.62);
  addFBox(ctx, ff, awW, 0.15, 0.42, doorLx, awY, 0.19, trim);
  for (const sx of [-1, 1]) {
    addFBox(ctx, ff, 0.07, awY - 0.08, 0.07, doorLx + sx * (awW / 2 - 0.12), (awY - 0.08) / 2, 0.33, trim2);
  }
  // Hazard-stripe panel above the awning.
  const hzY = Math.min(awY + 0.32, b.h - 0.5);
  const hzN = 6;
  const hzW = Math.min(awW * 0.72, 1.8);
  for (let k = 0; k < hzN; k++) {
    addFBox(
      ctx,
      ff,
      hzW / hzN,
      0.18,
      0.12,
      doorLx - hzW / 2 + ((k + 0.5) * hzW) / hzN,
      hzY,
      0.08,
      k % 2 === 0 ? OCHRE : INK,
    );
  }
  addFBox(ctx, ff, hzW + 0.14, 0.07, 0.17, doorLx, hzY + 0.125, 0.07, trim2);
  addFBox(ctx, ff, hzW + 0.14, 0.07, 0.17, doorLx, hzY - 0.125, 0.07, trim2);

  // Exterior duct / pipe runs: vertical front stack near the left corner +
  // horizontal runs on the other three sides with drop pipes clear of openings.
  const pipeLx = -span / 2 + 0.34;
  const pipeTop = b.h + 0.35;
  addFBox(ctx, ff, 0.26, pipeTop - 0.45, 0.26, pipeLx, (pipeTop + 0.45) / 2, 0.1, METAL);
  for (let k = 0; k < 4; k++) {
    const yy = 0.9 + ((pipeTop - 1.4) * k) / 3;
    addFBox(ctx, ff, 0.36, 0.1, 0.34, pipeLx, yy, 0.12, trim2);
  }
  const hy = fh * 0.96;
  for (const s of [OPP[ctx.front], PERP[ctx.front][0], PERP[ctx.front][1]] as const) {
    const sf = frameOf(b.x, b.z, b.w, b.d, s);
    addFBox(ctx, sf, sf.span * 0.82, 0.16, 0.16, 0, hy, 0.1, METAL);
    const vh = b.h - hy - 0.25;
    const dropLx = s === svcSide ? sf.span / 2 - 0.42 : -sf.span / 2 + 0.42;
    if (vh > 0.5) addFBox(ctx, sf, 0.22, vh, 0.22, dropLx, hy + vh / 2, 0.1, trim2);
  }

  // Side personnel door on one perpendicular wall, with step, canopy and lamp.
  {
    const df = frameOf(b.x, b.z, b.w, b.d, svcSide);
    const sDoorW = 0.95;
    const sDoorH = clamp(fh * 0.68, 1.9, 2.25);
    const sDoorLx = -df.span / 2 + 0.72;
    addDoor(ctx, df, sDoorLx, sDoorW, sDoorH, GLASS, 0.08);
    addFBox(ctx, df, sDoorW + 0.42, 0.14, 0.3, sDoorLx, 0.07, 0.15, STONE);
    addFBox(ctx, df, sDoorW + 0.5, 0.1, 0.3, sDoorLx, sDoorH + 0.3, 0.15, trim2);
    addFGlowBox(ctx, df, 0.32, 0.08, 0.06, sDoorLx, sDoorH + 0.23, 0.27, ctx.glow);
  }

  // Wall louvers (front pair + one each on back/factory-window side) + lit sign.
  const ly = Math.min(b.h * 0.72, b.h - 0.8);
  for (const k of [-1, 1]) addLouver(ctx, ff, k * span * 0.36, ly, 0.56, 0.4);
  for (const s of [OPP[ctx.front], side] as const) {
    const lf = frameOf(b.x, b.z, b.w, b.d, s);
    addLouver(ctx, lf, lf.span / 2 - 0.5, Math.min(b.h * 0.62, b.h - 1.0), 0.56, 0.4);
  }
  // Bright sign board high above the loading bay.
  const signW = Math.min(span * 0.32, 1.6);
  addFBox(ctx, ff, signW, 0.42, 0.1, doorLx, ly, 0.08, trim2);
  addFGlowBox(ctx, ff, signW - 0.2, 0.26, 0.05, doorLx, ly + 0.02, 0.135, ctx.glow);
}

function buildShop(ctx: BuildCtx): void {
  const { b, rng, variant, fh, floors, baysW, baysD, trim, trim2, roofC } = ctx;
  const grow = 0.12;
  const baseH = floors >= 2 ? fh : b.h;
  const bw = b.w + grow * 2;
  const bd = b.d + grow * 2;
  // Wider storefront base (ground floor).
  addTier(ctx, { w: bw, d: bd, y0: 0, h: baseH, floors: 1 });
  let topW = bw;
  let topD = bd;
  if (floors >= 2) {
    addTier(ctx, { w: b.w, d: b.d, y0: baseH, h: b.h - baseH, floors: floors - 1 });
    addBox(ctx, b.w + 0.36, 0.16, b.d + 0.36, 0, baseH + 0.02, 0, trim);
    addRoofSlab(ctx, b.x, b.z, b.w, b.d, b.h, roofC);
    topW = b.w;
    topD = b.d;
  } else {
    addRoofSlab(ctx, b.x, b.z, bw, bd, b.h, roofC);
  }
  // Storefront base band + roof cornice + low parapet ring.
  addBox(ctx, bw + 0.12, 0.34, bd + 0.12, 0, 0.17, 0, STONE);
  addBox(ctx, topW + 0.24, 0.2, topD + 0.24, 0, b.h - 0.1, 0, trim);
  addBox(ctx, topW, 0.3, 0.14, 0, b.h + 0.17, topD / 2 - 0.07, trim2);
  addBox(ctx, topW, 0.3, 0.14, 0, b.h + 0.17, -topD / 2 + 0.07, trim2);
  addBox(ctx, 0.14, 0.3, topD - 0.28, topW / 2 - 0.07, b.h + 0.17, 0, trim2);
  addBox(ctx, 0.14, 0.3, topD - 0.28, -topW / 2 + 0.07, b.h + 0.17, 0, trim2);

  // Storefront door + one large display window + striped sloped awning + glow strip.
  const sf = frameOf(b.x, b.z, bw, bd, ctx.front);
  const span = sf.span;
  const doorH = clamp(baseH - 0.55, 1.9, 2.3);
  const doorW = 1.05;
  const doorLx = -clamp(span * 0.2, 0.55, 1.25);
  addDoor(ctx, sf, doorLx, doorW, doorH, GLASS, 0.06);

  const dispH = clamp(baseH * 0.52, 1.6, 1.95);
  const dispY = clamp(baseH * 0.42, 1.25, 1.5);
  const dispLeft = doorLx + doorW / 2 + 0.55;
  const dispRight = span / 2 - 0.45;
  const dispW = clamp(dispRight - dispLeft, 1.4, 3.2);
  const dispLx = (dispLeft + dispRight) / 2;
  addPaneWindow(ctx, sf, dispLx, dispY, dispW, dispH, 4, 1, trim2, variant % 3 === 0 ? GLOW_OCHRE : GLOW_GLASS);

  const awW = Math.min(span * 0.82, 5.2);
  const awY = clamp(baseH - 0.5, 2.1, 2.9);
  const awLx = clamp(span * 0.06, -0.5, 0.5);
  const panels = clamp(Math.round(awW / 0.62), 4, 8);
  const segW = awW / panels;
  for (let i = 0; i < panels; i++) {
    const lx = awLx - awW / 2 + segW * (i + 0.5);
    addFBox(ctx, sf, segW - 0.03, 0.055, 0.34, lx, awY, 0.11, i % 2 === 0 ? trim : CREAM, 0.36);
  }
  addFGlowBox(ctx, sf, awW * 0.86, 0.06, 0.07, awLx, awY - 0.17, 0.1, ctx.glow);

  // Flat wall sign board above the storefront (clear of the upper windows).
  const uf = frameOf(b.x, b.z, topW, topD, ctx.front);
  const signW = Math.min(uf.span * 0.5, 2.4);
  const signH = 0.38;
  const signY = floors >= 2 ? baseH + Math.min(fh * 0.86, b.h - baseH - 0.45) : baseH + 0.15;
  addFBox(ctx, uf, signW, signH, 0.11, 0, signY, 0.06, trim2);
  addFGlowBox(ctx, uf, signW - 0.24, signH - 0.2, 0.05, 0, signY, 0.12, ctx.glow);
  addFBox(ctx, uf, signW + 0.12, 0.07, 0.17, 0, signY + signH / 2 + 0.04, 0.06, trim);

  // 1–2 upper-floor windows max on the front; blank painted upper/side walls.
  if (floors >= 2) {
    const uBays = ctx.front === 'pz' || ctx.front === 'nz' ? baysW : baysD;
    const upFloors = floors - 1;
    const nUp = uBays >= 2 && rng() < 0.45 ? 2 : 1;
    const baysPick = pickSome(rng, Array.from({ length: uBays }, (_, k) => k), nUp);
    const bayW = uf.span / uBays;
    const upW = clamp(bayW * 0.38, 0.72, 0.95);
    const upH = clamp(fh * 0.38, 1.0, 1.25);
    baysPick.forEach((bay, idx) => {
      const k = upFloors >= 2 && idx === 1 && rng() < 0.5 ? 1 : 0;
      const cy = baseH + k * fh + fh * 0.48;
      addPaneWindow(
        ctx,
        uf,
        bayLx(uf, uBays, bay),
        cy,
        upW,
        upH,
        2,
        2,
        trim2,
        idx === 0 && rng() < 0.3 ? GLOW_OCHRE : GLOW_GLASS,
      );
    });
  }

  // One small side display window near the front corner of the base.
  if (rng() < 0.75) {
    const side = PERP[ctx.front][rng() < 0.5 ? 0 : 1]!;
    const wf = frameOf(b.x, b.z, bw, bd, side);
    const sBays = side === 'pz' || side === 'nz' ? baysW : baysD;
    const sBayW = wf.span / sBays;
    const sLx = -wf.span / 2 + Math.min(wf.span * 0.3, sBayW * 0.5 + 0.35);
    const dWinW = clamp(wf.span * 0.26, 1.0, 1.5);
    const dWinH = clamp(baseH * 0.46, 1.25, 1.55);
    addPaneWindow(ctx, wf, sLx, clamp(baseH * 0.42, 1.2, 1.38), dWinW, dWinH, 2, 1, trim2, GLOW_GLASS);
  }

  // Roof sign board / billboard frame / parapet feature.
  const rf = frameOf(b.x, b.z, topW, topD, ctx.front);
  const kind = variant % 3;
  if (kind === 0) {
    const sbW = Math.min(rf.span * 0.72, 3.2);
    const sbH = 0.82 + rng() * 0.28;
    const postH = 1.6 + rng() * 0.5;
    const lz = -0.45;
    for (const sx of [-1, 1]) {
      addFBox(ctx, rf, 0.12, postH, 0.12, sx * sbW * 0.3, b.h + 0.02 + postH / 2, lz, METAL);
    }
    const by = b.h + 0.02 + postH + sbH * 0.42;
    addFBox(ctx, rf, sbW, sbH, 0.16, 0, by, lz, trim2);
    addFGlowBox(ctx, rf, sbW - 0.26, sbH - 0.24, 0.05, 0, by, lz + 0.1, ctx.glow);
    addFBox(ctx, rf, sbW + 0.1, 0.08, 0.22, 0, by + sbH / 2 + 0.04, lz, trim);
  } else {
    const sbW = Math.min(rf.span * (kind === 1 ? 0.7 : 0.46), 2.8);
    const sbH = kind === 1 ? 0.72 : 1.05;
    const lz = kind === 1 ? -0.14 : -0.3;
    const by = b.h + 0.32 + sbH / 2;
    addFBox(ctx, rf, sbW, sbH, 0.16, 0, by, lz, trim2);
    addFGlowBox(ctx, rf, sbW - 0.22, sbH - 0.2, 0.05, 0, by, lz + 0.1, ctx.glow);
    addFBox(ctx, rf, sbW + 0.14, 0.09, 0.24, 0, b.h + 0.32 + sbH + 0.05, lz, trim);
    if (kind === 2) {
      for (const sx of [-1, 1]) {
        addFBox(ctx, rf, 0.1, 0.34, 0.1, sx * sbW * 0.3, b.h + 0.17, lz, METAL);
      }
      const ax2 = (rng() < 0.5 ? -1 : 1) * topW * 0.22;
      const az2 = (rng() < 0.5 ? -1 : 1) * topD * 0.2;
      addBox(ctx, 0.72, 0.5, 0.58, ax2, b.h + 0.27, az2, METAL);
      addCylC(ctx, b.x + ax2, b.z + az2, 0.18, 0.18, 0.05, 0, b.h + 0.545, 0, GLASS, 8);
    }
  }
}

function buildDeco(ctx: BuildCtx): void {
  const { b, rng, variant, fh, floors, trim, trim2, roofC, landmark } = ctx;
  const m = Math.min(b.w, b.d) / 2;
  const ff = frameOf(b.x, b.z, b.w, b.d, ctx.front);

  // Ziggurat tiers.
  const splits: number[] = [];
  if (floors >= 8) {
    const a = Math.round(floors * 0.5);
    const c = Math.max(1, Math.round(floors * 0.2));
    const mid = floors - a - c;
    if (mid >= 1) splits.push(a, mid, c);
    else splits.push(Math.round(floors * 0.62), floors - Math.round(floors * 0.62));
  } else if (floors >= 5) {
    const a = Math.round(floors * 0.62);
    splits.push(a, floors - a);
  } else {
    splits.push(floors);
  }
  const step = clamp(m * (0.1 + rng() * 0.03), 0.24, 0.6);
  let w = b.w;
  let d = b.d;
  let y = 0;
  const tiers: Array<{ w: number; d: number; y0: number; y1: number; floors: number }> = [];
  for (let i = 0; i < splits.length; i++) {
    const f = splits[i]!;
    const hT = f * fh;
    tiers.push({ w, d, y0: y, y1: y + hT, floors: f });
    addTier(ctx, { w, d, y0: y, h: hT, floors: f });
    // Stepped ziggurat cornice under each tier's cap band.
    if (hT > 1.2) addBox(ctx, w + 0.36, 0.1, d + 0.36, 0, y + hT - 0.14, 0, trim2);
    y += hT;
    addBox(ctx, w + 0.24, 0.18, d + 0.24, 0, y, 0, trim);
    if (i < splits.length - 1) {
      w -= step * 2;
      d -= step * 2;
    }
  }
  addRoofSlab(ctx, b.x, b.z, w, d, b.h, roofC);

  // Sparse glazing: one narrow vertical window column up the centre of the front
  // (starting above the entrance arch + chevrons) and, on alternating variants,
  // one column on a perpendicular side of the base tier; blank fluted stone elsewhere.
  const doorH = clamp(fh - 0.55, 2.2, 3.0);
  const doorW = 1.25;
  const archR = doorW / 2 + 0.18;
  const stripStart = doorH + archR + 1.55;
  for (let i = 0; i < tiers.length; i++) {
    const t = tiers[i]!;
    const tf = frameOf(b.x, b.z, t.w, t.d, ctx.front);
    const y0 = i === 0 ? Math.max(stripStart, fh * 1.15) : t.y0 + 0.35;
    const y1 = t.y1 - 0.35;
    if (y1 - y0 > 0.8) {
      addWindowStrip(
        ctx,
        tf,
        0,
        0.72,
        y0,
        y1,
        fh,
        i % 2 === 0 ? trim2 : trim,
        i === 2 && variant % 3 === 0 ? GLOW_OCHRE : GLOW_GLASS,
      );
    }
  }
  if (variant % 2 === 0) {
    const t = tiers[0]!;
    const sf = frameOf(b.x, b.z, t.w, t.d, PERP[ctx.front][0]);
    addWindowStrip(ctx, sf, 0, 0.68, 0.85, t.y1 - 0.4, fh, trim2);
  }

  // Plinth + corner piers + vertical flutes/fins on all four faces of each tier.
  addPlinth(ctx, 0.5, 0.1, STONE);
  for (let i = 0; i < tiers.length; i++) {
    const t = tiers[i]!;
    const th = t.y1 - t.y0;
    const ribH = th - 0.4;
    if (ribH > 0.5) {
      // even fin counts keep the centre line free for the window column
      const cols = variant % 2 === 0 ? 2 : 4;
      const tf = frameOf(b.x, b.z, t.w, t.d, ctx.front);
      for (let k = 0; k < cols; k++) {
        const lx = -tf.span * 0.36 + (k / (cols - 1)) * tf.span * 0.72;
        addFBox(ctx, tf, 0.15, ribH, 0.14, lx, t.y0 + 0.2 + ribH / 2, 0.04, i % 2 === 0 ? trim : trim2);
      }
      for (const side of [OPP[ctx.front], PERP[ctx.front][0], PERP[ctx.front][1]] as const) {
        const sf = frameOf(b.x, b.z, t.w, t.d, side);
        const scols = cols;
        for (let k = 0; k < scols; k++) {
          const lx = -sf.span * 0.34 + (k / (scols - 1)) * sf.span * 0.68;
          addFBox(ctx, sf, 0.14, ribH, 0.13, lx, t.y0 + 0.2 + ribH / 2, 0.04, (i + k) % 2 === 0 ? trim : trim2);
        }
      }
      // Bright vertical accent strips on the front + one side.
      const af = frameOf(b.x, b.z, t.w, t.d, ctx.front);
      for (const k of [-1, 1]) {
        addFGlowBox(ctx, af, 0.07, ribH * 0.82, 0.05, k * af.span * 0.24, t.y0 + 0.25 + ribH / 2, 0.105, ctx.glow);
      }
      const bf = frameOf(b.x, b.z, t.w, t.d, PERP[ctx.front][variant & 1]!);
      for (const k of [-1, 1]) {
        addFGlowBox(ctx, bf, 0.07, ribH * 0.82, 0.05, k * bf.span * 0.17, t.y0 + 0.25 + ribH / 2, 0.105, ctx.glow);
      }
    }
    if (i === 0) {
      const ph = th - 0.6;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          addBox(ctx, 0.26, ph, 0.26, sx * (t.w / 2 - 0.06), 0.4 + ph / 2, sz * (t.d / 2 - 0.06), trim);
        }
      }
    }
  }

  // Stepped crown with ribs (taller for the landmark spire).
  const crownH = clamp(b.h * (landmark ? 0.24 : 0.16), 1.6, landmark ? 9.5 : 4.2);
  const threeCrown = landmark || floors >= 9;
  const crownShares = threeCrown ? [0.76, 0.5, 0.28] : [0.66, 0.38];
  const heightShares = threeCrown ? [0.4, 0.34, 0.26] : [0.58, 0.42];
  const crownBaseW = w;
  const crownBaseD = d;
  let cy = b.h + 0.09;
  let topW = crownBaseW;
  let topD = crownBaseD;
  for (let i = 0; i < crownShares.length; i++) {
    const lh = crownH * heightShares[i]!;
    const lw = Math.max(0.7, crownBaseW * crownShares[i]!);
    const ld = Math.max(0.7, crownBaseD * crownShares[i]!);
    addBox(ctx, lw, lh, ld, 0, cy + lh / 2, 0, i % 2 === 0 ? trim : trim2);
    addBox(ctx, lw + 0.14, 0.12, ld + 0.14, 0, cy + lh + 0.03, 0, trim2);
    for (let k = 0; k < 3; k++) {
      const rx = (k - 1) * lw * 0.28;
      addBox(ctx, 0.11, lh * 0.84, 0.12, rx, cy + lh * 0.48, ld / 2, i % 2 === 0 ? trim2 : trim);
    }
    if (landmark) {
      const lf = frameOf(b.x, b.z, lw, ld, ctx.front);
      addFGlowBox(ctx, lf, lw * 0.56, 0.08, 0.05, 0, cy + lh * 0.52, 0.03, ctx.glow);
    }
    cy += lh + 0.06;
    topW = lw;
    topD = ld;
  }
  // Spire + beacon.
  const spireH = clamp(crownH * (landmark ? 0.75 : 0.6), 1.4, 7.5);
  addBox(ctx, 0.34, 0.42, 0.34, 0, cy + 0.21, 0, METAL);
  addCylC(ctx, b.x, b.z, 0.03, 0.16, spireH, 0, cy + 0.42 + spireH / 2, 0, METAL, 6);
  addGlowSphere(ctx, landmark ? 0.22 : 0.15, 0, cy + 0.42 + spireH * 0.92, 0, ctx.glow);
  if (landmark) {
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const fx = sx * (topW / 2 - 0.1);
        const fz = sz * (topD / 2 - 0.1);
        addBox(ctx, 0.16, 0.85, 0.16, fx, cy + 0.42, fz, trim);
        addCylC(ctx, b.x, b.z, 0.0, 0.12, 0.36, fx, cy + 0.85 + 0.18, fz, trim2, 4);
      }
    }
  }

  // Tall entrance arch: ink reveal, bright glazed leaf + fanlight, painted kick
  // panel, trim jambs/keystone + stepped chevrons over the arch.
  const out = 0.1;
  addFBox(ctx, ff, doorW, doorH, 0.08, 0, doorH / 2 + 0.02, out, INK);
  addFBox(ctx, ff, doorW - 0.26, doorH * 0.62, 0.06, 0, doorH * 0.64, out + 0.055, GLOW_GLASS, 0, ctx.accent);
  addFBox(ctx, ff, doorW - 0.26, doorH * 0.3, 0.07, 0, doorH * 0.19, out + 0.05, trim2);
  addFBox(ctx, ff, doorW - 0.24, 0.07, 0.05, 0, doorH * 0.34, out + 0.09, INK);
  addFBox(ctx, ff, 0.055, doorH * 0.62, 0.05, 0, doorH * 0.64, out + 0.09, INK);
  addFBox(ctx, ff, 0.06, 0.22, 0.08, doorW * 0.28, doorH * 0.46, out + 0.09, METAL);
  for (const sx of [-1, 1]) {
    addFBox(ctx, ff, 0.2, doorH + 0.15, 0.24, sx * (doorW / 2 + 0.1), (doorH + 0.15) / 2, out, trim);
  }
  const arch = new THREE.CylinderGeometry(archR, archR, 0.2, 12, 1, false, -Math.PI / 2, Math.PI);
  arch.rotateX(-Math.PI / 2);
  addFGeo(ctx, ff, arch, 0, doorH + 0.05, out + 0.02, trim2);
  const fan = new THREE.CylinderGeometry(archR - 0.16, archR - 0.16, 0.05, 12, 1, false, -Math.PI / 2, Math.PI);
  fan.rotateX(-Math.PI / 2);
  addFGeo(ctx, ff, fan, 0, doorH + 0.08, out + 0.15, GLOW_GLASS, ctx.accent);
  addFBox(ctx, ff, 0.16, 0.3, 0.16, 0, doorH + archR * 0.5, out + 0.16, trim);
  const archTop = doorH + archR + 0.05;
  for (let k = 0; k < 2; k++) {
    const cyc = archTop + 0.42 + k * 0.34;
    const cw2 = doorW + 1.0 - k * 0.32;
    for (const sx of [-1, 1]) {
      const bar = new THREE.BoxGeometry(cw2 * 0.56, 0.11, 0.1);
      bar.rotateZ(sx * 0.5);
      addFGeo(ctx, ff, bar, sx * cw2 * 0.25, cyc, 0.05, k === 0 ? trim2 : trim);
    }
  }
}

function buildCivic(ctx: BuildCtx): void {
  const { b, variant, fh, floors, trim, trim2, roofC } = ctx;
  const hx = b.w / 2;
  const hz = b.d / 2;
  const ff = frameOf(b.x, b.z, b.w, b.d, ctx.front);
  const span = ff.span;
  addTier(ctx, { w: b.w, d: b.d, y0: 0, h: b.h, floors });

  // Plinth + front steps (stay within 0.4m of footprint).
  const plinthH = 0.36;
  addBox(ctx, b.w + 0.24, plinthH, b.d + 0.24, 0, plinthH / 2, 0, STONE);
  addFBox(ctx, ff, span * 0.52, plinthH, 0.28, 0, plinthH / 2, 0.03, trim2);
  addFBox(ctx, ff, span * 0.62, 0.24, 0.28, 0, 0.12, 0.16, trim2);
  addFBox(ctx, ff, span * 0.72, 0.12, 0.28, 0, 0.06, 0.26, trim2);

  // Four entrance columns framing the portico.
  const friezeY = b.h - 0.22;
  const colTop = b.h - 0.42;
  const colH = Math.max(1.2, colTop - plinthH);
  const colR = clamp(span * 0.022, 0.12, 0.17);
  const colXs = [-0.21, -0.14, 0.14, 0.21].map((k) => k * span);
  for (const lx of colXs) {
    const g = new THREE.CylinderGeometry(colR * 0.86, colR, colH, 10);
    addFGeo(ctx, ff, g, lx, plinthH + colH / 2, 0.16, trim);
    addFBox(ctx, ff, colR * 2.5, 0.12, colR * 2.5, lx, plinthH + 0.06, 0.16, trim2);
    addFBox(ctx, ff, colR * 2.7, 0.14, colR * 2.7, lx, plinthH + colH - 0.02, 0.16, trim2);
  }

  // Tall arched windows on the front facade only (2 flanking the portico + a
  // narrower one above the entrance on wider lots); side/back walls stay blank stone.
  const winW = clamp(span * 0.15, 0.9, 1.2);
  const winH = clamp(fh * 1.25, 3.5, 4.4);
  const winBottom = plinthH + 0.42;
  const winLx = Math.max(span / 2 - 0.3 - (winW / 2 + 0.2), winW / 2 + 0.45);
  const glassWarm = variant % 3 === 0 ? GLOW_OCHRE : GLOW_GLASS;
  addArchedWindow(ctx, ff, -winLx, winBottom, winW, winH, trim2, glassWarm);
  addArchedWindow(ctx, ff, winLx, winBottom, winW, winH, trim2, glassWarm);
  const doorH = clamp(Math.min(fh, b.h * 0.6) - 0.5, 2.0, 2.6);
  if (span >= 7.6 || variant % 2 === 0) {
    const cW = clamp(span * 0.13, 0.85, 1.05);
    const cH = clamp(fh * 0.8, 2.3, 3.0);
    const cBottom = doorH + 0.85;
    if (cBottom + cH + 0.45 < friezeY) {
      addArchedWindow(ctx, ff, 0, cBottom, cW, cH, trim2, glassWarm === GLOW_OCHRE ? GLOW_GLASS : glassWarm);
    }
  }

  // Sparse pilasters on the back + side faces, otherwise blank stone.
  const perpSides = PERP[ctx.front];
  for (const side of [OPP[ctx.front], perpSides[0], perpSides[1]] as const) {
    const sf = frameOf(b.x, b.z, b.w, b.d, side);
    const off = clamp(sf.span * 0.22, 1.2, 2.0);
    for (const k of [-1, 1]) addPilaster(ctx, sf, k * off, plinthH, friezeY - 0.14, 0.26, trim, 0.14);
  }

  // Frieze + cornice.
  addBox(ctx, b.w + 0.24, 0.28, b.d + 0.24, 0, friezeY, 0, trim);
  addBox(ctx, b.w + 0.44, 0.2, b.d + 0.44, 0, b.h + 0.02, 0, trim);
  addRoofSlab(ctx, b.x, b.z, b.w + 0.2, b.d + 0.2, b.h + 0.12, roofC);

  // Pediment or shallow dome/cupola.
  const dome = variant % 2 === 1;
  if (!dome) {
    const pedW = span * 0.92;
    const rise = clamp(Math.min(hx, hz) * 0.34, 0.75, 1.3);
    const pedDepth = 0.6;
    const g = triPrismGeo(-pedW / 2, pedW / 2, 0, rise, pedDepth);
    addFGeo(ctx, ff, g, 0, b.h + 0.12, -pedDepth / 2, trim);
    const med = new THREE.CylinderGeometry(rise * 0.34, rise * 0.34, 0.08, 12);
    med.rotateX(Math.PI / 2);
    addFGeo(ctx, ff, med, 0, b.h + 0.12 + rise * 0.36, 0.03, trim2);
  } else {
    const drumR = clamp(Math.min(hx, hz) * 0.4, 0.95, 1.7);
    const drumH = clamp(fh * 0.42, 0.7, 1.25);
    const baseY = b.h + 0.12;
    addCylC(ctx, b.x, b.z, drumR * 1.12, drumR * 1.16, 0.14, 0, baseY + 0.07, 0, trim2, 14);
    addCylC(ctx, b.x, b.z, drumR, drumR, drumH, 0, baseY + 0.14 + drumH / 2, 0, trim, 14);
    addCylC(ctx, b.x, b.z, drumR * 1.08, drumR * 1.08, 0.12, 0, baseY + 0.14 + drumH, 0, trim2, 14);
    const domeBase = baseY + 0.2 + drumH;
    addDomeC(ctx, b.x, b.z, drumR * 0.98, domeBase, trim2, 0.82);
    const domeTop = domeBase + drumR * 0.98 * 0.82;
    addCylC(ctx, b.x, b.z, 0.04, 0.09, 0.45, 0, domeTop + 0.2, 0, METAL, 6);
    addBall(ctx, 0.13, 0, domeTop + 0.5, 0, trim);
  }

  // Corner urns on the cornice.
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const ux = sx * (hx - 0.12);
      const uz = sz * (hz - 0.12);
      addBox(ctx, 0.3, 0.34, 0.3, ux, b.h + 0.29, uz, trim2);
      addCylC(ctx, b.x, b.z, 0.02, 0.17, 0.3, ux, b.h + 0.61, uz, trim2, 8);
    }
  }

  // Main door + lit transom.
  addDoor(ctx, ff, 0, 1.05, doorH, GLASS, 0.14);
  addFGlowBox(ctx, ff, 0.8, 0.2, 0.05, 0, doorH + 0.27, 0.15, ctx.glow);
}

function buildLoft(ctx: BuildCtx): void {
  const { b, rng, variant, fh, floors, baysW, baysD, trim, trim2, roofC } = ctx;
  const hx = b.w / 2;
  const hz = b.d / 2;
  const ff = frameOf(b.x, b.z, b.w, b.d, ctx.front);
  const span = ff.span;
  addTier(ctx, { w: b.w, d: b.d, y0: 0, h: b.h, floors });
  addPlinth(ctx, 0.42, 0.08, STONE);
  addBox(ctx, b.w + 0.24, 0.26, b.d + 0.24, 0, b.h - 0.1, 0, trim);

  // Brick pilasters at bay lines on the front.
  const pilN = clamp(Math.round(span / 1.7), 3, 5);
  const pilGap = (span - 0.36) / (pilN - 1);
  const pilX = (i: number) => -span / 2 + 0.18 + i * pilGap;
  const pilH = Math.max(0.8, b.h - 0.42 - 0.25);
  for (let i = 0; i < pilN; i++) {
    addFBox(ctx, ff, 0.36, pilH, 0.16, pilX(i), 0.42 + pilH / 2, 0.04, trim2);
  }
  const gaps = pilN - 1;
  const doorBay = Math.floor(rng() * gaps);
  const doorLx = pilX(doorBay) + pilGap / 2;
  let feBay = (doorBay + 1) % gaps;
  if (feBay === doorBay) feBay = (feBay + 1) % gaps;
  const feLx = pilX(feBay) + pilGap / 2;

  // 1–2 big factory-grid windows on selected front upper floors: one above the
  // fire-escape bay + occasionally a second in another bay; blank brick elsewhere.
  const gWinH = Math.min(fh * 0.6, 2.0);
  const gWinW = Math.min(pilGap * 0.56, 1.35);
  const upperCount = Math.max(0, floors - 1);
  const frontPicks = pickSome(
    rng,
    Array.from({ length: upperCount }, (_, k) => k + 1),
    upperCount >= 2 && gaps >= 3 && rng() < 0.65 ? 2 : 1,
  );
  const winBays = [feBay];
  if (frontPicks.length > 1) {
    let b2 = (feBay + 1) % gaps;
    if (b2 === feBay) b2 = (b2 + 1) % gaps;
    winBays.push(b2);
  }
  for (let i = 0; i < frontPicks.length; i++) {
    const f = frontPicks[i]!;
    const bay = winBays[i] ?? feBay;
    addPaneWindow(
      ctx,
      ff,
      pilX(bay) + pilGap / 2,
      f * fh + fh * 0.5,
      gWinW,
      gWinH,
      3,
      3,
      trim2,
      i === 0 && variant % 3 === 0 ? GLOW_OCHRE : GLOW_GLASS,
    );
  }

  // Brick pilasters + a service door on one side, and at most one factory window
  // directly above the service door; back + other side stay blank brick.
  const svcSide = PERP[ctx.front][variant & 1]!;
  let svcFrame: Frame | null = null;
  let svcBayW = 0;
  for (const side of [OPP[ctx.front], PERP[ctx.front][0], PERP[ctx.front][1]] as const) {
    const sf = frameOf(b.x, b.z, b.w, b.d, side);
    const sBays = side === 'pz' || side === 'nz' ? baysW : baysD;
    const bayW = sf.span / sBays;
    for (let k = 0; k <= sBays; k++) {
      addFBox(ctx, sf, 0.34, pilH, 0.15, -sf.span / 2 + k * bayW, 0.42 + pilH / 2, 0.04, trim2);
    }
    if (side === svcSide) {
      const lx = -sf.span / 2 + 0.5 * bayW;
      const sdW = Math.min(bayW - 0.55, 1.3);
      const sdH = clamp(fh * 0.72, 1.8, 2.3);
      addDoor(ctx, sf, lx, sdW, sdH, GLASS, 0.08);
      for (let k = 0; k < 2; k++) {
        addFBox(ctx, sf, sdW * 0.86, 0.05, 0.06, lx, sdH * (0.34 + k * 0.3), 0.19, METAL);
      }
      addFBox(ctx, sf, sdW + 0.36, 0.2, 0.2, lx, sdH + 0.22, 0.07, trim);
      addFGlowBox(ctx, sf, sdW * 0.6, 0.07, 0.06, lx, sdH + 0.1, 0.11, ctx.glow);
      svcFrame = sf;
      svcBayW = bayW;
    }
  }
  if (svcFrame && floors >= 2) {
    const lx = -svcFrame.span / 2 + 0.5 * svcBayW;
    const sw = Math.min(svcBayW - 0.55, 1.3);
    addPaneWindow(ctx, svcFrame, lx, fh + fh * 0.5, sw, gWinH, 3, 3, trim2, GLOW_GLASS);
  }

  // Roll-up loading door + slats + lintel beam.
  const doorW = clamp(pilGap - 0.5, 1.1, Math.min(2.2, pilGap - 0.3));
  const doorH = clamp(fh * 0.8, 1.9, 2.45);
  addDoor(ctx, ff, doorLx, doorW, doorH, GLASS, 0.1);
  for (let k = 0; k < 3; k++) {
    const sy = doorH * (0.3 + k * 0.24);
    if (sy < doorH - 0.15) addFBox(ctx, ff, doorW * 0.86, 0.05, 0.06, doorLx, sy, 0.21, METAL);
  }
  addFBox(ctx, ff, doorW + 0.4, 0.22, 0.22, doorLx, doorH + 0.2, 0.08, trim2);

  // Roof: shallow gable with ridge skylight, or flat with monitor + skylights.
  const longX = b.w >= b.d;
  const longLen = longX ? b.w : b.d;
  const shortLen = longX ? b.d : b.w;
  const shortHalf = shortLen / 2;
  const gable = variant % 2 === 0;
  let rise = 0;
  if (gable) {
    rise = clamp(shortHalf * 0.32, 0.65, 1.1);
    const ridgeY = b.h + rise;
    const g = triPrismGeo(-shortHalf, shortHalf, 0, rise, longLen + 0.24);
    if (longX) g.rotateY(Math.PI / 2);
    g.translate(b.x, b.h, b.z);
    ctx.detail.push(paint(g, roofC));
    if (longX) {
      addBox(ctx, longLen * 0.56, 0.16, 0.36, 0, ridgeY + 0.07, 0, GLOW_GLASS, 0, ctx.accent);
      addBox(ctx, longLen * 0.6, 0.07, 0.48, 0, ridgeY + 0.17, 0, trim);
    } else {
      addBox(ctx, 0.36, 0.16, longLen * 0.56, 0, ridgeY + 0.07, 0, GLOW_GLASS, 0, ctx.accent);
      addBox(ctx, 0.48, 0.07, longLen * 0.6, 0, ridgeY + 0.17, 0, trim);
    }
  } else {
    addRoofSlab(ctx, b.x, b.z, b.w, b.d, b.h, roofC);
    const ml = longLen * 0.56;
    const mw = Math.min(1.2, shortLen * 0.34);
    const mh = 0.56;
    if (longX) {
      addBox(ctx, ml, mh, mw, 0, b.h + 0.02 + mh / 2, 0, trim2);
      addBox(ctx, ml + 0.14, 0.1, mw + 0.18, 0, b.h + 0.02 + mh + 0.05, 0, roofC);
      addBox(ctx, ml * 0.9, mh * 0.54, 0.06, 0, b.h + 0.02 + mh / 2, mw / 2 + 0.02, GLOW_GLASS, 0, ctx.accent);
      addBox(ctx, ml * 0.9, mh * 0.54, 0.06, 0, b.h + 0.02 + mh / 2, -mw / 2 - 0.02, GLOW_GLASS, 0, ctx.accent);
    } else {
      addBox(ctx, mw, mh, ml, 0, b.h + 0.02 + mh / 2, 0, trim2);
      addBox(ctx, mw + 0.18, 0.1, ml + 0.14, 0, b.h + 0.02 + mh + 0.05, 0, roofC);
      addBox(ctx, 0.06, mh * 0.54, ml * 0.9, mw / 2 + 0.02, b.h + 0.02 + mh / 2, 0, GLOW_GLASS, 0, ctx.accent);
      addBox(ctx, 0.06, mh * 0.54, ml * 0.9, -mw / 2 - 0.02, b.h + 0.02 + mh / 2, 0, GLOW_GLASS, 0, ctx.accent);
    }
    const skSide = rng() < 0.5 ? -1 : 1;
    if (longX) {
      addBox(
        ctx,
        Math.min(1.1, longLen * 0.22),
        0.1,
        Math.min(0.7, shortLen * 0.2),
        longLen * 0.3 * skSide,
        b.h + 0.07,
        shortLen * 0.3 * skSide,
        GLOW_GLASS,
        0,
        ctx.accent,
      );
    } else {
      addBox(
        ctx,
        Math.min(0.7, shortLen * 0.2),
        0.1,
        Math.min(1.1, longLen * 0.22),
        shortLen * 0.3 * skSide,
        b.h + 0.07,
        longLen * 0.3 * skSide,
        GLOW_GLASS,
        0,
        ctx.accent,
      );
    }
  }

  // External fire-escape: landings, rails, drop ladder.
  const feFloors: number[] = [];
  for (let f = 1; f < floors && feFloors.length < 4; f++) feFloors.push(f);
  const landW = Math.max(0.7, Math.min(pilGap - 0.2, 1.0));
  for (const f of feFloors) {
    const ly = f * fh + 0.03;
    addFBox(ctx, ff, landW, 0.06, 0.28, feLx, ly, 0.16, INK);
    addFBox(ctx, ff, landW, 0.045, 0.045, feLx, ly + 0.56, 0.29, INK);
    for (const sx of [-1, 1]) {
      addFBox(ctx, ff, 0.04, 0.52, 0.04, feLx + sx * (landW / 2 - 0.04), ly + 0.3, 0.29, INK);
    }
  }
  if (feFloors.length) {
    const lTop = feFloors[feFloors.length - 1]! * fh + 0.6;
    const lBot = 0.85;
    const railH = Math.max(1, lTop - lBot);
    const rungLx = feLx + landW * 0.28;
    for (const sx of [-1, 1]) {
      addFBox(ctx, ff, 0.035, railH, 0.035, rungLx + sx * 0.18, lBot + railH / 2, 0.245, INK);
    }
    const rungs = Math.max(1, Math.floor(railH / 0.36));
    for (let r = 0; r <= rungs; r++) {
      const ry = lBot + 0.15 + (r * (railH - 0.3)) / rungs;
      addFBox(ctx, ff, 0.39, 0.03, 0.03, rungLx, ry, 0.245, INK);
    }
  }

  // Back fire-escape landings + drop ladder.
  {
    const bf = frameOf(b.x, b.z, b.w, b.d, OPP[ctx.front]);
    const bBays = OPP[ctx.front] === 'pz' || OPP[ctx.front] === 'nz' ? baysW : baysD;
    const bBayW = bf.span / bBays;
    const blx = -bf.span / 2 + ((variant % bBays) + 0.5) * bBayW;
    const bLandW = Math.max(0.7, Math.min(bBayW - 0.35, 0.95));
    const bFloors = feFloors.slice(0, 3);
    for (const f of bFloors) {
      const ly = f * fh + 0.03;
      addFBox(ctx, bf, bLandW, 0.06, 0.26, blx, ly, 0.16, INK);
      addFBox(ctx, bf, bLandW, 0.045, 0.045, blx, ly + 0.56, 0.28, INK);
      for (const sx of [-1, 1]) {
        addFBox(ctx, bf, 0.04, 0.52, 0.04, blx + sx * (bLandW / 2 - 0.04), ly + 0.3, 0.28, INK);
      }
    }
    if (bFloors.length) {
      const lTop = bFloors[bFloors.length - 1]! * fh + 0.6;
      const lBot = 0.85;
      const railH = Math.max(1, lTop - lBot);
      const rlx = blx + bLandW * 0.28;
      for (const sx of [-1, 1]) {
        addFBox(ctx, bf, 0.035, railH, 0.035, rlx + sx * 0.18, lBot + railH / 2, 0.235, INK);
      }
      const rungs = Math.max(1, Math.floor(railH / 0.4));
      for (let r = 0; r <= rungs; r++) {
        addFBox(ctx, bf, 0.39, 0.03, 0.03, rlx, lBot + 0.15 + (r * (railH - 0.3)) / rungs, 0.235, INK);
      }
    }
  }

  // Painted wall sign high above the door bay.
  const signW = Math.min(pilGap - 0.25, 2.1);
  const signH = 0.58;
  const signY = clamp(b.h - 1.15, 3.3, b.h - 0.6);
  addFBox(ctx, ff, signW, signH, 0.08, doorLx, signY, 0.07, trim2);
  addFBox(ctx, ff, signW - 0.22, signH - 0.2, 0.05, doorLx, signY, 0.115, CREAM);

  // Rooftop water tank.
  const tR = clamp(Math.min(hx, hz) * 0.24, 0.36, 0.6);
  const tx = (rng() < 0.5 ? -1 : 1) * Math.max(0, hx - tR - 0.3);
  const tz = (rng() < 0.5 ? -1 : 1) * Math.max(0, hz - tR - 0.3);
  const legBot = gable ? b.h + rise * 0.15 : b.h + 0.02;
  const legH = 0.68;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addBox(ctx, 0.08, legH, 0.08, tx + sx * tR * 0.6, legBot + legH / 2, tz + sz * tR * 0.6, INK);
    }
  }
  addBox(ctx, tR * 2 + 0.16, 0.1, tR * 2 + 0.16, tx, legBot + legH + 0.05, tz, trim2);
  const tankH = 1.05 + rng() * 0.25;
  const tankColor = variant % 3 === 0 ? RUST : variant % 3 === 1 ? ROOF_WARM : METAL;
  addCylC(ctx, b.x, b.z, tR, tR, tankH, tx, legBot + legH + 0.1 + tankH / 2, tz, tankColor, 12);
  addCylC(ctx, b.x, b.z, 0.04, tR * 1.12, 0.38, tx, legBot + legH + 0.1 + tankH + 0.19, tz, ROOF, 12);
}

function addMossClump(ctx: BuildCtx, frame: Frame, lx: number, y: number, r: number, color: RGB): void {
  const g = new THREE.SphereGeometry(r, 6, 4);
  g.scale(1.5, 0.85, 0.4);
  addFGeo(ctx, frame, g, lx, y, 0.05, color);
}

/** Wavy climbing vine with clusters of leaves hugging the facade. */
function addVineRun(ctx: BuildCtx, frame: Frame, lx: number, baseY: number, height: number, rng: () => number): void {
  const segs = Math.max(3, Math.round(height / 0.6));
  const segH = height / segs;
  let x = lx;
  for (let i = 0; i < segs; i++) {
    const y = baseY + (i + 0.5) * segH;
    x = clamp(x + (rng() - 0.5) * 0.2, -frame.span / 2 + 0.14, frame.span / 2 - 0.14);
    const stem = new THREE.BoxGeometry(0.036, segH + 0.09, 0.03);
    stem.rotateZ((rng() - 0.5) * 0.45);
    addFGeo(ctx, frame, stem, x, y, 0.052, MOSS_DARK);
    const leaves = 1 + Math.floor(rng() * 2);
    for (let k = 0; k < leaves; k++) {
      const side = rng() < 0.5 ? -1 : 1;
      const cr = rng();
      addMossClump(
        ctx,
        frame,
        x + side * (0.1 + rng() * 0.2),
        y + (rng() - 0.5) * segH * 0.7,
        0.1 + rng() * 0.11,
        cr < 0.28 ? MOSS_LIGHT : cr < 0.62 ? MOSS : MOSS_DARK,
      );
    }
  }
}

/** Scattered masonry chunks, scattered bricks and ground glass slivers. */
function addRubble(ctx: BuildCtx, frame: Frame, lx: number, rng: () => number): void {
  const n = 3 + Math.floor(rng() * 3);
  for (let i = 0; i < n; i++) {
    const bw = 0.12 + rng() * 0.26;
    const bh = 0.07 + rng() * 0.17;
    const bd = 0.12 + rng() * 0.22;
    const g = new THREE.BoxGeometry(bw, bh, bd);
    g.rotateX((rng() - 0.5) * 0.7);
    g.rotateY(rng() * Math.PI * 2);
    g.rotateZ((rng() - 0.5) * 0.8);
    const col = i % 3 === 0 ? STONE : i % 3 === 1 ? BRICK_DARK : METAL_DARK;
    addFGeo(ctx, frame, g, lx + (rng() - 0.5) * 1.3, bh * 0.45 + 0.02, 0.22 + rng() * 0.55, col);
  }
  for (let i = 0; i < 2; i++) {
    const g = new THREE.ConeGeometry(0.04 + rng() * 0.03, 0.12 + rng() * 0.12, 4);
    g.rotateZ(Math.PI / 2 + (rng() - 0.5) * 0.9);
    g.rotateY(rng() * Math.PI * 2);
    addFGeo(ctx, frame, g, lx + (rng() - 0.5) * 1.1, 0.06, 0.5 + rng() * 0.5, SHARD, ctx.accent);
  }
}

/** Per-building abandoned dressing: base moss, climbing vines, ground debris and glass. */
function addAbandonedDressing(ctx: BuildCtx): void {
  const b = ctx.b;
  const seed =
    Math.imul(Math.round(b.x * 733 + 17), 1274126177) ^
    Math.imul(Math.round(b.z * 419 + 53), 2654435761) ^
    Math.round(b.tone * 0xffff) ^
    ctx.variant;
  const rng = makeRng((seed >>> 0) || 0x9e3779b9);

  const front = frameOf(b.x, b.z, b.w, b.d, ctx.front);
  const back = frameOf(b.x, b.z, b.w, b.d, OPP[ctx.front]);
  const sides = PERP[ctx.front].map((s) => frameOf(b.x, b.z, b.w, b.d, s));
  const street = [front, ...sides];

  // Ground-level moss colonies along the street-facing walls.
  for (const f of street) {
    const count = 2 + Math.floor(rng() * 3);
    for (let i = 0; i < count; i++) {
      const lx = (rng() - 0.5) * (f.span - 0.9);
      const r = 0.2 + rng() * 0.36;
      const y = 0.14 + rng() * 0.55;
      const cr = rng();
      addMossClump(ctx, f, lx, y, r, cr < 0.25 ? MOSS_LIGHT : cr < 0.62 ? MOSS : MOSS_DARK);
      if (rng() < 0.55) addMossClump(ctx, f, lx + (rng() - 0.5) * 0.6, y + rng() * 0.55, r * 0.65, MOSS_DARK);
      if (rng() < 0.3) addMossClump(ctx, f, lx + (rng() - 0.5) * 0.6, 0.1 + rng() * 0.2, r * 0.75, MOSS);
    }
  }

  // Creeping ivy climbing corners and lower facades.
  const vineRuns = 1 + Math.floor(rng() * 3);
  for (let i = 0; i < vineRuns; i++) {
    const f = street[Math.floor(rng() * street.length)]!;
    const edge = rng() < 0.5 ? -1 : 1;
    const lx = edge * (f.span / 2 - 0.25 - rng() * Math.min(1.4, f.span * 0.25));
    const height = Math.min(b.h - 0.5, 1.9 + rng() * 4.2);
    if (height > 1) addVineRun(ctx, f, lx, 0.04, height, rng);
  }
  if (rng() < 0.7) {
    const f = rng() < 0.5 ? back : street[Math.floor(rng() * street.length)]!;
    const lx = (rng() - 0.5) * (f.span - 1.2);
    addVineRun(ctx, f, lx, 0.04, 1.1 + rng() * 1.6, rng);
  }

  // Rubble, broken masonry and glass slivers near doors and wall bases.
  const rubbleFrames = [front, sides[rng() < 0.5 ? 0 : 1]!];
  for (const f of rubbleFrames) {
    const lx = (rng() - 0.5) * Math.max(0, f.span - 2.4);
    addRubble(ctx, f, lx, rng);
    if (rng() < 0.45) addRubble(ctx, f, -lx * 0.7 + (rng() - 0.5) * 1.2, rng);
  }

  // Occasional fallen parapet chunk.
  if (rng() < 0.5) {
    const f = street[Math.floor(rng() * street.length)]!;
    const chunk = new THREE.BoxGeometry(0.4 + rng() * 0.5, 0.16 + rng() * 0.2, 0.3 + rng() * 0.3);
    chunk.rotateX((rng() - 0.5) * 0.4);
    chunk.rotateZ((rng() - 0.5) * 0.5);
    addFGeo(ctx, f, chunk, (rng() - 0.5) * Math.max(0, f.span - 2), 0.11, 0.5 + rng() * 0.5, STONE);
  }
}

const BUILDERS: Record<BuildingStyle, (ctx: BuildCtx) => void> = {
  tower: buildTower,
  office: buildOffice,
  apartment: buildApartment,
  industrial: buildIndustrial,
  shop: buildShop,
  deco: buildDeco,
  civic: buildCivic,
  loft: buildLoft,
};

// ------------------------------------------------------------------ deterministic layout helpers

const BLOCK_LINES = [-51, -17, 17, 51];

function nearestBlockLine(v: number): number {
  let best = BLOCK_LINES[0]!;
  let bd = Math.abs(v - best);
  for (let i = 1; i < BLOCK_LINES.length; i++) {
    const c = BLOCK_LINES[i]!;
    const dd = Math.abs(v - c);
    if (dd < bd) {
      bd = dd;
      best = c;
    }
  }
  return best;
}

/** Facade side facing the nearest street, alternating by variant on corner lots. */
function pickFront(b: CityBuilding, variant: number): Side {
  const dx = b.x - nearestBlockLine(b.x);
  const dz = b.z - nearestBlockLine(b.z);
  const ax = Math.abs(dx);
  const az = Math.abs(dz);
  if (ax > az + 0.25) return dx >= 0 ? 'px' : 'nx';
  if (az > ax + 0.25) return dz >= 0 ? 'pz' : 'nz';
  const useX = ((variant + (dx >= 0 ? 1 : 0) + (dz >= 0 ? 2 : 0)) & 1) === 0;
  if (useX) return dx >= 0 ? 'px' : 'nx';
  return dz >= 0 ? 'pz' : 'nz';
}

// ------------------------------------------------------------------ module entry

export function createBuildings(scene: THREE.Scene): BuildingsHandle {
  const facades = createFacadeTextures();
  const textures: THREE.Texture[] = [];
  const materials: THREE.Material[] = [];
  const geometries: THREE.BufferGeometry[] = [];
  const meshes: THREE.Mesh[] = [];

  for (const s of STYLES) {
    const tex = facades[s];
    if (!tex) continue;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    textures.push(tex);
  }

  const wallBuckets: Record<BuildingStyle, THREE.BufferGeometry[]> = {
    tower: [],
    office: [],
    apartment: [],
    industrial: [],
    shop: [],
    deco: [],
    civic: [],
    loft: [],
  };
  const detailGeos: THREE.BufferGeometry[] = [];
  const accentGeos: THREE.BufferGeometry[] = [];

  BUILDINGS.forEach((b, i) => {
    const seed =
      ((i + 1) * 2654435761) ^
      Math.imul(Math.round(b.x * 37), 374761393) ^
      Math.imul(Math.round(b.z * 53), 668265263) ^
      Math.round(b.tone * 0xffff);
    const rng = makeRng(seed);
    const style: BuildingStyle = wallBuckets[b.style] ? b.style : 'office';
    // Accept either an integer variant index or the float seed in [0, 1).
    const rawVariant = b.variant ?? 0;
    const variant =
      Number.isInteger(rawVariant) && rawVariant >= 0
        ? rawVariant
        : Math.floor((((rawVariant % 1) + 1) % 1) * 1000003);
    const floors = Math.max(1, Math.round(b.floors ?? Math.max(1, b.h / 3)));
    const baysW = Math.max(1, Math.round(b.baysW ?? Math.max(2, Math.round(b.w / 2))));
    const baysD = Math.max(1, Math.round(b.baysD ?? Math.max(2, Math.round(b.d / 2))));
    const fh = b.h / floors;
    const trims = TRIMS[style];
    const trim = trims[variant % trims.length]!;
    const trim2 = trims[(variant + 1) % trims.length]!;
    const roofC = rng() < 0.45 ? ROOF_WARM : ROOF;
    const glow = GLOWS[(variant + i) % GLOWS.length]!;
    const base = TINTS[style];
    const k = 0.9 + 0.16 * b.tone;
    const wallTint: RGB = [base[0] * k * (0.97 + 0.08 * b.tone), base[1] * k, base[2] * k * (1.03 - 0.08 * b.tone)];
    const ctx: BuildCtx = {
      b,
      rng,
      variant,
      floors,
      baysW,
      baysD,
      fh,
      front: pickFront(b, variant),
      trim,
      trim2,
      roofC,
      glow,
      landmark: Boolean(b.landmark),
      wallTint,
      detail: detailGeos,
      accent: accentGeos,
      walls: wallBuckets[style],
    };
    BUILDERS[style](ctx);
    addAbandonedDressing(ctx);
  });

  // Wall meshes: one merged draw call per style (8 facade textures total).
  for (const s of STYLES) {
    const list = wallBuckets[s];
    if (!list.length) continue;
    const merged = mergeGeometries(list, false);
    for (const g of list) g.dispose();
    if (!merged) continue;
    const tex = facades[s];
    const spec = STYLE_MATERIAL[s];
    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      emissiveMap: tex,
      emissive: new THREE.Color(1.0, 0.97, 0.93),
      emissiveIntensity: spec.emissive,
      color: spec.color,
      roughness: spec.roughness,
      metalness: spec.metalness,
      envMapIntensity: 0.55,
      vertexColors: true,
      fog: true,
    });
    materials.push(mat);
    geometries.push(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    meshes.push(mesh);
    scene.add(mesh);
  }

  // All trim / roof / prop geometry merged into one vertex-coloured mesh.
  if (detailGeos.length) {
    const merged = mergeGeometries(detailGeos, false);
    for (const g of detailGeos) g.dispose();
    if (merged) {
      const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: 0xffffff,
        emissiveIntensity: 0.1,
        vertexColors: true,
        roughness: 0.7,
        metalness: 0.12,
        envMapIntensity: 0.55,
        fog: true,
      });
      materials.push(mat);
      geometries.push(merged);
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      meshes.push(mesh);
      scene.add(mesh);
    }
  }

  // Small HDR accent details (signs, beacons, lit strips) in one mesh.
  if (accentGeos.length) {
    const merged = mergeGeometries(accentGeos, false);
    for (const g of accentGeos) g.dispose();
    if (merged) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true, fog: true });
      materials.push(mat);
      geometries.push(merged);
      const mesh = new THREE.Mesh(merged, mat);
      meshes.push(mesh);
      scene.add(mesh);
    }
  }

  let disposed = false;
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const m of meshes) scene.remove(m);
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      for (const t of new Set(textures)) t.dispose();
    },
  };
}
