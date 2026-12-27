// Independent reconstruction: intentionally does not import protocol.mjs or the runner.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const here=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(here,process.argv[2]??'data/main');
const sha=b=>createHash('sha256').update(b).digest('hex');
const design=JSON.parse(fs.readFileSync(path.join(root,'design.json')));
const complete=JSON.parse(fs.readFileSync(path.join(root,'COMPLETE.json')));
assert.equal(complete.runs,design.plans.length);
for(const [file,hash] of Object.entries(design.codeSha256))assert.equal(sha(fs.readFileSync(path.join(here,file))),hash,`Frozen source changed: ${file}`);

function initialState(p){
  const state={version:1,columns:['todo','doing','done'],tasks:[],padding:''};
  for(let i=0;i<12;i++)state.tasks.push({id:`task-${i}`,title:`task-${String(p.seed).padStart(5,'0')}-${String(i).padStart(5,'0')}`,column:i%3});
  state.padding='x'.repeat(p.sizeKiB*1024-Buffer.byteLength(JSON.stringify(state)));return state;
}
function checkRecord(r,p,state,index){
  assert.equal(r.mutation,index); assert.equal(r.phase,index<p.warmupMutations?'warmup':'measurement');
  state.tasks[index%12].title=`edit-${String(p.seed).padStart(5,'0')}-${String(index).padStart(5,'0')}`;
  state.version=index+2;
  const hash=sha(JSON.stringify(state)),bytes=Buffer.byteLength(JSON.stringify(state));
  assert.equal(r.version,state.version);assert.equal(r.hash,hash);assert.equal(r.metrics.hash,hash);assert.equal(r.stateBytes,bytes);
  const active=Math.round(p.n*p.activeFraction);
  assert.equal(r.checks.length,active);assert.equal(r.observations.length,active);
  assert.equal(new Set(r.checks.map(c=>c.client)).size,active);assert.equal(new Set(r.observations.map(c=>c.client)).size,active);
  for(const c of [...r.checks,...r.observations]){assert.ok(c.client>=0&&c.client<active);assert.equal(c.version,r.version);}
  for(const c of r.checks)assert.equal(c.hash,hash);
  for(const c of r.observations)assert.ok(Number.isFinite(c.latencyNs)&&c.latencyNs>0);
  assert.equal(r.metrics.writes,1);assert.equal(r.metrics.peers,p.n);assert.equal(r.metrics.version,r.version);
  const push=['FULL_PUSH','DELTA_PUSH'].includes(p.mode),common={v:r.version,committedNs:r.committedNs};
  const message=p.mode==='FULL_PUSH'?{type:'state',...common,state}:p.mode==='DELTA_PUSH'?{type:'patch',...common,index:index%12,title:state.tasks[index%12].title}:{type:'changed',...common};
  const msgBytes=Buffer.byteLength(JSON.stringify(message));
  assert.equal(r.metrics.wsPayloadBytes,p.n*msgBytes);
  assert.equal(r.metrics.wsFrameBytes,p.n*(msgBytes+(msgBytes<126?2:msgBytes<=65535?4:10)));
  assert.equal(r.metrics.httpResponseBodyBytes,push?0:active*bytes);assert.equal(r.metrics.pullRequests,push?0:active);
  if(push)assert.equal(r.metrics.originReads,0);
  else if(p.mode==='PULL_VERSIONED')assert.equal(r.metrics.originReads,active);
  else if(p.mode==='PULL_SINGLEFLIGHT')assert.equal(r.metrics.originReads,1);
  else assert.ok(r.metrics.originReads>=1&&r.metrics.originReads<=active);
  if(!push&&p.mode!=='PULL_VERSIONED'){
    assert.equal(r.metrics.originReads,r.metrics.cacheMissLoads);
    assert.equal(r.metrics.cacheHits+r.metrics.coalesced+r.metrics.cacheMissLoads,active);
  }
}
let checked=0,measured=0;let first;
for(const p of design.plans){
  const dir=path.join(root,p.id),manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'))),raw=fs.readFileSync(path.join(dir,'raw.jsonl'));
  assert.equal(manifest.status,'completed');assert.equal(sha(raw),manifest.rawSha256);
  for(const k of ['id','group','mode','n','sizeKiB','seed','activeFraction','originDelayMs','warmupMutations','measuredMutations'])assert.equal(manifest[k],p[k]);
  const rows=raw.toString().trim().split('\n').map(JSON.parse);assert.equal(rows.length,p.warmupMutations+p.measuredMutations);
  const state=initialState(p);rows.forEach((r,i)=>{checkRecord(r,p,state,i);checked++;if(r.phase==='measurement')measured++;});
  if(!first)first={record:rows[0],plan:p};
}
const faultResults=[];
for(const [name,mutate] of [
  ['wrong state hash',r=>r.hash='bad'],
  ['wrong payload byte count',r=>r.metrics.wsPayloadBytes++],
  ['wrong committed version',r=>r.version++],
  ['client divergence',r=>r.checks[0].hash='bad'],
  ['missing client observation',r=>r.observations.pop()],
  ['negative latency',r=>r.observations[0].latencyNs=-1]
]){
  const r=structuredClone(first.record);mutate(r);assert.throws(()=>checkRecord(r,first.plan,initialState(first.plan),0));faultResults.push({name,detected:true});
}
const result={verifiedAt:new Date().toISOString(),studyDesignSha256:sha(fs.readFileSync(path.join(root,'design.json'))),runs:design.plans.length,records:checked,measurementRecords:measured,sourceHashesVerified:true,rawHashesVerified:true,independentStateAndByteReconstruction:true,verifierMutationTests:faultResults};
fs.writeFileSync(path.join(here,'verification.json'),JSON.stringify(result,null,2));
console.log(JSON.stringify(result,null,2));
