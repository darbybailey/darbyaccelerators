// SPDX-License-Identifier: Apache-2.0
import {planPrefixes} from './prompt.mjs';

const pairs = n => n * (n + 1) / 2;
const options = new Set(['workers', 'order', 'metric', 'blockSize']);

// Cost of [i,j) is cumulative[j] - offset[i]. Restarting at i loses
// credit[i] units of reuse. Every single row fits at the supplied limit.
function fits(cumulative, offset, workers, limit) {
  let lanes = 1, start = 0;
  for (let j = 1; j < cumulative.length; j++) {
    if (cumulative[j] - offset[start] > limit) {
      if (++lanes > workers) return false;
      start = j - 1;
    }
  }
  return true;
}

// At the optimal peak, use the fewest lanes, then pay the least total
// restart cost among partitions with that count. Feasible starts expire
// in increasing order. Keep the best remaining candidate at the front.
function boundaries(cumulative, offset, credit, limit) {
  const n = offset.length;
  const count = new Uint32Array(n + 1), overhead = new Float64Array(n + 1);
  const parent = new Uint32Array(n + 1), queue = new Uint32Array(n);
  let head = 0, tail = 0;
  for (let j = 1; j <= n; j++) {
    const i = j - 1, cost = overhead[i] + credit[i];
    while (head < tail) {
      const prev = queue[tail - 1];
      if (count[prev] < count[i] ||
          (count[prev] === count[i] && overhead[prev] + credit[prev] < cost)) break;
      tail--;
    }
    queue[tail++] = i;
    while (cumulative[j] - offset[queue[head]] > limit) head++;
    const best = queue[head];
    parent[j] = best;
    count[j] = 1 + count[best];
    overhead[j] = overhead[best] + credit[best];
  }
  const cuts = [n];
  for (let end = n; end > 0; end = parent[end]) cuts.push(parent[end]);
  return cuts.reverse();
}

/** Partition independent rows within one trusted cache domain. Workers
 * begin cold. Each can reuse only the previous prompt's complete blocks.
 * No workers are started. All indices refer to the supplied request list.
 */
export function planLanes(sequences, config) {
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      !Object.hasOwn(config, 'workers') ||
      Reflect.ownKeys(config).some(key => !options.has(key))) {
    throw new TypeError('Supply workers and optional blockSize, metric and order.');
  }
  const {workers, blockSize = 1, metric = 'prefillTokens', order = 'grouped'} = config;
  if (!Number.isSafeInteger(workers) || workers < 1 || workers > 100000)
    throw new RangeError('Use 1 to 100,000 workers.');
  if (order !== 'arrival' && order !== 'grouped')
    throw new TypeError('Order must be arrival or grouped.');
  if (metric !== 'prefillTokens' && metric !== 'attentionPairs')
    throw new TypeError('Metric must be prefillTokens or attentionPairs.');

  const plan = planPrefixes(sequences, blockSize);
  const n = sequences.length;
  const rows = order === 'grouped' ? plan.order : Array.from({length:n}, (_, i) => i);
  const {reuse, prefillTokens, attentionPairs} = order === 'grouped' ? plan.planned : plan.original;
  const serial = {prefillTokens, attentionPairs};
  const work = metric === 'prefillTokens' ? x => x : pairs;
  const cumulative = new Float64Array(n + 1);
  const credit = new Float64Array(n), offset = new Float64Array(n);
  let low = Math.ceil(serial[metric] / workers), high = serial[metric];
  for (let i = 0; i < n; i++) {
    const cold = work(sequences[rows[i]].length);
    credit[i] = work(reuse[i]);
    offset[i] = cumulative[i] - credit[i];
    cumulative[i + 1] = offset[i] + cold;
    low = Math.max(low, cold);
  }
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (fits(cumulative, offset, workers, mid)) high = mid;
    else low = mid + 1;
  }
  const cuts = boundaries(cumulative, offset, credit, low);
  const lanes = [];
  const peak = {prefillTokens:0, attentionPairs:0};
  const total = {prefillTokens:0, attentionPairs:0};
  for (let k = 1; k < cuts.length; k++) {
    const start = cuts[k - 1], end = cuts[k];
    const lane = {rows:rows.slice(start, end), prefillTokens:0, attentionPairs:0};
    for (let j = start; j < end; j++) {
      const size = sequences[rows[j]].length;
      const hit = j === start ? 0 : reuse[j];
      lane.prefillTokens += size - hit;
      lane.attentionPairs += pairs(size) - pairs(hit);
    }
    for (const key of ['prefillTokens', 'attentionPairs']) {
      peak[key] = Math.max(peak[key], lane[key]);
      total[key] += lane[key];
    }
    lanes.push(lane);
  }
  const extra = {
    prefillTokens:total.prefillTokens - prefillTokens,
    attentionPairs:total.attentionPairs - attentionPairs,
  };
  return {workers, blockSize, order, metric, lanes, peak, total, serial, extra};
}
