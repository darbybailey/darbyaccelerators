// SPDX-License-Identifier: Apache-2.0
import {verifyPacking} from './pack.mjs';

function requireThat(ok, message) {
  if (!ok) throw new RangeError('Invalid weight certificate. ' + message);
}

// Integer arithmetic throughout. The row count is at most 2^32-1 and each
// weight is at most 10^6, so even the total is a safe integer.
function stepBound(lengths, capacity, certificate) {
  requireThat(certificate?.capacity === capacity, 'The capacity must match the batch.');
  const {steps} = certificate;
  requireThat(Array.isArray(steps) && steps.length >= 2 && steps.length <= 4097,
    'Supply 2 to 4,097 steps including [0,0].');
  const starts = [], weights = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    requireThat(Array.isArray(step) && step.length === 2, 'Each step needs a start and a weight.');
    const [start, value] = step;
    requireThat(Number.isSafeInteger(start) && Number.isSafeInteger(value) &&
      start <= capacity && value <= 1000000 &&
      (i === 0 ? start === 0 && value === 0 : start > starts[i-1] && value > weights[i-1]),
      'Begin at [0,0] and increase both integers. Weights cannot exceed 1,000,000.');
    starts.push(start);
    weights.push(value);
  }

  // Fix one threshold and advance the other, tracking their sum by one
  // moving pointer. Rounding each length down to its threshold preserves
  // its weight and can only decrease the weight of the sum.
  let pairs = 0;
  for (let i = 1; i < starts.length; i++) {
    let k = i;
    for (let j = i; j < starts.length && starts[j] <= capacity - starts[i]; j++) {
      const sum = starts[i] + starts[j];
      while (k + 1 < starts.length && starts[k + 1] <= sum) k++;
      requireThat(weights[i] + weights[j] <= weights[k], 'Two lengths can exceed their combined weight.');
      pairs++;
    }
  }
  let total = 0;
  for (const length of lengths) {
    let lo = 0, hi = starts.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (starts[mid] <= length) lo = mid;
      else hi = mid;
    }
    total += weights[lo];
  }
  const limit = weights.at(-1);
  return {total, limit, pairs, lowerBound: Math.ceil(total / limit)};
}

// Sweep thresholds t <= ceil(C/2). Items longer than C-t must be alone
// among items of length >= t. Charge those a full window, drop lengths
// below t, and charge the rest their actual length. Also count how many
// items >= x can fit for each observed x.
function sizeBounds(lengths, capacity) {
  const ordered = Array.from(lengths).sort((a, b) => b - a);
  const events = [];
  let count = 0, minLength = null, volume = 0n;
  const cap = BigInt(capacity);
  for (let i = 0; i < ordered.length; i++) {
    const x = ordered[i], gap = capacity - x;
    const bound = Math.ceil((i + 1) / Math.floor(capacity / x));
    if (bound > count) {
      count = bound;
      minLength = x;
    }
    volume += BigInt(x);
    if (x < gap) events.push([x + 1, -x]);
    if (x > gap) events.push([gap + 1, gap]);
  }
  events.sort((a, b) => a[0] - b[0]);
  let threshold = 1, best = volume;
  for (let i = 0; i < events.length;) {
    const t = events[i][0];
    do { volume += BigInt(events[i++][1]); } while (i < events.length && events[i][0] === t);
    if (volume > best) {
      best = volume;
      threshold = t;
    }
  }
  return {
    count: {minLength, lowerBound: count},
    threshold: {threshold, lowerBound: Number((best + cap - 1n) / cap)},
  };
}

/** Check a best-fit decreasing assignment and prove a lower bound for ANY
 * packing of the same unsplittable items into equal-capacity windows.
 * A positive gap leaves optimality unresolved. No optimization solver runs.
 */
export function certifyPacking(lengths, capacity, plan, certificate = null) {
  verifyPacking(lengths, capacity, plan);
  const {count, threshold} = sizeBounds(lengths, capacity);
  const weight = certificate === null ? null : stepBound(lengths, capacity, certificate);
  const lowerBound = Math.max(plan.lowerBound, count.lowerBound, threshold.lowerBound, weight?.lowerBound ?? 0);
  if (lowerBound > plan.binCount) throw Error('Lower bound contradicts the packing.');
  return {volume: plan.lowerBound, count, threshold, weight, lowerBound,
    windows: plan.binCount, gap: plan.binCount - lowerBound, optimal: plan.binCount === lowerBound};
}
