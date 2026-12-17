// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { runSwarm, exampleSwarm } from './swarm.mjs';

const {before,after,records:[seed]} = exampleSwarm();
const row = (facility,id,available,text) => ({...seed,facility,id,available,text});

test('47 synthetic renewals with new IDs and keyword-only controls', async () => {
  const records = [], expectedFacilities = [], truth = [], keywords = [];
  for (let i = 0; i < 52; i++) {
    const facility = 'F' + String(i).padStart(2,'0');
    const renewed = i < 47;
    const first = renewed ? 'Issued through July' : 'Renewal guidance only';
    const second = renewed ? (i < 7 ? 'Renewed through August' : 'Term extended through August') : first;
    expectedFacilities.push(facility);
    records.push(row(facility,'A'+i,before,first), row(facility,(renewed?'B':'A')+i,after,second));
    if (renewed) truth.push(facility);
    if (/renew/i.test(second)) keywords.push(facility);
  }
  const report = await runSwarm({before,after,expectedFacilities,records});
  assert.equal(report.status,'ok');
  assert.equal(report.humanReviewOnly,true);
  assert.equal(report.summary.changedId,47);
  assert.equal(report.summary.unchanged,5);
  assert.deepEqual(report.changes.map(c=>c.facility),truth);
  assert.equal(keywords.filter(f=>truth.includes(f)).length,7);
  assert.equal(keywords.filter(f=>!truth.includes(f)).length,5);
  assert.equal(report.verification.matchingSha256,report.verification.scanSha256);
  assert.deepEqual(report,await runSwarm({before,after,records:records.reverse(),expectedFacilities:expectedFacilities.reverse()}));
});

test('availability cutoffs, corrections, duplicates, disputes, late evidence and incomplete coverage', async () => {
  const middle = '2025-01-16T00:00:00Z';
  const records = [
    row('A','a',before,'First'),row('A','a',after,'Corrected'),
    row('A','a',after,'Corrected'),row('A','x','2025-02-01T00:00:00.001Z','Future'),
    row('B','b',before,'One'),row('B','b',before,'Two'),row('B','c',after,'Later'),
    row('C','d',before,'Initial'),row('C','d',after,'Different'),row('C','e',after,'Other'),
    row('D','f',before,'One'),row('E','f',middle,'Reused ID'),
    {...row('F','g',middle,'Backfill'),event:before},
    row('G','h',before,'Initial'),row('G','i',middle,'Interim'),row('G','j',after,'Final'),
  ];
  const report = await runSwarm({before,after,records,expectedFacilities:['A','B','C','D','E','F','G','H']});
  assert.equal(report.status,'review');
  assert.deepEqual(report.summary,{observed:7,changedId:1,revised:1,added:1,unchanged:0,conflicts:4});
  assert.deepEqual(report.changes.map(c => [c.facility,c.kind,c.after.id]),
    [['A','revised','a'],['F','added','g'],['G','changedId','j']]);
  assert.equal(report.changes[1].before,null);
  assert.deepEqual(report.uncertainty.missingSample,['H']);
  assert.equal(report.uncertainty.covered,7);
  assert.deepEqual(report.uncertainty.conflicts,['B','C','D','E']);
  assert.deepEqual(report.receipt.counts,{received:16,rejected:0,duplicates:1,deferred:1,late:1,admitted:14});
});

test('rights and provenance failures cannot supply evidence or leak raw fields', async () => {
  const records = [
    {...seed,rights:'unknown'}, {...seed,facility:'bad id'}, {...seed,text:'   '},
    {...seed,available:'2025-02-30T00:00:00Z'}, {...seed,event:'2025-01-01'},
    ...['http://example.org', 'https://example.org/?a=b', 'https://user@example.org',
      'https://localhost', 'https://127.0.0.1', 'https://example.org/a#part',
      'https://example.org/token/value', 'https://example.org:80/'].map(source=>({...seed,source})),
  ];
  const result = await runSwarm({before,after,records});
  assert.equal(result.status,'review');
  assert.equal(result.uncertainty.expected,null);
  assert.equal(result.uncertainty.rejected,records.length);
  assert.equal(result.summary.observed,0);
  assert.deepEqual(result.receipt.failures,{rights:1,identity:1,content:1,timestamp:2,provenance:8});
  assert.doesNotMatch(JSON.stringify(result),/example\.org|Permit effective|bad id/);
});

test('input limits and static schema reject unsafe or ambiguous requests without calling getters', async () => {
  let calls=0;
  const custom = {...seed,get text() {calls++; return 'ignored';}};
  for (const fields of [
    {records:[custom]}, {role:'extra'}, {after:before}, {before:'2025-01-03'},
    {records:[{...seed,custom:true}]}, {records:new Array(5001).fill(seed)}, {records:Array(1)},
    {expectedFacilities:['A','A']}, {records:[{...seed,text:'a'.repeat(1025)}]},
    {records:[{...seed,id:'b'.repeat(49)}]}, {records:new Array(5000).fill({...seed,text:'a'.repeat(1024)})},
  ]) await assert.rejects(runSwarm({...exampleSwarm(),...fields}));
  assert.equal(calls,0);
});

test('5,000 shuffled records match a separate generated oracle and retain bounded samples', async () => {
  const input = {before,after,expectedFacilities:[],records:[]};
  let changes = 0;
  for (let i=0;i<2500;i++) {
    const f = 'row-'+i, changed = i%7 === 0;
    input.expectedFacilities.push(f);
    input.records.push(row(f,'old-'+i,before,'A'),row(f,(changed?'new-':'old-')+i,after,'A'));
    if (changed) changes++;
  }
  let state=43;
  for(let i=input.records.length-1;i>0;i--) {
    state=(Math.imul(state,1664525)+1013904223)>>>0;
    const j=state%(i+1);
    [input.records[i],input.records[j]]=[input.records[j],input.records[i]];
  }
  const report = await runSwarm(input);
  assert.equal(report.summary.changedId,changes);
  assert.equal(report.summary.unchanged,2500-changes);
  assert.equal(report.verification.agreed,true);
  assert.equal(report.changes.length,50);
  assert.equal(report.uncertainty.omittedChanges,changes-50);
  assert.equal(report.status,'review');
  assert.ok(Buffer.byteLength(JSON.stringify(report))<32768);
});

test('concurrent snapshots, independent receipts and cleanup', async () => {
  const input=exampleSwarm();
  const jobs=Array.from({length:4},()=>runSwarm(input));
  await assert.rejects(runSwarm(input),/queue full/);
  input.records[1].text='Edited after submission';
  const all = await Promise.all(jobs);
  for (const entry of all) assert.deepEqual(entry,all[0]);
  const revised = await runSwarm(input);
  assert.notEqual(revised.receipt.reportSha256,all[0].receipt.reportSha256);
  assert.doesNotMatch(JSON.stringify(revised),/Edited after submission|example\.org/);
});
