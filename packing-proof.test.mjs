// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {packLengths} from './pack.mjs';
import {certifyPacking} from './packing-proof.mjs';
import {packingSample} from './packing-sample.mjs';

const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const check = (a, c, cert) => certifyPacking(a, c, packLengths(a,c), cert);

test('the input and assignment match both timed runs, and 2,046 is the exact optimum', () => {
  const {capacity, lengths, certificate} = packingSample();
  const p = packLengths(lengths, capacity);
  const {compute} = JSON.parse(readFileSync(new URL('./measurements.json', import.meta.url)));
  assert.equal(compute.length, 2);
  for (const {packing} of compute) {
    assert.equal(hash(lengths), packing.inputSha256);
    assert.equal(hash(p.bins), packing.outputSha256);
    assert.equal(p.binCount, packing.bestFitWindows);
  }
  const before = certifyPacking(lengths, capacity, p);
  assert.equal(before.volume, 2040);
  assert.equal(before.lowerBound, 2042);
  assert.equal(before.optimal, false);
  const proof = certifyPacking(lengths, capacity, p, certificate);
  assert.deepEqual(proof.weight, {total:53174,limit:26,pairs:49,lowerBound:2046});
  assert.equal(proof.lowerBound, 2046);
  assert.equal(proof.optimal, true);
  assert.equal(proof.gap, 0);
  // Check every ordered pair, independently of the compressed implementation.
  const w = Array.from({length: capacity + 1}, (_, i) =>
    certificate.steps.filter(([n]) => n <= i).at(-1)[1]);
  let pairs = 0;
  for (let i = 0; i <= capacity; i++) {
    for (let j = 0; j <= capacity-i; j++) {
      if (w[i]+w[j] > w[i+j]) assert.fail('bad weight at ' + i + ', ' + j);
      pairs++;
    }
  }
  assert.equal(pairs, 2100225);
  assert.equal(lengths.reduce((s,x) => s + w[x], 0), 53174);
  assert.equal(check(lengths.slice().reverse(),capacity,certificate).optimal,true);
});

test('invalid or tampered steps and assignments are rejected', () => {
  const a = [6,6,4,4], c = 10;
  for (const steps of [[], null, {}, [[0,0]], [[1,0],[2,1]], [[0,0],[5,1]],
    [[0,0],[3,1],[7,2]], [[0,0],[6,1],[6,2]], [[0,0],[6,1],[7,1]],
    [[0,0],[11,1]], [[0,0],[8,1000001]], [[0,0],[8,'1']], [[0,0],[6.5,1]],
    [[0,0],null], [[0,0],[7,1,2]], new Array(4098)]) {
    assert.throws(() => check(a,c,{capacity:c,steps}), /certificate/);
  }
  assert.throws(() => check(a,c,{capacity:11,steps:[[0,0],[6,1]]}), /capacity/);
  const plan = packLengths(a,c);
  plan.bins[0][1] = plan.bins[1][1];
  assert.throws(() => certifyPacking(a,c,plan), /Repeated/);
});

test('uncertainty is retained on a known suboptimal packing, and counts are never trusted', () => {
  const cert = {capacity:10, steps:[[0,0],[6,1]], total: 99999};
  const result = check([6,5,3,2,2,2], 10, cert);
  assert.equal(result.weight.total,1);
  assert.equal(result.optimal,false);
  assert.equal(result.lowerBound,2);
  assert.equal(result.windows,3);
  assert.equal(result.gap,1);
  assert.equal(check(new Uint32Array([6,6,6]),10).lowerBound,3);
  assert.equal(check([],1).optimal,true);
  const max = Number.MAX_SAFE_INTEGER;
  assert.equal(check([max-1,1],max,{capacity:max,steps:[[0,0],[max-1,1]]}).optimal,true);
});

function optimum(a,c) {
  // Exhaustively place each item. Only equal fills are symmetric.
  let min = a.length;
  const bins = [];
  function place(row) {
    if (bins.length >= min) return;
    if (row === a.length) {min = bins.length; return;}
    const seen = new Set();
    for (let j=0; j<bins.length; j++) {
      if (seen.has(bins[j]) || bins[j]+a[row]>c) continue;
      seen.add(bins[j]);
      bins[j] += a[row]; place(row+1); bins[j] -= a[row];
    }
    bins.push(a[row]); place(row+1); bins.pop();
  }
  place(0);
  return min;
}

test('all multisets of up to seven items through capacity nine bound the true optimum', () => {
  let cases=0;
  for (let c=1; c<=9; c++) {
    const a=[];
    function visit(hi) {
      cases++;
      const exact=optimum(a,c);
      const proof=check(a,c);
      assert.ok(proof.lowerBound<=exact && exact<=proof.windows);
      if (proof.optimal) assert.equal(exact,proof.windows);
      if (a.length===7) return;
      for (let i=hi;i>0;i--) { a.push(i);visit(i);a.pop(); }
    }
    visit(c);
  }
  assert.equal(cases,24309);
});

test('compact checker agrees with direct pair checks on 2,000 proposed weight tables', () => {
  let state=3;
  const random=n => (state=(Math.imul(state,1664525)+1013904223)>>>0) % n;
  for (let i=0;i<2000;i++) {
    const c=1+random(31), w=[0], steps=[[0,0]];
    for (let j=1;j<=c;j++) {
      w.push(w.at(-1)+random(5));
      if (w.at(-1)>w.at(-2)) steps.push([j,w.at(-1)]);
    }
    let valid=w[c]>0;
    for(let x=0;x<=c;x++) for(let y=0;x+y<=c;y++) if(w[x]+w[y]>w[x+y]) valid=false;
    const run=()=>check([c],c,{capacity:c,steps});
    if(valid) assert.equal(run().optimal,true);
    else assert.throws(run,/certificate/);
  }
});

test('CLI verifies the sample, reads JSON from stdin and rejects invalid lengths', () => {
  const run=(args,input='')=>spawnSync(process.execPath,['certify.mjs',...args],
    {cwd:new URL('.',import.meta.url), input, encoding:'utf8'});
  const sample=run(['--example']);
  assert.equal(sample.status,0);
  assert.equal(JSON.parse(sample.stdout).lowerBound,2046);
  const sampleData=run(['--sample-input']);
  assert.equal(JSON.parse(run([],sampleData.stdout).stdout).lowerBound,2042);
  const bad=run([],'{"lengths":[11],"capacity":10}');
  assert.equal(bad.status,1);
  assert.equal(bad.stdout,'');
});
