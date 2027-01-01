import * as THREE from 'three';
import type { PostMode, QualitySettings } from './constants';

/** Bloom extract threshold: HDR keeps the 1.0 linear luma gate; LDR clips at 1.0 so gate lower. */
const HDR_BLOOM_THRESHOLD = 1.0;
const LDR_BLOOM_THRESHOLD = 0.75;

/** Per-frame post hints folded in from the elemental attack kits (one shared pass). */
export interface AnimeFx {
  flash: number;
  tintR: number;
  tintG: number;
  tintB: number;
  zoomBlur: number;
  chroma: number;
  desat: number;
  speedLines: number;
  frost: number;
  heat: number;
  heatX: number;
  heatY: number;
  radial: number;
  impact: number;
  bloom: number;
  focusU: number;
  focusV: number;
  hasFocus: boolean;
}

const QUAD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/** Half-res bright extract (HDR threshold 1.0, LDR threshold ~0.75): fireflies clamped to 8. */
const BLOOM_EXTRACT_FRAG = /* glsl */ `
  uniform sampler2D tColor;
  uniform float uThreshold;
  varying vec2 vUv;

  void main() {
    vec3 c = clamp(texture2D(tColor, vUv).rgb, 0.0, 8.0);
    float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    vec3 outc = vec3(0.0);
    if (luma > uThreshold) {
      outc = c * ((luma - uThreshold) / luma);
    }
    gl_FragColor = vec4(outc, 1.0);
  }
`;

/** Separable 5-tap linear-sampled Gaussian (uStep = direction * texel * radius). */
const BLOOM_BLUR_FRAG = /* glsl */ `
  uniform sampler2D tInput;
  uniform vec2 uStep;
  varying vec2 vUv;

  void main() {
    vec2 step1 = uStep * 1.3846153846;
    vec2 step2 = uStep * 3.2307692308;
    vec3 c = texture2D(tInput, vUv).rgb * 0.2270270270;
    c += (texture2D(tInput, vUv + step1).rgb + texture2D(tInput, vUv - step1).rgb) * 0.3162162162;
    c += (texture2D(tInput, vUv + step2).rgb + texture2D(tInput, vUv - step2).rgb) * 0.0702702703;
    gl_FragColor = vec4(c, 1.0);
  }
`;

/**
 * Clean display pass: adds bloom in linear HDR, converts to sRGB with exposure,
 * applies a subtle filmic grade (S-curve, saturation, cool/warm split tone),
 * subtle vignette, and a smooth vermilion edge aura for dread.
 */
const ANIME_FRAG = /* glsl */ `
  uniform sampler2D tColor;
  uniform sampler2D tBloom;
  uniform float uExposure;
  uniform float uDread;
  uniform float uBloom;
  uniform float uFxFlash;
  uniform vec3 uFxFlashTint;
  uniform float uFxZoom;
  uniform float uFxChroma;
  uniform float uFxDesat;
  uniform float uFxLines;
  uniform float uFxFrost;
  uniform float uFxHeat;
  uniform vec2 uFxHeatPos;
  uniform vec2 uFxFocus;
  uniform float uFxRadial;
  uniform float uFxImpact;
  uniform float uFxBloom;
  uniform float uFxTime;
  varying vec2 vUv;

  const vec3 VERMILION = vec3(0.784, 0.251, 0.165);

  vec3 lin2srgb(vec3 c) {
    c = max(c, 0.0);
    vec3 lo = c * 12.92;
    vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
    return mix(lo, hi, step(vec3(0.0031308), c));
  }

  vec3 sampleScene(vec2 uv) {
    return texture2D(tColor, uv).rgb + texture2D(tBloom, uv).rgb * uBloom * uFxBloom;
  }

  void main() {
    vec2 uv = vUv;

    // heat shimmer around the heat focus
    if (uFxHeat > 0.001) {
      vec2 hd = vUv - uFxHeatPos;
      float fall = exp(-dot(hd, hd) * 9.0);
      uv += vec2(sin(vUv.y * 70.0 + uFxTime * 13.0), cos(vUv.x * 84.0 + uFxTime * 11.0)) * (0.007 * uFxHeat * fall);
    }

    vec3 hdr = sampleScene(uv);

    // chromatic split away from the focus
    if (uFxChroma > 0.001) {
      vec2 cd = (uv - uFxFocus) * (0.014 * uFxChroma);
      vec3 hr = sampleScene(uv + cd);
      vec3 hb = sampleScene(uv - cd);
      hdr.r = mix(hdr.r, hr.r, 0.75);
      hdr.b = mix(hdr.b, hb.b, 0.75);
    }

    // zoom blur streaming from the focus
    if (uFxZoom > 0.001) {
      vec2 dz = uv - uFxFocus;
      vec3 acc = hdr;
      for (int i = 1; i <= 4; i++) {
        float s = (float(i) / 4.0) * uFxZoom * 0.085;
        acc += sampleScene(uFxFocus + dz * (1.0 - s));
      }
      hdr = acc / 5.0;
    }

    vec3 col = clamp(lin2srgb(hdr * uExposure), 0.0, 1.0);

    // Mild filmic S-curve: deeper toe, rounded shoulder, midtones held.
    vec3 curved = col * col * (3.0 - 2.0 * col);
    col = mix(col, curved, 0.22);

    // Slight saturation lift.
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(vec3(luma), col, 1.10);

    // Split tone: cool indigo shadows, warm highlights.
    vec3 tint = mix(vec3(0.92, 0.95, 1.08), vec3(1.05, 1.01, 0.95), smoothstep(0.05, 0.85, luma));
    col = clamp(col * tint, 0.0, 1.0);

    float vig = smoothstep(0.55, 1.08, length((vUv - 0.5) * vec2(1.06, 1.16)));
    col *= 1.0 - vig * 0.16;

    float edge = smoothstep(0.38, 0.86, length((vUv - 0.5) * vec2(1.05, 1.14)));
    col = mix(col, VERMILION, edge * smoothstep(0.0, 0.5, uDread) * 0.42);

    // aracne kit post: desaturate, frozen edges, impact posterise, radial smear, speed lines, flash
    if (uFxDesat > 0.001) {
      float dl = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(col, vec3(dl), clamp(uFxDesat, 0.0, 0.85));
    }
    if (uFxFrost > 0.001) {
      float fe = smoothstep(0.24, 0.86, length((vUv - 0.5) * vec2(1.08, 1.18)));
      vec3 icy = col * vec3(0.76, 0.93, 1.2) + vec3(0.03, 0.09, 0.14);
      col = mix(col, icy, clamp(uFxFrost, 0.0, 1.0) * fe * 0.9);
    }
    if (uFxImpact > 0.001) {
      vec3 q = floor(col * 5.0 + 0.5) / 5.0;
      col = mix(col, q, clamp(uFxImpact, 0.0, 1.0));
      float il = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = clamp(mix(vec3(il), col, 1.35), 0.0, 1.0);
    }
    if (uFxRadial > 0.001) {
      vec2 rv = vUv - uFxFocus;
      float rl = length(rv);
      vec2 rd = rv / max(rl, 0.0001);
      vec3 acc = vec3(0.0);
      for (int i = 1; i <= 4; i++) {
        vec2 u2 = vUv + rd * ((float(i) / 4.0) * uFxRadial * 0.09);
        acc += clamp(lin2srgb(sampleScene(u2) * uExposure), 0.0, 1.0);
      }
      col = mix(col, acc * 0.25, clamp(uFxRadial, 0.0, 1.0) * 0.55);
    }
    if (uFxLines > 0.001) {
      vec2 ld = vUv - 0.5;
      float lr = length(ld);
      float la = atan(ld.y, ld.x);
      float s = step(0.74, abs(sin(la * 23.0 + uFxTime * 26.0))) * smoothstep(0.2, 0.56, lr);
      col = mix(col, vec3(1.0), s * clamp(uFxLines, 0.0, 1.0) * 0.5);
    }
    if (uFxFlash > 0.001) {
      col = mix(col, uFxFlashTint, clamp(uFxFlash, 0.0, 1.0) * 0.78);
    }

    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }
`;

export class AnimePass {
  private readonly renderer: THREE.WebGLRenderer;
  // Targets are allocated lazily: direct mode renders to the canvas without any offscreen target.
  private rt: THREE.WebGLRenderTarget | null = null;
  private bloomA: THREE.WebGLRenderTarget | null = null;
  private bloomB: THREE.WebGLRenderTarget | null = null;
  private readonly extractMat: THREE.ShaderMaterial;
  private readonly blurMat: THREE.ShaderMaterial;
  private readonly finalMat: THREE.ShaderMaterial;
  private readonly quad: THREE.Mesh;
  private readonly quadScene = new THREE.Scene();
  private readonly quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly uExposure = { value: 1.0 };
  private readonly uDread = { value: 0 };
  private readonly uBloom = { value: 0 };
  private readonly uStep = { value: new THREE.Vector2() };
  private readonly fxState: AnimeFx = {
    flash: 0, tintR: 1, tintG: 1, tintB: 1, zoomBlur: 0, chroma: 0, desat: 0, speedLines: 0, frost: 0,
    heat: 0, heatX: 0.5, heatY: 0.5, radial: 0, impact: 0, bloom: 1, focusU: 0.5, focusV: 0.5, hasFocus: false,
  };
  private readonly uFx = {
    flash: { value: 0 },
    tint: { value: new THREE.Vector3(1, 1, 1) },
    zoom: { value: 0 },
    chroma: { value: 0 },
    desat: { value: 0 },
    lines: { value: 0 },
    frost: { value: 0 },
    heat: { value: 0 },
    heatPos: { value: new THREE.Vector2(0.5, 0.5) },
    focus: { value: new THREE.Vector2(0.5, 0.5) },
    radial: { value: 0 },
    impact: { value: 0 },
    bloom: { value: 1 },
    time: { value: 0 },
  };
  private width = 1;
  private height = 1;
  private bloomW = 1;
  private bloomH = 1;
  private post: PostMode = 'hdr';
  private msaa = 0;
  private bloom = 0;
  private requestedBloom = 0;

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer;

    this.extractMat = new THREE.ShaderMaterial({
      name: 'BloomExtractPass',
      uniforms: {
        tColor: { value: null },
        uThreshold: { value: HDR_BLOOM_THRESHOLD },
      },
      vertexShader: QUAD_VERT,
      fragmentShader: BLOOM_EXTRACT_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.blurMat = new THREE.ShaderMaterial({
      name: 'BloomBlurPass',
      uniforms: {
        tInput: { value: null },
        uStep: this.uStep,
      },
      vertexShader: QUAD_VERT,
      fragmentShader: BLOOM_BLUR_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.finalMat = new THREE.ShaderMaterial({
      name: 'CleanDisplayPass',
      uniforms: {
        tColor: { value: null },
        tBloom: { value: null },
        uExposure: this.uExposure,
        uDread: this.uDread,
        uBloom: this.uBloom,
        uFxFlash: this.uFx.flash,
        uFxFlashTint: this.uFx.tint,
        uFxZoom: this.uFx.zoom,
        uFxChroma: this.uFx.chroma,
        uFxDesat: this.uFx.desat,
        uFxLines: this.uFx.lines,
        uFxFrost: this.uFx.frost,
        uFxHeat: this.uFx.heat,
        uFxHeatPos: this.uFx.heatPos,
        uFxFocus: this.uFx.focus,
        uFxRadial: this.uFx.radial,
        uFxImpact: this.uFx.impact,
        uFxBloom: this.uFx.bloom,
        uFxTime: this.uFx.time,
      },
      vertexShader: QUAD_VERT,
      fragmentShader: ANIME_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.finalMat);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  private createSceneTarget(width: number, height: number): THREE.WebGLRenderTarget {
    const rt = new THREE.WebGLRenderTarget(width, height, {
      type: this.post === 'ldr' ? THREE.UnsignedByteType : THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      samples: this.msaa,
    });
    rt.texture.generateMipmaps = false;
    return rt;
  }

  private createBloomTarget(width: number, height: number): THREE.WebGLRenderTarget {
    const rt = new THREE.WebGLRenderTarget(width, height, {
      type: this.post === 'ldr' ? THREE.UnsignedByteType : THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });
    rt.texture.generateMipmaps = false;
    return rt;
  }

  private disposeTargets(): void {
    this.rt?.dispose();
    this.bloomA?.dispose();
    this.bloomB?.dispose();
    this.rt = null;
    this.bloomA = null;
    this.bloomB = null;
  }

  /** Drop target handles after a context loss; the GPU objects died with the old context. */
  invalidate(): void {
    this.rt = null;
    this.bloomA = null;
    this.bloomB = null;
  }

  private syncPostUniforms(): void {
    this.bloom = this.post === 'direct' ? 0 : Math.max(0, this.requestedBloom);
    this.uBloom.value = this.bloom;
    this.extractMat.uniforms.uThreshold!.value = this.post === 'ldr' ? LDR_BLOOM_THRESHOLD : HDR_BLOOM_THRESHOLD;
  }

  /** Check whether the renderer can create the half-float colour buffer HDR needs. */
  private hdrSupported(): boolean {
    try {
      const ext = this.renderer.extensions;
      return ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float');
    } catch {
      return false;
    }
  }

  /** Bind a fresh target once and verify the driver really made a complete framebuffer. */
  private targetComplete(target: THREE.WebGLRenderTarget): boolean {
    const gl = this.renderer.getContext();
    this.renderer.setRenderTarget(target);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    this.renderer.setRenderTarget(null);
    return complete;
  }

  private ensureTargets(): void {
    if (!this.rt) {
      // Fall back one step at a time: HDR -> LDR -> LDR without MSAA -> direct canvas.
      for (let attempt = 0; attempt < 4; attempt++) {
        this.rt = this.createSceneTarget(this.width, this.height);
        if (this.targetComplete(this.rt)) break;
        this.disposeTargets();
        if (this.post === 'hdr') this.post = 'ldr';
        else if (this.msaa > 0) this.msaa = 0;
        else {
          this.post = 'direct';
          this.syncPostUniforms();
          return;
        }
        this.syncPostUniforms();
      }
      if (!this.rt) return;
    }
    if (!this.bloomA) {
      this.bloomA = this.createBloomTarget(this.bloomW, this.bloomH);
      this.bloomB = this.createBloomTarget(this.bloomW, this.bloomH);
    }
    this.extractMat.uniforms.tColor!.value = this.rt.texture;
    this.finalMat.uniforms.tColor!.value = this.rt.texture;
    this.finalMat.uniforms.tBloom!.value = this.bloomA.texture;
  }

  setQuality(q: QualitySettings): void {
    let post: PostMode = q.post === 'ldr' ? 'ldr' : q.post === 'direct' ? 'direct' : 'hdr';
    // Phones and older drivers may expose no renderable float buffer; stay on LDR instead of
    // rendering into an incomplete framebuffer (which shows as a dark or blank world).
    if (post === 'hdr' && !this.hdrSupported()) post = 'ldr';
    const maxSamples = this.renderer.capabilities.maxSamples || 0;
    const samples = post !== 'direct' && q.msaa > 0 && maxSamples > 0 ? Math.min(Math.floor(q.msaa), maxSamples) : 0;
    const changed = post !== this.post || samples !== this.msaa;
    this.post = post;
    this.msaa = samples;
    this.requestedBloom = Math.max(0, q.bloom);
    this.syncPostUniforms();
    if (changed) this.disposeTargets();
  }

  setSize(width: number, height: number): void {
    const w = Number.isFinite(width) ? Math.max(2, Math.floor(width)) : 2;
    const h = Number.isFinite(height) ? Math.max(2, Math.floor(height)) : 2;
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.rt?.setSize(w, h);
    const bw = Math.max(1, Math.floor(w / 2));
    const bh = Math.max(1, Math.floor(h / 2));
    this.bloomW = bw;
    this.bloomH = bh;
    this.bloomA?.setSize(bw, bh);
    this.bloomB?.setSize(bw, bh);
  }

  private drawQuad(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget): void {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.quadScene, this.quadCam);
  }

  /** Feed the elemental kit post hints into the single shared display pass. */
  setFx(fx: AnimeFx | null): void {
    const st = this.fxState;
    if (!fx) {
      st.flash = 0; st.tintR = 1; st.tintG = 1; st.tintB = 1;
      st.zoomBlur = 0; st.chroma = 0; st.desat = 0; st.speedLines = 0; st.frost = 0;
      st.heat = 0; st.heatX = 0.5; st.heatY = 0.5; st.radial = 0; st.impact = 0; st.bloom = 1;
      st.focusU = 0.5; st.focusV = 0.5; st.hasFocus = false;
    } else {
      Object.assign(st, fx);
    }
    const u = this.uFx;
    u.flash.value = st.flash;
    u.tint.value.set(st.tintR, st.tintG, st.tintB);
    u.zoom.value = st.zoomBlur;
    u.chroma.value = st.chroma;
    u.desat.value = st.desat;
    u.lines.value = st.speedLines;
    u.frost.value = st.frost;
    u.heat.value = st.heat;
    u.heatPos.value.set(st.heatX, st.heatY);
    u.focus.value.set(st.hasFocus ? st.focusU : 0.5, st.hasFocus ? st.focusV : 0.5);
    u.radial.value = st.radial;
    u.impact.value = st.impact;
    u.bloom.value = st.bloom;
  }

  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, _time: number, dread = 0): void {
    const renderer = this.renderer;
    const gl = renderer.getContext();
    if (!gl || gl.isContextLost()) return;

    // Embedded/zoomed browsers can allocate a smaller backbuffer than canvas.width, so the
    // canvas viewport always follows the real drawing-buffer size.
    const bufW = gl.drawingBufferWidth || this.width;
    const bufH = gl.drawingBufferHeight || this.height;
    const pr = renderer.getPixelRatio();
    const vpW = bufW > 0 ? Math.max(1, Math.round(bufW / pr)) : 0;
    const vpH = bufH > 0 ? Math.max(1, Math.round(bufH / pr)) : 0;

    // TURBO phone path: straight to the canvas, no offscreen targets or post passes.
    const renderDirect = (): void => {
      renderer.setRenderTarget(null);
      if (vpW > 0 && vpH > 0) renderer.setViewport(0, 0, vpW, vpH);
      renderer.render(scene, camera);
    };
    if (this.post === 'direct') {
      renderDirect();
      return;
    }

    this.ensureTargets();
    if (!this.rt || !this.bloomA || !this.bloomB) {
      renderDirect();
      return;
    }
    const rt = this.rt;
    const bloomA = this.bloomA;
    const bloomB = this.bloomB;
    this.uDread.value = Math.max(0, Math.min(1, dread));
    this.uFx.time.value = _time;
    // Scene renders into an offscreen target, so three's own tonemapping is skipped;
    // drive the shader's exposure from the same renderer setting.
    this.uExposure.value = renderer.toneMappingExposure;

    renderer.setRenderTarget(rt);
    renderer.clear();
    renderer.render(scene, camera);

    if (this.bloom > 0) {
      this.extractMat.uniforms.tColor!.value = rt.texture;
      this.drawQuad(this.extractMat, bloomA);

      this.blurMat.uniforms.tInput!.value = bloomA.texture;
      this.uStep.value.set(1.0 / this.bloomW, 0);
      this.drawQuad(this.blurMat, bloomB);
      this.blurMat.uniforms.tInput!.value = bloomB.texture;
      this.uStep.value.set(0, 1.0 / this.bloomH);
      this.drawQuad(this.blurMat, bloomA);

      this.blurMat.uniforms.tInput!.value = bloomA.texture;
      this.uStep.value.set(2.0 / this.bloomW, 0);
      this.drawQuad(this.blurMat, bloomB);
      this.blurMat.uniforms.tInput!.value = bloomB.texture;
      this.uStep.value.set(0, 2.0 / this.bloomH);
      this.drawQuad(this.blurMat, bloomA);
    }

    this.quad.material = this.finalMat;
    renderer.setRenderTarget(null);
    if (vpW > 0 && vpH > 0) renderer.setViewport(0, 0, vpW, vpH);
    renderer.render(this.quadScene, this.quadCam);
  }

  dispose(): void {
    this.disposeTargets();
    this.extractMat.dispose();
    this.blurMat.dispose();
    this.finalMat.dispose();
    this.quad.geometry.dispose();
    this.quadScene.remove(this.quad);
  }
}
