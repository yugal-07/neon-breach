import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/load.mjs';

const {
  applyHit,
  canCast,
  castPower,
  createPowerState,
  createStatuses,
  isFrozen,
  regenEnergy,
  restoreEnergy,
  spendEnergy,
  statusMoveFactor,
  switchElement,
  tick,
  unlockedElements,
} = await loadModule('/src/game/elements.ts');
const { COMBOS, ELEMENTS, ELEMENT_RULES, ENERGY } = await loadModule('/src/game/constants.ts');

test('element tables expose four elements and energy limits', () => {
  assert.deepEqual(unlockedElements(0), ['water']);
  assert.deepEqual(unlockedElements(1), ['water', 'wind']);
  assert.deepEqual(unlockedElements(2), ['water', 'wind', 'fire']);
  assert.deepEqual(unlockedElements(3), ['water', 'wind', 'fire', 'earth']);
  assert.deepEqual(unlockedElements(0, true), ['water', 'wind', 'fire', 'earth']);
  for (const id of ['water', 'wind', 'fire', 'earth']) {
    assert.ok(ELEMENTS[id].light.cost > 0);
    assert.ok(ELEMENTS[id].heavy.cost > 0);
    assert.ok(ELEMENTS[id].move.cost > 0);
  }
});

test('energy spend, regen delay, restore and cast gating', () => {
  const state = createPowerState(['water']);
  assert.equal(state.energy, ENERGY.MAX);
  assert.equal(canCast(state, 'water', 'light', 0), true);
  assert.equal(canCast(state, 'wind', 'light', 0), false);
  assert.equal(canCast(state, 'water', 'heavy', 0), true);

  // Cannot spend more than available.
  state.energy = 7;
  assert.equal(spendEnergy(state, 8), false);
  assert.equal(state.energy, 7);
  assert.equal(canCast(state, 'water', 'light', 0), false);

  // Cast spends cost and starts delay + cooldown.
  state.energy = ENERGY.MAX;
  assert.equal(castPower(state, 'water', 'light', 10), true);
  assert.equal(state.energy, ENERGY.MAX - ELEMENTS.water.light.cost);
  assert.equal(state.regenDelay, ENERGY.REGEN_DELAY);
  assert.equal(canCast(state, 'water', 'light', 10 + ELEMENTS.water.light.cooldown - 0.01), false);
  assert.equal(canCast(state, 'water', 'light', 10 + ELEMENTS.water.light.cooldown), true);

  // No regen during delay, then 8/s.
  state.energy = 50;
  state.regenDelay = 1;
  regenEnergy(state, 0.5);
  assert.equal(state.energy, 50);
  regenEnergy(state, 1); // 0.5 consumed by delay, 0.5 * 8 = +4
  assert.ok(Math.abs(state.energy - 54) < 1e-9);

  restoreEnergy(state, 1000);
  assert.equal(state.energy, ENERGY.MAX);
  restoreEnergy(state, -50);
  assert.equal(state.energy, ENERGY.MAX);
});

test('switch cooldown and active-element casting only', () => {
  const state = createPowerState(['water', 'wind']);
  assert.equal(state.active, 'water');
  assert.equal(switchElement(state, 'wind', 0), true);
  assert.equal(state.active, 'wind');
  assert.equal(switchElement(state, 'water', 0.5), false);
  assert.equal(state.active, 'wind');
  assert.equal(switchElement(state, 'water', ENERGY.SWITCH_COOLDOWN), true);
  assert.equal(state.active, 'water');
  assert.equal(canCast(state, 'wind', 'light', 5), false);
  assert.equal(canCast(state, 'water', 'light', 5), true);
  assert.equal(switchElement(state, 'fire', 10), false);
});

test('water combos: whip wet, heavy freeze, boss half freeze and fire steam', () => {
  // Light applies wet 5 s.
  let s = createStatuses();
  let r = applyHit(s, 'water', 'light');
  assert.deepEqual(r.added, ['wet']);
  assert.equal(s.wet, ELEMENTS.water.statusTime);

  // Heavy on a fresh target freezes 2 s and heals signal.
  s = createStatuses();
  r = applyHit(s, 'water', 'heavy');
  assert.ok(r.added.includes('wet'));
  assert.ok(r.added.includes('frozen'));
  assert.equal(s.frozen, ELEMENTS.water.heavy.freeze);
  assert.equal(ELEMENTS.water.heavy.heal, 10);

  // Boss freeze is halved.
  s = createStatuses();
  applyHit(s, 'water', 'heavy', { boss: true });
  assert.equal(s.frozen, ELEMENTS.water.heavy.freeze * ELEMENT_RULES.BOSS_FREEZE_SCALE);

  // Wet + Fire = steam burst 25, removes wet, adds burning.
  s = createStatuses();
  applyHit(s, 'water', 'light');
  r = applyHit(s, 'fire', 'light');
  assert.equal(r.bonus, COMBOS.wetFire.bonus);
  assert.equal(r.bonus, 25);
  assert.ok(r.removed.includes('wet'));
  assert.equal(s.wet, 0);
  assert.ok(s.burning > 0);

  // Water and burning cannot coexist: water extinguishes burning.
  s = createStatuses();
  applyHit(s, 'fire', 'light');
  r = applyHit(s, 'water', 'light');
  assert.ok(r.removed.includes('burning'));
  assert.equal(s.burning, 0);
  assert.ok(s.wet > 0);
});

test('wet + wind heavy freezes 2.5 s and removes wet; wind refresh burn and spread', () => {
  // Combo row: wet + Wind heavy -> frozen 2.5 s, removes wet.
  let s = createStatuses();
  applyHit(s, 'water', 'light');
  let r = applyHit(s, 'wind', 'heavy');
  assert.deepEqual(r.removed, ['wet']);
  assert.ok(r.added.includes('frozen'));
  assert.equal(s.wet, 0);
  assert.equal(s.frozen, COMBOS.wetWindHeavy.duration);
  assert.equal(isFrozen(s), true);
  assert.equal(statusMoveFactor(s), 0);

  // Boss half freeze.
  s = createStatuses();
  applyHit(s, 'water', 'light');
  applyHit(s, 'wind', 'heavy', { boss: true });
  assert.equal(s.frozen, COMBOS.wetWindHeavy.duration * ELEMENT_RULES.BOSS_FREEZE_SCALE);

  // Light wind does not freeze wet.
  s = createStatuses();
  applyHit(s, 'water', 'light');
  applyHit(s, 'wind', 'light');
  assert.equal(s.frozen, 0);
  assert.ok(s.wet > 0);

  // Burning + Wind: restarts burn at 1.5x damage/s (caller spreads within 4 m).
  s = createStatuses();
  applyHit(s, 'fire', 'light');
  s.burning = 1;
  r = applyHit(s, 'wind', 'light');
  assert.equal(s.burning, ELEMENTS.fire.statusTime);
  assert.equal(s.burnDps, ELEMENT_RULES.BURN_DPS * COMBOS.burningWind.burnMul);
  assert.equal(s.burnDps, 12);
  assert.equal(COMBOS.burningWind.spreadRadius, 4);
  assert.ok(r.added.includes('airborne'));
});

test('wet + earth mud slows; frozen + earth/blade shatters; gun leaves statuses', () => {
  // Wet + Earth = mud 4 s, speed x0.5.
  let s = createStatuses();
  applyHit(s, 'water', 'light');
  let r = applyHit(s, 'earth', 'light');
  assert.ok(r.added.includes('mud'));
  assert.equal(s.mud, COMBOS.wetEarth.duration);
  assert.equal(statusMoveFactor(s), ELEMENT_RULES.MUD_SLOW);
  assert.ok(s.wet > 0);

  // Earth hit also staggers.
  assert.ok(s.staggered > 0);
  assert.ok(r.added.includes('staggered'));

  // Frozen + Earth = shatter 1.5x, removes frozen.
  s = createStatuses();
  s.frozen = 2;
  r = applyHit(s, 'earth', 'light');
  assert.equal(r.damageMul, COMBOS.frozenShatter.damageMul);
  assert.equal(r.damageMul, 1.5);
  assert.deepEqual(r.removed, ['frozen']);
  assert.equal(s.frozen, 0);

  // Frozen + wakizashi = shatter 1.5x, removes frozen.
  s = createStatuses();
  s.frozen = 2;
  r = applyHit(s, 'blade', 'melee');
  assert.equal(r.damageMul, 1.5);
  assert.ok(r.removed.includes('frozen'));
  assert.equal(s.frozen, 0);

  // Gun and blade do not remove other statuses.
  s = createStatuses();
  applyHit(s, 'fire', 'light');
  r = applyHit(s, 'gun', 'shot');
  assert.equal(r.damageMul, 1);
  assert.equal(r.bonus, 0);
  assert.equal(s.burning, ELEMENTS.fire.statusTime);
  r = applyHit(s, 'blade', 'melee');
  assert.equal(s.burning, ELEMENTS.fire.statusTime);
  assert.equal(r.removed.length, 0);
});

test('freeze resistance lasts 6 s after a freeze ends; burn ticks damage', () => {
  const s = createStatuses();
  applyHit(s, 'water', 'light');
  applyHit(s, 'wind', 'heavy');
  assert.equal(s.frozen, 2.5);

  tick(s, 2.5);
  assert.equal(s.frozen, 0);
  assert.equal(s.frozenResist, ELEMENT_RULES.FREEZE_RESIST);

  // Still resistant: wet + wind heavy cannot freeze again.
  applyHit(s, 'water', 'light');
  const r = applyHit(s, 'wind', 'heavy');
  assert.equal(s.frozen, 0);
  assert.equal(r.added.includes('frozen'), false);

  // Resistance expires after 6 s.
  tick(s, ELEMENT_RULES.FREEZE_RESIST);
  assert.equal(s.frozenResist, 0);
  applyHit(s, 'water', 'light');
  applyHit(s, 'wind', 'heavy');
  assert.equal(s.frozen, 2.5);

  // Burn damage: 8 dps over 4 s = 32 total.
  const b = createStatuses();
  applyHit(b, 'fire', 'light');
  let total = 0;
  for (let i = 0; i < 40; i++) total += tick(b, 0.1);
  assert.equal(total, 32);
  assert.equal(b.burning, 0);

  // Wind-grown burn: 12 dps over 4 s = 48 total.
  const g = createStatuses();
  applyHit(g, 'fire', 'light');
  applyHit(g, 'wind', 'light');
  total = 0;
  for (let i = 0; i < 40; i++) total += tick(g, 0.1);
  assert.equal(total, 48);
});
