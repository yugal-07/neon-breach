import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ELEMENTS, type ElementId, type QualitySettings, type WeaponId } from '../../constants';
import { clamp, damp, lerp } from '../../utils';
import { breathe, castArmPose, walkCycle, weaponArmPose, type BreathPose, type WalkPose } from '../../thirdperson';
import type { AvatarUpdate } from '../../avatar';

export type { AvatarUpdate };

/**
 * LOOK lab v1 — "BOLD INK HERO".
 *
 * A from-scratch restyle of the third-person avatar with the same public contract as
 * `Avatar` (constructor, root, update, kick, cast, setWeapon, setElement, setQuality,
 * leftHandWorld, muzzleWorld, castOrigin, setVisible, visible).
 *
 * What is new compared with the stock brawler:
 *  - One custom cel-batch shader: hard two-tone fill with a second deep-shadow step,
 *    screen-space manga halftone dots inside the shadow tone, and a crisp TWO-SIDED rim
 *    light (warm gold key-side edge + cold cyan counter edge) with hard thresholds.
 *  - A custom variable-weight inverted-hull ink outline: smooth averaged normals (no
 *    cracks at hard edges), weight baked per part (heavier on the shadow side and on
 *    major masses, lighter on fingers/ribbons), plus an 8 fps "line boil" so the ink
 *    reads as hand-drawn frame-by-frame animation.
 *  - Vertex-shader cloth & hair flow: every ribbon, coattail, headband tail, sash and
 *    the long calligraphic mane carries an `aFlow` attribute and bends smoothly in the
 *    vertex shader (drag, lift and flutter driven by speed, sprint, air and recoil), so
 *    flowing cloth costs zero extra meshes/draw calls and never snaps at joints.
 *  - A completely re-sculpted, re-proportioned hero: lathe/sweep/prism geometry instead
 *    of boxes — heroic proportions, big swept-back flame hair + indigo sheen locks, a
 *    crimson hachimaki with streaming tails, split crimson dip-dye coattails, a gold
 *    enso-lightning back crest, a gold coiling dragon on the chest, a layered lacquer
 *    pauldron with a crest fin, a storm-lit left arm with emissive lightning inlays and
 *    prayer beads, gold-capped boots, and a crimson obi with a gem buckle.
 */

// ------------------------------------------------------------------ palette

interface Paint {
  color: number;
  shadowMix?: number;
  shadowDarken?: number;
  rim?: number;
  hatch?: number;
  emissive?: readonly [number, number, number];
}

const P = {
  skin: { color: 0xe4a878, shadowMix: 0.48, shadowDarken: 0.72, rim: 0.30, hatch: 0.12 },
  skinShade: { color: 0xbd7d58, shadowMix: 0.48, shadowDarken: 0.70, rim: 0.20, hatch: 0.10 },
  skinDeep: { color: 0x94583f, shadowMix: 0.46, shadowDarken: 0.72, rim: 0.12, hatch: 0.08 },
  hair: { color: 0x161722, shadowMix: 0.34, shadowDarken: 0.74, rim: 0.62, hatch: 0.16 },
  hairSheen: { color: 0x2f3f6e, shadowMix: 0.34, shadowDarken: 0.78, rim: 0.95, hatch: 0.0 },
  gi: { color: 0x1c1f2d, shadowMix: 0.46, shadowDarken: 0.56, rim: 0.52, hatch: 0.62 },
  giDark: { color: 0x111320, shadowMix: 0.42, shadowDarken: 0.66, rim: 0.38, hatch: 0.52 },
  giLit: { color: 0x2b3149, shadowMix: 0.44, shadowDarken: 0.62, rim: 0.62, hatch: 0.5 },
  gold: { color: 0xeba83a, shadowMix: 0.46, shadowDarken: 0.58, rim: 0.80, hatch: 0.10, emissive: [0.11, 0.06, 0.012] },
  goldBright: { color: 0xffd166, shadowMix: 0.42, shadowDarken: 0.62, rim: 0.95, hatch: 0.0, emissive: [0.22, 0.13, 0.03] },
  crimson: { color: 0xd0312a, shadowMix: 0.50, shadowDarken: 0.54, rim: 0.56, hatch: 0.55 },
  crimsonDk: { color: 0x8b1c24, shadowMix: 0.50, shadowDarken: 0.56, rim: 0.40, hatch: 0.55 },
  crimsonHi: { color: 0xf4553a, shadowMix: 0.46, shadowDarken: 0.58, rim: 0.72, hatch: 0.40 },
  cream: { color: 0xf3e7ca, shadowMix: 0.48, shadowDarken: 0.64, rim: 0.40, hatch: 0.42 },
  creamShade: { color: 0xcfbb92, shadowMix: 0.48, shadowDarken: 0.64, rim: 0.30, hatch: 0.42 },
  shirt: { color: 0xf8f4e8, shadowMix: 0.46, shadowDarken: 0.70, rim: 0.30, hatch: 0.30 },
  wrap: { color: 0xf0e8d6, shadowMix: 0.48, shadowDarken: 0.64, rim: 0.38, hatch: 0.44 },
  wrapShade: { color: 0xd0c5a9, shadowMix: 0.48, shadowDarken: 0.64, rim: 0.28, hatch: 0.44 },
  trouser: { color: 0x181a26, shadowMix: 0.44, shadowDarken: 0.58, rim: 0.46, hatch: 0.62 },
  trouserLit: { color: 0x262c42, shadowMix: 0.44, shadowDarken: 0.60, rim: 0.58, hatch: 0.56 },
  boot: { color: 0x6e4327, shadowMix: 0.50, shadowDarken: 0.58, rim: 0.48, hatch: 0.45 },
  bootDark: { color: 0x3f2617, shadowMix: 0.50, shadowDarken: 0.62, rim: 0.36, hatch: 0.45 },
  sole: { color: 0x221913, shadowMix: 0.46, shadowDarken: 0.70, rim: 0.24, hatch: 0.30 },
  lace: { color: 0xdcbd82, shadowMix: 0.46, shadowDarken: 0.66, rim: 0.36, hatch: 0.2 },
  glove: { color: 0x1a1c26, shadowMix: 0.38, shadowDarken: 0.68, rim: 0.40, hatch: 0.40 },
  glovePlate: { color: 0x3b4358, shadowMix: 0.36, shadowDarken: 0.64, rim: 0.80, hatch: 0.18 },
  pauldron: { color: 0x242a3d, shadowMix: 0.42, shadowDarken: 0.56, rim: 0.72, hatch: 0.34 },
  pauldronLit: { color: 0x3e4a6a, shadowMix: 0.40, shadowDarken: 0.60, rim: 0.95, hatch: 0.28 },
  gem: { color: 0x6fd8ff, shadowMix: 0.14, shadowDarken: 0.86, rim: 0.5, hatch: 0.0, emissive: [0.32, 1.15, 2.05] },
  bolt: { color: 0x76dcff, shadowMix: 0.12, shadowDarken: 0.88, rim: 0.4, hatch: 0.0, emissive: [0.28, 1.05, 2.15] },
  boltDeep: { color: 0x2c88dc, shadowMix: 0.16, shadowDarken: 0.86, rim: 0.3, hatch: 0.0, emissive: [0.08, 0.42, 1.05] },
  bead: { color: 0x5e381a, shadowMix: 0.48, shadowDarken: 0.62, rim: 0.62, hatch: 0.0 },
  beadGold: { color: 0xeba83a, shadowMix: 0.46, shadowDarken: 0.58, rim: 0.85, hatch: 0.0, emissive: [0.10, 0.055, 0.012] },
  iris: { color: 0xffb23c, shadowMix: 0.30, shadowDarken: 0.72, rim: 0.3, hatch: 0.0, emissive: [0.42, 0.20, 0.03] },
  eyeWhite: { color: 0xfcf7ec, shadowMix: 0.28, shadowDarken: 0.82, rim: 0.1, hatch: 0.0, emissive: [0.07, 0.07, 0.07] },
  ink: { color: 0x16131d, shadowMix: 0.24, shadowDarken: 0.84, rim: 0.10, hatch: 0.0 },
  steel: { color: 0xdde6ee, shadowMix: 0.36, shadowDarken: 0.62, rim: 1.0, hatch: 0.0 },
  iron: { color: 0x3c4456, shadowMix: 0.38, shadowDarken: 0.64, rim: 0.72, hatch: 0.2 },
  ironDark: { color: 0x1d212d, shadowMix: 0.36, shadowDarken: 0.70, rim: 0.5, hatch: 0.25 },
  brass: { color: 0xd59c3e, shadowMix: 0.46, shadowDarken: 0.58, rim: 0.85, hatch: 0.1, emissive: [0.1, 0.055, 0.012] },
  wood: { color: 0x844f2c, shadowMix: 0.50, shadowDarken: 0.60, rim: 0.42, hatch: 0.45 },
  woodDark: { color: 0x52301c, shadowMix: 0.50, shadowDarken: 0.62, rim: 0.32, hatch: 0.45 },
  tealGlow: { color: 0x63d6ff, shadowMix: 0.12, shadowDarken: 0.88, rim: 0.3, hatch: 0.0, emissive: [0.24, 1.0, 2.1] },
  ember: { color: 0xff7a3a, shadowMix: 0.16, shadowDarken: 0.88, rim: 0.3, hatch: 0.0, emissive: [2.0, 0.62, 0.14] },
} as const satisfies Record<string, Paint>;

type PK = keyof typeof P;
type PaintSpec = PK | Paint | ((x: number, y: number, z: number) => Paint);

// ------------------------------------------------------------------ shaders

const SHADOW_INDIGO = new THREE.Color(0x2a3f6e);
const LIGHT_DIR = new THREE.Vector3(-18, 30, -26).normalize();
const RIM_DIR_A = new THREE.Vector3(0.62, 0.34, 0.52).normalize();
const RIM_DIR_B = new THREE.Vector3(-0.66, 0.22, 0.42).normalize();

const CLOTH_GLSL = /* glsl */ `
  uniform float uTime;
  uniform vec3 uWind;
  vec3 clothBend(vec3 p, vec4 f) {
    float w = f.x;
    if (w <= 0.0) return p;
    float w2 = w * w;
    float wave = sin(uTime * 5.4 + f.y + w * 3.1) * 0.62 + sin(uTime * 8.9 + f.y * 1.7 + w * 5.3) * 0.38;
    float k = w2 * f.z;
    p.z += (uWind.y + wave * uWind.x * 0.55) * k;
    p.x += (wave * uWind.x * 0.8 + f.w * uWind.y * 0.45) * k;
    p.y += (uWind.z + wave * uWind.x * 0.22) * k;
    return p;
  }
`;

const BATCH_VERT = /* glsl */ `
  attribute vec3 aColor;
  attribute vec3 aEmissive;
  attribute vec4 aCel;
  attribute vec4 aFlow;
  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying vec3 vColor;
  varying vec3 vEmissive;
  varying vec4 vCel;
  #include <fog_pars_vertex>
  ${CLOTH_GLSL}
  void main() {
    vColor = aColor;
    vEmissive = aEmissive;
    vCel = aCel;
    vec3 p = clothBend(position, aFlow);
    vec4 wp = modelMatrix * vec4(p, 1.0);
    vWorldPos = wp.xyz;
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vec4 mvPosition = viewMatrix * wp;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const BATCH_FRAG = /* glsl */ `
  uniform vec3 uShadowColor;
  uniform vec3 uLightDir;
  uniform float uShadowThreshold;
  uniform float uShadowSoftness;
  uniform vec3 uRimColor;
  uniform vec3 uRimColor2;
  uniform vec3 uRimDir;
  uniform vec3 uRimDir2;
  uniform float uDotSize;
  uniform float uDetail;
  uniform float uImpact;
  uniform vec3 uImpactColor;
  uniform float uImpactRim;
  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying vec3 vColor;
  varying vec3 vEmissive;
  varying vec4 vCel;
  #include <fog_pars_fragment>
  void main() {
    vec3 N = normalize(vNormalW);
    vec3 L = normalize(uLightDir);
    vec3 V = normalize(cameraPosition - vWorldPos);
    float ndl = dot(N, L);
    // Hard two-tone cel step.
    float lit = smoothstep(uShadowThreshold - uShadowSoftness, uShadowThreshold + uShadowSoftness, ndl);
    vec3 base = vColor;
    vec3 shadowCol = mix(base, uShadowColor, vCel.x) * vCel.y;
    vec3 col = mix(shadowCol, base, lit);
    // Second hard step: core shadow crush.
    float deep = 1.0 - smoothstep(-0.46, -0.38, ndl);
    col = mix(col, shadowCol * 0.70, deep * (1.0 - lit));
    // Manga halftone dots inside the shadow tone (crisp, screen-space, stable).
    vec2 dc = gl_FragCoord.xy / uDotSize;
    float dotM = 1.0 - smoothstep(0.30, 0.40, length(fract(dc) - 0.5));
    col *= 1.0 - dotM * vCel.w * (1.0 - lit) * 0.40 * uDetail;
    // Two-sided hard rim light: warm gold key-side edge + cold cyan counter edge.
    float fres = 1.0 - clamp(dot(N, V), 0.0, 1.0);
    float rimA = smoothstep(0.60, 0.67, fres) * smoothstep(-0.05, 0.30, dot(N, normalize(uRimDir)));
    float rimB = smoothstep(0.66, 0.73, fres) * smoothstep(0.05, 0.38, dot(N, normalize(uRimDir2)));
    col += uRimColor * rimA * vCel.z;
    col += uRimColor2 * rimB * vCel.z * 0.9;
    col = mix(col, uImpactColor + (uRimColor * rimA + uRimColor2 * rimB) * uImpactRim, uImpact);
    col += vEmissive * (1.0 - uImpact);
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

const OUTLINE_VERT = /* glsl */ `
  attribute float aInk;
  attribute vec3 aInkNormal;
  attribute vec4 aFlow;
  uniform float uThickness;
  uniform vec3 uLightDir;
  #include <fog_pars_vertex>
  ${CLOTH_GLSL}
  void main() {
    vec3 p = clothBend(position, aFlow);
    vec4 wp = modelMatrix * vec4(p, 1.0);
    vec3 nW = normalize(mat3(modelMatrix) * aInkNormal);
    vec4 mvPosition = viewMatrix * wp;
    vec3 mvN = normalize(mat3(viewMatrix) * nW);
    vec2 dir = mvN.xy;
    float len = length(dir);
    dir = len > 1e-4 ? dir / len : vec2(0.0, 1.0);
    // Variable line weight: heavier on the shadow side, plus an 8 fps hand-drawn boil.
    float lit = smoothstep(-0.12, 0.12, dot(nW, normalize(uLightDir)));
    float bt = floor(uTime * 8.0);
    float boil = sin(wp.x * 31.0 + wp.y * 23.0 + bt * 2.3) * 0.6 + sin(wp.z * 27.0 - bt * 1.9 + wp.y * 11.0) * 0.4;
    float w = uThickness * aInk * mix(1.22, 0.80, lit) * (1.0 + boil * 0.16);
    mvPosition.xy += dir * w * max(0.001, -mvPosition.z);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const OUTLINE_FRAG = /* glsl */ `
  #include <fog_pars_fragment>
  void main() {
    // Deep violet-black sumi ink.
    gl_FragColor = vec4(0.010, 0.0075, 0.014, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

const OUTLINE_THICKNESS = 0.0092;

// ------------------------------------------------------------------ geometry helpers

type V3 = readonly [number, number, number];
type V2 = readonly [number, number];

function matrix(
  x = 0, y = 0, z = 0,
  rx = 0, ry = 0, rz = 0,
  sx = 1, sy = 1, sz = 1,
): THREE.Matrix4 {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(sx, sy, sz),
  );
}

interface RevolveOpts {
  segs?: number;
  sx?: number;
  sz?: number;
  deform?: (x: number, y: number, z: number, ang: number, t: number) => [number, number, number];
  capBottom?: boolean;
  capTop?: boolean;
}

/** Smooth surface of revolution around Y from a [radius, y] profile (either order). */
function revolve(profile: readonly V2[], opts: RevolveOpts = {}): THREE.BufferGeometry {
  const prof = profile[0]![1] > profile[profile.length - 1]![1] ? [...profile].reverse() : profile;
  const segs = opts.segs ?? 16;
  const sx = opts.sx ?? 1;
  const sz = opts.sz ?? 1;
  const rings = prof.length;
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i < rings; i++) {
    const r = Math.max(0.0006, prof[i]![0]);
    const y = prof[i]![1];
    const t = rings > 1 ? i / (rings - 1) : 0;
    for (let j = 0; j < segs; j++) {
      const ang = (j / segs) * Math.PI * 2;
      let x = Math.cos(ang) * r * sx;
      let z = Math.sin(ang) * r * sz;
      let yy = y;
      if (opts.deform) [x, yy, z] = opts.deform(x, y, z, ang, t);
      pos.push(x, yy, z);
    }
  }
  for (let i = 0; i < rings - 1; i++) {
    for (let j = 0; j < segs; j++) {
      const j2 = (j + 1) % segs;
      const a = i * segs + j;
      const b = i * segs + j2;
      const c = (i + 1) * segs + j;
      const d = (i + 1) * segs + j2;
      idx.push(a, c, b, b, c, d);
    }
  }
  if (opts.capBottom) {
    const ci = pos.length / 3;
    pos.push(0, prof[0]![1], 0);
    for (let j = 0; j < segs; j++) idx.push(ci, j, (j + 1) % segs);
  }
  if (opts.capTop) {
    const ci = pos.length / 3;
    pos.push(0, prof[rings - 1]![1], 0);
    const base = (rings - 1) * segs;
    for (let j = 0; j < segs; j++) idx.push(ci, base + ((j + 1) % segs), base + j);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

interface SweepOpts {
  steps?: number;
  segs?: number;
  rx: number | ((t: number) => number);
  ry?: number | ((t: number) => number);
  face?: V3;
  twist?: (t: number) => number;
  smooth?: boolean;
}

/** Variable-radius tube / ribbon swept along a curve. */
function sweep(ctrl: readonly V3[], o: SweepOpts): THREE.BufferGeometry {
  const steps = o.steps ?? 12;
  const segs = o.segs ?? 6;
  const pts: THREE.Vector3[] = [];
  const tans: THREE.Vector3[] = [];
  if (o.smooth === false) {
    const segCount = ctrl.length - 1;
    const vs = ctrl.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
    for (let i = 0; i <= steps; i++) {
      const u = (i / steps) * segCount;
      const k = Math.min(segCount - 1, Math.floor(u));
      const f = u - k;
      const p0 = vs[k]!;
      const p1 = vs[k + 1]!;
      pts.push(p0.clone().lerp(p1, f));
      tans.push(p1.clone().sub(p0).normalize());
    }
  } else {
    const curve = new THREE.CatmullRomCurve3(
      ctrl.map((p) => new THREE.Vector3(p[0], p[1], p[2])),
      false,
      'centripetal',
    );
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      pts.push(curve.getPoint(t));
      tans.push(curve.getTangent(t).normalize());
    }
  }
  const rxf = typeof o.rx === 'function' ? o.rx : () => o.rx as number;
  const ryf = o.ry === undefined ? rxf : typeof o.ry === 'function' ? o.ry : () => o.ry as number;
  const face = new THREE.Vector3(...(o.face ?? [0, 0, 1]));
  const pos: number[] = [];
  const idx: number[] = [];
  const side = new THREE.Vector3();
  const nrm = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const T = tans[i]!;
    tmp.copy(face);
    if (Math.abs(tmp.dot(T)) > 0.96) tmp.set(1, 0, 0);
    side.crossVectors(tmp, T).normalize();
    nrm.crossVectors(T, side).normalize();
    if (o.twist) {
      const a = o.twist(t);
      const c = Math.cos(a);
      const s = Math.sin(a);
      const sx = side.x * c + nrm.x * s;
      const sy = side.y * c + nrm.y * s;
      const sz = side.z * c + nrm.z * s;
      const nx = nrm.x * c - side.x * s;
      const ny = nrm.y * c - side.y * s;
      const nz = nrm.z * c - side.z * s;
      side.set(sx, sy, sz);
      nrm.set(nx, ny, nz);
    }
    const a = rxf(t);
    const b = ryf(t);
    const P = pts[i]!;
    for (let j = 0; j < segs; j++) {
      const ang = (j / segs) * Math.PI * 2;
      const ca = Math.cos(ang) * a;
      const sa = Math.sin(ang) * b;
      pos.push(P.x + side.x * ca + nrm.x * sa, P.y + side.y * ca + nrm.y * sa, P.z + side.z * ca + nrm.z * sa);
    }
  }
  for (let i = 0; i < steps; i++) {
    for (let j = 0; j < segs; j++) {
      const j2 = (j + 1) % segs;
      const a = i * segs + j;
      const b = i * segs + j2;
      const c = (i + 1) * segs + j;
      const d = (i + 1) * segs + j2;
      idx.push(a, b, c, b, d, c);
    }
  }
  const c0 = pos.length / 3;
  pos.push(pts[0]!.x, pts[0]!.y, pts[0]!.z);
  const c1 = c0 + 1;
  pos.push(pts[steps]!.x, pts[steps]!.y, pts[steps]!.z);
  const last = steps * segs;
  for (let j = 0; j < segs; j++) {
    const j2 = (j + 1) % segs;
    idx.push(c0, j2, j);
    idx.push(c1, last + j, last + j2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Flat extruded polygon in XY facing -Z (front at z0 - depth/2). */
function prism(pts: readonly V2[], depth: number, z0 = 0): THREE.BufferGeometry {
  let contour = pts.map(([x, y]) => new THREE.Vector2(x, y));
  let area = 0;
  for (let i = 0; i < contour.length; i++) {
    const a = contour[i]!;
    const b = contour[(i + 1) % contour.length]!;
    area += a.x * b.y - b.x * a.y;
  }
  if (area < 0) contour = contour.reverse();
  const tris = THREE.ShapeUtils.triangulateShape(contour, []);
  const zf = z0 - depth / 2;
  const zb = z0 + depth / 2;
  const pos: number[] = [];
  const idx: number[] = [];
  const n = contour.length;
  for (const p of contour) pos.push(p.x, p.y, zf);
  for (const p of contour) pos.push(p.x, p.y, zb);
  for (const [a, b, c] of tris) idx.push(a!, c!, b!);
  for (const [a, b, c] of tris) idx.push(n + a!, n + b!, n + c!);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const f0 = i, f1 = j, b0 = n + i, b1 = n + j;
    idx.push(f0, f1, b0, f1, b1, b0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g.toNonIndexed();
}

/** Angular brush stroke in the XY plane facing -Z (lashes, brows, bolts, whiskers). */
function flatStroke(pts: readonly (V2 | V3)[], width: number | ((t: number) => number), depth = 0.008, z = 0): THREE.BufferGeometry {
  return sweep(
    pts.map((p) => [p[0], p[1], p[2] ?? z] as V3),
    {
      steps: Math.max(2, (pts.length - 1) * 3),
      segs: 4,
      rx: width,
      ry: depth / 2,
      face: [0, 0, 1],
      smooth: false,
    },
  );
}

/** Regular polygon / ellipse prism (eyes, gems, discs, buckles). */
function disc(rx: number, ry: number, depth: number, segs = 10, z = 0): THREE.BufferGeometry {
  const pts: V2[] = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    pts.push([Math.cos(a) * rx, Math.sin(a) * ry]);
  }
  return prism(pts, depth, z);
}

/** Mirror a geometry across X (flips winding and normals so faces stay outward). */
function mirrorX(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = g.clone();
  const p = out.attributes.position as THREE.BufferAttribute;
  const n = out.attributes.normal as THREE.BufferAttribute | undefined;
  for (let i = 0; i < p.count; i++) {
    p.setX(i, -p.getX(i));
    if (n) n.setX(i, -n.getX(i));
  }
  if (out.index) {
    const a = out.index.array as Uint16Array | Uint32Array;
    for (let i = 0; i < a.length; i += 3) {
      const t = a[i + 1]!;
      a[i + 1] = a[i + 2]!;
      a[i + 2] = t;
    }
    out.index.needsUpdate = true;
  } else {
    for (const name of Object.keys(out.attributes)) {
      const at = out.attributes[name]! as THREE.BufferAttribute;
      const s = at.itemSize;
      const arr = at.array as Float32Array;
      for (let i = 0; i < at.count; i += 3) {
        for (let k = 0; k < s; k++) {
          const i1 = (i + 1) * s + k;
          const i2 = (i + 2) * s + k;
          const t = arr[i1]!;
          arr[i1] = arr[i2]!;
          arr[i2] = t;
        }
      }
      at.needsUpdate = true;
    }
  }
  p.needsUpdate = true;
  if (n) n.needsUpdate = true;
  return out;
}

/** Wrap a flat XY decal (facing -Z) around a vertical cylinder whose radius varies with y. */
function wrapProfile(geo: THREE.BufferGeometry, rAt: (y: number) => number, back = false, lift = 0, arcMin = 0.12): THREE.BufferGeometry {
  const g = geo.clone();
  const p = g.attributes.position as THREE.BufferAttribute;
  const n = g.attributes.normal as THREE.BufferAttribute | undefined;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const R = Math.max(0.04, rAt(y)) + lift;
    const rr = R - z;
    const ang = (back ? -x : x) / Math.max(R, arcMin);
    const sa = Math.sin(ang);
    const ca = Math.cos(ang);
    if (back) p.setXYZ(i, sa * rr, y, ca * rr);
    else p.setXYZ(i, sa * rr, y, -ca * rr);
    if (n) {
      const nx = n.getX(i);
      const ny = n.getY(i);
      const nz = n.getZ(i);
      if (back) n.setXYZ(i, nx * ca - nz * sa, ny, -nx * sa - nz * ca);
      else n.setXYZ(i, nx * ca - nz * sa, ny, nx * sa + nz * ca);
    }
  }
  p.needsUpdate = true;
  if (n) n.needsUpdate = true;
  return g;
}

/** Wrap a flat XY decal around a horizontal cylinder (limb sleeves), axis along Y. */
function wrapTube(geo: THREE.BufferGeometry, radius: (y: number) => number, centerX = 0, centerZ = 0, angleOffset = 0, lift = 0): THREE.BufferGeometry {
  const g = geo.clone();
  const p = g.attributes.position as THREE.BufferAttribute;
  const n = g.attributes.normal as THREE.BufferAttribute | undefined;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const R = radius(y) + lift;
    const rr = R - z;
    const ang = x / R + angleOffset;
    const sa = Math.sin(ang);
    const ca = Math.cos(ang);
    p.setXYZ(i, centerX + sa * rr, y, centerZ + ca * rr);
    if (n) {
      const nx = n.getX(i);
      const ny = n.getY(i);
      const nz = n.getZ(i);
      n.setXYZ(i, nx * ca - nz * sa, ny, -nx * sa - nz * ca);
    }
  }
  p.needsUpdate = true;
  if (n) n.needsUpdate = true;
  return g;
}

function computeInkNormals(g: THREE.BufferGeometry): void {
  const pos = g.attributes.position as THREE.BufferAttribute;
  const nor = g.attributes.normal as THREE.BufferAttribute;
  const n = pos.count;
  const map = new Map<string, [number, number, number]>();
  const keys: string[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(pos.getX(i) * 2000)},${Math.round(pos.getY(i) * 2000)},${Math.round(pos.getZ(i) * 2000)}`;
    keys[i] = k;
    const acc = map.get(k);
    const nx = nor.getX(i);
    const ny = nor.getY(i);
    const nz = nor.getZ(i);
    if (acc) {
      acc[0] += nx;
      acc[1] += ny;
      acc[2] += nz;
    } else map.set(k, [nx, ny, nz]);
  }
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const a = map.get(keys[i]!)!;
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    out[i * 3] = a[0] / l;
    out[i * 3 + 1] = a[1] / l;
    out[i * 3 + 2] = a[2] / l;
  }
  g.setAttribute('aInkNormal', new THREE.BufferAttribute(out, 3));
}

const colorCache = new Map<number, THREE.Color>();
function colOf(hex: number): THREE.Color {
  let c = colorCache.get(hex);
  if (!c) {
    c = new THREE.Color(hex);
    colorCache.set(hex, c);
  }
  return c;
}

interface FlowOpts {
  w: number | ((x: number, y: number, z: number) => number);
  phase?: number;
  amp?: number;
  bias?: number;
}

interface AddOpts {
  ink?: number;
  flow?: FlowOpts;
}

interface FlowResolved {
  wf: (x: number, y: number, z: number) => number;
  phase: number;
  amp: number;
  bias: number;
}

function resolvePaint(spec: PaintSpec): { fixed: Paint | null; fn: ((x: number, y: number, z: number) => Paint) | null } {
  if (typeof spec === 'function') return { fixed: null, fn: spec };
  if (typeof spec === 'string') return { fixed: P[spec] as Paint, fn: null };
  return { fixed: spec, fn: null };
}

class Bucket {
  private readonly geos: THREE.BufferGeometry[] = [];

  add(geo: THREE.BufferGeometry, paint: PaintSpec, m?: THREE.Matrix4, opts: AddOpts = {}): this {
    const src = geo.index ? geo.toNonIndexed() : geo.clone();
    if (geo.index) geo.dispose();
    for (const name of Object.keys(src.attributes)) {
      if (name !== 'position' && name !== 'normal') src.deleteAttribute(name);
    }
    if (!src.attributes.normal) src.computeVertexNormals();
    if (m) src.applyMatrix4(m);
    const pos = src.attributes.position as THREE.BufferAttribute;
    const n = pos.count;
    const aColor = new Float32Array(n * 3);
    const aEmissive = new Float32Array(n * 3);
    const aCel = new Float32Array(n * 4);
    const aFlow = new Float32Array(n * 4);
    const aInk = new Float32Array(n);
    const { fixed, fn } = resolvePaint(paint);
    const inkBase = opts.ink ?? 1;
    const flow = opts.flow;
    const flowW = flow ? (typeof flow.w === 'function' ? flow.w : () => flow.w as number) : null;
    const flowPhase = flow?.phase ?? 0;
    const flowAmp = flow?.amp ?? 0;
    const flowBias = flow?.bias ?? 0;
    for (let i = 0; i < n; i++) {
      const i3 = i * 3;
      const i4 = i * 4;
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const p = fn ? fn(x, y, z) : fixed!;
      const col = colOf(p.color);
      aColor[i3] = col.r;
      aColor[i3 + 1] = col.g;
      aColor[i3 + 2] = col.b;
      const em = p.emissive;
      if (em) {
        aEmissive[i3] = em[0];
        aEmissive[i3 + 1] = em[1];
        aEmissive[i3 + 2] = em[2];
      }
      aCel[i4] = p.shadowMix ?? 0.46;
      aCel[i4 + 1] = p.shadowDarken ?? 0.62;
      aCel[i4 + 2] = p.rim ?? 0.4;
      aCel[i4 + 3] = p.hatch ?? 0.3;
      let w = 0;
      if (flowW) {
        w = clamp(flowW(x, y, z), 0, 1);
        aFlow[i4] = w;
        aFlow[i4 + 1] = flowPhase;
        aFlow[i4 + 2] = flowAmp;
        aFlow[i4 + 3] = flowBias;
      }
      aInk[i] = Math.max(0.35, inkBase * (1 - 0.3 * w));
    }
    src.setAttribute('aColor', new THREE.BufferAttribute(aColor, 3));
    src.setAttribute('aEmissive', new THREE.BufferAttribute(aEmissive, 3));
    src.setAttribute('aCel', new THREE.BufferAttribute(aCel, 4));
    src.setAttribute('aFlow', new THREE.BufferAttribute(aFlow, 4));
    src.setAttribute('aInk', new THREE.BufferAttribute(aInk, 1));
    this.geos.push(src);
    return this;
  }

  build(material: THREE.Material, outline: THREE.Material | null, outlines: THREE.Mesh[]): THREE.Mesh {
    const merged = this.geos.length === 1 ? this.geos[0]! : mergeGeometries(this.geos, false)!;
    if (this.geos.length > 1) for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    computeInkNormals(merged);
    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(merged, material);
    mesh.frustumCulled = false;
    if (outline) {
      const hull = new THREE.Mesh(merged, outline);
      hull.userData.inkOutline = true;
      hull.frustumCulled = false;
      hull.castShadow = false;
      hull.receiveShadow = false;
      mesh.add(hull);
      outlines.push(hull);
    }
    return mesh;
  }
}

// ------------------------------------------------------------------ proportions

const HIP_Y = 0.98;
const THIGH_LEN = 0.47;
const SHOULDER_X = 0.235;
const SHOULDER_Y = 0.45;
const ARM_LEN = 0.29;

// Torso profile (radius, y) in spine-local space and the front/back depth scale used when wrapping decals.
const TORSO_PROFILE: V2[] = [
  [0.004, -0.01],
  [0.156, 0.0],
  [0.162, 0.08],
  [0.18, 0.18],
  [0.212, 0.30],
  [0.232, 0.375],
  [0.238, 0.435],
  [0.212, 0.495],
  [0.14, 0.545],
  [0.066, 0.575],
];
const TORSO_SZ = 0.72;
const TORSO_FRONT = 1.15;
const TORSO_BACK = 0.92;

function torsoR(y: number): number {
  const pr = TORSO_PROFILE;
  if (y <= pr[0]![1]) return pr[0]![0];
  for (let i = 0; i < pr.length - 1; i++) {
    const a = pr[i]!;
    const b = pr[i + 1]!;
    if (y <= b[1]) return lerp(a[0], b[0], (y - a[1]) / Math.max(1e-5, b[1] - a[1]));
  }
  return pr[pr.length - 1]![0];
}
function torsoFrontR(y: number): number {
  return torsoR(y) * TORSO_SZ * TORSO_FRONT;
}
function torsoBackR(y: number): number {
  return torsoR(y) * TORSO_SZ * TORSO_BACK;
}

const BOLT_GLOW: readonly [number, number, number] = [0.4, 1.05, 1.85];

// ------------------------------------------------------------------ avatar

export class LookV1 {
  readonly root = new THREE.Group();
  private readonly body = new THREE.Group();
  private readonly spine = new THREE.Group();
  private readonly head = new THREE.Group();
  private readonly armL = new THREE.Group();
  private readonly foreL = new THREE.Group();
  private readonly armR = new THREE.Group();
  private readonly foreR = new THREE.Group();
  private readonly legL = new THREE.Group();
  private readonly shinL = new THREE.Group();
  private readonly legR = new THREE.Group();
  private readonly shinR = new THREE.Group();
  private readonly outlineMeshes: THREE.Mesh[] = [];
  readonly weapons = {} as Record<WeaponId, THREE.Mesh>;
  private readonly leftHand = new THREE.Object3D();
  private readonly muzzle = new THREE.Object3D();
  private readonly glow: THREE.Sprite;
  private readonly glowMat: THREE.SpriteMaterial;
  private readonly spark: THREE.Sprite;
  private readonly sparkMat: THREE.SpriteMaterial;
  private readonly batchMat: THREE.ShaderMaterial;
  private readonly outlineMat: THREE.ShaderMaterial;
  private readonly glowBase = new THREE.Color(1, 1, 1);
  private readonly wind = new THREE.Vector3();
  private readonly timeU = { value: 0 };

  private phase = 0;
  private moveT = 0;
  private sprintT = 0;
  private aimT = 0;
  private airT = 0;
  private kickAmt = 0;
  private castT = 0;
  private castBlend = 0;
  private chargeT = 0;
  private clothKick = 0;
  private weapon: WeaponId = 'pulse';
  private element: ElementId | null = null;
  private readonly walk: WalkPose = { legSwing: 0, armSwing: 0, bob: 0, twist: 0, lean: 0 };
  private readonly breath: BreathPose = { chest: 0, head: 0 };

  constructor(glowTex: THREE.Texture) {
    this.batchMat = this.makeBatchMaterial();
    this.outlineMat = this.makeOutlineMaterial();

    // ---- root → body → pelvis, legs, spine, arms, head
    this.root.add(this.body);
    const hipMesh = this.makeMesh(this.pelvisBucket(), true);
    this.body.add(hipMesh);
    hipMesh.position.set(0, HIP_Y, 0);

    this.legL.position.set(-0.108, HIP_Y, 0);
    this.legR.position.set(0.108, HIP_Y, 0);
    this.body.add(this.legL, this.legR);
    this.legL.add(this.makeMesh(this.thighBucket(-1)));
    this.legR.add(this.makeMesh(this.thighBucket(1)));
    this.shinL.position.set(0, -THIGH_LEN, 0);
    this.shinR.position.set(0, -THIGH_LEN, 0);
    this.legL.add(this.shinL);
    this.legR.add(this.shinR);
    this.shinL.add(this.makeMesh(this.shinBucket()));
    this.shinR.add(this.makeMesh(this.shinBucket()));

    this.spine.position.set(0, HIP_Y, 0);
    this.body.add(this.spine);
    this.spine.add(this.makeMesh(this.torsoBucket()));

    this.head.position.set(0, 0.6, 0);
    this.spine.add(this.head);
    this.head.add(this.makeMesh(this.headBucket(), true, 1.12));

    this.armL.position.set(-SHOULDER_X, SHOULDER_Y, 0);
    this.armR.position.set(SHOULDER_X, SHOULDER_Y, 0);
    this.spine.add(this.armL, this.armR);
    this.armL.add(this.makeMesh(this.upperArmBucket(-1)));
    this.armR.add(this.makeMesh(this.upperArmBucket(1)));
    this.foreL.position.set(0, -ARM_LEN, 0);
    this.foreR.position.set(0, -ARM_LEN, 0);
    this.armL.add(this.foreL);
    this.armR.add(this.foreR);
    this.foreL.add(this.makeMesh(this.forearmBucket(-1), true, 0.95));
    this.foreR.add(this.makeMesh(this.forearmBucket(1), true, 0.95));

    // hand + muzzle anchors (kept at the stock Avatar's offsets so casts/shots line up)
    this.leftHand.position.set(0, -0.305, -0.022);
    this.foreL.add(this.leftHand);
    this.muzzle.position.set(0, -0.80, -0.02);
    this.foreR.add(this.muzzle);

    for (const id of ['pulse', 'breacher', 'rail', 'wakizashi'] as WeaponId[]) {
      const mesh = this.makeMesh(this.weaponBucket(id), true, 0.82);
      mesh.position.set(0.01, -0.305, -0.03);
      if (id === 'wakizashi') mesh.rotation.y = Math.PI / 2;
      mesh.visible = false;
      this.foreR.add(mesh);
      this.weapons[id] = mesh;
    }

    this.glowMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.glow = new THREE.Sprite(this.glowMat);
    this.glow.position.set(0, -0.33, -0.06);
    this.glow.scale.setScalar(0.42);
    this.glow.visible = false;
    this.foreL.add(this.glow);

    this.sparkMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: new THREE.Color(BOLT_GLOW[0], BOLT_GLOW[1], BOLT_GLOW[2]),
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.spark = new THREE.Sprite(this.sparkMat);
    this.spark.position.set(0, -0.33, -0.055);
    this.spark.scale.setScalar(0.24);
    this.foreR.add(this.spark);

    this.setWeapon('pulse');
    this.root.visible = false;
    this.applyPose(0, { time: 0, move: 0, sprint: 0, onGround: true, velY: 0, aiming: 0, charging: false, element: null });
  }

  // ---- materials

  private makeBatchMaterial(): THREE.ShaderMaterial {
    const uniforms = THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uShadowColor: { value: SHADOW_INDIGO.clone() },
        uLightDir: { value: LIGHT_DIR.clone() },
        uShadowThreshold: { value: 0.04 },
        uShadowSoftness: { value: 0.018 },
        uRimColor: { value: new THREE.Color(0xffd98a) },
        uRimColor2: { value: new THREE.Color(0x58c8ff) },
        uRimDir: { value: RIM_DIR_A.clone() },
        uRimDir2: { value: RIM_DIR_B.clone() },
        uDotSize: { value: 5.5 },
        uDetail: { value: 1 },
        uImpact: { value: 0 },
        uImpactColor: { value: new THREE.Color(1, 1, 1) },
        uImpactRim: { value: 0 },
      },
    ]);
    uniforms.uTime = this.timeU;
    uniforms.uWind = { value: this.wind };
    const mat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: BATCH_VERT,
      fragmentShader: BATCH_FRAG,
      fog: true,
    });
    mat.name = 'BoldInkBatch';
    return mat;
  }

  private makeOutlineMaterial(): THREE.ShaderMaterial {
    const uniforms = THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uThickness: { value: OUTLINE_THICKNESS },
        uLightDir: { value: LIGHT_DIR.clone() },
      },
    ]);
    uniforms.uTime = this.timeU;
    uniforms.uWind = { value: this.wind };
    const mat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: OUTLINE_VERT,
      fragmentShader: OUTLINE_FRAG,
      side: THREE.BackSide,
      fog: true,
    });
    mat.name = 'BoldInkOutline';
    return mat;
  }

  private makeMesh(bucket: Bucket, outline = true, ink = 1): THREE.Mesh {
    const mesh = bucket.build(this.batchMat, outline ? this.outlineMat : null, this.outlineMeshes);
    if (ink !== 1) {
      const at = mesh.geometry.attributes.aInk as THREE.BufferAttribute;
      for (let i = 0; i < at.count; i++) at.setX(i, at.getX(i) * ink);
      at.needsUpdate = true;
    }
    return mesh;
  }

  // ---- geometry builders (limbs extend down -Y, character faces -Z, left = -X)

  private pelvisBucket(): Bucket {
    const b = new Bucket();
    // trouser seat
    b.add(
      revolve(
        [
          [0.004, -0.185],
          [0.085, -0.165],
          [0.14, -0.105],
          [0.168, -0.03],
          [0.17, 0.03],
          [0.152, 0.09],
        ],
        { segs: 16, sz: 0.82, capBottom: true },
      ),
      'trouser',
      undefined,
      { ink: 1.05 },
    );

    // crimson obi wrapped twice around the waist with cloth ridges
    b.add(
      revolve(
        [
          [0.172, 0.012],
          [0.186, 0.03],
          [0.19, 0.075],
          [0.182, 0.105],
          [0.192, 0.14],
          [0.18, 0.178],
          [0.166, 0.19],
        ],
        {
          segs: 20,
          sz: 0.84,
          deform: (x, y, z, ang) => {
            const k = 1 + 0.022 * Math.sin(ang * 5 + y * 30);
            return [x * k, y, z * k];
          },
        },
      ),
      'crimson',
      undefined,
      { ink: 1.08 },
    );
    // dark obi edge rings
    b.add(new THREE.TorusGeometry(0.176, 0.011, 5, 20), 'crimsonDk', matrix(0, 0.02, 0, Math.PI / 2, 0, 0, 1, 0.84, 1));
    b.add(new THREE.TorusGeometry(0.172, 0.011, 5, 20), 'crimsonDk', matrix(0, 0.18, 0, Math.PI / 2, 0, 0, 1, 0.84, 1));
    // gold cord over the obi
    b.add(new THREE.TorusGeometry(0.186, 0.0105, 5, 22), 'gold', matrix(0, 0.098, 0, Math.PI / 2, 0, 0, 1, 0.84, 1));
    b.add(new THREE.TorusGeometry(0.184, 0.008, 5, 22), 'goldBright', matrix(0, 0.112, 0, Math.PI / 2, 0, 0, 1, 0.84, 1));

    // hex gem buckle at the front centre
    b.add(disc(0.052, 0.052, 0.022, 6, 0), 'gold', matrix(0, 0.095, -0.163));
    b.add(disc(0.03, 0.03, 0.016, 6, 0), 'goldBright', matrix(0, 0.095, -0.172));
    b.add(disc(0.016, 0.022, 0.014, 6, 0), 'gem', matrix(0, 0.095, -0.178));

    // obi knot on the front-left with hanging cord ends
    b.add(new THREE.SphereGeometry(0.042, 8, 6), 'crimson', matrix(-0.085, 0.085, -0.15, 0, 0, 0.4, 1.1, 0.85, 0.7));
    b.add(new THREE.SphereGeometry(0.03, 7, 5), 'crimsonHi', matrix(-0.105, 0.115, -0.145, 0, 0, -0.3, 1, 0.7, 0.7));
    b.add(new THREE.TorusGeometry(0.024, 0.011, 5, 10), 'gold', matrix(-0.09, 0.075, -0.165, 0.2, 0, 0.5));
    const cordFlow = { w: (x: number, y: number) => clamp((0.08 - y) / 0.34, 0, 1), phase: 1.4, amp: 0.16, bias: -0.3 };
    b.add(
      sweep(
        [
          [-0.1, 0.06, -0.168],
          [-0.108, -0.02, -0.176],
          [-0.118, -0.11, -0.172],
          [-0.124, -0.2, -0.16],
        ],
        { steps: 8, segs: 5, rx: (t) => 0.011 - 0.004 * t, face: [0, 0, 1] },
      ),
      'gold',
      undefined,
      { flow: cordFlow, ink: 0.85 },
    );
    b.add(
      sweep(
        [
          [-0.07, 0.06, -0.172],
          [-0.062, -0.03, -0.182],
          [-0.058, -0.12, -0.18],
          [-0.06, -0.19, -0.17],
        ],
        { steps: 8, segs: 5, rx: (t) => 0.011 - 0.004 * t, face: [0, 0, 1] },
      ),
      'crimsonHi',
      undefined,
      { flow: { ...cordFlow, phase: 2.6 }, ink: 0.85 },
    );

    // front tabard: crimson panel + cream inner panel + gold crest, flows as the hero runs
    const tabPath: V3[] = [
      [0.012, 0.03, -0.162],
      [0.016, -0.1, -0.18],
      [0.02, -0.26, -0.196],
      [0.024, -0.4, -0.204],
      [0.028, -0.48, -0.204],
    ];
    const tabFlow = { w: (x: number, y: number) => clamp((0.02 - y) / 0.5, 0, 1), phase: 0.7, amp: 0.24, bias: 0.1 };
    b.add(
      sweep(tabPath, { steps: 14, segs: 8, rx: (t) => 0.078 - 0.026 * t * t, ry: 0.011, face: [0, 0, 1] }),
      (x, y) => (y < -0.42 ? P.crimsonHi : P.crimson),
      undefined,
      { flow: tabFlow, ink: 0.95 },
    );
    // gold edge trim on the crimson panel
    for (const sx of [-1, 1] as const) {
      b.add(
        sweep(
          [
            [0.012 + sx * 0.062, 0.01, -0.172],
            [0.016 + sx * 0.056, -0.14, -0.192],
            [0.02 + sx * 0.046, -0.3, -0.208],
            [0.026 + sx * 0.032, -0.45, -0.214],
          ],
          { steps: 10, segs: 5, rx: 0.009, ry: 0.008, face: [0, 0, 1] },
        ),
        'gold',
        undefined,
        { flow: tabFlow, ink: 0.6 },
      );
    }
    // cream inner panel
    b.add(
      sweep(
        [
          [0.012, 0.02, -0.178],
          [0.016, -0.1, -0.196],
          [0.02, -0.26, -0.212],
          [0.024, -0.39, -0.22],
        ],
        { steps: 12, segs: 6, rx: (t) => 0.042 - 0.014 * t, ry: 0.008, face: [0, 0, 1] },
      ),
      'cream',
      undefined,
      { flow: tabFlow, ink: 0.7 },
    );
    // gold crest diamonds on the cream panel
    b.add(disc(0.021, 0.03, 0.012, 4, 0), 'goldBright', matrix(0.016, -0.12, -0.214));
    b.add(disc(0.016, 0.022, 0.012, 4, 0), 'gold', matrix(0.02, -0.24, -0.228));
    b.add(disc(0.011, 0.016, 0.012, 4, 0), 'gold', matrix(0.023, -0.33, -0.234));
    b.add(disc(0.02, 0.02, 0.014, 4, 0), 'goldBright', matrix(0.028, -0.472, -0.21));

    // black gi skirt flaps on both hips
    for (const side of [-1, 1] as const) {
      const flapFlow = {
        w: (x: number, y: number) => clamp((0.02 - y) / 0.32, 0, 1),
        phase: side > 0 ? 1.1 : 2.9,
        amp: 0.26,
        bias: side * 0.7,
      };
      b.add(
        sweep(
          [
            [side * 0.168, 0.035, 0.0],
            [side * 0.186, -0.08, 0.005],
            [side * 0.2, -0.2, 0.01],
            [side * 0.206, -0.3, 0.015],
          ],
          { steps: 10, segs: 8, rx: (t) => 0.085 - 0.02 * t, ry: 0.012, face: [side, 0, 0] },
        ),
        (x, y) => (y < -0.255 ? P.gold : y < -0.215 ? P.goldBright : P.gi),
        undefined,
        { flow: flapFlow, ink: 0.95 },
      );
    }

    // split back coattails: black gi that dip-dyes to crimson at the tips (the chase-cam hero piece)
    for (const side of [-1, 1] as const) {
      const coatFlow = {
        w: (x: number, y: number) => clamp((0.04 - y) / 0.62, 0, 1),
        phase: side > 0 ? 0.2 : 1.9,
        amp: 0.46,
        bias: side * 0.55,
      };
      const coatPath: V3[] = [
        [side * 0.072, 0.05, 0.142],
        [side * 0.084, -0.08, 0.166],
        [side * 0.1, -0.24, 0.186],
        [side * 0.116, -0.4, 0.198],
        [side * 0.132, -0.54, 0.204],
        [side * 0.142, -0.62, 0.204],
      ];
      b.add(
        sweep(coatPath, {
          steps: 16,
          segs: 8,
          rx: (t) => 0.088 - 0.02 * t + 0.03 * Math.sin(t * Math.PI),
          ry: 0.013,
          face: [0, 0, 1],
        }),
        (x, y) => {
          if (y > -0.14) return P.gi;
          if (y > -0.34) return lerpPaint(P.gi, P.crimson, (-0.14 - y) / 0.2);
          if (y > -0.56) return P.crimson;
          return P.crimsonHi;
        },
        undefined,
        { flow: coatFlow, ink: 1.05 },
      );
      // gold hem stripe along the tail edge
      b.add(
        sweep(
          [
            [side * 0.09, -0.44, 0.196],
            [side * 0.118, -0.56, 0.206],
            [side * 0.136, -0.64, 0.208],
          ],
          { steps: 8, segs: 6, rx: (t) => 0.07 - 0.045 * t, ry: 0.009, face: [0, 0, 1] },
        ),
        'gold',
        undefined,
        { flow: { ...coatFlow, amp: 0.48 }, ink: 0.7 },
      );
    }

    // two long crimson waist ribbons streaming from the back knot
    const ribA = { w: (x: number, y: number) => clamp((0.07 - y) / 0.72, 0, 1), phase: 3.3, amp: 0.52, bias: 0.9 };
    b.add(
      sweep(
        [
          [0.055, 0.075, 0.155],
          [0.075, -0.06, 0.2],
          [0.1, -0.24, 0.25],
          [0.132, -0.42, 0.29],
          [0.16, -0.6, 0.31],
        ],
        { steps: 16, segs: 6, rx: (t) => 0.032 - 0.012 * t, ry: 0.008, face: [0, 0, 1], twist: (t) => t * 1.4 },
      ),
      (x, y) => (y < -0.52 ? P.goldBright : P.crimsonHi),
      undefined,
      { flow: ribA, ink: 0.8 },
    );
    const ribB = { w: (x: number, y: number) => clamp((0.07 - y) / 0.6, 0, 1), phase: 4.8, amp: 0.46, bias: 0.5 };
    b.add(
      sweep(
        [
          [-0.03, 0.07, 0.16],
          [-0.05, -0.05, 0.205],
          [-0.075, -0.2, 0.255],
          [-0.105, -0.36, 0.29],
          [-0.13, -0.5, 0.31],
        ],
        { steps: 14, segs: 6, rx: (t) => 0.028 - 0.01 * t, ry: 0.008, face: [0, 0, 1], twist: (t) => -t * 1.2 },
      ),
      (x, y) => (y < -0.43 ? P.goldBright : P.crimson),
      undefined,
      { flow: ribB, ink: 0.8 },
    );
    // back knot
    b.add(new THREE.SphereGeometry(0.036, 8, 6), 'crimsonHi', matrix(0.012, 0.085, 0.158, 0, 0, 0.3, 1.25, 0.85, 0.8));
    b.add(new THREE.TorusGeometry(0.022, 0.01, 5, 10), 'gold', matrix(0.012, 0.085, 0.172, 0, 0, 0.2));

    return b;
  }

  private torsoBucket(): Bucket {
    const b = new Bucket();
    // black gi torso
    b.add(
      revolve(TORSO_PROFILE, {
        segs: 20,
        sz: TORSO_SZ,
        deform: (x, y, z, ang) => {
          const front = z < 0;
          const nz = z * (front ? TORSO_FRONT : TORSO_BACK);
          // subtle rib/back ridge so the two-tone shading breaks nicely
          const ridge = 1 + 0.03 * Math.cos(ang * 2) * clamp((y - 0.05) / 0.2, 0, 1) * clamp((0.46 - y) / 0.12, 0, 1);
          return [x * ridge, y, nz];
        },
      }),
      (x, y) => (y > 0.36 ? P.giLit : y > 0.14 ? P.gi : P.giDark),
      undefined,
      { ink: 1.12 },
    );

    // white undershirt in the open V-neck
    const shirtShape: V2[] = [
      [-0.062, 0.565],
      [0.062, 0.565],
      [0.056, 0.46],
      [0.0, 0.315],
      [-0.056, 0.46],
    ];
    b.add(wrapProfile(prism(shirtShape, 0.014, 0), torsoFrontR, false, 0.006), 'shirt', undefined, { ink: 0.55 });

    // crossed cream lapels (left over right) + gold piping, wrapped onto the torso
    const lapelL = sweep(
      [
        [-0.074, 0.552, 0],
        [-0.08, 0.478, 0],
        [-0.05, 0.372, 0],
        [0.008, 0.262, 0],
        [0.062, 0.162, 0],
      ],
      { steps: 18, segs: 8, rx: (t) => 0.026 + 0.018 * Math.sin(t * Math.PI * 0.9), ry: 0.011, face: [0, 0, -1] },
    );
    b.add(wrapProfile(lapelL, torsoFrontR, false, 0.02), 'cream', undefined, { ink: 0.95 });
    const lapelR = sweep(
      [
        [0.072, 0.552, 0],
        [0.068, 0.478, 0],
        [0.044, 0.392, 0],
        [0.02, 0.318, 0],
      ],
      { steps: 12, segs: 8, rx: (t) => 0.028 + 0.014 * Math.sin(t * Math.PI), ry: 0.01, face: [0, 0, -1] },
    );
    b.add(wrapProfile(lapelR, torsoFrontR, false, 0.012), 'creamShade', undefined, { ink: 0.9 });
    // gold piping along the inner edges of both lapels
    const pipeL = sweep(
      [
        [-0.05, 0.542, 0],
        [-0.05, 0.468, 0],
        [-0.014, 0.362, 0],
        [0.04, 0.25, 0],
        [0.078, 0.158, 0],
      ],
      { steps: 16, segs: 4, rx: 0.0085, ry: 0.008, face: [0, 0, -1] },
    );
    b.add(wrapProfile(pipeL, torsoFrontR, false, 0.032), 'goldBright', undefined, { ink: 0.5 });
    const pipeR = sweep(
      [
        [0.05, 0.542, 0],
        [0.044, 0.472, 0],
        [0.026, 0.4, 0],
      ],
      { steps: 8, segs: 4, rx: 0.008, ry: 0.008, face: [0, 0, -1] },
    );
    b.add(wrapProfile(pipeR, torsoFrontR, false, 0.023), 'gold', undefined, { ink: 0.45 });
    // bunched sash knot where the lapels tuck into the obi
    b.add(wrapProfile(new THREE.SphereGeometry(0.042, 10, 7), torsoFrontR, false, 0.03), 'creamShade', matrix(0.056, 0.112, 0, 0, 0, 0, 1.15, 0.8, 0.5), { ink: 0.7 });

    // standing collar with gold rims + neck
    b.add(
      revolve(
        [
          [0.106, 0.5],
          [0.1, 0.55],
          [0.104, 0.608],
          [0.094, 0.608],
          [0.09, 0.55],
        ],
        { segs: 16, sz: 0.92 },
      ),
      'giDark',
      undefined,
      { ink: 1.05 },
    );
    b.add(new THREE.TorusGeometry(0.101, 0.009, 5, 18), 'gold', matrix(0, 0.608, 0, Math.PI / 2, 0, 0, 1, 0.92, 1));
    b.add(new THREE.TorusGeometry(0.103, 0.006, 4, 18), 'goldBright', matrix(0, 0.506, 0, Math.PI / 2, 0, 0, 1, 0.92, 1));
    b.add(revolve([[0.054, 0.52], [0.058, 0.6], [0.062, 0.68]], { segs: 12 }), 'skinShade', undefined, { ink: 0.8 });

    // ---- gold dragon coiling up the right chest (bold brush shapes laid on top of the lapel)
    const dragonLift = 0.036;
    const dPath: V3[] = [
      [0.124, 0.16, 0],
      [0.128, 0.205, 0],
      [0.104, 0.242, 0],
      [0.072, 0.268, 0],
      [0.062, 0.302, 0],
      [0.086, 0.334, 0],
      [0.126, 0.342, 0],
      [0.148, 0.37, 0],
      [0.136, 0.402, 0],
      [0.1, 0.414, 0],
    ];
    const dragonBody = sweep(dPath, {
      steps: 34,
      segs: 6,
      rx: (t) => 0.008 + 0.005 * Math.sin(t * Math.PI) + 0.002 * t,
      ry: 0.006,
      face: [0, 0, -1],
    });
    b.add(wrapProfile(dragonBody, torsoFrontR, false, dragonLift), 'goldBright', undefined, { ink: 0.38 });
    // dragon head (snout toward the sternum), horns, whisker and mane
    const dHead: V2[] = [
      [0.124, 0.44],
      [0.09, 0.432],
      [0.066, 0.416],
      [0.052, 0.396],
      [0.074, 0.386],
      [0.1, 0.39],
      [0.128, 0.404],
    ];
    b.add(wrapProfile(prism(dHead, 0.014, 0), torsoFrontR, false, dragonLift), 'goldBright', undefined, { ink: 0.38 });
    const gs = (pts: V3[], w0: number, w1: number, paint: PK = 'gold') => {
      const g = flatStroke(pts, (t) => w0 + (w1 - w0) * t, 0.012);
      b.add(wrapProfile(g, torsoFrontR, false, dragonLift), paint, undefined, { ink: 0.32 });
    };
    gs([[0.104, 0.436, 0], [0.132, 0.452, 0], [0.16, 0.45, 0]], 0.0075, 0.002);
    gs([[0.094, 0.438, 0], [0.11, 0.462, 0], [0.128, 0.474, 0]], 0.0065, 0.002);
    gs([[0.054, 0.396, 0], [0.03, 0.386, 0], [0.014, 0.364, 0]], 0.0055, 0.0015);
    gs([[0.098, 0.394, 0], [0.122, 0.378, 0], [0.146, 0.372, 0]], 0.0055, 0.0015);
    // claws
    gs([[0.098, 0.286, 0], [0.122, 0.276, 0], [0.138, 0.258, 0]], 0.0065, 0.002);
    gs([[0.128, 0.352, 0], [0.15, 0.35, 0], [0.164, 0.336, 0]], 0.0065, 0.002);
    gs([[0.09, 0.228, 0], [0.072, 0.21, 0], [0.062, 0.19, 0]], 0.0055, 0.002);
    // eye + cloud swirl
    b.add(wrapProfile(disc(0.0052, 0.0052, 0.014, 6, 0), torsoFrontR, false, dragonLift + 0.004), 'ink', matrix(0.094, 0.418, 0), { ink: 0 });
    gs([[0.168, 0.3, 0], [0.158, 0.318, 0], [0.138, 0.316, 0], [0.132, 0.298, 0], [0.148, 0.29, 0]], 0.0055, 0.0028);

    // gold trim rings at the armholes
    b.add(new THREE.TorusGeometry(0.086, 0.011, 5, 14), 'gold', matrix(0.208, 0.44, 0, 0, 0, Math.PI / 2 - 0.12, 1, 0.86, 1));
    b.add(new THREE.TorusGeometry(0.086, 0.011, 5, 14), 'gold', matrix(-0.208, 0.44, 0, 0, 0, -Math.PI / 2 + 0.12, 1, 0.86, 1));

    // ---- BACK: bold gold enso ring + lightning crest (what the chase camera sees)
    const backY = 0.262;
    const enso: V3[] = [];
    const EN = 26;
    for (let i = 0; i <= EN; i++) {
      const a = 0.55 + (i / EN) * (Math.PI * 2 - 0.35);
      enso.push([Math.cos(a) * 0.108, backY + Math.sin(a) * 0.108, 0]);
    }
    const ensoGeo = sweep(enso, {
      steps: 40,
      segs: 5,
      rx: (t) => 0.018 - 0.012 * t + 0.005 * Math.sin(t * Math.PI),
      ry: 0.008,
      face: [0, 0, 1],
    });
    b.add(wrapProfile(ensoGeo, torsoBackR, true, 0.012), 'goldBright', undefined, { ink: 0.5 });
    // crimson sun disc + lightning bolt crest inside the enso
    b.add(wrapProfile(disc(0.048, 0.048, 0.008, 12, 0), torsoBackR, true, 0.008), 'crimson', matrix(0, backY, 0), { ink: 0 });
    const boltPts: V2[] = [
      [0.016, backY + 0.07],
      [-0.038, backY + 0.004],
      [-0.004, backY + 0.004],
      [-0.028, backY - 0.072],
      [0.04, backY + 0.014],
      [0.006, backY + 0.014],
      [0.032, backY + 0.07],
    ];
    b.add(wrapProfile(prism(boltPts, 0.014, 0), torsoBackR, true, 0.018), 'gold', undefined, { ink: 0.45 });
    // spine seam line
    b.add(wrapProfile(prism([[-0.007, 0.14], [0.007, 0.14], [0.007, 0.47], [-0.007, 0.47]], 0.01, 0), torsoBackR, true, 0.006), 'giDark', undefined, { ink: 0.35 });
    // shoulder-blade gold bars
    b.add(wrapProfile(prism([[-0.17, 0.498], [-0.066, 0.498], [-0.066, 0.484], [-0.17, 0.484]], 0.012, 0), torsoBackR, true, 0.01), 'gold', undefined, { ink: 0.4 });
    b.add(wrapProfile(prism([[0.066, 0.498], [0.17, 0.498], [0.17, 0.484], [0.066, 0.484]], 0.012, 0), torsoBackR, true, 0.01), 'gold', undefined, { ink: 0.4 });

    return b;
  }

  private headBucket(): Bucket {
    const b = new Bucket();
    // neck
    b.add(revolve([[0.048, -0.07], [0.054, 0.0], [0.058, 0.07]], { segs: 12 }), 'skinShade', undefined, { ink: 0.8 });

    // skull + jaw: chin juts forward, jaw tapers
    b.add(
      revolve(
        [
          [0.004, 0.03],
          [0.038, 0.046],
          [0.072, 0.074],
          [0.094, 0.106],
          [0.109, 0.148],
          [0.116, 0.192],
          [0.11, 0.235],
          [0.086, 0.272],
          [0.042, 0.294],
          [0.004, 0.302],
        ],
        {
          segs: 20,
          sx: 0.94,
          sz: 0.96,
          deform: (x, y, z) => {
            const low = clamp((0.13 - y) / 0.1, 0, 1);
            return [x * (1 - 0.1 * low), y, z - 0.02 * low];
          },
        },
      ),
      'skin',
      undefined,
      { ink: 1.0 },
    );
    // ears
    b.add(new THREE.SphereGeometry(0.028, 7, 5), 'skinShade', matrix(0.104, 0.15, 0.012, 0, 0, 0, 0.36, 1, 0.7));
    b.add(new THREE.SphereGeometry(0.028, 7, 5), 'skinShade', matrix(-0.104, 0.15, 0.012, 0, 0, 0, 0.36, 1, 0.7));

    // ---- eyes: sharp almond sclera, large amber iris, pupil, two glints, bold lash bar, fierce brow
    for (const side of [1, -1] as const) {
      const ex = side * 0.047;
      const ey = 0.152;
      const mir = (pts: V2[]): V2[] => (side > 0 ? pts : pts.map(([x, y]) => [-x, y] as V2).reverse());
      const sclera: V2[] = [
        [-0.03, -0.002],
        [-0.018, -0.013],
        [0.008, -0.014],
        [0.026, -0.006],
        [0.032, 0.007],
        [0.016, 0.015],
        [-0.01, 0.014],
        [-0.027, 0.006],
      ];
      b.add(prism(mir(sclera), 0.012, 0), 'eyeWhite', matrix(ex, ey, -0.105), { ink: 0.3 });
      b.add(disc(0.0135, 0.0145, 0.012, 10, 0), 'iris', matrix(ex + side * 0.003, ey - 0.001, -0.108), { ink: 0.2 });
      b.add(disc(0.0062, 0.0068, 0.012, 8, 0), 'ink', matrix(ex + side * 0.003, ey - 0.001, -0.11), { ink: 0 });
      b.add(disc(0.0042, 0.0042, 0.012, 6, 0), 'eyeWhite', matrix(ex + side * 0.003 - 0.006, ey + 0.006, -0.112), { ink: 0 });
      b.add(disc(0.002, 0.002, 0.012, 6, 0), 'eyeWhite', matrix(ex + side * 0.003 + 0.006, ey - 0.006, -0.112), { ink: 0 });
      // upper lash bar with an outer flick
      const lash: V2[] = [
        [-0.034, 0.006],
        [-0.016, 0.017],
        [0.012, 0.02],
        [0.038, 0.018],
        [0.052, 0.028],
        [0.045, 0.012],
        [0.014, 0.009],
        [-0.008, 0.005],
        [-0.028, -0.001],
      ];
      b.add(prism(mir(lash), 0.014, 0), 'ink', matrix(ex, ey, -0.108), { ink: 0 });
      // brow: bold, angled down toward the nose
      const brow: V2[] = [
        [-0.038, 0.036],
        [-0.03, 0.052],
        [0.024, 0.05],
        [0.052, 0.034],
        [0.048, 0.024],
        [0.02, 0.038],
        [-0.028, 0.038],
      ];
      b.add(prism(mir(brow), 0.016, 0), 'hair', matrix(ex, ey, -0.104), { ink: 0.15 });
    }

    // nose: small sharp wedge with a shade facet
    b.add(prism([[-0.007, 0.008], [0.009, 0.002], [-0.002, -0.024], [-0.011, -0.02]], 0.028, 0), 'skin', matrix(0, 0.126, -0.096), { ink: 0.4 });
    b.add(prism([[-0.011, -0.019], [0.007, -0.022], [0.005, -0.028], [-0.009, -0.026]], 0.02, 0), 'skinShade', matrix(0, 0.126, -0.097), { ink: 0 });

    // confident smirk: one clean brush line + a small fang
    b.add(flatStroke([[-0.02, 0.076], [-0.004, 0.074], [0.012, 0.076], [0.026, 0.082], [0.036, 0.092]], (t) => 0.0016 + 0.0026 * t, 0.012), 'ink', matrix(0, 0, -0.1), { ink: 0 });
    b.add(prism([[0.02, 0.079], [0.028, 0.083], [0.024, 0.069]], 0.012, 0), 'eyeWhite', matrix(0, 0, -0.099), { ink: 0 });

    // ---- crimson hachimaki headband above the brows, gold rims, sun disc
    b.add(
      revolve(
        [
          [0.112, 0.212],
          [0.122, 0.222],
          [0.122, 0.258],
          [0.112, 0.268],
        ],
        { segs: 20, sx: 0.95, sz: 0.98 },
      ),
      'crimson',
      matrix(0, 0, 0.004, -0.09, 0, 0.04),
      { ink: 0.95 },
    );
    b.add(new THREE.TorusGeometry(0.121, 0.006, 4, 20), 'gold', matrix(0, 0.266, 0.004, Math.PI / 2 - 0.09, 0, 0.04, 0.95, 0.98, 1));
    b.add(new THREE.TorusGeometry(0.119, 0.005, 4, 20), 'gold', matrix(0, 0.214, 0.004, Math.PI / 2 - 0.09, 0, 0.04, 0.95, 0.98, 1));
    b.add(disc(0.024, 0.024, 0.014, 12, 0), 'goldBright', matrix(-0.036, 0.238, -0.122, -0.09, 0, 0.04), { ink: 0.5 });
    b.add(disc(0.012, 0.012, 0.016, 8, 0), 'crimsonHi', matrix(-0.036, 0.238, -0.125, -0.09, 0, 0.04), { ink: 0.3 });

    // hachimaki knot + two long streaming tails at the back-right
    b.add(new THREE.SphereGeometry(0.03, 8, 6), 'crimson', matrix(0.07, 0.232, 0.126, 0, 0, 0.3, 1.1, 0.9, 0.8));
    b.add(new THREE.SphereGeometry(0.02, 6, 5), 'crimsonHi', matrix(0.086, 0.244, 0.132));
    const bandA = { w: (x: number, y: number, z: number) => clamp((z - 0.13) / 0.27, 0, 1), phase: 0.9, amp: 0.34, bias: 0.7 };
    b.add(
      sweep(
        [
          [0.074, 0.232, 0.13],
          [0.115, 0.195, 0.175],
          [0.155, 0.12, 0.245],
          [0.185, 0.035, 0.32],
          [0.2, -0.05, 0.39],
        ],
        { steps: 14, segs: 6, rx: (t) => 0.03 - 0.008 * t, ry: 0.007, face: [0, 0, 1], twist: (t) => t * 1.1 },
      ),
      (x, y, z) => (z > 0.33 ? P.goldBright : P.crimsonHi),
      undefined,
      { flow: bandA, ink: 0.8 },
    );
    const bandB = { w: (x: number, y: number, z: number) => clamp((z - 0.13) / 0.26, 0, 1), phase: 2.4, amp: 0.3, bias: 0.3 };
    b.add(
      sweep(
        [
          [0.064, 0.228, 0.132],
          [0.068, 0.165, 0.19],
          [0.078, 0.085, 0.26],
          [0.098, 0.005, 0.33],
          [0.108, -0.07, 0.385],
        ],
        { steps: 14, segs: 6, rx: (t) => 0.028 - 0.008 * t, ry: 0.007, face: [0, 0, 1], twist: (t) => -t * 0.9 },
      ),
      (x, y, z) => (z > 0.31 ? P.goldBright : P.crimson),
      undefined,
      { flow: bandB, ink: 0.8 },
    );

    // ---- hair: ink-black cap with a lifted hairline, flame crown, slim bangs and a long calligraphic mane
    b.add(
      revolve(
        [
          [0.1, 0.062],
          [0.118, 0.09],
          [0.126, 0.14],
          [0.13, 0.19],
          [0.128, 0.24],
          [0.11, 0.278],
          [0.07, 0.302],
          [0.008, 0.312],
        ],
        {
          segs: 20,
          sx: 0.97,
          sz: 1.02,
          deform: (x, y, z) => {
            const front = clamp((-z + 0.005) / 0.1, 0, 1);
            const low = clamp((0.27 - y) / 0.17, 0, 1);
            const side = clamp((Math.abs(x) - 0.045) / 0.07, 0, 1) * clamp((0.06 - z) / 0.08, 0, 1);
            const lift = low * clamp(front + side * 0.62, 0, 1);
            return [x * (1 - 0.14 * lift), y + 0.16 * lift, z - 0.012 * front * low];
          },
        },
      ),
      'hair',
      matrix(0, 0, 0.01),
      { ink: 0.95 },
    );

    // slim swept bangs + temple strands framing the face
    const bangSpecs: Array<{ pts: V3[]; r0: number; paint: PK }> = [
      { pts: [[-0.04, 0.288, -0.098], [0.0, 0.258, -0.122], [0.045, 0.228, -0.122], [0.072, 0.2, -0.106]], r0: 0.024, paint: 'hair' },
      { pts: [[0.05, 0.288, -0.09], [0.02, 0.258, -0.12], [-0.015, 0.228, -0.122], [-0.042, 0.2, -0.106]], r0: 0.022, paint: 'hair' },
      { pts: [[0.006, 0.294, -0.092], [0.004, 0.252, -0.124], [0.014, 0.214, -0.128]], r0: 0.02, paint: 'hairSheen' },
      { pts: [[-0.098, 0.252, -0.045], [-0.114, 0.2, -0.06], [-0.116, 0.14, -0.055], [-0.106, 0.095, -0.044]], r0: 0.021, paint: 'hair' },
      { pts: [[0.098, 0.252, -0.045], [0.116, 0.2, -0.06], [0.12, 0.14, -0.055], [0.112, 0.1, -0.044]], r0: 0.021, paint: 'hair' },
      { pts: [[0.07, 0.302, -0.068], [0.1, 0.294, -0.098], [0.13, 0.276, -0.112], [0.152, 0.246, -0.1]], r0: 0.016, paint: 'hairSheen' },
    ];
    for (const sp of bangSpecs) {
      b.add(
        sweep(sp.pts, {
          steps: 12,
          segs: 6,
          rx: (t) => sp.r0 * (1 - 0.86 * t * t) + 0.002,
          ry: (t) => sp.r0 * 0.55 * (1 - 0.86 * t * t) + 0.002,
          face: [0, 0, 1],
        }),
        sp.paint,
        undefined,
        { ink: 0.82 },
      );
    }

    // crown flame spikes: big swept-back calligraphic locks (two-tone: ink + indigo sheen)
    const crown: Array<{ pts: V3[]; r0: number; paint: PK }> = [
      { pts: [[0.0, 0.272, 0.04], [0.004, 0.345, 0.075], [0.016, 0.42, 0.13], [0.04, 0.485, 0.2]], r0: 0.058, paint: 'hair' },
      { pts: [[-0.05, 0.265, 0.045], [-0.088, 0.325, 0.075], [-0.128, 0.385, 0.125], [-0.165, 0.43, 0.19]], r0: 0.048, paint: 'hair' },
      { pts: [[0.05, 0.265, 0.045], [0.092, 0.322, 0.072], [0.136, 0.376, 0.118], [0.178, 0.415, 0.18]], r0: 0.048, paint: 'hairSheen' },
      { pts: [[-0.024, 0.282, 0.012], [-0.048, 0.355, 0.038], [-0.068, 0.42, 0.08], [-0.075, 0.47, 0.135]], r0: 0.042, paint: 'hairSheen' },
      { pts: [[0.026, 0.282, 0.012], [0.056, 0.352, 0.036], [0.082, 0.412, 0.076], [0.096, 0.458, 0.128]], r0: 0.042, paint: 'hair' },
      { pts: [[0.0, 0.258, 0.082], [0.0, 0.305, 0.14], [0.014, 0.33, 0.215], [0.04, 0.33, 0.3]], r0: 0.052, paint: 'hair' },
      { pts: [[-0.048, 0.252, 0.078], [-0.078, 0.295, 0.13], [-0.1, 0.305, 0.2], [-0.112, 0.29, 0.275]], r0: 0.044, paint: 'hair' },
      { pts: [[0.048, 0.252, 0.078], [0.08, 0.292, 0.128], [0.104, 0.3, 0.196], [0.118, 0.282, 0.268]], r0: 0.044, paint: 'hair' },
    ];
    const crownFlow = { w: (x: number, y: number, z: number) => clamp((z - 0.06) / 0.24, 0, 1), phase: 0.3, amp: 0.05, bias: 0 };
    for (const sp of crown) {
      b.add(
        sweep(sp.pts, {
          steps: 12,
          segs: 6,
          rx: (t) => sp.r0 * (1 - 0.92 * Math.pow(t, 1.6)) + 0.002,
          ry: (t) => sp.r0 * 0.72 * (1 - 0.92 * Math.pow(t, 1.6)) + 0.002,
          face: [1, 0, 0],
        }),
        sp.paint,
        undefined,
        { ink: 0.9, flow: crownFlow },
      );
    }

    // nape + long mane: wide sweeping locks trailing back from the nape (vertex-shader flow)
    const maneSpecs: Array<{ pts: V3[]; r0: number; paint: PK; phase: number; amp: number }> = [
      { pts: [[0.0, 0.16, 0.095], [0.0, 0.1, 0.19], [0.01, 0.02, 0.28], [0.03, -0.06, 0.35], [0.05, -0.11, 0.42]], r0: 0.06, paint: 'hair', phase: 0.1, amp: 0.38 },
      { pts: [[0.065, 0.16, 0.09], [0.09, 0.1, 0.18], [0.12, 0.03, 0.26], [0.15, -0.04, 0.33], [0.175, -0.08, 0.4]], r0: 0.05, paint: 'hairSheen', phase: 1.3, amp: 0.36 },
      { pts: [[-0.065, 0.16, 0.09], [-0.09, 0.1, 0.18], [-0.118, 0.02, 0.26], [-0.145, -0.05, 0.33], [-0.165, -0.09, 0.39]], r0: 0.05, paint: 'hair', phase: 2.5, amp: 0.36 },
      { pts: [[0.03, 0.13, 0.105], [0.045, 0.06, 0.2], [0.065, -0.02, 0.29], [0.09, -0.1, 0.36], [0.11, -0.15, 0.43]], r0: 0.044, paint: 'hair', phase: 3.6, amp: 0.42 },
      { pts: [[-0.03, 0.13, 0.105], [-0.045, 0.06, 0.2], [-0.062, -0.03, 0.28], [-0.085, -0.11, 0.35], [-0.1, -0.16, 0.42]], r0: 0.042, paint: 'hair', phase: 4.6, amp: 0.4 },
    ];
    for (const m of maneSpecs) {
      b.add(
        sweep(m.pts, {
          steps: 16,
          segs: 6,
          rx: (t) => m.r0 * (1 - 0.9 * Math.pow(t, 1.5)) + 0.002,
          ry: (t) => m.r0 * 0.62 * (1 - 0.9 * Math.pow(t, 1.5)) + 0.002,
          face: [1, 0, 0],
        }),
        m.paint,
        undefined,
        {
          ink: 0.88,
          flow: { w: (x, y, z) => clamp((z - 0.1) / 0.25, 0, 1), phase: m.phase, amp: m.amp, bias: 0 },
        },
      );
    }
    // nape tuft filling the gap under the band
    b.add(new THREE.SphereGeometry(0.088, 10, 7), 'hair', matrix(0, 0.118, 0.085, 0, 0, 0, 1.05, 0.95, 0.62));

    return b;
  }

  private upperArmBucket(side: -1 | 1): Bucket {
    const b = new Bucket();
    // deltoid + bicep + elbow
    b.add(new THREE.SphereGeometry(0.086, 12, 8), 'skin', matrix(0, 0.008, 0, 0, 0, 0, 1.0, 0.95, 0.98));
    b.add(
      revolve(
        [
          [0.058, -0.26],
          [0.07, -0.2],
          [0.084, -0.11],
          [0.078, -0.03],
          [0.066, 0.02],
        ],
        {
          segs: 12,
          sz: 0.95,
          deform: (x, y, z) => {
            const back = z > 0 ? 1 + 0.1 * Math.sin(clamp((-y - 0.02) / 0.2, 0, 1) * Math.PI) : 1;
            return [x, y, z * back];
          },
        },
      ),
      'skin',
      undefined,
      { ink: 0.95 },
    );
    b.add(new THREE.SphereGeometry(0.055, 10, 7), 'skin', matrix(0, -0.275, 0.004));

    if (side === 1) {
      // right bicep: cream cloth wrap with two short fluttering tails
      b.add(revolve([[0.083, -0.155], [0.088, -0.13], [0.087, -0.085], [0.08, -0.07]], { segs: 14, sz: 0.98 }), 'wrap', undefined, { ink: 0.85 });
      b.add(new THREE.TorusGeometry(0.085, 0.007, 4, 14), 'wrapShade', matrix(0, -0.118, 0, Math.PI / 2, 0, 0, 1, 0.98, 1));
      b.add(new THREE.TorusGeometry(0.086, 0.007, 4, 14), 'wrapShade', matrix(0, -0.14, 0, Math.PI / 2, 0, 0, 1, 0.98, 1));
      const wrapFlow = { w: (x: number, y: number) => clamp((-0.1 - y) / 0.16, 0, 1), phase: 1.9, amp: 0.2, bias: 0.5 };
      b.add(
        sweep(
          [
            [0.04, -0.1, 0.07],
            [0.07, -0.15, 0.1],
            [0.088, -0.21, 0.13],
            [0.092, -0.26, 0.15],
          ],
          { steps: 8, segs: 6, rx: (t) => 0.022 - 0.01 * t, ry: 0.006, face: [0, 0, 1] },
        ),
        'wrap',
        undefined,
        { flow: wrapFlow, ink: 0.7 },
      );
      b.add(
        sweep(
          [
            [0.03, -0.1, 0.078],
            [0.045, -0.16, 0.115],
            [0.04, -0.215, 0.15],
          ],
          { steps: 8, segs: 6, rx: (t) => 0.02 - 0.01 * t, ry: 0.006, face: [0, 0, 1] },
        ),
        'wrapShade',
        undefined,
        { flow: { ...wrapFlow, phase: 3.1 }, ink: 0.7 },
      );
      // gold arm ring above the elbow
      b.add(new THREE.TorusGeometry(0.062, 0.008, 5, 14), 'gold', matrix(0, -0.215, 0, Math.PI / 2, 0, 0));
    } else {
      // ---- left shoulder: layered lacquer pauldron with gold rims, a crest fin and storm gem
      const tilt = matrix(-0.028, 0.018, 0, 0, 0, -0.26);
      const addP = (geo: THREE.BufferGeometry, paint: PaintSpec, m?: THREE.Matrix4, ink = 1.05) =>
        b.add(geo, paint, m ? tilt.clone().multiply(m) : tilt, { ink });
      // top dome plate
      addP(
        revolve(
          [
            [0.124, -0.026],
            [0.134, 0.014],
            [0.128, 0.062],
            [0.102, 0.1],
            [0.058, 0.124],
            [0.004, 0.132],
          ],
          { segs: 16, sx: 1.1, sz: 1.0 },
        ),
        (x, y) => (y > 0.085 ? P.pauldronLit : P.pauldron),
      );
      // lower lamellar plate, flared outward
      addP(
        revolve(
          [
            [0.122, -0.128],
            [0.136, -0.09],
            [0.138, -0.05],
            [0.126, -0.02],
          ],
          { segs: 16, sx: 1.08, sz: 0.98 },
        ),
        (x, y) => (y < -0.1 ? P.pauldronLit : P.pauldron),
        matrix(0, 0, 0, 0, 0, 0.1),
      );
      // gold rims along the plate edges
      addP(new THREE.TorusGeometry(0.128, 0.009, 5, 18), 'gold', matrix(0, -0.026, 0, Math.PI / 2, 0, 0, 1.1, 1.0, 1), 1.0);
      addP(new THREE.TorusGeometry(0.124, 0.009, 5, 18), 'gold', matrix(0, -0.122, 0, Math.PI / 2, 0, 0, 1.08, 0.98, 1), 1.0);
      // gold crest fin sweeping up and back from the top of the dome
      addP(
        sweep(
          [
            [-0.032, 0.108, -0.062],
            [-0.04, 0.16, -0.02],
            [-0.04, 0.19, 0.04],
            [-0.026, 0.172, 0.118],
          ],
          { steps: 12, segs: 6, rx: (t) => 0.046 - 0.036 * t, ry: 0.01, face: [1, 0, 0] },
        ),
        'goldBright',
        undefined,
        0.9,
      );
      // crimson shoulder cloth peeking under the plates, fluttering behind
      const shFlow = { w: (x: number, y: number, z: number) => clamp((z - 0.02) / 0.16, 0, 1), phase: 2.2, amp: 0.18, bias: 0.4 };
      b.add(
        sweep(
          [
            [-0.02, -0.04, 0.075],
            [-0.035, -0.1, 0.1],
            [-0.04, -0.17, 0.128],
            [-0.04, -0.22, 0.15],
          ],
          { steps: 10, segs: 6, rx: (t) => 0.04 - 0.014 * t, ry: 0.008, face: [0, 0, 1] },
        ),
        'crimson',
        undefined,
        { flow: shFlow, ink: 0.8 },
      );
      // storm gem on the front of the pauldron
      addP(disc(0.03, 0.03, 0.016, 6, 0), 'gold', matrix(-0.062, 0.026, -0.098, 0, 0.5, 0), 0.8);
      addP(disc(0.018, 0.018, 0.02, 6, 0), 'gem', matrix(-0.064, 0.026, -0.104, 0, 0.5, 0), 0.5);
    }
    return b;
  }

  private forearmBucket(side: -1 | 1): Bucket {
    const b = new Bucket();
    // upper forearm muscle
    b.add(revolve([[0.048, -0.11], [0.06, -0.06], [0.06, -0.01], [0.05, 0.02]], { segs: 12, sz: 0.95 }), 'skin', undefined, { ink: 0.9 });
    b.add(new THREE.SphereGeometry(0.054, 10, 7), 'skin', matrix(0, -0.02, -0.008, 0, 0, 0, 0.94, 1.1, 0.9));

    if (side === -1) {
      // ---- left (storm) forearm: black wrap sleeve with emissive lightning inlays, beads, fingerless glove
      b.add(
        revolve(
          [
            [0.044, -0.265],
            [0.05, -0.2],
            [0.056, -0.12],
            [0.06, -0.065],
          ],
          { segs: 14, sz: 0.96, deform: (x, y, z, ang) => { const k = 1 + 0.025 * Math.sin(ang * 4 + y * 34); return [x * k, y, z * k]; } },
        ),
        'giDark',
        undefined,
        { ink: 0.95 },
      );
      // crimson cuff ring + gold wrist ring
      b.add(new THREE.TorusGeometry(0.059, 0.011, 5, 16), 'crimson', matrix(0, -0.072, 0, Math.PI / 2, 0, 0, 1, 0.96, 1));
      b.add(new THREE.TorusGeometry(0.046, 0.008, 5, 16), 'gold', matrix(0, -0.256, 0, Math.PI / 2, 0, 0, 1, 0.96, 1));

      // lightning inlays wrapped around the sleeve (outer + back faces)
      const boltA: V2[] = [
        [0.0, 0.0], [-0.026, 0.052], [-0.004, 0.052], [-0.03, 0.112], [0.03, 0.044], [0.004, 0.044], [0.024, 0.0],
      ];
      const sleeveR = (y: number) => lerp(0.05, 0.058, clamp((y + 0.265) / 0.2, 0, 1));
      const boltG = prism(boltA, 0.012, 0);
      const placeBolt = (g: THREE.BufferGeometry, ang: number, y: number, sc = 1) =>
        wrapTube(g.clone(), sleeveR, 0, 0, ang, 0.004).applyMatrix4(matrix(0, y, 0, 0, 0, 0, sc, sc, sc));
      b.add(placeBolt(boltG, -Math.PI * 0.28, -0.15, 1.08), 'bolt', undefined, { ink: 0.3 });
      b.add(placeBolt(mirrorX(boltG), -Math.PI * 0.7, -0.16, 1.0), 'bolt', undefined, { ink: 0.3 });
      b.add(placeBolt(boltG, -Math.PI * 0.46, -0.235, 0.66), 'boltDeep', undefined, { ink: 0.2 });
      b.add(new THREE.TorusGeometry(0.0475, 0.0055, 4, 16), 'boltDeep', matrix(0, -0.243, 0, Math.PI / 2, 0, 0, 1, 0.96, 1), { ink: 0.2 });
      // gold storm-ring on the back of the sleeve
      b.add(wrapTube(prism([[-0.03, -0.012], [0.03, -0.012], [0.03, 0.012], [-0.03, 0.012]], 0.01, 0), sleeveR, 0, 0, -Math.PI * 0.3, 0.004).applyMatrix4(matrix(0, -0.105, 0)), 'gold', undefined, { ink: 0.4 });

      // prayer beads around the wrist
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        b.add(
          new THREE.SphereGeometry(0.0145, 7, 5),
          i % 3 === 0 ? 'beadGold' : 'bead',
          matrix(Math.cos(a) * 0.054, -0.226, Math.sin(a) * 0.052),
          { ink: 0.75 },
        );
      }
      b.add(new THREE.SphereGeometry(0.017, 7, 5), 'beadGold', matrix(0.024, -0.262, -0.05), { ink: 0.75 });
      b.add(new THREE.CylinderGeometry(0.006, 0.005, 0.036, 5), 'crimson', matrix(0.024, -0.285, -0.052), { ink: 0.6 });

      // fingerless glove + exposed fingers
      b.add(new THREE.CylinderGeometry(0.047, 0.044, 0.036, 12), 'glove', matrix(0, -0.285, 0));
      b.add(new THREE.SphereGeometry(0.048, 12, 8), 'glove', matrix(0, -0.325, -0.004, 0, 0, 0, 0.86, 1.08, 0.78));
      b.add(new THREE.BoxGeometry(0.066, 0.03, 0.05), 'glovePlate', matrix(0, -0.35, 0.014, -0.15, 0, 0));
      // glowing knuckle bar
      b.add(new THREE.BoxGeometry(0.058, 0.011, 0.012), 'bolt', matrix(0, -0.352, 0.036, -0.15, 0, 0), { ink: 0.25 });
      // fingers (curled slightly, thumb forward)
      b.add(new THREE.BoxGeometry(0.019, 0.058, 0.032), 'skin', matrix(-0.023, -0.39, -0.008, -0.35, 0, 0), { ink: 0.6 });
      b.add(new THREE.BoxGeometry(0.02, 0.062, 0.034), 'skin', matrix(0.0, -0.395, -0.01, -0.4, 0, 0), { ink: 0.6 });
      b.add(new THREE.BoxGeometry(0.019, 0.056, 0.032), 'skin', matrix(0.023, -0.388, -0.006, -0.35, 0, 0), { ink: 0.6 });
      b.add(new THREE.BoxGeometry(0.02, 0.05, 0.032), 'glove', matrix(-0.046, -0.345, -0.016, -0.3, 0, 0.3), { ink: 0.6 });
      b.add(new THREE.BoxGeometry(0.02, 0.05, 0.03), 'skin', matrix(-0.052, -0.378, -0.022, -0.4, 0, 0.25), { ink: 0.55 });
      // lightning chevron on the back of the hand
      b.add(flatStroke([[-0.026, -0.318], [0.0, -0.334], [0.026, -0.318], [0.022, -0.328], [0.0, -0.342], [-0.022, -0.328]], 0.006, 0.01), 'bolt', matrix(0, 0, 0.038, 0, 0, 0), { ink: 0.2 });
    } else {
      // ---- right (weapon) forearm: cream bandage wraps + gold wrist plate + fingerless glove
      const wrapR = (y: number) => lerp(0.045, 0.059, clamp((y + 0.26) / 0.2, 0, 1));
      const bands: Array<[number, number, number, PK]> = [
        [-0.068, -0.128, 0.0575, 'wrap'],
        [-0.118, -0.178, 0.0545, 'wrapShade'],
        [-0.168, -0.228, 0.051, 'wrap'],
        [-0.218, -0.264, 0.0465, 'wrapShade'],
      ];
      for (const [y0, y1, r, paint] of bands) {
        b.add(
          revolve(
            [
              [r - 0.002, y1],
              [r + 0.002, (y0 + y1) / 2],
              [r, y0],
            ],
            { segs: 14, sz: 0.96, deform: (x, y, z) => [x, y + x * 0.22, z] },
          ),
          paint,
          undefined,
          { ink: 0.82 },
        );
      }
      // gold wrist guard plate on the outer side
      b.add(wrapTube(prism([[-0.032, -0.04], [0.032, -0.04], [0.038, 0.04], [-0.038, 0.04]], 0.014, 0), wrapR, 0, 0, Math.PI * 0.5, 0.006).applyMatrix4(matrix(0, -0.175, 0)), 'gold', undefined, { ink: 0.55 });
      b.add(wrapTube(disc(0.012, 0.012, 0.014, 6, 0), wrapR, 0, 0, Math.PI * 0.5, 0.016).applyMatrix4(matrix(0, -0.175, 0)), 'gem', undefined, { ink: 0.25 });

      // fingerless glove
      b.add(new THREE.CylinderGeometry(0.047, 0.044, 0.036, 12), 'glove', matrix(0, -0.285, 0));
      b.add(new THREE.SphereGeometry(0.048, 12, 8), 'glove', matrix(0, -0.325, -0.004, 0, 0, 0, 0.86, 1.08, 0.78));
      b.add(new THREE.BoxGeometry(0.066, 0.03, 0.05), 'glovePlate', matrix(0, -0.35, 0.014, -0.15, 0, 0));
      b.add(new THREE.BoxGeometry(0.058, 0.008, 0.01), 'gold', matrix(0, -0.352, 0.038, -0.15, 0, 0), { ink: 0.3 });
      b.add(new THREE.BoxGeometry(0.019, 0.058, 0.032), 'skin', matrix(-0.023, -0.39, -0.008, -0.35, 0, 0), { ink: 0.6 });
      b.add(new THREE.BoxGeometry(0.02, 0.062, 0.034), 'skin', matrix(0.0, -0.395, -0.01, -0.4, 0, 0), { ink: 0.6 });
      b.add(new THREE.BoxGeometry(0.019, 0.056, 0.032), 'skin', matrix(0.023, -0.388, -0.006, -0.35, 0, 0), { ink: 0.6 });
      b.add(new THREE.BoxGeometry(0.02, 0.05, 0.032), 'glove', matrix(-0.046, -0.345, -0.016, -0.3, 0, 0.3), { ink: 0.6 });
      b.add(new THREE.BoxGeometry(0.02, 0.05, 0.03), 'skin', matrix(-0.052, -0.378, -0.022, -0.4, 0, 0.25), { ink: 0.55 });
    }
    return b;
  }

  private thighBucket(side: -1 | 1): Bucket {
    const b = new Bucket();
    // baggy hakama trouser leg with fold ridges
    b.add(
      revolve(
        [
          [0.098, -0.48],
          [0.11, -0.41],
          [0.124, -0.3],
          [0.136, -0.18],
          [0.142, -0.06],
          [0.126, 0.03],
        ],
        {
          segs: 16,
          sz: 0.96,
          deform: (x, y, z, ang) => {
            const k = 1 + 0.04 * Math.sin(ang * 3 + y * 17 + side * 1.3) * clamp((0.03 - y) / 0.1, 0, 1) * clamp((y + 0.48) / 0.1, 0, 1);
            return [x * k, y, z * k];
          },
        },
      ),
      (x, y) => (y > -0.12 ? P.trouserLit : P.trouser),
      undefined,
      { ink: 1.05 },
    );
    // crimson side stripe down the outer seam
    const sx = side * 0.139;
    b.add(
      sweep(
        [
          [sx, 0.0, 0.0],
          [sx * 0.99, -0.14, 0.005],
          [sx * 0.94, -0.3, 0.004],
          [sx * 0.86, -0.42, 0.0],
        ],
        { steps: 8, segs: 6, rx: 0.016, ry: 0.008, face: [side, 0, 0] },
      ),
      'crimson',
      undefined,
      { ink: 0.45 },
    );
    return b;
  }

  private shinBucket(): Bucket {
    const b = new Bucket();
    // trouser blouse gathered at the knee + crimson tie
    b.add(
      revolve(
        [
          [0.074, -0.17],
          [0.094, -0.125],
          [0.108, -0.065],
          [0.106, -0.01],
          [0.098, 0.025],
        ],
        {
          segs: 16,
          sz: 0.98,
          deform: (x, y, z, ang) => {
            const k = 1 + 0.05 * Math.sin(ang * 4 + y * 26) * clamp((-y) / 0.12, 0, 1);
            return [x * k, y, z * k];
          },
        },
      ),
      'trouser',
      undefined,
      { ink: 1.05 },
    );
    b.add(new THREE.TorusGeometry(0.076, 0.012, 5, 16), 'crimson', matrix(0, -0.163, 0, Math.PI / 2, 0, 0, 1, 1.0, 1));
    b.add(new THREE.TorusGeometry(0.078, 0.005, 4, 16), 'gold', matrix(0, -0.153, 0, Math.PI / 2, 0, 0, 1, 1.0, 1));

    // shin: dark cloth + lacquer front plate with gold top edge
    b.add(revolve([[0.058, -0.3], [0.064, -0.25], [0.07, -0.17], [0.068, -0.14]], { segs: 14, sz: 0.96 }), 'giDark', undefined, { ink: 0.95 });
    b.add(
      wrapTube(
        prism([[-0.044, -0.275], [0.044, -0.275], [0.05, -0.18], [0.03, -0.156], [-0.03, -0.156], [-0.05, -0.18]], 0.016, 0),
        (y) => lerp(0.062, 0.07, clamp((y + 0.3) / 0.14, 0, 1)),
        0, 0, Math.PI, 0.004,
      ),
      (x, y) => (y > -0.172 ? P.gold : P.pauldronLit),
      undefined,
      { ink: 0.75 },
    );

    // chunky boot: cuff, shaft, gold buckle strap, laces, instep, gold toe cap, thick sole
    b.add(revolve([[0.068, -0.32], [0.076, -0.3], [0.078, -0.27], [0.07, -0.255]], { segs: 14, sz: 1.04 }), 'bootDark', undefined, { ink: 0.95 });
    b.add(revolve([[0.068, -0.43], [0.072, -0.38], [0.076, -0.32]], { segs: 14, sz: 1.06 }), 'boot', undefined, { ink: 1.0 });
    b.add(new THREE.TorusGeometry(0.076, 0.011, 5, 16), 'gold', matrix(0, -0.34, 0, Math.PI / 2, 0, 0, 1, 1.06, 1), { ink: 0.7 });
    b.add(new THREE.BoxGeometry(0.028, 0.03, 0.022), 'goldBright', matrix(0.07, -0.34, -0.02), { ink: 0.55 });
    for (let i = 0; i < 3; i++) {
      const y = -0.366 - i * 0.024;
      b.add(new THREE.BoxGeometry(0.046, 0.009, 0.012), 'lace', matrix(0, y, -0.074, 0, 0, 0.55), { ink: 0.3 });
      b.add(new THREE.BoxGeometry(0.046, 0.009, 0.012), 'lace', matrix(0, y, -0.074, 0, 0, -0.55), { ink: 0.3 });
    }
    // foot: instep + heel + gold toe cap + thick sole
    b.add(new THREE.SphereGeometry(0.07, 12, 8), 'boot', matrix(0, -0.455, -0.05, 0, 0, 0, 0.92, 0.62, 1.72));
    b.add(new THREE.SphereGeometry(0.064, 12, 8), 'bootDark', matrix(0, -0.452, 0.05, 0, 0, 0, 0.9, 0.66, 0.8));
    b.add(new THREE.SphereGeometry(0.054, 12, 8), 'gold', matrix(0, -0.468, -0.172, 0, 0, 0, 0.92, 0.48, 0.56));
    b.add(new THREE.TorusGeometry(0.072, 0.009, 5, 16), 'crimson', matrix(0, -0.262, 0, Math.PI / 2, 0, 0, 1, 1.04, 1), { ink: 0.6 });
    b.add(new THREE.TorusGeometry(0.056, 0.008, 4, 14), 'gold', matrix(0, -0.455, -0.128, Math.PI / 2, 0, 0, 0.96, 0.68, 1), { ink: 0.5 });
    b.add(prism([[-0.06, 0.11], [0.06, 0.11], [0.064, -0.1], [0.04, -0.135], [-0.04, -0.135], [-0.064, -0.1]], 0.032, 0), 'sole', matrix(0, -0.494, -0.028, Math.PI / 2, 0, 0), { ink: 0.85 });
    return b;
  }

  private weaponBucket(id: WeaponId): Bucket {
    const b = new Bucket();
    if (id === 'pulse') {
      // Sumi Repeater — lacquer auto rifle with wood furniture, brass drum and cyan energy cells
      b.add(new THREE.BoxGeometry(0.07, 0.34, 0.092), 'iron', matrix(0, -0.14, 0));
      b.add(new THREE.BoxGeometry(0.048, 0.24, 0.03), 'ironDark', matrix(0, -0.16, 0.058));
      b.add(revolve([[0.02, -0.58], [0.024, -0.52], [0.03, -0.36], [0.034, -0.3]], { segs: 10 }), 'ironDark', matrix(0, 0, 0.004));
      b.add(revolve([[0.036, -0.5], [0.04, -0.44], [0.04, -0.36], [0.034, -0.32]], { segs: 10 }), 'iron', matrix(0, 0, 0.004));
      for (let i = 0; i < 3; i++) b.add(new THREE.BoxGeometry(0.086, 0.016, 0.03), 'ironDark', matrix(0, -0.36 - i * 0.045, 0.004), { ink: 0.6 });
      b.add(new THREE.CylinderGeometry(0.045, 0.045, 0.055, 12), 'brass', matrix(0, -0.185, 0.006, 0, 0, Math.PI / 2), { ink: 0.8 });
      b.add(new THREE.CylinderGeometry(0.02, 0.02, 0.062, 8), 'ironDark', matrix(0, -0.185, 0.006, 0, 0, Math.PI / 2), { ink: 0.5 });
      b.add(new THREE.BoxGeometry(0.058, 0.19, 0.085), 'wood', matrix(0, 0.055, 0.024, 0.12, 0, 0));
      b.add(new THREE.BoxGeometry(0.064, 0.05, 0.03), 'woodDark', matrix(0, 0.13, 0.046, 0.12, 0, 0), { ink: 0.8 });
      b.add(new THREE.BoxGeometry(0.018, 0.05, 0.03), 'ironDark', matrix(0, -0.05, -0.058, 0.2, 0, 0), { ink: 0.6 });
      // cyan energy cell strips on both sides + top sight
      b.add(new THREE.BoxGeometry(0.012, 0.14, 0.026), 'tealGlow', matrix(0.038, -0.16, 0.0), { ink: 0.3 });
      b.add(new THREE.BoxGeometry(0.012, 0.14, 0.026), 'tealGlow', matrix(-0.038, -0.16, 0.0), { ink: 0.3 });
      b.add(new THREE.BoxGeometry(0.016, 0.03, 0.05), 'brass', matrix(0, -0.285, 0.004), { ink: 0.5 });
      b.add(new THREE.BoxGeometry(0.02, 0.028, 0.03), 'ironDark', matrix(0, -0.31, 0.056), { ink: 0.5 });
      // crimson sling cord
      b.add(sweep([[0.03, 0.02, 0.04], [0.046, -0.08, 0.075], [0.04, -0.2, 0.08], [0.03, -0.3, 0.06]], { steps: 8, segs: 4, rx: 0.008, ry: 0.006, face: [1, 0, 0] }), 'crimson', undefined, { ink: 0.5 });
    } else if (id === 'breacher') {
      // Tanegashima break-action shotgun — wood stock, long iron barrel, brass bands, ember sight
      b.add(new THREE.BoxGeometry(0.066, 0.3, 0.088), 'wood', matrix(0, -0.04, 0.012, 0.1, 0, 0));
      b.add(new THREE.BoxGeometry(0.06, 0.1, 0.09), 'woodDark', matrix(0, 0.13, 0.036, 0.28, 0, 0));
      b.add(revolve([[0.03, -0.62], [0.034, -0.5], [0.038, -0.2], [0.042, -0.14]], { segs: 10 }), 'ironDark', matrix(0, 0, 0.006));
      b.add(revolve([[0.04, -0.24], [0.044, -0.2], [0.044, -0.16]], { segs: 10 }), 'brass', matrix(0, 0, 0.006));
      b.add(new THREE.TorusGeometry(0.036, 0.008, 5, 12), 'brass', matrix(0, -0.52, 0.006, Math.PI / 2, 0, 0));
      b.add(new THREE.TorusGeometry(0.036, 0.008, 5, 12), 'brass', matrix(0, -0.36, 0.006, Math.PI / 2, 0, 0));
      b.add(new THREE.BoxGeometry(0.074, 0.04, 0.096), 'iron', matrix(0, -0.095, 0.004));
      b.add(new THREE.BoxGeometry(0.03, 0.03, 0.04), 'gold', matrix(0, -0.11, 0.06), { ink: 0.6 });
      b.add(new THREE.BoxGeometry(0.02, 0.04, 0.02), 'ember', matrix(0, -0.17, 0.05), { ink: 0.3 });
      b.add(sweep([[0.0, -0.02, 0.055], [0.0, -0.07, 0.06], [0.0, -0.12, 0.05]], { steps: 5, segs: 4, rx: 0.014, ry: 0.02, face: [0, 0, 1] }), 'iron', undefined, { ink: 0.6 });
    } else if (id === 'rail') {
      // Hankyū Greatbow — tall asymmetric bow with steel string and brass grip
      b.add(sweep([[0, 0.34, 0.03], [0.004, 0.16, 0.075], [0.008, 0.0, 0.085], [-0.004, -0.18, 0.075], [0, -0.4, 0.03], [0.004, -0.56, -0.02]], { steps: 22, segs: 6, rx: (t) => 0.024 - 0.01 * Math.abs(t - 0.45), ry: 0.014, face: [1, 0, 0] }), 'wood', undefined, { ink: 0.95 });
      b.add(sweep([[0.006, 0.25, 0.052], [0.012, 0.09, 0.09], [0.012, -0.1, 0.086], [0.004, -0.3, 0.05]], { steps: 14, segs: 4, rx: 0.006, ry: 0.004, face: [1, 0, 0] }), 'steel', undefined, { ink: 0.35 });
      b.add(new THREE.CylinderGeometry(0.026, 0.026, 0.16, 10), 'woodDark', matrix(0, 0.0, 0.088));
      b.add(new THREE.TorusGeometry(0.027, 0.008, 5, 12), 'brass', matrix(0, 0.06, 0.088, Math.PI / 2, 0, 0));
      b.add(new THREE.TorusGeometry(0.027, 0.008, 5, 12), 'brass', matrix(0, -0.06, 0.088, Math.PI / 2, 0, 0));
      b.add(new THREE.BoxGeometry(0.016, 0.04, 0.05), 'goldBright', matrix(0, 0.34, 0.03), { ink: 0.6 });
      b.add(new THREE.BoxGeometry(0.016, 0.04, 0.05), 'goldBright', matrix(0, -0.56, -0.02), { ink: 0.6 });
      b.add(new THREE.CylinderGeometry(0.012, 0.004, 0.5, 6), 'steel', matrix(0, 0.0, -0.06, 0, 0, 0.02), { ink: 0.45 });
    } else {
      // Wakizashi — dark lacquer grip, gold guard, steel blade with brass edge
      b.add(new THREE.BoxGeometry(0.04, 0.2, 0.05), 'ironDark', matrix(0, -0.02, 0));
      for (let i = 0; i < 3; i++) b.add(new THREE.BoxGeometry(0.046, 0.016, 0.054), 'crimson', matrix(0, 0.04 - i * 0.05, 0), { ink: 0.6 });
      b.add(new THREE.BoxGeometry(0.09, 0.024, 0.1), 'gold', matrix(0, -0.125, 0));
      b.add(new THREE.CylinderGeometry(0.02, 0.02, 0.026, 8), 'goldBright', matrix(0, -0.125, 0.0, 0, 0, Math.PI / 2), { ink: 0.6 });
      b.add(sweep([[0, -0.15, 0.0], [0.008, -0.3, 0.004], [0.004, -0.46, 0.004], [-0.008, -0.62, 0.0], [-0.022, -0.76, -0.012]], { steps: 16, segs: 6, rx: (t) => 0.034 - 0.014 * t, ry: 0.007, face: [0, 0, 1] }), 'steel', undefined, { ink: 0.85 });
      b.add(sweep([[0, -0.16, -0.008], [0.006, -0.3, -0.004], [0.002, -0.46, -0.004], [-0.01, -0.62, -0.008], [-0.024, -0.76, -0.018]], { steps: 14, segs: 4, rx: 0.006, ry: 0.004, face: [0, 0, 1] }), 'goldBright', undefined, { ink: 0.3 });
      b.add(new THREE.BoxGeometry(0.03, 0.045, 0.03), 'brass', matrix(0, -0.165, 0));
      b.add(new THREE.CylinderGeometry(0.008, 0.008, 0.12, 5), 'crimson', matrix(0.02, 0.1, 0.02, 0.2, 0, -0.1), { ink: 0.5 });
    }
    return b;
  }

  // ---- public API (same surface as Avatar)

  setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  get visible(): boolean {
    return this.root.visible;
  }

  setWeapon(id: WeaponId): void {
    this.weapon = id;
    for (const key of Object.keys(this.weapons) as WeaponId[]) this.weapons[key].visible = key === id;
  }

  setElement(id: ElementId | null): void {
    this.element = id;
    if (id) {
      const g = ELEMENTS[id].glow;
      this.glowBase.setRGB(g[0], g[1], g[2]);
    }
  }

  /** Recoil / blade-swing kick, 0..1.5. */
  kick(strength = 1): void {
    this.kickAmt = Math.min(1.5, this.kickAmt + strength);
    this.clothKick = Math.min(1.2, this.clothKick + strength * 0.5);
  }

  /** Start the one-handed cast pose. */
  cast(element: ElementId, duration = 0.3): void {
    this.element = element;
    const g = ELEMENTS[element].glow;
    this.glowBase.setRGB(g[0], g[1], g[2]);
    this.castT = Math.max(this.castT, duration);
    this.clothKick = Math.min(1.2, this.clothKick + 0.45);
  }

  /** Host forearm so the blade rig can ride its palm FX on the rendered arm. */
  get leftFore(): THREE.Group {
    return this.foreL;
  }

  /** Host weapon forearm for mounts (e.g. the animated wakizashi wrist). */
  attachRightFore(obj: THREE.Object3D): void {
    this.foreR.add(obj);
  }

  /** Detach the decorative weapon meshes so a visible weapon rig can be driven instead. */
  detachWeapons(): void {
    for (const key of Object.keys(this.weapons) as WeaponId[]) this.foreR.remove(this.weapons[key]);
  }

  /** Impact-frame silhouette pulse fed from the gun rig (1 = white-hot, 0.65 = ink). */
  setImpact(impact: number): void {
    const u = this.batchMat.uniforms;
    const on = u.uImpact as { value: number };
    const col = u.uImpactColor.value as THREE.Color;
    const rim = u.uImpactRim as { value: number };
    if (impact >= 0.9) {
      on.value = 1;
      col.setRGB(3.6, 3.2, 2.7);
      rim.value = 0;
    } else if (impact > 0.3) {
      on.value = 1;
      col.setRGB(0.012, 0.014, 0.026);
      rim.value = 1.8;
    } else {
      on.value = 0;
    }
  }

  /** Keep the halftone cell size constant in screen fraction across resolutions. */
  setViewport(heightPx: number): void {
    const size = clamp((5.5 * heightPx) / 720, 3, 12);
    (this.batchMat.uniforms.uDotSize as { value: number }).value = size;
  }

  /** Apply quality tier rules: ink outlines, shadows and halftone detail follow the profile. */
  setQuality(q: QualitySettings): void {
    for (const hull of this.outlineMeshes) hull.visible = q.outlines;
    (this.batchMat.uniforms.uDetail as { value: number }).value = q.name === 'turbo' ? 0 : 1;
    const shadows = q.enemyShadows && q.shadow > 0;
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      if (m.userData.inkOutline) return;
      m.castShadow = shadows;
      m.receiveShadow = false;
    });
  }

  leftHandWorld(out: THREE.Vector3): THREE.Vector3 {
    return this.leftHand.getWorldPosition(out);
  }

  muzzleWorld(out: THREE.Vector3): THREE.Vector3 {
    return this.muzzle.getWorldPosition(out);
  }

  /** Chest-height ray anchor for elemental cast origins. */
  castOrigin(out: THREE.Vector3): THREE.Vector3 {
    return out.set(this.root.position.x, this.root.position.y + 1.3, this.root.position.z);
  }

  update(dt: number, s: AvatarUpdate): void {
    this.applyPose(dt, s);
  }

  private applyPose(dt: number, s: AvatarUpdate): void {
    const step = Math.max(0, dt);
    const moving = clamp(s.move, 0, 1.4);
    this.moveT = damp(this.moveT, moving, 12, step);
    this.sprintT = damp(this.sprintT, clamp(s.sprint, 0, 1), 10, step);
    this.aimT = damp(this.aimT, clamp(s.aiming, 0, 1), 14, step);
    this.airT = damp(this.airT, s.onGround ? 0 : 1, 12, step);
    this.kickAmt = damp(this.kickAmt, 0, 11, step);
    this.castT = Math.max(0, this.castT - step);
    this.chargeT = damp(this.chargeT, s.charging ? 1 : 0, 14, step);
    this.clothKick = damp(this.clothKick, 0, 6.5, step);
    const castTarget = this.castT > 0 || s.charging ? 1 : 0;
    this.castBlend = damp(this.castBlend, castTarget, 18, step);

    const amp = clamp(this.moveT, 0, 1.2) * (1 - this.airT * 0.85);
    if (s.onGround && amp > 0.02) {
      this.phase += step * (4.6 + 6.2 * Math.min(moving, 1.4) + this.sprintT * 2.4);
    }
    const walk = walkCycle(this.phase, amp, this.sprintT, this.walk);
    const br = breathe(s.time, this.breath);

    // body bob + breathing
    this.body.position.y = walk.bob * (1 - this.airT);
    this.spine.position.y = HIP_Y + br.chest * 0.45;
    this.spine.rotation.x = walk.lean + this.aimT * 0.035 - this.kickAmt * 0.028;
    this.spine.rotation.y = walk.twist * (1 - this.aimT * 0.7) - this.castBlend * 0.16;
    this.spine.rotation.z = Math.sin(this.phase) * 0.02 * amp;

    // head: stays level, looks where the aim goes
    this.head.rotation.x = -walk.lean * 0.55 - this.aimT * 0.03 + br.head;
    this.head.rotation.y = -this.spine.rotation.y * 0.6;

    // cloth + hair flow uniforms (one shared Vector3 feeds both the cel and ink shaders)
    const speed = clamp(this.moveT, 0, 1.4);
    const drag = speed * 0.34 + this.sprintT * 0.44;
    const flutter = 0.15 + speed * 0.24 + this.sprintT * 0.3 + this.clothKick * 0.5;
    const lift = speed * 0.1 + this.sprintT * 0.18 + this.airT * 0.32 - clamp(s.velY, -8, 8) * 0.05 + this.clothKick * 0.25;
    this.wind.set(flutter, drag, lift);
    this.timeU.value = s.time;

    // legs: walk/run swing; tuck in the air
    const stride = Math.min(1, amp);
    const hipL = walk.legSwing;
    const hipR = -walk.legSwing;
    const kneeL = -Math.max(0, Math.sin(this.phase + Math.PI * 0.5)) * 0.85 * stride;
    const kneeR = -Math.max(0, Math.sin(this.phase - Math.PI * 0.5)) * 0.85 * stride;
    const rising = clamp(s.velY / 6, -1, 1);
    const air = this.airT;
    this.legL.rotation.x = lerp(hipL, 0.42 + rising * 0.18, air);
    this.legR.rotation.x = lerp(hipR, -0.22 + rising * 0.12, air);
    this.shinL.rotation.x = lerp(kneeL, -0.9 - Math.max(0, -rising) * 0.2, air);
    this.shinR.rotation.x = lerp(kneeR, -0.6, air);

    // right arm: weapon hand, follows sprint / aim / recoil
    const [wUpper, wFore] = weaponArmPose(this.sprintT, this.aimT, this.kickAmt);
    this.armR.rotation.x = wUpper + walk.armSwing * 0.22 + air * 0.22;
    this.armR.rotation.z = 0.13;
    this.armR.rotation.y = -0.1;
    this.foreR.rotation.x = wFore;
    this.foreR.rotation.z = 0.05;

    // left arm: idle swing, raise into the cast / channel pose
    const [cUpper, cFore] = castArmPose(this.castBlend, s.charging ? 1 : 0, s.time);
    const idleUpper = 0.07 + walk.armSwing * 0.7 + air * 0.35;
    const idleFore = 0.24 + Math.max(0, -walk.armSwing) * 0.4;
    this.armL.rotation.x = lerp(idleUpper, cUpper, this.castBlend);
    this.armL.rotation.z = lerp(-0.16, -0.24, this.castBlend);
    this.armL.rotation.y = 0.08 * this.castBlend;
    this.foreL.rotation.x = lerp(idleFore, cFore, this.castBlend);
    this.foreL.rotation.z = 0;

    // cast glow on the left palm, or a faint lightning-blue idle crackle when not casting
    const casting = this.castBlend > 0.02 && this.element !== null;
    if (casting) {
      const pulse = 0.55 + 0.25 * Math.sin(s.time * 13);
      this.glowMat.color.copy(this.glowBase);
      this.glowMat.opacity = this.castBlend * (0.5 + pulse * 0.45);
      const scale = (0.34 + this.chargeT * 0.16 + this.castBlend * 0.1) * (0.9 + 0.1 * Math.sin(s.time * 17));
      this.glow.scale.setScalar(scale);
      this.glow.visible = true;
    } else {
      const flicker = 0.5 + 0.3 * Math.sin(s.time * 11) + 0.2 * Math.sin(s.time * 23 + 1.3);
      this.glowMat.color.setRGB(BOLT_GLOW[0], BOLT_GLOW[1], BOLT_GLOW[2]);
      this.glowMat.opacity = 0.16 + 0.14 * Math.max(0, flicker);
      this.glow.scale.setScalar(0.2 + 0.035 * Math.sin(s.time * 19));
      this.glow.visible = true;
    }
    const sparkFlicker = 0.55 + 0.3 * Math.sin(s.time * 12.5 + 0.9) + 0.2 * Math.sin(s.time * 21.5);
    this.sparkMat.opacity = 0.2 + 0.18 * Math.max(0, sparkFlicker);
    this.spark.scale.setScalar(0.22 + 0.04 * Math.sin(s.time * 17.5 + 0.4));
  }
}

/** Blend two paints (for dip-dye gradients on cloth). */
function lerpPaint(a: Paint, b: Paint, t: number): Paint {
  const k = clamp(t, 0, 1);
  const ca = colOf(a.color);
  const cb = colOf(b.color);
  const r = lerp(ca.r, cb.r, k);
  const g = lerp(ca.g, cb.g, k);
  const bl = lerp(ca.b, cb.b, k);
  // convert linear rgb back to sRGB hex so colOf() can cache it
  const toS = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
  const hex = (Math.round(clamp(toS(r), 0, 1) * 255) << 16) | (Math.round(clamp(toS(g), 0, 1) * 255) << 8) | Math.round(clamp(toS(bl), 0, 1) * 255);
  return {
    color: hex,
    shadowMix: lerp(a.shadowMix ?? 0.46, b.shadowMix ?? 0.46, k),
    shadowDarken: lerp(a.shadowDarken ?? 0.62, b.shadowDarken ?? 0.62, k),
    rim: lerp(a.rim ?? 0.4, b.rim ?? 0.4, k),
    hatch: lerp(a.hatch ?? 0.3, b.hatch ?? 0.3, k),
  };
}

export { LookV1 as Avatar };
