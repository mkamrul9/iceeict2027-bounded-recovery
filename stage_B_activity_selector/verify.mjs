// Independent verification of the extension: no protocol or policy imports.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {fileURLToPath} from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url)),data=path.join(root,process.argv[2]??'data/main');
const sha=x=>createHash('sha256').update(x).digest('hex'),mean=x=>x.reduce((a,b)=>a+b,0)/x.length;
const design=JSON.parse(fs.readFileSync(path.join(data,'design.json')));assert.equal(JSON.parse(fs.readFileSync(path.join(data,'COMPLETE.json'))).runs,design.plans.length);
for(const [name,hash] of Object.entries(design.codeSha256))assert.equal(sha(fs.readFileSync(path.join(root,name))),hash);
const trials=[];let records=0,observations=0,boundChecks=0,exactChecks=0;let maxRegret=0,maxBoundFraction=0,measurementMaxRegret=0,measurementMaxBoundFraction=0;
for(const p of design.plans){
 const dir=path.join(data,p.id),bytes=fs.readFileSync(path.join(dir,'raw.jsonl')),manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json')));assert.equal(sha(bytes),manifest.rawSha256);assert.equal(manifest.status,'completed');
 const rows=bytes.toString().trim().split('\n').map(JSON.parse);assert.equal(rows.length,p.warmupMutations+p.measuredMutations);
 const state={version:1,columns:['todo','doing','done'],tasks:Array.from({length:12},(_,i)=>({id:`task-${i}`,title:`task-${String(p.seed).padStart(5,'0')}-${String(i).padStart(5,'0')}`,column:i%3})),padding:'',blob:'b'.repeat(Math.floor(p.sizeKiB*1024*p.deltaFraction))};
 state.padding='x'.repeat(p.sizeKiB*1024-Buffer.byteLength(JSON.stringify(state)));
 for(let i=0;i<rows.length;i++){
  const r=rows[i];state.version=i+2;state.blob=String.fromCharCode(65+i%26).repeat(state.blob.length);
  const hash=sha(JSON.stringify(state)),S=Buffer.byteLength(JSON.stringify(state)),a=Math.round(p.n*p.activeFraction);
  const deltaMessage={type:'blob',v:state.version,committedNs:r.committedNs,blob:state.blob},hint={type:'changed',v:state.version,committedNs:r.committedNs};
  const D=Buffer.byteLength(JSON.stringify(deltaMessage)),I=Buffer.byteLength(JSON.stringify(hint));
  assert.equal(r.hash,hash);assert.equal(r.metrics.hash,hash);assert.equal(r.version,state.version);assert.equal(r.stateBytes,S);assert.equal(r.deltaBytes,D);assert.equal(r.hintBytes,I);assert.equal(r.actualActive,a);
  assert.equal(r.actualDeltaCost,p.n*D);assert.equal(r.actualPullCost,p.n*I+a*S);assert.equal(r.oracleBytes,Math.min(p.n*D,p.n*I+a*S));
  const estimate=p.mode==='ADAPTIVE_NOISY'?Math.max(0,Math.min(p.n,a+(i%2?20:-20))):a;assert.equal(r.estimatedActive,estimate);
  const decision=p.mode==='DELTA_PUSH'?'delta':p.mode==='PULL_SINGLEFLIGHT'?'pull':p.n*D<=p.n*I+estimate*S?'delta':'pull';assert.equal(r.choice,decision);
  assert.equal(r.checks.length,a);assert.equal(r.observations.length,a);assert.equal(new Set(r.checks.map(x=>x.client)).size,a);assert.equal(new Set(r.observations.map(x=>x.client)).size,a);
  for(const c of r.checks){assert.equal(c.hash,hash);assert.equal(c.version,state.version);assert.ok(c.client>=0&&c.client<a);}
  for(const c of r.observations){assert.equal(c.version,state.version);assert.ok(c.latencyNs>0);assert.ok(c.client>=0&&c.client<a);}
  const msgBytes=decision==='delta'?D:I;assert.equal(r.metrics.wsPayloadBytes,p.n*msgBytes);assert.equal(r.metrics.wsFrameBytes,p.n*(msgBytes+(msgBytes<126?2:msgBytes<=65535?4:10)));
  assert.equal(r.metrics.httpResponseBodyBytes,decision==='pull'?a*S:0);assert.equal(r.metrics.originReads,decision==='pull'?1:0);assert.equal(r.metrics.writes,1);assert.equal(r.metrics.pullRequests,decision==='pull'?a:0);
  const actual=r.metrics.wsPayloadBytes+r.metrics.httpResponseBodyBytes,regret=actual-r.oracleBytes,bound=S*Math.abs(a-estimate);assert.equal(r.regretBoundBytes,bound);
  if(p.mode.startsWith('ADAPTIVE')){assert.ok(regret<=bound);boundChecks++;maxRegret=Math.max(maxRegret,regret);if(bound)maxBoundFraction=Math.max(maxBoundFraction,regret/bound);if(r.phase==='measurement'){measurementMaxRegret=Math.max(measurementMaxRegret,regret);if(bound)measurementMaxBoundFraction=Math.max(measurementMaxBoundFraction,regret/bound);}}
  if(p.mode==='ADAPTIVE_EXACT'){assert.equal(regret,0);exactChecks++;}
  assert.equal(r.mutation,i);assert.equal(r.phase,i<p.warmupMutations?'warmup':'measurement');records++;
 }
 const measured=rows.filter(x=>x.phase==='measurement');observations+=measured.reduce((s,r)=>s+r.observations.length,0);
 const actual=measured.map(r=>r.metrics.wsPayloadBytes+r.metrics.httpResponseBodyBytes),oracle=measured.map(r=>r.oracleBytes);
 trials.push({...p,applicationBytes:mean(actual),oracleBytes:mean(oracle),regretBytes:mean(actual.map((v,i)=>v-oracle[i])),boundBytes:mean(measured.map(r=>r.regretBoundBytes)),pullFraction:mean(measured.map(r=>r.choice==='pull'?1:0)),reads:mean(measured.map(r=>r.metrics.originReads)),latencyMs:mean(measured.flatMap(r=>r.observations.map(o=>o.latencyNs/1e6)))});
}
const result={runs:design.plans.length,rawRecords:records,measurementMutations:trials.reduce((s,p)=>s+p.measuredMutations,0),measurementClientObservations:observations,adaptiveBoundChecks:boundChecks,exactOracleChecks:exactChecks,maxPerMutationRegretBytes:maxRegret,maxRegretFractionOfBound:maxBoundFraction,measurementMaxRegretBytes:measurementMaxRegret,measurementMaxRegretFractionOfBound:measurementMaxBoundFraction,sourceAndRawHashesVerified:true,allStateAndByteReconstructionsMatched:true};
fs.writeFileSync(path.join(root,'verification.json'),JSON.stringify(result,null,2));fs.writeFileSync(path.join(root,'trial_summary.json'),JSON.stringify(trials,null,2));console.log(JSON.stringify(result,null,2));
