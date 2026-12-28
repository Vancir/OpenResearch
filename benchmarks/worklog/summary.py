from pathlib import Path
from statistics import median
import json
import sys

if not __debug__:
    raise RuntimeError('Enable assertions')
lines = Path(sys.argv[1]).read_text().splitlines()
records = [json.loads(s[8:]) for s in lines if s.startswith('::orx:: ')]
rows = [r['m'] for r in records if r.get('row') == 'opening']
inputs = [s.split() for s in lines if s.startswith('OPEN ')]
assert 'Stored edits unchanged' in lines
assert len(rows) == len(inputs) == 36
assert [r['step'] for r in records if r.get('phase') == 'measure'] == list(range(37))
assert [r['m']['verified'] for r in records if 'verified' in r.get('m',{})] == list(range(1,37))
table, sessions, builds = {}, {}, {}
for i, (r, raw) in enumerate(zip(rows, inputs)):
    _, block, count, label, session, bundle = raw
    key = int(block), int(count), label
    assert key == (r['block'], r['count'], r['label']) and i//6 == r['block']
    assert r['correct'] == 1 and 0 <= r['clickDispatch'] <= r['attached'] <= r['firstHit'] <= r['stable']
    assert sessions.setdefault(count, session) == session
    assert builds.setdefault(label, bundle) == bundle
    assert key not in table
    table[key] = dict(r, index=i)
assert len(set(builds.values())) == 2 and len(set(sessions.values())) == 3
print('reports metric base_ms grouped_ms paired_speedup wins paired_saved_ms base_first_ms grouped_first_ms')
for count in (2,64,256):
    pairs = [(table[b,count,'base'],table[b,count,'grouped']) for b in range(6)]
    assert all(abs(x['index']-y['index']) == 1 for x,y in pairs)
    assert sum(x['index'] < y['index'] for x,y in pairs) == 3
    for metric in ('attached','firstHit','stable','scriptMs','layoutMs'):
        a, b = zip(*[(x[metric],y[metric]) for x,y in pairs])
        ratios = [x/y for x,y in zip(a,b) if x > 0 and y > 0]
        saved = [x-y for x,y in zip(a,b)]
        orders = [median(x[metric]-y[metric] for x,y in pairs if (x['index'] < y['index']) == first) for first in (True,False)]
        print(count, metric, round(median(a),2), round(median(b),2), round(median(ratios),3) if len(ratios)==6 else 'n/a',
              sum(t>0 for t in saved), round(median(saved),2), *(round(x,2) for x in orders))
