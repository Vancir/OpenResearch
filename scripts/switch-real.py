import json,sys
from statistics import median
from collections import Counter
from pathlib import Path

data=[json.loads(line[7:]) for line in Path(sys.argv[1]).read_text().splitlines() if line.startswith("SWITCH ")]
rows={(x['j'],x['key']):x for x in data}
N=int(sys.argv[2]) if len(sys.argv)>2 else 12
assert len(rows)==len(data)==N*5
def samples(k,stage):
    return [rows[j,k][stage] for j in range(N)]
def med(v):
    return round(median(v),2)
for k in ('p2','live','index','compact','both'):
    for stage in ('first','button','repeat'):
        xs=samples(k,stage)
        branch=[[r for r in x['resources'] if r['path']=='branch'] for x in xs]
        assert all(len(r)==1 for r in branch)
        sizes=[sum(r['bytes'] for r in x['resources'] if r['path']!='branch') for x in xs]
        print(k,stage,'p50',med(x['elapsed'] for x in xs),'branchEnd',med(r[0]['finish'] for r in branch),'historyBytes',Counter(sizes),'fetches',Counter(len(x['reads']) for x in xs))
        if all(len(x['reads'])==1 for x in xs):
            print('  from start to fetch, header, JSON ready, then to visible',*[med(x['reads'][0][p] for x in xs) for p in ('start','headers','decoded')],med(x['elapsed']-x['reads'][0]['decoded'] for x in xs))
for j in range(N):
    for a,b in [('live','index'),('compact','both')]:
        assert rows[j,a]['html']==rows[j,b]['html']
for a,b in [('live','index'),('live','compact'),('compact','both'),('index','both'),('live','both'),('p2','both')]:
  for stage in ('first','button','repeat'):
    change=[y['elapsed']-x['elapsed'] for x,y in zip(samples(a,stage),samples(b,stage))]
    print(a,'to',b,stage,'delta ms',med(change),'faster',sum(d<0 for d in change),'of',N)
