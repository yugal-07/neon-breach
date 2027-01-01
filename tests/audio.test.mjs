import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/load.mjs';

const { AudioEngine } = await loadModule('/src/game/audio.ts');

function fakeParam(initial = 0) {
  return {
    value: initial,
    setValueAtTime(v) {
      this.value = v;
    },
    linearRampToValueAtTime(v) {
      this.value = v;
    },
    exponentialRampToValueAtTime(v) {
      this.value = v;
    },
    setTargetAtTime(v) {
      this.value = v;
    },
    cancelScheduledValues() {},
  };
}

function node(extra = {}) {
  return {
    connect() {
      return this;
    },
    disconnect() {},
    ...extra,
  };
}

function makeAudioHarness() {
  const intervals = new Map();
  let nextIntervalId = 1;
  let createdIntervals = 0;

  const fakeWindow = {
    setInterval(fn, ms) {
      const id = nextIntervalId++;
      intervals.set(id, { id, fn, ms });
      createdIntervals++;
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
  };

  const ctxs = [];
  class FakeAudioContext {
    constructor() {
      // A non-paused context in the harness starts running.
      this.state = 'running';
      this.currentTime = 0;
      this.sampleRate = 48000;
      this.destination = node();
      this.resumeCalls = 0;
      this.suspendCalls = 0;
      this.created = { bufferSources: 0, oscillators: 0 };
      this.resume = () => {
        this.resumeCalls++;
        this.state = 'running';
        return Promise.resolve();
      };
      this.suspend = () => {
        this.suspendCalls++;
        this.state = 'suspended';
        return Promise.resolve();
      };
      ctxs.push(this);
    }
    createGain() {
      return node({ gain: fakeParam(1) });
    }
    createDynamicsCompressor() {
      return node({
        threshold: fakeParam(-24),
        knee: fakeParam(30),
        ratio: fakeParam(12),
        attack: fakeParam(0.003),
        release: fakeParam(0.25),
        reduction: 0,
      });
    }
    createBuffer(channels, length, sampleRate) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        getChannelData(channel) {
          return data[channel] ?? data[0];
        },
      };
    }
    createBufferSource() {
      this.created.bufferSources++;
      return node({ buffer: null, loop: false, playbackRate: fakeParam(1), start() {}, stop() {} });
    }
    createBiquadFilter() {
      return node({ type: 'lowpass', frequency: fakeParam(350), Q: fakeParam(1), detune: fakeParam(0) });
    }
    createOscillator() {
      this.created.oscillators++;
      return node({ type: 'sine', frequency: fakeParam(440), detune: fakeParam(0), start() {}, stop() {} });
    }
    createDelay() {
      return node({ delayTime: fakeParam(0) });
    }
    createStereoPanner() {
      return node({ pan: fakeParam(0) });
    }
  }
  fakeWindow.AudioContext = FakeAudioContext;
  globalThis.window = fakeWindow;

  const engine = new AudioEngine();
  return {
    engine,
    ctxs,
    get ctx() {
      return ctxs[0];
    },
    activeTimers: () => intervals.size,
    intervalsCreated: () => createdIntervals,
  };
}

test('first unlock creates the context and startMusic starts exactly one scheduler interval; suspend stops it', () => {
  const h = makeAudioHarness();

  h.engine.unlock();
  assert.equal(h.ctxs.length, 1);
  assert.equal(h.ctx.state, 'running');

  h.engine.startMusic();
  assert.equal(h.activeTimers(), 1);
  assert.equal(h.intervalsCreated(), 1);

  h.engine.startMusic();
  assert.equal(h.activeTimers(), 1);
  assert.equal(h.intervalsCreated(), 1);

  h.engine.suspend();
  assert.equal(h.activeTimers(), 0);
  assert.equal(h.ctx.suspendCalls, 1);
  assert.equal(h.ctx.state, 'suspended');
});

test('while suspended, unlock/uiClick/volume setters/startMusic do not wake context or timer; resume wakes once', () => {
  const h = makeAudioHarness();
  h.engine.unlock();
  h.engine.startMusic();
  h.engine.suspend();
  assert.equal(h.activeTimers(), 0);
  const resumes = h.ctx.resumeCalls;

  h.engine.unlock();
  assert.equal(h.ctx.resumeCalls, resumes);
  assert.equal(h.ctx.state, 'suspended');
  assert.equal(h.activeTimers(), 0);

  h.engine.uiClick();
  assert.equal(h.ctx.resumeCalls, resumes);
  assert.equal(h.ctx.state, 'suspended');
  assert.equal(h.activeTimers(), 0);

  h.engine.setVolume(0.4);
  h.engine.setMusicVolume(0.2);
  h.engine.setSfxVolume(0.5);
  h.engine.toggleMute();
  h.engine.toggleMute();
  assert.equal(h.ctx.resumeCalls, resumes);
  assert.equal(h.ctx.state, 'suspended');
  assert.equal(h.activeTimers(), 0);

  // startMusic() while suspended must wait for resume().
  h.engine.startMusic();
  assert.equal(h.ctx.resumeCalls, resumes);
  assert.equal(h.ctx.state, 'suspended');
  assert.equal(h.activeTimers(), 0);

  h.engine.resume();
  assert.equal(h.ctx.resumeCalls, resumes + 1);
  assert.equal(h.ctx.state, 'running');
  assert.equal(h.activeTimers(), 1);
  assert.equal(h.intervalsCreated(), 2);

  h.engine.resume();
  assert.equal(h.activeTimers(), 1);
  assert.equal(h.intervalsCreated(), 2);
});

test('startMusic called while suspended then resume starts one timer', () => {
  const h = makeAudioHarness();
  h.engine.unlock();
  h.engine.suspend();
  const resumes = h.ctx.resumeCalls;

  h.engine.startMusic();
  assert.equal(h.ctx.resumeCalls, resumes);
  assert.equal(h.ctx.state, 'suspended');
  assert.equal(h.activeTimers(), 0);

  h.engine.resume();
  assert.equal(h.ctx.resumeCalls, resumes + 1);
  assert.equal(h.ctx.state, 'running');
  assert.equal(h.activeTimers(), 1);

  h.engine.resume();
  assert.equal(h.activeTimers(), 1);
  assert.equal(h.intervalsCreated(), 1);
});

test('resume without startMusic resumes the context but starts no timer', () => {
  const h = makeAudioHarness();
  h.engine.unlock();
  h.engine.suspend();
  const resumes = h.ctx.resumeCalls;

  h.engine.resume();
  assert.equal(h.ctx.resumeCalls, resumes + 1);
  assert.equal(h.ctx.state, 'running');
  assert.equal(h.activeTimers(), 0);
});

test('elementAttack synthesizes cues, rate-limits rapid repeats and stays silent while suspended', () => {
  const h = makeAudioHarness();
  h.engine.unlock();
  const nodes = () => h.ctx.created.bufferSources + h.ctx.created.oscillators;

  const before = nodes();
  h.engine.elementAttack('wind', 'heavy', 'impact');
  const afterFirst = nodes();
  assert.ok(afterFirst > before);

  // Same cue inside its min gap is dropped; a different cue still plays.
  h.engine.elementAttack('wind', 'heavy', 'impact');
  assert.equal(nodes(), afterFirst);
  h.engine.elementAttack('fire', 'heavy', 'impact');
  const afterOther = nodes();
  assert.ok(afterOther > afterFirst);

  h.engine.suspend();
  h.engine.elementAttack('earth', 'light', 'impact');
  assert.equal(nodes(), afterOther);
});
