/**
 * WATER LAB v2 — "FROZEN MOMENT"
 *
 * Experimental water attack kit for Neon Breach. Self-contained: pure Three.js + GLSL, no runtime assets.
 *
 *   slot 1 (light)  FROST FANG        — a liquid crescent that freezes mid-air, holds, then shatters.
 *   slot 2 (heavy)  GLACIER LOTUS     — a charged water bead crystallises into a faceted ice lotus, then shatters in unison.
 *   slot 3 (move/V) STILLWATER REQUIEM— time stops; the arena becomes a stillwater clock, ice tendrils rise,
 *                                       three lotuses bloom and every crystal shatters on the same frame.
 *
 * The host owns the renderer + post pass; this module returns a `WaterLabPost` struct each frame
 * (flash / zoom blur / chroma / desaturation / speed lines / shake / world time scale) that the host
 * applies in its screen-space pass and camera rig.
 */

import * as THREE from 'three';

export type AttackId = 'light' | 'heavy' | 'signature';

export interface WaterLabPost {
  flash: number;
  flashTint: THREE.Color;
  zoomBlur: number;
  chroma: number;
  desat: number;
  speedLines: number;
  frost: number;
  shake: number;
  timeScale: number;
  focus: THREE.Vector3;
}

export type WaterLabEvent =
  | { type: 'hit'; attack: AttackId; power: number; at: THREE.Vector3 }
  | { type: 'freeze'; on: boolean }
  | { type: 'done'; attack: AttackId };

export interface WaterLabOptions {
  groundAt?: (x: number, z: number) => number;
  onEvent?: (e: WaterLabEvent) => void;
  /** Quality scale (1 = desktop high, 0.6 = medium, 0.35 = phone turbo). */
  quality?: number;
}

export interface WaterV2 {
  group: THREE.Group;
  light(origin: THREE.Vector3, dir: THREE.Vector3): void;
  heavy(origin: THREE.Vector3, dir: THREE.Vector3, charge?: number): void;
  charge(origin: THREE.Vector3, dir: THREE.Vector3, amount: number): void;
  cancelCharge(): void;
  signature(origin: THREE.Vector3, dir: THREE.Vector3): void;
  update(dt: number, camera: THREE.Camera): WaterLabPost;
  readonly dur: Record<AttackId, number>;
  stats(): { drawCalls: number; tris: number };
  dispose(): void;
}

// ---------------------------------------------------------------------------------------------------------------
// palette (linear HDR, mirrors ELEMENT_VFX.water)

const COL = {
  deep: [0.015, 0.06, 0.2],
  mid: [0.04, 0.38, 0.95],
  hot: [0.12, 1.25, 2.4],
  flash: [0.8, 1.8, 2.4],
  accent: [0.05, 0.7, 1.5],
  white: [2.4, 2.6, 2.8],
};
const v3 = (c: number[]) => new THREE.Vector3(c[0], c[1], c[2]);

// ---------------------------------------------------------------------------------------------------------------
// small math helpers

const TAU = Math.PI * 2;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const ramp = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));
const smooth = (a: number, b: number, x: number) => {
  const t = ramp(x, a, b);
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const easeOut = (t: number) => 1 - Math.pow(1 - clamp01(t), 3);
const easeOutQuint = (t: number) => 1 - Math.pow(1 - clamp01(t), 5);
const bell = (t: number, a: number, peak: number, b: number) => (t < peak ? smooth(a, peak, t) : 1 - smooth(peak, b, t));

function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------------------------------------------
// shared GLSL

const GLSL_NOISE = /* glsl */ `
float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
float vnoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash31(i);
  float b = hash31(i + vec3(1.0, 0.0, 0.0));
  float c = hash31(i + vec3(0.0, 1.0, 0.0));
  float d = hash31(i + vec3(1.0, 1.0, 0.0));
  float e = hash31(i + vec3(0.0, 0.0, 1.0));
  float g = hash31(i + vec3(1.0, 0.0, 1.0));
  float h = hash31(i + vec3(0.0, 1.0, 1.0));
  float k = hash31(i + vec3(1.0, 1.0, 1.0));
  return mix(mix(mix(a, b, f.x), mix(c, d, f.x), f.y), mix(mix(e, g, f.x), mix(h, k, f.x), f.y), f.z);
}
`;

const GLSL_FACET_NORMAL = /* glsl */ `
vec3 facetNormal(vec3 worldPos, out vec3 viewDir) {
  vec3 N = normalize(cross(dFdx(worldPos), dFdy(worldPos)));
  viewDir = normalize(cameraPosition - worldPos);
  if (dot(N, viewDir) < 0.0) N = -N;
  return N;
}
`;

function mat(opts: {
  uniforms: Record<string, THREE.IUniform>;
  vertex: string;
  fragment: string;
  transparent?: boolean;
  additive?: boolean;
  side?: THREE.Side;
  depthWrite?: boolean;
}): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({
    uniforms: opts.uniforms,
    vertexShader: opts.vertex,
    fragmentShader: opts.fragment,
    transparent: opts.transparent ?? false,
    depthWrite: opts.depthWrite ?? !opts.transparent,
    blending: opts.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    side: opts.side ?? THREE.FrontSide,
  });
  return m;
}

const uf = (v: number) => ({ value: v }) as THREE.IUniform<number>;
const uv3 = (c: number[] | THREE.Vector3) => ({
  value: c instanceof THREE.Vector3 ? c : new THREE.Vector3(c[0], c[1], c[2]),
}) as THREE.IUniform<THREE.Vector3>;

// ---------------------------------------------------------------------------------------------------------------
// LOTUS — procedural crystal petals, one merged geometry, animated entirely in the vertex shader.
//
// Local petal (unit): base at origin, +Y along the petal, +Z outward (radial). At full bloom the petal is
// rotated about local X by an opening angle that depends on its whorl (inner = upright, outer = splayed).

const PETAL_W = 0.42;
const PETAL_BEND = 0.42;
const PETAL_RIDGE = 0.055;
const PETAL_CUP = 0.1;
const PETAL_T_STEPS = 6;
const PETAL_V_STEPS = 2;
const WHORL_COUNTS = [3, 6, 9, 12, 15];

interface PetalSeed {
  yaw: number;
  whorl: number; // 0 inner .. 1 outer
  seed: number;
  scale: number;
}

function makePetalSeeds(counts: number[] = WHORL_COUNTS, seed = 7): PetalSeed[] {
  const rng = makeRng(seed);
  const out: PetalSeed[] = [];
  const whorls = counts.length;
  for (let w = 0; w < whorls; w++) {
    const wn = w / (whorls - 1);
    const count = counts[w];
    const offset = rng() * TAU;
    for (let i = 0; i < count; i++) {
      out.push({
        yaw: (i / count) * TAU + offset + (rng() - 0.5) * 0.12,
        whorl: wn,
        seed: rng(),
        scale: lerp(0.52, 1.0, smooth(0, 1, wn)) * (0.94 + rng() * 0.12),
      });
    }
  }
  return out;
}

function buildLotusGeometry(petals: PetalSeed[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const uvs: number[] = [];
  const meta: number[] = [];
  const idx: number[] = [];
  let base = 0;
  for (const p of petals) {
    for (let it = 0; it <= PETAL_T_STEPS; it++) {
      const t = it / PETAL_T_STEPS;
      const hw = PETAL_W * Math.pow(Math.max(Math.sin(Math.PI * t), 0), 0.65);
      for (let iv = 0; iv <= PETAL_V_STEPS; iv++) {
        const v = (iv / PETAL_V_STEPS) * 2 - 1;
        const x = v * hw;
        const y = t;
        const z = -(PETAL_BEND * t * t + PETAL_RIDGE * (1 - Math.abs(v)) + PETAL_CUP * v * v * Math.sin(Math.PI * t));
        pos.push(x, y, z);
        uvs.push(t, v);
        meta.push(p.yaw, p.whorl, p.seed, p.scale);
      }
    }
    const row = PETAL_V_STEPS + 1;
    for (let it = 0; it < PETAL_T_STEPS; it++) {
      for (let iv = 0; iv < PETAL_V_STEPS; iv++) {
        const a = base + it * row + iv;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        // front faces toward the outer side of the petal (+Z when flat)
        idx.push(a, c, b, b, c, d);
      }
    }
    base += (PETAL_T_STEPS + 1) * (PETAL_V_STEPS + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aUV', new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute('aPetal', new THREE.Float32BufferAttribute(meta, 4));
  g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.55, 0), 1.6);
  return g;
}

/** World position of a point on a fully open petal — mirrors the vertex shader maths (for shard emission). */
function petalPoint(center: THREE.Vector3, size: number, p: PetalSeed, t: number, v: number, out: THREE.Vector3): THREE.Vector3 {
  const theta = lerp(0.36, 1.0, p.whorl);
  const hw = PETAL_W * Math.pow(Math.max(Math.sin(Math.PI * t), 0), 0.65);
  let x = v * hw;
  let y = t;
  let z = -(PETAL_BEND * t * t + PETAL_RIDGE * (1 - Math.abs(v)) + PETAL_CUP * v * v * Math.sin(Math.PI * t));
  x *= p.scale;
  y *= p.scale;
  z *= p.scale;
  const cs = Math.cos(theta);
  const sn = Math.sin(theta);
  const y2 = y * cs - z * sn;
  const z2 = y * sn + z * cs;
  const cy = Math.cos(p.yaw);
  const sy = Math.sin(p.yaw);
  const x3 = x * cy + z2 * sy;
  const z3 = -x * sy + z2 * cy;
  return out.set(center.x + x3 * size, center.y + y2 * size, center.z + z3 * size);
}

function makeLotusMaterial() {
  return mat({
    side: THREE.DoubleSide,
    uniforms: {
      uOpen: uf(0),
      uTime: uf(0),
      uGlow: uf(0.3),
      uCrack: uf(0),
      uFlutter: uf(1),
      uColDeep: uv3(COL.deep),
      uColMid: uv3(COL.mid),
      uColHot: uv3(COL.hot),
    },
    vertex: /* glsl */ `
      attribute vec4 aPetal; // yaw, whorl, seed, scale
      attribute vec2 aUV;
      uniform float uOpen, uTime, uFlutter;
      varying vec2 vUV;
      varying vec3 vWorld;
      varying float vWhorl;
      varying float vSeed;
      varying float vOpen;
      void main() {
        float w = aPetal.y;
        float seed = aPetal.z;
        float o = clamp((uOpen - w * 0.28) / 0.72, 0.0, 1.0);
        o = o * o * (3.0 - 2.0 * o);
        float theta = mix(0.05, mix(0.36, 1.0, w), o);
        float g = mix(0.34, 1.0, o) * aPetal.w;
        vec3 p = position * g;
        float cs = cos(theta);
        float sn = sin(theta);
        vec3 q = vec3(p.x, p.y * cs - p.z * sn, p.y * sn + p.z * cs);
        float ya = aPetal.x + sin(uTime * 0.9 + seed * 6.283) * 0.02 * uFlutter;
        float cy = cos(ya);
        float sy = sin(ya);
        q = vec3(q.x * cy + q.z * sy, q.y, -q.x * sy + q.z * cy);
        vec4 wp = modelMatrix * vec4(q, 1.0);
        vWorld = wp.xyz;
        vUV = aUV;
        vWhorl = w;
        vSeed = seed;
        vOpen = o;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragment: /* glsl */ `
      uniform float uTime, uGlow, uCrack;
      uniform vec3 uColDeep, uColMid, uColHot;
      varying vec2 vUV;
      varying vec3 vWorld;
      varying float vWhorl;
      varying float vSeed;
      varying float vOpen;
      ${GLSL_NOISE}${GLSL_FACET_NORMAL}
      void main() {
        vec3 V;
        vec3 N = facetNormal(vWorld, V);
        float ndv = clamp(dot(N, V), 0.0, 1.0);
        float fres = pow(1.0 - ndv, 2.4);
        vec3 L = normalize(vec3(0.32, 0.86, 0.38));
        float diff = clamp(dot(N, L), 0.0, 1.0);
        float spec = pow(clamp(dot(N, normalize(L + V)), 0.0, 1.0), 42.0);
        float t = vUV.x;
        float across = abs(vUV.y);
        // gradient along the petal: hot at the receptacle, deep at the tip
        vec3 base = mix(uColHot * 0.8, uColMid, smoothstep(0.0, 0.2, t));
        base = mix(base, uColDeep, smoothstep(0.18, 0.9, t));
        base = mix(base, base * 1.45, vWhorl);           // outer whorls a touch brighter
        // chevron veins
        float vein = pow(abs(sin(t * 13.0 - across * 4.5 + vSeed * 6.0)), 14.0);
        float core = exp(-t * 3.4) * (1.0 - across * 0.3);
        vec3 col = base * (0.36 + 0.9 * diff);
        col += uColHot * fres * 0.36;
        col += uColHot * vein * 0.11 * (0.25 + 0.75 * diff);
        col += uColHot * core * (0.12 + uGlow * 0.36);
        col += vec3(1.0, 1.02, 1.05) * spec * 0.7;
        // frozen glints
        float h = hash31(floor(vWorld * 26.0));
        col += vec3(0.9, 1.0, 1.15) * step(0.985, h) * (0.35 + 0.65 * sin(uTime * 22.0 + h * 80.0)) * (0.2 + fres * 0.7);
        // pre-shatter fracture glow
        float crackVein = pow(abs(sin(vSeed * 31.0 + t * 34.0 + across * 6.0)), 30.0) * smoothstep(0.0, 0.5, t);
        col += vec3(0.36, 0.72, 1.15) * uCrack * (0.1 + crackVein * 1.1 + fres * 0.36 + core * 0.45);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function makeCoreMaterial() {
  return mat({
    additive: true,
    transparent: true,
    depthWrite: false,
    uniforms: { uTime: uf(0), uGlow: uf(0.5), uVisible: uf(1), uCol: uv3(COL.hot), uColHot: uv3(COL.hot) },
    vertex: /* glsl */ `
      uniform float uTime;
      varying vec3 vWorld;
      varying vec3 vLocal;
      void main() {
        vec3 p = position;
        float n = sin(p.y * 9.0 + uTime * 5.0) * 0.045 + sin(p.x * 11.0 + uTime * 4.0) * 0.03;
        p *= 1.0 + n;
        vLocal = p;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragment: /* glsl */ `
      uniform float uTime, uGlow, uVisible;
      uniform vec3 uCol, uColHot;
      varying vec3 vWorld;
      varying vec3 vLocal;
      ${GLSL_FACET_NORMAL}
      void main() {
        vec3 V;
        vec3 N = facetNormal(vWorld, V);
        float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 1.6);
        float pulse = 0.75 + 0.25 * sin(uTime * 5.5);
        vec3 col = mix(uCol * 0.55, uColHot, fres * 0.75) * (0.3 + uGlow * 0.5) * pulse;
        col += vec3(1.0, 1.0, 1.05) * fres * fres * 0.45;
        gl_FragColor = vec4(col * uVisible, 1.0);
      }
    `,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// LIQUID ORB — water bead for the heavy charge + flight (blends liquid → crystal).

const ORB_TRI_DETAIL = 3;

function makeOrbMaterial() {
  return mat({
    transparent: true,
    uniforms: {
      uTime: uf(0),
      uFreeze: uf(0),
      uWobble: uf(1),
      uAlpha: uf(1),
      uColDeep: uv3(COL.deep),
      uColMid: uv3(COL.mid),
      uColHot: uv3(COL.hot),
    },
    vertex: /* glsl */ `
      uniform float uTime, uWobble;
      varying vec3 vWorld;
      varying vec3 vLocal;
      void main() {
        vec3 p = position;
        float n = sin(p.y * 7.0 + uTime * 5.0) * 0.06 + sin(p.x * 6.0 + uTime * 3.7) * 0.05 + sin(p.z * 8.0 - uTime * 4.3) * 0.045;
        p += normalize(p) * n * uWobble;
        vLocal = p;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragment: /* glsl */ `
      uniform float uTime, uFreeze, uAlpha;
      uniform vec3 uColDeep, uColMid, uColHot;
      varying vec3 vWorld;
      varying vec3 vLocal;
      ${GLSL_NOISE}${GLSL_FACET_NORMAL}
      void main() {
        vec3 V;
        vec3 N = facetNormal(vWorld, V);
        float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.0);
        float sw = sin(vLocal.y * 8.0 + atan(vLocal.z, vLocal.x) * 3.0 - uTime * 5.0 + sin(vLocal.x * 12.0) * 1.3);
        float veins = smoothstep(0.5, 0.95, sw * 0.5 + 0.5);
        vec3 liq = mix(uColMid * 0.7, uColHot, fres * 0.5 + veins * 0.35);
        liq += uColHot * pow(fres, 3.0) * 0.5;
        liq += vec3(1.0, 1.02, 1.05) * pow(clamp(dot(N, normalize(vec3(0.45, 0.8, 0.4) + V)), 0.0, 1.0), 46.0) * 1.0;
        vec3 ice = mix(uColMid * 0.9, uColHot, 0.3 + fres * 0.7) + vec3(1.0) * fres * fres * 0.35;
        vec3 col = mix(liq, ice, uFreeze);
        gl_FragColor = vec4(col, uAlpha);
      }
    `,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// CRESCENT — upright crescent sheet in the caster frame (+Z forward), liquid → crystal → gone.

const CRESCENT_SEG = 44;
const CRESCENT_R = 2.3;
const CRESCENT_W = 0.78;
const CRESCENT_SPAN = 2.55;
const CRESCENT_RISE = 0.8;

function crescentPoint(u: number, v: number, out: THREE.Vector3): THREE.Vector3 {
  const a = (u - 0.5) * CRESCENT_SPAN;
  const shape = Math.pow(Math.max(Math.sin(Math.PI * u), 0), 0.75);
  const r = CRESCENT_R + v * CRESCENT_W * shape;
  const t = Math.abs(u - 0.5) * 2;
  const y = CRESCENT_RISE * Math.pow(t, 1.8) + 0.16 * v * shape;
  return out.set(Math.sin(a) * r, y, Math.cos(a) * r - CRESCENT_R * 0.78);
}

function buildCrescentGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];
  const rows = 3;
  const tmp = new THREE.Vector3();
  for (let i = 0; i <= CRESCENT_SEG; i++) {
    const u = i / CRESCENT_SEG;
    for (let j = 0; j < rows; j++) {
      const v = (j / (rows - 1)) * 2 - 1;
      crescentPoint(u, v, tmp);
      pos.push(tmp.x, tmp.y, tmp.z);
      uvs.push(u, v);
    }
  }
  for (let i = 0; i < CRESCENT_SEG; i++) {
    for (let j = 0; j < rows - 1; j++) {
      const a = i * rows + j;
      const b = a + rows;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aUV', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

function makeCrescentMaterial() {
  return mat({
    additive: true,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: uf(0),
      uFront: uf(0),
      uAlpha: uf(1),
      uCharge: uf(0),
      uColDeep: uv3(COL.deep),
      uColMid: uv3(COL.mid),
      uColHot: uv3(COL.hot),
    },
    vertex: /* glsl */ `
      attribute vec2 aUV;
      uniform float uTime, uFront;
      varying vec2 vUV;
      void main() {
        vec3 p = position;
        p.y += sin(aUV.x * 19.0 - uTime * 13.0 + aUV.y * 3.0) * 0.045 * (1.0 - uFront) * (1.0 - abs(aUV.y) * 0.3);
        vUV = aUV;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragment: /* glsl */ `
      uniform float uTime, uFront, uAlpha;
      uniform vec3 uColDeep, uColMid, uColHot;
      varying vec2 vUV;
      ${GLSL_NOISE}${GLSL_FACET_NORMAL}
      void main() {
        float u = vUV.x;
        float v = vUV.y;
        float fu = abs(u - 0.5) * 2.0;                     // 0 at the centre of the arc, 1 at the tips
        float ice = 1.0 - smoothstep(uFront - 0.07, uFront + 0.01, fu);
        float across = 1.0 - abs(v);
        float tipFade = sin(3.14159 * clamp(u, 0.0, 1.0));
        float body = smoothstep(0.0, 0.5, across) * (0.3 + 0.7 * tipFade);
        // liquid: streaks streaming along the arc + a bright spine
        float flow = sin(u * 52.0 - uTime * 18.0 + sin(v * 2.6 + u * 7.0) * 2.2);
        float streak = pow(clamp(flow * 0.5 + 0.5, 0.0, 1.0), 4.0);
        vec3 liq = mix(uColDeep, uColMid * 1.2, 0.35 + across * 0.55);
        liq += uColHot * (streak * 0.5 + pow(across, 5.0) * 0.55);
        // ice: faceted cells
        vec2 cell = floor(vec2(u * 40.0, v * 2.5 + u * 17.0));
        float h = hash21(cell);
        vec3 iceC = mix(uColDeep, uColMid * 1.25, 0.25 + 0.75 * h);
        iceC += uColHot * step(0.86, h) * pow(across, 1.5) * 0.75;
        iceC += uColHot * pow(across, 3.0) * 0.6;
        iceC *= 0.8 + 0.4 * sin(u * 90.0 + h * 6.0);
        vec3 col = mix(liq * 1.05, iceC * 1.15, ice);
        // travelling crystallisation front
        col += vec3(0.95, 1.0, 1.08) * exp(-abs(fu - uFront) * 15.0) * 1.5 * step(uFront, 0.995);
        col += vec3(0.7, 0.95, 1.2) * ice * 0.12;
        gl_FragColor = vec4(col * body * uAlpha, 1.0);
      }
    `,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// GROUND FX — XZ quad shaders: shock/frost ring, and the "stillwater clock" domain.

function buildXZQuad(seg = 1): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  const n = seg + 1;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = (i / seg) * 2 - 1;
      const z = (j / seg) * 2 - 1;
      pos.push(x, 0, z);
    }
  }
  for (let j = 0; j < seg; j++) {
    for (let i = 0; i < seg; i++) {
      const a = j * n + i;
      idx.push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

function makeRingMaterial() {
  return mat({
    additive: true,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uCenter: { value: new THREE.Vector2() } as THREE.IUniform<THREE.Vector2>,
      uQuad: uf(4),
      uRadius: uf(1),
      uThick: uf(4),
      uAlpha: uf(1),
      uCracks: uf(0),
      uFrost: uf(0),
      uWave: uf(0),
      uTime: uf(0),
      uSeed: uf(0),
      uColA: uv3(COL.accent),
      uColB: uv3(COL.hot),
    },
    vertex: /* glsl */ `
      uniform vec2 uCenter;
      uniform float uQuad, uWave, uTime;
      varying vec3 vWorld;
      void main() {
        vec3 p = position;
        p.xz *= uQuad;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vec2 d = wp.xz - uCenter;
        float r = length(d);
        wp.y += 0.02 + uWave * sin(r * 5.0 - uTime * 10.0) * (1.0 - smoothstep(1.5, 6.5, r));
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragment: /* glsl */ `
      uniform vec2 uCenter;
      uniform float uQuad, uRadius, uThick, uAlpha, uCracks, uFrost, uTime, uSeed;
      uniform vec3 uColA, uColB;
      varying vec3 vWorld;
      ${GLSL_NOISE}${GLSL_FACET_NORMAL}
      void main() {
        vec2 d = vWorld.xz - uCenter;
        float r = length(d);
        float ang = atan(d.y, d.x);
        float front = max(uRadius, 0.001);
        float edgeMask = 1.0 - smoothstep(uQuad * 0.6, uQuad, r);
        float ring = exp(-abs(r - front) * uThick);
        float inside = 1.0 - smoothstep(front - 0.12, front + 0.02, r);
        float rip = pow(clamp(sin((r - front) * 8.5), 0.0, 1.0), 3.0) * inside * exp(-r * 0.28);
        float cr = smoothstep(0.6, 0.82, vnoise(vec3(ang * 2.6, r * 0.5, uSeed * 5.0)));
        cr *= smoothstep(0.15, 0.9, r) * inside;
        float sp = smoothstep(0.56, 0.78, vnoise(vec3(d * 6.0, uSeed * 3.0 + 4.0)));
        sp *= smoothstep(0.2, 1.2, r) * (1.0 - smoothstep(front * 0.5, front, r));
        vec3 col = uColB * ring * 1.3;
        col += uColA * (rip * 0.9 * (1.0 - uCracks * 0.5) + cr * uCracks * 1.7 + sp * uFrost * 0.42);
        col *= edgeMask * uAlpha;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function makeClockMaterial() {
  return mat({
    additive: true,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uCenter: { value: new THREE.Vector2() } as THREE.IUniform<THREE.Vector2>,
      uQuad: uf(8),
      uAlpha: uf(0),
      uSweep: uf(0),
      uTime: uf(0),
      uColA: uv3(COL.accent),
      uColB: uv3(COL.hot),
    },
    vertex: /* glsl */ `
      uniform vec2 uCenter;
      uniform float uQuad;
      varying vec3 vWorld;
      void main() {
        vec3 p = position;
        p.xz *= uQuad;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        wp.y += 0.025;
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragment: /* glsl */ `
      uniform vec2 uCenter;
      uniform float uQuad, uAlpha, uSweep, uTime;
      uniform vec3 uColA, uColB;
      varying vec3 vWorld;
      ${GLSL_NOISE}${GLSL_FACET_NORMAL}
      void main() {
        vec2 d = vWorld.xz - uCenter;
        float r = length(d);
        float ang = atan(d.y, d.x);
        float R = uQuad * 0.94;
        float edgeMask = 1.0 - smoothstep(R * 0.985, R * 1.02, r);
        float outer = exp(-abs(r - R) * 34.0);
        float inner = exp(-abs(r - R * 0.7) * 40.0);
        // 48 tick marks between r=0.82R and r=0.93R
        float tickA = abs(fract(ang / 6.2831853 * 48.0) - 0.5);
        float tick = (1.0 - smoothstep(0.06, 0.13, tickA)) * step(R * 0.8, r) * step(r, R * 0.92);
        // quadrant hands
        float quadA = abs(fract(ang / 6.2831853 * 4.0) - 0.5);
        float hand = (1.0 - smoothstep(0.008, 0.02, quadA)) * step(r, R * 0.8) * smoothstep(R * 0.18, R * 0.24, r);
        // sweep line + stillwater fill rings
        float sweep = exp(-abs(mod(ang - uSweep + 3.14159265, 6.2831853) - 3.14159265) * 26.0) * step(r, R * 0.8);
        float fill = pow(clamp(sin(r * 2.6 - uTime * 1.4), 0.0, 1.0), 5.0) * 0.35 * (1.0 - smoothstep(R * 0.4, R * 0.8, r));
        float dust = smoothstep(0.55, 0.9, vnoise(vec3(d * 1.4, uTime * 0.08))) * 0.25 * (1.0 - smoothstep(R * 0.5, R, r));
        vec3 col = uColB * (outer * 1.7 + tick * 1.1 + sweep * 1.3 + hand * 0.55) + uColA * (inner * 1.1 + fill + dust);
        gl_FragColor = vec4(col * uAlpha * edgeMask, 1.0);
      }
    `,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// ICE TENDRILS — crystal spires rising from the domain ring (merged geometry, growth in the vertex shader).

const TENDRIL_SIDES = 5;
const TENDRIL_SEGS = 12;

interface TendrilSpec {
  angle: number;
  radius: number;
  height: number;
  curl: number;
  twist: number;
  r0: number;
  seed: number;
}

function buildTendrilGeometry(specs: TendrilSpec[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const meta: number[] = []; // aT = (t, seed)
  const idx: number[] = [];
  const pT = new THREE.Vector3();
  const pN = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const ref = new THREE.Vector3();
  const bino = new THREE.Vector3();
  let base = 0;
  for (const s of specs) {
    const point = (t: number, out: THREE.Vector3) => {
      const a = s.angle + s.twist * t;
      const rr = s.radius + s.curl * Math.pow(t, 1.7);
      const y = s.height * Math.pow(t, 0.86);
      return out.set(
        Math.cos(a) * rr + Math.sin(t * 5.0 + s.seed * 9.0) * 0.22 * t,
        y,
        Math.sin(a) * rr + Math.cos(t * 4.0 + s.seed * 7.0) * 0.22 * t,
      );
    };
    for (let i = 0; i <= TENDRIL_SEGS; i++) {
      const t = i / TENDRIL_SEGS;
      point(t, pT);
      point(Math.min(t + 0.04, 1), pN);
      tan.copy(pN).sub(pT);
      if (tan.lengthSq() < 1e-6) tan.set(0, 1, 0);
      tan.normalize();
      ref.set(0, 1, 0).cross(tan);
      if (ref.lengthSq() < 1e-4) ref.set(1, 0, 0);
      ref.normalize();
      bino.copy(tan).cross(ref).normalize();
      const rad = s.r0 * Math.pow(1 - t, 0.72) * (0.72 + 0.28 * Math.sin(t * 2.2)) + 0.012;
      for (let k = 0; k < TENDRIL_SIDES; k++) {
        const a = (k / TENDRIL_SIDES) * TAU + t * 1.6;
        const cx = Math.cos(a) * rad;
        const cy = Math.sin(a) * rad;
        pos.push(pT.x + ref.x * cx + bino.x * cy, pT.y + ref.y * cx + bino.y * cy, pT.z + ref.z * cx + bino.z * cy);
        meta.push(t, s.seed);
      }
    }
    for (let i = 0; i < TENDRIL_SEGS; i++) {
      for (let k = 0; k < TENDRIL_SIDES; k++) {
        const k2 = (k + 1) % TENDRIL_SIDES;
        const a = base + i * TENDRIL_SIDES + k;
        const b = base + i * TENDRIL_SIDES + k2;
        const c = a + TENDRIL_SIDES;
        const d = b + TENDRIL_SIDES;
        idx.push(a, c, b, b, c, d);
      }
    }
    base += (TENDRIL_SEGS + 1) * TENDRIL_SIDES;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aT', new THREE.Float32BufferAttribute(meta, 2));
  g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.6, 0), 6.5);
  return g;
}

function makeTendrilMaterial() {
  return mat({
    side: THREE.DoubleSide,
    uniforms: {
      uGrow: uf(0),
      uTime: uf(0),
      uGlow: uf(0.2),
      uCrack: uf(0),
      uColDeep: uv3(COL.deep),
      uColMid: uv3(COL.mid),
      uColHot: uv3(COL.hot),
    },
    vertex: /* glsl */ `
      attribute vec2 aT; // (t along tendril, seed)
      uniform float uGrow, uTime;
      varying float vT;
      varying float vSeed;
      varying vec3 vWorld;
      varying float vFront;
      void main() {
        float seed = aT.y;
        float delay = seed * 0.30;
        float g = clamp((uGrow - delay) / 0.5, 0.0, 1.0);
        g = g * g * (3.0 - 2.0 * g);
        vec3 p = position * g;
        float wob = 1.0 - g;
        p.x += sin(position.y * 3.2 + uTime * 3.4 + seed * 20.0) * 0.2 * wob * smoothstep(0.0, 1.2, position.y);
        p.z += cos(position.y * 2.6 + uTime * 3.0 + seed * 13.0) * 0.2 * wob * smoothstep(0.0, 1.2, position.y);
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorld = wp.xyz;
        vT = aT.x;
        vSeed = seed;
        vFront = exp(-abs(aT.x - g) * 9.0) * step(0.02, g) * step(g, 0.999);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragment: /* glsl */ `
      uniform float uTime, uGlow, uCrack;
      uniform vec3 uColDeep, uColMid, uColHot;
      varying float vT;
      varying float vSeed;
      varying vec3 vWorld;
      varying float vFront;
      ${GLSL_NOISE}${GLSL_FACET_NORMAL}
      void main() {
        vec3 V;
        vec3 N = facetNormal(vWorld, V);
        float ndv = clamp(dot(N, V), 0.0, 1.0);
        float fres = pow(1.0 - ndv, 2.3);
        vec3 L = normalize(vec3(0.32, 0.86, 0.38));
        float diff = clamp(dot(N, L), 0.0, 1.0);
        float spec = pow(clamp(dot(N, normalize(L + V)), 0.0, 1.0), 38.0);
        vec3 base = mix(uColHot * 0.8, uColMid, smoothstep(0.0, 0.35, vT));
        base = mix(base, uColDeep, smoothstep(0.3, 1.0, vT));
        float vein = pow(abs(sin(vT * 26.0 + vSeed * 9.0)), 16.0);
        vec3 col = base * (0.2 + 0.5 * diff);
        col += uColHot * fres * 0.85;
        col += uColMid * vein * 0.3;
        col += uColHot * exp(-vT * 7.0) * (0.4 + uGlow * 0.7);
        col += vec3(0.7, 0.9, 1.05) * spec * 1.1 + vec3(0.8, 0.95, 1.08) * vFront * 1.3;
        float h = hash31(floor(vWorld * 24.0));
        col += vec3(0.85, 1.0, 1.15) * step(0.985, h) * (0.4 + 0.6 * sin(uTime * 20.0 + h * 70.0));
        col += vec3(0.3, 0.62, 0.95) * uCrack * (0.12 + pow(abs(sin(vT * 40.0 + vSeed * 20.0)), 24.0) * 1.3 + fres * 0.5);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// SHARDS — GPU-instanced crystal burst. Per-instance start, velocity, spin and timing; ballistic motion in the VS.

function buildShardGeometry(): THREE.BufferGeometry {
  const pos: number[] = [0, 1.0, 0, 0, -0.62, 0];
  const sides = 5;
  const radii = [0.34, 0.27, 0.36, 0.3, 0.32];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * TAU;
    pos.push(Math.cos(a) * radii[i], 0.04 + (i % 2) * 0.14, Math.sin(a) * radii[i]);
  }
  const idx: number[] = [];
  for (let i = 0; i < sides; i++) {
    const a = 2 + i;
    const b = 2 + ((i + 1) % sides);
    idx.push(0, a, b, 1, b, a);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

class ShardBurst {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  private geometry: THREE.InstancedBufferGeometry;
  private aStart: THREE.InstancedBufferAttribute;
  private aVel: THREE.InstancedBufferAttribute;
  private aSpin: THREE.InstancedBufferAttribute;
  private aMisc: THREE.InstancedBufferAttribute;
  private n = 0;
  private max: number;
  private tEnd = 0;
  private rng: () => number;

  constructor(baseGeo: THREE.BufferGeometry, count: number, seed: number) {
    this.max = count;
    this.rng = makeRng(seed);
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', baseGeo.getAttribute('position'));
    g.setIndex(baseGeo.getIndex());
    this.aStart = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
    this.aVel = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
    this.aSpin = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4);
    this.aMisc = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4);
    for (const a of [this.aStart, this.aVel, this.aSpin, this.aMisc]) a.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aStart', this.aStart);
    g.setAttribute('aVel', this.aVel);
    g.setAttribute('aSpin', this.aSpin);
    g.setAttribute('aMisc', this.aMisc);
    g.instanceCount = 0;
    this.geometry = g;
    this.material = mat({
      additive: true,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uT: uf(0),
        uGravity: uf(5.5),
        uDrag: uf(2.6),
        uAlpha: uf(1),
        uColDeep: uv3(COL.deep),
        uColMid: uv3(COL.mid),
        uColHot: uv3(COL.hot),
      },
      vertex: /* glsl */ `
        attribute vec3 aStart, aVel;
        attribute vec4 aSpin, aMisc; // aSpin: axis.xyz + speed ; aMisc: delay, life, size, seed
        uniform float uT, uGravity, uDrag;
        varying vec3 vWorld;
        varying float vAlive;
        varying float vSeed;
        void main() {
          float delay = aMisc.x, life = aMisc.y, size = aMisc.z, seed = aMisc.w;
          float t = uT - delay;
          float alive = step(0.0, t) * (1.0 - step(life, t));
          t = max(t, 0.0);
          float disp = (1.0 - exp(-t * uDrag)) / uDrag;
          vec3 p = aStart + aVel * disp;
          p.y -= 0.5 * uGravity * t * t * (1.0 - exp(-t * 1.6));
          vec3 axis = normalize(aSpin.xyz + vec3(1e-4));
          float ang = t * aSpin.w + seed * 6.2831;
          float c = cos(ang), s = sin(ang);
          vec3 v = position;
          vec3 r = v * c + cross(axis, v) * s + axis * dot(axis, v) * (1.0 - c);
          float fade = 1.0 - smoothstep(life * 0.55, life, t);
          float sc = size * alive * smoothstep(0.0, 0.05, t) * fade;
          vec3 wp = p + r * sc;
          vWorld = wp;
          vAlive = alive * fade;
          vSeed = seed;
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }
      `,
      fragment: /* glsl */ `
        uniform float uAlpha;
        uniform vec3 uColDeep, uColMid, uColHot;
        varying vec3 vWorld;
        varying float vAlive;
        varying float vSeed;
        ${GLSL_FACET_NORMAL}
        void main() {
          if (vAlive <= 0.001) discard;
          vec3 V;
          vec3 N = facetNormal(vWorld, V);
          float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 1.8);
          float spec = pow(clamp(dot(N, normalize(vec3(0.3, 0.9, 0.35) + V)), 0.0, 1.0), 26.0);
          vec3 col = mix(uColMid * 1.1, uColHot, fres * 0.6 + 0.15);
          col += vec3(1.0, 1.02, 1.05) * (spec * 1.4 + fres * 0.35);
          col *= vAlive * uAlpha;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.mesh = new THREE.Mesh(g, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 5;
  }

  begin(): void {
    this.n = 0;
    this.tEnd = 0;
  }

  /** Spawns one shard: origin, velocity (units/s), size, life (s), delay (s). */
  add(o: THREE.Vector3, vx: number, vy: number, vz: number, size: number, life: number, delay = 0): void {
    if (this.n >= this.max) return;
    const i = this.n++;
    this.aStart.array[i * 3] = o.x;
    this.aStart.array[i * 3 + 1] = o.y;
    this.aStart.array[i * 3 + 2] = o.z;
    this.aVel.array[i * 3] = vx;
    this.aVel.array[i * 3 + 1] = vy;
    this.aVel.array[i * 3 + 2] = vz;
    // random spin axis
    const ax = this.rng() * 2 - 1;
    const ay = this.rng() * 2 - 1;
    const az = this.rng() * 2 - 1;
    const al = Math.hypot(ax, ay, az) || 1;
    this.aSpin.array[i * 4] = ax / al;
    this.aSpin.array[i * 4 + 1] = ay / al;
    this.aSpin.array[i * 4 + 2] = az / al;
    this.aSpin.array[i * 4 + 3] = 2.5 + this.rng() * 9;
    this.aMisc.array[i * 4] = delay;
    this.aMisc.array[i * 4 + 1] = life;
    this.aMisc.array[i * 4 + 2] = size;
    this.aMisc.array[i * 4 + 3] = this.rng();
    if (delay + life > this.tEnd) this.tEnd = delay + life;
  }

  commit(): void {
    for (const a of [this.aStart, this.aVel, this.aSpin, this.aMisc]) a.needsUpdate = true;
    this.geometry.instanceCount = this.n;
    this.mesh.visible = this.n > 0;
  }

  update(t: number, alpha = 1): void {
    this.material.uniforms.uT.value = t;
    this.material.uniforms.uAlpha.value = alpha;
    if (t > this.tEnd) this.mesh.visible = false;
  }

  reset(): void {
    this.n = 0;
    this.geometry.instanceCount = 0;
    this.mesh.visible = false;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// DROPLETS — ambient suspended water beads; they hang frozen in air while time is stopped.

function makeDropletMaterial() {
  return mat({
    additive: true,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uDrift: uf(0),
      uTime: uf(0),
      uFrost: uf(0),
      uColMid: uv3(COL.mid),
      uColHot: uv3(COL.hot),
    },
    vertex: /* glsl */ `
      attribute vec3 aPos;
      attribute vec4 aMisc; // size, speed, phase, seed
      uniform float uDrift, uTime, uFrost;
      varying vec3 vWorld;
      varying float vSeed;
      varying float vFrost;
      void main() {
        float y = mod(aPos.y - uDrift * aMisc.y, 7.0);
        vec3 p = vec3(
          aPos.x + sin(uDrift * 0.5 * aMisc.y + aMisc.z * 6.28) * 0.3,
          0.2 + y,
          aPos.z + cos(uDrift * 0.42 * aMisc.y + aMisc.z * 4.0) * 0.3
        );
        float ang = uDrift * 0.7 + aMisc.w * 6.28;
        float c = cos(ang), s = sin(ang);
        vec3 l = position * aMisc.x * (1.0 + uFrost * 0.4);
        l.xz = vec2(l.x * c - l.z * s, l.x * s + l.z * c);
        vec3 wp = p + l;
        vWorld = wp;
        vSeed = aMisc.w;
        vFrost = uFrost;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragment: /* glsl */ `
      uniform float uTime, uFrost;
      uniform vec3 uColMid, uColHot;
      varying vec3 vWorld;
      varying float vSeed;
      varying float vFrost;
      ${GLSL_FACET_NORMAL}
      void main() {
        vec3 V;
        vec3 N = facetNormal(vWorld, V);
        float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 1.5);
        float glint = 0.5 + 0.5 * sin(uTime * 3.6 + vSeed * 70.0);
        vec3 col = mix(uColMid * 0.7, uColHot, fres * 0.8 + glint * 0.3 * vFrost);
        col *= 0.25 + vFrost * 1.0 + fres * 0.5;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// timeline constants (seconds, real time)

const DUR: Record<AttackId, number> = { light: 1.2, heavy: 2.9, signature: 3.7 };

const HEAVY = {
  flight: 0.28,
  bloomStart: 0.3,
  bloomEnd: 0.82,
  holdEnd: 1.06,
  shatter: 1.06,
  unfreeze: 1.42,
  end: 1.85,
};
const SIG = {
  riseStart: 0.1,
  riseEnd: 1.0,
  bloomHeavyStart: 0.3,
  bloomSideStart: 0.55,
  bloomEnd: 1.5,
  shatter: 1.95,
  unfreeze: 2.45,
  end: 3.7,
};
const LIGHT = {
  travel: 0.24,
  freeze: 0.2,
  shatter: 0.56,
  end: 1.2,
};

// ===============================================================================================================

export function createWaterV2(scene: THREE.Scene, opts: WaterLabOptions = {}): WaterV2 {
  const groundAt = opts.groundAt ?? (() => 0);
  const emitEvent = opts.onEvent ?? (() => undefined);

  const group = new THREE.Group();
  group.name = 'water-v2';
  scene.add(group);

  const q = Math.max(0.25, Math.min(1, opts.quality ?? 1));
  const whorls = q >= 0.85 ? WHORL_COUNTS : q >= 0.5 ? [2, 4, 6, 8, 10] : [1, 2, 3, 4, 5];
  const petalSeeds = makePetalSeeds(whorls, 11);
  const lotusGeo = buildLotusGeometry(petalSeeds);
  const shardGeo = buildShardGeometry();

  // ---- light ---------------------------------------------------------------------------------------------------
  const crescentMat = makeCrescentMaterial();
  const crescent = new THREE.Mesh(buildCrescentGeometry(), crescentMat);
  crescent.frustumCulled = false;
  crescent.visible = false;
  crescent.renderOrder = 4;
  group.add(crescent);

  const light = { active: false, t: 0, shatterT: -1, hitDone: false, from: new THREE.Vector3(), dir: new THREE.Vector3(0, 0, 1) };

  // ---- ground fx pool ------------------------------------------------------------------------------------------
  const ringGeo = buildXZQuad(1);
  interface RingSlot {
    mesh: THREE.Mesh;
    mat: THREE.ShaderMaterial;
    active: boolean;
    t: number;
    life: number;
    r0: number;
    r1: number;
    thick: number;
    alpha: number;
    cracks: number;
    frost: number;
    wave: number;
    fade: [number, number];
  }
  const rings: RingSlot[] = [];
  for (let i = 0; i < 6; i++) {
    const m = makeRingMaterial();
    const mesh = new THREE.Mesh(ringGeo, m);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = 2;
    group.add(mesh);
    rings.push({ mesh, mat: m, active: false, t: 0, life: 1, r0: 0, r1: 1, thick: 4, alpha: 1, cracks: 0, frost: 0, wave: 0, fade: [0.2, 1] });
  }
  let ringSeed = 1;
  function spawnRing(p: {
    x: number;
    z: number;
    quad: number;
    r0: number;
    r1: number;
    life: number;
    thick?: number;
    alpha?: number;
    cracks?: number;
    frost?: number;
    wave?: number;
    fade?: [number, number];
    colA?: number[];
    colB?: number[];
  }): RingSlot {
    let slot = rings.find((r) => !r.active);
    if (!slot) slot = rings.reduce((a, b) => (a.t / a.life > b.t / b.life ? a : b));
    slot.active = true;
    slot.t = 0;
    slot.life = p.life;
    slot.r0 = p.r0;
    slot.r1 = p.r1;
    slot.thick = p.thick ?? 4;
    slot.alpha = p.alpha ?? 1;
    slot.cracks = p.cracks ?? 0;
    slot.frost = p.frost ?? 0;
    slot.wave = p.wave ?? 0;
    slot.fade = p.fade ?? [0.12, 1];
    slot.mesh.visible = true;
    const u = slot.mat.uniforms;
    (u.uCenter.value as THREE.Vector2).set(p.x, p.z);
    u.uQuad.value = p.quad;
    u.uSeed.value = ringSeed++;
    u.uColA.value.copy(v3(p.colA ?? COL.mid));
    u.uColB.value.copy(v3(p.colB ?? COL.hot));
    return slot;
  }

  // ---- lotus pool (heavy: 1, signature: 4) ---------------------------------------------------------------------
  interface Lotus {
    mesh: THREE.Mesh;
    mat: THREE.ShaderMaterial;
    core: THREE.Mesh;
    coreMat: THREE.ShaderMaterial;
    open: number;
    visible: boolean;
  }
  const lotusGroup = new THREE.Group();
  group.add(lotusGroup);
  const lotuses: Lotus[] = [];
  for (let i = 0; i < 4; i++) {
    const m = makeLotusMaterial();
    const mesh = new THREE.Mesh(lotusGeo, m);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = 3;
    const cm = makeCoreMaterial();
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(1, 0), cm);
    core.scale.set(0.14, 0.3, 0.14);
    core.visible = false;
    core.renderOrder = 2;
    lotusGroup.add(mesh, core);
    lotuses.push({ mesh, mat: m, core, coreMat: cm, open: 0, visible: false });
  }

  // ---- tendril field -------------------------------------------------------------------------------------------
  const tendrilSpecs: TendrilSpec[] = [];
  {
    const rng = makeRng(31);
    const n = 7;
    for (let i = 0; i < n; i++) {
      const a = (-0.5 + i / (n - 1)) * Math.PI * 1.35 + Math.PI / 2; // around the caster, front-weighted (local -Z forward handled by group yaw)
      tendrilSpecs.push({
        angle: a,
        radius: 2.7 + rng() * 0.9,
        height: 2.2 + rng() * 1.5,
        curl: 0.5 + rng() * 0.7,
        twist: (rng() - 0.5) * 0.9,
        r0: 0.2 + rng() * 0.08,
        seed: rng(),
      });
    }
  }
  const tendrilGeo = buildTendrilGeometry(tendrilSpecs);
  const tendrilMat = makeTendrilMaterial();
  const tendrils = new THREE.Mesh(tendrilGeo, tendrilMat);
  tendrils.frustumCulled = false;
  tendrils.visible = false;
  group.add(tendrils);

  // ---- stillwater clock ----------------------------------------------------------------------------------------
  const clockMat = makeClockMaterial();
  const clock = new THREE.Mesh(ringGeo, clockMat);
  clock.frustumCulled = false;
  clock.visible = false;
  clock.renderOrder = 1;
  group.add(clock);

  // ---- orb -----------------------------------------------------------------------------------------------------
  const orbMat = makeOrbMaterial();
  const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(1, ORB_TRI_DETAIL), orbMat);
  orb.frustumCulled = false;
  orb.visible = false;
  orb.renderOrder = 3;
  group.add(orb);

  // ---- shards + droplets ---------------------------------------------------------------------------------------
  const lightShards = new ShardBurst(shardGeo, Math.max(40, Math.round(220 * q)), 101);
  const heavyShards = new ShardBurst(shardGeo, Math.max(80, Math.round(520 * q)), 202);
  const sigShards = new ShardBurst(shardGeo, Math.max(100, Math.round(760 * q)), 303);
  group.add(lightShards.mesh, heavyShards.mesh, sigShards.mesh);

  const DROPLET_COUNT = Math.max(0, Math.round(230 * (q >= 0.5 ? q : 0.25)));
  const dropletMat = makeDropletMaterial();
  const dropletGeo = new THREE.InstancedBufferGeometry();
  {
    const oct = new THREE.OctahedronGeometry(1, 0);
    dropletGeo.setAttribute('position', oct.getAttribute('position'));
    dropletGeo.setIndex(oct.getIndex());
    const rng = makeRng(77);
    const pos = new Float32Array(DROPLET_COUNT * 3);
    const misc = new Float32Array(DROPLET_COUNT * 4);
    for (let i = 0; i < DROPLET_COUNT; i++) {
      const a = rng() * TAU;
      const r = Math.sqrt(rng()) * 9.5;
      pos[i * 3] = Math.cos(a) * r;
      pos[i * 3 + 1] = rng() * 7;
      pos[i * 3 + 2] = -3.5 + Math.sin(a) * r;
      misc[i * 4] = 0.008 + rng() * 0.016;
      misc[i * 4 + 1] = 0.3 + rng() * 0.7;
      misc[i * 4 + 2] = rng();
      misc[i * 4 + 3] = rng();
    }
    dropletGeo.setAttribute('aPos', new THREE.InstancedBufferAttribute(pos, 3));
    dropletGeo.setAttribute('aMisc', new THREE.InstancedBufferAttribute(misc, 4));
    dropletGeo.instanceCount = DROPLET_COUNT;
  }
  const droplets = new THREE.Mesh(dropletGeo, dropletMat);
  droplets.frustumCulled = false;
  droplets.renderOrder = 1;
  group.add(droplets);

  // ---- heavy state ---------------------------------------------------------------------------------------------
  const heavy = {
    active: false,
    t: 0,
    charged: false,
    chargeAmt: 0,
    from: new THREE.Vector3(),
    dir: new THREE.Vector3(0, 0, 1),
    center: new THREE.Vector3(),
    size: 1,
    arrived: false,
    hitDone: false,
    shatterT: -1,
  };
  const chargeState = { on: false, amount: 0, pos: new THREE.Vector3(), dir: new THREE.Vector3(0, 0, 1) };

  // ---- signature state -----------------------------------------------------------------------------------------
  const sig = {
    active: false,
    t: 0,
    from: new THREE.Vector3(),
    dir: new THREE.Vector3(0, 0, 1),
    shatterT: -1,
    hitDone: false,
  };

  const post: WaterLabPost = {
    flash: 0,
    flashTint: new THREE.Color(1.4, 2.6, 3.6),
    zoomBlur: 0,
    chroma: 0,
    desat: 0,
    speedLines: 0,
    frost: 0,
    shake: 0,
    timeScale: 1,
    focus: new THREE.Vector3(0, 1.6, -5),
  };

  let wallTime = 0;
  let drift = 0;
  let frozen = false;
  const tmpA = new THREE.Vector3();
  const tmpB = new THREE.Vector3();
  const tmpC = new THREE.Vector3();

  // ---- emitters ------------------------------------------------------------------------------------------------
  function emitLotusShards(burst: ShardBurst, center: THREE.Vector3, size: number, count: number, power: number, bias: THREE.Vector3): void {
    const rng = makeRng(900 + Math.floor(center.x * 31 + center.z * 17 + wallTime * 1000) % 1000);
    const pt = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      const p = petalSeeds[Math.floor(rng() * petalSeeds.length)];
      const t = 0.18 + rng() * 0.82;
      const v = rng() * 2 - 1;
      petalPoint(center, size, p, t, v, pt);
      tmpA.copy(pt).sub(center);
      const d = Math.max(tmpA.length(), 0.0001);
      tmpA.multiplyScalar(1 / d);
      const sp = (2.2 + rng() * 4.2) * power * (0.6 + d * 0.35);
      burst.add(
        pt,
        tmpA.x * sp + bias.x + (rng() - 0.5) * 1.6,
        tmpA.y * sp * 0.85 + bias.y + 0.6 + rng() * 1.8,
        tmpA.z * sp + bias.z + (rng() - 0.5) * 1.6,
        (0.045 + rng() * 0.09) * size,
        0.85 + rng() * 0.9,
        rng() * 0.05,
      );
    }
  }

  function emitCrescentShards(burst: ShardBurst, mesh: THREE.Mesh, count: number, power: number): void {
    const rng = makeRng(4242);
    mesh.updateMatrixWorld(true);
    const pt = new THREE.Vector3();
    const center = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      const u = 0.04 + rng() * 0.92;
      const v = rng() * 2 - 1;
      crescentPoint(u, v, pt);
      center.copy(pt);
      pt.applyMatrix4(mesh.matrixWorld);
      const sp = (2.0 + rng() * 4.5) * power;
      // radial fan from the arc centre plus forward throw
      tmpA.copy(pt).sub(mesh.position).normalize();
      burst.add(
        pt,
        tmpA.x * sp + mesh.matrixWorld.elements[8] * (2.5 + rng() * 3.5) * power,
        tmpA.y * sp * 0.8 + 0.4 + rng() * 1.6,
        tmpA.z * sp + mesh.matrixWorld.elements[10] * (2.5 + rng() * 3.5) * power,
        0.045 + rng() * 0.085,
        0.7 + rng() * 0.8,
        rng() * 0.04,
      );
    }
  }

  function emitTendrilShards(burst: ShardBurst, origin: THREE.Vector3, yaw: number, count: number, power: number): void {
    const rng = makeRng(555);
    const pt = new THREE.Vector3();
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    for (let i = 0; i < count; i++) {
      const s = tendrilSpecs[Math.floor(rng() * tendrilSpecs.length)];
      const t = 0.15 + rng() * 0.85;
      const a = s.angle + s.twist * t;
      const rr = s.radius + s.curl * Math.pow(t, 1.7);
      const lx = Math.cos(a) * rr;
      const lz = Math.sin(a) * rr;
      const ly = s.height * Math.pow(t, 0.86);
      // local frame → world (yaw around Y at origin)
      pt.set(origin.x + lx * cosY + lz * sinY, origin.y + ly, origin.z - lx * sinY + lz * cosY);
      const outX = Math.cos(a) * cosY + Math.sin(a) * sinY;
      const outZ = -Math.cos(a) * sinY + Math.sin(a) * cosY;
      const sp = (2.2 + rng() * 4.0) * power;
      burst.add(
        pt,
        outX * sp + (rng() - 0.5) * 2.2,
        (0.4 + rng() * 1.4) * sp * 0.8 + 1.6,
        outZ * sp + (rng() - 0.5) * 2.2,
        0.045 + rng() * 0.09,
        0.9 + rng() * 0.9,
        rng() * 0.06,
      );
    }
  }

  // ---- public API ----------------------------------------------------------------------------------------------

  function fireLight(origin: THREE.Vector3, dir: THREE.Vector3): void {
    light.active = true;
    light.t = 0;
    light.shatterT = -1;
    light.hitDone = false;
    light.from.set(origin.x, groundAt(origin.x, origin.z) + 1.15, origin.z);
    light.dir.set(dir.x, 0, dir.z).normalize();
    crescent.visible = true;
    crescentMat.uniforms.uFront.value = 0;
    crescentMat.uniforms.uAlpha.value = 1;
    crescent.position.copy(light.from);
    crescent.rotation.set(0, Math.atan2(light.dir.x, light.dir.z), 0);
    crescent.scale.setScalar(1);
  }

  function fireHeavy(origin: THREE.Vector3, dir: THREE.Vector3, charge = 1): void {
    heavy.active = true;
    heavy.t = 0;
    heavy.charged = charge > 0.01;
    heavy.chargeAmt = clamp01(charge);
    heavy.from.set(origin.x + dir.x * 0.55, groundAt(origin.x, origin.z) + 1.35, origin.z + dir.z * 0.55);
    heavy.dir.set(dir.x, 0, dir.z).normalize();
    heavy.arrived = false;
    heavy.hitDone = false;
    heavy.shatterT = -1;
    heavy.size = lerp(1.3, 1.62, heavy.chargeAmt);
    chargeState.on = false;
    orb.visible = true;
    orbMat.uniforms.uFreeze.value = 0;
    orbMat.uniforms.uAlpha.value = 1;
    orbMat.uniforms.uWobble.value = 1;
  }

  function setCharge(origin: THREE.Vector3, dir: THREE.Vector3, amount: number): void {
    chargeState.on = true;
    chargeState.amount = clamp01(amount);
    chargeState.pos.set(origin.x + dir.x * 0.55, groundAt(origin.x, origin.z) + 1.35, origin.z + dir.z * 0.55);
    chargeState.dir.set(dir.x, 0, dir.z).normalize();
    orb.visible = true;
    orbMat.uniforms.uFreeze.value = 0;
    orbMat.uniforms.uWobble.value = 1;
    orbMat.uniforms.uAlpha.value = 1;
  }

  function cancelCharge(): void {
    chargeState.on = false;
    if (!heavy.active) orb.visible = false;
  }

  function fireSignature(origin: THREE.Vector3, dir: THREE.Vector3): void {
    sig.active = true;
    sig.t = 0;
    sig.shatterT = -1;
    sig.hitDone = false;
    sig.from.set(origin.x, groundAt(origin.x, origin.z), origin.z);
    sig.dir.set(dir.x, 0, dir.z).normalize();
    const yaw = Math.atan2(sig.dir.x, sig.dir.z);
    group.rotation.y = 0;
    tendrils.rotation.y = yaw;
    tendrils.position.set(sig.from.x, sig.from.y, sig.from.z);
    tendrils.visible = true;
    tendrilMat.uniforms.uGrow.value = 0;
    tendrilMat.uniforms.uCrack.value = 0;
    tendrilMat.uniforms.uGlow.value = 0.2;
    clock.visible = true;
    clockMat.uniforms.uAlpha.value = 0;
    clockMat.uniforms.uSweep.value = 0;
    (clockMat.uniforms.uCenter.value as THREE.Vector2).set(sig.from.x, sig.from.z);
    clockMat.uniforms.uQuad.value = 8.2;
    clock.rotation.y = 0;
    clock.position.set(sig.from.x, 0, sig.from.z);
  }

  function update(dt: number, _camera: THREE.Camera): WaterLabPost {
    wallTime += dt;
    post.flash = 0;
    post.zoomBlur = 0;
    post.chroma = 0;
    post.desat = 0;
    post.speedLines = 0;
    post.frost = 0;
    post.shake = 0;
    post.timeScale = 1;
    post.focus.set(0, 1.6, -5);

    let freezeNow = false;

    // ---------------- light -----------------------------------------------------------------------------------
    if (light.active) {
      light.t += dt;
      const t = light.t;
      const travel = easeOutQuint(ramp(t, 0, LIGHT.travel));
      const dist = 4.7 * travel;
      crescent.position.set(light.from.x + light.dir.x * dist, light.from.y + 0.35 * Math.sin(travel * Math.PI) * 0.5, light.from.z + light.dir.z * dist);
      crescent.rotation.set(0, Math.atan2(light.dir.x, light.dir.z), -0.42 + Math.sin(t * 3.0) * 0.02 * (1 - ramp(t, 0.2, 0.4)));
      crescent.scale.setScalar(lerp(0.7, 1.3, easeOut(ramp(t, 0, LIGHT.travel))) * (1 + 0.07 * smooth(LIGHT.shatter - 0.12, LIGHT.shatter, t)));
      crescentMat.uniforms.uTime.value = wallTime;
      const front = easeOut(ramp(t, 0.05, LIGHT.freeze));
      crescentMat.uniforms.uFront.value = front;

      // frozen moment: everything slows while the crescent hangs, then releases on shatter
      if (t > 0.18 && t < LIGHT.shatter) {
        post.timeScale = Math.min(post.timeScale, 0.12);
        post.desat = Math.max(post.desat, 0.22 * bell(t, 0.16, 0.3, LIGHT.shatter));
        post.frost = Math.max(post.frost, 0.35);
        freezeNow = true;
      }
      post.zoomBlur = Math.max(post.zoomBlur, 0.25 * bell(t, 0.18, 0.3, LIGHT.shatter));
      post.focus.set(crescent.position.x, crescent.position.y + 0.1, crescent.position.z);
      post.chroma = Math.max(post.chroma, 0.05 * ramp(t, 0, 0.2));

      if (!light.hitDone && t >= LIGHT.travel) {
        light.hitDone = true;
        emitEvent({ type: 'hit', attack: 'light', power: 0.55, at: crescent.position.clone() });
        spawnRing({
          x: light.from.x + light.dir.x * 4.7,
          z: light.from.z + light.dir.z * 4.7,
          quad: 4.2,
          r0: 0.6,
          r1: 3.0,
          life: 0.75,
          thick: 6,
          cracks: 0.9,
          frost: 1,
          alpha: 0.9,
        });
      }

      if (t >= LIGHT.shatter && light.shatterT < 0) {
        light.shatterT = 0;
        crescent.visible = false;
        lightShards.begin();
        emitCrescentShards(lightShards, crescent, 170, 0.95);
        lightShards.commit();
        post.flash = Math.max(post.flash, 0.5);
        post.zoomBlur = Math.max(post.zoomBlur, 0.55);
        post.chroma = Math.max(post.chroma, 0.6);
        post.shake = Math.max(post.shake, 0.55);
        post.speedLines = Math.max(post.speedLines, 0.5);
        emitEvent({ type: 'hit', attack: 'light', power: 0.85, at: crescent.position.clone() });
        spawnRing({ x: crescent.position.x, z: crescent.position.z, quad: 5.0, r0: 0.4, r1: 4.4, life: 0.5, thick: 4.5, cracks: 0.5, frost: 1, alpha: 1 });
        spawnRing({ x: crescent.position.x, z: crescent.position.z, quad: 5.5, r0: 0.2, r1: 2.6, life: 0.36, thick: 9, cracks: 0, frost: 0, alpha: 0.8 });
      }
      if (light.shatterT >= 0) {
        light.shatterT += dt;
        lightShards.update(light.shatterT);
        post.timeScale = Math.min(post.timeScale, lerp(0.3, 1, smooth(0.1, 0.5, light.shatterT)));
      }
      if (t > LIGHT.end) {
        light.active = false;
        lightShards.reset();
        crescent.visible = false;
        emitEvent({ type: 'done', attack: 'light' });
      }
    }

    // ---------------- heavy -----------------------------------------------------------------------------------
    if (heavy.active) {
      heavy.t += dt;
      const t = heavy.t;
      const yawQ = Math.atan2(heavy.dir.x, heavy.dir.z);
      const start = heavy.from;
      const flowerCenter = tmpB.set(heavy.from.x + heavy.dir.x * 4.6, 0, heavy.from.z + heavy.dir.z * 4.6);
      flowerCenter.y = groundAt(flowerCenter.x, flowerCenter.z) + 1.95;
      const flight = easeOutQuint(ramp(t, 0, HEAVY.flight));

      // orb: held → flight → merged into the bud
      if (t < HEAVY.flight + 0.05) {
        orb.visible = true;
        orb.position.lerpVectors(start, flowerCenter, flight);
        orb.position.y += Math.sin(flight * Math.PI) * 0.55;
        const s = lerp(lerp(0.22, 0.34, heavy.chargeAmt), 0.48 * heavy.size, easeOut(flight));
        orb.scale.setScalar(s * (1 + 0.08 * Math.sin(wallTime * 22) * (1 - flight)));
        orbMat.uniforms.uTime.value = wallTime;
        orbMat.uniforms.uFreeze.value = ramp(t, 0, HEAVY.flight) * 0.7;
        orbMat.uniforms.uWobble.value = 1;
        orbMat.uniforms.uAlpha.value = 1;
        post.focus.copy(orb.position);
      } else if (orb.visible) {
        orb.visible = false;
      }

      // arrival
      if (!heavy.arrived && t >= HEAVY.flight) {
        heavy.arrived = true;
        heavy.center.copy(flowerCenter);
        const lo = lotuses[0];
        lo.mesh.position.copy(heavy.center);
        lo.mesh.scale.setScalar(heavy.size);
        lo.core.position.copy(heavy.center);
        lo.core.position.y += 0.28 * heavy.size;
        lo.core.scale.set(0.14 * heavy.size, 0.3 * heavy.size, 0.14 * heavy.size);
        lo.mesh.visible = true;
        lo.core.visible = true;
        spawnRing({
          x: heavy.center.x,
          z: heavy.center.z,
          quad: 7,
          r0: 0.4,
          r1: 5.2,
          life: 1.5,
          thick: 5,
          cracks: 0.8,
          frost: 1,
          alpha: 0.62,
          fade: [0.5, 1],
        });
        spawnRing({ x: heavy.center.x, z: heavy.center.z, quad: 4, r0: 0.3, r1: 3.2, life: 0.5, thick: 8, alpha: 0.9 });
        emitEvent({ type: 'hit', attack: 'heavy', power: 0.35, at: heavy.center.clone() });
      }

      if (heavy.arrived && heavy.shatterT < 0) {
        const lo = lotuses[0];
        const open = easeOut(ramp(t, HEAVY.bloomStart, HEAVY.bloomEnd));
        lo.open = open;
        lo.mat.uniforms.uOpen.value = open;
        lo.mat.uniforms.uTime.value = wallTime;
        lo.mat.uniforms.uGlow.value = 0.25 + 0.9 * bell(t, HEAVY.bloomStart, HEAVY.bloomEnd, HEAVY.holdEnd + 0.15);
        const crack = smooth(HEAVY.holdEnd - 0.34, HEAVY.holdEnd, t);
        lo.mat.uniforms.uCrack.value = crack;
        lo.coreMat.uniforms.uTime.value = wallTime;
        lo.coreMat.uniforms.uGlow.value = 0.4 + 1.8 * open + crack * 2.5;
        lo.coreMat.uniforms.uVisible.value = 1;

        // bloom rush → hold → shatter
        const bloomT = bell(t, HEAVY.bloomStart - 0.05, HEAVY.bloomEnd - 0.3, HEAVY.holdEnd);
        post.zoomBlur = Math.max(post.zoomBlur, 0.3 * bloomT + 0.35 * crack);
        post.focus.copy(heavy.center);
        post.timeScale = Math.min(post.timeScale, 0.2);
        freezeNow = true;
        post.desat = Math.max(post.desat, 0.16);
        post.frost = Math.max(post.frost, 0.45);
        post.chroma = Math.max(post.chroma, 0.03 + 0.08 * crack);
        post.shake = Math.max(post.shake, 0.12 * crack + 0.1 * bloomT);

        if (t >= HEAVY.holdEnd) {
          heavy.shatterT = 0;
          lo.mesh.visible = false;
          lo.core.visible = false;
          heavyShards.begin();
          emitLotusShards(heavyShards, heavy.center, heavy.size, 460, 1.0, tmpC.set(heavy.dir.x, 0.2, heavy.dir.z));
          heavyShards.commit();
          post.flash = Math.max(post.flash, 1.05);
          post.zoomBlur = Math.max(post.zoomBlur, 0.95);
          post.chroma = Math.max(post.chroma, 1.0);
          post.speedLines = Math.max(post.speedLines, 0.85);
          post.shake = Math.max(post.shake, 0.9);
          post.focus.copy(heavy.center);
          emitEvent({ type: 'hit', attack: 'heavy', power: 1.0, at: heavy.center.clone() });
          spawnRing({ x: heavy.center.x, z: heavy.center.z, quad: 9, r0: 0.5, r1: 7.4, life: 0.85, thick: 4.0, cracks: 0.4, frost: 1, alpha: 1.2, wave: 0.25 });
          spawnRing({ x: heavy.center.x, z: heavy.center.z, quad: 6, r0: 0.4, r1: 4.2, life: 0.5, thick: 7.0, alpha: 1.0 });
          spawnRing({ x: heavy.center.x, z: heavy.center.z, quad: 5, r0: 0.2, r1: 2.4, life: 0.32, thick: 12, alpha: 0.7 });
        }
      }

      if (heavy.shatterT >= 0) {
        heavy.shatterT += dt;
        const st = heavy.shatterT;
        heavyShards.update(st);
        post.focus.copy(heavy.center);
        post.timeScale = Math.min(post.timeScale, lerp(0.25, 1, smooth(0.0, 0.35, st)));
        post.desat = Math.max(post.desat, 0.18 * (1 - smooth(0, 0.6, st)));
        post.frost = Math.max(post.frost, 0.4 * (1 - smooth(0.2, 1.2, st)));
        post.zoomBlur = Math.max(post.zoomBlur, 0.7 * (1 - smooth(0.0, 0.22, st)));
        post.chroma = Math.max(post.chroma, 0.9 * (1 - smooth(0.0, 0.3, st)));
        post.flash = Math.max(post.flash, 0.85 * (1 - smooth(0.0, 0.065, st)));
        if (st > 0.3) freezeNow = false;
      }

      if (t > HEAVY.end) {
        heavy.active = false;
        heavyShards.reset();
        orb.visible = false;
        for (const lo of lotuses) {
          lo.mesh.visible = false;
          lo.core.visible = false;
        }
        emitEvent({ type: 'done', attack: 'heavy' });
      }
    }

    // ---------------- signature -------------------------------------------------------------------------------
    if (sig.active) {
      sig.t += dt;
      const t = sig.t;
      const yaw = Math.atan2(sig.dir.x, sig.dir.z);
      const cx = sig.from.x;
      const cz = sig.from.z;

      // clock domain
      const fadeIn = smooth(0.0, 0.35, t);
      const fadeOut = 1 - smooth(SIG.shatter, SIG.shatter + 0.9, t);
      clockMat.uniforms.uAlpha.value = fadeIn * fadeOut * (0.85 + 0.35 * smooth(SIG.shatter - 0.4, SIG.shatter, t));
      clockMat.uniforms.uTime.value = wallTime;
      clockMat.uniforms.uSweep.value = smooth(0.0, 1.5, t) * 6.2831853 * 1.25;
      clockMat.uniforms.uQuad.value = 8.2 * lerp(0.4, 1.0, easeOut(ramp(t, 0, 0.45)));
      clock.rotation.y = 0;

      // tendrils
      tendrilMat.uniforms.uTime.value = wallTime;
      const grow = ramp(t, SIG.riseStart, SIG.riseEnd);
      tendrilMat.uniforms.uGrow.value = grow;
      tendrilMat.uniforms.uGlow.value = 0.2 + 0.6 * bell(t, SIG.riseStart, SIG.riseEnd - 0.3, SIG.shatter);
      const sigCrack = smooth(SIG.shatter - 0.42, SIG.shatter, t);
      tendrilMat.uniforms.uCrack.value = sigCrack;
      if (t > SIG.shatter) tendrils.visible = false;

      // lotuses: big one above the caster's front, three satellites
      const fl: Array<{ x: number; y: number; z: number; size: number; start: number; yaw: number }> = [
        { x: cx + sig.dir.x * 1.9, y: 2.95, z: cz + sig.dir.z * 1.9, size: 1.72, start: SIG.bloomHeavyStart, yaw },
        { x: cx - 3.3, y: 1.25, z: cz - 2.6, size: 0.95, start: SIG.bloomSideStart, yaw: yaw + 0.7 },
        { x: cx + 3.3, y: 1.25, z: cz - 2.6, size: 0.95, start: SIG.bloomSideStart + 0.08, yaw: yaw - 0.7 },
        { x: cx + sig.dir.x * 5.0, y: 1.2, z: cz + sig.dir.z * 5.0, size: 1.05, start: SIG.bloomSideStart + 0.16, yaw },
      ];
      for (let i = 0; i < 4; i++) {
        const lo = lotuses[i];
        const f = fl[i];
        if (t >= f.start - 0.05 && t < SIG.shatter) {
          lo.mesh.visible = true;
          lo.core.visible = true;
          lo.mesh.position.set(f.x, f.y, f.z);
          lo.mesh.rotation.y = f.yaw;
          lo.mesh.scale.setScalar(f.size);
          lo.core.position.set(f.x, f.y + 0.28 * f.size, f.z);
          lo.core.scale.set(0.14 * f.size, 0.3 * f.size, 0.14 * f.size);
          const open = easeOut(ramp(t, f.start, SIG.bloomEnd));
          lo.open = open;
          lo.mat.uniforms.uOpen.value = open;
          lo.mat.uniforms.uTime.value = wallTime;
          lo.mat.uniforms.uGlow.value = 0.3 + 1.0 * bell(t, f.start, SIG.bloomEnd - 0.2, SIG.shatter) + 0.8 * sigCrack;
          lo.mat.uniforms.uCrack.value = sigCrack;
          lo.coreMat.uniforms.uTime.value = wallTime;
          lo.coreMat.uniforms.uGlow.value = 0.4 + 2.0 * open + sigCrack * 2.5;
          lo.coreMat.uniforms.uVisible.value = 1;
        } else if (lo.mesh.visible && t >= SIG.shatter) {
          lo.mesh.visible = false;
          lo.core.visible = false;
        }
      }

      // time-stop feel
      if (t >= 0.05 && t < SIG.shatter) {
        post.timeScale = Math.min(post.timeScale, lerp(0.06, 0.22, smooth(0.1, 1.4, t)));
        freezeNow = true;
        post.desat = Math.max(post.desat, 0.26 * bell(t, 0.0, 0.5, SIG.unfreeze));
        post.frost = Math.max(post.frost, 0.6 * bell(t, 0.0, 0.6, SIG.unfreeze));
      }
      const hold = bell(t, SIG.bloomEnd - 0.4, SIG.shatter - 0.05, SIG.shatter + 0.2);
      post.zoomBlur = Math.max(post.zoomBlur, 0.22 * hold + 0.4 * sigCrack);
      post.chroma = Math.max(post.chroma, 0.12 + 0.35 * sigCrack);
      post.shake = Math.max(post.shake, 0.1 * hold + 0.2 * sigCrack);
      post.focus.set(cx + sig.dir.x * 1.9, 2.6, cz + sig.dir.z * 1.9);

      // rising ground rings while the tendrils grow
      if (t >= SIG.riseStart && t < SIG.riseStart + 0.02) {
        spawnRing({ x: cx, z: cz, quad: 9, r0: 0.6, r1: 6.2, life: 1.2, thick: 5, cracks: 0.8, frost: 1, alpha: 0.9, fade: [0.5, 1] });
      }

      if (sig.shatterT < 0 && t >= SIG.shatter) {
        sig.shatterT = 0;
        sigShards.begin();
        // petals of all four flowers
        emitLotusShards(sigShards, tmpB.set(fl[0].x, fl[0].y, fl[0].z), fl[0].size, 300, 1.1, tmpC.set(sig.dir.x, 0.25, sig.dir.z));
        // side flowers are rotated by their own yaw: sample with rotation applied
        for (let i = 1; i < 4; i++) {
          emitRotatedLotusShards(sigShards, fl[i].x, fl[i].y, fl[i].z, fl[i].size, fl[i].yaw, i === 1 ? 70 : i === 2 ? 70 : 60);
        }
        emitTendrilShards(sigShards, sig.from, yaw, 190, 1.0);
        sigShards.commit();
        post.flash = Math.max(post.flash, 1.25);
        post.zoomBlur = Math.max(post.zoomBlur, 1.0);
        post.chroma = Math.max(post.chroma, 1.0);
        post.speedLines = Math.max(post.speedLines, 1.0);
        post.shake = Math.max(post.shake, 1.0);
        post.focus.set(fl[0].x, fl[0].y, fl[0].z);
        emitEvent({ type: 'hit', attack: 'signature', power: 1.0, at: tmpB.set(cx + sig.dir.x * 1.9, 2.6, cz + sig.dir.z * 1.9).clone() });
        spawnRing({ x: cx, z: cz, quad: 14, r0: 0.6, r1: 10.5, life: 1.05, thick: 3.2, cracks: 0.5, frost: 1, alpha: 1.3, wave: 0.3 });
        spawnRing({ x: cx, z: cz, quad: 10, r0: 0.4, r1: 6.8, life: 0.7, thick: 5.0, cracks: 0.3, frost: 0.6, alpha: 1.0 });
        spawnRing({ x: cx, z: cz, quad: 7, r0: 0.2, r1: 3.6, life: 0.45, thick: 9.0, alpha: 0.85 });
        spawnRing({ x: fl[0].x, z: fl[0].z, quad: 6, r0: 0.2, r1: 4.2, life: 0.55, thick: 8.0, alpha: 1.0 });
      }
      if (sig.shatterT >= 0) {
        sig.shatterT += dt;
        const st = sig.shatterT;
        sigShards.update(st);
        post.timeScale = Math.min(post.timeScale, lerp(0.18, 1, smooth(0.0, 0.42, st)));
        post.desat = Math.max(post.desat, 0.22 * (1 - smooth(0, 0.7, st)));
        post.frost = Math.max(post.frost, 0.45 * (1 - smooth(0.3, 1.4, st)));
        post.zoomBlur = Math.max(post.zoomBlur, 0.85 * (1 - smooth(0.0, 0.26, st)));
        post.chroma = Math.max(post.chroma, 0.9 * (1 - smooth(0.0, 0.34, st)));
        post.flash = Math.max(post.flash, 0.95 * (1 - smooth(0.0, 0.07, st)));
        post.speedLines = Math.max(post.speedLines, 0.9 * (1 - smooth(0.0, 0.3, st)));
        if (st > 0.32) freezeNow = false;
      }

      if (t > SIG.end) {
        sig.active = false;
        sigShards.reset();
        tendrils.visible = false;
        clock.visible = false;
        for (const lo of lotuses) {
          lo.mesh.visible = false;
          lo.core.visible = false;
        }
        emitEvent({ type: 'done', attack: 'signature' });
      }
    }

    // ---------------- charge preview --------------------------------------------------------------------------
    if (chargeState.on && !heavy.active) {
      orb.visible = true;
      orbMat.uniforms.uTime.value = wallTime;
      orbitCharge(dt);
    }

    // ---------------- ambient droplets + rings ------------------------------------------------------------------
    drift += dt * post.timeScale;
    dropletMat.uniforms.uDrift.value = drift;
    dropletMat.uniforms.uTime.value = wallTime;
    const frostTarget = freezeNow ? 1 : 0;
    dropletMat.uniforms.uFrost.value += (frostTarget - dropletMat.uniforms.uFrost.value) * Math.min(1, dt * (freezeNow ? 14 : 3));
    if (freezeNow !== frozen) {
      frozen = freezeNow;
      emitEvent({ type: 'freeze', on: freezeNow });
    }

    for (const r of rings) {
      if (!r.active) continue;
      r.t += dt;
      const k = ramp(r.t, 0, r.life);
      const e = easeOut(k);
      const u = r.mat.uniforms;
      u.uRadius.value = lerp(r.r0, r.r1, e);
      u.uThick.value = r.thick;
      u.uCracks.value = r.cracks;
      u.uFrost.value = r.frost;
      u.uWave.value = r.wave * (1 - e);
      u.uTime.value = wallTime;
      const fi = smooth(0, r.fade[0] * r.life, r.t);
      const fo = 1 - smooth(r.fade[1] * r.life * 0.7, r.life, r.t);
      u.uAlpha.value = r.alpha * fi * fo;
      if (r.t >= r.life) {
        r.active = false;
        r.mesh.visible = false;
      }
    }

    return post;
  }

  function emitRotatedLotusShards(burst: ShardBurst, x: number, y: number, z: number, size: number, yaw: number, count: number): void {
    const rng = makeRng(1300 + count + Math.floor(x * 13 + z * 7));
    const pt = new THREE.Vector3();
    const c = new THREE.Vector3(x, y, z);
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    for (let i = 0; i < count; i++) {
      const p = petalSeeds[Math.floor(rng() * petalSeeds.length)];
      const t = 0.18 + rng() * 0.82;
      const v = rng() * 2 - 1;
      petalPoint(c, size, p, t, v, pt);
      const dx = pt.x - c.x;
      const dz = pt.z - c.z;
      pt.x = c.x + dx * cy + dz * sy;
      pt.z = c.z - dx * sy + dz * cy;
      const sp = 2.4 + rng() * 4.4;
      tmpA.set(pt.x - c.x, (pt.y - c.y) * 0.9, pt.z - c.z).normalize();
      burst.add(
        pt,
        tmpA.x * sp + (rng() - 0.5) * 1.8,
        tmpA.y * sp + 1.0 + rng() * 1.8,
        tmpA.z * sp + (rng() - 0.5) * 1.8,
        0.04 + rng() * 0.08,
        0.9 + rng() * 0.95,
        rng() * 0.05,
      );
    }
  }

  let chargeOrbit = 0;
  function orbitCharge(dt: number): void {
    chargeOrbit += dt;
    const c = chargeState.pos;
    const s = lerp(0.08, 0.34, easeOut(chargeState.amount));
    orb.position.set(c.x, c.y + 0.04 * Math.sin(chargeOrbit * 6) * chargeState.amount, c.z);
    orb.scale.setScalar(s * (1 + 0.1 * Math.sin(chargeOrbit * 15)));
    orbMat.uniforms.uFreeze.value = 0;
    orbMat.uniforms.uWobble.value = 1 + chargeState.amount * 0.8;
    orbMat.uniforms.uAlpha.value = 0.35 + 0.65 * chargeState.amount;
  }

  function stats(): { drawCalls: number; tris: number } {
    let drawCalls = 0;
    let tris = 0;
    group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.visible) return;
      drawCalls++;
      const g = m.geometry as THREE.BufferGeometry;
      const idx = g.getIndex();
      const verts = g.getAttribute('position')?.count ?? 0;
      let t = idx ? idx.count / 3 : verts / 3;
      const inst = (g as THREE.InstancedBufferGeometry).instanceCount;
      if (inst !== undefined && inst !== Infinity) t *= inst;
      tris += t;
    });
    return { drawCalls, tris };
  }

  function dispose(): void {
    group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.geometry.dispose();
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mm of mats) mm.dispose();
    });
    scene.remove(group);
  }

  return {
    group,
    light: fireLight,
    heavy: fireHeavy,
    charge: setCharge,
    cancelCharge,
    signature: fireSignature,
    update,
    dur: DUR,
    stats,
    dispose,
  };
}
