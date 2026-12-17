// Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { indexPoints, indexLonLat } from './point-index.mjs';

function scan(xs, ys, west, south, east, north) {
  const result = [];
  for (let i = 0; i < xs.length; i++) {
    const inside = west <= east ? west <= xs[i] && xs[i] <= east : xs[i] >= west || xs[i] <= east;
    if (inside && south <= ys[i] && ys[i] <= north) result.push(i);
  }
  return result;
}

function check(index, xs, ys, box) {
  const ref = scan(xs, ys, ...box);
  assert.equal(index.count(...box), ref.length);
  assert.deepEqual(index.positions(...box), ref);
}

function random(seed) {
  let state = seed;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

test('closed rectangles, duplicates and independent snapshots', () => {
  const x = [9, -1, 0, 1, 1, 1, 2, -1], y = new Float32Array([9, 0, 0, 0, 1, 2, 0, 0]);
  const query = indexPoints(x, y);
  assert.ok(Object.isFrozen(query));
  assert.equal(query.size, 8);
  assert.deepEqual(query.positions(-1, 0, 1, 1), [1, 2, 3, 4, 7]);
  assert.deepEqual(query.positions(-1, 0, -1, 0), [1, 7]);
  assert.deepEqual(query.positions(-0, 0, 0, -0), [2]);
  x.fill(15); y.fill(27);
  query.positions(-1, 0, -1, 0).reverse();
  assert.deepEqual(query.positions(-1, 0, -1, 0), [1, 7]);
  assert.equal(query.count(15, 27, 15, 27), 0);
});

test('wrapped queries keep the two date-line representations distinct', () => {
  const x = [179.5, -179.5, 10, 180, -180, 170, -170, 0, 0, 179.5];
  const y = [5, 5, 5, 0, 0, 0, 0, 90, -90, 10];
  const query = indexLonLat(x, y);
  assert.deepEqual(query.positions(170, 0, -170, 5), [0, 1, 3, 4, 5, 6]);
  assert.deepEqual(query.positions(180, 0, -180, 0), [3, 4]);
  assert.deepEqual(query.positions(-180, 0, -180, 0), [4]);
  assert.deepEqual(query.positions(0, -90, 0, 90), [7, 8]);
  assert.equal(query.count(-180, -90, 180, 90), x.length);
  assert.equal(indexLonLat([], []).count(174, 0, -174, 80), 0);
  assert.deepEqual(indexPoints([], []).positions(0, 0, 0, 0), []);
});

test('reject unequal columns, missing values, invalid domains and reversed limits', () => {
  for (const bad of [undefined, '4', {}, new Set(), new DataView(new ArrayBuffer(4))]) {
    assert.throws(() => indexPoints(bad, []), TypeError);
  }
  assert.throws(() => indexPoints([0], []), RangeError);
  assert.throws(() => indexPoints(new Array(3), [1,2,3]), TypeError);
  for (const bad of ['0', undefined, NaN, Infinity, -Infinity, 1n, {}, null]) {
    assert.throws(() => indexPoints([bad], [1]), TypeError);
    assert.throws(() => indexLonLat([0], [bad]), TypeError);
    for (let i = 0; i < 4; i++) {
      const box = [-1, -1, 1, 1];
      box[i] = bad;
      assert.throws(() => indexPoints([], []).count(...box), TypeError);
      assert.throws(() => indexLonLat([], []).positions(...box), TypeError);
    }
  }
  for (const [x, y] of [[181, 0], [-181, 0], [0, 91], [0, -91]]) {
    assert.throws(() => indexLonLat([x], [y]), RangeError);
    assert.throws(() => indexLonLat([], []).count(x, y, 0, 0), RangeError);
  }
  assert.throws(() => indexPoints([], []).count(3, 0, 1, 1), RangeError);
  assert.throws(() => indexLonLat([], []).positions(170, 1, -170, -1), RangeError);
});

test('all small integer windows on a repeated grid return scan-equivalent rows', () => {
  const xs = [], ys = [];
  for (let i = 0; i < 8; i++) for (let x = -3; x <= 3; x++) for (let y = -3; y <= 3; y++) {
    xs.push(x);
    ys.push(y);
  }
  const planar = indexPoints(xs, ys);
  const geo = indexLonLat(xs, ys);
  for (let a = -4; a <= 4; a++) for (let b = -4; b <= 4; b++) {
    for (let c = -4; c <= 4; c++) for (let d = b; d <= 4; d++) {
      check(geo, xs, ys, [a, b, c, d]);
      if (a <= c) check(planar, xs, ys, [a, b, c, d]);
    }
  }
});

test('split boundaries, dense result order and signed bit positions', () => {
  const rand = random(1947);
  for (const n of [0, 1, 31, 32, 33, 47, 48, 49, 63, 64, 65, 96, 97, 127, 128, 129, 192, 193, 257, 1023, 1024, 1025, 65537]) {
    const xs = Float64Array.from({length: n}, () => rand() * 360 - 180);
    const ys = Float64Array.from({length: n}, () => rand() * 180 - 90);
    const originalX = xs.slice(), originalY = ys.slice();
    const geo = indexLonLat(xs, ys);
    assert.deepEqual(xs, originalX); assert.deepEqual(ys, originalY);
    check(geo, xs, ys, [-180, -90, 180, 90]);
    for (let q = 0; q < 32; q++) {
      const a = rand() * 360 - 180, b = rand() * 360 - 180;
      const c = rand() * 180 - 90, d = rand() * 180 - 90;
      check(geo, xs, ys, [a, Math.min(c,d), b, Math.max(c,d)]);
      if (n) check(geo, xs, ys, [xs[q%n], ys[q%n], xs[q%n], ys[q%n]]);
    }
  }
});

test('coincident, monotone, reverse, sawtooth, skewed and extreme finite data', () => {
  const M = Number.MAX_VALUE;
  const edge = [-M, -1e300, -Number.MIN_VALUE, -0, 0, Number.MIN_VALUE, 1e300, M];
  const n = 4903;
  for (const make of [
    () => 8, i => i, i => -i, i => i % 3, i => Math.abs(i - 2451),
    i => Math.pow(2, i % 1024), i => edge[i % edge.length],
    i => (i % 2 === 1 ? n-i : i), i => i < 4800 ? 0 : i,
  ]) {
    const xs = Array.from({length: n}, (_, i) => make(i));
    const ys = Array.from({length: n}, (_, i) => make((i * 97) % n));
    for (const col of [ys, new Float64Array(n)]) {
      const index = indexPoints(xs, col);
      for (const box of [
        [-M, -M, M, M], [-M, 0, 0, M], [-1, -1, 1, 1],
        [0, 0, 0, 0], [0, -M, 20, M], [8, 8, 8, 8], [25, 30, 700, 1000],
      ]) check(index, xs, col, box);
    }
  }
});
