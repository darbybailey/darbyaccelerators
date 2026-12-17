# Reproducible workload results

These are two consecutive local runs of the same synthetic fixtures on Node.js v24.24.0, Linux x64, on a shared CPU. Each run uses one warm-up and five measured trials. Times are medians and depend on load. Input and result hashes agree across the two runs. The [raw measurements](measurements.json) include all timing samples. No private data, provider API or trained model is involved.

## Reusing computation

For 96 requests of 128 tokens with eight interleaved groups, the scheduled order needed **2,432 instead of 12,288 new prefill positions**. It evaluated 235,712 causal attention pairs, down from 792,576. The control with unrelated inputs had zero reusable positions. Both variants used the same small single-head CPU implementation and the same one-predecessor cache. Every output element matched after restoring request order.

| Workload | Run | Original, ms | Including planning, ms | Original / planned |
| --- | ---: | ---: | ---: | ---: |
| Shared prefixes | 1 | 46.202 | 25.917 | 1.78× |
| Shared prefixes | 2 | 59.665 | 11.560 | 5.16× |
| Distinct prefixes | 1 | 52.197 | 50.731 | 1.03× |
| Distinct prefixes | 2 | 22.787 | 25.279 | 0.90× |

The control shows why a request planner should be optional. Without shared prefixes it cannot remove prefill work and can add latency. These CPU measurements cannot establish a production GPU, energy or bill reduction.

## Sequence packing

On 4,096 synthetic lengths at capacity 2,048, next-fit in arrival order used 2,735 windows and 1,425,199 padding slots. Best-fit decreasing used **2,046 windows and 14,127 padding slots**. That is 689 fewer windows (25.2%). Counting token slots gives a lower bound of 2,040. A separate [integer certificate](PROOF.md) proves that **2,046 is optimal for this batch**. The 14,127 unused slots are unavoidable when examples stay intact.

To isolate planning overhead, we separately compared two implementations of the **same** best-fit decreasing policy. Every row assignment matched the full scan. Independent verification ran after the timer.

| Run | Full best-fit scan, ms | Heap planner, ms | Scan / planner |
| --- | ---: | ---: | ---: |
| 1 | 77.836 | 1.467 | 53.05× |
| 2 | 38.869 | 1.212 | 32.06× |

The speed ratio above concerns planning only. Improving how examples fill windows can save padding work only if the training or inference system actually avoids that work and enforces the required boundaries.

## Repeated queries

The ratios below divide direct scan time by the combined time for construction and all queries. Values above 1 favor indexing. Every answer matched its independent scan. **For all five one-off workloads, a scan was faster in both runs.** Choose the direct method when the index cannot be reused.

| Index | Rows | Questions | Run 1 | Run 2 |
| --- | ---: | ---: | ---: | ---: |
| time | 2,048 | 1 | 0.124× | 0.074× |
| time | 50,000 | 512 | 58.889× | 58.566× |
| facet | 2,048 | 1 | 0.172× | 0.044× |
| facet | 50,000 | 512 | 4.604× | 7.019× |
| series | 2,048 | 1 | 0.097× | 0.096× |
| series | 200,000 | 70 | 4.987× | 5.262× |
| point | 2,048 | 1 | 0.158× | 0.095× |
| point | 50,000 | 512 | 12.524× | 11.384× |
| asof | 2,048 | 1 | 0.013× | 0.030× |
| asof | 50,000 | 512 | 2.650× | 2.317× |

## Repeat the checks

Run the following twice in a clean checkout. Retain each JSON result and compare the input and output hashes before comparing elapsed time.

```sh
node compute.mjs
node measure.mjs
```

[Compute methods](PROMPTS.md) · [Index methods](MEASURE.md) · [Independent packing checks](PACK.md)

These experiments compare stated baselines. Any claim of leadership would require representative production workloads, competitive implementations on the same hardware and independent reproduction.

## Dividing work among four cold workers

[The parallel planner](LANES.md) assigns 256 synthetic requests to at most four workers in the same prefix-grouped order. Each worker starts empty and reuses complete 16-token blocks only from its preceding prompt. Equal rows splits after each 64 requests. The weighted policy cuts near quarters of cumulative single-worker attention work. The minimax policy accounts for cache restarts while minimizing the highest load. An independent replay counts causal pairs on every worker after each plan.

| Synthetic batch | Equal rows, busiest | Weighted, busiest | Minimax, busiest | Minimax total | One worker total |
| --- | ---: | ---: | ---: | ---: | ---: |
| Uneven lengths, eight groups | 10,040,862 | 3,186,197 | 3,152,342 | 12,502,214 | 12,483,230 |
| One shared prefix | 3,537,883 | 3,321,395 | 3,321,395 | 13,140,961 | 13,126,993 |
| Equal lengths, distinct prefixes | 2,105,344 | 2,105,344 | 2,105,344 | 8,421,376 | 8,421,376 |

On the uneven batch, the peak fell **68.6% against equal rows and 1.06% against weighted cuts**. The minimax and weighted plans tied on both controls. Each paid 18,984 additional pairs on the uneven batch versus one worker. When total compute matters more than peak load, the serial plan can be preferable.

Run `node measure-lanes.mjs` to repeat. [Two complete runs](lane-results.json) include the input and assignment hashes and planner timings with validation, sorting and partitioning included. The three methods rotate order across three warm-ups and nine measured trials. On the shared-prefix batch the minimax planner took 1.31 and 1.86 ms, versus 1.23 and 1.63 ms for weighted cuts. On the uneven batch it took 3.00 and 2.07 ms, versus 3.55 and 3.31 ms. Only planning was timed. These are workload counts under a cache model, with no parallel inference runs.

## Keeping arrival order with a bounded prefix cache

Use `node measure-prefix-runtime.mjs` to replay four synthetic CPU workloads.
The [runtime](prefix-runtime.mjs) also works as a local browser module.
Call `runAttention(rows, {policy:'lru', entries:8, stem:112})` for one independent
batch within a single trust domain. Every call starts cold. Each entry holds
the first 112 token IDs, keys, values and outputs. Exact matches refresh
recency. Misses replace the least recently used entry when full. Short rows
bypass the cache. Eight entries add 46,592 bytes of typed storage, excluding
object overhead, shared scratch space and returned outputs.

Each batch has 96 requests of 128 tokens in round-robin order. Previous reuses
complete 16-token blocks from the last request. Grouped runs the existing
prefix planner first and uses the same one-predecessor kernel. Only grouped
requires permission to reorder. Every output element matched uncached attention
in original order on every trial.

| Groups and shared tokens | No cache, ms | Previous, ms | LRU, ms | Grouped, ms | LRU pairs | Grouped pairs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 8 × 112 | 29.474 / 23.244 | 23.093 / 23.345 | 7.346 / 6.603 | 7.251 / 7.342 | 235,712 | 235,712 |
| 9 × 112 | 26.030 / 25.901 | 23.405 / 40.346 | 28.952 / 26.844 | 10.046 / 8.268 | 792,576 | 242,040 |
| 8 × 96 | 24.299 / 32.158 | 24.681 / 26.362 | 22.748 / 30.354 | 11.252 / 12.742 | 792,576 | 382,848 |
| 96 distinct | 24.837 / 27.398 | 23.757 / 26.531 | 23.744 / 27.072 | 22.771 / 31.396 | 792,576 | 792,576 |

Cells show medians from [two runs](prefix-runs.json) on Linux x64 with Node
24.24.0. Two warm-ups precede eight measured trials with rotating policy order.
Timing includes validation, allocation, planning where applicable, cache lookup,
construction, eviction, attention and copying outputs. Fixture generation,
hashing and verification are outside the timer. Pair counts come from the
executed causal loop. Both arrival baselines evaluated 792,576 pairs every time.

With eight matching stems, LRU processed 2,432 of 12,288 prefill positions.
Neither it nor grouping consistently won on latency. With nine stems, LRU
missed every time, evicted 88 entries and ran slower than uncached in both
runs. Sharing just 96 tokens also missed the fixed 112-token key. Grouping
still reused six blocks. Distinct prompts saved no work under any policy.
Timing changes without reuse illustrate the noise of a shared CPU. These
single-head measurements do not predict production model latency or cost.

## Packed attention on a local CPU

**For these fixtures, try sorting by length first.** The optional [NumPy adapter](packed_attention.py)
accepts projected query, key and value arrays in verified layout order and returns outputs in original
row order. It compares two safe ways to process a packed batch. Masked computes a dense square
for each occupied window and blocks attention across segments before softmax. Segments regroups
equal lengths across windows for batched matrix multiplication. Both methods still compute the
upper triangle. Only the latter avoids computing scores between different examples.

The two baselines run the same two-head, eight-channel-per-head, float64 attention on one row at
a time or in descending length batches of 16 with right padding. All four use synthetic position-dependent
projections. Each cell reports two runs of median **elapsed milliseconds** on a shared CPU.

| Rows and lengths at capacity 128 | Isolated | Sorted 16 | Masked | Segments | Within segments, layout and transfer |
| --- | ---: | ---: | ---: | ---: | ---: |
| 192 cycling through 8, 16, 24, 32 | 30.733 / 29.653 | 13.507 / 16.886 | 37.429 / 41.694 | 16.213 / 20.961 | 3.050 / 4.306 |
| 128 varying from 1 to 127 | 41.935 / 48.518 | 41.750 / 48.712 | 62.650 / 72.472 | 47.479 / 65.227 | 5.123 / 8.098 |
| 48 full rows of 128 | 50.795 / 40.276 | 50.441 / 35.840 | 64.405 / 47.186 | 77.895 / 48.192 | 6.899 / 4.988 |

- Short rows used 30 packed windows. Segments computed 184,320 score cells versus 983,040
  for masked, an 81.25% reduction. Sorted batches also computed 184,320 and finished faster.
- On varied lengths, segments computed 1,381,762 cells versus 1,634,560 for sorted batches
  but took longer. With full rows all four computed 1,572,864. Packing added overhead.
- Every output matched isolated execution within 3.34e-16 absolute error. A separate per-query
  oracle checks 21 additional batches. Changing the final value of one example affected its
  neighbor under a deliberately incorrect window-only mask, even with positions reset.
  Both safe paths left earlier positions and all neighbors unchanged.

[Raw samples and hashes](packed-runs.json) include two warm-ups followed by eight measured trials
per method in rotating order. Timing includes projections, attention and output restoration.
Sorted timing includes sorting and padding. Both packed timings include a fresh plan, layout,
verification and local JSON pipe round trip to a warm Node process. The final column is already
included in the segments totals. Process startup, input generation and output comparisons are
outside the timer. The cell counts describe matrix shapes, not hardware instructions. These
CPU measurements do not predict trained model, GPU, energy or billing results.

### Repeat locally

Use Python 3.10+ with NumPy and Node 22+. The [pipe](attention-layout.mjs) uses the same
packer and verifier as the JavaScript library. No server, account or model download is needed.

```sh
node --test layout.test.mjs pack.test.mjs
python -m unittest -v packed_attention_test
OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 python measure_packed.py
```

For your own synthetic checks, call `build(rows, capacity)` inside `with planner() as build:`
as in [the benchmark](measure_packed.py). Use 1–512 nonempty lists of uint32 IDs, at most
16,384 total tokens and capacity 1–256. Supply finite float64 arrays shaped
`(totalTokens, heads, channels)` with at most eight heads and 64 channels. Use the returned
position IDs in projections. Keep the verified layout and projection order intact. Never mix
trust domains. The adapter checks structure and dimensions but cannot verify projection identity.
