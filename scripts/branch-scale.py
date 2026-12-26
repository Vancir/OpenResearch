import json
import sys
from pathlib import Path
from statistics import median
from math import ceil

lines = Path(sys.argv[1]).read_text().splitlines()
def read(tag):
    return [json.loads(x[len(tag)+1:]) for x in lines if x.startswith(tag+' ')]
def stats(xs):
    return dict(p50=round(median(xs),3),p95=round(sorted(xs)[ceil(len(xs)*.95)-1],3))
fixtures = read('FIXTURE')
assert len(fixtures)==3 and len({r['tail'] for r in fixtures})==1
http, screen = read('HTTP'), read('SCREEN')
assert len(http)==36 and len(screen)==18
assert len({tuple(r['name'] for r in screen if r['j']==j) for j in range(6)})==6
out = {}
for fixture in fixtures:
    name = fixture['name']
    assert fixture['large']==894 and fixture['n']==1024
    api = [r for r in http if r['name']==name]
    ui = [r for r in screen if r['name']==name]
    assert [r['j'] for r in ui]==list(range(6))
    assert [r['j'] for r in api]==list(range(12))
    assert all(r['rows']==fixture['expected'] for r in api)
    group = out[name] = {'fixture':fixture, 'http':{field:stats([r[field] for r in api]) for field in ['ms','ttfb','bytes','parse']}}
    for mode in ['cold','warm']:
        runs=[r[mode] for r in ui]
        result=group[mode]={field:stats([r[field] for r in runs]) for field in ['open','editable','echo','totalBody']}
        for path in ['history','messages']:
            result[path]={'requests':sum(q['path']==path for r in runs for q in r['requests']),
                          'done':sum(q['path']==path and q['state']=='done' for r in runs for q in r['requests']),
                          'bytes':stats([sum(q['bytes'] for q in r['reads'] if q['path']==path) for r in runs])}
        base=[r[mode]['open'] for r in screen if r['name']=='linear']
        delta=[r['open']-v for r,v in zip(runs,base)]
        result['differenceMs']=round(median(delta),3)
        result['slowerPairs']=sum(d>0 for d in delta)
    print(name,group['http']['ms'],group['http']['bytes'],group['cold']['open'],group['warm']['open'])
Path(sys.argv[2]).write_text(json.dumps(dict(summary=out,http=http,screen=screen),indent=2)+'\n')
