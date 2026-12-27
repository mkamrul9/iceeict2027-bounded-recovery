"""Extract sprint issues and field changes from the public TAWOS SQL dump.

Usage: python extract_tawos.py TAWOS.sql.zip tawos.pkl
Then:  python build_traces.py tawos.pkl traces
Dataset: https://doi.org/10.5522/04/21308124 (version 1.1)
"""
import zipfile,sys,re,time,pickle,threading
from concurrent.futures import ProcessPoolExecutor
V=rb"(NULL|-?[\d.]+|'[^'\\]*(?:\\.[^'\\]*)*')"
CL=re.compile(rb"\("+rb",".join([V]*10)+rb"\)[,;]",re.S); IS=re.compile(rb"\("+rb",".join([V]*30)+rb"\)[,;]",re.S); SP=re.compile(rb"\("+rb",".join([V]*9)+rb"\)[,;]",re.S)
ESC={b'n':b'\n',b'r':b'\r',b't':b'\t',b'0':b'\0',b'b':b'\b',b'Z':b'\x1a'}
def d(x):
    if x==b'NULL': return None
    if x[:1]==b"'": return re.sub(rb'\\(.)',lambda m:ESC.get(m[1],m[1]),x[1:-1],flags=re.S).decode('utf8','replace')
    return float(x) if b'.' in x else int(x)
def clean(x):
    x=d(x)
    return x[1:-1] if x and len(x)>1 and x[0]=='"' and x[-1]=='"' else x
FIELDS={b"'summary'":'title',b"'description'":'description',b"'status'":'status',b"'priority'":'priority',b"'assignee'":'assignee',b"'story points'":'points'}
KEEP=set()
def init(k):
    global KEEP; KEEP=k
def changes(l):
    n=0;out=[]
    for m in CL.finditer(l,l.index(b' VALUES ')):
        n+=1; f=FIELDS.get(m[2].lower())
        if f and m[10]!=b'NULL' and int(m[10]) in KEEP: out.append((int(m[10]),d(m[8]),int(m[1]),f,d(m[5]),d(m[6]),None if m[9]==b'NULL' else int(m[9])))
    return n,out
def issues(l):
    n=0;out=[]
    for m in IS.finditer(l,l.index(b' VALUES ')):
        n+=1
        if m[30]!=b'NULL': out.append(dict(id=int(m[1]),key=d(m[3]),title=clean(m[5]),description=clean(m[6]),priority=d(m[10]),status=d(m[11]),created=d(m[13]),points=d(m[17]),assignee=d(m[28]),project=int(m[29]),sprint=int(m[30])))
    return n,out
def run(path,table,fn,keep,stop):
    t=time.time(); sem=threading.Semaphore(24); total=0; res=[]; futs=[]
    z=zipfile.ZipFile(path); m=next(f for f in z.infolist() if f.filename.lower().endswith('.sql')); tag=b'INSERT INTO `'+table+b'`'; sprints=[]; seen=False
    with ProcessPoolExecutor(6,initializer=init,initargs=(keep,)) as ex, z.open(m) as s:
        for l in s:
            if l.startswith(tag):
                seen=True; sem.acquire(); f=ex.submit(fn,l); f.add_done_callback(lambda _:sem.release()); futs.append(f)
            elif l.startswith(b'INSERT INTO `Sprint`'): sprints=[tuple(d(x) for x in q.groups()) for q in SP.finditer(l,l.index(b' VALUES '))]
            elif seen and stop and l.startswith(b'CREATE TABLE'): break
        for f in futs: n,o=f.result(); total+=n; res+=o
    print(table,'rows parsed',total,'kept',len(res),round(time.time()-t),'s',flush=True); return res,sprints
if __name__=='__main__':
    p,out=sys.argv[1:3]
    iss,sprints=run(p,b'Issue',issues,set(),False)
    log,_=run(p,b'Change_Log',changes,{i['id'] for i in iss},True)
    pickle.dump(dict(issues=iss,sprints=sprints,log=log),open(out,'wb')); print('sprints',len(sprints))
