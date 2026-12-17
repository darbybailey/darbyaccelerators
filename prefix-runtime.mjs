// SPDX-License-Identifier: Apache-2.0
import {planPrefixes} from './prompt.mjs';

// Synthetic CPU reference, same causal head as compute.mjs. The state includes
// prefix outputs because the caller requests every position, not just the last.
function state(n) {
  return {key:new Float64Array(4*n), v:new Float64Array(n), y:new Float64Array(n)};
}
function copy(to, from, n) {
  to.key.set(from.key.subarray(0,4*n));
  to.v.set(from.v.subarray(0,n));
  to.y.set(from.y.subarray(0,n));
}
function evaluate(row, start, {key,v,y}) {
  let pairs=0;
  for(let t=start;t<row.length;t++){
    const word=row[t]+.01*t;
    const a=Math.sin(word), b=Math.cos(word), c=Math.sin(word/13), d=Math.cos(word/17);
    key[4*t]=b; key[4*t+1]=c; key[4*t+2]=d; key[4*t+3]=a;
    v[t]=Math.cos(word/31);
    let sum=0, weight=0;
    for(let u=0;u<=t;u++){
      const k=4*u;
      const w=Math.exp(.5*(a*key[k]+b*key[k+1]+c*key[k+2]+d*key[k+3]));
      weight+=w;
      sum+=w*v[u];
    }
    y[t]=sum/weight;
    pairs+=t+1;
  }
  return pairs;
}
function common(a,b,limit) {
  let n=0;
  while(n<limit && a[n]===b[n]) n++;
  return n;
}

/** One cold, independent batch. Grouping requires permission to reorder.
 * LRU matches exactly the first stem tokens and never reorders requests.
 * Limits keep this quadratic teaching runtime small.
 */
export function runAttention(rows,{policy='none',block=16,stem=112,entries=8}={}) {
  if(!['none','previous','grouped','lru'].includes(policy) ||
     ![block,stem,entries].every(Number.isSafeInteger) ||
     block<1 || block>2048 || stem<1 || stem>2048 || entries<1 || entries>64)
    throw new RangeError('Check policy, block, stem and entry limit.');
  if(!Array.isArray(rows) || rows.length>4096) throw new RangeError('Use up to 4096 rows.');
  let longest=0, budget=0;
  for(const row of rows){
    if(!(Array.isArray(row) || row instanceof Uint32Array) || !row.length || row.length>2048)
      throw new TypeError('Use 1 to 2048 token IDs per row.');
    for(const id of row) if(!Number.isSafeInteger(id) || id<0 || id>0xffffffff)
      throw new TypeError('Expected uint32 token IDs.');
    longest=Math.max(longest,row.length);
    budget+=row.length*(row.length+1)/2;
    if(budget>32_000_000) throw new RangeError('Split batches above 32 million causal pairs.');
  }
  const order=policy==='grouped'?planPrefixes(rows,block).order:rows.map((_,i)=>i);
  const scratch=state(longest), cache=[], outputs=[], reuse=[];
  let previous, pairs=0, prefill=0, evictions=0;
  for(const id of order){
    const row=rows[id];
    let hit=0, insert=false;
    if(policy==='lru' && row.length>=stem){
      const index=cache.findIndex(e=>common(row,e.ids,stem)===stem);
      if(index<0) insert=true;
      else {
        const [entry]=cache.splice(index,1);
        cache.push(entry);
        copy(scratch,entry,stem);
        hit=stem;
      }
    } else if((policy==='previous'||policy==='grouped') && previous){
      hit=common(row,previous,Math.min(row.length,previous.length));
      hit-=hit%block;
    }
    pairs+=evaluate(row,hit,scratch);
    if(insert){
      let entry;
      if(cache.length===entries){
        entry=cache.shift();
        evictions++;
      } else entry={...state(stem),ids:new Uint32Array(stem)};
      for(let j=0;j<stem;j++) entry.ids[j]=row[j];
      copy(entry,scratch,stem);
      cache.push(entry);
    }
    prefill+=row.length-hit;
    reuse[id]=hit;
    outputs[id]=scratch.y.slice(0,row.length);
    previous=row;
  }
  return {outputs,reuse,pairs,prefill,evictions,cacheBytes:cache.length*stem*(6*8+4)};
}
