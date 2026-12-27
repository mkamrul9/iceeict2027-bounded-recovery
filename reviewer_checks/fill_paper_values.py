"""Compute every number added in the revision from verified data and fill the LaTeX tokens."""
import json,statistics as st,sys
from pathlib import Path
R=Path(__file__).resolve().parent;D=Path(sys.argv[1]) if len(sys.argv)>1 else R.parent.parent/'stage_D_bounded_recovery'
def kib(folder):
    v=json.loads((folder/'verification.json').read_text());assert v['verified'];b={p['id']:p['budget'] for p in json.loads((folder/'design.json').read_text())['plans']};g={}
    for s in v['summaries']:
        if 'fields-gap8' in s['name'] or 'trace-gap8' in s['name']:g.setdefault((b[s['id']],s['mode']),[]).append(s['sessionBytes'])
    assert all(len(x)==5 for x in g.values());return {k:st.mean(x) for k,x in g.items()}
def cover(folder,mode):
    g={}
    for p in json.loads((folder/'design.json').read_text())['plans']:
        if p['mode']==mode and p['gap']==8 and p['workload'] in('fields','recorded'):
            s=json.loads((folder/p['id']/'result.json').read_text())['stats'];g.setdefault(p['budget'],[]).append(s['patch']/(s['patch']+s['coverageReset']))
    return {b:st.mean(v) for b,v in g.items()}
def change(m,b):return 100*(m[(b,'PULL_FIELD')]/m[(b,'PULL_ROW')]-1)
off={**kib(D/'data/main'),**kib(D/'data/budget-probe')};pf={**cover(D/'data/main','PULL_FIELD'),**cover(D/'data/budget-probe','PULL_FIELD')}
E=R/'data';sets=dict(NC=kib(E/'deflate-no-takeover'),C=kib(E/'deflate-takeover'),tO=kib(E/'trace'),tNC=kib(E/'trace-deflate-no-takeover'),tC=kib(E/'trace-deflate'));tp=cover(E/'trace','PULL_FIELD')
sign=lambda x:f'${x:+.2f}$'
checks=[]
for b,l in((384,'384 B'),(512,'512 B'),(2048,'2 KiB')):
    checks.append(' & '.join([l,f'{pf[b]:.2f}',sign(change(off,b)),sign(change(sets['NC'],b)),sign(change(sets['C'],b)),f'{tp[b]:.2f}',sign(change(sets['tO'],b)),sign(change(sets['tNC'],b)),sign(change(sets['tC'],b))])+'\\\\')
c={(x['rows'],x['fields']):x for x in json.loads((R/'crossover.json').read_text())}
cross=[f'{n} & '+' & '.join(f"{c[(n,f)]['K_R']/1024:.2f}\\,/\\,{c[(n,f)]['K_F']/1024:.2f}" for f in(1,3,6))+'\\\\' for n in(24,96,384)]
ed=[x['editors'] for x in json.loads((R/'traces/index.json').read_text())]
values={'CHECKS':'\n'.join(checks),'CROSS':'\n'.join(cross),'CTX2048':f"{-change(sets['C'],2048):.2f}",'CTX384':f"{change(sets['C'],384):.2f}",'EDITORS':f'{min(ed)}--{max(ed)}',
 'NCTEXT':f"changes little: F used {-change(sets['NC'],2048):.2f}\\% less than R at 2 KiB and {change(sets['NC'],384):.2f}\\% more at 384 bytes"}
(R/'paper_values_revision.json').write_text(json.dumps(values,indent=1));print(json.dumps(values,indent=1))
if len(sys.argv)>2:
    p=Path(sys.argv[2]);s=p.read_text(encoding='utf8')
    for k,v in values.items():s=s.replace(f'@@{k}@@',v)
    assert '@@' not in s;p.write_text(s,encoding='utf8',newline='\n')
