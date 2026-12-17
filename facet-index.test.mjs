// Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { indexFacets } from './facet-index.mjs';

// Independent row-wise oracle, deliberately without posting lists or bitsets.
function scan(data, filters, rows) {
  const allowed = rows === undefined ? null : new Set(rows);
  const tests = Object.entries(filters).map(([field, value]) =>
    [data[field], Array.isArray(value) ? value : [value]]);
  const output = [];
  const n = Object.values(data)[0].length;
  for (let i = 0; i < n; i++) {
    if (allowed && !allowed.has(i)) continue;
    if (tests.every(([column, options]) => options.includes(column[i]))) output.push(i);
  }
  return output;
}

function verify(index, filters, rows, expected) {
  assert.deepEqual(index.positions(filters, rows), expected);
  assert.equal(index.count(filters, rows), expected.length);
}

test('membership, disjoint unions, unknown labels and snapshot isolation', () => {
  const color = ['blue', 'red', 'red'];
  const region = ['N', 'N', 'S'];
  const index = indexFacets({color, region});
  color[0] = 'red';
  region.length = 0;
  assert.ok(Object.isFrozen(index));
  assert.equal(index.size, 3);
  assert.equal(index.count(), 3);
  assert.deepEqual(index.positions(), [0, 1, 2]);
  verify(index, {color: ['blue', 'red', 'red'], region: 'N'}, undefined, [0, 1]);
  verify(index, {color: ['unknown', 'red']}, [2, 0, 2, 1], [1, 2]);
  verify(index, {color: ['blue'], region: 'N'}, [0], [0]);
  verify(index, {color: ['blue'], region: 'N'}, [1], []);
  verify(index, {color: 'unknown'}, undefined, []);
  verify(index, {color: []}, undefined, []);
  verify(index, {}, [], []);
  assert.equal(indexFacets({x: [1, 2, 3, 1]}).count({x: [1, 2, 2]}), 3);
  const answer = index.positions({color: 'red'});
  answer.splice(0, 1);
  verify(index, {color: 'red'}, undefined, [1, 2]);
});

test('row subset tokens are immutable snapshots scoped to one index', () => {
  const index = indexFacets({tag: Uint8Array.of(3, 7, 3, 5)});
  const rows = Uint32Array.of(2, 2, 0, 1);
  const saved = index.subset(rows);
  rows.fill(3);
  assert.deepEqual(saved, {size: 3});
  assert.ok(Object.isFrozen(saved));
  verify(index, {tag: 3}, saved, [0, 2]);
  verify(index, {}, saved, [0, 1, 2]);
  verify(index, {tag: 3}, new Set([1, 2]), [2]);
  function* ordered() { yield 3; yield 1; yield 3; }
  assert.deepEqual(index.positions({}, ordered()), [1, 3]);
  const second = indexFacets({tag: [1, 2, 3, 4]});
  assert.throws(() => second.count({}, saved), TypeError);
  assert.throws(() => index.count({}, {...saved}), TypeError);
});

test('hostile property names are ordinary columns and labels', () => {
  const values = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'a.b', '',
    '0', '\0', false, true, null, 0, 1, -0, '🎼', 'é', 'e\u0301'];
  const columns = Object.create(null);
  for (const key of ['__proto__', 'toString', 'constructor', 'hasOwnProperty', '']) columns[key] = values;
  const index = indexFacets(columns);
  for (const key of Object.keys(columns)) {
    for (const v of values) {
      const filters = {[key]: v};
      verify(index, filters, undefined, scan(columns, filters));
    }
  }
  const query = JSON.parse('{"__proto__":["0",0,0],"constructor":[false,0]}');
  verify(index, query, undefined, [11, 13]);
  assert.equal(Object.hasOwn(Object.prototype, 'tag'), false);
});

test('empty columns, incompatible shapes, invalid labels and inherited fields', () => {
  const index = indexFacets({tag: [], group: new Int32Array(0)});
  verify(index, {}, undefined, []);
  verify(index, {tag: [true, null, 'unused']}, index.subset([]), []);
  for (const record of [{}, null, [], 0, new Date(), Object.create({tag: [1]}),
    {[Symbol('field')]: [4]}, {tag: 'text'}, {tag: new DataView(new ArrayBuffer(0))},
    {tag: new Array(3)}, {tag: new Set()}, {tag: new BigInt64Array(3)}]) {
    assert.throws(() => indexFacets(record), TypeError);
  }
  assert.throws(() => indexFacets({a: [1], b: [1, 2]}), RangeError);
  let calls = 0;
  const accessor = {get tag() { calls++; return [true]; }};
  const invisible = Object.defineProperty({}, 'tag', {value: [true]});
  for (const record of [accessor, invisible]) {
    assert.throws(() => indexFacets(record), TypeError);
    assert.throws(() => index.positions(record), TypeError);
  }
  assert.equal(calls, 0);
  for (const bad of [undefined, NaN, Infinity, -Infinity, {}, 2n, Symbol('value'), () => 'a']) {
    assert.throws(() => indexFacets({tag: [bad]}), TypeError);
    assert.throws(() => index.count({tag: bad}), TypeError);
    assert.throws(() => index.positions({tag: [bad]}), TypeError);
  }
  assert.throws(() => index.count({tag: [[1]]}), TypeError);
  assert.throws(() => index.count({tag: [], other: 'x'}), RangeError);
  assert.throws(() => index.count({toString: true}), RangeError);
  assert.throws(() => index.positions({__proto__: {tag: 'x'}}), TypeError);
  assert.throws(() => index.count({tag: []}, [0]), RangeError);
  for (const bad of [1, null, {}, '0']) assert.throws(() => index.subset(bad), TypeError);
  const small = indexFacets({tag: [true, false]});
  for (const bad of [2, -1, 1.5, NaN, Infinity, '0', null, 2 ** 40]) {
    assert.throws(() => small.count({tag: []}, [0, bad]), RangeError);
    assert.throws(() => small.subset([bad]), RangeError);
  }
});

test('all binary pairs with up to three rows, every category filter and every row subset', () => {
  const filters = [undefined, [], false, true, [false, true], [true, true, 'x']];
  for (let n = 0; n <= 3; n++) {
    const ids = Array.from({length: n}, (_, i) => i);
    for (let code = 0; code < 1 << (2 * n); code++) {
      const data = {
        a: ids.map(i => Boolean(code & (1 << i))),
        b: ids.map(i => Boolean(code & (1 << (n + i)))),
      };
      const index = indexFacets(data);
      for (let mask = 0; mask < 1 << n; mask++) {
        const rows = ids.filter(i => mask & (1 << i)).reverse();
        const subset = index.subset(rows);
        for (const a of filters) for (const b of filters) {
          const filter = {};
          if (a !== undefined) filter.a = a;
          if (b !== undefined) filter.b = b;
          verify(index, filter, subset, scan(data, filter, rows));
        }
      }
    }
  }
});

test('seeded mixed densities agree with direct scans at word and tail boundaries', () => {
  let seed = 17449;
  const rand = bound => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) % bound;
  };
  for (const n of [1, 2, 30, 31, 32, 33, 63, 64, 65, 96, 97, 127, 128, 129, 257, 1024, 8193]) {
    const ids = Array.from({length: n}, (_, i) => i);
    const data = {
      even: ids.map(i => i % 2),
      tail: ids.map(i => i % 32 === 31 || i === n - 1),
      sparse: ids.map(i => i % 181),
      singleton: ids.slice(),
      skewed: Int32Array.from(ids, () => rand(10) === 0 ? 1 + rand(70) : 0),
    };
    const index = indexFacets(data);
    const check = (filters, rows) => {
      const expected = scan(data, filters, rows);
      verify(index, filters, rows, expected);
      if (rows) verify(index, filters, index.subset(rows), expected);
    };
    check({tail: true});
    check({even: 1, tail: true}, ids.concat(ids).reverse());
    check({skewed: [0, 1], sparse: [180, 0, 2, 99], singleton: [31, 63, 95, 0, 181]});
    for (let trial = 0; trial < 120; trial++) {
      const filters = {};
      for (const [field, column] of Object.entries(data)) {
        const k = rand(6);
        if (k < 2) continue;
        filters[field] = k === 2 ? column[rand(n)] :
          Array.from({length: rand(7)}, () => column[rand(n)]);
      }
      const rows = trial % 3 === 0 ? undefined :
        Array.from({length: rand(trial % 3 === 1 ? 11 : n + 3)}, () => rand(n));
      check(filters, rows);
    }
  }
});
