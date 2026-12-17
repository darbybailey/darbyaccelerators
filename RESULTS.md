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
