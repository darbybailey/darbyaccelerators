// SPDX-License-Identifier: Apache-2.0
// Small deterministic causal attention workload. Counts and timings are separate.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {planPrefixes,selectContext} from './prompt.mjs';
import {packLengths,verifyPacking} from './pack.mjs';

const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const ratio=(n,d)=>Number((n/d).toFixed(3));
let seed=31;
function draw(n) {seed=(Math.imul(seed,1664525)+1013904223)>>>0;return (seed>>>4)%n;}
const samples = 5;
const median=values=>values.slice().sort((a,b)=>a-b)[Math.floor(values.length/2)];
function compare(a,b,verify){
  const times=[[],[]];
  for(let trial=-1;trial<samples;trial++){
    const out=[];
    for(const i of trial%2===0?[0,1]:[1,0]){
      const fn=i?b:a,t0=performance.now();
      out[i]=fn();
      const t=performance.now()-t0;
      if(trial>=0)times[i].push(t);
    }
    verify(...out);
  }
  const [base,planned]=times.map(median);
  return {baselineMedianMs:+base.toFixed(3),plannedMedianMs:+planned.toFixed(3),ratio:ratio(base,planned),
    runsMs:times.map(list=>list.map(n=>+n.toFixed(3)))};
}

function inputs(groups){
  const stems=Array.from({length:groups},()=>Array.from({length:112},()=>draw(60000)));
  return Array.from({length:96},(_,i)=>[...stems[i%groups],...Array.from({length:16},()=>draw(60000))]);
}
// One head with four-dimensional keys and queries and one value channel.
// The cached variant keeps one previous prefix and its already-computed outputs.
function run(rows,scheduled){
  const p=scheduled?planPrefixes(rows,16):null;
  const order=p?p.order:rows.map((_,i)=>i);
  const key=new Float64Array(512), v=new Float64Array(128), y=new Float64Array(128);
  let prev,work=0;
  const outputs=new Array(rows.length);
  for(let j=0;j<order.length;j++){
    const id=order[j],row=rows[id];
    let hit=0;
    if(prev){
      while(hit<row.length&&hit<prev.length&&prev[hit]===row[hit])hit++;
      hit-=hit%16;
    }
    if(p && p.planned.reuse[j]!==hit)throw Error('Unverified cache reuse');
    for(let t=hit;t<row.length;t++){
      const word=row[t]+.01*t;
      const q0=Math.sin(word),q1=Math.cos(word),q2=Math.sin(word/13),q3=Math.cos(word/17);
      key[4*t]=q1; key[4*t+1]=q2; key[4*t+2]=q3; key[4*t+3]=q0;
      v[t]=Math.cos(word/31);
      let weight=0,sum=0;
      for(let u=0;u<=t;u++){
        const k=4*u;
        const w=Math.exp(.5*(q0*key[k]+q1*key[k+1]+q2*key[k+2]+q3*key[k+3]));
        weight+=w;sum+=w*v[u];
      }
      y[t]=sum/weight;
      work+=t+1;
    }
    outputs[id]=y.slice(0,row.length);
    prev=row;
  }
  return {work,outputs};
}
function attention(groups){
  const rows=inputs(groups);
  const plan=planPrefixes(rows,16);
  let digest;
  const time=compare(()=>run(rows,false),()=>run(rows,true),(a,b)=>{
    assert.deepEqual(b.outputs,a.outputs);
    assert.equal(a.work,plan.original.attentionPairs);
    assert.equal(b.work,plan.planned.attentionPairs);
    const sha=hash(b.outputs.map(x=>[...x]));
    if(digest)assert.equal(sha,digest);
    digest=sha;
  });
  return {groups,requests:rows.length,tokensPerRequest:128,blockSize:16,allOutputsEqual:true,
    inputSha256:hash(rows),outputSha256:digest,baselinePairs:plan.original.attentionPairs,
    plannedPairs:plan.planned.attentionPairs,fewerPrefillTokens:plan.fewerPrefillTokens,time};
}
function packing(){
  const capacity=2048;
  const lengths=Array.from({length:4096},()=>16+draw(2017));
  // Deliberately simple full best-fit scan. Same policy and deterministic ties.
  function reference(){
    const order=lengths.map((_,i)=>i).sort((a,b)=>lengths[b]-lengths[a]||a-b);
    const used=[],bins=[];
    for(const i of order){
      let at=-1;
      for(let j=0;j<used.length;j++)if(used[j]+lengths[i]<=capacity&&(at<0||used[j]>used[at]))at=j;
      if(at<0){at=used.length;used.push(0);bins.push([]);}
      used[at]+=lengths[i];bins[at].push(i);
    }
    return bins;
  }
  const plan=packLengths(lengths,capacity);
  assert.ok(verifyPacking(lengths,capacity,plan));
  const time=compare(reference,()=>packLengths(lengths,capacity),(a,b)=>{
    assert.deepEqual(b.bins,a);assert.ok(verifyPacking(lengths,capacity,b));
  });
  let free=0,windows=0;
  for(const len of lengths){if(len>free){windows++;free=capacity;}free-=len;}
  return {rows:lengths.length,capacity,arrivalNextFitWindows:windows,bestFitWindows:plan.binCount,lowerBound:plan.lowerBound,
    sameBestFitAssignment:true,inputSha256:hash(lengths),outputSha256:hash(plan.bins),
    arrivalNextFitPadding:windows*capacity-plan.totalTokens,bestFitPadding:plan.paddingTokens,timeAgainstFullBestFitScan:time};
}
const context=selectContext([{tokens:1000,utility:0,required:true},{tokens:1800,utility:8},
  {tokens:1000,utility:5},{tokens:1000,utility:5}],3000);
console.log(JSON.stringify({runtime:process.version,arch:process.arch,samples,warmups:1,
  method:'CPU single-head synthetic work. Times include prefix planning or bin construction. Verification runs after timing.',
  attention:[attention(8),attention(96)],packing:packing(),context},null,2));
