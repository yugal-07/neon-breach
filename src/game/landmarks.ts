import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeRng, TAU } from './utils';

export interface LandmarksHandle {
  update(dt: number, elapsed: number): void;
  dispose(): void;
}

type RGB = readonly [number, number, number];
const lin = (hex: string): RGB => {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
};

const INK = lin('#1A1714');
const VERM = lin('#C8402A');
const VERM_DARK = lin('#8E2B1E');
const WOOD = lin('#6B4423');
const WOOD_DARK = lin('#3A2416');
const WOOD_LIGHT = lin('#9A6A3A');
const STONE = lin('#8F8268');
const STONE_DARK = lin('#5F5646');
const STONE_LIGHT = lin('#B9AB8C');
const WASHI = lin('#F1E6CC');
const GOLD = lin('#C8963E');
const GLOW = lin('#FFD98A');
const MOSS = lin('#5E7B3D');
const MOSS_DARK = lin('#3D5428');
const PINE = lin('#2F4A2A');
const PINE_LIGHT = lin('#48663A');
const TEAL = lin('#2F8585');
const TEAL_DEEP = lin('#1F5E62');
const TEAL_LIGHT = lin('#59A8A0');
const CLIFF = lin('#B08A5A');
const CLIFF_DARK = lin('#7A5C3A');
const HILL = lin('#6E9448');
const HILL_LIGHT = lin('#8DB05E');
const FLOWER_PINK = lin('#D9778A');
const FLOWER_WHITE = lin('#F4EEDC');
const FLOWER_YELLOW = lin('#E8C25A');
const WATER_DARK = lin('#245E63');
const WATER_LIGHT = lin('#4F9E9B');

interface GeoCtx {
  detail: THREE.BufferGeometry[];
  glow: THREE.BufferGeometry[];
}

interface Rot {
  rx?: number;
  ry?: number;
  rz?: number;
  glow?: boolean;
  seg?: number;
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

function push(ctx: GeoCtx, g: THREE.BufferGeometry, x: number, y: number, z: number, c: RGB, o: Rot = {}): void {
  if (o.rx) g.rotateX(o.rx);
  if (o.rz) g.rotateZ(o.rz);
  if (o.ry) g.rotateY(o.ry);
  g.translate(x, y, z);
  ctx[o.glow ? 'glow' : 'detail'].push(paint(g, c));
}

function box(ctx: GeoCtx, w: number, h: number, d: number, x: number, y: number, z: number, c: RGB, o: Rot = {}): void {
  push(ctx, new THREE.BoxGeometry(w, h, d), x, y, z, c, o);
}

function cyl(
  ctx: GeoCtx,
  rTop: number,
  rBot: number,
  h: number,
  x: number,
  y: number,
  z: number,
  c: RGB,
  o: Rot = {},
): void {
  push(ctx, new THREE.CylinderGeometry(rTop, rBot, h, o.seg ?? 10), x, y, z, c, o);
}

function cone(ctx: GeoCtx, r: number, h: number, x: number, y: number, z: number, c: RGB, o: Rot = {}): void {
  push(ctx, new THREE.ConeGeometry(r, h, o.seg ?? 7), x, y, z, c, o);
}

function sphere(
  ctx: GeoCtx,
  r: number,
  x: number,
  y: number,
  z: number,
  c: RGB,
  o: Rot = {},
  sx = 1,
  sy = 1,
  sz = 1,
): void {
  const g = new THREE.SphereGeometry(r, 8, 6);
  g.scale(sx, sy, sz);
  push(ctx, g, x, y, z, c, o);
}

/** Hanging paper lantern merged into the glow/detail bags (pivot at the bracket). */
function addLantern(
  ctx: GeoCtx,
  x: number,
  y: number,
  z: number,
  r = 0.2,
  paper: RGB = GLOW,
  cord = 0.3,
): void {
  const h = r * 1.9;
  const top = y - cord;
  const cy = top - h / 2;
  cyl(ctx, r * 0.86, r * 0.86, h, x, cy, z, paper, { seg: 10, glow: true });
  cyl(ctx, r * 1.08, r * 1.08, 0.06, x, top, z, INK, { seg: 10 });
  cyl(ctx, r * 0.92, r * 0.92, 0.06, x, cy - h / 2, z, INK, { seg: 10 });
  if (cord > 0) box(ctx, 0.035, cord, 0.035, x, y - cord / 2, z, INK);
  box(ctx, 0.04, 0.2, 0.04, x, cy - h / 2 - 0.1, z, VERM);
}

/** Static bracket arm + hanging lantern on a post or beam. */
function addArmLantern(ctx: GeoCtx, x: number, y: number, z: number, armDir: number, r = 0.2, paper: RGB = GLOW): void {
  box(ctx, 0.07, 0.07, 0.42, x, y + 0.06, z + armDir * 0.18, WOOD_DARK);
  box(ctx, 0.035, 0.3, 0.035, x, y - 0.1, z + armDir * 0.36, INK);
  addLantern(ctx, x, y - 0.22, z + armDir * 0.36, r, paper, 0.06);
}

function addPine(ctx: GeoCtx, x: number, z: number, h: number, seed = 1): void {
  const rng = makeRng(seed * 7919 + 13);
  cyl(ctx, 0.15, 0.26, h * 0.56, x, h * 0.28, z, WOOD_DARK, { seg: 6 });
  const layers = 4;
  for (let i = 0; i < layers; i++) {
    const t = i / (layers - 1);
    const r = h * (0.3 - t * 0.14) * (0.85 + rng() * 0.3);
    const px = x + (rng() - 0.5) * 0.5;
    const pz = z + (rng() - 0.5) * 0.5;
    cone(ctx, r, h * 0.28, px, h * (0.46 + t * 0.36), pz, i % 2 === 0 ? PINE : PINE_LIGHT, { seg: 7, ry: rng() * TAU });
  }
}

/** Tan weathered rock outcrop with mossy cap. */
function addCliff(ctx: GeoCtx, x: number, z: number, w: number, h: number, d: number, seed = 1): void {
  const rng = makeRng(seed * 3571 + 29);
  for (let i = 0; i < 4; i++) {
    const hh = h * (0.55 + rng() * 0.55);
    const ww = w * (0.28 + rng() * 0.24);
    const dd = d * (0.32 + rng() * 0.22);
    const g = new THREE.CylinderGeometry(ww * 0.62, ww * 0.92, hh, 6, 1);
    g.scale(1, 1, dd / ww);
    push(ctx, g, x + (rng() - 0.5) * w * 0.6, hh * 0.46, z + (rng() - 0.5) * d * 0.4, i % 2 === 0 ? CLIFF : CLIFF_DARK, {
      ry: rng() * TAU,
      rx: (rng() - 0.5) * 0.14,
    });
  }
  sphere(ctx, w * 0.34, x, h * 0.9, z, MOSS, { ry: rng() * TAU }, 1, 0.22, 0.7);
  sphere(ctx, w * 0.24, x + w * 0.26, h * 0.62, z + d * 0.1, MOSS_DARK, { ry: rng() * TAU }, 1, 0.2, 0.6);
}

/** Vermilion torii gate (generic, used at district approaches and the grand torii). */
function addTorii(
  ctx: GeoCtx,
  cx: number,
  cz: number,
  span: number,
  height: number,
  opts: { lanterns?: boolean; shimenawa?: boolean; plaque?: boolean } = {},
): void {
  const hx = span / 2;
  const pillarW = Math.max(0.34, span * 0.065);
  const nukiY = height * 0.76;
  const shimakiY = height * 0.96;
  for (const sx of [-1, 1]) {
    const px = cx + sx * hx;
    cyl(ctx, pillarW * 0.48, pillarW * 0.58, height * 0.97, px, height * 0.485, cz, VERM, { seg: 10 });
    cyl(ctx, pillarW * 0.66, pillarW * 0.74, height * 0.1, px, height * 0.05, cz, INK, { seg: 10 });
  }
  box(ctx, span * 1.08, height * 0.06, pillarW * 1.05, cx, nukiY, cz, VERM);
  box(ctx, span * 1.16, height * 0.05, pillarW * 1.6, cx, shimakiY, cz, VERM);
  // Curved kasagi top beam with upturned ends.
  const topY = height * 1.01;
  const midW = span * 0.78;
  box(ctx, midW, height * 0.06, pillarW * 2.0, cx, topY, cz, INK);
  for (const sx of [-1, 1]) {
    const ex = cx + sx * (midW / 2 + span * 0.1);
    box(ctx, span * 0.24, height * 0.06, pillarW * 2.0, ex, topY + height * 0.025, cz, INK, { rz: sx * 0.2 });
    box(ctx, span * 0.09, height * 0.05, pillarW * 1.9, cx + sx * (midW / 2 + span * 0.22), topY + height * 0.065, cz, INK, { rz: sx * 0.36 });
  }
  if (opts.plaque !== false) {
    const py = (nukiY + shimakiY) / 2;
    box(ctx, span * 0.11, height * 0.1, pillarW * 0.7, cx, py, cz, INK);
    box(ctx, span * 0.08, height * 0.075, pillarW * 0.8, cx, py, cz, GOLD);
  }
  if (opts.shimenawa) {
    const ropeY = nukiY - height * 0.045;
    cyl(ctx, pillarW * 0.22, pillarW * 0.24, span * 0.86, cx, ropeY, cz + pillarW * 0.3, WASHI, { seg: 8, rz: Math.PI / 2 });
    for (let k = -3; k <= 3; k++) {
      const sx = cx + (k / 3) * span * 0.36;
      box(ctx, span * 0.022, height * 0.042, 0.04, sx, ropeY - height * 0.035, cz + pillarW * 0.36, WASHI, { rz: 0.18 });
      box(ctx, span * 0.022, height * 0.042, 0.04, sx + 0.09, ropeY - height * 0.08, cz + pillarW * 0.36, WASHI, { rz: -0.18 });
    }
  }
  if (opts.lanterns) {
    for (const sx of [-1, 1]) {
      const lx = cx + sx * (hx - pillarW * 1.5);
      box(ctx, pillarW * 1.1, 0.07, 0.07, lx, nukiY - height * 0.04, cz, INK);
      addLantern(ctx, lx, nukiY - height * 0.05, cz, Math.max(0.18, span * 0.035), GLOW, 0.24);
    }
  }
}

/** Curved red arched bridge spanning the canal at Vermilion Bridge. */
function addArchedBridge(ctx: GeoCtx, cx: number, cz: number, spanX: number, spanZ: number): void {
  const n = 11;
  const segL = spanZ / n;
  const rise = 0.2;
  const halfW = spanX / 2;
  const deckY = (t: number) => 0.08 + Math.sin(Math.PI * t) * rise;
  const slope = (t: number) => (Math.cos(Math.PI * t) * Math.PI * rise) / spanZ;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const z = cz - spanZ / 2 + (i + 0.5) * segL;
    const y = deckY(t);
    const ang = Math.atan(slope(t));
    box(ctx, spanX, 0.14, segL + 0.06, cx, y, z, i % 2 === 0 ? WOOD : WOOD_LIGHT, { rx: ang });
    // Side beams under the deck.
    for (const sx of [-1, 1]) {
      box(ctx, 0.22, 0.28, segL + 0.05, cx + sx * (halfW - 0.14), y - 0.16, z, VERM_DARK, { rx: ang });
    }
    // Vermilion railings following the arch.
    for (const sx of [-1, 1]) {
      const rx = cx + sx * (halfW - 0.08);
      const railH = 0.95 + Math.sin(Math.PI * t) * 0.28;
      box(ctx, 0.16, railH, 0.16, rx, y + railH / 2, z, VERM);
      box(ctx, 0.12, 0.1, segL + 0.04, rx, y + railH, z, VERM, { rx: ang });
      box(ctx, 0.08, 0.08, segL + 0.04, rx, y + railH * 0.52, z, VERM_DARK, { rx: ang });
      if (i === 0 || i === n - 1 || i === Math.floor(n / 2)) {
        const cap = new THREE.SphereGeometry(0.17, 8, 6);
        push(ctx, cap, rx, y + railH + 0.17, z, GOLD);
      }
    }
  }
  // Stone abutments at both ends.
  for (const sz of [-1, 1]) {
    box(ctx, spanX + 0.8, 0.5, 0.7, cx, 0.18, cz + sz * (spanZ / 2 + 0.25), STONE);
    box(ctx, spanX + 0.9, 0.14, 0.9, cx, 0.48, cz + sz * (spanZ / 2 + 0.25), STONE_LIGHT);
  }
  // Lantern posts at the four bridge corners.
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const px = cx + sx * (halfW - 0.08);
      const pz = cz + sz * (spanZ / 2 + 0.15);
      box(ctx, 0.14, 1.8, 0.14, px, 0.9, pz, WOOD_DARK);
      addArmLantern(ctx, px, 1.78, pz, sz, 0.2, GLOW);
    }
  }
}

/** Tall timber lantern tower with stacked paper lanterns and a gold finial. */
function addLanternTower(ctx: GeoCtx, cx: number, cz: number, h: number): void {
  box(ctx, 2.3, 0.5, 2.3, cx, 0.25, cz, STONE);
  box(ctx, 1.9, 0.22, 1.9, cx, 0.6, cz, STONE_LIGHT);
  const postH = h * 0.72;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      box(ctx, 0.2, postH, 0.2, cx + sx * 0.62, 0.7 + postH / 2, cz + sz * 0.62, VERM);
    }
  }
  const levels = 4;
  for (let l = 0; l < levels; l++) {
    const y = 0.7 + (l + 0.5) * (postH / levels);
    for (const [sx, sz] of [[0, 1], [0, -1], [1, 0], [-1, 0]] as const) {
      box(ctx, sx === 0 ? 1.0 : 0.1, 0.14, sx === 0 ? 0.1 : 1.0, cx + sx * 0.62, y + 0.42, cz + sz * 0.62, WOOD_DARK);
    }
    box(ctx, 0.72, 0.8, 0.72, cx, y, cz, GLOW, { glow: true });
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        box(ctx, 0.1, 0.8, 0.1, cx + sx * 0.38, y, cz + sz * 0.38, WOOD_DARK);
      }
    }
    box(ctx, 1.06, 0.09, 1.06, cx, y - 0.44, cz, WOOD_DARK);
    box(ctx, 1.06, 0.09, 1.06, cx, y + 0.44, cz, WOOD_DARK);
  }
  // Platform + little roof.
  box(ctx, 2.2, 0.18, 2.2, cx, 0.7 + postH, cz, WOOD_DARK);
  box(ctx, 2.4, 0.1, 2.4, cx, 0.7 + postH + 0.14, cz, VERM);
  box(ctx, 1.7, 0.14, 1.7, cx, 0.7 + postH + 0.7, cz, WOOD_DARK);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      box(ctx, 0.14, 0.6, 0.14, cx + sx * 0.66, 0.7 + postH + 0.42, cz + sz * 0.66, VERM);
    }
  }
  const roofY = 0.7 + postH + 0.78;
  cone(ctx, 2.0, 1.25, cx, roofY + 0.62, cz, WOOD_DARK, { seg: 4, ry: Math.PI / 4 });
  box(ctx, 2.6, 0.12, 0.16, cx, roofY + 0.04, cz, VERM);
  box(ctx, 0.16, 0.12, 2.6, cx, roofY + 0.04, cz, VERM);
  cyl(ctx, 0.05, 0.08, 0.9, cx, roofY + 1.6, cz, GOLD, { seg: 6 });
  sphere(ctx, 0.2, cx, roofY + 2.1, cz, GOLD);
  // Hanging lanterns on each side.
  for (const [sx, sz] of [[0, 1], [0, -1], [1, 0], [-1, 0]] as const) {
    const lx = cx + sx * 1.0;
    const lz = cz + sz * 1.0;
    box(ctx, sx === 0 ? 0.42 : 0.06, 0.06, sx === 0 ? 0.06 : 0.42, lx, 0.7 + postH - 0.3, lz, WOOD_DARK);
    addLantern(ctx, lx, 0.7 + postH - 0.32, lz, 0.22, lx % 2 === 0 ? GLOW : VERM, 0.24);
  }
}

/** Build a local sub-assembly, then transform it into the main context. */
function sub(ctx: GeoCtx, m: THREE.Matrix4, fn: (c: GeoCtx) => void): void {
  const t: GeoCtx = { detail: [], glow: [] };
  fn(t);
  for (const key of ['detail', 'glow'] as const) {
    for (const g of t[key]) {
      g.applyMatrix4(m);
      ctx[key].push(g);
    }
  }
}

function at(x: number, y: number, z: number, ry = 0): THREE.Matrix4 {
  return new THREE.Matrix4().makeRotationY(ry).setPosition(x, y, z);
}

/** Windmill tower body (static). Sails are built separately so they can spin. */
const WINDMILL = { x: -43.4, z: -58.6, hubY: 8.8, yaw: -Math.PI / 4, axleZ: 1.9 };
function addWindmillTower(ctx: GeoCtx): void {
  sub(ctx, at(WINDMILL.x, 0, WINDMILL.z, WINDMILL.yaw), (c) => {
    cyl(c, 2.55, 2.85, 0.8, 0, 0.4, 0, STONE, { seg: 8, ry: Math.PI / 8 });
    cyl(c, 2.35, 2.55, 0.24, 0, 0.92, 0, STONE_LIGHT, { seg: 8, ry: Math.PI / 8 });
    cyl(c, 1.62, 2.42, 9.3, 0, 0.92 + 4.65, 0, WOOD_LIGHT, { seg: 8, ry: Math.PI / 8 });
    // Horizontal timber bands following the taper.
    for (const y of [2.6, 4.5, 6.4, 8.3, 10.1]) {
      const r = 2.42 - ((y - 0.92) / 9.3) * 0.8 + 0.05;
      cyl(c, r, r, 0.18, 0, y, 0, WOOD_DARK, { seg: 8, ry: Math.PI / 8 });
    }
    // Gallery walkway with railing posts.
    cyl(c, 2.5, 2.42, 0.16, 0, 4.72, 0, WOOD_DARK, { seg: 12 });
    for (let k = 0; k < 10; k++) {
      const a = (k / 10) * TAU;
      box(c, 0.08, 0.62, 0.08, Math.sin(a) * 2.36, 5.1, Math.cos(a) * 2.36, WOOD_DARK, { ry: a });
    }
    cyl(c, 2.38, 2.38, 0.08, 0, 5.42, 0, WOOD_DARK, { seg: 12 });
    // Cap roof + gold finial.
    cone(c, 2.15, 2.5, 0, 11.4, 0, WOOD_DARK, { seg: 8, ry: Math.PI / 8 });
    cyl(c, 1.9, 2.05, 0.16, 0, 10.24, 0, INK, { seg: 8, ry: Math.PI / 8 });
    cyl(c, 0.06, 0.1, 0.8, 0, 13.0, 0, GOLD, { seg: 6 });
    sphere(c, 0.22, 0, 13.5, 0, GOLD);
    // Door + warm windows on the front face.
    box(c, 1.0, 1.75, 0.2, 0, 1.82, 2.32, WOOD_DARK);
    box(c, 0.78, 1.45, 0.08, 0, 1.8, 2.44, WOOD);
    box(c, 0.1, 1.45, 0.06, 0, 1.8, 2.5, INK);
    box(c, 0.52, 0.64, 0.08, 0, 3.55, 2.18, GLOW, { glow: true });
    box(c, 0.7, 0.08, 0.12, 0, 3.92, 2.2, WOOD_DARK);
    box(c, 0.7, 0.08, 0.12, 0, 3.18, 2.2, WOOD_DARK);
    box(c, 0.08, 0.64, 0.12, 0, 3.55, 2.2, WOOD_DARK);
    // Side windows.
    for (const sx of [-1, 1]) {
      box(c, 0.08, 0.6, 0.46, sx * 2.1, 6.8, 0.2, GLOW, { glow: true });
      box(c, 0.12, 0.08, 0.62, sx * 2.12, 7.16, 0.2, WOOD_DARK);
      box(c, 0.12, 0.08, 0.62, sx * 2.12, 6.44, 0.2, WOOD_DARK);
    }
    // Axle stub.
    cyl(c, 0.17, 0.17, 1.0, 0, WINDMILL.hubY, 1.55, WOOD_DARK, { rx: Math.PI / 2, seg: 8 });
  });
}

/** Windmill sails built at local origin (facing +Z), returned as a rotating mesh. */
function buildWindmillSails(): { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; geo: THREE.BufferGeometry } {
  const ctx: GeoCtx = { detail: [], glow: [] };
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2;
    sub(ctx, new THREE.Matrix4().makeRotationZ(a), (c) => {
      // Main spar.
      box(c, 0.18, 6.4, 0.16, 0, 3.2, 0, WOOD_DARK);
      // Lattice sail on one side of the spar.
      box(c, 1.05, 4.5, 0.06, 0.62, 3.55, 0.04, WASHI);
      for (let r = 0; r < 5; r++) box(c, 1.14, 0.09, 0.09, 0.62, 1.42 + r * 1.06, 0.09, WOOD_DARK);
      box(c, 0.09, 4.6, 0.09, 1.12, 3.55, 0.09, WOOD_DARK);
      box(c, 0.09, 4.6, 0.09, 0.16, 3.55, 0.09, WOOD_DARK);
      // Tip cap.
      box(c, 0.3, 0.16, 0.2, 0, 6.46, 0, VERM);
    });
  }
  sphere(ctx, 0.42, 0, 0, 0.16, GOLD);
  cyl(ctx, 0.24, 0.24, 0.34, 0, 0, 0.28, VERM_DARK, { rx: Math.PI / 2, seg: 8 });
  const geo = mergeGeometries(ctx.detail, false)!;
  for (const g of ctx.detail) g.dispose();
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true, fog: true });
  return { mesh: new THREE.Mesh(geo, mat), mat, geo };
}

/** Timber lantern gate (Windmill Heights). Local: spans X, opening along Z. */
function buildLanternGate(c: GeoCtx, span: number, height: number, wood: RGB = WOOD, lanterns = true): void {
  const hx = span / 2;
  for (const sx of [-1, 1]) {
    box(c, 0.34, height, 0.34, sx * hx, height / 2, 0, wood);
    box(c, 0.5, 0.42, 0.5, sx * hx, 0.21, 0, STONE);
    box(c, 0.42, 0.14, 0.42, sx * hx, height - 0.1, 0, WOOD_DARK);
    // Diagonal braces.
    box(c, 0.14, 1.2, 0.14, sx * (hx - 0.46), height - 0.72, 0, wood, { rz: sx * 0.62 });
  }
  box(c, span + 1.0, 0.26, 0.3, 0, height - 0.1, 0, WOOD_DARK);
  box(c, span + 0.4, 0.2, 0.24, 0, height - 0.56, 0, wood);
  // Little hip roof over the gate.
  box(c, span + 1.8, 0.14, 0.9, 0, height + 0.1, 0, INK);
  box(c, span + 1.2, 0.16, 0.6, 0, height + 0.25, 0, WOOD_DARK);
  box(c, span + 2.2, 0.1, 0.14, 0, height + 0.05, 0.42, VERM);
  box(c, span + 2.2, 0.1, 0.14, 0, height + 0.05, -0.42, VERM);
  // Sign board hung under the beam.
  box(c, span * 0.34, 0.56, 0.1, 0, height - 0.9, 0.16, WOOD_DARK);
  box(c, span * 0.3, 0.44, 0.12, 0, height - 0.9, 0.16, WASHI);
  if (!lanterns) return;
  // Row of hanging paper lanterns.
  const n = Math.max(3, Math.round(span / 1.15));
  for (let i = 0; i < n; i++) {
    const lx = -span * 0.4 + (i / (n - 1)) * span * 0.8;
    const paper = i % 2 === 0 ? GLOW : VERM;
    box(c, 0.03, 0.3, 0.03, lx, height - 0.68, 0.12, INK);
    addLantern(c, lx, height - 0.66, 0.12, 0.2, paper, 0.05);
  }
}

/** Noren market stall. Local: faces +Z, counter along X. */
function buildMarketStall(c: GeoCtx, cloth: RGB, seed = 1): void {
  const rng = makeRng(seed * 9151 + 7);
  box(c, 2.6, 0.86, 1.15, 0, 0.43, 0, WOOD);
  box(c, 2.74, 0.1, 1.28, 0, 0.9, 0, WOOD_DARK);
  box(c, 2.4, 0.07, 1.0, 0, 0.12, 0.05, INK);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      box(c, 0.11, 2.5, 0.11, sx * 1.22, 1.25, sz * 0.52, WOOD_DARK);
    }
  }
  // Sloped awning roof with a front valance.
  box(c, 3.0, 0.09, 1.85, 0, 2.56, 0.05, WOOD_DARK, { rx: 0.18 });
  box(c, 3.0, 0.05, 0.3, 0, 2.34, 0.98, cloth, { rx: 0.18 });
  // Noren curtains across the front.
  for (let i = 0; i < 3; i++) {
    const px = -0.72 + i * 0.72;
    box(c, 0.64, 0.72, 0.045, px, 1.88, 0.6, cloth);
    box(c, 0.08, 0.1, 0.05, px, 1.55, 0.63, WASHI);
  }
  box(c, 2.3, 0.06, 0.06, 0, 2.26, 0.6, WOOD_DARK);
  // Goods on the counter.
  for (let i = 0; i < 6; i++) {
    const px = -1.0 + i * 0.4;
    const kind = Math.floor(rng() * 3);
    if (kind === 0) box(c, 0.24, 0.22, 0.3, px, 1.06, 0.05, i % 2 ? VERM : GOLD);
    else if (kind === 1) sphere(c, 0.13, px, 1.05, 0.05, i % 2 ? FLOWER_PINK : MOSS);
    else cyl(c, 0.11, 0.13, 0.24, px, 1.07, 0.05, WASHI, { seg: 8 });
  }
  // Hanging lantern at the corner.
  box(c, 0.4, 0.05, 0.05, 1.3, 2.28, 0.72, WOOD_DARK);
  addLantern(c, 1.42, 2.26, 0.72, 0.19, GLOW, 0.14);
  box(c, 0.5, 0.44, 0.5, -1.0, 0.22, 0.9, WOOD_LIGHT);
  box(c, 0.42, 0.42, 0.42, -0.55, 0.21, 0.82, WOOD);
}

/** Five-tier pagoda for Moon Pagoda. */
function addPagoda(ctx: GeoCtx, cx: number, cz: number): void {
  box(ctx, 6.2, 0.5, 6.2, cx, 0.25, cz, STONE);
  box(ctx, 5.5, 0.34, 5.5, cx, 0.67, cz, STONE_LIGHT);
  let y = 0.84;
  const tiers = 5;
  for (let t = 0; t < tiers; t++) {
    const w = 5.0 - t * 0.62;
    const bh = t === 0 ? 3.0 : 2.35;
    const half = w / 2;
    // Plaster core with vermilion corner posts + dark timber sill.
    box(ctx, w, bh, w, cx, y + bh / 2, cz, WASHI);
    box(ctx, w + 0.16, 0.3, w + 0.16, cx, y + 0.15, cz, WOOD_DARK);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        box(ctx, 0.3, bh, 0.3, cx + sx * half, y + bh / 2, cz + sz * half, VERM);
      }
    }
    for (const s of [-1, 1]) {
      box(ctx, w, 0.2, 0.18, cx, y + bh - 0.1, cz + s * half, VERM);
      box(ctx, 0.18, 0.2, w, cx + s * half, y + bh - 0.1, cz, VERM);
      box(ctx, w, 0.16, 0.16, cx, y + bh * 0.55, cz + s * half, WOOD_DARK);
      box(ctx, 0.16, 0.16, w, cx + s * half, y + bh * 0.55, cz, WOOD_DARK);
      // Lit shoji windows on all four faces.
      const ww = w * 0.34;
      const wh = bh * 0.36;
      const wy = y + bh * 0.58;
      for (const sx of [-1, 1]) {
        box(ctx, ww, wh, 0.08, cx + sx * w * 0.18, wy, cz + s * (half + 0.03), GLOW, { glow: true });
        box(ctx, 0.06, wh, 0.1, cx + sx * w * 0.18, wy, cz + s * (half + 0.05), WOOD_DARK);
      }
      for (const sz of [-1, 1]) {
        box(ctx, 0.08, wh, ww, cx + s * (half + 0.03), wy, cz + sz * w * 0.18, GLOW, { glow: true });
        box(ctx, 0.1, wh, 0.06, cx + s * (half + 0.05), wy, cz + sz * w * 0.18, WOOD_DARK);
      }
    }
    // Deep bracketed roof with upturned corners.
    const rw = w + 2.3;
    box(ctx, rw, 0.24, rw, cx, y + bh + 0.06, cz, WOOD_DARK);
    box(ctx, rw - 0.9, 0.26, rw - 0.9, cx, y + bh + 0.3, cz, INK);
    box(ctx, rw - 1.8, 0.2, rw - 1.8, cx, y + bh + 0.52, cz, WOOD_DARK);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        box(ctx, 0.9, 0.16, 0.22, cx + sx * (rw / 2 - 0.22), y + bh + 0.18, cz + sz * (rw / 2 - 0.1), INK, {
          rz: -sx * 0.42,
        });
        box(ctx, 0.22, 0.16, 0.9, cx + sx * (rw / 2 - 0.1), y + bh + 0.18, cz + sz * (rw / 2 - 0.22), INK, {
          rx: sz * 0.42,
        });
        box(ctx, 0.16, 0.34, 0.16, cx + sx * (rw / 2 - 0.08), y + bh + 0.04, cz + sz * (rw / 2 - 0.08), GOLD);
      }
    }
    y += bh + 0.62;
  }
  // Sōrin spire: gold shaft with stacked rings and a jewel finial.
  const topW = 5.0 - (tiers - 1) * 0.62;
  box(ctx, topW * 0.72, 0.34, topW * 0.72, cx, y + 0.1, cz, WOOD_DARK);
  box(ctx, topW * 0.9, 0.12, topW * 0.9, cx, y + 0.34, cz, INK);
  cyl(ctx, 0.09, 0.14, 4.4, cx, y + 2.5, cz, GOLD, { seg: 8 });
  for (let r = 0; r < 5; r++) {
    const ry = y + 0.85 + r * 0.62;
    cyl(ctx, 0.42 - r * 0.05, 0.42 - r * 0.05, 0.09, cx, ry, cz, GOLD, { seg: 10 });
  }
  sphere(ctx, 0.26, cx, y + 4.9, cz, GOLD);
  cone(ctx, 0.16, 0.55, cx, y + 5.35, cz, GOLD, { seg: 8 });
}

/** Stone lantern with a warm paper-lit chamber. */
function addStoneLantern(ctx: GeoCtx, x: number, z: number, s = 1): void {
  cyl(ctx, 0.42 * s, 0.54 * s, 0.28 * s, x, 0.14 * s, z, STONE, { seg: 6 });
  cyl(ctx, 0.15 * s, 0.2 * s, 0.92 * s, x, 0.74 * s, z, STONE, { seg: 8 });
  cyl(ctx, 0.32 * s, 0.24 * s, 0.12 * s, x, 1.26 * s, z, STONE_LIGHT, { seg: 6 });
  box(ctx, 0.42 * s, 0.46 * s, 0.42 * s, x, 1.56 * s, z, GLOW, { glow: true });
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      box(ctx, 0.07 * s, 0.48 * s, 0.07 * s, x + sx * 0.22 * s, 1.56 * s, z + sz * 0.22 * s, STONE_DARK);
    }
  }
  box(ctx, 0.68 * s, 0.1 * s, 0.68 * s, x, 1.84 * s, z, STONE_DARK);
  cone(ctx, 0.62 * s, 0.42 * s, x, 2.1 * s, z, STONE_DARK, { seg: 4, ry: Math.PI / 4 });
  sphere(ctx, 0.12 * s, x, 2.36 * s, z, STONE_LIGHT);
}

/** Seated kitsune guardian statue on a stone pedestal. Local: faces +Z. */
function addKitsune(ctx: GeoCtx, x: number, z: number, s = 1): void {
  box(ctx, 0.78 * s, 0.62 * s, 0.86 * s, x, 0.31 * s, z, STONE);
  box(ctx, 0.88 * s, 0.1 * s, 0.96 * s, x, 0.66 * s, z, STONE_LIGHT);
  const y0 = 0.71 * s;
  sphere(ctx, 0.34 * s, x, y0 + 0.32 * s, z - 0.12 * s, STONE_LIGHT, {}, 1, 1.05, 1.15);
  sphere(ctx, 0.24 * s, x, y0 + 0.62 * s, z + 0.1 * s, STONE_LIGHT, {}, 1, 1.25, 0.95);
  for (const sx of [-1, 1]) {
    cyl(ctx, 0.075 * s, 0.095 * s, 0.62 * s, x + sx * 0.13 * s, y0 + 0.31 * s, z + 0.24 * s, STONE_LIGHT, { seg: 6 });
  }
  sphere(ctx, 0.21 * s, x, y0 + 1.02 * s, z + 0.16 * s, STONE_LIGHT);
  cone(ctx, 0.12 * s, 0.26 * s, x, y0 + 0.98 * s, z + 0.36 * s, STONE_LIGHT, { rx: Math.PI / 2, seg: 6 });
  for (const sx of [-1, 1]) {
    cone(ctx, 0.075 * s, 0.22 * s, x + sx * 0.11 * s, y0 + 1.22 * s, z + 0.14 * s, STONE_LIGHT, { seg: 5 });
  }
  // Vermilion bib + curled tail.
  box(ctx, 0.28 * s, 0.18 * s, 0.06 * s, x, y0 + 0.82 * s, z + 0.31 * s, VERM);
  cyl(ctx, 0.075 * s, 0.12 * s, 0.72 * s, x + 0.26 * s, y0 + 0.72 * s, z - 0.26 * s, STONE_LIGHT, {
    rx: -0.5,
    rz: -0.3,
    seg: 6,
  });
  sphere(ctx, 0.11 * s, x + 0.42 * s, y0 + 1.06 * s, z - 0.48 * s, WASHI);
}

/** Small roadside shrine (hokora) with offering box and twin kitsune. Local: faces +Z. */
function addShrine(ctx: GeoCtx): void {
  box(ctx, 2.4, 0.36, 2.0, 0, 0.18, 0, STONE);
  box(ctx, 2.7, 0.14, 2.3, 0, 0.43, 0, STONE_LIGHT);
  box(ctx, 1.5, 0.16, 1.2, 0, 0.58, 0.1, WOOD_DARK);
  box(ctx, 1.3, 1.35, 1.05, 0, 1.34, 0, WOOD);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      box(ctx, 0.16, 1.45, 0.16, sx * 0.62, 1.36, sz * 0.48, VERM);
    }
  }
  // Dark doorway with warm glow inside.
  box(ctx, 0.7, 0.92, 0.08, 0, 1.3, 0.55, INK);
  box(ctx, 0.5, 0.72, 0.08, 0, 1.24, 0.57, GLOW, { glow: true });
  for (let i = -1; i <= 1; i++) box(ctx, 0.05, 0.72, 0.1, i * 0.17, 1.24, 0.6, WOOD_DARK);
  // Stepped shrine roof with crossed chigi finials.
  box(ctx, 2.3, 0.16, 1.8, 0, 2.12, 0, WOOD_DARK);
  box(ctx, 1.8, 0.18, 1.35, 0, 2.32, 0, INK);
  box(ctx, 1.25, 0.16, 0.95, 0, 2.52, 0, WOOD_DARK);
  for (const sx of [-1, 1]) {
    box(ctx, 0.08, 0.95, 0.08, sx * 0.28, 2.86, 0, INK, { rz: sx * 0.5 });
  }
  box(ctx, 1.1, 0.1, 0.14, 0, 2.66, 0, GOLD);
  // Offering box and steps.
  box(ctx, 0.9, 0.42, 0.5, 0, 0.72, 1.0, WOOD_DARK);
  for (let i = 0; i < 3; i++) box(ctx, 0.94, 0.04, 0.06, 0, 0.94, 0.8 + i * 0.13, WOOD);
  box(ctx, 1.5, 0.12, 0.5, 0, 0.6, 0.95, STONE_LIGHT);
  // Shimenawa rope across the front.
  cyl(ctx, 0.07, 0.08, 1.5, 0, 1.78, 0.6, WASHI, { rz: Math.PI / 2, seg: 8 });
  for (const sx of [-1, 1]) {
    box(ctx, 0.14, 0.34, 0.04, sx * 0.42, 1.6, 0.64, WASHI, { rz: 0.16 });
    box(ctx, 0.14, 0.34, 0.04, sx * 0.42 + 0.08, 1.34, 0.64, WASHI, { rz: -0.16 });
  }
  // Twin kitsune on the plinth.
  addKitsune(ctx, -0.92, 0.55, 0.62);
  addKitsune(ctx, 0.92, 0.55, 0.62);
}

/** Low grassy mound dotted with flowers. */
function addFlowerHill(ctx: GeoCtx, x: number, z: number, r: number, seed = 1): void {
  const rng = makeRng(seed * 6131 + 17);
  const g = new THREE.SphereGeometry(r, 14, 7, 0, TAU, 0, Math.PI * 0.5);
  g.scale(1, 0.42, 1);
  push(ctx, g, x, 0, z, HILL, { ry: rng() * TAU });
  const g2 = new THREE.SphereGeometry(r * 0.7, 10, 5, 0, TAU, 0, Math.PI * 0.5);
  g2.scale(1, 0.46, 1);
  push(ctx, g2, x + (rng() - 0.5) * r * 0.5, 0.05, z + (rng() - 0.5) * r * 0.5, HILL_LIGHT, { ry: rng() * TAU });
  const petals = [FLOWER_PINK, FLOWER_WHITE, FLOWER_YELLOW];
  for (let i = 0; i < 16; i++) {
    const a = rng() * TAU;
    const rr = Math.sqrt(rng()) * r * 0.82;
    const px = x + Math.sin(a) * rr;
    const pz = z + Math.cos(a) * rr;
    const py = Math.sqrt(Math.max(0, 1 - (rr / r) ** 2)) * r * 0.42 + 0.08;
    cyl(ctx, 0.02, 0.02, 0.22, px, py + 0.1, pz, MOSS_DARK, { seg: 4 });
    sphere(ctx, 0.11 + rng() * 0.05, px, py + 0.24, pz, petals[Math.floor(rng() * 3)]!, {}, 1, 0.7, 1);
  }
  for (let i = 0; i < 7; i++) {
    const a = rng() * TAU;
    const rr = Math.sqrt(rng()) * r * 0.7;
    const px = x + Math.sin(a) * rr;
    const pz = z + Math.cos(a) * rr;
    const py = Math.sqrt(Math.max(0, 1 - (rr / r) ** 2)) * r * 0.42;
    cone(ctx, 0.12, 0.34, px, py + 0.14, pz, i % 2 ? MOSS : MOSS_DARK, { seg: 5, ry: rng() * TAU });
  }
}

/** Canal water + stone banks for Vermilion Bridge (bridge deck crosses it). */
function addCanal(ctx: GeoCtx, x0: number, x1: number, zc: number, half: number): void {
  const rng = makeRng(0xca4a1);
  const cx = (x0 + x1) / 2;
  const len = x1 - x0;
  box(ctx, len, 0.05, half * 2, cx, 0.03, zc, WATER_DARK);
  for (let i = 0; i < 14; i++) {
    const w = 1.4 + rng() * 2.2;
    const px = x0 + 1 + rng() * (len - 2);
    const pz = zc + (rng() - 0.5) * (half * 2 - 0.6);
    box(ctx, w, 0.02, 0.14, px, 0.065, pz, i % 3 === 0 ? TEAL_LIGHT : WATER_LIGHT);
  }
  // Stone banks, split where the bridge crosses.
  const gap0 = -19.3;
  const gap1 = -14.7;
  const segs: Array<[number, number]> = [
    [x0, gap0],
    [gap1, x1],
  ];
  for (const [a, b] of segs) {
    const w = b - a;
    const mx = (a + b) / 2;
    for (const sz of [-1, 1]) {
      const bz = zc + sz * (half + 0.16);
      box(ctx, w, 0.24, 0.34, mx, 0.12, bz, STONE);
      box(ctx, w, 0.06, 0.42, mx, 0.27, bz, STONE_LIGHT);
      for (let k = 0; k < Math.max(2, Math.round(w / 2.2)); k++) {
        const gx = a + 0.6 + rng() * (w - 1.2);
        cone(ctx, 0.16, 0.5, gx, 0.42, bz + sz * 0.1, k % 2 ? MOSS : MOSS_DARK, { seg: 5, ry: rng() * TAU });
      }
    }
  }
}

interface SwayDef {
  x: number;
  y: number;
  z: number;
  phase: number;
  paper: RGB;
}

const CANAL = { x0: -28, x1: -6, z: 25, half: 1.8 };
const BRIDGE = { x: -17, z: 25, spanX: 4.2, spanZ: 5.6 };
const TOWER = { x: -20.9, z: 20.9 };
const MARKET_GATE = { x: -51, z: -8.2, span: 6.0, h: 4.3, ry: 0 };
const WIND_GATE = { x: -43.4, z: -43.4, span: 6.0, h: 4.6, ry: -Math.PI * 0.75 };
const SHRINE = { x: -58.6, z: -58.6, ry: Math.PI / 4 };
const PAGODA = { x: 17, z: -59.0 };
const PAGODA_TORII = { x: 17, z: -43.8, span: 6.2, h: 5.8 };
const GRAND_TORII = { x: 17, z: 9.8, span: 9.2, h: 9.6 };
const HILLS: Array<[number, number, number, number]> = [
  [-62.6, -52.0, 2.4, 1],
  [-52.0, -62.6, 2.4, 2],
  [-39.6, -62.4, 2.0, 3],
  [-63.0, -63.0, 2.8, 4],
];
const CLIFFS: Array<[number, number, number, number, number, number]> = [
  [-27.0, 27.3, 2.4, 3.6, 1.6, 1],
  [-21.8, 27.4, 2.8, 4.6, 1.6, 2],
  [-11.2, 27.3, 2.6, 4.0, 1.6, 3],
  [-7.4, 27.4, 2.0, 3.0, 1.4, 4],
];
const PINES: Array<[number, number, number, number]> = [
  [-27.4, 21.3, 4.8, 1],
  [-6.6, 21.3, 5.4, 2],
  [-26.8, 27.0, 5.2, 3],
  [-10.8, 27.0, 4.6, 4],
  [11.8, -60.2, 5.2, 5],
  [20.8, -61.2, 4.8, 6],
  [11.6, -54.8, 4.4, 7],
  [11.4, 6.8, 4.6, 8],
];

function swayPositions(): SwayDef[] {
  const out: SwayDef[] = [];
  const local = (g: { x: number; z: number; ry: number }, lx: number, ly: number, lz: number): [number, number, number] => {
    const c = Math.cos(g.ry);
    const s = Math.sin(g.ry);
    return [g.x + lx * c + lz * s, ly, g.z - lx * s + lz * c];
  };
  let phase = 0;
  const addRow = (g: { x: number; z: number; ry: number }, span: number, y: number) => {
    for (const lx of [-span * 0.4, -span * 0.2, 0, span * 0.2, span * 0.4]) {
      const [wx, wy, wz] = local(g, lx, y, 0.12);
      out.push({ x: wx, y: wy, z: wz, phase: phase++ * 0.9, paper: phase % 2 === 0 ? GLOW : VERM });
    }
  };
  addRow(MARKET_GATE, MARKET_GATE.span, MARKET_GATE.h - 0.66);
  addRow(WIND_GATE, WIND_GATE.span, WIND_GATE.h - 0.66);
  const pillarW = Math.max(0.34, GRAND_TORII.span * 0.065);
  const toriiLx = GRAND_TORII.span / 2 - pillarW * 1.5;
  const toriiY = GRAND_TORII.h * 0.76 - GRAND_TORII.h * 0.05;
  for (const sx of [-1, 1]) {
    const [wx, wy, wz] = local({ x: GRAND_TORII.x, z: GRAND_TORII.z, ry: 0 }, sx * toriiLx, toriiY, 0);
    out.push({ x: wx, y: wy, z: wz, phase: phase++ * 0.9, paper: GLOW });
  }
  return out;
}

export const LANDMARK_OBSTACLES: Array<{ x: number; z: number; r: number }> = (() => {
  const out: Array<{ x: number; z: number; r: number }> = [];
  const add = (x: number, z: number, r: number) => out.push({ x, z, r });
  // Vermilion Bridge: canal water (bridge deck left open), rails, lantern tower, cliffs, pines.
  for (let x = -27.5; x <= -19.5; x += 1.6) add(x, CANAL.z, 1.78);
  for (let x = -14.5; x <= -6.5; x += 1.6) add(x, CANAL.z, 1.78);
  for (const sx of [-1, 1]) {
    for (const z of [22.3, 25, 27.7]) add(BRIDGE.x + sx * (BRIDGE.spanX / 2 - 0.08), z, 0.34);
  }
  add(TOWER.x, TOWER.z, 1.4);
  for (const [cx, cz, , , d] of CLIFFS) add(cx, cz, Math.max(1.0, d));
  for (const [px, pz] of PINES) add(px, pz, 0.42);
  // Lantern Market: gate posts + stalls.
  for (const sx of [-1, 1]) add(MARKET_GATE.x + sx * MARKET_GATE.span / 2, MARKET_GATE.z, 0.35);
  add(-58.6, -9.4, 1.55);
  add(-43.4, -9.4, 1.55);
  // Windmill Heights: windmill, gate posts, shrine, kitsune, hills.
  add(WINDMILL.x, WINDMILL.z, 2.55);
  for (const sx of [-1, 1]) {
    const lx = sx * WIND_GATE.span / 2;
    const c = Math.cos(WIND_GATE.ry);
    const s = Math.sin(WIND_GATE.ry);
    add(WIND_GATE.x + lx * c, WIND_GATE.z - lx * s, 0.35);
  }
  add(SHRINE.x, SHRINE.z, 1.35);
  const sc = Math.cos(SHRINE.ry);
  const ss = Math.sin(SHRINE.ry);
  for (const sx of [-1, 1]) {
    add(SHRINE.x + sx * 0.92 * sc + 0.55 * ss, SHRINE.z - sx * 0.92 * ss + 0.55 * sc, 0.5);
  }
  for (const [hx, hz, r] of HILLS) add(hx, hz, r * 0.68);
  // Moon Pagoda: pagoda base, torii posts, stone lantern rows.
  add(PAGODA.x, PAGODA.z, 3.25);
  for (const sx of [-1, 1]) {
    add(PAGODA_TORII.x + sx * PAGODA_TORII.span / 2, PAGODA_TORII.z, 0.42);
    for (const lz of [-45.5, -56.5]) add(PAGODA.x + sx * 3.4, lz, 0.45);
  }
  // Grand Torii: giant pillar bases, guardian kitsune, stone lanterns.
  const gtPillar = GRAND_TORII.span * 0.065 * 0.74;
  for (const sx of [-1, 1]) add(GRAND_TORII.x + sx * GRAND_TORII.span / 2, GRAND_TORII.z, gtPillar);
  add(9.4, 9.4, 0.65);
  add(9.4, 24.6, 0.65);
  add(9.4, 17, 0.45);
  add(24.6, 17, 0.45);
  return out;
})();

export function createLandmarks(scene: THREE.Scene): LandmarksHandle {
  const ctx: GeoCtx = { detail: [], glow: [] };
  // --- Vermilion Bridge
  addCanal(ctx, CANAL.x0, CANAL.x1, CANAL.z, CANAL.half);
  addArchedBridge(ctx, BRIDGE.x, BRIDGE.z, BRIDGE.spanX, BRIDGE.spanZ);
  addLanternTower(ctx, TOWER.x, TOWER.z, 7.6);
  for (const [cx, cz, w, h, d, seed] of CLIFFS) addCliff(ctx, cx, cz, w, h, d, seed);
  // --- Lantern Market
  sub(ctx, at(MARKET_GATE.x, 0, MARKET_GATE.z, MARKET_GATE.ry), (c) =>
    buildLanternGate(c, MARKET_GATE.span, MARKET_GATE.h, WOOD, false),
  );
  sub(ctx, at(-58.6, 0, -9.4, Math.PI * 0.75), (c) => buildMarketStall(c, VERM, 1));
  sub(ctx, at(-43.4, 0, -9.4, -Math.PI * 0.75), (c) => buildMarketStall(c, TEAL, 2));
  // --- Windmill Heights
  addWindmillTower(ctx);
  sub(ctx, at(WIND_GATE.x, 0, WIND_GATE.z, WIND_GATE.ry), (c) =>
    buildLanternGate(c, WIND_GATE.span, WIND_GATE.h, WOOD, false),
  );
  sub(ctx, at(SHRINE.x, 0, SHRINE.z, SHRINE.ry), (c) => addShrine(c));
  for (const [hx, hz, r, seed] of HILLS) addFlowerHill(ctx, hx, hz, r, seed);
  // --- Moon Pagoda
  addPagoda(ctx, PAGODA.x, PAGODA.z);
  addTorii(ctx, PAGODA_TORII.x, PAGODA_TORII.z, PAGODA_TORII.span, PAGODA_TORII.h, {
    lanterns: true,
    shimenawa: true,
  });
  for (const sx of [-1, 1]) {
    for (const lz of [-45.5, -56.5]) addStoneLantern(ctx, PAGODA.x + sx * 3.4, lz, 1.15);
  }
  // --- Grand Torii
  addTorii(ctx, GRAND_TORII.x, GRAND_TORII.z, GRAND_TORII.span, GRAND_TORII.h, {
    lanterns: false,
    shimenawa: true,
  });
  sub(ctx, at(9.4, 0, 9.4, Math.PI / 4), (c) => addKitsune(c, 0, 0, 1.5));
  sub(ctx, at(9.4, 0, 24.6, Math.PI * 0.75), (c) => addKitsune(c, 0, 0, 1.5));
  addStoneLantern(ctx, 9.4, 17, 1.3);
  addStoneLantern(ctx, 24.6, 17, 1.3);
  // --- Shared pines
  for (const [px, pz, ph, seed] of PINES) addPine(ctx, px, pz, ph, seed);

  const meshes: THREE.Object3D[] = [];
  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  const addMerged = (bag: THREE.BufferGeometry[], shadows: boolean) => {
    if (!bag.length) return;
    const merged = mergeGeometries(bag, false);
    for (const g of bag) g.dispose();
    if (!merged) return;
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true, fog: true });
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = shadows;
    mesh.receiveShadow = shadows;
    scene.add(mesh);
    meshes.push(mesh);
    geos.push(merged);
    mats.push(mat);
  };
  addMerged(ctx.detail, true);
  addMerged(ctx.glow, false);

  // --- Rotating windmill sails
  const sails = buildWindmillSails();
  const dirX = Math.sin(WINDMILL.yaw);
  const dirZ = Math.cos(WINDMILL.yaw);
  const sailPivot = new THREE.Group();
  sailPivot.position.set(
    WINDMILL.x + dirX * WINDMILL.axleZ,
    WINDMILL.hubY,
    WINDMILL.z + dirZ * WINDMILL.axleZ,
  );
  sailPivot.rotation.y = WINDMILL.yaw;
  sailPivot.add(sails.mesh);
  scene.add(sailPivot);
  meshes.push(sailPivot);
  geos.push(sails.geo);
  mats.push(sails.mat);

  // --- Swaying gate lanterns (shared geometry per paper colour)
  const swayGeo: Record<string, THREE.BufferGeometry> = {};
  for (const [key, paper] of [['gold', GLOW], ['verm', VERM]] as const) {
    const sc: GeoCtx = { detail: [], glow: [] };
    addLantern(sc, 0, 0, 0, 0.2, paper, 0.24);
    const merged = mergeGeometries([...sc.detail, ...sc.glow], false)!;
    for (const g of [...sc.detail, ...sc.glow]) g.dispose();
    swayGeo[key] = merged;
    geos.push(merged);
  }
  const swayMat = new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true, fog: true });
  mats.push(swayMat);
  const sways: Array<{ group: THREE.Group; phase: number }> = [];
  for (const s of swayPositions()) {
    const group = new THREE.Group();
    group.position.set(s.x, s.y, s.z);
    const mesh = new THREE.Mesh(swayGeo[s.paper === GLOW ? 'gold' : 'verm']!, swayMat);
    group.add(mesh);
    scene.add(group);
    meshes.push(group);
    sways.push({ group, phase: s.phase });
  }

  let disposed = false;
  return {
    update(_dt, elapsed) {
      sails.mesh.rotation.z = -elapsed * 0.55;
      for (const s of sways) {
        s.group.rotation.z = Math.sin(elapsed * 1.25 + s.phase) * 0.1;
        s.group.rotation.x = Math.cos(elapsed * 0.9 + s.phase * 1.3) * 0.055;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const m of meshes) scene.remove(m);
      for (const g of geos) g.dispose();
      for (const m of mats) m.dispose();
    },
  };
}
