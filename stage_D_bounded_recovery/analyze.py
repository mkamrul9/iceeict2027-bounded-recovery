from pathlib import Path
from collections import defaultdict
import json, math, csv, statistics, sys

ROOT=Path(__file__).resolve().parent
DATA=ROOT/'data/main'
datasets=['main','corrected-load','budget-probe']
checked={}; folders=[]
for dataset in datasets:
    verification=json.loads((ROOT/'data'/dataset/'verification.json').read_text())
    assert verification['verified']
    for r in verification['summaries']:checked[(dataset,r['id'])]=r
    for p in sorted((ROOT/'data'/dataset).glob('run-*')):folders.append((dataset,p))
trials=[]
def percentile(values,p):
    x=sorted(values)
    if not x:return None
    i=(len(x)-1)*p;lo=math.floor(i);hi=math.ceil(i)
    return x[lo]+(x[hi]-x[lo])*(i-lo)
for dataset,folder in folders:
    r=json.loads((folder/'result.json').read_text())
    if dataset=='main' and r.get('offeredHz'):continue
    t={k:r[k] for k in ['id','name','mode','seed','q','gap','budget','workload']}
    t.update(checked[(dataset,r['id'])]);t['dataset']=dataset;latency=[x['ms'] for x in r['latencies']]
    t.update({'meanMs':statistics.mean(latency),'p95Ms':percentile(latency,.95),
              'missRate':sum(x>r['deadlineMs'] for x in latency)/len(latency),
              'resets':r['stats']['coverageReset']+r['stats']['sizeReset'],
              'coverageResets':r['stats']['coverageReset'],'patches':r['stats']['patch'],
              'cpuMs':r['stats']['cpuMs'],'boardBytes':r['stats']['maxBoardBytes'],
              'peerBytes':r['stats']['maxCommonPeerBytes'],
              'scheduleLagMeanMs':statistics.mean(x['scheduleLagMs'] for x in r['commits']),
              'scheduleLagMaxMs':max(x['scheduleLagMs'] for x in r['commits']),
              'achievedCommitHz':95e9/(int(r['commits'][-1]['committedNs'])-int(r['commits'][0]['committedNs'])),
              'reconnectP95Ms':percentile(r['reconnectLatencies'],.95),
              'requiredInstallations':len(latency),'misses':sum(x>r['deadlineMs'] for x in latency)})
    trials.append(t)
assert len(trials)==390
metrics=['sessionBytes','bootstrapBytes','postBootstrapBytes','handshakeBytes','controlBytes','retention','meanMs','p95Ms','missRate','resets','coverageResets','patches','cpuMs','boardBytes','peerBytes','scheduleLagMeanMs','scheduleLagMaxMs','achievedCommitHz','reconnectP95Ms']
groups=defaultdict(list)
for t in trials:groups[(t['name'],t['mode'])].append(t)
summary=[]
for (scenario,mode),values in groups.items():
    assert len(values)==5
    row={'scenario':scenario,'mode':mode,'n':len(values),'metrics':{}}
    for k in metrics:
        vs=[v[k] for v in values if v[k] is not None]
        row['metrics'][k]=None if not vs else {'mean':statistics.mean(vs),'sd':statistics.stdev(vs),'ci95':2.7764451051977987*statistics.stdev(vs)/math.sqrt(len(vs))}
    summary.append(row)
lookup={(r['scenario'],r['mode']):r for r in summary}
def mean(s,m,k='sessionBytes'):return lookup[(s,m)]['metrics'][k]['mean']
def pct(s,a,b,k='sessionBytes'):return 100*(1-mean(s,a,k)/mean(s,b,k))
findings={
 'trials':len(trials),'updates':len(trials)*96,
 'requiredInstallations':sum(t['requiredInstallations'] for t in trials),
 'verifiedResponses':sum(t['patches']+t['resets']+24 for t in trials),
 'misses':sum(t['misses'] for t in trials),
 'sparse_target_vs_broadcast_pct':pct('sparse-stable','TARGET_ROW','BROADCAST_ROW'),
 'repeat_field_vs_row_pct':pct('repeat-gap8','PULL_FIELD','PULL_ROW'),
 'repeat_targetfield_vs_targetrow_pct':pct('repeat-gap8','TARGET_FIELD','TARGET_ROW'),
 'fields_small_field_vs_row_pct':pct('fields-gap8-small','PULL_FIELD','PULL_ROW'),
 'fields_large_field_vs_row_pct':pct('fields-gap8-large','PULL_FIELD','PULL_ROW'),
 'fields_boundary_field_vs_row_pct':pct('fields-gap8-boundary','PULL_FIELD','PULL_ROW'),
 'field_pull_wins_over_row':sum(mean(s,'PULL_FIELD')<.99*mean(s,'PULL_ROW') for s,_ in groups if _=='PULL_ROW'),
 'target_field_wins_over_target_row':sum(mean(s,'TARGET_FIELD')<.99*mean(s,'TARGET_ROW') for s,_ in groups if _=='TARGET_ROW'),
 'max_recorded_schedule_lag_ms':max(t['scheduleLagMaxMs'] for t in trials),
 'max_board_bytes':max(t['boardBytes'] for t in trials),'max_peer_bytes':max(t['peerBytes'] for t in trials)
}
out={'findings':findings,'groups':summary,'trials':trials}
(ROOT/'results.json').write_text(json.dumps(out,indent=2))
with (ROOT/'trial_summary.csv').open('w',newline='')as f:
    writer=csv.DictWriter(f,fieldnames=list(trials[0]));writer.writeheader();writer.writerows(trials)
print(json.dumps(findings,indent=2))
print('Scenario | B | T | L | R | F | TF : session KiB')
for s,_ in groups:
    if _!='BROADCAST_ROW':continue
    print(s,' | '.join(f'{mean(s,m)/1024:.2f}' for m in ['BROADCAST_ROW','TARGET_ROW','PULL_LOG','PULL_ROW','PULL_FIELD','TARGET_FIELD']))

if '--plots' in sys.argv:
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    import numpy as np
    F=ROOT/'figures';F.mkdir(parents=True,exist_ok=True)
    plt.rcParams.update({'font.family':'DejaVu Sans','font.size':8,'axes.labelsize':8,'axes.titlesize':8,'legend.fontsize':7,'xtick.labelsize':7,'ytick.labelsize':7,'pdf.fonttype':42,'ps.fonttype':42,'axes.spines.top':False,'axes.spines.right':False,'grid.alpha':.2})
    methods=['BROADCAST_ROW','TARGET_ROW','PULL_LOG','PULL_ROW','PULL_FIELD','TARGET_FIELD']
    labels=['Broadcast B','Targeted T','Log pull L','Row pull R','Field pull F','Targeted field TF']
    colors=['#555555','#1976A3','#BE7025','#8F638B','#2F8F68','#BE4B52']
    def save(fig,name):
        fig.savefig(F/f'{name}.pdf');fig.savefig(F/f'{name}.png',dpi=240);plt.close(fig)
    scenarios=['all-active','sparse-stable','rotating-interest','repeat-gap8','repeat-reconnect24','mixed-gap8-small','mixed-reconnect24','churn-reconnect24','fields-gap8-boundary','fields-gap8-small','fields-gap8-large','offered-50','offered-200']
    short=['All active','Sparse stable','Rotating','Repeat / 8','Repeat / reconnect 24','Mixed / 8 / 512 B','Mixed / reconnect 24','Churn / reconnect 24','Fields / 8 / 384 B*','Fields / 8 / 512 B','Fields / 8 / 2 KiB','Offered 50/s','Offered 200/s']
    matrix=np.array([[mean(s,m)/mean(s,'TARGET_ROW') for m in methods]for s in scenarios])
    fig,ax=plt.subplots(figsize=(3.48,3.25));im=ax.imshow(np.log2(matrix),cmap='RdBu_r',vmin=-2,vmax=2,aspect='auto')
    ax.set(xticks=range(6),xticklabels=['B','T','L','R','F','TF'],yticks=range(13),yticklabels=short)
    for i in range(13):
        for j in range(6):ax.text(j,i,f'{matrix[i,j]:.2f}',ha='center',va='center',fontsize=6.1,color='white'if abs(np.log2(matrix[i,j]))>1.3 else 'black')
    ax.set_xlabel('Session traffic relative to T')
    fig.tight_layout(pad=.55);save(fig,'session_comparison')
    fig,axes=plt.subplots(1,2,figsize=(3.48,2.15))
    for j,m in enumerate(['PULL_LOG','PULL_ROW','PULL_FIELD']):
        xs=np.arange(3)+(j-1)*.22
        ys=[mean(s,m)/1024 for s in ['fields-gap8-boundary','fields-gap8-small','fields-gap8-large']]
        axes[0].bar(xs,ys,.21,label={'PULL_LOG':'L','PULL_ROW':'R','PULL_FIELD':'F'}[m],color=colors[methods.index(m)])
        axes[1].bar(xs,[mean(s,m,'coverageResets') for s in ['fields-gap8-boundary','fields-gap8-small','fields-gap8-large']],.21,color=colors[methods.index(m)])
    for ax in axes:ax.set(xticks=[0,1,2],xticklabels=['384','512','2048']);ax.grid(axis='y')
    axes[0].set_ylabel('Session traffic (KiB)');axes[1].set_ylabel('Snapshot resets / trial');axes[0].set_ylim(0,2450);axes[1].set_ylim(0,85);axes[0].legend(ncol=3,frameon=False,fontsize=6.5,loc='upper center')
    fig.supxlabel('History allowance (bytes)',fontsize=8,y=.01);fig.tight_layout(pad=.55,rect=[0,.06,1,1]);save(fig,'budget_tradeoff')
    fig,axes=plt.subplots(1,2,figsize=(3.48,2.2))
    for j,m in enumerate(methods):
        for ax,s in zip(axes,['mixed-reconnect24','churn-reconnect24']):
            stat=lookup[(s,m)]['metrics']['reconnectP95Ms'];ax.errorbar(j,stat['mean'],yerr=stat['ci95'],fmt='o',color=colors[j],capsize=2,markersize=3)
    for ax,title in zip(axes,['Mixed operations','Create/delete churn']):ax.set(xticks=range(6),xticklabels=['B','T','L','R','F','TF'],title=title,ylim=(0,None));ax.grid(axis='y')
    axes[0].set_ylabel('Reconnect-to-fresh p95 (ms)');fig.tight_layout(pad=.55);save(fig,'reconnect')
    fig,axes=plt.subplots(1,2,figsize=(3.48,2.2),sharey=True)
    for j,m in enumerate(methods):
        for ax,s in zip(axes,['offered-50','offered-200']):
            stat=lookup[(s,m)]['metrics']['p95Ms'];ax.errorbar(j,stat['mean'],yerr=stat['ci95'],fmt='o',color=colors[j],capsize=2,markersize=3)
    for ax,title in zip(axes,['50 updates/s','200 updates/s']):ax.set(xticks=range(6),xticklabels=['B','T','L','R','F','TF'],title=title,ylim=(0,None));ax.grid(axis='y')
    axes[0].set_ylabel('Installation p95 (ms)');fig.tight_layout(pad=.55);save(fig,'offered_load')
