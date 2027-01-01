import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { loadModule } from './helpers/load.mjs';

const {
  ELEMENT_DEBRIS,
  HIT_FEEDBACK,
  hitBurstBudget,
  hitFeedbackPlan,
  hitTint,
  killBurstBudget,
  squashPulse,
  tumblePose,
} = await loadModule('/src/game/hitFeedback.ts');
const { HitBurstLayer } = await loadModule('/src/game/effects.ts');

const ELEMENTS = ['water', 'wind', 'fire', 'earth'];

test('elemental hit plans scale from light to heavy and keep ticks inert', () => {
  const light = hitFeedbackPlan('light');
  const heavy = hitFeedbackPlan('heavy');
  const move = hitFeedbackPlan('move');
  const tick = hitFeedbackPlan('light', { silent: true });

  assert.equal(tick.weight, 'tick');
  assert.ok(heavy.burst > light.burst, 'heavy burst outscales light');
  assert.ok(move.burst > light.burst, 'move burst outscales light');
  assert.ok(heavy.squash > light.squash && heavy.hop > light.hop && heavy.tumble > light.tumble);
  assert.equal(light.hitStop, 0, 'light hits do not freeze the frame');
  assert.ok(heavy.hitStop > 0 && move.hitStop > 0, 'heavy/move hits earn a tiny hit-stop');
  assert.ok(heavy.cameraNudge > light.cameraNudge, 'heavy nudges the camera harder');
  assert.ok(light.knock === 0 && heavy.knock > 0, 'only heavy hits carry a knock nudge');
  assert.equal(tick.hitStop, 0);
  assert.equal(tick.cameraNudge, 0);
  assert.equal(tick.knock, 0);
  assert.equal(tick.squash, 0);
  assert.equal(tick.hop, 0);

  const boss = hitFeedbackPlan('heavy', { boss: true });
  assert.ok(boss.squash < heavy.squash, 'Shuten-oni squashes less');
  assert.ok(boss.hop < heavy.hop && boss.tumble < heavy.tumble);
  assert.equal(boss.knock, 0, 'Shuten-oni is never knocked back');

  const critCombo = hitFeedbackPlan('heavy', { crit: true, combo: true });
  assert.ok(critCombo.burst > heavy.burst, 'crit/combos juice the burst');
  assert.ok(critCombo.ring, 'combos splash a ground ring');
  assert.ok(critCombo.hitStop > heavy.hitStop);
});

test('squash and tumble envelopes start strong and settle to zero', () => {
  assert.equal(squashPulse(0), 1);
  assert.equal(squashPulse(1), 0);
  assert.ok(squashPulse(0.5) > 0 && squashPulse(0.5) < 1);
  assert.ok(squashPulse(0.2) > squashPulse(0.7));
  assert.equal(tumblePose(0), 0);
  assert.equal(tumblePose(1), 0);
  assert.ok(tumblePose(0.5) > 0);
  assert.equal(tumblePose(-1), 0);
  assert.equal(tumblePose(2), 0);
});

test('every element supplies a distinct white-hot hit tint and debris profile', () => {
  const seen = new Set();
  for (const el of ELEMENTS) {
    const tint = hitTint(el);
    assert.equal(tint.length, 3);
    for (const c of tint) assert.ok(Number.isFinite(c) && c > 0.5, `${el} tint channel`);
    assert.ok(Math.max(...tint) >= 2, `${el} tint clears the bloom threshold`);
    seen.add(tint.join(','));
    const d = ELEMENT_DEBRIS[el];
    assert.ok(d, `${el} debris profile exists`);
    assert.equal(d.color.length, 3);
    assert.equal(d.ash.length, 3);
    assert.ok(d.speed > 0 && d.size > 0 && d.ashSize > 0);
  }
  assert.equal(seen.size, ELEMENTS.length, 'each element has its own hue');
});

test('burst budgets respect element VFX tiers so phone Turbo stays cheap', () => {
  const ultra = hitBurstBudget('heavy', 2, true, true);
  const high = hitBurstBudget('heavy', 1, true, true);
  const turbo = hitBurstBudget('heavy', 0, true, true);
  const total = (b) => b.stars + b.slashes + b.bolts + b.rings + b.cores;
  assert.ok(total(ultra) > total(high), 'full tier spawns more impact quads than reduced');
  assert.ok(total(high) > total(turbo), 'reduced spawns more than phone Turbo');
  assert.ok(turbo.stars >= 1, 'phone Turbo keeps a readable flash');
  assert.ok(turbo.sparks >= 1 && turbo.sparks < ultra.sparks, 'turbo trims spark count');
  assert.equal(turbo.bolts, 0, 'no crackle bolts on phone Turbo');
  assert.equal(turbo.cores, 0, 'no extra cores on phone Turbo');

  const light = hitBurstBudget('light', 2);
  assert.ok(ultra.stars > light.stars && ultra.sparks > light.sparks);
  const tick = hitBurstBudget('tick', 0);
  assert.equal(tick.stars, 0, 'DoT ticks skip quads on phone Turbo');
  assert.equal(tick.slashes + tick.bolts + tick.rings + tick.cores, 0);
  assert.equal(tick.sparks, 1);
  assert.ok(hitBurstBudget('tick', 2).stars >= 1, 'full tier shows a small tick flash');
});

test('kill budgets are bigger than hits and scale with tier and boss', () => {
  const turbo = killBurstBudget(0, false);
  const full = killBurstBudget(2, false);
  const boss = killBurstBudget(2, true);
  assert.ok(full.stars > turbo.stars && full.slashes > turbo.slashes && full.rings > turbo.rings);
  assert.ok(full.debris > turbo.debris && full.ash > turbo.ash && full.poof > turbo.poof);
  assert.ok(turbo.stars >= 1 && turbo.rings >= 1, 'phone Turbo still reads as a kill');
  assert.ok(boss.sizeMul > full.sizeMul && boss.ringRadius > full.ringRadius);
  for (const key of ['stars', 'rings', 'cores', 'debris', 'ash', 'poof']) {
    assert.ok(Number.isFinite(turbo[key]) && turbo[key] >= 1, `${key} stays positive on Turbo`);
  }
  assert.equal(turbo.slashes, 0, 'phone Turbo skips kill slash arcs');
  assert.ok(HIT_FEEDBACK.NUDGE_GATE > 0 && HIT_FEEDBACK.KILL_HIT_STOP > 0);
});

test('pooled hit-burst layer batches quads in one mesh, expires and clears cleanly', () => {
  const scene = new THREE.Scene();
  const layer = new HitBurstLayer(scene);
  assert.equal(scene.children.length, 1, 'single batched mesh in the scene');
  assert.equal(layer.alive, 0);
  assert.equal(layer.mesh.visible, false);

  for (let i = 0; i < 80; i++) {
    layer.spawn(0, i * 0.1, 1, -2, 0.4, 1.6, 0.2, [2, 1, 0.5], 1, i, 1.5, i * 0.01, 8, 0.55, 1.5);
  }
  assert.ok(layer.alive > 0 && layer.alive <= 40, 'fixed pool caps live quads');
  assert.equal(scene.children.length, 1, 'spawning never adds meshes');

  layer.update(0.016);
  assert.equal(layer.mesh.visible, true);
  const alphaAttr = layer.mesh.geometry.getAttribute('aAlpha');
  assert.ok(alphaAttr.array.some((a) => a > 0), 'live quads write alpha');

  for (let t = 0; t < 1; t += 0.05) layer.update(0.05);
  assert.equal(layer.alive, 0, 'quads expire');
  assert.equal(layer.mesh.visible, false, 'mesh hides when idle');

  layer.spawn(1, 0, 1, 0, 0.5, 1.4, 0.2, [1, 2, 3]);
  layer.update(0.05);
  assert.equal(layer.alive, 1);
  layer.clear();
  assert.equal(layer.alive, 0);
  assert.equal(layer.mesh.visible, false);
  layer.dispose();
});
