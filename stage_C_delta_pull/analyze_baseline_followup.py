"""Cross-check Study C means from raw records and summarize fresh-process trials."""
from pathlib import Path
import csv,hashlib,json,math,statistics

R=Path(__file__).resolve().parent
trials=json.loads((R/'trial_summary.json').read_text())
v=json.loads((R/'verification.json').read_text())
assert len(trials)==v['runs']==220
design_bytes=(R/'data/main/design.json').read_bytes()
assert hashlib.sha256(design_bytes).hexdigest()==v['designSha256']
checks=0
for t in trials:
    rows=[json.loads(line) for line in (R/'data/main'/t['id']/'raw.jsonl').read_text().splitlines()]
    measured=[r for r in rows if r['phase']=='measurement']
    calculated={
        'applicationPayloadBytes':statistics.mean(r['metrics']['wsPayloadBytes']+r['metrics']['httpResponseBodyBytes'] for r in measured),
        'protocolBytes':statistics.mean(r['metrics']['wsFrameBytes']+r['metrics']['httpRequestHeaderBytes']+r['metrics']['httpResponseHeaderBytes']+r['metrics']['httpResponseBodyBytes'] for r in measured),
        'httpHeaderBytes':statistics.mean(r['metrics']['httpRequestHeaderBytes']+r['metrics']['httpResponseHeaderBytes'] for r in measured),
        'latencyMeanMs':statistics.mean(o['latencyNs']/1e6 for r in measured for o in r['observations']),
    }
    for metric,value in calculated.items():
        assert math.isclose(value,t[metric],rel_tol=1e-12,abs_tol=1e-7),(t['id'],metric,value,t[metric])
        checks+=1

def stat(xs):
    sd=statistics.stdev(xs)
    return {'mean':statistics.mean(xs),'sd':sd,'ci95':2.7764451051977987*sd/math.sqrt(5),'n':5}

modes=['DELTA_PUSH','ADAPTIVE_EXACT','PULL_DELTA','PULL_WRITE_THROUGH']
groups=[]
for q,rho,gap in [(q,rho,1) for q in [.1,.5,1] for rho in [.01,.25,.9]]+[(.1,.25,4),(.1,.25,12)]:
    for mode in modes:
        ts=[t for t in trials if (t['mode'],t['activeFraction'],t['deltaFraction'],t['gap'])==(mode,q,rho,gap)]
        assert len(ts)==5
        g={'mode':mode,'q':q,'rho':rho,'gap':gap}
        for metric in ['applicationPayloadBytes','protocolBytes','httpHeaderBytes','deltaResponses','snapshotResponses','originReads','historyPeakBytes','latencyMeanMs','latencyP95Ms']:
            g[metric]=stat([t[metric] for t in ts])
        groups.append(g)

def group(mode,q=.1,rho=.25,gap=1):return next(g for g in groups if (g['mode'],g['q'],g['rho'],g['gap'])==(mode,q,rho,gap))
static_comparisons=[]
for q in [.1,.5,1]:
    for rho in [.01,.25,.9]:
        d=group('PULL_DELTA',q,rho);s=group('ADAPTIVE_EXACT',q,rho)
        static_comparisons.append({'q':q,'rho':rho,'deltaPullPayload':d['applicationPayloadBytes']['mean'],'selectorPayload':s['applicationPayloadBytes']['mean'],'deltaPullProtocol':d['protocolBytes']['mean'],'selectorProtocol':s['protocolBytes']['mean']})
report={'verification':v,'modes':modes,'groups':groups,'independentMeanChecks':checks,'staticComparisons':static_comparisons,'staticProtocolWinsVsSelector':sum(c['deltaPullProtocol']<c['selectorProtocol'] for c in static_comparisons),'staticPayloadWinsVsSelector':sum(c['deltaPullPayload']<c['selectorPayload'] for c in static_comparisons)}
(R/'results.json').write_text(json.dumps(report,indent=2))
flat=[{k:value for k,value in g.items() if not isinstance(value,dict)}|{metric+'_'+k:value for metric,s in g.items() if isinstance(s,dict) for k,value in s.items()} for g in groups]
with (R/'group_summary.csv').open('w',newline='') as f:
    w=csv.DictWriter(f,fieldnames=list(flat[0]));w.writeheader();w.writerows(flat)
print(json.dumps({'verification':v,'independentMeanChecks':checks,'staticComparisons':static_comparisons,'sparseMedium':group('PULL_DELTA'),'sparseMediumSelector':group('ADAPTIVE_EXACT'),'gap4':group('PULL_DELTA',gap=4),'gap12':group('PULL_DELTA',gap=12)},indent=2))
