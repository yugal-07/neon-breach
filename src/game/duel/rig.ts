import * as THREE from 'three';
import { clamp, damp, lerp } from '../utils';
import type { ActionKind } from './fighter';
import type { ElementId } from './powers';

/**
 * Procedural body and animation for the player, the masters and the training dummy
 * (plan.md section 5 "Body"). Built only from primitives so there are no assets.
 * Bodies are constructed at 1.8 m tall and scaled to the requested height.
 */

export type RigKind = 'player' | 'master' | 'dummy';

export interface RigOptions {
  kind: RigKind;
  height: number;
  /** Robe / body colour. */
  color: number;
  /** Armour / shoulder colour. */
  armor: number;
  /** Accent / sash colour. */
  accent: number;
  /** Element glow colour. */
  glow: number;
  /** Weapon carried in the right hand. */
  weapon?: 'blade' | 'staff' | 'none';
  /** Extra horns / crest for bigger masters and the sovereign. */
  crown?: 'none' | 'horned' | 'sovereign';
  element?: ElementId;
}

export interface RigPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** 0 = still, 1 = full move speed. */
  moving: number;
  action: ActionKind;
  actionT: number;
  actionDur: number;
  attackIndex: number;
  guarding: boolean;
  invuln: boolean;
  dead: boolean;
  time: number;
  /** Fraction of an attack action spent winding up (0..1, default 0.45). */
  windup?: number;
}

const BASE_HEIGHT = 1.8;

function mat(color: number, opts: { rough?: number; metal?: number; emissive?: number; emissiveIntensity?: number } = {}): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: opts.rough ?? 0.85,
    metalness: opts.metal ?? 0.05,
    flatShading: true,
    emissive: opts.emissive ?? 0x000000,
    emissiveIntensity: opts.emissiveIntensity ?? 0,
  });
}

function box(w: number, h: number, d: number, material: THREE.Material, y = 0, z = 0): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.set(0, y, z);
  m.castShadow = true;
  return m;
}

function cyl(rTop: number, rBottom: number, h: number, material: THREE.Material, segments = 6): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBottom, h, segments), material);
  m.castShadow = true;
  return m;
}

export class Rig {
  readonly root = new THREE.Group();
  readonly body = new THREE.Group();
  private readonly scale: number;
  private readonly mats: THREE.MeshStandardMaterial[] = [];
  private readonly glowMat: THREE.MeshStandardMaterial;
  private readonly glowBase: THREE.Color;
  private readonly glowMeshes: THREE.Mesh[] = [];
  private readonly torso = new THREE.Group();
  private readonly head = new THREE.Group();
  private readonly armL = new THREE.Group();
  private readonly forearmL = new THREE.Group();
  private readonly armR = new THREE.Group();
  private readonly forearmR = new THREE.Group();
  private readonly legL = new THREE.Group();
  private readonly shinL = new THREE.Group();
  private readonly legR = new THREE.Group();
  private readonly shinR = new THREE.Group();
  private phase = 0;
  private walkAmp = 0;
  private telegraph = 0;
  private readonly telegraphColor = new THREE.Color(0xff2a22);
  private deadT = 0;

  constructor(opts: RigOptions) {
    this.scale = opts.height / BASE_HEIGHT;
    this.root.add(this.body);
    this.body.scale.setScalar(this.scale);

    const robe = mat(opts.color);
    const armor = mat(opts.armor, { rough: 0.6, metal: 0.35 });
    const accent = mat(opts.accent, { rough: 0.7 });
    const dark = mat(0x15151a, { rough: 0.9 });
    this.glowMat = mat(opts.glow, { rough: 0.4, emissive: opts.glow, emissiveIntensity: 1.2 });
    this.glowBase = this.glowMat.emissive.clone();
    this.mats.push(robe, armor, accent, dark, this.glowMat);

    // ---- legs (hips at y 0.9 in base units)
    const buildLeg = (side: -1 | 1, leg: THREE.Group, shin: THREE.Group): void => {
      leg.position.set(side * 0.13, 0.9, 0);
      const thigh = cyl(0.1, 0.085, 0.44, robe, 6);
      thigh.position.y = -0.22;
      leg.add(thigh);
      shin.position.y = -0.44;
      const calf = cyl(0.085, 0.07, 0.4, robe, 6);
      calf.position.y = -0.2;
      shin.add(calf);
      const foot = box(0.16, 0.1, 0.3, dark, -0.43, -0.06);
      shin.add(foot);
      leg.add(shin);
      this.body.add(leg);
    };
    buildLeg(-1, this.legL, this.shinL);
    buildLeg(1, this.legR, this.shinR);

    // ---- torso
    this.body.add(this.torso);
    this.torso.position.set(0, 0.9, 0);
    this.torso.add(box(0.34, 0.16, 0.22, robe, 0.06));
    const chest = cyl(0.24, 0.18, 0.5, robe, 6);
    chest.position.y = 0.4;
    this.torso.add(chest);
    // Armour plate over the chest and shoulders.
    const plate = box(0.4, 0.34, 0.14, armor, 0.42, -0.12);
    this.torso.add(plate);
    const pauldronL = box(0.2, 0.13, 0.26, armor, 0.68, 0);
    pauldronL.position.x = -0.32;
    const pauldronR = box(0.2, 0.13, 0.26, armor, 0.68, 0);
    pauldronR.position.x = 0.32;
    this.torso.add(pauldronL, pauldronR);
    // Sash.
    const sash = box(0.36, 0.08, 0.24, accent, 0.14);
    this.torso.add(sash);
    // Element glow core on the chest (telegraph and cast light up).
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.075, 0), this.glowMat);
    core.position.set(0, 0.45, -0.21);
    this.torso.add(core);
    this.glowMeshes.push(core);

    // ---- head + mask
    this.head.position.set(0, 0.82, 0);
    const skull = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.26, 0.24), robe);
    skull.position.y = 0.13;
    skull.castShadow = true;
    this.head.add(skull);
    const mask = box(0.2, 0.16, 0.06, opts.kind === 'dummy' ? armor : dark, 0.13, -0.13);
    this.head.add(mask);
    const eyeMat = this.glowMat;
    const eyeL = box(0.045, 0.028, 0.02, eyeMat, 0.16, -0.17);
    eyeL.position.x = -0.055;
    const eyeR = box(0.045, 0.028, 0.02, eyeMat, 0.16, -0.17);
    eyeR.position.x = 0.055;
    this.head.add(eyeL, eyeR);
    this.glowMeshes.push(eyeL, eyeR);
    if (opts.crown && opts.crown !== 'none') {
      const hornMat = armor;
      const hornL = cyl(0.025, 0.055, 0.34, hornMat, 5);
      hornL.position.set(-0.13, 0.36, -0.02);
      hornL.rotation.z = 0.35;
      const hornR = cyl(0.025, 0.055, 0.34, hornMat, 5);
      hornR.position.set(0.13, 0.36, -0.02);
      hornR.rotation.z = -0.35;
      this.head.add(hornL, hornR);
      if (opts.crown === 'sovereign') {
        const crest = box(0.06, 0.26, 0.2, this.glowMat, 0.42, 0.02);
        this.head.add(crest);
        this.glowMeshes.push(crest);
      }
    }
    this.torso.add(this.head);

    // ---- arms
    const buildArm = (side: -1 | 1, arm: THREE.Group, forearm: THREE.Group): void => {
      arm.position.set(side * 0.31, 0.62, 0);
      const upper = cyl(0.075, 0.065, 0.32, robe, 6);
      upper.position.y = -0.16;
      arm.add(upper);
      forearm.position.y = -0.32;
      const lower = cyl(0.07, 0.06, 0.3, armor, 6);
      lower.position.y = -0.15;
      forearm.add(lower);
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.075, 6, 4), dark);
      hand.position.y = -0.32;
      hand.castShadow = true;
      forearm.add(hand);
      arm.add(forearm);
      this.torso.add(arm);
    };
    buildArm(-1, this.armL, this.forearmL);
    buildArm(1, this.armR, this.forearmR);

    // ---- weapon in the right hand
    const weapon = opts.weapon ?? (opts.kind === 'player' ? 'blade' : opts.kind === 'master' ? 'staff' : 'none');
    if (weapon === 'blade') {
      const sword = new THREE.Group();
      const grip = cyl(0.022, 0.026, 0.24, dark, 6);
      sword.add(grip);
      const guard = box(0.16, 0.035, 0.05, accent, 0.13, 0);
      sword.add(guard);
      const bladeMat = mat(0xd7dde3, { rough: 0.3, metal: 0.85 });
      this.mats.push(bladeMat);
      const blade = box(0.055, 0.78, 0.016, bladeMat, 0.54, 0);
      sword.add(blade);
      // Local blade points along -Y from the hand; tilt so it reads as a held blade.
      sword.position.set(0, -0.34, 0);
      sword.rotation.x = -1.0;
      this.forearmR.add(sword);
    } else if (weapon === 'staff') {
      const pole = cyl(0.03, 0.035, 2.2, dark, 6);
      pole.position.set(0, -0.4, 0);
      const head = new THREE.Mesh(new THREE.OctahedronGeometry(0.11, 0), this.glowMat);
      head.position.set(0, -1.5, 0);
      this.forearmR.add(pole, head);
      this.glowMeshes.push(head);
    }

    // ---- extra silhouette for masters/dummy
    if (opts.kind === 'master') {
      const skirt = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.34, 0.5, 6, 1, true), robe);
      skirt.position.set(0, -0.12, 0);
      skirt.castShadow = true;
      this.body.add(skirt);
      // Back banner / ink spine for a tall silhouette.
      const spine = box(0.1, 0.5, 0.08, accent, 1.28, 0.16);
      this.torso.add(spine);
    }
    if (opts.kind === 'dummy') {
      // Stone training post: wider base and no legs.
      this.legL.visible = false;
      this.legR.visible = false;
      const base = cyl(0.34, 0.44, 0.5, armor, 6);
      base.position.y = 0.22;
      this.body.add(base);
      this.torso.position.y = 0.5;
      const shoulders = box(0.86, 0.18, 0.34, armor, 0.62, 0);
      this.torso.add(shoulders);
    }

    this.root.position.set(0, 0, 0);
  }

  /** Red warning for heavy attacks: 0 = off, 1 = full red flash. */
  setTelegraph(amount: number): void {
    this.telegraph = clamp(amount, 0, 1);
  }

  addTo(scene: THREE.Object3D): void {
    scene.add(this.root);
  }

  update(dt: number, pose: RigPose): void {
    this.root.position.set(pose.x, pose.y, pose.z);
    this.root.rotation.y = pose.yaw;

    const p = pose.actionDur > 0 ? clamp(pose.actionT / pose.actionDur, 0, 1) : 0;
    const attacking = !pose.dead && pose.action === 'attack';
    const dodging = !pose.dead && pose.action === 'dodge';
    const casting = !pose.dead && pose.action === 'cast';
    const staggering = !pose.dead && pose.action === 'stagger';
    const kneeling = !pose.dead && pose.action === 'kneel';

    // Walk cycle
    this.phase += dt * (3.5 + pose.moving * 7.5);
    const moveTarget = pose.dead || kneeling || dodging ? 0 : clamp(pose.moving, 0, 1.2);
    this.walkAmp = damp(this.walkAmp, moveTarget, 9, dt);
    const amp = this.walkAmp;

    // ---- targets (base units)
    let bodyY = Math.abs(Math.sin(this.phase)) * 0.05 * amp + Math.sin(pose.time * 1.7) * 0.012;
    let bodyPitch = 0;
    let bodyRoll = 0;
    let torsoTwist = Math.sin(this.phase) * 0.09 * amp;
    let legSwing = Math.sin(this.phase) * 0.62 * amp;
    let kneeBend = Math.max(0, -Math.sin(this.phase)) * 0.7 * amp;

    let armLX = 0.08 + Math.sin(this.phase) * 0.36 * amp;
    let armLZ = 0.1;
    let armRX = -0.28 - Math.sin(this.phase) * 0.28 * amp;
    let armRZ = -0.12;
    let foreLX = -0.2;
    let foreRX = -0.4;
    let headPitch = 0;

    // Guard: blade held up in front, knees bent.
    if (pose.guarding && !pose.dead) {
      armRX = -1.35;
      armRZ = -0.55;
      foreRX = -0.75;
      armLX = -0.9;
      armLZ = 0.75;
      foreLX = -0.8;
      bodyPitch = 0.06;
      kneeBend += 0.28;
      bodyY -= 0.05;
    }

    // Dodge: low forward lean.
    if (dodging) {
      bodyPitch = 0.4;
      bodyY -= 0.1;
      legSwing = 0.35;
      kneeBend = 0.8;
    }

    // Hit stagger: quick recoil.
    if (staggering) {
      const k = Math.sin(p * Math.PI);
      bodyPitch = -0.28 * k;
      torsoTwist = 0.15 * k;
      armLX = 0.5 * k;
      armRX = -0.1;
    }

    // Cast: lead hand thrust forward.
    if (casting) {
      const thrust = p < 0.5 ? p * 2 : 1;
      armLX = lerp(-0.2, -1.55, thrust);
      armLZ = lerp(0.1, 0.25, thrust);
      foreLX = -0.25;
      armRX = -0.5;
      bodyPitch = 0.08 * thrust;
    }

    // Attack swing: wind-up, strike, recover. Three combo hits use different arcs.
    if (attacking) {
      const wf = clamp(pose.windup ?? 0.45, 0.05, 0.95);
      const strikeLen = 0.24;
      const wind = clamp(p / wf, 0, 1);
      const strike = clamp((p - wf) / strikeLen, 0, 1);
      const recover = clamp((p - (wf + strikeLen)) / Math.max(0.05, 1 - wf - strikeLen), 0, 1);
      const ease = (t: number): number => t * t * (3 - 2 * t);
      const w = ease(wind) * (1 - ease(strike));
      const s = ease(strike) * (1 - ease(recover));
      const idx = Math.abs(Math.floor(pose.attackIndex)) % 3;
      if (idx === 0) {
        // Right-to-left horizontal cut.
        armRX = lerp(-1.75, -1.7, w) + s * 1.25;
        armRZ = lerp(-0.2, -0.95, w) + s * 1.5;
        torsoTwist = lerp(0, -0.45, w) + s * 1.0;
      } else if (idx === 1) {
        // Left-to-right back cut.
        armRX = lerp(-1.7, -1.75, w) + s * 1.2;
        armRZ = lerp(0.2, 0.55, w) - s * 1.75;
        torsoTwist = lerp(0, 0.45, w) - s * 1.0;
      } else {
        // Overhead finisher.
        armRX = lerp(-0.4, -2.7, w) + s * 2.2;
        armRZ = -0.15;
        foreRX = lerp(-0.5, -0.9, w) + s * 0.6;
        bodyPitch = lerp(0, -0.18, w) + s * 0.34;
        kneeBend += s * 0.35;
      }
    }

    // Kneel: drop down, torso forward, head bowed.
    if (kneeling) {
      bodyY = -0.52;
      bodyPitch = 0.5;
      kneeBend = 1.55;
      legSwing = -0.5;
      armRX = -0.6;
      armRZ = -0.35;
      armLX = 0.15;
      headPitch = 0.45;
      torsoTwist = 0;
    }

    // Dead: collapse backward and stay down.
    if (pose.dead) {
      this.deadT = Math.min(1, this.deadT + dt * 2.2);
      const k = this.deadT * this.deadT * (3 - 2 * this.deadT);
      bodyPitch = -1.35 * k;
      bodyY = lerp(0, 0.28, k);
      armLX = -0.4 * k;
      armLZ = 0.9 * k;
      armRX = -0.2;
      armRZ = -0.9 * k;
      torsoTwist = 0.1 * k;
      headPitch = 0.2 * k;
    } else {
      this.deadT = 0;
    }

    // ---- apply with damping
    const k = 14;
    this.body.position.y = damp(this.body.position.y, bodyY, k, dt);
    this.body.rotation.x = damp(this.body.rotation.x, bodyPitch, k, dt);
    this.body.rotation.z = damp(this.body.rotation.z, bodyRoll, k, dt);
    this.torso.rotation.y = damp(this.torso.rotation.y, torsoTwist, k, dt);
    this.torso.rotation.x = damp(this.torso.rotation.x, pose.dead ? 0 : Math.sin(pose.time * 1.5) * 0.025 + bodyPitch * 0.35, k, dt);
    this.head.rotation.x = damp(this.head.rotation.x, headPitch, k, dt);

    this.legL.rotation.x = damp(this.legL.rotation.x, legSwing, k, dt);
    this.legR.rotation.x = damp(this.legR.rotation.x, -legSwing, k, dt);
    this.shinL.rotation.x = damp(this.shinL.rotation.x, kneeBend, k, dt);
    this.shinR.rotation.x = damp(this.shinR.rotation.x, -Math.min(0, Math.sin(this.phase)) * 0.7 * amp + kneeBend, k, dt);

    this.armL.rotation.x = damp(this.armL.rotation.x, armLX, k, dt);
    this.armL.rotation.z = damp(this.armL.rotation.z, armLZ, k, dt);
    this.armR.rotation.x = damp(this.armR.rotation.x, armRX, k, dt);
    this.armR.rotation.z = damp(this.armR.rotation.z, armRZ, k, dt);
    this.forearmL.rotation.x = damp(this.forearmL.rotation.x, foreLX, k, dt);
    this.forearmR.rotation.x = damp(this.forearmR.rotation.x, foreRX, k, dt);

    // Telegraph: glow shifts to red and pulses.
    let glow = this.glowBase;
    let intensity = 1.25 + Math.sin(pose.time * 3) * 0.2 + (casting ? 1.4 : 0);
    if (this.telegraph > 0.001) {
      const pulse = 0.65 + 0.35 * Math.sin(pose.time * 26);
      glow = this.glowBase.clone().lerp(this.telegraphColor, this.telegraph * pulse);
      intensity = 1.4 + this.telegraph * (2.6 + pulse * 1.4);
    }
    this.glowMat.emissive.copy(glow);
    this.glowMat.emissiveIntensity = intensity;
  }

  dispose(): void {
    this.root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) mesh.geometry.dispose();
    });
    for (const m of this.mats) m.dispose();
  }
}
