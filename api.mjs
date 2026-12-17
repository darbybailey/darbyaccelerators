// SPDX-License-Identifier: Apache-2.0
// A local adapter over the same read-only dispatcher used by the agent interface.
// Importing this module does not start a listener.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { listTools, callTool } from './agent-tools.mjs';

const HOST = '127.0.0.1';
const LIMIT = 1024 * 1024;
const MAX_ACTIVE = 4;
const TIMEOUT = 10_000;

function respond(res, status, data) {
  if (res.destroyed || res.writableEnded) return;
  let body = JSON.stringify(data);
  if (Buffer.byteLength(body) > LIMIT) {
    status = 413;
    body = '{"error":"result_too_large"}';
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Connection': 'close',
  });
  res.end(body);
}

function only(headers, name) {
  const values = headers[name];
  return values?.length === 1 ? values[0] : undefined;
}

function authorized(headers, expected) {
  const provided = Buffer.from(only(headers, 'authorization') ?? '');
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

async function readBody(req, size) {
  const data = Buffer.alloc(size);
  let cursor = 0;
  for await (const chunk of req) {
    if (cursor + chunk.length > size) throw new RangeError();
    cursor += chunk.copy(data, cursor);
  }
  if (cursor !== size) throw new RangeError();
  return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(data));
}

const object = value => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Bind a fresh server to an OS-selected loopback port. Keep the returned token private. */
export async function startApi() {
  const token = randomBytes(32).toString('base64url');
  const expected = Buffer.from('Bearer ' + token);
  let active = 0;
  let closing;
  const server = createServer({
    maxHeaderSize: 8192,
    headersTimeout: 5000,
    requestTimeout: TIMEOUT,
    connectionsCheckingInterval: 1000,
  });
  server.maxConnections = 16;
  server.maxRequestsPerSocket = 1;
  server.setTimeout(TIMEOUT, socket => socket.destroy());
  server.on('clientError', (_error, socket) => socket.destroy());
  server.on('connect', (_req, socket) => socket.destroy());
  server.on('upgrade', (_req, socket) => socket.destroy());
  const rejectExpect = (_req, res) => respond(res, 417, {error: 'expectation_refused'});
  server.on('checkContinue', rejectExpect);
  server.on('checkExpectation', rejectExpect);

  async function handle(req, res) {
    const reject = (status, error) => respond(res, status, {error});
    const h = req.headersDistinct;
    if (req.socket.remoteAddress !== HOST || only(h, 'host') !== HOST + ':' + req.socket.localPort ||
        h.origin || h.referer || h['sec-fetch-site'] || h.forwarded ||
        Object.keys(h).some(key => key.startsWith('x-forwarded-'))) {
      return reject(403, 'local_client_required');
    }
    if (!authorized(h, expected)) return reject(401, 'authorization_required');
    if (req.url !== '/tools' && req.url !== '/call') return reject(404, 'unknown_route');
    const listing = req.url === '/tools';
    if (req.method !== (listing ? 'GET' : 'POST')) return reject(405, 'method_not_allowed');
    if (h['transfer-encoding'] || h['content-encoding']) return reject(400, 'unsupported_framing');
    const length = only(h, 'content-length');
    if (listing && length !== undefined && length !== '0') return reject(400, 'unexpected_body');
    if (!listing) {
      if (!/^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/i.test(only(h, 'content-type') ?? '')) {
        return reject(415, 'json_required');
      }
      if (length === undefined) return reject(411, 'length_required');
      if (Number(length) > LIMIT) return reject(413, 'request_too_large');
    }
    if (closing || active >= MAX_ACTIVE) return reject(429, 'busy');
    active++;
    try {
      if (listing) return respond(res, 200, {tools: listTools()});
      let input;
      try {
        input = await readBody(req, Number(length));
      } catch {
        return reject(400, 'invalid_json');
      }
      if (!object(input) || Object.keys(input).length !== 2 ||
          !Object.hasOwn(input, 'name') || !Object.hasOwn(input, 'arguments') ||
          typeof input.name !== 'string' || !object(input.arguments)) return reject(400, 'invalid_call');
      if (!listTools().some(tool => tool.name === input.name)) return reject(404, 'unknown_tool');
      if (closing || res.destroyed) return;
      let result;
      try {
        result = await callTool(input.name, input.arguments);
      } catch {
        return reject(422, 'tool_rejected');
      }
      respond(res, 200, {result});
    } finally {
      active--;
    }
  }
  server.on('request', (req, res) => {
    handle(req, res).catch(() => respond(res, 500, {error: 'internal_error'}));
  });
  await new Promise((resolve, reject) => {
    const fail = () => reject(new Error('Local API could not bind'));
    server.once('error', fail);
    server.listen({host: HOST, port: 0, exclusive: true}, () => {
      server.off('error', fail);
      resolve();
    });
  });
  return Object.freeze({
    url: 'http://' + HOST + ':' + server.address().port,
    token,
    close() {
      closing ??= new Promise(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      return closing;
    },
  });
}

async function main() {
  if (process.argv.length !== 2 || !process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write('Start with node api.mjs in a private interactive terminal. No options are accepted.\n');
    process.exitCode = 1;
    return;
  }
  const api = await startApi();
  const stop = () => { void api.close(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.stdout.write('Local API ' + api.url + '\nAuthorization: Bearer ' + api.token +
    '\nKeep this session private. Stop with Ctrl+C.\n');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(() => {
    process.stderr.write('Could not start the local API.\n');
    process.exitCode = 1;
  });
}
