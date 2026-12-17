// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {planLanes} from './lanes.mjs';

const metrics = ['prefillTokens', 'attentionPairs'];

// Independent model. Count every uncached query position and its visible keys.
function evaluate(input, rows, block) {
  let prev = [], prefillTokens = 0, attentionPairs = 0;
  for (const i of rows) {
    const row = input[i];
    let start = 0;
    while (start < prev.length && start < row.length && prev[start] === row[start]) start++;
    for (let j = start - start % block; j < row.length; j++) {
      prefillTokens++;
      attentionPairs += j + 1;
    }
    prev = row;
  }
  return {prefillTokens, attentionPairs};
}

function expectedOrder(input, order) {
  const rows = Array.from(input.keys());
  if (order === 'arrival') return rows;
  return rows.sort((i,j) => {
    const a = input[i], b = input[j];
    for (let k = 0; k < Math.min(a.length, b.length); k++)
      if (a[k] !== b[k]) return a[k] - b[k];
    return a.length - b.length || i - j;
  });
}

// Enumerate every set of internal cuts, including plans with idle workers.
function exhaustive(input, {workers, order, blockSize, metric}) {
  const ids = expectedOrder(input, order);
  const result = planLanes(input, {workers, order, blockSize, metric});
  const {lanes, serial, total, extra, peak} = result;
  assert.deepEqual(lanes.flatMap(lane => lane.rows), ids);
  assert.ok(lanes.length <= workers);
  for (const lane of lanes) {
    assert.ok(lane.rows.length);
    assert.deepEqual(lane, {rows:lane.rows, ...evaluate(input, lane.rows, blockSize)});
  }
  assert.deepEqual(serial, evaluate(input, ids, blockSize));
  for (const key of metrics) {
    assert.equal(total[key], lanes.reduce((s, lane) => s + lane[key], 0));
    assert.equal(peak[key], Math.max(0, ...lanes.map(lane => lane[key])));
    assert.equal(extra[key], total[key] - serial[key]);
    assert.ok(extra[key] >= 0);
  }
  let best = [Infinity, Infinity, Infinity];
  for (let bits = 0; bits < 2 ** Math.max(0, ids.length - 1); bits++) {
    let start = 0, high = 0, count = 0, sum = 0;
    for (let end = 1; end <= ids.length; end++) {
      if (end < ids.length && !(bits & (1 << (end - 1)))) continue;
      const cost = evaluate(input, ids.slice(start, end), blockSize)[metric];
      high = Math.max(high, cost);
      sum += cost;
      count++;
      start = end;
    }
    if (count > workers) continue;
    if (high < best[0] || (high === best[0] &&
        (count < best[1] || (count === best[1] && sum < best[2]))))
      best = [high, count, sum];
  }
  assert.deepEqual([peak[metric], lanes.length, total[metric]], best);
}

test('all cuts on every batch of up to five rows from a three-prompt alphabet', () => {
  const alphabet = [[0], [0,1], [2,1,0]];
  for (let n = 0; n <= 5; n++) {
    for (let code = 0; code < 3 ** n; code++) {
      const batch = Array.from({length:n}, (_, i) => alphabet[Math.floor(code / 3 ** i) % 3]);
      for (const order of ['arrival', 'grouped']) for (const metric of metrics)
        for (const blockSize of [1,2]) for (let workers = 1; workers <= n + 1; workers++)
          exhaustive(batch, {workers, order, blockSize, metric});
    }
  }
});

test('seeded variable lengths including long common prefixes and partial blocks', () => {
  let seed = 76542;
  const random = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 7) % n;
  for (let t = 0; t < 500; t++) {
    const batch = Array.from({length:1 + random(9)}, () => {
      const row = Array.from({length:1 + random(16)}, (_, i) => i < t % 9 ? i : random(3));
      return random(2) ? row : Uint32Array.from(row);
    });
    exhaustive(batch, {workers:1 + random(10), blockSize:1 + random(6),
      order:t % 2 ? 'grouped' : 'arrival', metric:metrics[(t >> 1) % 2]});
  }
});

test('the cheaper tie can end a lane earlier than the longest feasible prefix', () => {
  const batch = [[0],[1,2,0,2],[1,0]];
  const plan = planLanes(batch, {workers:2, order:'arrival'});
  // [0,1] then [2] also peaks at five tokens but pays for one repeated token.
  assert.deepEqual(plan.lanes.map(l => l.rows), [[0],[1,2]]);
  assert.equal(plan.peak.prefillTokens, 5);
  assert.equal(plan.extra.prefillTokens, 0);
});

test('cold boundaries have an explicit price, and fully cached duplicates can share a lane', () => {
  const batch = [[7,8,9],[7,8,10],[7,8,11],[7,8,12]];
  const plan = planLanes(batch, {workers:2, blockSize:2});
  assert.deepEqual(plan.serial, {prefillTokens:6, attentionPairs:15});
  assert.deepEqual(plan.total, {prefillTokens:8, attentionPairs:18});
  assert.deepEqual(plan.peak, {prefillTokens:4, attentionPairs:9});
  assert.deepEqual(plan.extra, {prefillTokens:2, attentionPairs:3});
  const duplicate = Object.freeze([90010011,0xffffffff]);
  const frozen = Object.freeze([duplicate, duplicate, duplicate]);
  const same = planLanes(frozen, {workers:999});
  assert.equal(same.lanes.length, 1);
  assert.deepEqual(same.lanes[0].rows, [0,1,2]);
  assert.ok(!JSON.stringify(same).includes('90010011'));
  assert.deepEqual(JSON.parse(JSON.stringify(same)), same);
});

test('large pair counts exceed 32-bit arithmetic and stay exact', () => {
  const row = new Uint32Array(100000);
  const batch = [row, row.slice(), row.slice()];
  batch[1][0] = 1;
  batch[2][0] = 2;
  const p = planLanes(batch, {workers:2, metric:'attentionPairs'});
  assert.equal(p.peak.attentionPairs, 10000100000);
  assert.equal(p.serial.attentionPairs, 15000150000);
  assert.equal(p.total.attentionPairs, p.serial.attentionPairs);
});

test('invalid configuration and token batches fail before returning assignments', () => {
  for (const config of [null, undefined, {}, [], {workers:1,order:'sorted'},
    {workers:1,metric:'time'}, {workers:1,blockSize:0}, {workers:1,metric:null},
    {workers:1,models:2}, {workers:1,cache:'shared'}, Object.create({workers:2})])
    assert.throws(() => planLanes([[1]], config));
  for (const workers of [0, -1, 1.5, NaN, 100001, '1', true, 1n])
    assert.throws(() => planLanes([[1]], {workers}));
  for (const input of [null, [[],[4]], [[1.5]], [[-1]], [[2**32]], new Array(100001),
    [new Uint32Array(1000001)], new Array(9).fill(new Uint32Array(1000000))])
    assert.throws(() => planLanes(input, {workers:1}));
});

test('grouped order can raise the parallel peak when unrelated row lengths cluster', () => {
  const rows = [Array(9).fill(0), [2], Array(9).fill(1), [3]];
  const arrival = planLanes(rows, {workers:2, order:'arrival'});
  const grouped = planLanes(rows, {workers:2, order:'grouped'});
  assert.equal(arrival.peak.prefillTokens, 10);
  assert.equal(grouped.peak.prefillTokens, 11);
  assert.equal(arrival.total.prefillTokens, grouped.total.prefillTokens);
});
