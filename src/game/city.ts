import * as THREE from 'three';
import { DISTRICTS, WORLD } from './constants';
import { LANDMARK_OBSTACLES } from './landmarks';
import { clamp, makeRng, TAU } from './utils';

export type BuildingStyle = 'tower' | 'office' | 'apartment' | 'industrial' | 'shop' | 'deco' | 'civic' | 'loft';

export interface CityBuilding {
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  tone: number;
  landmark: boolean;
  style: BuildingStyle;
  floors: number;
  baysW: number;
  baysD: number;
  variant: number;
}

export const BLOCK_CENTERS = [-51, -17, 17, 51] as const;
export const BLOCK_HALF = 11;

export const GATE_Z = [-34, 34] as const;
export const GATE_PILLAR_X = 5.3;
const LAMP_RADIUS = 0.2;
const GATE_PILLAR_RADIUS = 0.38;

export interface LampPost {
  x: number;
  z: number;
  rotY: number;
  alt: boolean;
}

/** Street lamp positions shared by world rendering and collision. */
export const LAMP_POSTS: LampPost[] = (() => {
  const out: LampPost[] = [];
  for (const s of [-34, 0, 34]) {
    for (let t = -61; t <= 61; t += 9.5) {
      let skip = false;
      for (const iz of [-34, 0, 34]) if (Math.abs(t - iz) < 7.4) skip = true;
      if (skip) continue;
      // avenue along Z at x=s, lamps on both curbs
      out.push({ x: s - 5.45, z: t, rotY: 0, alt: Math.round(t) % 2 === 0 });
      out.push({ x: s + 5.45, z: t, rotY: Math.PI, alt: Math.round(t) % 2 !== 0 });
      // street along X at z=s
      out.push({ x: t, z: s - 5.45, rotY: Math.PI / 2, alt: Math.round(t) % 2 === 0 });
      out.push({ x: t, z: s + 5.45, rotY: -Math.PI / 2, alt: Math.round(t) % 2 !== 0 });
    }
  }
  return out;
})();

export interface CityObstacle {
  x: number;
  z: number;
  r: number;
}

/** Solid street furniture: lamp poles and the pillars of the avenue gates. */
export const CITY_OBSTACLES: CityObstacle[] = (() => {
  const out: CityObstacle[] = [];
  for (const lamp of LAMP_POSTS) out.push({ x: lamp.x, z: lamp.z, r: LAMP_RADIUS });
  for (const gz of GATE_Z) {
    out.push({ x: -GATE_PILLAR_X, z: gz, r: GATE_PILLAR_RADIUS });
    out.push({ x: GATE_PILLAR_X, z: gz, r: GATE_PILLAR_RADIUS });
  }
  for (const o of LANDMARK_OBSTACLES) out.push({ x: o.x, z: o.z, r: o.r });
  return out;
})();

const ALL_STYLES: readonly BuildingStyle[] = ['tower', 'office', 'apartment', 'industrial', 'shop', 'deco', 'civic', 'loft'];
const DISTRICT_STYLES: readonly BuildingStyle[] = ['shop', 'civic', 'apartment', 'loft', 'office'];
const BOSS_SMALL_STYLES: readonly BuildingStyle[] = ['shop', 'civic', 'apartment'];
const SPIRE_STYLES: readonly BuildingStyle[] = ['deco', 'tower'];

interface StyleSpec {
  /** storey range [min, max] */
  floors: [number, number];
  /** floor-to-floor height range (m); inside 3.1-3.3 so Math.round(h / 3.2) reproduces the storeys */
  floorH: [number, number];
  /** window bay spacing range (m) */
  bay: [number, number];
  /** regular-lot footprint range (m) */
  size: [number, number];
}

const STYLE_SPECS: Record<BuildingStyle, StyleSpec> = {
  tower: { floors: [9, 13], floorH: [3.18, 3.3], bay: [2.4, 2.6], size: [5.8, 7.4] },
  office: { floors: [5, 8], floorH: [3.12, 3.3], bay: [2.55, 2.8], size: [6.4, 8.4] },
  apartment: { floors: [3, 6], floorH: [3.1, 3.24], bay: [2.7, 3.0], size: [6.2, 8.0] },
  industrial: { floors: [2, 3], floorH: [3.2, 3.3], bay: [2.9, 3.0], size: [7.2, 8.6] },
  shop: { floors: [2, 3], floorH: [3.1, 3.25], bay: [2.5, 2.8], size: [5.6, 7.2] },
  deco: { floors: [6, 9], floorH: [3.15, 3.3], bay: [2.4, 2.6], size: [6.0, 7.6] },
  civic: { floors: [3, 5], floorH: [3.15, 3.3], bay: [2.7, 3.0], size: [6.8, 8.6] },
  loft: { floors: [3, 5], floorH: [3.1, 3.26], bay: [2.6, 2.85], size: [6.2, 7.8] },
};

/** Deterministic open-city building layout (collision + world rendering). */
export const BUILDINGS: CityBuilding[] = (() => {
  const rng = makeRng(0x5eed09);
  const out: CityBuilding[] = [];
  const districtKeys = new Set(DISTRICTS.map((d) => `${d.x},${d.z}`));

  // Shuffle the style list per pick and prefer the least-used styles: blocks get varied
  // combinations, every style appears across the city, and neighbours in a block never match.
  const styleCounts: Record<BuildingStyle, number> = {
    tower: 0,
    office: 0,
    apartment: 0,
    industrial: 0,
    shop: 0,
    deco: 0,
    civic: 0,
    loft: 0,
  };
  let towerCount = 0;
  const pickStyle = (used: Set<BuildingStyle>, allowed: readonly BuildingStyle[], maxTowers: number): BuildingStyle => {
    const order = [...ALL_STYLES];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = order[i]!;
      order[i] = order[j]!;
      order[j] = tmp;
    }
    let best: BuildingStyle | undefined;
    for (const style of order) {
      if (used.has(style) || !allowed.includes(style)) continue;
      if (style === 'tower' && towerCount >= maxTowers) continue;
      if (!best || styleCounts[style] < styleCounts[best]) best = style;
    }
    const picked = best ?? allowed.find((style) => !used.has(style)) ?? allowed[0]!;
    used.add(picked);
    styleCounts[picked]++;
    if (picked === 'tower') towerCount++;
    return picked;
  };

  const add = (
    x: number,
    z: number,
    w: number,
    d: number,
    style: BuildingStyle,
    maxFloors?: number,
    floorRange?: [number, number],
  ) => {
    const spec = STYLE_SPECS[style];
    const range = floorRange ?? spec.floors;
    let lo = range[0];
    let hi = range[1];
    if (maxFloors !== undefined) {
      hi = Math.min(hi, maxFloors);
      lo = Math.min(lo, hi);
    }
    const storeys = Math.round(lo + rng() * (hi - lo));
    const h = storeys * (spec.floorH[0] + rng() * (spec.floorH[1] - spec.floorH[0]));
    const bay = spec.bay[0] + rng() * (spec.bay[1] - spec.bay[0]);
    out.push({
      x,
      z,
      w,
      d,
      h,
      tone: rng(),
      landmark: h > 22,
      style,
      floors: Math.max(2, Math.round(h / 3.2)),
      baysW: clamp(Math.round(w / bay), 2, 6),
      baysD: clamp(Math.round(d / bay), 2, 6),
      variant: rng(),
    });
  };

  for (const zc of BLOCK_CENTERS) {
    for (const xc of BLOCK_CENTERS) {
      const isDistrict = districtKeys.has(`${xc},${zc}`);
      const used = new Set<BuildingStyle>();
      if (isDistrict) {
        const district = DISTRICTS.find((d) => d.x === xc && d.z === zc)!;
        const corners: Array<[number, number]> = [
          [-1, -1],
          [1, -1],
          [-1, 1],
          [1, 1],
        ];
        // deterministic shuffle
        for (let i = corners.length - 1; i > 0; i--) {
          const j = Math.floor(rng() * (i + 1));
          const tmp = corners[i]!;
          corners[i] = corners[j]!;
          corners[j] = tmp;
        }
        if (district.boss) {
          // Landmark spire + one low corner block; beacon plaza stays open.
          const spireStyle = pickStyle(used, SPIRE_STYLES, Infinity);
          add(xc + corners[0]![0] * 7.2, zc + corners[0]![1] * 7.2, 6.2, 6.2, spireStyle, undefined, [13, 14]);
          const smallStyle = pickStyle(used, BOSS_SMALL_STYLES, 0);
          add(xc + corners[1]![0] * 7.7, zc + corners[1]![1] * 7.7, 4.6, 4.6, smallStyle, 3);
        } else {
          const count = rng() < 0.55 ? 2 : 1;
          for (let k = 0; k < count; k++) {
            const s = 4.6 + rng() * 0.9;
            const d = s * (0.85 + rng() * 0.3);
            const style = pickStyle(used, DISTRICT_STYLES, 0);
            add(xc + corners[k]![0] * 7.6, zc + corners[k]![1] * 7.6, s, d, style, 5);
          }
        }
        continue;
      }
      // Regular block: fill 2-4 quadrant lots with mixed-use buildings sized by style.
      const lots: Array<[number, number]> = [
        [-5.0, -5.0],
        [5.0, -5.0],
        [-5.0, 5.0],
        [5.0, 5.0],
      ];
      let placed = 0;
      for (let i = 0; i < lots.length; i++) {
        const take = rng() < 0.78 || (placed < 2 && i === lots.length - 1);
        if (!take) continue;
        const style = pickStyle(used, ALL_STYLES, 3);
        const spec = STYLE_SPECS[style];
        const w = spec.size[0] + rng() * (spec.size[1] - spec.size[0]);
        const d = spec.size[0] + rng() * (spec.size[1] - spec.size[0]);
        add(xc + lots[i]![0], zc + lots[i]![1], w, d, style);
        placed++;
      }
    }
  }
  return out;
})();

/** True if a circle centered at (x,z) does not overlap any building, obstacle or leave the city. */
export function isFree(x: number, z: number, radius: number): boolean {
  if (Math.abs(x) > WORLD.HALF - radius || Math.abs(z) > WORLD.HALF - radius) return false;
  for (const b of BUILDINGS) {
    if (
      x > b.x - b.w / 2 - radius &&
      x < b.x + b.w / 2 + radius &&
      z > b.z - b.d / 2 - radius &&
      z < b.z + b.d / 2 + radius
    ) {
      return false;
    }
  }
  for (const o of CITY_OBSTACLES) {
    const dx = x - o.x;
    const dz = z - o.z;
    const rr = o.r + radius;
    if (dx * dx + dz * dz < rr * rr) return false;
  }
  return true;
}

/** Push a circle out of building boxes, street obstacles and clamp inside the city. Returns true if adjusted. */
export function resolveCircle(pos: THREE.Vector3, radius: number): boolean {
  let hit = false;
  const lim = WORLD.HALF - radius;
  if (pos.x > lim) {
    pos.x = lim;
    hit = true;
  } else if (pos.x < -lim) {
    pos.x = -lim;
    hit = true;
  }
  if (pos.z > lim) {
    pos.z = lim;
    hit = true;
  } else if (pos.z < -lim) {
    pos.z = -lim;
    hit = true;
  }
  for (const b of BUILDINGS) {
    const minX = b.x - b.w / 2 - radius;
    const maxX = b.x + b.w / 2 + radius;
    const minZ = b.z - b.d / 2 - radius;
    const maxZ = b.z + b.d / 2 + radius;
    if (pos.x > minX && pos.x < maxX && pos.z > minZ && pos.z < maxZ) {
      const dxL = pos.x - minX;
      const dxR = maxX - pos.x;
      const dzL = pos.z - minZ;
      const dzR = maxZ - pos.z;
      const m = Math.min(dxL, dxR, dzL, dzR);
      if (m === dxL) pos.x = minX;
      else if (m === dxR) pos.x = maxX;
      else if (m === dzL) pos.z = minZ;
      else pos.z = maxZ;
      hit = true;
    }
  }
  for (const o of CITY_OBSTACLES) {
    const dx = pos.x - o.x;
    const dz = pos.z - o.z;
    const rr = o.r + radius;
    const d2 = dx * dx + dz * dz;
    if (d2 < rr * rr) {
      if (d2 > 1e-8) {
        const d = Math.sqrt(d2);
        const push = rr - d;
        pos.x += (dx / d) * push;
        pos.z += (dz / d) * push;
      } else {
        pos.x += rr;
      }
      hit = true;
    }
  }
  return hit;
}

/** Random free point on an annulus around (cx, cz). */
export function spawnPointAround(cx: number, cz: number, minR: number, maxR: number, radius = 0.7): { x: number; z: number } {
  const lim = WORLD.HALF - radius - 0.4;
  for (let i = 0; i < 36; i++) {
    const a = Math.random() * TAU;
    const r = minR + Math.random() * Math.max(0, maxR - minR);
    const x = clamp(cx + Math.sin(a) * r, -lim, lim);
    const z = clamp(cz + Math.cos(a) * r, -lim, lim);
    if (isFree(x, z, radius)) return { x, z };
  }
  for (let i = 0; i < 48; i++) {
    const x = (Math.random() * 2 - 1) * lim;
    const z = (Math.random() * 2 - 1) * lim;
    if (isFree(x, z, radius)) return { x, z };
  }
  return { x: 0, z: WORLD.SPAWN_Z };
}

/** True if a point is inside a building or outside the city (used by projectiles). */
export function pointBlocked(x: number, y: number, z: number): boolean {
  if (Math.abs(x) > WORLD.HALF || Math.abs(z) > WORLD.HALF || y <= 0.02) return true;
  for (const b of BUILDINGS) {
    if (y <= b.h && x > b.x - b.w / 2 && x < b.x + b.w / 2 && z > b.z - b.d / 2 && z < b.z + b.d / 2) return true;
  }
  return false;
}

/** 2D line of sight / obstacle check between two ground points. */
export function segmentBlocked(ax: number, az: number, bx: number, bz: number, margin = 0.3): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  for (const b of BUILDINGS) {
    const minX = b.x - b.w / 2 - margin;
    const maxX = b.x + b.w / 2 + margin;
    const minZ = b.z - b.d / 2 - margin;
    const maxZ = b.z + b.d / 2 + margin;
    let tmin = 0;
    let tmax = 1;
    if (Math.abs(dx) < 1e-8) {
      if (ax < minX || ax > maxX) continue;
    } else {
      let t1 = (minX - ax) / dx;
      let t2 = (maxX - ax) / dx;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) continue;
    }
    if (Math.abs(dz) < 1e-8) {
      if (az < minZ || az > maxZ) continue;
    } else {
      let t1 = (minZ - az) / dz;
      let t2 = (maxZ - az) / dz;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) continue;
    }
    return true;
  }
  return false;
}

export interface CityRayHit {
  t: number;
  kind: 'floor' | 'building';
  x: number;
  y: number;
  z: number;
}

function rayBox(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
): number {
  let tmin = 0;
  let tmax = Infinity;
  // X
  if (Math.abs(dx) < 1e-8) {
    if (ox < minX || ox > maxX) return -1;
  } else {
    let t1 = (minX - ox) / dx;
    let t2 = (maxX - ox) / dx;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return -1;
  }
  // Y
  if (Math.abs(dy) < 1e-8) {
    if (oy < minY || oy > maxY) return -1;
  } else {
    let t1 = (minY - oy) / dy;
    let t2 = (maxY - oy) / dy;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return -1;
  }
  // Z
  if (Math.abs(dz) < 1e-8) {
    if (oz < minZ || oz > maxZ) return -1;
  } else {
    let t1 = (minZ - oz) / dz;
    let t2 = (maxZ - oz) / dz;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return -1;
  }
  if (tmax < 0) return -1;
  return tmin > 0.001 ? tmin : 0.001;
}

/** Hitscan ray against the ground plane and all buildings. */
export function raycastCity(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number): CityRayHit | null {
  let bestT = maxDist;
  let kind: 'floor' | 'building' | null = null;
  if (dir.y < -0.0001) {
    const t = -(origin.y - 0.04) / dir.y;
    if (t > 0.001 && t < bestT) {
      bestT = t;
      kind = 'floor';
    }
  }
  for (const b of BUILDINGS) {
    const t = rayBox(
      origin.x,
      origin.y,
      origin.z,
      dir.x,
      dir.y,
      dir.z,
      b.x - b.w / 2,
      0,
      b.z - b.d / 2,
      b.x + b.w / 2,
      b.h,
      b.z + b.d / 2,
    );
    if (t > 0 && t < bestT) {
      bestT = t;
      kind = 'building';
    }
  }
  if (!kind) return null;
  return { t: bestT, kind, x: origin.x + dir.x * bestT, y: origin.y + dir.y * bestT, z: origin.z + dir.z * bestT };
}

/**
 * Steering helper for enemies: direct unit vector toward the target, or a
 * tangent around the first blocking building so simple AI can navigate streets.
 */
export function segmentSteer(ax: number, az: number, bx: number, bz: number): { blocked: boolean; nx: number; nz: number } {
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz) || 1;
  const dirX = dx / len;
  const dirZ = dz / len;
  let bestT = Infinity;
  let hit: CityBuilding | null = null;
  for (const b of BUILDINGS) {
    const minX = b.x - b.w / 2 - 0.35;
    const maxX = b.x + b.w / 2 + 0.35;
    const minZ = b.z - b.d / 2 - 0.35;
    const maxZ = b.z + b.d / 2 + 0.35;
    let tmin = 0;
    let tmax = 1;
    if (Math.abs(dx) < 1e-8) {
      if (ax < minX || ax > maxX) continue;
    } else {
      let t1 = (minX - ax) / dx;
      let t2 = (maxX - ax) / dx;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) continue;
    }
    if (Math.abs(dz) < 1e-8) {
      if (az < minZ || az > maxZ) continue;
    } else {
      let t1 = (minZ - az) / dz;
      let t2 = (maxZ - az) / dz;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) continue;
    }
    if (tmin < bestT) {
      bestT = tmin;
      hit = b;
    }
  }
  if (!hit) return { blocked: false, nx: dirX, nz: dirZ };
  const cross = dx * (hit.z - az) - dz * (hit.x - ax);
  const side = cross > 0 ? -1 : 1;
  let sx = -dirZ * side * 0.9 + dirX * 0.1;
  let sz = dirX * side * 0.9 + dirZ * 0.1;
  const sl = Math.hypot(sx, sz) || 1;
  sx /= sl;
  sz /= sl;
  return { blocked: true, nx: sx, nz: sz };
}

// ------------------------------------------------------------------ enemy flow field

const FLOW_CELL = 4;
const FLOW_GRID = Math.ceil((WORLD.HALF * 2) / FLOW_CELL);
let flowWalkable: Uint8Array | null = null;
const flowDist = new Int16Array(FLOW_GRID * FLOW_GRID);
const flowQueue = new Int32Array(FLOW_GRID * FLOW_GRID);

function ensureFlowWalkable(): Uint8Array {
  if (flowWalkable) return flowWalkable;
  flowWalkable = new Uint8Array(FLOW_GRID * FLOW_GRID);
  for (let iz = 0; iz < FLOW_GRID; iz++) {
    for (let ix = 0; ix < FLOW_GRID; ix++) {
      const cx = -WORLD.HALF + (ix + 0.5) * FLOW_CELL;
      const cz = -WORLD.HALF + (iz + 0.5) * FLOW_CELL;
      flowWalkable[iz * FLOW_GRID + ix] = isFree(cx, cz, 0.95) ? 1 : 0;
    }
  }
  return flowWalkable;
}

const flowIdx = (x: number, z: number): number => {
  const ix = clamp(Math.floor((x + WORLD.HALF) / FLOW_CELL), 0, FLOW_GRID - 1);
  const iz = clamp(Math.floor((z + WORLD.HALF) / FLOW_CELL), 0, FLOW_GRID - 1);
  return iz * FLOW_GRID + ix;
};

/** Recompute shortest-path distances to the player's cell for enemy steering. */
export function updateFlowField(tx: number, tz: number): void {
  const walk = ensureFlowWalkable();
  flowDist.fill(-1);
  let start = flowIdx(tx, tz);
  if (!walk[start]) {
    // Player hugging a wall / in an alley: seed from nearest walkable cell.
    let found = -1;
    for (let r = 1; r <= 4 && found < 0; r++) {
      const ix = clamp(Math.floor((tx + WORLD.HALF) / FLOW_CELL), 0, FLOW_GRID - 1);
      const iz = clamp(Math.floor((tz + WORLD.HALF) / FLOW_CELL), 0, FLOW_GRID - 1);
      for (let dz = -r; dz <= r && found < 0; dz++) {
        for (let dx = -r; dx <= r && found < 0; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
          const nx = ix + dx;
          const nz = iz + dz;
          if (nx < 0 || nz < 0 || nx >= FLOW_GRID || nz >= FLOW_GRID) continue;
          if (walk[nz * FLOW_GRID + nx]) found = nz * FLOW_GRID + nx;
        }
      }
    }
    if (found < 0) return;
    start = found;
  }
  let head = 0;
  let tail = 0;
  flowDist[start] = 0;
  flowQueue[tail++] = start;
  while (head < tail) {
    const cur = flowQueue[head++]!;
    const cx = cur % FLOW_GRID;
    const cz = (cur / FLOW_GRID) | 0;
    const d = flowDist[cur]!;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const nx = cx + dx;
        const nz = cz + dz;
        if (nx < 0 || nz < 0 || nx >= FLOW_GRID || nz >= FLOW_GRID) continue;
        const ni = nz * FLOW_GRID + nx;
        if (!walk[ni] || flowDist[ni]! >= 0) continue;
        if (dx && dz && (!walk[cz * FLOW_GRID + nx] || !walk[nz * FLOW_GRID + cx])) continue;
        flowDist[ni] = d + 1;
        flowQueue[tail++] = ni;
      }
    }
  }
}

/** Unit direction toward the next cell on the flow field; false if none needed/found. */
export function sampleFlow(x: number, z: number, out: { x: number; z: number }): boolean {
  ensureFlowWalkable();
  const idx = flowIdx(x, z);
  const ix = idx % FLOW_GRID;
  const iz = (idx / FLOW_GRID) | 0;
  const cur = flowDist[idx]!;
  if (cur === 0) return false;
  let best = cur >= 0 ? cur : Infinity;
  let bx = -1;
  let bz = -1;
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dz) continue;
      const nx = ix + dx;
      const nz = iz + dz;
      if (nx < 0 || nz < 0 || nx >= FLOW_GRID || nz >= FLOW_GRID) continue;
      const ni = nz * FLOW_GRID + nx;
      const d = flowDist[ni]!;
      if (d < 0 || d >= best) continue;
      if (dx && dz && (!flowWalkable![iz * FLOW_GRID + nx] || !flowWalkable![nz * FLOW_GRID + ix])) continue;
      best = d;
      bx = nx;
      bz = nz;
    }
  }
  if (bx < 0) {
    // Stuck in a blocked cell: head to the closest reachable cell center.
    let bestD = Infinity;
    let targetX = x;
    let targetZ = z;
    for (let dz = -2; dz <= 2; dz++) {
      for (let dx = -2; dx <= 2; dx++) {
        const nx = ix + dx;
        const nz = iz + dz;
        if (nx < 0 || nz < 0 || nx >= FLOW_GRID || nz >= FLOW_GRID) continue;
        const d = flowDist[nz * FLOW_GRID + nx]!;
        if (d < 0) continue;
        const cx = -WORLD.HALF + (nx + 0.5) * FLOW_CELL;
        const cz = -WORLD.HALF + (nz + 0.5) * FLOW_CELL;
        const dd = Math.hypot(cx - x, cz - z) + d * 0.5;
        if (dd < bestD) {
          bestD = dd;
          targetX = cx;
          targetZ = cz;
        }
      }
    }
    const lx = targetX - x;
    const lz = targetZ - z;
    const l = Math.hypot(lx, lz);
    if (l < 0.05) return false;
    out.x = lx / l;
    out.z = lz / l;
    return true;
  }
  const cx = -WORLD.HALF + (bx + 0.5) * FLOW_CELL;
  const cz = -WORLD.HALF + (bz + 0.5) * FLOW_CELL;
  const lx = cx - x;
  const lz = cz - z;
  const l = Math.hypot(lx, lz) || 1;
  out.x = lx / l;
  out.z = lz / l;
  return true;
}
