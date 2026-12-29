import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, makeRng, TAU } from './utils';

/**
 * Koi for the Vermilion Bridge canal. Fish are flattened 3D bodies (smooth
 * parametric shell + flowing fins + eyes) that glide just under the still
 * water surface; the body is built to sit between the canal bed and the water
 * plane so they read clearly from the bridge and banks without poking out.
 */

type RGB = [number, number, number];
const lin = (hex: string): RGB => {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
};
const mixC = (a: RGB, b: RGB, t: number, out: RGB): RGB => {
  out[0] = a[0] + (b[0] - a[0]) * t;
  out[1] = a[1] + (b[1] - a[1]) * t;
  out[2] = a[2] + (b[2] - a[2]) * t;
  return out;
};

const CREAM = lin('#F5EAD0');
const VERMILION = lin('#E2401F');
const ORANGE = lin('#EC7B22');
const INK = lin('#151313');
const GOLD = lin('#E6AC32');
const GOLD_DEEP = lin('#BC7C24');
const ASAGI_BLUE = lin('#5C7B9B');
const ASAGI_PALE = lin('#D8D2C2');
const FIN_CREAM = lin('#F6EEDC');

type KoiStyle = 'kohaku' | 'sanke' | 'showa' | 'ogon' | 'tancho' | 'asagi';

interface Blob {
  u: number;
  th: number;
  ru: number;
  rt: number;
  patch: RGB;
}

interface KoiPattern {
  base: RGB;
  blobs: Blob[];
  finAccent: RGB;
  finEdge: RGB;
}

const angleDiff = (a: number, b: number): number => {
  let d = a - b;
  while (d > Math.PI) d -= TAU;
  while (d < -Math.PI) d += TAU;
  return d;
};

function makePattern(style: KoiStyle, rng: () => number): KoiPattern {
  const blobs: Blob[] = [];
  switch (style) {
    case 'kohaku': {
      const n = 2 + Math.floor(rng() * 2);
      for (let i = 0; i < n; i++) {
        blobs.push({
          u: 0.16 + (i / n) * 0.62 + rng() * 0.1,
          th: (rng() - 0.5) * 0.7,
          ru: 0.1 + rng() * 0.08,
          rt: 0.55 + rng() * 0.35,
          patch: VERMILION,
        });
      }
      return { base: CREAM, blobs, finAccent: VERMILION, finEdge: CREAM };
    }
    case 'sanke': {
      blobs.push({ u: 0.26 + rng() * 0.08, th: (rng() - 0.5) * 0.5, ru: 0.13 + rng() * 0.05, rt: 0.6 + rng() * 0.25, patch: VERMILION });
      blobs.push({ u: 0.58 + rng() * 0.1, th: (rng() - 0.5) * 0.5, ru: 0.11 + rng() * 0.05, rt: 0.55 + rng() * 0.25, patch: VERMILION });
      blobs.push({ u: 0.34 + rng() * 0.1, th: 0.5 + rng() * 0.25, ru: 0.045, rt: 0.22, patch: INK });
      blobs.push({ u: 0.7 + rng() * 0.1, th: -0.45 - rng() * 0.2, ru: 0.04, rt: 0.2, patch: INK });
      return { base: CREAM, blobs, finAccent: VERMILION, finEdge: CREAM };
    }
    case 'showa': {
      blobs.push({ u: 0.22 + rng() * 0.08, th: (rng() - 0.5) * 0.6, ru: 0.14, rt: 0.65, patch: VERMILION });
      blobs.push({ u: 0.52 + rng() * 0.08, th: 0.25, ru: 0.12, rt: 0.6, patch: VERMILION });
      blobs.push({ u: 0.76 + rng() * 0.08, th: -0.2, ru: 0.1, rt: 0.5, patch: CREAM });
      blobs.push({ u: 0.4, th: -0.55, ru: 0.09, rt: 0.4, patch: CREAM });
      blobs.push({ u: 0.62, th: 0.55, ru: 0.07, rt: 0.35, patch: INK });
      return { base: INK, blobs, finAccent: VERMILION, finEdge: CREAM };
    }
    case 'ogon': {
      blobs.push({ u: 0.35, th: 0.1, ru: 0.22, rt: 0.9, patch: GOLD_DEEP });
      blobs.push({ u: 0.72, th: -0.1, ru: 0.16, rt: 0.8, patch: GOLD });
      return { base: GOLD, blobs, finAccent: GOLD_DEEP, finEdge: GOLD };
    }
    case 'tancho': {
      blobs.push({ u: 0.09 + rng() * 0.02, th: 0, ru: 0.075, rt: 0.42, patch: VERMILION });
      return { base: CREAM, blobs, finAccent: CREAM, finEdge: CREAM };
    }
    case 'asagi':
    default: {
      blobs.push({ u: 0.25 + rng() * 0.1, th: 1.75, ru: 0.12, rt: 0.4, patch: ORANGE });
      blobs.push({ u: 0.6 + rng() * 0.1, th: -1.75, ru: 0.1, rt: 0.4, patch: ORANGE });
      return { base: ASAGI_BLUE, blobs, finAccent: ORANGE, finEdge: ASAGI_PALE };
    }
  }
}

function bodyColor(p: KoiPattern, u: number, theta: number, out: RGB): RGB {
  const th = angleDiff(theta, 0);
  let chosen = p.base;
  let patchMix = 0;
  for (let i = 0; i < p.blobs.length; i++) {
    const b = p.blobs[i]!;
    const dth = angleDiff(th, b.th);
    const d2 = ((u - b.u) / b.ru) ** 2 + (dth / b.rt) ** 2;
    if (d2 < 1) {
      chosen = b.patch;
      patchMix = 1;
      break;
    }
  }
  // Pale belly wash (only seen from low angles, keeps the underside from going flat).
  const under = clamp((-Math.cos(th) - 0.2) / 0.55, 0, 1);
  if (patchMix === 0 || under > 0) {
    const bellyT = under * (chosen === p.base ? 0.55 : 0.35);
    mixC(chosen, FIN_CREAM, bellyT, out);
  } else {
    out[0] = chosen[0];
    out[1] = chosen[1];
    out[2] = chosen[2];
  }
  return out;
}

// ------------------------------------------------------------------ parametric builders

const RING_U = 20;
const RING_T = 12;

function bodyProfile(u: number): number {
  const t = clamp(0.07 + u * 0.88, 0, 1);
  return Math.pow(Math.sin(Math.PI * t), 0.56) * (1 - 0.34 * Math.pow(u, 5));
}

function buildBody(L: number, p: KoiPattern): THREE.BufferGeometry {
  const halfH = 0.072 * L;
  const halfW = 0.092 * L;
  const xNose = L * 0.46;
  const xTail = -L * 0.46;
  const cols = RING_T + 1;
  const pos: number[] = [];
  const col: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const c: RGB = [0, 0, 0];

  for (let iu = 0; iu <= RING_U; iu++) {
    const u = iu / RING_U;
    const x = xNose + (xTail - xNose) * u;
    const prof = bodyProfile(u);
    // Slight belly fullness: cross-section widest a touch below the lateral line.
    const belly = 1 + 0.1 * Math.sin(Math.PI * u);
    for (let it = 0; it <= RING_T; it++) {
      const th = (it / RING_T) * TAU;
      const y = Math.cos(th) * halfH * prof * (Math.cos(th) < 0 ? belly : 1);
      const z = Math.sin(th) * halfW * prof * (Math.cos(th) > 0 ? 0.94 : 1.03);
      pos.push(x, y, z);
      bodyColor(p, u, th, c);
      // Gentle dorsal darkening for depth on the back.
      const top = Math.max(0, Math.cos(th));
      const shade = 1 - 0.12 * top * top;
      col.push(c[0] * shade, c[1] * shade, c[2] * shade);
      uv.push(it / RING_T, u);
    }
  }
  for (let iu = 0; iu < RING_U; iu++) {
    for (let it = 0; it < RING_T; it++) {
      const a = iu * cols + it;
      const b = a + cols;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  // Rounded nose and tail caps.
  const noseApex = pos.length / 3;
  bodyColor(p, 0, 0, c);
  pos.push(L * 0.5, 0, 0);
  col.push(c[0], c[1], c[2]);
  uv.push(0.5, 0);
  for (let it = 0; it < RING_T; it++) idx.push(noseApex, it, it + 1);
  const tailApex = pos.length / 3;
  bodyColor(p, 1, 0, c);
  pos.push(-L * 0.5, 0, 0);
  col.push(c[0], c[1], c[2]);
  uv.push(0.5, 1);
  const tailRing = RING_U * cols;
  for (let it = 0; it < RING_T; it++) idx.push(tailApex, tailRing + it + 1, tailRing + it);

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

class FinSurface {
  pos: number[] = [];
  col: number[] = [];
  uv: number[] = [];
  idx: number[] = [];
  count = 0;

  vert(x: number, y: number, z: number, c: RGB, u: number, v: number): number {
    this.pos.push(x, y, z);
    this.col.push(c[0], c[1], c[2]);
    this.uv.push(u, v);
    return this.count++;
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    return g;
  }
}

const paintFin = (p: KoiPattern, t: number, edge: number, out: RGB): RGB => {
  // Fins fade from the body accent at the root to pale translucent edges.
  const e = clamp(edge * 0.65 + t * 0.35, 0, 1);
  mixC(p.finAccent, p.finEdge, 0.3 + e * 0.65, out);
  return out;
};

function buildTail(L: number, p: KoiPattern): THREE.BufferGeometry {
  const s = new FinSurface();
  const NT = 8;
  const NS = 10;
  const c: RGB = [0, 0, 0];
  for (let it = 0; it <= NT; it++) {
    const t = it / NT;
    for (let is = 0; is <= NS; is++) {
      const sn = (is / NS) * 2 - 1;
      const lobe = Math.abs(sn);
      // Forked fan: lobes sweep back further than the centre notch.
      const len = L * (0.27 + 0.17 * Math.pow(lobe, 1.3));
      const x = -t * len;
      const halfSpread = L * (0.03 + 0.125 * Math.pow(t, 0.82));
      const z = sn * halfSpread + Math.sin(t * 2.6 + sn * 1.3) * 0.018 * L * t;
      const y = Math.sin(t * Math.PI * 0.9 + sn * 1.1) * 0.014 * L * t - t * 0.008 * L;
      // Fine ray streaks across the fan.
      const rays = 0.5 + 0.5 * Math.cos(sn * 9.5);
      paintFin(p, t, 0.55 + rays * 0.45, c);
      const k = 0.92 + rays * 0.14;
      s.vert(x, y, z, [c[0] * k, c[1] * k, c[2] * k], (sn + 1) * 0.5, t);
    }
  }
  const cols = NS + 1;
  for (let it = 0; it < NT; it++) {
    for (let is = 0; is < NS; is++) {
      const a = it * cols + is;
      s.idx.push(a, a + cols, a + 1, a + 1, a + cols, a + cols + 1);
    }
  }
  return s.build();
}

function buildDorsal(L: number, p: KoiPattern): THREE.BufferGeometry {
  const s = new FinSurface();
  const NT = 8;
  const NJ = 3;
  const c: RGB = [0, 0, 0];
  const rootY = 0.046 * L;
  for (let it = 0; it <= NT; it++) {
    const t = it / NT;
    const xRoot = L * (0.17 - 0.35 * t);
    const prof = bodyProfile((0.46 * L - xRoot) / (0.92 * L));
    const h = L * 0.026 * Math.pow(Math.sin(Math.PI * clamp(t * 0.94 + 0.03, 0, 1)), 0.55);
    for (let ij = 0; ij <= NJ; ij++) {
      const j = ij / NJ;
      const y = Math.max(rootY * 0.4, rootY * prof) + h * j;
      const x = xRoot - h * j * 0.55;
      const z = Math.sin(t * 5.2 + j * 1.4) * 0.004 * L;
      paintFin(p, j, 0.35 + 0.4 * t, c);
      s.vert(x, y, z, c, t, j);
    }
  }
  const cols = NJ + 1;
  for (let it = 0; it < NT; it++) {
    for (let ij = 0; ij < NJ; ij++) {
      const a = it * cols + ij;
      s.idx.push(a, a + cols, a + 1, a + 1, a + cols, a + cols + 1);
    }
  }
  return s.build();
}

function buildPectoral(L: number, p: KoiPattern, side: number, rx: number, ry: number, rz: number, len: number): THREE.BufferGeometry {
  const s = new FinSurface();
  const NT = 5;
  const NS = 6;
  const c: RGB = [0, 0, 0];
  for (let it = 0; it <= NT; it++) {
    const t = it / NT;
    for (let is = 0; is <= NS; is++) {
      const sn = (is / NS) * 2 - 1;
      const ang = 1.08 + sn * 0.5;
      const r = t * len * (0.82 + 0.18 * Math.cos(sn * 1.2));
      const x = rx - Math.cos(ang) * r;
      const z = rz + side * Math.sin(ang) * r;
      const y = ry - 0.03 * L * t + Math.sin(Math.PI * t) * 0.012 * L + sn * 0.006 * L * t;
      const rays = 0.5 + 0.5 * Math.cos(sn * 7.0);
      paintFin(p, t, 0.5 + rays * 0.5, c);
      s.vert(x, y, z, c, sn * 0.5 + 0.5, t);
    }
  }
  const cols = NS + 1;
  for (let it = 0; it < NT; it++) {
    for (let is = 0; is < NS; is++) {
      const a = it * cols + is;
      s.idx.push(a, a + cols, a + 1, a + 1, a + cols, a + cols + 1);
    }
  }
  return s.build();
}

const paintSolid = (g: THREE.BufferGeometry, c: RGB): THREE.BufferGeometry => {
  const n = g.attributes.position!.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    arr[i * 3] = c[0];
    arr[i * 3 + 1] = c[1];
    arr[i * 3 + 2] = c[2];
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
};

function buildEyes(L: number, p: KoiPattern): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const ex = L * 0.39;
  const ey = L * 0.018;
  const ez = L * 0.047;
  const iris = lin('#C8A24A');
  const pupil = INK;
  for (const side of [-1, 1]) {
    const ring = paintSolid(new THREE.SphereGeometry(L * 0.014, 8, 6), p.base === INK ? CREAM : iris);
    ring.scale(1.0, 1.0, 0.72);
    ring.translate(ex, ey, side * ez);
    parts.push(ring);
    const dot = paintSolid(new THREE.SphereGeometry(L * 0.0085, 7, 5), pupil);
    dot.scale(1.0, 1.0, 0.8);
    dot.translate(ex + L * 0.003, ey, side * (ez + L * 0.006));
    parts.push(dot);
  }
  const merged = mergeGeometries(parts, false)!;
  for (const g of parts) g.dispose();
  return merged;
}

function buildKoi(L: number, style: KoiStyle, seed: number): { body: THREE.BufferGeometry; tail: THREE.BufferGeometry } {
  const rng = makeRng(seed * 7717 + 31);
  const p = makePattern(style, rng);
  const parts: THREE.BufferGeometry[] = [];
  parts.push(buildBody(L, p));
  parts.push(buildDorsal(L, p));
  parts.push(buildPectoral(L, p, 1, L * 0.22, -L * 0.008, L * 0.062, L * 0.2));
  parts.push(buildPectoral(L, p, -1, L * 0.22, -L * 0.008, -L * 0.062, L * 0.2));
  parts.push(buildPectoral(L, p, 1, -L * 0.08, -L * 0.038, L * 0.042, L * 0.09));
  parts.push(buildPectoral(L, p, -1, -L * 0.08, -L * 0.038, -L * 0.042, L * 0.09));
  const eyes = buildEyes(L, p);
  parts.push(eyes);
  const body = mergeGeometries(parts, false)!;
  for (const g of parts) g.dispose();
  const tail = buildTail(L, p);
  return { body, tail };
}

// ------------------------------------------------------------------ school

export interface KoiCanalOptions {
  x0: number;
  x1: number;
  z: number;
  half: number;
  surfaceY: number;
  bedY: number;
}

export interface KoiCanalHandle {
  group: THREE.Group;
  update(elapsed: number): void;
  dispose(): void;
}

interface FishSpec {
  cx: number;
  ax: number;
  cz: number;
  az: number;
  speed: number;
  phase: number;
  style: KoiStyle;
  L: number;
}

const SCHOOL: FishSpec[] = [
  { cx: -22.5, ax: 2.0, cz: 24.5, az: 0.5, speed: 0.21, phase: 0.2, style: 'kohaku', L: 0.61 },
  { cx: -20.9, ax: 1.4, cz: 25.8, az: 0.42, speed: 0.27, phase: 2.3, style: 'sanke', L: 0.52 },
  { cx: -11.4, ax: 2.0, cz: 24.7, az: 0.55, speed: 0.19, phase: 4.1, style: 'ogon', L: 0.59 },
  { cx: -13.0, ax: 1.45, cz: 25.9, az: 0.36, speed: 0.29, phase: 1.2, style: 'tancho', L: 0.48 },
  { cx: -9.2, ax: 1.6, cz: 24.3, az: 0.5, speed: 0.23, phase: 3.3, style: 'showa', L: 0.55 },
  { cx: -24.4, ax: 2.3, cz: 25.9, az: 0.42, speed: 0.17, phase: 5.0, style: 'asagi', L: 0.53 },
  { cx: -16.5, ax: 1.0, cz: 24.9, az: 0.32, speed: 0.25, phase: 0.9, style: 'kohaku', L: 0.46 },
  { cx: -16.8, ax: 1.15, cz: 26.05, az: 0.3, speed: 0.2, phase: 3.9, style: 'sanke', L: 0.53 },
  { cx: -10.8, ax: 1.25, cz: 26.05, az: 0.28, speed: 0.31, phase: 1.8, style: 'ogon', L: 0.46 },
];

export function createKoiCanal(scene: THREE.Scene, opts: KoiCanalOptions): KoiCanalHandle {
  const group = new THREE.Group();
  scene.add(group);
  // Unlit vertex colours keep koi patterns vivid through the tinted water sheet.
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, fog: true, toneMapped: false });
  const geos: THREE.BufferGeometry[] = [];
  // Flatten slightly and sit just above the bed so dorsal fins stay under the surface.
  const y = opts.bedY + (opts.surfaceY - opts.bedY) * 0.47;
  const fish: Array<{
    root: THREE.Group;
    body: THREE.Group;
    tail: THREE.Group;
    spec: FishSpec;
    dirSpeed: number;
  }> = [];

  for (let i = 0; i < SCHOOL.length; i++) {
    const spec = SCHOOL[i]!;
    const { body, tail } = buildKoi(spec.L, spec.style, i + 1);
    geos.push(body, tail);
    const root = new THREE.Group();
    root.position.set(spec.cx, y, spec.cz);
    const bodyPivot = new THREE.Group();
    const bodyMesh = new THREE.Mesh(body, mat);
    bodyMesh.castShadow = false;
    bodyMesh.receiveShadow = false;
    bodyPivot.add(bodyMesh);
    root.add(bodyPivot);
    root.scale.y = 0.85;
    const tailPivot = new THREE.Group();
    // Pivot sits on the tail peduncle so the fan swings side to side.
    tailPivot.position.set(-spec.L * 0.44, 0, 0);
    const tailMesh = new THREE.Mesh(tail, mat);
    tailMesh.position.set(0, 0, 0);
    tailPivot.add(tailMesh);
    bodyPivot.add(tailPivot);
    group.add(root);
    fish.push({ root, body: bodyPivot, tail: tailPivot, spec, dirSpeed: 1 });
  }

  const update = (elapsed: number): void => {
    for (let i = 0; i < fish.length; i++) {
      const f = fish[i]!;
      const s = f.spec;
      const ph = s.phase;
      const w = elapsed * s.speed + ph;
      const x = clamp(s.cx + s.ax * Math.sin(w), opts.x0 + 0.85, opts.x1 - 0.85);
      const z = clamp(
        s.cz + s.az * Math.sin(w * 0.63 + 1.1 + ph * 0.3),
        opts.z - opts.half + 0.42,
        opts.z + opts.half - 0.42,
      );
      const dx = s.ax * Math.cos(w) * s.speed;
      const dz = s.az * 0.63 * Math.cos(w * 0.63 + 1.1 + ph * 0.3) * s.speed;
      const heading = Math.atan2(-dz, dx);
      f.root.position.set(x, y, z);
      f.root.rotation.y = heading;
      const beat = elapsed * (3.2 + s.speed * 4.5) + ph * 1.7;
      // Tail swings in the horizontal plane and the body answers with a tiny yaw.
      f.tail.rotation.y = Math.sin(beat) * 0.42 + Math.sin(beat * 2.0) * 0.07;
      f.body.rotation.y = Math.sin(beat - 0.9) * 0.055;
      f.root.position.y = y + Math.sin(elapsed * 0.8 + ph) * 0.002;
    }
  };

  update(0);

  return {
    group,
    update,
    dispose() {
      scene.remove(group);
      for (const g of geos) g.dispose();
      mat.dispose();
    },
  };
}
