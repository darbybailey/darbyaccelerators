# Spend fewer tokens on repeated work

Two local planners address different problems. **Reordering** preserves every request. **Context selection** omits optional material and needs a content review. Both operate on numeric inputs you supply. Neither calls a model or a tokenizer.

## Keep identical beginnings together

When a batch contains many independent requests, put stable instructions before variable details where that preserves the intended meaning. Tokenize using the actual chat template and tokenizer. Give the planner independent requests from **one trusted cache partition**. Keep user accounts, models, adapters, policies, position encodings, media and other model state separate. Never share a cache across trust boundaries. Never reorder dependent steps, live conversations or time-sensitive requests.

```js
import {planPrefixes} from './prompt.mjs';
const plan = planPrefixes([[10,11,12], [90,91], [10,11,13]], 2);
console.log(plan.order);                 // [0, 2, 1]
console.log(plan.planned.reuse);         // [0, 2, 0] in execution order
console.log(plan.fewerPrefillTokens);    // 2
```

The model here keeps the complete blocks of the last input, starts cold, and reuses just the longest shared initial run of complete blocks. `reuse[i]` is the reusable length for request `order[i]`. Restore the original order by putting output i at position `order[i]`. Every request must still receive its full logical context. Do not delete the shared prefix from a prompt sent to a normal API. Token IDs can reveal the original words, so keep them local.

**Why this order minimizes prefill work in this model.** Group the requests that share a specific prefix of k complete blocks. A group with m requests has at most m−1 adjacent pairs inside the group in any linear schedule. Sorting lexicographically puts every such group in a single contiguous interval at every depth, attaining all these upper bounds simultaneously. Summing over depths gives the maximum reusable block count. Nonnegative weights per depth give the same result for the number of cached causal attention pairs. Equal requests retain their original relative order. This is a property of the specified single-predecessor model. Multi-entry caches, eviction, output generation, routing, queue deadlines, concurrent serving, partial blocks and provider billing can change the benefit.

For n token IDs, a causal head has n(n+1)/2 query-key pairs before caching. Reusing the first h positions skips h(h+1)/2 of those pairs. This count excludes projections, feedforward layers, memory transfers, decoding and service overhead. Identical prompts may still require work to obtain logits. The standalone planner accepts up to 100,000 sequences and eight million tokens in total. The agent interfaces use smaller limits.

## Choose whole blocks under a budget

```js
import {selectContext} from './prompt.mjs';
const plan = selectContext([
  {tokens: 8, utility: 0, required: true},
  {tokens: 8, utility: 9},
  {tokens: 4, utility: 5},
  {tokens: 4, utility: 5}
], 16);
console.log(plan.selected, plan.omitted); // [0, 2, 3] [1]
```

Mark instructions, evidence necessary for correctness, safety requirements and the actual question as required. Preserve their original order. Reserve space for formatting and the answer first. Assign optional blocks nonnegative integer priorities. The planner maximizes total assigned utility and breaks ties by fewer tokens. It keeps earlier choices when both measures tie. It refuses a budget that cannot hold the required blocks. Review every omission and recount the final formatted prompt with the target tokenizer. The score is a caller preference, not a quality measurement. Blocks with dependencies must be grouped before planning.

The exact 0/1 dynamic program uses one score row plus one reconstruction bit per block and budget position. It accepts at most 256 blocks, 65,536 tokens of budget and 1,000,000 utility per block. A zero-utility optional block can be omitted even when it fits.

## Reproduce the CPU experiment

```sh
node --test prompt.test.mjs pack.test.mjs layout.test.mjs
node compute.mjs
```

The fixture runs one small causal attention head with four-dimensional keys and queries and a single value channel. Each of 96 synthetic requests contains 128 identifiers. Eight interleaved groups share 112-token prefixes. A separate control has 96 distinct stems. Both orders reuse only the preceding prompt’s complete 16-token blocks. The scheduled time includes planning. Every output component is compared after restoring request order. The implementation is an arithmetic test and has no trained parameters.

The packing run times the same best-fit decreasing policy with a simple full scan and with the indexed implementation. Both use identical tie rules. The independent verifier and the output comparison run outside the timer. Window counts are also compared against a different baseline, next-fit in arrival order. Lower padding says nothing about hardware utilization unless the actual runner can take advantage of the new layout. See [PACK.md](PACK.md) and [LAYOUT.md](LAYOUT.md).

For context, see [vLLM automatic prefix caching](https://docs.vllm.ai/en/stable/features/automatic_prefix_caching/) and [TRL packing](https://huggingface.co/docs/trl/en/reducing_memory_usage). These are established techniques. Our measurements do not compare against those engines.
