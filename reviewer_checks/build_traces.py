"""Build recorded sprint-board traces from an extracted TAWOS subset.

Usage: python build_traces.py tawos.pkl out_dir
The rule is fixed in REVISION_DESIGN.md. Trace files hold issue text, so they are
not redistributed; index.json holds only counts and hashes.
"""
import pickle,sys,json,hashlib,collections
from pathlib import Path
FIELDS=['title','description','status','priority','assignee','points']
COMMITS=96
data=pickle.load(open(sys.argv[1],'rb'));out=Path(sys.argv[2]);out.mkdir(parents=True,exist_ok=True)
issues=collections.defaultdict(list);log=collections.defaultdict(list)
for i in data['issues']:issues[i['sprint']].append(i)
for r in data['log']:log[r[0]].append(r[1:])
for v in log.values():v.sort(key=lambda r:(r[0],r[1]))
def norm(field,x):
    if x is None or x=='':return None
    if field=='points':
        try:return float(x)
        except ValueError:return None
    return str(x)
def build(sprint):
    sid,_,_,_,start,end,_,complete,project=sprint;stop=complete or end
    rows={};ops=[]
    if not start or not stop or not 10<=len(issues[sid])<=200:return None
    for i in issues[sid]:
        history=log[i['id']];first=max(start,i['created'])
        value={f:norm(f,i[f]) for f in FIELDS}
        # Assignee is a user ID in the issue table but a display name in the log.
        names=[r for r in history if r[2]=='assignee'];value['assignee']=norm('assignee',names[-1][4]) if names else (f"user-{i['assignee']}" if i['assignee'] else None)
        for when,_,field,old,new,_ in reversed(history):
            if when>=first:value[field]=norm(field,old)
        if i['created']<start:rows[i['key']]=value
        elif i['created']<=stop:ops.append((i['created'],0,{'kind':'put','id':i['key'],'row':dict(value)}))
        current=dict(value)
        for when,n,field,old,new,who in history:
            if first<=when<=stop and i['created']<=stop:
                new=norm(field,new)
                if new==current[field]:continue
                current[field]=new;ops.append((when,n,{'kind':'set','id':i['key'],'field':field,'value':new},who))
    if len(ops)<COMMITS or not rows:return None
    ops.sort(key=lambda o:(o[0],o[1]))
    return dict(sprint=sid,project=project,start=start,rows=rows,ops=ops)
eligible=collections.defaultdict(list)
for s in data['sprints']:
    if s[8] is None:continue
    t=build(s)
    if t:eligible[t['project']].append(t)
ranked=sorted(eligible,key=lambda p:(-len(eligible[p]),p))
print('eligible sprints per project',{p:len(eligible[p]) for p in ranked})
index=[]
for p in ranked[:5]:
    t=max(eligible[p],key=lambda t:(t['start'],t['sprint']));ops=t['ops'][:COMMITS]
    state={'version':1,'rows':dict(sorted(t['rows'].items()))}
    text=json.dumps({'state':state,'ops':[o[2] for o in ops]},ensure_ascii=False,separators=(',',':'))
    project=next(k.rsplit('-',1)[0] for k in t['rows']);file=f'{project}-{t["sprint"]}.json'
    (out/file).write_text(text,encoding='utf-8')
    sets=[o[2] for o in ops if o[2]['kind']=='set']
    index.append(dict(name=f'{project} sprint {t["sprint"]}',file=file,sha256=hashlib.sha256(text.encode()).hexdigest(),sprintStart=t['start'],firstCommit=ops[0][0],lastCommit=ops[-1][0],startRows=len(state['rows']),boardBytes=len(json.dumps(state,ensure_ascii=False,separators=(',',':')).encode()),commitsAvailable=len(t['ops']),editors=len({o[3] for o in ops if len(o)>3}-{None}),creations=len(ops)-len(sets),fields=dict(collections.Counter(o['field'] for o in sets)),rowsEdited=len({o[2]['id'] for o in ops}),eligibleSprints=len(eligible[p])))
(out/'index.json').write_text(json.dumps(index,indent=2),encoding='utf-8');print(json.dumps(index,indent=1))
