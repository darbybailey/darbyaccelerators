import {indexTimes} from './time-index.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';

// Deterministic fixture. Compare against a tight direct loop with prevalidated values.
let seed = 491;
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed;
}
const data = Array.from({length: 50000}, () => (random() % 3650) * 86400000);
const ranges = Array.from({length: 500}, () => {
  const a = (random() % 3650) * 86400000;
  return [a, a + (random() % 365) * 86400000];
});
const baseline = ([a, b]) => {
  let n = 0;
  for (let i = 0; i < data.length; i++) if (data[i] >= a && data[i] <= b) n++;
  return n;
};
const reference = ranges.map(baseline);
const results = [];
for (let i = 0; i < 6; i++) {
  const t0 = performance.now();
  const scanned = ranges.map(baseline);
  const t1 = performance.now();
  const idx = indexTimes(data);
  const t2 = performance.now();
  const indexed = ranges.map(([a, b]) => idx.count(a, b));
  const t3 = performance.now();
  assert.deepEqual(indexed, reference);
  assert.deepEqual(scanned, reference);
  if (i) results.push({scan:t1-t0, build:t2-t1, query:t3-t2, indexingAndQuery:t3-t1});
}
const median = key => +results.map(r => r[key]).sort((a,b)=>a-b)[2].toFixed(3);
console.log(JSON.stringify({
  node: process.version, architecture: process.arch, rows: data.length, windows: ranges.length,
  measuredRuns: results.length, equalCounts: true,
  referenceSha256: createHash('sha256').update(JSON.stringify(reference)).digest('hex'),
  medianMilliseconds: Object.fromEntries(Object.keys(results[0]).map(k => [k, median(k)])),
}, null, 2));
