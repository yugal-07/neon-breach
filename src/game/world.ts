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
  createWindowTexture,
} from './textures';
import { clamp, makeRng, setColorHDR, TAU } from './utils';

export interface World {
  update(dt: number, elapsed: number, playerPos: THREE.Vector3, pulse: number): void;
  setQuality(q: QualitySettings): void;
  setBeaconState(index: number, state: BeaconState): void;
  dispose(): void;
}

type RGB = [number, number, number];
/** Muted coloured-pencil palette: muted teal, prussian, ochre, terracotta, olive, warm cream. */
const PENCIL: Record<'teal' | 'prussian' | 'ochre' | 'terracotta' | 'olive' | 'cream', RGB> = {
  teal: [0.38, 1.38, 1.3],
  prussian: [0.32, 0.68, 1.42],
  ochre: [1.85, 1.25, 0.46],
  terracotta: [1.9, 0.82, 0.46],
  olive: [1.05, 1.15, 0.42],
  cream: [1.3, 1.18, 0.92],
};

// Beacon states read through the sketch pass hue ramp (anime.ts): ~0deg = brick red,
// ~40deg = gold/ochre, ~90deg = moss green.
const BEACON_COLORS: Record<BeaconState, RGB> = {
  locked: [1.0, 0.24, 0.2], // dim brick red (not captured, still locked)
  available: [2.6, 0.25, 0.22], // bright brick red (not captured, awaiting capture)
  active: [2.6, 1.9, 0.25], // gold yellow (being captured)
  cleared: [1.2, 2.2, 0.2], // moss green (cleared)
};
const BEACON_INTENSITY: Record<BeaconState, number> = {
  locked: 0.5,
  available: 1.0,
  active: 1.55,
  cleared: 0.95,
};

export function createWorld(scene: THREE.Scene, renderer: THREE.WebGLRenderer): World {
  const rng = makeRng(20890417);
  const disposables: Array<{ dispose(): void }> = [];
  const track = <T extends { dispose(): void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  // Dense cold night haze; buildings dissolve into the dark.
  scene.fog = new THREE.FogExp2(0x05070c, 0.0115);
  // ------------------------------------------------------------------ sky
  const skyUniforms = {
    uTop: { value: new THREE.Color('#010204') },
    uMid: { value: new THREE.Color('#070912') },
    uHorizon: { value: new THREE.Color('#43161a') },
    uGlow: { value: new THREE.Color('#c23a2b') },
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
      uniform vec3 uGlow;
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
        float h = clamp(d.y, -0.25, 1.0);

        // Night gradient: ink zenith into a bruised blood horizon.
        vec3 col = mix(uHorizon, uMid, smoothstep(-0.02, 0.22, h));
        col = mix(col, uTop, smoothstep(0.12, 0.66, h));

        // Stained horizon glow.
        float horizonBand = pow(1.0 - clamp(abs(d.y), 0.0, 1.0), 5.0);
        col += uGlow * horizonBand * 0.3;

        // Sparse cold stars in the upper dark.
        vec2 sp = floor((d.xz / (abs(d.y) + 0.35)) * 130.0);
        float star = step(0.9982, hash21(sp)) * smoothstep(0.18, 0.52, h);
        float twinkle = 0.55 + 0.45 * sin(uTime * 1.7 + hash21(sp) * 6.2831);
        col += vec3(0.72, 0.76, 0.82) * star * twinkle * 0.6;

        // Blood moon with mottled surface and sickly halo.
        vec3 moonDir = normalize(vec3(-0.4, 0.34, -0.85));
        float ang = acos(clamp(dot(d, moonDir), -1.0, 1.0));
        float disc = smoothstep(0.072, 0.064, ang);
        float halo = smoothstep(0.42, 0.0, ang);
        float mottle = 0.76 + 0.24 * fbm(d.xy * 26.0 + 4.0);
        vec3 moonCol = mix(vec3(0.82, 0.12, 0.09), vec3(1.0, 0.68, 0.46), smoothstep(0.015, 0.07, ang)) * mottle;
        col = mix(col, moonCol, disc);
        col += vec3(0.46, 0.08, 0.05) * halo * halo * 0.5;

        // Ragged drifting clouds veiling the moon.
        vec2 cp = d.xz / max(d.y + 0.32, 0.18) * 1.35 + vec2(uTime * 0.011, uTime * 0.004);
        float cloud = fbm(cp) + 0.35 * fbm(cp * 2.3 - 1.7);
        float cloudMask = smoothstep(0.55, 0.86, cloud) * smoothstep(-0.04, 0.45, h);
        col = mix(col, vec3(0.016, 0.02, 0.032), cloudMask * 0.82);

        gl_FragColor = vec4(col, 1.0);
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
  const hemi = new THREE.HemisphereLight(0x30405a, 0x04050a, 0.42);
  scene.add(hemi);

  const SUN_OFFSET = new THREE.Vector3(-18, 24, -34);
  const sun = new THREE.DirectionalLight(0xbfd0e8, 1.45);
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

  const centerLight = new THREE.PointLight(0x74d6c2, 30, 32, 1.8);
  centerLight.position.set(0, 7.5, 0);
  scene.add(centerLight);
  const plazaLight = new THREE.PointLight(0xd24a35, 32, 28, 1.8);
  plazaLight.position.set(17, 8, 17);
  scene.add(plazaLight);

  // ------------------------------------------------------------------ distant skyline
  const winTex = createWindowTexture();
  winTex.wrapS = THREE.RepeatWrapping;
  winTex.wrapT = THREE.RepeatWrapping;
  disposables.push(winTex);
  {
    const count = 112;
    const geo = track(new THREE.BoxGeometry(1, 1, 1));
    geo.translate(0, 0.5, 0);
    const mat = track(
      new THREE.MeshBasicMaterial({
        map: winTex,
        color: 0xffffff,
        fog: true,
      }),
    );
    const city = new THREE.InstancedMesh(geo, mat, count);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const tint = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const ang = rng() * TAU;
      const radius = 88 + rng() * 78;
      const w = 7 + rng() * 10;
      const d = 7 + rng() * 10;
      const h = 34 + rng() * rng() * 118;
      p.set(Math.sin(ang) * radius, -24, Math.cos(ang) * radius);
      q.setFromAxisAngle(up, ang + (rng() - 0.5) * 0.8);
      s.set(w, h, d);
      m.compose(p, q, s);
      city.setMatrixAt(i, m);
      const tintV = 0.5 + rng() * 0.6;
      tint.setRGB(tintV * 0.32, tintV * 0.35, tintV * 0.48);
      city.setColorAt(i, tint);
    }
    city.instanceMatrix.needsUpdate = true;
    if (city.instanceColor) city.instanceColor.needsUpdate = true;
    city.frustumCulled = false;
    scene.add(city);

    const groundMat = track(new THREE.MeshBasicMaterial({ color: 0x07080f, fog: true }));
    const ground = new THREE.Mesh(track(new THREE.PlaneGeometry(1600, 1600)), groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -24.05;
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
      new THREE.MeshStandardMaterial({
        map: streetTex.map,
        roughnessMap: streetTex.roughnessMap,
        color: 0x929aa6,
        roughness: 0.94,
        metalness: 0.07,
        envMapIntensity: 0.25,
      }),
    );
    const floor = new THREE.Mesh(geo, mat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    // Platform underside skirt
    const skirtMat = track(new THREE.MeshStandardMaterial({ color: 0x0d1118, roughness: 0.55, metalness: 0.8 }));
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
    const c = new THREE.Color();
    setColorHDR(c, rgb[0], rgb[1], rgb[2]);
    return track(
      new THREE.MeshBasicMaterial({
        color: c,
        toneMapped: false,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        ...opts,
      }),
    );
  };

  // ---- road markings, crosswalks, block borders
  {
    const ochre: THREE.BufferGeometry[] = [];
    const teal: THREE.BufferGeometry[] = [];
    const cream: THREE.BufferGeometry[] = [];
    const addFlat = (list: THREE.BufferGeometry[], w: number, h: number, x: number, y: number, z: number, rot = 0) => {
      const g = new THREE.PlaneGeometry(w, h);
      g.rotateX(-Math.PI / 2);
      if (rot) g.rotateY(rot);
      g.translate(x, y, z);
      list.push(g);
    };
    const streetCenters = [-34, 0, 34];
    // Dashed avenue centre lines
    for (const s of streetCenters) {
      for (let t = -62; t <= 62; t += 4.6) {
        let skip = false;
        for (const ix of streetCenters) if (Math.abs(t - ix) < 7.6) skip = true;
        if (!skip) {
          addFlat(ochre, 0.18, 2.3, s, 0.03, t);
          addFlat(ochre, 2.3, 0.18, t, 0.03, s);
        }
      }
    }
    // Crosswalks at the 9 intersections
    for (const ix of streetCenters) {
      for (const iz of streetCenters) {
        for (const side of [-1, 1]) {
          for (let k = -2; k <= 2; k++) {
            // crossings across the north/south arms
            addFlat(cream, 0.55, 2.2, ix + k * 1.25, 0.032, iz + side * 7.2);
            // crossings across the east/west arms
            addFlat(cream, 2.2, 0.55, ix + side * 7.2, 0.032, iz + k * 1.25);
          }
        }
      }
    }
    // Block curb outlines
    const districtKeys = new Set(DISTRICTS.map((d) => `${d.x},${d.z}`));
    for (const zc of BLOCK_CENTERS) {
      for (const xc of BLOCK_CENTERS) {
        const list = districtKeys.has(`${xc},${zc}`) ? ochre : teal;
        const b = BLOCK_HALF;
        addFlat(list, b * 2, 0.12, xc, 0.04, zc - b);
        addFlat(list, b * 2, 0.12, xc, 0.04, zc + b);
        addFlat(list, 0.12, b * 2, xc - b, 0.04, zc);
        addFlat(list, 0.12, b * 2, xc + b, 0.04, zc);
      }
    }
    // Platform edge rim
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
    addMerged(ochre, emissive(PENCIL.ochre, { opacity: 0.5 }), 2);
    addMerged(teal, emissive(PENCIL.teal, { opacity: 0.55 }), 2);
    addMerged(cream, emissive(PENCIL.cream, { opacity: 0.26 }), 2);

    // Centre emblem painted on the crossroads
    const tex = createEmblemTexture();
    disposables.push(tex);
    const mat = track(
      new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: 0.82,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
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
        toneMapped: false,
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

  // ------------------------------------------------------------------ buildings
  const buildings = createBuildings(scene);

  // ------------------------------------------------------------------ street lamps, gates
  {
    const lampMat = track(new THREE.MeshStandardMaterial({ color: 0x151a24, roughness: 0.42, metalness: 0.85 }));
    const poleGeo = track(new THREE.BoxGeometry(0.14, 6.4, 0.14));
    poleGeo.translate(0, 3.2, 0);
    const capGeo = track(new THREE.BoxGeometry(1.6, 0.1, 0.24));
    capGeo.translate(0.66, 6.42, 0);
    const capMatA = emissive(PENCIL.teal, { opacity: 1 });
    const capMatB = emissive(PENCIL.ochre, { opacity: 1 });
    const mats: THREE.Matrix4[] = [];
    const quats: THREE.Quaternion[] = [];
    const colorsArr: number[] = [];
    const up = new THREE.Vector3(0, 1, 0);
    const addLamp = (x: number, z: number, rotY: number, alt: boolean) => {
      mats.push(new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), new THREE.Quaternion().setFromAxisAngle(up, rotY), new THREE.Vector3(1, 1, 1)));
      quats.push(new THREE.Quaternion());
      colorsArr.push(alt ? 1 : 0);
    };
    for (const lamp of LAMP_POSTS) addLamp(lamp.x, lamp.z, lamp.rotY, lamp.alt);
    const poles = new THREE.InstancedMesh(poleGeo, lampMat, mats.length);
    const capsA: THREE.Matrix4[] = [];
    const capsB: THREE.Matrix4[] = [];
    const tmpM = new THREE.Matrix4();
    for (let i = 0; i < mats.length; i++) {
      poles.setMatrixAt(i, mats[i]!);
      if (colorsArr[i]) capsB.push(mats[i]!);
      else capsA.push(mats[i]!);
    }
    poles.frustumCulled = false;
    scene.add(poles);
    if (capsA.length) {
      const im = new THREE.InstancedMesh(capGeo, capMatA, capsA.length);
      capsA.forEach((m, i) => im.setMatrixAt(i, m));
      im.frustumCulled = false;
      scene.add(im);
    }
    if (capsB.length) {
      const im = new THREE.InstancedMesh(capGeo, capMatB, capsB.length);
      capsB.forEach((m, i) => im.setMatrixAt(i, m));
      im.frustumCulled = false;
      scene.add(im);
    }
    void quats;
    void tmpM;

    // Two district gates spanning the central avenue
    const gateMat = track(new THREE.MeshStandardMaterial({ color: 0x151a24, roughness: 0.4, metalness: 0.85, envMapIntensity: 0.9 }));
    for (const gz of GATE_Z) {
      const gate = new THREE.Group();
      gate.position.set(0, 0, gz);
      for (const side of [-1, 1]) {
        const pillar = new THREE.Mesh(track(new THREE.BoxGeometry(0.6, 8.8, 0.6)), gateMat);
        pillar.position.set(side * GATE_PILLAR_X, 4.4, 0);
        gate.add(pillar);
        const strip = new THREE.Mesh(track(new THREE.BoxGeometry(0.09, 6.2, 0.09)), emissive(PENCIL.teal, { opacity: 1 }));
        strip.position.set(side * (GATE_PILLAR_X - 0.3), 4.4, 0);
        gate.add(strip);
      }
      const beam = new THREE.Mesh(track(new THREE.BoxGeometry(11.2, 0.55, 0.7)), gateMat);
      beam.position.set(0, 8.8, 0);
      gate.add(beam);
      const beamStrip = new THREE.Mesh(track(new THREE.BoxGeometry(10.4, 0.12, 0.12)), emissive(PENCIL.terracotta, { opacity: 1 }));
      beamStrip.position.set(0, 8.5, 0);
      gate.add(beamStrip);
      scene.add(gate);
    }
  }

  // ------------------------------------------------------------------ holo billboards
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
    const frameMat = track(
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.22, 0.4, 0.52), transparent: true, opacity: 0.5 }),
    );
    defs.forEach((d, i) => {
      const tex = createSignTexture(d.variant);
      disposables.push(tex);
      const mat = track(
        new THREE.MeshBasicMaterial({
          map: tex,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          toneMapped: false,
          side: THREE.DoubleSide,
          fog: false,
        }),
      );
      const mesh = new THREE.Mesh(track(new THREE.PlaneGeometry(d.size[0], d.size[1])), mat);
      mesh.position.set(d.pos[0], d.pos[1], d.pos[2]);
      mesh.rotation.y = d.rotY;
      mesh.renderOrder = 7;
      scene.add(mesh);
      const frame = new THREE.Mesh(track(new THREE.PlaneGeometry(d.size[0] + 0.6, d.size[1] + 0.6)), frameMat);
      frame.position.copy(mesh.position);
      frame.rotation.y = d.rotY;
      frame.translateZ(-0.08);
      scene.add(frame);
      signs.push({ mesh, mat, base: 0.86, phase: i * 1.7 });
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
    const crystalGeo = track(new THREE.OctahedronGeometry(0.55, 0));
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
        float a = fade * streak * pulse * 0.34 * uIntensity;
        gl_FragColor = vec4(uColor * a * 1.5, 1.0);
      }
    `;
    DISTRICTS.forEach((d, i) => {
      const group = new THREE.Group();
      group.position.set(d.x, 0, d.z);
      const ringMat = track(
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(),
          toneMapped: false,
          transparent: true,
          opacity: 0.9,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
          fog: false,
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
          color: new THREE.Color(0.2, 0.38, 0.6),
          toneMapped: false,
          transparent: true,
          opacity: 0.1,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
          fog: false,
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
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
          fog: false,
          uniforms: {
            uTime: { value: 0 },
            uIntensity: { value: 0.8 },
            uColor: { value: new THREE.Color(PENCIL.teal[0], PENCIL.teal[1], PENCIL.teal[2]) },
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
          toneMapped: false,
          transparent: true,
          opacity: 0.92,
          depthWrite: false,
          fog: false,
        }),
      );
      const crystal = new THREE.Mesh(crystalGeo, crystalMat);
      crystal.position.y = 2.45;
      crystal.scale.set(0.55, 0.95, 0.55);
      group.add(crystal);

      const haloMat = track(
        new THREE.SpriteMaterial({
          map: glowTex,
          color: new THREE.Color(PENCIL.teal[0], PENCIL.teal[1], PENCIL.teal[2]),
          transparent: true,
          opacity: 0.6,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          fog: false,
        }),
      );
      const halo = new THREE.Sprite(haloMat);
      halo.position.y = 2.45;
      halo.scale.setScalar(4.8);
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
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.022, 0.024, 0.034), side: THREE.BackSide }),
    );
    envScene.add(envSky);
    const panel = (rgb: [number, number, number], x: number, y: number, z: number, w: number, h: number) => {
      const c = new THREE.Color();
      setColorHDR(c, rgb[0], rgb[1], rgb[2]);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide }));
      m.position.set(x, y, z);
      m.lookAt(0, 0, 0);
      envScene.add(m);
    };
    panel(PENCIL.teal, -10, 9, -6, 5, 14);
    panel(PENCIL.terracotta, 12, 6, -4, 4, 8);
    panel(PENCIL.prussian, 2, 10, 12, 10, 3);
    panel(PENCIL.cream, 0, 20, 0, 18, 18);
    panel(PENCIL.ochre, -12, 3, 10, 8, 5);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(envScene, 0.035).texture;
    scene.environment = envTex;
    scene.environmentIntensity = 0.3;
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

  const applyBeaconVisual = (b: (typeof beacons)[number], immediate: boolean) => {
    b.target = BEACON_INTENSITY[b.state];
    if (immediate) b.cur = b.target;
    const rgb = BEACON_COLORS[b.state];
    const k = b.cur;
    setColorHDR(tmpColor, rgb[0] * k, rgb[1] * k, rgb[2] * k);
    b.ringMat.color.copy(tmpColor);
    b.innerMat.color.copy(tmpColor);
    const ck = 0.4 + b.cur * 0.35;
    setColorHDR(tmpColor, rgb[0] * ck, rgb[1] * ck, rgb[2] * ck);
    b.crystalMat.color.copy(tmpColor);
    setColorHDR(tmpColor, rgb[0] * 0.3, rgb[1] * 0.3, rgb[2] * 0.3);
    b.haloMat.color.copy(tmpColor);
    b.haloMat.opacity = clamp(0.18 + b.cur * 0.26, 0, 0.6);
    b.ringMat.opacity = clamp(0.45 + b.cur * 0.55, 0, 1);
    b.innerMat.opacity = clamp(0.4 + b.cur * 0.6, 0, 1);
    setColorHDR(tmpColor, rgb[0] * 0.4, rgb[1] * 0.4, rgb[2] * 0.4);
    b.discMat.color.copy(tmpColor);
    b.discMat.opacity = clamp(0.1 + b.cur * 0.18, 0, 0.5);
    setColorHDR(tmpColor, rgb[0] * 0.22, rgb[1] * 0.22, rgb[2] * 0.22);
    (b.beamMat.uniforms.uColor!.value as THREE.Color).copy(tmpColor);
  };
  beacons.forEach((b) => applyBeaconVisual(b, true));

  const world: World = {
    update(dt, elapsed, playerPos, pulse) {
      sky.position.set(playerPos.x, 0, playerPos.z);
      skyUniforms.uTime.value = elapsed;
      sun.position.set(playerPos.x + SUN_OFFSET.x, SUN_OFFSET.y, playerPos.z + SUN_OFFSET.z);
      sun.target.position.set(playerPos.x, 0, playerPos.z);
      sun.target.updateMatrixWorld();
      const flickA =
        0.76 + 0.16 * Math.sin(elapsed * 11.3) * Math.sin(elapsed * 2.7) + (Math.sin(elapsed * 37.0) > 0.96 ? -0.34 : 0);
      centerLight.intensity = 30 * flickA;
      const flickB =
        0.7 + 0.18 * Math.sin(elapsed * 8.7 + 1.3) + (Math.sin(elapsed * 29.0 + 4.0) > 0.965 ? -0.38 : 0);
      plazaLight.intensity = 32 * flickB;
      for (const s of signs) {
        const flick = 0.74 + 0.16 * Math.sin(elapsed * 2.1 + s.phase) + (Math.sin(elapsed * 37 + s.phase * 9) > 0.975 ? -0.5 : 0);
        s.mat.opacity = s.base * flick;
        s.mesh.position.y += Math.sin(elapsed * 0.9 + s.phase) * 0.0012;
      }
      for (const b of beacons) {
        if (Math.abs(b.cur - b.target) > 0.001) {
          b.cur += (b.target - b.cur) * Math.min(1, dt * 5);
          applyBeaconVisual(b, false);
        }
        b.crystal.rotation.y = elapsed * 1.4 + b.phase;
        b.crystal.position.y = 2.45 + Math.sin(elapsed * 2.1 + b.phase) * 0.2;
        b.halo.position.y = b.crystal.position.y;
        const hs = 4.4 + Math.sin(elapsed * 3.2 + b.phase) * 0.35 + b.cur * 0.5;
        b.halo.scale.setScalar(hs);
        b.beamMat.uniforms.uTime!.value = elapsed + b.phase;
        b.beamMat.uniforms.uIntensity!.value = b.cur * (1 + pulse * 0.6);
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
    },
  };

  return world;
}
