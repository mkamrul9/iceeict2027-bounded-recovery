// Smallest encoded budget that still covers a returning client (no sockets).
// Uses the unmodified History class from model.mjs.
import fs from 'node:fs';
import {History,bytes,applyOps,initialState} from './model.mjs';
const names=['title','column','done','owner','due','label'];
const extra=i=>({owner:`user-${i%8}`,due:`2027-01-${String(i%28+1).padStart(2,'0')}`,label:['bug','task','story'][i%3]});
function board(n){
  const base=initialState(11).rows,src=Object.values(base);
  return {version:1,rows:Object.fromEntries(Array.from({length:n},(_,i)=>[`task-${String(i).padStart(3,'0')}`,{...structuredClone(src[i%24]),title:`Task ${i}`,...extra(i)}]))};
}
const value=(f,v)=>f==='title'?`Edit ${v}`:f==='column'?v%3:f==='done'?!!(v%2):extra(v)[f];
const out=[];
for(const rows of [24,96,384]) for(const fields of [1,3,6]) {
  const state=board(rows),h={R:new History('row',Infinity),F:new History('field',Infinity),L:new History('log',Infinity)},touched=rows/3;
  let v=1;
  for(let f=0;f<fields;f++)for(let i=0;i<touched;i++){
    const op={kind:'set',id:`task-${String(i).padStart(3,'0')}`,field:names[f],value:value(names[f],v)};
    v++;applyOps(state,[op],v);for(const x of Object.values(h))x.add(op,v);
  }
  const need=Object.fromEntries(Object.entries(h).map(([k,x])=>[k,x.size()]));
  // Confirm the threshold with the real eviction code: K covers, K-1 does not.
  for(const [k,kind] of [['R','row'],['F','field']])for(const [d,ok] of [[0,true],[-1,false]]){
    const x=new History(kind,need[k]+d);let w=1;
    for(let f=0;f<fields;f++)for(let i=0;i<touched;i++){w++;x.add({kind:'set',id:`task-${String(i).padStart(3,'0')}`,field:names[f],value:value(names[f],w-1)},w);}
    if((x.floor<=1)!==ok)throw new Error(`Threshold check failed ${rows}/${fields}/${k}/${d}`);
  }
  const size=k=>bytes(h[k].response(1,state).message);
  out.push({rows,fields,changedRows:touched,changedFields:touched*fields,K_R:need.R,K_F:need.F,K_L:need.L,ratio:need.F/need.R,S:bytes({kind:'snapshot',v:state.version,state}),P_R:size('R'),P_F:size('F')});
}
fs.writeFileSync('crossover.json',JSON.stringify(out,null,2));console.table(out);
