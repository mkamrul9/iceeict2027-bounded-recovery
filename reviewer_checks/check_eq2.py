"""Compare the ordering given by Eq. (2) with the measured session traffic (F vs R)."""
import json
from pathlib import Path
from analyze_revision import load,ROOT
def main():
    rows=load(ROOT/'data/trace');g={(r['trace'],r['budget'],r['mode']):r for r in rows};agree=0;out=[]
    for t in sorted({r['trace'] for r in rows}):
        S=g[(t,384,'L')]['sizes']['coverage']   # L never stays covered at 384 B, so its resets sample every demand point
        for b in (384,512,2048):
            F,R=g[(t,b,'F')],g[(t,b,'R')];lhs=F['p']*(S-F['sizes'].get('patch',0));rhs=R['p']*(S-R['sizes']['patch'])
            same=(lhs>rhs)==(F['kib']<R['kib']);agree+=same;out.append(dict(trace=t,budget=b,pF=F['p'],pR=R['p'],PF=F['sizes'].get('patch'),PR=R['sizes']['patch'],S=S,lhs=lhs,rhs=rhs,agrees=same,changePct=100*(F['kib']/R['kib']-1)))
            print(t,b,'pF %.2f pR %.2f PF %.0f PR %.0f S %.0f lhs %.0f rhs %.0f F vs R %+.1f%% agrees %s sizeResets F%d R%d'%(F['p'],R['p'],F['sizes'].get('patch',0),R['sizes']['patch'],S,lhs,rhs,out[-1]['changePct'],same,F['size'],R['size']))
    print('agrees in',agree,'of',len(out));(ROOT/'eq2_check.json').write_text(json.dumps(out,indent=1))
if __name__=='__main__':main()
