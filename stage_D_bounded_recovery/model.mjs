import { createHash } from 'node:crypto';

export const bytes = x => Buffer.byteLength(JSON.stringify(x));
export function canonical(x) {
  if (Array.isArray(x)) return x.map(canonical);
  if (x && typeof x === 'object') return Object.fromEntries(Object.keys(x).sort().map(k => [k, canonical(x[k])]));
  return x;
}
export const digest = x => createHash('sha256').update(JSON.stringify(canonical(x))).digest('hex');
function text(seed, length) {
  let s = ''; for (let i = 0; s.length < length; i++) s += createHash('sha256').update(`${seed}:${i}`).digest('hex');
  return s.slice(0, length);
}
export function initialState(seed, descriptionBytes = 768) {
  return {version: 1, rows: Object.fromEntries(Array.from({length:24}, (_, i) => {
    const id = `task-${String(i).padStart(3,'0')}`;
    return [id, {title:`Task ${i}`, column:i%3, done:false, description:text(`${seed}:${i}`, descriptionBytes)}];
  }))};
}
export function operation(round, workload, seed, state) {
  const ids = Object.keys(state.rows).sort();
  const id = ids[(round * 7 + seed) % ids.length];
  if (workload === 'repeat') return {kind:'set', id:'task-000', field:'title', value:`Revision ${round} seed ${seed}`};
  if (workload === 'fields') return {kind:'set', id:ids[round % ids.length], field:['title','column','done'][Math.floor(round/24)%3], value:Math.floor(round/24)%3===0 ? `Edit ${round}` : Math.floor(round/24)%3===1 ? round%3 : !!(round%2)};
  const k = round % (workload === 'churn' ? 4 : 8);
  if (k === 0) return {kind:'put',id:`new-${seed}-${round}`,row:{title:`Created ${round}`,column:0,done:false,description:text(`${seed}:new:${round}`,768)}};
  if (k === 1) return {kind:'set',id,field:'column',value:(round+1)%3};
  if (k === 2 && ids.length > 12) return {kind:'del',id:ids.find(x => x !== 'task-000')};
  if (k === 3) return {kind:'set',id,field:'description',value:text(`${seed}:description:${round}`,768)};
  if (k === 4) return {kind:'set',id,field:'done',value:!!(round%2)};
  return {kind:'set',id,field:'title',value:`Task update ${round}, run ${seed}`};
}
export function applyOps(state, ops, version) {
  for (const op of ops) {
    if (op.kind === 'put') state.rows[op.id] = structuredClone(op.row);
    else if (op.kind === 'del') delete state.rows[op.id];
    else { if (!state.rows[op.id]) throw new Error(`Missing row ${op.id}`); state.rows[op.id][op.field] = op.value; }
  }
  state.version = version; return state;
}

// Budget is the encoded retained reconciliation state, excluding the common
// authoritative board and common per-connection state. It is NOT process RSS.
export class History {
  constructor(kind, budget) { this.kind=kind; this.budget=budget; this.floor=1; this.items=[]; }
  encoded() { return {floor:this.floor,items:this.items}; }
  size() { return bytes(this.encoded()); }
  add(op, v) {
    if (this.kind === 'log') this.items.push({v,op:structuredClone(op)});
    else if (this.kind === 'row') {
      this.items=this.items.filter(x=>x.id!==op.id);
      this.items.push({id:op.id,v,kind:op.kind==='del'?'del':'put'});
    } else {
      if (op.kind==='put' || op.kind==='del') this.items=this.items.filter(x=>x.id!==op.id);
      else this.items=this.items.filter(x=>!(x.id===op.id && x.field===op.field));
      this.items.push({id:op.id,field:op.kind==='set'?op.field:'*',kind:op.kind,v});
    }
    this.items.sort((a,b)=>a.v-b.v);
    while(this.size()>this.budget && this.items.length) this.floor=Math.max(this.floor,this.items.shift().v);
    if(this.size()>this.budget) throw new Error('Budget smaller than history envelope');
  }
  response(base, state) {
    const snapshot={kind:'snapshot',v:state.version,state};
    if (base < this.floor || base > state.version) return {message:snapshot,reason:'coverage'};
    let ops=[];
    const changes=this.items.filter(x=>x.v>base);
    if(this.kind==='log') {
      // Keep the latest field value; whole-row lifecycle actions dominate prior edits.
      const rows=new Map();
      for(const {op} of changes) {
        if(op.kind!=='set') rows.set(op.id,{whole:structuredClone(op),fields:new Map()});
        else {
          if(!rows.has(op.id))rows.set(op.id,{whole:null,fields:new Map()});
          const x=rows.get(op.id);
          if(x.whole?.kind==='put')x.whole.row[op.field]=op.value;
          else x.fields.set(op.field,structuredClone(op));
        }
      }
      for(const x of rows.values()) { if(x.whole)ops.push(x.whole); ops.push(...x.fields.values()); }
    } else if(this.kind==='row') {
      ops=changes.map(x=>state.rows[x.id]?{kind:'put',id:x.id,row:state.rows[x.id]}:{kind:'del',id:x.id});
    } else {
      const whole=new Set(changes.filter(x=>x.field==='*').map(x=>x.id));
      for(const id of whole) ops.push(state.rows[id]?{kind:'put',id,row:state.rows[id]}:{kind:'del',id});
      for(const x of changes)if(x.field!=='*'&&!whole.has(x.id))ops.push({kind:'set',id:x.id,field:x.field,value:state.rows[x.id][x.field]});
    }
    const patch={kind:'patch',base,v:state.version,ops};
    return bytes(patch)<bytes(snapshot)?{message:patch,reason:'patch'}:{message:snapshot,reason:'size'};
  }
}

export function requirements(plan, round, client) {
  const count=Math.round(plan.n*plan.q);
  const offset=plan.rotate ? (Math.floor(round/8)*count)%plan.n : 0;
  const member=(client-offset+plan.n)%plan.n<count;
  const due=round%plan.gap===plan.gap-1;
  const connected=!(plan.reconnect && client<count && round%plan.gap<plan.gap-1);
  return {required:member&&due,connected};
}

export const modes=['BROADCAST_ROW','TARGET_ROW','PULL_LOG','PULL_ROW','PULL_FIELD','TARGET_FIELD'];
export const scenarios=[
  {name:'all-active',workload:'mixed',q:1,gap:1,budget:2048},
  {name:'sparse-stable',workload:'mixed',q:.25,gap:1,budget:2048},
  {name:'rotating-interest',workload:'mixed',q:.25,gap:1,budget:2048,rotate:true},
  {name:'repeat-gap8',workload:'repeat',q:.25,gap:8,budget:512},
  {name:'repeat-reconnect24',workload:'repeat',q:.25,gap:24,budget:512,reconnect:true},
  {name:'mixed-gap8-small',workload:'mixed',q:.25,gap:8,budget:512},
  {name:'mixed-reconnect24',workload:'mixed',q:.25,gap:24,budget:2048,reconnect:true},
  {name:'churn-reconnect24',workload:'churn',q:.25,gap:24,budget:2048,reconnect:true},
  {name:'fields-gap8-small',workload:'fields',q:.25,gap:8,budget:512},
  {name:'fields-gap8-large',workload:'fields',q:.25,gap:8,budget:2048},
  {name:'offered-50',workload:'mixed',q:1,gap:1,budget:2048,offeredHz:50},
  {name:'offered-200',workload:'mixed',q:1,gap:1,budget:2048,offeredHz:200}
];
