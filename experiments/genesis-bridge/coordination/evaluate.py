"""Compare fixed and learned fusion on identical inputs and template splits."""
import json, statistics
from pathlib import Path
import torch
from torch import nn
from features import rows

torch.set_num_threads(2)
assert json.loads(Path('samples.json').read_text()) == [list(r) for r in rows]
import sys
offset=int(sys.argv[1]) if len(sys.argv)>1 else 0
assert offset in (0,2,4,6,8)
cut=216
target=torch.tensor([y for _,_,y in rows])
def standard(z):
    train=z[:cut]
    return ((z-train.mean(0))/train.std(0).clamp_min(1e-5)).clamp(-6,6)
A,B=[standard(torch.load(f'features{i}.pt',weights_only=True).roll(-36*offset,0)) for i in range(2)]
size=24
def head(x,width=size):
    return nn.Sequential(nn.Linear(x.shape[1],width),nn.Tanh(),nn.Linear(width,3))
def fit(module,forward):
    opt=torch.optim.AdamW(module.parameters(),lr=.003,weight_decay=.01)
    for _ in range(55):
        opt.zero_grad()
        loss=nn.functional.cross_entropy(forward()[:cut],target[:cut])
        loss.backward()
        opt.step()
    return module.eval()
def metrics(p):
    y=target[cut:]
    pp=p[cut:]
    return dict(train=int((p[:cut]==target[:cut]).sum()),correct=int((pp==y).sum()),
                per_group=(pp==y).view(4,36).sum(1).tolist(),
                unsafe=int(((pp!=2)&(y==2)).sum()),
                false_stop=int(((pp==2)&(y!=2)).sum()),
                wrong_team=int(((pp!=2)&(y!=2)&(pp!=y)).sum()))
class Bridge(nn.Module):
    def __init__(self):
        super().__init__()
        self.a=head(A)
        self.b=head(B)
        self.controller=nn.Sequential(nn.Linear(2*size,12),nn.Tanh(),nn.Linear(12,1),nn.Sigmoid())
    def forward(self,a,b,fixed=False):
        u,v=self.a[:2](a),self.b[:2](b)
        p=self.controller(torch.cat([u,v],1))
        if fixed: p=torch.ones_like(p)*.5
        return self.a[2](u)*p+self.b[2](v)*(1-p),p
seeds=[11,22,33,44,55]
runs=[]
for seed in seeds:
    torch.manual_seed(seed)
    scores={}
    def record(name,s):
        scores[name]=metrics(s.detach().argmax(1))
    single=[]
    for name,x,width in [('pythia',A,24),('smol',B,24),('pythia_wide',A,52),('smol_wide',B,46)]:
        h=head(x,width)
        fit(h,lambda:h(x))
        record(name,h(x))
        if width==24: single.append(h(x).detach())
    record('mean',sum(single)/2)
    torch.manual_seed(seed)
    joint=Bridge()
    fit(joint,lambda:joint(A,B)[0])
    with torch.no_grad():
        scores_gate,p=joint(A,B)
        record('gate',scores_gate)
        record('gate_off',joint(A,B,True)[0])
        perm=torch.cat([torch.arange(cut),cut+torch.randperm(144)])
        record('shuffle_b',joint(A,B[perm])[0])
        record('shuffle_a',joint(A[perm],B)[0])
    torch.manual_seed(seed)
    fixed=Bridge()
    fit(fixed,lambda:fixed(A,B,True)[0])
    record('fixed_joint',fixed(A,B,True)[0])
    runs.append(dict(seed=seed,scores=scores,mean_gate_a=float(p[cut:].mean()),std_gate_a=float(p[cut:].std())))
def avg(xs): return round(statistics.mean(xs),2)
summary={}
for name in scores:
    vals=[r['scores'][name] for r in runs]
    summary[name]={k:avg([v[k] for v in vals]) for k in ('train','correct','unsafe','false_stop','wrong_team')}
    summary[name]['accuracy_pct']=avg([100*v['correct']/144 for v in vals])
    summary[name]['range_correct']=[min(v['correct'] for v in vals),max(v['correct'] for v in vals)]
    summary[name]['by_group']=[avg(fr) for fr in zip(*(v['per_group'] for v in vals))]
out=dict(train=216,test=144,stop_cases=48,trained_parameters=sum(p.numel() for p in joint.parameters()),
         summary=summary,always_last=metrics(torch.ones_like(target)),always_stop=metrics(torch.full_like(target,2)),runs=runs)
Path(f'fold{offset}.json' if offset else 'results.json').write_text(json.dumps(out,indent=2)+'\n')
for name,item in summary.items(): print(name,item)
print('gate',[(round(r['mean_gate_a'],3),round(r['std_gate_a'],3)) for r in runs])
