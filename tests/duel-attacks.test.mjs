import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { FakeWindow } from './helpers/dom.mjs';
import { loadModule } from './helpers/load.mjs';

const { DUEL, ELEMENTS, effectiveQuality } = await loadModule('/src/game/constants.ts');
const {
  DUEL_ATTACKS,
  DUEL_ATTACK_SLOTS,
  MASTER_ATTACK_DAMAGE,
  attackEnergy,
  canCastAttack,
  duelAttack,
  duelAttackDamage,
  duelAttackSet,
  inCone,
  inRadial,
  inTunnel,
  rayDistance,
} = await loadModule('/src/game/duel/powers.ts');
const { createFighter, startAttackCast, startAttack, stepFighter } = await loadModule('/src/game/duel/fighter.ts');
const { DuelAttackRuntime } = await loadModule('/src/game/duel/attack-runtime.ts');
const { DuelMode } = await loadModule('/src/game/duel/duel-mode.ts');
const { emptyCommand } = await loadModule('/src/game/duel/commands.ts');

const ELEMENTAL = ['water', 'wind', 'fire', 'earth'];

test('every element owns the campaign 3-attack set (light / heavy / move)', () => {
  assert.equal(duelAttackSet('void'), null);
  assert.equal(duelAttack('void', 'light'), null);
  for (const el of ELEMENTAL) {
    const set = duelAttackSet(el);
    assert.ok(set, `${el} set`);
    assert.deepEqual(DUEL_ATTACK_SLOTS, ['light', 'heavy', 'move']);
    for (const slot of DUEL_ATTACK_SLOTS) {
      const def = set[slot];
      const spec = ELEMENTS[el][slot];
      assert.equal(def.name, spec.name, `${el}:${slot} name`);
      assert.equal(def.energy, spec.cost, `${el}:${slot} energy`);
      assert.equal(def.damage, spec.damage, `${el}:${slot} damage`);
      assert.equal(def.cooldown, spec.cooldown, `${el}:${slot} cooldown`);
      assert.equal(def.heavy, slot === 'heavy');
      assert.ok(def.windup >= DUEL.FAIR.MIN_WINDUP, `${el}:${slot} wind-up`);
      if (def.heavy) assert.ok(def.windup >= DUEL.FAIR.HEAVY_MIN_WINDUP, `${el}:heavy wind-up`);
    }
  }
});

test('wind and fire use the campaign signature attacks and shapes', () => {
  assert.deepEqual(
    DUEL_ATTACK_SLOTS.map((s) => DUEL_ATTACKS.wind[s].name),
    ['CYCLONE', 'VORTEX ORB', 'GALE CANNON'],
  );
  assert.deepEqual(
    DUEL_ATTACK_SLOTS.map((s) => DUEL_ATTACKS.wind[s].shape),
    ['cyclone', 'orb', 'tunnel'],
  );
  assert.deepEqual(
    DUEL_ATTACK_SLOTS.map((s) => DUEL_ATTACKS.fire[s].name),
    ['FLAME WHIP', 'HOVERING SUN', 'FIRE RING'],
  );
  assert.deepEqual(
    DUEL_ATTACK_SLOTS.map((s) => DUEL_ATTACKS.fire[s].shape),
    ['whip', 'sun', 'disc'],
  );
});

test('attack energy gates casts per slot and master damage stays inside the fair bands', () => {
  assert.equal(attackEnergy('wind', 'light'), ELEMENTS.wind.light.cost);
  assert.equal(attackEnergy('void', 'light'), Infinity);
  assert.equal(canCastAttack('wind', 'light', ELEMENTS.wind.light.cost), true);
  assert.equal(canCastAttack('wind', 'light', ELEMENTS.wind.light.cost - 0.1), false);
  assert.equal(canCastAttack('void', 'light', 100), false);

  for (const el of ELEMENTAL) {
    for (const slot of DUEL_ATTACK_SLOTS) {
      const def = duelAttack(el, slot);
      assert.equal(duelAttackDamage(def, 'player'), def.damage);
      const master = duelAttackDamage(def, 'master');
      if (def.heavy) {
        assert.ok(master >= DUEL.FAIR.HEAVY_MIN && master <= DUEL.FAIR.HEAVY_MAX, `${el}:${slot} heavy damage`);
      } else {
        assert.ok(master >= DUEL.FAIR.LIGHT_MIN && master <= DUEL.FAIR.LIGHT_MAX, `${el}:${slot} light damage`);
      }
      assert.equal(master, MASTER_ATTACK_DAMAGE[slot]);
    }
  }
});

test('slot-aware attack cast spends the attack energy and locks the cast to that slot', () => {
  const p = createFighter({ id: 'player', maxHp: 100 });
  const def = duelAttack('wind', 'light');
  assert.equal(startAttackCast(p, 'wind', 'light', def.energy, def.castTime), true);
  assert.equal(p.energy, 100 - def.energy);
  assert.equal(p.action, 'cast');
  assert.equal(p.castElement, 'wind');
  assert.equal(p.castSlot, 'light');
  // Busy while the cast flourish plays.
  assert.equal(startAttackCast(p, 'fire', 'move', 20, 0.3), false);
  stepFighter(p, def.castTime + 0.01);
  assert.equal(p.action, 'idle');
  assert.equal(p.castSlot, null);
  // Not enough energy for the heavy cast.
  const broke = createFighter({ id: 'broke', maxHp: 100 });
  broke.energy = 5;
  assert.equal(startAttackCast(broke, 'fire', 'heavy', 42, 0.44), false);
  assert.equal(broke.action, 'idle');
  // A blade swing also blocks a cast.
  const swing = createFighter({ id: 'swing', maxHp: 100 });
  startAttack(swing);
  assert.equal(startAttackCast(swing, 'wind', 'light', 14, 0.24), false);
});

test('attack hit regions: radial, cone and tunnel (pure)', () => {
  // Radial: body radius overlaps the sweep.
  assert.equal(inRadial(0, 0, 4.2, 4.0, 0, 0), true);
  assert.equal(inRadial(0, 0, 4.2, 4.5, 0, 0.4), true);
  assert.equal(inRadial(0, 0, 4.2, 4.8, 0, 0.4), false);

  // Cone: 65 degrees full width, 7 m reach, facing -Z.
  assert.equal(inCone(0, 0, 0, -1, 7, 65, 0, -5), true);
  assert.equal(inCone(0, 0, 0, -1, 7, 65, 0, -7.5), false);
  assert.equal(inCone(0, 0, 0, -1, 7, 65, 0, 5), false, 'behind the caster');
  // 40 degrees off axis is outside a 65 degree cone, 20 degrees is inside.
  const off20x = Math.sin((20 * Math.PI) / 180) * 5;
  const off20z = -Math.cos((20 * Math.PI) / 180) * 5;
  const off40x = Math.sin((40 * Math.PI) / 180) * 5;
  const off40z = -Math.cos((40 * Math.PI) / 180) * 5;
  assert.equal(inCone(0, 0, 0, -1, 7, 65, off20x, off20z), true);
  assert.equal(inCone(0, 0, 0, -1, 7, 65, off40x, off40z), false);

  // Tunnel: capsule along -Z, radius 1.5, 22 m reach.
  assert.equal(inTunnel(0, 0, 0, -1, 22, 1.5, 0, -10), true);
  assert.equal(inTunnel(0, 0, 0, -1, 22, 1.5, 1.4, -10), true);
  assert.equal(inTunnel(0, 0, 0, -1, 22, 1.5, 2.2, -10), false);
  assert.equal(inTunnel(0, 0, 0, -1, 22, 1.5, 0, -24), false, 'past the range');
  assert.equal(inTunnel(0, 0, 0, -1, 22, 1.5, 0, 3), false, 'behind the caster');
  assert.ok(Math.abs(rayDistance(0, 0, 0, -1, 22, 3, -5) - 3) < 1e-9);
});

// ---------------------------------------------------------------- runtime (pooled attack entities)

function makeRuntime(targetsFor = () => []) {
  const scene = new THREE.Scene();
  const glow = new THREE.Texture();
  const camera = new THREE.PerspectiveCamera(58, 1.5, 0.1, 500);
  const hits = [];
  const cues = [];
  const runtime = new DuelAttackRuntime(scene, {
    targets: (ownerId) => targetsFor(ownerId),
    onHit: (cast, def, target, damage, pushX, pushZ) => {
      hits.push({ side: cast.side, element: def.element, slot: def.slot, name: def.name, target: target.id, damage, pushX, pushZ });
    },
    onCue: (cue, cast, def, x, z) => cues.push({ cue, name: def.name, x, z }),
  }, glow);
  const step = (seconds, dt = 0.05) => {
    for (let t = 0; t < seconds; t += dt) runtime.update(dt, camera);
  };
  return { runtime, hits, cues, step, camera };
}

function castCtx(over = {}) {
  return {
    ownerId: 'player',
    side: 'player',
    element: 'wind',
    slot: 'light',
    x: 0,
    z: 0,
    yaw: 0,
    dirX: 0,
    dirZ: -1,
    aimDist: 6,
    damageMul: 1,
    height: 1.8,
    ...over,
  };
}

function target(id, x, z, radius = 0.5, height = 1.8) {
  return { id, x, z, radius, height };
}

test('runtime: wind cyclone sweeps every target in radius and pushes it outward', () => {
  const targets = [target('near', 3, 0), target('edge', 0, -4), target('far', 8, 0)];
  const { runtime, hits } = makeRuntime(() => targets);
  const def = duelAttack('wind', 'light');
  assert.equal(runtime.cast(castCtx({ element: 'wind', slot: 'light' })), true);
  assert.deepEqual(hits.map((h) => h.target).sort(), ['edge', 'near']);
  assert.equal(hits.every((h) => h.damage === def.damage), true);
  const near = hits.find((h) => h.target === 'near');
  assert.ok(near.pushX > 0.9 && Math.abs(near.pushZ) < 1e-6, 'pushed radially outward');
  runtime.dispose();
});

test('runtime: flame whip only hits the cone in front of the caster', () => {
  const targets = [target('front', 0, -5), target('back', 0, 5), target('side', 6, 0)];
  const { runtime, hits } = makeRuntime(() => targets);
  runtime.cast(castCtx({ element: 'fire', slot: 'light' }));
  assert.deepEqual(hits.map((h) => h.target), ['front']);
  assert.equal(hits[0].name, 'FLAME WHIP');
  runtime.dispose();
});

test('runtime: gale cannon pierces targets along its tunnel', () => {
  const targets = [target('one', 0, -6), target('two', 0.8, -14), target('off', 3, -9), target('behind', 0, 4)];
  const { runtime, hits } = makeRuntime(() => targets);
  runtime.cast(castCtx({ element: 'wind', slot: 'move' }));
  assert.deepEqual(hits.map((h) => h.target).sort(), ['one', 'two']);
  assert.equal(hits[0].pushZ, -1, 'pushes downrange');
  runtime.dispose();
});

test('runtime: vortex orb flies downrange and detonates in a wind dome', () => {
  const targets = [target('near', 0, -6), target('far', 0, -15)];
  const { runtime, hits, cues, step } = makeRuntime(() => targets);
  runtime.cast(castCtx({ element: 'wind', slot: 'heavy' }));
  assert.equal(hits.length, 0, 'the orb is a delayed projectile');
  step(1.5);
  assert.deepEqual(hits.map((h) => h.target), ['near']);
  assert.equal(hits[0].slot, 'heavy');
  assert.equal(hits[0].damage, duelAttack('wind', 'heavy').damage);
  assert.ok(cues.some((c) => c.cue === 'orb-blast'), 'detonation cue fires');
  step(1.5);
  assert.equal(hits.length, 1, 'detonates once');
  runtime.dispose();
});

test('runtime: hovering sun hovers, drops a column and then blasts its radius', () => {
  const targets = [target('marked', 0, -6), target('outside', 0, -13)];
  const { runtime, hits, cues, step } = makeRuntime(() => targets);
  runtime.cast(castCtx({ element: 'fire', slot: 'heavy', aimDist: 6 }));
  assert.equal(hits.length, 0, 'delayed');
  step(0.8);
  assert.equal(hits.length, 0);
  step(0.5);
  assert.deepEqual(hits.map((h) => h.target), ['marked']);
  assert.equal(hits[0].name, 'HOVERING SUN');
  assert.deepEqual(cues.map((c) => c.cue).slice(0, 2), ['sun-column', 'sun-blast']);
  step(1.5);
  assert.equal(hits.length, 1, 'blasts once');
  runtime.dispose();
});

test('runtime: fire ring travels its path and hits each target once', () => {
  const targets = [target('first', 0, -4), target('second', 0, -8)];
  const { runtime, hits, cues, step } = makeRuntime(() => targets);
  runtime.cast(castCtx({ element: 'fire', slot: 'move' }));
  assert.equal(hits.length, 0, 'disc projectile');
  step(1.2);
  assert.deepEqual(hits.map((h) => h.target), ['first', 'second']);
  assert.equal(hits.every((h) => h.name === 'FIRE RING'), true);
  assert.ok(cues.some((c) => c.cue === 'ring-shatter'));
  step(1.0);
  assert.equal(hits.length, 2, 'no double hits');
  runtime.dispose();
});

test('runtime: masters hit the player through the same attack sets', () => {
  const player = [target('player', 0, -5, 0.42, 1.8)];
  const { runtime, hits } = makeRuntime((ownerId) => (ownerId === 'tide-keeper' ? player : []));
  runtime.cast(castCtx({ ownerId: 'tide-keeper', side: 'master', element: 'water', slot: 'light' }));
  assert.equal(hits.length, 1);
  assert.equal(hits[0].side, 'master');
  assert.equal(hits[0].target, 'player');
  assert.equal(hits[0].damage, duelAttackDamage(duelAttack('water', 'light'), 'master'));
  runtime.dispose();
});

test('runtime: water and earth use their generic beam / area shapes', () => {
  const targets = [target('in', 0, -5), target('out', 0, 5)];
  const water = makeRuntime(() => targets);
  water.runtime.cast(castCtx({ element: 'water', slot: 'heavy' }));
  assert.deepEqual(water.hits.map((h) => h.target), ['in']);
  assert.equal(water.hits[0].slot, 'heavy');
  water.runtime.dispose();

  const earth = makeRuntime(() => [target('a', 0, -6), target('b', 0, 12)]);
  earth.runtime.cast(castCtx({ element: 'earth', slot: 'heavy', aimDist: 6 }));
  assert.deepEqual(earth.hits.map((h) => h.target), ['a']);
  assert.ok(earth.cues.some((c) => c.cue === 'spikes'));
  earth.runtime.dispose();

  const rock = makeRuntime(() => [target('hit', 0, -5)]);
  rock.runtime.cast(castCtx({ element: 'earth', slot: 'light' }));
  rock.step(1.0);
  assert.deepEqual(rock.hits.map((h) => h.target), ['hit']);
  rock.runtime.dispose();
});

test('runtime: quality tiers gate pooled VFX without breaking casts', () => {
  for (const name of ['ultra', 'high', 'turbo']) {
    for (const touch of [false, true]) {
      const runtime = new DuelAttackRuntime(new THREE.Scene(), {
        targets: () => [target('t', 0, -4)],
        onHit: () => {},
      }, new THREE.Texture());
      runtime.setQuality(effectiveQuality(name, touch));
      runtime.cast(castCtx({ element: 'wind', slot: 'heavy' }));
      runtime.cast(castCtx({ element: 'fire', slot: 'heavy' }));
      for (let i = 0; i < 30; i++) runtime.update(0.05, new THREE.PerspectiveCamera());
      runtime.clear();
      runtime.dispose();
    }
  }
  assert.ok(effectiveQuality('turbo', true).vfx === 0);
});

test('duel mode: the player casts its element set with 5-8 / C / V', () => {
  const win = new FakeWindow();
  globalThis.window = win;
  const host = {
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(58, 1.5, 0.1, 500),
    effects: new Proxy({}, { get: () => () => {} }),
    audio: new Proxy({}, { get: () => () => {} }),
    brainDebug: false,
    glowTex: new THREE.Texture(),
    notice: () => {},
    banner: () => {},
    onPlayerHurt: () => {},
    shake: () => {},
  };
  const duel = new DuelMode(host);
  try {
    for (let i = 0; i < 12; i++) duel.update(0.05, emptyCommand());
    // Tap C: light attack of the default element (wind CYCLONE, 14 energy).
    win.dispatchEvent({ type: 'keydown', code: 'KeyC', repeat: false, preventDefault() {} });
    win.dispatchEvent({ type: 'keyup', code: 'KeyC', preventDefault() {} });
    duel.update(0.01, emptyCommand());
    assert.equal(duel.player.action, 'cast');
    assert.equal(duel.player.castElement, 'wind');
    assert.equal(duel.player.castSlot, 'light');
    assert.ok(duel.player.energy <= 100 - ELEMENTS.wind.light.cost + 1e-6);

    // Hold C past the heavy window: the heavy attack (wind VORTEX ORB).
    for (let i = 0; i < 14; i++) duel.update(0.05, emptyCommand());
    win.dispatchEvent({ type: 'keydown', code: 'KeyC', repeat: false, preventDefault() {} });
    for (let i = 0; i < 9; i++) duel.update(0.05, emptyCommand());
    win.dispatchEvent({ type: 'keyup', code: 'KeyC', preventDefault() {} });
    duel.update(0.01, emptyCommand());
    assert.equal(duel.player.action, 'cast');
    assert.equal(duel.player.castSlot, 'heavy');

  } finally {
    duel.dispose();
  }
  // Fresh arena: switch to fire with 7, then V casts the fire move (FIRE RING, 20 energy).
  const duel2 = new DuelMode(host);
  try {
    for (let i = 0; i < 12; i++) duel2.update(0.05, emptyCommand());
    win.dispatchEvent({ type: 'keydown', code: 'Digit7', repeat: false, preventDefault() {} });
    const before = duel2.player.energy;
    win.dispatchEvent({ type: 'keydown', code: 'KeyV', repeat: false, preventDefault() {} });
    duel2.update(0.01, emptyCommand());
    assert.equal(duel2.player.action, 'cast');
    assert.equal(duel2.player.castElement, 'fire');
    assert.equal(duel2.player.castSlot, 'move');
    assert.ok(duel2.player.energy <= before - ELEMENTS.fire.move.cost + 1e-6);
  } finally {
    duel2.dispose();
    delete globalThis.window;
  }
});
