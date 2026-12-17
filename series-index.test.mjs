import assert from 'node:assert/strict';
import test from 'node:test';
import { indexSeries } from './series-index.mjs';

const LIMIT = Number.MAX_SAFE_INTEGER;

// Independent, exact specification. Group by the mathematical bin number,
// then find extrema by direct scan over each occupied group.
function reference(x, y, start, end, pixels) {
  const bins = new Map();
  const rows = [];
  const width = BigInt(end) - BigInt(start) + 1n;
  for (let i = 0; i < x.length; i++) {
    if (x[i] < start || x[i] > end) continue;
    rows.push(i);
    const k = (BigInt(x[i]) - BigInt(start)) * BigInt(pixels) / width;
    if (!bins.has(k)) bins.set(k, []);
    bins.get(k).push(i);
  }
  function pick(group) {
    if (!group.length) return null;
    const min = group.reduce((a, b) => y[a] <= y[b] ? a : b);
    const max = group.reduce((a, b) => y[a] >= y[b] ? a : b);
    return {min, max};
  }
  const positions = [];
  for (const group of bins.values()) {
    const {min, max} = pick(group);
    positions.push(...new Set([min, max].sort((a, b) => a - b)));
  }
  return { range: pick(rows), positions: Uint32Array.from(positions) };
}

function compare(index, x, y, start, end, pixels) {
  const want = reference(x, y, start, end, pixels);
  assert.deepEqual(index.range(start, end), want.range);
  const got = index.envelope(start, end, pixels);
  assert.deepEqual(got, want.positions);
  assert.ok(got.length <= 2 * pixels);
}

test('chronological positions preserve a brief spike, an early peak and a later trough', () => {
  const x = [0, 1, 2, 3, 4, 5, 6, 7];
  const y = [2, 99, -5, 2, 3, -8, 4, 3];
  const idx = indexSeries(x, y);
  assert.deepEqual(idx.range(0, 7), {min: 5, max: 1});
  assert.deepEqual([...idx.envelope(0, 7, 2)], [1, 2, 5, 6]);
  assert.deepEqual([...idx.envelope(0, 7, 1)], [1, 5]);
  assert.deepEqual([...idx.envelope(0, 7, 8)], x);
  assert.deepEqual([...idx.envelope(2, 2, 1)], [2]);
  assert.deepEqual([...idx.envelope(3, 6, 4)], [3, 4, 5, 6]);
});

test('earliest equal extrema win across block edges, repeated timestamps and signed zero', () => {
  const x = new Int32Array(513).fill(7);
  const y = new Float64Array(x.length).fill(-0);
  y[2] = +0;
  const flat = indexSeries(x, y);
  assert.deepEqual([...flat.envelope(7, 7, 1000)], [0]);
  for (const i of [11, 36, 100, 500]) y[i] = Number.MAX_VALUE;
  for (const i of [45, 109, 501, 512]) y[i] = -Number.MAX_VALUE;
  const idx = indexSeries(x, y);
  assert.deepEqual(idx.range(7, 7), {min: 45, max: 11});
  assert.deepEqual([...idx.envelope(-LIMIT, LIMIT, 2)], [11, 45]);
  assert.equal(idx.range(8, 9), null);
});

test('non-dense viewports, one timestamp and empty inputs produce no phantom samples', () => {
  for (const [x, y] of [[[], []], [[1], [2]], [[-2, -2, 90], [4, 1, 1]]]) {
    const idx = indexSeries(x, y);
    for (const [a,b] of [[-2,90],[1,1],[9,20],[-20,-10],[92,100],[-LIMIT,LIMIT]]) {
      for (const w of [1, 2, 100, 1048576]) compare(idx, x, y, a, b, w);
    }
  }
});

test('input snapshots and detached results', () => {
  const x = new Int32Array([1, 3, 5, 7]);
  const y = new Float32Array([8, 9, 10, 6]);
  const idx = indexSeries(x, y);
  assert.equal(idx.size, 4);
  assert.ok(Object.isFrozen(idx));
  x.fill(-1);
  y.fill(0);
  idx.envelope(1, 7, 1).fill(42);
  idx.range(1, 7).min = 42;
  assert.deepEqual([...idx.envelope(1, 7, 1)], [2, 3]);
  assert.deepEqual(idx.range(1, 7), {min: 3, max: 2});
});

test('reject malformed columns, out-of-order timestamps, invalid values and unsafe parameters', () => {
  for (const a of [42, {}, '12', null, new DataView(new ArrayBuffer(8)), new Set([1])]) {
    assert.throws(() => indexSeries(a, []), TypeError);
    assert.throws(() => indexSeries([], a), TypeError);
  }
  assert.throws(() => indexSeries([1], []), RangeError);
  assert.throws(() => indexSeries([3, 2], [0, 1]), RangeError);
  assert.throws(() => indexSeries(Array(3), [1, 2, 3]), TypeError);
  const idx = indexSeries([], []);
  for (const bad of [null, undefined, true, '0', NaN, Infinity, -Infinity, 2n]) {
    assert.throws(() => indexSeries([1], [bad]), TypeError);
  }
  for (const bad of [null, NaN, '1', true, 0.1, LIMIT + 1, -Infinity, 1n]) {
    assert.throws(() => indexSeries([bad], [0]), TypeError);
    assert.throws(() => idx.range(bad, 5), TypeError);
    assert.throws(() => idx.envelope(0, bad, 1), TypeError);
  }
  assert.throws(() => idx.range(3, 1), RangeError);
  assert.throws(() => idx.envelope(3, 1, 10), RangeError);
  for (const w of [0, -1, 1048577, 2 ** 32]) assert.throws(() => idx.envelope(1, 3, w), RangeError);
  for (const w of [undefined, NaN, '3', 1.5]) assert.throws(() => idx.envelope(1, 3, w), TypeError);
});

test('all subwindows on regular and duplicate timestamps across multiple non-power-of-two blocks', () => {
  for (const x of [
    Array.from({length: 81}, (_, i) => i - 40),
    Array.from({length: 81}, (_, i) => Math.floor(i / 3) - 13)
  ]) {
    const y = x.map((t, i) => ((i * i) % 11) - 5);
    const idx = indexSeries(x, y);
    for (let a = x[0] - 1; a <= x.at(-1) + 1; a++) {
      for (let b = a; b <= x.at(-1) + 1; b++) {
        for (const w of [1, 2, 7, 31]) compare(idx, x, y, a, b, w);
      }
    }
  }
});

test('integer bin boundaries agree with an exact oracle at both timestamp extremes', () => {
  for (const [a,b] of [[-LIMIT, LIMIT], [-LIMIT, -1], [1, LIMIT], [LIMIT-601, LIMIT],
                         [-LIMIT, -LIMIT+601], [-5, LIMIT], [-LIMIT, 8], [0, 2 ** 52 - 2]]) {
    for (const w of [1, 2, 3, 7, 16, 43, 1048576]) {
      const stride = Math.max(1, Math.floor(w / 23));
      const x = [a, b];
      for (let j = 1; j < w; j += stride) {
        const width = BigInt(b) - BigInt(a) + 1n;
        const threshold = BigInt(a) + (BigInt(j) * width + BigInt(w - 1)) / BigInt(w);
        for (const delta of [-1n, 0n, 1n]) {
          const t = Number(threshold + delta);
          if (Number.isSafeInteger(t)) x.push(t, t, t);
        }
      }
      x.sort((p, q) => p - q);
      const y = x.map((_, i) => (i * 13) % 17);
      compare(indexSeries(x, y), x, y, a, b, w);
    }
  }
});

test('seeded differential checks with partial blocks, sparse gaps and narrow viewport scans', () => {
  let seed = 1949;
  const rand = n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % n;
  };
  for (const n of [15, 16, 17, 31, 32, 63, 64, 65, 124, 255, 1024, 1025, 4083]) {
    let t = -10000;
    const x = Array.from({length: n}, () => t += rand(12) === 0 ? 2001 : rand(5));
    const y = x.map(() => rand(19) - 9);
    const idx = indexSeries(x, y);
    for (let j=0; j<100; j++) {
      const a = x[rand(n)] - rand(7), b = x[rand(n)] + rand(7);
      compare(idx, x, y, Math.min(a, b), Math.max(a, b), [1, 3, 11, 32, 251, 2048][j % 6]);
    }
  }
});

test('deep tree ranges and regular strides near safe-integer boundaries', () => {
  const length = 8193;
  const y = Float64Array.from({length}, (_, i) => (i * 2233) % 2381);
  for (const step of [1, 139, Math.floor(LIMIT / length)]) {
    const x = Float64Array.from({length}, (_, i) => LIMIT - (length - i - 1) * step);
    const idx = indexSeries(x, y);
    for (const [a,b] of [[x[0], LIMIT], [x[1] + 1, x[8189] - 1], [x[50], x[6123]]]) {
      for (const w of [1, 7, 64, 127, 128, 139, 4093]) compare(idx, x, y, a, b, w);
    }
  }
});
