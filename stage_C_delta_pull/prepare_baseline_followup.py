"""Create an isolated baseline-challenge study; never change frozen studies A/B."""
from pathlib import Path
import shutil

R = Path(__file__).resolve().parent
D = R / 'baseline_2026_10_18'
assert not D.exists(), 'Refuse to replace an existing follow-up study'
D.mkdir()

def once(text, before, after):
    assert text.count(before) == 1, before[:100]
    return text.replace(before, after)

for name in ['protocol.mjs', 'adaptive_policy.mjs']:
    shutil.copyfile(R / 'adaptive' / name, D / name)

service = (R / 'adaptive/service.mjs').read_text()
service = once(service, 'let stats;', 'let stats;\nlet history = [];\nlet httpEvents = new Map();')
service = once(service, 'const reset = () => { stats = {', 'const reset = () => { httpEvents = new Map(); stats = { httpRequestHeaderBytes: 0, httpResponseHeaderBytes: 0, deltaResponses: 0, snapshotResponses: 0,')
service = once(service, 'function json(res, value, counted = false) {', 'function json(res, value, counted = false, req = null) {')
service = once(service, '  res.end(body);', '''  if (counted) {
    const requestHead = req.method + ' ' + req.url + ' HTTP/' + req.httpVersion + '\\r\\n' + Array.from({length:req.rawHeaders.length/2}, (_,i) => req.rawHeaders[2*i] + ': ' + req.rawHeaders[2*i+1]).join('\\r\\n') + '\\r\\n\\r\\n';
    const responseHead = res._header;
    stats.httpRequestHeaderBytes += Buffer.byteLength(requestHead);
    stats.httpResponseHeaderBytes += Buffer.byteLength(responseHead);
    const event = {requestHead, responseHead, bodyBytes:Buffer.byteLength(body), bodyHash:createHash('sha256').update(body).digest('hex'), kind:value.type === 'blob' ? 'delta' : 'snapshot', since:req.url.includes('since=') ? Number(new URL(req.url,'http://localhost').searchParams.get('since')) : null};
    const key = JSON.stringify(event);
    if (!httpEvents.has(key)) httpEvents.set(key, {...event, count:0});
    httpEvents.get(key).count++;
    if (event.kind === 'delta') stats.deltaResponses++; else stats.snapshotResponses++;
  }
  res.end(body);''')
service = once(service, '{ ...stats, version: state.version, hash: digest(state), peers: peers.size }', '{ ...stats, httpEvents:[...httpEvents.values()], historyBytes:history.reduce((s,x)=>s+Buffer.byteLength(JSON.stringify(x)),0), version: state.version, hash: digest(state), peers: peers.size }')
service = once(service, "    if (url.pathname === '/state') {", """    if (url.pathname === '/changes') {
      stats.pullRequests++;
      const since = Number(url.searchParams.get('since'));
      const last = history.at(-1);
      // Net replacement of the single mutable field, not replay of every edit.
      if (last && since >= history[0].v - 1 && since < state.version)
        return json(res, {...last, base:since}, true, req);
      // History expiry has a defined snapshot reset, with no origin SELECT.
      return json(res, state, true, req);
    }
    if (url.pathname === '/state') {""")
service = once(service, 'return json(res, pulled, true);', 'return json(res, pulled, true, req);')
service = once(service, '      cache.invalidate();', "      cache.invalidate();\n      if (config.mode === 'PULL_WRITE_THROUGH' || config.mode === 'PULL_DELTA') cache.value = state;")
service = once(service, '      const actualActive = Math.round(config.n * config.activeFraction);', "      history.push(deltaMessage);\n      if (history.length > config.historyVersions) history.shift();\n      const required = change.round % config.gap === config.gap - 1;\n      const actualActive = required ? Math.round(config.n * config.activeFraction) : 0;")
service = once(service, "config.mode === 'PULL_SINGLEFLIGHT' ? 'pull' : decision.choice", "['PULL_SINGLEFLIGHT','PULL_DELTA','PULL_WRITE_THROUGH'].includes(config.mode) ? 'pull' : decision.choice")
(D / 'service.mjs').write_text(service, encoding='utf-8')

runner = (R / 'adaptive/run_experiments.mjs').read_text()
start = runner.index("const modes =")
end = runner.index('let randomState=', start)
runner = runner[:start] + '''const modes = ['DELTA_PUSH','ADAPTIVE_EXACT','PULL_DELTA','PULL_WRITE_THROUGH'];
const plans=[]; let index=0;
const add=(mode,q,rho,gap,seed)=>plans.push({id:`run-${String(index++).padStart(3,'0')}`,group:gap===1?'matched-static':'controlled-absence',mode,n:100,sizeKiB:50,activeFraction:q,deltaFraction:rho,gap,historyVersions:4,originDelayMs:5,seed,warmupMutations:smoke?2:12,measuredMutations:smoke?4:84});
for(const seed of (smoke?[1001]:[1001,1002,1003,1004,1005])) {
 for(const q of (smoke?[.1]:[.1,.5,1]))
  for(const rho of (smoke?[.25]:[.01,.25,.9]))
   for(const mode of modes) add(mode,q,rho,1,seed);
 for(const gap of (smoke?[4,12]:[4,12]))
  for(const mode of modes) add(mode,.1,.25,gap,seed);
}
''' + runner[end:]
runner = once(runner, 'let randomState=20261018;', 'let randomState=2026101803;')
runner = once(runner, "accounting: 'WebSocket text payload + HTTP snapshot response body; excludes HTTP headers, handshakes, mutation/control requests, TLS and TCP/IP'", "accounting: 'Per-update WebSocket frames + actual HTTP sync request headers, response headers and response bodies; no request bodies in sync GETs. Bootstrap, connection establishment, mutation-driver and metrics traffic, teardown, TCP/IP and TLS excluded. Not complete session traffic.'")
runner = once(runner, "if(message.type==='state')installSnapshot(client,message.state,message.v);", "if(message.type==='state')installSnapshot(client,message.state,message.v);")
runner = once(runner, 'const message=JSON.parse(event.data); if(!client.active)return;', '''const message=JSON.parse(event.data);
          if (!client.active) {
            // An ordinary broadcast subscriber can keep its state while hidden.
            if (plan.mode === 'DELTA_PUSH' && message.type === 'blob') installBlob(client,message);
            current.received++; if(current.received===plan.n)current.resolve();
            return;
          }''')
runner = once(runner, "          else installSnapshot(client,await request(start.port,`/state?version=${message.v}`,client.agent),message.v);", '''          else if (plan.mode === 'PULL_DELTA') {
            const patch=await request(start.port,`/changes?since=${client.state.version}&version=${message.v}`,client.agent);
            if (patch.type === 'blob') {
              if(patch.base !== client.state.version || patch.v < message.v) throw new Error('Invalid reconciliation base/target');
              client.state.blob=patch.blob; client.state.version=patch.v;
            } else if(!installSnapshot(client,patch,message.v)) throw new Error('Invalid reset snapshot');
          }
          else installSnapshot(client,await request(start.port,`/state?version=${message.v}`,client.agent),message.v);''')
runner = once(runner, 'if(current.observations.length===current.expected)current.resolve();', 'current.received++; if(current.received===plan.n)current.resolve();')
runner = once(runner, '    const active=clients.filter(c=>c.active);', '    let active=clients.filter(c=>c.active);')
runner = once(runner, '    for(let m=0;m<total;m++){', '''    for(let m=0;m<total;m++){
      const required=m%plan.gap===plan.gap-1;
      for(const c of clients)c.active=required && c.id<Math.round(plan.n*plan.activeFraction);
      active=clients.filter(c=>c.active);''')
runner = once(runner, 'current={version:m+2,expected:active.length,observations:[],resolve,reject};', 'current={version:m+2,expected:active.length,received:0,observations:[],resolve,reject};')
runner = once(runner, 'seed=${p.seed}`', 'seed=${p.seed} gap=${p.gap}`')
(D / 'run_experiments.mjs').write_text(runner, encoding='utf-8')
(D / 'AMENDMENT.md').write_text('''# Baseline challenge C — 18 October 2026

Specified after inspecting studies A/B and the two supplied assessments. This
is a follow-up, not retrospective preregistration of the original selector.
No novelty or improvement is assumed. All results, including unfavorable ones,
must be retained. A prototype of delta pull is not the Replicache implementation.

Primary comparison: matched 100-client, 50-KiB, q=0.1/0.5/1 and changed-field
fraction=0.01/0.25/0.9 settings; four methods, five fresh-process trials each.
Methods: all-subscriber delta broadcast; original exact two-action selector;
notification-triggered delta pull with reset; write-through snapshot pull.
Twelve warmup and 84 measured mutations; 180 static trials. Extra absence
conditions q=0.1, fraction=0.25, required freshness every 4 or 12 commits;
four methods, five trials, 40 additional trials. Total 220 trials.

History retains the most recent four complete delta records, not a fixed byte
budget. Within retained coverage the HTTP patch contains only the latest value
of the single mutable field plus its base and target versions, compacting
intermediate writes. Outside coverage it sends a snapshot. Row-version
reconciliation without an operation log is a stronger unimplemented alternative
and must remain an explicit limitation; no log-retention lower bound is claimed.
Broadcast subscribers maintain hidden state; pull clients defer freshness.
The selector retains its original gap-to-snapshot recovery path. Its original
common-base theorem does not cover the absence conditions. All methods receive
the same required-freshness rounds; skipped rounds have no freshness obligation.

Primary metric: actual per-update application-protocol bytes: WebSocket frames
plus HTTP synchronization request and response headers and response bodies.
Headers are recorded verbatim, response bodies are independently reconstructable
and hashed. GET sync requests have no body. Report prior application-payload
boundary separately for comparison to A/B. Exclude bootstrap, handshakes,
teardown, mutation-driver/metrics traffic, TCP/IP, TLS and compression. This is
not total session/network traffic, and no real usage or hard deadline claim.

The driver waits for every notification handler each round, recording install
latency only for required clients. Quiet rounds have no install observations.
The single-writer loopback workload and supplied exact activity are controlled
inputs. These conditions diagnose missing baselines and recovery, not realistic
activity traces, offered load, or multi-host production performance.
''', encoding='utf-8')
print('Created isolated follow-up sources and amendment; existing studies unchanged.')
