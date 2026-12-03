import assert from 'node:assert/strict';
import test from 'node:test';
import { AudioOutput } from '../web/editor/audio-output.ts';

// Node has no audio device. Capture the buffers and deadlines handed to Web Audio.
function captureAudio(t, resume = async () => {}) {
  const contexts = [];
  const original = globalThis.AudioContext;
  globalThis.AudioContext = class {
    currentTime = 1;
    state = 'suspended';
    destination = {};
    sources = [];
    constantSources = [];
    constructor() { contexts.push(this); }
    async resume() { await resume(this); if (this.state !== 'closed') this.state = 'running'; }
    async close() { this.state = 'closed'; }
    createBiquadFilter() { return { frequency: {}, connect() {}, disconnect() {} }; }
    createBuffer(channels, length, sampleRate) {
      assert.equal(channels, 1);
      const data = new Float32Array(length);
      return { data, duration: length / sampleRate, sampleRate, getChannelData: () => data };
    }
    createBufferSource() {
      const source = { connect() {}, disconnect() {}, start(time) { this.time = time; }, stop() { this.stopped = true; } };
      this.sources.push(source);
      return source;
    }
    createConstantSource() {
      const source = {
        offset: { events: [], setValueAtTime(value, time) { this.events.push({ value, time }); } },
        connect() {}, disconnect() { this.disconnected = true; },
        start(time) { this.startTime = time; }, stop() { this.stopped = true; },
      };
      this.constantSources.push(source);
      return source;
    }
  };
  t.after(() => {
    if (original) globalThis.AudioContext = original;
    else delete globalThis.AudioContext;
  });
  return contexts;
}

test('speaker reproduces ordered unsigned samples at 48 kHz with contiguous buffers', async t => {
  const contexts = captureAudio(t);
  const output = new AudioOutput();
  output.play(Uint8Array.of(255));
  assert.equal(contexts.length, 0);
  await output.enable();
  const [context] = contexts;
  const rest = new Uint8Array(1024).fill(255);
  output.play(Uint8Array.of(0, 64, 128, 192));
  output.play(rest);
  output.play(rest);
  const [first, second] = context.sources;
  assert.equal(first.buffer.sampleRate, 48000);
  const signal = first.buffer.data;
  assert.equal(signal[2], 0);
  assert.ok(signal[0] < signal[1] && signal[1] < 0 && signal[3] > 0 && signal[3] < signal[4]);
  assert.ok(Math.max(-signal[0], signal[4]) <= 0.25);
  assert.equal(signal.length, 1028);
  assert.equal(second.time, first.time + 1028 / 48000);
  output.disable();
});

test('clearing sound cancels pending bytes and scheduled sources while retaining playback', async t => {
  const contexts = captureAudio(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const output = new AudioOutput();
  await output.enable();
  const [context] = contexts;
  output.play(new Uint8Array(1024));
  output.play(Uint8Array.of(255));
  output.clear();
  t.mock.timers.tick(100);
  assert.ok(context.sources.every(source => source.stopped));
  output.play(Uint8Array.of(128, 192));
  t.mock.timers.tick(100);
  const last = context.sources.at(-1);
  assert.ok(!last.stopped && last.buffer.data.length === 2 && last.buffer.data[0] === 0);
  output.disable();
  output.play(new Uint8Array(1024));
  assert.equal(context.state, 'closed');
  assert.ok(context.sources.every(source => source.stopped));
});

test('a simulation burst cannot queue seconds of stale audio or unbounded sources', async t => {
  const contexts = captureAudio(t);
  const output = new AudioOutput();
  await output.enable();
  const [context] = contexts;
  const oversized = new Uint8Array(48000);
  for (let burst = 0; burst < 100; burst++) output.play(oversized);
  const last = context.sources.at(-1);
  assert.ok(last.time + last.buffer.duration <= context.currentTime + 0.25);
  assert.ok(context.sources.length < 32);
  output.disable();
});

test('a late audio permission result cannot replace a newer speaker session', async t => {
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  const contexts = captureAudio(t, ctx => ctx === contexts[0] ? delayed : undefined);
  const output = new AudioOutput();
  const first = output.enable();
  output.disable();
  await output.enable();
  release();
  await first;
  output.play(new Uint8Array(1024));
  assert.equal(contexts[0].state, 'closed');
  assert.equal(contexts[0].sources.length, 0);
  assert.equal(contexts[1].sources.length, 1);
  output.disable();
});

test('regular playback times every level change against the selected edge rate across batches', async t => {
  const contexts = captureAudio(t);
  const output = new AudioOutput();
  await output.enable();
  const [context] = contexts;
  const rate = 4096;
  const levels = Uint8Array.from({ length: rate }, (_, i) => i & 64 ? 255 : 0);
  for (let i = 0; i < levels.length; i += 63) {
    context.currentTime = 1 + i / rate;
    output.playEdges(levels.subarray(i, i + 63), rate);
  }
  assert.equal(context.constantSources.length, 1);
  const { events } = context.constantSources[0].offset;
  assert.equal(events.length, 64);
  for (const [i, event] of events.entries()) {
    assert.equal(Math.sign(event.value), i % 2 ? 1 : -1);
    assert.ok(Math.abs(event.time - events[0].time - i * 64 / rate) < 1e-9);
  }
  output.disable();
});

test('one-Hz playback holds levels until the next change and releases the source on pause or mute', async t => {
  const contexts = captureAudio(t);
  const output = new AudioOutput();
  output.playEdges(Uint8Array.of(255), 1);
  assert.equal(contexts.length, 0);
  await output.enable();
  const [context] = contexts;
  for (const [i, level] of [255, 255, 0].entries()) {
    context.currentTime = 1 + i;
    output.playEdges(Uint8Array.of(level), 1);
  }
  const [source] = context.constantSources;
  assert.ok(!source.stopped);
  const [high, low] = source.offset.events;
  assert.equal(source.offset.events.length, 2);
  assert.ok(high.value > 0 && low.value < 0);
  assert.equal(low.time - high.time, 2);
  output.clear();
  assert.ok(source.stopped && source.disconnected);
  output.playEdges(Uint8Array.of(128), 4096);
  const second = context.constantSources[1];
  assert.equal(second.offset.events[0].value, 0);
  assert.ok(second.offset.events[0].time < context.currentTime + 0.13);
  output.disable();
  assert.ok(second.stopped && second.disconnected);
});

test('regular playback bounds future transitions and resumes from the audio clock after a stall', async t => {
  const contexts = captureAudio(t);
  const output = new AudioOutput();
  await output.enable();
  const [context] = contexts;
  const levels = Uint8Array.from({ length: 4096 }, (_, i) => i % 2 ? 0 : 255);
  output.playEdges(levels, 4096);
  const { events } = context.constantSources[0].offset;
  assert.ok(events.length > 1 && events.at(-1).time < context.currentTime + 0.13);
  context.currentTime += 10;
  output.playEdges(Uint8Array.of(128), 4096);
  assert.equal(events.at(-1).value, 0);
  assert.ok(events.at(-1).time >= context.currentTime && events.at(-1).time < context.currentTime + 0.13);
  output.disable();
});
