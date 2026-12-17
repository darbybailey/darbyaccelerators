# Point index

Use a point index to count observations in a map window or recover the original rows in a chart selection. Build one snapshot per data revision, then reuse it as the viewport changes. For a single query, a direct pass is often cheaper.

```js
import { indexPoints, indexLonLat } from './point-index.mjs';

const xy = indexPoints([4, 7, 4, 6], [1, 8, 1, 4]);
console.log(xy.size);                  // 4
console.log(xy.count(4, 1, 6, 4));    // 3
console.log(xy.positions(4, 1, 4, 1)); // [0, 2]

const map = indexLonLat([179.5, -178, 20, 175], [3, 7, 1, 50]);
console.log(map.count(170, 0, -170, 10));     // 2
console.log(map.positions(170, 0, -170, 10)); // [0, 1]
```

## Coordinate rules

- Both constructors take two equal-length arrays or numeric typed arrays. Each pair of finite JavaScript numbers describes one row. A missing value, numeric string, null, infinity, or NaN raises a TypeError. Empty arrays are valid.
- Both indexes expose `size`, `count(minX, minY, maxX, maxY)` and `positions(minX, minY, maxX, maxY)`. All four edges are inclusive. A point or line is a valid rectangle. Adjacent windows can therefore share boundary points.
- `indexPoints` uses ordinary Cartesian coordinates. Reversing either boundary pair raises a RangeError.
- `indexLonLat` takes longitudes first and latitudes second, in degrees. Queries use `(west, south, east, north)`. Longitudes must be in [−180, 180], latitudes in [−90, 90], and south cannot exceed north. The same limits apply to input points.
- West greater than east selects [west, 180] and [−180, east]. Each input row counts once. The stored values −180 and 180 remain distinct. Use `(180, -90, -180, 90)` for both seam values, `(-180, -90, 180, 90)` for the whole world, or equal west and east for one stored longitude. No rounding, projection, geodesic calculation, or coordinate normalization is applied.
- Positions are zero-based, sorted by original input row, and include each matching row even if coordinates repeat. Editing a result array or the source columns leaves the snapshot unchanged. Rebuild after changing coordinates or reordering rows.

## Cost and limits

A packed k-d tree splits on the wider coordinate span at the median. Each node holds the actual bounding box of its rows. A disjoint box is skipped, a contained box contributes its entire size, and a partially overlapping leaf checks at most 64 points. A group of identical points can stop splitting earlier. Floating-point spans only choose the split axis. Every inclusion decision compares the original numeric coordinates directly.

Construction normally costs O(n log n). To bound poor pivot choices, selection falls back to sorting a temporary coordinate slice. With an O(m log m) native sort for a slice of length m, a conservative construction bound is O(n log² n). The retained typed arrays use 20 bytes per row plus 32 bytes per allocated node. The node capacity is twice the smallest power of two at least as large as max(1, n / 64), minus one. For 100,000 rows that is 2,131,040 bytes total, excluding runtime overhead, source columns and temporary allocations.

A count can finish at the root, but a poorly aligned window may still require O(n) work. Request positions only when you need the records. Small results sort the matching row numbers. Larger results use a temporary bitset, about one bit per input row, to emit ascending positions. The index uses 32-bit row IDs. Browser memory and typed-array limits usually constrain the dataset first. Construction and queries are synchronous. For large batches, keep the index inside a worker and send it query bounds.

## Verify

```sh
node --test point-index.test.mjs
```

The tests compare counts and positions with a direct scan across closed rectangles, wrapped windows, duplicates, extreme values, and seeded synthetic data. When timing your own workload, compare the scan with construction plus the full query batch. Measure counts and row retrieval separately.
