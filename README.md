# Darby Accelerators

Small, optional tools for doing less repeated computation. Plan a prompt batch, pack sequences without truncation, rerun historical counts or review evidence changes. Each module can be used independently. The code and reference benchmarks run locally with no account, hosted service, model download or runtime dependency.

## Start with your workload

| If you need to… | Start here | Check before using it |
| --- | --- | --- |
| Reuse repeated prompt prefixes | [Prefix scheduler](PROMPTS.md) | Only reorder independent requests within a single compatible cache and trust domain. |
| Balance parallel requests | [Cold worker planner](LANES.md) | Lower peak load can increase total work. |
| Check whether fewer windows are possible | [Packing certificate](PROOF.md) | A zero gap proves the minimum for this batch only. |
| Fit context into a token limit | [Context selector](PROMPTS.md) | Lock required instructions and review all omissions. |
| Fit token sequences into fewer windows | [Packing and independent verifier](PACK.md) | Compare window count and padding. No oversized item is silently cut. |
| Materialize segmented training inputs | [Batch layout](LAYOUT.md) | The attention kernel must honor every segment boundary. |
| Query time ranges, bins or nearest events | [Adaptive time index](TIME.md) | Both range endpoints are included. Histogram bins are half open. |
| Replay only information available by a historical cutoff | [As-of index](ASOF.md) | Each observation is counted independently. |
| Combine categorical filters | [Facet index](FACETS.md) | Check the selected population and the meanings of missing values. |
| Plot a long time series | [Peak-preserving envelope](SERIES.md) | Keep the actual row positions for each visible peak or trough. |
| Count points in many geographic boxes | [Point index](POINTS.md) | Specify whether a box crosses the antimeridian. |
| Catch a renewal when the record number changes | [Evidence review workers](SWARM.md) | Verify stable identities, coverage, permission to use the inputs and source quality. |

## Open the token workbench

Use Node.js 22 or newer for the command line tools. For the optional browser interface, run this from a clean checkout with Python 3. Open [the local workbench](http://127.0.0.1:8765/) in a modern browser. Stop the server with Ctrl+C.

```sh
python3 -m http.server 8765 --bind 127.0.0.1
```

Select **Prefix reuse**, **Window packing** or **Context budget**. Start with synthetic values. Try **Window packing → Try the 4,096-example proof** to check an optimal allocation, or increase **Worker limit** in **Prefix reuse** to see the added cost of restarting a cache. The page works independently of the API and MCP server. Keep real token IDs and exported plans private.

## Use a module

```js
import {indexTimes} from './time-index.mjs';
import {indexAsOf} from './asof-index.mjs';
const event = [10, 14, 14, 21];
const known = [11, 21, 15, 21];
console.log(indexTimes(event).count(10, 14));              // 3
console.log(indexAsOf(event, known).count(10, 14, 15));    // 2
```

Use integer UTC milliseconds. For a single query, a direct scan can be much faster. Build a snapshot once for repeated queries and rebuild when the input changes.

## Connect a local client

The [JavaScript registry](agent-tools.mjs), [MCP server](MCP.md) and [HTTP API](API.md) expose the same nine bounded operations. The API starts only on the loopback interface with a temporary session credential. MCP uses standard input and output. They do not deploy, host a model, execute agent instructions, fetch records, deliver messages or accept payments. A one-off time, category or geographic count scans directly. Add optional `windows`, `groups` or `boxes` to share construction across several questions in a single call. The corresponding `extraCounts` follow input order. For later calls, reuse the library objects directly to avoid rebuilding.

```sh
node --input-type=module -e "import {listTools} from './agent-tools.mjs'; console.log(listTools().map(t=>t.name))"
node -e "import('./agent-tools.mjs').then(async m=>console.log(await m.callTool('darby_changes',{})))"
```

The example runs a fixed review workflow with two local worker threads. It compares synthetic records by facility, checks the answer using an independent scan and returns a receipt. Its checks concern the data supplied. They cannot verify facts about the world or grant permission for any action.

## Check before relying on a speedup

```sh
node --test --test-concurrency=1 *.test.mjs
node benchmark.mjs
node measure.mjs
node compute.mjs
node certify.mjs --example
node measure-lanes.mjs
```

[Benchmark results](RESULTS.md) include controls where a scan or the original order can win. [Measurement notes](MEASURE.md) explain warm-up, separate construction costs and synthetic distributions. The [compute experiment](PROMPTS.md) tests an actual small CPU kernel with identical outputs. It measures neither production inference nor monetary savings. The optional browser checks use Python Playwright and Chromium via `python3 lab.test.py`.

## Open source and services

The modules, tests, workbench and local interfaces are available under [Apache License 2.0](LICENSE). You can run them independently. Optional integration, managed execution, licensed data updates and custom reporting could be offered separately. This checkout contains no paid service or entitlement to third-party data.

[CETRIS in Halo](https://github.com/darbybailey/halo/blob/submit/opt-hf/competition/submission.yaml) explores data preparation for model training. [CETRISx2](https://github.com/darbybailey/CETRISx2) explores tree layout and verification. The tools here are independent implementations with their own tests and limits.
