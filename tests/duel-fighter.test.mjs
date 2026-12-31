import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/load.mjs';

const { DUEL, DASH } = await loadModule('/src/game/constants.ts');
const F = await loadModule('/src/game/duel/fighter.ts');
const {
  createFighter,
  resetFighter,
  startAttack,
  takeAttackHit,
  attackDamage,
  applyBladeHit,
  startGuard,
  endGuard,
  resolveIncoming,
  startDodge,
  startCast,
  addPosture,
  stepFighter,
  canAct,
  inGuardArc,
  moveSpeedMultiplier,
} = F;

function player() {
  return createFighter({ id: 'player', maxHp: DUEL.PLAYER.MAX_HP });
}
function master(over = {}) {
  const f = createFighter({ id: 'tide', maxHp: 600, maxPosture: 100, canKneel: true, big: true, height: 2.8, ...over });
  return f;
}
/** Place `attacker` at angle `deg` around `defender`'s facing (positive = to the right). */
function placeAtAngle(defender, deg, dist = 2) {
  const th = (deg * Math.PI) / 180;
  return { fromX: defender.x - Math.sin(th) * dist, fromZ: defender.z - Math.cos(th) * dist };
}

test('blade combo deals 12, 12, 22 and resets after the combo window', () => {
  assert.equal(attackDamage(0), 12);
  assert.equal(attackDamage(1), 12);
  assert.equal(attackDamage(2), 22);
  const a = player();
  const d = master();
  const dealt = [];
  for (let i = 0; i < 3; i++) {
    assert.equal(startAttack(a), true);
    // Hit frame has not arrived yet.
    assert.equal(takeAttackHit(a), false);
    stepFighter(a, DUEL.BLADE.HIT_TIME);
    assert.equal(takeAttackHit(a), true);
    dealt.push(applyBladeHit(a, d, a.attackIndex).damage);
    assert.equal(takeAttackHit(a), false, 'only one hit frame per swing');
    stepFighter(a, DUEL.BLADE.SWING);
  }
  assert.deepEqual(dealt, [12, 12, 22]);
  assert.equal(d.hp, 600 - 46);
  // Wait past the combo window: the chain starts again at hit 1.
  stepFighter(a, DUEL.BLADE.COMBO_WINDOW + 0.1);
  assert.equal(startAttack(a), true);
  assert.equal(a.attackIndex, 0);
});

test('guard blocks the front 120 degrees for 80% less damage and costs energy', () => {
  const d = player();
  assert.equal(startGuard(d), true);
  stepFighter(d, 0.3);
  const res = resolveIncoming(d, { damage: 20, kind: 'light', ...placeAtAngle(d, 0, 2) });
  assert.equal(res.outcome, 'blocked');
  assert.ok(Math.abs(res.damage - 4) < 1e-9);
  assert.equal(d.hp, 96);
  assert.equal(res.energyCost, DUEL.GUARD.ENERGY_BASE + 20 * DUEL.GUARD.ENERGY_PER_DAMAGE);
  assert.ok(Math.abs(d.energy - (100 - res.energyCost)) < 1e-9);
});

test('guard arc edge: 59 degrees blocks, 61 degrees does not', () => {
  const blockEdge = player();
  startGuard(blockEdge);
  stepFighter(blockEdge, 0.3);
  assert.equal(inGuardArc(blockEdge, placeAtAngle(blockEdge, 59).fromX, placeAtAngle(blockEdge, 59).fromZ), true);
  const inRes = resolveIncoming(blockEdge, { damage: 20, kind: 'light', ...placeAtAngle(blockEdge, 59) });
  assert.equal(inRes.outcome, 'blocked');

  const hitEdge = player();
  startGuard(hitEdge);
  stepFighter(hitEdge, 0.3);
  assert.equal(inGuardArc(hitEdge, placeAtAngle(hitEdge, 61).fromX, placeAtAngle(hitEdge, 61).fromZ), false);
  const outRes = resolveIncoming(hitEdge, { damage: 20, kind: 'light', ...placeAtAngle(hitEdge, 61) });
  assert.equal(outRes.outcome, 'hit');
  assert.equal(hitEdge.hp, 80);
  assert.equal(hitEdge.guarding, false, 'a hit drops the guard');

  const back = player();
  startGuard(back);
  stepFighter(back, 0.3);
  const backRes = resolveIncoming(back, { damage: 20, kind: 'light', ...placeAtAngle(back, 180) });
  assert.equal(backRes.outcome, 'hit');
});

test('heavy attacks cannot be blocked, even from the front', () => {
  const d = player();
  startGuard(d);
  stepFighter(d, 0.3);
  const res = resolveIncoming(d, { damage: 42, kind: 'heavy', ...placeAtAngle(d, 0, 2) });
  assert.equal(res.outcome, 'hit');
  assert.equal(res.damage, 42);
  assert.equal(d.hp, 58);
  assert.equal(d.guarding, false);
});

test('parry works only inside the 0.18 s window and breaks posture', () => {
  assert.equal(DUEL.PARRY.WINDOW, 0.18);
  const timely = player();
  startGuard(timely);
  stepFighter(timely, 0.17);
  const res = resolveIncoming(timely, { damage: 20, kind: 'light', ...placeAtAngle(timely, 0) });
  assert.equal(res.outcome, 'parried');
  assert.equal(res.damage, 0);
  assert.equal(timely.hp, 100);
  assert.equal(res.parryPosture, DUEL.PARRY.POSTURE);
  assert.equal(timely.energy, 100 - DUEL.PARRY.ENERGY_COST);

  const late = player();
  startGuard(late);
  stepFighter(late, 0.19);
  const lateRes = resolveIncoming(late, { damage: 20, kind: 'light', ...placeAtAngle(late, 0) });
  assert.equal(lateRes.outcome, 'blocked');
  assert.equal(late.hp, 96);

  // A parry does not stop a heavy attack.
  const heavy = player();
  startGuard(heavy);
  stepFighter(heavy, 0.05);
  const heavyRes = resolveIncoming(heavy, { damage: 42, kind: 'heavy', ...placeAtAngle(heavy, 0) });
  assert.equal(heavyRes.outcome, 'hit');
  assert.equal(heavy.hp, 58);
});

test('guard breaks at zero energy and staggers the defender', () => {
  const d = player();
  d.energy = 5;
  startGuard(d);
  stepFighter(d, 0.3);
  const res = resolveIncoming(d, { damage: 20, kind: 'light', ...placeAtAngle(d, 0) });
  assert.equal(res.outcome, 'guard-broken');
  assert.equal(d.energy, 0);
  assert.ok(Math.abs(res.damage - 10) < 1e-9);
  assert.equal(d.hp, 90);
  assert.equal(d.action, 'stagger');
});

test('empty guard stops working once the parry window passes', () => {
  const d = player();
  endGuard(d);
  stepFighter(d, 0.3);
  const res = resolveIncoming(d, { damage: 20, kind: 'light', ...placeAtAngle(d, 0) });
  assert.equal(res.outcome, 'hit');
});

test('posture fills from blade hits and parries, then the master kneels 3 s and takes double damage', () => {
  const a = player();
  const m = master();
  assert.equal(m.posture, 0);
  // Two full combos: 10 + 10 + 18 = 38, twice = 76, still standing.
  for (let i = 0; i < 6; i++) {
    startAttack(a);
    stepFighter(a, DUEL.BLADE.SWING);
    applyBladeHit(a, m, a.attackIndex);
  }
  assert.equal(m.posture, 76);
  assert.equal(m.action, 'idle');
  // One parry fills the rest.
  const parry = resolveIncoming(
    (() => {
      const d = player();
      startGuard(d);
      stepFighter(d, 0.1);
      return d;
    })(),
    { damage: 20, kind: 'light', fromX: 0, fromZ: -2 },
  );
  assert.equal(parry.outcome, 'parried');
  const broke = addPosture(m, parry.parryPosture);
  assert.equal(broke, true);
  assert.equal(m.action, 'kneel');
  assert.equal(m.kneelT, DUEL.POSTURE.KNEEL_TIME);
  assert.equal(m.posture, m.maxPosture);
  // Kneeling: double damage on blade hit for 12 -> 24.
  const hit = applyBladeHit(a, m, 0);
  assert.equal(hit.damage, 24);
  assert.equal(hit.postureAdded, 0);
  assert.equal(m.hp, 600 - 92 - 24);
  // Still kneeling before 3 s.
  stepFighter(m, DUEL.POSTURE.KNEEL_TIME - 0.01);
  assert.equal(m.action, 'kneel');
  stepFighter(m, 0.02);
  assert.equal(m.action, 'idle');
  assert.equal(m.posture, 0);
  // Standing again: normal damage.
  assert.equal(applyBladeHit(a, m, 0).damage, 12);
});

test('posture decays after a quiet spell', () => {
  const m = master();
  addPosture(m, 40);
  stepFighter(m, DUEL.POSTURE.DECAY_DELAY + 1);
  assert.ok(m.posture < 40 && m.posture > 0);
});

test('energy regenerates 12 per second after a 1 s delay', () => {
  const p = player();
  assert.equal(startCast(p, 'water'), true);
  assert.equal(p.energy, 75);
  stepFighter(p, 0.9);
  assert.equal(p.energy, 75);
  stepFighter(p, 0.1);
  assert.ok(Math.abs(p.energy - 75) < 1e-6);
  stepFighter(p, 1.0);
  assert.ok(Math.abs(p.energy - 87) < 0.01);
  // Never above max.
  stepFighter(p, 10);
  assert.equal(p.energy, 100);
});

test('dodge grants invulnerability for the DASH window and has a cooldown', () => {
  const p = player();
  assert.equal(startDodge(p, 1, 0), true);
  assert.equal(p.action, 'dodge');
  assert.equal(p.invuln, DASH.INVULN);
  const res = resolveIncoming(p, { damage: 20, kind: 'light', fromX: 0, fromZ: -2 });
  assert.equal(res.outcome, 'dodged');
  assert.equal(p.hp, 100);
  // Cannot chain a second dodge.
  stepFighter(p, DUEL.DODGE.TIME + 0.01);
  assert.equal(p.action, 'idle');
  assert.equal(startDodge(p, 1, 0), false);
  // Invulnerability lasts a little past the step itself (DASH.INVULN > DODGE.TIME).
  const stillInv = resolveIncoming(p, { damage: 20, kind: 'light', fromX: 0, fromZ: -2 });
  assert.equal(stillInv.outcome, 'dodged');
  stepFighter(p, DASH.INVULN);
  const late = resolveIncoming(p, { damage: 20, kind: 'light', fromX: 0, fromZ: -2 });
  assert.equal(late.outcome, 'hit');
});

test('stance and status rules: busy actions block new ones, freeze stops attacks, guard slows movement', () => {
  const p = player();
  assert.equal(startAttack(p), true);
  assert.equal(startAttack(p), false);
  assert.equal(canAct(p), false);
  assert.equal(moveSpeedMultiplier(p) < 1, true);
  // Frozen mid-swing cancels the attack.
  p.status.freeze = 0.5;
  stepFighter(p, 0.01);
  assert.equal(p.action, 'idle');
  assert.equal(canAct(p), false);
  stepFighter(p, 0.6);
  assert.equal(canAct(p), true);
  startGuard(p);
  assert.ok(moveSpeedMultiplier(p) < 1);
  endGuard(p);
  assert.equal(moveSpeedMultiplier(p), 1);
});

test('resetFighter restores a clean fight state', () => {
  const m = master();
  m.hp = 10;
  m.posture = 90;
  m.dead = true;
  m.status.burn = 5;
  resetFighter(m, 3, 4, 1.5);
  assert.equal(m.hp, 600);
  assert.equal(m.posture, 0);
  assert.equal(m.dead, false);
  assert.equal(m.status.burn, 0);
  assert.equal(m.x, 3);
  assert.equal(m.z, 4);
  assert.equal(m.yaw, 1.5);
});
