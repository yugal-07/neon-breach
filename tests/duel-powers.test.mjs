import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/load.mjs';

const { DUEL, ELEMENTAL_PROGRESS_KEY } = await loadModule('/src/game/constants.ts');
const {
  createStatus,
  createField,
  applyCast,
  stepStatus,
  stepField,
  unlockedPowers,
  powerForSlot,
  canCast,
  POWERS,
  visibilityFactor,
  statusMoveFactor,
} = await loadModule('/src/game/duel/powers.ts');
const { loadProgress, saveProgress } = await loadModule('/src/game/duel/progress.ts');

test('power table matches the plan costs and unlock order', () => {
  assert.equal(POWERS.void.energy, 20);
  assert.equal(POWERS.water.energy, 25);
  assert.equal(POWERS.fire.energy, 35);
  assert.equal(POWERS.wind.energy, 25);
  assert.equal(POWERS.earth.energy, 40);
  assert.equal(POWERS.water.damage, 18);
  assert.equal(POWERS.fire.damage, 30);
  assert.deepEqual(unlockedPowers(0), ['void']);
  assert.deepEqual(unlockedPowers(1), ['void', 'water']);
  assert.deepEqual(unlockedPowers(2), ['void', 'water', 'fire']);
  assert.deepEqual(unlockedPowers(3), ['void', 'water', 'fire', 'wind']);
  assert.deepEqual(unlockedPowers(4), ['void', 'water', 'fire', 'wind', 'earth']);
  assert.equal(powerForSlot(1, 0), 'void');
  assert.equal(powerForSlot(2, 0), null);
  assert.equal(powerForSlot(2, 1), 'water');
  assert.equal(powerForSlot(5, 3), null);
  assert.equal(powerForSlot(5, 4), 'earth');
  assert.equal(powerForSlot(6, 4), null);
  assert.equal(canCast('fire', 34.9), false);
  assert.equal(canCast('fire', 35), true);
});

test('water then wind freezes a normal target for 1.2 s', () => {
  const target = createStatus();
  const field = createField();
  applyCast('water', target, field);
  assert.ok(target.wet > 0);
  const res = applyCast('wind', target, field);
  assert.equal(res.combo, 'freeze');
  assert.ok(Math.abs(target.freeze - DUEL.STATUS.FREEZE_TIME) < 1e-9);
  assert.equal(target.wet, 0);
  assert.equal(statusMoveFactor(target), 0);
});

test('big masters are slowed instead of frozen after the first freeze', () => {
  const target = createStatus();
  const field = createField();
  // First freeze still works on a big master.
  applyCast('water', target, field);
  const first = applyCast('wind', target, field, { big: true });
  assert.equal(first.combo, 'freeze');
  assert.ok(target.freeze > 0);
  stepStatus(target, DUEL.STATUS.FREEZE_TIME + 0.01);
  assert.equal(target.freeze, 0);
  // Second wet + wind slows instead.
  applyCast('water', target, field);
  const second = applyCast('wind', target, field, { big: true });
  assert.equal(second.combo, 'slow');
  assert.equal(target.freeze, 0);
  assert.ok(target.slow > 0);
  assert.ok(statusMoveFactor(target) < 1 && statusMoveFactor(target) > 0);
});

test('fire grown by wind reaches 50% more area', () => {
  const target = createStatus();
  const field = createField();
  applyCast('fire', target, field);
  assert.ok(target.burn > 0);
  assert.equal(field.fireScale, 1);
  const res = applyCast('wind', target, field);
  assert.equal(res.combo, 'fire-grow');
  assert.equal(field.fireScale, DUEL.STATUS.FIRE_GROW);
  assert.equal(field.fireScale, 1.5);
});

test('water and fire make a 2 s steam cloud that hides both sides', () => {
  // Water onto an active fire area.
  const field = createField();
  const target = createStatus();
  applyCast('fire', target, field);
  const res = applyCast('water', target, field);
  assert.equal(res.combo, 'steam');
  assert.ok(Math.abs(field.steam - DUEL.STATUS.STEAM_TIME) < 1e-9);
  assert.ok(visibilityFactor(field, target) < 1);
  stepField(field, DUEL.STATUS.STEAM_TIME + 0.01);
  assert.equal(field.steam, 0);
  assert.equal(visibilityFactor(field, target), 1);

  // Fire onto a wet target.
  const field2 = createField();
  const wet = createStatus();
  applyCast('water', wet, field2);
  const res2 = applyCast('fire', wet, field2);
  assert.equal(res2.combo, 'steam');
  assert.ok(field2.steam > 0);
  assert.equal(wet.wet, 0);
  assert.equal(wet.burn, 0);
});

test('burn ticks damage for 3 s and wet lasts 4 s', () => {
  const wet = createStatus();
  applyCast('water', wet, createField());
  assert.ok(Math.abs(wet.wet - DUEL.STATUS.WET_TIME) < 1e-9);
  const s = createStatus();
  applyCast('fire', s, createField());
  assert.equal(s.burn, DUEL.STATUS.BURN_TIME);
  let total = 0;
  for (let i = 0; i < 300; i++) total += stepStatus(s, 0.01).burnDamage;
  assert.ok(s.burn <= 1e-9);
  assert.ok(Math.abs(total - DUEL.STATUS.BURN_DPS * DUEL.STATUS.BURN_TIME) <= 1);
});

test('earth wall lasts 5 s and void pulse costs 20', () => {
  const field = createField();
  const res = applyCast('earth', createStatus(), field);
  assert.equal(res.wallCreated, true);
  assert.equal(field.wall, 5);
  stepField(field, 4.9);
  assert.ok(field.wall > 0);
  stepField(field, 0.2);
  assert.equal(field.wall, 0);
  assert.equal(res.energySpent, 40);
  const pulse = applyCast('void', createStatus(), createField());
  assert.equal(pulse.energySpent, 20);
});

test('elemental progress saves to the new key and never touches old keys', () => {
  const data = new Map();
  const storage = {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
  assert.equal(ELEMENTAL_PROGRESS_KEY, 'neon-breach-elemental-progress');
  assert.deepEqual(loadProgress(storage), { captured: [], nextDistrict: 0 });
  saveProgress(storage, [2, 0, 0, 9, -1, 1.5, '1']);
  assert.deepEqual(JSON.parse(data.get(ELEMENTAL_PROGRESS_KEY)), { captured: [0, 2] });
  const loaded = loadProgress(storage);
  assert.deepEqual(loaded.captured, [0, 2]);
  assert.equal(loaded.nextDistrict, 1);
  assert.equal(data.size, 1);
  saveProgress(storage, []);
  assert.equal(data.size, 0);
  assert.deepEqual(loadProgress(storage), { captured: [], nextDistrict: 0 });
  data.set(ELEMENTAL_PROGRESS_KEY, 'not json');
  assert.deepEqual(loadProgress(storage), { captured: [], nextDistrict: 0 });
});
