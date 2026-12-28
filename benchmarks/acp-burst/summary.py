import json
import sys
from pathlib import Path
from statistics import median

lines = Path(sys.argv[1]).read_text().splitlines()
records = [json.loads(line[8:]) for line in lines if line.startswith('::orx:: ')]
rows = [r['m'] for r in records if r.get('row')=='delivery']
inputs = [line.split() for line in lines if line.startswith('INPUT ')]
blocks = 1 if '--smoke' in sys.argv else 6
labels = ['candidate','acp','batch']
orders = ['012','210','120','021','201','102']
cases = {'coarse':(16,1024),'fine':(256,64),'long':(256,1024),'thought':(256,64),'tool':(256,64)}
assert len(rows)==len(inputs)==blocks*15
assert [r['step'] for r in records if r.get('phase')=='setup']==list(range(10))
assert [r['step'] for r in records if r.get('phase')=='measure']==list(range(1+len(rows)))
assert [r['m']['verified'] for r in records if 'verified' in r.get('m',{})]==list(range(1,1+len(rows)))
for i,(row,info) in enumerate(zip(rows,inputs,strict=True)):
    block,index = divmod(i,15)
    visit,order = divmod(index,3)
    pos = (block+visit)%5
    arm = labels[int(orders[(block+pos)%6][order])]
    assert (row['block'],row['order'],row['label'],row['shape'])==(block,order,arm,list(cases)[pos])
    assert (row['n'],row['size'])==cases[row['shape']]
    assert row['correct']==1 and 3<=row['frames']<=row['n']+1
    if arm!='batch':
        assert row['frames']==row['n']+1 and row['largest']==1
    assert 1<=row['largest']<=64 and row['largest']*row['size']<=65536
    assert row['wire']>row['n']*row['size'] and row['done']>=row['last']>=row['first']>0
    assert min(row[k] for k in ('cpu','ready','rssBefore','rssAfter','p95'))>=0
    assert info[1:4]==[str(i),row['shape'],arm] and len(info[4])==64
    row['rssChange']=row['rssAfter']-row['rssBefore']
    row['finish']=row['done']-row['last']
assert len({x[4] for x in inputs if x[2]!='long'})==1
assert len({x[4] for x in inputs})==2
print('Verified',len(rows),'replies and',sum(r['frames'] for r in rows),'frames')
for shape in cases:
    print(shape,'metric original dedup batch original/batch dedup/batch wins_vs_dedup pairs dedup/batch_ratios')
    cells = [[r for r in rows if r['label']==label and r['shape']==shape] for label in labels]
    if blocks==6:
        assert all(sorted(r['order'] for r in cell)==[0,0,1,1,2,2] for cell in cells)
    for key in ('done','last','first','finish','p95','cpu','wire','frames','largest','loadStart','loadEnd','ready','rssBefore','rssAfter','rssChange'):
        cols = [[r[key] for r in cell] for cell in cells]
        def ratios(col):
            return [x/y for x,y in zip(col,cols[2],strict=True) if min(x,y)>0 and key!='rssChange']
        def ratio(col):
            v=ratios(col)
            return round(median(v),3) if len(v)==blocks else 'n/a'
        print(key,*(round(median(v),2) for v in cols),ratio(cols[0]),ratio(cols[1]),sum(x>y for x,y in zip(*cols[1:],strict=True)),blocks,[round(r,3) for r in ratios(cols[1])])
