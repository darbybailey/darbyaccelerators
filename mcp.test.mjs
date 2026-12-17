// Apache-2.0. Exercise the actual process through pipes, including interactive clients.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';

const executable = fileURLToPath(new URL('./mcp.mjs',import.meta.url));
const version='io.modelcontextprotocol/protocolVersion';
const caps='io.modelcontextprotocol/clientCapabilities';
const metadata={[version]:'2026-07-28',[caps]:{}};
const request=(id,method,params)=>({jsonrpc:'2.0',id,method,params});
const modern=(id,method,params)=>request(id,method,{_meta:metadata,...params});
const count={name:'darby_count',arguments:{times:[1,2,3],start:1,end:2}};
const init={clientInfo:{name:'example',version:'1.0'},protocolVersion:'2025-11-25',capabilities:{}};
const initialized=request(undefined,'notifications/initialized');
const frame=msg=>JSON.stringify(msg)+'\n';
const secret='UNRELATED_FIXTURE_TEXT';
function clean(output) {
  assert.ok(!output.includes(secret));
  const reply=JSON.parse(output);
  assert.equal(reply.jsonrpc,'2.0');
  assert.ok(Object.hasOwn(reply,'id'));
  assert.notEqual(Object.hasOwn(reply,'result'),Object.hasOwn(reply,'error'));
  return reply;
}

function exchange(...messages) {
  const input=Buffer.concat(messages.map(m=>Buffer.isBuffer(m)?m:Buffer.from(frame(m))));
  const child=spawnSync(process.execPath,[executable],{input,timeout:30000,maxBuffer:8*1024*1024});
  assert.ifError(child.error);
  assert.equal(child.status,0);
  assert.equal(child.stderr.length,0);
  if (!child.stdout.length) return [];
  const lines=child.stdout.toString().split('\n');
  assert.equal(lines.pop(),'');
  return lines.map(clean);
}

test('legacy client exchanges real lines without closing stdin between calls', {timeout:30000}, async t=>{
  const child=spawn(process.execPath,[executable],{stdio:'pipe'});
  const done=new Promise((resolve,reject)=>{
    child.once('error',reject);
    child.once('close',resolve);
  });
  t.after(()=>{ if(child.exitCode===null) child.kill(); });
  let errors='';
  child.stderr.on('data',b=>{errors+=b;});
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
  async function reply(id) {
    const line=await lines.next();
    assert.equal(line.done,false);
    const r=clean(line.value);
    assert.equal(r.id,id);
    return r;
  }
  child.stdin.write(frame(request(1,'tools/list')));
  assert.equal((await reply(1)).error.code,-32602);
  child.stdin.write(frame(request(2,'initialize',init)));
  const setup=(await reply(2)).result;
  assert.equal(setup.protocolVersion,init.protocolVersion);
  assert.equal(setup.capabilities.tools.listChanged,false);
  child.stdin.write(frame(request(3,'tools/list')));
  assert.equal((await reply(3)).error.code,-32602);
  child.stdin.write(frame(initialized)+frame(request(4,'tools/list')));
  const {tools}=(await reply(4)).result;
  const names=tools.map(t=>t.name);
  assert.ok(names.includes('darby_count') && names.includes('darby_pack') && names.includes('darby_changes'));
  assert.deepEqual(names,[...new Set(names)].sort());
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type,'object');
    assert.equal(tool.annotations.readOnlyHint,true);
    assert.equal(tool.annotations.openWorldHint,false);
  }
  // Split a UTF-8 code point between separate writes.
  const bytes=Buffer.from(frame(request('café','tools/call',count)));
  const middle=bytes.indexOf(0xc3)+1;
  child.stdin.write(bytes.subarray(0,middle));
  child.stdin.write(bytes.subarray(middle));
  const result=(await reply('café')).result;
  assert.deepEqual(result.structuredContent,{count:2});
  assert.deepEqual(JSON.parse(result.content[0].text),result.structuredContent);
  child.stdin.end(frame(request(0,'ping')));
  assert.deepEqual((await reply(0)).result,{});
  assert.equal((await lines.next()).done,true);
  assert.equal(await done,0);
  assert.equal(errors,'');
});

test('modern discovery, direct calls, result envelopes and capability metadata',()=>{
  const [ping,call,discovery,list,pack]=exchange(
    modern(1,'ping'),modern(2,'tools/call',count),modern(3,'server/discover'),
    modern(4,'tools/list'),modern(5,'tools/call',{name:'darby_pack',arguments:{capacity:10,lengths:[6,4]}}));
  for (const r of [ping,call,discovery,list,pack]) {
    assert.equal(r.result.resultType,'complete');
    assert.equal(r.result._meta['io.modelcontextprotocol/serverInfo'].name,'darbyaccelerators');
  }
  assert.equal(call.result.structuredContent.count,2);
  for (const r of [discovery,list]) {
    assert.equal(r.result.cacheScope,'private');
    assert.equal(typeof r.result.ttlMs,'number');
  }
  assert.ok(list.result.tools.length>=3);
  assert.deepEqual(discovery.result.supportedVersions,['2026-07-28']);
  const plan=pack.result.structuredContent;
  assert.equal(plan.binCount,1);
  assert.equal(plan.paddingTokens,0);
  assert.deepEqual(plan.bins,[[0,1]]);
});

test('reject invalid protocol versions, missing metadata and malformed calls without reflecting data',()=>{
  const replies=exchange(
    request('a','server/discover'),request('b','tools/list',{_meta:{[version]:metadata[version]}}),
    request('c','ping',{_meta:{...metadata,[version]:'2099-01-01'}}),
    modern('d',secret),modern('e','tools/call',{name:secret}),
    modern('f','tools/call',{name:'darby_count',arguments:[]}),
    modern('g','tools/call',{name:'darby_count',arguments:{...count.arguments,extra:secret}}),
    modern('h','tools/call',{name:'darby_count',arguments:{...count.arguments,end:0}}),
    modern('i','tools/list',{cursor:secret}),modern('j','tools/call',count));
  assert.deepEqual(replies.map(r=>r.error?.code ?? r.result.isError),
    [-32602,-32602,-32022,-32601,-32602,-32602,true,true,-32602,false]);
  assert.deepEqual(replies[2].error.data,{supported:['2026-07-28'],requested:'2099-01-01'});
  assert.equal(replies.at(-1).result.structuredContent.count,2);
});

test('malformed JSON, invalid UTF-8, batches and oversized lines resynchronize at the next newline',()=>{
  const raw=Buffer.from('{"jsonrpc":"2.0","id":"abc","method":"ping"}\r\n');
  const padded=Buffer.from(frame(request(6,'ping')).trimEnd().padEnd(1048576)+'\n');
  const replies=exchange(Buffer.from('{"x":\n'),Buffer.from([0xc3,0x0a]),[],
    request(null,'ping'),request(1.5,'ping'),{id:0,method:'ping'},
    Buffer.from(secret+'x'.repeat(1048577)+'\n'),raw,padded,Buffer.from(JSON.stringify(request(7,'ping'))));
  assert.deepEqual(replies.map(r=>r.error?.code ?? r.id),
    [-32700,-32700,-32600,-32600,-32600,-32600,-32600,'abc',6,7]);
});

test('notification requests stay silent and cancellation suppresses queued work',()=>{
  const replies=exchange(modern(1,'tools/call',count),request(undefined,'notifications/cancelled',{requestId:1}),
    request(undefined,'tools/call',count),request(undefined,'custom/note'),modern(2,'ping'));
  assert.deepEqual(replies.map(r=>r.id),[2]);
});

test('legacy fallback negotiates once and duplicate initialization fails',()=>{
  const [bad,offer,duplicate,ping]=exchange(
    request(1,'initialize',{protocolVersion:'2025-11-25'}),
    request(2,'initialize',{...init,protocolVersion:'2025-06-18'}),initialized,
    request(3,'initialize',init),request(4,'ping'));
  assert.equal(bad.error.code,-32602);
  assert.equal(offer.result.protocolVersion,'2025-11-25');
  assert.equal(duplicate.error.code,-32600);
  assert.deepEqual(ping.result,{});
});

test('bounded call rate and backpressure keep discovery and ping available',()=>{
  const messages=Array.from({length:121},(_,i)=>modern(i,'tools/call',count));
  const replies=exchange(...messages,modern(121,'ping'),modern(122,'tools/list'));
  assert.equal(replies.length,123);
  assert.ok(replies.slice(0,120).every((r,i)=>r.id===i && r.result.structuredContent.count===2));
  assert.equal(replies[120].result.isError,true);
  assert.equal(replies[121].result.resultType,'complete');
  assert.ok(replies[122].result.tools.length);
});

test('the local tool dispatcher returns independently checked changes and computed agent results',()=>{
  const calls=[
    ['darby_changes',{}],
    ['darby_prefix',{sequences:[[1,2,3],[1,2,4]],blockSize:1}],
    ['darby_budget',{blocks:[{tokens:1,utility:1},{tokens:2,utility:5}],budget:2}],
    ['darby_replay',{times:[1,2,3],available:[9,10,11],cutoffs:[8,9,10],start:1,end:2}],
    ['darby_facets',{labels:['a','b','a'],accept:['a']}],
    ['darby_envelope',{times:[1,2,3],values:[1,100,2],start:1,end:3,pixels:1}],
    ['darby_region',{longitude:[179,0,-179],latitude:[1,2,3],west:170,east:-170,south:0,north:5}]
  ];
  const replies=exchange(...calls.map(([name,args],i)=>modern(i,'tools/call',{name,arguments:args})));
  const [changes,prefix,budget,replay,facets,envelope,region]=replies.map(({result},i)=>{
    assert.equal(result.isError,false,calls[i][0]);
    assert.deepEqual(JSON.parse(result.content[0].text),result.structuredContent);
    return result.structuredContent;
  });
  assert.equal(changes.example,true);
  assert.equal(changes.humanReviewOnly,true);
  assert.equal(changes.verification.agreed,true);
  assert.equal(changes.verification.matchingSha256,changes.verification.scanSha256);
  assert.equal(changes.changes.length,1);
  assert.equal(prefix.totalTokens,6);
  assert.equal(prefix.planned.reused,2);
  assert.equal(budget.utility,5);
  assert.deepEqual(replay.counts,[0,1,2]);
  assert.equal(facets.count,2);
  assert.ok(envelope.positions.includes(1));
  assert.equal(region.count,2);
});

test('MCP checks window optimality and accounts for cold workers',()=>{
  const pack={name:'darby_pack',arguments:{lengths:[6,6,6],capacity:10,certificate:{capacity:10,steps:[[0,0],[6,1]]}}};
  const prefix={name:'darby_prefix',arguments:{sequences:[[1,2],[1,3],[2,3],[2,4]],pool:{workers:2}}};
  const [x,y]=exchange(modern(1,'tools/call',pack),modern(2,'tools/call',prefix));
  assert.equal(x.result.structuredContent.bounds.lowerBound,3);
  assert.equal(y.result.structuredContent.pool.peak.prefillTokens,3);
});
