// SPDX-License-Identifier: Apache-2.0
// Compare three scheduling policies on exactly the same grouped order.
// Only the planner runs. Worker load is measured in modeled attention pairs.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {planPrefixes} from './prompt.mjs';
import {planLanes} from './lanes.mjs';

const workers = 4, blockSize = 16, metric = 'attentionPairs';
const pair = n => n * (n + 1) / 2;
const policies = ['equalRows','weighted','minimax'];
const hash = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
function rowsFor(name) {
  let seed = 61;
  const next = () => (seed = (Math.imul(seed,1664525) + 1013904223) >>> 0);
  return Array.from({length:256}, (_, i) => {
    // Eight groups. Long rows cluster in two groups in the uneven workload.
    const group = i % 8;
    const length = name === 'uniform' ? 256 : (group < 2 ? 512 : 128) + ((next() >>> 8) % 128);
    const shared = name === 'uniform' ? 0 : name === 'oneStem' ? 96 : 112;
    return Array.from({length}, (_, k) => k < shared ? (name === 'oneStem' ? 1 : group+1)
      : k === shared ? 1000+i : next());
  });
}

// The weighted baseline uses nearest cumulative serial-work quantiles.
// Each worker gets at least one row. Evaluation pays every cache restart.
function baseline(rows, weighted) {
  const {order,planned} = planPrefixes(rows,blockSize), n = order.length;
  const cuts = [0];
  const sums = [0];
  if (weighted) for (const [i,id] of order.entries()) {
    sums.push(sums[i] + pair(rows[id].length) - pair(planned.reuse[i]));
  }
  for (let k=1;k<workers;k++) {
    let j = Math.floor(k*n/workers);
    if (weighted) {
      const target = k * sums[n] / workers;
      j = cuts.at(-1) + 1;
      while (j < n-(workers-k) && Math.abs(sums[j+1]-target) <= Math.abs(sums[j]-target)) j++;
    }
    cuts.push(j);
  }
  cuts.push(n);
  return {lanes:cuts.slice(1).map((end, i) => ({rows:order.slice(cuts[i], end)}))};
}

// Recompute every cold start and pair count outside the timing interval.
function replay(rows, order, plan) {
  const lanes = plan.lanes.map(l => l.rows);
  assert.deepEqual(lanes.flat(),order);
  assert.ok(lanes.length <= workers);
  const loads = [];
  for (const ids of lanes) {
    let last = [], work = 0;
    for (const id of ids) {
      const row = rows[id];
      let saved=0;
      while (saved<last.length && saved<row.length && row[saved]===last[saved]) saved++;
      for (let k=saved-saved%blockSize;k<row.length;k++) work+=k+1;
      last=row;
    }
    loads.push(work);
  }
  const total=loads.reduce((a,b)=>a+b,0), peak=Math.max(...loads);
  if (plan.peak) {
    assert.equal(plan.peak[metric],peak);
    assert.equal(plan.total[metric],total);
  }
  return {loads,peak,total,assignment:hash(lanes)};
}

function measure(name) {
  const rows = rowsFor(name);
  const {order,planned} = planPrefixes(rows,blockSize);
  const planners = [()=>baseline(rows,false),()=>baseline(rows,true),
    ()=>planLanes(rows,{workers,blockSize,metric})];
  const samples = [[],[],[]], results = [];
  for (let r=0;r<12;r++) {
    for (let j=0;j<3;j++) {
      const id=(r+j)%3;
      const start=performance.now(), plan=planners[id](), ms=performance.now()-start;
      const checked=replay(rows,order,plan);
      if (results[id]) assert.deepEqual(checked,results[id]);
      results[id]=checked;
      if (r>=3) samples[id].push(+ms.toFixed(4));
    }
  }
  assert.ok(results[2].peak <= Math.min(results[0].peak,results[1].peak));
  if (name==='uniform') assert.equal(results[2].peak,results[0].peak);
  return {name,inputSha256:hash(rows),requests:rows.length,groupedSerialPairs:planned.attentionPairs,
    ...Object.fromEntries(policies.map((key,id)=>[key,{...results[id],
      plannerMedianMs:samples[id].slice().sort((a,b)=>a-b)[4],plannerRunsMs:samples[id]}]))};
}

console.log(JSON.stringify({runtime:process.version,arch:process.arch,workers,blockSize,metric,
  method:'Single process planner timing only. Work counts replayed after planning. Three warmups, nine trials in rotating order.',
  workloads:['uneven','oneStem','uniform'].map(measure)},null,2));
