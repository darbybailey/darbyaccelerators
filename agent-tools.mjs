// SPDX-License-Identifier: Apache-2.0
// One local tool catalog for library consumers and both read-only transports.
import {indexTimes,scanCount} from './time-index.mjs';
import {indexAsOf} from './asof-index.mjs';
import {indexFacets} from './facet-index.mjs';
import {indexSeries} from './series-index.mjs';
import {indexLonLat} from './point-index.mjs';

const int=(minimum=Number.MIN_SAFE_INTEGER,maximum=Number.MAX_SAFE_INTEGER)=>({type:'integer',minimum,maximum});
const array=(items,maxItems=50000,minItems=0)=>({type:'array',items,minItems,maxItems});
const obj=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const str=maxLength=>({type:'string',minLength:1,maxLength});
const time=int(), times=array(time), number={type:'number'};
const range={start:time,end:time};
const record=obj({id:str(48),facility:str(48),available:str(24),event:str(24),source:str(256),
  rights:{type:'string',enum:['public']},text:str(1024)},['id','facility','available','source','rights','text']);
const registry=new Map();
function tool(name,description,inputSchema,run){registry.set(name,{name,description,inputSchema,run});}

// Build once for a batch. One-off counts take a direct path instead.
tool('darby_count','Count timestamps in a closed interval in UTC milliseconds. Optional extra windows share one index.',
  obj({times,...range,windows:array(obj(range),4096)},['times','start','end']),a=>{
    if(!a.windows?.length)return {count:scanCount(a.times,a.start,a.end)};
    const index=indexTimes(a.times);
    return {count:index.count(a.start,a.end),extraCounts:a.windows.map(w=>index.count(w.start,w.end))};
  });
tool('darby_replay','Count events in a window at multiple historical knowledge cutoffs. Parallel columns in UTC milliseconds.',
  obj({times,available:times,...range,cutoffs:array(time,4096)}),a=>{
    if(a.times.length!==a.available.length||a.end<a.start)throw Error();
    if(a.cutoffs.length<=1)return {counts:a.cutoffs.map(cutoff=>{
      let n=0;
      for(let i=0;i<a.times.length;i++)if(a.times[i]>=a.start&&a.times[i]<=a.end&&a.available[i]<=cutoff)n++;
      return n;
    })};
    const idx=indexAsOf(a.times,a.available);
    return {counts:a.cutoffs.map(t=>idx.count(a.start,a.end,t))};
  });
tool('darby_facets','Count matches across a category column. Supply accepted labels, including an empty array for no matches.',
  obj({labels:array(str(128),20000),accept:array(str(128),512),groups:array(array(str(128),512),128)},['labels','accept']),
  a=>{
    if(!a.groups?.length){
      const accepted=new Set(a.accept);
      let count=0;
      for(const x of a.labels)if(accepted.has(x))count++;
      return {count};
    }
    const index=indexFacets({label:a.labels});
    return {count:index.count({label:a.accept}),extraCounts:a.groups.map(label=>index.count({label}))};
  });
tool('darby_envelope','Return positions of peaks and troughs in time bins. Times must be nondecreasing integer milliseconds.',
  obj({times,values:array(number),...range,pixels:int(1,4096)}),
  a=>({positions:Array.from(indexSeries(a.times,a.values).envelope(a.start,a.end,a.pixels))}));
const box={west:number,south:number,east:number,north:number};
tool('darby_region','Count points in a box. West greater than east crosses the antimeridian. Optional boxes share one index.',
  obj({longitude:array(number),latitude:array(number),...box,boxes:array(obj(box),512)},['longitude','latitude',...Object.keys(box)]),
  a=>{
    if(a.boxes?.length){
      const idx=indexLonLat(a.longitude,a.latitude);
      const count=b=>idx.count(b.west,b.south,b.east,b.north);
      return {count:count(a),extraCounts:a.boxes.map(count)};
    }
    const {longitude:x,latitude:y,west:w,east:e,north:n,south:s}=a;
    if(x.length!==y.length||Math.abs(w)>180||Math.abs(e)>180||n>90||s< -90||s>n)throw Error();
    let count=0;
    for(let i=0;i<x.length;i++){
      if(Math.abs(x[i])>180||Math.abs(y[i])>90)throw Error();
      if(y[i]>=s&&y[i]<=n&&(w<=e?x[i]>=w&&x[i]<=e:x[i]>=w||x[i]<=e))count++;
    }
    return {count};
  });
tool('darby_pack','Pack pre-tokenized lengths into fixed capacity bins. Reject oversized items. Return assignments, padding and verified bounds. Optionally check a weight certificate.',
  obj({lengths:array(int(1,1000000),20000),capacity:int(1,1000000),
    certificate:obj({capacity:int(1,1000000),steps:array(array(int(0,1000000),2,2),4097,2)})},
    ['lengths','capacity']),async a=>{
    const {packLengths}=await import('./pack.mjs');
    const {certifyPacking}=await import('./packing-proof.mjs');
    const plan=packLengths(a.lengths,a.capacity);
    plan.bounds=certifyPacking(a.lengths,a.capacity,plan,a.certificate);
    return plan;
  });
tool('darby_prefix','Plan a reorderable batch of independent token ID sequences within one trust domain for prefix reuse. Optional worker pool for peak load planning. Outputs positions and estimates only.',
  obj({sequences:array(array(int(0,4294967295),16384,1),2048),blockSize:int(1,16384),
    pool:obj({workers:int(1,2048),order:{type:'string',enum:['arrival','grouped']},
      metric:{type:'string',enum:['prefillTokens','attentionPairs']}},['workers'])},['sequences']),
  async a=>{
    const plan=(await import('./prompt.mjs')).planPrefixes(a.sequences,a.blockSize);
    if(a.pool)plan.pool=(await import('./lanes.mjs')).planLanes(a.sequences,{...a.pool,blockSize:a.blockSize});
    return plan;
  });
tool('darby_budget','Select optional context blocks by integer utility under a token budget. Required blocks always stay. Caller reviews omissions.',
  obj({blocks:array(obj({tokens:int(1,65536),utility:int(0,1000000),required:{type:'boolean'}},['tokens','utility']),256),budget:int(0,65536)}),
  async a=>(await import('./prompt.mjs')).selectContext(a.blocks,a.budget));
tool('darby_changes','Compare two public snapshots by stable facility, verify with a second method, and report uncertainty. Use {} for a synthetic demonstration. No retrieval.',
  {type:'object',oneOf:[obj({}),obj({before:str(24),after:str(24),records:array(record,5000),expectedFacilities:array(str(48),5000)},['before','after','records'])]},
  async a=>{
    const {runSwarm,exampleSwarm}=await import('./swarm.mjs');
    const example=Object.keys(a).length===0;
    return {example,...await runSwarm(example?exampleSwarm():a)};
  });

// Validate the same small JSON Schema vocabulary advertised to callers.
function fits(x,s) {
  if(s.oneOf)return s.oneOf.filter(option=>fits(x,option)).length===1;
  switch(s.type) {
    case 'string':return typeof x==='string' && (s.enum ? s.enum.includes(x) : x.length>=s.minLength && x.length<=s.maxLength);
    case 'integer':return Number.isSafeInteger(x)&&x>=s.minimum&&x<=s.maximum;
    case 'number':return Number.isFinite(x);
    case 'boolean':return typeof x==='boolean';
    case 'array':
      if(!Array.isArray(x)||x.length>s.maxItems||x.length<s.minItems)return false;
      for(let i=0;i<x.length;i++)if(!Object.hasOwn(x,i)||!fits(x[i],s.items))return false;
      return true;
    case 'object':
      if(!x||typeof x!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(x)))return false;
      return s.required.every(k=>Object.hasOwn(x,k)) && Object.keys(x).every(k=>Object.hasOwn(s.properties,k)&&fits(x[k],s.properties[k]));
    default:return false;
  }
}
export function listTools(){
  return Array.from(registry.values(),({name,description,inputSchema})=>({name,description,inputSchema:structuredClone(inputSchema)}));
}
export async function callTool(name,args){
  const entry=registry.get(name);
  if(!entry)throw new RangeError('Unknown operation.');
  try {
    if(!fits(args,entry.inputSchema))throw Error();
    if(name==='darby_prefix' && args.sequences.reduce((n,r)=>n+r.length,0)>200000)throw Error();
    return await entry.run(args);
  }catch{
    throw new TypeError('Cannot complete this operation. Check the input schema, limits and column alignment.');
  }
}
