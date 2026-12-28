import json
import sys
from pathlib import Path
from statistics import median

lines = Path(sys.argv[1]).read_text().splitlines()
records = [json.loads(line[8:]) for line in lines if line.startswith('::orx:: ')]
rows = [r['m'] for r in records if r.get('row')=='delivery']
inputs = [line.split() for line in lines if line.startswith('INPUT ')]
blocks = 1 if '--smoke' in sys.argv else 6
labels = ['overflow','multi']
orders = ['01','10']
cases = {'plain':(256,64),'thought':(256,64),'tool':(256,64),'large':(128,2048)}
assert len(rows)==len(inputs)==blocks*8
assert [r['step'] for r in records if r.get('phase')=='setup']==list(range(7))
assert [r['step'] for r in records if r.get('phase')=='measure']==list(range(1+len(rows)))
assert [r['m']['verified'] for r in records if 'verified' in r.get('m',{})]==list(range(1,1+len(rows)))
for i,(row,info) in enumerate(zip(rows,inputs,strict=True)):
    block,index = divmod(i,8)
    visit,order = divmod(index,2)
    pos = (block+visit)%4
    arm = labels[int(orders[(block+pos)%2][order])]
    assert (row['block'],row['order'],row['label'],row['shape'])==(block,order,arm,list(cases)[pos])
    assert (row['n'],row['size'])==cases[row['shape']]
    assert row['correct']==1 and row['frames']==row['n']+1
    cached=arm=='multi' and row['shape']!='plain'
    assert row['appends']==(row['n'] if cached or row['shape']=='plain' else 0)
    assert (row['headBytes']>0)==cached
    if cached and row['shape']=='large':
        assert row['headBytes']>=30000
    assert row['wire']>row['n']*row['size'] and row['done']>=row['last']>=row['first']>0
    assert min(row[k] for k in ('cpu','ready','rssBefore','rssAfter','p95'))>=0
    assert info[1:4]==[str(i),row['shape'],arm] and len(info[4])==64
    row['rssChange']=row['rssAfter']-row['rssBefore']
    row['finish']=row['done']-row['last']
assert len({x[4] for x in inputs if x[2]!='large'})==1
assert len({x[4] for x in inputs})==2
print('Verified',len(rows),'replies and',sum(r['frames'] for r in rows),'frames')
for shape in cases:
    print(shape,'metric overflow multi paired_ratio wins pairs ratios')
    cells = [[r for r in rows if r['label']==label and r['shape']==shape] for label in labels]
    if blocks==6:
        assert all(sorted(r['order'] for r in cell)==[0,0,0,1,1,1] for cell in cells)
    for key in ('done','last','first','finish','p95','cpu','wire','frames','headBytes','appends','loadStart','loadEnd','ready','rssBefore','rssAfter','rssChange'):
        cols = [[r[key] for r in cell] for cell in cells]
        def ratios(col):
            return [x/y for x,y in zip(col,cols[1],strict=True) if min(x,y)>0 and key!='rssChange']
        def ratio(col):
            v=ratios(col)
            return round(median(v),3) if len(v)==blocks else 'n/a'
        print(key,*(round(median(v),2) for v in cols),ratio(cols[0]),sum(x>y for x,y in zip(*cols,strict=True)),blocks,[round(r,3) for r in ratios(cols[0])])
