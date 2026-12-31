import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDocument, FakeElement, FakeWindow, pointerEvent } from './helpers/dom.mjs';
import { loadModule } from './helpers/load.mjs';

const { TouchControls } = await loadModule('/src/game/touch.ts');

function createHarness() {
  const doc = new FakeDocument();
  const win = new FakeWindow();
  globalThis.window = win;
  globalThis.document = doc;
  globalThis.Element = FakeElement;

  const els = {};
  for (const id of [
    'touch-stick-zone',
    'touch-stick',
    'touch-knob',
    'touch-aim',
    'touch-dash',
    'touch-reload',
    'touch-use',
    'touch-fire-left',
    'touch-fire-right',
    'touch-jump',
    'touch-shove',
    'touch-pause',
    'upgrade-chip',
    'touch-element',
    'touch-power',
    'touch-move',
  ]) {
    els[id] = doc.createElement('div', { id });
  }
  els['touch-stick'].appendChild(els['touch-knob']);
  els['touch-stick-zone'].appendChild(els['touch-stick']);

  const weapons = {};
  for (const id of ['pulse', 'breacher', 'rail', 'wakizashi']) {
    const btn = doc.createElement('button');
    btn.classList.add('touch-weapon');
    btn.setAttribute('data-weapon', id);
    const ammo = doc.createElement('span');
    ammo.classList.add('tw-ammo');
    btn.appendChild(ammo);
    weapons[id] = { btn, ammo };
  }

  const canvas = doc.createElement('canvas');

  const log = {
    activity: 0,
    moves: [],
    looks: [],
    firePress: 0,
    fireReleases: [],
    aimDown: 0,
    aimUp: 0,
    taps: [],
    weapons: [],
    elementCycles: 0,
    powerDown: 0,
    powerUp: 0,
    powerCancel: 0,
    elementMoves: 0,
  };
  let onActivity = () => {
    log.activity++;
  };
  const handlers = {
    onTouchActivity: () => onActivity(),
    onMove: (x, y) => log.moves.push([x, y]),
    onLook: (dx, dy) => log.looks.push([dx, dy]),
    onFirePress: () => {
      log.firePress++;
    },
    onFireRelease: (remaining) => {
      log.fireReleases.push(remaining);
    },
    onAimDown: () => {
      log.aimDown++;
    },
    onAimUp: () => {
      log.aimUp++;
    },
    onTap: (action) => log.taps.push(action),
    onWeapon: (id) => log.weapons.push(id),
    onElementCycle: () => {
      log.elementCycles++;
    },
    onPowerDown: () => {
      log.powerDown++;
    },
    onPowerUp: () => {
      log.powerUp++;
    },
    onPowerCancel: () => {
      log.powerCancel++;
    },
    onElementMove: () => {
      log.elementMoves++;
    },
  };

  const controls = new TouchControls(canvas, handlers);
  const down = (el, pid, x = 0, y = 0, pointerType = 'touch') =>
    el.dispatchEvent(pointerEvent('pointerdown', { pointerId: pid, clientX: x, clientY: y, pointerType }));
  const move = (pid, x, y) =>
    win.dispatchEvent(pointerEvent('pointermove', { pointerId: pid, clientX: x, clientY: y }));
  const up = (pid) => win.dispatchEvent(pointerEvent('pointerup', { pointerId: pid }));

  return {
    doc,
    win,
    els,
    weapons,
    canvas,
    controls,
    log,
    down,
    move,
    up,
    setActivityHandler: (fn) => {
      onActivity = fn;
    },
  };
}

test('floating joystick: analog movement, clamping, release cleanup', () => {
  const h = createHarness();
  const { controls, els, log } = h;
  controls.setEnabled(true);

  // Stick width is 126 → radius = 126 * 0.34 ≈ 42.84.
  h.down(els['touch-stick-zone'], 1, 100, 300);
  assert.ok(els['touch-stick'].classList.contains('active'));
  assert.equal(els['touch-stick'].style.left, '100px');
  assert.equal(els['touch-stick'].style.top, '300px');

  // Full tilt up by 60px (beyond radius) clamps to straight forward.
  h.move(1, 100, 240);
  const [fx, fy] = log.moves.at(-1);
  assert.ok(Math.abs(fx) < 1e-6, `expected x≈0, got ${fx}`);
  assert.ok(Math.abs(fy - 1) < 1e-6, `expected y≈+1, got ${fy}`);
  assert.match(els['touch-knob'].style.transform, /^translate\(/);

  // Half tilt keeps analog magnitude clearly below 1.
  h.move(1, 100, 280);
  const [hx, hy] = log.moves.at(-1);
  assert.ok(Math.abs(hx) < 1e-6, `expected x≈0, got ${hx}`);
  assert.ok(hy > 0.3 && hy < 0.8, `expected half-tilt y between 0.3 and 0.8, got ${hy}`);

  // Release resets movement, active class, position and knob transform.
  h.up(1);
  assert.deepEqual(log.moves.at(-1), [0, 0]);
  assert.ok(!els['touch-stick'].classList.contains('active'));
  assert.equal(els['touch-stick'].style.left, '');
  assert.equal(els['touch-stick'].style.top, '');
  assert.equal(els['touch-knob'].style.transform, '');
});

test('two-finger fire: independent pointers, remaining count, reset', () => {
  const h = createHarness();
  const { controls, els, log } = h;
  controls.setEnabled(true);

  h.down(els['touch-fire-right'], 2);
  assert.ok(els['touch-fire-right'].classList.contains('active'));
  assert.ok(!els['touch-fire-left'].classList.contains('active'));
  assert.equal(log.firePress, 1);

  h.down(els['touch-fire-left'], 3);
  assert.ok(els['touch-fire-left'].classList.contains('active'));
  assert.ok(els['touch-fire-right'].classList.contains('active'));
  assert.equal(log.firePress, 2);

  h.up(2);
  assert.equal(log.fireReleases.at(-1), 1);
  assert.ok(!els['touch-fire-right'].classList.contains('active'));
  assert.ok(els['touch-fire-left'].classList.contains('active'));

  h.up(3);
  assert.equal(log.fireReleases.at(-1), 0);
  assert.ok(!els['touch-fire-left'].classList.contains('active'));

  // reset() while a fire pointer is held releases with 0 remaining.
  h.down(els['touch-fire-left'], 4);
  assert.ok(els['touch-fire-left'].classList.contains('active'));
  controls.reset();
  assert.equal(log.fireReleases.at(-1), 0);
  assert.ok(!els['touch-fire-left'].classList.contains('active'));
});

test('aim hold and latch', () => {
  const h = createHarness();
  const { controls, els, log } = h;
  controls.setEnabled(true);

  h.down(els['touch-aim'], 5);
  assert.ok(els['touch-aim'].classList.contains('active'));
  assert.equal(log.aimDown, 1);

  h.up(5);
  assert.ok(!els['touch-aim'].classList.contains('active'));
  assert.equal(log.aimUp, 1);

  controls.setAimActive(true);
  assert.ok(els['touch-aim'].classList.contains('active'));
  controls.setAimActive(false);
  assert.ok(!els['touch-aim'].classList.contains('active'));

  // reset clears a held aim pointer and emits onAimUp.
  h.down(els['touch-aim'], 6);
  controls.reset();
  assert.ok(!els['touch-aim'].classList.contains('active'));
  assert.equal(log.aimUp, 2);

  // reset also clears the latched state.
  controls.setAimActive(true);
  assert.ok(els['touch-aim'].classList.contains('active'));
  controls.reset();
  assert.ok(!els['touch-aim'].classList.contains('active'));
});

test('taps: jump/reload/dash/shove/pause, use gated on show, upgrade gated on show', () => {
  const h = createHarness();
  const { controls, els, log } = h;
  controls.setEnabled(true);

  for (const [id, action] of [
    ['touch-jump', 'jump'],
    ['touch-reload', 'reload'],
    ['touch-dash', 'dash'],
    ['touch-shove', 'shove'],
    ['touch-pause', 'pause'],
  ]) {
    h.down(els[id], 10);
    assert.equal(log.taps.at(-1), action);
    assert.ok(els[id].classList.contains('active'));
    h.up(10);
    assert.ok(!els[id].classList.contains('active'));
  }

  // touch-use ignores presses until .show is present.
  h.down(els['touch-use'], 11);
  assert.ok(!log.taps.includes('use'));
  h.up(11);

  controls.setUse('ENTER');
  assert.equal(els['touch-use'].textContent, 'ENTER');
  assert.ok(els['touch-use'].classList.contains('show'));
  assert.equal(els['touch-use'].getAttribute('aria-hidden'), 'false');
  h.down(els['touch-use'], 12);
  assert.equal(log.taps.at(-1), 'use');
  h.up(12);

  controls.setUse(null);
  assert.ok(!els['touch-use'].classList.contains('show'));
  assert.equal(els['touch-use'].getAttribute('aria-hidden'), 'true');
  h.down(els['touch-use'], 13);
  assert.equal(log.taps.at(-1), 'use'); // still only the one from when shown
  h.up(13);

  // Upgrade chip is likewise gated on .show.
  h.down(els['upgrade-chip'], 14);
  assert.ok(!log.taps.includes('upgrade'));
  h.up(14);
  els['upgrade-chip'].classList.add('show');
  h.down(els['upgrade-chip'], 15);
  assert.equal(log.taps.at(-1), 'upgrade');
  h.up(15);
});

test('weapon slots: selection, active/aria, ammo/reload text, cooldown CSS vars', () => {
  const h = createHarness();
  const { controls, weapons, els } = h;
  controls.setEnabled(true);

  h.down(weapons.rail.btn, 20);
  assert.deepEqual(h.log.weapons, ['rail']);

  controls.setWeaponActive('rail');
  assert.ok(weapons.rail.btn.classList.contains('active'));
  assert.equal(weapons.rail.btn.getAttribute('aria-pressed'), 'true');
  assert.ok(!weapons.pulse.btn.classList.contains('active'));
  assert.equal(weapons.pulse.btn.getAttribute('aria-pressed'), 'false');

  controls.setWeaponActive('pulse');
  assert.ok(weapons.pulse.btn.classList.contains('active'));
  assert.equal(weapons.pulse.btn.getAttribute('aria-pressed'), 'true');
  assert.ok(!weapons.rail.btn.classList.contains('active'));
  assert.equal(weapons.rail.btn.getAttribute('aria-pressed'), 'false');

  controls.setWeaponAmmo('pulse', 12, 32, false);
  assert.equal(weapons.pulse.ammo.textContent, '12/32');
  assert.ok(!weapons.pulse.btn.classList.contains('reloading'));

  controls.setWeaponAmmo('pulse', 12, 32, true);
  assert.equal(weapons.pulse.ammo.textContent, 'RLD');
  assert.ok(weapons.pulse.btn.classList.contains('reloading'));

  controls.setWeaponAmmo('pulse', 12, 32, false);
  assert.equal(weapons.pulse.ammo.textContent, '12/32');
  assert.ok(!weapons.pulse.btn.classList.contains('reloading'));

  controls.setCooldowns(0.5, true, 0.25);
  assert.equal(els['touch-dash'].style.getPropertyValue('--cd'), '0.5');
  assert.ok(els['touch-dash'].classList.contains('cooling'));
  assert.equal(els['touch-reload'].style.getPropertyValue('--cd'), '0.25');
  assert.ok(els['touch-reload'].classList.contains('reloading'));

  controls.setCooldowns(1, false, 1);
  assert.equal(els['touch-dash'].style.getPropertyValue('--cd'), '1');
  assert.ok(!els['touch-dash'].classList.contains('cooling'));
  assert.equal(els['touch-reload'].style.getPropertyValue('--cd'), '1');
  assert.ok(!els['touch-reload'].classList.contains('reloading'));
});

test('fourth weapon slot selects wakizashi and melee disables aim/reload', () => {
  const h = createHarness();
  const { controls, weapons, els } = h;
  controls.setEnabled(true);

  h.down(weapons.wakizashi.btn, 21);
  h.up(21);
  assert.deepEqual(h.log.weapons, ['wakizashi']);

  controls.setWeaponActive('wakizashi');
  assert.ok(weapons.wakizashi.btn.classList.contains('active'));
  assert.equal(weapons.wakizashi.btn.getAttribute('aria-pressed'), 'true');
  assert.equal(weapons.pulse.btn.getAttribute('aria-pressed'), 'false');

  controls.setWeaponAmmo('wakizashi', -1, 0, false);
  assert.equal(weapons.wakizashi.ammo.textContent, '∞');

  controls.setMelee(true);
  assert.ok(els['touch-reload'].classList.contains('disabled'));
  assert.ok(els['touch-aim'].classList.contains('disabled'));
  assert.equal(els['touch-reload'].getAttribute('aria-disabled'), 'true');
  assert.equal(els['touch-aim'].getAttribute('aria-disabled'), 'true');

  // Disabled buttons are inert on touch.
  const beforeTaps = h.log.taps.length;
  h.down(els['touch-reload'], 22, 10, 10);
  h.up(22);
  assert.equal(h.log.taps.length, beforeTaps);

  controls.setMelee(false);
  assert.ok(!els['touch-reload'].classList.contains('disabled'));
  assert.ok(!els['touch-aim'].classList.contains('disabled'));
});

test('onTouchActivity fires while disabled; re-enabling synchronously promotes the same pointerdown', () => {
  const h = createHarness();
  const { controls, els, canvas, log } = h;

  // Disabled: activity still fires, but look/fire stay off.
  controls.setEnabled(false);
  assert.equal(log.activity, 0);
  h.down(canvas, 30, 200, 200);
  assert.equal(log.activity, 1);
  h.move(30, 240, 210);
  assert.equal(log.looks.length, 0);
  h.up(30);

  h.down(els['touch-fire-right'], 31);
  assert.equal(log.activity, 2);
  assert.equal(log.firePress, 0);
  assert.ok(!els['touch-fire-right'].classList.contains('active'));
  h.up(31);

  // Hybrid promotion: enabling inside onTouchActivity lets this very pointerdown start look.
  controls.setEnabled(false);
  h.setActivityHandler(() => {
    log.activity++;
    controls.setEnabled(true);
  });
  h.down(canvas, 32, 200, 200);
  assert.equal(log.activity, 3);
  h.move(32, 230, 210);
  assert.deepEqual(log.looks, [[30, 10]]);
  controls.reset();

  // Same promotion contract for fire.
  controls.setEnabled(false);
  h.down(els['touch-fire-left'], 33);
  assert.equal(log.activity, 4);
  assert.ok(els['touch-fire-left'].classList.contains('active'));
  assert.equal(log.firePress, 1);
  h.up(33);
  assert.ok(!els['touch-fire-left'].classList.contains('active'));
  assert.equal(log.fireReleases.at(-1), 0);
});

test('element cycle and element move buttons tap once and clear active on release', () => {
  const h = createHarness();
  const { controls, els, log } = h;
  controls.setEnabled(true);

  h.down(els['touch-element'], 40);
  assert.equal(log.elementCycles, 1);
  assert.ok(els['touch-element'].classList.contains('active'));
  h.up(40);
  assert.ok(!els['touch-element'].classList.contains('active'));

  h.down(els['touch-move'], 41);
  assert.equal(log.elementMoves, 1);
  assert.ok(els['touch-move'].classList.contains('active'));
  h.up(41);
  assert.ok(!els['touch-move'].classList.contains('active'));

  // Disabled: no callbacks, but activity still fires.
  controls.setEnabled(false);
  const beforeActivity = log.activity;
  h.down(els['touch-element'], 42);
  h.down(els['touch-move'], 43);
  assert.equal(log.activity, beforeActivity + 2);
  assert.equal(log.elementCycles, 1);
  assert.equal(log.elementMoves, 1);
  h.up(42);
  h.up(43);
});

test('power button: down/up, cancel, reset, disable and missing double-fire', () => {
  const h = createHarness();
  const { controls, win, els, log } = h;
  controls.setEnabled(true);

  h.down(els['touch-power'], 50);
  assert.equal(log.powerDown, 1);
  assert.equal(log.powerUp, 0);
  assert.ok(els['touch-power'].classList.contains('active'));
  h.up(50);
  assert.equal(log.powerUp, 1);
  assert.equal(log.powerCancel, 0);
  assert.ok(!els['touch-power'].classList.contains('active'));

  // A late lostpointercapture after pointerup must not fire up or cancel again.
  win.dispatchEvent(pointerEvent('lostpointercapture', { pointerId: 50 }));
  assert.equal(log.powerUp, 1);
  assert.equal(log.powerCancel, 0);

  // pointercancel while held cancels instead of casting.
  h.down(els['touch-power'], 51);
  assert.equal(log.powerDown, 2);
  win.dispatchEvent(pointerEvent('pointercancel', { pointerId: 51 }));
  assert.equal(log.powerUp, 1);
  assert.equal(log.powerCancel, 1);
  assert.ok(!els['touch-power'].classList.contains('active'));

  // reset() while held cancels.
  h.down(els['touch-power'], 52);
  controls.reset();
  assert.equal(log.powerUp, 1);
  assert.equal(log.powerCancel, 2);
  assert.ok(!els['touch-power'].classList.contains('active'));

  // Disabling while held cancels.
  h.down(els['touch-power'], 53);
  controls.setEnabled(false);
  assert.equal(log.powerUp, 1);
  assert.equal(log.powerCancel, 3);
  h.up(53);
  assert.equal(log.powerUp, 1);
  assert.equal(log.powerCancel, 3);

  // Disabled presses do not start a hold.
  h.down(els['touch-power'], 54);
  assert.equal(log.powerDown, 4);
  h.up(54);
  assert.equal(log.powerUp, 1);
});

test('power hold coexists with look, stick, fire and element pointers', () => {
  const h = createHarness();
  const { controls, els, canvas, log } = h;
  controls.setEnabled(true);

  h.down(els['touch-power'], 60);
  h.down(els['touch-fire-right'], 61);
  h.down(els['touch-stick-zone'], 62, 100, 300);
  h.down(canvas, 63, 300, 200);
  h.down(els['touch-element'], 64);

  assert.equal(log.powerDown, 1);
  assert.equal(log.firePress, 1);
  assert.equal(log.elementCycles, 1);

  h.move(62, 100, 260);
  assert.ok(h.log.moves.at(-1)[1] > 0.5);
  h.move(63, 320, 210);
  assert.deepEqual(log.looks.at(-1), [20, 10]);

  h.up(61);
  assert.equal(log.fireReleases.at(-1), 0);
  h.up(64);
  assert.ok(!els['touch-element'].classList.contains('active'));
  assert.ok(els['touch-power'].classList.contains('active'));
  assert.equal(log.powerUp, 0);

  h.up(60);
  assert.equal(log.powerUp, 1);
  assert.equal(log.powerCancel, 0);
  assert.ok(!els['touch-power'].classList.contains('active'));

  h.up(62);
  h.up(63);
  assert.deepEqual(log.moves.at(-1), [0, 0]);
});
