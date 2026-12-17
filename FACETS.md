# Facet index

Use this module when the same table is filtered many times. Each column contains one category per row. The index returns original row numbers, so names, documents and other records can stay in the caller's storage.

## A working example

Run this as an ES module in Node or a browser.

```js
import { indexFacets } from './facet-index.mjs';

const catalog = indexFacets({
  medium: ['print', 'audio', 'audio', 'digital', 'print'],
  section: ['music', 'music', 'history', 'music', 'history'],
  available: [true, true, false, true, true],
});

const wanted = {medium: ['print', 'audio'], section: 'music'};
console.log(catalog.size);                  // 5
console.log(catalog.count(wanted));         // 2
console.log(catalog.positions(wanted));     // [0, 1]
console.log(catalog.positions(wanted, [3, 1, 1])); // [1]
```

### Reuse a time window

For a single query, pass row numbers directly. For repeated questions within the same selection, prepare a subset once. Keep row order aligned across indexes.

```js
import { indexTimes } from './time-index.mjs';

const clock = indexTimes([3000, 1000, 4000, 2000, 5000]);
const first = catalog.subset(clock.positions(1000, 3000));
console.log(first.size);                              // 3
console.log(catalog.positions(wanted, first));        // [0, 1]
console.log(catalog.count({available: true}, first)); // 3
```

Facet answers follow original row order, even when the subset is chronological. A prepared subset belongs to its index. Passing it to a different index or passing a cloned token raises a type error. Input changes require rebuilding the affected snapshots.

## Contract

- `indexFacets(columns)` accepts a plain or null-prototype record with one or more equal-length arrays or numeric typed arrays. Zero rows are valid. At most 4,294,967,295 rows are addressable. Practical limits depend on available memory.
- Each category is a string, finite number, boolean or `null`. Matching preserves types and the exact spelling of text. The values `0` and `-0` match. Missing cells and `undefined` raise errors.
- Filters use the same record shape. A scalar selects one category. An array selects any listed category. Every supplied field must match. Duplicate choices count once. An unknown category contributes zero rows. An unknown field raises an error.
- Omit filters or use `{}` to include every row. A filter such as `{section: []}` selects none. Use `[null]` to select the explicit null category.
- `count(filters, rows)` returns an integer. `positions(filters, rows)` returns a new ascending array. The optional second argument accepts a prepared subset or an iterable of in-range integer row numbers. Duplicate row numbers count once. A single-use generator is consumed on the first call.
- Fields must be own enumerable string data properties. Names like `constructor` and `__proto__` are supported. In object literals write the latter as `{['__proto__']: 'x'}` to create a real field. Use ordinary arrays and trusted iterators. Reading a proxy or running a custom iterator can execute caller code.

## Memory and query cost

For **n** rows the bitmap width is **w = ceil(n / 32)** words. The builder scans each column once. Unique labels store a row number directly. Repeated rare labels store sorted 32-bit row numbers. At **w** occurrences, a list becomes a bitmap. This keeps final posting payload bounded by one 32-bit word per input cell, plus the dictionary, category values and object overhead. With many distinct labels the dictionary can dominate memory.

A single-field count uses a dictionary lookup per distinct choice. A multi-field query may materialize unions. Combining dense choices costs **w** word operations per bitmap. Sparse unions copy row numbers and sort them if the result stays sparse. Intersecting dense filters takes at most **w** word operations per filter. A sparse driver instead checks its candidate rows against the other filters by bit test or binary search. Enumerating results adds work proportional to the output length. Prepared subsets reuse the same postings without rebuilding the selection.

A direct scan can be cheaper for a single request or a frequently changing table. Measure construction and subset preparation alongside query time. Neither network access nor file operations are needed.

## Verification

```sh
node --test facet-index.test.mjs
```

The tests compare counts and positions with a separate row-by-row scan. They cover 21,060 tiny binary table, filter and subset combinations, then seeded mixed-density tables through 8,193 rows. Checks include high bits, partial final words, disjoint unions, singleton labels, input mutation, unusual field names and rejected inputs.
