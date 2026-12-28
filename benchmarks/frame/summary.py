import json
import sys
from pathlib import Path
from statistics import median

raw = Path(sys.argv[1]).read_text().splitlines()
records = [json.loads(line[8:]) for line in raw if line.startswith('::orx:: ')]
rows = [row['m'] for row in records if row.get('row') == 'render']
arms = ('prose', 'append')
cases = [('short',24,2048), ('paragraph',320,1024), ('spaces',320,1024),
         ('words',320,1024), ('chinese',80,4096), ('mixed',80,4096)]
smoke = '--smoke' in sys.argv[2:]
blocks = 1 if smoke else 4
sources = [line.split() for line in raw if line.startswith('INPUT ')]
assert len(rows)==len(sources)
assert len({s[4] for s in sources if s[2] in ('paragraph','spaces','words')})==1
assert len(rows) == len(cases)*len(arms)*blocks
assert [r['m']['verified'] for r in records if 'verified' in r.get('m',{})] == list(range(1,len(rows)+1))
for i, row in enumerate(rows):
    block, visit = divmod(i,2*len(cases))
    shape,n,size = cases[(visit//2+block)%len(cases)]
    assert row['block'] == block and row['index'] == i and row['correct'] == 1
    assert row['label'] == arms[(block+visit)%2] and row['shape'] == shape
    if smoke:
        n=5
    assert (row['n'],row['size']) == (n,size)
    _,idx,kind,arm,digest,spaces = sources[i]
    assert int(idx)==i and kind==shape and arm==row['label']
    assert int(spaces)=={'spaces':n//2,'words':n-1}.get(kind,0)
    assert digest==sources[i//2*2][4]
    assert ('stableTail' in row) == ('sendToStable' in row) == bool(row['stableVisible'])
    assert row['stableVisible'] in (0,1) and min(row['layoutMs'],row['scriptMs'],row['replacements'])>=0

print('Verified',len(rows),'replies in',blocks,'blocks')
for shape,_,_ in cases:
    a,b = [[r for r in rows if r['label']==arm and r['shape']==shape] for arm in arms]
    print(shape,'visible by arm',*[sum(r['stableVisible'] for r in cell) for cell in (a,b)],'of',blocks)
    print('metric prose append paired_ratio wins pairs')
    for key in ('sendToStable','stableTail','first','p95gap','updates','blocked','longTasks','longest','startup','sendToLast','tail','emit','markerRTT','layoutMs','scriptMs','replacements'):
        pairs = [(x[key],y[key]) for x,y in zip(a,b,strict=True) if key in x and key in y]
        if not pairs:
            print(key,'unavailable')
            continue
        ratios = [x/y for x,y in pairs if min(x,y)>0]
        ratio = round(median(ratios),3) if len(ratios)==len(pairs) else 'n/a'
        print(key,*(round(median(col),2) for col in zip(*pairs)),ratio,sum(x>y for x,y in pairs),len(pairs))
