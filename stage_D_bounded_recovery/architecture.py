"""Vector architecture diagram derived from the actual Study D implementation."""
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch, FancyArrowPatch
from matplotlib.text import Text

OUT=Path(__file__).resolve().parent/'figures'
OUT.mkdir(parents=True,exist_ok=True)
plt.rcParams.update({'font.family':'DejaVu Sans','pdf.fonttype':42,'ps.fonttype':42})
fig,ax=plt.subplots(figsize=(7.16,3.14))
fig.subplots_adjust(0,0,1,1);ax.set(xlim=(0,100),ylim=(0,46));ax.axis('off')
checks=[]
def box(x,y,w,h,label,fill='#FFFFFF',size=8,edge='#65778A',weight='normal'):
    p=FancyBboxPatch((x,y),w,h,boxstyle='round,pad=0.12,rounding_size=0.6',facecolor=fill,edgecolor=edge,linewidth=.8)
    ax.add_patch(p);t=ax.text(x+w/2,y+h/2,label,ha='center',va='center',fontsize=size,color='#182A3B',weight=weight,linespacing=1.25);checks.append((p,t))
def lane(y,h,title,fill):
    p=FancyBboxPatch((.8,y),98.4,h,boxstyle='round,pad=0.12,rounding_size=.7',facecolor=fill,edgecolor='#AEBECA',linewidth=.7)
    ax.add_patch(p);ax.text(2.4,y+h-1.25,title,fontsize=8.2,weight='bold',color='#304B62',va='top')
def arrow(a,b,label=None,pos=None,double=False,color='#3A647E',dashed=False):
    p=FancyArrowPatch(a,b,arrowstyle='<->'if double else '->',mutation_scale=9,linewidth=.95,color=color,linestyle='--'if dashed else '-')
    ax.add_patch(p)
    if label:ax.text(*pos,label,ha='center',va='center',fontsize=6.7,color=color,bbox={'facecolor':'white','edgecolor':'none','pad':.65})

lane(34,11,'CLIENT / DRIVER PROCESS  |  one physical host','#EEF4F9')
box(3,35.5,25,5.8,'Workload driver\noperations + demand schedule','#FFFFFF',7.4)
box(33,35.5,28,5.8,'Interested clients\ninstall current required version','#E2F0F7',7.7)
box(70,35.5,27,5.8,'Deferred / returning clients\nretain base version; reconnect','#F5EFE4',7.6)

lane(13,17,'AUTHORITATIVE SERVICE PROCESS','#F3F6F8')
box(3,19,21,7.5,'Single writer + SQLite\nversioned current board','#E2EDF6',7.8)
box(32,19,20,7.5,'Delivery policy\nB: all  |  T/TF: interested\nL/R/F: hint, then pull','#E7F2ED',7.1)
box(60,20,10.8,5.3,'Log\nL','#F7EBD9',7.5)
box(73,20,10.8,5.3,'Row index\nB / T / R','#EDE5F1',7.1)
box(86,20,10.8,5.3,'Field index\nF / TF','#DEEFE8',7.1)
ax.text(78.3,27.1,'Recovery state: same encoded-byte allowance K',ha='center',fontsize=7.5,weight='bold',color='#304B62')
ax.text(78.3,18.1,'Covered base: net patch  |  expired base: snapshot',ha='center',fontsize=6.7,color='#304B62')
ax.plot([13.5,13.5,1.8,1.8],[35.5,32.1,32.1,23],color='#3A647E',linewidth=.95)
arrow((1.8,23),(3,23))
ax.text(8,32.1,'commit request',ha='center',va='center',fontsize=6.7,color='#3A647E',bbox={'facecolor':'white','edgecolor':'none','pad':.65})
arrow((46,35.5),(46,26.5),'interest / updates',(46,32.1),double=True)
arrow((83.5,35.5),(83.5,28.3),'base / recovery',(83.5,32.1),double=True)
arrow((24,23),(32,23),'operation',(28,24.8))
arrow((52,23),(59.7,23),'catch-up',(55.8,24.8),double=True)
ax.plot([13.5,13.5,77.7],[19,15.3,15.3],color='#3A647E',linewidth=.9)
arrow((77.7,15.3),(77.7,17.3))
ax.text(44,15.3,'reuse current row / field values',ha='center',va='center',fontsize=6.8,color='#3A647E',bbox={'facecolor':'#F3F6F8','edgecolor':'none','pad':1})

lane(.7,9,'EVIDENCE AND ANALYSIS  |  instrumentation excluded from synchronization bytes','#F6F4EF')
box(3,1.8,27,4.5,'Frame traces + commit records\nversions, timings, retained bytes','#FFFFFF',7.2)
box(36,1.8,28,4.5,'Independent replay and checks\nstate, traffic, memory, deadlines','#FFFFFF',7.2)
box(70,1.8,27,4.5,'Five-trial summaries\ntraffic, p95, CPU, uncertainty','#FFFFFF',7.2)
arrow((30,4),(36,4));arrow((64,4),(70,4))
arrow((16.5,13),(16.5,9.7),dashed=True)
ax.text(49,11.3,'raw observations; no protocol-helper imports in the verifier',ha='center',va='center',fontsize=6.9,color='#536575')

fig.canvas.draw();renderer=fig.canvas.get_renderer()
for patch,label in checks:
    a=patch.get_window_extent(renderer);b=label.get_window_extent(renderer)
    assert a.contains(b.x0,b.y0)and a.contains(b.x1,b.y1),label.get_text()
for t in fig.findobj(match=Text):
    if t.get_visible() and t.get_text():
        b=t.get_window_extent(renderer);assert b.x0>=0 and b.y0>=0 and b.x1<=fig.bbox.width and b.y1<=fig.bbox.height,t.get_text()
for ext in ['pdf','svg','png']:fig.savefig(OUT/f'architecture_layers.{ext}',dpi=240,facecolor='white')
print(OUT/'architecture_layers.pdf')
