import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createBuildings } from './buildings';
import {
  BLOCK_CENTERS,
  BLOCK_HALF,
  BUILDINGS,
  GATE_PILLAR_X,
  GATE_Z,
  isInsideVillageField,
  LAMP_POSTS,
  SIGN_POSTS,
  VILLAGE_FENCES,
  VILLAGE_FIELDS,
  VILLAGE_PINES,
  VILLAGE_SHRUBS,
} from './city';
import { createInkToonMaterial, createWashMaterial, setCelLightDir } from './cel';
import {
  DISTRICTS,
  WORLD,
  type BeaconState,
  type QualitySettings,
  type TextureTier,
} from './constants';
import { createHorizon } from './horizon';
import { createLandmarks } from './landmarks';
import { buildShrub, buildTree, villageTreeKind } from './foliage';
import { grassDensity, TERRAIN, terrainBiome, terrainHeight, terrainNormal } from './terrain';
import {
  createCreepTexture,
  createCropAtlas,
  createEmblemTexture,
  createGlowTexture,
  createGrassTexture,
  createSignTexture,
  createTerrainTextures,
  setTextureTier,
} from './textures';
import { clamp, makeRng, TAU } from './utils';

export interface World {
  update(dt: number, elapsed: number, playerPos: THREE.Vector3, pulse: number): void;
  setQuality(q: QualitySettings): void;
  setBeaconState(index: number, state: BeaconState): void;
  dispose(): void;
}

export interface WorldOptions {
  /** Boot-time texture tier; live quality switches never regenerate textures. */
  textureTier?: TextureTier;
  /** Shared soft glow sprite texture; when supplied, world does not create or dispose it. */
  glowTex?: THREE.Texture;
  /** Optional boot progress callback; fires before each yielded build stage. */
  onStage?: (label: string) => void;
}

/** Yields to the event loop without rAF so boot also completes in background tabs. */
const yieldToMain = (): Promise<void> => {
  const scheduler = (globalThis as typeof globalThis & { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (scheduler && typeof scheduler.yield === 'function') return scheduler.yield();
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
};

type RGB = [number, number, number];
/** Pigment palette in linear RGB, taken from the Ink Night swatches (sRGB hex -> linear). */
const lin = (hex: string): RGB => {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
};
const PENCIL: Record<'teal' | 'prussian' | 'ochre' | 'terracotta' | 'olive' | 'cream', RGB> = {
  teal: lin('#2F8585'),
  prussian: lin('#2C4666'),
  ochre: lin('#C8963E'),
  terracotta: lin('#C8402A'),
  olive: lin('#5E7B3D'),
  cream: lin('#F1E6CC'),
};
const WASHI = lin('#F1E6CC');
const WASHI_AGED = lin('#E2CFA9');
const SUMI = lin('#1A1714');
const VERMILION = lin('#C8402A');
const GOLD = lin('#C8963E');
const MOSS = lin('#5E7B3D');
const TEAL = lin('#2F8585');
const INDIGO = lin('#2C4666');

/** Locked "Moonlit Ink Night" palette (Moon Pagoda), shared by every district. */
const NIGHT_PALETTE = {
  top: new THREE.Color('#1B2A4A'),
  mid: new THREE.Color('#3D557F'),
  horizon: new THREE.Color('#8E9CC0'),
  paper: new THREE.Color('#F4EBCF'),
  ink: new THREE.Color('#16233E'),
  gold: new THREE.Color('#C8963E'),
  fog: new THREE.Color('#7888A8'),
  sun: new THREE.Color('#BFD0F0'),
  hemiSky: new THREE.Color('#B8C6E4'),
  hemiGround: new THREE.Color('#2C3A5A'),
  sunOffset: new THREE.Vector3(-18, 30, -26),
  sunIntensity: 1.7,
  hemiIntensity: 0.9,
  fogDensity: 0.0115,
  lanternGlow: 1.15,
} as const;

// Beacon states: locked indigo/sumi, available vermilion, active gold, cleared moss/teal.
const BEACON_COLORS: Record<BeaconState, RGB> = {
  locked: lin('#4B5563'),
  available: lin('#C8402A'),
  active: lin('#C8963E'),
  cleared: lin('#2F8585'),
};
const BEACON_INTENSITY: Record<BeaconState, number> = {
  locked: 0.72,
  available: 1.0,
  active: 1.1,
  cleared: 0.95,
};

export async function createWorld(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  opts: WorldOptions = {},
): Promise<World> {
  const textureTier: TextureTier = opts.textureTier ?? 'desktop';
  // Set before any texture generator runs so every world/enemy texture uses this tier.
  setTextureTier(textureTier);
  const rng = makeRng(20890417);
  const disposables: Array<{ dispose(): void }> = [];
  const track = <T extends { dispose(): void }>(item: T): T => {
    disposables.push(item);
    return item;
  };
  const nextStage = async (label: string): Promise<void> => {
    opts.onStage?.(label);
    await yieldToMain();
  };

  await nextStage('RAISING THE NIGHT SKY');
  // Luminous night haze: distance fades into the locked indigo wash.
  scene.fog = new THREE.FogExp2(NIGHT_PALETTE.fog.getHex(), NIGHT_PALETTE.fogDensity);
  // ------------------------------------------------------------------ sky
  const skyUniforms = {
    uTop: { value: NIGHT_PALETTE.top.clone() },
    uMid: { value: NIGHT_PALETTE.mid.clone() },
    uHorizon: { value: NIGHT_PALETTE.horizon.clone() },
    uPaper: { value: NIGHT_PALETTE.paper.clone() },
    uInk: { value: NIGHT_PALETTE.ink.clone() },
    uGold: { value: NIGHT_PALETTE.gold.clone() },
    uTime: { value: 0 },
    uCheap: { value: 0 },
  };
  const skyMat = new THREE.ShaderMaterial({
    uniforms: skyUniforms,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_Position.z = gl_Position.w; // pin to far plane
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uTop;
      uniform vec3 uMid;
      uniform vec3 uHorizon;
      uniform vec3 uPaper;
      uniform vec3 uInk;
      uniform vec3 uGold;
      uniform float uTime;
      uniform float uCheap;
      varying vec3 vDir;

      float hash21(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }
      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }
      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 4; i++) {
          v += a * vnoise(p);
          p = p * 2.03 + 3.1;
          a *= 0.5;
        }
        return v;
      }

      // Deterministic faint star layer: soft round points with gentle twinkle.
      float starLayer(vec2 uv, float density, float sizeScale) {
        vec2 g = uv * 34.0;
        vec2 id = floor(g);
        vec2 f = fract(g) - 0.5;
        float rnd = hash21(id);
        if (rnd < density) return 0.0;
        float s = (rnd - density) / max(1.0 - density, 0.001);
        vec2 off = (vec2(hash21(id + 3.7), hash21(id + 9.1)) - 0.5) * 0.52;
        float size = mix(0.032, 0.082, s) * sizeScale;
        float d = length(f - off);
        float core = 1.0 - smoothstep(0.0, size, d);
        float twinkle = 0.72 + 0.28 * sin(uTime * (1.1 + s * 2.3) + rnd * 41.3);
        return core * twinkle * (0.30 + 0.55 * s);
      }

      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;

        // Smooth indigo zenith down to a pale moonlit horizon, no terrace banding.
        float t = clamp(h * 1.35 + 0.12, 0.0, 1.0);
        vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.42, t));
        col = mix(col, uTop, smoothstep(0.32, 0.92, t));

        // Moon setup early so stars and clouds fade around it.
        vec3 moonDir = normalize(vec3(-0.4, 0.34, -0.85));
        float ang = acos(clamp(dot(d, moonDir), -1.0, 1.0));

        // Deterministic faint stars in the upper sky, fading near the horizon and moon.
        vec2 starUv = vec2(atan(d.z, d.x) / 3.14159265, asin(clamp(d.y, -1.0, 1.0)) / 1.5707963);
        float starMask = smoothstep(0.06, 0.30, h) * smoothstep(0.12, 0.34, ang);
        float stars = starLayer(starUv, 0.84, 1.0);
        if (uCheap < 0.5) stars += starLayer(starUv + vec2(0.37, 0.61), 0.94, 1.35) * 0.85;
        col += mix(uPaper, vec3(0.86, 0.92, 1.0), 0.45) * stars * starMask * 0.85;

        // Layered soft moonlit cloud bands near the horizon (smooth fbm, no outlines).
        vec2 cp = d.xz / max(d.y + 0.38, 0.12);
        vec2 drift = vec2(uTime * 0.0065, uTime * 0.0022);
        float cloud;
        if (uCheap < 0.5) {
          float c1 = fbm(cp * 0.9 + drift + vec2(1.7, 0.3));
          float c2 = fbm(cp * 1.9 - drift * 1.5 + vec2(5.1, 2.4));
          float c3 = fbm(cp * 3.6 + drift * 0.8 + vec2(8.3, 6.1));
          cloud = c1 * 0.55 + c2 * 0.30 + c3 * 0.15;
        } else {
          // Cheap tier: two single-octave noise lookups instead of 12 fbm octaves.
          cloud =
            vnoise(cp * 0.9 + drift + vec2(1.7, 0.3)) * 0.66 +
            vnoise(cp * 1.9 - drift * 1.5 + vec2(5.1, 2.4)) * 0.28;
        }
        float lowBand = smoothstep(0.015, 0.12, h) * (1.0 - smoothstep(0.24, 0.42, h));
        float highBand = smoothstep(0.16, 0.30, h) * (1.0 - smoothstep(0.48, 0.72, h));
        float covLow = smoothstep(0.44, 0.66, cloud) * lowBand;
        float covHigh = smoothstep(0.56, 0.74, cloud) * highBand;
        vec3 cloudShade = mix(uMid, uHorizon, 0.55);
        vec3 cloudLight = mix(uHorizon, uPaper, 0.52);
        vec3 cloudCol = mix(cloudShade, cloudLight, smoothstep(0.46, 0.74, cloud));
        col = mix(col, cloudCol, covLow * 0.72);
        col = mix(col, mix(cloudCol, uMid, 0.35), covHigh * 0.45);

        // Large pale moon: stacked soft halo washes, thin gold ring, subtle maria, HDR core.
        float haloWide = 1.0 - smoothstep(0.12, 0.42, ang);
        float haloMid = 1.0 - smoothstep(0.09, 0.26, ang);
        float haloCore = 1.0 - smoothstep(0.075, 0.15, ang);
        col += uHorizon * (haloWide * haloWide * 0.24 + haloMid * haloMid * 0.30);
        col += mix(uHorizon, uPaper, 0.6) * haloCore * haloCore * 0.34;

        float ring = smoothstep(0.104, 0.110, ang) * (1.0 - smoothstep(0.116, 0.122, ang));
        col = mix(col, uGold * 1.55, ring * 0.8);

        float disc = 1.0 - smoothstep(0.094, 0.101, ang);
        float maria = uCheap < 0.5 ? fbm(d.xy * 17.0 + 4.0) : 0.55;
        float mariaShade = mix(0.86, 1.0, smoothstep(0.40, 0.66, maria));
        vec3 moonCol = uPaper * (1.7 * mariaShade);
        moonCol += uPaper * 0.22 * (1.0 - smoothstep(0.0, 0.06, ang));
        col = mix(col, moonCol, disc);

        // Below horizon: paper field.
        col = mix(uHorizon, col, smoothstep(-0.12, 0.02, h));

        gl_FragColor = vec4(max(col, 0.0), 1.0);
      }
    `,
  });
  const sky = new THREE.Mesh(track(new THREE.SphereGeometry(480, 40, 24)), track(skyMat));
  sky.renderOrder = -10;
  sky.frustumCulled = false;
  scene.add(sky);

  // Shared soft glow sprite texture for beacon halos; reuse the supplied one when present.
  const glowTex = opts.glowTex ?? createGlowTexture();
  if (!opts.glowTex) disposables.push(glowTex);

  // ------------------------------------------------------------------ lights
  const hemi = new THREE.HemisphereLight(
    NIGHT_PALETTE.hemiSky.getHex(),
    NIGHT_PALETTE.hemiGround.getHex(),
    NIGHT_PALETTE.hemiIntensity,
  );
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(NIGHT_PALETTE.sun.getHex(), NIGHT_PALETTE.sunIntensity);
  sun.position.copy(NIGHT_PALETTE.sunOffset);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = -42;
  sun.shadow.camera.right = 42;
  sun.shadow.camera.top = 42;
  sun.shadow.camera.bottom = -42;
  sun.shadow.camera.near = 2;
  sun.shadow.camera.far = 150;
  sun.shadow.bias = -0.0008;
  sun.shadow.normalBias = 0.14;
  scene.add(sun);
  scene.add(sun.target);

  const centerLight = new THREE.PointLight(0x2f8585, 12, 32, 1.8);
  centerLight.position.set(0, 7.5, 0);
  scene.add(centerLight);
  const plazaLight = new THREE.PointLight(0xc8402a, 12, 28, 1.8);
  plazaLight.position.set(17, 8, 17);
  scene.add(plazaLight);

  // ------------------------------------------------------------------ layered mountains + horizon village
  const horizon = createHorizon(scene);
  setCelLightDir(NIGHT_PALETTE.sunOffset.x, NIGHT_PALETTE.sunOffset.y, NIGHT_PALETTE.sunOffset.z);
  horizon.setPalette(NIGHT_PALETTE.ink, NIGHT_PALETTE.horizon, NIGHT_PALETTE.gold);

  // ------------------------------------------------------------------ uneven terrain mesh + apron
  await nextStage('BREAKING GROUND');
  const terrainTex = createTerrainTextures();
  disposables.push(terrainTex);
  const terrainMat = track(createInkToonMaterial({ map: terrainTex }));
  {
    const seg = textureTier === 'phone' ? 56 : 92;
    const half = WORLD.HALF;
    const geo = track(new THREE.PlaneGeometry(half * 2, half * 2, seg, seg));
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      pos.setY(i, terrainHeight(x, z));
      const b = terrainBiome(x, z);
      colors[i * 3] = 0.86 + b.earth * 0.12 + b.stone * 0.1;
      colors[i * 3 + 1] = 0.9 + b.grass * 0.08 + b.stone * 0.04;
      colors[i * 3 + 2] = 0.82 + b.stone * 0.14 + b.earth * 0.02;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    const floor = new THREE.Mesh(geo, terrainMat);
    floor.receiveShadow = true;
    scene.add(floor);

    // Outer apron: radial skirt from the square boundary out to r = 260.
    const around = textureTier === 'phone' ? 64 : 128;
    const rings = textureTier === 'phone' ? 12 : 22;
    const apos: number[] = [];
    const acol: number[] = [];
    const auv: number[] = [];
    const aidx: number[] = [];
    for (let r = 0; r <= rings; r++) {
      const t = r / rings;
      for (let a = 0; a <= around; a++) {
        const ang = (a / around) * TAU;
        const sx = Math.sin(ang);
        const cz = Math.cos(ang);
        const inner = WORLD.HALF / Math.max(Math.abs(sx), Math.abs(cz));
        const rad = r === 0 ? inner : inner + (TERRAIN.APRON - inner) * t * t;
        const x = sx * rad;
        const z = cz * rad;
        const y = terrainHeight(x, z) - (r === 0 ? 0.04 : 0);
        apos.push(x, y, z);
        auv.push(x * 0.08, z * 0.08);
        const far = clamp((rad - WORLD.HALF) / 140, 0, 1);
        const b = terrainBiome(x, z);
        const gcol = 0.3 + b.grass * 0.16;
        acol.push(gcol * (1 - far * 0.3) + 0.13 * far, gcol * 1.12 * (1 - far * 0.25) + 0.12 * far, gcol * 0.58 + 0.18 * far);
      }
    }
    const stride = around + 1;
    for (let r = 0; r < rings; r++) {
      for (let a = 0; a < around; a++) {
        const i0 = r * stride + a;
        const i1 = i0 + 1;
        const i2 = i0 + stride;
        const i3 = i2 + 1;
        aidx.push(i0, i2, i1, i1, i2, i3);
      }
    }
    const ag = new THREE.BufferGeometry();
    ag.setAttribute('position', new THREE.Float32BufferAttribute(apos, 3));
    ag.setAttribute('color', new THREE.Float32BufferAttribute(acol, 3));
    ag.setAttribute('uv', new THREE.Float32BufferAttribute(auv, 2));
    ag.setIndex(aidx);
    ag.computeVertexNormals();
    const apron = new THREE.Mesh(track(ag), track(createInkToonMaterial({ vertexColors: true })));
    apron.receiveShadow = true;
    scene.add(apron);
  }

  // ------------------------------------------------------------------ terrain-conforming ground decals
  {
    const tex = createEmblemTexture();
    disposables.push(tex);
    const mat = track(
      new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    );
    const eg = new THREE.PlaneGeometry(11.4, 11.4, 10, 10);
    eg.rotateX(-Math.PI / 2);
    const ep = eg.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < ep.count; i++) {
      const x = ep.getX(i);
      const z = ep.getZ(i);
      ep.setY(i, terrainHeight(x, z) + 0.04);
    }
    eg.computeVertexNormals();
    const emblem = new THREE.Mesh(track(eg), mat);
    emblem.renderOrder = 3;
    scene.add(emblem);

    const creepTex = createCreepTexture();
    disposables.push(creepTex);
    const creepMat = track(
      new THREE.MeshBasicMaterial({
        map: creepTex,
        transparent: true,
        opacity: 0.88,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    );
    const decalRng = makeRng(0xdecaf00d);
    const blocks: Array<[number, number]> = [];
    for (const zc of BLOCK_CENTERS) for (const xc of BLOCK_CENTERS) blocks.push([xc, zc]);
    for (let i = blocks.length - 1; i > 0; i--) {
      const j = Math.floor(decalRng() * (i + 1));
      [blocks[i], blocks[j]] = [blocks[j]!, blocks[i]!];
    }
    const decalGeos: THREE.BufferGeometry[] = [];
    const placeDecal = (xc: number, zc: number, corner: number): void => {
      const sx = corner % 2 === 0 ? -1 : 1;
      const sz = corner < 2 ? -1 : 1;
      const size = 2.4 + decalRng() * 1.8;
      const size2 = size * (0.82 + decalRng() * 0.36);
      const x = xc + sx * (BLOCK_HALF + 0.5 + decalRng() * 1.4);
      const z = zc + sz * (BLOCK_HALF + 0.5 + decalRng() * 1.4);
      const rot = decalRng() * TAU;
      const g = new THREE.PlaneGeometry(1, 1, 4, 4);
      g.rotateX(-Math.PI / 2);
      g.scale(size, 1, size2);
      g.rotateY(rot);
      g.translate(x, 0, z);
      const gp = g.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < gp.count; i++) {
        gp.setY(i, terrainHeight(gp.getX(i), gp.getZ(i)) + 0.045);
      }
      g.computeVertexNormals();
      decalGeos.push(g);
    };
    blocks.forEach(([xc, zc], bi) => {
      const c1 = Math.floor(decalRng() * 4);
      placeDecal(xc, zc, c1);
      if (bi < 8) placeDecal(xc, zc, (c1 + 1 + Math.floor(decalRng() * 3)) % 4);
    });
    if (decalGeos.length) {
      const mergedDecals = mergeGeometries(decalGeos, false);
      for (const g of decalGeos) g.dispose();
      if (mergedDecals) {
        disposables.push(mergedDecals);
        const mesh = new THREE.Mesh(mergedDecals, creepMat);
        mesh.renderOrder = 1;
        scene.add(mesh);
      }
    }
  }

  // ------------------------------------------------------------------ 3D grass tufts (alpha-cutout crossed blade quads)
  await nextStage('SCATTERING GRASS');
  const grassChunks: Array<{ mesh: THREE.InstancedMesh; total: number }> = [];
  {
    const grassTex = createGrassTexture();
    disposables.push(grassTex);
    const grassMat = track(createInkToonMaterial({ map: grassTex, side: THREE.DoubleSide }));
    grassMat.alphaTest = 0.42;
    // Crossed-quad tuft: three planes at 60 degrees, base at y = 0.
    const tuftPos: number[] = [];
    const tuftNor: number[] = [];
    const tuftUv: number[] = [];
    const tuftIdx: number[] = [];
    const planes = 3;
    const tw = 0.52;
    const th = 0.44;
    for (let p = 0; p < planes; p++) {
      const a = (p / planes) * Math.PI;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const base = p * 4;
      const corners: Array<[number, number]> = [
        [-tw / 2, 0],
        [tw / 2, 0],
        [-tw / 2, th],
        [tw / 2, th],
      ];
      for (const [cx2, cy2] of corners) {
        tuftPos.push(cx2 * ca, cy2, cx2 * sa);
        tuftNor.push(-sa * 0.3, 0.9, ca * 0.3);
        tuftUv.push(cx2 / tw + 0.5, cy2 / th);
      }
      tuftIdx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }
    const tuftGeo = new THREE.BufferGeometry();
    tuftGeo.setAttribute('position', new THREE.Float32BufferAttribute(tuftPos, 3));
    tuftGeo.setAttribute('normal', new THREE.Float32BufferAttribute(tuftNor, 3));
    tuftGeo.setAttribute('uv', new THREE.Float32BufferAttribute(tuftUv, 2));
    tuftGeo.setIndex(tuftIdx);
    tuftGeo.normalizeNormals();
    track(tuftGeo);

    const grassRng = makeRng(0x9a55c0de);
    const tufts: Array<{ x: number; y: number; z: number; rot: number; s: number; sy: number; shade: number }> = [];
    const TARGET = 4000;
    const half = WORLD.HALF - 2;
    for (let tries = 0; tries < TARGET * 22 && tufts.length < TARGET; tries++) {
      const x = (grassRng() - 0.5) * half * 2;
      const z = (grassRng() - 0.5) * half * 2;
      if (terrainBiome(x, z).grass < 0.58) continue;
      // Keep grass out of farm beds and their edges.
      if (isInsideVillageField(x, z, 0.25)) continue;
      // Keep tufts out of buildings, the canal and the bridge deck.
      let blocked = false;
      for (const b of BUILDINGS) {
        if (x > b.x - b.w / 2 - 0.5 && x < b.x + b.w / 2 + 0.5 && z > b.z - b.d / 2 - 0.5 && z < b.z + b.d / 2 + 0.5) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      if (x > -28.6 && x < -5.4 && z > 21.2 && z < 28.8) continue;
      if (z > 20.5 && z < 26.2 && x > -20.2 && x < -13.8) continue;
      // Uneven meadow: accept with a probability driven by local grass density so dense clumps
      // fill in and sparse/bald patches stay nearly bare. Tufts also grow taller in lush spots.
      const dens = grassDensity(x, z);
      if (grassRng() > 0.05 + dens * 0.95) continue;
      tufts.push({
        x,
        y: terrainHeight(x, z) - 0.02,
        z,
        rot: grassRng() * TAU,
        s: (0.55 + dens * 0.72) * (0.78 + grassRng() * 0.45),
        sy: (0.55 + dens * 0.82) * (0.82 + grassRng() * 0.42),
        shade: (0.62 + dens * 0.36) * (0.9 + grassRng() * 0.2),
      });
    }
    if (tufts.length) {
      // Spatial cells with real bounds so off-screen grass is frustum-culled; quality
      // switching lowers each cell's instance count without touching desktop layout.
      const CHUNKS = 4;
      const cell = (half * 2) / CHUNKS;
      const buckets: Array<typeof tufts> = Array.from({ length: CHUNKS * CHUNKS }, () => []);
      for (const tf of tufts) {
        const cx = Math.min(CHUNKS - 1, Math.max(0, Math.floor((tf.x + half) / cell)));
        const cz = Math.min(CHUNKS - 1, Math.max(0, Math.floor((tf.z + half) / cell)));
        buckets[cz * CHUNKS + cx]!.push(tf);
      }
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const up = new THREE.Vector3(0, 1, 0);
      const p = new THREE.Vector3();
      const scl = new THREE.Vector3();
      const tint = new THREE.Color();
      for (const bucket of buckets) {
        if (!bucket.length) continue;
        const mesh = new THREE.InstancedMesh(tuftGeo, grassMat, bucket.length);
        for (let i = 0; i < bucket.length; i++) {
          const tf = bucket[i]!;
          p.set(tf.x, tf.y, tf.z);
          q.setFromAxisAngle(up, tf.rot);
          scl.set(tf.s, tf.sy, tf.s);
          m.compose(p, q, scl);
          mesh.setMatrixAt(i, m);
          // Night-cooled variation: slightly darker with a little green bias.
          tint.setRGB(tf.shade * 0.92, tf.shade, tf.shade * 0.88);
          mesh.setColorAt(i, tint);
        }
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.computeBoundingSphere();
        mesh.frustumCulled = true;
        mesh.receiveShadow = true;
        mesh.castShadow = false;
        scene.add(mesh);
        disposables.push(mesh);
        grassChunks.push({ mesh, total: bucket.length });
      }
    }
  }

  // ------------------------------------------------------------------ buildings + landmarks
  await nextStage('BUILDING THE CITY');
  const buildings = await createBuildings(scene);
  await nextStage('CARVING LANDMARKS');
  const landmarks = await createLandmarks(scene);

  // ------------------------------------------------------------------ stone street lanterns, gates, cartouches
  await nextStage('HANGING LANTERNS');
  const lampGlowQuads: THREE.BufferGeometry[] = [];
  const addGlowQuad = (x: number, z: number, size: number): void => {
    const g = new THREE.PlaneGeometry(size, size);
    g.rotateX(-Math.PI / 2);
    g.translate(x, terrainHeight(x, z) + 0.05, z);
    lampGlowQuads.push(g);
  };
  const paintGeo = (g: THREE.BufferGeometry, c: RGB): THREE.BufferGeometry => {
    const pa = g.attributes.position!;
    const arr = new Float32Array(pa.count * 3);
    for (let i = 0; i < pa.count; i++) {
      arr[i * 3] = c[0];
      arr[i * 3 + 1] = c[1];
      arr[i * 3 + 2] = c[2];
    }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  };
  {
    const stoneMat = track(createInkToonMaterial({ color: 0x8f8268 }));
    const lampParts: THREE.BufferGeometry[] = [];
    const addLampPart = (g: THREE.BufferGeometry, y: number, ry = 0) => {
      if (ry) g.rotateY(ry);
      g.translate(0, y, 0);
      lampParts.push(g);
    };
    addLampPart(new THREE.CylinderGeometry(0.42, 0.54, 0.28, 8), 0.14);
    addLampPart(new THREE.CylinderGeometry(0.14, 0.19, 0.85, 8), 0.7);
    addLampPart(new THREE.BoxGeometry(0.58, 0.1, 0.58), 1.17);
    // Cap slab bridging the lit chamber (top 1.67) to the roof cone base (1.75).
    addLampPart(new THREE.BoxGeometry(0.58, 0.08, 0.58), 1.71);
    addLampPart(new THREE.ConeGeometry(0.58, 0.42, 4), 1.96, Math.PI / 4);
    addLampPart(new THREE.SphereGeometry(0.1, 8, 6), 2.24);
    const lampGeo = track(mergeGeometries(lampParts, false)!);
    for (const g of lampParts) g.dispose();
    const chamberGeo = track(new THREE.BoxGeometry(0.36, 0.44, 0.36));
    chamberGeo.translate(0, 1.45, 0);
    // HDR warm paper chamber so the bloom pass lifts every street lamp.
    const chamberMat = track(new THREE.MeshBasicMaterial({ color: 0xffd98a, fog: true }));
    chamberMat.color.setRGB(2.3, 1.38, 0.52);
    const lampCount = LAMP_POSTS.length;
    const bodies = new THREE.InstancedMesh(lampGeo, stoneMat, lampCount);
    const chambers = new THREE.InstancedMesh(chamberGeo, chamberMat, lampCount);
    const lampM = new THREE.Matrix4();
    const lampQ = new THREE.Quaternion();
    const lampUp = new THREE.Vector3(0, 1, 0);
    const lampP = new THREE.Vector3();
    const lampS = new THREE.Vector3(1, 1, 1);
    LAMP_POSTS.forEach((lamp, i) => {
      const gy = terrainHeight(lamp.x, lamp.z);
      lampP.set(lamp.x, gy, lamp.z);
      lampQ.setFromAxisAngle(lampUp, lamp.rotY);
      lampM.compose(lampP, lampQ, lampS);
      bodies.setMatrixAt(i, lampM);
      chambers.setMatrixAt(i, lampM);
      addGlowQuad(lamp.x, lamp.z, 3.4);
    });
    bodies.computeBoundingSphere();
    chambers.computeBoundingSphere();
    bodies.castShadow = true;
    bodies.receiveShadow = true;
    scene.add(bodies);
    scene.add(chambers);

    // Two vermilion torii spanning the central avenue (pillars keep the original collision footprint).
    const gateMat = track(createInkToonMaterial({ color: 0xc8402a }));
    const gateInkMat = track(createInkToonMaterial({ color: 0x1a1714 }));
    const gateGoldMat = track(new THREE.MeshBasicMaterial({ color: 0xc8963e }));
    gateGoldMat.color.setRGB(1.4, 0.82, 0.26);
    const gatePaperMat = track(new THREE.MeshBasicMaterial({ color: 0xf1e6cc }));
    const gateLanternMat = track(new THREE.MeshBasicMaterial({ color: 0xffd58a, fog: true }));
    gateLanternMat.color.setRGB(2.4, 1.4, 0.55);
    const toriiPart = (
      bags: Map<THREE.Material, THREE.BufferGeometry[]>,
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      x: number,
      y: number,
      z: number,
      rz = 0,
    ) => {
      if (rz) geo.rotateZ(rz);
      geo.translate(x, y, z);
      const bag = bags.get(mat);
      if (bag) bag.push(geo);
      else bags.set(mat, [geo]);
    };
    for (const gz of GATE_Z) {
      const gate = new THREE.Group();
      gate.position.set(0, terrainHeight(0, gz), gz);
      const bags = new Map<THREE.Material, THREE.BufferGeometry[]>();
      for (const side of [-1, 1]) {
        toriiPart(bags, new THREE.BoxGeometry(0.6, 8.8, 0.6), gateMat, side * GATE_PILLAR_X, 4.4, 0);
        toriiPart(bags, new THREE.CylinderGeometry(0.62, 0.72, 0.9, 10), gateInkMat, side * GATE_PILLAR_X, 0.45, 0);
        toriiPart(bags, new THREE.CylinderGeometry(0.46, 0.52, 0.34, 10), gateInkMat, side * GATE_PILLAR_X, 8.45, 0);
      }
      // Nuki tie beam.
      toriiPart(bags, new THREE.BoxGeometry(11.4, 0.46, 0.5), gateMat, 0, 6.6, 0);
      // Shimaki + curved kasagi lintel with upturned ends.
      toriiPart(bags, new THREE.BoxGeometry(12.0, 0.4, 0.78), gateMat, 0, 8.5, 0);
      toriiPart(bags, new THREE.BoxGeometry(8.6, 0.48, 0.98), gateInkMat, 0, 8.95, 0);
      for (const side of [-1, 1]) {
        toriiPart(bags, new THREE.BoxGeometry(2.3, 0.48, 0.98), gateInkMat, side * 4.95, 9.16, 0, side * 0.2);
        toriiPart(bags, new THREE.BoxGeometry(0.7, 0.36, 0.94), gateInkMat, side * 6.28, 9.46, 0, side * 0.34);
      }
      // Centre tablet (gakuzuka) with gold crest.
      toriiPart(bags, new THREE.BoxGeometry(1.1, 1.2, 0.22), gateInkMat, 0, 7.55, 0);
      toriiPart(bags, new THREE.BoxGeometry(0.8, 0.86, 0.26), gateGoldMat, 0, 7.55, 0);
      // Shimenawa rope with hanging paper streamers under the nuki.
      toriiPart(bags, new THREE.CylinderGeometry(0.11, 0.13, 8.2, 8), gatePaperMat, 0, 6.12, 0.05, Math.PI / 2);
      for (let k = -2; k <= 2; k++) {
        const sx = k * 1.5;
        toriiPart(bags, new THREE.BoxGeometry(0.2, 0.42, 0.05), gatePaperMat, sx, 5.86, 0.1, 0.18);
        toriiPart(bags, new THREE.BoxGeometry(0.2, 0.42, 0.05), gatePaperMat, sx + 0.1, 5.46, 0.1, -0.18);
      }
      // Hanging paper lanterns on the pillars: bar reaches pillar and overlaps the lantern cap.
      for (const side of [-1, 1]) {
        const lx = side * (GATE_PILLAR_X - 0.62);
        toriiPart(bags, new THREE.BoxGeometry(0.68, 0.08, 0.08), gateInkMat, lx, 5.37, 0);
        toriiPart(bags, new THREE.CylinderGeometry(0.24, 0.24, 0.62, 10), gateLanternMat, lx, 4.98, 0);
        toriiPart(bags, new THREE.BoxGeometry(0.3, 0.07, 0.3), gateInkMat, lx, 5.3, 0);
        toriiPart(bags, new THREE.BoxGeometry(0.26, 0.07, 0.26), gateInkMat, lx, 4.66, 0);
      }
      // One merged mesh per material keeps each gate at five draws instead of ~35.
      for (const [mat, parts] of bags) {
        const merged = track(mergeGeometries(parts, false)!);
        for (const g of parts) g.dispose();
        const m = new THREE.Mesh(merged, mat);
        m.castShadow = mat === gateMat || mat === gateInkMat;
        m.receiveShadow = m.castShadow;
        gate.add(m);
      }
      scene.add(gate);
      addGlowQuad(0, gz, 5.6);
    }
  }

  // ------------------------------------------------------------------ grounded wooden cartouches
  await nextStage('PAINTING SIGNS');
  {
    const postMat = track(createInkToonMaterial({ color: 0x3a2416 }));
    // Six posts share three painted variants; cache so each canvas is generated once.
    const signTextures = new Map<string, THREE.CanvasTexture>();
    // Posts receive shadows as before; cap/roof/frame only cast, so keep two wood batches.
    const postParts: THREE.BufferGeometry[] = [];
    const frameParts: THREE.BufferGeometry[] = [];
    const boardParts = new Map<string, THREE.BufferGeometry[]>();
    SIGN_POSTS.forEach((d) => {
      const gy = terrainHeight(d.x, d.z);
      const place = (g: THREE.BufferGeometry, lx: number, ly: number, lz: number): void => {
        g.translate(lx, ly, lz);
        g.rotateY(d.rotY);
        g.translate(d.x, gy, d.z);
      };
      for (const sx of [-1, 1]) {
        const post = new THREE.BoxGeometry(0.15, 2.6, 0.15);
        place(post, sx * 1.02, 1.3, 0);
        postParts.push(post);
      }
      for (const [w, h, dep, lx, ly, lz] of [
        [2.9, 0.14, 0.4, 0, 3.14, 0],
        [3.1, 0.1, 0.52, 0, 3.24, 0],
        [2.66, 1.2, 0.1, 0, 2.45, 0.03],
      ] as const) {
        const g = new THREE.BoxGeometry(w, h, dep);
        place(g, lx, ly, lz);
        frameParts.push(g);
      }
      let tex = signTextures.get(d.variant);
      if (!tex) {
        tex = createSignTexture(d.variant);
        signTextures.set(d.variant, tex);
        disposables.push(tex);
      }
      const board = new THREE.PlaneGeometry(2.5, 1.05);
      place(board, 0, 2.45, 0.095);
      const parts = boardParts.get(d.variant);
      if (parts) parts.push(board);
      else boardParts.set(d.variant, [board]);
      addGlowQuad(d.x, d.z, 2.8);
    });
    for (const [parts, receive] of [
      [postParts, true],
      [frameParts, false],
    ] as const) {
      if (!parts.length) continue;
      const merged = track(mergeGeometries(parts, false)!);
      for (const g of parts) g.dispose();
      const mesh = new THREE.Mesh(merged, postMat);
      mesh.castShadow = true;
      mesh.receiveShadow = receive;
      scene.add(mesh);
    }
    // One board mesh + one static material per painted variant (opacity is constant 1.0).
    for (const [variant, parts] of boardParts) {
      const tex = signTextures.get(variant)!;
      const mat = track(
        new THREE.MeshBasicMaterial({
          map: tex,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          fog: true,
        }),
      );
      const merged = track(mergeGeometries(parts, false)!);
      for (const g of parts) g.dispose();
      const mesh = new THREE.Mesh(merged, mat);
      mesh.renderOrder = 7;
      scene.add(mesh);
    }
  }

  // ------------------------------------------------------------------ village props (pines, shrubs, fences, crops)
  await nextStage('DRESSING THE VILLAGE');
  {
    // Foliage is batched per spatial cell: each chunk gets real bounds, so trees behind the
    // camera or outside the shadow frustum cost nothing. Material is shared by all chunks.
    const FOLIAGE_CELL = 26;
    const FOLIAGE_GRID = Math.ceil((WORLD.HALF * 2) / FOLIAGE_CELL);
    const foliageCell = (x: number, z: number): number => {
      const cx = clamp(Math.floor((x + WORLD.HALF) / FOLIAGE_CELL), 0, FOLIAGE_GRID - 1);
      const cz = clamp(Math.floor((z + WORLD.HALF) / FOLIAGE_CELL), 0, FOLIAGE_GRID - 1);
      return cz * FOLIAGE_GRID + cx;
    };
    const addFoliageChunks = (
      buckets: THREE.BufferGeometry[][],
      material: THREE.Material,
      castShadow: boolean,
    ): void => {
      let used = false;
      for (const parts of buckets) {
        if (!parts.length) continue;
        const merged = mergeGeometries(parts, false);
        for (const g of parts) g.dispose();
        if (!merged) continue;
        if (!used) {
          track(material);
          used = true;
        }
        track(merged);
        const mesh = new THREE.Mesh(merged, material);
        mesh.castShadow = castShadow;
        mesh.receiveShadow = true;
        scene.add(mesh);
      }
      if (!used) material.dispose();
    };

    const pineCells: THREE.BufferGeometry[][] = Array.from({ length: FOLIAGE_GRID * FOLIAGE_GRID }, () => []);
    for (const p of VILLAGE_PINES) {
      pineCells[foliageCell(p.x, p.z)]!.push(
        buildTree(p.x, terrainHeight(p.x, p.z), p.z, p.h, p.seed, villageTreeKind(p.seed)),
      );
    }
    addFoliageChunks(
      pineCells,
      createInkToonMaterial({ vertexColors: true, side: THREE.DoubleSide }),
      true,
    );

    const shrubCells: THREE.BufferGeometry[][] = Array.from({ length: FOLIAGE_GRID * FOLIAGE_GRID }, () => []);
    for (const sh of VILLAGE_SHRUBS) {
      shrubCells[foliageCell(sh.x, sh.z)]!.push(buildShrub(sh.x, terrainHeight(sh.x, sh.z), sh.z, sh.s, sh.seed));
    }
    addFoliageChunks(
      shrubCells,
      createInkToonMaterial({ vertexColors: true, side: THREE.DoubleSide }),
      true,
    );

    const fenceParts: THREE.BufferGeometry[] = [];
    const woodA: RGB = [0.32, 0.2, 0.1];
    const woodB: RGB = [0.2, 0.12, 0.06];
    for (const f of VILLAGE_FENCES) {
      const c = Math.cos(f.rotY);
      const s = Math.sin(f.rotY);
      const gy = terrainHeight(f.x, f.z);
      for (const u of [-0.5, 0, 0.5]) {
        const px = f.x + u * f.len * c;
        const pz = f.z - u * f.len * s;
        const post = new THREE.BoxGeometry(0.16, 1.05, 0.16);
        post.translate(px, terrainHeight(px, pz) + 0.5, pz);
        fenceParts.push(paintGeo(post, woodB));
      }
      for (const ry of [0.42, 0.82]) {
        const rail = new THREE.BoxGeometry(f.len, 0.09, 0.07);
        rail.rotateY(f.rotY);
        rail.translate(f.x, gy + ry, f.z);
        fenceParts.push(paintGeo(rail, woodA));
      }
    }
    if (fenceParts.length) {
      const merged = mergeGeometries(fenceParts, false)!;
      for (const g of fenceParts) g.dispose();
      const mesh = new THREE.Mesh(track(merged), track(createInkToonMaterial({ vertexColors: true })));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
    }

    // --- Tilled farm ridges + billboard crops (Minecraft-style fields)
    {
      const ridgeParts: THREE.BufferGeometry[] = [];
      const cropParts: THREE.BufferGeometry[] = [];
      const fieldRng = makeRng(0xf1e1d5);
      const toWorld = (f: { x: number; z: number; rotY: number }, lx: number, lz: number): [number, number] => {
        const c = Math.cos(f.rotY);
        const s = Math.sin(f.rotY);
        return [f.x + lx * c + lz * s, f.z - lx * s + lz * c];
      };
      // Ridge cross-section across local z: [offset/halfW, height factor, shade factor].
      const PROFILE: ReadonlyArray<readonly [number, number, number]> = [
        [-1.0, -0.04, 0.5],
        [-0.6, 1.0, 0.78],
        [0.6, 1.0, 1.0],
        [1.0, -0.04, 0.55],
      ];
      for (const f of VILLAGE_FIELDS) {
        const rows = Math.max(4, Math.round(f.d / 0.62));
        const rowD = f.d / rows;
        const halfW = rowD * 0.34;
        const segs = Math.max(2, Math.round(f.w / 1.1));
        // Raised soil ridges along local x, flush on the terrain with dark damp sides and a lit top.
        for (let r = 0; r < rows; r++) {
          const lz = -f.d / 2 + (r + 0.5) * rowD;
          const h = 0.1 + fieldRng() * 0.04;
          const tone = 0.85 + fieldRng() * 0.3;
          const topC: RGB = [0.14 * tone, 0.082 * tone, 0.032 * tone];
          const sideC: RGB = [0.05, 0.027, 0.011];
          const pos: number[] = [];
          const col: number[] = [];
          const uv: number[] = [];
          const idx: number[] = [];
          for (let k = 0; k <= segs; k++) {
            const lx = -f.w / 2 + (k / segs) * f.w;
            // Ragged ends: trim the first and last segment a little.
            const lxAdj = k === 0 ? lx + 0.06 : k === segs ? lx - 0.06 : lx;
            for (let p = 0; p < PROFILE.length; p++) {
              const [vv, hh, shade] = PROFILE[p]!;
              const [wx, wz] = toWorld(f, lxAdj, lz + vv * halfW);
              const gy = terrainHeight(wx, wz);
              const c = hh > 0 ? topC : sideC;
              pos.push(wx, gy + hh * h + (hh > 0 ? 0.015 : 0), wz);
              col.push(c[0] * shade, c[1] * shade, c[2] * shade);
              uv.push(k / segs, p / (PROFILE.length - 1));
            }
          }
          const stride = PROFILE.length;
          for (let k = 0; k < segs; k++) {
            for (let p = 0; p < stride - 1; p++) {
              const a0 = k * stride + p;
              const b0 = a0 + 1;
              const a1 = a0 + stride;
              const b1 = a1 + 1;
              idx.push(a0, b0, a1, b0, b1, a1);
            }
          }
          const g = new THREE.BufferGeometry();
          g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
          g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
          g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
          g.setIndex(idx);
          g.computeVertexNormals();
          ridgeParts.push(g);
        }
        // Crops planted along the ridges: two crossed billboard quads per plant, UVs into one atlas column.
        const cols = Math.max(4, Math.round(f.w / 0.45));
        const crop = clamp(f.crop, 0, 2);
        const u0 = crop / 3;
        const u1 = (crop + 1) / 3;
        const baseH = crop === 1 ? 0.5 : crop === 0 ? 0.32 : 0.4;
        const baseW = crop === 1 ? 0.36 : 0.42;
        for (let r = 0; r < rows; r++) {
          const lz = -f.d / 2 + (r + 0.5) * rowD;
          for (let k = 0; k < cols; k++) {
            const lx = -f.w / 2 + ((k + 0.5) / cols) * f.w + (fieldRng() - 0.5) * 0.18;
            const lzJ = lz + (fieldRng() - 0.5) * 0.12;
            const [wx, wz] = toWorld(f, lx, lzJ);
            const gy = terrainHeight(wx, wz) + 0.06;
            const young = fieldRng() < 0.22 ? 0.62 + fieldRng() * 0.2 : 1;
            const ph = baseH * young * (0.86 + fieldRng() * 0.3);
            const pw = baseW * (0.78 + fieldRng() * 0.35) * (0.7 + young * 0.3);
            const rot = fieldRng() * Math.PI;
            const pos: number[] = [];
            const nor: number[] = [];
            const uvA: number[] = [];
            const idx: number[] = [];
            for (let q = 0; q < 2; q++) {
              const ang = rot + q * (Math.PI / 2);
              const dx = Math.cos(ang) * pw * 0.5;
              const dz = Math.sin(ang) * pw * 0.5;
              const nx = -Math.sin(ang) * 0.6;
              const nz = Math.cos(ang) * 0.6;
              const b = q * 4;
              pos.push(wx - dx, gy, wz - dz, wx + dx, gy, wz + dz, wx - dx, gy + ph, wz - dz, wx + dx, gy + ph, wz + dz);
              for (let t = 0; t < 4; t++) nor.push(nx, 0.8, nz);
              uvA.push(u0, 0, u1, 0, u0, 1, u1, 1);
              idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
            }
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
            g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
            g.setAttribute('uv', new THREE.Float32BufferAttribute(uvA, 2));
            g.setIndex(idx);
            cropParts.push(g);
          }
        }
      }
      if (ridgeParts.length) {
        const merged = mergeGeometries(ridgeParts, false)!;
        for (const g of ridgeParts) g.dispose();
        const mesh = new THREE.Mesh(track(merged), track(createInkToonMaterial({ vertexColors: true })));
        mesh.receiveShadow = true;
        scene.add(mesh);
      }
      if (cropParts.length) {
        const atlas = createCropAtlas();
        disposables.push(atlas);
        const merged = mergeGeometries(cropParts, false)!;
        for (const g of cropParts) g.dispose();
        const mat = track(createInkToonMaterial({ map: atlas, side: THREE.DoubleSide }));
        mat.alphaTest = 0.42;
        const mesh = new THREE.Mesh(track(merged), mat);
        mesh.receiveShadow = true;
        mesh.castShadow = false;
        scene.add(mesh);
      }
    }

    // Ground light pools under lamps, gates, cartouches and market stalls.
    addGlowQuad(-58.6, -9.4, 3.6);
    addGlowQuad(-43.4, -9.4, 3.6);
    addGlowQuad(17, 9.8, 4.6);
    if (lampGlowQuads.length) {
      const glowGeo = track(mergeGeometries(lampGlowQuads, false)!);
      for (const g of lampGlowQuads) g.dispose();
      const poolMat = track(
        new THREE.MeshBasicMaterial({
          map: glowTex,
          color: 0xffc46a,
          transparent: true,
          opacity: 0.08 + NIGHT_PALETTE.lanternGlow * 0.24,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          fog: true,
        }),
      );
      poolMat.color.setRGB(1.85, 1.02, 0.34);
      const pools = new THREE.Mesh(glowGeo, poolMat);
      pools.renderOrder = 2;
      scene.add(pools);
    }
  }

  // ------------------------------------------------------------------ district beacons
  await nextStage('LIGHTING THE SEALS');
  const beacons: Array<{
    group: THREE.Group;
    ringMat: THREE.MeshBasicMaterial;
    innerMat: THREE.MeshBasicMaterial;
    discMat: THREE.MeshBasicMaterial;
    beamMat: THREE.ShaderMaterial;
    beam: THREE.Mesh;
    crystal: THREE.Mesh;
    crystalMat: THREE.MeshBasicMaterial;
    haloMat: THREE.SpriteMaterial;
    halo: THREE.Sprite;
    state: BeaconState;
    cur: number;
    target: number;
    phase: number;
  }> = [];
  {
    const ringGeo = track(new THREE.RingGeometry(2.7, 3.05, 56));
    const innerGeo = track(new THREE.RingGeometry(1.15, 1.3, 48));
    const discGeo = track(new THREE.CircleGeometry(5.2, 40));
    const beamGeo = track(new THREE.CylinderGeometry(0.45, 0.72, 26, 24, 1, true));
    beamGeo.translate(0, 13, 0);
    // Seal lantern orb: paper lantern silhouette that carries the beacon state colour.
    const orbParts: THREE.BufferGeometry[] = [];
    const orbBody = new THREE.CylinderGeometry(0.4, 0.4, 0.8, 12);
    orbParts.push(orbBody);
    const orbTop = new THREE.CylinderGeometry(0.5, 0.5, 0.1, 12);
    orbTop.translate(0, 0.45, 0);
    orbParts.push(orbTop);
    const orbBot = new THREE.CylinderGeometry(0.46, 0.46, 0.1, 12);
    orbBot.translate(0, -0.45, 0);
    orbParts.push(orbBot);
    const crystalGeo = track(mergeGeometries(orbParts, false)!);
    for (const g of orbParts) g.dispose();
    // Shared timber shrine-seal pedestal (stone plinth, vermilion post, cross arm).
    const pedParts: THREE.BufferGeometry[] = [];
    const addPed = (g: THREE.BufferGeometry, y: number) => {
      g.translate(0, y, 0);
      pedParts.push(g);
    };
    addPed(new THREE.BoxGeometry(1.7, 0.36, 1.7), 0.18);
    addPed(new THREE.BoxGeometry(1.3, 0.16, 1.3), 0.44);
    addPed(new THREE.BoxGeometry(0.26, 2.66, 0.26), 1.85);
    addPed(new THREE.BoxGeometry(1.5, 0.18, 0.26), 3.16);
    addPed(new THREE.BoxGeometry(0.26, 0.2, 0.9), 3.16);
    addPed(new THREE.BoxGeometry(0.4, 0.1, 0.4), 0.57);
    const pedestalGeo = track(mergeGeometries(pedParts, false)!);
    for (const g of pedParts) g.dispose();
    const pedestalMat = track(createInkToonMaterial({ color: 0x8f4a32 }));
    const beamVertex = /* glsl */ `
      varying vec2 vUv;
      varying float vCamDist;
      void main() {
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vCamDist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `;
    const beamFragment = /* glsl */ `
      uniform float uTime;
      uniform float uIntensity;
      uniform vec3 uColor;
      varying vec2 vUv;
      varying float vCamDist;
      void main() {
        float v = vUv.y;
        float fade = smoothstep(0.0, 0.05, v) * (1.0 - smoothstep(0.55, 1.0, v));
        float streak = 0.72 + 0.28 * sin(vUv.x * 42.0 + uTime * 2.2 + v * 14.0);
        float pulse = 0.75 + 0.25 * sin(v * 30.0 - uTime * 3.5);
        // Fade out when the camera is close/inside the column so the seal lantern
        // and pedestal stay readable and bloom doesn't wash the whole frame.
        float nearFade = smoothstep(5.0, 15.0, vCamDist);
        // Painted paper ribbon: flat pigment with dry-brush gaps, normal blending.
        float a = fade * streak * pulse * 0.38 * uIntensity * nearFade;
        gl_FragColor = vec4(uColor, clamp(a, 0.0, 0.72));
      }
    `;
    // Static shrine-seal pedestals share one material, so merge them into a single draw.
    const pedestalParts: THREE.BufferGeometry[] = [];
    DISTRICTS.forEach((d, i) => {
      const group = new THREE.Group();
      group.position.set(d.x, terrainHeight(d.x, d.z), d.z);
      const ped = pedestalGeo.clone();
      ped.translate(d.x, group.position.y, d.z);
      pedestalParts.push(ped);
      const ringMat = track(
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(),
          transparent: true,
          opacity: 0.9,
          depthWrite: false,
          side: THREE.DoubleSide,
          fog: true,
        }),
      );
      const innerMat = ringMat.clone();
      track(innerMat);
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.07;
      ring.renderOrder = 3;
      group.add(ring);
      const inner = new THREE.Mesh(innerGeo, innerMat);
      inner.rotation.x = -Math.PI / 2;
      inner.position.y = 0.075;
      inner.renderOrder = 3;
      group.add(inner);
      const discMat = track(
        new THREE.MeshBasicMaterial({
          color: 0x2c4666,
          transparent: true,
          opacity: 0.12,
          depthWrite: false,
          side: THREE.DoubleSide,
          fog: true,
        }),
      );
      const disc = new THREE.Mesh(discGeo, discMat);
      disc.rotation.x = -Math.PI / 2;
      disc.position.y = 0.055;
      disc.renderOrder = 2;
      group.add(disc);

      const beamMat = track(
        new THREE.ShaderMaterial({
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          fog: false,
          uniforms: {
            uTime: { value: 0 },
            uIntensity: { value: 0.8 },
            uColor: { value: new THREE.Color().setRGB(TEAL[0], TEAL[1], TEAL[2]) },
          },
          vertexShader: beamVertex,
          fragmentShader: beamFragment,
        }),
      );
      const beam = new THREE.Mesh(beamGeo, beamMat);
      beam.position.y = 0.05;
      beam.renderOrder = 5;
      group.add(beam);

      const crystalMat = track(
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(),
          transparent: true,
          opacity: 0.96,
          fog: true,
        }),
      );
      const crystal = new THREE.Mesh(crystalGeo, crystalMat);
      crystal.position.y = 3.08;
      group.add(crystal);

      const haloMat = track(
        new THREE.SpriteMaterial({
          map: glowTex,
          color: new THREE.Color().setRGB(TEAL[0], TEAL[1], TEAL[2]),
          transparent: true,
          opacity: 0.5,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          fog: true,
        }),
      );
      const halo = new THREE.Sprite(haloMat);
      halo.position.y = 3.08;
      halo.scale.setScalar(4.4);
      group.add(halo);

      scene.add(group);
      beacons.push({
        group,
        ringMat,
        innerMat,
        discMat,
        beamMat,
        beam,
        crystal,
        crystalMat,
        haloMat,
        halo,
        state: i === 4 ? 'locked' : 'available',
        cur: 0.8,
        target: 0.8,
        phase: i * 1.9,
      });
    });
    const mergedPeds = track(mergeGeometries(pedestalParts, false)!);
    for (const g of pedestalParts) g.dispose();
    scene.add(new THREE.Mesh(mergedPeds, pedestalMat));
  }

  // ------------------------------------------------------------------ environment map (night)
  await nextStage('BAKING THE NIGHT');
  // Only mesh standard/lambert/phong materials sample scene.environment; the world uses
  // toon, basic and custom shaders, so the PMREM render is a no-op visually and skipped on phone.
  if (textureTier !== 'phone') {
    const envScene = new THREE.Scene();
    const envSky = new THREE.Mesh(
      new THREE.SphereGeometry(40, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0x18243f, side: THREE.BackSide }),
    );
    envScene.add(envSky);
    const panel = (hex: string, x: number, y: number, z: number, w: number, h: number, gain = 1) => {
      const mat = new THREE.MeshBasicMaterial({ color: hex, side: THREE.DoubleSide });
      if (gain !== 1) mat.color.multiplyScalar(gain);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
      m.position.set(x, y, z);
      m.lookAt(0, 0, 0);
      envScene.add(m);
    };
    // Pale moon high over an indigo dome, warm lanterns low on both sides, vermilion/gold accents.
    panel('#dfe7fa', -10, 15, -14, 11, 11, 1.6);
    panel('#c7d4f0', -6, 8, -10, 8, 5, 1.1);
    panel('#3d557f', 2, 12, 12, 12, 4);
    panel('#ffb45e', 12, 4, 8, 5, 9, 1.5);
    panel('#ff9a44', -11, 3, 10, 5, 7, 1.4);
    panel('#c8402a', 12, 6, -5, 4, 8);
    panel('#c8963e', -12, 4, -2, 6, 5, 1.2);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(envScene, 0.035).texture;
    scene.environment = envTex;
    scene.environmentIntensity = 0.45;
    disposables.push(envTex);
    pmrem.dispose();
    envSky.geometry.dispose();
    envSky.material.dispose();
    envScene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      }
    });
  }

  // ------------------------------------------------------------------ runtime
  const tmpColor = new THREE.Color();

  // Fixed pool of 4 warm lantern point lights tracking the nearest lamp spots (off on turbo).
  const LAMP_LIGHT_COUNT = 4;
  const lampSpots: Array<{ x: number; y: number; z: number }> = [];
  for (const lamp of LAMP_POSTS) {
    lampSpots.push({ x: lamp.x, y: terrainHeight(lamp.x, lamp.z) + 1.55, z: lamp.z });
  }
  for (const gz of GATE_Z) {
    const gy = terrainHeight(0, gz);
    const lx = GATE_PILLAR_X - 0.62;
    lampSpots.push({ x: -lx, y: gy + 4.85, z: gz });
    lampSpots.push({ x: lx, y: gy + 4.85, z: gz });
  }
  const lampLights: THREE.PointLight[] = [];
  for (let i = 0; i < LAMP_LIGHT_COUNT; i++) {
    const light = new THREE.PointLight(0xffb45e, 16, 15, 2);
    light.visible = false;
    scene.add(light);
    lampLights.push(light);
  }
  let lampLightsActive = LAMP_LIGHT_COUNT;
  const lampPickIdx = new Int32Array(LAMP_LIGHT_COUNT);
  const lampPickDist = new Float32Array(LAMP_LIGHT_COUNT);

  const applyBeaconVisual = (b: (typeof beacons)[number], immediate: boolean) => {
    b.target = BEACON_INTENSITY[b.state];
    if (immediate) b.cur = b.target;
    const rgb = BEACON_COLORS[b.state];
    const k = b.cur;
    // HDR tints so the bloom pass catches crystals, halos, rings and beams.
    tmpColor.setRGB(rgb[0] * k * 1.6, rgb[1] * k * 1.6, rgb[2] * k * 1.6);
    b.ringMat.color.copy(tmpColor);
    b.innerMat.color.copy(tmpColor);
    const ck = 1.75 + b.cur * 0.45;
    tmpColor.setRGB(rgb[0] * ck, rgb[1] * ck, rgb[2] * ck);
    b.crystalMat.color.copy(tmpColor);
    tmpColor.setRGB(rgb[0] * 2.2, rgb[1] * 2.2, rgb[2] * 2.2);
    b.haloMat.color.copy(tmpColor);
    b.haloMat.opacity = clamp(0.16 + b.cur * 0.22, 0, 0.5);
    b.ringMat.opacity = clamp(0.55 + b.cur * 0.4, 0, 1);
    b.innerMat.opacity = clamp(0.45 + b.cur * 0.5, 0, 1);
    tmpColor.setRGB(INDIGO[0], INDIGO[1], INDIGO[2]);
    b.discMat.color.copy(tmpColor);
    b.discMat.opacity = clamp(0.1 + b.cur * 0.12, 0, 0.32);
    tmpColor.setRGB(rgb[0] * 2.0, rgb[1] * 2.0, rgb[2] * 2.0);
    (b.beamMat.uniforms.uColor!.value as THREE.Color).copy(tmpColor);
  };
  beacons.forEach((b) => applyBeaconVisual(b, true));

  const world: World = {
    update(dt, elapsed, playerPos, pulse) {
      sky.position.set(playerPos.x, 0, playerPos.z);
      skyUniforms.uTime.value = elapsed;
      // Snap the followed shadow frustum to shadow-texel increments to stop shimmer.
      const texel = 84 / sun.shadow.mapSize.x;
      const sx = Math.round(playerPos.x / texel) * texel;
      const sz = Math.round(playerPos.z / texel) * texel;
      sun.position.set(
        sx + NIGHT_PALETTE.sunOffset.x,
        NIGHT_PALETTE.sunOffset.y,
        sz + NIGHT_PALETTE.sunOffset.z,
      );
      sun.target.position.set(sx, 0, sz);
      sun.target.updateMatrixWorld();
      horizon.update(dt, elapsed);
      landmarks.update(dt, elapsed);
      // Steady paper-lantern light (no flicker): gentle breathing only.
      centerLight.intensity = 12 * (0.94 + 0.06 * Math.sin(elapsed * 1.4));
      plazaLight.intensity = 12 * (0.94 + 0.06 * Math.sin(elapsed * 1.1 + 1.3));
      if (lampLightsActive > 0) {
        lampPickDist.fill(Infinity);
        lampPickIdx.fill(-1);
        for (let s = 0; s < lampSpots.length; s++) {
          const spot = lampSpots[s]!;
          const dx = spot.x - playerPos.x;
          const dz = spot.z - playerPos.z;
          const d2 = dx * dx + dz * dz;
          let worst = 0;
          for (let i = 1; i < lampLightsActive; i++) {
            if (lampPickDist[i]! > lampPickDist[worst]!) worst = i;
          }
          if (d2 < lampPickDist[worst]!) {
            lampPickDist[worst] = d2;
            lampPickIdx[worst] = s;
          }
        }
        for (let i = 0; i < LAMP_LIGHT_COUNT; i++) {
          const light = lampLights[i]!;
          if (i >= lampLightsActive) {
            light.visible = false;
            continue;
          }
          const idx = lampPickIdx[i]!;
          if (idx < 0) {
            light.visible = false;
            continue;
          }
          const spot = lampSpots[idx]!;
          light.position.set(spot.x, spot.y, spot.z);
          light.intensity = 16 * (0.94 + 0.06 * Math.sin(elapsed * 1.6 + i * 1.9));
          light.visible = true;
        }
      }
      for (const b of beacons) {
        if (Math.abs(b.cur - b.target) > 0.001) {
          b.cur += (b.target - b.cur) * Math.min(1, dt * 5);
          applyBeaconVisual(b, false);
        }
        b.crystal.rotation.y = elapsed * 0.9 + b.phase;
        b.crystal.position.y = 3.08 + Math.sin(elapsed * 2.1 + b.phase) * 0.12;
        b.halo.position.y = b.crystal.position.y;
        const hs = 3.6 + Math.sin(elapsed * 3.2 + b.phase) * 0.3 + b.cur * 0.4;
        b.halo.scale.setScalar(hs);
        // Keep the additive halo from tinting the view when standing at the seal.
        const pdx = b.group.position.x - playerPos.x;
        const pdz = b.group.position.z - playerPos.z;
        const near = clamp((Math.hypot(pdx, pdz) - 2.4) / 4.6, 0, 1);
        b.haloMat.opacity = clamp(0.16 + b.cur * 0.22, 0, 0.5) * (0.2 + 0.8 * near);
        b.beamMat.uniforms.uTime!.value = elapsed + b.phase;
        b.beamMat.uniforms.uIntensity!.value = b.cur * (0.9 + pulse * 0.4);
      }
    },
    setQuality(q) {
      const shadowOn = q.shadow > 0;
      sun.castShadow = shadowOn;
      if (shadowOn && sun.shadow.mapSize.x !== q.shadow) {
        sun.shadow.mapSize.set(q.shadow, q.shadow);
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
      }
      skyUniforms.uCheap.value = q.skyDetail === 'cheap' ? 1 : 0;
      const grassFrac = clamp(q.grass, 0, 1);
      for (const c of grassChunks) {
        const n = Math.round(c.total * grassFrac);
        c.mesh.count = n;
        c.mesh.visible = n > 0;
      }
      for (const b of beacons) b.beam.visible = q.beams;
      lampLightsActive = clamp(Math.round(q.lampLights), 0, LAMP_LIGHT_COUNT);
      for (let i = lampLightsActive; i < LAMP_LIGHT_COUNT; i++) lampLights[i]!.visible = false;
    },
    setBeaconState(index, state) {
      const b = beacons[index];
      if (!b) return;
      b.state = state;
      applyBeaconVisual(b, false);
    },
    dispose() {
      horizon.dispose();
      for (const d of disposables) d.dispose();
      buildings.dispose();
      landmarks.dispose();
    },
  };

  return world;
}
