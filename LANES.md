# Balance a prompt batch across workers

Use `planLanes` to decide which independent requests to assign to each worker, and in what order. The planner can put matching prompts together and limit the largest worker load. It reports the extra work of starting separate caches so you can decide whether parallelism is worthwhile.

The module runs locally in a browser or Node. It produces a schedule only. It starts no workers, calls no model and stores no prompts.

## A four-request example

```js
import {planLanes} from './lanes.mjs';

const prompts = [[1,2,3,4], [5,6,7,8], [1,2,9,3], [5,6,7,10]];
for (const order of ['arrival', 'grouped']) {
  const p = planLanes(prompts, {workers:2, blockSize:2, order});
  console.log(order, p.lanes.map(l => l.rows), p.peak, p.total, p.extra);
}
```

| Order | Original row IDs per worker | Largest prefill | Total prefill | Total causal pairs |
| --- | --- | ---: | ---: | ---: |
| Arrival | [0, 1] and [2, 3] | 8 | 16 | 40 |
| Grouped | [0, 2] and [1, 3] | 6 | 12 | 34 |

Each worker can now reuse two initial tokens. Both orders cost the same as their own serial baseline here. A batch where **every** request shares a prefix illustrates the tradeoff.

```js
const shared = [[7,8,9], [7,8,10], [7,8,11], [7,8,12]];
const p = planLanes(shared, {workers:2, blockSize:2});
console.log(p.serial.prefillTokens);  // 6
console.log(p.peak.prefillTokens);    // 4
console.log(p.total.prefillTokens);   // 8
console.log(p.extra.prefillTokens);   // 2
```

One worker prepares six positions. Two prepare four each. Lower peak work costs two extra positions in this case. To conserve total compute under this model, use one grouped worker when it meets the deadline. Measure latency under the real runtime before adding workers.

## Operating limits

Use one trusted cache partition per call. All requests must be independent and compatible with the same tokenizer, model, adapter, positional settings, media state and cache policy. Separate accounts and incompatible sessions before planning. Arrival order preserves index order in the assignment only. Workers can finish out of order. Keep dependent steps outside parallel batches.

Pass full logical prompts to a compatible executor. A cache hit requires a matching runtime cache. Never remove prompt text based on the plan. Keep token IDs local and protect the schedule too. Assignment and counts can reveal request relationships.

- `sequences` takes the same integer token ID arrays as [planPrefixes](PROMPTS.md). Limits are 100,000 rows, 1,000,000 tokens per row and 8,000,000 tokens total.
- `workers` is a required maximum from 1 through 100,000. Idle workers have no entry. An empty batch returns no lanes and zero costs.
- `blockSize` is an integer from 1 through 1,000,000. The default is 1. Only complete prefix blocks can be reused.
- `order` defaults to `grouped`, the stable lexicographic order of token IDs. Choose `arrival` to partition the submitted sequence directly. Compare both if appropriate. Grouping minimizes the modeled serial cost but can leave a worse parallel split.
- `metric` defaults to `prefillTokens`. Choose `attentionPairs` to minimize the largest number of modeled causal query-key pairs in a single head.

Each entry in `lanes` gives original zero-based `rows` in execution order, `prefillTokens` and `attentionPairs`. Assign the returned values to those row IDs to recover input order. The summary reports both metrics as `peak` (componentwise maxima), `total` (sums), `serial` (one cold worker in the chosen order) and `extra` (total minus serial). Only the requested metric governs the partition.

## What the algorithm proves

Workers start cold. Each retains precisely the complete blocks of its most recent prompt. The only assignments considered are contiguous, nonempty segments of the chosen order, at most one segment per worker. Within that model, the algorithm minimizes three objectives in sequence.

1. The maximum worker load.
2. The number of workers needed at that peak.
3. The total work among the solutions satisfying both conditions.

Let the cold cost of row i be c[i]. For length n the cost is n or n(n+1)/2, according to the metric. Let r[i] be the cost of the reusable prefix from the preceding row, with r[0] = 0. Prefixes fit in both requests, so r[i] is no larger than either cold cost. Write S[j] for the sum of c[i] − r[i] over i below j. The work of a segment [i, j) is

```text
S[j] − S[i] + r[i].
```

Removing the last row saves its nonnegative marginal cost. Removing the first saves c[i] − r[i+1], also nonnegative. Hence for any peak limit at least the largest cold cost, taking the longest feasible first segment is safe. It leaves a suffix of any competing partition's remainder, whose segments can only shrink. Repeating this greedy choice determines the minimum number of workers for that limit. Binary search finds the least feasible integer peak.

A second pass improves ties. For each end j, retain the best number of segments and total restart cost on the prefix [0, j). A candidate start i adds one segment and r[i] to its own best pair. Feasibility depends on whether S[i] − r[i] is at least S[j] minus the peak limit. These start offsets are nondecreasing because adjacent offsets differ by c[i] − r[i+1]. Later candidates therefore expire no earlier. A deque discards dominated older candidates, preferring later starts on exact ties. Each candidate enters and leaves at most once. Saved predecessors recover the assignment.

After [prefix planning](PROMPTS.md), the search and tie pass use O(n log(1 + W)) time and O(n) additional space for n requests and serial work W. The input limits keep all counts within JavaScript's exact integer range.

**Scope.** The proof concerns fixed-order contiguous assignments. It does not cover arbitrary routing, heterogeneous workers, shared caches, eviction, output decoding, logits, network delays, throughput, cost or power. A provider that cannot reuse these prefixes may see no savings.

## Reproduce the checks

```sh
node --test lanes.test.mjs
```

The suite checks every cut pattern on all batches of up to five requests drawn from a three-prompt alphabet. It varies both orders, both metrics, two block sizes and every worker limit through one more than the batch size. Another 500 seeded cases include unequal lengths and partial cache blocks. An independent evaluator counts the visible keys for each uncached query.
