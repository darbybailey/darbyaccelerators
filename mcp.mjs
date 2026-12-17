// Apache-2.0. Local stdio transport. No sockets, filesystem tools or shell dispatch.
import {setImmediate as yieldTurn} from 'node:timers/promises';
import {listTools, callTool} from './agent-tools.mjs';

const LEGACY = '2025-11-25';
const MODERN = '2026-07-28';
const VERSION = 'io.modelcontextprotocol/protocolVersion';
const CAPS = 'io.modelcontextprotocol/clientCapabilities';
const CLIENT = 'io.modelcontextprotocol/clientInfo';
const SERVER = 'io.modelcontextprotocol/serverInfo';
const serverInfo = {name:'darbyaccelerators',version:'1.0.0'};
const capabilities = {tools:{listChanged:false}};
const cache = {ttlMs:60000,cacheScope:'private'};
const maxInput = 1024 * 1024;
const maxOutput = 4 * maxInput;
const maxQueued = 8;
const recent = [];
const catalog = listTools().map(({name,description,inputSchema}) => ({
  name,description,inputSchema,
  annotations:{readOnlyHint:true, destructiveHint:false, idempotentHint:true, openWorldHint:false}
})).sort((a,b) => a.name < b.name ? -1 : Number(a.name > b.name));
const known = new Set(catalog.map(t=>t.name));
const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const implementation = x => record(x) && typeof x.name === 'string' && typeof x.version === 'string';
const validId = id => Number.isSafeInteger(id) || (typeof id === 'string' && id.length <= 256);
const versionString = x => typeof x === 'string' && /^\d{4}-\d\d-\d\d$/.test(x);
const fault = (id,code,message,data) => ({jsonrpc:'2.0',id,error:{code,message,data}});
const invalid = id => fault(id,-32602,'Invalid parameters');
const malformed = () => fault(null,-32600,'Invalid request');
const failedCall = text => ({isError:true,content:[{type:'text',text}]});
let legacy = 'new';

function permitCall() {
  const now = performance.now();
  while (recent.length && recent[0] <= now-60000) recent.shift();
  if (recent.length >= 120) return false;
  recent.push(now);
  return true;
}

async function handle({method,id,params={}}) {
  // Notifications never generate a response or invoke a tool.
  if (id === undefined) {
    if (method === 'notifications/initialized' && legacy === 'waiting' && record(params)) legacy = 'ready';
    return;
  }
  if (!record(params) || (Object.hasOwn(params,'_meta') && !record(params._meta))) return invalid(id);
  const meta = params._meta ?? {};
  const modern = Object.hasOwn(meta,VERSION) || Object.hasOwn(meta,CAPS) ||
    Object.hasOwn(meta,CLIENT) || method === 'server/discover';
  const success = payload => ({jsonrpc:'2.0',id,result:modern ?
    {...payload,resultType:'complete',_meta:{[SERVER]:serverInfo}} : payload});
  if (modern) {
    if (!versionString(meta[VERSION]) || !record(meta[CAPS]) ||
        (Object.hasOwn(meta,CLIENT) && !implementation(meta[CLIENT]))) return invalid(id);
    if (meta[VERSION] !== MODERN) return fault(id,-32022,'Unsupported protocol version',
      {supported:[MODERN], requested:meta[VERSION]});
    if (method === 'server/discover') return success({supportedVersions:[MODERN],capabilities,...cache});
  } else if (method === 'initialize') {
    if (legacy !== 'new') return fault(id,-32600,'Already initialized');
    if (!versionString(params.protocolVersion) || !record(params.capabilities) ||
        !implementation(params.clientInfo)) return invalid(id);
    legacy = 'waiting';
    return success({protocolVersion:LEGACY,capabilities,serverInfo});
  }
  if (method === 'ping') return success({});
  if (method !== 'tools/list' && method !== 'tools/call') return fault(id,-32601,'Method not found');
  if (!modern && legacy !== 'ready') return fault(id,-32602,'Missing request metadata or initialization');
  if (method === 'tools/list') {
    if (Object.hasOwn(params,'cursor')) return invalid(id);
    return success(modern ? {tools:catalog,...cache} : {tools:catalog});
  }
  if (typeof params.name !== 'string' || Object.hasOwn(params,'task') ||
      (Object.hasOwn(params,'arguments') && !record(params.arguments))) return invalid(id);
  if (!known.has(params.name)) return fault(id,-32602,'Unknown tool');
  if (!permitCall()) return success(failedCall('Call limit reached. Wait one minute and retry.'));
  let value;
  try {
    value = await callTool(params.name,params.arguments ?? {});
  } catch {
    // No stack traces, submitted data, local paths or backend exception details.
    return success(failedCall('Cannot process these arguments. Check the tool schema, bounds and input sizes.'));
  }
  const text = JSON.stringify(value);
  if (typeof text !== 'string') return fault(id,-32603,'Invalid tool result');
  const response = success({content:[{type:'text',text}],isError:false,
    ...(record(value) ? {structuredContent:value} : {})});
  if (Buffer.byteLength(JSON.stringify(response)) > maxOutput)
    return success(failedCall('Result exceeds 4 MiB. Reduce the number of items.'));
  return response;
}

// Fixed-size line buffer. Discard oversized lines to their newline, then resync.
// Decoding only complete lines also handles multibyte characters split across reads.
async function* frames(input) {
  const buffer = Buffer.alloc(maxInput);
  const decoder = new TextDecoder('utf-8',{fatal:true});
  let length=0, oversized=false;
  function finish() {
    try {
      if (oversized) return {error:fault(null,-32600,'Input exceeds 1 MiB')};
      const message = JSON.parse(decoder.decode(buffer.subarray(0,length)));
      if (!record(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
          Object.hasOwn(message,'result') || Object.hasOwn(message,'error') ||
          (Object.hasOwn(message,'id') && !validId(message.id))) return {error:malformed()};
      return {message};
    } catch {
      return {error:fault(null,-32700,'Parse error')};
    } finally {
      length=0;
      oversized=false;
    }
  }
  for await (const chunk of input) {
    let start=0;
    while (start<chunk.length) {
      const newline=chunk.indexOf(10,start);
      const end=newline<0 ? chunk.length : newline;
      if (length+end-start>maxInput) oversized=true;
      if (!oversized) {
        chunk.copy(buffer,length,start,end);
        length+=end-start;
      }
      if (newline<0) break;
      yield finish();
      start=end+1;
    }
  }
  if (length || oversized) yield finish();
}

async function send(reply) {
  let text = JSON.stringify(reply);
  if (Buffer.byteLength(text)>maxOutput) text=JSON.stringify(fault(reply.id,-32603,'Response too large'));
  await new Promise((resolve,reject) => process.stdout.write(text+'\n', err=>err ? reject(err) : resolve()));
}

// Preserve arrival order, bound queued requests and observe writer backpressure.
// A cancellation can suppress a queued call or a pending response. Synchronous
// computation finishes the current turn before the transport can read again.
async function serve() {
  const active = new Map();
  const queue = new Set();
  let tail=Promise.resolve();
  let failed=false;
  async function run(frame) {
    const id=frame.message?.id;
    try {
      await yieldTurn();
      if (failed || frame.cancelled) return;
      let reply;
      try { reply=frame.error ?? await handle(frame.message); }
      catch { if (id !== undefined) reply=fault(id,-32603,'Internal error'); }
      if (reply && frame.message?.method === 'tools/call') await yieldTurn();
      if (reply && !frame.cancelled) await send(reply);
    } finally {
      if (active.get(id)===frame) active.delete(id);
    }
  }
  for await (let frame of frames(process.stdin)) {
    if (failed) break;
    const msg=frame.message;
    if (msg?.method==='notifications/cancelled' && msg.id===undefined) {
      const pending=active.get(msg.params?.requestId);
      if (pending && pending.message.method!=='initialize') pending.cancelled=true;
      continue;
    }
    if (msg?.id!==undefined) {
      if (active.has(msg.id)) frame={error:malformed()};
      else active.set(msg.id,frame);
    }
    const job=tail.then(()=>run(frame)).catch(()=>{
      failed=true;
      process.stdin.destroy();
      process.exitCode=1;
    });
    tail=job;
    queue.add(job);
    job.then(()=>queue.delete(job));
    if (queue.size>=maxQueued) await queue.values().next().value;
  }
  await tail;
}

process.stdout.on('error',()=>{ process.stdin.destroy(); process.exitCode=1; });
try { await serve(); }
catch { process.stderr.write('Local transport stopped.\n'); process.exitCode=1; }
