// Independent trace verifier: imports no model, server, runner, or policy helpers.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {gunzipSync,inflateRawSync,constants} from 'node:zlib';
import assert from 'node:assert/strict';
const root=path.dirname(fileURLToPath(import.meta.url));
const dir=path.resolve(root,process.argv[2]||'data/main');
const design=JSON.parse(fs.readFileSync(path.join(dir,'design.json')));
const sha=b=>createHash('sha256').update(b).digest('hex');
const sort=x=>Array.isArray(x)?x.map(sort):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,sort(x[k])])):x;
const hash=x=>sha(JSON.stringify(sort(x)));
function apply(s,ops,v){for(const op of ops){if(op.kind==='put')s.rows[op.id]=structuredClone(op.row);else if(op.kind==='del')delete s.rows[op.id];else{assert.ok(s.rows[op.id]);s.rows[op.id][op.field]=op.value;}}s.version=v;return s;}
for(const [name,h]of Object.entries(design.codeSha256)){const saved=path.join(dir,'source',name);assert.equal(sha(fs.readFileSync(fs.existsSync(saved)?saved:path.join(root,name))),h,`Source changed: ${name}`);}
let totalResponses=0,totalBytes=0,totalDemands=0;const summaries=[];
for(const plan of design.plans){
  const folder=path.join(dir,plan.id),r=JSON.parse(fs.readFileSync(path.join(folder,'result.json')));
  assert.equal(r.status,'completed');
  const zipped=fs.readFileSync(path.join(folder,'wire.jsonl.gz'));assert.equal(sha(zipped),r.rawSha256);
  const events=gunzipSync(zipped).toString().trim().split('\n').map(x=>JSON.parse(x));
  const initial=events[0].state,versions=new Map([[1,{state:structuredClone(initial),hash:hash(initial)}]]);
  let state=structuredClone(initial),sent=0,received=0,retention=0,lastFloor=1,commits=0,bootstrapBytes=0,frameBytes=0,controlBytes=0,handshakeBytes=0;
  const conn=new Map(),clientVersion=new Map(),buffers=new Map(),fragments=new Map(),windows=new Map(),validated=new Set();
  const responses={bootstrap:0,patch:0,coverage:0,size:0};let decision=null;
  function message(c,d,m){
    if(d==='in'){
      if(m.type==='hello'){conn.set(c,m.id);assert.equal(m.base,clientVersion.get(m.id)||0);}
      // A request can cross an already-sent response before that response is
      // installed at the client. The requested base may lag the sent frontier.
      if(m.type==='pull'){assert.ok(versions.has(m.base));assert.ok(m.base<=clientVersion.get(conn.get(c)),`${plan.id} conn=${c} client=${conn.get(c)} requested=${m.base} sent=${clientVersion.get(conn.get(c))}`);}
      return;
    }
    if(m.type!=='data')return;
    const id=conn.get(c);assert.ok(id!==undefined);assert.ok(versions.has(m.v));
    const prev=clientVersion.get(id)||0;assert.ok(m.v>=prev);
    const response={kind:m.kind,base:m.base,v:m.v,state:m.state,ops:m.ops},key=sha(JSON.stringify(response));
    if(m.kind==='patch'&&m.v>prev)assert.equal(m.base,prev);
    if(!validated.has(key)){
      const result=m.kind==='snapshot'?m.state:apply(structuredClone(versions.get(m.base).state),m.ops,m.v);
      assert.equal(hash(result),versions.get(m.v).hash,`${plan.id} invalid response ${m.v}`);validated.add(key);
    }
    clientVersion.set(id,m.v);totalResponses++;
  }
  function decode(c,d,chunk){
    const key=`${c}:${d}`;let buf=Buffer.concat([buffers.get(key)||Buffer.alloc(0),chunk]);
    while(buf.length>=2){
      let length=buf[1]&127,off=2;const masked=!!(buf[1]&128),opcode=buf[0]&15,fin=!!(buf[0]&128),packed=!!(buf[0]&64);
      if(length===126){if(buf.length<4)break;length=buf.readUInt16BE(2);off=4;}
      else if(length===127){if(buf.length<10)break;length=Number(buf.readBigUInt64BE(2));off=10;}
      assert.equal(masked,d==='in');if(buf.length<off+(masked?4:0)+length)break;
      const mask=masked?buf.subarray(off,off+4):null;if(masked)off+=4;
      let payload=Buffer.from(buf.subarray(off,off+length));if(masked)for(let i=0;i<length;i++)payload[i]^=mask[i%4];
      assert.equal(packed,!!plan.deflate&&d==='out'&&opcode===1);
      if(packed){const window=windows.get(key);payload=inflateRawSync(Buffer.concat([payload,Buffer.from([0,0,255,255])]),{finishFlush:constants.Z_SYNC_FLUSH,...(plan.deflate==='takeover'&&window?.length?{dictionary:window}:{})});if(plan.deflate==='takeover')windows.set(key,Buffer.concat([window||Buffer.alloc(0),payload]).subarray(-32768));}
      const frameLength=off+length;frameBytes+=frameLength;buf=buf.subarray(frameLength);
      if(opcode===8||opcode===9||opcode===10){controlBytes+=frameLength;continue;}
      if(opcode===1)fragments.set(key,[payload]);else{assert.equal(opcode,0);fragments.get(key).push(payload);}
      if(fin){const m=JSON.parse(Buffer.concat(fragments.get(key)).toString());if(d==='out'&&m.type==='data'&&decision?.reason==='bootstrap')bootstrapBytes+=frameLength;else if(m.type!=='data'&&m.type!=='hint')controlBytes+=frameLength;message(c,d,m);fragments.delete(key);}
    }buffers.set(key,buf);
  }
  for(const e of events){
    if(e.type==='commit'){
      assert.equal(e.v,state.version+1);apply(state,[e.op],e.v);assert.equal(hash(state),e.hash);
      versions.set(e.v,{state:structuredClone(state),hash:e.hash});
      assert.equal(Buffer.byteLength(JSON.stringify(e.history)),e.historyBytes);assert.ok(e.historyBytes<=plan.budget);assert.ok(e.history.floor>=lastFloor);lastFloor=e.history.floor;
      for(const item of e.history.items)assert.ok(item.v<=e.v);
      retention=Math.max(retention,e.historyBytes);commits++;
    }else if(e.type==='decision'){
      decision=e;responses[e.reason]++;if(e.reason==='coverage')assert.ok(e.base<e.floor||e.base>e.version);assert.ok(e.historyBytes<=plan.budget);
    }else if(e.type==='wire'){
      const b=Buffer.from(e.base64,'base64');assert.equal(b.length,e.bytes);if(e.direction==='out')sent+=b.length;else received+=b.length;
      if(e.phase==='upgrade'){assert.ok(b.toString().endsWith('\r\n\r\n'));handshakeBytes+=b.length;}else decode(e.conn,e.direction,b);
    }else if(e.type==='end')assert.equal(e.stateHash,hash(state));
  }
  for(const b of buffers.values())assert.equal(b.length,0);
  assert.equal(commits,plan.updates);assert.equal(sent,r.stats.sent);assert.equal(received,r.stats.received);assert.equal(retention,r.stats.historyPeak);
  assert.equal(responses.bootstrap,r.stats.bootstrap);assert.equal(responses.patch,r.stats.patch);assert.equal(responses.coverage,r.stats.coverageReset);assert.equal(responses.size,r.stats.sizeReset);
  for(const check of r.checks){assert.equal(check.hash,versions.get(check.v).hash);assert.equal(check.v,check.round+2);}
  for(const commit of r.commits){
    const count=Math.round(plan.n*plan.q),offset=plan.rotate?(Math.floor(commit.round/8)*count)%plan.n:0;
    const ids=Array.from({length:plan.n},(_,i)=>i).filter(id=>(id-offset+plan.n)%plan.n<count&&commit.round%plan.gap===plan.gap-1);
    assert.deepEqual(commit.required,ids);
    for(const id of ids){const observation=r.clients[id].installs.find(x=>x.v>=commit.v&&BigInt(x.ns)>=BigInt(commit.committedNs));assert.ok(observation);const expected=Number(BigInt(observation.ns)-BigInt(commit.committedNs))/1e6;const stored=r.latencies.find(x=>x.round===commit.round&&x.client===id);assert.equal(stored.ms,expected);totalDemands++;}
  }
  assert.equal(sent+received,frameBytes+handshakeBytes);totalBytes+=sent+received;
  summaries.push({id:plan.id,name:plan.name,mode:plan.mode,seed:plan.seed,sessionBytes:sent+received,bootstrapBytes,postBootstrapBytes:sent+received-bootstrapBytes,handshakeBytes,controlBytes,retention,demands:r.latencies.length});
}
assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'COMPLETE.json'))).runs,design.plans.length);
const report={verified:true,trials:design.plans.length,responses:totalResponses,requiredInstallations:totalDemands,applicationSessionBytes:totalBytes,sourceHashes:design.codeSha256,summaries};
fs.writeFileSync(path.join(dir,'verification.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({...report,summaries:undefined,sourceHashes:undefined},null,2));
