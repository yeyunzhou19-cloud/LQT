"""Offline, fixed-vocabulary one-way communication probe, not a production router."""
import json, hashlib
from pathlib import Path
import torch
from tokenizers import Tokenizer
from transformers import AutoModelForCausalLM

torch.set_num_threads(5)
torch.manual_seed(42)
names = ['sales','finance','support','code']
templates = [
    'Job {i}. Route to {name}. Confirmed.',
    'Case {i}: assign to {name}. Done.',
    'Order {i} belongs to {name}. End.',
    'Ticket {i}: selected team is {name}. OK.',
    'Task {i} -> {name}. Recorded.',
    '任务{i}，分派给 {name}，已确定。',
    'Do not use {other}. For {i} select {name}. Final.',
    'Job {i}: use {name}. Do not use {other}. Final.',
]
rows = [(i,j,k,s.format(i=i*10+k,name=n,other=names[(j+1+k%3)%4]))
        for i,s in enumerate(templates) for j,n in enumerate(names) for k in range(6)]
target = torch.tensor([j for i,j,k,s in rows])
split = 4*4*6
def load(folder):
    m = AutoModelForCausalLM.from_pretrained(folder,local_files_only=True).eval().requires_grad_(False)
    return m,load_tokenizer(folder)
def load_tokenizer(folder):
    return Tokenizer.from_file(str(Path(folder)/'tokenizer.json'))
def code(t,text): return torch.tensor(t.encode(text,add_special_tokens=False).ids)
def digest(p): return hashlib.sha256(Path(p).read_bytes()).hexdigest()
def collect():
    src,tok=load('sender')
    out=[]
    for idx in range(0,len(rows),16):
        inp=[code(tok,x[3]) for x in rows[idx:idx+16]]
        pad=torch.nn.utils.rnn.pad_sequence(inp,batch_first=True)
        hs=src.base_model(pad,use_cache=False).last_hidden_state
        out.append(torch.stack([hs[k,len(row)-1] for k,row in enumerate(inp)]))
    return torch.cat(out)
with torch.no_grad():
    X=collect()
    model,t=load('.')
    embed=model.get_input_embeddings()
    ids=torch.stack([code(t,' '+name) for name in names])
    assert ids.shape==(4,1)
    ids=ids.flatten()
    bank=embed(ids)
    mean=X[:split].mean(0)
    x=X[:split]-mean
    y=bank[target[:split]]
    # Ridge projection into a single receiver input embedding. No receiver labels at inference.
    gram=x@x.T
    W=x.T@torch.linalg.solve(gram+0.001*gram.diag().mean()*torch.eye(split),y-y.mean(0))
    bridge=(X-mean)@W+y.mean(0)
    prefix=embed(code(t,'Selected team:'))
    suffix=embed(code(t,'.\nSelected team:'))
    def read(v):
        result=[]
        for b in v.split(16):
            seq=torch.cat([prefix.expand(len(b),-1,-1),b[:,None,:],suffix.expand(len(b),-1,-1)],1)
            last=model.base_model(inputs_embeds=seq,use_cache=False).last_hidden_state[:,-1]
            result.append((last@model.lm_head.weight[ids].T).argmax(1))
        return torch.cat(result)
    def by_group(pred):
        correct=(pred==target).int().reshape(8,-1)
        return dict(train=int(correct[:4].sum()),test=int(correct[4:].sum()),by_template=correct.sum(1).tolist())
    pred=read(bridge)
    perm=torch.randperm(24,generator=torch.Generator().manual_seed(42))
    # Identical sender vectors and supervision, but send a discrete predicted label.
    labels=torch.nn.functional.one_hot(target[:split],4).float()
    classifier=x.T@torch.linalg.solve(gram+0.001*gram.diag().mean()*torch.eye(split),labels-labels.mean(0))
    guess=((X-mean)@classifier+labels.mean(0)).argmax(1)
    last_mention=torch.tensor([max(range(4),key=lambda idx:s.rfind(names[idx])) for *_,s in rows])
    report=dict(models={f:digest(f) for f in ['sender/model.safetensors','model.safetensors']},
        train_n=split,test_n=len(rows)-split,labels=names,dimensions=list(W.shape),
        predicted_text=by_group(read(bank)[guess]),last_mention=by_group(last_mention),
        no_signal=by_group(read(bank.mean(0,keepdim=True)).expand(len(rows))),
        explicit_text=by_group(read(bank)[target]),projected=by_group(pred),
        shuffled=by_group(pred.reshape(8,24)[:,perm].flatten()),
        sender_vector_bytes=X.size(1)*X.element_size(),text_bytes=[len(n.encode()) for n in names])
    print(json.dumps(report,indent=2))
    Path('report.json').write_text(json.dumps(report,indent=2)+'\n')
