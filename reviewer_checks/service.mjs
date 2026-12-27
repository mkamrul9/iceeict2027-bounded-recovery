import fs from 'node:fs';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {createGzip,deflateRawSync,constants} from 'node:zlib';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {History,initialState,operation,applyOps,digest,bytes} from './model.mjs';

// Revision runs only. plan.deflate: undefined | 'takeover' | 'no-takeover'.
// plan.trace: path to a recorded board {state, ops}; replaces the synthetic workload.

const plan=JSON.parse(process.argv[2]);
const output=fs.createWriteStream(plan.tracePath,{flags:'wx'}), gzip=createGzip();gzip.pipe(output);
const record=x=>gzip.write(JSON.stringify(x)+'\n');
const db=new DatabaseSync(plan.databasePath);
db.exec('PRAGMA journal_mode=WAL; CREATE TABLE board (id INTEGER PRIMARY KEY,payload TEXT NOT NULL)');
const recorded=plan.trace?JSON.parse(fs.readFileSync(plan.trace,'utf8')):null;
const state=recorded?recorded.state:initialState(plan.seed), peers=new Set();let sequence=0, commitNs='0';
db.prepare('INSERT INTO board VALUES (1,?)').run(JSON.stringify(state));
const update=db.prepare('UPDATE board SET payload=? WHERE id=1');
const kind=plan.mode==='PULL_LOG'?'log':plan.mode.includes('FIELD')?'field':'row';
const history=new History(kind,plan.budget);
let stats={sent:0,received:0,bootstrap:0,patch:0,coverageReset:0,sizeReset:0,historyPeak:history.size(),maxBoardBytes:bytes(state),maxCommonPeerBytes:0};
const startCpu=process.cpuUsage();
record({type:'initial',state,plan});

function wire(peer,direction,b,phase='frame') {
  record({type:'wire',conn:peer.conn,direction,phase,bytes:b.length,base64:b.toString('base64')});
  stats[direction==='out'?'sent':'received']+=b.length;
}
function frame(payload,opcode=1,rsv1=0) {
  const b=Buffer.isBuffer(payload)?payload:Buffer.from(payload);let h;opcode|=rsv1;
  if(b.length<126)h=Buffer.from([0x80|opcode,b.length]);
  else if(b.length<=65535){h=Buffer.alloc(4);h[0]=0x80|opcode;h[1]=126;h.writeUInt16BE(b.length,2);}
  else {h=Buffer.alloc(10);h[0]=0x80|opcode;h[1]=127;h.writeBigUInt64BE(BigInt(b.length),2);}
  return Buffer.concat([h,b]);
}
// One sync-flushed raw-deflate block per message (RFC 7692, 7.2.1). With context
// takeover the previous 32 KiB of uncompressed output is the dictionary, which is
// the same window a long-lived compressor would hold.
function deflate(peer,text) {
  const input=Buffer.from(text),options={level:6,finishFlush:constants.Z_SYNC_FLUSH};
  if(plan.deflate==='takeover'&&peer.window.length)options.dictionary=peer.window;
  const output=deflateRawSync(input,options);
  if(plan.deflate==='takeover')peer.window=Buffer.concat([peer.window,input]).subarray(-32768);
  if(output.subarray(-4).toString('hex')!=='0000ffff')throw new Error('Missing sync flush');
  return output.subarray(0,-4);
}
function send(peer,m){const text=JSON.stringify(m),b=plan.deflate?frame(deflate(peer,text),1,0x40):frame(text);wire(peer,'out',b);peer.socket.write(b);}
function deliver(peer,result,bootstrap=false,req=null) {
  const m={type:'data',...result.message,committedNs:commitNs};if(req!==null)m.req=req;
  if(bootstrap)stats.bootstrap++;else if(result.reason==='patch')stats.patch++;else if(result.reason==='coverage')stats.coverageReset++;else stats.sizeReset++;
  record({type:'decision',conn:peer.conn,client:peer.id,base:peer.sentVersion,version:state.version,reason:bootstrap?'bootstrap':result.reason,historyBytes:history.size(),floor:history.floor});
  send(peer,m);peer.sentVersion=m.v;
}
function incoming(peer,m) {
  if(m.type==='hello') {
    peer.id=m.id;peer.active=false;peer.sentVersion=m.base;peer.ackVersion=m.base;
    record({type:'identity',conn:peer.conn,client:m.id,base:m.base});
    if(m.base===0)deliver(peer,{message:{kind:'snapshot',v:state.version,state},reason:'bootstrap'},true);
    else if(plan.mode==='BROADCAST_ROW')deliver(peer,history.response(m.base,state));
    send(peer,{type:'ready',v:state.version});return;
  }
  if(m.type==='interest'){peer.active=m.active;peer.sentVersion=m.base;send(peer,{type:'controlAck',seq:m.seq});return;}
  if(m.type==='pull'){deliver(peer,history.response(m.base,state),false,m.seq);return;}
  if(m.type==='ack'){peer.ackVersion=Math.max(peer.ackVersion,m.v);return;}
  throw new Error(`Unknown control ${m.type}`);
}
function parse(peer,chunk) {
  wire(peer,'in',chunk);peer.buffer=Buffer.concat([peer.buffer,chunk]);
  while(peer.buffer.length>=2) {
    const b=peer.buffer, opcode=b[0]&15,fin=!!(b[0]&128),masked=!!(b[1]&128);let n=b[1]&127,off=2;
    if(n===126){if(b.length<4)return;n=b.readUInt16BE(2);off=4;}
    else if(n===127){if(b.length<10)return;n=Number(b.readBigUInt64BE(2));off=10;}
    if(!masked)throw new Error('Unmasked client frame');
    if(b.length<off+4+n)return;const mask=b.subarray(off,off+4);off+=4;
    const payload=Buffer.from(b.subarray(off,off+n));for(let i=0;i<n;i++)payload[i]^=mask[i%4];
    peer.buffer=b.subarray(off+n);
    if(opcode===8){const reply=frame(payload,8);wire(peer,'out',reply);peer.socket.end(reply);return;}
    if(opcode===9){const reply=frame(payload,10);wire(peer,'out',reply);peer.socket.write(reply);continue;}
    if(opcode===10)continue;
    if(opcode===1){peer.fragments=[payload];}else if(opcode===0){peer.fragments.push(payload);}else throw new Error('Unsupported opcode');
    if(fin){incoming(peer,JSON.parse(Buffer.concat(peer.fragments).toString()));peer.fragments=[];}
  }
}
const server=http.createServer((req,res)=>{res.writeHead(404);res.end();});
server.on('upgrade',(req,socket,head)=>{
  const peer={conn:++sequence,socket,id:null,active:false,sentVersion:0,ackVersion:0,buffer:Buffer.alloc(0),fragments:[],window:Buffer.alloc(0)};peers.add(peer);socket.setNoDelay(true);
  const request=Buffer.from(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`+Array.from({length:req.rawHeaders.length/2},(_,i)=>`${req.rawHeaders[2*i]}: ${req.rawHeaders[2*i+1]}`).join('\r\n')+'\r\n\r\n');
  wire(peer,'in',request,'upgrade');
  const accept=createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  if(plan.deflate&&!/permessage-deflate/.test(req.headers['sec-websocket-extensions']||''))throw new Error('Client did not offer permessage-deflate');
  const extension=plan.deflate?`Sec-WebSocket-Extensions: permessage-deflate${plan.deflate==='no-takeover'?'; server_no_context_takeover':''}\r\n`:'';
  const reply=Buffer.from('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n'+extension+'\r\n');
  wire(peer,'out',reply,'upgrade');socket.write(reply);
  socket.on('data',b=>{try{parse(peer,b);}catch(e){process.send({error:String(e)});socket.destroy();}});
  socket.on('close',()=>peers.delete(peer));socket.on('error',()=>peers.delete(peer));if(head.length)parse(peer,head);
});
// Web clients refuse some ports (Fetch standard, "bad port"), for example 6000.
const refused=new Set([1719,1720,1723,2049,3659,4045,4190,5060,5061,6000,6566,6665,6666,6667,6668,6669,6679,6697,10080]);
server.on('listening',()=>{if(refused.has(server.address().port))server.close(()=>server.listen(0,'127.0.0.1'));else process.send({ready:true,port:server.address().port,sqlite:db.prepare('select sqlite_version() as v').get().v});});
server.listen(0,'127.0.0.1');
process.on('message',async request=>{
  try {
    if(request.type==='mutate') {
      const op=recorded?recorded.ops[request.round]:operation(request.round,plan.workload,plan.seed,state);applyOps(state,[op],state.version+1);
      db.exec('BEGIN IMMEDIATE');update.run(JSON.stringify(state));db.exec('COMMIT');commitNs=process.hrtime.bigint().toString();
      history.add(op,state.version);stats.historyPeak=Math.max(stats.historyPeak,history.size());stats.maxBoardBytes=Math.max(stats.maxBoardBytes,bytes(state));
      stats.maxCommonPeerBytes=Math.max(stats.maxCommonPeerBytes,bytes([...peers].map(p=>({id:p.id,active:p.active,sentVersion:p.sentVersion,ackVersion:p.ackVersion}))));
      const hash=digest(state);record({type:'commit',round:request.round,v:state.version,op,hash,committedNs:commitNs,history:history.encoded(),historyBytes:history.size()});
      for(const peer of peers) {
        if(peer.id===null)continue;
        if(plan.mode==='BROADCAST_ROW'||(plan.mode.startsWith('TARGET')&&peer.active)) {
          const result=peer.sentVersion===state.version-1?{message:{kind:'patch',base:peer.sentVersion,v:state.version,ops:[op]},reason:'patch'}:history.response(peer.sentVersion,state);
          deliver(peer,result);
        } else if(plan.mode.startsWith('PULL'))send(peer,{type:'hint',v:state.version});
      }
      process.send({seq:request.seq,v:state.version,hash,committedNs:commitNs});return;
    }
    if(request.type==='finish') {
      const cpu=process.cpuUsage(startCpu);stats.cpuMs=(cpu.user+cpu.system)/1000;
      record({type:'end',stats,stateHash:digest(state)});gzip.end();await once(output,'finish');
      process.send({seq:request.seq,stats});server.close();db.close();return;
    }
  }catch(e){process.send({seq:request.seq,error:String(e),stack:e.stack});}
});
