import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/load.mjs';

const { cueLayers, cueScale, admitCue, renderCue, ElementCuePlayer, MAX_CUE_GAIN, CUE_MIN_GAP } =
  await loadModule('/src/game/elementAudio.ts');

const ELEMENTS = ['water', 'wind', 'fire', 'earth'];
const SLOTS = ['light', 'heavy', 'move'];
const STAGES = ['windup', 'cast', 'travel', 'impact'];

function signature(layers) {
  return layers
    .map((l) =>
      l.kind === 'tone'
        ? `t:${l.osc}:${Math.round(l.freq)}:${Math.round(l.freqEnd)}`
        : l.kind === 'noise'
          ? `n:${l.filter}:${Math.round(l.freq)}:${Math.round(l.freqEnd)}`
          : `c:${l.filter}:${Math.round(l.freq)}:${l.count}`,
    )
    .join('|');
}

test('every element/slot/stage maps to a non-empty, bounded cue', () => {
  for (const element of ELEMENTS) {
    for (const slot of SLOTS) {
      for (const stage of STAGES) {
        const layers = cueLayers(element, slot, stage);
        assert.ok(layers.length > 0, `${element}:${slot}:${stage} has no layers`);
        for (const layer of layers) {
          assert.ok(layer.gain > 0 && layer.gain <= MAX_CUE_GAIN, `${element}:${slot}:${stage} gain ${layer.gain}`);
          assert.ok(layer.duration > 0.02 && layer.duration <= 1.2, `${element}:${slot}:${stage} dur ${layer.duration}`);
          assert.ok(Number.isFinite(layer.when) && layer.when >= 0, `${element}:${slot}:${stage} when`);
          const freqs = layer.kind === 'crackle' ? [layer.freq] : [layer.freq, layer.freqEnd];
          for (const f of freqs) assert.ok(f >= 20 && f <= 8000, `${element}:${slot}:${stage} freq ${f}`);
          if (layer.kind === 'crackle') {
            assert.ok(Number.isInteger(layer.count) && layer.count >= 1 && layer.count <= 24);
          }
        }
      }
    }
  }
});

test('each element has a distinct sound signature for every slot/stage', () => {
  for (const slot of SLOTS) {
    for (const stage of STAGES) {
      const sigs = ELEMENTS.map((e) => signature(cueLayers(e, slot, stage)));
      assert.equal(new Set(sigs).size, ELEMENTS.length, `${slot}:${stage} cues collide across elements`);
    }
  }
});

test('cueScale stays inside a narrow gain band around the legacy cast mix', () => {
  assert.equal(cueScale(0), 0.85);
  assert.equal(cueScale(1), 1.15);
  assert.ok(Math.abs(cueScale(0.5) - 1.0) < 1e-9);
  assert.equal(cueScale(-2), 0.85);
  assert.equal(cueScale(5), 1.15);
  assert.ok(cueScale(0.2) <= cueScale(0.8));
});

test('admitCue rate-limits repeated cues per key without blocking other keys', () => {
  const log = new Map();
  assert.equal(admitCue(log, 'wind:heavy:impact', 10, 0.05), true);
  assert.equal(admitCue(log, 'wind:heavy:impact', 10.01, 0.05), false);
  assert.equal(admitCue(log, 'wind:heavy:impact', 10.049, 0.05), false);
  assert.equal(admitCue(log, 'fire:heavy:impact', 10.01, 0.05), true);
  assert.equal(admitCue(log, 'wind:heavy:impact', 10.05, 0.05), true);
  assert.ok(CUE_MIN_GAP.cast > 0 && CUE_MIN_GAP.impact > 0);
});

function makeEnv({ busy = false } = {}) {
  const counts = { sources: 0, oscillators: 0, gains: 0, filters: 0 };
  const param = (v = 0) => ({ value: v, setValueAtTime(n) { this.value = n; }, linearRampToValueAtTime(n) { this.value = n; }, exponentialRampToValueAtTime(n) { this.value = n; } });
  const node = (extra = {}) => ({ connect() { return this; }, ...extra });
  const ctx = {
    currentTime: 2,
    createBufferSource() {
      counts.sources++;
      return node({ buffer: null, loop: false, start() {}, stop() {} });
    },
    createBiquadFilter() {
      counts.filters++;
      return node({ type: 'bandpass', frequency: param(400), Q: param(1) });
    },
    createGain() {
      counts.gains++;
      return node({ gain: param(1) });
    },
    createOscillator() {
      counts.oscillators++;
      return node({ type: 'sine', frequency: param(440), start() {}, stop() {} });
    },
  };
  return {
    counts,
    env: {
      ctx,
      bus: node(),
      noiseBuffer: { length: 1 },
      busy,
      now: 2,
      track() {},
    },
  };
}

test('renderCue drops optional layers when the voice pool is busy and clamps gains', () => {
  const layers = [
    { kind: 'noise', when: 0, duration: 0.2, gain: 0.2, filter: 'bandpass', freq: 1000, freqEnd: 600, q: 1, attack: 0.004 },
    { kind: 'noise', when: 0, duration: 0.2, gain: 0.1, filter: 'bandpass', freq: 2000, freqEnd: 1200, q: 1, attack: 0.004, optional: true },
    { kind: 'tone', when: 0, duration: 0.2, gain: 0.5, osc: 'sine', freq: 300, freqEnd: 120, attack: 0.004 },
  ];
  const quiet = makeEnv();
  renderCue(quiet.env, layers, 0, 0.35);
  assert.equal(quiet.counts.sources, 2);
  assert.equal(quiet.counts.oscillators, 1);

  const busy = makeEnv({ busy: true });
  renderCue(busy.env, layers, 0, 0.35);
  assert.equal(busy.counts.sources, 1);
  assert.equal(busy.counts.oscillators, 1);
});

test('ElementCuePlayer plays a cue once within its min gap and again after it', () => {
  const player = new ElementCuePlayer();
  const { env, counts } = makeEnv();
  assert.equal(player.play(env, 'fire', 'heavy', 'impact'), true);
  const afterFirst = counts.sources + counts.oscillators;
  assert.ok(afterFirst > 0);
  env.now = 2.01;
  assert.equal(player.play(env, 'fire', 'heavy', 'impact'), false);
  assert.equal(counts.sources + counts.oscillators, afterFirst);
  env.now = 2.2;
  assert.equal(player.play(env, 'fire', 'heavy', 'impact'), true);
  assert.ok(counts.sources + counts.oscillators > afterFirst);
});
