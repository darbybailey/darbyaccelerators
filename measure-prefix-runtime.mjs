// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {runAttention} from './prefix-runtime.mjs';

const sha=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const policies=['none','previous','lru','grouped'];
const warmups=2, trials=8;
function measure(groups,shared){
  let seed=31;
  const draw=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>4)%60000;
  const stems=Array.from({length:groups},(_,i)=>[i,...Array.from({length:shared-1},draw)]);
  const rows=Array.from({length:96},(_,i)=>[...stems[i%groups],...Array.from({length:128-shared},draw)]);
  const expected=runAttention(rows).outputs;
  const results=Object.fromEntries(policies.map(name=>[name,{ms:[]}]));
  for(let round=0;round<warmups+trials;round++){
    for(let j=0;j<policies.length;j++){
      const policy=policies[(j+round)%policies.length];
      const start=performance.now();
      const result=runAttention(rows,{policy,stem:112,block:16,entries:8});
      const elapsed=performance.now()-start;
      assert.deepEqual(result.outputs,expected);
      const {pairs,prefill,evictions,cacheBytes}=result;
      const r=results[policy];
      const counts={pairs,prefill,evictions,cacheBytes};
      if(r.counts) assert.deepEqual(r.counts,counts);
      r.counts=counts;
      if(round>=warmups) r.ms.push(+elapsed.toFixed(4));
    }
  }
  for(const r of Object.values(results)){
    const sorted=r.ms.slice().sort((a,b)=>a-b);
    r.medianMs=+((sorted[3]+sorted[4])/2).toFixed(3);
  }
  return {groups,shared,inputSha256:sha(rows),outputSha256:sha(expected.map(x=>[...x])),results};
}
console.log(JSON.stringify({node:process.version,platform:process.platform,arch:process.arch,
  warmups,trials,requests:96,length:128,entries:8,stem:112,block:16,
  cases:[[8,112],[9,112],[8,96],[96,112]].map(args=>measure(...args))},null,2));
