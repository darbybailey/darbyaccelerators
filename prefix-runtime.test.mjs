// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {runAttention} from './prefix-runtime.mjs';
import {planPrefixes} from './prompt.mjs';

test('a hit refreshes recency, short inputs bypass the cache and a partial match misses',()=>{
  const rows=[[1,2,9],[1,3],[1,2,4],[1],[1,4],[1,2],[1,3]];
  const r=runAttention(rows,{policy:'lru',stem:2,entries:2});
  assert.deepEqual(r.reuse,[0,0,2,0,0,2,0]);
  assert.equal(r.evictions,2);
  assert.equal(r.cacheBytes,2*2*52);
  assert.deepEqual(r.outputs,runAttention(rows).outputs);
  assert.deepEqual(runAttention([[1,2]],{policy:'lru',stem:2}).reuse,[0]);
});

test('interleaving one more stem than slots evicts every hit',()=>{
  const rows=Array.from({length:12},(_,i)=>[i%3,i]);
  const run=entries=>runAttention(rows,{policy:'lru',stem:1,entries});
  assert.equal(run(2).prefill,24);
  assert.equal(run(2).evictions,10);
  assert.equal(run(3).prefill,15);
  assert.equal(run(3).pairs,27);
  assert.deepEqual(run(3).outputs,run(2).outputs);
});

test('variable lengths, full hits and original order agree with independent single requests',()=>{
  let seed=7887;
  const draw=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>8)%n;
  for(let trial=0;trial<100;trial++){
    const rows=Array.from({length:20},()=>Uint32Array.from({length:1+draw(16)},()=>draw(3)));
    rows.push(rows[0],Uint32Array.of(0xffffffff));
    const expected=rows.map(row=>runAttention([row]).outputs[0]);
    const block=1+draw(5), plan=planPrefixes(rows,block);
    for(const policy of ['previous','grouped','lru']){
      const r=runAttention(rows,{policy,block,stem:block,entries:1+draw(6)});
      assert.deepEqual(r.outputs,expected);
      assert.equal(r.pairs,plan.attentionPairs-r.reuse.reduce((n,h)=>n+h*(h+1)/2,0));
      if(policy!=='lru') assert.equal(r.pairs,plan[policy==='previous'?'original':'planned'].attentionPairs);
    }
  }
});
test('bounded work and exact ID validation',()=>{
  for(const rows of [[[]],[[1,,2]],[[2**32]],[[-1]],[[.5]],Array(16).fill(new Uint32Array(2048))])
    assert.throws(()=>runAttention(rows));
  for(const opts of [{entries:0},{entries:65},{block:0},{policy:'other'},{stem:.5},{stem:2049}])
    assert.throws(()=>runAttention([],opts));
});
