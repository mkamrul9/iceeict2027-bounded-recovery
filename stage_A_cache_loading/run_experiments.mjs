import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import os from 'node:os';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { digest, installSnapshot, installPatch } from './protocol.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const smoke = process.argv.includes('--smoke');
const outArg = process.argv.indexOf('--out');
const out = path.resolve(here, outArg >= 0 ? process.argv[outArg + 1] : `data/${smoke ? 'smoke' : 'main'}`);
if (fs.existsSync(out)) throw new Error(`Refusing to overwrite existing study: ${out}`);
fs.mkdirSync(out, { recursive: true });
const modes = ['FULL_PUSH', 'DELTA_PUSH', 'PULL_VERSIONED', 'PULL_CACHE', 'PULL_SINGLEFLIGHT'];
const plans = [];
let index = 0;
function add(group, mode, n, sizeKiB, activeFraction, originDelayMs, seed) {
  plans.push({ id: `run-${String(index++).padStart(3, '0')}`, group, mode, n, sizeKiB, activeFraction, originDelayMs, seed, warmupMutations: smoke ? 2 : 10, measuredMutations: smoke ? 5 : 80 });
}
const seeds = smoke ? [1001] : [1001,1002,1003,1004,1005];
for (const seed of seeds) {
  for (const n of (smoke ? [10] : [10,50,100])) for (const mode of modes) add('fanout', mode, n, 50, 1, 5, seed);
  if (!smoke) {
    for (const size of [10,250]) for (const mode of ['FULL_PUSH','DELTA_PUSH','PULL_SINGLEFLIGHT']) add('size', mode, 10, size, 1, 5, seed);
    for (const active of [0.1,0.5]) for (const mode of ['FULL_PUSH','DELTA_PUSH','PULL_SINGLEFLIGHT']) add('activity', mode, 100, 50, active, 5, seed);
    for (const mode of ['PULL_VERSIONED','PULL_CACHE','PULL_SINGLEFLIGHT']) add('delay', mode, 100, 50, 1, 0, seed);
  }
}
// Fixed, reproducible random order; no exploratory outcomes affect this order.
let randomState = 20261018;
function random() { randomState = (Math.imul(randomState,1664525) + 1013904223) >>> 0; return randomState / 4294967296; }
for (let i=plans.length-1; i>0; i--) { const j=Math.floor(random()*(i+1)); [plans[i],plans[j]]=[plans[j],plans[i]]; }
const hashFile = name => createHash('sha256').update(fs.readFileSync(path.join(here,name))).digest('hex');
const config = { createdAt: new Date().toISOString(), designVersion: 1, measurement: 'actual local HTTP/WebSocket/SQLite execution; optional injected origin delay', unit: 'trial', modes, plans, codeSha256: Object.fromEntries(['protocol.mjs','service.mjs','run_experiments.mjs'].map(f=>[f,hashFile(f)])), environment: { node:process.version, platform:process.platform, release:os.release(), arch:os.arch(), cpu:os.cpus()[0].model, logicalCpus:os.cpus().length, totalMemoryGiB:os.totalmem()/1024**3 }, accounting: 'WebSocket text payload + HTTP snapshot response body; excludes HTTP headers, handshakes, mutation/control requests, TLS and TCP/IP', timing: 'cross-process process.hrtime.bigint on one host, commit completion to installed state; closed-loop per mutation barrier' };
fs.writeFileSync(path.join(out,'design.json'), JSON.stringify(config,null,2));

function request(port, route, agent, payload) {
  return new Promise((resolve,reject) => {
    const body=payload===undefined ? null : JSON.stringify(payload);
    const req=http.request({ hostname:'127.0.0.1',port,path:route,method:body?'POST':'GET',agent,headers:body?{'content-type':'application/json','content-length':Buffer.byteLength(body)}:{} },res=>{
      const chunks=[]; res.on('data',x=>chunks.push(x)); res.on('end',()=>{try{const text=Buffer.concat(chunks).toString(); if(res.statusCode!==200)throw new Error(`HTTP ${res.statusCode}: ${text}`);resolve(JSON.parse(text));}catch(e){reject(e);} });
    });
    req.setTimeout(15000,()=>req.destroy(new Error('HTTP timeout'))); req.on('error',reject); req.end(body);
  });
}
async function run(plan) {
  const runDir=path.join(out,plan.id); fs.mkdirSync(runDir);
  const worker=fork(path.join(here,'service.mjs'),[JSON.stringify({...plan,databasePath:path.join(runDir,'origin.sqlite')})],{stdio:['ignore','ignore','pipe','ipc'],execArgv:['--disable-warning=ExperimentalWarning']});
  let workerErrors=''; worker.stderr.on('data',b=>{workerErrors+=b;});
  const clients=[]; const controlAgent=new http.Agent({keepAlive:true,maxSockets:1}); let current=null;
  let fd; const startedAt=new Date().toISOString();
  try {
    const start=await Promise.race([once(worker,'message').then(x=>x[0]),once(worker,'exit').then(()=>{throw new Error(`Worker exited: ${workerErrors}`);})]);
    const initial=await request(start.port,'/bootstrap',controlAgent);
    for(let i=0;i<plan.n;i++){
      const client={id:i,active:i<Math.round(plan.n*plan.activeFraction),state:structuredClone(initial),agent:new http.Agent({keepAlive:true,maxSockets:1})};
      const socket=new WebSocket(`ws://127.0.0.1:${start.port}`); client.socket=socket;
      socket.addEventListener('message',async event=>{
        try{
          const message=JSON.parse(event.data); if(!client.active)return;
          if(message.type==='state')installSnapshot(client,message.state,message.v);
          else if(message.type==='patch') {if(installPatch(client,message)==='gap') installSnapshot(client,await request(start.port,`/state?version=${message.v}`,client.agent),message.v);}
          else installSnapshot(client,await request(start.port,`/state?version=${message.v}`,client.agent),message.v);
          const elapsedNs=Number(process.hrtime.bigint()-BigInt(message.committedNs));
          if(!current||current.version!==message.v)throw new Error('Unexpected message version');
          current.observations.push({client:i,version:client.state.version,latencyNs:elapsedNs});
          if(current.observations.length===current.expected)current.resolve();
        }catch(e){if(current)current.reject(e);}
      });
      clients.push(client);
    }
    await Promise.all(clients.map(c=>c.socket.readyState===WebSocket.OPEN?Promise.resolve():new Promise((resolve,reject)=>{c.socket.addEventListener('open',resolve,{once:true});c.socket.addEventListener('error',reject,{once:true});})));
    const ready=await request(start.port,'/metrics',controlAgent); if(ready.peers!==plan.n)throw new Error('Peer count mismatch');
    fd=fs.openSync(path.join(runDir,'raw.jsonl'),'wx');
    const active=clients.filter(c=>c.active);
    const total=plan.warmupMutations+plan.measuredMutations;
    for(let m=0;m<total;m++){
      let resolve,reject; const barrier=new Promise((a,b)=>{resolve=a;reject=b;});
      current={version:m+2,expected:active.length,observations:[],resolve,reject};
      const timer=setTimeout(()=>reject(new Error('Convergence timeout')),15000);
      let ack;
      try {ack=await request(start.port,'/mutate',controlAgent,{index:m%12,title:`edit-${String(plan.seed).padStart(5,'0')}-${String(m).padStart(5,'0')}`});await barrier;}finally{clearTimeout(timer);}
      const metrics=await request(start.port,'/metrics',controlAgent);
      const checks=active.map(c=>({client:c.id,version:c.state.version,hash:digest(c.state)}));
      if(checks.some(c=>c.version!==ack.version||c.hash!==ack.hash))throw new Error('State divergence');
      const record={mutation:m,phase:m<plan.warmupMutations?'warmup':'measurement',...ack,metrics,observations:current.observations.sort((a,b)=>a.client-b.client),checks};
      fs.writeSync(fd,JSON.stringify(record)+'\n');
    }
    fs.closeSync(fd);fd=undefined;
    const manifest={...plan,status:'completed',startedAt,completedAt:new Date().toISOString(),sqliteVersion:start.sqliteVersion,rawSha256:createHash('sha256').update(fs.readFileSync(path.join(runDir,'raw.jsonl'))).digest('hex')};
    fs.writeFileSync(path.join(runDir,'manifest.json'),JSON.stringify(manifest,null,2));return manifest;
  }catch(e){fs.writeFileSync(path.join(runDir,'failure.json'),JSON.stringify({plan,status:'failed',error:String(e),workerErrors},null,2));throw e;}
  finally{if(fd!==undefined)fs.closeSync(fd);for(const c of clients){c.socket.close();c.agent.destroy();}controlAgent.destroy();if(worker.connected)worker.send('shutdown');await Promise.race([once(worker,'exit'),new Promise(resolve=>setTimeout(()=>{worker.kill();resolve();},2000).unref())]);}
}
for(let i=0;i<plans.length;i++){
  const p=plans[i]; console.log(`[${i+1}/${plans.length}] ${p.id} ${p.mode} N=${p.n} S=${p.sizeKiB}KiB q=${p.activeFraction} d=${p.originDelayMs} seed=${p.seed}`);
  await run(p);
}
fs.writeFileSync(path.join(out,'COMPLETE.json'),JSON.stringify({completedAt:new Date().toISOString(),runs:plans.length},null,2));
console.log(`Completed ${plans.length} trials; preserved in ${out}`);
