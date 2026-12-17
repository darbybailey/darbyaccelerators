// Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {packLengths, verifyPacking} from './pack.mjs';

// Straightforward independent baseline. Scan every open bin for every item.
function reference(lengths, capacity) {
  const rows = Array.from(lengths, (length, row) => ({length, row}))
    .sort((a, b) => b.length - a.length || a.row - b.row);
  const used = [], bins = [];
  for (const {length, row} of rows) {
    let best = -1, waste = Infinity;
    for (let i = 0; i < used.length; i++) {
      const gap = capacity - used[i] - length;
      if (gap >= 0 && gap < waste) {
        best = i;
        waste = gap;
      }
    }
    if (best < 0) {
      best = bins.length;
      bins.push([]);
      used.push(0);
    }
    bins[best].push(row);
    used[best] += length;
  }
  return {used, bins};
}

function check(lengths, capacity) {
  const result = packLengths(lengths, capacity);
  const {bins, used} = reference(lengths, capacity);
  assert.deepEqual(result.bins, bins);
  assert.deepEqual(result.used, used);
  assert.equal(verifyPacking(lengths, capacity, result), true);
  return result;
}

test('window assignments, global ties and JSON round trip', () => {
  const lengths = new Uint16Array([6, 4, 5, 5]);
  const plan = check(lengths, 10);
  assert.deepEqual(plan, {
    capacity: 10, bins: [[0, 1], [2, 3]], used: [10, 10], binCount: 2, itemCount: 4,
    totalTokens: 20, paddingTokens: 0, lowerBound: 2, utilization: 1,
  });
  const copy = JSON.parse(JSON.stringify(plan));
  assert.equal(verifyPacking(lengths, 10, copy), true);
  copy.bins[0].pop();
  assert.deepEqual(packLengths(lengths, 10), plan);
  assert.deepEqual(Array.from(lengths), [6, 4, 5, 5]);
  assert.deepEqual(check([4, 6, 4, 6], 10).bins, [[1, 0], [3, 2]]);
  // A new full bin can disappear before a previously waiting bin becomes ready.
  assert.deepEqual(check([8, 8, 7, 3, 2, 2], 10).bins, [[0, 4], [1, 5], [2, 3]]);
  assert.deepEqual(check([], 8), {
    capacity: 8, bins: [], used: [], binCount: 0, itemCount: 0, totalTokens: 0,
    paddingTokens: 0, lowerBound: 0, utilization: 0,
  });
});

test('a feasible result can use more windows than the optimum', () => {
  const lengths = [6, 5, 3, 2, 2, 2];
  const plan = check(lengths, 10);
  assert.deepEqual(plan.used, [9, 9, 2]);
  assert.equal(plan.lowerBound, 2);
  assert.equal(plan.binCount, 3);
  assert.equal(plan.paddingTokens, 10);
  assert.equal(plan.utilization, 2 / 3);
  // A different feasible policy fills two windows, [6,2,2] and [5,3,2].
  const alternative = {...plan, bins: [[0, 3, 4], [1, 2, 5]], used: [10, 10],
    binCount: 2, utilization: 1, paddingTokens: 0};
  assert.throws(() => verifyPacking(lengths, 10, alternative), /Best-fit/);
});

test('reject invalid lengths and capacity, preserve safe integer limits', () => {
  for (const bad of [0, -1, 0.5, null, NaN, 2 ** 53, Infinity, '1', 1n, undefined, true]) {
    assert.throws(() => packLengths([], bad));
    assert.throws(() => packLengths([bad], 10));
    assert.throws(() => verifyPacking([bad], 10, {}));
  }
  for (const bad of [null, [11], new Array(2), '3', {length: 1}, new DataView(new ArrayBuffer(0))])
    assert.throws(() => packLengths(bad, 10));
  const max = Number.MAX_SAFE_INTEGER;
  check([max], max);
  check([1, max - 1], max);
  check([2 ** 32, 1, 2 ** 40, 7], 2 ** 41);
  assert.throws(() => packLengths([max, 1], max), /total/);
  assert.throws(() => packLengths([2 ** 52, 1], 2 ** 52), /Allocated/);
});

test('verification rejects altered metrics, invalid rows and valid but different decisions', () => {
  const lengths = [6, 6, 4, 4];
  const plan = packLengths(lengths, 10);
  const reject = change => assert.throws(() => verifyPacking(lengths, 10, {...plan, ...change}), /Invalid packing/);
  for (const key of ['itemCount', 'binCount', 'capacity', 'totalTokens', 'paddingTokens', 'utilization', 'lowerBound'])
    reject({[key]: plan[key] + 1});
  for (const bins of [
    [[0, 2], [1, 2]], [[0, 2], [1]], [[0, 2, 3], []], [[0, 1], [2, 3]],
    [[0, 3], [1, 2]], [[1, 3], [0, 2]], [[2, 0], [1, 3]], null,
  ]) reject({bins});
  for (const row of [-1, 0.1, '3', 4, NaN, undefined]) reject({bins: [[0, 2], [1, row]]});
  for (const used of [[10], [10, 11], [10, 10, 0], null]) reject({used});
  assert.throws(() => verifyPacking(lengths, 10, null));
  assert.throws(() => verifyPacking([5, 5], 10, {...packLengths([5, 5], 10), bins: [[1, 0]]}), /order/);
  const valid = packLengths([7, 6, 3], 10);
  assert.throws(() => verifyPacking([7, 6, 3], 10,
    {...valid, bins: [[0], [1, 2]], used: [7, 9]}), /Best-fit/);
});

test('all 5,461 lists of zero through six lengths with capacity four match a full bin scan', () => {
  for (let n = 0; n <= 6; n++) {
    for (let code = 0; code < 4 ** n; code++) {
      check(Array.from({length: n}, (_, i) => 1 + ((code >>> (2 * i)) & 3)), 4);
    }
  }
});

test('seeded random dense and sparse lengths agree with a full bin scan', () => {
  let state = 304817;
  const rand = n => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % n;
  };
  for (let i = 0; i < 1200; i++) {
    const capacity = [1, 13, 128, 2048, 65536, 10 ** 9][i % 6];
    const data = Array.from({length: rand(128)}, () => 1 + rand(capacity));
    if (i % 11 === 0) data.sort((a, b) => b - a);
    check(i % 2 ? data : Uint32Array.from(data), capacity);
  }
});

test('many tied waiting windows reopen in creation order', () => {
  const n = 12000;
  const data = new Uint16Array(2 * n);
  data.fill(701, 0, n);
  data.fill(323, n);
  const result = packLengths(data, 1024);
  assert.equal(result.binCount, n);
  assert.equal(result.paddingTokens, 0);
  for (let i = 0; i < n; i++) {
    assert.equal(result.bins[i][0], i);
    assert.equal(result.bins[i][1], n + i);
  }
  assert.equal(verifyPacking(data, 1024, result), true);
});
