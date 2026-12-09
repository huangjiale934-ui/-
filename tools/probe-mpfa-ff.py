#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""積金局基金便覽（MT 編號）全量探測 —— 2026-12-10

为什么用它：各家发行人官网反爬（BCT 是 JS 壳、宏利 Akamai 直接 Access Denied），
但積金局把每个计划的「季度基金便覽」统一托管为 https://www.mpfa.org.hk/assets/FF/MTxxxxx.pdf，
编号连续、版式一致。拿到「计划 → MT 编号」这张表，一个解析器就能覆盖全部计划。

用法：
  python tools/probe-mpfa-ff.py                # 探测 1..520，写 data/mpfa-ff-map.json
  python tools/probe-mpfa-ff.py --from 1 --to 200
输出：data/mpfa-ff-map.json  { updatedAt, items:[{mt, scheme, asOf, url}] }
"""
import io
import json
import os
import re
import sys
from concurrent.futures import ThreadPoolExecutor

import pymupdf
from curl_cffi import requests

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'data', 'mpfa-ff-map.json')
BASE = 'https://www.mpfa.org.hk/assets/FF/MT%s.pdf'
TMP = os.path.join(ROOT, 'tmp', 'ff')
ASOF = re.compile(r'(?:As at|截至)\s*([A-Za-z]+ \d{1,2}, \d{4}|\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日)')


def probe(n):
    mt = '%05d' % n
    url = BASE % mt
    try:
        r = requests.get(url, impersonate='chrome', timeout=45)
        if r.status_code != 200 or 'pdf' not in (r.headers.get('content-type') or ''):
            return None
        os.makedirs(TMP, exist_ok=True)
        p = os.path.join(TMP, 'MT%s.pdf' % mt)
        io.open(p, 'wb').write(r.content)
        doc = pymupdf.open(p)
        t = doc[0].get_text()[:1500]
        doc.close()
        # 方案名：首页第一行含「計劃/计划」的较长文本
        name = ''
        BAD = ('授權書', '條款', '重要事項', '規例', '聲明', '表格', '本計劃', '成分基金')
        cands = []
        for line in t.split('\n'):
            s = line.strip()
            if ('計劃' in s or '计划' in s) and 6 <= len(s) <= 80 and not s.isdigit():
                if any(b in s for b in BAD):
                    continue
                cands.append(s)
        if cands:
            name = min(cands, key=len)   # 取最短的完整方案名
        m = ASOF.search(t)
        asof = m.group(1) if m else ''
        if not name:
            return None
        return {'mt': 'MT' + mt, 'scheme': name, 'asOf': asof, 'url': url}
    except Exception:
        return None
    finally:
        try:
            os.remove(os.path.join(TMP, 'MT%s.pdf' % mt))
        except Exception:
            pass


def main():
    a = int(sys.argv[sys.argv.index('--from') + 1]) if '--from' in sys.argv else 1
    b = int(sys.argv[sys.argv.index('--to') + 1]) if '--to' in sys.argv else 520
    items = []
    with ThreadPoolExecutor(max_workers=8) as ex:
        for res in ex.map(probe, range(a, b + 1)):
            if res:
                items.append(res)
                print('  %s | %s | %s' % (res['mt'], res['scheme'][:38], res['asOf']))
    doc = {'updatedAt': '2026-12-10', 'range': [a, b], 'count': len(items), 'items': items}
    with io.open(OUT, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)
        f.write('\n')
    print('探测完成：命中 %d 个便覽 → %s' % (len(items), OUT))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
