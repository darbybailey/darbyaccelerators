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

/** Return the number of observations in [start, end], scanning the input once. */
export function scanCount(times, start, end) {
  validateRange(start, end);
  let n = 0;
  for (const time of times) {
    instant(time);
    if (time >= start && time <= end) n++;
  }
  return n;
}

/**
 * Snapshot the timestamps, sorted ascending with ties in original position order.
 * count() is O(log n). positions() is O(log n + k) for k returned positions.
 * Rebuild after adding, removing, reordering, or retiming records.
 */
export function indexTimes(times) {
  const ticks = Array.from(times, instant);
  const order = ticks.map((_, i) => i).sort((a, b) => ticks[a] - ticks[b] || a - b);
  function bound(t, inclusiveRight) {
    let lo = 0, hi = order.length;
    while (lo < hi) {
      const mid = lo + Math.floor((hi - lo) / 2);
      const value = ticks[order[mid]];
      if (value < t || (inclusiveRight && value === t)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  return Object.freeze({
    size: order.length,
    count(start, end) {
      validateRange(start, end);
      return bound(end, true) - bound(start, false);
    },
    positions(start, end) {
      validateRange(start, end);
      return order.slice(bound(start, false), bound(end, true));
    },
  });
}
