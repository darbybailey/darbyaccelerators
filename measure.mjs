// Apache-2.0. Deterministic synthetic inputs only. See MEASURE.md.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { indexTimes } from './time-index.mjs';
import { indexFacets } from './facet-index.mjs';
import { indexSeries } from './series-index.mjs';
import { indexPoints } from './point-index.mjs';
import { indexAsOf } from './asof-index.mjs';

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== '--quick')) {
  throw new Error('Usage: node measure.mjs [--quick]');
}
const quick = args.length === 1;
const trials = 5;
const epoch = 1704067200000;
const day = 86400000;

function random(seed) {
  return n => {
    // xorshift32 with a fixed nonzero initial state per fixture.
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return Math.floor((seed >>> 0) * n / 4294967296);
  };
}

function time(n, q, draw) {
  const ticks = Float64Array.from({ length: n }, () => epoch + day * draw(3650));
  const requests = Array.from({ length: q }, () => {
    const a = epoch + day * draw(3650);
    return [a, a + day * draw(365)];
  });
  return {
    input: { ticks, requests },
    build: () => indexTimes(ticks),
    query: idx => idx.counts(requests),
    scan() {
      const out = new Uint32Array(q);
      for (let j = 0; j < q; j++) {
        const [a, b] = requests[j];
        let count = 0;
        for (let i = 0; i < n; i++) {
          const t = ticks[i];
          if (t >= a && t <= b) count++;
        }
        out[j] = count;
      }
      return out;
    }
  };
}

function facet(n, q, draw) {
  const region = Uint8Array.from({ length: n }, () => draw(16));
  const category = Uint8Array.from({ length: n }, () => draw(8));
  const columns = { region, category };
  const requests = Array.from({ length: q }, () => {
    const a = draw(16);
    return { region: [a, (a + 1 + draw(15)) % 16], category: draw(8) };
  });
  return {
    input: { columns, requests },
    build: () => indexFacets(columns),
    query: idx => Uint32Array.from(requests, f => idx.count(f)),
    scan() {
      const out = new Uint32Array(q);
      for (let j = 0; j < q; j++) {
        const { region: [a, b], category: target } = requests[j];
        let count = 0;
        for (let i = 0; i < n; i++) {
          if (category[i] === target && (region[i] === a || region[i] === b)) count++;
        }
        out[j] = count;
      }
      return out;
    }
  };
}

function point(n, q, draw) {
  const x = Int32Array.from({ length: n }, () => draw(4096));
  const y = Int32Array.from({ length: n }, () => draw(4096));
  const requests = Array.from({ length: q }, () => {
    const left = draw(3584), bottom = draw(3584);
    return [left, bottom, left + 32 + draw(481), bottom + 32 + draw(481)];
  });
  return {
    input: { x, y, requests },
    build: () => indexPoints(x, y),
    query: idx => Uint32Array.from(requests, ([l, b, r, t]) => idx.count(l, b, r, t)),
    scan() {
      const out = new Uint32Array(q);
      for (let j = 0; j < q; j++) {
        const [l, b, r, t] = requests[j];
        let count = 0;
        for (let i = 0; i < n; i++) {
          if (x[i] >= l && x[i] <= r && y[i] >= b && y[i] <= t) count++;
        }
        out[j] = count;
      }
      return out;
    }
  };
}

function asof(n, q, draw) {
  const events = Float64Array.from({ length: n }, () => epoch + draw(365 * day));
  const available = Float64Array.from(events, t => t + draw(7 * day));
  const requests = Array.from({ length: q }, () => {
    const a = epoch + draw(335 * day);
    return [a, a + 30 * day, a + draw(37 * day)];
  });
  return {
    input: { events, available, requests },
    build: () => indexAsOf(events, available),
    query: idx => idx.counts(requests),
    scan() {
      const out = new Uint32Array(q);
      for (let j = 0; j < q; j++) {
        const [a, b, cutoff] = requests[j];
        let count = 0;
        for (let i = 0; i < n; i++) {
          const t = events[i];
          if (t >= a && t <= b && available[i] <= cutoff) count++;
        }
        out[j] = count;
      }
      return out;
    }
  };
}

function series(n, q, draw) {
  let t = 0;
  const ticks = Float64Array.from({ length: n }, () => t += draw(5));
  const values = Int32Array.from({ length: n }, () => draw(10001) - 5000);
  const pixels = 256;
  const requests = Array.from({ length: q }, () =>
    [draw(Math.floor(t / 4)), t - draw(Math.floor(t / 4))]);
  return {
    input: { ticks, values, pixels, requests },
    build: () => indexSeries(ticks, values),
    query: idx => requests.map(([a,b]) => idx.envelope(a, b, pixels)),
    scan() {
      return requests.map(([a,b]) => {
        const out = new Uint32Array(2 * pixels);
        const width = b - a + 1;
        let used = 0, previous = -1, min = 0, max = 0;
        // Fixture sizes keep all intermediate integer products exact.
        for (let i = 0; i < n; i++) {
          const tick = ticks[i];
          if (tick < a) continue;
          if (tick > b) break;
          const bin = Math.floor((tick - a) * pixels / width);
          if (bin !== previous) {
            if (previous >= 0) {
              out[used++] = Math.min(min, max);
              if (min !== max) out[used++] = Math.max(min, max);
            }
            previous = bin;
            min = max = i;
          } else if (values[i] < values[min]) min = i;
          else if (values[i] > values[max]) max = i;
        }
        if (previous >= 0) {
          out[used++] = Math.min(min, max);
          if (min !== max) out[used++] = Math.max(min, max);
        }
        return out.subarray(0, used);
      });
    }
  };
}

function sha256(value) {
  const json = JSON.stringify(value, (_, v) => ArrayBuffer.isView(v) ? Array.from(v) : v);
  return createHash('sha256').update(json).digest('hex');
}
function stats(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted[mid];
  const deviations = sorted.map(x => Math.abs(x - median)).sort((a,b) => a - b);
  return {
    min: sorted[0], median, p90: sorted[Math.ceil(.9 * sorted.length) - 1],
    max: sorted.at(-1), mad: deviations[mid]
  };
}
function measure(index, make, workload, rows, queries, seed) {
  const f = make(rows, queries, random(seed));
  const inputSha256 = sha256(f.input);
  const samples = [];
  const expected = f.scan();
  assert.equal(expected.length, queries);
  assert.deepStrictEqual(f.query(f.build()), expected, index + ' warm-up mismatch');

  for (let i = 0; i < trials; i++) {
    const sample = { scanFirst: i % 2 === 0 };
    let scanned, indexed;
    function runScan() {
      const start = performance.now();
      scanned = f.scan();
      sample.scan = performance.now() - start;
    }
    function runIndex() {
      const start = performance.now();
      const snapshot = f.build();
      const built = performance.now();
      indexed = f.query(snapshot);
      const done = performance.now();
      sample.build = built - start;
      sample.query = done - built;
      sample.buildAndQuery = done - start;
    }
    if (sample.scanFirst) { runScan(); runIndex(); }
    else { runIndex(); runScan(); }
    // Every element of each ordered batch is compared, including all plotted positions.
    assert.deepStrictEqual(scanned, expected, index + ' reference drift in trial ' + (i + 1));
    assert.deepStrictEqual(indexed, expected, index + ' result mismatch in trial ' + (i + 1));
    samples.push(sample);
  }
  assert.equal(sha256(f.input), inputSha256, index + ' changed its inputs');
  const timingsMs = Object.fromEntries(['scan','build','query','buildAndQuery'].map(
    key => [key, stats(samples.map(s => s[key]))]));
  const total = timingsMs.buildAndQuery.median;
  return {
    index, workload, rows, queries, seed, inputSha256, resultSha256: sha256(expected),
    equal: true, timingsMs, speedupIncludingBuild: total ? timingsMs.scan.median / total : null,
    samples
  };
}

const cases = [];
const fixtures = {time, facet, series, point, asof};
for (const [index, make] of Object.entries(fixtures)) {
  const seed = 73173 + cases.length;
  cases.push(measure(index, make, 'single', 2048, 1, seed));
  const rows = index === 'series' ? (quick ? 20000 : 200000) : (quick ? 8192 : 50000);
  const queries = index === 'series' ? (quick ? 8 : 70) : (quick ? 32 : 512);
  cases.push(measure(index, make, 'repeated', rows, queries, seed + 1));
}
console.log(JSON.stringify({
  format: 'darby-measure/1', node: process.version, platform: process.platform,
  architecture: process.arch, quick, warmups: 1, measuredRuns: trials, cases
}, null, 2));
