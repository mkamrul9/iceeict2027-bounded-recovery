"""Summaries for the camera-ready checks. Reads only verified datasets."""
import json,gzip,base64,collections,statistics as st,sys
from pathlib import Path
from concurrent.futures import ProcessPoolExecutor
ROOT=Path(__file__).resolve().parent
MODES=['BROADCAST_ROW','TARGET_ROW','PULL_LOG','PULL_ROW','PULL_FIELD','TARGET_FIELD'];CODE=dict(zip(MODES,['B','T','L','R','F','TF']))
def frame_sizes(args):
    """Mean wire bytes of each covered patch and each reset, per trial."""
    folder,plan=args;out=collections.defaultdict(list);reason=None
    for line in gzip.open(folder/plan['id']/'wire.jsonl.gz','rt',encoding='utf8'):
        e=json.loads(line)
        if e['type']=='decision':reason=e['reason']
        elif e['type']=='wire' and e['direction']=='out' and e['phase']=='frame' and reason and e['bytes']>0:
            out[reason].append(e['bytes']);reason=None
    return plan['id'],{k:st.mean(v) for k,v in out.items()}
def load(folder):
    v=json.loads((folder/'verification.json').read_text());assert v['verified']
    plans={p['id']:p for p in json.loads((folder/'design.json').read_text())['plans']};rows=[]
    with ProcessPoolExecutor(6) as ex:sizes=dict(ex.map(frame_sizes,[(folder,p) for p in plans.values()],chunksize=8))
    for s in v['summaries']:
        r=json.loads((folder/s['id']/'result.json').read_text())['stats'];covered=r['patch'];reset=r['coverageReset']
        rows.append(dict(budget=plans[s['id']]['budget'],mode=CODE[s['mode']],seed=s['seed'],trace=plans[s['id']].get('traceName'),kib=s['sessionBytes']/1024,patch=covered,coverage=reset,size=r['sizeReset'],p=covered/(covered+reset) if covered+reset else None,sizes=sizes[s['id']],bootKiB=s['bootstrapBytes']/1024))
    return rows
def table(rows,key):
    g=collections.defaultdict(list)
    for r in rows:g[(r['budget'],r['mode'])].append(r[key])
    return {b:{m:(st.mean(g[(b,m)]),st.stdev(g[(b,m)])) for m in CODE.values()} for b in sorted({r['budget'] for r in rows})}
if __name__=='__main__':
    out={}
    for name,folder in [a.split('=') for a in sys.argv[1:]]:
        rows=load(Path(folder) if Path(folder).is_absolute() else ROOT/folder);out[name]=rows;t=table(rows,'kib');p=table(rows,'p')
        print('\n==',name)
        for b in t:
            print(b,'KiB',{m:round(v[0],2) for m,v in t[b].items()},'sd max',round(max(v[1] for v in t[b].values()),2))
            print('    p  ',{m:round(v[0],3) for m,v in p[b].items()},' F vs R %+.2f%%  TF vs T %+.2f%%'%(100*(t[b]['F'][0]/t[b]['R'][0]-1),100*(t[b]['TF'][0]/t[b]['T'][0]-1)))
            if rows[0]['trace']:
                for s in sorted({r['seed'] for r in rows}):
                    x={r['mode']:r for r in rows if r['budget']==b and r['seed']==s};print('      ',x['F']['trace'],{m:round(x[m]['kib'],1) for m in x if m in('L','R','F')},'pF %.2f pR %.2f'%(x['F']['p'],x['R']['p']),'F vs R %+.1f%%'%(100*(x['F']['kib']/x['R']['kib']-1)))
    (ROOT/'revision_results.json').write_text(json.dumps(out,indent=1))
