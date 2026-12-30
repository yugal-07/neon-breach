import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { loadModule } from './helpers/load.mjs';

const { AmmoStore, ReloadTransaction, reloadRounds, rollAmmoDrop } = await loadModule('/src/game/ammo.ts');
const { Pickups } = await loadModule('/src/game/pickups.ts');

const reserves = (over = {}) => ({ ink: 128, powder: 24, arrow: 15, ...over });
const seq = (...values) => {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)];
};

test('ammo store: start reserves, caps, take, floor and reset', () => {
  const store = new AmmoStore();
  assert.equal(store.get('ink'), 128);
  assert.equal(store.get('powder'), 24);
  assert.equal(store.get('arrow'), 15);

  assert.equal(store.add('ink', 1000), 128); // caps at 256
  assert.equal(store.get('ink'), 256);
  assert.equal(store.add('ink', 20), 0);

  assert.equal(store.take('powder', 10), 10);
  assert.equal(store.get('powder'), 14);
  assert.equal(store.take('powder', 99), 14);
  assert.equal(store.get('powder'), 0);

  assert.equal(store.floor('powder', 6), 6);
  assert.equal(store.floor('powder', 6), 0);
  assert.equal(store.get('powder'), 6);
  assert.equal(store.floor('powder', 999), 36);
  assert.equal(store.get('powder'), 42);

  store.reset();
  assert.deepEqual(store.snapshot(), { ink: 128, powder: 24, arrow: 15 });
});

test('reload transaction: full, partial, empty, cap and cancelled reloads', () => {
  // full reload
  let store = new AmmoStore();
  let tx = new ReloadTransaction();
  assert.equal(tx.start('ink', 32, 20, store), true);
  assert.deepEqual(tx.complete(32, 20, store), { ammo: 32, taken: 12 });
  assert.equal(store.get('ink'), 116);

  // partial reload uses only what the reserve has
  store = new AmmoStore();
  store.take('ink', 128 - 5);
  tx = new ReloadTransaction();
  assert.equal(tx.start('ink', 32, 10, store), true);
  assert.deepEqual(tx.complete(32, 10, store), { ammo: 15, taken: 5 });
  assert.equal(store.get('ink'), 0);

  // empty reserve refuses to start
  tx = new ReloadTransaction();
  assert.equal(tx.start('ink', 32, 10, store), false);
  assert.equal(reloadRounds(32, 10, 0), 0);

  // full magazine refuses to start
  store = new AmmoStore();
  assert.equal(tx.start('ink', 32, 32, store), false);

  // cancelled reload spends no reserve and completes as a no-op
  store = new AmmoStore();
  tx = new ReloadTransaction();
  assert.equal(tx.start('powder', 6, 2, store), true);
  tx.cancel();
  assert.equal(tx.active, false);
  assert.deepEqual(tx.complete(6, 2, store), { ammo: 2, taken: 0 });
  assert.equal(store.get('powder'), 24);

  // reload cannot be started twice
  tx = new ReloadTransaction();
  assert.equal(tx.start('arrow', 5, 1, store), true);
  assert.equal(tx.start('arrow', 5, 1, store), false);
  tx.cancel();
});

test('rollAmmoDrop: base chances, blade bonus, pity, weighting and boss drops', () => {
  const r = reserves();

  // Base shambler chance is 35%; 0.99 misses.
  assert.deepEqual(rollAmmoDrop('shambler', r, 0, false, seq(0.99)), []);
  assert.deepEqual(rollAmmoDrop('shambler', r, 0, false, seq(0.1, 0.0)), [{ type: 'ink', bundles: 1 }]);

  // Blade bonus adds 20 points: 0.5 now drops on a shambler, 0.9 does not (55% cap).
  assert.deepEqual(rollAmmoDrop('shambler', r, 0, true, seq(0.5, 0.0)), [{ type: 'ink', bundles: 1 }]);
  assert.deepEqual(rollAmmoDrop('shambler', r, 0, true, seq(0.9, 0.0)), []);
  // Bonus never pushes a chance above 100%.
  assert.equal(rollAmmoDrop('bloater', r, 0, true, seq(0.99, 0.0)).length, 0); // 60+20=80%
  assert.equal(rollAmmoDrop('bloater', r, 0, true, seq(0.79, 0.0)).length, 1);

  // Pity: after 4 dry kills the next kill drops even on an otherwise impossible roll.
  assert.equal(rollAmmoDrop('shambler', r, 3, false, seq(0.99)).length, 0);
  assert.equal(rollAmmoDrop('shambler', r, 4, false, seq(0.99, 0.99)).length, 1);

  // Scarce reserves carry more weight: arrow at zero, others full picks arrow at the high end.
  const scarceArrow = reserves({ ink: 256, powder: 42, arrow: 0 });
  assert.equal(rollAmmoDrop('spitter', scarceArrow, 0, false, seq(0, 0.99))[0].type, 'arrow');
  const scarceInk = reserves({ ink: 0, powder: 42, arrow: 30 });
  assert.equal(rollAmmoDrop('spitter', scarceInk, 0, false, seq(0, 0.6))[0].type, 'ink');

  // Boss: always two bundles of every ammo type.
  assert.deepEqual(rollAmmoDrop('brute', r, 0, false, seq(0.999)), [
    { type: 'ink', bundles: 2 },
    { type: 'powder', bundles: 2 },
    { type: 'arrow', bundles: 2 },
  ]);
});

test('pickups: ammo has its own 10-slot pool and never replaces charms', () => {
  const pickups = new Pickups(new THREE.Scene(), new THREE.Texture());
  const pos = new THREE.Vector3(0, 0, 0);
  for (let i = 0; i < 6; i++) pickups.spawn(pos, i % 2 ? 'overdrive' : 'repair');
  for (let i = 0; i < 10; i++) pickups.spawn(pos, i % 3 === 0 ? 'ammo-ink' : i % 3 === 1 ? 'ammo-powder' : 'ammo-arrow');
  const count = () => {
    let repair = 0;
    let overdrive = 0;
    let ammo = 0;
    pickups.forEachActive((_x, _z, kind) => {
      if (kind === 'repair') repair++;
      else if (kind === 'overdrive') overdrive++;
      else ammo++;
    });
    return { repair, overdrive, ammo };
  };
  assert.deepEqual(count(), { repair: 3, overdrive: 3, ammo: 10 });

  // An 11th ammo drop replaces the oldest ammo slot; all six charms stay.
  pickups.spawn(pos, 'ammo-ink');
  assert.deepEqual(count(), { repair: 3, overdrive: 3, ammo: 10 });

  pickups.reset();
  assert.deepEqual(count(), { repair: 0, overdrive: 0, ammo: 0 });
});
