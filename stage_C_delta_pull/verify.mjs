// Independent reconstruction: deliberately imports none of the study helpers.
import fs from 'node:fs'; import path from 'node:path'; import assert from 'node:assert/strict';
import { createHash } from 'node:crypto'; import { fileURLToPath } from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url));
const data=path.resolve(root,process.argv[2]??'data/main');
const sha=x=>createHash('sha256').update(x).digest('hex');
const bytes=x=>Buffer.byteLength(typeof x==='string'?x:JSON.stringify(x));
const mean=x=>x.length?x.reduce((a,b)=>a+b,0)/x.length:null;
const design=JSON.parse(fs.readFileSync(path.join(data,'design.json')));
assert.equal(JSON.parse(fs.readFileSync(path.join(data,'COMPLETE.json'))).runs,design.plans.length);
for(const [name,hash] of Object.entries(design.codeSha256))assert.equal(sha(fs.readFileSync(path.join(root,name))),hash);
let rawRecords=0,measuredMutations=0,measuredObservations=0,headerEvents=0;
const trials=[];
for(const p of design.plans){
 const dir=path.join(data,p.id),raw=fs.readFileSync(path.join(dir,'raw.jsonl'));
 const manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json')));
 assert.equal(sha(raw),manifest.rawSha256);assert.equal(manifest.status,'completed');
 const rows=raw.toString().trim().split('\n').map(JSON.parse);
 assert.equal(rows.length,p.warmupMutations+p.measuredMutations);
 const state={version:1,columns:['todo','doing','done'],tasks:Array.from({length:12},(_,i)=>({id:`task-${i}`,title:`task-${String(p.seed).padStart(5,'0')}-${String(i).padStart(5,'0')}`,column:i%3})),padding:'',blob:'b'.repeat(Math.floor(p.sizeKiB*1024*p.deltaFraction))};
 state.padding='x'.repeat(p.sizeKiB*1024-bytes(state));
 const installed=Array(p.n).fill(1),history=[];
 for(let i=0;i<rows.length;i++){
  const r=rows[i],required=i%p.gap===p.gap-1,a=required?Math.round(p.n*p.activeFraction):0;
  state.version=i+2;state.blob=String.fromCharCode(65+i%26).repeat(state.blob.length);
  const hash=sha(JSON.stringify(state));
  assert.equal(r.hash,hash);assert.equal(r.metrics.hash,hash);assert.equal(r.version,state.version);assert.equal(r.stateBytes,bytes(state));
  assert.equal(r.mutation,i);assert.equal(r.phase,i<p.warmupMutations?'warmup':'measurement');
  const delta={type:'blob',v:state.version,committedNs:r.committedNs,blob:state.blob},hint={type:'changed',v:state.version,committedNs:r.committedNs};
  history.push(delta);if(history.length>p.historyVersions)history.shift();
  const choice=p.mode==='DELTA_PUSH'?'delta':p.mode==='ADAPTIVE_EXACT'?(p.n*bytes(delta)<=p.n*bytes(hint)+a*bytes(state)?'delta':'pull'):'pull';
  assert.equal(r.choice,choice);assert.equal(r.actualActive,a);
  const expectedHttp=new Map();
  let expectedDeltas=0,expectedSnapshots=0;
  for(let c=0;c<p.n;c++){
   const active=c<a;
   if(p.mode==='DELTA_PUSH'){installed[c]=state.version;continue;}
   if(!active)continue;
   if(choice==='delta'&&installed[c]===state.version-1){installed[c]=state.version;continue;}
   let response=state,since=null;
   if(p.mode==='PULL_DELTA'){
    since=installed[c];
    if(since>=history[0].v-1&&since<state.version)response={...delta,base:since};
   }
   const key=JSON.stringify({kind:response.type==='blob'?'delta':'snapshot',since,bodyBytes:bytes(response),bodyHash:sha(JSON.stringify(response))});
   expectedHttp.set(key,(expectedHttp.get(key)??0)+1);
   if(response.type==='blob')expectedDeltas++;else expectedSnapshots++;
   installed[c]=state.version;
  }
  let reqBytes=0,resBytes=0,bodyBytes=0,requests=0;
  for(const e of r.metrics.httpEvents){
   assert.ok(/^GET \/(?:state|changes)\?[^\r\n]+ HTTP\/1\.1\r\n/.test(e.requestHead));
   assert.ok(e.requestHead.endsWith('\r\n\r\n'));
   assert.ok(/^HTTP\/1\.1 200 OK\r\n/.test(e.responseHead)&&e.responseHead.endsWith('\r\n\r\n'));
   const target=new URL(e.requestHead.split(' ')[1],'http://localhost');
   assert.equal(Number(target.searchParams.get('version')),state.version);
   assert.equal(target.pathname,p.mode==='PULL_DELTA'?'/changes':'/state');
   if(e.since!==null)assert.equal(Number(target.searchParams.get('since')),e.since);
   assert.equal(Number(e.responseHead.match(/content-length: (\d+)/i)[1]),e.bodyBytes);
   const key=JSON.stringify({kind:e.kind,since:e.since,bodyBytes:e.bodyBytes,bodyHash:e.bodyHash});
   assert.ok(expectedHttp.has(key),`Unexpected response ${p.id}/${i}`);
   expectedHttp.set(key,expectedHttp.get(key)-e.count);assert.ok(expectedHttp.get(key)>=0);
   reqBytes+=bytes(e.requestHead)*e.count;resBytes+=bytes(e.responseHead)*e.count;bodyBytes+=e.bodyBytes*e.count;requests+=e.count;headerEvents+=e.count;
  }
  assert.ok([...expectedHttp.values()].every(x=>x===0));
  assert.equal(r.metrics.httpRequestHeaderBytes,reqBytes);assert.equal(r.metrics.httpResponseHeaderBytes,resBytes);assert.equal(r.metrics.httpResponseBodyBytes,bodyBytes);assert.equal(r.metrics.pullRequests,requests);
  assert.equal(r.metrics.deltaResponses,expectedDeltas);assert.equal(r.metrics.snapshotResponses,expectedSnapshots);
  const messageBytes=choice==='delta'?bytes(delta):bytes(hint);
  assert.equal(r.metrics.wsPayloadBytes,p.n*messageBytes);assert.equal(r.metrics.wsFrameBytes,p.n*(messageBytes+(messageBytes<126?2:messageBytes<=65535?4:10)));
  assert.equal(r.metrics.originReads,p.mode==='ADAPTIVE_EXACT'&&expectedSnapshots>0?1:0);
  assert.equal(r.metrics.writes,1);assert.equal(r.metrics.historyBytes,history.reduce((s,x)=>s+bytes(x),0));
  assert.equal(r.checks.length,a);assert.equal(r.observations.length,a);
  assert.deepEqual(r.checks.map(x=>x.client).sort((x,y)=>x-y),Array.from({length:a},(_,j)=>j));
  assert.deepEqual(r.observations.map(x=>x.client).sort((x,y)=>x-y),Array.from({length:a},(_,j)=>j));
  for(const c of r.checks){assert.equal(c.hash,hash);assert.equal(c.version,state.version);}
  for(const c of r.observations){assert.equal(c.version,state.version);assert.ok(c.latencyNs>0);}
  rawRecords++;
 }
 const measured=rows.filter(r=>r.phase==='measurement'),lat=measured.flatMap(r=>r.observations.map(o=>o.latencyNs/1e6)).sort((a,b)=>a-b);
 measuredMutations+=measured.length;measuredObservations+=lat.length;
 trials.push({...p,applicationPayloadBytes:mean(measured.map(r=>r.metrics.wsPayloadBytes+r.metrics.httpResponseBodyBytes)),protocolBytes:mean(measured.map(r=>r.metrics.wsFrameBytes+r.metrics.httpRequestHeaderBytes+r.metrics.httpResponseHeaderBytes+r.metrics.httpResponseBodyBytes)),httpHeaderBytes:mean(measured.map(r=>r.metrics.httpRequestHeaderBytes+r.metrics.httpResponseHeaderBytes)),deltaResponses:mean(measured.map(r=>r.metrics.deltaResponses)),snapshotResponses:mean(measured.map(r=>r.metrics.snapshotResponses)),originReads:mean(measured.map(r=>r.metrics.originReads)),historyPeakBytes:Math.max(...measured.map(r=>r.metrics.historyBytes)),latencyMeanMs:mean(lat),latencyP95Ms:lat.length?lat[Math.ceil(.95*lat.length)-1]:null});
}
const result={study:'baseline-challenge-C',runs:trials.length,rawRecords,measuredMutations,measuredObservations,individuallyAccountedHttpExchanges:headerEvents,sourceAndRawHashesVerified:true,allIndependentReconstructionsMatched:true,designSha256:sha(fs.readFileSync(path.join(data,'design.json')))};
const suffix=path.basename(data)==='main'?'':'.'+path.basename(data);
fs.writeFileSync(path.join(root,`verification${suffix}.json`),JSON.stringify(result,null,2));
fs.writeFileSync(path.join(root,`trial_summary${suffix}.json`),JSON.stringify(trials,null,2));
console.log(JSON.stringify(result,null,2));
