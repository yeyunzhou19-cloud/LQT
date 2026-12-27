"""Five rotations of the template holdout. Every template tested twice."""
import sys, subprocess, json, statistics
from pathlib import Path

runs=[]
for i in range(0,10,2):
    out=Path(f'fold{i}.json')
    if i==0:
        out=Path('results.json')
    else:
        subprocess.run([sys.executable,'evaluate.py',str(i)],check=True,stdout=subprocess.DEVNULL)
    runs.append(json.loads(out.read_text())['summary'])
summary={}
for key in runs[0]:
    scores=[r[key]['accuracy_pct'] for r in runs]
    summary[key]=dict(fold_accuracy_pct=scores,mean_pct=round(statistics.mean(scores),2),
                      unsafe_pct=round(statistics.mean(r[key]['unsafe'] for r in runs)*100/48,2))
print(json.dumps(summary))
Path('robustness.json').write_text(json.dumps(summary,indent=2)+'\n')
