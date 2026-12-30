import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/load.mjs';

const { BRIDGE, bridgeDeckTop, walkHeight, terrainHeight } = await loadModule('/src/game/terrain.ts');

test('walkHeight returns terrain outside the bridge footprint', () => {
  const outside = [
    [BRIDGE.x + BRIDGE.spanX / 2 + 0.5, BRIDGE.z],
    [BRIDGE.x, BRIDGE.z + BRIDGE.spanZ / 2 + BRIDGE.abutmentReach + BRIDGE.approach + 0.2],
    [0, 34],
    [-34, 0],
  ];
  for (const [x, z] of outside) assert.equal(walkHeight(x, z), terrainHeight(x, z), `(${x}, ${z})`);
});

test('bridge deck arches above the water and matches walkHeight', () => {
  const z0 = BRIDGE.z - BRIDGE.spanZ / 2;
  const z1 = BRIDGE.z + BRIDGE.spanZ / 2;
  const waterY = 0.095;
  assert.ok(bridgeDeckTop(z0) > 0.3);
  assert.ok(bridgeDeckTop(BRIDGE.z) > bridgeDeckTop(z0) + 0.4);
  assert.ok(bridgeDeckTop(z0) > waterY && bridgeDeckTop(z1) > waterY);
  for (let i = 0; i <= 20; i++) {
    const z = z0 + ((z1 - z0) * i) / 20;
    assert.ok(walkHeight(BRIDGE.x, z) > waterY);
    assert.ok(Math.abs(walkHeight(BRIDGE.x, z) - bridgeDeckTop(z)) < 1e-9);
  }
});

test('walkHeight ramps continuously from terrain to the deck ends', () => {
  const x = BRIDGE.x;
  const abutment = BRIDGE.z + BRIDGE.spanZ / 2 + BRIDGE.abutmentReach;
  const outer = abutment + BRIDGE.approach;
  assert.ok(Math.abs(walkHeight(x, outer) - terrainHeight(x, outer)) < 1e-9);
  assert.ok(Math.abs(walkHeight(x, outer - 0.01) - walkHeight(x, outer)) < 0.01);
  assert.ok(Math.abs(walkHeight(x, BRIDGE.z + BRIDGE.spanZ / 2) - BRIDGE.endY) < 1e-9);
  assert.ok(walkHeight(x, abutment) >= BRIDGE.endY - 1e-9);
  assert.ok(walkHeight(x, BRIDGE.z - BRIDGE.spanZ / 2) > walkHeight(x, outer));
});
