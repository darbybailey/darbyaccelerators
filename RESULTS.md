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

On 4,096 synthetic lengths at capacity 2,048, next-fit in arrival order used 2,735 windows and 1,425,199 padding slots. Best-fit decreasing used **2,046 windows and 14,127 padding slots**. That is 689 fewer windows (25.2%). The token-volume lower bound is 2,040 windows. The result is not a proof of optimal packing.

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
