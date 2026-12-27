import test from 'node:test';
import assert from 'node:assert/strict';
import {History, initialState, operation, applyOps, digest, bytes} from './model.mjs';

test('Every retained base reconstructs mixed, repeated and lifecycle state under byte limits',()=>{
  for(const workload of ['mixed','repeat','churn','fields']) for(const budget of [96,256,512,2048,8192]) for(const kind of ['log','row','field']) {
    const state=initialState(9), versions=[null,structuredClone(state)], h=new History(kind,budget);
    for(let r=0;r<100;r++) {
      const op=operation(r,workload,9,state); applyOps(state,[op],r+2);h.add(op,state.version);versions.push(structuredClone(state));
      assert.ok(h.size()<=budget);
      for(let base=1;base<=state.version;base++) {
        const {message:m}=h.response(base,state);
        let copy=structuredClone(versions[base]);
        if(m.kind==='snapshot')copy=structuredClone(m.state);else applyOps(copy,m.ops,m.v);
        assert.equal(digest(copy),digest(state),`${kind} ${workload} ${budget} ${r} ${base}`);
        if(base<h.floor)assert.equal(m.kind,'snapshot');
      }
    }
  }
});
test('Deletion and recreation of the same identifier preserve replacement semantics',()=>{
  for(const kind of ['log','row','field']) {
    const s=initialState(3), old=structuredClone(s), h=new History(kind,4096);
    const ops=[{kind:'set',id:'task-000',field:'title',value:'old edit'},{kind:'del',id:'task-000'},
      {kind:'put',id:'task-000',row:{title:'new',column:2,done:false,description:'replacement'}},
      {kind:'set',id:'task-000',field:'done',value:true}];
    ops.forEach((op,i)=>{applyOps(s,[op],i+2);h.add(op,i+2);});
    const m=h.response(1,s).message;applyOps(old,m.ops,m.v);assert.equal(digest(old),digest(s));
  }
});
test('Same retained-byte allowance can make field indexing reset sooner than row indexing',()=>{
  const s=initialState(1), row=new History('row',512), field=new History('field',512);
  for(let i=0;i<24;i++){const op={kind:'set',id:`task-${String(i%6).padStart(3,'0')}`,field:['title','done','column','description'][Math.floor(i/6)],value:i};applyOps(s,[op],i+2);row.add(op,i+2);field.add(op,i+2);}
  assert.equal(row.floor,1);assert.ok(field.floor>1);
  assert.ok(bytes(row.encoded())<=512 && bytes(field.encoded())<=512);
});
