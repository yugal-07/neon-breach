import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { loadModule } from './helpers/load.mjs';

const { ChaseCamera, THIRD_PERSON, walkCycle, breathe, weaponArmPose, castArmPose } = await loadModule('/src/game/thirdperson.ts');
const { Avatar } = await loadModule('/src/game/avatar.ts');
const { effectiveQuality } = await loadModule('/src/game/constants.ts');

function makeCamera() {
  const camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.06, 900);
  camera.rotation.order = 'YXZ';
  return camera;
}

function input(overrides = {}) {
  return { x: 0, y: 0, z: 0, groundY: 0, yaw: 0, pitch: 0, aim: 0, ...overrides };
}

test('chase camera sits behind the right shoulder and keeps the aim ray on yaw/pitch', () => {
  const rig = new ChaseCamera();
  const camera = makeCamera();
  rig.update(1 / 60, input({ yaw: 0.4, pitch: 0.1 }), camera);
  const fwd = new THREE.Vector3(-Math.sin(0.4) * Math.cos(0.1), Math.sin(0.1), -Math.cos(0.4) * Math.cos(0.1));
  const right = new THREE.Vector3(Math.cos(0.4), 0, -Math.sin(0.4));
  const pivot = new THREE.Vector3(0, THIRD_PERSON.PIVOT_HEIGHT, 0);
  const expected = pivot.clone().addScaledVector(fwd, -THIRD_PERSON.DISTANCE).addScaledVector(right, THIRD_PERSON.SHOULDER);
  expected.y += THIRD_PERSON.EYE_RISE;
  assert.ok(camera.position.distanceTo(expected) < 1e-4, 'camera lands at the orbit offset');
  const look = camera.getWorldDirection(new THREE.Vector3());
  assert.ok(look.distanceTo(fwd) < 1e-6, 'camera forward matches aim yaw/pitch');
  assert.ok(camera.position.dot(fwd) < pivot.dot(fwd) - 2, 'camera is behind the player');
  assert.ok(camera.position.dot(right) > pivot.dot(right), 'camera is offset to the right shoulder');
});

test('chase camera clamps pitch and stays above the ground', () => {
  const rig = new ChaseCamera();
  const camera = makeCamera();
  rig.update(1 / 60, input({ pitch: 9 }), camera);
  assert.ok(Math.abs(camera.rotation.x - THIRD_PERSON.PITCH_MAX) < 1e-6);
  rig.update(1 / 60, input({ pitch: -9 }), camera);
  assert.ok(Math.abs(camera.rotation.x - THIRD_PERSON.PITCH_MIN) < 1e-6);
  // Aiming down pushes the camera upward; ground clamp keeps it above the floor.
  assert.ok(camera.position.y >= 0.3);
  const rig2 = new ChaseCamera();
  rig2.update(1 / 60, input({ pitch: 0, groundY: 5 }), camera, undefined, () => 5);
  assert.ok(camera.position.y >= 5 + THIRD_PERSON.GROUND_PAD - 1e-6, 'never sinks below the terrain');
});

test('chase camera pulls in for walls and eases back out', () => {
  const rig = new ChaseCamera();
  const camera = makeCamera();
  const wall = () => 0.18;
  rig.update(1 / 60, input(), camera, wall);
  const pulledIn = camera.position.length();
  const full = Math.hypot(THIRD_PERSON.DISTANCE, THIRD_PERSON.SHOULDER);
  assert.ok(pulledIn < full * 0.5, `wall pulls camera close (${pulledIn.toFixed(2)})`);
  assert.ok(rig.curFactor < 0.5);
  // The camera never ends up past the wall plane: the pivot->camera offset stays within the hit fraction.
  const pivot = new THREE.Vector3(0, THIRD_PERSON.PIVOT_HEIGHT, 0);
  const fullOffset = Math.hypot(THIRD_PERSON.DISTANCE, THREE.SHORTER_SHOULDER ?? 0.12);
  const hitAllowed = 0.18 * Math.hypot(THIRD_PERSON.DISTANCE, THIRD_PERSON.SHOULDER, THIRD_PERSON.EYE_RISE);
  assert.ok(camera.position.distanceTo(pivot) <= hitAllowed + 1e-3, 'camera stays on the near side of the wall');
  void fullOffset;
  // Removing the wall recovers smoothly over time (eases out, not an instant snap).
  const pulledFactor = rig.curFactor;
  rig.update(1 / 60, input(), camera, null);
  assert.ok(rig.curFactor > pulledFactor && rig.curFactor < 1, 'still easing out');
  for (let i = 0; i < 180; i++) rig.update(1 / 60, input(), camera, null);
  assert.ok(rig.curFactor > 0.99, 'returns to full distance');
});

test('chase camera follows the player with a spring lag and snaps on demand', () => {
  const rig = new ChaseCamera();
  const camera = makeCamera();
  rig.update(1 / 60, input({ x: 0, z: 0 }), camera);
  const startZ = camera.position.z;
  rig.update(1 / 60, input({ x: 0, z: -10 }), camera);
  assert.ok(camera.position.z > startZ - 5, 'pivot lags behind an instant teleport');
  rig.snap();
  rig.update(1 / 60, input({ x: 0, z: -10 }), camera);
  assert.ok(Math.abs(camera.position.z - (-10 + THIRD_PERSON.DISTANCE)) < 0.3, 'snap re-centres immediately');
});

test('aiming down sights tightens the chase camera', () => {
  const hip = makeCamera();
  const ads = makeCamera();
  new ChaseCamera().update(1 / 60, input({ aim: 0 }), hip);
  new ChaseCamera().update(1 / 60, input({ aim: 1 }), ads);
  const pivot = new THREE.Vector3(0, THIRD_PERSON.PIVOT_HEIGHT, 0);
  assert.ok(ads.position.distanceTo(pivot) < hip.position.distanceTo(pivot) * 0.85, 'ADS closes the distance');
  assert.ok(ads.position.x < hip.position.x, 'ADS narrows the shoulder offset');
});

test('walk cycle, breathing and arm poses are pure and well-behaved', () => {
  const still = walkCycle(1.2, 0, 0);
  assert.ok(Math.abs(still.legSwing) < 1e-9);
  assert.ok(Math.abs(still.armSwing) < 1e-9);
  assert.ok(Math.abs(still.bob) < 1e-9);
  const walk = walkCycle(0, 1, 0);
  const run = walkCycle(0, 1, 1);
  assert.ok(Math.abs(walk.legSwing) < 1e-6);
  assert.ok(walk.bob > 0, 'bobs at the leg pass');
  assert.ok(run.lean > walk.lean, 'sprint leans further');
  assert.ok(run.bob > walk.bob, 'sprint bobs more');
  const a = walkCycle(0.7, 1, 0);
  const b = walkCycle(0.7, 1, 0);
  assert.deepEqual(a, b, 'deterministic');
  const c = walkCycle(0.7 + Math.PI, 1, 0);
  assert.ok(Math.abs(a.legSwing + c.legSwing) < 1e-9, 'legs alternate');
  assert.ok(Math.abs(a.armSwing + c.armSwing) < 1e-9, 'arms counter-swing');
  assert.ok(Math.abs(a.armSwing) < Math.abs(a.legSwing), 'arms swing less than legs');

  const br = breathe(0);
  assert.ok(br.chest >= -0.02 && br.chest <= 0.02);
  assert.ok(Number.isFinite(breathe(3.3).head));

  const [u0, f0] = weaponArmPose(0, 0, 0);
  const [uAim, fAim] = weaponArmPose(0, 1, 0);
  const [uSprint] = weaponArmPose(1, 0, 0);
  const [uKick] = weaponArmPose(0, 0, 1);
  assert.ok(uAim > u0, 'aiming raises the weapon arm');
  assert.ok(fAim > f0, 'aiming bends the forearm up');
  assert.ok(uSprint < u0, 'sprinting lowers the weapon arm');
  assert.ok(uKick < u0, 'recoil kicks the arm back');
  const [cIdle] = castArmPose(0, 0, 0);
  const [cCast] = castArmPose(1, 1, 0.2);
  assert.ok(cCast > cIdle + 0.8, 'casting raises the power hand');
});

test('avatar builds with the reference outfit, merged draws and weapon switching', () => {
  const avatar = new Avatar(new THREE.Texture());
  assert.equal(avatar.visible, false, 'hidden until third person shows it');
  avatar.setVisible(true);
  assert.equal(avatar.visible, true);

  // Every animated segment is merged into one mesh; outlines share those geometries.
  const meshes = [];
  avatar.root.traverse((o) => {
    if (o.isMesh && !o.userData.inkOutline) meshes.push(o);
  });
  assert.ok(meshes.length >= 15, `look-v1 body segments plus the animated gun rig and FX (${meshes.length} meshes)`);
  for (const m of meshes) {
    if (m.userData.fx || m.material?.isMeshBasicMaterial) continue;
    assert.equal(m.material?.isShaderMaterial, true, 'cel-batch shader material');
    assert.equal(m.frustumCulled, false);
  }
  assert.ok(
    meshes.some((m) => m.userData.fx),
    'gun FX meshes (impact burst / smears / shells) are mounted on the avatar root',
  );
  const outlineCount = [];
  avatar.root.traverse((o) => {
    if (o.isMesh && o.userData.inkOutline) outlineCount.push(o);
  });
  assert.ok(outlineCount.length > 0, 'ink outlines attached');

  // Weapon switching only shows one weapon mesh.
  avatar.setWeapon('rail');
  for (const id of ['pulse', 'breacher', 'rail', 'wakizashi']) {
    assert.equal(avatar.weapons[id].visible, id === 'rail', `${id} visibility follows the active weapon`);
  }

  // Hand/cast anchors: left hand sits below the shoulder and the chest origin is above the root.
  avatar.root.position.set(3, 0, -4);
  avatar.root.updateMatrixWorld(true);
  const hand = new THREE.Vector3();
  avatar.leftHandWorld(hand);
  assert.ok(Math.abs(hand.x - 3) < 0.6 && Math.abs(hand.z - -4) < 0.6, 'hand near the body');
  assert.ok(hand.y > 0.45 && hand.y < 1.7, 'hand within the body silhouette');
  const origin = new THREE.Vector3();
  avatar.castOrigin(origin);
  assert.ok(Math.abs(origin.x - 3) < 1e-6 && Math.abs(origin.y - 1.24) < 1e-6, 'cast origin at the chest');
  const muzzle = new THREE.Vector3();
  avatar.muzzleWorld(muzzle);
  assert.ok(Number.isFinite(muzzle.x) && Number.isFinite(muzzle.y) && Number.isFinite(muzzle.z));

  // Update advances procedural animation without throwing when moving/firing/casting.
  const before = new THREE.Vector3();
  avatar.muzzleWorld(before);
  for (let i = 0; i < 30; i++) {
    avatar.update(1 / 60, { time: i / 60, move: 1, sprint: 0.6, onGround: true, velY: 0, aiming: 0.2, charging: true, element: 'fire' });
  }
  avatar.kick(1);
  avatar.cast('fire');
  for (let i = 0; i < 10; i++) {
    avatar.update(1 / 60, { time: 0.6 + i / 60, move: 0, sprint: 0, onGround: false, velY: 2, aiming: 0, charging: false, element: 'fire' });
  }
  const after = new THREE.Vector3();
  avatar.muzzleWorld(after);
  assert.ok(before.distanceTo(after) > 1e-4, 'limbs/weapon moved with the pose');

  // Quality profile gates outlines and shadow casting.
  const turbo = effectiveQuality('turbo', true);
  avatar.setQuality(turbo);
  let litCasts = 0;
  let hullVisible = 0;
  avatar.root.traverse((o) => {
    if (!o.isMesh) return;
    if (o.userData.inkOutline) {
      if (o.visible) hullVisible++;
    } else if (o.castShadow) litCasts++;
  });
  assert.equal(hullVisible, 0, 'phone turbo drops ink outlines');
  assert.equal(litCasts, 0, 'phone turbo casts no avatar shadows');
  avatar.setQuality(effectiveQuality('ultra', false));
  let ultraHulls = 0;
  avatar.root.traverse((o) => {
    if (o.isMesh && o.userData.inkOutline && o.visible) ultraHulls++;
  });
  assert.ok(ultraHulls > 0, 'desktop ultra restores outlines');
});
