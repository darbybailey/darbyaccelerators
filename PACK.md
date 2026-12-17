# Pack variable-length examples into fixed windows

Given the token length of each example and a context limit, `packLengths` assigns every input row to one window. Examples stay intact. The module reads lengths only. It runs in a browser or Node and needs no tokenizer, network, model or third-party package.

```js
import { packLengths, verifyPacking } from './pack.mjs';

const lengths = Uint32Array.of(6, 4, 5, 5);
const plan = packLengths(lengths, 10);
console.log(plan.bins);   // [[0, 1], [2, 3]]
console.log(plan.used);   // [10, 10]
console.log(verifyPacking(lengths, 10, JSON.parse(JSON.stringify(plan)))); // true
```

Each inner array holds zero-based row numbers in placement order. A consumer can gather those rows from its own dataset. Keep rows aligned with the original lengths and rebuild the plan following any change.

## Inputs and outputs

Use an array or numeric typed array of positive safe integer lengths. Capacity must be a positive safe integer. An oversize example raises an error. Split or truncate upstream only if that is appropriate for the task. Include per-example delimiters in each length and subtract fixed window overhead from capacity before calling. The module leaves attention boundaries, position IDs, loss masks and padding materialization to the training system. Reordering examples can affect training.

| Field | Meaning |
| --- | --- |
| `capacity` | Maximum usable token slots per window |
| `itemCount`, `binCount` | Input rows and windows opened |
| `bins`, `used` | Row assignments and occupied slots per window |
| `totalTokens` | Sum of input lengths |
| `paddingTokens` | `binCount * capacity - totalTokens` |
| `utilization` | Fraction of allocated slots occupied, or zero for empty input |
| `lowerBound` | Total tokens divided by capacity, rounded up |

The input total and allocated slots must fit within JavaScript's safe integer range. Addressable row count is at most 4,294,967,295. Practical memory limits are lower. An empty input gives empty arrays and zero counts.

## Deterministic policy

Best-fit decreasing processes longer examples first, breaking ties by earlier original row. Each item goes to the fullest window that has room, breaking ties by earliest window creation. A new window opens only when necessary.

The lower bound gives a simple way to interpret a result. Matching it proves the plan uses the fewest possible windows. A gap leaves room for uncertainty. For example, lengths `[6, 5, 3, 2, 2, 2]` and capacity 10 give three windows with fills `[9, 9, 2]`. A different arrangement fits in two windows using `[6, 2, 2]` and `[5, 3, 2]`. This heuristic has no general optimality guarantee.

## How it avoids scanning all open windows

As item lengths decrease, the maximum eligible window fill can only increase. A heap of waiting windows exposes the least filled one. Newly eligible windows move to a second heap where the fullest window wins. After placing an item, the winning window either stays at the root, returns to the waiting heap or retires if even the smallest remaining length cannot fit. Each placement sends at most one window back to the waiting heap.

The builder skips sorting already ordered inputs. For compact length ranges, it uses stable counting sort with at most twice the row count in buckets and a hard cap of 1,048,576 buckets. Wider ranges use comparison sorting. With **n** rows and **b** output windows, heap work takes **O(n log(b + 1))** time. Overall construction takes **O(n log(n + 1))** time and **O(n)** memory. Allocation is independent of the absolute window capacity.

## Check a plan

`verifyPacking(lengths, capacity, plan)` returns true on success and throws on failure. It checks row coverage and uniqueness, row order within each window, window capacity, every reported fill and all summary metrics. Then it independently replays placement decisions using sorted input rows and a range tree over the reported window prefixes. It checks the exact best fit and both tie rules without invoking the packer or its heap functions. This verifies the specified policy. A different feasible packing can fail the policy check.

Verification takes **O(n log(n + 1))** time and **O(n)** space. Measure verification separately when timing placement, and include it in end-to-end costs when required. Row identity beyond position and equal token lengths cannot be proven from length data alone.

```sh
node --test pack.test.mjs
```

The tests compare assignments with an independent scan of all open windows on 5,461 exhaustive short inputs and 1,200 seeded cases. They also check a 24,000-row tie case, malformed inputs, altered plans, JSON round trips and a known suboptimal example.

## Establish a stronger lower bound

[Check the integer proof](PROOF.md) to find out when an assignment is optimal. The built-in size bounds work without extra dependencies. The optional weight search runs separately from the browser, API and MCP server.
