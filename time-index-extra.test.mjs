// Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {indexTimes} from './time-index.mjs';

const max = Number.MAX_SAFE_INTEGER;
const min = Number.MIN_SAFE_INTEGER;
const day = 86400000;
function generator(seed) {
  return () => seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
}

// Independent nearest-neighbor oracle. Use exact differences even across both
// extremes of the safe integer domain. Prefer earlier times then input order.
function closest(values, target) {
  let best = -1, distance;
  for (let i = 0; i < values.length; i++) {
    const d = BigInt(values[i]) - BigInt(target);
    const magnitude = d < 0n ? -d : d;
    if (best === -1 || magnitude < distance || (magnitude === distance && values[i] < values[best])) {
      best = i;
      distance = magnitude;
    }
  }
  return best;
}

const random = generator(29471);
const fixtures = [
  ['sorted', []],
  ['sorted', [min, min, -1, -0, 0, 1, max, max]],
  ['sorted', Array(2000).fill(max)],
  ['comparison', [max, 1, -1, min, -1, 1, max, min]],
  ['comparison', Array.from({length:1023}, () => random() - 2 ** 31)],
  ['lattice', Array.from({length:3000}, () => 7 + ((random()%270) - 135) * day)],
  ['lattice', Array.from({length:500}, () => min + (random()%5)*day)],
  ['lattice', Array.from({length:120}, () => max - (random()%30))],
  ['lattice', Array.from({length:80}, (_,i) => i%3 === 0 ? 0 : max)],
  ['radix', Array.from({length:1024}, () => random() - 2 ** 31)],
  ['radix', Array.from({length:2000}, () => (random()%1500000)*2**32)],
  ['radix', Array.from({length:5500}, (_, i) => i%5 ? (random()%4194303-2097151)*2**32 + random() : [min, min+1, -1, 0, 1, max-1, max][i%7])]
];

fixtures.forEach(([strategy, values], fixture) => {
  test('differential reference for ' + strategy + ' fixture ' + fixture, () => {
    const data = Float64Array.from(values);
    const index = indexTimes(data);
    data.fill(99);
    assert.equal(index.size, values.length);
    assert.equal(index.strategy, strategy);
    assert.ok(index.indexBytes <= 12 * values.length + 4);
    const sorted = values.map((_,i)=>i).sort((a,b) => values[a] - values[b] || a - b);
    assert.deepEqual(index.positions(min,max), sorted);
    const probes = new Set([min, min+1, min+2, -day, -1, 0, 1, day, max-2, max-1, max]);
    for (const time of values.slice(0,10)) {
      probes.add(time);
      if (time < max) probes.add(time+1);
      if (time > min) probes.add(time-1);
    }
    const edges = [...probes].sort((a,b) => a-b);
    const windows = [], halfOpen = [];
    for (let i=0;i<edges.length;i++) {
      const t = edges[i];
      assert.equal(index.nearest(t), closest(values,t));
      windows.push([t,t]);
      if (!i) continue;
      const lo = edges[i-1];
      windows.push([lo,t]);
      halfOpen.push(values.filter(x => lo <= x && x < t).length);
    }
    const answers = windows.map(([lo,hi])=>{
      const expected = sorted.filter(i=>values[i]>=lo && values[i]<=hi);
      assert.deepEqual(index.positions(lo,hi), expected);
      assert.equal(index.count(lo,hi), expected.length);
      return expected.length;
    });
    assert.deepEqual(index.counts(windows.values()), Uint32Array.from(answers));
    assert.deepEqual(index.histogram(Float64Array.from(edges)), Uint32Array.from(halfOpen));
  });
});

test('earlier timestamp wins equal distances and its earliest input row wins duplicates', () => {
  const index = indexTimes([4,2,2,4]);
  assert.equal(index.nearest(3),1);
  assert.equal(index.nearest(2),1);
  assert.equal(index.nearest(max),0);
  assert.equal(index.nearest(min),1);
  assert.equal(indexTimes([max,min]).nearest(0),1);
  assert.equal(indexTimes([max,min]).nearest(1),0);
  assert.equal(indexTimes([max,min]).nearest(-1),1);
});

test('single-pass generators, array-like objects, snapshot ownership and stable output types', () => {
  const values = [4,2,2,4];
  const index = indexTimes(values.values());
  assert.deepEqual(indexTimes({0:4,1:2,length:2}).positions(1,5),[1,0]);
  const custom = [9,8];
  custom[Symbol.iterator] = function* () { yield 1; yield 3; };
  assert.equal(indexTimes(custom).count(1,3),2);
  const result = index.counts([new Int32Array([1,2]), [1,4]]);
  result.fill(0);
  index.histogram([0,1,4,5]).fill(0);
  index.positions(1,4).pop();
  assert.deepEqual(index.counts([[1,2],[1,4]]),new Uint32Array([2,4]));
  assert.deepEqual(index.histogram([0,1,4,5]),new Uint32Array([0,2,2]));
  assert.deepEqual(index.positions(1,4),[1,2,0,3]);
  assert.deepEqual(index.counts([]),new Uint32Array(0));
  assert.ok(Object.isFrozen(index));
});

test('strict timestamp and window validation also applies to empty indexes and batch methods', () => {
  const index = indexTimes([]);
  for (const v of [2.5,NaN,Infinity,undefined,null,false,'1',4n,max+1,min-1]) {
    assert.throws(()=>indexTimes([1,v,3]),TypeError);
    assert.throws(()=>index.nearest(v),TypeError);
    assert.throws(()=>index.counts([[1,v]]),TypeError);
    assert.throws(()=>index.histogram([0,v]),TypeError);
  }
  for (const bad of [null,1,[null],[[]],[[1]],[[1,2,3]]]) assert.throws(()=>index.counts(bad),TypeError);
  for (const bad of [[],[1],[3,3],[2,4,3]]) assert.throws(()=>index.histogram(bad),RangeError);
  assert.throws(()=>index.counts([[1,2],[4,3]]),RangeError);
  assert.throws(()=>indexTimes(new Array(10)),TypeError);
  assert.throws(()=>indexTimes(new Float64Array([NaN])),TypeError);
});

test('batch counts consume each pair before requesting the next one', () => {
  function* query() {
    const pair = [1,1];
    yield pair;
    pair[1] = 2;
    yield pair;
    pair[1] = 3;
    yield pair;
  }
  assert.deepEqual(indexTimes([1,2,2,3]).counts(query()),new Uint32Array([1,3,4]));
});

test('sparse time grids do not allocate by span, even when almost all values repeat', () => {
  const a = new Float64Array(8192);
  a[0] = max;
  a[1] = 1;
  a[2] = -1;
  const index = indexTimes(a);
  assert.equal(index.strategy,'radix');
  assert.equal(index.count(0,0),8189);
  assert.equal(index.indexBytes,12*a.length);
  assert.equal(index.nearest(0),3);
});

for (const regular of [true,false]) {
  test('one million ' + (regular ? 'daily' : 'irregular') + ' events preserve every row and bin', () => {
    const next = generator(491);
    const n = 1000000;
    const times = Float64Array.from({length:n}, () =>
      day*(next()%3650) + (regular ? 0 : next()%day));
    const index = indexTimes(times);
    const edges = Array.from({length:3651}, (_,i) => i*day);
    const direct = new Uint32Array(edges.length-1);
    for (const t of times) direct[Math.floor(t/day)]++;
    assert.deepEqual(index.histogram(edges),direct);
    const positions = index.positions(0,edges.at(-1));
    assert.equal(positions.length,n);
    const seen = new Uint8Array(n);
    let last = -1;
    for (const i of positions) {
      assert.equal(seen[i],0);
      assert.ok(last === -1 || times[i]>times[last] || (times[i]===times[last] && i>last));
      seen[i]=1;
      last=i;
    }
  });
}
