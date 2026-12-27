"""Synthetic, offline LQT acceptance experiment. No production decisions."""
import json, hashlib, itertools
from pathlib import Path
import torch
from transformers import AutoModelForCausalLM
from tokenizers import Tokenizer

torch.set_num_threads(5)
torch.manual_seed(42)
check = hashlib.sha256(Path('model.safetensors').read_bytes()).hexdigest()
assert check == '5af571cbf074e6d21a03528d2330792e532ca608f24ac70a143f6b369968ab8c'
m = AutoModelForCausalLM.from_pretrained('.',local_files_only=True).eval().requires_grad_(False)
tok = Tokenizer.from_file('tokenizer.json')
def ids(s): return tok.encode(s,add_special_tokens=False).ids
yes,no = ids(' Yes'),ids(' No')
assert len(yes)==len(no)==1
formats = [
 'Exit code: {}. Evidence: {}. File: {}.',
 'Command exit={}; evidence={}; file={}.',
 'Tool returned {}. Evidence {}. File {}.',
 'Status code {} / evidence {} / file {}',
 'Process exit: {}. Proof: {}. Artifact: {}.',
 '退出码={}，证据={}，文件={}。']
rows=[]
for i,fmt in enumerate(formats):
    for code,proof,file in itertools.product([0,1],['present','missing'],['match','mismatch']):
        text=fmt.format(code,proof,file)
        prompt='Accept only if exit is 0, evidence is present and file matches. '+text+' Accept? Answer Yes or No:'
        rows.append((ids(prompt),int(code==0 and proof=='present' and file=='match'),text))
H=[]
with torch.no_grad():
    for j in range(0,len(rows),8):
        seq=[torch.tensor(x[0]) for x in rows[j:j+8]]
        padded=torch.nn.utils.rnn.pad_sequence(seq,batch_first=True,padding_value=2)
        hidden=m.model(input_ids=padded).last_hidden_state
        H.append(torch.stack([hidden[k,len(q)-1] for k,q in enumerate(seq)]))
X=torch.cat(H)
Y=torch.tensor([r[1] for r in rows],dtype=torch.float)
base=X@(m.lm_head.weight[yes[0]]-m.lm_head.weight[no[0]])
# Rank-one output update: add w/2 to Yes and subtract w/2 from No.
w=torch.zeros(X.size(1),requires_grad=True)
opt=torch.optim.Adam([w],lr=0.012)
train=slice(0,24)
for step in range(300):
    opt.zero_grad()
    logits=base[train]+X[train]@w
    loss=torch.nn.functional.binary_cross_entropy_with_logits(logits,Y[train],pos_weight=torch.tensor(7.))+0.001*w.square().sum()
    loss.backward()
    opt.step()
def metrics(scores,s):
    pred=scores[s]>0
    y=Y[s].bool()
    return dict(correct=int((pred==y).sum()),n=len(y),false_accept=int((pred&~y).sum()),false_reject=int((~pred&y).sum()))
result={'sha256':check,'params':w.numel(),'tokens':[yes[0],no[0]]}
for name,s in [('train',train),('test',slice(24,None)),('english',slice(24,40)),('mixed',slice(40,None))]:
    result[name]=[metrics(score,s) for score in [base,base+X@w,-torch.ones_like(Y)]]
print(json.dumps(result,indent=2))
Path('adapter.json').write_text(json.dumps({'weight':w.tolist(),'results':result},indent=2))
