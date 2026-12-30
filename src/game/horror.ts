import * as THREE from 'three';
import type { Enemy } from './enemies';

interface HorrorCtx {
  geo: Record<string, THREE.BufferGeometry>;
  face: THREE.Material;
  dark: THREE.Material;
  bone: THREE.Material;
  gore: THREE.Material;
  slime: THREE.Material;
  cloth: THREE.Material;
  skin: THREE.Material;
  accent: THREE.Material;
  eye: THREE.Material;
  horrorEye: THREE.Material;
  horrorRed: THREE.Material;
  horrorInk: THREE.Material;
  horrorTongue: THREE.Material;
}

const UP = new THREE.Vector3(0, 1, 0);

/**
 * Adds the Phase 5 horror silhouette to an already-built yokai. Every mesh uses shared
 * geometry/material and animated pieces sit in boundary groups so the instanced batcher
 * still draws each kind in a fixed set of batches. Hitboxes are not changed.
 */
export function applyHorrorDetails(ctx: HorrorCtx, e: Enemy): void {
  const rig: NonNullable<Enemy['horror']> = {};
  e.horror = rig;
  const { geo } = ctx;

  const put = (
    parent: THREE.Object3D,
    key: string,
    mat: THREE.Material,
    x: number,
    y: number,
    z: number,
    rx = 0,
    ry = 0,
    rz = 0,
    sx = 1,
    sy = 1,
    sz = 1,
  ): THREE.Mesh => {
    const m = new THREE.Mesh(geo[key]!, mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    m.scale.set(sx, sy, sz);
    parent.add(m);
    return m;
  };

  const root = (
    parent: THREE.Object3D,
    x: number,
    y: number,
    z: number,
    rx = 0,
    ry = 0,
    rz = 0,
  ): THREE.Group => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.set(rx, ry, rz);
    g.userData.mergeBoundary = true;
    parent.add(g);
    return g;
  };

  const seg = (
    parent: THREE.Object3D,
    key: string,
    mat: THREE.Material,
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    thick = 1,
  ): THREE.Mesh => {
    const g = geo[key]!;
    if (!g.boundingBox) g.computeBoundingBox();
    const base = Math.max(0.001, (g.boundingBox?.max.y ?? 1) - (g.boundingBox?.min.y ?? 0));
    const dir = new THREE.Vector3(bx - ax, by - ay, bz - az);
    const len = dir.length() || 0.001;
    const m = new THREE.Mesh(g, mat);
    m.position.set((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
    m.quaternion.setFromUnitVectors(UP, dir.normalize());
    m.scale.set(thick, len / base, thick);
    parent.add(m);
    return m;
  };

  const head = e.parts.head;
  const skull =
    (head?.children.find((c) => (c as THREE.Group).isGroup) as THREE.Object3D | undefined) ?? head ?? e.scaleRoot;
  const jaw = e.parts.jaw;
  const body = e.parts.torso ?? e.scaleRoot;
  const K = { skin: ctx.skin, cloth: ctx.cloth, accent: ctx.accent };

  // Shared look: pale washi flesh split by black ink veins and red accents on each body.
  const patchY = e.kind === 'bloater' ? 0.34 : e.kind === 'brute' ? 0.56 : 0.45;
  const patchZ =
    e.kind === 'crawler'
      ? 0.18
      : e.kind === 'bloater'
        ? 0.56
        : e.kind === 'brute'
          ? 0.44
          : e.kind === 'screamer'
            ? 0.17
            : e.kind === 'spitter'
              ? 0.2
              : 0.2;
  const veinPoints: Array<[number, number, number, number, number]> =
    e.kind === 'crawler'
      ? [
          [-0.11, 0.62, 0.12, 0.5, 2.0],
          [0.12, 0.55, 0.13, -0.45, 1.8],
          [0.0, 0.43, 0.17, 0.15, 1.4],
          [-0.2, 0.5, -0.02, 0.8, 1.6],
        ]
      : [
          [-0.11, patchY + 0.12, patchZ, 0.52, 2.0],
          [0.1, patchY + 0.04, patchZ + 0.02, -0.46, 1.8],
          [-0.02, patchY - 0.08, patchZ, 0.15, 1.5],
          [0.16, patchY + 0.2, patchZ - 0.08, -0.7, 1.3],
        ];
  for (const [x, y, z, rz, sy] of veinPoints) put(body, 'drip', ctx.horrorInk, x, y, z, 0.08, 0, rz, 0.5, sy, 0.5);
  put(body, 'ball', ctx.face, -0.12, patchY, patchZ + 0.015, 0.05, 0, 0.25, 0.1, 0.075, 0.022);
  put(body, 'ball', ctx.gore, 0.13, patchY - 0.04, patchZ + 0.02, 0.02, 0, -0.2, 0.045, 0.09, 0.022);
  // Ink veins split across the face as well.
  put(skull, 'drip', ctx.horrorInk, -0.085, 0.1, 0.235, 0.1, 0, 0.65, 0.35, 1.1, 0.35);
  put(skull, 'drip', ctx.horrorInk, 0.095, 0.075, 0.23, 0.1, 0, -0.55, 0.32, 0.95, 0.32);

  if (e.kind === 'shambler') {
    // Chochin-obake: torn washi flaps around a ripped fanged mouth, lolling tongue and one dangling eye light.
    put(skull, 'rag', ctx.face, -0.205, 0.1, 0.1, 0.12, 0.55, 0.48, 0.85, 1.05, 0.36);
    put(skull, 'rag', ctx.face, 0.21, 0.12, 0.085, -0.08, -0.5, -0.42, 0.8, 0.95, 0.34);
    put(skull, 'rag', ctx.cloth, -0.16, 0.28, 0.13, 0.25, 0.35, 0.92, 0.7, 0.72, 0.32);
    put(skull, 'rag', ctx.cloth, 0.165, 0.3, 0.12, 0.2, -0.35, -0.86, 0.68, 0.78, 0.32);
    put(skull, 'tooth', ctx.bone, -0.075, 0.055, 0.265, Math.PI + 0.18, 0, 0.25, 0.95, 2.1, 0.95);
    put(skull, 'tooth', ctx.bone, 0.07, 0.05, 0.262, Math.PI + 0.14, 0, -0.22, 0.9, 2.3, 0.9);
    if (jaw) {
      const tongue = root(jaw, 0, -0.035, 0.135);
      put(tongue, 'drip', ctx.horrorTongue, 0, -0.16, 0.055, 0.36, 0, 0, 1.2, 2.55, 0.72);
      put(tongue, 'ball', ctx.horrorTongue, 0, -0.305, 0.095, 0, 0, 0, 0.037, 0.031, 0.028);
      put(jaw, 'tooth', ctx.bone, -0.082, 0.012, 0.14, -0.14, 0, 0.28, 0.85, 1.6, 0.85);
      put(jaw, 'tooth', ctx.bone, 0.078, 0.01, 0.142, -0.12, 0, -0.24, 0.8, 1.75, 0.8);
      rig.tongue = tongue;
    }
    const eye = root(skull, 0.165, 0.245, 0.11);
    seg(eye, 'drip', ctx.horrorInk, 0, 0, 0, 0.045, -0.12, 0.03, 0.62);
    put(eye, 'ball', ctx.horrorEye, 0.048, -0.155, 0.035, 0, 0, 0, 0.042, 0.047, 0.042);
    put(eye, 'ball', ctx.horrorInk, 0.048, -0.155, 0.072, 0, 0, 0, 0.018, 0.021, 0.01);
    rig.danglingEye = eye;
  } else if (e.kind === 'crawler') {
    // Tsuchigumo: one more jointed leg pair, clustered HDR red eyes, dripping mandibles.
    const legs: THREE.Object3D[] = [];
    for (const side of [-1, 1]) {
      const leg = root(e.scaleRoot, side * 0.17, 0.52, -0.44);
      const kx = side * 0.38;
      const ky = 0.24;
      const kz = -0.12;
      const fx = side * 0.58;
      const fy = -0.47;
      const fz = -0.2;
      seg(leg, 'legSeg', ctx.dark, 0, 0, 0, kx, ky, kz, 1.05);
      put(leg, 'knob', ctx.horrorInk, kx, ky, kz, 0, 0, 0, 1.6, 1.6, 1.6);
      seg(leg, 'legSeg', K.skin, kx, ky, kz, fx, fy, fz, 0.88);
      put(leg, 'claw', ctx.bone, fx, fy, fz, Math.PI / 2, 0, side * 0.3, 0.82, 0.95, 0.82);
      legs.push(leg);
    }
    rig.legs = legs;
    // Cluster of red eyes across the brow and cheeks.
    const eyes: Array<[number, number, number, number]> = [
      [-0.115, 0.105, 0.228, 0.016],
      [0.115, 0.1, 0.228, 0.016],
      [-0.072, 0.135, 0.246, 0.012],
      [0.072, 0.132, 0.246, 0.012],
      [0, 0.15, 0.25, 0.014],
      [-0.14, 0.062, 0.206, 0.011],
      [0.142, 0.058, 0.204, 0.011],
    ];
    for (const [x, y, z, s] of eyes) put(skull, 'ball', ctx.horrorRed, x, y, z, 0, 0, 0, s, s * 0.82, s * 0.65);
    if (jaw) {
      for (const side of [-1, 1]) {
        put(jaw, 'drip', ctx.slime, side * 0.065, -0.06, 0.21, 0.1, 0, side * 0.22, 0.55, 1.15, 0.55);
        put(jaw, 'ball', ctx.slime, side * 0.065, -0.125, 0.225, 0, 0, 0, 0.018, 0.028, 0.018);
      }
    }
  } else if (e.kind === 'spitter') {
    // Nure-onna: wet hair over the face, unhinging fanged jaw, coiling scaled body.
    const hair = root(skull, 0, 0.22, 0.14);
    for (let i = 0; i < 7; i++) {
      const t = i - 3;
      put(
        hair,
        'drip',
        ctx.cloth,
        t * 0.06,
        -0.13 - (i % 2) * 0.035,
        0.1 + Math.abs(t) * 0.006,
        0.26 + (i % 2) * 0.08,
        0,
        t * 0.05,
        0.85,
        3.15 + (i % 3) * 0.42,
        0.52,
      );
    }
    put(hair, 'drip', ctx.slime, -0.05, -0.21, 0.135, 0.2, 0, 0.08, 0.5, 2.9, 0.35);
    rig.hair = hair;
    put(skull, 'ball', ctx.horrorRed, -0.07, 0.082, 0.238, 0, 0, 0, 0.021, 0.016, 0.012);
    put(skull, 'ball', ctx.horrorRed, 0.07, 0.082, 0.238, 0, 0, 0, 0.021, 0.016, 0.012);
    put(skull, 'tooth', ctx.bone, -0.078, -0.005, 0.245, Math.PI + 0.2, 0, 0.25, 1.15, 2.25, 1.15);
    put(skull, 'tooth', ctx.bone, 0.078, -0.005, 0.245, Math.PI + 0.2, 0, -0.25, 1.15, 2.25, 1.15);
    if (jaw) {
      put(jaw, 'tooth', ctx.bone, -0.075, 0.0, 0.14, -0.12, 0, 0.24, 0.95, 2.1, 0.95);
      put(jaw, 'tooth', ctx.bone, 0.075, 0.0, 0.14, -0.12, 0, -0.24, 0.95, 2.1, 0.95);
      put(jaw, 'drip', ctx.horrorTongue, 0, -0.03, 0.17, 0.35, 0, 0, 1.1, 1.7, 0.65);
    }
    // Heavy scaled coils looping the waist.
    put(e.scaleRoot, 'coil', K.accent, 0, 0.9, -0.02, Math.PI / 2, 0.1, 0, 0.29, 0.34, 0.24);
    put(e.scaleRoot, 'coil', K.skin, 0, 0.76, 0.015, Math.PI / 2, -0.16, 0, 0.33, 0.36, 0.25);
  } else if (e.kind === 'bloater') {
    // Bake-danuki: split belly seam with a pulsing glow, crooked fanged grin.
    put(body, 'drip', ctx.horrorInk, 0, 0.12, 0.66, 0.08, 0, 0.02, 0.62, 3.4, 0.42);
    put(body, 'drip', ctx.gore, -0.055, 0.12, 0.658, 0.08, 0, 0.14, 0.46, 3.0, 0.34);
    put(body, 'drip', ctx.gore, 0.055, 0.12, 0.658, 0.08, 0, -0.14, 0.46, 3.0, 0.34);
    const glow = root(body, 0, 0.1, 0.66);
    put(glow, 'ball', ctx.horrorRed, 0, 0, 0, 0, 0, 0, 0.11, 0.23, 0.035);
    put(glow, 'ball', ctx.horrorEye, 0, 0, 0.025, 0, 0, 0, 0.055, 0.14, 0.025);
    rig.bellyGlow = glow;
    // Crooked mouth line and extra snaggle fangs.
    put(skull, 'drip', ctx.horrorInk, 0, 0.06, 0.257, 0, 0, Math.PI / 2, 0.42, 0.95, 0.35);
    put(skull, 'tooth', ctx.bone, -0.12, 0.075, 0.235, Math.PI + 0.25, 0, 0.34, 1.05, 1.85, 1.05);
    put(skull, 'tooth', ctx.bone, 0.12, 0.07, 0.235, Math.PI + 0.22, 0, -0.3, 0.98, 1.65, 0.98);
    if (jaw) {
      put(jaw, 'tooth', ctx.bone, -0.09, 0.006, 0.135, -0.08, 0, 0.3, 0.9, 1.65, 0.9);
      put(jaw, 'tooth', ctx.bone, 0.085, 0.004, 0.137, -0.08, 0, -0.3, 0.9, 1.8, 0.9);
    }
  } else if (e.kind === 'screamer') {
    // Karasu-tengu: ragged wings, cracked beak, extra talons.
    const wings: THREE.Object3D[] = [];
    for (const side of [-1, 1]) {
      const wing = root(body, side * 0.26, 0.56, -0.11);
      for (let i = 0; i < 4; i++) {
        put(
          wing,
          'rag',
          i % 2 === 0 ? K.skin : K.cloth,
          side * (0.16 + i * 0.12),
          -0.02 - i * 0.045,
          -0.025 - i * 0.03,
          0.12,
          side * 0.28,
          -side * (1.15 - i * 0.06),
          0.95,
          1.9 - i * 0.22,
          0.62,
        );
      }
      put(wing, 'claw', ctx.bone, side * 0.62, 0.1, -0.08, 0.2, 0, side * 0.4, 0.6, 1.35, 0.6);
      wings.push(wing);
    }
    rig.wings = wings;
    // Pinprick HDR eyes deep in the sockets, plus a cracked beak: two halves with a dark split.
    put(skull, 'ball', ctx.horrorRed, -0.075, 0.175, 0.225, 0, 0, 0, 0.022, 0.017, 0.012);
    put(skull, 'ball', ctx.horrorRed, 0.085, 0.162, 0.215, 0, 0, 0, 0.02, 0.015, 0.011);
    put(skull, 'claw', ctx.accent, -0.03, 0.13, 0.26, Math.PI / 2, 0, 0.08, 1.95, 2.45, 1.95);
    put(skull, 'claw', ctx.accent, 0.032, 0.126, 0.255, Math.PI / 2, 0, -0.1, 1.9, 2.25, 1.9);
    put(skull, 'drip', ctx.horrorInk, 0.002, 0.13, 0.28, Math.PI / 2, 0, 0, 0.28, 1.25, 0.28);
    // Long talons hanging from the forearms.
    for (const arm of [e.parts.armL, e.parts.armR]) {
      const fore = arm?.userData.fore as THREE.Object3D | undefined;
      if (!fore) continue;
      for (let i = 0; i < 3; i++) {
        const x = (i - 1) * 0.05;
        put(fore, 'claw', ctx.bone, x, -0.38, 0.055, Math.PI + 0.12, 0, (i - 1) * 0.16, 1.15, 2.15, 1.15);
      }
    }
  } else if (e.kind === 'brute') {
    // Shuten-oni: broken horns, tusks, scarred armour, health-driven eye/vein flare.
    put(skull, 'spike', ctx.bone, -0.15, 0.33, 0.075, -0.24, 0, 0.62, 0.56, 1.35, 0.56);
    put(skull, 'spike', ctx.bone, 0.16, 0.315, 0.07, -0.18, 0, -0.58, 0.64, 0.48, 0.64);
    put(skull, 'ball', ctx.gore, 0.16, 0.342, 0.07, 0, 0, 0, 0.072, 0.045, 0.072);
    if (jaw) {
      put(jaw, 'tooth', ctx.bone, -0.095, 0.0, 0.145, -0.08, 0, 0.3, 1.35, 2.55, 1.35);
      put(jaw, 'tooth', ctx.bone, 0.095, 0.0, 0.145, -0.08, 0, -0.3, 1.35, 2.55, 1.35);
      for (let i = 0; i < 3; i++) {
        const t = i - 1;
        put(jaw, 'tooth', ctx.bone, t * 0.05, 0.005, 0.16 - Math.abs(t) * 0.012, -0.05, 0, t * 0.2, 0.95, 1.55, 0.95);
      }
    }
    for (let i = 0; i < 4; i++) {
      put(skull, 'tooth', ctx.bone, (i - 1.5) * 0.048, 0.055, 0.255 - Math.abs(i - 1.5) * 0.008, Math.PI + 0.15, 0, (i - 1.5) * 0.12, 0.95, 1.65, 0.95);
    }
    // Scuffed shoulder plates and a scarred washi chest strap.
    for (const side of [-1, 1]) {
      put(body, 'ball', ctx.dark, side * 0.42, 0.67, -0.02, 0, 0, side * 0.24, 0.21, 0.13, 0.24);
      put(body, 'ball', K.accent, side * 0.4, 0.735, 0.15, 0, 0, 0, 0.045, 0.04, 0.04);
      put(body, 'drip', ctx.horrorInk, side * 0.36, 0.62, 0.23, 0.1, 0, side * 0.55, 0.42, 1.25, 0.42);
    }
    put(body, 'rag', ctx.cloth, 0.02, 0.5, 0.445, 0.08, 0, 1.12, 1.05, 2.15, 0.7);
    put(body, 'rag', ctx.face, -0.05, 0.5, 0.462, 0.06, 0.06, -1.05, 0.6, 1.55, 0.55);
    // Flare groups: HDR red eyes and veins that scale up as health drops.
    const bodyFlare = root(body, 0, 0, 0);
    for (const [x, y, z, rz, sy] of [
      [-0.24, 0.56, 0.44, 0.55, 2.2],
      [0.2, 0.42, 0.43, -0.5, 2.0],
      [0.0, 0.3, 0.4, 0.2, 1.95],
      [-0.4, 0.64, 0.1, 0.85, 2.1],
      [0.4, 0.62, 0.12, -0.8, 2.0],
    ] as Array<[number, number, number, number, number]>) {
      put(bodyFlare, 'drip', ctx.horrorRed, x, y, z, 0.08, 0, rz, 0.42, sy, 0.42);
    }
    const headFlare = root(skull, 0, 0, 0);
    put(headFlare, 'ball', ctx.horrorRed, -0.078, 0.178, 0.235, 0, 0, 0, 0.035, 0.027, 0.018);
    put(headFlare, 'ball', ctx.horrorRed, 0.086, 0.166, 0.226, 0, 0, 0, 0.032, 0.025, 0.017);
    put(headFlare, 'drip', ctx.horrorRed, -0.12, 0.125, 0.225, 0.1, 0, 0.6, 0.34, 1.1, 0.34);
    put(headFlare, 'drip', ctx.horrorRed, 0.12, 0.105, 0.22, 0.1, 0, -0.55, 0.34, 1.0, 0.34);
    put(headFlare, 'drip', ctx.horrorRed, -0.02, 0.27, 0.16, 0.15, 0, 0.2, 0.3, 1.0, 0.3);
    rig.flare = [bodyFlare, headFlare];
  }
}
