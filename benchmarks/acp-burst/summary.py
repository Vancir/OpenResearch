import json
import sys
from pathlib import Path
from statistics import median

lines=Path(sys.argv[1]).read_text().splitlines()
records=[json.loads(line[8:]) for line in lines if line.startswith('::orx:: ')]
rows=[r['m'] for r in records if r.get('row')=='delivery']
inputs=[line.split() for line in lines if line.startswith('INPUT ')]
blocks=1 if '--smoke' in sys.argv else 6
labels=['candidate','acp']
shapes=['coarse','fine','long']
expected=[(16,1024),(256,64),(256,1024)]
assert len(rows)==len(inputs)==blocks*6
assert [r['step'] for r in records if r.get('phase')=='setup']==list(range(7))
assert [r['step'] for r in records if r.get('phase')=='measure']==list(range(1+len(rows)))
assert [r['m']['verified'] for r in records if 'verified' in r.get('m',{})]==list(range(1,1+len(rows)))
for i,(row,info) in enumerate(zip(rows,inputs,strict=True)):
    block,index=divmod(i,6)
    visit,order=divmod(index,2)
    pos=(block+visit)%3
    arm=labels[(block+pos+order)%2]
    assert (row['block'],row['order'],row['label'],row['shape'])==(block,order,arm,shapes[pos])
    assert (row['n'],row['size'])==expected[pos]
    assert row['correct']==1 and row['frames']==row['n']+1
    assert row['wire']>row['n']*row['size'] and row['done']>=row['last']>=row['first']>0
    assert min(row[k] for k in ('cpu','ready','rssBefore','rssAfter','p95'))>=0
    assert info[1:4]==[str(i),row['shape'],arm] and len(info[4])==64
    assert row['wire']==rows[i^1]['wire']
    row['rssChange']=row['rssAfter']-row['rssBefore']
    row['finish']=row['done']-row['last']
assert len({x[4] for x in inputs if x[2]!='long'})==1
assert len({x[4] for x in inputs})==2
print('Verified',len(rows),'replies and',sum(r['frames'] for r in rows),'frames')
for shape in shapes:
    print(shape,'metric candidate acp paired_ratio wins pairs ratios')
    a,b=[[r for r in rows if r['label']==label and r['shape']==shape] for label in labels]
    for key in ('done','last','first','finish','p95','cpu','wire','loadStart','loadEnd','ready','rssBefore','rssAfter','rssChange'):
        pairs=[(x[key],y[key]) for x,y in zip(a,b,strict=True)]
        ratios=[x/y for x,y in pairs if min(x,y)>0 and key!='rssChange']
        ratio=round(median(ratios),3) if len(ratios)==blocks else 'n/a'
        print(key,*(round(median(v),2) for v in zip(*pairs)),ratio,sum(x>y for x,y in pairs),len(pairs),[round(v,3) for v in ratios])
for label in labels:
    for key in ('last','done','cpu'):
        groups=[[r[key] for r in rows if r['label']==label and r['shape']==s] for s in shapes]
        print(label,key,'fine/coarse long/fine',*[round(median(y/x for x,y in zip(a,b,strict=True)),3) for a,b in zip(groups,groups[1:])])
