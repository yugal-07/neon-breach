import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { loadModule } from './helpers/load.mjs';

const { LaserVfx } = await loadModule('/src/game/laserVfx.ts');
const { effectiveQuality } = await loadModule('/src/game/constants.ts');

const ELEMENTS = ['water', 'wind', 'fire', 'earth'];

function makeVfx() {
  const scene = new THREE.Scene();
  const glow = new THREE.Texture();
  const vfx = new LaserVfx(scene, glow);
  return { scene, vfx };
}

function settle(vfx, seconds = 4) {
  for (let t = 0; t < seconds; t += 0.05) vfx.update(0.05);
}

test('every element impact spawns pooled flash/slash/ring FX and expires cleanly', () => {
  const at = new THREE.Vector3(2, 1, -3);
  for (const el of ELEMENTS) {
    const { scene, vfx } = makeVfx();
    vfx.impact(el, at);
    assert.ok(vfx.activeFx > 0, `${el} light impact spawns pooled FX`);
    vfx.update(0.05);
    settle(vfx, 3);
    assert.equal(vfx.activeFx, 0, `${el} light impact FX expires`);

    vfx.impact(el, at, { heavy: true, radius: 1.4 });
    assert.ok(vfx.activeFx > 0, `${el} heavy impact spawns pooled FX`);
    vfx.update(0.05);
    settle(vfx, 4);
    assert.equal(vfx.activeFx, 0, `${el} heavy impact FX expires`);
    // The pooled FX meshes are regular meshes, never sprites/RingGeometry (single batched draw call each).
    for (const child of scene.children) {
      assert.ok(!child.isSprite, 'no flash sprites');
      assert.notEqual(child.geometry?.type, 'RingGeometry', 'no ring meshes');
    }
    vfx.dispose();
    assert.equal(scene.children.length, 0);
  }
});

test('cast pulse, shockwave and ground glyph spawn pooled FX and clear immediately', () => {
  const { vfx } = makeVfx();
  const at = new THREE.Vector3(0, 1.3, -2);
  vfx.castPulse('fire', at, true);
  vfx.shockwave('water', 2, 3, 3, true);
  vfx.groundGlyph('earth', 2, 3, 2.4, 1.4);
  assert.ok(vfx.activeFx >= 3, 'cast pulse, ring and glyph all pooled');
  vfx.update(0.01);
  vfx.clear();
  assert.equal(vfx.activeFx, 0, 'clear drops pooled FX');
  assert.equal(vfx.activeParticles, 0);
  vfx.dispose();
});

test('quality tiers gate pooled FX density (ultra > phone turbo)', () => {
  const at = new THREE.Vector3(1, 1, -4);
  const ultra = makeVfx();
  ultra.vfx.setQuality(effectiveQuality('ultra', false));
  ultra.vfx.impact('wind', at, { heavy: true });
  const ultraFx = ultra.vfx.activeFx;

  const turbo = makeVfx();
  turbo.vfx.setQuality(effectiveQuality('turbo', true));
  turbo.vfx.impact('wind', at, { heavy: true });
  const turboFx = turbo.vfx.activeFx;

  assert.ok(ultraFx > turboFx, `ultra ${ultraFx} should spawn more FX than phone turbo ${turboFx}`);
  assert.ok(turboFx > 0, 'phone turbo still shows a readable flash and ring');
  ultra.vfx.dispose();
  turbo.vfx.dispose();
});
