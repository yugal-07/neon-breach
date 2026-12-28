import * as THREE from 'three';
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

// Flat Ink Night pigments in linear RGB (washi cream and gold, never HDR white).
const PAPER_CREAM = new THREE.Color().setRGB(0.88, 0.79, 0.6);
const INK_GOLD = new THREE.Color().setRGB(0.58, 0.31, 0.05);

/** Brushed ensō ring texture (white strokes + dry-brush gaps, tinted by material colour). */
function createEnsoTexture(): THREE.CanvasTexture {
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const c = S / 2;
  let seed = 0x9e3779b9;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
  ctx.clearRect(0, 0, S, S);
  ctx.strokeStyle = '#ffffff';
  ctx.lineCap = 'round';
  const segs = 48;
  const sweep = Math.PI * 2 - 0.44;
  for (let i = 0; i < segs; i++) {
    const t = i / segs;
    const a0 = -Math.PI / 2 + 0.22 + sweep * t;
    const a1 = a0 + (sweep / segs) * 1.9;
    if (t > 0.78 && Math.sin(i * 2.7) > 0.25) continue; // dry-brush tail gaps
    const w = 4.5 + 6.5 * Math.sin(Math.PI * Math.min(1, t * 1.05)) + (rnd() - 0.5) * 1.4;
    ctx.globalAlpha = 0.8 + 0.2 * Math.sin(Math.PI * t);
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.arc(c, c, 55 + (rnd() - 0.5) * 1.2, a0, a1);
    ctx.stroke();
  }
  ctx.globalAlpha = 0.5;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(c, c, 51, -Math.PI / 2, Math.PI * 0.55);
  ctx.stroke();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Ragged washi starburst used for spawn/impact/explosion flashes (tinted by material colour). */
function createFlashTexture(): THREE.CanvasTexture {
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const c = S / 2;
  ctx.clearRect(0, 0, S, S);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 + (i % 2) * 0.11;
    const len = S * (i % 2 === 0 ? 0.46 : 0.3);
    const w = S * (i % 3 === 0 ? 0.055 : 0.034);
    ctx.save();
    ctx.translate(c, c);
    ctx.rotate(a);
    const grad = ctx.createLinearGradient(0, 0, len, 0);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.6, 'rgba(255,255,255,0.75)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(S * 0.04, 0);
    ctx.lineTo(len * 0.45, -w);
    ctx.lineTo(len, 0);
    ctx.lineTo(len * 0.45, w);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  ctx.fillStyle = 'rgba(255,255,255,0.95)';
  ctx.beginPath();
  ctx.arc(c, c, S * 0.1, 0, Math.PI * 2);
  ctx.fill();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Pooled visual effects: sparks, shockwave rings, tracers, flashes and spawn portals.
 * Nothing here allocates per frame.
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
          // Irregular ink dab / petal: wobbled radius with a dry, soft edge.
          vec2 c = gl_PointCoord - 0.5;
          float ang = atan(c.y, c.x);
          float r = length(c) * (1.0 + 0.16 * sin(ang * 3.0 + 0.7) + 0.08 * sin(ang * 5.0 + 2.1));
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
        color.r * k,
        color.g * k,
        color.b * k,
        life * rand(0.6, 1.25),
        size * rand(0.7, 1.3),
        size * 0.15,
        gravity,
        drag,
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
    slot.mat.color.copy(color);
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
    slot.mat.color.copy(color);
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
    slot.mat.color.copy(color);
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
      const floorPos = this.tmpB.set(pos.x, 0.1, pos.z);
      this.ring(floorPos, color, { from: 0.6, to: 11, life: 0.8, strength: 1.2 });
      this.ring(floorPos, INK_GOLD, { from: 0.3, to: 6.5, life: 0.55, strength: 1.0 });
      this.burst(pos, color, 30, { speed: 13, up: 0.55, life: 1.2, size: 0.2, gravity: 9, drag: 1.7, radius: 0.6 });
    }
  }

  /** Boss ground slam shockwave on the deck. */
  shockwave(pos: THREE.Vector3, color: THREE.Color, to = 8.5): void {
    const floorPos = this.tmpB.set(pos.x, 0.1, pos.z);
    this.ring(floorPos, color, { from: 0.5, to, life: 0.55, strength: 1.35 });
    this.ring(floorPos, INK_GOLD, { from: 0.3, to: to * 0.6, life: 0.4, strength: 1.0 });
    this.burst(this.tmpA.set(pos.x, 0.25, pos.z), color, 30, { speed: 9, up: 0.75, life: 0.6, size: 0.14, gravity: 8, drag: 2.2, radius: 1.2 });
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
