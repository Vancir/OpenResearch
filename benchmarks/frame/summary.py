import json
import sys
from pathlib import Path
from statistics import median

raw = Path(sys.argv[1]).read_text().splitlines()
records = [json.loads(line[8:]) for line in raw if line.startswith('::orx:: ')]
rows = [row['m'] for row in records if row.get('row') == 'render']
arms = ('normalized', 'prose')
cases = [('short',24,2048), ('paragraph',320,1024), ('chinese',80,4096),
         ('paragraphs',80,4096), ('mixed',80,4096), ('boundary',65,16384)]
smoke = '--smoke' in sys.argv[2:]
if not smoke:
    cases = [case for case in cases if (case[0]=='boundary') == ('--boundary' in sys.argv[2:])]
blocks = 1 if smoke else 6
assert len(rows) == len(cases)*len(arms)*blocks
assert [r['m']['verified'] for r in records if 'verified' in r.get('m',{})] == list(range(1,len(rows)+1))
for i, row in enumerate(rows):
    block, visit = divmod(i,2*len(cases))
    shape,n,size = cases[(visit//2+block)%len(cases)]
    assert row['block'] == block and row['index'] == i and row['correct'] == 1
    assert row['label'] == arms[(block+visit)%2] and row['shape'] == shape
    assert (row['n'],row['size']) == (5 if smoke and shape!='boundary' else n,size)
    assert ('stableTail' in row) == ('sendToStable' in row) == bool(row['stableVisible'])
    assert row['stableVisible'] in (0,1) and row['down'] >= row['n']*size

print('Verified',len(rows),'replies in',blocks,'blocks')
for shape,_,_ in cases:
    a,b = [[r for r in rows if r['label']==arm and r['shape']==shape] for arm in arms]
    print(shape,'visible by arm',*[sum(r['stableVisible'] for r in cell) for cell in (a,b)],'of',blocks)
    print('metric normalized prose paired_ratio wins pairs')
    for key in ('sendToStable','stableTail','first','p95gap','updates','blocked','longTasks','longest','startup','sendToLast','tail','emit','markerRTT','down'):
        pairs = [(x[key],y[key]) for x,y in zip(a,b,strict=True) if key in x and key in y]
        if not pairs:
            print(key,'unavailable')
            continue
        ratios = [x/y for x,y in pairs if min(x,y)>0]
        ratio = round(median(ratios),3) if len(ratios)==len(pairs) else 'n/a'
        print(key,*(round(median(col),2) for col in zip(*pairs)),ratio,sum(x>y for x,y in pairs),len(pairs))
