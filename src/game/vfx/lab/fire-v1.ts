/**
 * FIRE LAB v1 — "PHOENIX DIVE / REBIRTH NOVA"
 * Experimental, self-contained fire attack kit for Neon Breach.
 *
 * Three attacks, original animation language:
 *   1  TALON CINDER      — three fire-calligraphy claw arcs that hang, burn and detonate.
 *   2  SUNRISE BARRAGE   — a volumetric SDF phoenix hatches from a sigil, screams, and
 *                          looses a salvo of arcing sun-feathers (chargeable).
 *   3  PHOENIX DIVE      — the phoenix screams, folds, dives, and detonates into a signed
 *      / REBIRTH NOVA      distance fire dome with an anime impact frame; it then re-hatches
 *                          out of the crater as a light pillar.
 *
 * Pure Three.js, world-space, no external assets. The module only needs a scene, a camera
 * and (optionally) target positions; the lab page owns the stage and the post-process pass
 * that reads `lab.post`.
 */
import * as THREE from 'three';

export type PhoenixSlot = 1 | 2 | 3;

export interface PhoenixPostState {
  /** screen-space heat distortion strength (0..2) */
  heat: number;
  /** heat focus in screen uv (0..1) */
  heatX: number;
  heatY: number;
  /** chromatic split (0..1) */
  chroma: number;
  /** radial impact smear (0..1) */
  radial: number;
  /** white flash (0..1) */
  flash: number;
  /** camera zoom pulse (0..0.2) */
  zoom: number;
  /** anime impact-frame posterize amount (0..1) */
  impact: number;
  /** bloom gain multiplier */
  bloom: number;
}

export interface PhoenixLabOptions {
  origin?: THREE.Vector3;
  forward?: THREE.Vector3;
  targets?: THREE.Vector3[];
  onHit?: (target: number, power: number) => void;
  quality?: 'low' | 'high';
}

export const PHOENIX_ATTACKS: Record<PhoenixSlot, { name: string; sub: string; dur: number; chargeable: boolean }> = {
  1: { name: 'TALON CINDER', sub: 'light', dur: 1.35, chargeable: false },
  2: { name: 'SUNRISE BARRAGE', sub: 'heavy / charged', dur: 2.95, chargeable: true },
  3: { name: 'PHOENIX DIVE', sub: 'signature V — REBIRTH NOVA', dur: 3.95, chargeable: false },
};

const TAU = Math.PI * 2;
const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const easeOutCubic = (x: number) => 1 - Math.pow(1 - clamp(x), 3);
const easeInCubic = (x: number) => Math.pow(clamp(x), 3);
const easeInOutQuad = (x: number) => {
  const t = clamp(x);
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
};

function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------------------------------ */
/* GLSL                                                                                 */
/* ------------------------------------------------------------------------------------ */

const GLSL_COMMON = /* glsl */ `
float hash11(float p){ p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash21(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i), b = hash21(i + vec2(1.0, 0.0)), c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p){
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
  return s;
}
float vnoise3(vec3 p){
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n = i.x + i.y * 57.0 + i.z * 113.0;
  float a = hash11(n), b = hash11(n + 1.0), c = hash11(n + 57.0), d = hash11(n + 58.0);
  float e = hash11(n + 113.0), g = hash11(n + 114.0), h = hash11(n + 170.0), k = hash11(n + 171.0);
  return mix(mix(mix(a, b, f.x), mix(c, d, f.x), f.y), mix(mix(e, g, f.x), mix(h, k, f.x), f.y), f.z);
}
vec3 fireRamp(float t){
  t = clamp(t, 0.0, 1.0);
  vec3 c = mix(vec3(0.40, 0.012, 0.008), vec3(2.30, 0.26, 0.03), smoothstep(0.0, 0.36, t));
  c = mix(c, vec3(4.20, 1.65, 0.24), smoothstep(0.30, 0.70, t));
  c = mix(c, vec3(4.60, 3.80, 2.55), smoothstep(0.70, 1.0, t));
  return c;
}
`;

/* ---- volumetric SDF phoenix --------------------------------------------------------- */

const PHOENIX_VERT = /* glsl */ `
varying vec2 vP;
void main(){
  vP = position.xy * 2.0;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const PHOENIX_FRAG = /* glsl */ `
precision highp float;
uniform float uT, uRise, uSpread, uDive, uScream, uFade, uAspect, uIntensity, uSeed;
uniform vec3 uCamLocal;
varying vec2 vP;
${GLSL_COMMON}

float sdSeg(vec2 p, vec2 a, vec2 b, float ra, float rb){
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - mix(ra, rb, h);
}

float sdBird(vec2 p, float t, float spread, float dive, float scream){
  float d = 1e3;
  // slim torso
  d = min(d, sdSeg(p, vec2(0.0, -0.28), vec2(0.0, 0.20), 0.035, 0.078));
  // neck + head
  vec2 head = vec2(0.05 + 0.04 * scream, 0.47 + 0.04 * scream);
  d = min(d, sdSeg(p, vec2(0.0, 0.22), head, 0.062, 0.048));
  d = min(d, length(p - head) - 0.072);
  // beak, opens as it screams
  vec2 b0 = head + vec2(0.045, -0.008);
  float open = scream * 0.18;
  d = min(d, sdSeg(p, b0, b0 + vec2(0.27, 0.015 + open), 0.038, 0.0));
  d = min(d, sdSeg(p, b0 + vec2(0.0, -0.025), b0 + vec2(0.21, -0.055 - open), 0.030, 0.0));
  // crest: three thin flame plumes
  for (int i = 0; i < 3; i++){
    float fi = float(i);
    float sway = sin(t * 5.0 + fi * 1.7) * 0.05;
    vec2 a = head + vec2(-0.015, 0.04);
    vec2 m = a + vec2(-0.10 - fi * 0.05, 0.08 + fi * 0.02 + sway * 0.5);
    vec2 b = m + vec2(-0.12 - fi * 0.06, 0.10 + fi * 0.03 + sway);
    d = min(d, sdSeg(p, a, m, 0.022, 0.016));
    d = min(d, sdSeg(p, m, b, 0.016, 0.0));
  }
  // tail: three long plumes
  for (int i = 0; i < 3; i++){
    float fi = float(i) - 1.0;
    float sway = sin(t * 3.0 + fi * 1.6) * 0.10;
    vec2 a = vec2(0.0, -0.27);
    vec2 m = a + vec2(fi * 0.12 + sway * 0.35, -0.34);
    vec2 b = a + vec2(fi * 0.27 + sway, -0.74 - abs(fi) * 0.05);
    d = min(d, sdSeg(p, a, m, 0.042, 0.032));
    d = min(d, sdSeg(p, m, b, 0.032, 0.0));
  }
  // wings: eight flame primaries per side
  float flap = sin(t * 4.4) * 0.09;
  for (int s = 0; s < 2; s++){
    float sg = s == 0 ? -1.0 : 1.0;
    vec2 sh = vec2(sg * 0.045, 0.16);
    float baseA = mix(-0.58, 0.14, spread) - dive * 0.78 + flap * (0.4 + 0.6 * spread) + sin(t * 2.3 + sg) * 0.04;
    for (int i = 0; i < 8; i++){
      float fi = float(i);
      float a = baseA + fi * mix(0.018, 0.132, spread) * (1.0 - dive * 0.32);
      float len = (0.68 + 0.46 * sin(fi / 7.0 * 3.14159)) * (1.0 - dive * 0.22);
      vec2 dir = vec2(sg * cos(a), sin(a));
      vec2 mid = sh + dir * (len * 0.52) + vec2(0.0, 0.07 * spread);
      vec2 tip = sh + dir * len + vec2(0.0, 0.16 * spread + 0.05 * sin(t * 6.0 + fi * 1.3));
      float r0 = 0.040 - fi * 0.0015;
      d = min(d, sdSeg(p, sh, mid, r0, r0 * 0.62));
      d = min(d, sdSeg(p, mid, tip, r0 * 0.62, 0.0));
    }
    vec2 wm = sh + vec2(sg * mix(0.10, 0.20, spread), mix(-0.09, 0.05, spread));
    d = min(d, length(p - wm) - mix(0.075, 0.105, spread));
  }
  return d;
}

void main(){
  vec2 p0 = vec2(vP.x * uAspect, vP.y);
  vec3 ro = uCamLocal;
  vec3 rd = normalize(vec3(p0, 0.0) - ro);
  float zT = 0.17;
  float t0 = (-zT - ro.z) / rd.z;
  float t1 = ( zT - ro.z) / rd.z;
  float dt = (t1 - t0) / float(PSTEPS);
  vec3 acc = vec3(0.0);
  float revealY = mix(-1.30, 1.20, clamp(uRise, 0.0, 1.0));
  for (int i = 0; i < PSTEPS; i++){
    vec3 q = ro + rd * (t0 + (float(i) + 0.5) * dt);
    vec2 p = q.xy;
    float bd = sdBird(p, uT, uSpread, uDive, uScream);
    float n1 = vnoise3(vec3(p * 2.4 + vec2(0.0, -uT * 2.0), q.z * 1.4 + uT * 0.5));
    float n2 = vnoise3(vec3(p * 5.8 + vec2(uT * 0.7, -uT * 3.2), q.z * 2.4 - uT));
    float dd = bd + (n1 - 0.5) * 0.19 + (n2 - 0.5) * 0.07;
    float rv = smoothstep(0.22, 0.0, p.y - revealY + (n1 - 0.5) * 0.55);
    float core = smoothstep(0.022, -0.045, dd);
    float wisp = smoothstep(0.20, -0.02, dd) * smoothstep(0.48, 0.82, n2);
    float aura = exp(-max(bd, 0.0) * 10.0) * smoothstep(0.35, 0.85, n1) * 0.07;
    float dens = max(core, wisp * 0.50) + aura;
    float hot = smoothstep(0.09, -0.06, bd);
    float filament = smoothstep(0.018, -0.028, bd);
    float headG = exp(-length(p - vec2(0.10, 0.48)) * 4.0);
    float temp = clamp(hot * (0.30 + 0.42 * n2) + filament * 0.24 + uScream * headG * 0.35, 0.0, 1.05);
    vec3 c = fireRamp(temp);
    c += vec3(1.7, 0.12, 0.78) * (1.0 - hot) * wisp * 0.55;
    float zf = 1.0 - 0.30 * abs(q.z) / zT;
    acc += c * dens * zf * dt * rv;
  }
  acc *= uFade * uIntensity * 1.5;
  gl_FragColor = vec4(acc, 1.0);
}
`;

const PHOENIX_FRAG_LOW = PHOENIX_FRAG.replace(/\$\{GLSL_COMMON\}/, GLSL_COMMON);

/* ---- burning calligraphy ribbon ------------------------------------------------------ */

const RIBBON_VERT = /* glsl */ `
varying vec2 vUv;
void main(){
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const RIBBON_FRAG = /* glsl */ `
precision highp float;
uniform float uT, uDur, uSeed, uIntensity, uReveal, uGain;
varying vec2 vUv;
${GLSL_COMMON}
void main(){
  float u = vUv.x;
  float v = vUv.y;
  float life = clamp(uT / max(uDur, 0.001), 0.0, 1.0);
  float write = smoothstep(uReveal + 0.05, uReveal - 0.10, u);
  float taper = pow(max(sin(clamp(u, 0.0, 1.0) * 3.14159), 0.0), 0.55);
  vec2 q = vec2(u * 5.0 - uT * 2.4 + uSeed * 4.3, v * 1.5 + uSeed * 2.1);
  float n1 = fbm(q * 2.0 + vec2(0.0, -uT * 1.4));
  float n2 = fbm(q * 6.5 + vec2(-uT * 1.9, 3.1));
  float w = 0.50 + 0.50 * taper;
  float ragged = (n1 - 0.5) * 0.55 + (n2 - 0.5) * 0.22;
  float radial = abs(v) + ragged * 0.45;
  float body = smoothstep(w, w - 0.42, radial);
  float core = smoothstep(w * 0.55, 0.0, abs(v));
  float frontU = life * 1.5 - 0.24 + (n1 - 0.5) * 0.4;
  float burn = u - frontU;
  float alive = smoothstep(0.0, 0.08, burn);
  float edge = exp(-abs(burn) * 26.0);
  float temp = clamp(core * 0.62 + (n2 - 0.45) * 0.42 + edge * 0.9 + body * 0.16, 0.0, 1.2);
  vec3 c = fireRamp(temp);
  c += vec3(1.5, 0.14, 0.20) * (1.0 - core) * body * 0.55;
  c += vec3(1.7, 0.10, 0.75) * (1.0 - core) * smoothstep(0.55, 0.95, radial) * body * 0.22;
  float fleck = step(0.88, vnoise(q * 11.0)) * smoothstep(0.12, 0.5, radial) * body;
  c += vec3(2.8, 0.95, 0.2) * fleck * 0.9;
  float lead = exp(-abs(v) * 5.5) * exp(-(1.0 - u) * 12.0) * (1.0 - smoothstep(0.55, 0.75, life));
  c += fireRamp(1.0) * lead * 0.7;
  float a = body * alive * write * (0.50 + 0.95 * core) * (0.40 + 0.95 * n1);
  float fade = smoothstep(1.0, 0.80, life);
  gl_FragColor = vec4(c * a * fade * uIntensity * uGain, 1.0);
}
`;

/* ---- ground sigil -------------------------------------------------------------------- */

const SIGIL_VERT = RIBBON_VERT;

const SIGIL_FRAG = /* glsl */ `
precision highp float;
uniform float uT, uProg, uFade, uIntensity, uSeed;
varying vec2 vUv;
${GLSL_COMMON}
void main(){
  vec2 p = (vUv - 0.5) * 2.0;
  float r = length(p);
  if (r > 1.0) discard;
  float a = atan(p.y, p.x);
  float line = 0.0;
  line += smoothstep(0.016, 0.0, abs(r - 0.90)) * 1.0;
  line += smoothstep(0.009, 0.0, abs(r - 0.83)) * 0.6;
  line += smoothstep(0.011, 0.0, abs(r - 0.34)) * 0.75;
  float ticks = step(0.45, fract((a + uT * 0.35) / 6.2831853 * 40.0));
  line += smoothstep(0.014, 0.0, abs(r - 0.865)) * ticks * 0.9;
  float rays = pow(abs(cos(a * 6.0 + uT * 0.75)), 10.0);
  float band = smoothstep(0.38, 0.46, r) * smoothstep(0.84, 0.62, r);
  float petals = rays * band * (0.55 + 0.6 * (1.0 - r));
  petals *= smoothstep(0.10, 0.48, fbm(vec2(a * 6.0 + uT * 0.9, r * 5.0 - uT * 2.2) + uSeed) + 0.28);
  line += petals * 1.6;
  float swirl = pow(abs(sin(a * 3.0 + r * 8.0 - uT * 2.4)), 8.0) * smoothstep(0.36, 0.30, r) * smoothstep(0.07, 0.15, r);
  line += swirl * 1.1;
  float glyph = pow(abs(sin(a * 2.0 - uT * 1.3 + r * 5.0)), 5.0) * smoothstep(0.26, 0.20, r) * smoothstep(0.10, 0.16, r);
  line += glyph * 1.0;
  float core = exp(-r * r * 22.0) * 0.8;
  float rev = smoothstep(uProg + 0.06, uProg - 0.03, r);
  float sweep = exp(-abs(r - uProg) * 42.0) * uProg;
  float n2 = fbm(p * 5.0 + uT * 0.4 + uSeed);
  float e = line * rev * (0.55 + 0.75 * n2) + core * rev * 0.8 + sweep * (0.35 + line * 2.2);
  float temp = clamp(0.36 + 0.4 * n2 + 0.28 * line, 0.0, 1.0);
  vec3 c = fireRamp(temp) * e * 1.6;
  c += vec3(1.6, 0.10, 0.72) * petals * 0.20 * rev;
  gl_FragColor = vec4(c * uFade * uIntensity, 1.0);
}
`;

/* ---- shockwave rings ----------------------------------------------------------------- */

const RING_FRAG = /* glsl */ `
precision highp float;
uniform float uT, uProg, uSeed, uIntensity, uWidth;
varying vec2 vUv;
${GLSL_COMMON}
void main(){
  vec2 p = (vUv - 0.5) * 2.0;
  float r = length(p);
  if (r > 1.0) discard;
  float a = atan(p.y, p.x);
  float pr = clamp(uProg, 0.0, 1.0);
  float rad = mix(0.06, 0.94, pow(pr, 0.62));
  float width = mix(0.24, 0.025, pr) * uWidth;
  float n = fbm(vec2(a * 3.0, uSeed * 5.0 + uT * 2.4));
  float n2 = fbm(vec2(a * 8.0 - uT * 3.0, r * 6.0 + uSeed));
  float rr = r - rad + (n - 0.5) * 0.10;
  float ring = smoothstep(width, 0.0, abs(rr));
  float trail = smoothstep(rad, rad - 0.20 * (1.0 - pr), r) * smoothstep(rad - 0.42, rad - 0.05, r) * 0.07;
  float temp = clamp(0.10 + ring * (0.34 + 0.42 * n2) + (n2 - 0.5) * 0.16, 0.0, 1.0);
  vec3 c = fireRamp(temp) * ring * (0.65 + 0.75 * n2);
  c += fireRamp(0.22) * trail * (0.5 + 0.6 * n2);
  float fade = smoothstep(1.0, 0.72, pr);
  gl_FragColor = vec4(c * fade * uIntensity * 1.15, 1.0);
}
`;

/* ---- fire dome shell (SDF-ish displacement + fresnel) -------------------------------- */

const SHELL_VERT = /* glsl */ `
precision highp float;
uniform float uT, uProg, uSeed;
varying vec3 vN;
varying vec3 vView;
varying vec3 vP;
${GLSL_COMMON}
void main(){
  vec3 p = position;
  float n = vnoise3(p * 3.0 + vec3(uSeed * 7.0, uT * 1.6, -uT * 2.2));
  p += normal * (n - 0.34) * mix(0.42, 0.08, clamp(uProg, 0.0, 1.0));
  vP = p;
  vN = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}
`;

const SHELL_FRAG = /* glsl */ `
precision highp float;
uniform float uT, uProg, uSeed, uIntensity;
varying vec3 vN;
varying vec3 vView;
varying vec3 vP;
${GLSL_COMMON}
void main(){
  float fres = 1.0 - abs(dot(normalize(vN), normalize(vView)));
  float n = fbm(vP.xy * 2.4 + vP.z * 1.6 + vec2(uT * 1.3, -uT * 2.1));
  float n2 = fbm(vP.zy * 3.6 + vec2(-uT * 1.8, uT * 0.9));
  float rim = pow(fres, 2.0) * 0.95;
  float veins = pow(n, 3.0) * 0.55 * (1.0 - 0.45 * fres);
  float shell = rim + veins;
  float holes = smoothstep(0.28, 0.62, n2 + (1.0 - uProg) * 0.30);
  float a = shell * holes * smoothstep(1.0, 0.55, uProg);
  float temp = clamp(0.20 + shell * 0.46 + n * 0.18, 0.0, 1.0);
  vec3 c = fireRamp(temp) * a * uIntensity * 0.34;
  c += vec3(1.6, 0.12, 0.75) * pow(fres, 4.0) * holes * 0.10 * uIntensity;
  gl_FragColor = vec4(c, 1.0);
}
`;

/* ---- scorch decal + ember cracks ----------------------------------------------------- */

const SCORCH_FRAG = /* glsl */ `
precision highp float;
uniform float uFade, uSeed;
varying vec2 vUv;
${GLSL_COMMON}
void main(){
  vec2 p = (vUv - 0.5) * 2.0;
  float r = length(p);
  if (r > 1.0) discard;
  float a = atan(p.y, p.x);
  float n = fbm(p * 3.2 + uSeed * 3.1);
  float n2 = fbm(p * 8.0 - uSeed);
  float mask = smoothstep(0.95, 0.40, r + (n - 0.5) * 0.6);
  float marks = pow(abs(sin(a * 4.0 + r * 9.0 + n2 * 3.0)), 10.0) * smoothstep(0.85, 0.25, r);
  float alpha = clamp(mask * (0.72 + 0.28 * n2) + marks * 0.3 * mask, 0.0, 1.0);
  gl_FragColor = vec4(vec3(0.010, 0.005, 0.005), alpha * 0.92 * uFade);
}
`;

const CRACK_FRAG = /* glsl */ `
precision highp float;
uniform float uT, uFade, uSeed, uIntensity;
varying vec2 vUv;
${GLSL_COMMON}
void main(){
  vec2 p = (vUv - 0.5) * 2.0;
  float r = length(p);
  if (r > 1.0) discard;
  float a = atan(p.y, p.x);
  float n = fbm(p * 4.0 + uSeed * 2.3);
  float c1 = pow(abs(sin(a * 5.0 + r * 8.0 + n * 4.0)), 18.0);
  float c2 = pow(abs(sin(a * 3.0 - r * 13.0 + n * 6.0)), 24.0);
  float m = smoothstep(0.92, 0.12, r) * (c1 + c2 * 0.7);
  float pulse = 0.55 + 0.45 * sin(uT * 3.0 + r * 6.0 - uSeed);
  vec3 c = fireRamp(0.45 + 0.35 * pulse) * m * pulse * 1.8;
  gl_FragColor = vec4(c * uIntensity * uFade, 1.0);
}
`;

/* ---- embers / feathers --------------------------------------------------------------- */

const PART_VERT = /* glsl */ `
precision highp float;
attribute vec3 aPos;
attribute vec3 aVel;
attribute vec4 aData;
uniform float uTime;
varying vec2 vUv;
varying vec4 vData;
void main(){
  float kind = aData.w;
  vec4 mv = viewMatrix * vec4(aPos, 1.0);
  vec2 q = position.xy;
  float size = aData.x;
  if (kind < 0.5) {
    vec2 vv = (viewMatrix * vec4(aVel, 0.0)).xy;
    float spd = length(vv);
    vec2 dir = spd > 1e-4 ? vv / spd : vec2(0.0, 1.0);
    vec2 perp = vec2(-dir.y, dir.x);
    float stretch = 1.0 + min(spd * 0.20, 5.5);
    mv.xy += dir * q.y * size * stretch + perp * q.x * size * 0.60;
  } else {
    float ang = aData.z * 6.2831 + uTime * (aData.z - 0.5) * 9.0;
    float c = cos(ang), s = sin(ang);
    vec2 qq = vec2(c * q.x - s * q.y, s * q.x + c * q.y);
    mv.xy += qq * size;
  }
  vUv = q;
  vData = aData;
  gl_Position = projectionMatrix * mv;
}
`;

const PART_FRAG = /* glsl */ `
precision highp float;
uniform float uTime;
varying vec2 vUv;
varying vec4 vData;
${GLSL_COMMON}
void main(){
  vec2 p = vUv;
  float kind = vData.w;
  float alpha = vData.y;
  float seed = vData.z;
  vec3 col;
  if (kind < 0.5) {
    float d = length(p);
    float core = exp(-d * d * 9.0);
    float glow = exp(-d * d * 2.4) * 0.32;
    float flick = 0.72 + 0.28 * sin(seed * 50.0 + uTime * 32.0);
    col = fireRamp(clamp(core * 1.05, 0.0, 1.0)) * (core + glow) * flick * 1.05;
  } else if (kind < 1.5) {
    float y = p.y;
    float x = p.x;
    float width = (0.42 + 0.20 * sin(y * 5.0 + seed * 3.0)) * smoothstep(-1.0, 0.85, y) * (1.0 - smoothstep(0.50, 1.0, y));
    float body = smoothstep(width, width - 0.26, abs(x));
    float barbs = 0.68 + 0.32 * sin(y * 15.0 + x * 5.0 + seed * 9.0);
    float rach = exp(-abs(x) * 13.0);
    float temp = clamp(body * (0.52 + 0.42 * rach) + rach * 0.30, 0.0, 1.0);
    col = fireRamp(temp * 0.92) * (body * barbs + rach * 0.9) * 1.8;
  } else {
    float d = length(p * vec2(1.0, 1.45));
    float body = smoothstep(0.92, 0.42, d + 0.22 * sin(seed * 30.0 + p.x * 4.0));
    col = vec3(0.95, 0.24, 0.07) * body * 1.1;
  }
  gl_FragColor = vec4(col * alpha, 1.0);
}
`;

/* ------------------------------------------------------------------------------------ */
/* geometry helpers                                                                     */
/* ------------------------------------------------------------------------------------ */

function ribbonGeometry(
  curve: (u: number, out: THREE.Vector2) => void,
  width: (u: number) => number,
  seg = 64,
): THREE.BufferGeometry {
  const pos = new Float32Array((seg + 1) * 2 * 3);
  const uv = new Float32Array((seg + 1) * 2 * 2);
  const idx: number[] = [];
  const a = new THREE.Vector2();
  const b = new THREE.Vector2();
  for (let i = 0; i <= seg; i++) {
    const u = i / seg;
    curve(u, a);
    curve(Math.min(1, u + 0.005), b);
    let tx = b.x - a.x;
    let ty = b.y - a.y;
    const l = Math.hypot(tx, ty) || 1;
    tx /= l;
    ty /= l;
    const nx = -ty;
    const ny = tx;
    const w = width(u);
    const o = i * 6;
    pos[o] = a.x - nx * w;
    pos[o + 1] = a.y - ny * w;
    pos[o + 2] = 0;
    pos[o + 3] = a.x + nx * w;
    pos[o + 4] = a.y + ny * w;
    pos[o + 5] = 0;
    const uo = i * 4;
    uv[uo] = u;
    uv[uo + 1] = -1;
    uv[uo + 2] = u;
    uv[uo + 3] = 1;
    if (i < seg) {
      const k = i * 2;
      idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

type RibbonKind = 'claw' | 'trail' | 'wing' | 'pillar';

function makeRibbonGeometry(kind: RibbonKind, seed: number): THREE.BufferGeometry {
  const rnd = mulberry32(seed * 7919 + 13);
  const skew = (rnd() - 0.5) * 0.5;
  if (kind === 'claw') {
    return ribbonGeometry(
      (u, o) => {
        o.set(-1.25 + 2.5 * u, -0.62 + 1.22 * Math.pow(Math.sin(u * Math.PI), 0.78) + skew * (u - 0.5) * 1.6);
      },
      (u) => 0.30 * Math.pow(Math.max(Math.sin(u * Math.PI), 0), 0.55) + 0.02,
      64,
    );
  }
  if (kind === 'trail') {
    return ribbonGeometry(
      (u, o) => o.set(-1 + 2 * u, 0.20 * Math.sin(u * Math.PI) * Math.sin(u * 4.0 + seed)),
      (u) => 0.40 * (0.30 + 0.70 * Math.pow(Math.max(Math.sin(u * Math.PI), 0), 0.5)),
      64,
    );
  }
  if (kind === 'wing') {
    return ribbonGeometry(
      (u, o) => o.set(-1 + 2 * u, -0.50 + 1.25 * u * u + 0.45 * Math.sin(u * Math.PI)),
      (u) => 0.36 * (1 - u * 0.45) * Math.pow(Math.max(Math.sin(u * Math.PI), 0), 0.35) + 0.02,
      64,
    );
  }
  return ribbonGeometry(
    (u, o) => o.set(-1 + 2 * u, 0.14 * Math.sin(u * Math.PI)),
    (u) => 0.48 * Math.pow(Math.max(Math.sin(u * Math.PI), 0), 0.5) + 0.02,
    64,
  );
}

/* ------------------------------------------------------------------------------------ */
/* pool types                                                                           */
/* ------------------------------------------------------------------------------------ */

interface Slash {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  active: boolean;
  t: number;
  dur: number;
  revealDur: number;
  from: THREE.Vector3;
  to: THREE.Vector3;
  moveDur: number;
  flying: boolean;
  spin: number;
  size: number;
}

interface RingFx {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  active: boolean;
  t: number;
  dur: number;
  billboard: boolean;
  spin: number;
}

interface ShellFx {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  active: boolean;
  t: number;
  dur: number;
  radius: number;
}

interface SigilFx {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  active: boolean;
  t: number;
  dur: number;
  riseDur: number;
  spin: number;
}

interface ScorchFx {
  decal: THREE.Mesh;
  decalMat: THREE.ShaderMaterial;
  crack: THREE.Mesh;
  crackMat: THREE.ShaderMaterial;
  active: boolean;
  t: number;
  dur: number;
}

interface PhoenixState {
  active: boolean;
  pos: THREE.Vector3;
  height: number;
  rise: number;
  spread: number;
  dive: number;
  scream: number;
  fade: number;
  visible: boolean;
}

const MAX_PARTICLES = 1500;

/* ------------------------------------------------------------------------------------ */
/* main class                                                                           */
/* ------------------------------------------------------------------------------------ */

export class PhoenixFireLab {
  readonly group = new THREE.Group();
  readonly post: PhoenixPostState = {
    heat: 0, heatX: 0.5, heatY: 0.5, chroma: 0, radial: 0, flash: 0, zoom: 0, impact: 0, bloom: 1,
  };
  trauma = 0;
  activeSlot: 0 | PhoenixSlot = 0;
  t = 0;
  duration = 0;
  charge = 1;
  clock = 0;

  private origin: THREE.Vector3;
  private forward: THREE.Vector3;
  private right: THREE.Vector3;
  private targets: THREE.Vector3[];
  private onHit?: (target: number, power: number) => void;

  private fired = new Set<string>();
  private pending: { at: number; fn: () => void }[] = [];
  private hitHold = 0;

  private phoenix!: { mesh: THREE.Mesh; mat: THREE.ShaderMaterial };
  private ph: PhoenixState = {
    active: false, pos: V3(), height: 11, rise: 0, spread: 0, dive: 0, scream: 0, fade: 0, visible: false,
  };

  private slashes: Slash[] = [];
  private rings: RingFx[] = [];
  private shells: ShellFx[] = [];
  private sigils: SigilFx[] = [];
  private scorches: ScorchFx[] = [];

  private partMesh!: THREE.Mesh;
  private partGeo!: THREE.InstancedBufferGeometry;
  private partMat!: THREE.ShaderMaterial;
  private pPos = new Float32Array(MAX_PARTICLES * 3);
  private pVel = new Float32Array(MAX_PARTICLES * 3);
  private pData = new Float32Array(MAX_PARTICLES * 4);
  private pLife = new Float32Array(MAX_PARTICLES);
  private pMax = new Float32Array(MAX_PARTICLES);
  private pSize = new Float32Array(MAX_PARTICLES);
  private pSeed = new Float32Array(MAX_PARTICLES);
  private pKind = new Float32Array(MAX_PARTICLES);
  private pGrav = new Float32Array(MAX_PARTICLES);
  private pDrag = new Float32Array(MAX_PARTICLES);
  private pCursor = 0;

  private lastCam: THREE.Camera | null = null;
  private tmp = V3();
  private tmp2 = V3();
  private tmp3 = V3();

  constructor(opts: PhoenixLabOptions = {}) {
    this.origin = (opts.origin ?? V3(0, 0, 0)).clone();
    this.forward = (opts.forward ?? V3(0, 0, -1)).clone().normalize();
    this.right = this.forward.clone().cross(V3(0, 1, 0)).normalize();
    this.targets = opts.targets
      ? opts.targets.map((p) => p.clone())
      : [-3.2, 0, 3.2].map((x) => this.origin.clone().addScaledVector(this.forward, 9).addScaledVector(this.right, x));
    this.onHit = opts.onHit;

    this.buildPhoenix();
    this.buildPools();
    this.buildParticles();
    for (const t of this.targets) t.y = this.origin.y;
  }

  /* ---------------- construction ---------------- */

  private buildPhoenix() {
    const steps = 11;
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uT: { value: 0 }, uRise: { value: 0 }, uSpread: { value: 0 }, uDive: { value: 0 }, uScream: { value: 0 },
        uFade: { value: 0 }, uAspect: { value: 1.3 }, uIntensity: { value: 1 }, uSeed: { value: 1 },
        uCamLocal: { value: new THREE.Vector3(0, 0, 10) },
      },
      vertexShader: PHOENIX_VERT,
      fragmentShader: PHOENIX_FRAG_LOW.replaceAll('PSTEPS', String(steps)),
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = 5;
    this.group.add(mesh);
    this.phoenix = { mesh, mat };
  }

  private buildPools() {
    // slashes
    for (let i = 0; i < 10; i++) {
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uT: { value: 0 }, uDur: { value: 1 }, uSeed: { value: i }, uIntensity: { value: 1 },
          uReveal: { value: 1 }, uGain: { value: 1 },
        },
        vertexShader: RIBBON_VERT,
        fragmentShader: RIBBON_FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(makeRibbonGeometry('claw', i + 1), mat);
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.renderOrder = 4;
      this.group.add(mesh);
      this.slashes.push({
        mesh, mat, active: false, t: 0, dur: 1, revealDur: 0.2,
        from: V3(), to: V3(), moveDur: 0.3, flying: false, spin: 0, size: 1,
      });
    }

    // rings
    const ringGeo = new THREE.PlaneGeometry(1, 1);
    for (let i = 0; i < 10; i++) {
      const mat = new THREE.ShaderMaterial({
        uniforms: { uT: { value: 0 }, uProg: { value: 0 }, uSeed: { value: i }, uIntensity: { value: 1 }, uWidth: { value: 1 } },
        vertexShader: RIBBON_VERT,
        fragmentShader: RING_FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(ringGeo, mat);
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.renderOrder = 3;
      this.group.add(mesh);
      this.rings.push({ mesh, mat, active: false, t: 0, dur: 0.5, billboard: false, spin: 0 });
    }

    // shells
    const shellGeo = new THREE.SphereGeometry(1, 44, 26);
    for (let i = 0; i < 4; i++) {
      const mat = new THREE.ShaderMaterial({
        uniforms: { uT: { value: 0 }, uProg: { value: 0 }, uSeed: { value: i * 3.1 }, uIntensity: { value: 1 } },
        vertexShader: SHELL_VERT,
        fragmentShader: SHELL_FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(shellGeo, mat);
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.renderOrder = 2;
      this.group.add(mesh);
      this.shells.push({ mesh, mat, active: false, t: 0, dur: 0.6, radius: 1 });
    }

    // sigils
    const sigilGeo = new THREE.PlaneGeometry(1, 1);
    for (let i = 0; i < 3; i++) {
      const mat = new THREE.ShaderMaterial({
        uniforms: { uT: { value: 0 }, uProg: { value: 0 }, uFade: { value: 1 }, uIntensity: { value: 1 }, uSeed: { value: i * 2.7 } },
        vertexShader: SIGIL_VERT,
        fragmentShader: SIGIL_FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(sigilGeo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.renderOrder = 1;
      this.group.add(mesh);
      this.sigils.push({ mesh, mat, active: false, t: 0, dur: 2, riseDur: 0.5, spin: 1 });
    }

    // scorches
    const scGeo = new THREE.PlaneGeometry(1, 1);
    for (let i = 0; i < 6; i++) {
      const decalMat = new THREE.ShaderMaterial({
        uniforms: { uFade: { value: 1 }, uSeed: { value: i * 1.7 } },
        vertexShader: RIBBON_VERT,
        fragmentShader: SCORCH_FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: THREE.NormalBlending,
        side: THREE.DoubleSide,
      });
      const crackMat = new THREE.ShaderMaterial({
        uniforms: { uT: { value: 0 }, uFade: { value: 1 }, uSeed: { value: i * 1.7 }, uIntensity: { value: 1 } },
        vertexShader: RIBBON_VERT,
        fragmentShader: CRACK_FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const decal = new THREE.Mesh(scGeo, decalMat);
      decal.rotation.x = -Math.PI / 2;
      decal.frustumCulled = false;
      decal.visible = false;
      decal.renderOrder = 0;
      const crack = new THREE.Mesh(scGeo, crackMat);
      crack.rotation.x = -Math.PI / 2;
      crack.frustumCulled = false;
      crack.visible = false;
      crack.renderOrder = 1;
      this.group.add(decal, crack);
      this.scorches.push({ decal, decalMat, crack, crackMat, active: false, t: 0, dur: 3 });
    }
  }

  private buildParticles() {
    const base = new THREE.PlaneGeometry(2, 2);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = base.index;
    geo.setAttribute('position', base.getAttribute('position'));
    geo.setAttribute('uv', base.getAttribute('uv'));
    geo.setAttribute('aPos', new THREE.InstancedBufferAttribute(this.pPos, 3));
    geo.setAttribute('aVel', new THREE.InstancedBufferAttribute(this.pVel, 3));
    geo.setAttribute('aData', new THREE.InstancedBufferAttribute(this.pData, 4));
    geo.instanceCount = MAX_PARTICLES;
    this.partGeo = geo;
    this.partMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: PART_VERT,
      fragmentShader: PART_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.partMesh = new THREE.Mesh(geo, this.partMat);
    this.partMesh.frustumCulled = false;
    this.partMesh.renderOrder = 6;
    this.group.add(this.partMesh);
  }

  /* ---------------- public API ---------------- */

  /** Point the lab at a new world frame: caster ground point, flat aim, and target points. */
  setFrame(origin: THREE.Vector3, forward: THREE.Vector3, targets: THREE.Vector3[]) {
    this.origin.copy(origin);
    this.forward.copy(forward);
    if (this.forward.lengthSq() < 1e-6) this.forward.set(0, 0, -1);
    this.forward.normalize();
    this.right.copy(this.forward).cross(V3(0, 1, 0)).normalize();
    for (let i = 0; i < this.targets.length; i++) {
      const src = targets[Math.min(i, Math.max(0, targets.length - 1))] ?? this.targets[i];
      if (src) this.targets[i].copy(src);
      this.targets[i].y = this.origin.y;
    }
  }

  trigger(slot: PhoenixSlot, opts: { charge?: number } = {}) {
    this.activeSlot = slot;
    this.t = 0;
    this.duration = PHOENIX_ATTACKS[slot].dur;
    this.charge = clamp(opts.charge ?? 1, 0, 1);
    this.fired.clear();
    this.pending.length = 0;
    this.hitHold = 0;
    this.trauma = Math.max(this.trauma, 0.05);

    // reset per-attack actors
    this.ph.active = false;
    this.ph.visible = false;
    this.phoenix.mesh.visible = false;

    if (slot === 1) {
      this.spawnSigil(this.origin, 5.0, 0.75, 0.22, 1, 0.7);
    } else if (slot === 2) {
      this.spawnSigil(this.origin, 10.5, 2.6, 0.5, 1, 1.0);
    } else {
      this.spawnSigil(this.origin, 12.0, 3.6, 0.45, 1, 1.0);
    }
  }

  cancel() {
    this.activeSlot = 0;
    this.ph.visible = false;
    this.phoenix.mesh.visible = false;
  }

  /** Frame update. dt is real seconds. Returns nothing; read post/trauma after. */
  update(dt: number, camera: THREE.Camera) {
    this.lastCam = camera;
    this.clock += dt;
    dt = Math.min(dt, 0.05);

    if (this.activeSlot) {
      const ts = this.hitHold > 0 ? 0 : this.timeScale(this.t);
      this.t += dt * ts;
      if (this.activeSlot === 1) this.updateSlot1();
      else if (this.activeSlot === 2) this.updateSlot2();
      else this.updateSlot3();

      // pending scripted callbacks
      if (this.pending.length) {
        const due = this.pending.filter((p) => p.at <= this.t);
        if (due.length) {
          this.pending = this.pending.filter((p) => p.at > this.t);
          for (const p of due) p.fn();
        }
      }
      if (this.t >= this.duration) {
        this.activeSlot = 0;
      }
    }

    this.updatePhoenix(camera);
    this.updateSlashes(dt, camera);
    this.updateRings(dt, camera);
    this.updateShells(dt);
    this.updateSigils(dt);
    this.updateScorches(dt);
    this.updateParticles(dt);
    this.updatePost(dt, camera);

    // decay
    this.trauma = Math.max(0, this.trauma - dt * 1.7);
  }

  private timeScale(t: number): number {
    if (this.activeSlot !== 3) return 1;
    if (t >= 1.64 && t < 1.90) return 0.38;
    return 1;
  }

  private once(key: string, at: number, fn: () => void) {
    if (this.t >= at && !this.fired.has(key)) {
      this.fired.add(key);
      fn();
    }
  }

  /* ---------------- slot 1 : TALON CINDER ---------------- */

  private updateSlot1() {
    const t = this.t;
    const dur = this.duration;
    const n = Math.min(3, this.targets.length);
    for (let i = 0; i < n; i++) {
      const at = 0.02 + i * 0.085;
      this.once('s' + i, at, () => {
        const target = this.targets[i].clone().add(V3(0, 1.75 + (i % 2) * 0.25, 0));
        const start = this.origin
          .clone()
          .addScaledVector(this.forward, 2.2)
          .addScaledVector(this.right, (i - 1) * 0.9)
          .add(V3(0, 2.0, 0));
        const roll = (i % 2 === 0 ? 1 : -1) * (0.5 + 0.15 * i);
        this.spawnSlashFly('claw', start, target, roll, 1.9 + (i % 2) * 0.25, 1.05 + i * 0.06, 0.12, 1.25, 1.15, 3.1 + i * 0.25, 0.24);
        // trail sparks at launch
        this.emitBurst(start, 10, 2, 5, { life: 0.35, size: 0.05, kind: 0, dir: this.forward, cone: 0.6 });
        this.once('h' + i, at + 0.24, () => {
          const hitPos = this.targets[i].clone().add(V3(0, 1.9, 0));
          this.spawnRing(hitPos, 2.4, 0.42, 0.3 + i * 0.13, 1.0, true, 1.1);
          this.emitBurst(hitPos, 26, 3, 11, { life: 0.55, size: 0.07, kind: 0, dir: this.forward, cone: 1.4 });
          this.emitFeathers(hitPos, 3, 5, 9, 0.6);
          this.spawnScorch(this.targets[i], 2.6, 1.4, 0.2 + i * 0.05);
          this.hitHold = Math.max(this.hitHold, 0.03);
          this.trauma = Math.max(this.trauma, 0.22);
          this.onHit?.(i, 0.34);
        });
      });
    }
    // ignition burst: the claw marks all ignite at once
    this.once('ignite', 0.44, () => {
      for (let i = 0; i < n; i++) {
        const hitPos = this.targets[i].clone().add(V3(0, 1.9, 0));
        this.spawnRing(hitPos, 4.6, 0.55, i + 3, 0.9, true, 0.8);
        this.emitBurst(hitPos, 16, 4, 13, { life: 0.8, size: 0.08, kind: 0, dir: V3(0, 1, 0), cone: 2.4 });
      }
      this.post.flash = Math.max(this.post.flash, 0.22);
      this.post.heat = Math.max(this.post.heat, 0.9);
      this.focusHeat(this.targets[1] ?? this.targets[0]);
      this.trauma = Math.max(this.trauma, 0.4);
    });
    // dying embers
    if (t < 1.05) {
      const k = Math.floor(t * 60);
      if (k !== this.lastEmit) {
        this.lastEmit = k;
        const c = this.origin.clone().addScaledVector(this.forward, 4.5).add(V3(0, 1.2 + Math.sin(this.clock * 3) * 0.5, 0));
        this.emitBurst(c, 2, 0.4, 1.6, { life: 0.9, size: 0.045, kind: 2, dir: V3(0, 1, 0), cone: 1.2, grav: -0.4 });
      }
    }
    if (t >= dur) this.clearSlotBasics();
  }

  private lastEmit = -1;

  /* ---------------- slot 2 : SUNRISE BARRAGE ---------------- */

  private updateSlot2() {
    const t = this.t;
    const n = Math.min(3, this.targets.length);
    const hover = this.origin.clone().addScaledVector(this.forward, 2.2).add(V3(0, 4.4, 0));

    // phoenix lifecycle
    const riseT = clamp((t - 0.28) / 0.55);
    const spreadT = smoothstep(0.60, 1.08, t);
    const fadeOut = 1 - smoothstep(2.42, 2.82, t);
    const scream = clamp(1 - Math.abs(t - 1.04) / 0.26, 0, 1);
    const hoverBob = Math.sin(this.clock * 2.2) * 0.18;
    this.ph.active = t > 0.28;
    this.ph.visible = this.ph.active && fadeOut > 0.001;
    this.ph.pos.copy(hover).add(V3(0, hoverBob + (1 - easeOutCubic(riseT)) * -4.6, 0));
    this.ph.height = 9.6;
    this.ph.rise = easeOutCubic(riseT);
    this.ph.spread = spreadT + 0.06 * Math.sin(this.clock * 5.0) * spreadT;
    this.ph.dive = 0;
    this.ph.scream = scream;
    this.ph.fade = fadeOut;

    // charge gather
    if (t < 0.6) {
      const k = Math.floor(t * 60);
      if (k !== this.lastEmit) {
        this.lastEmit = k;
        const a = this.clock * 9;
        const p = this.origin.clone().add(V3(Math.cos(a) * 3.4, 0.25 + Math.sin(a * 1.7) * 0.4, Math.sin(a) * 3.4));
        const to = this.origin.clone().add(V3(0, 1.6, 0));
        const vel = to.sub(p).normalize().multiplyScalar(6.5 + Math.random() * 2);
        this.emit(p, vel, 0.5, 0.055, 0, 0, 0.2);
      }
    }

    this.once('scream', 1.02, () => {
      const head = this.ph.pos.clone().add(V3(this.forward.x * 0.5, 0.5, this.forward.z * 0.5));
      this.spawnRing(head, 7.5, 0.55, 2.1, 1.1, true, 0.9);
      this.spawnRing(head, 11.0, 0.75, 3.7, 0.65, true, 1.3);
      this.emitBurst(head, 60, 6, 20, { life: 0.7, size: 0.07, kind: 0, dir: this.forward, cone: 2.8 });
      this.emitFeathers(head, 9, 5, 11, 0.9);
      this.post.heat = 1.15;
      this.focusHeat(head);
      this.post.flash = Math.max(this.post.flash, 0.18);
      this.post.chroma = Math.max(this.post.chroma, 0.35);
      this.trauma = Math.max(this.trauma, 0.32);
    });

    // feather volleys
    const volleys = 2 + Math.round(this.charge * 2);
    for (let v = 0; v < volleys; v++) {
      const at = 1.32 + v * 0.17;
      this.once('v' + v, at, () => {
        for (let i = 0; i < n; i++) {
          const from = this.ph.pos
            .clone()
            .add(V3(this.right.x * (i - 1) * 0.8, 0.4 + (v % 2) * 0.4, this.right.z * (i - 1) * 0.8));
          const target = this.targets[i].clone().add(V3((Math.random() - 0.5) * 0.8, 1.7 + (Math.random() - 0.2) * 0.7, (Math.random() - 0.5) * 0.8));
          const flight = 0.42 + v * 0.03;
          const g = 9;
          const vel = target.clone().sub(from);
          vel.y = vel.y / flight + 0.5 * g * flight;
          vel.x /= flight;
          vel.z /= flight;
          this.emit(from, vel, flight + 0.05, 0.24, 1, g, 0.05);
          // launch flash
          this.emitBurst(from, 5, 1.5, 4, { life: 0.3, size: 0.05, kind: 0, dir: vel.clone().normalize(), cone: 0.7 });
          const fireAt = at + flight - 0.02;
          this.pending.push({
            at: fireAt,
            fn: () => {
              this.spawnRing(target, 3.0, 0.42, 4 + v + i, 1.0, true, 1.0);
              this.emitBurst(target, 18, 3, 10, { life: 0.5, size: 0.065, kind: 0, cone: 2.6 });
              this.emitFeathers(target, 2, 3, 7, 0.45);
              this.spawnScorch(this.targets[i], 2.2, 1.1, 0.1 * v + i);
              this.trauma = Math.max(this.trauma, 0.1);
              this.onHit?.(i, 0.25);
            },
          });
        }
      });
    }

    // dissolve into rising embers
    if (t > 2.25 && t < 2.9) {
      const k = Math.floor(t * 60);
      if (k !== this.lastEmit) {
        this.lastEmit = k;
        const c = this.ph.pos.clone().add(V3((Math.random() - 0.5) * 7, (Math.random() - 0.5) * 5, (Math.random() - 0.5) * 3));
        this.emit(c, V3((Math.random() - 0.5) * 1.2, 2.5 + Math.random() * 3, (Math.random() - 0.5) * 1.2), 1.0, 0.055, 0, -0.6, 0.4);
      }
    }
    if (t >= this.duration) this.clearSlotBasics();
  }

  /* ---------------- slot 3 : PHOENIX DIVE / REBIRTH NOVA ---------------- */

  private impactPoint(): THREE.Vector3 {
    const mid = V3();
    const n = Math.min(3, this.targets.length);
    for (let i = 0; i < n; i++) mid.add(this.targets[i]);
    mid.multiplyScalar(1 / Math.max(1, n));
    return mid;
  }

  private updateSlot3() {
    const t = this.t;
    const n = Math.min(3, this.targets.length);
    const impact = this.impactPoint();
    const hover = this.origin.clone().addScaledVector(this.forward, 2.4).add(V3(0, 4.9, 0));

    const fadeOutDive = 1 - smoothstep(1.72, 1.90, t);
    const scream = clamp(1 - Math.abs(t - 1.02) / 0.28, 0, 1);

    if (t < 1.90) {
      // rise + hover + dive
      const riseT = clamp((t - 0.24) / 0.52);
      const spreadT = smoothstep(0.56, 1.06, t);
      const diveT = clamp((t - 1.42) / 0.48);
      const e = easeInCubic(diveT);
      const hoverBob = Math.sin(this.clock * 2.2) * 0.2;
      const start = hover.clone().add(V3(0, hoverBob + (1 - easeOutCubic(riseT)) * -5.2, 0));
      // arc: climbs then plunges
      const arc = Math.sin(diveT * Math.PI) * 2.6;
      const end = impact.clone().add(V3(0, 0.9, 0));
      this.ph.pos.copy(start).lerp(end, e).add(V3(0, arc * (1 - diveT * 0.6), 0));
      this.ph.height = 10.6 - diveT * 3.0;
      this.ph.rise = easeOutCubic(riseT);
      this.ph.spread = Math.max(0.12, spreadT * (1 - smoothstep(0.0, 0.55, diveT) * 0.86) + 0.05 * Math.sin(this.clock * 6.0) * spreadT);
      this.ph.dive = smoothstep(0.0, 0.5, diveT);
      this.ph.scream = scream;
      this.ph.active = t > 0.24;
      this.ph.visible = this.ph.active && fadeOutDive > 0.001;
      this.ph.fade = fadeOutDive;
      // face the camera rolled during dive
      this.ph.pos.x += (Math.random() - 0.5) * 0.12 * diveT;
    } else {
      this.ph.visible = false;
      this.ph.active = false;
    }

    // charge-up embers
    if (t < 0.6) {
      const k = Math.floor(t * 60);
      if (k !== this.lastEmit) {
        this.lastEmit = k;
        const a = this.clock * 10;
        const p = this.origin.clone().add(V3(Math.cos(a) * 4.0, 0.3 + Math.sin(a * 1.6) * 0.5, Math.sin(a) * 4.0));
        const to = this.origin.clone().add(V3(0, 1.8, 0));
        const vel = to.sub(p).normalize().multiplyScalar(7.5);
        this.emit(p, vel, 0.5, 0.06, 0, 0, 0.2);
      }
    }

    this.once('scream', 1.0, () => {
      const head = this.ph.pos.clone().add(V3(0, 0.6, 0));
      this.spawnRing(head, 7.0, 0.55, 5.3, 1.1, true, 0.9);
      this.spawnRing(head, 11.5, 0.75, 8.7, 0.75, true, 1.2);
      this.emitBurst(head, 80, 7, 24, { life: 0.8, size: 0.075, kind: 0, dir: this.forward, cone: 3.0 });
      this.emitFeathers(head, 12, 6, 12, 1.0);
      this.post.heat = 1.3;
      this.focusHeat(head);
      this.post.flash = Math.max(this.post.flash, 0.2);
      this.post.chroma = Math.max(this.post.chroma, 0.4);
      this.trauma = Math.max(this.trauma, 0.36);
    });

    // dive trail + streak sparks
    this.once('diveTrail', 1.46, () => {
      const a = hover.clone().add(V3(0, -1.0, 0));
      const b = impact.clone().add(V3(0, 0.6, 0));
      this.spawnSlashTrail(a, b, 1.5, 0.12, 0.95, 1.3, 0.85);
    });

    if (t > 1.44 && t < 1.9) {
      const k = Math.floor(t * 60);
      if (k !== this.lastEmit) {
        this.lastEmit = k;
        const p = this.ph.pos.clone();
        const vel = impact.clone().sub(this.ph.pos).normalize();
        for (let i = 0; i < 3; i++) {
          this.emit(
            p.clone().add(V3((Math.random() - 0.5) * 1.6, (Math.random() - 0.5) * 1.2, (Math.random() - 0.5) * 1.0)),
            vel.clone().multiplyScalar(-2 - Math.random() * 3).add(V3((Math.random() - 0.5) * 3, (Math.random() - 0.5) * 3, (Math.random() - 0.5) * 3)),
            0.55, 0.075, 0, 1.5, 0.6,
          );
        }
        this.emitFeathers(p, 1, 2, 5, 0.4);
      }
    }

    // telegraph sigil at impact
    this.once('impactSigil', 1.52, () => {
      this.spawnSigil(impact, 10.5, 2.7, 0.32, 2, 1.0);
    });

    // IMPACT
    this.once('impact', 1.90, () => {
      const c = impact.clone().add(V3(0, 0.6, 0));
      this.hitHold = 0.13;
      this.post.impact = 1;
      this.post.flash = 0.12;
      this.post.heat = 1.9;
      this.focusHeat(c);
      this.post.chroma = 0.35;
      this.post.radial = 0.5;
      this.post.zoom = 0.10;
      this.trauma = 1;

      // signed-distance fire dome
      this.spawnShell(c, 8.2, 0.85, 3.3, 0.72);
      this.spawnShell(c, 3.0, 0.55, 7.9, 0.5);
      // ground shockwave + camera-facing shockwave
      this.spawnRing(impact, 15, 0.85, 1.3, 1.0, false, 1.2);
      this.spawnRing(impact, 9, 0.7, 4.4, 0.8, false, 1.6);
      this.spawnRing(c, 9, 0.42, 2.9, 1.1, true, 1.0);
      // phoenix wing arcs unfurling from the crater
      for (const side of [-1, 1]) {
        const at = c.clone();
        const q = new THREE.Quaternion();
        const cam = this.lastCam as THREE.PerspectiveCamera | null;
        if (cam) {
          // lay the wing arc in a vertical plane that sweeps away from the camera
          const yaw = Math.atan2(this.forward.x, this.forward.z);
          q.setFromEuler(new THREE.Euler(0, yaw + side * 0.55, side * 0.35, 'YXZ'));
        }
        this.spawnSlashAt('wing', at, q, V3(side * 5.4, 5.0 * (0.8 + 0.35), 1), 2.4 + side * 0.7, 0.95, 0.16, 1.6, 1.35);
      }

      // debris + feathers
      this.emitBurst(c, 170, 6, 26, { life: 1.1, size: 0.085, kind: 0, dir: V3(0, 1, 0), cone: 1.7, grav: 5 });
      this.emitFeathers(c, 34, 7, 19, 1.2);
      for (let i = 0; i < n; i++) {
        const tp = this.targets[i].clone().add(V3(0, 1.2, 0));
        this.spawnScorch(this.targets[i], 5.4, 3.4, i * 1.3);
        this.spawnRing(tp, 5.0, 0.5, 11 + i, 1.0, true, 1.0);
        this.emitBurst(tp, 40, 5, 16, { life: 0.8, size: 0.07, kind: 0, dir: V3(0, 1, 0), cone: 2.0, grav: 4 });
        this.onHit?.(i, 1.0);
      }
    });

    // smoulder embers between impact and rebirth
    if (t > 2.02 && t < 5.0) {
      const k = Math.floor(t * 30);
      if (k !== this.lastEmit) {
        this.lastEmit = k;
        const p = impact.clone().add(V3((Math.random() - 0.5) * 8, 0.2 + Math.random() * 1.5, (Math.random() - 0.5) * 5));
        this.emit(p, V3((Math.random() - 0.5) * 1.0, 1.2 + Math.random() * 2.5, (Math.random() - 0.5) * 1.0), 1.3, 0.055, 0, -0.5, 0.35);
      }
    }

    // REBIRTH: the phoenix re-hatches out of the crater
    this.once('rebirth', 2.45, () => {
      this.spawnSlashAt(
        'pillar',
        impact.clone().add(V3(0, 3.4, 0)),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, Math.PI / 2)),
        V3(3.8, 6.0, 1),
        3.3, 0.95, 0.22, 1.2, 1.2,
      );
      this.spawnRing(impact, 12, 0.8, 6.1, 0.9, false, 0.8);
      this.emitBurst(impact.clone().add(V3(0, 0.4, 0)), 90, 4, 14, { life: 1.3, size: 0.07, kind: 0, dir: V3(0, 1, 0), cone: 0.8, grav: -1.5 });
      this.post.heat = Math.max(this.post.heat, 0.7);
      this.focusHeat(impact);
      this.trauma = Math.max(this.trauma, 0.3);
    });

    if (t > 2.45 && t < 3.55) {
      const r = clamp((t - 2.45) / 0.75);
      this.ph.active = true;
      this.ph.visible = true;
      this.ph.pos.copy(impact).add(V3(0, 1.2 + easeOutCubic(r) * 5.0, 0)).addScaledVector(this.forward, -easeOutCubic(r) * 1.2);
      this.ph.height = 9.8;
      this.ph.rise = easeOutCubic(r);
      this.ph.spread = smoothstep(0.25, 0.85, r) + 0.05 * Math.sin(this.clock * 5.0);
      this.ph.dive = 0;
      this.ph.scream = 0;
      this.ph.fade = (1 - smoothstep(3.05, 3.55, t)) * 0.95;
    } else if (t > 3.55) {
      this.ph.visible = false;
    }

    if (t >= this.duration) this.clearSlotBasics();
  }

  private clearSlotBasics() {
    this.ph.visible = false;
    this.phoenix.mesh.visible = false;
  }

  /* ---------------- phoenix render ---------------- */

  private updatePhoenix(camera: THREE.Camera) {
    const vis = this.ph.visible && this.ph.fade > 0.001;
    this.phoenix.mesh.visible = vis;
    if (!vis) return;
    const mesh = this.phoenix.mesh;
    const mat = this.phoenix.mat;
    const h = this.ph.height;
    const aspect = 1.34;
    mesh.position.copy(this.ph.pos);
    const dx = camera.position.x - mesh.position.x;
    const dz = camera.position.z - mesh.position.z;
    mesh.rotation.set(0, Math.atan2(dx, dz), 0);
    mesh.scale.set(h * aspect * 0.5, h * 0.5, h * 0.5);
    mesh.updateMatrixWorld(true);
    const camLocal = mesh.worldToLocal(this.tmp.copy(camera.position));
    mat.uniforms.uCamLocal.value.set(camLocal.x * 2 * aspect, camLocal.y * 2, camLocal.z * 2);
    mat.uniforms.uT.value = this.clock;
    mat.uniforms.uRise.value = this.ph.rise;
    mat.uniforms.uSpread.value = this.ph.spread;
    mat.uniforms.uDive.value = this.ph.dive;
    mat.uniforms.uScream.value = this.ph.scream;
    mat.uniforms.uFade.value = this.ph.fade;
    mat.uniforms.uAspect.value = aspect;
  }

  /* ---------------- spawning helpers ---------------- */

  private spawnSlashFromPool(): Slash {
    let pick = this.slashes.find((s) => !s.active);
    if (!pick) pick = this.slashes.reduce((a, b) => (a.t / a.dur > b.t / b.dur ? a : b));
    pick.active = true;
    pick.t = 0;
    pick.mesh.visible = true;
    pick.mesh.rotation.set(0, 0, 0);
    pick.mesh.quaternion.identity();
    pick.mesh.scale.set(1, 1, 1);
    pick.mesh.position.set(0, 0, 0);
    return pick;
  }

  private setSlashGeometry(s: Slash, kind: RibbonKind, seed: number) {
    s.mesh.geometry.dispose();
    s.mesh.geometry = makeRibbonGeometry(kind, seed);
  }

  private spawnSlashAt(
    kind: RibbonKind, at: THREE.Vector3, quat: THREE.Quaternion, scale: THREE.Vector3,
    seed: number, dur: number, reveal: number, intensity: number, gain: number,
  ) {
    const s = this.spawnSlashFromPool();
    this.setSlashGeometry(s, kind, seed);
    s.mesh.position.copy(at);
    s.mesh.quaternion.copy(quat);
    s.mesh.scale.copy(scale);
    s.mesh.rotation.z = 0;
    s.flying = false;
    s.dur = dur;
    s.revealDur = reveal;
    s.t = 0;
    s.mat.uniforms.uSeed.value = seed;
    s.mat.uniforms.uIntensity.value = intensity;
    s.mat.uniforms.uGain.value = gain;
    s.mat.uniforms.uReveal.value = 0;
    s.mat.uniforms.uT.value = 0;
    s.mat.uniforms.uDur.value = dur;
  }

  private spawnSlashFly(
    kind: RibbonKind, from: THREE.Vector3, to: THREE.Vector3, roll: number,
    seed: number, dur: number, reveal: number, intensity: number, gain: number,
    size: number, moveDur: number,
  ) {
    const s = this.spawnSlashFromPool();
    this.setSlashGeometry(s, kind, seed);
    s.flying = true;
    s.from.copy(from);
    s.to.copy(to);
    s.moveDur = moveDur;
    s.spin = roll;
    s.dur = dur;
    s.revealDur = reveal;
    s.t = 0;
    s.size = size;
    s.mesh.scale.set(size, size, 1);
    s.mat.uniforms.uSeed.value = seed;
    s.mat.uniforms.uIntensity.value = intensity;
    s.mat.uniforms.uGain.value = gain;
    s.mat.uniforms.uReveal.value = 0;
    s.mat.uniforms.uT.value = 0;
    s.mat.uniforms.uDur.value = dur;
    s.mesh.position.copy(from);
    this.orientSlash(s, from, roll);
  }

  private spawnSlashTrail(
    a: THREE.Vector3, b: THREE.Vector3, seed: number, reveal: number, dur: number, intensity: number, gain: number,
  ) {
    const s = this.spawnSlashFromPool();
    this.setSlashGeometry(s, 'trail', seed);
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const len = a.distanceTo(b);
    s.flying = false;
    s.mesh.position.copy(mid);
    const cam = this.lastCam;
    const ae = cam ? cam.position : V3(0, 3, 10);
    this.orientAlong(s, a, b, ae);
    s.mesh.scale.set(len * 0.62, Math.max(1.6, len * 0.22), 1);
    s.dur = dur;
    s.revealDur = reveal;
    s.t = 0;
    s.mat.uniforms.uSeed.value = seed;
    s.mat.uniforms.uIntensity.value = intensity;
    s.mat.uniforms.uGain.value = gain;
    s.mat.uniforms.uReveal.value = 0;
    s.mat.uniforms.uT.value = 0;
    s.mat.uniforms.uDur.value = dur;
  }

  /** Face the camera, rolling in-screen around the view axis. */
  private orientSlash(s: Slash, pos: THREE.Vector3, roll: number) {
    const cam = this.lastCam;
    if (!cam) return;
    const zAxis = this.tmp.copy(cam.position).sub(pos).normalize();
    let up = this.tmp2.set(0, 1, 0);
    if (Math.abs(zAxis.dot(up)) > 0.98) up = this.tmp2.set(0, 0, 1);
    const xAxis = this.tmp3.copy(up).cross(zAxis).normalize();
    const yAxis = new THREE.Vector3().copy(zAxis).cross(xAxis).normalize();
    const m = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
    s.mesh.quaternion.setFromRotationMatrix(m);
    s.mesh.rotateZ(roll);
  }

  /** Lay a ribbon in the plane that contains segment a-b and faces the camera. */
  private orientAlong(s: Slash, a: THREE.Vector3, b: THREE.Vector3, camPos: THREE.Vector3) {
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const zAxis = camPos.clone().sub(mid).normalize();
    let xAxis = b.clone().sub(a);
    xAxis.addScaledVector(zAxis, -xAxis.dot(zAxis));
    if (xAxis.lengthSq() < 1e-6) xAxis.set(1, 0, 0);
    xAxis.normalize();
    const yAxis = zAxis.clone().cross(xAxis).normalize();
    const m = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
    s.mesh.quaternion.setFromRotationMatrix(m);
  }

  private spawnRing(at: THREE.Vector3, size: number, dur: number, seed: number, intensity: number, billboard: boolean, width: number) {
    let r = this.rings.find((x) => !x.active);
    if (!r) r = this.rings.reduce((a, b) => (a.t / a.dur > b.t / b.dur ? a : b));
    r.active = true;
    r.t = 0;
    r.dur = dur;
    r.billboard = billboard;
    r.mesh.visible = true;
    r.mesh.position.copy(at);
    r.mesh.scale.set(size, size, 1);
    r.mesh.rotation.set(0, 0, 0);
    r.mat.uniforms.uSeed.value = seed;
    r.mat.uniforms.uIntensity.value = intensity;
    r.mat.uniforms.uWidth.value = width;
    r.mat.uniforms.uProg.value = 0;
    r.mat.uniforms.uT.value = 0;
    if (billboard && this.lastCam) r.mesh.quaternion.copy(this.lastCam.quaternion);
    else r.mesh.rotation.x = -Math.PI / 2;
  }

  private spawnShell(at: THREE.Vector3, radius: number, dur: number, seed: number, intensity = 1) {
    let s = this.shells.find((x) => !x.active);
    if (!s) s = this.shells.reduce((a, b) => (a.t / a.dur > b.t / b.dur ? a : b));
    s.active = true;
    s.t = 0;
    s.dur = dur;
    s.mesh.visible = true;
    s.mesh.position.copy(at);
    s.radius = radius;
    s.mesh.scale.setScalar(radius * 0.2);
    s.mesh.rotation.set(seed * 0.7, seed * 1.3, seed * 0.4);
    s.mat.uniforms.uSeed.value = seed;
    s.mat.uniforms.uIntensity.value = intensity;
    s.mat.uniforms.uProg.value = 0;
    s.mat.uniforms.uT.value = 0;
  }

  private spawnSigil(at: THREE.Vector3, size: number, dur: number, riseDur: number, seed: number, intensity = 1) {
    let s = this.sigils.find((x) => !x.active);
    if (!s) s = this.sigils.reduce((a, b) => (a.t / a.dur > b.t / b.dur ? a : b));
    s.active = true;
    s.t = 0;
    s.dur = dur;
    s.riseDur = riseDur;
    s.mesh.visible = true;
    s.mesh.position.set(at.x, at.y + 0.035, at.z);
    s.mesh.scale.set(size, size, 1);
    s.mesh.rotation.set(-Math.PI / 2, 0, seed * 1.3);
    s.mat.uniforms.uSeed.value = seed;
    s.mat.uniforms.uIntensity.value = intensity;
    s.mat.uniforms.uProg.value = 0;
    s.mat.uniforms.uFade.value = 0;
    s.mat.uniforms.uT.value = 0;
  }

  private spawnScorch(at: THREE.Vector3, size: number, dur: number, seed: number) {
    let s = this.scorches.find((x) => !x.active);
    if (!s) s = this.scorches.reduce((a, b) => (a.t / a.dur > b.t / b.dur ? a : b));
    s.active = true;
    s.t = 0;
    s.dur = dur;
    for (const m of [s.decal, s.crack]) {
      m.visible = true;
      m.position.set(at.x, at.y + 0.025, at.z);
      m.scale.set(size, size, 1);
      m.rotation.set(-Math.PI / 2, 0, seed * 1.9);
    }
    s.decalMat.uniforms.uSeed.value = seed;
    s.decalMat.uniforms.uFade.value = 1;
    s.crackMat.uniforms.uSeed.value = seed + 3.1;
    s.crackMat.uniforms.uIntensity.value = 1;
    s.crackMat.uniforms.uT.value = 0;
    s.crackMat.uniforms.uFade.value = 0;
  }

  /* ---------------- particles ---------------- */

  private emit(pos: THREE.Vector3, vel: THREE.Vector3, life: number, size: number, kind: number, grav: number, drag: number) {
    const i = this.pCursor;
    this.pCursor = (this.pCursor + 1) % MAX_PARTICLES;
    this.pPos[i * 3] = pos.x;
    this.pPos[i * 3 + 1] = pos.y;
    this.pPos[i * 3 + 2] = pos.z;
    this.pVel[i * 3] = vel.x;
    this.pVel[i * 3 + 1] = vel.y;
    this.pVel[i * 3 + 2] = vel.z;
    this.pLife[i] = life;
    this.pMax[i] = life;
    this.pSize[i] = size;
    this.pSeed[i] = Math.random();
    this.pKind[i] = kind;
    this.pGrav[i] = grav;
    this.pDrag[i] = drag;
  }

  private emitBurst(
    pos: THREE.Vector3, count: number, sMin: number, sMax: number,
    o: { life: number; size: number; kind: number; dir?: THREE.Vector3; cone?: number; grav?: number; drag?: number },
  ) {
    const dir = o.dir ?? V3(0, 1, 0);
    const cone = o.cone ?? 1.5;
    for (let i = 0; i < count; i++) {
      // random direction biased toward dir with cone half-angle spread
      const u = Math.random() * 2 - 1;
      const phi = Math.random() * TAU;
      const s = Math.sqrt(1 - u * u);
      const rnd = V3(s * Math.cos(phi), u, s * Math.sin(phi));
      const d = dir.clone().normalize().lerp(rnd, clamp(cone / Math.PI)).normalize();
      const sp = sMin + Math.random() * (sMax - sMin);
      this.emit(
        pos.clone(),
        d.multiplyScalar(sp),
        o.life * (0.55 + Math.random() * 0.7),
        (o.size ?? 0.06) * (0.6 + Math.random() * 0.8),
        o.kind,
        o.grav ?? 0,
        o.drag ?? 0.6,
      );
    }
  }

  private emitFeathers(pos: THREE.Vector3, count: number, sMin: number, sMax: number, life: number) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * TAU;
      const up = 0.5 + Math.random() * 1.0;
      const sp = sMin + Math.random() * (sMax - sMin);
      const vel = V3(Math.cos(a) * sp, up * sp, Math.sin(a) * sp * 0.8).multiplyScalar(1.0);
      this.emit(
        pos.clone().add(V3((Math.random() - 0.5) * 1.2, (Math.random() - 0.5) * 1.2, (Math.random() - 0.5) * 0.8)),
        vel,
        life * (0.6 + Math.random() * 0.7),
        0.22 + Math.random() * 0.2,
        1,
        2.2,
        1.1,
      );
    }
  }

  /* ---------------- per-frame pool updates ---------------- */

  private updateSlashes(dt: number, camera: THREE.Camera) {
    for (const s of this.slashes) {
      if (!s.active) continue;
      s.t += dt;
      const life = s.t / s.dur;
      if (life >= 1) {
        s.active = false;
        s.mesh.visible = false;
        continue;
      }
      s.mat.uniforms.uT.value = s.t;
      s.mat.uniforms.uReveal.value = easeOutCubic(s.t / s.revealDur);
      if (s.flying) {
        const e = easeInOutQuad(clamp(s.t / s.moveDur));
        s.mesh.position.lerpVectors(s.from, s.to, e);
        this.orientSlash(s, s.mesh.position, s.spin * (1 - e * 0.35));
        const grow = s.size * (1 + 0.30 * e);
        s.mesh.scale.set(grow, grow, 1);
      }
    }
  }

  private updateRings(dt: number, camera: THREE.Camera) {
    for (const r of this.rings) {
      if (!r.active) continue;
      r.t += dt;
      const p = r.t / r.dur;
      if (p >= 1) {
        r.active = false;
        r.mesh.visible = false;
        continue;
      }
      r.mat.uniforms.uProg.value = p;
      r.mat.uniforms.uT.value = r.t;
      if (r.billboard) r.mesh.quaternion.copy(camera.quaternion);
    }
  }

  private updateShells(dt: number) {
    for (const s of this.shells) {
      if (!s.active) continue;
      s.t += dt;
      const p = s.t / s.dur;
      if (p >= 1) {
        s.active = false;
        s.mesh.visible = false;
        continue;
      }
      s.mat.uniforms.uProg.value = p;
      s.mat.uniforms.uT.value = s.t;
      const e = easeOutCubic(p);
      s.mesh.scale.setScalar(s.radius * (0.18 + 0.82 * e));
      s.mesh.rotation.y += dt * 0.7;
    }
  }

  private updateSigils(dt: number) {
    for (const s of this.sigils) {
      if (!s.active) continue;
      s.t += dt;
      const p = s.t / s.dur;
      if (p >= 1) {
        s.active = false;
        s.mesh.visible = false;
        continue;
      }
      const prog = easeOutCubic(clamp(s.t / s.riseDur));
      const fadeIn = smoothstep(0.0, 0.08, s.t);
      const fadeOut = 1 - smoothstep(0.82, 1.0, p);
      s.mat.uniforms.uProg.value = prog * 1.08;
      s.mat.uniforms.uFade.value = fadeIn * fadeOut;
      s.mat.uniforms.uT.value = s.t;
      s.mat.uniforms.uIntensity.value = 0.9 + 0.25 * Math.sin(s.t * 9.0);
    }
  }

  private updateScorches(dt: number) {
    for (const s of this.scorches) {
      if (!s.active) continue;
      s.t += dt;
      const p = s.t / s.dur;
      if (p >= 1) {
        s.active = false;
        s.decal.visible = false;
        s.crack.visible = false;
        continue;
      }
      s.decalMat.uniforms.uFade.value = smoothstep(0.0, 0.08, s.t) * (1 - smoothstep(0.55, 1.0, p));
      s.crackMat.uniforms.uT.value = s.t;
      s.crackMat.uniforms.uFade.value = smoothstep(0.0, 0.06, s.t) * Math.pow(1 - p, 1.6);
    }
  }

  private updateParticles(dt: number) {
    this.partMat.uniforms.uTime.value = this.clock;
    const pos = this.pPos;
    const vel = this.pVel;
    const data = this.pData;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      let life = this.pLife[i];
      const o = i * 3;
      const d = i * 4;
      if (life <= 0) {
        if (data[d] !== 0) data[d] = 0;
        data[d + 1] = 0;
        continue;
      }
      life -= dt;
      this.pLife[i] = life;
      if (life <= 0) {
        data[d] = 0;
        data[d + 1] = 0;
        continue;
      }
      const drag = Math.max(0, 1 - this.pDrag[i] * dt);
      vel[o] *= drag;
      vel[o + 1] = vel[o + 1] * drag - this.pGrav[i] * dt;
      vel[o + 2] *= drag;
      pos[o] += vel[o] * dt;
      pos[o + 1] += vel[o + 1] * dt;
      pos[o + 2] += vel[o + 2] * dt;
      // ground bounce for heavier debris
      if (pos[o + 1] < 0.06) {
        pos[o + 1] = 0.06;
        vel[o + 1] *= -0.32;
        vel[o] *= 0.7;
        vel[o + 2] *= 0.7;
      }
      const l01 = life / this.pMax[i];
      const fadeIn = Math.min(1, (1 - l01) * 14);
      data[d] = this.pSize[i] * (this.pKind[i] === 1 ? 1 : 0.6 + 0.6 * l01);
      data[d + 1] = fadeIn * Math.min(1, l01 * 1.8) * (this.pKind[i] === 2 ? 0.55 : 1.25);
      data[d + 2] = this.pSeed[i];
      data[d + 3] = this.pKind[i];
    }
    (this.partGeo.getAttribute('aPos') as THREE.InstancedBufferAttribute).needsUpdate = true;
    (this.partGeo.getAttribute('aVel') as THREE.InstancedBufferAttribute).needsUpdate = true;
    (this.partGeo.getAttribute('aData') as THREE.InstancedBufferAttribute).needsUpdate = true;
  }

  /* ---------------- post state ---------------- */


  private focusHeat(p: THREE.Vector3) {
    const uv = this.projectedUv(p);
    this.post.heatX = uv[0];
    this.post.heatY = uv[1];
  }

  private projectedUv(p: THREE.Vector3): [number, number] {
    const cam = this.lastCam as THREE.PerspectiveCamera | null;
    if (!cam) return [0.5, 0.5];
    const v = this.tmp.copy(p);
    if (v.y < 0.5) v.y = 1.5;
    v.project(cam);
    return [clamp((v.x + 1) * 0.5, 0, 1), clamp((v.y + 1) * 0.5, 0, 1)];
  }

  postFocus = new THREE.Vector3();

  private updatePost(dt: number, camera: THREE.Camera) {
    this.lastCam = camera;
    const p = this.post;
    const k = 1 - Math.exp(-dt * 9);
    // project focus point
    const f = this.focusPoint();
    const uv = this.projectedUv(f);
    p.heatX += (uv[0] - p.heatX) * k * 2;
    p.heatY += (uv[1] - p.heatY) * k * 2;

    p.heat = Math.max(this.activeSlot ? 0.12 : 0, p.heat - dt * 2.6);
    p.chroma = Math.max(0, p.chroma - dt * 3.2);
    p.radial = Math.max(0, p.radial - dt * 4.6);
    p.flash = Math.max(0, p.flash - dt * 4.4);
    p.zoom = Math.max(0, p.zoom - dt * 0.75);
    if (this.hitHold > 0) {
      this.hitHold -= dt;
      if (this.hitHold <= 0) {
        p.flash = Math.max(p.flash, 0.95);
        p.chroma = Math.max(p.chroma, 0.85);
        p.radial = Math.max(p.radial, 1.0);
        p.zoom = Math.max(p.zoom, 0.14);
        p.impact = Math.max(p.impact, 0.85);
      }
    } else {
      p.impact = Math.max(p.impact, 0) - dt * 7.5;
      p.impact = Math.max(0, p.impact);
    }
    p.bloom = 1 + p.flash * 0.8 + (p.impact > 0 ? 0.4 : 0);
  }

  private focusPoint(): THREE.Vector3 {
    if (this.activeSlot === 1) return this.postFocus.copy(this.targets[1] ?? this.targets[0]).add(V3(0, 1.9, 0));
    if (this.activeSlot === 2 || this.activeSlot === 3) {
      if (this.ph.visible) return this.postFocus.copy(this.ph.pos);
      return this.postFocus.copy(this.impactPoint()).add(V3(0, 1.2, 0));
    }
    return this.postFocus.copy(this.origin).add(V3(0, 1.8, 0));
  }

  dispose() {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else if (mat) mat.dispose();
    });
    this.group.removeFromParent();
  }
}

export function createPhoenixLab(opts?: PhoenixLabOptions): PhoenixFireLab {
  const lab = new PhoenixFireLab(opts);
  return lab;
}
