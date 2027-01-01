import * as THREE from 'three';
import { ELEMENT_VFX, ELEMENTS, type ElementId, type QualitySettings } from './constants';
import { walkHeight } from './terrain';
import { clamp, easeOutCubic, rand, randBell } from './utils';
import bubbleUrl from '../assets/vfx/laser/bubble.png';
import flameUrl from '../assets/vfx/laser/flame.png';
import smokeDarkUrl from '../assets/vfx/laser/smoke-dark.png';
import smokeWhiteUrl from '../assets/vfx/laser/smoke-white.png';
import stoneUrl from '../assets/vfx/laser/stone-albedo.png';
import streakUrl from '../assets/vfx/laser/streak.png';
import windFogUrl from '../assets/vfx/laser/wind-fog.png';

export interface LaserBeamOptions {
  heavy?: boolean;
  width?: number;
  duration?: number;
}

export interface LaserTrailOptions {
  heavy?: boolean;
  width?: number;
}

export interface LaserImpactOptions {
  heavy?: boolean;
  radius?: number;
}

type RGB = readonly [number, number, number];

const MAX_BEAMS = 12;
const MAX_TRAILS = 16;
const MAX_ROCKS = 48;
const MAX_SPIKES = 12;

const PARTICLE_SCALE = 560;
const TAU = Math.PI * 2;
const UP = new THREE.Vector3(0, 1, 0);

const FIRE_ORANGE: RGB = [2.0, 0.78, 0.18];
const FIRE_YELLOW: RGB = [2.6, 1.7, 0.5];
const FIRE_SMOKE: RGB = [0.15, 0.12, 0.1];
const WATER_CYAN: RGB = [0.42, 1.25, 2.0];
const WATER_WHITE: RGB = [0.72, 0.86, 1.0];
const WATER_DROP: RGB = [0.65, 1.45, 2.3];
const WIND_GREEN: RGB = [0.55, 0.92, 0.66];
const WIND_PALE: RGB = [1.0, 1.9, 1.2];
const EARTH_OCHRE: RGB = [1.7, 1.05, 0.32];
const EARTH_DUST: RGB = [0.62, 0.47, 0.27];
const WIND_RIBBON: RGB = [0.82, 1.9, 2.15];
const WIND_HOT: RGB = [2.2, 3.0, 3.2];
const FIRE_RIBBON: RGB = [3.1, 0.95, 0.2];
const WATER_RIBBON: RGB = [0.85, 1.9, 2.6];
const WATER_HOT: RGB = [2.2, 3.0, 3.5];
const LEAF_COLORS: RGB[] = [
  [0.6, 0.42, 0.14],
  [0.78, 0.6, 0.22],
  [0.36, 0.5, 0.22],
  [0.86, 0.7, 0.32],
];

interface BeamStyle {
  width: number;
  scroll: number;
  core: number;
  rate: number;
}

const BEAM_STYLE: Record<ElementId, BeamStyle> = {
  fire: { width: 0.026, scroll: 26, core: 1.5, rate: 90 },
  water: { width: 0.028, scroll: 20, core: 2.0, rate: 90 },
  wind: { width: 0.022, scroll: 34, core: 1.2, rate: 85 },
  earth: { width: 0.03, scroll: 12, core: 1.1, rate: 65 },
};

interface LaserTextures {
  bubble: THREE.Texture;
  flame: THREE.Texture;
  smokeDark: THREE.Texture;
  smokeWhite: THREE.Texture;
  stone: THREE.Texture;
  streak: THREE.Texture;
  windFog: THREE.Texture;
}

function loadTexture(url: string): THREE.Texture {
  if (typeof document === 'undefined') return new THREE.Texture();
  const tex = new THREE.TextureLoader().load(url);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function loadTextures(): LaserTextures {
  return {
    bubble: loadTexture(bubbleUrl),
    flame: loadTexture(flameUrl),
    smokeDark: loadTexture(smokeDarkUrl),
    smokeWhite: loadTexture(smokeWhiteUrl),
    stone: loadTexture(stoneUrl),
    streak: loadTexture(streakUrl),
    windFog: loadTexture(windFogUrl),
  };
}

function createLeafTexture(): THREE.Texture {
  if (typeof document === 'undefined') return new THREE.Texture();
  const S = 64;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d');
  if (!ctx) return new THREE.Texture();
  ctx.clearRect(0, 0, S, S);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(S * 0.5, S * 0.06);
  ctx.quadraticCurveTo(S * 0.98, S * 0.4, S * 0.5, S * 0.94);
  ctx.quadraticCurveTo(S * 0.02, S * 0.4, S * 0.5, S * 0.06);
  ctx.fill();
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(S * 0.5, S * 0.12);
  ctx.lineTo(S * 0.5, S * 0.9);
  ctx.stroke();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const PARTICLE_VERT = /* glsl */ `
  attribute vec3 aColor;
  attribute float aSize;
  attribute float aAlpha;
  attribute float aRot;
  uniform float uScale;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vRot;
  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    vRot = aRot;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = clamp(aSize * uScale / max(-mv.z, 0.25), 1.0, 140.0);
    gl_Position = projectionMatrix * mv;
  }
`;

const PARTICLE_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform float uOpacity;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vRot;
  void main() {
    if (vAlpha <= 0.001) discard;
    vec2 uv = gl_PointCoord - 0.5;
    float c = cos(vRot);
    float s = sin(vRot);
    uv = vec2(c * uv.x - s * uv.y, s * uv.x + c * uv.y) + 0.5;
    vec4 t = texture2D(uMap, uv);
    gl_FragColor = vec4(vColor * t.rgb, t.a * vAlpha * uOpacity);
  }
`;

const BEAM_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vUv = uv;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vN = normalize(normalMatrix * normal);
    vV = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;

const BEAM_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uAlpha;
  uniform float uTime;
  uniform float uScroll;
  uniform float uCore;
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    float facing = abs(dot(normalize(vN), normalize(vV)));
    float core = pow(facing, uCore);
    float hot = pow(facing, uCore * 3.0);
    float bands = 0.7 + 0.3 * sin(vUv.y * 26.0 - uTime * uScroll + vUv.x * 12.566);
    float strand = 0.86 + 0.14 * sin(vUv.y * 58.0 - uTime * uScroll * 1.9 + vUv.x * 25.13);
    float pulse = 0.88 + 0.12 * sin(uTime * 58.0 + vUv.y * 12.0);
    float a = (0.14 + 0.86 * core) * bands * strand * pulse * uAlpha;
    vec3 col = uColor * (0.4 + core * 0.85) + vec3(1.0, 0.97, 0.92) * hot * 1.35;
    gl_FragColor = vec4(col, a);
  }
`;
const FX_BILLBOARD_VERT = /* glsl */ `
  attribute vec3 aCenter;
  attribute vec2 aSize;
  attribute float aRot;
  attribute vec3 aColor;
  attribute float aAlpha;
  attribute float aKind;
  attribute float aSeed;
  attribute float aSeg;
  varying vec2 vP;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vKind;
  varying float vSeed;
  varying float vSeg;
  void main() {
    vP = position.xy;
    vColor = aColor;
    vAlpha = aAlpha;
    vKind = aKind;
    vSeed = aSeed;
    vSeg = aSeg;
    float c = cos(aRot);
    float s = sin(aRot);
    vec2 rp = vec2(c * position.x - s * position.y, s * position.x + c * position.y);
    vec4 mv = modelViewMatrix * vec4(aCenter, 1.0);
    mv.xy += rp * aSize;
    gl_Position = projectionMatrix * mv;
  }
`;
const FX_BILLBOARD_FRAG = /* glsl */ `
  uniform float uOpacity;
  varying vec2 vP;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vKind;
  varying float vSeed;
  varying float vSeg;
  float hash(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
  void main() {
    if (vAlpha <= 0.001) discard;
    float r = length(vP);
    if (r > 1.05) discard;
    float ang = atan(vP.y, vP.x);
    vec3 col = vColor;
    float a = 0.0;
    if (vKind < 0.5) {
      // Anime impact star-burst: white-hot core, sharp radial spikes, soft halo.
      float spk = max(2.0, vSeg);
      float lobe = abs(cos(ang * spk * 0.5 + vSeed * 6.2831));
      float rays = pow(lobe, 14.0);
      float hotRay = pow(lobe, 60.0);
      float core = exp(-r * r * 16.0);
      float halo = pow(clamp(1.0 - r, 0.0, 1.0), 3.0);
      float body = smoothstep(1.02, 0.05, r) * smoothstep(0.02, 0.18, r);
      a = core * 1.55 + (rays * 0.65 + hotRay * 0.9) * body + halo * 0.35;
      col = mix(vColor, vec3(1.0, 0.97, 0.92) * 2.1, clamp(core * 1.3, 0.0, 1.0));
    } else if (vKind < 1.5) {
      // Crescent slash arc.
      float d1 = length(vP - vec2(-0.10, 0.06));
      float d2 = length(vP - vec2(0.10, -0.06));
      float blade = smoothstep(0.94, 0.78, d1) * smoothstep(0.62, 0.8, d2);
      float edge = smoothstep(0.04, 0.0, abs(d1 - 0.94)) * smoothstep(0.62, 0.8, d2);
      a = blade * 0.95 + edge * 1.35;
      col = mix(vColor, vec3(1.0), edge * 0.7 + blade * 0.14);
    } else if (vKind < 2.5) {
      // Crackling energy bolt: jagged horizontal streak.
      float t = vP.x * 0.5 + 0.5;
      float cell = floor(t * 9.0 + vSeed * 11.0);
      float yj = (hash(cell) - 0.5) * 1.05;
      float d = abs(vP.y - yj);
      float core = smoothstep(0.17, 0.015, d);
      float glow = smoothstep(0.52, 0.0, d) * 0.32;
      float ends = smoothstep(1.0, 0.84, abs(vP.x));
      a = (core + glow) * ends;
      col = mix(vColor, vec3(1.0), core * 0.85);
    } else if (vKind < 3.5) {
      // Thin halo ring.
      float ring = smoothstep(0.11, 0.0, abs(r - 0.82));
      float glow = smoothstep(0.3, 0.0, abs(r - 0.82)) * 0.35;
      a = ring * 1.25 + glow;
      col = mix(vColor, vec3(1.0), ring * 0.6);
    } else if (vKind < 4.5) {
      // Soft radial glow orb / smear.
      float core = exp(-r * r * 8.0);
      a = core * 0.9 + pow(clamp(1.0 - r, 0.0, 1.0), 2.0) * 0.4;
      col = mix(vColor, vec3(1.0), core * 0.35);
    } else {
      // Hemispherical wind dome burst: bright rim, inner wash, radial streaks, hot core.
      float rim = smoothstep(0.17, 0.0, abs(r - 0.86));
      float wash = smoothstep(0.86, 0.15, r) * 0.22;
      float streaks = pow(abs(cos(ang * 14.0 + vSeed * 6.2831)), 26.0) * smoothstep(0.88, 0.12, r) * 0.55;
      float coreGlow = exp(-r * r * 6.0) * 0.55;
      a = rim * 1.25 + wash + streaks + coreGlow;
      col = mix(vColor, vec3(1.0), clamp(rim * 0.6 + coreGlow * 0.8, 0.0, 1.0));
    }
    if (a <= 0.003) discard;
    gl_FragColor = vec4(col, clamp(a * vAlpha, 0.0, 1.0) * uOpacity);
  }
`;
const FX_GROUND_VERT = /* glsl */ `
  attribute vec3 aCenter;
  attribute vec2 aSize;
  attribute float aRot;
  attribute vec3 aColor;
  attribute float aAlpha;
  attribute float aKind;
  attribute float aSeed;
  attribute float aSeg;
  varying vec2 vP;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vKind;
  varying float vSeed;
  varying float vSeg;
  void main() {
    vP = position.xy;
    vColor = aColor;
    vAlpha = aAlpha;
    vKind = aKind;
    vSeed = aSeed;
    vSeg = aSeg;
    float c = cos(aRot);
    float s = sin(aRot);
    vec2 rp = vec2(c * position.x - s * position.y, s * position.x + c * position.y);
    vec4 wp = vec4(aCenter.x + rp.x * aSize.x, aCenter.y, aCenter.z + rp.y * aSize.y, 1.0);
    gl_Position = projectionMatrix * modelViewMatrix * wp;
  }
`;
const FX_GROUND_FRAG = /* glsl */ `
  uniform float uOpacity;
  varying vec2 vP;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vKind;
  varying float vSeed;
  varying float vSeg;
  void main() {
    if (vAlpha <= 0.001) discard;
    float r = length(vP);
    if (r > 1.05) discard;
    float ang = atan(vP.y, vP.x);
    vec3 col = vColor;
    float a = 0.0;
    if (vKind < 0.5) {
      // Shockwave ring: bright front edge + trailing echo.
      float front = smoothstep(0.15, 0.0, abs(r - 0.82));
      float echo = smoothstep(0.11, 0.0, abs(r - 0.62)) * 0.45;
      float fill = smoothstep(0.82, 0.3, r) * step(r, 0.82) * 0.07;
      a = front + echo + fill;
      col = mix(vColor, vec3(1.0), front * 0.55);
    } else if (vKind < 1.5) {
      // Water ripple glyph.
      float ring1 = smoothstep(0.055, 0.0, abs(r - 0.88));
      float ring2 = smoothstep(0.045, 0.0, abs(r - 0.66));
      float ring3 = smoothstep(0.04, 0.0, abs(r - 0.42));
      float spoke = pow(abs(cos(ang * 3.0 + vSeed * 6.2831)), 42.0) * smoothstep(0.9, 0.1, r) * 0.65;
      float center = smoothstep(0.16, 0.0, r) * 0.35;
      a = ring1 + ring2 * 0.8 + ring3 * 0.55 + spoke + center;
      col = mix(vColor, vec3(1.0), (ring1 + ring3) * 0.25);
    } else if (vKind < 2.5) {
      // Wind vortex glyph: spiral arms + dashed rim.
      float spiral = sin(ang * 3.0 + r * 9.0 - vSeed * 6.2831);
      float arms = smoothstep(0.7, 0.98, abs(spiral)) * smoothstep(1.0, 0.2, r) * smoothstep(0.05, 0.25, r);
      float rim = smoothstep(0.05, 0.0, abs(r - 0.86)) * 0.7;
      float tick = pow(abs(cos(ang * 6.0)), 30.0) * smoothstep(0.95, 0.4, r) * 0.5;
      a = arms + rim + tick;
      col = mix(vColor, vec3(1.0), arms * 0.35);
    } else if (vKind < 3.5) {
      // Fire scorch glyph: ember ring + hot fissures.
      float rim = smoothstep(0.09, 0.0, abs(r - 0.82));
      float ring2 = smoothstep(0.045, 0.0, abs(r - 0.52)) * 0.6;
      float crack = pow(abs(cos(ang * 5.0 + sin(r * 13.0 + vSeed * 6.0) * 0.6)), 16.0) * smoothstep(0.85, 0.15, r) * 0.85;
      a = rim + ring2 + crack;
      col = mix(vColor, vec3(1.0, 0.86, 0.48) * 1.6, (rim + crack) * 0.35);
    } else {
      // Earth fracture glyph: radial faults + broken ring.
      float fault = pow(abs(cos(ang * 4.0 + sin(r * 6.0 + vSeed * 6.2831) * 0.8)), 22.0) * smoothstep(0.9, 0.1, r);
      float ring = smoothstep(0.065, 0.0, abs(r - 0.84));
      float blocks = smoothstep(0.42, 0.46, fract(ang * 3.8197 + r * 2.0)) * smoothstep(0.9, 0.4, r) * 0.3;
      a = fault * 0.95 + ring * 0.9 + blocks;
      col = mix(vColor, vec3(1.0, 0.9, 0.65) * 1.5, (fault + ring) * 0.25);
    }
    if (a <= 0.003) discard;
    gl_FragColor = vec4(col, clamp(a * vAlpha, 0.0, 1.0) * uOpacity);
  }
`;

interface FxSlot {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rot: number;
  spin: number;
  size0: number;
  size1: number;
  r: number;
  g: number;
  b: number;
  life: number;
  maxLife: number;
  seed: number;
  seg: number;
  kind: number;
  growT: number;
  fadePow: number;
  alpha: number;
}

/**
 * Pooled batched quad layer (one draw call) for camera-facing or ground-aligned
 * procedural elemental shapes: star-burst flash frames, crescent slashes,
 * crackling arcs, shockwave rings and ground glyphs. Fixed capacity, no
 * allocation per cast.
 */
class QuadFxLayer {
  readonly mesh: THREE.Mesh;
  private readonly cap: number;
  private readonly slots: FxSlot[] = [];
  private readonly geom: THREE.BufferGeometry;
  private readonly mat: THREE.ShaderMaterial;
  private readonly aCenter: THREE.BufferAttribute;
  private readonly aSize: THREE.BufferAttribute;
  private readonly aRot: THREE.BufferAttribute;
  private readonly aColor: THREE.BufferAttribute;
  private readonly aAlpha: THREE.BufferAttribute;
  private readonly aKind: THREE.BufferAttribute;
  private readonly aSeed: THREE.BufferAttribute;
  private readonly aSeg: THREE.BufferAttribute;
  private readonly center: Float32Array;
  private readonly size: Float32Array;
  private readonly rotA: Float32Array;
  private readonly color: Float32Array;
  private readonly alpha: Float32Array;
  private readonly kindA: Float32Array;
  private readonly seedA: Float32Array;
  private readonly segA: Float32Array;
  private cursor = 0;
  private aliveCount = 0;

  constructor(scene: THREE.Scene, cap: number, ground: boolean, renderOrder: number) {
    this.cap = cap;
    const n = cap * 4;
    const pos = new Float32Array(n * 3);
    const idx = new Uint16Array(cap * 6);
    for (let i = 0; i < cap; i++) {
      const v = i * 4;
      pos[v * 3] = -1;
      pos[v * 3 + 1] = -1;
      pos[(v + 1) * 3] = 1;
      pos[(v + 1) * 3 + 1] = -1;
      pos[(v + 2) * 3] = 1;
      pos[(v + 2) * 3 + 1] = 1;
      pos[(v + 3) * 3] = -1;
      pos[(v + 3) * 3 + 1] = 1;
      idx[i * 6] = v;
      idx[i * 6 + 1] = v + 1;
      idx[i * 6 + 2] = v + 2;
      idx[i * 6 + 3] = v;
      idx[i * 6 + 4] = v + 2;
      idx[i * 6 + 5] = v + 3;
    }
    this.center = new Float32Array(n * 3);
    this.size = new Float32Array(n * 2);
    this.rotA = new Float32Array(n);
    this.color = new Float32Array(n * 3);
    this.alpha = new Float32Array(n);
    this.kindA = new Float32Array(n);
    this.seedA = new Float32Array(n);
    this.segA = new Float32Array(n);

    this.aCenter = new THREE.BufferAttribute(this.center, 3);
    this.aSize = new THREE.BufferAttribute(this.size, 2);
    this.aRot = new THREE.BufferAttribute(this.rotA, 1);
    this.aColor = new THREE.BufferAttribute(this.color, 3);
    this.aAlpha = new THREE.BufferAttribute(this.alpha, 1);
    this.aKind = new THREE.BufferAttribute(this.kindA, 1);
    this.aSeed = new THREE.BufferAttribute(this.seedA, 1);
    this.aSeg = new THREE.BufferAttribute(this.segA, 1);

    this.geom = new THREE.BufferGeometry();
    this.geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.geom.setAttribute('aCenter', this.aCenter);
    this.geom.setAttribute('aSize', this.aSize);
    this.geom.setAttribute('aRot', this.aRot);
    this.geom.setAttribute('aColor', this.aColor);
    this.geom.setAttribute('aAlpha', this.aAlpha);
    this.geom.setAttribute('aKind', this.aKind);
    this.geom.setAttribute('aSeed', this.aSeed);
    this.geom.setAttribute('aSeg', this.aSeg);
    this.geom.setIndex(new THREE.BufferAttribute(idx, 1));

    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      polygonOffset: ground,
      polygonOffsetFactor: ground ? -2 : 0,
      polygonOffsetUnits: ground ? -2 : 0,
      uniforms: { uOpacity: { value: 1 } },
      vertexShader: ground ? FX_GROUND_VERT : FX_BILLBOARD_VERT,
      fragmentShader: ground ? FX_GROUND_FRAG : FX_BILLBOARD_FRAG,
    });
    this.mesh = new THREE.Mesh(this.geom, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    this.mesh.visible = false;
    scene.add(this.mesh);

    for (let i = 0; i < cap; i++) {
      this.slots.push({
        active: false,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rot: 0,
        spin: 0,
        size0: 1,
        size1: 1,
        r: 1,
        g: 1,
        b: 1,
        life: 0,
        maxLife: 1,
        seed: 0,
        seg: 4,
        kind: 0,
        growT: 1,
        fadePow: 1.6,
        alpha: 1,
      });
    }
  }

  get alive(): number {
    return this.aliveCount;
  }

  spawn(
    kind: number,
    x: number,
    y: number,
    z: number,
    size0: number,
    size1: number,
    life: number,
    r: number,
    g: number,
    b: number,
    alpha = 1,
    rot = 0,
    spin = 0,
    seed = 0,
    seg = 4,
    growT = 1,
    fadePow = 1.6,
    vx = 0,
    vy = 0,
    vz = 0,
  ): void {
    let slot: FxSlot | null = null;
    for (let i = 0; i < this.cap; i++) {
      const s = this.slots[(this.cursor + i) % this.cap]!;
      if (!s.active) {
        slot = s;
        this.cursor = (this.cursor + i + 1) % this.cap;
        break;
      }
    }
    if (!slot) {
      slot = this.slots[this.cursor]!;
      this.cursor = (this.cursor + 1) % this.cap;
    }
    if (!slot.active) this.aliveCount++;
    slot.active = true;
    slot.kind = kind;
    slot.x = x;
    slot.y = y;
    slot.z = z;
    slot.vx = vx;
    slot.vy = vy;
    slot.vz = vz;
    slot.rot = rot;
    slot.spin = spin;
    slot.size0 = size0;
    slot.size1 = size1;
    slot.r = r;
    slot.g = g;
    slot.b = b;
    slot.life = life;
    slot.maxLife = life;
    slot.seed = seed;
    slot.seg = seg;
    slot.growT = growT;
    slot.fadePow = fadePow;
    slot.alpha = alpha;
  }

  update(dt: number): void {
    if (this.aliveCount === 0) {
      if (this.mesh.visible) this.mesh.visible = false;
      return;
    }
    let any = false;
    for (let i = 0; i < this.cap; i++) {
      const s = this.slots[i]!;
      const v = i * 4;
      if (!s.active) {
        for (let k = 0; k < 4; k++) {
          this.alpha[v + k] = 0;
          this.size[(v + k) * 2] = 0;
          this.size[(v + k) * 2 + 1] = 0;
        }
        continue;
      }
      s.life -= dt;
      if (s.life <= 0) {
        s.active = false;
        this.aliveCount--;
        for (let k = 0; k < 4; k++) {
          this.alpha[v + k] = 0;
          this.size[(v + k) * 2] = 0;
          this.size[(v + k) * 2 + 1] = 0;
        }
        continue;
      }
      any = true;
      if (s.vx !== 0 || s.vy !== 0 || s.vz !== 0) {
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.z += s.vz * dt;
      }
      s.rot += s.spin * dt;
      const t = 1 - s.life / s.maxLife;
      const grow = easeOutCubic(clamp(t / s.growT, 0, 1));
      const sc = s.size0 + (s.size1 - s.size0) * grow;
      const fade = Math.pow(1 - t, s.fadePow);
      const al = s.alpha * fade;
      for (let k = 0; k < 4; k++) {
        const o3 = (v + k) * 3;
        this.center[o3] = s.x;
        this.center[o3 + 1] = s.y;
        this.center[o3 + 2] = s.z;
        this.color[o3] = s.r;
        this.color[o3 + 1] = s.g;
        this.color[o3 + 2] = s.b;
        this.size[(v + k) * 2] = sc;
        this.size[(v + k) * 2 + 1] = sc;
        this.rotA[v + k] = s.rot;
        this.alpha[v + k] = al;
        this.kindA[v + k] = s.kind;
        this.seedA[v + k] = s.seed;
        this.segA[v + k] = s.seg;
      }
    }
    if (!any) {
      this.mesh.visible = false;
    } else {
      this.mesh.visible = true;
    }
    this.aCenter.needsUpdate = true;
    this.aSize.needsUpdate = true;
    this.aRot.needsUpdate = true;
    this.aColor.needsUpdate = true;
    this.aAlpha.needsUpdate = true;
    this.aKind.needsUpdate = true;
    this.aSeed.needsUpdate = true;
    this.aSeg.needsUpdate = true;
  }

  clear(): void {
    for (let i = 0; i < this.cap; i++) {
      this.slots[i]!.active = false;
      const v = i * 4;
      for (let k = 0; k < 4; k++) {
        this.alpha[v + k] = 0;
        this.size[(v + k) * 2] = 0;
        this.size[(v + k) * 2 + 1] = 0;
      }
    }
    this.aliveCount = 0;
    this.mesh.visible = false;
    this.aSize.needsUpdate = true;
    this.aAlpha.needsUpdate = true;
  }

  dispose(): void {
    this.geom.dispose();
    this.mat.dispose();
  }
}

/** Pooled point-sprite layer (one Points draw call, fixed capacity). */
class ParticleLayer {
  readonly points: THREE.Points;
  alive = 0;
  private readonly geom: THREE.BufferGeometry;
  private readonly mat: THREE.ShaderMaterial;
  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private readonly size: Float32Array;
  private readonly alpha: Float32Array;
  private readonly rotA: Float32Array;
  private readonly vel: Float32Array;
  private readonly life: Float32Array;
  private readonly maxLife: Float32Array;
  private readonly size0: Float32Array;
  private readonly size1: Float32Array;
  private readonly grav: Float32Array;
  private readonly drag: Float32Array;
  private readonly rot: Float32Array;
  private readonly rotVel: Float32Array;
  private readonly cap: number;
  private readonly aPos: THREE.BufferAttribute;
  private readonly aCol: THREE.BufferAttribute;
  private readonly aSize: THREE.BufferAttribute;
  private readonly aAlpha: THREE.BufferAttribute;
  private readonly aRot: THREE.BufferAttribute;
  private cursor = 0;
  private dirty = false;

  constructor(scene: THREE.Scene, tex: THREE.Texture, additive: boolean, cap: number, renderOrder: number, opacity = 1) {
    this.cap = cap;
    this.pos = new Float32Array(cap * 3);
    this.col = new Float32Array(cap * 3);
    this.vel = new Float32Array(cap * 3);
    this.size = new Float32Array(cap);
    this.alpha = new Float32Array(cap);
    this.rotA = new Float32Array(cap);
    this.life = new Float32Array(cap);
    this.maxLife = new Float32Array(cap);
    this.size0 = new Float32Array(cap);
    this.size1 = new Float32Array(cap);
    this.grav = new Float32Array(cap);
    this.drag = new Float32Array(cap);
    this.rot = new Float32Array(cap);
    this.rotVel = new Float32Array(cap);
    for (let i = 0; i < cap; i++) this.pos[i * 3 + 1] = -999;

    this.aPos = new THREE.BufferAttribute(this.pos, 3);
    this.aCol = new THREE.BufferAttribute(this.col, 3);
    this.aSize = new THREE.BufferAttribute(this.size, 1);
    this.aAlpha = new THREE.BufferAttribute(this.alpha, 1);
    this.aRot = new THREE.BufferAttribute(this.rotA, 1);
    this.aPos.setUsage(THREE.DynamicDrawUsage);
    this.aCol.setUsage(THREE.DynamicDrawUsage);
    this.aSize.setUsage(THREE.DynamicDrawUsage);
    this.aAlpha.setUsage(THREE.DynamicDrawUsage);
    this.aRot.setUsage(THREE.DynamicDrawUsage);

    this.geom = new THREE.BufferGeometry();
    this.geom.setAttribute('position', this.aPos);
    this.geom.setAttribute('aColor', this.aCol);
    this.geom.setAttribute('aSize', this.aSize);
    this.geom.setAttribute('aAlpha', this.aAlpha);
    this.geom.setAttribute('aRot', this.aRot);

    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: {
        uMap: { value: tex },
        uScale: { value: PARTICLE_SCALE },
        uOpacity: { value: opacity },
      },
      vertexShader: PARTICLE_VERT,
      fragmentShader: PARTICLE_FRAG,
    });
    this.points = new THREE.Points(this.geom, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = renderOrder;
    scene.add(this.points);
  }

  spawn(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    r: number,
    g: number,
    b: number,
    life: number,
    size0: number,
    size1: number,
    gravity: number,
    drag: number,
    rot = 0,
    rotVel = 0,
  ): void {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.cap;
    if (this.life[i]! <= 0) this.alive++;
    this.pos[i * 3] = x;
    this.pos[i * 3 + 1] = y;
    this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx;
    this.vel[i * 3 + 1] = vy;
    this.vel[i * 3 + 2] = vz;
    this.col[i * 3] = r;
    this.col[i * 3 + 1] = g;
    this.col[i * 3 + 2] = b;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.size0[i] = size0;
    this.size1[i] = size1;
    this.size[i] = size0;
    this.alpha[i] = 1;
    this.grav[i] = gravity;
    this.drag[i] = drag;
    this.rot[i] = rot;
    this.rotVel[i] = rotVel;
    this.rotA[i] = rot;
    this.dirty = true;
  }

  update(dt: number): void {
    if (!this.dirty && this.alive === 0) return;
    const pos = this.pos;
    const vel = this.vel;
    for (let i = 0; i < this.cap; i++) {
      if (this.life[i]! <= 0) continue;
      const l = this.life[i]! - dt;
      if (l <= 0) {
        this.life[i] = 0;
        this.alpha[i] = 0;
        this.size[i] = 0;
        pos[i * 3 + 1] = -999;
        this.alive--;
        this.dirty = true;
        continue;
      }
      this.life[i] = l;
      const k = Math.exp(-this.drag[i]! * dt);
      const vx = vel[i * 3]! * k;
      const vy = vel[i * 3 + 1]! * k - this.grav[i]! * dt;
      const vz = vel[i * 3 + 2]! * k;
      vel[i * 3] = vx;
      vel[i * 3 + 1] = vy;
      vel[i * 3 + 2] = vz;
      pos[i * 3] = pos[i * 3]! + vx * dt;
      pos[i * 3 + 1] = pos[i * 3 + 1]! + vy * dt;
      pos[i * 3 + 2] = pos[i * 3 + 2]! + vz * dt;
      const t = 1 - l / this.maxLife[i]!;
      this.size[i] = this.size0[i]! + (this.size1[i]! - this.size0[i]!) * t;
      const fade = 1 - t;
      this.alpha[i] = fade * fade * (0.65 + 0.35 * fade);
      const rr = this.rot[i]! + this.rotVel[i]! * dt;
      this.rot[i] = rr;
      this.rotA[i] = rr;
    }
    this.aPos.needsUpdate = true;
    this.aCol.needsUpdate = true;
    this.aSize.needsUpdate = true;
    this.aAlpha.needsUpdate = true;
    this.aRot.needsUpdate = true;
    this.dirty = this.alive > 0;
  }

  clear(): void {
    for (let i = 0; i < this.cap; i++) {
      this.life[i] = 0;
      this.alpha[i] = 0;
      this.size[i] = 0;
      this.pos[i * 3 + 1] = -999;
    }
    this.alive = 0;
    this.aPos.needsUpdate = true;
    this.aSize.needsUpdate = true;
    this.aAlpha.needsUpdate = true;
    this.dirty = false;
  }

  dispose(): void {
    this.geom.dispose();
    this.mat.dispose();
  }
}


const RIBBON_VERT = /* glsl */ `
  attribute vec3 aColor;
  attribute float aAlpha;
  attribute float aClosed;
  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vClosed;
  void main() {
    vUv = uv;
    vColor = aColor;
    vAlpha = aAlpha;
    vClosed = aClosed;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const RIBBON_FRAG = /* glsl */ `
  uniform float uTime;
  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vClosed;
  void main() {
    if (vAlpha <= 0.001) discard;
    float v = vUv.y * 2.0 - 1.0;
    float av = abs(v);
    float core = pow(max(0.0, 1.0 - av), 5.0);
    float body = pow(max(0.0, 1.0 - av), 1.6);
    float flow = 0.72 + 0.28 * sin(vUv.x * 52.0 - uTime * 22.0);
    float ends = mix(smoothstep(0.0, 0.07, vUv.x) * smoothstep(1.0, 0.93, vUv.x), 1.0, vClosed);
    float a = (core * 1.35 + body * 0.42) * flow * ends * vAlpha;
    if (a <= 0.003) discard;
    vec3 col = mix(vColor, vec3(1.0, 1.0, 1.0) * 2.2, clamp(core * 0.9, 0.0, 1.0));
    gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
  }
`;

const MAX_RIBBONS = 22;
const RIBBON_SEG = 26;

interface RibbonSlot {
  active: boolean;
  wasActive: boolean;
  mode: number; // 0 helix body, 1 ground spiral, 2 tunnel helix, 3 loop ring, 4 whip arc
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  ax: number;
  ay: number;
  az: number;
  sx: number;
  sy: number;
  sz: number;
  ux: number;
  uy: number;
  uz: number;
  len: number;
  r0: number;
  r1: number;
  ell: number;
  turns: number;
  phase: number;
  spin: number;
  width: number;
  arc: number;
  curl: number;
  life: number;
  maxLife: number;
  delay: number;
  r: number;
  g: number;
  b: number;
  alpha: number;
  closed: boolean;
}

/**
 * One batched additive mesh for all elemental ribbons (coiling swirls, ground
 * spirals, spiral tunnel helices, loop rings, flame whips). Fixed capacity,
 * rewritten per frame with zero allocation.
 */
class RibbonLayer {
  readonly mesh: THREE.Mesh;
  private readonly cap: number;
  private readonly slots: RibbonSlot[] = [];
  private readonly geom: THREE.BufferGeometry;
  private readonly mat: THREE.ShaderMaterial;
  private readonly posArr: Float32Array;
  private readonly uvArr: Float32Array;
  private readonly colArr: Float32Array;
  private readonly alphaArr: Float32Array;
  private readonly closedArr: Float32Array;
  private readonly aPos: THREE.BufferAttribute;
  private readonly aUv: THREE.BufferAttribute;
  private readonly aCol: THREE.BufferAttribute;
  private readonly aAlpha: THREE.BufferAttribute;
  private readonly aClosed: THREE.BufferAttribute;
  private readonly cam = { x: 0, y: 0, z: 0 };
  private cursor = 0;
  aliveCount = 0;
  private dirty = false;
  private _px = 0;
  private _py = 0;
  private _pz = 0;

  constructor(scene: THREE.Scene, cap = MAX_RIBBONS, renderOrder = 10) {
    this.cap = cap;
    const vertsPerRibbon = (RIBBON_SEG + 1) * 2;
    const total = cap * vertsPerRibbon;
    this.posArr = new Float32Array(total * 3);
    this.uvArr = new Float32Array(total * 2);
    this.colArr = new Float32Array(total * 3);
    this.alphaArr = new Float32Array(total);
    this.closedArr = new Float32Array(total);
    const idx = new Uint16Array(cap * RIBBON_SEG * 6);
    let k = 0;
    for (let i = 0; i < cap; i++) {
      const base = i * vertsPerRibbon;
      for (let j = 0; j < RIBBON_SEG; j++) {
        const a = base + j * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        idx[k++] = a;
        idx[k++] = b;
        idx[k++] = c;
        idx[k++] = b;
        idx[k++] = d;
        idx[k++] = c;
      }
    }
    this.aPos = new THREE.BufferAttribute(this.posArr, 3);
    this.aUv = new THREE.BufferAttribute(this.uvArr, 2);
    this.aCol = new THREE.BufferAttribute(this.colArr, 3);
    this.aAlpha = new THREE.BufferAttribute(this.alphaArr, 1);
    this.aClosed = new THREE.BufferAttribute(this.closedArr, 1);
    this.geom = new THREE.BufferGeometry();
    this.geom.setAttribute('position', this.aPos);
    this.geom.setAttribute('uv', this.aUv);
    this.geom.setAttribute('aColor', this.aCol);
    this.geom.setAttribute('aAlpha', this.aAlpha);
    this.geom.setAttribute('aClosed', this.aClosed);
    this.geom.setIndex(new THREE.BufferAttribute(idx, 1));
    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: { uTime: { value: 0 } },
      vertexShader: RIBBON_VERT,
      fragmentShader: RIBBON_FRAG,
    });
    this.mesh = new THREE.Mesh(this.geom, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    this.mesh.visible = false;
    scene.add(this.mesh);
    for (let i = 0; i < cap; i++) {
      this.slots.push({
        active: false,
        wasActive: false,
        mode: 0,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        ax: 0,
        ay: 0,
        az: -1,
        sx: 1,
        sy: 0,
        sz: 0,
        ux: 0,
        uy: 1,
        uz: 0,
        len: 1,
        r0: 1,
        r1: 1,
        ell: 1,
        turns: 1,
        phase: 0,
        spin: 0,
        width: 0.2,
        arc: 0,
        curl: 0,
        life: 0,
        maxLife: 1,
        delay: 0,
        r: 1,
        g: 1,
        b: 1,
        alpha: 1,
        closed: false,
      });
    }
  }

  spawn(
    mode: number,
    x: number,
    y: number,
    z: number,
    ax: number,
    ay: number,
    az: number,
    len: number,
    r0: number,
    r1: number,
    ell: number,
    turns: number,
    phase: number,
    spin: number,
    width: number,
    life: number,
    delay: number,
    r: number,
    g: number,
    b: number,
    alpha: number,
    arc = 0,
    curl = 0,
    vx = 0,
    vy = 0,
    vz = 0,
  ): void {
    let slot: RibbonSlot | null = null;
    for (let i = 0; i < this.cap; i++) {
      const s = this.slots[(this.cursor + i) % this.cap]!;
      if (!s.active) {
        slot = s;
        this.cursor = (this.cursor + i + 1) % this.cap;
        break;
      }
    }
    if (!slot) {
      slot = this.slots[this.cursor]!;
      this.cursor = (this.cursor + 1) % this.cap;
    }
    if (!slot.active) this.aliveCount++;
    slot.active = true;
    slot.mode = mode;
    slot.x = x;
    slot.y = y;
    slot.z = z;
    slot.vx = vx;
    slot.vy = vy;
    slot.vz = vz;
    // normalize axis; build side/up basis for tunnel, loop and whip modes
    let al = Math.hypot(ax, ay, az);
    if (al < 1e-5) {
      ax = 0;
      ay = 0;
      az = -1;
      al = 1;
    }
    const dx = ax / al;
    const dy = ay / al;
    const dz = az / al;
    slot.ax = dx;
    slot.ay = dy;
    slot.az = dz;
    // side = cross(axis, up) normalized, up = cross(side, axis)
    let sx = -dz;
    let sy = 0;
    let sz = dx;
    let sl = Math.hypot(sx, sz);
    if (sl < 1e-4) {
      sx = 1;
      sy = 0;
      sz = 0;
      sl = 1;
    }
    sx /= sl;
    sy /= sl;
    sz /= sl;
    const ux = -sz * dy;
    const uy = sz * dx - sx * dz;
    const uz = sx * dy;
    const ul = Math.hypot(ux, uy, uz) || 1;
    slot.sx = sx;
    slot.sy = sy;
    slot.sz = sz;
    slot.ux = ux / ul;
    slot.uy = uy / ul;
    slot.uz = uz / ul;
    slot.len = len;
    slot.r0 = r0;
    slot.r1 = r1;
    slot.ell = ell;
    slot.turns = turns;
    slot.phase = phase;
    slot.spin = spin;
    slot.width = width;
    slot.arc = arc;
    slot.curl = curl;
    slot.life = life;
    slot.maxLife = life;
    slot.delay = delay;
    slot.r = r;
    slot.g = g;
    slot.b = b;
    slot.alpha = alpha;
    slot.closed = mode === 3;
    this.dirty = true;
  }

  private sample(s: RibbonSlot, u: number, age: number): void {
    const ang = s.phase + s.spin * age + u * s.turns * TAU;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    if (s.mode === 0) {
      // coiling helix around the caster (vertical spiral)
      const rad = s.r0 + (s.r1 - s.r0) * u;
      this._px = s.x + ca * rad;
      this._py = s.y + u * s.len;
      this._pz = s.z + sa * rad * s.ell;
    } else if (s.mode === 1) {
      // flat ground-hugging spiral
      const rad = s.r0 + (s.r1 - s.r0) * u;
      this._px = s.x + ca * rad;
      this._py = s.y + Math.sin(u * Math.PI) * 0.22;
      this._pz = s.z + sa * rad * s.ell;
    } else if (s.mode === 2) {
      // spiral tunnel along axis
      const rad = s.r0 + (s.r1 - s.r0) * u;
      const l = u * s.len;
      this._px = s.x + s.ax * l + s.sx * ca * rad + s.ux * sa * rad;
      this._py = s.y + s.ay * l + s.sy * ca * rad + s.uy * sa * rad;
      this._pz = s.z + s.az * l + s.sz * ca * rad + s.uz * sa * rad;
    } else if (s.mode === 3) {
      // circular loop ring
      const t = s.maxLife > 0 ? 1 - s.life / s.maxLife : 1;
      const rad = s.r0 + (s.r1 - s.r0) * t;
      const l = u * s.len;
      this._px = s.x + s.ax * l + s.sx * ca * rad + s.ux * sa * rad;
      this._py = s.y + s.ay * l + s.sy * ca * rad + s.uy * sa * rad;
      this._pz = s.z + s.az * l + s.sz * ca * rad + s.uz * sa * rad;
    } else if (s.mode === 4) {
      // whip arc: starts at anchor, arches up, sweeps down to the target
      const l = u * s.len;
      const raise = Math.sin(u * Math.PI) * s.arc;
      const curl = Math.sin(u * Math.PI) * s.curl;
      this._px = s.x + s.ax * l + s.ux * raise + s.sx * curl;
      this._py = s.y + s.ay * l + s.uy * raise + s.sy * curl;
      this._pz = s.z + s.az * l + s.uz * raise + s.sz * curl;
    } else if (s.mode === 5) {
      // crescent arc swept at a fixed radius around the facing axis, tips curling back
      const th = (u - 0.5) * s.turns;
      const f = Math.cos(th) * s.len;
      const lat = Math.sin(th) * s.len;
      this._px = s.x + s.ax * f + s.sx * lat;
      this._py = s.y + s.ay * f + s.uy * lat + Math.sin(u * Math.PI) * s.curl;
      this._pz = s.z + s.az * f + s.sz * lat;
    } else {
      // tidal crest: wide curved wave wall, taller and bulging forward in the middle
      const lat = (u - 0.5) * 2 * s.r0;
      const arch = 0.4 + 0.6 * Math.cos((u - 0.5) * Math.PI);
      const forward = s.arc * arch;
      this._px = s.x + s.sx * lat + s.ax * forward;
      this._py = s.y + s.r1 * arch;
      this._pz = s.z + s.sz * lat + s.az * forward;
    }
  }

  update(dt: number, camX: number, camY: number, camZ: number): void {
    this.mat.uniforms.uTime!.value += dt;
    const cam = this.cam;
    cam.x = camX;
    cam.y = camY;
    cam.z = camZ;
    if (this.aliveCount === 0 && !this.dirty) return;
    const vertsPerRibbon = (RIBBON_SEG + 1) * 2;
    let any = false;
    for (let i = 0; i < this.cap; i++) {
      const s = this.slots[i]!;
      const base = i * vertsPerRibbon;
      if (!s.active) {
        if (s.wasActive) {
          for (let v = 0; v < vertsPerRibbon; v++) this.alphaArr[base + v] = 0;
          s.wasActive = false;
        }
        continue;
      }
      s.life -= dt;
      if (s.life <= 0) {
        s.active = false;
        this.aliveCount--;
        for (let v = 0; v < vertsPerRibbon; v++) this.alphaArr[base + v] = 0;
        s.wasActive = false;
        this.dirty = true;
        continue;
      }
      if (s.vx !== 0 || s.vy !== 0 || s.vz !== 0) {
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.z += s.vz * dt;
      }
      const age = s.maxLife - s.life;
      if (age < s.delay) {
        if (s.wasActive) {
          for (let v = 0; v < vertsPerRibbon; v++) this.alphaArr[base + v] = 0;
          s.wasActive = false;
        }
        continue;
      }
      any = true;
      s.wasActive = true;
      const inA = clamp((age - s.delay) / 0.08, 0, 1);
      const outA = clamp(s.life / Math.max(0.001, s.maxLife * 0.45), 0, 1);
      const alpha = s.alpha * inA * outA;
      for (let j = 0; j <= RIBBON_SEG; j++) {
        const u = j / RIBBON_SEG;
        this.sample(s, u, age);
        const px = this._px;
        const py = this._py;
        const pz = this._pz;
        const uA = Math.max(0, u - 0.02);
        const uB = Math.min(1, u + 0.02);
        this.sample(s, uA, age);
        const tax = this._px;
        const tay = this._py;
        const taz = this._pz;
        this.sample(s, uB, age);
        const tx = this._px - tax;
        const ty = this._py - tay;
        const tz = this._pz - taz;
        // camera-facing ribbon width: cross(tangent, point->camera)
        const cx = cam.x - px;
        const cy = cam.y - py;
        const cz = cam.z - pz;
        let wx = ty * cz - tz * cy;
        let wy = tz * cx - tx * cz;
        let wz = tx * cy - ty * cx;
        const wl = Math.hypot(wx, wy, wz);
        if (wl < 1e-5) {
          wx = 0;
          wy = 1;
          wz = 0;
        } else {
          wx /= wl;
          wy /= wl;
          wz /= wl;
        }
        const taper = s.mode === 4 || s.mode === 5
          ? Math.sin(Math.min(1, u * 1.02) * Math.PI) * 0.8 + 0.2
          : 0.68 + 0.32 * Math.sin(u * Math.PI);
        const half = s.width * taper * 0.5;
        const va = base + j * 2;
        const vb = va + 1;
        this.posArr[va * 3] = px - wx * half;
        this.posArr[va * 3 + 1] = py - wy * half;
        this.posArr[va * 3 + 2] = pz - wz * half;
        this.posArr[vb * 3] = px + wx * half;
        this.posArr[vb * 3 + 1] = py + wy * half;
        this.posArr[vb * 3 + 2] = pz + wz * half;
        this.uvArr[va * 2] = u;
        this.uvArr[va * 2 + 1] = 0;
        this.uvArr[vb * 2] = u;
        this.uvArr[vb * 2 + 1] = 1;
        this.colArr[va * 3] = s.r;
        this.colArr[va * 3 + 1] = s.g;
        this.colArr[va * 3 + 2] = s.b;
        this.colArr[vb * 3] = s.r;
        this.colArr[vb * 3 + 1] = s.g;
        this.colArr[vb * 3 + 2] = s.b;
        this.alphaArr[va] = alpha;
        this.alphaArr[vb] = alpha;
        this.closedArr[va] = s.closed ? 1 : 0;
        this.closedArr[vb] = s.closed ? 1 : 0;
      }
    }
    this.mesh.visible = any;
    this.aPos.needsUpdate = true;
    this.aUv.needsUpdate = true;
    this.aCol.needsUpdate = true;
    this.aAlpha.needsUpdate = true;
    this.aClosed.needsUpdate = true;
    this.dirty = any;
  }

  clear(): void {
    for (let i = 0; i < this.cap; i++) {
      const s = this.slots[i]!;
      s.active = false;
      s.wasActive = false;
      const base = i * (RIBBON_SEG + 1) * 2;
      for (let v = 0; v < (RIBBON_SEG + 1) * 2; v++) this.alphaArr[base + v] = 0;
    }
    this.aliveCount = 0;
    this.mesh.visible = false;
    this.aAlpha.needsUpdate = true;
  }

  dispose(): void {
    this.geom.dispose();
    this.mat.dispose();
  }
}

interface BeamSlot {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  active: boolean;
  life: number;
  maxLife: number;
  emit: number;
  rate: number;
  element: ElementId;
  heavy: boolean;
  width: number;
  len: number;
  from: THREE.Vector3;
  to: THREE.Vector3;
  dir: THREE.Vector3;
  side: THREE.Vector3;
  up: THREE.Vector3;
}

interface TrailSlot {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  active: boolean;
  life: number;
  maxLife: number;
}

interface Rock {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  rvx: number;
  rvy: number;
  size: number;
  life: number;
  maxLife: number;
  grav: number;
  /** 0 = ballistic, 1 = orbiting a center point (rock ring / hold charge). */
  orb: number;
  orcx: number;
  orcy: number;
  orcz: number;
  orR: number;
  orA: number;
  orW: number;
  orY: number;
}

interface Spike {
  x: number;
  y: number;
  z: number;
  scale: number;
  life: number;
  maxLife: number;
  rot: number;
}

/**
 * Pooled Laser VFX: element particle streams, projectile trails, particle
 * impacts and earth props (rocks/spikes). Nothing is allocated per cast
 * or per frame after construction.
 */
export class LaserVfx {
  private readonly scene: THREE.Scene;
  private readonly textures: LaserTextures;

  private readonly bill: QuadFxLayer;
  private readonly ground: QuadFxLayer;
  private readonly ribbons: RibbonLayer;
  private readonly leafTex: THREE.Texture;
  private vfxTier = 2;
  private particleMul = 1;

  private readonly layers: ParticleLayer[];
  private readonly leaves: ParticleLayer;
  private readonly flame: ParticleLayer;
  private readonly smoke: ParticleLayer;
  private readonly smokeDark: ParticleLayer;
  private readonly fog: ParticleLayer;
  private readonly bubble: ParticleLayer;
  private readonly streaks: ParticleLayer;
  private readonly sparks: ParticleLayer;

  private readonly beams: BeamSlot[] = [];
  private readonly beamGeo: THREE.CylinderGeometry;
  private beamCursor = 0;

  private readonly trails: TrailSlot[] = [];
  private readonly trailGeo: THREE.CylinderGeometry;
  private trailCursor = 0;

  private readonly rocks: Rock[] = [];
  private readonly rockMesh: THREE.InstancedMesh;
  private readonly rockMat: THREE.MeshLambertMaterial;
  private readonly rockGeo: THREE.IcosahedronGeometry;
  private rockCursor = 0;
  private rockDirty = false;

  private readonly spikes: Spike[] = [];
  private readonly spikeMesh: THREE.InstancedMesh;
  private readonly spikeGeo: THREE.ConeGeometry;
  private spikeCursor = 0;
  private spikeDirty = false;

  private readonly fxA = new THREE.Vector3();
  private readonly fxB = new THREE.Vector3();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpMid = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpQ = new THREE.Quaternion();
  private readonly tmpEuler = new THREE.Euler();
  private readonly tmpM4 = new THREE.Matrix4();
  private readonly tmpS = new THREE.Vector3();
  private time = 0;

  constructor(scene: THREE.Scene, glowTex: THREE.Texture) {
    this.scene = scene;
    this.textures = loadTextures();

    this.flame = new ParticleLayer(scene, this.textures.flame, true, 140, 9);
    this.smoke = new ParticleLayer(scene, this.textures.smokeWhite, false, 140, 7, 0.55);
    this.smokeDark = new ParticleLayer(scene, this.textures.smokeDark, false, 90, 7, 0.6);
    this.fog = new ParticleLayer(scene, this.textures.windFog, false, 140, 7, 0.45);
    this.bubble = new ParticleLayer(scene, this.textures.bubble, true, 80, 9);
    this.streaks = new ParticleLayer(scene, this.textures.streak, true, 120, 10);
    this.sparks = new ParticleLayer(scene, glowTex, true, 180, 10);
    this.leafTex = createLeafTexture();
    this.leaves = new ParticleLayer(scene, this.leafTex, false, 64, 7, 0.95);
    this.layers = [this.flame, this.smoke, this.smokeDark, this.fog, this.bubble, this.streaks, this.sparks, this.leaves];

    // pooled batched FX: flash/slash/arc/dome billboards, ground rings/glyphs, and ribbons
    this.bill = new QuadFxLayer(scene, 84, false, 11);
    this.ground = new QuadFxLayer(scene, 32, true, 5);
    this.ribbons = new RibbonLayer(scene, MAX_RIBBONS, 10);

    // beams
    this.beamGeo = new THREE.CylinderGeometry(1, 1, 1, 10, 1, true);
    for (let i = 0; i < MAX_BEAMS; i++) {
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        uniforms: {
          uColor: { value: new THREE.Color() },
          uAlpha: { value: 0 },
          uTime: { value: 0 },
          uScroll: { value: 20 },
          uCore: { value: 1.2 },
        },
        vertexShader: BEAM_VERT,
        fragmentShader: BEAM_FRAG,
      });
      const mesh = new THREE.Mesh(this.beamGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 8;
      scene.add(mesh);
      this.beams.push({
        mesh,
        mat,
        active: false,
        life: 0,
        maxLife: 1,
        emit: 0,
        rate: 0,
        element: 'fire',
        heavy: false,
        width: 0.05,
        len: 0,
        from: new THREE.Vector3(),
        to: new THREE.Vector3(),
        dir: new THREE.Vector3(0, 0, -1),
        side: new THREE.Vector3(1, 0, 0),
        up: new THREE.Vector3(0, 1, 0),
      });
    }

    // trails
    this.trailGeo = new THREE.CylinderGeometry(0.6, 1, 1, 6, 1, true);
    for (let i = 0; i < MAX_TRAILS; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: this.textures.streak,
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(this.trailGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 8;
      scene.add(mesh);
      this.trails.push({ mesh, mat, active: false, life: 0, maxLife: 0.1 });
    }

    // rocks + spikes (shared stone material)
    this.rockMat = new THREE.MeshLambertMaterial({
      map: this.textures.stone,
      color: new THREE.Color().setRGB(1.15, 0.9, 0.58),
    });
    this.rockGeo = new THREE.IcosahedronGeometry(0.5, 0);
    this.rockMesh = new THREE.InstancedMesh(this.rockGeo, this.rockMat, MAX_ROCKS);
    this.rockMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.rockMesh.frustumCulled = false;
    for (let i = 0; i < MAX_ROCKS; i++) {
      this.rockMesh.setMatrixAt(i, this.tmpM4.makeScale(0, 0, 0));
      this.rocks.push({
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        rvx: 0,
        rvy: 0,
        size: 0,
        life: 0,
        maxLife: 1,
        grav: 16,
        orb: 0,
        orcx: 0,
        orcy: 0,
        orcz: 0,
        orR: 0,
        orA: 0,
        orW: 0,
        orY: 0,
      });
    }
    this.rockMesh.instanceMatrix.needsUpdate = true;
    scene.add(this.rockMesh);

    this.spikeGeo = new THREE.ConeGeometry(0.5, 1, 5);
    this.spikeMesh = new THREE.InstancedMesh(this.spikeGeo, this.rockMat, MAX_SPIKES);
    this.spikeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.spikeMesh.frustumCulled = false;
    for (let i = 0; i < MAX_SPIKES; i++) {
      this.spikeMesh.setMatrixAt(i, this.tmpM4.makeScale(0, 0, 0));
      this.spikes.push({ x: 0, y: -999, z: 0, scale: 0, life: 0, maxLife: 1, rot: 0 });
    }
    this.spikeMesh.instanceMatrix.needsUpdate = true;
    scene.add(this.spikeMesh);
  }

  get activeBeams(): number {
    let n = 0;
    for (const b of this.beams) if (b.active) n++;
    return n;
  }

  get activeTrails(): number {
    let n = 0;
    for (const t of this.trails) if (t.active) n++;
    return n;
  }

  get activeParticles(): number {
    let n = 0;
    for (const l of this.layers) n += l.alive;
    for (const r of this.rocks) if (r.life > 0) n++;
    for (const s of this.spikes) if (s.life > 0) n++;
    return n;
  }

  get activeFx(): number {
    return this.bill.alive + this.ground.alive;
  }

  get activeRibbons(): number {
    return this.ribbons.aliveCount;
  }

  /** Gate pooled FX and particle counts per quality tier (0 = phone turbo, 2 = full). */
  setQuality(q: QualitySettings): void {
    this.vfxTier = Math.max(0, Math.min(2, Math.round(q.vfx)));
    this.particleMul = clamp(q.particleScale, 0.25, 1.2);
  }

  private fxFlash(element: ElementId, x: number, y: number, z: number, scale: number, heavy: boolean): void {
    const v = ELEMENT_VFX[element];
    const size = (heavy ? 3.0 : 1.75) * scale;
    this.bill.spawn(
      0, x, y, z, size * 0.3, size, heavy ? 0.24 : 0.16,
      v.flash[0], v.flash[1], v.flash[2], 1,
      rand(0, TAU), rand(-1.5, 1.5), Math.random(), v.spikes, 0.55, 1.5,
    );
    if (this.vfxTier >= 2) {
      this.bill.spawn(
        0, x, y, z, size * 0.16, size * 0.62, heavy ? 0.15 : 0.11,
        v.hot[0], v.hot[1], v.hot[2], 0.9,
        rand(0, TAU), 0, Math.random(), Math.max(2, v.spikes - 2), 0.5, 1.4,
      );
    }
  }

  private fxSlash(element: ElementId, x: number, y: number, z: number, scale: number, rot: number, heavy: boolean): void {
    if (this.vfxTier < 1) return;
    const v = ELEMENT_VFX[element];
    const size = (heavy ? 2.6 : 1.65) * scale;
    this.bill.spawn(
      1, x, y, z, size * 0.5, size, heavy ? 0.3 : 0.2,
      v.accent[0], v.accent[1], v.accent[2], 1,
      rot, rand(-4.5, 4.5), Math.random(), 4, 0.45, 1.7,
    );
  }

  private fxCrackle(element: ElementId, x: number, y: number, z: number, scale: number, count: number): void {
    if (this.vfxTier < 2 || count <= 0) return;
    const v = ELEMENT_VFX[element];
    for (let i = 0; i < count; i++) {
      const size = rand(0.9, 2.0) * scale;
      this.bill.spawn(
        2, x, y, z, size * 0.5, size, rand(0.14, 0.26),
        v.hot[0], v.hot[1], v.hot[2], 1,
        rand(0, TAU), rand(-2.5, 2.5), Math.random(), 4, 0.3, 1.2,
      );
    }
  }

  private fxGroundRing(element: ElementId, x: number, z: number, radius: number, heavy: boolean): void {
    const v = ELEMENT_VFX[element];
    const y = walkHeight(x, z) + 0.07;
    const from = Math.max(0.35, radius * 0.22);
    const to = radius * (heavy ? 1.12 : 0.95);
    this.ground.spawn(
      0, x, y, z, from, to, heavy ? 0.5 : 0.38,
      v.accent[0], v.accent[1], v.accent[2], 1,
      rand(0, TAU), (Math.random() < 0.5 ? -1 : 1) * rand(0.5, 1.5), Math.random(), 4, 0.85, 1.5,
    );
    if (heavy && this.vfxTier >= 2) {
      this.ground.spawn(
        0, x, y + 0.01, z, from * 0.5, to * 0.62, 0.62,
        v.flash[0], v.flash[1], v.flash[2], 0.8,
        rand(0, TAU), rand(-1.2, 1.2), Math.random(), 4, 0.8, 1.6,
      );
    }
  }

  private fxGlyph(element: ElementId, x: number, z: number, radius: number, life: number): void {
    if (this.vfxTier < 1) return;
    const v = ELEMENT_VFX[element];
    const kind = element === 'water' ? 1 : element === 'wind' ? 2 : element === 'fire' ? 3 : 4;
    const y = walkHeight(x, z) + 0.09;
    this.ground.spawn(
      kind, x, y, z, radius * 0.42, radius, life,
      v.flash[0], v.flash[1], v.flash[2], 0.95,
      rand(0, TAU), rand(-0.6, 0.6), Math.random(), 4, 0.16, 1.15,
    );
  }

  /** Cast-side flare (hand muzzle flash); does not touch the ground. */
  castPulse(element: ElementId, at: THREE.Vector3, heavy: boolean): void {
    if (this.vfxTier <= 0) return;
    const v = ELEMENT_VFX[element];
    const size = heavy ? 0.9 : 0.6;
    this.bill.spawn(
      0, at.x, at.y, at.z, size * 0.28, size, heavy ? 0.2 : 0.14,
      v.flash[0], v.flash[1], v.flash[2], 1,
      rand(0, TAU), rand(-2, 2), Math.random(), v.spikes, 0.5, 1.4,
    );
    this.bill.spawn(
      4, at.x, at.y, at.z, size * 0.5, size * 1.35, 0.16,
      v.accent[0], v.accent[1], v.accent[2], 0.8,
      0, 0, Math.random(), 4, 0.4, 1.6,
    );
  }

  /** Large ground shockwave ring placed via walkHeight (heavy cone casts, pillars, spikes). */
  shockwave(element: ElementId, x: number, z: number, radius: number, heavy = true): void {
    this.fxGroundRing(element, x, z, radius, heavy);
  }

  /** Ground glyph / decal for the element at world x/z (follows walkHeight). */
  groundGlyph(element: ElementId, x: number, z: number, radius: number, life = 1.2): void {
    this.fxGlyph(element, x, z, radius, life);
  }

  // ------------------------------------------------------------------ casts

  // ------------------------------------------------------------------ wind & fire signature attacks

  private spawnLeafBurst(x: number, y: number, z: number, count: number, speed: number, up: number, radius: number): void {
    const n = Math.max(1, Math.round(count * this.particleMul));
    for (let i = 0; i < n; i++) {
      const a = rand(0, TAU);
      const el = rand(0.05, 0.95);
      const sp = rand(0.35, 1) * speed;
      const c = LEAF_COLORS[i % LEAF_COLORS.length]!;
      const k = rand(0.75, 1.15);
      this.leaves.spawn(
        x + randBell() * radius,
        y + rand(0, 0.5),
        z + randBell() * radius,
        Math.cos(a) * Math.cos(el) * sp,
        Math.sin(el) * sp + up,
        Math.sin(a) * Math.cos(el) * sp,
        c[0] * k, c[1] * k, c[2] * k,
        rand(0.65, 1.35),
        rand(0.075, 0.14),
        rand(0.04, 0.08),
        1.6,
        1.5,
        rand(0, TAU),
        rand(-7, 7),
      );
    }
  }

  private spawnRockBurst(x: number, y: number, z: number, count: number, speed: number, up: number, sizeMul = 1): void {
    const n = Math.max(1, Math.round(count * this.particleMul));
    for (let i = 0; i < n; i++) {
      const a = rand(0, TAU);
      const out = rand(0.4, 1) * speed;
      this.spawnRock(
        x + Math.cos(a) * rand(0, 0.25),
        y + rand(0, 0.3),
        z + Math.sin(a) * rand(0, 0.25),
        Math.cos(a) * out,
        rand(0.5, 1) * up,
        Math.sin(a) * out,
        rand(0.08, 0.2) * sizeMul,
        rand(0.55, 1.1),
        16,
      );
    }
  }

  /** Whirlwind / Cyclone: coiling body swirl then a flat wide spinning ground vortex sweep. */
  windCyclone(px: number, gy: number, pz: number, radius: number): void {
    const c = WIND_RIBBON;
    const coils = this.vfxTier >= 1 ? 3 : 1;
    for (let i = 0; i < coils; i++) {
      const ph = (i / coils) * TAU + rand(-0.2, 0.2);
      this.ribbons.spawn(
        0, px, gy + 0.2, pz, 0, 1, 0, 2.05, 0.62 + i * 0.16, 1.1 + i * 0.2,
        0.8 + i * 0.12, 1.15, ph, 8.5, 0.2, 0.44, i * 0.06,
        c[0], c[1], c[2], 0.95,
      );
    }
    const sweep = this.vfxTier >= 2 ? 3 : this.vfxTier >= 1 ? 2 : 1;
    for (let i = 0; i < sweep; i++) {
      const ph = (i / sweep) * TAU;
      this.ribbons.spawn(
        1, px, gy + 0.08, pz, 0, 1, 0, 0, 0.5, radius * (0.95 + i * 0.08),
        1, 1.05 + i * 0.15, ph, 9.5, 0.26, 0.55, 0.3 + i * 0.05,
        c[0], c[1], c[2], 1,
      );
    }
    this.fxGroundRing('wind', px, pz, radius * 1.15, true);
    if (this.vfxTier >= 1) this.fxGlyph('wind', px, pz, Math.min(2.5, radius * 0.8), 0.95);
    const arcs = this.vfxTier >= 2 ? 3 : 1;
    for (let i = 0; i < arcs; i++) {
      this.bill.spawn(
        1, px + rand(-0.25, 0.25), gy + rand(0.55, 1.15), pz + rand(-0.25, 0.25),
        radius * 0.6, radius * 1.1, 0.26, c[0], c[1], c[2], 0.9,
        rand(0, TAU), rand(-6, 6), Math.random(), 4, 0.4, 1.6,
      );
    }
    this.spawnLeafBurst(px, gy + 0.3, pz, this.vfxTier >= 1 ? 26 : 10, 5.2, 1.2, radius * 0.55);
    const nFog = Math.max(1, Math.round(9 * this.particleMul));
    for (let i = 0; i < nFog; i++) {
      this.spawnSwirlBurst(
        this.fog, px, gy + 0.35, pz, radius * 0.45, 2.2, 5.8, 0.2,
        0.24, 0.55, 0.55, -0.25, 1.8, WIND_GREEN, rand(0.85, 1.15), 1,
      );
    }
  }

  /** Orb charge flourish: small orbiting ribbons and glow around the charging orb. */
  windOrbCharge(x: number, y: number, z: number, charge: number): void {
    const c = WIND_RIBBON;
    this.ribbons.spawn(
      0, x, y - 0.22, z, 0, 1, 0, 0.42, 0.3 + charge * 0.18, 0.38 + charge * 0.22,
      0.75, 1.7, rand(0, TAU), 15, 0.1, 0.24, 0, c[0], c[1], c[2], 0.95,
    );
    this.bill.spawn(
      4, x, y, z, 0.32, 0.62 + charge * 0.42, 0.13, c[0], c[1], c[2], 0.8,
      0, 0, Math.random(), 4, 0.5, 1.5,
    );
    if (this.vfxTier >= 1) {
      this.streaks.spawn(
        x + randBell() * 0.16, y + randBell() * 0.16, z + randBell() * 0.16,
        randBell() * 0.4, randBell() * 0.4, randBell() * 0.4,
        WIND_HOT[0], WIND_HOT[1], WIND_HOT[2],
        rand(0.18, 0.3), 0.07, 0.02, -0.2, 1.6, rand(0, TAU), rand(-3, 3),
      );
    }
  }

  /** Launch the vortex orb projectile visual (moving glow core + halo ring). */
  windOrbLaunch(x: number, y: number, z: number, dx: number, dy: number, dz: number, speed: number, life: number, charge: number): void {
    const c = WIND_RIBBON;
    const vx = dx * speed;
    const vy = dy * speed;
    const vz = dz * speed;
    this.bill.spawn(4, x, y, z, 0.5, 0.9 + charge * 0.55, life, c[0], c[1], c[2], 0.95, 0, 0, Math.random(), 4, 0.2, 1.2, vx, vy, vz);
    this.bill.spawn(3, x, y, z, 0.6, 1.05 + charge * 0.5, life, WIND_HOT[0], WIND_HOT[1], WIND_HOT[2], 0.85, rand(0, TAU), 5, Math.random(), 4, 0.2, 1.2, vx, vy, vz);
  }

  /** Trail puffs while the vortex orb flies. */
  windOrbTrail(x: number, y: number, z: number, dx: number, dy: number, dz: number): void {
    const back = -rand(1.2, 3.2);
    this.streaks.spawn(
      x + randBell() * 0.14, y + randBell() * 0.14, z + randBell() * 0.14,
      dx * back + randBell() * 0.6, dy * back + randBell() * 0.6, dz * back + randBell() * 0.6,
      WIND_HOT[0], WIND_HOT[1], WIND_HOT[2],
      rand(0.16, 0.3), 0.1, 0.025, -0.2, 1.4, rand(0, TAU), rand(-4, 4),
    );
    this.fog.spawn(
      x + randBell() * 0.2, y + randBell() * 0.2, z + randBell() * 0.2,
      dx * back * 0.5 + randBell() * 0.4, randBell() * 0.4, dz * back * 0.5 + randBell() * 0.4,
      WIND_GREEN[0], WIND_GREEN[1], WIND_GREEN[2],
      rand(0.22, 0.36), 0.16, 0.34, -0.2, 1.8, rand(0, TAU), rand(-2, 2),
    );
  }

  /** Hemispherical wind dome detonation (vortex orb impact). */
  windDome(x: number, y: number, z: number, radius: number): void {
    const c = ELEMENT_VFX.wind;
    const r = radius;
    if (this.vfxTier >= 1) {
      this.bill.spawn(
        5, x, y + 0.2, z, r * 0.35, r * 2.15, 0.62,
        WIND_RIBBON[0], WIND_RIBBON[1], WIND_RIBBON[2], 1,
        0, 0, Math.random(), 4, 0.45, 1.5,
      );
      this.bill.spawn(
        3, x, y, z, r * 0.5, r * 2.6, 0.48,
        WIND_HOT[0], WIND_HOT[1], WIND_HOT[2], 0.85,
        0, 1, Math.random(), 4, 0.8, 1.5,
      );
    }
    this.fxFlash('wind', x, y, z, r * 0.78, true);
    this.fxCrackle('wind', x, y, z, r * 0.9, this.vfxTier >= 2 ? 6 : 2);
    const nStreak = Math.max(1, Math.round((this.vfxTier >= 2 ? 30 : this.vfxTier >= 1 ? 18 : 8) * this.particleMul));
    for (let i = 0; i < nStreak; i++) {
      const a = rand(0, TAU);
      const el = rand(-0.1, 0.9);
      const sp = rand(7, 22);
      this.streaks.spawn(
        x + Math.cos(a) * rand(0, r * 0.12), y + rand(0, 0.35), z + Math.sin(a) * rand(0, r * 0.12),
        Math.cos(a) * Math.cos(el) * sp, Math.sin(el) * sp + 1.5, Math.sin(a) * Math.cos(el) * sp,
        WIND_HOT[0], WIND_HOT[1], WIND_HOT[2],
        rand(0.22, 0.42), rand(0.16, 0.3), 0.04, 2.5, 2.0, rand(0, TAU), rand(-4, 4),
      );
    }
    const nFog = Math.max(1, Math.round((this.vfxTier >= 1 ? 14 : 6) * this.particleMul));
    for (let i = 0; i < nFog; i++) {
      this.spawnSwirlBurst(
        this.fog, x, y + 0.4, z, r * 0.3, 3.0, 8.5, 0.3,
        0.28, 0.65, 0.55, -0.3, 1.7, WIND_GREEN, rand(0.85, 1.15), 1,
      );
    }
    this.spawnLeafBurst(x, y + 0.2, z, this.vfxTier >= 1 ? 28 : 10, 8.5, 2.0, r * 0.4);
    this.fxGroundRing('wind', x, z, r * 1.25, true);
    if (this.vfxTier >= 1) {
      this.fxGroundRing('wind', x, z, r * 0.85, false);
      this.fxGlyph('wind', x, z, r * 0.8, 1.05);
    }
    const nRock = this.vfxTier >= 1 ? 12 : 4;
    this.spawnRockBurst(x, y, z, nRock, 8.5, 5.5, 1.25 * Math.min(1.8, r * 0.45));
  }

  /** Gale Cannon: spiral ring tunnel downrange with debris drag and end burst. */
  windTunnel(x: number, y: number, z: number, dx: number, dy: number, dz: number, dist: number, radius: number): void {
    const c = WIND_RIBBON;
    const ex = x + dx * dist;
    const ey = y + dy * dist;
    const ez = z + dz * dist;
    this.fxA.set(x, y, z);
    this.fxB.set(ex, ey, ez);
    this.beam('wind', this.fxA, this.fxB, { heavy: true, width: 1.8, duration: 0.46 });
    const tunnels = this.vfxTier >= 2 ? 3 : this.vfxTier >= 1 ? 2 : 1;
    for (let i = 0; i < tunnels; i++) {
      const ph = (i / tunnels) * TAU;
      this.ribbons.spawn(
        2, x, y, z, dx, dy, dz, dist, 0.16, radius * (0.8 + i * 0.1),
        1, 5.2 + i * 0.55, ph, 8.5, 0.3 - i * 0.04, 0.5, 0,
        c[0], c[1], c[2], 0.95,
      );
    }
    const loops = this.vfxTier >= 2 ? 6 : this.vfxTier >= 1 ? 4 : 2;
    for (let i = 0; i < loops; i++) {
      const d = ((i + 0.55) / loops) * dist;
      const rad = 0.32 + (i / loops) * radius * 0.85;
      this.ribbons.spawn(
        3, x + dx * d, y + dy * d, z + dz * d, dx, dy, dz, 0, rad, rad * 1.75,
        1, 1, rand(0, TAU), 7, 0.2, 0.5, i * 0.045,
        c[0], c[1], c[2], 0.85,
      );
    }
    // debris ripped off the ground along the corridor
    const steps = Math.max(1, Math.round((this.vfxTier >= 1 ? 5 : 2) * this.particleMul));
    for (let i = 0; i < steps; i++) {
      const u = (i + 0.5) / steps;
      const px = x + dx * dist * u;
      const pz = z + dz * dist * u;
      const py = walkHeight(px, pz) + 0.15;
      this.spawnRockBurst(px, py, pz, this.vfxTier >= 2 ? 3 : 2, 4.5, 4.2, 0.85);
      if (i % 2 === 0) this.spawnLeafBurst(px, py + 0.2, pz, 4, 4.5, 1.2, 0.35);
      if (this.vfxTier >= 1) this.fxGroundRing('wind', px, pz, radius * 1.2, false);
    }
    // end burst
    this.fxA.set(ex, ey, ez);
    this.impact('wind', this.fxA, { heavy: true, radius: 0.9 + radius * 0.25 });
    this.shockwave('wind', ex, ez, radius * 1.8, true);
  }

  /** Flame Whip: thick fire plume arcing overhead and sweeping down through the target. */
  fireWhip(fx: number, fy: number, fz: number, tx: number, ty: number, tz: number): void {
    const dx = tx - fx;
    const dy = ty - fy;
    const dz = tz - fz;
    const len = Math.hypot(dx, dy, dz) || 1;
    const nx = dx / len;
    const ny = dy / len;
    const nz = dz / len;
    const arc = 1.5 + Math.min(1.4, len * 0.16);
    const plumes = this.vfxTier >= 1 ? 2 : 1;
    for (let i = 0; i < plumes; i++) {
      this.ribbons.spawn(
        4, fx, fy, fz, nx, ny, nz, len, 0, 0, 1, 1, rand(0, TAU), 0,
        i === 0 ? 0.46 : 0.26, i === 0 ? 0.36 : 0.3, 0,
        FIRE_RIBBON[0], FIRE_RIBBON[1], FIRE_RIBBON[2], 0.95,
        arc * (i === 0 ? 1 : 1.15) + rand(-0.15, 0.3), rand(-0.5, 0.5),
      );
    }
    // flame particles along the arc
    const n = Math.max(1, Math.round(10 * this.particleMul));
    for (let i = 0; i < n; i++) {
      const u = (i + rand(0.1, 0.9)) / n;
      const raise = Math.sin(u * Math.PI) * arc;
      const px = fx + dx * u + randBell() * 0.15;
      const py = fy + dy * u + raise + randBell() * 0.15;
      const pz = fz + dz * u + randBell() * 0.15;
      this.flame.spawn(
        px, py, pz,
        nx * rand(1, 3) + randBell() * 0.8, rand(0.2, 1.2), nz * rand(1, 3) + randBell() * 0.8,
        FIRE_ORANGE[0], FIRE_ORANGE[1], FIRE_ORANGE[2],
        rand(0.2, 0.4), rand(0.16, 0.28), 0.05, -1.2, 1.8, rand(0, TAU), rand(-3, 3),
      );
    }
    this.fxA.set(tx, ty, tz);
    this.impact('fire', this.fxA, { heavy: false, radius: 1.05 });
    this.fxGroundRing('fire', tx, tz, 1.7, false);
  }

  /** Small churning fireball in the hand while charging a heavy fire cast. */
  fireChargeOrb(x: number, y: number, z: number, charge: number): void {
    this.bill.spawn(
      4, x, y, z, 0.28, 0.5 + charge * 0.42, 0.13,
      FIRE_RIBBON[0], FIRE_RIBBON[1], FIRE_RIBBON[2], 0.85,
      0, 0, Math.random(), 4, 0.5, 1.5,
    );
    this.ribbons.spawn(
      0, x, y - 0.18, z, 0, 1, 0, 0.36, 0.24 + charge * 0.12, 0.3 + charge * 0.16,
      0.8, 1.5, rand(0, TAU), 12, 0.09, 0.22, 0, FIRE_RIBBON[0], FIRE_RIBBON[1], FIRE_RIBBON[2], 0.9,
    );
    this.flame.spawn(
      x + randBell() * 0.15, y + randBell() * 0.15, z + randBell() * 0.15,
      randBell() * 0.6, rand(0.2, 1.2), randBell() * 0.6,
      FIRE_ORANGE[0], FIRE_ORANGE[1], FIRE_ORANGE[2],
      rand(0.18, 0.32), 0.12, 0.04, -1.2, 1.6, rand(0, TAU), rand(-3, 3),
    );
  }

  /** Hovering sun orb above the target spot. */
  fireSunHover(x: number, z: number, charge: number): void {
    const gy = walkHeight(x, z);
    const sunY = gy + 3.3 + charge * 0.6;
    this.bill.spawn(4, x, sunY, z, 0.55, 1.15 + charge * 0.35, 1.08, 2.0, 0.72, 0.24, 0.95, 0, 0, Math.random(), 4, 0.12, 0.5);
    this.bill.spawn(0, x, sunY, z, 0.55, 1.25 + charge * 0.3, 1.08, 3.2, 1.0, 0.35, 0.72, rand(0, TAU), 4.5, Math.random(), 8, 0.15, 0.35);
    this.bill.spawn(3, x, sunY, z, 1.2, 1.8 + charge * 0.45, 1.05, 2.8, 0.78, 0.22, 0.7, 0, 2.6, Math.random(), 4, 0.2, 0.45);
    this.fxGroundRing('fire', x, z, 1.6, false);
    if (this.vfxTier >= 1) this.fxGlyph('fire', x, z, 1.5, 1.0);
    // embers dropping from the sun
    const n = Math.max(1, Math.round(6 * this.particleMul));
    for (let i = 0; i < n; i++) {
      this.smokeDark.spawn(
        x + randBell() * 0.35, sunY - 0.25, z + randBell() * 0.35,
        randBell() * 0.5, rand(-0.4, 0.6), randBell() * 0.5,
        FIRE_SMOKE[0], FIRE_SMOKE[1], FIRE_SMOKE[2],
        rand(0.5, 0.8), 0.16, 0.42, -0.5, 1.2, rand(0, TAU), rand(-1, 1),
      );
      this.flame.spawn(
        x + randBell() * 0.3, sunY - 0.3, z + randBell() * 0.3,
        randBell() * 0.4, rand(-1.6, -0.4), randBell() * 0.4,
        FIRE_ORANGE[0], FIRE_ORANGE[1], FIRE_ORANGE[2],
        rand(0.3, 0.55), 0.12, 0.04, 2.2, 0.8, rand(0, TAU), rand(-2, 2),
      );
    }
  }

  /** Vertical fire column dropping from the sun onto the target spot. */
  fireColumn(x: number, z: number): void {
    const gy = walkHeight(x, z);
    const top = gy + 3.7;
    this.fxA.set(x, top, z);
    this.fxB.set(x, gy + 0.1, z);
    this.beam('fire', this.fxA, this.fxB, { heavy: true, width: 3.2, duration: 0.5 });
    const cols = this.vfxTier >= 1 ? 2 : 1;
    for (let i = 0; i < cols; i++) {
      this.ribbons.spawn(
        0, x, gy + 0.1, z, 0, 1, 0, 3.4, 0.3, 1.25 + i * 0.15,
        0.85, 1.15 + i * 0.5, rand(0, TAU), i === 0 ? 13 : -10, 0.42 - i * 0.06, 0.5, 0,
        FIRE_RIBBON[0], FIRE_RIBBON[1], FIRE_RIBBON[2], 0.95,
      );
    }
    const n = Math.max(1, Math.round((this.vfxTier >= 1 ? 14 : 6) * this.particleMul));
    for (let i = 0; i < n; i++) {
      const h = rand(0, 3.4);
      this.flame.spawn(
        x + randBell() * 0.5, gy + h, z + randBell() * 0.5,
        randBell() * 0.9, rand(-2.2, 1.8), randBell() * 0.9,
        FIRE_ORANGE[0], FIRE_ORANGE[1], FIRE_ORANGE[2],
        rand(0.22, 0.45), rand(0.2, 0.34), 0.06, -1.4, 1.5, rand(0, TAU), rand(-3, 3),
      );
    }
    this.fxGroundRing('fire', x, z, 2.4, true);
  }

  /** Massive fire detonation (hovering sun impact): double rings, huge plume, debris, embers. */
  fireExplosion(x: number, z: number, radius: number): void {
    const gy = walkHeight(x, z);
    const c = ELEMENT_VFX.fire;
    this.fxA.set(x, gy + 0.85, z);
    this.impact('fire', this.fxA, { heavy: true, radius });
    this.fxFlash('fire', x, gy + 1.1, z, radius * 0.95, true);
    if (this.vfxTier >= 1) {
      this.bill.spawn(
        0, x, gy + 1.2, z, radius * 0.8, radius * 2.7, 0.34,
        c.flash[0], c.flash[1], c.flash[2], 1,
        rand(0, TAU), 2.5, Math.random(), 10, 0.5, 1.4,
      );
      this.fxSlash('fire', x, gy + 1.2, z, radius * 0.95, rand(0, TAU), true);
      this.fxSlash('fire', x, gy + 1.2, z, radius * 0.82, rand(0, TAU), false);
      this.fxCrackle('fire', x, gy + 1.2, z, radius, 6);
      this.fxGroundRing('fire', x, z, radius * 1.35, true);
      this.fxGroundRing('fire', x, z, radius * 0.85, true);
      this.fxGlyph('fire', x, z, radius * 0.95, 1.6);
    }
    // big plume of flame + smoke + embers
    const nFlame = Math.max(1, Math.round((this.vfxTier >= 2 ? 26 : this.vfxTier >= 1 ? 16 : 8) * this.particleMul));
    for (let i = 0; i < nFlame; i++) {
      const a = rand(0, TAU);
      const r0 = rand(0, radius * 0.45);
      this.flame.spawn(
        x + Math.cos(a) * r0, gy + rand(0.2, 1.6), z + Math.sin(a) * r0,
        Math.cos(a) * rand(1, 4.5), rand(1.5, 6.5), Math.sin(a) * rand(1, 4.5),
        FIRE_ORANGE[0], FIRE_ORANGE[1], FIRE_ORANGE[2],
        rand(0.4, 0.85), rand(0.28, 0.5), 0.08, -2.2, 1.4, rand(0, TAU), rand(-3, 3),
      );
    }
    const nSmoke = Math.max(1, Math.round(10 * this.particleMul));
    for (let i = 0; i < nSmoke; i++) {
      this.spawnRadialBurst(
        this.smokeDark, x, gy + 0.8, z, radius * 0.35, 1.4, 4.0, 0.3,
        0.35, 0.85, 0.85, -0.6, 1.2, FIRE_SMOKE, rand(0.85, 1.15), 1,
      );
    }
    this.spawnRockBurst(x, gy + 0.4, z, this.vfxTier >= 1 ? 16 : 6, 10, 7.5, 1.3);
  }

  /** Spinning fire ring projectile launch (flat horizontal disc + glow). */
  fireRingLaunch(x: number, y: number, z: number, dx: number, dz: number, speed: number, life: number): void {
    const c = ELEMENT_VFX.fire;
    const vx = dx * speed;
    const vz = dz * speed;
    this.ground.spawn(
      0, x, y, z, 1.05, 1.15, life,
      c.flash[0], c.flash[1], c.flash[2], 1,
      rand(0, TAU), 11, Math.random(), 4, 1, 0.7, vx, 0, vz,
    );
    this.bill.spawn(4, x, y + 0.1, z, 0.5, 0.85, life, 2.6, 0.8, 0.2, 0.75, 0, 0, Math.random(), 4, 0.5, 1.4, vx, 0, vz);
    this.bill.spawn(3, x, y + 0.15, z, 1.1, 1.28, life, 3.0, 1.0, 0.4, 0.8, 0, 5, Math.random(), 4, 0.7, 1.4, vx, 0, vz);
  }

  /** Trail while the fire ring travels. */
  fireRingTrail(x: number, y: number, z: number, dx: number, dz: number): void {
    this.flame.spawn(
      x + randBell() * 0.35, y + randBell() * 0.2, z + randBell() * 0.35,
      -dx * rand(0.5, 2.5) + randBell() * 0.7, rand(0.3, 1.4), -dz * rand(0.5, 2.5) + randBell() * 0.7,
      FIRE_ORANGE[0], FIRE_ORANGE[1], FIRE_ORANGE[2],
      rand(0.2, 0.4), rand(0.16, 0.28), 0.05, -1.0, 1.8, rand(0, TAU), rand(-3, 3),
    );
    if (this.vfxTier >= 1) {
      this.sparks.spawn(
        x + randBell() * 0.3, y + randBell() * 0.2, z + randBell() * 0.3,
        -dx * rand(1, 4) + randBell() * 1.2, rand(0.4, 2.4), -dz * rand(1, 4) + randBell() * 1.2,
        FIRE_YELLOW[0], FIRE_YELLOW[1], FIRE_YELLOW[2],
        rand(0.18, 0.34), 0.07, 0.014, 2.5, 1.6, 0, 0,
      );
    }
  }

  /** Fire ring shatter burst on hit/wall. */
  fireRingShatter(x: number, z: number): void {
    const gy = walkHeight(x, z);
    this.fxA.set(x, gy + 0.55, z);
    this.impact('fire', this.fxA, { heavy: false, radius: 1.3 });
    this.fxSlash('fire', x, gy + 0.6, z, 1.4, rand(0, TAU), false);
    this.fxGroundRing('fire', x, z, 2.1, false);
  }

  // ------------------------------------------------------------------ water & earth signature attacks

  /** Water 1 — Water Crescent: clean crescent water slash sweeping across the caster's front. */
  waterCrescent(px: number, gy: number, pz: number, dx: number, dz: number, range: number): void {
    const r = Math.max(2.4, range * 0.82);
    const sweep = 2.15;
    const layers = this.vfxTier >= 1 ? 2 : 1;
    for (let i = 0; i < layers; i++) {
      this.ribbons.spawn(
        5, px, gy + 0.9 + i * 0.12, pz, dx, 0, dz, r * (1 - i * 0.16), 0, 0, 1, sweep, 0, 0,
        i === 0 ? 0.66 : 0.3, i === 0 ? 0.36 : 0.3, i * 0.05,
        i === 0 ? WATER_RIBBON[0] : WATER_HOT[0],
        i === 0 ? WATER_RIBBON[1] : WATER_HOT[1],
        i === 0 ? WATER_RIBBON[2] : WATER_HOT[2],
        i === 0 ? 0.95 : 0.9, 0, 1.35 - i * 0.35,
      );
    }
    const sx = -dz;
    const sz = dx;
    const n = Math.max(1, Math.round((this.vfxTier >= 1 ? 15 : 8) * this.particleMul));
    for (let i = 0; i < n; i++) {
      const th = rand(-0.5, 0.5) * sweep;
      const rr = r * rand(0.9, 1.04);
      const cx = px + dx * Math.cos(th) * rr + sx * Math.sin(th) * rr;
      const cz = pz + dz * Math.cos(th) * rr + sz * Math.sin(th) * rr;
      const cy = gy + 0.95 + Math.sin((th / sweep + 0.5) * Math.PI) * 1.2 + rand(-0.15, 0.3);
      if (i % 3 === 0) {
        this.streaks.spawn(
          cx, cy, cz,
          dx * rand(1, 3) + sx * rand(-2, 2), rand(0.2, 1.4), dz * rand(1, 3) + sz * rand(-2, 2),
          WATER_DROP[0], WATER_DROP[1], WATER_DROP[2],
          rand(0.18, 0.34), 0.11, 0.03, 4, 1.4, rand(0, TAU), rand(-4, 4),
        );
      } else {
        this.bubble.spawn(
          cx, cy, cz,
          dx * rand(0.6, 2) + sx * rand(-1, 1), rand(0.1, 1.1), dz * rand(0.6, 2) + sz * rand(-1, 1),
          WATER_CYAN[0], WATER_CYAN[1], WATER_CYAN[2],
          rand(0.2, 0.38), 0.07, 0.13, -1.0, 1.6, 0, 0,
        );
      }
    }
    const nSpray = Math.max(1, Math.round((this.vfxTier >= 1 ? 7 : 3) * this.particleMul));
    for (let i = 0; i < nSpray; i++) {
      const th = rand(-0.45, 0.45) * sweep;
      const rr = r * rand(0.88, 1);
      this.smoke.spawn(
        px + dx * Math.cos(th) * rr + sx * Math.sin(th) * rr,
        gy + 0.9 + Math.sin((th / sweep + 0.5) * Math.PI) * 1.2,
        pz + dz * Math.cos(th) * rr + sz * Math.sin(th) * rr,
        randBell() * 0.8, rand(0.2, 0.9), randBell() * 0.8,
        WATER_WHITE[0], WATER_WHITE[1], WATER_WHITE[2],
        rand(0.24, 0.42), 0.16, 0.3, -0.4, 1.8, rand(0, TAU), rand(-2, 2),
      );
    }
    this.fxSlash('water', px + dx * r * 0.72, gy + 1.15, pz + dz * r * 0.72, 1.3, Math.atan2(dx, dz), false);
    this.fxGroundRing('water', px + dx * r * 0.62, pz + dz * r * 0.62, 2.3, false);
    if (this.vfxTier >= 1) this.fxGlyph('water', px + dx * r * 0.62, pz + dz * r * 0.62, 1.7, 1.0);
  }

  /** Water orb charge: swirling sphere in the palm while holding heavy. */
  waterOrbCharge(x: number, y: number, z: number, charge: number): void {
    this.bill.spawn(
      4, x, y, z, 0.3 + charge * 0.12, 0.55 + charge * 0.42, 0.14,
      WATER_RIBBON[0], WATER_RIBBON[1], WATER_RIBBON[2], 0.9,
      0, 0, Math.random(), 4, 0.5, 1.5,
    );
    const coils = this.vfxTier >= 1 ? 2 : 1;
    for (let i = 0; i < coils; i++) {
      this.ribbons.spawn(
        0, x, y - 0.2, z, 0, 1, 0, 0.34, 0.26 + charge * 0.16, 0.34 + charge * 0.2,
        0.8, 1.65, (i / coils) * TAU + rand(-0.2, 0.2), 15, 0.09, 0.24, 0,
        WATER_RIBBON[0], WATER_RIBBON[1], WATER_RIBBON[2], 0.95,
      );
    }
    this.bubble.spawn(
      x + randBell() * 0.14, y + randBell() * 0.12, z + randBell() * 0.14,
      randBell() * 0.3, rand(0.1, 0.6), randBell() * 0.3,
      WATER_CYAN[0], WATER_CYAN[1], WATER_CYAN[2],
      rand(0.18, 0.3), 0.06, 0.1, -0.6, 1.6, 0, 0,
    );
  }

  /** Swirling water orb launch (moving vortex sphere with a trailing swirl). */
  waterOrbLaunch(x: number, y: number, z: number, dx: number, dy: number, dz: number, speed: number, life: number, charge: number): void {
    const vx = dx * speed;
    const vy = dy * speed;
    const vz = dz * speed;
    this.bill.spawn(
      4, x, y, z, 0.5, 0.88 + charge * 0.46, life,
      WATER_RIBBON[0], WATER_RIBBON[1], WATER_RIBBON[2], 0.95,
      0, 0, Math.random(), 4, 0.2, 1.2, vx, vy, vz,
    );
    this.bill.spawn(
      3, x, y, z, 0.55, 1.0 + charge * 0.42, life,
      WATER_HOT[0], WATER_HOT[1], WATER_HOT[2], 0.8,
      rand(0, TAU), 5, Math.random(), 4, 0.2, 1.2, vx, vy, vz,
    );
    const coils = this.vfxTier >= 1 ? 2 : 1;
    for (let i = 0; i < coils; i++) {
      this.ribbons.spawn(
        2, x, y, z, dx, dy, dz, 1.6 + charge * 0.5, 0.4 + charge * 0.14, 0.26, 1, 1.65,
        (i / coils) * TAU, 12, 0.17, life, 0,
        WATER_RIBBON[0], WATER_RIBBON[1], WATER_RIBBON[2], 0.9,
        0, 0, vx, vy, vz,
      );
    }
  }

  /** Trail while the swirling orb flies. */
  waterOrbTrail(x: number, y: number, z: number, dx: number, dy: number, dz: number): void {
    const back = -rand(1.2, 3.0);
    this.bubble.spawn(
      x + randBell() * 0.2, y + randBell() * 0.2, z + randBell() * 0.2,
      dx * back + randBell() * 0.7, dy * back + randBell() * 0.6, dz * back + randBell() * 0.7,
      WATER_CYAN[0], WATER_CYAN[1], WATER_CYAN[2],
      rand(0.22, 0.38), 0.1, 0.14, -0.6, 1.6, 0, 0,
    );
    if (this.vfxTier >= 1) {
      this.smoke.spawn(
        x + randBell() * 0.2, y + randBell() * 0.2, z + randBell() * 0.2,
        dx * back * 0.5 + randBell() * 0.4, randBell() * 0.4, dz * back * 0.5 + randBell() * 0.4,
        WATER_WHITE[0], WATER_WHITE[1], WATER_WHITE[2],
        rand(0.24, 0.4), 0.16, 0.32, -0.4, 1.8, rand(0, TAU), rand(-2, 2),
      );
    }
  }

  /** Water orb detonation: foamy splash dome, falling droplets and a wide ripple ring. */
  waterSplash(x: number, z: number, radius: number): void {
    const gy = walkHeight(x, z);
    this.fxA.set(x, gy + 0.55, z);
    this.impact('water', this.fxA, { heavy: true, radius });
    this.fxFlash('water', x, gy + 0.9, z, radius * 0.85, true);
    if (this.vfxTier >= 1) {
      this.bill.spawn(
        5, x, gy + 0.1, z, radius * 0.4, radius * 1.75, 0.5,
        WATER_RIBBON[0], WATER_RIBBON[1], WATER_RIBBON[2], 0.85,
        0, 0, Math.random(), 4, 0.4, 1.4,
      );
      this.fxSlash('water', x, gy + 1.1, z, radius * 0.8, rand(0, TAU), true);
      this.fxGroundRing('water', x, z, radius * 1.35, true);
      this.fxGroundRing('water', x, z, radius * 0.8, false);
      this.fxGlyph('water', x, z, radius * 0.9, 1.4);
    }
    const nFoam = Math.max(1, Math.round((this.vfxTier >= 2 ? 18 : this.vfxTier >= 1 ? 12 : 6) * this.particleMul));
    for (let i = 0; i < nFoam; i++) {
      this.spawnRadialBurst(
        this.smoke, x, gy + 0.4, z, radius * 0.25, 1.5, 4.5, 0.5,
        0.26, 0.6, 0.6, -1.6, 1.6, WATER_WHITE, rand(0.85, 1.15), 1,
      );
    }
    const nBub = Math.max(1, Math.round(8 * this.particleMul));
    for (let i = 0; i < nBub; i++) {
      this.spawnRadialBurst(
        this.bubble, x, gy + 0.35, z, radius * 0.25, 1.5, 4, 0.3,
        0.08, 0.16, 0.45, -1.2, 1.8, WATER_CYAN, rand(0.85, 1.15), 1,
      );
    }
    const nDrop = Math.max(1, Math.round((this.vfxTier >= 2 ? 22 : this.vfxTier >= 1 ? 14 : 7) * this.particleMul));
    for (let i = 0; i < nDrop; i++) {
      this.spawnRadialBurst(
        this.streaks, x, gy + 0.5, z, radius * 0.2, 3.5, 9, 0.9,
        0.12, 0.03, 0.45, 9, 1.2, i % 3 === 0 ? WATER_WHITE : WATER_DROP, rand(0.85, 1.2), 1,
      );
    }
  }

  /** Water 3 — Tidal Wave: a wide rolling wave wall that surges down the lane. */
  tidalWaveLaunch(px: number, gy: number, pz: number, dx: number, dz: number, speed: number, life: number, width: number): void {
    const vx = dx * speed;
    const vz = dz * speed;
    const crests = this.vfxTier >= 2 ? 3 : this.vfxTier >= 1 ? 2 : 1;
    for (let i = 0; i < crests; i++) {
      const lag = i * 0.55;
      const h = 1.35 + i * 0.4;
      this.ribbons.spawn(
        6, px + dx * (1.6 - lag), gy + 0.08, pz + dz * (1.6 - lag), dx, 0, dz, 0,
        width * (0.88 + i * 0.1), h, 1, 1, 0, 0, 0.72 - i * 0.12, life, i * 0.04,
        WATER_RIBBON[0], WATER_RIBBON[1], WATER_RIBBON[2], i === 0 ? 0.9 : 0.72,
        1.0 + i * 0.35, 0, vx, 0, vz,
      );
    }
    this.ground.spawn(
      0, px + dx * 1.6, gy + 0.1, pz + dz * 1.6, width * 0.72, width * 1.08, life,
      WATER_RIBBON[0], WATER_RIBBON[1], WATER_RIBBON[2], 0.85,
      rand(0, TAU), 3, Math.random(), 4, 0.85, 1.35, vx, 0, vz,
    );
    if (this.vfxTier >= 1) {
      this.bill.spawn(
        5, px + dx * 1.6, gy + 0.15, pz + dz * 1.6, width * 0.42, 2.6, life,
        WATER_RIBBON[0], WATER_RIBBON[1], WATER_RIBBON[2], 0.75,
        0, 0, Math.random(), 4, 0.4, 1.4, vx, 0, vz,
      );
    }
  }

  /** Foam, mist and droplets thrown off the advancing tidal crest. */
  tidalWaveTrail(x: number, y: number, z: number, dx: number, dz: number, width: number): void {
    const sx = -dz;
    const sz = dx;
    const n = Math.max(1, Math.round((this.vfxTier >= 1 ? 3 : 2) * this.particleMul));
    for (let i = 0; i < n; i++) {
      const lat = rand(-width, width) * 0.85;
      const px = x + sx * lat + randBell() * 0.2;
      const pz = z + sz * lat + randBell() * 0.2;
      const py = y + rand(0.2, 1.3);
      this.smoke.spawn(
        px, py, pz,
        -dx * rand(1, 3.2) + randBell() * 0.7, rand(0.4, 1.9), -dz * rand(1, 3.2) + randBell() * 0.7,
        WATER_WHITE[0], WATER_WHITE[1], WATER_WHITE[2],
        rand(0.26, 0.44), 0.18, 0.42, -0.9, 1.8, rand(0, TAU), rand(-2, 2),
      );
      if (i % 2 === 0) {
        this.bubble.spawn(
          px, py, pz,
          -dx * rand(0.6, 2.2) + randBell() * 0.6, rand(0.3, 1.6), -dz * rand(0.6, 2.2) + randBell() * 0.6,
          WATER_CYAN[0], WATER_CYAN[1], WATER_CYAN[2],
          rand(0.2, 0.36), 0.085, 0.15, -1.2, 1.6, 0, 0,
        );
      }
      if (this.vfxTier >= 2) {
        this.streaks.spawn(
          px, py + 0.2, pz,
          -dx * rand(2, 4) + sx * rand(-1.6, 1.6), rand(1, 3.4), -dz * rand(2, 4) + sz * rand(-1.6, 1.6),
          WATER_DROP[0], WATER_DROP[1], WATER_DROP[2],
          rand(0.18, 0.32), 0.1, 0.03, 8, 1.3, rand(0, TAU), rand(-4, 4),
        );
      }
    }
  }

  /** Tidal wave crash at wall / end of range. */
  tidalWaveCrash(x: number, z: number, radius: number): void {
    this.waterSplash(x, z, radius);
    const gy = walkHeight(x, z);
    if (this.vfxTier >= 1) {
      this.fxGroundRing('water', x, z, radius * 1.75, true);
      this.fxGlyph('water', x, z, radius * 1.05, 1.5);
      const n = Math.max(1, Math.round(12 * this.particleMul));
      for (let i = 0; i < n; i++) {
        this.spawnRadialBurst(
          this.smoke, x, gy + 0.5, z, radius * 0.3, 2.5, 6.5, 0.7,
          0.3, 0.7, 0.65, -1.4, 1.5, WATER_WHITE, rand(0.85, 1.15), 1,
        );
      }
    }
  }

  /** Earth 1 — Rock Ring: stomp cracks the ground and a ring of boulders orbits the caster. */
  earthRockRing(x: number, gy: number, z: number, radius: number, count: number): void {
    this.fxGroundRing('earth', x, z, radius * 1.12, true);
    if (this.vfxTier >= 1) this.fxGlyph('earth', x, z, radius * 0.85, 1.1);
    this.fxA.set(x, gy + 0.12, z);
    this.impact('earth', this.fxA, { heavy: false, radius: radius * 0.45 });
    const nDust = Math.max(1, Math.round((this.vfxTier >= 1 ? 10 : 5) * this.particleMul));
    for (let i = 0; i < nDust; i++) {
      this.spawnRadialBurst(
        this.smoke, x, gy + 0.2, z, radius * 0.3, 1.4, 4.4, 0.4,
        0.22, 0.52, 0.55, 0.8, 1.8, i % 2 ? EARTH_DUST : EARTH_OCHRE, rand(0.8, 1.15), 1,
      );
    }
    const n = Math.max(3, Math.round((this.vfxTier >= 2 ? count : this.vfxTier >= 1 ? count - 1 : 3) * Math.max(0.6, this.particleMul)));
    for (let i = 0; i < n; i++) {
      this.spawnOrbitRock(
        x, gy, z, 1.85 + (i % 3) * 0.28, (i / n) * TAU + rand(-0.2, 0.2),
        7.5 + (i % 2) * 1.6, 0.22 + (i % 3) * 0.04, 0.46, 0.9 + (i % 3) * 0.35,
      );
    }
  }

  /** Rock Ring burst: orbiting boulders blast outward with a dust cloud. */
  earthRockBurst(x: number, gy: number, z: number, radius: number): void {
    this.fxA.set(x, gy + 0.6, z);
    this.impact('earth', this.fxA, { heavy: true, radius: radius * 0.55 });
    this.fxFlash('earth', x, gy + 0.9, z, radius * 0.7, true);
    if (this.vfxTier >= 1) {
      this.fxSlash('earth', x, gy + 0.9, z, radius * 0.7, rand(0, TAU), true);
      this.fxGroundRing('earth', x, z, radius * 1.35, true);
      this.fxGlyph('earth', x, z, radius * 0.95, 1.5);
    }
    const nDust = Math.max(1, Math.round((this.vfxTier >= 2 ? 16 : this.vfxTier >= 1 ? 10 : 5) * this.particleMul));
    for (let i = 0; i < nDust; i++) {
      this.spawnRadialBurst(
        this.smoke, x, gy + 0.35, z, radius * 0.3, 1.8, 6.0, 0.5,
        0.26, 0.62, 0.7, 0.6, 1.7, i % 3 === 0 ? EARTH_OCHRE : EARTH_DUST, rand(0.8, 1.2), 1,
      );
    }
    this.spawnRockBurst(
      x, gy + 0.3, z, this.vfxTier >= 2 ? 18 : this.vfxTier >= 1 ? 12 : 5,
      9.5, 7.2, 1.35 * Math.min(1.5, radius * 0.5),
    );
  }

  /** Earth hold charge: boulders gathering into orbit around the caster. */
  earthBoulderCharge(cx: number, cy: number, cz: number, charge: number, phase: number): void {
    const n = this.vfxTier >= 1 ? 3 : 2;
    for (let i = 0; i < n; i++) {
      this.spawnOrbitRock(
        cx, cy, cz, 1.7 + i * 0.2 + charge * 0.25, phase + (i / n) * TAU,
        6.5 + charge * 3.5, 0.2 + i * 0.04 + charge * 0.06, 0.2, 1.0 + i * 0.12,
      );
    }
    if (this.vfxTier >= 1) {
      const a = rand(0, TAU);
      this.smoke.spawn(
        cx + Math.cos(a) * 0.9, cy - 0.2, cz + Math.sin(a) * 0.9,
        Math.cos(a) * 0.6, 0.4, Math.sin(a) * 0.6,
        EARTH_DUST[0], EARTH_DUST[1], EARTH_DUST[2],
        rand(0.3, 0.46), 0.16, 0.34, 0.6, 1.6, rand(0, TAU), rand(-2, 2),
      );
    }
  }

  /** Earth 2 — Boulder Launch: a clump of boulders launches forward. */
  earthBoulderLaunch(x: number, y: number, z: number, dx: number, dy: number, dz: number, speed: number, life: number): void {
    const c = ELEMENT_VFX.earth;
    const vx = dx * speed;
    const vy = dy * speed;
    const vz = dz * speed;
    this.bill.spawn(
      4, x, y, z, 0.6, 1.15, life, c.flash[0], c.flash[1], c.flash[2], 0.85,
      0, 0, Math.random(), 4, 0.2, 1.2, vx, vy, vz,
    );
    this.bill.spawn(
      3, x, y, z, 0.62, 1.1, life, c.accent[0], c.accent[1], c.accent[2], 0.55,
      0, 4, Math.random(), 4, 0.2, 1.2, vx, vy, vz,
    );
    const rocks = this.vfxTier >= 1 ? 5 : 3;
    for (let i = 0; i < rocks; i++) {
      const a = (i / rocks) * TAU;
      this.spawnRock(
        x + Math.cos(a) * 0.2, y + Math.sin(a) * 0.2, z,
        vx + Math.cos(a) * 0.7, vy + Math.sin(a) * 0.7, vz + randBell() * 0.5,
        0.28 + (i === 0 ? 0.26 : i * 0.03), life, 0,
      );
    }
  }

  /** Dust and rock chips trailing the launched boulder. */
  earthBoulderTrail(x: number, y: number, z: number, dx: number, dy: number, dz: number): void {
    const back = -rand(1.2, 3.0);
    this.smoke.spawn(
      x + randBell() * 0.25, y + randBell() * 0.2, z + randBell() * 0.25,
      dx * back + randBell() * 0.6, dy * back * 0.4 + 0.3 + randBell() * 0.4, dz * back + randBell() * 0.6,
      EARTH_DUST[0], EARTH_DUST[1], EARTH_DUST[2],
      rand(0.24, 0.42), 0.16, 0.36, 0.5, 1.8, rand(0, TAU), rand(-2, 2),
    );
    if (this.vfxTier >= 1) {
      this.sparks.spawn(
        x + randBell() * 0.2, y + randBell() * 0.2, z + randBell() * 0.2,
        dx * back * 1.4 + randBell() * 0.8, rand(0.2, 1.2), dz * back * 1.4 + randBell() * 0.8,
        EARTH_OCHRE[0], EARTH_OCHRE[1], EARTH_OCHRE[2],
        rand(0.16, 0.3), 0.07, 0.016, 3, 1.6, 0, 0,
      );
      this.spawnRock(
        x + randBell() * 0.15, y + randBell() * 0.15, z + randBell() * 0.15,
        dx * back * 1.2 + randBell() * 0.8, rand(0.2, 1.0), dz * back * 1.2 + randBell() * 0.8,
        rand(0.05, 0.09), 0.3, 9,
      );
    }
  }

  /** Boulder impact: heavy rock burst + wide dust wave. */
  earthBoulderBurst(x: number, z: number, radius: number): void {
    const gy = walkHeight(x, z);
    this.earthRockBurst(x, gy, z, radius);
    this.fxFlash('earth', x, gy + 1.3, z, radius * 0.95, true);
    if (this.vfxTier >= 1) {
      this.fxGroundRing('earth', x, z, radius * 1.8, true);
      this.fxGlyph('earth', x, z, radius * 1.05, 1.7);
      const n = Math.max(1, Math.round(8 * this.particleMul));
      for (let i = 0; i < n; i++) {
        this.spawnRadialBurst(
          this.smoke, x, gy + 0.3, z, radius * 0.35, 2.5, 7, 0.6,
          0.3, 0.7, 0.8, 0.5, 1.5, EARTH_DUST, rand(0.8, 1.15), 1,
        );
      }
    }
  }

  /** Earth 3 — Earth Spike: jagged pillar erupts under the target and rocks blast outward. */
  earthSpikeErupt(x: number, z: number, radius: number): void {
    const gy = walkHeight(x, z);
    const big = (this.vfxTier >= 1 ? 1.05 : 0.9) * radius;
    this.spawnSpike(x, gy - 0.05, z, big * 0.9, 0.72, rand(0, TAU));
    if (this.vfxTier >= 1) {
      const n = this.vfxTier >= 2 ? 5 : 3;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU + rand(-0.3, 0.3);
        const rr = radius * rand(0.3, 0.55);
        this.spawnSpike(x + Math.cos(a) * rr, gy - 0.08, z + Math.sin(a) * rr, big * rand(0.4, 0.6), 0.55 + i * 0.03, rand(0, TAU));
      }
    }
    this.fxFlash('earth', x, gy + 0.7, z, radius * 0.75, true);
    this.fxA.set(x, gy + 0.5, z);
    this.impact('earth', this.fxA, { heavy: true, radius: radius * 0.7 });
    this.fxSlash('earth', x, gy + 1.0, z, radius * 0.75, rand(0, TAU), true);
    this.fxGroundRing('earth', x, z, radius * 1.45, true);
    if (this.vfxTier >= 1) {
      this.fxGroundRing('earth', x, z, radius * 0.9, false);
      this.fxGlyph('earth', x, z, radius * 1.05, 1.8);
    }
    this.spawnRockBurst(
      x, gy + 0.3, z, this.vfxTier >= 2 ? 16 : this.vfxTier >= 1 ? 10 : 5,
      10, 7.5, 1.2 * Math.min(1.5, radius * 0.55),
    );
    const nDust = Math.max(1, Math.round((this.vfxTier >= 2 ? 18 : this.vfxTier >= 1 ? 11 : 6) * this.particleMul));
    for (let i = 0; i < nDust; i++) {
      this.spawnRadialBurst(
        this.smoke, x, gy + 0.4, z, radius * 0.35, 2.2, 7.5, 0.7,
        0.3, 0.72, 0.85, 0.4, 1.5, i % 3 === 0 ? EARTH_OCHRE : EARTH_DUST, rand(0.8, 1.2), 1,
      );
    }
    const nSpark = this.vfxTier >= 1 ? Math.round(10 * this.particleMul) : 4;
    for (let i = 0; i < nSpark; i++) {
      this.spawnRadialBurst(
        this.sparks, x, gy + 0.4, z, radius * 0.2, 4, 10, 0.5,
        0.07, 0.02, 0.35, 6, 1.8, EARTH_OCHRE, rand(0.85, 1.2), 1,
      );
    }
  }

  beam(element: ElementId, from: THREE.Vector3, to: THREE.Vector3, opts: LaserBeamOptions = {}): void {
    const heavy = opts.heavy ?? false;
    const st = BEAM_STYLE[element];
    this.tmpDir.subVectors(to, from);
    const len = this.tmpDir.length();
    if (len < 0.02) return;
    this.tmpDir.divideScalar(len);
    const slot = this.pickBeam();

    slot.from.copy(from);
    slot.to.copy(to);
    slot.dir.copy(this.tmpDir);
    slot.len = len;
    slot.side.crossVectors(slot.dir, UP);
    if (slot.side.lengthSq() < 1e-4) slot.side.set(1, 0, 0);
    slot.side.normalize();
    slot.up.crossVectors(slot.side, slot.dir).normalize();

    slot.element = element;
    slot.heavy = heavy;
    slot.width = st.width * (opts.width ?? 1) * (heavy ? 1.9 : 1);
    slot.rate = st.rate * (heavy ? 1.45 : 1) * this.particleMul;
    slot.maxLife = Math.max(0.05, opts.duration ?? (heavy ? 0.48 : 0.28));
    slot.life = slot.maxLife;
    slot.emit = 0;

    const u = slot.mat.uniforms;
    const g = ELEMENTS[element].glow;
    const bright = heavy ? 1.0 : 0.78;
    (u.uColor!.value as THREE.Color).setRGB(g[0] * bright, g[1] * bright, g[2] * bright);
    u.uScroll!.value = st.scroll;
    u.uCore!.value = st.core;
    u.uAlpha!.value = 0;

    this.tmpMid.copy(slot.from).addScaledVector(slot.dir, len * 0.5);
    slot.mesh.position.copy(this.tmpMid);
    this.tmpQ.setFromUnitVectors(UP, slot.dir);
    slot.mesh.quaternion.copy(this.tmpQ);
    slot.mesh.scale.set(slot.width, len * 0.01, slot.width);
    slot.mesh.visible = true;
    slot.active = true;

    // Muzzle flare at the cast origin (hand) + heavy energy crackle along the beam.
    this.fxFlash(element, from.x, from.y, from.z, heavy ? 0.62 : 0.42, false);
    if (heavy && this.vfxTier >= 2) {
      for (let i = 0; i < 2; i++) {
        const p = rand(0.25, 0.8);
        this.fxCrackle(element, from.x + slot.dir.x * len * p, from.y + slot.dir.y * len * p, from.z + slot.dir.z * len * p, 0.9, 1);
      }
    }

    if (element === 'earth') {
      const nRock = Math.max(1, Math.round((heavy ? 7 : 3) * this.particleMul));
      const hs = heavy ? 1.15 : 1;
      for (let i = 0; i < nRock; i++) {
        const p = rand(0.12, 0.88);
        const oa = randBell() * 0.12;
        const ob = randBell() * 0.12;
        const f = rand(3.5, 7) * hs;
        const ra = rand(-1.4, 1.4);
        const rb = rand(-1.4, 1.4);
        this.spawnRock(
          slot.from.x + slot.dir.x * len * p + (slot.side.x * oa + slot.up.x * ob),
          slot.from.y + slot.dir.y * len * p + (slot.side.y * oa + slot.up.y * ob),
          slot.from.z + slot.dir.z * len * p + (slot.side.z * oa + slot.up.z * ob),
          slot.dir.x * f + slot.side.x * ra + slot.up.x * rb,
          slot.dir.y * f + slot.side.y * ra + slot.up.y * rb,
          slot.dir.z * f + slot.side.z * ra + slot.up.z * rb,
          rand(0.055, 0.12) * hs,
          rand(0.35, 0.6),
          2.5,
        );
      }
    }
  }

  trail(element: ElementId, from: THREE.Vector3, to: THREE.Vector3, opts: LaserTrailOptions = {}): void {
    const heavy = opts.heavy ?? false;
    this.tmpMid.subVectors(to, from);
    const len = this.tmpMid.length();
    if (len < 0.02) return;
    this.tmpMid.divideScalar(len);
    const slot = this.pickTrail();
    this.tmpQ.setFromUnitVectors(UP, this.tmpMid);
    slot.mesh.position.copy(from).addScaledVector(this.tmpMid, len * 0.5);
    slot.mesh.quaternion.copy(this.tmpQ);
    const w = 0.026 * (opts.width ?? 1) * (heavy ? 1.5 : 1);
    slot.mesh.scale.set(w, len, w);
    const g = ELEMENTS[element].glow;
    slot.mat.color.setRGB(g[0] * 0.9, g[1] * 0.9, g[2] * 0.9);
    slot.maxLife = heavy ? 0.16 : 0.1;
    slot.life = slot.maxLife;
    slot.mat.opacity = 0.8;
    slot.mesh.visible = true;
    slot.active = true;

    // Motion smear slash along the dash/slide path.
    if (this.vfxTier >= 1) {
      const v = ELEMENT_VFX[element];
      const size = (heavy ? 1.5 : 0.9) * Math.max(0.8, len * 0.6);
      this.bill.spawn(
        1,
        from.x + this.tmpMid.x * len * 0.55,
        from.y + this.tmpMid.y * len * 0.55,
        from.z + this.tmpMid.z * len * 0.55,
        size * 0.5,
        size,
        heavy ? 0.22 : 0.14,
        v.accent[0], v.accent[1], v.accent[2], 0.9,
        rand(0, TAU), rand(-3, 3), Math.random(), 4, 0.4, 1.7,
      );
    }

    const n = Math.max(1, Math.round((heavy ? 4 : 2) * this.particleMul));
    const hs = heavy ? 1.2 : 1;
    for (let i = 0; i < n; i++) {
      const p = rand(0.15, 0.95);
      this.sparks.spawn(
        from.x + this.tmpMid.x * len * p + randBell() * 0.04,
        from.y + this.tmpMid.y * len * p + randBell() * 0.04,
        from.z + this.tmpMid.z * len * p + randBell() * 0.04,
        randBell() * 0.5,
        randBell() * 0.5 + 0.15,
        randBell() * 0.5,
        g[0] * 0.75,
        g[1] * 0.75,
        g[2] * 0.75,
        rand(0.12, 0.22),
        0.055 * hs,
        0.015,
        -0.4,
        1.2,
        rand(0, TAU),
        rand(-2, 2),
      );
    }
  }

  impact(element: ElementId, at: THREE.Vector3, opts: LaserImpactOptions = {}): void {
    const heavy = opts.heavy ?? false;
    const radius = opts.radius ?? 1;
    const rScale = Math.min(1.5, Math.max(0.55, radius));
    const s = (heavy ? 1.35 : 1) * rScale;
    const x = at.x;
    const y = at.y;
    const z = at.z;
    const spd = (heavy ? 1.15 : 1) * Math.min(1.4, Math.max(0.65, radius));
    const hLife = heavy ? 1.25 : 1;
    const fxS = s * (heavy ? 1.15 : 1);

    // Signature impact frame shared by all elements: star-burst flash, slash
    // arcs, crackling arcs, ground shockwave ring and (heavy) a ground glyph.
    this.fxFlash(element, x, y, z, fxS, heavy);
    const roll = rand(0, TAU);
    this.fxSlash(element, x, y, z, fxS, roll, heavy);
    if (heavy) this.fxSlash(element, x, y, z, fxS * 0.88, roll + Math.PI * 0.5, false);
    this.fxCrackle(element, x, y, z, fxS, heavy ? 4 : 1);
    this.fxGroundRing(element, x, z, (heavy ? 3.4 : 1.95) * fxS, heavy);
    if (heavy) this.fxGlyph(element, x, z, (element === 'earth' ? 2.4 : 2.0) * fxS, 1.1);

    // Element-specific silhouette accents (distinct read at a glance).
    if (element === 'wind' && this.vfxTier >= 1) {
      this.fxSlash(element, x, y, z, fxS * 0.85, roll + Math.PI / 3, false);
      this.fxSlash(element, x, y, z, fxS * 0.85, roll - Math.PI / 3, false);
    } else if (element === 'water') {
      // second, slower ripple ring for a tidal read
      this.fxGroundRing(element, x, z, (heavy ? 2.6 : 1.4) * fxS, false);
    } else if (element === 'fire' && this.vfxTier >= 2) {
      // white-hot second detonation frame
      this.bill.spawn(
        0, x, y, z, fxS * 0.4, fxS * (heavy ? 1.9 : 1.2), 0.11,
        ELEMENT_VFX.fire.hot[0], ELEMENT_VFX.fire.hot[1], ELEMENT_VFX.fire.hot[2], 0.85,
        rand(0, TAU), 0, Math.random(), 6, 0.5, 1.6,
      );
    } else if (element === 'earth' && heavy) {
      this.fxGroundRing(element, x, z, 2.1 * fxS, true);
    }

    switch (element) {
      case 'fire': {
        const nFlame = Math.max(1, Math.round((heavy ? 12 : 6) * this.particleMul));
        for (let i = 0; i < nFlame; i++) {
          this.spawnRadialBurst(
            this.flame,
            x, y, z,
            0.07 * s, 2.2 * spd, 4.8 * spd, -0.2,
            0.15 * s, 0.05 * s, 0.42, -2.0, 2.6,
            FIRE_ORANGE, rand(0.8, 1.2), hLife,
          );
          if (i % 2 === 0) {
            this.spawnRadialBurst(
              this.flame,
              x, y, z,
              0.06 * s, 1.0 * spd, 2.4 * spd, -0.1,
              0.09 * s, 0.03 * s, 0.28, -1.4, 2.4,
              FIRE_ORANGE, rand(0.65, 0.95), hLife,
            );
          }
        }
        const nSmoke = Math.max(1, Math.round((heavy ? 8 : 4) * this.particleMul));
        for (let i = 0; i < nSmoke; i++) {
          this.spawnRadialBurst(
            this.smokeDark,
            x, y, z,
            0.08 * s, 1.0 * spd, 2.2 * spd, 0.2,
            0.14 * s, 0.3 * s, 0.6, -1.0, 1.6,
            FIRE_SMOKE, rand(0.8, 1.15), hLife,
          );
        }
        const nSpark = Math.max(1, Math.round((heavy ? 8 : 4) * this.particleMul));
        for (let i = 0; i < nSpark; i++) {
          this.spawnRadialBurst(
            this.sparks,
            x, y, z,
            0.04 * s, 5 * spd, 10 * spd, 0.3,
            0.055 * s, 0.012, 0.35, 9, 2.0,
            FIRE_YELLOW, rand(0.85, 1.2), hLife,
          );
        }
        break;
      }
      case 'water': {
        const nSmoke = Math.max(1, Math.round((heavy ? 14 : 7) * this.particleMul));
        for (let i = 0; i < nSmoke; i++) {
          this.spawnRadialBurst(
            this.smoke,
            x, y, z,
            0.09 * s, 1.2 * spd, 3.0 * spd, 0.15,
            0.15 * s, 0.32 * s, 0.5, -0.5, 2.2,
            WATER_WHITE, rand(0.8, 1.15), hLife,
          );
        }
        const nBubble = Math.max(1, Math.round((heavy ? 10 : 5) * this.particleMul));
        for (let i = 0; i < nBubble; i++) {
          this.spawnRadialBurst(
            this.bubble,
            x, y, z,
            0.08 * s, 1.8 * spd, 4.0 * spd, 0.1,
            0.075 * s, 0.13 * s, 0.45, -1.4, 1.8,
            WATER_CYAN, rand(0.8, 1.2), hLife,
          );
        }
        const nDrop = Math.max(1, Math.round((heavy ? 12 : 6) * this.particleMul));
        for (let i = 0; i < nDrop; i++) {
          this.spawnRadialBurst(
            this.streaks,
            x, y, z,
            0.06 * s, 4 * spd, 8.5 * spd, -0.8,
            0.11 * s, 0.04 * s, 0.35, 11, 1.5,
            i % 3 === 0 ? WATER_WHITE : WATER_DROP, rand(0.8, 1.2), hLife,
          );
        }
        break;
      }
      case 'wind': {
        const nFog = Math.max(1, Math.round((heavy ? 16 : 8) * this.particleMul));
        for (let i = 0; i < nFog; i++) {
          this.spawnSwirlBurst(
            this.fog,
            x, y, z,
            0.12 * s, 1.2 * spd, 3.2 * spd, 0.35,
            0.14 * s, 0.32 * s, 0.4, -0.4, 2.4,
            WIND_GREEN, rand(0.8, 1.2), hLife,
          );
        }
        const nStreak = Math.max(1, Math.round((heavy ? 14 : 7) * this.particleMul));
        for (let i = 0; i < nStreak; i++) {
          this.spawnSwirlBurst(
            this.streaks,
            x, y, z,
            0.14 * s, 4 * spd, 9 * spd, 0.25,
            0.13 * s, 0.06 * s, 0.25, 0, 1.4,
            WIND_PALE, rand(0.8, 1.25), hLife,
          );
        }
        break;
      }
      case 'earth': {
        const nDust = Math.max(1, Math.round((heavy ? 12 : 6) * this.particleMul));
        for (let i = 0; i < nDust; i++) {
          this.spawnRadialBurst(
            this.smoke,
            x, y, z,
            0.10 * s, 1.2 * spd, 3.0 * spd, 0.3,
            0.15 * s, 0.32 * s, 0.65, 1.2, 2.0,
            EARTH_DUST, rand(0.75, 1.15), hLife,
          );
        }
        const nChip = Math.max(1, Math.round((heavy ? 8 : 4) * this.particleMul));
        for (let i = 0; i < nChip; i++) {
          this.spawnRadialBurst(
            this.streaks,
            x, y, z,
            0.07 * s, 3.5 * spd, 8 * spd, 0.4,
            0.11 * s, 0.04 * s, 0.35, 9, 1.6,
            EARTH_OCHRE, rand(0.8, 1.2), hLife,
          );
        }
        const nSpark = Math.max(1, Math.round((heavy ? 8 : 4) * this.particleMul));
        for (let i = 0; i < nSpark; i++) {
          this.spawnRadialBurst(
            this.sparks,
            x, y, z,
            0.05 * s, 4 * spd, 9 * spd, 0.35,
            0.05 * s, 0.012, 0.3, 10, 2.2,
            EARTH_OCHRE, rand(0.8, 1.2), hLife,
          );
        }
        const nRock = Math.max(1, Math.round((heavy ? 10 : 5) * this.particleMul));
        for (let i = 0; i < nRock; i++) {
          const a = rand(0, TAU);
          const up = rand(2.5, 6.5) * spd;
          const out = rand(3.5, 8.5) * spd;
          this.spawnRock(
            x + Math.cos(a) * rand(0, 0.18 * s),
            y + rand(-0.1, 0.2) * s,
            z + Math.sin(a) * rand(0, 0.18 * s),
            Math.cos(a) * out,
            up,
            Math.sin(a) * out,
            rand(0.10, 0.22) * s,
            rand(0.6, 1.0) * hLife,
            16,
          );
        }
        const nSpike = Math.max(1, Math.round((heavy ? 6 : 2) * this.particleMul));
        const spikeR = Math.min(1.3, Math.max(0.7, radius));
        for (let i = 0; i < nSpike; i++) {
          const a = rand(0, TAU);
          const off = i === 0 ? 0 : rand(0.25, 0.5) * spikeR;
          this.spawnSpike(
            x + Math.cos(a) * off,
            y,
            z + Math.sin(a) * off,
            (heavy ? rand(0.45, 0.65) : rand(0.28, 0.4)) * spikeR,
            (heavy ? 0.75 : 0.5) * hLife,
            rand(0, TAU),
          );
        }
        break;
      }
    }
  }

  // ------------------------------------------------------------------ lifecycle

  update(dt: number, camera?: THREE.PerspectiveCamera): void {
    this.time += dt;

    for (const l of this.layers) l.update(dt);
    this.bill.update(dt);
    this.ground.update(dt);
    if (camera) {
      this.ribbons.update(dt, camera.position.x, camera.position.y, camera.position.z);
    } else {
      this.ribbons.update(dt, 0, 1.5, 0);
    }

    for (const b of this.beams) {
      if (!b.active) continue;
      b.life -= dt;
      if (b.life <= 0) {
        b.active = false;
        b.mesh.visible = false;
        continue;
      }
      const elapsed = b.maxLife - b.life;
      const t = 1 - b.life / b.maxLife;
      const extT = Math.min(1, elapsed / 0.07);
      const ext = 1 - (1 - extT) * (1 - extT) * (1 - extT);
      const pulse = 1 + Math.sin(this.time * 55 + b.len * 3.1) * 0.12;
      b.mesh.scale.set(b.width * pulse, b.len * ext, b.width * pulse);
      const u = b.mat.uniforms;
      u.uTime!.value = this.time;
      u.uAlpha!.value = Math.min(1, elapsed / 0.04) * (1 - t * t * t) * (b.heavy ? 0.78 : 0.58);

      b.emit += dt * b.rate;
      const n = Math.min(8, Math.floor(b.emit));
      b.emit -= n;
      for (let k = 0; k < n; k++) this.emitBeam(b, ext);
    }

    for (const tr of this.trails) {
      if (!tr.active) continue;
      tr.life -= dt;
      if (tr.life <= 0) {
        tr.active = false;
        tr.mesh.visible = false;
        continue;
      }
      tr.mat.opacity = (tr.life / tr.maxLife) * 0.8;
    }

    let rockAny = false;
    for (let i = 0; i < MAX_ROCKS; i++) {
      const r = this.rocks[i]!;
      if (r.life <= 0) continue;
      r.life -= dt;
      if (r.life <= 0) {
        r.life = 0;
        this.rockMesh.setMatrixAt(i, this.tmpM4.makeScale(0, 0, 0));
        this.rockDirty = true;
        continue;
      }
      rockAny = true;
      if (r.orb === 1) {
        r.orA += r.orW * dt;
        r.x = r.orcx + Math.cos(r.orA) * r.orR;
        r.z = r.orcz + Math.sin(r.orA) * r.orR;
        r.y = r.orcy + r.orY + Math.sin(r.orA * 2.1) * 0.12;
        r.rx += r.rvx * dt;
        r.ry += r.rvy * dt;
      } else {
        r.vy -= r.grav * dt;
        r.x += r.vx * dt;
        r.y += r.vy * dt;
        r.z += r.vz * dt;
        r.rx += r.rvx * dt;
        r.ry += r.rvy * dt;
      }
      const fade = r.life < r.maxLife * 0.25 ? r.life / (r.maxLife * 0.25) : 1;
      const sc = r.size * fade;
      this.tmpPos.set(r.x, r.y, r.z);
      this.tmpEuler.set(r.rx, r.ry, r.rz);
      this.tmpQ.setFromEuler(this.tmpEuler);
      this.tmpS.setScalar(sc);
      this.tmpM4.compose(this.tmpPos, this.tmpQ, this.tmpS);
      this.rockMesh.setMatrixAt(i, this.tmpM4);
    }
    if (rockAny || this.rockDirty) {
      this.rockMesh.instanceMatrix.needsUpdate = true;
      this.rockDirty = rockAny;
    }

    let spikeAny = false;
    for (let i = 0; i < MAX_SPIKES; i++) {
      const sp = this.spikes[i]!;
      if (sp.life <= 0) continue;
      sp.life -= dt;
      if (sp.life <= 0) {
        sp.life = 0;
        this.spikeMesh.setMatrixAt(i, this.tmpM4.makeScale(0, 0, 0));
        this.spikeDirty = true;
        continue;
      }
      spikeAny = true;
      const t = 1 - sp.life / sp.maxLife;
      const grow = Math.min(1, t / 0.25);
      const shrink = sp.life < sp.maxLife * 0.3 ? sp.life / (sp.maxLife * 0.3) : 1;
      const hgt = sp.scale * 1.6 * (1 - (1 - grow) * (1 - grow) * (1 - grow)) * shrink;
      this.tmpPos.set(sp.x, sp.y + hgt * 0.5 - 0.1 * sp.scale, sp.z);
      this.tmpEuler.set(0, sp.rot, 0);
      this.tmpQ.setFromEuler(this.tmpEuler);
      this.tmpS.set(sp.scale * shrink, Math.max(0.001, hgt), sp.scale * shrink);
      this.tmpM4.compose(this.tmpPos, this.tmpQ, this.tmpS);
      this.spikeMesh.setMatrixAt(i, this.tmpM4);
    }
    if (spikeAny || this.spikeDirty) {
      this.spikeMesh.instanceMatrix.needsUpdate = true;
      this.spikeDirty = spikeAny;
    }
  }

  clear(): void {
    for (const l of this.layers) l.clear();
    this.bill.clear();
    this.ground.clear();
    this.ribbons.clear();
    for (const b of this.beams) {
      b.active = false;
      b.mesh.visible = false;
    }
    for (const t of this.trails) {
      t.active = false;
      t.mesh.visible = false;
    }
    for (let i = 0; i < MAX_ROCKS; i++) {
      this.rocks[i]!.life = 0;
      this.rockMesh.setMatrixAt(i, this.tmpM4.makeScale(0, 0, 0));
    }
    this.rockMesh.instanceMatrix.needsUpdate = true;
    this.rockDirty = false;
    for (let i = 0; i < MAX_SPIKES; i++) {
      this.spikes[i]!.life = 0;
      this.spikeMesh.setMatrixAt(i, this.tmpM4.makeScale(0, 0, 0));
    }
    this.spikeMesh.instanceMatrix.needsUpdate = true;
    this.spikeDirty = false;
  }

  dispose(): void {
    for (const l of this.layers) {
      this.scene.remove(l.points);
      l.dispose();
    }
    this.scene.remove(this.bill.mesh);
    this.bill.dispose();
    this.scene.remove(this.ground.mesh);
    this.ground.dispose();
    this.scene.remove(this.ribbons.mesh);
    this.ribbons.dispose();
    this.leafTex.dispose();
    for (const b of this.beams) {
      this.scene.remove(b.mesh);
      b.mat.dispose();
    }
    this.beamGeo.dispose();
    for (const t of this.trails) {
      this.scene.remove(t.mesh);
      t.mat.dispose();
    }
    this.trailGeo.dispose();
    this.scene.remove(this.rockMesh);
    this.scene.remove(this.spikeMesh);
    this.rockGeo.dispose();
    this.spikeGeo.dispose();
    this.rockMat.dispose();
    this.textures.bubble.dispose();
    this.textures.flame.dispose();
    this.textures.smokeDark.dispose();
    this.textures.smokeWhite.dispose();
    this.textures.stone.dispose();
    this.textures.streak.dispose();
    this.textures.windFog.dispose();
  }

  // ------------------------------------------------------------------ internals

  private pickBeam(): BeamSlot {
    for (const b of this.beams) if (!b.active) return b;
    this.beamCursor = (this.beamCursor + 1) % MAX_BEAMS;
    return this.beams[this.beamCursor]!;
  }

  private pickTrail(): TrailSlot {
    for (const t of this.trails) if (!t.active) return t;
    this.trailCursor = (this.trailCursor + 1) % MAX_TRAILS;
    return this.trails[this.trailCursor]!;
  }

  private spawnRadialBurst(
    layer: ParticleLayer,
    x: number,
    y: number,
    z: number,
    jitter: number,
    spMin: number,
    spMax: number,
    upBias: number,
    size0: number,
    size1: number,
    life: number,
    gravity: number,
    drag: number,
    color: RGB,
    k: number,
    lifeMul: number,
  ): void {
    const a = rand(0, TAU);
    const el = rand(-0.25, 0.95);
    const hor = Math.sqrt(Math.max(0, 1 - el * el));
    const sp = rand(spMin, spMax);
    layer.spawn(
      x + randBell() * jitter,
      y + randBell() * jitter,
      z + randBell() * jitter,
      Math.cos(a) * hor * sp,
      Math.abs(el) * sp + upBias,
      Math.sin(a) * hor * sp,
      color[0] * k,
      color[1] * k,
      color[2] * k,
      life * lifeMul * rand(0.75, 1.25),
      size0 * rand(0.8, 1.2),
      size1,
      gravity,
      drag,
      rand(0, TAU),
      rand(-4, 4),
    );
  }

  private spawnSwirlBurst(
    layer: ParticleLayer,
    x: number,
    y: number,
    z: number,
    jitter: number,
    spMin: number,
    spMax: number,
    upBias: number,
    size0: number,
    size1: number,
    life: number,
    gravity: number,
    drag: number,
    color: RGB,
    k: number,
    lifeMul: number,
  ): void {
    const a = rand(0, TAU);
    const sp = rand(spMin, spMax);
    const tx = -Math.sin(a);
    const tz = Math.cos(a);
    const rx = Math.cos(a);
    const rz = Math.sin(a);
    layer.spawn(
      x + rx * jitter + randBell() * jitter,
      y + randBell() * jitter,
      z + rz * jitter + randBell() * jitter,
      tx * sp + rx * sp * 0.35,
      rand(-0.4, 1.0) * sp * upBias + 0.4,
      tz * sp + rz * sp * 0.35,
      color[0] * k,
      color[1] * k,
      color[2] * k,
      life * lifeMul * rand(0.75, 1.25),
      size0 * rand(0.8, 1.2),
      size1,
      gravity,
      drag,
      rand(0, TAU),
      rand(-5, 5),
    );
  }

  private emitBeam(b: BeamSlot, ext: number): void {
    const span = ext - 0.1;
    if (span <= 0) return;
    const u = 0.1 + Math.random() * span;
    const dx = b.dir.x;
    const dy = b.dir.y;
    const dz = b.dir.z;
    const jit = 0.06 + b.width;
    const oa = randBell();
    const ob = randBell();
    const x = b.from.x + dx * b.len * u + (b.side.x * oa + b.up.x * ob) * jit;
    const y = b.from.y + dy * b.len * u + (b.side.y * oa + b.up.y * ob) * jit;
    const z = b.from.z + dz * b.len * u + (b.side.z * oa + b.up.z * ob) * jit;
    const ra = rand(-1, 1);
    const rb = rand(-1, 1);
    const rx = b.side.x * ra + b.up.x * rb;
    const ry = b.side.y * ra + b.up.y * rb;
    const rz = b.side.z * ra + b.up.z * rb;
    const hs = b.heavy ? 1.35 : 1;
    const ls = b.heavy ? 1.2 : 1;
    const k = rand(0.75, 1.25);

    switch (b.element) {
      case 'fire': {
        const r = Math.random();
        if (r < 0.55) {
          const f = rand(3, 6.5) * hs;
          const c = FIRE_ORANGE;
          this.flame.spawn(
            x, y, z,
            dx * f + rx * 0.9, dy * f + ry * 0.9 + 0.3, dz * f + rz * 0.9,
            c[0] * k, c[1] * k, c[2] * k,
            rand(0.14, 0.26) * ls, 0.14 * hs * rand(0.8, 1.2), 0.04 * hs,
            -1.6, 1.8, rand(0, TAU), rand(-3, 3),
          );
        } else if (r < 0.78) {
          const f = rand(1, 2.2) * hs;
          const c = FIRE_SMOKE;
          this.smokeDark.spawn(
            x, y, z,
            dx * f + rx * 0.6, dy * f + ry * 0.6 + 0.25, dz * f + rz * 0.6,
            c[0] * k, c[1] * k, c[2] * k,
            rand(0.3, 0.5) * ls, 0.12 * hs * rand(0.8, 1.3), 0.2 * hs,
            -0.8, 1.4, rand(0, TAU), rand(-1.5, 1.5),
          );
        } else {
          const f = rand(8, 13) * hs;
          const c = FIRE_YELLOW;
          this.sparks.spawn(
            x, y, z,
            dx * f + rx * 2.2, dy * f + ry * 2.2, dz * f + rz * 2.2,
            c[0] * k, c[1] * k, c[2] * k,
            rand(0.12, 0.24) * ls, 0.055 * hs, 0.012,
            4, 2.5, 0, 0,
          );
        }
        break;
      }
      case 'water': {
        const r = Math.random();
        if (r < 0.5) {
          const f = rand(1.6, 3) * hs;
          this.smoke.spawn(
            x, y, z,
            dx * f + rx * 0.8, dy * f + ry * 0.8 + 0.25, dz * f + rz * 0.8,
            WATER_WHITE[0] * k, WATER_WHITE[1] * k, WATER_WHITE[2] * k,
            rand(0.22, 0.4) * ls, 0.12 * hs * rand(0.8, 1.2), 0.18 * hs,
            -0.5, 2.0, rand(0, TAU), rand(-2, 2),
          );
        } else if (r < 0.78) {
          const f = rand(3.5, 6) * hs;
          const c = WATER_CYAN;
          this.bubble.spawn(
            x, y, z,
            dx * f + rx * 1.2, dy * f + ry * 1.2 + 0.15, dz * f + rz * 1.2,
            c[0] * k, c[1] * k, c[2] * k,
            rand(0.18, 0.34) * ls, 0.065 * hs * rand(0.8, 1.3), 0.10 * hs,
            -1.2, 1.6, 0, 0,
          );
        } else {
          const f = rand(6.5, 11) * hs;
          const c = WATER_DROP;
          this.streaks.spawn(
            x, y, z,
            dx * f + rx * 1.8, dy * f + ry * 1.8, dz * f + rz * 1.8,
            c[0] * k, c[1] * k, c[2] * k,
            rand(0.14, 0.26) * ls, 0.10 * hs * rand(0.8, 1.2), 0.035 * hs,
            6, 1.4, rand(0, TAU), rand(-4, 4),
          );
        }
        break;
      }
      case 'wind': {
        if (Math.random() < 0.6) {
          const f = rand(2, 4) * hs;
          const c = WIND_GREEN;
          this.fog.spawn(
            x, y, z,
            dx * f + rx * 1.4, dy * f + ry * 1.4 + 0.15, dz * f + rz * 1.4,
            c[0] * k, c[1] * k, c[2] * k,
            rand(0.22, 0.4) * ls, 0.13 * hs * rand(0.8, 1.3), 0.2 * hs,
            -0.4, 2.2, rand(0, TAU), rand(-3, 3),
          );
        } else {
          const f = rand(9, 14) * hs;
          const c = WIND_PALE;
          this.streaks.spawn(
            x, y, z,
            dx * f + rx * 2.0, dy * f + ry * 2.0, dz * f + rz * 2.0,
            c[0] * k, c[1] * k, c[2] * k,
            rand(0.12, 0.22) * ls, 0.11 * hs * rand(0.8, 1.3), 0.05 * hs,
            0, 1.0, rand(0, TAU), rand(-4, 4),
          );
        }
        break;
      }
      case 'earth': {
        const r = Math.random();
        if (r < 0.5) {
          const f = rand(1.2, 2.6) * hs;
          const c = EARTH_DUST;
          this.smoke.spawn(
            x, y, z,
            dx * f + rx * 0.8, dy * f + ry * 0.8 + 0.2, dz * f + rz * 0.8,
            c[0] * k, c[1] * k, c[2] * k,
            rand(0.26, 0.45) * ls, 0.13 * hs * rand(0.8, 1.2), 0.19 * hs,
            0.8, 1.8, rand(0, TAU), rand(-1.5, 1.5),
          );
        } else if (r < 0.78) {
          const f = rand(4, 8) * hs;
          const c = EARTH_OCHRE;
          this.streaks.spawn(
            x, y, z,
            dx * f + rx * 1.5, dy * f + ry * 1.5, dz * f + rz * 1.5,
            c[0] * k, c[1] * k, c[2] * k,
            rand(0.14, 0.24) * ls, 0.09 * hs * rand(0.8, 1.2), 0.04 * hs,
            3, 1.6, rand(0, TAU), rand(-4, 4),
          );
        } else {
          const f = rand(4, 8) * hs;
          const c = EARTH_OCHRE;
          this.sparks.spawn(
            x, y, z,
            dx * f + rx * 1.4, dy * f + ry * 1.4, dz * f + rz * 1.4,
            c[0] * k, c[1] * k, c[2] * k,
            rand(0.12, 0.22) * ls, 0.05 * hs, 0.012,
            4, 2.2, 0, 0,
          );
        }
        break;
      }
    }
  }

  private spawnRock(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    size: number,
    life: number,
    grav = 16,
  ): void {
    const r = this.rocks[this.rockCursor]!;
    this.rockCursor = (this.rockCursor + 1) % MAX_ROCKS;
    r.x = x;
    r.y = y;
    r.z = z;
    r.vx = vx;
    r.vy = vy;
    r.vz = vz;
    r.rx = rand(0, TAU);
    r.ry = rand(0, TAU);
    r.rz = rand(0, TAU);
    r.rvx = rand(-8, 8);
    r.rvy = rand(-8, 8);
    r.size = size;
    r.life = life;
    r.maxLife = life;
    r.grav = grav;
    r.orb = 0;
    this.rockDirty = true;
  }

  private spawnOrbitRock(
    cx: number,
    cy: number,
    cz: number,
    radius: number,
    angle: number,
    speed: number,
    size: number,
    life: number,
    yOff: number,
  ): void {
    const r = this.rocks[this.rockCursor]!;
    this.rockCursor = (this.rockCursor + 1) % MAX_ROCKS;
    r.x = cx + Math.cos(angle) * radius;
    r.y = cy + yOff;
    r.z = cz + Math.sin(angle) * radius;
    r.vx = 0;
    r.vy = 0;
    r.vz = 0;
    r.rx = rand(0, TAU);
    r.ry = rand(0, TAU);
    r.rz = rand(0, TAU);
    r.rvx = rand(-4, 4);
    r.rvy = rand(-4, 4);
    r.size = size;
    r.life = life;
    r.maxLife = life;
    r.grav = 0;
    r.orb = 1;
    r.orcx = cx;
    r.orcy = cy;
    r.orcz = cz;
    r.orR = radius;
    r.orA = angle;
    r.orW = speed;
    r.orY = yOff;
    this.rockDirty = true;
  }

  private spawnSpike(x: number, y: number, z: number, scale: number, life: number, rot: number): void {
    const s = this.spikes[this.spikeCursor]!;
    this.spikeCursor = (this.spikeCursor + 1) % MAX_SPIKES;
    s.x = x;
    s.y = y;
    s.z = z;
    s.scale = scale;
    s.life = life;
    s.maxLife = life;
    s.rot = rot;
    this.spikeDirty = true;
  }
}
