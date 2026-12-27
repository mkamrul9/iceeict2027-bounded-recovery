"""Derive every plotted value and manuscript result from immutable trial traces."""
from pathlib import Path
import csv, json, hashlib, statistics, math, sys
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt

ROOT = Path(__file__).resolve().parent
DATA = ROOT / (sys.argv[1] if len(sys.argv) > 1 else 'data/main')
OUT = ROOT / 'analysis'
FIG = ROOT / 'figures'
OUT.mkdir(exist_ok=True)
FIG.mkdir(parents=True, exist_ok=True)
design = json.loads((DATA / 'design.json').read_text())
verification = json.loads((ROOT / 'verification.json').read_text())
assert verification['runs'] == len(design['plans'])
assert verification['studyDesignSha256'] == hashlib.sha256((DATA / 'design.json').read_bytes()).hexdigest()
trials = []
for p in design['plans']:
    manifest = json.loads((DATA / p['id'] / 'manifest.json').read_text())
    raw = (DATA / p['id'] / 'raw.jsonl').read_bytes()
    assert hashlib.sha256(raw).hexdigest() == manifest['rawSha256']
    rows = [json.loads(line) for line in raw.splitlines()]
    rows = [r for r in rows if r['phase'] == 'measurement']
    latency = [o['latencyNs'] / 1e6 for r in rows for o in r['observations']]
    metrics = {
        'latency_mean_ms': statistics.mean(latency),
        'latency_p95_ms': float(np.quantile(latency, .95, method='inverted_cdf')),
        'round_convergence_mean_ms': statistics.mean(max(o['latencyNs'] for o in r['observations']) / 1e6 for r in rows),
        'origin_reads_per_mutation': statistics.mean(r['metrics']['originReads'] for r in rows),
        'application_bytes_per_mutation': statistics.mean(r['metrics']['wsPayloadBytes'] + r['metrics']['httpResponseBodyBytes'] for r in rows),
        'websocket_payload_bytes_per_mutation': statistics.mean(r['metrics']['wsPayloadBytes'] for r in rows),
        'http_body_bytes_per_mutation': statistics.mean(r['metrics']['httpResponseBodyBytes'] for r in rows),
        'coalesced_per_mutation': statistics.mean(r['metrics']['coalesced'] for r in rows),
        'cache_hits_per_mutation': statistics.mean(r['metrics']['cacheHits'] for r in rows),
        'state_bytes_mean': statistics.mean(r['stateBytes'] for r in rows),
        'client_observations': len(latency),
        'mutations': len(rows),
    }
    trials.append({**p, **metrics})
with (OUT / 'trial_summary.csv').open('w', newline='') as f:
    w = csv.DictWriter(f, fieldnames=list(trials[0])); w.writeheader(); w.writerows(trials)

MODES = ['FULL_PUSH','DELTA_PUSH','PULL_VERSIONED','PULL_CACHE','PULL_SINGLEFLIGHT']
LABELS = {'FULL_PUSH':'Full push','DELTA_PUSH':'Delta push','PULL_VERSIONED':'Pull','PULL_CACHE':'Pull + cache','PULL_SINGLEFLIGHT':'Pull + cache + SF'}
COLORS = {'FULL_PUSH':'#202020','DELTA_PUSH':'#1464a0','PULL_VERSIONED':'#8b4437','PULL_CACHE':'#737373','PULL_SINGLEFLIGHT':'#39734b'}
MARKERS = ['o','s','^','D','v']
def matched(mode, n=100, size=50, q=1, delay=5):
    return [r for r in trials if (r['mode'],r['n'],r['sizeKiB'],r['activeFraction'],r['originDelayMs']) == (mode,n,size,q,delay)]
def stats(rows, metric):
    vals = [r[metric] for r in rows]
    assert len(vals) == 5, (len(vals),metric)
    avg = statistics.mean(vals); sd = statistics.stdev(vals)
    return {'mean':avg, 'sd':sd, 'ci95_halfwidth':2.7764451051977987*sd/math.sqrt(5), 'n':5}
def summary(rows):
    return {m:stats(rows,m) for m in ['latency_mean_ms','latency_p95_ms','origin_reads_per_mutation','application_bytes_per_mutation','websocket_payload_bytes_per_mutation','coalesced_per_mutation']}
groups = {}
for t in trials:
    key = '|'.join(str(t[k]) for k in ['mode','n','sizeKiB','activeFraction','originDelayMs'])
    if key not in groups:
        selected = matched(t['mode'], t['n'], t['sizeKiB'], t['activeFraction'], t['originDelayMs'])
        groups[key] = {'config':{k:t[k] for k in ['mode','n','sizeKiB','activeFraction','originDelayMs']}, 'statistics':summary(selected)}
result = {'trials':len(trials), 'measurement_mutations':sum(r['mutations'] for r in trials), 'measured_client_observations':sum(r['client_observations'] for r in trials), 'environment':design['environment'], 'sqliteVersion':manifest['sqliteVersion'], 'groups':groups}
(OUT / 'results.json').write_text(json.dumps(result, indent=2))

plt.rcParams.update({'font.family':'DejaVu Serif','font.size':8, 'axes.labelsize':8,'legend.fontsize':6.5,'xtick.labelsize':7,'ytick.labelsize':7, 'pdf.fonttype':42,'ps.fonttype':42,'svg.fonttype':'none','axes.spines.top':False,'axes.spines.right':False,'lines.linewidth':1.1,'savefig.bbox':'tight'})
def save(fig, name, rows):
    for ext in ['pdf','svg','png']:
        fig.savefig(FIG/f'{name}.{ext}', dpi=220, metadata={'Creator':'Reproducible study plotting script'} if ext=='pdf' else None)
    plt.close(fig)
    with (FIG/f'{name}.csv').open('w',newline='') as f:
        w=csv.DictWriter(f,fieldnames=list(rows[0]));w.writeheader();w.writerows(rows)

fig, ax = plt.subplots(figsize=(3.38,2.15)); plotrows=[]
for mode in MODES[2:]:
    ys=[]; es=[]
    for n in [10,50,100]:
        s=stats(matched(mode,n=n),'origin_reads_per_mutation');ys.append(s['mean']);es.append(s['ci95_halfwidth']);plotrows.append({'mode':mode,'clients':n,**s})
    ax.errorbar([10,50,100],ys,yerr=es,label=LABELS[mode],marker=MARKERS[MODES.index(mode)],color=COLORS[mode],capsize=2)
ax.set(xlabel='Connected, active clients (N)',ylabel='Origin reads / mutation',xticks=[10,50,100],ylim=(-3,105));ax.legend(frameon=False,loc='upper left');ax.grid(axis='y',alpha=.2);fig.tight_layout(pad=.5)
save(fig,'origin_reads',plotrows)

fig, ax = plt.subplots(figsize=(3.38,2.25));plotrows=[]
for mode in MODES:
    ys=[];es=[]
    for n in [10,50,100]:
        s=stats(matched(mode,n=n),'latency_mean_ms');ys.append(s['mean']);es.append(s['ci95_halfwidth']);plotrows.append({'mode':mode,'clients':n,**s})
    ax.errorbar([10,50,100],ys,yerr=es,label=LABELS[mode],marker=MARKERS[MODES.index(mode)],color=COLORS[mode],capsize=2)
ax.set(xlabel='Connected, active clients (N)',ylabel='Mean install latency (ms)',xticks=[10,50,100],ylim=(0,None));ax.legend(frameon=False,ncol=2,loc='upper left');ax.grid(axis='y',alpha=.2);fig.tight_layout(pad=.5)
save(fig,'latency',plotrows)

fig, ax=plt.subplots(figsize=(3.38,2.1));plotrows=[]
for mode in ['FULL_PUSH','DELTA_PUSH','PULL_SINGLEFLIGHT']:
    ys=[]
    for size in [10,50,250]:
        s=stats(matched(mode,n=10,size=size),'application_bytes_per_mutation');ys.append(s['mean']/1024);plotrows.append({'mode':mode,'state_kib':size,**s})
    ax.plot([10,50,250],ys,label=LABELS[mode],marker=MARKERS[MODES.index(mode)],color=COLORS[mode])
ax.set(xlabel='Nominal snapshot size (KiB)',ylabel='Application payload / mutation (KiB)',xscale='log',yscale='log',xticks=[10,50,250],xticklabels=['10','50','250']);ax.legend(frameon=False);ax.grid(axis='y',alpha=.2);fig.tight_layout(pad=.5)
save(fig,'payload_size',plotrows)

fig, ax=plt.subplots(figsize=(3.38,2.1));plotrows=[]
for mode in ['FULL_PUSH','DELTA_PUSH','PULL_SINGLEFLIGHT']:
    ys=[]
    for q in [.1,.5,1]:
        s=stats(matched(mode,q=q),'application_bytes_per_mutation');ys.append(s['mean']/1024**2);plotrows.append({'mode':mode,'active_fraction':q,**s})
    ax.plot([.1,.5,1],ys,label=LABELS[mode],marker=MARKERS[MODES.index(mode)],color=COLORS[mode])
ax.set(xlabel='Fraction of clients requiring freshness (q)',ylabel='Application payload / mutation (MiB)',xticks=[.1,.5,1]);ax.legend(frameon=False);ax.grid(axis='y',alpha=.2);fig.tight_layout(pad=.5)
save(fig,'activity',plotrows)

print(json.dumps({'trials':len(trials),'mutations':result['measurement_mutations'],'client_observations':result['measured_client_observations'],'N100':{m:summary(matched(m)) for m in MODES}},indent=2))
