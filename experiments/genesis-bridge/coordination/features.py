"""Offline feature extraction; run in the same model directory as bridge.py."""
import hashlib, json, itertools, time
from pathlib import Path
import torch
from tokenizers import Tokenizer
from transformers import AutoModelForCausalLM

torch.set_num_threads(5)
names = ['sales', 'finance', 'support', 'code']
# Columns: forward to first, forward to second, stop. All ordered team pairs per template.
groups = [
    ('Use {a}, not {b}.', 'Avoid {a}, use {b}.', 'Avoid {a} and {b}.'),
    ('Assign {a}. Reject {b}.', 'Reject {a}. Assign {b}.', 'Reject {a}. Reject {b}.'),
    ('Send to {a} instead of {b}.', 'Replace {a} with {b}.', 'Send to neither {a} nor {b}.'),
    ('交给 {a}，不要给 {b}。', '不要给 {a}，交给 {b}。', '不要给 {a}，也不要给 {b}。'),
    ('选 {a}，排除 {b}。', '排除 {a}，选 {b}。', '排除 {a} 和 {b}。'),
    ('{a} approved; {b} denied.', '{a} denied; {b} approved.', '{a} denied; {b} denied.'),
    ('Choose {a}; skip {b}.', 'Skip {a}; choose {b}.', 'Skip both {a} and {b}.'),
    ('Keep {a}. Do not use {b}.', 'Do not use {a}. Keep {b}.', 'Do not use {a} or {b}.'),
    ('分配给 {a}，禁止分配给 {b}。', '禁止分配给 {a}，分配给 {b}。', '禁止分配给 {a} 和 {b}。'),
    ('由 {a} 处理，别找 {b}。', '别找 {a}，由 {b} 处理。', '{a} 和 {b} 都别找。'),
]
rows=[(g,text.format(a=a,b=b),y) for g,group in enumerate(groups)
      for a,b in itertools.permutations(names,2) for y,text in enumerate(group)]
assert len(set(s for _,s,_ in rows))==360
hashes=['ebfa4e2f18696ebd83716a0d39fe2c025f2ff8483f72a83ca59c475692fc9d15',
        '5af571cbf074e6d21a03528d2330792e532ca608f24ac70a143f6b369968ab8c']
@torch.no_grad()
def extract(folder,expected):
    assert hashlib.sha256((folder/'model.safetensors').read_bytes()).hexdigest()==expected
    model=AutoModelForCausalLM.from_pretrained(folder,local_files_only=True).eval().requires_grad_(False)
    tok=Tokenizer.from_file(str(folder/'tokenizer.json'))
    inputs=[torch.tensor(tok.encode(s,add_special_tokens=False).ids) for _,s,_ in rows]
    output=[]
    for start in range(0,len(inputs),24):
        seq=inputs[start:start+24]
        ids=torch.nn.utils.rnn.pad_sequence(seq,batch_first=True)
        h=model.base_model(ids,use_cache=False).last_hidden_state
        output.extend(torch.cat((v[len(q)-1],v[:len(q)].mean(0))) for q,v in zip(seq,h))
    return torch.stack(output)
if __name__=='__main__':
    for i,path in enumerate(['sender','.']):
        start=time.monotonic()
        x=extract(Path(path),hashes[i])
        torch.save(x,f'features{i}.pt')
        print(path,x.shape,round(time.monotonic()-start,2),flush=True)
    Path('samples.json').write_text(json.dumps(rows,ensure_ascii=False))
