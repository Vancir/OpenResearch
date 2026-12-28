import json
import sys
from pathlib import Path

lines = Path(sys.argv[1]).read_text().splitlines()
records = [json.loads(s[8:]) for s in lines if s.startswith('::orx:: ')]
checks = [r['m'] for r in records if 'checks' in r.get('m',{})]
assert [r['checks'] for r in checks]==list(range(1,29))
differences = [s for s in lines if s.startswith('DIFFERENCE ')]
assert checks[-1]['mismatches']==len(differences)
print('Direction cases',len(checks),'variant differences',len(differences))
for s in differences:
    print(s)
rows = [r['m'] for r in records if r.get('row')=='layout']
modes = ['plaintext','isolate','append']
smoke = '--smoke' in sys.argv[2:]
sizes = [64] if smoke else [64,320,1040]
rounds = 1 if smoke else 2
assert len(rows)==len(modes)*len(sizes)*rounds
assert [r['m']['verified'] for r in records if 'verified' in r.get('m',{})]==list(range(1,len(rows)+1))
for size in sizes:
    print('KiB',size,'mode prefix_ms update_ms baseline_over_update')
    for i in range(rounds):
        cell = [r for r in rows if r['kib']==size and r['round']==i]
        assert [r['mode'] for r in cell]==(modes[::-1] if i else modes)
        assert all(r['same']==1 for r in cell)
        assert len({r['height'] for r in cell})==1
        base = next(r for r in cell if r['mode']=='plaintext')
        for r in cell:
            print(r['mode'],round(r['prefixMs'],2),round(r['updateMs'],2),round(base['updateMs']/r['updateMs'],2))
