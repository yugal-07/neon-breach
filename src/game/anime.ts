import * as THREE from 'three';

const ANIME_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const ANIME_FRAG = /* glsl */ `
  uniform sampler2D tColor;
  uniform sampler2D tDepth;
  uniform sampler2D tNoise;
  uniform sampler2D tPalette;
  uniform vec2 uRes;
  uniform float uNear;
  uniform float uFar;
  uniform float uExposure;
  uniform float uTime;
  uniform float uDread;
  varying vec2 vUv;

  // Cold night paper, bone chalk lines and dried-blood ink.
  const vec3 PAPER = vec3(0.030, 0.036, 0.050);
  const vec3 DEEP_SHADE = vec3(0.006, 0.008, 0.013);
  const vec3 INK = vec3(0.72, 0.74, 0.68);
  const vec3 BLOOD = vec3(0.40, 0.025, 0.018);
  const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

  float linearDepth(float d) {
    float z = d * 2.0 - 1.0;
    return (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
  }

  // 1D hue ramp of the curated coloured-pencil palette (baked in TS).
  vec3 palette(float h) {
    return texture2D(tPalette, vec2(fract(h), 0.5)).rgb;
  }

  vec3 hueSatVal(vec3 c) {
    float mx = max(c.r, max(c.g, c.b));
    float mn = min(c.r, min(c.g, c.b));
    float d = mx - mn;
    float h = 0.0;
    if (d > 1e-4) {
      if (mx == c.r) h = (c.g - c.b) / d;
      else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
      else h = (c.r - c.g) / d + 4.0;
      h = fract(h / 6.0);
    }
    return vec3(h, d / max(mx, 1e-4), mx);
  }

  float maxComp(vec3 v) {
    v = abs(v);
    return max(v.r, max(v.g, v.b));
  }

  void main() {
    float aspect = uRes.x / max(uRes.y, 1.0);
    vec2 p = vUv * vec2(aspect, 1.0);

    // ---- cached noise taps (cheap, no procedural hashing)
    vec4 nLow = texture2D(tNoise, p * 0.72 + vec2(0.13, 0.57));
    vec4 nMid = texture2D(tNoise, p * 2.30 + vec2(0.61, 0.29));
    vec4 nFine = texture2D(tNoise, p * 7.50 + vec2(0.83, 0.11));

    // Static hand-drawn wobble: edges are sampled on a gently displaced grid.
    vec2 wob = ((nLow.a - 0.5) * 2.0 + (nMid.g - 0.5) * 1.3) / uRes * (1.0 + uDread * 0.85);
    vec2 euv = vUv + wob;
    vec2 o = 1.5 / uRes;

    // ---- 5 colour + 5 depth taps (scene is linear HDR)
    vec3 cC = max(texture2D(tColor, euv).rgb, 0.0) * uExposure;
    vec3 cL = max(texture2D(tColor, euv - vec2(o.x, 0.0)).rgb, 0.0) * uExposure;
    vec3 cR = max(texture2D(tColor, euv + vec2(o.x, 0.0)).rgb, 0.0) * uExposure;
    vec3 cU = max(texture2D(tColor, euv + vec2(0.0, o.y)).rgb, 0.0) * uExposure;
    vec3 cD = max(texture2D(tColor, euv - vec2(0.0, o.y)).rgb, 0.0) * uExposure;

    float dC = linearDepth(texture2D(tDepth, euv).r);
    float dL = linearDepth(texture2D(tDepth, euv - vec2(o.x, 0.0)).r);
    float dR = linearDepth(texture2D(tDepth, euv + vec2(o.x, 0.0)).r);
    float dU = linearDepth(texture2D(tDepth, euv + vec2(0.0, o.y)).r);
    float dD = linearDepth(texture2D(tDepth, euv - vec2(0.0, o.y)).r);

    // ---- edges: depth silhouettes + tone-compressed luminance & chroma steps
    float rel = (abs(dL - dC) + abs(dR - dC) + abs(dU - dC) + abs(dD - dC)) / (4.0 * max(dC, 0.3));
    float depthEdge = smoothstep(0.035, 0.14, rel) * (1.0 - smoothstep(320.0, 620.0, dC));

    vec3 sC = cC / (1.0 + cC);
    vec3 sL = cL / (1.0 + cL);
    vec3 sR = cR / (1.0 + cR);
    vec3 sU = cU / (1.0 + cU);
    vec3 sD = cD / (1.0 + cD);
    // Centre-to-neighbour steps: luminance catches tonal marks, the luminance-free
    // residual catches hue-only changes (coloured frames, trim, doors) at equal brightness,
    // and comparing against the centre keeps thin texture lines continuous.
    vec3 eL = sC - sL;
    vec3 eR = sC - sR;
    vec3 eU = sC - sU;
    vec3 eD = sC - sD;
    float lumaEdge = max(max(abs(dot(eL, LUMA)), abs(dot(eR, LUMA))), max(abs(dot(eU, LUMA)), abs(dot(eD, LUMA))));
    float chromaEdge = max(
      max(maxComp(eL - dot(eL, LUMA)), maxComp(eR - dot(eR, LUMA))),
      max(maxComp(eU - dot(eU, LUMA)), maxComp(eD - dot(eD, LUMA)))
    );
    float edgeGain = 0.82 + 0.36 * nMid.r;
    float lumaLine = smoothstep(0.065, 0.19, lumaEdge * edgeGain);
    float chromaLine = smoothstep(0.050, 0.15, chromaEdge * edgeGain);
    float lineEdge = max(lumaLine, chromaLine * 0.90);

    // The sky sphere is pinned to the far plane (~uFar); distant skyline sits < 260.
    float skyMask = smoothstep(480.0, 820.0, dC);
    float ground = 1.0 - skyMask;

    float mx = max(cC.r, max(cC.g, cC.b));
    float l = mx / (1.0 + mx);
    vec3 hsv = hueSatVal(cC);
    vec3 hueCol = palette(hsv.x);

    float pressure = 0.55 + 0.45 * smoothstep(0.20, 0.78, nMid.g);
    float edge = clamp(max(depthEdge, lineEdge * 0.82 * (1.0 - skyMask * 0.75)), 0.0, 1.0);
    edge *= 0.78 + 0.22 * pressure;

    // ---- night paper with grain only (no low-frequency colour blobs)
    float tooth = clamp(nFine.b * 0.62 + nMid.b * 0.38, 0.0, 1.0);
    float grain = (nFine.b - 0.5) * (0.045 + 0.085 * uDread) + (nMid.b - 0.5) * 0.018;
    vec3 col = PAPER * (1.0 + grain * 1.6);

    // ---- deep ink shadow + moonlit graphite wash on lit surfaces
    float shade = (1.0 - smoothstep(0.02, 0.22, l)) * ground;
    col = mix(col, DEEP_SHADE, clamp(shade * 0.5 * (0.75 + 0.25 * tooth), 0.0, 0.5));
    float lit = smoothstep(0.03, 0.2, l) * ground;
    col = mix(col, vec3(0.34, 0.36, 0.38), lit * (0.58 + 0.14 * tooth + 0.05 * uDread));

    // ---- spectral coloured-pencil marks (windows, signs, flesh, weapons)
    float hueW = smoothstep(0.24, 0.52, hsv.y) * smoothstep(0.06, 0.22, l);
    float neon = hueW * smoothstep(0.07, 0.26, l) * ground;
    col = mix(col, hueCol * (0.92 + 0.08 * tooth), neon * (0.84 + 0.14 * tooth));
    col += hueCol * neon * 0.06;
    col = mix(col, vec3(0.88, 0.88, 0.82), smoothstep(0.68, 0.94, l) * neon * 0.24);

    // ---- night sky: moon, stars, drifting clouds and blood horizon from the sky shader
    vec3 skyTone = 1.0 - exp(-cC * 2.05);
    col = mix(col, skyTone, skyMask);

    // ---- bone-chalk ink outlines (pressure variation keeps them hand-drawn)
    col = mix(col, INK, clamp(edge * (0.74 + 0.3 * pressure + 0.08 * uDread), 0.0, 0.95));

    // ---- heavy film grain, scanlines and dread flicker
    float lightMask = 1.0 - smoothstep(0.12, 0.48, l);
    col += vec3(grain) * (0.5 + 1.9 * lightMask);
    float scan = 0.5 + 0.5 * sin(vUv.y * uRes.y * 1.55 + uTime * 1.4);
    col *= 0.965 + 0.045 * scan;
    float flick = step(0.991, fract(sin(floor(uTime * 11.0) * 78.233) * 43758.5453));
    col *= 1.0 - flick * (0.10 + 0.22 * uDread);

    // ---- blood-dark vignette closing in with dread
    vec2 q = vUv - 0.5;
    float vig = smoothstep(0.30, 0.98, length(q * vec2(1.05, 1.24)) * (1.25 + 0.28 * uDread));
    col = mix(col, BLOOD * 0.5, vig * (0.28 + 0.3 * uDread));
    col *= mix(vec3(1.0), vec3(0.06, 0.065, 0.085), vig * (0.86 + 0.1 * uDread));

    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }
`;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tileable multi-octave value noise in [0,1]. */
function periodicNoise(size: number, cells: number, octaves: number, seed: number): Float32Array {
  const out = new Float32Array(size * size);
  const rng = mulberry32(seed);
  let ampSum = 0;
  for (let o = 0; o < octaves; o++) {
    const lattice = cells << o;
    const amp = 1 / (1 << o);
    ampSum += amp;
    const grid = new Float32Array(lattice * lattice);
    for (let i = 0; i < grid.length; i++) grid[i] = rng();
    for (let y = 0; y < size; y++) {
      const gy = (y / size) * lattice;
      const y0 = Math.floor(gy);
      const y1 = (y0 + 1) % lattice;
      const fy = gy - y0;
      const sy = fy * fy * (3 - 2 * fy);
      const row0 = (y0 % lattice) * lattice;
      const row1 = y1 * lattice;
      for (let x = 0; x < size; x++) {
        const gx = (x / size) * lattice;
        const x0 = Math.floor(gx);
        const x1 = (x0 + 1) % lattice;
        const fx = gx - x0;
        const sx = fx * fx * (3 - 2 * fx);
        const a = grid[row0 + (x0 % lattice)]!;
        const b = grid[row0 + x1]!;
        const c = grid[row1 + (x0 % lattice)]!;
        const d = grid[row1 + x1]!;
        const top = a + (b - a) * sx;
        const bot = c + (d - c) * sx;
        out[y * size + x]! += (top + (bot - top) * sy) * amp;
      }
    }
  }
  const inv = 1 / ampSum;
  for (let i = 0; i < out.length; i++) out[i]! *= inv;
  return out;
}

const NOISE_SIZE = 256;
const PALETTE_SIZE = 128;

/** R: slow region blobs, G: medium pressure/breaks, B: fine tooth, A: second region noise. */
function createNoiseTexture(): THREE.DataTexture {
  const r = periodicNoise(NOISE_SIZE, 4, 2, 0x1a2b3c);
  const g = periodicNoise(NOISE_SIZE, 10, 2, 0x2b3c4d);
  const b = periodicNoise(NOISE_SIZE, 28, 3, 0x3c4d5e);
  const a = periodicNoise(NOISE_SIZE, 5, 2, 0x4d5e6f);
  const data = new Uint8Array(NOISE_SIZE * NOISE_SIZE * 4);
  const count = NOISE_SIZE * NOISE_SIZE;
  const expand = (v: number) => Math.max(0, Math.min(1, (v - 0.5) * 1.5 + 0.5));
  for (let i = 0; i < count; i++) {
    data[i * 4] = Math.round(expand(r[i]!) * 255);
    data[i * 4 + 1] = Math.round(Math.max(0, Math.min(1, g[i]!)) * 255);
    data[i * 4 + 2] = Math.round(Math.max(0, Math.min(1, b[i]!)) * 255);
    data[i * 4 + 3] = Math.round(expand(a[i]!) * 255);
  }
  const tex = new THREE.DataTexture(data, NOISE_SIZE, NOISE_SIZE, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Cyclic hue ramp of the spectral coloured pencils (blood red, ember, bilious
 * green, spectral teal, cold cyan, phthalo, violet, bruised magenta) in display sRGB.
 */
function createPaletteTexture(): THREE.DataTexture {
  const stops: Array<[number, [number, number, number]]> = [
    [-10, [255, 74, 66]], // blood red
    [16, [255, 122, 64]], // ember
    [38, [247, 190, 84]], // sickly ochre
    [78, [148, 210, 86]], // bilious green
    [140, [78, 208, 170]], // spectral teal-green
    [190, [64, 172, 214]], // cold cyan
    [232, [96, 112, 222]], // phthalo blue
    [280, [152, 94, 214]], // violet
    [320, [232, 84, 168]], // bruised magenta
    [350, [255, 74, 66]], // blood red
    [376, [255, 122, 64]],
  ];
  const data = new Uint8Array(PALETTE_SIZE * 4);
  for (let i = 0; i < PALETTE_SIZE; i++) {
    const deg = (i / PALETTE_SIZE) * 360;
    let k = 0;
    while (k < stops.length - 2 && deg > stops[k + 1]![0]) k++;
    const [d0, c0] = stops[k]!;
    const [d1, c1] = stops[k + 1]!;
    const t = Math.max(0, Math.min(1, (deg - d0) / (d1 - d0)));
    for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.round(c0[c]! + (c1[c]! - c0[c]!) * t);
    data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, PALETTE_SIZE, 1, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Full-screen sketch post pass: renders the scene to an offscreen HDR target
 * (colour + depth), then maps it to warm paper with flat hue-mapped coloured-pencil
 * marks on saturated facade details, faint neutral graphite shading and wobbly
 * graphite ink outlines from luminance, chroma and depth edges.
 */
export class AnimePass {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly rt: THREE.WebGLRenderTarget;
  private readonly depthTex: THREE.DepthTexture;
  private readonly noiseTex: THREE.DataTexture;
  private readonly paletteTex: THREE.DataTexture;
  private readonly material: THREE.ShaderMaterial;
  private readonly quad: THREE.Mesh;
  private readonly quadScene = new THREE.Scene();
  private readonly quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly uRes = new THREE.Vector2(1, 1);
  private readonly uNear = { value: 0.06 };
  private readonly uFar = { value: 900 };
  private readonly uExposure = { value: 1.06 };
  private readonly uTime = { value: 0 };
  private readonly uDread = { value: 0 };
  private width = 1;
  private height = 1;

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer;
    this.depthTex = new THREE.DepthTexture(1, 1);
    this.depthTex.minFilter = THREE.NearestFilter;
    this.depthTex.magFilter = THREE.NearestFilter;
    this.rt = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture: this.depthTex,
    });
    this.rt.texture.generateMipmaps = false;
    this.noiseTex = createNoiseTexture();
    this.paletteTex = createPaletteTexture();
    this.material = new THREE.ShaderMaterial({
      name: 'AnimePost',
      uniforms: {
        tColor: { value: this.rt.texture },
        tDepth: { value: this.depthTex },
        tNoise: { value: this.noiseTex },
        tPalette: { value: this.paletteTex },
        uRes: { value: this.uRes },
        uNear: this.uNear,
        uFar: this.uFar,
        uExposure: this.uExposure,
        uTime: this.uTime,
        uDread: this.uDread,
      },
      vertexShader: ANIME_VERT,
      fragmentShader: ANIME_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  setSize(width: number, height: number): void {
    const w = Number.isFinite(width) ? Math.max(2, Math.floor(width)) : 2;
    const h = Number.isFinite(height) ? Math.max(2, Math.floor(height)) : 2;
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.rt.setSize(w, h);
    this.uRes.set(w, h);
  }

  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, time: number, dread = 0): void {
    const renderer = this.renderer;
    const gl = renderer.getContext();
    if (!gl || gl.isContextLost()) return;
    this.uNear.value = camera.near;
    this.uFar.value = camera.far;
    this.uTime.value = time;
    this.uDread.value = Math.max(0, Math.min(1, dread));
    // Scene renders into an HDR target, so three's own tonemapping is skipped;
    // drive the shader's exposure from the same renderer setting.
    this.uExposure.value = renderer.toneMappingExposure;

    // Embedded/zoomed browsers can allocate a smaller backbuffer than canvas.width,
    // so the scene renders at full target resolution and the final quad uses the
    // real drawing-buffer viewport to avoid clipping.
    const bufW = gl.drawingBufferWidth || this.width;
    const bufH = gl.drawingBufferHeight || this.height;

    renderer.setRenderTarget(this.rt);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    const pr = renderer.getPixelRatio();
    if (bufW > 0 && bufH > 0) {
      renderer.setViewport(0, 0, Math.max(1, Math.round(bufW / pr)), Math.max(1, Math.round(bufH / pr)));
    }
    renderer.render(this.quadScene, this.quadCam);
  }

  dispose(): void {
    this.rt.dispose();
    this.depthTex.dispose();
    this.noiseTex.dispose();
    this.paletteTex.dispose();
    this.material.dispose();
    this.quad.geometry.dispose();
    this.quadScene.remove(this.quad);
  }
}
