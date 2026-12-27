"""Create an isolated extension; never edit the frozen first-study implementation."""
from pathlib import Path
import shutil
R=Path(__file__).resolve().parent
OUT=R/'adaptive'
assert not OUT.exists(), 'Do not overwrite an existing adaptive implementation.'
def replace(text,old,new):
    assert text.count(old)==1,old[:100]
    return text.replace(old,new)
p=(R/'protocol.mjs').read_text()
p=replace(p,'export function createBoard(sizeKiB, seed) {','export function createBoard(sizeKiB, seed, deltaFraction = .01) {')
p=replace(p,"  board.padding = 'x'.repeat", "  board.blob = 'b'.repeat(Math.floor(sizeKiB * 1024 * deltaFraction));\n  board.padding = 'x'.repeat")
p+='''\nexport function installBlob(client, patch) {
  if (patch.v <= client.state.version) return 'ignored';
  if (patch.v !== client.state.version + 1) return 'gap';
  client.state.blob = patch.blob; client.state.version = patch.v;
  return 'installed';
}\n'''
s=(R/'service.mjs').read_text()
s=replace(s,"import { createBoard, VersionedSnapshotCache, digest } from './protocol.mjs';","import { createBoard, VersionedSnapshotCache, digest } from './protocol.mjs';\nimport { chooseTransport, payloadRegretBound } from './adaptive_policy.mjs';")
s=replace(s,'createBoard(config.sizeKiB, config.seed)','createBoard(config.sizeKiB, config.seed, config.deltaFraction)')
s=replace(s,"new VersionedSnapshotCache(config.mode === 'PULL_SINGLEFLIGHT')","new VersionedSnapshotCache(true)")
s=replace(s,"config.mode === 'PULL_CACHE' || config.mode === 'PULL_SINGLEFLIGHT'","config.mode !== 'PULL_VERSIONED'")
s=replace(s,"state = { ...state, tasks: state.tasks.map((t, i) => i === change.index ? { ...t, title: change.title } : t), version: state.version + 1 };","state = { ...state, version: state.version + 1, blob: String.fromCharCode(65 + change.round % 26).repeat(state.blob.length) };")
start=s.index("      if (config.mode === 'FULL_PUSH') broadcast")
end=s.index("\n    }",start)
s=s[:start]+'''      const deltaMessage = { type: 'blob', ...common, blob: state.blob };
      const hintMessage = { type: 'changed', ...common };
      const snapshotBytes = Buffer.byteLength(JSON.stringify(state));
      const deltaBytes = Buffer.byteLength(JSON.stringify(deltaMessage));
      const hintBytes = Buffer.byteLength(JSON.stringify(hintMessage));
      const actualActive = Math.round(config.n * config.activeFraction);
      const estimatedActive = config.mode === 'ADAPTIVE_NOISY'
        ? Math.max(0, Math.min(config.n, actualActive + (change.round % 2 ? 20 : -20))) : actualActive;
      const decision = chooseTransport({ n: config.n, estimatedActive, snapshotBytes, deltaBytes, hintBytes });
      const actualDeltaCost = config.n * deltaBytes;
      const actualPullCost = config.n * hintBytes + actualActive * snapshotBytes;
      const choice = config.mode === 'DELTA_PUSH' ? 'delta' : config.mode === 'PULL_SINGLEFLIGHT' ? 'pull' : decision.choice;
      broadcast(choice === 'delta' ? deltaMessage : hintMessage);
      return json(res, { version: state.version, hash: digest(state), stateBytes: snapshotBytes, committedNs,
        choice, estimatedActive, actualActive, deltaBytes, hintBytes, actualDeltaCost, actualPullCost,
        oracleBytes: Math.min(actualDeltaCost, actualPullCost),
        regretBoundBytes: payloadRegretBound(snapshotBytes, estimatedActive, actualActive) });'''+s[end:]
t=(R/'run_experiments.mjs').read_text()
t=replace(t,"digest, installSnapshot, installPatch","digest, installSnapshot, installBlob")
start=t.index('const modes = ');end=t.index('const hashFile = ',start)
t=t[:start]+'''const modes = ['DELTA_PUSH', 'PULL_SINGLEFLIGHT', 'ADAPTIVE_EXACT', 'ADAPTIVE_NOISY'];
const plans=[]; let index=0;
for(const seed of (smoke?[1001]:[1001,1002,1003,1004,1005]))
 for(const q of (smoke?[.1,1]:[.1,.5,1]))
  for(const fraction of (smoke?[.25]:[.01,.25,.9]))
   for(const mode of modes)plans.push({id:`run-${String(index++).padStart(3,'0')}`,group:'adaptive',mode,n:100,sizeKiB:50,activeFraction:q,deltaFraction:fraction,originDelayMs:5,seed,warmupMutations:smoke?2:10,measuredMutations:smoke?5:80});
let randomState=20261018;
function random(){randomState=(Math.imul(randomState,1664525)+1013904223)>>>0;return randomState/4294967296;}
for(let i=plans.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[plans[i],plans[j]]=[plans[j],plans[i]];}
'''+t[end:]
t=replace(t,"['protocol.mjs','service.mjs','run_experiments.mjs']","['protocol.mjs','service.mjs','run_experiments.mjs','adaptive_policy.mjs']")
t=replace(t,"else if(message.type==='patch') {if(installPatch(client,message)==='gap')", "else if(message.type==='blob') {if(installBlob(client,message)==='gap')")
t=replace(t,"{index:m%12,title:","{round:m,index:m%12,title:")
t=replace(t,"d=${p.originDelayMs} seed=${p.seed}","rho=${p.deltaFraction} d=${p.originDelayMs} seed=${p.seed}")
OUT.mkdir()
(OUT/'protocol.mjs').write_text(p)
(OUT/'service.mjs').write_text(s)
(OUT/'run_experiments.mjs').write_text(t)
shutil.copy2(R/'adaptive_policy.mjs',OUT/'adaptive_policy.mjs')
print('Created isolated adaptive extension; original frozen sources untouched.')
