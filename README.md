# Darby Accelerators

Small, optional performance tools you can measure on your own workload. Start with the simplest correct method. Check the result before comparing runtimes.

## Time range index

How many events were published between two dates? For one question, scan the timestamps. For hundreds of questions about the same collection, build an index once and reuse it. [time-index.mjs](time-index.mjs) is a standalone ES module with no dependencies, network access or disk writes.

```js
import { indexTimes } from './time-index.mjs';
const times = ['2025-04-12', '2025-03-10', '2025-04-24'].map(day => Date.parse(day));
const index = indexTimes(times);
const start = Date.parse('2025-04-01T00:00:00Z');
const end = Date.parse('2025-04-30T23:59:59.999Z');
console.log(index.count(start, end));      // 2
console.log(index.positions(start, end));  // [0, 2]
```

Use integer timestamps in UTC milliseconds. Both ends are included. Positions refer to the original input order and are returned chronologically, with ties in input order. Rebuild after a change. The snapshot uses extra memory proportional to the input size. Each desk can decide whether to use this module. No desk is required to load it.

## Check the work

Run locally with Node.js 22 or newer. No install step.

```sh
node --test time-index.test.mjs
node benchmark.mjs
```

The benchmark asks 500 inclusive range questions about 50,000 fictional timestamps. It checks every answer against a direct scan, then reports the median of five measured runs after warm-up. Compare scan time with the combined construction and query time. This measures counts only. It excludes file loading, rendering, record retrieval and application startup. Try your own distributions and include the cost of rebuilding.

## Related work

[CETRIS in Halo](https://github.com/darbybailey/halo/blob/submit/opt-hf/competition/submission.yaml) explores dataset preparation for model training. [CETRISx2](https://github.com/darbybailey/CETRISx2) explores tree layout and verification. Those projects are maintained separately. This repository contains the original time index, tests and benchmark.

## License

[Apache License 2.0](LICENSE) for this repository. Linked projects retain their respective terms.
