// Apache-2.0
// Packed two-dimensional k-d tree. The caller's records and columns stay untouched.
const LEAF = 64;

function columns(xs, ys) {
  for (const values of [xs, ys]) {
    if (!(Array.isArray(values) || ArrayBuffer.isView(values)) ||
        !Number.isInteger(values.length) || values.length < 0) {
      throw new TypeError('Use an array or typed array for each coordinate column');
    }
  }
  if (xs.length !== ys.length) throw new RangeError('Coordinate columns must have equal lengths');
  if (xs.length > 0xffffffff) throw new RangeError('Point index supports at most 2^32 - 1 rows');
  return xs.length;
}

function validate(x, y, geographic) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError('Use finite numeric coordinates');
  if (geographic && (x < -180 || x > 180 || y < -90 || y > 90)) {
    throw new RangeError('Longitude must be within ±180 and latitude within ±90');
  }
}

function middle(a, b, c) {
  return a < b ? (b < c ? b : Math.max(a, c)) : (a < c ? a : Math.max(b, c));
}

function swap(x, y, ids, i, j) {
  const a = x[i], b = y[i], id = ids[i];
  x[i] = x[j]; y[i] = y[j]; ids[i] = ids[j];
  x[j] = a; y[j] = b; ids[j] = id;
}

// Move the median into the split without sorting both children. The pivot always
// occurs in the active range. A work budget limits repeated unbalanced partitions.
function partition(x, y, ids, axis, lo, mid, hi) {
  let budget = 6 * (hi - lo);
  while (hi - lo > 1) {
    budget -= hi - lo;
    if (budget < 0) {
      // A sorted scratch copy gives the exact split value. Put ties together
      // in one pass so even a large run of identical values ends the search.
      const pivot = axis.slice(lo, hi).sort()[mid - lo];
      let i = lo;
      while (i < hi) {
        if (axis[i] < pivot) swap(x, y, ids, i++, lo++);
        else if (axis[i] > pivot) swap(x, y, ids, i, --hi);
        else i++;
      }
      return;
    }
    const pivot = middle(axis[lo], axis[Math.floor((lo + hi) / 2)], axis[hi - 1]);
    let i = lo, j = hi - 1;
    while (i <= j) {
      while (axis[i] < pivot) i++;
      while (axis[j] > pivot) j--;
      if (i > j) break;
      swap(x, y, ids, i++, j--);
    }
    if (mid < j + 1) hi = j + 1;
    else if (mid > i) lo = i;
    else return;
  }
}

// Heap numbering makes the two child boxes implicit. The row interval of a
// fully contained box is consecutive, so counting it takes a single subtraction.
function build(x, y, ids, boxes, node, lo, hi) {
  let minX = x[lo], maxX = minX, minY = y[lo], maxY = minY;
  for (let i = lo + 1; i < hi; i++) {
    const a = x[i], b = y[i];
    if (a < minX) minX = a;
    if (a > maxX) maxX = a;
    if (b < minY) minY = b;
    if (b > maxY) maxY = b;
  }
  const offset = node * 4;
  boxes[offset] = minX; boxes[offset + 1] = minY;
  boxes[offset + 2] = maxX; boxes[offset + 3] = maxY;
  if (hi - lo <= LEAF || (minX === maxX && minY === maxY)) return;
  const mid = Math.floor((lo + hi) / 2);
  const axis = maxX - minX >= maxY - minY ? x : y;
  partition(x, y, ids, axis, lo, mid, hi);
  build(x, y, ids, boxes, node * 2 + 1, lo, mid);
  build(x, y, ids, boxes, node * 2 + 2, mid, hi);
}

// Sparse results use a short sort. Dense ones switch to one bit per input row
// so returning most of a large collection does not require a long sort.
function collect(size) {
  const small = [];
  const cutoff = Math.max(128, Math.floor(size / 256));
  let words;
  function mark(id) {
    words[id >>> 5] |= 1 << (id & 31);
  }
  return {
    add(id) {
      if (!words) {
        if (small.length < cutoff) { small.push(id); return; }
        words = new Uint32Array(Math.ceil(size / 32));
        for (const row of small) mark(row);
      }
      mark(id);
    },
    result(total) {
      if (!words) return small.sort((a, b) => a - b);
      const rows = new Array(total);
      let at = 0;
      for (let i = 0; i < words.length; i++) {
        let bits = words[i];
        while (bits) {
          rows[at++] = i * 32 + 31 - Math.clz32(bits & -bits);
          bits &= bits - 1;
        }
      }
      return rows;
    },
  };
}

function snapshot(xs, ys, geographic) {
  const size = columns(xs, ys);
  const x = new Float64Array(size), y = new Float64Array(size), ids = new Uint32Array(size);
  for (let i = 0; i < size; i++) {
    const a = xs[i], b = ys[i];
    validate(a, b, geographic);
    x[i] = a; y[i] = b; ids[i] = i;
  }
  return createIndex(x, y, ids, geographic);
}

function createIndex(x, y, ids, geographic) {
  const size = x.length;
  let leaves = 1;
  while (leaves * LEAF < size) leaves *= 2;
  const boxes = new Float64Array((2 * leaves - 1) * 4);
  if (size) build(x, y, ids, boxes, 0, 0, size);

  function visit(node, lo, hi, west, south, east, north, output) {
    const offset = node * 4;
    const x0 = boxes[offset], y0 = boxes[offset + 1];
    const x1 = boxes[offset + 2], y1 = boxes[offset + 3];
    if (x1 < west || x0 > east || y1 < south || y0 > north) return 0;
    if (x0 >= west && x1 <= east && y0 >= south && y1 <= north) {
      if (output) for (let i = lo; i < hi; i++) output.add(ids[i]);
      return hi - lo;
    }
    if (hi - lo <= LEAF) {
      let n = 0;
      for (let i = lo; i < hi; i++) {
        if (x[i] >= west && x[i] <= east && y[i] >= south && y[i] <= north) {
          n++;
          if (output) output.add(ids[i]);
        }
      }
      return n;
    }
    const mid = Math.floor((lo + hi) / 2);
    return visit(node * 2 + 1, lo, mid, west, south, east, north, output)
      + visit(node * 2 + 2, mid, hi, west, south, east, north, output);
  }

  function query(west, south, east, north, output) {
    validate(west, south, geographic);
    validate(east, north, geographic);
    if (north < south) throw new RangeError('Maximum y is below minimum y');
    if (west > east) {
      if (!geographic) throw new RangeError('Maximum x is below minimum x');
      // The two closed intervals are disjoint in the stored coordinate system.
      return visit(0, 0, size, west, south, 180, north, output)
        + visit(0, 0, size, -180, south, east, north, output);
    }
    return visit(0, 0, size, west, south, east, north, output);
  }
  return Object.freeze({
    size,
    count(west, south, east, north) {
      return query(west, south, east, north, null);
    },
    positions(west, south, east, north) {
      const output = collect(size);
      const total = query(west, south, east, north, output);
      return output.result(total);
    },
  });
}

/** Closed rectangles in ordinary x and y coordinates. */
export function indexPoints(xs, ys) {
  return snapshot(xs, ys, false);
}

/** Degrees in longitude, latitude order. West > east crosses the antimeridian. */
export function indexLonLat(longitudes, latitudes) {
  return snapshot(longitudes, latitudes, true);
}
