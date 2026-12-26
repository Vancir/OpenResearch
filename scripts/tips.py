from pathlib import Path
from statistics import median
import json, sys, math, random

samples = [json.loads(line[5:]) for line in Path(sys.argv[1]).read_text().splitlines() if line.startswith('CASE ')]
assert len(samples) == 60
rng = random.Random(2601)
def summarize(pairs):
    a, b = zip(*pairs)
    delta = [x-y for x,y in pairs]
    def p95(seq):
        return sorted(seq)[math.ceil(len(seq)*.95)-1]
    boots = sorted(median(rng.choices(delta, k=len(delta))) for _ in range(4000))
    return {'base':median(a),'candidate':median(b),'ratio':median(a)/median(b),
            'baseP95':p95(a),'candidateP95':p95(b),'saving':median(delta),
            'boot95':[boots[99],boots[3899]],'wins':sum(x>0 for x in delta),'pairs':len(delta)}
out = {}
for name in ['linear','early','late','early_alt','late_alt']:
    series = [x for x in samples if x['name']==name]
    keyed = {(x['j'],x['variant']):x for x in series}
    pairs = [[keyed[j,0],keyed[j,1]] for j in range(6)]
    result = out[name] = {}
    for a,b in pairs:
        assert len(a['http']) == len(b['http']) == 2
        assert all(x['rows']==(64 if name=='linear' else 1024) for x in a['http'])
        assert all(x['rows']=={'linear':64,'early':66,'late':66,'early_alt':1024,'late_alt':67}[name] for x in b['http'])
        for mode in ('cold','warm'):
            for variant,x in enumerate((a,b)):
                files=[f.split('/')[-1] for f in x[mode]['files']]
                assert files==[f.split('/')[-1] for f in pairs[0][variant]['cold']['files']]
                assert any(f.startswith('AppRoot-') for f in files)==bool(variant)
                assert (x[mode]['transfer']>0)==(mode=='cold')
                assert all(q['state']=='done' for q in x[mode]['requests'])
                assert len(x[mode]['reads'])==len(x[mode]['requests'])
                x[mode]['finish']=max(q['at']+q['ms'] for q in x[mode]['reads'])
    if name!='linear':
        result['switchMs']=summarize([[x['switchMs'] for x in pair] for pair in pairs])
    for field in ['ms','bytes','parse','ttfb']:
        sample = [[median(q[field] for q in x['http']) for x in pair] for pair in pairs]
        result['http.'+field] = summarize(sample)
    for mode in ['cold','warm']:
        for field in ['open','editable','echo','finish','totalBody']:
            result[mode+'.'+field] = summarize([[x[mode][field] for x in pair] for pair in pairs])
        result[mode+'.requests'] = [{path:sum(r['path']==path and r['state']=='done' for p in pairs for r in p[v][mode]['requests']) for path in ('history','messages')} for v in range(2)]
    for k,m in result.items():
        if isinstance(m,dict):
            print(name,k,*(round(m[x],3) for x in ['base','candidate','ratio','saving','wins']))
        else:
            print(name,k,m)
Path(sys.argv[2]).write_text(json.dumps({'summary':out,'samples':samples},indent=2)+'\n')
