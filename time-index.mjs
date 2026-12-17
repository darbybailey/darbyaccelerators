// Apache-2.0
// All comparisons use integer UTC milliseconds. Records stay in the caller's storage.
function instant(value) {
  if (!Number.isSafeInteger(value)) throw new TypeError('Use safe integer timestamps in milliseconds');
  return value;
}
function validateRange(start, end) {
  instant(start);
  instant(end);
  if (end < start) throw new RangeError('End precedes start');
}

/** Count observations in [start, end] by scanning the input once. */
export function scanCount(times, start, end) {
  validateRange(start, end);
  let n = 0;
  for (const time of times) {
    instant(time);
    if (time >= start && time <= end) n++;
  }
  return n;
}

function bound(values, target, inclusiveRight) {
  let lo = 0, hi = values.length;
  while (lo < hi) {
    const mid = lo + ((hi - lo) >>> 1);
    if (values[mid] < target || (inclusiveRight && values[mid] === target)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// A sorted snapshot can use its existing row order. Otherwise keep a row permutation.
function chronological(ticks, order, strategy) {
  const sorted = order ? new Float64Array(ticks.length) : ticks;
  if (order) for (let i = 0; i < order.length; i++) sorted[i] = ticks[order[i]];
  return {
    order, strategy, indexBytes: sorted.byteLength + (order?.byteLength ?? 0),
    rank: (t, right) => bound(sorted, t, right),
    valueAt: i => sorted[i]
  };
}

function gcd(a, b) {
  while (b) { const r = a % b; a = b; b = r; }
  return a;
}

// Detect exact regular grids, including skipped days and duplicate observations.
// Decline sparse grids rather than allocating by the duration of a time span.
function lattice(ticks, min, max) {
  const span = max - min;
  if (!Number.isSafeInteger(span)) return null;
  const limit = Math.min(ticks.length * 2, 1048576);
  let step = span;
  if (span >= limit) {
    for (let i = 0; i < ticks.length; i++) {
      const delta = ticks[i] - min;
      if (delta % step) {
        step = gcd(step, delta);
        if (span / step >= limit) return null;
      }
    }
  } else step = 1;
  const slots = span / step + 1;
  const starts = new Uint32Array(slots + 1);
  const order = new Uint32Array(ticks.length);
  for (let i = 0; i < ticks.length; i++) starts[(ticks[i] - min) / step]++;
  for (let i = 1; i <= slots; i++) starts[i] += starts[i - 1];
  // Filling backwards turns cumulative ends into starts while preserving input ties.
  for (let i = ticks.length - 1; i >= 0; i--) order[--starts[(ticks[i] - min) / step]] = i;
  return {
    order, strategy: 'lattice', indexBytes: order.byteLength + starts.byteLength,
    rank(t, right) {
      if (t < min) return 0;
      if (t > max) return order.length;
      const delta = t - min, slot = Math.floor(delta / step);
      return starts[slot + (right || slot * step !== delta ? 1 : 0)];
    },
    valueAt(i) { return min + (bound(starts, i, true) - 1) * step; }
  };
}

// Stable least-significant-digit radix passes on a signed 54-bit integer.
// Bias only the 22-bit high word. Adding a bias directly to a timestamp would
// round some safe integers. Each pass uses a reusable 8 KiB counting table.
function radix(ticks, order) {
  const unit = 4294967296;
  const high = new Uint32Array(ticks.length);
  let variedLow = 0, variedHigh = 0;
  for (let i = 0; i < ticks.length; i++) {
    high[i] = Math.floor(ticks[i] / unit) + 2097152;
    variedLow |= ticks[i] ^ ticks[0];
    variedHigh |= high[i] ^ high[0];
  }
  const offsets = new Uint32Array(2048);
  let scratch = new Uint32Array(ticks.length);
  function pass(words, shift, varied) {
    if (((varied >>> shift) & 2047) === 0) return;
    offsets.fill(0);
    for (let i = 0; i < words.length; i++) offsets[(words[i] >>> shift) & 2047]++;
    let start = 0;
    for (let i = 0; i < offsets.length; i++) {
      const count = offsets[i];
      offsets[i] = start;
      start += count;
    }
    for (let i = 0; i < order.length; i++) {
      const pos = order[i];
      scratch[offsets[(words[pos] >>> shift) & 2047]++] = pos;
    }
    const temp = order;
    order = scratch;
    scratch = temp;
  }
  pass(ticks, 0, variedLow);
  pass(ticks, 11, variedLow);
  pass(ticks, 22, variedLow);
  pass(high, 0, variedHigh);
  pass(high, 11, variedHigh);
  return order;
}

// Copy the common fixed-length inputs without an intermediate array of boxed numbers.
// Fall back to Array.from for custom iterators, generators and array-like objects.
function snapshot(times) {
  const standard = (Array.isArray(times) && times[Symbol.iterator] === Array.prototype.values) ||
    (ArrayBuffer.isView(times) && times[Symbol.iterator] === Float64Array.prototype.values);
  if (!standard) return new Float64Array(Array.from(times, instant));
  if (times.length > 0xffffffff) throw new RangeError('Too many timestamps for 32-bit row positions');
  const ticks = new Float64Array(times.length);
  for (let i = 0; i < ticks.length; i++) ticks[i] = instant(times[i]);
  return ticks;
}

function build(ticks) {
  const n = ticks.length;
  let sorted = true, min = ticks[0], max = ticks[0];
  for (let i = 1; i < n; i++) {
    const x = ticks[i];
    if (x < max) sorted = false;
    if (x < min) min = x;
    if (x > max) max = x;
  }
  if (sorted) return chronological(ticks, null, 'sorted');
  if (n >= 64) {
    const grid = lattice(ticks, min, max);
    if (grid) return grid;
  }
  const order = new Uint32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  if (n < 1024) {
    order.sort((a, b) => ticks[a] - ticks[b] || a - b);
    return chronological(ticks, order, 'comparison');
  }
  return chronological(ticks, radix(ticks, order), 'radix');
}

function iterable(values) {
  if (typeof values?.[Symbol.iterator] !== 'function') throw new TypeError('Expected an iterable');
  return values;
}

/** Snapshot timestamps. Rebuild after appending, reordering or retiming records. */
export function indexTimes(times) {
  const ticks = snapshot(times);
  return queries(build(ticks), ticks.length);
}

function queries({order, strategy, rank, valueAt, indexBytes}, size) {
  const position = i => order ? order[i] : i;
  function count(start, end) {
    validateRange(start, end);
    return rank(end, true) - rank(start, false);
  }
  return Object.freeze({
    size, strategy, indexBytes, count,
    /** Original row positions, chronological, stable on ties. Both ends included. */
    positions(start, end) {
      validateRange(start, end);
      const lo = rank(start, false), hi = rank(end, true);
      const result = new Array(hi - lo);
      for (let i = lo; i < hi; i++) result[i - lo] = position(i);
      return result;
    },
    /** One inclusive count per [start, end] pair, in query order. */
    counts(windows) {
      function answer(pair) {
        if (pair?.length !== 2) throw new TypeError('Expected [start, end] pairs');
        return count(pair[0], pair[1]);
      }
      if (Array.isArray(windows) && windows[Symbol.iterator] === Array.prototype.values) {
        const answers = new Uint32Array(windows.length);
        for (let i = 0; i < windows.length; i++) answers[i] = answer(windows[i]);
        return answers;
      }
      // Map as we consume generators, which may reuse a single scratch pair.
      return new Uint32Array(Array.from(iterable(windows), answer));
    },
    /** Adjacent bins are half open, so events on shared boundaries count once. */
    histogram(edges) {
      const points = snapshot(iterable(edges));
      if (points.length < 2) throw new RangeError('Use at least two bin edges');
      const bins = new Uint32Array(points.length - 1);
      let previous = rank(points[0], false);
      for (let i = 1; i < points.length; i++) {
        if (points[i] <= points[i - 1]) throw new RangeError('Bin edges must increase');
        const next = rank(points[i], false);
        bins[i - 1] = next - previous;
        previous = next;
      }
      return bins;
    },
    /** Return a row position, preferring earlier times then input order. Empty gives -1. */
    nearest(t) {
      instant(t);
      if (!size) return -1;
      const i = rank(t, false);
      if (i === 0) return position(0);
      const earlier = valueAt(i - 1);
      if (i < size && valueAt(i) - t < t - earlier) return position(i);
      return position(rank(earlier, false));
    }
  });
}
