// Independent numerical audit; no implementation or Python analysis imports.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url));
const rows=fs.readFileSync(path.join(root,'analysis/trial_summary.csv'),'utf8').trim().split(/\r?\n/);
const fields=rows.shift().split(',');
const trials=rows.map(l=>Object.fromEntries(l.split(',').map((v,i)=>[fields[i],v])));
const mean=v=>v.reduce((a,b)=>a+b,0)/v.length;
const close=(a,b,label)=>assert.ok(Math.abs(a-b)<1e-8,`${label}: ${a} != ${b}`);
const metrics=['latency_mean_ms','latency_p95_ms','origin_reads_per_mutation','application_bytes_per_mutation','websocket_payload_bytes_per_mutation','coalesced_per_mutation'];
let checked=0;
for(const t of trials){
 const raw=fs.readFileSync(path.join(root,'data/main',t.id,'raw.jsonl'),'utf8').trim().split('\n').map(JSON.parse).filter(x=>x.phase==='measurement');
 const latency=raw.flatMap(x=>x.observations.map(o=>o.latencyNs/1e6)).sort((a,b)=>a-b);
 const values={latency_mean_ms:mean(latency),latency_p95_ms:latency[Math.ceil(.95*latency.length)-1],origin_reads_per_mutation:mean(raw.map(x=>x.metrics.originReads)),application_bytes_per_mutation:mean(raw.map(x=>x.metrics.wsPayloadBytes+x.metrics.httpResponseBodyBytes)),websocket_payload_bytes_per_mutation:mean(raw.map(x=>x.metrics.wsPayloadBytes)),coalesced_per_mutation:mean(raw.map(x=>x.metrics.coalesced))};
 for(const m of metrics){close(values[m],Number(t[m]),`${t.id}/${m}`);checked++;}
}
const groups=JSON.parse(fs.readFileSync(path.join(root,'analysis/results.json'))).groups;
for(const g of Object.values(groups)){
 const matching=trials.filter(t=>Object.entries(g.config).every(([k,v])=>String(t[k])===String(v)));assert.equal(matching.length,5);
 for(const m of metrics){const vs=matching.map(x=>Number(x[m])),avg=mean(vs),sd=Math.sqrt(vs.reduce((s,x)=>s+(x-avg)**2,0)/4);close(avg,g.statistics[m].mean,`group mean/${m}`);close(sd,g.statistics[m].sd,`group SD/${m}`);checked+=2;}
}
const result={trialCount:trials.length,groupCount:Object.keys(groups).length,numericalComparisons:checked,allMatched:true};
fs.writeFileSync(path.join(root,'analysis/statistical_audit.json'),JSON.stringify(result,null,2));console.log(result);
