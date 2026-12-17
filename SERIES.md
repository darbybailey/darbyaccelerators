# Plot peaks without scanning every sample on each pan

Suppose a chart has eight samples and room for two columns. Selecting one row in every four could miss both a short spike and the next dip. The series index finds the actual low and high points in each occupied column. It returns their original row positions so the chart can also recover labels, times and other metadata.

```js
import { indexSeries } from './series-index.mjs';

const times = [0, 1, 2, 3, 4, 5, 6, 7];
const values = [2, 99, -5, 2, 3, -8, 4, 3];
const series = indexSeries(times, values);
const points = series.envelope(0, 7, 2);
console.log([...points]);                       // [1, 2, 5, 6]
console.log([...points].map(i => values[i]));   // [99, -5, -8, 4]
console.log(series.range(0, 7));                // { min: 5, max: 1 }
console.log(series.range(8, 12));               // null
```

## Contract

- Supply equal-length arrays or numeric typed arrays. Times must be nondecreasing safe integers in one unit, such as UTC milliseconds. Repeated times are allowed. Values must be finite JavaScript numbers. Split a series at missing values or gaps if lines should break there.
- The frozen index contains a snapshot and exposes its row count as `size`. Keep source rows in the same order when dereferencing positions. Rebuild the index after changes.
- `range(start, end)` returns the positions of the minimum and maximum values in the closed interval. Empty ranges return `null`.
- `envelope(start, end, pixels)` returns a fresh `Uint32Array` in increasing input position order. Every occupied bin contributes one or two positions. Equal values select the earliest row, including ties at the same timestamp. Flat bins yield one row. Empty intervals yield an empty array.
- Both operations require integer bounds within the safe range and `start <= end`. The pixel count must be an integer from 1 through 1,048,576. The snapshot supports at most 4,294,967,295 rows, subject to available memory and platform array limits.

For a visible sample at time `t`, its zero-based bin is

```text
floor((t - start) * pixels / (end - start + 1))
```

The extra tick includes the upper bound even when the interval covers a single timestamp. Bin boundaries are exact over the supported integer range. Large spans and products use integer arithmetic with `BigInt`. A renderer should use the original timestamps for horizontal placement. Empty bins introduce no synthetic data. Connecting across a gap, preserving the first and last sample of a line, and preserving every turning point are separate rendering choices.

## Cost

Building the index takes linear time. Two copied 64-bit columns and two trees of 32-bit positions require `16 × n + 16 × ceil(n / 16)` bytes of typed-array storage, about 17 MB for a million rows. This excludes the caller's source data and query results.

The trees store extrema over blocks of 16 samples. A range lookup combines tree nodes and reads at most 30 partial-block positions in logarithmic time. Uniform sampling permits direct position calculation. Other inputs use binary search.

An envelope over a dense view costs at most logarithmic work per occupied column plus the initial bounds search. Empty columns are skipped. For a close zoom the index can scan just the visible rows. The crossover is a heuristic, so compare a direct loop on your own distribution. Both paths have the same output contract. Construction cost can outweigh query savings for a single chart or frequent data replacement.

## Verification

Run `node --test series-index.test.mjs`. The reference computes the bin number for each sample with `BigInt` and scans each group independently. Tests cover repeated timestamps, extreme values, exact integer boundaries, every subwindow of small datasets, seeded irregular data and regular strides near the largest safe timestamp.
