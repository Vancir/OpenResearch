import json, sys, statistics as stats, itertools
from pathlib import Path
rows = [json.loads(line[5:]) for line in Path(sys.argv[1]).read_text().splitlines() if line.startswith('HTTP ')]
samples = [x for x in rows if x['j'] >= 0]
assert len(samples) == 36
assert all(abs(x['anchor'][0]-x['anchor'][1]) <= 1 for x in rows)
result = {}
for locale in ['en','zh-CN']:
    groups = [[r for r in samples if r['locale']==locale and r['j']==j] for j in range(6)]
    assert sorted(tuple(x['variant'] for x in g) for g in groups) == list(itertools.permutations(range(3)))
    ordered = [sorted(g, key=lambda r:r['variant']) for g in groups]
    for a,b,c in ordered:
        for v in (a,b,c):
            assert sorted(v['warm']['files']) == sorted(v['cold']['files'])
            assert v['cold']['transfer'] > 0 and v['warm']['transfer'] == 0
    panels = [[x['filesTime'] for x in g] for g in ordered]
    assert all(t>0 for row in panels for t in row)
    result[locale+'-files'] = dict(median=[stats.median(times) for times in zip(*panels)],maximum=[max(times) for times in zip(*panels)])
    print(locale,'files',result[locale+'-files'])
    for mode in ['cold','warm']:
        summary={}
        for key in ['open','found','body','transfer','cached','first','reads','full','firstPaint','editable']:
            columns = list(zip(*[[x[mode][key] for x in g] for g in ordered]))
            summary[key] = dict(median=[stats.median(v) for v in columns], maximum=[max(v) for v in columns])
            if key in ['open','editable','first']:
                for i,k in [(0,1),(0,2),(1,2)]:
                    deltas = [a-b for a,b in zip(columns[i],columns[k])]
                    summary[key][str(i)+'to'+str(k)] = dict(paired_ms=stats.median(deltas),wins=sum(x>0 for x in deltas),ratio=stats.median(columns[i])/stats.median(columns[k]))
        result[locale+'-'+mode] = summary
        print(locale,mode,summary['open'],summary['transfer']['median'],summary['reads']['median'])
Path(__file__).with_suffix('.json').write_text(json.dumps(dict(run=sys.argv[2],result=result,rows=rows),indent=2))
