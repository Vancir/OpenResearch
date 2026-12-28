import json
import math
from pathlib import Path
from statistics import median
import sys

lines = Path(sys.argv[1]).read_text().splitlines()
records = [json.loads(line[8:]) for line in lines if line.startswith('::orx:: ')]
pairs = [record['m'] for record in records if record.get('row') == 'activity']
samples = [json.loads(line[6:]) for line in lines if line.startswith('TIMES ')]
smoke = '--smoke' in sys.argv[2:]
rounds = 2 if smoke else 12
calls = 1 if smoke else 5
sizes = [4] if smoke else [384]
levels = [1] if smoke else [6]
assert len(pairs) == len(samples) == rounds*len(sizes)*len(levels)
assert len([line for line in lines if line.startswith('Ready ')]) == 2*levels[0]
assert records[-1]['step'] == 2*levels[0]
assert 'Verified return to idle and stored replies' in lines
assert [r['m']['verified'] for r in records if 'verified' in r.get('m',{})] == list(range(1,len(pairs)+1))
for p,s in zip(pairs,samples,strict=True):
    assert all(p[k]==s[k] for k in ('size','busy','round'))
    assert p['first']==['baseline','batched'][s['order']]
    assert all(len(values)==calls for values in s['data'])
    assert [median(values) for values in s['data']]==[p['oldMs'],p['newMs']]
    assert math.isclose(p['ratio'],p['oldMs']/p['newMs'])
print('sessions busy base_ms batch_ms paired_ratio wins pairs base_p95_ms batch_p95_ms')
for size in sizes:
    for busy in levels:
        cell = [p for p in pairs if p['size']==size and p['busy']==busy]
        assert [p['round'] for p in cell]==list(range(rounds))
        assert sum(p['first']=='baseline' for p in cell)==rounds//2
        stats = [median(p[k] for p in cell) for k in ('oldMs','newMs','ratio')]
        p95 = []
        for index in range(2):
            data = sorted(t for s in samples if s['size']==size and s['busy']==busy for t in s['data'][index])
            p95.append(data[math.ceil(len(data)*.95)-1])
        print(size,busy,*(round(t,3) for t in stats),sum(p['ratio']>1 for p in cell),rounds,*(round(t,3) for t in p95))
