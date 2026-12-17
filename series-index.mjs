// Apache-2.0
// Peak-preserving time bins. See SERIES.md for the exact discrete-time contract.
const BLOCK = 16;
const MAX_PIXELS = 1 << 20;

function column(a) {
  return Array.isArray(a) || (ArrayBuffer.isView(a) && Number.isInteger(a.length));
}
function checkTime(t) {
  if (!Number.isSafeInteger(t)) throw new TypeError('Expected a safe integer timestamp');
}
function checkBounds(start, end) {
  checkTime(start);
  checkTime(end);
  if (end < start) throw new RangeError('End precedes start');
}

/**
 * Snapshot a nondecreasing column of integer times and a matching column of
 * finite values. Returned positions always refer to the original input.
 */
export function indexSeries(times, values) {
  if (!column(times) || !column(values)) throw new TypeError('Expected arrays or typed arrays');
  const size = times.length;
  if (size !== values.length) throw new RangeError('Column lengths differ');
  if (size > 0xffffffff) throw new RangeError('Too many rows for 32-bit positions');
  const x = new Float64Array(size);
  const y = new Float64Array(size);
  let stride = 0;
  for (let i = 0; i < size; i++) {
    const t = times[i], v = values[i];
    checkTime(t);
    if (!Number.isFinite(v)) throw new TypeError('Expected finite numeric values');
    if (i && t < x[i - 1]) throw new RangeError('Times must be nondecreasing');
    if (i === 1) stride = t - x[0];
    if (stride && i > 1 && t - x[i - 1] !== stride) stride = 0;
    x[i] = t;
    y[i] = v;
  }
  if (!Number.isSafeInteger(x[size - 1] - x[0])) stride = 0;

  // Keep the earlier original position on every tie, even if a query visits
  // the right-hand subtree first. No sentinels or padding to a power of two.
  function smaller(a, b) {
    return y[a] < y[b] || (y[a] === y[b] && a < b) ? a : b;
  }
  function larger(a, b) {
    return y[a] > y[b] || (y[a] === y[b] && a < b) ? a : b;
  }
  const blocks = Math.ceil(size / BLOCK);
  const low = new Uint32Array(2 * blocks), high = new Uint32Array(2 * blocks);
  for (let b = 0; b < blocks; b++) {
    let min = b * BLOCK, max = min;
    const end = Math.min(size, min + BLOCK);
    for (let i = min + 1; i < end; i++) {
      if (y[i] < y[min]) min = i;
      if (y[i] > y[max]) max = i;
    }
    low[blocks + b] = min;
    high[blocks + b] = max;
  }
  for (let b = blocks - 1; b > 0; b--) {
    low[b] = smaller(low[2 * b], low[2 * b + 1]);
    high[b] = larger(high[2 * b], high[2 * b + 1]);
  }

  function lower(t, left = 0, right = size) {
    if (stride) {
      if (t <= x[0]) return 0;
      if (t > x[size - 1]) return size;
      return Math.ceil((t - x[0]) / stride);
    }
    while (left < right) {
      const mid = left + ((right - left) >>> 1);
      if (x[mid] < t) left = mid + 1;
      else right = mid;
    }
    return left;
  }
  const upper = end => end === Number.MAX_SAFE_INTEGER ? size : lower(end + 1);

  // Nonempty, half-open row interval. Scan only the two partial edge blocks.
  function extrema(first, stop) {
    let min = first, max = first;
    while (first < stop && first % BLOCK) {
      min = smaller(min, first);
      max = larger(max, first);
      first++;
    }
    while (stop > first && stop % BLOCK) {
      stop--;
      min = smaller(min, stop);
      max = larger(max, stop);
    }
    if (first < stop) {
      let a = blocks + first / BLOCK, b = blocks + stop / BLOCK;
      while (a < b) {
        if (a & 1) {
          min = smaller(min, low[a]);
          max = larger(max, high[a]);
          a++;
        }
        if (b & 1) {
          b--;
          min = smaller(min, low[b]);
          max = larger(max, high[b]);
        }
        a >>>= 1;
        b >>>= 1;
      }
    }
    return { min, max };
  }

  function range(start, end) {
    checkBounds(start, end);
    const first = lower(start), stop = upper(end);
    return first === stop ? null : extrema(first, stop);
  }

  function envelope(start, end, pixels) {
    checkBounds(start, end);
    if (!Number.isInteger(pixels)) throw new TypeError('Expected an integer pixel count');
    if (pixels < 1 || pixels > MAX_PIXELS) throw new RangeError('Pixel count must be 1 to 1048576');
    let first = lower(start);
    const stop = upper(end);
    const out = new Uint32Array(Math.min(2 * pixels, stop - first));
    if (first === stop) return out;
    let written = 0;
    function emit(min, max) {
      out[written++] = Math.min(min, max);
      if (min !== max) out[written++] = Math.max(min, max);
    }

    // Bin(t) = floor((t - start) * pixels / span). A safe integer numerator
    // keeps round-off strictly below one unit in that numerator.
    const span = end - start + 1;
    const fast = Number.isSafeInteger(span * pixels);
    // The crossover is a heuristic. Regular spacing makes boundary lookups
    // cheaper. The two paths implement identical bins and tie rules.
    if (fast && stop - first <= (stride ? 64 : 128) * pixels) {
      // Tight zoom. Visit the visible rows once. Compute a new time boundary
      // only when crossing a pixel, even if many rows share one timestamp.
      while (first < stop) {
        let min = first, max = first;
        const k = Math.floor((x[first] - start) * pixels / span) + 1;
        const edge = start + Math.ceil(k * span / pixels);
        first++;
        while (first < stop && x[first] < edge) {
          if (y[first] < y[min]) min = first;
          else if (y[first] > y[max]) max = first;
          first++;
        }
        emit(min, max);
      }
    } else {
      // Jump directly to the first timestamp outside the current occupied
      // bin. Sparse gaps cost no work, even for a very wide coordinate range.
      const origin = fast ? 0n : BigInt(start);
      const width = fast ? 0n : BigInt(end) - origin + 1n;
      const scale = fast ? 0n : BigInt(pixels);
      while (first < stop) {
        let after;
        if (fast) {
          const k = Math.floor((x[first] - start) * pixels / span) + 1;
          after = k === pixels ? stop : lower(start + Math.ceil(k * span / pixels), first + 1, stop);
        } else {
          const k = (BigInt(x[first]) - origin) * scale / width + 1n;
          const offset = (k * width + scale - 1n) / scale;
          after = offset >= width ? stop : lower(Number(origin + offset), first + 1, stop);
        }
        const { min, max } = extrema(first, after);
        emit(min, max);
        first = after;
      }
    }
    return written === out.length ? out : out.slice(0, written);
  }

  return Object.freeze({ size, range, envelope });
}
