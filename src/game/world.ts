import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createBuildings } from './buildings';
import { BLOCK_CENTERS, BLOCK_HALF, GATE_PILLAR_X, GATE_Z, LAMP_POSTS } from './city';
import { DISTRICTS, WORLD, type BeaconState, type QualitySettings } from './constants';
import {
  createCreepTexture,
  createEmblemTexture,
  createGlowTexture,
  createSignTexture,
  createStreetTextures,
} from './textures';
import { clamp, makeRng, TAU } from './utils';
import { createWashMaterial } from './cel';
import { createLandmarks } from './landmarks';

export interface World {
  update(dt: number, elapsed: number, playerPos: THREE.Vector3, pulse: number): void;
  setQuality(q: QualitySettings): void;
  setBeaconState(index: number, state: BeaconState): void;
  dispose(): void;
}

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

interface SkyPalette {
  top: THREE.Color;
  mid: THREE.Color;
  horizon: THREE.Color;
  paper: THREE.Color;
  ink: THREE.Color;
  gold: THREE.Color;
  fog: THREE.Color;
  sun: THREE.Color;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  sunIntensity: number;
  hemiIntensity: number;
  fogDensity: number;
}

const makePalette = (o: {
  top: string; mid: string; horizon: string; paper: string; ink: string; gold: string;
  fog: string; sun: string; hemiSky: string; hemiGround: string;
  sunIntensity: number; hemiIntensity: number; fogDensity: number;
}): SkyPalette => ({
  top: new THREE.Color(o.top),
  mid: new THREE.Color(o.mid),
  horizon: new THREE.Color(o.horizon),
  paper: new THREE.Color(o.paper),
  ink: new THREE.Color(o.ink),
  gold: new THREE.Color(o.gold),
  fog: new THREE.Color(o.fog),
  sun: new THREE.Color(o.sun),
  hemiSky: new THREE.Color(o.hemiSky),
  hemiGround: new THREE.Color(o.hemiGround),
  sunIntensity: o.sunIntensity,
  hemiIntensity: o.hemiIntensity,
  fogDensity: o.fogDensity,
});

/** Sky, fog and light washes per district, matching DISTRICTS order. */
const SKY_PALETTES: SkyPalette[] = [
  // 0 Vermilion Bridge — golden hour
  makePalette({
    top: '#46749B', mid: '#E9B36A', horizon: '#F7D88C', paper: '#FFF1C9', ink: '#3B4E66', gold: '#D99A2B',
    fog: '#EFD39B', sun: '#FFE3A8', hemiSky: '#FFEFC6', hemiGround: '#6B5A3A',
    sunIntensity: 2.1, hemiIntensity: 1.15, fogDensity: 0.0098,
  }),
  // 1 Lantern Market — warm dusk
  makePalette({
    top: '#4A4A7A', mid: '#C9796A', horizon: '#F2C58C', paper: '#FFE9C4', ink: '#3A2F4A', gold: '#E0A23A',
    fog: '#E3B58C', sun: '#FFD29A', hemiSky: '#FFE0B8', hemiGround: '#5A4050',
    sunIntensity: 1.85, hemiIntensity: 1.05, fogDensity: 0.0105,
  }),
  // 2 Windmill Heights — bright blue day
  makePalette({
    top: '#2F6FA8', mid: '#7EBFE0', horizon: '#DFF2E6', paper: '#FFFFFF', ink: '#2A4E72', gold: '#E8B84A',
    fog: '#CFE8E0', sun: '#FFF7E0', hemiSky: '#E6F4FF', hemiGround: '#5E7B3D',
    sunIntensity: 2.25, hemiIntensity: 1.25, fogDensity: 0.0086,
  }),
  // 3 Moon Pagoda — indigo dusk
  makePalette({
    top: '#1B2A4A', mid: '#3D557F', horizon: '#8E9CC0', paper: '#F4EBCF', ink: '#16233E', gold: '#C8963E',
    fog: '#7888A8', sun: '#BFD0F0', hemiSky: '#B8C6E4', hemiGround: '#2C3A5A',
    sunIntensity: 1.5, hemiIntensity: 0.95, fogDensity: 0.0115,
  }),
  // 4 Grand Torii — vermilion sunset
  makePalette({
    top: '#3B2B4F', mid: '#B24A3C', horizon: '#F29A5B', paper: '#FFE1B0', ink: '#3A1F2E', gold: '#F2C14E',
    fog: '#D98A62', sun: '#FFC48A', hemiSky: '#FFD0A8', hemiGround: '#4A2A2E',
    sunIntensity: 1.9, hemiIntensity: 1.0, fogDensity: 0.0112,
  }),
];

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

export function createWorld(scene: THREE.Scene, renderer: THREE.WebGLRenderer): World {
  const rng = makeRng(20890417);
  const disposables: Array<{ dispose(): void }> = [];
  const track = <T extends { dispose(): void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  // Luminous paper haze: distance fades into the district's painted wash.
  const initial = SKY_PALETTES[0]!;
  scene.fog = new THREE.FogExp2(initial.fog.getHex(), initial.fogDensity);
  // ------------------------------------------------------------------ sky
  const skyUniforms = {
    uTop: { value: initial.top.clone() },
    uMid: { value: initial.mid.clone() },
    uHorizon: { value: initial.horizon.clone() },
    uPaper: { value: initial.paper.clone() },
    uInk: { value: initial.ink.clone() },
    uGold: { value: initial.gold.clone() },
    uTime: { value: 0 },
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

      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;

        // Indigo zenith down to a pale washi horizon, woodblock-stepped into washes.
        float t = clamp(h * 1.35 + 0.12, 0.0, 1.0);
        vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.42, t));
        col = mix(col, uTop, smoothstep(0.32, 0.92, t));
        // subtle horizontal banding (bokashi gradient)
        float band = floor(t * 11.0) / 11.0;
        col = mix(col, mix(uHorizon, mix(uMid, uTop, smoothstep(0.32, 0.92, band)), smoothstep(0.0, 0.42, band)), 0.32);

        // Flat paper moon with a fine gold ring and a pale wash halo.
        vec3 moonDir = normalize(vec3(-0.4, 0.34, -0.85));
        float ang = acos(clamp(dot(d, moonDir), -1.0, 1.0));
        float disc = smoothstep(0.077, 0.073, ang);
        float ring = smoothstep(0.093, 0.089, ang) * (1.0 - smoothstep(0.085, 0.081, ang));
        float halo = smoothstep(0.36, 0.078, ang);
        col = mix(col, mix(col, uHorizon, 0.55), halo * 0.45);
        col = mix(col, uGold, ring * 0.7);
        float mottle = 0.94 + 0.06 * fbm(d.xy * 22.0 + 4.0);
        col = mix(col, uPaper * mottle, disc);

        // Stylised cloud bands: flat paper strips with indigo keylines.
        vec2 cp = vec2(d.x / max(d.y + 0.42, 0.2), d.z / max(d.y + 0.42, 0.2));
        vec2 drift = vec2(uTime * 0.008, uTime * 0.0025);
        float c1 = fbm(cp * 1.35 + drift + vec2(1.7, 0.3));
        float c2 = fbm(cp * 2.6 + drift * 1.6 + vec2(5.1, 2.4));
        float cloud = c1 * 0.72 + c2 * 0.28;
        float bandMask = smoothstep(0.01, 0.22, h) * (1.0 - smoothstep(0.55, 0.92, h));
        float fill = smoothstep(0.56, 0.585, cloud) * bandMask;
        float keyline = smoothstep(0.535, 0.56, cloud) * (1.0 - smoothstep(0.56, 0.59, cloud)) * bandMask;
        col = mix(col, uInk, keyline * 0.55);
        vec3 cloudCol = mix(uHorizon, uPaper, 0.45 + 0.25 * smoothstep(0.58, 0.8, cloud));
        col = mix(col, cloudCol, fill * 0.72);

        // Below horizon: paper field.
        col = mix(uHorizon, col, smoothstep(-0.12, 0.02, h));

        gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      }
    `,
  });
  const sky = new THREE.Mesh(track(new THREE.SphereGeometry(480, 40, 24)), track(skyMat));
  sky.renderOrder = -10;
  sky.frustumCulled = false;
  scene.add(sky);

  // Shared soft glow sprite texture for beacon halos
  const glowTex = createGlowTexture();
  disposables.push(glowTex);

  // ------------------------------------------------------------------ lights
  const hemi = new THREE.HemisphereLight(initial.hemiSky.getHex(), initial.hemiGround.getHex(), initial.hemiIntensity);
  scene.add(hemi);

  const SUN_OFFSET = new THREE.Vector3(-18, 24, -34);
  const sun = new THREE.DirectionalLight(initial.sun.getHex(), initial.sunIntensity);
  sun.position.copy(SUN_OFFSET);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = -30;
  sun.shadow.camera.right = 30;
  sun.shadow.camera.top = 30;
  sun.shadow.camera.bottom = -30;
  sun.shadow.camera.near = 2;
  sun.shadow.camera.far = 110;
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.04;
  scene.add(sun);
  scene.add(sun.target);

  const centerLight = new THREE.PointLight(0x2f8585, 12, 32, 1.8);
  centerLight.position.set(0, 7.5, 0);
  scene.add(centerLight);
  const plazaLight = new THREE.PointLight(0xc8402a, 12, 28, 1.8);
  plazaLight.position.set(17, 8, 17);
  scene.add(plazaLight);

  // ------------------------------------------------------------------ distant horizon
  {
    const horizonY = -24;
    const setInstances = (
      mesh: THREE.InstancedMesh,
      count: number,
      rMin: number,
      rMax: number,
      wMin: number,
      wMax: number,
      hMin: number,
      hMax: number,
      colors: string[],
    ) => {
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const p = new THREE.Vector3();
      const sc = new THREE.Vector3();
      const up = new THREE.Vector3(0, 1, 0);
      const col = new THREE.Color();
      for (let i = 0; i < count; i++) {
        const ang = (i / count) * TAU + (rng() - 0.5) * 0.28;
        const radius = rMin + rng() * (rMax - rMin);
        const w = wMin + rng() * (wMax - wMin);
        const h = hMin + rng() * (hMax - hMin);
        p.set(Math.sin(ang) * radius, horizonY, Math.cos(ang) * radius);
        q.setFromAxisAngle(up, rng() * TAU);
        sc.set(w, h, w * (0.72 + rng() * 0.36));
        m.compose(p, q, sc);
        mesh.setMatrixAt(i, m);
        col.set(colors[Math.floor(rng() * colors.length)]!);
        col.multiplyScalar(0.86 + rng() * 0.24);
        mesh.setColorAt(i, col);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.frustumCulled = false;
      scene.add(mesh);
    };

    const flatMat = (opts: Partial<THREE.MeshBasicMaterialParameters> = {}) =>
      track(new THREE.MeshBasicMaterial({ color: 0xffffff, fog: true, ...opts }));

    // Far indigo mountain ridges (low-poly cones).
    const ridgeGeo = track(new THREE.ConeGeometry(1, 1, 4, 1, true));
    ridgeGeo.translate(0, 0.5, 0);
    setInstances(
      new THREE.InstancedMesh(ridgeGeo, flatMat(), 44),
      44, 148, 205, 34, 72, 78, 150,
      ['#4A5E7A', '#566B86', '#3C506C', '#5F7189'],
    );

    // Mid-distance tan cliff mesas.
    const cliffGeo = track(new THREE.CylinderGeometry(0.68, 1, 1, 6, 1, false));
    cliffGeo.translate(0, 0.5, 0);
    setInstances(
      new THREE.InstancedMesh(cliffGeo, flatMat(), 26),
      26, 96, 136, 12, 25, 38, 80,
      ['#B89467', '#C9A97A', '#A9875E', '#D2B58A'],
    );

    // Rolling moss hills.
    const hillGeo = track(new THREE.SphereGeometry(1, 8, 4, 0, TAU, 0, Math.PI * 0.5));
    setInstances(
      new THREE.InstancedMesh(hillGeo, flatMat(), 40),
      40, 82, 122, 16, 34, 24, 58,
      ['#5E7B3D', '#6E8550', '#4E6B3C', '#7C8F52'],
    );

    // Sparse pagoda silhouettes.
    const pagodaParts: THREE.BufferGeometry[] = [];
    {
      let w = 6.4;
      let y = 0;
      for (let i = 0; i < 5; i++) {
        const body = new THREE.BoxGeometry(w, 3.4, w);
        body.translate(0, y + 1.7, 0);
        pagodaParts.push(body);
        const roof = new THREE.BoxGeometry(w * 1.45, 0.6, w * 1.45);
        roof.translate(0, y + 0.5, 0);
        pagodaParts.push(roof);
        y += 3.4;
        w *= 0.82;
      }
      const spire = new THREE.CylinderGeometry(0.12, 0.22, 5, 5);
      spire.translate(0, y + 2.5, 0);
      pagodaParts.push(spire);
    }
    const pagodaGeo = track(mergeGeometries(pagodaParts, false)!);
    for (const g of pagodaParts) g.dispose();
    setInstances(
      new THREE.InstancedMesh(pagodaGeo, flatMat(), 8),
      8, 86, 112, 2.1, 3.1, 2.1, 3.1,
      ['#3E3450', '#4A3F5C', '#342C46'],
    );

    // Sparse pine silhouettes.
    const pineParts: THREE.BufferGeometry[] = [];
    {
      const trunk = new THREE.CylinderGeometry(0.35, 0.55, 5, 5);
      trunk.translate(0, 2.5, 0);
      pineParts.push(trunk);
      for (let i = 0; i < 3; i++) {
        const cone = new THREE.ConeGeometry(3.6 - i * 0.75, 5.5, 6);
        cone.translate(0, 5.2 + i * 3.1, 0);
        pineParts.push(cone);
      }
    }
    const pineGeo = track(mergeGeometries(pineParts, false)!);
    for (const g of pineParts) g.dispose();
    setInstances(
      new THREE.InstancedMesh(pineGeo, flatMat(), 24),
      24, 78, 100, 2.0, 3.0, 2.0, 3.0,
      ['#3C5236', '#2F4A3A', '#4A6040'],
    );

    const groundMat = track(new THREE.MeshBasicMaterial({ color: 0xbfae86, fog: true }));
    const ground = new THREE.Mesh(track(new THREE.PlaneGeometry(1600, 1600)), groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = horizonY - 0.05;
    scene.add(ground);
  }

  // ------------------------------------------------------------------ streets + open city
  const streetTex = createStreetTextures();
  disposables.push(streetTex.map, streetTex.roughnessMap);
  streetTex.map.repeat.set(12, 12);
  streetTex.roughnessMap.repeat.set(12, 12);
  {
    const geo = track(new THREE.PlaneGeometry(WORLD.HALF * 2, WORLD.HALF * 2));
    const mat = track(
      new THREE.MeshBasicMaterial({
        map: streetTex.map,
        color: 0xffffff,
        fog: true,
      }),
    );
    const floor = new THREE.Mesh(geo, mat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    // Platform underside skirt: flat indigo block.
    const skirtMat = track(new THREE.MeshBasicMaterial({ color: 0x2c4666 }));
    const sideGeo = track(new THREE.BoxGeometry(WORLD.HALF * 2 + 1.2, 5.5, 0.8));
    for (const [x, z, ry] of [
      [0, WORLD.HALF + 0.4, 0],
      [0, -WORLD.HALF - 0.4, 0],
      [WORLD.HALF + 0.4, 0, Math.PI / 2],
      [-WORLD.HALF - 0.4, 0, Math.PI / 2],
    ] as Array<[number, number, number]>) {
      const side = new THREE.Mesh(sideGeo, skirtMat);
      side.position.set(x, -2.75, z);
      side.rotation.y = ry;
      scene.add(side);
    }
  }

  const emissive = (rgb: [number, number, number], opts: Partial<THREE.MeshBasicMaterialParameters> = {}) => {
    const c = new THREE.Color().setRGB(rgb[0], rgb[1], rgb[2]);
    return track(
      new THREE.MeshBasicMaterial({
        color: c,
        transparent: true,
        depthWrite: false,
        ...opts,
      }),
    );
  };

  // ---- earthen paths, stepping stones, moss washes and block borders
  {
    const ochre: THREE.BufferGeometry[] = [];
    const teal: THREE.BufferGeometry[] = [];
    const stone: THREE.BufferGeometry[] = [];
    const earth: THREE.BufferGeometry[] = [];
    const moss: THREE.BufferGeometry[] = [];
    const addFlat = (list: THREE.BufferGeometry[], w: number, h: number, x: number, y: number, z: number, rot = 0) => {
      const g = new THREE.PlaneGeometry(w, h);
      g.rotateX(-Math.PI / 2);
      if (rot) g.rotateY(rot);
      g.translate(x, y, z);
      list.push(g);
    };
    const addDisc = (list: THREE.BufferGeometry[], sx: number, sz: number, x: number, y: number, z: number) => {
      const g = new THREE.CircleGeometry(1, 9);
      g.scale(sx, sz, 1);
      g.rotateX(-Math.PI / 2);
      g.translate(x, y, z);
      list.push(g);
    };
    const streetCenters = [-34, 0, 34];
    // Packed-earth lanes down each street.
    for (const s2 of streetCenters) {
      addFlat(earth, 5.4, WORLD.HALF * 2 - 5, s2, 0.022, 0);
      addFlat(earth, WORLD.HALF * 2 - 5, 5.4, 0, 0.022, s2);
    }
    // Worn stepping stones along the paths.
    for (const s2 of streetCenters) {
      let n = 0;
      for (let t = -61; t <= 61; t += 3.8) {
        let skip = false;
        for (const ix of streetCenters) if (Math.abs(t - ix) < 8.2) skip = true;
        if (skip) continue;
        const off = (n % 2 === 0 ? -0.7 : 0.7) + (rng() - 0.5) * 0.35;
        addDisc(stone, 0.55 + rng() * 0.25, 0.72 + rng() * 0.3, s2 + off, 0.034, t + (rng() - 0.5) * 0.5);
        addDisc(stone, 0.72 + rng() * 0.3, 0.55 + rng() * 0.25, t + (rng() - 0.5) * 0.5, 0.034, s2 + off);
        n++;
      }
    }
    // Block borders and moss/earth washes at the corners.
    const districtKeys = new Set(DISTRICTS.map((d) => `${d.x},${d.z}`));
    for (const zc of BLOCK_CENTERS) {
      for (const xc of BLOCK_CENTERS) {
        const list = districtKeys.has(`${xc},${zc}`) ? ochre : teal;
        const b = BLOCK_HALF;
        addFlat(list, b * 2, 0.16, xc, 0.04, zc - b);
        addFlat(list, b * 2, 0.16, xc, 0.04, zc + b);
        addFlat(list, 0.16, b * 2, xc - b, 0.04, zc);
        addFlat(list, 0.16, b * 2, xc + b, 0.04, zc);
        for (let k = 0; k < 2; k++) {
          const sx = rng() > 0.5 ? 1 : -1;
          const sz = rng() > 0.5 ? 1 : -1;
          addDisc(moss, 1.3 + rng() * 1.8, 1.0 + rng() * 1.6, xc + sx * (b - 0.6 + rng() * 1.2), 0.036, zc + sz * (b - 0.6 + rng() * 1.2));
          addDisc(earth, 1.6 + rng() * 1.6, 1.2 + rng() * 1.4, xc - sx * (b - 1.2 + rng() * 1.4), 0.03, zc - sz * (b - 1.2 + rng() * 1.4));
        }
      }
    }
    // Platform edge rim.
    for (const list of [ochre, teal]) {
      const H = WORLD.HALF - 0.45;
      addFlat(list, H * 2, 0.2, 0, 0.05, H);
      addFlat(list, H * 2, 0.2, 0, 0.05, -H);
      addFlat(list, 0.2, H * 2, H, 0.05, 0);
      addFlat(list, 0.2, H * 2, -H, 0.05, 0);
    }
    const addMerged = (list: THREE.BufferGeometry[], mat: THREE.Material, order: number) => {
      if (!list.length) return;
      const merged = mergeGeometries(list, false);
      for (const g of list) g.dispose();
      if (!merged) return;
      const mesh = new THREE.Mesh(track(merged), mat);
      mesh.renderOrder = order;
      scene.add(mesh);
    };
    addMerged(earth, emissive(lin('#B5966B'), { opacity: 0.2 }), 2);
    addMerged(moss, emissive(PENCIL.olive, { opacity: 0.16 }), 2);
    addMerged(ochre, emissive(PENCIL.ochre, { opacity: 0.46 }), 2);
    addMerged(teal, emissive(PENCIL.teal, { opacity: 0.42 }), 2);
    addMerged(stone, emissive(WASHI_AGED, { opacity: 0.4 }), 2);

    // Centre emblem painted on the crossroads
    const tex = createEmblemTexture();
    disposables.push(tex);
    const mat = track(
      new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
      }),
    );
    const emblem = new THREE.Mesh(track(new THREE.PlaneGeometry(11.4, 11.4)), mat);
    emblem.rotation.x = -Math.PI / 2;
    emblem.position.y = 0.045;
    emblem.renderOrder = 3;
    scene.add(emblem);
  }

  // ------------------------------------------------------------------ cordyceps creep decals
  {
    const creepTex = createCreepTexture();
    disposables.push(creepTex);
    const creepGeo = track(new THREE.PlaneGeometry(1, 1));
    creepGeo.rotateX(-Math.PI / 2);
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
    const placeDecal = (xc: number, zc: number, corner: number): void => {
      const sx = corner % 2 === 0 ? -1 : 1;
      const sz = corner < 2 ? -1 : 1;
      const size = 2.4 + decalRng() * 1.8;
      const mesh = new THREE.Mesh(creepGeo, creepMat);
      mesh.position.set(
        xc + sx * (BLOCK_HALF + 0.5 + decalRng() * 1.4),
        0.046 + decalRng() * 0.014,
        zc + sz * (BLOCK_HALF + 0.5 + decalRng() * 1.4),
      );
      mesh.rotation.y = decalRng() * TAU;
      mesh.scale.set(size, 1, size * (0.82 + decalRng() * 0.36));
      mesh.renderOrder = 1;
      scene.add(mesh);
    };
    // One decal per block corner zone (16), plus a second on 8 shuffled blocks = 24.
    blocks.forEach(([xc, zc], bi) => {
      const c1 = Math.floor(decalRng() * 4);
      placeDecal(xc, zc, c1);
      if (bi < 8) placeDecal(xc, zc, (c1 + 1 + Math.floor(decalRng() * 3)) % 4);
    });
  }

  // ------------------------------------------------------------------ buildings + landmarks
  const buildings = createBuildings(scene);
  const landmarks = createLandmarks(scene);

  // ------------------------------------------------------------------ stone street lanterns, gates
  {
    const stoneMat = track(createWashMaterial({ baseColor: 0x8f8268 }));
    const lampParts: THREE.BufferGeometry[] = [];
    const addLampPart = (g: THREE.BufferGeometry, y: number, ry = 0) => {
      if (ry) g.rotateY(ry);
      g.translate(0, y, 0);
      lampParts.push(g);
    };
    addLampPart(new THREE.CylinderGeometry(0.42, 0.54, 0.28, 8), 0.14);
    addLampPart(new THREE.CylinderGeometry(0.14, 0.19, 0.85, 8), 0.7);
    addLampPart(new THREE.BoxGeometry(0.58, 0.1, 0.58), 1.17);
    addLampPart(new THREE.ConeGeometry(0.58, 0.42, 4), 1.96, Math.PI / 4);
    addLampPart(new THREE.SphereGeometry(0.1, 8, 6), 2.24);
    const lampGeo = track(mergeGeometries(lampParts, false)!);
    for (const g of lampParts) g.dispose();
    const chamberGeo = track(new THREE.BoxGeometry(0.36, 0.44, 0.36));
    chamberGeo.translate(0, 1.45, 0);
    const chamberMat = track(new THREE.MeshBasicMaterial({ color: 0xffd98a, fog: true }));
    const lampCount = LAMP_POSTS.length;
    const bodies = new THREE.InstancedMesh(lampGeo, stoneMat, lampCount);
    const chambers = new THREE.InstancedMesh(chamberGeo, chamberMat, lampCount);
    const lampM = new THREE.Matrix4();
    const lampQ = new THREE.Quaternion();
    const lampUp = new THREE.Vector3(0, 1, 0);
    const lampP = new THREE.Vector3();
    const lampS = new THREE.Vector3(1, 1, 1);
    LAMP_POSTS.forEach((lamp, i) => {
      lampP.set(lamp.x, 0, lamp.z);
      lampQ.setFromAxisAngle(lampUp, lamp.rotY);
      lampM.compose(lampP, lampQ, lampS);
      bodies.setMatrixAt(i, lampM);
      chambers.setMatrixAt(i, lampM);
    });
    bodies.frustumCulled = false;
    chambers.frustumCulled = false;
    bodies.castShadow = true;
    scene.add(bodies);
    scene.add(chambers);

    // Two vermilion torii spanning the central avenue (pillars keep the original collision footprint).
    const gateMat = track(createWashMaterial({ baseColor: 0xc8402a }));
    const gateInkMat = track(createWashMaterial({ baseColor: 0x1a1714 }));
    const gateGoldMat = track(new THREE.MeshBasicMaterial({ color: 0xc8963e }));
    const gatePaperMat = track(new THREE.MeshBasicMaterial({ color: 0xf1e6cc }));
    const toriiPart = (parent: THREE.Group, geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, rz = 0) => {
      const m = new THREE.Mesh(track(geo), mat);
      m.position.set(x, y, z);
      if (rz) m.rotation.z = rz;
      parent.add(m);
      return m;
    };
    for (const gz of GATE_Z) {
      const gate = new THREE.Group();
      gate.position.set(0, 0, gz);
      for (const side of [-1, 1]) {
        toriiPart(gate, new THREE.BoxGeometry(0.6, 8.8, 0.6), gateMat, side * GATE_PILLAR_X, 4.4, 0);
        toriiPart(gate, new THREE.CylinderGeometry(0.62, 0.72, 0.9, 10), gateInkMat, side * GATE_PILLAR_X, 0.45, 0);
        toriiPart(gate, new THREE.CylinderGeometry(0.46, 0.52, 0.34, 10), gateInkMat, side * GATE_PILLAR_X, 8.45, 0);
      }
      // Nuki tie beam.
      toriiPart(gate, new THREE.BoxGeometry(11.4, 0.46, 0.5), gateMat, 0, 6.6, 0);
      // Shimaki + curved kasagi lintel with upturned ends.
      toriiPart(gate, new THREE.BoxGeometry(12.0, 0.4, 0.78), gateMat, 0, 8.5, 0);
      toriiPart(gate, new THREE.BoxGeometry(8.6, 0.48, 0.98), gateInkMat, 0, 8.95, 0);
      for (const side of [-1, 1]) {
        toriiPart(gate, new THREE.BoxGeometry(2.3, 0.48, 0.98), gateInkMat, side * 4.95, 9.16, 0, side * 0.2);
        toriiPart(gate, new THREE.BoxGeometry(0.7, 0.36, 0.94), gateInkMat, side * 6.28, 9.46, 0, side * 0.34);
      }
      // Centre tablet (gakuzuka) with gold crest.
      toriiPart(gate, new THREE.BoxGeometry(1.1, 1.2, 0.22), gateInkMat, 0, 7.55, 0);
      toriiPart(gate, new THREE.BoxGeometry(0.8, 0.86, 0.26), gateGoldMat, 0, 7.55, 0);
      // Shimenawa rope with hanging paper streamers under the nuki.
      toriiPart(gate, new THREE.CylinderGeometry(0.11, 0.13, 8.2, 8), gatePaperMat, 0, 6.12, 0.05).rotation.z = Math.PI / 2;
      for (let k = -2; k <= 2; k++) {
        const sx = k * 1.5;
        toriiPart(gate, new THREE.BoxGeometry(0.2, 0.42, 0.05), gatePaperMat, sx, 5.86, 0.1, 0.18);
        toriiPart(gate, new THREE.BoxGeometry(0.2, 0.42, 0.05), gatePaperMat, sx + 0.1, 5.46, 0.1, -0.18);
      }
      // Hanging paper lanterns on the pillars.
      for (const side of [-1, 1]) {
        const lx = side * (GATE_PILLAR_X - 0.62);
        toriiPart(gate, new THREE.BoxGeometry(0.5, 0.08, 0.08), gateInkMat, lx, 5.4, 0);
        toriiPart(gate, new THREE.CylinderGeometry(0.24, 0.24, 0.62, 10), gateGoldMat, lx, 4.98, 0);
        toriiPart(gate, new THREE.BoxGeometry(0.3, 0.07, 0.3), gateInkMat, lx, 5.3, 0);
        toriiPart(gate, new THREE.BoxGeometry(0.26, 0.07, 0.26), gateInkMat, lx, 4.66, 0);
      }
      scene.add(gate);
    }
  }

  // ------------------------------------------------------------------ woodblock signboards
  const signs: Array<{ mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; base: number; phase: number }> = [];
  {
    const defs: Array<{ variant: 'sector' | 'city' | 'warning'; pos: [number, number, number]; size: [number, number]; rotY: number }> = [
      { variant: 'sector', pos: [0, 13.5, 0], size: [16, 8], rotY: 0 },
      { variant: 'city', pos: [-34, 10.5, 17], size: [11, 5.5], rotY: Math.PI / 2 },
      { variant: 'warning', pos: [34, 10.5, -17], size: [10, 5], rotY: -Math.PI / 2 },
      { variant: 'city', pos: [-17, 11, -34], size: [11, 5.5], rotY: 0 },
      { variant: 'sector', pos: [17, 11, 34], size: [11, 5.5], rotY: Math.PI },
      { variant: 'warning', pos: [17, 8.6, 17], size: [7.4, 3.7], rotY: 0 },
    ];
    const frameMat = track(new THREE.MeshBasicMaterial({ color: 0x3a2416 })); // lacquered timber mount
    defs.forEach((d, i) => {
      const tex = createSignTexture(d.variant);
      disposables.push(tex);
      const mat = track(
        new THREE.MeshBasicMaterial({
          map: tex,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          fog: true,
        }),
      );
      const mesh = new THREE.Mesh(track(new THREE.PlaneGeometry(d.size[0], d.size[1])), mat);
      mesh.position.set(d.pos[0], d.pos[1], d.pos[2]);
      mesh.rotation.y = d.rotY;
      mesh.renderOrder = 7;
      scene.add(mesh);
      const frame = new THREE.Mesh(track(new THREE.PlaneGeometry(d.size[0] + 0.8, d.size[1] + 0.8)), frameMat);
      frame.position.copy(mesh.position);
      frame.rotation.y = d.rotY;
      frame.translateZ(-0.08);
      scene.add(frame);
      signs.push({ mesh, mat, base: 1.0, phase: i * 1.7 });
    });
  }

  // ------------------------------------------------------------------ district beacons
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
    const pedestalMat = track(createWashMaterial({ baseColor: 0x8f4a32 }));
    const beamVertex = /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `;
    const beamFragment = /* glsl */ `
      uniform float uTime;
      uniform float uIntensity;
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        float v = vUv.y;
        float fade = smoothstep(0.0, 0.05, v) * (1.0 - smoothstep(0.55, 1.0, v));
        float streak = 0.72 + 0.28 * sin(vUv.x * 42.0 + uTime * 2.2 + v * 14.0);
        float pulse = 0.75 + 0.25 * sin(v * 30.0 - uTime * 3.5);
        // Painted paper ribbon: flat pigment with dry-brush gaps, normal blending.
        float a = fade * streak * pulse * 0.42 * uIntensity;
        gl_FragColor = vec4(uColor, clamp(a, 0.0, 0.72));
      }
    `;
    DISTRICTS.forEach((d, i) => {
      const group = new THREE.Group();
      group.position.set(d.x, 0, d.z);
      group.add(new THREE.Mesh(pedestalGeo, pedestalMat));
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
  }

  // ------------------------------------------------------------------ environment map
  {
    const envScene = new THREE.Scene();
    const envSky = new THREE.Mesh(
      new THREE.SphereGeometry(40, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xe4d5b4, side: THREE.BackSide }),
    );
    envScene.add(envSky);
    const panel = (hex: string, x: number, y: number, z: number, w: number, h: number) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: hex, side: THREE.DoubleSide }));
      m.position.set(x, y, z);
      m.lookAt(0, 0, 0);
      envScene.add(m);
    };
    panel('#2c4666', -10, 9, -6, 5, 14);
    panel('#c8402a', 12, 6, -4, 4, 8);
    panel('#1f4e79', 2, 10, 12, 10, 3);
    panel('#f8f0dd', 0, 20, 0, 18, 18);
    panel('#c8963e', -12, 3, 10, 8, 5);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(envScene, 0.035).texture;
    scene.environment = envTex;
    scene.environmentIntensity = 0.35;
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
  const fog = scene.fog as THREE.FogExp2;
  const curSky: SkyPalette = {
    top: initial.top.clone(),
    mid: initial.mid.clone(),
    horizon: initial.horizon.clone(),
    paper: initial.paper.clone(),
    ink: initial.ink.clone(),
    gold: initial.gold.clone(),
    fog: initial.fog.clone(),
    sun: initial.sun.clone(),
    hemiSky: initial.hemiSky.clone(),
    hemiGround: initial.hemiGround.clone(),
    sunIntensity: initial.sunIntensity,
    hemiIntensity: initial.hemiIntensity,
    fogDensity: initial.fogDensity,
  };
  const lerpPalette = (dt: number, playerPos: THREE.Vector3) => {
    let nearest = 0;
    let best = Infinity;
    for (let i = 0; i < DISTRICTS.length; i++) {
      const d = DISTRICTS[i]!;
      const dx = playerPos.x - d.x;
      const dz = playerPos.z - d.z;
      // Slight bias keeps the spawn/menu in Vermilion Bridge's golden hour.
      const dist = (dx * dx + dz * dz) * (d.boss ? 1.25 : 1);
      if (dist < best) {
        best = dist;
        nearest = i;
      }
    }
    const pal = SKY_PALETTES[nearest]!;
    const k = 1 - Math.exp(-dt * 2.2);
    curSky.top.lerp(pal.top, k);
    curSky.mid.lerp(pal.mid, k);
    curSky.horizon.lerp(pal.horizon, k);
    curSky.paper.lerp(pal.paper, k);
    curSky.ink.lerp(pal.ink, k);
    curSky.gold.lerp(pal.gold, k);
    curSky.fog.lerp(pal.fog, k);
    curSky.sun.lerp(pal.sun, k);
    curSky.hemiSky.lerp(pal.hemiSky, k);
    curSky.hemiGround.lerp(pal.hemiGround, k);
    curSky.sunIntensity += (pal.sunIntensity - curSky.sunIntensity) * k;
    curSky.hemiIntensity += (pal.hemiIntensity - curSky.hemiIntensity) * k;
    curSky.fogDensity += (pal.fogDensity - curSky.fogDensity) * k;

    skyUniforms.uTop.value.copy(curSky.top);
    skyUniforms.uMid.value.copy(curSky.mid);
    skyUniforms.uHorizon.value.copy(curSky.horizon);
    skyUniforms.uPaper.value.copy(curSky.paper);
    skyUniforms.uInk.value.copy(curSky.ink);
    skyUniforms.uGold.value.copy(curSky.gold);
    fog.color.copy(curSky.fog);
    fog.density = curSky.fogDensity;
    sun.color.copy(curSky.sun);
    sun.intensity = curSky.sunIntensity;
    hemi.color.copy(curSky.hemiSky);
    hemi.groundColor.copy(curSky.hemiGround);
    hemi.intensity = curSky.hemiIntensity;
  };

  const applyBeaconVisual = (b: (typeof beacons)[number], immediate: boolean) => {
    b.target = BEACON_INTENSITY[b.state];
    if (immediate) b.cur = b.target;
    const rgb = BEACON_COLORS[b.state];
    const k = b.cur;
    tmpColor.setRGB(rgb[0] * k, rgb[1] * k, rgb[2] * k);
    b.ringMat.color.copy(tmpColor);
    b.innerMat.color.copy(tmpColor);
    const ck = 0.75 + b.cur * 0.3;
    tmpColor.setRGB(rgb[0] * ck, rgb[1] * ck, rgb[2] * ck);
    b.crystalMat.color.copy(tmpColor);
    tmpColor.setRGB(rgb[0] * 0.85, rgb[1] * 0.85, rgb[2] * 0.85);
    b.haloMat.color.copy(tmpColor);
    b.haloMat.opacity = clamp(0.16 + b.cur * 0.22, 0, 0.5);
    b.ringMat.opacity = clamp(0.55 + b.cur * 0.4, 0, 1);
    b.innerMat.opacity = clamp(0.45 + b.cur * 0.5, 0, 1);
    tmpColor.setRGB(INDIGO[0], INDIGO[1], INDIGO[2]);
    b.discMat.color.copy(tmpColor);
    b.discMat.opacity = clamp(0.1 + b.cur * 0.12, 0, 0.32);
    tmpColor.setRGB(rgb[0] * 0.9, rgb[1] * 0.9, rgb[2] * 0.9);
    (b.beamMat.uniforms.uColor!.value as THREE.Color).copy(tmpColor);
  };
  beacons.forEach((b) => applyBeaconVisual(b, true));

  const world: World = {
    update(dt, elapsed, playerPos, pulse) {
      sky.position.set(playerPos.x, 0, playerPos.z);
      skyUniforms.uTime.value = elapsed;
      lerpPalette(dt, playerPos);
      sun.position.set(playerPos.x + SUN_OFFSET.x, SUN_OFFSET.y, playerPos.z + SUN_OFFSET.z);
      sun.target.position.set(playerPos.x, 0, playerPos.z);
      sun.target.updateMatrixWorld();
      landmarks.update(dt, elapsed);
      // Steady paper-lantern light (no flicker): gentle breathing only.
      centerLight.intensity = 12 * (0.94 + 0.06 * Math.sin(elapsed * 1.4));
      plazaLight.intensity = 12 * (0.94 + 0.06 * Math.sin(elapsed * 1.1 + 1.3));
      for (const s of signs) {
        s.mat.opacity = s.base;
        s.mesh.position.y += Math.sin(elapsed * 0.9 + s.phase) * 0.0012;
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
        b.beamMat.uniforms.uTime!.value = elapsed + b.phase;
        b.beamMat.uniforms.uIntensity!.value = b.cur * (0.9 + pulse * 0.4);
      }
    },
    setQuality(q) {
      if (sun.shadow.mapSize.x !== q.shadow) {
        sun.shadow.mapSize.set(q.shadow, q.shadow);
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
      }
      for (const b of beacons) b.beam.visible = q.beams;
    },
    setBeaconState(index, state) {
      const b = beacons[index];
      if (!b) return;
      b.state = state;
      applyBeaconVisual(b, false);
    },
    dispose() {
      for (const d of disposables) d.dispose();
      buildings.dispose();
      landmarks.dispose();
    },
  };

  return world;
}
