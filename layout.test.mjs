// Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {packLengths} from './pack.mjs';
import {buildLayout, restoreRows, verifyLayout} from './layout.mjs';

const make = (rows, capacity) => packLengths(rows.map(row => row.length), capacity);
const copy = rows => rows.map(row => Array.from(row));

test('compact window boundaries and inverse assignment preserve all uint32 tokens', () => {
  const rows = [[0, 2], Uint32Array.of(3, 0xffffffff, 5), [6], [7, 8, 9]];
  const plan = make(rows, 5);
  const layout = buildLayout(rows, plan);
  assert.equal(verifyLayout(rows, plan, layout), true);
  assert.deepEqual([...layout.tokens], [3, 0xffffffff, 5, 0, 2, 7, 8, 9, 6]);
  assert.deepEqual([...layout.positionIds], [0, 1, 2, 0, 1, 0, 1, 2, 0]);
  assert.deepEqual([...layout.cuSeqlens], [0, 3, 5, 8, 9]);
  assert.deepEqual([...layout.windowOffsets], [0, 5, 9]);
  assert.deepEqual([...layout.windowSegments], [0, 2, 4]);
  assert.deepEqual([...layout.lossMask], [1, 1, 0, 1, 0, 1, 1, 0, 0]);
  assert.equal(layout.maxSeqlen, 3);
  assert.equal(layout.totalTokens, 9);
  assert.equal(plan.paddingTokens, 1);
  const restored = restoreRows(layout);
  assert.deepEqual(copy(restored), copy(rows));
  restored[1][0] = 9;
  assert.equal(layout.tokens[0], 3);
  rows[1][0] = 11;
  assert.equal(layout.tokens[0], 3);
  assert.throws(() => verifyLayout(rows, plan, layout), /Token differs/);
});

test('byte limits include metadata, reject invalid values and never truncate a row', () => {
  const rows = [[10, 21], [25], [2, 3]];
  const plan = make(rows, 3);
  const original = buildLayout(rows, plan);
  const bytes = Object.values(original).filter(ArrayBuffer.isView).reduce((sum, v) => sum + v.byteLength, 0);
  assert.equal(original.byteLength, bytes);
  assert.deepEqual(buildLayout(rows, plan, {maxBytes: bytes}), original);
  for (const maxBytes of [bytes - 1, 0, -1, 1.5, NaN, 2 ** 31])
    assert.throws(() => buildLayout(rows, plan, {maxBytes}), /bound/);
  for (const val of [null, -1, 1.2, 2 ** 32, '4', true, undefined, NaN, Infinity, 1n])
    assert.throws(() => buildLayout([[val]], make([[0]], 1)), /uint32/);
  assert.throws(() => buildLayout([[]], make([[1]], 3)), /nonempty/);
  assert.throws(() => buildLayout([[0, 1]], make([[1]], 1)), /capacity/);
  const bad = structuredClone(plan);
  bad.bins[0][0] = 2;
  assert.throws(() => buildLayout(rows, bad), /packing/);
  const empty = buildLayout([], make([], 1), {maxBytes: 12});
  assert.deepEqual(restoreRows(empty), []);
  assert.equal(verifyLayout([], make([], 1), empty), true);
  assert.deepEqual([...empty.cuSeqlens], [0]);
});

test('corruption checks cover simultaneous example and window boundaries', () => {
  const rows = [[1, 2], [3, 4, 5], [6], [7, 8, 9]];
  const plan = make(rows, 5);
  for (const [name, index, value] of [
    ['cuSeqlens', 1, 0], ['positionIds', 3, 3], ['windowOffsets', 1, 4],
    ['windowSegments', 1, 3], ['lossMask', 2, 1], ['lossMask', 4, 1],
    ['lossMask', 8, 1], ['rowToSegment', 0, 0], ['segmentToRow', 1, 1],
  ]) {
    const b = buildLayout(rows, plan);
    b[name][index] = value;
    assert.throws(() => verifyLayout(rows, plan, b));
    assert.throws(() => restoreRows(b));
  }
  const b = buildLayout(rows, plan);
  b.tokens[5] = 88;
  assert.throws(() => verifyLayout(rows, plan, b), /Token differs/);
});

// Independent scalar softmax attention for one example at a time.
function isolated(rows) {
  return rows.map(row => row.map((query, i) => {
    const prefix = row.slice(0, i + 1);
    const scores = prefix.map(key => Math.exp(query * key / 256));
    const sum = scores.reduce((a, b) => a + b, 0);
    return prefix.reduce((v, x, j) => v + scores[j] * x, 0) / sum;
  }));
}

// Process one window at a time and rebase the cumulative lengths for that window.
// A query only sees keys from the start of its own segment through itself.
function segmented(b) {
  const outputs = [], labels = [];
  for (let w = 0; w < b.binCount; w++) {
    const first = b.windowOffsets[w];
    const local = b.tokens.subarray(first, b.windowOffsets[w + 1]);
    const cuts = b.cuSeqlens.slice(b.windowSegments[w], b.windowSegments[w + 1] + 1).map(v => v - first);
    assert.equal(cuts[0], 0);
    assert.equal(cuts.at(-1), local.length);
    for (let k = 0; k + 1 < cuts.length; k++) {
      const row = b.segmentToRow[b.windowSegments[w] + k];
      outputs[row] = [];
      labels[row] = [];
      for (let i = cuts[k]; i < cuts[k + 1]; i++) {
        let product = 0, sum = 0;
        for (let j = cuts[k]; j <= i; j++) {
          const weight = Math.exp(local[i] * local[j] / 256);
          product += weight * local[j];
          sum += weight;
        }
        outputs[row].push(product / sum);
        if (b.lossMask[first + i]) labels[row].push(local[i + 1]);
      }
    }
  }
  return {outputs, labels};
}

test('windowed toy causal attention and labels match isolated rows through spill and singleton cases', () => {
  let seed = 417;
  function next(n) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed % n;
  }
  for (let i = 0; i < 250; i++) {
    const capacity = i === 0 ? 10 : 1 + next(15);
    const lengths = i === 0 ? [6, 5, 3, 2, 2, 2] :
      Array.from({length: 1 + next(40)}, () => 1 + next(capacity));
    const rows = lengths.map(n => Array.from({length: n}, () => next(32)));
    const plan = make(rows, capacity);
    if (i === 0) assert.deepEqual(plan.used, [9, 9, 2]);
    const layout = buildLayout(rows, plan);
    assert.equal(verifyLayout(rows, plan, layout), true);
    assert.deepEqual(copy(restoreRows(layout)), rows);
    const {outputs, labels} = segmented(layout);
    assert.deepEqual(outputs, isolated(rows));
    assert.deepEqual(labels, rows.map(row => row.slice(1)));
  }
});

test('changing one example cannot affect its neighbors under segmented attention', () => {
  const rows = [[1, 2, 3], [4, 5], [6, 7], [8]];
  const plan = make(rows, 5);
  const before = segmented(buildLayout(rows, plan));
  rows[0][2] = 18;
  const after = segmented(buildLayout(rows, plan));
  assert.notDeepEqual(after.outputs[0], before.outputs[0]);
  assert.deepEqual(after.outputs[0].slice(0, 2), before.outputs[0].slice(0, 2));
  assert.deepEqual(after.outputs.slice(1), before.outputs.slice(1));
  assert.deepEqual(after.labels.slice(1), before.labels.slice(1));
});
