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
 * - uEmissive: linear colour added after shading (colour × emissiveStrength);
 *   values > 1.0 clear the bloom threshold.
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
  /** Linear emissive added after shading (HDR > 1 for bloom). Default black. */
  emissive?: THREE.ColorRepresentation;
  /** Multiplier applied to `emissive`; default 0 leaves the material unchanged. */
  emissiveStrength?: number;
  /** Optional pattern map multiplied into the base colour (linear multiplier texture). */
  map?: THREE.Texture | null;
}

// Shared key-light direction (toward the light), kept in sync with world.ts sun offset.
const SHARED_LIGHT_DIR = new THREE.Vector3(-18, 24, -34).normalize();
const DEFAULT_LIGHT_DIR = SHARED_LIGHT_DIR;
const DEFAULT_RIM_DIR = new THREE.Vector3(0.65, 0.3, 0.45).normalize();

/** Update the key light direction shared by all cel materials. */
export function setCelLightDir(x: number, y: number, z: number): void {
  SHARED_LIGHT_DIR.set(x, y, z).normalize();
}
// Shadow tones: the base colour is mixed toward indigo ink in shadow
// (uShadowMix) and scaled by uShadowDarken, so dark bases stay readable
// instead of crushing to black while the hue shifts toward the night wash.
const DEFAULT_SHADOW_INDIGO = new THREE.Color(0x2c4666);

const celVert = /* glsl */ `
  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying vec2 vUv;
  #include <fog_pars_vertex>
  void main() {
    vUv = uv;
    mat4 instModel = modelMatrix;
    #ifdef USE_INSTANCING
      instModel = modelMatrix * instanceMatrix;
    #endif
    vec4 wp = instModel * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vNormalW = normalize(mat3(instModel) * normal);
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
  uniform vec3 uEmissive;
  uniform sampler2D uMap;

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
    // Pattern map (washi fibres, cloth weave, scales, fur...) multiplies the pigment.
    vec3 base = uBaseColor * texture2D(uMap, vUv).rgb;
    vec3 shadowCol = mix(base, uShadowColor, uShadowMix) * uShadowDarken;
    vec3 col = mix(shadowCol, base, lit);

    // Matte only — no specular term anywhere.
    // Fresnel rim, masked to the hemisphere facing the secondary light dir.
    float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), uRimPower);
    float rimMask = smoothstep(-0.35, 0.35, dot(N, normalize(uRimDir)));
    col += uRimColor * fres * rimMask * uRimStrength;
    col += uEmissive;

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

let sharedWhiteMap: THREE.DataTexture | null = null;
function whitePatternMap(): THREE.DataTexture {
  if (sharedWhiteMap) return sharedWhiteMap;
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  sharedWhiteMap = tex;
  return tex;
}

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
      uEmissive: {
        value: new THREE.Color(opts.emissive ?? 0x000000).multiplyScalar(opts.emissiveStrength ?? 0),
      },
      uMap: { value: opts.map ?? whitePatternMap() },
    },
  ]);
  // Keep a shared reference so setCelLightDir updates every cel material at once.
  uniforms.uLightDir.value = opts.lightDir ?? SHARED_LIGHT_DIR;
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: celVert,
    fragmentShader: celFrag,
    fog: true,
  });
}

// ------------------------------------------------------------------ lit woodblock toon material

let sharedRamp: THREE.DataTexture | null = null;

/** 3-step toon ramp: indigo shade / mid wash / paper lit. */
function inkToonRamp(): THREE.DataTexture {
  if (sharedRamp) return sharedRamp;
  const data = new Uint8Array([150, 150, 150, 255, 208, 208, 208, 255, 255, 255, 255, 255]);
  const tex = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  sharedRamp = tex;
  return tex;
}

export interface InkToonOptions {
  map?: THREE.Texture | null;
  color?: THREE.ColorRepresentation;
  vertexColors?: boolean;
  emissive?: THREE.ColorRepresentation;
  emissiveIntensity?: number;
  side?: THREE.Side;
  transparent?: boolean;
  opacity?: number;
  fog?: boolean;
}

/**
 * Lit toon surface: MeshToonMaterial with a 3-step ramp, real scene lights and
 * shadows. Clean flat colours, no surface grain.
 */
export function createInkToonMaterial(opts: InkToonOptions = {}): THREE.MeshToonMaterial {
  const mat = new THREE.MeshToonMaterial({
    color: opts.color ?? 0xffffff,
    map: opts.map ?? null,
    vertexColors: opts.vertexColors ?? false,
    gradientMap: inkToonRamp(),
    emissive: opts.emissive ?? 0x000000,
    emissiveIntensity: opts.emissiveIntensity ?? 1,
    side: opts.side ?? THREE.FrontSide,
    transparent: opts.transparent ?? false,
    opacity: opts.opacity ?? 1,
    fog: opts.fog ?? true,
  });
  mat.name = 'InkToon';
  return mat;
}

const outlineVert = /* glsl */ `
  uniform float uThickness;
  #include <fog_pars_vertex>
  void main() {
    // Support InstancedMesh (batched enemy parts): fold instanceMatrix into the model matrix.
    mat4 instModel = modelMatrix;
    #ifdef USE_INSTANCING
      instModel = modelMatrix * instanceMatrix;
    #endif
    vec4 mvPosition = viewMatrix * instModel * vec4(position, 1.0);
    // Project the view-space normal onto XY and push the vertex along it by an
    // amount proportional to depth: screen-space width stays constant at any
    // camera distance / model scale (uThickness ~0.002–0.006 reads as 2–5 px).
    vec3 mvNormal = normalize(mat3(viewMatrix) * mat3(instModel) * normal);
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
 * pigment fill (base / indigo shade), no specular, no rim.
 */
export function createWashMaterial(opts: CelOptions = {}): THREE.ShaderMaterial {
  const mat = createCelMaterial({ rimStrength: 0, shadowMix: 0.5, shadowDarken: 0.72, ...opts });
  mat.name = 'Wash';
  return mat;
}

// ------------------------------------------------------------------ batched cel material

const batchCelVert = /* glsl */ `
  attribute vec3 aColor;
  attribute vec3 aEmissive;
  attribute vec3 aCel;
  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying vec2 vUv;
  varying vec3 vColor;
  varying vec3 vEmissive;
  varying vec3 vCel;
  varying vec3 vHitFlash;
  #include <fog_pars_vertex>
  void main() {
    vUv = uv;
    vColor = aColor;
    vEmissive = aEmissive;
    vCel = aCel;
    // Per-instance hit pop (InstancedMesh.instanceColor holds the additive tint; zero = none).
    vHitFlash = vec3(0.0);
    #ifdef USE_INSTANCING_COLOR
      vHitFlash = instanceColor;
    #endif
    mat4 instModel = modelMatrix;
    #ifdef USE_INSTANCING
      instModel = modelMatrix * instanceMatrix;
    #endif
    vec4 wp = instModel * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vNormalW = normalize(mat3(instModel) * normal);
    vec4 mvPosition = viewMatrix * wp;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const batchCelFrag = /* glsl */ `
  uniform vec3 uShadowColor;
  uniform vec3 uLightDir;
  uniform float uShadowThreshold;
  uniform float uShadowSoftness;
  uniform vec3 uRimColor;
  uniform vec3 uRimDir;
  uniform float uRimPower;
  uniform sampler2D uMap;

  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying vec2 vUv;
  varying vec3 vColor;
  varying vec3 vEmissive;
  varying vec3 vCel;
  varying vec3 vHitFlash;
  #include <fog_pars_fragment>

  void main() {
    vec3 N = normalize(vNormalW);
    vec3 L = normalize(uLightDir);
    vec3 V = normalize(cameraPosition - vWorldPos);

    float ndl = dot(N, L);
    float lit = smoothstep(
      uShadowThreshold - uShadowSoftness,
      uShadowThreshold + uShadowSoftness,
      ndl);
    // Per-vertex colour, pattern map, shadow mix/darken and rim strength replace the
    // per-material uniforms so one material serves every batched yokai part.
    vec3 base = vColor * texture2D(uMap, vUv).rgb;
    vec3 shadowCol = mix(base, uShadowColor, vCel.x) * vCel.y;
    vec3 col = mix(shadowCol, base, lit);

    float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), uRimPower);
    float rimMask = smoothstep(-0.35, 0.35, dot(N, normalize(uRimDir)));
    col += uRimColor * fres * rimMask * vCel.z;
    col += vEmissive;
    // Additive white-hot / element-tinted hit pop on the struck batch instance.
    col += vHitFlash;

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

/**
 * Shared cel material for merged/instanced character parts. Reads the base colour,
 * emissive term and shadow/rim params from vertex attributes (`aColor`, `aEmissive`,
 * `aCel`) and one atlas map, so parts with different paints merge into one draw call.
 */
export function createCelBatchMaterial(map: THREE.Texture): THREE.ShaderMaterial {
  const uniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    {
      uShadowColor: { value: new THREE.Color(DEFAULT_SHADOW_INDIGO) },
      uLightDir: { value: DEFAULT_LIGHT_DIR.clone() },
      uShadowThreshold: { value: 0.05 },
      uShadowSoftness: { value: 0.06 },
      uRimColor: { value: new THREE.Color(0xf1e6cc) },
      uRimDir: { value: DEFAULT_RIM_DIR.clone() },
      uRimPower: { value: 3.2 },
      uMap: { value: map },
    },
  ]);
  uniforms.uLightDir.value = SHARED_LIGHT_DIR;
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: batchCelVert,
    fragmentShader: batchCelFrag,
    fog: true,
  });
  mat.name = 'CelBatch';
  return mat;
}
