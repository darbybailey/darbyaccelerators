// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { indexAsOf } from './asof-index.mjs';

const low = Number.MIN_SAFE_INTEGER;
const high = Number.MAX_SAFE_INTEGER;

function compare(events, available, windows) {
  const idx = indexAsOf(events, available);
  const expected = [];
  for (const [start, end, cutoff] of windows) {
    const candidates = [];
    for (let i = 0; i < events.length; i++) {
      if (start <= events[i] && events[i] <= end) candidates.push(i);
    }
    const hits = candidates.filter(i => available[i] <= cutoff)
      .sort((a, b) => events[a] - events[b] || a - b);
    const releases = candidates.map(i => available[i]).sort((a, b) => a - b);
    expected.push(hits.length);
    assert.equal(idx.count(start, end, cutoff), hits.length);
    assert.deepEqual(idx.positions(start, end, cutoff), hits);
    const ranks = [0, Math.floor(releases.length / 2), Math.max(0, releases.length - 1), releases.length];
    for (const k of ranks) {
      const time = idx.availableAt(start, end, k);
      assert.equal(time, releases[k] ?? null);
      if (time !== null) {
        assert.ok(idx.count(start, end, time) > k);
        if (time > low) assert.ok(idx.count(start, end, time - 1) <= k);
      }
    }
  }
  assert.deepEqual(idx.counts(windows), Uint32Array.from(expected));
}

test('an event window and a visibility cutoff answer different questions', () => {
  const idx = indexAsOf([20, 10, 10, 20, 30], [25, 10, 19, 25, 12]);
  assert.equal(idx.count(10, 20, 18), 1);
  assert.equal(idx.count(10, 20, 19), 2);
  assert.deepEqual(idx.positions(10, 20, 25), [1, 2, 0, 3]);
  assert.deepEqual(idx.positions(30, 30, 12), [4]); // announced before the event
  assert.equal(idx.availableAt(10, 20, 2), 25);
  assert.equal(idx.availableAt(10, 20, 3), 25);
  assert.equal(idx.availableAt(10, 20, 4), null);
});

test('empty snapshots, all ties and monotone availability', () => {
  const windows = [[low, high, high], [-1, 1, 0], [0, 0, 1], [1, 1, 1], [5, 7, -1]];
  compare([], [], windows);
  compare([0], [0], windows);
  compare([0, 0, 0], [1, 1, 1], windows);
  compare([2, 1, 0, 0], [5, 4, -2, 2], windows);
  const same = [0, 1, 1, 3];
  const idx = indexAsOf(same, same);
  assert.equal(idx.bytes, 8 * same.length);
  assert.equal(idx.availableAt(0, 2, 1), 1);
});

test('inclusive boundaries across the full safe integer domain', () => {
  const events = [low, low + 1, -1, 0, 1, high - 1, high, high];
  const available = [high, 0, high - 1, low, -1, low + 1, 1, low];
  const windows = [];
  for (const a of events) for (const b of events) if (a <= b) {
    for (const t of available) windows.push([a, b, t]);
  }
  compare(events, available, windows);
});

test('stable snapshots, fresh outputs and single-use iterators', () => {
  const events = new Float64Array([4, 1, 4, 2]);
  const available = [1, 5, 4, 1];
  const idx = indexAsOf(events, available.values());
  events.fill(999);
  available.fill(999);
  idx.positions(1, 4, 4).reverse();
  assert.deepEqual(idx.positions(1, 4, 4), [3, 0, 2]);
  assert.ok(Object.isFrozen(idx));
  function* queries() {
    const row = new Int32Array([1, 4, 1]);
    yield row;
    row[2] = 5;
    yield row;
  }
  const batch = idx.counts(queries());
  assert.deepEqual(batch, new Uint32Array([2, 4]));
  batch[1] = 0;
  assert.equal(idx.count(1, 4, 5), 4);
  const same = [3, 1, 2].values();
  assert.deepEqual(indexAsOf(same, same).positions(0, 3, 3), [1, 2, 0]);
});

test('reject invalid timestamps, inputs, windows and ranks', () => {
  const idx = indexAsOf([], []);
  for (const x of [undefined, null, NaN, 3.14, Infinity, -Infinity, 1n, '1', low - 1, high + 1, false]) {
    assert.throws(() => indexAsOf([x], [1]), TypeError);
    assert.throws(() => indexAsOf([1], [x]), TypeError);
    assert.throws(() => idx.count(x, high, 0), TypeError);
    assert.throws(() => idx.positions(low, x, 0), TypeError);
    assert.throws(() => idx.count(low, high, x), TypeError);
    assert.throws(() => idx.availableAt(0, 0, x), RangeError);
  }
  assert.throws(() => indexAsOf([1], []), RangeError);
  assert.throws(() => indexAsOf(1, 2), TypeError);
  assert.throws(() => indexAsOf({}, {}), TypeError);
  assert.throws(() => indexAsOf('12', '34'), TypeError);
  assert.throws(() => indexAsOf(Array(1), [0]), TypeError);
  assert.throws(() => idx.count(2, 1, 3), RangeError);
  assert.throws(() => idx.availableAt(0, 1, -1), RangeError);
  for (const windows of [1, null, '', [[0, 1]], [[0, 1, 2, 3]], [[0, 1, NaN]], [{}]]) {
    assert.throws(() => idx.counts(windows), TypeError);
  }
});

test('seeded differential checks through rank word boundaries and repeated timestamps', () => {
  let seed = 6741;
  const random = n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(n * (seed / 2 ** 32));
  };
  for (const n of [0, 1, 2, 7, 31, 32, 33, 63, 64, 65, 127, 128, 129, 257, 1024]) {
    const events = Array.from({length: n}, () => random(27) - 13);
    const available = Array.from({length: n}, () => random(45) - 22);
    const windows = Array.from({length: 120}, () => {
      const a = random(35) - 17, b = random(35) - 17;
      return [Math.min(a, b), Math.max(a, b), random(53) - 26];
    });
    compare(events, available, windows);
  }
});

test('packed ranks across 8-bit and 16-bit code transitions', () => {
  for (const n of [255, 256, 257, 65535, 65536, 65537]) {
    const events = Int32Array.from({length: n}, (_, i) => i);
    const available = Int32Array.from({length: n}, (_, i) => n - i);
    const idx = indexAsOf(events, available);
    const width = n <= 256 ? 1 : n <= 65536 ? 2 : 4;
    const matrixBytes = 8 * (Math.ceil(n / 32) + 1) * Math.ceil(Math.log2(n));
    assert.equal(idx.bytes, (16 + width) * n + matrixBytes);
    assert.equal(idx.count(0, n - 1, n - 1), n - 1);
    assert.equal(idx.availableAt(0, n - 1, n - 1), n);
    assert.equal(idx.availableAt(11, n - 2, 0), 2);
    assert.deepEqual(idx.positions(0, n - 1, 2), [n - 2, n - 1]);
  }
});
