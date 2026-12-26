from statistics import median
import json,sys,random
from collections import Counter
data=[json.loads(s[7:]) for s in open(sys.argv[1]) if s.startswith('SWITCH ')]
assert len(data)==60
keys=['p2','live','index','compact','both']
paths=['first','button','repeat']
times={}
for k in keys:
 a=sorted((x for x in data if x['key']==k),key=lambda x:x['j'])
 assert [x['j'] for x in a]==list(range(12))
 total=[sum(x[p]['elapsed'] for p in paths) for x in a]
 times[k]=total
 sizes=[sum(x['initial'])+sum(r['bytes'] for p in paths for r in x[p]['resources'] if r['path']!='branch') for x in a]
 for x in a:
  assert all(r['status']==200 for p in paths for r in x[p]['network'])
 print(k,round(median(total),2),round(max(total),2),Counter(sizes),[round(t,1) for t in total])
for k in keys[:-1]:
 ds=[b-a for a,b in zip(times[k],times['both'])]
 g=random.Random(116);boot=sorted(median(g.choices(ds,k=len(ds))) for i in range(20000))
 print('both minus',k,round(median(ds),2),[round(boot[i],2) for i in [500,19499]],sum(d<0 for d in ds))
