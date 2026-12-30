import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/load.mjs';

const { yieldToMain } = await loadModule('/src/game/utils.ts');

test('boot yield resolves even when scheduler.yield never settles', async () => {
  const hadScheduler = Object.prototype.hasOwnProperty.call(globalThis, 'scheduler');
  const previous = globalThis.scheduler;
  try {
    Object.defineProperty(globalThis, 'scheduler', {
      configurable: true,
      value: { yield: () => new Promise(() => {}) },
    });
    const start = performance.now();
    await yieldToMain();
    assert.ok(performance.now() - start < 500, 'boot yield waited for a stalled scheduler');
  } finally {
    if (hadScheduler) Object.defineProperty(globalThis, 'scheduler', { configurable: true, value: previous });
    else delete globalThis.scheduler;
  }
});
