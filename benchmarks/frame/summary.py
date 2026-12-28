import json
import sys
from pathlib import Path

raw = Path(sys.argv[1]).read_text().splitlines()
records = [json.loads(line[8:]) for line in raw if line.startswith('::orx:: ')]
rows = [row['m'] for row in records if row.get('row') == 'render']
n = 5 if '--smoke' in sys.argv[2:] else 65
assert len(rows) == 2
assert [r['m']['verified'] for r in records if 'verified' in r.get('m',{})] == [1,2]
for i,row in enumerate(rows):
    assert row['block'] == 0 and row['index'] == i and row['correct'] == 1
    assert row['label'] == ('prose','normalized')[i] and row['shape'] == 'boundary'
    assert (row['n'],row['size']) == (n,16384)
    assert ('stableTail' in row) == ('sendToStable' in row) == bool(row['stableVisible'])
    assert row['stableVisible'] in (0,1) and row['down'] >= n*16384
    assert row['settledVisible'] in (0,1)
    assert all(row[key]>=0 for key in ('LayoutDuration','RecalcStyleDuration','ScriptDuration','TaskDuration','endDelay'))
    assert not row['stableVisible'] or row['endDelay'] <= 3000

print('metric normalized prose')
for key in ('stableVisible','sendToStable','stableTail','first','p95gap','updates','blocked','longTasks','longest','startup','sendToLast','tail','emit','markerRTT','down','LayoutDuration','RecalcStyleDuration','ScriptDuration','TaskDuration','gap','below','endDelay','settledVisible'):
    print(key,*(round(row[key],2) if key in row else 'unavailable' for row in reversed(rows)))
