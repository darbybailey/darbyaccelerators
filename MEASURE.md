# Measuring when an index earns back its build cost

Run from the repository root with Node.js 22 or later. The harness has no package dependencies and reads only its local modules. It creates synthetic data in memory and prints one JSON report to standard output.

```sh
node measure.mjs --quick
node measure.mjs
```

The first command is a smoke check with smaller repeated workloads. Use the second command for timing comparisons. To retain a report, redirect standard output to a file of your choice. Run the test suites separately to check edge cases.

## Ten paired workloads

Each index has a single query over 2,048 rows and a second scenario with many queries over one unchanged dataset. The two scenarios use separate seeds. A small one-off query often favors a scan. Repeated workloads give the index an opportunity to amortize construction. Neither outcome is required for a successful run.

| Index | Repeated rows | Queries | What is checked |
| --- | ---: | ---: | --- |
| time | 50,000 | 512 | Inclusive counts over unsorted timestamps on a 3,650-day grid. Window lengths vary from one to 365 calendar days. |
| facet | 50,000 | 512 | Counts for either of two regions and one category from a 16-by-8 category space. |
| series | 200,000 | 70 | Ordered original positions of the earliest minimum and maximum per occupied column, across broad pans of a 256-column chart. Time increments vary from zero to four ticks. |
| point | 50,000 | 512 | Closed Cartesian rectangle counts on a 4,096-by-4,096 integer grid. |
| asof | 50,000 | 512 | Event counts over closed 30-day intervals with an independent availability cutoff. Reports arrive with delays of less than seven days. |

In quick mode the repeated series case uses 20,000 rows and eight pans. Each other repeated case uses 8,192 rows and 32 queries. Quick mode keeps the single-query cases unchanged.

## What goes into each measurement

1. A seeded xorshift32 generator creates one fixture per case. The reported seed, workload and mode identify the inputs for this harness version.
2. An untimed direct scan produces the reference batch. One untimed index build and query run must match it exactly.
3. Each of five measured trials runs both methods. The scan goes first in trials 1, 3 and 5. Each indexed trial builds a fresh snapshot, then answers its entire batch using that snapshot.
4. After timing, the harness checks both complete result batches against the reference, including every plotted row position. A mismatch or altered input causes a nonzero exit. Input and result fingerprints use SHA-256 of compact UTF-8 JSON with typed arrays converted to ordinary arrays. The input fingerprint covers the source columns and requests. The result fingerprint covers the ordered reference outputs. Elapsed times are excluded from the fingerprints.
5. JSON output records runtime version, operating system family, CPU architecture, mode, raw paired measurements and summaries for each case. The harness collects no hostnames, file paths or user data.

Each scan uses a direct loop over the same columns. It assumes valid numeric data and does no index preparation. The series scan can stop after the visible end because its timestamps are sorted. Indexed timing includes the API's input validation and storage construction. Both sides allocate their actual outputs. Fixture creation, external data loading, serialization, hashing, assertions and rendering are outside the timed sections. These are in-process measurements of specific query types. Row retrieval, map wrapping and full application latency need separate checks.

## Reading the JSON

Each entry in `cases` has `index`, `workload`, `rows`, `queries`, `equal`, `inputSha256` and `resultSha256`. Within `timingsMs`, compare `scan.median` with `buildAndQuery.median`. The latter measures each whole indexed trial directly. Adding separate component medians can give a different result.

`speedupIncludingBuild` divides the median scan time by the median build-plus-query time. Above one favors the index. Below one favors the scan. A zero denominator yields `null`. The raw `samples` retain execution order and component times. Each summary reports minimum, median, maximum, median absolute deviation from the median (`mad`) and nearest-rank 90th percentile (`p90`). With five trials, p90 equals the maximum. This small sample gives a variability check but cannot characterize tail latency reliably.

Use the same commit, Node version and mode when comparing runs. Verify matching hashes first. Run one process at a time on an otherwise idle machine and repeat the complete experiment. JIT compilation, garbage collection, thermal throttling, concurrent workloads and very short timers can change the ranking. The fixtures illustrate particular distributions. They do not establish a universal crossover or guarantee equivalent performance on another dataset.
