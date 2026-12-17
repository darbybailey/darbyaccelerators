// Apache-2.0
// Compact data for a segment-aware causal kernel. Window boundaries alone
// do not isolate examples. Never pass the flat token array as one prompt.
import {verifyPacking} from './pack.mjs';

const DEFAULT_BYTES = 64 * 1024 * 1024;
const LIMIT = 0x7fffffff;
const array = x => Array.isArray(x) || (ArrayBuffer.isView(x) && Number.isSafeInteger(x.length));
const sizeOf = (tokens, rows, windows) => 9 * tokens + 4 * (3 * rows + 2 * windows + 3);

function requireValid(ok, reason) {
  if (!ok) throw new RangeError('Invalid segmented layout. ' + reason);
}

function inspect(rows, plan, maxBytes) {
  requireValid(Number.isSafeInteger(maxBytes) && maxBytes >= 0 && maxBytes <= LIMIT, 'Invalid byte bound');
  requireValid(Array.isArray(rows) && plan && Array.isArray(plan.bins), 'Expected rows and a packing plan');
  const n = rows.length, windows = plan.bins.length;
  // Even the smallest valid row contains one token. Reject large inputs
  // before allocating verification scratch or processing the plan.
  requireValid(sizeOf(n, n, windows) <= maxBytes, 'Byte bound exceeded');
  const lengths = new Uint32Array(n);
  let total = 0, longest = 0;
  for (let i = 0; i < n; i++) {
    const row = rows[i];
    requireValid(array(row) && row.length > 0, 'Expected nonempty token rows');
    total += row.length;
    requireValid(sizeOf(total, n, windows) <= maxBytes, 'Byte bound exceeded');
    lengths[i] = row.length;
    longest = Math.max(longest, row.length);
  }
  verifyPacking(lengths, plan.capacity, plan);
  return {n, windows, total, longest, bytes: sizeOf(total, n, windows)};
}

function token(value) {
  requireValid(Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff, 'Expected a uint32 token');
  return value;
}

/** Construct a compact, unpadded batch. maxBytes bounds returned typed storage. */
export function buildLayout(rows, plan, {maxBytes = DEFAULT_BYTES} = {}) {
  const {n, windows, total, longest, bytes} = inspect(rows, plan, maxBytes);
  const tokens = new Uint32Array(total), positionIds = new Uint32Array(total);
  const lossMask = new Uint8Array(total);
  const cuSeqlens = new Int32Array(n + 1);
  const windowOffsets = new Uint32Array(windows + 1), windowSegments = new Uint32Array(windows + 1);
  const rowToSegment = new Uint32Array(n), segmentToRow = new Uint32Array(n);
  let offset = 0, segment = 0;
  for (let w = 0; w < windows; w++) {
    for (const id of plan.bins[w]) {
      const row = rows[id];
      rowToSegment[id] = segment;
      segmentToRow[segment] = id;
      for (let j = 0; j < row.length; j++) {
        tokens[offset] = token(row[j]);
        positionIds[offset] = j;
        // Forward target at t is token[t+1]. Never score a segment's last logit.
        lossMask[offset] = Number(j + 1 < row.length);
        offset++;
      }
      cuSeqlens[++segment] = offset;
    }
    windowOffsets[w + 1] = offset;
    windowSegments[w + 1] = segment;
  }
  return {
    capacity: plan.capacity, itemCount: n, binCount: windows, totalTokens: total,
    maxSeqlen: longest, byteLength: bytes, tokens, positionIds, lossMask, cuSeqlens,
    windowOffsets, windowSegments, rowToSegment, segmentToRow,
  };
}

function validate(layout) {
  requireValid(layout && typeof layout === 'object', 'Missing layout');
  const {itemCount: n, binCount: b, totalTokens: t, capacity, byteLength,
    tokens, positionIds, lossMask, cuSeqlens: cuts, windowOffsets: starts,
    windowSegments: groups, rowToSegment, segmentToRow} = layout;
  requireValid([n, b, t].every(x => Number.isSafeInteger(x) && x >= 0) && b <= n && n <= t &&
    Number.isSafeInteger(capacity) && capacity > 0 && byteLength === sizeOf(t, n, b) &&
    byteLength <= LIMIT, 'Invalid dimensions');
  for (const [buffer, Type, length] of [
    [tokens, Uint32Array, t], [positionIds, Uint32Array, t], [lossMask, Uint8Array, t],
    [cuts, Int32Array, n + 1], [starts, Uint32Array, b + 1], [groups, Uint32Array, b + 1],
    [rowToSegment, Uint32Array, n], [segmentToRow, Uint32Array, n],
  ]) requireValid(buffer instanceof Type && buffer.length === length, 'Incorrect buffer type or length');
  requireValid(cuts[0] === 0 && starts[0] === 0 && groups[0] === 0 &&
    cuts[n] === t && starts[b] === t && groups[b] === n, 'Invalid endpoints');
  let longest = 0;
  for (let s = 0; s < n; s++) {
    const a = cuts[s], z = cuts[s + 1], id = segmentToRow[s];
    requireValid(z > a && z <= t && id < n && rowToSegment[id] === s, 'Invalid segment or row mapping');
    longest = Math.max(longest, z - a);
    for (let k = a; k < z; k++) {
      requireValid(positionIds[k] === k - a && lossMask[k] === Number(k + 1 < z),
        'Incorrect position or next-token boundary');
    }
  }
  requireValid(layout.maxSeqlen === longest, 'Incorrect longest segment');
  for (let w = 0; w < b; w++) {
    requireValid(groups[w + 1] > groups[w] && groups[w + 1] <= n &&
      starts[w + 1] === cuts[groups[w + 1]] && starts[w + 1] - starts[w] <= capacity,
      'Window splits a segment or exceeds capacity');
  }
}

/** Check structural consistency, plan identity and every original token. */
export function verifyLayout(rows, plan, layout) {
  const {n, windows, total} = inspect(rows, plan, LIMIT);
  requireValid(layout?.itemCount === n && layout.binCount === windows &&
    layout.totalTokens === total && layout.capacity === plan.capacity, 'Plan dimensions differ');
  validate(layout);
  let s = 0;
  for (let w = 0; w < windows; w++) {
    for (const id of plan.bins[w]) {
      const a = layout.cuSeqlens[s];
      requireValid(layout.segmentToRow[s] === id &&
        layout.cuSeqlens[s + 1] - a === rows[id].length, 'Row assignment differs');
      for (let j = 0; j < rows[id].length; j++)
        requireValid(layout.tokens[a + j] === token(rows[id][j]), 'Token differs from source');
      s++;
    }
    requireValid(layout.windowSegments[w + 1] === s, 'Window differs from plan');
  }
  return true;
}

/** Return separate copies in source row order. Use verifyLayout to check identity. */
export function restoreRows(layout) {
  validate(layout);
  const {tokens, rowToSegment, cuSeqlens} = layout;
  return Array.from(rowToSegment, s => tokens.slice(cuSeqlens[s], cuSeqlens[s + 1]));
}
