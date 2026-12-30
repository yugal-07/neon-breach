import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BUILDINGS, type BuildingStyle, type CityBuilding } from './city';
import { createInkToonMaterial } from './cel';
import { WORLD } from './constants';
import { terrainHeight } from './terrain';
import { createFacadeTextures, createRoofTextures, getTextureTier } from './textures';
import { clamp, makeRng } from './utils';

/** Yields to the event loop without rAF so boot also completes in background tabs. */
const yieldToMain = (): Promise<void> => {
  const scheduler = (globalThis as typeof globalThis & { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (scheduler && typeof scheduler.yield === 'function') return scheduler.yield();
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
};

export interface BuildingsHandle {
  dispose(): void;
}

type RGB = readonly [number, number, number];
type Side = 'pz' | 'nz' | 'px' | 'nx';

const STYLES: BuildingStyle[] = ['tower', 'office', 'apartment', 'industrial', 'shop', 'deco', 'civic', 'loft'];
// Building trim is merged per spatial cell so frustum culling can reject whole neighbourhoods.
const DETAIL_CELL = 26;
const DETAIL_GRID = Math.ceil((WORLD.HALF * 2) / DETAIL_CELL);
const detailCellIndex = (x: number, z: number): number => {
  const cx = clamp(Math.floor((x + WORLD.HALF) / DETAIL_CELL), 0, DETAIL_GRID - 1);
  const cz = clamp(Math.floor((z + WORLD.HALF) / DETAIL_CELL), 0, DETAIL_GRID - 1);
  return cz * DETAIL_GRID + cx;
};

// Woodblock / sumi-e pigment palette in linear RGB (ink, indigo, washi, vermilion, gold, moss, teal).
const INK: RGB = [0.009, 0.008, 0.006];
const GLASS: RGB = [0.03, 0.09, 0.2];
const ROOF: RGB = [0.02, 0.04, 0.08];
const ROOF_WARM: RGB = [0.25, 0.13, 0.07];
const METAL: RGB = [0.3, 0.33, 0.37];
const METAL_DARK: RGB = [0.08, 0.1, 0.13];
const STONE: RGB = [0.55, 0.48, 0.36];
const CREAM: RGB = [0.86, 0.76, 0.55];
const RUST: RGB = [0.58, 0.05, 0.022];
const TEAL: RGB = [0.028, 0.24, 0.24];
const OCHRE: RGB = [0.58, 0.31, 0.05];
const BLUE: RGB = [0.055, 0.15, 0.33];
const OLIVE: RGB = [0.11, 0.2, 0.05];
const ROSE: RGB = [0.58, 0.22, 0.25];
const BRICK_DARK: RGB = [0.3, 0.06, 0.035];
// Abandoned-city decay palette: moss, sumi voids, weathered wood, paper-shard glints.
const MOSS: RGB = [0.063, 0.122, 0.022]; // ~#476228
const MOSS_DARK: RGB = [0.02, 0.042, 0.011]; // ~#253A1A
const MOSS_LIGHT: RGB = [0.2, 0.32, 0.05]; // ~#7C993C
const VOID: RGB = [0.012, 0.012, 0.012];
const WOOD: RGB = [0.38, 0.22, 0.1];
const WOOD_DARK: RGB = [0.16, 0.08, 0.04];
const SHARD: RGB = [0.62, 0.76, 0.72];

// Flat pigment accents for small lit details (signs, beacons, under-canopy strips); no HDR.
const GLOW_CREAM: RGB = [0.88, 0.79, 0.6];
const GLOW_OCHRE: RGB = [0.58, 0.31, 0.05];
const GLOW_TEAL: RGB = [0.1, 0.42, 0.4];
const GLOW_ROSE: RGB = [0.58, 0.22, 0.25];
const GLOW_BLUE: RGB = [0.055, 0.15, 0.33];
const GLOWS: RGB[] = [GLOW_CREAM, GLOW_OCHRE, GLOW_TEAL, GLOW_ROSE, GLOW_BLUE];
// Glazed indigo panes (accent mesh) so big windows sketch as painted woodblock glass.
const GLOW_GLASS: RGB = [0.12, 0.26, 0.42];
// Physically-scaled wall swatch tiles (textures have no windows; ~2.5 m per tile).
const WALL_TILE = 2.5;

const TRIMS: Record<BuildingStyle, RGB[]> = {
  tower: [RUST, WOOD_DARK, STONE, CREAM],
  office: [WOOD_DARK, WOOD, RUST, STONE],
  apartment: [WOOD_DARK, WOOD, CREAM, RUST],
  industrial: [WOOD_DARK, WOOD, STONE, RUST],
  shop: [WOOD_DARK, RUST, WOOD, CREAM],
  deco: [RUST, WOOD_DARK, OCHRE, STONE],
  civic: [RUST, WOOD_DARK, STONE, OCHRE],
  loft: [WOOD_DARK, WOOD, STONE, CREAM],
};

const TINTS: Record<BuildingStyle, RGB> = {
  tower: [1.02, 0.96, 0.9],
  office: [1.0, 0.97, 0.92],
  apartment: [1.04, 0.98, 0.9],
  industrial: [1.0, 0.94, 0.88],
  shop: [1.04, 0.95, 0.86],
  deco: [1.0, 0.96, 0.9],
  civic: [1.04, 1.0, 0.93],
  loft: [1.02, 0.98, 0.92],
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
  roof: THREE.BufferGeometry[];
  roofKind: 'tile' | 'thatch';
}

const THATCH_STYLES: ReadonlySet<BuildingStyle> = new Set(['shop', 'industrial']);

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
  if (getTextureTier() === 'phone') seg = Math.min(seg, 6);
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
  const phone = getTextureTier() === 'phone';
  const g = new THREE.SphereGeometry(r, phone ? 6 : 8, phone ? 4 : 5);
  g.translate(ctx.b.x + lx, y, ctx.b.z + lz);
  bucket.push(paint(g, color));
}

function addGlowSphere(ctx: BuildCtx, r: number, lx: number, y: number, lz: number, color: RGB): void {
  addBall(ctx, r, lx, y, lz, color, ctx.accent);
}

function addDomeC(ctx: BuildCtx, cx: number, cz: number, r: number, y: number, color: RGB, squashY = 0.82): void {
  const phone = getTextureTier() === 'phone';
  const g = new THREE.SphereGeometry(r, phone ? 8 : 10, phone ? 4 : 5, 0, Math.PI * 2, 0, Math.PI / 2);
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

function addDoor(ctx: BuildCtx, frame: Frame, lx: number, w: number, h: number, color: RGB = WOOD, out = 0.1): void {
  const decay = hash01(ctx.variant * 0.61 + lx * 2.71, h * 1.3 + ctx.b.x * 0.19, ctx.b.z * 0.29 + 2.4);
  // Ink reveal + timber jamb/lintel trim always frame the entrance.
  addFBox(ctx, frame, w + 0.28, h + 0.2, 0.09, lx, h / 2 + 0.04, out - 0.04, INK);
  addFBox(ctx, frame, w + 0.36, 0.12, 0.16, lx, h + 0.1, out + 0.01, ctx.trim);
  addFBox(ctx, frame, 0.11, h, 0.14, lx - w / 2 - 0.09, h / 2 + 0.01, out - 0.01, ctx.trim2);
  addFBox(ctx, frame, 0.11, h, 0.14, lx + w / 2 + 0.09, h / 2 + 0.01, out - 0.01, ctx.trim2);
  // Sliding track threshold.
  addFBox(ctx, frame, w + 0.1, 0.07, 0.16, lx, 0.04, out + 0.02, WOOD_DARK);

  const leafW = w / 2;
  const leaf = (px: number, paper: boolean): void => {
    addFBox(ctx, frame, leafW - 0.03, h - 0.06, 0.05, px, h / 2 + 0.03, out + 0.02, WOOD_DARK);
    if (paper) addFBox(ctx, frame, leafW - 0.2, h * 0.5, 0.04, px, h * 0.64, out + 0.055, GLOW_PAPER, 0, ctx.accent);
    else addFBox(ctx, frame, leafW - 0.2, h * 0.5, 0.04, px, h * 0.64, out + 0.055, VOID);
    addFBox(ctx, frame, leafW - 0.18, h * 0.3, 0.055, px, h * 0.2, out + 0.055, color);
    addFBox(ctx, frame, leafW - 0.2, 0.05, 0.04, px, h * 0.64, out + 0.08, INK);
    addFBox(ctx, frame, 0.05, h * 0.5, 0.04, px, h * 0.64, out + 0.08, INK);
    addFBox(ctx, frame, 0.07, 0.2, 0.06, px, h * 0.48, out + 0.09, INK);
  };

  if (decay < 0.5) {
    // Intact shoji sliding doors: timber kick panel + glowing washi upper leaves.
    leaf(lx - leafW / 2 + 0.01, true);
    leaf(lx + leafW / 2 - 0.01, true);
    return;
  }

  // Dark doorway cavity behind the sliding leaves.
  addFBox(ctx, frame, w, h, 0.06, lx, h / 2 + 0.02, out - 0.015, VOID);
  if (decay < 0.76) {
    // One leaf slid open, the other left across its half.
    const side = decay < 0.63 ? 1 : -1;
    leaf(lx + side * leafW / 2, decay > 0.62);
    addFBox(ctx, frame, leafW, h - 0.1, 0.045, lx - side * leafW * 0.5, h / 2, out - 0.005, WOOD_DARK);
  } else if (decay < 0.88) {
    // Boarded-up doorway with crooked planks.
    addBoardPlanks(ctx, frame, lx, h * 0.52, w * 1.04, h * 0.86, lx * 5.7 + ctx.variant * 3.1, 3);
  } else {
    // Broken leaf lying across the threshold.
    const g = new THREE.BoxGeometry(w * 0.44, 0.06, h * 0.7);
    g.rotateZ(0.13 * (hash01(lx, h, 9) < 0.5 ? -1 : 1));
    addFGeo(ctx, frame, g, lx + (hash01(lx, 3.1) - 0.5) * 0.35, 0.05, out + 0.55, WOOD_DARK);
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

// ------------------------------------------------------------------ Japanese architecture helpers

const PAPER: RGB = [0.76, 0.67, 0.47];
const GLOW_PAPER: RGB = [0.95, 0.83, 0.56];

/** Hipped roof geometry: rectangular eave base at y=0, ridge along the long axis. */
function hipRoofGeo(w: number, d: number, rise: number): THREE.BufferGeometry {
  const hw = w / 2;
  const hd = d / 2;
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const push = (p: number[]): number => {
    pos.push(p[0]!, p[1]!, p[2]!);
    nor.push(0, 1, 0);
    uv.push(p[0]! / w + 0.5, p[2]! / d + 0.5);
    return pos.length / 3 - 1;
  };
  const tri = (a: number[], b: number[], c: number[]): void => {
    const i0 = push(a);
    const i1 = push(b);
    const i2 = push(c);
    idx.push(i0, i1, i2);
  };
  const quad = (a: number[], b: number[], c: number[], e: number[]): void => {
    tri(a, b, c);
    tri(a, c, e);
  };
  if (w >= d) {
    const rx = (w - d) / 2;
    if (rx > 0.01) {
      quad([-hw, 0, hd], [hw, 0, hd], [rx, rise, 0], [-rx, rise, 0]);
      quad([hw, 0, -hd], [-hw, 0, -hd], [-rx, rise, 0], [rx, rise, 0]);
    } else {
      tri([-hw, 0, hd], [hw, 0, hd], [0, rise, 0]);
      tri([hw, 0, -hd], [-hw, 0, -hd], [0, rise, 0]);
    }
    tri([hw, 0, hd], [hw, 0, -hd], [rx, rise, 0]);
    tri([-hw, 0, -hd], [-hw, 0, hd], [-rx, rise, 0]);
  } else {
    const rz = (d - w) / 2;
    tri([-hw, 0, hd], [hw, 0, hd], [0, rise, rz]);
    tri([hw, 0, -hd], [-hw, 0, -hd], [0, rise, -rz]);
    quad([hw, 0, hd], [hw, 0, -hd], [0, rise, -rz], [0, rise, rz]);
    quad([-hw, 0, -hd], [-hw, 0, hd], [0, rise, rz], [0, rise, -rz]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
  g.setIndex(idx);
  return g;
}

/** Sweeping hipped tile roof with overhang, ink eave, ridge tiles and upturned corners. */
function addHipRoof(
  ctx: BuildCtx,
  cx: number,
  cz: number,
  w: number,
  d: number,
  y: number,
  color: RGB,
  opts: { over?: number; rise?: number; tips?: boolean } = {},
): void {
  const over = opts.over ?? 0.6;
  const rw = w + over * 2;
  const rd = d + over * 2;
  const rise = opts.rise ?? clamp(Math.min(rw, rd) * 0.34, 0.8, 3.6);
  const g = hipRoofGeo(rw, rd, rise);
  g.translate(cx, y, cz);
  ctx.roof.push(paint(g, color));
  addBoxC(ctx, cx, cz, rw + 0.1, 0.12, rd + 0.1, 0, y - 0.04, 0, INK);
  if (rw >= rd) {
    const rl = Math.max(0.3, rw - rd) + 0.4;
    addBoxC(ctx, cx, cz, rl, 0.18, 0.34, 0, y + rise + 0.04, 0, INK);
    for (const sx of [-1, 1]) addBoxC(ctx, cx, cz, 0.3, 0.4, 0.46, sx * rl * 0.5, y + rise + 0.1, 0, INK);
  } else {
    const rl = Math.max(0.3, rd - rw) + 0.4;
    addBoxC(ctx, cx, cz, 0.34, 0.18, rl, 0, y + rise + 0.04, 0, INK);
    for (const sz of [-1, 1]) addBoxC(ctx, cx, cz, 0.46, 0.4, 0.3, 0, y + rise + 0.1, sz * rl * 0.5, INK);
  }
  if (opts.tips !== false) {
    const cw = rw / 2 - 0.14;
    const cd = rd / 2 - 0.14;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const tip = new THREE.BoxGeometry(0.44, 0.11, 0.44);
        tip.rotateZ(sx * 0.36);
        tip.rotateX(-sz * 0.36);
        tip.translate(cx + sx * cw, y + 0.09, cz + sz * cd);
        ctx.detail.push(paint(tip, INK));
      }
    }
  }
}

/** Exposed timber posts and top/bottom beams on a facade face. */
function addFaceTimber(
  ctx: BuildCtx,
  frame: Frame,
  y0: number,
  y1: number,
  color: RGB,
  opts: { posts?: number; w?: number; top?: boolean; bottom?: boolean } = {},
): void {
  const h = y1 - y0;
  if (h < 0.3) return;
  const n = opts.posts ?? Math.max(2, Math.round(frame.span / 2.4) + 1);
  const pw = opts.w ?? 0.17;
  for (let i = 0; i < n; i++) {
    const lx = n === 1 ? 0 : -frame.span / 2 + 0.11 + (i / (n - 1)) * (frame.span - 0.22);
    addFBox(ctx, frame, pw, h, 0.13, lx, (y0 + y1) / 2, 0.045, color);
  }
  if (opts.bottom !== false) addFBox(ctx, frame, frame.span + 0.04, 0.2, 0.16, 0, y0 + 0.1, 0.05, color);
  if (opts.top !== false) addFBox(ctx, frame, frame.span + 0.04, 0.22, 0.17, 0, y1 - 0.11, 0.05, color);
}

/** Shoji paper window: timber frame, lit paper (accent) or torn dark interior, ink lattice. */
function addShoji(
  ctx: BuildCtx,
  frame: Frame,
  lx: number,
  cy: number,
  w: number,
  h: number,
  opts: { cols?: number; rows?: number; frame?: RGB } = {},
): void {
  const cols = opts.cols ?? 2;
  const rows = opts.rows ?? 3;
  const fc = opts.frame ?? INK;
  addFBox(ctx, frame, w + 0.26, h + 0.26, 0.08, lx, cy, 0.0, fc);
  const decay = windowDecay(ctx, lx, cy);
  if (decay < 0.6) {
    addFBox(ctx, frame, w, h, 0.05, lx, cy, 0.07, GLOW_PAPER, 0, ctx.accent);
  } else if (decay < 0.86) {
    addFBox(ctx, frame, w, h, 0.05, lx, cy, 0.07, PAPER);
  } else {
    addFBox(ctx, frame, w, h, 0.05, lx, cy, 0.07, VOID);
    const pw = w / cols;
    const ph = h / rows;
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        if (hash01(lx + c * 1.7, cy + r * 2.3, ctx.variant) < 0.5) continue;
        addFBox(ctx, frame, pw - 0.07, ph - 0.07, 0.04, lx - w / 2 + (c + 0.5) * pw, cy - h / 2 + (r + 0.5) * ph, 0.1, PAPER);
      }
    }
  }
  for (let c = 1; c < cols; c++) addFBox(ctx, frame, 0.055, h, 0.045, lx - w / 2 + (c / cols) * w, cy, 0.115, INK);
  for (let r = 1; r < rows; r++) addFBox(ctx, frame, w, 0.055, 0.045, lx, cy - h / 2 + (r / rows) * h, 0.115, INK);
  addFBox(ctx, frame, w + 0.36, 0.1, 0.18, lx, cy - h / 2 - 0.13, 0.07, fc);
  addFBox(ctx, frame, w + 0.32, 0.1, 0.15, lx, cy + h / 2 + 0.13, 0.06, fc);
}

/** Machiya koshi lattice: dark vertical slats over warm paper backing. */
function addKoshi(ctx: BuildCtx, frame: Frame, lx: number, cy: number, w: number, h: number, lit = true): void {
  addFBox(ctx, frame, w + 0.2, h + 0.2, 0.07, lx, cy, 0.0, INK);
  if (lit) addFBox(ctx, frame, w, h, 0.05, lx, cy, 0.065, GLOW_PAPER, 0, ctx.accent);
  else addFBox(ctx, frame, w, h, 0.05, lx, cy, 0.065, PAPER);
  const n = Math.max(4, Math.round(w / 0.26));
  for (let i = 1; i < n; i++) {
    addFBox(ctx, frame, 0.06, h, 0.06, lx - w / 2 + (i / n) * w, cy, 0.1, WOOD_DARK);
  }
  addFBox(ctx, frame, w, 0.09, 0.09, lx, cy + h * 0.3, 0.1, WOOD_DARK);
  addFBox(ctx, frame, w, 0.09, 0.09, lx, cy - h * 0.3, 0.1, WOOD_DARK);
  addFBox(ctx, frame, w + 0.34, 0.12, 0.2, lx, cy - h / 2 - 0.14, 0.07, WOOD_DARK);
  addFBox(ctx, frame, w + 0.3, 0.12, 0.16, lx, cy + h / 2 + 0.14, 0.06, WOOD_DARK);
}

/** Split shop curtain (noren) with cream crest discs. */
function addNoren(ctx: BuildCtx, frame: Frame, lx: number, y: number, w: number, color: RGB = BLUE, panels = 3): void {
  const h = 0.62;
  const pw = w / panels;
  addFBox(ctx, frame, w + 0.14, 0.06, 0.07, lx, y + 0.02, 0.2, WOOD_DARK);
  for (let i = 0; i < panels; i++) {
    const px = lx - w / 2 + (i + 0.5) * pw;
    addFBox(ctx, frame, pw - 0.04, h, 0.035, px, y - h / 2, 0.2, color);
    const r = Math.min(0.12, pw * 0.22);
    const disc = new THREE.CylinderGeometry(r, r, 0.02, 10);
    disc.rotateX(Math.PI / 2);
    addFGeo(ctx, frame, disc, px, y - h * 0.48, 0.225, CREAM);
  }
}

/** Hanging paper lantern on a timber bracket arm. */
function addPaperLantern(
  ctx: BuildCtx,
  frame: Frame,
  lx: number,
  y: number,
  r = 0.2,
  opts: { color?: RGB; lit?: boolean; arm?: boolean } = {},
): void {
  const col = opts.color ?? GLOW_PAPER;
  if (opts.arm !== false) {
    addFBox(ctx, frame, 0.06, 0.06, 0.36, lx, y + r * 1.45, 0.18, WOOD_DARK);
    addFBox(ctx, frame, 0.035, 0.28, 0.035, lx, y + r * 1.15, 0.34, INK);
  }
  const body = new THREE.CylinderGeometry(r * 0.8, r * 0.8, r * 1.9, 10);
  addFGeo(ctx, frame, body, lx, y, 0.34, col, opts.lit === false ? ctx.detail : ctx.accent);
  addFBox(ctx, frame, r * 1.1, 0.06, r * 1.1, lx, y + r * 1.0, 0.34, INK);
  addFBox(ctx, frame, r * 0.9, 0.06, r * 0.9, lx, y - r * 1.0, 0.34, INK);
  addFBox(ctx, frame, 0.04, 0.2, 0.04, lx, y - r * 1.18, 0.34, RUST);
}

/** Small tiled eave (hisashi) projecting over a doorway or storefront. */
function addHisashi(ctx: BuildCtx, frame: Frame, lx: number, y: number, w: number, depth = 0.85, color: RGB = ROOF): void {
  const g = new THREE.BoxGeometry(w, 0.12, depth);
  g.rotateX(0.24);
  addFGeo(ctx, frame, g, lx, y, depth * 0.42, color);
  addFBox(ctx, frame, w + 0.06, 0.1, 0.12, lx, y - 0.12, depth * 0.82, INK);
  addFBox(ctx, frame, w + 0.08, 0.1, 0.14, lx, y + 0.13, 0.06, WOOD_DARK);
}

/** Twisted straw rope (shimenawa) with zigzag paper streamers. */
function addShimenawa(ctx: BuildCtx, frame: Frame, lx: number, y: number, w: number): void {
  const g = new THREE.CylinderGeometry(0.09, 0.11, w, 8);
  g.rotateZ(Math.PI / 2);
  addFGeo(ctx, frame, g, lx, y, 0.2, CREAM);
  const n = Math.max(2, Math.round(w / 0.7));
  for (let i = 0; i < n; i++) {
    const sx = lx - w / 2 + ((i + 0.5) / n) * w;
    addFBox(ctx, frame, 0.14, 0.2, 0.03, sx, y - 0.26, 0.22, CREAM);
    addFBox(ctx, frame, 0.14, 0.2, 0.03, sx + 0.06, y - 0.45, 0.24, CREAM);
  }
}

/** Timber veranda deck along a facade with posts and low rail. */
function addEngawa(ctx: BuildCtx, frame: Frame, w: number, opts: { y?: number; depth?: number; color?: RGB } = {}): void {
  const y = opts.y ?? 0.42;
  const depth = opts.depth ?? 0.95;
  const col = opts.color ?? WOOD;
  addFBox(ctx, frame, w, 0.14, depth, 0, y, depth / 2 + 0.02, col);
  addFBox(ctx, frame, w, 0.2, 0.1, 0, y - 0.14, depth + 0.02, WOOD_DARK);
  const n = Math.max(2, Math.round(w / 1.8) + 1);
  for (let i = 0; i < n; i++) {
    const px = -w / 2 + 0.12 + (i / (n - 1)) * (w - 0.24);
    addFBox(ctx, frame, 0.13, y + 0.18, 0.13, px, (y + 0.18) / 2, depth - 0.08, WOOD_DARK);
  }
  addFBox(ctx, frame, w, 0.08, 0.08, 0, y + 0.62, depth - 0.08, WOOD_DARK);
}

/** Painted wooden signboard with abstract cream brush-stroke characters. */
function addSignBoard(ctx: BuildCtx, frame: Frame, lx: number, y: number, w: number, h: number, color: RGB = WOOD_DARK): void {
  addFBox(ctx, frame, w + 0.12, h + 0.12, 0.1, lx, y, 0.08, INK);
  addFBox(ctx, frame, w, h, 0.07, lx, y, 0.13, color);
  addFBox(ctx, frame, w * 0.8, h * 0.14, 0.03, lx, y + h * 0.26, 0.18, CREAM);
  addFBox(ctx, frame, w * 0.56, h * 0.12, 0.03, lx, y, 0.18, CREAM);
  addFBox(ctx, frame, w * 0.68, h * 0.12, 0.03, lx, y - h * 0.26, 0.18, CREAM);
}

// ------------------------------------------------------------------ style builders

/** Tower -> five-tier pagoda with sweeping eaves, vermilion frame and sōrin spire. */
function buildTower(ctx: BuildCtx): void {
  const { b, floors, roofC } = ctx;
  addPlinth(ctx, 0.55, 0.14, STONE);
  const tiers = clamp(Math.round(floors / 2), 3, 5);
  const th = (b.h - 0.5) / tiers;
  const shrink = 0.87;
  let w = b.w;
  let d = b.d;
  let y = 0.5;
  for (let i = 0; i < tiers; i++) {
    const last = i === tiers - 1;
    const hT = last ? b.h - y : th;
    addTier(ctx, { w, d, y0: y, h: hT, floors: Math.max(1, Math.round(hT / ctx.fh)), bands: false, quoins: false, pipes: false });
    for (const side of ['pz', 'nz', 'px', 'nx'] as const) {
      const fr = frameOf(b.x, b.z, w, d, side);
      addFaceTimber(ctx, fr, y + 0.02, y + hT, RUST, { posts: Math.max(2, Math.round(fr.span / 2.3) + 1), w: 0.18 });
      const bays = Math.max(2, Math.round(fr.span / 2.2));
      const bw = fr.span / bays;
      for (let k = 0; k < bays; k++) {
        if (i === 0 && side === ctx.front && k === Math.floor(bays / 2)) continue;
        if ((side === 'pz' || side === 'nz') && side !== ctx.front && side !== OPP[ctx.front] && k % 2 === 1) continue;
        const lx = bayLx(fr, bays, k);
        addShoji(ctx, fr, lx, y + hT * 0.56, Math.min(bw * 0.5, 1.0), Math.min(hT * 0.5, 1.5), { cols: 2, rows: 3, frame: WOOD_DARK });
      }
    }
    y += hT;
    if (!last) {
      addHipRoof(ctx, b.x, b.z, w, d, y, roofC, { over: 0.9, rise: clamp(Math.min(w, d) * 0.2, 0.55, 1.25) });
      const nw = w * shrink;
      const nd = d * shrink;
      for (const side of ['pz', 'nz', 'px', 'nx'] as const) {
        const fr = frameOf(b.x, b.z, nw, nd, side);
        addFBox(ctx, fr, fr.span * 0.92, 0.09, 0.09, 0, y + 0.95, 0.14, RUST);
        addFBox(ctx, fr, fr.span * 0.92, 0.07, 0.07, 0, y + 0.5, 0.14, WOOD_DARK);
        for (let k = -1; k <= 1; k++) addFBox(ctx, fr, 0.08, 0.95, 0.08, k * fr.span * 0.42, y + 0.5, 0.14, WOOD_DARK);
      }
      w = nw;
      d = nd;
    }
  }
  const topRise = clamp(Math.min(w, d) * 0.45, 0.9, 2.0);
  addHipRoof(ctx, b.x, b.z, w, d, b.h, roofC, { over: 1.0, rise: topRise });
  const spY = b.h + topRise;
  const spH = clamp(2.2 + b.h * 0.06, 2.4, 4.6);
  addCylC(ctx, b.x, b.z, 0.06, 0.1, spH, 0, spY + spH / 2, 0, OCHRE, 6);
  for (let k = 0; k < 5; k++) {
    const rr = 0.34 - k * 0.045;
    const ring = new THREE.CylinderGeometry(rr, rr, 0.07, 10);
    ring.translate(b.x, spY + spH * (0.24 + k * 0.14), b.z);
    ctx.detail.push(paint(ring, k === 4 ? OCHRE : INK));
  }
  addGlowSphere(ctx, 0.17, 0, spY + spH + 0.14, 0, OCHRE);
  const ff = frameOf(b.x, b.z, b.w, b.d, ctx.front);
  const doorH = clamp(ctx.fh - 0.6, 2.0, 2.5);
  addDoor(ctx, ff, 0, 1.3, doorH);
  addHisashi(ctx, ff, 0, doorH + 0.65, Math.min(3.2, ff.span * 0.66), 1.0, roofC);
  addPaperLantern(ctx, ff, -1.05, doorH + 0.05, 0.22, { color: RUST });
  addPaperLantern(ctx, ff, 1.05, doorH + 0.05, 0.22, { color: RUST });
  addFBox(ctx, ff, 2.2, 0.16, 0.5, 0, 0.08, 0.25, STONE);
}

/** Office -> multi-storey ryokan with timber framing, shoji rows, engawa and hip roof. */
function buildOffice(ctx: BuildCtx): void {
  const { b, floors, fh, baysW, baysD, roofC } = ctx;
  addPlinth(ctx, 0.45, 0.1, STONE);
  addTier(ctx, { w: b.w, d: b.d, y0: 0, h: b.h, floors, bands: false, quoins: false, pipes: false });
  for (const side of ['pz', 'nz', 'px', 'nx'] as const) {
    const fr = frameOf(b.x, b.z, b.w, b.d, side);
    addFaceTimber(ctx, fr, 0.45, b.h, WOOD_DARK, { posts: Math.max(2, Math.round(fr.span / 2.6) + 1), w: 0.16, top: false, bottom: false });
    for (let f = 1; f < floors; f++) {
      addFBox(ctx, fr, fr.span + 0.04, 0.2, 0.17, 0, 0.45 + f * fh, 0.05, WOOD_DARK);
    }
    addFBox(ctx, fr, fr.span + 0.04, 0.24, 0.18, 0, b.h - 0.12, 0.05, WOOD_DARK);
  }
  const ff = frameOf(b.x, b.z, b.w, b.d, ctx.front);
  const frontBays = ctx.front === 'pz' || ctx.front === 'nz' ? baysW : baysD;
  const placeRow = (fr: Frame, nb: number, yBase: number, skip = -1) => {
    const bw = fr.span / nb;
    const winW = clamp(bw * 0.56, 0.9, 1.7);
    const winH = clamp(fh * 0.48, 1.1, 1.7);
    for (let k = 0; k < nb; k++) {
      if (k === skip) continue;
      addShoji(ctx, fr, bayLx(fr, nb, k), yBase + fh * 0.55, winW, winH, { frame: WOOD_DARK });
    }
  };
  for (let f = 0; f < floors; f++) {
    placeRow(ff, frontBays, f * fh, f === 0 ? Math.floor(frontBays / 2) : -1);
    const side = PERP[ctx.front][f % 2]!;
    const sf = frameOf(b.x, b.z, b.w, b.d, side);
    const sb = side === 'pz' || side === 'nz' ? baysW : baysD;
    // sparse side windows: one per floor
    const k = (f * 2 + ctx.variant) % sb;
    const bw = sf.span / sb;
    addShoji(ctx, sf, bayLx(sf, sb, k), f * fh + fh * 0.55, clamp(bw * 0.56, 0.9, 1.6), clamp(fh * 0.46, 1.1, 1.6), { frame: WOOD_DARK });
  }
  addEngawa(ctx, ff, ff.span - 0.5, { y: 0.4, depth: 1.0 });
  const doorH = clamp(fh - 0.7, 2.0, 2.5);
  addDoor(ctx, ff, 0, 1.5, doorH);
  addNoren(ctx, ff, 0, doorH + 0.05, 1.9, BLUE);
  addPaperLantern(ctx, ff, -1.35, doorH - 0.15, 0.24, { color: RUST });
  addPaperLantern(ctx, ff, 1.35, doorH - 0.15, 0.24, { color: RUST });
  addSignBoard(ctx, ff, 0, Math.min(doorH + 0.95, b.h - 0.6), 1.7, 0.55);
  addHipRoof(ctx, b.x, b.z, b.w, b.d, b.h, roofC, { over: 0.9, rise: clamp(Math.min(b.w, b.d) * 0.32, 1.1, 2.4) });
}

/** Apartment -> nagaya row house with koshi ground floor, balcony walkways and shoji. */
function buildApartment(ctx: BuildCtx): void {
  const { b, floors, fh, baysW, baysD, roofC } = ctx;
  addPlinth(ctx, 0.35, 0.08, STONE);
  addTier(ctx, { w: b.w, d: b.d, y0: 0, h: b.h, floors, bands: false, quoins: false, pipes: false });
  for (const side of ['pz', 'nz', 'px', 'nx'] as const) {
    const fr = frameOf(b.x, b.z, b.w, b.d, side);
    addFaceTimber(ctx, fr, 0.35, b.h, WOOD_DARK, { posts: Math.max(2, Math.round(fr.span / 2.5) + 1), w: 0.15, top: false, bottom: false });
    for (let f = 1; f < floors; f++) addFBox(ctx, fr, fr.span + 0.04, 0.18, 0.16, 0, 0.35 + f * fh, 0.05, WOOD_DARK);
    addFBox(ctx, fr, fr.span + 0.04, 0.22, 0.17, 0, b.h - 0.1, 0.05, WOOD_DARK);
  }
  const ff = frameOf(b.x, b.z, b.w, b.d, ctx.front);
  const fb = ctx.front === 'pz' || ctx.front === 'nz' ? baysW : baysD;
  const bw = ff.span / fb;
  const doorBay = Math.floor(fb / 2);
  const doorH = clamp(fh - 0.75, 1.95, 2.4);
  for (let k = 0; k < fb; k++) {
    const lx = bayLx(ff, fb, k);
    if (k === doorBay) {
      addDoor(ctx, ff, lx, 1.25, doorH);
      addNoren(ctx, ff, lx, doorH + 0.05, 1.5, k % 2 === 0 ? BLUE : RUST, 3);
    } else {
      addKoshi(ctx, ff, lx, 0.35 + fh * 0.5, Math.min(bw * 0.72, 1.7), Math.min(fh * 0.56, 1.7), k % 3 !== 0);
    }
  }
  for (let f = 1; f < floors; f++) {
    const y = 0.35 + f * fh;
    addFBox(ctx, ff, ff.span - 0.3, 0.12, 0.7, 0, y + 0.08, 0.36, WOOD);
    addFBox(ctx, ff, ff.span - 0.3, 0.08, 0.08, 0, y + 0.92, 0.66, WOOD_DARK);
    addFBox(ctx, ff, ff.span - 0.3, 0.06, 0.06, 0, y + 0.5, 0.66, WOOD_DARK);
    for (let k = 0; k <= fb; k++) {
      const px = -ff.span / 2 + 0.3 + (k / fb) * (ff.span - 0.6);
      addFBox(ctx, ff, 0.09, 0.95, 0.09, px, y + 0.5, 0.66, WOOD_DARK);
    }
    for (let k = 0; k < fb; k++) {
      addShoji(ctx, ff, bayLx(ff, fb, k), y + fh * 0.56, Math.min(bw * 0.62, 1.5), clamp(fh * 0.46, 1.0, 1.6), { frame: WOOD_DARK });
    }
  }
  for (let f = 1; f < floors; f++) {
    const side = PERP[ctx.front][f % 2]!;
    const sf = frameOf(b.x, b.z, b.w, b.d, side);
    const sb = side === 'pz' || side === 'nz' ? baysW : baysD;
    const k = (f + ctx.variant) % sb;
    addShoji(ctx, sf, bayLx(sf, sb, k), 0.35 + f * fh + fh * 0.55, 0.9, clamp(fh * 0.44, 1.0, 1.5), { frame: WOOD_DARK });
  }
  addHipRoof(ctx, b.x, b.z, b.w, b.d, b.h, roofC, { over: 0.75, rise: clamp(Math.min(b.w, b.d) * 0.3, 0.9, 2.0) });
  addFBox(ctx, ff, 1.7, 0.16, 0.5, bayLx(ff, fb, doorBay), 0.08, 0.25, STONE);
}

/** Industrial -> half-timbered mill / workshop with a big sliding door and hoist beam. */
function buildIndustrial(ctx: BuildCtx): void {
  const { b, floors, fh, baysW, baysD, roofC } = ctx;
  addPlinth(ctx, 0.5, 0.12, STONE);
  addTier(ctx, { w: b.w, d: b.d, y0: 0, h: b.h, floors, bands: false, quoins: false, pipes: false });
  for (const side of ['pz', 'nz', 'px', 'nx'] as const) {
    const fr = frameOf(b.x, b.z, b.w, b.d, side);
    addFaceTimber(ctx, fr, 0.5, b.h, WOOD_DARK, { posts: Math.max(2, Math.round(fr.span / 2.4) + 1), w: 0.2, top: false, bottom: false });
    for (let f = 1; f <= floors; f++) {
      const by = f === floors ? b.h - 0.12 : 0.5 + f * fh;
      addFBox(ctx, fr, fr.span + 0.06, 0.24, 0.2, 0, by, 0.06, WOOD_DARK);
    }
  }
  const ff = frameOf(b.x, b.z, b.w, b.d, ctx.front);
  const fb = ctx.front === 'pz' || ctx.front === 'nz' ? baysW : baysD;
  const bw = ff.span / fb;
  const doorW = Math.min(2.4, ff.span * 0.42);
  const doorH = clamp(fh * 0.78, 2.2, 2.9);
  addFBox(ctx, ff, doorW + 0.34, doorH + 0.28, 0.1, 0, doorH / 2 + 0.08, 0.04, INK);
  addFBox(ctx, ff, doorW + 0.56, 0.24, 0.22, 0, doorH + 0.18, 0.08, WOOD_DARK);
  for (const sx of [-1, 1]) {
    addFBox(ctx, ff, 0.2, doorH, 0.2, sx * (doorW / 2 + 0.1), doorH / 2, 0.07, WOOD_DARK);
    const lx = sx * doorW * 0.25;
    addFBox(ctx, ff, doorW * 0.46, doorH - 0.1, 0.07, lx, doorH / 2 + 0.05, 0.12, WOOD);
    for (let k = 0; k < 3; k++) addFBox(ctx, ff, doorW * 0.46, 0.12, 0.05, lx, 0.6 + k * (doorH - 1.0) * 0.45, 0.16, WOOD_DARK);
    addFBox(ctx, ff, 0.14, 0.14, 0.07, lx, doorH * 0.5, 0.17, INK);
  }
  for (let f = 1; f < floors; f++) {
    for (let k = 0; k < fb; k++) {
      if (k % 2 === 1 && fb > 2) continue;
      addShoji(ctx, ff, bayLx(ff, fb, k), 0.5 + f * fh + fh * 0.55, Math.min(bw * 0.6, 1.5), clamp(fh * 0.44, 1.0, 1.5), { frame: WOOD_DARK });
    }
  }
  for (let f = 0; f < floors; f++) {
    const side = PERP[ctx.front][f % 2]!;
    const sf = frameOf(b.x, b.z, b.w, b.d, side);
    const sb = side === 'pz' || side === 'nz' ? baysW : baysD;
    addShoji(ctx, sf, bayLx(sf, sb, (f + ctx.variant) % sb), 0.5 + f * fh + fh * 0.56, 1.2, clamp(fh * 0.42, 1.0, 1.5), { frame: WOOD_DARK });
  }
  for (const sx of [-1, 1]) {
    const bh = Math.min(2.4, fh * 0.7);
    const brace = new THREE.BoxGeometry(0.16, bh, 0.12);
    brace.rotateZ(sx * 0.62);
    addFGeo(ctx, ff, brace, sx * (doorW / 2 + 0.9), 0.5 + bh * 0.4, 0.06, WOOD_DARK);
  }
  if (floors > 1) addHisashi(ctx, ff, 0, doorH + 0.75, doorW + 1.4, 1.0, roofC);
  addPaperLantern(ctx, ff, -(doorW / 2 + 0.55), doorH + 0.15, 0.22, { color: GLOW_PAPER });
  addPaperLantern(ctx, ff, doorW / 2 + 0.55, doorH + 0.15, 0.22, { color: GLOW_PAPER });
  addSignBoard(ctx, ff, 0, Math.min(doorH + 1.35, b.h - 0.62), 1.9, 0.6);
  // hoist beam + pulley above the door
  const hlx = -ff.span * 0.28;
  addFBox(ctx, ff, 0.16, 0.16, 1.5, hlx, b.h - 0.4, 0.7, WOOD_DARK);
  const pulley = new THREE.CylinderGeometry(0.17, 0.17, 0.1, 10);
  pulley.rotateZ(Math.PI / 2);
  addFGeo(ctx, ff, pulley, hlx, b.h - 0.58, 1.32, WOOD);
  addFBox(ctx, ff, 0.04, 0.85, 0.04, hlx, b.h - 1.0, 1.32, CREAM);
  // crates and a barrel by the front corner
  addFBox(ctx, ff, 0.62, 0.56, 0.62, ff.span * 0.34, 0.28, 0.55, WOOD);
  addFBox(ctx, ff, 0.48, 0.42, 0.48, ff.span * 0.34 + 0.15, 0.77, 0.55, WOOD_DARK);
  const barrel = new THREE.CylinderGeometry(0.26, 0.23, 0.72, 10);
  addFGeo(ctx, ff, barrel, -ff.span * 0.36, 0.36, 0.6, WOOD);
  addFBox(ctx, ff, 0.56, 0.06, 0.56, -ff.span * 0.36, 0.5, 0.6, INK);
  addHipRoof(ctx, b.x, b.z, b.w, b.d, b.h, roofC, { over: 0.95, rise: clamp(Math.min(b.w, b.d) * 0.34, 1.4, 2.6) });
}

/** Shop -> machiya townhouse: koshi-lattice storefront, noren doorway, hisashi eave and low shoji upper floor. */
function buildShop(ctx: BuildCtx): void {
  const { b, floors, fh, baysW, baysD, roofC } = ctx;
  addPlinth(ctx, 0.32, 0.08, STONE);
  addTier(ctx, { w: b.w, d: b.d, y0: 0, h: b.h, floors, bands: false, quoins: false, pipes: false });
  for (const side of ['pz', 'nz', 'px', 'nx'] as const) {
    const fr = frameOf(b.x, b.z, b.w, b.d, side);
    addFaceTimber(ctx, fr, 0.32, b.h, WOOD_DARK, { posts: Math.max(2, Math.round(fr.span / 2.2) + 1), w: 0.17, top: false, bottom: false });
    if (floors > 1) addFBox(ctx, fr, fr.span + 0.05, 0.22, 0.18, 0, 0.32 + fh, 0.06, WOOD_DARK);
    addFBox(ctx, fr, fr.span + 0.05, 0.22, 0.18, 0, b.h - 0.11, 0.06, WOOD_DARK);
  }
  const ff = frameOf(b.x, b.z, b.w, b.d, ctx.front);
  const fb = ctx.front === 'pz' || ctx.front === 'nz' ? baysW : baysD;
  const bw = ff.span / fb;
  const doorBay = Math.floor(fb / 2);
  const doorH = clamp(fh - 0.65, 2.0, 2.5);
  for (let k = 0; k < fb; k++) {
    const lx = bayLx(ff, fb, k);
    if (k === doorBay) {
      addDoor(ctx, ff, lx, 1.25, doorH);
      addNoren(ctx, ff, lx, doorH + 0.06, Math.min(bw * 0.82, 1.7), k % 2 === 0 ? RUST : BLUE, 3);
    } else {
      addKoshi(ctx, ff, lx, 0.32 + fh * 0.48, Math.min(bw * 0.76, 1.8), Math.min(fh * 0.62, 1.9), k % 2 === 0);
    }
  }
  if (floors > 1) addHisashi(ctx, ff, 0, 0.32 + fh - 0.08, ff.span - 0.1, 1.0, roofC);
  for (let f = 1; f < floors; f++) {
    const yBase = 0.32 + f * fh;
    for (let k = 0; k < fb; k++) {
      if (fb > 3 && k % 2 === 1) continue;
      const lx = bayLx(ff, fb, k);
      const ww = clamp(bw * 0.62, 0.9, 1.5);
      const wh = clamp(fh * 0.4, 0.85, 1.35);
      addShoji(ctx, ff, lx, yBase + fh * 0.5, ww, wh, { cols: 3, rows: 2, frame: WOOD_DARK });
      addFBox(ctx, ff, ww + 0.5, 0.09, 0.32, lx, yBase + fh * 0.5 - wh / 2 - 0.2, 0.14, WOOD_DARK);
    }
    const side = PERP[ctx.front][f % 2]!;
    const sf = frameOf(b.x, b.z, b.w, b.d, side);
    const sb = side === 'pz' || side === 'nz' ? baysW : baysD;
    addShoji(ctx, sf, bayLx(sf, sb, (f + ctx.variant) % sb), yBase + fh * 0.52, 1.0, clamp(fh * 0.38, 0.85, 1.3), { frame: WOOD_DARK });
  }
  const dlx = bayLx(ff, fb, doorBay);
  addPaperLantern(ctx, ff, dlx - 1.0, doorH - 0.05, 0.22, { color: RUST });
  addPaperLantern(ctx, ff, dlx + 1.0, doorH - 0.05, 0.22, { color: GLOW_PAPER });
  addSignBoard(ctx, ff, dlx, Math.min(doorH + 0.78, b.h - 0.55), 1.5, 0.5);
  addHipRoof(ctx, b.x, b.z, b.w, b.d, b.h, roofC, { over: 0.8, rise: clamp(Math.min(b.w, b.d) * 0.34, 1.0, 2.2) });
}

/** Deco -> vermilion fire-watch / bell tower with open belfry, railings and hanging bronze bell. */
function buildDeco(ctx: BuildCtx): void {
  const { b, floors, fh, baysW, baysD, roofC } = ctx;
  addPlinth(ctx, 0.6, 0.16, STONE);
  addTier(ctx, { w: b.w, d: b.d, y0: 0, h: b.h, floors, bands: false, quoins: false, pipes: false });
  for (const side of ['pz', 'nz', 'px', 'nx'] as const) {
    const fr = frameOf(b.x, b.z, b.w, b.d, side);
    addFaceTimber(ctx, fr, 0.6, b.h, RUST, { posts: Math.max(2, Math.round(fr.span / 2.0) + 1), w: 0.22, top: false, bottom: false });
    for (let f = 1; f < floors; f++) {
      addFBox(ctx, fr, fr.span + 0.08, 0.24, 0.22, 0, 0.6 + f * fh, 0.07, WOOD_DARK);
    }
    addFBox(ctx, fr, fr.span + 0.08, 0.28, 0.24, 0, b.h - 0.14, 0.07, WOOD_DARK);
    // X-braces in the lower storeys
    const bh = Math.min(fh * 0.72, 2.4);
    for (let f = 0; f < Math.min(floors, 3); f++) {
      for (const sx of [-1, 1]) {
        const brace = new THREE.BoxGeometry(0.12, bh, 0.1);
        brace.rotateZ(sx * 0.55);
        addFGeo(ctx, fr, brace, sx * fr.span * 0.18, 0.6 + f * fh + fh * 0.5, 0.07, WOOD_DARK);
      }
    }
  }
  const ff = frameOf(b.x, b.z, b.w, b.d, ctx.front);
  const fb = ctx.front === 'pz' || ctx.front === 'nz' ? baysW : baysD;
  const bw = ff.span / fb;
  const doorH = clamp(fh - 0.65, 2.0, 2.4);
  const doorBay = Math.floor(fb / 2);
  for (let f = 0; f < Math.min(floors - 1, 4); f++) {
    for (let k = 0; k < fb; k++) {
      if (f === 0 && k === doorBay) continue;
      if (f > 0 && k % 2 === 1) continue;
      addShoji(ctx, ff, bayLx(ff, fb, k), 0.6 + f * fh + fh * 0.55, clamp(bw * 0.5, 0.8, 1.2), clamp(fh * 0.42, 0.9, 1.3), { cols: 2, rows: 3, frame: WOOD_DARK });
    }
  }
  addDoor(ctx, ff, bayLx(ff, fb, doorBay), 1.2, doorH, RUST);
  addNoren(ctx, ff, bayLx(ff, fb, doorBay), doorH + 0.05, 1.4, RUST, 2);
  addHisashi(ctx, ff, bayLx(ff, fb, doorBay), doorH + 0.7, 2.6, 0.9, roofC);
  // Mid balcony wrapping the tower.
  const balY = 0.6 + Math.max(1, floors - 2) * fh;
  const bw2 = b.w + 1.5;
  const bd2 = b.d + 1.5;
  for (const side of ['pz', 'nz', 'px', 'nx'] as const) {
    const fr = frameOf(b.x, b.z, bw2, bd2, side);
    addFBox(ctx, fr, fr.span, 0.14, 0.55, 0, balY, 0.24, WOOD);
    addFBox(ctx, fr, fr.span, 0.09, 0.09, 0, balY + 0.9, 0.48, RUST);
    addFBox(ctx, fr, fr.span, 0.07, 0.07, 0, balY + 0.5, 0.48, RUST);
    const n = Math.max(2, Math.round(fr.span / 1.4) + 1);
    for (let k = 0; k < n; k++) addFBox(ctx, fr, 0.09, 0.95, 0.09, -fr.span / 2 + (k / (n - 1)) * fr.span, balY + 0.5, 0.48, WOOD_DARK);
  }
  // Open belfry: corner posts + hanging bronze bell.
  const bellY = b.h - 0.9;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) addBoxC(ctx, b.x, b.z, 0.26, 2.2, 0.26, sx * (b.w / 2 - 0.2), b.h - 1.1, sz * (b.d / 2 - 0.2), RUST);
  }
  addBoxC(ctx, b.x, b.z, b.w - 0.2, 0.22, 0.22, 0, bellY + 0.6, 0, WOOD_DARK);
  const bell = new THREE.CylinderGeometry(0.3, 0.52, 0.9, 12);
  bell.translate(b.x, bellY, b.z);
  ctx.accent.push(paint(bell, OCHRE));
  addCylC(ctx, b.x, b.z, 0.1, 0.1, 0.24, 0, bellY + 0.55, 0, WOOD_DARK, 8);
  const rope = new THREE.CylinderGeometry(0.04, 0.04, 1.5, 6);
  rope.translate(b.x, bellY - 1.1, b.z);
  ctx.detail.push(paint(rope, CREAM));
  addPaperLantern(ctx, ff, 0, doorH + 0.1, 0.26, { color: RUST });
  addHipRoof(ctx, b.x, b.z, b.w, b.d, b.h, roofC, { over: 1.1, rise: clamp(Math.min(b.w, b.d) * 0.5, 1.3, 2.4) });
  const tipY = b.h + clamp(Math.min(b.w, b.d) * 0.5, 1.3, 2.4);
  addCylC(ctx, b.x, b.z, 0.05, 0.08, 1.4, 0, tipY + 0.7, 0, OCHRE, 6);
  addGlowSphere(ctx, 0.16, 0, tipY + 1.48, 0, OCHRE);
}

/** Civic -> shrine / temple: stone plinth and steps, vermilion colonnade, shoji bays, shimenawa and sweeping roof. */
function buildCivic(ctx: BuildCtx): void {
  const { b, floors, fh, baysW, baysD, roofC, landmark } = ctx;
  const plinthH = 0.75;
  addPlinth(ctx, plinthH, 0.28, STONE);
  addTier(ctx, { w: b.w, d: b.d, y0: 0, h: b.h, floors, bands: false, quoins: false, pipes: false });
  const ff = frameOf(b.x, b.z, b.w, b.d, ctx.front);
  const fb = ctx.front === 'pz' || ctx.front === 'nz' ? baysW : baysD;
  const bw = ff.span / fb;
  // Stone steps up to the front.
  const stepN = 3;
  for (let s = 0; s < stepN; s++) {
    const sw = clamp(ff.span * 0.42, 2.6, 4.4);
    addFBox(ctx, ff, sw, plinthH / stepN, 0.5 * (stepN - s), 0, (plinthH / stepN) * (s + 0.5), 0.28 + 0.5 * (stepN - s) * 0.5, STONE);
  }
  // Vermilion colonnade on front + sides.
  for (const side of ['pz', 'nz', 'px', 'nx'] as const) {
    const fr = frameOf(b.x, b.z, b.w, b.d, side);
    const nb = side === 'pz' || side === 'nz' ? baysW : baysD;
    const isFront = side === ctx.front;
    const isBack = side === OPP[ctx.front];
    const posts = isFront ? nb + 1 : Math.max(2, Math.round(fr.span / 2.8) + 1);
    for (let k = 0; k < posts; k++) {
      const lx = posts === 1 ? 0 : -fr.span / 2 + 0.14 + (k / (posts - 1)) * (fr.span - 0.28);
      if (!isFront && !isBack && k % 2 === 1) continue;
      addFBox(ctx, fr, 0.26, b.h - plinthH, 0.26, lx, plinthH + (b.h - plinthH) / 2, 0.14, RUST);
      addFBox(ctx, fr, 0.4, 0.14, 0.38, lx, plinthH + 0.07, 0.16, STONE);
      addFBox(ctx, fr, 0.38, 0.16, 0.36, lx, b.h - 0.1, 0.16, WOOD_DARK);
    }
    addFBox(ctx, fr, fr.span + 0.1, 0.26, 0.3, 0, b.h - 0.2, 0.14, RUST);
    addFBox(ctx, fr, fr.span + 0.1, 0.2, 0.28, 0, plinthH + 0.16, 0.12, WOOD_DARK);
  }
  const doorH = clamp(fh - 0.5, 2.1, 2.7);
  const doorBay = Math.floor(fb / 2);
  const doorLx = bayLx(ff, fb, doorBay);
  const groundWinH = clamp(fh * 0.48, 1.1, 1.6);
  const groundWinY = Math.min(plinthH + fh * 0.52, b.h - 0.53 - groundWinH / 2);
  for (let f = 0; f < floors; f++) {
    const yBase = f * fh;
    if (f === 0) {
      for (let k = 0; k < fb; k++) {
        if (k === doorBay) continue;
        addShoji(ctx, ff, bayLx(ff, fb, k), groundWinY, Math.min(bw * 0.62, 1.5), groundWinH, { cols: 3, rows: 3, frame: WOOD_DARK });
      }
      addDoor(ctx, ff, doorLx, Math.min(1.9, bw * 0.8), doorH, RUST, 0.18);
      addFBox(ctx, ff, 1.1, 0.62, 0.5, doorLx, 0.31, 1.75, WOOD_DARK);
      addFBox(ctx, ff, 1.2, 0.1, 0.56, doorLx, 0.67, 1.75, INK);
      addShimenawa(ctx, ff, doorLx, doorH + 0.35, Math.min(2.6, bw * 1.2));
      addPaperLantern(ctx, ff, doorLx - Math.min(1.6, bw * 0.9), doorH - 0.05, 0.27, { color: GLOW_PAPER });
      addPaperLantern(ctx, ff, doorLx + Math.min(1.6, bw * 0.9), doorH - 0.05, 0.27, { color: GLOW_PAPER });
    } else {
      for (let k = 0; k < fb; k++) {
        if (fb > 3 && k % 2 === 1) continue;
        addShoji(ctx, ff, bayLx(ff, fb, k), yBase + fh * 0.54, Math.min(bw * 0.56, 1.4), clamp(fh * 0.42, 1.0, 1.4), { cols: 3, rows: 2, frame: WOOD_DARK });
      }
      const side = PERP[ctx.front][f % 2]!;
      const sf = frameOf(b.x, b.z, b.w, b.d, side);
      const sb = side === 'pz' || side === 'nz' ? baysW : baysD;
      addShoji(ctx, sf, bayLx(sf, sb, (f + ctx.variant) % sb), yBase + fh * 0.54, 1.1, clamp(fh * 0.4, 0.95, 1.35), { cols: 2, rows: 2, frame: WOOD_DARK });
    }
  }
  const roofRise = clamp(Math.min(b.w, b.d) * 0.4, 1.4, 2.8);
  addHipRoof(ctx, b.x, b.z, b.w, b.d, b.h, roofC, { over: 1.2, rise: roofRise });
  if (landmark) {
    // Upper sanctuary tier on the tall shrine landmarks.
    const uw = b.w * 0.56;
    const ud = b.d * 0.56;
    const uy = b.h + roofRise * 0.62;
    addTier(ctx, { w: uw, d: ud, y0: uy, h: fh * 1.4, floors: 1, bands: false, quoins: false, pipes: false });
    const uf = frameOf(b.x, b.z, uw, ud, ctx.front);
    for (let k = 0; k < 3; k++) {
      const lx = -uf.span / 2 + 0.14 + (k / 2) * (uf.span - 0.28);
      addFBox(ctx, uf, 0.2, fh * 1.4, 0.2, lx, uy + fh * 0.7, 0.11, RUST);
    }
    addShoji(ctx, uf, 0, uy + fh * 0.75, Math.min(1.3, uf.span * 0.5), fh * 0.7, { cols: 3, rows: 2, frame: WOOD_DARK });
    addShimenawa(ctx, uf, 0, uy + fh * 0.32, Math.min(1.9, uf.span * 0.7));
    addHipRoof(ctx, b.x, b.z, uw, ud, uy + fh * 1.4, roofC, { over: 1.0, rise: clamp(Math.min(uw, ud) * 0.5, 1.0, 2.0) });
    const topY = uy + fh * 1.4 + clamp(Math.min(uw, ud) * 0.5, 1.0, 2.0);
    addCylC(ctx, b.x, b.z, 0.06, 0.1, 1.6, 0, topY + 0.8, 0, OCHRE, 6);
    addGlowSphere(ctx, 0.17, 0, topY + 1.66, 0, OCHRE);
  }
}

/** Loft -> kura storehouse: thick plaster walls, heavy timber beams, barred windows, big door and deep tile roof. */
function buildLoft(ctx: BuildCtx): void {
  const { b, floors, fh, baysW, baysD, roofC } = ctx;
  addPlinth(ctx, 0.55, 0.14, STONE);
  addTier(ctx, { w: b.w, d: b.d, y0: 0, h: b.h, floors, bands: false, quoins: false, pipes: false });
  for (const side of ['pz', 'nz', 'px', 'nx'] as const) {
    const fr = frameOf(b.x, b.z, b.w, b.d, side);
    addFaceTimber(ctx, fr, 0.55, b.h, WOOD_DARK, { posts: Math.max(2, Math.round(fr.span / 2.8) + 1), w: 0.24, top: false, bottom: false });
    for (let f = 1; f <= floors; f++) {
      const by = f === floors ? b.h - 0.13 : 0.55 + f * fh;
      addFBox(ctx, fr, fr.span + 0.1, 0.28, 0.26, 0, by, 0.08, WOOD_DARK);
    }
    addFBox(ctx, fr, fr.span + 0.1, 0.26, 0.26, 0, 0.68, 0.08, WOOD_DARK);
  }
  const ff = frameOf(b.x, b.z, b.w, b.d, ctx.front);
  const fb = ctx.front === 'pz' || ctx.front === 'nz' ? baysW : baysD;
  const bw = ff.span / fb;
  const doorW = Math.min(2.1, ff.span * 0.4);
  const doorH = clamp(fh * 0.76, 2.1, 2.7);
  addFBox(ctx, ff, doorW + 0.42, doorH + 0.34, 0.12, 0, doorH / 2 + 0.14, 0.05, INK);
  addFBox(ctx, ff, doorW + 0.62, 0.3, 0.26, 0, doorH + 0.26, 0.1, WOOD_DARK);
  for (const sx of [-1, 1]) {
    addFBox(ctx, ff, 0.26, doorH, 0.26, sx * (doorW / 2 + 0.13), doorH / 2 + 0.02, 0.09, WOOD_DARK);
  }
  addDoor(ctx, ff, 0, doorW, doorH, WOOD_DARK, 0.12);
  // Barred small windows: sparse, high on the facade.
  for (let f = 1; f < floors; f++) {
    for (let k = 0; k < fb; k++) {
      if (fb > 2 && k % 2 === 1) continue;
      const lx = bayLx(ff, fb, k);
      const ww = clamp(bw * 0.42, 0.7, 1.1);
      const wh = clamp(fh * 0.3, 0.65, 1.0);
      const cy = 0.55 + f * fh + fh * 0.55;
      addFBox(ctx, ff, ww + 0.24, wh + 0.24, 0.08, lx, cy, 0.0, WOOD_DARK);
      const decay = windowDecay(ctx, lx, cy);
      addFBox(ctx, ff, ww, wh, 0.05, lx, cy, 0.065, decay < 0.55 ? GLOW_PAPER : VOID, 0, decay < 0.55 ? ctx.accent : ctx.detail);
      for (let g = 1; g < 3; g++) addFBox(ctx, ff, 0.06, wh, 0.05, lx - ww / 2 + (g / 3) * ww, cy, 0.1, INK);
      for (let g = 1; g < 2; g++) addFBox(ctx, ff, ww, 0.06, 0.05, lx, cy - wh / 2 + (g / 2) * wh, 0.1, INK);
      addFBox(ctx, ff, ww + 0.36, 0.1, 0.2, lx, cy - wh / 2 - 0.15, 0.06, STONE);
    }
  }
  const side = PERP[ctx.front][0]!;
  const sf = frameOf(b.x, b.z, b.w, b.d, side);
  const sb = side === 'pz' || side === 'nz' ? baysW : baysD;
  if (floors > 1) addShoji(ctx, sf, bayLx(sf, sb, (ctx.variant + 1) % sb), 0.55 + fh * 1.55, 0.85, clamp(fh * 0.3, 0.65, 1.0), { cols: 2, rows: 2, frame: WOOD_DARK });
  addHipRoof(ctx, b.x, b.z, b.w, b.d, b.h, roofC, { over: 1.0, rise: clamp(Math.min(b.w, b.d) * 0.42, 1.5, 2.8) });
  const ridgeY = b.h + clamp(Math.min(b.w, b.d) * 0.42, 1.5, 2.8);
  addBoxC(ctx, b.x, b.z, 0.5, 0.5, Math.max(0.6, Math.min(b.w, b.d) * 0.4), 0, ridgeY + 0.26, 0, INK);
  // A couple of sake barrels / grain bales by the wall.
  for (const sx of [-1, 1]) {
    const barrel = new THREE.CylinderGeometry(0.28, 0.25, 0.7, 10);
    addFGeo(ctx, ff, barrel, sx * (doorW / 2 + 0.85), 0.35, 0.55, WOOD);
    addFBox(ctx, ff, 0.6, 0.07, 0.6, sx * (doorW / 2 + 0.85), 0.46, 0.55, INK);
  }
}

const mixRGB = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Push a geometry that already carries vertex colours into the facade frame. */
function pushFColored(ctx: BuildCtx, frame: Frame, g: THREE.BufferGeometry, lx: number, y: number, lz: number): void {
  g.translate(lx, y, lz);
  g.rotateY(frame.angle);
  g.translate(frame.ox, 0, frame.oz);
  ctx.detail.push(g);
}

/** Small cupped leaf blade: base at origin, grows +Y, faces +Z, vertex colours base→tip. */
function mossLeafGeo(len: number, width: number, cBase: RGB, cTip: RGB, curl = 0.22): THREE.BufferGeometry {
  const rows = getTextureTier() === 'phone' ? 3 : 4;
  const pos: number[] = [];
  const col: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i < rows; i++) {
    const t = i / (rows - 1);
    const hw = width * (0.12 + Math.sin(t * Math.PI) * 0.88) * 0.5;
    const y = t * len;
    const z = curl * len * t * t;
    const c = mixRGB(cBase, cTip, t);
    for (let j = -1; j <= 1; j++) {
      pos.push(j * hw, y, z + (j === 0 ? 0 : -hw * 0.3));
      const k = j === 0 ? 1 : 0.9;
      col.push(c[0] * k, c[1] * k, c[2] * k);
      uv.push(0.5 + j * 0.5, t);
    }
  }
  for (let i = 0; i < rows - 1; i++) {
    for (let j = 0; j < 2; j++) {
      const a = i * 3 + j;
      const b = a + 1;
      const cI = a + 3;
      const d = cI + 1;
      idx.push(a, b, cI, b, d, cI);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Organic wall-hugging moss cushion: ragged low lobes plus small leafy plants, clover and tendrils. */
function addMossClump(ctx: BuildCtx, frame: Frame, lx: number, y: number, r: number, color: RGB): void {
  const phone = getTextureTier() === 'phone';
  const rng = makeRng(Math.imul(Math.round((lx + 10) * 997 + y * 131 + r * 53), 2654435761) >>> 0 || 0x9e3779b9);
  // 3 overlapping low lobes with jittered, ragged footprints; dark rim → mid → lit crown.
  const lobes = phone ? 2 : 3;
  for (let i = 0; i < lobes; i++) {
    const rr = r * (0.45 + rng() * 0.42);
    const g = new THREE.SphereGeometry(rr, phone ? 5 : 7, phone ? 3 : 4);
    const pa = g.attributes.position as THREE.BufferAttribute;
    const cols = new Float32Array(pa.count * 3);
    for (let v = 0; v < pa.count; v++) {
      const vx = pa.getX(v);
      const vy = pa.getY(v);
      const vz = pa.getZ(v);
      const len = Math.hypot(vx, vy, vz) || 1;
      const ux = vx / len;
      const uy = vy / len;
      const uz = vz / len;
      const n = 1 + 0.26 * Math.sin(ux * 7.3 + uy * 5.1 + uz * 6.7 + i * 2.1 + lx * 1.7 + y * 2.3);
      // Wide, low and thin against the facade (z outward from the wall).
      pa.setXYZ(v, vx * n * 1.32 * (0.9 + rng() * 0.22), vy * n * 0.82, vz * n * 0.44);
      // Rim/underside dark → body = passed mid tone → top crown lighter.
      const up = 0.5 + 0.5 * uy;
      const body = mixRGB(MOSS_DARK, color, 0.3 + 0.7 * up);
      const c = mixRGB(body, MOSS_LIGHT, up * up * 0.5);
      cols[v * 3] = c[0];
      cols[v * 3 + 1] = c[1];
      cols[v * 3 + 2] = c[2];
    }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    g.computeVertexNormals();
    const span = Math.max(0.1, r * 1.15);
    const ox = ((i / (lobes - 1)) - 0.5) * span * 1.85 + (rng() - 0.5) * span * 0.3;
    const oy = (rng() - 0.5) * r * 0.6;
    g.translate(ox, oy, 0.045 + rng() * 0.025);
    pushFColored(ctx, frame, g, lx, y, 0);
  }

  // Small leafy growth on the cushion: paired leaves, clover trios and short fern fronds.
  const leafLen = Math.max(0.06, r * 0.36);
  const leaves = phone ? 1 + Math.floor(rng() * 2) : 2 + Math.floor(rng() * 2);
  for (let i = 0; i < leaves; i++) {
    const bx = (rng() - 0.5) * r * 1.9;
    const by = r * (0.12 + rng() * 0.42);
    const bz = 0.05 + r * (0.2 + rng() * 0.16);
    const len = leafLen * (0.75 + rng() * 0.5);
    const baseC = i % 2 ? MOSS : MOSS_DARK;
    const tipC = i % 2 ? MOSS_LIGHT : MOSS;
    const tilt = -0.45 - rng() * 0.55;
    const yaw = (rng() - 0.5) * 1.3;
    if (i % 3 === 0) {
      // Clover trio: three small rounded leaves from one point.
      for (let k = -1; k <= 1; k++) {
        const lg = mossLeafGeo(len * 0.85, len * 0.5, baseC, tipC, 0.2);
        lg.rotateX(tilt);
        lg.rotateZ(k * 0.62 + yaw * 0.3);
        lg.translate(bx, by, bz);
        pushFColored(ctx, frame, lg, lx, y, 0);
      }
    } else {
      // Paired leaves on a short stem.
      for (const sgn of [-1, 1]) {
        const lg = mossLeafGeo(len, len * 0.42, baseC, tipC, 0.24);
        lg.rotateX(tilt);
        lg.rotateZ(sgn * (0.55 + rng() * 0.25) + yaw * 0.4);
        lg.translate(bx + sgn * 0.01, by, bz);
        pushFColored(ctx, frame, lg, lx, y, 0);
      }
    }
  }
  // 1-2 short fern fronds arching out from the clump.
  const fronds = phone ? 1 : 1 + (rng() < 0.35 ? 1 : 0);
  const frondSegs = phone ? 3 : 4;
  for (let f = 0; f < fronds; f++) {
    const bx = (rng() - 0.5) * r * 1.3;
    const by = r * (0.1 + rng() * 0.25);
    const bz = 0.05 + r * 0.26;
    const dir = rng() < 0.5 ? -1 : 1;
    const fl = leafLen * (1.7 + rng() * 0.6);
    for (let k = 0; k < frondSegs; k++) {
      const t = k / (frondSegs - 1);
      const lg = mossLeafGeo(fl * (0.42 - t * 0.12), fl * 0.2, MOSS, MOSS_LIGHT, 0.3);
      lg.rotateX(-0.35 - t * 0.35);
      lg.rotateZ(dir * (0.5 + t * 0.2));
      lg.translate(bx + dir * fl * 0.38 * t, by + fl * 0.42 * Math.sin(t * 1.25), bz + fl * 0.16 * t);
      pushFColored(ctx, frame, lg, lx, y, 0);
    }
  }
  // Small trailing tendrils hanging down the wall.
  if (!phone && r < 0.28) {
    const tendrils = 1;
    for (let i = 0; i < tendrils; i++) {
      const tl = 0.1 + rng() * 0.22;
      const tx = (rng() - 0.5) * r * 1.5;
      const stem = new THREE.BoxGeometry(0.014, tl, 0.014);
      stem.translate(0, -tl / 2, 0);
      stem.translate(tx, r * 0.25, 0.075);
      pushFColored(ctx, frame, paint(stem, MOSS_DARK), lx, y, 0);
      for (let k = 0; k < 2; k++) {
        const lg = mossLeafGeo(leafLen * 0.5, leafLen * 0.24, MOSS, MOSS_LIGHT, 0.2);
        lg.rotateX(-0.3);
        lg.rotateZ(k === 0 ? 1.1 : -1.1);
        lg.translate(tx, r * 0.2 - tl * (0.35 + k * 0.3), 0.085);
        pushFColored(ctx, frame, lg, lx, y, 0);
      }
    }
  }
}

/** Wavy climbing vine with clusters of leaves hugging the facade. */
function addVineRun(ctx: BuildCtx, frame: Frame, lx: number, baseY: number, height: number, rng: () => number): void {
  const phone = getTextureTier() === 'phone';
  const segs = Math.max(3, Math.round(height / (phone ? 1.1 : 0.8)));
  const segH = height / segs;
  let x = lx;
  for (let i = 0; i < segs; i++) {
    const y = baseY + (i + 0.5) * segH;
    x = clamp(x + (rng() - 0.5) * 0.2, -frame.span / 2 + 0.14, frame.span / 2 - 0.14);
    const stem = new THREE.BoxGeometry(0.036, segH + 0.09, 0.03);
    stem.rotateZ((rng() - 0.5) * 0.45);
    addFGeo(ctx, frame, stem, x, y, 0.052, MOSS_DARK);
    const leaves = phone ? 1 : 1 + (rng() < 0.45 ? 1 : 0);
    for (let k = 0; k < leaves; k++) {
      const side = rng() < 0.5 ? -1 : 1;
      const cr = rng();
      addMossClump(
        ctx,
        frame,
        x + side * (0.08 + rng() * 0.16),
        y + (rng() - 0.5) * segH * 0.7,
        0.075 + rng() * 0.105,
        cr < 0.28 ? MOSS_LIGHT : cr < 0.62 ? MOSS : MOSS_DARK,
      );
    }
  }
}

/** Scattered masonry chunks, scattered bricks and ground glass slivers. */
function addRubble(ctx: BuildCtx, frame: Frame, lx: number, rng: () => number): void {
  const phone = getTextureTier() === 'phone';
  const n = phone ? 2 + Math.floor(rng() * 2) : 3 + Math.floor(rng() * 3);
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
  for (let i = 0; i < (phone ? 1 : 2); i++) {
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
  const phone = getTextureTier() === 'phone';

  const front = frameOf(b.x, b.z, b.w, b.d, ctx.front);
  const back = frameOf(b.x, b.z, b.w, b.d, OPP[ctx.front]);
  const sides = PERP[ctx.front].map((s) => frameOf(b.x, b.z, b.w, b.d, s));
  const street = [front, ...sides];

  // Ground-level moss colonies hugging the wall base along the street-facing sides.
  for (const f of street) {
    const count = phone ? 1 : 1 + Math.floor(rng() * 2);
    for (let i = 0; i < count; i++) {
      const lx = (rng() - 0.5) * (f.span - 1.0);
      const r = 0.2 + rng() * 0.3;
      // Low colonies sit at the wall foot / plinth; occasional patch climbs the wall.
      const climbing = rng() < 0.22;
      const y = climbing ? 0.4 + rng() * 0.8 : 0.11 + rng() * 0.2;
      const cr = rng();
      addMossClump(ctx, f, lx, y, r, cr < 0.22 ? MOSS_LIGHT : cr < 0.58 ? MOSS : MOSS_DARK);
      // Overlapping satellites grow out of the same colony.
      const sat = phone ? Math.floor(rng() * 2) : rng() < 0.55 ? 1 : 0;
      for (let s = 0; s < sat; s++) {
        const slx = lx + (rng() - 0.5) * r * 1.9;
        const sy = Math.max(0.1, y + (rng() - 0.5) * (climbing ? r * 1.6 : r * 0.7));
        const sr = r * (0.45 + rng() * 0.35);
        const scr = rng();
        addMossClump(ctx, f, slx, sy, sr, scr < 0.25 ? MOSS : scr < 0.7 ? MOSS_DARK : MOSS_LIGHT);
      }
      if (climbing && rng() < 0.6) {
        addMossClump(ctx, f, lx + (rng() - 0.5) * 0.3, y + 0.35 + rng() * 0.45, r * 0.6, MOSS);
      }
    }
  }

  // Creeping ivy climbing corners and lower facades.
  const vineRuns = phone ? 1 + Math.floor(rng() * 2) : 1 + Math.floor(rng() * 3);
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

export async function createBuildings(scene: THREE.Scene): Promise<BuildingsHandle> {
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

  const roofGeos = createRoofTextures();
  textures.push(roofGeos.tile, roofGeos.thatch);
  await yieldToMain();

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
  // Scratch bag for the building being built, then drained into its spatial cell.
  const detailGeos: THREE.BufferGeometry[] = [];
  const detailCells: THREE.BufferGeometry[][] = Array.from({ length: DETAIL_GRID * DETAIL_GRID }, () => []);
  const accentGeos: THREE.BufferGeometry[] = [];
  const roofTileGeos: THREE.BufferGeometry[] = [];
  const roofThatchGeos: THREE.BufferGeometry[] = [];

  for (let i = 0; i < BUILDINGS.length; i++) {
    const b = BUILDINGS[i]!;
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
    const roofKind: 'tile' | 'thatch' = THATCH_STYLES.has(style) ? 'thatch' : 'tile';
    const roofBucket = roofKind === 'thatch' ? roofThatchGeos : roofTileGeos;
    const wallLen = wallBuckets[style]!.length;
    const detailLen = detailGeos.length;
    const accentLen = accentGeos.length;
    const roofLen = roofBucket.length;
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
      walls: wallBuckets[style]!,
      roof: roofBucket,
      roofKind,
    };
    BUILDERS[style](ctx);
    addAbandonedDressing(ctx);
    // Stone footing skirt down the slope so buildings never float on uneven terrain.
    const skirt = new THREE.BoxGeometry(b.w + 0.5, 1.1, b.d + 0.5);
    skirt.translate(b.x, -0.4, b.z);
    detailGeos.push(paint(skirt, [0.36, 0.32, 0.25]));
    // Anchor every bucket added for this building to its terrain pad.
    const padY = terrainHeight(b.x, b.z);
    for (let k = wallLen; k < wallBuckets[style]!.length; k++) wallBuckets[style]![k]!.translate(0, padY, 0);
    for (let k = detailLen; k < detailGeos.length; k++) detailGeos[k]!.translate(0, padY, 0);
    if (detailGeos.length) {
      const cell = detailCells[detailCellIndex(b.x, b.z)]!;
      for (const g of detailGeos) cell.push(g);
      detailGeos.length = 0;
    }
    for (let k = accentLen; k < accentGeos.length; k++) accentGeos[k]!.translate(0, padY, 0);
    for (let k = roofLen; k < roofBucket.length; k++) roofBucket[k]!.translate(0, padY, 0);
    if ((i & 7) === 7) await yieldToMain();
  }
  await yieldToMain();

  // Wall meshes: one merged draw call per style (8 facade textures total).
  for (let si = 0; si < STYLES.length; si++) {
    const s = STYLES[si]!;
    const list = wallBuckets[s];
    if (!list.length) continue;
    const merged = mergeGeometries(list, false);
    for (const g of list) g.dispose();
    if (!merged) continue;
    const tex = facades[s];
    // Lit woodblock wall: facade texture + vertex tint, lit by sun/hemi, casts and receives shadows.
    const mat = createInkToonMaterial({ map: tex, vertexColors: true });
    materials.push(mat);
    geometries.push(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    meshes.push(mesh);
    scene.add(mesh);
    if ((si & 1) === 1) await yieldToMain();
  }
  await yieldToMain();

  // Roof meshes: kawara tile and thatch, one draw call each.
  const addRoofMesh = (list: THREE.BufferGeometry[], map: THREE.Texture): void => {
    if (!list.length) return;
    const merged = mergeGeometries(list, false);
    for (const g of list) g.dispose();
    if (!merged) return;
    const mat = createInkToonMaterial({ map, vertexColors: true });
    materials.push(mat);
    geometries.push(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    meshes.push(mesh);
    scene.add(mesh);
  };
  addRoofMesh(roofTileGeos, roofGeos.tile);
  addRoofMesh(roofThatchGeos, roofGeos.thatch);
  await yieldToMain();

  // Trim / props: one lit vertex-coloured mesh per spatial cell (shared material).
  // Off-screen neighbourhoods are then rejected by the camera and shadow frusta.
  const detailMat = createInkToonMaterial({ vertexColors: true });
  let detailChunks = 0;
  for (const cellGeos of detailCells) {
    if (!cellGeos.length) continue;
    const merged = mergeGeometries(cellGeos, false);
    for (const g of cellGeos) g.dispose();
    if (!merged) continue;
    if (detailChunks === 0) materials.push(detailMat);
    detailChunks++;
    geometries.push(merged);
    const mesh = new THREE.Mesh(merged, detailMat);
    // Walls and roofs already cast the building silhouette; trim/moss chunks only receive,
    // which keeps the shadow pass lean without changing the visible building shadows.
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    meshes.push(mesh);
    scene.add(mesh);
    if ((detailChunks & 3) === 0) await yieldToMain();
  }
  if (detailChunks === 0) detailMat.dispose();

  await yieldToMain();
  // Small self-lit accent details (shoji, lantern paper, signs, beacons) in one mesh.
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
