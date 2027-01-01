import * as THREE from 'three';

/**
 * Impact Frame (GUN v3) — self-contained FX kit for the gun slice.
 * Everything here is procedural: canvas textures, one shader-driven impact burst
 * billboard, one GPU-expanded brush-smear trail, two ghost materials and two
 * instanced shell pools. No shared files are touched.
 */

// ------------------------------------------------------------------ textures

/** Clean star-burst muzzle flash: hot core, soft halo, tapered rays. */
export function createFlashTexture(): THREE.Texture {
  if (typeof document === 'undefined') return new THREE.Texture();
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  const data = img.data;
  const half = S / 2;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = (x + 0.5 - half) / half;
      const dy = (y + 0.5 - half) / half;
      const r = Math.min(1, Math.hypot(dx, dy));
      const ang = Math.atan2(dy, dx);
      const core = Math.exp(-r * r * 20);
      const halo = Math.pow(1 - r, 3.0) * 0.42;
      const rays = Math.pow(Math.abs(Math.cos(ang * 2)), 24) * Math.pow(1 - r, 2.4);
      const fine = Math.pow(Math.abs(Math.sin(ang * 2)), 40) * Math.pow(1 - r, 3.0) * 0.6;
      const a = (1 - Math.exp(-(core + halo + rays + fine) * 1.5)) * (1 - smooth01(0.82, 1, r));
      const i = (y * S + x) * 4;
      data[i] = 255;
      data[i + 1] = 246;
      data[i + 2] = 226;
      data[i + 3] = Math.round(Math.max(0, Math.min(1, a)) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Soft ink-wash smoke puff with a few internal lobes. */
export function createSmokeTexture(): THREE.Texture {
  if (typeof document === 'undefined') return new THREE.Texture();
  const S = 96;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  const data = img.data;
  const half = S / 2;
  const lobes: Array<[number, number, number]> = [
    [0, 0, 0.52],
    [0.2, -0.14, 0.34],
    [-0.22, 0.1, 0.32],
    [0.06, 0.24, 0.28],
  ];
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = (x + 0.5 - half) / half;
      const dy = (y + 0.5 - half) / half;
      let v = 0;
      for (const [ox, oy, rad] of lobes) {
        const d = Math.hypot(dx - ox, dy - oy) / rad;
        v += Math.max(0, 1 - d * d) * 0.55;
      }
      const grain = 0.86 + 0.14 * Math.sin(dx * 19 + dy * 13) * Math.sin(dy * 17 - dx * 7);
      const edge = 1 - smooth01(0.72, 1.0, Math.hypot(dx, dy));
      const a = Math.max(0, Math.min(1, v * grain * edge));
      const i = (y * S + x) * 4;
      data[i] = 236;
      data[i + 1] = 228;
      data[i + 2] = 212;
      data[i + 3] = Math.round(a * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function smooth01(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// ------------------------------------------------------------------ impact burst billboard

const burstVert = /* glsl */ `
  uniform float uSize;
  uniform float uRoll;
  varying vec2 vP;
  void main() {
    vP = position.xy;
    vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    float c = cos(uRoll);
    float s = sin(uRoll);
    vec2 q = vec2(position.x * c - position.y * s, position.x * s + position.y * c);
    mv.xy += q * uSize;
    gl_Position = projectionMatrix * mv;
  }
`;

const burstFrag = /* glsl */ `
  precision highp float;
  uniform float uProgress;
  uniform float uPolarity;
  uniform vec3 uTint;
  uniform float uAlpha;
  uniform float uSeed;
  uniform float uLines;
  varying vec2 vP;
  float hash(float n) {
    return fract(sin(n * 127.1 + uSeed * 311.7) * 43758.5453);
  }
  void main() {
    vec2 p = vP * 2.0;
    float r = length(p);
    float ang = atan(p.y, p.x);
    float TAU = 6.28318530718;

    // outer manga speed-line wedges
    float N = uLines;
    float s = (ang + 3.14159265) / TAU * N;
    float idx = floor(s);
    float f = fract(s) - 0.5;
    float h1 = hash(idx);
    float h2 = hash(idx + 17.0);
    float h3 = hash(idx + 41.0);
    float inner = mix(0.14, 0.50, h2) * (0.55 + 0.55 * uProgress);
    float outer = mix(0.60, 1.0, h1) * (1.0 - 0.12 * uProgress);
    float w = mix(0.11, 0.32, h3) * (1.0 - 0.45 * uProgress);
    float line = (1.0 - smoothstep(w * 0.5, w, abs(f)))
      * smoothstep(inner, inner + 0.06, r)
      * (1.0 - smoothstep(outer - 0.05, outer, r));

    // thin inner ticks
    float N2 = uLines * 1.8;
    float s2 = (ang + 3.14159265) / TAU * N2;
    float f2 = fract(s2) - 0.5;
    float i2 = floor(s2);
    float h4 = hash(i2 + 3.0);
    float line2 = (1.0 - smoothstep(0.035, 0.11, abs(f2)))
      * smoothstep(0.08, 0.16, r)
      * (1.0 - smoothstep(0.34 + 0.22 * h4, 0.48 + 0.22 * h4, r));

    // jagged star core
    float spikes = 0.30 + 0.09 * sin(ang * 8.0 + uSeed * 3.0) + 0.05 * sin(ang * 17.0 + 1.7 + uSeed);
    float core = 1.0 - smoothstep(spikes * 0.62, spikes, r);

    // expanding shock ring
    float ringR = mix(0.26, 0.90, uProgress);
    float ring = (1.0 - smoothstep(0.0, 0.030, abs(r - ringR))) * (1.0 - 0.35 * uProgress);

    vec3 white = vec3(1.0, 0.96, 0.88);
    vec3 ink = vec3(0.010, 0.012, 0.024);
    vec3 hot = mix(uTint, white, 0.5);

    vec3 col;
    float a;
    if (uPolarity < 0.5) {
      // FLASH frame: white-hot core, ink speed lines, tinted ring
      vec3 inkLine = vec3(0.03, 0.035, 0.06);
      float hotAmt = clamp(core * 1.25 + ring * 0.85, 0.0, 1.0);
      float inkAmt = clamp(line * 0.95 + line2 * 0.55, 0.0, 1.0);
      float tot = clamp(hotAmt + inkAmt * (1.0 - hotAmt * 0.6), 0.0, 1.0);
      vec3 hotCol = mix(uTint * 1.5, white * 2.4, clamp(core + ring * 0.4, 0.0, 1.0));
      col = mix(inkLine, hotCol, hotAmt / max(tot, 0.001));
      a = tot;
    } else {
      // INK frame: ink wedges + hot ring & hot thin ticks
      float inkAmt = clamp(line * 1.0 + core * 0.45, 0.0, 1.0);
      float hotAmt = clamp(ring * 0.95 + line2 * 0.85 + core * 0.25, 0.0, 1.0);
      float tot = clamp(inkAmt + hotAmt * (1.0 - inkAmt * 0.5), 0.0, 1.0);
      col = mix(ink, hot * 1.9, clamp(hotAmt / max(tot, 0.001), 0.0, 1.0));
      a = tot;
    }
    gl_FragColor = vec4(col, a * uAlpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export class ImpactBurst {
  readonly mesh: THREE.Mesh;
  private readonly mat: THREE.ShaderMaterial;
  private dur = 0.12;

  constructor() {
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uSize: { value: 1 },
        uRoll: { value: 0 },
        uProgress: { value: 0 },
        uPolarity: { value: 0 },
        uTint: { value: new THREE.Color(1, 0.7, 0.3) },
        uAlpha: { value: 0 },
        uSeed: { value: 1 },
        uLines: { value: 30 },
      },
      vertexShader: burstVert,
      fragmentShader: burstFrag,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 60;
    this.mesh.visible = false;
  }

  fire(size: number, tint: THREE.Color, seed: number, duration: number, lines: number): void {
    this.dur = duration;
    const u = this.mat.uniforms;
    u.uSize.value = size;
    (u.uTint.value as THREE.Color).copy(tint);
    u.uSeed.value = seed;
    u.uLines.value = lines;
    u.uRoll.value = (seed * 1.618) % 6.2831853;
    this.mesh.visible = true;
  }

  /** progress 0..1, polarity 0 = flash frame, 1 = ink frame. */
  update(progress: number, polarity: number, alpha: number): void {
    if (progress >= 1 || alpha <= 0.002) {
      this.mesh.visible = false;
      return;
    }
    const u = this.mat.uniforms;
    u.uProgress.value = progress;
    u.uPolarity.value = polarity;
    u.uAlpha.value = alpha;
    this.mesh.visible = true;
  }

  get duration(): number {
    return this.dur;
  }
}

// ------------------------------------------------------------------ smear trail ribbon

const TRAIL_SAMPLES = 8;

const trailVert = /* glsl */ `
  attribute float aSide;
  attribute float aU;
  attribute float aWidth;
  attribute vec3 aTangent;
  varying float vSide;
  varying float vU;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vec3 V = normalize(cameraPosition - wp.xyz);
    vec3 T = normalize((modelMatrix * vec4(aTangent, 0.0)).xyz + vec3(0.0001, 0.0, 0.0));
    vec3 B = normalize(cross(T, V));
    wp.xyz += B * aSide * aWidth;
    vSide = aSide;
    vU = aU;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const trailFrag = /* glsl */ `
  precision highp float;
  uniform vec3 uCore;
  uniform vec3 uEdge;
  uniform float uOpacity;
  varying float vSide;
  varying float vU;
  void main() {
    float edge = 1.0 - abs(vSide);
    float core = smoothstep(0.35, 0.95, edge);
    float n = sin(vU * 46.0 + vSide * 5.0) * 0.5 + 0.5;
    float dry = smoothstep(0.12, 0.55, n * 0.5 + edge * 0.72);
    float taper = smoothstep(0.0, 0.10, vU) * (1.0 - smoothstep(0.70, 1.0, vU));
    float a = (core * 0.9 + (1.0 - core) * 0.42 * dry) * taper * uOpacity;
    vec3 col = mix(uEdge, uCore, core);
    gl_FragColor = vec4(col, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export class SmearTrail {
  readonly mesh: THREE.Mesh;
  private readonly mat: THREE.ShaderMaterial;
  private readonly pos: Float32Array;
  private readonly tan: Float32Array;
  private readonly wid: Float32Array;
  private readonly geo: THREE.BufferGeometry;
  private readonly pts: Float32Array; // scratch samples xyz
  private alpha = 0;

  constructor() {
    const vcount = TRAIL_SAMPLES * 2;
    this.pos = new Float32Array(vcount * 3);
    this.tan = new Float32Array(vcount * 3);
    this.wid = new Float32Array(vcount);
    this.pts = new Float32Array(TRAIL_SAMPLES * 3);
    const side = new Float32Array(vcount);
    const u = new Float32Array(vcount);
    const idx: number[] = [];
    for (let i = 0; i < TRAIL_SAMPLES; i++) {
      side[i * 2] = -1;
      side[i * 2 + 1] = 1;
      u[i * 2] = i / (TRAIL_SAMPLES - 1);
      u[i * 2 + 1] = i / (TRAIL_SAMPLES - 1);
      if (i < TRAIL_SAMPLES - 1) {
        const a = i * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aTangent', new THREE.BufferAttribute(this.tan, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aWidth', new THREE.BufferAttribute(this.wid, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
    this.geo.setAttribute('aU', new THREE.BufferAttribute(u, 1));
    this.geo.setIndex(idx);
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uCore: { value: new THREE.Color(2.6, 2.3, 1.9) },
        uEdge: { value: new THREE.Color(1.4, 0.55, 0.18) },
        uOpacity: { value: 0 },
      },
      vertexShader: trailVert,
      fragmentShader: trailFrag,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 55;
    this.mesh.visible = false;
  }

  setColors(core: THREE.Color, edge: THREE.Color): void {
    (this.mat.uniforms.uCore.value as THREE.Color).copy(core);
    (this.mat.uniforms.uEdge.value as THREE.Color).copy(edge);
  }

  /**
   * Build the ribbon from a ring buffer of root-local muzzle samples.
   * `head` is the newest sample index; `age01` is the smear age 0..1; `width` is max half-width.
   */
  update(hist: Float32Array, ring: number, head: number, age01: number, width: number, strength: number): void {
    this.alpha = Math.max(0, 1 - age01) * Math.min(1, strength);
    if (this.alpha <= 0.01) {
      this.mesh.visible = false;
      return;
    }
    for (let i = 0; i < TRAIL_SAMPLES; i++) {
      const src = ((head - i) % ring + ring) % ring;
      this.pts[i * 3] = hist[src * 3];
      this.pts[i * 3 + 1] = hist[src * 3 + 1];
      this.pts[i * 3 + 2] = hist[src * 3 + 2];
    }
    for (let i = 0; i < TRAIL_SAMPLES; i++) {
      const p = i * 3;
      const pa = Math.max(0, i - 1) * 3;
      const pb = Math.min(TRAIL_SAMPLES - 1, i + 1) * 3;
      let tx = this.pts[pa] - this.pts[pb];
      let ty = this.pts[pa + 1] - this.pts[pb + 1];
      let tz = this.pts[pa + 2] - this.pts[pb + 2];
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl;
      ty /= tl;
      tz /= tl;
      const u = i / (TRAIL_SAMPLES - 1);
      const w = width * Math.pow(1 - u, 0.75) * (0.55 + 0.45 * Math.sin(u * Math.PI));
      for (let s = 0; s < 2; s++) {
        const v = i * 2 + s;
        this.pos[v * 3] = this.pts[p];
        this.pos[v * 3 + 1] = this.pts[p + 1];
        this.pos[v * 3 + 2] = this.pts[p + 2];
        this.tan[v * 3] = tx;
        this.tan[v * 3 + 1] = ty;
        this.tan[v * 3 + 2] = tz;
        this.wid[v] = w;
      }
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aTangent.needsUpdate = true;
    this.geo.attributes.aWidth.needsUpdate = true;
    this.mat.uniforms.uOpacity.value = this.alpha;
    this.mesh.visible = true;
  }

  hide(): void {
    this.mesh.visible = false;
  }
}

// ------------------------------------------------------------------ ghost smear materials

export interface GhostMats {
  ink: THREE.MeshBasicMaterial;
  accent: THREE.MeshBasicMaterial;
}

export function createGhostMaterials(): GhostMats {
  const ink = new THREE.MeshBasicMaterial({
    color: 0x0b0d16,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    toneMapped: false,
    fog: false,
  });
  const accent = new THREE.MeshBasicMaterial({
    color: 0xffb347,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    toneMapped: false,
    fog: false,
  });
  return { ink, accent };
}

// ------------------------------------------------------------------ pooled smoke sprites

export interface SmokePool {
  sprites: THREE.Sprite[];
  mats: THREE.SpriteMaterial[];
  vel: Float32Array;
  life: Float32Array;
  maxLife: Float32Array;
  size0: Float32Array;
}

export function createSmokePool(count: number, tex: THREE.Texture): SmokePool {
  const sprites: THREE.Sprite[] = [];
  const mats: THREE.SpriteMaterial[] = [];
  for (let i = 0; i < count; i++) {
    const mat = new THREE.SpriteMaterial({
      map: tex,
      color: 0xd9d2c2,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      toneMapped: false,
      fog: false,
    });
    const sp = new THREE.Sprite(mat);
    sp.visible = false;
    sp.renderOrder = 30;
    sprites.push(sp);
    mats.push(mat);
  }
  return {
    sprites,
    mats,
    vel: new Float32Array(count * 3),
    life: new Float32Array(count),
    maxLife: new Float32Array(count),
    size0: new Float32Array(count),
  };
}

// ------------------------------------------------------------------ bow tension focus ring

const tensionVert = /* glsl */ `
  uniform float uSize;
  varying vec2 vP;
  void main() {
    vP = position.xy;
    vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    mv.xy += position.xy * uSize;
    gl_Position = projectionMatrix * mv;
  }
`;

const tensionFrag = /* glsl */ `
  precision highp float;
  uniform float uDraw;
  uniform float uTremble;
  uniform float uAlpha;
  uniform float uTime;
  uniform vec3 uTint;
  varying vec2 vP;
  void main() {
    vec2 p = vP * 2.0;
    float r = length(p);
    float a = atan(p.y, p.x);
    float TAU = 6.28318530718;
    float jit = uTremble * 0.025 * sin(uTime * 61.0);
    float ringR = mix(1.0, 0.68, uDraw) + jit;
    float ring = 1.0 - smoothstep(0.0, 0.034, abs(r - ringR));
    float ring2 = 1.0 - smoothstep(0.0, 0.02, abs(r - (ringR - 0.18 + jit)));
    // rotating tick marks outside the ring
    float N = 16.0;
    float s = (a + 3.14159265) / TAU * N + uTime * 0.45;
    float f = abs(fract(s) - 0.5);
    float ticks = (1.0 - smoothstep(0.03, 0.1, f)) * smoothstep(ringR, ringR + 0.025, r) * (1.0 - smoothstep(ringR + 0.07, ringR + 0.15, r));
    // inward focus lines
    float s2 = (a + 3.14159265) / TAU * 28.0 - uTime * 0.9;
    float f2 = abs(fract(s2) - 0.5);
    float focus = (1.0 - smoothstep(0.02, 0.075, f2)) * smoothstep(0.3, 0.42, r) * (1.0 - smoothstep(ringR - 0.2, ringR - 0.12, r));
    float alpha = clamp(ring + ring2 * 0.45 + ticks * 0.7 + focus * 0.42, 0.0, 1.0) * uAlpha;
    vec3 col = mix(uTint, vec3(1.0, 0.95, 0.84), clamp(ring * 0.7 + focus * 0.3, 0.0, 1.0));
    gl_FragColor = vec4(col, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export class TensionRing {
  readonly mesh: THREE.Mesh;
  private readonly mat: THREE.ShaderMaterial;

  constructor() {
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uSize: { value: 0.55 },
        uDraw: { value: 0 },
        uTremble: { value: 0 },
        uAlpha: { value: 0 },
        uTime: { value: 0 },
        uTint: { value: new THREE.Color(2.2, 1.2, 0.4) },
      },
      vertexShader: tensionVert,
      fragmentShader: tensionFrag,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 58;
    this.mesh.visible = false;
  }

  update(alpha: number, draw: number, tremble: number, time: number, size: number): void {
    if (alpha <= 0.01) {
      this.mesh.visible = false;
      return;
    }
    const u = this.mat.uniforms;
    u.uAlpha.value = alpha;
    u.uDraw.value = draw;
    u.uTremble.value = tremble;
    u.uTime.value = time;
    u.uSize.value = size;
    this.mesh.visible = true;
  }
}
