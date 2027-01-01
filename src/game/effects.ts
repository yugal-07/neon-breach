import * as THREE from 'three';
import { ELEMENT_VFX, type ElementId } from './constants';
import {
  ELEMENT_DEBRIS,
  hitBurstBudget,
  killBurstBudget,
  type HitWeight,
} from './hitFeedback';
import { walkHeight } from './terrain';
import { clamp, easeOutCubic, rand, randBell } from './utils';

interface ParticleOpts {
  speed?: number;
  spread?: number;
  up?: number;
  life?: number;
  size?: number;
  gravity?: number;
  drag?: number;
  dir?: THREE.Vector3;
  cone?: number;
  radius?: number;
}

const MAX_PARTICLES = 640;
const MAX_RINGS = 14;
const MAX_TRACERS = 16;
const MAX_FLASHES = 14;

// HDR linear pigments (peak 1.7–2.7) so sparks, rings and flashes clear the 1.0 bloom threshold.
const PAPER_CREAM = new THREE.Color().setRGB(1.85, 1.58, 1.12);
const INK_GOLD = new THREE.Color().setRGB(2.2, 1.05, 0.2);
const FLASH_PEAK = 2.7;
const RING_PEAK = 2.0;
const TRACER_PEAK = 2.4;
const PARTICLE_PEAK = 1.7;

/** Write `src` into `out` scaled so its brightest channel equals `peak` (hue preserved). */
function setHdrColor(out: THREE.Color, src: THREE.Color, peak: number): void {
  const m = Math.max(src.r, src.g, src.b, 1e-4);
  const s = peak / m;
  out.setRGB(src.r * s, src.g * s, src.b * s);
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Clean ring texture (tinted by material colour). */
function createEnsoTexture(): THREE.CanvasTexture {
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const c = S / 2;
  ctx.clearRect(0, 0, S, S);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.arc(c, c, 55, 0, Math.PI * 2);
  ctx.stroke();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Clean soft star-burst: bright core, smooth halo and short tapered rays (white, tinted by material colour). */
function createFlashTexture(): THREE.CanvasTexture {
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
      const core = Math.exp(-r * r * 26);
      const halo = Math.pow(1 - r, 3.2) * 0.34;
      // 4 long cardinal rays + 4 shorter diagonal rays, both tapering smoothly to zero.
      const rayA = Math.pow(Math.abs(Math.cos(ang * 2)), 26) * Math.pow(1 - r, 2.8) * 0.95;
      const rayB = Math.pow(Math.abs(Math.sin(ang * 2)), 40) * Math.pow(1 - r, 3.6) * 0.68;
      let a = 1 - Math.exp(-(core * 1.1 + halo + rayA + rayB) * 2.4);
      a *= 1 - smoothstep(0.82, 1, r);
      const i = (y * S + x) * 4;
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = Math.round(Math.min(1, Math.max(0, a)) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ------------------------------------------------------------------ pooled element hit-burst quads

const HIT_QUAD_VERT = /* glsl */ `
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

// Same visual language as laserVfx's QuadFxLayer billboard kinds (star burst,
// slash arc, crackle bolt, halo ring, soft glow) so enemy impacts match the
// campaign attacks without sharing mutable state.
const HIT_QUAD_FRAG = /* glsl */ `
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
      float d1 = length(vP - vec2(-0.10, 0.06));
      float d2 = length(vP - vec2(0.10, -0.06));
      float blade = smoothstep(0.94, 0.78, d1) * smoothstep(0.62, 0.8, d2);
      float edge = smoothstep(0.04, 0.0, abs(d1 - 0.94)) * smoothstep(0.62, 0.8, d2);
      a = blade * 0.95 + edge * 1.35;
      col = mix(vColor, vec3(1.0), edge * 0.7 + blade * 0.14);
    } else if (vKind < 2.5) {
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
      float ring = smoothstep(0.11, 0.0, abs(r - 0.82));
      float glow = smoothstep(0.3, 0.0, abs(r - 0.82)) * 0.35;
      a = ring * 1.25 + glow;
      col = mix(vColor, vec3(1.0), ring * 0.6);
    } else {
      float core = exp(-r * r * 8.0);
      a = core * 0.9 + pow(clamp(1.0 - r, 0.0, 1.0), 2.0) * 0.4;
      col = mix(vColor, vec3(1.0), core * 0.35);
    }
    if (a <= 0.003) discard;
    gl_FragColor = vec4(col, clamp(a * vAlpha, 0.0, 1.0));
  }
`;

const MAX_HIT_QUADS = 40;
const HIT_WHITE: readonly [number, number, number] = [1.7, 1.65, 1.5];

interface HitQuadSlot {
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
 * Pooled, single-draw-call billboard layer for enemy impact bursts (star
 * flashes, slash arcs, crackle bolts, halo rings and hot cores). Fixed
 * capacity; nothing allocates per hit.
 */
export class HitBurstLayer {
  readonly mesh: THREE.Mesh;
  private readonly cap: number;
  private readonly slots: HitQuadSlot[] = [];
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

  constructor(scene: THREE.Scene, cap = MAX_HIT_QUADS) {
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
      vertexShader: HIT_QUAD_VERT,
      fragmentShader: HIT_QUAD_FRAG,
    });
    this.mesh = new THREE.Mesh(this.geom, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 9;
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
        growT: 0.55,
        fadePow: 1.5,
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
    color: readonly [number, number, number],
    alpha = 1,
    rot = 0,
    spin = 0,
    seed = 0,
    seg = 4,
    growT = 0.55,
    fadePow = 1.5,
    vx = 0,
    vy = 0,
    vz = 0,
  ): void {
    let slot: HitQuadSlot | null = null;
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
    slot.r = color[0];
    slot.g = color[1];
    slot.b = color[2];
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
      const al = s.alpha * Math.pow(1 - t, s.fadePow);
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
    this.mesh.visible = any;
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

/**
 * Pooled visual effects: sparks, shockwave rings, tracers, flashes, element
 * hit bursts and spawn portals. Nothing here allocates per frame.
 */
export class Effects {
  private readonly scene: THREE.Scene;

  // particles
  private pPos: Float32Array;
  private pCol: Float32Array;
  private pSize: Float32Array;
  private pAlpha: Float32Array;
  private pVel: Float32Array;
  private pLife: Float32Array;
  private pMaxLife: Float32Array;
  private pSize0: Float32Array;
  private pSize1: Float32Array;
  private pGrav: Float32Array;
  private pDrag: Float32Array;
  private pGeom: THREE.BufferGeometry;
  private pMat: THREE.ShaderMaterial;
  private cursor = 0;
  private pDirty = false;

  // rings
  private rings: Array<{
    mesh: THREE.Mesh;
    mat: THREE.MeshBasicMaterial;
    active: boolean;
    life: number;
    maxLife: number;
    from: number;
    to: number;
    strength: number;
    vertical: boolean;
  }> = [];

  // tracers
  private tracers: Array<{
    mesh: THREE.Mesh;
    mat: THREE.MeshBasicMaterial;
    active: boolean;
    life: number;
    maxLife: number;
  }> = [];
  private up = new THREE.Vector3(0, 1, 0);
  private tmpA = new THREE.Vector3();
  private tmpB = new THREE.Vector3();
  private tmpQ = new THREE.Quaternion();

  // flashes
  private flashes: Array<{
    sprite: THREE.Sprite;
    mat: THREE.SpriteMaterial;
    active: boolean;
    life: number;
    maxLife: number;
    from: number;
    to: number;
  }> = [];

  particleScale = 1;

  // pooled element impact quads (see setVfxTier / elementHit / elementKill)
  private readonly hitBursts: HitBurstLayer;
  private vfxTier = 2;
  private readonly hitTintA = new THREE.Color();
  private readonly hitTintB = new THREE.Color();
  private readonly hitRingColor = new THREE.Color();
  private readonly hitPos = new THREE.Vector3();

  constructor(scene: THREE.Scene, glowTex: THREE.Texture) {
    this.scene = scene;

    // ---------------------------------------------------------------- particles
    this.pPos = new Float32Array(MAX_PARTICLES * 3);
    this.pCol = new Float32Array(MAX_PARTICLES * 3);
    this.pVel = new Float32Array(MAX_PARTICLES * 3);
    this.pSize = new Float32Array(MAX_PARTICLES);
    this.pAlpha = new Float32Array(MAX_PARTICLES);
    this.pLife = new Float32Array(MAX_PARTICLES);
    this.pMaxLife = new Float32Array(MAX_PARTICLES);
    this.pSize0 = new Float32Array(MAX_PARTICLES);
    this.pSize1 = new Float32Array(MAX_PARTICLES);
    this.pGrav = new Float32Array(MAX_PARTICLES);
    this.pDrag = new Float32Array(MAX_PARTICLES);
    for (let i = 0; i < MAX_PARTICLES; i++) this.pPos[i * 3 + 1] = -999;

    this.pGeom = new THREE.BufferGeometry();
    this.pGeom.setAttribute('position', new THREE.BufferAttribute(this.pPos, 3));
    this.pGeom.setAttribute('aColor', new THREE.BufferAttribute(this.pCol, 3));
    this.pGeom.setAttribute('aSize', new THREE.BufferAttribute(this.pSize, 1));
    this.pGeom.setAttribute('aAlpha', new THREE.BufferAttribute(this.pAlpha, 1));
    this.pMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uScale: { value: 800 } },
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aAlpha;
        uniform float uScale;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = aColor;
          vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * uScale / max(-mv.z, 0.25);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          // Clean soft round particle.
          vec2 c = gl_PointCoord - 0.5;
          float r = length(c);
          float a = smoothstep(0.48, 0.3, r);
          gl_FragColor = vec4(vColor, a * vAlpha);
        }
      `,
    });
    const points = new THREE.Points(this.pGeom, this.pMat);
    points.frustumCulled = false;
    points.renderOrder = 9;
    scene.add(points);

    // ---------------------------------------------------------------- rings
    const ringGeo = new THREE.RingGeometry(0.8, 1.0, 56, 1);
    const ensoTex = createEnsoTexture();
    for (let i = 0; i < MAX_RINGS; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: ensoTex,
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(ringGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 8;
      scene.add(mesh);
      this.rings.push({ mesh, mat, active: false, life: 0, maxLife: 1, from: 0, to: 1, strength: 1, vertical: false });
    }

    // ---------------------------------------------------------------- tracers
    // Tapered brush streak: wide at the muzzle, narrowing toward the target.
    const tracerGeo = new THREE.CylinderGeometry(0.35, 1, 1, 6, 1, true);
    for (let i = 0; i < MAX_TRACERS; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xc8402a,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(tracerGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 8;
      scene.add(mesh);
      this.tracers.push({ mesh, mat, active: false, life: 0, maxLife: 0.08 });
    }

    // ---------------------------------------------------------------- flashes
    const flashTex = createFlashTexture();
    for (let i = 0; i < MAX_FLASHES; i++) {
      const mat = new THREE.SpriteMaterial({
        map: flashTex,
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        depthTest: true,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      sprite.renderOrder = 8;
      scene.add(sprite);
      this.flashes.push({ sprite, mat, active: false, life: 0, maxLife: 0.2, from: 1, to: 2 });
    }

    this.hitBursts = new HitBurstLayer(scene);
  }

  /** Gate pooled hit-burst density per quality tier (0 = phone Turbo, 2 = full). */
  setVfxTier(tier: number): void {
    this.vfxTier = Math.max(0, Math.min(2, Math.round(tier)));
  }

  get activeHitBursts(): number {
    return this.hitBursts.alive;
  }

  private tintColor(out: THREE.Color, rgb: readonly [number, number, number]): THREE.Color {
    return out.setRGB(rgb[0], rgb[1], rgb[2]);
  }

  /** Height of the drawing buffer, used to keep particle sizes stable across resolutions. */
  setViewport(bufferHeight: number, fovDeg: number): void {
    const k = bufferHeight / (2 * Math.tan((fovDeg * Math.PI) / 360));
    this.pMat.uniforms.uScale!.value = k * 0.85;
  }

  // ------------------------------------------------------------------ helpers

  private spawnParticle(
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
  ): void {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % MAX_PARTICLES;
    this.pPos[i * 3] = x;
    this.pPos[i * 3 + 1] = y;
    this.pPos[i * 3 + 2] = z;
    this.pVel[i * 3] = vx;
    this.pVel[i * 3 + 1] = vy;
    this.pVel[i * 3 + 2] = vz;
    this.pCol[i * 3] = r;
    this.pCol[i * 3 + 1] = g;
    this.pCol[i * 3 + 2] = b;
    this.pLife[i] = life;
    this.pMaxLife[i] = life;
    this.pSize0[i] = size0;
    this.pSize1[i] = size1;
    this.pSize[i] = size0;
    this.pAlpha[i] = 1;
    this.pGrav[i] = gravity;
    this.pDrag[i] = drag;
    this.pDirty = true;
  }

  // ------------------------------------------------------------------ public

  burst(pos: THREE.Vector3, color: THREE.Color, count: number, opts: ParticleOpts = {}): void {
    const {
      speed = 6,
      spread = 1,
      up = 0.35,
      life = 0.5,
      size = 0.13,
      gravity = 10,
      drag = 2.4,
      dir,
      cone = 1,
      radius = 0,
    } = opts;
    const n = Math.max(1, Math.round(count * this.particleScale));
    const m = Math.max(color.r, color.g, color.b, 1e-4);
    const peak = PARTICLE_PEAK / m;
    const cr = color.r * peak;
    const cg = color.g * peak;
    const cb = color.b * peak;
    for (let i = 0; i < n; i++) {
      let dx = randBell();
      let dy = randBell();
      let dz = randBell();
      if (dir) {
        // biased cone around dir
        const sp = cone;
        dx = dir.x + randBell() * sp;
        dy = dir.y + randBell() * sp;
        dz = dir.z + randBell() * sp;
      }
      const len = Math.hypot(dx, dy, dz) || 1;
      const sp = speed * rand(0.35, 1.15);
      const ox = radius ? randBell() * radius : 0;
      const oy = radius ? randBell() * radius : 0;
      const oz = radius ? randBell() * radius : 0;
      const k = rand(0.7, 1.35);
      this.spawnParticle(
        pos.x + ox,
        pos.y + oy,
        pos.z + oz,
        (dx / len) * sp * spread + randBell() * 0.6,
        (dy / len) * sp * spread + up * speed * rand(0.2, 1.0),
        (dz / len) * sp * spread + randBell() * 0.6,
        cr * k,
        cg * k,
        cb * k,
        life * rand(0.6, 1.25),
        size * rand(0.7, 1.3),
        size * 0.15,
        gravity,
        drag,
      );
    }
  }

  /** Dark ink droplets for yokai death collapses (no HDR normalisation). */
  inkBurst(pos: THREE.Vector3, count: number, size = 0.1): void {
    const n = Math.max(1, Math.round(count * this.particleScale));
    for (let i = 0; i < n; i++) {
      const dx = randBell();
      const dy = randBell() + 0.5;
      const dz = randBell();
      const len = Math.hypot(dx, dy, dz) || 1;
      const sp = rand(2.4, 5.6);
      this.spawnParticle(
        pos.x + randBell() * 0.15,
        pos.y + randBell() * 0.15,
        pos.z + randBell() * 0.15,
        (dx / len) * sp,
        (dy / len) * sp + 1.4,
        (dz / len) * sp,
        0.022,
        0.018,
        0.016,
        rand(0.5, 0.95),
        size * rand(0.8, 1.4),
        size * 0.25,
        11,
        2.1,
      );
    }
  }

  ring(
    pos: THREE.Vector3,
    color: THREE.Color,
    opts: { from?: number; to?: number; life?: number; strength?: number; vertical?: boolean; face?: THREE.Vector3 } = {},
  ): void {
    const slot = this.rings.find((r) => !r.active) ?? this.rings[0]!;
    const { from = 0.4, to = 3.0, life = 0.42, strength = 1, vertical = false, face } = opts;
    slot.active = true;
    slot.life = life;
    slot.maxLife = life;
    slot.from = from;
    slot.to = to;
    slot.strength = strength;
    slot.vertical = vertical;
    slot.mesh.position.copy(pos);
    if (vertical) {
      slot.mesh.quaternion.identity();
      if (face) slot.mesh.lookAt(face);
    } else {
      slot.mesh.rotation.set(-Math.PI / 2, 0, rand(0, Math.PI * 2));
    }
    setHdrColor(slot.mat.color, color, RING_PEAK);
    slot.mesh.scale.setScalar(from);
    slot.mat.opacity = strength;
    slot.mesh.visible = true;
  }

  flash(pos: THREE.Vector3, color: THREE.Color, size = 1.2, life = 0.12): void {
    const slot = this.flashes.find((f) => !f.active) ?? this.flashes[0]!;
    slot.active = true;
    slot.life = life;
    slot.maxLife = life;
    slot.from = size * 0.55;
    slot.to = size;
    slot.sprite.position.copy(pos);
    setHdrColor(slot.mat.color, color, FLASH_PEAK);
    slot.mat.rotation = rand(0, Math.PI * 2);
    slot.mat.opacity = 1;
    slot.sprite.scale.setScalar(slot.from);
    slot.sprite.visible = true;
  }

  tracer(from: THREE.Vector3, to: THREE.Vector3, color: THREE.Color, width = 0.022): void {
    const slot = this.tracers.find((t) => !t.active) ?? this.tracers[0]!;
    const dir = this.tmpA.subVectors(to, from);
    const len = dir.length();
    if (len < 0.05) return;
    dir.divideScalar(len);
    this.tmpQ.setFromUnitVectors(this.up, dir);
    slot.mesh.position.copy(from).addScaledVector(dir, len * 0.5);
    slot.mesh.quaternion.copy(this.tmpQ);
    slot.mesh.scale.set(width, len, width);
    setHdrColor(slot.mat.color, color, TRACER_PEAK);
    slot.mat.opacity = 1;
    slot.life = slot.maxLife;
    slot.active = true;
    slot.mesh.visible = true;
  }

  /** Vertical portal ring + rising sparks for enemy spawns. */
  portal(pos: THREE.Vector3, color: THREE.Color, big = false): void {
    const s = big ? 1.9 : 1;
    const ringPos = this.tmpB.set(pos.x, pos.y + 0.2, pos.z);
    this.ring(ringPos, color, { from: 0.25 * s, to: 2.4 * s, life: 0.7, strength: 1.1, vertical: true, face: this.tmpA.set(0, pos.y + 0.2, 0) });
    this.ring(ringPos, color, { from: 0.1, to: 2.0 * s, life: 0.55, strength: 0.8, vertical: false });
    this.flash(this.tmpB.set(pos.x, pos.y + 1.0 * s, pos.z), color, 3.2 * s, 0.38);
    this.burst(this.tmpB, color, 22 * s, { speed: 4.2 * s, up: 1.1, life: 0.75, size: 0.13 * s, gravity: -2.5, drag: 1.8, radius: 0.35 * s });
  }

  impact(pos: THREE.Vector3, color: THREE.Color, big = false): void {
    const n = big ? 14 : 7;
    this.burst(pos, color, n, { speed: big ? 7 : 4.6, up: 0.35, life: big ? 0.55 : 0.32, size: big ? 0.16 : 0.09, gravity: 12, drag: 2.8, radius: 0.05 });
    this.flash(pos, color, big ? 1.5 : 0.62, big ? 0.14 : 0.07);
  }

  /** Enemy killed: sparks, rings and a big flash. */
  explode(pos: THREE.Vector3, size: number, color: THREE.Color, heavy = false): void {
    const s = size;
    this.flash(pos, color, 2.6 * s, heavy ? 0.34 : 0.2);
    this.burst(pos, color, 26 * s, { speed: 8.5 * s, up: 0.4, life: 0.75, size: 0.17 * s, gravity: 12, drag: 2.2, radius: 0.2 * s });
    this.burst(pos, PAPER_CREAM, 10 * s, { speed: 12 * s, up: 0.25, life: 0.42, size: 0.1 * s, gravity: 6, drag: 3.2 });
    this.ring(pos, color, { from: 0.4 * s, to: 4.6 * s, life: heavy ? 0.6 : 0.42, strength: 1.25 });
    if (heavy) {
      const floorPos = this.tmpB.set(pos.x, walkHeight(pos.x, pos.z) + 0.1, pos.z);
      this.ring(floorPos, color, { from: 0.6, to: 11, life: 0.8, strength: 1.2 });
      this.ring(floorPos, INK_GOLD, { from: 0.3, to: 6.5, life: 0.55, strength: 1.0 });
      this.burst(pos, color, 30, { speed: 13, up: 0.55, life: 1.2, size: 0.2, gravity: 9, drag: 1.7, radius: 0.6 });
    }
  }

  /** Boss ground slam shockwave on the deck. */
  shockwave(pos: THREE.Vector3, color: THREE.Color, to = 8.5): void {
    const gy = walkHeight(pos.x, pos.z);
    const floorPos = this.tmpB.set(pos.x, gy + 0.1, pos.z);
    this.ring(floorPos, color, { from: 0.5, to, life: 0.55, strength: 1.35 });
    this.ring(floorPos, INK_GOLD, { from: 0.3, to: to * 0.6, life: 0.4, strength: 1.0 });
    this.burst(this.tmpA.set(pos.x, gy + 0.25, pos.z), color, 30, { speed: 9, up: 0.75, life: 0.6, size: 0.14, gravity: 8, drag: 2.2, radius: 1.2 });
  }

  /**
   * Elemental hit feedback at the impact point: pooled star-burst flash,
   * slash/crackle arcs, halo ring and element-tinted sparks. Density follows
   * QualitySettings.vfx (phone Turbo gets a single flash plus a couple of sparks).
   */
  elementHit(
    pos: THREE.Vector3,
    element: ElementId,
    opts: { weight?: HitWeight; crit?: boolean; combo?: boolean } = {},
  ): void {
    const weight = opts.weight ?? 'light';
    const v = ELEMENT_VFX[element];
    const b = hitBurstBudget(weight, this.vfxTier, opts.crit, opts.combo);
    const s = b.sizeMul;
    const x = pos.x;
    const y = pos.y;
    const z = pos.z;
    const tier = this.vfxTier;
    const starLife = weight === 'heavy' ? 0.22 : weight === 'move' ? 0.2 : weight === 'tick' ? 0.1 : 0.15;
    for (let i = 0; i < b.stars; i++) {
      const sc = (i === 0 ? 1 : 0.62) * s;
      this.hitBursts.spawn(
        0, x, y, z, sc * 0.35, sc * 1.55, i === 0 ? starLife : starLife * 0.8,
        v.flash, i === 0 ? 1 : 0.85,
        rand(0, Math.PI * 2), rand(-1.5, 1.5), rand(0, 1), v.spikes, 0.55, 1.5,
      );
    }
    for (let i = 0; i < b.slashes; i++) {
      this.hitBursts.spawn(
        1, x, y, z, s * 0.7, s * 1.55, 0.18,
        v.accent, 1, rand(0, Math.PI * 2), rand(-4, 4), rand(0, 1), 4, 0.45, 1.7,
      );
    }
    for (let i = 0; i < b.bolts; i++) {
      this.hitBursts.spawn(
        2, x, y, z, s * 0.55, s * 1.15, rand(0.12, 0.2),
        v.hot, 1, rand(0, Math.PI * 2), rand(-2.5, 2.5), rand(0, 1), 4, 0.3, 1.2,
      );
    }
    for (let i = 0; i < b.cores; i++) {
      this.hitBursts.spawn(
        4, x, y, z, s * 0.35, s * (i === 0 ? 1.5 : 0.9), 0.16,
        v.hot, 0.9, rand(0, Math.PI * 2), 0, rand(0, 1), 4, 0.4, 1.5,
      );
    }
    for (let i = 0; i < b.rings; i++) {
      this.hitBursts.spawn(
        3, x, y, z, s * 0.5, s * (i === 0 ? 1.75 : 1.1), 0.2,
        v.accent, 0.95, rand(0, Math.PI * 2), rand(-1.5, 1.5), rand(0, 1), 4, 0.35, 1.6,
      );
    }
    if (b.sparks > 0) {
      const spark = this.tintColor(this.hitTintA, ELEMENT_DEBRIS[element].color);
      this.burst(this.hitPos.set(x, y, z), spark, b.sparks, {
        speed: (weight === 'heavy' ? 6.4 : weight === 'move' ? 5.8 : weight === 'tick' ? 2.2 : 4.4) * (tier >= 1 ? 1 : 0.85),
        up: 0.4,
        life: weight === 'tick' ? 0.22 : 0.4,
        size: (weight === 'heavy' ? 0.11 : 0.085) * s,
        gravity: 9,
        drag: 2.6,
        radius: 0.08,
      });
    }
    if (b.rings > 0 || opts.combo) {
      const gy = walkHeight(x, z) + 0.07;
      this.ring(this.hitPos.set(x, gy, z), this.tintColor(this.hitRingColor, v.accent), {
        from: 0.3 * s,
        to: (b.rings > 0 ? 2.6 : 1.8) * s,
        life: 0.34,
        strength: 0.85,
      });
    }
  }

  /** Lightweight element-tinted tick for DoT damage (burn / molten ground). */
  elementTick(pos: THREE.Vector3, element: ElementId): void {
    this.elementHit(pos, element, { weight: 'tick' });
  }

  /**
   * Kill confirmation: oversized star burst, halo and floor shock rings, a
   * white-hot core, element debris and ash/mist (embers+ash for fire, droplets
   * for water, leaves for wind, rock dust for earth) plus an ink silhouette poof.
   */
  elementKill(pos: THREE.Vector3, element: ElementId, opts: { boss?: boolean; crit?: boolean } = {}): void {
    const v = ELEMENT_VFX[element];
    const d = ELEMENT_DEBRIS[element];
    const b = killBurstBudget(this.vfxTier, opts.boss);
    const s = b.sizeMul;
    const x = pos.x;
    const y = pos.y;
    const z = pos.z;
    for (let i = 0; i < b.stars; i++) {
      const sc = s * (1 - i * 0.18);
      this.hitBursts.spawn(
        0, x, y, z, sc * 0.4, sc * 2.0, 0.26 - i * 0.03,
        i === 0 ? v.flash : v.hot, 1,
        rand(0, Math.PI * 2), rand(-1.8, 1.8), rand(0, 1), v.spikes + i * 2, 0.5, 1.5,
      );
    }
    for (let i = 0; i < b.slashes; i++) {
      this.hitBursts.spawn(
        1, x, y, z, s * 0.85, s * 2.0, 0.22,
        v.accent, 1, rand(0, Math.PI * 2), rand(-4, 4), rand(0, 1), 4, 0.45, 1.7,
      );
    }
    for (let i = 0; i < b.cores; i++) {
      this.hitBursts.spawn(
        4, x, y, z, s * 0.5, s * (i === 0 ? 2.3 : 1.3), 0.24,
        i === 0 ? HIT_WHITE : v.hot, 0.9, 0, 0, rand(0, 1), 4, 0.45, 1.4,
      );
    }
    for (let i = 0; i < b.rings; i++) {
      this.hitBursts.spawn(
        3, x, y, z, s * (i === 0 ? 0.6 : 0.35), s * (i === 0 ? 2.2 : 1.5), 0.24,
        v.accent, 0.95, rand(0, Math.PI * 2), rand(-1.5, 1.5), rand(0, 1), 4, 0.35, 1.6,
      );
    }
    // Silhouette poof: dark ink puff collapses in from a white-hot core.
    this.inkBurst(this.hitPos.set(x, y, z), b.poof, 0.14 * s);
    this.burst(this.hitPos.set(x, y, z), this.tintColor(this.hitTintA, d.color), b.debris, {
      speed: d.speed,
      up: d.up,
      life: 0.7,
      size: d.size * s,
      gravity: d.gravity,
      drag: 2.0,
      radius: 0.18 * s,
    });
    this.burst(this.hitPos.set(x, y, z), this.tintColor(this.hitTintB, d.ash), b.ash, {
      speed: d.speed * 0.5,
      up: 0.5,
      life: 0.9,
      size: d.ashSize * s,
      gravity: d.ashGravity,
      drag: 1.6,
      radius: 0.3 * s,
    });
    const gy = walkHeight(x, z) + 0.07;
    this.ring(this.hitPos.set(x, gy, z), this.tintColor(this.hitRingColor, v.accent), {
      from: 0.35 * s,
      to: b.ringRadius,
      life: 0.46,
      strength: 1.1,
    });
    if (this.vfxTier >= 2) {
      this.ring(this.hitPos.set(x, gy + 0.01, z), this.tintColor(this.hitRingColor, v.flash), {
        from: 0.25 * s,
        to: b.ringRadius * 0.62,
        life: 0.34,
        strength: 0.9,
      });
    }
    this.flash(this.hitPos.set(x, y, z), this.tintColor(this.hitRingColor, v.hot), 1.9 * s, 0.16);
  }

  clear(): void {
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.pLife[i] = 0;
      this.pAlpha[i] = 0;
      this.pPos[i * 3 + 1] = -999;
    }
    for (const r of this.rings) {
      r.active = false;
      r.mesh.visible = false;
    }
    for (const t of this.tracers) {
      t.active = false;
      t.mesh.visible = false;
    }
    for (const f of this.flashes) {
      f.active = false;
      f.sprite.visible = false;
    }
    this.hitBursts.clear();
    this.pGeom.attributes.position!.needsUpdate = true;
    this.pGeom.attributes.aAlpha!.needsUpdate = true;
    this.pGeom.attributes.aColor!.needsUpdate = true;
    this.pGeom.attributes.aSize!.needsUpdate = true;
    this.pDirty = false;
  }

  update(dt: number): void {
    // ------------------------------------------------------------ particles
    if (this.pDirty) {
      const pos = this.pPos;
      const vel = this.pVel;
      let alive = false;
      for (let i = 0; i < MAX_PARTICLES; i++) {
        if (this.pLife[i] <= 0) continue;
        this.pLife[i] -= dt;
        if (this.pLife[i] <= 0) {
          this.pAlpha[i] = 0;
          pos[i * 3 + 1] = -999;
          continue;
        }
        alive = true;
        const k = Math.exp(-this.pDrag[i] * dt);
        vel[i * 3] *= k;
        vel[i * 3 + 1] = vel[i * 3 + 1] * k - this.pGrav[i] * dt;
        vel[i * 3 + 2] *= k;
        pos[i * 3] += vel[i * 3] * dt;
        pos[i * 3 + 1] += vel[i * 3 + 1] * dt;
        pos[i * 3 + 2] += vel[i * 3 + 2] * dt;
        if (pos[i * 3 + 1] < 0.03) {
          pos[i * 3 + 1] = 0.03;
          vel[i * 3 + 1] *= -0.35;
        }
        const t = 1 - this.pLife[i] / this.pMaxLife[i];
        this.pSize[i] = this.pSize0[i] + (this.pSize1[i] - this.pSize0[i]) * t;
        const fade = 1 - t;
        this.pAlpha[i] = fade * fade * (0.65 + 0.35 * fade);
      }
      const geom = this.pGeom.attributes;
      geom.position!.needsUpdate = true;
      geom.aAlpha!.needsUpdate = true;
      geom.aColor!.needsUpdate = true;
      geom.aSize!.needsUpdate = true;
      this.pDirty = alive;
    }

    // ------------------------------------------------------------ rings
    for (const r of this.rings) {
      if (!r.active) continue;
      r.life -= dt;
      if (r.life <= 0) {
        r.active = false;
        r.mesh.visible = false;
        continue;
      }
      const t = 1 - clamp(r.life / r.maxLife, 0, 1);
      const s = r.from + (r.to - r.from) * easeOutCubic(t);
      r.mesh.scale.setScalar(s);
      r.mat.opacity = Math.pow(1 - t, 1.6) * r.strength;
    }

    // ------------------------------------------------------------ tracers
    for (const t of this.tracers) {
      if (!t.active) continue;
      t.life -= dt;
      if (t.life <= 0) {
        t.active = false;
        t.mesh.visible = false;
        continue;
      }
      t.mat.opacity = (t.life / t.maxLife) * 0.9;
    }

    // ------------------------------------------------------------ hit bursts
    this.hitBursts.update(dt);

    // ------------------------------------------------------------ flashes
    for (const f of this.flashes) {
      if (!f.active) continue;
      f.life -= dt;
      if (f.life <= 0) {
        f.active = false;
        f.sprite.visible = false;
        continue;
      }
      const t = 1 - f.life / f.maxLife;
      f.sprite.scale.setScalar(f.from + (f.to - f.from) * easeOutCubic(t));
      f.mat.opacity = Math.pow(1 - t, 1.4);
    }
  }
}
