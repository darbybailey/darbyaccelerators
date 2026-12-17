# How many windows do we really need?

For the [published batch](RESULTS.md) of 4,096 examples with capacity 2,048, **2,046 is the fewest possible windows**. All lengths include any required separators. Each example must stay intact and each window has the same capacity. This proof is specific to the batch.

In the workbench, choose **Window packing → Try the 4,096-example proof**. Clear the certificate to see how much the two quick bounds can prove on their own. Alternatively run the following locally with Node.js 22 or newer.

```sh
node certify.mjs --example
node --test packing-proof.test.mjs
```

## The short proof

The [best-fit packer](PACK.md) supplies an assignment. The independent verifier checks every input appears exactly once, each window fits and the assignment follows the stated policy. This establishes an upper bound of 2,046. The two timed runs and the proof use the same SHA-256 hashes for both the input and the assignment.

The batch contains 4,176,081 tokens. Counting slots alone gives a lower bound of 2,040. To account for pieces that cannot be split, give each length an integer weight. Read across to the largest starting length no greater than the item.

| Starting length | 0 | 299 | 447 | 590 | 728 | 731 | 886 | 1,023 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Weight | 0 | 4 | 6 | 8 | 9 | 10 | 12 | 13 |

| Starting length | 1,026 | 1,163 | 1,318 | 1,321 | 1,459 | 1,602 | 1,750 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Weight | 14 | 16 | 17 | 18 | 20 | 22 | 26 |

1. For any two lengths that fit together, their separate weights add to at most the weight of their sum. To check this inequality, round each length down to its starting length. The individual weights stay the same and the weight of the sum can only fall. Check all 49 unordered positive starting-length pairs that fit, including equal starts. The zero step contributes nothing.
2. Repeatedly combining items proves that any window holds at most 26 units of weight.
3. The batch weighs 53,174 units. Even 2,045 windows can carry only 53,170 units. At least 2,046 are necessary. The verified assignment attains that bound.

The [tests](packing-proof.test.mjs) additionally check all 2,100,225 ordered pairs of nonnegative lengths that sum to at most 2,048. The weight function was selected for this workload. Search time for a proof is separate from placement time.

## Check your own lengths

A batch is a JSON object such as `{"capacity":10,"lengths":[6,5,3,2,2,2]}`. Use only lengths. Keep them private if they reveal sensitive information.

```sh
node certify.mjs < batch.json
```

For the small example the packer uses three windows. The lower bound is two. The output includes `gap: 1` and `optimal: false`. This flag means a proof is missing. In this example an alternative arrangement really does fit in two windows, as shown in [PACK.md](PACK.md).

```js
import {packLengths} from './pack.mjs';
import {certifyPacking} from './packing-proof.mjs';
const a = [6,6,6];
const p = packLengths(a,10);
const c = {capacity:10,steps:[[0,0],[6,1]]};
console.log(certifyPacking(a,10,p,c));
```

The quick bounds require no solver. For each observed length x, count items at least that large. A window holds at most floor(capacity / x) such items. For a second bound, sweep thresholds t from 1 through half the capacity rounded up. Ignore items smaller than t. Charge a full window for each length greater than capacity − t because it cannot share with any remaining item. Charge the actual length for everything else. The implementation sorts the points where these charges change. The quick bounds take O(n log(n+1)) time for n rows.

An optional certificate consists of the exact window capacity and 2 to 4,097 integer pairs starting at [0,0]. Both coordinates must strictly increase. The last starting length cannot exceed capacity and the largest weight is at most 1,000,000. The checker validates superadditivity in O(s²) time for s steps and then totals the weights in O(n log s). All four bounds apply to any valid assignment of these lengths. The checker verifies the specific best-fit plan before comparing it with the highest bound.

## Optional certificate search

When the quick bounds leave a gap, the optional [Python search](find_bound.py) can propose weights. It uses Python 3.10+ with NumPy and SciPy including HiGHS. It accepts up to 4,096 lengths, capacity 1 through 4,096 and a compact UTF-8 JSON batch up to 128 KiB. Use a fresh private directory for generated inputs and certificates.

```sh
node certify.mjs --sample-input > batch.json
python3 -B find_bound.py < batch.json > weights.json
node certify.mjs --certificate weights.json < batch.json
python3 -B -m unittest find_bound_test
```

To use your own file, skip the first command. Paste the contents of weights.json into **Optional weight certificate** in the workbench, using matching capacity and lengths. Keep the original lengths separately. The browser never starts the Python process.

The search maximizes the batch weight among symmetric, nondecreasing candidate functions. It adds violated constraints in rounds, converts the result to integers and repairs the inequalities with integer arithmetic. The JavaScript checker validates the proposed function from scratch. Valid functions can differ across solver versions and can leave a gap. Search is limited to 32 rounds, 32,768 cuts, 25,000 simplex iterations per round and a 30-second solver budget. Initialization, validation and output take additional time. If it fails, use the quick bounds.

Only seek a proof when the value of knowing the minimum justifies the extra work. The proof optimizes window count alone. Training cost depends on the kernel, masks, devices and workload.
