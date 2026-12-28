import json
import sys
from pathlib import Path
from statistics import median
from hashlib import sha256

lines = Path(sys.argv[1]).read_text().splitlines()
records = [json.loads(line[8:]) for line in lines if line.startswith('::orx:: ')]
rows = [r['m'] for r in records if r.get('row') == 'render']
sources = [line.split() for line in lines if line.startswith('INPUT ')]
bundles = [line.split() for line in lines if line.startswith('BUNDLE ')]
smoke = '--smoke' in sys.argv[2:]
blocks = 1 if smoke else 8
cases = [('tinyPaced',4,256,10),('plainBurst',256,64,0),('plainPaced',256,64,10),('mixedBurst',64,1024,0),('mixedPaced',64,1024,10),('longBurst',320,1024,0)]
assert len(sources)==len(bundles)==len(rows)==blocks*21
assert [r['step'] for r in records if r.get('phase')=='setup']==list(range(18))
assert [r['step'] for r in records if r.get('phase')=='measure']==list(range(len(rows)+1))
assert [r['m']['verified'] for r in records if 'verified' in r.get('m',{})]==list(range(1,len(rows)+1))
by_key={}
digests={}
preludes={}
apps={}
def rank(key):
    return sha256(('162253ab/'+key).encode()).hexdigest()

for block in range(blocks):
    shapes=list(dict.fromkeys(r['shape'] for r in rows if r['block']==block))
    assert shapes==sorted((case[0] for case in cases),key=lambda name:rank(f'{block}/{name}'))

def labels(shape):
    if shape.startswith('mixed'):
        return ['base','front','multi','batch','combo']
    return ['base','combo'] if shape=='longBurst' else ['base','multi','combo']

for i,(r,s,b) in enumerate(zip(rows,sources,bundles,strict=True)):
    shape,arm,block=r['shape'],r['label'],r['block']
    assert r['index']==i and block==i//21 and r['correct']==1
    assert s[1:4]==[str(i),shape,arm] and b[1]==arm
    kind=shape.removesuffix('Paced').removesuffix('Burst')
    assert digests.setdefault(kind,s[4])==s[4] and len(s[4])==64
    assert preludes.setdefault(kind=='mixed',s[5])==s[5] and len(s[5])==64
    assert apps.setdefault(arm=='base',b[3])==b[3] and len(b[3])==64
    key=block,shape,arm
    assert key not in by_key
    by_key[key]=r
    assert r['stableVisible'] in (0,1)
    assert ('sendToStable' in r)==('stableTail' in r)==bool(r['stableVisible'])
    assert r['sendToLast']>=r['sendToFirst']>0
    assert r['emit']>=0 and min(r['down'],r['up'])>0
    assert r['readWindow']>0 and all(type(r[k])==int and r[k]>=0 for k in ('peerGets','historyGets','activityGets','httpGets','socketGets'))
    assert r['peerGets']==r['httpGets']+r['socketGets']
    assert min(r['composerWait'],r['newSessionAgent'])>0
    assert r['historyGets']+r['activityGets']<=r['peerGets']
    r['activityPerSecond']=1000*r['activityGets']/r['readWindow']
    assert min(r[k] for k in ['loadStart','loadEnd','layoutMs','scriptMs','remoteCpu','localCpu','serverCompleted','replacements','markerRTT'])>=0
    if r['stableVisible']:
        assert r['sendToStable']>=r['sendToLast']
        assert abs(r['sendToStable']-r['startup']-r['emit']-r['stableTail'])<.001
        r['tailLower']=max(0,r['stableTail']-r['markerRTT'])
assert len(set(digests.values()))==4 and len(set(preludes.values()))==2 and len(set(apps.values()))==2
print('Verified',len(rows),'replies in',blocks,'block' if blocks==1 else 'blocks')
for shape,n,size,pace in cases:
    arms=labels(shape)
    for block in range(blocks):
        order=[r['label'] for r in rows if r['shape']==shape and r['block']==block]
        offset=(block//2)%len(arms)
        shuffled=sorted(arms,key=lambda arm:rank(shape+'/'+arm))
        expected=shuffled[offset:]+shuffled[:offset]
        assert order==(expected[::-1] if block%2 else expected)
        for arm in arms:
            r=by_key[block,shape,arm]
            assert (r['n'],r['size'],r['pace'])==(min(5,n) if smoke else n,size,pace)
    print(shape,'visible', {arm:sum(by_key[b,shape,arm]['stableVisible'] for b in range(blocks)) for arm in arms})
    if smoke:
        continue
    contrasts=[('base','combo')]
    if 'multi' in arms:
        contrasts.extend([('base','multi'),('multi','combo')])
    if 'front' in arms:
        contrasts.extend([('front','multi'),('batch','combo'),('front','batch')])
    for left,right in contrasts:
        print(shape,left,right,'medians pairedRatio wins valid blockRatios')
        for k in ('sendToStable','sendToFirst','serverCompleted','stableTail','tailLower','p95gap','sendToLast','emit','down','up','remoteCpu','localCpu','blocked','longest','scriptMs','layoutMs','updates','startup','markerRTT','loadStart','loadEnd','peerGets','httpGets','socketGets','activityGets','historyGets','readWindow','activityPerSecond','composerWait','newSessionAgent'):
            if not pace and k in ('stableTail','tailLower'):
                continue
            pairs=[(by_key[b,shape,left].get(k),by_key[b,shape,right].get(k)) for b in range(blocks)]
            valid=[p for p in pairs if None not in p]
            if not valid:
                print(k,'unavailable')
                continue
            ratios=[a/b if None not in (a,b) and min(a,b)>0 else None for a,b in pairs]
            ratio=round(median(ratios),3) if None not in ratios else 'n/a'
            print(k,*(round(median(col),3) for col in zip(*valid)),ratio,sum(a>b for a,b in valid),len(valid),
                  [round(x,3) if x is not None else None for x in ratios])
            if k not in ('sendToStable','sendToFirst'):
                continue
            if None in ratios:
                print('INCOMPLETE',shape,left,right,k)
                continue
            order=[by_key[b,shape,left]['index']<by_key[b,shape,right]['index'] for b in range(blocks)]
            assert sum(order)==blocks//2
            print('control-first and candidate-first',*(round(median(x for x,o in zip(ratios,order) if o==first),3) for first in (True,False)))
            if k=='sendToFirst' or shape=='tinyPaced':
                if median(b/a for a,b in pairs)>1.05:
                    print('REGRESSION',shape,left,right,k)
            elif not pace and (left,right)==('base','combo'):
                print('BURST',shape,'met' if median(ratios)>=3 else 'below','3x')
