/**
 * Deterministic terrain field for the old-Japan city.
 * Pure math only: no THREE import, no Math.random, no side effects.
 * World height is built from rolling noise, district terraces, landmark
 * mounds, flattened lanes/pads, a boundary berm and an outer apron.
 */

export const TERRAIN = {
  HALF: 68,
  APRON: 260,
  OUTER_Y: -10,
  CANAL_Z: 25,
  CANAL_X0: -28,
  CANAL_X1: -6,
  CANAL_Z0: 22,
  CANAL_Z1: 28,
  LANE_COORDS: [-34, 0, 34] as const,
  LANE_HALF: 4.5,
  LANE_FADE: 4.0,
  BERM_START: 56,
  BERM_HEIGHT: 0.8,
} as const;

export interface TerrainBiome {
  grass: number;
  earth: number;
  stone: number;
  field: number;
}

/**
 * Vermilion Bridge deck footprint and gentle arch profile.
 * Shared by the landmark mesh (landmarks.ts) and walkHeight so both stay aligned.
 */
export const BRIDGE = {
  x: -17,
  z: 25,
  spanX: 4.2,
  spanZ: 5.6,
  /** Deck top height where the span meets the stone abutments. */
  endY: 0.4,
  /** Deck top height at the arch crown. */
  crownY: 1.0,
  /** Deck slab thickness (slab centre sits half of this below the top). */
  thickness: 0.14,
  /** Outer face of the stone abutment cap beyond each span end. */
  abutmentReach: 0.7,
  /** Length of the ground approach ramp beyond each abutment. */
  approach: 1.4,
} as const;

export interface HillMound {
  x: number;
  z: number;
  h: number;
  sigma: number;
}

/** Flower-hill mounds around Windmill Heights. */
export const HILL_MOUNDS: readonly HillMound[] = [
  { x: -62.6, z: -52.0, h: 1.0, sigma: 2.6 },
  { x: -52.0, z: -62.6, h: 1.0, sigma: 2.6 },
  { x: -39.6, z: -62.4, h: 0.84, sigma: 2.4 },
  { x: -63.0, z: -63.0, h: 1.18, sigma: 2.8 },
];

const WINDMILL_KNOLL: HillMound = { x: -43.4, z: -58.6, h: 2.2, sigma: 4.5 };
const SHRINE_TERRACE: HillMound = { x: -58.6, z: -58.6, h: 1.8, sigma: 4.0 };
const BUMPS: readonly HillMound[] = [WINDMILL_KNOLL, SHRINE_TERRACE, ...HILL_MOUNDS];

interface Terrace {
  x: number;
  z: number;
  h: number;
}

const TERRACES: readonly Terrace[] = [
  { x: -17, z: 17, h: 0.0 }, // Vermilion Bridge
  { x: -51, z: -17, h: 0.25 }, // Lantern Market
  { x: -51, z: -51, h: 1.4 }, // Windmill Heights
  { x: 17, z: -59, h: 0.8 }, // Moon Pagoda
  { x: 17, z: 9.8, h: 0.6 }, // Grand Torii
  { x: 0, z: 34, h: 0.0 }, // spawn / avenues
];
const TERRACE_INNER = 10;
const TERRACE_OUTER = 24;

interface PadHole {
  x: number;
  z: number;
  inner: number;
  outer: number;
}

interface Pad {
  x: number;
  z: number;
  r: number;
  fade: number;
  target: number;
  holes?: readonly PadHole[];
}

/** District beacon plazas. */
const PLAZAS: readonly Pad[] = [
  { x: -17, z: 17, r: 7, fade: 6, target: 0.0 },
  { x: -51, z: -17, r: 7, fade: 6, target: 0.25 },
  // Keep the knoll and flower hills out of the Windmill Heights plaza flattening.
  {
    x: -51,
    z: -51,
    r: 7,
    fade: 6,
    target: 1.4,
    holes: [
      { x: -43.4, z: -58.6, inner: 7, outer: 10 },
      { x: -58.6, z: -58.6, inner: 6.5, outer: 10 },
    ],
  },
  { x: 17, z: -51, r: 7, fade: 6, target: 0.8 }, // Moon Pagoda beacon
  { x: 17, z: 17, r: 7, fade: 6, target: 0.6 }, // Grand Torii beacon
];

/** Windmill knoll pad: applied before lanes so the avenue cuts cleanly along its base. */
const WINDMILL_PAD: Pad = {
  x: -43.4,
  z: -58.6,
  r: 4,
  fade: 2.5,
  target: 3.6,
  holes: HILL_MOUNDS.map((hm) => ({ x: hm.x, z: hm.z, inner: hm.sigma * 0.9, outer: hm.sigma * 0.9 + 2.5 })),
};

/** Landmark hard-standing pads. */
const PADS: readonly Pad[] = [
  { x: 17, z: -59, r: 7, fade: 3.5, target: 0.8 }, // pagoda
  { x: 17, z: 9.8, r: 6, fade: 3, target: 0.6 }, // grand torii
  { x: 0, z: 34, r: 6, fade: 2.5, target: 0.0 }, // avenue gate
  { x: 0, z: -34, r: 6, fade: 2.5, target: 0.0 },
  { x: -51, z: -8.2, r: 5, fade: 2.5, target: 0.25 }, // market gate
  { x: -43.4, z: -43.4, r: 5, fade: 2.5, target: 1.4 }, // wind gate
  { x: -58.6, z: -58.6, r: 4, fade: 2.5, target: 3.2 }, // shrine
  { x: -20.9, z: 20.9, r: 3, fade: 2, target: 0.0 }, // lantern tower
  { x: -17, z: 25, r: 4, fade: 2, target: 0.0 }, // bridge deck / rails
];

const STONE_SITES: ReadonlyArray<{ x: number; z: number; inner: number; outer: number }> = [
  { x: -17, z: 17, inner: 8, outer: 17 },
  { x: -51, z: -17, inner: 8, outer: 17 },
  { x: -51, z: -51, inner: 8, outer: 17 },
  { x: 17, z: -51, inner: 8, outer: 16 },
  { x: 17, z: 17, inner: 8, outer: 17 },
  { x: 17, z: -59, inner: 8, outer: 16 },
  { x: 17, z: 9.8, inner: 7, outer: 15 },
  { x: -43.4, z: -58.6, inner: 6, outer: 13 },
  { x: -58.6, z: -58.6, inner: 5, outer: 11 },
  { x: -20.9, z: 20.9, inner: 4, outer: 9 },
  { x: 0, z: 34, inner: 5, outer: 11 },
  { x: 0, z: -34, inner: 5, outer: 11 },
  { x: -51, z: -8.2, inner: 4, outer: 10 },
  { x: -43.4, z: -43.4, inner: 4, outer: 10 },
];

// ------------------------------------------------------------------ helpers

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(a: number, b: number, v: number): number {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
}

/** Integer -> [0,1) hash. */
function hash2(ix: number, iz: number): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iz | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Quintic value noise in [0,1]. */
function vnoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

/** 3-octave rolling base, biased so the playable square stays above ~-0.1 m. */
function rollingBase(x: number, z: number): number {
  const n1 = vnoise(x / 48 + 13.7, z / 48 - 4.2) * 2 - 1;
  const n2 = vnoise(x / 34 - 21.3, z / 34 + 17.9) * 2 - 1;
  const n3 = vnoise(x / 26 + 5.1, z / 26 + 31.4) * 2 - 1;
  return 0.28 + 0.24 * n1 + 0.1 * n2 + 0.04 * n3;
}

function terraceOffset(x: number, z: number): number {
  let sum = 0;
  for (const t of TERRACES) {
    if (t.h === 0) continue;
    const dx = x - t.x;
    const dz = z - t.z;
    const d2 = dx * dx + dz * dz;
    if (d2 >= TERRACE_OUTER * TERRACE_OUTER) continue;
    sum += t.h * (1 - smoothstep(TERRACE_INNER, TERRACE_OUTER, Math.sqrt(d2)));
  }
  return sum;
}

function gaussBump(x: number, z: number, b: HillMound): number {
  const dx = x - b.x;
  const dz = z - b.z;
  const q = (dx * dx + dz * dz) / (2 * b.sigma * b.sigma);
  return q > 14 ? 0 : b.h * Math.exp(-q);
}

function distToLaneCoord(v: number): number {
  let best = 1e9;
  for (const l of TERRAIN.LANE_COORDS) {
    const d = Math.abs(v - l);
    if (d < best) best = d;
  }
  return best;
}

function laneAltitude(x: number, z: number): number {
  const t = terraceOffset(x, z);
  return 0.22 * Math.tanh(t / 0.22);
}

function rectDistance(x: number, z: number, x0: number, x1: number, z0: number, z1: number): number {
  const dx = Math.max(x0 - x, 0, x - x1);
  const dz = Math.max(z0 - z, 0, z - z1);
  return Math.hypot(dx, dz);
}

function applyPad(h: number, x: number, z: number, p: Pad): number {
  const dx = x - p.x;
  const dz = z - p.z;
  const reach = p.r + p.fade;
  const d2 = dx * dx + dz * dz;
  if (d2 >= reach * reach) return h;
  let m = 1 - smoothstep(p.r, reach, Math.sqrt(d2));
  if (p.holes) {
    for (const hole of p.holes) {
      const hx = x - hole.x;
      const hz = z - hole.z;
      m *= smoothstep(hole.inner, hole.outer, Math.hypot(hx, hz));
      if (m <= 0) return h;
    }
  }
  return h + (p.target - h) * m;
}

// ------------------------------------------------------------------ public height / normal / slope

/** World-space ground height in metres. Valid everywhere; constant beyond r=280. */
export function terrainHeight(x: number, z: number): number {
  // 1-3: rolling base + district terraces + landmark mounds
  const base = rollingBase(x, z);
  let h = base + terraceOffset(x, z);
  for (const b of BUMPS) h += gaussBump(x, z, b);

  const dxLane = distToLaneCoord(x);
  const dzLane = distToLaneCoord(z);
  const laneD = Math.min(dxLane, dzLane);
  const s = Math.max(Math.abs(x), Math.abs(z));

  // Boundary berm (reduced along lane axes, behind the pagoda and around the flower hills).
  // Added before lanes so the reduced lane-berm is baked into the lane altitude.
  const edge = smoothstep(TERRAIN.BERM_START, TERRAIN.HALF, s);
  if (edge > 0) {
    const full = 2.55 + 0.6 * vnoise(x / 29 + 4.3, z / 29 - 9.1);
    let clear = smoothstep(TERRAIN.LANE_HALF, 11, laneD);
    clear = Math.max(clear, smoothstep(TERRAIN.HALF, TERRAIN.HALF + 10, s));
    clear = Math.min(clear, smoothstep(8, 15, Math.hypot(x - 17, z + 59)));
    for (const hm of HILL_MOUNDS) {
      const inner = hm.sigma * 1.4;
      const d = Math.hypot(x - hm.x, z - hm.z);
      if (d < inner + 4) clear = Math.min(clear, smoothstep(inner, inner + 4, d));
    }
    h += edge * (TERRAIN.BERM_HEIGHT + (full - TERRAIN.BERM_HEIGHT) * clear);
  }

  // Windmill knoll pad sits under the lane pass so the lane bank stays smooth.
  h = applyPad(h, x, z, WINDMILL_PAD);

  // Flatten lanes (the reduced berm along the lane axis is preserved in the target).
  const laneWX = 1 - smoothstep(TERRAIN.LANE_HALF, TERRAIN.LANE_HALF + TERRAIN.LANE_FADE, dxLane);
  const laneWZ = 1 - smoothstep(TERRAIN.LANE_HALF, TERRAIN.LANE_HALF + TERRAIN.LANE_FADE, dzLane);
  // Lanes only flatten inside the playable square; outside they fade into the apron.
  const laneW = Math.max(laneWX, laneWZ) * (1 - smoothstep(TERRAIN.HALF, TERRAIN.HALF + 8, s));
  if (laneW > 0) {
    const target = laneAltitude(x, z) + 0.12 * base + 0.03 * laneW + TERRAIN.BERM_HEIGHT * edge;
    h += (target - h) * laneW;
  }

  // Hard-standing pads and canal/bridge flat
  for (const p of PLAZAS) h = applyPad(h, x, z, p);
  const canalMask = 1 - smoothstep(0, 2.5, rectDistance(x, z, TERRAIN.CANAL_X0, TERRAIN.CANAL_X1, TERRAIN.CANAL_Z0, TERRAIN.CANAL_Z1));
  if (canalMask > 0) h += (0 - h) * canalMask;
  for (const p of PADS) h = applyPad(h, x, z, p);

  // Outer apron beyond the playable square
  const r = Math.hypot(x, z);
  if (r > 68 || s > TERRAIN.HALF) {
    const out = Math.max(0, s - TERRAIN.HALF);
    const fadeIn = smoothstep(0, 18, out);
    const fWindow = smoothstep(72, 88, r) * (1 - smoothstep(130, 152, r));
    if (fadeIn > 0 && fWindow > 0) {
      const n1 = vnoise(x / 46 + 55.1, z / 46 - 23.7);
      const n2 = vnoise(x / 21 - 8.8, z / 21 + 41.2);
      const fn = 0.65 * n1 + 0.35 * n2;
      h += 6 * smoothstep(0.18, 0.82, fn) * fWindow * fadeIn;
    }
    h -= 11.5 * smoothstep(145, 240, r);
    const far = smoothstep(250, 280, r);
    if (far > 0) h += (TERRAIN.OUTER_Y - h) * far;
  }

  return h;
}

/** Rendered bridge deck top height at world z (clamped to the span ends). */
export function bridgeDeckTop(z: number): number {
  const t = clamp01((z - (BRIDGE.z - BRIDGE.spanZ / 2)) / BRIDGE.spanZ);
  return BRIDGE.endY + (BRIDGE.crownY - BRIDGE.endY) * Math.sin(Math.PI * t);
}

/**
 * Walkable ground height in metres: terrain everywhere except over the Vermilion
 * Bridge, where it follows the rendered deck top and ramps smoothly up/down the
 * abutment approaches. Pure deterministic math (no THREE).
 */
export function walkHeight(x: number, z: number): number {
  const dx = Math.abs(x - BRIDGE.x);
  const dz = Math.abs(z - BRIDGE.z);
  const halfSpan = BRIDGE.spanZ / 2;
  const abutmentOuter = halfSpan + BRIDGE.abutmentReach;
  const outer = abutmentOuter + BRIDGE.approach;
  if (dx > BRIDGE.spanX / 2 || dz >= outer) return terrainHeight(x, z);
  if (dz <= halfSpan) return bridgeDeckTop(z);
  if (dz <= abutmentOuter) return BRIDGE.endY;
  const t = (outer - dz) / BRIDGE.approach;
  const s = t * t * (3 - 2 * t);
  const base = terrainHeight(x, z);
  return base + (BRIDGE.endY - base) * s;
}

function gradient(x: number, z: number, eps: number): [number, number] {
  const hx = (terrainHeight(x + eps, z) - terrainHeight(x - eps, z)) / (2 * eps);
  const hz = (terrainHeight(x, z + eps) - terrainHeight(x, z - eps)) / (2 * eps);
  return [hx, hz];
}

/** Finite-difference unit normal (y up). Fills and returns `out` when supplied. */
export function terrainNormal(
  x: number,
  z: number,
  out: { x: number; y: number; z: number } = { x: 0, y: 1, z: 0 },
): { x: number; y: number; z: number } {
  const [hx, hz] = gradient(x, z, 0.6);
  const inv = 1 / Math.hypot(hx, 1, hz);
  out.x = -hx * inv;
  out.y = inv;
  out.z = -hz * inv;
  return out;
}

/** Gradient magnitude sqrt((dh/dx)^2 + (dh/dz)^2). */
export function terrainSlope(x: number, z: number): number {
  const [hx, hz] = gradient(x, z, 0.6);
  return Math.hypot(hx, hz);
}

/** Smooth albedo weights summing to 1: grass yards, earth lanes, stone precincts, field plots. */
export function terrainBiome(x: number, z: number): TerrainBiome {
  const dxLane = distToLaneCoord(x);
  const dzLane = distToLaneCoord(z);
  const laneD = Math.min(dxLane, dzLane);
  const earthLane = 1 - smoothstep(TERRAIN.LANE_HALF, 8.5, laneD);
  const nPatch = vnoise(x / 38 + 3.7, z / 38 - 12.1);
  const earth = clamp01(earthLane * 1.5 + smoothstep(0.55, 0.85, nPatch) * 0.22);

  let stone = 0;
  for (const c of STONE_SITES) {
    const dx = x - c.x;
    const dz = z - c.z;
    if (dx * dx + dz * dz >= c.outer * c.outer) continue;
    const w = 1 - smoothstep(c.inner, c.outer, Math.hypot(dx, dz));
    if (w > stone) stone = w;
  }
  const canalD = rectDistance(x, z, TERRAIN.CANAL_X0, TERRAIN.CANAL_X1, TERRAIN.CANAL_Z0, TERRAIN.CANAL_Z1);
  if (canalD < 7) stone = Math.max(stone, 1 - smoothstep(0, 7, canalD));
  stone = Math.max(stone, smoothstep(0.38, 0.85, terrainSlope(x, z)));

  let field = 0;
  const ix = Math.min(3, Math.max(0, Math.round((x + 51) / 34)));
  const iz = Math.min(3, Math.max(0, Math.round((z + 51) / 34)));
  const dx = x - (-51 + 34 * ix);
  const dz = z - (-51 + 34 * iz);
  if (Math.abs(dx) < 11 && Math.abs(dz) < 11) {
    const qx = dx < 0 ? 0 : 1;
    const qz = dz < 0 ? 0 : 1;
    if (hash2(ix * 13 + qx * 5 + 71, iz * 17 + qz * 7 - 43) < 0.6) {
      const blockMask = (1 - smoothstep(8, 11, Math.abs(dx))) * (1 - smoothstep(8, 11, Math.abs(dz)));
      const quadFade = smoothstep(0.8, 2.6, Math.abs(dx)) * smoothstep(0.8, 2.6, Math.abs(dz));
      field = blockMask * quadFade * (1 - 0.85 * stone) * (1 - 0.9 * earthLane);
    }
  }

  let wG = 0.92 + 0.16 * (nPatch - 0.5);
  wG *= (1 - 0.85 * earth) * (1 - 0.9 * stone) * (1 - 0.85 * field);
  if (wG < 0) wG = 0;
  const wE = earth;
  const wS = stone * 1.15;
  const wF = field;
  const sum = wG + wE + wS + wF;
  if (sum <= 1e-6) return { grass: 1, earth: 0, stone: 0, field: 0 };
  return { grass: wG / sum, earth: wE / sum, stone: wS / sum, field: wF / sum };
}

/**
 * Uneven meadow density in [0, 1]: broad patches + medium clumps + fine grain,
 * remapped so some spots are nearly bald (~0.05) and others are lush (~1).
 * Pure deterministic math (no Math.random).
 */
export function grassDensity(x: number, z: number): number {
  const broad = vnoise(x / 21 + 7.3, z / 21 - 3.1);
  const medium = vnoise(x / 6.2 - 11.4, z / 6.2 + 5.7);
  const fine = vnoise(x / 2.6 + 3.3, z / 2.6 + 9.1);
  const n = broad * 0.58 + medium * 0.3 + fine * 0.12;
  return smoothstep(0.3, 0.72, n);
}
