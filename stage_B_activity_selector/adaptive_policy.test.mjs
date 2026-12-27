import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseTransport,payloadRegretBound} from './adaptive_policy.mjs';
test('one-step selector is exact with exact activity; error regret is bounded',()=>{
 let cases=0;
 for(const n of [1,10,100])for(const size of [1,100,51200])for(const delta of [1,20,1000,50000])for(const hint of [0,50,100])for(let a=0;a<=n;a++)for(const estimate of [0,Math.floor(n/2),n]){
  const p=chooseTransport({n,estimatedActive:estimate,snapshotBytes:size,deltaBytes:delta,hintBytes:hint});
  const d=n*delta,s=n*hint+a*size,cost=p.choice==='delta'?d:s;
  assert.ok(cost-Math.min(d,s)<=payloadRegretBound(size,estimate,a));
  const exact=chooseTransport({n,estimatedActive:a,snapshotBytes:size,deltaBytes:delta,hintBytes:hint});
  assert.equal(exact.choice==='delta'?d:s,Math.min(d,s));cases++;
 }
 console.log(`Checked ${cases} finite cost configurations; these checks supplement, not replace, the algebraic proof.`);
});
