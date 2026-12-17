// Apache-2.0
// Each row has one category in each column. Categories in the same column
// are disjoint, so a union's size is known before any bits are copied.
const empty = Object.freeze({size: 0, rows: [], bits: null});

function entries(record) {
  if (!record || typeof record !== 'object' ||
      (Object.getPrototypeOf(record) !== Object.prototype && Object.getPrototypeOf(record) !== null))
    throw new TypeError('Expected a plain record of named fields');
  const pairs = [];
  for (const key of Reflect.ownKeys(record)) {
    const desc = Object.getOwnPropertyDescriptor(record, key);
    if (typeof key !== 'string' || !desc.enumerable || !Object.hasOwn(desc, 'value'))
      throw new TypeError('Fields must be enumerable string keys with data values');
    pairs.push([key, desc.value]);
  }
  return pairs;
}

function category(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' ||
      Number.isFinite(value)) return value;
  throw new TypeError('Use a string, boolean, finite number or null as a category');
}

function mark(bits, row) {
  bits[row >>> 5] |= 1 << (row & 31);
}

function dense(rows, words) {
  const bits = new Uint32Array(words);
  for (const row of rows) mark(bits, row);
  return bits;
}

function indexColumn(column, words) {
  const map = new Map();
  for (let row = 0; row < column.length; row++) {
    if (Array.isArray(column) && !Object.hasOwn(column, row))
      throw new TypeError('Columns cannot have missing cells');
    const key = category(column[row]);
    let post = map.get(key);
    // One-off labels occupy a single Map entry, with no separate buffer.
    if (post === undefined) {
      map.set(key, row);
      continue;
    }
    if (typeof post === 'number') {
      post = {size: 1, rows: [post], bits: null};
      map.set(key, post);
    }
    post.size++;
    if (post.bits) {
      mark(post.bits, row);
    } else {
      post.rows.push(row);
      // Convert once the row list would cost as many uint32s as a bitmap.
      if (post.size >= words) {
        post.bits = dense(post.rows, words);
        post.rows = null;
      }
    }
  }
  for (const post of map.values()) {
    if (typeof post !== 'number' && post.rows) post.rows = new Uint32Array(post.rows);
  }
  return map;
}

function lookup(map, value) {
  const post = map.get(category(value));
  if (post === undefined) return empty;
  return typeof post === 'number' ? {size: 1, rows: [post], bits: null} : post;
}

function union(map, values, words, n, countOnly) {
  if (!Array.isArray(values)) return lookup(map, values);
  if (values.length === 1) return lookup(map, values[0]);
  const parts = [];
  let size = 0;
  for (const value of new Set(values)) {
    const post = lookup(map, value);
    if (post.size) {
      parts.push(post);
      size += post.size;
    }
  }
  if (!parts.length) return empty;
  if (parts.length === 1) return parts[0];
  // No union allocation for a single-field count or an unrestricted field.
  if (countOnly || size === n) return {size};
  if (size < words) {
    // Every input is sparse since their combined size is below the cutoff.
    const rows = new Uint32Array(size);
    let at = 0;
    for (const part of parts) {
      rows.set(part.rows, at);
      at += part.size;
    }
    return {size, rows: rows.sort(), bits: null};
  }
  const bits = new Uint32Array(words);
  for (const part of parts) {
    if (part.bits) {
      for (let i = 0; i < words; i++) bits[i] |= part.bits[i];
    } else {
      for (const row of part.rows) mark(bits, row);
    }
  }
  return {size, rows: null, bits};
}

function rowSet(rows, n, words) {
  if (!rows || typeof rows === 'string' || typeof rows[Symbol.iterator] !== 'function')
    throw new TypeError('Use an iterable of row numbers or a subset from this index');
  let seen = new Set(), bits = null, size = 0;
  for (const row of rows) {
    if (!Number.isSafeInteger(row) || row < 0 || row >= n)
      throw new RangeError('Row number outside the snapshot');
    if (bits) {
      const mask = 1 << (row & 31);
      if (!(bits[row >>> 5] & mask)) {
        bits[row >>> 5] |= mask;
        size++;
      }
    } else {
      seen.add(row);
      size = seen.size;
      if (size >= words) {
        bits = dense(seen, words);
        seen = null;
      }
    }
  }
  return {size, rows: bits ? null : Uint32Array.from(seen).sort(), bits};
}

function has(rows, row) {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid] < row) lo = mid + 1;
    else hi = mid;
  }
  return rows[lo] === row;
}

function popcount(word) {
  word -= (word >>> 1) & 0x55555555;
  word = (word & 0x33333333) + ((word >>> 2) & 0x33333333);
  return Math.imul((word + (word >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

function intersect(filters, n, positions) {
  if (!filters.length) return positions ? Array.from({length: n}, (_, i) => i) : n;
  if (filters.length === 1 && !positions) return filters[0].size;
  const result = positions ? [] : null;
  // Sparse lists are smaller than bitmaps by construction. Prefer a sparse
  // singleton when it ties a one-row bitmap on a small snapshot.
  filters.sort((a, b) => a.size - b.size || Number(!!a.bits) - Number(!!b.bits));
  const first = filters[0];
  if (first.size === 0) return result ?? 0;
  let count = 0;
  if (first.rows) {
    candidate: for (const row of first.rows) {
      for (let i = 1; i < filters.length; i++) {
        const f = filters[i];
        if (f.bits ? !(f.bits[row >>> 5] & (1 << (row & 31))) : !has(f.rows, row))
          continue candidate;
      }
      if (positions) result.push(row);
      else count++;
    }
  } else {
    for (let w = 0; w < first.bits.length; w++) {
      let mask = first.bits[w];
      for (let i = 1; mask && i < filters.length; i++) mask &= filters[i].bits[w];
      if (positions) {
        while (mask) {
          result.push(32 * w + 31 - Math.clz32(mask & -mask));
          mask &= mask - 1;
        }
      } else {
        count += popcount(mask);
      }
    }
  }
  return result ?? count;
}

/** Snapshot equal-length category columns. Query in original row coordinates. */
export function indexFacets(columns) {
  const fields = entries(columns);
  if (!fields.length) throw new TypeError('Supply at least one column');
  const maps = new Map(), subsets = new WeakMap();
  let n, words;
  for (const [name, column] of fields) {
    if (!(Array.isArray(column) || ArrayBuffer.isView(column)) ||
        !Number.isSafeInteger(column.length) || column.length < 0 || column.length > 0xffffffff)
      throw new TypeError('Each column must be an array or numeric typed array');
    n ??= column.length;
    words ??= Math.ceil(n / 32);
    if (column.length !== n) throw new RangeError('Columns must have equal lengths');
    maps.set(name, indexColumn(column, words));
  }

  function run(filters, rows, positions) {
    const selected = [];
    const pairs = entries(filters);
    const countOnly = !positions && rows === undefined && pairs.length === 1;
    for (const [field, values] of pairs) {
      const map = maps.get(field);
      if (!map) throw new RangeError('Unknown facet field');
      const post = union(map, values, words, n, countOnly);
      if (post.size !== n) selected.push(post);
    }
    if (rows !== undefined) {
      const post = subsets.get(rows) ?? rowSet(rows, n, words);
      if (post.size !== n) selected.push(post);
    }
    return intersect(selected, n, positions);
  }
  return Object.freeze({
    size: n,
    count(filters = {}, rows) { return run(filters, rows, false); },
    positions(filters = {}, rows) { return run(filters, rows, true); },
    subset(rows) {
      const post = rowSet(rows, n, words);
      const token = Object.freeze({size: post.size});
      subsets.set(token, post);
      return token;
    },
  });
}
