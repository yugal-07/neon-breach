/**
 * CRUSTBREAKER — Earth lab v1 (experimental, self-contained).
 *
 * Animation language: an articulated columnar-basalt titan fist (procedural chiselled
 * rock chunks, vertex-shader articulated fingers, ink inverted-hull outline, molten gold
 * vein emission, glow-edged dissolve) that rips out of a voronoi-fractured, glowing
 * ground. Impact is sold with a 3-frame time-dilate + additive ink-speedline overlay.
 *
 * Slots: light -> STONE KNUCKLE / heavy -> TITAN PISTON MARCH / move -> TITAN'S CROWN.
 * Pure Three.js; no external assets; add `group` to a scene and call `cast`/`update`.
 */
import * as THREE from 'three';

export type EarthSlot = 'light' | 'heavy' | 'move';

export interface EarthV1Cast {
  /** ground point the attack starts from (player feet). */
  origin: THREE.Vector3;
  /** flat, normalised attack direction. */
  dir: THREE.Vector3;
}

export interface EarthV1Options {
  camera?: THREE.Camera;
  /** 1 = high desktop, 0.6 = medium, 0.35 = low. Scales debris / dust counts. */
  quality?: number;
  seed?: number;
}

// ---------------------------------------------------------------- palette (linear HDR)
const C = {
  gold: [2.6, 1.45, 0.36] as const,
  hot: [3.3, 2.2, 0.85] as const,
  rock: [0.105, 0.088, 0.074] as const,
  rockLit: [0.36, 0.29, 0.23] as const,
  ink: new THREE.Color(0x090705),
};

const TAU = Math.PI * 2;

// ---------------------------------------------------------------- deterministic rng
function mulberry32(a: number): () => number {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const easeOutCubic = (t: number): number => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);
const easeOutBack = (t: number): number => {
  const c1 = 1.9;
  const c3 = c1 + 1;
  const x = Math.min(1, Math.max(0, t));
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
};
const easeInQuad = (t: number): number => {
  const x = Math.min(1, Math.max(0, t));
  return x * x;
};
const easeOutQuad = (t: number): number => {
  const x = Math.min(1, Math.max(0, t));
  return 1 - (1 - x) * (1 - x);
};
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const smooth = (t: number): number => {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
};
/** 0 at t<=a, 1 at t>=b, smooth between. */
const seg = (t: number, a: number, b: number): number => smooth((t - a) / Math.max(1e-5, b - a));
/** 1 at t<=a, 0 at t>=b. */
const fade = (t: number, a: number, b: number): number => 1 - seg(t, a, b);

// ---------------------------------------------------------------- shared GLSL
const GLSL_NOISE = /* glsl */ `
float hash1(vec3 p){ return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float vnoise(vec3 p){
  vec3 i = floor(p); vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash1(i), n100 = hash1(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash1(i + vec3(0.0, 1.0, 0.0)), n110 = hash1(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash1(i + vec3(0.0, 0.0, 1.0)), n101 = hash1(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash1(i + vec3(0.0, 1.0, 1.0)), n111 = hash1(i + vec3(1.0, 1.0, 1.0));
  return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
             mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
}
float fbm(vec3 p){
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 3; i++) { s += a * vnoise(p); p *= 2.03; a *= 0.5; }
  return s;
}
`;

const GLSL_ROT = /* glsl */ `
vec3 rotAxis(vec3 v, vec3 k, float a){
  float c = cos(a), s = sin(a);
  return v * c + cross(k, v) * s + k * dot(k, v) * (1.0 - c);
}
`;

// ---------------------------------------------------------------- fist geometry builder

interface FistGeo {
  geometry: THREE.BufferGeometry;
  pivots: THREE.Vector3[]; // index 0 unused
  axes: THREE.Vector3[];
}

function chunkGeo(
  w: number, h: number, d: number,
  cx: number, cy: number, cz: number,
  sx: number, sy: number, sz: number,
  amp: number, seed: number,
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d, sx, sy, sz);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const rnd = mulberry32(seed * 9176 + 13);
  // one jitter per lattice point so faces stay welded
  const cache = new Map<string, number>();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const key = `${Math.round(x * 64)}|${Math.round(y * 64)}|${Math.round(z * 64)}`;
    let n = cache.get(key);
    if (n === undefined) {
      n = (rnd() * 2 - 1) * amp;
      cache.set(key, n);
    }
    const l = Math.hypot(x, y, z) || 1;
    pos.setXYZ(i, x + (x / l) * n + cx, y + (y / l) * n + cy, z + (z / l) * n + cz);
  }
  const ng = g.toNonIndexed();
  g.dispose();
  return ng;
}

function buildFistGeometry(): FistGeo {
  const parts: { g: THREE.BufferGeometry; finger: number }[] = [];
  let seed = 3;
  const add = (finger: number, ...args: Parameters<typeof chunkGeo>): void => {
    parts.push({ g: chunkGeo(...args), finger });
  };

  // forearm — stacked strata slabs that telescope, jittered for a hand-carved look
  const slabW = [1.05, 1.02, 0.99, 0.94, 0.86];
  const slabY = [0.23, 0.69, 1.14, 1.59, 2.02];
  for (let i = 0; i < slabW.length; i++) {
    const w = slabW[i];
    add(0, w, 0.47, w * 0.94, (i % 2 ? 0.035 : -0.035), slabY[i]!, 0.01, 2, 1, 2, 0.11, seed++);
  }
  // wrist collar
  add(0, 0.86, 0.24, 0.82, 0, 2.3, 0.02, 2, 1, 2, 0.07, seed++);
  // palm block
  add(0, 1.2, 0.98, 1.04, 0, 2.62, 0.1, 2, 2, 2, 0.11, seed++);
  // heel-of-hand wedge on the back
  add(0, 1.0, 0.4, 0.5, 0, 2.72, -0.42, 2, 1, 1, 0.09, seed++);
  // knuckle ridge blocks (4)
  for (let i = 0; i < 4; i++) {
    const x = -0.43 + i * 0.287;
    add(0, 0.3, 0.26, 0.3, x, 3.06, 0.56, 1, 1, 1, 0.06, seed++);
  }

  // fingers (groups 1..4), folded over the top and hooking down the back
  const pivots: THREE.Vector3[] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const axes: THREE.Vector3[] = [new THREE.Vector3(), new THREE.Vector3(1, 0, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1)];
  for (let i = 0; i < 4; i++) {
    const x = -0.43 + i * 0.287;
    const id = i + 1;
    pivots[id]!.set(x, 3.02, 0.44);
    // proximal: from the knuckle back over the palm
    add(id, 0.27, 0.32, 0.64, x, 3.16, 0.14, 1, 1, 2, 0.07, seed++);
    // distal: hooks down the back into the palm
    add(id, 0.26, 0.48, 0.28, x, 2.9, -0.17, 1, 2, 1, 0.06, seed++);
  }
  // thumb (group 5) — bulges off the right side
  pivots[5]!.set(0.68, 2.5, 0.3);
  add(5, 0.3, 0.64, 0.32, 0.74, 2.5, 0.26, 1, 2, 1, 0.07, seed++);
  add(5, 0.28, 0.32, 0.52, 0.76, 2.74, 0.04, 1, 1, 2, 0.06, seed++);

  let total = 0;
  for (const p of parts) total += p.g.attributes.position.count;
  const pos = new Float32Array(total * 3);
  const finger = new Float32Array(total);
  let o = 0;
  for (const p of parts) {
    const a = p.g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < a.count; i++) {
      pos[(o + i) * 3] = a.getX(i);
      pos[(o + i) * 3 + 1] = a.getY(i);
      pos[(o + i) * 3 + 2] = a.getZ(i);
      finger[o + i] = p.finger;
    }
    o += a.count;
    p.g.dispose();
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setAttribute('aFinger', new THREE.BufferAttribute(finger, 1));
  geometry.computeVertexNormals(); // non-indexed -> faceted flat shading
  geometry.computeBoundingSphere();
  return { geometry, pivots, axes };
}

// ---------------------------------------------------------------- rock material (fist)

interface FistMat {
  body: THREE.ShaderMaterial;
  ink: THREE.ShaderMaterial;
}

function makeFistMaterials(geo: FistGeo): FistMat {
  const body = new THREE.ShaderMaterial({
    uniforms: {
      uKeyDir: { value: new THREE.Vector3(0.35, 0.82, 0.45).normalize() },
      uHeat: { value: 1 },
      uRim: { value: 1 },
      uDissolve: { value: 0 },
      uFinger: { value: 0 },
      uPivot: { value: geo.pivots },
      uAxis: { value: geo.axes },
      uTime: { value: 0 },
      uSeed: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute float aFinger;
      uniform vec3 uPivot[6];
      uniform vec3 uAxis[6];
      uniform float uFinger;
      varying vec3 vWorld;
      varying vec3 vNormalW;
      varying vec3 vObj;
      varying float vFinger;
      ${GLSL_ROT}
      void main(){
        vec3 p = position;
        vec3 n = normal;
        int gi = int(aFinger + 0.5);
        if (gi > 0) {
          vec3 piv = uPivot[gi];
          vec3 ax = uAxis[gi];
          float a = uFinger * (gi == 5 ? 0.7 : 1.0);
          p = rotAxis(p - piv, ax, a) + piv;
          n = rotAxis(n, ax, a);
        }
        vObj = p;
        vFinger = aFinger;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorld = wp.xyz;
        vNormalW = normalize(mat3(modelMatrix) * n);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform vec3 uKeyDir;
      uniform float uHeat;
      uniform float uRim;
      uniform float uDissolve;
      uniform float uTime;
      uniform float uSeed;
      varying vec3 vWorld;
      varying vec3 vNormalW;
      varying vec3 vObj;
      ${GLSL_NOISE}
      void main(){
        // dissolve: jagged band travelling vertically with a white-hot edge
        float dn = fbm(vObj * 1.15 + uSeed) * 0.62 + vObj.y * 0.1;
        float cut = uDissolve * 1.9 - 0.45;
        if (uDissolve > 0.0005 && dn < cut) discard;
        float edge = (uDissolve > 0.0005) ? smoothstep(cut + 0.13, cut, dn) : 0.0;

        vec3 n = normalize(vNormalW);
        vec3 v = normalize(cameraPosition - vWorld);
        vec3 alb = mix(vec3(0.075, 0.062, 0.055), vec3(0.42, 0.33, 0.25), fbm(vObj * 0.9 + 7.0));
        // basalt strata: dark seams with a warm lip
        float band = vObj.y * 3.1 + fbm(vObj * vec3(1.3, 0.4, 1.3)) * 0.9;
        float seam = abs(fract(band) - 0.5) * 2.0;
        float seamLine = smoothstep(0.82, 1.0, seam);
        alb *= 0.62 + 0.38 * seam;
        alb += vec3(0.22, 0.13, 0.05) * seamLine * 0.25;

        float key = max(dot(n, uKeyDir), 0.0);
        float wrap = 0.5 + 0.5 * dot(n, uKeyDir);
        vec3 col = alb * (0.2 + 1.15 * key + 0.35 * wrap * wrap);
        // cool sky fill so the silhouette reads as rock, not as light
        col += alb * vec3(0.35, 0.45, 0.75) * max(n.y, 0.0) * 0.55;
        // gold underglow bouncing off the molten ground, strongest near the base
        float low = exp(-vObj.y * 0.42);
        col += vec3(1.6, 0.8, 0.24) * max(-n.y, 0.0) * (0.16 + 0.5 * low) * uHeat;
        // rim
        float fr = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 2.8);
        col += vec3(2.0, 1.15, 0.36) * fr * 0.34 * uRim;
        // molten gold veins (ridged fbm) pulsing through the seams
        vec3 q = vObj * vec3(2.9, 1.75, 2.9) + uSeed * 3.0;
        float vn = fbm(q + vec3(0.0, uTime * 0.45, 0.0));
        float vein = smoothstep(0.9, 1.0, 1.0 - abs(vn * 2.0 - 1.0));
        vein *= vein;
        float pulse = 0.62 + 0.38 * sin(uTime * 13.0 + vObj.y * 5.0 + uSeed);
        col += vec3(3.0, 1.5, 0.4) * vein * (0.5 + seamLine) * uHeat * pulse;
        // hot fault line between the plates (the gaps glow)
        col += vec3(2.4, 1.1, 0.32) * pow(seamLine, 4.0) * (0.04 + 0.35 * low) * uHeat * pulse;
        // dissolve edge
        col += vec3(3.2, 2.3, 0.9) * edge * 1.6;
        col = col / (1.0 + col * 0.42);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const ink = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      uPivot: { value: geo.pivots },
      uAxis: { value: geo.axes },
      uFinger: { value: 0 },
      uDissolve: { value: 0 },
      uThick: { value: 0.05 },
      uSeed: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute float aFinger;
      uniform vec3 uPivot[6];
      uniform vec3 uAxis[6];
      uniform float uFinger;
      uniform float uThick;
      varying vec3 vObj;
      varying vec3 vWorld;
      ${GLSL_ROT}
      void main(){
        vec3 p = position;
        vec3 n = normal;
        int gi = int(aFinger + 0.5);
        if (gi > 0) {
          vec3 piv = uPivot[gi];
          vec3 ax = uAxis[gi];
          float a = uFinger * (gi == 5 ? 0.7 : 1.0);
          p = rotAxis(p - piv, ax, a) + piv;
          n = rotAxis(n, ax, a);
        }
        vObj = p;
        vec4 wp = modelMatrix * vec4(p + n * uThick, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uDissolve;
      uniform float uSeed;
      varying vec3 vObj;
      ${GLSL_NOISE}
      void main(){
        float dn = fbm(vObj * 1.15 + uSeed) * 0.62 + vObj.y * 0.1;
        if (uDissolve > 0.0005 && dn < uDissolve * 1.9 - 0.45) discard;
        gl_FragColor = vec4(0.012, 0.009, 0.007, 1.0);
      }
    `,
  });
  return { body, ink };
}

// ---------------------------------------------------------------- ground decal (voronoi cracks)

interface DecalMat {
  mat: THREE.ShaderMaterial;
  u: Record<string, THREE.IUniform>;
}

function makeDecalMaterial(): DecalMat {
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uA: { value: new THREE.Vector3(0, 0, 0) },
      uB: { value: new THREE.Vector3(0, 0, 0) },
      uCrackA: { value: 0 },
      uCrackB: { value: 0 },
      uRadA: { value: 4 },
      uRadB: { value: 4 },
      uHeat: { value: 1 },
      uShockR: { value: 0 },
      uShockA: { value: 0 },
      uShock2R: { value: 0 },
      uShock2A: { value: 0 },
      uTime: { value: 0 },
      uBulge: { value: 0 },
      uBulgeR: { value: 2.5 },
      uRingR: { value: 0 },
      uRingLift: { value: 0 },
      uRingW: { value: 1.2 },
      uRumble: { value: 0 },
    },
    vertexShader: /* glsl */ `
      uniform vec3 uA;
      uniform float uBulge;
      uniform float uBulgeR;
      uniform float uRingR;
      uniform float uRingLift;
      uniform float uRingW;
      uniform float uRumble;
      uniform float uTime;
      varying vec3 vWorld;
      void main(){
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vec2 d = wp.xz - uA.xz;
        float r = length(d);
        float lift = uBulge * exp(-(r * r) / max(0.0001, uBulgeR * uBulgeR));
        float ring = uRingLift * exp(-pow((r - uRingR) / max(0.05, uRingW), 2.0));
        float rum = uRumble * (sin(r * 3.1 - uTime * 26.0) * 0.5 + 0.5) * exp(-r * 0.16);
        wp.y += lift + ring + rum;
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform vec3 uA;
      uniform vec3 uB;
      uniform float uCrackA;
      uniform float uCrackB;
      uniform float uRadA;
      uniform float uRadB;
      uniform float uHeat;
      uniform float uShockR;
      uniform float uShockA;
      uniform float uShock2R;
      uniform float uShock2A;
      uniform float uTime;
      varying vec3 vWorld;
      ${GLSL_NOISE}
      vec2 hash2(vec2 p){ p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3))); return fract(sin(p) * 43758.5453); }
      float vEdge(vec2 x){
        vec2 n = floor(x), f = fract(x);
        float f1 = 8.0, f2 = 8.0;
        for (int j = -1; j <= 1; j++) {
          for (int i = -1; i <= 1; i++) {
            vec2 g = vec2(float(i), float(j));
            vec2 o = hash2(n + g);
            vec2 r = g + o - f;
            float d = dot(r, r);
            if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) { f2 = d; }
          }
        }
        return sqrt(f2) - sqrt(f1);
      }
      vec3 crackLayer(vec3 origin, float rad, float grow, float seedOff){
        vec2 p = vWorld.xz - origin.xz;
        float r = length(p);
        float lim = rad * grow;
        if (r > lim * 1.25 + 0.3) return vec3(0.0);
        vec2 q = p + seedOff;
        // domain-warp for organic fracture lines
        vec2 w = vec2(vnoise(vec3(q * 0.45, seedOff)), vnoise(vec3(q * 0.45 + 5.3, seedOff)));
        float e = vEdge((q * 1.15 + w * 1.35));
        float crack = 1.0 - smoothstep(0.0, 0.085, e);
        float core = 1.0 - smoothstep(0.0, 0.028, e);
        float mask = 1.0 - smoothstep(lim * 0.62, lim, r * (0.82 + 0.36 * w.x));
        mask *= step(0.0001, grow);
        float pulse = 0.6 + 0.4 * sin(uTime * 17.0 - r * 2.7);
        vec3 col = vec3(2.4, 1.05, 0.22) * crack * mask * 0.85 * pulse;
        col += vec3(3.2, 2.0, 0.7) * core * mask * 1.25 * pulse;
        // molten pocket in the throat of the crack
        col += vec3(2.2, 0.9, 0.22) * mask * mask * exp(-r * r / (lim * lim * 0.16 + 0.01)) * 0.4;
        return col;
      }
      void main(){
        vec3 col = crackLayer(uA, uRadA, uCrackA, 1.7) + crackLayer(uB, uRadB, uCrackB, 9.4);
        col *= uHeat;
        // shock rings
        float r1 = length(vWorld.xz - uA.xz);
        col += vec3(3.2, 2.3, 1.0) * exp(-pow((r1 - uShockR) / 0.32, 2.0)) * uShockA * 0.75;
        float r2 = length(vWorld.xz - uB.xz);
        col += vec3(3.2, 2.3, 1.0) * exp(-pow((r2 - uShock2R) / 0.3, 2.0)) * uShock2A * 0.75;
        if (max(col.r, max(col.g, col.b)) < 0.002) discard;
        col = col / (1.0 + col * 0.55);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  return { mat, u: mat.uniforms as Record<string, THREE.IUniform> };
}

// ---------------------------------------------------------------- fissure ribbon (heavy charge)

interface RibbonMat {
  mat: THREE.ShaderMaterial;
  u: Record<string, THREE.IUniform>;
}

function makeFissureGeometry(length: number): THREE.BufferGeometry {
  const segs = 46;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const rnd = mulberry32(77);
  let x = 0;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const jitter = (rnd() * 2 - 1) * 0.55 * Math.sin(t * 15.0 + 0.6);
    x = t * length;
    const w = 0.42 + 0.3 * Math.sin(t * 9.0);
    pos.push(x, 0, jitter - w, x, 0, jitter + w);
    uv.push(t, 0, t, 1);
    if (i < segs) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

function makeFissureMaterial(): RibbonMat {
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uGrow: { value: 0 },
      uHeat: { value: 1 },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main(){
        vUv = uv;
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uGrow;
      uniform float uHeat;
      uniform float uTime;
      varying vec2 vUv;
      ${GLSL_NOISE}
      void main(){
        float along = vUv.x;
        if (along > uGrow) discard;
        float head = smoothstep(uGrow - 0.12, uGrow, along);
        float across = abs(vUv.y - 0.5) * 2.0;
        float n = fbm(vec3(along * 22.0, vUv.y * 3.0, uTime * 0.6));
        float width = 0.18 + 0.62 * n;
        float core = 1.0 - smoothstep(0.0, width * 0.45, across);
        float edge = 1.0 - smoothstep(width * 0.5, width, across);
        vec3 col = vec3(2.0, 0.85, 0.2) * edge * 1.1 + vec3(3.2, 2.2, 0.9) * core * 1.9;
        col *= uHeat * (0.7 + 0.3 * sin(uTime * 21.0 - along * 30.0));
        col += vec3(3.4, 2.6, 1.4) * head * core * 2.2;
        col = col / (1.0 + col * 0.5);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  return { mat, u: mat.uniforms as Record<string, THREE.IUniform> };
}

// ---------------------------------------------------------------- shock dome (strata shell)

function makeDomeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uAlpha: { value: 0 },
      uTime: { value: 0 },
      uSeed: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vNormalW;
      varying vec3 vObj;
      void main(){
        vObj = position;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vNormalW = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uAlpha;
      uniform float uTime;
      uniform float uSeed;
      varying vec3 vWorld;
      varying vec3 vNormalW;
      varying vec3 vObj;
      ${GLSL_NOISE}
      void main(){
        vec3 n = normalize(vNormalW);
        vec3 v = normalize(cameraPosition - vWorld);
        float fr = pow(1.0 - abs(dot(n, v)), 2.0);
        float lat = vObj.y; // 0 at the base, 1 at the pole
        float ang = atan(vObj.z, vObj.x);
        // geological banding: latitude strata + radial meridian seams
        float band = abs(fract(lat * 7.0 + fbm(vObj * 5.0 + uSeed) * 0.7) - 0.5) * 2.0;
        float strata = smoothstep(0.62, 1.0, band);
        float seam = abs(fract(ang * 5.0 + fbm(vObj * 3.0) * 0.5 + uSeed) - 0.5) * 2.0;
        float meridian = smoothstep(0.86, 1.0, seam);
        float fade = smoothstep(0.0, 0.12, lat) * smoothstep(1.0, 0.7, lat);
        vec3 col = vec3(1.9, 0.95, 0.28) * (0.22 + strata * 1.5) + vec3(3.3, 2.3, 1.0) * (strata * meridian) * 1.9;
        col += vec3(2.6, 1.5, 0.5) * fr * 0.9;
        col *= fade * uAlpha;
        col = col / (1.0 + col * 0.45);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

// ---------------------------------------------------------------- light pillar

function makePillarMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: { uAlpha: { value: 0 }, uTime: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main(){
        vUv = uv;
        float prof = 0.55 + 0.45 * smoothstep(0.0, 0.22, vUv.y) + 0.3 * smoothstep(0.55, 1.0, vUv.y);
        vec3 p = position;
        p.xz *= prof;
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uAlpha;
      uniform float uTime;
      varying vec2 vUv;
      ${GLSL_NOISE}
      void main(){
        float h = vUv.y;
        float streaks = fbm(vec3(vUv.x * 18.0, h * 1.2 - uTime * 2.6, 3.0));
        float core = pow(1.0 - abs(vUv.x - 0.5) * 2.0, 3.0);
        float fade = smoothstep(0.0, 0.08, h) * pow(1.0 - h, 1.6);
        vec3 col = vec3(3.2, 2.15, 0.9) * core * fade * (0.55 + 0.9 * streaks) * uAlpha * 2.2;
        col = col / (1.0 + col * 0.45);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

// ---------------------------------------------------------------- instanced debris

interface DebrisOpts {
  max: number;
  geometry: THREE.BufferGeometry;
  additive?: boolean;
}

class DebrisField {
  readonly mesh: THREE.InstancedMesh;
  readonly mat: THREE.ShaderMaterial;
  private readonly px: Float32Array;
  private readonly py: Float32Array;
  private readonly pz: Float32Array;
  private readonly vx: Float32Array;
  private readonly vy: Float32Array;
  private readonly vz: Float32Array;
  private readonly quat: THREE.Quaternion[] = [];
  private readonly ang: THREE.Vector3[] = [];
  private readonly size: Float32Array;
  private readonly born: Float32Array;
  private readonly life: Float32Array;
  private readonly spin: THREE.Quaternion = new THREE.Quaternion();
  private readonly m = new THREE.Matrix4();
  private readonly s = new THREE.Vector3();
  private readonly p = new THREE.Vector3();
  private readonly max: number;
  private head = 0;
  private active = 0;
  private readonly u: Record<string, THREE.IUniform>;

  constructor(opts: DebrisOpts) {
    this.max = opts.max;
    this.px = new Float32Array(opts.max);
    this.py = new Float32Array(opts.max);
    this.pz = new Float32Array(opts.max);
    this.vx = new Float32Array(opts.max);
    this.vy = new Float32Array(opts.max);
    this.vz = new Float32Array(opts.max);
    this.size = new Float32Array(opts.max);
    this.born = new Float32Array(opts.max);
    this.life = new Float32Array(opts.max);
    for (let i = 0; i < opts.max; i++) {
      this.quat.push(new THREE.Quaternion());
      this.ang.push(new THREE.Vector3());
      this.born[i] = -1e9;
      this.life[i] = 1;
      this.size[i] = 0;
    }
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uHeat: { value: 1 },
        uTime: { value: 0 },
        uTint: { value: new THREE.Vector3(1, 1, 1) },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        varying vec3 vWorld;
        varying vec3 vNormalW;
        varying vec3 vObj;
        varying float vShade;
        void main(){
          vObj = position;
          vShade = aColor.x;
          vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vWorld = wp.xyz;
          vNormalW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform float uHeat;
        uniform vec3 uTint;
        varying vec3 vWorld;
        varying vec3 vNormalW;
        varying vec3 vObj;
        varying float vShade;
        void main(){
          vec3 n = normalize(vNormalW);
          vec3 key = normalize(vec3(0.35, 0.82, 0.45));
          float d = max(dot(n, key), 0.0) * 0.85 + 0.35;
          vec3 alb = mix(vec3(0.09, 0.075, 0.06), vec3(0.5, 0.39, 0.28), vShade);
          vec3 col = alb * d;
          col += vec3(1.8, 0.9, 0.28) * max(-n.y, 0.0) * 0.9 * uHeat;
          col += vec3(2.2, 1.2, 0.36) * pow(1.0 - abs(dot(n, normalize(cameraPosition - vWorld))), 2.6) * 0.5;
          col *= uTint;
          col = col / (1.0 + col * 0.42);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.mesh = new THREE.InstancedMesh(opts.geometry, this.mat, opts.max);
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const colors = new Float32Array(opts.max * 3);
    for (let i = 0; i < opts.max; i++) colors[i * 3] = 0.5;
    (this.mesh.geometry as THREE.BufferGeometry).setAttribute('aColor', new THREE.InstancedBufferAttribute(colors, 3));
    this.u = this.mat.uniforms as Record<string, THREE.IUniform>;
    this.collapseAll();
  }

  private m4 = new THREE.Matrix4();
  private zero = new THREE.Matrix4().makeScale(0, 0, 0);

  private collapseAll(): void {
    for (let i = 0; i < this.max; i++) this.mesh.setMatrixAt(i, this.zero);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  spawn(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    size: number, life: number, now: number,
  ): void {
    const i = this.head;
    this.head = (this.head + 1) % this.max;
    this.px[i] = x; this.py[i] = y; this.pz[i] = z;
    this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
    this.size[i] = size;
    this.born[i] = now;
    this.life[i] = life;
    this.quat[i]!.setFromEuler(new THREE.Euler(Math.random() * TAU, Math.random() * TAU, Math.random() * TAU));
    this.ang[i]!.set((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14);
    this.active++;
  }

  update(dt: number, now: number, groundAt?: (x: number, z: number) => number): void {
    if (this.active <= 0) return;
    let live = 0;
    const e = new THREE.Euler();
    for (let i = 0; i < this.max; i++) {
      if (this.born[i] < -1e8) continue;
      const age = now - this.born[i];
      if (age > this.life[i]) {
        this.born[i] = -1e9;
        this.mesh.setMatrixAt(i, this.zero);
        continue;
      }
      live++;
      // integrate
      this.vy[i] -= 26 * dt;
      this.px[i] += this.vx[i] * dt;
      this.py[i] += this.vy[i] * dt;
      this.pz[i] += this.vz[i] * dt;
      const g = groundAt ? groundAt(this.px[i]!, this.pz[i]!) : 0;
      const half = this.size[i]! * 0.5;
      if (this.py[i]! < g + half) {
        this.py[i] = g + half;
        if (this.vy[i]! < -1.2) {
          this.vy[i] = -this.vy[i]! * 0.34;
          this.vx[i]! *= 0.62;
          this.vz[i]! *= 0.62;
          this.ang[i]!.multiplyScalar(0.55);
        } else {
          this.vy[i] = 0;
          this.vx[i]! *= 0.86;
          this.vz[i]! *= 0.86;
          this.ang[i]!.multiplyScalar(0.7);
        }
      }
      const a = this.ang[i]!;
      e.set(a.x * dt, a.y * dt, a.z * dt);
      this.spin.setFromEuler(e);
      this.quat[i]!.multiply(this.spin);
      // shrink out at end of life
      const k = 1 - seg(age, this.life[i]! * 0.72, this.life[i]!);
      this.s.setScalar(this.size[i]! * k);
      this.p.set(this.px[i]!, this.py[i]!, this.pz[i]!);
      this.m.compose(this.p, this.quat[i]!, this.s);
      this.mesh.setMatrixAt(i, this.m);
    }
    this.active = live;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  updateUniforms(time: number): void {
    this.u.uTime!.value = time;
  }
}

// ---------------------------------------------------------------- instanced soft sprites (dust / sparks)

class SpriteField {
  readonly mesh: THREE.Mesh;
  private readonly mat: THREE.ShaderMaterial;
  private readonly max: number;
  private readonly px: Float32Array;
  private readonly py: Float32Array;
  private readonly pz: Float32Array;
  private readonly vx: Float32Array;
  private readonly vy: Float32Array;
  private readonly vz: Float32Array;
  private readonly size0: Float32Array;
  private readonly size1: Float32Array;
  private readonly rot: Float32Array;
  private readonly spinArr: Float32Array;
  private readonly born: Float32Array;
  private readonly life: Float32Array;
  private readonly aAttr: THREE.InstancedBufferAttribute;
  private readonly bAttr: THREE.InstancedBufferAttribute;
  private head = 0;
  private active = 0;
  private readonly u: Record<string, THREE.IUniform>;
  private readonly drag: number;
  private readonly grav: number;

  constructor(tex: THREE.Texture, max: number, additive: boolean, tint: [number, number, number], drag = 1.2, grav = 0) {
    this.max = max;
    this.drag = drag;
    this.grav = grav;
    this.px = new Float32Array(max);
    this.py = new Float32Array(max);
    this.pz = new Float32Array(max);
    this.vx = new Float32Array(max);
    this.vy = new Float32Array(max);
    this.vz = new Float32Array(max);
    this.size0 = new Float32Array(max);
    this.size1 = new Float32Array(max);
    this.rot = new Float32Array(max);
    this.spinArr = new Float32Array(max);
    this.born = new Float32Array(max);
    this.life = new Float32Array(max);
    for (let i = 0; i < max; i++) this.born[i] = -1e9;

    const base = new THREE.PlaneGeometry(1, 1);
    const g = new THREE.InstancedBufferGeometry();
    g.index = base.index;
    g.setAttribute('position', base.attributes.position!);
    g.setAttribute('uv', base.attributes.uv!);
    const aPos = new Float32Array(max * 3);
    const aData = new Float32Array(max * 4); // size, rot, alpha, seed
    this.aAttr = new THREE.InstancedBufferAttribute(aPos, 3);
    this.bAttr = new THREE.InstancedBufferAttribute(aData, 4);
    this.aAttr.setUsage(THREE.DynamicDrawUsage);
    this.bAttr.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aPos', this.aAttr);
    g.setAttribute('aData', this.bAttr);
    g.instanceCount = max;

    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: {
        uMap: { value: tex },
        uTint: { value: new THREE.Vector3(tint[0], tint[1], tint[2]) },
        uUseMap: { value: tex ? 1 : 0 },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aPos;
        attribute vec4 aData;
        varying vec2 vUv;
        varying float vAlpha;
        varying float vSeed;
        void main(){
          vUv = uv;
          vAlpha = aData.z;
          vSeed = aData.w;
          float c = cos(aData.y), s = sin(aData.y);
          vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
          vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
          vec2 q = vec2(position.x * c - position.y * s, position.x * s + position.y * c);
          vec3 wp = aPos + (right * q.x + up * q.y) * aData.x;
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform sampler2D uMap;
        uniform vec3 uTint;
        uniform float uUseMap;
        varying vec2 vUv;
        varying float vAlpha;
        varying float vSeed;
        void main(){
          vec4 t = texture2D(uMap, vUv);
          float a = mix(1.0, t.a, uUseMap);
          vec2 d = vUv - 0.5;
          float soft = smoothstep(0.5, 0.08, length(d));
          a *= soft;
          if (a * vAlpha <= 0.002) discard;
          vec3 c = uTint * (uUseMap > 0.5 ? t.rgb : vec3(1.0));
          c = c / (1.0 + c * 0.5);
          gl_FragColor = vec4(c, a * vAlpha);
        }
      `,
    });
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
    this.u = this.mat.uniforms as Record<string, THREE.IUniform>;
  }

  spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, s0: number, s1: number, life: number, now: number): void {
    const i = this.head;
    this.head = (this.head + 1) % this.max;
    this.px[i] = x; this.py[i] = y; this.pz[i] = z;
    this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
    this.size0[i] = s0;
    this.size1[i] = s1;
    this.rot[i] = Math.random() * TAU;
    this.spinArr[i] = (Math.random() - 0.5) * 2.2;
    this.born[i] = now;
    this.life[i] = life;
    this.active++;
  }

  update(dt: number, now: number): void {
    const pos = this.aAttr.array as Float32Array;
    const dat = this.bAttr.array as Float32Array;
    if (this.active <= 0 && !this.dirtyOnce) return;
    this.dirtyOnce = true;
    let live = 0;
    const k = Math.exp(-this.drag * dt);
    for (let i = 0; i < this.max; i++) {
      const age = now - this.born[i]!;
      const L = this.life[i]!;
      if (age < 0 || age >= L) {
        dat[i * 4 + 2] = 0;
        continue;
      }
      live++;
      this.vx[i]! *= k;
      this.vz[i]! *= k;
      this.vy[i] = this.vy[i]! * k + this.grav * dt;
      this.px[i]! += this.vx[i]! * dt;
      this.py[i]! += this.vy[i]! * dt;
      this.pz[i]! += this.vz[i]! * dt;
      this.rot[i]! += this.spinArr[i]! * dt;
      const t = age / L;
      const ease = easeOutCubic(t);
      pos[i * 3] = this.px[i]!;
      pos[i * 3 + 1] = this.py[i]!;
      pos[i * 3 + 2] = this.pz[i]!;
      dat[i * 4] = this.size0[i]! + (this.size1[i]! - this.size0[i]!) * ease;
      dat[i * 4 + 1] = this.rot[i]!;
      dat[i * 4 + 2] = Math.sin(Math.min(1, t * 1.6) * Math.PI * 0.5) * (1 - seg(t, 0.45, 1));
      dat[i * 4 + 3] = i * 0.37;
    }
    this.active = live;
    this.aAttr.needsUpdate = true;
    this.bAttr.needsUpdate = true;
  }
  private dirtyOnce = false;
}

// ---------------------------------------------------------------- impact overlay (camera child)

function makeOverlay(): { mesh: THREE.Mesh; u: Record<string, THREE.IUniform> } {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uFlash: { value: 0 },
      uLines: { value: 0 },
      uTint: { value: new THREE.Vector3(3.0, 2.0, 0.75) },
      uTime: { value: 0 },
      uAspect: { value: 1.777 },
      uInkLines: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main(){
        vUv = position.xy * 0.5 + 0.5;
        gl_Position = vec4(position.xy, 0.999, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uFlash;
      uniform float uLines;
      uniform float uInkLines;
      uniform float uTime;
      uniform float uAspect;
      uniform vec3 uTint;
      varying vec2 vUv;
      float h(float x){ return fract(sin(x * 127.1) * 43758.5453); }
      void main(){
        vec2 c = vUv * 2.0 - 1.0;
        c.x *= uAspect;
        float r = length(c);
        float a = atan(c.y, c.x);
        // radial ink speed lines: deterministic sectors, sharp inner tips
        float sector = floor((a / 6.2831853 + 0.5) * 58.0);
        float n = h(sector + 1.7);
        float inner = 0.5 + 0.42 * h(sector * 3.1 + 0.3);
        float line = step(0.72, n) * smoothstep(inner, inner + 0.16, r) * smoothstep(2.4, 1.2, r);
        line *= smoothstep(0.16, 0.02, abs(fract((a / 6.2831853 + 0.5) * 58.0) - 0.5));
        vec3 col = vec3(0.0);
        col += vec3(1.3, 0.82, 0.3) * line * (uLines + uInkLines * 1.0);
        // flash + hot core
        col += uTint * uFlash * (0.85 - 0.5 * r);
        col = col / (1.0 + col * 0.6);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 9999;
  mesh.matrixAutoUpdate = false;
  return { mesh, u: mat.uniforms as Record<string, THREE.IUniform> };
}

// ---------------------------------------------------------------- the module

interface FistSlot {
  root: THREE.Group;
  body: THREE.Mesh;
  ink: THREE.Mesh;
  u: Record<string, THREE.IUniform>;
  iu: Record<string, THREE.IUniform>;
  active: boolean;
}

interface AttackState {
  slot: EarthSlot | null;
  t: number;
  dur: number;
  rnd: () => number;
  origin: THREE.Vector3;
  dir: THREE.Vector3;
  emitted: number;
}

const DEFAULTS: Required<EarthV1Options> = { camera: undefined as unknown as THREE.Camera, quality: 1, seed: 1 };

export class EarthV1 {
  /** Add this group to the scene. Everything lives inside (except the camera overlay). */
  readonly group = new THREE.Group();
  /** Attach to the camera (added as a child automatically when `camera` was passed). */
  readonly overlay: THREE.Mesh;
  /** Last cast's impact times (seconds after cast) for audio / hit-stop wiring. */
  readonly hitTimes: Record<EarthSlot, number[]> = { light: [0.16, 0.4], heavy: [0.86, 0.98, 1.1, 1.22], move: [1.16] };
  draining = false;

  private readonly opts: Required<EarthV1Options>;
  private fists: FistSlot[] = [];
  private readonly decal: THREE.Mesh;
  private readonly decalMat: DecalMat;
  private readonly fissure: THREE.Mesh;
  private readonly fissureMat: RibbonMat;
  private readonly dome: THREE.Mesh;
  private readonly domeMat: THREE.ShaderMaterial;
  private readonly dome2: THREE.Mesh;
  private readonly pillar: THREE.Mesh;
  private readonly pillarMat: THREE.ShaderMaterial;
  private readonly chunks: DebrisField;
  private readonly plates: DebrisField;
  private readonly dust: SpriteField;
  private readonly dust2: SpriteField;
  private readonly sparks: SpriteField;
  private readonly ovU: Record<string, THREE.IUniform>;
  private readonly fistGeo: FistGeo;
  private readonly baseMats: FistMat;
  private state: AttackState;
  private clock = 0;       // scaled simulation time
  private realT = 0;       // unscaled
  private hitStop = 0;     // remaining real seconds of dilate
  private hitScale = 1;
  private seedCounter = 0;
  private castCount = 0;
  private flash = 0;
  private lines = 0;
  private camShake = 0;
  private shockR = 0;
  private shockA = 0;
  private shockSpeed = 0;
  private shockDecay = 0;
  private shock2R = 0;
  private shock2A = 0;
  private shock2Speed = 0;
  private shock2Decay = 0;

  constructor(options: EarthV1Options = {}) {
    this.opts = { ...DEFAULTS, ...options };
    const q = this.opts.quality;
    this.fistGeo = buildFistGeometry();
    this.baseMats = makeFistMaterials(this.fistGeo);

    // ---- ground decal
    this.decalMat = makeDecalMaterial();
    const decalGeo = new THREE.PlaneGeometry(64, 64, 110, 110);
    decalGeo.rotateX(-Math.PI / 2);
    this.decal = new THREE.Mesh(decalGeo, this.decalMat.mat);
    this.decal.renderOrder = 2;
    this.decal.frustumCulled = false;
    this.group.add(this.decal);

    // ---- fissure ribbon
    this.fissureMat = makeFissureMaterial();
    this.fissure = new THREE.Mesh(makeFissureGeometry(24), this.fissureMat.mat);
    this.fissure.renderOrder = 3;
    this.fissure.visible = false;
    this.group.add(this.fissure);

    // ---- shock dome(s)
    this.domeMat = makeDomeMaterial();
    const domeGeo = new THREE.SphereGeometry(1, 56, 22, 0, TAU, 0, Math.PI * 0.5);
    this.dome = new THREE.Mesh(domeGeo, this.domeMat);
    this.dome.visible = false;
    this.dome.renderOrder = 4;
    this.group.add(this.dome);
    this.dome2 = new THREE.Mesh(domeGeo, this.domeMat);
    this.dome2.visible = false;
    this.dome2.renderOrder = 4;
    this.group.add(this.dome2);

    // ---- light pillar
    this.pillarMat = makePillarMaterial();
    const pillarGeo = new THREE.CylinderGeometry(1, 1, 1, 28, 1, true);
    pillarGeo.translate(0, 0.5, 0);
    this.pillar = new THREE.Mesh(pillarGeo, this.pillarMat);
    this.pillar.visible = false;
    this.pillar.renderOrder = 5;
    this.group.add(this.pillar);

    // ---- debris (instanced rock chunks + flat plates)
    const chunkG = new THREE.IcosahedronGeometry(0.5, 0);
    {
      const p = chunkG.attributes.position as THREE.BufferAttribute;
      const rnd = mulberry32(5);
      const cache = new Map<string, number>();
      for (let i = 0; i < p.count; i++) {
        const key = `${p.getX(i).toFixed(2)}|${p.getY(i).toFixed(2)}|${p.getZ(i).toFixed(2)}`;
        let k = cache.get(key);
        if (k === undefined) { k = 0.55 + rnd() * 0.75; cache.set(key, k); }
        p.setXYZ(i, p.getX(i) * k, p.getY(i) * k * 0.85, p.getZ(i) * k);
      }
      chunkG.computeVertexNormals();
    }
    const plateG = new THREE.BufferGeometry();
    {
      const r = 0.55;
      const h = 0.14;
      const v = [
        -r, 0, -r * 0.7, r, 0, -r * 0.5, r * 0.6, 0, r * 0.9, -r * 0.8, 0, r * 0.5,
      ];
      const tri = [0, 1, 2, 0, 2, 3];
      const pos: number[] = [];
      for (const i of tri) {
        pos.push(v[i * 3]!, h, v[i * 3 + 2]!, v[i * 3]!, -h, v[i * 3 + 2]!);
      }
      // top & bottom fans
      const top: number[] = [];
      const bot: number[] = [];
      for (let i = 0; i < 4; i++) {
        top.push(v[0]!, h, v[2]!, v[i * 3]!, h, v[i * 3 + 2]!, v[((i + 1) % 4) * 3]!, h, v[((i + 1) % 4) * 3 + 2]!);
        bot.push(v[0]!, -h, v[2]!, v[((i + 1) % 4) * 3]!, -h, v[((i + 1) % 4) * 3 + 2]!, v[i * 3]!, -h, v[i * 3 + 2]!);
      }
      pos.length = 0;
      pos.push(...top, ...bot);
      plateG.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      plateG.computeVertexNormals();
    }
    const chunkMax = Math.round(150 * q);
    const plateMax = Math.round(70 * q);
    this.chunks = new DebrisField({ max: chunkMax, geometry: chunkG });
    this.plates = new DebrisField({ max: plateMax, geometry: plateG });
    this.group.add(this.chunks.mesh, this.plates.mesh);

    // ---- dust & sparks (procedural soft discs, no texture fetch)
    const noTex = null as unknown as THREE.Texture;
    this.dust = new SpriteField(noTex, Math.round(70 * q), false, [0.2, 0.165, 0.13], 1.7, 0.4);
    this.dust2 = new SpriteField(noTex, Math.round(50 * q), false, [0.34, 0.27, 0.2], 2.2, -0.5);
    this.sparks = new SpriteField(noTex, Math.round(110 * q), true, [2.8, 1.5, 0.42], 0.9, -9);
    this.dust.mesh.renderOrder = 6;
    this.dust2.mesh.renderOrder = 6;
    this.sparks.mesh.renderOrder = 7;
    this.group.add(this.dust.mesh, this.dust2.mesh, this.sparks.mesh);

    // ---- impact overlay
    const ov = makeOverlay();
    this.overlay = ov.mesh;
    this.ovU = ov.u;
    if (this.opts.camera) this.opts.camera.add(this.overlay);

    this.state = {
      slot: null, t: 0, dur: 0, rnd: mulberry32(1),
      origin: new THREE.Vector3(), dir: new THREE.Vector3(0, 0, -1), emitted: 0,
    };
    this.group.visible = true;
  }

  /** Add a pool of articulated fist rigs (each is its own body + ink outline draw). */
  private ensureFists(n: number): void {
    while (this.fists.length < n) {
      const root = new THREE.Group();
      const body = new THREE.Mesh(this.fistGeo.geometry, this.baseMats.body.clone());
      const ink = new THREE.Mesh(this.fistGeo.geometry, this.baseMats.ink.clone());
      body.frustumCulled = false;
      ink.frustumCulled = false;
      body.renderOrder = 1;
      ink.renderOrder = 0;
      root.add(ink, body);
      root.visible = false;
      this.group.add(root);
      const u = body.material.uniforms as Record<string, THREE.IUniform>;
      const iu = ink.material.uniforms as Record<string, THREE.IUniform>;
      // each clone needs its own pivot references (already unique objects)
      u.uPivot!.value = this.fistGeo.pivots;
      u.uAxis!.value = this.fistGeo.axes;
      iu.uPivot!.value = this.fistGeo.pivots;
      iu.uAxis!.value = this.fistGeo.axes;
      this.fists.push({ root, body, ink, u, iu, active: false });
    }
  }

  // ------------------------------------------------------------ public api

  /** Runtime quality scale (1 = desktop high, 0.6 = medium, 0.35 = phone turbo). */
  setQuality(q: number): void {
    this.opts.quality = Math.max(0.2, Math.min(1, q));
  }

  /**
   * Fire an attack. `origin` is the ground point it erupts around (player feet),
   * `dir` the flat horizontal aim.
   */
  cast(slot: EarthSlot, c: EarthV1Cast): void {
    this.ensureFists(slot === 'move' ? 10 : 5);
    this.castCount++;
    this.seedCounter = this.opts.seed * 1000 + this.castCount * 37;
    const rnd = mulberry32(this.seedCounter);
    const dir = new THREE.Vector3(c.dir.x, 0, c.dir.z);
    if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1);
    dir.normalize();
    const st = this.state;
    st.slot = slot;
    st.t = 0;
    st.rnd = rnd;
    st.origin.set(c.origin.x, c.origin.y ?? 0, c.origin.z);
    st.dir.copy(dir);
    st.emitted = 0;
    st.dur = slot === 'light' ? 1.5 : slot === 'heavy' ? 2.9 : 3.6;

    for (const f of this.fists) { f.active = false; f.root.visible = false; }
    this.hitStop = 0;
    this.flash = 0;
    this.lines = 0;
    this.camShake = 0;
    this.shockA = 0;
    this.shock2A = 0;
    this.fissure.visible = false;
    this.dome.visible = false;
    this.dome2.visible = false;
    this.pillar.visible = false;
    const du = this.decalMat.u;
    du.uCrackA!.value = 0;
    du.uCrackB!.value = 0;
    du.uHeat!.value = 1;
    du.uShockA!.value = 0;
    du.uShock2A!.value = 0;
    du.uBulge!.value = 0;
    du.uRingLift!.value = 0;
    du.uRumble!.value = 0;
  }

  get active(): EarthSlot | null {
    return this.state.slot;
  }

  /** Suggested camera shake amplitude (0..1) at the current instant. */
  get shake(): number {
    return this.camShake;
  }

  /** Advance the simulation by `dt` (real seconds). Internal hit-stop dilates the clock. */
  update(dt: number): void {
    const real = Math.min(0.05, Math.max(0, dt));
    this.realT += real;
    let scale = 1;
    if (this.hitStop > 0) {
      this.hitStop -= real;
      scale = this.hitScale;
    }
    const sdt = real * scale;
    this.clock += sdt;

    const st = this.state;
    const du = this.decalMat.u;
    du.uTime!.value = this.clock;

    // overlay decay
    this.flash *= Math.exp(-11 * real);
    this.lines *= Math.exp(-11 * real);
    if (this.flash < 0.002) this.flash = 0;
    if (this.lines < 0.002) this.lines = 0;
    this.camShake *= Math.exp(-8 * real);
    this.ovU.uFlash!.value = this.flash;
    this.ovU.uLines!.value = this.lines;
    this.ovU.uTime!.value = this.clock;

    // shock ring physics on the decal (A-centre and B-centre rings)
    if (this.shockA > 0.002) {
      this.shockR += this.shockSpeed * sdt;
      this.shockA *= Math.exp(-this.shockDecay * sdt);
      du.uShockR!.value = this.shockR;
      du.uShockA!.value = this.shockA;
    } else {
      du.uShockA!.value = 0;
      this.shockA = 0;
    }
    if (this.shock2A > 0.002) {
      this.shock2R += this.shock2Speed * sdt;
      this.shock2A *= Math.exp(-this.shock2Decay * sdt);
      du.uShock2R!.value = this.shock2R;
      du.uShock2A!.value = this.shock2A;
    } else {
      du.uShock2A!.value = 0;
      this.shock2A = 0;
    }

    if (st.slot) {
      st.t += sdt;
      if (st.slot === 'light') this.updateLight(st);
      else if (st.slot === 'heavy') this.updateHeavy(st);
      else this.updateMove(st);
      if (st.t > st.dur) {
        st.slot = null;
        for (const f of this.fists) { f.active = false; f.root.visible = false; }
        this.fissure.visible = false;
        this.dome.visible = false;
        this.dome2.visible = false;
        this.pillar.visible = false;
      }
    } else {
      // decals cool out
      du.uCrackA!.value = Math.max(0, (du.uCrackA!.value as number) - sdt * 0.45);
      du.uHeat!.value = Math.max(0, (du.uHeat!.value as number) - sdt * 0.4);
      du.uBulge!.value = Math.max(0, (du.uBulge!.value as number) - sdt * 3);
      du.uRingLift!.value = Math.max(0, (du.uRingLift!.value as number) - sdt * 2);
    }

    // active fists spin uniform time
    for (const f of this.fists) {
      if (!f.active) continue;
      f.u.uTime!.value = this.clock;
    }

    this.chunks.update(sdt, this.clock);
    this.plates.update(sdt, this.clock);
    this.dust.update(sdt, this.clock);
    this.dust2.update(sdt, this.clock);
    this.sparks.update(sdt, this.clock);
    this.domeMat.uniforms.uTime!.value = this.clock;
    this.pillarMat.uniforms.uTime!.value = this.clock;
    this.fissureMat.u.uTime!.value = this.clock;
  }

  // ------------------------------------------------------------ helpers

  private poseFist(
    idx: number, x: number, y: number, z: number,
    scale: number, pitch: number, yaw: number, roll: number,
    finger: number, dissolve: number, heat: number, seed: number,
  ): FistSlot {
    const f = this.fists[idx]!;
    f.active = true;
    f.root.visible = true;
    f.root.position.set(x, y, z);
    f.root.rotation.set(pitch, yaw, roll);
    f.root.scale.setScalar(scale);
    f.u.uFinger!.value = finger;
    f.iu.uFinger!.value = finger;
    f.u.uDissolve!.value = dissolve;
    f.iu.uDissolve!.value = dissolve;
    f.u.uHeat!.value = heat;
    f.u.uSeed!.value = seed;
    f.iu.uSeed!.value = seed;
    f.u.uTime!.value = this.clock;
    f.iu.uThick!.value = 0.055;
    return f;
  }

  private burst(
    x: number, y: number, z: number, rnd: () => number,
    opts: { chunks: number; speed: number; size: number; up: number; dust: number; sparks: number; spread: number },
  ): void {
    const q = this.opts.quality;
    const nc = Math.round(opts.chunks * q);
    for (let i = 0; i < nc; i++) {
      const a = rnd() * TAU;
      const sp = opts.speed * (0.35 + rnd() * 0.85);
      const s = opts.size * (0.4 + rnd() * 0.9);
      this.chunks.spawn(
        x + Math.cos(a) * opts.spread * rnd(), y + 0.2 + rnd() * 0.5, z + Math.sin(a) * opts.spread * rnd(),
        Math.cos(a) * sp * 0.55, opts.up * (0.35 + rnd()), Math.sin(a) * sp * 0.55,
        s, 1.1 + rnd() * 1.1, this.clock,
      );
    }
    const nd = Math.round(opts.dust * q);
    for (let i = 0; i < nd; i++) {
      const a = rnd() * TAU;
      const sp = opts.speed * (0.25 + rnd() * 0.5);
      this.dust.spawn(
        x + Math.cos(a) * opts.spread * 0.6, y + 0.3 + rnd() * 0.6, z + Math.sin(a) * opts.spread * 0.6,
        Math.cos(a) * sp * 0.6, 0.5 + rnd() * opts.up * 0.16, Math.sin(a) * sp * 0.6,
        0.6 + rnd() * 0.5, 2.4 + rnd() * 2.0, 0.55 + rnd() * 0.65, this.clock,
      );
    }
    const ns = Math.round(opts.sparks * q);
    for (let i = 0; i < ns; i++) {
      const a = rnd() * TAU;
      const sp = opts.speed * (0.5 + rnd() * 1.1);
      this.sparks.spawn(
        x + Math.cos(a) * opts.spread * 0.4, y + 0.4 + rnd() * 0.8, z + Math.sin(a) * opts.spread * 0.4,
        Math.cos(a) * sp * 0.5, opts.up * (0.5 + rnd() * 1.1), Math.sin(a) * sp * 0.5,
        0.11 + rnd() * 0.12, 0.02, 0.4 + rnd() * 0.45, this.clock,
      );
    }
  }

  private shatterDome(cx: number, cz: number, radius: number, rnd: () => number, count: number): void {
    const q = this.opts.quality;
    const n = Math.round(count * q);
    for (let i = 0; i < n; i++) {
      const a = rnd() * TAU;
      const el = rnd() * 0.9;
      const rr = radius * (0.55 + rnd() * 0.45);
      const px = cx + Math.cos(a) * Math.cos(el) * rr;
      const py = 0.4 + Math.sin(el) * rr * 0.9;
      const pz = cz + Math.sin(a) * Math.cos(el) * rr;
      this.plates.spawn(px, py, pz, Math.cos(a) * 7 + rnd() * 3, 4 + rnd() * 7, Math.sin(a) * 7 + rnd() * 3, 0.8 + rnd() * 0.9, 1.1 + rnd() * 0.8, this.clock);
    }
  }

  private doFlash(amount: number, dilate: number, dilateScale: number, lines: number): void {
    this.flash = Math.max(this.flash, amount);
    this.lines = Math.max(this.lines, lines);
    this.hitStop = Math.max(this.hitStop, dilate);
    this.hitScale = dilateScale;
    this.camShake = Math.max(this.camShake, Math.min(1, amount));
  }

  private shock(radius: number, speed: number, amp: number, decay: number, onB = false): void {
    if (onB) {
      this.shock2R = radius;
      this.shock2Speed = speed;
      this.shock2A = amp;
      this.shock2Decay = decay;
      return;
    }
    this.shockR = radius;
    this.shockSpeed = speed;
    this.shockA = amp;
    this.shockDecay = decay;
  }

  // ------------------------------------------------------------ LIGHT: Stone Knuckle
  // two alternating piston fists (left then right) erupting out of glowing cracks
  // and driving a brutal uppercut through the target.

  private updateLight(st: AttackState): void {
    const t = st.t;
    const du = this.decalMat.u;
    const ox = st.origin.x;
    const oz = st.origin.z;
    const dx = st.dir.x;
    const dz = st.dir.z;
    const px = -dz;
    const pz = dx;
    const A = new THREE.Vector3(ox + dx * 3.6 + px * 0.5, 0, oz + dz * 3.6 + pz * 0.5);
    const B = new THREE.Vector3(ox + dx * 4.1 - px * 0.62, 0, oz + dz * 4.1 - pz * 0.62);
    du.uA!.value.copy(A);
    du.uB!.value.copy(B);
    du.uRadA!.value = 2.1;
    du.uRadB!.value = 2.2;
    // crack growth + heat
    const growA = seg(t, 0.0, 0.13);
    const growB = seg(t, 0.2, 0.33);
    du.uCrackA!.value = growA;
    du.uCrackB!.value = growB;
    du.uHeat!.value = 1 - seg(t, 0.75, 1.5) * 0.85;
    du.uBulge!.value = 0.55 * Math.sin(Math.min(1, t / 0.13) * Math.PI) + 0.12 * fade(t, 0.13, 0.4);
    du.uBulgeR!.value = 1.6;

    const hitA = 0.15;
    const hitB = 0.39;
    const yaw = Math.atan2(dx, dz); // arm local +Z faces the target when yaw = atan2(dx, dz)
    // fist A — uppercut, leans 18° into the target
    if (t > 0.05 && t < 1.2) {
      const rise = easeOutBack(Math.min(1, (t - 0.05) / 0.17));
      const sink = easeInQuad(seg(t, 0.62, 1.05));
      const sc = 1.55;
      const y = -4.1 * sc + (4.1 * sc + 0.18) * rise - sink * 4.2 * sc;
      this.poseFist(0, A.x, y, A.z, sc, -0.34 + (1 - rise) * 0.55, yaw + 0.95, -0.08, 0.12 * fade(t, 0.15, 0.45), seg(t, 0.72, 1.0) * 0.55, 1, 1.3);
    }
    if (t > 0.29 && t < 1.42) {
      const rise = easeOutBack(Math.min(1, (t - 0.29) / 0.17));
      const sink = easeInQuad(seg(t, 0.85, 1.28));
      const sc = 1.6;
      const y = -4.1 * sc + (4.1 * sc + 0.18) * rise - sink * 4.2 * sc;
      this.poseFist(1, B.x, y, B.z, sc, -0.3 + (1 - rise) * 0.55, yaw - 0.85, 0.09, 0.16 * fade(t, 0.39, 0.66), seg(t, 0.95, 1.25) * 0.6, 1, 6.1);
    }
    // impacts
    if (st.emitted === 0 && t >= hitA) {
      st.emitted = 1;
      this.doFlash(0.5, 0.085, 0.09, 0.6);
      this.shock(0.9, 15, 1.5, 5.2);
      this.burst(A.x, 0.2, A.z, st.rnd, { chunks: 22, speed: 12, size: 0.5, up: 8, dust: 14, sparks: 26, spread: 0.7 });
    }
    if (st.emitted === 1 && t >= hitB) {
      st.emitted = 2;
      this.doFlash(0.42, 0.07, 0.12, 0.5);
      this.shock(0.8, 17, 1.3, 5.6, true);
      this.burst(B.x, 0.2, B.z, st.rnd, { chunks: 20, speed: 13, size: 0.46, up: 8, dust: 12, sparks: 24, spread: 0.7 });
    }
    // lingering embers
    if (t > 0.2 && t < 0.9 && Math.floor(t * 60) % 3 === 0) {
      this.sparks.spawn(A.x + (st.rnd() - 0.5) * 1.2, 0.3, A.z + (st.rnd() - 0.5) * 1.2, (st.rnd() - 0.5) * 1.2, 2 + st.rnd() * 4, (st.rnd() - 0.5) * 1.2, 0.12, 0.02, 0.7, this.clock);
    }
  }

  // ------------------------------------------------------------ HEAVY: Titan Piston March
  // charge: a glowing fissure sprints forward. Then a train of fists erupts along it,
  // each one lunging forward, the last colossal with a shattering strata shell.

  private heavyStops: number[] = [];

  private updateHeavy(st: AttackState): void {
    const t = st.t;
    const du = this.decalMat.u;
    const ox = st.origin.x;
    const oz = st.origin.z;
    const dx = st.dir.x;
    const dz = st.dir.z;
    const px = -dz;
    const pz = dx;
    const yaw = Math.atan2(dx, dz);

    // stops along the line
    const stops = this.heavyStops;
    stops.length = 0;
    stops.push(4.2, 8.6, 13.0, 17.6);
    const first = 0.82;
    const gap = 0.115;

    du.uA!.value.set(ox + dx * 0.4, 0, oz + dz * 0.4);
    du.uB!.value.set(ox + dx * stops[3]!, 0, oz + dz * stops[3]!);
    du.uRadA!.value = 3.0;
    du.uRadB!.value = 5.6;
    du.uCrackA!.value = seg(t, 0.0, 0.5);
    du.uCrackB!.value = seg(t, first + gap * 3 - 0.05, first + gap * 3 + 0.12);
    du.uHeat!.value = 1 - seg(t, 2.0, 2.9) * 0.9;
    du.uRumble!.value = 0.14 * fade(t, 0.05, first + 0.05);

    // fissure ribbon racing forward during the charge
    const gr = seg(t, 0.06, first - 0.02);
    this.fissure.visible = t > 0.05 && t < 1.7;
    if (this.fissure.visible) {
      this.fissure.position.set(ox, 0.03, oz);
      this.fissure.rotation.y = yaw - Math.PI / 2;
      this.fissureMat.u.uGrow!.value = gr;
      this.fissureMat.u.uHeat!.value = 1 - seg(t, 1.2, 1.7) * 0.8;
    }

    for (let i = 0; i < 4; i++) {
      const t0 = first + i * gap;
      if (t < t0 - 0.02) break;
      const big = i === 3;
      const sc = big ? 2.5 : 1.45;
      const rise = easeOutBack(Math.min(1, (t - t0 + 0.02) / (big ? 0.2 : 0.16)));
      const sink = easeInQuad(seg(t, 1.95 + i * 0.07, 2.5 + i * 0.07));
      const x = ox + dx * stops[i]!;
      const z = oz + dz * stops[i]!;
      // lunge: fist tips forward as it rises
      const lunge = easeOutCubic(Math.min(1, (t - t0) / 0.22));
      const pitch = -0.1 - lunge * 0.26 + (1 - rise) * 0.45;
      const y = -4.1 * sc + (4.1 * sc + 0.16) * rise - sink * (4.3 * sc);
      const fingerOpen = big ? 0.9 * Math.sin(Math.min(1, seg(t, t0 + 0.03, t0 + 0.2)) * Math.PI) : 0.25 * fade(t, t0 + 0.02, t0 + 0.25);
      const dissolve = seg(t, 2.05 + i * 0.07, 2.42 + i * 0.07) * 0.85 + (sink > 0.01 ? 0 : 0);
      const f = this.poseFist(i, x, y, z, sc, pitch, yaw + (i % 2 ? 0.1 : -0.1), 0.05 * (i % 2 ? 1 : -1), fingerOpen, dissolve, 1, 3.3 + i * 4.7);
      f.active = rise > 0.001 && sink < 0.99;
      f.root.visible = f.active;
      // impact beat
      if (st.emitted === i && t >= t0 + 0.06) {
        st.emitted = i + 1;
        this.doFlash(big ? 0.6 : 0.26, big ? 0.1 : 0.02, big ? 0.1 : 0.35, big ? 0.7 : 0.22);
        this.shock(big ? 2.2 : 0.7, big ? 18 : 12, big ? 2.1 : 0.95, big ? 4.4 : 6.2, true);
        this.burst(x, 0.2, z, st.rnd, {
          chunks: big ? 34 : 13, speed: big ? 16 : 10, size: big ? 0.72 : 0.42,
          up: big ? 11 : 7, dust: big ? 22 : 8, sparks: big ? 40 : 16, spread: big ? 1.1 : 0.6,
        });
      }
    }
    // final blast: strata dome + shatter + pillar
    const blast = first + gap * 3 + 0.07;
    if (st.emitted === 4 && t >= blast) {
      st.emitted = 5;
      const bx = ox + dx * stops[3]!;
      const bz = oz + dz * stops[3]!;
      this.shatterDome(bx, bz, 6.5, st.rnd, 46);
      this.dome.visible = true;
      this.dome.position.set(bx, 0.05, bz);
      this.dome2.visible = true;
      this.dome2.position.set(bx, 0.05, bz);
      this.pillar.visible = true;
      this.pillar.position.set(bx, 0, bz);
    }
    if (st.emitted >= 5) {
      const bt = t - blast;
      const r = 1.2 + easeOutCubic(Math.min(1, bt / 0.3)) * 6.6;
      const a = fade(bt, 0.0, 0.42);
      this.dome.scale.set(r, r * 0.72, r);
      this.domeMat.uniforms.uAlpha!.value = a * 1.4;
      this.dome2.scale.set(r * 0.72, r * 0.5, r * 0.72);
      this.domeMat.uniforms.uSeed!.value = 2;
      const pa = fade(bt, 0.0, 0.5);
      this.pillar.scale.set(1.5 + bt * 5.5, 13 + bt * 6, 1.5 + bt * 5.5);
      this.pillarMat.uniforms.uAlpha!.value = pa * 1.2;
      if (bt > 0.5) { this.dome.visible = false; this.dome2.visible = false; this.pillar.visible = false; }
    }
  }

  // ------------------------------------------------------------ MOVE: Titan's Crown
  // the arena cracks into a vast ring, eight colossal fingers burst up around it like a
  // closing crown of stone claws, then the buried titan's fist erupts through the centre.

  private updateMove(st: AttackState): void {
    const t = st.t;
    const du = this.decalMat.u;
    const ox = st.origin.x;
    const oz = st.origin.z;
    const dx = st.dir.x;
    const dz = st.dir.z;
    const cx = ox + dx * 3.4;
    const cz = oz + dz * 3.4;
    const yaw = Math.atan2(dx, dz);

    du.uA!.value.set(cx, 0, cz);
    du.uB!.value.set(cx, 0, cz);
    du.uRadA!.value = 9.6;
    du.uRadB!.value = 0.001;
    du.uCrackA!.value = seg(t, 0.0, 0.62);
    du.uCrackB!.value = 0;
    du.uHeat!.value = 1 - seg(t, 2.5, 3.5) * 0.9;
    // ground lifts in a ring then collapses into a bowl
    const ringGrow = seg(t, 0.05, 0.6);
    du.uRingR!.value = 1.5 + ringGrow * 7.2;
    du.uRingW!.value = 1.5;
    du.uRingLift!.value = 0.75 * Math.sin(Math.min(1, t / 0.75) * Math.PI * 0.9) * fade(t, 1.1, 2.4);
    du.uBulge!.value = 0.25 * fade(t, 0.0, 0.9);
    du.uBulgeR!.value = 3.0;

    // 8 crown fingers on a ring of radius 6.6, whipped clockwise
    const ringR = 7.4;
    const fingers = 8;
    for (let i = 0; i < fingers; i++) {
      const ang = (i / fingers) * TAU + 0.42;
      const t0 = 0.3 + i * 0.072;
      if (t < t0 - 0.02) continue;
      const rise = easeOutBack(Math.min(1, (t - t0) / 0.34));
      const sink = easeInQuad(seg(t, 2.52 + (fingers - i) * 0.04, 3.05 + (fingers - i) * 0.04));
      const fx = cx + Math.cos(ang) * ringR;
      const fz = cz + Math.sin(ang) * ringR;
      const sc = 1.72;
      const h = 4.6 * sc;
      const y = -4.1 * sc + (4.1 * sc + 0.1) * rise - sink * (4.3 * sc);
      // lean inward like a closing claw, twisting on the ring
      const inward = 0.42 + 0.32 * Math.sin(Math.min(1, (t - t0) / 0.9) * Math.PI * 0.5);
      const outward = Math.atan2(Math.cos(ang), Math.sin(ang));
      const dissolve = seg(t, 2.55 + (fingers - i) * 0.04, 2.95 + (fingers - i) * 0.04) * 0.95;
      const open = 0.55 * fade(t, t0 + 0.15, t0 + 0.9) + 0.35 * Math.max(0, Math.sin(Math.min(1, (t - t0) / 0.5) * Math.PI));
      const f = this.poseFist(i + 1, fx, y, fz, sc, inward, outward - Math.PI * 0.5, ang, open, dissolve, 1, 11 + i * 3.7);
      f.active = rise > 0.001 && sink < 0.995;
      f.root.visible = f.active;
      if (st.emitted < 8 && t >= t0 + 0.1) {
        st.emitted++;
        this.shock(0.6, 10, 0.5, 7);
        this.burst(fx, 0.2, fz, st.rnd, { chunks: 7, speed: 9, size: 0.42, up: 7, dust: 6, sparks: 10, spread: 0.5 });
      }
    }

    // titan fist through the centre
    const tt0 = 1.06;
    if (t > tt0 - 0.03) {
      const rise = easeOutBack(Math.min(1, (t - tt0) / 0.26));
      const sink = easeInQuad(seg(t, 2.7, 3.2));
      const sc = 2.9;
      const y = -4.1 * sc + (4.1 * sc + 0.2) * rise - sink * (4.4 * sc);
      const open = 0.85 * Math.sin(Math.min(1, (t - tt0) / 0.34) * Math.PI);
      const dissolve = seg(t, 2.75, 3.15) * 0.9;
      const f = this.poseFist(0, cx, y, cz, sc, -0.12 - (1 - rise) * 0.3, yaw + 0.5, 0, open, dissolve, 1, 0.7);
      f.active = rise > 0.001 && sink < 0.995;
      f.root.visible = f.active;
    }
    const blast = tt0 + 0.1;
    if (st.emitted === 8 && t >= blast) {
      st.emitted = 9;
      this.doFlash(0.62, 0.12, 0.08, 0.7);
      this.shock(1.6, 24, 2.6, 3.6);
      this.burst(cx, 0.4, cz, st.rnd, { chunks: 46, speed: 20, size: 0.85, up: 14, dust: 34, sparks: 60, spread: 1.4 });
      this.shatterDome(cx, cz, 9.0, st.rnd, 70);
      this.dome.visible = true;
      this.dome.position.set(cx, 0.05, cz);
      this.dome2.visible = true;
      this.dome2.position.set(cx, 0.05, cz);
      this.pillar.visible = true;
      this.pillar.position.set(cx, 0, cz);
    }
    if (st.emitted >= 9) {
      const bt = t - blast;
      const r = 1.6 + easeOutCubic(Math.min(1, bt / 0.42)) * 9.6;
      const a = fade(bt, 0.0, 0.6);
      this.dome.scale.set(r, r * 0.8, r);
      this.domeMat.uniforms.uAlpha!.value = a * 1.3;
      this.domeMat.uniforms.uSeed!.value = 1;
      this.dome2.scale.set(r * 0.7, r * 0.55, r * 0.7);
      const pa = fade(bt, 0.0, 1.25);
      this.pillar.scale.set(2.6 + bt * 9.0, 26 + bt * 10, 2.6 + bt * 9.0);
      this.pillarMat.uniforms.uAlpha!.value = pa * 1.5;
      if (bt > 0.7) { this.dome.visible = false; this.dome2.visible = false; }
      if (bt > 1.3) this.pillar.visible = false;
    }
  }
}
