# Time ranges, histograms and the nearest event

Use `scanCount` for a single range. When a chart refreshes many times over the same events, `indexTimes` makes a reusable snapshot of their timestamps. It returns original row positions so you can keep records in your existing storage.

```js
import {indexTimes, scanCount} from './time-index.mjs';

const times = [8, 2, 4, 2, 10];
const index = indexTimes(times);

scanCount(times, 2, 4);             // 3
index.count(2, 4);                  // 3
index.positions(2, 4);              // [1, 3, 2]
index.nearest(6);                   // 2, the row at time 4
index.counts([[2, 4], [8, 10]]);    // Uint32Array [3, 2]
index.histogram([0, 4, 8, 12]);     // Uint32Array [2, 1, 2]
```

Use safe integer UTC milliseconds. Convert dates with explicit time zones before indexing. The module accepts arrays, typed arrays and finite iterables. It keeps no record payloads. Rebuild the snapshot after changing timestamps or row order. A snapshot supports at most 4,294,967,295 rows, subject to device memory and runtime limits.

| Call | Boundary and tie rules |
| --- | --- |
| `count(start, end)` | Both endpoints included. A reversed range raises an error. |
| `positions(start, end)` | Both endpoints included. A new array lists rows chronologically, preserving input order on equal times. |
| `nearest(time)` | Returns one original row position. The earlier time wins an equal-distance tie, then the first input row. An empty snapshot returns −1. |
| `counts(windows)` | Returns one inclusive count per two-element pair in input order. Windows may overlap. |
| `histogram(edges)` | Each bin includes its left edge and excludes its right edge, including the final bin. Provide at least two strictly increasing edges. Values outside the bins do not contribute. |

## What the index stores

`index.strategy` reports the selected method. `index.size` counts input rows. `index.indexBytes` counts bytes in the typed arrays retained by the snapshot. It excludes the caller's data, allocation overhead, temporary build buffers and returned results.

| Strategy | Selection | Retained bytes for n rows | Single count |
| --- | --- | --- | --- |
| sorted | Already chronological, including empty and all-equal input | 8n | O(log n) |
| lattice | At least 64 unsorted rows on an exact grid with g slots, g ≤ min(2n, 1,048,576) | 4n + 4(g + 1) | O(1) |
| comparison | Other unsorted inputs under 1,024 rows | 12n | O(log n) |
| radix | Remaining unsorted inputs | 12n | O(log n) |

The grid builder tests divisibility of exact integer offsets. A stable counting pass produces a row permutation and an array of start positions. Empty slots represent missing ticks. The radix builder sorts 32 low bits and a biased 22-bit high word in up to five stable passes, skipping constant digits. Splitting the key keeps negative and positive times exact across the safe integer range.

Retrieving k positions adds O(k) work to a count. Nearest lookup takes O(log n) or better. Batch counts perform two boundary lookups per range. Histograms reuse each shared edge and perform one lookup per edge. Every result is independent of subsequent calls.

## Reproduce and compare

Use Node.js 22 or later. No package installation is needed.

```sh
node --test time-index.test.mjs time-index-extra.test.mjs
node benchmark.mjs
```

Tests cover the complete order and all 3,650 daily bins for two million-row fixtures, plus differential checks across the four strategies. The nearest-event oracle uses exact integer differences. Tests include repeated boundaries, negative times, extreme safe integers, out-of-order windows, generator reuse, rejected input and mutated arrays.

The existing benchmark creates 50,000 fictional daily timestamps and 500 windows. It validates all counts and measures the median of five runs after warm-up. Compare `indexingAndQuery` with `scan`. Repeating the same benchmark on the earlier revision `11734b8` gives a local baseline.

In one side-by-side Node.js 24.24.0 x64 experiment, each method answered the same 500 windows, including one complete index build per run. The order of methods alternated between runs. The times below are medians in milliseconds after one warm-up and five measured runs.

| 50,000 synthetic observations | Direct scan | Earlier index | Adaptive index | Retained bytes |
| --- | ---: | ---: | ---: | ---: |
| Random days from the benchmark | 190.990 | 74.159 | 3.363 | 214,604 |
| Same days sorted ascending | 62.906 | 8.129 | 2.437 | 400,000 |
| Random days with millisecond offsets | 200.161 | 73.785 | 6.013 | 600,000 |

The second and third rows were additional experiments. To generate the third dataset, continue the benchmark's random sequence after creating its ranges. For each row, use `(random() % 3650) * 86400000 + random() % 86400000`. All 1,500 answers matched the scans. Timings depend on the input distribution, processor, runtime and system load. The measured work excludes parsing, rendering and retrieval of record payloads.
