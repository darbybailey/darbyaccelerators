import test from 'node:test';
import assert from 'node:assert/strict';
import {listTools,callTool} from './agent-tools.mjs';

test('Read-only registry is copied, bounded and independent of callers',async()=>{
  assert.equal(listTools().length,9);
  listTools()[0].inputSchema.properties.times.maxItems=1;
  assert.equal((await callTool('darby_count',{times:[-1,0,0,1],start:0,end:0})).count,2);
  for(const [name,args] of [
    ['constructor',{}],['darby_count',{times:[0],start:1,end:0}],['darby_count',{times:[0],start:0,end:0,extra:'hidden'}],
    ['darby_count',{times:new Array(50001).fill(0),start:0,end:1}],['darby_changes',{records:[]}],
    ['darby_prefix',{sequences:[[null]]}],['darby_pack',{lengths:[2],capacity:1}],
    ['darby_replay',{times:[1],available:[],start:0,end:1,cutoffs:[0]}]
  ])await assert.rejects(callTool(name,args),e=>!e.message.includes('hidden'));
});
test('The same dispatcher supports all nine operations',async()=>{
  assert.deepEqual(await callTool('darby_facets',{labels:['x','x','y'],accept:['x']}),{count:2});
  assert.deepEqual(await callTool('darby_replay',{times:[1,1,2],available:[1,3,7],start:1,end:2,cutoffs:[1,2,7]}),{counts:[1,1,3]});
  assert.deepEqual(await callTool('darby_envelope',{times:[0,1,2],values:[0,-2,1],start:0,end:2,pixels:1}),{positions:[1,2]});
  assert.deepEqual(await callTool('darby_region',{longitude:[-179,179,0],latitude:[-1,1,0],west:170,south:-2,east:-170,north:2}),{count:2});
  assert.equal((await callTool('darby_pack',{lengths:[6,4],capacity:10})).paddingTokens,0);
  assert.equal((await callTool('darby_prefix',{sequences:[[1,2],[4],[1,3]]})).fewerPrefillTokens,1);
  assert.deepEqual((await callTool('darby_budget',{blocks:[{tokens:3,utility:4},{tokens:3,utility:2}],budget:3})).selected,[0]);
  const report=await callTool('darby_changes',{});
  assert.ok(report.example && report.verification.agreed && report.humanReviewOnly);
});
test('One-off and batched paths agree at closed edges and across the seam',async()=>{
  const box={west:170,south:-5,east:-170,north:5};
  const points={longitude:[-180,180,170,-170,0],latitude:[0,0,5,-5,0],...box};
  assert.deepEqual(await callTool('darby_region',points),{count:4});
  assert.deepEqual(await callTool('darby_region',{...points,boxes:[box,{...box,west:-180,east:180}]}),{count:4,extraCounts:[4,5]});
  assert.deepEqual(await callTool('darby_facets',{labels:['a','b','c','b'],accept:['b'],groups:[['b'],[]]}),{count:2,extraCounts:[2,0]});
  assert.deepEqual(await callTool('darby_count',{times:[0,1,1],start:0,end:1,windows:[{start:1,end:1}]}),{count:3,extraCounts:[2]});
  assert.deepEqual(await callTool('darby_replay',{times:[1,1],available:[1,3],start:1,end:1,cutoffs:[2]}),{counts:[1]});
  await assert.rejects(callTool('darby_replay',{times:[],available:[],start:2,end:1,cutoffs:[]}));
  await assert.rejects(callTool('darby_region',{...points,east:200}));
});

test('optional pool and proof checks remain inside the validated dispatcher',async()=>{
  const sequences=[[73301,2],[73301,3],[73302,2],[73302,3]];
  const plan=await callTool('darby_prefix',{sequences,pool:{workers:2}});
  assert.equal(plan.pool.peak.prefillTokens,3);
  assert.equal(plan.pool.extra.prefillTokens,0);
  assert.ok(!JSON.stringify(plan).includes('73301'));
  await assert.rejects(callTool('darby_prefix',{sequences,pool:{workers:1,order:'unknown'}}));
  await assert.rejects(callTool('darby_prefix',{sequences,pool:{workers:0}}));
  const input={lengths:[6,6,6],capacity:10};
  const plan2=await callTool('darby_pack',{...input,certificate:{capacity:10,steps:[[0,0],[6,1]]}});
  assert.equal(plan2.bounds.lowerBound,3);
  assert.ok(plan2.bounds.optimal);
  await assert.rejects(callTool('darby_pack',{...input,certificate:{capacity:10,steps:[[0,0],[5,1]]}}));
});
