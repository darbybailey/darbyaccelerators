# As-of index

Use this module to replay what was observable by a given cutoff. Each observation has two timestamps. The **event time** says when something happened or was scheduled. The **availability time** says when the observation became known. A late report belongs in the original event window and first appears at its availability time.

## Example

A station takes readings at minutes 10, 20 and 30. One reading from minute 10 arrives late. The original row order is arbitrary.

```js
import { indexAsOf } from './asof-index.mjs';

const minute = n => n * 60_000;
const readings = indexAsOf(
  [20, 10, 10, 30].map(minute),
  [25, 10, 22, 31].map(minute)
);
const start = minute(10), end = minute(20);
console.log(readings.count(start, end, minute(20)));       // 1
console.log(readings.count(start, end, minute(22)));       // 2
console.log(readings.positions(start, end, minute(25)));   // [1, 2, 0]
console.log(readings.availableAt(start, end, 1));           // 1320000 (minute 22)
const schedule = [20, 22, 25].map(t => [start, end, minute(t)]);
console.log([...readings.counts(schedule)]);                // [1, 2, 3]
```

## Contract

- Supply equal-length finite iterables of safe integer timestamps in UTC milliseconds. No date parsing or numeric coercion occurs. A snapshot can hold up to 2³² − 1 rows, subject to device memory and runtime limits. Rebuild after data changes.
- `count(start, end, cutoff)` counts rows with `start <= event <= end` and `available <= cutoff`. Both ends and the cutoff are inclusive. Reversed event windows raise an error. For an empty window the count is zero.
- `counts(windows)` accepts an iterable of three-element arrays or typed arrays. It returns a fresh `Uint32Array` in query order.
- `positions(start, end, cutoff)` returns a fresh array of original zero-based row numbers in event order. Ties preserve input order.
- `availableAt(start, end, k)` returns the earliest cutoff at which at least `k + 1` rows are available. The rank is a nonnegative safe integer starting at zero. Ties occupy separate ranks. The result is `null` if the rank exceeds the available rows in the window.
- `size` is the number of observations. `bytes` totals retained typed array payloads, excluding object overhead, query outputs, inputs and temporary construction buffers.

Each input row counts independently. Repeated reports, corrections and retractions require your own versioning rules. An announced future event can be visible before its event date. To restrict replay to events that already occurred, cap the event window end at the cutoff and treat an empty intersection as zero. Use the actual earliest time each observation was accessible under your replay rules. A backfilled table with guessed availability dates cannot establish historical visibility.

## How it works

The index sorts by event time and keeps a permutation only if needed. Two binary searches isolate a contiguous slice for the event window. If availability times in that slice's parent array are globally nondecreasing, one more binary search gives the visible prefix.

For out-of-order arrivals, the index maps distinct availability timestamps to sorted integer codes. A **wavelet matrix** stores those codes one bit at a time, from most to least significant. At each level a stable partition groups zero bits before one bits. Each 32-row word stores its mask and the preceding number of set bits. Two prefix counts translate the current interval to its children. Counting follows the cutoff code and adds entire earlier subranges. Selecting an availability rank follows the child containing that rank.

For `n` rows and `u` distinct availability times, the general build takes O(n log n) time with comparison sorting. The matrix uses `8 × (ceil(n / 32) + 1) × ceil(log₂ u)` bytes. Event times, optional permutation, distinct time dictionary and row codes use additional space. The sorted fast path skips the matrix. When both input sequences are nondecreasing, construction is linear.

Counts and availability selections take O(log n + log u) time. Batched counts perform independent queries. Retrieving positions scans the event window after locating its bounds, so a broad window can still visit every row. Use counts when only totals are needed. For a single query, a direct scan can be faster than building the index.

## Verify

```sh
node --test asof-index.test.mjs
```

The suite checks direct scan agreement, rank inversion, input mutation, tied values, negative and extreme timestamps, 32-row block edges and the 8-bit and 16-bit code transitions.
