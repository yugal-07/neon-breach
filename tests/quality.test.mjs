import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/load.mjs';

const { QUALITY, MOBILE_QUALITY_OVERLAY, effectiveQuality } = await loadModule('/src/game/constants.ts');

test('desktop profiles keep current values (high and turbo)', () => {
  const high = effectiveQuality('high', false);
  assert.equal(high.post, 'hdr');
  assert.equal(high.msaa, 4);
  assert.equal(high.shadow, 1024);
  assert.equal(high.enemyShadows, true);
  assert.equal(high.outlines, true);
  assert.equal(high.grass, 1);
  assert.equal(high.corpseCap, 9);
  assert.equal(high.dprCap, 1.25);

  assert.equal(effectiveQuality('turbo', false).post, 'hdr');
});

test('phone turbo overlay disables expensive features', () => {
  const turbo = effectiveQuality('turbo', true);
  assert.equal(turbo.post, 'direct');
  assert.equal(turbo.shadow, 0);
  assert.equal(turbo.msaa, 0);
  assert.equal(turbo.outlines, false);
  assert.equal(turbo.enemyShadows, false);
  assert.equal(turbo.skyDetail, 'cheap');
  assert.equal(turbo.corpseCap, 4);
});

test('phone high overlay uses ldr/no msaa/512 shadows/cheap sky', () => {
  const high = effectiveQuality('high', true);
  assert.equal(high.post, 'ldr');
  assert.equal(high.msaa, 0);
  assert.equal(high.shadow, 512);
  assert.equal(high.skyDetail, 'cheap');
});

test('phone ultra overlay uses ldr without msaa to avoid HDR render targets', () => {
  const ultra = effectiveQuality('ultra', true);
  assert.equal(ultra.post, 'ldr');
  assert.equal(ultra.msaa, 0);
  assert.equal(ultra.shadow, 1024);
  assert.equal(ultra.enemyShadows, true);
});

test('merging overlays does not mutate base profile tables', () => {
  const qualityBefore = JSON.parse(JSON.stringify(QUALITY));
  const overlayBefore = JSON.parse(JSON.stringify(MOBILE_QUALITY_OVERLAY));

  const highPhone = effectiveQuality('high', true);
  const turboPhone = effectiveQuality('turbo', true);
  effectiveQuality('ultra', true);
  effectiveQuality('high', false);
  effectiveQuality('turbo', false);

  assert.deepEqual(QUALITY, qualityBefore);
  assert.deepEqual(MOBILE_QUALITY_OVERLAY, overlayBefore);
  assert.notEqual(turboPhone, QUALITY.turbo);
  assert.notEqual(highPhone, QUALITY.high);

  // Mutating a returned profile must not leak into the shared tables.
  turboPhone.post = 'hdr';
  turboPhone.shadow = 1536;
  assert.deepEqual(QUALITY, qualityBefore);
  assert.deepEqual(MOBILE_QUALITY_OVERLAY, overlayBefore);
  assert.equal(effectiveQuality('turbo', true).post, 'direct');
});
