import test from 'node:test';
import assert from 'node:assert/strict';
import {planPrefixes,selectContext} from './prompt.mjs';
let seed=1709;
const random=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>4)%n;

test('Prefix schedules match an independent distinct-block lower bound',()=>{
  for(let trial=0;trial<500;trial++){
    const rows=Array.from({length:random(38)},()=>Array.from({length:1+random(20)},()=>random(3)));
    const unit=1+random(7);
    const p=planPrefixes(rows,unit);
    const unique=new Set();
    for(const row of rows)for(let n=unit;n<=row.length;n+=unit)unique.add(row.slice(0,n).join(','));
    assert.equal(p.planned.prefillTokens,unit*unique.size+rows.reduce((n,r)=>n+r.length%unit,0));
    assert.deepEqual([...p.order].sort((a,b)=>a-b),rows.map((_,i)=>i));
    assert.ok(p.fewerAttentionPairs>=0&&p.fewerPrefillTokens>=0);
    for(let i=0;i<rows.length;i++){
      const hit=p.planned.reuse[i];
      assert.equal(hit%unit,0);
      assert.deepEqual(rows[p.order[i]].slice(0,hit),(rows[p.order[i-1]]||[]).slice(0,hit));
    }
  }
});
test('Block alignment, identical inputs, stable ties and validation',()=>{
  const p=planPrefixes([[4,5,6],[4],[4,5,6],[4,5]],2);
  assert.deepEqual(p.order,[1,3,0,2]);
  assert.deepEqual(p.planned.reuse,[0,0,2,2]);
  assert.equal(p.planned.attentionPairs,10);
  assert.deepEqual(planPrefixes([Uint32Array.of(42),[42]]).order,[0,1]);
  for(const x of [[[]],[[1.2]],[[null]],[[2**32]],[[1,,3]],[[-1]],null])assert.throws(()=>planPrefixes(x));
  assert.throws(()=>planPrefixes([[1]],0));
});
test('Context choices match exhaustive search including required blocks',()=>{
  for(let trial=0;trial<500;trial++){
    const blocks=Array.from({length:random(10)},()=>({tokens:random(18)+1,utility:random(12),required:!random(5)}));
    const budget=random(50);
    let top=-1,light=Infinity;
    for(let mask=0;mask<(1<<blocks.length);mask++){
      let value=0,tokens=0,ok=true;
      blocks.forEach((b,i)=>{if(mask&(1<<i)){value+=b.utility;tokens+=b.tokens;}else if(b.required)ok=false;});
      if(ok&&tokens<=budget&&(value>top||value===top&&tokens<light)){top=value;light=tokens;}
    }
    if(top===-1){assert.throws(()=>selectContext(blocks,budget),RangeError);continue;}
    const p=selectContext(blocks,budget);
    assert.equal(p.utility,top);
    assert.equal(p.used,light);
    assert.equal(p.selected.reduce((n,i)=>n+blocks[i].tokens,0),light);
    assert.ok(p.omitted.every(i=>!blocks[i].required));
    assert.deepEqual([...p.selected,...p.omitted].sort((a,b)=>a-b),blocks.map((_,i)=>i));
  }
});
test('A mandatory instruction cannot be skipped or silently truncated',()=>{
  const a=[{tokens:8,utility:0,required:true},{tokens:8,utility:9},{tokens:4,utility:5},{tokens:4,utility:5}];
  assert.deepEqual(selectContext(a,16).selected,[0,2,3]);
  assert.throws(()=>selectContext(a,7));
  assert.throws(()=>selectContext([{tokens:1,utility:1,required:'no'}],2));
  assert.throws(()=>selectContext([],65537));
});
