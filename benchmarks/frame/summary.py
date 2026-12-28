import json
import sys
from pathlib import Path
from statistics import median

raw = Path(sys.argv[1]).read_text().splitlines()
records = [json.loads(line[8:]) for line in raw if line.startswith('::orx:: ')]
rows = [row['m'] for row in records if row.get('row') == 'render']
arms = ('remote', 'normalized', 'framed')
seen = set()
orders = []
for i, row in enumerate(rows):
    assert row['index'] == i and row['correct'] == 1
    assert row['label'] in arms
    assert (row['n'], row['size']) == [(24,2048), (320,1024)][i%2]
    assert ('stableTail' in row) == ('sendToStable' in row) == bool(row['stableVisible'])
    key = (i//6, row['label'], row['n'])
    assert key not in seen
    seen.add(key)
    if i%6 == 5:
        order = tuple(r['label'] for r in rows[i-5:i+1:2])
        assert order == tuple(r['label'] for r in rows[i-4:i+1:2])
        assert order not in orders
        orders.append(order)
print('Verified',len(rows),'of 36, balanced blocks',len(orders),'of 6')
for n in [24,320]:
    print('Chunks',n)
    for arm in arms:
        cell = [r for r in rows if r['label']==arm and r['n']==n]
        if not cell:
            continue
        print(arm,'visible',sum(r['stableVisible'] for r in cell),'of',len(cell))
        for metric in ('first','startup','sendToLast','tail','stableTail','sendToStable','p95gap','updates','longTasks','blocked','longest','markerRTT','emit'):
            values = [r[metric] for r in cell if metric in r]
            if values:
                print(metric, round(median(values),2), [round(x,2) for x in values])
    if len(orders) != 6:
        continue
    for old, new in [('remote','normalized'),('normalized','framed'),('remote','framed')]:
        a,b = [[r for r in rows if r['n']==n and r['label']==arm] for arm in (old,new)]
        for key in ['sendToLast','tail','sendToStable','stableTail','first','p95gap']:
            ratios = [x[key]/y[key] for x,y in zip(a,b,strict=True) if min(x.get(key,0),y.get(key,0))>0]
            if ratios:
                print(old,new,key,'paired',len(ratios),'median ratio',round(median(ratios),3),'wins',sum(x>1 for x in ratios))
