/**
 * wind-v3 — "Vacuum Ink"
 *
 * An experimental animation language for the WIND kit. Wind is drawn as an
 * *absence* of air: a screen-space refraction lens pinches the world into a
 * hole, marks it with a bright rim + spiral filaments, then snaps and throws
 * torn ink-brush ribbons, ground shock rings and an anime impact frame out.
 *
 * Self-contained: Three.js + one offscreen render target. No game imports, no
 * runtime asset fetches, no new npm dependencies.
 *
 * Public API:
 *   const fx = new WindV3Fx();
 *   scene.add(fx.group);                       // also draws into world scene
 *   fx.play(slot, { origin, dir, target });    // 0 = Air Bite, 1 = Collapse Well, 2 = Vacuum Collapse
 *   fx.update(dt, camera);                     // advance + rebuild ribbon/particle buffers
 *   fx.render(renderer, worldScene, camera);   // world -> RT -> refraction/bloom/impact pass -> canvas
 *   fx.stats();                                // { drawCalls, triangles }
 *   fx.shake, fx.fovKick                       // 0..1 values a camera rig can consume
 */
import * as THREE from 'three';

const TAU = Math.PI * 2;
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const seg = (t: number, a: number, b: number) => clamp((t - a) / (b - a), 0, 1);
const easeOut = (x: number) => 1 - Math.pow(1 - x, 3);
const easeOut5 = (x: number) => 1 - Math.pow(1 - x, 5);
const easeIn = (x: number) => x * x * x;
const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const mix = (a: number, b: number, x: number) => a + (b - a) * x;

/** window: 0 before a, ramps to 1 at peak, back to 0 at c */
const bump = (t: number, a: number, peak: number, c: number) =>
  t <= peak ? seg(t, a, peak) : 1 - seg(t, peak, c);

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let r = Math.imul(s ^ (s >>> 15), 1 | s);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

// ----------------------------------------------------------------------------- GLSL

const GLSL_NOISE = /* glsl */ `
float hash21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise2(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i), b = hash21(i + vec2(1.0, 0.0)), c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm2(vec2 p){
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * vnoise2(p); p = p * 2.03 + vec2(17.1, 9.2); a *= 0.5; }
  return s;
}
float hash31(vec3 p){ p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vnoise3(vec3 x){
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash31(i), hash31(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(hash31(i + vec3(0.0, 1.0, 0.0)), hash31(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(hash31(i + vec3(0.0, 0.0, 1.0)), hash31(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(hash31(i + vec3(0.0, 1.0, 1.0)), hash31(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z);
}
float fbm3(vec3 p){
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 3; i++) { s += a * vnoise3(p); p = p * 2.02 + vec3(11.3, 7.7, 3.1); a *= 0.5; }
  return s;
}
`;

const RIBBON_VS = /* glsl */ `
precision highp float;
attribute vec2 aUV;
attribute float aSeed;
attribute float aAlpha;
varying vec2 vUV;
varying float vSeed;
varying float vAlpha;
void main() {
  vUV = aUV;
  vSeed = aSeed;
  vAlpha = aAlpha;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const RIBBON_FS = /* glsl */ `
precision highp float;
uniform float uTime;
uniform vec3 uColorA;
uniform vec3 uColorB;
varying vec2 vUV;
varying float vSeed;
varying float vAlpha;
${GLSL_NOISE}
void main() {
  if (vAlpha < 0.004) discard;
  float v = vUV.x;          // -1..1 across the strand
  float u = vUV.y;          // 0..1 along
  float edge = 1.0 - abs(v);
  // dry-brush hairs: noise runs fast along the length, fine across the width
  vec2 q = vec2(vSeed * 3.7 + vSeed * vSeed * 1.3, 0.0);
  float flow = fbm2(vec2(u * 5.0 - uTime * 2.0 + q.x, v * 2.2 + q.x));
  float hair = vnoise2(vec2(u * 30.0 - uTime * 7.0 + q.x * 9.0, v * 11.0 + vSeed));
  float body = smoothstep(0.36, 0.74, edge * 0.8 + (flow - 0.5) * 1.45 + (hair - 0.5) * 0.85);
  float tip = smoothstep(1.0, 0.45, u) * smoothstep(0.0, 0.03, u);
  float a = body * tip * vAlpha;
  if (a < 0.004) discard;
  vec3 col = mix(uColorA, uColorB, pow(edge, 2.0));
  col += vec3(1.0) * pow(edge, 7.0) * 0.75;
  gl_FragColor = vec4(col * (0.9 + flow * 1.1), a);
}
`;

const CRUMB_VS = /* glsl */ `
precision highp float;
attribute vec3 iPos;
attribute vec3 iVel;
attribute float iSize;
attribute float iAlpha;
varying vec2 vQ;
varying float vA;
void main() {
  vQ = uv * 2.0 - 1.0;
  vA = iAlpha;
  vec4 mv = viewMatrix * vec4(iPos, 1.0);
  vec3 vv = (viewMatrix * vec4(iVel, 0.0)).xyz;
  float sp = length(vv.xy);
  vec3 V = sp > 1e-4 ? normalize(vec3(vv.xy, 0.0)) : vec3(0.0, 1.0, 0.0);
  vec3 P = normalize(cross(V, vec3(0.0, 0.0, 1.0)) + vec3(1e-4, 0.0, 0.0));
  float stretch = 1.0 + clamp(sp * 0.06, 0.0, 2.0);
  vec3 p = mv.xyz;
  p.xy += P.xy * position.x * iSize * 2.0 + V.xy * position.y * iSize * 2.0 * stretch;
  gl_Position = projectionMatrix * vec4(p, 1.0);
}
`;

const CRUMB_FS = /* glsl */ `
precision highp float;
varying vec2 vQ;
varying float vA;
void main() {
  float d = length(vQ);
  float a = smoothstep(1.0, 0.05, d) * vA;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vec3(0.82, 0.96, 1.0) * 1.9, a);
}
`;

const SHELL_VS = /* glsl */ `
precision highp float;
uniform float uTime;
uniform float uExpand;
uniform float uSeed;
uniform float uRough;
varying vec3 vN;
varying vec3 vP;
varying vec3 vW;
${GLSL_NOISE}
void main() {
  vec3 n = normalize(normal);
  float nz = fbm3(n * 1.9 + vec3(uSeed, uTime * 1.4, 0.0));
  float r = uExpand * (1.0 + (nz - 0.5) * 0.55 * uRough);
  vec3 pos = n * r;
  vN = n;
  vP = n * r;
  vW = (modelMatrix * vec4(pos + vec3(0.0), 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}
`;

const SHELL_FS = /* glsl */ `
precision highp float;
uniform float uTime;
uniform float uDissolve;
uniform float uAlpha;
uniform float uSeed;
uniform vec3 uColorA;
uniform vec3 uColorB;
varying vec3 vN;
varying vec3 vP;
varying vec3 vW;
${GLSL_NOISE}
void main() {
  if (uAlpha < 0.004) discard;
  vec3 V = normalize(cameraPosition - vW);
  float fres = pow(1.0 - abs(dot(normalize(vN), V)), 2.4);
  float n = fbm3(vP * 0.9 + vec3(uSeed * 3.0, uTime * 0.9, 0.0));
  float n2 = fbm3(vP * 2.6 - vec3(0.0, uTime * 1.8, uSeed));
  float cut = smoothstep(uDissolve, uDissolve + 0.16, n * 0.72 + n2 * 0.28);
  float a = fres * cut * uAlpha;
  if (a < 0.004) discard;
  vec3 col = mix(uColorB, uColorA, fres);
  gl_FragColor = vec4(col * (0.7 + n * 2.2) * 1.25, a);
}
`;

const RING_VS = /* glsl */ `
precision highp float;
varying vec2 vUv;
varying vec3 vW;
void main() {
  vUv = uv;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const RING_FS = /* glsl */ `
precision highp float;
uniform float uRadius;
uniform float uWidth;
uniform float uDissolve;
uniform float uAlpha;
uniform float uTime;
uniform float uSeed;
uniform vec3 uColorA;
uniform vec3 uColorB;
varying vec2 vUv;
varying vec3 vW;
${GLSL_NOISE}
void main() {
  if (uAlpha < 0.004) return;
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float ang = atan(p.y, p.x);
  float n = fbm2(vec2(ang * 2.4 + uSeed * 5.0, r * 5.0 - uTime * 1.6));
  float n2 = vnoise2(vec2(ang * 13.0 + uSeed * 9.0, r * 22.0));
  float w = max(uWidth, 1e-3);
  float ring = exp(-pow((r - uRadius) / w, 2.0));
  float torn = smoothstep(uDissolve, uDissolve + 0.16, n * 0.7 + n2 * 0.3 + ring * 0.45);
  float a = ring * torn * uAlpha * smoothstep(1.0, 0.93, r);
  if (a < 0.004) discard;
  vec3 col = mix(uColorA, uColorB, ring);
  gl_FragColor = vec4(col * (0.9 + n * 2.4), a);
}
`;

const DISTORT_FS = /* glsl */ `
precision highp float;
uniform sampler2D uTex;
uniform vec2 uRes;
uniform float uTime;
uniform float uAspect;
uniform vec4 uWell[6];   // xy = uv centre, z = radius in uv-y units, w = pinch strength
uniform vec4 uWell2[6];  // x = swirl, y = core darkness, z = rim brightness, w = spiral detail
uniform int uWellCount;
uniform float uFlash;
uniform float uInvert;
uniform float uLines;
uniform float uChroma;
uniform float uBloom;
vec3 uTint = vec3(0.62, 0.95, 1.0);

float hash21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise2(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i), b = hash21(i + vec2(1.0, 0.0)), c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm2(vec2 p){
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 3; i++) { s += a * vnoise2(p); p = p * 2.07 + vec2(13.7, 7.1); a *= 0.5; }
  return s;
}

vec2 toP(vec2 uv){ return (uv - 0.5) * vec2(uAspect, 1.0); }
vec2 fromP(vec2 p){ return p / vec2(uAspect, 1.0) + 0.5; }

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = toP(uv);

  vec2 off = vec2(0.0);
  float rim = 0.0;
  float core = 0.0;
  float spiral = 0.0;
  float chroma = uChroma;

  for (int i = 0; i < 6; i++) {
    if (i >= uWellCount) break;
    vec4 w = uWell[i];
    vec4 w2 = uWell2[i];
    vec2 c = toP(w.xy);
    vec2 d = p - c;
    float R = max(w.z, 1e-4);
    float q = length(d) / R;
    float fall = smoothstep(1.0, 0.0, q);
    float ring = exp(-pow((q - 1.0) * 8.0, 2.0));
    // swirl: rotate the sample vector, strongest at the centre
    float ang = w2.x * fall * fall;
    float cs = cos(ang), sn = sin(ang);
    vec2 dr = vec2(d.x * cs - d.y * sn, d.x * sn + d.y * cs);
    // pinch: pull samples toward the centre (background smeared inward)
    float pull = w.w * (fall * fall * 0.9 + ring * 0.5);
    dr *= max(1.0 - pull, 0.04);
    off += dr - d;
    rim += w2.z * ring;
    core = max(core, w2.y * smoothstep(1.02, 0.78, q));
    spiral += w2.w * smoothstep(1.0, 0.15, q) * fall;
    chroma += w2.z * 0.6 * fall;
  }

  vec2 pR = p + off * (1.0 + chroma * 0.06);
  vec2 pG = p + off;
  vec2 pB = p + off * (1.0 - chroma * 0.06);
  vec3 col;
  col.r = texture2D(uTex, fromP(pR)).r;
  col.g = texture2D(uTex, fromP(pG)).g;
  col.b = texture2D(uTex, fromP(pB)).b;

  // spiral filaments inside the hole (air being wound in)
  if (spiral > 0.001) {
    vec2 cc = vec2(0.0);
    vec2 dd = p;
    for (int i = 0; i < 1; i++) { cc = vec2(0.0); dd = p; }
    float n = fbm2(p * 9.0 + vec2(uTime * 0.4, -uTime * 1.1));
    col += uTint * spiral * (0.018 + 0.05 * n);
  }

  // bloom: cheap 8 tap halo
  if (uBloom > 0.001) {
    float rad = 0.006 * uBloom;
    vec3 b = vec3(0.0);
    for (int i = 0; i < 8; i++) {
      float a = float(i) * 0.7853981;
      vec2 o = vec2(cos(a), sin(a)) * rad * (i < 4 ? 0.55 : 1.0);
      b += texture2D(uTex, clamp(uv + o, 0.001, 0.999)).rgb;
    }
    b /= 8.0;
    b = max(b - 0.72, 0.0);
    col += b * 0.9 * uBloom;
  }

  // rim ring + hole
  col += uTint * rim * 1.05;
  col = mix(col, vec3(0.006, 0.012, 0.02) + uTint * 0.012 * fbm2(p * 32.0 + uTime), core * 0.94);

  // ACES-ish tonemap then sRGB
  col = max(col, 0.0);
  col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
  col = pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2));

  // manga speed lines around the screen centre (graphic, applied after tonemap)
  if (uLines > 0.001) {
    vec2 dl = p - toP(vec2(0.5, 0.52));
    float lr = length(dl);
    float a = atan(dl.y, dl.x);
    float strip = floor(a * 42.0 / 3.14159);
    float f = fract(a * 42.0 / 3.14159);
    float on = step(0.55, hash21(vec2(strip, 7.0)));
    float wob = 0.35 + 0.65 * hash21(vec2(strip, 91.0));
    float band = smoothstep(0.0, 0.22, f) * smoothstep(1.0, 0.62, f);
    float mask = on * band * smoothstep(wob * 0.42, wob * 0.62, lr);
    col = mix(col, vec3(1.0), mask * uLines * 0.9);
  }

  // graphic impact frame: negative cut -> white blink (after tonemap so it is literal)
  col = mix(col, vec3(1.0) - col, uInvert);
  col = mix(col, vec3(1.0), clamp(uFlash, 0.0, 1.0));
  // vignette + grain
  vec2 vp = uv * 2.0 - 1.0;
  col *= 1.0 - dot(vp, vp) * 0.16;
  col += (hash21(uv * uRes + fract(uTime) * 71.0) - 0.5) * 0.02;
  gl_FragColor = vec4(col, 1.0);
}
`;

const DISTORT_VS = /* glsl */ `
precision highp float;
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

// ----------------------------------------------------------------------------- FX

const MAX_RIBBONS = 30;
const RIB_SEGS = 26;
const MAX_CRUMBS = 160;
const MAX_WELLS = 6;

interface Well {
  pos: THREE.Vector3;
  radius: number;
  strength: number;
  swirl: number;
  core: number;
  rim: number;
  spiral: number;
}

type RibbonKind = 'line' | 'burst' | 'helix';

interface RibbonSpec {
  kind: RibbonKind;
  alpha: number;
  width: number;
  seed: number;
  // line
  a?: THREE.Vector3;
  b?: THREE.Vector3;
  // burst / helix
  center?: THREE.Vector3;
  dir?: THREE.Vector3;
  len?: number;
  rise?: number;
  curl?: number;
  curlPhase?: number;
  // helix
  r0?: number;
  r1?: number;
  y0?: number;
  y1?: number;
  turns?: number;
  a0?: number;
  wobble?: number;
}

interface ShellState {
  pos: THREE.Vector3;
  radius: number;
  dissolve: number;
  alpha: number;
  rough: number;
  seed: number;
}

interface RingState {
  pos: THREE.Vector3;
  radius: number;
  width: number;
  dissolve: number;
  alpha: number;
  seed: number;
  span: number; // mesh half-size in world units
}

interface Crumb {
  p: THREE.Vector3;
  v: THREE.Vector3;
  size: number;
  alpha: number;
  alive: boolean;
  toGrow: number;
}

export interface CastCtx {
  origin: THREE.Vector3;
  dir: THREE.Vector3;
  target: THREE.Vector3;
}

export class WindV3Fx {
  readonly group = new THREE.Group();
  t = 0;
  slot = -1;
  shake = 0;
  fovKick = 0;

  private cast: CastCtx = {
    origin: new THREE.Vector3(0, 1.3, 3.4),
    dir: new THREE.Vector3(0, 0, -1),
    target: new THREE.Vector3(0, 1.0, -4.8),
  };
  private wells: Well[] = [];
  private ribbons: RibbonSpec[] = [];
  private shell: ShellState | null = null;
  private rings: RingState[] = [];
  private crumbs: Crumb[] = [];
  private flash = 0;
  private invert = 0;
  private lines = 0;
  private chroma = 0;
  bloom = 0.6;

  // ribbon buffers
  private ribPos!: THREE.BufferAttribute;
  private ribAlpha!: THREE.BufferAttribute;
  private ribGeo!: THREE.BufferGeometry;
  private ribMat!: THREE.ShaderMaterial;
  private ribMesh!: THREE.Mesh;

  // crumb buffers
  private crumbGeo!: THREE.InstancedBufferGeometry;
  private crumbPos!: THREE.InstancedBufferAttribute;
  private crumbVel!: THREE.InstancedBufferAttribute;
  private crumbSize!: THREE.InstancedBufferAttribute;
  private crumbAlpha!: THREE.InstancedBufferAttribute;
  private crumbMesh!: THREE.Mesh;

  private shellMesh!: THREE.Mesh;
  private shellMat!: THREE.ShaderMaterial;

  private ringMeshes: THREE.Mesh[] = [];
  private ringMats: THREE.ShaderMaterial[] = [];
  private ringGeo!: THREE.PlaneGeometry;

  private rt!: THREE.WebGLRenderTarget;
  private distortMat!: THREE.ShaderMaterial;
  private distortScene = new THREE.Scene();
  private distortCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private tmpV = new THREE.Vector3();
  private tmpV2 = new THREE.Vector3();
  private tmpV3 = new THREE.Vector3();
  private prevT = 0;
  private events = { charge: false, launch: false, implode: false, snap: false, burst: false };

  constructor() {
    this.group.name = 'wind-v3-fx';
    this.buildRibbons();
    this.buildCrumbs();
    this.buildShell();
    this.buildRings();
    this.buildDistort();
  }

  // ---------------------------------------------------------------- construction

  private buildRibbons() {
    const nVerts = MAX_RIBBONS * RIB_SEGS * 2;
    const pos = new Float32Array(nVerts * 3);
    const uv = new Float32Array(nVerts * 2);
    const seed = new Float32Array(nVerts);
    const alpha = new Float32Array(nVerts);
    const idx: number[] = [];
    for (let r = 0; r < MAX_RIBBONS; r++) {
      const base = r * RIB_SEGS * 2;
      for (let s = 0; s < RIB_SEGS; s++) {
        uv[(base + s * 2) * 2] = -1;
        uv[(base + s * 2) * 2 + 1] = s / (RIB_SEGS - 1);
        uv[(base + s * 2 + 1) * 2] = 1;
        uv[(base + s * 2 + 1) * 2 + 1] = s / (RIB_SEGS - 1);
        if (s < RIB_SEGS - 1) {
          const a = base + s * 2;
          idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }
    }
    this.ribGeo = new THREE.BufferGeometry();
    this.ribPos = new THREE.BufferAttribute(pos, 3);
    this.ribPos.setUsage(THREE.DynamicDrawUsage);
    this.ribAlpha = new THREE.BufferAttribute(alpha, 1);
    this.ribAlpha.setUsage(THREE.DynamicDrawUsage);
    this.ribGeo.setAttribute('position', this.ribPos);
    this.ribGeo.setAttribute('aUV', new THREE.BufferAttribute(uv, 2));
    this.ribGeo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    this.ribGeo.setAttribute('aAlpha', this.ribAlpha);
    this.ribGeo.setIndex(idx);
    this.ribMat = new THREE.ShaderMaterial({
      vertexShader: RIBBON_VS,
      fragmentShader: RIBBON_FS,
      uniforms: {
        uTime: { value: 0 },
        uColorA: { value: new THREE.Color(0.12, 0.42, 0.62) },
        uColorB: { value: new THREE.Color(0.72, 0.97, 1.0) },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.ribMesh = new THREE.Mesh(this.ribGeo, this.ribMat);
    this.ribMesh.frustumCulled = false;
    this.ribMesh.renderOrder = 6;
    this.group.add(this.ribMesh);
  }

  private buildCrumbs() {
    const base = new THREE.PlaneGeometry(1, 1);
    this.crumbGeo = new THREE.InstancedBufferGeometry();
    this.crumbGeo.index = base.index;
    this.crumbGeo.setAttribute('position', base.getAttribute('position'));
    this.crumbGeo.setAttribute('uv', base.getAttribute('uv'));
    this.crumbPos = new THREE.InstancedBufferAttribute(new Float32Array(MAX_CRUMBS * 3), 3);
    this.crumbVel = new THREE.InstancedBufferAttribute(new Float32Array(MAX_CRUMBS * 3), 3);
    this.crumbSize = new THREE.InstancedBufferAttribute(new Float32Array(MAX_CRUMBS), 1);
    this.crumbAlpha = new THREE.InstancedBufferAttribute(new Float32Array(MAX_CRUMBS), 1);
    this.crumbPos.setUsage(THREE.DynamicDrawUsage);
    this.crumbVel.setUsage(THREE.DynamicDrawUsage);
    this.crumbSize.setUsage(THREE.DynamicDrawUsage);
    this.crumbAlpha.setUsage(THREE.DynamicDrawUsage);
    this.crumbGeo.setAttribute('iPos', this.crumbPos);
    this.crumbGeo.setAttribute('iVel', this.crumbVel);
    this.crumbGeo.setAttribute('iSize', this.crumbSize);
    this.crumbGeo.setAttribute('iAlpha', this.crumbAlpha);
    this.crumbGeo.instanceCount = 0;
    const mat = new THREE.ShaderMaterial({
      vertexShader: CRUMB_VS,
      fragmentShader: CRUMB_FS,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.crumbMesh = new THREE.Mesh(this.crumbGeo, mat);
    this.crumbMesh.frustumCulled = false;
    this.crumbMesh.renderOrder = 7;
    this.group.add(this.crumbMesh);
    for (let i = 0; i < MAX_CRUMBS; i++) {
      this.crumbs.push({
        p: new THREE.Vector3(),
        v: new THREE.Vector3(),
        size: 0.03,
        alpha: 0,
        alive: false,
        toGrow: 0,
      });
    }
  }

  private buildShell() {
    this.shellMat = new THREE.ShaderMaterial({
      vertexShader: SHELL_VS,
      fragmentShader: SHELL_FS,
      uniforms: {
        uTime: { value: 0 },
        uExpand: { value: 1 },
        uSeed: { value: 0 },
        uRough: { value: 1 },
        uDissolve: { value: 0 },
        uAlpha: { value: 0 },
        uColorA: { value: new THREE.Color(0.78, 0.97, 1.0) },
        uColorB: { value: new THREE.Color(0.05, 0.24, 0.42) },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.shellMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 44, 28), this.shellMat);
    this.shellMesh.frustumCulled = false;
    this.shellMesh.visible = false;
    this.shellMesh.renderOrder = 5;
    this.group.add(this.shellMesh);
  }

  private buildRings() {
    this.ringGeo = new THREE.PlaneGeometry(1, 1);
    this.ringGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < 3; i++) {
      const mat = new THREE.ShaderMaterial({
        vertexShader: RING_VS,
        fragmentShader: RING_FS,
        uniforms: {
          uRadius: { value: 0.5 },
          uWidth: { value: 0.05 },
          uDissolve: { value: 0 },
          uAlpha: { value: 0 },
          uTime: { value: 0 },
          uSeed: { value: i * 3.1 },
          uColorA: { value: new THREE.Color(0.15, 0.5, 0.72) },
          uColorB: { value: new THREE.Color(0.85, 0.99, 1.0) },
        },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const m = new THREE.Mesh(this.ringGeo, mat);
      m.visible = false;
      m.frustumCulled = false;
      m.renderOrder = 4;
      this.group.add(m);
      this.ringMats.push(mat);
      this.ringMeshes.push(m);
    }
  }

  private buildDistort() {
    this.rt = new THREE.WebGLRenderTarget(1280, 720, {
      type: THREE.HalfFloatType,
      depthBuffer: true,
      samples: 4,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    const wells: THREE.Vector4[] = [];
    const wells2: THREE.Vector4[] = [];
    for (let i = 0; i < MAX_WELLS; i++) {
      wells.push(new THREE.Vector4(0.5, 0.5, 0.01, 0));
      wells2.push(new THREE.Vector4(0, 0, 0, 0));
    }
    this.distortMat = new THREE.ShaderMaterial({
      vertexShader: DISTORT_VS,
      fragmentShader: DISTORT_FS,
      uniforms: {
        uTex: { value: null },
        uRes: { value: new THREE.Vector2(1280, 720) },
        uTime: { value: 0 },
        uAspect: { value: 16 / 9 },
        uWell: { value: wells },
        uWell2: { value: wells2 },
        uWellCount: { value: 0 },
        uFlash: { value: 0 },
        uInvert: { value: 0 },
        uLines: { value: 0 },
        uChroma: { value: 0 },
        uBloom: { value: 0.6 },
      },
      depthTest: false,
      depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.distortMat);
    quad.frustumCulled = false;
    this.distortScene.add(quad);
  }

  // ---------------------------------------------------------------- public

  play(slot: number, ctx?: Partial<CastCtx>) {
    this.slot = slot;
    this.t = 0;
    this.prevT = 0;
    this.events = { charge: false, launch: false, implode: false, snap: false, burst: false };
    this.wells = [];
    this.ribbons = [];
    this.rings = [];
    this.shell = null;
    for (const c of this.crumbs) {
      c.alive = false;
      c.alpha = 0;
    }
    this.flash = 0;
    this.invert = 0;
    this.lines = 0;
    this.chroma = 0;
    this.shake = 0;
    this.fovKick = 0;
    if (ctx?.origin) this.cast.origin.copy(ctx.origin);
    if (ctx?.dir) this.cast.dir.copy(ctx.dir);
    if (ctx?.target) this.cast.target.copy(ctx.target);
    this.applyState(0);
  }

  stop() {
    this.slot = -1;
    this.wells = [];
    this.ribbons = [];
    this.rings = [];
    this.shell = null;
    this.flash = 0;
    this.invert = 0;
    this.lines = 0;
    this.shake = 0;
    this.fovKick = 0;
    for (const c of this.crumbs) {
      c.alive = false;
      c.alpha = 0;
    }
    for (const r of this.ringMeshes) r.visible = false;
    this.shellMesh.visible = false;
    this.crumbGeo.instanceCount = 0;
    this.distortMat.uniforms.uWellCount.value = 0;
    this.distortMat.uniforms.uFlash.value = 0;
    this.distortMat.uniforms.uInvert.value = 0;
    this.distortMat.uniforms.uLines.value = 0;
  }

  update(dt: number, camera: THREE.PerspectiveCamera) {
    this.prevT = this.t;
    if (this.slot < 0) {
      this.ribAlpha.needsUpdate = true;
      return;
    }
    this.t += dt;
    this.applyState(dt);
    this.updateCrumbs(dt);
    this.buildRibbonGeometry(camera);
    this.ribMat.uniforms.uTime.value = this.t;
    this.pushRings();
    this.pushShell();
  }

  /** world -> HDR RT -> refraction / bloom / impact pass -> canvas */
  render(renderer: THREE.WebGLRenderer, world: THREE.Scene, camera: THREE.PerspectiveCamera) {
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    if (this.rt.width !== size.x || this.rt.height !== size.y) {
      this.rt.setSize(size.x, size.y);
    }
    const prevTone = renderer.toneMapping;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.setRenderTarget(this.rt);
    renderer.clear();
    renderer.render(world, camera);
    renderer.setRenderTarget(null);
    renderer.toneMapping = prevTone;

    const u = this.distortMat.uniforms;
    u.uTex.value = this.rt.texture;
    u.uRes.value.set(size.x, size.y);
    u.uAspect.value = size.x / size.y;
    u.uTime.value = this.t;
    u.uFlash.value = this.flash;
    u.uInvert.value = this.invert;
    u.uLines.value = this.lines;
    u.uChroma.value = this.chroma;
    u.uBloom.value = this.bloom;
    this.fillDistortWells(camera);
    renderer.render(this.distortScene, this.distortCam);
  }

  stats() {
    return {
      ribbons: this.ribbons.length,
      crumbs: this.crumbs.filter((c) => c.alive).length,
      wells: this.wells.length,
      drawCalls: 1 /* ribbons */ + (this.crumbGeo.instanceCount > 0 ? 1 : 0) + (this.shellMesh.visible ? 1 : 0) +
        this.ringMeshes.filter((r) => r.visible).length + 1 /* distort pass */,
      triangles: MAX_RIBBONS * (RIB_SEGS - 1) * 2 + this.crumbGeo.instanceCount * 2 + (this.shellMesh.visible ? 44 * 28 * 2 : 0) +
        this.ringMeshes.filter((r) => r.visible).length * 2,
    };
  }

  // ---------------------------------------------------------------- state machine

  private addWell(
    pos: THREE.Vector3,
    radius: number,
    strength: number,
    swirl = 0,
    core = 0,
    rim = 0,
    spiral = 0,
  ) {
    if (this.wells.length >= MAX_WELLS) return;
    this.wells.push({ pos, radius, strength, swirl, core, rim, spiral });
  }

  /** 2 frames of literal negative image, then 2 frames of white — the anime impact cut. */
  private impactCut(t: number, t0: number): number {
    const NEG = 0.034;
    const WHT = 0.04;
    if (t < t0 || t > t0 + NEG + WHT) return 0;
    if (t < t0 + NEG) {
      this.invert = Math.max(this.invert, 1.0);
      this.lines = Math.max(this.lines, 0.9);
      this.flash = Math.max(this.flash, 0.18);
      return 1;
    }
    const k = seg(t, t0 + NEG, t0 + NEG + WHT);
    const env = 1 - k;
    this.flash = Math.max(this.flash, 0.98 * env * env);
    this.invert = Math.max(this.invert, 0.3 * env * env);
    this.lines = Math.max(this.lines, 0.75 * env);
    return env * 0.8;
  }

  private applyState(_dt: number) {
    const t = this.t;
    const c = this.cast;
    this.wells = [];
    this.ribbons = [];
    this.rings = [];
    this.shell = null;
    this.flash = 0;
    this.invert = 0;
    this.lines = 0;
    this.chroma = 0;
    this.shake = 0;
    this.fovKick = 0;
    if (this.slot === 0) this.airBite(t);
    else if (this.slot === 1) this.collapseWell(t);
    else if (this.slot === 2) this.vacuumCollapse(t);
    void c;
  }

  // ---- slot 0: AIR BITE (light) --------------------------------------------
  // 0.00-0.12 dart flies (pure refraction) · 0.12-0.26 air bites in · 0.26 snap
  // + impact frame · 0.26-0.85 ink burst + ground ring.
  private airBite(t: number) {
    const c = this.cast;
    const T = c.target;
    const T0 = 0.12;
    const SNAP = 0.26;
    const END = 0.9;
    if (t > END) return;

    // dart
    if (t < T0) {
      const k = easeIn(seg(t, 0, T0));
      const p = this.tmpV.copy(c.origin).lerp(T, k);
      p.y += Math.sin(k * Math.PI) * 0.25;
      this.addWell(p.clone(), 0.36 + k * 0.16, 0.45 + k * 0.35, 1.6, 0.15 * k, 0.5 + k * 0.5, 0.4);
      this.ribbons.push({
        kind: 'line',
        a: p.clone().addScaledVector(c.dir, -1.0),
        b: p.clone(),
        width: 0.09,
        alpha: 0.95,
        seed: 0.31,
      });
    }

    // bite: the air pinches in toward the target, then snaps
    if (t >= T0 && t < SNAP + 0.02) {
      const k = seg(t, T0, SNAP);
      const r = mix(1.0, 0.3, easeIn(k) * 0.85);
      this.addWell(T, r, mix(0.55, 1.75, easeIn(k)), 2.8 * k, easeIn(k), 0.55 + 0.9 * k, 0.9 * k);
      // inbound hair-thin streaks
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * TAU + 0.6;
        const rr = mix(1.7, 0.35, easeOut(k));
        this.ribbons.push({
          kind: 'helix',
          center: T.clone(),
          r0: rr + 0.45,
          r1: rr,
          y0: -0.25 + (i % 3) * 0.28,
          y1: 0.05,
          turns: 0.08,
          a0: a,
          width: 0.07,
          alpha: 0.2 + 0.6 * k,
          seed: i * 0.17 + 0.03,
        });
      }
      this.shake = Math.max(this.shake, 0.12 * k);
      this.chroma = Math.max(this.chroma, 0.35 * k);
    }

    // snap: 2 frames negative, then 2 frames white
    const cut = this.impactCut(t, SNAP);
    if (cut > 0) {
      this.shake = Math.max(this.shake, 0.6 * cut);
      this.fovKick = Math.max(this.fovKick, 0.55 * cut);
    }

    // burst outward
    if (t >= SNAP && t < END) {
      const k = seg(t, SNAP, SNAP + 0.42);
      const e = easeOut5(k);
      // shell
      this.shell = {
        pos: T.clone(),
        radius: mix(0.3, 2.7, e),
        dissolve: 0.06 + k * 0.85,
        alpha: (1 - seg(t, SNAP + 0.3, SNAP + 0.6)) * 0.9,
        rough: 0.9,
        seed: 2.1,
      };
      // radial ink
      const n = 11;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU + 0.35;
        const dir = this.tmpV2.set(Math.cos(a), 0.06 + (i % 2) * 0.18, Math.sin(a)).normalize();
        this.ribbons.push({
          kind: 'burst',
          center: T.clone(),
          dir: dir.clone(),
          len: mix(0.5, 3.1 + (i % 3) * 0.6, e),
          rise: 0.25 + (i % 3) * 0.2,
          curl: 0.35 * (i % 2 ? 1 : -1),
          curlPhase: 2.2,
          width: 0.26 * (1 - k * 0.4),
          alpha: (1 - seg(t, SNAP + 0.36, SNAP + 0.62)) * 0.95,
          seed: i * 0.13 + 0.2,
        });
      }
      // ground ring
      this.rings.push({
        pos: new THREE.Vector3(T.x, 0.03, T.z),
        radius: mix(0.16, 0.92, e),
        width: 0.035,
        dissolve: 0.02 + k * 0.8,
        alpha: (1 - seg(t, SNAP + 0.34, SNAP + 0.62)) * 1.0,
        seed: 0.4,
        span: 3.0,
      });
      // lingering well ring
      if (t < SNAP + 0.32) {
        this.addWell(T, mix(0.3, 1.5, e), 0.3 * (1 - k), 3.5, 0, 0.55 * (1 - k), 0.6 * (1 - k));
      }
      const b = bump(t, SNAP, SNAP + 0.12, SNAP + 0.4);
      this.chroma = Math.max(this.chroma, 0.8 * b);
    }
  }

  // ---- slot 1: COLLAPSE WELL (heavy / charged) ------------------------------
  // 0.00-0.85 charge (hand orb sucks air in) · 0.85 launch · 0.97 implode the
  // target area in a 2.8m well · 1.20 snap: negative frame + shell + ribbons.
  private collapseWell(t: number) {
    const c = this.cast;
    const CHARGE = 0.85;
    const HIT = 0.97;
    const SNAP = 1.2;
    const END = 2.35;
    if (t > END) return;
    const hand = this.tmpV3.copy(c.origin).addScaledVector(c.dir, 0.55);
    hand.y += 0.1;

    // charge: orb in front of the hand
    if (t < CHARGE) {
      const k = seg(t, 0, CHARGE);
      const r = mix(0.12, 0.5, easeOut(k));
      this.addWell(hand, r, mix(0.3, 1.15, k * k), 2.4 * k, 0.35 * k, 0.5 + k, 0.5 + k);
      // inbound spiral strands
      const n = 8;
      for (let i = 0; i < n; i++) {
        const a0 = (i / n) * TAU + k * 2.5;
        const rad = mix(2.4, 0.35, k);
        this.ribbons.push({
          kind: 'helix',
          center: hand.clone(),
          r0: rad,
          r1: rad * 0.35,
          y0: -0.1 - (i % 3) * 0.16,
          y1: 0.12,
          turns: 0.42 * (i % 2 ? 1 : -1) + 0.15,
          a0,
          width: 0.09,
          alpha: 0.15 + 0.6 * k,
          seed: i * 0.21 + 0.5,
        });
      }
      this.shake = Math.max(this.shake, 0.05 + 0.1 * k);
      this.chroma = Math.max(this.chroma, 0.25 * k);
      this.keepInboundCrumbs(hand, 0.9, 2.6, 1.6, 0.35, 0.6);
      this.events.charge = true;
    }

    // launch: siphon beam caster -> target
    if (t >= CHARGE && t < HIT + 0.02) {
      const k = seg(t, CHARGE, HIT);
      const e = easeOut(k);
      for (let i = 0; i < 4; i++) {
        const p = this.tmpV.copy(hand).lerp(c.target, e * (0.35 + i * 0.22));
        this.addWell(p.clone(), mix(0.62, 0.5, i / 4), 1.15 - i * 0.12, 2.6, 0.5 * (1 - i / 5), 0.7, 0.7);
      }
      this.ribbons.push({
        kind: 'line',
        a: hand.clone(),
        b: this.tmpV.copy(hand).lerp(c.target, e).clone(),
        width: 0.42,
        alpha: 0.95,
        seed: 0.73,
      });
      if (!this.events.launch) {
        this.events.launch = true;
        this.spawnRing(c.target, 34, 1.7, 0.5, 0.05);
      }
    }

    // implosion at target
    if (t >= HIT && t < SNAP + 0.01) {
      const k = seg(t, HIT, SNAP);
      const r = mix(0.45, 2.8, easeOut(k));
      this.addWell(c.target, r, mix(1.1, 2.1, easeIn(k)), 2.0 + 2.5 * k, easeIn(k), 0.6 + 0.4 * k, 0.5 + 0.8 * k);
      const n = 12;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU + k * 1.6;
        const rad = mix(3.4, r * 0.9, easeOut(k));
        this.ribbons.push({
          kind: 'helix',
          center: c.target.clone(),
          r0: rad,
          r1: rad * 0.42,
          y0: -0.4 + ((i * 7) % 5) * 0.22,
          y1: 0.3 + (i % 3) * 0.2,
          turns: 0.5,
          a0: a,
          width: 0.12,
          alpha: 0.25 + 0.75 * k,
          seed: i * 0.09 + 0.4,
        });
      }
      // ground ring sucking inward
      this.rings.push({
        pos: new THREE.Vector3(c.target.x, 0.03, c.target.z),
        radius: mix(0.62, 0.2, easeOut(k)),
        width: 0.045,
        dissolve: 0.05 + k * 0.5,
        alpha: 0.95,
        seed: 1.7,
        span: 6.5,
      });
      this.shake = Math.max(this.shake, 0.25 + 0.45 * k);
      this.chroma = Math.max(this.chroma, 0.5 + 0.4 * k);
      this.fovKick = Math.max(this.fovKick, 0.35 * k);
      this.keepInboundCrumbs(c.target, 0.95, 3.6, 3.4, 0.4, 1.2);
      if (!this.events.implode) {
        this.events.implode = true;
        this.spawnRing(c.target, 54, 3.2, 0.35, 0.06);
      }
    }

    // the snap
    const cut = this.impactCut(t, SNAP);
    if (cut > 0) {
      this.shake = Math.max(this.shake, 0.9 * cut);
      this.fovKick = Math.max(this.fovKick, 0.85 * cut);
      if (t < SNAP + 0.06) this.addWell(c.target, 0.25, 2.2, 5, 1, 1.2, 1);
    }

    // burst outward
    if (t >= SNAP && t < END) {
      const k = seg(t, SNAP, SNAP + 0.55);
      const e = easeOut5(k);
      this.shell = {
        pos: c.target.clone(),
        radius: mix(0.4, 4.6, e),
        dissolve: 0.04 + k * 0.84,
        alpha: (1 - seg(t, SNAP + 0.4, SNAP + 0.72)) * 1.05,
        rough: 1.15,
        seed: 5.3,
      };
      const n = 14;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU + 0.21;
        const up = i % 3 === 0 ? 0.55 : 0.08 + (i % 4) * 0.08;
        const dir = this.tmpV2.set(Math.cos(a), up, Math.sin(a)).normalize();
        this.ribbons.push({
          kind: 'burst',
          center: c.target.clone(),
          dir: dir.clone(),
          len: mix(0.8, 5.0 + (i % 4) * 1.05, e),
          rise: 0.4 + (i % 3) * 0.5,
          curl: (i % 2 ? 1 : -1) * 0.5,
          curlPhase: 2.6,
          width: 0.46 * (1 - k * 0.35),
          alpha: (1 - seg(t, SNAP + 0.46, SNAP + 0.78)) * 0.98,
          seed: i * 0.11 + 0.6,
        });
      }
      this.rings.push({
        pos: new THREE.Vector3(c.target.x, 0.03, c.target.z),
        radius: mix(0.12, 1.0, e),
        width: 0.022,
        dissolve: 0.02 + k * 0.86,
        alpha: 1.0 - seg(t, SNAP + 0.45, SNAP + 0.8),
        seed: 2.3,
        span: 7.6,
      });
      // low lingering outer ring
      this.rings.push({
        pos: new THREE.Vector3(c.target.x, 0.035, c.target.z),
        radius: mix(0.1, 0.86, easeOut(seg(t, SNAP + 0.05, SNAP + 0.85))),
        width: 0.012,
        dissolve: 0.25 + 0.55 * seg(t, SNAP + 0.2, END),
        alpha: 0.55 * seg(t, SNAP + 0.05, SNAP + 0.2) * (1 - seg(t, SNAP + 0.8, END)),
        seed: 4.1,
        span: 7.2,
      });
      if (t < SNAP + 0.5) {
        this.addWell(c.target, mix(0.35, 2.5, e), 0.45 * (1 - k), 4.0, 0, 0.55 * (1 - k), 0.75 * (1 - k));
      }
      this.chroma = Math.max(this.chroma, 1.0 * bump(t, SNAP, SNAP + 0.14, SNAP + 0.6));
      this.shake = Math.max(this.shake, 0.9 * bump(t, SNAP, SNAP + 0.1, SNAP + 0.55));
    }
  }

  // ---- slot 2: VACUUM COLLAPSE (V) -----------------------------------------
  // 0.00-0.40 intake · 0.40-0.95 well opens to 3.4m · 0.95-1.15 compress ·
  // 1.15 negative frame · 1.24 vertical vacuum column + ring bloom outward,
  // then air rains back down.
  private vacuumCollapse(t: number) {
    const c = this.cast;
    const INTAKE = 0.4;
    const WELL = 0.95;
    const COMPRESS = 1.15;
    const BOOM = 1.24;
    const END = 3.5;
    if (t > END) return;
    const T = c.target;

    if (t < BOOM) {
      // ---- intake: a wide ring of air streams falls into the target
      const kin = easeInOut(seg(t, 0, INTAKE));
      const kw = seg(t, INTAKE, WELL);
      const kc = seg(t, WELL, COMPRESS);
      const rWell = t < WELL ? mix(0.7, 3.4, easeOut(kw)) : mix(3.4, 0.32, easeIn(kc));
      const strength = t < WELL ? mix(0.45, 1.15, easeOut(kw)) : mix(1.15, 2.6, easeIn(kc));
      this.addWell(
        T,
        rWell,
        strength,
        mix(2.0, 4.6, t < WELL ? kw : 1 + kc),
        t < WELL ? 0.62 * kw : mix(0.62, 1.0, easeIn(kc)),
        t < WELL ? 0.5 + 0.6 * kw : 1.1 + kc * 0.6,
        t < WELL ? 0.5 + 0.4 * kw : 0.9 + kc,
      );

      // intake streams (two waves)
      if (t < COMPRESS + 0.02) {
        const n = 16;
        for (let i = 0; i < n; i++) {
          const wave = i % 2;
          const local = seg(t, wave * 0.22, wave * 0.22 + 0.95);
          if (local <= 0.001 || local >= 0.999) continue;
          const e = easeIn(local);
          const a = (i / n) * TAU + local * 1.7 + wave * 0.6;
          const r0 = mix(9.5, 6.5, e);
          const r1 = mix(6.2, 0.9, e);
          this.ribbons.push({
            kind: 'helix',
            center: T.clone(),
            r0,
            r1,
            y0: 0.06 + (i % 3) * 0.5 * (1 - local),
            y1: 0.5 + (i % 5) * 0.36,
            turns: 0.3,
            a0: a,
            width: 0.16 + (i % 3) * 0.05,
            alpha: Math.sin(local * Math.PI) * 0.85,
            seed: i * 0.07 + 0.11,
          });
        }
      }

      // ground intake ring
      this.rings.push({
        pos: new THREE.Vector3(T.x, 0.03, T.z),
        radius: t < WELL ? mix(0.75, 0.15, easeOut(seg(t, 0, WELL))) : mix(0.75, 0.12, easeIn(kc) * 0.6 + 0.4),
        width: 0.012,
        dissolve: 0.04 + seg(t, 0, WELL) * 0.35,
        alpha: 0.85 * (1 - seg(t, WELL, COMPRESS)),
        seed: 0.8,
        span: 13,
      });

      this.shake = Math.max(this.shake, 0.12 + 0.2 * kw + 0.8 * kc * kc);
      this.chroma = Math.max(this.chroma, 0.35 + 0.25 * kw + 0.7 * kc);
      this.fovKick = Math.max(this.fovKick, 0.25 * kw + 0.65 * kc * kc);
      this.keepInboundCrumbs(T, 0.3, 10.0, 6.0, 0.5, 3.2, 120);
      return;
    }

    // ---- BOOM
    const k = seg(t, BOOM, BOOM + 0.7);
    const e = easeOut5(k);
    const fade = 1 - seg(t, BOOM + 0.55, BOOM + 1.35);

    // negative frame
    const cut = this.impactCut(t, BOOM);
    if (cut > 0) {
      this.shake = Math.max(this.shake, 1.0 * cut);
      this.fovKick = Math.max(this.fovKick, 1.0 * cut);
    }

    // burst shell at the base
    this.shell = {
      pos: T.clone(),
      radius: mix(0.4, 6.2, e),
      dissolve: 0.04 + k * 0.82,
      alpha: fade * 1.15,
      rough: 1.25,
      seed: 8.8,
    };
    // the vertical vacuum column: helices shooting up
    const nUp = 12;
    const top = 19 + Math.sin(t * 3.0) * 0.4;
    for (let i = 0; i < nUp; i++) {
      const a0 = (i / nUp) * TAU + t * (1.6 + (i % 3) * 0.4);
      const grow = easeOut5(seg(t, BOOM, BOOM + 0.55));
      this.ribbons.push({
        kind: 'helix',
        center: T.clone(),
        r0: mix(0.2, 1.9, e) * (0.7 + (i % 4) * 0.14),
        r1: mix(0.5, 3.0, e) * (0.6 + (i % 3) * 0.2),
        y0: 0.02,
        y1: top * grow,
        turns: 1.1 + (i % 3) * 0.15,
        a0,
        width: 0.6 * (1 - k * 0.3),
        alpha: fade * 0.95,
        seed: i * 0.13 + 1.7,
      });
    }
    // radial ground burst
    const nB = 16;
    for (let i = 0; i < nB; i++) {
      const a = (i / nB) * TAU + 0.14;
      const dir = this.tmpV2.set(Math.cos(a), 0.1 + (i % 3) * 0.1, Math.sin(a)).normalize();
      this.ribbons.push({
        kind: 'burst',
        center: T.clone(),
        dir: dir.clone(),
        len: mix(0.9, 8.5 + (i % 4) * 2.2, e),
        rise: 0.25 + (i % 3) * 0.55,
        curl: (i % 2 ? 1 : -1) * 0.32,
        curlPhase: 2.8,
        width: 0.62 * (1 - k * 0.3),
        alpha: fade * 0.95,
        seed: i * 0.09 + 0.33,
      });
    }
    // ground shock ring
    this.rings.push({
      pos: new THREE.Vector3(T.x, 0.03, T.z),
      radius: mix(0.1, 1.0, e),
      width: 0.018,
      dissolve: 0.02 + k * 0.88,
      alpha: fade,
      seed: 3.3,
      span: 13.5,
    });
    // lingering pressure scar
    this.rings.push({
      pos: new THREE.Vector3(T.x, 0.036, T.z),
      radius: mix(0.08, 0.74, easeOut(seg(t, BOOM + 0.1, BOOM + 1.1))),
      width: 0.008,
      dissolve: 0.2 + 0.55 * seg(t, BOOM + 0.3, END),
      alpha: 0.5 * seg(t, BOOM + 0.1, BOOM + 0.35) * (1 - seg(t, BOOM + 1.1, END)),
      seed: 5.7,
      span: 13.0,
    });
    // sky bloom disc (top of the column)
    this.rings.push({
      pos: new THREE.Vector3(T.x, 19.5, T.z),
      radius: mix(0.06, 0.95, easeOut5(seg(t, BOOM + 0.05, BOOM + 0.9))),
      width: 0.02,
      dissolve: 0.1 + 0.8 * seg(t, BOOM + 0.25, BOOM + 1.2),
      alpha: 1.0 * seg(t, BOOM + 0.05, BOOM + 0.25) * (1 - seg(t, BOOM + 0.85, BOOM + 1.3)),
      seed: 7.7,
      span: 11.0,
    });
    // residual well (the hole lingers, then relaxes)
    const relax = seg(t, BOOM + 0.2, END);
    this.addWell(
      T,
      mix(0.3, 0.75, easeOut(relax)),
      mix(1.9, 0.22, easeOut(seg(t, BOOM, BOOM + 0.9))),
      mix(6.0, 1.2, relax),
      mix(1.0, 0.25, relax),
      mix(1.4, 0.35, relax),
      mix(1.0, 0.2, relax),
    );
    this.chroma = Math.max(this.chroma, 1.2 * bump(t, BOOM, BOOM + 0.16, BOOM + 0.9));
    this.shake = Math.max(this.shake, 1.0 * bump(t, BOOM, BOOM + 0.12, BOOM + 0.8));
    this.fovKick = Math.max(this.fovKick, 0.95 * bump(t, BOOM, BOOM + 0.12, BOOM + 0.65));

    // falling air strands in the aftermath
    if (t > BOOM + 0.5 && t < END) {
      const kf = seg(t, BOOM + 0.5, END);
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * TAU * 3.0 + i;
        const rr = 2.6 + (i % 5) * 1.1;
        const y = mix(17.0, 0.4, easeIn(kf) * 0.9 + (i % 3) * 0.06);
        this.ribbons.push({
          kind: 'line',
          a: new THREE.Vector3(T.x + Math.cos(a) * rr, y + 1.7, T.z + Math.sin(a) * rr),
          b: new THREE.Vector3(T.x + Math.cos(a) * rr + 0.15, y, T.z + Math.sin(a) * rr),
          width: 0.05,
          alpha: Math.sin(kf * Math.PI) * 0.7,
          seed: i * 0.19 + 2.2,
        });
      }
    }
  }

  // ---------------------------------------------------------------- crumbs

  private spawnRing(center: THREE.Vector3, count: number, radius: number, speed: number, _jitter: number) {
    const r = rng(9173 + count * 31 + Math.floor(radius * 100));
    let spawned = 0;
    for (const c of this.crumbs) {
      if (spawned >= count) break;
      if (c.alive) continue;
      spawned++;
      const a = r() * TAU;
      const el = (r() - 0.5) * 1.5;
      const rr = radius * (0.7 + r() * 0.7);
      c.p.set(center.x + Math.cos(a) * rr, Math.max(0.06, center.y + el), center.z + Math.sin(a) * rr);
      c.v.set(0, 0, 0);
      c.size = 0.009 + r() * 0.017;
      c.alpha = 0.85 + r() * 0.3;
      c.alive = true;
      c.toGrow = 0;
      void speed;
    }
  }

  /**
   * Pull a snack of "air crumbs" in from an annulus around `center`.
   * Spawned lazily (rate-limited by toGrow) so the swarm fills the well.
   */
  private keepInboundCrumbs(
    center: THREE.Vector3,
    rIn: number,
    rOut: number,
    speed: number,
    size: number,
    _life: number,
    cap = 48,
  ) {
    let alive = 0;
    for (const c of this.crumbs) if (c.alive) alive++;
    let toSpawn = Math.min(cap - alive, 4);
    if (toSpawn <= 0) return;
    const r = rng(Math.floor(this.t * 1000) + 17);
    for (const c of this.crumbs) {
      if (toSpawn <= 0) break;
      if (c.alive) continue;
      toSpawn--;
      const a = r() * TAU;
      const rr = mix(rIn, rOut, r()) * (0.55 + r() * 0.6);
      c.p.set(center.x + Math.cos(a) * rr, 0.08 + r() * (rr * 0.45), center.z + Math.sin(a) * rr);
      const to = this.tmpV.copy(center).sub(c.p).normalize();
      c.v.copy(to).multiplyScalar(speed * (0.4 + r()));
      // tangential swirl
      c.v.x += -to.z * speed * 0.5;
      c.v.z += to.x * speed * 0.5;
      c.size = 0.055 * size * (0.35 + r() * 0.9);
      c.alpha = 0.8 + r() * 0.4;
      c.alive = true;
      c.toGrow = 0;
    }
  }

  private updateCrumbs(dt: number) {
    const t = this.t;
    const center = this.cast.target;
    // blast impulses
    if (this.slot === 2 && t >= 1.24 && this.prevT < 1.24) this.blast(center, 14, 1.45);
    if (this.slot === 2 && t >= 1.3 && this.prevT < 1.3) this.blast(center, 60, 1.1);
    if (this.slot === 1 && t >= 1.2 && this.prevT < 1.2) this.blast(center, 12, 1.0);
    if (this.slot === 0 && t >= 0.26 && this.prevT < 0.26) this.blast(this.cast.target, 10, 0.75);

    let n = 0;
    const attract = this.slot === 2 ? 26 : 16;
    const pre = this.slot === 2 ? 1.24 : this.slot === 1 ? 1.2 : 0.26;
    const pulling = t < pre;
    for (const c of this.crumbs) {
      if (!c.alive) continue;
      if (pulling) {
        this.tmpV.copy(center).sub(c.p);
        const d = this.tmpV.length();
        this.tmpV.normalize();
        // pull + helical swirl
        c.v.addScaledVector(this.tmpV, attract * dt * (1 + 2.0 / (0.4 + d)));
        this.tmpV2.set(-this.tmpV.z, 0.2, this.tmpV.x).multiplyScalar(attract * 0.55 * dt);
        c.v.add(this.tmpV2);
        // shrink when swallowed
        if (d < 0.35) {
          c.alpha -= dt * 6;
          c.v.multiplyScalar(0.8);
        }
      } else {
        c.v.y -= 2.2 * dt;
        c.v.multiplyScalar(1 - Math.min(0.9, 1.2 * dt));
        if (c.p.y < 0.05) {
          c.p.y = 0.05;
          c.v.y = Math.abs(c.v.y) * 0.35;
          c.v.x *= 0.82;
          c.v.z *= 0.82;
        }
        c.alpha -= dt * 0.55;
      }
      c.p.addScaledVector(c.v, dt);
      if (c.alpha <= 0.01) c.alive = false;
      if (c.alive) {
        this.crumbPos.array[n * 3] = c.p.x;
        this.crumbPos.array[n * 3 + 1] = c.p.y;
        this.crumbPos.array[n * 3 + 2] = c.p.z;
        this.crumbVel.array[n * 3] = c.v.x;
        this.crumbVel.array[n * 3 + 1] = c.v.y;
        this.crumbVel.array[n * 3 + 2] = c.v.z;
        this.crumbSize.array[n] = c.size;
        this.crumbAlpha.array[n] = clamp(c.alpha, 0, 1.4);
        n++;
      }
    }
    this.crumbGeo.instanceCount = n;
    this.crumbPos.needsUpdate = true;
    this.crumbVel.needsUpdate = true;
    this.crumbSize.needsUpdate = true;
    this.crumbAlpha.needsUpdate = true;
  }

  private blast(center: THREE.Vector3, count: number, power: number) {
    const r = rng(Math.floor(this.t * 1000) + 91);
    let n = 0;
    for (const c of this.crumbs) {
      if (!c.alive) continue;
      if (n++ >= count && n > 6) {
        // only blast the ones that are near
      }
      const d = this.tmpV.copy(c.p).sub(center);
      const dist = d.length();
      if (dist > 9) continue;
      if (n > count + 12) break;
      d.normalize();
      const sp = power * (5 + r() * 9);
      c.v.copy(d).multiplyScalar(sp);
      c.v.y = Math.abs(c.v.y) * 0.7 + 1.5 + r() * 4;
      c.alpha = 0.9 + r() * 0.5;
    }
  }

  // ---------------------------------------------------------------- ribbon geometry

  private buildRibbonGeometry(camera: THREE.PerspectiveCamera) {
    const pos = this.ribPos.array as Float32Array;
    const alpha = this.ribAlpha.array as Float32Array;
    const seed = (this.ribGeo.getAttribute('aSeed') as THREE.BufferAttribute).array as Float32Array;
    const camPos = camera.position;
    const P = this.tmpV;
    const T = this.tmpV2;
    const S = this.tmpV3;

    for (let r = 0; r < MAX_RIBBONS; r++) {
      const base = r * RIB_SEGS * 2;
      const spec = this.ribbons[r];
      if (!spec || spec.alpha < 0.004) {
        for (let s = 0; s < RIB_SEGS; s++) {
          alpha[base + s * 2] = 0;
          alpha[base + s * 2 + 1] = 0;
        }
        continue;
      }
      // centreline sampler
      const kind = spec.kind;
      let prev: THREE.Vector3 | null = null;
      for (let s = 0; s < RIB_SEGS; s++) {
        const u = s / (RIB_SEGS - 1);
        if (kind === 'line') {
          P.copy(spec.a!).lerp(spec.b!, u);
          P.y += Math.sin(u * Math.PI) * 0.05;
          P.x += Math.sin(u * 9.0 + spec.seed * 20) * 0.03 * u;
        } else if (kind === 'burst') {
          const len = spec.len ?? 2;
          const rise = spec.rise ?? 0.3;
          const curl = spec.curl ?? 0;
          const ph = spec.curlPhase ?? 2.4;
          P.copy(spec.center!).addScaledVector(spec.dir!, u * len);
          P.y += u * u * rise * len * 0.35;
          // sideways curl
          const sideX = -spec.dir!.z;
          const sideZ = spec.dir!.x;
          const cw = Math.sin(u * ph) * curl * len * 0.14 * u;
          P.x += sideX * cw;
          P.z += sideZ * cw;
        } else {
          const r0 = spec.r0 ?? 1;
          const r1 = spec.r1 ?? 0.2;
          const rad = mix(r0, r1, u);
          const ang = (spec.a0 ?? 0) + u * (spec.turns ?? 0.5) * TAU;
          P.set(
            spec.center!.x + Math.cos(ang) * rad,
            mix(spec.y0 ?? 0, spec.y1 ?? 0, u) + spec.center!.y,
            spec.center!.z + Math.sin(ang) * rad,
          );
        }
        // tangent -> billboard side vector
        if (prev) T.copy(P).sub(prev);
        else T.copy(P).add(new THREE.Vector3(0.001, 0.001, 0)).sub(P);
        if (T.lengthSq() < 1e-12) T.set(0, 1, 0);
        T.normalize();
        S.copy(camPos).sub(P);
        S.cross(T);
        if (S.lengthSq() < 1e-10) S.set(1, 0, 0);
        S.normalize();
        const taper = Math.pow(Math.sin(Math.PI * clamp(u * 1.2, 0, 1)), 0.55) * (1 - u * 0.55);
        const hw = (spec.width ?? 0.1) * taper;
        const i0 = (base + s * 2) * 3;
        pos[i0] = P.x - S.x * hw;
        pos[i0 + 1] = P.y - S.y * hw;
        pos[i0 + 2] = P.z - S.z * hw;
        pos[i0 + 3] = P.x + S.x * hw;
        pos[i0 + 4] = P.y + S.y * hw;
        pos[i0 + 5] = P.z + S.z * hw;
        // per-vertex fade: edges bright in the middle
        const a = spec.alpha;
        alpha[base + s * 2] = a;
        alpha[base + s * 2 + 1] = a;
        seed[base + s * 2] = spec.seed;
        seed[base + s * 2 + 1] = spec.seed;
        if (!prev) prev = new THREE.Vector3();
        prev.copy(P);
      }
    }
    this.ribPos.needsUpdate = true;
    this.ribAlpha.needsUpdate = true;
    (this.ribGeo.getAttribute('aSeed') as THREE.BufferAttribute).needsUpdate = true;
  }

  private pushRings() {
    for (let i = 0; i < this.ringMeshes.length; i++) {
      const m = this.ringMeshes[i];
      const mat = this.ringMats[i];
      const r = this.rings[i];
      if (!r || r.alpha < 0.004) {
        m.visible = false;
        continue;
      }
      m.visible = true;
      m.position.copy(r.pos);
      m.scale.set(r.span * 2, 1, r.span * 2);
      mat.uniforms.uRadius.value = r.radius;
      mat.uniforms.uWidth.value = r.width;
      mat.uniforms.uDissolve.value = r.dissolve;
      mat.uniforms.uAlpha.value = r.alpha;
      mat.uniforms.uTime.value = this.t;
      mat.uniforms.uSeed.value = r.seed;
    }
  }

  private pushShell() {
    if (!this.shell || this.shell.alpha < 0.004) {
      this.shellMesh.visible = false;
      return;
    }
    this.shellMesh.visible = true;
    this.shellMesh.position.copy(this.shell.pos);
    this.shellMesh.scale.setScalar(1);
    const u = this.shellMat.uniforms;
    u.uExpand.value = this.shell.radius;
    u.uDissolve.value = this.shell.dissolve;
    u.uAlpha.value = this.shell.alpha;
    u.uSeed.value = this.shell.seed;
    u.uRough.value = this.shell.rough;
    u.uTime.value = this.t;
  }

  private fillDistortWells(camera: THREE.PerspectiveCamera) {
    const u = this.distortMat.uniforms;
    const v = this.tmpV;
    const tanHalf = Math.tan((camera.fov * Math.PI) / 360);
    let n = 0;
    for (const w of this.wells) {
      if (n >= MAX_WELLS) break;
      if (w.strength < 0.002 && w.core < 0.002 && w.rim < 0.002) continue;
      v.copy(w.pos).project(camera);
      if (v.z > 1 || v.z < -1) continue;
      const depth = camera.position.distanceTo(w.pos) * Math.sign(1);
      const R = w.radius / (2 * Math.max(0.001, depth) * tanHalf);
      const wv = u.uWell.value[n] as THREE.Vector4;
      const wv2 = u.uWell2.value[n] as THREE.Vector4;
      wv.set(v.x * 0.5 + 0.5, v.y * 0.5 + 0.5, R, w.strength);
      wv2.set(w.swirl, w.core, w.rim, w.spiral);
      n++;
    }
    u.uWellCount.value = n;
  }
}
