# Bounded segmented batches

Use a verified [packing plan](PACK.md) to prepare token rows for a **segment-aware causal attention kernel**. Each original row is an independent sequence. A window groups one or more complete sequences for scheduling. Partial windows contain no padding slots.

**Never send the flattened buffer to a normal dense prompt or a causal kernel that only sees window boundaries.** Tokens could then attend to earlier examples. Position resets and a loss mask alone cannot isolate attention. This module supplies CPU-side arrays and checks their contents. It does not configure or run a model.

## Example

```js
import { packLengths } from './pack.mjs';
import { buildLayout, verifyLayout, restoreRows } from './layout.mjs';

const rows = [[1, 2], [3, 4, 5], [6], [7, 8, 9]];
const plan = packLengths(rows.map(row => row.length), 5);
const batch = buildLayout(rows, plan, {maxBytes: 1024});
verifyLayout(rows, plan, batch);                // true, or throws
console.log([...batch.cuSeqlens]);              // [0, 3, 5, 8, 9]
console.log([...batch.windowOffsets]);          // [0, 5, 9]
console.log([...batch.windowSegments]);         // [0, 2, 4]
console.log([...batch.lossMask]);               // [1, 1, 0, 1, 0, 1, 1, 0, 0]
console.log(restoreRows(batch).map(r => [...r])); // original token rows
```

Use an array of nonempty arrays or numeric typed arrays. Each token must be an integer from 0 through 4,294,967,295. Include delimiters before counting lengths. Token zero is ordinary data. Empty batches are valid. Overlong sequences must be handled upstream. No row is split or truncated during layout.

## Kernel contract

For sequence **s**, the half-open token range is `[cuSeqlens[s], cuSeqlens[s+1])`. For every query **i** in that range only keys **j** satisfying `cuSeqlens[s] <= j <= i` are visible. Apply those boundaries to all attention layers and keep caches isolated. Pass the correct per-row position IDs. Verify the target runtime's data types and device placement.

| Array | Meaning |
| --- | --- |
| `tokens` | Compact Uint32 token IDs in placement order |
| `positionIds` | Uint32 positions restarting at zero per sequence |
| `cuSeqlens` | Int32 cumulative token counts with initial zero and terminal token count |
| `windowOffsets` | Uint32 token boundaries per scheduling window |
| `windowSegments` | Uint32 sequence-index boundaries per window |
| `segmentToRow`, `rowToSegment` | Inverse Uint32 mappings between placement order and source rows |
| `lossMask` | Uint8 mask on logits. One means the next token belongs to this sequence |

For one window **w** use token slice `[windowOffsets[w], windowOffsets[w+1])`. Take cumulative sequence boundaries from `windowSegments[w]` through `windowSegments[w+1]` **inclusive**, then subtract `windowOffsets[w]` from each boundary using a fresh array. The first local boundary must be zero and the final boundary must equal that slice's token count. The batch-wide longest sequence length is `maxSeqlen`.

For forward-shifted targets, score logit **i** against token **i + 1** only when `lossMask[i] === 1`. Each final position, including every singleton, has zero mask. A trainer that shifts labels internally needs its own convention, typically ignoring the first label of each sequence before that internal shift. Avoid shifting twice. Preserve any additional caller masks and guard against zero scored targets.

## Capacity and validation

For **T** tokens, **N** rows and **B** windows, `byteLength` counts exactly **9T + 4(3N + 2B + 3)** bytes of typed output. The default bound is 64 MiB. `maxBytes` accepts a safe integer through 2,147,483,647. A bound violation rejects the batch before allocating output buffers. For larger workloads, prepare smaller batches and retain their source row IDs.

The bound excludes input arrays, plan storage, object headers, verification scratch, restored copies and device memory. The builder checks the packing policy before filling the buffers. This takes O(N log(N + 1)) verification work plus O(T) token work. Keep inputs stable while processing. Output buffers are mutable.

`restoreRows` validates the structure and copies tokens back in row order. `verifyLayout` additionally checks the supplied plan, every original token and the placement of each sequence. Use it before handing off modified buffers.

Run `node --test layout.test.mjs` to check exact restoration and compare a segmented scalar attention implementation against isolated rows over 250 synthetic cases. The tests also check window spill, invalid masks, byte limits and independence after changing one example. The reference calculation verifies these indexing rules. Validate any production kernel separately.
