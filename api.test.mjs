// SPDX-License-Identifier: Apache-2.0
// Only disposable loopback services and synthetic inputs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { request } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { startApi } from './api.mjs';
import { listTools } from './agent-tools.mjs';

const sample = {name: 'darby_count', arguments: {times: [1, 2, 3], start: 1, end: 2}};
async function session(t) {
  const api = await startApi();
  t.after(api.close);
  assert.match(api.url, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
  assert.ok(/^[a-zA-Z0-9_-]{43}$/.test(api.token));
  return api;
}

function call(api, options = {}) {
  const {path = '/call', method = 'POST', auth = true, data = sample} = options;
  const body = options.body ?? (method === 'POST' ? JSON.stringify(data) : '');
  const headers = {
    ...(auth ? {Authorization: 'Bearer ' + api.token} : {}),
    ...(method === 'POST' ? {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body)} : {}),
    ...options.headers,
  };
  return new Promise((resolve, reject) => {
    const req = request(api.url, {path, method, headers, agent: false}, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => {
        try {
          assert.equal(res.headers['access-control-allow-origin'], undefined);
          assert.equal(res.headers['cache-control'], 'no-store');
          assert.equal(res.headers['x-content-type-options'], 'nosniff');
          assert.ok(!raw.includes(api.token));
          resolve({status: res.statusCode, body: JSON.parse(raw)});
        } catch (error) { reject(error); }
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('list and run the shared tool definitions on disposable loopback', async t => {
  const api = await session(t);
  const catalog = await call(api, {path: '/tools', method: 'GET'});
  assert.equal(catalog.status, 200);
  assert.deepEqual(catalog.body.tools, JSON.parse(JSON.stringify(listTools())));
  assert.ok(catalog.body.tools.some(tool => tool.name === sample.name));
  const result = await call(api, {headers: {'Content-Type': 'application/json; charset=UTF-8'}});
  assert.equal(result.status, 200);
  assert.equal(result.body.result.count, 2);
  const replay = await call(api, {data: {name: 'darby_replay', arguments: {
    times: [20, 10, 10, 30], available: [25, 10, 22, 31], start: 10, end: 20, cutoffs: [25, 10, 22]
  }}});
  assert.deepEqual(replay, {status: 200, body: {result: {counts: [3, 1, 2]}}});
  const packed = await call(api, {data: {name: 'darby_pack', arguments: {lengths: [6, 4], capacity: 10}}});
  assert.equal(packed.status, 200);
  assert.ok(Object.hasOwn(packed.body, 'result'));
});

test('tokens are scoped to one running API, closing is idempotent', async t => {
  const first = await session(t);
  const second = await session(t);
  assert.ok(first.token !== second.token);
  assert.equal((await call(second, {auth: false})).status, 401);
  assert.equal((await call(second, {headers: {Authorization: 'Bearer ' + first.token}})).status, 401);
  assert.equal((await call(second, {headers: {Authorization: 'Bearer short'}})).status, 401);
  await Promise.all([first.close(), first.close()]);
  await assert.rejects(call(first), e => ['ECONNREFUSED', 'ECONNRESET'].includes(e.code));
  assert.equal((await call(second)).status, 200);
});

test('deny alternate hosts, proxies and web page requests even with a valid session', async t => {
  const api = await session(t);
  for (const headers of [
    {Host: 'localhost:' + new URL(api.url).port},
    {Host: '127.0.0.1:0'},
    {Origin: 'null'},
    {Origin: api.url},
    {Referer: 'https://example.invalid/'},
    {'Sec-Fetch-Site': 'same-origin'},
    {Forwarded: 'for=127.0.0.1'},
    {'X-Forwarded-Host': 'example.invalid'},
  ]) {
    const response = await call(api, {headers});
    assert.deepEqual(response, {status: 403, body: {error: 'local_client_required'}});
  }
});

test('exact routes and media framing only', async t => {
  const api = await session(t);
  for (const path of ['/call/', '/call?ignored=1', '/', '/status']) {
    assert.equal((await call(api, {path})).status, 404);
  }
  for (const method of ['GET', 'OPTIONS', 'DELETE']) {
    assert.equal((await call(api, {method})).status, 405);
  }
  assert.equal((await call(api, {path: '/tools'})).status, 405);
  assert.equal((await call(api, {headers: {'Content-Type': 'text/plain'}})).status, 415);
  assert.equal((await call(api, {headers: {'Content-Encoding': 'gzip'}})).status, 400);
  assert.equal((await call(api, {headers: {'Content-Length': 1024 * 1024 + 1}})).status, 413);
  assert.equal((await call(api, {headers: {'Expect': '100-continue'}})).status, 417);
  const nearLimit = JSON.stringify(sample).padEnd(1024 * 1024);
  assert.equal((await call(api, {body: nearLimit})).status, 200);
});

test('malformed JSON, incomplete arguments and unknown tools return fixed error codes', async t => {
  const api = await session(t);
  const privateLabel = 'only-in-synthetic-input';
  for (const [options, status] of [
    [{body: '{"' + privateLabel + '"'}, 400],
    [{body: Buffer.from([0x7b, 0x22, 0xc0, 0x22, 0x3a, 0x30, 0x7d])}, 400],
    [{data: null}, 400],
    [{data: {name: sample.name}}, 400],
    [{data: {...sample, arguments: []}}, 400],
    [{data: {...sample, extra: privateLabel}}, 400],
    [{data: {...sample, name: privateLabel}}, 404],
    [{data: {...sample, name: 'constructor'}}, 404],
    [{data: {...sample, arguments: {times: [privateLabel], start: 1, end: 2}}}, 422],
  ]) {
    const response = await call(api, options);
    assert.equal(response.status, status);
    assert.deepEqual(Object.keys(response.body), ['error']);
    assert.match(response.body.error, /^[a-z_]+$/);
    assert.ok(!response.body.error.includes(privateLabel));
  }
  assert.equal((await call(api)).status, 200);
});

test('four pending calls apply backpressure and release capacity on completion', async t => {
  const api = await session(t);
  const body = JSON.stringify(sample);
  const busy = [];
  for (let i = 0; i < 4; i++) {
    const req = request(api.url + '/call', {agent: false, method: 'POST', headers: {
      Authorization: 'Bearer ' + api.token, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
    }});
    req.on('error', () => {});
    t.after(() => req.destroy());
    await new Promise((resolve, reject) => req.write(body[0], error => error ? reject(error) : resolve()));
    busy.push(req);
  }
  assert.deepEqual(await call(api), {status: 429, body: {error: 'busy'}});
  await Promise.all(busy.map(async req => {
    const done = once(req, 'response');
    req.end(body.slice(1));
    const [res] = await done;
    res.resume();
    assert.equal(res.statusCode, 200);
  }));
  assert.equal((await call(api)).status, 200);
});

test('a redirected CLI refuses to print a session credential or start a listener', () => {
  const cli = fileURLToPath(new URL('./api.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [cli], {stdio: 'pipe', timeout: 5000, encoding: 'utf8'});
  assert.equal(result.status, 1);
  assert.ok(!result.stdout);
  assert.match(result.stderr, /private interactive terminal/);
  assert.ok(!result.stderr.includes('Bearer'));
});

test('check a weight proof and model cache restarts over loopback',async t=>{
  const api=await session(t);
  const data={name:'darby_pack',arguments:{lengths:[6,6,6],capacity:10,certificate:{capacity:10,steps:[[0,0],[6,1]]}}};
  const reply=await call(api,{data});
  assert.equal(reply.body.result.bounds.optimal,true);
  data.arguments.certificate.steps[1][0]=5;
  assert.equal((await call(api,{data})).status,422);
  const input={sequences:[[7,8,9],[7,8,10],[7,8,11],[7,8,12]],blockSize:2,pool:{workers:2}};
  const r=await call(api,{data:{name:'darby_prefix',arguments:input}});
  assert.equal(r.body.result.pool.extra.prefillTokens,2);
  assert.equal(r.body.result.pool.peak.prefillTokens,4);
});
