import json
import sys
from pathlib import Path
from statistics import median

rows, inputs, bundles = {}, {}, set()
for line in Path(sys.argv[1]).read_text().splitlines():
    if line.startswith('INPUT '):
        _, i, shape, label, body, prelude, _ = line.split()
        assert int(i) not in inputs
        inputs[int(i)] = shape, label, body, prelude
    elif line.startswith('BUNDLE '):
        bundles.add(line.split()[-1])
    elif line.startswith('::orx:: '):
        event = json.loads(line[8:])
        if event.get('row') == 'render':
            r = event['m']
            key = r['block'], r['shape'], r['label']
            assert key not in rows and r['correct'] == r['stableVisible'] == 1
            assert r['sendToSocket'] <= r['sendToCommit'] <= r['sendToSeen'] <= r['sendToStable']
            assert r['sendToFinishCallback'] <= r['sendToStable']
            assert inputs[r['index']][:2] == key[1:]
            rows[key] = r

assert len(bundles) == 1 and len(rows) == len(inputs) == 108
assert {r['index'] for r in rows.values()} == set(range(108))
assert len({v[2] for v in inputs.values() if v[0].startswith('mixed')}) == 1
print('shape metric controls_ms candidate_ms median_saved_ms control_gap_ms median_gain_pct wins')
for shape in ('tinyPaced', 'longBurst', 'mixedBody', 'mixedPlan', 'mixedThought', 'mixedBurst'):
    assert len({v[2:] for v in inputs.values() if v[0] == shape}) == 1
    for metric in ('sendToSocket', 'socketToCommit', 'sendToSeen', 'sendToStable'):
        values = []
        for b in range(6):
            a, r, n = (rows[b, shape, label][metric] for label in ('immediate', 'replica', 'nodelay'))
            control = (a + r) / 2
            values.append((control, n, control - n, abs(a - r), 100 * (control - n) / control if control else float('nan')))
        print(shape, metric, *(round(median(col), 2) for col in zip(*values)), sum(v[2] > 0 for v in values))
