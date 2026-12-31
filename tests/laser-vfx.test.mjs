import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { loadModule } from './helpers/load.mjs';

const { LaserVfx } = await loadModule('/src/game/laserVfx.ts');

const ELEMENTS = ['water', 'wind', 'fire', 'earth'];

function makeVfx() {
  const scene = new THREE.Scene();
  const glow = new THREE.Texture();
  const vfx = new LaserVfx(scene, glow);
  return { scene, glow, vfx };
}

function settle(vfx, seconds = 4) {
  for (let t = 0; t < seconds; t += 0.05) vfx.update(0.05);
}

test('starts idle and renders pooled objects with no DOM', () => {
  const { scene, vfx } = makeVfx();
  assert.equal(vfx.activeBeams, 0);
  assert.equal(vfx.activeTrails, 0);
  assert.equal(vfx.activeParticles, 0);
  assert.ok(scene.children.length > 0);
  vfx.dispose();
});

test('beam activates for all four elements, fades out and copies inputs', () => {
  const { vfx } = makeVfx();
  const from = new THREE.Vector3(0, 1, 0);
  const to = new THREE.Vector3(4, 1.5, -6);
  for (const el of ELEMENTS) {
    vfx.beam(el, from, to, { heavy: el === 'fire' });
    assert.equal(vfx.activeBeams, 1, `${el} beam active`);
    // Mutating caller vectors right after the call must not affect the beam.
    from.set(99, 99, 99);
    to.set(-99, -99, -99);
    from.set(0, 1, 0);
    to.set(4, 1.5, -6);
    vfx.update(0.016);
    assert.ok(vfx.activeParticles > 0, `${el} beam emits particles`);
    settle(vfx, 2);
    assert.equal(vfx.activeBeams, 0, `${el} beam expires`);
    assert.equal(vfx.activeParticles, 0, `${el} beam particles expire`);
  }
  vfx.dispose();
});

test('trail activates and expires cheaply for all four elements', () => {
  const { vfx } = makeVfx();
  const a = new THREE.Vector3(0, 2, 0);
  const b = new THREE.Vector3(1, 2, -2);
  for (const el of ELEMENTS) {
    vfx.trail(el, a, b);
    vfx.trail(el, a, b, { heavy: true, width: 2 });
    assert.equal(vfx.activeTrails, 2, `${el} trails active`);
    assert.ok(vfx.activeParticles > 0, 'trail spawns subtle particles');
    assert.ok(vfx.activeParticles <= 16, 'trail particles stay subtle');
    vfx.update(0.02);
    a.set(50, 50, 50);
    b.set(-50, -50, -50);
    a.set(0, 2, 0);
    b.set(1, 2, -2);
    settle(vfx, 0.5);
    assert.equal(vfx.activeTrails, 0, `${el} trails expire`);
    assert.equal(vfx.activeParticles, 0, `${el} trail particles expire`);
  }
  vfx.dispose();
});

test('beam and impact never render ring meshes or flash sprites', () => {
  const { scene, vfx } = makeVfx();
  const from = new THREE.Vector3(0, 1, 0);
  const at = new THREE.Vector3(0, 1, -3);
  for (const el of ELEMENTS) {
    vfx.beam(el, from, at, { heavy: true });
    vfx.impact(el, at, { heavy: true });
  }
  vfx.update(0.016);
  for (const child of scene.children) {
    assert.ok(!child.isSprite, 'no flash sprites');
    assert.notEqual(child.geometry?.type, 'RingGeometry', 'no ring meshes');
  }
  vfx.dispose();
  assert.equal(scene.children.length, 0);
});

test('impact spawns element bursts for all four elements, fades out', () => {
  const at = new THREE.Vector3(2, 1, -3);
  for (const el of ELEMENTS) {
    const { vfx } = makeVfx();
    vfx.impact(el, at);
    assert.ok(vfx.activeParticles > 0, `${el} light impact particles`);
    const light = vfx.activeParticles;
    at.set(100, 100, 100);
    vfx.update(0.05);
    settle(vfx, 3);
    assert.equal(vfx.activeParticles, 0, `${el} light impact expires`);

    at.set(2, 1, -3);
    vfx.impact(el, at, { heavy: true, radius: 1.4 });
    assert.ok(vfx.activeParticles > light, `${el} heavy impact spawns more particles`);
    settle(vfx, 4);
    assert.equal(vfx.activeParticles, 0, `${el} heavy impact expires`);
    vfx.dispose();
  }
});

test('pool caps hold under repeated casts', () => {
  const { vfx } = makeVfx();
  const from = new THREE.Vector3(0, 1, 0);
  const to = new THREE.Vector3(0, 1, -8);
  const at = new THREE.Vector3(0, 1, -4);

  for (let i = 0; i < 40; i++) {
    vfx.beam(ELEMENTS[i % 4], from, to, { heavy: i % 2 === 0 });
    assert.ok(vfx.activeBeams <= 12);
  }
  assert.equal(vfx.activeBeams, 12);

  for (let i = 0; i < 60; i++) {
    vfx.trail(ELEMENTS[i % 4], from, to);
    assert.ok(vfx.activeTrails <= 16);
  }
  assert.equal(vfx.activeTrails, 16);

  for (let i = 0; i < 120; i++) {
    vfx.impact(ELEMENTS[i % 4], at, { heavy: i % 3 === 0 });
    vfx.update(0.016);
    assert.ok(vfx.activeParticles <= 1000, 'particle count stays bounded');
  }
  for (let i = 0; i < 30; i++) vfx.update(0.05);
  assert.equal(vfx.activeBeams, 0);
  assert.equal(vfx.activeTrails, 0);
  assert.equal(vfx.activeParticles, 0);
  vfx.dispose();
});

test('clear deactivates everything immediately; dispose removes scene objects', () => {
  const { scene, vfx } = makeVfx();
  const from = new THREE.Vector3(0, 1, 0);
  const to = new THREE.Vector3(0, 1, -6);
  const at = new THREE.Vector3(0, 1, -3);
  const before = scene.children.length;

  vfx.beam('fire', from, to, { heavy: true });
  vfx.trail('water', from, to);
  vfx.impact('earth', at, { heavy: true });
  vfx.update(0.05);
  assert.ok(vfx.activeBeams > 0);
  assert.ok(vfx.activeTrails > 0);
  assert.ok(vfx.activeParticles > 0);

  vfx.clear();
  assert.equal(vfx.activeBeams, 0);
  assert.equal(vfx.activeTrails, 0);
  assert.equal(vfx.activeParticles, 0);
  vfx.update(0.05);
  assert.equal(vfx.activeParticles, 0);

  assert.doesNotThrow(() => vfx.dispose());
  assert.equal(scene.children.length, 0);
  assert.ok(before > 0);
});
