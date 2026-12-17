// Apache-2.0
// Best-fit decreasing on indivisible lengths. No token data is needed.
function input(lengths, capacity) {
  if (!Number.isSafeInteger(capacity)) throw new TypeError('Capacity must be a safe integer');
  if (capacity <= 0) throw new RangeError('Capacity must be positive');
  if ((!Array.isArray(lengths) && !ArrayBuffer.isView(lengths)) ||
      !Number.isSafeInteger(lengths.length) || lengths.length < 0 || lengths.length > 0xffffffff)
    throw new TypeError('Use an array or numeric typed array of lengths');
  const data = new Float64Array(lengths.length);
  let total = 0, min = Infinity, max = 0, ordered = true;
  for (let row = 0; row < data.length; row++) {
    const length = lengths[row];
    if (!Number.isSafeInteger(length)) throw new TypeError('Each length must be a safe integer');
    if (length <= 0 || length > capacity) throw new RangeError('Length outside the window capacity');
    total += length;
    if (!Number.isSafeInteger(total)) throw new RangeError('Token total exceeds safe integer range');
    data[row] = length;
    if (row && length > data[row - 1]) ordered = false;
    min = Math.min(min, length);
    max = Math.max(max, length);
  }
  return {data, total, min, max, ordered};
}

function decreasing({data, min, max, ordered}) {
  if (ordered) return null;
  const order = new Uint32Array(data.length);
  // Bucket only compact observed spans. A large capacity alone costs nothing.
  const span = max - min + 1;
  if (span <= Math.min(2 * data.length, 1 << 20)) {
    const offsets = new Uint32Array(span);
    for (let i = 0; i < data.length; i++) offsets[max - data[i]]++;
    let head = 0;
    for (let i = 0; i < span; i++) {
      const size = offsets[i];
      offsets[i] = head;
      head += size;
    }
    for (let i = 0; i < data.length; i++) order[offsets[max - data[i]]++] = i;
    return order;
  }
  for (let i = 0; i < data.length; i++) order[i] = i;
  return order.sort((a, b) => data[b] - data[a] || a - b);
}

function precedes(a, b, used, fullest) {
  if (used[a] === used[b]) return a < b;
  return fullest ? used[a] > used[b] : used[a] < used[b];
}

function push(heap, id, used, fullest) {
  let i = heap.length;
  while (i > 0) {
    const parent = (i - 1) >>> 1;
    if (!precedes(id, heap[parent], used, fullest)) break;
    heap[i] = heap[parent];
    i = parent;
  }
  heap[i] = id;
}

function pop(heap, used, fullest) {
  const root = heap[0], tail = heap.pop();
  if (heap.length) {
    let i = 0;
    while (2 * i + 1 < heap.length) {
      let child = 2 * i + 1;
      if (child + 1 < heap.length && precedes(heap[child + 1], heap[child], used, fullest))
        child++;
      if (!precedes(heap[child], tail, used, fullest)) break;
      heap[i] = heap[child];
      i = child;
    }
    heap[i] = tail;
  }
  return root;
}

/** Place each row once. Ties prefer earlier rows, then earlier opened bins. */
export function packLengths(lengths, capacity) {
  const snapshot = input(lengths, capacity);
  const {data, total, min} = snapshot;
  const order = decreasing(snapshot);
  const bins = [], used = [], ready = [], waiting = [];
  for (let i = 0; i < data.length; i++) {
    const row = order ? order[i] : i;
    const length = data[row];
    const maxUsed = capacity - length;
    // As lengths decrease, more waiting bins can fit. Transfer each exactly
    // when it becomes eligible again. The fullest ready bin is the best fit.
    while (waiting.length && used[waiting[0]] <= maxUsed)
      push(ready, pop(waiting, used, false), used, true);
    if (!ready.length) {
      ready.push(bins.length);
      bins.push([]);
      used.push(0);
    }
    const bin = ready[0];
    bins[bin].push(row);
    used[bin] += length;
    // This root's priority only increased. Leave it in place if it still fits.
    if (used[bin] > maxUsed) {
      pop(ready, used, true);
      if (used[bin] <= capacity - min) push(waiting, bin, used, false);
    }
  }
  const allocated = capacity * bins.length;
  if (!Number.isSafeInteger(allocated)) throw new RangeError('Allocated capacity exceeds safe integer range');
  return {
    capacity, bins, used, binCount: bins.length, itemCount: data.length,
    totalTokens: total, paddingTokens: allocated - total, lowerBound: Math.ceil(total / capacity),
    utilization: allocated === 0 ? 0 : total / allocated,
  };
}

function requirePlan(condition, message) {
  if (!condition) throw new RangeError('Invalid packing. ' + message);
}

// Independent policy replay. Each nonempty prefix of each reported bin has
// a distinct (fill, bin) key. Mark only its currently active prefix in a tree.
// The rightmost active key below the fill limit is the required best fit.
function checkDecisions(data, capacity, owner, fill) {
  const n = data.length;
  if (!n) return;
  const order = Array.from({length: n}, (_, i) => i).sort((a, b) => data[b] - data[a] || a - b);
  const keys = order.slice().sort((a, b) => fill[a] - fill[b] || owner[b] - owner[a]);
  const rank = new Uint32Array(n);
  for (let i = 0; i < n; i++) rank[keys[i]] = i;
  let base = 1;
  while (base < n) base *= 2;
  const tree = new Uint8Array(base * 2);

  function mark(index, flag) {
    let node = base + index;
    tree[node] = flag;
    while (node > 1) {
      node = Math.floor(node / 2);
      const next = tree[node * 2] | tree[node * 2 + 1];
      if (tree[node] === next) break;
      tree[node] = next;
    }
  }

  function lastBefore(end) {
    let node = base + end;
    // Ascend to the nearest nonempty left sibling, then descend right first.
    while (node > 1 && !(node % 2 && tree[node - 1])) node = Math.floor(node / 2);
    if (node === 1) {
      if (end !== base || !tree[1]) return -1;
    } else node--;
    while (node < base) node = node * 2 + tree[node * 2 + 1];
    return node - base;
  }

  let end = 0, opened = 0;
  for (const row of order) {
    while (end < n && fill[keys[end]] <= capacity - data[row]) end++;
    const best = lastBefore(end);
    const expected = best === -1 ? opened++ : owner[keys[best]];
    requirePlan(owner[row] === expected, 'Best-fit choice or bin order differs at row ' + row);
    if (best !== -1) mark(best, 0);
    mark(rank[row], 1);
  }
}

/** Check coverage, capacity, all reported metrics, row order and every decision.
 * Returns true or throws. Does not call packLengths or its ordering and heap code.
 */
export function verifyPacking(lengths, capacity, plan) {
  const {data, total} = input(lengths, capacity);
  requirePlan(plan && Array.isArray(plan.bins) && Array.isArray(plan.used), 'Missing bins or fills');
  const {bins, used} = plan;
  requirePlan(bins.length <= data.length && used.length === bins.length, 'Inconsistent bin counts');
  const allocated = capacity * bins.length;
  requirePlan(Number.isSafeInteger(allocated), 'Unsafe allocated capacity');
  requirePlan(plan.capacity === capacity && plan.itemCount === data.length && plan.binCount === bins.length &&
    plan.totalTokens === total && plan.paddingTokens === allocated - total &&
    plan.utilization === (allocated ? total / allocated : 0) &&
    plan.lowerBound === Math.floor(total / capacity) + Number(total % capacity !== 0),
    'Inconsistent summary');
  const owner = new Uint32Array(data.length), fill = new Float64Array(data.length);
  let seen = 0;
  for (let bin = 0; bin < bins.length; bin++) {
    const list = bins[bin];
    requirePlan(Array.isArray(list) && list.length > 0, 'Empty or malformed bin');
    let sum = 0, previous = -1;
    for (const row of list) {
      requirePlan(Number.isSafeInteger(row) && row >= 0 && row < data.length, 'Invalid row number');
      requirePlan(fill[row] === 0, 'Repeated row');
      requirePlan(previous === -1 || data[previous] > data[row] ||
        (data[previous] === data[row] && previous < row), 'Incorrect row order');
      sum += data[row];
      requirePlan(sum <= capacity, 'Window capacity exceeded');
      owner[row] = bin;
      fill[row] = sum;
      previous = row;
      seen++;
    }
    requirePlan(used[bin] === sum, 'Incorrect bin fill');
  }
  requirePlan(seen === data.length, 'Missing rows');
  checkDecisions(data, capacity, owner, fill);
  return true;
}
