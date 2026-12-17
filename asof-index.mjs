// SPDX-License-Identifier: Apache-2.0
// An event date and the date the observation became available are independent.
function instant(x) {
  if (!Number.isSafeInteger(x)) throw new TypeError('Use safe integer timestamps in milliseconds');
  return x === 0 ? 0 : x;
}

function snapshot(input) {
  if (input == null || typeof input === 'string' || typeof input[Symbol.iterator] !== 'function') {
    throw new TypeError('Expected an iterable of timestamps');
  }
  if (input.length > 0xffffffff) throw new RangeError('Too many observations');
  const out = Float64Array.from(input, instant);
  if (out.length > 0xffffffff) throw new RangeError('Too many observations');
  return out;
}

function ordered(a) {
  for (let i = 1; i < a.length; i++) if (a[i] < a[i - 1]) return false;
  return true;
}

// lower bound by default, upper bound with right=true. No timestamp arithmetic.
function bound(a, x, right = false) {
  let lo = 0, hi = a.length;
  while (lo < hi) {
    const mid = lo + ((hi - lo) >>> 1);
    if (a[mid] < x || (right && a[mid] === x)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function sortedAxis(a) {
  const axis = a.slice().sort();
  let size = 0;
  for (const value of axis) if (size === 0 || axis[size - 1] !== value) axis[size++] = value;
  return size === axis.length ? axis : axis.slice(0, size);
}

function popcount(word) {
  word -= (word >>> 1) & 0x55555555;
  word = (word & 0x33333333) + ((word >>> 2) & 0x33333333);
  return Math.imul((word + (word >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

// Each pair holds the number of ones in preceding words and the next 32 bits.
// The extra pair also makes rank(n) valid for a length divisible by 32.
function rank(level, i) {
  const word = (i >>> 5) * 2;
  return level[word] + popcount(level[word + 1] & ~(-1 << (i & 31)));
}

function matrix(available) {
  const axis = sortedAxis(available);
  const n = available.length;
  const Codes = axis.length <= 256 ? Uint8Array : axis.length <= 65536 ? Uint16Array : Uint32Array;
  const codes = new Codes(n);
  for (let i = 0; i < n; i++) codes[i] = bound(axis, available[i]);
  const levels = Array(32 - Math.clz32(axis.length - 1));
  let current = codes, next = new Codes(n);
  for (let bit = levels.length - 1; bit >= 0; bit--) {
    const level = new Uint32Array(2 * (Math.ceil(n / 32) + 1));
    let ones = 0;
    for (let i = 0; i < n; i++) {
      const word = (i >>> 5) * 2;
      if ((i & 31) === 0) level[word] = ones;
      const value = (current[i] >>> bit) & 1;
      level[word + 1] |= value << (i & 31);
      ones += value;
    }
    level[level.length - 2] = ones;
    const zeros = n - ones;
    levels[bit] = {level, zeros};
    if (bit === 0) break;
    // Stable partition makes each child of a contiguous query interval contiguous.
    let zero = 0, one = zeros;
    for (let i = 0; i < n; i++) {
      const code = current[i];
      next[((code >>> bit) & 1) ? one++ : zero++] = code;
    }
    const spare = current === codes ? new Codes(n) : current;
    current = next;
    next = spare;
  }
  return {axis, codes, levels};
}

// Count codes strictly below limit within [lo, hi).
function below(levels, lo, hi, limit) {
  let count = 0;
  for (let bit = levels.length - 1; bit >= 0 && lo < hi; bit--) {
    const {level, zeros} = levels[bit];
    const left = rank(level, lo), right = rank(level, hi);
    if ((limit >>> bit) & 1) {
      count += (hi - lo) - (right - left);
      lo = zeros + left;
      hi = zeros + right;
    } else {
      lo -= left;
      hi -= right;
    }
  }
  return count;
}

function select(levels, lo, hi, k) {
  let code = 0;
  for (let bit = levels.length - 1; bit >= 0; bit--) {
    const {level, zeros} = levels[bit];
    const left = rank(level, lo), right = rank(level, hi);
    const zeroCount = (hi - lo) - (right - left);
    if (k < zeroCount) {
      lo -= left;
      hi -= right;
    } else {
      code += 2 ** bit;
      k -= zeroCount;
      lo = zeros + left;
      hi = zeros + right;
    }
  }
  return code;
}

function prepare(eventTimes, availableTimes) {
  let events = snapshot(eventTimes);
  let available = availableTimes === eventTimes ? events : snapshot(availableTimes);
  const n = events.length;
  if (available.length !== n) throw new RangeError('Timestamp columns must have equal lengths');
  let order = null;
  if (!ordered(events)) {
    order = new Uint32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    order.sort((a, b) => events[a] - events[b] || a - b);
    const sorted = new Float64Array(n);
    const aligned = events === available ? sorted : new Float64Array(n);
    for (let i = 0; i < n; i++) {
      sorted[i] = events[order[i]];
      aligned[i] = available[order[i]];
    }
    events = sorted;
    available = aligned;
  }
  if (ordered(available)) return {events, order, axis: available, codes: null, levels: []};
  return {events, order, ...matrix(available)};
}

function validate(start, end) {
  if (instant(start) > instant(end)) throw new RangeError('End precedes start');
}

/**
 * Snapshot two parallel timestamp columns. Count each row independently when its
 * event lies in [start, end] and its availability is at or before cutoff.
 */
export function indexAsOf(eventTimes, availableTimes) {
  const {events, order, axis, codes, levels} = prepare(eventTimes, availableTimes);
  const bytes = events.byteLength + (order?.byteLength ?? 0) + (axis === events ? 0 : axis.byteLength)
    + (codes?.byteLength ?? 0) + levels.reduce((n, item) => n + item.level.byteLength, 0);

  function count(start, end, cutoff) {
    validate(start, end);
    instant(cutoff);
    const lo = bound(events, start), hi = bound(events, end, true);
    if (lo === hi || cutoff < axis[0]) return 0;
    if (cutoff >= axis[axis.length - 1]) return hi - lo;
    const limit = bound(axis, cutoff, true);
    if (!codes) return Math.max(0, Math.min(hi, limit) - lo);
    return below(levels, lo, hi, limit);
  }

  return Object.freeze({
    size: events.length,
    bytes,
    count,
    counts(windows) {
      if (windows == null || typeof windows[Symbol.iterator] !== 'function' || typeof windows === 'string') {
        throw new TypeError('Expected an iterable of query triples');
      }
      const results = [];
      for (const row of windows) {
        if ((!Array.isArray(row) && !ArrayBuffer.isView(row)) || row.length !== 3) {
          throw new TypeError('Each query needs [start, end, cutoff]');
        }
        results.push(count(row[0], row[1], row[2]));
      }
      return Uint32Array.from(results);
    },
    // Exact inverse count. Tied rows occupy distinct ranks.
    availableAt(start, end, k) {
      validate(start, end);
      if (!Number.isSafeInteger(k) || k < 0) throw new RangeError('Rank must be a nonnegative safe integer');
      const lo = bound(events, start), hi = bound(events, end, true);
      if (k >= hi - lo) return null;
      return axis[codes ? select(levels, lo, hi, k) : lo + k];
    },
    positions(start, end, cutoff) {
      validate(start, end);
      instant(cutoff);
      const lo = bound(events, start);
      let hi = bound(events, end, true);
      const limit = bound(axis, cutoff, true);
      const result = [];
      if (!limit) return result;
      if (!codes) hi = Math.min(hi, limit);
      for (let i = lo; i < hi; i++) {
        if (!codes || codes[i] < limit) result.push(order ? order[i] : i);
      }
      return result;
    },
  });
}
