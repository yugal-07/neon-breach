import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createCelBatchMaterial, createOutlineMaterial } from '../../cel';
import { ELEMENTS, type ElementId, type QualitySettings, type WeaponId } from '../../constants';
import { clamp, damp, lerp } from '../../utils';
import { breathe, walkCycle, weaponArmPose, type BreathPose, type WalkPose } from '../../thirdperson';
import {
  ACT_CAST_LIGHT,
  ACT_CAST_RELEASE,
  ACT_FLINCH,
  ACT_HEAVY,
  ACT_HIT1,
  ACT_HIT2,
  ACT_HIT3,
  ARC_POOL,
  BLADE_COL,
  BLADE_HOT,
  BLADE_V3_DURATION,
  BOLT_GLOW,
  CH,
  CH_HI_ARR,
  CH_LO_ARR,
  CHARGE_TIME,
  DUST_MAX,
  HIP_Y,
  MAX_TRAIL,
  NCH,
  OUTLINE_THICKNESS,
  PAINT,
  READY_ARR,
  RIGHT_ARM_END,
  RIGHT_ARM_START,
  RING_POOL,
  SHOULDER_X,
  SHOULDER_Y,
  THIGH_LEN,
  ARC_FRAG,
  ARC_VERT,
  RING_FRAG,
  RING_VERT,
  TRAIL_FRAG,
  TRAIL_VERT,
  TimedSprite,
  bakePaint,
  buildArcGeometry,
  buildTrailGeometry,
  ease,
  fxColor,
  makeFxTextures,
  matrix,
  type ActionDef,
  type ArcEv,
  type ArcSlot,
  type AvatarUpdate,
  type BladeV3State,
  type BladeV3Swing,
  type DustSlot,
  type FxEvent,
  type Paint as PaintType,
  type PaintKey,
  type RingSlot,
  type StrikeKind,
} from './blade-v3-rig';

export type { AvatarUpdate, BladeV3State, BladeV3Swing, StrikeKind } from './blade-v3-rig';
export { BLADE_V3_DURATION } from './blade-v3-rig';

/**
 * BLADE LAB v3 — "ANIME IMPACT / ZANSHIN" blade slice for the third-person brawler.
 *
 * Drop-in replacement for Avatar (same public surface) that rewrites the wakizashi
 * combat, elemental cast body language and hit-reaction from scratch:
 *  - Keyframed whole-body choreography (hips, spine twist, lunge, off-hand counterbalance,
 *    footwork, held impact poses): 3-hit combo, wide heavy cleave, one-handed cast,
 *    held charge channel, release and flinch.
 *  - Procedural VFX baked into the avatar (no assets): ink-crescent slash arcs, a dynamic
 *    blade/palm trail ribbon, radial focus lines, impact bursts, blade glint, footstep dust,
 *    ground shock rings and a charge orb with orbiting rings.
 *  - Everything pooled/preallocated: zero per-frame allocations in update().
 */

class Bucket {
  private readonly geos: THREE.BufferGeometry[] = [];

  add(geo: THREE.BufferGeometry, key: PaintKey, m?: THREE.Matrix4): this {
    const g = bakePaint(geo, PAINT[key] as PaintType);
    if (m) g.applyMatrix4(m);
    this.geos.push(g);
    geo.dispose();
    return this;
  }

  build(material: THREE.Material, outline: THREE.Material | null, outlines: THREE.Mesh[]): THREE.Mesh {
    const merged = this.geos.length === 1 ? this.geos[0]!.clone() : mergeGeometries(this.geos, false)!;
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(merged, material);
    mesh.frustumCulled = false;
    if (outline) {
      const hull = new THREE.Mesh(merged, outline);
      hull.userData.inkOutline = true;
      hull.frustumCulled = false;
      mesh.add(hull);
      outlines.push(hull);
    }
    return mesh;
  }
}

let whiteTex: THREE.DataTexture | null = null;
function avatarWhiteMap(): THREE.DataTexture {
  if (whiteTex) return whiteTex;
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  whiteTex = tex;
  return tex;
}

const ZERO_UPDATE: AvatarUpdate = { time: 0, move: 0, sprint: 0, onGround: true, velY: 0, aiming: 0, charging: false, element: null };

export class BladeV3Avatar {
  readonly root = new THREE.Group();
  private readonly body = new THREE.Group();
  private readonly spine = new THREE.Group();
  private readonly head = new THREE.Group();
  private readonly hairTail = new THREE.Group();
  private readonly sash = new THREE.Group();
  private readonly armL = new THREE.Group();
  private readonly foreL = new THREE.Group();
  private readonly armR = new THREE.Group();
  private readonly foreR = new THREE.Group();
  private readonly wristR = new THREE.Group();
  private readonly legL = new THREE.Group();
  private readonly shinL = new THREE.Group();
  private readonly legR = new THREE.Group();
  private readonly shinR = new THREE.Group();
  private readonly outlineMeshes: THREE.Mesh[] = [];
  readonly weapons = {} as Record<WeaponId, THREE.Mesh>;
  private readonly leftHand = new THREE.Object3D();
  private readonly muzzle = new THREE.Object3D();
  private readonly bladeBase = new THREE.Object3D();
  private readonly bladeTip = new THREE.Object3D();
  private readonly glow: THREE.Sprite;
  private readonly glowMat: THREE.SpriteMaterial;
  private readonly spark: THREE.Sprite;
  private readonly sparkMat: THREE.SpriteMaterial;
  private readonly batchMat: THREE.ShaderMaterial;
  private readonly outlineMat: THREE.ShaderMaterial;

  // animation state
  private phase = 0;
  private moveT = 0;
  private sprintT = 0;
  private aimT = 0;
  private airT = 0;
  private kickAmt = 0;
  private swordW = 0;
  private channelW = 0;
  private chargeT = 0;
  private channelT = 0;
  private wasCharging = false;
  private pendingCast = false;
  private releasePower = 0;
  private weapon: WeaponId = 'pulse';
  private element: ElementId | null = null;
  private readonly elemColor = new THREE.Color(BOLT_GLOW[0], BOLT_GLOW[1], BOLT_GLOW[2]);
  private dustCursor = 0;
  private comboIdx = 0;
  private comboT = 0;
  private time = 0;

  private act: { def: ActionDef; t: number; evt: number; power: number } | null = null;
  private readonly walk: WalkPose = { legSwing: 0, armSwing: 0, bob: 0, twist: 0, lean: 0 };
  private readonly breath: BreathPose = { chest: 0, head: 0 };

  // pose buffers (zero per-frame allocations)
  private readonly pose = new Float32Array(NCH);
  private readonly tmpPose = new Float32Array(NCH);
  private readonly stancePose = new Float32Array(NCH);
  private prevBodyZ = 0;
  private prevBodyY = 0;
  private prevYaw = 0;
  private hairWhipX = 0;
  private hairWhipY = 0;
  private sashWhipX = 0;
  private sashWhipY = 0;

  // fx state
  private fxTier = 2;
  private fxScale = 1;
  private readonly trailGeo: THREE.BufferGeometry;
  private readonly trailMat: THREE.ShaderMaterial;
  private readonly trailMesh: THREE.Mesh;
  private readonly trailBase = new Float32Array(MAX_TRAIL * 3);
  private readonly trailTip = new Float32Array(MAX_TRAIL * 3);
  private readonly trailAge = new Float32Array(MAX_TRAIL);
  private trailCount = 0;
  private trailLife = 0.22;
  private trailUntil = -1;
  private trailMode: 'blade' | 'palm' = 'blade';
  private readonly trailColA = new THREE.Color(BLADE_COL[0], BLADE_COL[1], BLADE_COL[2]);
  private readonly trailColB = new THREE.Color(BLADE_HOT[0], BLADE_HOT[1], BLADE_HOT[2]);
  private readonly arcs: ArcSlot[] = [];
  private readonly rings: RingSlot[] = [];
  private readonly dust: DustSlot[] = [];
  private readonly focusSp: TimedSprite;
  private readonly impactSp: TimedSprite;
  private readonly glintSp: TimedSprite;
  private readonly palmBurstSp: TimedSprite;
  private readonly palmRingSp: TimedSprite;
  private readonly chargeCore: THREE.Sprite;
  private readonly chargeCoreMat: THREE.SpriteMaterial;
  private readonly chargeRingA: THREE.Sprite;
  private readonly chargeRingAMat: THREE.SpriteMaterial;
  private readonly chargeRingB: THREE.Sprite;
  private readonly chargeRingBMat: THREE.SpriteMaterial;
  private readonly chargeGround: RingSlot;
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private arcSeed = 0;

  /** Optional callback fired on every impact beat (lab camera shake / dummy reaction). */
  onStrike: ((kind: StrikeKind, power: number) => void) | null = null;
  /** Optional callback fired for secondary beats (shake, glint). */
  onBeat: ((beat: string, power: number) => void) | null = null;

  constructor(glowTex: THREE.Texture) {
    this.batchMat = createCelBatchMaterial(avatarWhiteMap());
    this.outlineMat = createOutlineMaterial(OUTLINE_THICKNESS);

    // ---- root -> pelvis/legs/torso
    this.root.add(this.body);
    const hipMesh = this.makeMesh(this.pelvisBucket(), false);
    this.body.add(hipMesh);
    hipMesh.position.set(0, HIP_Y + 0.02, 0);

    this.sash.position.set(0, HIP_Y + 0.02, 0);
    this.body.add(this.sash);
    this.sash.add(this.makeMesh(this.sashBucket(), false));

    this.legL.position.set(-0.105, HIP_Y - 0.015, 0);
    this.legR.position.set(0.105, HIP_Y - 0.015, 0);
    this.body.add(this.legL, this.legR);
    this.legL.add(this.makeMesh(this.thighBucket()));
    this.legR.add(this.makeMesh(this.thighBucket()));
    this.shinL.position.set(0, -THIGH_LEN, 0);
    this.shinR.position.set(0, -THIGH_LEN, 0);
    this.legL.add(this.shinL);
    this.legR.add(this.shinR);
    this.shinL.add(this.makeMesh(this.shinBucket()));
    this.shinR.add(this.makeMesh(this.shinBucket()));

    this.spine.position.set(0, HIP_Y, 0);
    this.body.add(this.spine);
    this.spine.add(this.makeMesh(this.torsoBucket()));

    this.head.position.set(0, 0.6, 0);
    this.spine.add(this.head);
    this.head.add(this.makeMesh(this.headBucket()));

    this.hairTail.position.set(0, 0.15, 0.115);
    this.head.add(this.hairTail);
    this.hairTail.add(this.makeMesh(this.hairTailBucket(), false));

    this.armL.position.set(-SHOULDER_X, SHOULDER_Y, 0);
    this.armR.position.set(SHOULDER_X, SHOULDER_Y, 0);
    this.spine.add(this.armL, this.armR);
    this.armL.add(this.makeMesh(this.upperArmBucket(-1)));
    this.armR.add(this.makeMesh(this.upperArmBucket(1)));
    this.foreL.position.set(0, -0.27, 0);
    this.foreR.position.set(0, -0.27, 0);
    this.armL.add(this.foreL);
    this.armR.add(this.foreR);
    this.foreL.add(this.makeMesh(this.forearmBucket(-1), false));
    this.foreR.add(this.makeMesh(this.forearmBucket(1), false));

    // sword wrist pivot (lets the blade snap independently of the forearm)
    this.wristR.position.set(0.01, -0.292, -0.03);
    this.foreR.add(this.wristR);
    this.bladeBase.position.set(0, -0.2, 0);
    this.bladeTip.position.set(0, -0.78, 0);
    this.wristR.add(this.bladeBase, this.bladeTip);

    this.leftHand.position.set(0, -0.292, -0.02);
    this.foreL.add(this.leftHand);
    this.muzzle.position.set(0, -0.8, -0.02);
    this.foreR.add(this.muzzle);

    for (const id of ['pulse', 'breacher', 'rail', 'wakizashi'] as WeaponId[]) {
      const mesh = this.makeMesh(this.weaponBucket(id), false);
      if (id === 'wakizashi') {
        mesh.position.set(0, 0, 0);
        this.wristR.add(mesh);
      } else {
        mesh.position.set(0.01, -0.292, -0.03);
        this.foreR.add(mesh);
      }
      mesh.visible = false;
      this.weapons[id] = mesh;
    }

    // YXZ so yaw leads twist, then pitch, then roll — matches how the poses are authored.
    for (const g of [
      this.body,
      this.spine,
      this.head,
      this.armL,
      this.foreL,
      this.armR,
      this.foreR,
      this.wristR,
      this.legL,
      this.shinL,
      this.legR,
      this.shinR,
    ]) {
      g.rotation.order = 'YXZ';
    }

    // ---- cast glow / idle fist crackle (same anchors as the base avatar)
    this.glowMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.glow = new THREE.Sprite(this.glowMat);
    this.glow.position.set(0, -0.34, -0.07);
    this.glow.scale.setScalar(0.42);
    this.glow.visible = false;
    this.glow.renderOrder = 18;
    this.foreL.add(this.glow);

    this.sparkMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: new THREE.Color(BOLT_GLOW[0], BOLT_GLOW[1], BOLT_GLOW[2]),
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.spark = new THREE.Sprite(this.sparkMat);
    this.spark.position.set(0, -0.325, -0.06);
    this.spark.scale.setScalar(0.24);
    this.spark.renderOrder = 18;
    this.foreR.add(this.spark);

    // ---- procedural fx textures (fall back to glowTex when no DOM, e.g. node tests)
    const tex = makeFxTextures(glowTex);

    // ---- blade trail ribbon
    this.trailGeo = buildTrailGeometry();
    this.trailMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: this.trailColA },
        uColor2: { value: this.trailColB },
        uOpacity: { value: 1 },
      },
      vertexShader: TRAIL_VERT,
      fragmentShader: TRAIL_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.trailMesh = new THREE.Mesh(this.trailGeo, this.trailMat);
    this.trailMesh.frustumCulled = false;
    this.trailMesh.renderOrder = 12;
    this.trailMesh.userData.fx = true;
    this.trailMesh.visible = false;
    this.root.add(this.trailMesh);

    // ---- slash arc pool
    const arcGeo = buildArcGeometry();
    for (let i = 0; i < ARC_POOL; i++) {
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: new THREE.Color(1, 1, 1) },
          uColor2: { value: new THREE.Color(1, 1, 1) },
          uCenter: { value: 0 },
          uSpan: { value: 1.8 },
          uRadius: { value: 1.4 },
          uInner: { value: 0.68 },
          uBow: { value: 0.1 },
          uHead: { value: 0 },
          uTail: { value: 0 },
          uOpacity: { value: 0 },
          uInk: { value: 0.85 },
          uCore: { value: 1 },
          uSeed: { value: i * 1.7 },
        },
        vertexShader: ARC_VERT,
        fragmentShader: ARC_FRAG,
        transparent: true,
        premultipliedAlpha: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
      });
      const mesh = new THREE.Mesh(arcGeo, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = 11;
      mesh.userData.fx = true;
      mesh.visible = false;
      mesh.rotation.order = 'YXZ';
      this.root.add(mesh);
      this.arcs.push({ mesh, mat, active: false, t: 0, life: 0.3, reveal: 0.08, opacity: 1, spin: 0 });
    }

    // ---- ground shock rings
    const ringGeo = new THREE.RingGeometry(0.5, 1.0, 56, 1);
    ringGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < RING_POOL; i++) {
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: new THREE.Color(1, 1, 1) },
          uOpacity: { value: 0 },
        },
        vertexShader: RING_VERT,
        fragmentShader: RING_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        fog: false,
      });
      const mesh = new THREE.Mesh(ringGeo, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = 9;
      mesh.userData.fx = true;
      mesh.visible = false;
      mesh.position.y = 0.03;
      this.root.add(mesh);
      this.rings.push({ mesh, mat, active: false, t: 0, life: 0.36, r0: 0.4, r1: 2, opacity: 1, spin: 0 });
    }
    const cgMat = (this.rings[0]!.mat as THREE.ShaderMaterial).clone();
    cgMat.uniforms.uColor = { value: new THREE.Color(BOLT_GLOW[0], BOLT_GLOW[1], BOLT_GLOW[2]) };
    cgMat.uniforms.uOpacity = { value: 0 };
    const cgMesh = new THREE.Mesh(ringGeo, cgMat);
    cgMesh.frustumCulled = false;
    cgMesh.renderOrder = 8;
    cgMesh.userData.fx = true;
    cgMesh.visible = false;
    cgMesh.position.set(0, 0.028, -0.04);
    this.root.add(cgMesh);
    this.chargeGround = { mesh: cgMesh, mat: cgMat, active: false, t: 0, life: 1, r0: 0.5, r1: 1.8, opacity: 1, spin: 0 };

    // ---- timed sprites
    this.focusSp = new TimedSprite(tex.focus, true, false, 40);
    this.focusSp.sprite.position.set(0, 1.12, 0.05);
    this.root.add(this.focusSp.sprite);

    this.impactSp = new TimedSprite(tex.burst, true, false, 30);
    this.root.add(this.impactSp.sprite);

    this.glintSp = new TimedSprite(tex.glint, true, false, 34);
    this.glintSp.sprite.position.set(0, -0.78, 0);
    this.wristR.add(this.glintSp.sprite);

    this.palmBurstSp = new TimedSprite(tex.burst, true, false, 32);
    this.palmBurstSp.sprite.position.set(0, -0.37, -0.1);
    this.foreL.add(this.palmBurstSp.sprite);

    this.palmRingSp = new TimedSprite(tex.ring, true, false, 31);
    this.palmRingSp.sprite.position.set(0, -0.37, -0.1);
    this.foreL.add(this.palmRingSp.sprite);

    // ---- charge orb + orbiting rings (children of the left forearm)
    this.chargeCoreMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.chargeCore = new THREE.Sprite(this.chargeCoreMat);
    this.chargeCore.position.set(0, -0.37, -0.1);
    this.chargeCore.renderOrder = 19;
    this.chargeCore.visible = false;
    this.foreL.add(this.chargeCore);

    this.chargeRingAMat = new THREE.SpriteMaterial({
      map: tex.ring,
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      rotation: 0.4,
    });
    this.chargeRingA = new THREE.Sprite(this.chargeRingAMat);
    this.chargeRingA.position.set(0, -0.37, -0.1);
    this.chargeRingA.renderOrder = 20;
    this.chargeRingA.visible = false;
    this.foreL.add(this.chargeRingA);

    this.chargeRingBMat = new THREE.SpriteMaterial({
      map: tex.ring,
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      rotation: 1.1,
    });
    this.chargeRingB = new THREE.Sprite(this.chargeRingBMat);
    this.chargeRingB.position.set(0, -0.37, -0.1);
    this.chargeRingB.renderOrder = 20;
    this.chargeRingB.visible = false;
    this.foreL.add(this.chargeRingB);

    // ---- dust puff pool
    for (let i = 0; i < DUST_MAX; i++) {
      const sp = new TimedSprite(tex.puff, false, true, 6);
      this.root.add(sp.sprite);
      this.dust.push({ sp, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0.45, s0: 0.2, s1: 0.6, t: 0, active: false });
    }

    this.setWeapon('pulse');
    this.root.visible = false;
    this.applyPose(0, ZERO_UPDATE);
  }
  private pelvisBucket(): Bucket {
    const b = new Bucket();
    // black baggy trouser seat
    b.add(new THREE.SphereGeometry(0.172, 8, 6), 'trousers', matrix(0, 0.01, 0, 0, 0, 0, 1.06, 0.72, 0.9));
    // gi hem over the hips
    b.add(new THREE.CylinderGeometry(0.192, 0.204, 0.085, 8), 'giDark', matrix(0, 0.0, 0, 0, 0, 0, 1, 1, 0.84));
    // brown rope belt: double wrap with a front knot and two hanging rope ends
    b.add(new THREE.TorusGeometry(0.178, 0.024, 5, 12), 'rope', matrix(0, 0.125, 0, Math.PI / 2, 0, 0, 1, 0.84, 1));
    b.add(new THREE.TorusGeometry(0.18, 0.02, 5, 12), 'ropeDark', matrix(0, 0.096, 0, Math.PI / 2, 0, 0, 1, 0.84, 1));
    b.add(new THREE.SphereGeometry(0.042, 6, 5), 'rope', matrix(0.055, 0.115, -0.155, 0, 0, 0, 1.1, 0.9, 0.8));
    b.add(new THREE.CylinderGeometry(0.016, 0.012, 0.16, 5), 'rope', matrix(0.085, 0.03, -0.158, 0.12, 0, -0.22));
    b.add(new THREE.CylinderGeometry(0.015, 0.011, 0.13, 5), 'ropeDark', matrix(0.02, 0.04, -0.162, 0.1, 0, 0.18));
    return b;
  }

  private sashBucket(): Bucket {
    const b = new Bucket();
    // cream back tail (left of spine)
    b.add(new THREE.BoxGeometry(0.088, 0.46, 0.024), 'lapel', matrix(-0.06, -0.14, 0.155, -0.14, 0, 0.06));
    b.add(new THREE.BoxGeometry(0.094, 0.038, 0.03), 'gold', matrix(-0.087, -0.355, 0.222, -0.14, 0, 0.06));
    // brown patterned back tail (right of spine)
    b.add(new THREE.BoxGeometry(0.078, 0.5, 0.024), 'tasset', matrix(0.066, -0.17, 0.16, -0.17, 0, -0.05));
    b.add(new THREE.BoxGeometry(0.07, 0.05, 0.03), 'tassetCream', matrix(0.093, -0.405, 0.242, -0.17, 0, -0.05));
    for (let i = 0; i < 3; i++) {
      b.add(
        new THREE.BoxGeometry(0.034, 0.034, 0.03),
        'gold',
        matrix(0.05 + i * 0.008, -0.06 - i * 0.1, 0.178 + i * 0.017, -0.17, 0, Math.PI / 4 - 0.05),
      );
    }
    // long patterned front-left tab hanging from the belt
    b.add(new THREE.BoxGeometry(0.082, 0.5, 0.024), 'tasset', matrix(-0.075, -0.19, -0.16, 0.1, 0, 0.07));
    b.add(new THREE.BoxGeometry(0.086, 0.04, 0.03), 'tassetCream', matrix(-0.105, -0.425, -0.19, 0.1, 0, 0.07));
    for (let i = 0; i < 3; i++) {
      b.add(
        new THREE.BoxGeometry(0.036, 0.036, 0.03),
        'gold',
        matrix(-0.055 - i * 0.009, -0.07 - i * 0.11, -0.178 - i * 0.012, 0.1, 0, Math.PI / 4 + 0.07),
      );
    }
    // side cream tab on the right hip
    b.add(new THREE.BoxGeometry(0.07, 0.42, 0.022), 'tassetCream', matrix(0.188, -0.15, 0.015, 0, 0, -0.14));
    b.add(new THREE.BoxGeometry(0.075, 0.036, 0.028), 'tasset', matrix(0.218, -0.345, 0.015, 0, 0, -0.14));
    return b;
  }

  private torsoBucket(): Bucket {
    const b = new Bucket();
    // black sleeveless gi: tapered chest with a slight forward pectoral mass
    b.add(new THREE.CylinderGeometry(0.228, 0.168, 0.38, 8), 'gi', matrix(0, 0.27, 0, 0, 0, 0, 1, 1, 0.8));
    b.add(new THREE.SphereGeometry(0.2, 8, 6), 'gi', matrix(0, 0.335, -0.012, 0, 0, 0, 1.1, 0.66, 0.72));
    // sleeveless armhole caps (tucked in so the bare shoulders stay visible)
    b.add(new THREE.SphereGeometry(0.074, 7, 5), 'gi', matrix(0.2, 0.428, 0, 0, 0, -0.2, 0.8, 0.88, 0.95));
    b.add(new THREE.SphereGeometry(0.074, 7, 5), 'gi', matrix(-0.2, 0.428, 0, 0, 0, 0.2, 0.8, 0.88, 0.95));

    // white undershirt draped in the open V neckline
    const shirtShape = new THREE.Shape();
    shirtShape.moveTo(-0.078, 0.085);
    shirtShape.lineTo(0.078, 0.085);
    shirtShape.lineTo(0, -0.07);
    shirtShape.closePath();
    b.add(new THREE.ShapeGeometry(shirtShape), 'shirt', matrix(0, 0.395, -0.17, -0.08, Math.PI, 0));

    // crossed cream sash lapels (kimono wrap): left shoulder → right waist over the top,
    // right shoulder tucked underneath at the sternum
    b.add(new THREE.BoxGeometry(0.058, 0.4, 0.03), 'lapel', matrix(-0.021, 0.305, -0.166, -0.11, 0, 0.592));
    b.add(new THREE.BoxGeometry(0.054, 0.28, 0.028), 'lapelShade', matrix(0.06, 0.355, -0.157, -0.11, 0, -0.559));
    // gold piping along the inner neckline edges of both lapels
    b.add(new THREE.BoxGeometry(0.015, 0.39, 0.014), 'gold', matrix(0.017, 0.305, -0.17, -0.11, 0, 0.592));
    b.add(new THREE.BoxGeometry(0.014, 0.27, 0.014), 'gold', matrix(0.025, 0.355, -0.161, -0.11, 0, -0.559));
    // bunched sash knot where the lapels meet the belt
    b.add(new THREE.SphereGeometry(0.05, 6, 5), 'lapel', matrix(0.055, 0.115, -0.152, 0, 0, 0, 1.2, 0.85, 0.7));

    // gold-trimmed standing collar + neck
    b.add(new THREE.CylinderGeometry(0.108, 0.15, 0.088, 8), 'giDark', matrix(0, 0.475, 0, 0, 0, 0, 1, 1, 0.85));
    b.add(new THREE.TorusGeometry(0.11, 0.014, 4, 10), 'gold', matrix(0, 0.516, 0, Math.PI / 2, 0, 0, 1, 0.85, 1));
    b.add(new THREE.CylinderGeometry(0.06, 0.068, 0.11, 7), 'skin', matrix(0, 0.545, 0));

    // gold dragon embroidery coiling over the left chest, laid on top of the lapel
    const frontZ = (x: number) => -0.188 + Math.abs(x) * 0.08;
    const dragon: Array<[number, number, number, number]> = [
      // x, y, radius, tilt
      [-0.134, 0.398, 0.024, 0.5], // head
      [-0.106, 0.373, 0.017, 0.2],
      [-0.084, 0.344, 0.016, 0.9],
      [-0.107, 0.314, 0.016, 0.4],
      [-0.117, 0.278, 0.015, 1.1],
      [-0.084, 0.252, 0.015, 0.2],
      [-0.056, 0.27, 0.014, 1.0],
      [-0.031, 0.242, 0.013, 0.4],
      [-0.023, 0.206, 0.012, 0.9],
      [-0.047, 0.178, 0.01, 0.5],
    ];
    for (const [x, y, r, tilt] of dragon) {
      b.add(
        new THREE.SphereGeometry(r, 6, 4),
        'goldBright',
        matrix(x, y, frontZ(x) - 0.006, 0, 0, tilt, 1, 1.15, 0.42),
      );
    }
    // dragon horns, snout and whisker spikes
    b.add(new THREE.BoxGeometry(0.034, 0.012, 0.012), 'gold', matrix(-0.155, 0.42, frontZ(-0.155) - 0.006, 0, 0, -0.75));
    b.add(new THREE.BoxGeometry(0.03, 0.011, 0.012), 'gold', matrix(-0.163, 0.398, frontZ(-0.163) - 0.006, 0, 0, -0.15));
    b.add(new THREE.BoxGeometry(0.012, 0.052, 0.012), 'gold', matrix(-0.108, 0.32, frontZ(-0.108) - 0.006, 0, 0, 0.5));
    b.add(new THREE.BoxGeometry(0.012, 0.052, 0.012), 'gold', matrix(-0.062, 0.294, frontZ(-0.062) - 0.006, 0, 0, -0.5));

    // gold trim down the spine + back emblem so the rear silhouette still reads
    b.add(new THREE.BoxGeometry(0.026, 0.3, 0.02), 'gold', matrix(0, 0.29, 0.176, 0.08, 0, 0));
    b.add(new THREE.BoxGeometry(0.075, 0.075, 0.024), 'gold', matrix(0, 0.365, 0.172, 0.08, 0, Math.PI / 4));
    b.add(new THREE.SphereGeometry(0.022, 6, 4), 'giDark', matrix(0, 0.365, 0.184, 0, 0, 0, 1, 1, 0.5));
    b.add(new THREE.BoxGeometry(0.19, 0.024, 0.02), 'giDark', matrix(0, 0.435, 0.156, 0.12, 0, 0));
    return b;
  }

  private headBucket(): Bucket {
    const b = new Bucket();
    // skull + jawline
    b.add(new THREE.SphereGeometry(0.132, 10, 8), 'skin', matrix(0, 0.11, 0, 0, 0, 0, 0.94, 1.04, 0.97));
    b.add(new THREE.SphereGeometry(0.095, 8, 6), 'skin', matrix(0, 0.05, -0.04, 0, 0, 0, 0.94, 0.86, 0.86));
    // ears
    b.add(new THREE.SphereGeometry(0.03, 6, 5), 'skin', matrix(0.124, 0.105, 0.01, 0, 0, 0, 0.42, 1, 0.75));
    b.add(new THREE.SphereGeometry(0.03, 6, 5), 'skin', matrix(-0.124, 0.105, 0.01, 0, 0, 0, 0.42, 1, 0.75));
    // sharp eyes: narrow white slits, amber iris, dark pupil
    for (const side of [-1, 1] as const) {
      const x = side * 0.052;
      b.add(new THREE.SphereGeometry(0.016, 6, 4), 'shirt', matrix(x, 0.118, -0.114, 0, 0, side * 0.16, 1.25, 0.4, 0.35));
      b.add(new THREE.SphereGeometry(0.0095, 6, 4), 'iris', matrix(x - side * 0.002, 0.117, -0.121, 0, 0, 0, 0.95, 1.0, 0.5));
      b.add(new THREE.SphereGeometry(0.0045, 5, 4), 'ink', matrix(x - side * 0.002, 0.117, -0.125));
      // sharp brows angled down toward the nose
      b.add(new THREE.BoxGeometry(0.062, 0.017, 0.018), 'hair', matrix(x, 0.147, -0.116, 0, side * 0.14, side * 0.3));
    }
    // nose + confident smirk (tilted mouth line with a lifted corner)
    b.add(new THREE.BoxGeometry(0.018, 0.042, 0.03), 'skin', matrix(0, 0.088, -0.123, 0.24, 0, 0));
    b.add(new THREE.BoxGeometry(0.026, 0.01, 0.014), 'skinShade', matrix(0, 0.07, -0.12));
    b.add(new THREE.BoxGeometry(0.042, 0.007, 0.012), 'ink', matrix(0.011, 0.041, -0.124, 0, 0, 0.12));
    b.add(new THREE.BoxGeometry(0.008, 0.016, 0.01), 'ink', matrix(0.031, 0.049, -0.12, 0, 0, 0.12));

    // black tousled hair: cap sits back from the face, spikes over the crown and brow
    b.add(new THREE.SphereGeometry(0.138, 9, 7), 'hair', matrix(0, 0.15, 0.035, 0, 0, 0, 0.99, 0.9, 1.0));
    // forehead fringe
    b.add(new THREE.ConeGeometry(0.05, 0.15, 5), 'hair', matrix(0.0, 0.205, -0.09, -1.75, 0, 0.05));
    b.add(new THREE.ConeGeometry(0.047, 0.14, 5), 'hair', matrix(0.068, 0.198, -0.078, -1.85, 0, -0.42));
    b.add(new THREE.ConeGeometry(0.047, 0.14, 5), 'hair', matrix(-0.068, 0.198, -0.078, -1.85, 0, 0.42));
    b.add(new THREE.ConeGeometry(0.045, 0.13, 5), 'hair', matrix(0.116, 0.168, -0.04, -1.7, 0, -0.75));
    b.add(new THREE.ConeGeometry(0.045, 0.13, 5), 'hair', matrix(-0.116, 0.168, -0.04, -1.7, 0, 0.75));
    // crown spikes (tousled, uneven directions)
    b.add(new THREE.ConeGeometry(0.058, 0.18, 5), 'hair', matrix(0.01, 0.26, 0.0, 0.18, 0, -0.16));
    b.add(new THREE.ConeGeometry(0.052, 0.16, 5), 'hair', matrix(-0.072, 0.25, 0.02, 0.12, 0, 0.46));
    b.add(new THREE.ConeGeometry(0.052, 0.16, 5), 'hair', matrix(0.078, 0.25, 0.025, -0.05, 0, -0.52));
    b.add(new THREE.ConeGeometry(0.05, 0.17, 5), 'hair', matrix(0.0, 0.24, 0.092, 0.62, 0, 0.08));
    b.add(new THREE.ConeGeometry(0.046, 0.15, 5), 'hair', matrix(-0.072, 0.22, 0.1, 0.56, 0, 0.52));
    b.add(new THREE.ConeGeometry(0.046, 0.15, 5), 'hair', matrix(0.072, 0.22, 0.1, 0.56, 0, -0.52));
    b.add(new THREE.ConeGeometry(0.044, 0.14, 5), 'hair', matrix(0.032, 0.252, -0.05, -0.4, 0, -0.28));
    // blue-black sheen strands on the crown
    b.add(new THREE.BoxGeometry(0.02, 0.095, 0.022), 'hairSheen', matrix(-0.036, 0.252, 0.012, 0.25, 0.3, 0.32));
    b.add(new THREE.BoxGeometry(0.018, 0.08, 0.02), 'hairSheen', matrix(0.05, 0.238, 0.05, 0.3, -0.3, -0.3));
    // sideburns and nape hair
    b.add(new THREE.BoxGeometry(0.02, 0.08, 0.04), 'hair', matrix(0.121, 0.112, -0.042, 0, 0, 0.08));
    b.add(new THREE.BoxGeometry(0.02, 0.08, 0.04), 'hair', matrix(-0.121, 0.112, -0.042, 0, 0, -0.08));
    b.add(new THREE.BoxGeometry(0.175, 0.1, 0.07), 'hair', matrix(0, 0.065, 0.11, 0, 0, 0));
    b.add(new THREE.ConeGeometry(0.04, 0.11, 5), 'hair', matrix(0.062, 0.03, 0.118, 2.85, 0, -0.15));
    b.add(new THREE.ConeGeometry(0.04, 0.11, 5), 'hair', matrix(-0.062, 0.03, 0.118, 2.85, 0, 0.15));
    b.add(new THREE.ConeGeometry(0.045, 0.13, 5), 'hair', matrix(0, 0.015, 0.128, 2.95, 0, 0.05));
    return b;
  }

  private hairTailBucket(): Bucket {
    const b = new Bucket();
    // loose strands trailing down and back from the nape (swayed by the hairTail group)
    b.add(new THREE.ConeGeometry(0.044, 0.3, 5), 'hair', matrix(0.0, -0.11, 0.06, 2.6, 0, 0));
    b.add(new THREE.ConeGeometry(0.036, 0.23, 5), 'hair', matrix(0.048, -0.08, 0.05, 2.5, 0, -0.26));
    b.add(new THREE.ConeGeometry(0.034, 0.21, 5), 'hair', matrix(-0.048, -0.07, 0.055, 2.56, 0, 0.24));
    b.add(new THREE.ConeGeometry(0.03, 0.16, 5), 'hairSheen', matrix(0.012, -0.05, 0.075, 2.45, 0, -0.08));
    return b;
  }

  private upperArmBucket(side: -1 | 1): Bucket {
    const b = new Bucket();
    // bare muscular arm: deltoid, bicep, elbow
    b.add(new THREE.SphereGeometry(0.088, 7, 5), 'skin', matrix(0, 0.01, 0, 0, 0, 0, 1.02, 0.9, 0.98));
    b.add(new THREE.CylinderGeometry(0.072, 0.058, 0.19, 7), 'skin', matrix(0, -0.1, 0));
    b.add(new THREE.SphereGeometry(0.066, 7, 5), 'skin', matrix(0, -0.095, -0.012, 0, 0, 0, 0.95, 1.14, 0.9));
    b.add(new THREE.SphereGeometry(0.054, 6, 5), 'skin', matrix(0, -0.2, 0));
    if (side === 1) {
      // white cloth band wrapped around the right bicep with trailing tails
      b.add(new THREE.CylinderGeometry(0.077, 0.073, 0.055, 8), 'wrap', matrix(0, -0.09, 0, 0, 0, 0.06));
      b.add(new THREE.BoxGeometry(0.022, 0.14, 0.014), 'wrap', matrix(0.022, -0.115, 0.085, 0.5, 0, 0.22));
      b.add(new THREE.BoxGeometry(0.02, 0.1, 0.012), 'lapelShade', matrix(-0.005, -0.11, 0.09, 0.68, 0, 0.34));
    } else {
      // layered left-shoulder pauldron with gold rim, top ridge and emblem
      b.add(new THREE.SphereGeometry(0.118, 8, 6), 'pauldron', matrix(-0.022, 0.042, 0, 0, 0, -0.12, 1.12, 0.78, 1.02));
      b.add(new THREE.SphereGeometry(0.108, 8, 5), 'giDark', matrix(-0.036, -0.022, 0, 0, 0, -0.16, 1.02, 0.52, 0.96));
      b.add(new THREE.TorusGeometry(0.102, 0.013, 4, 12), 'gold', matrix(-0.022, 0.008, 0, Math.PI / 2 + 0.08, 0, 0, 1.1, 0.95, 1));
      b.add(new THREE.BoxGeometry(0.024, 0.022, 0.17), 'pauldronLit', matrix(-0.044, 0.105, 0, 0, 0, -0.22));
      b.add(new THREE.SphereGeometry(0.026, 6, 4), 'gold', matrix(-0.086, 0.05, -0.055, 0, 0, 0, 1, 1, 0.6));
      b.add(new THREE.BoxGeometry(0.05, 0.014, 0.07), 'pauldronLit', matrix(-0.075, -0.055, 0, 0, 0, -0.45));
    }
    return b;
  }

  private forearmBucket(side: -1 | 1): Bucket {
    const b = new Bucket();
    // muscular forearm upper half, then white cloth wraps down to the wrist
    b.add(new THREE.CylinderGeometry(0.054, 0.05, 0.1, 7), 'skin', matrix(0, -0.05, 0));
    b.add(new THREE.SphereGeometry(0.058, 7, 5), 'skin', matrix(0, -0.048, -0.008, 0, 0, 0, 0.95, 1.12, 0.9));
    b.add(new THREE.CylinderGeometry(0.058, 0.055, 0.066, 8), 'wrap', matrix(0, -0.118, 0, 0, 0, 0.14));
    b.add(new THREE.CylinderGeometry(0.056, 0.053, 0.064, 8), 'lapelShade', matrix(0, -0.172, 0, 0, 0, -0.12));
    b.add(new THREE.CylinderGeometry(0.053, 0.049, 0.06, 8), 'wrap', matrix(0, -0.224, 0, 0, 0, 0.15));
    // dark fingerless glove: cuff, palm, knuckle plate, exposed fingertips
    b.add(new THREE.CylinderGeometry(0.053, 0.05, 0.036, 8), 'glove', matrix(0, -0.252, 0));
    b.add(new THREE.SphereGeometry(0.05, 8, 6), 'glove', matrix(0, -0.292, 0, 0, 0, 0, 0.86, 1.1, 0.82));
    b.add(new THREE.BoxGeometry(0.064, 0.03, 0.05), 'glovePlate', matrix(0, -0.316, -0.02));
    b.add(new THREE.BoxGeometry(0.017, 0.05, 0.03), 'skin', matrix(-0.022, -0.348, -0.014));
    b.add(new THREE.BoxGeometry(0.018, 0.054, 0.032), 'skin', matrix(0.0, -0.352, -0.016));
    b.add(new THREE.BoxGeometry(0.017, 0.05, 0.03), 'skin', matrix(0.022, -0.348, -0.014));
    b.add(new THREE.BoxGeometry(0.018, 0.042, 0.03), 'glove', matrix(-0.044, -0.305, -0.018, 0, 0, 0.3));
    if (side === -1) {
      // prayer-bead bracelet around the left wrist, with a small hanging bead
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const bx = Math.cos(a) * 0.058;
        const bz = Math.sin(a) * 0.056;
        b.add(new THREE.SphereGeometry(0.014, 5, 4), i % 2 === 0 ? 'bead' : 'beadLight', matrix(bx, -0.205, bz));
      }
      b.add(new THREE.SphereGeometry(0.016, 5, 4), 'beadLight', matrix(0.024, -0.238, -0.048));
      b.add(new THREE.CylinderGeometry(0.006, 0.006, 0.03, 4), 'ropeDark', matrix(0.022, -0.222, -0.045, 0.2, 0, 0.1));
    }
    // lightning-blue crackle woven around the fist and forearm
    const bolts: Array<[number, number, number, number, number, number]> = [
      // x, y, z, rz, rx, length
      [0.048, -0.3, -0.032, 0.5, 0.3, 0.12],
      [-0.048, -0.3, -0.036, -0.55, -0.2, 0.1],
      [0.022, -0.36, -0.046, 0.32, 0.5, 0.075],
      [-0.028, -0.345, -0.048, -0.42, 0.4, 0.07],
      [0.052, -0.17, -0.03, 0.9, 0.1, 0.08],
      [-0.052, -0.205, -0.03, -0.85, -0.1, 0.07],
    ];
    for (const [x, y, z, rz, rx, len] of bolts) {
      b.add(new THREE.BoxGeometry(0.012, len, 0.012), 'bolt', matrix(x, y, z, rx, 0, rz));
    }
    b.add(new THREE.SphereGeometry(0.016, 5, 4), 'bolt', matrix(side * 0.02, -0.325, -0.04, 0, 0, 0, 1.2, 0.8, 0.5));
    return b;
  }

  private thighBucket(): Bucket {
    const b = new Bucket();
    // baggy black martial-arts trouser leg
    b.add(
      new THREE.CylinderGeometry(0.132, 0.104, THIGH_LEN, 8),
      'trousers',
      matrix(0, -THIGH_LEN / 2, 0, 0, 0, 0, 1.02, 1, 0.98),
    );
    b.add(new THREE.SphereGeometry(0.126, 8, 5), 'trousers', matrix(0, -0.1, 0, 0, 0, 0, 1.06, 0.55, 1.04));
    b.add(new THREE.SphereGeometry(0.102, 7, 5), 'trousers', matrix(0, -THIGH_LEN + 0.02, 0, 0, 0, 0, 1.02, 0.82, 1.0));
    return b;
  }

  private shinBucket(): Bucket {
    const b = new Bucket();
    // trouser leg blousing over the top of the boot
    b.add(new THREE.CylinderGeometry(0.114, 0.088, 0.17, 8), 'trousers', matrix(0, -0.075, 0, 0, 0, 0, 1.02, 1, 0.98));
    b.add(new THREE.CylinderGeometry(0.1, 0.092, 0.05, 8), 'trousers', matrix(0, -0.165, 0, 0, 0, 0, 1.02, 1, 1.0));
    // brown combat boot: cloth wrap, shaft, straps, laces, toe cap and sole
    b.add(new THREE.CylinderGeometry(0.088, 0.082, 0.048, 8), 'bootDark', matrix(0, -0.205, 0));
    b.add(new THREE.CylinderGeometry(0.08, 0.07, 0.19, 8), 'boot', matrix(0, -0.3, 0));
    b.add(new THREE.CylinderGeometry(0.083, 0.083, 0.02, 8), 'bootDark', matrix(0, -0.252, 0));
    b.add(new THREE.CylinderGeometry(0.075, 0.072, 0.02, 8), 'bootDark', matrix(0, -0.33, 0));
    for (let i = 0; i < 3; i++) {
      const y = -0.235 - i * 0.045;
      b.add(new THREE.BoxGeometry(0.05, 0.011, 0.012), 'lace', matrix(0, y, -0.074, 0, 0, 0.5));
      b.add(new THREE.BoxGeometry(0.05, 0.011, 0.012), 'lace', matrix(0, y, -0.074, 0, 0, -0.5));
    }
    b.add(new THREE.BoxGeometry(0.105, 0.075, 0.23), 'boot', matrix(0, -0.41, -0.05));
    b.add(new THREE.BoxGeometry(0.098, 0.066, 0.075), 'bootDark', matrix(0, -0.412, -0.152));
    b.add(new THREE.BoxGeometry(0.1, 0.05, 0.06), 'bootDark', matrix(0, -0.42, 0.055));
    b.add(new THREE.BoxGeometry(0.112, 0.03, 0.25), 'sole', matrix(0, -0.46, -0.055));
    return b;
  }

  private weaponBucket(id: WeaponId): Bucket {
    const b = new Bucket();
    // authored pointing down -Y from the grip at origin (matches the hanging/raised forearm)
    if (id === 'pulse') {
      b.add(new THREE.BoxGeometry(0.075, 0.4, 0.1), 'iron', matrix(0, -0.15, 0));
      b.add(new THREE.BoxGeometry(0.05, 0.27, 0.03), 'ironDark', matrix(0, -0.17, 0.062));
      b.add(new THREE.CylinderGeometry(0.022, 0.026, 0.24, 6), 'ironDark', matrix(0, -0.45, 0));
      b.add(new THREE.CylinderGeometry(0.045, 0.045, 0.05, 6), 'brass', matrix(0, -0.17, 0));
      b.add(new THREE.BoxGeometry(0.06, 0.17, 0.09), 'wood', matrix(0, 0.05, 0.02));
      b.add(new THREE.SphereGeometry(0.02, 6, 5), 'tealGlow', matrix(0, -0.25, -0.055));
    } else if (id === 'breacher') {
      b.add(new THREE.BoxGeometry(0.07, 0.3, 0.09), 'wood', matrix(0, -0.05, 0));
      b.add(new THREE.CylinderGeometry(0.036, 0.042, 0.44, 7), 'ironDark', matrix(0, -0.38, 0));
      b.add(new THREE.CylinderGeometry(0.047, 0.047, 0.05, 7), 'brass', matrix(0, -0.2, 0));
      b.add(new THREE.BoxGeometry(0.075, 0.04, 0.1), 'iron', matrix(0, -0.1, 0));
      b.add(new THREE.SphereGeometry(0.018, 6, 5), 'ember', matrix(0, -0.17, 0.05));
    } else if (id === 'rail') {
      b.add(new THREE.BoxGeometry(0.032, 0.92, 0.055), 'wood', matrix(0, -0.42, 0, 0, 0, 0.06));
      b.add(new THREE.BoxGeometry(0.05, 0.2, 0.065), 'bootDark', matrix(0, -0.04, 0));
      b.add(new THREE.BoxGeometry(0.008, 0.86, 0.01), 'steel', matrix(0, -0.42, 0.085));
      b.add(new THREE.BoxGeometry(0.056, 0.06, 0.062), 'brass', matrix(0, -0.3, 0));
    } else {
      b.add(new THREE.BoxGeometry(0.042, 0.18, 0.05), 'ironDark', matrix(0, -0.02, 0));
      b.add(new THREE.BoxGeometry(0.09, 0.022, 0.1), 'brass', matrix(0, -0.115, 0));
      b.add(new THREE.BoxGeometry(0.018, 0.62, 0.052), 'steel', matrix(0, -0.43, 0));
      b.add(new THREE.BoxGeometry(0.014, 0.54, 0.014), 'brass', matrix(0, -0.41, -0.03));
    }
    return b;
  }

  private makeMesh(bucket: Bucket, outline = true): THREE.Mesh {
    return bucket.build(this.batchMat, outline ? this.outlineMat : null, this.outlineMeshes);
  }

  // ---- public API (same surface as Avatar)

  setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  get visible(): boolean {
    return this.root.visible;
  }

  /** True while a one-shot blade action (swing / heavy / flinch / cast) is driving the body. */
  get hasAction(): boolean {
    return this.act !== null;
  }

  /**
   * Composite mode: move the blade's pooled FX and animated wakizashi onto a visible host.
   * Root-space FX (crescents, rings, trail, focus lines, bursts, dust) parent to the avatar
   * root; the wakizashi + glint follow a mount synced to this rig's wrist; palm FX ride the
   * host forearm.
   */
  attachVisuals(hostRoot: THREE.Group, wristMount: THREE.Group, foreLHost: THREE.Group): void {
    this.wristR.remove(this.weapons.wakizashi);
    wristMount.add(this.weapons.wakizashi);
    this.wristR.remove(this.glintSp.sprite);
    wristMount.add(this.glintSp.sprite);
    foreLHost.add(this.palmBurstSp.sprite, this.palmRingSp.sprite, this.chargeCore, this.chargeRingA, this.chargeRingB);
    const fx: THREE.Object3D[] = [
      this.trailMesh,
      ...this.arcs.map((a) => a.mesh),
      ...this.rings.map((r) => r.mesh),
      this.chargeGround.mesh,
      this.focusSp.sprite,
      this.impactSp.sprite,
      ...this.dust.map((d) => d.sp.sprite),
    ];
    for (const o of fx) {
      o.userData.fx = true;
      hostRoot.add(o);
    }
  }

  /** Copy this rig's wrist transform onto the external mount. */
  syncVisualMount(wristMount: THREE.Group): void {
    wristMount.position.copy(this.wristR.position);
    wristMount.quaternion.copy(this.wristR.quaternion);
    wristMount.scale.copy(this.wristR.scale);
  }

  setWeapon(id: WeaponId): void {
    this.weapon = id;
    for (const key of Object.keys(this.weapons) as WeaponId[]) this.weapons[key].visible = key === id;
  }

  setElement(id: ElementId | null): void {
    this.element = id;
    if (id) {
      const g = ELEMENTS[id].glow;
      this.elemColor.setRGB(g[0], g[1], g[2]);
    }
  }

  /** Blade swing / gun recoil kick (0..1.5). With the wakizashi equipped this drives the combo. */
  kick(strength = 1): void {
    if (this.weapon === 'wakizashi') {
      if (strength >= 1.25) {
        this.comboIdx = 2;
        this.comboT = 1.25;
        this.startAction(ACT_HIT3, 1);
      } else {
        const next = this.comboT > 0 ? (this.comboIdx + 1) % 3 : 0;
        this.comboIdx = next;
        this.comboT = 1.25;
        this.startAction(next === 2 ? ACT_HIT3 : next === 1 ? ACT_HIT2 : ACT_HIT1, 1);
      }
    } else {
      this.kickAmt = Math.min(1.5, this.kickAmt + strength);
    }
  }

  /** Play a specific wakizashi swing (lab + future heavy-attack hook). */
  swing(kind: BladeV3Swing): void {
    if (kind === 'hit3') {
      this.comboIdx = 2;
      this.comboT = 1.25;
      this.startAction(ACT_HIT3, 1);
    } else if (kind === 'heavy') {
      this.comboIdx = 0;
      this.comboT = 0;
      this.startAction(ACT_HEAVY, 1);
    } else if (kind === 'hit2') {
      this.comboIdx = 1;
      this.comboT = 1.25;
      this.startAction(ACT_HIT2, 1);
    } else {
      this.comboIdx = 0;
      this.comboT = 1.25;
      this.startAction(ACT_HIT1, 1);
    }
  }

  heavy(): void {
    this.swing('heavy');
  }

  /** Hit-reaction flinch (hook for damagePlayer when the player is struck). */
  flinch(strength = 1): void {
    this.startAction(ACT_FLINCH, Math.max(0.4, Math.min(1.4, strength)));
  }

  /** Start the one-handed cast pose; release resolves to castRelease (if charging) or castLight. */
  cast(element: ElementId, _duration = 0.3): void {
    this.element = element;
    const g = ELEMENTS[element].glow;
    this.elemColor.setRGB(g[0], g[1], g[2]);
    this.releasePower = clamp(this.chargeT, 0, 1);
    this.pendingCast = true;
  }

  /** Clear all combat state and effects (lab seeking / respawn). */
  resetCombat(): void {
    this.act = null;
    this.channelW = 0;
    this.chargeT = 0;
    this.channelT = 0;
    this.wasCharging = false;
    this.pendingCast = false;
    this.releasePower = 0;
    this.comboIdx = 0;
    this.comboT = 0;
    this.kickAmt = 0;
    this.trailCount = 0;
    this.trailUntil = -1;
    this.trailMesh.visible = false;
    this.trailGeo.setDrawRange(0, 0);
    for (const a of this.arcs) {
      a.active = false;
      a.mesh.visible = false;
    }
    for (const r of this.rings) {
      r.active = false;
      r.mesh.visible = false;
    }
    this.chargeGround.mesh.visible = false;
    for (const d of this.dust) {
      d.active = false;
      d.sp.hide();
    }
    this.focusSp.hide();
    this.impactSp.hide();
    this.glintSp.hide();
    this.palmBurstSp.hide();
    this.palmRingSp.hide();
    this.chargeCore.visible = false;
    this.chargeRingA.visible = false;
    this.chargeRingB.visible = false;
    this.hairWhipX = 0;
    this.hairWhipY = 0;
    this.sashWhipX = 0;
    this.sashWhipY = 0;
    this.prevBodyZ = 0;
    this.prevBodyY = 0;
    this.prevYaw = 0;
    this.moveT = 0;
    this.sprintT = 0;
    this.aimT = 0;
    this.airT = 0;
    this.phase = 0;
    this.swordW = this.weapon === 'wakizashi' ? 1 : 0;
    this.applyPose(0, ZERO_UPDATE);
  }

  /** Apply quality tier rules: ink outlines and shadow casting follow the profile; fx follow q.vfx. */
  setQuality(q: QualitySettings): void {
    for (const hull of this.outlineMeshes) hull.visible = q.outlines;
    const shadows = q.enemyShadows && q.shadow > 0;
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      if (m.userData.inkOutline || m.userData.fx) return;
      m.castShadow = shadows;
      m.receiveShadow = false;
    });
    this.fxTier = q.vfx;
    this.fxScale = q.particleScale;
    if (this.fxTier < 2) {
      this.focusSp.hide();
      this.impactSp.hide();
      this.glintSp.hide();
      this.palmBurstSp.hide();
      this.palmRingSp.hide();
      for (const r of this.rings) {
        r.active = false;
        r.mesh.visible = false;
      }
      for (const d of this.dust) {
        d.active = false;
        d.sp.hide();
      }
    }
    if (this.fxTier < 1) {
      for (const a of this.arcs) {
        a.active = false;
        a.mesh.visible = false;
      }
      this.trailCount = 0;
      this.trailMesh.visible = false;
      this.trailGeo.setDrawRange(0, 0);
      this.chargeRingA.visible = false;
      this.chargeRingB.visible = false;
      this.chargeGround.mesh.visible = false;
    }
  }

  leftHandWorld(out: THREE.Vector3): THREE.Vector3 {
    return this.leftHand.getWorldPosition(out);
  }

  muzzleWorld(out: THREE.Vector3): THREE.Vector3 {
    return this.muzzle.getWorldPosition(out);
  }

  /** Chest-height ray anchor for elemental cast origins. */
  castOrigin(out: THREE.Vector3): THREE.Vector3 {
    return out.set(this.root.position.x, this.root.position.y + 1.24, this.root.position.z);
  }

  // ---- lab / integration introspection

  get stateName(): BladeV3State | null {
    return this.act ? this.act.def.name : null;
  }

  get stateT(): number {
    return this.act ? this.act.t : 0;
  }

  get stateDuration(): number {
    return this.act ? this.act.def.duration : 0;
  }

  get charge(): number {
    return this.chargeT;
  }

  get chargingNow(): boolean {
    return this.wasCharging;
  }

  get comboStep(): number {
    return this.comboIdx;
  }

  /** World-space anchors for tests / pose debugging. */
  debugAnchors(): Record<string, [number, number, number]> {
    this.root.updateWorldMatrix(true, true);
    const out: Record<string, [number, number, number]> = {};
    const rec = (name: string, o: THREE.Object3D): void => {
      o.getWorldPosition(this.tmpA);
      out[name] = [this.tmpA.x, this.tmpA.y, this.tmpA.z];
    };
    rec('spine', this.spine);
    rec('head', this.head);
    rec('leftHand', this.leftHand);
    rec('bladeBase', this.bladeBase);
    rec('bladeTip', this.bladeTip);
    rec('legL', this.legL);
    rec('shinL', this.shinL);
    rec('legR', this.legR);
    return out;
  }

  update(dt: number, s: AvatarUpdate): void {
    this.applyPose(Math.max(0, dt), s);
  }

  // ---- action helpers

  private startAction(def: ActionDef, power: number): void {
    const act = { def, t: 0, evt: 0, power };
    this.act = act;
    const evs = def.events;
    while (act.evt < evs.length && evs[act.evt]!.t <= 0) {
      this.fireEvent(evs[act.evt]!, act);
      act.evt++;
    }
  }

  private sampleAction(def: ActionDef, t: number, out: Float32Array): void {
    const keys = def.keys;
    const first = keys[0]!;
    if (t <= first.t) {
      out.set(first.pose);
      return;
    }
    const last = keys[keys.length - 1]!;
    if (t >= last.t) {
      out.set(last.pose);
      return;
    }
    let i = 1;
    while (i < keys.length - 1 && t > keys[i]!.t) i++;
    const a = keys[i - 1]!;
    const b = keys[i]!;
    const span = b.t - a.t;
    const u = span > 1e-6 ? ease(b.ease, (t - a.t) / span) : 1;
    for (let c = 0; c < NCH; c++) out[c] = a.pose[c]! + (b.pose[c]! - a.pose[c]!) * u;
  }

  // ---- events + fx

  private fireEvent(ev: FxEvent, _act: { def: ActionDef; t: number; evt: number; power: number }): void {
    switch (ev.k) {
      case 'arc':
        this.fireArc(ev);
        break;
      case 'trail': {
        const col = fxColor(ev.color, this.element);
        this.trailMode = ev.mode;
        this.trailUntil = ev.t + ev.dur;
        this.trailLife = 0.22;
        this.trailColA.setRGB(col[0], col[1], col[2]);
        this.trailColB.setRGB(col[3], col[4], col[5]);
        break;
      }
      case 'strike': {
        const col = fxColor(ev.color ?? 'blade', this.element);
        const pos = ev.pos ?? [0, 1.2, -1.35];
        if (this.fxTier >= 2) {
          this.impactSp.sprite.position.set(pos[0], pos[1], pos[2]);
          this.impactSp.fire(0.18, 0.4, 1.5 * ev.power + 0.4, 0.95, col[3], col[4], col[5], 0.8, this.arcSeed * 0.7);
        }
        this.onStrike?.(ev.kind, ev.power);
        break;
      }
      case 'focus': {
        if (this.fxTier >= 2) {
          const col = fxColor(ev.color, this.element);
          const spin = this.arcSeed % 2 === 0 ? 0.9 : -0.9;
          this.focusSp.fire(
            ev.dur,
            3.8 + 0.7 * ev.power,
            5.4 + 1.1 * ev.power,
            0.68 * Math.min(1, ev.power + 0.3),
            col[3] * 0.9,
            col[4] * 0.9,
            col[5] * 0.9,
            spin,
            this.arcSeed * 0.5,
          );
        }
        break;
      }
      case 'palm': {
        if (this.fxTier >= 2) {
          const col = fxColor(ev.color, this.element);
          this.palmBurstSp.fire(ev.dur, 0.25, 1.3 * ev.power + 0.35, 1, col[3], col[4], col[5], 1.4, this.arcSeed);
          this.palmRingSp.fire(ev.dur * 1.15, 0.2, 1.6 * ev.power + 0.6, 0.9, col[0], col[1], col[2], 0, 0);
        }
        break;
      }
      case 'groundRing':
        this.fireRing(ev);
        break;
      case 'dust':
        if (this.fxTier >= 2) this.spawnDust(ev.x, ev.z, ev.count, ev.power);
        break;
      case 'glint':
        if (this.fxTier >= 2) this.glintSp.fire(ev.dur, 0.22, 1.05, 1.0, 2.2, 2.0, 1.55, 2.4, 0.3);
        break;
      case 'shake':
        this.onBeat?.('shake', ev.power);
        break;
    }
    this.arcSeed++;
  }

  private fireArc(ev: ArcEv): void {
    if (this.fxTier < 1) return;
    let slot = this.arcs[0]!;
    for (const a of this.arcs) {
      if (!a.active) {
        slot = a;
        break;
      }
      if (a.t / a.life > slot.t / slot.life) slot = a;
    }
    const col = fxColor(ev.color, this.element);
    const u = slot.mat.uniforms;
    (u.uColor!.value as THREE.Color).setRGB(col[0], col[1], col[2]);
    (u.uColor2!.value as THREE.Color).setRGB(col[3], col[4], col[5]);
    u.uCenter!.value = (ev.center * Math.PI) / 180;
    u.uSpan!.value = (ev.span * Math.PI) / 180;
    u.uRadius!.value = ev.radius;
    u.uInner!.value = ev.inner;
    u.uBow!.value = ev.bow ?? 0.1;
    u.uHead!.value = 0;
    u.uTail!.value = 0;
    u.uOpacity!.value = 1;
    u.uInk!.value = ev.ink ?? 0.85;
    u.uCore!.value = ev.core ?? 1;
    u.uSeed!.value = (this.arcSeed % 17) * 0.37 + 0.11;
    slot.mesh.position.set(ev.pos[0], ev.pos[1], ev.pos[2]);
    slot.mesh.rotation.set(ev.rot[0], ev.rot[1], ev.rot[2]);
    slot.mesh.visible = true;
    slot.active = true;
    slot.t = 0;
    slot.life = ev.life;
    slot.reveal = ev.reveal;
    slot.opacity = 1;
  }

  private fireRing(ev: { dur: number; r0: number; r1: number; color: 'blade' | 'element' | 'hurt' }): void {
    if (this.fxTier < 2) return;
    let slot = this.rings[0]!;
    for (const r of this.rings) {
      if (!r.active) {
        slot = r;
        break;
      }
    }
    const col = fxColor(ev.color, this.element);
    slot.active = true;
    slot.t = 0;
    slot.life = ev.dur;
    slot.r0 = ev.r0;
    slot.r1 = ev.r1;
    slot.opacity = 0.95;
    slot.spin = 0.6;
    slot.mat.uniforms.uColor!.value.setRGB(col[0] * 1.1, col[1] * 1.1, col[2] * 1.1);
    slot.mat.uniforms.uOpacity!.value = 0.95;
    slot.mesh.position.set(0, 0.03, -0.05);
    slot.mesh.scale.setScalar(ev.r0);
    slot.mesh.rotation.y = 0;
    slot.mesh.visible = true;
  }

  private spawnDust(x: number, z: number, count: number, power: number): void {
    const n = Math.max(1, Math.round(count * (0.5 + this.fxScale * 0.5)));
    for (let i = 0; i < n; i++) {
      let idx = -1;
      for (let k = 0; k < DUST_MAX; k++) {
        const j = (this.dustCursor + k) % DUST_MAX;
        if (!this.dust[j]!.active) {
          idx = j;
          break;
        }
      }
      if (idx < 0) idx = this.dustCursor % DUST_MAX;
      this.dustCursor = (idx + 1) % DUST_MAX;
      const d = this.dust[idx]!;
      const h1 = hash01(this.arcSeed * 13 + i * 7 + 1) - 0.5;
      const h2 = hash01(this.arcSeed * 17 + i * 11 + 3) - 0.5;
      const h3 = hash01(this.arcSeed * 19 + i * 5 + 5);
      d.x = x + h1 * 0.24;
      d.y = 0.07 + h3 * 0.06;
      d.z = z + h2 * 0.22;
      d.vx = h1 * 1.5;
      d.vz = h2 * 1.2 + 0.45;
      d.vy = 0.3 + h3 * 0.55 * power;
      d.life = 0.34 + h3 * 0.2 + power * 0.08;
      d.s0 = (0.15 + Math.abs(h2) * 0.1) * (0.7 + power * 0.5);
      d.s1 = d.s0 * (2.2 + power * 0.8);
      d.t = 0;
      d.active = true;
      d.sp.mat.color.setRGB(0.5, 0.48, 0.47);
      d.sp.sprite.position.set(d.x, d.y, d.z);
      d.sp.sprite.scale.setScalar(d.s0);
      d.sp.sprite.visible = true;
    }
  }

  // ---- animation core

  private applyPose(dt: number, s: AvatarUpdate): void {
    const step = Math.max(0, dt);
    const moving = clamp(s.move, 0, 1.4);
    this.moveT = damp(this.moveT, moving, 12, step);
    this.sprintT = damp(this.sprintT, clamp(s.sprint, 0, 1), 10, step);
    this.aimT = damp(this.aimT, clamp(s.aiming, 0, 1), 14, step);
    this.airT = damp(this.airT, s.onGround ? 0 : 1, 12, step);
    this.kickAmt = damp(this.kickAmt, 0, 11, step);
    this.swordW = damp(this.swordW, this.weapon === 'wakizashi' ? 1 : 0, 14, step);
    if (this.comboT > 0) {
      this.comboT -= step;
      if (this.comboT <= 0) this.comboIdx = 0;
    }

    // ---- cast state machine: hold = channel layer, release = one-shot action
    const wasCharging = this.wasCharging;
    this.wasCharging = s.charging;
    if (s.charging) {
      if (!wasCharging) this.channelT = 0;
      this.channelT += step;
      this.chargeT = Math.min(1, this.chargeT + step / CHARGE_TIME);
    } else {
      this.chargeT = Math.max(0, this.chargeT - step * 4);
    }
    this.channelW = damp(this.channelW, s.charging ? 1 : 0, s.charging ? 18 : 26, step);
    if (this.pendingCast) {
      this.pendingCast = false;
      if (wasCharging && !s.charging && this.releasePower > 0.12) {
        this.startAction(ACT_CAST_RELEASE, Math.max(0.4, this.releasePower));
      } else {
        this.startAction(ACT_CAST_LIGHT, 1);
      }
    }

    // ---- advance one-shot action + fire its beats
    if (this.act) {
      const a = this.act;
      a.t += step;
      const evs = a.def.events;
      while (a.evt < evs.length && a.t >= evs[a.evt]!.t) {
        this.fireEvent(evs[a.evt]!, a);
        a.evt++;
      }
      if (a.t >= a.def.duration) this.act = null;
    }

    // ---- locomotion base
    const amp = clamp(this.moveT, 0, 1.2) * (1 - this.airT * 0.85);
    if (s.onGround && amp > 0.02) {
      this.phase += step * (4.6 + 6.2 * Math.min(moving, 1.4) + this.sprintT * 2.4);
    }
    const walk = walkCycle(this.phase, amp, this.sprintT, this.walk);
    const br = breathe(s.time, this.breath);
    const air = this.airT;
    const p = this.pose;

    const stride = Math.min(1, amp);
    const hipL = walk.legSwing;
    const hipR = -walk.legSwing;
    const kneeL = -Math.max(0, Math.sin(this.phase + Math.PI * 0.5)) * 0.85 * stride;
    const kneeR = -Math.max(0, Math.sin(this.phase - Math.PI * 0.5)) * 0.85 * stride;
    const rising = clamp(s.velY / 6, -1, 1);

    p[CH.bodyY] = walk.bob * (1 - air);
    p[CH.bodyX] = 0;
    p[CH.bodyZ] = 0;
    p[CH.hipYaw] = 0;
    p[CH.hipPitch] = 0;
    p[CH.hipRoll] = 0;
    p[CH.spinePitch] = walk.lean + this.aimT * 0.02 + this.kickAmt * 0.035;
    p[CH.spineYaw] = walk.twist * (1 - this.aimT * 0.7);
    p[CH.spineRoll] = Math.sin(this.phase) * 0.02 * amp;
    p[CH.headPitch] = -walk.lean * 0.55 - this.aimT * 0.03 + br.head;
    p[CH.headYaw] = -p[CH.spineYaw]! * 0.6;
    p[CH.headRoll] = 0;
    const armPose = weaponArmPose(this.sprintT, this.aimT, this.kickAmt);
    p[CH.armRx] = armPose[0] + walk.armSwing * 0.22 + air * 0.22;
    p[CH.armRy] = -0.1;
    p[CH.armRz] = 0.13;
    p[CH.foreRx] = armPose[1];
    p[CH.foreRy] = 0;
    p[CH.foreRz] = 0.05;
    p[CH.wristRx] = 0;
    p[CH.wristRy] = 0;
    p[CH.wristRz] = 0;
    p[CH.armLx] = 0.07 + walk.armSwing * 0.7 + air * 0.35;
    p[CH.armLy] = 0;
    p[CH.armLz] = -0.16;
    p[CH.foreLx] = 0.24 + Math.max(0, -walk.armSwing) * 0.4;
    p[CH.foreLy] = 0;
    p[CH.foreLz] = 0;
    p[CH.legLx] = lerp(hipL, 0.42 + rising * 0.18, air);
    p[CH.legLy] = 0;
    p[CH.legLz] = 0;
    p[CH.shinLx] = lerp(kneeL, -0.9 - Math.max(0, -rising) * 0.2, air);
    p[CH.legRx] = lerp(hipR, -0.22 + rising * 0.12, air);
    p[CH.legRy] = 0;
    p[CH.legRz] = 0;
    p[CH.shinRx] = lerp(kneeR, -0.6, air);

    // ---- sword-ready stance layer (wakizashi only)
    if (this.swordW > 0.001) {
      const st = this.stancePose;
      st.set(READY_ARR);
      const run = this.sprintT;
      const mv = Math.min(1, this.moveT);
      const gnd = 1 - air;
      st[CH.legLx] += hipL * 0.85 * gnd;
      st[CH.shinLx] += kneeL * 0.85 * gnd;
      st[CH.legRx] += hipR * 0.85 * gnd;
      st[CH.shinRx] += kneeR * 0.85 * gnd;
      st[CH.legLx] = lerp(st[CH.legLx]!, p[CH.legLx]!, air);
      st[CH.legLz] = lerp(st[CH.legLz]!, p[CH.legLz]!, air);
      st[CH.shinLx] = lerp(st[CH.shinLx]!, p[CH.shinLx]!, air);
      st[CH.legRx] = lerp(st[CH.legRx]!, p[CH.legRx]!, air);
      st[CH.legRz] = lerp(st[CH.legRz]!, p[CH.legRz]!, air);
      st[CH.shinRx] = lerp(st[CH.shinRx]!, p[CH.shinRx]!, air);
      st[CH.bodyY] = lerp(READY_ARR[CH.bodyY]!, -0.03, run * 0.75) + walk.bob * gnd;
      st[CH.spinePitch] += 0.05 * mv * gnd + 0.1 * run * mv * gnd + air * 0.12;
      st[CH.spineYaw] += walk.twist * 0.6 * gnd;
      st[CH.headYaw] += -walk.twist * 0.4 * gnd;
      st[CH.armRx] += walk.armSwing * 0.2 * gnd - run * 0.28 * mv;
      st[CH.armRz] += run * 0.1;
      st[CH.armLx] += walk.armSwing * 0.45 * gnd;
      st[CH.foreLx] += Math.max(0, -walk.armSwing) * 0.25 * gnd;
      st[CH.headPitch] += br.head * 0.6;
      const sway = Math.sin(s.time * 1.7) * 0.012;
      st[CH.armRx] += sway;
      st[CH.armLx] -= sway;
      st[CH.spinePitch] += sway * 0.6;
      const w = this.swordW;
      for (let i = 0; i < NCH; i++) p[i] += (st[i]! - p[i]!) * w;
    }

    const swordOn = this.swordW > 0.5;

    // ---- cast channel layer (hold-charge)
    if (this.channelW > 0.001) {
      const tp = this.tmpPose;
      const ce = clamp(this.chargeT, 0, 1);
      const ces = ce * ce * (3 - 2 * ce);
      for (let i = 0; i < NCH; i++) tp[i] = CH_LO_ARR[i]! + (CH_HI_ARR[i]! - CH_LO_ARR[i]!) * ces;
      const tr = ce * ce;
      const tt = s.time;
      tp[CH.spineRoll] += Math.sin(tt * 43) * 0.016 * tr + Math.sin(tt * 27 + 1.3) * 0.008 * tr;
      tp[CH.armLx] += Math.sin(tt * 51 + 0.4) * 0.02 * tr;
      tp[CH.armLy] += Math.sin(tt * 47 + 1.9) * 0.018 * tr;
      tp[CH.foreLx] += Math.sin(tt * 39) * 0.025 * tr;
      tp[CH.armRx] += Math.sin(tt * 45 + 0.8) * 0.016 * tr;
      tp[CH.bodyY] += Math.sin(tt * 31) * 0.006 * tr;
      tp[CH.headPitch] += Math.sin(tt * 37 + 2.1) * 0.012 * tr;
      const cw = this.channelW;
      if (swordOn) {
        for (let i = 0; i < NCH; i++) p[i] += (tp[i]! - p[i]!) * cw;
      } else {
        for (let i = 0; i < RIGHT_ARM_START; i++) p[i] += (tp[i]! - p[i]!) * cw;
        for (let i = RIGHT_ARM_END; i < NCH; i++) p[i] += (tp[i]! - p[i]!) * cw;
      }
    }

    // ---- one-shot action layer
    if (this.act) {
      const a = this.act;
      this.sampleAction(a.def, a.t, this.tmpPose);
      let w = Math.min(1, a.t / 0.035) * clamp((a.def.duration - a.t) / 0.08, 0, 1);
      w = Math.max(0, w);
      if (a.def.usesSword || swordOn) {
        for (let i = 0; i < NCH; i++) p[i] += (this.tmpPose[i]! - p[i]!) * w;
      } else {
        for (let i = 0; i < RIGHT_ARM_START; i++) p[i] += (this.tmpPose[i]! - p[i]!) * w;
        for (let i = RIGHT_ARM_END; i < NCH; i++) p[i] += (this.tmpPose[i]! - p[i]!) * w;
      }
      if (a.power > 0.6 && a.t > 0.08) {
        const tr = (a.power - 0.6) * 0.012 * w * Math.exp(-(a.t - 0.08) * 3.2);
        p[CH.spineRoll] += Math.sin(s.time * 59) * tr;
        p[CH.armRx] += Math.sin(s.time * 67 + 0.8) * tr * 0.8;
        p[CH.armLx] += Math.sin(s.time * 53 + 1.7) * tr * 0.6;
        p[CH.bodyY] += Math.sin(s.time * 43) * tr * 0.4;
      }
    }

    // ---- write joints
    this.body.position.set(p[CH.bodyX]!, p[CH.bodyY]!, p[CH.bodyZ]!);
    this.body.rotation.set(-p[CH.hipPitch]!, p[CH.hipYaw]!, p[CH.hipRoll]!);
    this.spine.position.y = HIP_Y + br.chest * 0.45;
    this.spine.rotation.set(-p[CH.spinePitch]!, p[CH.spineYaw]!, p[CH.spineRoll]!);
    this.head.rotation.set(p[CH.headPitch]!, p[CH.headYaw]!, p[CH.headRoll]!);
    this.armR.rotation.set(p[CH.armRx]!, p[CH.armRy]!, p[CH.armRz]!);
    this.foreR.rotation.set(p[CH.foreRx]!, p[CH.foreRy]!, p[CH.foreRz]!);
    this.wristR.rotation.set(p[CH.wristRx]!, p[CH.wristRy]!, p[CH.wristRz]!);
    this.armL.rotation.set(p[CH.armLx]!, p[CH.armLy]!, p[CH.armLz]!);
    this.foreL.rotation.set(p[CH.foreLx]!, p[CH.foreLy]!, p[CH.foreLz]!);
    this.legL.rotation.set(p[CH.legLx]!, p[CH.legLy]!, p[CH.legLz]!);
    this.shinL.rotation.x = p[CH.shinLx]!;
    this.legR.rotation.set(p[CH.legRx]!, p[CH.legRy]!, p[CH.legRz]!);
    this.shinR.rotation.x = p[CH.shinRx]!;

    // ---- secondary motion: hair + sash whip from body velocity, lift while channelling
    const invStep = step > 1e-4 ? 1 / step : 0;
    const velZ = (p[CH.bodyZ]! - this.prevBodyZ) * invStep;
    const velY = (p[CH.bodyY]! - this.prevBodyY) * invStep;
    const yawNow = p[CH.hipYaw]! + p[CH.spineYaw]!;
    const velYaw = (yawNow - this.prevYaw) * invStep;
    this.prevBodyZ = p[CH.bodyZ]!;
    this.prevBodyY = p[CH.bodyY]!;
    this.prevYaw = yawNow;
    if (step > 1e-4) {
      const whipTX = clamp(-velZ * 0.075 - velY * 0.05, -0.25, 0.9);
      const whipTY = clamp(-velYaw * 0.06, -0.65, 0.65);
      this.hairWhipX = damp(this.hairWhipX, whipTX, 9, step);
      this.hairWhipY = damp(this.hairWhipY, whipTY, 9, step);
      this.sashWhipX = damp(this.sashWhipX, whipTX * 0.8, 8, step);
      this.sashWhipY = damp(this.sashWhipY, whipTY * 0.9, 8, step);
    }
    const drag = this.sprintT * 0.22 + Math.min(this.moveT, 1.2) * 0.15;
    const lift = this.channelW * (0.22 + 0.42 * clamp(this.chargeT, 0, 1));
    this.hairTail.rotation.x =
      -0.04 - drag * 0.85 - air * 0.12 + Math.sin(s.time * 2.3) * 0.055 + Math.sin(this.phase) * 0.07 * amp - lift - this.hairWhipX;
    this.hairTail.rotation.y = this.hairWhipY * 0.9;
    this.hairTail.rotation.z =
      Math.sin(s.time * 1.7 + 0.6) * 0.045 + Math.sin(this.phase * 0.5) * 0.08 * amp + this.hairWhipY * 0.4;
    this.sash.rotation.x =
      -drag * 0.7 - air * 0.18 + Math.sin(s.time * 1.6) * 0.03 + Math.sin(this.phase + 0.6) * 0.07 * amp - lift * 0.85 - this.sashWhipX;
    this.sash.rotation.z =
      Math.sin(s.time * 1.25 + 1.2) * 0.025 + Math.sin(this.phase * 0.5) * 0.055 * amp + this.sashWhipY * 0.5;

    // ---- fx
    this.updateArcs(step);
    this.updateRings(step);
    this.updateDust(step);
    this.focusSp.update(step);
    this.impactSp.update(step);
    this.glintSp.update(step);
    this.palmBurstSp.update(step);
    this.palmRingSp.update(step);
    this.updateCharge(step, s);
    this.updateTrail(step, s);
  }

  private updateArcs(dt: number): void {
    for (let i = 0; i < this.arcs.length; i++) {
      const a = this.arcs[i]!;
      if (!a.active) continue;
      a.t += dt;
      const k = a.t / a.life;
      if (k >= 1) {
        a.active = false;
        a.mesh.visible = false;
        continue;
      }
      const head = ease('out', clamp(a.t / a.reveal, 0, 1));
      const tail = ease('smooth', clamp((a.t - a.reveal * 0.35) / (a.life * 0.78), 0, 1));
      const fadeT = clamp((k - 0.5) / 0.5, 0, 1);
      const fade = 1 - fadeT * fadeT * (3 - 2 * fadeT);
      a.mat.uniforms.uHead!.value = head;
      a.mat.uniforms.uTail!.value = tail;
      a.mat.uniforms.uOpacity!.value = a.opacity * fade;
    }
  }

  private updateRings(dt: number): void {
    for (let i = 0; i < this.rings.length; i++) {
      const r = this.rings[i]!;
      if (!r.active) continue;
      r.t += dt;
      const k = r.t / r.life;
      if (k >= 1) {
        r.active = false;
        r.mesh.visible = false;
        continue;
      }
      const e = 1 - (1 - k) * (1 - k);
      r.mesh.scale.setScalar(r.r0 + (r.r1 - r.r0) * e);
      r.mesh.rotation.y = r.spin * k;
      r.mat.uniforms.uOpacity!.value = r.opacity * Math.pow(1 - k, 1.6);
    }
  }

  private updateDust(dt: number): void {
    for (let i = 0; i < DUST_MAX; i++) {
      const d = this.dust[i]!;
      if (!d.active) continue;
      d.t += dt;
      const k = d.t / d.life;
      if (k >= 1) {
        d.active = false;
        d.sp.sprite.visible = false;
        continue;
      }
      const e = 1 - (1 - k) * (1 - k);
      const pos = d.sp.sprite.position;
      pos.set(d.x + d.vx * d.t, d.y + d.vy * d.t + 0.25 * d.t * d.t, d.z + d.vz * d.t);
      d.sp.sprite.scale.setScalar(d.s0 + (d.s1 - d.s0) * e);
      d.sp.mat.opacity = 0.55 * Math.pow(1 - k, 1.5);
    }
  }

  private updateCharge(dt: number, s: AvatarUpdate): void {
    const cw = this.channelW;
    const ce = clamp(this.chargeT, 0, 1);
    const t = s.time;
    if (cw > 0.01) {
      const g = this.elemColor;
      const pulse = 0.86 + 0.14 * Math.sin(t * 23);
      this.glow.visible = true;
      const gk = 0.42 + 0.14 * ce;
      this.glowMat.color.copy(g).multiplyScalar(gk);
      this.glowMat.opacity = cw * (0.6 + 0.32 * ce) * pulse;
      this.glow.scale.setScalar((0.34 + 0.62 * ce + 0.05 * Math.sin(t * 17)) * (0.85 + 0.15 * cw));
      this.chargeCore.visible = true;
      this.chargeCoreMat.color.setRGB(1.55, 1.2, 0.72).lerp(g, 0.2);
      this.chargeCoreMat.opacity = cw * (0.6 + 0.28 * ce);
      this.chargeCore.scale.setScalar(0.14 + 0.26 * ce + 0.03 * Math.sin(t * 29));
      const ringOn = this.fxTier >= 1;
      this.chargeRingA.visible = ringOn;
      this.chargeRingB.visible = ringOn;
      this.chargeGround.mesh.visible = ringOn;
      if (ringOn) {
        this.chargeRingAMat.color.copy(g).multiplyScalar(0.55);
        this.chargeRingAMat.opacity = cw * (0.45 + 0.4 * ce);
        this.chargeRingA.scale.setScalar(0.42 + 0.5 * ce + 0.06 * Math.sin(t * 9));
        this.chargeRingAMat.rotation += dt * (1.5 + 2.5 * ce);
        this.chargeRingBMat.color.copy(g).multiplyScalar(0.5);
        this.chargeRingBMat.opacity = cw * (0.35 + 0.35 * ce);
        this.chargeRingB.scale.setScalar(0.62 + 0.78 * ce + 0.07 * Math.sin(t * 7 + 1.2));
        this.chargeRingBMat.rotation -= dt * (1.1 + 1.9 * ce);
        this.chargeGround.mat.uniforms.uColor!.value.copy(g).multiplyScalar(0.42);
        this.chargeGround.mat.uniforms.uOpacity!.value = cw * (0.28 + 0.28 * ce);
        this.chargeGround.mesh.scale.setScalar(0.5 + 0.92 * ce + 0.04 * Math.sin(t * 6));
        this.chargeGround.mesh.rotation.y += dt * 0.7;
      }
    } else {
      this.chargeRingA.visible = false;
      this.chargeRingB.visible = false;
      this.chargeCore.visible = false;
      this.chargeGround.mesh.visible = false;
      const flicker = 0.5 + 0.3 * Math.sin(t * 11) + 0.2 * Math.sin(t * 23 + 1.3);
      this.glow.visible = true;
      this.glowMat.color.setRGB(BOLT_GLOW[0], BOLT_GLOW[1], BOLT_GLOW[2]);
      this.glowMat.opacity = 0.16 + 0.14 * Math.max(0, flicker);
      this.glow.scale.setScalar(0.2 + 0.035 * Math.sin(t * 19));
    }
    const sparkFlicker = 0.55 + 0.3 * Math.sin(t * 12.5 + 0.9) + 0.2 * Math.sin(t * 21.5);
    this.sparkMat.opacity = 0.2 + 0.18 * Math.max(0, sparkFlicker);
    this.spark.scale.setScalar(0.22 + 0.04 * Math.sin(t * 17.5 + 0.4));
  }

  private updateTrail(dt: number, _s: AvatarUpdate): void {
    const a = this.act;
    const sampling = a !== null && a.t <= this.trailUntil && this.fxTier >= 1;
    for (let i = 0; i < this.trailCount; i++) this.trailAge[i]! += dt;
    if (sampling) {
      this.root.updateWorldMatrix(true, true);
      if (this.trailMode === 'palm') {
        this.leftHand.getWorldPosition(this.tmpA);
        this.root.worldToLocal(this.tmpA);
        this.tmpB.set(this.tmpA.x, this.tmpA.y + 0.04, this.tmpA.z - 0.85);
      } else {
        this.bladeBase.getWorldPosition(this.tmpA);
        this.root.worldToLocal(this.tmpA);
        this.bladeTip.getWorldPosition(this.tmpB);
        this.root.worldToLocal(this.tmpB);
        this.tmpB.sub(this.tmpA).multiplyScalar(1.16).add(this.tmpA);
      }
      let moving = true;
      if (this.trailCount > 0) {
        const dbx = this.tmpA.x - this.trailBase[0]!;
        const dby = this.tmpA.y - this.trailBase[1]!;
        const dbz = this.tmpA.z - this.trailBase[2]!;
        const dtx = this.tmpB.x - this.trailTip[0]!;
        const dty = this.tmpB.y - this.trailTip[1]!;
        const dtz = this.tmpB.z - this.trailTip[2]!;
        moving = dbx * dbx + dby * dby + dbz * dbz + dtx * dtx + dty * dty + dtz * dtz > 0.0016;
      }
      const n = moving ? Math.min(this.trailCount, MAX_TRAIL - 1) : this.trailCount;
      if (moving) {
      for (let i = n; i > 0; i--) {
        const s3 = (i - 1) * 3;
        const d3 = i * 3;
        this.trailBase[d3] = this.trailBase[s3]!;
        this.trailBase[d3 + 1] = this.trailBase[s3 + 1]!;
        this.trailBase[d3 + 2] = this.trailBase[s3 + 2]!;
        this.trailTip[d3] = this.trailTip[s3]!;
        this.trailTip[d3 + 1] = this.trailTip[s3 + 1]!;
        this.trailTip[d3 + 2] = this.trailTip[s3 + 2]!;
        this.trailAge[i] = this.trailAge[i - 1]!;
      }
      this.trailBase[0] = this.tmpA.x;
      this.trailBase[1] = this.tmpA.y;
      this.trailBase[2] = this.tmpA.z;
      this.trailTip[0] = this.tmpB.x;
      this.trailTip[1] = this.tmpB.y;
      this.trailTip[2] = this.tmpB.z;
      this.trailAge[0] = 0;
      this.trailCount = n + 1;
      }
    }
    while (this.trailCount > 0 && this.trailAge[this.trailCount - 1]! > this.trailLife) this.trailCount--;
    if (this.trailCount < 2) {
      if (this.trailMesh.visible) {
        this.trailMesh.visible = false;
        this.trailGeo.setDrawRange(0, 0);
      }
      return;
    }
    const posAttr = this.trailGeo.getAttribute('position') as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    const uvAttr = this.trailGeo.getAttribute('uv') as THREE.BufferAttribute;
    const uv = uvAttr.array as Float32Array;
    for (let i = 0; i < this.trailCount; i++) {
      const s3 = i * 3;
      const v = i * 6;
      arr[v] = this.trailBase[s3]!;
      arr[v + 1] = this.trailBase[s3 + 1]!;
      arr[v + 2] = this.trailBase[s3 + 2]!;
      arr[v + 3] = this.trailTip[s3]!;
      arr[v + 4] = this.trailTip[s3 + 1]!;
      arr[v + 5] = this.trailTip[s3 + 2]!;
      const u = Math.min(1, this.trailAge[i]! / this.trailLife);
      uv[i * 4] = u;
      uv[i * 4 + 2] = u;
    }
    posAttr.needsUpdate = true;
    uvAttr.needsUpdate = true;
    this.trailGeo.setDrawRange(0, (this.trailCount - 1) * 6);
    this.trailMesh.visible = true;
  }
}

function hash01(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** Drop-in alias so the variant can replace `Avatar` directly. */
export { BladeV3Avatar as Avatar };
