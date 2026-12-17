// SPDX-License-Identifier: Apache-2.0
// Fixed, read-only evidence review. Workers receive data, never instructions.
import { Worker, workerData, parentPort } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { types } from 'node:util';
import { performance } from 'node:perf_hooks';

const MAX = 5000, SAMPLE = 50, MS = 15000;
const validID = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,47}$/;
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function utc(s) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(s)) return null;
  const iso = s.length === 20 ? s.slice(0, 19) + '.000Z' : s;
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) && date.toISOString() === iso ? iso : null;
}

// Copy plain JSON values before starting threads. No getters or user callbacks.
function object(value, fields) {
  if (!value || typeof value !== 'object' || types.isProxy(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw TypeError('Expected a plain object');
  const out = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (!fields.includes(key) || !d.enumerable || !('value' in d)) throw TypeError('Unexpected or dynamic field');
    out[key] = d.value;
  }
  return out;
}
function list(value, parse) {
  if (types.isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype)
    throw TypeError('Expected a plain array');
  if (value.length > MAX) throw RangeError('At most 5000 entries per array');
  if (Reflect.ownKeys(value).length !== value.length + 1) throw TypeError('Expected a dense array');
  const out = [];
  for (let i = 0; i < value.length; i++) {
    const d = Object.getOwnPropertyDescriptor(value, i);
    if (!d || !('value' in d)) throw TypeError('Expected a dense array of values');
    out.push(parse(d.value));
  }
  return out;
}
function prepare(input) {
  const data = object(input, ['before','after','records','expectedFacilities']);
  if (typeof data.before !== 'string' || typeof data.after !== 'string') throw TypeError('Two UTC cutoffs required');
  const before = utc(data.before), after = utc(data.after);
  if (!before || !after || before >= after) throw RangeError('Use strictly increasing UTC cutoffs');
  const expected = 'expectedFacilities' in data ? list(data.expectedFacilities, s => {
    if (typeof s !== 'string' || !validID.test(s)) throw TypeError('Invalid expected facility');
    return s;
  }).sort() : null;
  if (expected && new Set(expected).size !== expected.length) throw RangeError('Expected facilities must be unique');
  const limits = {id:48, facility:48, available:24, event:24, rights:24, source:256, text:1024};
  const result = {before, after, expected, records:[]};
  let bytes = Buffer.byteLength(JSON.stringify(result));
  result.records = list(data.records, value => {
    const row = object(value, Object.keys(limits));
    for (const key of Object.keys(row)) {
      if (typeof row[key] !== 'string') throw TypeError('Record fields must be strings');
      if (row[key].length > limits[key]) throw RangeError('Record field too long');
      if (!row[key].isWellFormed()) throw TypeError('Malformed Unicode');
    }
    bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
    if (bytes > 4 * 1024 * 1024) throw RangeError('Review exceeds 4 MiB');
    return row;
  });
  return result;
}

// This checks declared provenance syntax only. No hostname is resolved.
function sourceOK(s) {
  if (!s || !/^https:\/\/[a-z0-9.-]+(?:\/[a-z0-9._~/-]*)?$/i.test(s)) return false;
  const host = s.slice(8).split('/')[0].toLowerCase();
  const parts = host.split('.');
  return host.length <= 253 && parts.length > 1 && /^[a-z]{2,63}$/.test(parts.at(-1)) &&
    !['local','internal','localhost','lan','home','corp','onion'].includes(parts.at(-1)) &&
    parts.every(p => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p)) &&
    !/\/(?:\.{1,2}|token|secret|password|api[-_]?key|access[-_]?token)(?:\/|$)/i.test(s.slice(8));
}
function intake({records, before, after}) {
  const failures = {rights:0, provenance:0, identity:0, timestamp:0, content:0};
  const accepted = new Map();
  let duplicates = 0, deferred = 0, late = 0;
  for (const r of records) {
    if (r.rights !== 'public') { failures.rights++; continue; }
    if (!sourceOK(r.source)) { failures.provenance++; continue; }
    if (!validID.test(r.facility ?? '') || !validID.test(r.id ?? '')) { failures.identity++; continue; }
    const available = utc(r.available), event = 'event' in r ? utc(r.event) : null;
    if (!available || ('event' in r && !event)) { failures.timestamp++; continue; }
    if (!r.text?.trim()) { failures.content++; continue; }
    if (available > after) { deferred++; continue; }
    const hash = sha([r.facility,r.id,available,event,r.source,r.rights,r.text]);
    if (accepted.has(hash)) { duplicates++; continue; }
    if (event && event <= before && available > before) late++;
    accepted.set(hash, {facility:r.facility, id:r.id, available, hash, content:sha(r.text)});
  }
  const rows = [...accepted.values()].sort((a,b) => compare(a.hash,b.hash));
  const rejected = Object.values(failures).reduce((x,y) => x+y, 0);
  return {rows, failures, counts:{received:records.length, rejected, duplicates, deferred, late, admitted:rows.length}};
}

// One pass over rows ordered by facility and availability. At a tied latest
// timestamp two different claims block selection, regardless of arrival order.
function matching({rows, before}) {
  const ordered = rows.slice().sort((a,b) => compare(a.facility,b.facility) || compare(a.available,b.available));
  const pairs = new Map();
  const owners = new Map(), conflicts = new Set();
  for (const row of ordered) {
    const {facility, id, available, hash} = row;
    if (owners.has(id) && owners.get(id) !== facility) {
      conflicts.add(facility); conflicts.add(owners.get(id));
    } else owners.set(id,facility);
    const pair = pairs.get(facility) ?? [facility, null, null];
    pair[2] = pair[3] === available ? 'conflict' : hash;
    pair[3] = available;
    if (available <= before) pair[1] = pair[2];
    pairs.set(facility, pair);
  }
  return [...pairs.values()].map(([facility, old, current]) =>
    [facility, old, conflicts.has(facility) ? 'conflict' : current]);
}

// Independent direct scan of the admitted rows. No shared grouping or winner logic.
function verify({rows, before, after}) {
  const names = [...new Set(rows.map(r => r.facility))].sort();
  const ids = new Map();
  for (const row of rows) {
    const users = ids.get(row.id) ?? new Set();
    users.add(row.facility);
    ids.set(row.id,users);
  }
  const pairs = [];
  for (const name of names) {
    const pair = [name];
    for (const cutoff of [before, after]) {
      let latest = '', selected = null, disputed = false;
      for (const row of rows) {
        if (row.facility !== name || row.available > cutoff) continue;
        if (cutoff === after && ids.get(row.id).size > 1) disputed = true;
        if (row.available > latest) {
          latest = row.available;
          selected = row.hash;
        } else if (row.available === latest) selected = 'conflict';
      }
      pair.push(disputed ? 'conflict' : selected);
    }
    pairs.push(pair);
  }
  return sha(pairs);
}

function coverage({rows,pairs,expected,counts}) {
  const lookup = new Map(rows.map(row => [row.hash, row]));
  const present = new Set(pairs.map(pair => pair[0]));
  const missing = expected?.filter(key => !present.has(key));
  const summary = {observed:pairs.length, changedId:0, revised:0, added:0, unchanged:0, conflicts:0};
  const changes = [], conflicts = [];
  const ref = r => r ? {id:r.id, available:r.available, sha256:r.hash} : null;
  for (const [facility, left, right] of pairs) {
    if (left === 'conflict' || right === 'conflict') {
      summary.conflicts++; conflicts.push(facility); continue;
    }
    const a = lookup.get(left), b = lookup.get(right);
    const kind = !a ? 'added' : a.id !== b.id ? 'changedId' : a.content !== b.content ? 'revised' : 'unchanged';
    summary[kind]++;
    if (kind !== 'unchanged' && changes.length < SAMPLE) {
      changes.push({facility,kind,before:ref(a),after:ref(b)});
    }
  }
  const total = summary.changedId + summary.revised + summary.added;
  const uncertainty = {
    expected:expected?.length ?? null,
    covered:expected ? expected.length - missing.length : null,
    missing:missing?.length ?? null, missingSample:missing?.slice(0,10) ?? [],
    conflicts:conflicts.slice(0,10), deferred:counts.deferred, late:counts.late,
    rejected:counts.rejected, omittedChanges:total - changes.length,
  };
  return {summary, changes, uncertainty};
}
function receipt({rows,before,after,expected,counts,failures,matched,verified}) {
  const admittedSha256 = sha(rows.map(r => r.hash));
  const scopeSha256 = sha(expected);
  const format = 'darby-review/1';
  const reportSha256 = sha([format, before, after, scopeSha256, admittedSha256, counts, failures, matched, verified]);
  return {format,before,after,counts,failures,scopeSha256,admittedSha256,reportSha256};
}

const roles = Object.freeze({intake,matching,verify,coverage,receipt});
if (parentPort && workerData?.roleSet === 'darby-review/1') {
  parentPort.on('message', ({role,payload}) => {
    if (!Object.hasOwn(roles,role) || (role === 'verify') !== workerData.verifier) {
      throw Error('Invalid stage');
    }
    parentPort.postMessage(roles[role](payload));
  });
}

// A review owns two workers. Only the matching lane sees the source text.
// The verifier receives hashed content and identifiers after intake.
async function dispatch(data, deadline) {
  const workers = [];
  let timer;
  try {
    const left = Math.ceil(deadline - performance.now());
    if (left <= 0) throw Error('Review expired');
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error('Review expired')), left);
      for (const verifier of [false, true]) {
        const worker = new Worker(new URL(import.meta.url), {
          workerData:{roleSet:'darby-review/1', verifier}, env:{}, execArgv:[],
          resourceLimits:{maxOldGenerationSizeMb:96, maxYoungGenerationSizeMb:16},
        });
        workers.push(worker);
        worker.once('error', () => reject(Error('Review stage failed')));
        worker.once('exit', () => reject(Error('Review stage ended')));
      }
      const stage = (role,payload) => new Promise(done => {
        const worker = workers[role === 'verify' ? 1 : 0];
        worker.once('message',done);
        worker.postMessage({role,payload});
      });
      evaluate(data,stage).then(resolve,reject);
    });
  } finally {
    clearTimeout(timer);
    await Promise.allSettled(workers.map(worker => worker.terminate()));
  }
}

// Bound concurrency even when callers submit several requests together.
let tail = Promise.resolve(), pending = 0;
/** Compare synthetic or declared-public observations. No action is authorized. */
export async function runSwarm(input) {
  if (pending >= 4) throw Error('Review queue full');
  const deadline = performance.now() + MS;
  const data = prepare(input);
  pending++;
  const next = tail.then(() => dispatch(data,deadline));
  tail = next.catch(() => {});
  try { return await next; }
  finally { pending--; }
}

async function evaluate(data,stage) {
  const {before,after,expected} = data;
  const {rows,counts,failures} = await stage('intake',data);
  const corpus = {rows,before,after};
  const [pairs,verified] = await Promise.all([stage('matching',corpus),stage('verify',corpus)]);
  const matched = sha(pairs);
  const audit = await stage('receipt',{...corpus,expected,counts,failures,matched,verified});
  if (matched !== verified) throw Error('Independent review disagreed. Results withheld.');
  const report = await stage('coverage',{rows,pairs,expected,counts});
  const u = report.uncertainty;
  const uncertain = u.rejected || u.missing || u.expected === null || u.omittedChanges ||
    report.summary.conflicts || report.summary.observed === 0;
  return {
    status:uncertain ? 'review' : 'ok', humanReviewOnly:true, ...report,
    verification:{agreed:true,method:'direct-scan',matchingSha256:matched,scanSha256:verified},
    receipt:audit,
  };
}

export function exampleSwarm() {
  const before = '2025-01-01T00:00:00Z', after = '2025-02-01T00:00:00Z';
  const common = {facility:'Hall-1', source:'https://example.org/notices', rights:'public'};
  return {before,after,expectedFacilities:['Hall-1'],records:[
    {...common,id:'A',available:before,text:'Permit effective through May.'},
    {...common,id:'B',available:after,text:'Permit effective through August.'},
  ]};
}
