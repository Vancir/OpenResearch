import json
import sys
from pathlib import Path
from statistics import median

raw = Path(sys.argv[1]).read_text().splitlines()
records = [json.loads(line[8:]) for line in raw if line.startswith('::orx:: ')]
rows = [row['m'] for row in records if row.get('row') == 'render']
arms = ('append', 'inline')
cases = [('short',24,2048), ('paragraph',320,1024), ('early',320,1024),
         ('middle',320,1024), ('burst',320,1024), ('chinese',80,4096), ('mixed',80,4096)]
smoke = '--smoke' in sys.argv[2:]
blocks = 1 if smoke else 4
assert [r['step'] for r in records if r.get('phase')=='setup']==list(range(6))
sources = [line.split() for line in raw if line.startswith('INPUT ')]
assert len(rows)==len(sources)
assert len({s[4] for s in sources if s[2] in ('early','burst')})==1
assert len(rows) == len(cases)*len(arms)*blocks
assert [r['m']['verified'] for r in records if 'verified' in r.get('m',{})] == list(range(1,len(rows)+1))
for i, row in enumerate(rows):
    block, visit = divmod(i,2*len(cases))
    shape,n,size = cases[(visit//2+block)%len(cases)]
    assert row['block'] == block and row['index'] == i and row['correct'] == 1
    assert row['label'] == arms[(block+visit+(visit//2+block)%len(cases))%2] and row['shape'] == shape
    if smoke:
        n=5
    assert (row['n'],row['size']) == (n,size)
    _,idx,kind,arm,digest,spaces = sources[i]
    assert int(idx)==i and kind==shape and arm==row['label']
    assert int(spaces)==0
    assert row['interval']==(0 if shape=='burst' else 10)
    row['sendToFirst']=row['startup']+row['first']
    if row['stableVisible']:
        assert row['sendToStable']>=row['sendToLast']>=row['sendToFirst']
        assert abs(row['sendToStable']-row['startup']-row['emit']-row['stableTail'])<0.001
        row['tailLower']=max(0,row['stableTail']-row['markerRTT'])
    assert digest==sources[i//2*2][4]
    assert ('stableTail' in row) == ('sendToStable' in row) == bool(row['stableVisible'])
    assert row['stableVisible'] in (0,1) and min(row['loadStart'],row['loadEnd'],row['layoutMs'],row['scriptMs'],row['replacements'])>=0

print('Verified',len(rows),'replies in',blocks,'blocks')
for shape,_,_ in cases:
    a,b = [[r for r in rows if r['label']==arm and r['shape']==shape] for arm in arms]
    print(shape,'visible by arm',*[sum(r['stableVisible'] for r in cell) for cell in (a,b)],'of',blocks)
    print('metric append inline paired_ratio base_higher pairs ratios')
    for key in ('sendToStable','stableTail','tailLower','sendToFirst','first','p95gap','updates','blocked','longTasks','longest','startup','sendToLast','tail','emit','markerRTT','layoutMs','scriptMs','replacements','loadStart','loadEnd'):
        pairs = [(x[key],y[key]) for x,y in zip(a,b,strict=True) if key in x and key in y]
        if not pairs:
            print(key,'unavailable')
            continue
        ratios = [x/y for x,y in pairs if min(x,y)>0]
        ratio = round(median(ratios),3) if len(ratios)==len(pairs) else 'n/a'
        print(key,*(round(median(col),2) for col in zip(*pairs)),ratio,sum(x>y for x,y in pairs),len(pairs),
              [round(x[key]/y[key],3) if min(x.get(key,0),y.get(key,0))>0 else None for x,y in zip(a,b,strict=True)])
