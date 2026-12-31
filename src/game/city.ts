import * as THREE from 'three';
import { DISTRICTS, WORLD } from './constants';
import { LANDMARK_OBSTACLES, HILLS } from './landmarks';
import { terrainHeight, walkHeight } from './terrain';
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

export interface LampPost {
  x: number;
  z: number;
  rotY: number;
  alt: boolean;
}

/** Street lamp positions shared by world rendering and collision (48 lamps, ~17 m spacing). */
export const LAMP_POSTS: LampPost[] = (() => {
  const out: LampPost[] = [];
  const ts = [-51, -17, 17, 51];
  for (const s of [-34, 0, 34]) {
    for (const t of ts) {
      const alt = Math.round((Math.abs(t) + Math.abs(s)) / 17) % 2 === 0;
      out.push({ x: s - 5.45, z: t, rotY: 0, alt });
      out.push({ x: s + 5.45, z: t, rotY: Math.PI, alt: !alt });
      // The lamp at (-17, 28.55) would stand mid-approach to Vermilion Bridge; set it beside the exit.
      const hx = s === 34 && t === -17 ? -22.2 : t;
      out.push({ x: hx, z: s - 5.45, rotY: Math.PI / 2, alt });
      out.push({ x: t, z: s + 5.45, rotY: -Math.PI / 2, alt: !alt });
    }
  }
  return out;
})();

export interface SignPost {
  x: number;
  z: number;
  rotY: number;
  variant: 'sector' | 'city' | 'warning';
}

/** Grounded wooden cartouches on lane shoulders. */
export const SIGN_POSTS: SignPost[] = [
  { x: 5.9, z: 8.6, rotY: -Math.PI / 2, variant: 'city' },
  { x: -5.9, z: 8.6, rotY: Math.PI / 2, variant: 'warning' },
  { x: 5.9, z: -8.6, rotY: -Math.PI / 2, variant: 'sector' },
  { x: -5.9, z: -8.6, rotY: Math.PI / 2, variant: 'city' },
  { x: 5.9, z: 25, rotY: -Math.PI / 2, variant: 'warning' },
  { x: -5.9, z: -25, rotY: Math.PI / 2, variant: 'sector' },
];

export interface CityObstacle {
  x: number;
  z: number;
  r: number;
}

export interface VillagePine {
  x: number;
  z: number;
  h: number;
  seed: number;
}
export interface VillageShrub {
  x: number;
  z: number;
  s: number;
  seed: number;
}
export interface VillageFence {
  x: number;
  z: number;
  rotY: number;
  len: number;
}
export interface VillageField {
  x: number;
  z: number;
  w: number;
  d: number;
  rotY: number;
  crop: number;
}

const LAMP_RADIUS = 0.2;
const GATE_PILLAR_RADIUS = 0.38;
const SIGN_RADIUS = 0.28;

const LANE_AXES = [-34, 0, 34] as const;
const laneDist = (x: number, z: number): number => {
  let best = Infinity;
  for (const s of LANE_AXES) {
    const dx = Math.abs(x - s);
    const dz = Math.abs(z - s);
    if (dx < best) best = dx;
    if (dz < best) best = dz;
  }
  return best;
};
const nearDistrict = (x: number, z: number, r: number): boolean => {
  for (const d of DISTRICTS) {
    if (Math.hypot(x - d.x, z - d.z) < r) return true;
  }
  return false;
};

const ALL_STYLES: readonly BuildingStyle[] = ['office', 'apartment', 'industrial', 'shop', 'civic', 'loft'];
const DISTRICT_STYLES: readonly BuildingStyle[] = ['shop', 'civic', 'apartment', 'loft', 'office'];
const BOSS_SMALL_STYLES: readonly BuildingStyle[] = ['shop', 'civic', 'apartment'];
const SPIRE_STYLES: readonly BuildingStyle[] = ['tower'];
/** Three fixed 3F village landmarks: one pagoda and two watchtowers. */
const FIXED_LANDMARKS: Record<string, BuildingStyle> = {
  '51,51': 'tower',
  '-17,51': 'deco',
  '-17,-51': 'deco',
};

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
  tower: { floors: [3, 3], floorH: [3.1, 3.2], bay: [2.4, 2.6], size: [5.4, 6.2] },
  office: { floors: [1, 2], floorH: [3.1, 3.25], bay: [2.55, 2.8], size: [5.4, 6.8] },
  apartment: { floors: [1, 2], floorH: [3.1, 3.25], bay: [2.7, 3.0], size: [5.8, 7.0] },
  industrial: { floors: [1, 2], floorH: [3.1, 3.25], bay: [2.9, 3.0], size: [6.2, 7.6] },
  shop: { floors: [1, 2], floorH: [3.1, 3.25], bay: [2.5, 2.8], size: [4.8, 6.2] },
  deco: { floors: [3, 3], floorH: [3.1, 3.2], bay: [2.4, 2.6], size: [4.6, 5.4] },
  civic: { floors: [1, 2], floorH: [3.1, 3.25], bay: [2.7, 3.0], size: [5.6, 7.2] },
  loft: { floors: [1, 2], floorH: [3.1, 3.25], bay: [2.6, 2.85], size: [4.4, 5.6] },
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
    const storeys = hi > lo ? (rng() < 0.6 ? lo : hi) : lo;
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
      floors: Math.max(1, Math.round(h / 3.2)),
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
          // Boss keep: a 5-storey pagoda-style tenshu, not a modern high-rise.
          const spireStyle = pickStyle(used, SPIRE_STYLES, Infinity);
          add(xc + corners[0]![0] * 7.2, zc + corners[0]![1] * 7.2, 7.2, 7.2, spireStyle, undefined, [5, 5]);
          const smallStyle = pickStyle(used, BOSS_SMALL_STYLES, 0);
          add(xc + corners[1]![0] * 7.7, zc + corners[1]![1] * 7.7, 4.6, 4.6, smallStyle, 2);
        } else {
          const count = rng() < 0.55 ? 2 : 1;
          for (let k = 0; k < count; k++) {
            const s = 4.6 + rng() * 0.9;
            const d = s * (0.85 + rng() * 0.3);
            const style = pickStyle(used, DISTRICT_STYLES, 0);
            add(xc + corners[k]![0] * 7.6, zc + corners[k]![1] * 7.6, s, d, style, 2);
          }
        }
        continue;
      }
      // Regular block: 2-3 detached village houses on jittered quadrant lots, one yard left open.
      const lots: Array<[number, number]> = [
        [-5.0, -5.0],
        [5.0, -5.0],
        [-5.0, 5.0],
        [5.0, 5.0],
      ];
      for (let i = lots.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = lots[i]!;
        lots[i] = lots[j]!;
        lots[j] = tmp;
      }
      const fixed = FIXED_LANDMARKS[`${xc},${zc}`];
      const want = rng() < 0.65 ? 2 : 3;
      for (let k = 0; k < want; k++) {
        const lot = lots[k]!;
        const jx = (rng() - 0.5) * 0.8;
        const jz = (rng() - 0.5) * 0.8;
        const style = k === 0 && fixed ? fixed : pickStyle(used, ALL_STYLES, 0);
        if (k === 0 && fixed) used.add(fixed);
        const spec = STYLE_SPECS[style];
        let w = spec.size[0] + rng() * (spec.size[1] - spec.size[0]);
        let d = spec.size[0] + rng() * (spec.size[1] - spec.size[0]);
        if (style === 'tower' || style === 'deco') {
          w = Math.min(w, 5.6);
          d = Math.min(d, 5.6);
        }
        add(xc + lot[0] + jx, zc + lot[1] + jz, w, d, style);
      }
    }
  }
  return out;
})();

const baseObstacles: CityObstacle[] = (() => {
  const out: CityObstacle[] = [];
  for (const lamp of LAMP_POSTS) out.push({ x: lamp.x, z: lamp.z, r: LAMP_RADIUS });
  for (const gz of GATE_Z) {
    out.push({ x: -GATE_PILLAR_X, z: gz, r: GATE_PILLAR_RADIUS });
    out.push({ x: GATE_PILLAR_X, z: gz, r: GATE_PILLAR_RADIUS });
  }
  for (const s of SIGN_POSTS) out.push({ x: s.x, z: s.z, r: SIGN_RADIUS });
  for (const o of LANDMARK_OBSTACLES) out.push({ x: o.x, z: o.z, r: o.r });
  return out;
})();

/** Base collision test used while placing village props (building + static obstacle circles). */
function propSpotFree(x: number, z: number, r: number, extra: CityObstacle[], fieldKeepouts: CityObstacle[] = []): boolean {
  if (Math.abs(x) > WORLD.HALF - 1.5 || Math.abs(z) > WORLD.HALF - 1.5) return false;
  if (laneDist(x, z) < 5.8 + r) return false;
  if (nearDistrict(x, z, 9.5)) return false;
  if (Math.hypot(x - WORLD.SPAWN_X, z - WORLD.SPAWN_Z) < 6) return false;
  for (const b of BUILDINGS) {
    if (
      x > b.x - b.w / 2 - r - 0.9 &&
      x < b.x + b.w / 2 + r + 0.9 &&
      z > b.z - b.d / 2 - r - 0.9 &&
      z < b.z + b.d / 2 + r + 0.9
    ) {
      return false;
    }
  }
  for (const o of baseObstacles) {
    const dx = x - o.x;
    const dz = z - o.z;
    const rr = o.r + r + 0.8;
    if (dx * dx + dz * dz < rr * rr) return false;
  }
  for (const o of extra) {
    const dx = x - o.x;
    const dz = z - o.z;
    const rr = o.r + r + 0.7;
    if (dx * dx + dz * dz < rr * rr) return false;
  }
  for (const o of fieldKeepouts) {
    const dx = x - o.x;
    const dz = z - o.z;
    const rr = o.r + r + 0.8;
    if (dx * dx + dz * dz < rr * rr) return false;
  }
  return true;
}

/** Deterministic village greenery, fields and fences with collision for solid props. */
const villageLayout = (() => {
  const rng = makeRng(0x71a9e);
  const extra: CityObstacle[] = [];
  const fieldKeepouts: CityObstacle[] = [];
  // Keep farms away from flower hills.
  for (const [hx, hz, hr] of HILLS) fieldKeepouts.push({ x: hx, z: hz, r: hr });
  const pines: VillagePine[] = [];
  const shrubs: VillageShrub[] = [];
  const fences: VillageFence[] = [];
  const fields: VillageField[] = [];

  const sample = (r: number, maxTries = 260): [number, number] | null => {
    for (let i = 0; i < maxTries; i++) {
      const x = (rng() * 2 - 1) * (WORLD.HALF - 3);
      const z = (rng() * 2 - 1) * (WORLD.HALF - 3);
      if (propSpotFree(x, z, r, extra, fieldKeepouts)) return [x, z];
    }
    return null;
  };

  for (let i = 0; i < 15; i++) {
    const rotY = rng() < 0.5 ? 0 : Math.PI / 2;
    const w = 4.6 + rng() * 1.8;
    const d = 3.8 + rng() * 1.8;
    const r = Math.max(w, d) * 0.5 + 0.6;
    const spot = sample(r, 360);
    if (!spot) continue;
    fields.push({ x: spot[0], z: spot[1], w, d, rotY, crop: Math.floor(rng() * 3) });
    fieldKeepouts.push({ x: spot[0], z: spot[1], r: Math.min(w, d) * 0.42 });
  }
  for (let i = 0; i < 15; i++) {
    const rotY = Math.floor(rng() * 4) * (Math.PI / 2);
    const len = 3.4 + rng() * 2.0;
    const spot = sample(len * 0.5, 320);
    if (!spot) continue;
    const c = Math.cos(rotY);
    const s = Math.sin(rotY);
    let ok = true;
    for (const u of [-0.5, 0, 0.5]) {
      if (!propSpotFree(spot[0] + u * len * c, spot[1] - u * len * s, 0.3, extra, fieldKeepouts)) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    fences.push({ x: spot[0], z: spot[1], rotY, len });
    for (const u of [-0.5, 0, 0.5]) {
      extra.push({ x: spot[0] + u * len * c, z: spot[1] - u * len * s, r: 0.24 });
    }
  }
  for (let i = 0; i < 48; i++) {
    const spot = sample(0.55, 320);
    if (!spot) continue;
    const h = 4.0 + rng() * 2.6;
    pines.push({ x: spot[0], z: spot[1], h, seed: 100 + i });
    extra.push({ x: spot[0], z: spot[1], r: 0.45 });
  }
  for (let i = 0; i < 30; i++) {
    const spot = sample(0.2, 320);
    if (!spot) continue;
    shrubs.push({ x: spot[0], z: spot[1], s: 0.75 + rng() * 0.65, seed: 300 + i });
  }
  return { extra, fieldKeepouts, pines, shrubs, fences, fields };
})();

export const VILLAGE_PINES = villageLayout.pines;
export const VILLAGE_SHRUBS = villageLayout.shrubs;
export const VILLAGE_FENCES = villageLayout.fences;
export const VILLAGE_FIELDS = villageLayout.fields;

/** True when (x, z) lies inside any village field rectangle (inverse-rotated, optional margin). */
export function isInsideVillageField(x: number, z: number, margin = 0): boolean {
  for (const f of VILLAGE_FIELDS) {
    const dx = x - f.x;
    const dz = z - f.z;
    const c = Math.cos(f.rotY);
    const s = Math.sin(f.rotY);
    const lx = dx * c - dz * s;
    const lz = dx * s + dz * c;
    if (Math.abs(lx) <= f.w / 2 + margin && Math.abs(lz) <= f.d / 2 + margin) return true;
  }
  return false;
}

/** Solid street furniture + village props: lamp poles, gate pillars, landmarks, pines/fences. */
export const STATIC_OBSTACLES: CityObstacle[] = [...baseObstacles, ...villageLayout.extra];
export const CITY_OBSTACLES: CityObstacle[] = [...STATIC_OBSTACLES];

interface DynamicObstacle extends CityObstacle {
  height: number;
}

const dynamicObstacles = new Map<number, DynamicObstacle>();
let nextDynamicObstacleId = 1;
let flowWalkable: Uint8Array | null = null;

/** Runtime obstacle (Earth pillar): blocks collision/pathing/LOS/raycasts and rebuilds the flow field. */
export function addDynamicObstacle(x: number, z: number, radius: number, height: number): number {
  const id = nextDynamicObstacleId++;
  const obstacle: DynamicObstacle = { x, z, r: Math.max(0, radius), height: Math.max(0, height) };
  dynamicObstacles.set(id, obstacle);
  CITY_OBSTACLES.push(obstacle);
  flowWalkable = null;
  return id;
}

export function removeDynamicObstacle(id: number): void {
  const obstacle = dynamicObstacles.get(id);
  if (!obstacle) return;
  dynamicObstacles.delete(id);
  const idx = CITY_OBSTACLES.indexOf(obstacle);
  if (idx >= 0) CITY_OBSTACLES.splice(idx, 1);
  flowWalkable = null;
}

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

/** True if a point is inside a building, below terrain or outside the city (used by projectiles). */
export function pointBlocked(x: number, y: number, z: number): boolean {
  if (Math.abs(x) > WORLD.HALF || Math.abs(z) > WORLD.HALF || y <= terrainHeight(x, z) + 0.02) return true;
  for (const b of BUILDINGS) {
    const gy = terrainHeight(b.x, b.z);
    if (y <= gy + b.h + 0.8 && x > b.x - b.w / 2 && x < b.x + b.w / 2 && z > b.z - b.d / 2 && z < b.z + b.d / 2) return true;
  }
  for (const o of dynamicObstacles.values()) {
    const dx = x - o.x;
    const dz = z - o.z;
    if (dx * dx + dz * dz <= o.r * o.r && y <= walkHeight(o.x, o.z) + o.height) return true;
  }
  return false;
}

/** Parameter t in [0,1] of the first hit between segment A->B and a circle, or -1 if none. */
function segmentCircleT(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, r: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const fx = ax - cx;
  const fz = az - cz;
  const a = dx * dx + dz * dz;
  if (a < 1e-10) return fx * fx + fz * fz <= r * r ? 0 : -1;
  const b = 2 * (fx * dx + fz * dz);
  const c = fx * fx + fz * fz - r * r;
  if (c <= 0) return 0;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return -1;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  if (t < 0 || t > 1) return -1;
  return t;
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
  for (const o of dynamicObstacles.values()) {
    if (segmentCircleT(ax, az, bx, bz, o.x, o.z, o.r + margin) >= 0) return true;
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

/** Nearest positive hit distance of a ray against a finite vertical cylinder, or -1. */
function rayCylinder(
  origin: THREE.Vector3,
  dir: THREE.Vector3,
  cx: number,
  cz: number,
  r: number,
  minY: number,
  maxY: number,
): number {
  let best = -1;
  const ox = origin.x - cx;
  const oz = origin.z - cz;
  const a = dir.x * dir.x + dir.z * dir.z;
  const c = ox * ox + oz * oz - r * r;
  if (c <= 0 && origin.y >= minY && origin.y <= maxY) return 0.001;
  if (a > 1e-10) {
    const b = 2 * (ox * dir.x + oz * dir.z);
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      for (let k = 0; k < 2; k++) {
        const t = k === 0 ? (-b - sq) / (2 * a) : (-b + sq) / (2 * a);
        if (t <= 0.001 || (best >= 0 && t >= best)) continue;
        const y = origin.y + dir.y * t;
        if (y >= minY && y <= maxY) best = t;
      }
    }
  }
  if (Math.abs(dir.y) > 1e-8) {
    for (let cap = 0; cap < 2; cap++) {
      const y = cap === 0 ? minY : maxY;
      const t = (y - origin.y) / dir.y;
      if (t <= 0.001 || (best >= 0 && t >= best)) continue;
      const px = origin.x + dir.x * t - cx;
      const pz = origin.z + dir.z * t - cz;
      if (px * px + pz * pz <= r * r) best = t;
    }
  }
  return best;
}

/** Hitscan ray against the terrain and all buildings. */
export function raycastCity(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number): CityRayHit | null {
  let bestT = maxDist;
  let kind: 'floor' | 'building' | null = null;
  if (dir.y < -0.0001) {
    // Fixed-point solve for ray vs terrainHeight (converges quickly on gentle slopes).
    let t = -(origin.y - terrainHeight(origin.x, origin.z)) / dir.y;
    for (let i = 0; i < 4; i++) {
      if (t <= 0 || t > maxDist * 1.5) break;
      const gx = origin.x + dir.x * t;
      const gz = origin.z + dir.z * t;
      t = (origin.y - (terrainHeight(gx, gz) + 0.03)) / -dir.y;
    }
    if (t > 0.001 && t < bestT) {
      bestT = t;
      kind = 'floor';
    }
  }
  for (const b of BUILDINGS) {
    const gy = terrainHeight(b.x, b.z);
    const t = rayBox(
      origin.x,
      origin.y,
      origin.z,
      dir.x,
      dir.y,
      dir.z,
      b.x - b.w / 2,
      gy - 0.8,
      b.z - b.d / 2,
      b.x + b.w / 2,
      gy + b.h + 0.9,
      b.z + b.d / 2,
    );
    if (t > 0 && t < bestT) {
      bestT = t;
      kind = 'building';
    }
  }
  for (const o of dynamicObstacles.values()) {
    const gy = walkHeight(o.x, o.z);
    const t = rayCylinder(origin, dir, o.x, o.z, o.r, gy, gy + o.height);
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
  let hitX = 0;
  let hitZ = 0;
  let hit = false;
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
      hitX = b.x;
      hitZ = b.z;
      hit = true;
    }
  }
  for (const o of dynamicObstacles.values()) {
    const t = segmentCircleT(ax, az, bx, bz, o.x, o.z, o.r + 0.35);
    if (t >= 0 && t < bestT) {
      bestT = t;
      hitX = o.x;
      hitZ = o.z;
      hit = true;
    }
  }
  if (!hit) return { blocked: false, nx: dirX, nz: dirZ };
  const cross = dx * (hitZ - az) - dz * (hitX - ax);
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
