import json
import sys
from collections import OrderedDict
from pathlib import Path

records = [json.loads(line[8:]) for line in Path(sys.argv[1]).read_text().splitlines() if line.startswith('::orx:: ')]
rows = [r['m'] for r in records if r.get('row') == 'wire']
smoke = '--smoke' in sys.argv[2:]
expected = ('legacy shared beyond' if smoke else 'legacy at-limit over-limit double eight nine shared four spill-limit compete').split()
assert len(rows) == 2 * len(expected)
assert [r['m']['verified'] for r in records if 'verified' in r.get('m', {})] == list(range(1,len(expected)+1))
total = sum(r['frames'] for r in rows)
assert total == (36 if smoke else 2508)
assert [r['step'] for r in records if r.get('phase')=='measure'] == [*range(0,total,16),total]

def verify(row, enabled):
    recent, overflow = OrderedDict(), {}
    peak_bytes = peak_count = body = full = first = completion = 0
    count, blocks, size = (row[k] for k in ('count','blocks','size'))
    mib = 1024**2
    assert row['overflow'] == enabled and row['correct'] == 1
    assert row['frames'] == count*(blocks+1) == row['full'] + row['appends']
    assert row['unique'] == count*blocks*size
    assert row['prefixes'] == int(row['name'] != 'legacy')
    for step in range(1,blocks+2):
        n = min(step,blocks)*size
        for session in range(count):
            assert not recent.keys() & overflow.keys()
            prior = recent.pop(session,0) or overflow.pop(session,0)
            eligible = row['prefixes'] and n <= (3 if enabled else 1)*mib
            delta = n - prior if eligible else n
            if delta == n:
                full += 1
                if not first and step > 1:
                    first = step
            body += delta
            if step > blocks:
                completion += delta
                continue
            if not eligible:
                continue
            recent[session] = n
            if n > mib:
                overflow_candidates = [(session,recent.pop(session))]
            else:
                overflow_candidates = []
                while len(recent)>8 or sum(recent.values()) > mib:
                    overflow_candidates.append(recent.popitem(last=False))
            for key, length in overflow_candidates:
                if enabled and len(overflow)<24 and sum(overflow.values()) + length <= 3*mib:
                    overflow[key] = length
            peak_bytes = max(peak_bytes,sum(recent.values())+sum(overflow.values()))
            peak_count = max(peak_count,len(recent)+len(overflow))
    assert not recent and not overflow
    assert (body,full,first,completion) == tuple(row[k] for k in ('body','full','firstRepeat','completion'))
    assert body/row['unique']==row['amplification'] and row['wire']>body
    return peak_count, peak_bytes//1024

print('| 场景 | 原正文放大 | 扩展正文放大 | 原 JSON 字节 | 扩展 JSON 字节 | 扩展缓存峰值条数与 KiB（推算） |')
print('|---|---:|---:|---:|---:|---:|')
for index, name in enumerate(expected):
    a,b = rows[2*index:2*index+2]
    assert a['name']==b['name']==name and all(a[k]==b[k] for k in ('size','blocks','count'))
    verify(a,0)
    count,kib = verify(b,1)
    print(f"| {name} | {a['amplification']:.3f}× | {b['amplification']:.3f}× | {a['wire']:,} | {b['wire']:,} | {count} / {kib} |")
print()
print(f'已验证 {total} 帧。缓存峰值按已接收文字推算，未测进程内存或延迟。')
