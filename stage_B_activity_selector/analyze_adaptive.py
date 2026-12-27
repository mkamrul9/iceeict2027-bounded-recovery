from pathlib import Path
import json,statistics,csv
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt

R=Path(__file__).resolve().parent
A=R
v=json.loads((A/'verification.json').read_text())
trials=json.loads((A/'trial_summary.json').read_text())
assert len(trials)==v['runs']==180
groups=[]
for q in [.1,.5,1]:
 for rho in [.01,.25,.9]:
  for mode in ['DELTA_PUSH','PULL_SINGLEFLIGHT','ADAPTIVE_EXACT','ADAPTIVE_NOISY']:
   xs=[r for r in trials if (r['activeFraction'],r['deltaFraction'],r['mode'])==(q,rho,mode)]
   assert len(xs)==5
   # Independent recalculation from measured raw records, not the JS summaries.
   actuals=[]
   for t in xs:
    raw=[json.loads(s) for s in (A/'data/main'/t['id']/'raw.jsonl').read_text().splitlines()]
    rows=[r for r in raw if r['phase']=='measurement']
    actual=statistics.mean(r['metrics']['wsPayloadBytes']+r['metrics']['httpResponseBodyBytes'] for r in rows)
    oracle=statistics.mean(min(r['actualDeltaCost'],r['actualPullCost']) for r in rows)
    assert abs(actual-t['applicationBytes'])<1e-7
    assert abs(oracle-t['oracleBytes'])<1e-7
    actuals.append(actual)
   groups.append({'q':q,'rho':rho,'mode':mode,'payloadBytes':statistics.mean(actuals),'payloadSD':statistics.stdev(actuals),'oracleBytes':statistics.mean(t['oracleBytes'] for t in xs),'ratioToOracle':statistics.mean(t['applicationBytes']/t['oracleBytes'] for t in xs),'meanRegretBytes':statistics.mean(t['regretBytes'] for t in xs),'meanBoundBytes':statistics.mean(t['boundBytes'] for t in xs),'pullFraction':statistics.mean(t['pullFraction'] for t in xs)})
with (A/'group_summary.csv').open('w',newline='') as f:
 w=csv.DictWriter(f,fieldnames=list(groups[0]));w.writeheader();w.writerows(groups)
out={'verification':v,'groups':groups,'meanCalculationCrossChecks':len(trials)*2}
(A/'results.json').write_text(json.dumps(out,indent=2))
plt.rcParams.update({'font.family':'DejaVu Serif','font.size':8,'legend.fontsize':6.5,'axes.labelsize':7,'xtick.labelsize':7,'ytick.labelsize':7,'pdf.fonttype':42,'ps.fonttype':42,'svg.fonttype':'none','axes.spines.top':False,'axes.spines.right':False})
fig,ax=plt.subplots(figsize=(3.38,2.4));x=np.arange(9);w=.19
for j,(m,label,color) in enumerate([('DELTA_PUSH','Always delta','#202020'),('PULL_SINGLEFLIGHT','Always pull','#737373'),('ADAPTIVE_EXACT','Exact estimate','#1464a0'),('ADAPTIVE_NOISY','Noisy estimate','#8b4437')]):
 ys=[g['ratioToOracle'] for g in groups if g['mode']==m]
 ax.bar(x+(j-1.5)*w,ys,w,label=label,color=color)
ax.axhline(1,color='#444444',linewidth=.6,linestyle='--')
ax.set(yscale='log',ylabel='Payload / conditional oracle',xlabel=r'Active fraction $q$, changed-field fraction $\rho$',xticks=x,xticklabels=[f'{q:g}, {rho:g}' for q in [.1,.5,1] for rho in [.01,.25,.9]])
ax.tick_params(axis='x',rotation=60);ax.legend(frameon=False,ncol=2,loc='upper center');ax.set_ylim(.7,300);ax.grid(axis='y',alpha=.15);fig.tight_layout(pad=.6)
(R/'figures').mkdir(exist_ok=True)
for ext in ['pdf','svg','png']:fig.savefig(R/'figures'/f'selector_cost.{ext}',bbox_inches='tight',dpi=220)
plt.close(fig)
with (R/'figures/selector_cost.csv').open('w',newline='') as f:
 w=csv.DictWriter(f,fieldnames=list(groups[0]));w.writeheader();w.writerows(groups)
print(json.dumps({'verification':v,'groups':groups},indent=2))
