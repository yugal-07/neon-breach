import * as THREE from 'three';

/**
 * NPR cel shader for characters and props (Three.js GLSL), tuned for the
 * "Ink Night" woodblock look. One shared ShaderMaterial per colour — no
 * per-frame allocation, no specular/PBR cost, flat 2-tone fills with indigo
 * shade and a warm paper rim.
 *
 * Inspector-style tweaks (all uniforms on the returned ShaderMaterial):
 * - uShadowThreshold / uShadowSoftness: shadow terminator position / sharpness.
 *   Lower threshold = more of the model stays lit; smaller softness = harder step.
 * - uShadowColor / uShadowMix / uShadowDarken: shadow colour = base colour
 *   mixed toward this teal (uShadowMix 0..1), then scaled by uShadowDarken.
 *   Raise uShadowDarken (or lower uShadowMix) if shadows crush to black.
 * - uRimColor / uRimStrength / uRimPower: cold grey-blue rim tint, intensity, and falloff
 *   (higher power = thinner rim hugging the silhouette).
 * - uRimDir: secondary light direction; the rim is masked to the surface side
 *   facing it, so it never wraps the whole model.
 * - uOutlineThickness (outline material): ink width in constant screen-space
 *   units (~0.002–0.006), independent of camera distance and model scale.
 * - uHatchStrength / uHatchScale / uHatchMap: cross-hatching density/size in
 *   shadow; set uHatchStrength 0 to disable.
 */

export interface CelOptions {
  baseColor?: number;
  /** Absolute teal the base colour mixes toward on the shadow side. */
  shadowColor?: THREE.ColorRepresentation;
  shadowMix?: number;
  shadowDarken?: number;
  lightDir?: THREE.Vector3;
  shadowThreshold?: number;
  shadowSoftness?: number;
  rimColor?: THREE.ColorRepresentation;
  rimDir?: THREE.Vector3;
  rimPower?: number;
  rimStrength?: number;
  hatchStrength?: number;
  hatchScale?: number;
  hatchMap?: THREE.Texture;
}

// Moon key light direction (toward the light), matching world.ts SUN_OFFSET.
const DEFAULT_LIGHT_DIR = new THREE.Vector3(-18, 24, -34).normalize();
const DEFAULT_RIM_DIR = new THREE.Vector3(0.65, 0.3, 0.45).normalize();
// Shadow tones: the base colour is mixed toward indigo ink in shadow
// (uShadowMix) and scaled by uShadowDarken, so dark bases stay readable
// instead of crushing to black while the hue shifts toward the night wash.
const DEFAULT_SHADOW_INDIGO = new THREE.Color(0x2c4666);

let sharedHatch: THREE.Texture | null = null;

/** Diagonal-line tile: white field, dark strokes (red channel = hatch mask). */
function defaultHatchTexture(): THREE.Texture {
  if (sharedHatch) return sharedHatch;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = '#202020';
  ctx.lineWidth = 5;
  for (let i = -size; i < size * 2; i += 18) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + size, size);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  sharedHatch = tex;
  return tex;
}

const celVert = /* glsl */ `
  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying vec2 vUv;
  #include <fog_pars_vertex>
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vec4 mvPosition = viewMatrix * wp;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const celFrag = /* glsl */ `
  uniform vec3 uBaseColor;
  uniform vec3 uShadowColor;
  uniform float uShadowMix;
  uniform float uShadowDarken;
  uniform vec3 uLightDir;
  uniform float uShadowThreshold;
  uniform float uShadowSoftness;
  uniform vec3 uRimColor;
  uniform vec3 uRimDir;
  uniform float uRimPower;
  uniform float uRimStrength;
  uniform sampler2D uHatchMap;
  uniform float uHatchScale;
  uniform float uHatchStrength;

  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying vec2 vUv;
  #include <fog_pars_fragment>

  void main() {
    vec3 N = normalize(vNormalW);
    vec3 L = normalize(uLightDir);
    vec3 V = normalize(cameraPosition - vWorldPos);

    // Stepped two-tone cel shading: hard smoothstep band on N·L; the shadow
    // side is the base colour mixed toward cool teal and darkened — readable,
    // desaturated, never pure black.
    float ndl = dot(N, L);
    float lit = smoothstep(
      uShadowThreshold - uShadowSoftness,
      uShadowThreshold + uShadowSoftness,
      ndl);
    vec3 shadowCol = mix(uBaseColor, uShadowColor, uShadowMix) * uShadowDarken;
    vec3 col = mix(shadowCol, uBaseColor, lit);

    // Cross-hatching blended into the shadow mask; the perpendicular pass
    // fades in as shadow deepens. Matte only — no specular term anywhere.
    float shadowAmt = 1.0 - lit;
    float hatchA = texture2D(uHatchMap, vUv * uHatchScale).r;
    float hatchB = texture2D(uHatchMap, vec2(vUv.y, vUv.x) * uHatchScale).r;
    float hatch = mix(hatchA, min(hatchA, hatchB), smoothstep(0.55, 0.9, shadowAmt));
    col *= 1.0 - (1.0 - hatch) * uHatchStrength * shadowAmt;

    // Fresnel rim, masked to the hemisphere facing the secondary light dir.
    float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), uRimPower);
    float rimMask = smoothstep(-0.35, 0.35, dot(N, normalize(uRimDir)));
    col += uRimColor * fres * rimMask * uRimStrength;

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

/** Flat matte cel material. Colours are hex; tweak via `material.uniforms`. */
export function createCelMaterial(opts: CelOptions = {}): THREE.ShaderMaterial {
  const uniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    {
      uBaseColor: { value: new THREE.Color(opts.baseColor ?? 0xffffff) },
      uShadowColor: { value: new THREE.Color(opts.shadowColor ?? DEFAULT_SHADOW_INDIGO) },
      uShadowMix: { value: opts.shadowMix ?? 0.42 },
      uShadowDarken: { value: opts.shadowDarken ?? 0.78 },
      uLightDir: { value: (opts.lightDir ?? DEFAULT_LIGHT_DIR).clone() },
      uShadowThreshold: { value: opts.shadowThreshold ?? 0.05 },
      uShadowSoftness: { value: opts.shadowSoftness ?? 0.06 },
      uRimColor: { value: new THREE.Color(opts.rimColor ?? 0xf1e6cc) },
      uRimDir: { value: (opts.rimDir ?? DEFAULT_RIM_DIR).clone() },
      uRimPower: { value: opts.rimPower ?? 3.2 },
      uRimStrength: { value: opts.rimStrength ?? 0.07 },
      uHatchMap: { value: opts.hatchMap ?? defaultHatchTexture() },
      uHatchScale: { value: opts.hatchScale ?? 3.0 },
      uHatchStrength: { value: opts.hatchStrength ?? 0 },
    },
  ]);
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: celVert,
    fragmentShader: celFrag,
    fog: true,
  });
}

const outlineVert = /* glsl */ `
  uniform float uThickness;
  #include <fog_pars_vertex>
  void main() {
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    // Project the view-space normal onto XY and push the vertex along it by an
    // amount proportional to depth: screen-space width stays constant at any
    // camera distance / model scale (uThickness ~0.002–0.006 reads as 2–5 px).
    vec3 mvNormal = normalize(normalMatrix * normal);
    vec2 dir = mvNormal.xy;
    float len = length(dir);
    dir = len > 1e-4 ? dir / len : vec2(0.0, 1.0);
    mvPosition.xy += dir * uThickness * max(0.001, -mvPosition.z);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const outlineFrag = /* glsl */ `
  #include <fog_pars_fragment>
  void main() {
    // Sumi ink (#1A1714), slightly warm rather than pure black.
    gl_FragColor = vec4(0.0086, 0.0070, 0.0056, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

/** Sumi inverted hull: BackSide only (front faces culled). */
export function createOutlineMaterial(thickness = 0.0046): THREE.ShaderMaterial {
  const uniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    { uThickness: { value: thickness } },
  ]);
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: outlineVert,
    fragmentShader: outlineFrag,
    side: THREE.BackSide,
    fog: true,
  });
}

/**
 * Attach ink outlines to every mesh under `root` (or `root` itself if a mesh).
 * Each outline is a child sharing the mesh geometry, so transforms/scale and
 * animation follow for free. Apply selectively (head/torso masses) — outlining
 * every thin limb part doubles draw calls and swallows detail.
 */
export function addInkOutline(root: THREE.Object3D, thickness = 0.0046, mat?: THREE.ShaderMaterial): THREE.Mesh[] {
  const material = mat ?? createOutlineMaterial(thickness);
  const added: THREE.Mesh[] = [];
  const targets: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && !(o as THREE.Mesh).userData.inkOutline) targets.push(o as THREE.Mesh);
  });
  for (const m of targets) {
    const outline = new THREE.Mesh(m.geometry, material);
    outline.castShadow = false;
    outline.receiveShadow = false;
    outline.userData.inkOutline = true;
    m.add(outline);
    added.push(outline);
  }
  return added;
}

/**
 * Flat wash material for world surfaces and hero props: stepped two-tone
 * pigment fill (base / indigo shade), no specular, no hatch, no rim.
 */
export function createWashMaterial(opts: CelOptions = {}): THREE.ShaderMaterial {
  const mat = createCelMaterial({ hatchStrength: 0, rimStrength: 0, shadowMix: 0.5, shadowDarken: 0.72, ...opts });
  mat.name = 'Wash';
  return mat;
}
