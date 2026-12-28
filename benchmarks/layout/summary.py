import json
import sys
from pathlib import Path

records = [json.loads(s[8:]) for s in Path(sys.argv[1]).read_text().splitlines() if s.startswith('::orx:: ')]
rows = [r['m'] for r in records if r.get('row')=='layout']
modes = ['base','breakWord','auto','speed','nodes','spans','normal','replace','appendData','appendNode']
smoke = '--smoke' in sys.argv[2:]
sizes = [64] if smoke else [64,320,1040]
rounds = 1 if smoke else 2
assert len(rows)==len(modes)*len(sizes)*rounds
assert [r['m']['verified'] for r in records if 'verified' in r.get('m',{})]==list(range(1,len(rows)+1))
for size in sizes:
    cells = [row for row in rows if row['kib']==size]
    print('KiB',size,'mode geometry total_ms_by_round')
    for i in range(rounds):
        assert [r['mode'] for r in cells if r['round']==i]==(modes[::-1] if i else modes)
    for mode in modes:
        selected = [r for r in cells if r['mode']==mode]
        assert len(selected)==rounds
        assert all(abs(r['totalMs']-r['layoutMs']-r['buildMs'])<1e-5 for r in selected)
        print(mode, min(r['same'] for r in selected), *(round(r['totalMs'],2) for r in selected))
