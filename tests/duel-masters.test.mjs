import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/load.mjs';

const { DUEL } = await loadModule('/src/game/constants.ts');
const M = await loadModule('/src/game/duel/masters.ts');
const B = await loadModule('/src/game/duel/brain.ts');
const { makeRng } = await loadModule('/src/game/utils.ts');

const {
  MASTERS,
  MASTER_ORDER,
  availableMoves,
  phaseForHp,
  phaseSpeedMul,
  growthDamageMul,
  growthPauseMul,
} = M;
const { decide, scoreOptions, emptyCooldowns, AttackGate, reactionDelay, aimError } = B;

function baseCtx(over = {}) {
  return {
    distance: 4,
    hp01: 1,
    posture01: 0,
    playerHp01: 1,
    playerAction: 'idle',
    playerWindup: false,
    playerGuarding: false,
    lineOfSight: true,
    cooldowns: emptyCooldowns(),
    phase: 1,
    hasAttack: true,
    hasCast: true,
    hasArea: true,
    hasCloser: true,
    canMelee: true,
    canCast: true,
    steam: false,
    ...over,
  };
}

test('master table matches the plan heights, health and counts', () => {
  const expected = {
    'tide-keeper': { height: 2.8, hp: 600, count: 1 },
    'ember-twins': { height: 2.5, hp: 450, count: 2 },
    'gale-monks': { height: 2.6, hp: 550, count: 2 },
    'stone-guards': { height: 3.0, hp: 500, count: 3 },
    'ink-sovereign': { height: 4.0, hp: 1800, count: 1 },
  };
  assert.deepEqual([...MASTER_ORDER], Object.keys(expected));
  for (const [id, want] of Object.entries(expected)) {
    const def = MASTERS[id];
    assert.equal(def.height, want.height, id);
    assert.equal(def.hp, want.hp, id);
    assert.equal(def.count, want.count, id);
  }
  assert.equal(MASTERS['ink-sovereign'].phases, 3);
});

test('every master has combo, heavy, cast, area and closer attacks', () => {
  for (const id of MASTER_ORDER) {
    const moves = MASTERS[id].moves;
    for (const kind of ['combo', 'heavy', 'cast', 'area', 'closer']) {
      assert.ok(moves.some((m) => m.kind === kind), `${id} lacks ${kind}`);
    }
    const combos = moves.filter((m) => m.kind === 'combo');
    assert.ok(combos.some((m) => (m.hits ?? 0) >= 2), `${id} combo needs 2 or 3 hits`);
    assert.ok(moves.some((m) => m.kind === 'heavy' && m.heavy === true), `${id} heavy must be unblockable`);
  }
});

test('elemental masters carry the campaign 3-attack sets', () => {
  const sig = (id) =>
    MASTERS[id].moves
      .filter((m) => m.attack)
      .map((m) => `${m.attack.element}:${m.attack.slot}=${m.name}`);
  assert.deepEqual(sig('gale-monks'), ['wind:light=CYCLONE', 'wind:heavy=VORTEX ORB', 'wind:move=GALE CANNON']);
  assert.deepEqual(sig('ember-twins'), ['fire:light=FLAME WHIP', 'fire:heavy=HOVERING SUN', 'fire:move=FIRE RING']);
  assert.equal(sig('stone-guards').length, 3);
  assert.equal(sig('tide-keeper').length, 3);
  assert.equal(sig('ink-sovereign').length, 0);
  // Every signature move is a fair master move (wind-up, damage band, guardable vs heavy).
  for (const id of MASTER_ORDER) {
    for (const m of MASTERS[id].moves.filter((x) => x.attack)) {
      assert.ok(m.windup >= DUEL.FAIR.MIN_WINDUP, `${m.id} wind-up`);
      if (m.heavy) assert.ok(m.damage >= DUEL.FAIR.HEAVY_MIN && m.damage <= DUEL.FAIR.HEAVY_MAX, `${m.id} heavy`);
      else assert.ok(m.damage >= DUEL.FAIR.LIGHT_MIN && m.damage <= DUEL.FAIR.LIGHT_MAX, `${m.id} light`);
    }
  }
});

test('fair difficulty numbers: wind-ups, damage ranges and no one-hit kills', () => {
  for (const id of MASTER_ORDER) {
    for (const m of MASTERS[id].moves) {
      assert.ok(m.windup >= DUEL.FAIR.MIN_WINDUP, `${m.id} wind-up ${m.windup}`);
      if (m.heavy) {
        assert.ok(m.windup >= DUEL.FAIR.HEAVY_MIN_WINDUP, `${m.id} heavy wind-up ${m.windup}`);
        assert.ok(m.damage >= DUEL.FAIR.HEAVY_MIN && m.damage <= DUEL.FAIR.HEAVY_MAX, `${m.id} heavy damage ${m.damage}`);
      } else {
        assert.ok(m.damage >= DUEL.FAIR.LIGHT_MIN && m.damage <= DUEL.FAIR.LIGHT_MAX, `${m.id} light damage ${m.damage}`);
      }
      // With full growth (4 captured districts) and a phase-3 speed bonus, no single hit kills from 100 hp.
      const worst = m.damage * growthDamageMul(4);
      assert.ok(worst < DUEL.PLAYER.MAX_HP, `${m.id} one-hit kill at ${worst}`);
    }
  }
  const rng = makeRng(7);
  for (let i = 0; i < 50; i++) {
    const r = reactionDelay(rng);
    assert.ok(r >= DUEL.FAIR.REACTION_MIN && r <= DUEL.FAIR.REACTION_MAX);
    assert.ok(Math.abs(aimError(rng)) <= DUEL.FAIR.AIM_ERROR + 1e-12);
  }
});

test('phases add moves at 60% and 30% health and speed up 10% per phase', () => {
  const def = MASTERS['tide-keeper'];
  assert.equal(phaseForHp(def, 600, 600), 1);
  assert.equal(phaseForHp(def, 361, 600), 1);
  assert.equal(phaseForHp(def, 360, 600), 2);
  assert.equal(phaseForHp(def, 181, 600), 2);
  assert.equal(phaseForHp(def, 180, 600), 3);
  const p1 = availableMoves(def, 1).map((m) => m.id);
  const p2 = availableMoves(def, 2).map((m) => m.id);
  const p3 = availableMoves(def, 3).map((m) => m.id);
  assert.ok(p1.includes('tide-combo') && !p1.includes('tide-rip') && !p1.includes('tide-whirl'));
  assert.ok(p2.includes('tide-rip') && !p2.includes('tide-whirl'));
  assert.ok(p3.includes('tide-whirl'));
  assert.ok(p3.length > p2.length && p2.length > p1.length);
  assert.ok(Math.abs(phaseSpeedMul(2) - 1.1) < 1e-9);
  assert.ok(Math.abs(phaseSpeedMul(3) - 1.2) < 1e-9);
});

test('power growth: +10% damage and shorter pauses per captured district, health unchanged', () => {
  assert.equal(growthDamageMul(0), 1);
  assert.ok(Math.abs(growthDamageMul(1) - 1.1) < 1e-9);
  assert.ok(Math.abs(growthDamageMul(4) - 1.4) < 1e-9);
  assert.ok(growthPauseMul(1) < growthPauseMul(0));
  assert.ok(growthPauseMul(4) >= DUEL.GROWTH.PAUSE_FLOOR);
  assert.equal(MASTERS['tide-keeper'].hp, 600);
});

test('brain choice is deterministic with a seeded RNG and scores only usable options', () => {
  const rng1 = makeRng(1234);
  const rng2 = makeRng(1234);
  const a = decide(baseCtx(), rng1);
  const b = decide(baseCtx(), rng2);
  assert.equal(a.option, b.option);
  assert.deepEqual(a.scores, b.scores);
  // No option is ever chosen while on cooldown.
  const cds = emptyCooldowns();
  cds.attack = 2;
  cds.cast = 2;
  const c = decide(baseCtx({ cooldowns: cds }), makeRng(5));
  assert.notEqual(c.option, 'attack');
  assert.notEqual(c.option, 'cast');
});

test('brain reacts to visible player actions and never needs player input', () => {
  // Player winding up a heavy attack nearby: defensive options rise.
  const rngA = makeRng(99);
  const threat = scoreOptions(baseCtx({ playerAction: 'attacking', playerWindup: true, distance: 3 }), rngA);
  const rngB = makeRng(99);
  const calm = scoreOptions(baseCtx({ playerAction: 'idle', distance: 3 }), rngB);
  const pick = (scores, option) => scores.find((s) => s.option === option).score;
  assert.ok(pick(threat, 'dodge') > pick(calm, 'dodge'));
  assert.ok(pick(threat, 'guard') > pick(calm, 'guard'));

  // Staggered player: attack becomes the clear favorite.
  const rngC = makeRng(42);
  const open = decide(baseCtx({ playerAction: 'staggered', distance: 3 }), rngC);
  assert.equal(open.option, 'attack');

  // No line of sight: attack and cast are blocked.
  const hidden = scoreOptions(baseCtx({ lineOfSight: false }), makeRng(1));
  assert.equal(pick(hidden, 'attack'), -1);
  assert.equal(pick(hidden, 'cast'), -1);

  // Group limit: no attack/cast when the gate for that slot is closed.
  const limited = scoreOptions(baseCtx({ canMelee: false, canCast: false }), makeRng(1));
  assert.equal(pick(limited, 'attack'), -1);
  assert.equal(pick(limited, 'cast'), -1);

  // Low health and high posture push the master to retreat.
  const rngD = makeRng(7);
  const scared = scoreOptions(baseCtx({ hp01: 0.2, posture01: 0.9, distance: 6 }), rngD);
  const rngE = makeRng(7);
  const fresh = scoreOptions(baseCtx({ distance: 6 }), rngE);
  assert.ok(pick(scared, 'retreat') > pick(fresh, 'retreat'));
});

test('group attack limit: one melee and one cast at a time', () => {
  const gate = new AttackGate();
  assert.equal(gate.tryMelee('twin-a'), true);
  assert.equal(gate.tryMelee('twin-b'), false, 'second melee blocked while first is active');
  assert.equal(gate.tryCast('twin-a'), true);
  assert.equal(gate.tryCast('twin-b'), false, 'second cast blocked while first is active');
  assert.equal(gate.tryMelee('twin-a'), true, 'same owner may keep its slot');
  gate.release('twin-a');
  assert.equal(gate.meleeActive, false);
  assert.equal(gate.castActive, false);
  assert.equal(gate.tryMelee('twin-b'), true);
  assert.equal(gate.tryCast('twin-b'), true);
  gate.reset();
  assert.equal(gate.meleeActive, false);
  assert.equal(gate.castActive, false);
});
