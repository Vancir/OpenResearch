import json
import sys
from pathlib import Path

records = [json.loads(s[8:]) for s in Path(sys.argv[1]).read_text().splitlines() if s.startswith('::orx:: ')]
start = next(i for i,r in enumerate(records) if r.get('phase')=='prepare')
end = next(i for i,r in enumerate(records) if r.get('phase')=='measure')
assert [r['step'] for r in records[start:end]] == list(range(12))
rows = [r['m'] for r in records if r.get('row')=='mounted']
modes = ['replace','append','contain','contain-append','body','bidi','bidi-append']
smoke = '--smoke' in sys.argv[2:]
sizes = [64] if smoke else [320,1040]
rounds = 1 if smoke else 2
assert len(rows)==len(modes)*len(sizes)*rounds
assert [r['m']['verified'] for r in records if 'verified' in r.get('m',{})]==list(range(1,len(rows)+1))
for size in sizes:
    print('KiB',size,'mode same prefix_ms update_ms geometry_ms')
    for i in range(rounds):
        cells = [r for r in rows if r['kib']==size and r['round']==i]
        assert [r['mode'] for r in cells]==(modes[::-1] if i else modes)
        for r in cells:
            print(r['mode'],r['same'],*(round(r[k],2) for k in ('prefixMs','updateMs','readMs')))
