# Review changes across record versions

A facility can keep the same identifier while its notices get new record IDs. This Node.js 22+ module compares what was available at two instants and gives a reviewer a short, traceable list. It uses two local worker threads with five fixed roles. It does not fetch URLs, run external programs, accept executable rules, or write records.

```js
import { runSwarm, exampleSwarm } from './swarm.mjs';

const input = exampleSwarm();
const result = await runSwarm(input);
console.log(result.summary.changedId);        // 1
console.log(result.changes[0].facility);      // Hall-1
console.log(result.verification.agreed);      // true
console.log(result.humanReviewOnly);         // true
```

## Input

Pass a plain object containing `before`, `after`, `records`, and optionally `expectedFacilities`. Cutoffs increase strictly. Use UTC times with seconds and optional three-digit milliseconds, for example `2025-02-01T00:00:00Z`. Both cutoffs include observations available at that instant.

| Record field | Rule |
| --- | --- |
| facility | Stable entity key shared across versions. |
| id | Record key. A key used by more than one facility creates a conflict. |
| available | Earliest instant the observation was available under the replay rules. |
| event | Optional UTC event instant. An event on or before the first cutoff first available between cutoffs counts as late. |
| rights | Exact string `public`. Verify permission before submitting any record. |
| source | HTTPS locator, up to 256 characters, with a dotted DNS-style hostname and optional simple path. Exclude credentials, ports, query strings, fragments and secrets. |
| text | Nonblank text up to 1,024 UTF-16 units. Exact spelling and whitespace matter. |

Both key types use 1–48 ASCII letters, digits or the characters `._:-`, beginning with a letter or digit. Use stable keys free of personal information. Source checks consider syntax only. The program cannot establish public access, permission or truth. Use synthetic examples or inputs you have independently cleared for this use.

The module accepts at most 5,000 records, up to 5,000 distinct expected facility keys and about 4 MiB of compact normalized JSON. Fields must be Unicode strings. Unknown fields, oversized values, getters, sparse arrays and invalid envelopes reject the call. The optional transport can impose a lower limit. An omitted expected list leaves completeness unknown.

## Review rules

1. **Intake** checks rights, provenance, identifiers, dates and text. The first failure counts once for each rejected row. Later observations are deferred, then exact duplicate claims collapse. A row digest covers the facility, record ID, normalized availability, event or null, source, rights and text in that order as a JSON array.
2. **Matching** orders the admitted rows by facility and availability. Each facility contributes the latest claim at each cutoff. Distinct claims tied at either winning time, or a record ID shared across facilities in the admitted corpus, withhold that facility from the change list.
3. **Verification** independently scans admitted rows at both cutoffs and checks record ownership. A disagreement between the ordered selection and direct scan rejects the review. The two algorithms share intake and cannot independently validate source truth.
4. **Receipt** records normalized cutoffs, counts, failure categories and SHA-256 digests of the admitted evidence, expected scope and review inputs including the two selection digests. These checks support reproducibility. They do not sign a report or authenticate a source.
5. **Coverage** counts expected keys present among admitted rows, including disputed keys. It reports unresolved facilities and expected keys without evidence separately. A missing key cannot prove a deletion. A lack of new records leaves the last eligible version in place.

`changedId` means a different record identifier for the same facility, even if wording is identical. `revised` means new text under the same identifier, `added` means first seen after the initial cutoff, and `unchanged` covers other resolved pairs. A different ID alone cannot establish a renewal. Every result requires human interpretation. The `review` status flags missing or unknown coverage, missing evidence, rejected inputs, conflicts or truncated samples. `ok` never authorizes an action.

At most 50 changes and 10 examples each of conflicts and missing keys are returned. The change list includes IDs, dates and digests. It omits raw text and source URLs. Digests and IDs can still link records. Treat reports with care. Sorted selections and digests are insensitive to row order.

## Bounds and checks

Two workers per active review run the matching and direct verification stages concurrently. The module services one review at a time and admits up to four calls including pending work. A 15-second budget includes queue time. Expiry, worker failure or disagreement yields no partial decision. Workers are terminated before starting the next review. Intake and copying use bounded memory. The direct scan costs O(rows × facilities), so keep each review focused on a bounded collection.

```sh
node --test swarm.test.mjs
```

The generated exercise has 47 known renewals with new IDs and five unchanged controls. Seven renewals contain “renew”, 40 use different wording, and all five controls mention renewal guidance. Matching by facility and changed ID flags all 47 constructed positives and no controls. Searching the newer text for “renew” finds seven positives and flags all five controls. This fixture deliberately aligns the positive label with ID changes. It measures the consequences of that assumption and establishes no general precision or recall estimate.

Other checks cover shuffled 5,000-row input, conflicting and backfilled claims, missing facilities, immutable snapshots, bounds, concurrency and deterministic receipt hashes.
