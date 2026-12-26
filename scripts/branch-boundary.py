from collections import Counter
from pathlib import Path
from statistics import median
import json,sys
lines=Path(sys.argv[1]).read_text().splitlines()
rows=[json.loads(line[5:]) for line in lines if line.startswith('EDGE ')]
tips={(r['key'],r['len']):r for r in (json.loads(line[4:]) for line in lines if line.startswith('TIP '))}
n=int(sys.argv[2]) if len(sys.argv)>2 else 6
lens=[4,65] if n==1 else [4,63,64,65,128,129]
assert len(rows)==2*n*len(lens)
for length in lens:
    paired=[]
    for key in ['p2','both']:
        data=sorted([x for x in rows if x['len']==length and x['key']==key],key=lambda r:r['j'])
        assert [x['j'] for x in data]==list(range(n))
        tip=tips[key,length]
        assert all(abs(r['sum']-sum(r[s]['elapsed'] for s in ['first','back','repeat']))<1e-6 for r in data)
        values=[median(r['open'] for r in data)]+[median(r[k]['elapsed'] for r in data) for k in ['first','back','repeat']]+[median(r['sum'] for r in data)]
        print(length,key,'rows/active/size',tip['rows'],tip['active'],tip['bytes'],'open/first/back/repeat/sum',*[round(v,2) for v in values],'body',Counter(x['bytes'] for x in data))
        paired.append([r['sum'] for r in data])
    dx=[b-a for a,b in zip(*paired)]
    print('median paired change',round(median(dx),2),'wins',sum(d<0 for d in dx),'of',n)
