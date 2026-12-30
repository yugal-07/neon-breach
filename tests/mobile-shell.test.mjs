import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDocument, FakeElement, FakeWindow, event } from './helpers/dom.mjs';
import { loadModule } from './helpers/load.mjs';

const { MobileShell } = await loadModule('/src/mobile-shell.ts');

function createHarness({ touch, playing, width, height }) {
  const doc = new FakeDocument();
  const win = new FakeWindow({ width, height });
  const lockCalls = [];
  const orientation = {
    lock(orientationName) {
      lockCalls.push(orientationName);
      return Promise.resolve();
    },
    addEventListener() {},
  };
  const screen = { orientation };
  globalThis.window = win;
  globalThis.document = doc;
  globalThis.screen = screen;
  globalThis.Element = FakeElement;

  const gate = doc.createElement('div', { id: 'rotate-gate' });
  const state = { touch, playing };
  const calls = { pause: 0, layout: 0 };
  const shell = new MobileShell({
    isTouchMode: () => state.touch,
    isPlaying: () => state.playing,
    onPauseRequested: () => {
      calls.pause++;
    },
    onLayoutChange: () => {
      calls.layout++;
    },
  });
  return { doc, win, screen, orientation, gate, state, calls, shell, lockCalls };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

async function noUnhandledRejections(fn) {
  const rejections = [];
  const onRejection = (reason) => rejections.push(reason);
  process.on('unhandledRejection', onRejection);
  try {
    await fn();
    await tick();
    await tick();
  } finally {
    process.off('unhandledRejection', onRejection);
  }
  return rejections;
}

test('desktop: enterPlayShell does not request fullscreen and portrait does not show gate', () => {
  const h = createHarness({ touch: false, playing: true, width: 400, height: 800 });
  let fullscreenCalls = 0;
  h.doc.documentElement.requestFullscreen = () => {
    fullscreenCalls++;
    return Promise.resolve();
  };

  h.shell.enterPlayShell();
  assert.equal(fullscreenCalls, 0);

  h.shell.refresh();
  assert.ok(!h.gate.classList.contains('show'));
  assert.equal(h.gate.getAttribute('aria-hidden'), 'true');
  assert.equal(h.doc.body.dataset.orientation, 'portrait');
  assert.equal(h.calls.pause, 0);
});

test('touch + portrait: gate shows and pauses only once across repeated refreshes', () => {
  const h = createHarness({ touch: true, playing: true, width: 400, height: 800 });

  h.shell.refresh();
  assert.ok(h.gate.classList.contains('show'));
  assert.equal(h.gate.getAttribute('aria-hidden'), 'false');
  assert.equal(h.doc.body.dataset.orientation, 'portrait');
  assert.equal(h.calls.pause, 1);

  h.shell.refresh();
  h.shell.refresh();
  h.shell.refresh();
  assert.equal(h.calls.pause, 1);
  assert.ok(h.gate.classList.contains('show'));
});

test('landscape: gate hides, enterPlayShell requests fullscreen then locks orientation', async () => {
  const h = createHarness({ touch: true, playing: false, width: 800, height: 400 });
  h.shell.refresh();
  assert.ok(!h.gate.classList.contains('show'));
  assert.equal(h.gate.getAttribute('aria-hidden'), 'true');
  assert.equal(h.doc.body.dataset.orientation, 'landscape');

  const fullscreenArgs = [];
  h.doc.documentElement.requestFullscreen = (options) => {
    fullscreenArgs.push(options);
    return Promise.resolve();
  };

  h.shell.enterPlayShell();
  assert.equal(fullscreenArgs.length, 1);
  assert.deepEqual(fullscreenArgs[0], { navigationUI: 'hide' });
  assert.deepEqual(h.lockCalls, []);

  await tick();
  assert.deepEqual(h.lockCalls, ['landscape']);
});

test('enterPlayShell swallows rejected, throwing and absent fullscreen/orientation APIs', async () => {
  const h = createHarness({ touch: true, playing: false, width: 800, height: 400 });

  // Rejected requestFullscreen: no throw, no lock, no unhandled rejection.
  h.doc.documentElement.requestFullscreen = () => Promise.reject(new Error('denied'));
  let rejections = await noUnhandledRejections(() => {
    h.shell.enterPlayShell();
  });
  assert.equal(rejections.length, 0);
  assert.deepEqual(h.lockCalls, []);

  // Synchronously throwing requestFullscreen: swallowed.
  h.doc.documentElement.requestFullscreen = () => {
    throw new Error('refused');
  };
  assert.doesNotThrow(() => h.shell.enterPlayShell());
  assert.deepEqual(h.lockCalls, []);

  // Absent fullscreen APIs: locks directly; no throw.
  delete h.doc.documentElement.requestFullscreen;
  delete h.doc.documentElement.webkitRequestFullscreen;
  h.shell.enterPlayShell();
  assert.deepEqual(h.lockCalls, ['landscape']);

  // Rejected orientation lock: swallowed, no unhandled rejection.
  const originalLock = h.orientation.lock;
  h.orientation.lock = () => Promise.reject(new Error('lock denied'));
  rejections = await noUnhandledRejections(() => {
    h.shell.enterPlayShell();
  });
  assert.equal(rejections.length, 0);
  h.orientation.lock = originalLock;

  // Absent orientation API entirely: still no throw.
  h.screen.orientation = undefined;
  assert.doesNotThrow(() => h.shell.enterPlayShell());
});

test('fullscreenchange: losing fullscreen while touch + playing pauses; entering does not', () => {
  const h = createHarness({ touch: true, playing: true, width: 800, height: 400 });
  h.shell.refresh();
  assert.equal(h.calls.pause, 0);

  h.doc.fullscreenElement = null;
  h.doc.dispatchEvent(event('fullscreenchange'));
  assert.equal(h.calls.pause, 1);

  // Entering fullscreen does not pause.
  h.doc.fullscreenElement = h.doc.documentElement;
  h.doc.dispatchEvent(event('fullscreenchange'));
  assert.equal(h.calls.pause, 1);

  // Losing fullscreen when not playing does not pause.
  h.state.playing = false;
  h.doc.fullscreenElement = null;
  h.doc.dispatchEvent(event('fullscreenchange'));
  assert.equal(h.calls.pause, 1);
});
