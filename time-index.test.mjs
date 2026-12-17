import test from 'node:test';
import assert from 'node:assert/strict';
import { indexTimes, scanCount } from './time-index.mjs';

test('equal timestamps keep input order and both limits are closed', () => {
  const idx = indexTimes([8, 1, 3, 8, -1, 0]);
  assert.deepEqual(idx.positions(0, 8), [5, 1, 2, 0, 3]);
  assert.equal(idx.count(8, 8), 2);
  assert.equal(idx.count(-10, -1), 1);
  assert.deepEqual(idx.positions(9, 10), []);
});
test('a snapshot does not change with the caller or the returned arrays', () => {
  const a = [30, 3, 5], idx = indexTimes(a);
  a[0] = 2;
  idx.positions(1, 6).pop();
  assert.deepEqual(idx.positions(1, 6), [1, 2]);
  assert.equal(idx.size, 3);
});
test('empty, invalid and reversed intervals', () => {
  assert.equal(indexTimes([]).count(0, 0), 0);
  for (const bad of [undefined, null, '1', NaN, 10.5, Infinity, 2 ** 54]) {
    assert.throws(() => indexTimes([bad]), TypeError);
    assert.throws(() => indexTimes([]).count(1, bad), TypeError);
  }
  assert.throws(() => scanCount([], 4, 2), RangeError);
  assert.throws(() => indexTimes([3]).positions(9, 8), RangeError);
});
test('all 1,326 windows agree with a direct filter and stable sort', () => {
  const times = Array.from({length: 147}, (_, i) => ((i * 47) % 43) - 21);
  const idx = indexTimes(new Float64Array(times));
  for (let a = -25; a <= 25; a++) for (let b = a; b <= 25; b++) {
    const ref = times.map((_, i) => i).filter(i => times[i] >= a && times[i] <= b)
      .sort((i, j) => times[i] - times[j]);
    assert.deepEqual(idx.positions(a, b), ref);
    assert.equal(idx.count(a, b), ref.length);
    assert.equal(scanCount(times, a, b), ref.length);
  }
});
