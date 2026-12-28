import * as THREE from 'three';

const ANIME_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/**
 * Washi + sumi ink printing pass.
 *
 * The scene is rendered linear HDR into an offscreen target, then converted to
 * display sRGB, tinted onto warm washi, and overprinted with sumi contours
 * extracted from depth and luminance. Flat scene colours are preserved; there
 * is no palette flood, scanline, flicker, film grain or dark vignette.
 */
const ANIME_FRAG = /* glsl */ `
  uniform sampler2D tColor;
  uniform sampler2D tDepth;
  uniform sampler2D tNoise;
  uniform sampler2D tPaper;
  uniform vec2 uRes;
  uniform float uNear;
  uniform float uFar;
  uniform float uExposure;
  uniform float uTime;
  uniform float uDread;
  varying vec2 vUv;

  // Display-space pigments (washi, sumi, indigo, vermilion).
  const vec3 PAPER = vec3(0.945, 0.902, 0.800);
  const vec3 INK = vec3(0.102, 0.090, 0.078);
  const vec3 INDIGO = vec3(0.173, 0.275, 0.400);
  const vec3 VERMILION = vec3(0.784, 0.251, 0.165);
  const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

  float linearDepth(float d) {
    float z = d * 2.0 - 1.0;
    return (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
  }

  vec3 lin2srgb(vec3 c) {
    c = max(c, 0.0);
    vec3 lo = c * 12.92;
    vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
    return mix(lo, hi, step(vec3(0.0031308), c));
  }

  float maxComp(vec3 v) {
    v = abs(v);
    return max(v.r, max(v.g, v.b));
  }

  void main() {
    float aspect = uRes.x / max(uRes.y, 1.0);
    vec2 p = vUv * vec2(aspect, 1.0);

    // Cached noise: R low blobs, G medium pressure, B fine tooth, A second blob.
    vec4 nLow = texture2D(tNoise, p * 0.72 + vec2(0.13, 0.57));
    vec4 nMid = texture2D(tNoise, p * 2.30 + vec2(0.61, 0.29));
    vec4 nFine = texture2D(tNoise, p * 7.50 + vec2(0.83, 0.11));

    // Gentle hand-drawn wobble; dread makes the line shakier.
    float wobble = 1.0 + uDread * 1.2;
    vec2 wob = ((nLow.a - 0.5) * 2.0 + (nMid.g - 0.5) * 1.2) / uRes * wobble;
    vec2 euv = vUv + wob;
    vec2 o = (1.6 + uDread * 0.7) / uRes;

    // 5 colour + 5 depth taps.
    vec3 cC = lin2srgb(texture2D(tColor, euv).rgb * uExposure);
    vec3 cL = lin2srgb(texture2D(tColor, euv - vec2(o.x, 0.0)).rgb * uExposure);
    vec3 cR = lin2srgb(texture2D(tColor, euv + vec2(o.x, 0.0)).rgb * uExposure);
    vec3 cU = lin2srgb(texture2D(tColor, euv + vec2(0.0, o.y)).rgb * uExposure);
    vec3 cD = lin2srgb(texture2D(tColor, euv - vec2(0.0, o.y)).rgb * uExposure);

    float dC = linearDepth(texture2D(tDepth, euv).r);
    float dL = linearDepth(texture2D(tDepth, euv - vec2(o.x, 0.0)).r);
    float dR = linearDepth(texture2D(tDepth, euv + vec2(o.x, 0.0)).r);
    float dU = linearDepth(texture2D(tDepth, euv + vec2(0.0, o.y)).r);
    float dD = linearDepth(texture2D(tDepth, euv - vec2(0.0, o.y)).r);

    // ---- scene colour: keep flat pigments, tint onto washi, lift blacks to indigo
    vec3 col = cC;
    vec3 warm = mix(vec3(1.0), PAPER * 1.09, 0.72);
    col *= warm;

    float l0 = dot(col, LUMA);
    float shade = 1.0 - smoothstep(0.02, 0.26, l0);
    col = mix(col, col * 0.80 + INDIGO * 0.20, shade * 0.24);

    // ---- washi substrate: mottled fibre field fixed to the screen
    vec3 paper = texture2D(tPaper, p * 1.32 + vec2(0.07, 0.03)).rgb;
    float fibre = dot(paper, vec3(0.333));
    col *= 0.88 + 0.20 * fibre;
    float bright = smoothstep(0.48, 0.95, dot(col, LUMA));
    col += (fibre - 0.72) * PAPER * 0.18 * bright;

    // ---- contour extraction: depth silhouettes + luminance/chroma steps
    float rel = (abs(dL - dC) + abs(dR - dC) + abs(dU - dC) + abs(dD - dC)) / (4.0 * max(dC, 0.3));
    float depthEdge = smoothstep(0.026, 0.09, rel) * (1.0 - smoothstep(260.0, 520.0, dC));

    vec3 eL = cC - cL;
    vec3 eR = cC - cR;
    vec3 eU = cC - cU;
    vec3 eD = cC - cD;
    float lumaEdge = max(max(abs(dot(eL, LUMA)), abs(dot(eR, LUMA))), max(abs(dot(eU, LUMA)), abs(dot(eD, LUMA))));
    float chromaEdge = max(
      max(maxComp(eL - dot(eL, LUMA)), maxComp(eR - dot(eR, LUMA))),
      max(maxComp(eU - dot(eU, LUMA)), maxComp(eD - dot(eD, LUMA)))
    );
    float edgeGain = 0.86 + 0.34 * nMid.r;
    float lumaLine = smoothstep(0.105, 0.27, lumaEdge * edgeGain);
    float chromaLine = smoothstep(0.12, 0.34, chromaEdge * edgeGain) * 0.72;

    // Sky sphere is pinned to the far plane; keep its paper/motifs free of ink edges.
    float skyMask = smoothstep(420.0, 700.0, dC);
    float ground = 1.0 - skyMask;
    float edge = max(depthEdge, max(lumaLine, chromaLine) * ground);

    // Brush pressure: varied width and dry-bristle gaps, never a uniform vector line.
    float pressure = 0.55 + 0.45 * smoothstep(0.20, 0.80, nMid.g);
    edge *= 0.70 + 0.42 * pressure;
    float dry = smoothstep(0.18, 0.44, nFine.g * 0.62 + nMid.b * 0.38);
    edge *= mix(0.48, 1.0, dry);
    edge = clamp(edge, 0.0, 0.96);

    col = mix(col, INK, edge);

    // ---- corruption: vermilion ink bleeding in from blotches/edges, never darkening
    float blot = smoothstep(0.50, 0.82, nLow.r * 0.55 + nMid.r * 0.35 + 0.14);
    float rim = smoothstep(0.34, 0.74, length((vUv - 0.5) * vec2(1.05, 1.12)));
    float corrupt = blot * (0.28 + 0.72 * rim) * smoothstep(0.0, 0.35, uDread);
    col = mix(col, VERMILION, clamp(corrupt * (0.45 + 0.4 * uDread), 0.0, 0.55));

    // ---- aged-paper edge, warm rather than dark
    float vig = smoothstep(0.50, 1.06, length((vUv - 0.5) * vec2(1.06, 1.18)));
    col *= mix(vec3(1.0), vec3(0.93, 0.88, 0.80), vig * 0.40);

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
 * Tileable washi fibre tile. Stored as raw display values (NoColorSpace): a
 * warm mid-tone ground with long light/dark fibres and soft mottling, so the
 * post shader can multiply it over the scene without hue shifts.
 */
function createPaperTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rng = mulberry32(0x9e3779b9);

  ctx.fillStyle = '#c9bda6';
  ctx.fillRect(0, 0, size, size);

  // Soft mottling: wrap by drawing each blob at its 3x3 periodic neighbours.
  const blob = (x: number, y: number, r: number, color: string) => {
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        const g = ctx.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        g.addColorStop(0, color);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
      }
    }
  };
  for (let i = 0; i < 22; i++) {
    const light = rng() > 0.45;
    blob(rng() * size, rng() * size, 50 + rng() * 110, light ? 'rgba(250,242,222,0.10)' : 'rgba(92,78,58,0.08)');
  }

  // Long mulberry fibres.
  for (let i = 0; i < 1300; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const len = 14 + rng() * 72;
    const ang = rng() * Math.PI * 2;
    const bend = (rng() - 0.5) * 0.9;
    const light = rng() > 0.36;
    ctx.strokeStyle = light ? `rgba(255,248,230,${0.10 + rng() * 0.16})` : `rgba(78,66,48,${0.06 + rng() * 0.10})`;
    ctx.lineWidth = 0.5 + rng() * 1.1;
    ctx.lineCap = 'round';
    const ex = x + Math.cos(ang) * len;
    const ey = y + Math.sin(ang) * len;
    const mx = (x + ex) / 2 + Math.cos(ang + Math.PI / 2) * bend * len * 0.35;
    const my = (y + ey) / 2 + Math.sin(ang + Math.PI / 2) * bend * len * 0.35;
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        if (ex + ox < -4 || ex + ox > size + 4 || ey + oy < -4 || ey + oy > size + 4) continue;
        ctx.beginPath();
        ctx.moveTo(x + ox, y + oy);
        ctx.quadraticCurveTo(mx + ox, my + oy, ex + ox, ey + oy);
        ctx.stroke();
      }
    }
  }

  // Fine flecks/bark inclusions.
  for (let i = 0; i < 900; i++) {
    const dark = rng() > 0.5;
    ctx.fillStyle = dark ? `rgba(72,60,44,${0.10 + rng() * 0.14})` : `rgba(255,248,232,${0.10 + rng() * 0.16})`;
    const r = 0.4 + rng() * 1.2;
    ctx.fillRect(rng() * size, rng() * size, r, r * (0.6 + rng()));
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Full-screen washi + sumi post pass: renders the scene to an offscreen HDR
 * target (colour + depth), then prints it onto luminous washi with flat
 * pigments, dry-brush sumi contours, and vermilion corruption bleed.
 */
export class AnimePass {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly rt: THREE.WebGLRenderTarget;
  private readonly depthTex: THREE.DepthTexture;
  private readonly noiseTex: THREE.DataTexture;
  private readonly paperTex: THREE.CanvasTexture;
  private readonly material: THREE.ShaderMaterial;
  private readonly quad: THREE.Mesh;
  private readonly quadScene = new THREE.Scene();
  private readonly quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly uRes = new THREE.Vector2(1, 1);
  private readonly uNear = { value: 0.06 };
  private readonly uFar = { value: 900 };
  private readonly uExposure = { value: 1.0 };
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
    this.paperTex = createPaperTexture();
    this.material = new THREE.ShaderMaterial({
      name: 'WashiInkPost',
      uniforms: {
        tColor: { value: this.rt.texture },
        tDepth: { value: this.depthTex },
        tNoise: { value: this.noiseTex },
        tPaper: { value: this.paperTex },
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
    this.paperTex.dispose();
    this.material.dispose();
    this.quad.geometry.dispose();
    this.quadScene.remove(this.quad);
  }
}
