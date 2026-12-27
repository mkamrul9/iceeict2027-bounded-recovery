import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import diagnosticsChannel from 'node:diagnostics_channel';
import {setTimeout as delay} from 'node:timers/promises';
import {modes,scenarios,requirements,applyOps,digest} from './model.mjs';

const root=path.dirname(fileURLToPath(import.meta.url));
const smoke=process.argv.includes('--smoke');
const probe=process.argv.includes('--budget-probe');
// Revision groups: --revision synthetic|trace [--deflate takeover|no-takeover]
const option=n=>{const i=process.argv.indexOf(n);return i>=0?process.argv[i+1]:undefined;};
const revision=option('--revision'),deflate=option('--deflate');
const budgets=[384,512,2048];
const correctedLoad=process.argv.includes('--corrected-load');
const arg=process.argv.indexOf('--out');
const out=path.resolve(root,arg>=0?process.argv[arg+1]:`data/${smoke?'smoke':'main'}`);
if(fs.existsSync(out))throw new Error(`Will not overwrite ${out}`);fs.mkdirSync(out,{recursive:true});
const codeFiles=['model.mjs','model.test.mjs','service.mjs','run.mjs','verify.mjs','REVISION_DESIGN.md'];
fs.mkdirSync(path.join(out,'source'));for(const name of codeFiles)fs.copyFileSync(path.join(root,name),path.join(out,'source',name));
const sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
let plans=[];
const selected=revision?budgets.map(budget=>({name:`${revision==='trace'?'trace':'fields'}-gap8-${budget}`,workload:revision==='trace'?'recorded':'fields',q:.25,gap:8,budget})):probe?[{name:'fields-gap8-boundary',workload:'fields',q:.25,gap:8,budget:384}]:correctedLoad?scenarios.filter(s=>s.offeredHz):smoke?scenarios.filter(s=>['all-active','mixed-reconnect24','fields-gap8-small','offered-200'].includes(s.name)):scenarios;
const traces=revision==='trace'?JSON.parse(fs.readFileSync(path.join(root,'traces/index.json'))):null;
for(const seed of traces?traces.map((_,i)=>i+1):smoke?[11]:[11,22,33,44,55]) for(const scenario of selected) for(const mode of modes)
  plans.push({...scenario,mode,seed,...(deflate?{deflate}:{}),...(traces?{trace:path.join(root,'traces',traces[seed-1].file),traceName:traces[seed-1].name}:{}),n:24,updates:smoke?48:96,deadlineMs:100});
let random=20261025;for(let i=plans.length-1;i>0;i--){random=(Math.imul(random,1664525)+1013904223)>>>0;const j=random%(i+1);[plans[i],plans[j]]=[plans[j],plans[i]];}
plans=plans.map((p,i)=>({...p,id:`run-${String(i).padStart(3,'0')}`}));
fs.writeFileSync(path.join(out,'design.json'),JSON.stringify({createdAt:new Date().toISOString(),plans,codeSha256:Object.fromEntries(codeFiles.map(p=>[p,sha(path.join(root,p))])),environment:{node:process.version,os:os.release(),cpu:os.cpus()[0].model,logicalCPUs:os.cpus().length,memoryGiB:os.totalmem()/1024**3},scope:'Full application sessions over WebSocket; excludes TCP/IP/TLS and instrumentation IPC; all processes on one physical host.'},null,2));

let networkCause='';
for(const name of ['undici:client:connectError','undici:request:error'])diagnosticsChannel.subscribe(name,m=>{networkCause=`${name} ${m.error?.code||''} ${m.error?.message||m.error}`;});

async function run(plan) {
  const dir=path.join(out,plan.id);fs.mkdirSync(dir);
  const child=fork(path.join(root,'service.mjs'),[JSON.stringify({...plan,tracePath:path.join(dir,'wire.jsonl.gz'),databasePath:path.join(dir,'origin.sqlite')})],{stdio:['ignore','ignore','pipe','ipc'],execArgv:['--disable-warning=ExperimentalWarning']});
  const clients=[];let error=null,seq=0,stderr='',port,readyResolve,readyReject;
  const pending=new Map();const start=new Promise((r,j)=>{readyResolve=r;readyReject=j;});
  child.stderr.on('data',b=>stderr+=b);
  child.on('message',m=>{if(m.ready){port=m.port;readyResolve(m);}else if(m.error){error=new Error(m.error);if(pending.has(m.seq))pending.get(m.seq).reject(error);else readyReject(error);}else if(pending.has(m.seq)){pending.get(m.seq).resolve(m);pending.delete(m.seq);}});
  child.on('exit',(code)=>{if(code!==0){error=new Error(`Service exit ${code}: ${stderr}`);readyReject(error);}});
  const rpc=m=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});child.send({...m,seq:id});});
  async function until(predicate) {const deadline=Date.now()+20000;while(!predicate()){if(error)throw error;if(Date.now()>deadline)throw new Error('Barrier timeout');await delay(1);}}
  async function connect(c) {
    const started=process.hrtime.bigint();c.connected=true;c.ready=false;c.inflight=false;c.wanted=0;
    c.socket=new WebSocket(`ws://127.0.0.1:${port}/sync`);
    c.socket.addEventListener('error',()=>{error=new Error(`WebSocket error on port ${port}: ${networkCause||'no cause reported'}`);});
    c.socket.addEventListener('open',()=>c.socket.send(JSON.stringify({type:'hello',id:c.id,base:c.state?.version||0})));
    c.socket.addEventListener('message',e=>{
      try {
        const m=JSON.parse(e.data);
        if(m.type==='ready'){c.ready=true;return;}
        if(m.type==='controlAck'){c.controlAck=m.seq;return;}
        if(m.type==='hint'){c.seen=Math.max(c.seen,m.v);if(c.required){c.wanted=Math.max(c.wanted,m.v);pull(c);}return;}
        if(m.type==='data') {
          if(!c.state||m.v>=c.state.version){
            if(m.kind==='snapshot')c.state=structuredClone(m.state);
            else if(m.v>c.state.version){if(m.base!==c.state.version)throw new Error(`Patch gap ${m.base}/${c.state.version}`);applyOps(c.state,m.ops,m.v);}
          }
          const ns=process.hrtime.bigint().toString();c.installs.push({v:c.state.version,ns});c.seen=Math.max(c.seen,m.v);
          c.socket.send(JSON.stringify({type:'ack',v:c.state.version}));
          if(m.req!==undefined){c.inflight=false;pull(c);}return;
        }
        throw new Error('Unknown server message');
      }catch(e){error=e;}
    });
    await until(()=>c.ready);
    c.connections.push({startNs:started.toString(),readyNs:process.hrtime.bigint().toString(),base:c.state?.version||0});
  }
  function pull(c){if(c.required&&!c.inflight&&c.state.version<c.wanted){c.inflight=true;c.socket.send(JSON.stringify({type:'pull',base:c.state.version,seq:++c.seq}));}}
  async function close(c){if(!c.connected)return;c.connected=false;c.ready=false;const socket=c.socket;socket.close();await until(()=>socket.readyState===WebSocket.CLOSED);}
  async function interest(c,active){c.interest=active;const id=++c.seq;c.socket.send(JSON.stringify({type:'interest',active,base:c.state.version,seq:id}));await until(()=>c.controlAck===id);}
  const commits=[],checks=[];const startedAt=new Date().toISOString();
  try {
    const ready=await start;
    for(let id=0;id<plan.n;id++){const c={id,state:null,required:false,interest:false,seq:0,controlAck:0,seen:0,installs:[],connections:[]};clients.push(c);await connect(c);}
    let offeredStart;
    for(let round=0;round<plan.updates;round++) {
      for(const c of clients) {
        const need=requirements(plan,round,c.id);c.required=need.required;
        if(!need.connected)await close(c);
        else {
          if(!c.connected){await connect(c);c.interest=false;}
          if(plan.mode.startsWith('TARGET')&&c.interest!==need.required)await interest(c,need.required);
        }
      }
      let scheduleLagMs=0;
      if(plan.offeredHz && offeredStart===undefined)offeredStart=process.hrtime.bigint();
      if(plan.offeredHz){const target=offeredStart+BigInt(Math.round(round*1e9/plan.offeredHz));const wait=Number(target-process.hrtime.bigint())/1e6;if(wait>0)await delay(wait);scheduleLagMs=Number(process.hrtime.bigint()-target)/1e6;}
      const result=await rpc({type:'mutate',round});commits.push({round,...result,scheduleLagMs,required:clients.filter(c=>c.required).map(c=>c.id)});
      if(!plan.offeredHz) {
        await until(()=>clients.every(c=>!c.connected || (c.required ? c.state.version>=result.v : plan.mode==='BROADCAST_ROW'||plan.mode.startsWith('PULL') ? c.seen>=result.v : true)));
        for(const c of clients.filter(c=>c.required)){const hash=digest(c.state);if(hash!==result.hash)throw new Error('State mismatch');checks.push({round,client:c.id,v:c.state.version,hash});}
      }
    }
    await until(()=>clients.filter(c=>c.required).every(c=>c.state.version===commits.at(-1).v));
    for(const c of clients.filter(c=>c.required)){if(digest(c.state)!==commits.at(-1).hash)throw new Error('Final state mismatch');}
    await until(()=>clients.every(c=>!c.inflight));
    for(const c of clients)await close(c);
    const finished=await rpc({type:'finish'});
    const latencies=[],reconnectLatencies=[];
    for(const commit of commits)for(const id of commit.required){const found=clients[id].installs.find(x=>x.v>=commit.v && BigInt(x.ns)>=BigInt(commit.committedNs));if(!found)throw new Error('Missing required installation');latencies.push({round:commit.round,client:id,v:commit.v,ms:Number(BigInt(found.ns)-BigInt(commit.committedNs))/1e6});}
    for(const c of clients)for(const conn of c.connections.slice(1)){const commit=commits.find(x=>BigInt(x.committedNs)>=BigInt(conn.startNs)&&x.required.includes(c.id));if(commit){const installed=c.installs.find(x=>x.v>=commit.v&&BigInt(x.ns)>=BigInt(conn.startNs));reconnectLatencies.push(Number(BigInt(installed.ns)-BigInt(conn.startNs))/1e6);}}
    const result={...plan,status:'completed',startedAt,completedAt:new Date().toISOString(),sqlite:ready.sqlite,stats:finished.stats,commits,checks,clients:clients.map(c=>({id:c.id,installs:c.installs,connections:c.connections})),latencies,reconnectLatencies,rawSha256:sha(path.join(dir,'wire.jsonl.gz'))};
    fs.writeFileSync(path.join(dir,'result.json'),JSON.stringify(result));
  }catch(e){fs.writeFileSync(path.join(dir,'failure.json'),JSON.stringify({plan,error:String(e),stack:e.stack,stderr},null,2));throw e;}
  finally {for(const c of clients)if(c.socket?.readyState===WebSocket.OPEN)c.socket.close();if(child.connected)child.disconnect();setTimeout(()=>child.kill(),500).unref();}
}
for(let i=0;i<plans.length;i++){console.log(`[${i+1}/${plans.length}] ${plans[i].id} ${plans[i].name} ${plans[i].mode} seed=${plans[i].seed}`);await run(plans[i]);}
fs.writeFileSync(path.join(out,'COMPLETE.json'),JSON.stringify({runs:plans.length,finishedAt:new Date().toISOString()},null,2));
console.log(`COMPLETE ${plans.length}`);
